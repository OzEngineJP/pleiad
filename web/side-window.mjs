import { inMobileShell } from './remote-shell.mjs';

const restoreKey = 'pleiad.sidePanel';
const page = '/side-panel.html';

export function createSideWindow({ preview, title, resume, bind, signal }) {
  let child, pending, cleanup;
  const desktop = Boolean(window.plyDesktop);
  const detached = () => Boolean(child);
  const focus = () => {
    if (!child || child.closed) return false;
    child.focus();
    return true;
  };

  function release(closePanel) {
    if (!child) return;
    const win = child;
    child = null;
    delete window.sidePanelDocument;
    cleanup();
    document.body.classList.remove('side-panel-detached');
    if (closePanel) preview.close(false);
    preview.moveTo(document);
    if (!win.closed) win.close();
  }

  function attach(win) {
    if (child === win && preview.element.ownerDocument === win.document) return;
    if (child && child !== win) return;
    pending = null;
    cleanup?.();
    child = win;
    const doc = win.document;
    // メインを読み直しても残るデスクトップの窓から、以前の描画を外す。
    doc.body.replaceChildren();
    document.body.classList.add('side-panel-detached');
    const styles = new Map();
    function sync() {
      for (const attr of document.documentElement.attributes) doc.documentElement.setAttribute(attr.name, attr.value);
      doc.documentElement.classList.add('side-window');
      doc.body.classList.toggle('browser-unify', document.body.classList.contains('browser-unify'));
      for (const source of document.head.querySelectorAll('style,link[rel=stylesheet]')) {
        if (styles.has(source)) continue;
        const copy = source.cloneNode(true);
        if (source.href) copy.href = source.href;
        doc.head.append(copy);
        styles.set(source, copy);
      }
      for (const [source, copy] of styles) if (!source.isConnected) { copy.remove(); styles.delete(source); }
    }
    const observer = new MutationObserver(sync);
    observer.observe(document.head, { childList: true });
    observer.observe(document.documentElement, { attributes: true });
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    sync();
    const unbind = bind(doc);
    const hide = () => {
      // ブラウザーの小窓はメインの再読み込みでも閉じる。
      if (child === win) release(true);
    };
    win.addEventListener('pagehide', hide);
    win.addEventListener('resize', preview.layout);
    cleanup = () => {
      observer.disconnect();
      unbind();
      win.removeEventListener('pagehide', hide);
      win.removeEventListener('resize', preview.layout);
      for (const copy of styles.values()) copy.remove();
    };
    window.sidePanelDocument = doc;
    doc.title = title();
    preview.moveTo(doc);
    if (!preview.panelState()) resume();
  }

  function accept(win) {
    if (win.opener !== window || win.location.origin !== location.origin || win.location.pathname !== page) return;
    if (win === pending || desktop) attach(win);
  }
  window.attachSidePanel = accept;
  window.addEventListener('pagehide', () => {
    if (child || pending) sessionStorage.setItem(restoreKey, '1');
    if (desktop) cleanup?.();
    else { pending?.close(); release(false); }
  }, { signal });
  signal.addEventListener('abort', () => {
    if (window.attachSidePanel === accept) delete window.attachSidePanel;
    pending?.close();
    release(false);
  });
  async function move() {
    if (child) { release(false); window.focus(); return; }
    if (pending && !pending.closed) { pending.focus(); return; }
    const pip = window.documentPictureInPicture;
    if (!desktop && pip?.requestWindow) {
      try {
        const win = await pip.requestWindow({ width: 720, height: 860, disallowReturnToOpener: true });
        if (signal.aborted || child) win.close();
        else attach(win);
      } catch { /* 許可されなければ元の欄を保つ */ }
    } else {
      pending = window.open(page, 'pleiad-side-panel', 'popup,width=720,height=860');
    }
  }

  return {
    move, focus, detached, close: () => release(true), panelClosed: () => release(false),
    available: () => !inMobileShell() && !preview.mounted(),
    update() { if (child) child.document.title = title(); },
    restore() {
      if (!sessionStorage.getItem(restoreKey)) return;
      sessionStorage.removeItem(restoreKey);
      if (!desktop && !child) resume();
    },
  };
}
