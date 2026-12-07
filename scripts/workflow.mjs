#!/usr/bin/env node
/**
 * Fabric-Trust-RAG 轻量级 Agentic 协作 CLI（零外部依赖，仅需 Node.js 20+ 与 gh CLI）
 *
 * 用法：
 *   node scripts/workflow.mjs my-issues [github_login]
 *   node scripts/workflow.mjs board
 *   node scripts/workflow.mjs brief <issue_number>
 *   node scripts/workflow.mjs status <issue_number> <from_status> <to_status>
 *   node scripts/workflow.mjs unlock <closed_issue_number>
 *   node scripts/workflow.mjs sync-labels
 *   node scripts/workflow.mjs sync-assignees
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const VALID_STATUSES = new Set(['ready', 'in-progress', 'blocked']);

function gh(args, { parseJson = false, allowFail = false } = {}) {
  try {
    const out = execFileSync('gh', args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    if (!parseJson) return out;
    return out ? JSON.parse(out) : null;
  } catch (err) {
    if (allowFail) return null;
    const msg = err.stderr ? err.stderr.toString().trim() : err.message;
    console.error(`[workflow] gh ${args.join(' ')} 失败:\n${msg}`);
    process.exit(1);
  }
}

function getRepoSlug() {
  if (process.env.GITHUB_REPOSITORY) return process.env.GITHUB_REPOSITORY;
  return gh(['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']);
}

function getCurrentLogin() {
  return gh(['api', 'user', '--jq', '.login']);
}

function getAllOpenIssues(repo) {
  const items = gh(
    ['api', '--paginate', `repos/${repo}/issues?state=open&per_page=100`],
    { parseJson: true }
  );
  return (items || []).filter((item) => !item.pull_request);
}

function getBlockedBy(repo, num) {
  return (
    gh(['api', '--paginate', `repos/${repo}/issues/${num}/dependencies/blocked_by`], {
      parseJson: true,
      allowFail: true,
    }) || []
  );
}

function getBlocking(repo, num) {
  return (
    gh(['api', '--paginate', `repos/${repo}/issues/${num}/dependencies/blocking`], {
      parseJson: true,
      allowFail: true,
    }) || []
  );
}

function extractOwnerFromBody(body = '') {
  const match = body.match(/负责成员\*{0,2}[：:]\s*@([A-Za-z0-9-]+)/);
  return match ? match[1] : null;
}

function getLabelWithPrefix(issue, prefix) {
  const found = (issue.labels || []).find((l) => l.name.startsWith(prefix));
  return found ? found.name : '-';
}

function cmdMyIssues(targetLogin) {
  const repo = getRepoSlug();
  const login = targetLogin || getCurrentLogin();
  const issues = getAllOpenIssues(repo);

  const mine = issues.filter((issue) => {
    const assigned = (issue.assignees || []).some(
      (a) => a.login.toLowerCase() === login.toLowerCase()
    );
    const bodyOwner = extractOwnerFromBody(issue.body || '');
    return assigned || (bodyOwner && bodyOwner.toLowerCase() === login.toLowerCase());
  });

  if (mine.length === 0) {
    console.log(`仓库 ${repo} 中未找到分配给 @${login} 的开放 Issue。`);
    return;
  }

  console.log(`\n@${login} 在 ${repo} 中的开放任务（共 ${mine.length} 项）：\n`);
  for (const issue of mine.sort((a, b) => a.number - b.number)) {
    const status = getLabelWithPrefix(issue, 'status:');
    const priority = getLabelWithPrefix(issue, 'priority:');
    const area = getLabelWithPrefix(issue, 'area:');
    const deps = getBlockedBy(repo, issue.number);
    const openDeps = deps.filter((d) => d.state !== 'closed').map((d) => `#${d.number}`);
    const depText = openDeps.length > 0 ? `等待前置: ${openDeps.join(', ')}` : '无未完成前置';
    console.log(`  #${String(issue.number).padEnd(3)} [${status}] [${priority}] [${area}] ${issue.title}`);
    console.log(`       ${depText} | ${issue.html_url}`);
  }
  console.log('\n提示：运行 `node scripts/workflow.mjs brief <编号>` 生成 AI Agent 任务简报。\n');
}

function cmdBoard() {
  const repo = getRepoSlug();
  const issues = getAllOpenIssues(repo);
  const groups = {
    'status:in-progress': [],
    'status:ready': [],
    'status:blocked': [],
    other: [],
  };

  for (const issue of issues) {
    const st = getLabelWithPrefix(issue, 'status:');
    if (groups[st]) groups[st].push(issue);
    else groups.other.push(issue);
  }

  console.log(`\n=== ${repo} 全组任务看板（开放共 ${issues.length} 项） ===\n`);
  for (const [status, list] of Object.entries(groups)) {
    if (list.length === 0) continue;
    console.log(`## ${status} (${list.length})`);
    for (const issue of list.sort((a, b) => a.number - b.number)) {
      const owner =
        issue.assignees?.[0]?.login || extractOwnerFromBody(issue.body || '') || 'unassigned';
      const area = getLabelWithPrefix(issue, 'area:');
      const priority = getLabelWithPrefix(issue, 'priority:');
      console.log(
        `  #${String(issue.number).padEnd(3)} @${owner.padEnd(18)} [${priority}] [${area}] ${issue.title}`
      );
    }
    console.log('');
  }
}

function cmdBrief(numArg) {
  const num = Number(numArg);
  if (!Number.isInteger(num) || num <= 0) {
    console.error('用法: node scripts/workflow.mjs brief <issue_number>');
    process.exit(1);
  }
  const repo = getRepoSlug();
  const issue = gh(['api', `repos/${repo}/issues/${num}`], { parseJson: true });
  const deps = getBlockedBy(repo, num);
  const downstream = getBlocking(repo, num);

  const labels = (issue.labels || []).map((l) => l.name);
  const owner =
    issue.assignees?.[0]?.login || extractOwnerFromBody(issue.body || '') || '未分配';
  const branchSlug = `feat/${num}-task`;

  const lines = [
    `# Agent 任务简报：#${num} ${issue.title}`,
    '',
    `- **Issue 链接**：${issue.html_url}`,
    `- **当前状态**：${issue.state} (${labels.filter((l) => l.startsWith('status:')).join(', ') || '无状态标签'})`,
    `- **负责成员**：@${owner}`,
    `- **标签**：${labels.join(', ')}`,
    `- **建议分支名**：\`${branchSlug}\``,
    '',
    '## 前置依赖（blocked_by）',
    ...(deps.length === 0
      ? ['- 无前置依赖']
      : deps.map((d) => `- #${d.number} [${d.state}] ${d.title}`)),
    '',
    '## 直接下游任务（blocking）',
    ...(downstream.length === 0
      ? ['- 无直接下游']
      : downstream.map((d) => `- #${d.number} [${d.state}] ${d.title}`)),
    '',
    '## 任务详情与验收条件',
    '',
    issue.body || '（无正文）',
    '',
    '## 执行指引',
    '',
    '1. 阅读仓库根目录 `AGENTS.md`、`docs/architecture.md` 与 `docs/api-contract.md`。',
    `2. 标记开工：\`node scripts/workflow.mjs status ${num} ready in-progress\``,
    `3. 切分支开发并完成本地单元测试：\`git checkout -b ${branchSlug}\``,
    `4. 提交 PR（包含 \`Closes #${num}\`），等待 CI 绿灯后直接 \`gh pr merge --squash --delete-branch\` 自主合并。`,
    `5. 合并后解锁下游：\`node scripts/workflow.mjs unlock ${num}\``,
    '',
  ];

  const outDir = path.resolve('.local');
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'agent-task.md');
  fs.writeFileSync(outPath, lines.join('\n'), 'utf8');
  console.log(`已生成任务简报：${outPath}`);
}

function cmdStatus(numArg, fromArg, toArg) {
  const num = Number(numArg);
  if (!Number.isInteger(num) || !VALID_STATUSES.has(fromArg) || !VALID_STATUSES.has(toArg)) {
    console.error('用法: node scripts/workflow.mjs status <编号> <ready|in-progress|blocked> <ready|in-progress|blocked>');
    process.exit(1);
  }
  const repo = getRepoSlug();
  const fromLabel = `status:${fromArg}`;
  const toLabel = `status:${toArg}`;

  gh(['issue', 'edit', String(num), '--repo', repo, '--add-label', toLabel]);
  if (fromLabel !== toLabel) {
    gh(['issue', 'edit', String(num), '--repo', repo, '--remove-label', fromLabel], {
      allowFail: true,
    });
  }
  console.log(`Issue #${num} 状态已更新: ${fromLabel} -> ${toLabel}`);
}

function cmdUnlock(numArg) {
  const num = Number(numArg);
  if (!Number.isInteger(num) || num <= 0) {
    console.error('用法: node scripts/workflow.mjs unlock <closed_issue_number>');
    process.exit(1);
  }
  const repo = getRepoSlug();
  const issue = gh(['api', `repos/${repo}/issues/${num}`], { parseJson: true });
  if (issue.state !== 'closed') {
    console.log(`提示：Issue #${num} 当前仍为 ${issue.state}，尚未关闭；仍将检查下游状态。`);
  }

  const downstream = getBlocking(repo, num);
  if (downstream.length === 0) {
    console.log(`Issue #${num} 没有直接下游阻塞任务。`);
    return;
  }

  const unlocked = [];
  const stillBlocked = [];

  for (const child of downstream) {
    if (child.state !== 'open') continue;
    const childDeps = getBlockedBy(repo, child.number);
    const pending = childDeps.filter((d) => d.state !== 'closed');
    const labels = (child.labels || []).map((l) => l.name);

    if (pending.length === 0) {
      if (labels.includes('status:blocked')) {
        gh(['issue', 'edit', String(child.number), '--repo', repo, '--add-label', 'status:ready']);
        gh(
          ['issue', 'edit', String(child.number), '--repo', repo, '--remove-label', 'status:blocked'],
          { allowFail: true }
        );
      }
      unlocked.push(`#${child.number} ${child.title}`);
    } else {
      stillBlocked.push(
        `#${child.number} ${child.title} (仍等待: ${pending.map((p) => `#${p.number}`).join(', ')})`
      );
    }
  }

  console.log(`\n=== 下游依赖检查 (#${num}) ===`);
  if (unlocked.length > 0) {
    console.log('已自动解锁为 status:ready:');
    unlocked.forEach((line) => console.log(`  ✓ ${line}`));
  } else {
    console.log('暂无新解锁的下游任务。');
  }
  if (stillBlocked.length > 0) {
    console.log('仍等待其他前置的任务:');
    stillBlocked.forEach((line) => console.log(`  - ${line}`));
  }
}

function cmdSyncLabels() {
  const repo = getRepoSlug();
  const labels = JSON.parse(fs.readFileSync(path.resolve('.github/labels.json'), 'utf8'));
  for (const label of labels) {
    gh([
      'label',
      'create',
      label.name,
      '--repo',
      repo,
      '--color',
      label.color,
      '--description',
      label.description,
      '--force',
    ]);
  }
  console.log(`已向 ${repo} 同步 ${labels.length} 个标签。`);
}

function cmdSyncAssignees() {
  const repo = getRepoSlug();
  const issues = getAllOpenIssues(repo);
  let assignedCount = 0;
  let skippedCount = 0;

  for (const issue of issues) {
    const owner = extractOwnerFromBody(issue.body || '');
    if (!owner) continue;
    const already = (issue.assignees || []).some(
      (a) => a.login.toLowerCase() === owner.toLowerCase()
    );
    if (already) continue;

    const res = gh(
      ['issue', 'edit', String(issue.number), '--repo', repo, '--add-assignee', owner],
      { allowFail: true }
    );
    if (res !== null) {
      assignedCount++;
      console.log(`✓ #${issue.number} 已绑定 Assignee @${owner}`);
    } else {
      skippedCount++;
      console.log(`- #${issue.number} 暂无法绑定 @${owner}（可能尚未接受仓库协作邀请）`);
    }
  }
  console.log(`完成：新绑定 ${assignedCount} 项，待接受邀请 ${skippedCount} 项。`);
}

const [, , command, ...args] = process.argv;

switch (command) {
  case 'my-issues':
    cmdMyIssues(args[0]);
    break;
  case 'board':
    cmdBoard();
    break;
  case 'brief':
    cmdBrief(args[0]);
    break;
  case 'status':
    cmdStatus(args[0], args[1], args[2]);
    break;
  case 'unlock':
    cmdUnlock(args[0]);
    break;
  case 'sync-labels':
    cmdSyncLabels();
    break;
  case 'sync-assignees':
    cmdSyncAssignees();
    break;
  default:
    console.log(`Fabric-Trust-RAG 协作脚本

用法:
  node scripts/workflow.mjs my-issues [login]          查看自己名下的开放 Issue 与前置状态
  node scripts/workflow.mjs board                      查看全组 10 人任务看板
  node scripts/workflow.mjs brief <编号>               生成 AI Agent 任务简报 (.local/agent-task.md)
  node scripts/workflow.mjs status <编号> <旧> <新>    切换 Issue 状态 (ready / in-progress / blocked)
  node scripts/workflow.mjs unlock <已关闭编号>        自动解锁前置已全部完成的下游 Issue
  node scripts/workflow.mjs sync-labels                从 .github/labels.json 同步仓库标签
  node scripts/workflow.mjs sync-assignees             根据正文负责人补全 GitHub Assignee
`);
    process.exit(command ? 1 : 0);
}
