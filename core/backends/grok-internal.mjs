// Grok Build（`grok`）の内部呼出し（題・次の発言の候補・bot の心拍・記憶の整理。core/internal-call.mjs。Issue #180）の置き場と設定。
//
// **grok には履歴を残さない旗が無い**（`grok --help`・`grok agent --help`・`~/.grok/docs/user-guide/17-sessions.md` の 1.0.62 に
// no-history・ephemeral の旗は無い。2026-12-05 に確認）。TUI・headless（`-p`）・ACP（`grok agent stdio`）のどれも、
// `$GROK_HOME/sessions/<encoded-cwd>/<session-id>/` に会話を保存する。
// そこで **呼出しごとに使い捨てのホーム（USERPROFILE・HOME・GROK_HOME）と空の作業場所を作る**。
// Grok が書く会話・索引・メモリはすべて使い捨ての場所に入り、利用者の `~/.grok` には成功・失敗・中断・強制終了のどれでも何も残らない
// （実機 1.0.62 で前後を比較して確認。2026-12-05）。
//
// 認証の保護: `auth.json` は写しから `refresh_token` を外して渡す。使い捨ての `GROK_HOME` 側で OAuth のリフレッシュトークンが
// 回転・失効し、利用者の本物の `~/.grok/auth.json` のログインが切れる事故を構造的に防ぐ。アクセストークンが期限切れ（または期限間近）の
// ときだけ、本物の `GROK_HOME` で `grok models`（セッションを作らない）を 1 回走らせて安全に更新してから写す。
//
// 道具・フック・MCP・メモリは全停止: `--agent-profile` に全内蔵ツールを `disallowedTools` で外したプロファイルを渡し
// （実機 1.0.62 の `tool_definitions.json` が `[]` になることを確認）、`config.toml` と環境変数で memory・subagents・relay・leader・
// managed_mcps・compat（Claude/Codex/Cursor の hooks/mcps/rules/skills/agents）・telemetry・trace_upload を止め、
// 権限の規則でも全種を deny にし、ACP の確認要求（session/request_permission）もすべて拒否する。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { acpPromptUsage, allocateInternalHome, removeHome, sweepInternal as sweepHomes } from './internal-home.mjs';

export { acpPromptUsage as promptUsage, removeHome };

/** 使い捨ての場所の親。AGENT_HOST_GROK_INTERNAL_HOME があればそこ（試験が自分の一時の置き場へ向ける） */
export const internalRoot = () => process.env.AGENT_HOST_GROK_INTERNAL_HOME || path.join(os.tmpdir(), 'pleiad-grok-internal');

/** 前の Pleiad が残した使い捨ての場所を消す（名前の pid が生きていないものだけ） */
export const sweepInternal = (root = internalRoot()) => sweepHomes(root);

/** トークン期限切れの猶予（ms）。この時間以内に切れる OAuth トークンは、写す前に本物側で安全に更新する */
const REFRESH_MARGIN_MS = 5 * 60_000;

/**
 * Grok 1.0.62 の内蔵ツール（ID と表示名の両方）。`--agent-profile` の `disallowedTools` に渡すと
 * `tool_definitions.json` が完全に `[]` になる（実機 1.0.62 で確認）。
 */
export const GROK_INTERNAL_DISALLOWED_TOOLS = Object.freeze([
  'run_terminal_cmd', 'run_terminal_command', 'read_file', 'write', 'search_replace', 'list_dir', 'grep', 'glob', 'delete',
  'kill_task', 'kill_command_or_subagent', 'todo_write', 'get_task_output', 'get_command_or_subagent_output',
  'wait_tasks', 'wait_commands_or_subagents', 'scheduler_create', 'scheduler_delete', 'scheduler_list',
  'monitor', 'search_tool', 'use_tool', 'update_goal', 'create_goal', 'image_gen', 'image_edit',
  'image_to_video', 'reference_to_video', 'video_gen', 'enter_plan_mode', 'exit_plan_mode',
  'web_search', 'web_fetch', 'task', 'spawn_subagent', 'Agent', 'lsp', 'ask_user_question', 'workflow',
]);

const PROFILE_MD = [
  '---',
  'name: ply-internal',
  'description: "internal"',
  'mcpInheritance: none',
  'disallowedTools:',
  ...GROK_INTERNAL_DISALLOWED_TOOLS.map((tool) => `  - ${tool}`),
  '---',
  'Answer the request directly in plain text. Do not use any tools.',
  '',
].join('\n');

const BASE_CONFIG_TOML = [
  'disable_web_search = true',
  '[cli]',
  'auto_update = false',
  'use_leader = false',
  'session_registry = false',
  '[memory]',
  'enabled = false',
  '[memory_v2]',
  'enabled = false',
  '[relay]',
  'enabled = false',
  '[subagents]',
  'enabled = false',
  '[workflows]',
  'enabled = false',
  '[goal]',
  'enabled = false',
  '[managed_mcps]',
  'enabled = false',
  'gateway_tools_enabled = false',
  '[features]',
  'telemetry = "off"',
  'backend_tools = false',
  'web_fetch = false',
  'lsp_tools = false',
  'ask_user_question = false',
  'write_file = false',
  'image_gen = false',
  'video_gen = false',
  'session_recap = false',
  'turn_summary = false',
  'title_refresh = false',
  'remote_fetch = false',
  'managed_config = false',
  '[telemetry]',
  'trace_upload = false',
  '[compat.claude]',
  'agents = false',
  'hooks = false',
  'mcps = false',
  'rules = false',
  'skills = false',
  '[compat.codex]',
  'hooks = false',
  'skills = false',
  '[compat.cursor]',
  'agents = false',
  'hooks = false',
  'mcps = false',
  'rules = false',
  'skills = false',
  '[permission]',
  'deny = ["Bash", "Edit", "Write", "Read", "Grep", "WebFetch", "MCPTool"]',
  '',
].join('\n');

function compatConfigSection(endpoint) {
  const model = endpoint.roles.main;
  const quote = (value) => JSON.stringify(String(value));
  return [
    '[endpoints]',
    `models_base_url = ${quote(endpoint.baseUrl)}`,
    '[models]',
    `default = ${quote(model)}`,
    `[model.${quote(model)}]`,
    `model = ${quote(model)}`,
    `base_url = ${quote(endpoint.baseUrl)}`,
    'env_key = "XAI_API_KEY"',
    '',
  ].join('\n');
}

/** auth.json の写しから refresh_token を除く（使い捨て側で OAuth リフレッシュトークンを回転・消費させない） */
export function stripRefreshTokens(auth) {
  if (!auth || typeof auth !== 'object' || Array.isArray(auth)) return null;
  return Object.fromEntries(Object.entries(auth).map(([key, value]) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return [key, value];
    const { refresh_token: _ignored, ...rest } = value;
    return [key, rest];
  }));
}

/** 期限付き OAuth 資格情報がすべて期限切れ（または REFRESH_MARGIN_MS 以内）か */
export function authNeedsRefresh(auth, now = Date.now()) {
  if (!auth || typeof auth !== 'object' || Array.isArray(auth)) return false;
  const entries = Object.values(auth).filter((v) => v && typeof v === 'object' && !Array.isArray(v));
  const withRefresh = entries.filter((v) => typeof v.refresh_token === 'string' && v.refresh_token);
  if (!withRefresh.length) return false;
  const timed = withRefresh.filter((v) => typeof v.expires_at === 'string' && Number.isFinite(Date.parse(v.expires_at)));
  if (!timed.length) return false;
  return timed.every((v) => Date.parse(v.expires_at) <= now + REFRESH_MARGIN_MS);
}

async function readAuthJson(file) {
  let raw;
  try { raw = await fs.promises.readFile(file, 'utf8'); } catch { return null; }
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Object.keys(parsed).length ? parsed : null;
  } catch { return null; }
}

/**
 * Grok 内部呼出し 1 回分の使い捨てホームを作る。
 * @returns {Promise<{ home: string, work: string, grokDir: string, profilePath: string, args: string[], env: Record<string, string> }>}
 */
export async function prepareGrokInternalHome({ sourceHome, endpoint = null, baseEnv = process.env, root = internalRoot(), refreshAuth = null } = {}) {
  const home = allocateInternalHome(root);
  const work = path.join(home, 'work');
  const grokDir = path.join(home, '.grok');
  const profilePath = path.join(home, 'profile.md');
  try {
    await fs.promises.mkdir(work, { recursive: true, mode: 0o700 });
    await fs.promises.mkdir(grokDir, { recursive: true, mode: 0o700 });
    await fs.promises.writeFile(profilePath, PROFILE_MD, { encoding: 'utf8', mode: 0o600 });
    const configToml = endpoint ? `${BASE_CONFIG_TOML}${compatConfigSection(endpoint)}` : BASE_CONFIG_TOML;
    await fs.promises.writeFile(path.join(grokDir, 'config.toml'), configToml, { encoding: 'utf8', mode: 0o600 });
    if (!endpoint && sourceHome) {
      const authFile = path.join(sourceHome, 'auth.json');
      let auth = await readAuthJson(authFile);
      if (auth && authNeedsRefresh(auth) && typeof refreshAuth === 'function') {
        await refreshAuth().catch(() => {});
        auth = (await readAuthJson(authFile)) ?? auth;
      }
      if (auth) {
        const stripped = stripRefreshTokens(auth);
        if (stripped) await fs.promises.writeFile(path.join(grokDir, 'auth.json'), JSON.stringify(stripped), { encoding: 'utf8', mode: 0o600 });
      }
    }
    const env = {
      ...baseEnv,
      USERPROFILE: home,
      HOME: home,
      GROK_HOME: grokDir,
      GROK_MEMORY: '0',
      GROK_SUBAGENTS: '0',
      GROK_DISABLE_AUTOUPDATER: '1',
      GROK_MANAGED_MCPS_ENABLED: '0',
      GROK_BACKEND_SEARCH: '0',
      GROK_WEB_FETCH: '0',
      GROK_WORKFLOWS: '0',
      GROK_GOAL: '0',
    };
    delete env.AGENT_HOST_GROK_HOME;
    if (endpoint) {
      env.GROK_MODELS_BASE_URL = endpoint.baseUrl;
      env.GROK_MODELS_LIST_URL = `${endpoint.baseUrl.replace(/\/+$/, '')}/models`;
      env.XAI_API_KEY = endpoint.key || 'no-key';
    }
    return { home, work, grokDir, profilePath, args: ['--no-leader', '--agent-profile', profilePath], env };
  } catch (error) {
    await removeHome(home);
    throw error;
  }
}

/** 軽い用（題・候補・心拍）で段の指定が無いときに選ぶ段。選んだモデルが low を持っていれば low、無ければ null */
export function lightEffort(init, modelId = '') {
  const state = init?._meta?.modelState;
  const available = Array.isArray(state?.availableModels) ? state.availableModels : [];
  const picked = available.find((m) => m?.modelId === (modelId || state?.currentModelId)) ?? available[0];
  const efforts = (picked?._meta?.reasoningEfforts ?? []).map((e) => e?.value ?? e?.id);
  return efforts.includes('low') ? 'low' : null;
}
