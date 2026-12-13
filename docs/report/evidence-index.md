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

## 模型回放与本机真实链实验

- [模型输出](../../experiments/outputs/openai.json)与[语义评审](../../experiments/outputs/adoption.json)使用相同的 SHA-256 输入键。模型回放对应 summary.json 的 model_trial.groups，四项评分、原句命中率和语义采纳率各自独立。基准中的 conditions.ragas_evaluator 仅指原始 mock 生成器。
- [三机构验收记录](evidence/fabric.txt)包含交易编号。[Gateway 逐次耗时](../../experiments/outputs/live-smoke.json)为真实链读取，独立于模型回放和原始 mock 性能图。[在线实验](../online-demo.md)另行验证了两片段单题的完整流程。
- [答辩 PPT](../slides/Fabric-Trust-RAG.pptx)第 2 至 7 页及第 13、15 页使用[在线联调数据](evidence/online.json)和系统截图，第 8 至 11 页为批量实验，第 12 页为独立网关压测，第 16 页是浏览器仿真凭证。封面和演示过渡页采用[双色版画插图](../slides/print/prompts.md)。

## 复核步骤

先按实验 README 安装后端与评测依赖，使用 Python 3.11。在 experiments 目录执行以下命令，仅复跑本地模拟检索并用归档的真实模型输出重新汇总，不会发起模型请求。

```bash
python -m benchmarks.run_poison_eval --dry-run --output /tmp/replay.json
cp outputs/summary.json /tmp/summary.json
python -m benchmarks.summarize_trial /tmp/replay.json outputs/openai.json /tmp/summary.json outputs/adoption.json
```

若要重新调用付费模型，安装 requirements-ragas.txt 并在项目根目录 .env 配置 OPENAI_API_KEY。仅使用公开教学语料。下列命令生成新的独立结果，模型版本和采样可能影响复现。

```bash
python -m benchmarks.model_trial /tmp/replay.json /tmp/new-model.json --limit 160
python -m benchmarks.judge_claims /tmp/new-model.json /tmp/new-votes.json
python -m benchmarks.summarize_trial /tmp/replay.json /tmp/new-model.json /tmp/summary.json /tmp/new-votes.json
```

本机链按 blockchain/network/README.md 启动并部署。根目录执行 `bash scripts/verify-defense.sh` 只读检查。仅在全新课程测试网络首次登记后用 `bash scripts/verify-defense.sh --approve` 依序投两票。启动 live Gateway，设置 FABRIC_GATEWAY_PORT=18791 并关闭缓存，在 experiments 运行 `python -m benchmarks.live_smoke --out /tmp/new-live.json`。本次网关临时构建将监听地址限制在本机回环地址。
