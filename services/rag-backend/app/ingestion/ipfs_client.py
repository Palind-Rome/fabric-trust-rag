"""Optional IPFS (Kubo) archival client for original knowledge payloads."""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any

import httpx

from app.api.errors import DependencyUnavailableError
from app.config import Settings


class IPFSClient:
    """HTTP client for Kubo ``/api/v0/add`` archival uploads.

    When ``enabled`` is ``False``, :meth:`upload_json` returns ``None`` without
    performing any network request so the main ingestion pipeline is never blocked.
    """

    def __init__(
        self,
        *,
        enabled: bool = False,
        api_url: str = "http://localhost:5001",
        timeout_seconds: float = 10.0,
        client: httpx.AsyncClient | None = None,
    ) -> None:
        clean_url = api_url.strip().rstrip("/")
        if enabled and not clean_url:
            raise ValueError("api_url must not be empty when IPFS is enabled")
        if timeout_seconds <= 0:
            raise ValueError("timeout_seconds must be > 0")
        self._enabled = enabled
        self._api_url = clean_url
        self._timeout = timeout_seconds
        self._client = client

    @property
    def enabled(self) -> bool:
        """Whether IPFS archival is enabled."""
        return self._enabled

    @property
    def api_url(self) -> str:
        """Normalized Kubo HTTP RPC base URL."""
        return self._api_url

    @classmethod
    def from_settings(
        cls,
        settings: Settings,
        *,
        client: httpx.AsyncClient | None = None,
    ) -> IPFSClient:
        """Construct an :class:`IPFSClient` from application settings."""
        return cls(
            enabled=settings.ipfs_enabled,
            api_url=settings.ipfs_api_url,
            client=client,
        )

    async def upload_json(
        self,
        payload: Mapping[str, Any],
        *,
        filename: str = "document.json",
    ) -> str | None:
        """Upload deterministic JSON payload to Kubo and return its CID.

        Returns ``None`` immediately when IPFS archival is disabled.
        """
        if not self._enabled:
            return None

        raw_bytes = json.dumps(payload, ensure_ascii=False, sort_keys=True).encode("utf-8")
        files = {"file": (filename, raw_bytes, "application/json")}
        params = {"pin": "true", "cid-version": "1"}
        endpoint = f"{self._api_url}/api/v0/add"

        try:
            if self._client is not None:
                response = await self._client.post(
                    endpoint,
                    params=params,
                    files=files,
                    timeout=self._timeout,
                )
            else:
                async with httpx.AsyncClient(timeout=self._timeout) as client:
                    response = await client.post(endpoint, params=params, files=files)
            response.raise_for_status()
            body = response.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise DependencyUnavailableError(
                "IPFS Kubo 原文存证上传失败",
                component="ipfs",
            ) from exc

        if not isinstance(body, Mapping):
            raise DependencyUnavailableError("IPFS Kubo 返回了无效响应", component="ipfs")
        cid = body.get("Hash")
        if not isinstance(cid, str) or not cid.strip():
            raise DependencyUnavailableError("IPFS Kubo 响应缺少有效 CID", component="ipfs")
        return cid.strip()

    async def is_available(self) -> bool:
        """Check whether the configured Kubo RPC node is reachable."""
        if not self._enabled:
            return False
        endpoint = f"{self._api_url}/api/v0/id"
        try:
            if self._client is not None:
                response = await self._client.post(endpoint, timeout=self._timeout)
            else:
                async with httpx.AsyncClient(timeout=self._timeout) as client:
                    response = await client.post(endpoint)
        except httpx.HTTPError:
            return False
        return response.status_code == 200
