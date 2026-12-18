'use strict';
// プレビューの窓の view（つなぎ先の画面から開いたタブ。desktop/preview-windows.cjs の viewTab）の preload。docs/specs/desktop.md
// つなぎ先のファイルのページ（/_pleiad/s/<会話>/<ページ>）に、頼みの口 pleiadPage・plyPage（web/pages/bridge.mjs が使う）と、
// 窓の view で開いている印 pleiadPreviewView（bridge.mjs がコメントの道具の条件を、開いたつなぎ先の画面の中継から聞く）だけを渡す。
// 頼みは main が送り元のフレームと行き先（そのホストのプロキシの origin）を確かめて、そのタブを開いたつなぎ先の画面へ渡す。
// 返事は pleiad:page-result の事件でページへ返す。隔離のページ（HTML・可視化）と、ほかの行き先には何も出さない。
// sandbox の preload は electron のほかを require できない。
const { contextBridge, ipcRenderer } = require('electron');

const PAGE = /^\/_pleiad\/s\/[^/]+\/[^/]+$/;
const REQUEST_MAX = 65536;

if (location.protocol === 'http:' && location.hostname === '127.0.0.1' && PAGE.test(location.pathname)) {
  // 送るだけで値は返さない（bridge.mjs の requestResult は、返事の事件を待つ）
  const send = message => { if (typeof message === 'string' && message.length <= REQUEST_MAX) ipcRenderer.send('pleiad:preview-view-page', message); };
  contextBridge.exposeInMainWorld('pleiadPage', send);
  contextBridge.exposeInMainWorld('plyPage', send);
  contextBridge.exposeInMainWorld('pleiadPreviewView', true);
  ipcRenderer.on('pleiad:preview-view-result', (_event, detail) => {
    window.dispatchEvent(new CustomEvent('pleiad:page-result', { detail }));
  });
}
