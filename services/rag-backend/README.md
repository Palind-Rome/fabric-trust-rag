# RAG 后端与防投毒验真服务 (`services/rag-backend`)

- **协作分工**：
  - `@xswt442-cmd`：`app/crypto/`（确定性切片、SHA-256、Merkle Tree、机构签名）、`app/ingestion/`（入库编排与可选 IPFS 存证）
  - `@chiyuuu0123`：`app/retrieval/`（Qdrant 封装、Embedding/LLM 适配、三模式 RAG 引擎）、`app/verifier/`（检索期链上验真拦截中间件与告警上报）
  - `@onnisama`：`app/api/`（FastAPI 路由骨架、配置管理、总览/审核/对比问答 API）、`app/attack/`（4 类投毒攻击模拟、Diff 对比与一键重置）
- **接口契约**：见 [docs/api-contract.md](../../docs/api-contract.md#3-rag-backend-rest-api-httprag-backend8000)。
