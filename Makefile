.PHONY: setup my-issues board brief check-docs check-go check-python check-web up down up-live down-live smoke

setup:
	git config core.hooksPath .githooks
	chmod +x .githooks/commit-msg scripts/workflow.mjs scripts/smoke-test.sh
	@echo "✓ 已启用本地 commit-msg 钩子与协作脚本。"

my-issues:
	node scripts/workflow.mjs my-issues

board:
	node scripts/workflow.mjs board

brief:
	@if [ -z "$(ISSUE)" ]; then echo "用法: make brief ISSUE=<编号>"; exit 1; fi
	node scripts/workflow.mjs brief "$(ISSUE)"

check-docs:
	python3 -c "import json; json.load(open('.github/labels.json'))"
	bash -n .githooks/commit-msg
	bash -n scripts/smoke-test.sh
	node --check scripts/workflow.mjs
	@echo "✓ Docs & workflow scripts check passed."

check-go:
	@if [ -f blockchain/chaincode/go.mod ]; then (cd blockchain/chaincode && go vet ./... && go test -race -count=1 ./...); fi
	@if [ -f services/fabric-gateway/go.mod ]; then (cd services/fabric-gateway && go vet ./... && go test -race -count=1 ./...); fi

check-python:
	@if [ -d services/rag-backend ]; then (cd services/rag-backend && ruff check . && pytest -q); fi
	@if [ -d experiments ]; then (cd experiments && ruff check . && pytest -q); fi

check-web:
	@if [ -f web/package.json ]; then (cd web && npm run check && npm run build); fi

up:
	docker compose -f compose.yaml up -d --build

down:
	docker compose -f compose.yaml down

up-live:
	docker compose -f compose.yaml -f compose.live.yaml up -d --build

down-live:
	docker compose -f compose.yaml -f compose.live.yaml down

smoke:
	./scripts/smoke-test.sh
