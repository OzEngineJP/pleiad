// 旧名（agent-host・AGENT_HOST_*・ply・PLY_*）を読む・受けるための窓口（#134 S1/S2。plan-v2 §3.2 D6）。
// 本体のコードは新しい名前（PLEIAD_*・pleiad_*）だけを読み、旧名の読み替えはこの 1 ファイルに閉じ込める。
// Node の組み込みだけで書き、top-level await を使わない（desktop/*.cjs から同期 require でも、bin/pleiad.mjs や holder からも読める）。
// S3 で旧名を外すときは、このファイルと呼び出し箇所を削除する（履歴表示の normalizer だけは残す）。

// ---- 1. 環境変数（AGENT_HOST_*・PLY_* → PLEIAD_*） --------------------------------------------------------

/** 旧名の環境変数 → 新しい名前（PLEIAD_*）。ぶつかる名前・二重接頭辞は §5.2 の表どおりに分ける */
export const LEGACY_ENV_MAP = Object.freeze({
  // 起動用の変数（core/boot-env.mjs）
  AGENT_HOST_KIND: 'PLEIAD_KIND',
  AGENT_HOST_HANDOVER: 'PLEIAD_HANDOVER',
  AGENT_HOST_PORT: 'PLEIAD_PORT',
  AGENT_HOST_BIND: 'PLEIAD_BIND',
  AGENT_HOST_TOKEN: 'PLEIAD_TOKEN',
  AGENT_HOST_SYSTEM_LOCALE: 'PLEIAD_SYSTEM_LOCALE',
  AGENT_HOST_SERVER_LOG: 'PLEIAD_SERVER_LOG',
  AGENT_HOST_QUEUED_RESUME_VERSION: 'PLEIAD_QUEUED_RESUME_VERSION',
  AGENT_HOST_RUNTIME_ROOT: 'PLEIAD_RUNTIME_ROOT',
  AGENT_HOST_RUNTIME_KEY: 'PLEIAD_RUNTIME_KEY',
  AGENT_HOST_RUNTIME_RESOURCES: 'PLEIAD_RUNTIME_RESOURCES',
  AGENT_HOST_RUNTIME_DIR: 'PLEIAD_RUNTIME_DIR',
  AGENT_HOST_CLAUDE_HOLDER: 'PLEIAD_CLAUDE_HOLDER',
  AGENT_HOST_CODEX_HOLDER: 'PLEIAD_CODEX_HOLDER',
  AGENT_HOST_OPENCODE_HOLDER: 'PLEIAD_OPENCODE_HOLDER',
  AGENT_HOST_AGY_HOLDER: 'PLEIAD_AGY_HOLDER',
  AGENT_HOST_SHELL_HOLDER: 'PLEIAD_LINE_SHELL_HOLDER',
  AGENT_HOST_PLY_SHELL_HOLDER: 'PLEIAD_TOOL_SHELL_HOLDER',
  AGENT_HOST_HOLDER_IDLE_MS: 'PLEIAD_HOLDER_IDLE_MS',
  AGENT_HOST_MCP_HOLDER: 'PLEIAD_MCP_HOLDER',
  AGENT_HOST_CHROME_LINK: 'PLEIAD_CHROME_LINK',
  AGENT_HOST_WAITING_TRACE: 'PLEIAD_WAITING_TRACE',

  // 利用者・運用・サーバーの設定
  AGENT_HOST_ADOPT_HOLDER: 'PLEIAD_ADOPT_HOLDER',
  AGENT_HOST_AGENT_BROWSER_PRESTART: 'PLEIAD_AGENT_BROWSER_PRESTART',
  AGENT_HOST_AGY_BACKGROUND_MS: 'PLEIAD_AGY_BACKGROUND_MS',
  AGENT_HOST_AGY_BIN: 'PLEIAD_AGY_BIN',
  AGENT_HOST_AGY_CANCEL_MS: 'PLEIAD_AGY_CANCEL_MS',
  AGENT_HOST_AGY_EMPTY_SUCCESS_MS: 'PLEIAD_AGY_EMPTY_SUCCESS_MS',
  AGENT_HOST_AGY_IDLE_MS: 'PLEIAD_AGY_IDLE_MS',
  AGENT_HOST_AGY_LOGIN_MS: 'PLEIAD_AGY_LOGIN_MS',
  AGENT_HOST_AGY_MODELS_GATE_RETRY_MS: 'PLEIAD_AGY_MODELS_GATE_RETRY_MS',
  AGENT_HOST_AGY_MODELS_TTL_MS: 'PLEIAD_AGY_MODELS_TTL_MS',
  AGENT_HOST_AGY_SAVE_MS: 'PLEIAD_AGY_SAVE_MS',
  AGENT_HOST_AGY_START_MS: 'PLEIAD_AGY_START_MS',
  AGENT_HOST_AGY_STOP_WAIT_MS: 'PLEIAD_AGY_STOP_WAIT_MS',
  AGENT_HOST_AGY_SUGGEST_HOME: 'PLEIAD_AGY_SUGGEST_HOME',
  AGENT_HOST_BACKENDS: 'PLEIAD_BACKENDS',
  AGENT_HOST_CHROME_USER_DATA: 'PLEIAD_CHROME_USER_DATA',
  AGENT_HOST_CLAUDE_BIN: 'PLEIAD_CLAUDE_BIN',
  AGENT_HOST_CLAUDE_SDK: 'PLEIAD_CLAUDE_SDK',
  AGENT_HOST_CLAUDE_SDK_REGISTRY: 'PLEIAD_CLAUDE_SDK_REGISTRY',
  AGENT_HOST_CODEX_BIN: 'PLEIAD_CODEX_BIN',
  AGENT_HOST_CODEX_MODELS_TTL_MS: 'PLEIAD_CODEX_MODELS_TTL_MS',
  AGENT_HOST_CODEX_RECONCILE_MS: 'PLEIAD_CODEX_RECONCILE_MS',
  AGENT_HOST_CODEX_START_MS: 'PLEIAD_CODEX_START_MS',
  AGENT_HOST_CODEX_TURN_HOLDER: 'PLEIAD_CODEX_TURN_HOLDER',
  AGENT_HOST_COMPAT_CHECK_MS: 'PLEIAD_COMPAT_CHECK_MS',
  AGENT_HOST_COMPUTER_DRIVER: 'PLEIAD_COMPUTER_DRIVER',
  AGENT_HOST_COMPUTER_LOCK_WAIT_MS: 'PLEIAD_COMPUTER_LOCK_WAIT_MS',
  AGENT_HOST_COMPUTER_LOG: 'PLEIAD_COMPUTER_LOG',
  AGENT_HOST_DATA: 'PLEIAD_DATA',
  AGENT_HOST_DEVIN_BIN: 'PLEIAD_DEVIN_BIN',
  AGENT_HOST_DEVIN_COMPACT_QUIET_MS: 'PLEIAD_DEVIN_COMPACT_QUIET_MS',
  AGENT_HOST_DEVIN_COMPACT_WAIT_MS: 'PLEIAD_DEVIN_COMPACT_WAIT_MS',
  AGENT_HOST_DEVIN_HOLDER: 'PLEIAD_DEVIN_HOLDER',
  AGENT_HOST_DEVIN_LOGIN_MS: 'PLEIAD_DEVIN_LOGIN_MS',
  AGENT_HOST_DEVIN_MODELS_TTL_MS: 'PLEIAD_DEVIN_MODELS_TTL_MS',
  AGENT_HOST_DEVIN_POLL_MS: 'PLEIAD_DEVIN_POLL_MS',
  AGENT_HOST_FOLDER_UPLOADS: 'PLEIAD_FOLDER_UPLOADS',
  AGENT_HOST_GH: 'PLEIAD_GH',
  AGENT_HOST_GIT_BIN: 'PLEIAD_GIT_BIN',
  AGENT_HOST_GRACE_MS: 'PLEIAD_GRACE_MS',
  AGENT_HOST_GROK_BIN: 'PLEIAD_GROK_BIN',
  AGENT_HOST_GROK_HOLDER: 'PLEIAD_GROK_HOLDER',
  AGENT_HOST_GROK_HOME: 'PLEIAD_GROK_HOME',
  AGENT_HOST_GROK_LOGIN_MS: 'PLEIAD_GROK_LOGIN_MS',
  AGENT_HOST_GROK_MODELS_TTL_MS: 'PLEIAD_GROK_MODELS_TTL_MS',
  AGENT_HOST_GROK_POLL_MS: 'PLEIAD_GROK_POLL_MS',
  AGENT_HOST_ISOLATED_PORT: 'PLEIAD_ISOLATED_PORT',
  AGENT_HOST_LOCALE: 'PLEIAD_LOCALE',
  AGENT_HOST_MAX_TURNS: 'PLEIAD_MAX_TURNS',
  AGENT_HOST_NOTIFY_MIN_TURN_MS: 'PLEIAD_NOTIFY_MIN_TURN_MS',
  AGENT_HOST_OFFLINE_MINUTES: 'PLEIAD_OFFLINE_MINUTES',
  AGENT_HOST_OFFLINE_REPEAT_MINUTES: 'PLEIAD_OFFLINE_REPEAT_MINUTES',
  AGENT_HOST_OPENCODE_BIN: 'PLEIAD_OPENCODE_BIN',
  AGENT_HOST_OPENCODE_DATA: 'PLEIAD_OPENCODE_DATA',
  AGENT_HOST_OPENCODE_START_MS: 'PLEIAD_OPENCODE_START_MS',
  AGENT_HOST_OPENROUTER_API: 'PLEIAD_OPENROUTER_API',
  AGENT_HOST_OS_OPEN: 'PLEIAD_OS_OPEN',
  AGENT_HOST_PAGES_PORT: 'PLEIAD_PAGES_PORT',
  AGENT_HOST_PLEIAD_AGENT: 'PLEIAD_AGENT',
  AGENT_HOST_PLEIAD_AGENT_API_KEY: 'PLEIAD_AGENT_API_KEY',
  AGENT_HOST_PLEIAD_AGENT_BASE_URL: 'PLEIAD_AGENT_BASE_URL',
  AGENT_HOST_PLEIAD_AGENT_BIN: 'PLEIAD_AGENT_BIN',
  AGENT_HOST_PLEIAD_AGENT_KEY_ID: 'PLEIAD_AGENT_KEY_ID',
  AGENT_HOST_PLEIAD_AGENT_MODEL: 'PLEIAD_AGENT_MODEL',
  AGENT_HOST_PLEIAD_AGENT_PROVIDER: 'PLEIAD_AGENT_PROVIDER',
  AGENT_HOST_PLEIAD_AGENT_VISION: 'PLEIAD_AGENT_VISION',
  AGENT_HOST_PLUS: 'PLEIAD_PLUS',
  AGENT_HOST_PLUS_API: 'PLEIAD_PLUS_API',
  AGENT_HOST_PLUS_COLLAB_URL: 'PLEIAD_PLUS_COLLAB_URL',
  AGENT_HOST_PLUS_JWKS_URL: 'PLEIAD_PLUS_JWKS_URL',
  AGENT_HOST_PULSE_EVERY_MS: 'PLEIAD_PULSE_EVERY_MS',
  AGENT_HOST_PULSE_FLOOR_MS: 'PLEIAD_PULSE_FLOOR_MS',
  AGENT_HOST_PULSE_TICK_MS: 'PLEIAD_PULSE_TICK_MS',
  AGENT_HOST_RELAY_SECRET: 'PLEIAD_RELAY_SECRET',
  AGENT_HOST_RELAY_URL: 'PLEIAD_RELAY_URL',
  AGENT_HOST_REVIEW: 'PLEIAD_REVIEW',
  AGENT_HOST_REVIEW_NAME: 'PLEIAD_REVIEW_NAME',
  AGENT_HOST_REVIEW_PLUS_EMAIL: 'PLEIAD_REVIEW_PLUS_EMAIL',
  AGENT_HOST_REVIEW_PLUS_PASSWORD: 'PLEIAD_REVIEW_PLUS_PASSWORD',
  AGENT_HOST_ROUTING_USAGE: 'PLEIAD_ROUTING_USAGE',
  AGENT_HOST_SESSION_COMMAND_FALLBACK_MS: 'PLEIAD_SESSION_COMMAND_FALLBACK_MS',
  AGENT_HOST_SESSION_COMMAND_MINUTES: 'PLEIAD_SESSION_COMMAND_MINUTES',
  AGENT_HOST_SHELL: 'PLEIAD_SHELL',
  AGENT_HOST_SHELL_ENV: 'PLEIAD_SHELL_ENV',
  AGENT_HOST_SHELL_TIMEOUT_MS: 'PLEIAD_SHELL_TIMEOUT_MS',
  AGENT_HOST_SLOW_CLIENT_MS: 'PLEIAD_SLOW_CLIENT_MS',
  AGENT_HOST_SLOW_LOOP_MS: 'PLEIAD_SLOW_LOOP_MS',
  AGENT_HOST_SLOW_LOOP_WINDOW_MS: 'PLEIAD_SLOW_LOOP_WINDOW_MS',
  AGENT_HOST_SLOW_SERVER_MS: 'PLEIAD_SLOW_SERVER_MS',
  AGENT_HOST_SLOW_SUBMIT_MS: 'PLEIAD_SLOW_SUBMIT_MS',
  AGENT_HOST_SPAWN_DEADLINE_MS: 'PLEIAD_SPAWN_DEADLINE_MS',
  AGENT_HOST_SPAWN_QUEUE_MS: 'PLEIAD_SPAWN_QUEUE_MS',
  AGENT_HOST_SPAWN_READY_MS: 'PLEIAD_SPAWN_READY_MS',
  AGENT_HOST_SPAWN_WEDGE_KILL_MS: 'PLEIAD_SPAWN_WEDGE_KILL_MS',
  AGENT_HOST_SPAWN_WORKERS: 'PLEIAD_SPAWN_WORKERS',
  AGENT_HOST_TASK_BACKGROUND_MINUTES: 'PLEIAD_TASK_BACKGROUND_MINUTES',
  AGENT_HOST_TASK_COMMAND_MINUTES: 'PLEIAD_TASK_COMMAND_MINUTES',
  AGENT_HOST_TASK_SILENCE_MINUTES: 'PLEIAD_TASK_SILENCE_MINUTES',
  AGENT_HOST_VOICE_API: 'PLEIAD_VOICE_API',
  AGENT_HOST_WEB_DIR: 'PLEIAD_WEB_DIR',
  AGENT_HOST_WORKTREES: 'PLEIAD_WORKTREES',
  AGENT_HOST_WORKTREE_FULL_SWEEP_MS: 'PLEIAD_WORKTREE_FULL_SWEEP_MS',
  AGENT_HOST_WORKTREE_GRACE_MS: 'PLEIAD_WORKTREE_GRACE_MS',
  AGENT_HOST_WORKTREE_LOG: 'PLEIAD_WORKTREE_LOG',
  AGENT_HOST_WORKTREE_PANEL_SWEEP_MS: 'PLEIAD_WORKTREE_PANEL_SWEEP_MS',

  // agy 中継の環境変数（PLEIAD_CONTROL_URL とぶつからないよう PLEIAD_RELAY_* へ分ける）
  PLY_CONTEXT_URL: 'PLEIAD_RELAY_CONTEXT_URL',
  PLY_CONTEXT_AUTHORIZATION: 'PLEIAD_RELAY_CONTEXT_AUTHORIZATION',
  PLY_CONTEXT_LOCALE: 'PLEIAD_RELAY_CONTEXT_LOCALE',
  PLY_AGENTS_URL: 'PLEIAD_RELAY_AGENTS_URL',
  PLY_AGENTS_AUTHORIZATION: 'PLEIAD_RELAY_AGENTS_AUTHORIZATION',
  PLY_COMPUTER_URL: 'PLEIAD_RELAY_COMPUTER_URL',
  PLY_COMPUTER_AUTHORIZATION: 'PLEIAD_RELAY_COMPUTER_AUTHORIZATION',
  PLY_BROWSER_URL: 'PLEIAD_RELAY_BROWSER_URL',
  PLY_BROWSER_AUTHORIZATION: 'PLEIAD_RELAY_BROWSER_AUTHORIZATION',
  PLY_CONTROL_URL: 'PLEIAD_RELAY_CONTROL_URL',
  PLY_CONTROL_AUTHORIZATION: 'PLEIAD_RELAY_CONTROL_AUTHORIZATION',
  PLY_RELAY_RETRY_MS: 'PLEIAD_RELAY_RETRY_MS',
});

/** 起動用の変数（新名 → 旧名）。server-boot・switch・main が S1/S2 の間両方書くために使う */
export const LEGACY_BOOT_ENV_MAP = Object.freeze({
  PLEIAD_DATA: 'AGENT_HOST_DATA',
  PLEIAD_KIND: 'AGENT_HOST_KIND',
  PLEIAD_HANDOVER: 'AGENT_HOST_HANDOVER',
  PLEIAD_PORT: 'AGENT_HOST_PORT',
  PLEIAD_BIND: 'AGENT_HOST_BIND',
  PLEIAD_TOKEN: 'AGENT_HOST_TOKEN',
  PLEIAD_SYSTEM_LOCALE: 'AGENT_HOST_SYSTEM_LOCALE',
  PLEIAD_SERVER_LOG: 'AGENT_HOST_SERVER_LOG',
  PLEIAD_QUEUED_RESUME_VERSION: 'AGENT_HOST_QUEUED_RESUME_VERSION',
  PLEIAD_RUNTIME_ROOT: 'AGENT_HOST_RUNTIME_ROOT',
  PLEIAD_RUNTIME_KEY: 'AGENT_HOST_RUNTIME_KEY',
  PLEIAD_RUNTIME_RESOURCES: 'AGENT_HOST_RUNTIME_RESOURCES',
  PLEIAD_RUNTIME_DIR: 'AGENT_HOST_RUNTIME_DIR',
  PLEIAD_CLAUDE_HOLDER: 'AGENT_HOST_CLAUDE_HOLDER',
  PLEIAD_CODEX_HOLDER: 'AGENT_HOST_CODEX_HOLDER',
  PLEIAD_OPENCODE_HOLDER: 'AGENT_HOST_OPENCODE_HOLDER',
  PLEIAD_AGY_HOLDER: 'AGENT_HOST_AGY_HOLDER',
  PLEIAD_LINE_SHELL_HOLDER: 'AGENT_HOST_SHELL_HOLDER',
  PLEIAD_TOOL_SHELL_HOLDER: 'AGENT_HOST_PLY_SHELL_HOLDER',
  PLEIAD_HOLDER_IDLE_MS: 'AGENT_HOST_HOLDER_IDLE_MS',
  PLEIAD_MCP_HOLDER: 'AGENT_HOST_MCP_HOLDER',
  PLEIAD_CHROME_LINK: 'AGENT_HOST_CHROME_LINK',
  PLEIAD_WAITING_TRACE: 'AGENT_HOST_WAITING_TRACE',
});

/** 起動用の変数の旧名 → 新名（boot-env の isBootEnvName / takeBootEnv 用） */
export const BOOT_LEGACY_TO_NEW = Object.freeze(
  Object.fromEntries(Object.entries(LEGACY_BOOT_ENV_MAP).map(([next, old]) => [old, next])),
);

/**
 * 旧名の環境変数を新しい名前（PLEIAD_*）へ写す（新しい名前が決まっていないときだけ）。
 * 入口（server.mjs・desktop/main.cjs・bin/pleiad.mjs・holder/main.mjs・scripts）で 1 回呼ぶ。
 * 写した組の配列 [{ from, to }] を返す（起動時の 1 回だけの案内に使える）。
 */
export function adoptLegacyEnv(env = process.env) {
  if (!env || typeof env !== 'object') return [];
  // Windows の process.env は大小を区別しないが、単体試験で渡す plain object は大小を区別する。
  // 大文字の索引を 1 回作って確実に拾う。
  const upperKeys = new Map();
  for (const key of Object.keys(env)) {
    if (env[key] !== undefined) upperKeys.set(key.toUpperCase(), key);
  }
  const adopted = [];
  for (const [oldName, newName] of Object.entries(LEGACY_ENV_MAP)) {
    const newActual = upperKeys.get(newName);
    if (newActual !== undefined && env[newActual] !== undefined) continue;
    const oldActual = upperKeys.get(oldName);
    if (oldActual === undefined || env[oldActual] === undefined) continue;
    env[newName] = env[oldActual];
    upperKeys.set(newName, newName);
    adopted.push({ from: oldActual, to: newName });
  }
  return adopted;
}

/**
 * サーバーへ渡す起動用の環境に、S1/S2 の間は旧名も足す（前の版のサーバー・startPrevious・CLI 用）。
 * 既に旧名が入っているときは上書きしない。渡されたオブジェクトを書き換えずに新しいオブジェクトを返す。
 * includeData が true のときは PLEIAD_DATA → AGENT_HOST_DATA も足す（runAppScript 用）。
 */
export function legacyBootEnv(env = {}, { includeData = false } = {}) {
  const out = { ...env };
  const has = (name) => Object.keys(out).some(k => k.toUpperCase() === name && out[k] !== undefined);
  const get = (name) => {
    const key = Object.keys(out).find(k => k.toUpperCase() === name);
    return key !== undefined ? out[key] : undefined;
  };
  for (const [newName, oldName] of Object.entries(LEGACY_BOOT_ENV_MAP)) {
    const val = get(newName);
    if (val !== undefined && !has(oldName)) out[oldName] = val;
  }
  if (includeData) {
    const val = get('PLEIAD_DATA');
    if (val !== undefined && !has('AGENT_HOST_DATA')) out.AGENT_HOST_DATA = val;
  }
  return out;
}

/** 子の環境から画面のトークン（新旧両方の名前）を抜く（大文字小文字を区別しない）。受け取った env を書き換えて返す */
const SECRET_ENV_NAMES = new Set(['PLEIAD_TOKEN', 'AGENT_HOST_TOKEN']);
export function stripSecretsEnv(env) {
  if (!env || typeof env !== 'object') return env;
  for (const key of Object.keys(env)) {
    if (SECRET_ENV_NAMES.has(key.toUpperCase())) delete env[key];
  }
  return env;
}

// ---- 2. MCP のサーバー名・ツール名（ply_* → pleiad_*） ---------------------------------------------------

/** 旧 MCP サーバー名 → 新 MCP サーバー名 */
export const LEGACY_SERVER_NAMES = Object.freeze({
  ply_computer: 'pleiad_computer',
  ply_browser: 'pleiad_browser',
  ply_control: 'pleiad_control',
  ply_shell: 'pleiad_shell',
  ply_agents: 'pleiad_agents',
  ply_context: 'pleiad_context',
});

/** 旧 MCP ツール名（ply_agents）→ 新 MCP ツール名（pleiad_agents） */
export const LEGACY_TOOL_NAMES = Object.freeze({
  ply_delegate: 'pleiad_delegate',
  ply_task_status: 'pleiad_task_status',
  ply_task_wait: 'pleiad_task_wait',
  ply_task_send: 'pleiad_task_send',
  ply_task_cancel: 'pleiad_task_cancel',
  ply_task_list: 'pleiad_task_list',
  ply_usage: 'pleiad_usage',
});

/** 予約する MCP サーバー名（新旧両方。core/pleiad-mcp.mjs・core/mcp-config.mjs で共通に使う） */
export const RESERVED_MCP_NAMES = Object.freeze([
  '__proto__', 'constructor', 'prototype', 'host',
  'ply', 'ply_context', 'ply_agents', 'ply_computer', 'ply_browser', 'ply_control', 'ply_shell',
  'pleiad', 'pleiad_context', 'pleiad_agents', 'pleiad_computer', 'pleiad_browser', 'pleiad_control', 'pleiad_shell',
]);

/** MCP tools/call の入口で旧ツール名を新名へ解決する（S1/S2。更新をまたいで生きている子向け） */
export function resolveLegacyToolName(name) {
  if (typeof name !== 'string') return name;
  if (Object.hasOwn(LEGACY_TOOL_NAMES, name)) return LEGACY_TOOL_NAMES[name];
  if (name.startsWith('ply_computer_')) return 'pleiad_computer_' + name.slice('ply_computer_'.length);
  if (name.startsWith('ply_control_')) return 'pleiad_control_' + name.slice('ply_control_'.length);
  return name;
}

/**
 * 古い履歴・イベント・表示に残る旧 MCP ツール名を新しい形へそろえる（normalizer。S3 の後も表示用に残す）。
 * - mcp__ply_<server>__<tool> → mcp__pleiad_<server>__<tool'>
 * - mcp_ply_<server>_<tool> → mcp_pleiad_<server>_<tool'>
 * - ply_delegate / ply_task_* / ply_usage → pleiad_*
 * - ply_<server>（承認カードの toolName など）→ pleiad_<server>
 */
export function normalizeLegacyToolName(name) {
  if (typeof name !== 'string' || !name) return name;
  const claude = /^mcp__(ply_(?:computer|browser|control|shell|agents|context))__(.+)$/.exec(name);
  if (claude) return `mcp__${LEGACY_SERVER_NAMES[claude[1]]}__${resolveLegacyToolName(claude[2])}`;
  const agy = /^mcp_(ply_(?:computer|browser|control|shell|agents|context))_(.+)$/.exec(name);
  if (agy) return `mcp_${LEGACY_SERVER_NAMES[agy[1]]}_${resolveLegacyToolName(agy[2])}`;
  if (Object.hasOwn(LEGACY_TOOL_NAMES, name)) return LEGACY_TOOL_NAMES[name];
  if (Object.hasOwn(LEGACY_SERVER_NAMES, name)) return LEGACY_SERVER_NAMES[name];
  return name;
}

// ---- 3. 保存された値（'ply' ↔ 'pleiad'）・ID・Cookie・localStorage -----------------------------------------

/** 保存された値で Pleiad を指すか（S1/S2 の読み取りで新旧両方を認める） */
export const isPleiadValue = (value) => value === 'ply' || value === 'pleiad';

/** S2 以降で 'ply' を 'pleiad' へ読み替える preprocess 用の関数 */
export const readLegacyValue = (value) => (value === 'ply' ? 'pleiad' : value);

/** S1（書くのは旧の形 'ply' のまま）の zod preprocess 用: 新名 'pleiad' も受け付けて 'ply' にそろえる */
export const acceptOwnerValueS1 = (value) => (value === 'pleiad' ? 'ply' : value);

/** タスク ID（新旧両方） */
export const TASK_ID_RE = /^(?:pleiad|ply)-task-[0-9a-f-]{36}$/;
export const isTaskId = (id) => typeof id === 'string' && TASK_ID_RE.test(id);

/** worktree ID（新旧両方） */
export const WORKTREE_ID_RE = /^(?:pleiad|ply)-[0-9a-f]{4,12}$/;
export const isWorktreeId = (id) => typeof id === 'string' && WORKTREE_ID_RE.test(id);

/** シェル実行の runId（新旧両方） */
export const SHELL_RUN_ID_RE = /^(?:pleiad|ply)-[0-9a-f-]{36}$/;
export const isShellRunId = (id) => typeof id === 'string' && SHELL_RUN_ID_RE.test(id);

/** 旧形式の ID か（ply-task- / ply-<hex> / ply-<uuid>） */
export const isLegacyId = (id) => typeof id === 'string' && (
  /^ply-task-[0-9a-f-]{36}$/.test(id) ||
  /^ply-[0-9a-f]{4,12}$/.test(id) ||
  /^ply-[0-9a-f-]{36}$/.test(id)
);

/** 本体の認証 Cookie（新名・旧名） */
export const MAIN_COOKIE_NAME = 'pleiad_token';
export const LEGACY_MAIN_COOKIE_NAME = 'agent_host_token';

/** 起動出力の URL 行（新旧両方の接頭辞を受ける正規表現） */
export const STARTUP_URL_RE = /(?:agent-host|pleiad)\s+http:\/\/[^:]+:(\d+)\//;

/** localStorage / sessionStorage の旧キー → 新キー（S1 で 1 回写し、旧キーはダウングレード用に S3 まで残す） */
export const LEGACY_STORAGE_KEYS = Object.freeze({
  'agent-host-bot-view': 'pleiad-bot-view',
  'agent-host-channel-drafts': 'pleiad-channel-drafts',
  'agent-host-current': 'pleiad-current',
  'agent-host-current-title': 'pleiad-current-title',
  'agent-host-drafts-v1': 'pleiad-drafts-v1',
  'agent-host-emoji-recent': 'pleiad-emoji-recent',
  'agent-host-lang': 'pleiad-lang',
  'agent-host-lang-source': 'pleiad-lang-source',
  'agent-host-read-completions': 'pleiad-read-completions',
  'agent-host-side': 'pleiad-side',
  'agent-host-side-recent': 'pleiad-side-recent',
  'agent-host-side-routines-open': 'pleiad-side-routines-open',
  'agent-host-side-tab': 'pleiad-side-tab',
  'agent-host-sidebar': 'pleiad-sidebar',
  'agent-host-sidebar-width': 'pleiad-sidebar-width',
  'agent-host-theme': 'pleiad-theme',
  'agent-host-view': 'pleiad-view',
  'agent-host-work-list': 'pleiad-work-list',
  'ply-context-tab': 'pleiad-context-tab',
  'ply-update-interrupts-dismissed': 'pleiad-update-interrupts-dismissed',
  'ply-version-reload': 'pleiad-version-reload',
  'ply-voice-debug': 'pleiad-voice-debug',
});

/** 利用者の指示・Skill ファイルから旧 MCP 名（ply_*）を検出する正規表現（context-scan 用） */
export const LEGACY_USER_FILE_PLY_RE = /\b(?:mcp__ply_(?:computer|browser|control|shell|agents|context)__[a-zA-Z0-9_]+|mcp_ply_(?:computer|browser|control|shell|agents|context)_[a-zA-Z0-9_]+|ply_(?:computer|browser|control|shell|agents|context|delegate|task_(?:status|wait|send|cancel|list)|usage)\b)/g;

/** テキスト中にある旧 MCP 名の一覧（重複なし・順不同→ソート済み）を返す */
export function findLegacyPlyRefs(text) {
  if (typeof text !== 'string' || !text.includes('ply_')) return [];
  const found = new Set();
  for (const m of text.matchAll(LEGACY_USER_FILE_PLY_RE)) found.add(m[0]);
  return [...found].sort();
}
