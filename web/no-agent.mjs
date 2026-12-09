// 会話の途中で使えるエージェントが 0 件になった（直した直後も）ときの、空の会話の中央の一覧（docs/specs/desktop.md「使えるエージェントが無いとき」）。
// ダイアログは出さない。同じ行の部品（web/ui/agents/ArowList.tsx）で並べ、直ると 900ms 待ってから 240ms で薄れて消える。
// 送信ボタンを押せなくする（下書きは書ける）のは呼び出し側（client.mjs の syncRunState が blocks() を読む）
import { t } from './i18n.mjs';
import { reducedMotion } from './motion.mjs';

/**
 * @param {object} o
 * @param {(view: Omit<import('./ui/conversation-support/NoAgent').NoAgentView, 'renderAgentRows'>) => void} o.present
 * @param {() => boolean} o.wanted    いま出すべきか（0 件・空の会話・案内のダイアログが出ていない）
 * @param {() => boolean} [o.suppressed] 案内の窓を出すと決まっている間（出ていれば、直った後の薄れを待たずにすぐ消す。窓の後ろに重ねない）
 * @param {() => Promise<unknown>} o.recheck  ［状態を再確認］
 * @param {() => void} [o.onChange]   出入りしたとき（送信ボタンの状態を合わせる）
 */
export function setupNoAgent({ present, wanted, suppressed, recheck, onChange }) {
  let shown = false, leaving = false, fading = false, checking = false, timer = 0, lastBlocks = false;
  const blocks = () => shown && !leaving;
  const notify = () => { if (blocks() !== lastBlocks) { lastBlocks = blocks(); onChange?.(); } };
  const reduced = () => reducedMotion();
  async function onRecheck() {
    if (checking) return;
    checking = true; paint();
    try { await recheck(); } finally { checking = false; paint(); }
  }
  function paint() {
    present({ visible: shown, leaving: fading, checking, title: t('app.noUsableAgent'),
      recheckLabel: t('settings.agents.recheck'), recheck: onRecheck });
  }
  function hide() { clearTimeout(timer); shown = false; leaving = false; fading = false; paint(); notify(); }
  function sync() {
    if (suppressed?.() && shown) return hide();
    const want = wanted();
    if (want) {
      clearTimeout(timer); leaving = false; fading = false; shown = true;
      paint();
      notify();
      return;
    }
    if (!shown || leaving) return;
    // 直った: 900ms の間そのまま見せ、240ms で薄れる（動きを減らす設定では待たずに消す）
    leaving = true; notify();
    if (reduced()) return hide();
    timer = setTimeout(() => { fading = true; paint(); timer = setTimeout(hide, 240); }, 900);
  }
  /** 送信ボタンを押せなくするか（出ている間と、消えるまでの間は止める。消えたら押せる） */
  return { sync, blocks, visible: () => shown };
}
