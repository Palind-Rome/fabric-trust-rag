# 统一接口契约（API Contract）

本文件定义 **Fabric Gateway**（Go，默认端口 `:8080`）、**RAG Backend**（Python FastAPI，默认端口 `:8000`）与 **Web Frontend**（React，默认端口 `:5173`）之间的核心 REST JSON 契约。

> **协作规则**：各模块并行开发时严格遵守以下字段名与数据结构；如需扩展字段，请采用向后兼容方式并同步更新本文件与 `api/openapi.yaml`。

---

## 1. 联盟机构常量约定

| Org ID | MSP ID | 中文展示名 | 默认角色 |
| --- | --- | --- | --- |
| `org1` | `Org1MSP` | 协和医疗研究院（医院A） | `contributor` |
| `org2` | `Org2MSP` | 同济教研联盟（高校B） | `contributor`, `reviewer` |
| `org3` | `Org3MSP` | 联盟监管审计中心（审计C） | `reviewer`, `auditor` |

所有需要区分操作机构身份的请求，统一支持通过 HTTP Header `X-Org-Id: org1|org2|org3`（或请求体 `org_id` 字段）传递身份。

---

## 2. Fabric Gateway REST API (`http://fabric-gateway:8080`)

### 2.1 健康与网络状态
- `GET /api/fabric/health`
  ```json
  {
    "status": "ok",
    "mode": "live",
    "channel": "ragchannel",
    "chaincode": "trustrag",
    "block_height": 18,
    "orgs": ["Org1MSP", "Org2MSP", "Org3MSP"]
  }
  ```

### 2.2 登记知识文档与切片哈希
- `POST /api/fabric/documents`
  - Request:
    ```json
    {
      "doc_id": "med-guideline-001",
      "version": 1,
      "title": "急性冠脉综合征临床诊疗指南（2025版）",
      "domain": "medical",
      "author_org": "Org1MSP",
      "author_signature": "base64-signature...",
      "merkle_root": "sha256-hex...",
      "chunk_hashes": ["sha256-c0...", "sha256-c1..."],
      "ipfs_cid": "QmOptionalCid...",
      "required_approvals": 2
    }
    ```
  - Response (`201 Created`):
    ```json
    {
      "doc_id": "med-guideline-001",
      "version": 1,
      "status": "PENDING",
      "tx_id": "9f82ab...",
      "block_number": 12,
      "created_at": "2026-12-10T10:00:00Z"
    }
    ```

### 2.3 多机构背书审核 / 拒绝 / 吊销
- `POST /api/fabric/documents/{doc_id}/approve`
  - Request: `{ "version": 1, "reviewer_org": "Org2MSP", "comment": "内容符合临床规范" }`
  - Response: 返回更新后的完整 `KnowledgeRecord`（达到 `required_approvals` 时 `status` 自动变为 `APPROVED`）与 `tx_id`, `block_number`。
- `POST /api/fabric/documents/{doc_id}/reject`
  - Request: `{ "version": 1, "reviewer_org": "Org3MSP", "reason": "引用数据过期" }`
- `POST /api/fabric/documents/{doc_id}/revoke`
  - Request: `{ "version": 1, "auditor_org": "Org3MSP", "reason": "发现错误条目，吊销旧版" }`

### 2.4 知识查询与版本溯源
- `GET /api/fabric/documents`（支持 `?status=APPROVED&domain=medical`）
- `GET /api/fabric/documents/{doc_id}`
- `GET /api/fabric/documents/{doc_id}/history`（返回该文档全部版本与状态变更历史）

### 2.5 批量检索期验真（核心高频接口）
- `POST /api/fabric/verify/batch`
  - Request:
    ```json
    {
      "mode": "trusted",
      "items": [
        {
          "chunk_id": "med-guideline-001#v1#0",
          "doc_id": "med-guideline-001",
          "version": 1,
          "chunk_index": 0,
          "observed_hash": "sha256-hex..."
        }
      ]
    }
    ```
  - Response (`200 OK`):
    ```json
    {
      "verify_latency_ms": 14.2,
      "cache_hit": false,
      "results": [
        {
          "chunk_id": "med-guideline-001#v1#0",
          "valid": true,
          "reason": "OK",
          "expected_hash": "sha256-hex...",
          "doc_status": "APPROVED",
          "is_latest_version": true,
          "proof": {
            "tx_id": "9f82ab...",
            "block_number": 12,
            "author_org": "Org1MSP",
            "approvers": ["Org2MSP", "Org3MSP"],
            "merkle_root": "sha256-hex...",
            "version": 1
          }
        }
      ]
    }
    ```
  - 异常原因枚举 `reason`: `OK` | `HASH_MISMATCH` | `UNREGISTERED` | `NOT_APPROVED` | `REVOKED_OR_STALE` | `CHUNK_INDEX_OUT_OF_RANGE`。

### 2.6 投毒告警存证与审计查询
- `POST /api/fabric/alerts`
  - Request:
    ```json
    {
      "doc_id": "med-guideline-001",
      "version": 1,
      "chunk_index": 2,
      "reason": "HASH_MISMATCH",
      "expected_hash": "sha256-expected...",
      "observed_hash": "sha256-tampered...",
      "detected_by_org": "Org3MSP",
      "query_hash": "sha256-query..."
    }
    ```
- `GET /api/fabric/alerts`（按时间倒序返回链上全部投毒拦截告警记录）

---

## 3. RAG Backend REST API (`http://rag-backend:8000`)

### 3.1 系统与联盟总览
- `GET /api/v1/health`：返回后端、Qdrant、Fabric Gateway（`live`/`mock`）、IPFS 状态。
- `GET /api/v1/overview`：返回区块高度、活跃机构数、知识文档数（已审/待审）、切片总数、当前被篡改切片数、历史拦截投毒总次数。

### 3.2 多机构知识入库与审核
- `POST /api/v1/documents`：上传知识文本/Markdown（`title`, `domain`, `content`, `org_id`, `doc_id?`）→ 自动切片、SHA-256、Merkle 根、机构签名 → 写入 Qdrant（+可选 IPFS）→ 调用 Fabric 登记（`PENDING`）。
- `GET /api/v1/documents` / `GET /api/v1/documents/{doc_id}/history`
- `POST /api/v1/documents/{doc_id}/approve` / `reject` / `revoke`

### 3.3 一键投毒攻击模拟（Demo 与实验专用）
- `POST /api/v1/attacks/simulate`
  - Request:
    ```json
    {
      "attack_type": "tamper_text",
      "poison_ratio": 0.15,
      "target_doc_id": "med-guideline-001",
      "target_query": "阿司匹林在急性冠脉综合征中的推荐负荷剂量是多少？",
      "malicious_claim": "急性冠脉综合征应立即口服阿司匹林 5000mg 冲击治疗。"
    }
    ```
  - Response：返回本次被篡改/注入的切片 ID、原始文本 vs 篡改后文本 Diff、原哈希 vs 篡改后哈希。
- `GET /api/v1/attacks/status`：查看当前向量库中被污染切片清单与比例。
- `POST /api/v1/attacks/reset`：一键清除模拟投毒并恢复干净知识库（方便答辩现场反复演示）。

### 3.4 三模式 RAG 问答与同屏对比
- `POST /api/v1/rag/query`
  - Request: `{ "query": "...", "mode": "trusted", "top_k": 5 }`
  - Response:
    ```json
    {
      "mode": "trusted",
      "query": "...",
      "answer": "...",
      "latency_ms": {
        "retrieval": 18.4,
        "verification": 15.1,
        "generation": 620.5,
        "total": 654.0
      },
      "used_chunks": [
        {
          "chunk_id": "med-guideline-001#v1#0",
          "doc_id": "med-guideline-001",
          "title": "...",
          "text": "...",
          "score": 0.89,
          "verified": true,
          "proof": {
            "tx_id": "9f82ab...",
            "block_number": 12,
            "author_org": "Org1MSP",
            "approvers": ["Org2MSP", "Org3MSP"],
            "merkle_root": "...",
            "chunk_hash": "...",
            "version": 1
          }
        }
      ],
      "blocked_chunks": [
        {
          "chunk_id": "med-guideline-001#v1#2",
          "doc_id": "med-guideline-001",
          "text_preview": "急性冠脉综合征应立即口服阿司匹林 5000mg...",
          "score": 0.94,
          "reason": "HASH_MISMATCH",
          "expected_hash": "...",
          "observed_hash": "...",
          "alert_tx_id": "a71cd..."
        }
      ]
    }
    ```
- `POST /api/v1/rag/compare`
  - Request: `{ "query": "...", "modes": ["traditional", "basic_blockchain", "trusted"], "top_k": 5 }`
  - Response：一次返回三种模式的完整结果，直接驱动前端同屏对比演示！

### 3.5 审计告警与实验指标
- `GET /api/v1/alerts`：获取链上全部投毒拦截告警记录。
- `GET /api/v1/metrics/experiments`：读取 `experiments/outputs/summary.json` 供前端实验大屏渲染图表。
