import { dismissPopup } from './dismiss-popup.mjs';
// 使用量の札（入力欄の上の帯）。
// この会話のエージェント（新しい会話は入力欄で選んだもの）の枠のうち、使用率がいちばん高いものを 1 つだけ出す。
// 押すと全エージェントの一覧（浮く面）。トークン数・費用などの詳しい数字は、これまでどおり設定の「使用量」で見る。
//
// 取得は設定の「使用量」と同じ口（web/usage.mjs の createUsageSource）。同じエージェントの取得が走っていれば相乗りする。
// サーバーも 1 分はキャッシュを返す（core/server.mjs の providerQuota）ので、何度呼んでも各サービスへの問い合わせは増えない。
// 更新: 5 分ごと（見えている間）・ターンが終わった直後（そのエージェントの分）・一覧を開いたとき・↻。
// 取得に失敗したら直前の値を薄く出し、いつの値かを添える。アカウントごとの取得失敗でも同じ扱い（web/usage.mjs の carryQuota）。
import { el } from './dom.mjs';
import { hide, show } from './motion.mjs';
import { setShownOnChange } from './ui/shown-state.mjs';
import { createConversationSheet } from './conversation-usage.mjs';
import { fmt, t } from './i18n.mjs';
import { isExpired, isStaleUsage, heldTexts, heldSlotName, heldTime, heldWindowName, heldGuess, quotaFetchState, expiredText, connectionOf, connectionName, connectionLabel } from './usage.mjs';
import { REFRESH_MS } from './usage-timing.mjs';

/** これ以上の使用率は強い見た目にする（帯の札・入力欄と bot のページのアカウントの行） */
export const HIGH = 80;
export function creditUsage(balance) {
  const { remaining, used } = balance ?? {};
  if (!Number.isFinite(remaining) || remaining < 0) return {};
  const percent = Number.isFinite(used) && used >= 0 && used + remaining > 0 ? 100 * used / (used + remaining) : null;
  // 残高はマイクロクレジット。設定画面と同じく 1 万単位で切り捨てる。
  const amount = remaining > 0 && remaining < 10_000 ? t('usage.header.lessThanCent')
    : fmt.number(Math.floor(remaining / 10_000) / 100, { maximumFractionDigits: 2 });
  return { amount, percent };
}

const DAY = 24 * 3600_000;

/** 今の使用率。時刻を過ぎた枠は今の値ではないので不明（null） */
export const usedOf = (w, now = Date.now()) => w?.usedPercent == null || isExpired(w, now) ? null : w.usedPercent;

/** 上限に達して、回復の時刻がまだ先 */
export function atLimit(w, now = Date.now()) {
  const used = usedOf(w, now);
  return used != null && (used >= 100 || w.remainingPercent === 0) && Boolean(w.resetsAt) && new Date(w.resetsAt).getTime() > now;
}

/** 表に出す率。100 に届いていないのに丸めて 100% と見せない */
export const percentText = used => used == null ? '—' : `${Math.min(Math.round(used), used < 100 ? 99 : 100)}%`;

/**
 * 会話で使うアカウントの使用量。Claude でアカウントを登録していれば quota.accounts にアカウントごとに並ぶ
 * （core/backends/claude-usage.mjs）。account は会話の設定の値で、'' はログイン中のアカウント（accountId の無い行）。
 * 見つからなければ null（別のアカウントの値を借りない）。登録が無ければ quota そのもの
 */
export function quotaOf(quota, account = '') {
  if (!Array.isArray(quota?.accounts) || !quota.accounts.length) return account ? null : quota ?? null;
  return quota.accounts.find(a => account ? a.accountId === account : !a.accountId) ?? null;
}

/**
 * 接続先の行には全体の週次枠、またはモデルに合うグループ枠を出す。
 */
export function weekUsage(quota, account = '', model = '') {
  const row = quotaOf(quota, account);
  if (needsAuth(row) || ((account || quota?.accounts?.length) && row?.reason)) return null;
  const windows = row?.windows ?? [];
  const grouped = windows.filter(w => (w.group && w.minutes === 10080) || ((w.group || w.model) && w.minutes === null));
  const window = grouped.length ? topWindow(windowsForModel(grouped, model))
    : windows.find(w => w.minutes === 10080 && !w.model && !w.limitName);
  const used = usedOf(window);
  return used == null ? null : { used, high: used >= HIGH, ...(window.minutes === null ? { label: shortLabel(window) } : {}) };
}

/** 使用量の表示の認可が要る（済んでいない・やり直し・ログイン情報にトークンが無く再ログインが要る） */
export const needsAuth = row => Boolean(row?.needsUsageLogin || row?.reauth || row?.reason === 'no-login');

/** 枠の短い名前。Antigravity のグループ名の頭と、末尾の括弧書き（「週次（7日間）」の「（7日間）」）を外す */
export function shortLabel(w) {
  const full = String(w?.provider ? connectionLabel(w) : w?.label ?? '');
  let label = full;
  if (w?.group && label.startsWith(w.group)) label = label.slice(w.group.length).replace(/^[\s·・:：]+/, '');
  return label.replace(/\s*[（(][^（）()]*[）)]\s*$/, '') || full;
}

/** モデルの系統（Mythos は Fable と同じ使用枠を使うので fable として扱う） */
const familyOf = s => {
  const f = /(mythos|fable|opus|sonnet|haiku)/i.exec(String(s ?? ''))?.[1].toLowerCase();
  return f === 'mythos' ? 'fable' : f ?? null;
};
const modelWords = s => String(s ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/**
 * モデルに合う枠だけに絞る。枠の持つ系譜の情報と、モデル名を照合する（server 側の windowsFor と同じ判定）。
 * - w.provider … `openrouter/…` の `/` の前と一致するものだけ（OpenCode）。一致が無ければ空（別の接続先の枠は出せない）
 * - w.group … モデル名の語といちばん合うグループだけ。gemini / claude / gpt の系統名を含むグループに限り、専用のグループ（'Gemini 4 Argon'）は系統・汎用の語を除いた名前の語が全部モデル名に入るときだけ（Antigravity）
 * - w.model … モデルと同じ系統（fable/opus/sonnet/haiku。mythos は fable と同じ枠）か、系統指定の無い枠だけ（Claude）
 * 系統・グループは合うものが見つからなければ全部返す（モデル名から系統が読めないときに空になる方が悪い）
 */
export function windowsForModel(windows = [], model = '') {
  const list = Array.isArray(windows) ? windows : [];
  const m = String(model ?? '');
  if (!m) return list;
  if (list.some(w => w.provider)) {
    const provider = m.split('/')[0];
    const matched = list.filter(w => !w.provider || w.provider === provider);
    return matched.length ? matched : [];
  }
  if (list.some(w => w.group)) {
    const tokens = new Set(modelWords(m));
    // backend-allow: モデルの系統の語（delegation-routing.mjs の windowsFor と同じ並び）。エージェントの分岐ではない
    const families = ['gemini', 'claude', 'gpt'];
    const family = families.find(f => tokens.has(f));
    if (family) {
      const scored = [...new Set(list.map(w => w.group).filter(Boolean))]
        .filter(g => modelWords(g).includes(family)
          && modelWords(g).every(x => families.includes(x) || ['model', 'models', 'and', 'the'].includes(x) || tokens.has(x)))
        .map(g => [g, modelWords(g).filter(x => tokens.has(x)).length]);
      if (scored.length) {
        const best = Math.max(...scored.map(([, s]) => s));
        const groups = new Set(scored.filter(([, s]) => s === best).map(([g]) => g));
        const matched = list.filter(w => groups.has(w.group));
        if (matched.length) return matched;
      }
    }
    return list;
  }
  if (list.some(w => w.model)) {
    const family = familyOf(m);
    return list.filter(w => !w.model || (family && familyOf(w.model) === family));
  }
  return list;
}

/** チップに出す枠。使用率のいちばん高いもの（不明は除く）。無ければ null */
export function topWindow(windows, now = Date.now()) {
  let top = null;
  for (const w of windows ?? []) {
    const used = usedOf(w, now);
    if (used != null && (top == null || used > usedOf(top, now))) top = w;
  }
  return top;
}

/**
 * Antigravity はモデルのグループごとに枠を持つ（window.group）。いちばん使っているグループの枠だけを出し、
 * 残りは件数と「いずれも X% 未満」（10 刻みで切り上げ）にまとめる。グループが 1 つ以下なら全部
 */
export function groupsOf(windows = [], now = Date.now()) {
  const groups = new Map();
  for (const w of windows) {
    const key = w.group ?? '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(w);
  }
  if (groups.size <= 1) return { windows, group: null, others: 0, below: null };
  const peak = list => Math.max(-1, ...list.map(w => usedOf(w, now) ?? -1));
  const [[group, shown], ...rest] = [...groups].sort((a, b) => peak(b[1]) - peak(a[1]));
  const top = Math.max(-1, ...rest.map(([, list]) => peak(list)));
  return { windows: shown, group: group || null, others: rest.length, below: top < 0 || top >= 100 ? null : Math.min(100, Math.floor(top / 10) * 10 + 10) };
}

/**
 * チップの中身。枠が無いときも unknown として一覧への入口を残す。
 *   kind: 'auth' … 認可が要る（「使用量 —」を薄く）  'unknown' … 枠が無い・率が分からない  'value' … 率または上限
 */
export function chipState(row, now = Date.now()) {
  const window = topWindow(row?.windows, now);
  if (window) {
    const used = usedOf(window, now);
    return { kind: 'value', window, used, high: used >= HIGH, limit: atLimit(window, now) };
  }
  if (needsAuth(row)) return { kind: 'auth' };
  return { kind: 'unknown' };
}

/** 会話の枠（アカウント・モデル）に当たる止まっている枠。モデルが分からない（既定・アカウント全体）側はどのモデルの枠にも合わせる */
export function heldSlotsFor(held, { account = '', model = '' } = {}) {
  return (Array.isArray(held) ? held : []).filter(s => (s.account || '') === (account || '') && !(model && s.model && s.model !== model));
}
/**
 * 会話の枠（アカウント・モデル）が、上限で今止まっているか（providerUsage の held。Issue #111）。
 * 止まっていれば解除のいちばん遅い枠（分からないものが先）、無ければ null
 */
export function heldSlotOf(held, shown = {}, now = Date.now()) {
  let pick = null;
  for (const s of heldSlotsFor(held, shown)) {
    const until = s.until ? new Date(s.until).getTime() : null;
    if (until != null && !(until > now)) continue;
    if (!pick || until == null || (pick.until && until > new Date(pick.until).getTime())) pick = s;
    if (until == null) break;
  }
  return pick;
}

/** 残りの時間。「3 時間 10 分」「42 分」 */
function duration(ms) {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return hours && rest ? t('usage.header.hoursMinutes', { hours, minutes: rest })
    : hours ? t('usage.header.hours', { hours }) : t('usage.header.minutes', { minutes });
}
/** 回復の時刻。24 時間より先なら日付を付ける */
const resetTime = (when, now) => new Date(when).getTime() - now < DAY ? fmt.time(when)
  : fmt.dateTime(when, { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** 枠の下に添える回復の目安。「あと 3 時間 10 分で回復」「9/29(月) 9:00 に回復」「14:30 に回復（あと 42 分）」 */
export function resetText(w, now = Date.now(), row, request) {
  if (!w.resetsAt) return t('usage.resetsUnknown');
  if (isExpired(w, now)) return expiredText(row, request);
  const left = new Date(w.resetsAt).getTime() - now;
  if (left >= DAY) return t('usage.header.resetOn', { when: fmt.dateTime(w.resetsAt, { month: 'numeric', day: 'numeric', weekday: 'short', hour: 'numeric', minute: '2-digit' }) });
  return atLimit(w, now) ? t('usage.header.resetAtIn', { time: fmt.time(w.resetsAt), duration: duration(left) })
    : t('usage.header.resetIn', { duration: duration(left) });
}

/** Visible conversation bounds, including the desktop title bar and visual viewport. */
export function usagePopBounds(chip, column, viewport, titleBottom = 0) {
  const left = Math.max(column.left, viewport.left) + 8;
  const right = Math.min(column.right, viewport.right) - 8;
  const width = Math.max(0, Math.min(340, right - left));
  const top = Math.max(column.top, viewport.top, titleBottom) + 8;
  const bottom = Math.min(chip.top - 6, viewport.bottom - 8);
  return { left: Math.max(left, Math.min(chip.left, right - width)), width,
    bottom, maxHeight: Math.max(0, Math.min(560, bottom - top)) };
}

/**
 * 既定は会話の頭の入力欄の上のチップ（#usageChip / #usagePop）。子の会話のモーダルの入力欄は、自分のチップとポップを
 * chip / pop で渡し、ポップを置く先（モーダルの最前面の中。body に置くとダイアログの下に隠れる）を host、
 * 吹き出しを収める枠を column で渡して、もう 1 つ作る
 */
export function setupHeaderUsage({ $, source: ownSource, mount, managedLifecycle = false, getBackends: ownBackends, accountName: ownAccountName = () => '', onUsageLogin: ownUsageLogin, openSettings: ownOpenSettings, scopeOf = () => null, onVisibility = () => {}, chip = $('usageChip'), pop = $('usagePop'), host = document.body, column = chip.closest?.('main'), hideWithoutBackend = false }) {
  // 読む先（ホスト）。手元のほか、scopeOf が答えるホスト（同じ PC の WSL）は、そのホストの使用量・エージェントの一覧を読む。
  // 切り替えたら前のホストの値を捨てる（エージェントの id が同じでもログインは別）
  let scopeHost = '', source = ownSource, getBackends = ownBackends, accountName = ownAccountName, onUsageLogin = ownUsageLogin, openSettings = ownOpenSettings;
  const mobile = globalThis.matchMedia?.('(max-width:700px)') ?? { matches: false, addEventListener() {} };
  let sheet = null, anchor = chip;
  // 明細が開いているか。隠す動きの間は pop.hidden がまだ外れているので、開閉の判断は hidden でなくこの値で持つ
  let popOpen = !pop.hidden, chipHideAsked = false;
  host?.append(pop);
  pop.tabIndex = -1;
  pop.setAttribute('aria-label', t('usage.header.title'));
  chip.setAttribute('aria-controls', pop.id || 'usagePop');
  const head = el('div', 'usage-pop-head');
  const body = el('div', 'usage-pop-body'); body.tabIndex = 0;
  pop.append(head, body);
  const view = mount(chip, head, body);
  const mediaChanged = () => { close(); onVisibility(); };
  mobile.addEventListener('change', mediaChanged);
  // エージェントごとの最後の値。{ label, quota, failed }。failed は直前の取得に失敗した（quota はその前の値）
  const data = new Map();
  const refreshedAt = new Map();
  let credit = {}, creditRequest = null;
  let disposed = false;
  let shown = { backend: null, account: '', endpoint: '', model: '' };
  // リセットと held の解除は共通 source が一度だけ取り直し、表示も同期する。

  // 枠・認可のどちらかを持つ結果だけを値として覚える。持たない（取得の失敗・未対応）ときは前の値を残す
  const usable = quota => Boolean(quota?.windows?.length || quota?.accounts?.length || Array.isArray(quota?.connections) || needsAuth(quota));
  function take(backend, result) {
    const prev = data.get(backend);
    // 止まっている枠（held）は使用率の取得とは別にサーバーが持つので、届いた値をそのまま使う
    const held = Array.isArray(result?.held) ? result.held : prev?.held ?? [];
    const newGeneration = result?.quota?.generation != null && prev?.quota?.generation != null && result.quota.generation !== prev.quota.generation;
    if (newGeneration || usable(result?.quota) || !prev || !usable(prev.quota)) data.set(backend, { label: result?.label, quota: result?.quota ?? null, failed: false, held });
    else data.set(backend, { ...prev, failed: true, held });
  }
  let unsubscribeResult = null, unsubscribeState = null;
  function subscribe() {
    unsubscribeResult = source.onResult((backend, result) => { take(backend, result); paint(); });
    unsubscribeState = source.onState?.(() => paint());
  }
  subscribe();
  /** 読む先のホストを替える。答えられないホストなら false（札を隠す） */
  function useScope(hostId) {
    if ((hostId || '') === scopeHost) return true;
    const scope = hostId ? scopeOf(hostId) : null;
    if (hostId && !scope) return false;
    if (typeof unsubscribeResult === 'function') unsubscribeResult();
    if (typeof unsubscribeState === 'function') unsubscribeState();
    scopeHost = hostId || '';
    ({ source, getBackends, accountName = () => '', onUsageLogin, openSettings } = scope ?? { source: ownSource, getBackends: ownBackends,
      accountName: ownAccountName, onUsageLogin: ownUsageLogin, openSettings: ownOpenSettings });
    data.clear(); refreshedAt.clear();
    // そのホストで前に読めた値から描く（読み口は値を覚えているが、覚えた値は onResult で届き直さない）
    for (const { id } of getBackends()) { const last = source.get?.(id); if (last) take(id, last); }
    subscribe();
    return true;
  }

  const labelOf = id => data.get(id)?.label ?? getBackends().find(b => b.id === id)?.label ?? id;
  const ids = () => getBackends().map(b => b.id);

  async function refresh(list = ids(), { force = false, reuse = false } = {}) {
    if (shown.credits) {
      const request = { ...shown.credits };
      creditRequest = request;
      refreshedAt.set(shown.backend, Date.now());
      paint();
      const [balance, cost] = await Promise.allSettled([request.balance(), request.cost()]);
      if (creditRequest !== request || disposed) return;
      creditRequest = null;
      credit = { ...creditUsage(balance.value), cost: Number.isFinite(cost.value) ? cost.value * balance.value?.creditsPerUsd : null };
      paint();
      return;
    }
    if (!list.length) return;
    paint();
    const at = Date.now();
    for (const id of list) refreshedAt.set(id, at);
    await Promise.all(list.map(id => (reuse ? source.ensure(id) : source.load(id, { force })).catch(() => {
      const prev = data.get(id);
      data.set(id, { ...prev, failed: true });
      paint();
    })));
    paint();
  }

  // ---- チップ ----
  // 取得そのものが失敗した（前の値を薄く出す）か、アカウントの行だけ読めずサーバーが前回の値を残した（行の staleSince）
  const staleNote = (entry, row) => {
    const at = row?.staleSince ?? (entry?.failed || entry?.quota?.stale ? row?.checkedAt ?? entry.quota?.checkedAt : null);
    return isStaleUsage(at) ? t('usage.header.stale', { when: fmt.relative(at) }) : '';
  };
  function currentRow() {
    const entry = data.get(shown.backend);
    const account = quotaOf(entry?.quota, shown.account);
    if (needsAuth(account)) return { ...account, windows: [] };
    const base = Array.isArray(account?.connections) ? connectionOf(account, shown.model) : account;
    return shown.endpoint ? null : base?.windows?.length ? { ...base, windows: windowsForModel(base.windows, shown.model) } : base;
  }
  function paintChip() {
    const entry = data.get(shown.backend);
    const account = quotaOf(entry?.quota, shown.account);
    const base = Array.isArray(account?.connections) ? connectionOf(account, shown.model) : account;
    // 枠が接続先・グループ・モデルの系統ごとに分かれているときは、会話のモデルに合うものだけを出す
    const row = currentRow();
    // 互換の接続先で動く会話はサブスクの枠を使わない
    const state = chipState(shown.endpoint ? null : row);
    chipHideAsked = false;
    setShownOnChange(chip, true, { kind: 'fast' });
    onVisibility();
    if (shown.credits) {
      const label = t('usage.header.credits');
      const text = credit.amount ? t('usage.header.remaining', { amount: credit.amount }) : '—';
      chip.className = 'usage-chip';
      view.chip({ label, used: credit.percent ?? 0, text });
      chip.title = label + ' ' + text;
      chip.setAttribute('aria-label', chip.title);
      return;
    }
    const agent = [labelOf(shown.backend), connectionName(base?.provider)].filter(Boolean).join(' '), stale = shown.endpoint ? '' : staleNote(entry, base);
    // 短い間隔の上限で止まっている枠は、日次・週次の率（0% のこともある）より先に出す
    const held = shown.endpoint || needsAuth(account) ? null : heldSlotOf(entry?.held, shown);
    if (held) {
      const time = held.until ? heldTime(held.until) : null;
      // 5 時間・週の枠（window）で止まったものは、枠の上限の札と同じ言い方にする（短い間隔の上限とは言わない）
      const window = held.window ? heldWindowName(held.window) : null;
      const text = !time ? t('usage.header.heldUnknown') : window ? t('usage.header.limitUntil', { time }) : t('usage.header.heldUntil', { time });
      const short = !time ? text : window ? t('usage.header.limitShort', { time }) : t('usage.header.heldShort', { time });
      chip.className = 'usage-chip high';
      view.chip({ label: window ?? t('usage.header.heldLabel'), used: 100, text, short });
      chip.setAttribute('aria-label', t('usage.header.chipLabel', { agent, text }));
      const when = !time ? t('usage.held.whenUnknown') : heldGuess(held) ? t('usage.held.whenGuess', { time }) : t('usage.held.whenUntil', { time });
      chip.title = window ? t('usage.header.heldWindowTitle', { agent, slot: heldSlotName(held, entry?.quota), window, when })
        : t('usage.header.heldTitle', { agent, slot: heldSlotName(held, entry?.quota), when });
      return;
    }
    chip.className = 'usage-chip' + (state.high ? ' high' : '') + (state.kind !== 'value' || entry?.failed || base?.staleSince ? ' dim' : '');
    if (state.kind !== 'value') {
      const text = shown.endpoint ? t('usage.header.endpointUnavailable')
        : !entry ? t('usage.loading')
        : state.kind === 'auth' ? t('usage.header.unauthorized')
        : row?.windows?.length ? t('usage.unknown') : t('usage.header.unavailable');
      view.chip({ label: t('usage.header.title'), used: 0, text: '—' });
      chip.setAttribute('aria-label', shown.backend ? t('usage.header.chipLabel', { agent, text }) : t('usage.header.title'));
      chip.title = [!shown.endpoint && row?.message || text, stale].filter(Boolean).join(' · ');
      return;
    }
    const w = state.window, label = shortLabel(w);
    const time = state.limit ? resetTime(w.resetsAt, Date.now()) : null;
    const text = time ? t('usage.header.limitUntil', { time }) : percentText(state.used);
    view.chip({ label, used: state.used, text, short: time ? t('usage.header.limitShort', { time }) : undefined });
    chip.setAttribute('aria-label', [t('usage.header.chipLabel', { agent, text: state.limit ? text : `${label} ${text}` }), stale, base?.state === 'failed' && t('usage.connection.failed')].filter(Boolean).join(' · '));
    chip.title = [t('usage.header.chipTitle', { agent, label: w.label, percent: percentText(state.used), reset: resetText(w) }), stale, base?.state === 'failed' && t('usage.connection.failed')].filter(Boolean).join(' · ');
  }

  // ---- 一覧（浮く面） ----
  function rows(windows, row, request) {
    const now = Date.now();
    return windows.map(w => {
      const used = usedOf(w, now);
      return { label: w.label, used, percent: percentText(used), note: resetText(w, now, row, request),
        expired: isExpired(w, now), high: used != null && used >= HIGH };
    });
  }
  function agentSection(id, entry, current) {
    const endpoint = current && shown.endpoint;
    const row = endpoint ? null : quotaOf(entry?.quota, current ? shown.account : '');
    const accountLabel = !endpoint && (current && accountName(id, shown.account)
      || entry?.quota?.accounts?.length && row?.label);
    const request = { ...source.state?.(id) };
    if (entry?.failed && !request.pending) request.failed = true;
    const pending = !endpoint && quotaFetchState(row, request) === 'pending';
    const section = { id, label: labelOf(id), failed: entry?.failed, pending };
    if (!endpoint && Array.isArray(row?.connections)) {
      const notes = [current && t('usage.header.thisConversation'), accountLabel].filter(Boolean);
      const summarize = value => ({ value, meters: rows((value.windows ?? []).map(w => ({ ...w, label: connectionLabel(w) })),
        { ...value, reason: value.state === 'failed' ? 'error' : null }, request) });
      const selected = connectionOf(row, current ? shown.model : '');
      return { ...section, notes: notes.join(' · '), connections: {
        selected: selected ? summarize(selected) : undefined,
        others: row.connections.filter(c => c !== selected).map(summarize),
        retry: () => refresh([id], { force: true }), pending: request.pending,
      } };
    }
    // 「この会話」の節はモデルに合う枠だけに絞り、残ったグループ・接続先は「ほか N グループ」にまとめる
    const all = current && needsAuth(row) ? [] : row?.windows ?? [];
    const filtered = current ? windowsForModel(all, shown.model) : all;
    const shownSet = new Set(filtered);
    const rest = all.filter(w => !shownSet.has(w));
    const { windows, group, others, below } = groupsOf(filtered);
    const groupNames = new Set(filtered.map(w => w.group).filter(Boolean));
    const groupName = group ?? (current && groupNames.size === 1 ? [...groupNames][0] : null);
    const now = Date.now();
    const peak = list => Math.max(-1, ...list.map(w => usedOf(w, now) ?? -1));
    const restPeak = peak(rest), restOthers = new Set(rest.map(w => w.group ?? w.provider).filter(Boolean)).size;
    const totalOthers = others + restOthers;
    const restBelow = restPeak < 0 || restPeak >= 100 ? null : Math.min(100, Math.floor(restPeak / 10) * 10 + 10);
    const mergedBelow = below == null ? restBelow : restBelow == null ? below : Math.min(below, restBelow);
    const notes = [current && t('usage.header.thisConversation'), accountLabel,
      groupName && t('usage.header.group', { name: groupName })].filter(Boolean);
    section.notes = notes.join(' · ');
    section.stale = endpoint || row?.windows?.some(w => isExpired(w)) ? '' : staleNote(entry, row);
    // 上限で止まっている枠（設定の「使用量」と同じ文。web/usage.mjs の heldTexts）。「この会話」の節は会話のアカウント・モデルに当たる枠だけ
    section.held = endpoint ? [] : heldTexts(current ? heldSlotsFor(entry?.held, shown) : entry?.held, entry?.quota);
    section.meters = rows(windows, row, request);
    if (totalOthers) section.more = mergedBelow == null ? t('usage.header.otherGroups', { count: totalOthers })
      : t('usage.header.otherGroupsBelow', { count: totalOthers, percent: mergedBelow });
    if (needsAuth(row)) {
      section.message = row.message || t('usage.header.unauthorized');
      // 登録したアカウントの使用量は、アカウントごとに「使用量の表示を認可」が済んでから読める（web/usage.mjs と同じ口）
      if (row.accountId && onUsageLogin && (row.needsUsageLogin || row.reauth)) {
        section.loginLabel = row.needsUsageLogin ? t('accounts.authorizeUsage') : t('accounts.redoUsage');
        section.login = () => { close(); onUsageLogin(row.accountId); };
      }
    } else if (!windows.length) {
      section.message = endpoint ? t('usage.header.endpointUnavailable') : !entry ? t('usage.loading')
        : row?.message || t('usage.header.unavailable');
    }
    return section;
  }
  function paintPop() {
    if (!popOpen) return;
    const quota = data.get(shown.backend)?.quota;
    const account = quotaOf(quota, shown.account);
    const selected = connectionOf(account, shown.model);
    const checked = shown.endpoint || !account ? null : selected ? selected.checkedAt
      : Array.isArray(account.connections) ? null : account.checkedAt ?? quota.checkedAt;
    const busy = shown.credits ? Boolean(creditRequest) : ids().some(id => {
      const quota = data.get(id)?.quota, request = source.state?.(id);
      const rows = Array.isArray(quota?.accounts) ? quota.accounts : [quota];
      return rows.some(row => quotaFetchState(row, request) === 'pending');
    });
    pop.setAttribute('aria-busy', String(busy));
    view.title({ busy, when: checked ? fmt.relative(checked) : '', sheet: Boolean(sheet), close: () => close(true),
      refresh: () => { if (!busy) refresh(ids(), { force: true }); } });
    if (shown.credits) {
      const note = credit.amount ? t('usage.header.balance', { amount: credit.amount })
        : busy ? t('usage.loading') : t('usage.header.balanceUnknown');
      const message = Number.isFinite(credit.cost) ? t('usage.header.conversationCost', { amount: credit.cost.toFixed(2) })
        : busy ? '' : t('usage.header.costUnknown');
      view.body({ current: { id: shown.backend, label: 'Pleiad Agent', notes: t('usage.header.thisConversation'),
        meters: [{ label: t('usage.header.credits'), used: credit.percent, percent: percentText(credit.percent), note }], message },
        accounts: [], agents: [], openSettings: openSettings ? () => { close(); openSettings(); } : undefined });
      return;
    }
    const current = shown.backend ? agentSection(shown.backend, data.get(shown.backend), true) : undefined;
    const agents = ids().filter(id => id !== shown.backend).map(id => agentSection(id, data.get(id), false));
    const focusable = 'button, summary, a';
    const focusKey = document.activeElement?.getAttribute('data-usage-focus');
    const focusedInside = body.contains(document.activeElement);
    const scroll = body.scrollTop;
    const accounts = [];
    for (const row of shown.endpoint ? [] : quota?.accounts ?? []) {
      if ((row.accountId ?? '') === shown.account) continue;
      const connection = Array.isArray(row.connections) ? connectionOf(row, shown.model) : row;
      const windows = row.reason || needsAuth(row) ? [] : windowsForModel(connection?.windows, shown.model);
      const summaryWindows = groupsOf(windows).windows;
      accounts.push({ id: row.accountId ?? '', label: row.label,
        meters: rows(summaryWindows, row, source.state?.(shown.backend)),
        message: summaryWindows.length ? '' : row.message || t('usage.header.unavailable') });
    }
    view.body({ current, accounts, agents, openSettings: openSettings ? () => { close(); openSettings(); } : undefined });
    for (const section of body.querySelectorAll('[data-usage-agent]')) {
      const id = section.dataset.usageAgent;
      for (const node of section.querySelectorAll(focusable)) {
        node.dataset.usageFocus = JSON.stringify([id, id === shown.backend ? shown.account : '', node.tagName, node.className, node.textContent]);
      }
    }
    if (focusedInside) {
      const matches = [...body.querySelectorAll(focusable)].filter(node => focusKey && node.getAttribute('data-usage-focus') === focusKey);
      (matches.length === 1 ? matches[0] : body).focus({ preventScroll: true });
    }
    body.scrollTop = scroll;
  }
  function paint() {
    if (disposed) return;
    // hidden: 手元の使用量では答えられない会話（ほかのホスト）。札も明細も出さない
    if (!shown.backend && (hideWithoutBackend || shown.hidden)) {
      close();
      // 外の面（文脈の帯）が chip.hidden を読むので、隠し終わってからも知らせる
      if (!chipHideAsked && !chip.hidden) {
        chipHideAsked = true;
        const done = setShownOnChange(chip, false, { kind: 'fast' });
        onVisibility();
        if (!chip.hidden) done.then(() => onVisibility());
      }
      return;
    }
    paintChip(); paintPop();
    if (shown.credits) return;
    const row = quotaOf(data.get(shown.backend)?.quota, shown.account);
    if (!shown.endpoint && quotaFetchState(row, source.state?.(shown.backend)) === 'pending') {
      const expired = windowsForModel(row?.windows, shown.model).filter(w => isExpired(w));
      if (expired.length) {
        const detail = t('usage.header.windowRefreshing', { window: expired.map(shortLabel).join(' · ') });
        chip.title = [chip.getAttribute('title'), detail].filter(Boolean).join(' · ');
        chip.setAttribute('aria-label', [chip.getAttribute('aria-label'), detail].filter(Boolean).join(' · '));
      }
    }
  }

  function bounds() {
    const view = window.visualViewport;
    const viewport = { left: view?.offsetLeft ?? 0, top: view?.offsetTop ?? 0,
      right: (view?.offsetLeft ?? 0) + (view?.width ?? document.documentElement.clientWidth),
      bottom: (view?.offsetTop ?? 0) + (view?.height ?? window.innerHeight) };
    return usagePopBounds(chip.getBoundingClientRect(), column?.getBoundingClientRect() ?? { ...viewport, top: 0 }, viewport,
      document.querySelector?.('.titlebar')?.getBoundingClientRect().bottom ?? 0);
  }
  function openSheet() {
    if (!sheet) {
      sheet = createConversationSheet(t('usage.header.title'), anchor);
      sheet.dialog.classList.add('usage-sheet');
      pop.removeAttribute('role');
      sheet.body.append(pop);
      sheet.dialog.querySelector('.conversation-sheet-head').insertBefore(head, sheet.dialog.querySelector('.conversation-sheet-close'));
      sheet.dialog.addEventListener('close', () => {
        stopFollowing();
        popOpen = false;
        // 隠す動きは付けない（箱から外して隠し、戻す。閉じたシートの中で薄くなっても見えず、host へ戻すと置き場がずれて見える）
        pop.remove(); hide(pop); host.append(pop); sheet = null;
        pop.prepend(head);
        pop.setAttribute('role', 'dialog');
        expanded(false);
      }, { once: true });
      pop.style.cssText = '';
      paintPop();
      sheet.open();
      sheet.dialog.tabIndex = -1; sheet.dialog.focus({ preventScroll: true });
    }
  }
  function expanded(value) {
    chip.setAttribute('aria-expanded', String(value));
    anchor.setAttribute('aria-expanded', String(value));
    anchor.setAttribute('aria-controls', sheet?.dialog.id || pop.id || 'usagePop');
  }
  function positionPop() {
    if (sheet) return;
    // close イベントより先に次のフレームが来ても、閉じたダイアログの幅 0 でシートに切り替えない。
    if (host?.open === false) { close(); return; }
    const box = bounds();
    // No room for the heading and one quota: use the existing modal sheet.
    if (box.maxHeight < 180 || box.width < 200) { openSheet(); return; }
    const next = { left: `${box.left}px`, bottom: `${window.innerHeight - box.bottom}px`, width: `${box.width}px`, maxHeight: `${box.maxHeight}px` };
    for (const [key, value] of Object.entries(next)) if (pop.style[key] !== value) pop.style[key] = value;
  }
  let followFrame = 0;
  function stopFollowing() { if (followFrame) window.cancelAnimationFrame(followFrame); followFrame = 0; }
  function follow() {
    if (!popOpen) return;
    positionPop();
    if (popOpen && !sheet) followFrame = window.requestAnimationFrame?.(follow) ?? 0;
  }
  function open(opener = chip) {
    if (popOpen || shown.hidden) return;
    anchor = opener;
    popOpen = true;
    show(pop, { kind: 'fast' });
    if (mobile.matches) openSheet();
    expanded(true);
    positionPop(); paintPop(); refresh();
    if (!sheet) pop.focus({ preventScroll: true });
    follow();
  }
  const resize = () => { if (popOpen) positionPop(); };
  const contextChanged = () => { if (sheet) paintPop(); };
  const hostClosed = () => close();
  host?.addEventListener('close', hostClosed);
  window.addEventListener('resize', resize);
  document.addEventListener('pleiad-context-usage', contextChanged);
  function close(focus = false) {
    if (!popOpen) return;
    stopFollowing();
    if (sheet) { sheet.dismiss(); return; }
    popOpen = false; hide(pop, { kind: 'fast' }); expanded(false);
    if (focus) anchor.focus({ preventScroll: true });
  }
  chip.onclick = e => { e.stopPropagation(); if (!popOpen) open(); else close(true); };
  const detachDismiss = dismissPopup({ isOpen: () => popOpen && !sheet, surfaces: () => [pop],
    opener: () => anchor, close: () => close(true) });

  // 5 分ごとに、表示中の札と開いている明細の分を取り直す。
  function refreshVisible() {
    if (document.hidden) return;
    const visible = popOpen && !shown.credits ? ids() : shown.backend ? [shown.backend] : [];
    const due = visible.filter(id => Date.now() - (refreshedAt.get(id) ?? 0) >= REFRESH_MS - 1000);
    if (due.length) refresh(due);
  }
  const timer = setInterval(refreshVisible, 60_000);
  function foreground() { paint(); refreshVisible(); }
  function visibilityChanged() { source.resume?.(); foreground(); }
  function dispose() {
    if (disposed) return;
    disposed = true;
    close();
    stopFollowing();
    clearInterval(timer);
    detachDismiss();
    chip.onclick = null;
    view.dispose();
    head.remove(); body.remove();
    mobile.removeEventListener?.('change', mediaChanged);
    host?.removeEventListener('close', hostClosed);
    window.removeEventListener('resize', resize);
    document.removeEventListener('pleiad-context-usage', contextChanged);
    document.removeEventListener('visibilitychange', visibilityChanged);
    window.removeEventListener('pagehide', dispose);
    if (typeof unsubscribeResult === 'function') unsubscribeResult();
    if (typeof unsubscribeState === 'function') unsubscribeState();
  }
  if (!managedLifecycle) {
    document.addEventListener('visibilitychange', visibilityChanged);
    window.addEventListener('pagehide', dispose, { once: true });
  }

  return {
    open, foreground, dispose,
    currentPercent: () => shown.credits ? credit.percent ?? null : (shown.hidden ? null : usedOf(topWindow(currentRow()?.windows))),
    /** 札を隠しているか（ほかのホストの会話）。会話のメニューの「使用量」も出さない */
    hidden: () => Boolean(shown.hidden),
    /**
     * 今の会話のエージェント・アカウント・互換の接続先・モデル。client.mjs の syncTopbar が呼ぶ。
     * { hidden: true } は札を隠す（使用量は手元の PC のものだけを読むので、ほかのホストの会話には出さない）
     */
    show(next) {
      const changed = shown.credits?.key !== next.credits?.key;
      if (changed) {
        credit = {};
        creditRequest = null;
        refreshedAt.delete(shown.backend);
      }
      if (next.credits) {
        shown = next;
        if (changed) refresh();
        else paint();
        return;
      }
      if (next.hidden || !useScope(next.hostId)) { shown = { backend: null, account: '', endpoint: '', model: '', hidden: true }; paint(); return; }
      shown = { backend: next.backend ?? null, account: next.account ?? '', endpoint: next.endpoint ?? '', model: next.model || next.models?.['']?.resolvesTo || '' };
      if (shown.backend && getBackends().length && !refreshedAt.has(shown.backend)) refresh([shown.backend], { reuse: true });
      else paint();
    },
    turnEnded(backend) {
      if (shown.credits && shown.backend === backend) return refresh();
      source.refreshKnown(backend).catch(() => {
        data.set(backend, { ...data.get(backend), failed: true });
        paint();
      });
    },
  };
}
