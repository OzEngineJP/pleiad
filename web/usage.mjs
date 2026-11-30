import { createUsageSource } from './usage-source.mjs';
export { carryConnections, carryQuota, createUsageSource } from './usage-source.mjs';
import { el } from './dom.mjs';
import { fmt, has, t } from './i18n.mjs';
import { REFRESH_MS, STALE_MS } from './usage-timing.mjs';

export const isStaleUsage = (at, now = Date.now()) => at != null && now - new Date(at).getTime() > STALE_MS;

export const connectionName = provider => ({ 'opencode-go': 'Go', openai: 'ChatGPT', 'github-copilot': 'GitHub Copilot' })[provider] ?? '';
export const connectionOf = (row, model = '') => row?.connections?.find(c => c.provider === String(model).split('/')[0])
  ?? (!model ? row?.connections?.[0] : null);
export const connectionLabel = w => {
  const prefix = connectionName(w?.provider);
  return prefix && w.label.startsWith(prefix + ' ') ? w.label.slice(prefix.length + 1) : w.label;
};
export function renderConnections(parent, row, { model = '', renderWindows, retry, showPlan = false, request = {} } = {}) {
  const selected = connectionOf(row, model), others = (row?.connections ?? []).filter(c => c !== selected);
  const paint = (target, c) => {
    const heading = el('h4', 'usage-provider', connectionName(c.provider));
    if (showPlan && c.plan) heading.append(el('small', 'usage-note', ` ${c.plan.replace(/^[a-z]/, letter => letter.toUpperCase())}`));
    target.append(heading);
    renderWindows(target, { ...c, windows: (c.windows ?? []).map(w => ({ ...w, label: connectionLabel(w) })) });
    if (c.staleSince) target.append(el('p', 'usage-note', [t('usage.checkedAt', { when: fmt.dateTime(c.checkedAt ?? c.staleSince) }), t('usage.connection.stale', { when: fmt.relative(c.staleSince) })].join(' · ')));
    const pending = request.pending && (!c.windows?.length || c.state === 'failed');
    if (pending) { const note = el('p', 'usage-note', t('usage.loading')); note.setAttribute('role', 'status'); target.append(note); }
    else if (c.state === 'no-login' || c.state === 'expired') {
      target.append(el('p', 'usage-note', c.state === 'expired' ? t('usage.connection.expired') : t('usage.connection.noLogin')));
      const help = el('details', 'usage-other');
      help.append(el('summary', null, t('usage.connection.loginHelp')), el('code', null, 'opencode auth login')); target.append(help);
    } else if (c.state === 'not-subscribed') {
      const line = el('p', 'usage-status usage-note', t('usage.connection.notSubscribed'));
      const link = el('a', null, t('usage.connection.goLink')); link.href = 'https://opencode.ai/go'; link.target = '_blank'; link.rel = 'noopener';
      line.append(link); target.append(line);
    } else if (c.state === 'failed') {
      const line = el('p', 'usage-status usage-note', t('usage.connection.failed')); line.setAttribute('role', 'status');
      const button = el('button', 'usage-retry', t('usage.connection.retry')); button.type = 'button'; button.onclick = retry; line.append(button); target.append(line);
    } else if (!c.windows?.length) target.append(el('p', 'usage-note', t('usage.connection.unavailable')));
  };
  if (selected) paint(parent, selected);
  else parent.append(el('p', 'usage-note', t('usage.connection.unavailable')));
  if (others.length) {
    const details = el('details', 'usage-other');
    details.append(el('summary', null, t('usage.connection.others', { count: others.length })));
    for (const c of others) paint(details, c);
    parent.append(details);
  }
}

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
/** 解除の見込みの時刻。24 時間より先なら日付を付ける */
export const heldTime = (until, now = Date.now()) => new Date(until).getTime() - now < 24 * 3600_000 ? fmt.time(until)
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
function renderHeld(parent, held, quota) {
  const texts = heldTexts(held, quota);
  if (!texts.length) return;
  const box = el('div', 'usage-held');
  box.setAttribute('role', 'status');
  for (const text of texts) box.append(el('p', null, text));
  box.append(el('small', 'usage-note', t('usage.held.note')));
  parent.append(box);
}
export function renderQuota(parent, quota, onUsageLogin, request, options = {}) {
  if (quota.accounts?.length) {
    for (const account of quota.accounts) {
      parent.append(el('h4', null, account.label)); renderQuota(parent, account, onUsageLogin, request, options);
    }
    return;
  }
  if (Array.isArray(quota.connections)) {
    renderConnections(parent, quota, { ...options, request, showPlan: true,
      renderWindows: (target, c) => renderQuota(target, { windows: c.windows, reason: c.state === 'failed' ? 'error' : null }, onUsageLogin, request) });
    return;
  }
  const expired = quota.windows?.some(w => isExpired(w));
  if (quota.plan) parent.append(el('p', 'usage-note', t('usage.plan', { plan: quota.plan })));
  for (const w of quota.windows ?? []) {
    const row = el('div', 'usage-window');
    row.append(el('strong', null, w.label), el('span', 'usage-value', quotaText(w)));
    if (w.usedPercent != null) {
      const meter = document.createElement('progress');
      meter.max = 100; meter.value = isExpired(w) ? 0 : Math.min(100, w.usedPercent);
      meter.setAttribute('aria-label', t('usage.meter', { label: w.label }));
      row.append(meter);
    }
    const note = el('small', 'usage-note', isExpired(w) ? expiredText(quota, request) : w.resetsAt
      ? t('usage.resetsAt', { when: fmt.dateTime(w.resetsAt) }) : t('usage.resetsUnknown'));
    if (isExpired(w)) note.setAttribute('role', 'status');
    row.append(note);
    parent.append(row);
  }
  // 読めなかった行は、サーバーが前回の値を残して staleSince（その値の時刻）を添える（core/usage.mjs の createQuotaStore）
  const stale = isStaleUsage(quota.staleSince);
  if (stale && !expired) parent.append(el('p', 'usage-note', t('usage.staleValue', { when: fmt.relative(quota.staleSince) })));
  const auth = quota.needsUsageLogin || quota.reauth || quota.reason === 'no-login';
  if (quota.message && (auth || (!expired && (quota.staleSince == null || stale)))) parent.append(el('p', 'usage-note', quota.message));
  // 登録したアカウントの使用量は、アカウントごとに「使用量の表示を認可」が済んでから読める（core/backends/claude-usage.mjs）
  if ((quota.needsUsageLogin || quota.reauth) && quota.accountId && onUsageLogin) {
    const button = el('button', 'btn', quota.needsUsageLogin ? t('accounts.authorizeUsage') : t('accounts.redoUsage'));
    button.type = 'button'; button.onclick = () => onUsageLogin(quota.accountId);
    parent.append(button);
  } else if (quota.reason === 'no-login' && options.accountLogin) {
    const button = el('button', 'btn', t('conn.login'));
    button.type = 'button'; button.onclick = () => options.accountLogin(quota.accountId ?? null);
    parent.append(button);
  }
}
function renderLocal(parent, local) {
  parent.append(el('h4', null, t('usage.local.title')));
  if (local.error) { parent.append(el('p', 'usage-note', local.error)); return; }
  const table = el('table', 'usage-table');
  const heading = el('tr');
  for (const label of [t('usage.local.period'), t('usage.local.input'), t('usage.local.output'), t('usage.local.cost')]) heading.append(el('th', null, label));
  const head = el('thead'); head.append(heading); table.append(head);
  const body = el('tbody');
  for (const [label, total] of [[t('usage.local.fiveHour'), local.fiveHour], [t('usage.local.sevenDay'), local.sevenDay]]) {
    const row = el('tr'); row.append(el('th', null, label));
    for (const key of ['inputTokens', 'outputTokens', 'costUsd']) {
      const metric = total[key];
      const value = !total.turns ? t('usage.local.none') : metric.value == null ? t('usage.unknown')
        : key === 'costUsd' ? `$${metric.value.toFixed(4)}` : format(metric.value);
      const cell = el('td', null, value + (metric.measured > 0 && metric.measured < total.turns ? t('usage.local.partial') : ''));
      cell.title = t('usage.local.measured', { count: total.turns, measured: metric.measured });
      row.append(cell);
    }
    body.append(row);
  }
  table.append(body); parent.append(table);
  parent.append(el('p', 'usage-note', local.since ? t('usage.local.noteSince', { when: fmt.dateTime(local.since) }) : t('usage.local.noteEmpty')));
}
/**
 * 互換の接続先ごとの見出しと「使用量は表示できません」（画面 4 の③）。枠（サブスクの使用率）は互換の先から返らない。
 * ローカル（localhost 等）は枠そのものが無い。Pleiad での使用実績はエージェントごとの表に含まれる（接続先ごとには分けていない）
 */
export function renderEndpoints(parent, endpoints) {
  if (!endpoints?.length) return;
  for (const e of endpoints) {
    parent.append(el('h4', null, t('usage.endpoint', { name: e.name })));
    let local = false;
    try { local = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(e.baseUrl).hostname); } catch {}
    parent.append(el('p', 'usage-note', local ? t('usage.endpointLocal') : t('usage.endpointRemote', { name: e.name })));
  }
  parent.append(el('p', 'usage-note', t('usage.endpointCost')));
}
export function setupUsage({ $, cmd, source, managedLifecycle = false, getBackends, page, isOpen, onUsageLogin, onAccountLogin, current = () => ({}), endpoints = async () => [] }) {
  const ownsSource = !source;
  source ??= createUsageSource(cmd);
  let loading = false;
  let disposed = false;
  // エージェントごとのカード。取り直しの間も前の表示を残し、取れてから差し替える（初回だけ「読み込み中…」）
  const cards = new Map();
  const reading = new Set();
  const versions = new Map();
  async function renderCard(backend, card, result) {
    const version = (versions.get(backend.id) ?? 0) + 1; versions.set(backend.id, version);
    const body = el('div'); body.append(el('h3', null, result.label));
    renderHeld(body, result.held, result.quota);
    renderQuota(body, result.quota, onUsageLogin, source.state?.(backend.id), {
      model: current().backend === backend.id ? current().model : '', retry: () => source.load(backend.id, { force: true }).catch(() => {}),
      accountLogin: onAccountLogin && (account => onAccountLogin(backend.id, account)),
    });
    if (result.quota.checkedAt && !(result.quota.accounts ?? [result.quota]).some(a => a.connections?.some(c => c.staleSince))) body.append(el('p', 'usage-note', t('usage.checkedAt', { when: fmt.dateTime(result.quota.checkedAt) })));
    renderEndpoints(body, await endpoints(backend.id).catch(() => []));
    renderLocal(body, result.local);
    if (disposed || versions.get(backend.id) !== version) return;
    const opened = [...card.querySelectorAll('details')].map(d => d.open);
    card.replaceChildren(...body.children); card.dataset.loaded = '1';
    [...card.querySelectorAll('details')].forEach((d, i) => { d.open = opened[i] ?? false; });
  }
  async function refresh({ force = false } = {}) {
    if (loading || disposed) return;
    loading = true; $('refreshUsage').disabled = true;
    const root = $('usageCards'), list = getBackends();
    try {
      for (const [id, card] of cards) if (!list.some(b => b.id === id)) { card.remove(); cards.delete(id); }
      if (!list.length) root.replaceChildren(el('p', 'usage-note', t('usage.waiting')));
      else if (!cards.size) root.replaceChildren();
      await Promise.all(list.map(async backend => {
        let card = cards.get(backend.id);
        if (!card) {
          card = el('section', 'usage-card'); card.dataset.loaded = '';
          card.append(el('h3', null, backend.label), el('p', 'usage-note', t('usage.loading')));
          cards.set(backend.id, card); root.append(card);
        }
        try {
          reading.add(backend.id);
          const result = await source.load(backend.id, { force });
          reading.delete(backend.id);
          await renderCard(backend, card, result);
        } catch { if (!disposed && !card.dataset.loaded) card.replaceChildren(el('h3', null, backend.label), el('p', 'usage-note', t('usage.failed'))); }
        finally { reading.delete(backend.id); }
      }));
    } finally { loading = false; $('refreshUsage').disabled = false; }
  }
  // サーバーから新しい値が届いた（usageChanged → source.load）ら、出ているカードを描き直す
  const unsubscribeResult = source.onResult((backend, result) => { const card = cards.get(backend); if (!reading.has(backend) && card && result) renderCard({ id: backend }, card, result).catch(() => {}); });
  const unsubscribeState = source.onState?.(backend => {
    const card = cards.get(backend), result = source.get(backend);
    if (!reading.has(backend) && card && result) renderCard({ id: backend }, card, result).catch(() => {});
  });
  const tab = $('usageTab'), button = $('refreshUsage');
  const show = () => { page('usage'); refresh(); };
  const force = () => refresh({ force: true });
  tab.onclick = show;
  button.onclick = force;
  const visible = () => !document.hidden && isOpen() && !$('usagePanel').hidden;
  const timer = setInterval(() => { if (visible()) refresh(); }, REFRESH_MS);
  timer.unref?.();
  function foreground() { if (visible()) refresh(); }
  function visibilityChanged() { source.resume?.(); foreground(); }
  function dispose() {
    disposed = true;
    clearInterval(timer);
    if (tab.onclick === show) tab.onclick = null;
    if (button.onclick === force) button.onclick = null;
    document.removeEventListener?.('visibilitychange', visibilityChanged);
    globalThis.window?.removeEventListener('pagehide', dispose);
    if (typeof unsubscribeResult === 'function') unsubscribeResult();
    if (typeof unsubscribeState === 'function') unsubscribeState();
    if (ownsSource) source.dispose();
  }
  if (!managedLifecycle) {
    document.addEventListener?.('visibilitychange', visibilityChanged);
    globalThis.window?.addEventListener('pagehide', dispose, { once: true });
  }
  return { refresh, foreground, dispose };
}
