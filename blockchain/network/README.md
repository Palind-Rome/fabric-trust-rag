# Hyperledger Fabric 2.5 三机构联盟网络

本目录提供 Fabric-Trust-RAG 的本地测试网络，包含三个业务组织与一个 Raft Orderer，业务通道为 `ragchannel`。

| 组织 | MSP ID | 机构定位 | Peer 地址 |
| --- | --- | --- | --- |
| Org1 | `Org1MSP` | HospitalA，知识贡献机构 | `peer0.org1.trustrag.com:7051` |
| Org2 | `Org2MSP` | UniversityB，知识贡献与审核机构 | `peer0.org2.trustrag.com:9051` |
| Org3 | `Org3MSP` | AuditC，审核与审计机构 | `peer0.org3.trustrag.com:11051` |
| OrdererOrg | `OrdererMSP` | Raft 排序服务 | `orderer.trustrag.com:7050` |

## 前置依赖

- Docker 24 及以上，Docker Compose v2
- Fabric 2.5.16 二进制：`configtxgen`、`peer`、`osnadmin`
- Fabric CA 1.5.23 二进制：`fabric-ca-client`

macOS arm64 下载示例：

```sh
curl -LO https://github.com/hyperledger/fabric/releases/download/v2.5.16/hyperledger-fabric-darwin-arm64-2.5.16.tar.gz
curl -LO https://github.com/hyperledger/fabric-ca/releases/download/v1.5.23/hyperledger-fabric-ca-darwin-arm64-1.5.23.tar.gz
tar xzf hyperledger-fabric-darwin-arm64-2.5.16.tar.gz
tar xzf hyperledger-fabric-ca-darwin-arm64-1.5.23.tar.gz
export PATH="$PWD/bin:$PATH"
```

Linux amd64 使用 `hyperledger-fabric-linux-amd64-2.5.16.tar.gz` 与 `hyperledger-fabric-ca-linux-amd64-1.5.23.tar.gz`。

镜像由 Docker Compose 首次启动时自动拉取，也可以提前执行：

```sh
docker pull hyperledger/fabric-peer:2.5.16
docker pull hyperledger/fabric-orderer:2.5.16
docker pull hyperledger/fabric-ca:1.5.23
docker pull hyperledger/fabric-ccenv:2.5
docker pull hyperledger/fabric-baseos:2.5
```

`fabric-ccenv` 与 `fabric-baseos` 用于首次安装链码时编译 Go 代码。离线环境必须提前拉取，否则 Peer 会在构建链码镜像时失败。

## 快速开始

```sh
cd blockchain/network
./network.sh up createChannel
./network.sh status
./network.sh verify
./network.sh deployCC
./network.sh health
```

`deployCC` 会打包 `blockchain/chaincode` 并安装到三个 Peer，依次完成三机构批准、通道提交与冒烟调用。`health` 检查八个容器、三机构通道、三机构链码以及冒烟文档查询。

`status` 会显示四个 CA 容器、三个 Peer、一个 Orderer，以及每个 Peer 看到的 `ragchannel` 区块高度。首次创建通道后高度为 1。

从零重建完整演示环境：

```sh
./network.sh reset
```

`reset` 依次执行 `down`、`up createChannel`、证书校验、`deployCC` 与 `health`。

停止网络并清理证书与通道产物：

```sh
./network.sh down
```

## 命令说明

| 命令 | 作用 |
| --- | --- |
| `./network.sh up` | 启动 CA，签发证书，生成通道创世区块，启动 Peer 与 Orderer |
| `./network.sh up createChannel` | 在 `up` 的基础上创建 `ragchannel` 并让三个 Peer 加入 |
| `./network.sh createChannel` | 对已经启动的网络创建通道，命令可重复执行 |
| `./network.sh verify` | 校验机构证书链、NodeOU 与角色属性，并检查连接描述引用的文件 |
| `./network.sh deployCC` | 打包、安装、批准并提交 `trustrag` 链码，随后登记冒烟文档 |
| `./network.sh health` | 检查容器、通道、链码与冒烟文档，供答辩前自检 |
| `./network.sh reset` | 清理旧账本并重建完整演示环境 |
| `./network.sh status` | 查看容器状态、通道高度与 Orderer 通道列表 |
| `./network.sh down` | 停止全部容器，删除数据卷、证书与通道产物 |

可通过环境变量覆盖默认版本：

```sh
FABRIC_VERSION=2.5.16 FABRIC_CA_VERSION=1.5.23 ./network.sh up createChannel
```

链码部署参数可通过环境变量覆盖：

| 变量 | 默认值 | 作用 |
| --- | --- | --- |
| `CC_NAME` | `trustrag` | 链码名称 |
| `CC_VERSION` | `1.0` | 链码版本 |
| `CC_SEQUENCE` | `1` | 链码定义序列，升级时递增 |
| `CC_LABEL` | `trustrag_1.0` | 链码包标签 |
| `CC_POLICY` | `/Channel/Application/Endorsement` | 背书策略，引用通道配置中的 ImplicitMeta 策略 |
| `SMOKE_DOC_ID` | `trustrag-smoke-doc` | 冒烟文档编号 |

`/Channel/Application/Endorsement` 的规则为 `MAJORITY Endorsement`，三个机构中任意两个机构的 Peer 背书即可通过。`deploy-cc.sh` 的冒烟调用会同时收集三个机构的背书。

## 启动流程

1. `docker-compose-ca.yaml` 启动四个 Fabric CA，分别服务 Org1、Org2、Org3 与 OrdererOrg。
2. `generate-crypto.sh` 为每个机构签发管理员证书，再签发 Peer 与 Orderer 的身份证书和 TLS 证书。
3. `register-identities.sh` 为三机构签发 `contributor`、`reviewer`、`auditor` 角色身份，并把 `role` 属性写入证书。
4. `configtxgen` 根据 `configtx/configtx.yaml` 生成 `channel-artifacts/ragchannel.block`。
5. `docker-compose-network.yaml` 启动三个 Peer 与一个 Raft Orderer。
6. `create-channel.sh` 通过 `osnadmin` 让 Orderer 加入通道，再让三个 Peer 加入通道并校验通道信息。

## 目录结构

```text
blockchain/network/
├── network.sh
├── configtx/
│   └── configtx.yaml
├── config/
│   └── core.yaml
├── docker/
│   ├── docker-compose-ca.yaml
│   └── docker-compose-network.yaml
├── connection-profiles/
│   ├── org1.json
│   ├── org2.json
│   └── org3.json
├── scripts/
│   ├── env.sh
│   ├── generate-crypto.sh
│   ├── register-identities.sh
│   ├── create-channel.sh
│   ├── verify-pki.sh
│   ├── deploy-cc.sh
│   ├── health-check.sh
│   └── reset-demo.sh
├── organizations/          # 运行时生成，已被 .gitignore 忽略
└── channel-artifacts/      # 运行时生成，已被 .gitignore 忽略
```

## 端口分配

| 端口 | 服务 |
| --- | --- |
| 7050 | Orderer 主监听端口 |
| 7053 | Orderer 管理接口，供 `osnadmin` 使用 |
| 9443 | Orderer 运维与指标接口 |
| 7051、7052、9444 | Org1 Peer、链码监听、运维接口 |
| 9051、9052、9445 | Org2 Peer、链码监听、运维接口 |
| 11051、11052、9446 | Org3 Peer、链码监听、运维接口 |
| 7054、8054、9054、10054 | Org1、Org2、Org3、Orderer 的 Fabric CA |

## 身份与证书

所有证书由各机构 Fabric CA 签发，MSP 开启 NodeOU 校验，证书的 OU 与身份类型一致：

| 身份 | 证书 OU | 路径 |
| --- | --- | --- |
| 机构管理员 | `admin` | `organizations/peerOrganizations/<org>.trustrag.com/users/Admin@<org>.trustrag.com/msp` |
| Peer 节点 | `peer` | `organizations/peerOrganizations/<org>.trustrag.com/peers/peer0.<org>.trustrag.com/msp` |
| Orderer 管理员 | `admin` | `organizations/ordererOrganizations/trustrag.com/users/Admin@trustrag.com/msp` |
| Orderer 节点 | `orderer` | `organizations/ordererOrganizations/trustrag.com/orderers/orderer.trustrag.com/msp` |
| 业务角色用户 | `client` | `organizations/peerOrganizations/<org>.trustrag.com/users/<role>@<org>.trustrag.com/msp` |

每个 MSP 目录包含 `cacerts`、`tlscacerts`、`signcerts`、`keystore` 与 `config.yaml`。Peer 与 Orderer 的 TLS 证书位于各自节点目录下的 `tls/`，其中 `tls/ca.crt` 是签发该证书的 CA 根证书。

业务角色身份使用 `client` OU，并在证书扩展 `1.2.3.4.5.6.7.8.1` 中携带 `role` 属性，链码可以通过 `GetAttributeValue("role")` 读取。

| 组织 | 身份 | 角色 |
| --- | --- | --- |
| Org1 | `contributor` | `contributor` |
| Org2 | `contributor` | `contributor` |
| Org2 | `reviewer` | `reviewer` |
| Org3 | `reviewer` | `reviewer` |
| Org3 | `auditor` | `auditor` |

## 连接描述

`connection-profiles/` 为 `services/fabric-gateway` 提供三份连接描述，字段与路径解析规则见 [connection-profiles/README.md](connection-profiles/README.md)。

每份描述包含 Peer 地址、Orderer 地址、TLS 根证书、业务角色与身份目录。Gateway 从身份的 `mspDir/signcerts` 读取签名证书，从 `mspDir/keystore` 读取私钥，即可加载 X.509 身份。

```sh
export FABRIC_MODE=live
export FABRIC_ORG_PROFILE=connection-profiles/org2.json
export FABRIC_IDENTITY=reviewer
```

## 常见问题

| 现象 | 处理方式 |
| --- | --- |
| `Cannot connect to the Docker daemon` | 启动 Docker Desktop 或执行 `colima start` |
| `端口 7050 已被占用` | 停止占用端口的进程，或先执行 `./network.sh down` |
| `检测到 organizations 已存在` | 执行 `./network.sh down` 后重新启动 |
| `缺少命令 peer` | 安装 Fabric 二进制并把 `bin` 目录加入 `PATH` |
| `osnadmin` 连接失败 | 确认 `orderer.trustrag.com` 容器处于 Up 状态，端口 7053 未被占用 |

完全重置网络：

```sh
./network.sh reset
```
