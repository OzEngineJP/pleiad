// GitHub Copilot の使用枠。Copilot CLI 自身が読むアカウントの口（GET api.github.com/copilot_internal/user の
// quota_snapshots）を、CLI と同じ場所のトークンで読む（COPILOT_GITHUB_TOKEN → GH_TOKEN → GITHUB_TOKEN → gh CLI のログイン）。
// ACP には口座の枠が流れない（/usage はそのセッションの分だけ。session.quota.get は未公開）ので、ここが唯一の読み口。
// トークンは返さず、ログにも残さない。`copilot login` の保存したログイン（鍵束・config.json）のトークンは読まない:
// ユーザー名だけ config.json から見て、gh CLI のユーザーと同じときだけ gh のトークンで読み、違う・確かめられないときは枠を出さない。
// 追加した会話アカウント（copilot-accounts.mjs）は別で、Pleiad 自身が置き場の config.json にトークンを置かせているので、そのトークンで読む（readCopilotAccountUsage）。
import fs from 'node:fs/promises';
import path from 'node:path';
import { runGh } from '../git-prs.mjs';
import { copilotHome } from './copilot-internal.mjs';
import { usageWindow } from '../usage.mjs';
import { t } from '../i18n.mjs';

const COPILOT_USER_URL = 'https://api.github.com/copilot_internal/user';
const API_VERSION = '2025-04-01';
const TIMEOUT_MS = 15_000;
/** CLI が見る環境変数の順（`copilot help environment`） */
export const COPILOT_TOKEN_ENV = Object.freeze(['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN']);
/** Copilot CLI の消費が数えられる枠（補完 completions は CLI では使わない） */
const CLI_KEYS = Object.freeze(['premium_interactions', 'chat']);
const ALL_KEYS = Object.freeze(['premium_interactions', 'premium_models', 'chat', 'completions']);

const nonnegative = n => typeof n === 'number' && Number.isFinite(n) && n >= 0;

/**
 * copilot_internal/user の応答 → 使用枠。上限の無い枠（unlimited・entitlement -1）と、枠の無い契約（has_quota: false・entitlement 0）は出さない
 * （出すと「使い切り」に見える）。keys は読む枠、provider は枠に付ける提供元（振り分けが提供元でモデルを絞るので、Copilot 自身は付けない）
 */
export function copilotQuota(data, { keys = ALL_KEYS, provider = 'github-copilot' } = {}) {
  const labels = {
    premium_interactions: t('opencode.usage.copilotPremiumRequests'), premium_models: t('opencode.usage.copilotPremiumModels'),
    chat: t('opencode.usage.copilotChat'), completions: t('opencode.usage.copilotCompletions'),
  };
  const windows = keys.flatMap(key => {
    const s = data?.quota_snapshots?.[key];
    if (!s || s.unlimited === true || s.entitlement === -1 || s.has_quota === false || s.entitlement === 0) return [];
    const remaining = nonnegative(s.percent_remaining) && s.percent_remaining <= 100 ? s.percent_remaining
      : nonnegative(s.remaining) && nonnegative(s.entitlement) && s.entitlement > 0 ? Math.min(100, s.remaining / s.entitlement * 100) : null;
    if (remaining == null) return [];
    const reset = s.reset_date ?? s.quota_reset_at ?? data.quota_reset_date_utc ?? data.quota_reset_date;
    return [{ ...usageWindow(labels[key], 100 - remaining, reset, null), ...(provider ? { provider } : {}) }];
  });
  return { plan: typeof data?.copilot_plan === 'string' ? data.copilot_plan : null, windows, message: windows.length ? null : t('opencode.usage.copilotUnavailable') };
}

/** CLI が使うトークン。環境変数 → gh CLI のログイン。無ければ null（値は呼び出し側の中だけで使う） */
export async function copilotToken({ env = process.env, gh = runGh } = {}) {
  for (const name of COPILOT_TOKEN_ENV) { if (typeof env[name] === 'string' && env[name].trim()) return env[name].trim(); }
  try {
    const out = String(await gh(['auth', 'token', '--hostname', 'github.com'], { env })).trim();
    return out || null;
  } catch { return null; }
}

const GITHUB_HOST = 'github.com';
const hostOf = v => String(v ?? '').replace(/^https?:\/\//, '').replace(/\/.*$/, '').toLowerCase();

/**
 * `copilot login` が config.json に残したログインのユーザー名だけを読む（トークンの値は読まない・返さない）。
 * 形は CLI 1.0.129 の設定キー（lastLoggedInUser・loggedInUsers: {host, login}、鍵束を使わないときの copilotTokens・authTokens）に合わせ、
 * 実機で保存形式を確かめられた訳ではないので、user 名が取れない形でも「保存したログインがある」ことだけは取りこぼさない。
 * @returns {Promise<{ present: boolean, login: string|null }>} login は CLI が今使うユーザー（確かめられなければ null）
 */
export async function storedCopilotLogin({ env = process.env, readConfig = defaultReadConfig } = {}) {
  let text = null;
  try { text = await readConfig(env); } catch { return { present: false, login: null }; }
  if (typeof text !== 'string' || !text.trim()) return { present: false, login: null };
  let data;
  try { data = JSON.parse(text.replace(/^\s*\/\/.*$/gm, '')); } catch { return { present: false, login: null }; }
  if (!data || typeof data !== 'object') return { present: false, login: null };
  const onGithub = u => u && typeof u === 'object' && typeof u.login === 'string' && u.login && (!u.host || hostOf(u.host) === GITHUB_HOST);
  const users = (Array.isArray(data.loggedInUsers) ? data.loggedInUsers : []).filter(onGithub);
  const last = onGithub(data.lastLoggedInUser) ? data.lastLoggedInUser : null;
  const keyed = ['copilotTokens', 'authTokens'].some(k => data[k] && typeof data[k] === 'object' && Object.keys(data[k]).length > 0);
  const present = Boolean(last) || (Array.isArray(data.loggedInUsers) && data.loggedInUsers.length > 0) || (data.lastLoggedInUser != null && data.lastLoggedInUser !== false) || keyed;
  const login = last ? last.login : users.length === 1 ? users[0].login : null;
  return { present, login };
}

const defaultReadConfig = env => fs.readFile(path.join(copilotHome(env), 'config.json'), 'utf8');

/**
 * CLI と同じ順で、使うトークンを決める: 環境変数 → `copilot login` の保存したログイン → gh CLI。
 * 保存したログインは鍵束や config.json の中なので読まず、あるときは gh CLI のユーザーと同じ人のときだけ gh のトークンで読む
 * （違う人の枠を Copilot の枠として出さない）。同じと確かめられなければ { mismatch: true }。
 * @returns {Promise<{ token: string|null, mismatch?: boolean }>}
 */
export async function resolveCopilotToken({ env = process.env, gh = runGh, readConfig } = {}) {
  for (const name of COPILOT_TOKEN_ENV) { if (typeof env[name] === 'string' && env[name].trim()) return { token: env[name].trim() }; }
  const stored = await storedCopilotLogin({ env, readConfig });
  if (stored.present) {
    let ghUser = null;
    try { ghUser = String(await gh(['api', 'user', '--jq', '.login'], { env })).trim(); } catch {}
    if (!stored.login || !ghUser || stored.login.toLowerCase() !== ghUser.toLowerCase()) return { token: null, mismatch: true };
  }
  return { token: await copilotToken({ env, gh }) };
}

async function getUser(token, signal) {
  const res = await fetch(COPILOT_USER_URL, {
    signal, redirect: 'error',
    headers: { authorization: `token ${token}`, 'X-GitHub-Api-Version': API_VERSION, 'User-Agent': 'Pleiad', accept: 'application/json' },
  });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  return res.json();
}

/** トークンで枠を読んで使用枠の行にする。拒否された（401）は reason: 'no-login'。そのほかの失敗は reason と文だけ（枠は空） */
async function quotaOf(token, { fetcher, timeoutMs, noLoginMessage }) {
  const signedOut = () => ({ windows: [], checkedAt: null, reason: 'no-login', message: noLoginMessage });
  let data;
  try { data = await fetcher(token, AbortSignal.timeout(timeoutMs)); }
  catch (error) {
    if (error?.status === 401) return signedOut();
    const reason = error?.status === 429 ? 'rate-limited' : error?.name === 'TimeoutError' ? 'timeout' : 'error';
    return { windows: [], checkedAt: null, reason, message: t('copilot.usageFetchFailed') };
  }
  const quota = copilotQuota(data, { keys: CLI_KEYS, provider: null });
  return { ...quota, message: quota.windows.length ? null : t('copilot.usageUnavailable'), checkedAt: quota.windows.length ? Date.now() : null };
}

/**
 * Copilot の使用枠を読む。トークンが無い・拒否された（401）は reason: 'no-login'。そのほかの失敗は reason と文だけ（枠は空）。
 * fetcher(token, signal) と token の読み手は試験で差し替える
 */
export async function readCopilotUsage({ env = process.env, fetcher = getUser, gh = runGh, timeoutMs = TIMEOUT_MS, readConfig } = {}) {
  const noLoginMessage = t('copilot.usageNoCredentials');
  const { token, mismatch } = await resolveCopilotToken({ env, gh, readConfig });
  if (mismatch) return { windows: [], checkedAt: null, reason: 'error', message: t('copilot.usageAccountMismatch') };
  if (!token) return { windows: [], checkedAt: null, reason: 'no-login', message: noLoginMessage };
  return quotaOf(token, { fetcher, timeoutMs, noLoginMessage });
}

/**
 * 追加した会話アカウントのトークン。アカウントの置き場の config.json（copilot-accounts.mjs の credentialOf が取り出した形）の
 * authTokens（キーは `<host>:<login>`）から、github.com の分を選ぶ: ログインの記録がない場合だけ、唯一の候補を使う。
 * 決められなければ null（別のユーザーのトークンで代わりに読まない）
 */
function accountCopilotToken(config) {
  const tokens = config?.authTokens;
  if (!tokens || typeof tokens !== 'object' || Array.isArray(tokens)) return null;
  const rows = Object.entries(tokens).filter(([key, v]) => typeof v?.token === 'string' && v.token.trim() && hostOf(key.replace(/:[^:/]*$/, '')) === GITHUB_HOST)
    .map(([key, v]) => ({ login: key.slice(key.lastIndexOf(':') + 1), token: v.token.trim() }));
  const users = Array.isArray(config.loggedInUsers) ? config.loggedInUsers : [];
  const last = config.lastLoggedInUser ?? users[0];
  if (config.lastLoggedInUser == null && users.length > 1) return null;
  if (last == null && !users.length) return rows.length === 1 ? rows[0].token : null;
  if (!last?.login || typeof last.login !== 'string' || (last.host && hostOf(last.host) !== GITHUB_HOST)) return null;
  const matches = rows.filter(r => r.login.toLowerCase() === last.login.toLowerCase());
  return matches.length === 1 ? matches[0].token : null;
}

/**
 * 追加した会話アカウントの使用枠を、そのアカウントの置き場（COPILOT_HOME）のトークンで読む。環境変数・gh・本人のログインは使わない
 * （どのトークンも決められないときは「読めない」を理由つきで返し、別の人の枠で埋めない）。config は readCopilotCredential の config
 */
export async function readCopilotAccountUsage(config, { fetcher = getUser, timeoutMs = TIMEOUT_MS } = {}) {
  const noLoginMessage = t('copilot.usageAccountNoCredentials');
  const token = accountCopilotToken(config);
  if (!token) return { windows: [], checkedAt: null, reason: 'no-login', message: noLoginMessage };
  return quotaOf(token, { fetcher, timeoutMs, noLoginMessage });
}
