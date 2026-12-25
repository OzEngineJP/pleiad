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
    const a = source('a', 41, 100), b = source('b', 41, 50);
    b.rows.unshift(row('a', 120));
    b.hosts.push(a.hosts[0]);
    const events = [];
    const list = createRowList({ sources: [a, b], owner, onChange: s => events.push(s) });
    await tick();
    const first = list.snapshot();
    t.ok('最初は各40行だけ。担当外のホストと浅い境より古い行は出さない',
      first.ready && first.hasMore && first.hosts.length === 2 && first.rows.length === 40 &&
      first.rows.every(r => r.hostId === 'a') && a.pages.length === 1 && b.pages[0].limit === 40);
    a.delta = () => ({ removed: [row('a', 99)], rows: [row('a', 60), row('a', 110, '100')] });
    b.delta = () => ({ rows: [row('a', 200)], removed: [row('a', 98)] });
    a.signal();
    b.signal();
    await tick();
    t.ok('置き換え・削除を1回で知らせ、未読範囲の変更は隠す',
      events.length === 2 && events[1].rows.length === 39 && events[1].rows[0].activityAt === 110 &&
      events[1].rows.at(-1).activityAt === 61);
    const gate = Promise.withResolvers();
    const page = a.list.bind(a);
    a.list = async q => { await gate.promise; return page(q); };
    list.next();
    await tick();
    t.ok('先に深い側の続きが返っても浅い境を守る', list.snapshot().rows.length === 39);
    gate.resolve();
    await tick();
    t.ok('next をそのまま返し、古い行も出す', a.pages[1].cursor.join() === '61,a,61' &&
      list.snapshot().rows[39].activityAt === 60 && list.snapshot().rows.length === 80 && list.snapshot().hasMore);
    list.next();
    t.ok('取り込み済みの残りも出せる', list.snapshot().rows.length === 81 && !list.snapshot().hasMore);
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
    t.ok('同じ鍵の読み元に替えた後の古い changes を捨てる', a.stopped && list.snapshot().rows[0].activityAt === 9);
    const late = Promise.withResolvers();
    b.changes = () => late.promise;
    b.signal();
    list.setSources([other]);
    late.resolve({ reset: true });
    await tick();
    t.ok('外した後の reset も捨てる', b.stopped && b.pages.length === 1 && list.snapshot().rows.length === 1);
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
    const list = createRowList({ sources: [a], owner, onChange: s => events.push(s) });
    await tick();
    list.next();
    await tick();
    const gate = Promise.withResolvers();
    const page = a.list.bind(a);
    a.list = async q => {
      if (q.cursor) await gate.promise;
      return page(q);
    };
    a.rows[0] = row('a', 101, '100');
    a.delta = () => ({ reset: true });
    a.signal();
    await tick();
    a.delta = () => ({ rows: [row('a', 102, '100')] });
    a.signal();
    t.ok('読み直しの2ページ目を待つ間も元の80行を維持', list.snapshot().rows.length === 80 &&
      list.snapshot().rows[0].activityAt === 100 && events.length === 2);
    gate.resolve();
    await tick();
    t.ok('読み直し中の合図を先頭ページの seq から反映して1回で差し替え',
      a.queries.at(-1).since === 1 && events.length === 3 && events[2].rows.length === 80 &&
      events[2].rows[0].activityAt === 102);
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
    const gate = Promise.withResolvers();
    d.list = () => { throw { code: 'NO_STORAGE' }; };
    const list = createRowList({ sources: [a, b, c, d], owner, onChange: noop });
    await tick();
    a.list = () => gate.promise;
    let attempts = 0;
    c.delta = () => { if (++attempts === 1) throw new Error(); return { rows: [row('c', 200, '150')] }; };
    c.signal();
    list.next();
    await tick();
    c.signal();
    t.ok('失敗と保存先なしを区別し、空の一覧や再試行の連打を避ける',
      list.snapshot().errors.get('d') === 'NO_STORAGE' && list.snapshot().errors.get('c') === 'FAILED' &&
      !list.snapshot().ready && list.snapshot().rows[0].activityAt === 150 && attempts === 1);
    list.next();
    await wait(1100);
    t.ok('1秒後は遅い側の境を外して他を出し、失敗した側は再試行',
      attempts === 2 && list.snapshot().rows.length === 120 && list.snapshot().rows[0].activityAt === 200 &&
      !list.snapshot().errors.has('c'));
    list.stop();
    gate.resolve();
  }
  {
    let saved;
    const storage = { get: () => saved, set: v => { saved = structuredClone(v); }, remove: () => { saved = null; } };
    const a = source('a', 250);
    const options = { storage, cacheKey: 'one', sources: [a], owner, onChange: noop };
    const mixed = { ...options, sources: [source('a', 40), source('b', 40)] };
    const original = createRowList(mixed);
    await tick();
    original.stop();
    const copy = createRowList(mixed);
    t.ok('複数の読み元の控えを最後の1行まで復元', copy.snapshot().rows.length === 40);
    copy.next();
    await tick();
    t.ok('控え全体の境から重複や抜けなく続ける', copy.snapshot().rows.length === 80);
    copy.stop();
    saved = null;
    const list = createRowList(options);
    for (let i = 0; i < 6; i++) { await tick(); list.next(); }
    await tick();
    list.stop();
    const b = source('a', 250);
    b.delta = () => ({ rows: [row('a', 300, '250')] });
    const restored = createRowList({ ...options, sources: [b] });
    t.ok('控えの先頭200行とホスト名を同期で返す', restored.snapshot().rows.length === 200 &&
      restored.snapshot().hosts[0].name === 'a' && restored.snapshot().rows[0].activityAt === 250);
    await tick();
    t.ok('控えから差分だけで追いつく', b.pages.length === 0 && b.queries[0].epoch === 'e' &&
      b.queries[0].since === 2 && restored.snapshot().rows[0].activityAt === 300);
    restored.next();
    await tick();
    t.ok('控えに入らなかった行から再開', b.pages[0].cursor[0] === 51 && restored.snapshot().rows.length === 240);
    restored.stop();
    saved = { cacheKey: 'one', get parts() { throw new Error(); } };
    const changed = createRowList({ ...options, cacheKey: 'two' });
    t.ok('鍵が違うと中身を読まずに消す', saved === null && !changed.snapshot().rows.length);
    changed.stop();
  }
}
