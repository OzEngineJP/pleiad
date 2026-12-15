// 入室・音声は元のページに置いたまま、MiniWindow の表示先だけを切り替える。
// renderMini(body, props) は同じ窓の更新に対応し、props が null なら表示を外す。
export function createCallPip({ host = window, controller, renderMini, onMode, stream }) {
  const doc = host.document;
  let view, pip, opening, disposed = false;
  const media = host.navigator?.mediaSession;

  function dispatch(input) {
    if (input.action === 'restore' || input.action === 'openChat' || input.action === 'openTask' || input.action === 'replySettings') host.focus();
    return controller.dispatch(input);
  }
  function paint() {
    renderMini(pip.document.body, { view, stream, dispatch });
  }
  function reset(mode) {
    opening = null;
    if (pip) {
      const old = pip;
      pip = null;
      renderMini(old.document.body, null);
      old.close();
    }
    onMode(mode);
  }
  async function open() {
    if (!view || pip || opening || disposed) return;
    const attempt = opening = {};
    try {
      const win = await host.documentPictureInPicture.requestWindow({ width: 320, height: 320 });
      if (opening !== attempt) { win.close(); return; }
      pip = win;
      const target = win.document;
      for (const sheet of doc.styleSheets) {
        if (sheet.ownerNode && !sheet.disabled) target.head.append(sheet.ownerNode.cloneNode(true));
      }
      for (const attr of ['lang', 'class', 'data-theme']) {
        const value = doc.documentElement.getAttribute(attr);
        if (value) target.documentElement.setAttribute(attr, value);
      }
      win.addEventListener('pagehide', () => {
        if (pip === win) reset(doc.hidden ? 'card' : 'page');
      }, { once: true });
      paint();
      onMode('pip');
    } catch {
      if (opening === attempt) reset('card');
    } finally {
      if (opening === attempt) opening = null;
    }
  }
  function visibility() {
    if (!view) return;
    if (doc.hidden) void open();
    else reset('page');
  }
  function automatic(handler) {
    try { media?.setActionHandler('enterpictureinpicture', handler); } catch { /* 未対応 */ }
  }
  function end() {
    view = null;
    automatic(null);
    reset('page');
  }
  const unsubscribe = controller.subscribe(next => {
    if (view && view.callId !== next.callId) end();
    if (!view) automatic(open);
    view = next;
    if (pip) paint();
  });
  doc.addEventListener('visibilitychange', visibility);
  return {
    open, onEnd: end,
    dispose() {
      disposed = true;
      unsubscribe();
      doc.removeEventListener('visibilitychange', visibility);
      end();
    },
  };
}
