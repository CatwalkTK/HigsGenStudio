# 🎬 HIGSGEN Studio

**日本語** · [English](README.en.md) · [Français](README.fr.md)

商品画像や企画メモから、**縦型広告・ストーリー動画・歌唱MV**を企画、絵コンテ、動画生成、
編集、書き出しまで一貫して制作するAI Marketing Studioです。Claude Codeが制作を統括し、
Codex CLI + gpt-image-2が静止画、Higgsfieldが動画、ffmpegが最終編集を担当します。

> [!IMPORTANT]
> **Higgsfieldを新規契約・登録する場合は、必ず[こちらの専用リンク](https://higgsfield.ai?fpr=takafumi44)からお申し込みください。**

> [!NOTE]
> このリポジトリは **HIGSGEN Studio Standard** です。組織導入、専用環境、個別開発、運用支援を含む
> **Enterprise版**については、[合同会社BranBitシステム](https://dowgaa.com/)へお問い合わせください。

## このシステムについて

HIGSGENは、生成AIを単発で呼び出す画面ではなく、制作工程と承認状態を永続管理するローカルファーストの
動画制作システムです。商品・出演者・ストーリー・絵コンテを同じ案件に紐づけ、AIが処理中なら
「動作中」と経過時間を表示し、失敗時は理由と再実行位置を残します。

| ワークスペース | 用途 |
|----------------|------|
| **Marketing** | 商品画像、訴求、媒体、尺、登録アバターから広告案と制作案件を作成 |
| **Growth** | TikTok / YouTube Shortsの投稿CSVを分析し、勝ち動画、改善点、次の企画を作成 |
| **編集** | 承認フロー、Higgsfield生成、タイムライン編集、AI編集、書き出しを実行 |

```text
商品・出演者を登録 → 広告案を選択 → 企画 → ストーリー → キャラクター → ビジュアル設計
                                                        ├ Storyboard
                                                        └ Higgsfield for Blender
                    → 生成準備 → Higgsfield動画生成 → 編集・書き出し
```

---

## 主な特徴

- **Marketing Studio**: 設定尺4〜30秒の範囲に複数カットを配置し、1本の動画として生成
- **商品一貫性**: 絵コンテの最初の個別フレームを`start_image`、商品原画像を別の
  `image_references`として同時にHiggsfieldへ渡す
- **登録アバター**: 既存Castを再利用するか人物写真を登録し、同一人物の3パネルキャラクターシートを生成
- **承認フロー**: 企画、ストーリー、キャラクター、絵コンテを順番に確認し、未承認の動画生成をブロック
- **3Dプレビズ**: Higgsfield for Blenderで編集可能なセット、人物ブロッキング、カメラ軌道を作り、
  viewport/playblastを絵コンテの代わりに承認
- **実行状態の可視化**: AI動作中、開始時刻、経過時間、ジョブIDを表示し、画面を自動更新
- **耐久実行とコスト保護**: 全タスクを永続化し、実測見積り、上限判定、再開、キャンセル、台帳記録を管理
- **Growth分析**: TikTok / YouTube Shortsの実績から次の7本、フック、尺、検証計画を作成
- **歌唱MV**: マスター音源、歌手画像、ボーカルステムを使い、30秒以下の区間でリップシンクして最終音源を1回だけ合成

---

## AIの役割分担

| 役割 | 担当 | やること |
|------|------|---------|
| 監督・脚本・プロンプト | **Claude Code** | 企画、ストーリー、制作判断、レビュー、ワークフロー制御 |
| キャラクター・絵コンテ | **Codex CLI + gpt-image-2** | 登録画像を最優先参照にしたラスタ静止画をローカル生成 |
| 3Dプレビズ | **Higgsfield Bridge + Blender** | 編集可能なシーン、実寸スケール、人物ブロッキング、カメラtransform/keyframes |
| 動画生成 | **Higgsfield MCP** | 開始画像、商品、Cast、Location、音声参照を使った動画生成のみ |
| 編集・音声 | **ffmpeg / ローカルworker** | クリップ統合、音声差し替え、トランスフォーム、書き出し |

---

## 動画エンジン

動画は、短尺を1回で作る **Single Generation** と、最大60秒をショット別に制作する
**Cinema Production** を切り替えられます。後者は最大4Kの納品キャンバス、Montage Pacing、
Camera Grammar、共有Cast/Location、ショット別Model Adapterに対応します。

| エンジン | Higgsfield model | 尺 | 解像度 | 音声 | 目安コスト |
|---------|------------------|-----|--------|------|-----------|
| **Seedance 2.0** | `seedance_2_0` | 15 秒 | 〜4K | ネイティブ生成 | 約 67.5 cr |
| **Seedance 2.5** | `seedance_2_5` | 30 秒 | 〜1080p | ネイティブ生成 | 約 195 cr |
| **MiniMax H3** | `minimax_h3` | 15 秒 | 2K | 別撮り合成 | 約 60 cr |
| **おまかせ** | 自動解決 | 15 秒 | — | セリフあり→Seedance 2.0 / なし→MiniMax H3 | 60〜67.5 cr |

**おまかせモード**は、セリフの有無でエンジンを自動選択します（セリフあり＝ネイティブ音声を
持つ Seedance 2.0、セリフなし＝2K 高精細で最安の MiniMax H3）。ストーリー執筆でセリフの
有無が変わった場合は、Claude が同じルールで再判定します。

Cinema Productionでは各ショットの尺がモデル上限を超える場合に複数セグメントへ分割します。
画面の概算は制作計画用であり、実生成前には全セグメントを `estimate_video_cost` で再見積りします。

---

## Higgsfield for Blender ビジュアル設計

2026-09-02時点の公式名称は **[Higgsfield for Blender](https://higgsfield.ai/plugins/blender)** です。
Blender内のScene Builder、3D Model、Character Animation、Image、Video、Camera、Asset Libraryを
一体化した公式アドオンで、エージェント接続には通常のHiggsfield MCPとは別の
**Higgsfield Bridge** (`https://bridge.higgsfield.ai/mcp`) を使います。対応環境と導入手順は
[公式ガイド](https://higgsfield.ai/blog/higgsfield-blender-plugin)を参照してください。

新規案件ではビジュアル設計を次から選べます。

| モード | 動作 |
|-------|------|
| **Auto** | 3D空間、実寸セット、人物の位置関係、複雑なカメラ軌道が重要ならBlender、それ以外はStoryboard |
| **Storyboard** | 従来どおり`storyboard.md`と、指定時はCodex Image2のPNG絵コンテを生成 |
| **Higgsfield for Blender** | `.blend`、シーン別viewport/playblast、`blender-plan.json`を生成し承認対象にする |

Autoは歌唱MV、Marketingの必須開始フレーム、2D作画、タイポグラフィ、口形・表情など画面そのものの
精密確認が必要な案件ではStoryboardへフォールバックします。Bridge未接続時の実行時フォールバックは
Autoだけに許可され、明示指定時は失敗理由を表示します。既存案件は`visualPlanningMode`がない限り
Storyboardのままなので、読み込みだけで挙動が変わりません。

Blender経路では、Phase 3に課金される3D/Image/Video生成を行わず、編集可能なローカルブロックアウトを
使います。`.blend`とプレビューの実在、シーン合計尺、セット、ブロッキングを検証してから承認できます。
カメラ位置・回転・target・焦点距離・キーフレームはCamera Directiveと動画生成タスクへ引き継がれます。
モード判定、変更、プレビュー完成、承認は`_ui/audit.jsonl`へ記録されます。

---

## UI — HIGSGEN Studio

```bash
node ui/server.mjs   # → http://localhost:4649
```

FinalCut 風のノンリニア編集レイアウトです。

```
┌──────────────┬─────────────────────┬──────────────────┐
│ ライブラリ     │ プレビュー            │ AI アクティビティ  │
│              │                     │                  │
│ 完成動画       │  ▶ 選択した素材/      │ ・現在の作業状態    │
│ クリップ       │    ドキュメント/      │ ・ワークフロー図    │
│ キャラシート    │    生成履歴          │  （アニメーション） │
│ フレーム/音声   │                     │ ・承認ゲート       │
│ 各種ドキュメント │                     │ ・パイプライン実行  │
│              │                     │ ・AI 活動履歴      │
├──────────────┴─────────────────────┴──────────────────┤
│ タイムライン（絵コンテから自動構成）                       │
│ [Cut 1·4s][Cut 2·5s][Cut 3·5s][Cut 4·5s][Cut 5·6s]... │
│ V1 映像 / A1 セリフ / 音声ベッド                          │
└────────────────────────────────────────────────────────┘
```

### Marketing

商品画像、商品名、訴求、媒体、広告フォーマット、動画尺、出演者を入力すると、複数の広告案を作ります。
登録済みアバターを選択した場合は同じCastを制作案件へ引き継ぎます。「新規作成」は入力中の素材と設定を
クリアしますが、保存済みキャンペーンは残します。不要なキャンペーンはカードから削除できます。

Marketing案件は設定尺の中でカット割りし、4秒ごとの別動画には分割しません。動画生成時は
`assets/frames/cut-01.png`を開始フレーム、商品原画像を独立した商品参照として渡します。
どちらかが欠けている場合は、見積りや課金生成の前に停止します。

### Growth

TikTokまたはYouTube ShortsのCSVを読み込み、再生数、完視聴率、エンゲージメント、フォロワー増加、
最適尺を正規化して比較します。分析結果から、次に制作する7本の企画と検証指標を作成できます。

### 監督モード

新規作成後は監督モードを開き、企画 → ストーリー → キャラクター → ビジュアル設計を順番に確認します。
各ステップを承認すると次の成果物だけをAIが自動作成して確認待ちで停止します。差し戻し内容を入力すると
同じステップを再作成し、4段階すべての承認後にだけ動画生成を開始できます。右上の「編集画面に戻る」で
いつでも通常の編集ワークスペースへ戻れます。

新規作成時に登場キャラクターを最大8人まで追加し、名前・役割・人物像・外見・関係性を設定できます。
指定した全員についてCodexが個別に設計し、キャラクターシートと承認カードを1人ずつ作成します。
全員が承認されるまで絵コンテおよび動画生成には進みません。

絵コンテは新規作成時に **文字のみ / 画像のみ / 文字＋画像** を選べます。画像形式では Codex が
各カットを`assets/frames/cut-NN.png`へ個別保存し、確認用の`storyboard-sheet.png`も作成します。
Marketingでは`cut-01.png`が後工程の開始画像になるため、個別フレームまで揃うまでは承認できません。

ビジュアル設計をAutoまたはHiggsfield for Blenderにすると、該当案件では監督モードの4段階目が
Blenderプレビズになります。`.blend`へのリンク、viewport/playblast、ブロッキング、焦点距離、
カメラ位置・回転を同じ承認ゲートで確認できます。編集画面のCinemaパネルからモード変更もできます。

AI workerの実行中は、ヘッダーと対象ステップに「AI動作中」、開始時刻、経過時間、ジョブIDを表示します。
3.5秒ごとに状態を更新するため、処理中に再実行ボタンを押す必要はありません。

### 歌唱MV

新規作成または既存案件のMV設定から、完成音源、歌手画像、衣装、舞台、映像方針を登録します。
長尺曲は30秒以下の連続区間へ分け、ボーカルステムで専用リップシンクを行います。区間動画の音声は
破棄し、最後にマスター音源を0秒から1回だけ合成します。

### 編集モード

- **左**: メディア / シーン / キャラクター / プロンプト付き生成履歴
- **中央**: 動画・画像・ドキュメントビューア、セーフゾーン、グリッド、タイムコード
- **右**: `Inspector / AI Director / Review / Cinema`
- **下**: シーンネイティブな Magnetic Timeline（V1 / A1 / A2）
- **最下部**: 「シーン3を2秒延長」のように指示できる AI コマンドバー

絵コンテは `timeline.json v2` の独立したシーンへ自動変換されます。元動画を変更しない非破壊編集で、
既存の `edits.json` も初回読込時に自動移行します。

| 機能 | 内容 |
|------|------|
| **シーン長調整** | 境界ドラッグ / 数値指定、リップル、ロール、全体尺固定。延長量から補間・AI延長・再生成を自動判定 |
| **編集ツール** | Select / Ripple / Roll / Blade / Slip、スナップ、マーカー、Undo / Redo |
| **Transform** | 位置・スケール・回転・不透明度、上下左右クロップ |
| **素材ライブラリ** | 背景画像・アイテム画像・既存動画をファイルから読み込み、シーン単位で割り当て |
| **参照演出** | 背景参照、使用アイテム、キャラクターがどう使うかをAI再生成プロンプトへ自動添付 |
| **オーディオ** | 波形、音量、パン、Fade In/Out、ミュート、独立トラック化、AIステム分離依頼 |
| **トランジション** | Cut / Dissolve / Fade / Wipe と長さ指定 |
| **AI編集** | シーン延長・再生成・連続性検査・ステム分離・リフレーム・セリフ再生成を耐久workerで自動実行 |
| **Cinema Control** | 最大60秒/4K、Montage Pacing、カメラ/レンズ、Continuity Locks、共有Cast/Location、ショット別モデル |
| **生成実行コンソール** | 承認状態、全ショットの実測見積り、生成/統合進捗、使用プロンプト、過去実行、超過承認・キャンセルを表示 |
| **書き出し** | 複数の既存動画を混在でき、解像度・音声有無を正規化して `out/<slug>_edit.mp4` を生成 |

AI編集依頼は `_ui/ai-requests.json` とProduction Graphのジョブに記録され、Claude workerが
自動起動します。生成系編集は`estimate_video_cost`による実測と承認ゲートを必須とし、上限超過時は画面で明示承認するまで
停止します。成果物の実在・job_id・台帳をサーバーが検証してから対象シーンへ反映します。

---

## パイプライン

```
ユーザーの依頼
   │
Phase 0  企画（Claude / UI）        → brief.md       エンジン(=尺)・スタイル・アスペクト比
Phase 1  ストーリー（Claude）        → story.md       ログライン・あらすじ・シーン構成
Phase 2  キャラクター（Codex/Image2）→ characters.md  設計書 + ローカルキャラシート ⟹ 【承認ゲート】
Phase 3  ビジュアル設計               → Storyboard または Higgsfield for Blenderプレビズ ⟹ 【承認ゲート】
Phase 4  ショットプロンプト（Claude） → shotlist.md + cinema-plan.json
Phase 5  生成（Higgsfield MCP）      → assets/clips/  1回生成またはショット別生成
Phase 6  編集（タイムライン UI / ffmpeg）→ out/         ショット統合・音声合成・カット調整・QA
```

### 安全装置

| 仕組み | 内容 |
|--------|------|
| **承認ゲート** | 全キャラクター + Storyboard/Blenderプレビズが承認されるまで、PreToolUse フックが `generate_video` を exit 2 でブロック（互換性のため承認スコープ名は`storyboard`） |
| **静止画生成ガード** | PreToolUse フックがHiggsfieldの `generate_image` を常時ブロック。静止画はCodex CLI + `gpt-image-2`でローカル生成 |
| **クレジットガード** | 生成前に必ず `estimate_video_cost` で実測見積り。プロジェクト上限を超える場合はユーザー確認が必須 |
| **生成台帳** | `ledger.md`（人間可読）と `ledger.json`（UI 用・プロンプト全文）に全ジョブを記録 |
| **キャラ一貫性** | カノニカル記述ブロックを全プロンプトで一字一句再利用 + キャラシートを canonical role `image` で参照 |
| **商品一貫性** | 承認済み絵コンテの先頭フレームを開始画像、商品原画像を独立した参照画像として生成タスクに固定 |
| **検証の徹底** | 生成物は URL/ファイルを実際に確認してから完了報告 |
| **耐久実行** | 生成タスクを永続保存し、再起動時に中断タスクを再キュー。job_id・台帳・ローカル動画が揃わない完了報告を拒否 |

---

## セットアップ

### 必要なもの

- **Node.js 18+** — UI サーバーと公式Higgsfield CLI/MCPクライアント
- **Claude Code** — パイプラインの実行環境
- **Higgsfieldアカウント** — Studioのログインボタンから公式OAuthで接続（クレジット残高が必要）
- **Blender 4.2〜5.1 + Higgsfield for Blenderアドオン** — Blenderプレビズ経路を使う場合のみ
- **Codex CLI**（`codex`）— キャラクターと絵コンテの画像生成に必要
- **ffmpeg / ffprobe** — タイムライン編集・書き出し・音声分離に使用

### 起動

```bash
git clone https://github.com/CatwalkTK/HigsGenSutudio.git
cd HigsGenSutudio
npm install
npm start                 # → http://localhost:4649
```

macOSでは [start-higsgen.command](start-higsgen.command) をダブルクリックして起動し、
[stop-higsgen.command](stop-higsgen.command) で安全に停止できます。初回は生成実行コンソールの
「Higgsfieldにログイン」でOAuthを完了し、必要なら請求ワークスペースを選択してください。
Blenderプレビズを使う場合はBlenderと公式アドオンを起動し、`.mcp.json`または`.codex/config.toml`の
`HiggsfieldBridge`接続を有効にしてください。通常の`Higgsfield`接続はPhase 5の動画生成用で別物です。

### 制作コントロールプレーン

現行の `projects/<slug>` 形式を保ったまま、起動時に次の Production Graph へ冪等同期します。

```
Organization → Workspace → Production → Sequence → Scene → Shot → Take
                                      └→ Assets / Approvals / Durable Jobs
```

ローカル開発では `state/platform.json` を原子的に保存するため追加セットアップは不要です。
PostgreSQL を利用する場合は `npm install` 後に `DATABASE_URL` を設定してください。サーバーが
`db/migrations/` 相当の状態テーブルと分析投影テーブルを初期化し、同じデータ契約で動作します。

```bash
npm run platform:migrate  # 既存 projects/ を明示的に再同期
npm test                  # Graph / RBAC / Job / Adapter / 移行テスト
```

P2では、全承認後に生成実行コンソールから耐久実行を作成します。内蔵Higgsfield MCP workerが
全タスクの`estimate_video_cost`を実測し、上限内ならショットを順次生成します。上限超過時は画面で明示承認するまで
停止します。全ショットがjob_id・台帳証跡・ローカル動画付きで完了すると、内蔵FFmpeg workerが
Phase 6を自動実行し、音声有無と解像度を正規化して`out/<slug>_cinema.mp4`へ統合します。

P3では、AI延長・再生成・連続性検査・ステム分離・AIリフレーム・セリフ再生成を
`queued → running → needs-approval / completed`の耐久ジョブとして自動実行します。Studio再起動時は
未完了依頼を再キューし、検証済み成果物だけをタイムラインへ自動反映します。

主なAPIは `/api/platform/status`、`/api/platform/organizations`、
`/api/platform/productions/:id/graph`、`/api/platform/jobs`、
`/api/platform/model-adapters`、`/api/platform/organizations/:id/analytics`、
`/api/platform/productions/:id/cinema-plan`、
`/api/platform/productions/:id/cinema-executions`、`/api/platform/execution-tasks/claim` です。
ローカルでは `local-user` がOwnerとして自動作成され、
本番では検証済みOIDC Bearer token、または共有シークレットで保護した信頼済みプロキシ認証を使用します。
ロールは Owner / Admin / Producer /
Director / Editor / Reviewer / Viewer の7段階です。

### 本番デプロイ

開発時は `HIGSGEN_AUTH_MODE=local`（既定）です。本番の既定は `oidc` で、設定不足のまま起動すると
安全側に失敗します。ブラウザーUIはファイル配信にも同一認証が必要なため、SSO対応リバースプロキシを
使う場合は `trusted-proxy`、APIクライアントがBearer tokenを直接送る場合は `oidc` を選びます。

| モード | 必須設定 |
|--------|----------|
| `oidc` | `HIGSGEN_OIDC_ISSUER`, `HIGSGEN_OIDC_AUDIENCE`（任意: `HIGSGEN_OIDC_JWKS_URI`, `HIGSGEN_OIDC_USER_CLAIM`） |
| `trusted-proxy` | `HIGSGEN_PROXY_SHARED_SECRET`。プロキシは外部入力の `x-higsgen-*` を除去してからユーザーIDとシークレットを付与する。状態変更リクエストは `X-HIGSGEN-CSRF: 1` も必須 |
| worker | `HIGSGEN_SERVICE_TOKEN`（任意: `HIGSGEN_SERVICE_USER_ID`。該当ユーザーへのRBAC付与が必要） |

S3互換ストレージは以下を設定すると有効になります。アップロードはAWS SigV4署名付きPUT URLで行い、
完了APIがオブジェクトの実在と宣言サイズを確認するまで成果物を利用可能にしません。

```bash
HIGSGEN_S3_ENDPOINT=https://s3.example.com
HIGSGEN_S3_REGION=ap-northeast-1
HIGSGEN_S3_BUCKET=higsgen-media
HIGSGEN_S3_ACCESS_KEY_ID=...
HIGSGEN_S3_SECRET_ACCESS_KEY=...
# AWS S3のvirtual-host形式では false。MinIO等は既定のtrue
HIGSGEN_S3_FORCE_PATH_STYLE=true
```

PostgreSQL利用時はOrganization / Workspace / Production / Asset / Job / Executionを
`higsgen_analytics_*` テーブルへ同一トランザクションで投影します。組織単位の集計は
`GET /api/platform/organizations/:id/analytics` から取得できます。

CIではNode構文・空白、全テスト、PostgreSQL実接続、FFmpeg、Chromium E2Eを検証します。
ローカルで同じ検証を行うコマンドは `npm run check`、`npm test`、`npm run test:e2e` です。

---

## 使い方

### 方法 1: UI から（推奨）

1. `npm start`で http://localhost:4649 を開き、Higgsfieldにログインする
2. Marketingの「新規作成」で商品、訴求、尺、出演者を設定し、広告案を制作案件にする
3. 監督モードで企画、ストーリー、キャラクター、Storyboard/Blenderプレビズを順に確認・承認する
4. 生成実行コンソールで見積りとクレジット上限を確認し、Higgsfield生成を開始する
5. タイムラインで編集し、完成動画を書き出す

### 方法 2: Claude Code に直接依頼

このフォルダで Claude Code を起動し、作りたい動画を伝えるだけ:

```
猫の宇宙飛行士が月でラーメン屋を開くアニメを Seedance 2.5 で作って
```

`/higsgen` スキルが起動し、企画 → ストーリー → キャラクター → ビジュアル設計 → 生成 → 編集の順に進みます。

プロジェクトの雛形だけ作る場合:

```bash
scripts/new-project.sh <slug>
```

---

## ディレクトリ構成

```
HigsGenSutudio/
├── README.md / README.en.md / README.fr.md
├── CLAUDE.md                        # Claude Code 向けプロジェクト規約
├── AGENTS.md                        # Codex CLI 向けプロジェクト規約
├── .claude/
│   ├── skills/higsgen/              # パイプライン本体（スキル）
│   │   ├── SKILL.md                 # フェーズ一覧・絶対ルール
│   │   ├── references/              # フェーズ詳細・Codex 委譲・MCP ハンドオフ
│   │   └── templates/               # 成果物テンプレート・Codex プロンプト
│   ├── hooks/gate-video.sh          # 承認ゲート（動画生成のブロック）
│   ├── settings.json                # フック設定
│   └── launch.json                  # UI 起動設定
├── .agents/ .codex/                 # Codex CLI 側のスキル・フックのミラー
├── scripts/
│   ├── new-project.sh               # プロジェクト雛形生成
│   ├── create-mv-plan.mjs           # 歌唱MVの連続区間計画生成
│   └── gate-phase5.sh               # 承認検証 → 通行証発行
├── platform/                       # 永続化、worker、Higgsfield実行、Marketing/Growth/MV
├── ui/
│   ├── server.mjs                   # UI / API サーバー（Node 18+）
│   └── public/                      # SPA（ライブラリ / プレビュー / AI パネル / タイムライン）
└── projects/<slug>/                 # 動画プロジェクト（1 本 = 1 フォルダ・git 管理外）
    ├── brief.md story.md characters.md storyboard.md shotlist.md
    ├── blender-plan.json            # Blender経路の正本（3Dシーン・カメラ・ブロッキング）
    ├── ledger.md / ledger.json      # 生成台帳（job_id・クレジット・プロンプト全文）
    ├── approvals.json               # 承認状態（キャラクター・絵コンテ）
    ├── timeline.json                # Studio 2 非破壊タイムライン（シーン・Transform・音声・履歴）
    ├── edits.json                   # 旧タイムライン形式（初回読込時に timeline.json へ移行）
    ├── meta.json                    # UI 用メタ情報
    ├── _ui/visual-planning.json / audit.jsonl
    ├── assets/{characters,frames,blender-previs,clips,backgrounds,props,videos,audio}/
    └── out/                         # 完成動画
```

---

## ライセンス

MIT
