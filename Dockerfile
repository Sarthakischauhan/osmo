# One container: the Osmo server (Python) serving the built web app and /ws.
FROM oven/bun:1.3.2 AS web
WORKDIR /repo
COPY package.json bun.lock tsconfig.base.json ./
COPY packages ./packages
COPY clients/web ./clients/web
COPY clients/desktop/package.json ./clients/desktop/package.json
RUN bun install --frozen-lockfile && bun run --filter @osmo/web build

FROM python:3.12-slim
COPY --from=ghcr.io/astral-sh/uv:0.9 /uv /usr/local/bin/uv
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*
WORKDIR /repo
COPY server ./server
WORKDIR /repo/server
RUN uv venv /venv && uv pip install -p /venv -r requirements.txt
COPY --from=web /repo/clients/web/dist /srv/web
ENV OSMO_STATIC_DIR=/srv/web PORT=8080
EXPOSE 8080
# Provider keys are added at runtime through Providers and kept in the secret store; none is baked in.
CMD ["sh", "-c", "/venv/bin/python -m osmo_server --host 0.0.0.0 --port ${PORT}"]
