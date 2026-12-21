"""本机课程网络的真实文档登记与审核。"""

import re
from pathlib import Path
from uuid import uuid4

import httpx

from app.api import schemas as s
from app.api.errors import (
    BadRequestError,
    ConflictError,
    DependencyUnavailableError,
    ForbiddenError,
    NotFoundError,
)
from app.attack.chunk_store import Chunk
from app.config import ORGANIZATIONS
from app.crypto.merkle import compute_merkle_root
from app.crypto.signing import sign_document
from app.ingestion.chunker import chunk_document


def record(row):
    orgs = {org.msp_id: key for key, org in ORGANIZATIONS.items()}
    return s.DocumentRecord.model_validate(
        {
            **row,
            "author_org": orgs[row["author_msp_id"]],
            "approvals": row.get("approvals") or [],
            "rejections": row.get("rejections") or [],
        }
    )


def checked(doc):
    if not re.fullmatch(r"[\w-][\w.-]{0,127}", doc):
        raise BadRequestError("请使用字母、数字、下划线或短横线作为文档 ID")
    return doc


class LiveDocuments:
    def __init__(self, client, store):
        self.client = client
        self.store = store

    async def request(self, method, path="", **kwargs):
        try:
            res = await self.client.request(method, "documents" + path, **kwargs)
        except httpx.HTTPError as exc:
            raise DependencyUnavailableError("Fabric 网关连接失败，请刷新核对交易状态") from exc
        if res.is_error:
            error = {
                400: BadRequestError,
                403: ForbiddenError,
                404: NotFoundError,
                409: ConflictError,
            }.get(res.status_code, DependencyUnavailableError)
            raise error(f"Fabric 未完成操作（HTTP {res.status_code}），请核对机构、版本和审核状态")
        return res.json()

    async def list_documents(self, *, status=None, domain=None, limit=20, offset=0):
        data = await self.request("GET", params={"status": status or "", "domain": domain or ""})
        rows = [record(r) for r in data["items"] or []]
        rows.sort(key=lambda r: r.updated_at, reverse=True)
        return [
            s.DocumentSummary(**r.model_dump(), approval_count=len(r.approvals))
            for r in rows[offset : offset + limit]
        ], len(rows)

    async def get_history(self, doc_id):
        data = await self.request("GET", f"/{checked(doc_id)}/history")
        return s.DocumentHistoryResponse(
            doc_id=doc_id, versions=[record(r) for r in data["versions"] or []]
        )

    async def register(self, payload, org_id):
        if org_id not in ("org1", "org2"):
            raise ForbiddenError("该机构无文档登记权限")
        doc = checked(payload.doc_id or "doc-" + uuid4().hex[:16])
        version = 1
        if payload.doc_id:
            try:
                latest = await self.request("GET", "/" + doc)
                version = latest["version"] + 1
            except NotFoundError:
                pass
        parts = chunk_document(payload.content, payload.format)
        leaves = [p.text_hash for p in parts]
        root = compute_merkle_root(leaves)
        host = org_id + ".trustrag.com"
        base = (
            Path(__file__).resolve().parents[4]
            / "blockchain/network/organizations/peerOrganizations"
        )
        keys = list((base / host / "users" / ("contributor@" + host) / "msp/keystore").glob("*_sk"))
        if len(keys) != 1 or self.store is None or not await self.store.is_available():
            raise DependencyUnavailableError("请检查机构签名身份和向量库")
        body = {
            "doc_id": doc,
            "version": version,
            "title": payload.title,
            "domain": payload.domain,
            "author_org": ORGANIZATIONS[org_id].msp_id,
            "merkle_root": root,
            "chunk_hashes": leaves,
            "required_approvals": payload.required_approvals,
            "author_signature": sign_document(doc, version, root, keys[0]),
        }
        chunks = [
            Chunk.build(
                doc_id=doc,
                version=version,
                chunk_index=p.chunk_index,
                text=p.text,
                title=payload.title,
                domain=payload.domain,
                doc_status="PENDING",
            )
            for p in parts
        ]
        r = record(await self.request("POST", json=body))
        try:
            await self.store.upsert(chunks)
        except Exception as exc:
            raise DependencyUnavailableError(f"{doc} 已上链，向量入库失败，请先勿审批") from exc
        return s.DocumentCreateResponse.model_validate(r.model_dump())

    async def action(self, doc, payload, org, action):
        field = "comment" if action == "approve" else "reason"
        body = {
            "version": payload.version,
            "org_id": ORGANIZATIONS[org].msp_id,
            field: getattr(payload, field),
        }
        r = record(await self.request("POST", f"/{checked(doc)}/{action}", json=body))
        return s.DocumentActionResponse(document=r, tx_id=r.tx_id, block_number=r.block_number)

    async def approve(self, doc_id, payload, org_id):
        return await self.action(doc_id, payload, org_id, "approve")

    async def reject(self, doc_id, payload, org_id):
        return await self.action(doc_id, payload, org_id, "reject")

    async def revoke(self, doc_id, payload, org_id):
        return await self.action(doc_id, payload, org_id, "revoke")
