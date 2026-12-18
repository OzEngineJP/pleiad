import { isComposingKey } from './keyboard.mjs';

const foreground = new WeakMap();

// The first outside gesture belongs to dismissal, including its later click.
// `opener` gets the focus back and, by default, is also the element whose presses do not dismiss.
// `exempt` replaces the second role when focus restore must not decide what counts as "inside".
export function dismissPopup({ doc = document, isOpen, surfaces, opener, exempt = opener, close,
  outside = () => true, escape = /** @type {((e: KeyboardEvent) => unknown) | null} */ (null), captureEscape = true,
  stacked = false }) {
  const stack = foreground.get(doc) ?? [];
  foreground.set(doc, stack);
  const layer = { isOpen, contains: node => surfaces().some(root => root?.contains(node)) };
  if (stacked) stack.push(layer);
  const isFront = (keyboard = false) => {
    const front = stack.findLast(entry => entry.isOpen());
    return !front || front === layer || (keyboard && !stacked && surfaces().some(node => node && front.contains(node)));
  };
  const resolve = element => typeof element === 'function' ? element() : element;
  const target = () => resolve(opener);
  const finish = () => { close(); target()?.focus({ preventScroll: true }); };
  let swallowClick = false, disposed = false;
  const consume = e => { e.preventDefault?.(); e.stopImmediatePropagation?.(); };
  const pointer = e => {
    swallowClick = false;
    if (disposed) { detach(); return; }
    if (!isOpen() || !isFront()) return;
    // 短い知らせ（notify の .file-toast）は、開いている窓やメニューとは別の層。押しても「外」にしない
    // （拡大表示の中で消した後の「元に戻す」を押すと、拡大表示ごと閉じてしまうため）
    if (e.target?.closest?.('.file-toast')) return;
    const path = e.composedPath?.() ?? [];
    const hit = node => node && (path.includes(node) || node.contains?.(e.target));
    const anchor = resolve(exempt);
    if (surfaces().some(hit) || (anchor !== doc.body && anchor !== doc.documentElement && hit(anchor)) || !outside()) return;
    consume(e); swallowClick = true; finish();
  };
  const click = e => {
    if (!swallowClick) return;
    swallowClick = false; consume(e);
    if (disposed) detach();
  };
  const up = e => { if (swallowClick) consume(e); };
  const key = e => {
    if (!captureEscape || !isOpen() || !isFront(true) || e.key !== 'Escape' || isComposingKey(e)) return;
    consume(e);
    if (!escape || escape(e) !== false) finish();
  };
  doc.addEventListener('pointerdown', pointer, true);
  doc.addEventListener('click', click, true);
  doc.addEventListener('pointerup', up, true);
  doc.addEventListener('keydown', key, true);
  function detach() {
    doc.removeEventListener('pointerdown', pointer, true);
    doc.removeEventListener('click', click, true);
    doc.removeEventListener('pointerup', up, true);
  }
  return () => {
    if (disposed) return;
    disposed = true;
    if (stacked) stack.splice(stack.indexOf(layer), 1);
    if (!swallowClick) detach();
    doc.removeEventListener('keydown', key, true);
  };
}
