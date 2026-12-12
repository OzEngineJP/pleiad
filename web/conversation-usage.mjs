import { dismissPopup } from './dismiss-popup.mjs';
import { dialogCloseButton, el, svgEl } from './dom.mjs';
import { t } from './i18n.mjs';
import { meterLine } from './context-limit.mjs';
import { closeDialog, openDialog } from './motion.mjs';
import { PHONE_PATH } from './voice/view.mjs';

/** Unknown context values never become an empty (0%) bar. */
/**
 * 分母は「自動圧縮が始まる線」（会話・bot ごとに選べる。web/context-limit.mjs の meterLine）。モデルの長さは window に別に持つ。
 * 線は自動圧縮のオン・オフとは関係なく決まる（オフでも、ここまで使うと詰まる目安になる）。
 */
export function contextMetrics({ usage, auto, session, compact } = {}) {
  const known = Number.isFinite(usage?.usedTokens) && usage.usedTokens >= 0 && Number.isFinite(usage?.windowTokens) && usage.windowTokens > 0;
  const automatic = Boolean(compact && auto?.enabled && !session?.autoCompactionOff);
  const threshold = meterLine({ limit: session?.contextLimit, bot: Boolean(session?.bot) });
  const line = known ? Math.min(threshold ?? usage.windowTokens, usage.windowTokens) : null;
  return {
    used: known ? usage.usedTokens : null,
    window: known ? usage.windowTokens : null,
    line,
    percent: known && line ? 100 * usage.usedTokens / line : null,
    automatic,
    remaining: known && automatic && threshold != null && threshold < usage.windowTokens ? Math.max(0, threshold - usage.usedTokens) : null,
  };
}

/**
 * 使用量の面（ContextUsage・CompactionControls）に渡す形。Chats の会話もスレッドの bot の会話も、この組み立てを使う。
 * auto は設定の自動圧縮、backend はその会話のエージェントの行（idleCompaction がエージェントごとの設定の鍵）
 */
export function contextInfoOf({ usage, auto, backend, session, compact, agent, scheduled }) {
  const key = backend?.idleCompaction;
  return { usage, auto: { ...auto, enabled: auto?.enabled && auto?.[key]?.enabled }, session, compact, agent, scheduled: scheduled ?? null };
}

const paths = {
  todo: ['M3.5 7l2.2 2.2L9.5 5M13 7.5h7.5M3.5 16.5l2.2 2.2 3.8-4.2M13 17h7.5'],
  plugins: ['M9 3v4m6-4v4M6 7h12v3.5a6 6 0 0 1-12 0zM12 16.5V21'],
  git: ['M7 7v10m10-6c0 4-10 2-10 6', 'M7 3a2 2 0 1 0 0 4 2 2 0 0 0 0-4m0 14a2 2 0 1 0 0 4 2 2 0 0 0 0-4m10-10a2 2 0 1 0 0 4 2 2 0 0 0 0-4'],
  browser: ['M3 12h18M12 3c5 5 5 13 0 18-5-5-5-13 0-18', 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18'],
  usage: ['M4 19h16M6 15v-4m6 4V5m6 10V8'],
  compact: ['m7 4 5 5 5-5M7 20l5-5 5 5'],
  copy: ['M8 8h12v12H8zM16 8V4H4v12h4'],
  search: ['M11 4.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13M20 20l-4.3-4.3'],
  call: [PHONE_PATH],
};
export function conversationIcon(name) {
  const svg = svgEl('svg', { class: 'conversation-menu-icon', viewBox: '0 0 24 24', 'aria-hidden': 'true' });
  for (const d of paths[name] ?? []) svg.append(svgEl('path', { d }));
  return svg;
}
export function menuMeter(percent) {
  if (!Number.isFinite(percent)) return null;
  const hint = el('span', 'hint conversation-menu-meter');
  const bar = el('span', 'usage-mini'); bar.setAttribute('aria-hidden', 'true');
  const fill = el('i'); fill.style.width = `${Math.max(0, Math.min(100, percent))}%`; bar.append(fill);
  hint.append(bar, el('span', null, `${Math.min(Math.round(percent), percent < 100 ? 99 : 100)}%`));
  return hint;
}

/**
 * The header menu is deliberately independent of the sidebar's full row menu.
 * On phones (phone is true) the header has no search or browser buttons, so both come first in the menu
 * (approved 2026-12-09, temporary/mockups/composer-header-unify.html).
 * The call (phones only; the header's call button is hidden there and the composer has none since 2026-12-09)
 * follows ToDo. Its icon is the header button's phone (PHONE_PATH). Channel threads have no call (the channel call is entered from the channel's header).
 * A new chat that is not in the list yet has no search, so the phone order does not depend on search.
 */
export function conversationMenuItems({ phone = false, search = null, todo, call = null, plugins, git, browser, usage, compact, copy }) {
  const rows = phone
    ? [['search', search], ['browser', browser], ['todo', todo], ['call', call], ['plugins', plugins], ['git', git], ['usage', usage], ['compact', compact], ['copy', copy]]
    : [['todo', todo], ['plugins', plugins], ['git', git], ['browser', browser], ['usage', usage], ['compact', compact], ['copy', copy]];
  return rows.filter(([, item]) => item).map(([name, item]) => ({ ...item, icon: conversationIcon(name) }));
}

export function createConversationSheet(title, opener) {
  const dialog = el('dialog', 'conversation-sheet');
  dialog.setAttribute('aria-label', title);
  const head = el('div', 'conversation-sheet-head');
  const dismiss = () => closeDialog(dialog);
  const close = dialogCloseButton(dismiss, 'conversation-sheet-close');
  head.append(el('strong', null, title), close);
  const body = el('div', 'conversation-sheet-body');
  dialog.append(head, body);
  const dispose = dismissPopup({ isOpen: () => dialog.open, surfaces: () => [head, body],
    opener, close: dismiss });
  dialog.addEventListener('close', dispose, { once: true });
  dialog.addEventListener('close', () => { dialog.remove(); opener?.focus({ preventScroll: true }); }, { once: true });
  document.body.append(dialog);
  return { dialog, body, open: () => openDialog(dialog), dismiss };
}
