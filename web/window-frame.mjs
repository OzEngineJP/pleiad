// 窓の位置と重なり順は window-model.mjs が持つ。iframe や案内は呼び出し側が body(id) に入れる。
import { t as translate } from './i18n.mjs';
import { presentWindowLayer } from './generated/react.mjs';

const Z_BASE = 40;

/**
 * @param {object} o
 * @param {ReturnType<typeof import('./window-model.mjs').createWindowModel>} o.model
 * @param {HTMLElement} o.root
 * @param {() => boolean} [o.narrow] 狭い画面（全画面のシート）か
 * @param {(id: string) => void} [o.onClose] 呼び出し側で接続を切ってから窓を閉じる
 * @param {(id: string) => void} [o.onFocus] 窓を前に出したとき
 */
export function createWindowLayer({ model, root, narrow = () => false, onClose, onFocus, t = translate }) {
  root.classList.add('win-layer');
  const bodies = new Map();
  const states = new Map();
  let activeDrag = null;

  function drag(id, event, resize) {
    if (event.button > 0 || event.target?.closest?.('[data-w]')) return;
    const current = model.get(id);
    if (!current || current.max || narrow()) return;
    const { x, y, w, h } = current;
    event.preventDefault();
    activeDrag?.stop();
    const target = event.currentTarget;
    target.setPointerCapture?.(event.pointerId);
    const sx = event.clientX, sy = event.clientY;
    root.classList.add('moving');
    const move = ev => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      if (resize) model.resize(id, w + dx, h + dy);
      else model.move(id, x + dx, y + dy);
    };
    const ends = ['pointerup', 'pointercancel', 'lostpointercapture'];
    const stop = () => {
      root.classList.remove('moving');
      target.removeEventListener('pointermove', move);
      for (const type of ends) target.removeEventListener(type, stop);
      activeDrag = null;
    };
    activeDrag = { id, stop };
    target.addEventListener('pointermove', move);
    for (const type of ends) target.addEventListener(type, stop);
  }

  const presentation = presentWindowLayer(root, {
    focus(id) {
      if (model.front === id && !model.get(id)?.min) return;
      model.focus(id);
      onFocus?.(id);
    },
    close: onClose ?? (id => model.close(id)),
    minimize: id => model.minimize(id),
    toggleMax(id, fromTitle) { if (!fromTitle || !narrow()) model.toggleMax(id); },
    drag,
    body(id, node) { if (node) bodies.set(id, node); else bodies.delete(id); },
  });

  function sync() {
    const narrowView = narrow();
    const stack = model.stack();
    const list = model.list();
    for (const id of bodies.keys()) if (!model.has(id)) states.delete(id);
    if (activeDrag && !model.has(activeDrag.id)) activeDrag.stop();
    const views = list.map(win => {
      const behind = narrowView && model.front !== win.id;
      return { ...win, state: states.get(win.id) ?? '', max: win.max && !narrowView,
        behind, paused: behind || model.hidden(win.id, narrowView), zIndex: Z_BASE + stack.indexOf(win.id) };
    });
    root.toggleAttribute('data-open', views.length > 0);
    presentation.draw(views, {
      back: t('app.hostWindow.back'), minimize: t('app.hostWindow.minimize'),
      maximize: t('app.hostWindow.maximize'), restore: t('app.hostWindow.restore'), close: t('app.hostWindow.close'),
    });
  }

  const stop = model.subscribe(sync);
  const onResize = () => model.fit();
  const win = globalThis.window;
  win?.addEventListener?.('resize', onResize);
  sync();

  return {
    root,
    body: id => bodies.get(id) ?? null,
    setState(id, text) {
      if (text) states.set(id, text); else states.delete(id);
      if (model.has(id)) sync();
    },
    refresh: sync,
    dispose() {
      stop();
      activeDrag?.stop();
      win?.removeEventListener?.('resize', onResize);
      presentation.dispose();
    },
  };
}
