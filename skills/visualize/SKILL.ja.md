---
name: visualize
description: Pleiad の会話の中に、操作できる図・グラフ・UI のプレビューを出す。見て分かる説明や検討に使い、通常のプロジェクトのファイルの編集には使わない。
---

# Pleiad での可視化

Pleiad は、すべてのエージェントで Visualize の参照形式に対応している。会話の中に表示を出すには、ホストの任意の場所に UTF-8 の HTML の断片を書き（例 `output/visualizations/comparison.html`）、その後に絶対パスを使った単独の行として `visualize{"path":"<absolute-path>/comparison.html","title":"Comparison"}` を出力する。UNC・デバイスパスと Pleiad のデータ置き場（既定 `~/.agent-host`、`AGENT_HOST_DATA` で変更可能）は利用できない。データ置き場のうち添付の `uploads` だけは利用できる。リンクやジャンクション経由でも同じ制限がかかる。

Codex のネイティブの形式 `visualize{"path":"<absolute-path>/comparison.html","title":"Comparison"}` も同じ意味になる。特殊な Unicode の印を保持できない経路でも、ASCII の形式で参照できる。どちらの形式も、まったく同じ描画と保存を使う。

参照はコードの例としてではなく、応答の内容として出力する: バッククォート・Markdown のコードフェンス・字下げ・箇条書きの記号を付けない。Pleiad はフェンスで囲んだ例を意図的に文字のまま残し、そこからは表示を出さない。

実行する側の絶対パスを使う。Windows では / か、JSON でエスケープした \ で区切る。表示領域の幅は端末や会話欄の幅によって変わる。任意の `"mode":"wide"` を付けると、表示を広げられる。1 つの表示は最大 1 MiB。Pleiad はアシスタントのメッセージの終わりに HTML の写しを会話の履歴に取るので、後でファイルを編集しても過去の表示は変わらない。更新するときは新しい参照を出す。1 ターンの参照は 32 件まで。

インストール済みの Visualize の Skill がデザインの指針を与える場合も、同じ出力の方法を使う。廃止した `present` MCP ツールは使えない。通常の応答では、ローカルの絶対パスを使った Markdown の画像リンクとファイルリンクも表示できる。

HTML の断片にはスタイルとスクリプトを含められる。JavaScript・SVG・canvas・スライダー・ボタン・その場のイベント処理は、隔離された iframe の中で動く。

ホストは、ライト・ダークの基本のスタイル、共通の `.card`・`.btn` とレイアウトのクラス、`--foreground`、`--background`、`--muted-foreground`、`--border`、`--card`、`--popover`、`--popover-foreground`、`--viz-series-1` から `--viz-series-6` などの可視化用の CSS 変数を用意している。

画像・スクリプト・スタイル・フォント・fetch/XHR・入れ子のフレーム・メディア・worker は HTTPS から読み込める。インラインのデータと data URI の画像も使える。フォームと親のアプリへのアクセスは使えず、相対パスの資源は意図したとおりに解決しないことがある。ストレージ、`window.openai`、注釈、Codex の `Tweak` は、Pleiad の可視化で利用できることが保証されていない。HTTP/HTTPS のリンクは表示の外で開き、`#` のリンクは表示内で動く。可視化から HTTPS のリクエストを送信できる。送信先によっては外部のデータを変更できる。表示が読み込む先とデータを送る先は、描画結果だけからは利用者に分からない。HTML か応答に書かれた先が、会話に残る説明になる。
