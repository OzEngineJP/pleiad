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

// タブの決まりは画面側（ブラウザー版の ?tabs=）と同じ 1 か所（web/preview-tab-rule.mjs）。PC 版は view（リモートの partition）も通す
const rule = require('../web/preview-tab-rule.mjs');
const { isHostId } = require('../web/host-ref.mjs');
function sanitizeTab(raw, { origin, ports = [] }) {
  const tab = rule.sanitizeTab(raw, { origin, ports, allowView: true, allowChrome: true });
  if (tab?.kind !== 'chrome' || raw.hostId == null) return tab;
  return isHostId(raw.hostId) ? { ...tab, hostId: raw.hostId } : null;
}

// ---- 窓の中のページの頼み（pleiad:page-request）。窓は未信頼の入力なので、main でも右パネルと同じ pageRequestOf で検査する ----
const { pageRequestOf, framePoint } = require('../web/page-request.mjs');
const MENU_ITEMS_MAX = 24, TEXT_MAX = 200, REPLY_MAX = 65536;
const text = value => typeof value === 'string' && value.length <= TEXT_MAX;

/** 窓 → 主の画面へ渡してよい形（無ければ null）。会話の印は窓の言い分でなく、main が持つそのタブの記録を使う */
function pageMessage(message, entry) {
  if (message?.kind === 'request') {
    const tab = (entry?.tabs ?? []).find(t => t.id === message.tabId);
    if (!tab || tab.kind !== 'frame' || typeof tab.sessionId !== 'string' || !tab.sessionId) return null;
    const request = pageRequestOf({ type: 'pleiad:page-request', request: message.request }, tab.sessionId);
    return request ? { kind: 'request', tabId: tab.id, sessionId: tab.sessionId, request } : null;
  }
  if (message?.kind === 'menu-pick' && text(message.menuId) && Number.isInteger(message.index) && message.index >= 0 && message.index < MENU_ITEMS_MAX) {
    return { kind: 'menu-pick', menuId: message.menuId, index: message.index };
  }
  return null;
}

/** 主の画面 → 窓へ渡してよい形（無ければ null） */
function pageReply(message, entry) {
  if (message?.kind === 'menu-error' && typeof message.text === 'string') {
    return { kind: 'menu-error', text: message.text.slice(0, TEXT_MAX) };
  }
  if (message?.kind === 'reply') {
    if (!(entry?.tabs ?? []).some(t => t.id === message.tabId) || !text(message.requestId)) return null;
    const out = { kind: 'reply', tabId: message.tabId, requestId: message.requestId, ok: message.ok === true };
    if (out.ok) {
      try { if (JSON.stringify(message.result ?? null).length > REPLY_MAX) return null; } catch { return null; }
      out.result = message.result ?? null;
    } else out.error = String(message.error ?? 'unavailable').slice(0, TEXT_MAX);
    return out;
  }
  if (message?.kind === 'menu') {
    const items = Array.isArray(message.items) ? message.items.slice(0, MENU_ITEMS_MAX) : null;
    if (!items?.length || !text(message.menuId) || ![message.x, message.y].every(Number.isFinite)) return null;
    return { kind: 'menu', menuId: message.menuId, x: message.x, y: message.y,
      items: items.map(item => item?.sep === true ? { sep: true } : { label: String(item?.label ?? '').slice(0, TEXT_MAX) }) };
  }
  return null;
}

// ---- つなぎ先の画面（リモートの窓）から窓へ入れるタブ ----
// つなぎ先の画面の HTML・JS はそのホストが配るもの。乗っ取られても、手元で開けるのは「そのホストの画面で見られるもの」だけにする
const MARK_HOST = /^[a-z0-9][a-z0-9-]{0,61}\.localhost$/;
const PAGE_PATH = /^\/_pleiad\/s\/([^/]+)\/[^/]+$/;
const URL_MAX = 4096;
const validPort = p => Number.isInteger(p) && p > 0 && p <= 65535;

/** 読み取り専用ページ（/_pleiad/s/<会話>/<ページ>）の会話の印。ページの URL でなければ null */
function pageSessionOf(url) {
  try {
    const match = PAGE_PATH.exec(new URL(url).pathname);
    const sessionId = match ? decodeURIComponent(match[1]) : null;
    return sessionId && rule.SESSION_ID.test(sessionId) ? sessionId : null;
  } catch { return null; }
}

/**
 * つなぎ先の画面から窓へ入れてよいタブ（通さないものは null）。WebContentsView（kind: 'view'）にして、そのホストの partition で読む。
 * 行き先は、そのホストのリモートのプロキシの origin（ファイルのページ）と、そのホストの隔離のポート（HTML・可視化。localhost と <印>.localhost）だけ。
 * hostId・origin・隔離のポート・partition は main が持つその窓の登録の値（ctx）で、画面が言う hostId・partition・ports・会話は使わない。
 * 画面が組んだ view は通さない。AI のブラウザーのタブ（chrome）は映像のタブとして通す。URL は見出しに出すだけで読み込まず、
 * 映像と入力はそのタブを開いたつなぎ先の画面が中継する（preview-windows.cjs が持ち主の印を付け、その画面とだけやり取りする）。
 * タブの印（id）は main が付ける（画面の言う id は使わない）
 * @param {any} raw
 * @param {{ hostId: string, origin: string, isolatedPort?: number | null, partition: string }} ctx
 */
function remoteTab(raw, ctx) {
  if (!raw || typeof raw !== 'object' || (raw.kind != null && raw.kind !== 'frame' && raw.kind !== 'chrome')) return null;
  const { hostId, origin, isolatedPort = null, partition } = ctx ?? {};
  if (typeof hostId !== 'string' || !hostId || typeof origin !== 'string' || !origin || !rule.PARTITION.test(String(partition))) return null;
  if (raw.kind === 'chrome') {
    const tab = rule.sanitizeTab(raw, { allowView: false, allowChrome: true });
    return tab ? { ...tab, id: null } : null;
  }
  const url = typeof raw.url === 'string' ? raw.url : '';
  if (!/^https?:\/\//i.test(url) || url.length > URL_MAX) return null;
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.username || u.password) return null;
  const own = u.origin === origin;
  const isolated = !own && validPort(isolatedPort) && u.protocol === 'http:'
    && (u.hostname === 'localhost' || MARK_HOST.test(u.hostname)) && Number(u.port || 80) === isolatedPort;
  if (!own && !isolated) return null;
  const title = typeof raw.title === 'string' ? raw.title.slice(0, 200) : '';
  // sessionId（ページの頼みを渡す会話）は URL から main が取る。panelSession は右パネルへ戻すときに同じ画面へ返すだけの印（行き先の判断には使わない）
  const panelSession = typeof raw.sessionId === 'string' && rule.SESSION_ID.test(raw.sessionId) ? raw.sessionId : null;
  return { id: null, kind: 'view', url: u.href, title, partition, hostId, sessionId: own ? pageSessionOf(u.href) : null, panelSession };
}

/**
 * 主の画面から窓へ入れる、別ホストのページ（通さないものは null）。検査は remoteTab と同じで、行き先（ctx）は main が接続の記録から用意したもの
 * （desktop/host-pages.cjs）。画面が渡すファイルのページは、行き先を含まないパス（/_pleiad/s/<会話>/<ページ>?…）だけ。
 * 画面の言う会話とページの会話が違うもの・ファイルのページでないものは断る。隔離のページ（HTML・可視化）は URL のまま
 * @param {any} raw
 * @param {{ hostId: string, origin: string, isolatedPort?: number | null, partition: string } | null | undefined} ctx
 */
function hostTab(raw, ctx) {
  if (!ctx || raw?.hostId !== ctx.hostId || (raw.kind != null && raw.kind !== 'frame') || typeof raw.url !== 'string') return null;
  const page = raw.url.startsWith('/_pleiad/s/');
  const tab = remoteTab(page ? { ...raw, url: ctx.origin + raw.url } : raw, ctx);
  if (!tab) return null;
  if (page ? !tab.sessionId || tab.sessionId !== raw.sessionId : new URL(tab.url).origin === ctx.origin) return null;
  return { ...tab, hostPage: true };
}

/** ファイルのページ（/_pleiad/s/<会話>/file?path=…）のパス。ほかのページは null */
function filePathOf(url) {
  try {
    const u = new URL(url);
    return pageSessionOf(url) && u.pathname.endsWith('/file') ? u.searchParams.get('path') || null : null;
  } catch { return null; }
}

/**
 * 窓の view（つなぎ先のファイルのページ）からの頼み。ページの bridge（web/pages/bridge.mjs の pleiadPage）が送る JSON の文字。
 * 会話はページの今の URL（main が見る送り元のフレーム）から取り、右パネルと同じ pageRequestOf で検査する。
 * file-menu の点は、窓の中の view の位置（pane）を足して窓の座標へ直す
 * @returns {{ kind: 'request', tabId: string, sessionId: string, request: object } | null}
 */
function viewPageRequest(raw, { tabId, url, pane }) {
  const sessionId = pageSessionOf(url);
  if (!sessionId || typeof raw !== 'string' || raw.length > REPLY_MAX) return null;
  let message;
  try { message = JSON.parse(raw); } catch { return null; }
  const request = pageRequestOf({ type: 'pleiad:page-request', request: message }, sessionId);
  if (!request) return null;
  const box = pane && [pane.x, pane.y, pane.width, pane.height].every(Number.isFinite)
    ? { left: pane.x, top: pane.y, width: pane.width, height: pane.height } : { left: 0, top: 0, width: 0, height: 0 };
  return { kind: 'request', tabId, sessionId, request: framePoint(request, box) };
}

/** つなぎ先の画面の返事を、view のページの bridge が待つ形（pleiad:page-result の detail）へ */
function viewResult(reply) {
  return reply.ok ? { requestId: reply.requestId, ok: true, result: reply.result ?? null } : { requestId: reply.requestId, ok: false, error: reply.error };
}

// ---- AI のブラウザーのタブ（kind: 'chrome'）。映像と入力は、そのタブを開いた画面（主の画面か、つなぎ先の画面）が中継する（その画面がそのサーバーにつながっている） ----
const CHROME_METHODS = new Set(['start', 'stop', 'ack', 'input', 'navigate', 'takeOver', 'resume']);
const CHROME_MESSAGES = new Set(['frame', 'mark', 'video', 'interaction', 'state', 'ended', 'control', 'reply', 'restart']);
const CHROME_ARGS_MAX = 16384, CHROME_MESSAGE_MAX = 8 * 1024 * 1024;
const plain = value => value != null && typeof value === 'object' && !Array.isArray(value);
// 文字列は .length で測る（大きな文字列の写しを JSON.stringify で作らない）
const sizeOf = value => {
  if (typeof value === 'string') return value.length;
  try { return JSON.stringify(value).length; } catch { return Infinity; }
};
// 映像の 1 枚（data が数 MB の文字列）は毎コマ届く。data を除いた形を JSON にして長さを足し、data 本体は写さない
const messageSize = message => typeof message.data === 'string' ? sizeOf({ ...message, data: '' }) + message.data.length : sizeOf(message);

/** 窓 → タブを開いた画面へ渡してよい頼み（無ければ null）。会話の印は窓の言い分でなく、main が持つそのタブの記録を使う */
function chromeRequest(message, entry) {
  const tab = (entry?.tabs ?? []).find(t => t.id === message?.tabId);
  if (!tab || tab.kind !== 'chrome' || !CHROME_METHODS.has(message?.method)) return null;
  const args = message.args ?? {};
  if (!plain(args) || sizeOf(args) > CHROME_ARGS_MAX) return null;
  const reqId = typeof message.reqId === 'string' && message.reqId.length <= 64 ? message.reqId : null;
  return { tabId: tab.id, sessionId: tab.sessionId, ...(tab.hostId ? { hostId: tab.hostId } : {}), method: message.method, args, reqId };
}

/** タブを開いた画面 → 窓の AI のブラウザーのタブへ渡してよい知らせ（無ければ null）。映像の 1 枚は大きいので上限は広め */
function chromeMessage(message) {
  if (!plain(message) || !CHROME_MESSAGES.has(message.type) || messageSize(message) > CHROME_MESSAGE_MAX) return null;
  return message;
}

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

/** ピンの窓を主の窓の子（setParentWindow）にするか。Mac は子にしない: 子の窓（NSWindow の child window）は、
 *  「ディスプレイごとに個別の操作スペース」（Mac の既定で入）のとき、別の画面へ動かすと消える（JavaFX の JDK-8252373 と同じ）。
 *  Mac では代わりに、主の窓が前に来たらピンの窓をその上へ戻す（preview-windows.cjs の mainFocused） */
const pinsAsChild = platform => platform !== 'darwin';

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

module.exports = {
  STRIP_HEIGHT, MIN_SIZE, DEFAULT_SIZE, SPARE_DELAY_MS, MERGE_POLL_MS, MAC_QUIET_MS,
  windowOptions, snapBreakers, hitTest, insertIndex, spawnBounds, pinsAsChild, createMoveTracker, sanitizeTab, pageMessage, pageReply,
  chromeRequest, chromeMessage, remoteTab, hostTab, filePathOf, pageSessionOf, viewPageRequest, viewResult,
};
