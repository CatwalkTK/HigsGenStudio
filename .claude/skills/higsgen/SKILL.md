---
name: higsgen
description: キャラクターを使ったストーリー動画（アニメ・実写・3Dスタイライズド）をゼロから制作するパイプライン。「動画を作って」「アニメを作って」「ショートフィルム」「キャラクター動画」「ストーリー動画」「PV/MV風」などの制作依頼、および projects/ 配下の既存プロジェクトの続行・再生成・修正の依頼で必ず使用する。Claude=監督/脚本/プロンプト、Codex=キャラ設計/絵コンテ、Higgsfield MCP=画像/動画/音声生成。
---

# HIGSGEN パイプライン

ユーザーの依頼から、キャラクター一貫性のあるストーリー動画を 6 フェーズで制作する。
アニメも実写も同じフローで作る（スタイルは Phase 0 で決め、キャラシートのプリセットと
モデル選定だけが変わる）。

**生成方式は2種類**。`cinema.json` の `mode` を正とする。

- `single-generation`: 従来方式。Phase 5で1回生成し、エンジン固定尺の完成動画を作る。
- `cinema-production`: 最大60秒・最大4Kの制作方式。`cinema-plan.json` に従い、ショットごとに
  Model Adapter / Camera Grammar / Cast / Locationを指定して生成し、Phase 6で統合する。

カットごとの尺配分は AI（Codex/Claude）に一任するが、制作モードの目標尺とMontage Pacingを守る。

| エンジン | model | 尺（固定） | 音声 |
|---------|-------|-----------|------|
| Seedance 2 | `seedance_2_0` | 15 秒 | ネイティブ生成 |
| Seedance 2.5 | `seedance_2_5` | 30 秒 | ネイティブ生成 |
| MiniMax H3 | `minimax_h3` | 15 秒（2K） | **非対応 → 別撮り + Phase 6 合成** |
| おまかせ | （自動解決） | 15 秒 | **セリフあり → Seedance 2.0 / なし → MiniMax H3** |

**おまかせモードのルール**: brief.md の「セリフ」有無で決まる。Phase 1 のストーリー執筆で
セリフの有無が brief と変わった場合、Claude が同ルールで再解決し brief.md と meta.json
（engine / model / duration / estCost 相当欄）を更新してから先へ進む。

## 最初にやること

1. `projects/` を確認。依頼が既存プロジェクトの続き・修正なら、そのフォルダの
   成果物（brief〜ledger）を読み、**完了している最後のフェーズの次から再開**する。
   **UI（ui/server.mjs）で作られた新規プロジェクトは監督モードで Phase 0 の企画確認から開始。**
   各フェーズはユーザー承認後に次の1フェーズだけを自動実行し、絵コンテ承認後まで動画生成しない。
2. 新規なら `scripts/new-project.sh <slug>` で雛形を作る（slug は英小文字ケバブケース）。
3. 必要な Higgsfield MCP ツールのスキーマを ToolSearch で**一括ロード**する
   （references/higgsfield-handoff.md の冒頭にロードリストあり）。

### P3 AI編集workerとして呼ばれた場合

プロンプトに「P3 AI編集worker」と依頼IDがある場合は、通常の全フェーズ進行ではなく、その依頼だけを処理する。
指定されたStudio APIで最新状態を読み、生成系編集は全承認・`get_cost: true`・`use_unlim: false`を確認する。
上限超過時は`needs-approval`を返して生成せず終了する。成功・失敗とも台帳へ記録し、成果物をprojects配下へ
保存してから、job_id・ledgerRecorded・ローカルパスをAPIへ返す。`timeline.json`はworkerが直接変更しない。

## フェーズ一覧

| Phase | 担当 | 成果物 | ゲート（次へ進む条件） |
|-------|------|--------|----------------------|
| 0 企画 | Claude | `brief.md` | 設定が確定し、UI新規制作ではユーザー承認済み |
| 1 ストーリー | Claude | `story.md` | ユーザー確認（対話中の場合）または自己レビュー |
| 2 キャラクター | Codex → Higgsfield | `characters.md` + `assets/characters/` + `approvals.json` | **全キャラのシートがユーザー承認済み**（rejected はフィードバック反映で再生成） |
| 3 絵コンテ | Codex | 全形式で `storyboard.md`、画像形式では `assets/frames/storyboard-sheet.*` + `approvals.json` | 選択形式の成果物が揃い、カット合計＝制作目標尺 + **ユーザー承認済み** |
| 4 ショットプロンプト | Claude | `shotlist.md` + 制作モードでは `cinema-plan.json` | 全ショットのプロンプト・参照・生成モデル・Camera Directive が揃う |
| 5 生成 | Claude → Higgsfield | `assets/clips/main.mp4` または `assets/clips/shots/` + `ledger.md` | **`scripts/gate-phase5.sh` が OK**（未承認はフックが generate_video をブロック）+ 全テイクが QC 通過 |
| 6 編集 | Claude + ffmpeg | `out/<slug>_final.mp4` | 尺・ショット進行・音声が絵コンテと一致 |

各フェーズの詳細手順: **references/phases.md**（フェーズ開始時に該当セクションを読む）
Codex への委譲方法: **references/codex-delegation.md**（Phase 2, 3 で読む）
Higgsfield MCP の呼び方: **references/higgsfield-handoff.md**（Phase 2, 5 で読む）

## 絶対ルール

- **クレジットガード**: 生成系ツールは実行前に `get_cost: true` で見積る。プロジェクト累計が
  brief.md のクレジット上限（既定 100）を超える見込みなら、必ずユーザーに金額を提示して
  承認を得る。`use_unlim` は自分の判断で付けない。
- **台帳**: すべての生成（失敗含む）を `ledger.md` と `ledger.json`（UI の生成履歴用・
  プロンプト全文入り）に追記する。job_id が後続フェーズの medias 参照になるため、
  記録漏れ＝再生成コストになる。Codex への設計委譲も `kind: "design"` で記録する。
- **承認ゲート（UI新規制作: 企画 + ストーリー + キャラクター + 絵コンテ）**: 各成果物の作成後は
  `approvals.json` を pending にしてユーザー承認を待つ。**全承認が揃うまで Phase 5
  （動画生成）を実行しない** — 新規制作では4段階、旧プロジェクトではキャラクター+絵コンテを
  `scripts/gate-phase5.sh <slug>` で確認してから
  生成する（未承認時は PreToolUse フックが generate_video をブロックする）。
  rejected のフィードバックはプロンプトに反映して再生成する（references/phases.md 2c・3）。
  ヘッドレス実行では承認待ちの時点で終了し、UI での承認を依頼する。
- **キャラクター一貫性**（OiiOii のアセットライブラリに相当）:
  - `characters.md` の英語カノニカル記述ブロックを、画像プロンプトで一字一句再利用する
  - キャラシート画像の job_id / media_id を、そのキャラが写る全カットの medias に渡す
- **スタイル一貫性**: brief.md の「スタイルキーワード」を全画像プロンプトの末尾に付ける。
- **Codex フォールバック**: Codex CLI が失敗・不在なら Claude が同じテンプレートで直接
  作成し、報告にその旨を明記する。
- **検証**: 生成 URL は実際に開いて（またはダウンロードして）確認してから次へ進む。

## 進行報告

フェーズ完了ごとに、成果物パス・消費クレジット累計・次フェーズをユーザーに 2〜3 行で報告する。
