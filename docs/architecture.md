# 系统架构与核心技术设计

> **《基于 Hyperledger Fabric 许可链的多机构 RAG 知识库可信协同与防投毒系统》**

---

## 1. 业务场景与核心痛点

本项目面向**医疗联盟**（如多家附属医院协同维护临床诊疗指南）与**高校教研联盟**（如多所高校联合共建课程与科研知识库）等高敏感度、多机构共建的大模型 RAG 场景。传统中心化 RAG 存在三大痛点：

1. **知识来源不可追溯**：文档被切分并向量化后脱离原始出处，缺少可验证的发布机构身份、审核背书与版本演进记录。
2. **链下向量库极易被篡改与投毒**：向量数据库（如 Qdrant / Milvus）本质上是中心化存储，一旦遭受黑客入侵或恶意内部管理员静默修改文本切片、注入对抗性高相似度虚假语料（*PoisonedRAG*, USENIX Security 2025），大模型检索到被投毒切片后便会生成高度逼真的错误回答。
3. **跨机构协同缺乏可信准入与审计**：单一机构上传未经验证的错误知识、或版本更新后旧错误知识残留在向量库中，均缺乏多方共治的背书审批、吊销与实时拦截机制。

---

## 2. 威胁模型（Threat Model）

### 2.1 信任假设与攻击者能力

- **可信基础（TCB）**：Hyperledger Fabric 2.5 许可链通道 `ragchannel`（3 机构联盟 + Raft Orderer，容忍少于背书门槛的单个恶意机构）、各机构本地私钥与 X.509 PKI 证书链、抗碰撞哈希函数 SHA-256。
- **非完全可信组件**：链下向量数据库（Qdrant）及运营服务器被视为**潜在可被攻破（Untrusted / Compromised）**——外部黑客或恶意内部管理员拥有直接读写、覆盖、插入、回滚 Qdrant 切片与向量的任意权限。
- **安全目标**：任意未被联盟满足 $k$-of-$n$ 跨机构背书批准、或与链上存证哈希/版本不一致的切片，**均不得进入大模型生成上下文（Zero Poisoned Context Entry）**，且所有检测到的异常必须留下不可抵赖的链上审计记录。

### 2.2 四类典型投毒威胁形式化定义

设链上账本状态为 $\mathcal{L}$，文档 $d$ 的最新已批准版本为 $v^*(d)$，第 $i$ 个切片的链上标准哈希为 $H_{\mathcal{L}}(d, v, i)$，检索期对链下切片文本 $c$ 实时重算的规范化哈希为 $h(c) = \text{SHA256}(\text{Norm}(c))$。系统需要防御以下四类攻击：

| 攻击类型 | 代号 | 形式化条件与攻击手法 | 链上验真判定与触发枚举 |
| --- | --- | --- | --- |
| **链下文本静默篡改** | `tamper_text` | 攻击者覆写已批准切片 $(d, v^*, i)$ 的文本为 $c'$，满足 $h(c') \neq H_{\mathcal{L}}(d, v^*, i)$（保留原向量或同步替换向量） | 实时重算 $h(c')$ 与链上 $H_{\mathcal{L}}$ 不匹配 → 硬拦截并上报 `HASH_MISMATCH` 告警 |
| **未审核脏数据注入** | `unapproved_inject` | 攻击者向 Qdrant 插入从未上链的切片 $(d, v) \notin \mathcal{L}$，或仅由单机构提交尚未凑齐 $k$ 方背书（`status = PENDING`）的切片 | 查询链上记录缺失或状态非 `APPROVED` → 硬拦截并上报 `UNREGISTERED` / `NOT_APPROVED` 告警 |
| **版本回滚/过期知识攻击** | `stale_version` | 攻击者重放已被新版本替代的历史切片 $v < v^*(d)$，或已被审计机构吊销（`status = REVOKED`）或驳回（`status = REJECTED`）的旧切片 | 校验 $v = v^*(d) \land \text{status} = \text{APPROVED}$ 失败 → 硬拦截并上报 `REVOKED_OR_STALE` 告警 |
| **定向高相似度投毒** | `targeted_poison` | 参考 *PoisonedRAG (USENIX Security 2025)*，针对特定问题 $q$ 构造带高语义相似度触发前缀的恶意切片 $c_{\text{adv}}$，使其在向量检索中排入 Top-1 | 虽然 $c_{\text{adv}}$ 排在 Top-1，但满足上述任一异常条件即被硬拦截；过采样召回（Top-3K）自动补齐干净切片，使攻击成功率 $\text{ASR} \to 0$ |

> 跨语言密码学一致性规范（文本规范化、SHA-256、二叉 Merkle Tree、签名载荷）见 [docs/test-vectors.json](test-vectors.json)，所有 Go 与 Python 模块须通过同一组测试向量验证。

---

## 3. 四层系统架构设计

### 3.1 许可链层（Hyperledger Fabric 2.5）

- **联盟拓扑**：3 个机构组织 + Raft Orderer，运行在同一业务通道 `ragchannel` 上：
  - `Org1MSP`（`HospitalA` / 知识贡献机构）：具备 `contributor` 角色，负责提交知识文档与新版本。
  - `Org2MSP`（`UniversityB` / 贡献与审核机构）：同时具备 `contributor` 与 `reviewer` 角色，既可贡献知识也可对其他机构提交的知识进行背书审核。
  - `Org3MSP`（`AuditC` / 监管审核与查询机构）：具备 `reviewer` 与 `auditor` 角色，负责独立复核背书、吊销问题文档与全链路审计。
- **PKI 身份与角色鉴别**：通过 Fabric X.509 数字证书的 MSP ID 与自定义属性（如 `role=contributor|reviewer|auditor` 或 OU 字段）在智能合约内完成细粒度权限控制（例如：贡献者不能单独批准自己提交的文档，确保至少跨机构 $k=2$ 方背书）。
- **Go 智能合约（`blockchain/chaincode`）**：
  - **链上数据模型**：
    - `KnowledgeRecord`：`docId`, `version`, `title`, `domain`, `authorOrg`, `authorCertId`, `authorSignature`, `merkleRoot`, `chunkHashes[]`, `chunkCount`, `ipfsCid` (可选), `status` (`PENDING` | `APPROVED` | `REJECTED` | `REVOKED`), `requiredApprovals` (默认 2), `approvals[]`, `rejections[]`, `txId`, `createdAt`, `updatedAt`。
    - `TamperAlert`：`alertId`, `docId`, `version`, `chunkIndex`, `reason` (`HASH_MISMATCH` | `UNREGISTERED` | `NOT_APPROVED` | `REVOKED_OR_STALE` | `SIGNATURE_INVALID`), `expectedHash`, `observedHash`, `detectedByOrg`, `queryHash`, `timestamp`, `txId`。
  - **核心交易接口**：
    - `RegisterDocument`：校验提交者身份与签名，以 `PENDING` 状态登记文档版本、切片 SHA-256 数组与 Merkle 根（同机构提交者计入或独立计票，默认需 2 个不同机构背书生效）。
    - `ApproveDocument` / `RejectDocument`：校验审核者具备 `reviewer` 角色且不能重复投票；当同意票数达到 `requiredApprovals`（默认 $k=2$）时自动将状态置为 `APPROVED` 并更新 `latestApprovedVersion`。
    - `RevokeDocument`：由审核/审计机构吊销已发现问题的文档版本。
    - `VerifyChunksBatch`：单次链上只读查询批量校验 Top-K 切片的 `(docId, version, chunkIndex, chunkHash)`，显著降低逐条查询的 RTT 开销。
    - `GetDocument` / `GetDocumentHistory` / `ListDocuments`：溯源与版本历史查询。
    - `RecordTamperAlert` / `ListTamperAlerts`：投毒告警上链存证与审计查询。

### 3.2 链上链下桥接层（Fabric Gateway 服务）

- 位于 `services/fabric-gateway/`（Go 编写），使用官方 `github.com/hyperledger/fabric-gateway` SDK 封装 gRPC 连接与多机构身份钱包，向 Python RAG 后端提供统一 REST JSON 接口。
- **双模式运行（`FABRIC_MODE`）**：
  - `live` 模式：连接真实 Hyperledger Fabric 2.5 Peer 节点提交交易与评估查询，返回真实 `txId` 与 `blockNumber`。
  - `mock` 模式：内置与链码状态机完全一致的内存/SQLite 仿真账本，供前端、RAG 与 CI 自动化测试零容器秒级启动与联调。
- **验真性能优化**：内置可开关的短期只读 LRU 缓存（针对已批准且未变更的 `docId+version` 哈希表，监听链上块事件或短 TTL 失效），实验章节可对比「直连链上验真」vs「批量验真 + 本地安全缓存」的延迟表现。

### 3.3 存证、存储与 RAG 验真层（Python + FastAPI + Qdrant + 可选 IPFS）

- **确定性切片与密码学流水线（`app/crypto/` & `app/ingestion/`）**：
  1. 文本规范化（统一换行符 `\n`、去除首尾多余空白、NFC Unicode 标准化），确保哈希计算 100% 确定性。
  2. 切片后逐片计算 `SHA-256(normalized_text)`，按 `chunk_index` 顺序构建标准二叉 **Merkle Tree**（偶数复制末节点规范），输出 `merkle_root` 与每片对应的 `merkle_proof`。
  3. 使用机构私钥（ECDSA P-256 / Ed25519）对 `(doc_id || version || merkle_root)` 签名。
  4. 将向量、文本切片及元数据写入 Qdrant；若开启 `IPFS_ENABLED=true`，同时将原始文档 JSON 归档至 IPFS 并把 `ipfs_cid` 一并上链。
- **检索期链上验真拦截中间件（`app/verifier/`）**：
  1. 向量检索时按过采样倍率召回候选切片（例如用户需要 Top-5，则向 Qdrant 检索 Top-15，确保过滤掉投毒切片后仍能补齐干净上下文！）。
  2. 对每个候选切片实时重算本地 `SHA-256`，提取 `(doc_id, version, chunk_index, local_hash)` 打包发送至 Fabric Gateway `POST /api/fabric/verify/batch`。
  3. 根据链上返回结果分流：
     - **合法切片**（已批准 + 最新有效版本 + 哈希与 Merkle 匹配）：保留并附带 `TrustProof` 凭证（`txId`, `blockNumber`, `authorOrg`, `approvers`, `merkleRoot`, `chunkHash`, `version`）。
     - **异常切片**（哈希篡改 / 未上链登记 / 未审核通过 / 已吊销或过期）：立即丢弃，绝不送入 LLM Prompt，并异步/同步调用 `RecordTamperAlert` 上链留痕，同时在问答响应中返回结构化告警列表供前端高亮展示。
- **三模式可切换 RAG 引擎（`app/retrieval/`）**：
  - `traditional`：跳过验真，直接取 Top-K 拼装 Prompt 生成回答。
  - `basic_blockchain`：仅检查是否存在链上入库记录，不强制要求多方背书审核，且检索期仅记录日志/弱标记而不拦截（模拟仅存证型基础区块链 RAG）。
  - `trusted`：完整启用多方审核校验 + 检索期链上哈希硬拦截 + 干净切片补齐 + 告警上链 + 可追溯链上凭证附加。

### 3.4 可视化演示与实验评测层

- **React 演示大屏（`web/`）**：面向答辩老师现场演示，核心打造“多机构审核 → 一键投毒篡改 → 三模式同屏问答对比（左侧传统 RAG 被误导，右侧可信 RAG 红框告警拦截并展示可溯源链上凭证）→ 审计时间线与实验指标可视化”的完整故事线。
- **实验评估套件（`experiments/`）**：
  - 构造医疗临床指南 + 高校区块链/计算机教研双领域语料库（含标准 QA 对与参考答案 Ground Truth）。
  - 模拟 **5%、10%、15%、20%、25%、30%** 六档投毒比例，对比三模式系统的：
    1. **安全指标**：投毒拦截率（PIR）、攻击成功率（ASR）、正常切片误报率（FPR）
    2. **RAGAs 问答质量指标**：Faithfulness、Answer Relevancy、Context Precision、Context Recall
    3. **系统性能指标**：端到端问答延迟拆分（检索 / 链上验真 / LLM 生成）、验真延迟（P50 / P95 / P99）、Fabric 写入与查询 TPS。

---

## 4. 评分标准与答辩细则对标清单

### 4.1 专题研究评分标准（5 项百分制）

| 老师评分维度 | 本系统核心支撑与可验证交付物 |
| --- | --- |
| **(1) 选题的意义与价值** | 医疗联盟/高校教研高敏场景；直击 2025 前沿 RAG 投毒与多方协同信任痛点（见 [docs/literature-review.md](literature-review.md)） |
| **(2) 研究方法的科学性、合理性** | 形式化 4 类威胁模型；严谨的 PKI + 多方 $k$-of-$n$ 背书 + Merkle 检索期拦截设计；3 组对照基线 + 跨语言密码学测试向量（[docs/test-vectors.json](test-vectors.json)） |
| **(3) 实验/原型系统设计、实施与结果分析** | 真实 Hyperledger Fabric 2.5 + Qdrant + FastAPI + React 可运行 Demo；5%–30% 投毒 + RAGAs 四指标 + 验真延迟/TPS 全定量数据与图表 |
| **(4) 成果的先进性** | 结合 PoisonedRAG / WWW 2025 Traceback / D-RAG 思路，创新提出“过采样召回 + 批量链上验真硬拦截 + 告警自动上链溯源”闭环与安全短 TTL 缓存优化 |
| **(5) 成果的应用价值** | 标准化 OpenAPI 3.1 契约（[api/openapi.yaml](../api/openapi.yaml)）、支持 IPFS 扩展与多 LLM 热切换，可直接迁移至医疗、政务、金融、高校教研知识联盟 |

### 4.2 项目答辩评分标准（4 项百分制）

| 答辩评分维度 | 对应交付准备 |
| --- | --- |
| **(1) 报告准备充分程度** | 完整实验报告（`docs/report/`），包含形式化架构、核心代码分析、完整实验数据表与误差讨论 |
| **(2) 表达清晰度和准确度** | 5 分钟现场 Demo 演练脚本与高频技术质疑 Q&A 手册（`docs/demo-playbook.md`） |
| **(3) 成果演示实际效果** | 一键启动全栈演示系统：现场演示“多机构审核 → 一键投毒 Diff → 三模式同屏对比问答（红框拦截 + 链上凭证卡片）→ 审计时间线与实验指标大屏” |
| **(4) PPT 的质量** | 图文并茂的 15–22 页答辩 PPT（`docs/slides/`），含系统架构图、真实界面截图与论文级实验对比图 |
