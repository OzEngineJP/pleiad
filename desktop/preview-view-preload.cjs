'use strict';
// プレビューの窓の view（別ホストのページ。desktop/preview-windows.cjs の viewTab）の preload。docs/specs/desktop.md
// つなぎ先のファイルのページ（/_pleiad/s/<会話>/<ページ>）に、頼みの口 pleiadPage・plyPage（web/pages/bridge.mjs が使う）と、
// 窓の view で開いている印 pleiadPreviewView（bridge.mjs がコメントの道具の条件を、主の画面の中継から聞く）だけを渡す。
// 頼みは main が送り元のフレームと行き先（そのホストのプロキシの origin）を確かめて、そのタブのホストを付けて主の画面へ渡す。
// 返事は pleiad:page-result の事件でページへ返す。隔離のページ（HTML・可視化）と、ほかの行き先には何も出さない。
// sandbox の preload は electron のほかを require できない。
const { contextBridge, ipcRenderer } = require('electron');

const PAGE = /^\/_pleiad\/s\/[^/]+\/[^/]+$/;
const REQUEST_MAX = 65536;
const WINDOW_ACTIONS = new Set(['hello', 'toPanel', 'max', 'close']);

if (location.protocol === 'http:' && location.hostname === '127.0.0.1' && PAGE.test(location.pathname)) {
  // 送るだけで値は返さない（bridge.mjs の requestResult は、返事の事件を待つ）
  const send = message => { if (typeof message === 'string' && message.length <= REQUEST_MAX) ipcRenderer.send('pleiad:preview-view-page', message); };
  contextBridge.exposeInMainWorld('pleiadPage', send);
  contextBridge.exposeInMainWorld('plyPage', send);
  contextBridge.exposeInMainWorld('pleiadPreviewView', true);
  contextBridge.exposeInMainWorld('pleiadPreviewWindow', action => {
    if (WINDOW_ACTIONS.has(action)) ipcRenderer.send('pleiad:preview-view-window', action);
  });
  ipcRenderer.on('pleiad:preview-view-result', (_event, detail) => {
    window.dispatchEvent(new CustomEvent('pleiad:page-result', { detail }));
  });
  ipcRenderer.on('pleiad:preview-view-window', (_event, detail) => {
    window.dispatchEvent(new CustomEvent('pleiad:preview-window', { detail }));
  });
  // 主の画面から開いた別ホストのページは、主の画面と partition も origin も違うので、コメント類の BroadcastChannel が届かない。
  // このページの origin の知らせを main へ写し、主の画面の知らせをここへ流す（どの view のものを通すかは main、中身の検査は主の画面の web/host-page-frame.mjs）
  const channels = new Map();
  for (const name of ['pleiad-preview-comments', 'pleiad-preview-ink', 'pleiad-preview-paper', 'pleiad-preview-shot', 'pleiad.preview']) {
    const channel = new BroadcastChannel(name);
    channel.addEventListener('message', async event => {
      let data = event.data;
      // Blob は IPC を通らないので、中身のバイトにして渡す（送るときに添える PNG）
      if (data?.blob instanceof Blob) data = { ...data, blob: undefined, bytes: await data.blob.arrayBuffer() };
      ipcRenderer.send('pleiad:preview-view-channel', { channel: name, data });
    });
    channels.set(name, channel);
  }
  ipcRenderer.on('pleiad:preview-view-channel', (_event, message) => channels.get(message?.channel)?.postMessage(message.data));
}
