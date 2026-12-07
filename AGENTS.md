# Agent 工作约定

本项目 **Fabric-Trust-RAG** 是一个 10 人协作的「区块链导论」期末系统工程项目（Go + Python + React + Hyperledger Fabric 2.5 + Qdrant）。
所有开发任务以 GitHub Issue 为唯一事实来源，采用**轻量高效的 Agentic Workflow（自主开发、CI 通过即可自行合并到 `main`，无需等待人工 Review）**。

---

## 1. 开始工作前

1. 按需阅读以下核心文档（不要凭空猜测接口和目录结构）：
   - [CONTRIBUTING.md](CONTRIBUTING.md)（分支、提交、自合并流程）
   - [系统架构设计](docs/architecture.md)（整体分层、威胁模型、数据结构）
   - [统一接口契约](docs/api-contract.md)（Fabric Gateway / RAG Backend / Frontend 之间的 JSON 协议）
2. 遵循 [Issue 协作 Skill](.agents/skills/trustrag-issue-workflow/SKILL.md) 执行任务领取、状态更新与下游解锁：
   - 确认目标 Issue 处于 `status:ready` 或 `status:in-progress`，且前置依赖（`blocked_by`）均已关闭。
   - 若组员明确指定某个 Issue，直接执行该 Issue；否则优先选择归属当前用户的 `status:ready` Issue。
3. 检查当前 git 工作区状态，保留用户尚未提交的本地更改，切勿覆盖他人目录中无关的文件。

---

## 2. 目录归属与防冲突边界

为保证 10 人 + 多个 AI Agent 高效并行且极少产生合并冲突，请严格在当前 Issue 对应的模块目录内修改：

| 模块 | 目录 | 主要技术栈 |
| --- | --- | --- |
| 许可链网络与 PKI | `blockchain/network/` | Shell / Docker / Fabric 2.5 |
| 智能合约 | `blockchain/chaincode/` | Go 1.22+ (`fabric-contract-api-go`) |
| 区块链网关 | `services/fabric-gateway/` | Go 1.22+ (`fabric-gateway`, HTTP REST) |
| RAG 后端服务 | `services/rag-backend/` | Python 3.11+ (FastAPI, Qdrant, pytest, ruff) |
| 前端演示大屏 | `web/` | TypeScript + React 19 + Vite + Tailwind CSS |
| 实验评测与数据 | `experiments/` | Python 3.11+ (RAGAs, matplotlib/plotly) |
| 文档、契约与报告 | `docs/`, `api/` | Markdown / OpenAPI / Mermaid |

- **接口契约先于实现**：如果需要变更跨服务 JSON 字段，必须同步更新 [docs/api-contract.md](docs/api-contract.md)（及 `api/openapi.yaml`），并在 PR 说明中显式标注。
- **双模兼容原则**：`services/fabric-gateway` 与 `services/rag-backend` 均支持离线 `mock` 模式（用于本地快速开发和 CI 自动测试）与真实 `live` 模式（连接真实 Fabric 2.5 / Qdrant / LLM，用于答辩演示与实验数据采集）。**禁止把 mock 数据伪装成 live 实验结果**。

---

## 3. 编码与工程质量要求

1. **快速失败（Fail Fast）**：入口处校验参数、签名、哈希与配置；发现篡改、未授权或必需依赖缺失时立即显式报错并记录上下文，**禁止吞掉异常或在验真失败时静默放行脏切片**。
2. **安全与可复现**：
   - 严禁将任何真实 API Key、私钥硬编码到仓库中，统一通过环境变量与 `.env.example` 管理（仅演示/测试用本地生成的开发证书可放在约定目录并标明用途）。
   - 切片规范化、SHA-256 哈希和 Merkle Tree 计算必须具备确定性（Deterministic），保证前后端、Go 链码与 Python 服务计算结果完全一致。
3. **测试必须随代码交付**：
   - 新增或修改核心逻辑时必须补充单元测试（Go `*_test.go` / Python `pytest` / Web `vitest` 或类型检查 + build）。
   - 验真中间件与防投毒逻辑必须覆盖**正常通过、文本篡改拦截、未审核拦截、版本过期拦截、告警上链**等关键路径。
4. **命名与注释**：代码标识符、API 字段、文件名保持英文；文档、注释、提交信息与 UI 展示使用清晰自然的中文。

---

## 4. 提交、PR 与自主合并流程（核心简化）

1. **拉最新 `main` 并建分支**：
   ```sh
   git checkout main && git pull origin main
   git checkout -b feat/<issue编号>-<简短英文描述>
   ```
2. **提交规范**：遵循 Conventional Commits（本地 `.githooks/commit-msg` 自动校验）：
   - `feat(chaincode): 实现多机构背书审核合约`
   - `fix(verifier): 修复空切片列表导致 Merkle 根校验异常`
   - `docs(api): 补充投毒攻击模拟接口字段说明`
   - `test(rag): 补充检索期篡改拦截回归测试`
3. **本地验证**：提交前运行改动模块对应的检查命令（见 `Makefile`），确保全部通过。
4. **创建 PR 并自主合并**：
   - 使用 `Closes #<编号>` 关联 Issue，建议打上 `agent:assisted` 标签，简要写明改动内容和实际验证命令/结果。
   - **不需要等待他人 Code Review！** 只要 GitHub Actions CI 全部变绿，组员（或在用户明确授权下的 Agent）即可直接执行 **Squash and merge** 合并到 `main` 并删除特性分支：
     ```sh
     gh pr merge <PR编号> --squash --delete-branch
     ```
5. **合并后解锁下游**：确认 PR 已合并且 Issue 已自动关闭后，按 [Issue 协作 Skill](.agents/skills/trustrag-issue-workflow/SKILL.md) 检查下游 `blocking` Issue，将前置全部完成的下游任务从 `status:blocked` 更新为 `status:ready`。
