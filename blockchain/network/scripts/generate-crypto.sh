#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/env.sh"

start_cas() {
  log "启动四个机构 CA"
  mkdir -p "$FABRIC_CA_DIR"/org1 "$FABRIC_CA_DIR"/org2 "$FABRIC_CA_DIR"/org3 "$FABRIC_CA_DIR"/orderer
  docker compose -f "$COMPOSE_CA_FILE" up -d
  for org in $PEER_ORGS orderer; do
    wait_for_file "$(ca_tls_cert "$org")" 90
    wait_for_port localhost "$(org_ca_port "$org")" 90
  done
}

enroll_org_admin() {
  local org="$1" domain msp_dir bootstrap_home
  domain="$(org_domain "$org")"
  msp_dir="$(admin_msp_dir "$org")"
  bootstrap_home="${FABRIC_CA_DIR}/clients/${org}/admin"
  log "签发 ${org} 管理员证书"
  ca_enroll "$org" admin adminpw "${FABRIC_CA_DIR}/clients/${org}/bootstrap/msp" "C=CN,O=${domain},OU=client"
  ca_register "$org" "$bootstrap_home" orgadmin orgadminpw admin
  ca_enroll "$org" orgadmin orgadminpw "$msp_dir" "C=CN,O=${domain},OU=admin"
  write_msp_config "$msp_dir"
  mkdir -p "$(org_root "$org")/msp"
  cp -R "$msp_dir"/. "$(org_root "$org")/msp/"
}

enroll_peer() {
  local org="$1" domain root admin_home peer_host
  domain="$(org_domain "$org")"
  root="$(org_root "$org")"
  admin_home="${FABRIC_CA_DIR}/clients/${org}/admin"
  peer_host="peer0.${domain}"

  log "签发 ${org} Peer 身份与 TLS 证书"
  ca_register "$org" "$admin_home" peer0 peer0pw peer
  ca_enroll "$org" peer0 peer0pw "${root}/peers/${peer_host}/msp" "C=CN,O=${domain},OU=peer"
  write_msp_config "${root}/peers/${peer_host}/msp"
  ca_enroll_tls "$org" peer0 peer0pw "${root}/peers/${peer_host}/tls" \
    "C=CN,O=${domain},OU=peer" "${peer_host},localhost,127.0.0.1"
}

enroll_orderer() {
  local root admin_home
  root="$(org_root orderer)"
  admin_home="${FABRIC_CA_DIR}/clients/orderer/admin"

  log "签发 Orderer 身份与 TLS 证书"
  ca_register orderer "$admin_home" orderer ordererpw orderer
  ca_enroll orderer orderer ordererpw "${root}/orderers/${ORDERER_HOST}/msp" \
    "C=CN,O=${DOMAIN},OU=orderer"
  write_msp_config "${root}/orderers/${ORDERER_HOST}/msp"
  ca_enroll_tls orderer orderer ordererpw "${root}/orderers/${ORDERER_HOST}/tls" \
    "C=CN,O=${DOMAIN},OU=orderer" "${ORDERER_HOST},localhost,127.0.0.1"
}

main() {
  start_cas
  for org in $PEER_ORGS; do
    enroll_org_admin "$org"
    enroll_peer "$org"
  done
  enroll_org_admin orderer
  enroll_orderer
  log "机构证书生成完成"
}

main
