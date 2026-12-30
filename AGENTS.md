# 開発規則

このリポジトリの変更作業の標準手順。ユーザーの個別の指示を優先する。

## 足す前に

- 機能・コード・試験・文書・決定台帳・この文書のどれでも、足す前に「減らす・既存へ寄せる・共通化する」案を先に考える。機能の採否は `docs/decisions/stay-in-conversation.md` に従う。
- 遅さ・不安定さは、先に測ってボトルネックを特定してから直す（`docs/dev-verification.md`）。
- lint・試験で止められる決まりはここに書かず、機械で止める。止まったら失敗の文言に従う。

## 作業の流れ

- 始める前に `git status --short --branch` と `git worktree list` を見る。既存の未コミット変更・他のブランチと worktree には触れない（stash・破棄・上書きしない）。
- 最新の `main` から作業ごとにブランチと worktree を作る: `git worktree add -b fix/<作業名> <メインの作業ディレクトリ>/temporary/worktrees/<作業名> main`。実装・試験・コミットは worktree の中で行い、依頼に要る変更だけを、対象を明示してステージする。
- `node_modules` は worktree の中で `npm ci` する。ジャンクション・シンボリックリンクで本体や別の worktree の `node_modules` に張らない（リンクが 1 本でも残ったまま worktree を消すと、Windows の Git はリンク先の本体の中身まで消す）。electron-builder でパッケージを作るときも同じ。
- 検証が通ったらコミットする。手元の `main` は **origin/main に追いつかせるだけ**で、`main` へ直接 commit・merge・reset しない（`.githooks/reference-transaction` が断る）。取り込みは worktree のブランチを push して PR を出し、PR の速い検査が通ったら merge queue に入れる。入った後の完了確認は `node scripts/pr-wait.mjs <番号> --retry-invalid`（監視中に取り込み用コミットが無効になり、先端が同じで競合がなければ 1 回だけ再登録する。読み取りだけならオプションを外す）で行い、そのあと `main` で `git pull --ff-only`。直接 `HEAD:main` へは push せず、PR を使う。直前に `origin/main` が進んでいれば worktree に取り込んで検証し直す。意図の分からない競合はユーザーに聞く。push はユーザーに頼まれたときだけ。正式版は `docs/desktop-releases.md` の手順で `release/<版>` から出す。断られたら、決まりを回避する `PLEIAD_MAIN_UPDATE=1` を付けず、この手順に直す。
- 列に 4 件以上並んでいたら、`node scripts/merge-batch.mjs --queue` でまとめて入れる。引数なしで候補と試験を確認できる。
- Pleiad が作った worktree は「台帳の外」も含め、元の作業場所の Git パネルで「片付ける」（`worktrees.discard`）を使う。未取り込みのコミットなどで残った作業場所とブランチは消さない。手動で作った worktree に限り `node scripts/worktree-remove.mjs <worktree> [--force]`（リンクが残れば停止）と `git branch -d` を使う。素の `git worktree remove`・`Remove-Item -Recurse`・`rm -rf` で worktree を消さない。報告は、変更・検証結果・コミット・main への反映・サーバーの状態と、残った手順とその理由。

## 構成

core/（サーバー。backends/ はエージェント 1 種類 1 ファイル、ops/ は画面・MCP・CLI へ出す操作の正本）・web/（画面。既存のモジュールと、Vite でビルドする `web/ui/`）・desktop/（Electron）・mobile/・relay/・bin/（CLI）・tests/・scripts/・docs/（`decisions/`・`specs/`）。Node.js 22.16 以上。画面の開発・検証手順は [開発中の確かめ方](docs/dev-verification.md)。

環境変数: `PLEIAD_PORT`（既定 7420。使用中なら空きへ移る）・`PLEIAD_DATA`（既定 `~/.pleiad`）・`PLEIAD_BACKENDS`・各 CLI の実行ファイル（`PLEIAD_CLAUDE_BIN`・`PLEIAD_CODEX_BIN`・`PLEIAD_AGY_BIN`・`PLEIAD_OPENCODE_BIN`・`PLEIAD_DEVIN_BIN`・`PLEIAD_COPILOT_BIN`・`PLEIAD_GROK_BIN`・`PLEIAD_AGENT_BIN`）。ほかの `PLEIAD_*` は使う所のコードにある（`git grep <名前>`）。

## 試験

- コード変更後は worktree の中で `npm test`（LLM を呼ばない）。1 本は `node tests/run.mjs <名前>`、ほかの引数は `tests/run.mjs` の冒頭。全件は 10 分を超えることがあるので、ログに書いて最後まで待ち、打ち切った結果を通過としない。
- 手元の PC で全部（`npm test`）・`--shard` を流すと、重い処理の鍵（`scripts/heavy-lock.mjs`。共有の枠 3 つ）を自動で取り、空くまで待つ（待つ間は `[with-lock] waiting (shared): slot1: pid=… <コマンド> (waited N min)`）。並列の既定は手元 4・CI は従来どおり。1〜数本の絞り込み・`--list`・CI は取らない。逃げ道は `--no-lock`。`with-lock.mjs -- npm test` のように巻いて流しても二重には取らない。決まりは `docs/dev-verification.md`。
- `npm run test:e2e` は本物の LLM を呼ぶので、実サービスとの接続を確かめる変更でだけ流す。文書だけの変更は内容と `git diff --check` の確認でよい。
- 試験・画面の確かめでつまずいたら、先に `docs/dev-verification.md`。

## 画面の確かめ

- `agent-browser`（会話に専用の Chrome があればそれ）、無ければ `playwright-cli`。LLM を呼ばずに見るなら fake を別ポート・一時のデータ置き場で立てる（`docs/dev-verification.md`）。
- 自分が立てたサーバーは、起動ログの実際のポートか PID で止める。指定したポート番号で引いて止めない（別の作業のサーバーを止める）。
- 実データで測るときは `node scripts/copy-data-dir.mjs <temporary/ の下>` で写し（手でコピーしない）、測り終えたら消す。

## 設計の決まり

- 画面で強調する主操作は一つに絞る。入力には選べる候補を添え、料金など判断に必要な条件は操作の前に、失敗の理由はその場で伝える。
- 画面の言語を変えても、エージェントへの指示には会話を始めたときの言語を使う。
- 画面の配色は `packages/design-tokens/tokens.css` と `tests/lint-design.mjs`、訳語は `docs/i18n-glossary.json`、英語の書き方は `docs/i18n-glossary.md`。
- サーバーはいつ落ちてもよい作りにする: 続きに要る状態は DB か保持役の記録に置き、通常の起動で復元する。
- データ置き場の保存は決定台帳に従う。DB の形を変えるときは形式番号を上げ、`core/schema-migration.mjs` の形で移行を足す（`docs/desktop-releases.md`）。
- アプリに入るコードを変えるときは、利用者に見える変更かを判断し、プルリクエストごとに `releases/unreleased/` にリリースノートを1件置く（見える変更は `title` を付け、`section` は「新機能」「改善」「不具合の修正」）。

## リポジトリに残すもの

- モック・メモ・スクリーンショット・一回きりのスクリプトは、メインの作業ディレクトリの `temporary/` に絶対パスで書く（worktree の中のものは worktree と一緒に消える）。コミットしない。
- コミットするのはコード・試験・今の動きを書いた仕様と決定台帳だけ。承認された形は、モックへのリンクでなく形と日付を文書の本文に書く。
- 仕様と決定の書き方は [リポジトリの仕様](docs/specs/repository.md) に従う。覆った決定は削除する。取り込み時は個々のコミットを残す。

## サーバーの起動と確認

- マージ後はメインの作業ディレクトリで `npm start`（依存が変わったら先に `npm ci`）。実際の URL は起動ログで見て、トークン付きの URL で画面が取れることを確かめる（401 だけでは確かめたことにならない）。トークンをコミット・ログに残さない。文書だけの変更なら、今のサーバーの応答の確認でよい。
- **再起動すると走っているターンが終わる。** 止める前に画面か WS の `running` で 0 件を確かめ、走っていれば待つ。確かめられない・中断が要るときはユーザーに聞く。止めるのは確かめた対象だけ（Node を一括で止めない）。
- Windows で裏に立てるなら `Start-Process -WindowStyle Hidden`。`-RedirectStandardOutput`・`-RedirectStandardError` は付けない（シェルのツールが戻らなくなる）。ログは `Start-Process cmd -WindowStyle Hidden -ArgumentList '/c','npm start > <ログ> 2>&1'`。`node core/server.mjs` を直接起動する場合は、先に `npm run build:web` を実行する。
