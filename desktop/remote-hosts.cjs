// デスクトップ版のホスト一覧・ペアリング・埋め込み接続プロキシ管理。
// 窓を持たない接続管理（一覧・署名・暗号化設定・hostConnections IPC・worker への agent bridge）を担う。
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { t } = require('./i18n.cjs');
const { createHostPages } = require('./host-pages.cjs');
const { createRowStores } = require('./row-stores.cjs');

const HOST_ID = /^[a-z2-7]{26}$/;
const PUSH_DEBOUNCE_MS = 150; // 状態変化をまとめて送る待ち時間

function partitionFor(hostId) {
  if (!HOST_ID.test(String(hostId))) throw new Error('invalid hostId');
  return `persist:remote-${hostId}`;
}

/** 一覧・タイトルに出す名前。利用者が付けた名前 → ホストの名乗り → hostId の頭 */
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

/** 画面へ渡す接続の状態（トークン・URL は入れない） */
function publicStatus(status, connectedAt = null) {
  if (!status) return { state: 'connecting', since: null, retryAt: null, connectedAt };
  return { state: status.state, since: status.since ?? null, retryAt: status.retryAt ?? null, connectedAt,
    ...(status.hostName ? { hostName: status.hostName } : {}), ...(status.migrated === true ? { migrated: true } : {}) };
}

/** ほかのホストにつなぐ一覧の 1 行。device.list() の行から、秘密でも内部でもないものだけ */
function hostRow(rec, { windowOpen = false } = {}) {
  return { hostId: rec.hostId, name: displayName(rec), hostName: rec.hostName ?? '', label: rec.label ?? '',
    relay: relayLabel(rec.relayUrl), state: rec.state ?? 'closed',
    lastConnectedAt: rec.lastConnectedAt ?? null, pairedAt: rec.pairedAt ?? null, windowOpen,
    via: rec.via ?? 'own',
    ...(rec.state === 'unpaired' ? { plusOnline: rec.plusOnline } : {}),
    platform: rec.platform ?? 'desktop',
    agentAllowed: rec.agent?.allowed === true, agentState: rec.agent?.state ?? 'offline',
    ...(rec.cloud === true ? { cloud: true } : {}) };
}

const LOOPBACK_V4 = /^127(?:\.\d{1,3}){3}$/;

/** localhost・ループバック。WHATWG の URL が正規化した hostname（IPv6 は [] 付き）を受ける */
function isLoopbackHost(hostname) {
  const h = String(hostname ?? '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  return h === 'localhost' || h.endsWith('.localhost') || LOOPBACK_V4.test(h) || h === '0.0.0.0'
    || h === '::1' || h === '::' || h.startsWith('::ffff:127.') || h.startsWith('::ffff:7f');
}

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

/**
 * ホスト一覧・ペアリング・埋め込みプロキシの口（IPC）を作る。
 * @param {object} deps
 */
function createRemoteHosts(deps) {
  const { app, ipcMain, safeStorage, trust, workerRequest = null, desktopLog = null,
    maxHttpBytes = 36 * 1024 * 1024, httpTimeoutMs = 60_000,
    pageTabs = { shows: () => false, drop: () => {} },
    // クラウドの起動待ちの時計（試験で差し替える）
    now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = deps;
  const { hasHostHold = () => false, isWindowOpen = () => false, windowOf, onStatusChange, onRenameHost,
    onBeforeRemoveHost, onDisablePlus } = deps.remoteWindows ?? {};
  const platform = deps.platform ?? process.platform;
  const remoteDir = deps.dir || path.join(app.getPath('userData'), app.isPackaged ? 'remote-hosts' : 'remote-hosts-dev');

  const embeddedOwners = new Map(); // hostId -> Set<webContents>（手元の窓が 1 つの画面で開いている口）
  const connectedAt = new Map();    // hostId -> 最後につながった時刻（ms）
  const MAX_HTTP_BYTES = maxHttpBytes;
  const HTTP_TIMEOUT_MS = httpTimeoutMs;
  let devicePromise = null, pairing = null, pushTimer = null, agentBridge = null;
  // Plus の一覧（GET）から覚えたクラウドのホストの ID。settings.cloudHostId をまだ書いていない人でも、
  // 止まったクラウドを「止まったクラウド」として選べるようにする（覚えるだけで、起こす op は呼ばない）
  const knownClouds = new Map();

  const embeddedSenders = new Map(); // webContents -> { hosts: Set<hostId>, detach(): void }

  function trackEmbeddedOwner(hostId, sender) {
    if (!sender || sender.isDestroyed?.()) return false;
    let owners = embeddedOwners.get(hostId);
    if (!owners) embeddedOwners.set(hostId, owners = new Set());
    owners.add(sender);
    let rec = embeddedSenders.get(sender);
    if (!rec) {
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

  const pages = createHostPages({ session: deps.session, partitionFor, device, opened: hasEmbeddedOwner, windowOf, onStale: pageTabs.drop });
  function releasePages(hostId) { void closeIfUnheld(hostId); }

  async function closeIfUnheld(hostId) {
    if (embeddedOwners.has(hostId) || hasHostHold(hostId) || pageTabs.shows(hostId)) return;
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

  async function releaseEmbeddedSender(sender) {
    const rec = embeddedSenders.get(sender);
    if (!rec) return;
    for (const hostId of [...rec.hosts]) await releaseEmbeddedOwner(hostId, sender);
  }

  function hasEmbeddedOwner(hostId) {
    return embeddedOwners.has(hostId);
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
      const d = createRemoteDevice({
        dir: remoteDir,
        cipher: safeStorageCipher({ safeStorage, platform }), app: app.getVersion(), name: os.hostname(), platform: 'desktop',
        plusAuth: hostId => (readRemoteSettings(remoteDir).plus?.use !== false ? plusAuthFor(hostId) : null),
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

  // main の時間切れ（workerRequest の reject）は code を持たない。worker が混んでいて返事が届かなかったことをログで見分ける
  const requestTicket = extra => workerRequest('plus-ticket', extra).catch(e => { throw Object.assign(e, { code: 'worker-timeout' }); });

  let ticketsPromise = null;
  function plusTickets() {
    ticketsPromise ??= (async () => {
      const { createTicketIssuer } = await import(pathToFileURL(path.join(__dirname, '..', 'core', 'plus', 'tickets.mjs')).href);
      let admission = null;
      const request = async (method, p, body) => {
        const r = await requestTicket({ path: p, body });
        admission = r?.admission ?? null;
        if (!r?.ok) throw Object.assign(new Error(r?.error || 'ticket failed'), { status: r?.status ?? null, code: r?.code ?? null });
        return r.body;
      };
      return createTicketIssuer({ request, admission: () => admission });
    })();
    ticketsPromise.catch(() => { ticketsPromise = null; });
    return ticketsPromise;
  }
  const deviceTicket = async (hostId, keyPair) => (await plusTickets()).issue({ purpose: 'device', keyPair, hostId });

  function plusAuthFor(hostId) {
    if (!workerRequest) return null;
    const getIdToken = async ({ force = false } = {}) => {
      const r = await workerRequest('plus-token', { force });
      if (!r?.ok) throw Object.assign(new Error(r?.error || 'not signed in'), { code: 'not-signed-in' });
      return r.idToken;
    };
    const getTicket = async ({ keyPair }) => {
      try { return (await deviceTicket(hostId, keyPair))?.relay ?? null; }
      catch (e) { throw e?.status === 426 ? Object.assign(new Error(e.message), { code: 'update' }) : e; }
    };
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
    if (s.state === 'connected' && s.migrated !== true) connectedAt.set(s.hostId, Date.now());
    const pub = publicStatus(s, connectedAt.get(s.hostId) ?? null);
    if (s.state === 'revoked' || s.state === 'removed') pages.drop(s.hostId);
    onStatusChange?.(s, pub);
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

  function localWindows() { return trust.entries('local').map(e => e.window).filter(w => w && !w.isDestroyed()); }

  function pushHosts() {
    if (pushTimer || !localWindows().length) return;
    pushTimer = setTimeout(async () => {
      pushTimer = null;
      try {
        const hosts = await listHosts();
        const plus = await getPlusMeta();
        for (const win of localWindows()) win.webContents.send('pleiad:hosts-changed', { hosts, plus });
      } catch {}
    }, PUSH_DEBOUNCE_MS); // wait: batch bursts of host status updates
  }

  async function setPlusUse(use) {
    const s = readRemoteSettings(remoteDir);
    s.plus = s.plus || {};
    s.plus.use = Boolean(use);
    writeRemoteSettings(remoteDir, s);
    if (!s.plus.use) {
      pages.dropVia('plus');
      onDisablePlus?.();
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

  /**
   * 起動待ちの 1 回の worker の呼び出しを、開き始めに決めた期限（deadline）までで切る。期限が過ぎていれば呼ばない
   * （期限のあとに起こしを送り直さない）。切れたら cloud-timeout で reject する
   */
  function untilDeadline(deadline, call) {
    return new Promise((resolve, reject) => {
      const left = deadline - now();
      const expired = () => reject(Object.assign(new Error('cloud open deadline'), { code: 'cloud-timeout' }));
      if (left <= 0) return expired();
      const timer = setTimer(expired, left);
      Promise.resolve().then(call).then(resolve, reject).finally(() => clearTimer(timer));
    });
  }

  async function inspectCloud({ tenantId, sharedHost, uid, fresh = false, wake = false } = {}, deadline) {
    if (!workerRequest) return { visible: false };
    try {
      const r = await untilDeadline(deadline, () => workerRequest('plus-cloud', { tenantId, sharedHost, uid, op: wake ? 'wake' : 'inspect', fresh }));
      return r?.cloud ?? { visible: false };
    } catch { return { visible: true, state: 'unknown', reason: 'unavailable' }; }
  }

  const pauseCloud = ms => new Promise(resolve => setTimer(resolve, ms));
  // Plus が起動を待つ上限（受付から 180 秒）に合わせる。開き始めに 1 度だけ期限を決め、途中の呼び出しもこの残りで切る
  const CLOUD_OPEN_LIMIT_MS = 180_000;

  /** クラウドのホストを、人が開こうとしたときだけ起こして許可を済ませる。inspect だけでは起こさない */
  async function prepareCloudHost(hostId, { row, wake = false, cause, deadline } = {}) {
    const settings = readRemoteSettings(remoteDir);
    const scope = { tenantId: row?.tenantId, uid: row?.uid, sharedHost: row?.mine === false ? hostId : null };
    let wakes = 0;
    // 覚えていた cloudHostId が古い（クラウドが作り直された）ときに、別のクラウドを起こしてしまわない。
    // 一覧にクラウドの行があるのに、この hostId がその中に無ければ、起こさずに止める（一覧が読めない・空なら今までどおり進む）
    if (wake && !row?.tenantId && workerRequest) {
      let rows = null;
      try { rows = (await untilDeadline(deadline, () => workerRequest('plus-hosts', { fresh: true })))?.hosts; } catch {}
      const clouds = (Array.isArray(rows) ? rows : []).filter(h => h?.kind === 'cloud');
      if (clouds.length && !clouds.some(h => h.hostId === hostId)) {
        rememberCloudHostId(rows);
        throw Object.assign(new Error(t('remote.hosts.unknown')), { code: 'unknown-host' });
      }
    }
    let cloud = await inspectCloud({ ...scope, fresh: true }, deadline);
    while (cloud?.visible) {
      const { nextCloudAction } = await cloudDesktop();
      const action = nextCloudAction(cloud, { wakes, now: now() });
      if (action.action === 'open') {
        if (action.hostId !== hostId) throw Object.assign(new Error(t('remote.hosts.unknown')), { code: 'unknown-host' });
        if (scope.tenantId) return workspaceConnection(row, action.relayUrl, action.hostPublicKey);
        const d = await device();
        const existing = await d.store.credentials(hostId, 'plus').catch(() => null);
        if (!existing) {
          const tokRes = await untilDeadline(deadline, () => workerRequest('plus-token', { force: false }));
          if (!tokRes?.ok) throw Object.assign(new Error(tokRes?.error || 'not signed in'), { code: 'not-signed-in' });
          await d.admit({
            hostId, hostPublicKey: action.hostPublicKey, relayUrl: action.relayUrl,
            idToken: tokRes.idToken, ticketFor: kp => deviceTicket(hostId, kp), uid: tokRes.uid, mode: 'admit',
          });
        }
        if (settings.cloudHostId !== hostId) writeRemoteSettings(remoteDir, { ...settings, cloudHostId: hostId });
        await agentBridge?.refresh();
        pushHosts();
        return;
      }
      if (action.action === 'wait' && now() + action.waitMs <= deadline) {
        await pauseCloud(action.waitMs);
        cloud = await inspectCloud({ ...scope, fresh: true }, deadline);
        continue;
      }
      // Plus が retryAt を返している間は、起こしを送り直さない。理由つきで止まったワークスペースのホスト
      // （前の起動の失敗の直後など）は、retryAt が期限内なら、その時刻まで待ってから 1 回だけ起こす。
      // retryAt が期限より後なら待たず、その理由で止める。起こした後の理由つきの止まり（wakes >= 1）は待ち直さない
      const retryAtMs = Date.parse(cloud.retryAt ?? '');
      const retryPending = retryAtMs > now();
      if (wake && retryPending && wakes === 0 && cloud.state === 'stopped' && scope.tenantId && retryAtMs <= deadline) {
        const { cloudDelay } = await cloudDesktop();
        await pauseCloud(cloudDelay(cloud.retryAt, now()));
        cloud = await inspectCloud({ ...scope, fresh: true }, deadline);
        continue;
      }
      if (wake && !retryPending && (action.action === 'wake' || (wakes === 0 && cloud.state === 'stopped' && scope.tenantId))) {
        wakes += 1;
        // どの呼び出しが起こしたかの手がかり。画面が渡した op の名前だけを残す（中身・題・id は書かない）
        desktopLog?.info(`cloud wake: ${/^[A-Za-z][A-Za-z.-]{0,63}$/.test(cause ?? '') ? cause : 'unknown'}`);
        cloud = await inspectCloud({ ...scope, fresh: true, wake: true }, deadline);
        continue;
      }
      if (['stopped', 'starting', 'stopping'].includes(cloud.state) && !wake) {
        throw Object.assign(new Error('cloud host is stopped'), { code: 'cloud-stopped' });
      }
      throw Object.assign(new Error('cloud host is unavailable'), { code: 'cloud-unavailable', reason: action.reason ?? cloud.reason ?? 'unavailable' });
    }
    throw Object.assign(new Error('cloud host is unavailable'), { code: 'cloud-unavailable', reason: 'unavailable' });
  }

  /** Plus のホストの一覧から、クラウドのホストの ID を覚える（起こさない） */
  function rememberCloudHostId(hosts) {
    const clouds = (Array.isArray(hosts) ? hosts : []).filter(h => h?.kind === 'cloud' && HOST_ID.test(h?.hostId ?? ''));
    for (const { hostId, tenantId } of clouds) {
      if (tenantId || !knownClouds.has(hostId)) knownClouds.set(hostId, { tenantId });
    }
  }

  function isCloudHost(hostId) {
    return knownClouds.has(hostId) || readRemoteSettings(remoteDir).cloudHostId === hostId;
  }

  // 接続のたびに、そのワークスペースで許可された範囲の券を取る。端末の常設の登録にはしない。
  function workspaceConnection({ tenantId, hostId, name, uid }, relayUrl, hostPublicKey) {
    return { tenantId, name, relayUrl, hostPublicKey, async ticket(keyPair) {
      const { issueTicket } = await import('../core/plus/tickets.mjs');
      return issueTicket({ purpose: 'device', keyPair, hostId, request: async (_method, path, body) => {
        const res = await requestTicket({ path, body, tenantId, hostId, uid });
        if (!res?.ok) throw Object.assign(new Error('workspace ticket failed'), { status: res?.status, code: res?.code });
        return res.body;
      } });
    } };
  }

  /** 起こして開く処理の最中のもの（hostId ごと）。同じホストへの重なった起こしは、同じ 1 回を待たせる */
  const wakeFlights = new Map();

  /** この hostId がクラウドのホストなら、必要な起こす・許可を済ませてから true。違えば false */
  function ensureCloudHost(hostId, { wake = false, cause } = {}) {
    if (!wake) return ensureCloudHostOnce(hostId, { wake });
    const running = wakeFlights.get(hostId);
    if (running) return running;
    const flight = ensureCloudHostOnce(hostId, { wake, cause }).finally(() => { if (wakeFlights.get(hostId) === flight) wakeFlights.delete(hostId); });
    wakeFlights.set(hostId, flight);
    return flight;
  }

  async function ensureCloudHostOnce(hostId, { wake = false, cause } = {}) {
    // 期限は開き始めに 1 度だけ決める。名簿を読む時間も、起こす・待つ時間も、この中に数える
    const deadline = now() + CLOUD_OPEN_LIMIT_MS;
    let catalog;
    if (workerRequest && readRemoteSettings(remoteDir).plus.use) {
      try { catalog = await untilDeadline(deadline, () => workerRequest('plus-hosts', { catalog: true, fresh: wake })); } catch {}
    }
    const row = catalog?.hosts?.find(h => h.hostId === hostId);
    rememberCloudHostId(catalog?.hosts);
    if (row?.kind === 'cloud') return (await prepareCloudHost(hostId, { row, wake, cause, deadline })) ?? true;
    if (catalog?.tenantId) {
      if (isCloudHost(hostId)) throw Object.assign(new Error(t('remote.hosts.unknown')), { code: 'unknown-host' });
      if (row?.publicKey && catalog.relayUrl && !(await (await device()).store.hosts()).some(h => h.hostId === hostId)) {
        return workspaceConnection(row, catalog.relayUrl, row.publicKey);
      }
      return false;
    }
    if (knownClouds.get(hostId)?.tenantId) throw Object.assign(new Error('workspace unavailable'), { code: 'cloud-unavailable' });
    if (isCloudHost(hostId)) {
      await prepareCloudHost(hostId, { wake, cause, deadline });
      return true;
    }
    const cloud = await inspectCloud({ fresh: false }, deadline);
    if (cloud?.visible && cloud.state === 'running' && cloud.relayHostId === hostId) {
      await prepareCloudHost(hostId, { wake, cause, deadline });
      return true;
    }
    return false;
  }

  async function getPlusMeta({ fresh = false } = {}) {
    const s = readRemoteSettings(remoteDir);
    const plusUse = s.plus?.use !== false;
    let plusRes = null;
    if (workerRequest) {
      try { plusRes = await workerRequest('plus-hosts', { fresh }); } catch {}
    }
    rememberCloudHostId(plusRes?.hosts);
    return {
      use: plusUse,
      ok: plusRes ? plusRes.ok !== false : false,
      state: plusRes?.state ?? 'on',
      status: plusRes?.status ?? null,
      uid: plusRes?.uid ?? null,
      email: plusRes?.email ?? null,
      error: Boolean(plusRes?.error || (!plusRes && workerRequest)),
      reason: plusRes?.reason ?? plusRes?.error ?? null,
      urls: plusRes?.urls ?? null,
      available: plusRes?.available !== false,
      needsUpdate: plusRes?.needsUpdate === true,
      hosts: plusRes?.hosts || [],
    };
  }

  async function listHosts({ fresh = false } = {}) {
    const d = await device();
    const localHosts = await d.list();
    const s = readRemoteSettings(remoteDir);
    const plusUse = s.plus?.use !== false;
    let plusRes = null;
    if (plusUse && workerRequest) {
      try { plusRes = await workerRequest('plus-hosts', { fresh }); }
      catch {}
    }
    rememberCloudHostId(plusRes?.hosts);
    const result = [];
    const seenHostIds = new Set();

    for (const rec of localHosts) {
      const isPlus = rec.via === 'plus';
      if (isPlus && !plusUse) continue;
      seenHostIds.add(`${rec.hostId}:${rec.via ?? 'own'}`);
      result.push(hostRow({ ...rec, ...(isCloudHost(rec.hostId) ? { cloud: true } : {}) }, { windowOpen: isWindowOpen(rec.hostId) }));
    }

    if (plusUse && plusRes?.hosts) {
      for (const ph of plusRes.hosts) {
        if (plusRes.ownHostId && ph.hostId === plusRes.ownHostId) continue;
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
          ...(ph.kind === 'cloud' ? { cloud: true } : {}),
        }, { windowOpen: false }));
      }
    }
    return result;
  }

  const fail = e => ({ ok: false, code: e?.code ?? 'error', message: String(e?.message ?? e) });

  const CONNECTION_FAILURE_TEXT = {
    'unknown-host': () => t('remote.hosts.unknown'),
    update: () => 'host update required',
    method: () => 'method not allowed',
    path: () => 'invalid path',
    'too-large': () => 'response too large',
    timeout: () => 'request timed out',
    closed: () => 'window closed',
    'cloud-stopped': () => 'cloud host is stopped',
    'cloud-unavailable': () => 'cloud host is unavailable',
    'not-signed-in': () => 'not signed in',
  };
  const connectionFail = e => {
    const code = typeof e?.code === 'string' && Object.hasOwn(CONNECTION_FAILURE_TEXT, e.code) ? e.code : 'error';
    return { ok: false, code, ...(['tenant_host_limit', 'capacity', 'tenant_credit_exhausted'].includes(e?.reason) ? { reason: e.reason } : {}), message: CONNECTION_FAILURE_TEXT[code]?.() ?? 'host connection failed' };
  };

  function attach() {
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

    ipcMain.handle('pleiad:host-connection-open', async (event, hostId, opts = {}) => {
      trust.check(event, ['local']);
      try {
        if (!HOST_ID.test(String(hostId))) throw Object.assign(new Error(t('remote.hosts.unknown')), { code: 'unknown-host' });
        const scope = await ensureCloudHost(hostId, { wake: opts?.wake === true, cause: opts?.cause });
        const px = await (await device()).open(hostId, scope?.tenantId ? scope : null);
        if (!trackEmbeddedOwner(hostId, event.sender)) {
          await closeIfUnheld(hostId);
          throw Object.assign(new Error('window closed'), { code: 'closed' });
        }
        return { ok: true, hostId, url: px.url, token: px.token, status: publicStatus(px.status, connectedAt.get(hostId) ?? null) };
      } catch (e) { return connectionFail(e); }
    });
    // 主の窓の右パネルに出す、このホストのページの行き先と、1 回きりの券（core/remote/host-pages.mjs）。
    // 主の窓が口を開いているホストだけ。枠に入れてよい親は、頼んだ窓が今出している origin から main が決める
    ipcMain.handle('pleiad:host-page-ticket', async (event, hostId) => {
      trust.check(event, ['local']);
      if (!HOST_ID.test(String(hostId)) || !embeddedSenders.get(event.sender)?.hosts.has(hostId)) return null;
      const proxy = await (await device()).proxy(hostId);
      if (proxy?.status?.state !== 'connected') return null;
      const pages = proxy.openPages(new URL(event.sender.getURL()).origin);
      return pages && { origin: pages.origin, ticket: pages.issue() };
    });
    ipcMain.handle('pleiad:host-connection-close', async (event, hostId) => {
      trust.check(event, ['local']);
      try {
        if (HOST_ID.test(String(hostId))) await releaseEmbeddedOwner(hostId, event.sender);
        return { ok: true };
      } catch (e) { return connectionFail(e); }
    });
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
    ipcMain.handle('pleiad:hosts-rename', async (event, hostId, label, via = 'own') => {
      trust.check(event, ['local']);
      try {
        await (await device()).rename(hostId, String(label ?? ''), via);
        const rec = (await (await device()).list()).find(h => h.hostId === hostId && (h.via ?? 'own') === via);
        onRenameHost?.(hostId, displayName(rec), via);
        pushHosts();
        return { ok: true };
      } catch (e) { return fail(e); }
    });
    ipcMain.handle('pleiad:hosts-remove', async (event, hostId, via = 'own', uid) => {
      trust.check(event, ['local']);
      try {
        if (via === 'plus' && uid !== undefined) {
          const connected = (await (await device()).list()).some(h => h.hostId === hostId && h.via === via && h.state === 'connected');
          if (connected || isCloudHost(hostId)) return { ok: false };
          const result = await workerRequest('plus-remove-host', { hostId, uid }, { timeoutMs: 20000 });
          if (!result?.ok) return { ok: false, reauth: result?.reauth };
        }
        pages.drop(hostId);
        onBeforeRemoveHost?.(hostId, via);
        await (await device()).remove(hostId, via);
        await agentBridge?.refresh();
        pushHosts();
        return { ok: true };
      } catch (e) { return fail(e); }
    });

    require('./window-drafts.cjs').attachWindowDrafts(deps, { device, hasEmbeddedOwner }, partitionFor, hasHostHold);
    createRowStores({ device, workerRequest, usesPlus: () => readRemoteSettings(remoteDir).plus.use }).attach({ ipcMain, trust });

    app.on('will-quit', () => { devicePromise?.then(d => d.closeAll()).catch(() => {}); });
  }

  function attachWorker(worker) {
    const { attachRemoteAgentBridge } = require('./remote-agent-bridge.cjs');
    agentBridge = attachRemoteAgentBridge(worker, {
      getDevice: device, log: line => console.warn('[remote-agent]', line),
      hostExtras: hostId => (isCloudHost(hostId) ? { cloud: true } : {}),
      logDeliveryFailure: () => {
        if (worker.connected === false) desktopLog?.info('remote agent: host state delivery skipped while server link is disconnected');
        else desktopLog?.warn('remote agent: could not send host state to server');
      },
    });
    agentBridge.refresh();
    return agentBridge;
  }

  async function retryHost(hostId) {
    (await device()).retry(hostId);
    await agentBridge?.refresh();
  }

  return {
    pages, releasePages,
    resume() {
      for (const win of localWindows()) win.webContents.send('pleiad:host-connection-resume');
    },
    attach, attachWorker, device, listHosts, pushHosts, getPlusMeta, setPlusUse, ensureCloudHost, isCloudHost,
    publicStatus, hasEmbeddedOwner, closeIfUnheld, connectedAt, retryHost, fail, localWindows,
  };
}

module.exports = {
  createRemoteHosts, partitionFor, HOST_ID, displayName, relayLabel, formatCode, publicStatus, hostRow, isLoopbackHost,
};
