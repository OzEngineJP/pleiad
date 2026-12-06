// デスクトップ版の端末（docs/specs/remote-relay.md。issue #14）。main プロセスで動く。
//   - ほかの PC へ（ローカルの窓の 設定 › リモート › ほかの PC へ。web/remote-hosts.mjs）: ペアリングしたホストの一覧と、貼り付けでのペアリング。
//     口はローカルの窓（信頼の種類 local）の plyDesktop.hosts だけ。ジャンプリスト・Dock・--remote-hosts はローカルの窓のこのタブを開く
//     （2026-10-21 に同梱の別の窓 desktop/remote-hosts.html から移した）
//   - リモートの窓: ホストごとに 1 枚。端末内プロキシ（core/remote/device-proxy.mjs）から画面を読む。
//     保存領域はホストごとの session（persist:remote-<hostId>）。ポートはホストごとに覚える（device.mjs の hosts.json）
//   - リモートの印: 画面の帯のバッジ（preload の plyRemote を見て web/ が描く。差しの青の字）、
//     OS の窓タイトル（Pleiad — リモート: <ホスト>）とタスクバーの重ねアイコン。帯は塗らない（2026-09-23 から。
//     ローカルの窓と同じ脇の面で、色は画面が pleiad:remote-title-bar で送ってくる）
//   - 同じ PC を前提にしたブリッジ（フォルダーの選択・更新）はリモートの窓に出さない（desktop/remote-preload.cjs）
// リモートの窓を閉じてもホストでは何も止めない（端末内プロキシを閉じるだけ。確認も出さない）。
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { t } = require('./i18n.cjs');
const { createDesktopNotifications } = require('./notifications.cjs');
const { watchWindowFront } = require('./window-front.cjs');
const { originOf } = require('./window-trust.cjs');
const { stableLauncher } = require('./msix.cjs');
const { attachWindowHealth, createLoopPrompter } = require('./renderer-recovery.cjs');

const HOST_ID = /^[a-z2-7]{26}$/;
const TITLE_BAR_HEIGHT = 40;   // desktop/main.cjs と web/style.css の --bar-h と同じ
// リモートの窓の帯（web/tokens.css の --surface-0 と --ink。ローカルの窓の desktop/main.cjs と同じ）。画面が色を送ってくるまでの一瞬に使う
const REMOTE_BAR = { light: { color: '#eceef4', symbolColor: '#1c2247' }, dark: { color: '#121318', symbolColor: '#dfe3f2' } };
const HOSTS_ARG = '--remote-hosts';
const REMOTE_ARG = '--pleiad-remote=';

// ---------------------------------------------------------------- 純粋な部品（tests/unit/desktop-remote.mjs）

/** ホストごとの保存領域。hostId の形を確かめてから作る（partition の名前に変なものを入れない） */
function partitionFor(hostId) {
  if (!HOST_ID.test(String(hostId))) throw new Error('invalid hostId');
  return `persist:remote-${hostId}`;
}

/** 一覧・バッジ・タイトルに出す名前。利用者が付けた名前 → ホストの名乗り → hostId の頭 */
function displayName(rec) {
  return String(rec?.label || rec?.hostName || String(rec?.hostId ?? '').slice(0, 8));
}

/** 中継の URL から、面に出す部分（ホスト名とポート）だけ */
function relayLabel(url) {
  try { return new URL(url).host; } catch { return ''; }
}

/** 確認コード 482193 → 「482 193」（docs/specs/remote-relay.md） */
function formatCode(code) {
  const s = String(code ?? '');
  return /^\d{6}$/.test(s) ? `${s.slice(0, 3)} ${s.slice(3)}` : s;
}

/** 画面が送ってきた帯の色。#rrggbb の 2 つだけ通す */
function validTitleBarColors(colors) {
  const hex = v => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
  return hex(colors?.color) && hex(colors?.symbolColor) ? { color: colors.color, symbolColor: colors.symbolColor } : null;
}

/** preload へ渡す引数（sandbox の preload は process.argv だけ読める）。秘密は入れない */
function encodeRemoteArg(info) {
  const { hostId, hostName, relay, device } = info;
  return REMOTE_ARG + encodeURIComponent(JSON.stringify({ hostId, hostName, relay, device, shell: 'desktop' }));
}
function decodeRemoteArg(argv) {
  const arg = (argv ?? []).find(a => typeof a === 'string' && a.startsWith(REMOTE_ARG));
  if (!arg) return null;
  try {
    const v = JSON.parse(decodeURIComponent(arg.slice(REMOTE_ARG.length)));
    return HOST_ID.test(v?.hostId) ? v : null;
  } catch { return null; }
}

/** 画面へ渡す接続の状態（トークン・URL は入れない） */
function publicStatus(status, connectedAt = null) {
  if (!status) return { state: 'connecting', since: null, retryAt: null, connectedAt };
  return { state: status.state, since: status.since ?? null, retryAt: status.retryAt ?? null, connectedAt,
    ...(status.hostName ? { hostName: status.hostName } : {}) };
}

/** ほかのホストにつなぐ窓の一覧の 1 行。device.list() の行から、秘密でも内部でもないものだけ */
function hostRow(rec, { windowOpen = false } = {}) {
  return { hostId: rec.hostId, name: displayName(rec), hostName: rec.hostName ?? '', label: rec.label ?? '',
    relay: relayLabel(rec.relayUrl), state: rec.state ?? 'closed',
    lastConnectedAt: rec.lastConnectedAt ?? null, pairedAt: rec.pairedAt ?? null, windowOpen,
    via: rec.via ?? 'own',
    ...(rec.state === 'unpaired' ? { plusOnline: rec.plusOnline } : {}),
    platform: rec.platform ?? 'desktop',
    // この PC の AI から任せられるか（docs/specs/remote-relay.md）: ホスト側の許可（線がつながっているときの ready の allowed）と線の状態。
    // つながっていて受けないのは、端末ごとの許可があった古い版のホスト（詳しい画面に「更新すると使えます」）
    agentAllowed: rec.agent?.allowed === true, agentState: rec.agent?.state ?? 'offline' };
}

const LOOPBACK_V4 = /^127(?:\.\d{1,3}){3}$/;

/** localhost・ループバック。WHATWG の URL が正規化した hostname（IPv6 は [] 付き）を受ける */
function isLoopbackHost(hostname) {
  const h = String(hostname ?? '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  return h === 'localhost' || h.endsWith('.localhost') || LOOPBACK_V4.test(h) || h === '0.0.0.0'
    || h === '::1' || h === '::' || h.startsWith('::ffff:127.') || h.startsWith('::ffff:7f');
}

/**
 * リモートの窓で押したリンクの行き先（docs/specs/remote-relay.md。Android の LinkPolicy、web/host-only-links.mjs と同じ規則）。
 *   'external'  Web のページ。この PC の既定のブラウザー
 *   'host-only' localhost。ホストの PC を指すが、ここで開くとこの PC を指してしまう（画面が知らせる）
 *   'blocked'   それ以外（ほかのスキーム・URL の中の資格情報・プロキシのページ）
 */
function linkTarget(url, origin) {
  let u;
  try { u = new URL(url); } catch { return 'blocked'; }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password) return 'blocked';
  if (u.origin === origin) return 'blocked';
  return isLoopbackHost(u.hostname) ? 'host-only' : 'external';
}

/** 起動の引数に「ほかのホストにつなぐ窓を開く」（Windows のジャンプリスト）があるか */
const wantsHostsWindow = argv => Array.isArray(argv) && argv.includes(HOSTS_ARG);

/**
 * タスクバーの重ねアイコン（⇄）の BGRA。明るい丸の上に塗りの色の矢印 2 本（web/icons の ⇄ と同じ線）。
 * 画像のファイルを持たず、ここで描く（大きさを変えても滲まない）。premultiplied alpha
 */
function drawOverlayBitmap(size = 32) {
  const buf = Buffer.alloc(size * size * 4);
  const s = size / 32, c = size / 2, r = 15 * s;
  const ring = [0xf4, 0xf5, 0xff], ink = [0x3a, 0x49, 0x9e];
  // 24 の升の線（M4 8h13l-3-3 M20 16H7l3 3）を丸の中へ
  const map = ([x, y]) => [(x - 12) * 1.1 * s + c, (y - 12) * 1.1 * s + c];
  const segs = [[[4, 8], [17, 8]], [[17, 8], [14, 5]], [[20, 16], [7, 16]], [[7, 16], [10, 19]]].map(([a, b]) => [map(a), map(b)]);
  const half = 1.3 * s;
  const dist = (px, py, [[ax, ay], [bx, by]]) => {
    const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
    const k = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len));
    return Math.hypot(px - ax - k * dx, py - ay - k * dy);
  };
  const clamp = v => Math.max(0, Math.min(1, v));
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const px = x + 0.5, py = y + 0.5;
    const disc = clamp(r + 0.5 - Math.hypot(px - c, py - c));
    if (!disc) continue;
    const line = clamp(half + 0.5 - Math.min(...segs.map(g => dist(px, py, g))));
    const rgb = ring.map((v, i) => v * (1 - line) + ink[i] * line);
    const o = (y * size + x) * 4;
    buf[o] = Math.round(rgb[2] * disc); buf[o + 1] = Math.round(rgb[1] * disc); buf[o + 2] = Math.round(rgb[0] * disc); buf[o + 3] = Math.round(255 * disc);
  }
  return buf;
}

// ---------------------------------------------------------------- 窓とプロキシ

/**
 * deps: Electron の部品（app, BrowserWindow, session, ipcMain, nativeImage, nativeTheme, Notification, Menu, safeStorage）と、
 *   trust（desktop/window-trust.cjs）、icon（窓のアイコン）、external（http・https を既定のブラウザーで開く。
 *   desktop/main.cjs の external。隠した Chrome の窓に開かれないよう先に見える窓を前面にしてから shell.openExternal する）
 */
function createRemoteWindows(deps) {
  const { app, BrowserWindow, session, ipcMain, nativeImage, nativeTheme, Notification, Menu, safeStorage, trust, icon, external, workerRequest = null,
    desktopLog = null, onLoopPrompt = null, onRestart = null, isQuitting = () => false, startedAt = Date.now(), onCrashDumped = null,
    foreground = null, maxHttpBytes = 36 * 1024 * 1024, httpTimeoutMs = 60_000 } = deps;
  const loopPrompt = onLoopPrompt || (deps.dialog ? createLoopPrompter({ dialog: deps.dialog, t }) : null);
  const platform = deps.platform ?? process.platform;
  const remoteDir = deps.dir || path.join(app.getPath('userData'), app.isPackaged ? 'remote-hosts' : 'remote-hosts-dev');
  const windows = new Map();       // hostId -> { win, name, origin, notify, state, via }

  function readRemoteSettings(dir) {
    try {
      const p = path.join(dir, 'settings.json');
      const raw = fs.readFileSync(p, 'utf8');
      const j = JSON.parse(raw);
      const cloudHostId = HOST_ID.test(j?.cloudHostId ?? '') ? j.cloudHostId : null;
      return { plus: { use: j?.plus?.use !== false }, ...(cloudHostId ? { cloudHostId } : {}) };
    } catch {
      return { plus: { use: true } };
    }
  }

  function writeRemoteSettings(dir, settings) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const p = path.join(dir, 'settings.json');
      fs.writeFileSync(p, JSON.stringify(settings, null, 2) + '\n', 'utf8');
    } catch {}
  }

  async function setPlusUse(use) {
    const s = readRemoteSettings(remoteDir);
    s.plus = s.plus || {};
    s.plus.use = Boolean(use);
    writeRemoteSettings(remoteDir, s);
    if (!s.plus.use) {
      for (const [hostId, entry] of windows) {
        if (entry.via === 'plus') {
          entry.win.close();
        }
      }
      try {
        const d = await device();
        const recs = await d.list();
        for (const r of recs) {
          if (r.via === 'plus') {
            await d.disconnect(r.hostId, 'plus').catch(() => {});
          }
        }
      } catch {}
    }
    await agentBridge?.refresh();
    pushHosts();
  }
  let cloudDesktopPromise = null;
  function cloudDesktop() {
    cloudDesktopPromise ??= import(pathToFileURL(path.join(__dirname, '..', 'core', 'plus', 'cloud-desktop.mjs')).href);
    return cloudDesktopPromise;
  }

  const opening = new Map();       // hostId -> Promise（2 度押しで 2 枚開かない）
  const embeddedOwners = new Map(); // hostId -> Set<webContents>（手元の窓が 1 つの画面で開いている口。リモートの窓とプロキシを共有する）
  const connectedAt = new Map();   // hostId -> 最後につながった時刻（ms）
  const MAX_HTTP_BYTES = maxHttpBytes;
  const HTTP_TIMEOUT_MS = httpTimeoutMs;   // Plus の readHttp（BULK_TIMEOUT）と同じ 60 秒
  let devicePromise = null, pairing = null, pushTimer = null, agentBridge = null;

  // 窓（webContents）ごとに、持っている口の hostId と、離れたときの印（listener）を 1 組だけ持つ。口を開き直しても listener は増えない
  const embeddedSenders = new Map(); // webContents -> { hosts: Set<hostId>, detach(): void }

  /** 窓が口を持ったと覚える。もう窓が無い（開いている間に閉じた）なら false。呼び側は開いたプロキシを閉じる */
  function trackEmbeddedOwner(hostId, sender) {
    if (!sender || sender.isDestroyed?.()) return false;
    let owners = embeddedOwners.get(hostId);
    if (!owners) embeddedOwners.set(hostId, owners = new Set());
    owners.add(sender);
    let rec = embeddedSenders.get(sender);
    if (!rec) {
      // 画面が pagehide で口を閉じに来ないまま離れる経路（窓の破棄・別ページへの遷移・描画プロセスの異常終了）でも、持っていた口を手放す
      const leave = () => { void releaseEmbeddedSender(sender); };
      const onNavigate = (details, _url, inPlace, legacyMainFrame) => {
        const event = details && typeof details === 'object' ? details : {};
        const isMainFrame = event.isMainFrame ?? legacyMainFrame ?? true;
        const isSameDocument = event.isSameDocument ?? Boolean(inPlace);
        if (isMainFrame && !isSameDocument) leave();
      };
      sender.on?.('destroyed', leave);
      sender.on?.('render-process-gone', leave);
      sender.on?.('did-start-navigation', onNavigate);
      rec = {
        hosts: new Set(),
        detach() {
          for (const [name, fn] of [['destroyed', leave], ['render-process-gone', leave], ['did-start-navigation', onNavigate]]) {
            (sender.removeListener ?? sender.off)?.call(sender, name, fn);
          }
        },
      };
      embeddedSenders.set(sender, rec);
    }
    rec.hosts.add(hostId);
    return true;
  }

  /** 口を持っている窓・リモートの窓・開いている途中の窓のどれも無ければ、手元のプロキシを閉じる（ホストの作業は止めない） */
  async function closeIfUnheld(hostId) {
    if (embeddedOwners.has(hostId) || windows.has(hostId) || opening.has(hostId)) return;   // 開いている途中のリモートの窓のプロキシも残す
    try { await (await device()).close(hostId); } catch {}
  }

  async function releaseEmbeddedOwner(hostId, sender) {
    const owners = embeddedOwners.get(hostId);
    if (owners) {
      owners.delete(sender);
      if (owners.size === 0) embeddedOwners.delete(hostId);
    }
    const rec = embeddedSenders.get(sender);
    if (rec) {
      rec.hosts.delete(hostId);
      if (rec.hosts.size === 0) { rec.detach(); embeddedSenders.delete(sender); }
    }
    await closeIfUnheld(hostId);
  }

  /** 窓が離れた（破棄・遷移・描画プロセスの終了）。その窓が持っていた口を全部手放す */
  async function releaseEmbeddedSender(sender) {
    const rec = embeddedSenders.get(sender);
    if (!rec) return;
    for (const hostId of [...rec.hosts]) await releaseEmbeddedOwner(hostId, sender);
  }

  function device() {
    devicePromise ??= (async () => {
      if (deps.createDevice) {
        const d = deps.createDevice();
        d.on?.('status', onStatus);
        d.on?.('agent-state', pushHosts);
        return d;
      }
      const { createRemoteDevice } = await import(pathToFileURL(path.join(__dirname, '..', 'core', 'remote', 'device.mjs')).href);
      const { safeStorageCipher } = require('./secret-bridge.cjs');
      // 開発版と配布版が同時に動いても、互いの資格情報とポートの記録を取り合わないよう分ける（server-port.cjs と同じ）
      const d = createRemoteDevice({
        dir: remoteDir,
        cipher: safeStorageCipher({ safeStorage, platform }), app: app.getVersion(), name: os.hostname(), platform: 'desktop',
        // Plus 経由の PC への AI の線（docs/specs/remote-relay.md）。Plus を使わない設定の間は張らない（窓の一覧も Plus の PC を出さない）
        plusAuth: hostId => (readRemoteSettings(remoteDir).plus?.use !== false ? plusAuthFor(hostId) : null),
        // 線の記録（券の失敗は状態・status・code だけ。本文・秘密・トークンは出さない。device-link.mjs）
        log: line => desktopLog?.info(line),
        logAgentState: line => desktopLog?.info(line),
      });
      d.on('status', onStatus);
      d.on('agent-state', pushHosts);
      return d;
    })();
    devicePromise.catch(() => { devicePromise = null; });
    return devicePromise;
  }

  // Pleiad Plus の端末の券（core/plus/tickets.mjs の purpose 'device'）。api の呼び出しは worker（ID トークンを持つ）、
  // 鍵の持ち主の証明はこの main（端末の鍵を持つ）が作る。券の無い前の版の api なら issue は null（ID トークンの道へ戻る）
  let ticketsPromise = null;
  function plusTickets() {
    ticketsPromise ??= (async () => {
      const { createTicketIssuer } = await import(pathToFileURL(path.join(__dirname, '..', 'core', 'plus', 'tickets.mjs')).href);
      let admission = null;
      const request = async (method, p, body) => {
        const r = await workerRequest('plus-ticket', { path: p, body });
        admission = r?.admission ?? null;
        if (!r?.ok) throw Object.assign(new Error(r?.error || 'ticket failed'), { status: r?.status ?? null, code: r?.code ?? null });
        return r.body;
      };
      return createTicketIssuer({ request, admission: () => admission });
    })();
    ticketsPromise.catch(() => { ticketsPromise = null; });
    return ticketsPromise;
  }
  /** その鍵の端末の券 { relay, admission }（無ければ null） */
  const deviceTicket = async (hostId, keyPair) => (await plusTickets()).issue({ purpose: 'device', keyPair, hostId });

  /** Plus 経由の線（窓のプロキシと AI の線）が中継へつなぐのに要るもの。worker が無ければ null */
  function plusAuthFor(hostId) {
    if (!workerRequest) return null;
    const getIdToken = async ({ force = false } = {}) => {
      const r = await workerRequest('plus-token', { force });
      if (!r?.ok) throw Object.assign(new Error(r?.error || 'not signed in'), { code: 'not-signed-in' });
      return r.idToken;
    };
    // 中継の券（role:device）。426 は線を 'update' で止める
    const getTicket = async ({ keyPair }) => {
      try { return (await deviceTicket(hostId, keyPair))?.relay ?? null; }
      catch (e) { throw e?.status === 426 ? Object.assign(new Error(e.message), { code: 'update' }) : e; }
    };
    // 中継のトークンの出し直し（許可済みの鍵だけ。窓は出ない）。もう一度の許可が要る・取り消された・別のアカウントは
    // err.code のまま投げ、線がその状態で止まる（device-link.mjs）
    const onReadmit = async () => {
      const tokRes = await workerRequest('plus-token', { force: true });
      const plusRes = await workerRequest('plus-hosts', { fresh: true });
      const ph = plusRes?.hosts?.find(h => h.hostId === hostId);
      if (!tokRes?.ok || !ph) return null;
      const d = await device();
      await d.admit({
        hostId, hostPublicKey: ph.publicKey, relayUrl: plusRes.relayUrl,
        idToken: tokRes.idToken, ticketFor: kp => deviceTicket(hostId, kp), uid: tokRes.uid, mode: 'admit',
      });
      pushHosts();
      return { ...(await d.store.credentials(hostId, 'plus')), via: 'plus' };
    };
    return { getIdToken, getTicket, onReadmit };
  }

  function onStatus(s) {
    if (s.state === 'connected') connectedAt.set(s.hostId, Date.now());
    const pub = publicStatus(s, connectedAt.get(s.hostId) ?? null);
    const entry = windows.get(s.hostId);
    if (entry && !entry.win.isDestroyed()) {
      const before = entry.state;
      entry.state = s.state;
      entry.win.webContents.send('pleiad:remote-status-changed', pub);
      // 取り消しや Plus からの除外で /ws が切れたら、読み直してプロキシの案内を出す
      if ((s.state === 'revoked' || s.state === 'removed') && before !== s.state) entry.win.webContents.reload();
    }
    const owners = embeddedOwners.get(s.hostId);
    if (owners) {
      for (const sender of [...owners]) {
        if (sender.isDestroyed?.()) owners.delete(sender);
        else sender.send?.('pleiad:host-connection-status', { hostId: s.hostId, status: pub });
      }
      if (owners.size === 0) embeddedOwners.delete(s.hostId);
    }
    pushHosts();
  }

  /** ローカルの窓（ほかの PC へ のタブ）へ一覧を送り直す（状態の変化はまとめて） */
  function pushHosts() {
    if (pushTimer || !localWindows().length) return;
    pushTimer = setTimeout(async () => {
      pushTimer = null;
      try {
        const hosts = await listHosts();
        const plus = await getPlusMeta();
        for (const win of localWindows()) win.webContents.send('pleiad:hosts-changed', { hosts, plus });
      } catch {}
    }, 150);
  }

  function localWindows() { return trust.entries('local').map(e => e.window).filter(w => w && !w.isDestroyed()); }

  async function getPlusMeta({ fresh = false } = {}) {
    const s = readRemoteSettings(remoteDir);
    const plusUse = s.plus?.use !== false;
    let plusRes = null;
    if (workerRequest) {
      try { plusRes = await workerRequest('plus-hosts', { fresh }); } catch {}
    }
    return {
      use: plusUse,
      ok: plusRes ? plusRes.ok !== false : false,
      state: plusRes?.state ?? 'on',
      status: plusRes?.status ?? null,
      email: plusRes?.email ?? null,
      error: Boolean(plusRes?.error || (!plusRes && workerRequest)),
      reason: plusRes?.reason ?? plusRes?.error ?? null,
      urls: plusRes?.urls ?? null,
      available: plusRes?.available !== false,
      needsUpdate: plusRes?.needsUpdate === true,
      hosts: plusRes?.hosts || [],
      cloud: await cloudScreen(plusRes, { fresh }),
    };
  }

  /** 画面へ渡すクラウドのホスト。中継の URL と鍵は落とす。最後の接続は、この PC が覚えた窓の記録 */
  async function cloudScreen(plusRes, { fresh = false } = {}) {
    if (!workerRequest || plusRes?.status !== 'plus') return { visible: false };
    let screen = { visible: false };
    try {
      const r = await workerRequest('plus-cloud', { op: 'inspect', fresh });
      screen = (await cloudDesktop()).cloudForScreen(r?.cloud);
    } catch {
      screen = { visible: true, state: 'unknown', reason: 'unavailable', stopped: false };
    }
    const cloudHostId = readRemoteSettings(remoteDir).cloudHostId;
    if (!screen.visible || !cloudHostId) return screen;
    try {
      const rec = (await (await device()).list()).find(h => h.hostId === cloudHostId);
      if (rec?.lastConnectedAt) screen = { ...screen, lastConnectedAt: rec.lastConnectedAt };
    } catch { /* 最後の接続が読めなくても、行は出す */ }
    return screen;
  }

  async function listHosts({ fresh = false } = {}) {
    const d = await device();
    const localHosts = await d.list();
    const s = readRemoteSettings(remoteDir);
    const plusUse = s.plus?.use !== false;
    const cloudHostId = s.cloudHostId ?? null;

    let plusRes = null;
    if (plusUse && workerRequest) {
      try { plusRes = await workerRequest('plus-hosts', { fresh }); }
      catch {}
    }
    const result = [];
    const seenHostIds = new Set();

    for (const rec of localHosts) {
      if (cloudHostId && rec.hostId === cloudHostId) continue;
      const isPlus = rec.via === 'plus';
      if (isPlus && !plusUse) continue;
      seenHostIds.add(`${rec.hostId}:${rec.via ?? 'own'}`);
      result.push(hostRow(rec, { windowOpen: windows.has(rec.hostId) }));
    }

    if (plusUse && plusRes?.hosts) {
      for (const ph of plusRes.hosts) {
        if (plusRes.ownHostId && ph.hostId === plusRes.ownHostId) continue;
        if (cloudHostId && ph.hostId === cloudHostId) continue;
        const key = `${ph.hostId}:plus`;
        if (seenHostIds.has(key)) continue;
        result.push(hostRow({
          hostId: ph.hostId,
          name: ph.name || ph.hostId.slice(0, 8),
          hostName: ph.name || '',
          label: '',
          relayUrl: plusRes.relayUrl || '',
          state: 'unpaired',
          plusOnline: Boolean(ph.online),
          platform: ph.platform || 'desktop',
          pairedAt: null,
          lastConnectedAt: null,
          via: 'plus',
        }, { windowOpen: false }));
      }
    }
    return result;
  }

  function remoteBar() {
    if (platform === 'darwin') return { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 14 } };
    return { titleBarStyle: 'hidden', titleBarOverlay: { ...REMOTE_BAR[nativeTheme.shouldUseDarkColors ? 'dark' : 'light'], height: TITLE_BAR_HEIGHT } };
  }

  function setOverlay(win) {
    if (platform !== 'win32' || !nativeImage || win?.isDestroyed?.()) return;
    try { win.setOverlayIcon(nativeImage.createFromBitmap(drawOverlayBitmap(32), { width: 32, height: 32 }), t('remote.overlay')); } catch {}
  }

  function clearOverlay(win) {
    if (platform !== 'win32' || win?.isDestroyed?.()) return;
    try { win.setOverlayIcon(null, ''); } catch {}
  }

  // Windows のタスクバーの印は AppUserModelID ごとに 1 つのボタンへ載るため、閉じる窓で外したあと、
  // 開いたままの別リモート窓があれば付け直し、最後のリモート窓ならローカルの窓からも外す
  function syncTaskbarOverlay({ closingWin = null } = {}) {
    if (platform !== 'win32') return;
    if (closingWin) clearOverlay(closingWin);
    const active = [];
    for (const entry of windows.values()) {
      if (!entry.closing && !entry.win.isDestroyed?.()) active.push(entry.win);
    }
    if (active.length > 0) {
      for (const win of active) setOverlay(win);
      return;
    }
    for (const win of localWindows()) clearOverlay(win);
  }

  function focus(win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }

  /** sessionId を渡すと、その会話を開く（承認の中継のカードの「子の会話を見る」。docs/specs/remote-relay.md）。開いている窓へは IPC、新しい窓は URL の ?open= */
  async function openHost(hostId, { sessionId = null } = {}) {
    if (!HOST_ID.test(String(hostId))) throw Object.assign(new Error(t('remote.hosts.unknown')), { code: 'unknown-host' });
    const wanted = typeof sessionId === 'string' && sessionId && sessionId.length <= 200 ? sessionId : null;
    const existing = windows.get(hostId);
    if (existing && !existing.win.isDestroyed()) {
      focus(existing.win);
      if (wanted) existing.win.webContents.send('pleiad:remote-open-session', wanted);
      return;
    }
    if (opening.has(hostId)) return opening.get(hostId);
    const run = createHostWindow(hostId, wanted).finally(() => opening.delete(hostId));
    opening.set(hostId, run);
    return run;
  }

  async function createHostWindow(hostId, sessionId = null) {
    const d = await device();
    // まだ許可されていない Plus の PC は、画面が確認コードを出して相手の PC の承認を待つ流れ（pleiad:hosts-admit）を先に通す
    // 窓はそのホストの線（AI の口と同じ 1 本。経路は core/remote/device.mjs の pickHostRecord だけが選ぶ）を使う
    const proxy = await d.open(hostId);
    const via = proxy.link.via;
    // ここから窓ができるまでに失敗したら、開いたプロキシを閉じる（窓ができれば、その窓の closed が閉じる）。1 つの画面が口を持っていれば残す
    const closeProxy = () => (embeddedOwners.has(hostId) ? Promise.resolve() : d.close(hostId).catch(() => {}));
    let rec;
    try { rec = (await d.list()).find(h => h.hostId === hostId && (h.via ?? 'own') === via); }
    catch (e) { await closeProxy(); throw e; }
    if (!rec) { await closeProxy(); throw Object.assign(new Error(t('remote.hosts.unknown')), { code: 'unknown-host' }); }
    const name = displayName(rec);
    const origin = `http://127.0.0.1:${proxy.port}`;
    const ses = session.fromPartition(partitionFor(hostId));
    // 権限は断るのが基本。コピーのボタン（clipboard-sanitized-write）だけ、このホストの画面の本体に通す（main.cjs と同じ）
    // 同じ保存領域のほかの中身（iframe など）には出さないよう、窓そのものとオリジンで確かめる
    ses.setPermissionRequestHandler((contents, permission, callback, details) => {
      let own = false;
      try { own = details.isMainFrame && contents === windows.get(hostId)?.win.webContents && originOf(details.requestingUrl) === windows.get(hostId)?.origin; } catch {}
      callback(permission === 'clipboard-sanitized-write' && own);
    });
    const win = new BrowserWindow({
      width: 1200, height: 850, minWidth: 640, minHeight: 480, title: t('remote.windowTitle', { host: name }), icon, show: false,
      backgroundColor: REMOTE_BAR[nativeTheme.shouldUseDarkColors ? 'dark' : 'light'].color,
      ...remoteBar(),
      webPreferences: {
        preload: path.join(__dirname, 'remote-preload.cjs'), session: ses, contextIsolation: true, nodeIntegration: false, sandbox: true,
        additionalArguments: [encodeRemoteArg({ hostId, hostName: name, relay: relayLabel(rec.relayUrl), device: os.hostname() })],
      },
    });
    win.removeMenu();
    trust.register(win, { kind: 'remote', origin, hostId });
    const entry = { win, name, origin, state: proxy.status?.state, closing: false,
      notify: createDesktopNotifications({ Notification, getWindow: () => win, icon }), via,
      front: watchWindowFront(win, { foreground }) };
    windows.set(hostId, entry);
    attachWindowHealth({
      win,
      label: `remote:${hostId}`,
      logger: desktopLog,
      startedAt,
      isQuitting: () => Boolean(isQuitting?.() || entry.closing || !windows.has(hostId)),
      reload: async () => {
        const px = await (await device()).proxy(hostId);
        if (!px?.url || win.isDestroyed?.() || !windows.has(hostId)) return;
        const nextOrigin = originOf(px.url);
        if (nextOrigin) {
          entry.origin = nextOrigin;
          trust.update(win, { origin: nextOrigin });
        }
        await win.loadURL(px.url);
      },
      onLoopPrompt: loopPrompt,
      onRestart,
      onCrashDumped,
    });
    // 画面の <title> ではなく、どのホストかが分かる名前を OS に出す（§7.2 の 3）
    win.on('page-title-updated', event => event.preventDefault());
    // 新しい窓は開かせず、行き先で振り分ける（linkTarget）。localhost は画面が知らせる（web/host-only-links.mjs）
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (linkTarget(url, entry.origin) === 'external') openOutside(url);
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (event, url) => {
      if (originOf(url) === entry.origin) return;
      event.preventDefault();
      if (linkTarget(url, entry.origin) === 'external') openOutside(url);
    });
    win.once('ready-to-show', () => {
      if (win.isDestroyed() || entry.closing) return;
      setOverlay(win);
      win.show();
    });
    win.on('close', () => {
      entry.closing = true;
      syncTaskbarOverlay({ closingWin: win });
    });
    win.on('closed', () => {
      const wasClosing = entry.closing;
      windows.delete(hostId);
      if (!wasClosing) syncTaskbarOverlay();
      if (!embeddedOwners.has(hostId)) d.close(hostId).catch(() => {});   // 手元のプロキシを閉じるだけ。ホストの作業は止めない
      pushHosts();
    });
    pushHosts();
    try { await win.loadURL(sessionId ? `${proxy.url}&open=${encodeURIComponent(sessionId)}` : proxy.url); } catch { /* 読み込みの失敗（中断など）でも窓は出す。案内はプロキシが返す */ }
    if (!win.isDestroyed() && !entry.closing) { setOverlay(win); focus(win); }
  }

  /** リモートの窓のリンクを、この PC の既定のブラウザーで（http も。linkTarget が 'external' と決めたものだけ来る） */
  function openOutside(url) {
    try { void external(url); } catch {}
  }

  /** ローカルの窓を前に出し、設定 › リモート › ほかの PC へ を開かせる（読み込みの前に届いた合図は plyDesktop.hosts.onOpen が後で渡す） */
  function openHostsTab() {
    for (const win of localWindows()) {
      focus(win);
      win.webContents.send('pleiad:open-remote-hosts-tab');
    }
  }

  const CLOUD_OPEN_MS = 120_000;
  const CLOUD_FAIL = new Set(['capacity', 'tenant_credit_exhausted', 'tenant_host_limit', 'cloud_hosts_pending', 'stopped', 'unavailable', 'unknown']);

  function delay(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) { reject(Object.assign(new Error('aborted'), { code: 'unavailable' })); return; }
      const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
      const onAbort = () => { clearTimeout(timer); reject(Object.assign(new Error('aborted'), { code: 'unavailable' })); };
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** 画面へ返す失敗。券の文言や中継の URL は載せない（既知の理由だけ） */
  function cloudFail(e) {
    let code = typeof e?.code === 'string' ? e.code : 'unavailable';
    if (code === 'unknown-host' || code === 'not_found' || code === 'approval' || code === 'offline' || e?.name === 'AbortError') code = 'unavailable';
    if (!CLOUD_FAIL.has(code)) code = 'unavailable';
    return { ok: false, code };
  }

  function rememberCloudHost(hostId) {
    const s = readRemoteSettings(remoteDir);
    if (s.cloudHostId === hostId) return;
    s.cloudHostId = hostId;
    writeRemoteSettings(remoteDir, s);
  }

  let openingCloud = null;

  /**
   * クラウドのホストを、ほかの PC と同じ別の窓で開く。すでに窓が開いていれば前に出し、
   * 2 度押しで起動ループを二重に走らせない。止まっていれば起こして待つ（1 回の worker 呼び出しでは待たない）。
   * 初めての鍵は mode admit。ホスト側の自動許可（PLEIAD_KIND=cloud）が、承認の窓の前に受ける。
   * 今の Plus はクラウドの中継ホストへの端末の券を出さないことがあり、そのときはここで失敗を返す。
   */
  function openCloud() {
    const cloudHostId = readRemoteSettings(remoteDir).cloudHostId;
    const existing = cloudHostId ? windows.get(cloudHostId) : null;
    if (existing && !existing.win.isDestroyed()) {
      focus(existing.win);
      return Promise.resolve();
    }
    if (openingCloud) return openingCloud;
    openingCloud = openCloudOnce().finally(() => { openingCloud = null; });
    return openingCloud;
  }

  async function openCloudOnce() {
    if (!workerRequest) throw Object.assign(new Error('unavailable'), { code: 'unavailable' });
    const { nextCloudAction } = await cloudDesktop();
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), CLOUD_OPEN_MS);
    let wakes = 0;
    try {
      while (!ctl.signal.aborted) {
        const inspected = await workerRequest('plus-cloud', { op: 'inspect', fresh: true });
        let cloud = inspected?.cloud;
        if (!cloud || typeof cloud !== 'object') throw Object.assign(new Error('unavailable'), { code: 'unavailable' });
        let action = nextCloudAction(cloud, { wakes, now: Date.now() });
        if (action.action === 'wake') {
          wakes += 1;
          const woke = await workerRequest('plus-cloud', { op: 'wake' });
          cloud = woke?.cloud;
          if (!cloud || typeof cloud !== 'object') throw Object.assign(new Error('unavailable'), { code: 'unavailable' });
          action = nextCloudAction(cloud, { wakes, now: Date.now() });
          if (action.action === 'wake') continue;
        }
        if (action.action === 'hide') throw Object.assign(new Error('cloud_hosts_pending'), { code: 'cloud_hosts_pending' });
        if (action.action === 'fail') throw Object.assign(new Error(action.reason || 'unavailable'), { code: action.reason || 'unavailable' });
        if (action.action === 'wait') { await delay(action.waitMs, ctl.signal); continue; }
        if (action.action === 'open') { await admitCloud(action, ctl.signal); return; }
        throw Object.assign(new Error('unavailable'), { code: 'unavailable' });
      }
      throw Object.assign(new Error('unavailable'), { code: 'unavailable' });
    } finally {
      clearTimeout(timer);
    }
  }

  async function admitCloud({ hostId, hostPublicKey, relayUrl }, signal) {
    const tokRes = await workerRequest('plus-token');
    if (!tokRes?.ok) throw Object.assign(new Error('unavailable'), { code: 'unavailable' });
    const d = await device();
    let rec;
    try {
      rec = await d.admit({
        hostId, hostPublicKey, relayUrl,
        idToken: tokRes.idToken, ticketFor: kp => deviceTicket(hostId, kp), uid: tokRes.uid,
        mode: 'admit', signal,
      });
    } catch (e) {
      if (e?.code === 'unknown-host' || e?.status === 404 || e?.code === 'not_found' || e?.code === 'approval') {
        throw Object.assign(new Error('unavailable'), { code: 'unavailable' });
      }
      throw e;
    }
    rememberCloudHost(hostId);
    try { await d.rename(hostId, t('remote.cloud.short'), 'plus'); } catch { /* 名前が残っても窓は開く */ }
    if (rec) pushHosts();
    await openHost(hostId);
  }

  const fail = e => ({ ok: false, code: e?.code ?? 'error', message: String(e?.message ?? e) });

  // 1 つの画面（手元の窓）の口へ返す失敗。分かっている code は固定の文にし、それ以外は例外の文（パス・内部の状態を含みうる）を返さない
  const CONNECTION_FAILURE_TEXT = {
    'unknown-host': () => t('remote.hosts.unknown'),
    update: () => 'host update required',
    method: () => 'method not allowed',
    path: () => 'invalid path',
    'too-large': () => 'response too large',
    timeout: () => 'request timed out',
    closed: () => 'window closed',
  };
  const connectionFail = e => {
    const code = typeof e?.code === 'string' && Object.hasOwn(CONNECTION_FAILURE_TEXT, e.code) ? e.code : 'error';
    return { ok: false, code, message: CONNECTION_FAILURE_TEXT[code]?.() ?? 'host connection failed' };
  };

  function attach() {
    // ---- ローカルの窓から
    ipcMain.handle('pleiad:open-remote-hosts', event => { trust.check(event, ['local']); openHostsTab(); });
    // 承認の中継のカードの「子の会話を見る」: そのホストのリモートの窓で、ホストの子の会話を開く（見るための補助。docs/specs/remote-relay.md）
    ipcMain.handle('pleiad:open-remote-session', async (event, hostId, sessionId) => {
      trust.check(event, ['local']);
      try { await openHost(hostId, { sessionId }); return { ok: true }; } catch (e) { return fail(e); }
    });

    // ---- リモートの窓から（同じ PC のブリッジは無い。帯・通知・接続の状態だけ）
    ipcMain.on('pleiad:remote-title-bar', (event, colors) => {
      const entry = trust.find(event, ['remote']);
      const valid = validTitleBarColors(colors);
      if (!entry || !valid || platform === 'darwin' || entry.window.isDestroyed()) return;
      entry.window.setTitleBarOverlay({ ...valid, height: TITLE_BAR_HEIGHT });
    });
    ipcMain.on('pleiad:remote-window-front-get', event => {
      try {
        const { hostId } = trust.check(event, ['remote']);
        event.returnValue = windows.get(hostId)?.front?.get() ?? true;
      } catch { event.returnValue = true; }
    });
    ipcMain.handle('pleiad:remote-notify-completion', (event, notice) => {
      const { hostId } = trust.check(event, ['remote']);
      const w = windows.get(hostId);
      if (!w || !notice || typeof notice.body !== 'string') return false;
      return w.notify({ ...notice, body: t('remote.notifyBody', { host: w.name, body: notice.body }) });
    });
    ipcMain.handle('pleiad:remote-status', async event => {
      const { hostId } = trust.check(event, ['remote']);
      const px = await (await device()).proxy(hostId);
      return publicStatus(px?.status, connectedAt.get(hostId) ?? null);
    });
    ipcMain.handle('pleiad:remote-retry', async event => {
      const { hostId } = trust.check(event, ['remote']);
      // 窓と AI の口が使う 1 本の線を張り直す（止まっていればつなぎ始め、待っていれば待たずに）。線が無い・経路が替わったなら refresh が張る
      (await device()).retry(hostId);
      await agentBridge?.refresh();
    });
    ipcMain.on('pleiad:remote-close', event => { trust.find(event, ['remote'])?.window.close(); });

    // ---- ほかの PC へ（ローカルの窓の 設定 › リモート）から
    ipcMain.handle('pleiad:hosts-init', async event => {
      trust.check(event, ['local']);
      try {
        const d = await device();
        const storage = await d.store.storageStatus().catch(() => ({ encrypted: false }));
        const [hosts, plus] = await Promise.all([listHosts(), getPlusMeta()]);
        return { ok: true, deviceName: os.hostname(), encrypted: Boolean(storage.encrypted), hosts, plus };
      } catch (e) { return fail(e); }
    });
    ipcMain.handle('pleiad:hosts-list', async (event, opts) => {
      trust.check(event, ['local']);
      try {
        const fresh = Boolean(opts?.fresh);
        const [hosts, plus] = await Promise.all([listHosts({ fresh }), getPlusMeta({ fresh })]);
        return { ok: true, hosts, plus };
      } catch (e) { return fail(e); }
    });
    ipcMain.handle('pleiad:hosts-set-plus-use', async (event, use) => {
      trust.check(event, ['local']);
      try {
        await setPlusUse(Boolean(use));
        return { ok: true };
      } catch (e) { return fail(e); }
    });
    ipcMain.handle('pleiad:hosts-pair', async (event, payload) => {
      trust.check(event, ['local']);
      pairing?.abort();
      const ctl = pairing = new AbortController();
      const sender = event.sender;
      try {
        const d = await device();
        const rec = await d.pair(String(payload ?? '').trim(), { signal: ctl.signal,
          onCode: code => { if (!sender.isDestroyed()) sender.send('pleiad:hosts-code', formatCode(code)); } });
        await agentBridge?.refresh();
        pushHosts();
        return { ok: true, host: hostRow({ ...rec, state: 'closed' }) };
      } catch (e) { return fail(e); }
      finally { if (pairing === ctl) pairing = null; }
    });
    ipcMain.handle('pleiad:hosts-pair-cancel', event => { trust.check(event, ['local']); pairing?.abort(); pairing = null; });
    // Pleiad Plus の PC に追加してもらう。許可の無いこの PC の鍵は、相手の PC の画面の承認の窓へ回る（確認コードを pleiad:hosts-code で画面へ）。
    // やめるは pleiad:hosts-pair-cancel
    ipcMain.handle('pleiad:hosts-admit', async (event, hostId) => {
      trust.check(event, ['local']);
      pairing?.abort();
      const ctl = pairing = new AbortController();
      const sender = event.sender;
      try {
        if (!workerRequest) throw new Error('workerRequest unavailable');
        const tokRes = await workerRequest('plus-token');
        if (!tokRes?.ok) throw new Error(tokRes?.error || 'not signed in');
        const plusRes = await workerRequest('plus-hosts');
        const ph = plusRes?.hosts?.find(h => h.hostId === hostId);
        if (!ph) throw new Error('host not found');
        const d = await device();
        const rec = await d.admit({
          hostId, hostPublicKey: ph.publicKey, relayUrl: plusRes.relayUrl,
          idToken: tokRes.idToken, ticketFor: kp => deviceTicket(hostId, kp), uid: tokRes.uid, mode: 'pair', signal: ctl.signal,
          onCode: code => { if (!sender.isDestroyed()) sender.send('pleiad:hosts-code', formatCode(code)); },
        });
        await agentBridge?.refresh();
        pushHosts();
        return { ok: true, host: hostRow({ ...rec, state: 'closed' }) };
      } catch (e) { pushHosts(); return { ...fail(e), ...(e?.reason ? { reason: e.reason } : {}) }; }
      finally { if (pairing === ctl) pairing = null; }
    });
    ipcMain.handle('pleiad:hosts-open', async (event, hostId, opts) => {
      trust.check(event, ['local']);
      try { await openHost(hostId, opts || {}); return { ok: true }; } catch (e) { return fail(e); }
    });

    // 1 つの画面からホストごとの口へつなぐ（U-1-0）。プロキシの URL とトークンは、信頼済みのローカルの窓の本体フレームにだけ返す。
    // 値をログ・返り値の失敗文へは載せない（trust.check が通らない iframe・別オリジンにはそもそも返らない）。
    ipcMain.handle('pleiad:host-connection-open', async (event, hostId) => {
      trust.check(event, ['local']);
      try {
        if (!HOST_ID.test(String(hostId))) throw Object.assign(new Error(t('remote.hosts.unknown')), { code: 'unknown-host' });
        const px = await (await device()).open(hostId);
        // 開いている間に窓が閉じていたら、誰も持たないプロキシを残さない
        if (!trackEmbeddedOwner(hostId, event.sender)) {
          await closeIfUnheld(hostId);
          throw Object.assign(new Error('window closed'), { code: 'closed' });
        }
        return { ok: true, hostId, url: px.url, token: px.token, status: publicStatus(px.status, connectedAt.get(hostId) ?? null) };
      } catch (e) { return connectionFail(e); }
    });
    ipcMain.handle('pleiad:host-connection-close', async (event, hostId) => {
      trust.check(event, ['local']);
      try {
        if (HOST_ID.test(String(hostId))) await releaseEmbeddedOwner(hostId, event.sender);
        return { ok: true };
      } catch (e) { return connectionFail(e); }
    });
    // プロキシの HTTP は手元の窓から別オリジンになる。CORS を開けず、main が既定の Host とプロキシの Cookie を付けて取り、結果だけ返す。
    ipcMain.handle('pleiad:host-connection-http', async (event, hostId, input) => {
      trust.check(event, ['local']);
      try {
        if (!HOST_ID.test(String(hostId))) throw Object.assign(new Error(t('remote.hosts.unknown')), { code: 'unknown-host' });
        const method = String(input?.method ?? 'GET').toUpperCase();
        if (!['GET', 'HEAD', 'POST'].includes(method)) throw Object.assign(new Error('method not allowed'), { code: 'method' });
        const reqPath = String(input?.path ?? '');
        if (!/^\/(?!\/)[^\r\n\0]*$/.test(reqPath)) throw Object.assign(new Error('invalid path'), { code: 'path' });
        const d = await device();
        const px = (await d.proxy?.(hostId)) ?? (await d.open(hostId));
        if (!trackEmbeddedOwner(hostId, event.sender)) {
          await closeIfUnheld(hostId);
          throw Object.assign(new Error('window closed'), { code: 'closed' });
        }
        const headers = {
          cookie: `pleiad_remote_token=${encodeURIComponent(px.token)}`,
          'sec-fetch-site': 'same-origin',
          ...(method === 'POST' ? { origin: `http://127.0.0.1:${px.port}` } : {}),
        };
        for (const key of ['accept', 'content-type', 'range']) {
          const value = input?.headers?.[key];
          if (typeof value === 'string' && value.length < 1000 && !/[\r\n]/.test(value)) headers[key] = value;
        }
        const body64 = input?.bodyBase64;
        const body = typeof body64 === 'string' && body64 ? Buffer.from(body64, 'base64') : undefined;
        // 終わらない応答・大きすぎる応答で main を止めない。時間の上限は Plus の readHttp（BULK_TIMEOUT）と同じ 60 秒
        const abort = new AbortController();
        const timer = setTimeout(() => abort.abort(), HTTP_TIMEOUT_MS);
        let response;
        let bytes;
        try {
          response = await fetch(`http://127.0.0.1:${px.port}${reqPath}`, {
            method, headers, redirect: 'manual', signal: abort.signal,
            ...(body && method !== 'GET' && method !== 'HEAD' ? { body } : {}),
          });
          const contentLength = Number(response.headers.get('content-length'));
          if (Number.isFinite(contentLength) && contentLength > MAX_HTTP_BYTES) {
            abort.abort();
            throw Object.assign(new Error('response too large'), { code: 'too-large' });
          }
          const chunks = [];
          let total = 0;
          if (response.body) {
            for await (const chunk of response.body) {
              total += chunk.length;
              if (total > MAX_HTTP_BYTES) {
                abort.abort();
                throw Object.assign(new Error('response too large'), { code: 'too-large' });
              }
              chunks.push(chunk);
            }
          }
          bytes = Buffer.concat(chunks, total);
        } catch (e) {
          if (e?.code === 'too-large') throw e;
          if (abort.signal.aborted) throw Object.assign(new Error('request timed out'), { code: 'timeout' });
          throw e;
        } finally { clearTimeout(timer); }
        const outHeaders = {};
        for (const [k, v] of response.headers.entries()) {
          if (k.toLowerCase() === 'set-cookie') continue;
          outHeaders[k] = v;
        }
        return { ok: true, status: response.status, headers: outHeaders, bodyBase64: bytes.toString('base64') };
      } catch (e) { return connectionFail(e); }
    });
    ipcMain.handle('pleiad:hosts-open-cloud', async event => {
      trust.check(event, ['local']);
      try { await openCloud(); pushHosts(); return { ok: true }; } catch (e) { pushHosts(); return cloudFail(e); }
    });
    ipcMain.handle('pleiad:hosts-rename', async (event, hostId, label, via = 'own') => {
      trust.check(event, ['local']);
      try {
        await (await device()).rename(hostId, String(label ?? ''), via);
        const w = windows.get(hostId);
        if (w && !w.win.isDestroyed()) {
          const rec = (await (await device()).list()).find(h => h.hostId === hostId && (h.via ?? 'own') === via);
          w.name = displayName(rec); w.win.setTitle(t('remote.windowTitle', { host: w.name }));
        }
        pushHosts();
        return { ok: true };
      } catch (e) { return fail(e); }
    });
    ipcMain.handle('pleiad:hosts-remove', async (event, hostId, via = 'own') => {
      trust.check(event, ['local']);
      try {
        windows.get(hostId)?.win.close();
        await (await device()).remove(hostId, via);
        await agentBridge?.refresh();
        pushHosts();
        return { ok: true };
      } catch (e) { return fail(e); }
    });

    // リモートの窓のタイトルは言語が決まってから付けるので、ここで OS の入口（ジャンプリスト・Dock）も作る
    try {
      if (platform === 'win32') {
        // Microsoft Store の版は App Execution Alias から起こす（パッケージの中の実行ファイルを直に起こすと識別子が付かない。desktop/msix.cjs）
        app.setUserTasks([{ program: stableLauncher(), arguments: app.isPackaged ? HOSTS_ARG : `"${app.getAppPath()}" ${HOSTS_ARG}`,
          title: t('remote.hosts.jumpTask'), description: t('remote.hosts.jumpTaskDescription'), iconPath: process.execPath, iconIndex: 0 }]);
      }
      if (platform === 'darwin' && app.dock && Menu) app.dock.setMenu(Menu.buildFromTemplate([{ label: t('remote.hosts.jumpTask'), click: openHostsTab }]));
    } catch {}
    app.on('will-quit', () => { devicePromise?.then(d => d.closeAll()).catch(() => {}); });
  }

  /** 2 つ目の起動（ジャンプリスト）や最初の起動の引数。扱ったら true */
  function handleArgv(argv) {
    if (!wantsHostsWindow(argv)) return false;
    openHostsTab();
    return true;
  }

  /** ローカルのサーバー（utilityProcess）との橋。この PC の AI がホストへ任せる口（docs/specs/remote-relay.md） */
  function attachWorker(worker) {
    const { attachRemoteAgentBridge } = require('./remote-agent-bridge.cjs');
    agentBridge = attachRemoteAgentBridge(worker, {
      getDevice: device, log: line => console.warn('[remote-agent]', line),
      logDeliveryFailure: () => {
        if (worker.connected === false) desktopLog?.info('remote agent: host state delivery skipped while server link is disconnected');
        else desktopLog?.warn('remote agent: could not send host state to server');
      },
    });
    // ペアリングしたホストへ線を張り、一覧をサーバーへ送る（サーバーはこの便りで「任せられるホスト」を知る）
    agentBridge.refresh();
    return agentBridge;
  }

  return { attach, attachWorker, openHostsTab, openHost, handleArgv, listHosts, windows };
}

module.exports = {
  createRemoteWindows, partitionFor, displayName, relayLabel, formatCode, validTitleBarColors, encodeRemoteArg, decodeRemoteArg,
  publicStatus, hostRow, wantsHostsWindow, drawOverlayBitmap, linkTarget, isLoopbackHost, REMOTE_BAR, HOSTS_ARG,
};
