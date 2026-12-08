#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/env.sh"

identity_exists() {
  local org="$1" name="$2" admin_home="${FABRIC_CA_DIR}/clients/${org}/admin"
  ca_client "$org" "$admin_home" identity list \
    -u "https://localhost:$(org_ca_port "$org")" \
    --caname "ca-${org}" \
    --tls.certfiles "$(ca_tls_cert "$org")" \
    --id "$name" 2>/dev/null | grep -q "Name: ${name}"
}

register_role_identity() {
  local org="$1" role="$2" domain msp_dir admin_home
  domain="$(org_domain "$org")"
  msp_dir="$(role_user_dir "$org" "$role")/msp"
  admin_home="${FABRIC_CA_DIR}/clients/${org}/admin"

  if identity_exists "$org" "$role"; then
    log "${org} 角色身份 ${role} 已注册"
  else
    log "注册 ${org} 角色身份 ${role}"
    ca_client "$org" "$admin_home" register \
      -u "https://localhost:$(org_ca_port "$org")" \
      --caname "ca-${org}" \
      --tls.certfiles "$(ca_tls_cert "$org")" \
      --id.name "$role" \
      --id.secret "$(role_secret "$role")" \
      --id.type client \
      --id.attrs "role=${role}:ecert"
  fi

  if [ -f "$msp_dir/signcerts/cert.pem" ]; then
    log "${org} 角色身份 ${role} 证书已存在"
    return
  fi

  log "签发 ${org} 角色身份 ${role} 证书"
  ca_enroll "$org" "$role" "$(role_secret "$role")" "$msp_dir" \
    "C=CN,O=${domain},OU=client"
  write_msp_config "$msp_dir"
}

main() {
  require_cmd fabric-ca-client
  local org
  for org in $PEER_ORGS; do
    port_open localhost "$(org_ca_port "$org")" ||
      fatal "${org} 的 Fabric CA 未启动，请先执行 ./network.sh up"
  done

  for org in $PEER_ORGS; do
    local role
    for role in $(org_roles "$org"); do
      register_role_identity "$org" "$role"
    done
  done
  log "三机构角色身份签发完成"
}

main
