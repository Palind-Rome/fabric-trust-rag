"""Runtime configuration for the Fabric-Trust-RAG RAG backend service.

Every field can be overridden by an environment variable with the same
upper-cased name (for example ``FABRIC_MODE`` or ``QDRANT_URL``); the full list
is documented in the repository ``.env.example``.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from functools import lru_cache
from typing import Literal

from pydantic import field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

#: Consortium organization identifier used across the HTTP contract.
OrgId = Literal["org1", "org2", "org3"]
#: ``live`` talks to real Hyperledger Fabric / Qdrant, ``mock`` stays offline.
RuntimeMode = Literal["mock", "live"]
#: ``memory`` keeps Qdrant in-process, ``remote`` points at a Qdrant server.
QdrantMode = Literal["memory", "remote"]

LOG_LEVELS = frozenset({"CRITICAL", "ERROR", "WARNING", "INFO", "DEBUG"})


@dataclass(frozen=True)
class Organization:
    """Static description of one consortium organization (see API contract §1)."""

    org_id: OrgId
    msp_id: str
    display_name: str
    roles: tuple[str, ...]


ORGANIZATIONS: dict[OrgId, Organization] = {
    "org1": Organization(
        org_id="org1",
        msp_id="Org1MSP",
        display_name="协和医疗研究院（医院A）",
        roles=("contributor",),
    ),
    "org2": Organization(
        org_id="org2",
        msp_id="Org2MSP",
        display_name="同济教研联盟（高校B）",
        roles=("contributor", "reviewer"),
    ),
    "org3": Organization(
        org_id="org3",
        msp_id="Org3MSP",
        display_name="联盟监管审计中心（审计C）",
        roles=("reviewer", "auditor"),
    ),
}


class Settings(BaseSettings):
    """Environment driven settings with fail-fast validation."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    app_name: str = "Fabric-Trust-RAG RAG Backend"
    app_version: str = "0.1.0"
    api_v1_prefix: str = "/api/v1"
    debug: bool = False
    log_level: str = "INFO"

    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"

    fabric_mode: RuntimeMode = "mock"
    fabric_gateway_url: str = "http://localhost:8080"
    fabric_timeout_seconds: float = 10.0
    fabric_channel: str = "ragchannel"
    fabric_chaincode: str = "trustrag"

    qdrant_mode: QdrantMode = "memory"
    qdrant_url: str = "http://localhost:6333"
    qdrant_api_key: str | None = None
    qdrant_collection: str = "trust_rag_chunks"

    ipfs_enabled: bool = False
    ipfs_api_url: str = "http://localhost:5001"

    #: Optional override for ``experiments/outputs/summary.json``; auto-detected
    #: from the repository root when empty.
    experiments_summary_path: str = ""

    llm_provider: str = "mock"
    llm_api_base: str = "https://api.openai.com/v1"
    llm_api_key: str | None = None
    llm_model: str = "gpt-4o-mini"
    embedding_provider: str = "mock"
    embedding_api_base: str | None = None
    embedding_api_key: str | None = None
    embedding_model: str = "BAAI/bge-small-zh-v1.5"

    default_org_id: OrgId = "org1"

    @property
    def cors_origin_list(self) -> list[str]:
        """Parse ``CORS_ORIGINS`` as a comma separated list or a JSON array."""
        raw = self.cors_origins.strip()
        if not raw:
            return []
        if raw.startswith("["):
            try:
                parsed = json.loads(raw)
            except json.JSONDecodeError:
                parsed = None
            if isinstance(parsed, list):
                return [str(item).strip() for item in parsed if str(item).strip()]
        return [origin.strip() for origin in raw.split(",") if origin.strip()]

    @property
    def active_organization_count(self) -> int:
        """Number of organizations configured in this consortium."""
        return len(ORGANIZATIONS)

    @field_validator("log_level", mode="before")
    @classmethod
    def _normalize_log_level(cls, value: object) -> str:
        name = str(value).strip().upper()
        if name not in LOG_LEVELS:
            raise ValueError(f"log_level must be one of {sorted(LOG_LEVELS)}")
        return name

    @field_validator("api_v1_prefix")
    @classmethod
    def _validate_api_prefix(cls, value: str) -> str:
        prefix = value.strip()
        if not prefix.startswith("/"):
            raise ValueError("api_v1_prefix must start with '/'")
        return prefix.rstrip("/")

    @model_validator(mode="after")
    def _validate_dependencies(self) -> Settings:
        """Fail fast when a live mode is requested without its endpoint."""
        if (self.fabric_mode == "live" or self.qdrant_mode == "remote") and not (
            self.fabric_gateway_url.strip()
        ):
            raise ValueError("fabric_gateway_url is required in live or remote Qdrant mode")
        if self.qdrant_mode == "remote" and not self.qdrant_url.strip():
            raise ValueError("qdrant_url is required when QDRANT_MODE=remote")
        if self.ipfs_enabled and not self.ipfs_api_url.strip():
            raise ValueError("ipfs_api_url is required when IPFS_ENABLED=true")
        return self


@lru_cache
def get_settings() -> Settings:
    """Return the process wide settings singleton."""
    return Settings()
