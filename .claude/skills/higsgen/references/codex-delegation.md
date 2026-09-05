# Codex 委譲手順（Phase 2a キャラ設計 / Phase 3 絵コンテ）

この手順はPhase 3の`resolvedMode: storyboard`だけに使う。`higgsfield-blender`はCodex Image2へ
委譲せず、`references/phases.md`のHiggsfield Bridge経路に従う。

Codex CLI（`codex`）を非対話モードで実行し、設計文書と `gpt-image-2` のローカル静止画を書かせる。
Claude は指揮官として「プロンプト準備 → 実行 → レビュー → 差し戻し/承認」を行う。

## 前提確認

```bash
codex --version
```

失敗する（未インストール・認証切れ等）場合は**委譲せず Claude が直接作成**し、
報告に「Codex 不在のため Claude が代行」と明記する。

画像生成時はCodexのimagegenスキルCLI（既定モデル `gpt-image-2`）を使用する。実行環境に
必要な認証がない場合は停止してユーザーへ報告し、Higgsfieldの `generate_image` へは
フォールバックしない。

## 実行手順

1. テンプレート（`templates/codex-character-prompt.md` または
   `templates/codex-storyboard-prompt.md`）の `{{ }}` プレースホルダを埋め、
   `projects/<slug>/_codex/` に保存する（例: `_codex/character-prompt.md`）。
2. プロジェクトフォルダを作業ディレクトリにして実行:

```bash
codex exec \
  --skip-git-repo-check \
  --sandbox workspace-write \
  -C "projects/<slug>" \
  - < projects/<slug>/_codex/character-prompt.md
```

- `--skip-git-repo-check`: このリポジトリは git 管理外でも動かすため必須
- `--sandbox workspace-write`: プロジェクトフォルダ内のみ書き込み許可
- プロンプトは標準入力で渡す。`$(cat ...)` はヘッドレスworkerのBash静的解析で拒否されるため使用しない
- タイムアウトは 10 分（Bash timeout 600000）を目安に設定する

3. 実行後、期待する出力ファイル（`characters.md` / `storyboard.md`、キャラ画像は
   `assets/characters/*.png`、絵コンテ形式が `image` / `both` なら
   `assets/frames/storyboard-sheet.png`）が
   **実際に書かれたか確認**する。Codex は会話出力だけしてファイルを書かないことが
   あるため、ファイルがなければ stdout から内容を回収して Claude が保存する。
4. **担当の記録（必須）**: 完了後、`ledger.json` に `kind: "design"` のレコードを追記し、
   `tool` に実際の担当（`codex` / フォールバック時は `claude-fallback`）と、使用した
   Codex プロンプト（充填済みの全文または要約）を記録する。成果物ファイルの冒頭にも
   `<!-- designed by: codex | claude-fallback (理由) -->` の 1 行を入れる。
   UI の「生成履歴」タブはこの記録から「誰が設計したか」を表示する。

## レビュー（差し戻し基準）

Codex の出力は鵜呑みにしない。以下を Claude が確認し、不合格ならプロンプトに
不足点を追記して 1 回だけ再実行。それでも不合格なら Claude が修正・補筆する:

- **characters.md**: 全キャラに英語カノニカル記述ブロックがあるか。ブロックが
  「1 段落・具体的（色/形/素材/年齢感）・小道具まで固定」になっているか。
  ストーリー上の役割・関係性と矛盾していないか。
- **キャラクターシート画像**: 16:9横長の均等3パネルで、左から「顔・頭部なしの首下〜靴底の正面衣装全身」「後頭部〜靴底の背面全身」「肩上の顔3/4クローズアップ」の順になっているか。同一人物・同一衣装・同一照明、シームレス中間グレー背景、文字・罫線・追加ポーズなしか。この順序、頭部の扱い、縮尺のどれかが違う場合は不合格とする。
- **storyboard.md**: phases.md の Phase 3 レビュー基準（尺・必須項目・つながり・
  1 カット 3〜10 秒）を満たすか。
- **絵コンテ画像**（`image` / `both`）: PNG 1枚の中に全Cutが番号順で存在し、各パネルに
  背景・人物・構図・動きが実際に描かれているか。文字だけのカード、欠落したCut、
  キャラシートと矛盾する外見、SVG・ベクター人物は不合格とする。

## 失敗パターンと対処

| 症状 | 対処 |
|------|------|
| sandbox エラーで書き込めない | `-C` のパスがセッションのワークスペース内か確認。外なら Claude が代行 |
| git リポジトリ要求エラー | `--skip-git-repo-check` を付け忘れていないか確認 |
| command substitution が拒否される | `$(cat ...)` をやめ、`- < prompt.md` で標準入力から渡す |
| 出力が途中で切れる | プロンプトに「ファイルに書き込むこと」「完了時に DONE と出力」を明記して再実行 |
| gpt-image-2 の認証・安全判定エラー | ローカル生成を1回だけ修正再試行。失敗時は停止して報告し、Higgsfield画像生成は呼ばない |
| 2 回失敗 | Claude が直接作成に切り替え、その旨を報告 |
