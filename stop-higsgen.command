#!/bin/bash
set -euo pipefail
PROJECT_DIR="$(cd -- "$(dirname -- "$0")" && pwd)"
PID_FILE="$PROJECT_DIR/.higsgen.pid"
if [ ! -f "$PID_FILE" ]; then echo 'この main の起動記録はありません。'; exit 0; fi
PID=$(cat "$PID_FILE")
if [[ "$PID" =~ ^[0-9]+$ ]] && kill -0 "$PID" 2>/dev/null; then
  if [[ "$(ps -p "$PID" -o command=)" != *"$PROJECT_DIR/ui/server.mjs"* ]]; then
    echo '別のプロセスのため停止しません。起動記録を確認してください。'
    exit 1
  fi
  kill "$PID"
fi
rm -f "$PID_FILE"
echo 'HIGSGEN main を停止しました。'
