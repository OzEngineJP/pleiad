// WSL ホストの口（docs/specs/desktop.md）。main で動く。
// WSL のディストロを、本体の窓の作業場所のホストの 1 つとして出す。別の窓は開かない:
//   - 一覧（pleiad:wsl-hosts）: ディストロごとのホスト ID・動いているか・Node が足りるか。変わったら pleiad:wsl-hosts-changed で知らせる
//   - 口（desktop/remote-hosts.cjs の hostConnections が WSL のホスト ID をここへ回す）: 動いていれば WSL のサーバーの URL とトークンを返す。
//     止まっていれば cloud-stopped（送るときに起こす。web/host-router.mjs の settleForSend）。wake で写して起こす
//   - 管理（設定 › ホストと端末 › WSL）: 止める・写した木を消す
// WSL のサーバーへは 127.0.0.1 の転送で直接つなぐ。中継・ペアリング・端末の鍵は使わない（同じ PC の同じ利用者）。
const { safeStorageCipher } = require('./secret-bridge.cjs');

/** Node の判定を覚えておく時間（Node を探すには利用者の対話のシェルを 1 回起こすので、一覧のたびには探さない） */
const NODE_CHECK_TTL_MS = 10 * 60_000;

const failOf = e => ({ ok: false, code: e?.code ?? 'error', message: String(e?.message ?? e) });

/**
 * deps:
 *   hosts    desktop/wsl.cjs の createWslHosts の戻り値
 *   notify() 一覧が変わった（本体の窓へ pleiad:wsl-hosts-changed を送る）
 *   log      1 行の文字列
 */
function createWslConnections({ hosts, notify = () => {}, onTargets = () => {}, log = () => {}, now = Date.now }) {
  let rows = [];                       // 最後に読んだ一覧（desktop/wsl.cjs の listDistros の行）
  const nodeChecks = new Map();        // distro -> { at, node, nodeOk }
  const live = new Map();              // hostId -> { distro, origin, token, seq }（seq は覚えた順番。一覧の読み出しと起こしの前後を比べる）
  let liveSeq = 0;
  // 起きている WSL のサーバーの口が変わったら、この PC のサーバーへ渡す（右の欄のページの中継。core/wsl-page-forward.mjs）
  let sentTargets = '[]';
  const targets = () => [...live].map(([hostId, entry]) => ({ hostId, origin: entry.origin, token: entry.token }));
  function publishTargets() {
    const next = JSON.stringify(targets());
    if (next === sentTargets) return;
    sentTargets = next;
    onTargets(targets());
  }
  const starting = new Map();          // distro -> { promise, phase }
  const failures = new Map();          // hostId -> code（最後の起こしの失敗。次に起こし始めたら消す）
  let listing = null;

  const rowOf = hostId => rows.find(row => row.hostId === hostId) ?? null;

  /** 画面へ渡す 1 行。state: running | stopped | starting | needNode | unknown */
  function publicRow(row) {
    const start = starting.get(row.name);
    const check = nodeChecks.get(row.name);
    // 起こしたときの判定（Node が無かった・起きた）が、一覧で読んだ判定より新しい
    const nodeOk = check ? check.nodeOk ?? null : row.nodeOk ?? null;
    const running = live.has(row.hostId) || row.running === true;
    // 動いているかを読めなかった（awake が null・中のサーバーを読めず running が null）ときは、止まっていると言わず unknown
    const unread = row.awake === null || row.running === null;
    const state = start ? 'starting' : running ? 'running' : nodeOk === false ? 'needNode' : unread ? 'unknown' : 'stopped';
    return {
      hostId: row.hostId, name: row.name, isDefault: row.isDefault === true, state,
      ...(start ? { phase: start.phase } : {}),
      ...(failures.has(row.hostId) ? { failure: failures.get(row.hostId) } : {}),
      awake: row.awake ?? null, nodeOk, installed: row.installed ?? null,
    };
  }

  /** ディストロの一覧を読み直す。Node は覚えた判定が古いものだけ探す */
  function list() {
    if (listing) return listing;
    listing = (async () => {
      // 探し直すのは、動いているディストロの判定が無い・古いときだけ（止まったディストロの古い判定では、ほかを探し直さない）
      const stale = rows.length === 0 || rows.some(row => row.awake && (!nodeChecks.has(row.name) || now() - nodeChecks.get(row.name).at > NODE_CHECK_TTL_MS));
      // この一覧が走り出す前に覚えていた口まで。読み直しの間に覚えた口（起こしがこの一覧より後に終わった）は、古い行で捨てない
      const seqBefore = liveSeq;
      const next = await hosts.listDistros({ withNode: stale });
      for (const row of next) {
        // 読み直しの間に起き上がったディストロ: この一覧の行は起こす前の読み（running: false・古いホスト ID）なので、覚えた口を捨てず、起こした後の値に直す
        const fresh = [...live].find(([, entry]) => entry.distro === row.name && entry.seq > seqBefore);
        if (fresh) {
          row.hostId = fresh[0];
          row.awake = true;
          row.running = true;
          continue;
        }
        if (stale && row.awake) nodeChecks.set(row.name, { at: now(), node: row.node, nodeOk: row.nodeOk });
        // 止まった・中のサーバーが落ちたディストロは、覚えた口を捨てる（動いているかを読めなかった（running が null）ときは残す）
        if (row.awake === false || (row.awake === true && row.running === false && !starting.has(row.name))) live.delete(row.hostId);
      }
      rows = next;
      publishTargets();
      return rows.map(publicRow);
    })().finally(() => { listing = null; });
    return listing;
  }

  const reply = (hostId, entry) => ({
    ok: true, hostId, url: `${entry.origin}/?token=${encodeURIComponent(entry.token)}`, token: entry.token, status: { state: 'connected' },
  });

  /** 起こす（同じディストロは 1 本にまとめる）。写し・起こしの段階を一覧で知らせる */
  function startDistro(row) {
    const running = starting.get(row.name);
    if (running) return running.promise;
    const entry = { phase: 'starting', promise: null };
    failures.delete(row.hostId);
    entry.promise = (async () => {
      try {
        const started = await hosts.start(row.name, { onPhase: phase => { entry.phase = phase; notify(); } });
        live.set(started.hostId, { distro: row.name, origin: started.origin, token: started.token, seq: ++liveSeq });
        publishTargets();
        nodeChecks.set(row.name, { at: now(), node: null, nodeOk: true });
        if (started.hostId !== row.hostId) {
          // 中のサーバーが前から別のホスト ID を持っていた（WSL で Pleiad を使っていた）。一覧をその ID で出し直す
          rows = rows.map(r => r.name === row.name ? { ...r, hostId: started.hostId, running: true, awake: true } : r);
        } else {
          rows = rows.map(r => r.name === row.name ? { ...r, running: true, awake: true } : r);
        }
        return started;
      } catch (e) {
        if (e?.code === 'no-node') nodeChecks.set(row.name, { at: now(), node: null, nodeOk: false });
        failures.set(row.hostId, e?.code ?? 'error');
        log(`wsl host ${row.name}: start failed: ${e?.code ?? ''} ${e?.message ?? e}`);
        throw e;
      } finally {
        starting.delete(row.name);
        notify();
      }
    })();
    starting.set(row.name, entry);
    notify();
    return entry.promise;
  }

  return {
    list,
    /** このホスト ID が WSL のものか（desktop/remote-hosts.cjs が口の頼みを回す判定） */
    owns: hostId => Boolean(rowOf(hostId)) || live.has(hostId),
    /** 口を開く。戻り値は desktop/remote-hosts.cjs の pleiad:host-connection-open と同じ形 */
    async open(hostId, { wake = false } = {}) {
      if (!rows.length) await list().catch(() => null);
      const known = live.get(hostId);
      if (known) return reply(hostId, known);
      const row = rowOf(hostId);
      if (!row) return { ok: false, code: 'unknown-host' };
      // 中のサーバーが動いていれば、起こさずに付ける（トークンが分からなければ hosts.start が起こし直す）
      if (!wake && row.running !== true && !starting.has(row.name)) return { ok: false, code: 'cloud-stopped' };
      try {
        const started = await startDistro(row);
        if (started.hostId !== hostId) return { ok: false, code: 'unknown-host' };
        return reply(hostId, live.get(hostId));
      } catch (e) {
        // 起こせなかった: 止まったまま（送ると起こし直す）。理由は画面の案内に出す（web/client-wire/hosts.mjs の onWakeFailure）
        return { ok: false, code: 'cloud-stopped', reason: e?.code === 'no-node' ? 'wsl-no-node' : 'wsl-start-failed', message: String(e?.message ?? e) };
      }
    },
    /** HTTP の宛先（127.0.0.1 の WSL のサーバー）とクッキー。動いていなければ null */
    httpTarget(hostId) {
      const entry = live.get(hostId);
      return entry ? { origin: entry.origin, cookie: `pleiad_token=${encodeURIComponent(entry.token)}` } : null;
    },
    async stop(distro) {
      const row = rows.find(r => r.name === distro);
      const result = await hosts.stop(distro);
      if (row) { live.delete(row.hostId); publishTargets(); }
      rows = rows.map(r => r.name === distro ? { ...r, running: false } : r);
      notify();
      return { ok: true, ...result };
    },
    async remove(distro) {
      const row = rows.find(r => r.name === distro);
      const result = await hosts.remove(distro);
      if (row) { live.delete(row.hostId); publishTargets(); }
      rows = rows.map(r => r.name === distro ? { ...r, running: false, installed: false } : r);
      notify();
      return { ok: true, ...result };
    },
    /** 今の一覧（読み直さない） */
    rows: () => rows.map(publicRow),
    /** 起きている WSL のサーバーの口（この PC のサーバーが立ち直したときに渡し直す） */
    targets,
  };
}

/** IPC の口（本体の窓だけ）。一覧・止める・消す */
function attachWslIpc({ ipcMain, trust, connections }) {
  ipcMain.handle('pleiad:wsl-hosts', async event => {
    trust.check(event, ['local']);
    try { return { ok: true, hosts: await connections.list() }; }
    catch (e) { return { ...failOf(e), code: e?.code === 'wsl-timeout' || e?.code === 'wsl-failed' || e?.code === 'ENOENT' ? 'wsl-unavailable' : (e?.code ?? 'error') }; }
  });
  ipcMain.handle('pleiad:wsl-stop', async (event, distro) => {
    trust.check(event, ['local']);
    try { return await connections.stop(String(distro ?? '')); } catch (e) { return failOf(e); }
  });
  ipcMain.handle('pleiad:wsl-remove', async (event, distro) => {
    trust.check(event, ['local']);
    try { return await connections.remove(String(distro ?? '')); } catch (e) { return failOf(e); }
  });
}

/**
 * main の入口（Windows だけ呼ぶ）。配布版は resources\app の manifest から WSL ホストを作り、provider（desktop/remote-hosts.cjs へ渡した入れ物）に
 * 口を差し込む。開発版（manifest の無い木）と manifest が読めないときは、一覧に「使えない」を返す（ホストに出さない）。
 */
function attachWslHosts({ app, ipcMain, trust, safeStorage, provider, notify = () => {}, onTargets = () => {}, desktopLog = null, log = () => {} }) {
  const unavailable = () => { ipcMain.handle('pleiad:wsl-hosts', () => ({ ok: false, code: 'wsl-unavailable' })); };
  if (!app.isPackaged) { unavailable(); return Promise.resolve(null); }
  const path = require('node:path');
  const { createWslHosts, createWslRunner, pickLoopbackPort, probeServerHostId } = require('./wsl.cjs');
  const { readManifest } = require('./runtime-manifest.cjs');
  const appRoot = path.join(process.resourcesPath, 'app');
  return readManifest(appRoot).then(manifest => {
    const { run, spawnDetached } = createWslRunner();
    const hosts = createWslHosts({
      run, spawnDetached, appRoot, manifest, stateDir: app.getPath('userData'), pickPort: port => pickLoopbackPort(port),
      probeHostId: (origin, token) => probeServerHostId(origin, token),
      cipher: safeStorageCipher({ safeStorage, platform: process.platform }),
      log: line => desktopLog?.info(line),
    });
    const connections = createWslConnections({ hosts, notify, onTargets, log: line => desktopLog?.info(line) });
    attachWslIpc({ ipcMain, trust, connections });
    provider.use(connections);
    return connections;
  }, () => { log('wsl hosts: resources/app manifest is unavailable; WSL hosts stay hidden'); unavailable(); return null; });
}

/**
 * desktop/remote-hosts.cjs へ渡す入れ物。WSL の口は manifest を読んだあとで決まるので、後から use で差し込む。
 * 差し込む前・Windows 以外は、どのホスト ID も WSL のものではない
 */
function createWslProvider() {
  let impl = null;
  return {
    use(next) { impl = next; },
    owns: hostId => Boolean(impl?.owns(hostId)),
    open: (hostId, opts) => impl ? impl.open(hostId, opts) : Promise.resolve({ ok: false, code: 'unknown-host' }),
    httpTarget: hostId => impl?.httpTarget(hostId) ?? null,
  };
}

module.exports = { createWslConnections, attachWslIpc, attachWslHosts, createWslProvider, NODE_CHECK_TTL_MS };
