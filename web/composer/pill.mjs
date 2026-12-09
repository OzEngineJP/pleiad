// スマホ（700px 以下）の入力欄の丸（承認済み 2026-12-09。temporary/mockups/composer-header-unify.html の案 A、docs/design-system.md「入力欄と上端」）。
// 空で触っていない間は高さ 52px の丸（左に ＋、字の欄の案内、右端に通話）。欄の中に焦点が入ると snappy のばねで広い箱（98px〜）へ広がる。
// 書きかけがある間・通話中・欄の面（添付・送信の日時）を開いている間は広いまま。送って外を押すと丸に戻る。
// 動きの途中の値は cbox の --pill-t（0 = 丸、1 = 広い。ばねなので 1 を少し越える）。高さは動いている間だけここで毎フレーム書く
// （CSS の高さの補間は Safari で崩れるので使わない）。動きを減らす設定ではその場で替わる（web/motion.mjs の reducedMotion）。
// cbox.dataset.pill（closed / open）は 700px 以下の間だけ付ける。広い幅では何も変えない
import { createSpring } from '../motion.mjs';

const ROUND = 52;   // 丸の高さ（px）
// 字の欄の上下に出る行（シェルの見出し・↑ の呼び出し・下書きの失敗・案内・差し込み口の中身）は丸に収まらない
const ROWS = '.shell-head,.recall-row,.draft-fail,.slash-hint,.composer-slot';

/**
 * @param {{ form: HTMLElement, cbox: HTMLElement, prompt: HTMLElement }} o
 * @returns {() => void} 外す
 */
export function attachPill({ form, cbox, prompt }) {
  if (typeof matchMedia !== 'function') return () => {};
  const phone = matchMedia('(max-width:700px)');
  let open = null;   // 今の向き先（null は外している）
  let wide = ROUND;   // 広いときの高さ（動き始めに測る）
  let blurTimer = 0;
  const expanded = new Set();   // 欄の中で面を開いている押し口（aria-expanded の変化から覚える）
  const spring = createSpring(0, { preset: 'snappy', epsilon: 0.002, onUpdate: paint, onFail: settle });

  function paint(t) {
    cbox.style.setProperty('--pill-t', String(Math.round(t * 1000) / 1000));
    if (cbox.classList.contains('pill-moving')) cbox.style.height = `${ROUND + (wide - ROUND) * t}px`;
  }
  function settle() {
    cbox.classList.remove('pill-moving');
    cbox.style.height = '';
  }
  // 広げておく理由: 欄の中に焦点（右端の通話は押すと消えるので数えない）・書きかけ・通話中・欄の面が開いている
  function wants() {
    const active = document.activeElement;
    if (active instanceof Element && form.contains(active) && !active.closest('.vc-pillcall')) return true;
    if (prompt.dataset.empty === 'false') return true;
    if (form.classList.contains('vc-in-call')) return true;
    if ([...expanded].some(node => node.isConnected && cbox.contains(node) && node.getAttribute('aria-expanded') === 'true')) return true;
    return [...cbox.children]
      .some(node => node instanceof HTMLElement && node.matches(ROWS) && !node.hidden && node.offsetHeight > 0);
  }
  // 広いときの自然な高さ（字の欄の余白は広い形で測る。動いている間の印を外して、広いときの最小の高さも効かせる）
  function measureWide() {
    const keep = cbox.style.getPropertyValue('--pill-t');
    const moving = cbox.classList.contains('pill-moving');
    cbox.classList.remove('pill-moving');
    cbox.style.setProperty('--pill-t', '1');
    cbox.style.height = '';
    const height = cbox.offsetHeight;
    cbox.style.setProperty('--pill-t', keep);
    if (moving) cbox.classList.add('pill-moving');
    return Math.max(ROUND, height);
  }
  function move(next) {
    const first = open == null;
    open = next;
    if (first) {
      cbox.dataset.pill = next ? 'open' : 'closed';
      settle();
      spring.set(next ? 1 : 0);
      return;
    }
    const current = cbox.offsetHeight;
    cbox.dataset.pill = next ? 'open' : 'closed';
    if (next) wide = measureWide();
    else if (!spring.moving) wide = Math.max(ROUND, current);
    cbox.classList.add('pill-moving');
    paint(spring.value);
    spring.to(next ? 1 : 0, { onEnd: settle });
  }
  function off() {
    if (open == null) return;
    open = null;
    spring.stop();
    settle();
    delete cbox.dataset.pill;
    cbox.style.removeProperty('--pill-t');
  }
  function sync() {
    if (!phone.matches) { off(); return; }
    const next = wants();
    if (next !== open) move(next);
  }
  // 焦点が欄の中の別の所へ移るときは、移った後で決める（間に「外」を挟んで縮みかけない）
  const onFocusOut = () => { clearTimeout(blurTimer); blurTimer = setTimeout(sync, 0); };
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.attributeName !== 'aria-expanded' || !(record.target instanceof Element)) continue;
      if (record.target.getAttribute('aria-expanded') === 'true') expanded.add(record.target);
      else expanded.delete(record.target);
    }
    sync();
  });
  observer.observe(prompt, { attributes: true, attributeFilter: ['data-empty'] });
  observer.observe(form, { attributes: true, attributeFilter: ['class'] });
  observer.observe(cbox, { attributes: true, attributeFilter: ['aria-expanded', 'hidden', 'class'], subtree: true });
  for (const slot of cbox.children) if (slot.classList.contains('composer-slot')) observer.observe(slot, { childList: true });
  form.addEventListener('focusin', sync);
  form.addEventListener('focusout', onFocusOut);
  phone.addEventListener?.('change', sync);
  sync();

  return () => {
    clearTimeout(blurTimer);
    observer.disconnect();
    expanded.clear();
    form.removeEventListener('focusin', sync);
    form.removeEventListener('focusout', onFocusOut);
    phone.removeEventListener?.('change', sync);
    off();
  };
}
