# Fabric Gateway REST 服务 (`services/fabric-gateway`)

- **负责成员**：`@Chaotze`
- **技术栈**：Go 1.22+、`github.com/hyperledger/fabric-gateway`
- **核心职责**：
  1. 对外提供统一 REST API（端口 `:8080`，契约见 [docs/api-contract.md](../../docs/api-contract.md#2-fabric-gateway-rest-api-httpfabric-gateway8080)）；
  2. 支持 `FABRIC_MODE=mock`（离线仿真账本，供全组并行开发与 CI）与 `FABRIC_MODE=live`（真实 Hyperledger Fabric 2.5 Peer 节点）；
  3. 实现批量验真 LRU 缓存与性能压测。
