'use strict';

const SIZE = { width: 720, height: 860 };
const MIN_SIZE = { width: 360, height: 420 };

function placeBeside(parent, area, size = SIZE) {
  const width = Math.max(Math.min(size.width, area.width), Math.min(MIN_SIZE.width, area.width));
  const height = Math.max(Math.min(size.height, parent.height, area.height), Math.min(MIN_SIZE.height, area.height));
  const right = area.x + area.width;
  const bottom = area.y + area.height;
  let x;
  if (parent.x + parent.width + width <= right) x = parent.x + parent.width;
  else if (parent.x - width >= area.x) x = parent.x - width;
  else x = parent.x + parent.width - width;
  x = Math.min(Math.max(x, area.x), right - width);
  const y = Math.min(Math.max(parent.y, area.y), bottom - height);
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

function placement(parent, screen, saved) {
  const area = saved && screen.getAllDisplays().find(d => d.id === saved.display)?.workArea;
  if (!area || ![saved.x, saved.y, saved.width, saved.height].every(Number.isSafeInteger)) {
    return placeBeside(parent, screen.getDisplayMatching(parent).workArea);
  }
  const width = Math.min(area.width, Math.max(MIN_SIZE.width, saved.width));
  const height = Math.min(area.height, Math.max(MIN_SIZE.height, saved.height));
  return {
    x: Math.max(area.x, Math.min(saved.x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(saved.y, area.y + area.height - height)),
    width, height,
  };
}

function attachPanelWindow(main, { screen, file, titleBar, origin, external, log }) {
  const fs = require('node:fs');
  let panel, openingBounds, hidden = false;
  const url = () => origin() + '/side-panel.html';
  const outside = ({ url }) => { external(url); return { action: 'deny' }; };
  main.webContents.setWindowOpenHandler(details => {
    if (details.url !== url() || details.frameName !== 'pleiad-side-panel') return outside(details);
    if (panel) { panel.focus(); return { action: 'deny' }; }
    let saved;
    try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') log('Invalid panel position'); }
    openingBounds = placement(main.getBounds(), screen, saved);
    return { action: 'allow', outlivesOpener: true, overrideBrowserWindowOptions: {
      ...openingBounds, minWidth: MIN_SIZE.width, minHeight: MIN_SIZE.height,
      ...titleBar(42), autoHideMenuBar: true,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    } };
  });
  main.webContents.on('did-create-window', child => {
    panel = child;
    // window.open の寸法に枠が加算されても、保存した外枠の寸法に合わせる。
    child.setBounds(openingBounds);
    // 拡大率による丸めで寸法がずれる場合は、実測した分だけ補正する。
    const actual = child.getNormalBounds();
    const { width, height } = openingBounds;
    if (actual.width !== width || actual.height !== height) {
      child.setBounds({ ...openingBounds, width: width * 2 - actual.width, height: height * 2 - actual.height });
    }
    child.webContents.setWindowOpenHandler(outside);
    child.webContents.on('will-navigate', (event, target) => {
      if (target !== url()) { event.preventDefault(); external(target); }
    });
    child.on('close', () => {
      const bounds = child.getNormalBounds();
      const display = screen.getDisplayMatching(bounds).id;
      try { fs.writeFileSync(file, JSON.stringify({ ...bounds, display })); }
      catch (error) { log('Could not save panel position: ' + error.code); }
    });
    child.once('closed', () => { panel = null; hidden = false; });
  });
  main.on('hide', () => { if (panel?.isVisible()) { hidden = true; panel.hide(); } });
  main.on('show', () => { if (hidden) { hidden = false; panel?.showInactive(); } });
  const close = () => panel?.close();
  main.on('closed', close);
  return { close, reconnect() {
    if (panel && panel.webContents.getURL() !== url()) panel.loadURL(url()).catch(() => panel?.close());
  } };
}

module.exports = { attachPanelWindow, placeBeside, placement };
