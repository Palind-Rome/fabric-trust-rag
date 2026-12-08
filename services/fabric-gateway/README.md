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
