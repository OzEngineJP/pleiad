<!-- 手書きの断片（つなぎ方）。site/docs/scripts/generate.mjs が Copilot CLI のページへ差し込む。
     _ で始まる名前なので、このファイル自体はページになりません。 -->

## つなぎ方

1. GitHub Copilot CLI（`copilot`）をインストールします（[導入の案内](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli)）。
2. Pleiad の 設定 ›「エージェント設定」で、Copilot CLI の行の「状態を再確認」を押します。
3. 「接続先」を開き、「CLI のログイン」のカードの「ログインする」を押すと、端末で実行するコマンド（`copilot login`）が出ます。「コピー」して端末で実行し、画面の案内に沿って GitHub Copilot にログインします（gh CLI でログイン済みなら、そのログインも使われます）。
4. 終わると行が自動で「ログイン中」に切り替わります（およそ 10 分で時間切れになります）。

- ログアウトは、「接続先」の「CLI のログイン」のカードの「ログアウト」からできます（Copilot CLI が管理するログインだけを外します。gh CLI や環境変数のトークンは端末で外してください）。
- 待っているログインを止めたいときは「やめる」を押します。
