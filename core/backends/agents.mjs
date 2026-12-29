// エージェントごとの記述（データだけ）。SDK にもネットワークにも依存せず、バックエンドを読み込まずに引ける。
//
// エージェントの一覧・CLI の探し方・画面のロゴ・短い名前・圧縮の既定など、core と画面のあちこちが id ごとに持っていた表は、
// ここから作る（docs/specs/host.md）。エージェントを足すときは、ここに 1 つ足し、
// core/backends/<id>.mjs を書く。記述のキー（DESCRIPTOR_KEYS）は全部書く（使わないものは null）。tests/unit/backend-contract.mjs が落とす。
import path from 'node:path';

/**
 * module      core/backends/ からの場所（core/backends/index.mjs が動的 import する）
 * bundledPackage  Pleiad が同梱して使う npm パッケージ名。監査でこの版を読む。同梱しない場合は null
 * shortLabel  入力欄のエージェントの区切りの短い名前（製品名なので訳さない）。null なら正式名（backend.label）
 * brand       ロゴ（web/brand/ のファイル）。mark: true は SVG の #mark を currentColor で描く（色は web/style.css の .row-be-<id>。
 *             画面は文書内の <symbol> として読み込む。web/brand-marks.mjs）、false は画像のまま。null はロゴなし（◇）
 * cli         実行ファイル。exe は既定の名前、binEnv は差し替えの環境変数、pickNewest は PATH の先頭ではなく見つかった中で一番新しい安定版を選ぶ印（Claude・Codex。core/cli-installation.mjs）、prefKey は選んだ実行ファイルのパスを保存する prefs のキー（設定の名前。pickNewest のエージェントが持つ）、npmPackage は npm の包み（.cmd を node で起こす形に解く）、
 *             installCommand は公式が 1 行で案内している入れ方（確かめたものだけ。画面の行に「コピー」付きで出す。無ければ null か書かない）。
 *             文字列か、サーバーの OS（process.platform）を受けて文字列か null を返す関数（OS ごとに公式のコマンドが違うため。null は「コマンドを出さない」）、
 *             installUrl は「インストール」の案内、searchDirs は PATH のほかに見る置き場（起動済みの Pleiad が PATH の変更を拾えないため）。
 *             自動で見つけた候補は `--version` で確かめ、本体が無いことを告げるものは選ばない（core/cli-installation.mjs）。
 *             candidateDirs は PATH のほかに候補として探す置き場（{ source, dir } の一覧）、excludeCandidate は候補から外すパスの判定、
 *             fallback は読める候補が無いときの候補の並べ方（'find-executable' は findExecutable と同じ順、'first-candidate' は記述の候補を先）。
 *             update は Pleiad からの更新の仕方（設定の版の行の［更新］。core/cli-update.mjs）。args は今使っている実行ファイルに付ける引数、
 *             dropEnv は更新の子に渡さない環境変数の名前の頭（エージェントの会話の中から起こされた Pleiad に残る印。設定の置き場や
 *             入れる場所を決めるものは、外すと別の場所を更新するので渡す）、manual は Pleiad から更新できない入れ方なら
 *             { command }（人が打つ公式のコマンド。確かめていなければ null）を、更新できるなら null を返す関数。書かなければ［更新］を出さない。
 *             null は CLI を使わない（fake）
 * idleCompaction  会話を離れた後の自動の圧縮の既定 { enabled, delayMinutes }。null は Pleiad が圧縮しない
 *             （エージェントが自分で決める）。文字列なら、その id の設定の行を借りる（fake は claude の行で試験する）
 * rebuildIdleMinutes  記録からの組み立て直し（設定「会話の区切りで、記録から組み立て直す」）が区切りとみなす放置の分。
 *             プロンプトのキャッシュの持ち時間の目安（Claude は 60）。null はそのエージェントでは組み立て直さない。
 *             文字列なら、その id の値を借りる（fake は claude の値で試験する）
 * hooksAs     Pleiad がそろえる Hooks を、このエージェントへ、どのエージェントの形を真似て渡すか（core/hooks-config.mjs の UNIFY_TARGETS）。
 *             ネイティブの Hooks を持つエージェント（core/hooks-config.mjs の HOOK_AGENTS）と、渡さないエージェントは null
 * hookEvents  模倣する形のうち、実行できるイベントを明示する場合の一覧。
 * hooksVia    hooksAs のエージェントへの渡し方。'callback' は Pleiad の中で走らせてエージェントのプラグインの口から呼ぶ（OpenCode）、
 *             'plugin' はエージェントが自分で走らせる hooks のファイルを、その会話だけのプラグインとして渡す（Grok）。hooksAs が null なら null
 * contextSources  エージェントが自分で読む指示・Skills・MCP の読み込み元（core/context-settings.mjs の SOURCES）。
 *             エージェント任せの会話の「指示の量」の見積もりと、エージェントの設定に登録された MCP の一覧に使う。null は読み方を知らない
 * contextAt   エージェントが自分で読む指示・Skills・MCP の設定を読み込む時点。'turn' は始まっている会話にも次のターンから届く、
 *             'conversation' は会話を始めるときだけ読む（始まっている会話には届かない）。画面の保存の知らせが引く
 * logoutConfirm     CLI のログインの［ログアウト］を押したとき、画面が外す前にカードの中で確かめる文の鍵（web の ui の辞書）。null なら確かめずに外す
 * accountLoginAway  追加アカウントのログインを、エージェントが動くホストと別の端末のブラウザーで終えられる方式。'code' は URL を開いて出たコードを貼る、
 *             'device' は端末コード。null はそのホストの前でしか終えられない（相手の localhost に戻る・相手の端末でコマンドを打つ）。設定で別のホストを選んでいる間の
 *             ログイン・追加のボタンは、これがあるエージェントだけに出る（web/setting-shows.mjs の accountLoginShown）
 * shellDefault  エージェントのシェルのツールの既定（設定 shellTool）。'native' はエージェントのもの、'ply' は Pleiad の pleiad_shell だけ
 *             （能力の印 nativeShellOff が無いエージェントは 'native' のまま）
 * shellTools  シェルのコマンドを走らせるネイティブのツールの名前（tool.start の name。大文字と小文字を区別する）。長いコマンドの知らせ・
 *             声の待ちの案内が、この一覧で見分ける（core/shell-tools.mjs）。バックエンドの toolHints の shape: 'shell' と同じ名前を書く
 *             （tests/unit/backend-contract.mjs が突き合わせる）。名前で見分けられないエージェントは []（tool.start に shell: true を付ける）
 */
// 公式の入れ方（2026-11-11 に公式のページで確かめた）。
// Claude Code: https://code.claude.com/docs/en/setup — ネイティブのインストーラーが推奨で、npm は「Advanced installation options」の側。
//   macOS・Linux・WSL: curl -fsSL https://claude.ai/install.sh | bash ／ Windows PowerShell: irm https://claude.ai/install.ps1 | iex
//   本体は ~/.local/bin/claude（Windows は %USERPROFILE%/.local/bin/claude.exe）に入る。findExecutable は ~/.local/bin を見る。
const CLAUDE_INSTALL_COMMAND = (platform) => platform === 'win32'
  ? 'irm https://claude.ai/install.ps1 | iex'
  : 'curl -fsSL https://claude.ai/install.sh | bash';
// Codex: https://learn.chatgpt.com/docs/codex/cli（https://developers.openai.com/codex/cli/ から転送される）。
//   先頭の入れ方は macOS/Linux の「standalone installer」: curl -fsSL https://chatgpt.com/codex/install.sh | sh（本体は ~/.local/bin/codex）。
//   npm・Homebrew は「also」の別の入れ方で、非推奨とは書かれていない。Windows のタブの 1 行はページの本文から読み取れなかったので、Windows では出さない（「インストール」の案内のページへ）。
const CODEX_INSTALL_COMMAND = (platform) => platform === 'win32' ? null : 'curl -fsSL https://chatgpt.com/codex/install.sh | sh';
// 更新（2026-12-29 に公式のページで確かめた）。
// Claude Code: https://code.claude.com/docs/en/setup — `claude update` は、ネイティブと npm の入れ方を自分で見分けて更新する。
//   Homebrew・WinGet・apt・dnf・apk の入れ方は更新せず、それぞれの道具のコマンドで上げる。
const CLAUDE_UPDATE = {
  args: ['update'],
  dropEnv: ['CLAUDECODE', 'CLAUDE_CODE_'],
  manual: ({ file, platform, exists }) => {
    const cask = /\/Caskroom\/(claude-code(?:@latest)?)\//.exec(file)?.[1];
    if (cask) return { command: `brew upgrade ${cask}` };
    if (platform === 'win32') return /\/WinGet\/(?:Links|Packages)\//i.test(file) ? { command: 'winget upgrade Anthropic.ClaudeCode' } : null;
    // apt・dnf・apk は /usr（/usr/local の外）に入れる。npm の置き場がその中にあるものは、npm の入れ方
    if (platform !== 'linux' || !/^\/usr\/(?!local\/)/.test(file) || file.includes('/node_modules/')) return null;
    if (exists('/var/lib/dpkg/info/claude-code.list')) return { command: 'sudo apt update && sudo apt upgrade claude-code' };
    if (exists('/etc/apk/repositories')) return { command: 'apk update && apk upgrade claude-code' };
    if (exists('/usr/bin/dnf')) return { command: 'sudo dnf upgrade claude-code' };
    return { command: null };
  },
};
// Codex: https://github.com/openai/codex/blob/main/codex-rs/tui/src/update_action.rs — `codex update` は npm・bun・pnpm・Homebrew・standalone を
//   見分けて更新する。デスクトップアプリに同梱のものは、アプリの更新で上がる
const CODEX_UPDATE = {
  args: ['update'],
  // CODEX_HOME は渡す。codex update は、実行ファイルがその下にあるかで standalone の入れ方を見分ける（codex-rs/install-context/src/lib.rs）
  dropEnv: ['CODEX_MANAGED_BY_'],
  manual: ({ source }) => source === 'codex-app' ? { command: null } : null,
};
// Copilot CLI: https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli
//   Windows は WinGet（winget install GitHub.Copilot）、macOS・Linux は公式のインストールスクリプト（~/.local/bin に入る）。npm も同じページにある
const COPILOT_INSTALL_COMMAND = (platform) => platform === 'win32' ? 'winget install GitHub.Copilot' : 'curl -fsSL https://gh.io/copilot-install | bash';

// 実行ファイルの候補の置き場。PATH は cli-installation.mjs が必ず見るので、ここには PATH 以外を書く
const claudeCandidateDirs = ({ env, platform, home, npmGlobalBinDirs }) => {
  const dirs = [
    { source: 'local-bin', dir: path.join(home, '.local', 'bin') },
    { source: 'claude-local', dir: path.join(home, '.claude', 'local') },
  ];
  if (platform === 'win32') {
    if (env.LOCALAPPDATA) dirs.push({ source: 'winget', dir: path.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links') });
    if (env.USERPROFILE) dirs.push({ source: 'winget', dir: path.join(env.USERPROFILE, 'AppData', 'Local', 'Microsoft', 'WinGet', 'Links') });
  } else {
    dirs.push({ source: 'homebrew', dir: '/opt/homebrew/bin' }, { source: 'usr-local-bin', dir: '/usr/local/bin' });
  }
  for (const dir of npmGlobalBinDirs({ env, platform, home })) dirs.push({ source: 'npm-global', dir });
  return dirs;
};

// Codex が内部で使う写し（サンドボックス・プラグイン）。一覧には出さず、要るときはパスで指定する
const codexInternalCopy = (file) => /[\\/](?:sandbox|sandboxes|plugins?)[\\/]/i.test(String(file)) || /[\\]\.codex[\\/][^\\/]*(?:sandbox|plugin)/i.test(String(file));

const codexCandidateDirs = ({ env, platform, home, storeQuery, npmGlobalBinDirs, codexAppBinDirs }) => {
  const dirs = [
    { source: 'standalone', dir: path.join(home, '.codex', 'packages', 'standalone', 'current', 'bin') },
    { source: 'app-server-daemon', dir: path.join(home, '.codex', 'packages', 'app-server-daemon', 'current', 'bin') },
  ];
  for (const dir of codexAppBinDirs({ env, platform, home, storeQuery })) dirs.push({ source: 'codex-app', dir });
  for (const dir of npmGlobalBinDirs({ env, platform, home })) dirs.push({ source: 'npm-global', dir });
  return dirs;
};

const copilotCandidateDirs = ({ env, platform, home, npmGlobalBinDirs }) => {
  const dirs = [];
  if (platform === 'win32') {
    if (env.LOCALAPPDATA) dirs.push({ source: 'winget', dir: path.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links') });
    if (env.USERPROFILE) dirs.push({ source: 'winget', dir: path.join(env.USERPROFILE, 'AppData', 'Local', 'Microsoft', 'WinGet', 'Links') });
  }
  for (const dir of npmGlobalBinDirs({ env, platform, home })) dirs.push({ source: 'npm-global', dir });
  return dirs;
};

export const AGENTS = {
  claude: {
    module: './claude.mjs',
    bundledPackage: '@anthropic-ai/claude-agent-sdk',
    shortLabel: 'Claude',
    brand: { logo: 'claude.svg', mark: false },
    cli: { exe: 'claude', binEnv: 'PLEIAD_CLAUDE_BIN', pickNewest: true, prefKey: 'claudeCliPath', npmPackage: '@anthropic-ai/claude-code', installCommand: CLAUDE_INSTALL_COMMAND, update: CLAUDE_UPDATE, installUrl: 'https://code.claude.com/docs/en/setup', searchDirs: null, candidateDirs: claudeCandidateDirs, fallback: 'first-candidate' },
    idleCompaction: { enabled: true, delayMinutes: 50 },
    rebuildIdleMinutes: 60,
    contextSources: ['claude'],
    hooksAs: null,
    hooksVia: null,
    hookEvents: null,
    shellTools: ['Bash', 'PowerShell'],
    shellDefault: 'native',
    contextAt: 'turn',
    logoutConfirm: null,
    accountLoginAway: 'code',
  },
  codex: {
    module: './codex.mjs',
    bundledPackage: null,
    shortLabel: 'Codex',
    brand: { logo: 'openai.svg', mark: true },
    cli: { exe: 'codex', binEnv: 'PLEIAD_CODEX_BIN', pickNewest: true, prefKey: 'codexCliPath', npmPackage: '@openai/codex', installCommand: CODEX_INSTALL_COMMAND, update: CODEX_UPDATE, installUrl: 'https://developers.openai.com/codex/cli/', searchDirs: null, candidateDirs: codexCandidateDirs, excludeCandidate: codexInternalCopy, fallback: 'find-executable' },
    idleCompaction: { enabled: false, delayMinutes: 25 },
    rebuildIdleMinutes: 60,
    contextSources: ['codex'],
    hooksAs: null,
    hooksVia: null,
    hookEvents: null,
    shellTools: ['commandExecution'],
    shellDefault: 'native',
    contextAt: 'turn',
    logoutConfirm: null,
    accountLoginAway: null,
  },
  antigravity: {
    module: './antigravity.mjs',
    bundledPackage: null,
    shortLabel: 'Antigravity',
    brand: { logo: 'antigravity.svg', mark: true },
    cli: {
      exe: 'agy', binEnv: 'PLEIAD_AGY_BIN', npmPackage: null, installUrl: 'https://antigravity.google/docs/cli/install/',
      // Windows の配置先（install.ps1 が `%LOCALAPPDATA%\agy\bin` へ置き、そのあと `agy install` が PATH を書く）。
      // PATH だけを見ていると、入れた直後に「再確認」を押しても未インストールのまま。Unix 版は `$HOME/.local/bin` なので既定の置き場で足りる
      searchDirs: (env) => (env.LOCALAPPDATA ? [path.join(env.LOCALAPPDATA, 'agy', 'bin')] : []),
    },
    // 会話を離れた後の自動の圧縮（/compact を発言として送る）。既定は切る
    idleCompaction: { enabled: false, delayMinutes: 25 },
    rebuildIdleMinutes: null,
    // AGENTS.md（作業場所。common）と、~/.gemini・.agents 系（antigravity）
    contextSources: ['common', 'antigravity'],
    hooksAs: null,
    hooksVia: null,
    hookEvents: null,
    shellTools: ['run_command'],
    shellDefault: 'native',
    contextAt: 'conversation',
    logoutConfirm: 'conn.logoutConfirm.antigravity',
    accountLoginAway: null,
  },
  opencode: {
    module: './opencode.mjs',
    bundledPackage: null,
    shortLabel: 'OpenCode',
    brand: { logo: 'opencode.svg', mark: true },
    cli: {
      exe: 'opencode', binEnv: 'PLEIAD_OPENCODE_BIN', npmPackage: '@opencode/cli', installUrl: 'https://opencode.ai/docs/',
      // 公式のインストーラー（install スクリプト）は `~/.opencode/bin` に置く。npm で入れたものは PATH（npm の置き場）で見つかる
      searchDirs: (env) => [path.join(env.USERPROFILE || env.HOME || '', '.opencode', 'bin')].filter((d) => d.length > '.opencode/bin'.length),
    },
    // 会話を離れた後の自動の圧縮（summarize）。既定は切る（OpenCode 自身も文脈があふれる前に圧縮する）
    idleCompaction: { enabled: false, delayMinutes: 25 },
    rebuildIdleMinutes: 60,
    // AGENTS.md（作業場所。common）と、設定の置き場の AGENTS.md・skills・opencode.json の mcp
    contextSources: ['common', 'opencode'],
    // OpenCode のフックは JS のプラグインで、コマンドの Hooks の形が無い。Pleiad のプラグインと中継の口で、Claude Code の Hooks と同じ形で渡す（opencode-hooks.mjs）
    hooksAs: 'claude',
    hooksVia: 'callback',
    hookEvents: null,
    // bash が裏で起こしたサーバーを待って戻らなくなる（v1.19.3。2026-10-18）ので、既定で pleiad_shell だけにする
    shellTools: ['bash', 'shell'],
    shellDefault: 'ply',
    contextAt: 'turn',
    logoutConfirm: null,
    accountLoginAway: null,
  },
  devin: {
    module: './devin.mjs',
    bundledPackage: null,
    shortLabel: 'Devin',
    brand: { logo: 'devin.svg', mark: true },
    cli: {
      exe: 'devin', binEnv: 'PLEIAD_DEVIN_BIN', npmPackage: null, installUrl: 'https://docs.devin.ai/cli',
      // The official Windows installer adds this directory to PATH after installation.
      searchDirs: (env) => (env.LOCALAPPDATA ? [path.join(env.LOCALAPPDATA, 'devin', 'cli', 'bin')] : []),
    },
    // 会話を離れた後の自動の圧縮（/compact を prompt として送る）。既定は切る（Devin 自身も文脈があふれる前に圧縮する）
    idleCompaction: { enabled: false, delayMinutes: 25 },
    rebuildIdleMinutes: 60,
    // AGENTS.md（common）・Claude 互換のインポート（claude）・.devin 系（devin）・OpenCode の MCP のインポート（opencode）
    contextSources: ['common', 'claude', 'devin', 'opencode'],
    hooksAs: 'claude',
    hooksVia: 'config',
    hookEvents: null,
    // ACP のツールの名前は自由な題なので、名前では見分けない（kind: 'execute' の呼び出しに shell: true を付ける。devin-normalize.mjs）
    shellTools: [],
    shellDefault: 'native',
    contextAt: 'turn',
    logoutConfirm: null,
    accountLoginAway: null,
  },
  copilot: {
    module: './copilot.mjs',
    bundledPackage: null,
    shortLabel: 'Copilot',
    brand: { logo: 'copilot.svg', mark: true },
    cli: {
      exe: 'copilot', binEnv: 'PLEIAD_COPILOT_BIN', npmPackage: '@github/copilot',
      installCommand: COPILOT_INSTALL_COMMAND, installUrl: 'https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli',
      // 公式のインストールスクリプトは ~/.local/bin に置く（既定の置き場で見る）。WinGet・npm の置き場は、起動済みの Pleiad が PATH の変更を拾えなくても見る
      searchDirs: null, candidateDirs: copilotCandidateDirs,
    },
    // 会話を離れた後の自動の圧縮（/compact を発言として送る）。既定は切る（Copilot 自身も文脈があふれる前に圧縮する）
    idleCompaction: { enabled: false, delayMinutes: 25 },
    rebuildIdleMinutes: 60,
    // AGENTS.md（作業場所。common）・CLAUDE.md と .claude/skills（claude）・GEMINI.md（antigravity）・~/.copilot と .github（copilot）
    contextSources: ['common', 'claude', 'antigravity', 'copilot'],
    hooksAs: null,
    hooksVia: null,
    hookEvents: null,
    // ACP のツールの題はコマンドの文なので、名前では見分けない（kind: 'execute' の呼び出しに shell: true を付ける。copilot-normalize.mjs）
    shellTools: [],
    shellDefault: 'native',
    contextAt: 'turn',
    logoutConfirm: null,
    accountLoginAway: 'device',
  },
  grok: {
    module: './grok.mjs',
    bundledPackage: null,
    shortLabel: 'Grok',
    brand: { logo: 'grok.svg', mark: true },
    cli: {
      exe: 'grok', binEnv: 'PLEIAD_GROK_BIN', npmPackage: '@xai-official/grok', installUrl: 'https://x.ai/cli',
      // 公式のインストーラー（install.ps1 / install.sh）は `~/.grok/bin` に置く。npm で入れたものは PATH で見つかる
      searchDirs: (env) => [path.join(env.USERPROFILE || env.HOME || '', '.grok', 'bin')].filter((d) => d.length > '.grok/bin'.length),
    },
    // 手動・アイドル時の圧縮は ACP に /compact を送り、閾値前の自動圧縮は Grok 自身が行う
    idleCompaction: { enabled: false, delayMinutes: 25 },
    rebuildIdleMinutes: 60,
    // AGENTS.md（作業場所。common）と ~/.grok（AGENTS.md・rules・skills・config.toml の MCP。grok）と Claude 互換（既定で有効）
    contextSources: ['common', 'grok', 'claude'],
    // Grok の Hooks の形は Claude Code と同じ。セッション限定のプラグイン（_meta.pluginDirs）の hooks/hooks.json で渡す
    hooksAs: 'claude',
    hooksVia: 'plugin',
    hookEvents: null,
    // ACP のツールの名前は自由な題なので、名前では見分けない（kind: 'execute' の呼び出しに shell: true を付ける。grok-normalize.mjs）
    shellTools: [],
    shellDefault: 'native',
    contextAt: 'conversation',
    logoutConfirm: null,
    accountLoginAway: null,
  },
  'pleiad-agent': {
    module: './pleiad-agent.mjs',
    bundledPackage: 'pleiad-agent',
    shortLabel: 'Pleiad Agent',
    // Pleiad のロゴ（web/brand/pleiad-icon.svg の #mark）。色は文書の --ink・--ink-blue・--fill-primary なので、ダークでも沈まない
    brand: { logo: 'pleiad-icon.svg', mark: true },
    cli: null,
    idleCompaction: { enabled: false, delayMinutes: 25 },
    rebuildIdleMinutes: null,
    contextSources: null,
    hooksAs: 'claude',
    hooksVia: 'callback',
    hookEvents: ['UserPromptSubmit', 'PreToolUse', 'PostToolUse'],
    shellTools: [],
    shellDefault: 'native',
    contextAt: 'turn',
    logoutConfirm: null,
    accountLoginAway: null,
  },
  fake: {
    module: './fake.mjs',
    bundledPackage: null,
    shortLabel: null,
    brand: null,
    cli: null,
    idleCompaction: 'claude',
    rebuildIdleMinutes: 'claude',
    contextSources: null,
    hooksAs: null,
    hooksVia: null,
    hookEvents: null,
    shellTools: ['fake_shell'],
    shellDefault: 'native',
    contextAt: 'turn',
    logoutConfirm: null,
    accountLoginAway: null,
  },
};

export const DESCRIPTOR_KEYS = Object.freeze(['module', 'bundledPackage', 'shortLabel', 'brand', 'cli', 'idleCompaction', 'rebuildIdleMinutes', 'contextSources', 'hooksAs', 'hooksVia', 'hookEvents', 'shellTools', 'shellDefault', 'contextAt', 'logoutConfirm', 'accountLoginAway']);

/** 能力や契約を定義するエージェント。試験専用の fake は除く。 */
export const REGISTERABLE_AGENT_IDS = Object.freeze(Object.keys(AGENTS).filter((id) => id !== 'fake'));

/** Pleiad Plus の組み込みエージェントの id */
export const PLUS_BACKEND_ID = 'pleiad-agent';

/** PC の既定のエージェント。 */
export const DEFAULT_AGENT_IDS = Object.freeze(REGISTERABLE_AGENT_IDS.filter((id) => id !== PLUS_BACKEND_ID));

/**
 * エージェントごとの表（id -> 値）を作る。エージェントを足したのに表へ書き忘れた・知らない id を書いた、を読み込みの時点で落とす
 * （黙って `?? {}` や `?? true` へ落ちて、足したエージェントだけ動きが違う、を作らない）。
 * ids は表が持つべき id（既定は fake を除く全部）。extra は ids に足す id（試験用の fake など）。無い・余分なキーは例外。
 * 値の「無い」は呼び出し側が null・空で明示する（キーを省かない）。
 */
export function definePerAgentMap(name, map, { ids = REGISTERABLE_AGENT_IDS, extra = [] } = {}) {
  const expected = [...ids, ...extra];
  const missing = expected.filter((id) => !Object.hasOwn(map, id));
  const unknown = Object.keys(map).filter((id) => !expected.includes(id));
  if (missing.length || unknown.length) {
    throw new Error(`${name}: エージェントごとの表が合わない（足りない: ${missing.join(', ') || '-'} / 知らない: ${unknown.join(', ') || '-'}）。core/backends/agents.mjs の AGENTS に合わせる`); // i18n-ignore: 開発者向けの読み込みエラー（利用者には見えない）
  }
  return Object.freeze(map);
}

/** id の記述。知らない id なら null */
export const agentOf = (id) => (Object.hasOwn(AGENTS, id) ? AGENTS[id] : null);

/** 会話を離れた後の自動の圧縮の設定の行を持つエージェント（行を借りるものは除く）と、その既定 */
export function idleCompactionDefaults() {
  return Object.fromEntries(Object.entries(AGENTS).filter(([, a]) => a.idleCompaction && typeof a.idleCompaction === 'object').map(([id, a]) => [id, { ...a.idleCompaction }]));
}

/** id の会話が使う自動の圧縮の設定の行の id（借りる先があればそれ）。行が無ければ null */
export function idleCompactionKey(id) {
  const rule = agentOf(id)?.idleCompaction;
  if (typeof rule === 'string') return rule;
  return rule ? id : null;
}

/** id の会話が組み立て直しの区切りとみなす放置の分（キャッシュの持ち時間の目安。借りる先があればそれ）。組み立て直さないなら null */
export function rebuildIdleMinutes(id) {
  const rule = agentOf(id)?.rebuildIdleMinutes;
  if (typeof rule === 'string') return rebuildIdleMinutes(rule);
  return Number.isFinite(rule) ? rule : null;
}

/** 画面・エラーに出すエージェントの短い名前（表のマスの吹き出しと同じ。web/agent-brands.mjs の agentShortLabel）。知らない id は id のまま */
export const agentShortName = (id) => agentOf(id)?.shortLabel ?? id;

/** ids の表示名の表（id -> 名前）。行の鍵の吹き出し・知らせの `{{agent}}` に、内部の id でなくこの名前を入れる */
export const agentShortNames = (ids) => Object.fromEntries([...ids].map((id) => [id, agentShortName(id)]));

/** 画面に渡す記述（describeBackends に載せる分） */
export function agentPresentation(id) {
  const a = agentOf(id);
  return { shortLabel: a?.shortLabel ?? null, brand: a?.brand ? { ...a.brand } : null, idleCompaction: idleCompactionKey(id), contextAt: a?.contextAt ?? null, logoutConfirm: a?.logoutConfirm ?? null, accountLoginAway: a?.accountLoginAway ?? null,
    shellDefault: a?.shellDefault === 'ply' ? 'ply' : 'native' };
}
