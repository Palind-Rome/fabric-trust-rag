# Fabric Gateway REST 服务 (`services/fabric-gateway`)

- **技术栈**：Go 1.22+（标准库 HTTP 路由器 + `internal/ledger.Ledger` 可插拔接口，零外部依赖即可运行 `mock` 模式）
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
| `FABRIC_MODE` | `mock` | `mock`（内置仿真账本，支持联调与 CI）\| `live`（对接真实 Fabric 2.5，由 Issue #11 接入） |
| `FABRIC_GATEWAY_PORT` | `8080` | HTTP 监听端口 |
| `FABRIC_CHANNEL` | `ragchannel` | Hyperledger Fabric 通道名 |
| `FABRIC_CHAINCODE` | `trustrag` | 链码名称 |
| `MOCK_LEDGER_FILE` | （空） | 可选 JSON 文件路径；设置后 `mock` 账本重启自动持久化恢复 |
| `VERIFY_CACHE_ENABLED` | `false` | 开启检索期批量验真缓存（仅缓存 `OK` 结果；文档写操作自动全量失效） |
| `VERIFY_CACHE_CAPACITY` | `256` | LRU 缓存条目上限，必须 ≥ 1 |
| `VERIFY_CACHE_TTL` | `5s` | 缓存 TTL（Go duration 格式），必须 > 0 |

## 并发压测

```bash
# 进程内启动直连 / 缓存两个场景，输出 JSON 报告供实验模块读取
go run ./cmd/bench -concurrency 16 -requests 500 -out bench.json

# 压测外部已开启缓存的网关
go run ./cmd/bench -url http://127.0.0.1:8080 -cache -out bench-live.json
```

报告含每场景 TPS、平均延迟与 P50/P95/P99，以及 `speedup` 对比字段，结构见 [统一接口契约 §2.8](../../docs/api-contract.md#28-网关并发压测工具输出契约)。默认模式为本地仿真，不可作为 live 实验结果；内存账本查询本身极快，缓存收益主要出现在 live 模式或高延迟账本场景。
