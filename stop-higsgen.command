#!/bin/bash

set -u

ROOT_DIR="$(cd "$(dirname "$0")" && pwd -P)"
PID_FILE="$ROOT_DIR/.higsgen.pid"

if [[ ! -d "$ROOT_DIR" ]]; then
  echo "エラー: HIGSGEN Studioが見つかりません: $ROOT_DIR"
  echo "リポジトリ内で停止コマンドを実行してください。"
  exit 1
fi

if [[ ! -f "$PID_FILE" ]]; then
  echo "停止対象のHIGSGEN Studioはありません。"
  exit 0
fi

PID="$(tr -d '[:space:]' < "$PID_FILE")"
if [[ ! "$PID" =~ ^[0-9]+$ ]]; then
  echo "PIDファイルが不正なため、安全のため停止しませんでした: $PID_FILE"
  exit 1
fi

if ! kill -0 "$PID" 2>/dev/null; then
  rm -f "$PID_FILE"
  echo "HIGSGEN Studio はすでに停止しています。"
  exit 0
fi

COMMAND="$(ps -p "$PID" -o command= 2>/dev/null || true)"
if [[ "$COMMAND" != *"node ui/server.mjs"* ]]; then
  echo "PID $PID は別のプロセスです。安全のため停止しませんでした。"
  exit 1
fi

echo "HIGSGEN Studio を停止しています..."
kill "$PID"

for _ in {1..25}; do
  if ! kill -0 "$PID" 2>/dev/null; then
    rm -f "$PID_FILE"
    echo "停止しました。"
    exit 0
  fi
  sleep 0.2
done

echo "5秒以内に停止しませんでした。プロセスを確認してください: PID $PID"
exit 1
