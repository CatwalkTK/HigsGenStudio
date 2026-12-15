FROM node:22-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg python3-numpy python3-venv ca-certificates git \
    && npm install -g @anthropic-ai/claude-code@2.1.251 @openai/codex@0.144.4 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY . .

RUN mkdir -p /app/projects /app/state /data/claude /data/codex /data/higgsfield \
    && chown -R node:node /app /home/node /data

COPY --chmod=755 docker-entrypoint.sh /usr/local/bin/higsgen-entrypoint

USER node
ENV PORT=4650 \
    HIGSGEN_HOST=0.0.0.0 \
    HIGSGEN_AUTH_MODE=local \
    CLAUDE_CLI_PATH=claude \
    CLAUDE_CONFIG_DIR=/data/claude \
    CODEX_CLI_PATH=codex \
    CODEX_HOME=/data/codex \
    HIGGSFIELD_CONFIG_PATH=/data/higgsfield/config.json \
    HIGGSFIELD_CREDENTIALS_PATH=/data/higgsfield/credentials.json
EXPOSE 4650

ENTRYPOINT ["higsgen-entrypoint"]
CMD ["node", "ui/server.mjs"]
