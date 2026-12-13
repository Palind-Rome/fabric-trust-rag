#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/env.sh"

sha256_hex() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum | awk '{print $1}'
  else
    shasum -a 256 | awk '{print $1}'
  fi
}

require_tools() {
  require_cmd docker
  require_cmd peer
  require_cmd openssl
  require_cmd python3
  [ -d "$CHAINCODE_DIR" ] || fatal "缺少链码目录: $CHAINCODE_DIR"
}

package_chaincode() {
  mkdir -p "$ARTIFACTS_DIR"
  log "打包链码 ${CC_NAME} ${CC_VERSION}"
  FABRIC_CFG_PATH="$FABRIC_PEER_CONFIG" peer lifecycle chaincode package "$CC_PACKAGE" \
    --path "$CHAINCODE_DIR" \
    --lang golang \
    --label "$CC_LABEL"
}

installed_on() {
  local org="$1"
  peer_env "$org"
  peer lifecycle chaincode queryinstalled 2>/dev/null | grep -q "Label: ${CC_LABEL}"
}

install_chaincode() {
  local org
  for org in $PEER_ORGS; do
    if installed_on "$org"; then
      log "${org} 已安装 ${CC_LABEL}"
      continue
    fi
    peer_env "$org"
    log "${org} 安装 ${CC_LABEL}"
    peer lifecycle chaincode install "$CC_PACKAGE"
  done
}

query_package_id() {
  local output package_id
  peer_env org1
  output="$(peer lifecycle chaincode queryinstalled)"
  package_id="$(printf '%s\n' "$output" |
    sed -n "s/^Package ID: \(.*\), Label: ${CC_LABEL}$/\1/p" |
    head -n 1)"
  [ -n "$package_id" ] || fatal "无法获取 ${CC_LABEL} 的 Package ID"
  printf '%s' "$package_id"
}

approve_chaincode() {
  local org
  for org in $PEER_ORGS; do
    peer_env "$org"
    if peer lifecycle chaincode queryapproved \
      -C "$CHANNEL_NAME" -n "$CC_NAME" --sequence "$CC_SEQUENCE" 2>/dev/null |
      grep -q "package-id: ${PACKAGE_ID}"; then
      log "${org} 已批准链码定义"
      continue
    fi
    log "${org} 批准链码定义"
    peer lifecycle chaincode approveformyorg \
      -o localhost:7050 \
      --ordererTLSHostnameOverride "$ORDERER_HOST" \
      --channelID "$CHANNEL_NAME" \
      --name "$CC_NAME" \
      --version "$CC_VERSION" \
      --package-id "$PACKAGE_ID" \
      --sequence "$CC_SEQUENCE" \
      --tls \
      --cafile "$(orderer_tls_ca)" \
      --channel-config-policy "$CC_POLICY"
  done
}

check_readiness() {
  local output org
  peer_env org1
  output="$(peer lifecycle chaincode checkcommitreadiness \
    -C "$CHANNEL_NAME" \
    -n "$CC_NAME" \
    --version "$CC_VERSION" \
    --sequence "$CC_SEQUENCE" \
    --channel-config-policy "$CC_POLICY" \
    --output json)"
  for org in $PEER_ORGS; do
    printf '%s' "$output" | python3 -c '
import json
import sys

msp_id = sys.argv[1]
approvals = json.load(sys.stdin)["approvals"]
if approvals.get(msp_id) is not True:
    raise SystemExit(1)
' "$(org_msp_id "$org")" ||
      fatal "${org} 尚未批准链码定义"
  done
  log "三机构均已批准链码定义"
}

committed_definition() {
  peer_env org1
  local committed
  if ! committed="$(peer lifecycle chaincode querycommitted \
    -C "$CHANNEL_NAME" -n "$CC_NAME" --output json 2>/dev/null)"; then
    return 1
  fi
  printf '%s' "$committed" | python3 -c '
import json
import sys

definition = json.load(sys.stdin)
print(definition["sequence"], definition["version"])
' || fatal "无法解析已提交的链码定义"
}

commit_chaincode() {
  peer_env org1
  log "提交链码定义"
  # All three local peers certify localhost, each with its own TLS root.
  CORE_PEER_TLS_SERVERHOSTOVERRIDE=localhost peer lifecycle chaincode commit \
    -o localhost:7050 \
    --ordererTLSHostnameOverride "$ORDERER_HOST" \
    --channelID "$CHANNEL_NAME" \
    --name "$CC_NAME" \
    --version "$CC_VERSION" \
    --sequence "$CC_SEQUENCE" \
    --tls \
    --cafile "$(orderer_tls_ca)" \
    --peerAddresses "localhost:$(peer_port org1)" \
    --tlsRootCertFiles "$(peer_tls_ca org1)" \
    --peerAddresses "localhost:$(peer_port org2)" \
    --tlsRootCertFiles "$(peer_tls_ca org2)" \
    --peerAddresses "localhost:$(peer_port org3)" \
    --tlsRootCertFiles "$(peer_tls_ca org3)" \
    --channel-config-policy "$CC_POLICY"
}

smoke_test() {
  local msp_dir key chunk_hash merkle_root payload signature input_json request_json
  msp_dir="$(role_user_dir org1 contributor)/msp"
  key="$(find "${msp_dir}/keystore" -maxdepth 1 -type f -name '*_sk' | head -n 1)"
  [ -n "$key" ] || fatal "缺少 Org1 contributor 私钥"

  peer_env org1
  if peer chaincode query -C "$CHANNEL_NAME" -n "$CC_NAME" \
    -c "{\"function\":\"GetDocument\",\"Args\":[\"${SMOKE_DOC_ID}\",\"1\"]}" >/dev/null 2>&1; then
    log "冒烟文档 ${SMOKE_DOC_ID} 已存在"
  else
    chunk_hash="$(printf '%s' 'trustrag smoke chunk' | sha256_hex)"
    merkle_root="$chunk_hash"
    payload="${SMOKE_DOC_ID}:1:${merkle_root}"
    signature="$(printf '%s' "$payload" |
      openssl dgst -sha256 -sign "$key" |
      base64 |
      tr -d '\n')"
    input_json="$(python3 - "$SMOKE_DOC_ID" "$signature" "$merkle_root" "$chunk_hash" <<'PY'
import json
import sys

doc_id, signature, merkle_root, chunk_hash = sys.argv[1:5]
print(json.dumps({
    "doc_id": doc_id,
    "version": 1,
    "title": "TrustRAG smoke document",
    "domain": "smoke",
    "author_org": "Org1MSP",
    "author_signature": signature,
    "merkle_root": merkle_root,
    "chunk_hashes": [chunk_hash],
    "ipfs_cid": "",
    "required_approvals": 2,
}, ensure_ascii=False))
PY
)"
    request_json="$(python3 -c \
      'import json, sys; print(json.dumps({"function": "RegisterDocument", "Args": [sys.argv[1]]}))' \
      "$input_json")"
    log "提交冒烟文档 ${SMOKE_DOC_ID}"
    role_env org1 contributor
    peer chaincode invoke \
      -o localhost:7050 \
      --ordererTLSHostnameOverride "$ORDERER_HOST" \
      -C "$CHANNEL_NAME" \
      -n "$CC_NAME" \
      --peerAddresses "localhost:$(peer_port org1)" \
      --tlsRootCertFiles "$(peer_tls_ca org1)" \
      --peerAddresses "localhost:$(peer_port org2)" \
      --tlsRootCertFiles "$(peer_tls_ca org2)" \
      --peerAddresses "localhost:$(peer_port org3)" \
      --tlsRootCertFiles "$(peer_tls_ca org3)" \
      --tls \
      --cafile "$(orderer_tls_ca)" \
      --waitForEvent \
      --waitForEventTimeout 30s \
      -c "$request_json"
  fi

  local org attempt found
  for org in $PEER_ORGS; do
    peer_env "$org"
    found=false
    for attempt in 1 2 3 4 5 6 7 8 9 10; do
      if peer chaincode query -C "$CHANNEL_NAME" -n "$CC_NAME" \
        -c "{\"function\":\"GetDocument\",\"Args\":[\"${SMOKE_DOC_ID}\",\"1\"]}" 2>/dev/null |
        grep -q "\"doc_id\":\"${SMOKE_DOC_ID}\""; then
        found=true
        break
      fi
      sleep 2
    done
    [ "$found" = true ] || fatal "${org} 无法查询冒烟文档 ${SMOKE_DOC_ID}"
    log "${org} 查询冒烟文档成功"
  done
}

main() {
  local current sequence version
  require_tools
  package_chaincode
  install_chaincode
  PACKAGE_ID="$(query_package_id)"
  log "Package ID: ${PACKAGE_ID}"
  if current="$(committed_definition)"; then
    read -r sequence version <<<"$current"
    if [ "$sequence" -gt "$CC_SEQUENCE" ]; then
      fatal "已提交的 sequence ${sequence} 高于目标 sequence ${CC_SEQUENCE}"
    fi
    if [ "$sequence" = "$CC_SEQUENCE" ] && [ "$version" = "$CC_VERSION" ]; then
      log "链码 ${CC_NAME} 已提交 sequence ${sequence} version ${version}，跳过批准与提交"
      smoke_test
      log "链码 ${CC_NAME} 部署完成"
      return
    fi
  fi
  approve_chaincode
  check_readiness
  commit_chaincode
  smoke_test
  log "链码 ${CC_NAME} 部署完成"
}

main
