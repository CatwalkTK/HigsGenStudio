#!/bin/bash
set -euo pipefail
PROJECT_DIR="$(cd -- "$(dirname -- "$0")" && pwd)"
cd "$PROJECT_DIR"
export PATH="/opt/homebrew/bin:$PATH"
command -v node >/dev/null || { echo 'Node.js 22以降をインストールしてください。'; exit 1; }
node -e 'if (+process.versions.node.split(".")[0] < 22) process.exit(1)' || { echo 'Node.js 22以降が必要です。'; exit 1; }
PORT_VALUE=$(node --env-file-if-exists=.env -e 'const p=Number(process.env.PORT||4650);if(!Number.isInteger(p)||p<1||p>65535)process.exit(1);process.stdout.write(String(p))')
URL="http://localhost:$PORT_VALUE"
PID_FILE="$PROJECT_DIR/.higsgen.pid"
if [ -f "$PID_FILE" ]; then
  PID=$(cat "$PID_FILE")
  if [[ "$PID" =~ ^[0-9]+$ ]] && kill -0 "$PID" 2>/dev/null && [[ "$(ps -p "$PID" -o command=)" == *"$PROJECT_DIR/ui/server.mjs"* ]]; then
    echo "HIGSGEN main は起動済みです: $URL"
    open "$URL"
    exit 0
  fi
  rm -f "$PID_FILE"
fi
if lsof -nP -iTCP:"$PORT_VALUE" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "ポート $PORT_VALUE は使用中です。main の .env の PORT を確認してください。"
  exit 1
fi
if [ ! -x node_modules/.bin/higgsfield ] || [ ! -d node_modules/@modelcontextprotocol/sdk ]; then
  npm ci --no-audit --no-fund
fi
PID=$(node --env-file-if-exists=.env --input-type=module - "$PROJECT_DIR" <<'JS'
import { spawn } from 'node:child_process';
import { openSync } from 'node:fs';
import path from 'node:path';
const root = process.argv[2];
const log = openSync(path.join(root, '.higsgen.log'), 'w');
const child = spawn(process.execPath, ['--env-file-if-exists=.env', path.join(root, 'ui/server.mjs')], {
  cwd: root, detached: true, stdio: ['ignore', log, log],
});
child.unref();
console.log(child.pid);
JS
)
printf '%s\n' "$PID" > "$PID_FILE"
for attempt in {1..60}; do
  if curl --silent --fail --max-time 3 "$URL/api/health" >/dev/null; then
    echo "HIGSGEN main を起動しました: $URL"
    open "$URL"
    exit 0
  fi
  if ! kill -0 "$PID" 2>/dev/null; then break; fi
  sleep 0.5
done
echo "起動を確認できません。$PROJECT_DIR/.higsgen.log を確認してください。"
exit 1
