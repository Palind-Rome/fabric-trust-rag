# 可信 RAG 协同与防投毒可视化演示前端 (`web`)

- **协作分工**：
  - `@FEnjoyit`：React + TypeScript + Vite + Tailwind 基础工程、API Client、联盟区块链总览、多机构贡献与审核工作台、审计溯源时间线
  - `@Aphrody-Dy`：一键投毒攻防实验室、三模式 RAG 同屏对比问答（含可追溯链上凭证卡片与红色拦截告警）、实验指标可视化大屏
- **接口契约**：见 [docs/api-contract.md](../docs/api-contract.md)，对应的 TypeScript 类型在 [src/types/api.ts](src/types/api.ts)。

## 快速开始

需要 Node.js 20.19+。

```bash
cd web
npm ci
npm run dev        # http://localhost:5173
```

不启动后端也能直接演示：后端不可达时会自动回退到浏览器内置演示数据，页面顶部会明确提示「仿真数据」。

| 命令 | 作用 |
| --- | --- |
| `npm run dev` | 启动开发服务器（固定 5173 端口，与后端 `CORS_ORIGINS` 一致） |
| `npm run check` | TypeScript 类型检查 + ESLint + Vitest 单元测试（CI 同款） |
| `npm run build` | 生产构建，输出到 `web/dist/` |
| `npm run preview` | 本地预览生产构建 |

## 数据源与环境变量

前端读取**仓库根目录**的 `.env`（参考根目录 `.env.example`），只有 `VITE_` 前缀的变量会进入浏览器：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `VITE_API_BASE_URL` | `http://localhost:8000` | RAG 后端地址；显式设为空字符串表示同源访问 `/api/...`（Docker 部署时由 `nginx.conf` 反向代理到后端） |
| `VITE_API_MODE` | `auto` | `auto`：后端优先，不可达时回退内置演示数据；`live`：只用真实后端；`mock`：只用内置演示数据 |

页面右上角可以随时切换数据源，选择会保存在当前浏览器中。内置演示数据只保存在页面内存里：站内切换页面、切换机构身份时操作结果会保留，**刷新页面后恢复为初始演示剧本**，方便答辩时重新演示。

> `auto` 模式只在**后端完全连不上**时回退；后端可达但返回错误（例如 `503 DEPENDENCY_UNAVAILABLE`）时会如实报错，绝不拿演示数据冒充后端结果。

## 目录结构

```text
web/src/
├── types/api.ts             # 契约 §1–§3 的完整类型映射
├── services/
│   ├── api.ts               # API Client：X-Org-Id、超时、统一错误、auto/live/mock 三种数据源
│   ├── errors.ts            # ApiError（按 error.code 分支）/ NetworkError
│   ├── mockBackend.ts       # 浏览器内置演示后端（复刻后端 mock 账本的审核与验真规则）
│   └── mockData.ts          # 内置演示数据剧本（虚构示例）
├── lib/crypto.ts            # 与后端逐字节一致的规范化、SHA-256、Merkle 根、切片 ID
├── lib/governance.ts        # 按机构身份判断批准 / 驳回 / 吊销权限（与账本规则一致，有对照测试）
├── hooks/useApiQuery.ts     # 数据加载：随身份 / 数据源切换重新请求，可定时刷新
├── config/                  # 联盟机构常量、环境变量解析
├── context/                 # 当前机构身份 / 数据源 / 连接状态（useSession）
├── layouts/AppLayout.tsx    # 侧边导航 + 顶部身份切换栏 + 连接状态徽章
├── navigation.ts            # 5 个页面入口
├── router.tsx               # 路由表
├── components/governance/   # 贡献入库表单、文档行（背书进度 + 审核操作）
└── pages/                   # 联盟总览、知识治理、投毒实验室；其余占位页由对应 Issue 替换
```

## 开发约定

- 页面通过 `useSession()` 取得 `api`（已绑定当前机构身份与数据源）和 `orgId`，不要直接 `fetch`。
- 错误按 `ApiError.code` 分支处理，不要解析 `message` 文本；`describeError()` 可直接生成展示文案。
- 带 `data_source` 的响应为 `mock` 时，页面需要展示「仿真数据」标记。
- 需要在前端核验切片哈希时使用 `src/lib/crypto.ts`，它的结果已用后端 Python 实现生成的标准向量做了测试。
- 新增页面时同时修改 `navigation.ts`（导航入口）与 `router.tsx`（路由）。

## 内置演示数据来源（暂定方案）

内置演示数据只使用 #28 的双领域语料（`experiments/datasets/documents.json`、`qa_benchmark.json`），不包含自编的知识内容：

- 20 篇语料按原归属机构登记；多数完成跨机构背书，每个机构保留少量待审核 / 驳回 / 吊销文档，用于演示审核流程。
- 第一篇 Org1 文档另有版本演进：v1 取原文前若干段，v2 为完整原文，v2 批准后吊销 v1，用于「过期版本」攻击演示。
- 两条历史告警的错误结论取自 QA 评测集的 `poison_target_claim`：一条把原文中的参考答案替换为错误结论（文本篡改），一条为「问题 + 错误结论」的定向投毒切片（未登记）。

前端镜像构建时只能访问 `web/` 目录，因此语料以副本形式放在 `src/data/corpus/`。语料更新后，在 `web/` 下运行：

```bash
npm run sync-corpus
```

副本与 `experiments/datasets` 不一致时，`src/services/demoCorpus.test.ts` 会失败，提醒重新同步。剧本规则在 `src/services/mockData.ts`。
