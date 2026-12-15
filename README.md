# Fabric-Trust-RAG

> **《基于 Hyperledger Fabric 许可链的多机构 RAG 知识库可信协同与防投毒系统》**
>
> 「区块链导论」课程期末小组合作项目

[![CI](https://github.com/Palind-Rome/fabric-trust-rag/actions/workflows/ci.yml/badge.svg)](https://github.com/Palind-Rome/fabric-trust-rag/actions/workflows/ci.yml)

---

## 答辩材料

[六分钟 PPT](docs/slides/Fabric-Trust-RAG.pptx) · [投影 PDF](docs/slides/Fabric-Trust-RAG.pdf) · [逐页讲稿](docs/slides/speaker-notes.md) · [实验报告](docs/report/Fabric-Trust-RAG.pdf) · [五分钟演示](docs/demo-playbook.md) · [数据与复核](docs/report/evidence-index.md)

[在线联调录像（36 秒）](docs/slides/online-demo.mp4) · [真实链、Qdrant 与 OpenAI 联调说明](docs/online-demo.md) · [交易与同题回答](docs/report/evidence/online.json)

根目录运行 `bash scripts/defense.sh` 打开[主站仿真](http://127.0.0.1:5173/)。本机已部署测试网络时，另开终端执行 `bash scripts/start-online-demo.sh` 打开[真实服务单题实验](http://127.0.0.1:18793/)。录像和离线仿真均不需要密钥。只有重新调用模型才需要有效的 OpenAI Key。

## 项目简介

面向**医疗联盟、高校教研**等多机构共建大模型知识库的场景，解决传统中心化 RAG 的三大核心痛点：

1. **知识来源难以追溯**：缺乏机构身份认证、版本演进与多方审核留痕。
2. **链下向量库易被篡改/投毒**：黑客或恶意内部管理员静默修改向量库切片，导致大模型引用虚假资料产生严重误导（参考 *PoisonedRAG 2025*）。
3. **跨机构知识共建缺乏可信协同机制**：缺乏多方背书准入、吊销与实时异常审计能力。

本系统基于 **Hyperledger Fabric 2.5 许可链** 与 **Qdrant 向量数据库（支持 IPFS 分布式原文扩展）**，在 RAG 检索生成前引入**链上哈希/Merkle 验真拦截中间件**与**多机构 $k$-of-$n$ 背书审核机制**，实现“入库可信存证、审核多方背书、检索实时验真、投毒拦截告警、回答溯源凭证”的完整闭环。

---

## 系统架构

```mermaid
flowchart TB
    subgraph UI["前端演示大屏 (React + TypeScript + Vite)"]
        U1["联盟总览 & 区块浏览器"]
        U2["多机构贡献 & 背书审核台"]
        U3["一键投毒攻防实验室"]
        U4["三模式 RAG 同屏对比问答"]
        U5["实验指标 & 审计溯源大屏"]
    end

    subgraph RAG["链下 RAG 与防投毒服务 (Python + FastAPI)"]
        R1["文档切片 & SHA-256 / Merkle / 数字签名"]
        R2["检索期链上验真拦截中间件"]
        R3["三模式引擎: Traditional / Basic-BC / Trusted"]
        R4["投毒攻击模拟器 (4类攻击 / 5%-30%)"]
    end

    subgraph Storage["链下存储层"]
        S1[("Qdrant 向量数据库")]
        S2[("IPFS 可选分布式存储")]
    end

    subgraph Fabric["许可链层 (Hyperledger Fabric 2.5 + Go Gateway)"]
        GW["Fabric Gateway REST 服务 (live / mock 双模)"]
        CC["Go 智能合约: 登记 / 多方背书 / 批量验真 / 告警存证"]
        NET["3-Org 联盟网络: HospitalA / UniversityB / AuditC + Raft Orderer"]
    end

    UI --> RAG
    R1 --> S1
    R1 -.可选.-> S2
    R1 --> GW
    R2 --> S1
    R2 --> GW
    R3 --> R2
    R4 --> S1
    GW --> CC --> NET
```

---

## 三种对照模式（核心演示与实验对比）

| 模式 | 标识 | 机制说明 | 预期抗投毒效果 |
| --- | --- | --- | --- |
| **传统中心化 RAG** | `traditional` | 直接检索 Qdrant 切片并送入 LLM，无审核、无上链、无验真 | 易被篡改/注入误导，投毒拦截率 0% |
| **基础区块链 RAG（仅存证）** | `basic_blockchain` | 入库时记录哈希上链，但缺乏多机构背书准入与检索期硬拦截 | 仅事后可查，难以阻止未审脏数据或检索期误导 |
| **可信防投毒 RAG（本文方案）** | `trusted` | 多机构 $k$-of-$n$ 背书审核 + 检索期链上 SHA-256/Merkle 实时验真拦截 + 篡改告警自动上链 + 合法回答附带可追溯链上凭证 | 篡改/未审投毒拦截率接近 100%，高保真问答 |

---

## 仓库目录结构

```text
fabric-trust-rag/
├── .agents/skills/trustrag-issue-workflow/   # AI Agent Issue 协作 Skill
├── .githooks/                                # 轻量级 commit-msg 规范检查
├── .github/                                  # Issue/PR 模板、标签配置与精简 CI/CD
├── api/                                      # OpenAPI 接口契约定义
├── blockchain/
│   ├── network/                              # Hyperledger Fabric 2.5 三机构网络与 PKI 脚本
│   └── chaincode/                            # Go 智能合约 (知识登记/审核/验真/告警)
├── services/
│   ├── fabric-gateway/                       # Go Fabric Gateway REST 服务 (支持 live / mock 双模)
│   └── rag-backend/                          # Python FastAPI RAG 引擎、验真中间件与攻防 API
├── web/                                      # React + TypeScript + Vite 可视化演示前端
├── experiments/                              # 领域数据集、5%-30% 投毒评测、RAGAs 与 TPS 压测
├── docs/                                     # 架构设计、接口契约、协作流程、实验报告与答辩 PPT
├── scripts/                                  # 协作与开发辅助脚本 (零外部依赖)
├── AGENTS.md                                 # AI Agent 开发协作规范
├── CONTRIBUTING.md                           # 成员快速上手与贡献指南
├── Makefile                                  # 常用开发、测试与协作命令入口
└── compose.yaml                              # 全栈 Docker Compose 一键编排
```

---

## 快速上手（组员必看）

```bash
# 1. 克隆仓库并安装提交钩子
git clone https://github.com/Palind-Rome/fabric-trust-rag.git
cd fabric-trust-rag
make setup

# 2. 查看分配给自己的 Issue 与当前可开工任务
node scripts/workflow.mjs my-issues

# 3. 为指定 Issue 生成 AI Agent 任务简报（可直接喂给你的 AI 编程助手）
node scripts/workflow.mjs brief <ISSUE编号>
```

详细协作规则请阅读：
- 人类成员：[CONTRIBUTING.md](CONTRIBUTING.md) 与 [协作流程](docs/workflow.md)
- AI 编程助手：[AGENTS.md](AGENTS.md) 与 [Issue 协作 Skill](.agents/skills/trustrag-issue-workflow/SKILL.md)
- 架构与接口：[系统架构设计](docs/architecture.md) 与 [统一接口契约](docs/api-contract.md)

---

## 团队分工总览（10 人并行，每人 3 个核心 Issue）

| 成员 | 负责方向 | 核心目录 |
| --- | --- | --- |
| `@Palind-Rome` | 总架构、接口契约、Docker 编排集成与答辩演练 | `docs/`, `api/`, `compose.yaml`, `scripts/` |
| `@wendaining` | Hyperledger Fabric 2.5 三机构联盟网络与 PKI 身份体系 | `blockchain/network/` |
| `@3984450675q-code` | Hyperledger Fabric Go 智能合约（登记/审核/验真/告警） | `blockchain/chaincode/` |
| `@Chaotze` | Fabric Gateway REST 服务（Go SDK + Mock 双模 + 缓存压测） | `services/fabric-gateway/` |
| `@xswt442-cmd` | 确定性切片、SHA-256/Merkle、机构数字签名与 IPFS 扩展 | `services/rag-backend/app/crypto/`, `app/ingestion/` |
| `@chiyuuu0123` | Qdrant 检索、链上验真拦截中间件与三模式 RAG 核心引擎 | `services/rag-backend/app/retrieval/`, `app/verifier/` |
| `@onnisama` | FastAPI 业务路由、4 类投毒攻击模拟 API 与后端集成测试 | `services/rag-backend/app/api/`, `app/attack/` |
| `@FEnjoyit` | 前端框架、联盟区块链总览、多机构审核台与审计溯源 | `web/src/` (Layout/Overview/Governance) |
| `@Aphrody-Dy` | 前端一键投毒攻防台、三模式同屏对比问答与实验指标大屏 | `web/src/` (AttackLab/RagCompare/Metrics) |
| `@togetstar` | 知识库语料集、5%–30% 投毒与 RAGAs 评测、实验报告与答辩 PPT | `experiments/`, `docs/report/`, `docs/slides/` |

---

## 参考文献

1. Lewis et al., *Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks*, NeurIPS 2020.
2. Es et al., *RAGAs: Automated Evaluation of Retrieval Augmented Generation*, EACL 2024.
3. *Continuous Learning in Decentralized Retrieval-Augmented Generation (DRAG) and Data Management*, 2025.
4. *D-RAG: A Privacy-Preserving Framework for Decentralized RAG Using Blockchain*, 2025.
5. Zou et al., *PoisonedRAG: Knowledge Corruption Attacks to Retrieval-Augmented Generation of Large Language Models*, USENIX Security 2025.
6. *Traceback of Poisoning Attacks to Retrieval-Augmented Generation*, WWW 2025.
