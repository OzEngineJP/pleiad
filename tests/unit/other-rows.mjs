// ほかのホストの行（web/rows/other-rows.mjs）: 1 台のホストを 1 つの読み元からだけ読むこと・つながっているか・端末の控え・先に見せる変更。
// 読み元は偽の保存先とホストの口。本物の中継・ホストとの組は rows-sources と host-rows が見る。LLM は使わない。
import { setTimeout as wait } from 'node:timers/promises';
import { sampleRow } from '../../relay/rows/conformance.mjs';
import { setOwnHostSource } from '../../web/host-ref.mjs';
import { createSessionListSync } from '../../web/session-list-sync.mjs';
import { createOtherRows } from '../../web/rows/other-rows.mjs';
import { createNoticeCarry } from '../../web/rows/notice-carry.mjs';
import { createHostMemory } from '../../web/plus-host-memory.mjs';

export const name = 'other-rows';
export const title = 'ほかのホストの行: 読み元は 1 台に 1 つ・個人は保存先と未送信の Plus クラウド・組織はホストから・オフライン・控えとログアウト・題の先見せ';

const [OWN, A, B, C] = ['a', 'b', 'c', 'd'].map(c => c.repeat(26));
const tick = () => wait(15);

function row(hostId, id, fields = {}) {
  const { hash, ...rest } = sampleRow(id, { kind: 'chat', channelId: null, title: id, activityAt: 100, ...fields });
  return { ...rest, hostId };
}

/** 行の置き場。保存先とホストの両方の代わりに使う */
function shelf(rows, online = {}) {
  const listeners = new Set();
  const it = {
    rows, online, reads: [], lists: 0, seq: 1, fail: null,
    hosts: () => Object.entries(it.online).map(([hostId, on]) => ({ hostId, online: on, seenAt: null })),
    async list({ limit, cursor }) {
      it.lists++;
      if (it.gate) await it.gate;
      if (it.fail) throw Object.assign(new Error(it.fail), { code: it.fail });
      const at = cursor ? it.rows.findIndex(r => r.id === cursor[2]) + 1 : 0, page = it.rows.slice(at, at + limit), last = page.at(-1);
      return { epoch: it.epoch ?? 'e', seq: it.seq, rows: page, hosts: it.hosts(), next: at + limit < it.rows.length ? [last.activityAt, last.hostId, last.id] : null, olderThan: it.olderThan ?? null };
    },
    async changes({ since }) {
      if (it.fail) throw Object.assign(new Error(it.fail), { code: it.fail });
      return { epoch: 'e', seq: it.seq, rows: since < it.seq ? it.rows : [], removed: [], hosts: it.hosts() };
    },
    async read(reads) { it.reads.push(...reads); },
    watch(onChange) { listeners.add(onChange); return () => listeners.delete(onChange); },
    signal() { it.seq++; for (const listener of listeners) listener(); },
    watched: () => listeners.size,
  };
  return it;
}

/** ホストの口（web/host-connection.mjs）の代わり */
function link(rows, { state = 'ready', cloud = false } = {}) {
  const at = shelf(rows), states = new Set(), frames = new Set();
  return Object.assign(at, {
    state, cloud, calls: [],
    async command(_, { op, args, workspaceId }) {
      at.calls.push([op, workspaceId]);
      if (at.state !== 'ready' && !(at.state === 'cloud-stopped' && op === 'rows.list')) throw new Error('offline');
      if (at.old) throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
      const name = op.slice(5);
      return name === 'watch' ? {} : name === 'read' ? at.read(args.reads) : at[name](args);
    },
    subscribe(listener) { frames.add(listener); return () => frames.delete(listener); },
    onState(listener) { states.add(listener); return () => states.delete(listener); },
    become(next) { at.state = next; for (const listener of states) listener(next); },
    changed(type = 'rowsChanged') { at.seq++; for (const listener of frames) listener({ kind: 'event', event: { type } }); },
    emit(event) { for (const listener of frames) listener({ kind: 'event', event }); },
  });
}

function openSide({ stores = [], links = {}, workspace = null, homes = [], disk = new Map(), options } = {}) {
  const env = { stores, links, workspace, homes, disk };
  env.other = createOtherRows({
    ...options,
    stores: async () => env.unknown ? null : env.failing ? Promise.reject(new Error('ipc')) : env.stores.map(([key, s]) => ({ key, target: key, plus: key === 'plus', list: s.list, changes: s.changes, read: s.read, watch: s.watch })),
    hosts: () => [{ id: OWN, state: 'ready', askable: true }, ...Object.entries(env.links).map(([id, c]) => ({ id, state: c.state, askable: c.state === 'ready' }))],
    connectionOf: id => env.links[id],
    workspaceId: () => env.workspace, workspaceReady: async () => {},
    isHome: (hostId, channelId) => env.homes.includes(channelId),
    onChange() {},
    storage: { getItem: k => disk.get(k) ?? null, setItem: (k, v) => disk.set(k, v), removeItem: k => disk.delete(k) },
  });
  env.titles = () => env.other.view().rows.map(r => r.title).join();
  return env;
}

const sorted = titles => titles.split(',').sort().join();

export default async function (t) {
  setOwnHostSource(() => OWN);
  {
    const conn = link([]), calls = [], prepared = [];
    let visible = false, current = 'open';
    conn.command = async (cmd, args) => {
      calls.push({ cmd, args });
      if (calls.length === 1) throw new Error('retry');
      return { full: true, seq: String(calls.length), rows: [{ id: 'open', cwd: '/demo' }],
        next: calls.length === 6 ? 'next-page' : null };
    };
    const { other } = openSide({ stores: [['server:s', shelf([row(A, 'open')])]], links: { [A]: conn },
      options: { visible: () => visible, createList: createSessionListSync, prepare: id => prepared.push(id),
        keep: id => id === A && current ? [current] : [] } });
    await other.sync();
    await tick();
    t.ok('一覧を閉じている間は小さい一覧だけを読み、エージェントは読まない', calls.length === 1 && calls[0].cmd === 'listSessions'
      && calls[0].args.recentOnly && calls[0].args.window === 1 && calls[0].args.keep.join() === 'open' && !prepared.length);
    await other.hostRows.ensure(A);
    t.ok('失敗した読みは、次の通知を待たずに読み直す', calls.length === 2 && calls[1].args.recentOnly && other.detail(A, 'open')?.cwd === '/demo');
    await other.hostRows.ensure(A, []);
    t.ok('読めていれば読み直さない', calls.length === 2);
    visible = true;
    other.show();
    await tick();
    t.ok('表示時に一覧用の行と開いた家族を頼む', calls.length === 3 && calls[2].args.listed && !calls[2].args.recentOnly
      && calls[2].args.window === 500 && calls[2].args.keep.join() === 'open' && prepared[0] === A);
    for (let i = 0; i < 20; i++) conn.changed('sessionsChanged');
    await wait(300);
    t.ok('連続した更新を差分 1 回にまとめる', calls.length === 4 && calls[3].args.since === '3');
    visible = false;
    conn.changed('sessionsChanged');
    await wait(300);
    t.ok('非表示中の通知も、差分で読む', calls.length === 5 && calls[4].args.since === '4');
    visible = true;
    other.show();
    await tick();
    t.ok('読んである一覧は、再表示では読み直さない', calls.length === 5);
    current = null;
    other.show();
    t.ok('開いた会話が別のホストへ移れば家族を外す', calls.length === 6 && !calls[5].args.keep.length);
    await tick();
    t.ok('詳細の続きがある', other.hasOlder());
    await other.more();
    t.ok('次の位置を指定して読み足す', calls[6]?.args.cursor === 'next-page' && !other.hasOlder());
    await other.hostRows.ensure(A, ['open']);
    t.ok('行がもうある会話を開く時は読まない', calls.length === 7);
    await other.hostRows.ensure(A, ['outside']);
    t.ok('範囲の外の会話は、keep に足して 1 回読む', calls.length === 8 && calls[7].args.keep.includes('outside'));
    await other.hostRows.ensure(A, ['outside']);
    t.ok('返事に無かった会話は、繰り返し読まない', calls.length === 8);
    t.ok('初回・再試行・差分・再表示・読み足しに上限がある', calls.every(({ args }) =>
      args.paged && args.listed && Number.isInteger(args.window) && args.window > 0));
    other.dispose();
  }
  {
    // 行を引く口: 知らせの反映と、切れた時
    const conn = link([], { state: 'offline' }), calls = [], told = [];
    conn.ready = { startedAt: 500 };
    conn.command = async (cmd, args) => {
      calls.push(args);
      return { full: true, seq: String(calls.length), rows: [{ id: 'a', title: '前', interrupted: { reason: 'update', at: 10 } },
        { id: 'kid', delegation: { parentSessionId: 'a', taskId: 't1' } }] };
    };
    const { other } = openSide({ links: { [A]: conn }, options: { visible: () => false, createList: createSessionListSync } });
    const rows = other.hostRows;
    rows.subscribe(hostId => told.push(hostId));
    await other.sync();
    await rows.ensure(A, ['a']);
    t.ok('つながっていないホストには聞かない（開くだけでは起こさない）', !calls.length && !rows.loaded().length);
    conn.state = 'ready';
    await rows.ensure(A, ['a']);
    t.ok('保存先の読み元が無くても、そのホストの行を読む', calls.length === 1 && rows.find(A, 'a')?.title === '前' && told.includes(A));
    t.ok('委譲の親子と起動時刻を持つ', rows.rows(A).find(r => r.id === 'kid')?.delegation.parentSessionId === 'a'
      && rows.loaded()[0].hostId === A && rows.loaded()[0].startedAt === 500);
    conn.emit({ type: 'turnEnd', sessionId: 'a', interrupted: null });
    t.ok('ターンの終わりで中断の記録を直す', rows.find(A, 'a').interrupted === null);
    conn.emit({ type: 'turnEnd', sessionId: 'a', interrupted: { reason: 'restart', at: 20 } });
    conn.emit({ type: 'running', turns: [{ sessionId: 'a' }] });
    t.ok('走り出した会話は中断ではない', rows.find(A, 'a').interrupted === null);
    conn.emit({ type: 'title', sessionId: 'a', title: '後' });
    conn.emit({ type: 'sessionsChanged', sessionId: 'b', session: { id: 'b', title: '子' } });
    t.ok('題と、増えた会話は、読み直しを待たずに足す', rows.find(A, 'a').title === '後' && rows.find(A, 'b')?.title === '子');
    conn.state = 'connecting';
    rows.disconnected(A);
    t.ok('切れたホストの行は持たない', !rows.rows(A).length && !rows.loaded().length);
    const before = calls.length;
    conn.state = 'ready';
    rows.connected();
    await tick();
    t.ok('つなぎ直すと、差分の印を持たずに小さい一覧から読む', calls.length === before + 1 && calls.at(-1).recentOnly && !calls.at(-1).since);
    other.dispose();
  }
  {
    const store = shelf([row(A, 'new')]);
    store.olderThan = 50;
    const links = { [A]: link([row(A, 'new'), row(A, 'old', { activityAt: 30 })]), [B]: link([], { state: 'cloud-stopped' }) };
    const side = openSide({ stores: [['server:s', store]], links });
    await side.other.sync();
    await tick();
    t.ok('保存先の上限で外れた行は末尾で読む', side.other.hasOlder?.() && side.titles() === 'new');
    await side.other.more?.();
    t.ok('つながったホストの古い行を重複なく補い、停止中のクラウドには聞かない', side.titles() === 'new,old' && !links[B].calls.length);
    side.other.dispose();
  }
  {
    // 止まっている間に開いた口は、ホストが戻っても自分ではつなぎ直さない。保存先がオンラインと言った時に張り直す
    const store = shelf([row(A, '別1')], { [A]: false });
    const retried = [];
    const side = openSide({ stores: [['server:s', store]], links: { [A]: Object.assign(link([], { state: 'offline' }), { retry: () => retried.push(A) }) } });
    await side.other.sync();
    await tick();
    t.ok('ホストが止まっている間は、口を張り直さない', !retried.length);
    store.online[A] = true;
    store.signal();
    await tick();
    t.ok('保存先がオンラインと言い出したら、止まっていた口を張り直す', retried.length === 1, String(retried.length));
    store.signal();
    await tick();
    t.ok('オンラインのままの知らせでは繰り返さない', retried.length === 1, String(retried.length));
    side.other.dispose();
  }
  {
    const store = shelf([row(OWN, '手元'), row(A, '別1'), row(B, '別2')]);
    let release;
    store.gate = new Promise(resolve => { release = resolve; });
    const side = openSide({ stores: [['server:s', store]], links: { [A]: link([]), [B]: link([]) } });
    await side.other.sync();
    t.ok('一覧を読み終わる前は不明', side.other.countOthers('server:s') === null);
    release();
    await tick();
    t.ok('一覧にある別ホストだけを数える', side.other.countOthers('server:s') === 2 && store.lists === 1);
    t.ok('保存先が違えば不明', side.other.countOthers('server:t') === null);
    side.stores = [['server:t', shelf([])]];
    await side.other.sync();
    await tick();
    t.ok('読み終えて空なら 0', side.other.countOthers('server:t') === 0);
  }
  // 自分のホストの ID が無い画面（web/host-ref.mjs の hasNoOwnHost）
  {
    let ownless = false, own = '';
    setOwnHostSource(() => own, () => ownless);
    const store = shelf([row(A, 'A1')], { [A]: true });
    const side = openSide({ stores: [['plus', store]], links: { [A]: link([]) } });
    await side.other.sync();
    await tick();
    t.ok('自分の ID がまだ分からない間は、行を読まない', store.lists === 0 && !side.titles(), side.titles());
    ownless = true;
    await side.other.sync();
    await tick();
    t.ok('自分のホストが無い画面は、ID を待たずに PC の行を出す', side.titles() === 'A1', side.titles());
    ownless = false; own = OWN;
    store.rows = [row(A, 'A1'), row(OWN, '起こしたホストの行')];
    store.signal();
    await side.other.sync();
    await tick();
    t.ok('後で自分のホストが決まったら、その行はここに出さず、PC の行は残る', side.titles() === 'A1', side.titles());
    side.other.dispose();
    setOwnHostSource(() => OWN);
  }
  {
    const store = shelf([row(OWN, '手元'), row(A, 'A1')], { [OWN]: true, [A]: true, [B]: true });
    const side = openSide({ stores: [['s', store]], links: { [A]: link([row(A, '直接')]), [B]: link([row(B, 'B1')]) } });
    await side.other.sync();
    await tick();
    t.ok('保存先に無い行は直接読まない。手元の行は入れない', side.titles() === 'A1' && !side.links[A].calls.length && !side.links[B].calls.length, side.titles());
    t.ok('変わらない間は同じ物を返す', side.other.view() === side.other.view());

    store.rows = [...store.rows, row(B, 'B1', { title: '保存先のB1' })];
    store.signal();
    await tick();
    t.ok('保存先に行が届いたら保存先へ替わり、二重に出ない', sorted(side.titles()) === 'A1,保存先のB1' && side.links[B].watched() === 0, side.titles());

    side.links[A].become('offline');
    store.online[A] = false;
    store.signal();
    await tick();
    const { offline, rows } = side.other.view();
    t.ok('PC が切れても行は残り、オフラインと分かる', offline.has(A) && !offline.has(B) && side.other.offline(A) && rows.length === 2);

    const wrote = side.other.readOffline(A, [['A1', 5000]]);
    await tick();
    t.ok('止まっている PC の既読は保存先へ書き、手元の行も進む', wrote && store.reads.length === 1 && store.reads[0].id === 'A1' && side.other.find(A, 'A1').readAt === 5000);
    t.ok('つながっている PC の既読は、ここでは書かない', !side.other.readOffline(B, [['B1', 5000]]) && !side.other.find(B, 'B1').readAt);
    delete side.links[A];
    t.ok('一覧に無くなったホストの行は出さない', side.titles() === '保存先のB1', side.titles());
    side.other.dispose();
  }
  {
    const store = shelf([], { [A]: true });
    store.fail = 'NO_STORAGE';
    const side = openSide({ stores: [['s', store]], links: { [A]: link([row(A, 'A1')]), [B]: link([row(B, 'B1')], { state: 'offline' }) } });
    await side.other.sync();
    await tick();
    t.ok('保存先の無い中継は、つながっていても個人の一覧に入れない', !side.titles() && !side.links[A].calls.length && !side.links[B].calls.length);
    side.workspace = 'org';
    await side.other.sync();
    await tick();
    side.links[A].rows = [row(A, 'A1', { title: '変えた題', activityAt: 200 })];
    side.links[A].changed();
    await tick();
    t.ok('ホストの行が変わったらすぐ出る', side.titles() === '変えた題', side.titles());
    side.links[A] = link([row(A, 'A2')]);
    await side.other.sync();
    await tick();
    t.ok('口が作り直されたら、新しい口から読み直す', side.titles() === 'A2', side.titles());
    side.links[B].old = true;
    side.links[B].become('ready');
    await side.other.sync();
    await tick();
    t.ok('古い版のホストは、更新が必要と分かる', side.other.view().outdated.has(B) && !side.other.view().outdated.has(A));
    side.links[B].old = false;
    side.links[B].become('offline');
    side.links[B].become('ready');
    await tick();
    t.ok('ホストを更新してつなぎ直したら読める', side.titles().includes('B1') && !side.other.view().outdated.size, side.titles());
    side.other.dispose();
  }
  {
    const cloud = link([row(C, '直接')], { cloud: true });
    const store = shelf([]);
    const side = openSide({ links: { [C]: cloud, [B]: link([row(B, 'PC')]) } });
    await side.other.sync();
    await tick();
    t.ok('この PC が保存先ならクラウドも別の PC も読まない', !side.titles() && !cloud.calls.length && !side.links[B].calls.length);
    side.stores = [['plus', store]];
    await side.other.sync();
    await tick();
    t.ok('Plus に未送信の起動中のクラウドだけを直接読む', side.titles() === '直接' && !side.links[B].calls.length);
    store.rows = [row(C, '保存先')];
    store.signal();
    await tick();
    t.ok('Plus に行が届いたらクラウドからの読み取りを外す', side.titles() === '保存先', side.titles());
    side.other.dispose();
  }
  {
    const cloud = link([row(C, '直接')], { cloud: true });
    const store = shelf([...Array.from({ length: 40 }, (_, i) => row(A, String(i))), row(C, '最後')]);
    const side = openSide({ stores: [['plus', store]], links: { [C]: cloud } });
    await side.other.sync();
    await tick();
    t.ok('次のページにクラウドの行があれば直接読まない', !cloud.calls.length && side.titles() === '最後', side.titles());
    side.other.dispose();
  }
  {
    const store = shelf([row(A, '個人のA')], { [A]: true, [C]: false });
    const cloud = link([row(C, 'クラウド')], { state: 'cloud-stopped', cloud: true });
    cloud.epoch = 'stopped';
    const gate = Promise.withResolvers();
    store.gate = gate.promise;
    const side = openSide({ stores: [['s', store]], links: { [A]: link([row(A, '組織のA')]), [C]: cloud } });
    await side.other.sync();
    await tick();
    t.ok('個人のクラウドも保存先を待つ', !side.titles() && !cloud.calls.length && side.other.offline(C) && side.links[A].lists === 0, side.titles());
    gate.resolve();
    await tick();
    t.ok('保存先の行が加わる', side.titles() === '個人のA', side.titles());
    side.stores = [['plus', store]];
    await side.other.sync();
    await tick();
    t.ok('Plus に未送信の停止中のクラウドは起こさずに読む', sorted(side.titles()) === sorted('クラウド,個人のA') &&
      side.other.offline(C) && cloud.calls.length === 1 && cloud.calls[0][0] === 'rows.list');
    t.ok('保存先に行の無いクラウドの既読は、保存先へ書かない', !side.other.readOffline(C, [['クラウド', 5000]]) && !store.reads.length);
    side.workspace = 'org';
    t.ok('ワークスペースを替えた瞬間から、個人の行を出さない', side.other.view().rows.length === 0);
    await side.other.sync();
    await tick();
    t.ok('組織の一覧から個人の解除件数は分からない', side.other.countHost(A) === null);
    t.ok('組織ではどのホストからも直接、その組織の行を読む', sorted(side.titles()) === sorted('クラウド,組織のA') &&
      side.links[A].calls.every(([, workspace]) => workspace === 'org') && store.watched() === 0, side.titles());
    side.other.dispose();
  }
  {
    const store = shelf([row(C, '送った行', { state: 'waiting' })], { [C]: false });
    const cloud = link([row(C, '送った行', { title: '止まった時の読み取り' })], { state: 'cloud-stopped', cloud: true });
    const side = openSide({ stores: [['plus', store]], links: { [C]: cloud } });
    await side.other.sync();
    await tick();
    t.ok('行を送った個人のクラウドは、保存先から 1 行だけ出し、止まったクラウドは読まない',
      side.titles() === '送った行' && cloud.calls.length === 0 && side.other.offline(C) && side.other.view().rows[0].state === 'waiting', side.titles());
    t.ok('止まったクラウドの既読は、PC と同じく保存先へ書く', side.other.readOffline(C, [['送った行', 5000]]) && store.reads[0]?.id === '送った行');
    cloud.become('ready');
    store.online[C] = true;
    store.signal();
    await side.other.sync();
    await tick();
    t.ok('起きた後も保存先から読む', !side.other.offline(C) && cloud.lists === 0 && side.titles() === '送った行', side.titles());
    side.other.dispose();
  }
  {
    const sent = [], states = { [OWN]: 'ready', [A]: 'ready', [B]: 'cloud-stopped', [C]: 'ready' };
    let shown = [], workspace = null;
    const carry = createNoticeCarry({
      hosts: () => Object.entries(states).map(([id, state]) => ({ id, state })),
      connectionOf: id => ({ cloud: id !== A, request: async (op, args) => {
        if (op === 'remote.status') return { rowsNotice: { destinations: ['user-1'] } };
        sent.push([id, op, args.key, args.value.join()]);
      } }),
      workspaceId: () => workspace, shown: async () => shown,
    });
    shown = ['relay'];
    await carry();
    t.ok('自分のホストに Plus の案内の記録が無ければ、何も書かない', sent.length === 0, JSON.stringify(sent));
    shown = ['relay', 'previous'];
    await carry();
    t.ok('別のアカウントの記録は渡さない', sent.length === 0);
    shown = ['relay', 'previous', 'user-1'];
    workspace = 'org';
    await carry();
    t.ok('組織の画面では書かない', sent.length === 0, JSON.stringify(sent));
    workspace = null;
    await carry();
    await carry();
    t.ok('つながっている個人のクラウドにだけ、Plus の行き先を 1 回書く。PC と止まっているクラウドには書かない',
      JSON.stringify(sent) === JSON.stringify([[C, 'settings.set', 'rowsNoticeShown', 'user-1']]), JSON.stringify(sent));
    states[B] = 'ready';
    await carry();
    t.ok('止まっていたクラウドは、つながった時に書く', sent.length === 2 && sent[1][0] === B, JSON.stringify(sent));
  }
  {
    const thread = row(A, 'root', { kind: 'thread', channelId: 'ch', title: 'スレッド', botIds: ['b1', 'b2'], folder: 'repo', worktree: true });
    const store = shelf([thread, row(A, 'A1', { state: 'working', agent: 'codex', newsAt: 7 })], { [A]: false });
    const first = openSide({ stores: [['s', store]], links: { [A]: link([], { state: 'offline' }) }, homes: ['ch'] });
    await first.other.sync();
    await tick();
    const shown = first.other.view().rows.find(r => r.thread);
    t.ok('スレッドの行は、手元のスレッドの行と同じ形', shown.id === 'thread:ch:root' && shown.thread.threadId === 'root' && shown.bot.botId === 'b2' &&
      shown.cwd === 'repo' && shown.worktree.origin === 'repo');
    const chat = first.other.find(A, 'A1');
    t.ok('会話の行は、手元の会話の行と同じ形', chat.backend === 'codex' && chat.state === 'working' && chat.completedAt === 7 && chat.lastModified === 100 && !chat.thread);
    first.other.dispose();
    t.ok('端末に控えを残す', JSON.parse(first.disk.get('pleiad-rows')).parts[0].rows.length === 2);

    store.fail = 'FAILED';
    const again = openSide({ stores: first.stores, links: first.links, disk: first.disk });
    await again.other.sync();
    t.ok('次の起動は、保存先の返事の前に控えの行を出す', again.titles().split(',').length === 2, again.titles());
    t.ok('一時チャットのスレッドだったことも控えに残る', again.other.view().rows.find(r => r.thread).home === true);
    again.failing = true;
    await again.other.sync();
    t.ok('保存先を聞けなかっただけなら、出ている行も控えも残す', again.titles().split(',').length === 2 && first.disk.has('pleiad-rows'));
    again.failing = false;
    again.unknown = true;
    await again.other.sync();
    t.ok('保存先がまだ分からない間は、行を出さず、控えは残す', !again.other.view().rows.length && first.disk.has('pleiad-rows'));
    again.unknown = false;
    await again.other.sync();
    t.ok('保存先が分かったら、控えの行を出す', again.titles().split(',').length === 2, again.titles());
    again.stores = [];
    await again.other.sync();
    t.ok('ログアウトなどで保存先が変わったら、行も控えも消す', !again.other.view().rows.length && !first.disk.has('pleiad-rows'));
    again.other.dispose();
    const storage = { getItem: k => first.disk.get(k) ?? null, setItem: (k, v) => first.disk.set(k, v), removeItem: k => first.disk.delete(k) };
    storage.setItem('pleiad-rows', '{}');
    createHostMemory({ storage }).clear();
    t.ok('ブラウザー版のログアウトでも控えを消す', !first.disk.has('pleiad-rows'));
  }
  {
    const store = shelf([row(A, 'A1', { title: '前' }),
      row(A, 'post', { kind: 'thread', channelId: 'ch', agent: null, folder: null, newsAt: 90, title: 'ほかの人の投稿' }),
      row(A, 'busy', { kind: 'thread', channelId: 'ch', agent: null, folder: null, newsAt: 90, state: 'working', title: '動作中' }),
      row(A, 'talk', { kind: 'thread', channelId: 'ch', agent: null, folder: null, newsAt: 90, replyCount: 1, title: '返信あり' })], { [A]: true });
    const side = openSide({ stores: [['s', store]], links: { [A]: link([]) } });
    await side.other.sync();
    await tick();
    const threads = side.other.view().rows.filter(r => r.thread);
    t.ok('ほかの人の投稿だけの行は、脇に出さない', sorted(side.titles()) === sorted('前,動作中,返信あり'), side.titles());
    t.ok('脇の未読は、返信のあるスレッドだけに付く', threads.filter(r => r.completedAt > r.readAt).map(r => r.title).join() === '返信あり');
    t.ok('外す件数にはチャットとスレッドを含め、投稿だけの行は除く', side.other.countHost(A) === 3);
    side.other.forgetHost(A);
    t.ok('外した PC の行が一覧とチャンネルから消える', !side.other.view().rows.length && !side.other.channel('ch').some(h => h.rows.length));
    side.other.dispose();
  }
  {
    const store = shelf([row(A, 'A1', { title: '前' })], { [A]: true });
    const side = openSide({ stores: [['s', store]], links: { [A]: link([]) } });
    await side.other.sync();
    await tick();
    const sent = Promise.withResolvers();
    const done = side.other.change(side.other.find(A, 'A1'), { title: '後' }, () => sent.promise);
    t.ok('題の変更は、送っている間から見せる', side.titles() === '後');
    sent.resolve();
    await done;
    t.ok('済んでも、行が届くまでは変えた題のまま', side.titles() === '後');
    store.rows = [row(A, 'A1', { title: '別の端末の題' })];
    store.signal();
    await tick();
    t.ok('行が届いたら、届いた題にする', side.titles() === '別の端末の題', side.titles());
    const error = await side.other.change(side.other.find(A, 'A1'), { title: '断られる題' }, async () => { throw new Error('no'); }).catch(e => e);
    t.ok('断られたら元の題に戻して知らせる', error.message === 'no' && side.titles() === '別の端末の題');
    side.other.dispose();
  }
  {
    // 行はホストから遅れて届く。変えた後に、変える前に出た行が来る
    const store = shelf([row(A, 'A1', { title: '前' })], { [A]: true });
    const side = openSide({ stores: [['s', store]], links: { [A]: link([]) } });
    const shown = () => { const { title, status } = side.other.find(A, 'A1'); return `${title}/${status}`; };
    const change = fields => side.other.change(side.other.find(A, 'A1'), fields, async () => {});
    const arrive = async fields => { store.rows = [row(A, 'A1', fields)]; store.signal(); await tick(); };
    await side.other.sync();
    await tick();
    await change({ title: '後' });
    await change({ status: '1 番' });
    t.ok('続けて別の欄を変えても、先に変えた題を残す', shown() === '後/1 番', shown());
    await arrive({ title: '後', status: null });
    t.ok('題だけが届いた行が来ても、変えた状態を残す', shown() === '後/1 番', shown());
    await change({ status: '2 番' });
    await arrive({ title: '後', status: '1 番' });
    t.ok('1 つ前の状態の行が来ても、最後に変えた状態を残す', shown() === '後/2 番', shown());
    await change({ status: null });
    await arrive({ title: '後', status: '2 番' });
    t.ok('外した状態が、古い行で戻らない', shown() === '後/null', shown());
    const refused = await change({ status: '3 番' }).then(() => side.other.change(side.other.find(A, 'A1'), { status: '4 番' }, async () => { throw new Error('no'); })).catch(e => e);
    t.ok('断られたら、1 つ前の変更に戻す', refused.message === 'no' && shown() === '後/3 番', shown());
    await arrive({ title: '後', status: '別の端末の状態' });
    t.ok('ほかの端末が変えた行は、すぐに出す', shown() === '後/別の端末の状態', shown());
    await change({ status: '5 番' });
    const real = Date.now;
    Date.now = () => real() + 11_000;
    try {
      t.ok('新しい行が届かない間は、変えた状態を残す', shown() === '後/5 番', shown());
      await arrive({ title: '後の後', status: '別の端末の状態' });
      t.ok('ほかの端末が元の状態に戻した行も、しばらくすれば出す', shown() === '後の後/別の端末の状態', shown());
    } finally { Date.now = real; }
    side.other.dispose();
  }
  setOwnHostSource(null);
}
