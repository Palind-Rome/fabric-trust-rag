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

- **`FABRIC_MODE=mock`（默认）**：全链路使用 `app/mocks/` 的内存实现（mock 账本 + 内存向量库 + 确定性抽取式生成器），无需 Qdrant / Fabric / LLM API Key 即可跑通「上传 → 多机构背书 → 投毒 → 三模式对比 → 告警上链 → 一键恢复」。所有统计与问答响应都会用 `data_source=mock` 显式标注数据来源。
- **`FABRIC_MODE=live`**：需接入真实 Qdrant（#16）、验真中间件（#17）、RAG 引擎（#18）与 Fabric Gateway（#10）。未接入的依赖统一返回 `503 DEPENDENCY_UNAVAILABLE` 并在 `required_issue` 中指明解锁 Issue，**不会返回伪造数据**。

`app/mocks/` 通过 `app/api/deps.py` 中的协议注入，上游模块合并后只需在 `app/main.py` 的 `create_app()` 传入真实实现即可切换，路由与契约无需改动。

