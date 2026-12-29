# 開発中の確かめ方

テスト・画面・デスクトップ版を手元で確かめる最短の手順と、実データを守る条件。作業の規則は `AGENTS.md`、画面の仕様は `docs/specs/`、配布は `docs/desktop-releases.md` を参照する。ここには、コマンドや試験の利用方法のうち、ソースや試験名からは分かりにくい安全条件だけを残す。

## テスト

### 基本

- Node.js 22.16.0 で `npm ci` を実行する。開発中は `npm run watch:web` で初回生成が終わってから別のシェルで `npm run dev:web` を起動する。
- `node tests/run.mjs <名前>` で関係する試験を絞る。実サービスを使う `npm run test:e2e` は接続を検証するときに限る。
- 手元で全件・`--shard`・重い組み合わせを流すときは、ランナーが `scripts/heavy-lock.mjs` の枠を取って並列数を抑える。待っている間はほかの重い処理を重ねない。意図的に外すときだけ `--no-lock` を使う。
- 試験ごとに一時のデータ置き場を使う。会話から引き継ぐ環境変数は `tests/lib/inherited-env.mjs` で確認し、試験用の実行ファイルを指定する変数を追加するときは理由を残す。
- `tests/browser` の単独試験を増やしたら `tests/browser-ci.json` に登録し、`node tests/lint-browser-ci.mjs` で登録漏れを確かめる。固定 Chromium は Playwright の本体を入れ、Linux CI では `.github/actions/install-chromium` を使う。`--with-deps` 全件インストールを既定にしない。
- 画面の性能比較は `npm run compare:web`。基準版と現在版を交互に測り、揺れを測り直しで確認する。判定だけの再集計は `--judge`。性能を測るときはほかの試験・ビルドと重ねない。

### CI でだけ落ちる試験

- まず落ちた suite を単独で流し直す。手元で再現しない CI 依存の揺れは、テスト対象と busy loop を少数のコアに固定する（Windows では `ProcessorAffinity`）か、WSL の Linux 版 Node で負荷をかけて繰り返す。負荷を上げすぎて CI に無い失敗まで出さない。
- 試験中に別の会話が作業場所を作っても、作業場所の増加を検出する試験は失敗する。該当する試験だけを再実行し、前後の `git worktree list` を比較する。他の会話の作業場所は消さない。
- 決め打ちの待ち時間・pid の使い回し・書き途中のファイルを読む競合を疑う。入力ファイルは別名に書いてから rename し、プロセスの終了は確かめた対象だけを待つ。
- 全件のログを繰り返し grep しない。待つ前の行数を記録し、新しい行だけを見る。

### 実際のエージェントに指示や設定が届くか確かめる

実際のコマンドラインツール（CLI）とログイン済みのアカウントを使い、選んだエージェントごとに1回送信する。自動検査では実行しない。

```powershell
npm run test:delivery                 # 対応しているエージェントを順に
npm run test:delivery -- claude devin # 選ぶ
```

この入口は、指示の到達・`pleiad_control`・秘密情報の有無・モデル一覧・既定モデルでの実行を見る。秘密情報の値は読ませず、有る無しだけを答えさせる。データ置き場と作業場所は一時ディレクトリ、モードは Bypass。CLI が無い・ログインしていないエージェントは `SKIP` になる。

## ブラウザーで画面を確かめる

- 画面の操作には `agent-browser`、無ければ `playwright-cli` を使う。OS のキー入力で前面のアプリを操作しない。PowerShell で `@e1` のような参照はシングルクォートで囲む。
- `playwright-cli` は `file:` を開けない。モックは `python -m http.server --bind 127.0.0.1` などでローカル HTTP から開く。日本語を含む HTML 断片には `<meta charset="utf-8">` を置く。
- 画面の撮影やクリックが要素に当たらないときは、DOM から対象を探して `click()` する・ページ全体ではなく要素や拡大した viewport を撮る。撮影だけのために実データや実画面に触れない。
- 画像の貼り付けを試すには `fake` だけで起動し、`PLEIAD_TEST_IMAGE_IMPORT_ORIGIN` を試験用の `http://127.0.0.1:<ポート>` に限定する。PDF は実際のブラウザーで描画とページ移動も見る。

## fake で画面を出す

LLM を呼ばずに画面を見るときは、実データと分離して 試験用の `fake` を使う。次は Bash の例。`testDir` には空の一時ディレクトリの絶対パスを設定し、ポートが空いていることを確かめる。

```sh
PLEIAD_BACKENDS=fake PLEIAD_DATA="${testDir:?}" PLEIAD_PORT=7499 node core/server.mjs
```

- 起動ログのトークン付き URL は共有しない。OS が日本語でなければ `PLEIAD_LOCALE=ja` を付ける。新しい置き場では最初の案内と Fake のログインが出るので、ログインして案内を閉じ、送信前に試験用の作業場所を指定する。
- fake の応答は速いので、処理中の表示を見るときはブラウザー側で対象の送信だけを遅らせる。fake では作れない状態（bot・承認待ち・走っているターンなど）は、WebSocket の応答を包むか、DB に種を書いて作る。
- ツールの表示は `tests/browser/tools-display.cjs`、委譲は `tools-delegation.cjs`、背景のコマンドは `tools-background.cjs` と `tests/browser/claude-background-output.mjs` を使う。いずれも fake と一時データで行う。
- fake のサーバーを止めるときは、起動ログのポートや PID で、自分が立てた対象だけを止める。ポート番号だけを頼りに別の作業のサーバーを止めない。

## 重さと動きを測る

直す前に、詰まっている 1 か所を測って特定する。

- 本番ホストの計測を許可された場合に限り、CPU プロファイルを `pleiad app cpu-profile --seconds 60 --json`、または `pleiad_control` の `app.cpuProfile` で採取する。採取は同時に 1 本。結果は同じホストプロセスで照会し、データ置き場の `diagnostics/cpu-profiles/` に残る。
- 実データの利用を許可された場合に限り、写しを `node scripts/copy-data-dir.mjs <temporary/ の下の写し先> [--light] [--keep-tasks]` で作る。手でフォルダーをコピーしない。動いているサーバーの DB を直接コピーすると WAL の分が欠けることがある。
- コピー元は `PLEIAD_DATA` の指定先か既定の `~/.pleiad`。移行待ちでは旧保存先を使うため、対象を確認し、必要なら `--source <元>` を指定する。
- 写しには `remote/`・秘密を含むファイル・`control.json`・worktree の台帳を入れない。入れると、写しのサーバーが本物の中継へ接続したり、本物の worktree を片付けたりする。写しの委譲タスクは既定で空にし、`--keep-tasks` を付けたときは起動前に写しのデータベースだけで通知の `pending`・`delivering` を `sent` にし、エージェントの実行ファイルを無効にする。
- 写しを使い終えたら消す。写しのサーバーは本番と同じポート・鍵・データ置き場を使わない。
- 画面の操作時間は Playwright の CDP（CPU 制限・`Profiler`・`Performance.getMetrics`）で測る。スクロール・開く時間・アニメーションは、変更前後を同じ条件で測る。

## デスクトップ版（Electron）

- Electron の実機確認は、一時の `userData`・一時のデータ置き場・`PLEIAD_BACKENDS=fake` を指定した小さな入口から `desktop/main.cjs` を起動し、本物のデータとインストール版に触れない。起動したプロセスは必ず上限付きで待ち、確認後に自分が立てたものだけを止める。
- 画面が落ちた後の復帰は `tests/desktop/renderer-crash-smoke.cjs`、更新の切り替えは `node tests/run.mjs desktop-switch --jobs 1`、別のホストのページが別窓に読み込まれることは `node tests/desktop/host-page-window.mjs`、右パネルに埋め込んだ別のホストのページが手元の Cookie・ほかのホスト・主の窓に届かないことは `node tests/browser/host-page-origin.mjs` と `node tests/desktop/host-page-origin.mjs` で確かめる（Electron の 2 本は窓を人の画面に出さず、それぞれ約 20 秒）。更新ロック、旧サーバーの通常停止、実行中の子を残した新サーバーの起動、失敗時の旧版復旧を見る。
- Windows でインストーラーを使う更新試験は `scripts/zero-downtime/stage1-7/` の `ZdTestPleiad`（`test.pleiad.zdtest`、`ZdTestPleiad.exe`、ポート 17420）で行う。`PLEIAD_DATA` と `PLEIAD_RUNTIME_DIR` は試験専用にし、導入先・設定（userData）・更新キャッシュも利用者の版と分ける。`tests/unit/zdtest-isolation.mjs` と `lib.mjs` の `assertIsolated` で分離を確認するまで実行しない。再起動後も試験用の設定を使うことを確かめる。
- 本体の窓を持たない確認用ハーネスでは `app.on('window-all-closed', () => {})` を付け、最後の窓を閉じてもプロセスが終わらないようにする。終了の記録は `app.quit()` の後ろではなく `exit` イベントで同期的に書く。
- 同梱の `agent-browser` や Chrome の確認は専用の User Data・専用の会話で行う。終わったら PID とデータ置き場で自分の試験用プロセスだけを片付ける。ほかの会話の常駐 Chrome や `ply-ab-*` をまとめて止めない。
- computer use は `PLEIAD_COMPUTER_DRIVER=fake` で確かめる。実画面の撮影・入力を伴う確認は、ユーザーの前面の窓を妨げない手順（skill `windows-app-testing`）に限る。

## 変更前のコードと比べる

変更が壊したのか元からかを分けるときは、`git archive HEAD` を一時ディレクトリへ展開し、別ポート・別のデータ置き場で同じ確認を行う。共有の git 状態に触れる `git stash` は使わない。`node_modules` をリンクで使ったときは、先にリンクだけを外してから一時ディレクトリを消す。
