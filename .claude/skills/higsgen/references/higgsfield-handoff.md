# Higgsfield MCP ハンドオフ規約（ローカル静止画登録 / Phase 5 動画生成）

Higgsfieldでは静止画を生成しない。`generate_image` は禁止し、課金生成は `generate_video` のみとする。

> **Higgsfield for Blenderは別接続**: Phase 3の3Dプレビズは通常MCPではなく
> Higgsfield Bridge (`https://bridge.higgsfield.ai/mcp`) を使う。そこで作った
> `blender-plan.json` のscene scale、blocking、camera transform/keyframesはPhase 4で
> `cameraDirective`へ変換し、下記の通常MCPによる動画生成へ渡す。

Higgsfield MCP ツールは遅延ロードされている。**フェーズ開始時に ToolSearch で一括ロード**する:

```
ToolSearch query: "select:mcp__<higgsfield-server>__models_get,mcp__<higgsfield-server>__estimate_video_cost,mcp__<higgsfield-server>__generate_video,mcp__<higgsfield-server>__jobs_wait,mcp__<higgsfield-server>__show_generation_by_ids,mcp__<higgsfield-server>__show_generations,mcp__<higgsfield-server>__media_upload,mcp__<higgsfield-server>__media_confirm,mcp__<higgsfield-server>__show_reference_elements,mcp__<higgsfield-server>__list_workspaces,mcp__<higgsfield-server>__workspace_select,mcp__<higgsfield-server>__balance"
```

（`<higgsfield-server>` はセッションのツール一覧に出る Higgsfield サーバーの ID/名前）

## 共通ルール

1. **クレジットガード**（最重要）:
   - 実行前に本番と同じparams（`use_unlim: false`）を `estimate_video_cost` で見積る
   - `ledger.md` の累計 + 見積りが brief.md の上限を超えるなら、金額を提示して
     ユーザー承認を得るまで実行しない
   - `use_unlim` は**渡さない**（ユーザーが明示的に頼んだ場合のみ true）
2. **medias の値は URL 禁止**: 過去生成の `job_id`、または `media_upload` → HTTP PUT →
   `media_confirm` で確定した `media_id` を使う。
3. **`recovery_tool` が返ったら即座にそのツールを呼ぶ**（説明・確認より先）。
4. **`adjustments` が返ったら内容を確認して従う**（パラメータが補正されている）。
5. すべての実行結果を**2 つの台帳**に即記録する:
   - `ledger.md`（人間可読の要約）
   - `ledger.json`（UI の「生成履歴」タブのデータソース。**prompt は全文**を入れる）:
     ```json
     { "ts": "<ISO8601>", "phase": "2b|5|...", "kind": "image|video|audio|design",
       "tool": "higgsfield|codex|claude-fallback", "model": "<model (params)>",
       "label": "<表示名>", "job_id": "...", "credits": 0,
       "status": "done|failed", "url": "...", "local": "assets/...",
       "refs": [{ "value": "<media_id>", "role": "image_references", "label": "..." }],
       "prompt": "<使用プロンプト全文>", "note": "<特記事項>" }
     ```
   - Codex への設計委譲（Phase 2a / 3）も `kind: "design"` で記録する
     （tool は実際に使ったもの: `codex` または `claude-fallback`）。
6. **残高の同期（UI 表示用）**: 生成の完了後（および Phase 5 終了時）に `balance` を呼び、
   リポジトリ直下の `state/balance.json` を更新する:
   `{ "credits": <残高>, "updatedAt": "<ISO8601>" }`
   UI のヘッダー残高とエンジン別「あと何回生成可能」表示はこのファイルを参照している。
7. **請求先の明示**: セッション開始時に `list_workspaces` を確認し、共有ワークスペースへ課金する場合は
   Studioでユーザーが選んだIDだけを `workspace_select` へ渡す。エージェントが請求先を推測しない。
8. **履歴の用途分離**: 実行直後の確定結果は `show_generation_by_ids`、ユーザーが過去履歴を開く場合だけ
   `show_generations` を使う。どちらもローカル台帳の代わりにはしない。

---

## 動画エンジン仕様（確定・2026-08 時点の実カタログ値）

brief.md のエンジン選択に対応するモデルと必須パラメータ:

### Seedance 2 → `seedance_2_0`（15 秒モード）

| パラメータ | 値 |
|-----------|-----|
| duration | **15**（範囲 4〜15） |
| resolution | 480p / 720p / 1080p / 4k（4k・1080p は mode: "std" 必須。既定 720p） |
| mode | "std"（高品質）/ "fast"（安価・480p/720p のみ） |
| genre | auto / action / horror / comedy / noir / drama / epic（作品トーンに合わせる） |
| generate_audio | true（ネイティブ音声）/ false |
| medias roles | start_image / end_image / **image_references** / video_references / audio_references |
| aspect_ratios | auto, 16:9, 9:16, 4:3, 3:4, 1:1, 21:9 |

### Seedance 2.5 → `seedance_2_5`（30 秒モード）

| パラメータ | 値 |
|-----------|-----|
| duration | **30**（範囲 4〜30） |
| resolution | 480p / 720p / 1080p |
| mode | **"omni_reference"**（参照あり）/ "t2v"（参照なし）/ "video_edit" / "video_extension" |
| generate_audio | true / false |
| medias roles | start_image / end_image / **image_references** / video_references / audio_references |
| aspect_ratios | auto, 21:9, 16:9, 4:3, 1:1, 3:4, 9:16 |

### MiniMax H3 → `minimax_h3`（15 秒・2K モード / 実測コスト 60cr）

| パラメータ | 値 |
|-----------|-----|
| duration | **15**（範囲 4〜15） |
| resolution | **"2K" 固定**（他の選択肢なし） |
| mode / genre | **なし**（どちらのパラメータも持たない） |
| generate_audio | **なし — 出力は無音**。セリフ/BGM は Phase 5c で別生成し Phase 6 で ffmpeg 合成 |
| medias roles | start_image / end_image / **image_references** / video_references / audio_references |
| aspect_ratios | auto, 21:9, 16:9, 4:3, 1:1, 3:4, 9:16 |

MiniMax H3 の注意:
- master_prompt に `dialogue:` / `sfx:` 行を書いても音は付かない。**プロンプトには
  口の動き（speaking, mouthing the words）だけ指示**し、音声原稿は Phase 5c の TTS で
  生成してタイミングを合わせる（リップシンクは概ねになる旨をユーザーに伝える）
- プロンプト上限は Seedance と同様に長文で失敗し得るため、圧縮フォーマット
  （キャラ識別子の冒頭集約）を使うこと

※ カタログは更新されうる。生成直前に `models_get(model_id:...)` で
duration 範囲・roles を再確認すること。

### 実運用で確認済みの制約（2026-08-12 実測）

- **seedance_2_5 の prompt 上限は 4000 文字**（422 で拒否される）。マスタープロンプトは
  キャラ識別子の繰り返しをやめ、冒頭に
  `MIO is the 26-year-old Japanese woman from the reference image: <服装・髪>` の形で
  1 回だけ定義し、各ショット行では名前だけで参照する。t2v フォールバック時の
  カノニカル記述ブロック挿入も文字数に注意。
- **アンリミテッド（use_unlim）対応は seedance_2_0 / seedance_2_0_mini のみ**。
  seedance_2_5 は非対応（型付き拒否が返り課金はされない）。ユーザーが無料枠を
  希望した場合のみ use_unlim: true を付け、拒否されたら理由を報告する。
- **preset_recommendation 通知**が返ることがある（例: "IN THE DARK"）。絵コンテと
  無関係なプリセットなら `declined_preset_id` を付けてリテラル生成で再実行する。
  作品の意図に合いそうな場合のみユーザーに確認する。
- ジョブ投入後は `jobs_wait`（timeout 15s / `poll_after_seconds` に従い再呼び出し）で
  完了を待つ。30 秒動画の生成は数分かかる。

---

## ローカル静止画の登録

1. Phase 2/3の静止画はCodex CLI + `gpt-image-2`でプロジェクト内へ生成済みであることを確認する。
2. Phase 5で参照が必要なキャラ画像・開始フレーム・商品原画像を `media_upload` で枠確保し、返ったURLへPUT後、`media_confirm`で確定する。
3. 返った `media_id` を characters.md と台帳へ記録する。静止画登録のcreditsは0として扱う。
4. **この media_id が Phase 5 の `image_references` / `start_image` になる。**
5. `generate_image` は見積り・本実行とも呼ばない。登録失敗時も画像生成へ切り替えない。
6. Marketingでは個別の `assets/frames/cut-01.*` を `start_image`、商品原画像を
   `image_references` にする。`storyboard-sheet.*` は複数時点を含むため開始画像にしない。
   第1カットに商品が写らなくても商品原画像を省略しない。どちらかが欠けたら見積り前に停止する。

---

## Phase 5 — シングルジェネレーション実行

shotlist.md の master_prompt / refs / params をそのまま 1 回の `generate_video` に渡す。

```
generate_video({
  params: {
    model: "seedance_2_0" | "seedance_2_5" | "minimax_h3", // brief のエンジン
    prompt: <master_prompt 全文>,
    duration: 15 | 30,                           // エンジンで固定
    aspect_ratio: <brief の値>,
    resolution: <brief / shotlist の値>,
    generate_audio: <brief の音声方針>,
    mode: "omni_reference",                      // seedance_2_5 + 参照あり時のみ
    genre: <トーン>,                              // seedance_2_0 のみ任意
    medias: [
      { value: "<cut-01 の media_id>", role: "start_image" },
      { value: "<商品原画像の media_id>", role: "image_references" },
      { value: "<キャラAシートの media_id>", role: "image_references" }
    ]
  }
})
```

手順:

1. 上記と同じparamsを `estimate_video_cost` で見積り → クレジットガード判定。
2. 本番実行（count は付けない = 1 本）。ウィジェットに結果が出る。
3. 生成完了後、結果 URL を確認して QC:
   - キャラの外見がショット間で一貫しているか（canonical role `image` の効き）
   - ショット進行が storyboard.md の順序・内容と合っているか
   - 尺が指定どおりか
4. NG の場合: master_prompt の該当ショット行を修正して再生成（**1 回まで**。
   2 回目以降はユーザーに相談。genre や参照画像の見直しも検討）。
5. 結果を `assets/clips/main.mp4` にダウンロード（curl）し、ledger.md に記録。

### 音声の追加（必要時のみ）

- **ナレーション**: 現行のモデル探索ツールでTTSモデルを確認する。HIGSGENの動画専用ガード下ではHiggsfield個別音声生成を使わない。
  でモデル選定 → 原稿から生成 → `assets/audio/vo.mp3`
- **BGM**: ユーザー提供音源またはローカル制作音源を `assets/audio/bgm.*` へ保存する。
  Higgsfieldの個別音声生成は使わない。
- ナレーション中心の作品は動画側 `generate_audio: false` で競合を避ける選択肢もある
- 合成は Phase 6（ffmpeg）で行う

### 歌唱MVのリップシンク（必須分離工程）

1. Seedanceの `audio_references` はカメラ・演技・リズム参照にのみ使い、リップシンク完了とはみなさない。
2. 完成音源からローカルでボーカルステムを分離する。Higgsfieldの個別音声生成は使わない。
3. `mv-plan.json` に従い、30秒以下の各区間を同一時刻範囲のボーカルステムで専用リップシンクする。
   専用モデルは生成直前に現行モデルカタログで確認し、動画出力として `estimate_video_cost`、承認ゲート、
   `ledger.md` / `ledger.json` 記録をすべて適用する。
4. リップシンク動画の音声トラックは納品に使わない。全区間の映像だけを連結し、Phase 6で
   `masterAudioPath` の完成音源を0秒から1回だけ合成する。区間音声の連結・クロスフェードは禁止。
5. 区間境界の映像はカットアウェイまたはマッチカットにし、歌唱中の口元をディゾルブしない。

`mv-plan.json` がない、ボーカルステムがない、または区間が30秒を超える場合は、課金生成へ進まない。

---

## Cinema Production Mode（ショット別生成）

`cinema.json.mode == "cinema-production"` の場合は `cinema-plan.json` を実行契約とする。
目標尺は15〜60秒、納品キャンバスは1080pまたは4K。元モデルの解像度が低いショットは
Phase 6で納品キャンバスへ正規化する（ネイティブ4K生成を意味しない）。

1. 各ショットの `resolvedAdapterId`、Camera Directive、Cast/Location参照、segmentCountを確認する。
2. **全ショット/全セグメントを本番同一paramsで `estimate_video_cost` し、合計に対して
   クレジットガードを1回判定する。** 見積り未取得のショットが1件でもあれば生成しない。
3. キャラシートを `image`、Location/開始フレームを適切なmedia roleで渡して計画順に生成する。同期済みHiggsfield Elementは対応モデルでは `<<<element_id>>>` を使う。
4. 各成功・失敗を直ちに台帳へ記録し、`assets/clips/shots/<order>-<shotId>-<segment>.mp4` に保存する。
5. 全テイクを実際に確認し、Camera Grammar・180度軸・Cast/Location連続性をQCしてからPhase 6へ進む。

### Studio耐久実行workerプロトコル

Studioの「実測見積りを開始」から起動された場合は、直接一括生成せず次のAPI契約に従う。
API基点は通常 `http://localhost:4649`。

1. `GET /api/platform/cinema-executions/:executionId` でplan snapshotと全taskを取得する。
2. `awaiting-quote` の生成taskを本番同一payload（`use_unlim: false`）で `estimate_video_cost` に渡し、
   `POST /api/platform/cinema-executions/:executionId/quotes` へ
   `{"quotes":[{"taskId":"...","credits":0,"live":true,"provider":"higgsfield-mcp"}]}` を返す。
3. 全quote後に `needs-approval` なら終了する。ユーザーが画面で超過承認するまで生成しない。
4. `queued` なら `POST /api/platform/execution-tasks/claim` に
   `{"productionId":"...","type":"generate-shot","workerId":"higsgen-higgsfield-mcp"}` を送り、
   返った1件だけを生成する。singleの場合のtypeは `generate-master`。
5. 成功・失敗とも先に `ledger.md` と `ledger.json` へ記録する。成功動画はtaskの
   `outputDirectory` 配下へダウンロードして実在確認する。
6. `PATCH /api/platform/execution-tasks/:taskId` へ完了を返す。成功例:
   `{"status":"succeeded","result":{"jobId":"...","ledgerRecorded":true,"localPath":"projects/.../clip.mp4","credits":60}}`。
   失敗も `jobId` と `ledgerRecorded:true` をresultへ含め、`status:"failed"` とerrorを返す。
7. claimできる生成taskがなくなるまで4〜6を繰り返す。`render-final` はclaimしない。
   全生成成功後、Studio内蔵のPhase 6 workerが自動で正規化・連結・出力検証する。

サーバー再起動で`running` taskは`queued`へ戻る。workerは同じjobを二重投入しないよう、
claim後に既存ledger/job_idを確認してから再開する。

## エラー時

- 生成失敗 job も ledger.md に記録（原因メモつき）
- 同じプロンプトの再投入は 1 回まで。2 回失敗したらプロンプト・モデル・参照を見直す
- コンテンツポリシー起因の失敗は、プロンプトの該当表現を修正して再挑戦する
