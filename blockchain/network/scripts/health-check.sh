#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/env.sh"

check_container() {
  local name="$1"
  docker inspect -f '{{.State.Running}}' "$name" 2>/dev/null | grep -q true ||
    fatal "容器 ${name} 未运行"
  log "${name} 运行中"
}

main() {
  require_cmd docker
  require_cmd peer

  local container
  for container in ca_org1 ca_org2 ca_org3 ca_orderer \
    orderer.trustrag.com \
    peer0.org1.trustrag.com peer0.org2.trustrag.com peer0.org3.trustrag.com; do
    check_container "$container"
  done

  local org
  for org in $PEER_ORGS; do
    peer_env "$org"
    peer channel getinfo -c "$CHANNEL_NAME" >/dev/null ||
      fatal "${org} 未加入通道 ${CHANNEL_NAME}"
    log "${org} 通道 ${CHANNEL_NAME} 正常"
  done

  for org in $PEER_ORGS; do
    peer_env "$org"
    peer lifecycle chaincode querycommitted -C "$CHANNEL_NAME" -n "$CC_NAME" >/dev/null ||
      fatal "${org} 未提交链码 ${CC_NAME}"
    log "${org} 链码 ${CC_NAME} 已提交"
  done

  peer_env org1
  peer chaincode query -C "$CHANNEL_NAME" -n "$CC_NAME" \
    -c "{\"function\":\"GetDocument\",\"Args\":[\"${SMOKE_DOC_ID}\",\"1\"]}" >/dev/null ||
    fatal "冒烟文档 ${SMOKE_DOC_ID} 不可查询，请先执行 deploy-cc.sh"
  log "冒烟文档 ${SMOKE_DOC_ID} 可查询"
  log "演示环境健康检查通过"
}

main
