#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/env.sh"

main() {
  log "清理旧网络与账本"
  bash "${NETWORK_DIR}/network.sh" down

  log "启动三机构网络并创建通道"
  bash "${NETWORK_DIR}/network.sh" up createChannel

  log "校验机构证书与连接描述"
  bash "${SCRIPT_DIR}/verify-pki.sh"

  log "部署 ${CC_NAME} 链码"
  bash "${SCRIPT_DIR}/deploy-cc.sh"

  log "执行健康检查"
  bash "${SCRIPT_DIR}/health-check.sh"

  log "演示环境已就绪"
}

main
