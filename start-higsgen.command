#!/bin/bash

set -u

ROOT_DIR="$(cd "$(dirname "$0")" && pwd -P)"
PID_FILE="$ROOT_DIR/.higsgen.pid"
LOG_FILE="$ROOT_DIR/.higsgen.log"
URL="http://localhost:4649"

if [[ ! -f "$ROOT_DIR/ui/server.mjs" ]]; then
  echo "エラー: HIGSGEN Studioが見つかりません: $ROOT_DIR"
  echo "リポジトリ内で起動コマンドを実行してください。"
  exit 1
fi

cd "$ROOT_DIR" || exit 1

if [[ -f "$PID_FILE" ]]; then
  PID="$(tr -d '[:space:]' < "$PID_FILE")"
  if [[ "$PID" =~ ^[0-9]+$ ]] && kill -0 "$PID" 2>/dev/null; then
    COMMAND="$(ps -p "$PID" -o command= 2>/dev/null || true)"
    if [[ "$COMMAND" == *"node ui/server.mjs"* ]]; then
      echo "HIGSGEN Studio はすでに起動しています: $URL"
      command -v open >/dev/null 2>&1 && open "$URL"
      exit 0
    fi
  fi
  rm -f "$PID_FILE"
fi

if curl -fsS --max-time 2 "$URL/api/platform/status" >/dev/null 2>&1; then
  echo "ポート4649では、すでに別のHIGSGEN Studioが起動しています。"
  echo "この起動コマンドの管理対象ではないため、停止コマンドからは停止できません。"
  command -v open >/dev/null 2>&1 && open "$URL"
  exit 0
fi

if ! command -v node >/dev/null 2>&1; then
  echo "エラー: Node.js が見つかりません。Node.js 18以上をインストールしてください。"
  exit 1
fi

NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0)"
if [[ ! "$NODE_MAJOR" =~ ^[0-9]+$ ]] || (( NODE_MAJOR < 18 )); then
  echo "エラー: Node.js 18以上が必要です（現在: $(node --version 2>/dev/null || echo unknown)）。"
  exit 1
fi

if [[ ! -x "$ROOT_DIR/node_modules/.bin/higgsfield" ]] || [[ ! -d "$ROOT_DIR/node_modules/@modelcontextprotocol/sdk" ]]; then
  echo "エラー: Higgsfield MCPの依存パッケージがありません。"
  echo "ターミナルで次を1回実行してください: cd \"$ROOT_DIR\" && npm install"
  exit 1
fi

if ! "$ROOT_DIR/node_modules/.bin/higgsfield" auth token --json >/dev/null 2>&1; then
  echo "注意: Higgsfieldは未認証です。起動後、生成実行コンソールの「Higgsfieldにログイン」を押してください。"
fi

echo "HIGSGEN Studio を起動しています..."
PORT=4649 nohup node ui/server.mjs >>"$LOG_FILE" 2>&1 </dev/null &
PID=$!
echo "$PID" > "$PID_FILE"

for _ in {1..30}; do
  if curl -fsS --max-time 1 "$URL/api/platform/status" >/dev/null 2>&1; then
    echo "起動しました: $URL"
    echo "ログ: $LOG_FILE"
    command -v open >/dev/null 2>&1 && open "$URL"
    exit 0
  fi
  sleep 0.2
done

echo "起動を確認できませんでした。ログを確認してください: $LOG_FILE"
kill "$PID" 2>/dev/null || true
rm -f "$PID_FILE"
exit 1
