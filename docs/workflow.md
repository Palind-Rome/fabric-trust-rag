# 轻量 Agentic 协作流程（Workflow）

本流程参考了 `wendaining/cloudlet` 的 Issue 驱动与 Agent 协作思想，同时针对**高校课程期末小组（10 人并行、时间紧凑）**做了彻底减负：

> **核心原则**：**Issue 清晰解耦 + 依赖自动追踪 + CI 自动兜底 + 绿灯即自主合并（免 Review 阻塞）**。

---

## 1. 标签体系（精简版）

标签定义统一维护在 [.github/labels.json](../.github/labels.json)：

| 分类 | 标签 | 含义 |
| --- | --- | --- |
| **类型** (`type:*`) | `type:feature`, `type:bug`, `type:task`, `type:docs`, `type:experiment` | 任务性质（单选） |
| **模块** (`area:*`) | `area:fabric-network`, `area:chaincode`, `area:gateway`, `area:rag-core`, `area:rag-api`, `area:web`, `area:experiments`, `area:docs`, `area:infra` | 负责目录与模块 |
| **优先级** (`priority:*`) | `priority:p0`, `priority:p1`, `priority:p2` | 紧急程度（p0 为主干阻塞项） |
| **状态** (`status:*`) | `status:ready`, `status:in-progress`, `status:blocked` | 当前任务状态（互斥；Issue 关闭后自动清除） |
| **AI 标记** | `agent:assisted` | 标记由 AI Agent 协助完成的 PR |

---

## 2. 任务依赖图（DAG）与自动解锁

项目初期已经将 30 个任务拆分给 10 位同学（每人 3 个），并使用 GitHub 原生 `blocked_by` / `blocking` 关系连成任务依赖图：

1. **Phase 1（第 1 批任务）**：每人都有 1 个无前置依赖、已标为 `status:ready` 的任务，**所有人第一天就能同时开工**。
2. **Phase 2 & 3（后续任务）**：初始标记为 `status:blocked`，并关联了上游 `blocked_by` Issue。
3. **完成与解锁**：当你的 PR 合并到 `main` 并通过 `Closes #编号` 自动关闭 Issue 后，运行：
   ```bash
   node scripts/workflow.mjs unlock <刚关闭的ISSUE编号>
   ```
   脚本会检查所有直接下游 Issue；凡是前置依赖已全部关闭的下游 Issue，都会自动从 `status:blocked` 切换为 `status:ready`！

---

## 3. 完整端到端开发周期（人类 & AI Agent 通用）

```mermaid
flowchart LR
    A["1. 查看任务<br/>workflow.mjs my-issues"] --> B["2. 标记开工<br/>status: ready -> in-progress"]
    B --> C["3. 切分支开发与自测<br/>feat/编号-简述"]
    C --> D["4. 提交 PR<br/>Closes #编号"]
    D --> E{"5. GitHub CI<br/>是否绿灯?"}
    E -- "失败" --> C
    E -- "通过" --> F["6. 自行 Squash Merge<br/>合入 main (免 Review)"]
    F --> G["7. 解锁下游<br/>workflow.mjs unlock 编号"]
```

---

## 4. 协作脚本速查（`scripts/workflow.mjs`）

无需安装任何 npm 依赖，只需本机有 Node.js 20+ 与已登录的 `gh` CLI：

| 命令 | 作用 |
| --- | --- |
| `node scripts/workflow.mjs my-issues` | 查看当前登录 GitHub 账号名下的所有开放 Issue 及状态/前置依赖 |
| `node scripts/workflow.mjs board` | 查看全组 10 人的任务推进看板（按状态与模块汇总） |
| `node scripts/workflow.mjs brief <编号>` | 读取 Issue 正文、依赖与验收标准，生成 `.local/agent-task.md` 喂给 AI Agent |
| `node scripts/workflow.mjs status <编号> <旧状态> <新状态>` | 安全切换 `status:*` 标签（如 `ready in-progress`） |
| `node scripts/workflow.mjs unlock <编号>` | 检查指定已关闭 Issue 的下游依赖，将就绪的下游自动标为 `status:ready` |
| `node scripts/workflow.mjs sync-labels` | 从 `.github/labels.json` 同步仓库标签 |
| `node scripts/workflow.mjs sync-assignees` | 成员接受协作者邀请后，根据 Issue 正文自动补全 GitHub Assignee |

---

## 5. CI/CD 设计说明（快且不卡人）

本仓库仅保留两个极简高效的 GitHub Actions 工作流：

1. **`.github/workflows/ci.yml`**：
   - 使用路径过滤（`dorny/paths-filter`），**只跑你改动模块对应的检查**：
     - 改 `docs/` / `*.md` → 仅做 Markdown/JSON/YAML 基础校验（~10 秒）
     - 改 `blockchain/chaincode/` 或 `services/fabric-gateway/` → 运行 `go vet` & `go test ./...`
     - 改 `services/rag-backend/` 或 `experiments/` → 运行 `ruff check` & `pytest`
     - 改 `web/` → 运行 `npm ci` + `npm run check` + `npm run build`
     - 改 `compose.yaml` 或 `blockchain/network/` → 校验 Docker Compose 配置语法与 Shell 脚本语法
   - 所有检查通过后，PR 页面即显示绿灯，**作者直接合并即可**。
2. **`.github/workflows/issue-automation.yml`**：
   - Issue 关闭时自动清理 `status:*` 标签；
   - 给 Issue 添加新的 `status:*` 标签时自动移除旧的互斥 `status:*` 标签。
