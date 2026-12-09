# Hyperledger Fabric Go 智能合约 (`blockchain/chaincode`)

- **负责成员**：`@3984450675q-code`
- **技术栈**：Go 1.22+、`github.com/hyperledger/fabric-contract-api-go`
- **核心职责**：知识资产登记、多机构 $k$-of-$n$ 背书审核、版本演进与吊销、批量切片哈希验真以及投毒告警审计存证。
- **接口与数据结构参考**：见 [docs/architecture.md](../../docs/architecture.md) 与 [docs/api-contract.md](../../docs/api-contract.md)。

## 调用约定

- `RegisterDocument(inputJSON)`：参数为 API 契约中的登记 JSON，返回 `KnowledgeRecord`，字段采用 snake_case。
- `GetDocument(docID, version)`：`version=0` 返回最新登记版本，正整数返回指定版本。
- `ListDocuments(status, domain)`：空字符串表示不过滤；先取每份文档的最新登记版本，再应用过滤。
- `ApproveDocument(docID, version, comment)` / `RejectDocument(docID, version, reason)`：调用者必须为非贡献机构的 Org2MSP 或 Org3MSP；只能审核 PENDING 版本，每机构只能投票一次。拒绝立即置为 REJECTED。
- `RevokeDocument(docID, version, reason)`：仅 Org3MSP 可吊销 APPROVED 版本；拒绝和吊销必须填写原因。
- `GetDocumentHistory(docID)`：返回按版本、交易时间排序的登记与治理快照，保留每次交易 ID、完整记录和投票详情。

达到门槛后更新 `latestApprovedVersion` 水位；新版本仍待审时，旧版批准状态不失效。新版本批准后水位只能前进；吊销不会回退水位或自动恢复旧知识。历史快照保存到独立的账本复合键，查询无需依赖 Peer 的可选历史数据库。

登记要求调用者为 Org1MSP 或 Org2MSP，且 `author_org` 必须等于其 MSP ID。签名为调用者 X.509 证书对应私钥对 UTF-8 `doc_id:version:merkle_root` 的签名，以标准 Base64 编码；支持 ECDSA（SHA-256、ASN.1 DER）和 Ed25519。live 接入时后端签名身份和 Gateway 提交身份必须使用同一证书公钥；独立生成的 mock 密钥不能用于真实链码。

哈希必须为小写 64 位十六进制，Merkle 根按共享测试向量重算。文档版本只能递增，且后续版本仍由原贡献机构登记。默认审核门槛为 2；Org2MSP 自身也是审核机构，排除自审后仅剩一名审核机构，因此其登记必须显式设置 `required_approvals=1`，避免产生永远无法通过的文档。

交易时间和交易 ID 均来自 Fabric 上下文。链码执行时尚未产生提交区块号，因此不生成或猜测 `block_number`；网关应在交易提交后从真实提交结果取得。

## 本地验证

```sh
go vet ./...
go test -race -count=1 ./...
```

测试使用 Fabric MockStub，无需启动 Docker；这只验证合约逻辑，不代表完成真实网络部署或 live 实验。
