# Resolve 編集引き継ぎ — 初期実装

HigsGenStudio の編集画面で「Resolveへ」を押すと、現在の編集内容を独立したパッケージとして保存します。元の timeline.json は変更しません。

## 操作

1. 編集画面で素材、使用範囲、順序、尺を調整します。
2. 「Resolveへ」で問題と確認事項を確認します。
3. 編集データ（manifest.json）と取り込みスクリプト（resolve-import.py）を同じフォルダへ保存します。確認レポートも保存できます。
4. そのフォルダで `python3 resolve-import.py manifest.json --check` を実行します。これはローカルファイルと編集指定の検査のみです。
5. 問題を解消し、Resolve Studio を起動して外部スクリプトを Local に設定した後、`python3 resolve-import.py manifest.json --apply --report import-result.json` を実行します。

実行先には専用の新しいプロジェクトを作成します。既存プロジェクトは置換しません。途中失敗した新規プロジェクトは残り、結果に名前と失敗段階を記録します。`--report` は既存ファイルを上書きしないため、再実行時は新しいレポート名を指定してください。

素材は元のローカルパスを参照し、パッケージに動画本体は含めません。取り込みスクリプトは macOS の通常の Scripting API 配置を検出します。別の配置では `RESOLVE_SCRIPT_API`（Scripting ディレクトリ）や公式 API の設定が必要です。

## 対応範囲

- 整数 24 / 25 / 30 / 50 / 60 fps。素材とタイムラインの fps・解像度が同一。
- 動画の順序、素材の in/out、配置フレーム、尺。
- 素材内の無音・モノラル・ステレオ音声とミュート。
- 元の timeline 全体のスナップショットと、端数フレームの丸めの記録。

リタイム、クロップ、変形、カラー、カット以外のトランジション、外部音声ミックス、字幕などは未対応です。検出した未対応編集は取り込みを止めます。マーカーは元データに保存しますが、この初期版では取り込みません。

Node 側のパッケージ検査はファイルの実在・拡張子・サイズまでです。実際のデコード可否、素材の fps・解像度・長さ・音声チャンネルは Resolve で読み込み時に確認します。配置後は映像・音声の数、位置、尺、元素材パスとトリム位置を読み戻します。映像の美しさ、音の聴感、演出の品質はこの検査では判定しません。

## 検証記録 — 2026-09-12

- `npm test`: 初回全体実行 137 成功、失敗 0、PostgreSQL 接続テスト 1 スキップ。
- `node --test ui/resolve-export.test.mjs`: 追加修正後 2 成功。権限、スナップショット保持、独立した書き出し、出力先境界を確認。
- `node --test test/resolve-edit.test.mjs`: 8 成功。
- `python3 test/resolve-import.test.py`: 12 成功。Resolve API は mock による契約テスト。
- `node e2e/resolve-smoke.mjs`: ブラウザで確認画面、ダウンロード、ダウンロードした JSON の Python オフライン検査、未対応編集の表示を確認。FFmpeg で作成した検査用動画を使用し、テストプロジェクトは終了時に削除。
- `npm run check`: JavaScript 62 ファイルの構文検査成功。この作業フォルダは Git checkout ではないため git diff 検査は対象外。
- **Resolve 実機での取り込み、再生、書き出しは未実施。** 通常のアプリ配置と Spotlight 検索で Resolve を発見できず、MCP の接続設定も行っていません。

確認画面: [resolve-review.png](../output/playwright/resolve-review.png)

## 次の開発

[設計方針](adr/0006-resolve-editor-foundation.md) に、素材理解 → 編集案比較 → 演出の再現 → 仕上がり検証の順序を記録しています。用途は未確定のため、生成 AI 素材のプロモーション映像を初期の想定としています。

まず Resolve Studio の実行環境で 3〜5 カットを取り込み、フレームと音声が期待どおりかを確認します。その後 davinci-resolve-mcp による対話実行を接続します。
