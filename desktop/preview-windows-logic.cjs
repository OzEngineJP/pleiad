'use strict';
// プレビューの OS の窓（desktop/preview-windows.cjs）の純粋な判定。Electron に触れないので単体試験できる。
// docs/specs/desktop.md

const STRIP_HEIGHT = 42;
const MIN_SIZE = { width: 360, height: 420 };
const DEFAULT_SIZE = { width: 880, height: 760 };
const SPARE_DELAY_MS = 100;
const MERGE_POLL_MS = 16;
// Mac は `moved` が動いている間ずっと来るだけで「離した」が来ない。これだけ動きが止まったら離したとみなす
const MAC_QUIET_MS = 180;

const PARTITION = /^persist:remote-[A-Za-z0-9_-]{1,64}$/;
const SAFE_URL = /^https?:\/\//i;

/**
 * 窓の option。Windows の最大化・半分に寄せる（スナップ）・縁の拡大は THICKFRAME と MAXIMIZEBOX に頼る。
 * resizable:false・maximizable:false・thickFrame:false・frame:false を入れると外れるので、ここへは書かない（試験が見張る）。
 */
function windowOptions({ platform, dark, bounds, icon, preload, additionalArguments = [], show = false }) {
  const colors = dark ? { color: '#121318', symbolColor: '#dfe3f2' } : { color: '#eceef4', symbolColor: '#1c2247' };
  const bar = platform === 'darwin'
    ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: STRIP_HEIGHT / 2 - 6 } }
    : { titleBarStyle: 'hidden', titleBarOverlay: { ...colors, height: STRIP_HEIGHT } };
  return {
    ...bounds, minWidth: MIN_SIZE.width, minHeight: MIN_SIZE.height, show, icon, title: 'Pleiad',
    backgroundColor: colors.color, autoHideMenuBar: true, ...bar,
    webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false, additionalArguments },
  };
}

/** スナップ・最大化を壊す option が入っていないか。入っていれば、その名前を返す */
function snapBreakers(options) {
  const out = [];
  if (options.resizable === false) out.push('resizable');
  if (options.maximizable === false) out.push('maximizable');
  if (options.thickFrame === false) out.push('thickFrame');
  if (options.frame === false) out.push('frame');
  if (options.transparent === true) out.push('transparent');
  return out;
}

const inside = (p, r) => p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;

/** 前から並べた drop 先の表（{ id, kind, rect }）のうち、点を含む最初のもの */
function hitTest(point, targets) {
  for (const target of targets) if (target.rect && inside(point, target.rect)) return target;
  return null;
}

/** タブ帯の中の挿入位置。タブの中心より左なら、そのタブの前 */
function insertIndex(x, tabRects) {
  for (let i = 0; i < tabRects.length; i++) {
    const r = tabRects[i];
    if (x < r.x + r.width / 2) return i;
  }
  return tabRects.length;
}

/** 空き地へ落としたとき作る窓の位置: 落とした点が帯の左上あたりに来るように、作業領域へ収める */
function spawnBounds(point, size, area) {
  const width = Math.min(size.width, area.width), height = Math.min(size.height, area.height);
  const x = Math.min(Math.max(point.x - 60, area.x), area.x + area.width - width);
  const y = Math.min(Math.max(point.y - STRIP_HEIGHT / 2, area.y), area.y + area.height - height);
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

/** 窓を動かしている間の判定。Windows は `moved` が離した合図、Mac は一定時間止まったら離した */
function createMoveTracker({ platform, quietMs = MAC_QUIET_MS }) {
  let moving = false, last = 0;
  const begin = now => { moving = true; last = now; return 'start'; };
  return {
    get moving() { return moving; },
    willMove(now) { if (moving) { last = now; return null; } return begin(now); },
    moved(now) {
      if (platform === 'darwin') { if (moving) { last = now; return null; } return begin(now); }
      if (!moving) return null;
      moving = false;
      return 'release';
    },
    tick(now) {
      if (platform !== 'darwin' || !moving || now - last < quietMs) return null;
      moving = false;
      return 'release';
    },
    cancel() { moving = false; },
  };
}

/** タブとして開けるもの。frame は同じ origin の画面へ iframe、view はリモートの partition の WebContentsView */
function sanitizeTab(raw, { origin }) {
  if (!raw || typeof raw !== 'object') return null;
  const url = typeof raw.url === 'string' ? raw.url : '';
  if (!SAFE_URL.test(url) || url.length > 4096) return null;
  const title = typeof raw.title === 'string' ? raw.title.slice(0, 200) : '';
  const id = typeof raw.id === 'string' && /^[\w-]{1,64}$/.test(raw.id) ? raw.id : null;
  if (raw.kind === 'view') {
    if (!PARTITION.test(String(raw.partition))) return null;
    return { id, kind: 'view', url, title, partition: raw.partition, hostId: typeof raw.hostId === 'string' ? raw.hostId : null };
  }
  let ok = false;
  try {
    const u = new URL(url);
    // 画面を配ったホストと、その隔離の origin（<印>.localhost / localhost）だけを iframe へ入れる
    ok = u.origin === origin || u.hostname === 'localhost' || u.hostname.endsWith('.localhost');
    if (u.username || u.password) ok = false;
  } catch { /* 不正な URL */ }
  return ok ? { id, kind: 'frame', url, title, sessionId: typeof raw.sessionId === 'string' ? raw.sessionId : null } : null;
}

module.exports = {
  STRIP_HEIGHT, MIN_SIZE, DEFAULT_SIZE, SPARE_DELAY_MS, MERGE_POLL_MS, MAC_QUIET_MS,
  windowOptions, snapBreakers, hitTest, insertIndex, spawnBounds, createMoveTracker, sanitizeTab,
};
