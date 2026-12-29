import { setTimeout as wait } from 'node:timers/promises';
import { sampleRow } from '../../relay/rows/conformance.mjs';
import { createRowList } from '../../web/row-list.mjs';

export const name = 'row-list';
export const title = '複数の読み元の一覧・続き・差分・読み直し・控え・既読';

function row(hostId, activityAt, id = String(activityAt)) {
  const { hash, ...fields } = sampleRow(id, { activityAt });
  return { ...fields, hostId };
}

function source(key, count = 1, top = count) {
  const rows = Array.from({ length: count }, (_, i) => row(key, top - i));
  const hosts = [{ hostId: key, name: key, online: true, seenAt: null }];
  return {
    key, rows, hosts, pages: [], queries: [], reads: [],
    watch(signal) {
      this.signal = signal;
      return () => { this.stopped = true; };
    },
    list({ cursor, limit }) {
      this.pages.push({ cursor, limit });
      const start = cursor ? rows.filter(r => r.activityAt > cursor[0] || (r.activityAt === cursor[0] &&
        (r.hostId > cursor[1] || (r.hostId === cursor[1] && r.id >= cursor[2])))).length : 0;
      const page = rows.slice(start, start + limit);
      const last = page.at(-1);
      const next = start + limit < rows.length ? [last.activityAt, last.hostId, last.id] : null;
      return { epoch: 'e', seq: 1, rows: page, hosts, next, olderThan: null };
    },
    changes(query) {
      this.queries.push(query);
      return { epoch: 'e', seq: query.since + 1, rows: [], removed: [], hosts, ...this.delta?.() };
    },
    read(batch) { this.reads.push(...batch); },
  };
}

const owner = id => id;
const noop = () => {};
const tick = () => wait(8);

export default async function (t) {
  {
    const a = source('a', 1549), b = source('b');
    b.rows.unshift(row('a', 2000));
    b.hosts.push(a.hosts[0]);
    const gate = Promise.withResolvers(), pending = Promise.withResolvers(), done = Promise.withResolvers();
    const page = a.list.bind(a);
    a.list = async q => {
      const result = page(q);
      if (a.pages.length === 2) { pending.resolve(); await gate.promise; }
      return result;
    };
    const events = [];
    const list = createRowList({ sources: [a, b], owner, onChange(s) {
      events.push(s);
      if (s.complete) done.resolve();
    } });
    await pending.promise;
    const first = events.at(-1);
    t.ok('先頭40行と他の読み元をすぐ出す。担当外は除く', first.ready && !first.complete &&
      first.rows.length === 41 && first.rows[0].activityAt === 1549 && first.hosts.length === 2);
    a.delta = () => ({ removed: [row('a', 1509)], rows: [row('a', 1600, '1508'), row('a', 0, '1549')] });
    b.delta = () => ({ rows: [row('a', 2000)], removed: [row('a', 1548)] });
    a.signal();
    b.signal();
    await tick();
    t.ok('続きの取得中も古い位置に動いた行を出し、変更をまとめて知らせる',
      events.length === 2 && events[1].rows.at(-1).activityAt === 0 && events[1].rows[0].activityAt === 1600);
    gate.resolve();
    await done.promise;
    const { rows } = list.snapshot();
    t.ok('40行の後は倍ずつ増やし、最後まで自動取得', a.pages.map(p => p.limit).join() === '40,80,160,320,640,1000' &&
      a.pages[1].cursor.join() === '1510,a,1510' && rows.some(r => r.id === '1' && r.hostId === 'a'));
    t.ok('古いページで削除・更新が戻らず重複もしない', rows.length === 1549 && !rows.some(r => r.id === '1509') &&
      rows.filter(r => r.id === '1508').length === 1 && rows[0].activityAt === 1600 && rows.at(-1).activityAt === 0);
    list.stop();
  }
  {
    const a = source('a', 2), b = source('b', 2);
    a.rows[1] = row('a', 2, 'z');
    const list = createRowList({ sources: [a, b], owner, onChange: noop });
    await tick();
    t.ok('同時刻ならホスト、行の順に降順', list.snapshot().rows.map(r => r.hostId + r.id).join() === 'b2,az,a2,b1');
    const gate = Promise.withResolvers();
    a.changes = () => gate.promise;
    a.signal();
    const other = source('a', 1, 9);
    list.setSources([other, b]);
    await tick();
    gate.resolve({ epoch: 'e', seq: 100, rows: [row('a', 999)], removed: [] });
    await tick();
    t.ok('同じ鍵の読み元は差し替えず、待っていた changes をそのまま反映する', !a.stopped && other.pages.length === 0 && list.snapshot().rows[0].activityAt === 999);
    const late = Promise.withResolvers();
    b.changes = () => late.promise;
    b.signal();
    list.setSources([other]);
    late.resolve({ reset: true });
    await tick();
    t.ok('外した後の reset も捨てる', b.stopped && b.pages.length === 1 && list.snapshot().rows.length === 3);
    list.stop();
  }
  {
    const a = source('a');
    const list = createRowList({ sources: [a], owner, onChange: noop });
    await tick();
    const gate = Promise.withResolvers();
    const query = a.changes.bind(a);
    a.changes = async q => {
      const reply = query(q);
      await gate.promise;
      return reply;
    };
    a.delta = () => ({ rows: [row('a', 3, '1')] });
    a.signal();
    a.delta = () => ({ rows: [row('a', 4, '1')], hosts: [{ ...a.hosts[0], online: false }] });
    a.signal();
    a.signal();
    t.ok('古い返事を待つ間は次の問い合わせを重ねない', a.queries.length === 2);
    gate.resolve();
    await tick();
    t.ok('待っていた合図をまとめて直前の続きから聞く', a.queries.map(q => q.since).join() === '1,2,3' &&
      list.snapshot().rows[0].activityAt === 4 && !list.snapshot().hosts[0].online);
    a.delta = () => ({ seq: 2, rows: [row('a', 2, '1')] });
    a.signal();
    await tick();
    t.ok('古い番号の返事で行やホストを巻き戻さない', list.snapshot().rows[0].activityAt === 4 &&
      !list.snapshot().hosts[0].online);
    list.stop();
  }
  {
    const a = source('a', 100);
    const events = [];
    const loaded = Promise.withResolvers();
    const list = createRowList({ sources: [a], owner, onChange(s) {
      events.push(s);
      if (s.complete) loaded.resolve();
    } });
    await loaded.promise;
    const before = events.length;
    const gate = Promise.withResolvers();
    const page = a.list.bind(a);
    a.list = async q => {
      if (q.cursor) await gate.promise;
      return page(q);
    };
    a.rows[0] = row('a', 101, '100');
    a.rows.push(row('a', 0));
    a.delta = () => ({ reset: true });
    a.signal();
    await tick();
    a.delta = () => ({ rows: [row('a', 102, '100')] });
    a.signal();
    t.ok('読み直しの2ページ目を待つ間も元の100行を維持', list.snapshot().rows.length === 100 &&
      list.snapshot().rows[0].activityAt === 100 && events.length === before);
    gate.resolve();
    await tick();
    t.ok('読み直し中の合図を先頭ページの seq から反映して1回で差し替え',
      a.queries.at(-1).since === 1 && events.length === before + 1 && events.at(-1).rows.length === 101 &&
      events.at(-1).rows[0].activityAt === 102);
    const read = { hostId: 'a', id: '100', readAt: 30 };
    list.read([read, { ...read, readAt: 20 }]);
    t.ok('既読を即時反映', list.snapshot().rows[0].readAt === 30);
    a.signal();
    await tick();
    t.ok('既読を送信し、古い既読の差分では戻さない', a.reads.length === 1 && a.reads[0].readAt === 30 &&
      list.snapshot().rows[0].readAt === 30);
    list.stop();
  }
  {
    const a = source('a', 41, 100), b = source('b', 100), c = source('c', 1, 150), d = source('d');
    d.list = () => { throw { code: 'NO_STORAGE' }; };
    const list = createRowList({ sources: [a, b, c, d], owner, onChange: noop });
    await tick();
    let attempts = 0;
    c.delta = () => { if (++attempts === 1) throw new Error(); return { rows: [row('c', 200, '150')] }; };
    c.signal();
    await tick();
    t.ok('失敗と保存先なしを区別し、空の一覧や再試行の連打を避ける',
      list.snapshot().errors.get('d') === 'NO_STORAGE' && list.snapshot().errors.get('c') === 'FAILED' &&
      list.snapshot().ready && !list.snapshot().complete && list.snapshot().rows[0].activityAt === 150 && attempts === 1);
    await wait(1100);
    t.ok('初回失敗も応答済みとし、間隔をあけて再試行',
      attempts === 2 && list.snapshot().rows.length === 142 && list.snapshot().rows[0].activityAt === 200 &&
      !list.snapshot().errors.has('c'));
    attempts = 0;
    c.signal();
    await tick();
    c.signal();
    await tick();
    t.ok('試し直しを待っている間に、つながった合図が来たらすぐ読む', attempts === 2 && !list.snapshot().errors.has('c'));
    list.stop();
  }
  {
    const page = new EventTarget(), doc = new EventTarget();
    const previous = { window: globalThis.window, document: globalThis.document };
    Object.assign(globalThis, { window: page, document: doc });
    try {
      const a = source('a'), writes = [];
      const storage = { get: () => writes.at(-1), set: v => writes.push(structuredClone(v)) };
      const options = { storage, cacheKey: 'one', owner, onChange: noop };
      const list = createRowList({ ...options, sources: [a] });
      await tick();
      doc.visibilityState = 'visible';
      doc.dispatchEvent(new Event('visibilitychange'));
      t.ok('表示中は保存を待つ', writes.length === 0);
      doc.visibilityState = 'hidden';
      doc.dispatchEvent(new Event('visibilitychange'));
      t.ok('裏に回った時点で控えを残す', writes.length === 1);
      a.delta = () => ({ rows: [row('a', 2)] });
      a.signal();
      await tick();
      page.dispatchEvent(new Event('pagehide'));
      const offline = source('a');
      offline.watch = () => { throw new Error('offline'); };
      const reopened = createRowList({ ...options, sources: [offline] });
      t.ok('追加直後に開き直しても切断中の一覧に新しい行が出る', reopened.snapshot().rows[0]?.id === '2');
      list.stop();
      t.ok('保存済みなら停止時に重ねて書かない', writes.length === 2);
      reopened.stop();
    } finally {
      Object.assign(globalThis, previous);
    }
  }
  {
    let saved;
    const storage = { get: () => saved, set: v => { saved = structuredClone(v); }, remove: () => { saved = null; } };
    const a = source('a', 250);
    const options = { storage, cacheKey: 'one', sources: [a], owner, onChange: noop };
    let done = Promise.withResolvers();
    options.onChange = s => { if (s.complete) done.resolve(); };
    const list = createRowList(options);
    await done.promise;
    t.ok('ページや差分のたびには保存しない', !saved);
    list.stop();
    const b = source('a', 250);
    b.delta = () => ({ rows: [row('a', 300, '250')] });
    done = Promise.withResolvers();
    const restored = createRowList({ ...options, sources: [b] });
    t.ok('控えの先頭200行とホスト名を同期で返す', restored.snapshot().rows.length === 200 &&
      restored.snapshot().hosts[0].name === 'a' && restored.snapshot().rows[0].activityAt === 250);
    await done.promise;
    t.ok('控えの差分から追いつき、残りも自動取得', b.queries[0].epoch === 'e' && b.queries[0].since === 2 &&
      b.pages[0].cursor[0] === 51 && restored.snapshot().rows[0].activityAt === 300 &&
      restored.snapshot().complete && restored.snapshot().rows.length === 250);
    restored.stop();
    saved = { cacheKey: 'one', get parts() { throw new Error(); } };
    const changed = createRowList({ ...options, cacheKey: 'two' });
    t.ok('鍵が違うと中身を読まずに消す', saved === null && !changed.snapshot().rows.length);
    changed.stop();
  }

  {
    const a = source('a');
    a.list = () => { throw { code: 'UPDATE_REQUIRED' }; };
    const list = createRowList({ sources: [a], owner, onChange: noop });
    await wait(1100);
    const pages = a.pages.length;
    t.ok('古い版のホストは UPDATE_REQUIRED のまま画面へ渡し、試し直さない',
      list.snapshot().errors.get('a') === 'UPDATE_REQUIRED' && pages === 0);
    const other = source('a', 3);
    list.setSources([other]);
    await tick();
    t.ok('同じ鍵なら前の読み元を使い続ける',
      list.snapshot().errors.get('a') === 'UPDATE_REQUIRED' && other.pages.length === 0);
    a.list = other.list.bind(other);
    a.signal();
    await tick();
    t.ok('ホストを更新してつなぎ直した合図で読み直す', !list.snapshot().errors.has('a') && list.snapshot().rows.length === 3);
    list.stop();
  }
  {
    const a = source('a', 2);
    const stoppedPage = a.list.bind(a);
    a.list = query => ({ ...stoppedPage(query), epoch: 'stopped', seq: 0, next: null });
    a.changes = () => { throw Object.assign(new Error('unsupported'), { code: 'FAILED' }); };
    const list = createRowList({ sources: [a], owner, onChange: noop });
    await tick();
    t.ok('止まっているクラウドの静止した一覧は失敗にせず、changes を聞かない',
      list.snapshot().complete && !list.snapshot().errors.has('a') && list.snapshot().rows.length === 2 && a.queries.length === 0);
    a.signal();
    await tick();
    t.ok('つながった合図では読み直す（静止した一覧のまま差分を聞かない）', a.pages.length >= 2);
    list.stop();
  }
}
