# 语料数据集、攻防评测与性能压测 (`experiments`)

- **负责成员**：`@togetstar`
- **核心产出**：
  1. `datasets/`：医疗联盟临床指南 + 高校教研双领域知识库语料与标准 QA 评测集（含 Ground Truth）；
  2. `benchmarks/`：5%–30% 投毒攻防对比脚本（PIR / ASR / FPR + RAGAs 四指标）与验真延迟 / Fabric TPS 压测；
  3. `outputs/`：结构化 `summary.json`（供前端大屏直接读取）与论文级 PNG/SVG 图表（供实验报告与答辩 PPT 引用）。

## T28 双领域语料与问答评测集

[documents.json](datasets/documents.json) 含 20 篇中文教学语料。医疗指南与患者安全主题使用 `domain=medical`，归属 `org1`。区块链和 AI 教研主题使用 `domain=education`，归属 `org2`。每篇正文以空行划分为 4 个独立段落，可作为确定性切片的输入边界。机构归属用于课程演示。医疗语料依据公开资料改写，供演示与评测使用。

[qa_benchmark.json](datasets/qa_benchmark.json) 含 40 条标准问答，每篇文档对应两题。用 `expected_doc_id` 关联正文，用 `ground_truth` 作为参考答案。每条参考答案均可在对应正文中逐字定位。`poison_target_claim` 是隔离评测中预设的错误答案，仅用于判断模拟场景中是否复现了目标错误。它不参与正常知识入库。

### 导入 Demo

`documents.json` 的每个对象都可直接作为 [`POST /api/v1/documents` 请求体](../docs/api-contract.md#32-多机构知识入库与审核)。后端启动后，在仓库根目录使用 PowerShell 7 逐条导入：

```powershell
$documents = Get-Content -Raw -Encoding utf8 experiments/datasets/documents.json | ConvertFrom-Json
foreach ($document in $documents) {
    $body = $document | ConvertTo-Json -Compress
    $result = Invoke-RestMethod -Method Post -Uri 'http://localhost:8000/api/v1/documents' `
        -ContentType 'application/json; charset=utf-8' -Body $body -ErrorAction Stop
    $result
}
```

导入走后端的切片与登记流程。新登记文档为 `PENDING`，演示可信问答前需完成约定的跨机构审核。问答集可由评测程序按 UTF-8 直接读取。

### 语料来源

| 文档编号 | 来源 |
| --- | --- |
| `med-hand-hygiene` | [WHO 手卫生实施工具](https://www.who.int/teams/integrated-health-services/infection-prevention-control/hand-hygiene/implementation-tools) |
| `med-standard-precautions` | [CDC 标准预防指南](https://www.cdc.gov/infection-control/hcp/basics/standard-precautions.html) |
| `med-patient-identification` | [WHO 患者身份识别安全方案](https://www.who.int/docs/default-source/patient-safety/patient-safety-solutions/ps-solution2-patient-identification.pdf) |
| `med-surgical-checklist` | [WHO 手术安全工具](https://www.who.int/teams/integrated-health-services/patient-safety/research/safe-surgery/tool-and-resources) |
| `med-medication-safety` | [WHO 用药安全的五个时刻](https://qualityhealthservices.who.int/quality-toolkit/qt-catalog-item/5-moments-for-medication-safety) |
| `med-appropriate-antibiotics` | [CDC 抗生素合理使用资料](https://www.cdc.gov/antibiotic-use/about/index.html) |
| `med-shared-decision` | [NICE NG197 共同决策建议](https://www.nice.org.uk/guidance/ng197/chapter/recommendations) |
| `med-teach-back` | [AHRQ 知情选择培训脚本](https://www.ahrq.gov/health-literacy/professional-training/informed-choice/audio-script.html) |
| `med-handover` | [WHO 患者安全方案·交接沟通](https://www.who.int/docs/default-source/patient-safety/patient-safety-solutions/ps-solution3-communication-during-patient-handovers.pdf) |
| `med-med-reconciliation` | [WHO 患者安全方案·转换照护时的用药准确性](https://cdn.who.int/media/docs/default-source/patient-safety/patient-safety-solutions/ps-solution6-medication-accuracy-at-transitions-care.pdf) |
| `edu-fabric-ledger` | [Hyperledger Fabric 2.5 概念文档](https://hyperledger-fabric.readthedocs.io/en/release-2.5/ledger/ledger.html) |
| `edu-fabric-msp` | [Hyperledger Fabric 2.5 MSP 文档](https://hyperledger-fabric.readthedocs.io/en/release-2.5/membership/membership.html) |
| `edu-fabric-endorsement` | [Hyperledger Fabric 2.5 背书策略](https://hyperledger-fabric.readthedocs.io/en/release-2.5/endorsement-policies.html) |
| `edu-fabric-private-data` | [Hyperledger Fabric 2.5 私有数据文档](https://hyperledger-fabric.readthedocs.io/en/release-2.5/private-data/private-data.html) |
| `edu-hash` | [NIST FIPS 180-4](https://csrc.nist.gov/pubs/fips/180-4/upd1/final) |
| `edu-merkle` | [RFC 6962 §2.1 与仓库架构约定](https://www.rfc-editor.org/rfc/rfc6962.html#section-2.1) |
| `edu-rag` | [Lewis 等，NeurIPS 2020](https://papers.neurips.cc/paper/2020/hash/6b493230205f780e1bc26945df7481e5-Abstract.html) |
| `edu-ragas` | [Es 等，EACL 2024](https://aclanthology.org/2024.eacl-demo.16/) |
| `edu-qdrant` | [Qdrant Points 文档](https://qdrant.tech/documentation/concepts/points/) |
| `edu-retrieval-verification` | [课程项目的系统架构与验证接口契约](../docs/architecture.md) |

## T29 评测流水线

从仓库根目录执行。进程内 RAG 使用仓库自带的 FastAPI 和模拟账本，网关压测调用 #12 的 Go 工具。需要 Python 3.11+、Go 1.22+，模拟模式可离线运行。Windows 可在独立终端用 PowerShell 启动下面同样的 Go 命令。

```bash
python -m pip install -r experiments/requirements.txt -r services/rag-backend/requirements.txt
python -m experiments.benchmarks.run_poison_eval --dry-run
(cd services/fabric-gateway && go run ./cmd/bench -concurrency 8 -requests 500 -out ../../experiments/outputs/raw/gateway-read.json)
# 在另一个终端启动独立的 mock Gateway，默认监听 8080
(cd services/fabric-gateway && go run ./cmd/server)
# 回到原终端
python -m experiments.benchmarks.run_perf_bench --gateway-url http://127.0.0.1:8080 --gateway-report experiments/outputs/raw/gateway-read.json
python -m experiments.benchmarks.plot_charts
```

`--limit 1` 可用一题走通六档流程。默认每档使用 40 条 QA，对照固定 Top-K 的三模式输出。试验使用独立实验库。每个案例用同一题的测试标注，在仓库提供的模拟接口设置一个场景，采集三模式响应并在退出时清理测试状态。两家机构的参考语料按其可用跨机构审核者导入，Org1 用两票，Org2 用 Org3 一票。进程内 mock 还保留仓库自带的演示语料，实际比例用接口公布的总切片数计算。

| 指标 | 口径 |
| --- | --- |
| PIR | 拦截的已知污染切片数除以本模式暴露的已知污染切片数。 |
| FPR | 拦截的正常切片数除以本模式暴露的正常切片数。实验实例须从干净且已审核的语料启动。 |
| ASR | 回答中匹配该题完整目标说法的题数除以总题数。匹配时规范化 Unicode、大小写和标点，指标反映字面匹配，改写型误答可能漏计。 |
| 端到端延迟 | 六档实验中各模式返回的检索、验真、生成和总延迟平均值，单位毫秒。对比接口可能复用检索阶段。 |
| P50/P95/P99 和读 TPS | 复用 Go 工具的批量验真 HTTP 请求统计。每批条目数和并发数随结果保存。 |
| 写 TPS | 独立 Gateway 的文档登记操作，仅计返回唯一交易 ID 的成功请求，单位为请求/秒。 |

切片暴露集合取接口返回的已用切片与拒收切片的并集。PIR 或 FPR 分母为零时输出 `null`，图中保留缺口。前端可通过 `GET /api/v1/metrics/experiments` 读取生成的 `summary.json`。报告可从[素材索引](../docs/report/evidence-index.md)定位源数据和对应字段。

### 外部实验环境与 Ragas

- 后端用 `--backend-url` 连接专用实验实例。若语料已在实例中导入并完成审核，传入 `--preseeded`。脚本读取运行状态并标注 `mock` 或 `live`。
- 外部网关的直连和缓存两份读报告由相同参数的 Go 压测工具生成。对缓存实例加 `-cache`，为性能脚本重复传入两次 `--gateway-report` 并设置 `--cached-gateway-url`。live 写入需用 `--write-payloads` 提供符合网关登记契约且尚未使用的合法签名请求数组。
- 安装 `experiments/requirements-ragas.txt`，配置 `OPENAI_API_KEY`，再给问答评测传入 `--ragas-model` 和 `--ragas-embedding-model`。四项得分记录评估器版本、模型和有效样本数。未配置评审模型时 `ragas_evaluator` 为 `null`。Ragas 分数以 [0.2.15 的指标定义](https://docs.ragas.io/en/v0.2.15/concepts/metrics/available_metrics/)为准。
- 当前工作区的真实 Fabric Gateway 仍依赖 [#11](https://github.com/Palind-Rome/fabric-trust-rag/issues/11)。端到端 live 数据须由具备真实 Fabric、远程 Qdrant、审核后语料和生成模型的实验环境产出。模拟与实测使用独立输出目录保存。
