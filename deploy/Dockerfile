# Three images from one file: `app`, `renderer` and `caddy`. Build them with `npm run stack`,
# or from the repository's root with `docker build -f deploy/Dockerfile --target app .`

ARG NODE=node:24.24.0-trixie-slim@sha256:dba4ec110a0d6a2f5c030319586a231e634325e344b80577e25f9cbf303aa6f7
ARG CADDY=caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0

# ── What both the build and the app start from ─────────────────────────────
FROM ${NODE} AS workspace
ENV CI=1
# The same version as in scripts/lib.mjs.
RUN npm install --global --no-fund --no-audit pnpm@12.18.0
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY web/package.json web/

FROM workspace AS build
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm -r build

# Only what the server can't have in its bundle really matters here: sharp, and the Agent SDK
# with the Claude Code program for this platform.
FROM workspace AS packages
RUN pnpm install --frozen-lockfile --prod --filter @pageflow/server

# ── The server ─────────────────────────────────────────────────────────────
FROM ${NODE} AS app
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# Pageflow starts only this version: see server/src/ai/codex/config.ts.
ARG CODEX=off
RUN if [ "$CODEX" = on ]; then \
      npm install --global --no-fund --no-audit @openai/codex@0.175.0 \
      && HOME=/tmp/codex codex --version \
      && rm -rf /tmp/* /root/.npm; \
    fi

# The numbers stay the same forever, because the files in the volumes belong to them.
RUN groupadd --gid 10001 pageflow \
 && useradd --uid 10001 --gid 10001 --home-dir /home/pageflow --no-create-home --shell /usr/sbin/nologin pageflow \
 && install -d -m 0700 -o 10001 -g 10001 /data /home/pageflow \
 && printf '#!/bin/sh\nexec node --disable-warning=ExperimentalWarning /app/server/dist/cli.js "$@"\n' > /usr/local/bin/pageflow \
 && chmod 0755 /usr/local/bin/pageflow

# Owned by root, so the server can't change its own code.
WORKDIR /app
COPY --from=packages /src/node_modules node_modules
COPY --from=packages /src/server/node_modules server/node_modules
COPY --from=build /src/shared/templates shared/templates
COPY --from=build /src/server/package.json server/
COPY --from=build /src/web/dist web/dist
COPY --from=build /src/server/dist/main.js /src/server/dist/cli.js /src/server/dist/chunk-*.js server/dist/

ARG VERSION=dev
ENV NODE_ENV=production \
    HOME=/home/pageflow \
    PAGEFLOW_VERSION=${VERSION} \
    PAGEFLOW_DATA_DIR=/data \
    PAGEFLOW_HOME_DIR=/home/pageflow \
    PAGEFLOW_WEB_DIR=/app/web/dist \
    PAGEFLOW_HOST=0.0.0.0 \
    PAGEFLOW_PORT=8080
USER 10001:10001
EXPOSE 8080
CMD ["node", "--disable-warning=ExperimentalWarning", "/app/server/dist/main.js"]

# ── Chromium, and nothing that is worth stealing ───────────────────────────
FROM ${NODE} AS renderer
RUN apt-get update \
 && apt-get install -y --no-install-recommends chromium fonts-liberation fonts-noto-core fonts-noto-color-emoji \
 && rm -rf /var/lib/apt/lists/* \
 && fc-cache -f
WORKDIR /app
COPY --from=build /src/server/dist/renderer.js ./
RUN echo '{ "type": "module" }' > package.json
ENV NODE_ENV=production \
    RENDERER_HOST=0.0.0.0 \
    RENDERER_PORT=4320 \
    RENDERER_CHROMIUM_PATH=/usr/bin/chromium
USER 10002:10002
EXPOSE 4320
CMD ["node", "/app/renderer.js"]

# ── The front door ─────────────────────────────────────────────────────────
FROM ${CADDY} AS caddy
# The copy has no file capability. With one, the program can't start in a container that has dropped them all.
RUN cp /usr/bin/caddy /usr/bin/caddy-plain \
 && mv /usr/bin/caddy-plain /usr/bin/caddy \
 && mkdir -p /data/caddy \
 && chown -R 10003:10003 /data
COPY deploy/Caddyfile /etc/caddy/Caddyfile
USER 10003:10003
