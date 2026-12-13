#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../web"
if [[ ! -x node_modules/.bin/vite ]]; then
  npm ci
fi
VITE_API_MODE=mock npm run dev -- --host 127.0.0.1
