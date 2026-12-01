# エージェントごとの設定と挙動

Pleiad は各エージェントの CLI とログイン（またはサブスクリプション）を使う。利用者がそれぞれ用意し、Pleiad は資格情報を代わりに発行しない。

秘密情報と変数の変更は、走っているターンの `ply_shell` にも次のコマンドから反映する。Claude の Bash と OpenCode のシェルには途中で入れ直す。Codex・Antigravity・Devin・Grok のエージェントのシェルは次のターンからで、入力のカードの保存通知を途中で受けた場合は Pleiad がターン終了後に一度、新しいターンで続きを頼む（[ADR 0217 の追記](adr/0217-secrets-and-variables-for-agents.md#追記2026-11-16-走っているターンのシェルにも反映する)）。既に起動しているコマンドの env は変わらない。

## Claude Code

認証は Claude Code のログインをそのまま使う。`ANTHROPIC_API_KEY` が設定されているとそちら（従量課金）が優先されるので、サブスクリプションで動かすなら未設定にしておく。

Claude のサブスクリプションを複数使い分けるなら、設定の「エージェント設定」→ Claude Code の［接続先］の［＋ 接続先を追加］で公式のアカウントを足して［ログインする］と（アカウントごとの専用の設定フォルダを使う。[ADR 0353](adr/0353-claude-single-login-remove-setup-token.md)）、会話ごとに入力欄（モデルの隣）の「接続先」で選べる（画面の「接続先」は CLI のログイン・登録したアカウント・互換の接続先の 1 つの一覧。[ADR 0359](adr/0359-connections-unify.md)）。選ばない会話は CLI のログインで動く（［既定にする］で新しい会話の既定を変えられる）。モデルの一覧もアカウントごとに引くので、承認された組織のアカウントにだけ出るモデル（Claude Mythos など）は、そのアカウントを選んだときだけ並ぶ（[ADR 0329](adr/0329-claude-per-account-model-catalog.md)）。
トークンはブラウザーでログイン中の claude.ai のアカウントで発行されるので、発行前にそのアカウントへ切り替えておく（使用量の表示の認可と別のアカウントのトークンなら、一覧に警告が出る）。

ログイン（OAuth）の期限が切れても `claude auth status` はログイン済みを返す。会話のターンが 401 で失敗すると、Pleiad はその失敗の行に「ログインの有効期限が切れています」と［ログインし直す］を出し、設定の Claude の行の下にも ⚠ の 1 行を出す（見分けは SDK の `authentication_failed`・`api_error_status: 401` と、例外の文面。覚えるのはサーバーのメモリだけ。[ADR 0212](adr/0212-claude-auth-expired.md)）。設定の行の名前の下に、Pleiad が使う `claude` の実行ファイルのパスを出す（Claude のデスクトップアプリに入っている別の Claude Code と取り違えないため。版はパスの説明に出す）。

Claude が裏で走らせたコマンド（Bash の裏実行・120 秒を超えて裏へ回ったもの）は、入力欄の上のバックグラウンドのチップから開くと、出力の末尾（最大 8 KiB。SDK の `getTaskOutput`）を端末の形で見られ、［停止］で止められる。開いている間は約 2.5 秒ごとに読み直す。読めるのはそのコマンドを抱えたターンが走っている間で、ターンが終わった後は最後に取得した出力を残す。

Claude では会話のメタ情報の正本が `~/.claude`（SDK ネイティブの tag / customTitle / fork）なので、Pleiad で付けた状態やタイトルは公式の CLI・VS Code 拡張からも見える。

## Codex

ログインはサイドバー下の「バックエンド認証」から行う（`~/.codex/auth.json` は codex が書く）。

設定の Codex の［接続先］から公式のアカウントを追加してログインすると、会話ごとに入力欄の「接続先」で選べる。選ばない会話は CLI のログインを使う。登録したアカウントは認証と app-server を分け、CLI の設定・会話の記録・書き手のロックを共有する。Windows ではファイルのシンボリックリンクを作れる環境が必要。使用量の枠もアカウントごとに出る。

承認モードは「都度確認」「auto」「全部自動」「Bypass」「読むだけ」。

- 「全部自動」は作業ディレクトリ内の制限を残して確認を省く。
- 「Bypass」は確認なしで Codex のサンドボックス制限を解除し、全ファイル・ネットワークへのアクセスを許可する。
- 変更は次のターンから反映され、実行途中のターンや既存の承認待ちは変更しない。
- OS や管理者が別途設定した権限制限は Bypass でも解除されない。

## Antigravity

Google のサブスクリプション枠（AI Pro / Ultra）を使える唯一のバックエンド。

未インストールなら「バックエンド認証」に「インストール」が出る。インストーラーは Windows なら `%LOCALAPPDATA%\agy\bin`、Unix なら `~/.local/bin` へ置く。どちらも Pleiad が直接見るので、入れたあとは「再確認」だけでよく、Pleiad の再起動は要らない。

**ログインは端末で行う。** `agy` は認可コードを端末からしか読まないため、Pleiad からは回せない（公式も「Authenticate once with an interactive `agy` session first」としている）。「ログイン」を押すと端末で実行するコマンドが出るので、それを実行して Google にログインする。済むと Pleiad が気づいて表示が切り替わる。資格情報は OS の資格情報ストアに入るため、ログアウトも `agy` 側で行う。

`agy` は ACP（`agy acp`。1.5.15 以上。[ADR 0365](adr/0365-antigravity-on-acp.md)）で動かす。ツールの確認は Pleiad の承認カードで答え、選べる承認モードは「都度確認」「編集は自動」「自動判断」「計画のみ」「全部自動」の 5 つ。新しい会話の既定は今までどおり「全部自動」（`--dangerously-skip-permissions` の起動の旗。全部自動とそれ以外の行き来だけは agy を起こし直す）。組織の管理者が確認を求める設定のときは、旗を付けても確認の要るツールが拒否されるので、その旨を会話に知らせる。本文とツールは逐次流れ、走っているターンへの途中送信も使える。`agy` に一覧も履歴も無いため、会話の控えは Pleiad が `AGENT_HOST_DATA` の下に書く。

Antigravity は、1 つ目（今ログインしているアカウント）を OS の鍵束のまま使い、2 つ目以降の登録アカウントだけをトークンのファイル保存で分ける（`AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`・`agy acp --app-data-dir`。[ADR 0366](adr/0366-antigravity-multiple-accounts.md)）。Claude・Codex と同じ［接続先］の面で足し、会話ごとの選択・bot・委譲・使用量の振り分けも同じに使える。足すときも［＋ 接続先を追加］を押せばすぐ名前の欄が開き、注意のモーダルは出ない（Google の規約は、改変していないハーネスを ACP・サブエージェント・headless で使うことを明記で許可している。[ADR 0387](adr/0387-antigravity-no-add-notice.md)）。起動のたびにログの印でファイル保存が効いているかを確かめ、出なければ鍵束へ戻さず止まる（`AGY_FILE_STORAGE_UNSUPPORTED`）。データの置き場がユーザーフォルダーと別のドライブのときは断る（`AGY_APP_DATA_UNREACHABLE`）。ログインが要るときは `AGY_NOT_LOGGED_IN`（［ログインする］）。

## OpenCode

OpenCode v2.0.32 以降の v2（`opencode`）の接続先をそのまま使う。OpenCode Zen の無料のモデルはログイン無しで使え、ChatGPT Pro/Plus・GitHub Copilot・API キーの接続先は端末の
`opencode auth login` でつなぐ（「ログイン」を押すとそのコマンドが出る。終わると表示が切り替わる）。外すのも端末の `opencode auth logout`。

複数のログインを使う場合は、設定の OpenCode の［接続先］から公式のアカウントを追加する。Pleiad が表示する専用のコマンドを、Pleiad が動いている PC の端末で実行してログインする。会話ごとに入力欄の「接続先」で選べ、切替時には保存した会話を引き継いで新しい実行区間を始める。既存の OpenCode のログインは書き換えない。

使用枠は OpenCode Go・ChatGPT・GitHub Copilot の接続から読み取る。Go は既存の OpenCode OAuth access または API キーを Bearer として `GET https://opencode.ai/zen/go/v1/usage` に付け、5時間・週次・月次を取得する。`usage.{rolling,weekly,monthly}.percent` は百分率、`resetsAt` は絶対日時。月次を固定30日として扱わない。OpenRouter のキー別枠は照会・表示しない。

枠はアカウント → 接続先 → 期間で一度だけ表示する。現在の接続先を先頭にし、ChatGPT・GitHub Copilot など残りを「ほかの接続先」に畳む。委譲ではモデルの接頭辞に合う枠だけを使う（Go の provider は `opencode-go`）。既定モデルも実際の接続先へ解決する。他の接続先の枠で代用しない。

認証なし・OAuth 期限切れは `opencode auth login` の手順、契約なしを示す 403 EntitlementError は Go へのリンクを表示する。一般の 401/403・通信失敗・不正応答は取得失敗として再試行できる。同じ認証・接続先で取得した前回値は取得時刻つきで残すが、認証変更後は引き継がない。リセット済みの値は更新まで「—」。追加のブラウザーログインは不要（[ADR 0245](adr/0245-opencode-go-usage.md)）。

Pleiad は OpenCode のサーバー（`opencode serve`）を、現在の CLI ログインでは 1 本共有する。登録したアカウントは認証・設定・データの置き場とサーバーを分ける。利用者の `opencode.json`（MCP・権限・指示）はそのまま効き、
Pleiad は自分のプラグインとツール（委譲・操作の一覧・コンピューターの操作・ブラウザー）だけを足す。会話は OpenCode の側に残るので、OpenCode の TUI からも見える。

承認モードは「都度確認」「編集は自動」「全部自動」「Bypass」「計画のみ」。「全部自動」は作業ディレクトリの外へのアクセスを断る。

Hooks を Pleiad がそろえる場所では、Claude Code の形の登録をそのまま OpenCode の会話にも渡せる（渡し先に OpenCode を選ぶ）。OpenCode 自身のプラグインは止めない。

Pleiad を更新しても、共有サーバーで走っている OpenCode のターンは止まらない（承認待ちのままでも、新しい版で同じ承認が出る）。初回の v1 対応版からの更新は、古いターンを終えてから切り替える。Pleiad がコンテキストを担当する専用サーバーのターンも、終了してから切り替える。

旧会話は元の DB を退避し、OpenCode の公式変換が終わった後に同じ会話 ID で再開する。変換で外部ファイルの添付などが欠けた会話は、欠落を通知して再開を止める。元の記録と退避した DB は残る。

外部 MCP は担当の 2 択ではなく名前ごとの一覧で決める（[ADR 0327](adr/0327-external-mcp-by-name-and-agent.md)）。OpenCode 自身の MCP は名前ごとに止められ、止める名前は定義を `enabled:false` で渡す。Claude は `deniedMcpServers`、Codex は `-c mcp_servers.<名前>.enabled=false` で止める。Devin は、利用者が Devin 自身の名前を止めたターンだけ設定の置き場の写し（本物へのリンク＋Pleiad が書く 1 ファイル）で起動して止める（[ADR 0336](adr/0336-grok-devin-native-mcp-off.md)）。DEVIN_CONFIG_HOME の写しの `mcp_config.json` の `disabled: true` で、ユーザーの設定の定義（Claude からの取り込みを含む）だけ止まる。作業場所の設定にもある名前は止まらない（場所ごとの設定の一覧で鍵 `reason: 'workspace'`）。シンボリックリンクを作れない PC では鍵（`reason: 'nolinks'`）。右パネルの「この会話では外す」だけでは Devin 自身の側を止めない。写しの中で Devin が置き換えたファイルは本物へ運ぶ。Grok・Antigravity は止める口が無い（能力の印 `nativeMcpOff`。Grok は写しで止めると認証情報の更新が本物に届かないので鍵のまま）。Grok は指示・Skills の担当にかかわらず、中継が必要なターンに `ply_context` を受け取る（#179）。

設定 › プラグインまたは会話の場所設定により、OpenCode の指示・Skills がエージェント既定の状態（ネイティブのみ・変更なし）から外れるターン（1 件以上の抑止、他エージェント由来の再配布、または `prefer` による別定義の適用）では、そのターンだけ専用の `opencode serve` を起動して `PLEIAD_OPENCODE_INSTRUCTION_OWNER` と `OPENCODE_CONFIG_CONTENT`（保持分の再配布や `'skill'` ツール抑止を含む）を渡し、OpenCode 自身のグローバル／プロジェクト側読込と切り離す（未変更のターンは従来の共有サーバー経路のまま）。外部 MCP は名前ごとの一覧（上の段落）で決まり、OpenCode 自身の MCP は止めた名前だけ外れる。
専用の `opencode serve` を使うターンでは起動の数秒が足され、作業場所の `.opencode` の中のエージェント・コマンド・プラグインは、その会話では読まれない。

システム管理者の設定に担当外のコンテキストがあり、隔離できない環境では開始時に理由を表示する。macOS の管理プロファイルがある場合も同様。Windows の専用サーバーは OpenCode のシステム設定用の置き場も隔離する。

v2.0.32 では、Bedrock の SigV4 で署名した圧縮要求に、Pleiad 担当として除外すべき古い指示が再び入る場合がある。この場合は送信を止めて理由を表示する。署名した本文を書き換えたり、担当外の指示を送信したりしない。新しい会話を始めるか、指示の担当を OpenCode に変えると再開できる。

互換の接続先（OpenRouter・LiteLLM・ローカルの Ollama など）は、Pleiad の互換の接続先（Claude Code・Codex だけ）ではなく OpenCode 自身のプロバイダーとしてつなぐ（`opencode auth login`、または v2 の `opencode.json` の `providers`）。つないだプロバイダーのモデルは、入力欄のモデルの一覧にそのまま出る。

## Devin CLI

ローカルの Devin CLI（`devin`）へ ACP で接続する。クラウドの Devin セッションを操作する接続ではない。
[公式のインストール手順](https://docs.devin.ai/cli)に従い、Pleiad が動く PC に CLI を入れる。

- Windows: 公式の x64 / ARM64 インストーラー、または PowerShell の `irm https://static.devin.ai/cli/setup.ps1 | iex`。
- macOS / Linux: `curl -fsSL https://cli.devin.ai/install.sh | bash`。macOS は Homebrew の `brew install --cask devin-cli` も使える。

Windows のインストール先 `%LOCALAPPDATA%\devin\cli\bin` と、macOS / Linux の `~/.local/bin`・Homebrew の置き場も探す。
別の場所の CLI は `AGENT_HOST_DEVIN_BIN` で指定できる。

ログインは同じ PC の端末で `devin auth login` を実行する（[公式コマンド一覧](https://docs.devin.ai/cli/reference/commands)）。
Pleiad の画面からのログイン、複数アカウントの切替は未対応。

Devin CLI のモデルは、ACP の会話が示す `model` の選択肢そのままを一覧に出す。Pleiad は名前を分解・読み替えしない。
思考の強さは、そのモデルの `thought_level` の選択肢（モデルで有無と段が変わる）を Pleiad の「強さ」として選ぶ。速度（`speed`）は選ばず、Devin CLI の既定のまま走る
（[モデルの公式説明](https://docs.devin.ai/cli/models)、[ACP 接続の公式説明](https://docs.devin.ai/cli/acp/zed)、[ADR 0356](adr/0356-devin-models-from-acp-options.md)）。
モデルを選ばなければ、Devin CLI がその会話で選んでいるモデル（既定）で走る。
選んだモデル・強さがその会話の選択肢に無い場合は、送らずに「使えないモデル」として止める（自動の振り分けは次の候補へ回す）。選んだモデル・強さを ACP が確認しない場合も開始しない。
料金の区分（無料・有料）は ACP の選択肢に無いので表示しない。利用上限や請求額を保証する表示ではなく、残り使用枠を取得できないときは「不明」とする。

Pleiad が読むネイティブ設定の一覧が不明なときは、指示量や MCP の一覧を推定しない。
これは Devin 自身がネイティブ設定を読まないという保証ではない。指示・Skills のセル単位設定（[ADR 0337](adr/0337-context-instructions-skills-by-name-and-agent.md)）では、Devin 自身の置き場（`%APPDATA%/devin/*`・`~/.devin/*`・`<ws>/.devin/*`・`DEVIN_CONFIG_HOME` の置き場と、`.agents/skills`・`~/.codeium`・`~/.copilot` の Skills）は `read_config_from` で止まることを確かめられないためオンのまま鍵（`own` / `workspace`）とし、`claude`・`agents_standard`（作業場所まとめ行含む）・`cursor`・`windsurf`・`copilot`・`opencode` 等の取り込み形式は `read_config_from[fmt] = false` で止めて、同じ形式で残す行を `ply_context` で再配布する。`read_config_from` は形式ごとに指示と Skills をまとめて止めるので、片方で止めた形式に巻き込まれる物は、もう片方の表から渡し直す。入れてある Devin（3000.11.92）は `codex`・`kiro` の取り込みを持たない（新しい版の文書にはあり、版を上げるときに確かめ直す）。`--config` 一時ファイルの寿命は devin.mjs（プロセスを閉じるときに消す）に従う。なお同一形式の `read_config_from[fmt] = false` はその形式のネイティブ MCP 取り込みも止めるため、アクティブな外部 MCP は Pleiad 側の中継で補う。
通常の会話では利用者のネイティブ設定とログインを保ち、会話データの置き場だけを Pleiad 専用に分ける。
Windows では CLI 本体が予期せず先に終了した場合、既存の `taskkill` による終了処理だけでは残った子プロセスをすべて回収できる保証はない。

## Grok Build

ローカルの Grok Build CLI に ACP で接続する。ログインは Pleiad が案内する `grok login` を端末で実行する。
会話のブラウザー、操作の一覧、秘密情報と変数、可視化の指示、Pleiad のシェルツール、委譲、Hooks を受け取る。
ブラウザーは Pleiad が割り当てた会話の Chrome を使い、別のプロファイルへ切り替えない。

実行中のモデル・承認モードの変更は、そのセッションへ設定要求を送る。モデルの応答が指定と一致しない場合や CLI が拒否した場合は、次のターンからの変更として扱う。再開時に保存済みのモデル・effortが今回の指定と異なれば、送信前に再適用し、応答が一致しなければ送信を止める。
Devin と Grok は、CLI が承認候補に `allow_always` を返したときだけ「常に許可」を選べる。

Grok のコンピューター操作の画像はファイル経由で渡す。CLI 1.0.62 では、MCPの画像と保存先を渡し、画像ファイルを開いて内容を読む経路を確認した。
Pleiad 管理のコンテキスト、複数アカウント、無停止更新、候補の生成などの残件は [対応状況の管理](https://github.com/OzEngineJP/pleiad/issues/108)で追跡する。
外部設定ファイル由来の指示・Skills（[ADR 0337](adr/0337-context-instructions-skills-by-name-and-agent.md)）および外部 MCP（[ADR 0336](adr/0336-grok-devin-native-mcp-off.md)）について、Grok は設定ディレクトリの写しを作らない方針のためセルを鍵のまま（Grok が自分で読むものはオン＋`own`/`workspace`、その他はオフ＋`relay`）とする。一方「Pleiad の指示」（`plyInstructions`）は発言前注入で毎ターン制御でき、Grok 列も項目ごとにオン／オフできる。

Devin でも Pleiad のシェルツールと入力欄の `!` が使える。両者ともネイティブシェルを無効化する機能とは別である。

## コンピューターの操作

デスクトップ版（Windows）では、各エージェントに Pleiad の MCP `ply_computer` を渡し、画面を撮ってマウスとキーボードでアプリを操作させられる（[`computer-use.md`](computer-use.md)）。エージェントごとの違い:

- Claude Code: 違いは無い。ツールごとの承認は出さず、アプリの承認だけを聞く。
- Codex: Pleiad から起動した会話では、Codex に同梱の computer use を切る（利用者の `~/.codex/config.toml` は書き換えない。Pleiad の外の Codex には影響しない）。
- Grok Build: 画像の保存先を受け取り、ファイルを開いて確認する。読み取り専用モードではブラウザー操作用の指示を配らない。
- Devin CLI: MCPの画像を直接渡す。ツール結果の撮影情報は会話の画像表示にも使う。
- OpenCode: Claude Code と同じくアプリの承認を聞く。画像は MCP の image のまま渡す（モデルが画像を読めるかは、選んだモデルによる）。
- Antigravity: 全部自動のときだけアプリの承認を聞かない（ほかのモードでは聞く。禁止のアプリはどのモードでも拒む）。画像はファイルを開いて見るので、1 回の撮影に 2 手かかる。別の会話が操作中のときは、3 分ごとに呼び直しながら待つ。

## 互換の接続先

Claude Code と Codex は、CLI のログイン・登録したアカウントのほかに互換の接続先（OpenRouter・LiteLLM・ローカルの Ollama など）を登録して、同じ「接続先」の一覧から会話ごとに選べる（[ADR 0359](adr/0359-connections-unify.md)）。詳しくは [`design.md`](design.md) の「互換の接続先」。

## 使うときの注意

相対パスで指示すると、モデルが絶対パスを推測して見当違いの場所に書くことがある（会話自体は指定した作業ディレクトリで動いていて、Glob など作業ディレクトリ起点のツールは正しく効く）。確実にしたいときは絶対パスで指示する。
