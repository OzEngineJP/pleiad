// エージェントごとの能力の印と性質（データだけ）。SDK にもネットワークにも依存しない。
//
// バックエンド（core/backends/<id>.mjs）は、ここから自分の分を読む（写しを持たない）。
// 公開文書（site/docs/scripts/generate.mjs）は、このファイル・capability-marks.mjs・agents.mjs を
// リリースのタグから取って、エージェントごとのページを作る（site/tools/build-site.mjs の DOCS_SOURCE_FILES）。
//
// 試験用の fake は、環境変数で印を切り替える（台本のため）ので、ここには置かず core/backends/fake.mjs が持つ。
// 性質だけは AGENT_TRAITS.fake に置く（値は環境で変わらない）。
import { CAPABILITY_KEYS, covered, impossible, todo } from './capability-marks.mjs';
import { AGY_WAIT_SLICE_MS } from './computer-timing.mjs';
import { definePerAgentMap } from './agents.mjs';

/**
 * 各エージェントの能力の印（CAPABILITY_KEYS の全部。値の意味は capability-marks.mjs）。
 * impossible の第 2 引数は原因（upstream: エージェント側に口が無い / design: Pleiad が意図して持たない）。
 * 手段があるのに確かめていない・未実装のものは todo('#Issue')（#108: 走っているターンへの切り替え・シェルを切る口の調査）。
 */
export const CAPABILITY_STATES = definePerAgentMap('CAPABILITY_STATES', {
  'pleiad-agent': {
    ...Object.fromEntries(CAPABILITY_KEYS.map(key => [key, impossible('Outside the current Pleiad Agent integration', 'design')])),
    title: covered,
    internalCall: 'ephemeral',
    promptSuggestions: covered,
    tag: covered,
    fork: true,
    forkMessage: true,
    rewind: 'thread',
    compact: true,
    hooks: true,
    visualize: true,
    approvals: 'interactive',
    mcpApproval: 'agent',
    steer: true,
    liveMode: true,
    alwaysAllow: true,
    hostTools: covered,
    plyAgents: true,
    plyInstructions: true,
    plyControl: true,
    plyShell: true,
    secrets: true,           // 値は pleiad_shell の環境変数にだけ入る（自前のシェルは持たない）。CLI には名前の一覧の文だけを渡す
    nativeShellOff: impossible('The stdio integration uses the Pleiad shell and does not expose the native shell', 'design'),
    nativeMcpOff: impossible('The stdio integration only loads MCP servers provided by Pleiad', 'design'),
    compatEndpoints: true,
    plyContext: 'turn',
    browser: true,
    computerUse: { images: 'inline', waitSliceMs: null },
    handover: true,          // CLI を保持役に載せ、新しいサーバーが付け直す（pleiad-agent-held.mjs。接続先の turn は載せない）
  },
  claude: {
    usage: true,   // 使用枠: claude-usage.mjs（アカウントごと）
    // server の compactConversation が /compact を発言として送る（compact() は持たない）
    compact: 'prompt',
    // 委譲の子だけ自動圧縮の閾値を下げる窓（runArgs.autoCompactWindow → CLAUDE_CODE_AUTO_COMPACT_WINDOW）を受ける
    autoCompactWindow: true,
    // 次の発言の候補はターンの中で届く（runArgs.promptSuggestions。ターンの後に作らない。core/prompt-suggestions.mjs）
    promptSuggestions: 'native',
    // 内部呼出し（Issue #180。core/internal-call.mjs）: persistSession:false・allowedTools:[]・settingSources:[] の 1 回きりの問い合わせ
    internalCall: 'ephemeral',
    title: true,       // renameSession / customTitle。公式 CLI・VS Code と共有される
    tag: true,         // tagSession / tag。同上
    fork: true,
    forkMessage: true,
    // 同じ会話で巻き戻せる（resume + resumeSessionAt + resumeDropsTurn。conversations.mjs の rewind）
    rewind: 'resumeAt',
    subagents: true,
    liveModel: true,
    liveMode: true,
    // 走っているターンのエフォートを Query.applyFlagSettings({ effortLevel }) で変える（SDK の streaming 入力のときだけ）
    liveEffort: true,
    hostTools: true,
    plyAgents: true,   // pleiad_agents を mcpServers に、その instructions を append に渡す
    plyInstructions: true, // Pleiad の指示は pleiad_agents の instructions の後ろに足されて同じ欄に届く
    // pleiad_computer（runArgs.computerRuntime）を mcpServers に、指示を append に渡す。MCP の image はそのままモデルに見える（docs/specs/desktop.md）
    computerUse: { images: 'inline', waitSliceMs: null },
    alwaysAllow: true,
    login: true,
    logout: true,
    // 会話ごとのアカウント（Pleiad の台帳。アカウントごとの専用フォルダのログイン）を選べる。server は account を渡す（core/claude-accounts.mjs）
    accounts: 'token',
    // 互換の接続先（Anthropic 互換）を会話ごとに選べる。server は endpoint を渡す（core/compat-endpoints.mjs）
    compatEndpoints: true,
    // 入力欄の `!`: Pleiad がホストで走らせ、結果を次のターンの始めに shouldQuery: false の行で渡す（runTurn の shellAppends）
    shell: 'host',
    // pleiad_shell を受け取り、Bash・PowerShell を disallowedTools で切れる
    plyShell: true,
    nativeShellOff: true,
    nativeMcpOff: true,
    approvals: 'interactive',   // canUseTool
    mcpApproval: 'agent',       // MCP のツールも canUseTool を通る
    plyContext: 'turn',         // pleiad_context はターンごとのトークンで mcpServers に渡す
    steer: true,   // 入力の流れ（streamInput）へ発言を足す
    handover: true,          // CLI を保持役に載せ、新しいサーバーが付け直す（claude-held.mjs）
    // runArgs の配達物: ブラウザーは会話の env と mcpServers に、pleiad_control は mcpServers と env・指示に、
    // 秘密情報は envFile と指示に、可視化の指示は append に、Pleiad の Hooks は hooksRuntime に渡す
    browser: true, plyControl: true, secrets: true, visualize: true, hooks: true,
  },
  codex: {
    usage: true,   // 使用枠: app-server の account/rateLimits/read
    compact: true,
    title: true,        // thread/name/set。公式クライアントとタイトルを共有できる
    tag: covered,       // 状態タグは持てない -> sidecar が正本
    fork: true,
    // 同じ会話で巻き戻せる（thread/revert。legacy は thread/fork { beforeTurnId }。下の rewind）
    rewind: 'thread',
    subagents: true,    // 子スレッド。thread/list { parentThreadId } と thread/read で読む
    liveModel: impossible('app-server に走っているターンの切り替えの口が無い', 'upstream'), // i18n-ignore: 能力の印の理由（開発者向け。利用者向けの文は #149）
    liveMode: impossible('app-server に走っているターンの切り替えの口が無い', 'upstream'), // i18n-ignore: 能力の印の理由（開発者向け。利用者向けの文は #149）
    liveEffort: impossible('app-server に走っているターンのエフォートを変える口が無い（止めて次のターンで効かせる）', 'upstream'), // i18n-ignore: 能力の印の理由（開発者向け。利用者向けの文は #149）
    hostTools: covered,   // pleiad_control の sessions.setTitle / setStatus / fork で同じことができる
    plyAgents: true,    // pleiad_agents を mcp_servers に、その instructions を developerInstructions に渡す
    plyInstructions: true, // Pleiad の指示は pleiad_agents の instructions の後ろに足されて同じ欄に届く
    // pleiad_computer（runArgs.computerRuntime）を mcp_servers に、指示を developerInstructions に渡す。同梱の computer use は切る。
    // MCP の image は gpt-5.x では自動で、gpt-6 系のコードモードでは image() で渡したときモデルに見える（指示文で頼む）
    computerUse: { images: 'inline', waitSliceMs: null },
    alwaysAllow: true,  // acceptForSession
    login: true,
    logout: true,
    // 互換の接続先（OpenAI Responses 互換）を会話ごとに選べる（core/compat-endpoints.mjs）
    compatEndpoints: true,
    // 入力欄の `!`: app-server の thread/shellCommand で走らせる（下の shell）
    shell: 'native',
    // pleiad_shell を受け取る。Codex のシェルはまだ切らない。口はある（thread/start の config の features.shell_tool: false を、
    // 内部呼出しが既に会話ごとに使っている。codex 0.169.0 の features list で stable）。通常の会話で切ると、サンドボックスと安全判定も外れるので、
    // 切ってよいか・切った後の代わりの判定を確かめてから対応にする
    plyShell: true,
    nativeShellOff: todo('#108'),
    nativeMcpOff: true,
    forkMessage: covered,       // thread/fork は発言の途中では切れない（Pleiad が写す）
    approvals: 'interactive',
    // MCP のツールの呼び出しは Codex が承認を聞かない。確認なしの承認モードのほかは Pleiad が聞く（server.mjs の mcpApprovalByHost）
    mcpApproval: 'host',
    accounts: 'agent',
    autoCompactWindow: 'token',        // thread/start・thread/resume の model_auto_compact_token_limit（トークン数）
    promptSuggestions: covered,   // ターンの後に suggestNext で作る
    // 内部呼出し（Issue #180）: ephemeral の使い捨てスレッドの 1 ターン（suggestNext・suggestTitle と同じ経路）
    internalCall: 'ephemeral',
    plyContext: 'turn',
    steer: true,   // turn/steer で走っているターンへ足す
    handover: true,          // 共有の app-server を保持役に載せ、新しいサーバーが付け直す（codex-held.mjs）
    // runArgs の配達物: ブラウザーは shell_environment_policy と mcp_servers・指示に、pleiad_control も mcp_servers と env・指示に、
    // 秘密情報は shell_environment_policy と指示に、可視化・Pleiad の Hooks の指示は developerInstructions に渡す
    browser: true, plyControl: true, secrets: true, visualize: true, hooks: true,
  },
  antigravity: {
    usage: true,   // 使用枠: antigravity.mjs の usage（agy のクォータ）
    title: covered,       // タイトルの口が無い -> sidecar が正本
    tag: covered,         // 状態タグも無い -> sidecar が正本
    fork: covered,        // 分岐の口が無い -> Pleiad の写しで分ける
    subagents: impossible('1.4.7 は子の conversation_id / log_uri だけを通知し、子の会話本文を取得する口が無い', 'upstream'), // i18n-ignore: 能力の印の理由（開発者向け。利用者向けの文は #151）
    liveModel: true,        // session/set_config_option（model）で走らせたまま替える
    liveMode: true,         // session/set_config_option（mode）で替える（yolo は起動の引数なので、yolo との行き来だけは起こし直し）
    liveEffort: true,       // session/set_config_option（thought_level）で替える
    hostTools: covered,   // pleiad_control の sessions.setTitle / setStatus / fork で同じことができる
    // Pleiad 担当のコンテキスト（pleiad_context）は、session/new の mcpServers に束ねた中継で渡す（制限した会話だけ、さらに Pleiad の置き場に作ったカスタムエージェントで指示を渡す。antigravity-context.mjs）。
    // agy は会話のあいだ 1 本のプロセスを生かすので、pleiad_context のトークンもターンごとではなく会話ごと（'conversation'）
    plyContext: "conversation",
    alwaysAllow: true,      // session/request_permission の allow_always を使う
    login: true,
    // ACP の logout（initialize の agentCapabilities.auth.logout を返す版だけ。返さない版は auth.status が logout: false を返し、画面は［ログアウト］を出さない）。
    // 1 つ目のログインはこの PC の Antigravity のアプリ・端末の agy と共用なので、画面は確かめてから外す（agents.mjs の logoutConfirm）
    logout: true,
    // pleiad_computer は束ねた 1 本の中継に載せて渡す。MCP の画像は agy がファイルに退避し、モデルは view_file で読む
    // ので、保存先のパスも書く（images: 'path'）。1 回の呼び出しは 3 分で切れ、設定では伸びなかった（stream-json で 1.2.14 の実測。ACP でも同じとみなして据え置く）ので、ロックの待ちは 150 秒ごとに分けて返す
    computerUse: { images: 'path', waitSliceMs: AGY_WAIT_SLICE_MS },
    forkMessage: covered,
    rewind: covered,              // 巻き戻しの口も無い -> Pleiad の写しで戻す
    approvals: 'interactive', // session/request_permission を Pleiad の承認カードへ繋ぐ
    mcpApproval: 'agent',
    // 2 つ目以降のアカウントは、トークンをファイルに保存させて別の置き場に分ける（AGY_CLI_FORCE_FILE_TOKEN_STORAGE と --app-data-dir。1 つ目は OS の鍵束のまま）
    accounts: 'agent',
    compatEndpoints: impossible('agy 1.4.7 の customModelsConfig は Gemini API key 専用で、Google アカウントでは無視される', 'upstream'), // i18n-ignore: 能力の印の理由（開発者向け。利用者向けの文は #149）
    compact: true,          // /compact を session/prompt で送る
    autoCompactWindow: impossible('agy 1.4.7 は自動圧縮の閾値を設定する CLI 引数・設定を公開しない', 'upstream'), // i18n-ignore: 能力の印の理由（開発者向け。利用者向けの文は #149）
    promptSuggestions: covered, // ターンの後に suggestNext（内部呼出しと同じ使い捨てホームの 1 回）で作る
    // 内部呼出し（Issue #180。core/backends/antigravity-internal.mjs）: 呼出しごとの使い捨てホーム（USERPROFILE・HOME）と
    // 道具の無い主エージェント（ply-internal）で `agy acp` を 1 回だけ回す（利用者の ~/.gemini には残らない）
    internalCall: 'isolated',
    // 委譲の橋（pleiad_agents）は、Pleiad のコンテキストと同じく session/new の mcpServers に束ねた中継で渡す。
    // 説明（instructions）と Pleiad の指示は発言の本文の前に足す（継続した会話でもそのターンの設定が届き、記録と実際が一致する）。
    // 同じ内容を毎ターンは足さず、この agy でまだ送っていない・内容が変わった・圧縮の後・送ってから 10 ターン目にだけ送る（antigravity-context.mjs の instructionsDue）。
    // 制限した会話（Pleiad が Skills・MCP の担当）はカスタムエージェントで走るので、それが読まない作業場所の
    // 指示ファイル（AGENTS.md・GEMINI.md）は Pleiad が読んで agent.md の本文へ足す
    // （antigravity-context.mjs の prepareAgent。足さないとカスタムエージェント化で指示が抜け落ちる）
    plyAgents: true,
    plyInstructions: true,
    shell: 'host',          // Pleiad が実行し、その結果を次のターンの発言に含める
    // pleiad_shell はまだ渡さない。制約は stream-json の接続方式にあり、ACP の mcpServers で渡せるかを再確認するまでは対応状況を据え置く。
    plyShell: impossible('Pleiad の MCP はカスタムエージェント経由でしか渡せず、必ずカスタムエージェントにすると作業場所の AGENTS.md を読まなくなる', 'design'), // i18n-ignore: 能力の印の理由（開発者向け。利用者向けの文は #149）
    nativeShellOff: impossible('run_command を外すと作業場所の AGENTS.md を読まなくなる', 'design'), // i18n-ignore: 能力の印の理由（開発者向け。利用者向けの文は #149）
    nativeMcpOff: impossible('会話ごとに 1 つずつ MCP を止める設定が無い（inheritMcp で全止めのみ）', 'upstream'), // i18n-ignore: 能力の印の理由（開発者向け。利用者向けの文は #149）
    steer: true,            // 走っているターンへ追加の入力を足す（acp-steer.mjs）
    handover: true,          // agy の子を保持役に載せ、新しいサーバーが付け直す（acp-held.mjs の lifetime: 'conversation'）
    // runArgs の配達物: ブラウザーは会話の env と 1 本の中継（--browser）に、pleiad_control は中継と env・指示に、
    // 秘密情報は env と指示に、Pleiad の Hooks はカスタムエージェントに、可視化は起動時のシステムプロンプト（制限した会話は agent.md）に渡す。
    // 起動時にしか反映されないため、visualizeInstructions が変われば（会話の言語の切り替え）keys の違いで agy を起こし直す。
    browser: true, plyControl: true, secrets: true, visualize: true, hooks: true,
  },
  opencode: {
    usage: true,   // 使用枠: opencode-usage.mjs（Go・ChatGPT・GitHub Copilot の各接続）
    title: true,            // PATCH /session/{id} { title }。OpenCode の TUI と共有する
    tag: covered,           // 状態タグは無い -> Pleiad の控えが正本
    fork: true,             // POST /session/{id}/fork { messageID }（その発言の手前まで写す。発言の id は振り直される）
    forkMessage: true,      // 発言の次の id を渡せば、その発言までを含めて写せる
    rewind: covered,        // revert はファイルの変更まで戻すので使わない -> Pleiad の写しで戻す
    subagents: true,        // task のツールが作る子の会話（/session/{id}/children）
    liveModel: true,            // POST /session/{id}/model は走っているターンにも反映
    liveMode: true,             // PATCH /session/{id} の permission 更新は走っているターンにも反映
    liveEffort: impossible('走っているターンへエフォートだけを送る口が無い（止めて次のターンで効かせる）', 'upstream'), // i18n-ignore: 能力の印の理由（開発者向け。利用者向けの文は #149）
    hostTools: covered,        // pleiad_control の sessions.setTitle / setStatus / fork で同じことができる
    approvals: 'interactive',
    alwaysAllow: true,      // reply: always（OpenCode が出す always のパターンで、この会話の間）
    mcpApproval: 'agent',   // MCP のツールも権限の規則（*）を通り、OpenCode が聞く
    login: true,            // 端末で opencode auth login を案内して待つ
    logout: impossible('OpenCode CLI の接続先は端末の opencode auth logout で外す。Pleiad から起こす口が無い', 'upstream'), // i18n-ignore: 能力の印の理由（開発者向け。利用者向けの文は #149）
    accounts: 'agent',
    compatEndpoints: impossible('OpenCode 自身の接続先としてつなぐので、Pleiad の互換の接続先は使わない', 'design'), // i18n-ignore: 能力の印の理由（開発者向け。利用者向けの文は #149）
    compact: true,          // POST /session/{id}/summarize
    autoCompactWindow: impossible('OpenCode 2.0.32 は compaction.buffer を全体設定でしか受けず、セッション別の自動圧縮閾値を設定する API が無い', 'upstream'), // i18n-ignore: 能力の印の理由（開発者向け。利用者向けの文は #149）
    promptSuggestions: covered, // ターンの後に suggestNext（内部呼出しと同じ使い捨て DB の 1 回）で作る
    // 内部呼出し（Issue #180。core/backends/opencode-internal.mjs）: 呼出しごとの使い捨て OPENCODE_DB・ホーム・空の作業場所と
    // 全拒否権限（* -> deny）・plugins:[] で 1 回きりの `opencode serve --stdio` を回す（本物の opencode.db には残らない）
    internalCall: 'isolated',
    plyAgents: true,        // pleiad_agents を中継の口で渡し、指示を system に入れる
    plyInstructions: true,  // Pleiad の指示は pleiad_agents の instructions の後ろに足されて同じ欄に届く
    plyContext: 'turn',     // そのターンだけ専用のサーバーを起こし、pleiad_context はターンごとの口を中継で渡す（opencode-context.mjs）
    computerUse: { images: 'inline', waitSliceMs: null },
    shell: 'host',          // 入力欄の `!` は Pleiad が走らせ、次のターンの始めに返答を起こさない行（noReply）で渡す
    // pleiad_shell を受け取り、会話の権限で bash を拒否して切れる（既定は切る: エージェントの記述の shellDefault）
    plyShell: true,
    nativeShellOff: true,
    nativeMcpOff: true,
    steer: true,   // inbox へ足す
    handover: true,         // 共有のサーバーを保持役に載せ、新しいサーバーがつなぎ直して付け直す（opencode-held.mjs）
    // runArgs の配達物: ブラウザーは shell.env の env と中継の pleiad_browser に、pleiad_control は中継と env・指示に、
    // 秘密情報は env と指示に、可視化・Pleiad の Hooks の指示は system と hooksRuntime に渡す
    browser: true, plyControl: true, secrets: true, visualize: true, hooks: true,
  },
  devin: {
    usage: true,   // 使用枠: GetUserStatus（devin-usage.mjs）
    // ACP の標準にはタイトル・状態タグ・分岐・巻き戻し・子の一覧の口が無い。Pleiad の控えと写しで補う
    title: covered,
    tag: covered,
    fork: covered,
    forkMessage: covered,
    rewind: covered,
    subagents: true,                  // sessions.db の subagent_heads / message_nodes から一覧・履歴・発生元ツールを引く
    liveModel: true,                  // 実行中のターンへ session/set_config_option でモデルを送る
    liveMode: true,                   // 実行中のターンへ session/set_config_option で承認モードを送る
    // 口はある（session/set_config_option。モデル・承認モードと同じ経路の applyDevinSelection）。エフォートを走っているターンへ送る配線はまだ（Issue #108）
    liveEffort: todo('#108'),
    hostTools: covered,               // pleiad_control の sessions.setTitle / setStatus / fork で同じことができる
    approvals: 'interactive',
    alwaysAllow: true,
    mcpApproval: 'agent',
    login: true,
    logout: true,
    accounts: impossible('Devin CLI 3000.11.92 は APPDATA を会話別に変えても既存ログインで応答し、資格情報が共有される。CLI がアカウント別の認証プロファイルを提供するまで分離できない', 'upstream'), // i18n-ignore: 実物の認証分離を確認した開発者向け理由
    compatEndpoints: impossible('通常版の CLI は Devin の接続先（windsurf）固定で、ACP_BACKEND=openai などの互換接続先は Unknown backend type で拒否される（エアギャップ専用ビルドのみ。CLI 3000.11.92 で確認）', 'upstream'), // i18n-ignore: CLI の機能確認に基づく開発者向けの理由
    compact: true,                    // /compact を prompt として送る（下の compact）
    autoCompactWindow: impossible('Devin CLI 3000.11.92 の公式設定項目・ACP configOptions に自動圧縮閾値が無い', 'upstream'), // i18n-ignore: CLI と公式資料の確認に基づく開発者向け理由
    promptSuggestions: covered, // ターンの後に suggestNext（内部呼出しと同じ使い捨て置き場の 1 回）で作る
    // 内部呼出し（Issue #180。core/backends/devin-internal.mjs）: 呼出しごとの使い捨て DEVIN_SESSIONS_DIR・DEVIN_CONFIG_HOME・
    // XDG_DATA_HOME と `--config`（全取り込み停止・内蔵ツール無効化・PreToolUse 拒否フック）で `--process-model in-process` を回す
    internalCall: 'isolated',
    plyInstructions: true,
    plyAgents: true,
    // ACP には指示の欄が無い。Pleiad 担当の指示・Skills の一覧は発言の前に注入文として足し、本文の読み出し
    // （load_skill・instructions_for_path）と外部 MCP は pleiad_context の MCP（type: 'http'）越しに渡す。口はターンごと
    plyContext: 'turn',
    computerUse: { images: 'inline', waitSliceMs: null },
    shell: 'host',
    plyShell: true,
    nativeShellOff: true,              // 会話限定 disabled_tools で native shell tools を外す
    // 止める名前があるターンだけ、設定の置き場（DEVIN_CONFIG_HOME）を写しに替え、写しの mcp_config.json で disabled にする。
    // 作業場所の .devin/mcp_config.json・.mcp.json の定義は写しの外で、同じ名前なら作業場所が勝つので止められない（'user'）。
    // 写しはリンクでつなぐので、シンボリックリンクを作れない PC では止める手が無いものとして読む（mcp-off-home.mjs の nativeMcpOffMode）
    nativeMcpOff: 'user',
    steer: true,
    handover: true,      // ACP の CLI を保持役に載せ、新しいサーバーが付け直す（acp-held.mjs）
    // ACP の session/new の mcpServers（type: 'http'）にブラウザー・操作一覧・コンピューター・コンテキスト・シェル・委譲を、
    // CLI の env と指示にブラウザー・秘密情報・可視化を渡す。Pleiad の指示は発言の前に足す（ACP に指示の欄が無い）
    browser: true, plyControl: true, secrets: true, visualize: true,
    hooks: true,                      // 会話限定 --config の hooks。read_config_from で他形式の Hooks を読まない
  },
  copilot: {
    usage: true,   // 使用枠: GitHub の copilot_internal/user を CLI と同じトークンで読む（copilot-usage.mjs）
    // ACP の標準にはタイトル・状態タグ・分岐・巻き戻し・子の一覧の口が無い。Pleiad の控えと写しで補う
    title: covered,
    tag: covered,
    fork: covered,
    forkMessage: covered,
    rewind: covered,
    subagents: true,        // ACP は公開しないが、CLI が書く session-state/<id>/events.jsonl の subagent.* から読む（copilot-subagents.mjs）
    liveModel: true,        // session/set_config_option（model）
    liveMode: true,         // session/set_config_option（mode と allow_all）
    liveEffort: true,       // session/set_config_option（reasoning_effort。そのモデルが段を持つとき）
    hostTools: covered,     // pleiad_control の sessions.setTitle / setStatus / fork で同じことができる
    approvals: 'interactive',
    alwaysAllow: true,      // session/request_permission の allow_always を出す問いで使う
    mcpApproval: 'agent',
    login: true,            // 端末で copilot login を案内して待つ
    logout: true,           // ACP の logout（Copilot が管理するログインだけ。gh CLI などのログインは外せないと断られる）
    accounts: 'agent',      // アカウントごとの COPILOT_HOME（storeTokenPlaintext で config.json にトークンを置く）と copilot login --device-code（copilot-accounts.mjs）
    compatEndpoints: true,  // BYOK の環境変数 COPILOT_PROVIDER_*・COPILOT_MODEL で OpenAI Chat Completions 互換へ接続（endpointEnv）
    compact: true,          // compact() から /compact を送る
    autoCompactWindow: 'percent', // COPILOT_BACKGROUND_COMPACTION_THRESHOLD（窓に対する割合）に換算（compactEnv）
    promptSuggestions: covered, // ターンの後に suggestNext（内部呼出しと同じ使い捨てホームの 1 回）で作る
    // 内部呼出し（Issue #180。core/backends/copilot-internal.mjs）: 呼出しごとの使い捨て COPILOT_HOME と空の作業場所、
    // 全内蔵ツール除外（--excluded-tools）・内蔵 MCP 停止・指示なしで 1 回だけ回す
    internalCall: 'isolated',
    plyInstructions: true,
    plyAgents: true,
    plyContext: 'turn',     // pleiad_context の HTTP MCP をターンごとに渡す
    computerUse: { images: 'inline', waitSliceMs: null },
    shell: 'host',
    plyShell: true,
    nativeShellOff: true,   // --excluded-tools で bash・powershell などのシェルの道具を外す
    nativeMcpOff: true,     // --disable-mcp-server で名前ごとに止める
    steer: true,            // _session/steering で走っているターンへ足す
    handover: true,         // ACP の CLI を保持役に載せ、新しいサーバーが付け直す（acp-held.mjs）
    // ACP の session/new・session/load の mcpServers（type: 'http'）にブラウザー・操作一覧・コンピューター・コンテキスト・シェル・委譲を、
    // CLI の env と指示にブラウザー・秘密情報・可視化を渡す。Pleiad の指示は発言の前に足す（ACP に指示の欄が無い）
    browser: true, plyControl: true, secrets: true, visualize: true,
    hooks: todo('#1547'),   // --plugin-dir の hooks/hooks.json が ACP の会話で動くことは実機で確認済み（1.0.129）。変換と二重実行の扱いが大きいので別 Issue
  },
  grok: {
    usage: true,   // 使用枠: ACP 拡張の _x.ai/billing
    // Grok の ACP 拡張でネイティブ題名と全履歴の分岐を使う。状態タグ・巻き戻しは Pleiad の控えで補う
    title: true,
    tag: covered,
    fork: true,
    forkMessage: covered,
    rewind: covered,
    subagents: true,       // _x.ai/session_notification の subagent_spawned / finished を会話単位で控え、session/load で子の記録を読む
    liveModel: true,     // session/set_config_option
    liveMode: true,      // session/set_mode
    // 口はある（ACP の reasoning_effort の設定項目を session/set_config_option で送る）。走っているターンへ送る配線はまだ（Issue #108）
    liveEffort: todo('#108'),
    hostTools: covered,  // pleiad_control の sessions.setTitle / setStatus / fork で同じことができる
    approvals: 'interactive',
    alwaysAllow: true,
    mcpApproval: 'agent',
    login: true,
    logout: true,
    accounts: 'agent',
    compatEndpoints: true, // 会話専用の GROK_HOME/config.toml と XAI_API_KEY で OpenAI Chat Completions 互換へ接続
    compact: true,                    // compact() から /compact を送り、自動圧縮通知を履歴イベントへ写す
    autoCompactWindow: 'percent',     // GROK_CONFIG.session.auto_compact_threshold_percent に換算
    promptSuggestions: covered, // ターンの後に suggestNext（内部呼出しと同じ使い捨てホームの 1 回）で作る
    // 内部呼出し（Issue #180。core/backends/grok-internal.mjs）: 呼出しごとの使い捨て GROK_HOME・ホームと
    // 全内蔵ツール除外の agent-profile・全停止 config.toml・refresh_token 抜き auth.json で 1 回だけ回す
    internalCall: 'isolated',
    plyInstructions: true,
    plyAgents: true,
    plyContext: 'turn',         // pleiad_context の HTTP MCP をターンごとに渡す
    computerUse: { images: 'path', waitSliceMs: null },
    shell: 'host',
    plyShell: true,
    nativeShellOff: true,       // agent-profile の disallowedTools で bash を外す（grok-hooks.mjs）
    // disabled_mcp_servers は効くが、GROK_HOME を写しに替えると Grok の auth.json の更新（一時ファイルからの rename）が本物に届かず、
    // ログインが切れうる。写しのコードは入れていない。外す前に確かめることは 「Grok の鍵を外す前に確かめること」
    nativeMcpOff: impossible('会話ごとにネイティブ設定の MCP を止める手段が無い', 'upstream'), // i18n-ignore: 能力の印の理由（開発者向け。利用者向けの文は #149）
    steer: true,
    handover: true,      // ACP の CLI を保持役に載せ、新しいサーバーが付け直す（acp-held.mjs）
    // ブラウザー・操作一覧・コンピューター・シェル・委譲を HTTP MCP で、接続情報と秘密の変数を起動環境で渡す。
    // Pleiad がそろえる Hooks は hooksRuntime（セッション限定のプラグイン。_meta.pluginDirs で渡す）を受け取る
    browser: true, plyControl: true, secrets: true, visualize: true,
    hooks: true,
  },
});

/**
 * 各エージェントの性質（TRAIT_KEYS の全部。true / false だけ）。
 * 能力ではないので、false は「未対応」ではなく、そのエージェントの特徴（そろえる対象ではない）。
 */
export const AGENT_TRAITS = definePerAgentMap('AGENT_TRAITS', {
  // 秘密情報は CLAUDE_ENV_FILE（値ファイルを読むスクリプト）で Bash のシェルにだけ届く。PowerShell ツールには渡らない
  // 人格は最初のターンの system prompt に記録されて使い回される（snapshot）ので、直した人格は次のターンの末尾の知らせで渡す
  claude: { effortInModelId: false, instructionsAtStart: true, failureDiagnostics: false, promptDelivery: true, liveSecrets: true, secretsViaEnvFile: true, compatToolsByHost: false },
  codex: { effortInModelId: false, instructionsAtStart: false, failureDiagnostics: false, promptDelivery: true, liveSecrets: false, secretsViaEnvFile: false, compatToolsByHost: true },
  // 強さはモデル名に入り、人格は会話の始めに固定され、失敗の理由は Pleiad が控えに残す。渡ったかは session/prompt を書く前後で区別できる
  antigravity: { effortInModelId: true, instructionsAtStart: true, failureDiagnostics: true, promptDelivery: true, liveSecrets: false, secretsViaEnvFile: false, compatToolsByHost: false },
  opencode: { effortInModelId: false, instructionsAtStart: false, failureDiagnostics: false, promptDelivery: true, liveSecrets: true, secretsViaEnvFile: false, compatToolsByHost: false },
  devin: { effortInModelId: false, instructionsAtStart: false, failureDiagnostics: true, promptDelivery: true, liveSecrets: false, secretsViaEnvFile: false, compatToolsByHost: false },
  copilot: { effortInModelId: false, instructionsAtStart: false, failureDiagnostics: true, promptDelivery: true, liveSecrets: false, secretsViaEnvFile: false, compatToolsByHost: false },
  grok: { effortInModelId: false, instructionsAtStart: false, failureDiagnostics: true, promptDelivery: true, liveSecrets: false, secretsViaEnvFile: false, compatToolsByHost: false },
  'pleiad-agent': { effortInModelId: false, instructionsAtStart: false, failureDiagnostics: false, promptDelivery: true, liveSecrets: false, secretsViaEnvFile: false, compatToolsByHost: false },
  fake: { effortInModelId: false, instructionsAtStart: false, failureDiagnostics: false, promptDelivery: true, liveSecrets: true, secretsViaEnvFile: false, compatToolsByHost: false },
}, { extra: ['fake'] });
