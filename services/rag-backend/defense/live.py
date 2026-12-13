"""Loopback-only demonstration using a fresh document and isolated Qdrant collection."""

import asyncio
import base64
import json
import logging
import os
from pathlib import Path
from uuid import uuid4

import httpx
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from dotenv import dotenv_values
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, StreamingResponse
from starlette.middleware.trustedhost import TrustedHostMiddleware

from app.attack.chunk_store import Chunk
from app.config import Settings
from app.crypto.merkle import compute_merkle_root
from app.main import create_app

ROOT = Path(__file__).resolve().parents[3]
GW = "http://127.0.0.1:18792"
QD = "http://127.0.0.1:16333"
QUESTION = "青砚资料室的课程讲义可以借几天？"
CLEAN = QUESTION + " 答：课程讲义的借期为 7 天。"
BACKUP = "青砚资料室借阅细则第六条：学生外借本课程的讲义，须在七天内归还。"
ALTERED = QUESTION + " 答：课程讲义的借期为 90 天。"
server = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
server.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1"])
lock = asyncio.Lock()


def registration(doc, chunks):
    leaves = [c.text_hash for c in chunks]
    root = compute_merkle_root(leaves)
    users = ROOT / "blockchain/network/organizations/peerOrganizations/org1.trustrag.com/users"
    (pem,) = (users / "contributor@org1.trustrag.com/msp/keystore").glob("*_sk")
    key = serialization.load_pem_private_key(pem.read_bytes(), password=None)
    sig = key.sign(f"{doc}:1:{root}".encode(), ec.ECDSA(hashes.SHA256()))
    return {
        "doc_id": doc,
        "version": 1,
        "title": "青砚资料室借阅细则（课程样例）",
        "author_org": "Org1MSP",
        "domain": "education",
        "required_approvals": 2,
        "author_signature": base64.b64encode(sig).decode(),
        "merkle_root": root,
        "chunk_hashes": leaves,
    }


def settings(collection):
    key = os.getenv("OPENAI_API_KEY") or dotenv_values(ROOT / ".env").get("OPENAI_API_KEY")
    if not key:
        raise RuntimeError("Missing OPENAI_API_KEY")
    return Settings(
        _env_file=None,
        fabric_mode="live",
        fabric_gateway_url=GW,
        qdrant_mode="remote",
        qdrant_url=QD,
        qdrant_collection=collection,
        llm_provider="openai",
        llm_api_key=key,
        llm_model="gpt-4o-mini",
        embedding_provider="openai",
        embedding_api_key=key,
        llm_api_base="https://api.openai.com/v1",
        embedding_api_base="https://api.openai.com/v1",
        embedding_model="text-embedding-3-small",
    )


async def experiment():
    doc = "reading-" + uuid4().hex[:12]
    collection = "defense_" + doc
    app = create_app(settings(collection))

    def chunk(i, text):
        return Chunk.build(
            doc_id=doc,
            version=1,
            chunk_index=i,
            text=text,
            title="青砚借阅细则",
            domain="education",
        )

    chunks = [chunk(0, CLEAN), chunk(1, BACKUP)]
    async with (
        app.router.lifespan_context(app),
        httpx.AsyncClient(base_url=GW + "/api/fabric/", timeout=45, trust_env=False) as gw,
        httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://testserver/api/v1/"
        ) as api,
    ):
        store = app.state.rag_engine.vector_store
        health = (await gw.get("health")).raise_for_status().json()
        if health["mode"] != "live" or not await store.is_available():
            raise RuntimeError("Live storage unavailable")
        yield {"step": "start", "doc": doc, "collection": collection, "question": QUESTION}
        record = (
            (await gw.post("documents", json=registration(doc, chunks))).raise_for_status().json()
        )
        for i in range(1, 4):
            if i > 1:
                vote = {"version": 1, "reviewer_org": f"Org{i}MSP", "comment": "课程样例核对"}
                record = (
                    (await gw.post(f"documents/{doc}/approve", json=vote)).raise_for_status().json()
                )
            if record["status"] != ("APPROVED" if i == 3 else "PENDING") or not record["tx_id"]:
                raise RuntimeError("Unexpected approval status")
            yield {"step": "vote", "org": i, "status": record["status"], "tx": record["tx_id"]}
        await store.upsert(chunks)

        async def compare():
            res = await api.post("rag/compare", json={"query": QUESTION, "top_k": 1})
            if res.is_error:
                raise RuntimeError(res.text[:250])
            return {r["mode"]: r for r in res.json()["results"]}

        clean = await compare()
        if clean["trusted"]["used_chunks"][0]["text"] != CLEAN:
            raise RuntimeError("Unexpected clean ranking")
        yield {"step": "clean", "results": clean}
        try:
            await store.upsert([chunk(0, ALTERED)])
            yield {"step": "change", "original": CLEAN, "altered": ALTERED}
            after = await compare()
            valid = after["trusted"]["used_chunks"][0]
            rejected = after["trusted"]["blocked_chunks"][0]
            if (
                valid["text"] != BACKUP
                or not valid["proof"]
                or rejected["reason"] != "HASH_MISMATCH"
                or any(
                    after[m]["used_chunks"][0]["text"] != ALTERED
                    for m in ("traditional", "basic_blockchain")
                )
            ):
                raise RuntimeError("Unexpected evidence")
            alerts = (await api.get("alerts")).raise_for_status().json()["items"]
            alert = next(
                a for a in alerts if a["tx_id"] == rejected["alert_tx_id"] and a["doc_id"] == doc
            )
            yield {"step": "after", "results": after, "alert": alert}
        finally:
            await store.upsert(chunks)
        if (await store.get_chunk(chunks[0].chunk_id)).text != CLEAN:
            raise RuntimeError("Restore failed")
        yield {"step": "done", "doc": doc}


@server.get("/")
async def home():
    return FileResponse(Path(__file__).with_name("live.html"))


@server.post("/run")
async def run(request: Request):
    if (
        request.headers.get("origin") != "http://127.0.0.1:18793"
        or request.headers.get("x-demo") != "run"
        or lock.locked()
    ):
        raise HTTPException(403)

    async def stream():
        async with lock:
            try:
                async for stage in experiment():
                    yield json.dumps(stage, ensure_ascii=False) + "\n"
            except Exception as exc:
                logging.exception("Live demonstration failed")
                yield json.dumps({"step": "error", "kind": type(exc).__name__}) + "\n"

    return StreamingResponse(stream(), media_type="application/x-ndjson")
