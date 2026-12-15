'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { placement } = require('./panel-window.cjs');
const { windows } = require('../core/call/contract.mjs');

const origin = 'https://call.invalid';
const eventName = 'callWindow.event';
const displayReadyLimit = 15000;
const parse = (type, data) => windows['callWindow.' + type].safeParse(data).data;

// 所有画面の Cookie もホストへの接続口もない、一時セッションで同梱物だけを読む。
function displaySession(session) {
  const display = session.fromPartition('call-display');
  const root = path.resolve(__dirname, '../web');
  display.setPermissionRequestHandler((_, __, reply) => reply(false));
  display.setPermissionCheckHandler(() => false);
  display.protocol.handle('https', ({ url }) => {
    const u = new URL(url);
    if (u.origin !== origin) return Response.error();
    if (u.pathname === '/') {
      const nonce = randomUUID();
      const links = fs.readFileSync(path.join(root, 'generated/styles.links'), 'utf8');
      return new Response(`<!doctype html><meta charset="utf-8"><title>Pleiad</title>
        <link rel="stylesheet" href="/tokens.css"><link rel="stylesheet" href="/style.css">
        <link rel="stylesheet" href="/voice.css"><link rel="stylesheet" href="/call.css">${links}
        <script nonce="${nonce}" type="importmap">{"imports":{"i18next":"/vendor/i18next.mjs","@tanstack/query-core":"/generated/query.mjs"}}</script>
        <script nonce="${nonce}" type="module">
          import { mountCallWindow } from '/generated/react.mjs';
          mountCallWindow(document.body, window.callWindow, document.documentElement);
        </script><body style="margin:0"></body>`,
      { headers: { 'Content-Type': 'text/html', 'Content-Security-Policy':
        "default-src 'self'; script-src 'self' 'nonce-" + nonce + "'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-src 'none'; object-src 'none'" } });
    }
    if (!/^\/[\w./-]+\.(mjs|js|css|json|woff2|svg|png)$/.test(u.pathname)) return Response.error();
    const file = u.pathname === '/vendor/i18next.mjs'
      ? path.join(path.dirname(require.resolve('i18next')), '../esm/i18next.js')
      : path.join(root, u.pathname);
    return require('electron').net.fetch(pathToFileURL(file).href);
  });
  return display;
}

function attachCallWindows({ ipcMain, BrowserWindow, screen, session, trust, file }) {
  const active = new Map();
  let display;

  ipcMain.handle('callWindow.open', (event, request) => {
    const owner = trust.check(event, ['local', 'remote']);
    const { hostId, callId, mode } = windows['callWindow.open'].parse(request);
    if (owner.kind === 'remote' && owner.hostId !== hostId) throw new Error('Invalid host');
    const contents = event.sender;
    const prev = active.get(contents);
    if (prev?.ref.callId === callId && prev.hostId === hostId) {
      prev.resize(mode);
      prev.child.focus();
      return prev.ref;
    }
    prev?.child.destroy();
    const ref = { windowId: randomUUID(), callId };
    let saved;
    try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* 初回・破損 */ }
    let bounds = placement(owner.window.getBounds(), screen, saved);
    const child = new BrowserWindow({
      ...bounds, show: false, autoHideMenuBar: true,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false,
        backgroundThrottling: false, session: display ??= displaySession(session),
        preload: path.join(__dirname, 'call-window-preload.cjs'),
        additionalArguments: ['--call-window=' + encodeURIComponent(JSON.stringify(ref))] },
    });
    const wc = child.webContents;
    trust.register(child, { kind: 'call', origin });
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', e => e.preventDefault());
    wc.setAudioMuted(true);
    const destroy = () => { if (!child.isDestroyed()) child.destroy(); };
    const navigate = (details, _url, inPlace, legacyMainFrame) => {
      const main = details?.isMainFrame ?? legacyMainFrame ?? true;
      const same = details?.isSameDocument ?? Boolean(inPlace);
      if (main && !same) destroy();
    };
    contents.on('did-start-navigation', navigate);
    contents.on('render-process-gone', destroy);
    contents.once('destroyed', destroy);
    wc.once('render-process-gone', destroy);
    const notify = (type, data) => {
      if (!contents.isDestroyed()) contents.send(eventName, ref, type, data);
    };
    let current;
    function resize(next) {
      if (state.picker) next = 'full';
      if (current === next) return;
      if (child.isMinimized()) child.restore();
      const mini = next === 'mini';
      if (current === 'full') bounds = child.getNormalBounds();
      current = next;
      child.setAlwaysOnTop(mini);
      child.setMinimizable(!mini);
      child.setMinimumSize(mini ? 0 : 360, mini ? 0 : 420);
      child.setResizable(!mini);
      if (mini) {
        if (child.isMaximized()) child.unmaximize();
        const area = screen.getDisplayMatching(bounds).workArea;
        child.setContentSize(320, 318);
        const [w, h] = child.getSize();
        child.setPosition(area.x + area.width - w, area.y + area.height - h);
      } else child.setBounds(bounds);
    }
    const timeout = setTimeout(destroy, displayReadyLimit);
    const state = { ref, owner, contents, child, hostId, notify, resize, timeout, view: null, faceBytes: 0 };
    active.set(contents, state);
    child.on('minimize', () => {
      if (state.picker) return child.restore();
      resize('mini');
      notify('action', { ...ref, requestId: randomUUID(), action: 'minimize', value: null });
    });
    child.on('close', () => {
      if (current === 'full') bounds = child.getNormalBounds();
      const display = screen.getDisplayMatching(bounds).id;
      try { fs.writeFileSync(file, JSON.stringify({ ...bounds, display })); } catch { /* 任意の位置 */ }
    });
    child.once('closed', () => {
      clearTimeout(timeout);
      contents.off('did-start-navigation', navigate);
      contents.off('render-process-gone', destroy);
      contents.off('destroyed', destroy);
      if (active.get(contents) === state) active.delete(contents);
      notify('closed', ref);
    });
    resize(mode);
    child.loadURL(origin + '/').catch(destroy);
    return ref;
  });

  function route(event, ref, childSide) {
    const entry = trust.find(event, childSide ? ['call'] : ['local', 'remote']);
    if (!entry) return;
    const state = childSide ? [...active.values()].find(s => s.child === entry.window) : active.get(event.sender);
    if (!state || state.ref.windowId !== ref?.windowId || state.ref.callId !== ref.callId) return;
    const { contents, owner } = state;
    if (contents.isDestroyed() || trust.find({ sender: contents, senderFrame: contents.mainFrame }, [owner.kind]) !== owner) return;
    return state;
  }

  ipcMain.on('callWindow.child', (event, ref, type, data) => {
    const s = route(event, ref, true);
    if (!s || !['ready', 'action', 'media', 'picked'].includes(type)) return;
    const message = parse(type, data);
    if (!message || message.windowId !== ref.windowId || message.callId !== ref.callId) return;
    if (type === 'media' && !videoOnly(message, 'answer')) return s.child.close();
    if (type === 'picked') {
      if (message.requestId !== s.picker?.requestId || (message.id !== null && !s.picker.ids.has(message.id))) return;
      s.picker.ids.clear();
    }
    if (type === 'ready') s.view = null;
    s.notify(type, message);
  });

  ipcMain.on('callWindow.owner', (event, ref, type, data) => {
    const s = route(event, ref, false);
    if (!s) return;
    const send = (name, body) => s.child.webContents.send(eventName, name, body);
    if (type === 'view' || type === 'patch') {
      const patch = type === 'patch';
      if (patch && (!s.view || data?.revision !== s.view.revision + 1)) {
        s.notify('ready', s.ref);
        return;
      }
      const view = parse('view', patch ? { ...s.view, ...data } : data);
      if (!view || view.windowId !== ref.windowId || view.callId !== ref.callId) {
        s.child.close();
        return;
      }
      s.view = view;
      clearTimeout(s.timeout);
      s.resize(view.mode);
      send(type, patch ? Object.fromEntries(Object.keys(data).map(k => [k, view[k]])) : view);
      if (!s.child.isVisible()) s.child.showInactive();
      return;
    }
    if (type === 'picker') {
      const picker = parse(type, data);
      if (picker === undefined || (picker && !s.view)) {
        if (s.picker) s.notify('picked', { ...s.ref, requestId: s.picker.requestId, id: null });
        return;
      }
      const opening = picker && picker.requestId !== s.picker?.requestId;
      s.picker = picker && { requestId: picker.requestId, ids: new Set(picker.sources?.map(source => source.id)) };
      if (s.view) s.resize(s.view.mode);
      if (opening) {
        if (s.child.isMinimized()) s.child.restore();
        s.child.show();
        s.child.focus();
      }
      send(type, picker);
      return;
    }
    if (type === 'faces') {
      if (!s.view || !Array.isArray(data) || data.length > 128) return;
      let total = s.faceBytes;
      const faces = [];
      for (const item of data) {
        const { uid, version, src } = item ?? {};
        if (uid !== null && (typeof uid !== 'string' || !uid || uid.length > 256)) return;
        if (!Number.isSafeInteger(version) || version < 0 || typeof src !== 'string') return;
        total += src.length;
        if (src.length > 512 * 1024 || total > 4 * 1024 * 1024
          || !/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/.test(src)) return;
        faces.push({ uid, version, src });
      }
      s.faceBytes = total;
      send(type, faces);
      return;
    }
    if (type === 'appearance') {
      send(type, { lang: data?.lang === 'en' ? 'en' : 'ja', theme: data?.theme === 'dark' ? 'dark' : 'light' });
      return;
    }
    if (!['end', 'result', 'media'].includes(type)) return;
    const message = parse(type, data);
    if (!message) return;
    if (type === 'end') {
      if (message.callId === ref.callId) s.child.close();
      return;
    }
    if (type === 'media') {
      if (message.windowId !== ref.windowId || message.callId !== ref.callId) return;
      if (!videoOnly(message, 'offer')) return s.child.close();
    }
    send(type, message);
  });
}

// ICE の収集後に一括で送る。音声・データ・中継の候補は使わない。
function videoOnly({ description }, type) {
  if (description?.type !== type || /^m=(?!video )/m.test(description.sdp)) return false;
  const local = new Set(Object.values(require('node:os').networkInterfaces()).flat().map(item => item.address));
  const candidates = description.sdp.split(/\r?\n/).filter(line => line.startsWith('a=candidate:'));
  return candidates.length > 0 && candidates.every(line => {
    const fields = line.split(' ');
    // Chromium は機器の許可を持たない窓で IP を一時的な mDNS 名に隠す。
    return fields[6] === 'typ' && fields[7] === 'host'
      && (local.has(fields[4]) || /^[\da-f-]+\.local$/i.test(fields[4]));
  });
}

module.exports = { attachCallWindows };
