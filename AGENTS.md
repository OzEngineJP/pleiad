# 開発規則

このリポジトリの変更作業の標準手順。ユーザーの個別の指示を優先する。

## 足す前に

- 機能・コード・試験・文書・決定台帳・この文書のどれでも、足す前に「減らす・既存へ寄せる・共通化する」案を先に考える。機能の採否は `docs/design.md`「2.1 セッションを離れずに済むこと」（3 つに寄与しないものは入れない）。
- 遅さ・不安定さは、先に測ってボトルネックを特定してから直す（`docs/dev-verification.md`「重さと動きを測る」）。
- lint・試験で止められる決まりはここに書かず、機械で止める。止まったら失敗の文言に従う。

## 作業の流れ

- 始める前に `git status --short --branch` と `git worktree list` を見る。既存の未コミット変更・他のブランチと worktree には触れない（stash・破棄・上書きしない）。
- 最新の `main` から作業ごとにブランチと worktree を作る: `git worktree add -b fix/<作業名> <メインの作業ディレクトリ>/temporary/worktrees/<作業名> main`。実装・試験・コミットは worktree の中で行い、依頼に要る変更だけを、対象を明示してステージする。
- `node_modules` は worktree の中で `npm ci` する。ジャンクション・シンボリックリンクで本体や別の worktree の `node_modules` に張らない（リンクが 1 本でも残ったまま worktree を消すと、Windows の Git はリンク先の本体の中身まで消す）。electron-builder でパッケージを作るときも同じ。
- 検証が通ったらコミットする。手元の `main` は **origin/main に追いつかせるだけ**で、`main` へ直接 commit・merge・reset しない（`.githooks/reference-transaction` が断る）。取り込みは worktree のブランチを push して PR を出し、PR の速い検査が通ったら merge queue に入れる。入った後の完了確認は `node scripts/pr-wait.mjs <番号>`（main に入るか、queue から外れた理由が分かるまで待つ）で行い、そのあと `main` で `git pull --ff-only`。merge queue が有効になるまでの移行期間も直接 `HEAD:main` へは push せず、PR を使う。直前に `origin/main` が進んでいれば worktree に取り込んで検証し直す。意図の分からない競合はユーザーに聞く。push はユーザーに頼まれたときだけ。リリースは `node scripts/release-bump.mjs <版> [--from <ブランチ>]`（`docs/desktop-releases.md`）。断られたら、決まりを回避する `PLEIAD_MAIN_UPDATE=1` を付けず、この手順に直す。
- 終わったら worktree とブランチを消す（ブランチは `git branch -d`。強制しない）。worktree を消すときは、Pleiad が作ったもの（`ply-…`）は Pleiad の worktree の片付け（`worktrees.discard`）を、それ以外は `node scripts/worktree-remove.mjs <worktree> [--force]`（中のリンクを全部外し、残れば消さずに止まる）を使う。素の `git worktree remove`・`Remove-Item -Recurse`・`rm -rf` で worktree を消さない。報告は、変更・検証結果・コミット・main への反映・サーバーの状態と、残った手順とその理由。

## 構成

core/（サーバー。backends/ はエージェント 1 種類 1 ファイル、ops/ は画面・MCP・CLI へ出す操作の正本）・web/（画面。既存のモジュールと、Vite でビルドする `web/ui/`）・desktop/（Electron）・mobile/・relay/・bin/（CLI）・tests/・scripts/・docs/（`design.md`・`design-system.md`・`decisions/`・`specs/`）。Node.js 22.16 以上。画面の開発・検証手順は [開発中の確かめ方](docs/dev-verification.md#本体の画面)。

環境変数: `PLEIAD_PORT`（既定 7420。使用中なら空きへ移る）・`AGENT_HOST_DATA`（既定 `~/.agent-host`）・`PLEIAD_BACKENDS`・各 CLI の実行ファイル（`PLEIAD_CLAUDE_BIN`・`PLEIAD_CODEX_BIN`・`PLEIAD_AGY_BIN`・`PLEIAD_OPENCODE_BIN`・`PLEIAD_DEVIN_BIN`・`PLEIAD_GROK_BIN`・`PLEIAD_AGENT_BIN`）。ほかの `PLEIAD_*` は使う所のコードにある（`git grep <名前>`）。

## 試験

- コード変更後は worktree の中で `npm test`（LLM を呼ばない）。1 本は `node tests/run.mjs <名前>`、ほかの引数は `tests/run.mjs` の冒頭。全件は 10 分を超えることがあるので、ログに書いて最後まで待ち、打ち切った結果を通過としない。
- 手元の PC で全部（`npm test`）・`--shard` を流すと、重い処理の鍵（`scripts/heavy-lock.mjs`。共有の枠 3 つ）を自動で取り、空くまで待つ（待つ間は `[with-lock] waiting (shared): slot1: pid=… <コマンド> (waited N min)`）。並列の既定は手元 4・CI は従来どおり。1〜数本の絞り込み・`--list`・CI は取らない。逃げ道は `--no-lock`。`with-lock.mjs -- npm test` のように巻いて流しても二重には取らない。決まりは `docs/dev-verification.md`「並列と分割」。
- `npm run test:e2e` は本物の LLM を呼ぶので、実サービスとの接続を確かめる変更でだけ流す。文書だけの変更は内容と `git diff --check` の確認でよい。
- 試験・画面の確かめでつまずいたら、先に `docs/dev-verification.md`。

- 画面の切り替え（出る・消える・開く・閉じる）は `web/motion.mjs` の口を通し、動きの値はトークンから読む。口の外の書き方と直書きを増やさない（`tests/lint-motion.mjs`。直し方は失敗の文言と `docs/design-system.md` §8「切り替えには動きを付ける」）。
- 待ちは出来事（終わり・応答・状態の変化）で待つ。裸の `setTimeout` の数・`Date.now() + 数`・`sleep(数)`・再試行の数を増やさない（`tests/lint-magic-numbers.mjs`。残す期限・上限は名前を付けるか行末に `// wait: <何を守るか>`。止まったら失敗の文言に従う）。

## 画面の確かめ

- `agent-browser`（会話に専用の Chrome があればそれ）、無ければ `playwright-cli`。LLM を呼ばずに見るなら fake を別ポート・一時のデータ置き場で立てる（`docs/dev-verification.md`「fake で画面を出す」）。
- 自分が立てたサーバーは、起動ログの実際のポートか PID で止める。指定したポート番号で引いて止めない（別の作業のサーバーを止める）。
- 実データで測るときは `node scripts/copy-data-dir.mjs <temporary/ の下>` で写し（手でコピーしない）、測り終えたら消す。

## 設計の決まり

- 設計は `docs/design.md`、画面は `docs/design-system.md`、訳語は `docs/i18n-glossary.md`。
- サーバーはいつ落ちてもよい作りにする: 続きに要る状態は DB か保持役の記録に置き、通常の起動で復元する。
- データ置き場の保存は決定台帳に従う。DB の形を変えるときは形式番号を上げ、`core/schema-migration.mjs` の形で移行を足す（`docs/desktop-releases.md`「適用とデータ保護」）。
- リリースは `docs/desktop-releases.md`。
- 出荷物（アプリに入るコード。`docs/desktop-releases.md`「リリースノート断片」の範囲）を変える PR には、`releases/unreleased/<その PR だけの名前>.json` を足す。利用者に見える変更は `{ "section": "<短い見出し>", "items": ["<利用者向けの 1 行>"] }`（items は 1〜2 行）、見えない変更は `{ "visible": false }` だけ。1 PR 1 ファイルにして、並行する PR と競合させない。公開のときに機械が `releases/<version>.json` へまとめて断片を消す。

## 使い捨てのもの

- モック・メモ・スクリーンショット・一回きりのスクリプトは、メインの作業ディレクトリの `temporary/` に絶対パスで書く（worktree の中のものは worktree と一緒に消える）。コミットしない。
- コミットするのはコード・試験・今の動きを書いた仕様と決定台帳だけ。承認された形は、モックへのリンクでなく形と日付を文書の本文に書く。

## 決定台帳と分野の仕様

- 人の判断が要る決定だけを `docs/decisions/` に 1 ファイル 1 件で書き、前置きの `enforced_by.reason` に機械で守れない理由を示す。機械で守れる決まりは試験や lint に置く。覆った決定は削除する。
- 現在の仕様は分野ごとに `docs/specs/<分野>.md` 1 本に書く。分野は `docs/decision-areas.json` を参照する。`docs/decision-limits.json` の決定件数と仕様の UTF-8 バイト数は上限で、以下なら通り、超えたときだけ検査が落ちる（減っても下げ直さない）。上げるときは検査が示す値に置き換える。
- `npm run lint:decisions` で文書を検査する。コミットの末尾には検査が示す `Decision` を変更ごとに書き、`Why: <理由>` を添える。Git フックはステージ済みの文書を先に、コミットメッセージをその後に検査する（`npm ci` / `npm install` が `core.hooksPath` を `.githooks` に設定する）。廃止した旧記録（番号付きの参照・旧置き場への追加・その呼び名）は、どのファイルに入っても同じ検査が落とす。取り込みは個々のコミットを残し、squash は使わない。

## サーバーの起動と確認

- マージ後はメインの作業ディレクトリで `npm start`（依存が変わったら先に `npm ci`）。実際の URL は起動ログで見て、トークン付きの URL で画面が取れることを確かめる（401 だけでは確かめたことにならない）。トークンをコミット・ログに残さない。文書だけの変更なら、今のサーバーの応答の確認でよい。
- **再起動すると走っているターンが終わる。** 止める前に画面か WS の `running` で 0 件を確かめ、走っていれば待つ。確かめられない・中断が要るときはユーザーに聞く。止めるのは確かめた対象だけ（Node を一括で止めない）。
- Windows で裏に立てるなら `Start-Process -WindowStyle Hidden`。`-RedirectStandardOutput`・`-RedirectStandardError` は付けない（シェルのツールが戻らなくなる）。ログは `Start-Process cmd -WindowStyle Hidden -ArgumentList '/c','npm start > <ログ> 2>&1'`。`node core/server.mjs` を直接起動する場合は、先に `npm run build:web` を実行する。
