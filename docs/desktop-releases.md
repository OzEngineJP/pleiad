# デスクトップのバージョンと更新

> 現行の更新は無停止の切り替え手順に従う。下の段階 1 の記録と一部の運用メモは旧 handover 方式の履歴であり、現在の手順ではない。

Android 版の配布（`main` への push で署名済み APK を別のリリースとして出す）は [android-releases.md](android-releases.md)。
Microsoft Store から配る MSIX（Store が署名し、更新も Store が行う。試作の段階）は [microsoft-store.md](microsoft-store.md)。

## バージョンと原稿

Pleiad の画面・サーバー・Electron を一つの `package.json.version` で管理する。Windows/macOS も同じ番号。
番号は semver の `MAJOR.MINOR.PATCH`。機能追加は MINOR、修正だけは PATCH、データ形式・設定の互換性が切れる変更は MAJOR を上げる。
`0.1.0-beta.N` を通し番号として増やす運用は `0.1.0-beta.73` で終えた。次の版を `0.1.0`（beta 卒業）にし、以後は `0.MINOR.PATCH` で進める。
`1.0.0` は、正式な認証局の署名で一般向けに配ると決めたときに上げる。
`-beta.N` の付いた版は、先に試してほしい版にだけ使う（例 `0.5.0-beta.1`）。GitHub では Pre-release として出し、正式な版（`0.5.0`）は Latest として出す。
先行版の次に出す正式な版は、先行版と同じ `MAJOR.MINOR.PATCH` から `-beta.N` を外した番号にする（`0.5.0-beta.2` の次が `0.5.0`）。semver では `0.5.0-beta.N` は `0.5.0` より古いので、先行版の利用者にもそのまま届く。
人が正式版と指示しない限り、先行版で出す。正式版は `release-bump.mjs` に `--stable` を付けたときだけ出せる。
ソースのタグは `v` + バージョン（`v0.1.0`、`v0.5.0-beta.1`）。公開済みのタグ・配布物は差し替えず、新しい番号で修正する。
`-alpha.N` の付いた版は α（統合ブランチの試しを、受け取ると決めた人にだけ配る版。下の「α 版」）。番号は今までの β・安定版の最新より PATCH を上げた `X.Y.(Z+1)-alpha.N`、タグは `alpha-v` + バージョン（`alpha-v0.49.1-alpha.1`）。

`releases/<version>.json` がリリースノートの正本。バージョン・公開日・見出し・利用者への影響を記載する。
`npm run release:prepare` はアプリ内の `web/release-info.json`（起動で読む最初の 5 版）・`web/release-info-full.json`（設定を開いたときに読む全版）と公開用 `temporary/release-notes.md` を生成する。

### 先行版は main に入った出荷物の変更ごとに出す

main への push で `Evaluation release`（`.github/workflows/evaluation-release.yml`）が起きる。最初の `plan` ジョブが `scripts/release-version.mjs plan` で出すかを決める。出荷物（アプリに入るコード。`core/`・`web/`・`desktop/`・`mobile/`・`relay/`・`bin/`・`packages/`・`skills/`・`build/`・`assets/`、配布の設定と依存）が、この push の範囲（push 前の先端から push された commit まで）で変わっていれば出す。docs・tests・`.github`・scripts・site だけの変更では出さない。版の commit は作らない。
番号は git だけで決まる。`<X.Y.Z>-beta.<N>` の N は、起点の番号 + 起点のタグから push された commit までの first-parent の commit 数。起点は `scripts/release-beta-base.json`（`base` = X.Y.Z、`anchor` = 起点のタグ、`number` = 起点の番号）に書く。番号に飛びがあるのは構わず、戻る・重複することは許さない。`plan` は、決めた版が今あるタグの最新以下なら止まる。正式版を出すとき `release-bump.mjs --stable` がこのファイルを `{base: X.Y.(Z+1), anchor: 正式版のタグ, number: 0}` に書き換える。
版は、ビルドする各ジョブの作業ツリーにだけ書く（`release-version.mjs stamp`。package.json・package-lock.json・`web/release-info.json`・`web/release-info-full.json`・`releases/<版>.json`。commit しない）。タグはローカルに置き、GitHub には公開のジョブが作る。リポジトリの守り（ruleset `release tags`）が `v*` のタグの作成を App `oz-pleiad-auto-release` と管理者にしか許さないので、タグの作成だけ App のトークンで行う（`actions/create-github-app-token`。Environment `release` の Variable `PLY_AUTO_RELEASE_APP_CLIENT_ID` と Secret `PLY_AUTO_RELEASE_APP_PRIVATE_KEY`、権限は `contents: write` だけ。ほかの API は `GITHUB_TOKEN`）。App のトークンで作ったタグは push のイベントを起こすので、`on.push.tags` から先行版のタグ（`!v[0-9]*-beta.*`）を除き、同じ版を二重に出さない。
ビルドは commit ごとに並ぶ。新しい run が始まると、`plan` が公開に入っていない古い main の run を取り消す（macOS の並列の枠を詰まらせない）。公開は 1 本ずつ（`desktop-publish-beta`）で、待ちは最新の 1 本だけ。公開の直前に `publish-guard` が、同じかより新しい先行版（正式版も）が公開済みなら何も出さずに終える。前の公開が途中で止まって残った同じタグの下書きは、ここで消して作り直す。
タグの push（正式版）と手動実行は今までどおり、渡されたタグをそのまま出す。版の commit だけの push（正式版の `--stable`）は、起点がその正式版のタグなので出さない（タグの run が出す）。先行版を `release-bump.mjs` で手に打つ道は無い（`X.Y.Z-beta.N` を渡すと、main に入ると自動で出ると言って止まる）。
アプリ内の履歴（`web/release-info.json`）は、ビルドのときに `releases/` の原稿から組む。起点より後の途中の先行版は原稿が commit に無いので、`stamp` が git のタグと履歴だけから組み立てて足す（公開済みのタグで sha に含まれるものごとに、前のタグからそのタグまでに足された断片で作る。現在の版を含み、どのジョブでも同じ結果になる）。公開が途中で止まってタグだけ残った版も公開済みと同じに数えるので、その版の断片は次の版の本文には入らず、履歴にその版の項目として載る。

#### リリースノート断片

利用者向けの文は、公開の直前に人が書くのではなく、PR ごとに `releases/unreleased/<その PR だけの名前>.json` に足す。ファイル名は小写字母・数字・ハイフン。並行する PR が同じファイルを書き換えて競合しないように、1 PR 1 ファイルにする。
- 利用者に見える変更: `{ "section": "通話とチャット", "items": ["利用者向けの説明"] }`。`items` は 1〜2 行。section は 40 字以内の短い見出し。
- 利用者に見える変更が無い: `{ "visible": false }` だけ。
出荷物を変える PR で断片が無いときは、PR の速い検査（`tests/lint-release-notes.mjs`）が落ちる。先行版の本文は、直前に公開した先行版のタグより後に足された断片だけをファイル名順に読み、同じ section ごとにまとめ、重複した項目は除く。見出しは、節が 1 つなら `<節>を変えた`、2 つなら `<節>と<節>を変えた`、3 つ以上なら最初の 2 つに `など`を付ける。見える断片が無ければ「内部の改善」とし、「利用者に見える変更はありません」の 1 行にする。断片は先行版では消さない。正式版の版の commit（`release-bump.mjs --stable`）で、そこまでの断片をまとめて消す。

### 正式版を切る手順

正式版を出すときは、版上げを **`node scripts/release-bump.mjs <版>`（`npm run release:bump -- <版>`）の 1 本**で行う。正式版は人の指示で `--stable` を付ける（先行版は main の push が出すので、人は切らない。打つと止まる）。番号は package.json の 1 か所と package-lock.json の 2 か所（先頭と `packages[""]`）。
1. `releases/<version>.json` の原稿を書く。無ければスクリプトが雛形を置いて止まる。別の場所で書いた原稿は `--notes <file>` で取り込む。
2. `node scripts/release-bump.mjs <版>` を打つ。前提の検査（ブランチ・clean・版の新しさ・タグの重複など）、版の書き換え、`release:prepare`、原稿の検査、速い確認、版の commit とタグを行う。`--from <ブランチ>` は統合ブランチを main に早送りしてから版を上げる。
3. 作成済みの正式版を送るには `node scripts/release-bump.mjs <版> --stable --push-existing` を打つ（push が失敗したときのやり直しもこれ）。作成と同時に送るには `--push` を付ける。`Evaluation release` は、版上げと断片の削除だけの commit なら親の commit の検査結果を使う。`--stable` は `scripts/release-beta-base.json` も次の起点に書き換えて同じ commit に入れる。
`--dry-run` は前提の検査だけ（何も書かない）。`--offline` は origin を見ない（一時の clone での練習用）。

**手元の main は、push の直前にだけ動かす。** `.githooks/reference-transaction` が、origin/main に無いコミットへの main の更新（commit・merge・早送り・reset・rebase）を断る。通るのは、origin/main への追いつき（`git pull --ff-only`・`git reset --hard origin/main`）、環境変数 `PLEIAD_MAIN_UPDATE=1` を付けたとき、origin/main の無いリポジトリ。`release-bump.mjs` は自分が動かす git にだけ `PLEIAD_MAIN_UPDATE=1` を付ける。統合したブランチの出し方は 2 通り。
- worktree のブランチで検証が通ったら、そのブランチを push して PR を出し、PR の速い検査の後に merge queue へ入れる。入れた後は `node scripts/pr-wait.mjs <番号>` で main への反映か queue から外れた理由を確かめ、main で `git pull --ff-only` する（main は追いつくだけ）。直接 `HEAD:main` へは push しない。
- 版上げと一緒に出すときは、統合ブランチを `node scripts/release-bump.mjs <版> --from <ブランチ> --push` に渡す（早送り・版の commit・タグ・push を 1 回で行う）。

α は main を動かさず、統合ブランチ（`integ/*`）の上で `node scripts/release-bump.mjs <X.Y.Z-alpha.N> --push` を打つ（下の「α 版」）。

CIのElectron本体の取得は `scripts/prepare-electron.mjs` が行う。通常の公式配布URLがサーバー障害や通信エラーで使えないときは、同じ公式リリースのGitHub APIへ切り替える。どちらもnpmパッケージに固定されたSHA-256で検証してから展開し、配布物の生成にも同じ検証済みアーカイブを渡す。古いタグのやり直しでも、同じ固定の SHA-256 での検証は維持する。
リリースでは `--release` を付け、Windowsのx64・Arm64両方のアーカイブと、インストーラー生成に使うNSIS・追加部品を準備する。追加部品もビルドツールの依存パッケージに固定されたハッシュで検証する。ビルド後は実行ファイルのCPU種別を確認し、Arm64側にx64が入った配布物の公開を止める。

**タグの前に手元で `npm test` 全部は流さない。** コードの確かめは main の CI が行い、赤い commit は `ci-gate` が公開を止める（[release-ci-reuse.md](release-ci-reuse.md)）。CI は落ちた suite だけを 1 回流し直し、通れば緑にする（流し直したことは警告の注釈とジョブのまとめに必ず残る）。手元の `npm test` は流し直さない。
公開前に原稿の日付と検証結果を確定する。コミットの羅列はリリースノートの本文にしない。
リリースノートは利用者が使える機能・操作の変更に絞り、リポジトリ移行などの運用経緯は載せない。

## Plus への通知

`Evaluation release` の `publish` が正式版・先行版を公開すると、`plus-app-release` のジョブが Plus の `app-release.yml` をすぐ起こす。版は名指しせず、Plus 側が公開済みの最新を `APP_RELEASE_CHANNEL` の範囲で選ぶ。古いタグのやり直しで本番が後戻りしないようにするためと、ベータを拾うかどうかの判断を Plus 側の 1 か所に残すため。Plus の毎時の定時は、通知が取りこぼされたときの予備として残す。α（`alpha-v` のタグ）の公開では起こさない（`plus-app-release` の `if` が `alpha-` で始まるタグを外す）。

`core/workspace-data-core/**` が main で変わると、`plus-workspace-data-sync.yml` が Plus の `vendor-sync.yml` を起こす。Plus は起動時点の Pleiad main からパッケージを作り、中身が変わったときに計算の試験を通してから Plus の main に反映する。通知元のコミットは記録に使う。

通知に使う秘密は 1 つだけ。GitHub の fine-grained personal access token を、resource owner `OzEngineJP`、repository access は `OzEngineJP/pleiad-plus` の 1 件だけ、repository permissions は **Actions: Read and write** のみ（Contents・Pull requests なし）で作る。リリースの通知（`plus-app-release`）は Environment `release` の secret を読み、共通パッケージの更新通知（`plus-workspace-data-sync.yml`）は Repository secret を読む。どちらも既存の `PLUS_ACTIONS_TOKEN` を使う。トークンの値はワークフロー・ログ・報告に書かない。期限が切れたら同じ権限で作り直して両方を更新する。リリースの通知は、secret が無い・起こせないときも警告だけにして公開を失敗にしない（Plus の毎時の定時が拾う）。`plus-app-release` も `release-ci-gate` の試験でジョブの形（publish の後・権限なし・秘密 1 つ）を確かめている。

## 利用者の操作

設定の左メニュー「アプリ情報・更新」にバージョン、更新の状態と操作、更新の設定、リリースノートをまとめる（見え方は [design-system.md](design-system.md)「アプリの更新」）。
ブラウザー版と、release 設定を使わずに作ったパッケージ（`npm run desktop:pack`・`Desktop packages`）では履歴を読めるが自動更新はしない。Microsoft Store 版は Store が更新するので、electron-updater を使わず、Store で更新する案内を出す（[microsoft-store.md](microsoft-store.md)「自動更新」）。
release 設定（`electron-builder.release.cjs`）だけが `plyRelease: true` と配布先を埋め込む。Windows の無署名の配布（`PLY_WINDOWS_SIGNING=none`）もこの設定で作るので、自動更新を持つ。

自動確認（起動15秒後、以降30分ごと。ウィンドウへ戻ったときも、前回の確認から10分以上あいていれば確認する）と自動ダウンロードは常にオンで、設定では切れない。適用は明示的な再起動のみ。
前の版が `updates.json` に書いた `autoCheck`・`autoDownload` は読んでも使わず、ファイルには消さずに残す（前の版へ戻しても値が生きる）。設定に残るのはチャンネル（先行版・α）だけ。
自動ダウンロードしても、終了時・作業完了時の自動適用は行わない。
外部の Codex/Claude Code/Procway Code の導入・更新・認証情報には変更を加えない。

更新設定は Electron userData の `updates.json` に保存する。初回インストールでは更新通知を出さず、
バージョン変更後に一度だけ通知する。リロードでの再通知を防ぐ記録は sessionStorage に持つ。
オンボーディングの履歴は別のまま。過去のリリースノートはアプリに同梱し、オフラインでも読める。
配布元から取得した更新概要は実行可能な HTML として挿入しない（Markdown として `renderMarkdown` を通す）。

### リリースノートの取り方

- 入っている版以前: 同梱の `web/release-info.json`（起動で読む最初の 5 版）と `web/release-info-full.json`（全版。設定 › バージョンと更新を開いたときだけ読む）。どちらも `scripts/release-info.mjs` が `releases/<version>.json` から作る。
- 見つけた版・その間の版: 更新を確認するたびに GitHub の Releases の一覧（`/releases`）を 1 回読み、入っている版より新しく見つけた版までの本文を `state.releases`（`{version, date, title, body}`）にする。先行版（prerelease）のノートも、安定版だけを受け取る人に出す（途中でどんな変更があったかを見せるため）。一覧が取れない・空のときは、最新の版の本文だけの `state.notes` を使う。
- 前に入っていた版: 版が替わった最初の起動で、前の版を `updates.json` の `previousVersion` に保存し、次の更新まで残す（同じ版の再起動では替えない。いまの版と同じ値は捨てる）。画面はこれで「今回の更新」の範囲を決める。新しく入れた人には無いので、見出し無しの一覧にする。
- 版の並びは semver（先行版は同じ番号の正式な版より前。`beta.9 < beta.10` は数で比べる）。`web/versions.mjs` の `compareVersions` / `versionsBetween`。

### 更新UX

| 状態 | 表示と操作 |
|---|---|
| 確認中 | 会話を遮らず裏で確認。設定で状態と最終確認時刻を表示 |
| ダウンロード中 | 左サイドバー下部と設定に進捗バー・取得できた進捗%を表示。「あとで」は出さない |
| 更新あり（手動ダウンロード） | 脇にバージョンと「更新を見る」「あとで」。設定からダウンロード |
| 準備完了 | 脇に「更新準備ができました」。設定に「再起動して更新」 |
| あとで | 同じ版・同じ状態の通知はウィンドウ内で再表示しない。設定の更新マークは残す |
| 再起動を選択 | 保存・再起動の確認を表示する。適用後、更新ロック → 旧サーバーの通常停止 → 新サーバーの通常起動を行い、保持役の子を復元する |
| 作業・承認待ち | 新しいサーバーが引き取れる作業は、実行中でも更新を進められる。復元できない作業や決着を待つ承認があるときは、停止前に理由を表示する。人の答えを待つサーバー側の承認（pleiad_delegate・pleiad_shell・外部 MCP・Chrome の操作待ち・PC の操作）だけが残るときは、依頼を取り下げて通す（AI は更新の後に同じ操作をもう一度求める） |
| 切り替えの待ち | 本体とサーバーの版が違い、サーバーの切り替えがロックで断られている間（`serverSwitch` の `waiting`）は、設定の更新に「最新バージョンです」とは出さず、「サーバーの切り替えを待っています（理由）」・止めている会話・次の自動のやり直しの時刻・「今すぐ切り替える」を出す。「再起動して更新」・再起動を版が違う間に押したときも、待ちを切り上げて切り替えをやり直す（`lifecycle.serverVersionRetry`）。行き止まりにしない |
| ロック・停止の失敗 | 更新ロックを取れない場合は切り替えを始めない。旧サーバーが停止要求に応じない場合は旧サーバーへ再接続する。新サーバーを起動できなければ旧版を通常起動し直して知らせる |
| 非互換の版 | データ形式・IPC の互換性検査に失敗したときだけ、あとで切り替えるか確認する |
| 通信・認証の失敗 | 設定内で理由と「再試行」。現在のアプリはそのまま使える |
| 署名・整合性の失敗 | 安全性を確認できず適用を中止したことを表示。生の認証エラーは表示しない |
| 更新後 | 更新した版と「変更内容を見る」を一度だけ表示 |

自動再起動、終了時の自動適用、作業完了直後の強制適用はしない。「終わったら更新する」予約もしない。
更新直前には画面の作業確認・保存に加え、サーバーのロックで新しい処理との競合を防ぐ（無停止の更新では、このロックは切り替えのときに取る）。

## 適用とデータ保護

更新を適用すると Electron main はサーバーのロックを取り、旧サーバーを通常停止し、新しい版を通常起動する。保持役の子プロセスは止めず、通常起動の復元で続ける。
更新ロックは保存などの書き込みが終わるまで取得できない。操作の定義で読み取り専用と確定している WebSocket の依頼（会話一覧など）は、その応答待ちで更新を止めない。危険度が引数で変わる操作と未知のコマンドは書き込み側として扱い、ロック取得後は読み取りを含め新しい依頼を断る。
切り替えのロック（`desktop/switch.cjs`）は `update-lock` に `preserveTurns: true` を付けるので、新サーバーが引き取れる（再開できる）実行中の会話は切り替えを止めない。再開できない会話・承認待ち・委譲・背景ジョブ・保存中は、今までどおりサーバーの判定で断られる（人の答えを待つサーバー側の承認 — pleiad_delegate・pleiad_shell・外部 MCP の確認、Chrome の操作待ち、PC の操作の許可 — だけが残るときは、サーバーが依頼を取り下げて通す。AI には「断られたのではない。更新の後にもう一度求めてほしい」と返し、取り下げた数と種類は updater.log に `update-lock: withdrew N approval request(s)` で残る。ほかの理由があれば取り下げずに断る。詳細は `docs/specs/host.md`「更新の前の知らせ」）。断られたときは `failed` にせず `waiting` に入り、30 秒・60 秒・120 秒・300 秒（以後 300 秒）の間隔で自動でやり直す。やり直しは、前のやり直し・main の終了・ほかの切り替え・利用者の更新や再起動と重ならない（`canRetry`。ロックを頼む前に加え、やり直しのロックが通った後にも見て、false ならロックを返して待ちに戻る。終了確認のダイアログの答えを待たずに旧サーバーを止めないため）。やり直しのロックを頼んでいる最中の「今すぐ切り替える」は、断らず受け付ける。更新の確認が失敗しても、切り替えの待ちの案内（理由・会話・ボタン）は消さない。画面の「今すぐ切り替える」と版が違う間の再起動・更新は、待ちを切り上げてすぐやり直す。
更新の適用・再起動・切り替えを断った（preflight・保存・ロック・`update.busy`・ダウンロード前・版の変化・切り替えの待ち）ときは、画面からでも会話からでも、理由を `updater.log` に 1 行残す（`install refused (screen)` / `switch refused (…)` など。以前は画面にだけ出て記録が無く、適用を押したのに何も起きなかった原因を後から追えなかった）。
更新では作業の中断確認を出さない。長く生きる子は保持役に残り、新サーバーが通常起動で DB と保持役の記録から復元する。旧サーバーが停止しない場合は再接続し、新版が起動しない場合は旧版を起こし直す。

独立サーバーを使うデスクトップ配布版では、会話からも更新の状態照会・ダウンロード・適用・同じ版での再起動を依頼できる。適用と再起動では、会話の承認設定に従い、設定画面と同じ下書きの保存と更新ロックを通る。呼び出し元が指定した依頼番号を停止前に記録するため、元の会話は再接続後に同じ番号で結果を確認できる。

デスクトップの終了も同じ形にする。実行中の作業があれば「作業に戻る」と「中断して終了」を選ばせ、中断して終了は worker に全部の中断（理由 `quit`）を頼み、実行中が 0 になるのを待ってから（上限 30 秒。超えたら残っている件数を出して終了しない）終了する（`desktop/main.cjs` の closeSafely）。
データ置き場の形式番号（`data-schema.json`）は 6（形式 3〜6 への移行は下の段落）。形式 1 は記録ごとの JSON（`sessions.json`・`agent-tasks.json`・`usage.json`・`conversations.json`と、0.6.0 が書く `channels/threads.json`・`memory/learn-state.json`）、形式 2 は SQLite（`pleiad.db`）で、件数とともに増える記録は行に置く。
形式 1（または形式番号が無い置き場）の起動では、書き込みを始める前に 1 回だけ移行する（`core/schema-migration.mjs`）:

0. データ置き場のロック（`pleiad.lock.db` の SQLite の排他ロック。OS がプロセスの終了で外す）を取る。別のプロセスが持っていれば、移行を始めずに起動を止める
1. 対象の JSON と `data-schema.json` を `<データ置き場>/backup-schema1-<日時>/` へ写す
2. 作りかけの `pleiad.db` があれば消し、新しい DB へ取り込む（1 つのトランザクション）
3. DB から読み戻し、元の JSON と 1 つ残らず突き合わせる
4. 成功したら `data-schema.json` を 2 にし、移行した元の JSON をデータ置き場から外す（写しにバイトまで同じ中身があるものだけ。写しは残る。自動では消さないので、確かめてから利用者が消す）。外せなくても起動は止めず、形式 2 の次の起動が、DB を確かめたうえでもう一度外す。形式 2 では元の JSON を読まない

3 の突き合わせは元の JSON の全体と読み戻した値を比べ、保存できない項目があれば失敗にする。失敗したら作りかけの DB と写しを消し、元の JSON にも形式番号にも触れず、理由を出して起動を止める（直せば次の起動でやり直す）。
形式 2 の起動では、`pleiad.db` の存在・`user_version`・必要な表を確かめ、合わなければ空の DB を作らずに起動を止める。新しい置き場（JSON も DB も無い）だけが DB を新しく作る。形式番号 2 の置き場を見た古い版は、未知の形式として起動を止める（既存の検査。次の行）。
会話の本文の検索の索引（`search-index.db`）は、会話から作り直せる写しで、形式番号に含めない。開けない・形式が違うときは起動の中で消して作り直し、更新の前後でデータを失わない。データの写しには入れない。
未知の形式や壊れた形式番号では起動を止め、データを上書きしない。
形式番号を導入する以前の0.0.0はこの検査を持たないため、古い実行ファイルへの手動切り戻しは対象外。

今後のデータ形式変更では、全書き込みを停止してから対象ファイルをバックアップし、コピー上で移行と検証を行い、
成功後に形式番号を更新する移行処理とテストを同じPRに追加する。失敗時に元データを維持することを公開条件とする。
形を変えずに値だけを直す移行は、形式番号を上げない。写しを残し、済んだことを対象のファイルに記録する（例: `usage.json` の Claude の記録）。
0.6.0 は Channels・bot・記憶・ルーティンのデータ（`channels/`・`bots.json`・`memory/`・`routines.json`・`webhook-secrets.json` と会話の記録の `bot` の欄）を足した（形式番号は 1 のまま）。0.7.0 でデータ置き場の形式番号を 2 に上げる（SQLite への移行。上の手順）。形式 2 を見た古い版は起動を止めるので、足したデータを古い版が読み違えて bot の会話が Chats の一覧に普通の会話として並ぶ、ということは起きない（0.6.0 の `channels/threads.json`・`memory/learn-state.json` も、移行で DB の行に取り込む。壊れている・知らない版なら、0.6.0 と同じく読み込まずに止める。古い版へ手で戻すなら、移行前の写し `backup-schema1-*` の JSON が元のデータで、移行後の記録は戻らない。[docs/specs/host.md](specs/host.md#チャンネルボットルーティン記憶)「データ」）。
形式 3 は記憶のログ（`memory/log.jsonl`）を DB の行へ移した形（移行前の写しは `backup-schema2-<日時>/`）。形式 4 は会話の ToDo の表（`todos`・`todo_scopes`）を足した形。形式 3 の起動では、書き込みを始める前に DB 全体を `backup-schema3-<日時>/` へ写し（`VACUUM INTO`）、表を作って確かめてから番号を 4 にする。失敗したら番号は 3 のままで、次の起動でやり直す（表は `IF NOT EXISTS` なので同じ結果になる）。形式 4 を見た 0.42.6-beta.5 以前の版は未知の形式として起動を止める。古い版へ手で戻すなら `backup-schema3-*` の DB が移行前のデータで、移行後の ToDo は戻らない。
形式 5 はワークスペースのページとデータベースの表を足した形（移行前の写しは `backup-schema4-<日時>/`）。形式 6 は全 bot で共通の記憶の層（`user` 層）を無くした形。形式 5 の起動では、書き込みを始める前に DB 全体と `memory/user.md`・旧ログ `memory/log.jsonl` を `backup-schema5-<日時>/` へ写し、`memory/user.md` と記憶の履歴の `user` 層の行を消してから番号を 6 にする（消す行が無ければ履歴には触れない。bot の層の記憶は変えない）。失敗したら番号は 5 のままで、次の起動でやり直す。形式 6 を見た古い版は未知の形式として起動を止める。古い版へ手で戻すなら `backup-schema5-*` が移行前のデータで、共通の層の記憶はそこにだけ残る。形式 7 は bot のスレッドの会話の ToDo を、会話ではなく「bot とスレッド」（`scopeKind` が `thread`、`scopeId` が `<botId>:<threadId>`）の持ち主へまとめた形（移行前の写しは `backup-schema6-<日時>/`）。形式 6 の起動では、書き込みを始める前に DB 全体と `data-schema.json` を写し、同じ bot・スレッドの会話の行を会話の作成順 → 項目の順に並べて 1 つの持ち主へ移し、order を 1 から振り直してから番号を 7 にする（行の id と件数は変えない。移す行が無ければ何も変えないので、やり直しても同じ結果になる）。失敗したら番号は 6 のままで、次の起動でやり直す。形式 7 を見た古い版は未知の形式として起動を止める。古い版へ手で戻すなら `backup-schema6-*` が移行前のデータで、まとめた ToDo は会話ごとの一覧には戻らない。
アプリの自動ダウングレードは無効。問題があれば修正版の番号を上げて配る。

## 公開前の準備（管理者が一度設定）

### 更新の確かめ（Windows）

Windows のパッケージ版の自動更新は、インストールの前に `desktop/update-signature.cjs` が次の順で確かめる（electron-updater の `verifySignature` を差し替える。Store 版・開発起動・macOS は変えない）。受け入れなかった理由は `updater.log` に HRESULT と見つけた指紋つきで残る。

1. ダウンロードしたファイルの SHA-512 が、`latest.yml` の `sha512` と合う。無い・合わない・読めないなら受け入れない。electron-updater もダウンロードの時に同じ値で確かめる（`ERR_CHECKSUM_MISMATCH`）。
2. `WinVerifyTrust`（koffi）の結果を、アプリに同梱した方針 `desktop/update-trust.json` で判断する。

| `WinVerifyTrust` の結果 | 受け入れる条件 |
|---|---|
| 無署名（`TRUST_E_NOSIGNATURE`） | 方針の `unsigned` が `accept` |
| 信頼されないルート（`CERT_E_UNTRUSTEDROOT`。自己署名） | 署名者の証明書の SHA-1 指紋が `signers` にある |
| Windows が信頼する署名（`S_OK`） | 指紋が `signers` にある。または発行元名（CN）が `publishers`、またはインストール済みの `app-update.yml` の `publisherName` にある |
| 改ざん（`TRUST_E_BAD_DIGEST`）・その他 | 受け入れない |

koffi を読めないときは、electron-updater の既定の確かめ（発行元名）が通ったときだけ受け入れる（無署名は通らない）。
方針の形は `{ unsigned: "accept" | "reject", publishers: [発行元名], signers: [{ sha1, subject, expires }] }`。どれも受け入れない方針は、読み込みで失敗にする。
**効くのは、インストール済みの版が同梱する方針。** 方針を変えた版が届くまで、利用者の PC では前の方針で確かめる。署名の形を変えるときは、受け入れる側を広げた版を先に配り、その後に新しい形の版を出す（下記「無署名への移り方」「認証局の署名へ戻すとき」）。
リリースのビルドも同じ方針で止める（`scripts/release-signing.cjs`）。`none` は、方針が `unsigned: accept` でないとき、署名の設定（`CSC_LINK`・`WIN_CSC_LINK`・`PLY_WIN_CERTIFICATE_SHA1` など）が環境にあるときに止まる。`store`・`pfx`（`PLY_WIN_CERTIFICATE_SHA1` を渡したとき）は指紋が `signers` に無いと、`azure` は発行元が `publishers` に無いと止まる。
手元の確かめは `scripts/verify-update-signature.ps1`。本物の koffi で、次を確かめてから、使い捨ての証明書を消す。
- 無署名を、方針で受け入れる・受け入れない
- `latest.yml` の sha512 との不一致
- 指紋を固定した自己署名・固定していない自己署名
- 1 バイト変えた署名済みのファイル
- Windows が信頼する署名（`node.exe`）を、発行元が一覧にあるとき・無いとき

`-Installer <exe>` を付けると実物も確かめる。

**守りの違い（無署名にしたとき）**: 署名していたときは、GitHub の Release に書き込めても、署名の鍵が無ければ、利用者の PC で動く更新は出せなかった（鍵は同じリポジトリの Secrets にあるので、Actions を動かせる者は署名もさせられた）。無署名では、`latest.yml` と配布物を同じ Release から HTTPS で取る。その Release に書き込める者は両方を差し替えられる。sha512 が守るのは中身の正しさ（壊れていない・途中で差し替わっていない）で、出した人が本物かどうかは守らない。運用で足せる守りは、GitHub の不変のリリース（公開後の配布物の差し替えを防ぐ）・アカウントの 2 段階認証・リリースのワークフローの承認つき Environment。`latest.yml` に署名を付けて公開鍵をアプリに入れる形は、まだ決めていない（「影響」）。

### 自己署名での評価

個人・少人数での検証では、無料の自己署名証明書を使える。一般のPCに最初から信頼される署名ではない。
`powershell -NoProfile -File scripts/evaluation-certificate.ps1 -Action Create` で評価用証明書を作る。
秘密鍵は Windows の `CurrentUser/My` に非エクスポート可能で保存し、GitHub や配布物へ入れない。
公開証明書と管理情報は `%LOCALAPPDATA%/Ply/signing/evaluation` に保存する。同じPCでは既存の鍵を再利用する。
この鍵はローカルビルド専用。PC変更や鍵紛失の場合は新しい証明書の信頼設定が必要になる。

自動更新を受けるだけなら、この信頼設定（`Trust`）は要らない（下記）。インストーラーを `Get-AuthenticodeSignature` で `Valid` と確かめたい検証PCでは、公開 `.cer` の拇印を別途確認し、次のコマンドで現在のユーザーに限定して信頼する。
秘密鍵入りの `.pfx` は利用者へ渡さない。この操作はコード署名用途だけの証明書を受け付ける。

```powershell
powershell -NoProfile -File scripts/evaluation-certificate.ps1 -Action Trust -CertificateFile <公開証明書.cer> -ExpectedThumbprint <確認済みの拇印>
powershell -NoProfile -File scripts/build-evaluation.ps1
```

ビルドは署名を必須とし、完成したインストーラーと実行ファイルの署名が `Valid` かつ指定の証明書であることを検証する（`PLY_WINDOWS_SIGNING=none` のときは署名せず、どれも `NotSigned` であることを確かめる）。
更新の確かめは上記「更新の確かめ（Windows）」。自己署名は、署名者の証明書の指紋が `desktop/update-trust.json` の `signers` にあれば、証明書を信頼していないPCでも受け入れる。
Windows の証明書ストア（`Root`）には何も入れない。このため、更新を受ける利用者に `Trust` は不要。
未署名の beta.1 から最初の自己署名版へは手動インストールし、以降は同じ証明書で署名した新しい版を使う。
この確かめを持たない古い版（beta.4 以前）から、持つ最初の版へ上げるときだけは、古い版の確かめが働くので、手動で入れ直すか、一度 `Trust` する。その版以降は不要。
一覧に足す指紋は、署名に使う証明書の指紋（`PLY_WIN_CERTIFICATE_SHA1`）。鍵を替えるときは、新しい指紋を足した版を古い鍵で署名して先に配り、その後で新しい鍵の版を出す（先に新しい鍵の版を出すと、今の利用者は更新を受けられない）。
公開証明書の信頼と SmartScreen の評価は別であり、警告が消えることは保証しない。
証明書の削除・切替は利用者が対象の拇印を確認して行う。正式署名への切替時も更新検証を行う。

### 正式な配布環境

コードと配布先は public リポジトリ `OzEngineJP/pleiad` にまとめ、Releases で配布する（2026-10-16 に `tekalu1/pleiad` から移した）。
正式配布のCIは `github.repository` をアップロード先として使う。アプリに焼き込む更新フィードは別に決める（下記）。

ソースリポジトリの GitHub Environment `desktop-release` に必要な値を設定する。
Environment に必要なレビュアーとタグ制限を設定し、秘密情報は信頼するリリースタグだけに渡す。

| 種別 | 名前 | 内容 |
|---|---|---|
| Actions自動提供 | `GITHUB_TOKEN` | 下書き登録・公開・段階配信のジョブだけ `contents: write`。配布専用PATは不要 |
| Variable | `PLY_WINDOWS_SIGNING` | Windowsの署名方式。`none`（無署名。下記「無署名への移り方」の手順で）・`pfx`・`azure`。ローカルでは `store` も対応。`Evaluation release` は `none` でなければ自己署名で出す |
| Variable | `PLY_WIN_PUBLISHER` | Windows証明書のCommon Nameと完全一致する発行元。更新時にも検証 |
| Secret | `WIN_CSC_LINK` / `WIN_CSC_KEY_PASSWORD` | `pfx` 用の証明書とパスワード。ローカルでは `CSC_LINK` / `CSC_KEY_PASSWORD` |
| Variable | `PLY_AZURE_ENDPOINT` / `PLY_AZURE_ACCOUNT` / `PLY_AZURE_PROFILE` | `azure` 用のHTTPSエンドポイント・署名アカウント・証明書プロファイル |
| Secret | `AZURE_TENANT_ID` / `AZURE_CLIENT_ID` / `AZURE_CLIENT_SECRET` | `azure` 用の署名権限を持つサービスプリンシパル |
| Secret | `MAC_CSC_LINK` / `MAC_CSC_KEY_PASSWORD` | Developer ID Application証明書とパスワード |
| Secret | `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID` | Apple公証の資格情報（`Evaluation release` は App Store Connect の API キー。上記「macOS の配布」） |

Windowsのハードウェア証明書は、署名用端末で `PLY_WINDOWS_SIGNING=store` と証明書のthumbprint `PLY_WIN_CERTIFICATE_SHA1` を指定する。
Windows証明書ストアに秘密鍵へのアクセスを持つ証明書・プロバイダーが必要。GitHubの標準runnerへUSBトークンを持ち込むフローは含まない。
新規契約の前に所在地と個人・法人区分を確認する。Microsoft Artifact SigningのPublic Trustは日本の法人が対象だが、個人は米国・カナダのみ（2026-09-18確認）。
対象外の場合は、その所在地・区分に対応する認証局のハードウェア署名を選ぶ。PFXは利用できる既存契約向けで、秘密鍵の書き出しを前提に新規契約しない。
AzureにはCertificate Profile Signerの権限とPublic Trustプロファイルを用意し、発行元名を証明書に合わせる。
本人確認・証明書発行・契約は未実施。設定を追加しただけでOSに信頼される署名になるわけではない。
現実の資格情報をコード・CLI引数・成果物・アプリに埋め込まない。CI用の書き込みトークンを利用者へ配らない。
証明書が未設定の場合に、未署名で公開へ進むフォールバックはない。無署名は `PLY_WINDOWS_SIGNING=none` を明示したときだけ。

アプリに焼き込む更新フィード（`app-update.yml` の owner/repo）は `PLY_RELEASE_REPOSITORY`、未指定なら `OzEngineJP/pleiad`。`GITHUB_REPOSITORY` からは導かない。
0.14.2 までの版は `tekalu1/pleiad` を焼き込んでいる。GitHub は移したリポジトリの旧い名前を転送する（API は 301 で `/repositories/<id>/…` へ、配布の URL は新しい名前へ）ので、その版も新しい場所の更新を受け取る（`desktop/update-auth.cjs` の取得は転送をたどる。2026-10-16 に試験用のリポジトリで確かめた）。**`tekalu1` の下に `pleiad` という名前のリポジトリを作らない**（転送が切れ、0.14.2 までの版の更新が止まる）。
アップロード先（`GH_REPO`）は Actions の `github.repository`。フィードとアップロード先を分けることで、別リポジトリの Actions で作った版も `OzEngineJP/pleiad` を見に行く。
Actionsは `PLY_RELEASE_REPOSITORY` Variableや `PLY_RELEASE_TOKEN` Secretを参照しない。

## サインイン時の起動

設定 › 全般 › 常駐の「サインイン時に Pleiad を起動する」（既定オフ）。委譲のホストの PC が再起動したあとも Pleiad が上がるようにする。

- 登録: Windows は `HKCU\...\Run` に `process.execPath`（インストーラーが置く `$INSTDIR\Pleiad.exe`。改名前の版が書いた値は、名前が旧い AUMID `jp.ply.desktop` の Run の値で、起動のたびに今の名前・今の exe へ引き継いで旧い値を消す）と `--hidden`。版ごとの実行場所ではなく main の exe なので、更新（無停止の更新を含む）をまたいでも有効で、古い版のパスは残らない。入れ先が変わった再インストールで古いパスが残ったときは、起動のたびに今の exe へ直す
- 状態: 画面は毎回 OS から読む。ほかの道で外されればオフに見える。タスクマネージャー・Windows の設定で無効にされた登録は、オフのまま「無効になっている」と出す
- `--hidden` の起動: 窓を前面に出さない。トレイに残る状態なら窓を出さず、無ければ最小化。画面からの再起動・更新後の起動は窓を出す
- 対象: インストールした Windows / macOS 版。Store 版・開発起動・Linux は対象外（設定を出さず、`launchAtLogin` のオンは断る）
- 実機で確かめる手順（2 台目の PC）: 設定をオン → タスクマネージャーの「スタートアップ アプリ」に Pleiad が出る → サインアウト・サインインで窓なしで上がりトレイ（または最小化）にいる → 更新後も同じ項目が有効 → 設定をオフにすると項目が消える。レジストリは `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` の値を読むだけにする

## 製品名と識別子

表示名・配布物・内部の名前は Pleiad（`pleiad`）にそろえる（**目標の形**。段階は Issue #134。次で、どこまで入ったかを分ける）。

- N+1 で入る（mac はこの文書の「mac の橋」、Windows は「改名前の内部名の版から上がるときの引き継ぎ」）:
  - mac: bundle id と mac の appId は `dev.pleiad.desktop`、mac の userData は `appData/Pleiad`
  - Windows: appId は `dev.pleiad.desktop`（新しい GUID `9981391c-98cf-550f-9988-a89c2581609e`）、実行ファイル `Pleiad.exe`、入れ先 `Programs\Pleiad`
- 改名前の版からの更新とデータを保つため、まだ変えていない（目標だが未導入）: `package.json` の `name: agent-host`、署名証明書の発行元名（`CN=Ply Evaluation …`）、データの置き場（今は `~/.agent-host`、目標 `~/.pleiad`）、runtime（目標 `%LOCALAPPDATA%\pleiad-runtime`）、環境変数（今は `PLY_*`・`AGENT_HOST_*`、目標 `PLEIAD_*`）、MCP のサーバー名とツール名（目標 `pleiad_*`）、Codex の provider id（目標 `pleiad_<id>_<hash8>`）。入った版からこの文書を「入った」に書き換える

旧名（`agent-host`・`ply`・`AGENT_HOST_*`・`PLY_*`・`~/.agent-host`・`Ply.exe`・`jp.ply.desktop`）を読むのは `core/legacy-names.mjs` と `desktop/identity-move.cjs` だけ（N〜。外す条件は `docs/decisions/<日付>-rename.md`）。

外した後も消さないもの:

- `desktop/identity-guard.cjs`（旧の置き場だけがある PC を見つけて止める）
- Windows のインストーラーの、旧い GUID（`6cc4cb2e-…`）の入れ物を片付ける処理（何版を飛ばしても上がれるように）
- Codex の会話は、記録された provider id で再開する（古い会話の記録には `ply_` が残る）
- 旧いキーチェーンの項目（`agent-host Safe Storage`）。mac の N+1 は読むだけで、消さない

mac の bundle id は N+1 で変えた。Squirrel.Mac は id の違う更新を断るので、N が id をまたいで入れ替え、新しい id の版は `pleiad-mac.yml` を読む。`latest-mac.yml` は N+2 まで N を指す（N の zip を毎回付け直す。「mac の橋」）。
認証局の署名へ移るときは、その発行元名を先に `desktop/update-trust.json` の `publishers` に足した版を配る（「更新の確かめ（Windows）」）。旧リポジトリ（非公開）からは橋渡し版を一度だけ配り、以後は `tekalu1/pleiad` から更新する。

## mac の橋（bundle id の付け替え）

内部名の移行（Issue #134）で mac の bundle id を `jp.ply.desktop` から `dev.pleiad.desktop` へ替える。Squirrel.Mac は bundle id の違う更新を、署名の確かめより前に断る。そのため旧 id の版（N）が、新 id の版を自分で取り、確かめ、入れ替える。ここに書くのは、N 側の仕組み（`desktop/mac-bridge.cjs`・`desktop/mac-bridge-swap.sh`）と、新 id の版（N+1）側の仕組み（`desktop/mac-migration.cjs`・「N+1（新 id の版）の流れ」）。

版 N（`MAC_BRIDGE_VERSION`。今は `0.49.0-beta.7`）は、昇格しない橋（#399）を含む、旧 id の最初の公開版。beta.2〜beta.6 は橋を持つが昇格する古い形（`osascript` で管理者の確認を出す・root 所有に直す）で、root 所有の入れ先では管理者の確認の後に App 管理で失敗して繰り返す恐れがある。`latest-mac.yml` は N で止まる（N+1 の後は動かない）ので、N を古い橋の版にすると、N より前の版（0.48.0 など）はその古い橋を持つ版へ上がり、そこから N+1 に入って失敗する。N を #399 を含む版にして、これを避ける。

N+1 を出す前の条件（順に）:

1. N（`v0.49.0-beta.7`）を main から Release に出す。N のソースの `desktop/mac-bridge.cjs` と `desktop/mac-bridge-swap.sh` に昇格（`osascript`・`sudo`・`chown`・`elevate`）が無いこと
2. 古い beta（beta.2〜beta.6）の橋に当たる人（古い beta のまま開き直していない、かつ app の持ち主が root で利用者が書き込めない人）がいないと見込めるか、当たっても DMG からの入れ直しで済むなら、待たない。待っても、ほかの人が開き直したかを確かめる手段が無く、待つことでは危険を無くせないため。
3. N+1 の `pleiad-mac.yml` を公開する（版 N+1 の Mac のリリースノートに「更新で管理者のパスワードを聞かれて失敗したときは、DMG から入れ直してください」を入れる）

残るリスク: N を受け取らないまま N+1 の公開を迎えた beta.2〜beta.6 の利用者は、古い橋で入れ替えを試す。特に app の持ち主が root で利用者が書き込めない環境では管理者のパスワードの確認後に失敗しうるが、待ってもほかの人が開き直したかを確かめる手段は無く、待つことでは危険を無くせない。当たったときは DMG からの入れ直しで復旧する。

公開のジョブの守り: 公開のジョブの `Merge macOS builds`（`scripts/release-mac-merge.mjs`）は、N より後の版を出す前に `assertBridgeReady`（`scripts/mac-bridge-release.mjs`）を走らせ、(a) `v<N>` のタグがその checkout にあること (b) そのタグの `desktop/mac-bridge.cjs`（`osascript`・`sudo`・`chown`・`elevat…`）と `desktop/mac-bridge-swap.sh`（`osascript`・`sudo`・`chown`）に昇格が残っていないこと、を確かめ、崩れていれば止める。N の Release が無いときは、続く N の zip の添え直し（`reattachBridgeAssets`）が止まる。α の利用者は β・安定版（`v*`）も受け取り、旧 id の `latest-mac.yml` は N で止まるので、旧 id の α（古い橋）の利用者は旧 id の feed から #399 入りの版を受け取れない。そのため、出す版より小さい版のうち公開済みの一番新しい α のタグ（`alpha-v*`）の橋にも、α でない版を含めて同じ確かめをかけ、古い橋のままなら止める（0.49.0-beta.x は 0.49.1-alpha.1 より小さいので止まらず、0.49.1 や 0.50.0 のように α より大きい版が止まる）。守りが見るのはタグのソースで、配った Release の中身ではない（N の zip が本当にそのタグから作られたことは、手で、N の Release の `BUILD-INFO.json` の `sourceCommit` がそのタグの commit と同じことを見て確かめる）。

α（`alpha-v<版>`）の条件: 旧 id の α（`0.49.1-alpha.N`。integ ブランチ `integ/stage2-beta1` から出す）のうち、#399 を取り込む前に組んだ物は古い橋を持つ。新 id の α の N+1 を `pleiad-alpha-mac.yml`（名前は `macFeedNames('alpha')`）で出す前に、次の順で進める。main を丸ごと integ に取り込まない（#365 が main に入った後では新 id まで入り、旧 id の α を作れなくなる）。

1. integ に、#399 を含み #365 を含まない commit（例: `v0.49.0-beta.7` のタグの commit）を先に取り込む
2. その上で旧 id の α を 1 つ出す（待つ日数は条件にしない。β と同じく、古い橋に当たる人がいないと見込めるか、当たっても DMG からの入れ直しで済むなら待たずに次へ進む）
3. その後で #365 を integ に取り込み、新 id の α を出す

公開のジョブの `assertBridgeReady` は、α の公開（と、α より大きい β・安定版の公開）で、N のタグに加えて、公開済みの一番新しい α のタグ（出す版より小さい物）の橋にも同じ確かめをかけ、古い橋のままなら止める。

- 入口: 最新の Release に `pleiad-mac.yml`（`bundleId` と zip の `sha512`）があり、その id が自分と違うときだけ橋に入る。無い間は今までどおり `latest-mac.yml` で更新する。自動確認・自動ダウンロードは常にオンで（設定は無い）、橋の版も見つけたら取る。入れ替えは「再起動して更新」で行う。入れ先は `/Applications/Pleiad.app` か `~/Applications/Pleiad.app` のときだけ（名前を変えた app・別のフォルダー・App Translocation の中では橋に入らず、今までの案内になる）。すでに新しい id の版は橋に入らず、配布先の API も呼ばない。公開の配布先では `api.github.com` の一覧を ETag で覚え、2 回目からは `If-None-Match` を付ける（304 は上限に数えられない）
- 取得と確かめ（取った直後）: zip を取って sha512 を照合し、`ditto -x -k` で一時の場所へ展開してから、次の 3 つが全部通ったときだけ次へ進む。1 つでも落ちたら止めて、今の版は何も変えない。(1) `codesign --verify --deep --strict` (2) `codesign -R=` で「id が期待どおり・Apple の署名・Developer ID の印（`certificate 1[field.1.2.840.113635.100.6.2.6]`）・Team が `84HT58865U`」 (3) `spctl -a -t exec`。さらに展開した Info.plist の id と版が feed と合うことも見る。id と Team は試験用の署名つきの版にだけ package.json の `macBridge`（`bundleId`・`teamId`）を焼き込む。配る package.json は `macBridge` を持たない（単体試験が確かめる）
- 入れ替え: 「再起動して更新」で、本体が（1）取った .app に 3 つの確かめをもう一度通し、（2）入れ替えの作業場所の名前（入れ先と同じフォルダーの `.Pleiad.app.bridge.<乱数>`）を決め、入れ替え中の記録（`legacy-app/.swap-in-progress.json` の `{target, work, at}`）に書き、（3）スクリプト（`desktop/mac-bridge-swap.sh`）の本文を `/bin/sh -c "<本文>" sh main …` で切り離して起こす。名前を本体が決めるのは、復元が作業場所の場所を知れるようにするため。スクリプトは path で走らせない（利用者が書き換えられる場所のファイルを切り離した段に走らせないため）。本文は ASCII だけで、先頭で `PATH=/usr/bin:/bin:/usr/sbin:/sbin` に固定する。動いている版が終わるのを待ち（上限 120 秒。固まっていれば何もせず終える）、使う人の権限で `legacy-app` を用意して前の旧い版を片付ける
- 管理者権限が要る入れ先: 判定は 2 段。確認（30 分ごと）・入れ替えの直前は軽い確かめだけ（入れ先のフォルダーと app 本体が書けるか、app 本体の持ち主が今の利用者か）。中の全部の項目（7,000 件超の lstat）が今の利用者の持ち物かを見る全件の走査は、zip を落とす前に行う。「要らない」の結果は版ごとにその起動の間持つ（走査は 1 回）。「要る」の結果は軽い確かめで 6 時間（`RESCAN_MS`）だけ持ち、それが過ぎた後の確認で全件を取り直す（落とす前の走査も取り直すが、止まっている間は本体が zip を落とさないので、アプリ経由で解けるのは 6 時間後の確認か再起動）。利用者が持ち主を直す・root の項目を消したら、そのどちらかで橋に戻れる（案内は版ごとに 1 回のまま繰り返さない）。書けない・持ち主が違う・読めない所があれば、入れ替えも昇格もせず、DMG からの入れ直しの案内（配布先のページを開くボタン付き）を同じ版で 1 回だけ出す。橋が N+1 を見つけたまま止まったときは、確認は null ではなく止まった印（`{ blocked: true, reason: 'admin', version, guidanceUrl }`）を返し、`updates.cjs` は electron-updater に確認させず（`latest-mac.yml` の運用に依らない）、案内の文面を error として残す。案内した版は `<appData>/Pleiad/bridge/bridge-admin-guidance.json` に記録する。印を `<appData>/Pleiad` の直下に置くと、`PRESERVED_ENTRIES`（`legacy-app`・`bridge`）に無いため、N+1 の初回起動で identity-move が中途半端な新フォルダーと見なして `Pleiad.stray-<時刻>` へ脇へ置いてしまう。そのため印は `bridge/` の中に置き（zip の作業場所は `bridge/stage/`）、直下に置いていた旧い版の印は、読んで消す。入れ替えのスクリプトは常に利用者の権限で走り、`osascript`・`sudo`・`chown` は使わない。取った .app は利用者の持ち物なので、root の持ち物へ直す段も旧い版へ所有者を付け替える段も無い。起こす直前（`launchSwap`）は軽い確かめで、変わっていれば取った物を捨てて止める。スクリプト側の `needs_admin` は、判定の後で権限が変わったときの最後の関所で、昇格はしない。ここで止まったときは何も試していないので、失敗の印の `step` は `admin`（`swap` ではない）。次の起動は「戻した」ではなく、同じ DMG の案内（`markGuided` で、その版を案内済みなら出さない）にする
- 失敗: どの段階でも旧い版を入れ先へ戻して起こし、失敗の印（`<appData>/Pleiad/bridge/bridge-failed.json`。`step` は `verify`・`swap`・`restore`・`admin`（入れ替えの最後の関所で止まった。上の管理者権限の項）。昇格を持っていた旧い版が書いた印では `cancelled`）を残す。次の起動で DMG から入れ直す案内（配布先へのリンク付き）を 1 回だけ出す。昇格を持っていた旧い版が残した `cancelled` の印だけは、入れ直しの案内ではなく「もう一度」の案内になる。取った .app は、どの失敗でも消す（もう一度は取り直す）。zip は展開できた時点で消すので、入れ替えの後に残るのは空の `bridge/stage/extracted/` だけで、途中で止めた取得の `update.zip` が残ることがある。どちらも N+1 の最初の起動（`migrateSecretKeys`。済んだ印の起動も、暗号化が使えない起動も含む）が `bridge/stage/` ごと消す。失敗・案内の印と `legacy-app` は消さない。戻す `mv` も失敗したときは、旧い版を含む作業場所を消さず、記録も残す
- 起動時の復元: 入れ替え中の記録があるときだけ働く。記録の入れ先が決まった 2 か所のどちらかで、そこに何も無いとき、記録の作業場所（入れ先と同じフォルダーの `.Pleiad.app.bridge.<英数字>`。形が合わなければ無視する）の `old.app`、無ければ `legacy-app/Pleiad.app` を、記録の入れ先へ戻す（入れ替えの入れ先と戻す先がずれない）。記録だけがあり入れ先が実在するときは、記録を片付けるだけ。旧い版の置き場があるだけでは動かさない。`legacy-app` と `bridge` は userData の移動（`desktop/identity-move.cjs`）が中途半端なフォルダーと見なさない
- `--pleiad-legacy-secrets`: N+1 が旧い userData の暗号化された秘密を読むための入口。N が、渡された暗号文を自分の safeStorage で復号し、標準出力へだけ 1 行の JSON で返す（ファイルには書かない）。入力は標準入力の `{"items":[{"id","ciphertext"(base64)}]}`、出力は `{"ok":true,"items":[{"id","value"}|{"id","error"}]}`。頼まれなくても平文を返す入口なので、stdin を読む前に次が全部そろったときだけ答える。そろわなければ `{"ok":false,"error":"forbidden"}` で終了コード 1（鍵束にも触らない）。(1) macOS である (2) 実行ファイルの実体が `<appData>/Pleiad/legacy-app/Pleiad.app/Contents/MacOS/` の中（`/Applications` の版は答えない。symlink は実体で比べる）(3) 親のプロセスが、新しい id・Team で署名された実物（`codesign --verify -R=<要件> <親の pid>`。pid を指して動いている実物を確かめる。親が先に終わって pid 1 になっていても答えない）。(3) が本当の関所で、(1)(2) は絞り込み。呼ぶ側は N+1 の移行（PR-6）
- PR-6 の受け入れ条件: 移行が済んだら `legacy-app` を直ちに消す（N+1 が、旧い userData の秘密を移した直後に消す。入口を開けておく時間を移行の間だけにする）。消すと上の入口は (2) で答えなくなり、入口が閉じる。消えていることと、移行の直後に消す順序は `tests/unit/mac-migration.mjs` が確かめる（実装は `migrateSecretKeys`）
- 署名つきの確かめ（計画 §6.1）: 署名・公証の鍵は `environment: release`（main と `v*` タグ）にだけあり、PR からは走らせられないので、この PR では仕組みだけを入れ、署名つきの通し試験は入れていない。単体試験は署名・展開・取得を身代わりにして、コマンドの組み立て・段階ごとの失敗・管理者の段の再確認（書き換えた取った .app を弾く）・最初の `mv` の失敗・TERM/HUP/INT・入れ替え中の記録からの復元・空白を含む path・待ちの上限・`cancelled` の印・関所を確かめる。入れ替えのスクリプトは macOS・Linux・WSL で本物の `sh` で走らせる（root では身代わりを効かせない作りのため、root で走るときは省き、その旨を表示する）
- 残り: (a) 入れ替えの隙間（旧い版を動かしてから新しい版を入れるまでの数瞬）を無くす、署名つきの小さな補助（`renamex_np(RENAME_SWAP)` で 2 つの .app を原子的に入れ替える）は別の PR。利用者が書き換えられる場所ではなく、旧い版の中（署名された物。利用者の持ち物で、昇格はしない）から呼ぶ形にする (b) `--pleiad-legacy-secrets` の関所は、署名された親が `ELECTRON_RUN_AS_NODE`（この製品自身が使うので fuse で閉じられない）で別のコードを走らせて呼ぶ道を塞げない。確かめた後に親が入れ替わる隙は、`codesign` の後に親の pid を取り直して塞いでいる。残りの道は、`legacy-app` を移行の直後に消すことで開けておく時間を縮める
- 署名つきの通し試験（ワークフロー `Mac migration test`、`scripts/mac-migtest/`）: PR では走らない。main から手で動かす（`gh workflow run mac-migration-test.yml --ref main`。`environment: release` の署名・公証の Secrets を使い、動かせる人は `Evaluation release` と同じ）。試験用の id（`dev.pleiad.migtest.old` → `dev.pleiad.migtest.new`）・製品名 `PleiadMigTest`・Team は本物と同じ・データの置き場（`~/.pleiad-migtest`・`~/Library/Application Support/PleiadMigTest` ほか）は、ビルド時に焼き込んで本物と分ける（`assertMacMigtestIsolated` が重なりを止める）。流れは、macos-15 で 旧 1.0.0（橋なし）・旧 1.0.1（橋あり）・新 2.0.0 を署名・公証して作り、署名と `spctl` を確かめ、runner の上の手元の HTTP feed（`latest-mac.yml`・`pleiad-mac.yml`）で次を流す。結果は `mac-migtest-report/summary.json` と Job summary
  - a. 1.0.0 → 1.0.1 が Squirrel で通る。b. 1.0.1 → 2.0.0 を Squirrel に渡すと断られる（旧版のまま）
  - c. 橋が `~/Applications` の入れ先を、利用者の権限で入れ替える（`legacy-app` に旧 1.0.1 が残り、入れ替えの記録が消える）。root 所有にした `/Applications`（試験の準備にだけ sudo を使う）では、zip を落とさず・昇格せず、DMG の案内（`admin-guidance`）で止まり、入れ先は旧 1.0.1 のまま root 所有のまま
  - d. sha512 違い・署名の id 違いの zip を断り、入れ先は変わらない。入れ替えの途中で TERM を送ると旧い版が戻る。KILL したときは、次の起動の復元（別の実行ファイル）が旧い版を戻す
  - e. 旧 1.0.1 が safeStorage で書いた秘密を、署名済みの新 2.0.0 を親にして `legacy-app` の子が読める。親が署名なし・実行ファイルが `legacy-app` の外のときは `forbidden`
  - 確かめられない所: ブラウザーでダウンロードした .app の隔離属性と provenance、利用者所有の入れ先での App 管理の扱い、Keychain の確認の窓（出れば親の 45 秒の時間切れ `timeout-or-prompt` で分かる。runner には答える人がいない）。これは §6.2 の実機で確かめる
  - 落ちたときの読み方: 落ちた項目は、実行のステップのログに折りたたみ（`[項目名] failure`・`run: …`・`processes`・`Squirrel / ShipIt`・`folders`）で記録が出る（a・b は Squirrel と ShipIt のログ・ShipIt の状態・launchctl も。秘密の暗号文・値は出さない）。大きい artifact を落とさなくても原因が読める。項目の中の確かめ（e の「秘密が読めるか」「署名のない親を断るか」「legacy-app の外を断るか」）は 1 つずつ Job summary に出し、片付けの失敗は警告として別に出す（片付けの失敗で結果を失わない）
  - 試験用の feed の落とし穴: electron-updater は mac で `channel` に `-mac` を足して `latest-mac.yml` を取りに行く。試験用の設定に `channel: latest-mac` を書くと `latest-mac-mac.yml`（404）を取りに行き、a の更新が始まらない。channel は書かない（既定のまま）
  - artifact は 2 つ（保存 7 日）。`mac-migtest-report`（小さい結果。`summary.json`・項目ごとの JSON。落ちても残る）と `mac-migtest-artifacts`（大きい。署名した 3 版）
  - `mac-migtest-artifacts` の中身: `old100-arm64.zip`・`old101-arm64.zip`・`new200-arm64.zip`、各版の dmg、`latest-mac.yml`（→ 旧 1.0.1）・`pleiad-mac.yml`（→ 新 2.0.0）、`manifest.json`。`mac-migtest-report/` に各項目の記録。実機で §6.2 A・B を手で試すときは、dmg（旧 1.0.0 か 1.0.1）を入れ、zip と 2 つの yml を同じフォルダーに置いて配り（橋の feed は https が要るので、https の配り先か、通し試験と同じ `migtest-mode` の差し替えを使う）、この 2 つの yml が指す版へ更新させる
- 実機での確かめ（計画 §6.2 A）: (1) 旧 id で署名した版を `/Applications` に入れる (2) 試験用の id で署名した zip と `pleiad-mac.yml` を Release に載せ、`macBridge` で試験用の id・Team に向ける (3) 確認 → ダウンロード → 「再起動して更新」で入れ替わり、新しい版が起動し、旧い版が `legacy-app` に残る (4) 入れ先が root 所有のときは zip を落とさず、パスワードを聞かず、DMG の案内が 1 回出て、app は変わらない (5) 署名を壊した zip で、旧い版のまま案内が出る (6) 入れ替えの途中で止めて再起動すると旧い版が戻る

### N+1（新 id の版）の流れ（Issue #134 PR-6 の mac の部分・PR-7m）

N+1 は `mac.appId` が `dev.pleiad.desktop`（`electron-builder.yml` の `mac:` の中だけ。Windows の appId は PR-7w）。更新の経路・秘密の書き直し・片付けは、アプリ自身の bundle id（`isNewIdApp`。`Info.plist` の `CFBundleIdentifier` が `dev.pleiad.desktop`）で決める。ビルドの種類では決めない。

- 2 つの feed: `pleiad-mac.yml`（新 id の zip を指す。`bundleId` の欄つき。N+1 が読み、N の橋も読む）と `latest-mac.yml`（N の zip（旧 id）を指したまま止める。N より前の版が読む）。リリースのワークフロー（`scripts/release-mac-merge.mjs`）が両方を作り、`scripts/release-artifacts.mjs` と `scripts/release-feed.mjs`（公開後の確認）が、`latest-mac.yml` が N の版であること・`pleiad-mac.yml` に `bundleId` があることを確かめる。**N より後の版は新しい feed（`pleiad-mac.yml` と、ほかの channel の `pleiad-<channel>-mac.yml`）が必須**で、欠けたまま公開できない（`latest-mac.yml` に新 id の版が載ったままになり、旧 id の版が id の違う版を入れて壊れるため）。公開後の確認も、N より後の Release に mac の zip・dmg があるのに新しい feed が無ければ失敗にする。旧い feed（`latest-mac.yml`）は N より後の版では常に `assertFrozenOldFeed` を通す。N 自身・N より前の版は今までの単一の feed の形のまま
- N+1 の読み先: `desktop/update-auth.cjs` の `prepareUpdateCheck(…, { macNewId })`。新 id の版だけ provider が替わる（非公開の配布先は `newestReleaseProvider`、公開は `channelGitHubProvider`）。electron-updater の公開の配布先（`GitHubProvider`）は `getDefaultChannelName()` でなく `getCustomChannelName(updater.channel)` で名前を決め（`Updates.applyChannel()` が常に `latest`・`beta` を入れる）、取れなければ `getDefaultChannelName()` へ戻る。そのため両方を `desktop/mac-feeds.cjs` の `newFeedChannelName` に結ぶ。`beta` と `latest` は同じ既定の `pleiad-mac.yml`（Release は `pleiad-mac.yml` だけを出し、beta か安定版かは `allowPrerelease` で決まる）、ほかの channel（alpha など）は `pleiad-<channel>-mac.yml`。`prepareUpdateCheck` に渡す `channel`（既定でないもの）は `updater.channel` より優先。旧 id の版は今までどおり `latest-mac.yml`。α の Release（タグ `alpha-v…`）を選んだときの入口は `pleiad-alpha-mac.yml`（選んだ Release の種類から `desktop/release-channel.cjs` の `feedName({ identity: 'new' })` が決める。名前は `macFeedNames` 経由）。公開の配布先（`GitHubProvider`）は α の Release を選べない（α を選ぶのは非公開の配布先の `NewestReleaseProvider` だけ。main の仕組みのまま）
- 読み先の試験は、本物の provider の `getLatestVersion()` を偽の HTTP で動かし、`updater.channel` を `latest`・`beta`・`alpha` に変えて、実際に読みに行った feed のファイル名を 1 つずつ確かめる（`tests/lib/mac-feed-probe.mjs`。`getDefaultChannelName()` を直接呼ばない。取れずに既定へ戻る経路で偶然 `pleiad-mac.yml` に着く形は許さず、読みに行ったのが 1 つだけであることも確かめる）
- N の zip の付け直し（S3 = N+2 まで。計画 Q15）: electron-updater の自前の provider は、最新の Release の中から名前でファイルを探す。そのため、毎回のリリースに N の zip（arm64・x64）と blockmap を付け直さないと、N より前の版の更新が壊れる。`scripts/mac-bridge-release.mjs` の `reattachBridgeAssets` が、N の Release から `gh release download`（`ghDownload`）で取り、(1) N の `latest-mac.yml` の版が `MAC_BRIDGE_VERSION` と同じ (2) `files` の zip の名前が安全（`.zip` で区切りを含まない）。electron-builder が書く版 N の `.dmg` 項目（`Pleiad-<N>-mac-*.dmg`）は形式だけ確かめて添え直さず、出力の feed の `files` からも除く（配布済みの旧 id の版は `PrivateGitHubProvider.resolveFiles` が feed の `files` 全件が Release に在ることを求めるため。想定外の拡張子・別版の dmg・zip 以外を指す `path` は止める） (3) zip ごとに feed の `sha512` と一致 (4) arm64・x64 の zip の両方がある (5) 今回の成果物と名前がぶつからない、を全部確かめてから `latest-mac.yml`（N の feed から dmg 項目を除いた内容）と一緒に出力へ置く。1 つでも崩れたらリリースを止める
- N の版は 1 か所: `scripts/mac-bridge-release.mjs` の `MAC_BRIDGE_VERSION`（既定 `0.49.0-beta.7`。昇格しない橋 #399 を含む最初の旧 id の版。上の「N+1 を出す前の条件」）。N より新しい版だけが付け直す（`bridgeApplies`）。N 以前の版（beta.2〜beta.6 を含む）は今までどおり `latest-mac.yml` だけ。S3（N+2）で付け直しをやめるときは、`mergeMacReleases` に `bridge` を渡す所と、`latest-mac.yml` の検査を外す
- feed のファイル名は 1 か所: `desktop/mac-feeds.cjs` の `macFeedNames(channel)`（アプリも公開のスクリプトも、ほかの場所に名前を書き写さない。α の配布の仕組み `desktop/release-channel.cjs` の `feedName`（mac は `identity` が `old` なら旧 id の feed、`new` なら新 id の feed）・`feedFile`・`newIdFeedFile`・`allFeedFiles` も、mac の名前は `macFeedNames(builderChannel(種類))` から決める。種類と channel の対応は、β・安定版が既定の channel（`latest`）、α が `alpha`。`tests/unit/mac-feed-channels.mjs` が書き写しを検査する）。channel は既定が `latest`（beta の版もここ）。名前は、既定が `pleiad-mac.yml`・`latest-mac.yml`、ほかの channel（alpha など）が `pleiad-<channel>-mac.yml`・`<channel>-mac.yml`（channel は英小文字と数字だけ。`pleiad` は使えない）。channel を足すときは、呼び出し側に `channel` を渡すだけでよい（`mergeMacReleases` の第 5 引数・環境変数 `MAC_UPDATE_CHANNEL`・`prepareUpdateCheck` の `channel`）。公開前後の検査（`release-artifacts`・`release-feed`）は、配布物にある feed を channel ごとに見て、版の種類が持つ名前以外（別の種類の旧 id・新 id の feed）が載っていれば止める。α の版は `alpha.yml`・`alpha-mac.yml`（N のまま）・`pleiad-alpha-mac.yml` を載せ、`latest*.yml`・`pleiad-mac.yml` は載せない。β・安定版の Release に `alpha*.yml`・`pleiad-alpha-mac.yml` は載せない
- 旧 id の feed（`latest-mac.yml`・`<channel>-mac.yml`）は、どの channel でも版 N のまま。新 id の版・`bundleId`・新 id の zip を載せない。`assertFrozenOldFeed` が、付け直し・公開前・公開後の 3 か所で同じ決まりを確かめる。版 N は既定の channel だけで公開されたので、N の zip の取り元は N の `latest-mac.yml`、置き先の名前だけが channel の旧 id の feed になる
- 旧 id のまま α を入れている人: 橋（`desktop/mac-bridge.cjs` の `offerFor`）は「配布先の版が今の版より新しい」ときだけ入る（`semver.gt`）。α の番号は β・安定版より新しい（`X.Y.(Z+1)-alpha.N`）ので、新 id の β・安定版が今の α より古ければ橋は断り、版を下げる入れ替えをしない。新 id の α の入口は `pleiad-alpha-mac.yml`（`prepareUpdateCheck` / `fetchBridgeFeed` の `channel: 'alpha'`）。橋の取り口も、`updater.channel` が `alpha` のときは `alpha-v` のタグを候補に入れ（`check` の `alpha` 引数 → `bridgeFeed(allowPrerelease, { alpha })` → `fetchBridgeFeed`）、選んだ Release の種類の新 id の feed（β・安定版は `pleiad-mac.yml`、α は `pleiad-alpha-mac.yml`）を取る。α を受け取らない人には α の Release を見せない
- 起動の流れ（`desktop/main.cjs` の呼び出しは小さな関数に分けてある）:
  1. `applyMacIdentity`（`desktop/mac-migration.cjs`。import 直後）: mac・配布版・新 id・`--pleiad-legacy-secrets` でないときだけ、`app.setName('Pleiad')`（safeStorage の鍵束の項目が `Pleiad Safe Storage` になる）にし、`desktop/identity-move.cjs` の `moveUserData` で userData を `<appData>/agent-host` → `<appData>/Pleiad` へ移す。旧い版が動いていれば（`old-alive`）何も動かさず終わる（旧い版に 2 つ目の起動が届く）。データの置き場（`~/.agent-host`）は動かさない。通し試験のビルド（`pkg.migtest`）は何もしない
  2. `settleMacSecrets` → `migrateSecretKeys`（起動の `boot()` の中、秘密を読む前）: 旧い鍵（`agent-host Safe Storage`）で暗号化された秘密を、新しい鍵で書き直す（下の「秘密の書き直し」）
  3. `followUpMacMigration`（i18n の初期化の後）: 入れ直しになったときの案内（`guideRelogin`）と、片付け（`settleMacCleanup` → `cleanupOldIdentity`）。片付けは 1 回だけ（`<userData>/mac-identity-cleanup.json`）で、旧 id の `Caches/jp.ply.desktop`・`Caches/jp.ply.desktop.ShipIt`・`Preferences/jp.ply.desktop.plist`・旧い更新の保存先 `Caches/agent-host-updater`（今の保存先と同じでないときだけ）を消す（旧 id の許可の行は消さない。旧い app が消えた後は `tccutil reset` が `No such bundle identifier` で必ず失敗する）。走った起動だけ、画面収録・アクセシビリティ・マイクの許可し直しの案内を出し、設定（画面収録）を開く
- 秘密の書き直し（`migrateSecretKeys`）: 対象は `enc: 'safeStorage'` の項目を持つ秘密のファイル（データの置き場と userData の `remote-hosts`。`DATA_SECRET_FILES`・`USER_DATA_SECRET_FILES`）。書き直したファイルには `sealedBy: 'Pleiad'` を付け、元のファイルは `<ファイル>.legacy-key.bak` に 1 つだけ残す（書くのは一時ファイル + rename・モード 0600・ファイルごとのロック）。新しい鍵で開ける暗号文と `sealedBy` つきのファイルは送らない
  - 道 1（主）: `legacy-app` の旧い版を `--pleiad-legacy-secrets` の子として起こし、暗号文を標準入力で渡して平文を標準出力で受ける（平文はディスクに書かない。確認の窓は出ない見込み）。子は N の関所（上の `--pleiad-legacy-secrets`）が、新しい id の親だけに答える。受けた平文が JSON として読めない項目は書き直さない
  - 道 2（落ちどころ 1）: 写しが無い・子が断った・子を起こせない・答えが空のときは、旧い鍵束の項目を `/usr/bin/security find-generic-password -w -s "agent-host Safe Storage"` で直接読み（`readOldKeychainPassword`。確認の窓が 1 回出る）、Chromium の os_crypt の mac の形（PBKDF2-HMAC-SHA1・塩 `saltysalt`・1003 回・16 バイト・AES-128-CBC・IV は空白 16 個・`v10` の接頭辞）で復号する（`decryptWithKeychainPassword`）。旧い鍵束の項目は読むだけで、消さない
  - 道 3（落ちどころ 2）: 子が時間切れなら、印を付けずに次の起動でやり直す（`MAX_ATTEMPTS` = 3 回まで）。上限を越えた・それでも開けないときは、ファイルを触らず `.bak` を残して「入れ直し（relogin）」で終える（Plus のログイン・API キー・MCP の秘密は入れ直し。案内が出る）。印は `<userData>/secret-key-migration.json`
  - 「全部開けた」かどうかは件数でなく、移行待ちの暗号文ごとに見る。子が一部しか開けなかったときは、開けなかった分だけ鍵束の直読み（道 2）で開ける。それでも残るときは、開けた分だけ書き直し（新しい鍵に替える）、**残りがあるファイルには `sealedBy` を付けず**、印（`secret-key-migration.json`）は `done: false`・`reason: 'partial'`・`partial: { remaining, of }`（開けなかった暗号文の数と全体の数。値は含めない）にして `legacy-app` を消さず、次の起動で残りだけをやり直す（結果の `status` は `partial`。案内は「一部だけ引き継いだ」と数を伝える）。上限（`MAX_ATTEMPTS`）で打ち切ったときは「入れ直し」で終え、印に `partial` を残し、案内は「何度試しても移せなかった数」を伝える
  - 書き直しが済んだら（入れ直しで終えるときも）、直ちに `legacy-app` を消す（入口を閉じる）。残りが続く間（再試行中）は消さない
  - 平文について: 書き直しの間、秘密は子の答えと鍵束の復号の結果としてメモリに平文で短く置かれる（ディスクには書かない・ログにも出さない・書き直したら表ごと捨てる）。そのため、その間にこのアプリが落ちて OS がクラッシュダンプを作ると、ダンプに秘密が入りうる（ダンプは手元の PC に残るだけで、こちらからは送らない）。再起動すれば残りをやり直し、ダンプは利用者が消せる
- 実機で確かめること（計画 §6.2 B・C）: 下の「実機での確かめ（N+1）」

#### 実機での確かめ（N+1。計画 §6.2 B・C）

- B（旧 id の版から更新）: N（`legacy-app` つき）→ N+1 の最初の起動で、(1) `Pleiad Safe Storage` の項目ができる (2) 秘密のファイルが `sealedBy: 'Pleiad'` になり、Plus のログイン・API キー・MCP の秘密が読める (3) 鍵束の確認の窓が出ない（出れば子の道が外れて道 2 に落ちている）(4) `legacy-app` が消える (5) 旧い鍵束の項目 `agent-host Safe Storage` が残る (6) `~/Library/Caches/jp.ply.desktop*`・`Preferences/jp.ply.desktop.plist` が消え、許可し直しの案内が 1 回だけ出る
- C（失敗の道）: `legacy-app` を消して起動 → 鍵束の確認の窓（道 2）が出て、「常に許可」で書き直される。窓を断る・パスワードを間違えると、入れ直しの案内が出て `.bak` が残る
- 通し試験（`scripts/mac-migtest/`）に「N → N+1 で秘密が書き直され `legacy-app` が消える」の項目は入れていない: 試験用の 2 つの版は同じ鍵束の項目名を共有する作りで、旧い鍵と新しい鍵の差が再現できない。また通し試験のビルドは `applyMacIdentity` を意図して無効にしている（本物のデータへ触れないため）。書き直しの各道・片付けは `tests/unit/mac-migration.mjs` が、`Pleiad Safe Storage` の項目・確認の窓の有無は実機が確かめる

#### 変更の記録（リリースノート）に書く、利用者への一度だけのお願い（mac）

- アップデート（N → N+1）の最初の起動で、画面収録とアクセシビリティを許可し直してください（画面操作を使う人）。通話を使う人はマイクも。案内の窓が設定を開きます。bundle id が変わったため、以前の許可は引き継がれません
- アプリの持ち主が管理者（root）の場合は、自動では入れ替えません（管理者のパスワードも聞きません）。一度だけ、配布ページから DMG で入れ直す案内が出ます
- まれに、キーチェーンの確認の窓が出ます。「常に許可」を選んで、ログインのパスワードを入れてください。断る・失敗すると、Plus のログイン・API キー・MCP の秘密は入れ直しになります
- 通知の許可は、最初の通知のときに OS が聞きます
- 入れ替えに失敗したときは、DMG から入れ直してください（案内が出ます）。N より前の版から N+2 以降へ直接は上がれません（DMG から入れ直し）
- 更新で管理者のパスワードを聞かれて失敗したときは、DMG から入れ直してください（版 N+1 の Mac のリリースノートに入れる 1 文の案。N を受け取る前の古い beta の橋から N+1 に入った場合向け）

## 同梱する CLI

`pleiad` CLI（`bin/pleiad.mjs`）と起動口（`bin/pleiad.cmd`・`bin/pleiad`）を `resources/app/bin/` に同梱する（electron-builder.yml の `files`）。起動口は Pleiad の内蔵 Node（`ELECTRON_RUN_AS_NODE=1`）で走らせるので、利用者の PC に Node は要らない。インストーラーは OS の PATH を書き換えない。
確かめ方: `npm run desktop:pack` の `dist-desktop/win-unpacked/resources/app/bin/pleiad.cmd status` が、Pleiad が起動していなければ「起動していません」と終了コード 3 で終わる。

### 音声合成・聞き取り用の speech.cpp

`scripts/pack-speech.cjs` がビルド対象に合わせて [公式 v0.17.0](https://github.com/nyosegawa/speech.cpp/releases/tag/v0.17.0) の ZIP を取得する。版を替えるときは、対象ごとのファイル名、バイト数、SHA-256 を更新し、実行ファイルの依存先と権利表示を再確認する。容量か SHA-256 が違えば展開前に止める。実行ファイルだけを取り出し、PATH は変えない。Qwen3-TTS の重みは同梱しない。同じ実行ファイルを GPU のある PC の聞き取り（Cohere Transcribe 2.0 の GGUF、既定は Q4_K）にも使う。この重みも同梱せず、初回に固定した Hugging Face の版から取り、バイト数と SHA-256 を確かめる（`core/voice/stt-model.mjs`）。

- Windows x64 は Vulkan 版を `resources/app/bin/speech.exe` に置く。electron-builder の Authenticode 署名後に `pack-runtime.cjs` がファイル一覧を作るので、各版の実行場所にも同じ内容が入る。配布時に一覧と再照合し、タイムスタンプと発行元（評価版は証明書の指紋）を確かめる。`PLY_WINDOWS_SIGNING=none` では未署名を確認する。Windows arm64 には入れない。
- Mac arm64 は Metal 版を `Pleiad.app/Contents/Helpers/speech` に置く。内側から署名してアプリを公証し、子の Developer ID Application 署名、Hardened Runtime、CPU と `--version` の起動を配布時に確認する。Intel 版には入れない。

両 OS でアプリ内の `LICENSE`（Apache License 2.0 全文）、`NOTICE`（モデルの出典と改変内容を含む）、`desktop/LICENSE-speech.txt`（本体と静的に含むライブラリの表示）を原文と照合する。

## 同梱する Node と版ごとの実行場所

パッケージ版のサーバーは版ごとの実行場所にある公式 Node で動き、開発版のサーバーは Electron の utilityProcess で動く。両方が同じ保持役を使い、通常起動でデータベースと保持役の子一覧から復元する。更新は新しい main が旧サーバーを通常停止してから新しい版を通常起動する。

## Claude Agent SDK と Claude Code の実行ファイルは同梱しない

配布物（インストーラー・Store 版・macOS・Linux）には、Anthropic のライセンス（OSI のライセンスではない）のコードを 1 バイトも入れない（SignPath Foundation の無償の署名の条件）。

- **SDK**（`@anthropic-ai/claude-agent-sdk`）は devDependencies に版を固定して置き、`electron-builder.yml` の `files` でも除く。peer の `@anthropic-ai/sdk`（MIT）も devDependencies 扱いになり、同梱されない。配布物は、Claude のバックエンドを初めて使うとき（または設定の「エージェント」のボタン）に、`core/claude-sdk-pin.json` の版を `registry.npmjs.org` から取り、`package-lock.json` と同じ sha512 で確かめて `<データ置き場>/claude-sdk/<版>/` に置く（`core/claude-sdk-install.mjs`）。取る前に、Anthropic の利用条件が適用される旨を画面に出して同意を取る。ただし、前の版（SDK を同梱していた版）から Claude を使っていた人（使用量の記録・送った Claude の会話・Claude のアカウントの登録のどれかが、データ置き場にある）は同意済みとみなし、案内なしに取る（更新の前後で Claude の会話が途切れない。`core/claude-sdk-legacy.mjs`、 8）。新しく入れた人には案内を出す
- **SDK を上げるとき**は、`package.json`・`package-lock.json`・`core/claude-sdk-pin.json` を一緒に直す（`tests/unit/claude-sdk-pin.mjs` が食い違いを落とす）。更新で版が変わると、新しい main が切り替えの前に新しい版を取っておく（[設計](specs/desktop.md#起動と更新) §5.1）
- **Claude Code の実行ファイル**（SDK の optionalDependencies の `@anthropic-ai/claude-agent-sdk-<os>-<arch>`、win32-x64 で約 238MB）も `files` で除く。Pleiad は Claude の起動で必ず `pathToClaudeCodeExecutable` に利用者が入れた claude（`claudeExecutable()`）を渡すので、SDK 同梱の実行ファイルは読まれない（見つからなければ「未インストール」のエラー）。取得する SDK も tarball だけで、optionalDependencies は取らない
- 確かめ方: `npm run desktop:pack` の `dist-desktop/win-unpacked/resources/app/node_modules/@anthropic-ai/` が無い（中身が空）。`dist-desktop/win-unpacked/` の全体を `claude-agent-sdk`・`@anthropic-ai/sdk`・`All rights reserved` で探して、アプリのコード（`core/claude-sdk*.mjs` の名前の参照）のほかに当たらない。取得の経路は、`AGENT_HOST_CLAUDE_SDK=download` と一時の `AGENT_HOST_DATA` で開発版を立てても試せる

## 配布と利用者認証

Releases は public で、ブラウザーからはログインなしで取得できる。Windows の配布物は自己署名、または無署名（下記「無署名への移り方」の後）。どちらも初回のインストールでは SmartScreen が「不明な発行元」と出す。自動更新は、`desktop/update-trust.json` の方針で受け入れる（上記「更新の確かめ（Windows）」）。
自動更新に GitHub のログインは要らない。`gh auth login` も不要で、GitHub CLI が無い PC・未ログインの PC でも更新できる。
更新設定は `private: true` のまま（外すと最新の先行版を semver で選ぶ `NewestReleaseProvider` が効かなくなり、先行版のメタデータ `beta.yml` も探されるため。導入済みのアプリにもこの設定が焼き込まれている）。
資格情報が無いときは、`PrivateGitHubProvider` 系の同じプロバイダーが `authorization` ヘッダーを付けずに GitHub API を呼ぶ。
インストーラーと blockmap は、API の資産の URL（`/releases/assets/<番号>`）ではなく公開の配布の URL（`/releases/download/v<版>/<名前>`）から、トークンを付けずに取る。
- 資産の URL は名前を含まない。そのため electron-updater は CPU に合う `Pleiad-<版>-win-<arch>.exe` を選べず、`latest.yml` の先頭にある両方入り（2 倍の大きさ）を取っていた。blockmap の URL も作れず、差分の取得が毎回失敗して全体を取っていた（0.8.1 で直した）。
- 差分の範囲は 1 つずつ要求する。GitHub の配信は、複数の範囲をまとめた要求に 501 を返す。
- 差分の元は、前回の更新で手元に残したインストーラー（`%LOCALAPPDATA%\agent-host-updater\installer.exe`）。0.8.0 までに残した両方入りは、前の版の両方入りの blockmap と組む。
- 前の版の blockmap は、キャッシュの `current.blockmap`（electron-updater が、最後に落とした版のものを写す）を使わせず、差分の前に消して、入っている版のものを配布の URL から取り直させる（約 0.17 MB。`desktop/update-auth.cjs` の `getBlockMapFiles`）。`installer.exe` は更新を入れて初めて入っている版に替わるので、入れないまま次の版が出ると、写しは別の版の blockmap になり、組み上げた後の sha512 の検査で落ちて全体（約 169 MB）を取り直していた（beta.14 が入ったまま beta.15・16・17 が出た例）。Mac の zip の差分（`update.zip`）も同じ仕組みで、同じ上書きが及ぶ。
- 0.7.2 → 0.8.0 の x64 なら、取るのは 228MB のうち 6.8MB になる。
資格情報があれば使う（GitHub API のレート制限を避けるため）。Electron main が更新確認のたびに、起動環境の `GH_TOKEN` / `GITHUB_TOKEN`、なければ `gh auth token --hostname github.com`（Windows は標準インストール先も探す）の順で探す。
専用の fine-grained PAT なら配布先の Contents read 権限を与える。ブラウザーの GitHub ログイン状態を自動更新が共有することはない。
認証なしの GitHub API は 1 IP あたり 1 時間 60 回まで。確認 1 回は 1〜2 回の呼び出しだが、同じ回線を共有する PC が多いと上限に達し、403/429 になる。その場合は設定に「しばらく待つか、GitHub CLI で `gh auth login` すると上限が上がる」と出す。トークンを付けたのに 401/403 のときだけ、資格情報の確認を案内する。

取得したトークンは Electron main のメモリーに留め、画面・設定ファイル・内部サーバーへ渡さない。
更新ライブラリーの記録は `userData/logs/updater.log` に残す（1MB を超えたら `.old` に 1 世代だけ残す）。差分の取得が効いたか（`Full: … To download: …`）や失敗の理由は、ここで確かめる。
書く前に、トークン・`authorization`・URL の問い合わせ部分（配信の署名付きの一時 URL の鍵）を伏せる（`desktop/update-log.cjs`）。認証CLIの生エラーは出さない。Pleiadは GitHub CLI の認証情報を書き換えない。
先行版・安定版とも、`PrivateGitHubProvider` が要求する `latest.yml` / `latest-mac.yml` を配る。α は `alpha.yml` / `alpha-mac.yml` だけを配る（名前は `desktop/release-channel.cjs` の `feedName` だけが決める）。
GitHub Release の prerelease 属性とアプリの先行版設定で選別し、安定版へ先行版を流さない。α はタグの形（`alpha-v`）とフィードの名前で、β・安定版の利用者から外す（下の「α 版」）。

release 設定を使わない未署名のパッケージ（`Desktop packages`）は自動更新を持たず、更新用メタデータも添付しない。次の版は Releases から手動でインストールする。
無署名の配布（`PLY_WINDOWS_SIGNING=none`）はこれとは別で、release 設定で作り、自動更新を持つ。

## リリース手順

リリースごとに [接続先の検証](specs/host.md#接続先の検証) を見直し、検証した版と非公開形式の依存を更新する。検証した版は `core/backend-shape-diagnostics.mjs` の `VERIFIED` に記録する。
Claude の CLI は既定で保持役に載るので（無停止の更新）、新しい CLI の版が出ていたら、`scripts/zero-downtime/claude/held-server.mjs` の実機の確かめ（承認待ちを A → B で付け直す）をその版でやり直す。
載せる版の条件は `core/backends/claude-held.mjs` の `HELD_CLI_MIN_VERSION`（確かめた最も古い版。以上で同じ major を載せる）。付け直しに要る口（`pending_permission_requests` など）が無い版・合わなくなった版が出たときだけ、下限を上げるか上限を足す。

### 自己署名の配布（現在の運用。無署名へ移るまで）

`Evaluation release` は GitHub-hosted `windows-latest` で動く。このPCの常駐プロセス、ログイン状態、self-hosted runnerには依存しない。
`main` への push（出荷物が変わるとき。先行版）と、`main` に含まれる `vX.Y.Z`（正式）のタグの push で、[merge queue の検証結果（正式版の版上げだけなら親の結果）](release-ci-reuse.md)を確認し、x64/ARM64ビルド・署名・署名検証を行い、そのリポジトリの Releases に配布する（Android のタグ `android-v…` では動かない）。成功を再利用できる場合はリリース環境の短い検査を行い、結果が揃わなければ通常テストを全部回す。main CI の失敗が確認された場合は公開しない。
正式な版は Latest、先行版は Pre-release として公開する。手動実行（`workflow_dispatch`）でも同じ形のタグを受け付ける。
α（`alpha-vX.Y.Z-alpha.N`）はタグの push では動かない（push の起動は `v[0-9]*` だけ）。main からの手動実行に統合ブランチ（`integ/*`）のタグを渡し、Pre-release として公開する（下の「α 版」）。
下書きへアップロードした全ファイルを再取得してSHA-256を照合した後、100%配信で公開する。失敗時は公開へ進まない。既存リリースのバイナリは上書きしない。

初回設定は `powershell -File scripts/setup-evaluation-secrets.ps1`。GitHub CLIで認証済みの管理者が実行する。
GitHub用の自己署名証明書を作成し、暗号化PFXのBase64を `WIN_CSC_LINK`、ランダムなパスワードを `WIN_CSC_KEY_PASSWORD` として、Environment `release` の Secrets へ標準入力で登録する。署名・ストアの Secrets は Repository Secrets に置かず、`main` と `v*` のタグからしか使えない Environment `release` にだけ置く。
発行元と公開指紋は `PLY_WIN_PUBLISHER` / `PLY_WIN_CERTIFICATE_SHA1` Repository Variablesに登録する。
`PLY_WIN_CERTIFICATE_SHA1` を登録してあれば、ビルドは署名の準備で `desktop/update-trust.json` の `signers` にその指紋があるかを確かめ、無ければ止まる（`scripts/release-signing.cjs`。ストアの証明書は常に確かめる）。Azure（認証局）の署名は、発行元が `publishers` にあるかを確かめる。macOS は対象外。新しい鍵へ替えるときは、先に一覧へ足す。
秘密鍵・パスワードはソース、ログ、Releaseアセットに含めない。署名ステップだけがSecretsを参照し、runnerの一時PFXと証明書ストアは処理後に掃除する。
この証明書は自己署名であり、公的な認証局による署名ではない。

既存のbeta.2の非エクスポート可能な鍵は維持する。GitHub用の新しい鍵は別の `LocalAppData/Ply/signing/github-evaluation` の公開マニフェストで管理し、同じ発行元名を使用する。
更新を受けるWindowsユーザーに、公開証明書の信頼（`Trust`）は要らない。一覧にある指紋の署名なら、信頼していないPCでも更新できる（「自己署名での評価」）。新しい鍵の指紋は先に一覧へ足す。
インストーラーの署名を Windows で `Valid` と確かめたい評価端末では、Releaseの `Pleiad-Evaluation.cer` と `evaluation-certificate.ps1` を取得し、別途確認した指紋を指定して `-Action Trust -CertificateFile ... -ExpectedThumbprint ...` を実行する。
`SIGNING-INFO.json` は公開証明書の指紋と有効期限、`BUILD-INFO.json` はソースコミットとActions実行URLを記録する。

リリースジョブは、リポジトリの持ち主か、Repository Variable `PLY_RELEASE_ACTORS`（JSON の配列。例 `["tekalu1"]`）にある人のタグpushまたはmainからの手動実行に限定し、タグがmainに含まれることも検証する（α のタグは、手動実行で、origin の `integ/*` に含まれることを検証する）。組織のリポジトリでは持ち主が組織になって人の push と一致しないので、出す人を `PLY_RELEASE_ACTORS` に書く。PRから署名ジョブは実行しない。

#### macOS の配布

Repository Variable `PLY_MAC_RELEASE` が `on` のとき、`Evaluation release` は macOS 版も作る。`on` でなければ今までどおり Windows だけ。
- ジョブは `ci-gate` を待たずに並んで走る: `windows`（ビルド・署名。配布物を artifact `windows-release` に置く）と、`mac (x64)`・`mac (arm64)`（どちらも Apple Silicon の `macos-15`。CPU ごとに 1 つ。x64 は x64 の Node（Rosetta 2）で回す）、macOS の検査の `mac-smoke (x64)`・`mac-smoke (arm64)`（実行環境の確かめと Keychain。署名・公証のビルドを遅らせないよう別のジョブにした）。`ci-gate` の判定が `reuse` 以外のときだけ、全部のテストを回す `release-tests`（Windows）が `ci-gate` の後に走る。最後に `publish` が、`ci-gate`・`release-tests`・`windows`・`mac`・`mac-smoke` の結果を待ち、全部を 1 つの下書きに入れて公開する。赤い commit はビルド・公証まで進むことがあるが、`publish` が走らないので公開はされない（[release-ci-reuse.md](release-ci-reuse.md)）。書く権限（`contents: write`）は `publish` だけが持ち、秘密は使わない。公開が通ったら、`site-rebuild`（権限も checkout も持たない）がサイトを組み直す（秘密 `CF_SITE_DEPLOY_HOOK` だけを使う。`site/README.md`）。
- `mac` のジョブは CPU ごとに分け、署名と公証の待ちを重ねる。x64 も Apple Silicon の runner で作る（Intel の `macos-15-intel` は遅く台数も少なく、公開までの一番長い道だった）。`actions/setup-node` の `architecture: x64` で x64 の Node を入れ、`npm ci`・`prepare-electron`・electron-builder を Rosetta 2 の下で回すので、Electron・ネイティブ依存（koffi・sherpa-onnx・node-pty・canvas）・app-builder は x64 のものが入る（arm64 の物を x64 の配布物に混ぜない。`Build CPU` の手順が Node の CPU と `PLY_MAC_ARCH` の一致を確かめ、`lipo` が配布物の CPU を確かめる）。Rosetta が runner に無ければ `softwareupdate --install-rosetta` で入れる。Rosetta の下の最初の Electron の起動は変換のため約 75 秒かかる（2 回目からは約 6 秒。2026-12-14 の測定）ので、組んだ後の画面の起動の確かめ（`release-ui-smoke.mjs`）は x64 の窓の待ちの上限を 4 分にしている。内側の起動判定には外側と同じ起点の期限を渡し、結果を出す余白を残す（x64 以外は今までどおり内側 45 秒・外側 60 秒）。古いタグのやり直しでは、待つ入口だけ workflow の commit の `scripts/release-ui-smoke.mjs` を使う（配布物とテスト素材はタグのもの）。x64 の画面の確かめは毎回の beta で残し、公開を待たせる検査のまま Intel の runner を使わない。`PLY_MAC_ARCH`（`x64`・`arm64`）で `electron-builder.release.cjs` の target を 1 つの CPU に絞る（`scripts/release-signing.cjs` の `macArchTargets`）。同梱する Swift のヘルパー（`scripts/build-computer-mac.cjs`）も同じ変数で、その CPU の分だけを 1 回作る（`swift build --arch`。変数が無いときは今までどおり両 CPU 向けの universal）。ヘルパーは `actions/cache` に、`desktop/computer/mac` のソースと `scripts/build-computer-mac.cjs`・選択した Xcode（`xcodebuild -version`）・CPU を鍵にして置き、同じなら作り直さない（`PLY_COMPUTER_HELPER_PREBUILT=1` のとき beforePack は、置いてあるヘルパーが CPU に合えば `swift build` を飛ばす）。キャッシュは main の先行版の実行が作ったものが次の main の実行で効く。`PLY_COMPUTER_HELPER_PREBUILT` を読まない古いタグのやり直しでは先行ビルドをせず、beforePack に任せる。署名は Mach-O だけを 1 つずつ行う（`electron-builder.yml` の `mac.signIgnore`）。@electron/osx-sign は `.pak`・`.bcmap` などのデータも 1 つずつ署名してタイムスタンプを取りに行き、921 個で約 6.7 分かかっていた。データは `.app` の署名（CodeResources）の封に入る。2026-10-17 の手元（Apple Silicon）の測定で、1 つの CPU の署名・公証・dmg・zip が約 10 分から約 4.5 分になり、2 つの CPU を並べても約 4.5 分。
- `mac` のジョブは Developer ID Application の証明書で署名し（hardened runtime）、App Store Connect の API キーで公証する。公証は electron-builder 任せにせず `afterSign`（`scripts/notarize-mac.cjs`）で行う（`mac.notarize: false`）。@electron/notarize の既定の再試行は合計数秒しか待たず、Apple 側の一時的な接続断（`xcrun stapler staple` が NSURLError -1005 などで落ちる）を拾えずジョブごと失敗したため。提出から数回・長い間隔でやり直す（`PLY_NOTARIZE_ATTEMPTS`・`PLY_NOTARIZE_DELAY_MS` で変えられる。既定 5 回・90 秒間隔）。`.app` を `codesign --verify --deep --strict`・`xcrun stapler validate`・`spctl --assess` と `lipo`（CPU）で確かめる。`stapler`・`spctl` は Apple のサーバーへ出るので、一時的な切れ（`NSURLErrorDomain`・終了コード 68・`CloudKit query` の失敗など）だけを `verify_apple` が試し直す（最大 5 回。待ちは 30・60・120・240 秒で、試し直すたびに `::warning::` を残す。署名が無い・公証が無い失敗は試し直さない）。1 つの呼び出しの最悪の待ちは 450 秒で、`stapler` と `spctl` の 2 つで 900 秒（15 分）。ビルドのやり直しの待ち（下）の 360 秒と合わせても、ジョブの上限（45 分）に収まる。
- ビルド（`Build, sign and notarize`）は `scripts/retry-on-codesign-timestamp.mjs` を通して呼ぶ。electron-builder の署名（codesign）が Apple のタイムスタンプのサーバーに届かず `The timestamp service is not available.` で落ちたときだけ、`::warning::` を出し、作りかけの `dist-desktop` を消して、120 秒・240 秒あけて最大 2 回やり直す（合計 3 回まで）。ほかの失敗は、やり直さずに同じ終了コードで落とす。別のタイムスタンプのサーバーは使えない（macOS が受け付けるのは `timestamp.apple.com` だけ）。署名は公証（`afterSign`）より前なので、やり直しで公証を二重に出さない。署名・鍵の検査・公証の手順は変えない（electron-builder の `mac.sign` のフックを使うと、鍵が無いときにビルドですぐ止まる検査が外れるため使わない）。古いタグのやり直しでも動くよう、`mac` のジョブは包みを準備スクリプトと同じく `release-prep/scripts/` から呼ぶ。`Desktop signed release` の macOS のビルドも同じ包みを通し、`verify_apple` は同じ形（5 回・30〜240 秒）。落ちたジョブの自動の再実行はしない（人が見てから `rerun --failed` する）。
- 確かめた後、dmg・zip・blockmap・mac のフィード（β・安定版は `latest-mac.yml`、α は `alpha-mac.yml`）を artifact `mac-x64`・`mac-arm64` に置く。
- `publish` のジョブは、履歴は全部・ファイルの中身は checkout する commit の分だけ取り（`filter: blob:none`。途中の先行版の原稿を組む `git show` は足りない blob をその場で取る）、npm の依存は照合に使う `yaml` だけを入れて始める（`node_modules` は追跡外なので、`publish-evaluation.ps1` の `git status` の検査は変わらない）。CPU ごとの mac のフィードを `scripts/release-mac-merge.mjs` で 1 つにまとめ（名前は版の種類から `feedFile` で決め、別のチャンネルの名前のフィードは受け付けない）（版・名前・checksum が合わない、CPU が欠ける・重なると止まる）、`scripts/publish-evaluation.ps1 -WindowsAssets … -MacAssets …` で Windows の配布物と同じ下書きに入れ、`platforms=all` で照合してから一緒に公開する（`RELEASE-PLATFORMS.json`・`BUILD-INFO.json` の `platforms`）。immutable releases なので、公開した後に macOS の分を足せない。`windows` のジョブは同じスクリプトを `-BuildOnly` で呼ぶ。
- `ci-gate`・`release-tests`・`windows`・`mac`・`mac-smoke` のどれかが落ちる・取り消されると、`publish` のジョブは走らない（macOS を欠いた版を Windows だけで公開しない）。`mac`・`mac-smoke` は片方の CPU が落ちたらもう片方も止める。macOS を出さずに急ぐときは、`PLY_MAC_RELEASE` を外して手動実行し直す。
- main の通常 CI は Windows と Linux の全件を受け持つ。`mac-smoke` のジョブ（`mac` のビルドとは別）は node-pty、配布、アカウント管理・使用枠、Devin とバックエンド契約の関連試験、および本物の Electron / Keychain の暗号化を公開前に確かめる。関連試験では偽の CLI を使い、実サービスの認証やモデルは呼ばない。試験はその CPU の Node で実行し、実行環境もログに残す。
- macOS の自動更新は electron-updater（Squirrel.Mac）で、zip と `latest-mac.yml` を使う。macOS には `LOCALAPPDATA` が無く、版ごとの実行場所を決められないので、無停止の更新は使わず `utilityProcess` の流れ（作業が無いのを確かめてから入れ替えて起動し直す）になる。Squirrel.Mac は更新後のアプリの署名が今のアプリと同じ Developer ID であることを求めるので、署名の無い macOS 版は自動更新できない。

初回設定（Apple Developer Program の管理者）:
1. 「Developer ID Application」の証明書を作り、秘密鍵ごと `.p12` に書き出す。Base64 を `MAC_CSC_LINK`、書き出しのパスワードを `MAC_CSC_KEY_PASSWORD` として Environment `release` の Secrets に登録する（`gh secret set <名前> --env release`）。
2. App Store Connect の「ユーザーとアクセス → 統合 → App Store Connect API」でチームのキー（役割は Developer）を作る。`.p8` の中身を `APPLE_API_KEY`、キー ID を `APPLE_API_KEY_ID`、Issuer ID を `APPLE_API_ISSUER` として同じく Environment `release` の Secrets に登録する（`.p8` は 1 度しか取れない）。
3. Repository Variable `PLY_MAC_RELEASE` を `on` にする。

`scripts/release-signing.cjs` は、API キー（`APPLE_API_KEY` は `.p8` の場所）か、Apple ID と App 用パスワード（`APPLE_ID`・`APPLE_APP_SPECIFIC_PASSWORD`・`APPLE_TEAM_ID`）のどちらかを求める。`Desktop signed release` は Apple ID の形のまま。
2026-10-16〜17 に手元（Apple Silicon）で確かめたこと: 本物の証明書と API キーで、CPU ごとのビルド（`PLY_MAC_ARCH`）を 2 つ並べて署名・公証し、`mac` のジョブの確かめ（`codesign`・`stapler`・`spctl`・`lipo`）を YAML から取り出して流すと通る（両方で約 4.5 分。公証の記録の問題は 0 件）。`signIgnore` で外したデータのファイルを書き換えると `codesign --verify` が封の違反で止める。`mac` のジョブの bash の手順は食い違い（タグ・commit・版・main に無い）で止まる。本物の 2 つの配布物を `release-mac-merge.mjs` でまとめ、`publish-evaluation.ps1`（PowerShell 7。CI は Windows PowerShell 5.1）の 2 段（`-BuildOnly` → `-WindowsAssets`・`-MacAssets`）で同じ下書きに入れると照合を通る。Windows の配布物の欠け・改ざん・署名の別の食い違いでは、下書きの前に止まる。electron-updater の選び方（`MacUpdater.filterFilesForArch`）は、まとめた `latest-mac.yml` から Intel には x64、Apple Silicon には arm64 の zip を選ぶ。識別子と配信先を変えた試験用の版で、0.14.3 → 0.14.4 の自動更新が通る（2026-10-16 は GitHub Releases から。2026-10-17 は CPU ごとに作ってまとめた配布物を手元の HTTP から配り、Squirrel.Mac が入れ替えて起動し直すまで約 17 秒）。GitHub の上での Secrets・artifact の受け渡しと時間は、マージ後の最初のリリースで確かめる。
macOS 版の初回の公開の前に、実機で、新規インストール（Gatekeeper の警告が出ない）と、macOS 版どうしの自動更新（旧版 → 新版）を確かめる。最初の macOS 版は自動更新を持たない旧版が無いので、利用者は Releases の dmg から手で入れる。

### 無署名への移り方

今の利用者の版（0.13.18 まで）の更新の確かめは のもので、無署名（`TRUST_E_NOSIGNATURE`）を受け入れない。無署名の版をいきなり出すと、利用者の更新は「署名が無効」で止まり、手動での入れ直しが要る。そのため、署名した橋渡しの版を 1 つ挟む。

1. **橋渡しの版を、今の形（自己署名）で出す。** `desktop/update-trust.json` が `unsigned: "accept"` の版（を含む版）を、今の Variables のまま `Evaluation release` で正式の版（Latest）として出す。今の利用者は、指紋の固定で受け入れる。この版の `BUILD-INFO.json` には `updateAcceptsUnsigned: true` が載る。先行版を受け取る利用者は、正式の版を含めて一番新しい版を取るので、橋渡しの版が一番新しければ 1 つで済む。
2. **利用者に届くのを待つ。** 起動中の PC は 30 分ごとに確かめてダウンロードし、再起動で入る。届いたかはこちらから見えないので、待つ長さは利用者の数と使い方で決める。
3. **Repository Variable `PLY_WINDOWS_SIGNING` を `none` にして、次の版を出す。** `Evaluation release` は自己署名の手順を飛ばし、「Verify and publish unsigned」で、署名の Secrets を 1 つも渡さずに作る。公開の前に `scripts/release-unsigned-guard.mjs` が、Latest と一番新しい版（それより新しい α があれば、その α も）の `BUILD-INFO.json` の `updateAcceptsUnsigned` を確かめ、`true` でなければ止める（橋渡しの版を飛ばしたまま出さないため）。配布物がどれも `NotSigned` であることも確かめる。`Pleiad-Evaluation.cer`・`SIGNING-INFO.json` は添付しない。`Desktop signed release` でも、`none` のときは同じ確かめをしてから無署名で作る。
4. **無署名の版が出て、戻す必要が無いと決めたら、署名の設定を消す。** Environment `release` の Secrets の `WIN_CSC_LINK`・`WIN_CSC_KEY_PASSWORD`、Repository Variables の `PLY_WIN_PUBLISHER`・`PLY_WIN_CERTIFICATE_SHA1`。`PLY_WINDOWS_SIGNING=none` は残す。手元の自己署名の鍵（`%LOCALAPPDATA%/Ply/signing/`）も、署名の版を出し直す必要が無くなってから消す。

橋渡しの版が届く前に止まっていた PC（オフラインのまま・更新を切った PC）は、無署名の版を受け取れない。Releases から手動でインストールし直す（設定と会話は残る）。
`Desktop signed release` で出した版は `BUILD-INFO.json` を持たないので、その版が Latest か一番新しい版だと、無署名の公開は止まる。その場合は `Evaluation release` で橋渡しの版を出し直す。

### 認証局の署名へ戻すとき

1. 認証局の証明書の発行元名（CN）を `desktop/update-trust.json` の `publishers` に足した版を、無署名のまま出し、届くのを待つ。
2. `PLY_WINDOWS_SIGNING` を `azure` などにして出す（`azure` は発行元が `publishers` に無いとビルドが止まる。`pfx` で認証局の証明書を使うときは止まらないので、足し忘れに気をつける）。
3. 全員が署名の版に移ったら、`unsigned: "reject"` にした版を出す。それ以降、無署名の版は受け入れられない。

### 認証局の署名・段階配布

1. 原稿・番号の更新とリリース用ソースタグの作成は `scripts/release-bump.mjs`（「バージョンと原稿」）。通常テストは main の CI が通っていること（`Evaluation release` の `ci-gate` が確かめる）を使い、手元で全部は流さない（pushは別途明示操作）。
2. `Desktop signed release` をそのタグ・対象OS・初期配信率で実行する。
   既定の `platforms=windows` はWindows x64/ARM64のみ。`all` はmacOS Intel/Apple Siliconも含める。
   Windowsはインストーラーと両CPUの実行ファイル（Pleiad.exe）の署名・発行元を、macOSは署名・公証を検証する。
   選んだ全OSの成功後、配布物のSHA-512とメタデータを照合し、変更概要と段階配信率を入れる。
   対象OSを `RELEASE-PLATFORMS.json` に記録し、段階配信でも同じOS構成を使う。OSが欠けた失敗をWindows限定配布と推定しない。
   SHA256SUMSと配布物を一つの下書きリリースにアップロードする。
3. ダウンロードした署名済みインストーラーで、下表の旧版からの更新確認を行う。
4. `Desktop publish or rollout` の `publish` で下書きを公開する。betaはpre-release、安定版はlatest。
5. 少人数で確認後、同ワークフローの `rollout` で10→50→100%へ拡大する。
   配信率は自動で上げない。障害・問い合わせの確認に基づき判断する。
   ただし、リポジトリは 2026-10-14 から immutable releases を有効にしている。公開済みのリリースの資産は差し替えられないので、公開後に `latest.yml` を上げ直す `rollout` は失敗する。段階配信が要るときは、下書きのうちに配信率を決めて `publish` する（公開後に率を変えるなら、immutable releases を外すか、次の版で行う）。

先行版は main に入った出荷物の変更ごとに自動で出す。正式版は人が指示したときだけ出す。`release-bump.mjs`（正式版と α）は `--push` または `--push-existing` を付けたときだけ送信する。
既存の `Desktop packages` は未署名の評価用生成として残す。

## 配信停止と先行版

公開済みの配布物は immutable なので、配信率を 0 にするメタデータの差し替えでは停止できない。重大な不具合のある版は、`scripts/release-withdrawn.json` に理由とタグを登録し、Release と添付ダウンロードを取り下げる。ソースのタグは残す。同じ版は再公開せず、障害版より高い版で修正する。

1. `GH_REPO=OzEngineJP/pleiad` を環境に設定し、`node scripts/release-withdraw.mjs plan` で対象を確認する。既定は読み取りだけ。
2. `node scripts/release-withdraw.mjs apply <新しい監査用ディレクトリ>` で、対象 Release の API 情報を保存してから、その ID の Release だけを削除する。配布物そのもののバックアップではない。immutable release を削除した版は再利用できない。
3. `node scripts/release-withdraw.mjs verify` で、公開一覧から対象が消え、最新版が取り下げた版を指さないことを確認する。取り下げ前に保存した asset ID の取得口も 404 になることを確認する。

既にダウンロード済みの更新を回収・適用禁止にする機能ではない。インストール済みの不具合版を旧版へ自動で戻すものでもない。起動できない利用者には、修正版のインストーラーによる更新を案内する。

`release-publish.mjs` は台帳にある版の下書き作成・公開・配信率変更を拒否する。公開の完了条件は `release-feed.mjs` が実際の GitHub API から、Release が公開済み、安定版の Latest がそのタグ、ダウンロードしたその版の種類のフィード（`latest*.yml`。α は `alpha*.yml`）が同じ版で添付ファイルを指し、別のチャンネルのフィードが載っていないことを確認できること。失敗した場合は再公開せず、既に公開された状態を調べる。

### 公開前の画面起動検査

`Evaluation release` の Windows・macOS 各ジョブと `Desktop signed release` は、ビルド後、artifact のアップロード前に `node scripts/release-ui-smoke.mjs` を必ず通す。main の通常テストを再利用できた場合も省略しない。macOS の評価版は x64・arm64 とも Apple Silicon の runner（`macos-15`）で作り、x64 は x64 の Node（Rosetta 2）で回す。

検査は実行中の runner の OS・CPU に合う展開済みパッケージを見つけ、その `core/server.mjs` と `web/` を使う。パッケージが見つからない場合は失敗する。非表示の Electron の Chromium で、本物の HTML と ESM を実行し、未処理の例外・Promise の拒否、renderer の終了、会話一覧・操作可能な入力欄の表示を確かめる。実データ・実エージェントは使わず、fake と一時データで初回起動、会話の保存、サーバー再起動後の既存会話表示を確認する。失敗時は診断と画面を一時ディレクトリに残す。

Windows では続けて、runner の CPU のインストーラー（`Pleiad-<版>-win-<CPU>.exe`）を `/S /currentuser /D=<一時の場所>` で入れ、入った `resources` から `desktop/runtime.cjs` の `install` で実行場所を組み、その `pleiad-node.exe` が動くことを確かめる。展開済みパッケージは NSIS を通らないので、インストーラーが黙って落とすファイルはここでしか見えない。組めなければ（`source-missing` など）無停止の更新が使えない版として失敗する。本物の appId で入れるので、CI（`GITHUB_ACTIONS`）か `PLEIAD_SMOKE_INSTALL=1` のときだけ走り、手元では飛ばす。

これはパッケージ内のサーバー・画面の起動検査で、インストーラーの実行、デスクトップ main/preload、クロスビルドした別 CPU の実行確認は別の検査とする。main の Windows CI でも `--source` による同じ画面検査を行い、パッケージの作成前に起動の不具合を検知する。

安定版の利用者へbetaは配らない。先行版は、設定の「先行版も受け取る」を選んだ利用者と、先行版（版に `-` が付いている）をインストールして選択を変えていない利用者が対象。
受信先（`updates.json` の `channel`）の既定は版で決まり（`-` が無ければ stable、あれば beta）、起動時に保存される。保存後は版が変わっても保存した値を使う。
そのため先行版を入れたことのある利用者は、正式な版に上がっても先行版を受け取り続ける。stable だけにするには「先行版も受け取る」を外す。
betaから安定版へ戻しても古い版へ戻さず、現在より新しい安定版を待つ。
α は設定の「α 版を受け取る」を選んだ利用者（`channel` が `alpha`）と、α の版を入れて選択を変えていない利用者だけが対象（下の「α 版」）。
各OS/CPUに適合した配布物をupdaterが選ぶ。公開前に実機で選択結果を確認する。

## α 版

統合ブランチ（`integ/*`。例 `integ/stage2-beta1`）の作りかけを、受け取ると決めた人にだけ先に配る段。持ちこたえたら統合ブランチを main に入れ、β として出す。α は β・安定版の利用者と、今までに出した版（α を知らない版）には届かない。

### 配り方とその理由

同じリポジトリ（`OzEngineJP/pleiad`）の Releases に、タグ `alpha-vX.Y.Z-alpha.N` の Pre-release として出す。α の Release に載せるフィードは `alpha.yml`・`alpha-mac.yml` だけで、`latest*.yml` は載せない（β・安定版の Release にも `alpha*.yml` を載せない）。
- **別のリポジトリにしない。** 導入済みのアプリの配布先（`app-update.yml`）はこのリポジトリに焼き込まれている。α の利用者は α より新しい β・安定版も受け取るので、配布先を分けると 2 か所を見る作りが要る。Environment `release` の秘密・Variables・immutable releases の設定もそのまま使える（足した GitHub の設定は、下の「出す前の確かめ」の ruleset だけ）。
- **タグの頭を `v` にしない。** 今までに出した版の選び方（`NewestReleaseProvider`。先行版を受け取る人）は、タグから `v` を外して semver で読めるものだけを候補にする。`alpha-v…` は読めないので、古い版を直さなくても候補に入らない。`v0.49.1-alpha.1` にすると、`0.49.0-beta.4` を入れた β の利用者に「一番新しい先行版」として届いてしまう。安定版の利用者は `/releases/latest`（Latest）だけを見るので、Pre-release の α は届かない。
- **フィードの名前を分ける。** 何かの間違いで α の Release が選ばれても、`latest*.yml` が無いので入れられずに失敗する（入れない側に倒れる）。名前は `desktop/release-channel.cjs` の `feedName` の 1 か所で決め、ビルドの設定（`electron-builder.release.cjs` の `channel`）・artifact の照合・mac のまとめ・公開の確かめが同じ関数を使う。#134 の N+1（新しい製品 id）では、mac の名前を `desktop/mac-feeds.cjs` の `macFeedNames` から決める（旧 id: α は `alpha-mac.yml`・β・安定版は `latest-mac.yml`。新 id: α は `pleiad-alpha-mac.yml`・β・安定版は `pleiad-mac.yml`）。古い製品 id の `latest-mac.yml` に α も新 id の版も載せない（N より後の版では旧 id の feed は N のまま）。
- **選び方。** 新しい版の選び方（`desktop/update-auth.cjs`）は、`updater.channel` が `alpha` で先行版も受け取るときだけ `alpha-v` のタグを候補に入れ、選んだ Release の種類からフィードの名前を決める。`v` のタグに α の版があっても（出し間違い）、誰にも選ばせない。mac の橋の入口は、α を受け取る人にだけ α の Release の `pleiad-alpha-mac.yml` を見せ、そうでなければ `alpha-v` のタグを選ばない。

### 番号

α の版は、その時点の β・安定版の最新から PATCH を 1 つ上げる（β が `0.49.0-beta.4` なら `0.49.1-alpha.1`、`0.49.1-alpha.2`…）。
- α の利用者は、α より新しい β・安定版を自動で受け取る。main で `0.49.0-beta.5` が出ても α の `0.49.1-alpha.N` より古いので、α の利用者は動かない。main の β の X.Y.Z が α を越えたら（`0.49.1-beta.1` など）、α の利用者にも届く。次の α はその上の PATCH にする（`release-bump.mjs` が、今までの β・安定版の X.Y.Z より新しくない α を止める）。
- 統合ブランチを main に入れた後の β は、α と同じ X.Y.Z の `-beta.1`（`0.49.1-beta.1`）にする。semver では `alpha` < `beta` なので、どの α より新しく、α の利用者もそのまま β へ移る。
- α の原稿（`releases/<版>.json`）は統合ブランチと一緒に main に入るが、β・安定版のアプリ内のリリースノート（`web/release-info.json`・`web/release-info-full.json`）には載せない。統合後の β の原稿で、α で入った変更をまとめる。
- α 自身の `web/release-info.json`・`web/release-info-full.json`（α の画面で見る「新しいこと」）には、α の原稿が入る（`scripts/release-info.mjs` が、版が α のときだけ α の原稿を含める）。統合ブランチの `package.json`・`package-lock.json`・`web/release-info.json`・`web/release-info-full.json` は、どれも α の版になっている。
- **統合ブランチを main に入れるときは、この 4 ファイルは main 側を取る。** 衝突を統合ブランチ側で解くと、main の版が α のまま残り、`web/release-info.json`・`web/release-info-full.json` にも α の原稿が残る。main 側を取ったうえで、`npm run release:prepare` などの既存の手順で作り直し、統合ブランチの版を持ち込まない（`release-bump.mjs --from integ/*` の β は、版上げが作り直すので起きない）。漏れは `scripts/release-main-guard.mjs` が止める。`test.yml` の `decision-ledger` が、base が main の PR と main 向けの merge_group のときだけ呼ぶ（統合ブランチ自身の CI と α のリリースは呼ばない）。

### 出す前の確かめ

`scripts/release-alpha-guard.mjs` の 3 つを、`release-bump.mjs` の α と `Evaluation release` の `source` ジョブ（読むだけの権限）の両方が使う。
- **形式を上げる変更は先に main へ入れる。** データの形式（`DATA_SCHEMA` と移行）・通信の形（`PROTOCOL_VERSION`・`IPC_RANGE`）・設定の形を変える変更は、先に main に入れて β で出してから統合ブランチに取り込む（[決定](decisions/desktop-release-versioning.md)）。α の利用者は後で新しい β へ移るので、α で保存したデータと設定をその β がそのまま読めなければならない。出す commit の `DATA_SCHEMA`・`PROTOCOL_VERSION`・`IPC_RANGE`（`core/main-link.mjs` と `desktop/server-link.cjs`）が origin/main より上なら止まる。設定の形は番号を持たないので、出す人が差分を見る。
- **GitHub の守り。** ruleset「release tags」が `refs/tags/v*` と `refs/tags/alpha-v*` の作成・更新・削除を admin だけに許し、ruleset「protect integ」が `refs/heads/integ/*` の削除と non-fast-forward を禁じる（2026-12 に入れた）。有効な ruleset がこれを守っていなければ止まり、足りないものを出す（読めないときも止まる）。GitHub の `*` は `/` をまたがないので、統合ブランチの名前は `integ/<名前>` の 1 段にする（`release-bump.mjs` は使うブランチそのものが守られていることも確かめる）。
- **古い α の Release は数十件を超える前に消す。** 今までに出した版は Release の一覧の 1 ページ目（新しい順に 100 件）しか見ない。そこが α で埋まると、その版の利用者に β・安定版が届かなくなる。`release-bump.mjs` は `alpha-v` の Release が 30 件を超えると注意を出す。消すのは統合後の β より古い α から（α の利用者は β へ移っている）。

### 出し方

1. 統合ブランチに origin/main を取り込み、検証して origin に置く（`release-bump.mjs` は、ブランチが origin/main を含み、origin/<ブランチ> より遅れていないことを確かめる）。
2. 統合ブランチの上で `node scripts/release-bump.mjs 0.49.1-alpha.1 --push` を打つ。上の確かめを通してから、原稿・版の commit・タグ `alpha-v0.49.1-alpha.1` を作り、`git push --atomic origin <ブランチ> alpha-v0.49.1-alpha.1` で送ってから、`gh workflow run evaluation-release.yml --ref main -f tag=alpha-v0.49.1-alpha.1` で公開を起こす。main の CI は待たない。文書の確かめは飛ばす（α は site に出さない。統合後の β で確かめる）。`--from`・`--stable` は付けられず、`--push` は `--offline` と一緒に使えない。起こせなかったときは、打つ命令を出して止まる。
3. `Evaluation release` は main のワークフローで動く。最初の `source` ジョブがタグを 1 回だけ commit に直し（push のときは `GITHUB_SHA` と同じことも確かめる）、α なら上の確かめを通す。後のジョブはその commit を checkout し、タグがまだその commit を指していることを確かめてから組む（β・安定版も同じ）。どのジョブも、手動実行であること・タグの commit が origin の `integ/*` に含まれること・`node desktop/release-channel.cjs <タグ>` が版と合うことを確かめる（v のタグは今までどおり main に含まれることを確かめる）。`ci-gate` は α でも、同じ commit・同じタグの push で回った CI（`test.yml` の `on.push.tags`）を使い回し、通っていれば `release-tests` を飛ばす（[release-ci-reuse.md](release-ci-reuse.md)「α のタグ」）。使えないとき（その commit の `test.yml` がタグで回らない・run が無い・取り消された）だけ、`release-tests` が全部のテストを回す。これは試験の 2 つの shard・画面の検査・速さの比べ（`compare:web`）の 3 つの shard の 6 つの束に並べてあり（1 本だと約 70 分、束 3 つだと約 34 分）、上限は束ごとに 75 分。速さの比べは `release-ui-perf` が 3 つの測りを集めて判定する。α では速さの比べの判定は警告だけで、越えても公開は止めないが、測りが欠けたときは止める（β・正式版はどちらも止める）。
4. `publish` は、Windows・macOS の配布物に添えた組んだ commit（`source-commit.txt`）が `source` の commit と同じことを確かめてから、Pre-release として公開し、`release-feed.mjs` が `alpha*.yml` だけが載っていることを確かめる。`plus-app-release` は起こさない。サイト（`site/tools/build-site.mjs`）は安定版だけを拾うので、α は載らない。

同じ `desktop-release` の並びに入るので、α と β の公開は重ならない。古い `Desktop signed release`・`Desktop publish or rollout` は α を扱わない（β・安定版だけ）。

### 利用者の操作

設定の「アプリ情報・更新」の「試験的な機能」に「α 版を受け取る」のスイッチを置く（release 設定の配布版だけ。見え方は [design-system.md](design-system.md)「アプリの更新」）。
- オンにするときは確かめの窓を出す。α は不安定なことがある・オフにすると今の α より新しい β か安定版が出たときにそちらへ移り、前の版には戻らない・新しい β か安定版へ移ってもデータはそのまま読める（上の「形式を上げる変更は先に main へ入れる」で守る）・不具合を知らせてほしい、を書き、「受け取る」で `channel` を `alpha` にする。窓を閉じたら何も変えない。
- オフは確かめずに `channel` を `beta` にする（先行版は受け取り続ける）。「先行版も受け取る」をオフにすると、α も外れて安定版になる。
- α を外しても `allowDowngrade` は常に `false` なので、今の α より新しい β・安定版が出るまで今の α のまま。
- α の版を新しく入れた人の既定の `channel` は `alpha`。前の版は `alpha` を知らないので、`updates.json` の `channel: alpha` を前の版が読むと、その版の既定に戻る。
- チャンネルは画面からデスクトップの更新の設定（`desktop/updates.cjs` の `preferences`）で変え、ops からは変えられない（変える op が無いので、承認カードも要らない）。

## リリース判定

| ケース | 必須確認 |
|---|---|
| 新規インストール | 両OS/CPUの起動、公式CLIの検出、オンボーディング |
| 旧版→新版 | 会話・下書き・設定・CLI認証が残り、更新後の会話を開ける |
| ターン/承認/ログイン/保存中 | 無停止の更新（既定）: ターンは待たずに切り替える。保持役の CLI は走ったまま残り、新サーバーが付け直して、ターンが中断されずに更新をまたいで終わる（切り替えの間に届く MCP の呼び出しは、新サーバーがデータ置き場の鍵を待つより前から待ち受け、旧サーバーがポートを手放した直後に取って保留し、準備の後に答える。保留は 120 秒・同時 256 件まで。鍵が取れなければポートをすぐ手放して旧サーバーへ戻す。`core/boot-gate.mjs`。手で起こしたサーバーは、固定のポートが塞がっていると最長 10 秒待つ）。承認待ちは新しい版の main で答えられる。再開できるターンは切り替えを止めない（`preserveTurns`）。再開できないターン・保存中・ログイン中は切り替えのロックが断り（人の答えを待つサーバー側の承認だけが残るときは、取り下げて通す）、`waiting` で理由を画面に出して自動でやり直す（30・60・120・300 秒）。`off`・合わない版: 適用を拒否し、処理を失わない |
| 更新で実行場所のプロセスが止まらない | 旧版→新版の更新の間、実行場所の `pleiad-node.exe`（サーバー）が止まらず、新しい main が付け直す（`$INSTDIR` の前方一致・中に実行場所が無いこと）。署名した旧版→新版で確かめる（試験用のインストーラーでの確認は下） |
| インストールした木が manifest と一致 | インストール後の `resources\app` が `manifest.json` の全ファイルと一致する（NSIS が黙って落としたファイルが無い。無いと実行場所を組めず `utilityProcess` に落ち、次の更新で子を止める）。Windows のリリースの CI は `release-ui-smoke.mjs` が runner の CPU のインストーラーを一時の場所へ黙って入れ、`desktop/runtime.cjs` の `install` で実行場所を組めることを確かめ、組めなければ失敗する。x64 のパッケージに ARM64 の `.exe`・`.dll` が残れば afterPack（`pack-runtime.cjs`）がその場で失敗する（その CPU では読まないうえに大きい。0.49.1-beta.7・beta.8 は、別途 sherpa-onnx-win-arm64 の DLL を NSIS が落としていた） |
| 新しいサーバーが立たない版 | 前の版のサーバーで動き続け、その旨が出る |
| 非互換の版 | データ形式・IPC の互換性検査に失敗したときだけ切り替えの確認を出す。互換性が合わないサーバーは起動しない |
| ダウンロード失敗・回線断 | 現行版で作業を続けられ、再試行できる |
| 改ざん・署名不正 | 更新を適用しない（`latest.yml` の sha512 と合わない・署名の改ざん・方針に無い署名者や発行元。無署名は、インストール済みの版の方針が `accept` のときだけ通る） |
| 無署名への橋渡し | 自己署名の旧版 → 橋渡しの版（自己署名・`unsigned: accept`）→ 無署名の版の順に、手動の操作なしで更新できる |
| 安定版/先行版 | betaが安定版に流れず、古い版に戻らない。正式な版が Latest、先行版が Pre-release で出る |
| α | α が β・安定版の利用者と今までの版に届かず（`alpha-v` のタグ・`alpha*.yml` だけ）、α を外しても古い版に戻らない。α が Pre-release で出て、Plus を起こさない |
| 段階配信 | 0%で対象外、100%で対象、設定変更後も同一端末の割当が安定 |
| 更新通知 | 初回導入は通知なし、更新後1回、リロードで再表示なし |

通常テストでは状態機械・保存・配布物照合・ロックを検証する。ブラウザーではIPCを模した画面状態を検証する。
未署名Windowsパッケージ生成は署名済みのOS更新テストの代わりにはならない。無停止の更新の本物のインストーラー（NSIS・electron-updater）での確認は、署名なしで appId・製品名・インストール先・データ置き場・実行場所・ポートを別にした試験用のインストーラーで行える（`scripts/zero-downtime/stage1-7/`。手順と結果は [docs/specs/desktop.md](specs/desktop.md#起動と更新)）。署名・スマホ・利用者の操作が要るものは同じ文書の「利用者に頼む確認」。
選んだOSで署名済み旧版から新版へのインストール試験が終わるまで一般公開しない。macOSを追加するときは実機・公証も確認する。
自己署名版の更新（2026-09-18、beta.2）で未確認: GitHub Releases からの実際の配信での更新、Windows ARM64。
無署名への移り方で未確認: 実際の配信での、自己署名の旧版 → 橋渡しの版 → 無署名の版の更新。無署名の NSIS のインストーラーが作れること（`NotSigned`・`app-update.yml` に `publisherName` が無い・`latest.yml` の sha512 と一致・方針で受け入れる）は 2026-10-14 に手元で確かめた。

### インストーラー画面の手元確認（Windows）

`build/installer.nsh` を変えたときの画面・起動の確認用。署名済みの更新試験の代わりにはならない。
インストーラーの引数は**更新前の版**の `quitAndInstall` が決める。`installer.nsh` と一緒に引数を変えても、その版から先の更新にしか効かない。

appId・製品名を変え、中身を「起動を記録して終わるだけ」の stub に差し替えて作る。
同じ appId だと導入済みの Pleiad を終了・上書きし、本物のアプリだと再起動時に `~/.agent-host` の実データで2台目が立つため。

```
npx electron-builder --win nsis --x64 --publish never -c.appId=jp.ply.updtest -c.productName=PlyUpdTest -c.extraMetadata.main=desktop/<stub>.cjs -c.directories.output=<出力先>
```

- stub は `desktop/` 配下に置く（`files` の対象）。`process.argv` を `%TEMP%` のログへ追記して `app.quit()` する。コミットしない。
- 導入は `<installer> /S /currentuser`、更新の再現は electron-updater と同じ `--updated --force-run`（サイレントなら `/S` を足す）。消すのは `"%LOCALAPPDATA%\Programs\PlyUpdTest\Uninstall PlyUpdTest.exe" /S /currentuser`。
- 画面の記録は `PrintWindow(h, hdc, 2)` で窓だけを撮る。`CopyFromScreen` は手前にある別のウィンドウを撮る。MUI の完了ページは PrintWindow では黒く写るので、ページの有無は起動ログ（`--updated` の有無）で判断する。
- Pleiad 自身が起動したインストーラーの窓が前面に出るかは、この方法では確かめられない（シェルから起動すると後ろに回る）。

### 内部名を変えた版から戻したときの片付け（Windows。Issue #134）

appId が `jp.ply.desktop`（GUID `6cc4cb2e-13ed-5673-aa7d-7c6340bf0fe9`・`Programs\Ply`）のインストーラーは、新しい内部名 `dev.pleiad.desktop`（GUID `9981391c-98cf-550f-9988-a89c2581609e`・`Programs\Pleiad`）の版が入っている PC では、先にそれをアンインストールする（`build/installer.nsh` の `customUnInstallCheck`）。内部名を変えた版から戻したときに、2 つが並ばないため。

- 新 GUID の HKCU・HKLM の `InstallLocation` を読み、そのアンインストーラーを `/S /KEEP_APP_DATA --updated --keep-shortcuts _?=<インストール先>`（全ユーザー向けは `/allusers` も）で待って走らせる。データ（userData・データ置き場・実行場所）は消さない。
- 外側のプロセスの終了コードは UAC の昇格で当てにならないので、新 GUID のレジストリが消えたこと（最大 約 15 秒）で成功を判定する。消えなければ、旧版は入れずにメッセージを出して終了コード 3 で止める（2 つ並べない。新しい版を「アプリ」から消してから、もう一度実行する）。
- 新 GUID が無い PC では何もしない（旧 → 旧の更新は変わらない）。新 GUID の版自身のインストーラーは自分を消さない。
- 動きの確認は CI の `windows-revert`（`scripts/zero-downtime/revert/run.mjs`）。試験用の 2 つの appId で NSIS のインストーラーを署名なしで作り、新 → 旧の順に入れて、新が片付くこと・アンインストールの項目が 1 つだけ残ること・データが無傷なことを見る（片付けの無い対照のインストーラーでは 2 つ並ぶことも見る）。旧 → 旧は本番の更新と同じ引数（`--updated /S --force-run`）で入れ、入れ先に置いた目印のファイルが消える（前の版のアンインストーラーが実際に走る）ことと、旧版のアンインストーラーが 0 以外を返すときはテンプレートと同じく終了コード 2 で止まることも見る（テンプレート既定のエラーの窓は `/SD` が無く、黙って入れるときも利用者に出る。製品の installer.nsh はこれを変えず、片付けに失敗して終了コード 3 で止まるときの窓も同じく `/SD` を付けない（黙って入れるときも出す）。試験のビルドだけ、試験用の .nsh が `PLEIAD_TEST_SILENT_DIALOG` を定義して `/SD IDOK` を付け、窓で止まらないようにする。製品の .nsh がこの定義を持たないことは `verifyWindowsInstallerRevert` と単体試験が見る）。手元でも `node scripts/zero-downtime/revert/run.mjs` で同じ確認ができる（`temporary/revert` に作り、本物のインストール先・GUID とは重ならないことを毎回確かめる）。
- リリースのビルドが、この処理を持つ `installer.nsh` を使っていることは `scripts/verify-windows-architectures.mjs`（`verifyWindowsInstallerRevert`）が見る。コンパイル済みの NSIS は圧縮されていて中身を直接は探せないので、ビルドの設定（`builder-effective-config.yaml`）が指す `.nsh` を確かめる。
- 未確認: タスクバーのピン留めを元の版へ付け直す手順（片付けの手順 3 の逆。ピンは残るが、指す先が消えた新版のままになりうる）、UAC の実際の昇格の画面、実際の N+1 の版と本物の Pleiad が起動中のときの動き。
- N+1 の版（新 GUID）のアンインストーラーも、データは `--updated` と `/KEEP_APP_DATA` で消さない。PR-7w は新 GUID のアンインストーラーにデータを消す処理を足していない（`installer.nsh` のファイルを置く前の部分に `RMDir`・`Delete` が無いことは単体試験が見る）。

### 改名前の内部名の版から上がるときの引き継ぎ（Windows。Issue #134・PR-7w）

appId が `dev.pleiad.desktop`（GUID `9981391c-98cf-550f-9988-a89c2581609e`・実行ファイル `Pleiad.exe`・入れ先 `%LOCALAPPDATA%\Programs\Pleiad`）の版のインストーラーは、改名前の `jp.ply.desktop`（GUID `6cc4cb2e-13ed-5673-aa7d-7c6340bf0fe9`・`Ply.exe`・`Programs\Ply`）の版が入っている PC では、先にそれをアンインストールして、入れ方を引き継ぐ。この処理は `build/installer.nsh`（旧 GUID の版の戻す処理と同じファイル。`APP_GUID` と 2 つの GUID の比較で向きを分ける）にあり、何版を飛ばしても上がれるよう、ずっと残す。`nsis.guid` は固定しない（GUID は appId から決まる。固定すると旧い版と見分けられない）。

- `customInit`: 旧 GUID の HKCU・HKLM の `InstallLocation` を読む。全ユーザー向け（HKLM）にだけ入っていた PC は、全ユーザー向けの扱いにする（管理者への昇格はテンプレートの道で、UAC は 1 回）。
- `customUnInstallCheck`（ファイルを置く前）: 旧 GUID のアンインストーラー（`Uninstall Ply.exe`）を `$PLUGINSDIR` に写し、`/S /KEEP_APP_DATA --updated [--keep-shortcuts] _?=<旧い入れ先>`（全ユーザー向けは `/allusers`、自分のみは `/currentuser`）で待って走らせる。新しい版の入れ方と同じ側の旧版はショートカットを残し、反対側の旧版は旧いアンインストーラーが自分のショートカットと AUMID を外す。消えたことは旧 GUID のレジストリで確かめる（最大 約 15 秒）。消せなければ、新しい版は入れずにメッセージを出して終了コード 3 で止める（2 つ並べない。窓には `/SD` を付けず、黙って入れるときも利用者に出す。試験のビルドだけ `PLEIAD_TEST_SILENT_DIALOG` で `/SD IDOK`）。成功したら、旧い入れ先が既定（`Programs\Ply`）以外で、`/D=` の指定が無く、画面で選ぶ機会が無い（更新・黙って入れる）ときは、その入れ先を新しい版の入れ先にする。
- `customInstall`: タスクバーの固定（`%APPDATA%\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar`）のうち、旧い `Ply.exe` を指すものを `Pleiad.exe`（アイコン・作業フォルダーも）へ書き換えて AUMID を付け直す。旧い版にあった（利用者が消していなかった）デスクトップ・スタートメニューのショートカットだけを新しい exe・AUMID で残し、名前が違う旧いものは外す。
- 起動後（`desktop/`）: `pleiad://` とログイン時の起動は、起動のたびに今の exe へ直す既存の処理がそのまま新しい exe を登録する。ログイン時の起動の Run の値は、名前が AUMID なので旧い名前（`jp.ply.desktop`）の値を引き継いで消す（`desktop/login-item.cjs`）。更新の置き場 `%LOCALAPPDATA%\agent-host-updater` は、package.json の `name` を変える版（PR-6）以降に消す（`desktop/legacy-cleanup.cjs`。今の置き場と同じ名前の間は消さない）。
- データは消さない: 旧いアンインストーラーへ `--delete-app-data` を渡さず、`/KEEP_APP_DATA` を渡す。userData・`~/.agent-host`・実行場所には触れない。
- 動きの確認は CI の `windows-forward`（`scripts/zero-downtime/forward/run.mjs`）。試験用の 2 つの appId で NSIS のインストーラーを署名なしで作り、旧 → 新を本番の更新と同じ引数（`--updated /S --force-run`）で入れて、次を見る: 旧い入れ先とアンインストールの項目が消え、新しい項目が 1 つだけ残る・データが無傷・ショートカットと試験用のタスクバーの固定（偽のフォルダー）が新しい exe を指す・選んだ入れ先を引き継ぐ・全ユーザー向け（ランナーは管理者）・旧い版のアンインストーラーが失敗する／無いときは入れずに終了コード 3 で止まる・旧い版が無い PC は変わらない・引き継ぎの無い対照のインストーラーでは 2 つ並ぶ・旧い exe が起動中のまま入れても、旧いアンインストーラーが止めて入れ替わる（止められなければ終了コード 3 で旧い版が使えるまま残る）かのどちらかで、データは無傷（場面 12。試験用の旧い exe は 2 プロセス起動する。electron-builder の NSIS は入れ先の下のプロセスを PowerShell の `(…).Count -gt 0` で数えるため、Windows PowerShell 5.1 では 1 件だけだと止めるべきものが無いと見なし、止めずに入れ先のファイルだけ動かして入れ替える。Electron は複数のプロセスで動くので実物では起きにくい）。本物の Pleiad のインストール先・GUID・タスクバーには触れないことを `assertForwardIsolated` が毎回確かめる。手元でも `node scripts/zero-downtime/forward/run.mjs` で同じ確認ができる（全ユーザー向けの場面は管理者で走らせたときだけ）。
- リリースのビルドが appId・実行ファイル名・この処理を持つことは `scripts/verify-windows-architectures.mjs`（`verifyWindowsInstallerForward`）が見る。製品の `installer.nsh` が試験用の差し替え（`PLEIAD_TEST_PIN_DIR`・`PLEIAD_TEST_SILENT_DIALOG`）を定義しないことも見る。

**利用者が 1 度だけすること**
- 全ユーザー向けに入れていた人: 初めて上げるときに UAC の許可が 1 回出る。
- 通知を切っていた人: 通知の設定は AUMID ごとに持つので、新しい Pleiad の通知を、Windows の設定（システム > 通知）でもう一度切る（旧い名前の設定は引き継げない）。
- タスクバーの固定は付け替えるが、固定の並び順が入れ替わることがある。

**未確認**
- 本物の Windows の実機での、旧い版（`Ply.exe`）から新しい版への実際の更新（自動更新・UAC の画面・Pleiad が起動中のとき）。CI は試験用の appId と偽のタスクバーのフォルダーまで。
- 固定に付け直した AUMID が、実際のタスクバーとトーストの表示で効くこと（CI は固定のファイルの指す先まで確かめる）。
- ログイン時の起動の Run の値について、Electron の `getLoginItemSettings().launchItems` が旧い名前の値を返すことと、`name` を指した `openAtLogin: false` で消えること（試験は偽の `app` で確かめる。実機では未確認）。
- Microsoft Store 版は、appId と実行ファイル名の変更が入るが、App Execution Alias の名前は `Ply.exe` のまま（`build/appx-manifest.xml`）。Store の識別子（identityName）は変わらないので、データの置き場は変わらない想定だが、実際の Store 審査・更新は未確認。**Microsoft Store 版を出す前に、App Execution Alias（`Ply.exe`）と exe 名（`Pleiad.exe`）の食い違いで動くかを実測する**（リリースの前提条件。実測するまで Store 版は出さない）。

### 完了通知が出ないときの切り分け（Windows）

コードを疑う前に、Pleiad がトーストを出したか・Windows が表示を止めたかを分ける（2026-09-23 に調べたときは、完了はすべて Windows に届いていた）。

- **Pleiad が出したか**: `%LOCALAPPDATA%\Microsoft\Windows\Notifications\wpndatabase.db`（`-wal` / `-shm` も一緒に）を作業用の場所へコピーし、python の sqlite3 で読む。`NotificationHandler.PrimaryId = 'jp.ply.desktop'` の `RecordId` で `Notification` を引くと、`ArrivalTime`（FILETIME、UTC）と `Payload`（トーストの XML。2 つ目の `<text>` が会話名）が出る。これを `~/.agent-host/sessions.json` の `completedAt` と突き合わせる。コピーには通知の本文が入っているので、見終わったら消す。
- **Windows が止めていないか**: `CreateToastNotifier('jp.ply.desktop').Setting` が `Enabled` であることを確かめる。そのうえで同じ notifier からテストのトーストを出し、バナーが出るかを利用者に見てもらう。
- **応答不可がオンか**: WNF の `0x0D83063EA3BF1C75`（QUIETHOURS_ACTIVE_PROFILE）を `NtQueryWnfStateData` で読むと分かる。0 はオフ（制限なし）。1 は重要な通知のみ、2 はアラームのみ（未確認の解釈）。全画面の使用中とゲーム中は自動の規則で切り替わるので、調べた時点の値だけでは過去の状態は分からない。

参照: [electron-builder v26 Auto Update](https://www.electron.build/v26/docs/features/auto-update/)、
[Windows署名](https://www.electron.build/v26/docs/features/code-signing/code-signing-win/)。
署名の対象条件: [Microsoft Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart)。
