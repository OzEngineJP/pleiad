// 動かせるウィンドウを画面に描く部品。状態（位置・大きさ・最小化・最大化・重なり順）は web/window-model.mjs が持ち、
// ここはそれを DOM にして、帯のドラッグ・右下の隅のリサイズ・ボタン・ダブルクリックの最大化を、モデルの操作に変える。
//
// 使い道: Plus のブラウザーで、土台（クラウドのホスト）の上に、ほかの PC のホストを窓のように浮かべる（web/plus-host-windows.mjs）。
// 窓の中身（iframe・案内）は呼ぶ側が body(id) に入れる。ここは中身を知らない。
//   - 帯: ⇄ ホスト名（等幅）・状態の文字（「ホストがオフライン」など）・最小化・最大化・閉じる。最小化は ‹ に変わって帯の左へ
//   - 700px 以下: 窓は全画面のシート（動かす・大きさを変える・最大化は無い）。前に出ている 1 枚だけが見える。‹ は最小化（土台へ戻る）
//   - 前に出ていない窓は、中身の上に透明の膜を置き、押すと前へ出す（iframe の中のクリックは親に届かないため）
//   - 最小化・最大化の窓に隠れた窓は content-visibility:hidden にして描かない（接続は保つ）
//   - 窓は layer（pointer-events: none）の中に置く。窓の外のクリックは下の画面へ通る
import { t as translate } from './i18n.mjs';
import { el, icon } from './dom.mjs';

const SWAP = 'M4 8h13l-3-3M20 16H7l3 3';
const ICONS = {
  min: 'M5 18h14',
  max: 'M5 5h14v14H5z',
  restore: 'M8 8V5h11v11h-3M5 8h11v11H5z',
  close: 'M6 6l12 12M18 6 6 18',
  back: 'M15 5l-7 7 7 7',
};
/** 窓の z-index の下限（土台の画面・脇より上、メニューや案内の面より下） */
const Z_BASE = 40;

/**
 * @param {object} o
 * @param {ReturnType<typeof import('./window-model.mjs').createWindowModel>} o.model
 * @param {HTMLElement} o.root  窓を置く面（呼ぶ側が画面に付ける。position: absolute; inset: 0 のもの）
 * @param {() => boolean} [o.narrow]  狭い画面（全画面のシート）か
 * @param {(id: string) => void} [o.onClose]  閉じるボタン（呼ぶ側が接続を切ってから model.close する。無ければ model.close）
 * @param {(id: string) => void} [o.onFocus]  窓を前に出した（押された）とき
 */
export function createWindowLayer({ model, root, narrow = () => false, onClose, onFocus, t = translate }) {
  root.classList.add('win-layer');
  /** @type {Map<string, { root: HTMLElement, host: HTMLElement, state: HTMLElement, body: HTMLElement, max: HTMLButtonElement, off: () => void }>} */
  const views = new Map();
  const states = new Map();

  function button(kind, label, cls) {
    const b = el('button', `wbtn ${cls}`);
    b.type = 'button';
    b.dataset.w = kind;
    b.title = label;
    b.setAttribute('aria-label', label);
    return b;
  }

  function build(id) {
    const win = el('div', 'win');
    win.dataset.host = id;
    win.setAttribute('role', 'group');
    const bar = el('div', 'win-bar');
    const back = button('min', t('app.hostWindow.back'), 'back');
    back.append(icon(ICONS.back));
    const swap = icon(SWAP);
    swap.classList.add('s');
    const host = el('span', 'host'), state = el('span', 'state');
    const spacer = el('span', 'sp');
    const min = button('min', t('app.hostWindow.minimize'), 'mn');
    min.append(icon(ICONS.min));
    const max = button('max', t('app.hostWindow.maximize'), 'mx');
    max.append(icon(ICONS.max));
    const close = button('close', t('app.hostWindow.close'), 'x');
    close.append(icon(ICONS.close));
    bar.append(back, swap, host, state, spacer, min, max, close);
    const body = el('div', 'win-body');
    // 前に出ていない窓の膜（押すと前へ。窓の中身の iframe は、押しても親に届かない）
    const shield = el('div', 'win-shield');
    body.append(shield);
    const grip = el('div', 'win-grip');
    win.append(bar, body, grip);

    win.addEventListener('pointerdown', () => { if (model.front !== id || model.get(id)?.min) { model.focus(id); onFocus?.(id); } }, true);
    bar.addEventListener('click', event => {
      const target = event.target?.closest?.('[data-w]');
      if (!target) return;
      event.stopPropagation();
      if (target.dataset.w === 'min') model.minimize(id);
      else if (target.dataset.w === 'max') model.toggleMax(id);
      else if (onClose) onClose(id); else model.close(id);
    });
    bar.addEventListener('dblclick', event => {
      if (!event.target?.closest?.('[data-w]') && !narrow()) model.toggleMax(id);
    });

    // 帯をつかんで動かす・隅をつかんで大きさを変える（最大化・狭い画面では何もしない）
    const offs = [
      track(bar, id, (from, dx, dy) => model.move(id, from.x + dx, from.y + dy)),
      track(grip, id, (from, dx, dy) => model.resize(id, from.w + dx, from.h + dy)),
    ];
    const view = { root: win, host, state, body, max, off: () => offs.forEach(off => off()) };
    root.append(win);
    return view;
  }

  function track(target, id, apply) {
    const down = event => {
      if (event.button > 0 || event.target?.closest?.('[data-w]')) return;
      const win = model.get(id);
      if (!win || win.max || narrow()) return;
      event.preventDefault();
      target.setPointerCapture?.(event.pointerId);
      const from = { x: win.x, y: win.y, w: win.w, h: win.h };
      const sx = event.clientX, sy = event.clientY;
      root.classList.add('moving');
      const move = ev => apply(from, ev.clientX - sx, ev.clientY - sy);
      const stop = () => {
        root.classList.remove('moving');
        target.removeEventListener('pointermove', move);
        target.removeEventListener('pointerup', stop);
        target.removeEventListener('pointercancel', stop);
        target.removeEventListener('lostpointercapture', stop);
      };
      target.addEventListener('pointermove', move);
      target.addEventListener('pointerup', stop);
      target.addEventListener('pointercancel', stop);
      target.addEventListener('lostpointercapture', stop);
    };
    target.addEventListener('pointerdown', down);
    return () => target.removeEventListener('pointerdown', down);
  }

  /** モデルの中身を画面に合わせる */
  function sync() {
    const wide = !narrow();
    const list = model.list();
    for (const id of [...views.keys()]) {
      if (list.some(win => win.id === id)) continue;
      const gone = views.get(id);
      gone.off();
      gone.root.remove();
      views.delete(id);
      states.delete(id);
    }
    const stack = model.stack();
    for (const win of list) {
      const view = views.get(win.id) ?? (views.set(win.id, build(win.id)), views.get(win.id));
      const node = view.root;
      node.classList.toggle('front', win.front);
      node.classList.toggle('max', win.max && wide);
      node.classList.toggle('min', win.min);
      // 狭い画面では、前に出ている 1 枚だけを見せる（土台が前のときは、窓は全部しまう）
      const behind = !wide && model.front !== win.id;
      node.toggleAttribute('data-behind', behind);
      node.toggleAttribute('data-paused', behind || model.hidden(win.id, !wide));
      node.style.left = `${win.x}px`;
      node.style.top = `${win.y}px`;
      node.style.width = `${win.w}px`;
      node.style.height = `${win.h}px`;
      node.style.zIndex = String(Z_BASE + stack.indexOf(win.id));
      view.host.textContent = win.label;
      view.host.title = win.label;
      view.state.textContent = states.get(win.id) ?? '';
      view.state.hidden = !states.get(win.id);
      node.setAttribute('aria-label', win.label);
      const full = win.max && wide;
      view.max.title = full ? t('app.hostWindow.restore') : t('app.hostWindow.maximize');
      view.max.setAttribute('aria-label', view.max.title);
      view.max.replaceChildren(icon(full ? ICONS.restore : ICONS.max));
    }
    root.toggleAttribute('data-open', views.size > 0);
  }

  const stop = model.subscribe(sync);
  const onResize = () => model.fit();
  const win = globalThis.window;
  win?.addEventListener?.('resize', onResize);
  sync();

  return {
    root,
    /** 窓の中身を入れる面（窓がモデルに無ければ null） */
    body: id => views.get(id)?.body ?? null,
    /** 帯の状態の文字（空で消す） */
    setState(id, text) {
      if (text) states.set(id, text); else states.delete(id);
      const view = views.get(id);
      if (!view) return;
      view.state.textContent = text || '';
      view.state.hidden = !text;
    },
    /** 狭い・広いが変わったとき（画面の向き・幅）に描き直す */
    refresh: sync,
    dispose() {
      stop();
      win?.removeEventListener?.('resize', onResize);
      for (const view of views.values()) { view.off(); view.root.remove(); }
      views.clear();
    },
  };
}
