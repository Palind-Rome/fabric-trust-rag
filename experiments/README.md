# 语料数据集、攻防评测与性能压测 (`experiments`)

- **负责成员**：`@togetstar`
- **核心产出**：
  1. `datasets/`：医疗联盟临床指南 + 高校教研双领域知识库语料与标准 QA 评测集（含 Ground Truth）；
  2. `benchmarks/`：5%–30% 投毒攻防对比脚本（PIR / ASR / FPR + RAGAs 四指标）与验真延迟 / Fabric TPS 压测；
  3. `outputs/`：结构化 `summary.json`（供前端大屏直接读取）与论文级 PNG/SVG 图表（供实验报告与答辩 PPT 引用）。
