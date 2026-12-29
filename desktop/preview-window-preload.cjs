'use strict';
// プレビューの窓（web/preview-window.html）の橋。窓の中の画面から main の窓の管理（preview-windows.cjs）へ話す。
const { contextBridge, ipcRenderer } = require('electron');

const on = (channel, listener) => { ipcRenderer.on(channel, (_, payload) => listener(payload)); };
const send = (channel, payload) => ipcRenderer.send(channel, payload);

contextBridge.exposeInMainWorld('previewWindow', {
  // Mac は左上に信号の 3 つ（閉じる・しまう・広げる）が重なるので、画面が帯の左にその分の空きを取る（web/preview-window.css）
  platform: process.platform,
  // 画面 → main
  ready: () => send('pleiad:preview-ready'),
  rendered: () => send('pleiad:preview-rendered'),
  strip: strip => send('pleiad:preview-strip', strip),
  pane: rect => send('pleiad:preview-pane', rect),
  active: id => send('pleiad:preview-active', id),
  tabInfo: info => send('pleiad:preview-tab-info', info),
  tabClosed: id => send('pleiad:preview-tab-closed', id),
  pin: pinned => send('pleiad:preview-pin', pinned),
  toPanel: id => send('pleiad:preview-to-panel', id),
  close: () => send('pleiad:preview-close'),
  maximize: () => send('pleiad:preview-maximize'),
  drag: request => send('pleiad:preview-drag', request),
  captured: reply => send('pleiad:preview-captured', reply),
  page: message => send('pleiad:preview-page', message),
  titleBar: colors => send('pleiad:preview-title-bar', colors),
  chrome: message => send('pleiad:preview-chrome', message),   // AI のブラウザーのタブの頼み（主の画面が中継する）
  overlay: on => send('pleiad:preview-overlay', on === true),  // メニューを出している間（view のタブを隠す。view は画面の上に重なるので）
  backdropReady: seq => send('pleiad:preview-backdrop-ready', seq),   // 隠す前の view の絵を敷き終えた（main が view を隠す）
  // main → 画面
  onAddTab: listener => on('pleiad:preview-add-tab', listener),
  onRemoveTab: listener => on('pleiad:preview-remove-tab', listener),
  onActivate: listener => on('pleiad:preview-activate', listener),
  onReorder: listener => on('pleiad:preview-reorder', listener),
  onHot: listener => on('pleiad:preview-hot', listener),
  onPinned: listener => on('pleiad:preview-pinned', listener),
  onMaximized: listener => on('pleiad:preview-maximized', listener),
  onBackdrop: listener => on('pleiad:preview-backdrop', listener),   // メニューの間 view の代わりに敷く絵（null で外す）
  onTabTitle: listener => on('pleiad:preview-tab-title', listener), // 別ホストの view の題の変化（iframe の watchTitle と同じ setTitle へ渡す）
  onCapture: listener => on('pleiad:preview-capture', listener),
  onPage: listener => on('pleiad:preview-page-reply', listener),
  onChrome: listener => on('pleiad:preview-chrome', listener),
});
