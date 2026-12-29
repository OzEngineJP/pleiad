import { bootDesktop } from '../lib/desktop-boot.mjs';
// デスクトップ版の端末（docs/specs/remote-relay.md。issue #14）の、Electron を起こさずに確かめられる部分。
//   - 窓ごとのオリジンの表（desktop/window-trust.cjs）: 送り元の窓・本体フレーム・オリジン・窓の種類
//   - 接続と権限・ページの保持、端末の設定、スマホの帯
//   - 本体の文言（desktop/i18n.cjs）: desktop の辞書を言語ごとに引く
import { EventEmitter } from 'node:events';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { N } from '../lib/dom-stub.mjs';
import { createResidentPublisher } from '../../core/remote/resident.mjs';
import { createMainPort } from '../../core/main-port.mjs';
import { hostLine } from '../../web/remote-hosts.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const { createWindowTrust, originOf } = require('../../desktop/window-trust.cjs');
const rh = require('../../desktop/remote-hosts.cjs');
const desktopI18n = require('../../desktop/i18n.cjs');

export const name = 'desktop-remote';
export const title = 'デスクトップ版の端末: 窓ごとの信頼・接続・ページの保持';

const HOST_ID = 'abcdefghijklmnopqrstuvwxyz';   // base32（小文字）の 26 字

/** preload を偽の electron で走らせ、exposeInMainWorld に渡ったものと送った口を集める */
function runPreload(file, argv = []) {
  const exposed = {}, sent = [], invoked = [];
  const electron = {
    contextBridge: { exposeInMainWorld: (key, api) => { exposed[key] = api; } },
    ipcRenderer: {
      send: (ch, ...a) => sent.push([ch, ...a]),
      invoke: (ch, ...a) => { invoked.push([ch, ...a]); return Promise.resolve(null); },
      on: (ch, fn) => { (listeners[ch] ??= []).push(fn); }, removeListener: () => {},
    },
  };
  const listeners = {};
  const emit = (ch, ...a) => { for (const fn of listeners[ch] ?? []) fn({}, ...a); };
  const code = fs.readFileSync(path.join(ROOT, 'desktop', file), 'utf8');
  vm.runInNewContext(code, {
    require: m => { if (m === 'electron') return electron; throw new Error(`preload は ${m} を読めない（sandbox）`); },
    process: { argv, platform: 'win32' }, decodeURIComponent, JSON,
  }, { filename: file });
  return { exposed, sent, invoked, emit, listeners };
}

function fakeWindow(url) {
  const mainFrame = { url };
  const contents = { mainFrame };
  const handlers = {};
  return { webContents: contents, isDestroyed: () => false, once: (ev, fn) => { handlers[ev] = fn; }, fire: ev => handlers[ev]?.(), frame: mainFrame };
}

export default async function (t) {
  // ---------------------------------------------------------------- 窓ごとのオリジンの表
  {
    const trust = createWindowTrust();
    const local = fakeWindow('http://127.0.0.1:7420/');
    const preview = fakeWindow('http://127.0.0.1:51001/?token=x');
    trust.register(local, { kind: 'local', origin: 'http://127.0.0.1:7420' });
    trust.register(preview, { kind: 'preview', origin: 'http://127.0.0.1:51001', hostId: HOST_ID });
    const main = win => ({ sender: win.webContents, senderFrame: win.webContents.mainFrame });
    t.ok('ローカルの窓はローカルの口を通る', trust.find(main(local), ['local'])?.kind === 'local');
    t.ok('プレビューの窓からローカルの口（choose-folder・update）は通らない', trust.find(main(preview), ['local']) === null);
    t.ok('ローカルの窓からプレビューの口は通らない', trust.find(main(local), ['preview']) === null);
    t.ok('ほかの PC へ の口（hosts-*）を受けるローカルの窓を一覧できる', trust.entries('local').length === 1 && trust.entries('local')[0].window === local);
    preview.frame.url = 'http://127.0.0.1:51002/';
    t.ok('プレビューの窓が別のポート（別のオリジン）に移っていたら通らない', trust.find(main(preview), ['preview']) === null);
    preview.frame.url = 'http://127.0.0.1:51001/x';
    const sub = { sender: preview.webContents, senderFrame: { url: 'http://127.0.0.1:51001/' } };
    t.ok('埋め込みの枠（本体フレームでない）からは通らない', trust.find(sub, ['preview']) === null);
    t.ok('表に無い送り元は通らない', trust.find({ sender: {}, senderFrame: {} }, ['local', 'preview']) === null);
    preview.frame.url = 'http://evil.example/';
    let threw = false; try { trust.check(main(preview), ['preview']); } catch { threw = true; }
    t.ok('check は通らなければ例外', threw);
    preview.fire('closed');
    t.ok('閉じた窓は表から消える', trust.find(main(preview), ['preview']) === null && trust.entries('preview').length === 0);
    t.ok('originOf: http はオリジン、file は ? と # を除いた URL、ほかは null',
      originOf('http://127.0.0.1:1/a?b') === 'http://127.0.0.1:1' && originOf('file:///a/b.html?x#y') === 'file:///a/b.html' && originOf('javascript:alert(1)') === null);
  }

  // ---------------------------------------------------------------- ホストごとの保存先と状態
  {
    t.ok('partition はホストごと（persist:remote-<hostId>）', rh.partitionFor(HOST_ID) === `persist:remote-${HOST_ID}`);
    let threw = false; try { rh.partitionFor('../x'); } catch { threw = true; }
    t.ok('hostId の形でなければ partition を作らない', threw);
    t.ok('名前は 付けた名前 → ホストの名乗り → hostId の頭',
      rh.displayName({ label: 'home', hostName: 'desk' }) === 'home' && rh.displayName({ hostName: 'desk' }) === 'desk' && rh.displayName({ hostId: HOST_ID }) === HOST_ID.slice(0, 8));
    t.ok('中継はホスト名だけを出す', rh.relayLabel('https://relay.example.net/path?x') === 'relay.example.net' && rh.relayLabel('nope') === '');
    t.ok('確認コードは 3 桁ずつ', rh.formatCode('482193') === '482 193' && rh.formatCode(12) === '12');
    const st = rh.publicStatus({ state: 'offline', since: 1, retryAt: 2, closeCode: 1006, port: 5, hostName: 'desk', url: 'x' }, 9);
    t.ok('画面へ渡す状態に内部のもの（port・URL）を入れない', st.state === 'offline' && st.connectedAt === 9 && !('port' in st) && !('url' in st));
    t.ok('状態が無ければ接続中', rh.publicStatus(null).state === 'connecting');
    const row = rh.hostRow({ hostId: HOST_ID, hostName: 'desk', label: '', relayUrl: 'https://r.example/', state: 'revoked', deviceId: 'd1', port: 3 });
    t.ok('一覧の行: 取り消し済みは revoked、deviceId・port は出さない', row.state === 'revoked' && !('deviceId' in row) && !('port' in row) && row.relay === 'r.example');
  }

  // ---------------------------------------------------------------- preload の出し分け
  {
    const local = runPreload('preload.cjs');
    t.ok('ローカルの新旧名に同じ機能を渡し、リモート用は公開しない',
      local.exposed.pleiadDesktop === local.exposed.plyDesktop && Object.keys(local.exposed).length === 2);
    t.ok('窓の前面状態は窓ごとに一度だけ購読する',
      local.listeners['pleiad:window-front-changed']?.length === 1);
    const hosts = local.exposed.plyDesktop?.hosts;
    const hostConns = local.exposed.plyDesktop?.hostConnections;
    t.ok('ローカルの窓: 同じ PC のブリッジと ほかの PC へ・ホストごとの口を出し、plyRemoteは出さない',
      typeof local.exposed.plyDesktop?.chooseFolder === 'function' && typeof local.exposed.plyDesktop.update === 'function'
      && !('plyRemote' in local.exposed)
      && ['init', 'list', 'pair', 'cancelPair', 'rename', 'remove', 'onCode', 'onChange'].every(k => typeof hosts?.[k] === 'function')
      && !('open' in hosts) && !('openCloud' in (hosts ?? {})) && !('onOpen' in (hosts ?? {}))
      && ['open', 'close', 'http', 'onStatus'].every(k => typeof hostConns?.[k] === 'function'));
    hosts.pair('pleiad://pair?x');
    t.ok('ペアリングの口', local.invoked.map(s => s[0]).join() === 'pleiad:hosts-pair');
  }

  // ---------------------------------------------------------------- ほかの PC へ の一覧の行
  {
    const arow = rh.hostRow({ hostId: HOST_ID, hostName: 'desk', relayUrl: 'https://r.example/', state: 'connected', deviceId: 'd1', agentUse: true, agent: { allowed: true, state: 'ready' } });
    t.ok('一覧の行に、ホストの許可と線の状態が載る（前の版の agentUse・秘密は載らない）', arow.agentAllowed === true && arow.agentState === 'ready' && !('agentUse' in arow) && !('token' in arow));
  }

  // ---------------------------------------------------------------- モバイル版の殻の帯（web/remote-shell.mjs。デスクトップのバッジは U-5-1 で撤去済み）
  {
    const { setupHostBar, badgeView, remoteInfo, remoteHostDisplay } = await import('../../web/remote-shell.mjs');
    const mkDoc = () => {
      const html = new N('html'), body = new N('body'), bar = new N('div');
      bar.className = 'titlebar';
      body.append(bar);
      const aside = new N('aside'), railNav = new N('nav'), gear = new N('button'), list = new N('div');
      aside.id = 'sidebar';
      railNav.className = 'side-rail'; railNav.id = 'sideRail';
      gear.id = 'railSettings'; gear.tabIndex = -1;
      railNav.append(gear);
      list.className = 'groups';
      aside.append(railNav, list);
      body.append(aside);
      const listeners = {};
      return { documentElement: html, body, sidebar: aside, railNav, gear, list, querySelector: s => body.querySelector(s), addEventListener: (ty, fn) => { (listeners[ty] ??= []).push(fn); }, fire: (ty, e) => (listeners[ty] ?? []).forEach(f => f(e)) };
    };
    t.ok('plyRemote が無ければ描かない（ローカルの窓・ブラウザー版）', setupHostBar({ remote: undefined, doc: mkDoc() }) === null && remoteInfo({}) === null);
    t.ok('殻の名前が空ならホストの申告名へ退き、それも無ければ従来どおり短い id', remoteHostDisplay({ hostId: HOST_ID, hostName: '' }, 'desk') === 'desk' && remoteHostDisplay({ hostId: HOST_ID, hostName: '' }) === HOST_ID.slice(0, 8));
    t.ok('知らない状態は接続中として扱う', badgeView(remoteInfo({ hostId: HOST_ID, hostName: 'desktop-home' }), { state: 'weird' }).state === 'connected');
    for (const state of ['reapprove', 'removed', 'blocked', 'limit', 'update', 'signed-out', 'paused']) {
      const v = badgeView(remoteInfo({ hostId: HOST_ID, hostName: 'desktop-home' }), { state });
      t.ok(`${state}: 状態文言があり再試行は出さない`, v.state === state && v.suffix && !v.suffix.startsWith('remote.') && v.retry === false, JSON.stringify(v));
    }

    // モバイル版の殻（docs/specs/remote-relay.md）: 上端のホスト名の帯。押すとホスト一覧へ（面は出さない）
    let backs = 0;
    const mdoc = mkDoc();
    const mobile = setupHostBar({ remote: { hostId: HOST_ID, hostName: 'desktop-home', shell: 'mobile' }, doc: mdoc, back: () => { backs++; } });
    t.ok('モバイル: html に .remote と .remote-mobile', mdoc.documentElement.classList.contains('remote') && mdoc.documentElement.classList.contains('remote-mobile'));
    t.ok('モバイル: 帯は body の先頭、面は作らない', mdoc.body.children[0] === mobile.bar && mobile.pop === null && mobile.bar.children[0] === mobile.badge);
    t.ok('モバイル: 帯にホスト名、読み上げは「戻る」', mobile.badge.textContent.startsWith('desktop-home') && String(mobile.badge.attrs['aria-label']).startsWith('戻る'), mobile.badge.textContent);
    t.ok('モバイル: 状態が届くまでは「接続しています…」', mobile.badge.textContent === 'desktop-home· 接続しています…', mobile.badge.textContent);
    mobile.paint({ state: 'connected' });
    t.ok('モバイル: つながったら状態を書かない', mobile.badge.textContent === 'desktop-home', mobile.badge.textContent);
    mobile.badge.onclick();
    await new Promise(r => setTimeout(r, 0));
    t.ok('モバイル: 押すと backToHosts', backs === 1);
    let viaRemote = 0;
    const m2 = setupHostBar({ remote: { hostId: HOST_ID, shell: 'mobile', backToHosts: () => { viaRemote++; } }, doc: mkDoc(), back: () => { backs++; } });
    m2.badge.onclick();
    await new Promise(r => setTimeout(r, 0));
    t.ok('モバイル: plyRemote.backToHosts があればそちら（名前が無ければ hostId の頭）', viaRemote === 1 && backs === 1 && m2.badge.textContent.startsWith(HOST_ID.slice(0, 8)));
    // 塗りなしの H1 配置（2026-09-23）: タイトルの列があれば、タイトルの下に差しの青の添え字「⇄ ホスト名」も置く（700px 以下で見せる）
    const tdoc = mkDoc();
    const col = new N('div');
    col.className = 'title-col';
    tdoc.body.append(col);
    let subBacks = 0;
    const withSub = setupHostBar({ remote: { hostId: HOST_ID, hostName: 'desktop-home', shell: 'mobile', status: () => Promise.resolve({ state: 'host-offline' }) }, doc: tdoc, back: () => { subBacks++; } });
    await new Promise(r => setTimeout(r, 0));
    t.ok('モバイル: タイトルの列の中に添え字（ホスト名と状態）', withSub.sub && col.children.includes(withSub.sub) && withSub.sub.textContent.includes('desktop-home') && withSub.sub.textContent.includes('ホストがオフライン'), withSub.sub?.textContent);
    t.ok('モバイル: 添え字の読み上げは帯のバッジと同じ「戻る: …」', String(withSub.sub.attrs['aria-label']).startsWith('戻る') && withSub.sub.attrs['aria-label'] === withSub.badge.attrs['aria-label']);
    withSub.sub.onclick();
    await new Promise(r => setTimeout(r, 0));
    t.ok('モバイル: 添え字を押しても戻る', subBacks === 1);
    t.ok('モバイル: タイトルの列が無ければ添え字は作らない', mobile.sub === null);
  }

  // ---------------------------------------------------------------- 常駐の配線と本体の close
  {
    const { keepRunning } = require('../../desktop/resident.cjs');
    for (const remote of [false, true]) for (const keep of [false, true]) for (const routines of [0, 1]) {
      const main = await bootDesktop();
      main.keep = keepRunning({ remote, keepRunning: keep, routines });
      let prevented = 0;
      const close = () => main.window.emit('close', { preventDefault: () => prevented++ });
      main.lifecycleState.stopping = true;
      close();
      t.ok('再起動中は通知して閉じない', prevented === 1 && main.notification?.body === 'lifecycle.quitPending' && !main.hidden);
      main.lifecycleState.stopping = false;
      close();
      const stays = remote || routines > 0;
      t.ok('常駐中は隠し、それ以外は終了確認', prevented === 2 && !!main.hidden === stays && main.messages.some(m => m.type === 'running') === !stays);
      main.worker.emit('message', { type: 'running', work: { count: 1 } });
      main.window.emit('session-end');
      close();
      t.ok('終了中は閉じるのを妨げない', prevented === 2);
    }
    const sent = [];
    let rows = [{ paused: false }, { paused: true }];
    let botHost = { opsDeps: () => ({ routines: { list: async () => rows } }) };
    const publisher = mainPort => createResidentPublisher({ mainPort, residentPrefs: { get: () => ({ sleep: 'working' }) },
      getLocale: () => 'ja', getBotHost: () => botHost });
    const context = publisher(createMainPort({ parentPort: { postMessage: message => sent.push(message), on() {} } }));
    await context.postResident({ status: { enabled: false } });
    t.ok('起動時の通知はリモートが無効でも有効なルーティンの件数を届ける', sent.at(-1).state.routines === 1 && sent.at(-1).state.remote === false);
    rows = [{ paused: true }];
    context.onEvent({ type: 'routinesChanged' });
    await new Promise(resolve => setImmediate(resolve));
    t.ok('窓の接続が無くてもルーティンの変更を main へ届ける', sent.length === 2 && sent.at(-1).state.routines === 0);
    await context.postResident();
    t.ok('同じ状態は送り直さない', sent.length === 2);
    context.reset();
    await context.postResident();
    t.ok('main の付け直しでは同じ状態も送り直す', sent.length === 3 && sent.at(-1).state.routines === 0);
    const reads = [];
    botHost = { opsDeps: () => ({ routines: { list: () => new Promise(resolve => reads.push(resolve)) } }) };
    const older = context.postResident();
    const newer = context.postResident();
    reads[1]([{ paused: false }, { paused: false }]);
    await newer;
    reads[0]([]);
    await older;
    t.ok('件数の読み込みが前後しても古い状態でトレイを消さない', sent.length === 4 && sent.at(-1).state.routines === 2);
    botHost = null;
    await context.postResident();
    t.ok('bots-host が無ければ従来どおり 0 件として送る', sent.at(-1).state.routines === 0);
    await publisher(createMainPort({})).postResident();
    t.ok('通常のサーバー版にはデスクトップの通知を送らない', sent.length === 5);
  }

  // ---------------------------------------------------------------- ホストへの接続
  {
    const hostId1 = HOST_ID;
    const hostId2 = 'bcdefghijklmnopqrstuvwxyza';
    const setupHarness = ({ plusUse = true, workerRequest = null, cloudHostId = null, customPort = null, extraDeps = {} } = {}) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ply-desktop-remote-'));
      const remoteDir = path.join(dir, 'remote-hosts-dev');
      fs.mkdirSync(remoteDir, { recursive: true });
      fs.writeFileSync(path.join(remoteDir, 'settings.json'), JSON.stringify({ plus: { use: plusUse }, ...(cloudHostId ? { cloudHostId } : {}) }));

      const ipcHandles = new Map();
      let nextPort = 52001;
      const ports = new Map();
      const portOf = id => {
        if (!ports.has(id)) ports.set(id, nextPort++);
        return ports.get(id);
      };
      const records = [
        { hostId: hostId1, hostName: 'desk1', relayUrl: 'https://relay.example.net', via: 'own', port: portOf(hostId1), state: 'connected' },
        { hostId: hostId2, hostName: 'desk2', relayUrl: 'https://relay.example.net', via: 'own', port: portOf(hostId2), state: 'host-offline' },
        { hostId: 'zzzzzzzzzzzzzzzzzzzzzzzzzz', hostName: 'plus-pc', relayUrl: 'https://relay.example.net', via: 'plus', port: portOf('plus-pc'), state: 'connected' },
      ];
      let removed = new Set();
      class FakeWindow extends EventEmitter {
        constructor(opts = {}) {
          super();
          this._destroyed = false;
          this.webContents = new EventEmitter();
          this.webContents.mainFrame = { url: opts._url || 'about:blank' };
          this.webContents.send = () => {};
          this.webContents.isDestroyed = () => this._destroyed;
        }
        isDestroyed() { return this._destroyed; }
      }

      const trust = createWindowTrust();
      const localWin = new FakeWindow({ _url: 'http://127.0.0.1:7420/' });
      trust.register(localWin, { kind: 'local', origin: 'http://127.0.0.1:7420' });

      const closedHosts = [];
      const admitted = [];
      const deviceEmitter = new EventEmitter();
      const fakeDevice = {
        store: { credentials: async () => null },
        async admit(input) { admitted.push(input); const rec = records.find(r => r.hostId === input.hostId); if (rec) rec.via = 'plus'; },
        on: (ev, fn) => deviceEmitter.on(ev, fn),
        async list() { return records.filter(r => !removed.has(r.hostId)); },
        async open(id) {
          const port = customPort?.(id) ?? portOf(id);
          const rec = records.find(r => r.hostId === id);
          return { port, token: `tok-${id}`, url: `http://127.0.0.1:${port}/?token=tok-${id}`, status: { state: 'connected' }, link: { via: rec?.via ?? 'own' } };
        },
        async proxy(id) {
          const port = customPort?.(id) ?? portOf(id);
          return { port, token: `tok-${id}`, url: `http://127.0.0.1:${port}/?token=tok-${id}`, status: { state: 'connected' } };
        },
        async close(id) { closedHosts.push(id); },
        async disconnect() {},
        async remove(id) { removed.add(id); },
        async closeAll() {},
      };

      const deps = {
        app: { getPath: () => dir, getAppPath: () => dir, isPackaged: false, getVersion: () => '1.2.3', on() {}, setUserTasks() {} },
        dir: remoteDir,
        session: { fromPartition: () => ({ setPermissionRequestHandler() {}, cookies: { async set() {} } }) },
        ipcMain: {
          handle: (ch, fn) => ipcHandles.set(ch, fn),
        },
        safeStorage: {},
        trust,
        createDevice: () => fakeDevice,
        workerRequest,
        ...extraDeps,
      };
      const hosts = rh.createRemoteHosts(deps);
      hosts.attach();

      const senderOf = win => ({ sender: win.webContents, senderFrame: win.webContents.mainFrame });
      const invokeIpc = (ch, win, ...args) => ipcHandles.get(ch)(senderOf(win), ...args);

      return {
        dir, localWin, hosts, invokeIpc,
        ipcHandles, trust, closedHosts, deviceEmitter, admitted,
        cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
      };
    };

    {
      const calls = [];
      const h = setupHarness({ workerRequest: async (kind, args) => {
        if (kind !== 'plus-remove-host') return { ok: true, hosts: [] };
        calls.push(args);
        return { ok: args.uid === 'owner' };
      } });
      try {
        const remove = (id, uid) => h.invokeIpc('pleiad:hosts-remove', h.localWin, id, 'plus', uid);
        t.ok('接続中の PC は外さない', !(await remove('zzzzzzzzzzzzzzzzzzzzzzzzzz', 'owner')).ok && !calls.length);
        t.ok('Plus が断ったら手元にも失敗を返す', !(await remove(hostId2, 'previous')).ok);
        t.ok('外す確認の時のアカウントと PC を渡す', (await remove(hostId2, 'owner')).ok &&
          calls.length === 2 && calls[1].hostId === hostId2 && calls[1].uid === 'owner');
      } finally { h.cleanup(); }
    }

    {
      const unpairedId = 'cdefghijklmnopqrstuvwxyzab';
      const h = setupHarness({ workerRequest: async kind => kind === 'plus-hosts' ? { ok: true, hosts: [
        { hostId: hostId1, online: false },
        { hostId: hostId2, online: true },
        { hostId: unpairedId, name: 'new PC', online: true },
      ] } : null });
      try {
        const { hosts } = await h.invokeIpc('pleiad:hosts-list', h.localWin);
        const [connected, offline, unpaired] = hosts;
        t.ok('一覧は古い Plus 台帳より登録済み PC の線を優先する',
          connected.state === 'connected' && !hostLine(connected).sub && !Object.hasOwn(connected, 'plusOnline')
          && offline.state === 'host-offline' && Boolean(hostLine(offline).sub) && !Object.hasOwn(offline, 'plusOnline'),
          JSON.stringify(hosts));
        t.ok('ペアリング前の PC は Plus 台帳から見つかる',
          hosts.some(h => h.hostId === unpairedId && h.state === 'unpaired' && h.plusOnline === true && hostLine(h).needsApproval), JSON.stringify(hosts));
      } finally { h.cleanup(); }
    }

    {
      const h = setupHarness({ cloudHostId: hostId1, workerRequest: async kind => kind === 'plus-hosts' ? { ok: true, hosts: [
        { hostId: hostId1, online: true },
      ] } : null });
      try {
        const { hosts } = await h.invokeIpc('pleiad:hosts-list', h.localWin);
        t.ok('クラウドのホストも Plus のホストの一覧に出す（1 画面から選べる）', hosts.some(row => row.hostId === hostId1) && hosts.some(row => row.hostId === hostId2), JSON.stringify(hosts));
        t.ok('登録済みのクラウドの行には cloud の印が残る', hosts.find(row => row.hostId === hostId1)?.cloud === true, JSON.stringify(hosts));
        await h.invokeIpc('pleiad:hosts-set-plus-use', h.localWin, false);
        const saved = JSON.parse(fs.readFileSync(path.join(h.dir, 'remote-hosts-dev', 'settings.json'), 'utf8'));
        t.ok('公式の中継のスイッチを変えてもクラウドのホストの id は残る', saved.cloudHostId === hostId1 && saved.plus.use === false, JSON.stringify(saved));
      } finally { h.cleanup(); }
    }

    // 1a-0d. worker が混んでいて券の返事が main の待ちに届かないときは、ログで見分けられる（main の時間切れは code を持たない）
    {
      let scope = null;
      const dev = {
        store: { hosts: async () => [], credentials: async () => null }, on() {}, list: async () => [],
        open: async (_id, s) => { scope = s; return { port: 52999, token: 't', url: 'http://127.0.0.1:52999/', status: { state: 'connected' }, link: { via: 'plus' } }; },
        close: async () => {}, closeAll: async () => {},
      };
      const h = setupHarness({ extraDeps: { createDevice: () => dev }, workerRequest: async kind => {
        if (kind === 'plus-hosts') return { ok: true, tenantId: 'tenant', relayUrl: 'http://127.0.0.1:1', hosts: [{ hostId: hostId1, tenantId: 'tenant', publicKey: 'K'.repeat(43) }] };
        if (kind === 'plus-ticket') throw new Error('timed out');   // desktop/main.cjs の workerRequest の時間切れと同じ形
        return null;
      } });
      let link = null;
      try {
        await h.invokeIpc('pleiad:host-connection-open', h.localWin, hostId1);
        const { DeviceLink } = await import('../../core/remote/device-link.mjs');
        const { generateKeyPair } = await import('../../core/remote/noise.mjs');
        const lines = [];
        link = new DeviceLink({
          creds: { hostId: hostId1, hostPublicKey: Buffer.alloc(32, 1), relayUrl: scope?.relayUrl, workspaceTicket: scope?.ticket },
          keyPair: generateKeyPair(), via: 'plus', shell: 'browser', log: line => lines.push(line),
        });
        link.start();
        for (let i = 0; i < 300 && !lines.some(line => line.includes('ticket failed')); i++) await new Promise(resolve => setTimeout(resolve, 10));
        t.ok('worker が返事をしない券の要求は code=worker-timeout でログに出る',
          lines.includes('remote device: ticket failed state=offline status=- code=worker-timeout'), JSON.stringify(lines));
      } finally { link?.stop(); h.cleanup(); }
    }

    // 1a. 止まっているクラウドのホストは、人が開いたときだけ起こす（お金）
    {
      const calls = [];
      const h = setupHarness({ cloudHostId: hostId1, workerRequest: async (kind, args) => {
        calls.push([kind, args?.op]);
        if (kind === 'plus-hosts') return { ok: true, hosts: [] };
        if (kind === 'plus-cloud') return { cloud: args?.op === 'wake'
          ? { visible: true, state: 'running', relayHostId: hostId1, relayHostKey: 'K'.repeat(43), relayUrl: 'https://relay.example.net' }
          : { visible: true, state: 'stopped', reason: null } };
        if (kind === 'plus-token') return { ok: true, idToken: 'id-token', uid: 'u-1' };
        return null;
      } });
      try {
        const noWake = await h.invokeIpc('pleiad:host-connection-open', h.localWin, hostId1);
        t.ok('止まっているクラウドは、起こさずに開こうとすると止まる（お金を使わない）',
          noWake?.ok === false && noWake?.code === 'cloud-stopped' && !calls.some(([kind, op]) => kind === 'plus-cloud' && op === 'wake'),
          JSON.stringify(noWake));
        const woken = await h.invokeIpc('pleiad:host-connection-open', h.localWin, hostId1, { wake: true });
        t.ok('人が開いたときはクラウドを起こして、許可を済ませてからつなぐ',
          woken?.ok === true && calls.some(([kind, op]) => kind === 'plus-cloud' && op === 'wake')
          && h.admitted.some(input => input.hostId === hostId1), JSON.stringify(woken));
      } finally { h.cleanup(); }
    }

    // 1a-2. Even when cloudHostId was never saved, the cloud row in the Plus list makes a stopped cloud selectable
    {
      const calls = [];
      const h = setupHarness({ workerRequest: async (kind, args) => {
        calls.push([kind, args?.op]);
        if (kind === 'plus-hosts') return { ok: true, hosts: [{ hostId: hostId1, kind: 'cloud', online: false }] };
        if (kind === 'plus-cloud') return { cloud: args?.op === 'wake'
          ? { visible: true, state: 'running', relayHostId: hostId1, relayHostKey: 'K'.repeat(43), relayUrl: 'https://relay.example.net' }
          : { visible: true, state: 'stopped', reason: null } };
        if (kind === 'plus-token') return { ok: true, idToken: 'id-token', uid: 'u-1' };
        return null;
      } });
      try {
        const noWake = await h.invokeIpc('pleiad:host-connection-open', h.localWin, hostId1);
        t.ok('a cloud whose id was never saved is still known from the list, and opening it without wake stops as cloud-stopped',
          noWake?.ok === false && noWake?.code === 'cloud-stopped' && !calls.some(([kind, op]) => kind === 'plus-cloud' && op === 'wake'),
          JSON.stringify(noWake));
        const woken = await h.invokeIpc('pleiad:host-connection-open', h.localWin, hostId1, { wake: true });
        t.ok('sending (wake) wakes the cloud learned from the list and admits it',
          woken?.ok === true && calls.some(([kind, op]) => kind === 'plus-cloud' && op === 'wake')
          && h.admitted.some(input => input.hostId === hostId1), JSON.stringify(woken));
      } finally { h.cleanup(); }
    }
    {
      const calls = [];
      const tenantId = 'workspace-a';
      const h = setupHarness({ workerRequest: async (kind, args) => {
        if (kind === 'plus-hosts') return { ok: true, tenantId, hosts: [{ hostId: hostId1, tenantId, kind: 'cloud' }] };
        if (kind === 'plus-cloud') {
          calls.push(args);
          return { cloud: { visible: true, state: 'stopped', reason: args.op === 'wake' ? 'tenant_host_limit' : null } };
        }
        return null;
      } });
      try {
        const result = await h.invokeIpc('pleiad:host-connection-open', h.localWin, hostId1, { wake: true });
        t.ok('組織の状態確認と起動は同じ組織に限る', calls.length === 2 && calls.every(c => c.tenantId === tenantId));
        t.ok('同時起動数の上限を画面に返す', result.ok === false && result.reason === 'tenant_host_limit');
      } finally { h.cleanup(); }
    }
    // 1a-3. 重なった送りが同じクラウドを起こすのは 1 回（お金）。覚えていた cloudHostId が古ければ、別のクラウドを起こさない
    {
      const calls = [];
      const h = setupHarness({ cloudHostId: hostId1, workerRequest: async (kind, args) => {
        calls.push([kind, args?.op]);
        await new Promise(resolve => setImmediate(resolve));
        if (kind === 'plus-hosts') return { ok: true, hosts: [{ hostId: hostId1, kind: 'cloud', online: false }] };
        if (kind === 'plus-cloud') return { cloud: args?.op === 'wake'
          ? { visible: true, state: 'running', relayHostId: hostId1, relayHostKey: 'K'.repeat(43), relayUrl: 'https://relay.example.net' }
          : { visible: true, state: 'stopped', reason: null } };
        if (kind === 'plus-token') return { ok: true, idToken: 'id-token', uid: 'u-1' };
        return null;
      } });
      try {
        const both = await Promise.all([
          h.invokeIpc('pleiad:host-connection-open', h.localWin, hostId1, { wake: true }),
          h.invokeIpc('pleiad:host-connection-open', h.localWin, hostId1, { wake: true }),
        ]);
        const wakes = calls.filter(([kind, op]) => kind === 'plus-cloud' && op === 'wake').length;
        t.ok('同じクラウドへ重なった送りは、起こすのを 1 回で済ませ、どちらも開ける', wakes === 1 && both.every(r => r?.ok === true), JSON.stringify({ wakes, both }));
      } finally { h.cleanup(); }
    }
    {
      const calls = [];
      const h = setupHarness({ cloudHostId: hostId1, workerRequest: async (kind, args) => {
        calls.push([kind, args?.op]);
        // クラウドは作り直され、一覧には新しい ID だけがある（設定に残っているのは古い ID）
        if (kind === 'plus-hosts') return { ok: true, hosts: [{ hostId: hostId2, kind: 'cloud', online: false }] };
        if (kind === 'plus-cloud') return { cloud: { visible: true, state: 'stopped', reason: null } };
        if (kind === 'plus-token') return { ok: true, idToken: 'id-token', uid: 'u-1' };
        return null;
      } });
      try {
        const stale = await h.invokeIpc('pleiad:host-connection-open', h.localWin, hostId1, { wake: true });
        t.ok('一覧に無い古い cloudHostId のために、別のクラウドを起こさない（unknown-host）',
          stale?.ok === false && stale?.code === 'unknown-host' && !calls.some(([kind, op]) => kind === 'plus-cloud' && op === 'wake'),
          JSON.stringify(stale));
      } finally { h.cleanup(); }
    }
    // 1a-4. 起動待ちの期限は 180 秒（Plus の受付からの期限）。開き始めに 1 度だけ決め、途中の呼び出しもその残りで切る（模擬の時計）
    {
      const BASE = Date.parse('2026-12-02T00:00:00.000Z');
      const S = 1000;
      const settle = async () => { for (let i = 0; i < 8; i += 1) await new Promise(resolve => setImmediate(resolve)); };
      const runningCloud = { visible: true, state: 'running', relayHostId: hostId1, relayHostKey: 'K'.repeat(43), relayUrl: 'https://relay.example.net' };
      function rig({ workerRequest, tenantRow = null }) {
        const clock = { t: 0, timers: [] };
        const deps = {
          now: () => BASE + clock.t,
          setTimer: (fn, ms) => { const entry = { fn, at: clock.t + ms, cleared: false, fired: false }; clock.timers.push(entry); return entry; },
          clearTimer: entry => { if (entry) entry.cleared = true; },
        };
        const h = setupHarness({ cloudHostId: hostId1, extraDeps: deps, workerRequest: (kind, args) => workerRequest(kind, args, clock) });
        async function advanceTo(ms) {
          for (;;) {
            const due = clock.timers.filter(e => !e.cleared && !e.fired && e.at <= ms).sort((a, b) => a.at - b.at)[0];
            if (!due) break;
            due.fired = true; clock.t = due.at; due.fn(); await settle();
          }
          clock.t = ms; await settle();
        }
        const open = () => {
          const o = { done: false, result: null };
          o.promise = h.invokeIpc('pleiad:host-connection-open', h.localWin, hostId1, { wake: true }).then(r => { o.done = true; o.result = r; });
          return o;
        };
        return { h, clock, advanceTo, open };
      }
      // 受け付けたあと、ずっと starting（古い Plus と同じ、追加の項目の無い返事）。runningAt に達したら running
      const startingForever = (calls, runningAt = Infinity) => async (kind, args, clock) => {
        if (kind === 'plus-hosts') return { ok: true, hosts: [{ hostId: hostId1, kind: 'cloud', online: false }] };
        if (kind === 'plus-token') return { ok: true, idToken: 'id-token', uid: 'u-1' };
        if (kind !== 'plus-cloud') return null;
        calls.push({ op: args.op, t: clock.t });
        if (clock.t >= runningAt) return { cloud: runningCloud };
        const woke = calls.some(c => c.op === 'wake');
        return { cloud: woke ? { visible: true, state: 'starting', reason: null } : { visible: true, state: 'stopped', reason: null } };
      };

      // 90 秒（前の期限）・97 秒を過ぎても待ち、180 秒で止める
      {
        const calls = [];
        const r = rig({ workerRequest: startingForever(calls) });
        try {
          const o = r.open(); await settle();
          await r.advanceTo(92 * S);
          const at92 = o.done;
          await r.advanceTo(97 * S);
          const at97 = o.done;
          await r.advanceTo(180 * S - 100);
          const before180 = o.done;
          await r.advanceTo(180 * S); await settle();
          t.ok('a cloud that stays starting is still awaited at 92 and 97 seconds and just before 180 seconds',
            !at92 && !at97 && !before180, JSON.stringify({ at92, at97, before180 }));
          t.ok('the wait ends at 180 seconds as cloud-unavailable (one wake, polling every 1.5 seconds without retryAt)',
            o.done && o.result?.ok === false && o.result?.code === 'cloud-unavailable' && calls.filter(c => c.op === 'wake').length === 1
            && calls.length > 100, JSON.stringify({ result: o.result, calls: calls.length }));
          const after = calls.length;
          await r.advanceTo(400 * S);
          t.ok('nothing is polled or sent after the deadline', calls.length === after);
        } finally { r.h.cleanup(); }
      }
      // 145 秒で running になれば開ける
      {
        const calls = [];
        const r = rig({ workerRequest: startingForever(calls, 145 * S) });
        try {
          const o = r.open(); await settle();
          await r.advanceTo(150 * S);
          t.ok('a cloud that becomes running at 145 seconds is opened', o.done && o.result?.ok === true && r.h.admitted.some(input => input.hostId === hostId1), JSON.stringify(o.result));
        } finally { r.h.cleanup(); }
      }
      // 呼び出しが戻ってこなくても、期限で切る（残りの時間で切るので、180 秒を越えて待たない）
      {
        const calls = [];
        const hang = async (kind, args, clock) => (kind === 'plus-cloud' && clock.t >= 100 * S && args.op === 'inspect' ? new Promise(() => {}) : startingForever(calls)(kind, args, clock));
        const r = rig({ workerRequest: hang });
        try {
          const o = r.open(); await settle();
          await r.advanceTo(180 * S - 100);
          const before = o.done;
          await r.advanceTo(180 * S); await settle();
          t.ok('a status call that never returns is cut off at 180 seconds from the start of the open',
            !before && o.done && o.result?.ok === false && o.result?.code === 'cloud-unavailable', JSON.stringify({ before, result: o.result }));
        } finally { r.h.cleanup(); }
      }
      // 名簿の読み込みが長引いても、その時間も同じ 180 秒に数える
      {
        const calls = [];
        const slowList = async (kind, args, clock) => (kind === 'plus-hosts' && args?.catalog ? new Promise(() => {}) : startingForever(calls)(kind, args, clock));
        const r = rig({ workerRequest: slowList });
        try {
          const o = r.open(); await settle();
          await r.advanceTo(180 * S - 100);
          const before = o.done;
          await r.advanceTo(180 * S); await settle();
          t.ok('a host list that never returns does not extend the 180 seconds, and no wake is sent after it',
            !before && o.done && !calls.some(c => c.op === 'wake'), JSON.stringify({ before, done: o.done, calls }));
        } finally { r.h.cleanup(); }
      }
      // 複数のタブ（同じホストへ重なった開き）: あとの開きは最初の開きの期限を共有する。起こすのは 1 回
      {
        const calls = [];
        const r = rig({ workerRequest: startingForever(calls) });
        try {
          const first = r.open(); await settle();
          await r.advanceTo(100 * S);
          const second = r.open(); await settle();
          await r.advanceTo(180 * S - 100);
          const before = first.done || second.done;
          await r.advanceTo(180 * S); await settle();
          t.ok('a second tab that joins at 100 seconds ends together with the first, at 180 seconds, with a single wake',
            !before && first.done && second.done && first.result?.ok === false && second.result?.ok === false
            && calls.filter(c => c.op === 'wake').length === 1, JSON.stringify({ before, first: first.result, second: second.result }));
          // 終わったあとの新しい開きは、新しい期限を持つ
          const third = r.open(); await settle();
          await r.advanceTo(190 * S);
          t.ok('an open after the flight ended gets its own deadline (still waiting 10 seconds in)', !third.done);
          await r.advanceTo(400 * S); await settle();
        } finally { r.h.cleanup(); }
      }
      // retryAt: その時刻まで起こしを送り直さない
      {
        const calls = [];
        const retryAt = new Date(BASE + 20 * S).toISOString();
        const w = async (kind, args, clock) => {
          if (kind === 'plus-hosts') return { ok: true, hosts: [{ hostId: hostId1, kind: 'cloud', online: false }] };
          if (kind === 'plus-token') return { ok: true, idToken: 'id-token', uid: 'u-1' };
          if (kind !== 'plus-cloud') return null;
          calls.push({ op: args.op, t: clock.t });
          if (args.op === 'wake') return { cloud: runningCloud };
          return { cloud: { visible: true, state: 'stopped', reason: null, retryAt } };
        };
        const r = rig({ workerRequest: w });
        try {
          const o = r.open(); await settle();
          await r.advanceTo(30 * S);
          const wakes = calls.filter(c => c.op === 'wake');
          t.ok('a stopped cloud with a retryAt 20 seconds ahead is not woken before retryAt, then woken once',
            o.done && o.result?.ok === true && wakes.length === 1 && wakes[0].t >= 20 * S, JSON.stringify({ result: o.result, calls }));
        } finally { r.h.cleanup(); }
      }
      // 組織のホストが理由つきで止まり（前の起動の失敗の直後など）、retryAt が先: その時刻まで待ってから 1 回だけ起こす
      {
        const calls = [];
        const tenantId = 'workspace-a';
        const retryAt = new Date(BASE + 15 * S).toISOString();
        const w = async (kind, args, clock) => {
          if (kind === 'plus-hosts') return { ok: true, tenantId, hosts: [{ hostId: hostId1, tenantId, kind: 'cloud' }] };
          if (kind !== 'plus-cloud') return null;
          calls.push({ op: args.op, t: clock.t });
          if (args.op === 'wake') return { cloud: runningCloud };
          return { cloud: { visible: true, state: 'stopped', reason: 'capacity', retryAt } };
        };
        const r = rig({ workerRequest: w });
        try {
          const o = r.open(); await settle();
          await r.advanceTo(14 * S);
          const early = calls.filter(c => c.op === 'wake').length;
          const doneEarly = o.done;
          await r.advanceTo(30 * S); await settle();
          const wakes = calls.filter(c => c.op === 'wake');
          t.ok('a workspace host stopped with a reason and a retryAt 15 seconds ahead is not woken before retryAt, then woken once and opened',
            early === 0 && !doneEarly && o.done && o.result?.ok === true && wakes.length === 1 && wakes[0].t >= 15 * S,
            JSON.stringify({ early, doneEarly, result: o.result, calls }));
        } finally { r.h.cleanup(); }
      }
      // retryAt が期限（180 秒）より後: 待たず、起こさずに、その理由で止める
      {
        const calls = [];
        const tenantId = 'workspace-a';
        const retryAt = new Date(BASE + 200 * S).toISOString();
        const w = async (kind, args, clock) => {
          if (kind === 'plus-hosts') return { ok: true, tenantId, hosts: [{ hostId: hostId1, tenantId, kind: 'cloud' }] };
          if (kind !== 'plus-cloud') return null;
          calls.push({ op: args.op, t: clock.t });
          return { cloud: { visible: true, state: 'stopped', reason: 'capacity', retryAt } };
        };
        const r = rig({ workerRequest: w });
        try {
          const o = r.open(); await settle();
          t.ok('a workspace host stopped with a reason and a retryAt after the deadline fails at once with that reason, without a wake',
            o.done && o.result?.ok === false && o.result?.reason === 'capacity' && !calls.some(c => c.op === 'wake') && calls.every(c => c.t === 0),
            JSON.stringify({ result: o.result, calls }));
        } finally { r.h.cleanup(); }
      }
      // 起こした後の返事が理由つきの止まり: 待ち直さず、その理由で止める（起こしは 1 回だけ）
      {
        const calls = [];
        const tenantId = 'workspace-a';
        const retryAt = new Date(BASE + 15 * S).toISOString();
        const w = async (kind, args, clock) => {
          if (kind === 'plus-hosts') return { ok: true, tenantId, hosts: [{ hostId: hostId1, tenantId, kind: 'cloud' }] };
          if (kind !== 'plus-cloud') return null;
          calls.push({ op: args.op, t: clock.t });
          if (args.op === 'wake') return { cloud: { visible: true, state: 'stopped', reason: 'capacity', retryAt: new Date(BASE + clock.t + 30 * S).toISOString() } };
          return { cloud: { visible: true, state: 'stopped', reason: 'capacity', retryAt } };
        };
        const r = rig({ workerRequest: w });
        try {
          const o = r.open(); await settle();
          await r.advanceTo(60 * S); await settle();
          t.ok('a stopped-with-reason answer after the wake fails at once with that reason (one wake only)',
            o.done && o.result?.ok === false && o.result?.reason === 'capacity' && calls.filter(c => c.op === 'wake').length === 1
            && calls.at(-1).op === 'wake', JSON.stringify({ result: o.result, calls }));
        } finally { r.h.cleanup(); }
      }
    }

    // 6. ホストごとの口（pleiad:host-connection-open / close / http）の信頼検査・他オリジン／iframe 遮断・HTTP 中継・プロキシ共有
    {
      const seenReqs = [];
      const proxyStub = http.createServer((req, res) => {
        seenReqs.push({ method: req.method, url: req.url, headers: req.headers });
        res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'pleiad_remote_token=secret-cookie; HttpOnly' });
        res.end(JSON.stringify({ ok: true, path: req.url }));
      });
      await new Promise(resolve => proxyStub.listen(0, '127.0.0.1', resolve));
      const stubPort = proxyStub.address().port;
      const h = setupHarness({ customPort: () => stubPort });
      try {
        // 信頼済みのローカル窓の本体フレームからは取れる
        const opened = await h.invokeIpc('pleiad:host-connection-open', h.localWin, hostId1);
        t.ok('信頼済みのローカル窓からプロキシの URL とトークンが返る',
          opened?.ok === true && opened.hostId === hostId1 && opened.url === `http://127.0.0.1:${stubPort}/?token=tok-${hostId1}` && opened.token === `tok-${hostId1}`,
          JSON.stringify(opened));

        // 別のオリジン（ページが別サイト・別ポートへ移った／未登録の窓）からは取れない
        const openHandler = h.ipcHandles.get('pleiad:host-connection-open');
        const httpHandler = h.ipcHandles.get('pleiad:host-connection-http');
        const closeHandler = h.ipcHandles.get('pleiad:host-connection-close');
        const evilWin = fakeWindow('http://evil.example/');
        let blockedEvilOpen = false;
        try { await openHandler({ sender: evilWin.webContents, senderFrame: evilWin.webContents.mainFrame }, hostId1); } catch { blockedEvilOpen = true; }
        t.ok('未登録・別オリジンのページからは host-connection-open が取れない', blockedEvilOpen);

        const prevUrl = h.localWin.webContents.mainFrame.url;
        h.localWin.webContents.mainFrame.url = 'http://127.0.0.1:9999/';
        let blockedOtherPort = false;
        try { await openHandler({ sender: h.localWin.webContents, senderFrame: h.localWin.webContents.mainFrame }, hostId1); } catch { blockedOtherPort = true; }
        let blockedOtherPortHttp = false;
        try { await httpHandler({ sender: h.localWin.webContents, senderFrame: h.localWin.webContents.mainFrame }, hostId1, { path: '/file-preview' }); } catch { blockedOtherPortHttp = true; }
        h.localWin.webContents.mainFrame.url = prevUrl;
        t.ok('別ポート（別オリジン）に移った窓からは open も http も通らない', blockedOtherPort && blockedOtherPortHttp);

        // ローカル窓の中の iframe（サブフレーム）からは取れない
        const iframeEvent = { sender: h.localWin.webContents, senderFrame: { url: 'http://127.0.0.1:7420/iframe' } };
        let blockedIframeOpen = false;
        try { await openHandler(iframeEvent, hostId1); } catch { blockedIframeOpen = true; }
        let blockedIframeHttp = false;
        try { await httpHandler(iframeEvent, hostId1, { path: '/file-preview' }); } catch { blockedIframeHttp = true; }
        let blockedIframeClose = false;
        try { await closeHandler(iframeEvent, hostId1); } catch { blockedIframeClose = true; }
        t.ok('ローカル窓の中の iframe（サブフレーム）からは open / http / close いずれも取れない',
          blockedIframeOpen && blockedIframeHttp && blockedIframeClose);

        // main 経由の HTTP 中継: Cookie と Sec-Fetch-Site を付け、set-cookie を落として返す
        const res = await h.invokeIpc('pleiad:host-connection-http', h.localWin, hostId1, { path: '/file-preview?path=a.md', method: 'GET', headers: { accept: 'application/json' } });
        const body = JSON.parse(Buffer.from(res.bodyBase64, 'base64').toString('utf8'));
        t.ok('main 経由の HTTP はプロキシへ Cookie と Sec-Fetch-Site を付け、応答の set-cookie を落とす',
          res.ok === true && res.status === 200 && body.path === '/file-preview?path=a.md'
          && seenReqs.at(-1)?.headers.cookie === `pleiad_remote_token=tok-${hostId1}`
          && seenReqs.at(-1)?.headers['sec-fetch-site'] === 'same-origin'
          && !('set-cookie' in res.headers),
          JSON.stringify({ res: { ok: res.ok, status: res.status, headers: res.headers }, req: seenReqs.at(-1) }));

        // 不正なパス（プロトコル相対）・不正なメソッド・不正な hostId は拒否
        const badPath = await h.invokeIpc('pleiad:host-connection-http', h.localWin, hostId1, { path: '//evil.example/x' });
        const badMethod = await h.invokeIpc('pleiad:host-connection-http', h.localWin, hostId1, { path: '/x', method: 'DELETE' });
        const badHost = await h.invokeIpc('pleiad:host-connection-open', h.localWin, '../evil');
        t.ok('不正なパス・メソッド・hostId を拒否する', badPath.ok === false && badMethod.ok === false && badHost.ok === false);

        // 状態変化は embeddedOwners のローカル窓へ publicStatus だけ送る（URL・トークンなし）
        const sentStatus = [];
        h.localWin.webContents.send = (ch, payload) => { if (ch === 'pleiad:host-connection-status') sentStatus.push(payload); };
        h.deviceEmitter.emit('status', { hostId: hostId1, state: 'revoked', port: stubPort, url: 'secret', migrated: true });
        t.ok('端末の線の状態変化をローカル窓へ通知し、秘密・port・url を載せず、移行の印だけ伝える',
          sentStatus.length === 1 && sentStatus[0].hostId === hostId1 && sentStatus[0].status.state === 'revoked'
          && sentStatus[0].status.migrated === true && !('port' in sentStatus[0].status) && !('url' in sentStatus[0].status),
          JSON.stringify(sentStatus));

        await h.invokeIpc('pleiad:host-connection-close', h.localWin, hostId1);
      } finally {
        await new Promise(resolve => proxyStub.close(resolve));
        h.cleanup();
      }
    }

    // 主の画面の接続とページのタブをどちらから閉じても、残る側が接続を保つ。
    for (const connectionFirst of [true, false]) {
      const tabs = new Set();
      const h = setupHarness({ extraDeps: { pageTabs: { shows: id => tabs.has(id), drop: id => tabs.delete(id) } } });
      try {
        await h.invokeIpc('pleiad:host-connection-open', h.localWin, hostId1);
        const page = await h.hosts.pages.prepare(hostId1);
        tabs.add(hostId1);
        const closePage = () => { tabs.delete(hostId1); h.hosts.releasePages(hostId1); };
        const closeConnection = () => h.invokeIpc('pleiad:host-connection-close', h.localWin, hostId1);
        if (connectionFirst) {
          await closeConnection();
          t.ok('接続を先に手放してもページが残る', !h.closedHosts.length && h.hosts.pages.context(hostId1)?.origin === page.origin);
          closePage();
        } else {
          closePage();
          await new Promise(resolve => setImmediate(resolve));
          t.ok('ページを先に閉じても主の画面の接続が残る', !h.closedHosts.length);
          await closeConnection();
        }
        await new Promise(resolve => setImmediate(resolve));
        t.ok('最後の持ち主が閉じたときに一度だけ解放', h.closedHosts.length === 1 && h.closedHosts[0] === hostId1);
      } finally { h.cleanup(); }
    }

    {
      const dropped = [];
      const h = setupHarness({ extraDeps: { pageTabs: { shows: () => true, drop: id => dropped.push(id) } } });
      try {
        for (const id of [hostId1, hostId2]) {
          await h.invokeIpc('pleiad:host-connection-open', h.localWin, id);
          await h.hosts.pages.prepare(id);
        }
        const resumed = [];
        h.localWin.webContents.send = channel => { if (channel === 'pleiad:host-connection-resume') resumed.push(h.localWin); };
        h.hosts.resume();
        t.ok('復帰を主の画面だけに知らせる', resumed.length === 1 && resumed[0] === h.localWin);
        h.deviceEmitter.emit('status', { hostId: hostId1, state: 'revoked' });
        t.ok('取り消されたホストだけページを閉じる', dropped.length === 1 && dropped[0] === hostId1
          && !h.hosts.pages.context(hostId1) && h.hosts.pages.context(hostId2));
        const removed = await h.invokeIpc('pleiad:hosts-remove', h.localWin, hostId2, 'own');
        t.ok('登録を外したホストだけページを閉じる', removed.ok && dropped.length === 2 && dropped[1] === hostId2
          && !h.hosts.pages.context(hostId2));
      } finally { h.cleanup(); }
    }

    // 7. HTTP の橋: content-length の無い大きな応答は読みながら数えて切り、終わらない応答は時間で切る
    {
      let bigClosed = false;
      let hangClosed = false;
      const stub = http.createServer((req, res) => {
        if (req.url === '/big') {
          // chunked（content-length 無し）。上限（試験では 64 KiB）を超えて流し続ける
          res.writeHead(200, { 'content-type': 'application/octet-stream' });
          res.on('close', () => { bigClosed = true; });
          const timer = setInterval(() => { if (!res.destroyed) res.write(Buffer.alloc(16 * 1024)); }, 2);
          res.on('close', () => clearInterval(timer));
          return;
        }
        if (req.url === '/hang') {
          res.writeHead(200, { 'content-type': 'text/plain' });
          res.write('start');
          res.on('close', () => { hangClosed = true; });
          return;
        }
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('small');
      });
      await new Promise(resolve => stub.listen(0, '127.0.0.1', resolve));
      const stubPort = stub.address().port;
      const h = setupHarness({ customPort: () => stubPort, extraDeps: { maxHttpBytes: 64 * 1024, httpTimeoutMs: 300 } });
      try {
        const small = await h.invokeIpc('pleiad:host-connection-http', h.localWin, hostId1, { path: '/small' });
        t.ok('上限以内の応答はそのまま返る', small.ok === true && Buffer.from(small.bodyBase64, 'base64').toString() === 'small', JSON.stringify(small));
        const big = await h.invokeIpc('pleiad:host-connection-http', h.localWin, hostId1, { path: '/big' });
        await new Promise(r => setTimeout(r, 50));
        t.ok('content-length の無い大きな応答は上限で切り、too-large を返す（プロキシ側も切る）',
          big.ok === false && big.code === 'too-large' && bigClosed, JSON.stringify(big));
        const hang = await h.invokeIpc('pleiad:host-connection-http', h.localWin, hostId1, { path: '/hang' });
        await new Promise(r => setTimeout(r, 50));
        t.ok('終わらない応答は時間の上限で切り、timeout を返す', hang.ok === false && hang.code === 'timeout' && hangClosed, JSON.stringify(hang));
      } finally {
        await new Promise(resolve => { stub.closeAllConnections?.(); stub.close(resolve); });
        h.cleanup();
      }
    }

    // 9〜12. U-3-2b の後始末: 画面が pagehide で閉じに来ない経路の解放・失敗文
    {
      /** 信頼済みの手元の窓をもう 1 枚足す（webContents は EventEmitter。Electron の webContents と同じく destroyed・did-start-navigation などを発する） */
      const addLocal = h => {
        const win = new EventEmitter();
        win._destroyed = false;
        win.isDestroyed = () => win._destroyed;
        win.webContents = Object.assign(new EventEmitter(), { mainFrame: { url: 'http://127.0.0.1:7420/' }, isDestroyed: () => win._destroyed, send() {} });
        h.trust.register(win, { kind: 'local', origin: 'http://127.0.0.1:7420' });
        return win;
      };
      /** 窓が消える（Electron は webContents に destroyed を発してから isDestroyed が true になる） */
      const destroy = win => { win._destroyed = true; win.webContents.emit('destroyed'); win.emit('closed'); };
      const settle = () => new Promise(r => setTimeout(r, 5));
      /** createDevice の差し替え。open を待たせる・open を失敗させる */
      const makeDevice = ({ gate = null, openError = null } = {}) => {
        const closed = [];
        const emitter = new EventEmitter();
        const record = { hostId: hostId1, hostName: 'desk1', relayUrl: 'https://relay.example.net', via: 'own', port: 52001, state: 'connected' };
        return { closed, make: () => ({
          on: (ev, fn) => emitter.on(ev, fn),
          async list() { return [record]; },
          async open(id) {
            if (gate) await gate;
            if (openError) throw openError;
            return { port: 52001, token: `tok-${id}`, url: `http://127.0.0.1:52001/?token=tok-${id}`, status: { state: 'connected' }, link: { via: 'own' } };
          },
          async proxy(id) {
            if (openError) throw openError;
            return { port: 52001, token: `tok-${id}`, url: `http://127.0.0.1:52001/?token=tok-${id}` };
          },
          retry() {}, async close(id) { closed.push(id); }, async disconnect() {}, async remove() {}, async closeAll() {},
        }) };
      };

      // 9. 画面が口を開いている間に窓が閉じたら、開いたプロキシを残さない
      {
        let release;
        const gate = new Promise(r => { release = r; });
        const dev = makeDevice({ gate });
        const h = setupHarness({ extraDeps: { createDevice: dev.make } });
        try {
          const w = addLocal(h);
          const pending = h.invokeIpc('pleiad:host-connection-open', w, hostId1);
          await settle();
          destroy(w);
          release();
          const res = await pending;
          await settle();
          t.ok('口を開く間に窓が閉じたら、プロキシを閉じて失敗（closed）を返す', res.ok === false && res.code === 'closed' && dev.closed.includes(hostId1), JSON.stringify({ res, closed: dev.closed }));
        } finally { h.cleanup(); }
      }

      // 10. pagehide が来ない経路（窓の破棄・遷移・描画プロセスの異常終了）でも口を手放す。listener は窓ごとに 1 組だけ
      {
        const h = setupHarness();
        try {
          const wa = addLocal(h), wb = addLocal(h);
          await h.invokeIpc('pleiad:host-connection-open', wa, hostId1);
          await h.invokeIpc('pleiad:host-connection-open', wb, hostId1);
          const hold = ev => wa.webContents.listenerCount(ev);
          // 開き直しても listener は増えない（以前は開くたびに once('destroyed') が 1 つ増えた）
          await h.invokeIpc('pleiad:host-connection-open', wa, hostId1);
          t.ok('同じ窓が口を何度開いても、離れたときの listener は 1 組のまま',
            hold('destroyed') === 1 && hold('did-start-navigation') === 1 && hold('render-process-gone') === 1,
            JSON.stringify([hold('destroyed'), hold('did-start-navigation'), hold('render-process-gone')]));

          // 同じ文書の中の遷移・サブフレームの遷移では手放さない
          wa.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });
          wa.webContents.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false });
          await settle();
          t.ok('同じ文書の中の遷移と、サブフレームの遷移では口を手放さない', !h.closedHosts.includes(hostId1) && hold('did-start-navigation') === 1);

          // 本体フレームが別の文書へ遷移したら、その窓の口を手放す（もう 1 枚の窓が持つ間はプロキシを閉じない）
          wa.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
          await settle();
          t.ok('本体の遷移で窓の口を手放し、listener も外す。ほかの窓が持つ間はプロキシを閉じない',
            !h.closedHosts.includes(hostId1) && hold('destroyed') === 0 && hold('did-start-navigation') === 0 && hold('render-process-gone') === 0,
            JSON.stringify(h.closedHosts));

          wb.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
          await settle();
          t.ok('描画プロセスが終わったら最後の窓の口も手放し、プロキシを閉じる', h.closedHosts.filter(id => id === hostId1).length === 1, JSON.stringify(h.closedHosts));

          // 窓の破棄
          const wc = addLocal(h);
          await h.invokeIpc('pleiad:host-connection-open', wc, hostId1);
          destroy(wc);
          await settle();
          t.ok('窓が破棄されたら口を手放してプロキシを閉じる（pagehide が来なくても）', h.closedHosts.filter(id => id === hostId1).length === 2, JSON.stringify(h.closedHosts));

          // pagehide の close で手放した窓は、listener も外れる
          const wd = addLocal(h);
          await h.invokeIpc('pleiad:host-connection-open', wd, hostId1);
          await h.invokeIpc('pleiad:host-connection-close', wd, hostId1);
          t.ok('close で手放したら listener も外れる', wd.webContents.listenerCount('destroyed') === 0 && wd.webContents.listenerCount('did-start-navigation') === 0);
        } finally { h.cleanup(); }
      }

      // 12. 手元の窓へ返す失敗の文: 分かっている code は固定の文、それ以外は例外の文（パスなど）を載せない
      {
        const internalPath = '/home/someone/.config/pleiad/remote/details.json';
        const dev = makeDevice({ openError: Object.assign(new Error(`ENOENT: no such file ${internalPath}`), { code: 'ENOENT' }) });
        const h = setupHarness({ extraDeps: { createDevice: dev.make } });
        try {
          const open = await h.invokeIpc('pleiad:host-connection-open', h.localWin, hostId1);
          const http = await h.invokeIpc('pleiad:host-connection-http', h.localWin, hostId1, { path: '/x' });
          t.ok('分からない失敗は code=error と固定の文を返し、例外の文（パス）を載せない',
            open.ok === false && open.code === 'error' && http.ok === false && http.code === 'error'
            && !JSON.stringify([open, http]).includes('details.json') && !JSON.stringify([open, http]).includes('ENOENT'), JSON.stringify([open, http]));
          const unknown = await h.invokeIpc('pleiad:host-connection-open', h.localWin, '../evil');
          const method = await h.invokeIpc('pleiad:host-connection-http', h.localWin, hostId1, { path: '/x', method: 'DELETE' });
          const badPath = await h.invokeIpc('pleiad:host-connection-http', h.localWin, hostId1, { path: '//evil.example/x' });
          t.ok('分かっている失敗は code を保ち、固定の文を返す',
            unknown.code === 'unknown-host' && method.code === 'method' && method.message === 'method not allowed'
            && badPath.code === 'path' && badPath.message === 'invalid path', JSON.stringify([unknown, method, badPath]));
        } finally { h.cleanup(); }
      }
    }
  }

  // ---------------------------------------------------------------- 本体の文言
  {
    try {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ply-desktop-i18n-'));
      try {
        fs.writeFileSync(path.join(tmp, 'prefs.json'), JSON.stringify({ locale: 'en' }));
        t.ok('画面の言語の設定（prefs.json）を読む', desktopI18n.savedLocaleSetting({ PLEIAD_DATA: tmp }) === 'en' && desktopI18n.savedLocaleSetting({ PLEIAD_DATA: path.join(tmp, 'none') }) === 'auto');
      } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    } finally {
      // ほかの試験はサーバーの言語を日本語の前提で見る（tests/run.mjs）
      await desktopI18n.initDesktopI18n({ env: { PLEIAD_LOCALE: process.env.PLEIAD_LOCALE || 'ja' } });
    }
  }
}
