// web/session-search-merge.mjs: ホストをまたぐ検索のまとめ（並び・続きの位置・届かなかったホスト・打ち切り）。DOM も通信も使わない。
import assert from 'node:assert/strict';
import {
  newHostPage, unreachedPage, appendHostResult, hostsToFetch, mergeSearchPage, fetchHostPage, fillHostPages, rowKey,
  HOST_STATES, HOST_SEARCH_TIMEOUT_MS,
} from '../../web/session-search-merge.mjs';

export const name = 'session-search-merge';
export const title = 'ホストをまたぐ検索のまとめ: 新しい順・関連度順・2 回出さない/飛ばさない・各ホストの並び・同じ sessionId が 2 台・届かなかったホスト・打ち切り';

const row = (sessionId, lastModified, score = 0) => ({ sessionId, title: sessionId, lastModified, score });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** core/session-search.mjs の search と同じ形（cursor は先頭からの数）で答える偽のホスト */
function fakeHost(rows, { sort = 'recent', delay = 0, partial = false } = {}) {
  const sorted = [...rows].sort(sort === 'recent'
    ? (a, b) => b.lastModified - a.lastModified || (a.sessionId < b.sessionId ? -1 : 1)
    : (a, b) => b.score - a.score || b.lastModified - a.lastModified || (a.sessionId < b.sessionId ? -1 : 1));
  const calls = [];
  const search = async ({ cursor, limit }) => {
    calls.push({ cursor, limit });
    if (delay) await sleep(delay);
    const at = cursor ? Number(cursor) : 0;
    const page = sorted.slice(at, at + limit);
    const next = at + page.length;
    return { total: sorted.length, partial, ...(next < sorted.length ? { nextCursor: String(next) } : {}), sessions: page };
  };
  return { search, calls, sorted };
}

/** 全部のホストを、limit ずつ最後まで頁送りして集める */
async function drain(hosts, { sort, limit, timeoutMs }) {
  const request = (hostId, args) => hosts[hostId].search(args);
  let pages = Object.keys(hosts).map(newHostPage);
  const all = [];
  let last;
  for (let guard = 0; guard < 1000; guard++) {
    pages = await fillHostPages(pages, request, { limit, timeoutMs });
    last = mergeSearchPage(pages, { sort, limit });
    all.push(...last.rows);
    pages = last.pages;
    if (!last.hasMore) break;
  }
  return { all, last };
}

export default async function (t) {
  // ---- 形
  const first = newHostPage('h1');
  t.ok('新しいホストは何も取っておらず、続きの位置は undefined（取り終えた null と区別する）',
    first.rows.length === 0 && first.nextCursor === undefined && first.done === false && first.shown.length === 0);
  t.ok('同じ名前が 2 つあるホストの組は受けない', (() => { try { mergeSearchPage([newHostPage('a'), newHostPage('a')], { limit: 1 }); return false; } catch (e) { return e instanceof TypeError; } })());
  t.ok('limit・sort が壊れていれば TypeError', ['x', 0, 1.5].every((limit) => { try { mergeSearchPage([], { limit }); return false; } catch (e) { return e instanceof TypeError; } })
    && (() => { try { mergeSearchPage([], { limit: 1, sort: 'old' }); return false; } catch (e) { return e instanceof TypeError; } })());
  t.ok('rowKey は 2 つの欄の組（つないだだけの文字列にしない）', rowKey('a', 'b\u0000c') !== rowKey('a\u0000b', 'c') || rowKey('a', 'x') !== rowKey('b', 'x'));

  // ---- 新しい順（recent）
  {
    const a = appendHostResult(newHostPage('a'), { total: 3, sessions: [row('a3', 300), row('a2', 200), row('a1', 100)], nextCursor: undefined });
    const b = appendHostResult(newHostPage('b'), { total: 2, sessions: [row('b2', 250), row('b1', 50)] });
    const m = mergeSearchPage([a, b], { sort: 'recent', limit: 4 });
    t.ok('新しい順にホストを混ぜ、各行に hostId を付ける', m.rows.map((r) => `${r.hostId}:${r.sessionId}`).join() === 'a:a3,b:b2,a:a2,a:a1', m.rows.map((r) => r.sessionId).join());
    t.ok('出さなかった行は、ホストごとの残りの行として pages に残る（続きの位置）',
      m.pages.find((p) => p.hostId === 'b').rows.map((r) => r.sessionId).join() === 'b1' && m.pages.find((p) => p.hostId === 'a').rows.length === 0
      && m.pages.find((p) => p.hostId === 'a').shown.join() === 'a3,a2,a1');
    t.ok('入力の pages は書き換えない', a.rows.length === 3 && a.shown.length === 0 && b.rows.length === 2);
    t.ok('total は答えたホストの和・続きが無ければ hasMore は残りだけで決まる', m.total === 5 && m.hasMore === true && m.partial === false && m.unreached.length === 0);
    t.ok('出した行に付ける hostId のほかは、行をそのまま返す', m.rows[0].title === 'a3' && m.rows[0].score === 0);
    const rest = mergeSearchPage(m.pages, { sort: 'recent', limit: 4 });
    t.ok('続きは残りの行から出て、出し切れば hasMore が false', rest.rows.map((r) => r.sessionId).join() === 'b1' && rest.hasMore === false && rest.pages.every((p) => p.done));
  }

  // ---- 同じ時刻・同じ sessionId が 2 台
  {
    const a = appendHostResult(newHostPage('hb'), { sessions: [row('s', 100), row('t', 100)] });
    const b = appendHostResult(newHostPage('ha'), { sessions: [row('s', 100)] });
    const m = mergeSearchPage([a, b], { sort: 'recent', limit: 10 });
    t.ok('同じ時刻は hostId・sessionId の順', m.rows.map((r) => `${r.hostId}:${r.sessionId}`).join() === 'ha:s,hb:s,hb:t', m.rows.map((r) => `${r.hostId}:${r.sessionId}`).join());
    t.ok('同じ sessionId が 2 台にあっても別の行（1 つにしない）', m.rows.filter((r) => r.sessionId === 's').length === 2);
  }

  // ---- 関連度順（relevance）
  {
    const a = appendHostResult(newHostPage('a'), { sessions: [row('a1', 10, 9), row('a2', 90, 5), row('a3', 5, 1)] });
    const b = appendHostResult(newHostPage('b'), { sessions: [row('b1', 50, 5), row('b2', 80, 4)] });
    const m = mergeSearchPage([a, b], { sort: 'relevance', limit: 10 });
    t.ok('点数の高い順（ホストどうしの点数はそのまま比べる）。同点は新しい順', m.rows.map((r) => r.sessionId).join() === 'a1,a2,b1,b2,a3', m.rows.map((r) => r.sessionId).join());
  }

  // ---- 各ホストの中の並びを崩さない（ホストが自分の順で返した並びが、点数・時刻の順と食い違っても）
  {
    const a = appendHostResult(newHostPage('a'), { sessions: [row('a1', 10, 5), row('a2', 90, 5), row('a3', 1, 5)] });
    const b = appendHostResult(newHostPage('b'), { sessions: [row('b1', 50, 5)] });
    const m = mergeSearchPage([a, b], { sort: 'relevance', limit: 10 });
    const order = m.rows.filter((r) => r.hostId === 'a').map((r) => r.sessionId).join();
    t.ok('各ホストの行は、そのホストが返した順のまま出る', order === 'a1,a2,a3', order);
  }

  // ---- 続きを取っていないホストがあるとき、順序が決まらない所で止める
  {
    const a = appendHostResult(newHostPage('a'), { sessions: [row('a2', 200), row('a1', 100)], nextCursor: '2', total: 9 });
    const b = newHostPage('b');
    const none = mergeSearchPage([a, b], { sort: 'recent', limit: 5 });
    t.ok('まだ取っていないホストがあれば、1 行も出さず needsFetch に出す', none.rows.length === 0 && none.needsFetch.join() === 'b' && none.hasMore === true);
    const b2 = appendHostResult(b, { sessions: [row('b1', 150)], total: 1 });
    const m = mergeSearchPage([a, b2], { sort: 'recent', limit: 5 });
    t.ok('手元の行を出し切った続きのあるホストの所で止める（次の行が決まらない）', m.rows.map((r) => r.sessionId).join() === 'a2,b1,a1' && m.needsFetch.join() === 'a', JSON.stringify([m.rows.map((r) => r.sessionId), m.needsFetch]));
    t.ok('続きのあるホストは hostsToFetch に出る（cursor は nextCursor）', hostsToFetch(m.pages, 5).map((p) => `${p.hostId}:${p.nextCursor}`).join() === 'a:2');
    t.ok('手元の行が limit 以上なら取りに行かない', hostsToFetch([a], 2).length === 0 && hostsToFetch([a], 3).length === 1);
  }

  // ---- 届かなかったホスト
  {
    const a = appendHostResult(newHostPage('a'), { total: 2, sessions: [row('a2', 200), row('a1', 100)] });
    const stopped = unreachedPage('c', { state: 'cloud-stopped' });
    const odd = unreachedPage('d', { state: 'no-such-state', reason: 'x' });
    const m = mergeSearchPage([a, stopped, odd], { sort: 'recent', limit: 5 });
    t.ok('答えなかったホストがあっても、答えたホストの行は出す', m.rows.map((r) => r.sessionId).join() === 'a2,a1');
    t.ok('届かなかったホストの一覧は { hostId, state, reason? }・行には入れない',
      JSON.stringify(m.unreached) === JSON.stringify([{ hostId: 'c', state: 'cloud-stopped' }, { hostId: 'd', state: 'error', reason: 'x' }]), JSON.stringify(m.unreached));
    t.ok('答えなかったホストがあっても partial にしない（読み込み中ではない・unreached に出す）', m.partial === false && m.total === 2);
    t.ok('届かなかったホストの続きは取りに行かず、出し切れば hasMore は false', hostsToFetch([a, stopped], 5).length === 0 && m.hasMore === false && m.needsFetch.length === 0);
    const partialHost = appendHostResult(newHostPage('p'), { total: 1, partial: true, sessions: [row('p1', 1)] });
    t.ok('どれかのホストが partial なら全体も partial', mergeSearchPage([a, partialHost], { limit: 5 }).partial === true && mergeSearchPage([a], { limit: 5 }).partial === false);
    t.ok('8 分類の名前', HOST_STATES.length === 8 && new Set(HOST_STATES).size === 8);
  }

  // ---- 1 つの行を 2 回出さない・飛ばさない（頁送りの全体）
  for (const sort of ['recent', 'relevance']) {
    for (const limit of [1, 2, 3, 7, 50]) {
      const make = (prefix, n, seed) => Array.from({ length: n }, (_, i) => row(`${prefix}${i}`, 1000 + ((i * seed) % 17) * 10, (i * seed) % 5));
      const hosts = {
        a: fakeHost(make('a', 11, 7), { sort }),
        b: fakeHost(make('b', 5, 3), { sort }),
        c: fakeHost(make('a', 4, 5), { sort }),   // a と同じ sessionId を持つ別のホスト（引っ越しで写した記録）
        d: fakeHost([], { sort }),
      };
      const { all, last } = await drain(hosts, { sort, limit });
      const keys = all.map((r) => rowKey(r.hostId, r.sessionId));
      const want = Object.entries(hosts).flatMap(([hostId, h]) => h.sorted.map((r) => rowKey(hostId, r.sessionId)));
      t.ok(`頁送り(${sort}, limit ${limit}): 2 回出さない・飛ばさない`, new Set(keys).size === keys.length && keys.length === want.length && want.every((k) => keys.includes(k)), `${keys.length}/${want.length}`);
      for (const [hostId, h] of Object.entries(hosts)) {
        const mine = all.filter((r) => r.hostId === hostId).map((r) => r.sessionId).join();
        t.ok(`頁送り(${sort}, limit ${limit}): ${hostId} の中の並びを崩さない`, mine === h.sorted.map((r) => r.sessionId).join());
      }
      if (limit >= 7) {
        // 全体の並びが、全部を混ぜて並べ直した順と同じ（各ホストの並びが同じ比較で整っているとき）
        const better = sort === 'recent'
          ? (x, y) => y.lastModified - x.lastModified || (x.hostId < y.hostId ? -1 : x.hostId > y.hostId ? 1 : 0) || (x.sessionId < y.sessionId ? -1 : 1)
          : (x, y) => y.score - x.score || y.lastModified - x.lastModified || (x.hostId < y.hostId ? -1 : x.hostId > y.hostId ? 1 : 0) || (x.sessionId < y.sessionId ? -1 : 1);
        const global = Object.entries(hosts).flatMap(([hostId, h]) => h.sorted.map((r) => ({ ...r, hostId }))).sort(better).map((r) => rowKey(r.hostId, r.sessionId));
        t.ok(`頁送り(${sort}, limit ${limit}): 全部を混ぜて並べ直した順と同じ`, JSON.stringify(keys) === JSON.stringify(global));
      }
      t.ok(`頁送り(${sort}, limit ${limit}): 最後は続きが無く、total は各ホストの和`, last.hasMore === false && last.total === want.length && last.pages.every((p) => p.done));
    }
  }

  // ---- 取りすぎない（足りないホストだけに、limit 行ずつ問い合わせる）
  {
    const hosts = { a: fakeHost(Array.from({ length: 30 }, (_, i) => row(`a${i}`, 5000 - i)), {}), b: fakeHost(Array.from({ length: 30 }, (_, i) => row(`b${i}`, 4000 - i)), {}) };
    const request = (hostId, args) => hosts[hostId].search(args);
    let pages = await fillHostPages([newHostPage('a'), newHostPage('b')], request, { limit: 10 });
    t.ok('最初は全ホストへ cursor 無しで limit 行', hosts.a.calls.length === 1 && hosts.b.calls.length === 1 && hosts.a.calls[0].cursor === undefined && hosts.a.calls[0].limit === 10);
    const m1 = mergeSearchPage(pages, { sort: 'recent', limit: 10 });
    t.ok('1 頁目は新しい a の 10 行（b は出ない）', m1.rows.length === 10 && m1.rows.every((r) => r.hostId === 'a'));
    pages = await fillHostPages(m1.pages, request, { limit: 10 });
    t.ok('続きは、手元の行が limit に足りないホストだけに cursor を付けて取る（a だけ）', hosts.a.calls.length === 2 && hosts.a.calls[1].cursor === '10' && hosts.b.calls.length === 1);
  }

  // ---- 続きの位置がずれて同じ行が返っても、出した行・手元の行は足さない
  {
    let page = appendHostResult(newHostPage('a'), { sessions: [row('x1', 30), row('x2', 20)], nextCursor: '2' });
    const m = mergeSearchPage([page], { sort: 'recent', limit: 1 });
    page = appendHostResult(m.pages[0], { sessions: [row('x1', 30), row('x2', 20), row('x3', 10)] });
    t.ok('出した行（x1）・手元の行（x2）と同じ行は足さない', page.rows.map((r) => r.sessionId).join() === 'x2,x3' && page.shown.join() === 'x1', JSON.stringify(page));
    t.ok('壊れた答えは TypeError', (() => { try { appendHostResult(page, { total: 1 }); return false; } catch (e) { return e instanceof TypeError; } })());
  }

  // ---- 検索語が無いときの会話の一覧（sessions.list の形: id と next）も同じ形でまとめる
  {
    const a = appendHostResult(newHostPage('a'), { total: 2, sessions: [{ id: 'l2', lastModified: 200 }, { id: 'l1', lastModified: 100 }], next: 'n1' });
    const b = appendHostResult(newHostPage('b'), { total: 1, sessions: [{ id: 'l3', lastModified: 150 }], next: null });
    t.ok('一覧の next も続きの位置として読む', a.nextCursor === 'n1' && b.nextCursor === null);
    const m = mergeSearchPage([a, b], { sort: 'recent', limit: 2 });
    t.ok('一覧は id で同一を決め、最終更新の順に混ぜる（取り切っていない a の所で止まる）', m.rows.map((r) => r.id).join() === 'l2,l3' && m.needsFetch.join() === '', m.rows.map((r) => r.id).join());
  }

  // ---- 打ち切りと失敗
  {
    const slow = fakeHost([row('s1', 1)], { delay: 120 });
    const fast = fakeHost([row('f1', 2)]);
    const request = (hostId, args) => ({ slow, fast })[hostId].search(args);
    const t0 = Date.now();
    const pages = await fillHostPages([newHostPage('slow'), newHostPage('fast')], request, { limit: 5, timeoutMs: 30 });
    t.ok('待ちすぎたホストは打ち切り、他を待たせない', Date.now() - t0 < 110, `${Date.now() - t0}ms`);
    const m = mergeSearchPage(pages, { sort: 'recent', limit: 5 });
    t.ok('打ち切ったホストは { state: error, reason: timeout } で unreached に出す・答えたホストの行は出す',
      JSON.stringify(m.unreached) === JSON.stringify([{ hostId: 'slow', state: 'error', reason: 'timeout' }]) && m.rows.map((r) => r.sessionId).join() === 'f1' && m.partial === false);
    await sleep(150);
    t.ok('打ち切ったあとに届いた答えはこの頁では使わない', pages.find((p) => p.hostId === 'slow').rows.length === 0 && pages.find((p) => p.hostId === 'slow').unreached.reason === 'timeout');
    t.ok('既定の打ち切りは検索の索引の待ち（1.5 秒）より長い', HOST_SEARCH_TIMEOUT_MS > 1500);

    const failing = async (hostId) => { throw Object.assign(new Error('boom'), { hostId, state: 'offline', code: 'HOST_OFFLINE' }); };
    const f = await fetchHostPage(newHostPage('x'), failing, { limit: 3 });
    t.ok('口の失敗の形 { state, code } をそのまま答えなかった理由にする（投げない）', f.unreached.state === 'offline' && f.unreached.reason === 'HOST_OFFLINE', JSON.stringify(f.unreached));
    const plain = await fetchHostPage(newHostPage('x'), async () => { throw new Error('plain'); }, { limit: 3 });
    t.ok('知らない失敗は error', plain.unreached.state === 'error' && plain.unreached.reason === 'plain');
    const bad = await fetchHostPage(newHostPage('x'), async () => ({ total: 0 }), { limit: 3 });
    t.ok('壊れた答えも error（まとめを止めない）', bad.unreached?.state === 'error');
    const sync = await fetchHostPage(newHostPage('x'), () => { throw Object.assign(new Error('s'), { state: 'no-access', code: 'HOST_NOT_ALLOWED' }); }, { limit: 3 });
    t.ok('request が同期で投げても同じ', sync.unreached.state === 'no-access');

    // 2 頁目で失敗: 取ってある行は出す・続きは取りに行かない・やり直しで印が外れる
    let calls = 0;
    const flaky = async (hostId, { limit }) => {
      calls++;
      if (calls === 2) throw Object.assign(new Error('x'), { state: 'offline' });
      return { total: 4, sessions: [row(`k${calls}a`, 100 - calls), row(`k${calls}b`, 90 - calls)].slice(0, limit), nextCursor: 'more' };
    };
    let page = await fetchHostPage(newHostPage('k'), flaky, { limit: 2 });
    page = await fetchHostPage(page, flaky, { limit: 2 });
    const m2 = mergeSearchPage([page], { sort: 'recent', limit: 5 });
    t.ok('2 頁目で失敗しても、取ってある行は出す。そのホストは届かなかったホストに出る・続きは取りに行かない',
      page.rows.length === 2 && m2.rows.length === 2 && m2.unreached[0]?.state === 'offline' && hostsToFetch([page], 5).length === 0 && m2.hasMore === false);
    const again = await fetchHostPage(page, flaky, { limit: 2 });
    t.ok('やり直して答えれば印が外れる（続きの位置は変わらず足される）', again.unreached === undefined && again.rows.length === 4);
  }

  // ---- 返ってきた行を壊さない
  {
    const input = [row('a1', 1)];
    const p = appendHostResult(newHostPage('a'), { sessions: input });
    mergeSearchPage([p], { limit: 5 });
    t.ok('ホストの答えの行に hostId を書き込まない', !('hostId' in input[0]));
  }
  assert.ok(true);
}
