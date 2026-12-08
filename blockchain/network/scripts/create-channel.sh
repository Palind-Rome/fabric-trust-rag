#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/env.sh"

channel_exists() {
  osnadmin_list 2>/dev/null | grep -q "\"name\": \"${CHANNEL_NAME}\""
}

main() {
  [ -f "$CHANNEL_BLOCK" ] || fatal "缺少通道创世区块 $CHANNEL_BLOCK"

  if channel_exists; then
    log "通道 ${CHANNEL_NAME} 已存在，跳过创建"
  else
    log "在 Orderer 上创建通道 ${CHANNEL_NAME}"
    osnadmin channel join \
      --channelID "$CHANNEL_NAME" \
      --config-block "$CHANNEL_BLOCK" \
      -o localhost:7053 \
      --ca-file "$(orderer_tls_ca)" \
      --client-cert "$(orderer_admin_cert)" \
      --client-key "$(orderer_admin_key)"
  fi

  for org in $PEER_ORGS; do
    peer_env "$org"
    if peer channel list 2>/dev/null | grep -q "$CHANNEL_NAME"; then
      log "${org} 已加入通道 ${CHANNEL_NAME}"
      continue
    fi
    log "${org} 加入通道 ${CHANNEL_NAME}"
    peer channel join -b "$CHANNEL_BLOCK"
  done

  for org in $PEER_ORGS; do
    peer_env "$org"
    peer channel getinfo -c "$CHANNEL_NAME" >/dev/null
    log "${org} 通道校验通过"
  done
  log "通道 ${CHANNEL_NAME} 创建完成"
}

main
