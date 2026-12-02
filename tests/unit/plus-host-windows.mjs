// PC の窓の管理（web/plus-host-windows.mjs）: 開く・最小化と戻す・上限 4・閉じる・読み込み直しで戻す（アカウントごと）・
// クラウドを使えない人の最初の画面（PC の窓が最大で自動で開く）・「クラウドで開く」（窓を最小化して土台を前へ）・窓ごとの案内。
// plusHost は偽物（接続は張らない）。窓の描画は jsdom。
import { setupPlusHostWindows, pickAutoHost, CLOUD_BLOCKED } from '../../web/plus-host-windows.mjs';
import { createHostMemory } from '../../web/plus-host-memory.mjs';
import { makeEnv, fakeStorage } from '../lib/window-env.mjs';

export const name = 'plus-host-windows';
export const title = 'PC の窓の管理（開く・最小化・上限 4・読み込み直しで戻す・クラウド不可の自動で開く・クラウドで開く・案内）';

const t = (key, params) => (params ? `${key}${JSON.stringify(params)}` : key);
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

const PCS = [
  { id: 'a', kind: 'pc', name: 'Studio Mac', status: 'online', approved: true },
  { id: 'b', kind: 'pc', name: 'Desk PC', status: 'online', approved: false },
  { id: 'c', kind: 'pc', name: 'Laptop', status: 'online', approved: true },
  { id: 'd', kind: 'pc', name: 'Mini', status: 'online', approved: true },
  { id: 'e', kind: 'pc', name: 'Old Mac', status: 'online', approved: true },
  { id: 'off', kind: 'pc', name: 'Sleeping', status: 'offline' },
];
const CLOUD = { id: 'cloud', kind: 'cloud', name: 'Pleiad Cloud', status: 'online' };

/** 偽の plusHost。openWindow は、窓ごとの記録（frame・onState・retry や close の回数）を残す */
function fakeHost({ storage, accountId = 'acc1', tenant = 'ws1', state = 'ready', reason, cloudEnabled = true, hosts = [CLOUD, ...PCS], known = true } = {}) {
  const statusListeners = new Set(), hostListeners = new Set();
  const opened = [];
  const host = {
    memory: createHostMemory({ storage }),
    status: { state, reason, accountId: known ? accountId : null, tenant: known ? { id: tenant } : null, tenants: [], hosts, updatesRequired: [], cloudEnabled },
    opened, refreshed: 0,
    get hosts() { return host.status.hosts; },
    get updatesRequired() { return host.status.updatesRequired; },
    subscribeStatus(listener) { statusListeners.add(listener); return () => statusListeners.delete(listener); },
    subscribeHosts(listener) { hostListeners.add(listener); return () => hostListeners.delete(listener); },
    async refreshHosts() { host.refreshed++; },
    openWindow(id, { frame, onState }) {
      if (!host.status.accountId) return null;
      const record = { id, frame, onState, retries: [], approvals: 0, closed: false };
      opened.push(record);
      return { retry: async options => { record.retries.push(options ?? {}); }, approve() { record.approvals++; }, close() { record.closed = true; }, get state() { return 'connecting'; } };
    },
    publish(next) {
      host.status = { ...host.status, ...next };
      for (const listener of statusListeners) listener(host.status);
    },
    publishHosts(hosts) { host.status = { ...host.status, hosts }; for (const listener of hostListeners) listener(hosts); },
  };
  return host;
}

function setup(env, host, options = {}) {
  const timers = [];
  const notes = [];
  const narrow = { matches: false, listeners: new Set(), addEventListener(_, fn) { this.listeners.add(fn); }, removeEventListener(_, fn) { this.listeners.delete(fn); } };
  const controller = setupPlusHostWindows({ plusHost: host, doc: env.document, win: env.window, side: env.side, t, narrow,
    notify: text => notes.push(text),
    setTimer: (fn, ms) => { const timer = { fn, ms, live: true }; timers.push(timer); return timer; },
    clearTimer: timer => { if (timer) timer.live = false; }, ...options });
  const fire = ms => { for (const timer of timers.filter(item => item.live && item.ms === ms)) { timer.live = false; timer.fn(); } };
  const win = id => env.document.querySelector(`#plusWindows .win[data-host="${id}"]`);
  const row = id => env.side.querySelector(`.win-row[data-host="${id}"]`);
  return { controller, timers, notes, narrow, fire, win, row, model: controller.model };
}

export default async function (test) {
  pick(test);
  await opening(test);
  await limit(test);
  await restoring(test);
  await autoOpen(test);
  await toCloud(test);
  await states(test);
}

function pick(test) {
  test.ok('自動で開く PC: 最後に使った PC が先', pickAutoHost(PCS, 'c')?.id === 'c');
  test.ok('最後が無ければ、許可済みで起動中の PC', pickAutoHost(PCS)?.id === 'a');
  test.ok('許可済みが無ければ、起動中の PC', pickAutoHost([PCS[1], PCS[5]])?.id === 'b');
  test.ok('起動中が無ければ、オフラインの PC（窓が案内を出す）', pickAutoHost([PCS[5]])?.id === 'off');
  test.ok('古い版の PC は後回し', pickAutoHost([{ id: 'old', kind: 'pc', status: 'online', updateRequired: true, approved: true }, PCS[1]])?.id === 'b');
  test.ok('PC が無ければ null（クラウドは土台なので選ばない）', pickAutoHost([CLOUD]) === null && pickAutoHost([]) === null);
  test.ok('クラウドを使えない案内の一覧', ['cloudPending', 'cloudOff', 'credit', 'hostLimit', 'capacity', 'unavailable'].every(id => CLOUD_BLOCKED.has(id))
    && !CLOUD_BLOCKED.has('stopped') && !CLOUD_BLOCKED.has('starting') && !CLOUD_BLOCKED.has('confirm'));
}

async function opening(test) {
  const env = makeEnv();
  try {
    const host = fakeHost({ storage: fakeStorage() });
    const ui = setup(env, host);
    test.ok('開く前: 窓は無い。脇には「リモート ›」の入口だけ', ui.model.size === 0 && env.side.querySelector('#plusHostEntry') && !env.side.querySelector('.win-row'));
    test.ok('窓を置く面（#plusWindows）が body にある', env.document.body.querySelector('#plusWindows') === ui.controller.layer.root);

    test.ok('PC の窓を開ける', ui.controller.openHost('a') === true);
    const a = host.opened[0];
    test.ok('窓ごとに、土台とは別の接続を張る（その窓の iframe を渡す）', host.opened.length === 1 && a.id === 'a'
      && ui.win('a').querySelector('.win-body iframe.win-frame') === a.frame);
    test.ok('窓の名前は PC の名前（帯と脇の行）', ui.win('a').querySelector('.host').textContent === 'Studio Mac' && ui.row('a').textContent.includes('Studio Mac'));
    test.ok('つなぐ途中は、窓の中央に待ちの表示（帯にも出る）', ui.win('a').querySelector('.win-notice .wait')
      && ui.win('a').querySelector('.state').textContent === 'app.hostWindow.connecting');

    a.onState({ state: 'ready', host: { id: 'a', name: 'Studio Mac' } });
    test.ok('つながったら、案内は消えて帯の文字も消える', ui.win('a').querySelector('.win-notice').hidden === true && ui.win('a').querySelector('.state').hidden === true);
    a.onState({ state: 'reconnecting' });
    test.ok('つなぎ直している間も、ホストの画面（iframe）は残す。帯にだけ出す',
      ui.win('a').querySelector('iframe') && ui.win('a').querySelector('.win-notice').hidden === true
      && ui.win('a').querySelector('.state').textContent === 'app.hostWindow.reconnecting');

    test.ok('すでに開いている PC をもう一度開いても、窓も接続も増えない（前に出す）',
      (ui.controller.openHost('a'), host.opened.length === 1 && ui.model.size === 1));

    ui.controller.openHost('b');
    test.ok('2 つ目の窓は前に出て、1 つ目は後ろになる（接続は保つ）', ui.model.front === 'b' && host.opened.length === 2 && !a.closed);
    test.ok('脇に、開いている窓の行が並ぶ', [...env.side.querySelectorAll('.win-row')].map(node => node.dataset.host).join() === 'a,b');

    // 最小化・戻す
    ui.row('b').click();
    test.ok('脇の行で最小化: 窓は隠れるが、接続は切らない・行は残る', ui.model.get('b').min && !host.opened[1].closed && ui.row('b').classList.contains('minned')
      && ui.win('b').classList.contains('min') && ui.win('b').hasAttribute('data-paused'));
    ui.row('b').click();
    test.ok('もう一度押すと戻して前へ。接続は作り直さない', !ui.model.get('b').min && ui.model.front === 'b' && host.opened.length === 2);

    // PC が起きていない
    host.opened[1].onState({ state: 'host-offline', host: { id: 'b', name: 'Desk PC' } });
    test.ok('PC が起きていない: 窓は残り、帯に「ホストがオフライン」、中央に hostOffline の案内',
      ui.win('b').querySelector('.state').textContent === 'app.hostWindow.offline'
      && ui.win('b').querySelector('.win-notice').dataset.notice === 'hostOffline'
      && ui.row('b').querySelector('.state')?.textContent === 'app.hostWindow.offline');
    ui.fire(10_000);
    test.ok('起きるのを待つ間、10 秒ごとに見に行く（案内は替えない）', host.opened[1].retries.length === 1 && host.opened[1].retries[0].quiet === true);
    host.opened[1].onState({ state: 'host-offline', host: { id: 'b', name: 'Desk PC' } });
    ui.win('b').querySelector('.win-notice button').click();
    test.ok('案内のボタン（もう一度確かめる）は、その窓の接続だけをやり直す', host.opened[1].retries.length === 2 && host.opened[0].retries.length === 0);
    host.opened[1].onState({ state: 'ready', host: { id: 'b', name: 'Desk PC' } });
    ui.fire(10_000);
    test.ok('つながったら、見に行くのをやめる', host.opened[1].retries.length === 2);

    // 閉じる
    ui.win('b').querySelector('.wbtn[data-w="close"]').click();
    test.ok('閉じる: 接続を切り、iframe を捨て、窓も行も消える。確認は出さない（PC の作業は続く）',
      host.opened[1].closed && !ui.model.has('b') && ui.win('b') === null && ui.row('b') === null && host.opened[0].closed === false);
    ui.controller.openHost('b');
    test.ok('開き直すと、新しい接続（前の会話を開くのは PC の画面）', host.opened.length === 3 && host.opened[2].id === 'b' && !host.opened[2].closed);

    // 一覧
    env.side.querySelector('#plusHostEntry').click();
    env.document.querySelector('#plusHostPop .rm-row[data-host="c"]').click();
    test.ok('「リモート ›」の一覧の行から、その PC の窓を開く（一覧は読み直す）', ui.model.has('c') && host.refreshed === 1 && host.opened.at(-1).id === 'c');
    test.ok('「リモート ›」の一覧に「リモートの設定」ボタン（.foot）を出さない', env.document.querySelector('#plusHostPop .foot') === null);
    host.publish({ tenant: { id: 'ws1', kind: 'organization', name: 'Oz Engine' }, updatesRequired: ['Legacy PC'] });
    host.publishHosts([CLOUD]);
    env.side.querySelector('#plusHostEntry').click();
    test.ok('plusHost.updatesRequired が一覧に反映される',
      env.document.querySelector('#plusHostPop .rm-row-static[data-update-required="Legacy PC"]')?.textContent === 'app.hostRows.updateRequired{"name":"Legacy PC"}');
    host.publish({ updatesRequired: [] });
    test.ok('PC も updatesRequired も 0 件なら、今のワークスペース名入りの案内が出る',
      env.document.querySelector('#plusHostPop p.none')?.textContent === 'app.hostRows.noneOrg{"name":"Oz Engine"}');
    host.publishHosts([CLOUD, ...PCS]);
    env.side.querySelector('#plusHostEntry').click();

    // 名前が変わる
    host.publishHosts(host.hosts.map(item => (item.id === 'a' ? { ...item, name: 'Renamed Mac' } : item)));
    test.ok('一覧で PC の名前が変わったら、窓の帯と行の名前も変わる', ui.win('a').querySelector('.host').textContent === 'Renamed Mac' && ui.row('a').textContent.includes('Renamed Mac'));

    ui.controller.dispose();
    test.ok('dispose: 接続を全部閉じ、面・行・一覧を片付ける', host.opened.every(record => record.closed)
      && !env.document.querySelector('#plusWindows') && !env.side.querySelector('#plusHostRows') && !env.document.querySelector('#plusHostPop'));
  } finally {
    env.restore();
  }
}

async function limit(test) {
  const env = makeEnv();
  try {
    const host = fakeHost({ storage: fakeStorage() });
    const ui = setup(env, host);
    ['a', 'b', 'c', 'd'].forEach(id => ui.controller.openHost(id));
    test.ok('同時に 4 つまで開ける', ui.model.size === 4 && host.opened.length === 4);
    test.ok('5 つ目は開かず、上限の知らせを出す（接続も張らない）', ui.controller.openHost('e') === false && ui.model.size === 4 && host.opened.length === 4
      && ui.notes.length === 1 && ui.notes[0].startsWith('app.hostWindow.limit'));
    ui.controller.openHost('a');
    test.ok('開いている PC をもう一度開くのは、上限でも前に出せる', ui.model.front === 'a' && ui.notes.length === 1);
    ui.controller.closeHost('d');
    test.ok('1 つ閉じれば、また開ける', ui.controller.openHost('e') === true && ui.model.size === 4 && host.opened.at(-1).id === 'e');
    test.ok('前に出ていない窓も、接続は保つ（閉じたのは d だけ）', host.opened.filter(record => record.closed).map(record => record.id).join() === 'd');
    ui.controller.dispose();
  } finally {
    env.restore();
  }
}

async function restoring(test) {
  const storage = fakeStorage();
  // 1 回目: 開いて動かして、ページを閉じる
  let env = makeEnv();
  let first;
  try {
    const host = fakeHost({ storage });
    const ui = setup(env, host);
    ui.controller.openHost('a');
    ui.controller.openHost('b');
    ui.controller.openHost('c');
    ui.model.move('a', 200, 120);
    ui.model.resize('a', 640, 420);
    ui.model.minimize('b');
    ui.model.focus('c');
    ui.model.toggleMax('c');
    test.ok('窓を動かしただけでは、すぐには保存しない（まとめて覚える）', host.memory.read('acc1', 'ws1').windows === undefined);
    ui.fire(400);
    const saved = host.memory.read('acc1', 'ws1').windows;
    test.ok('少し待つと、開いている窓の位置・大きさ・最小化・最大化・重なり順を覚える',
      saved?.windows.map(item => item.id).sort().join() === 'a,b,c' && saved.windows.find(item => item.id === 'a').x === 200
      && saved.windows.find(item => item.id === 'b').min === true && saved.windows.find(item => item.id === 'c').max === true);
    ui.controller.openHost('d');
    env.window.dispatchEvent(new env.window.Event('pagehide'));
    test.ok('ページを閉じるときは、待たずに覚える', host.memory.read('acc1', 'ws1').windows.windows.length === 4);
    first = ui.model.list().map(item => ({ ...item }));
    ui.controller.dispose();
  } finally {
    env.restore();
  }
  test.ok('覚えは pleiad.plusWindows.v1 に残る（旧版の pleiad.plusHosts.v1 は無い）', storage.map.has('pleiad.plusWindows.v1') && !storage.map.has('pleiad.plusHosts.v1'));
  // この先の場面は、それぞれ同じ覚えから始める（場面の終わりの dispose が覚え直すため）
  const snapshot = storage.getItem('pleiad.plusWindows.v1');
  const copy = () => fakeStorage({ 'pleiad.plusWindows.v1': snapshot });

  // 2 回目: 読み込み直し
  env = makeEnv();
  try {
    const host = fakeHost({ storage: copy() });
    const ui = setup(env, host);
    const after = ui.model.list();
    test.ok('読み込み直すと、開いていた窓が戻る（4 つ）', after.length === 4 && ['a', 'b', 'c', 'd'].every(id => ui.model.has(id)));
    test.ok('位置・大きさ・最小化・最大化・前に出ていた窓が同じ',
      first.every(item => {
        const now = after.find(other => other.id === item.id);
        return now && now.x === item.x && now.y === item.y && now.w === item.w && now.h === item.h && now.min === item.min && now.max === item.max && now.front === item.front;
      }));
    test.ok('窓ごとに、また接続を張る（最小化していた窓も）', host.opened.map(record => record.id).sort().join() === 'a,b,c,d');
    test.ok('脇の行も戻る（最小化の行は .minned）', env.side.querySelectorAll('.win-row').length === 4 && ui.row('b').classList.contains('minned'));
    test.ok('戻した窓の名前は、一覧の PC の名前', ui.win('a').querySelector('.host').textContent === 'Studio Mac');
    test.ok('窓を戻しても、自動で開く動き（クラウド不可）は起きない', host.opened.length === 4);
    ui.controller.dispose();
  } finally {
    env.restore();
  }

  // 別のアカウントには見せない
  env = makeEnv();
  try {
    const host = fakeHost({ storage: copy(), accountId: 'acc2' });
    const ui = setup(env, host);
    test.ok('別のアカウントでは、窓は戻らない（アカウントごとに覚える）', ui.model.size === 0 && host.opened.length === 0);
    ui.controller.openHost('a');
    host.publish({ accountId: 'acc1' });
    test.ok('アカウントが替わったら、前の窓の接続を閉じ、そのアカウントの窓へ入れ替える', host.opened[0].closed === true && ui.model.size === 4 && host.opened.length === 5
      && env.document.querySelectorAll('#plusWindows .win').length === 4);
    host.publish({ accountId: 'acc2' });
    test.ok('元のアカウントへ戻ると、そのアカウントで最後に開いていた窓が戻る（替える前に覚えている）', ui.model.size === 1 && ui.model.has('a') && !ui.model.has('b'));
    test.ok('別のアカウントの窓は、閉じて片付いている（脇の行も 1 つ）', host.opened.slice(1, 5).every(record => record.closed) && env.side.querySelectorAll('.win-row').length === 1);
    ui.controller.dispose();
  } finally {
    env.restore();
  }

  // 一覧に無くなった PC の窓は捨てる（一覧が読めているときだけ）
  env = makeEnv();
  try {
    const host = fakeHost({ storage: copy(), hosts: [CLOUD, PCS[0], PCS[1]] });
    const ui = setup(env, host);
    test.ok('一覧にもう無い PC の窓は、戻すときに捨てる', ui.model.size === 2 && ui.model.has('a') && ui.model.has('b') && !ui.model.has('c') && !ui.model.has('d'));
    ui.controller.dispose();
  } finally {
    env.restore();
  }
  env = makeEnv();
  try {
    const host = fakeHost({ storage: copy(), hosts: [] });
    const ui = setup(env, host);
    test.ok('一覧が読めなかった（空）ときは捨てない（窓が自分で状態を出す）', ui.model.size === 4 && host.opened.length === 4);
    ui.controller.dispose();
  } finally {
    env.restore();
  }

  // 接続の元（Plus のセッション）が決まる前
  env = makeEnv();
  try {
    const host = fakeHost({ storage: copy(), known: false });
    const ui = setup(env, host);
    test.ok('接続の元がまだ決まっていない間は、窓も接続も作らない', ui.model.size === 0 && host.opened.length === 0);
    host.publish({ accountId: 'acc1', tenant: { id: 'ws1' } });
    test.ok('決まったら、覚えていた窓を戻して接続する', ui.model.size === 4 && host.opened.length === 4);
    ui.controller.dispose();
  } finally {
    env.restore();
  }
}

async function autoOpen(test) {
  const blocked = [
    ['許可の一覧の外（cloudPending）', { state: 'access-denied', reason: 'cloud_hosts_pending', cloudEnabled: false }],
    ['クラウドが無効（cloudOff）', { state: 'cloud-stopped', cloudEnabled: false }],
    ['クレジット切れ（credit）', { state: 'cloud-stopped', reason: 'tenant_credit_exhausted', cloudEnabled: true }],
    ['起動できない（unavailable）', { state: 'cloud-unavailable', cloudEnabled: true }],
  ];
  for (const [label, status] of blocked) {
    const env = makeEnv();
    try {
      const host = fakeHost({ storage: fakeStorage(), ...status });
      const ui = setup(env, host);
      test.ok(`クラウドを使えない（${label}）: PC があれば、その PC の窓が最大で開く`,
        ui.model.size === 1 && ui.model.front === 'a' && ui.model.get('a').max === true && host.opened.length === 1);
      test.ok(`クラウドを使えない（${label}）: 窓は全体を覆う（.max）。土台の案内は plusHost が出す`, ui.win('a').classList.contains('max'));
      ui.controller.dispose();
    } finally {
      env.restore();
    }
  }

  const env = makeEnv();
  try {
    const storage = fakeStorage();
    const host = fakeHost({ storage, state: 'access-denied', reason: 'cloud_hosts_pending', cloudEnabled: false });
    host.memory.used('acc1', 'ws1', PCS[2]);
    const ui = setup(env, host);
    test.ok('最後に使った PC があれば、その PC を開く', ui.model.has('c') && !ui.model.has('a'));
    ui.controller.closeHost('c');
    host.publish({});
    test.ok('自動で開くのは 1 回だけ（閉じたあとの状態の更新で開き直さない）', ui.model.size === 0);
    ui.controller.dispose();
  } finally {
    env.restore();
  }

  const quiet = [
    ['クラウドが使える', { state: 'ready' }],
    ['止まっているが起動できる（stopped）', { state: 'cloud-stopped', cloudEnabled: true }],
    ['起動中（starting）', { state: 'cloud-starting' }],
    ['つなぐ途中', { state: 'connecting' }],
  ];
  for (const [label, status] of quiet) {
    const env = makeEnv();
    try {
      const host = fakeHost({ storage: fakeStorage(), ...status });
      const ui = setup(env, host);
      test.ok(`${label}: PC の窓は自動で開かない`, ui.model.size === 0 && host.opened.length === 0);
      ui.controller.dispose();
    } finally {
      env.restore();
    }
  }

  const env2 = makeEnv();
  try {
    const host = fakeHost({ storage: fakeStorage(), state: 'access-denied', reason: 'cloud_hosts_pending', cloudEnabled: false, hosts: [CLOUD] });
    const ui = setup(env2, host);
    test.ok('クラウドを使えず PC も無い: 窓は開かない（土台の案内だけ）', ui.model.size === 0);
    host.publish({ hosts: [CLOUD, PCS[0]] });
    test.ok('あとから PC が見つかったら開く', ui.model.has('a') && ui.model.get('a').max);
    ui.controller.dispose();
  } finally {
    env2.restore();
  }

  // 開いていた窓があれば、自動では開かない
  const env3 = makeEnv();
  try {
    const storage = fakeStorage();
    const first = fakeHost({ storage });
    const one = setup(env3, first);
    one.controller.openHost('d');
    env3.window.dispatchEvent(new env3.window.Event('pagehide'));
    one.controller.dispose();
    const host = fakeHost({ storage, state: 'access-denied', reason: 'cloud_hosts_pending', cloudEnabled: false });
    const ui = setup(env3, host);
    test.ok('前に開いていた窓が戻るときは、自動の窓を足さない', ui.model.size === 1 && ui.model.has('d'));
    ui.controller.dispose();
  } finally {
    env3.restore();
  }
}

async function toCloud(test) {
  const env = makeEnv();
  try {
    const host = fakeHost({ storage: fakeStorage() });
    const ui = setup(env, host);
    ui.controller.openHost('a');
    ui.controller.openHost('b');
    ui.model.toggleMax('b');
    const frameWindow = id => host.opened.find(record => record.id === id).frame.contentWindow;
    const sent = [];
    for (const id of ['a', 'b']) {
      const target = frameWindow(id);
      Object.defineProperty(target, 'postMessage', { value: (data, origin) => sent.push({ id, data, origin }), configurable: true });
    }
    const message = (data, source) => env.window.dispatchEvent(new env.window.MessageEvent('message', { data, source, origin: 'https://pc.example' }));

    test.ok('クラウドを使えるか: 窓の中の画面（子）の問い合わせに、窓ごとに返事する',
      (message({ type: 'pleiad:cloud-ask' }, frameWindow('a')), sent.length === 1 && sent[0].id === 'a'
        && sent[0].data.type === 'pleiad:cloud' && sent[0].data.available === true && sent[0].origin === 'https://pc.example'));
    message({ type: 'pleiad:cloud-ask' }, env.window);
    message({ type: 'pleiad:cloud-ask' }, null);
    test.ok('窓の iframe 以外（親自身・不明）からの問い合わせには答えない', sent.length === 1);
    message({ type: 'other' }, frameWindow('a'));
    message(null, frameWindow('a'));
    test.ok('知らない種類のメッセージは無視する', sent.length === 1 && ui.model.size === 2);

    test.ok('土台を前に出す前: 最大の窓 b が前', ui.model.front === 'b' && ui.model.get('b').max);
    message({ type: 'pleiad:open-cloud' }, frameWindow('a'));
    test.ok('窓の中の「クラウドで開く」: その窓を最小化し、最大の窓も下げて、土台を前に出す。読み込み直さない',
      ui.model.get('a').min && ui.model.get('b').min && ui.model.front === null);
    test.ok('接続は切らない・窓も閉じない（行から戻せる）', host.opened.every(record => !record.closed) && ui.model.size === 2 && ui.row('a').classList.contains('minned'));
    ui.row('a').click();
    test.ok('脇の行を押せば、その PC へ戻る', ui.model.front === 'a' && !ui.model.get('a').min);

    // 小さい窓は、土台の上に浮いたまま
    ui.model.focus('b');
    ui.model.toggleMax('b');
    ui.model.focus('a');
    ui.controller.openCloud('b');
    test.ok('openCloud(id): 押された窓だけ最小化し、ほかの小さい窓は土台の上に浮いたまま', ui.model.get('b').min && !ui.model.get('a').min && ui.model.front === null);

    // クラウドを使えない人には出さない
    const noCloud = fakeHost({ storage: fakeStorage(), state: 'access-denied', reason: 'cloud_hosts_pending', cloudEnabled: false, hosts: [PCS[0]] });
    const env2 = makeEnv();
    try {
      const closed = setup(env2, noCloud);
      const target = noCloud.opened[0].frame.contentWindow;
      const replies = [];
      Object.defineProperty(target, 'postMessage', { value: data => replies.push(data), configurable: true });
      env2.window.dispatchEvent(new env2.window.MessageEvent('message', { data: { type: 'pleiad:cloud-ask' }, source: target, origin: 'o' }));
      test.ok('クラウドを使えない人: 「使えない」と返事する（窓の中に「クラウドで開く」を出さない）', replies.length === 1 && replies[0].available === false && closed.controller.cloudAvailable() === false);
      closed.model.focus('a');
      env2.window.dispatchEvent(new env2.window.MessageEvent('message', { data: { type: 'pleiad:open-cloud' }, source: target, origin: 'o' }));
      test.ok('使えないのに土台を前に出せと言われても、窓はそのまま', closed.model.front === 'a' && !closed.model.get('a').min);
      closed.controller.dispose();
    } finally {
      env2.restore();
    }
    test.ok('クラウドを使える人: cloudAvailable() が true', ui.controller.cloudAvailable() === true);
    const stale = frameWindow('a');
    ui.controller.dispose();
    const count = sent.length;
    ui.model.focus('a');
    message({ type: 'pleiad:cloud-ask' }, stale);
    message({ type: 'pleiad:open-cloud' }, stale);
    test.ok('dispose したあとのメッセージは受けない（返事も、土台を前に出すことも）', sent.length === count && ui.model.front === 'a' && !ui.model.get('a').min);
  } finally {
    env.restore();
  }
}

async function states(test) {
  const env = makeEnv();
  try {
    const host = fakeHost({ storage: fakeStorage() });
    const ui = setup(env, host);
    ui.controller.openHost('b');
    const record = host.opened[0];
    record.onState({ state: 'approval-required', host: { id: 'b', name: 'Desk PC' } });
    ui.win('b').querySelector('.win-notice button').click();
    test.ok('許可が要る窓: 「許可を頼む」で、その窓の接続に approve を渡す', record.approvals === 1 && ui.win('b').querySelector('.win-notice').dataset.notice === 'approve');
    record.onState({ state: 'approval-waiting', host: { id: 'b', name: 'Desk PC' }, code: '123456' });
    test.ok('PC の許可を待つ窓: 確認コードを窓の中央に大きく出す', ui.win('b').querySelector('.win-notice .code').textContent === '123456');
    record.onState({ state: 'access-denied', reason: 'host_removed' });
    test.ok('PC が一覧から消えた窓: 止まった案内。窓は残る（ユーザーが閉じる）', ui.win('b').querySelector('.win-notice').dataset.notice === 'removed' && ui.model.has('b'));
    record.onState({ state: 'sign-in-required' });
    test.ok('ログアウト: 読み込み直しの案内', ui.win('b').querySelector('.win-notice').dataset.notice === 'signedOut');
    ui.controller.dispose();
    test.ok('案内は dispose で片付く', !env.document.querySelector('.win-notice'));
  } finally {
    env.restore();
  }

  // 狭い画面（スマホ）: 全画面のシート
  const env2 = makeEnv({ width: 360, height: 700 });
  try {
    const host = fakeHost({ storage: fakeStorage() });
    const ui = setup(env2, host);
    ui.narrow.matches = true;
    ui.controller.openHost('a');
    ui.controller.openHost('b');
    for (const listener of ui.narrow.listeners) listener();
    test.ok('狭い画面: 前の 1 枚だけが出る。後ろの窓は接続を保ったまま、しまわれて描かれない',
      ui.win('b').hasAttribute('data-behind') === false && ui.win('a').hasAttribute('data-behind') && ui.win('a').hasAttribute('data-paused') && host.opened.every(record => !record.closed));
    ui.win('b').querySelector('.wbtn.back').click();
    test.ok('‹ で土台へ戻る（窓は最小化。接続は保つ）', ui.model.get('b').min && ui.model.front === null);
    ui.row('a').click();
    test.ok('引き出しの行から別の PC へ切り替える', ui.model.front === 'a' && !ui.win('a').hasAttribute('data-behind'));
    ui.controller.dispose();
    test.ok('狭い・広いの切り替えを見る listener も外す', ui.narrow.listeners.size === 0);
  } finally {
    env2.restore();
  }
}
