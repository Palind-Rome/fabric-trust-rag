"""隔离测试登记和两次审核，不写入真实账本。"""

import json
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

import httpx

from app.api.schemas import DocumentApproveRequest, DocumentCreateRequest
from app.ingestion.live_documents import LiveDocuments


class LiveDocumentTest(IsolatedAsyncioTestCase):
    async def test_votes(self):
        now = "2026-12-13T15:17:51Z"
        row = {
            "status": "PENDING",
            "author_msp_id": "Org1MSP",
            "chunk_count": 1,
            "approvals": [],
            "created_at": now,
            "updated_at": now,
            "tx_id": "a" * 64,
            "block_number": 1,
        }

        def gateway(req):
            body = json.loads(req.content)
            if req.url.path.endswith("/approve"):
                n = len(row["approvals"]) + 2
                self.assertEqual(body["org_id"], f"Org{n}MSP")
                row["approvals"].append(
                    {"org_id": f"org{n}", "msp_id": body["org_id"], "timestamp": now}
                )
                if n == 3:
                    row["status"] = "APPROVED"
            else:
                self.assertEqual(body["author_org"], "Org1MSP")
                row.update(body)
            return httpx.Response(200, json=row)

        async with httpx.AsyncClient(
            base_url="http://test/", transport=httpx.MockTransport(gateway)
        ) as client:
            store = AsyncMock()
            service = LiveDocuments(client, store)
            data = DocumentCreateRequest(
                title="借阅", content="七天内归还", domain="education", org_id="org1"
            )
            with (
                patch("pathlib.Path.glob", return_value=["test"]),
                patch("app.ingestion.live_documents.sign_document", return_value="signature"),
            ):
                doc = await service.register(data, "org1")
            store.upsert.assert_awaited_once()
            self.assertEqual(doc.status, "PENDING")
            for org, status in [("org2", "PENDING"), ("org3", "APPROVED")]:
                result = await service.approve(doc.doc_id, DocumentApproveRequest(version=1), org)
                self.assertEqual(result.document.status, status)
