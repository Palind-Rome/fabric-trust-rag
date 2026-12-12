"""Shared paths and JSON transport for the experiment scripts."""

import json
import sys
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path

import httpx

EXPERIMENTS = Path(__file__).resolve().parents[1]
DATASETS = EXPERIMENTS / "datasets"
OUTPUTS = EXPERIMENTS / "outputs"
BACKEND = EXPERIMENTS.parent / "services" / "rag-backend"
MODES = ("traditional", "basic_blockchain", "trusted")


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(".tmp")
    temporary.write_text(
        json.dumps(payload, ensure_ascii=False, allow_nan=False, indent=2) + "\n",
        encoding="utf-8",
    )
    temporary.replace(path)


def utc_now():
    return datetime.now(UTC).isoformat(timespec="seconds")


def request(client, method, path, **kwargs):
    response = client.request(method, path, **kwargs)
    if not response.is_success:
        raise RuntimeError(
            f"{method} {path}: HTTP {response.status_code} {response.text}"
        )
    return response.json()


@contextmanager
def rag_client(url):
    if url:
        with httpx.Client(base_url=url, timeout=120) as client:
            yield client
        return

    sys.path.insert(0, str(BACKEND))
    try:
        from app.config import Settings
        from app.main import create_app
        from fastapi.testclient import TestClient

        settings = Settings(
            fabric_mode="mock", qdrant_mode="memory", ipfs_enabled=False
        )
        with TestClient(create_app(settings)) as client:
            yield client
    finally:
        sys.path.remove(str(BACKEND))
