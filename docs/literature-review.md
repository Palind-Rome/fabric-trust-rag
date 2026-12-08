# 多机构可信 RAG 文献综述

## 1. 选题意义与问题

医院联盟的诊疗指南和高校联盟的教研资料都需要持续更新，由不同机构提交和审阅。RAG 允许系统直接检索更新后的外部资料，但向量相似度仅反映内容与问题的相关程度。一个高相似度切片仍可能来自未经审核的文档、已被替换的版本，或登记后被修改的正文。医疗和教研场景因此需要同时回答三个问题：这段知识由谁提交，当前版本是否通过联盟审核，检索到的文字是否与该版本的存证一致。[经典 RAG](https://papers.neurips.cc/paper/2020/hash/6b493230205f780e1bc26945df7481e5-Abstract.html) · [PoisonedRAG](https://www.usenix.org/conference/usenixsecurity25/presentation/zou-poisonedrag)

本文以 Hyperledger Fabric 许可链为机构身份、版本和审核状态提供可验证的记录，以 Qdrant 保存链下正文与向量。检索服务可以在向模型传递上下文前检查候选切片，并把拒收原因关联回具体的文档版本。这样的设计使原型既能比较三种 RAG 模式，也能展示跨机构的知识治理流程。[系统架构](architecture.md) · [统一接口契约](api-contract.md)

## 2. 核心工作对比

| 工作 | 研究问题与方法 | 对本文的启发与区别 |
| --- | --- | --- |
| Lewis 等，NeurIPS 2020，*Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks* | 结合预训练生成模型的参数记忆与可检索的稠密向量索引，把外部证据用于知识密集型生成。 | 提供传统 RAG 对照组的检索和生成框架。本文在检索与生成之间增加机构审核和切片完整性检查。[论文](https://papers.neurips.cc/paper/2020/hash/6b493230205f780e1bc26945df7481e5-Abstract.html) |
| Es 等，EACL 2024，*RAGAs: Automated Evaluation of Retrieval Augmented Generation* | 分开评价回答对检索上下文的忠实度、回答对问题的相关性，以及上下文本身的相关性。 | 用多维指标定位效果变化。忠实度可以在上下文本身错误时给出高分，所以本文同时使用有参考答案的问答集和独立的攻防指标。[论文](https://aclanthology.org/2024.eacl-demo.16/) |
| Khan 等，B2C 2025，*Continuous Learning in Decentralized Retrieval-Augmented Generation (DRAG) and Data Management* | 将 IPFS、MQTT、区块链日志、数据与评估节点以及 CRAG 组合，用于协作贡献与持续更新知识。 | 展示了分布式知识协作的路径。本文聚焦固定成员的许可联盟，使用机构身份、版本审批和检索期验证评估知识准入。[作者公开全文](https://www.researchgate.net/publication/403225017_Continuous_Learning_in_Decentralized_Retrieval-augmented_Generation_DRAG_and_Data_Management) · [会议议程](https://sensorsportal.com/B2C/B2C_2025_Programme.pdf#page=15) |
| Andersen 等，2025，*D-RAG: A Privacy-Preserving Framework for Decentralized RAG using Blockchain* | 按主题划分社区，由社区专家在语料入库前通过隐私保护共识进行验证，并用检索链连接社区。 | 多方入库治理与本文关系最直接。本文关注审核完成后链下切片仍可能变化的问题，在查询时对照链上证据检查召回结果。[论文](https://doi.org/10.5121/csit.2025.150417) |
| Zou 等，USENIX Security 2025，*PoisonedRAG: Knowledge Corruption Attacks to Retrieval-Augmented Generation of Large Language Models* | 将知识库视为独立攻击面，实证检验少量错误语料是否能把模型对特定问题的回答导向预设错误结论。 | 支持使用定向错误结论衡量回答是否被误导。本文还区分文本变更、未经审核和过期版本造成的失败。[论文](https://www.usenix.org/conference/usenixsecurity25/presentation/zou-poisonedrag) |
| Zhang 等，WWW 2025，*Traceback of Poisoning Attacks to Retrieval-Augmented Generation* | 提出 RAGForensics，根据已观察到的误答迭代检索并识别可能导致误答的投毒文档。 | 提供事后定位视角。本文在生成前通过链上证据拦截可判定的异常，将文档、版本、切片和失败原因写入审计记录。[论文](https://doi.org/10.1145/3696410.3714756) · [作者预印本](https://arxiv.org/abs/2504.21668) |

## 3. 本文的方法与创新定位

1. **把机构审核和切片完整性连到同一条查询路径。** 登记提交机构、文档版本、切片哈希与 Merkle 根。候选通过业务审核状态、当前有效版本和内容一致性的检查后，才能作为可信上下文。Fabric 交易背书约束交易有效性，业务审核决定知识版本是否获得联盟批准。[Fabric 2.5 背书策略](https://hyperledger-fabric.readthedocs.io/en/release-2.5/endorsement-policies.html) · [项目架构](architecture.md#31-许可链层hyperledger-fabric-25)
2. **在检索阶段拦截，并保留可审计记录。** 检索器获取多于目标 Top-K 的候选，批量查询链上验真结果，再以通过的候选尽量补齐。拒收原因按正文不匹配、未登记、未审核或过期等情况记录。可以通过固定候选量的对照实验观察补齐对上下文数量和查询延迟的影响。[项目架构](architecture.md#33-存证存储与-rag-验真层python--fastapi--qdrant--可选-ipfs) · [批量验真接口](api-contract.md#25-批量检索期验真核心高频路径)
3. **用三种模式检验治理机制的边际效果。** 在相同的问答集、检索与生成配置下比较 `traditional`、`basic_blockchain` 和 `trusted`，覆盖六档投毒比例。分别报告切片拦截率、正常切片误报率与问答层面的攻击成功率，同时观察端到端延迟和吞吐量。问答质量使用 Faithfulness、Answer Relevancy、Context Precision、Context Recall，其中上下文精确率和召回率根据 Ragas 库指标定义使用。实验应记录评测器模型和版本，以便复跑。[项目架构](architecture.md#34-可视化演示与实验评测层) · [Ragas 指标文档](https://docs.ragas.io/en/stable/concepts/metrics/available_metrics/)

这些检查可以验证候选与存证版本的一致性，以及该版本是否满足联盟审核规则。被审核机构共同批准的错误内容、召回遗漏和模型基于干净证据产生的误答，需要通过内容复审和独立的问答评估发现。本文的实验结论以 T29 实测结果为准。
