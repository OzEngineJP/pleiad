import { JSDOM } from 'jsdom';
import { bootDesktop } from '../lib/desktop-boot.mjs';
// デスクトップ版の端末（docs/specs/remote-relay.md。issue #14）の、Electron を起こさずに確かめられる部分。
//   - 窓ごとのオリジンの表（desktop/window-trust.cjs）: 送り元の窓・本体フレーム・オリジン・窓の種類
//   - 接続とリモートの窓の部品（desktop/remote-hosts.cjs・desktop/remote-windows.cjs）: partition・名前・引数の往復（秘密を入れない）・帯の色・重ねアイコン
//   - preload の出し分け: リモートの窓に同じ PC のブリッジ（chooseFolder・update・openRemoteHosts・hosts）を出さない
//   - 画面のバッジ（web/remote-badge.mjs）: plyRemote の有無・状態の添え書き・再試行・この窓を閉じる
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
const rw = require('../../desktop/remote-windows.cjs');
const desktopI18n = require('../../desktop/i18n.cjs');

export const name = 'desktop-remote';
export const title = 'デスクトップ版の端末: 窓ごとの信頼・preload の出し分け・リモートの印';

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
    const remote = fakeWindow('http://127.0.0.1:51001/?token=x');
    trust.register(local, { kind: 'local', origin: 'http://127.0.0.1:7420' });
    trust.register(remote, { kind: 'remote', origin: 'http://127.0.0.1:51001', hostId: HOST_ID });
    const main = win => ({ sender: win.webContents, senderFrame: win.webContents.mainFrame });
    t.ok('ローカルの窓はローカルの口を通る', trust.find(main(local), ['local'])?.kind === 'local');
    t.ok('リモートの窓からローカルの口（choose-folder・update）は通らない', trust.find(main(remote), ['local']) === null);
    t.ok('リモートの窓はリモートの口を通り、どのホストか分かる', trust.find(main(remote), ['remote'])?.hostId === HOST_ID);
    t.ok('ローカルの窓からリモートの口は通らない', trust.find(main(local), ['remote']) === null);
    t.ok('ほかの PC へ の口（hosts-*）を受けるローカルの窓を一覧できる', trust.entries('local').length === 1 && trust.entries('local')[0].window === local);
    remote.frame.url = 'http://127.0.0.1:51002/';
    t.ok('リモートの窓が別のポート（別のオリジン）に移っていたら通らない', trust.find(main(remote), ['remote']) === null);
    remote.frame.url = 'http://127.0.0.1:51001/x';
    const sub = { sender: remote.webContents, senderFrame: { url: 'http://127.0.0.1:51001/' } };
    t.ok('埋め込みの枠（本体フレームでない）からは通らない', trust.find(sub, ['remote']) === null);
    t.ok('表に無い送り元は通らない', trust.find({ sender: {}, senderFrame: {} }, ['local', 'remote']) === null);
    remote.frame.url = 'http://evil.example/';
    let threw = false; try { trust.check(main(remote), ['remote']); } catch { threw = true; }
    t.ok('check は通らなければ例外', threw);
    remote.fire('closed');
    t.ok('閉じた窓は表から消える', trust.find(main(remote), ['remote']) === null && trust.entries('remote').length === 0);
    t.ok('originOf: http はオリジン、file は ? と # を除いた URL、ほかは null',
      originOf('http://127.0.0.1:1/a?b') === 'http://127.0.0.1:1' && originOf('file:///a/b.html?x#y') === 'file:///a/b.html' && originOf('javascript:alert(1)') === null);
  }

  // ---------------------------------------------------------------- リモートの窓の部品
  {
    t.ok('partition はホストごと（persist:remote-<hostId>）', rh.partitionFor(HOST_ID) === `persist:remote-${HOST_ID}`);
    let threw = false; try { rh.partitionFor('../x'); } catch { threw = true; }
    t.ok('hostId の形でなければ partition を作らない', threw);
    t.ok('名前は 付けた名前 → ホストの名乗り → hostId の頭',
      rh.displayName({ label: 'home', hostName: 'desk' }) === 'home' && rh.displayName({ hostName: 'desk' }) === 'desk' && rh.displayName({ hostId: HOST_ID }) === HOST_ID.slice(0, 8));
    t.ok('中継はホスト名だけを出す', rh.relayLabel('https://relay.example.net/path?x') === 'relay.example.net' && rh.relayLabel('nope') === '');
    t.ok('確認コードは 3 桁ずつ', rh.formatCode('482193') === '482 193' && rh.formatCode(12) === '12');
    {
      // 帯は塗らない（2026-09-23）。画面が色を送るまでの一瞬も、ローカルの窓と同じ脇の面（tokens.css の --surface-0 / --ink）
      const { window } = new JSDOM('<style></style>');
      const { document } = window;
      document.querySelector('style').textContent = fs.readFileSync(path.join(ROOT, 'web/tokens.css'), 'utf8');
      const style = window.getComputedStyle(document.documentElement);
      const light = style.getPropertyValue('--surface-0').trim(), ink = style.getPropertyValue('--ink').trim();
      window.close();
      t.ok('リモートの窓の帯の既定の色は脇の面（塗りの --fill-primary ではない）', rw.REMOTE_BAR.light.color === light && rw.REMOTE_BAR.light.symbolColor === ink
        && rw.REMOTE_BAR.dark.color === '#121318' && !/3a499e|5665cd/i.test(JSON.stringify(rw.REMOTE_BAR)), JSON.stringify(rw.REMOTE_BAR));
    }
    t.ok('帯の色は #rrggbb の 2 つだけ', rw.validTitleBarColors({ color: '#3a499e', symbolColor: '#F4F5FF' })?.color === '#3a499e'
      && rw.validTitleBarColors({ color: 'red', symbolColor: '#fff' }) === null && rw.validTitleBarColors(null) === null);
    const arg = rw.encodeRemoteArg({ hostId: HOST_ID, hostName: 'desk — ホーム', relay: 'relay.example.net', device: 'thinkpad', token: 'SECRET', url: 'http://127.0.0.1:1/?token=SECRET' });
    t.ok('preload への引数に秘密（トークン・URL）を入れない', !arg.includes('SECRET'));
    const back = rw.decodeRemoteArg(['electron', arg]);
    t.ok('引数は往復する（ホスト名の日本語も）', back?.hostId === HOST_ID && back.hostName === 'desk — ホーム' && back.shell === 'desktop');
    t.ok('hostId の形でない引数は捨てる', rw.decodeRemoteArg([rw.encodeRemoteArg({ hostId: 'X' })]) === null && rw.decodeRemoteArg(['--pleiad-remote=%E0']) === null);
    const st = rh.publicStatus({ state: 'offline', since: 1, retryAt: 2, closeCode: 1006, port: 5, hostName: 'desk', url: 'x' }, 9);
    t.ok('画面へ渡す状態に内部のもの（port・URL）を入れない', st.state === 'offline' && st.connectedAt === 9 && !('port' in st) && !('url' in st));
    t.ok('状態が無ければ接続中', rh.publicStatus(null).state === 'connecting');
    const row = rh.hostRow({ hostId: HOST_ID, hostName: 'desk', label: '', relayUrl: 'https://r.example/', state: 'revoked', deviceId: 'd1', port: 3 });
    t.ok('一覧の行: 取り消し済みは revoked、deviceId・port は出さない', row.state === 'revoked' && !('deviceId' in row) && !('port' in row) && row.relay === 'r.example');
    t.ok('--remote-hosts 引数・wantsHostsWindow は廃止済み', !('HOSTS_ARG' in rw) && !('wantsHostsWindow' in rw));
    const bmp = rw.drawOverlayBitmap(32);
    const px = (x, y) => [...bmp.subarray((y * 32 + x) * 4, (y * 32 + x) * 4 + 4)];
    const blue = [...Array(32 * 32).keys()].some(i => bmp[i * 4 + 3] === 255 && bmp[i * 4] > bmp[i * 4 + 2] + 40);
    t.ok('重ねアイコン: 32×32 の BGRA、角は透明・中は不透明、塗りの色の矢印がある',
      bmp.length === 32 * 32 * 4 && px(0, 0)[3] === 0 && px(16, 16)[3] === 255 && blue);
  }

  // ---------------------------------------------------------------- preload の出し分け
  {
    const info = { hostId: HOST_ID, hostName: 'desk', relay: 'relay.example.net', device: 'thinkpad' };
    const remote = runPreload('remote-preload.cjs', ['electron', rw.encodeRemoteArg(info)]);
    const pd = remote.exposed.plyDesktop, pr = remote.exposed.plyRemote;
    t.ok('リモートの新旧名には同じ制限付きの機能だけを渡す',
      remote.exposed.pleiadDesktop === pd && remote.exposed.pleiadRemote === pr && Object.keys(remote.exposed).length === 4);
    t.ok('リモートの窓: plyRemote にホストの名前（引数の読み方は decodeRemoteArg と同じ）', pr?.hostId === HOST_ID && pr.hostName === 'desk' && pr.relay === 'relay.example.net' && pr.shell === 'desktop');
    t.ok('リモートの窓: 同じ PC のブリッジ（chooseFolder・update・onUpdate・openRemoteHosts・hosts・hostConnections）を出さない',
      pd && !('chooseFolder' in pd) && !('update' in pd) && !('onUpdate' in pd) && !('openRemoteHosts' in pd) && !('hosts' in pd) && !('hostConnections' in pd));
    t.ok('リモートの窓: 通話の画面共有の口（callShare）を出さない（ホストが配るコードに、この PC の画面の一覧と取り込みを渡さない）',
      !('callShare' in pd) && !('callShare' in pr));
    t.ok('リモートの窓: 窓の枠・帯の色・完了通知は出す', pd.platform === 'win32' && typeof pd.setTitleBar === 'function' && typeof pd.notifyCompletion === 'function' && typeof pd.onNotificationClick === 'function');
    const pw = pd.previewWindows ?? {};
    t.ok('リモートの窓: プレビューの窓の口は、タブの行き来・ページの頼み・AI のブラウザーの映像の中継（chrome*）だけ',
      Object.keys(pw).sort().join() === 'chromeDrop,chromeHeld,chromeSend,chromeSync,onChromeRequest,onNotice,onPageRequest,onPanelHot,onReceive,onSessions,open,pageReply,panelDrag,panelDrop,panelStrip,sessions'
      && Object.values(pw).every(v => typeof v === 'function'), Object.keys(pw).join());
    {
      // 映像の中継の口は、手元の窓と同じ IPC の名前（送り元と触れるタブは main が確かめる。desktop/preview-windows.cjs）
      const sentBefore = remote.sent.length, invokedBefore = remote.invoked.length;
      pw.chromeSend({ sessionId: 's1', message: { type: 'frame' } }); pw.chromeDrop({ sessionId: 's1' }); pw.chromeSync(); pw.chromeHeld();
      t.ok('リモートの窓: 映像の中継の口は preview-chrome-* の IPC だけを使う',
        remote.sent.slice(sentBefore).map(s => s[0]).join() === 'pleiad:preview-chrome-send,pleiad:preview-chrome-drop,pleiad:preview-chrome-sync'
        && remote.invoked.slice(invokedBefore).map(s => s[0]).join() === 'pleiad:preview-chrome-held');
      remote.sent.length = sentBefore; remote.invoked.length = invokedBefore;
    }
    pd.setTitleBar({ color: '#3a499e', symbolColor: '#f4f5ff' });
    pd.notifyCompletion({ sessionId: 's' });
    pr.closeWindow(); pr.retry(); pr.status();
    t.ok('リモートの窓の IPC はリモート用の口だけ',
      remote.sent.map(s => s[0]).join() === 'pleiad:remote-title-bar,pleiad:remote-close'
      && remote.invoked.map(s => s[0]).join() === 'pleiad:remote-notify-completion,pleiad:remote-retry,pleiad:remote-status');
    t.ok('引数が無い・壊れた窓には何も出さない',
      Object.keys(runPreload('remote-preload.cjs', []).exposed).length === 0
      && Object.keys(runPreload('remote-preload.cjs', ['--pleiad-remote={bad']).exposed).length === 0
      && Object.keys(runPreload('remote-preload.cjs', [rw.encodeRemoteArg({ hostId: 'NOPE' })]).exposed).length === 0);
    const local = runPreload('preload.cjs');
    t.ok('ローカルの新旧名に同じ機能を渡し、リモート用は公開しない',
      local.exposed.pleiadDesktop === local.exposed.plyDesktop && Object.keys(local.exposed).length === 2);
    t.ok('窓の前面状態は窓ごとに一度だけ購読する',
      [local, remote].every(w => w.listeners['pleiad:window-front-changed']?.length === 1));
    const hosts = local.exposed.plyDesktop?.hosts;
    const hostConns = local.exposed.plyDesktop?.hostConnections;
    t.ok('ローカルの窓: 同じ PC のブリッジと ほかの PC へ・ホストごとの口を出し、plyRemote・旧窓入口は出さない',
      typeof local.exposed.plyDesktop?.chooseFolder === 'function' && typeof local.exposed.plyDesktop.update === 'function'
      && !('openRemoteHosts' in local.exposed.plyDesktop) && !('openRemoteSession' in local.exposed.plyDesktop) && !('plyRemote' in local.exposed)
      && ['init', 'list', 'pair', 'cancelPair', 'open', 'rename', 'remove', 'onCode', 'onChange'].every(k => typeof hosts?.[k] === 'function')
      && !('openCloud' in (hosts ?? {})) && !('onOpen' in (hosts ?? {}))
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
    t.ok('デスクトップの窓ではモバイルの帯を描かない',
      setupHostBar({ remote: { hostId: HOST_ID, hostName: 'desktop-home', shell: 'desktop' }, doc: mkDoc() }) === null);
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

  // ---------------------------------------------------------------- タスクバーの重ねアイコン（close で外す・複数窓の維持）
  {
    const hostId1 = HOST_ID;
    const hostId2 = 'bcdefghijklmnopqrstuvwxyza';
    const setupHarness = ({ platform = 'win32', plusUse = true, workerRequest = null, cloudHostId = null, customPort = null, extraDeps = {} } = {}) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ply-desktop-remote-overlay-'));
      const remoteDir = path.join(dir, 'remote-hosts-dev');
      fs.mkdirSync(remoteDir, { recursive: true });
      fs.writeFileSync(path.join(remoteDir, 'settings.json'), JSON.stringify({ plus: { use: plusUse }, ...(cloudHostId ? { cloudHostId } : {}) }));

      const timeline = [];
      const createdWindows = [];
      const ipcHandles = new Map();
      const ipcListeners = new Map();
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
      let loadQueue = null;
      const retries = [];

      class FakeWindow extends EventEmitter {
        constructor(opts = {}) {
          super();
          this.label = opts._label || `remote#${createdWindows.length + 1}`;
          this._destroyed = false;
          this.overlayCalls = [];
          this.webContents = new EventEmitter();
          this.webContents.mainFrame = { url: opts._url || 'about:blank' };
          this.webContents.setWindowOpenHandler = handler => { this.openLink = handler; };
          this.webContents.session = { setPermissionRequestHandler: () => {} };
          this.webContents.send = () => {};
          this.webContents.reload = () => {};
          this.webContents.isDestroyed = () => this._destroyed;
          if (!opts._local) createdWindows.push(this);
        }
        isDestroyed() { return this._destroyed; }
        isMinimized() { return false; }
        removeMenu() {}
        show() {}
        focus() {}
        setTitle() {}
        setTitleBarOverlay() {}
        setOverlayIcon(overlay, description) {
          this.overlayCalls.push({ overlay, description, destroyed: this._destroyed });
          timeline.push({ label: this.label, hasIcon: overlay !== null, description, destroyed: this._destroyed });
        }
        loadURL(u) {
          this.webContents.mainFrame.url = u;
          if (loadQueue) return new Promise(resolve => loadQueue.push(resolve));
          return Promise.resolve();
        }
        close() {
          if (this._destroyed) return;
          let prevented = false;
          this.emit('close', { preventDefault() { prevented = true; } });
          if (prevented) return;
          this._destroyed = true;
          this.emit('closed');
        }
      }

      const trust = createWindowTrust();
      const localWin = new FakeWindow({ _local: true, _label: 'local', _url: 'http://127.0.0.1:7420/' });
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
        retry(id) { retries.push({ line: 'link', id }); },
        async close(id) { closedHosts.push(id); },
        async disconnect() {},
        async remove(id) { removed.add(id); },
        async closeAll() {},
      };

      const deps = {
        app: { getPath: () => dir, getAppPath: () => dir, isPackaged: false, getVersion: () => '1.2.3', on() {}, setUserTasks() {} },
        dir: remoteDir,
        platform,
        BrowserWindow: FakeWindow,
        session: { fromPartition: () => ({ setPermissionRequestHandler() {}, cookies: { async set() {} } }) },
        ipcMain: {
          handle: (ch, fn) => ipcHandles.set(ch, fn),
          on: (ch, fn) => ipcListeners.set(ch, fn),
        },
        nativeImage: { createFromBitmap: (buf, size) => ({ kind: 'overlay', size, bytes: buf.length }) },
        nativeTheme: { shouldUseDarkColors: false, on() {} },
        Notification: class {},
        Menu: { buildFromTemplate: () => ({}) },
        safeStorage: {},
        trust,
        icon: 'icon.png',
        external: () => {},
        createDevice: () => fakeDevice,
        workerRequest,
        onLoopPrompt: async () => 'restart',
        onRestart: async () => {},
        isQuitting: () => false,
        ...extraDeps,
      };
      const rwInstance = rw.createRemoteWindows(deps);
      const hosts = rh.createRemoteHosts({ ...deps, remoteWindows: rwInstance });
      hosts.attach();
      rwInstance.attach(hosts);

      const senderOf = win => ({ sender: win.webContents, senderFrame: win.webContents.mainFrame });
      const invokeIpc = (ch, win, ...args) => ipcHandles.get(ch)(senderOf(win), ...args);
      const sendIpc = (ch, win, ...args) => ipcListeners.get(ch)(senderOf(win), ...args);

      return {
        dir, localWin, createdWindows, timeline, hosts, rwInstance, invokeIpc, sendIpc, retries,
        ipcHandles, trust, closedHosts, deviceEmitter, admitted,
        deferLoads: () => { loadQueue = []; return () => { const q = loadQueue; loadQueue = null; q.forEach(fn => fn()); }; },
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
        t.ok('登録済みのクラウドの行には cloud の印が残り、設定の「開く」が起こす対象を分かる', hosts.find(row => row.hostId === hostId1)?.cloud === true, JSON.stringify(hosts));
        t.ok('クラウド専用の窓開く・Jump/Dock IPC は登録しない',
          !h.ipcHandles.has('pleiad:hosts-open-cloud') && !h.ipcHandles.has('pleiad:open-remote-hosts') && !h.ipcHandles.has('pleiad:open-remote-session'));
        const plusOpen = await h.invokeIpc('pleiad:hosts-open', h.localWin, 'zzzzzzzzzzzzzzzzzzzzzzzzzz');
        t.ok('Plus ホストも移行措置の別窓で開ける', plusOpen?.ok === true && h.createdWindows.length === 1
          && h.createdWindows[0].webContents.mainFrame.url.includes('token=tok-zzzzzzzzzzzzzzzzzzzzzzzzzz'), JSON.stringify(plusOpen));
        await h.invokeIpc('pleiad:hosts-set-plus-use', h.localWin, false);
        const saved = JSON.parse(fs.readFileSync(path.join(h.dir, 'remote-hosts-dev', 'settings.json'), 'utf8'));
        t.ok('公式の中継のスイッチを変えてもクラウドのホストの id は残る', saved.cloudHostId === hostId1 && saved.plus.use === false, JSON.stringify(saved));
      } finally { h.cleanup(); }
    }

    // 1a-0a. 自前の中継の PC では、クラウドの状態を尋ねずに別窓を開く（Plus の失敗や遅さで止めない）
    {
      const calls = [];
      let releaseCloud = null;
      const cloudRequest = new Promise(resolve => { releaseCloud = resolve; });
      const h = setupHarness({ workerRequest: kind => {
        calls.push(kind);
        if (kind === 'plus-cloud') return cloudRequest;
        return Promise.resolve(null);
      } });
      try {
        let opened = null;
        const opening = h.invokeIpc('pleiad:hosts-open', h.localWin, hostId1).then(r => { opened = r; });
        await new Promise(resolve => setImmediate(resolve));
        await new Promise(resolve => setImmediate(resolve));
        t.ok('自前の中継の PC はクラウドの状態を待たずに開ける', opened?.ok === true && h.createdWindows.length === 1, JSON.stringify(opened));
        t.ok('自前の中継の PC を開くときは plus-cloud を呼ばない', !calls.includes('plus-cloud'), JSON.stringify(calls));
        releaseCloud({ cloud: { visible: false } });
        await opening;
      } finally {
        releaseCloud({ cloud: { visible: false } });
        h.cleanup();
      }
    }

    // 1a-0c. リモートの窓の権限はマイクだけ。カメラと画面の取り込みは、本体の画面からでも許さない（ホストが配るコードが動くため）
    {
      const outside = [];
      const permissionHandlers = [];
      const displayHandlers = [];
      const h = setupHarness({ extraDeps: {
        external: url => outside.push(url),
        session: { fromPartition: () => ({
          setPermissionRequestHandler: fn => permissionHandlers.push(fn),
          setDisplayMediaRequestHandler: fn => displayHandlers.push(fn),
        }) },
      } });
      try {
        const opened = await h.invokeIpc('pleiad:hosts-open', h.localWin, hostId1);
        const win = h.createdWindows[0];
        const handler = permissionHandlers[0];
        for (const url of ['https://example.org/', 'http://localhost/', win.webContents.mainFrame.url, 'file:///bad']) {
          t.ok('別窓を作らない', win.openLink({ url }).action === 'deny');
        }
        t.ok('Web だけを外部に送る', outside.join() === 'https://example.org/');

        const ask = (permission, mediaTypes, contents = win.webContents, requestingUrl = win.webContents.mainFrame.url) => new Promise(resolve => handler(contents, permission, resolve, {
          isMainFrame: true, requestingUrl, mediaTypes,
        }));
        t.ok('クリップボードは同じホストの origin の窓の view にも通す', await ask('clipboard-sanitized-write') && await ask('clipboard-sanitized-write', [], h.localWin.webContents));
        t.ok('クリップボードは別の origin・メインフレーム以外には通さない', !(await ask('clipboard-sanitized-write', [], win.webContents, 'https://example.org/'))
          && !(await new Promise(resolve => handler(win.webContents, 'clipboard-sanitized-write', resolve, { isMainFrame: false, requestingUrl: win.webContents.mainFrame.url, mediaTypes: [] }))));
        t.ok('マイクは本人の窓だけ（プレビューの view には通さない）', await ask('media', ['audio']) && !(await ask('media', ['audio'], h.localWin.webContents)));
        t.ok('リモートの窓: 本体の画面のマイクは許す', opened?.ok === true && typeof handler === 'function' && await ask('media', ['audio']) === true, JSON.stringify(opened));
        t.ok('リモートの窓: カメラは許さない（カメラだけでも、マイクと一緒でも）', await ask('media', ['video']) === false && await ask('media', ['audio', 'video']) === false);
        t.ok('リモートの窓: 画面の取り込み（media で種類が空）は許さない', await ask('media', []) === false);
        t.ok('リモートの窓: 画面の取り込みの口（setDisplayMediaRequestHandler）を付けない', displayHandlers.length === 0);
      } finally { h.cleanup(); }
      const { remote } = await bootDesktop();
      t.ok('リモートに画面共有を渡さない', !remote.callShare && !remote.desktopCapturer);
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

    // 1a-0b. 設定の「開く」は人の操作なので、止まっているクラウドは起こしてから別窓を開く
    {
      const calls = [];
      const h = setupHarness({ cloudHostId: hostId1, workerRequest: async (kind, args) => {
        calls.push([kind, args?.op]);
        if (kind === 'plus-hosts') return { ok: true, hosts: [{ hostId: hostId1, kind: 'cloud', online: false }] };
        if (kind === 'plus-cloud') return { cloud: args?.op === 'wake'
          ? { visible: true, state: 'running', relayHostId: hostId1, relayHostKey: 'K'.repeat(43), relayUrl: 'https://relay.example.net' }
          : { visible: true, state: 'stopped', reason: null } };
        if (kind === 'plus-token') return { ok: true, idToken: 'id-token', uid: 'u-1' };
        return null;
      } });
      try {
        const opened = await h.invokeIpc('pleiad:hosts-open', h.localWin, hostId1);
        t.ok('止まっているクラウドは、設定の「開く」で起こして許可を済ませてから別窓を開く',
          opened?.ok === true && calls.some(([kind, op]) => kind === 'plus-cloud' && op === 'wake')
          && h.admitted.some(input => input.hostId === hostId1) && h.createdWindows.length === 1,
          JSON.stringify({ opened, calls, admitted: h.admitted }));
      } finally { h.cleanup(); }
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

    // 1b. 一覧の push は、開いている窓のホストを windowOpen 付きで送る（後でよいもの 3）
    {
      const sent = [];
      const h = setupHarness();
      h.localWin.webContents.send = (channel, payload) => sent.push({ channel, payload });
      try {
        await h.rwInstance.openHost(hostId1);
        h.deviceEmitter.emit('agent-state');
        await new Promise(resolve => setTimeout(resolve, 300));
        const changed = sent.filter(item => item.channel === 'pleiad:hosts-changed').at(-1)?.payload;
        const opened = changed?.hosts.find(row => row.hostId === hostId1);
        const closed = changed?.hosts.find(row => row.hostId === hostId2);
        t.ok('一覧の push は、開いている窓のホストを windowOpen: true で送る', opened?.windowOpen === true && closed?.windowOpen === false,
          JSON.stringify(changed?.hosts));
      } finally { h.cleanup(); }
    }

    // 1. 1 枚だけ開いて閉じると、閉じる窓とローカルの窓で印を外す
    {
      const h = setupHarness();
      try {
        await h.rwInstance.openHost(hostId1);
        const w1 = h.createdWindows[0];
        t.ok('単一のリモート窓: 開いた時に重ねアイコンを付ける',
          w1.overlayCalls.length >= 1 && w1.overlayCalls.at(-1).overlay !== null && w1.overlayCalls.at(-1).description === 'リモート',
          JSON.stringify(w1.overlayCalls));
        w1.close();
        t.ok('単一のリモート窓: 閉じる時に壊れる前に setOverlayIcon(null, "") で外し、ローカルの窓からも外す',
          w1.overlayCalls.at(-1).overlay === null && w1.overlayCalls.at(-1).description === '' && w1.overlayCalls.at(-1).destroyed === false
          && h.localWin.overlayCalls.at(-1)?.overlay === null && h.localWin.overlayCalls.at(-1)?.description === '',
          JSON.stringify(h.timeline));
      } finally { h.cleanup(); }
    }

    // 2. 2 枚開いて 1 枚だけ閉じると、閉じた窓で外した後に残りのリモート窓へ付け直し、最後を閉じたときだけローカルからも外す
    {
      const h = setupHarness();
      try {
        await h.rwInstance.openHost(hostId1);
        await h.rwInstance.openHost(hostId2);
        const [w1, w2] = h.createdWindows;
        const lenBeforeClose = h.timeline.length;
        w1.close();
        const afterFirstClose = h.timeline.slice(lenBeforeClose);
        const clearIdx = afterFirstClose.findIndex(e => e.label === w1.label && e.hasIcon === false && e.destroyed === false);
        const reapplyIdx = afterFirstClose.findIndex(e => e.label === w2.label && e.hasIcon === true && e.destroyed === false);
        t.ok('複数窓で 1 枚だけ閉じた: 閉じる窓を外したあとに残りの窓の印を付け直し、ローカルからは外さない',
          clearIdx !== -1 && reapplyIdx > clearIdx && h.localWin.overlayCalls.length === 0,
          JSON.stringify(afterFirstClose));

        const lenBeforeSecondClose = h.timeline.length;
        w2.close();
        const afterSecondClose = h.timeline.slice(lenBeforeSecondClose);
        t.ok('最後のリモート窓を閉じた: その窓とローカルの窓の両方で印を外す',
          afterSecondClose.some(e => e.label === w2.label && e.hasIcon === false && e.destroyed === false)
          && afterSecondClose.some(e => e.label === 'local' && e.hasIcon === false && e.destroyed === false),
          JSON.stringify(afterSecondClose));
      } finally { h.cleanup(); }
    }

    // 窓の「再試行」(pleiad:remote-retry) は、窓と AI の口が使うそのホストの 1 本の線を張り直す
    {
      const h = setupHarness();
      try {
        await h.rwInstance.openHost(hostId1);
        const w1 = h.createdWindows[0];
        await h.invokeIpc('pleiad:remote-retry', w1);
        t.ok('窓の再試行で、そのホストの線（窓と AI の口が共有する 1 本）を 1 回だけ張り直す',
          h.retries.length === 1 && h.retries[0].line === 'link' && h.retries[0].id === hostId1,
          JSON.stringify(h.retries));
      } finally { h.cleanup(); }
    }

    // 3. バッジの閉じる・ホスト削除・Plus をオフの全経路で close を通して外れる
    {
      const h1 = setupHarness();
      try {
        await h1.rwInstance.openHost(hostId1);
        const w1 = h1.createdWindows[0];
        h1.sendIpc('pleiad:remote-close', w1);
        t.ok('バッジの「この窓を閉じる」(pleiad:remote-close) でも外れる',
          w1.isDestroyed() && w1.overlayCalls.at(-1)?.overlay === null && h1.localWin.overlayCalls.at(-1)?.overlay === null);
      } finally { h1.cleanup(); }

      const h2 = setupHarness();
      try {
        await h2.rwInstance.openHost(hostId1);
        const w2 = h2.createdWindows[0];
        await h2.invokeIpc('pleiad:hosts-remove', h2.localWin, hostId1, 'own');
        t.ok('設定のホスト削除 (pleiad:hosts-remove) でも外れる',
          w2.isDestroyed() && w2.overlayCalls.at(-1)?.overlay === null && h2.localWin.overlayCalls.at(-1)?.overlay === null);
      } finally { h2.cleanup(); }
    }

    // 4. 読み込み途中や ready-to-show 前に閉じ始めた窓には後から印を付け直さない
    {
      const h = setupHarness();
      try {
        const resolveLoads = h.deferLoads();
        const openP = h.rwInstance.openHost(hostId1);
        await new Promise(r => setTimeout(r, 10));
        const w1 = h.createdWindows[0];
        w1.emit('close', { preventDefault() {} });
        const countAtClose = w1.overlayCalls.length;
        w1.emit('ready-to-show');
        resolveLoads();
        await openP;
        t.ok('close 発火後に ready-to-show / loadURL 完了が来ても印を付け直さない',
          w1.overlayCalls.length === countAtClose && w1.overlayCalls.at(-1)?.overlay === null,
          JSON.stringify(w1.overlayCalls));
        w1._destroyed = true;
        w1.emit('closed');
      } finally { h.cleanup(); }
    }

    // 5. macOS / Linux では重ねアイコンを付け外ししない
    for (const plat of ['darwin', 'linux']) {
      const h = setupHarness({ platform: plat });
      try {
        await h.rwInstance.openHost(hostId1);
        const w1 = h.createdWindows[0];
        w1.emit('ready-to-show');
        w1.close();
        t.ok(`${plat} では setOverlayIcon を呼ばない`,
          w1.overlayCalls.length === 0 && h.localWin.overlayCalls.length === 0);
      } finally { h.cleanup(); }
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

        // リモートの窓からも取れない
        await h.rwInstance.openHost(hostId1);
        const remoteWin = h.createdWindows[0];
        let blockedRemoteWin = false;
        try { await h.invokeIpc('pleiad:host-connection-open', remoteWin, hostId1); } catch { blockedRemoteWin = true; }
        t.ok('リモートの窓からは host-connection-open が取れない', blockedRemoteWin);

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

        // 参照共有: リモートの窓が開いている間に host-connection-close してもプロキシを閉じず、両方閉じて初めて閉じる
        await h.invokeIpc('pleiad:host-connection-close', h.localWin, hostId1);
        t.ok('リモートの窓が開いている間は host-connection-close でもプロキシを閉じない', !h.closedHosts.includes(hostId1));
        remoteWin.close();
        t.ok('リモートの窓も閉じたらプロキシを閉じる', h.closedHosts.includes(hostId1));
      } finally {
        await new Promise(resolve => proxyStub.close(resolve));
        h.cleanup();
      }
    }

    // 主の画面が接続を手放した後も、別窓とページは同じ口を最後まで使える。
    for (const windowFirst of [true, false]) {
      const tabs = new Set();
      const h = setupHarness({ extraDeps: { pageTabs: { shows: id => tabs.has(id), drop: id => tabs.delete(id) } } });
      try {
        await h.invokeIpc('pleiad:host-connection-open', h.localWin, hostId1);
        const page = await h.hosts.pages.prepare(hostId1);
        tabs.add(hostId1);
        await h.rwInstance.openHost(hostId1);
        const win = h.createdWindows[0];
        t.ok('窓とページの配信元が同じ', page && page.origin === new URL(win.webContents.mainFrame.url).origin);
        await h.invokeIpc('pleiad:host-connection-close', h.localWin, hostId1);
        const closePage = () => { tabs.delete(hostId1); h.hosts.releasePages(hostId1); };
        if (windowFirst) {
          win.close();
          t.ok('窓を先に閉じてもページが残る', !h.closedHosts.length && h.hosts.pages.context(hostId1)?.origin === page.origin);
          closePage();
        } else {
          closePage();
          t.ok('ページを先に閉じても窓から状態を読める', (await h.invokeIpc('pleiad:remote-status', win)).state === 'connected' && !h.closedHosts.length);
          win.close();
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
          await h.rwInstance.openHost(id);
        }
        const resumed = [];
        for (const win of [h.localWin, ...h.createdWindows]) {
          win.webContents.send = channel => { if (channel === 'pleiad:host-connection-resume') resumed.push(win); };
        }
        h.hosts.resume();
        t.ok('復帰を主の画面だけに知らせる', resumed.length === 1 && resumed[0] === h.localWin);
        let reloads = 0;
        h.createdWindows[0].webContents.reload = () => reloads++;
        h.deviceEmitter.emit('status', { hostId: hostId1, state: 'revoked' });
        t.ok('取り消されたホストだけページを閉じて窓を読み直す', reloads === 1 && dropped.length === 1 && dropped[0] === hostId1
          && !h.hosts.pages.context(hostId1) && h.hosts.pages.context(hostId2));
        const removed = await h.invokeIpc('pleiad:hosts-remove', h.localWin, hostId2, 'own');
        t.ok('登録を外したホストだけページと窓を閉じる', removed.ok && dropped.length === 2 && dropped[1] === hostId2
          && !h.hosts.pages.context(hostId2) && h.createdWindows[1].isDestroyed() && !h.createdWindows[0].isDestroyed());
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

    // 8. 開いている途中のリモートの窓のプロキシは、画面の口を閉じても閉じない
    {
      const h = setupHarness();
      try {
        const resolveLoads = h.deferLoads();
        const openP = h.rwInstance.openHost(hostId1);
        await new Promise(r => setTimeout(r, 10));
        await h.invokeIpc('pleiad:host-connection-open', h.localWin, hostId1);
        await h.invokeIpc('pleiad:host-connection-close', h.localWin, hostId1);
        t.ok('リモートの窓を開いている途中は host-connection-close でもプロキシを閉じない', !h.closedHosts.includes(hostId1), JSON.stringify(h.closedHosts));
        resolveLoads();
        await openP;
        h.createdWindows[0]?.close();
      } finally { h.cleanup(); }
    }

    // 9〜12. U-3-2b の後始末: 画面が pagehide で閉じに来ない経路の解放・失敗文・createHostWindow の失敗経路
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
      /** createDevice の差し替え。open を待たせる・list や open を失敗させる・記録を空にする */
      const makeDevice = ({ gate = null, listError = null, openError = null, empty = false } = {}) => {
        const closed = [];
        const emitter = new EventEmitter();
        const record = { hostId: hostId1, hostName: 'desk1', relayUrl: 'https://relay.example.net', via: 'own', port: 52001, state: 'connected' };
        return { closed, make: () => ({
          on: (ev, fn) => emitter.on(ev, fn),
          async list() { if (listError) throw listError; return empty ? [] : [record]; },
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

      // 11. createHostWindow の失敗経路: list が落ちても・記録が無くても、開いたプロキシを残さない（画面が口を持っていれば残す）
      {
        const dev = makeDevice({ listError: new Error('list failed') });
        const h = setupHarness({ extraDeps: { createDevice: dev.make } });
        try {
          let failed = null;
          try { await h.rwInstance.openHost(hostId1); } catch (e) { failed = e; }
          t.ok('list が失敗したら、開いたプロキシを閉じて失敗を返す', failed?.message === 'list failed' && dev.closed.includes(hostId1) && h.createdWindows.length === 0, JSON.stringify(dev.closed));
        } finally { h.cleanup(); }
        const dev2 = makeDevice({ empty: true });
        const h2 = setupHarness({ extraDeps: { createDevice: dev2.make } });
        try {
          let failed = null;
          try { await h2.rwInstance.openHost(hostId1); } catch (e) { failed = e; }
          t.ok('記録が無ければ、開いたプロキシを閉じて unknown-host を返す', failed?.code === 'unknown-host' && dev2.closed.includes(hostId1), JSON.stringify(dev2.closed));
        } finally { h2.cleanup(); }
        // 1 つの画面が同じホストの口を持っている間は、窓の失敗でプロキシを閉じない
        const dev3 = makeDevice({ empty: true });
        const h3 = setupHarness({ extraDeps: { createDevice: dev3.make } });
        try {
          await h3.invokeIpc('pleiad:host-connection-open', h3.localWin, hostId1);
          try { await h3.rwInstance.openHost(hostId1); } catch {}
          t.ok('画面が口を持っているホストは、リモートの窓の失敗でプロキシを閉じない', !dev3.closed.includes(hostId1), JSON.stringify(dev3.closed));
          await h3.invokeIpc('pleiad:host-connection-close', h3.localWin, hostId1);
          t.ok('その口を閉じたら、プロキシを閉じる', dev3.closed.includes(hostId1));
        } finally { h3.cleanup(); }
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
      await desktopI18n.initDesktopI18n({ env: { PLEIAD_LOCALE: 'en' } });
      const en = desktopI18n.t('remote.windowTitle', { host: 'desk' });
      await desktopI18n.initDesktopI18n({ env: { PLEIAD_LOCALE: 'ja' } });
      const ja = desktopI18n.t('remote.windowTitle', { host: 'desk' });
      t.ok('OS の窓タイトルは言語ごと', en === 'Pleiad — Remote: desk' && ja === 'Pleiad — リモート: desk', `${en} / ${ja}`);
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
