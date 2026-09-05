# フェーズ詳細手順

各フェーズの入出力と手順。テンプレートは `../templates/` にある。
成果物はすべて `projects/<slug>/` 直下に置く。

> **生成方式は `cinema.json` で選ぶ**。`single-generation` は Phase 5 で完成尺を1回生成する。
> `cinema-production` は目標尺15〜60秒・納品キャンバス最大4Kで、ショットごとにModel Adapter、
> Camera Grammar、Cast、Locationを指定して生成し、Phase 6で統合する。各生成の上限は次のとおり:
>
> | エンジン | model | 尺（固定） | 解像度 | 特記 |
> |---------|-------|-----------|--------|------|
> | Seedance 2 | `seedance_2_0` | **15 秒** | 〜4K（std） | image/video/audio_references、genre ヒント、ネイティブ音声 |
> | Seedance 2.5 | `seedance_2_5` | **30 秒** | 〜1080p | mode: t2v / omni_reference（参照あり時）、ネイティブ音声 |
> | MiniMax H3 | `minimax_h3` | **15 秒** | 2K 固定 | image/video/audio_references。**音声生成なし（無音出力）** |
>
> カットごとの尺配分は **AI（Codex/Claude）に一任**。`single-generation` はエンジン固定尺、
> `cinema-production` は `targetDuration` と `pacingPlan` を守る。
> MiniMax H3 選択時は、セリフ・ナレーション・BGM を Phase 5c で別生成し Phase 6 で合成する
> （Phase 1 の音声原稿とタイミング設計が特に重要になる）。

---

## Phase 0 — 企画（Claude ＝ アートディレクター）

**入力**: ユーザーの依頼文（または UI が確定済みの brief.md）
**出力**: `brief.md`（templates/brief.md を埋める）

**UI（ui/server.mjs）から作成された新規プロジェクトは brief.md が `pending-review` で始まる。
監督モードでユーザーが企画を承認するまで Phase 1 に進まない。承認後は次の1フェーズだけを
ヘッドレス実行し、成果物を確認待ちにして停止する。**

1. 依頼から以下を確定する（不明項目は提案値で埋めて明記）:
   - **制作モード**: single-generation / cinema-production（15〜60秒、最大4K）
   - **既定エンジン**: Seedance 2（15 秒）/ Seedance 2.5（30 秒）/ MiniMax H3（15 秒・2K・無音）
     → 尺はエンジンで自動確定。**おまかせモード**の場合はセリフあり → Seedance 2.0、
     なし → MiniMax H3 で解決する（Phase 1 でセリフ有無が変わったら再解決し
     brief.md と meta.json を更新する）
   - **スタイル**: アニメ / 実写（フォトリアル）/ 3Dスタイライズド + 具体的なルック
   - **スタイルキーワード**: 全プロンプト末尾に付ける英語キーワード列
   - **アスペクト比**: 16:9 / 9:16 / 1:1
   - **音声方針**: ネイティブ音声（generate_audio）、ナレーション有無、言語
   - **登場キャラクター**: UIで最大8人まで名前・役割・人物像を指定可能。指定がある場合は
     brief.md / meta.json の全員を固定要件とし、ストーリー都合で削除・統合・改名しない
     - 任意のベース画像は `assets/character-references/` に原本保存し、人物ごとの
       `referenceImagePath` をPhase 2の最優先アイデンティティ参照にする
   - **クレジット上限**: 既定 100
2. 概算クレジット（キャラシート + singleは動画1本 / cinemaは全ショット）を見積り、brief.md に記載する。

---

## Phase 1 — ストーリー（Claude ＝ 脚本家）

**入力**: `brief.md`
**出力**: `story.md`（templates/story.md を埋める）

1. ログライン（1 文）→ あらすじ（3〜5 文）→ 三幕構成 → シーンリストの順に書く。
2. 完成尺は `cinema.json` の目標尺（singleは15/30秒、cinemaは15〜60秒）に合わせ、中心となる感情・出来事を絞る。
3. シーンリストは各シーンに「場所 / 時間帯 / 登場キャラ / 起きること / 感情ビート」を持たせる。
4. セリフ・ナレーションがある場合は下書きまで書く。尺内で読み切れる文字数にする
   （日本語ナレーション目安: 15 秒 ≒ 90 字、30 秒 ≒ 180 字）。

---

## Phase 2 — キャラクター（Codex ＝ デザイナー、Codex Image2 ＝ 作画）

**入力**: `brief.md`, `story.md`
**出力**: `characters.md` + `assets/characters/` のキャラシート画像

### 2a. 設計（Codex に委譲）

1. `references/codex-delegation.md` に従い、templates/codex-character-prompt.md を埋めて
   Codex を実行。Codex が `characters.md` を書く。brief.md / meta.json に複数キャラクターの
   ユーザー指定がある場合は、**指定された全員を1人ずつ独立した設計として必ず含める**。
2. Claude がレビュー: 全キャラに **英語カノニカル記述ブロック** があるか、ストーリーの
   役割と矛盾がないかを確認。不足があれば差し戻すか Claude が補筆する。

### 2b. キャラシート生成（Codex CLI / gpt-image-2）

1. Codex CLI から imagegen スキルのCLIを使い、既定モデル `gpt-image-2` でキャラごとの
   ラスタ画像を `assets/characters/<name>.png` へ生成する。プロンプトにはカノニカル記述
   ブロックを一字一句そのまま使う。`meta.json` の該当キャラクターに `referenceImagePath` が
   ある場合はその画像をeditの最優先参照にし、顔・髪・体格を別人へ変更しない。
2. シート構図は全キャラ共通で16:9横長・均等3分割とし、左から「頭部と顔を意図的に出さない首下〜靴底の正面衣装全身」「後頭部〜靴底の背面全身」「顔・髪・顔周りの装飾を大きく見せる肩上3/4クローズアップ」の順に固定する。背景はシームレス中間グレー、照明は均一、文字・罫線・ロゴ・追加ポーズなし。同一人物・同一衣装の3表現以外は生成しない。
3. 生成後にPNG形式・寸法・人物数・外見・衣装・口元に加え、上記3パネルの順序とフレーミングをローカルで検証する。失敗時も
   **Higgsfield画像生成へフォールバックしない**。Codex Image2を再試行するかユーザーへ報告する。
4. ローカル画像をHiggsfieldの `media_upload` で登録する。これは参照メディア登録であり
   画像生成ではない。返った `media_id` とローカル保存先を `characters.md` と台帳へ記録する。
5. **この `media_id` が Phase 5 の canonical role `image` になる**（キャラ一貫性の要）。

### 2c. キャラクター承認ゲート（必須）

**全キャラクターがユーザー承認されるまで Phase 3 以降（特に Phase 5 の動画生成）に進まない。**

1. シート生成後、`approvals.json` にキャラごとのエントリを書く:
   ```json
   { "characters": { "<キャラ名>": {
       "image": "assets/characters/<name>.png",
       "status": "pending", "feedback": "", "updatedAt": "<ISO8601>" } } }
   ```
2. 承認の取り方（両方対応）:
   - **対話セッション**: シート画像を見せて AskUserQuestion で「承認 / やり直し」を確認し、
     結果を approvals.json に反映する
   - **UI**: ユーザーが UI の「キャラクター承認」カードで承認/差し戻しすると
     approvals.json が更新される。パイプライン再開時に必ずこのファイルを読む
3. `status: "rejected"` の場合: `feedback` の内容をカノニカル記述ブロックと
   シート生成プロンプトに反映して**再生成**し、approvals.json を `pending` に戻して
   再承認を待つ。**再生成は 2 回まで**。3 回目以降はユーザーと直接相談する。
4. 再生成もひとつの生成として台帳（ledger.json）に記録する（旧シートの job_id は
   使用しないこと）。

---

## Phase 3 — ビジュアル設計（Storyboard / Higgsfield for Blender）

**入力**: `story.md`, `characters.md`, `brief.md`, `meta.json`, `cinema.json`, `_ui/visual-planning.json`
**出力**: Storyboard、または `.blend` + `blender-plan.json` + viewport/playblast。両経路とも互換用`storyboard.md`を保持する。

最初に `_ui/visual-planning.json.resolvedMode` を読む。`auto` の判定はサーバーが行い、3D空間、
実寸セット、人物ブロッキング、カメラ軌道の確認価値が高い案件を `higgsfield-blender` にする。
歌唱MV、Marketing開始フレーム、2D作画・文字中心など画面そのものの確認が必要な案件は
`storyboard` にする。モードのない既存案件も互換性のため `storyboard` のままとする。

### A. Storyboard経路（Codex ＝ 絵コンテアーティスト）

1. `references/codex-delegation.md` に従い、templates/codex-storyboard-prompt.md の
   `{{storyboard_mode}}` を meta.json の値で埋めて Codex を実行。Codex が全形式で
   `storyboard.md` を書き、`image` / `both` では Codex CLI の `gpt-image-2` で各カットの
   ラスターフレームをローカル生成し、全シーンを1枚にまとめた**画付きPNG**
   `assets/frames/storyboard-sheet.png` を作る。SVG・ベクター人物・Higgsfield画像生成は禁止。
2. Claude がレビュー（差し戻し基準）:
   - **カット合計秒数が制作目標尺に一致**しているか（singleはエンジン尺に厳密一致、cinemaは±0.25秒）
   - cinema-productionではMontage Pacingの推奨ショット数・ショット尺レンジから意図なく外れていないか
   - 各カットの尺は Codex の裁量（目安 2〜8 秒）だが、極端な偏りがないか
   - 各カットに「シーン / 登場キャラ / カメラ / 芝居 / セリフ・SE / 秒数 / トランジション」が揃うか
   - `image` / `both` では画像が1枚だけで、全カットの画が番号順に入り、承認済み
     キャラシートとの外見一貫性があるか
   - 180度ルール違反・つながらないアクションがないか
   - 冒頭カットで状況設定、ラストカットで感情の着地ができているか
3. **ビジュアル設計承認ゲート（必須）**: 選択形式の全成果物が揃ってレビューを通過した後、`approvals.json` の `storyboard` を
   `{"status": "pending", "feedback": "", "updatedAt": "<ISO8601>"}` にしてユーザー承認を待つ。
   - 対話セッション: 絵コンテの要約を見せて AskUserQuestion で承認/差し戻しを確認
   - UI: ユーザーが「承認」カードで判断する。**ヘッドレス実行時はここで終了**し、
     UI での承認を依頼して報告する
   - `rejected` の場合: feedback を Codex プロンプトに追記して再委譲（design レコードを
     ledger.json に記録）→ pending に戻して再承認待ち。再生成は 2 回まで
   - **承認されるまで Phase 4 以降に進まない**

### B. Higgsfield for Blender経路（Higgsfield Bridge + Blender）

1. 通常のHiggsfield MCPではなく `https://bridge.higgsfield.ai/mcp` のHiggsfield Bridgeを使い、
   開いているBlenderへ接続する。Scene Builder相当の編集可能なプリミティブだけでセット、実寸スケール、
   人物ブロッキング、照明、カメラ位置・回転・焦点距離・キーフレームを作る。Phase 3では課金される
   3D Model / Image / Video生成を行わない。
2. `assets/blender-previs/<slug>.blend` と、各シーンのviewport画像またはplayblastを
   `assets/blender-previs/`へ保存する。
3. `blender-plan.json` は `version`, `title`, `targetDuration`, `aspectRatio`, `fps`, `blendFile`, `scenes`
   を持つ。各sceneには `duration`, `setPrompt`, `blockingPrompt`, `lighting`, `cast`, `props`,
   `sceneScaleMeters`, `camera.position/rotation/rotationUnit/target/keyframes/focalLength/aperture`, `videoPrompt`,
   `preview.image/playblast` を保存する。シーン合計尺は目標尺±0.25秒以内とする。
   `position`と`target`はメートル、`rotation`はXYZ Eulerで`rotationUnit`をdegrees/radiansから明示する。
4. サーバーが `blender-plan.json` から互換用 `storyboard.md` と `timeline.json v2` を生成する。
   Phase 4では`blender-plan.json`を正本とし、transform、keyframes、scene scale、blockingを
   Camera Directiveと動画プロンプトへ欠落なく変換する。
5. `.blend`と承認プレビューの実在を検証した後、`approvals.json.storyboard`をpendingにする。
   承認UIではviewport/playblast、ブロッキング、カメラtransformを表示する。承認スコープ名
   `storyboard` は既存フック・旧プロジェクト互換のため変更しない。
6. AutoでBridge未接続またはBlender未起動のときだけ、理由を `_ui/visual-planning.json.runtimeFallback`
   と監査ログへ記録してStoryboardへ戻す。明示指定の`higgsfield-blender`は黙って代替せず失敗として報告する。

---

## Phase 4 — ショットプロンプト（Claude ＝ アニメーター指示）

**入力**: `storyboard.md`, `blender-plan.json`（Blender経路のみ）, `characters.md`, `brief.md`, `cinema.json`
**出力**: `shotlist.md` + cinema-productionでは `cinema-plan.json`

single-generationでは承認済みビジュアル設計全体を **1つのマルチショット動画プロンプト**に翻訳する。
cinema-productionでは各ショットを独立プロンプトへ翻訳し、UI/Production Graphが生成した
`cinema-plan.json` のModel Adapter、Camera Directive、Cast、Location、segmentCountを維持する。

1. **master_prompt**: 冒頭にスタイル・トーン・カメラ全体方針 → 続けてカットごとに
   `Shot N (Xs): カメラ + 登場キャラ（名前で参照）+ 芝居 + 背景・照明` を時系列で列挙 →
   末尾にスタイルキーワード。
   - キャラの外見の長文再記述はしない（canonical role `image` が担保）。ただし各キャラの
     識別子（例: "MIKA, the silver-haired girl in a red jacket"）は毎ショットで一貫させる
   - セリフ・効果音がある場合はショット行に `dialogue:` / `sfx:` として書く
     （ネイティブ音声生成が拾う）
2. **refs**: characters.md のローカルキャラシートを登録した media_id 一覧（canonical role: `image`）。
   Marketingではさらに `assets/frames/cut-01.*` を `start_image`、商品原画像を
   `image_references` として別々に登録する。第1カットに商品が写らなくても商品参照は必須。
3. **params**: model（brief のエンジン）/ duration（15 or 30）/ aspect_ratio /
   resolution / generate_audio /（seedance_2_5 のみ）mode: omni_reference（参照あり時）/
   （seedance_2_0 のみ）genre ヒント
4. ナレーション原稿を確定する（別撮り VO にする場合は Phase 5c で生成）。

### 歌唱MVの場合

- 完成音源をSeedanceへ渡すだけの方式は禁止。`assets/audio/` のマスターとボーカルステムを確定する。
- `npm run mv:plan -- <slug> <master-audio> [vocal-stem]` を実行して `mv-plan.json` を作り、
  全区間が30秒以下かつ0秒から曲末まで隙間なく連続していることを確認する。
- 絵コンテには区間境界のカットアウェイまたはマッチカットを指定する。歌唱口元へのディゾルブは禁止。

---

## Phase 5 — 生成（Higgsfield MCP ハンドオフ）

**入力**: `shotlist.md`
**出力**: `assets/clips/main.mp4` または `assets/clips/shots/` + `assets/audio/` + 更新された `ledger.md`

ツール呼び出し規約は **references/higgsfield-handoff.md** に従う。

Studio UI から開始した場合は、`cinemaExecutions` / `executionTasks` の耐久実行契約を使う。
生成workerは `awaiting-quote` を全件実測してから `queued` タスクだけをclaimし、各完了時に
`jobId`、`ledgerRecorded: true`、成功時は検証済み `localPath` を返す。サーバー再起動時に
実行中タスクは自動で再キューされる。API手順は **references/higgsfield-handoff.md** を参照する。

0. **承認ゲート通過（必須・機械的に強制）**: `scripts/gate-phase5.sh <slug>` を実行し、
   `OK`（exit 0）を確認する。全キャラクター + 絵コンテが approved でないと通行証
   （`_ui/phase5-clearance.json`・有効 2 時間）が発行されず、`.claude/settings.json` の
   PreToolUse フックが `generate_video` の実行自体をブロックする（`estimate_video_cost` は生成ツールではないため通る）。
   NG の場合は未承認項目を解消（承認依頼 or フィードバック反映の再生成）してから戻る。
1. **コスト見積り**: 本番と同じparamsを `estimate_video_cost` に渡す。cinema-productionでは
   **全ショット/全セグメントを個別見積りして合算** → クレジットガード判定（上限超過ならユーザー承認を待つ）。
2. **動画生成**: single-generationは1回、cinema-productionは `cinema-plan.json` の順にショット/セグメントを生成する。
   - medias: キャラシートの media_id を `image_references` で渡す
   - Marketing: `cut-01` を `start_image`、商品原画像を別の `image_references` で渡す。
     `storyboard-sheet` は開始画像にしない。必須画像の解決失敗時は生成しない
   - `recovery_tool` が返ったら即座に呼ぶ / `adjustments` に従う
3. **QC**: 結果を確認（キャラ一貫性・カット進行・尺・Camera Grammar・Blender transform・画面方向）。NG の場合は該当プロンプトの
   該当ショット行を修正して再生成（**再生成は 1 回まで。それ以上はユーザーに相談**）。
4. **音声（必要時）**: ナレーションは音声モデルで別生成 → `assets/audio/vo.mp3`。
   BGM を足す場合はユーザー提供音源またはローカル制作音源を `assets/audio/bgm.*` へ保存する。
   Higgsfieldの個別音声生成は使わない。
   ※ ネイティブ音声（SFX・環境音）は動画生成に含まれる。ナレーション中心の作品では
   競合を避けるため `generate_audio: false` も検討する。
5. singleは `assets/clips/main.mp4`、cinemaは `assets/clips/shots/<order>-<shotId>-<segment>.mp4` に保存し、各生成を台帳に記録する。
6. 歌唱MVではSeedance出力を歌唱演技素材として扱い、ボーカルステムの各30秒以下区間を
   専用リップシンクモデルで動画化する。Seedanceの音声参照だけでQC合格にしてはならない。
   専用リップシンクもHiggsfield上では動画生成なので、全区間をコスト見積り・承認・台帳記録する。

---

## Phase 6 — 編集・納品（Claude ＝ エディター）

**入力**: `assets/clips/main.mp4` または `assets/clips/shots/`, `assets/audio/`, `cinema-plan.json`
**出力**: `out/<slug>_final.mp4`

Studio 2 では `storyboard.md`、またはBlender経路の`blender-plan.json`から `timeline.json v2` が自動生成される。シーン長、素材IN/OUT、
Transform、クロップ、音声、トランジションを非破壊で保存し、旧 `edits.json` は初回読込時に移行する。
`_ui/ai-requests.json` に pending の依頼がある場合は、対象シーンと承認状態を確認し、クレジットが
発生する AI 延長・再生成は実行前にクレジットガードを通す。完了後は生成テイクと request status を更新する。

1. single-generationで追加音声がない場合は `assets/clips/main.mp4` を完成素材にする。
   cinema-productionではショットを計画順に連結し、目標尺・納品解像度へ正規化する。
   Studio UI の耐久実行では全生成タスク成功後に `render-final` が自動作成され、ローカル
   `local-ffmpeg-phase6` workerが音声有無・フレームレート・キャンバスを正規化して連結する。
   workerはワークスペース外のパスを拒否し、実ファイルが空でないことを検証してから完了にする。
2. VO/BGM がある場合: `which ffmpeg` を確認し、音声を合成する
   （音量: セリフ > ナレーション > BGM。BGM は -14〜-18dB 目安でダッキング）。
   ffmpeg がなければ素材一式と合成指示を納品する。
   歌唱MVでは各リップシンク区間の音声を必ず破棄し、映像連結後にマスター音源を0秒から1回だけ
   合成する。`render-final` の `masterAudioPath` を使い、区間音声の連結や音声クロスフェードは行わない。
3. **QA チェックリスト**:
   - [ ] 尺が制作目標（singleは15/30秒、cinemaは15〜60秒）どおり
   - [ ] cinema-productionの納品キャンバスが設定解像度（1080p / 4K）どおり
   - [ ] カット進行が承認済みstoryboard.mdまたはblender-plan.jsonと一致
   - [ ] キャラの外見が全ショットで一貫
   - [ ] 音声と映像のタイミングが合っている
   - [ ] 歌唱MVは30秒区間が隙間なく曲全体を覆い、マスター音源が1回だけ合成されている
   - [ ] 歌唱MVは両唇音・破裂音の閉口と母音の開口を複数地点で目視確認済み
   - [ ] timeline.json のシーン合計尺と書き出し尺が一致
4. 完成ファイルを SendUserFile で送り、消費クレジット合計・ledger の場所を報告する。
   UI 利用時は `out/` に置けば完成動画としてプレビューされる。
