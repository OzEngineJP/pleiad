// 設定 › リモートと常駐（docs/specs/remote-relay.md、issue #13 の画面側）。
//   - 画面の小さな部品（web/remote-state.mjs・web/remote-hosts.mjs・web/remote-parts.mjs）: 確認コードの区切り・残り時間・QR の点・
//     つながらないときの一行・端末とホストの行・端末の絵・中継の見せ方
//   - 常駐の設定（core/remote/resident.mjs）: 既定・丸め・保存・main へ送る状態
//   - main の常駐（desktop/resident.cjs）: トレイの出し入れ・スリープの抑止・窓を閉じたときの扱い（Electron は差し替える）
//   - サーバー: RemoteStatus.resident と setRemoteResident（fake のサーバーを別プロセスで立てる）
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { t as translate } from '../../core/i18n.mjs';
import { formatCode, remaining, qrPath, connectionFailed, deviceRow, platformName } from '../../web/remote-state.mjs';
import { hostLine, agentLine, setupRemoteHosts } from '../../web/remote-hosts.mjs';
import { N } from '../lib/dom-stub.mjs';
import { deviceIcon, relayHost } from '../../web/remote-parts.mjs';
import { normalizeResident, residentSignal, enabledRoutineCount, createResidentPrefs, DEFAULT_RESIDENT, SLEEP_MODES } from '../../core/remote/resident.mjs';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { startFakePlus } from '../lib/fake-plus.mjs';
import { createHostRouter } from '../../web/host-router.mjs';
import { createRemoteSettings } from '../../web/remote-settings-source.mjs';

const require = createRequire(import.meta.url);
const { createResident, sleepWanted, keepRunning } = require('../../desktop/resident.cjs');

export const name = 'remote-settings';
export const title = '設定 › リモートの部品と、ホストとしての常駐（トレイ・スリープ）';

/** Electron の Tray / Menu / powerSaveBlocker と窓の身代わり */
function fakes() {
  const log = [];
  let next = 0;
  const started = new Set();
  class Tray {
    constructor(icon) { this.icon = icon; this.handlers = {}; log.push('tray'); Tray.live = this; }
    on(name, fn) { this.handlers[name] = fn; }
    setToolTip(text) { this.tooltip = text; }
    setContextMenu(menu) { this.menu = menu; }
    destroy() { log.push('tray-destroy'); if (Tray.live === this) Tray.live = null; }
  }
  const Menu = { buildFromTemplate: items => ({ items }) };
  const powerSaveBlocker = {
    start(type) { const id = ++next; started.add(id); log.push(`block:${type}`); return id; },
    stop(id) { started.delete(id); log.push('unblock'); },
    isStarted: id => started.has(id),
  };
  const window = { visible: true, minimized: false, destroyed: false,
    isDestroyed() { return this.destroyed; }, isVisible() { return this.visible; }, isMinimized() { return this.minimized; },
    restore() { this.minimized = false; }, show() { this.visible = true; log.push('show'); }, focus() {}, hide() { this.visible = false; } };
  return { Tray, Menu, powerSaveBlocker, window, log, started };
}

export default async function (t) {
  // ---- 画面の部品
  t.ok('確認コードは 3 桁ずつ', formatCode('482193') === '482 193' && formatCode('12') === '12' && formatCode(null) === '');
  const now = Date.parse('2026-09-23T10:00:00Z');
  t.ok('残り時間は m:ss、過ぎたら 0:00', remaining('2026-09-23T10:04:32Z', now) === '4:32' && remaining('2026-09-23T09:59:00Z', now) === '0:00' && remaining('bad', now) === '0:00');
  const payload = 'pleiad://pair?v=1&r=https%3A%2F%2Frelay.example.com&h=abcdefghijklmnopqrstuvwxyz&k=' + 'A'.repeat(43) + '&s=' + 'B'.repeat(43) + '&n=desktop-home';
  const qr = qrPath(payload);
  // 余白 4 マスの内側の左上に位置合わせの模様（7×7 の外周）がある
  const cells = new Set([...qr.d.matchAll(/M(\d+) (\d+)/g)].map(m => `${m[1]},${m[2]}`));
  const finder = [0, 1, 2, 3, 4, 5, 6].every(i => cells.has(`${4 + i},4`) && cells.has(`4,${4 + i}`) && cells.has(`${4 + i},10`) && cells.has(`10,${4 + i}`));
  t.ok('QR は余白込みの正方形で、左上に位置合わせの模様がある', qr.size >= 29 + 8 && (qr.size - 8 - 17) % 4 === 0 && finder && !cells.has('5,5'), String(qr.size));
  t.ok('長い文字列ほど大きい型になる', qrPath('x').size < qr.size);
  const on = { enabled: true, configured: true, connection: { state: 'connected' } };
  t.ok('「サーバーへの接続に失敗しました」は、許可がオンで設定もあるのに中継につながらないときだけ',
    connectionFailed({ ...on, connection: { state: 'error' } }) && connectionFailed({ ...on, connection: { state: 'retrying' } })
    && !connectionFailed(on) && !connectionFailed({ ...on, connection: { state: 'connecting' } })
    && !connectionFailed({ ...on, enabled: false, connection: { state: 'error' } })
    && !connectionFailed({ ...on, configured: false, connection: { state: 'error' } }) && !connectionFailed(null));
  t.ok('端末の種類は名前にし、知らない値はそのまま', platformName('android') === 'Android' && platformName('ios') === 'iPhone' && platformName('toaster') === 'toaster');
  t.ok('端末の行の「オフライン」は、中継につながっているのに端末がつながっていないときだけ',
    deviceRow({ name: 'Pixel', platform: 'android', connected: false }, on).offline === true
    && deviceRow({ name: 'Pixel', platform: 'android', connected: true }, on).offline === false
    && deviceRow({ name: 'Pixel', connected: false }, { ...on, connection: { state: 'error' } }).offline === false
    && deviceRow({ name: 'Pixel', connected: false }, { ...on, enabled: false }).offline === false);
  t.ok('名前の無い端末は「名前のない端末」の扱い', deviceRow({ name: '', platform: 'ios' }, on).name !== '' && deviceRow({ name: 'iPhone 15' }, on).name === 'iPhone 15');
  t.ok('端末の絵: スマホ・タブレット（名前で見分ける）・PC',
    deviceIcon({ platform: 'android', name: 'Pixel 9' }) === 'phone' && deviceIcon({ platform: 'ios', name: 'iPad Air' }) === 'tablet'
    && deviceIcon({ platform: 'android', name: 'Galaxy Tab S9' }) === 'tablet' && deviceIcon({ platform: 'desktop', name: 'ThinkPad' }) === 'monitor'
    && deviceIcon({ platform: 'desktop', name: 'MacBook Air' }) === 'laptop' && deviceIcon() === 'monitor');
  t.ok('中継はホスト名だけ見せ、読めない値はそのまま',
    relayHost('https://relay.example.com/x?y=1') === 'relay.example.com' && relayHost('relay.local') === 'relay.local' && relayHost(null) === '');
  t.ok('ホストの行: つながらないときだけ「オフライン」、取り消されたら開けない',
    hostLine({ hostId: 'h1', name: 'desk', state: 'offline' }).sub === 'オフライン' && hostLine({ hostId: 'h1', name: 'desk', state: 'host-offline' }).sub === 'オフライン'
    && hostLine({ hostId: 'h1', name: 'desk', state: 'connected' }).sub === '' && hostLine({ hostId: 'h1', name: 'desk', state: 'closed' }).canOpen
    && (h => h.revoked && !h.canOpen && h.sub === '取り消されました')(hostLine({ hostId: 'h1', name: 'desk', state: 'revoked' }))
    && hostLine({ hostId: 'h1' }).name === 'h1');
  t.ok('Plus のホストの行: 中継が更新を求めたら「Pleiad を更新してください」で開けない',
    (h => !h.canOpen && h.sub === 'この版の Pleiad では公式の中継を使えません。Pleiad を更新してください')(hostLine({ hostId: 'h1', name: 'desk', via: 'plus', state: 'update' })));
  t.ok('クラウドの行は未許可に見えても承認待ちにせず、詳しい画面から開ける',
    (h => h.canOpen && !h.needsApproval)(hostLine({ hostId: 'h1', name: 'cloud', via: 'plus', state: 'unpaired', cloud: true })));
  t.ok('AI から任せる: オフなら何も出さず、ホストが古ければ更新を促す',
    agentLine({ agentState: 'ready', agentAllowed: true }) === '' && agentLine({ agentState: 'offline', agentAllowed: false }) === ''
    && agentLine({ agentState: 'ready', agentAllowed: false, name: 'desk' }) === 'desk の Pleiad を更新すると使えます'
    && agentLine({ agentState: 'unsupported', name: 'desk' }) === 'desk の Pleiad を更新すると使えます');

  // ---- 「ほかの PC へ」の Pleiad Plus の行（web/remote-hosts.mjs の setupRemoteHosts）
  {
    const savedWindow = globalThis.window, savedCreate = document.createElement, savedBody = document.body;
    const clicked = [];
    globalThis.window = { plyDesktop: { hosts: {
      onChange: () => {}, onCode: () => {},
      init: async () => ({ ok: true, hosts: [], encrypted: true, plus: { status: 'free', available: true, urls: { account: 'https://account.example.com/account' }, hosts: [] } }),
      list: async () => ({ ok: true, hosts: [] }),
    } } };
    document.body = new N('body');   // createWizard は setup の時点で dialog を body に足す
    try {
      const hostsPanel = setupRemoteHosts({ onChange: () => {}, cmd: async () => {}, page: name => clicked.push(name) });
      await hostsPanel.refresh();
      const walk = ns => { for (const n of ns ?? []) { if (n?.dataset?.fk === 'plus-settings') return n; const hit = walk(n?.children); if (hit) return hit; } return null; };
      const upgrade = walk(hostsPanel.build());
      t.ok('Pleiad Plus が無料なら「Pleiad Plus の設定」の行がある', Boolean(upgrade));
      upgrade.onclick();
      t.ok('リモート設定から Pleiad Plus の設定を開く', clicked.at(-1) === 'plus');
    } finally {
      globalThis.window = savedWindow;
      document.createElement = savedCreate;
      document.body = savedBody;
    }
  }

  // ---- 取り消された Pleiad Plus の PC（web/remote-hosts.mjs）: 行を押すと詳しい画面へ。「もう一度許可を依頼する」を押したときだけ
  //      相手の PC の承認を頼む（承認を省かない）。許可が要る行・つながる行の押し方は変えない
  {
    const savedWindow = globalThis.window, savedBody = document.body, savedCreate = document.createElement;
    const calls = [];
    const mk = (hostId, state) => ({ hostId, name: `desk-${hostId}`, via: 'plus', state, pairedAt: '2026-01-01T00:00:00.000Z', relay: 'relay.example.com' });
    const all = [mk('h-revoked', 'revoked'), mk('h-reapprove', 'reapprove'), mk('h-connected', 'closed')];
    const plusState = { status: 'plus', use: true, available: true, state: 'on', hosts: all };
    globalThis.window = { plyDesktop: { hosts: {
      onChange: () => {}, onCode: () => {},
      init: async () => ({ ok: true, hosts: all, encrypted: true, plus: plusState }),
      list: async () => ({ ok: true, hosts: all, plus: plusState }),
      open: async id => { calls.push(`open:${id}`); return { ok: true }; },
      admit: async id => { calls.push(`admit:${id}`); return { ok: true, host: all.find(h => h.hostId === id) }; },
      remove: async () => ({ ok: true }), rename: async () => ({ ok: true }),
    } } };
    // 窓（dialog）は showModal を持つ身代わりにする（この試験の中だけ）
    document.createElement = t => {
      const n = new N(t);
      if (t === 'dialog') { n.showModal = () => { n.open = true; }; n.close = () => { n.open = false; }; }
      return n;
    };
    document.body = new N('body');
    const settle = () => new Promise(r => setTimeout(r, 5));
    const find = (ns, pred) => { for (const n of ns ?? []) { if (pred(n)) return n; const hit = find(n?.children, pred); if (hit) return hit; } return null; };
    try {
      const panel = setupRemoteHosts({ onChange: () => {}, cmd: async () => {}, page: () => {} });
      await panel.refresh();
      const row = id => find(panel.build(), n => n?.dataset?.fk === `host-${id}`);
      const revoked = hostLine(all[0]);
      t.ok('取り消された Plus の行: 「取り消されました」・開けない・行の押しで承認を頼まない',
        revoked.revoked && !revoked.canOpen && !revoked.needsApproval && revoked.sub === '取り消されました');
      row('h-revoked').onclick();
      await settle();
      t.ok('取り消された Plus の行を押すと詳しい画面が出る（開く・承認は呼ばれない）',
        calls.length === 0 && Boolean(find(panel.build(), n => n?.dataset?.fk === 'requestApproval')) && !find(panel.build(), n => n?.dataset?.fk === 'open'), calls.join(','));
      find(panel.build(), n => n?.dataset?.fk === 'requestApproval').onclick();
      await settle();
      t.ok('「もう一度許可を依頼する」で承認を頼み（admit）完了後は別窓を開かない',
        calls.join(',') === 'admit:h-revoked', calls.join(','));
      find(panel.build(), n => n?.dataset?.fk === 'back').onclick();
      await settle();
      calls.length = 0;
      row('h-reapprove').onclick();
      await settle();
      t.ok('もう一度の許可が要る Plus の行は承認のみを頼み、別窓は開かない', calls.join(',') === 'admit:h-reapprove', calls.join(','));
      calls.length = 0;
      row('h-connected').onclick();
      await settle();
      const plusOpen = find(panel.build(), n => n?.dataset?.fk === 'open');
      t.ok('つながる Plus の行は詳しい画面に「開く」を出す（移行の間の別窓）',
        calls.length === 0 && Boolean(plusOpen) && Boolean(find(panel.build(), n => n?.dataset?.fk === 'rename')),
        calls.join(','));
      plusOpen.onclick();
      await settle();
      t.ok('Plus の行の「開く」で窓の口を呼ぶ', calls.join(',') === 'open:h-connected', calls.join(','));
      find(panel.build(), n => n?.dataset?.fk === 'back').onclick();
      await settle();
      calls.length = 0;
      const ownHost = { hostId: 'h-own', name: 'own-desk', via: 'own', state: 'closed', pairedAt: '2026-01-01T00:00:00.000Z', relay: 'relay.example.com' };
      const ownAll = [...all, ownHost];
      globalThis.window.plyDesktop.hosts.init = async () => ({ ok: true, hosts: ownAll, encrypted: true, plus: plusState });
      globalThis.window.plyDesktop.hosts.list = async () => ({ ok: true, hosts: ownAll, plus: plusState });
      await panel.refresh();
      row('h-own').onclick();
      await settle();
      const ownOpen = find(panel.build(), n => n?.dataset?.fk === 'open');
      t.ok('自分の中継（via: own）の行にも、代替の窓を開く入口を残す', Boolean(ownOpen));
      ownOpen.onclick();
      await settle();
      t.ok('自分の中継の行の「開く」で窓の口を呼ぶ', calls.join(',') === 'open:h-own', calls.join(','));
    } finally {
      globalThis.window = savedWindow;
      document.createElement = savedCreate;
      document.body = savedBody;
    }
  }

  // ---- モバイルの殻（ホストの窓の中）では「ほかの PC へ」の面自体を出さない。plyRemote のある窓には
  //      plyDesktop.hosts の橋が無いので、設定の「ほかの PC へ」タブは使えない（デスクトップの窓と同じ。
  //      モバイルでは購入への誘導を出さない規則は PlusSettings.tsx・remote.mjs の分岐が受け持つ）
  {
    const savedWindow = globalThis.window, savedBody = document.body;
    globalThis.window = { plyRemote: { hostId: 'h1', hostName: 'iPad', shell: 'mobile' }, plyDesktop: {} };
    document.body = new N('body');
    try {
      const hostsPanel = setupRemoteHosts({ onChange: () => {}, cmd: async () => {}, page: () => {} });
      await hostsPanel.refresh();
      t.ok('モバイルの殻では「ほかの PC へ」の面は出さない（bridge が無く available === false）', hostsPanel.available === false);
      // デスクトップの殻では変わらない: free なら「Pleiad Plus の設定」を出す（直前の節で確かめた通り）
      globalThis.window = { plyDesktop: { hosts: { onChange: () => {}, onCode: () => {}, init: async () => ({ ok: true, hosts: [], encrypted: true, plus: { status: 'free', available: true, urls: { account: 'https://account.example.com' }, hosts: [] } }), list: async () => ({ ok: true, hosts: [] }) } } };
      const deskPanel = setupRemoteHosts({ onChange: () => {}, cmd: async () => {}, page: () => {} });
      await deskPanel.refresh();
      const find = (ns, pred) => { for (const n of ns ?? []) { if (pred(n)) return n; const hit = find(n?.children, pred); if (hit) return hit; } return null; };
      t.ok('デスクトップの殻では free に「Pleiad Plus の設定」を出す', Boolean(find(deskPanel.build(), n => n?.dataset?.fk === 'plus-settings')));
    } finally {
      globalThis.window = savedWindow;
      document.body = savedBody;
    }
  }

  // ---- WSL の区画（web/remote-settings-source.mjs）: 止める・消すだけ。一覧の読み直しは、操作の途中と失敗の案内を消さない
  {
    const savedWindow = globalThis.window;
    let finishStop;
    const listReplies = [];
    const removed = [];
    globalThis.window = { plyDesktop: { wsl: {
      list: async () => listReplies.shift() ?? { ok: true, hosts: [{ hostId: 'a'.repeat(26), name: 'Ubuntu', state: 'running', awake: true }] },
      stop: () => new Promise(resolve => { finishStop = resolve; }),
      remove: async distro => { removed.push(distro); return { ok: true, removed: true }; },
    } } };
    try {
      const settings = createRemoteSettings({ request: async () => ({}) });
      const wsl = () => settings.getSnapshot().wsl;
      t.ok('開く口は無く、止める・消すだけを持つ（使うのは作業場所のホストから）', typeof settings.openWsl === 'undefined' && typeof settings.stopWsl === 'function' && typeof settings.removeWsl === 'function');
      const stopping = settings.stopWsl('Ubuntu');
      await settings.refreshWsl();
      t.ok('止めている途中に一覧を読み直しても、途中の印は消えない', wsl().busy === 'Ubuntu' && wsl().phase === 'ready' && wsl().distros[0]?.state === 'running');
      listReplies.push({ ok: true, hosts: [{ hostId: 'a'.repeat(26), name: 'Ubuntu', state: 'running', awake: true }] });
      finishStop({ ok: false, code: 'error', message: 'kill failed' });
      await stopping;
      await settings.refreshWsl();
      t.ok('止めるの失敗の案内は、直後の一覧の読み直しが成功しても残る', wsl().busy === '' && wsl().message.includes('kill failed') && wsl().phase === 'ready');
      listReplies.push({ ok: false, code: 'error', message: 'boom' });
      await settings.refreshWsl();
      t.ok('一覧の失敗は操作の案内と別に持つ', wsl().phase === 'error' && wsl().listError.includes('boom') && wsl().message !== '');
      await settings.refreshWsl();
      t.ok('一覧が読めたら一覧の失敗だけを消す', wsl().phase === 'ready' && wsl().listError === '' && wsl().message !== '');
      await settings.removeWsl('Ubuntu');
      t.ok('写したファイルを消すは、そのディストロの名前で頼み、成功なら案内を消す', removed.join() === 'Ubuntu' && wsl().message === '' && wsl().busy === '');
      listReplies.push({ ok: false, code: 'wsl-unavailable' });
      await settings.refreshWsl();
      t.ok('WSL が無い PC は区画を出さない形にする', wsl().phase === 'unavailable' && wsl().distros.length === 0);
      settings.dispose();
    } finally {
      globalThis.window = savedWindow;
    }
  }

  // ---- クラウドのまとまり・openCloud は U-5-1 で撤去済み
  {
    const savedWindow = globalThis.window, savedBody = document.body;
    const find = (ns, pred) => { for (const n of ns ?? []) { if (pred(n)) return n; const hit = find(n?.children, pred); if (hit) return hit; } return null; };
    const plusState = { status: 'plus', use: true, available: true, state: 'on', hosts: [], cloud: { visible: true, state: 'stopped', reason: null } };
    globalThis.window = { plyDesktop: { hosts: {
      onChange: () => {}, onCode: () => {},
      init: async () => ({ ok: true, hosts: [], encrypted: true, plus: plusState }),
      list: async () => ({ ok: true, hosts: [], plus: plusState }),
    } } };
    document.body = new N('body');
    try {
      const panel = setupRemoteHosts({ onChange: () => {}, cmd: async () => {}, page: () => {} });
      await panel.refresh();
      t.ok('クラウド（Pleiad Agent）の別窓行は 設定 › リモート に出さない', !find(panel.build(), n => n?.dataset?.fk === 'cloud'));
    } finally {
      globalThis.window = savedWindow;
      document.body = savedBody;
    }
  }

  // ---- 常駐の設定
  t.ok('既定は「防がない」。窓を閉じても続けるかは設定にしない', JSON.stringify(DEFAULT_RESIDENT) === JSON.stringify({ sleep: 'off' }));
  t.ok('知らない値は既定に丸める', JSON.stringify(normalizeResident({ keepRunning: 'yes', sleep: 'never' })) === JSON.stringify(DEFAULT_RESIDENT)
    && JSON.stringify(normalizeResident({ keepRunning: false, sleep: 'working' })) === JSON.stringify({ sleep: 'working' }));
  t.ok('スリープの規則は「作業中だけ防ぐ」「防がない」の 2 つ', SLEEP_MODES.join() === 'working,off');
  t.ok('廃止した「リモートが有効な間は防ぐ」（always）は「作業中だけ防ぐ」に読み替える',
    JSON.stringify(normalizeResident({ keepRunning: false, sleep: 'always' })) === JSON.stringify({ sleep: 'working' }));
  const status = { enabled: true, connection: { state: 'connected' }, devices: [{ connected: true }, { connected: true }, { connected: false }] };
  const idle = residentSignal({ status, prefs: DEFAULT_RESIDENT, work: { turns: [], permissions: [], count: 0 }, locale: 'ja' });
  t.ok('main へ送る状態: リモート・接続中の端末・中継の状態', idle.remote && idle.devices === 2 && idle.relay === 'connected' && !idle.working && idle.locale === 'ja', JSON.stringify(idle));
  const waiting = residentSignal({ status, prefs: DEFAULT_RESIDENT, work: { turns: [], permissions: [{ relay: false }, { relay: true }], count: 1 } });
  t.ok('承認待ちがあれば作業中（中継の複製は数えない）', waiting.working && waiting.waiting === 1 && waiting.running === 0);
  t.ok('ターンが走っていれば作業中', residentSignal({ status, prefs: DEFAULT_RESIDENT, work: { turns: [{}], permissions: [], count: 1 } }).working);

  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'agent-host-resident-')));
  try {
    const prefs = createResidentPrefs({ dataDir: scratch });
    await prefs.loaded;
    t.ok('ファイルが無ければ既定', JSON.stringify(prefs.get()) === JSON.stringify({ sleep: 'off' }));
    await prefs.set({ sleep: 'working' });
    await prefs.set({ keepRunning: false });
    const again = createResidentPrefs({ dataDir: scratch });
    await again.loaded;
    t.ok('保存して読み直せる。前の版の keepRunning を渡されても受けて捨てる', JSON.stringify(again.get()) === JSON.stringify({ sleep: 'working' })
      && !('keepRunning' in JSON.parse(await fs.readFile(prefs.file, 'utf8'))), JSON.stringify(again.get()));
    let threw = false;
    try { prefs.set({ sleep: 'sometimes' }); } catch { threw = true; }
    t.ok('知らないスリープの規則は受け付けない', threw);
    let retired = false;
    try { prefs.set({ sleep: 'always' }); } catch { retired = true; }
    t.ok('廃止した always は新しく保存できない', retired);

    // 前の版が保存した always を読み込むと working に移し、ファイルも書き直す
    await fs.writeFile(prefs.file, JSON.stringify({ keepRunning: false, sleep: 'always' }));
    const migrated = createResidentPrefs({ dataDir: scratch });
    await migrated.loaded;
    const rewritten = JSON.parse(await fs.readFile(prefs.file, 'utf8'));
    t.ok('保存されていた always は working に移り、ほかの値はそのまま', migrated.get().sleep === 'working' && !('keepRunning' in migrated.get()), JSON.stringify(migrated.get()));
    t.ok('移した値で resident.json を書き直す。前の版の keepRunning は消さずに残す', rewritten.sleep === 'working' && rewritten.keepRunning === false, JSON.stringify(rewritten));
    await migrated.set({ sleep: 'off' });
    t.ok('あとで変えても、前の版の keepRunning はファイルに残る', JSON.parse(await fs.readFile(prefs.file, 'utf8')).keepRunning === false && migrated.get().sleep === 'off');
  } finally { await fs.rm(scratch, { recursive: true, force: true }); }

  // ---- ルーティンの件数。bots-host の公開された口だけを使う
  const host = rows => ({ opsDeps: () => ({ routines: { list: async () => rows } }) });
  t.ok('ルーティンの口が無い・未実装なら 0 件', await enabledRoutineCount() === 0
    && await enabledRoutineCount({}) === 0 && await enabledRoutineCount({ opsDeps: () => ({}) }) === 0
    && await enabledRoutineCount({ opsDeps: () => ({ routines: {} }) }) === 0);
  t.ok('有効なものだけ数え、一時停止中は数えない', await enabledRoutineCount(host([
    { paused: false }, { paused: true }, { paused: false },
  ])) === 2 && await enabledRoutineCount(host([{ paused: true }])) === 0 && await enabledRoutineCount(host([])) === 0);
  t.ok('ルーティンの読み込み失敗は常駐の更新を止めない', await enabledRoutineCount({ opsDeps: () => ({
    routines: { list: async () => { throw new Error('unavailable'); } },
  }) }) === 0);
  t.ok('常駐の状態には有効件数だけ載せる', residentSignal({ routines: 2 }).routines === 2
    && residentSignal({}).routines === 0 && residentSignal({ routines: -1 }).routines === 0);

  // ---- main の常駐
  const matrix = [['working', false, false], ['working', true, true], ['off', true, false], ['off', false, false]];
  t.ok('スリープ: 作業中だけ / 防がない', matrix.every(([sleep, working, want]) => sleepWanted({ remote: true, sleep, working }) === want)
    && !sleepWanted({ remote: false, sleep: 'working', working: true }));
  t.ok('リモートが有効か有効なルーティンがあれば、いつも続ける（前の版の keepRunning は見ない）', keepRunning({ remote: true }) && keepRunning({ remote: true, keepRunning: false })
    && keepRunning({ remote: false, routines: 1, keepRunning: false }) && !keepRunning({ remote: false, keepRunning: true }) && !keepRunning({ remote: false, routines: 0 }));

  const f = fakes();
  let quits = 0;
  const r = createResident({ Tray: f.Tray, Menu: f.Menu, powerSaveBlocker: f.powerSaveBlocker, icon: 'icon.png', getWindow: () => f.window, quit: () => { quits++; }, platform: 'win32' });
  r.update({ remote: false, keepRunning: true, sleep: 'working', working: false, running: 0, devices: 0, relay: 'disabled', locale: 'ja' });
  t.ok('リモートが無効ならトレイも抑止も無く、窓を閉じれば今までどおり終わる', !r.hasTray && !r.blocking && !r.keepOnClose());
  r.update({ remote: true, keepRunning: true, sleep: 'working', working: false, running: 0, devices: 1, relay: 'connected', locale: 'ja' });
  t.ok('リモートを有効にするとトレイに残り、窓を閉じても続ける', r.hasTray && r.keepOnClose() && !r.blocking);
  const items = f.Tray.live.menu.items;
  t.ok('トレイのメニュー: 状態・開く・終了', items[0].label === '中継 つながっている · 接続中の端末 1 · 実行中 0' && items[0].enabled === false
    && items[2].label === 'Pleiad を開く' && items[3].label === '終了', items.map(i => i.label).join(' / '));
  r.update({ remote: true, keepRunning: true, sleep: 'working', working: true, running: 1, devices: 1, relay: 'connected', locale: 'en' });
  t.ok('作業中はスリープを防ぐ（prevent-app-suspension）', r.blocking && f.log.includes('block:prevent-app-suspension'));
  t.ok('トレイの文言は言語に従う', f.Tray.live.menu.items[0].label === 'Relay connected · Devices online 1 · Running 1', f.Tray.live.menu.items[0].label);
  r.update({ remote: true, keepRunning: true, sleep: 'working', working: false, running: 0, devices: 1, relay: 'connected', locale: 'en' });
  t.ok('作業が終われば抑止をやめる', !r.blocking && f.started.size === 0);
  f.window.hide();
  f.Tray.live.handlers.click();
  t.ok('トレイを押すと窓を出す', f.window.visible);
  f.window.hide();
  f.Tray.live.menu.items[3].click();
  t.ok('「終了」は窓を出してから main の確認付きの終了へ', quits === 1 && f.window.visible);
  f.window.hide();
  r.update({ remote: false, keepRunning: true, sleep: 'working', working: true, running: 0, devices: 0, relay: 'disabled', locale: 'en' });
  t.ok('リモートを無効にするとトレイを消し、隠れていた窓を出し直す', !r.hasTray && f.window.visible && !r.blocking);
  r.update({ remote: true, keepRunning: false, sleep: 'working', working: true, running: 1, devices: 0, relay: 'connected', locale: 'en' });
  t.ok('前の版の続ける設定がオフでも、リモートが有効ならトレイに残り、作業中の抑止も効く', r.hasTray && r.keepOnClose() && r.blocking);
  r.update({ remote: false, routines: 2, keepRunning: false, sleep: 'working', working: false, locale: 'ja' });
  t.ok('リモートと常駐設定がオフでも、有効なルーティンがあればトレイに残る', r.hasTray && r.keepOnClose() && !r.blocking);
  t.ok('ルーティンのために残ることをメニューとツールチップへ 1 行添える',
    f.Tray.live.menu.items[1].label === 'ルーティン 2 件のために常駐しています'
    && f.Tray.live.menu.items[1].enabled === false && f.Tray.live.tooltip.includes('ルーティン 2 件のために常駐しています'));
  f.window.hide();
  r.update({ remote: true, routines: 1, keepRunning: true, sleep: 'working', working: false, locale: 'en' });
  t.ok('リモートとルーティンが両方有効なら同じトレイを使い、英語の説明に更新する',
    r.hasTray && !f.window.visible && f.Tray.live.menu.items[1].label === 'Staying in the tray for enabled routines: 1');
  f.Tray.live.menu.items.find(item => item.label === 'Quit').click();
  t.ok('ルーティンの常駐中も「終了」は確認付きの終了へ進む', quits === 2 && f.window.visible);
  f.window.hide();
  r.update({ remote: true, routines: 0, keepRunning: true, sleep: 'working', working: false, locale: 'en' });
  t.ok('最後のルーティンを無効にしてもリモートの常駐があれば窓は隠れたまま',
    r.hasTray && r.keepOnClose() && !f.window.visible && f.Tray.live.menu.items.length === 4);
  r.update({ remote: false, routines: 1, keepRunning: false, sleep: 'working', working: true, locale: 'ja' });
  t.ok('リモートを無効にしてもルーティンがあれば残る。スリープ抑止の条件は変えない',
    r.hasTray && r.keepOnClose() && !f.window.visible && !r.blocking);
  r.update({ remote: false, routines: 0, keepRunning: false, sleep: 'working', working: false, locale: 'ja' });
  t.ok('最後の常駐理由が無くなればトレイを消し、隠れていた窓を出す', !r.hasTray && !r.keepOnClose() && f.window.visible);
  r.update({ remote: false, routines: 1, keepRunning: false, sleep: 'off', working: true, locale: 'ja' });
  r.dispose();
  t.ok('ルーティンの常駐も終了時にトレイを片付ける', !r.hasTray);
  t.ok('終了時に抑止を解く', !r.blocking && f.started.size === 0);

  const dicts = Object.fromEntries(await Promise.all(['ja', 'en'].map(async l => [l, JSON.parse(await fs.readFile(new URL(`../../web/locales/${l}/desktop.json`, import.meta.url), 'utf8'))])));
  t.ok('トレイの中継の状態はすべての状態に訳がある', ['disabled', 'connecting', 'connected', 'retrying', 'error'].every(s => dicts.ja.resident.relay[s] && dicts.en.resident.relay[s]));

  // ---- サーバー
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'agent-host-remote-settings-')));
  const server = await startServer({ env: { PLEIAD_BACKENDS: 'fake' }, dataDir, timeoutMs: 30_000 });
  const c = await open({ port: server.port, token: server.token });
  try {
    // 起動のログに、remote の状態の便りの例外が出ない（立ち上げの途中で emitGlobal が LIST_NEUTRAL_EVENTS を初期化前に読んで
    // 「remote status: Cannot access 'LIST_NEUTRAL_EVENTS' before initialization」が出ていた。core/server.mjs の remoteEmitReady）
    const bootLog = server.tail(200).split('\n').filter(line => /before initialization|remote status:/.test(line));
    t.ok('起動のログに remote の状態の例外（初期化前の参照）が出ない', bootLog.length === 0, bootLog.join('\n'));
    const s0 = await c.cmd('remoteStatus');
    t.ok('RemoteStatus に常駐の設定が載る（npm start のホストでは使わない）', s0.resident?.available === false && s0.resident.keepRunning === true && s0.resident.sleep === 'off', JSON.stringify(s0.resident));
    const from = c.mark();
    const s1 = await c.cmd('setRemoteResident', { sleep: 'working', keepRunning: false });
    t.ok('setRemoteResident で変えられ、状態を丸ごと返す。前の版の keepRunning は受けても常に続ける', s1.resident.sleep === 'working' && s1.resident.keepRunning === true && s1.connection?.state === 'disabled');
    const ev = await c.waitFor(e => e.type === 'remoteStatus' && e.status.resident?.sleep === 'working', { from, ms: 5000 }).catch(() => null);
    t.ok('変えるとほかの画面にも remoteStatus が届く', Boolean(ev));
    const saved = JSON.parse(await fs.readFile(path.join(dataDir, 'remote', 'resident.json'), 'utf8'));
    t.ok('設定は <data>/remote/resident.json に残る。keepRunning は書かない', saved.sleep === 'working' && !('keepRunning' in saved));
    const bad = await c.cmd('setRemoteResident', { sleep: 'sometimes' }).then(() => null, e => e);
    t.ok('知らない規則は断る', Boolean(bad));
    t.ok('常駐の設定を変えても中継の設定は触らない', (await c.cmd('remoteStatus')).enabled === false);
  } finally {
    c.close?.();
    await server.stop?.();
    await fs.rm(dataDir, { recursive: true, force: true }).catch(() => {});
  }

  // ---- remotePcWorkspaces（createRemoteSettings -> createHostRouter -> server -> Plus）
  const pcDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'agent-host-pc-workspaces-')));
  const capture = path.join(pcDir, 'external.log');
  const plus = await startFakePlus();
  const teamId = '11111111-1111-4111-8111-111111111111';
  const rows = [
    { id: 'personal', name: 'me', kind: 'personal', enabled: true, reason: null },
    { id: teamId, name: 'Team A', kind: 'team', enabled: false, reason: null },
  ];
  const plusReqs = [];
  const pcHostId = 'hostbzzzzzzzzzzzzzzq4kuqxt';
  plus.route('GET', `/v1/hosts/${pcHostId}/workspaces`, (req, res) => {
    plusReqs.push({ method: 'GET', path: req.url });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ workspaces: rows }));
  });
  plus.route('PATCH', `/v1/hosts/${pcHostId}/workspaces/${teamId}`, async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    plusReqs.push({ method: 'PATCH', path: req.url, body });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ workspaces: rows.map(r => (r.id === teamId ? { ...r, enabled: body.enabled } : r)) }));
  });
  plus.state.accounts['u-pc'] = {
    uid: 'u-pc', email: 'u@example.com', provider: 'google.com', status: 'plus', plan: { name: 'Pleiad Plus' },
    limits: { hosts: 3, creditsPerMonth: 500, syncBytes: 100 }, usage: { credits: 10, resetAt: '2026-11-01T00:00:00+09:00' }, sync: { enabled: false },
  };
  const pcServer = await startServer({
    dataDir: pcDir,
    entry: path.join(ROOT, 'tests', 'lib', 'plus-main-port.mjs'),
    env: { PLEIAD_BACKENDS: 'fake', PLEIAD_PLUS_API: plus.url, PLUS_EXTERNAL_CAPTURE: capture, PLEIAD_OS_OPEN: 'dry' },
    timeoutMs: 30_000,
  });
  const pcClient = await open({ port: pcServer.port, token: pcServer.token });
  try {
    await pcClient.cmd('plusLogin');
    for (let i = 0; i < 40; i++) {
      const url = (await fs.readFile(capture, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).at(-1);
      if (url) { await fetch(url).catch(() => {}); break; }
      await sleep(50);
    }
    for (let i = 0; i < 40; i++) {
      if ((await pcClient.cmd('plusStatus')).signedIn) break;
      await sleep(50);
    }
    const router = createHostRouter({
      localHostId: () => 'hostlocalzzzzzzzzzzuqtvcue',
      localRequestHost: (command, args) => pcClient.cmd(command, args),
      hostConnections: {
        hostConnection: id => ({
          hostId: id, kind: 'desktop', state: 'ready', generation: 1,
          command: () => Promise.reject(new Error(`should not route remotePcWorkspaces to ${id}`)),
        }),
      },
    });
    const settings = createRemoteSettings({ request: router.requestHost });
    settings.event({ type: 'plusStatus', status: await pcClient.cmd('plusStatus') });
    await settings.loadPcWorkspaces(pcHostId);
    await settings.setPcWorkspace(pcHostId, teamId, true);
    const snap = settings.getSnapshot().pcWorkspaces[pcHostId];
    settings.dispose();
    t.ok('remotePcWorkspaces はルーター越しに pcHostId でサーバーと Plus へ届く',
      snap?.error === false && snap.rows.find(r => r.id === teamId)?.enabled === true
      && plusReqs.length === 2 && plusReqs[1].body?.enabled === true,
      JSON.stringify({ snap, plusReqs }));
    const error = await pcClient.cmd('remotePcWorkspaces', { hostId: pcHostId }).then(() => null, e => e);
    t.ok('通信の宛先 hostId を設定対象の PC として扱わず、Plus にも送らない',
      error?.message === translate('remote.pcWorkspacesInvalid') && plusReqs.length === 2, error?.message);
  } finally {
    pcClient.close?.();
    await pcServer.stop?.();
    await plus.close?.();
    await fs.rm(pcDir, { recursive: true, force: true }).catch(() => {});
  }
}
