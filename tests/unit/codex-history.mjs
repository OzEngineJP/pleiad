// Codex の履歴の読み出し（core/backends/codex-history.mjs）と、保持役が長すぎる行を捨てたときの CodexRpc（codex-rpc.mjs・codex-held.mjs）。app-server は偽物。
//   1. 画像の base64: 保存先（savedPath）のある画像からだけ外す
//   2. paginated のスレッド: thread/read はメタデータだけ・ページに分けて読み、1 回で読んだもの（base64 を外したもの）と同じ。どの応答も 1 行の上限を超えない。
//      上限を超えたページは小さくして読み直す・ターンの一覧の後に始まったターンは末尾に足す
//   3. 1 件でも上限を超える・時間切れ: 待ち続けず、履歴の言葉（historyTooLarge・historyTimeout）で失敗にする
//   4. legacy のスレッドとページ読みを知らない版は 1 回で読む（base64 は外す。知らない版と分かったら以後はページ読みを試さない）
//   5. CodexRpc: 保持役の overflow（reason: line）で、大きな答えになりうる依頼だけをすぐ失敗にする。時間切れには RPC_TIMEOUT
//   6. HeldAppServer: 自分の子の reason: line の overflow だけを CodexRpc に渡す
//   7. 末尾から読む（readThreadTail）: 当たった返答より後ろだけを、全体を読んだものの後ろと同じ形で返す。当たらない・新しい方から読めない版・
//      legacy・ページ読みを知らない版は全体（from: null）。一覧に載らない走っているターンは行から作り、ターンの一覧を読み切らない
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { CodexRpc } from '../../core/backends/codex-rpc.mjs';
import { HeldAppServer, CODEX_CHILD } from '../../core/backends/codex-held.mjs';
import { readThread, readThreadTail, stripImageData, resetHistoryState, HISTORY_TIMEOUT_MS, LINE_OVERFLOW, RPC_TIMEOUT } from '../../core/backends/codex-history.mjs';
import { listThreads, listThreadsOfKinds, SOURCE_KINDS_RETRY_MS } from '../../core/backends/codex-list.mjs';

export const name = 'codex-history';
export const title = 'Codex の履歴の読み出し: 画像の base64 を運ばないページ読み・上限超えと時間切れで待ち続けない・保持役の overflow で依頼を失敗にする';

const MiB = 1024 * 1024;
const line = value => JSON.stringify({ jsonrpc: '2.0', ...value });
const tick = () => new Promise(resolve => setImmediate(resolve));
const unknownVariant = method => Object.assign(new Error(`Invalid request: unknown variant \`${method}\``), { code: -32600 });

/** 画像を作ったスレッド。turns[n].items に user・画像（count 枚）・返答 */
function imageThread({ id = 'T', historyMode = 'paginated', turns = [[2, true], [14, true], [0, true]], imageBytes = 1_600_000 } = {}) {
  const data = 'A'.repeat(imageBytes);
  return {
    id, historyMode, preview: 'p', updatedAt: 1000,
    turns: turns.map(([count, saved], n) => ({
      id: `tn${n}`, status: 'completed', startedAt: 100 + n, completedAt: 101 + n,
      items: [
        { id: `u${n}`, type: 'userMessage', content: [{ type: 'text', text: `images:${count}` }] },
        ...Array.from({ length: count }, (_, i) => ({ id: `ig${n}_${i}`, type: 'imageGeneration', status: 'completed', revisedPrompt: `p${i}`, result: data, ...(saved ? { savedPath: `C:/img/${n}_${i}.png` } : {}) })),
        { id: `m${n}`, type: 'agentMessage', text: `done ${n}` },
      ],
    })),
  };
}

/**
 * app-server の偽物（rpc.request の口）。maxLine を超える応答は、保持役が行を捨てたときの CodexRpc と同じく LINE_OVERFLOW で失敗にする。
 * paging: false はページ読みを知らない版。late: ターンの一覧の後に始まったターン（items/list にだけ出る）
 */
function fakeRpc(thread, { maxLine = 16 * MiB, paging = true, late = null, fail = null } = {}) {
  const calls = [];
  const send = (method, params, result) => {
    const bytes = Buffer.byteLength(JSON.stringify(result));
    calls.push({ method, params, bytes });
    if (bytes > maxLine) throw Object.assign(new Error('overflow'), { code: LINE_OVERFLOW, bytes });
    return result;
  };
  const page = (all, params) => {
    const rows = params.sortDirection === 'desc' ? [...all].reverse() : all;
    const start = params.cursor == null ? 0 : Number(params.cursor);
    const end = Math.min(rows.length, start + params.limit);
    return { data: rows.slice(start, end), nextCursor: end < rows.length ? String(end) : null };
  };
  return {
    calls,
    async request(method, params, timeoutMs) {
      assert.equal(timeoutMs, HISTORY_TIMEOUT_MS, `${method} は 30 秒で打ち切る`);
      const err = fail?.(method, params);
      if (err) { calls.push({ method, params, bytes: 0 }); throw err; }
      if (params.threadId !== thread?.id) return send(method, params, {});
      switch (method) {
        case 'thread/read':
          return send(method, params, { thread: { ...thread, turns: params.includeTurns ? thread.turns : [] } });
        case 'thread/turns/list':
          if (!paging) throw unknownVariant(method);
          assert.equal(params.itemsView, 'notLoaded', 'ターンの一覧はアイテムを載せない');
          return send(method, params, page(thread.turns.map(({ items: _i, ...turn }) => ({ ...turn, items: [], itemsView: 'notLoaded' })), params));
        case 'thread/items/list': {
          if (!paging) throw unknownVariant(method);
          // 行の時刻は本物と同じくアイテムごと（ターンの開始から 1 件ごとに 1 秒ずつ進める）
          const rows = [...thread.turns, ...(late ? [late] : [])].filter(turn => !params.turnId || turn.id === params.turnId)
            .flatMap(turn => turn.items.map((item, i) => ({ turnId: turn.id, item, startedAtMs: (turn.startedAt + i) * 1000 })));
          return send(method, params, page(rows, params));
        }
        default: throw new Error(`知らない method: ${method}`);
      }
    },
  };
}

/** 1 回で読んだもの（includeTurns）から、保存先のある画像の base64 を外した形 */
const expected = thread => ({ ...thread, turns: thread.turns.map(turn => ({ ...turn, items: turn.items.map(stripImageData) })) });

export default async function (t) {
  // ---- 1. 画像の base64
  {
    const saved = { id: 'a', type: 'imageGeneration', result: 'BASE64', savedPath: 'C:/x.png' };
    const unsaved = { id: 'b', type: 'imageGeneration', result: 'BASE64' };
    const text = { id: 'c', type: 'agentMessage', text: 'hi', result: 'kept' };
    assert.deepEqual(stripImageData(saved), { id: 'a', type: 'imageGeneration', savedPath: 'C:/x.png' });
    assert.equal(stripImageData(unsaved), unsaved, '保存先が無い画像は base64 が画面に出す元なので残す');
    assert.equal(stripImageData(text), text, '画像でないアイテムはそのまま');
    t.ok('画像の base64 は保存先（savedPath）のある画像からだけ外す', true);
  }

  // ---- 2. paginated: 22 MB の会話（14 枚 + 2 枚）
  {
    resetHistoryState();
    const thread = imageThread();
    const fullBytes = Buffer.byteLength(JSON.stringify({ thread }));
    assert.ok(fullBytes > 16 * MiB, `作り物の会話は 1 回で読むと上限を超える（${fullBytes} バイト）`);
    const rpc = fakeRpc(thread);
    const got = await readThread(rpc, 'T');
    assert.deepEqual(got, expected(thread), '1 回で読んで base64 を外したものと同じ（ターンの順・時刻・アイテム）');
    assert.equal(JSON.stringify(got).includes('AAAAAAAAAA'), false, 'base64 を運ばない');
    assert.ok(!rpc.calls.some(c => c.method === 'thread/read' && c.params.includeTurns), '会話を丸ごと返す thread/read を使わない');
    const overflowed = rpc.calls.filter(c => c.bytes > 16 * MiB);
    const ok = rpc.calls.filter(c => c.bytes <= 16 * MiB);
    assert.ok(overflowed.length > 0 && overflowed.every(c => c.method === 'thread/items/list'), '上限を超えたのはアイテムのページだけ');
    const limits = rpc.calls.filter(c => c.method === 'thread/items/list').map(c => c.params.limit);
    assert.deepEqual(limits.slice(0, 3), [32, 16, 8], '上限を超えたページは半分にして同じ位置から読み直す');
    assert.ok(limits.slice(3).every(l => l <= 4), `画像のあるページの後は小さく読む: ${limits.join(',')}`);
    t.ok('paginated: 22 MB の会話をページに分けて読み、1 回で読んで base64 を外したものと同じ。上限を超えたページは半分にして読み直す',
      true, `呼び出し ${rpc.calls.length} 回・捨てられた ${overflowed.length} 回・最大の応答 ${Math.max(...ok.map(c => c.bytes))} バイト・ページ ${limits.join(',')}`);

    // 画像の無い長い会話はページを大きく戻す
    const plain = imageThread({ turns: Array.from({ length: 150 }, () => [0, true]) });
    const rpc2 = fakeRpc(plain);
    assert.deepEqual(await readThread(rpc2, 'T'), expected(plain));
    assert.equal(rpc2.calls.filter(c => c.method === 'thread/turns/list').length, 2, 'ターンの一覧も 100 件ずつ読む');
    assert.equal(rpc2.calls.filter(c => c.method === 'thread/items/list').length, Math.ceil(300 / 32), 'アイテムは 32 件ずつ');
    t.ok('画像の無い 150 ターンの会話: ターンは 100 件・アイテムは 32 件ずつ読み、1 回で読んだものと同じ', true);

    // ターンの一覧の後に始まったターン（items/list にだけ出る）
    const late = { id: 'tnLate', status: 'inProgress', startedAt: 999, items: [{ id: 'uL', type: 'userMessage', content: [{ type: 'text', text: 'late' }] }] };
    const got3 = await readThread(fakeRpc(imageThread({ turns: [[1, true]] }), { late }), 'T');
    assert.deepEqual(got3.turns.map(turn => turn.id), ['tn0', 'tnLate'], '末尾に足す');
    assert.deepEqual(got3.turns[1], { id: 'tnLate', status: 'inProgress', startedAt: 999, items: late.items });
    t.ok('ターンの一覧を読んだ後に始まったターンのアイテムは、末尾のターンとして足す', true);

    assert.equal(await readThread(fakeRpc(thread), 'nope'), null, '無いスレッドは null');
  }

  // ---- 3. 読めないときは待ち続けずに失敗にする
  {
    resetHistoryState();
    // 保存先の無い 20 MB の画像: 1 件でも上限を超える
    const huge = imageThread({ turns: [[1, false]], imageBytes: 20 * MiB });
    const rpc = fakeRpc(huge);
    const err = await readThread(rpc, 'T').then(() => null, e => e);
    assert.ok(err, '読めたことにしない');
    assert.equal(err.code, LINE_OVERFLOW);
    assert.match(err.message, /大きすぎて|too large/i);
    assert.match(err.message, /thread\/items\/list/);
    assert.equal(rpc.calls.filter(c => c.method === 'thread/items/list').at(-1).params.limit, 1, '1 件ずつまで小さくしてから諦める');
    t.ok('1 件でも上限を超えるときは、1 件ずつまで小さくしてから「大きすぎて読み込めない」で失敗にする', true, err.message);

    const timeout = Object.assign(new Error('timeout'), { code: RPC_TIMEOUT });
    const slow = await readThread(fakeRpc(imageThread(), { fail: m => (m === 'thread/turns/list' ? timeout : null) }), 'T').then(() => null, e => e);
    assert.equal(slow?.code, RPC_TIMEOUT);
    assert.match(slow.message, /30/);
    assert.match(slow.message, /thread\/turns\/list/);
    const slowMeta = await readThread(fakeRpc(imageThread(), { fail: () => timeout }), 'T').then(() => null, e => e);
    assert.match(slowMeta?.message ?? '', /thread\/read/);
    t.ok('時間切れは「30 秒で読み込めなかった」と、応答の無かった依頼の名前で失敗にする', true, slow.message);

    const other = new Error('boom');
    const e3 = await readThread(fakeRpc(imageThread(), { fail: m => (m === 'thread/items/list' ? other : null) }), 'T').then(() => null, e => e);
    assert.equal(e3, other, 'ほかのエラーはそのまま');
  }

  // ---- 4. legacy とページ読みを知らない版
  {
    resetHistoryState();
    const legacy = imageThread({ historyMode: 'legacy', turns: [[2, true], [1, false]], imageBytes: 1000 });
    const rpc = fakeRpc(legacy);
    assert.deepEqual(await readThread(rpc, 'T'), expected(legacy));
    assert.deepEqual(rpc.calls.map(c => [c.method, Boolean(c.params.includeTurns)]), [['thread/read', false], ['thread/read', true]], 'legacy はページ読みを試さず 1 回で読む');
    assert.equal(JSON.stringify(await readThread(fakeRpc(legacy), 'T')).match(/A{1000}/g)?.length, 1, '保存先の無い 1 枚だけ base64 を残す');
    t.ok('legacy のスレッドは 1 回で読み、保存先のある画像の base64 を外す', true);

    const small = imageThread({ turns: [[1, true]], imageBytes: 1000 });
    const old = fakeRpc(small, { paging: false });
    assert.deepEqual(await readThread(old, 'T'), expected(small));
    const again = fakeRpc(small, { paging: false });
    await readThread(again, 'T');
    assert.deepEqual(again.calls.map(c => c.method), ['thread/read', 'thread/read'], '知らない版と分かったら以後はページ読みを試さない');
    resetHistoryState();
    t.ok('ページ読みを知らない版（unknown variant）は 1 回で読み直し、以後は試さない', true);
  }

  // ---- 5. CodexRpc: 保持役の overflow と時間切れ
  {
    const writes = [];
    const state = { sink: null };
    const held = {
      adopted: true, expected: [],
      get writable() { return true; },
      write(text) { writes.push(JSON.parse(text)); return true; },
      ack() {}, kill() {}, stop() { return Promise.resolve(); }, dispose() {},
      run(sink) { state.sink = sink; },
    };
    const rpc = new CodexRpc({}, { acquire: async () => held });
    await rpc.start();
    const settle = p => p.then(v => ({ v }), e => ({ e }));
    const asks = {
      list: settle(rpc.request('thread/list', { limit: 100 })),
      full: settle(rpc.request('thread/read', { threadId: 'T', includeTurns: true })),
      meta: settle(rpc.request('thread/read', { threadId: 'T' })),
      items: settle(rpc.request('thread/items/list', { threadId: 'T', limit: 32 })),
      turns: settle(rpc.request('thread/turns/list', { threadId: 'T', itemsView: 'notLoaded' })),
      resumeAll: settle(rpc.request('thread/resume', { threadId: 'T' })),
      resume: settle(rpc.request('thread/resume', { threadId: 'T', excludeTurns: true })),
    };
    await tick();
    const started = Date.now();
    state.sink.overflow({ id: CODEX_CHILD, reason: 'line', bytes: 23_000_000 });
    for (const key of ['list', 'full', 'items', 'resumeAll']) {
      const { e } = await asks[key];
      assert.equal(e?.code, LINE_OVERFLOW, `${key} は失敗にする`);
      assert.equal(e.bytes, 23_000_000);
      assert.match(e.message, /大きすぎて|too large/i);
    }
    assert.ok(Date.now() - started < 1000, 'すぐ失敗にする（待ち続けない）');
    // 小さな答えの依頼は待ち続ける。答えが来たら受け取る
    const byMethod = (method, pred = () => true) => writes.find(w => w.method === method && pred(w.params));
    state.sink.line(line({ id: byMethod('thread/read', p => !p.includeTurns).id, result: { thread: { id: 'T' } } }), 1);
    state.sink.line(line({ id: byMethod('thread/turns/list').id, result: { data: [] } }), 2);
    state.sink.line(line({ id: byMethod('thread/resume', p => p.excludeTurns).id, result: { thread: { id: 'T' } } }), 3);
    assert.deepEqual((await asks.meta).v, { thread: { id: 'T' } });
    assert.deepEqual((await asks.turns).v, { data: [] });
    assert.deepEqual((await asks.resume).v, { thread: { id: 'T' } });
    t.ok('保持役が長すぎる行を捨てたら、大きな答えになりうる依頼（thread/list・中身つきの thread/read・items/list・excludeTurns の無い resume）だけをすぐ失敗にする', true);

    const keep = setTimeout(() => {}, 5000);   // 時間切れの timer は unref なので、待つ間プロセスを生かしておく
    const timedOut = await rpc.request('thread/read', { threadId: 'T' }, 20).then(() => null, e => e);
    clearTimeout(keep);
    assert.equal(timedOut?.code, RPC_TIMEOUT, '時間切れには RPC_TIMEOUT');
    t.ok('依頼の時間切れは code: RPC_TIMEOUT で失敗にする（履歴の読み出しが言葉を直す）', true);
  }

  // The list is part of screen initialization for every backend. Large Codex
  // previews must not block that initialization or the refresh before sending.
  {
    const rows = Array.from({ length: 21 }, (_, i) => ({ id: `thread-${i}`, preview: 'x'.repeat(1000) }));
    const calls = [];
    const rpc = {
      async request(method, params, timeout) {
        assert.equal(method, 'thread/list');
        assert.equal(timeout, HISTORY_TIMEOUT_MS);
        assert.equal(params.sortDirection, 'desc');
        calls.push({ ...params });
        const start = Number(params.cursor ?? 0);
        if (params.limit > 2) throw Object.assign(new Error('oversize list'), { code: LINE_OVERFLOW });
        const data = rows.slice(start, start + params.limit);
        return { data, nextCursor: start + data.length < rows.length ? String(start + data.length) : null };
      },
    };
    assert.deepEqual(await listThreads(rpc, { limit: 19, sortDirection: 'desc' }), rows.slice(0, 19));
    assert.deepEqual(calls.slice(0, 4).map(p => [p.cursor, p.limit]), [[null, 19], [null, 9], [null, 4], [null, 2]]);
    assert.equal(calls.at(-1).limit, 1);
    calls.length = 0;
    assert.deepEqual(await listThreads(rpc, { limit: 30, sortDirection: 'desc' }), rows);
    assert.equal(calls[0].limit, 2, 'the next refresh reuses the reduced page size');
    for (const code of [LINE_OVERFLOW, RPC_TIMEOUT]) {
      const fail = { request: async () => { throw Object.assign(new Error(code), { code }); } };
      await assert.rejects(listThreads(fail, { limit: 1 }), { code });
    }
    const repeated = { request: async () => ({ data: [rows[0]], nextCursor: 'same' }) };
    assert.deepEqual(await listThreads(repeated), [rows[0]], 'a repeated cursor cannot loop forever or duplicate rows');
    t.ok('large thread lists retry smaller pages at the same cursor, preserve the requested count and stop on timeout', true);
  }

  // ---- 5b. sourceKinds を知らない版の app-server: 先頭で引数を拒んだときだけ付けずに頼み直す・頼み直しも落ちれば覚えない・時間が経てば付け直す
  {
    const rows = [{ id: 'thread-a' }, { id: 'thread-b' }];
    // reject: sourceKinds を付けた依頼への応答のエラー（null なら受ける）。plain: 付けない依頼が失敗するときのエラー
    const server = ({ reject = null, plain = null } = {}) => {
      const calls = [];
      return { calls, async request(method, params) {
        calls.push('sourceKinds' in params ? 'kinds' : 'plain');
        if ('sourceKinds' in params && reject) throw reject;
        if (!('sourceKinds' in params) && plain) throw plain;
        return { data: rows, nextCursor: null };
      } };
    };
    let clock = 1_000;
    const now = () => clock;
    const ask = rpc => listThreadsOfKinds(rpc, { limit: 10, sortDirection: 'desc', sourceKinds: ['cli', 'exec'], now });

    const known = server();
    assert.deepEqual(await ask(known), rows);
    assert.deepEqual(known.calls, ['kinds'], 'a server that knows sourceKinds is asked once');

    const odd = server({ reject: Object.assign(new Error('codex -32602: Invalid params'), { code: -32602 }) });
    assert.deepEqual(await ask(odd), rows);
    assert.deepEqual(odd.calls, ['kinds', 'plain'], 'invalid params falls back without sourceKinds');
    assert.deepEqual(await ask(odd), rows);
    assert.deepEqual(odd.calls, ['kinds', 'plain', 'plain'], 'the rejection is remembered for this connection');
    clock += SOURCE_KINDS_RETRY_MS;
    assert.deepEqual(await ask(odd), rows);
    assert.deepEqual(odd.calls, ['kinds', 'plain', 'plain', 'kinds', 'plain'], 'after a while sourceKinds is tried again (updated app-server)');
    const updated = server();
    assert.deepEqual(await ask(updated), rows);
    assert.deepEqual(updated.calls, ['kinds'], 'another connection is not affected by the remembered rejection');

    // 内部エラーでは頼み直さない
    const broken = server({ reject: Object.assign(new Error('codex -32603: internal'), { code: -32603 }), plain: Object.assign(new Error('codex -32603: internal'), { code: -32603 }) });
    await assert.rejects(ask(broken), { code: -32603 });
    await assert.rejects(ask(broken), { code: -32603 });
    assert.deepEqual(broken.calls, ['kinds', 'kinds'], 'a failure unrelated to sourceKinds is not remembered');

    const unknown = Object.assign(new Error('Unknown field sourceKinds'), { code: -32600 });
    const legacy = server({ reject: unknown });
    assert.deepEqual(await ask(legacy), rows);
    assert.deepEqual(legacy.calls, ['kinds', 'plain']);
    const invalid = server({ reject: Object.assign(new Error('Invalid request'), { code: -32600 }) });
    await assert.rejects(ask(invalid), { code: -32600 });
    assert.deepEqual(invalid.calls, ['kinds']);

    for (const error of [unknown, Object.assign(new Error('invalid cursor'), { code: -32602 })]) {
      const cursors = [];
      await assert.rejects(ask({ async request(_, { cursor }) {
        cursors.push(cursor);
        if (cursor) throw error;
        return { data: rows, nextCursor: 'next' };
      } }), error);
      assert.deepEqual(cursors, [null, 'next']);
    }

    // 応答の無い失敗（時間切れ・行の溢れ）は頼み直さない
    for (const code of [RPC_TIMEOUT, LINE_OVERFLOW]) {
      const silent = server({ reject: Object.assign(new Error(code), { code }) });
      await assert.rejects(ask(silent), { code });
      assert.deepEqual(silent.calls.slice(0, 1), ['kinds']);
      assert.ok(!silent.calls.includes('plain'), `${code} is not retried without sourceKinds`);
    }
    t.ok('sourceKinds を拒む app-server: 先頭で引数を拒んだときだけ付けずに頼み直す・関係ない失敗は覚えない・時間が経てば付け直す', true);
  }

  // ---- 6. HeldAppServer は自分の子の reason: line だけを渡す
  {
    const client = Object.assign(new EventEmitter(), {
      connected: true,
      write: () => true, ack() {}, mark() {}, unmark() {}, label() {}, kill() {},
      detach: async () => ({ children: [] }),
      attach: async () => ({ alive: true, pendingRequests: [] }),
    });
    const held = new HeldAppServer({ client, state: { acked: 0, seq: 0, marks: {} }, spawned: true });
    const seen = [];
    held.run({ line() {}, err() {}, exit() {}, lost() {}, overflow: frame => seen.push(frame) });
    client.emit('overflow', { id: 'someone-else', reason: 'line', bytes: 1 });
    client.emit('overflow', { id: CODEX_CHILD, reason: 'record', first: 3 });
    client.emit('overflow', { id: CODEX_CHILD, reason: 'line', bytes: 2 });
    assert.deepEqual(seen.map(f => f.bytes), [2], '自分の子の、捨てた行（reason: line）だけ');
    held.offErr();
    client.emit('overflow', { id: CODEX_CHILD, reason: 'line', bytes: 3 });
    assert.equal(seen.length, 1, '読みを止めたら渡さない');
    t.ok('HeldAppServer は自分の子の捨てた行（reason: line）の overflow だけを CodexRpc に渡す', true);
  }

  // ---- 7. 末尾から読む
  {
    resetHistoryState();
    // 各ターン: 発言・思考・返答 a・コマンド・返答 b（返答の途中で切っても、後ろだけで同じ行になる形）
    const chat = (count, { late = null } = {}) => ({
      id: 'T', historyMode: 'paginated', preview: 'p', updatedAt: 1000,
      turns: Array.from({ length: count }, (_, n) => ({
        id: `tn${n}`, status: 'completed', startedAt: 100 + n, completedAt: 101 + n,
        items: [
          { id: `u${n}`, type: 'userMessage', content: [{ type: 'text', text: `q${n}` }] },
          { id: `r${n}`, type: 'reasoning', summary: [`s${n}`] },
          { id: `a${n}`, type: 'agentMessage', text: `a ${n}` },
          { id: `c${n}`, type: 'commandExecution', command: 'ls', status: 'completed', aggregatedOutput: 'x' },
          { id: `b${n}`, type: 'agentMessage', text: `b ${n}` },
        ],
      })),
      late,
    });
    const tailOf = (thread, turnIndex, itemId) => thread.turns.slice(turnIndex).map((turn, i) => i ? turn
      : { ...turn, items: turn.items.slice(turn.items.findIndex(item => item.id === itemId) + 1) }).filter(turn => turn.items.length);
    const items = rpc => rpc.calls.filter(c => c.method === 'thread/items/list');
    const turnsCalls = rpc => rpc.calls.filter(c => c.method === 'thread/turns/list');

    const thread = chat(150);
    const { late: _l, ...meta } = thread;
    const rpc = fakeRpc(meta);
    const got = await readThreadTail(rpc, 'T', { anchors: new Set(['a140']) });
    assert.deepEqual(got.turns, tailOf(meta, 140, 'a140'), '当たった返答の後ろ（同じターンの残りと、後のターン）を、全体を読んだものの後ろと同じ形で返す');
    assert.equal(got.from.item.id, 'a140');
    assert.equal(got.from.turn.id, 'tn140');
    assert.equal(got.from.turn.startedAt, 240, '当たった返答のターンの時刻（行の時刻に使う）');
    assert.ok(items(rpc).every(c => c.params.sortDirection === 'desc') && turnsCalls(rpc).every(c => c.params.sortDirection === 'desc'), '新しい方からだけ読む');
    const rowsRead = items(rpc).reduce((sum, c) => sum + c.bytes, 0);
    const full = fakeRpc(meta);
    assert.deepEqual(await readThread(full, 'T'), expected(meta), '全体の読みは今までどおり');
    const fullRead = items(full).reduce((sum, c) => sum + c.bytes, 0);
    assert.ok(rowsRead * 5 < fullRead, `読む量は後ろの分だけ（${rowsRead} / ${fullRead} バイト）`);
    t.ok('末尾から読む: 当たった返答より後ろだけを、全体を読んだものの後ろと同じ形で返し、新しい方からだけ読む', true, `アイテム ${rowsRead} / ${fullRead} バイト・ターンの一覧 ${turnsCalls(rpc).length} 回`);

    // いちばん新しい返答に当たる（ターンの後に何も起きていない）: 1 ページずつで終わる
    const idle = fakeRpc(meta);
    const none = await readThreadTail(idle, 'T', { anchors: new Set(['b149']) });
    assert.deepEqual(none.turns, [], '後ろに行は無い');
    assert.equal(none.from.turn.id, 'tn149');
    assert.deepEqual(items(idle).map(c => c.params.limit), [1], 'アイテムは最新の 1 件だけ');
    assert.equal(turnsCalls(idle).length, 1, 'ターンの一覧も 1 ページだけ');

    // 起点の返答の直前に大きな画像があっても引かない（最初のページを大きくすると、返答と一緒に前の画像まで読む）
    const image = 'i'.repeat(200_000);
    const { late: _d, ...drawn } = chat(3);
    drawn.turns[2].items.splice(4, 0, ...[1, 2, 3].map(k => ({ id: `ig${k}`, type: 'imageGeneration', status: 'completed', result: image, savedPath: `p${k}.png` })));
    const pictures = fakeRpc(drawn);
    const quiet = await readThreadTail(pictures, 'T', { anchors: new Set(['b2']) });
    assert.deepEqual(quiet.turns, [], '後ろに行は無い');
    const pictureBytes = items(pictures).reduce((sum, c) => sum + c.bytes, 0);
    assert.ok(pictureBytes < image.length, `起点より前の画像を読まない（${pictureBytes} バイト）`);
    // 起点の後ろに 5 件あるとき、読むのは 1・2・4 件のページ（起点より前を読みすぎるのは 1 件だけ）
    const { late: _b, ...three } = chat(3);
    const busy = fakeRpc(three, { late: { id: 'tnL', status: 'inProgress', startedAt: 900, items: [
      { id: 'uL', type: 'userMessage', content: [{ type: 'text', text: 'late' }] },
      ...[1, 2, 3, 4].map(k => ({ id: `cL${k}`, type: 'commandExecution', command: 'ls', status: 'completed', aggregatedOutput: 'x' })),
    ] } });
    const behind = await readThreadTail(busy, 'T', { anchors: new Set(['b2']) });
    assert.deepEqual(behind.turns.map(turn => turn.items.length), [5]);
    assert.deepEqual(items(busy).filter(c => !c.params.turnId).map(c => c.params.limit), [1, 2, 4], '1 件から倍にしていく');
    t.ok('末尾の読みは 1 件から倍にしていき、起点の返答の直前の画像を引かない', true, `${pictureBytes} バイト`);

    // 当たらない: 読んだアイテムで全体を組む（前から読み直さない）
    const miss = fakeRpc(meta);
    const whole = await readThreadTail(miss, 'T', { anchors: new Set(['gone']) });
    assert.equal(whole.from, null);
    assert.deepEqual({ ...whole, from: undefined }, { ...expected(meta), from: undefined }, '当たらなければ全体');
    assert.ok(items(miss).every(c => c.params.sortDirection === 'desc'), 'アイテムを前から読み直さない');
    // 起点が無い: 前から全体
    const plainRead = await readThreadTail(fakeRpc(meta), 'T', { anchors: new Set() });
    assert.equal(plainRead.from, null);
    t.ok('起点の返答が見つからなければ、読んだアイテムで全体を組んで from: null で返す（読み直さない）', true);

    // 走っている、一覧に載らないターンの返答が起点: そのターンは行から作り、ターンの一覧は起点より前に始まったターンで止める
    const lateTurn = { id: 'tnLate', status: 'inProgress', startedAt: 999, items: [
      { id: 'uL', type: 'userMessage', content: [{ type: 'text', text: 'late' }] },
      { id: 'aL', type: 'agentMessage', text: 'mid' },
      { id: 'cL', type: 'commandExecution', command: 'ls', status: 'inProgress' },
    ] };
    const running = fakeRpc(meta, { late: lateTurn });
    const live = await readThreadTail(running, 'T', { anchors: new Set(['aL']) });
    const wholeLive = await readThread(fakeRpc(meta, { late: lateTurn }), 'T');
    assert.deepEqual(live.turns, tailOf(wholeLive, 150, 'aL'), '全体を読んだものの後ろと同じ（ターンの時刻も、そのターンの最初のアイテムの時刻）');
    assert.deepEqual(live.turns, [{ id: 'tnLate', status: 'inProgress', startedAt: 999, items: [lateTurn.items[2]] }]);
    assert.deepEqual([live.from.turn.id, live.from.turn.status, live.from.turn.startedAt], ['tnLate', 'inProgress', 999]);
    assert.equal(turnsCalls(running).length, 1, 'ターンの一覧を読み切らない（起点より前に始まったターンで止める）');
    assert.deepEqual(items(running).filter(c => c.params.turnId).map(c => [c.params.turnId, c.params.limit, c.params.sortDirection]), [['tnLate', 1, 'asc']],
      '一覧に無いターンは最初の 1 件だけを読んで時刻を取る');
    t.ok('一覧に載らない走っているターンの返答が起点でも、そのターンを行から作り、ターンの一覧を読み切らない', true);

    // 新しい方からの読みを断る版（-32602）: 以後は前から全体を読む
    const refused = Object.assign(new Error('Invalid params: unknown field `sortDirection`'), { code: -32602 });
    const old = fakeRpc(meta, { fail: (m, p) => (m === 'thread/items/list' && p.sortDirection === 'desc' ? refused : null) });
    const errors = [];
    const log = console.error;
    console.error = (...args) => errors.push(args.join(' '));
    let fallback;
    try { fallback = await readThreadTail(old, 'T', { anchors: new Set(['a140']) }); } finally { console.error = log; }
    assert.equal(fallback.from, null);
    assert.deepEqual({ ...fallback, from: undefined }, { ...expected(meta), from: undefined });
    assert.equal(errors.length, 1, 'ログは 1 行');
    const after = fakeRpc(meta);
    await readThreadTail(after, 'T', { anchors: new Set(['a140']) });
    assert.ok(items(after).every(c => c.params.sortDirection === 'asc'), '以後は新しい方から読もうとしない');
    resetHistoryState();
    t.ok('新しい方からの読みを断る版は全体を前から読み、以後は末尾から読もうとしない', true);

    // legacy・ページ読みを知らない版は 1 回で全体（from: null）
    const legacy = await readThreadTail(fakeRpc({ ...meta, historyMode: 'legacy' }), 'T', { anchors: new Set(['a140']) });
    assert.equal(legacy.from, null);
    assert.equal(legacy.turns.length, 150);
    const unknown = fakeRpc(meta, { paging: false });
    const noPaging = await readThreadTail(unknown, 'T', { anchors: new Set(['a140']) });
    assert.equal(noPaging.from, null);
    assert.equal(noPaging.turns.length, 150);
    resetHistoryState();
    t.ok('legacy のスレッドとページ読みを知らない版は、起点があっても 1 回で全体を読む（from: null）', true);
  }
}
