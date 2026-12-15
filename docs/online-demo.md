# 青砚资料室在线实验

**本页仅供复现实验。答辩使用 [5173 主站](http://127.0.0.1:5173/)。** 如需单独复现借阅实验，访问 [在线实验页](http://127.0.0.1:18793/)。 本机已完成部署，打开 Docker，在期末目录执行 `bash scripts/start-online-demo.sh` 即可。请保留终端，结束时按 Ctrl+C 停止服务。页面只有在点击「开始在线实验」后才会调用模型。

[36 秒录屏](slides/online-demo.mp4) 仅供备用。 这是 2026 年 12 月 13 日一次完整运行的无声实录。录像、PPT、[结果与交易 ID](report/evidence/online.json)及 `bash scripts/defense.sh` 的浏览器仿真均无需 OpenAI Key。录像独立于 PPT，放映时可提前打开。只在重新生成回答时才需要联网和有效密钥。

## 看录像时讲什么

- 0–10 秒，Org1 登记，两家机构先后投票。第一票后仍是 PENDING，第二票后变为 APPROVED。
- 10–16 秒，调用 OpenAI 嵌入模型将两段公开教学样例写入独立 Qdrant 集合。先问一次，再把第一段的 7 天改为 90 天。账本原值不变。
- 16–23 秒，比较三组回答。登记查询本身没有移除改文，核对并拦截组拒绝了第一段，改用第六条中的七天。
- 23–36 秒，核对从 Fabric 读回的告警交易、原摘要与实测摘要，确认样例恢复。

## 重新运行在线版

仅用于本机课程测试。每次点击会新增测试文档、写链、创建一个独立向量集合并产生 API 费用。没有默认自动调用。项目根目录 .env 只需 OPENAI_API_KEY，勿将其投影或提交。嵌入用 text-embedding-3-small，生成用 gpt-4o-mini。GPT-4.1 仅出现在另行开展的批量评分中。

1. 按[网络手册](../blockchain/network/README.md)准备 Fabric 2.5.16、CA 工具及 Docker。首次部署时在项目根目录执行下列命令。若容器已停止但账本仍在，先用 `docker start ca_org1 ca_org2 ca_org3 ca_orderer orderer.trustrag.com peer0.org1.trustrag.com peer0.org2.trustrag.com peer0.org3.trustrag.com`，直接执行 health。不要 reset 已有网络。

```bash
./blockchain/network/network.sh up createChannel
./blockchain/network/network.sh deployCC
./blockchain/network/network.sh health
```

2. 启动独立 Qdrant 和网关。如容器已存在，第一行换成 `docker start trustrag-qa-demo`。网关脚本选用 Org2 的 reviewer 证书并限制本机回环地址，三个签名身份均由本机测试网络管理。

```bash
docker run -d --name trustrag-qa-demo -p 127.0.0.1:16333:6333 qdrant/qdrant:v1.12.6
mkdir -p .local
(cd services/fabric-gateway && go build -o ../../.local/defense-gateway ./cmd/server)
bash scripts/live-gateway.sh .local/defense-gateway
```

3. 另开终端，在项目根目录用 Python 3.11 启动独立实验页。

```bash
cd services/rag-backend
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python -m uvicorn defense.live:server --host 127.0.0.1 --port 18793
```

打开 [本机实验页](http://127.0.0.1:18793/) 并点击一次「开始在线实验」，等待「实验完成 · 原文已复位」。演示只操作随机新建的课程集合。若进程意外停止，下一次运行仍使用独立集合。正常结束后保留测试集合与链上记录。

## 实验范围

独立页面直接使用 Gateway 的登记和审批接口，复用后端 VectorStore、FastAPI 问答与告警路由。问答和告警请求在同进程中经过 ASGI 调用，真实访问 Qdrant、OpenAI 和 Fabric。常规前端的独立仿真页保持离线可用。这里验证了一个两片段、Top-K 为 1 的受控示例，不代表任意文档或批量问题的线上正确率。
