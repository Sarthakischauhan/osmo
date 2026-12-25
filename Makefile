.PHONY: install hooks dev dev-web dev-server build architecture lint typecheck test server-test server-check start dev-desktop desktop dist-desktop

install:
	bun install
	cd apps/server && uv venv -p 3.12 .venv && uv pip install -p .venv -r requirements.txt

hooks:
	git config core.hooksPath .githooks

dev: dev-web

dev-web:
	bun run --filter @osmo/web dev

dev-server:
	cd apps/server && .venv/bin/python -m osmo_server

start:
	cd apps/server && .venv/bin/python -m osmo_server --host 0.0.0.0

build:
	bun run --filter @osmo/web build

architecture:
	bun scripts/check-architecture.ts

lint:
	bun run lint

typecheck:
	bun run --filter '*' typecheck

test:
	bun run --filter '*' test

server-test:
	cd apps/server && .venv/bin/python -m pytest -q

server-check:
	cd apps/server && .venv/bin/ruff check src tests && .venv/bin/mypy

dev-desktop:
	bun run dev:desktop

desktop:
	bun run desktop

dist-desktop:
	bun run dist:desktop
