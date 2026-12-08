#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/env.sh"

REPO_ROOT="$(cd "${NETWORK_DIR}/../.." && pwd)"
PASS_COUNT=0

ok() {
  printf '[ok] %s\n' "$*"
  PASS_COUNT=$((PASS_COUNT + 1))
}

verify_chain() {
  local cert="$1" ca="$2" label="$3"
  [ -f "$cert" ] || fatal "缺少证书: $cert"
  [ -f "$ca" ] || fatal "缺少 CA 证书: $ca"
  openssl verify -CAfile "$ca" "$cert" >/dev/null 2>&1 ||
    fatal "${label} 证书链校验失败"
  ok "${label} 证书链有效"
}

cert_ou() {
  openssl x509 -in "$1" -noout -subject -nameopt RFC2253 |
    sed -n 's/.*OU=\([^,]*\).*/\1/p'
}

verify_ou() {
  local cert="$1" expected="$2" label="$3" actual
  actual="$(cert_ou "$cert")"
  [ "$actual" = "$expected" ] ||
    fatal "${label} 的 OU 期望 ${expected}，实际 ${actual:-空}"
  ok "${label} OU=${expected}"
}

verify_role_attr() {
  local cert="$1" expected="$2" label="$3" text
  text="$(openssl x509 -in "$cert" -noout -text | tr -d ' \n\t')"
  printf '%s' "$text" | grep -q "\"role\":\"${expected}\"" ||
    fatal "${label} 缺少 role=${expected} 属性"
  ok "${label} role=${expected}"
}

verify_profile() {
  local org="$1" profile
  profile="${NETWORK_DIR}/connection-profiles/${org}.json"
  [ -f "$profile" ] || fatal "缺少连接描述: $profile"

  python3 - "$profile" "$REPO_ROOT" "$(org_msp_id "$org")" "$(org_roles "$org")" "$CHANNEL_NAME" <<'PY'
import json
import os
import sys

profile_path, repo_root, msp_id, roles_text, channel = sys.argv[1:6]
expected_roles = sorted(roles_text.split())


def die(message):
    print(f"连接描述校验失败: {message}", file=sys.stderr)
    sys.exit(1)


with open(profile_path, encoding="utf-8") as handle:
    profile = json.load(handle)

if profile.get("mspId") != msp_id:
    die(f"{profile_path} 的 mspId 期望 {msp_id}")
if profile.get("channel") != channel:
    die(f"{profile_path} 的 channel 期望 {channel}")
if sorted(profile.get("roles", [])) != expected_roles:
    die(f"{profile_path} 的 roles 期望 {expected_roles}")

base_dir = os.path.join(repo_root, profile["baseDir"])
for section in ("peer", "orderer"):
    tls_cert = os.path.join(base_dir, profile[section]["tlsRootCert"])
    if not os.path.isfile(tls_cert):
        die(f"{section}.tlsRootCert 不存在: {tls_cert}")

names = []
for identity in profile.get("identities", []):
    msp_dir = os.path.join(base_dir, identity["mspDir"])
    signcerts = os.path.join(msp_dir, "signcerts")
    keystore = os.path.join(msp_dir, "keystore")
    if not os.path.isdir(signcerts) or not any(
        name.endswith(".pem") for name in os.listdir(signcerts)
    ):
        die(f"身份 {identity['name']} 缺少签名证书: {signcerts}")
    if not os.path.isdir(keystore) or not any(
        name.endswith("_sk") for name in os.listdir(keystore)
    ):
        die(f"身份 {identity['name']} 缺少私钥: {keystore}")
    if identity.get("role") not in expected_roles:
        die(f"身份 {identity['name']} 的角色 {identity.get('role')} 不在组织角色列表中")
    names.append(identity["name"])

if profile.get("defaultIdentity") not in names:
    die(f"defaultIdentity {profile.get('defaultIdentity')} 不在 identities 列表中")
PY

  ok "${org} 连接描述有效"
}

main() {
  require_cmd openssl
  require_cmd python3

  local org domain root ca
  for org in $PEER_ORGS; do
    domain="$(org_domain "$org")"
    root="$(org_root "$org")"
    ca="${FABRIC_CA_DIR}/${org}/ca-cert.pem"

    verify_chain "${root}/users/Admin@${domain}/msp/signcerts/cert.pem" "$ca" "${org} 管理员"
    verify_ou "${root}/users/Admin@${domain}/msp/signcerts/cert.pem" admin "${org} 管理员"

    verify_chain "${root}/peers/peer0.${domain}/msp/signcerts/cert.pem" "$ca" "${org} Peer"
    verify_ou "${root}/peers/peer0.${domain}/msp/signcerts/cert.pem" peer "${org} Peer"

    verify_chain "${root}/peers/peer0.${domain}/tls/server.crt" "$ca" "${org} Peer TLS"

    local role cert
    for role in $(org_roles "$org"); do
      cert="$(role_user_dir "$org" "$role")/msp/signcerts/cert.pem"
      verify_chain "$cert" "$ca" "${org} ${role}"
      verify_ou "$cert" client "${org} ${role}"
      verify_role_attr "$cert" "$role" "${org} ${role}"
    done

    verify_profile "$org"
  done

  ca="${FABRIC_CA_DIR}/orderer/ca-cert.pem"
  verify_chain "$(org_root orderer)/users/Admin@${DOMAIN}/msp/signcerts/cert.pem" "$ca" "Orderer 管理员"
  verify_ou "$(org_root orderer)/users/Admin@${DOMAIN}/msp/signcerts/cert.pem" admin "Orderer 管理员"
  verify_chain "$(org_root orderer)/orderers/${ORDERER_HOST}/msp/signcerts/cert.pem" "$ca" "Orderer 节点"
  verify_ou "$(org_root orderer)/orderers/${ORDERER_HOST}/msp/signcerts/cert.pem" orderer "Orderer 节点"
  verify_chain "$(org_root orderer)/orderers/${ORDERER_HOST}/tls/server.crt" "$ca" "Orderer TLS"

  log "PKI 校验通过，共 ${PASS_COUNT} 项"
}

main
