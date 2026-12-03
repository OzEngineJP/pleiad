# 段 1 G7 作業報告

## Markdown 編集とワークスペースのページ編集

`web/md-editor.mjs` の会話入力欄は Markdown 原文を正本にし、記法を含めた文字位置で選択範囲と独自の元に戻す履歴を管理する。ワークスペースのページ編集の `EditableText.tsx` は、ブロック内の表示文字の位置と書式の区間を使い、共同編集とコメントを扱う。編集欄そのものの共用には、既存の入力、貼り付け、選択、元に戻す動作を保てる対応が必要。

`SharedMarkdown.tsx` と会話の Markdown 表示は共通の描画処理を利用している。プレビューや Mermaid にはこの処理を使える。選択範囲を取得する実装も重なるが、位置の基準が異なるため、そのまま共用できるのはブラウザーの選択範囲を取得する部分まで。

## 移行、削除、残したファイル

- `web/release-notes.mjs` の描画を `ReleaseNotes.tsx` へ移した。版の範囲の計算とリンクの安全化は既存のモジュールに残した。旧設定画面の `web/updates.mjs` を削除し、現行の更新設定とデータ層を対象に試験を移した。
- `web/mobile-notify.mjs` のスマートフォン用の通知帯を `MobileNotifyBand.tsx` へ移した。イベントの購読と通知先への移動は元のモジュールが持つ。`web/modal-title-bar.mjs` が作っていた色を読む要素は HTML に置き、Windows のタイトルバーと連動する処理は残した。
- `web/session-todo-tabs.mjs` の Plus ボードを `TodoBoard.tsx` へ移した。ボード取得、会話との関連付け、既存の React タブと表示面の切り替えは元のモジュールが持つ。
- `web/session-todo-tabs.mjs` の一覧追加、検索、既存ボードの登録、作成画面を `TodoChooser.tsx` に移した。候補の取得・保存とタブの選択は既存の処理を使う。
- `web/md-editor.mjs` の書式ツールバーとリンク入力を `MarkdownToolbar.tsx` に移した。ブラウザーが編集する行と添付、入出力、選択範囲、変換中の入力、元に戻す処理は既存の編集エンジンで扱う。
- `web/window-frame.mjs` と `web/window-notice.mjs` の描画を `WindowLayer.tsx` と `WindowNotice.tsx` に移した。ウィンドウ管理の計算、既存の iframe の移動、接続案内の状態と操作は既存の処理を使う。
- `web/plus-inbox.mjs` の「届いた変更」の一覧を `PlusInbox.tsx` に移した。差分の計算と見えない制御文字の表示への変換は純粋関数のまま。差分の描画は `LineDifference` を会話の文脈の変更表示と共用する。同期設定から開く行も `PlusSyncInboxRow` に移した。
- `web/connectors-fail.mjs` のログインの案内、待ち、再送、取り消し、結果の表示を `ConnectorsFailure.tsx` に移した。履歴の既存の取り付け経路を使う。原因の特定、ログインの待ち、再送は既存の処理を使う。
- `web/auth-expired.mjs` の自動再送を知らせる行を `AuthFailure.tsx` に移した。失敗した行と同じ見出しを使う。認証・再送の条件とフォーカスの判定は既存の処理を使う。
- `web/auth-links.mjs` のログイン用リンク、コピー、コピーの結果を `AuthLinkContents.tsx` に移した。会話履歴にも同じ部品を使い、接続の行と初回案内は既存の取り付け位置を使う。
- `web/header-entries.mjs` の作業ダイアログにあるブラウザーの入口を `BrowserEntryContents` に移し、会話の入口と共用した。ハンドオフ、元の要素へのフォーカス、押下の振り分けは既存の処理を使う。
- `web/header-usage.mjs` の使用量の札、見出し、一覧を `HeaderUsage.tsx` に移した。使用枠の選定と、画面幅に応じてポップアップとシートの間で内容を移す処理は元のモジュールで扱う。設定の使用量と接続先の状態表示を `UsageConnection` に揃えた。`web/usage.mjs` はデータの集計と整形だけを持ち、旧設定画面の描画を削除した。
- `web/onboarding.mjs` の作業場所の表示を React に移した。初回案内を開く条件、フォルダーの選択、エージェントの接続と終了の処理は既存の処理を使う。
- `web/plus-approval.mjs` の端末の承認を `PlusApproval.tsx` と共通のダイアログに移した。端末の承認状態の監視と承認する端末の選定は既存の処理を使う。
- `web/plus-sync.mjs` の同期状態と操作を `PlusSync.tsx` に移した。同期の間隔の保存、同期の開始と停止は既存の設定と保存処理を使い、元のモジュールには状態や単位の表示に使う関数を残した。
- `web/session-context.mjs` の指示、Pleiad が追加した指示、Skills の定義一覧と選択、外部 MCP の接続状態とログイン、フックの定義と実行履歴を `ContextInstructions.tsx` に移した。追加指示の Markdown 表示はページの表示と同じ共通部品を使う。定義の選択と保存、接続先の取り外しと復帰、ログイン、フックの編集には既存のデータ層を使う。
- `web/session-todo.mjs` の予約取り消しの確認を既存の React の ToDo 行に移した。行の寸法とグラフの座標、ポインター操作、取り消しの要求と更新は既存の処理を使う。
- `web/notification-inbox.mjs` の通知一覧はすでに `NotificationInbox.tsx` で描画され、Zustand の通知状態を使う。元のモジュールは通知の読み書きと組み立てを持つ。
- `web/brand-marks.mjs` の共有アイコン登録、`web/client-agents.mjs` のエージェント情報とアイコンの仲介、`web/client-keyboard.mjs` の全画面のキー入力、`web/frame-bridge.mjs` のフレームと既存画面の接続は既存の役割を保った。フレーム自体は既存の `AppFrame` が描画する。
- `web/plus-host-rows.mjs` と `web/plus-host-windows.mjs` は段 2 の担当範囲。最後の差分検査の対象にも含めた。

## React 移行検査の基準

`fea5dc6c1` の基準から旧画面の操作部品や直接の要素操作などは 5,293 件から 4,822 件に減少した。ファイルと検査規則の組み合わせは 1,057 組から 996 組に減少し、増えた組み合わせは 0 組。画面から通信への直接呼び出しは 0 件で、画面の入口は 287 行。ネイティブのラジオボタンを作る場所は共通入力部品に置き、画面が個別に作ったラジオボタンは引き続き検出する。

変更前は `git show main:tests/fixtures/react-ui-baseline.json`、変更後は `node tests/unit/react-ui-lint.mjs` の結果から数えた。最初に載せ直した `45a026cd4` の基準は 5,410 件、1,071 組だった。会話履歴の移行が入った `57ee06594` と、ページ同期の修正が入った `fea5dc6c1` の基準は同じだった。

| ファイル（`web/` 以下） | 前 | 後 |
|---|---:|---:|
| `auth-expired.mjs` | 6 | 1 |
| `auth-links.mjs` | 5 | 1 |
| `connectors-fail.mjs` | 23 | 3 |
| `header-entries.mjs` | 3 | 0 |
| `header-usage.mjs` | 73 | 10 |
| `md-editor.mjs` | 51 | 38 |
| `mobile-notify.mjs` | 8 | 0 |
| `modal-title-bar.mjs` | 4 | 3 |
| `onboarding.mjs` | 21 | 18 |
| `plus-approval.mjs` | 15 | 0 |
| `plus-inbox.mjs` | 30 | 0 |
| `plus-settings.mjs` | 43 | 42 |
| `plus-sync.mjs` | 49 | 0 |
| `release-notes.mjs` | 25 | 1 |
| `session-context.mjs` | 111 | 28 |
| `session-todo-tabs.mjs` | 55 | 9 |
| `session-todo.mjs` | 55 | 47 |
| `ui/frame/settings/UpdateSettings.tsx` | 2 | 1 |
| `updates.mjs` | 5 | 0 |
| `usage.mjs` | 63 | 0 |
| `window-frame.mjs` | 17 | 0 |
| `window-notice.mjs` | 9 | 0 |

## 試験

- `node tests/run.mjs --jobs 4 release-notes updates-view web-interrupt react-ui-lint` は 207 / 207 判定、6 スイート通過。指定した文字列に一致する関連スイートも実行された。
- `npm run test:web` はビルド、型検査、ブラウザー向けの試験、移行検査を通過。フレームの試験で辞書を `D:\web\locales` に探す警告が出た。
- `node tests/run.mjs --jobs 4 notify-web modal-title-bar react-ui-lint` は 77 / 77 判定、3 スイート通過。
- `node tests/run.mjs --jobs 4 session-todos session-todo-model react-ui-lint` は 105 / 105 判定、3 スイート通過。`node tests/browser/session-todo-tabs.mjs` は 1280px と 360px × 明暗の全 4 組で通過。
- 偽のホストを一時ポートで起動し、`tests/browser/composer-editor.cjs` の 91 / 91 判定と `tests/browser/markdown-editing-persistence.cjs` の 24 / 24 判定を確認した。リンク入力で Escape と Enter を押す操作、変換中の入力、下書きの保存と復元を含む。
- `node tests/run.mjs --jobs 4 window-frame react-ui-lint` は 97 / 97 判定、2 スイート通過。移動中のポインター座標と、前面に出した後も中身の iframe が同じ要素であることを確認した。
- `node tests/run.mjs --jobs 4 plus-inbox-ui plus-settings react-ui-lint` は 177 / 177 判定、5 スイート通過。`node tests/browser/plus-sync-inbox.mjs` も通過し、差分表示、新しい版の到着、実際の取り込みと破棄、次の見出しへのフォーカスを確認した。
- `node tests/run.mjs --jobs 4 connectors-fail-ui react-ui-lint` は 43 / 43 判定、2 スイート通過。ログインを取り消したときのフォーカス、自動再送、会話の行が外れた後の扱いを確認した。
- `node tests/run.mjs --jobs 4 web-interrupt react-history react-ui-lint` は 74 / 74 判定、2 スイート通過。
- `node tests/run.mjs --jobs 4 session-context-place context-tabs-and-lock-tip react-ui-lint` は 84 / 84 判定、3 スイート通過。外部 MCP の認証リンクは HTTP と HTTPS の場合に表示し、認証完了後に開始ボタンが消えることを確認した。

### 新しい `main` に載せ直した後の検査

- `npm run build:web` と `npm run lint:i18n` は通過。最終の翻訳検査で、外部ツールの保存中と使用量の画面で使う 6 個の翻訳キーの指定を修正した。ビルドでは、最小化後に 500 kB を超えるまとまりの警告が出た。
- `npm run test:web` は最後の載せ直し後にも再実行した。ビルドと型検査、16 ファイルの 184 テスト、`PLEIAD_TEST_UI_LINT_BASE` に `fea5dc6c1` を指定した React 移行および同期の 31 判定を通過した。
- `node tests/run.mjs --jobs 4 release-notes updates-view web-interrupt notify-web modal-title-bar session-todos session-todo-model window-frame plus-inbox-ui plus-settings connectors-fail-ui react-history plus-approval header-entries header-usage conversation-usage usage-live onboarding session-context-place context-tabs-and-lock-tip react-ui-lint` は 24 スイート、823 / 823 判定を通過した。
- `fea5dc6c1` に載せ直した後は `node tests/run.mjs --jobs 4 release-notes updates-view web-interrupt notify-web modal-title-bar session-todos session-todo-model window-frame plus-inbox-ui plus-settings connectors-fail-ui react-history header-entries header-usage conversation-usage onboarding session-context-place context-tabs-and-lock-tip react-ui-lint usage-reset usage-failures usage-carry opencode-usage plus-sync-ui login-cancel workspace-data` で 31 スイート、988 / 988 判定を通過した。前の実行では別の作業ツリーが追加されたため試験ランナーの検査に失敗したが、この再実行では通過した。
- `node scripts/release-ui-smoke.mjs --source` は一時データを使い、新規環境と既存環境の両方で起動を確認した。
- 一時ポートと偽のホストを使って `tests/browser/composer-editor.cjs` と `tests/browser/markdown-editing-persistence.cjs` を再実行し、91 / 91 判定と 24 / 24 判定を通過した。
- `node tests/browser/session-todo-tabs.mjs` は 1280px と 360px × 明暗の全 4 組で通過。`node tests/browser/plus-sync-inbox.mjs` は 22 / 22 判定、`node tests/browser/plus-sync-admission.mjs` は 23 / 23 判定を通過した。
- `node tests/browser/session-context-loading.mjs` の全組み合わせの試験では 22 ケースを通過した。続く 1280px・暗色の部分更新では、会話一覧に試験用の会話が表示されず、右パネルを開く前に時間切れになった。部分更新と応答の順序が入れ替わるケースを 1280px と 360px × 明暗で再実行し、8 ケースすべてを通過した。
- `node tests/browser/context-tabs-and-lock-tip.mjs` は 360px と 1280px で指示、Skills、MCP、フックの鍵の吹き出しを確認した。後半は Devin の試験用の会話が一覧に表示されず、右パネルを開く前に時間切れになった。
- `node tests/browser/login-cancel-card.mjs` は、設定の試験用エージェントにあるログインボタンを待つところで時間切れになった。初回案内の設定ボタンから開く手順でも、試験用エージェントのログインボタンが非表示のままで、実ブラウザーではリンクのコピーや取り消しまで確認できなかった。
- 取り込み前に `main` の `fea5dc6c1` を一時作業ツリーへ展開し、`npm run build:web` の成功後に同じ `node tests/browser/login-cancel-card.mjs` を実行した。G7 ブランチでも同じ試験を再実行し、両方とも設定の `#authSec .agent-card[data-agent="fake"] [data-act="login"]` が表示されるのを 20 秒待って終了コード 1 になった。ログイン操作に入る前の時間切れは G7 の変更前から再現する。
- `main` のタイムアウト時点では、初回案内の状態が `first` でダイアログが開いており、設定画面は閉じていた。対象のボタンは 0 件だった。試験はダイアログを直接閉じてから `#settings` をプログラムで押すが、設定へ移れないと初回案内を出し直す実装と噛み合っていないとみられる。
- `git diff --check main...HEAD` は通過。`web/plus-host-*.mjs`、`web/transport.mjs`、`web/workspace-data-request.mjs` は `main` との差分が 0 件だった。

## コミット

`git rebase main` でまず `45a026cd4` に載せ直した。衝突した旧配置の段 0 のコミットは、新しい `main` の段 0 が同じ移行準備を含むことを確認し、再適用を省いた。作業中に `main` へ入った会話履歴の移行を含む `57ee06594` に再度載せ直し、ブラウザーの入口と使用量の試験を取り込み後の画面に合わせた。ページ同期の修正が入った `fea5dc6c1` にも載せ直した。

- `ca14cf032` Render update release notes in React
- `bebe51bb9` Render the mobile notification band in React
- `714ad6a88` Render the conversation ToDo board in React
- `ebbd66d46` Render the Markdown selection toolbar in React
- `c25f940a3` Render host window frames and notices in React
- `a63f94794` Render the conversation ToDo chooser in React
- `79aedbb47` Render incoming Plus sync changes in React
- `c4ba9239d` Render connector sign-in failure rows in React
- `b0b1565e3` Render the sign-in resend notice in React
- `35c1a0080` Expose migrated translation keys to the i18n checker
- `6b17b5781` Render Plus sync approval in React
- `61b6dc7b0` Share the React browser entry with the work dialog
- `4abe39e53` Render Plus sync status and controls in React
- `1093af91e` Render login links, onboarding path and conversation instructions in React
- `f21b074ac` Render conversation usage in React and share connection details
- `6afb238e6` Render session skill definitions and choices in React
- `683606db3` Retire legacy usage rendering and exercise the React settings page
- `97764f7f3` Use React controls for ToDo wake cancellation
- `c8af1f385` Clean up the login link adapter ending
- `973c5fe00` Render conversation MCP connections and hook history in React
- `d8c4dd289` Expose context and usage labels to translation checks

## 見た目と動き、残りの作業

- リリースノートは同じ版の本文、題、日付だけが変わった場合、既存の行を維持して該当箇所を更新する。版の開閉、追加表示、追加行へのフォーカス、動きを減らす設定を試験した。
- 会話の Markdown は、編集可能な行と添付表示の描画が残っている。会話の入力、選択、変換、元に戻す履歴の契約を保ったまま、ページ編集と共通にできる処理を検証してから移す。
- 会話の ToDo は、パネルの枠、標準ボードの項目の組み立て、グラフのつなぎ線、全体図、拡大縮小と窓の寸法を反映する DOM 操作が残っている。標準ボードは項目の高さを計測し、ドラッグやアニメーション中は同じ要素の座標を更新する。
- 初回案内は、HTML にあるダイアログの開閉とエージェントの一覧の組み立てが残っている。初回案内、設定、会話で共用するエージェント行と連動している。
- 会話の右パネルは、空のときと読み取り中の表示、画面全体の取り付け、設定と共用している鍵の表示と Pleiad が渡したフックの一覧が残っている。

<!-- done -->
