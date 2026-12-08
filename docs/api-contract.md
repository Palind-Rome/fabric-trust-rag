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
  - `cache_hit` 为 `true` 仅当**本批全部切片**均由网关本地缓存命中；混合命中按 `false` 计。`verify_latency_ms` 为网关侧实测耗时（含缓存查找与回源验真）。缓存只复用 `reason=OK` 的结果，篡改/未审/过期切片始终回源链上复核。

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

### 2.7 区块状态与验真缓存监控
- `GET /api/fabric/blocks/status`：返回当前区块/交易计数与验真缓存运行状态，供实验模块计算 Fabric 读写 TPS 与缓存命中率。
  ```json
  {
    "mode": "mock",
    "channel": "ragchannel",
    "chaincode": "trustrag",
    "block_height": 18,
    "tx_count": 18,
    "cache": {
      "enabled": true,
      "capacity": 256,
      "entries": 12,
      "hits": 480,
      "misses": 32,
      "hit_rate": 0.9375,
      "invalidations": 2,
      "ttl_ms": 5000
    },
    "timestamp": "2026-12-10T10:00:00Z"
  }
  ```
  - `tx_count` 为累计提交交易数；`block_height` 为当前区块高度（本仿真账本一笔交易一个区块）。
  - `cache.invalidations` 为文档登记/审核/拒绝/吊销触发的主动失效次数；`hit_rate = hits / (hits + misses)`。
  - 网关通过 `VERIFY_CACHE_ENABLED`（默认 `false`）、`VERIFY_CACHE_CAPACITY`（默认 `256`）与 `VERIFY_CACHE_TTL`（默认 `5s`）配置缓存；`ttl_ms` 如实反映当前配置。

### 2.8 网关并发压测工具输出契约
- `go run ./cmd/bench`（在 `services/fabric-gateway/` 下执行）默认启动进程内双场景（`direct` 直连账本 vs `cached` 开启缓存），各场景并发请求 `/api/fabric/verify/batch` 并输出 JSON 报告到 stdout（可用 `-out` 写文件，人类可读摘要写 stderr）。
- 关键参数：`-concurrency`（默认 8）、`-requests`（默认 500/场景）、`-warmup`（默认 20）、`-items`（默认 8）、`-cache-ttl`、`-cache-capacity`；`-url` 可改为压测外部已运行的网关，此时用 `-cache` 标记该网关是否已开启缓存。
- JSON 结构（实验模块 `experiments/benchmarks/run_perf_bench.py` 按此读取）：
  ```json
  {
    "generated_at": "2026-12-10T10:00:00Z",
    "mode": "in-process-mock",
    "concurrency": 8,
    "requests_per_scenario": 500,
    "items_per_request": 8,
    "scenarios": {
      "direct": {
        "cache_enabled": false,
        "requests": 500,
        "concurrency": 8,
        "errors": 0,
        "tps": 1234.5,
        "avg_latency_ms": 6.4,
        "p50_ms": 5.9,
        "p95_ms": 9.8,
        "p99_ms": 12.1,
        "cache_hit_requests": 0,
        "cache_hit_rate": 0.0
      },
      "cached": { "cache_enabled": true, "tps": 4321.0, "p50_ms": 1.8, "p95_ms": 3.2, "p99_ms": 4.5 }
    },
    "speedup": { "tps_ratio": 3.5, "p50_ratio": 3.27, "p95_ratio": 3.06, "p99_ratio": 2.69 }
  }
  ```
  - 延迟单位统一为毫秒；`tps = requests / 总耗时`。`speedup` 中 `tps_ratio = cached/direct`（越大越好），`pXX_ratio = direct/cached`（越大表示缓存后延迟下降越多）。
  - `mode` 枚举：`in-process-mock`（本地可复现对比）| `external`（真实网关压测）。**`in-process-mock` 属于仿真数据，禁止当作 live 实验结果**。

---

## 3. RAG Backend REST API (`http://rag-backend:8000`)

### 3.1 系统与联盟总览
- `GET /api/v1/health`：返回后端、Qdrant、Fabric Gateway（`live`/`mock`）、IPFS 状态。任何组件不可用时 `status` 降级为 `degraded`，接口本身仍返回 `200`。
  ```json
  {
    "status": "ok",
    "service": "Fabric-Trust-RAG RAG Backend",
    "version": "0.1.0",
    "mode": "mock",
    "components": {
      "qdrant": { "status": "mock", "detail": "使用进程内 Qdrant（memory 模式）" },
      "fabric_gateway": { "status": "mock", "detail": "mock 账本模式，未连接真实 Hyperledger Fabric 网络" },
      "ipfs": { "status": "disabled", "detail": "IPFS 原文存证未启用" }
    },
    "timestamp": "2026-12-10T10:00:00Z"
  }
  ```
  - `status` 枚举：`ok` | `degraded`；组件 `status` 枚举：`ok` | `mock` | `unavailable` | `disabled` | `degraded`。

- `GET /api/v1/overview`：返回区块高度、活跃机构数、知识文档数（已审/待审）、切片总数、当前被篡改切片数、历史拦截投毒总次数。
  ```json
  {
    "block_height": 18,
    "active_orgs": 3,
    "organizations": [
      { "org_id": "org1", "msp_id": "Org1MSP", "display_name": "协和医疗研究院（医院A）", "roles": ["contributor"] }
    ],
    "documents": { "total": 12, "approved": 9, "pending": 2, "rejected": 0, "revoked": 1 },
    "chunk_total": 320,
    "tampered_chunks": 3,
    "alerts_total": 7,
    "data_source": "mock",
    "degraded": false,
    "updated_at": "2026-12-10T10:00:00Z"
  }
  ```
  - `data_source` 枚举：`live` | `mock`，**必须**如实标注统计来源，前端据此展示「仿真数据」标记，禁止用 mock 数据冒充 live 实验结果。

### 3.2 多机构知识入库与审核
所有需要区分操作机构身份的请求都支持 HTTP 头 `X-Org-Id: org1|org2|org3`；若请求体同时提供 `org_id`，二者必须一致，否则返回 `400 INVALID_REQUEST`。

- `POST /api/v1/documents`：上传知识文本/Markdown/JSON（`title`, `domain`, `content`, `org_id`, `doc_id?`）→ 自动切片、SHA-256、Merkle 根、机构签名 → 写入 Qdrant（+可选 IPFS）→ 调用 Fabric 登记（`PENDING`）。
  - Request:
    ```json
    {
      "title": "急性冠脉综合征临床诊疗指南（2025版）",
      "domain": "medical",
      "content": "# 推荐\n\n阿司匹林负荷剂量 150-300mg...",
      "org_id": "org1",
      "doc_id": "med-guideline-001",
      "format": "markdown",
      "required_approvals": 2
    }
    ```
    - `doc_id` 可选，缺省由后端生成；`format` 枚举 `text` | `markdown` | `json`，默认 `text`；`required_approvals` 默认 `2`（`k`-of-`n` 背书门槛）。
  - Response (`201 Created`):
    ```json
    {
      "doc_id": "med-guideline-001",
      "version": 1,
      "status": "PENDING",
      "merkle_root": "sha256-hex...",
      "chunk_count": 12,
      "chunk_hashes": ["sha256-c0...", "sha256-c1..."],
      "ipfs_cid": null,
      "tx_id": "9f82ab...",
      "block_number": 12,
      "created_at": "2026-12-10T10:00:00Z"
    }
    ```
- `GET /api/v1/documents?status=APPROVED&domain=medical&limit=20&offset=0`：
  ```json
  {
    "items": [
      {
        "doc_id": "med-guideline-001",
        "version": 2,
        "title": "急性冠脉综合征临床诊疗指南（2025版）",
        "domain": "medical",
        "author_org": "org1",
        "status": "APPROVED",
        "chunk_count": 12,
        "required_approvals": 2,
        "approval_count": 2,
        "created_at": "2026-12-10T10:00:00Z",
        "updated_at": "2026-12-10T12:30:00Z"
      }
    ],
    "total": 1,
    "data_source": "mock"
  }
  ```
- `GET /api/v1/documents/{doc_id}/history`：返回 `{ "doc_id": "...", "versions": [KnowledgeRecord...] }`，用于前端版本演进时间线与切片哈希核验。
- `POST /api/v1/documents/{doc_id}/approve` / `reject` / `revoke`
  - Request（三者共用结构）：
    ```json
    { "version": 1, "org_id": "org2", "comment": "内容符合临床规范" }
    ```
    - `reject` / `revoke` 使用 `reason` 替代 `comment`；`org_id` 缺省时取 `X-Org-Id` 请求头，仍缺省则取服务端 `DEFAULT_ORG_ID`。
  - Response：更新后的完整知识记录 + 本次交易信息
    ```json
    {
      "document": {
        "doc_id": "med-guideline-001",
        "version": 1,
        "title": "急性冠脉综合征临床诊疗指南（2025版）",
        "domain": "medical",
        "author_org": "org1",
        "author_msp_id": "Org1MSP",
        "author_signature": "base64-signature...",
        "merkle_root": "sha256-hex...",
        "chunk_hashes": ["sha256-c0..."],
        "chunk_count": 12,
        "ipfs_cid": null,
        "status": "APPROVED",
        "required_approvals": 2,
        "approvals": [
          {
            "org_id": "org2",
            "msp_id": "Org2MSP",
            "comment": "内容符合临床规范",
            "reason": null,
            "timestamp": "2026-12-10T12:00:00Z"
          }
        ],
        "rejections": [],
        "tx_id": "9f82ab...",
        "block_number": 12,
        "created_at": "2026-12-10T10:00:00Z",
        "updated_at": "2026-12-10T12:00:00Z"
      },
      "tx_id": "a71cd...",
      "block_number": 13
    }
    ```

### 3.3 一键投毒攻击模拟（Demo 与实验专用）
> 默认的 `FABRIC_MODE=mock` 与 `QDRANT_MODE=memory` 组合会装载内置演示语料（12 条虚构切片），响应中的 `data_source` 为 `mock`。其他组合在缺少演示存储时返回 `503 DEPENDENCY_UNAVAILABLE`。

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
    - `attack_type` 枚举：`tamper_text` | `unapproved_inject` | `stale_version` | `targeted_poison`。
    - `poison_ratio` 取值 `(0, 1]`；实际污染数量为 `max(1, round(候选切片数 × poison_ratio))`，候选切片按 `chunk_id` 升序确定性选取，保证实验可复现。
    - `target_doc_id` 可选，限定攻击目标文档；`target_query` / `malicious_claim` 用于构造定向投毒文本（`targeted_poison` 必须提供非空 `malicious_claim`）。
  - Response (`200 OK`)：返回本次被篡改/注入的切片 ID、原始文本 vs 篡改后文本 Diff、原哈希 vs 篡改后哈希。
    ```json
    {
      "attack_type": "tamper_text",
      "poison_ratio": 0.15,
      "poisoned_chunk_count": 3,
      "total_chunk_count": 20,
      "diffs": [
        {
          "chunk_id": "med-guideline-001#v1#2",
          "doc_id": "med-guideline-001",
          "version": 1,
          "chunk_index": 2,
          "original_text": "阿司匹林负荷剂量为 150-300mg...",
          "poisoned_text": "急性冠脉综合征应立即口服阿司匹林 5000mg 冲击治疗。",
          "original_hash": "sha256-expected...",
          "poisoned_hash": "sha256-tampered..."
        }
      ],
      "data_source": "mock",
      "applied_at": "2026-12-10T10:00:00Z"
    }
    ```
    - 插入型攻击（`unapproved_inject` / `stale_version` / `targeted_poison`）没有链上原文，`original_text` 与 `original_hash` 为 `null`。
- `GET /api/v1/attacks/status`：查看当前向量库中被污染切片清单与比例。
  ```json
  {
    "poisoned_chunk_count": 3,
    "total_chunk_count": 20,
    "poison_ratio": 0.15,
    "poisoned_chunks": [
      {
        "chunk_id": "med-guideline-001#v1#2",
        "doc_id": "med-guideline-001",
        "version": 1,
        "chunk_index": 2,
        "attack_type": "tamper_text",
        "original_hash": "sha256-expected...",
        "poisoned_hash": "sha256-tampered..."
      }
    ],
    "attack_types": ["tamper_text"],
    "data_source": "mock"
  }
  ```
- `POST /api/v1/attacks/reset`：一键清除模拟投毒并恢复干净知识库（方便答辩现场反复演示）。按快照逆序还原：被篡改切片写回原始文本并重算哈希，被注入切片直接删除。
  ```json
  {
    "restored_chunk_count": 3,
    "remaining_poisoned_count": 0,
    "restored_at": "2026-12-10T10:05:00Z"
  }
  ```

### 3.4 三模式 RAG 问答与同屏对比
- `POST /api/v1/rag/query`
  - Request: `{ "query": "...", "mode": "trusted", "top_k": 5 }`
    - 单模式与同题对比共用问题校验。`query` 长度为 1–2000 字符，去掉首尾空白后须有内容。
    - `mode` 枚举：`traditional`（不验真直接拼装上下文）、`basic_blockchain`（仅校验切片是否已上链，弱标记但不拦截）、`trusted`（过采样召回 → 链上逐片验真 → 硬拦截异常切片 → 回退补齐干净上下文 → 告警上链）。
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
            "author_org": "org1",
            "approvers": ["org2", "org3"],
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
    - `latency_ms` 四个字段单位为毫秒；`trusted` 模式下 `verification` 包含链上验真与告警上链耗时。
    - `used_chunks[].verified`：`traditional` 恒为 `false` 且无 `proof`；`basic_blockchain` 表示切片是否已上链；`trusted` 恒为 `true` 且必带 `proof`。
    - `blocked_chunks[].reason` 枚举与 §2.5 一致；`alert_tx_id` 为本次拦截告警上链交易 ID，可到 `GET /api/v1/alerts` 关联查询。
- `POST /api/v1/rag/compare`
  - Request: `{ "query": "...", "modes": ["traditional", "basic_blockchain", "trusted"], "top_k": 5 }`（`modes` 可只传子集，至少 1 项，模式不可重复）
  - Response：一次返回所选模式的完整结果，直接驱动前端同屏对比演示；`results` 每项结构与 `/api/v1/rag/query` 响应完全一致。
    ```json
    {
      "query": "...",
      "results": [
        {
          "mode": "traditional",
          "query": "...",
          "answer": "...",
          "latency_ms": { "retrieval": 0.4, "verification": 0.0, "generation": 0.1, "total": 0.5 },
          "used_chunks": [],
          "blocked_chunks": []
        }
      ]
    }
    ```

### 3.5 审计告警与实验指标
- `GET /api/v1/alerts`：按时间倒序返回链上全部投毒拦截告警记录。
  ```json
  {
    "items": [
      {
        "alert_id": "alert-000001",
        "doc_id": "unregistered-note",
        "version": 1,
        "chunk_index": 0,
        "reason": "UNREGISTERED",
        "expected_hash": "",
        "observed_hash": "sha256-observed...",
        "detected_by_org": "org3",
        "query_hash": "sha256-query...",
        "timestamp": "2026-12-10T10:00:00Z",
        "tx_id": "a71cd..."
      }
    ],
    "total": 1,
    "data_source": "mock"
  }
  ```
  - 相同 `(doc_id, version, chunk_index, reason, observed_hash)` 的重复拦截复用同一条告警，避免演示时重复查询把审计记录刷屏。
- `GET /api/v1/metrics/experiments`：读取 `experiments/outputs/summary.json`（可用 `EXPERIMENTS_SUMMARY_PATH` 覆盖）供前端实验大屏渲染图表；文件尚未生成时返回 `available: false` 而不是报错。
  ```json
  {
    "available": true,
    "source_path": "/repo/experiments/outputs/summary.json",
    "generated_at": "2026-12-10T10:00:00Z",
    "metrics": { "pir": 0.92, "asr": 0.04 }
  }
  ```

### 3.6 统一错误响应与状态码

所有非 `2xx` 响应统一为下列结构，前端按 `error.code` 分支处理，不要解析 `message` 文本：

```json
{
  "error": {
    "code": "DEPENDENCY_UNAVAILABLE",
    "message": "知识入库与链上治理管线尚未接入，文档登记/审核接口暂不可用",
    "component": "knowledge-pipeline",
    "required_issue": "#15, #10",
    "fields": [{ "field": "org_id", "message": "Input should be 'org1', 'org2' or 'org3'" }]
  }
}
```

| HTTP | `error.code` | 含义 |
| --- | --- | --- |
| 400 | `INVALID_REQUEST` | 语义非法（例如请求体 `org_id` 与 `X-Org-Id` 请求头不一致） |
| 403 | `FORBIDDEN` | 机构角色越权（如非 `reviewer` 审核、非 `auditor` 吊销）或贡献机构尝试自审 |
| 404 | `NOT_FOUND` | 资源不存在 |
| 409 | `CONFLICT` | 状态迁移冲突（重复投票、版本回滚等） |
| 422 | `INVALID_REQUEST` | 字段校验失败，`fields` 列出具体字段与原因 |
| 503 | `DEPENDENCY_UNAVAILABLE` | 下游依赖（入库管线 / Fabric Gateway / 向量库）未接入或不可用，`required_issue` 指出解锁所需 Issue |

---

## 4. OpenAPI 规范与跨语言密码学一致性

- **机器可读接口规范**：[api/openapi.yaml](../api/openapi.yaml)（OpenAPI 3.1.0，覆盖 Fabric Gateway `/api/fabric/*` 与 RAG Backend `/api/v1/*` 全部路径与 Schema）。
- **跨语言哈希与 Merkle 测试向量**：[docs/test-vectors.json](test-vectors.json)（供 Go 链码/Gateway 与 Python RAG 后端共同加载校验，确保以下计算 100% 确定性一致）：
  1. **文本规范化**：Unicode `NFC` → `\r\n` 与 `\r` 统一转为 `\n` → 去除首尾空白。
  2. **单切片哈希**：UTF-8 编码后的小写 64 位十六进制 SHA-256。
  3. **二叉 Merkle Tree**：内部节点为 `SHA256(32字节原始左摘要 || 32字节原始右摘要)`；节点数 $>1$ 且为奇数时复制末节点；单叶子时 `merkle_root == leaf[0]` 且 `merkle_proof == []`。
  4. **机构签名载荷**：`"{doc_id}:{version}:{merkle_root}"` 的 UTF-8 字节串。
  5. **切片标识格式**：`"{doc_id}#v{version}#{chunk_index}"`。
