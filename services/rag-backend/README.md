# RAG 后端与防投毒验真服务 (`services/rag-backend`)

- **协作分工**：
  - `@xswt442-cmd`：`app/crypto/`（确定性切片、SHA-256、Merkle Tree、机构签名）、`app/ingestion/`（入库编排与可选 IPFS 存证）
  - `@chiyuuu0123`：`app/retrieval/`（Qdrant 封装、Embedding/LLM 适配、三模式 RAG 引擎）、`app/verifier/`（检索期链上验真拦截中间件与告警上报）
  - `@onnisama`：`app/api/`（FastAPI 路由骨架、配置管理、总览/审核/对比问答 API）、`app/attack/`（4 类投毒攻击模拟、Diff 对比与一键重置）、`app/mocks/`（mock 模式内存实现）
- **接口契约**：见 [docs/api-contract.md](../../docs/api-contract.md#3-rag-backend-rest-api-httprag-backend8000)。

## 本地运行

```sh
cd services/rag-backend
python -m venv .venv
.venv/Scripts/python -m pip install -r requirements.txt ruff pytest   # Windows
.venv/Scripts/python -m uvicorn app.main:app --reload --port 8000
```

- **`FABRIC_MODE=mock` + `QDRANT_MODE=memory`（默认）** 使用内置的演示账本、样本和问答替身，可离线运行。
- **`FABRIC_MODE=mock` + `QDRANT_MODE=remote`** 通过 `QDRANT_URL` 和 `FABRIC_GATEWAY_URL` 连接独立 Qdrant 与 Go Gateway 的模拟账本。统计与审计响应保留 `data_source=mock`。
- **`FABRIC_MODE=live` + `QDRANT_MODE=remote`** 使用同一问答引擎与审计读取器。需要 Gateway 的真实 Fabric 适配（#11）。验真和读取告警前会核对 Gateway 模式，模式不一致时返回 `503 DEPENDENCY_UNAVAILABLE`。

使用独立 Qdrant 时，知识资料由入库服务（#15）或业务调用方写入对应集合，并在同一 Gateway 登记。内置演示资料只在默认的全内存组合中加载。
