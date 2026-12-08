# 连接描述文件

本目录为 `services/fabric-gateway` 提供 Org1、Org2、Org3 的连接描述。文件内容固定，证书与私钥由 `scripts/register-identities.sh` 在本地生成，不会提交到仓库。

## 字段说明

| 字段 | 说明 |
| --- | --- |
| `name` | 组织短名，与 `X-Org-Id` 取值一致 |
| `mspId` | Fabric MSP ID |
| `roles` | 该组织支持的业务角色 |
| `channel` | 业务通道名 |
| `chaincode` | 链码名 |
| `baseDir` | 相对仓库根目录的网络目录 |
| `defaultIdentity` | 未指定身份时使用的默认身份 |
| `peer.endpoint` | Peer 的 gRPC 地址 |
| `peer.hostAlias` | TLS 证书中的 Peer 主机名 |
| `peer.tlsRootCert` | Peer 的 TLS 根证书，相对 `baseDir` |
| `orderer.endpoint` | Orderer 的 gRPC 地址 |
| `orderer.hostAlias` | TLS 证书中的 Orderer 主机名 |
| `orderer.tlsRootCert` | Orderer 的 TLS 根证书，相对 `baseDir` |
| `identities` | 可用身份列表，每个身份包含 `name`、`role` 与 `mspDir` |

## 身份与角色

| 组织 | 身份 | 角色 |
| --- | --- | --- |
| Org1 | `contributor` | `contributor` |
| Org2 | `contributor` | `contributor` |
| Org2 | `reviewer` | `reviewer` |
| Org3 | `reviewer` | `reviewer` |
| Org3 | `auditor` | `auditor` |

每个 `mspDir` 目录包含 `signcerts`、`keystore`、`cacerts`、`tlscacerts` 与 `config.yaml`。Gateway 从 `signcerts` 读取签名证书，从 `keystore` 读取私钥。

## 路径解析

Gateway 按以下方式解析路径：

```text
networkDir = ${TRUSTRAG_NETWORK_DIR:-<仓库根目录>/<baseDir>}
peer.tlsRootCert 解析为 ${networkDir}/${peer.tlsRootCert}
orderer.tlsRootCert 解析为 ${networkDir}/${orderer.tlsRootCert}
identity.mspDir 解析为 ${networkDir}/${identity.mspDir}
```

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `FABRIC_MODE` | `mock` | 设置为 `live` 时使用本目录的连接描述 |
| `FABRIC_ORG_PROFILE` | `connection-profiles/org1.json` | 组织连接描述路径 |
| `FABRIC_IDENTITY` | 连接描述中的 `defaultIdentity` | 指定签名身份 |
| `TRUSTRAG_NETWORK_DIR` | 仓库根目录下的 `blockchain/network` | 覆盖连接描述中的 `baseDir` |
| `FABRIC_CHANNEL` | `ragchannel` | 业务通道名 |
| `FABRIC_CHAINCODE` | `trustrag` | 链码名 |

## 使用示例

```sh
export FABRIC_MODE=live
export FABRIC_ORG_PROFILE=connection-profiles/org2.json
export FABRIC_IDENTITY=reviewer
```

身份私钥仅用于本地开发与演示，禁止提交到仓库。
