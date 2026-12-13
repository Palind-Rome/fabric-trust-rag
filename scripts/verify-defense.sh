#!/usr/bin/env bash
# Read the project's local smoke record. --approve casts outstanding test votes.
set -euo pipefail
cd "$(dirname "$0")/../blockchain/network"
source scripts/env.sh
doc=trustrag-smoke-doc
read_record() {
  peer_env org1
  peer chaincode query -C "$CHANNEL_NAME" -n "$CC_NAME" -c '{"function":"GetDocument","Args":["trustrag-smoke-doc","1"]}' |
    python3 -c 'import json,sys; d=json.load(sys.stdin); assert d["domain"]=="smoke";print(d["status"],len(d["approvals"]),d["tx_id"])'
}
record="$(read_record)"
echo "$doc v1 $record"
if [[ "${1:-}" == --approve ]]; then
  for org in org2 org3; do
    [[ "$record" == APPROVED* ]] && break
    if [[ "$record" == "PENDING 1 "* && "$org" == org2 ]]; then continue; fi
    role_env "$org" reviewer
    args=()
    for p in org1 org2 org3; do
      args+=(--peerAddresses "localhost:$(peer_port "$p")" --tlsRootCertFiles "$(peer_tls_ca "$p")")
    done
    peer chaincode invoke -o localhost:7050 --ordererTLSHostnameOverride "$ORDERER_HOST" \
      -C "$CHANNEL_NAME" -n "$CC_NAME" "${args[@]}" --tls --cafile "$(orderer_tls_ca)" --waitForEvent \
      -c '{"function":"ApproveDocument","Args":["trustrag-smoke-doc","1","Course demo"]}' >/dev/null
    record="$(read_record)"
    echo "$org $record"
  done
fi
peer_env org1
for value in 'trustrag smoke chunk' 'modified smoke chunk'; do
  payload="$(python3 - "$value" <<'PY'
import json,sys,hashlib
item=dict(chunk_id="trustrag-smoke-doc#v1#0",doc_id="trustrag-smoke-doc",version=1,chunk_index=0,observed_hash=hashlib.sha256(sys.argv[1].encode()).hexdigest())
print(json.dumps(dict(function="VerifyChunksBatch",Args=[json.dumps(dict(mode="trusted",items=[item]))])))
PY
)"
  peer chaincode query -C "$CHANNEL_NAME" -n "$CC_NAME" -c "$payload" |
    python3 -c 'import sys,json; v=json.load(sys.stdin)["results"][0];print(sys.argv[1],v["valid"],v["reason"]);assert v["reason"]==("NOT_APPROVED" if sys.argv[2].startswith("PENDING") else ("OK" if sys.argv[1].startswith("trustrag") else "HASH_MISMATCH"))' "$value" "$record"
done
