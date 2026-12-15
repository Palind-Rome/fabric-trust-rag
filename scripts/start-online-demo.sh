#!/usr/bin/env bash
# Local course network, after the initial deployment in docs/online-demo.md.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .local
if [[ ! -x .local/defense-gateway ]] || find services/fabric-gateway -name '*.go' -newer .local/defense-gateway -print -quit | grep -q .; then
  (cd services/fabric-gateway && go build -o ../../.local/defense-gateway ./cmd/server)
fi
if [[ ! -x .local/env/bin/python ]]; then
  python3 -m venv .local/env
fi
if ! .local/env/bin/python -c 'import fastapi,uvicorn,qdrant_client,cryptography,httpx,pydantic_settings' 2>/dev/null; then
  .local/env/bin/python -m pip install -r services/rag-backend/requirements.txt
fi
containers=(ca_org1 ca_org2 ca_org3 ca_orderer orderer.trustrag.com peer0.org{1,2,3}.trustrag.com trustrag-qa-demo)
docker inspect --type container "${containers[@]}" >/dev/null || {
  echo "请先按 docs/online-demo.md 部署测试网络与 Qdrant。" >&2
  exit 1
}
for name in "${containers[@]}"; do
  if [[ $(docker inspect -f '{{.State.Running}}' "$name") != true ]]; then
    docker start "$name"
  fi
done
bash scripts/live-gateway.sh .local/defense-gateway >.local/gateway.log 2>&1 &
gateway=$!
trap 'kill "$gateway" 2>/dev/null || true' EXIT
for i in {1..30}; do
  kill -0 "$gateway" 2>/dev/null || { echo "网关启动失败，请查 .local/gateway.log"; exit 1; }
  if curl -fsS http://127.0.0.1:18792/api/fabric/health >/dev/null 2>&1 &&
     curl -fsS http://127.0.0.1:16333/collections >/dev/null 2>&1; then
    echo "打开 http://127.0.0.1:18793/ 。只有点击开始在线实验才会调用 OpenAI API。"
    .local/env/bin/python -m uvicorn defense.live:server --app-dir services/rag-backend --host 127.0.0.1 --port 18793
    exit 0
  fi
  sleep 1
done
echo '无法连接网关或 Qdrant，请检查 .local/gateway.log 和容器状态。' >&2
exit 1
