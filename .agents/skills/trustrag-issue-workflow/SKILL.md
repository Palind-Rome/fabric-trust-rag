---
name: trustrag-issue-workflow
description: 通过 Fabric-Trust-RAG 的 GitHub Issue 依赖图查看并领取可开发任务，按规范完成开发与自测，在 CI 通过后自主合并到 main 并自动解锁下游阻塞任务。
---

# Fabric-Trust-RAG Issue 协作流程

本仓库采用**轻量高效、免 Review 阻塞**的 Agentic Issue Workflow：以 GitHub Issue 的 `blocked_by` / `blocking` 管理任务依赖，以 `status:ready` / `status:in-progress` / `status:blocked` 管理进度。

---

## 1. 查找并领取任务

1. **用户指定了 Issue 编号**：直接检查该 Issue 的详情与前置依赖：
   ```sh
   node scripts/workflow.mjs brief <编号>
   ```
2. **用户未指定编号（自主选取）**：优先查看分配给当前登录用户的开放 Issue：
   ```sh
   node scripts/workflow.mjs my-issues
   ```
   - 优先选择状态为 `status:ready`、优先级更高（`p0` > `p1` > `p2`）、或能解锁最多下游任务的 Issue。
   - 如果某条 `status:blocked` 的 Issue 的前置依赖均已关闭，可先对其前置执行 `node scripts/workflow.mjs unlock <前置编号>` 将其刷新为 `status:ready`。
3. **检查依赖与范围**：
   - 确认所有 `blocked_by` 前置 Issue 均处于 `closed` 状态（除非用户明确要求提前基于 [docs/api-contract.md](../../../docs/api-contract.md) 做 Mock 并行开发）。
   - 阅读任务正文中的目标、负责目录与验收标准。
4. **标记开工**：
   ```sh
   node scripts/workflow.mjs status <编号> ready in-progress
   ```
   然后从最新 `main` 切出特性分支：
   ```sh
   git checkout main && git pull origin main
   git checkout -b feat/<编号>-<简短英文描述>
   ```

---

## 2. 开发与本地验证

1. 严格阅读 [AGENTS.md](../../../AGENTS.md)、[系统架构设计](../../../docs/architecture.md) 与 [统一接口契约](../../../docs/api-contract.md)。
2. 尽量只在当前 Issue 对应的模块目录中修改，避免误改他人正在开发的模块。
3. 编写完功能后，补充对应的单元测试，并运行本模块的本地检查命令（如 `make check-go` / `make check-python` / `make check-web` / `make check-docs`）。
4. 提交信息遵循 Conventional Commits（例如 `feat(chaincode): 实现批量验真接口`），本地 `.githooks/commit-msg` 会自动校验。

---

## 3. 提交 PR 并自主合并到 `main`

1. 推送分支并创建 PR（正文必须包含 `Closes #<编号>`）：
   ```sh
   git push -u origin HEAD
   gh pr create \
     --title "<Conventional Commit 风格标题>" \
     --body "$(cat <<'EOF'
   Closes #<编号>

   ## 改动说明
   - ...

   ## 本地验证结果
   - 运行命令及结果：...

   ## Agent 协作记录
   - 由 AI Agent 协助实施，已完成本地检查。
   EOF
   )" \
     --label "agent:assisted"
   ```
2. **等待 CI 变绿**：
   ```sh
   gh pr checks --watch
   ```
3. **自主合并（无需等待人工 Review）**：
   - 当 CI 全部通过后，经用户确认或授权可直接执行 Squash Merge 并删除远程分支：
     ```sh
     gh pr merge --squash --delete-branch
     ```
   - 合并后切回并更新本地 `main`：
     ```sh
     git checkout main && git pull origin main
     ```

---

## 4. 解锁下游 Issue

PR 合并且关联 Issue 自动关闭后，立即运行下游解锁命令：

```sh
node scripts/workflow.mjs unlock <编号>
```

向用户汇报：
- 已合并的 PR 链接与关闭的 Issue；
- 已自动切换为 `status:ready` 的下游 Issue 列表（以及仍等待其他前置的下游 Issue）。
