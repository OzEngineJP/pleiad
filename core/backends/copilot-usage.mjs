// GitHub Copilot の使用枠。Copilot CLI 自身が読むアカウントの口（GET api.github.com/copilot_internal/user の
// quota_snapshots）を、CLI と同じ場所のトークンで読む（COPILOT_GITHUB_TOKEN → GH_TOKEN → GITHUB_TOKEN → gh CLI のログイン）。
// ACP には口座の枠が流れない（/usage はそのセッションの分だけ。session.quota.get は未公開）ので、ここが唯一の読み口。
// トークンは返さず、ログにも残さない。`copilot login` だけ（鍵束・config.json）のログインは、保管形式を確かめられていないので読まない。
import { runGh } from '../git-prs.mjs';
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

async function getUser(token, signal) {
  const res = await fetch(COPILOT_USER_URL, {
    signal, redirect: 'error',
    headers: { authorization: `token ${token}`, 'X-GitHub-Api-Version': API_VERSION, 'User-Agent': 'Pleiad', accept: 'application/json' },
  });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  return res.json();
}

/**
 * Copilot の使用枠を読む。トークンが無い・拒否された（401）は reason: 'no-login'。そのほかの失敗は reason と文だけ（枠は空）。
 * fetcher(token, signal) と token の読み手は試験で差し替える
 */
export async function readCopilotUsage({ env = process.env, fetcher = getUser, gh = runGh, timeoutMs = TIMEOUT_MS } = {}) {
  const signedOut = () => ({ windows: [], checkedAt: null, reason: 'no-login', message: t('copilot.usageNoCredentials') });
  const token = await copilotToken({ env, gh });
  if (!token) return signedOut();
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
