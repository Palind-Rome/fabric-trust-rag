# 参与贡献指南（CONTRIBUTING）

欢迎加入 **Fabric-Trust-RAG** 期末小组！本仓库参考了现代化 Agentic Workflow 设计，并针对课程项目做了**极致精简**：**以 Issue 驱动分工、AI Agent 辅助开发、CI 保障基本质量、通过即自行合并到 `main`（无需卡人的 Code Review）**。

---

## 1. 环境准备

### 基础工具（所有成员）
- **Git** 2.30+
- **GitHub CLI (`gh`)**：用于查看 Issue、提交 PR、运行协作脚本（安装后执行 `gh auth login`）
- **Node.js 20+**（用于运行 `scripts/workflow.mjs` 与前端开发）

### 按负责模块安装（只需安装你负责方向的依赖）
- **区块链网络 / 联调**：Docker & Docker Compose
- **智能合约 / Gateway**：Go 1.22+
- **RAG 后端 / 实验评测**：Python 3.11+（推荐使用 `uv` 或 `venv`）
- **前端开发**：Node.js 20+ / npm

### 首次克隆与初始化

```bash
git clone https://github.com/Palind-Rome/fabric-trust-rag.git
cd fabric-trust-rag
make setup
```

`make setup` 会自动配置本地 Git Hooks（`.githooks/commit-msg`）以检查提交信息格式，无需安装笨重的额外依赖。

---

## 2. 日常开发 5 步走

### 第 1 步：查看自己的任务
运行以下命令查看分配给你的 Issue 以及哪些已经 `status:ready`（可直接开工）：

```bash
node scripts/workflow.mjs my-issues
```

你也可以直接把下面这句话发给你的 AI 编程助手（Antigravity / Claude Code / Codex / Cursor）：
> 「请阅读 `AGENTS.md` 和 `.agents/skills/trustrag-issue-workflow/SKILL.md`，查看我名下处于 `status:ready` 的 Issue，领取并帮我完成开发、本地测试和提交 PR。」

或者先生成一份结构化任务简报（写入 `.local/agent-task.md`）：

```bash
node scripts/workflow.mjs brief <ISSUE编号>
```

### 第 2 步：标记开工并切出特性分支

```bash
# 将 Issue 状态切换为进行中
node scripts/workflow.mjs status <ISSUE编号> ready in-progress

# 从最新 main 切出分支
git checkout main && git pull origin main
git checkout -b feat/<ISSUE编号>-short-desc
```

分支命名建议：`feat/<编号>-简述`、`fix/<编号>-简述`、`docs/<编号>-简述`、`exp/<编号>-简述`。

### 第 3 步：编码与本地自测

只在自己负责的模块目录内开发，接口以 [docs/api-contract.md](docs/api-contract.md) 为准。完成后运行对应模块检查：

```bash
make check-docs       # 文档与配置基础检查
make check-go         # Go 链码与 Gateway 格式化 + vet + 单元测试
make check-python     # Python 后端与实验代码 ruff + pytest
make check-web        # 前端 TypeScript + ESLint + Vite 构建
```

提交信息请遵守简洁的 Conventional Commits 格式：

```text
feat(chaincode): 实现知识文档登记与哈希上链
fix(verifier): 修复篡改切片告警字段缺失
docs(report): 补充系统威胁模型章节
exp(ragas): 添加 5%-30% 投毒拦截率评测脚本
```

### 第 4 步：提交 PR（自动关联关闭 Issue）

```bash
git push -u origin HEAD
gh pr create --fill
```

请在 PR 描述第一行保留 `Closes #<ISSUE编号>`（PR 模板已自带），如果有 AI 协助请勾选或添加 `agent:assisted` 标签。

### 第 5 步：CI 变绿后，**自己直接合并到 `main`！**

本项目的核心协作原则是**高效推进、绝不互相阻塞**：
- **不需要找别人 Code Review 或等批准**。
- 只要 PR 页面上的 **CI 检查全部通过（绿勾）**，你就可以直接点击 GitHub 上的 **Squash and merge**（或运行 `gh pr merge --squash --delete-branch`）将代码合入 `main`。
- 合并完成后，运行一次下游依赖刷新，帮依赖你任务的同学解锁他们的下一阶段 Issue：

```bash
node scripts/workflow.mjs unlock <刚关闭的ISSUE编号>
```

---

## 3. 协作小贴士

- **别直接 `git push` 到 `main`**：统一走“分支 → PR → CI 绿灯 → 自己合并”，这样既能跑通自动检查避免把大家的 `main` 搞挂，又完全不耽误效率。
- **遇到跨模块接口需要调整**：先在群里说一声，并在自己的 PR 中同步更新 [docs/api-contract.md](docs/api-contract.md)。
- **需要提前并行开发**：如果下游依赖的上游服务还没合并，先基于 [docs/api-contract.md](docs/api-contract.md) 的 JSON 契约 + Mock 数据开发，等上游合入后再无缝切到真实联调。
- 完整自动化流程、标签体系与脚本说明见 [docs/workflow.md](docs/workflow.md)。
