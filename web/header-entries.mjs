// 会話の頭の行の、右の欄を開け閉めするアイコンボタン（#browserEntry。docs/design-system.md「会話の頭の行のアイコン」）。
// 右の欄の入口はこの 1 つだけ（目次の虫眼鏡は別の機能で、その左に並ぶ）。会話の右の欄（会話の Chrome のタブ）を開閉する。
// スマホ（600px 以下）は窓のアイコンでなく、タブの数の四角（.entry-tabn。アドレスバーの [N] と同じ形）を出す（承認済み 2026-11-08。
// temporary/mockups/phone-browser-header.html）。押すと人の操作中のタブ・最後に見ていたタブを全画面で開き、開いた中の [N] が一覧を開く。
// 近道は Ctrl+Shift+B（macOS は ⌘⇧B）
import { t } from './i18n.mjs';
// i18n-dynamic: tabs:address.openPanel
// i18n-dynamic: browser.entryState
// i18n-dynamic: tabs:strip.open
import { isComposingKey } from './keyboard.mjs';
import { createPanelHandoff } from './panel-handoff.mjs';

// エージェント任せの会話（と、Pleiad 担当を受け取れなかった antigravity の会話）
export const isManagedContext = (report) => Boolean(report) && report.status !== 'native';

const isMac = () => typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);
/** 右の欄の近道か（Ctrl+Shift+B、macOS は ⌘⇧B）。IME の変換中は奪わない */
export function isBrowserShortcut(event, mac = isMac()) {
  if (!event || event.defaultPrevented || isComposingKey(event) || event.altKey || !event.shiftKey) return false;
  if (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey) return false;
  return String(event.key ?? '').toLowerCase() === 'b';
}
/** ツールチップに添える近道の書き方 */
export const browserShortcutLabel = (mac = isMac()) => (mac ? '⌘⇧B' : 'Ctrl+Shift+B');

/** 角の印は一つ。操作の依頼を最優先し、次に人の操作、最後にエージェントの操作 */
export const browserEntryMark = ({ requested = false, paused = false, working = false } = {}) =>
  requested ? 'requested' : paused ? 'paused' : working ? 'working' : '';

/**
 * 右の欄のボタン。chrome() は web/chrome-panel.mjs の返り値（open・close・isOpen）。
 * blocked() が true の間は近道を効かせない（設定・ダイアログ）。会話を開いていない間は隠す
 */
export function setupBrowserEntry({ button, chrome = () => null, windows = null, getSessionId = () => null,
  getAgentName = () => '', getChromeState = () => 'idle', waiting = () => false, chromeAvailable = () => false, pagesOnly = () => false,
  humanHeld = () => false, mac = isMac(), blocked = () => false, announce = () => {},
  mobile = () => false, tabs = () => [], openEntry = null, panelClose = () => null, present, bindClick = false, mountHandoff = null }) {
  if (!button) return null;
  // 開いている間は、このボタンをタブの列の右端の ✖ へ受け渡す（web/panel-handoff.mjs）
  const handoff = createPanelHandoff({ entry: button, target: panelClose, onPress: () => toggle(), mount: mountHandoff });
  const shortcut = mac ? 'Meta+Shift+B' : 'Control+Shift+B';
  const activeId = () => getSessionId() ?? null;
  const open = () => chrome()?.isOpen() === true;

  /** いまの会話の角の印（requested / paused / working / ''）。Chrome のタブの印も同じものを読む */
  function currentMark() {
    const id = activeId();
    if (!id || !chromeAvailable()) return '';
    return browserEntryMark({ requested: Boolean(waiting(id)),
      // 人が触っているタブは一時停止と同じ印。会話に 1 枚でもあれば出す（どのタブを見ているかは聞かない）
      paused: getChromeState(id) === 'paused' || Boolean(humanHeld(id)),
      working: Boolean(windows?.operating(id) || getChromeState(id) === 'running') });
  }

  // 会話ごとに最後に見た印。依頼待ち・人の操作中に「変わった」ときだけ一度読み上げる（開き直しや再描画では読まない）
  const seenMark = new Map();
  function announceChange(id, state) {
    const before = seenMark.get(id);
    seenMark.set(id, state);
    if (before === undefined || before === state) return;
    if (state === 'requested' || state === 'paused') announce(t(`browser.entryState.${state}`, { name: getAgentName() || t('browser.agentFallback') }));
  }

  function paint() {
    const id = activeId();
    if (!id) {
      present({ hidden: true });
      return;
    }
    const state = currentMark();
    announceChange(id, state);
    const onPhone = mobile();
    const count = onPhone ? tabs(id)?.length ?? 0 : 0;
    const expanded = open();
    const label = chrome()?.detached?.() ? t('tabs:address.focusWindow') : onPhone ? t('tabs:strip.open', { count })
      : expanded ? t('tabs:address.closePanel') : pagesOnly() ? t('tabs:address.openPagePanel') : t('tabs:address.openPanel');
    const title = onPhone ? label : `${label}（${browserShortcutLabel(mac)}）`;
    const visual = state === 'requested' ? 'paused' : state;
    present({ hidden: false, label, title, expanded, count, mark: visual, shortcut });
    if (!handoff.moving) handoff.settle(expanded);
  }

  function toggle(anchor = button) {
    if (chrome()?.focusWindow?.()) return;
    if (open()) {
      chrome()?.close();
      anchor.focus({ preventScroll: true });
    } else if (mobile() && openEntry) {
      // スマホの [N]: 人の操作中のタブ・最後に見ていたタブを全画面で開く（タブが無ければ新しいタブ）
      const id = activeId(); if (id) openEntry(id);
    } else chrome()?.open(anchor);
    paint();
  }

  if (bindClick) button.addEventListener('click', () => toggle());
  document.addEventListener('keydown', (event) => {
    if (!isBrowserShortcut(event, mac) || !activeId() || blocked()) return;
    event.preventDefault();
    toggle();
  });
  paint();
  return { paint, toggle, currentMark, available: () => !!activeId(),
    /** パネルのばねの進み具合（web/file-preview.mjs の onMotion） */
    motion: (p, phase, px) => handoff.update(p, phase, px) };
}
