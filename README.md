# 🎬 HIGSGEN Studio Enterprise

**日本語** · [English](README.en.md) · [Français](README.fr.md)

一言のリクエストから、**キャラクターの一貫性を保ったストーリー動画**（アニメ・実写・3D）を制作する、
Claude Code + Codex CLI + Higgsfield MCP のマルチエージェント・パイプライン。
FinalCut 風のビデオ編集 UI と、AI の作業内容を可視化するパネルを備えています。

> [!IMPORTANT]
> **Higgsfieldを新規契約・登録する場合は、必ず[こちらの専用リンク](https://higgsfield.ai?fpr=takafumi44)からお申し込みください。**

```
「20代女性の沖縄一人旅をセリフ入りでビデオ化して」
        ↓
企画 → ストーリー → キャラクター設計 → 絵コンテ → プロンプト → 生成 → 編集
        ↓
30秒のショートフィルム（キャラの外見が全ショットで一貫、セリフ音声つき）
```

---

## 特徴

- **役割分担されたマルチエージェント**: Claude が監督・脚本、Codex がキャラ設計・絵コンテ、
  Higgsfield が画像・動画生成を担当
- **キャラクターの一貫性**: 英語カノニカル記述ブロック + キャラシート画像の参照渡しで、
  全ショットで同じ顔・同じ衣装を維持
- **人間による承認ゲート**: キャラクターと絵コンテがユーザー承認されるまで、
  動画生成をフックで**物理的にブロック**
- **クレジットガード**: 生成前に必ず見積り。上限超過時はユーザー確認を必須化
- **完全な監査証跡**: 全生成ジョブの job_id・モデル・**プロンプト全文**・消費クレジットを記録
- **アニメも実写も**: アニメ / 実写（フォトリアル）/ 3D スタイライズドをブリーフで選択

---

## 役割分担

| 役割 | 担当 | やること |
|------|------|---------|
| 監督・脚本家・アニメーター指示 | **Claude Code** | 企画、ストーリー執筆、生成プロンプト作成、全体統括・検証 |
| キャラクターデザイナー・絵コンテアーティスト | **Codex CLI** | キャラクター設計書、絵コンテ（カット割り）の作成 |
| 生成エンジン | **Higgsfield MCP** | キャラシート画像、動画クリップ、BGM/ナレーションの生成 |

AI アニメ制作サービス **OiiOii** のマルチエージェント制作フローを参考にしています。
OiiOii はアニメ特化ですが、HIGSGEN は実写・3D にも対応します。

| 製作エージェント | HIGSGEN での担当 |
|---------------------|-----------------|
| 🎨 アートディレクター | Claude（Phase 0 企画 / スタイル決定） |
| 📝 脚本家 | Claude（Phase 1 ストーリー） |
| 🧑‍🎨 キャラクターデザイナー | Codex 設計 → Higgsfield キャラシート生成（Phase 2） |
| 🎬 シーン制作者（絵コンテ） | Codex（Phase 3） |
| 🎥 アニメーター | Claude プロンプト → Higgsfield 生成（Phase 4-5） |
| 🎵 サウンドエンジニア | Higgsfield 音声生成（Phase 5） |
| ✂️ エディター | Claude + ffmpeg / タイムライン UI（Phase 6） |
| キャラクターアセット管理 | カノニカル記述ブロック + キャラシートの参照渡し |

---

## 動画エンジン

動画は、短尺を1回で作る **Single Generation** と、最大60秒をショット別に制作する
**Cinema Production** を切り替えられます。後者は最大4Kの納品キャンバス、Montage Pacing、
Camera Grammar、共有Cast/Location、ショット別Model Adapterに対応します。

| エンジン | Higgsfield model | 尺 | 解像度 | 音声 | 目安コスト |
|---------|------------------|-----|--------|------|-----------|
| **Seedance 2.0** | `seedance_2_0` | 15 秒 | 〜4K | ネイティブ生成 | 約 67.5 cr |
| **Seedance 2.5** | `seedance_2_5` | 30 秒 | 〜720p | ネイティブ生成 | 約 195 cr |
| **MiniMax H3** | `minimax_h3` | 15 秒 | 2K | 別撮り合成 | 約 60 cr |
| **おまかせ** | 自動解決 | 15 秒 | — | セリフあり→Seedance 2.0 / なし→MiniMax H3 | 60〜67.5 cr |

**おまかせモード**は、セリフの有無でエンジンを自動選択します（セリフあり＝ネイティブ音声を
持つ Seedance 2.0、セリフなし＝2K 高精細で最安の MiniMax H3）。ストーリー執筆でセリフの
有無が変わった場合は、Claude が同じルールで再判定します。

Cinema Productionでは各ショットの尺がモデル上限を超える場合に複数セグメントへ分割します。
画面の概算は制作計画用であり、実生成前には全セグメントを `get_cost: true` で再見積りします。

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

### 監督モード
新規作成後は監督モードを開き、企画 → ストーリー → キャラクター → 絵コンテを順番に確認します。
各ステップを承認すると次の成果物だけをAIが自動作成して確認待ちで停止します。差し戻し内容を入力すると
同じステップを再作成し、4段階すべての承認後にだけ動画生成を開始できます。右上の「編集画面に戻る」で
いつでも通常の編集ワークスペースへ戻れます。

新規作成時に登場キャラクターを最大8人まで追加し、名前・役割・人物像・外見・関係性を設定できます。
指定した全員についてCodexが個別に設計し、キャラクターシートと承認カードを1人ずつ作成します。
全員が承認されるまで絵コンテおよび動画生成には進みません。

絵コンテは新規作成時に **文字のみ / 画像のみ / 文字＋画像** を選べます。画像形式では Codex が
各カットの背景・人物配置・ポーズ・カメラ構図を描いた全シーン1枚の絵コンテシートを作成し、
監督画面で拡大確認できます。選択した画像が揃うまで絵コンテ承認と動画生成には進めません。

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
自動起動します。生成系編集は実測`get_cost`と承認ゲートを必須とし、上限超過時は画面で明示承認するまで
停止します。成果物の実在・job_id・台帳をサーバーが検証してから対象シーンへ反映します。

---

## パイプライン

```
ユーザーの依頼
   │
Phase 0  企画（Claude / UI）        → brief.md       エンジン(=尺)・スタイル・アスペクト比
Phase 1  ストーリー（Claude）        → story.md       ログライン・あらすじ・シーン構成
Phase 2  キャラクター（Codex→HF）    → characters.md  設計書 + キャラシート画像 ⟹ 【承認ゲート】
Phase 3  絵コンテ（Codex）           → storyboard.md + 1枚絵コンテ画像（選択式）⟹ 【承認ゲート】
Phase 4  ショットプロンプト（Claude） → shotlist.md + cinema-plan.json
Phase 5  生成（Higgsfield MCP）      → assets/clips/  1回生成またはショット別生成
Phase 6  編集（タイムライン UI / ffmpeg）→ out/         ショット統合・音声合成・カット調整・QA
```

### 安全装置

| 仕組み | 内容 |
|--------|------|
| **承認ゲート** | 全キャラクター + 絵コンテが承認されるまで、PreToolUse フックが `generate_video` を exit 2 でブロック（`get_cost` の見積りだけは通過） |
| **クレジットガード** | 生成前に必ず `get_cost` で実測見積り。プロジェクト上限を超える場合はユーザー確認が必須 |
| **生成台帳** | `ledger.md`（人間可読）と `ledger.json`（UI 用・プロンプト全文）に全ジョブを記録 |
| **キャラ一貫性** | カノニカル記述ブロックを全プロンプトで一字一句再利用 + キャラシートを `image_references` で参照 |
| **検証の徹底** | 生成物は URL/ファイルを実際に確認してから完了報告 |
| **耐久実行** | 生成タスクを永続保存し、再起動時に中断タスクを再キュー。job_id・台帳・ローカル動画が揃わない完了報告を拒否 |

---

## セットアップ

### 必要なもの

- **Node.js 18+** — UI サーバー（外部依存パッケージなし）
- **Claude Code** — パイプラインの実行環境
- **Higgsfield MCP** — Claude Code に接続済みであること（クレジット残高が必要）
- **Codex CLI**（`codex`）— 任意。なくても動作（Claude が代行するフォールバックあり）
- **ffmpeg / ffprobe** — タイムライン編集・書き出し・音声分離に使用

### 起動

```bash
git clone https://github.com/CatwalkTK/HigsGenStudioEnterprise.git
cd HigsGenStudioEnterprise
node ui/server.mjs        # → http://localhost:4649
```

### Enterprise P0–P3 コントロールプレーン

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

P2では、全承認後に生成実行コンソールから耐久実行を作成します。Claude/Higgsfield workerが
全タスクの`get_cost`を実測し、上限内ならショットを順次生成します。上限超過時は画面で明示承認するまで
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

1. `node ui/server.mjs` で http://localhost:4649 を開く
2. 「＋新規」でプロジェクト作成（作りたい動画・エンジン・スタイル・セリフ有無を入力）
3. 表示される指示文をコピーして Claude Code に貼り付け → パイプラインが Phase 1 から走る
4. キャラクター・絵コンテが生成されたら UI で**承認**（または修正点を書いて差し戻し）
5. 全承認後、動画生成 → タイムラインで編集 → 書き出し

### 方法 2: Claude Code に直接依頼

このフォルダで Claude Code を起動し、作りたい動画を伝えるだけ:

```
猫の宇宙飛行士が月でラーメン屋を開くアニメを Seedance 2.5 で作って
```

`/higsgen` スキルが起動し、企画 → ストーリー → キャラクター → 絵コンテ → 生成 → 編集の順に進みます。

プロジェクトの雛形だけ作る場合:

```bash
scripts/new-project.sh <slug>
```

---

## ディレクトリ構成

```
HigsGenStudioEnterprise/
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
│   └── gate-phase5.sh               # 承認検証 → 通行証発行
├── ui/
│   ├── server.mjs                   # UI サーバー（依存なし・Node 18+）
│   └── public/                      # SPA（ライブラリ / プレビュー / AI パネル / タイムライン）
└── projects/<slug>/                 # 動画プロジェクト（1 本 = 1 フォルダ・git 管理外）
    ├── brief.md story.md characters.md storyboard.md shotlist.md
    ├── ledger.md / ledger.json      # 生成台帳（job_id・クレジット・プロンプト全文）
    ├── approvals.json               # 承認状態（キャラクター・絵コンテ）
    ├── timeline.json                # Studio 2 非破壊タイムライン（シーン・Transform・音声・履歴）
    ├── edits.json                   # 旧タイムライン形式（初回読込時に timeline.json へ移行）
    ├── meta.json                    # UI 用メタ情報
    ├── assets/{characters,frames,clips,backgrounds,props,videos,audio}/
    └── out/                         # 完成動画
```

---

## ライセンス

MIT
