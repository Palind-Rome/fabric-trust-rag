#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/scripts/env.sh"

usage() {
  cat <<EOF
用法: ./network.sh <命令> [参数]

命令:
  up [createChannel]  启动 CA、Peer 与 Orderer，可选创建通道
  createChannel       在已启动的网络中创建通道 ${CHANNEL_NAME}
  verify              校验机构证书链、角色属性与连接描述
  deployCC            打包、安装、批准并提交 ${CC_NAME} 链码
  health              检查容器、通道、链码与冒烟数据
  reset               清理旧账本并重建完整演示环境
  status              查看容器、通道与区块高度
  down                停止容器并删除本地产物

示例:
  ./network.sh up createChannel
  ./network.sh status
  ./network.sh down
EOF
}

require_tools() {
  require_cmd docker
  docker compose version >/dev/null 2>&1 || fatal "需要 Docker Compose v2"
  require_cmd configtxgen
  require_cmd peer
  require_cmd osnadmin
  require_cmd fabric-ca-client
}

check_ports() {
  local entries=(
    "7050:orderer"
    "7051:peer0.org1"
    "7052:peer0.org1-chaincode"
    "7053:orderer-admin"
    "7054:ca-org1"
    "8054:ca-org2"
    "9051:peer0.org2"
    "9052:peer0.org2-chaincode"
    "9054:ca-org3"
    "9443:orderer-ops"
    "9444:peer0.org1-ops"
    "9445:peer0.org2-ops"
    "9446:peer0.org3-ops"
    "10054:ca-orderer"
    "11051:peer0.org3"
    "11052:peer0.org3-chaincode"
  )
  local entry port name
  for entry in "${entries[@]}"; do
    port="${entry%%:*}"
    name="${entry#*:}"
    if port_open localhost "$port"; then
      fatal "端口 ${port} 已被占用，冲突服务: ${name}"
    fi
  done
}

generate_artifacts() {
  log "生成通道创世区块"
  FABRIC_CFG_PATH="${SCRIPT_DIR}/configtx" configtxgen \
    -profile TrustRAGChannel \
    -channelID "$CHANNEL_NAME" \
    -outputBlock "$CHANNEL_BLOCK"
}

wait_for_network() {
  log "等待 Peer 与 Orderer 端口就绪"
  wait_for_port localhost 7050 90
  local org
  for org in $PEER_ORGS; do
    wait_for_port localhost "$(peer_port "$org")" 90
  done
}

up_network() {
  local create_channel="${1:-false}"
  require_tools

  if [ -d "$ORGS_DIR" ] && [ -n "$(ls -A "$ORGS_DIR" 2>/dev/null)" ]; then
    fatal "检测到 ${ORGS_DIR} 已存在，请先执行 ./network.sh down"
  fi

  check_ports
  mkdir -p "$ORGS_DIR" "$ARTIFACTS_DIR"
  bash "${SCRIPT_DIR}/scripts/generate-crypto.sh"
  bash "${SCRIPT_DIR}/scripts/register-identities.sh"
  generate_artifacts

  log "启动 Peer 与 Orderer 容器"
  docker compose -f "$COMPOSE_NETWORK_FILE" up -d
  wait_for_network

  if [ "$create_channel" = "createChannel" ]; then
    bash "${SCRIPT_DIR}/scripts/create-channel.sh"
  fi
  log "网络已就绪"
}

create_channel() {
  require_tools
  wait_for_network
  bash "${SCRIPT_DIR}/scripts/create-channel.sh"
}

status_network() {
  require_tools
  log "CA 容器状态"
  docker compose -f "$COMPOSE_CA_FILE" ps
  log "Peer 与 Orderer 容器状态"
  docker compose -f "$COMPOSE_NETWORK_FILE" ps

  local org
  for org in $PEER_ORGS; do
    peer_env "$org"
    if peer channel getinfo -c "$CHANNEL_NAME" >/dev/null 2>&1; then
      log "${org} 通道 ${CHANNEL_NAME} 高度: $(peer channel getinfo -c "$CHANNEL_NAME" | sed -n 's/.*"height":\([0-9]*\).*/\1/p')"
    else
      log "${org} 尚未加入通道 ${CHANNEL_NAME}"
    fi
  done

  if osnadmin_list >/dev/null 2>&1; then
    log "Orderer 通道列表"
    osnadmin_list
  else
    log "Orderer 管理接口暂不可用"
  fi
}

verify_network() {
  require_cmd openssl
  bash "${SCRIPT_DIR}/scripts/verify-pki.sh"
}

clean_generated() {
  case "$ORGS_DIR" in
    "${NETWORK_DIR}"/*) ;;
    *) fatal "拒绝删除意外路径: $ORGS_DIR" ;;
  esac
  rm -rf "$ORGS_DIR" "$ARTIFACTS_DIR"
}

down_network() {
  require_cmd docker
  docker compose -f "$COMPOSE_NETWORK_FILE" down --volumes --remove-orphans || true
  docker compose -f "$COMPOSE_CA_FILE" down --volumes --remove-orphans || true
  clean_generated
  log "网络已停止，本地证书与通道产物已清理"
}

case "${1:-}" in
  up)
    up_network "${2:-}"
    ;;
  createChannel)
    create_channel
    ;;
  verify)
    verify_network
    ;;
  deployCC)
    bash "${SCRIPT_DIR}/scripts/deploy-cc.sh"
    ;;
  health)
    bash "${SCRIPT_DIR}/scripts/health-check.sh"
    ;;
  reset)
    bash "${SCRIPT_DIR}/scripts/reset-demo.sh"
    ;;
  status)
    status_network
    ;;
  down)
    down_network
    ;;
  *)
    usage
    exit 1
    ;;
esac
