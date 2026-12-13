#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
msp="blockchain/network/organizations/peerOrganizations/org2.trustrag.com/users/reviewer@org2.trustrag.com/msp"
export FABRIC_ORG2_CERT="$PWD/$msp/signcerts/cert.pem"
key=$(find "$msp/keystore" -name '*_sk' -print -quit)
test -n "$key"
export FABRIC_ORG2_KEY="$PWD/$key"
export FABRIC_MODE=live FABRIC_GATEWAY_PORT=18792 VERIFY_CACHE_ENABLED=false
export FABRIC_GATEWAY_HOST=127.0.0.1
exec "${1:?pass path to gateway executable}"
