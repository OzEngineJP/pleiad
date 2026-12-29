export { carryConnections, carryQuota, createUsageSource } from './usage-source.mjs';
import { fmt, has, t } from './i18n.mjs';
import { STALE_MS } from './usage-timing.mjs';

export const isStaleUsage = (at, now = Date.now()) => at != null && now - new Date(at).getTime() > STALE_MS;

export const connectionName = provider => ({ 'opencode-go': 'Go', openai: 'ChatGPT', 'github-copilot': 'GitHub Copilot' })[provider] ?? '';
export const connectionOf = (row, model = '') => row?.connections?.find(c => c.provider === String(model).split('/')[0])
  ?? (!model ? row?.connections?.[0] : null);
export const connectionLabel = w => {
  const prefix = connectionName(w?.provider);
  return prefix && w.label.startsWith(prefix + ' ') ? w.label.slice(prefix.length + 1) : w.label;
};
const format = n => n == null ? t('usage.unknown') : fmt.number(n, { maximumFractionDigits: 1 });
/** リセット時刻を過ぎた枠。使用率は今の値ではない（更新待ち） */
export const isExpired = (window, now = Date.now()) => Boolean(window.resetsAt) && new Date(window.resetsAt).getTime() <= now;
/** 行ごとの待ち時間を優先し、読まなかったアカウントを取得中に見せない。 */
export function quotaFetchState(row, request = {}, now = Date.now()) {
  if (request.pending && request.force) return 'pending';
  if (request.failed) return 'failed';
  if (row?.fetchState === 'pending') return 'pending';
  if (row?.retryAt > now) return 'retry-wait';
  if (request.pending) return 'pending';
  if (request.failed || row?.reason || row?.fetchState === 'failed') return 'failed';
  return 'idle';
}
export const expiredText = (row, request) => {
  const state = quotaFetchState(row, request);
  return state === 'pending' ? t('usage.refreshing') : state === 'failed' || row?.reason ? t('usage.refreshFailed') : t('usage.retryWait');
};
export function quotaText(window, now = Date.now()) {
  return isExpired(window, now) ? '—'
    : window.usedPercent == null ? t('usage.percentUnknown')
    : t('usage.percent', { used: format(window.usedPercent), remaining: format(window.remainingPercent) });
}
/** 枠の名前から、末尾の括弧書き（「週次（7日間）」の「（7日間）」）を外す */
export const windowName = label => String(label).replace(/\s*[（(][^（）()]*[）)]\s*$/, '') || String(label);
/** 12345 → 12k、1000000 → 1M、1500000 → 1.5M */
export const compactNumber = value => (value >= 1e6 ? `${Math.round(value / 1e5) / 10}M` : `${Math.round(value / 1000)}k`);
/** 解除の見込み・枠が戻る時刻・いつの値か。今から 24 時間より離れていれば日付を付ける */
export const heldTime = (until, now = Date.now()) => Math.abs(new Date(until).getTime() - now) < 24 * 3600_000 ? fmt.time(until)
  : fmt.dateTime(until, { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' });
/**
 * 止まっている枠の名前（モデル・アカウント）。アカウントは quota.accounts の名前で引く（引けなければ出さない）。
 * アカウント全体の枠（window があり model が無い）の上限は、どのモデルでも止まっている
 */
export function heldSlotName(slot, quota) {
  const account = slot.account ? (quota?.accounts ?? []).find(a => a.accountId === slot.account)?.label : null;
  return [slot.model || (slot.window ? t('usage.held.allModels') : t('usage.held.defaultModel')), account].filter(Boolean).join(' · ');
}
/** 止まった枠の名前（Claude の five_hour など）。訳の無い名前（Codex の枠の名前）はそのまま */
// i18n-dynamic: usage.held.windows.
export const heldWindowName = window => has(`usage.held.windows.${window}`) ? t(`usage.held.windows.${window}`) : String(window);
/** 解除の時刻が分からないまま、振り分けが一定の間だけ外している枠（until は解除の見込みではない） */
export const heldGuess = slot => slot.reason === 'recently_limited' && !slot.resetsAt;
/**
 * 上限で今止まっている枠の一行（providerUsage の held。Issue #111）。until が過ぎたものは出さない。
 * 短い間隔の上限は日次・週次の枠が 0% でも止まっていることがあるので、枠の表とは別に出す。
 * 5 時間・週の枠（window）で止まったものは、その枠の上限として出す（短い間隔の上限とは言わない）
 */
export function heldTexts(held, quota, now = Date.now()) {
  return (Array.isArray(held) ? held : [])
    .filter(s => !s.until || new Date(s.until).getTime() > now)
    .map(s => {
      const slot = heldSlotName(s, quota);
      if (!s.until) return t('usage.held.open', { slot });
      const time = heldTime(s.until, now);
      if (s.window) return t('usage.held.window', { slot, window: heldWindowName(s.window), time });
      return heldGuess(s) ? t('usage.held.unknown', { slot, time }) : t('usage.held.until', { slot, time });
    });
}
