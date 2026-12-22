// 脇のチャット一覧に足す、この PC 以外のホストの会話の取得（U-5-1。web/remote-session-lists.mjs）。
// 偽の口・偽の時計・手で回す idle で、取りに行く条件・起こさないこと・下限の間隔・取り直しの契機を確かめる。
import {
  createRemoteSessionLists, remoteListTargets, remoteRowsOf,
  REMOTE_LIST_ROWS, REMOTE_LIST_MIN_INTERVAL_MS,
} from '../../web/remote-session-lists.mjs';
import { createSessionListSync } from '../../web/session-list-sync.mjs';
import { setOwnHostSource } from '../../web/host-ref.mjs';

export const name = 'remote-session-lists';
export const title = '脇の一覧: ほかのホストの会話の取得（既定では 0 回・止まったクラウドは起こさない・60 秒の下限・50 行）';

const LOCAL = { id: 'hostownzzzzzzzzzzzzl56od73', name: 'この PC', state: 'ready', askable: true };
const STUDIO = { id: 'studio', name: 'Studio', state: 'ready', askable: true };
const MAC = { id: 'mac', name: 'MacBook', state: 'ready', askable: true };
const CLOUD = { id: 'cloud', name: 'Cloud box', state: 'cloud-stopped', askable: false };
const CHATS = { face: 'chats', visible: true, searching: false };

const rowsOf = (n, prefix = 's') => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, title: `t${i}`, lastModified: 1000 + i }));
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** listSessions に答える偽の口。state を変えると onState の聞き手へ知らせる。wake は数える（呼ばれてはいけない） */
function fakeConnection(state = 'ready', replies = []) {
  const listeners = new Set();
  const c = {
    state, calls: [], wakes: 0, replies,
    async command(name, args, options) {
      c.calls.push({ name, args, options });
      const next = c.replies.length > 1 ? c.replies.shift() : c.replies[0];
      if (next instanceof Error) throw next;
      return typeof next === 'function' ? next(args) : next;
    },
    onState(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    wake() { c.wakes++; },
    listenerCount: () => listeners.size,
    set(next) { c.state = next; for (const l of [...listeners]) l(next); },
  };
  return c;
}

/** 係と、それを回す道具一式。schedule は手で流す（最初の描画の後に回すことの確認）・時計と待ち時計も偽 */
function harness({ hosts, hostPass = () => true, view = CHATS, connections = {}, rowLimit, extra = {} } = {}) {
  const env = {
    hosts, hostPass, view,
    clock: 0, queue: [], timers: [], published: new Map(), publishLog: [], opened: [], listeners: new Map(),
  };
  const doc = { visibilityState: 'visible', addEventListener: (type, fn) => env.listeners.set(`doc:${type}`, fn) };
  const win = { addEventListener: (type, fn) => env.listeners.set(`win:${type}`, fn) };
  env.lists = createRemoteSessionLists({
    view: () => ({ ...env.view, hosts: env.hosts, hostPass: env.hostPass }),
    connectionOf: (hostId) => { env.opened.push(hostId); return connections[hostId] ?? (connections[hostId] = fakeConnection('ready', [rowsOf(3, hostId)])); },
    createSync: createSessionListSync,
    publish: (hostId, rows) => { env.publishLog.push([hostId, rows]); if (rows) env.published.set(hostId, rows); else env.published.delete(hostId); },
    schedule: (fn) => {
      const entry = () => fn();
      env.queue.push(entry);
      return () => { const i = env.queue.indexOf(entry); if (i >= 0) env.queue.splice(i, 1); };
    },
    now: () => env.clock,
    setTimer: (fn, delay) => { const timer = { fn, delay, at: env.clock + delay }; env.timers.push(timer); return timer; },
    clearTimer: (timer) => { const i = env.timers.indexOf(timer); if (i >= 0) env.timers.splice(i, 1); },
    doc, win, ...(rowLimit ? { rowLimit } : {}), ...extra,
  });
  /** 回してある取得（idle）を流し、返事が反映されるまで待つ */
  env.flush = async () => {
    const run = env.queue.splice(0);
    for (const fn of run) fn();
    await tick();
    await tick();
  };
  env.advance = (ms) => { env.clock += ms; };
  env.connections = connections;
  return env;
}

const commandsOf = (c) => c.calls.filter((x) => x.name === 'listSessions');

export default async function (t) {
  setOwnHostSource(() => 'hostownzzzzzzzzzzzzl56od73');
  t.after?.(() => setOwnHostSource(null));
  // ---- 門（remoteListTargets）
  const open = { ...CHATS };
  t.ok('門: すべて満たすホストだけ通る（local は外れる）',
    JSON.stringify(remoteListTargets({ hosts: [LOCAL, STUDIO, MAC], view: open }).map((h) => h.id)) === '["studio","mac"]');
  t.ok('組織のクラウドだけならその会話を読む', remoteListTargets({ hosts: [CLOUD], view: open })[0] === CLOUD);
  t.ok('門: 手元だけなら通さない', remoteListTargets({ hosts: [LOCAL], view: open }).length === 0);
  t.ok('門: 絞り込みに入らないホストは通さない（デスクトップの既定＝この PC だけ）',
    remoteListTargets({ hosts: [LOCAL, STUDIO], hostPass: (id) => id === 'hostownzzzzzzzzzzzzl56od73', view: open }).length === 0);
  t.ok('門: 止まっているクラウドは通す（起こさず stopped-read から読む）', remoteListTargets({ hosts: [LOCAL, CLOUD], view: open }).map((h) => h.id).join() === 'cloud');
  t.ok('門: 止まっていないのに askable でないホストは通さない', remoteListTargets({ hosts: [LOCAL, { ...CLOUD, state: 'offline' }], view: open }).length === 0);
  t.ok('門: チャットの面でなければ通さない', remoteListTargets({ hosts: [LOCAL, STUDIO], view: { ...open, face: 'channels' } }).length === 0);
  t.ok('門: 見えていなければ通さない', remoteListTargets({ hosts: [LOCAL, STUDIO], view: { ...open, visible: false } }).length === 0);
  t.ok('門: 検索中は通さない', remoteListTargets({ hosts: [LOCAL, STUDIO], view: { ...open, searching: true } }).length === 0);
  t.ok('門: 様子が取れなければ通さない', remoteListTargets({ hosts: [LOCAL, STUDIO], view: null }).length === 0);

  // ---- 行の整え方（remoteRowsOf）
  const messy = [
    { id: 'a', lastModified: 10 }, { id: 'b', lastModified: 30 }, { id: 'c', lastModified: 20, bot: { botId: 'x' } },
    { id: 'd', lastModified: 25, unsent: true }, { id: 'p', lastModified: 5 }, { id: 'k', lastModified: 40, delegation: { parentSessionId: 'p' } },
    { id: 'm', lastModified: 15, delegation: { parentSessionId: 'zzz' } },
  ];
  t.ok('行: bot・送っていない行・依頼元が同じ一覧にある委譲の子は外し、新しい順に並べる',
    JSON.stringify(remoteRowsOf(messy).map((s) => s.id)) === '["b","m","a","p"]', JSON.stringify(remoteRowsOf(messy).map((s) => s.id)));
  t.ok('行: 先頭の limit 行だけ残す', remoteRowsOf(rowsOf(80)).length === REMOTE_LIST_ROWS && remoteRowsOf(rowsOf(80))[0].id === 's79');

  // ---- デスクトップの既定（この PC だけを見ている）: 問い合わせも口を張ることも 0 回
  {
    const h = harness({ hosts: [LOCAL, STUDIO, MAC], hostPass: (id) => id === 'hostownzzzzzzzzzzzzl56od73' });
    h.lists.onShown();
    h.lists.onHostsChanged();
    h.listeners.get('doc:visibilitychange')?.();
    h.listeners.get('win:focus')?.();
    await h.flush();
    await h.lists.refresh({ force: true });
    t.ok('既定のこの PC では、ほかのホストの口を張らない（0 回）', h.opened.length === 0, JSON.stringify(h.opened));
    t.ok('既定のこの PC では、ほかのホストの行を出さない', h.publishLog.length === 0 && h.lists.size === 0);
  }
  // ホストが 1 つだけ
  {
    const h = harness({ hosts: [LOCAL] });
    h.lists.onShown();
    await h.flush();
    t.ok('ホストが 1 つなら、口を張らない', h.opened.length === 0);
  }

  // ---- 止まっているクラウドは起こさずに読む（口が stopped-read で答える）
  {
    const cloudConn = fakeConnection('cloud-stopped', [rowsOf(2, 'cloud')]);
    const h = harness({ hosts: [LOCAL, CLOUD], connections: { cloud: cloudConn } });
    h.lists.onShown();
    await h.flush();
    t.ok('止まっているクラウドの一覧を読み、起こさない', commandsOf(cloudConn).length === 1 && cloudConn.wakes === 0 && h.published.get('cloud')?.length === 2);
  }
  // ---- 止まったまま読めない口（止まった WSL のディストロ）には送らず、起こさない。動き出したら取る
  {
    const wslConn = fakeConnection('cloud-stopped', [rowsOf(2, 'cloud')]);
    wslConn.canReadStopped = false;
    const h = harness({ hosts: [LOCAL, CLOUD], connections: { cloud: wslConn } });
    h.lists.onShown();
    await h.flush();
    await h.lists.refresh({ force: true });
    t.ok('止まったまま読めない口へは listSessions を送らない（失敗の知らせを出さない）・起こさない', wslConn.calls.length === 0 && wslConn.wakes === 0 && h.published.size === 0);
    wslConn.canReadStopped = undefined;
    wslConn.set('ready');
    await h.flush();
    t.ok('動き出して ready になったら取りに行く', commandsOf(wslConn).length === 1 && h.published.get('cloud')?.length === 2);
  }
  // ---- 止まった WSL: 最後に取れた行の控えを出し（起こさない）、取れたら控えを書き直す
  {
    const ids = (rows) => (rows ?? []).map((s) => s.id).join(',');
    const saved = new Map([['cloud', rowsOf(2, 'old')]]);
    const writes = [];
    const snapshot = { load: id => saved.get(id) ?? null, save: (id, rows) => { writes.push([id, rows.length]); saved.set(id, rows); } };
    const wslConn = fakeConnection('cloud-stopped', [rowsOf(3, 'new')]);
    wslConn.canReadStopped = false;
    const h = harness({ hosts: [LOCAL, CLOUD], connections: { cloud: wslConn }, extra: { snapshot } });
    h.lists.onShown();
    await h.flush();
    t.ok('止まった WSL は控えの行を出す（送らない・起こさない）',
      wslConn.calls.length === 0 && wslConn.wakes === 0 && ids(h.published.get('cloud')) === 'old0,old1', ids(h.published.get('cloud') ?? []));
    wslConn.canReadStopped = undefined;
    wslConn.set('ready');
    await h.flush();
    t.ok('動き出したら取り直し、控えを新しい行で書き直す',
      ids(h.published.get('cloud')) === 'new2,new1,new0' && writes.length === 1 && writes[0][1] === 3, JSON.stringify(writes));
  }
  // ---- 取り直しの下限はホストごと（同じ PC の WSL は短い）
  {
    const conn = fakeConnection('ready', [rowsOf(1, 'w')]);
    const h = harness({ hosts: [LOCAL, STUDIO], connections: { studio: conn }, extra: { intervalOf: id => (id === 'studio' ? 5_000 : REMOTE_LIST_MIN_INTERVAL_MS) } });
    await h.lists.refresh({ force: true });
    h.advance(6_000);
    h.lists.onShown();
    await h.flush();
    t.ok('短い下限のホストは、60 秒を待たずに取り直す', commandsOf(conn).length === 2, String(commandsOf(conn).length));
  }
  // 止まっていない口でも ready でなければ送らず・起こさない（つながり直しを待つ）
  {
    const conn = fakeConnection('offline', [rowsOf(2)]);
    const h = harness({ hosts: [LOCAL, { ...STUDIO, askable: true, state: 'ready' }], connections: { studio: conn } });
    h.lists.onShown();
    await h.flush();
    await h.lists.refresh({ force: true });
    t.ok('口が offline なら（ready でなければ）何も送らず、起こさない', conn.calls.length === 0 && conn.wakes === 0 && h.published.size === 0);
    conn.set('ready');
    await h.flush();
    t.ok('ready になったら取りに行く（起こしたのではなく、つながったのを見て）', commandsOf(conn).length === 1 && conn.wakes === 0 && h.published.get('studio')?.length === 2);
  }

  // ---- 取得の中身と時機
  {
    const conn = fakeConnection('ready', [rowsOf(80)]);
    const h = harness({ hosts: [LOCAL, STUDIO], connections: { studio: conn } });
    h.lists.onShown();
    t.ok('最初の描画の後に回す（契機の同じ手番では送らない）', conn.calls.length === 0 && h.queue.length === 1);
    h.lists.onShown();
    h.lists.onHostsChanged();
    t.ok('続けて来た契機は 1 回にまとめる', h.queue.length === 1);
    await h.flush();
    const [call] = commandsOf(conn);
    t.ok('listSessions を差分つきで 1 回だけ送る（bulk・期限つき）',
      commandsOf(conn).length === 1 && call.args.delta === true && !('since' in call.args) && call.options.bulk === true && call.options.timeoutMs > 0,
      JSON.stringify(call));
    t.ok('出す行はホストごとに先頭 50 行・新しい順', h.published.get('studio')?.length === 50 && h.published.get('studio')[0].id === 's79' && h.published.get('studio')[49].id === 's30');
    t.ok('ほかのホストの口へ wake を呼ばない', conn.wakes === 0);
  }

  // ---- 下限の間隔（60 秒）・手動の更新・取っている最中は重ねない
  {
    const conn = fakeConnection('ready', [{ full: true, seq: 'v1', rows: rowsOf(3) }, { full: false, seq: 'v2', base: 'v1', rows: [{ id: 'new', title: 'n', lastModified: 5000 }], front: ['new'] },
      { full: false, seq: 'v3', base: 'v2', rows: [], removed: [] }]);
    const h = harness({ hosts: [LOCAL, STUDIO], connections: { studio: conn } });
    h.lists.onShown();
    await h.flush();
    t.ok('1 回目は全部から', commandsOf(conn).length === 1 && h.published.get('studio').length === 3);
    h.advance(REMOTE_LIST_MIN_INTERVAL_MS - 1);
    h.lists.onShown();
    h.lists.onHostsChanged();
    await h.flush();
    t.ok('60 秒たたないうちは取り直さない', commandsOf(conn).length === 1);
    h.advance(1);
    h.lists.onShown();
    await h.flush();
    t.ok('60 秒たてば取り直し、差分（since）で頼む', commandsOf(conn).length === 2 && commandsOf(conn)[1].args.since === 'v1', JSON.stringify(commandsOf(conn)[1]?.args));
    t.ok('差分が行に当たる（新しい行が先頭に増える）', h.published.get('studio').length === 4 && h.published.get('studio')[0].id === 'new');
    await h.lists.refresh({ force: true });
    t.ok('手動の更新は下限を無視する', commandsOf(conn).length === 3);
  }
  {
    let release;
    const conn = fakeConnection('ready', [() => new Promise((resolve) => { release = () => resolve(rowsOf(2)); })]);
    const h = harness({ hosts: [LOCAL, STUDIO], connections: { studio: conn } });
    const first = h.lists.refresh({ force: true });
    const second = h.lists.refresh({ force: true });
    await tick();
    t.ok('取っている最中の同じホストへは重ねて送らない', commandsOf(conn).length === 1);
    release();
    await Promise.all([first, second]);
    t.ok('返事が来たら行を出す', h.published.get('studio')?.length === 2);
  }

  // ---- 差分が組めなかったら、全部から 1 回だけ取り直す
  {
    const conn = fakeConnection('ready', [{ rows: 'broken' }, rowsOf(4)]);
    const h = harness({ hosts: [LOCAL, STUDIO], connections: { studio: conn } });
    await h.lists.refresh({ force: true });
    t.ok('差分を組めなかったら取り直す（全部から 1 回）', commandsOf(conn).length === 2 && !('since' in commandsOf(conn)[1].args) && h.published.get('studio')?.length === 4);
  }
  // 取れなかったら前の行のまま（落とさない）
  {
    const conn = fakeConnection('ready', [rowsOf(3), new Error('timeout')]);
    const h = harness({ hosts: [LOCAL, STUDIO], connections: { studio: conn } });
    await h.lists.refresh({ force: true });
    await h.lists.refresh({ force: true });
    t.ok('取れなかったときは前の行を残す', commandsOf(conn).length === 2 && h.published.get('studio')?.length === 3);
  }

  // ---- つながりの変化: ready・同じ ready の繰り返し・切れた
  {
    const conn = fakeConnection('connecting', [rowsOf(3)]);
    const h = harness({ hosts: [LOCAL, STUDIO], connections: { studio: conn } });
    h.lists.onShown();
    await h.flush();
    t.ok('つながり中は送らない', conn.calls.length === 0 && conn.listenerCount() === 1);
    conn.set('ready');
    await h.flush();
    t.ok('ready になったら取りに行く', commandsOf(conn).length === 1 && h.published.get('studio')?.length === 3);
    conn.set('ready');
    h.advance(REMOTE_LIST_MIN_INTERVAL_MS * 2);
    await h.flush();
    t.ok('同じ ready の繰り返し（能力の読み込みなど）は取り直しにならない', commandsOf(conn).length === 1 && h.queue.length === 0);
    conn.set('offline');
    t.ok('切れても、そのホストの行を保つ', h.published.get('studio')?.length === 3 && h.publishLog.at(-1)[1]?.length === 3);
    conn.set('ready');
    await h.flush();
    t.ok('つなぎ直したら、全部から取り直す', commandsOf(conn).length === 2 && !('since' in commandsOf(conn)[1].args) && h.published.get('studio')?.length === 3);
  }

  // ---- ホストの一覧が変わる: 問い合わせてはいけなくなったホストは行ごと忘れる
  {
    const h = harness({ hosts: [LOCAL, STUDIO, MAC] });
    await h.lists.refresh({ force: true });
    t.ok('2 つのホストを取る', h.published.size === 2 && h.lists.size === 2);
    h.hosts = [LOCAL, STUDIO, { ...MAC, askable: false, state: 'no-access' }];
    h.lists.onHostsChanged();
    await h.flush();
    t.ok('権限を失ったホストの行を消し、口の聞き手も外す', !h.published.has('mac') && h.published.has('studio') && h.connections.mac.listenerCount() === 0 && !h.lists.has('mac'));
    h.hosts = [LOCAL];
    h.lists.onHostsChanged();
    await h.flush();
    t.ok('ホストが 1 つになったら全部忘れる', h.published.size === 0 && h.lists.size === 0);
  }
  // ホストの絞り込みがこの PC だけになったら（デスクトップで「この PC」に戻す）、行を忘れて新しい問い合わせもしない
  {
    const h = harness({ hosts: [LOCAL, STUDIO] });
    await h.lists.refresh({ force: true });
    h.hostPass = (id) => id === 'hostownzzzzzzzzzzzzl56od73';
    h.lists.onHostsChanged();
    await h.flush();
    const sent = commandsOf(h.connections.studio).length;
    h.advance(REMOTE_LIST_MIN_INTERVAL_MS * 3);
    h.lists.onShown();
    await h.flush();
    t.ok('絞り込みの外になったホストへは、もう問い合わせない', commandsOf(h.connections.studio).length === sent);
  }

  // ---- 見えていない・検索中・チャット以外の面では取らない（契機が来ても）
  for (const [label, view] of [['チャット以外の面', { ...CHATS, face: 'channels' }], ['見えていないとき', { ...CHATS, visible: false }], ['検索中', { ...CHATS, searching: true }]]) {
    const h = harness({ hosts: [LOCAL, STUDIO], view });
    h.lists.onShown();
    await h.flush();
    await h.lists.refresh({ force: true });
    t.ok(`${label}は取らない（口も張らない）`, h.opened.length === 0 && h.published.size === 0);
  }

  // ---- 窓が見えた・フォーカスが戻った
  {
    const h = harness({ hosts: [LOCAL, STUDIO] });
    h.lists.onShown();
    await h.flush();
    const before = commandsOf(h.connections.studio).length;
    h.advance(REMOTE_LIST_MIN_INTERVAL_MS);
    h.listeners.get('doc:visibilitychange')?.();
    await h.flush();
    t.ok('窓が見えたら取り直す（下限の後）', commandsOf(h.connections.studio).length === before + 1);
    h.advance(REMOTE_LIST_MIN_INTERVAL_MS);
    h.listeners.get('win:focus')?.();
    await h.flush();
    t.ok('フォーカスが戻ったら取り直す（下限の後）', commandsOf(h.connections.studio).length === before + 2);
  }

  // ---- ターンの終わり: 下限が明けた後に 1 回だけ取り直す
  {
    const h = harness({ hosts: [LOCAL, STUDIO] });
    await h.lists.refresh({ force: true });
    const conn = h.connections.studio;
    h.advance(10_000);
    h.lists.onTurnEnd('studio');
    h.lists.onTurnEnd('studio');
    t.ok('ターンの終わりは、下限が明けるまで待つ（その分の待ち時計を 1 つだけ置く）',
      h.timers.length === 1 && h.timers[0].delay === REMOTE_LIST_MIN_INTERVAL_MS - 10_000, JSON.stringify(h.timers.map((x) => x.delay)));
    t.ok('待っている間は送らない', commandsOf(conn).length === 1);
    h.advance(REMOTE_LIST_MIN_INTERVAL_MS - 10_000);
    const timer = h.timers.shift();
    timer.fn();
    await h.flush();
    t.ok('待ち時計が鳴ったら取り直す', commandsOf(conn).length === 2);
    h.lists.onTurnEnd('nowhere');
    t.ok('取っていないホストのターンの終わりは無視する', h.timers.length === 0);
  }

  // ---- ワークスペースの切り替え（PR #501 の pleiad:workspace-switched）: 前のワークスペースの行を残さず、新しいワークスペースで取り直す
  const SWITCHED = 'doc:pleiad:workspace-switched';
  const idsOf = (rows) => (rows ?? []).map((s) => s.id).join(',');
  const rowsAt = (ids) => ids.map((id, i) => ({ id, title: id, lastModified: 1000 - i }));   // 先頭の id が一番新しい
  {
    const conn = fakeConnection('ready', [
      { full: true, seq: 'a1', rows: rowsAt(['old-1', 'old-2']) },
      { full: true, seq: 'b1', rows: rowsAt(['new-1']) },
    ]);
    const h = harness({ hosts: [LOCAL, STUDIO], connections: { studio: conn } });
    h.lists.onShown();
    await h.flush();
    h.advance(5_000);   // 60 秒の下限は明けていない
    t.ok('切り替えの前: 前のワークスペースの行が出ている', idsOf(h.published.get('studio')) === 'old-1,old-2' && commandsOf(conn).length === 1);
    t.ok('切り替えの知らせを聞いている', typeof h.listeners.get(SWITCHED) === 'function');
    h.listeners.get(SWITCHED)?.({ detail: { workspaceId: 'acme', lastSessionId: null } });
    t.ok('切り替えたら前のワークスペースの行を捨てる（取り直しの返事を待たずに）', !h.published.has('studio') && h.publishLog.at(-1)[0] === 'studio' && h.publishLog.at(-1)[1] === null);
    t.ok('入れ物（行と差分の since）も捨て、口の聞き手も外す', !h.lists.has('studio') && conn.listenerCount() === 0);
    t.ok('取り直しは最初の描画の後に回す（その手番では送らない）', commandsOf(conn).length === 1 && h.queue.length === 1);
    await h.flush();
    t.ok('下限（60 秒）を待たずに取り直しが 1 回だけ走る', commandsOf(conn).length === 2, String(commandsOf(conn).length));
    t.ok('取り直しは since なしの最初から（前のワークスペースの差分を引き継がない）', commandsOf(conn)[1] != null && !('since' in commandsOf(conn)[1].args) && commandsOf(conn)[1].args.delta === true, JSON.stringify(commandsOf(conn)[1]?.args));
    t.ok('新しいワークスペースの行だけが出て、前の行は残らない', idsOf(h.published.get('studio')) === 'new-1');
    t.ok('取り直しの後も口は張り直した 1 本の聞き手だけで、起こしていない', conn.listenerCount() === 1 && conn.wakes === 0);
    await h.flush();
    t.ok('取り直しは続けて走らない', commandsOf(conn).length === 2);
  }
  // 取っている最中に切り替わったら、前のワークスペースの返事は捨てる
  {
    let releaseOld;
    const conn = fakeConnection('ready', [
      () => new Promise((resolve) => { releaseOld = () => resolve({ full: true, seq: 'a1', rows: rowsAt(['old-1']) }); }),
      { full: true, seq: 'b1', rows: rowsAt(['new-1']) },
    ]);
    const h = harness({ hosts: [LOCAL, STUDIO], connections: { studio: conn } });
    const first = h.lists.refresh({ force: true });
    await tick();
    t.ok('前のワークスペースの取得が返事待ち', commandsOf(conn).length === 1 && typeof releaseOld === 'function');
    h.listeners.get(SWITCHED)?.({ detail: { workspaceId: 'acme', lastSessionId: null } });
    await h.flush();
    t.ok('返事待ちの間に切り替わったら、新しいワークスペースの分を送り直す', commandsOf(conn).length === 2 && idsOf(h.published.get('studio')) === 'new-1');
    releaseOld?.();
    await first;
    await tick();
    t.ok('遅れて来た前のワークスペースの返事は、行にも差分にも使わない', idsOf(h.published.get('studio')) === 'new-1' && !h.publishLog.some(([, rows]) => idsOf(rows) === 'old-1'));
  }
  // 切り替えの後も今の門のまま: 止まっているクラウドは起こさずに読み、口が ready でないホストは送らず起こさない
  {
    const cloudConn = fakeConnection('cloud-stopped', [[]]);
    const studio = fakeConnection('ready', [rowsAt(['old-1']), rowsAt(['new-1'])]);
    const h = harness({ hosts: [LOCAL, STUDIO, CLOUD], connections: { cloud: cloudConn, studio } });
    h.lists.onShown();
    await h.flush();
    h.listeners.get(SWITCHED)?.({ detail: { workspaceId: 'acme', lastSessionId: null } });
    await h.flush();
    t.ok('切り替えの後も、止まっているクラウドは起こさずに読む', commandsOf(cloudConn).length >= 1 && cloudConn.wakes === 0);
    t.ok('起きているホストは新しいワークスペースで取り直す', idsOf(h.published.get('studio')) === 'new-1');
    studio.set('offline');
    const sent = studio.calls.length;
    h.listeners.get(SWITCHED)?.({ detail: { workspaceId: 'beta', lastSessionId: null } });
    await h.flush();
    t.ok('切り替えの後、口が ready でなければ何も送らず、起こさない', studio.calls.length === sent && studio.wakes === 0 && !h.published.has('studio'));
    studio.set('ready');
    await h.flush();
    t.ok('つながったら取りに行く（起こしたのではなく、つながったのを見て）', studio.calls.length === sent + 1 && studio.wakes === 0);
  }
  // デスクトップの既定（この PC だけを見ている）: 切り替えても問い合わせは 0 回
  {
    const h = harness({ hosts: [LOCAL, STUDIO, MAC], hostPass: (id) => id === 'hostownzzzzzzzzzzzzl56od73' });
    h.listeners.get(SWITCHED)?.({ detail: { workspaceId: 'acme', lastSessionId: null } });
    await h.flush();
    t.ok('既定のこの PC では、切り替えてもほかのホストの口を張らない（0 回）', h.opened.length === 0 && h.lists.size === 0);
  }
  // チャットの面でなければ行は捨てるが、取りに行かない。面が見えたときに取る
  {
    const conn = fakeConnection('ready', [rowsAt(['old-1']), rowsAt(['new-1'])]);
    const h = harness({ hosts: [LOCAL, STUDIO], connections: { studio: conn } });
    await h.lists.refresh({ force: true });
    h.view = { ...CHATS, face: 'channels' };
    h.listeners.get(SWITCHED)?.({ detail: { workspaceId: 'acme', lastSessionId: null } });
    await h.flush();
    t.ok('チャット以外の面では、前の行を捨てて取りには行かない', !h.published.has('studio') && commandsOf(conn).length === 1);
    h.view = CHATS;
    h.lists.onShown();
    await h.flush();
    t.ok('チャットの面が見えたら新しいワークスペースを取る', commandsOf(conn).length === 2 && idsOf(h.published.get('studio')) === 'new-1');
  }
  // 同じ切り替えの知らせ（自分の答えとサーバーの全員向け）は、switchId で 2 回目を捨てる。古い番号も捨てる
  {
    const conn = fakeConnection('ready', [rowsAt(['w0']), rowsAt(['w1']), rowsAt(['w2']), rowsAt(['w3']), rowsAt(['w4'])]);
    const h = harness({ hosts: [LOCAL, STUDIO], connections: { studio: conn } });
    await h.lists.refresh({ force: true });
    const heard = h.listeners.get(SWITCHED);
    heard?.({ detail: { workspaceId: 'acme', lastSessionId: null, switchId: 5 } });
    await h.flush();
    heard?.({ detail: { workspaceId: 'acme', lastSessionId: null, switchId: 5 } });
    await h.flush();
    t.ok('同じ switchId の 2 回目は取り直さない', commandsOf(conn).length === 2 && idsOf(h.published.get('studio')) === 'w1');
    heard?.({ detail: { workspaceId: 'old', lastSessionId: null, switchId: 4 } });
    await h.flush();
    t.ok('古い switchId の知らせは捨てる', commandsOf(conn).length === 2);
    heard?.({ detail: { workspaceId: 'beta', lastSessionId: null, switchId: 6 } });
    await h.flush();
    t.ok('新しい switchId なら取り直す', commandsOf(conn).length === 3 && idsOf(h.published.get('studio')) === 'w2');
    heard?.({ detail: { workspaceId: 'gamma', lastSessionId: null } });
    await h.flush();
    t.ok('switchId の無い知らせは番号で捨てない（毎回取り直す）', commandsOf(conn).length === 4 && idsOf(h.published.get('studio')) === 'w3');
  }

  // ---- 後始末
  {
    const h = harness({ hosts: [LOCAL, STUDIO] });
    h.lists.onShown();
    t.ok('最初の描画の後に回した取得が待っている', h.queue.length === 1);
    h.lists.dispose();
    t.ok('dispose で、最初の描画の後に回した取得を止める', h.queue.length === 0);
    await h.flush();
    t.ok('止めた取得は走らない', h.opened.length === 0);
  }
  {
    const h = harness({ hosts: [LOCAL, STUDIO] });
    await h.lists.refresh({ force: true });
    const conn = h.connections.studio;
    h.lists.dispose();
    t.ok('dispose で口の聞き手を外し、何も残さない', conn.listenerCount() === 0 && h.lists.size === 0);
    const sent = conn.calls.length;
    h.lists.onShown();
    await h.flush();
    await h.lists.refresh({ force: true });
    t.ok('dispose の後は送らない', conn.calls.length === sent);
    h.listeners.get(SWITCHED)?.({ detail: { workspaceId: 'acme', lastSessionId: null } });
    await h.flush();
    t.ok('dispose の後は、切り替えの知らせでも送らない', conn.calls.length === sent && h.queue.length === 0);
  }
}
