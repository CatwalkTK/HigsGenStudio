#!/bin/bash
# Higgsfield静止画生成を禁止する。静止画はCodex CLI + gpt-image-2でローカル生成する。
cat >/dev/null
{
  echo "ブロック: このリポジトリではHiggsfieldのgenerate_imageは使用禁止です。"
  echo "キャラシートと絵コンテはCodex CLIのgpt-image-2でローカル生成してください。"
  echo "Higgsfieldにはmedia_uploadで参照登録し、課金生成は動画だけに限定します。"
} >&2
exit 2
