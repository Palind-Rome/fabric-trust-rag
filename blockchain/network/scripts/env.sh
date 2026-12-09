#!/usr/bin/env bash

set -euo pipefail

NETWORK_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export NETWORK_DIR

export CHANNEL_NAME="${CHANNEL_NAME:-ragchannel}"
export DOMAIN="${DOMAIN:-trustrag.com}"
export ORDERER_NAME="${ORDERER_NAME:-orderer}"
export ORDERER_HOST="${ORDERER_NAME}.${DOMAIN}"

export FABRIC_VERSION="${FABRIC_VERSION:-2.5.16}"
export FABRIC_CA_VERSION="${FABRIC_CA_VERSION:-1.5.23}"

export ORGS_DIR="${NETWORK_DIR}/organizations"
export FABRIC_CA_DIR="${ORGS_DIR}/fabric-ca"
export ARTIFACTS_DIR="${NETWORK_DIR}/channel-artifacts"
export CHANNEL_BLOCK="${ARTIFACTS_DIR}/${CHANNEL_NAME}.block"
export CHAINCODE_DIR="${CHAINCODE_DIR:-${NETWORK_DIR}/../chaincode}"

export CC_NAME="${CC_NAME:-trustrag}"
export CC_VERSION="${CC_VERSION:-1.0}"
export CC_SEQUENCE="${CC_SEQUENCE:-1}"
export CC_LABEL="${CC_LABEL:-${CC_NAME}_${CC_VERSION}}"
export CC_POLICY="${CC_POLICY:-/Channel/Application/Endorsement}"
export CC_PACKAGE="${CC_PACKAGE:-${ARTIFACTS_DIR}/${CC_NAME}.tar.gz}"
export SMOKE_DOC_ID="${SMOKE_DOC_ID:-trustrag-smoke-doc}"

export COMPOSE_CA_FILE="${NETWORK_DIR}/docker/docker-compose-ca.yaml"
export COMPOSE_NETWORK_FILE="${NETWORK_DIR}/docker/docker-compose-network.yaml"
export FABRIC_PEER_CONFIG="${NETWORK_DIR}/config"

export TRUSTRAG_UID="${TRUSTRAG_UID:-$(id -u)}"
export TRUSTRAG_GID="${TRUSTRAG_GID:-$(id -g)}"

export PEER_ORGS="org1 org2 org3"

log() {
  printf '[trustrag] %s\n' "$*"
}

fatal() {
  printf '[trustrag] 错误: %s\n' "$*" >&2
  exit 1
}

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || fatal "缺少命令 $1，请先安装 Fabric 2.5 二进制并加入 PATH"
}

org_ca_port() {
  case "$1" in
    org1) echo 7054 ;;
    org2) echo 8054 ;;
    org3) echo 9054 ;;
    orderer) echo 10054 ;;
    *) fatal "未知组织: $1" ;;
  esac
}

org_msp_id() {
  case "$1" in
    org1) echo Org1MSP ;;
    org2) echo Org2MSP ;;
    org3) echo Org3MSP ;;
    orderer) echo OrdererMSP ;;
    *) fatal "未知组织: $1" ;;
  esac
}

org_domain() {
  case "$1" in
    orderer) echo "$DOMAIN" ;;
    org1 | org2 | org3) echo "$1.$DOMAIN" ;;
    *) fatal "未知组织: $1" ;;
  esac
}

org_roles() {
  case "$1" in
    org1) echo "contributor" ;;
    org2) echo "contributor reviewer" ;;
    org3) echo "reviewer auditor" ;;
    *) fatal "未知组织: $1" ;;
  esac
}

role_user_dir() {
  local org="$1" role="$2" domain
  domain="$(org_domain "$org")"
  echo "$(org_root "$org")/users/${role}@${domain}"
}

role_secret() {
  echo "${1}pw"
}

org_root() {
  case "$1" in
    orderer) echo "${ORGS_DIR}/ordererOrganizations/${DOMAIN}" ;;
    org1 | org2 | org3) echo "${ORGS_DIR}/peerOrganizations/$1.${DOMAIN}" ;;
    *) fatal "未知组织: $1" ;;
  esac
}

peer_port() {
  case "$1" in
    org1) echo 7051 ;;
    org2) echo 9051 ;;
    org3) echo 11051 ;;
    *) fatal "未知组织: $1" ;;
  esac
}

peer_chaincode_port() {
  case "$1" in
    org1) echo 7052 ;;
    org2) echo 9052 ;;
    org3) echo 11052 ;;
    *) fatal "未知组织: $1" ;;
  esac
}

peer_ops_port() {
  case "$1" in
    org1) echo 9444 ;;
    org2) echo 9445 ;;
    org3) echo 9446 ;;
    *) fatal "未知组织: $1" ;;
  esac
}

admin_msp_dir() {
  local org="$1" domain
  domain="$(org_domain "$org")"
  echo "$(org_root "$org")/users/Admin@${domain}/msp"
}

ca_tls_cert() {
  echo "${FABRIC_CA_DIR}/$1/tls-cert.pem"
}

ca_client() {
  local org="$1" home="$2"
  shift 2
  FABRIC_CA_CLIENT_HOME="$home" fabric-ca-client "$@"
}

ca_enroll() {
  local org="$1" identity="$2" secret="$3" msp_dir="$4" csr_names="$5"
  local home="${FABRIC_CA_DIR}/clients/${org}/${identity}"
  mkdir -p "$msp_dir"
  ca_client "$org" "$home" enroll \
    -u "https://${identity}:${secret}@localhost:$(org_ca_port "$org")" \
    --caname "ca-${org}" \
    --tls.certfiles "$(ca_tls_cert "$org")" \
    -M "$msp_dir" \
    --csr.names "$csr_names"
}

ca_register() {
  local org="$1" admin_home="$2" name="$3" secret="$4" type="$5"
  ca_client "$org" "$admin_home" register \
    -u "https://localhost:$(org_ca_port "$org")" \
    --caname "ca-${org}" \
    --tls.certfiles "$(ca_tls_cert "$org")" \
    --id.name "$name" \
    --id.secret "$secret" \
    --id.type "$type"
}

ca_enroll_tls() {
  local org="$1" identity="$2" secret="$3" tls_dir="$4" csr_names="$5" hosts="$6"
  local home="${FABRIC_CA_DIR}/clients/${org}/${identity}-tls" ca_root
  mkdir -p "$tls_dir"
  ca_client "$org" "$home" enroll \
    -u "https://${identity}:${secret}@localhost:$(org_ca_port "$org")" \
    --caname "ca-${org}" \
    --tls.certfiles "$(ca_tls_cert "$org")" \
    -M "$tls_dir" \
    --enrollment.profile tls \
    --csr.names "$csr_names" \
    --csr.hosts "$hosts"
  cp "$(find "$tls_dir/signcerts" -maxdepth 1 -type f -name '*.pem' | head -n 1)" "$tls_dir/server.crt"
  cp "$(find "$tls_dir/keystore" -maxdepth 1 -type f -name '*_sk' | head -n 1)" "$tls_dir/server.key"
  ca_root="${FABRIC_CA_DIR}/${org}/ca-cert.pem"
  [ -f "$ca_root" ] || fatal "缺少 CA 根证书: $ca_root"
  cp "$ca_root" "$tls_dir/ca.crt"
}

write_msp_config() {
  local msp_dir="$1" ca_cert
  ca_cert="$(find "$msp_dir/cacerts" -maxdepth 1 -type f -name '*.pem' | head -n 1)"
  [ -n "$ca_cert" ] || fatal "MSP 目录缺少 CA 证书: $msp_dir"
  mkdir -p "$msp_dir/tlscacerts"
  cp "$ca_cert" "$msp_dir/tlscacerts/ca.crt"
  cat > "$msp_dir/config.yaml" <<EOF
NodeOUs:
  Enable: true
  ClientOUIdentifier:
    Certificate: cacerts/$(basename "$ca_cert")
    OrganizationalUnitIdentifier: client
  PeerOUIdentifier:
    Certificate: cacerts/$(basename "$ca_cert")
    OrganizationalUnitIdentifier: peer
  AdminOUIdentifier:
    Certificate: cacerts/$(basename "$ca_cert")
    OrganizationalUnitIdentifier: admin
  OrdererOUIdentifier:
    Certificate: cacerts/$(basename "$ca_cert")
    OrganizationalUnitIdentifier: orderer
EOF
}

peer_env() {
  local org="$1" domain root
  domain="$(org_domain "$org")"
  root="$(org_root "$org")"
  export FABRIC_CFG_PATH="$FABRIC_PEER_CONFIG"
  export CORE_PEER_TLS_ENABLED=true
  export CORE_PEER_LOCALMSPID="$(org_msp_id "$org")"
  export CORE_PEER_TLS_ROOTCERT_FILE="${root}/peers/peer0.${domain}/tls/ca.crt"
  export CORE_PEER_MSPCONFIGPATH="${root}/users/Admin@${domain}/msp"
  export CORE_PEER_ADDRESS="localhost:$(peer_port "$org")"
  export CORE_PEER_TLS_SERVERHOSTOVERRIDE="peer0.${domain}"
}

peer_tls_ca() {
  local org="$1" domain
  domain="$(org_domain "$org")"
  echo "$(org_root "$org")/peers/peer0.${domain}/tls/ca.crt"
}

role_env() {
  local org="$1" role="$2" domain
  domain="$(org_domain "$org")"
  export FABRIC_CFG_PATH="$FABRIC_PEER_CONFIG"
  export CORE_PEER_TLS_ENABLED=true
  export CORE_PEER_LOCALMSPID="$(org_msp_id "$org")"
  export CORE_PEER_TLS_ROOTCERT_FILE="$(peer_tls_ca "$org")"
  export CORE_PEER_MSPCONFIGPATH="$(role_user_dir "$org" "$role")/msp"
  export CORE_PEER_ADDRESS="localhost:$(peer_port "$org")"
  export CORE_PEER_TLS_SERVERHOSTOVERRIDE="localhost"
}

orderer_tls_ca() {
  echo "$(org_root orderer)/orderers/${ORDERER_HOST}/tls/ca.crt"
}

orderer_admin_cert() {
  find "$(admin_msp_dir orderer)/signcerts" -maxdepth 1 -type f -name '*.pem' | head -n 1
}

orderer_admin_key() {
  find "$(admin_msp_dir orderer)/keystore" -maxdepth 1 -type f -name '*_sk' | head -n 1
}

osnadmin_list() {
  osnadmin channel list \
    -o localhost:7053 \
    --ca-file "$(orderer_tls_ca)" \
    --client-cert "$(orderer_admin_cert)" \
    --client-key "$(orderer_admin_key)"
}

port_open() {
  (echo >"/dev/tcp/$1/$2") >/dev/null 2>&1
}

wait_for_port() {
  local host="$1" port="$2" timeout="${3:-60}" waited=0
  while ! port_open "$host" "$port"; do
    waited=$((waited + 1))
    [ "$waited" -ge "$timeout" ] && fatal "等待端口超时: ${host}:${port}"
    sleep 1
  done
}

wait_for_file() {
  local path="$1" timeout="${2:-60}" waited=0
  while [ ! -f "$path" ]; do
    waited=$((waited + 1))
    [ "$waited" -ge "$timeout" ] && fatal "等待文件超时: $path"
    sleep 1
  done
}
