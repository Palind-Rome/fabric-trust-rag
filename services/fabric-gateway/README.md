# Fabric Gateway REST 服务 (`services/fabric-gateway`)

- **技术栈**：Go 1.22+（标准库 HTTP 路由器 + `internal/ledger.Ledger` 可插拔接口；`mock` 模式纯本地可跑，`live` 模式通过官方 `github.com/hyperledger/fabric-gateway` SDK 直连 Fabric 2.5）
- **接口契约**：严格对齐 [docs/api-contract.md](../../docs/api-contract.md#2-fabric-gateway-rest-api-httpfabric-gateway8080) 与 [api/openapi.yaml](../../api/openapi.yaml)
- **跨语言一致性**：`internal/crypto/merkle_test.go` 直接加载 [docs/test-vectors.json](../../docs/test-vectors.json) 校验 Go 与 Python 计算的 SHA-256 及 Merkle 根 100% 一致。

## 快速运行与测试

```bash
cd services/fabric-gateway

# 静态检查 + 竞态检测单元测试（含 HTTP 全链路集成测试）
go vet ./...
go test -race -count=1 ./...

# 以离线 Mock-Ledger 模式启动 REST 服务（默认端口 :8080）
FABRIC_MODE=mock go run ./cmd/server
```

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `FABRIC_MODE` | `mock` | `mock`（内置仿真账本，支持联调与 CI）\| `live`（对接真实 Fabric 2.5 网络，见下文「Live 模式」） |
| `FABRIC_GATEWAY_PORT` | `8080` | HTTP 监听端口 |
| `FABRIC_CHANNEL` | `ragchannel` | Hyperledger Fabric 通道名 |
| `FABRIC_CHAINCODE` | `trustrag` | 链码名称 |
| `MOCK_LEDGER_FILE` | （空） | 可选 JSON 文件路径；设置后 `mock` 账本重启自动持久化恢复 |
| `VERIFY_CACHE_ENABLED` | `false` | 开启检索期批量验真缓存（仅缓存 `OK` 结果；文档写操作自动全量失效） |
| `VERIFY_CACHE_CAPACITY` | `256` | LRU 缓存条目上限，必须 ≥ 1 |
| `VERIFY_CACHE_TTL` | `5s` | 缓存 TTL（Go duration 格式），必须 > 0 |

## Live 模式（对接真实 Hyperledger Fabric 2.5）

`FABRIC_MODE=live` 启用 `internal/ledger/fabric.go` 适配器：通过官方 Fabric Gateway SDK
以 gRPC 连接 Org1/Org2/Org3 三个组织的 Peer，按请求头 `X-Org-Id` 动态切换签名身份。
配置遵循 **「连接描述文件打底、环境变量逐项覆盖」** 的合并顺序。

### 连接材料从哪来？

默认读取 [blockchain/network/connection-profiles](../../blockchain/network/connection-profiles/org1.json)
（由 Issue #5 生成）：其中的 `mspId`、`peer.endpoint`、`peer.hostAlias`、`peer.tlsRootCert`
与 `identities[0].mspDir`（指向 `signcerts/` 证书与 `keystore/` 私钥）会被自动解析；
路径里的 `organizations/...` 前缀在设置 `FABRIC_CRYPTO_ROOT` 后会改拼到该目录
（Docker 里 `./blockchain/network/organizations` 挂载为 `/fabric/organizations`）。

### Live 专属环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `FABRIC_CONNECTION_PROFILES` | `blockchain/network/connection-profiles` | 连接描述目录，按 `org1.json`/`org2.json`/`org3.json` 逐个尝试加载 |
| `FABRIC_CRYPTO_ROOT` | （空） | 证书根目录；连接描述中 `organizations/` 前缀改拼到此目录 |
| `FABRIC_DEFAULT_ORG` | 首个已配置机构 | 未携带 `X-Org-Id` 时读操作使用的默认签名身份 |
| `FABRIC_ORG<N>_MSP_ID` | 连接描述中的 `mspId` | 机构 N（1/2/3）的 MSP ID 覆盖 |
| `FABRIC_ORG<N>_PEER_ENDPOINT` | 连接描述中的 `peer.endpoint` | 机构 N 的 gRPC 地址覆盖（容器内改服务名用它） |
| `FABRIC_ORG<N>_TLS_SERVER_NAME` | 连接描述中的 `peer.hostAlias` | TLS 握手校验名（SNI），IP 拨号时必填 |
| `FABRIC_ORG<N>_TLS_CA_CERT` | 连接描述中的 `peer.tlsRootCert` | Peer TLS 根证书 PEM 路径 |
| `FABRIC_ORG<N>_CERT` | `<mspDir>/signcerts/*.pem` | 签名证书 PEM 路径 |
| `FABRIC_ORG<N>_KEY` | `<mspDir>/keystore/*` | 私钥 PEM 路径 |
| `FABRIC_EVALUATE_TIMEOUT` | `5s` | 只读查询（Evaluate）超时 |
| `FABRIC_ENDORSE_TIMEOUT` | `15s` | 背书阶段超时 |
| `FABRIC_SUBMIT_TIMEOUT` | `15s` | 提交阶段超时 |
| `FABRIC_COMMIT_STATUS_TIMEOUT` | `1m` | 等待交易落块（commit status）超时 |

### 启动与行为说明

```bash
# 先启动许可链网络（生成证书与连接描述）
./blockchain/network/network.sh up createChannel

# 启动网关；配置/证书有误会立即退出并打印缺失项（Fail Fast）
FABRIC_MODE=live go run ./cmd/server
```

- **读写分流**：查询、批量验真走 `EvaluateTransaction`（单 Peer、不落块）；
  登记、审核、拒绝、吊销、告警走 `SubmitTransaction`，并等待 commit 状态确认后
  返回真实 `tx_id`，交易被验证拒绝时按 `409 CONFLICT` 报错。
- **身份切换**：`X-Org-Id` 经 context 传递到账本层，签名身份优先级为
  「请求体机构 > `X-Org-Id` > `FABRIC_DEFAULT_ORG`」；未配置证书的机构直接报
  `400 INVALID_REQUEST`，绝不静默借用其它机构身份。
- **验真模式**：链码只实现完整可信校验；`basic_blockchain` 模式由网关在链码结论之上
  本地覆盖 `valid`（仅比较哈希），与 mock 模式口径一致；`traditional` 与 `trusted` 同口径。
- **与 mock 的已知差异**：链码返回的数据不含区块号，因此 live 响应里
  `proof.block_number`、`alerts[].block_number` 恒为 `0`；`blocks/status` 的
  `block_height` 是「已观测到的最新提交区块号」水位线（SDK 不提供任意区块高度查询），
  `tx_count` 为本进程启动以来成功提交的交易数。

## 并发压测

```bash
# 进程内启动直连 / 缓存两个场景，输出 JSON 报告供实验模块读取
go run ./cmd/bench -concurrency 16 -requests 500 -out bench.json

# 压测外部已开启缓存的网关
go run ./cmd/bench -url http://127.0.0.1:8080 -cache -out bench-live.json
```

报告含每场景 TPS、平均延迟与 P50/P95/P99，以及 `speedup` 对比字段，结构见 [统一接口契约 §2.8](../../docs/api-contract.md#28-网关并发压测工具输出契约)。默认模式为本地仿真，不可作为 live 实验结果；内存账本查询本身极快，缓存收益主要出现在 live 模式或高延迟账本场景。
