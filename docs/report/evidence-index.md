# 评测图表与结果索引

## 数据来源

| 素材 | 来源与用途 |
| --- | --- |
| [双领域语料](../../experiments/datasets/documents.json) | #28 的 20 篇中文教学语料，用于建立医疗和高校教研知识库。 |
| [标准问答](../../experiments/datasets/qa_benchmark.json) | #28 的 40 条 QA，含参考答案、证据文档 ID 和隔离评测的目标错误说法。 |
| [语料出处和实验复跑说明](../../experiments/README.md) | 逐篇列出公开参考资料，并记录 #29 的运行步骤与指标口径。 |

## 模拟结果（mock）

本地模拟覆盖六档名义比例与 40 题，每档对比传统 RAG、基础区块链 RAG 和可信 RAG。运行环境为进程内 RAG 模拟后端及 mock Gateway。模拟结果可用于展示评测流程，报告引用时应保留 mock 标记。

[汇总 JSON](../../experiments/outputs/summary.json) 中的 `conditions` 记录场景类型、Top-K 和运行组件，`security` 按 `ratio_pct` 和 `mode` 选取一条记录。图表中的比例以百分数展示，JSON 用小数保存。

名义比例是配置给模拟器的目标，实际比例使用场景完成后的切片总数。三模式的折线在每个名义比例刻度旁略微错开，便于辨认重合数据。FPR 缺口对应没有正常切片进入该模式可观察候选的档位。

| 图表 | JSON 定位与单位 |
| --- | --- |
| [拦截率、攻击成功率、误报率（SVG）](../../experiments/outputs/security_rates.svg) · [PNG](../../experiments/outputs/security_rates.png) | `security[].pir/asr/fpr`；`actual_ratio` 记录实际污染比例，`ratio_pct` 为横轴名义比例。 |
| [三模式端到端延迟（SVG）](../../experiments/outputs/rag_latency.svg) · [PNG](../../experiments/outputs/rag_latency.png) | `performance.rag_latency[].mean_ms`，按 `mode` 读取检索、验真、生成和总延时，单位为 ms。 |
| [验真延迟分位数（SVG）](../../experiments/outputs/verification_latency.svg) · [PNG](../../experiments/outputs/verification_latency.png) | `performance.verification.scenarios.{direct,cached}.p50_ms/p95_ms/p99_ms`，单位为 ms；同层配置记录批大小、请求数和并发。 |
| [验真读与登记写吞吐量（SVG）](../../experiments/outputs/gateway_throughput.svg) · [PNG](../../experiments/outputs/gateway_throughput.png) | 读为 `performance.verification.scenarios.{direct,cached}.tps`，写为 `performance.gateway_write.tps`，单位为成功请求/秒。 |

图表源文件与汇总 JSON 随仓库保存。复跑后可在本地查看以下原始输出。

| 本地路径 | 生成方式与用途 |
| --- | --- |
| `experiments/outputs/raw/poison.json` | [RAG 评测脚本](../../experiments/benchmarks/run_poison_eval.py) 生成，用 QA ID、比例和模式追溯回答、召回上下文及计数。 |
| `experiments/outputs/raw/gateway-read.json` | [Go 并发压测工具](../../services/fabric-gateway/cmd/bench/main.go) 生成，用场景名核对读 TPS、缓存命中率和分位数。 |
| `experiments/outputs/raw/performance.json` | [性能合并脚本](../../experiments/benchmarks/run_perf_bench.py) 生成，汇总 RAG 分阶段延迟、读压测与登记写 TPS。 |

## 待补结果

| 来源 | 状态 |
| --- | --- |
| Ragas 四项质量指标 | 待配置评审和嵌入模型后计算。当前 `conditions.ragas_evaluator` 为 `null`，没有对应图表。 |
| live 评测、真实 Fabric 读写与延迟 | 待接入实际环境后采集。当前 Gateway 的真实 Fabric SDK 接入由 [#11](https://github.com/Palind-Rome/fabric-trust-rag/issues/11) 跟踪，后端也需要将模拟接口接到实验用的远程 Qdrant 切片存储。 |
