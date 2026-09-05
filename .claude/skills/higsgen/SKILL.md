---
name: higsgen
description: キャラクターを使ったストーリー動画（アニメ・実写・3Dスタイライズド）をゼロから制作するパイプライン。「動画を作って」「アニメを作って」「ショートフィルム」「キャラクター動画」「ストーリー動画」「PV/MV風」などの制作依頼、および projects/ 配下の既存プロジェクトの続行・再生成・修正の依頼で必ず使用する。Claude=監督/脚本/プロンプト、Codex CLI + gpt-image-2=キャラ静止画/絵コンテ、Higgsfield Bridge + Blender=3Dプレビズ、Higgsfield MCP=動画生成。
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

**ビジュアル設計方式は3種類**。`meta.json.visualPlanningMode` と
`_ui/visual-planning.json` の解決結果を正とする。

- `auto`: 3D空間、実寸セット、人物ブロッキング、カメラ軌道が重要なら
  **Higgsfield for Blender**、それ以外は従来のStoryboardを選ぶ。
- `storyboard`: `storyboard.md` と、指定時はCodex Image2の絵コンテ画像を使う。
- `higgsfield-blender`: 別系統の **Higgsfield Bridge** (`https://bridge.higgsfield.ai/mcp`) で
  Blenderを操作し、`.blend`、viewport/playblast、`blender-plan.json`を承認対象にする。

歌唱MV、Marketingの開始フレーム、2D作画・文字中心など画面そのものの承認が必要な案件は
AutoでStoryboardへフォールバックする。既存案件にモードがない場合も互換性のためStoryboardを維持する。

| エンジン | model | 尺（固定） | 音声 |
|---------|-------|-----------|------|
| Seedance 2 | `seedance_2_0` | 15 秒 | ネイティブ生成 |
| Seedance 2.5 | `seedance_2_5` | 30 秒 | ネイティブ生成 |
| MiniMax H3 | `minimax_h3` | 15 秒（2K） | **非対応 → 別撮り + Phase 6 合成** |
| おまかせ | （自動解決） | 15 秒 | **セリフあり → Seedance 2.0 / なし → MiniMax H3** |

**おまかせモードのルール**: brief.md の「セリフ」有無で決まる。Phase 1 のストーリー執筆で
セリフの有無が brief と変わった場合、Claude が同ルールで再解決し brief.md と meta.json
（engine / model / duration / estCost 相当欄）を更新してから先へ進む。

## 歌唱MV・長尺リップシンク特則（最優先）

音源に合わせて歌わせる依頼では、Seedance の `audio_references` を最終リップシンク機能として
扱ってはならない。これはリズム・演技の参照に限定し、口形の同期は専用の動画リップシンク工程で行う。

Studio UIの新規作成では、最初に作品タイプ「ストーリー動画 / 歌唱MV」を選ぶ。歌唱MVでは
マスター音源・歌手写真を必須、ボーカルステムを任意入力として、衣装・舞台・映像イメージ・
フルMV/最大30秒テストを同じ監督フォームで確定する。「歌唱MV」は作品タイプ、Cinemaは制作方式、
Seedance等は生成エンジンであり、同じ選択肢として混在させない。既存案件は監督画面から歌唱MVへ設定できる。

監督画面のキャラクター登録では、人物ごとに任意のベース画像をアップロードできる。原本は
`assets/character-references/`へ保存し、`meta.json`の`characters[].referenceImagePath`で名前と固定する。
Phase 2はこの画像をCodex Image2の最優先edit参照として標準3パネルのキャラクターシートを作る。

1. ユーザー提供の完成音源を `assets/audio/` に原本のまま保存し、最終マスターとする。
2. ローカル処理でボーカルステムを分離し、歌声だけの `assets/audio/vocals.*` を作る。
   分離できない場合はリップシンク生成へ進まず、ユーザーに音源の用意を依頼する。
3. `npm run mv:plan -- <slug> <master> [vocals]` で `mv-plan.json` を作る。リップシンク区間は
   **30秒以下・0秒から連続・隙間なし**とする（3分なら30秒×6区間）。
4. Seedance は無音の歌唱演技素材を作るために使う。音声参照を渡しても用途はリズムだけであり、
   その出力を「リップシンク済み」と判定しない。
5. 各区間を、生成直前に探索した専用リップシンクモデルで処理する。入力音声は完成音源ではなく
   同じ時刻範囲のボーカルステムを使い、全件を見積り・承認・台帳記録の対象にする。
6. 区間動画に含まれる音声はすべて捨てる。映像だけを連結し、完成音源を0秒から**最後に1回だけ**
   合成する。音声クロスフェード、区間音声のAAC連結、区間ごとの再エンコード音声は使用しない。
7. 境界は歌唱の口元をディゾルブせず、カットアウェイまたは口形の合うマッチカットで隠す。
   QCは音飛びだけでなく、破裂音・両唇音の閉口と母音の開口を複数地点で確認する。

## 最初にやること

1. `projects/` を確認。依頼が既存プロジェクトの続き・修正なら、そのフォルダの
   成果物（brief〜ledger）を読み、**完了している最後のフェーズの次から再開**する。
   **UI（ui/server.mjs）で作られた新規プロジェクトは監督モードで Phase 0 の企画確認から開始。**
   各フェーズはユーザー承認後に次の1フェーズだけを自動実行し、ビジュアル設計承認後まで動画生成しない。
2. 新規なら `scripts/new-project.sh <slug>` で雛形を作る（slug は英小文字ケバブケース）。
3. 必要な Higgsfield MCP ツールのスキーマを ToolSearch で**一括ロード**する
   （references/higgsfield-handoff.md の冒頭にロードリストあり）。

### P3 AI編集workerとして呼ばれた場合

プロンプトに「P3 AI編集worker」と依頼IDがある場合は、通常の全フェーズ進行ではなく、その依頼だけを処理する。
指定されたStudio APIで最新状態を読み、生成系編集は全承認・`estimate_video_cost`による実測・`use_unlim: false`を確認する。
上限超過時は`needs-approval`を返して生成せず終了する。成功・失敗とも台帳へ記録し、成果物をprojects配下へ
保存してから、job_id・ledgerRecorded・ローカルパスをAPIへ返す。`timeline.json`はworkerが直接変更しない。

## フェーズ一覧

| Phase | 担当 | 成果物 | ゲート（次へ進む条件） |
|-------|------|--------|----------------------|
| 0 企画 | Claude | `brief.md` | 設定が確定し、UI新規制作ではユーザー承認済み |
| 1 ストーリー | Claude | `story.md` | ユーザー確認（対話中の場合）または自己レビュー |
| 2 キャラクター | Codex CLI + gpt-image-2 | `characters.md` + `assets/characters/` + `approvals.json` | **全キャラのシートがユーザー承認済み**（rejected はフィードバック反映でローカル再生成） |
| 3 ビジュアル設計 | Codex / Higgsfield Bridge + Blender | Storyboard、または `.blend` + `blender-plan.json` + viewport/playblast。互換用`storyboard.md`も保持 | 選択経路の成果物が揃い、カット合計＝制作目標尺 + **ユーザー承認済み** |
| 4 ショットプロンプト | Claude | `shotlist.md` + 制作モードでは `cinema-plan.json` | 全ショットのプロンプト・参照・生成モデル・Camera Directive が揃う |
| 5 動画生成 | Claude → Higgsfield | `assets/clips/main.mp4` または `assets/clips/shots/` + `ledger.md` | **`scripts/gate-phase5.sh` が OK**（未承認はフックが generate_video をブロック）+ 全テイクが QC 通過 |
| 6 編集 | Claude + ffmpeg | `out/<slug>_final.mp4` | 尺・ショット進行・音声が承認済みビジュアル設計と一致 |

各フェーズの詳細手順: **references/phases.md**（フェーズ開始時に該当セクションを読む）
Codex への委譲方法: **references/codex-delegation.md**（Phase 2, 3 で読む）
Higgsfield MCP の呼び方: **references/higgsfield-handoff.md**（ローカル静止画の登録、Phase 5 の動画生成で読む）

## 絶対ルール

- **クレジットガード**: 生成前に本番と同じparamsを `estimate_video_cost` で見積る。プロジェクト累計が
  brief.md のクレジット上限（既定 100）を超える見込みなら、必ずユーザーに金額を提示して
  承認を得る。`use_unlim` は自分の判断で付けない。
- **Higgsfield は動画生成のみ（課金生成）**: キャラシート、絵コンテ、開始フレーム等の静止画は
  Codex CLI の `gpt-image-2` でプロジェクト内へ生成する。Higgsfield の `generate_image` は
  見積りを含めて呼ばない。ローカル画像は `media_upload` で登録し、返った `media_id` を
  `image_references` / `start_image` として動画生成へ渡す。Higgsfield Bridgeで行うBlenderの
  ローカルブロックアウトは課金生成ではないが、3D/Image/Video生成ツールはPhase 3では呼ばない。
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
  - `characters[].referenceImagePath` がある場合は該当人物の最優先アイデンティティ参照にし、別人を新規発明しない
  - キャラクターシートは16:9横長の均等3パネルに固定し、左=顔・頭部を出さない正面衣装全身、中央=背面全身、右=肩上の顔3/4クローズアップとする（詳細は `templates/codex-character-prompt.md`）
  - ローカル生成したキャラシート画像の `media_id` を、そのキャラが写る全カットの medias に渡す
- **Marketingの商品一貫性**: `assets/frames/cut-01.*` を `start_image`、`meta.json` の
  `productImagePath` を別の `image_references` として同時に渡す。第1カットに商品が写らない構成でも
  商品原画像を省略しない。複数カットのコラージュ `storyboard-sheet.*` は開始画像に使わず、
  どちらかの必須参照を解決できない場合は見積り・生成前に停止する。
- **スタイル一貫性**: brief.md の「スタイルキーワード」を全画像プロンプトの末尾に付ける。
- **Codex フォールバック**: Codex CLI が失敗・不在なら Claude が同じテンプレートで直接
  作成し、報告にその旨を明記する。
- **検証**: 生成 URL は実際に開いて（またはダウンロードして）確認してから次へ進む。

## 進行報告

フェーズ完了ごとに、成果物パス・消費クレジット累計・次フェーズをユーザーに 2〜3 行で報告する。
