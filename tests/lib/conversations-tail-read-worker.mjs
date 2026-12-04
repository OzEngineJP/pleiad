// 記録の層（core/conversations.mjs の wrapBackend）の、末尾だけを読むバックエンド（native.readTail。Codex）の約束。
// 同じ作り物の 2 つ（A: readTail あり＝記録の最後の返答から後ろだけを読む、B: readTail なし＝毎回全体を読む）に同じ操作を重ね、
// 記録・返す発言・圧縮の境目が毎回同じになるか（末尾だけを重ねても行が重複・欠落しないか）を比べる。A がどの読みを使ったかも見る。
// tests/unit/conversations-tail-read.mjs が別のプロセスで走らせる（データ置き場を AGENT_HOST_DATA で作業用に向ける。core/store.mjs が読み込み時に決める）
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-tail-read-contract-'));
process.env.AGENT_HOST_DATA = scratch;
const { createConversation, conversation, wrapBackend, closeConversations } = await import('../../core/conversations.mjs');
const { t: translate } = await import('../../core/i18n.mjs');

const START = Date.parse('2026-11-01T00:00:00.000Z');

/**
 * Codex の作り物。会話（スレッド）はターンの並びで、ターンは行（発言）と圧縮の印を持つ。
 * readTail は core/backends/codex.mjs の readTail と同じ形を返す（後ろから anchors の返答を探し、当たればその後ろだけ。当たらなければ全体で from: null）。
 * 読みの種類を calls に残す（'full'・'tail' は readTail、'getMessages'・'compactions' は全体を読む古い入口）。
 * reuseIds: 'all' はターンをまたいで同じ item id を使い回す版、'early' は返答だけ一意で、人の発言・ツールの行の id を使い回す版
 */
function makeNative(label, { tail = true, reuseIds = null } = {}) {
  const threads = new Map();
  const calls = [];
  let threadSeq = 0, turnSeq = 0, compactionSeq = 0;
  const thread = (id) => {
    const found = threads.get(id);
    if (!found) throw new Error(`no thread ${id}`);
    return found;
  };
  // 全体の行と圧縮の印（position は印の後ろの行の番号。codex.mjs の historyWithCompactions と同じ当て方）
  const flatten = (nativeId) => {
    const rows = [], turnOf = [], marks = [];
    for (const turn of thread(nativeId).turns) for (const item of turn.items) {
      if (item.compaction) marks.push({ id: item.compaction, turnId: turn.id, at: turn.at, position: rows.length });
      else { rows.push(item.row); turnOf.push(turn.id); }
    }
    return { rows, turnOf, marks };
  };
  const boundary = (mark, rows) => ({ id: `native:${mark.id}`, nativeId: mark.id, turnId: mark.turnId, phase: 'complete', trigger: 'auto',
    atEstimated: true, at: Date.parse(mark.at), beforeMessageId: rows[mark.position]?.uuid ?? null, afterMessageId: rows[mark.position - 1]?.uuid ?? null });
  const isReply = (row) => row.role === 'assistant' && !row.uuid.endsWith('-thinking');
  const native = {
    id: 'codex',
    capabilities: { rewind: 'thread' },
    forkBefore: true,
    calls,
    midTurn: null,
    async getSession(nativeId) { return threads.has(nativeId) ? { sessionId: nativeId, title: null } : null; },
    async getMessages(nativeId) {
      calls.push('getMessages');
      return structuredClone(flatten(nativeId).rows);
    },
    async getCompactions(nativeId) {
      calls.push('compactions');
      const { rows, marks } = flatten(nativeId);
      return marks.map(mark => boundary(mark, rows));
    },
    async readTail(nativeId, { anchors = [] } = {}) {
      const { rows, turnOf, marks } = flatten(nativeId);
      const wanted = new Set(anchors);
      let at = -1;
      for (let i = rows.length - 1; wanted.size && i >= 0; i--) if (rows[i].role === 'assistant' && wanted.has(rows[i].uuid)) { at = i; break; }
      calls.push(at < 0 ? 'full' : 'tail');
      const replies = (from) => rows.flatMap((row, i) => i >= from && isReply(row) ? [[row.uuid, turnOf[i]]] : []);
      if (at < 0) return { messages: structuredClone(rows), compactions: marks.map(mark => boundary(mark, rows)), from: null, replies: replies(0) };
      return { messages: structuredClone(rows.slice(at + 1)), compactions: marks.filter(mark => mark.position > at).map(mark => boundary(mark, rows)),
        from: { id: rows[at].uuid, text: rows[at].text, at: rows[at].at, turn: turnOf[at] }, replies: replies(at) };
    },
    async runTurn(args) {
      let nativeId = args.sessionId;
      if (!nativeId) {
        nativeId = `thr${label}${++threadSeq}`;
        threads.set(nativeId, { turns: [] });
      }
      args.emit({ type: 'session', sessionId: nativeId });
      const prompt = String(args.prompt);
      // 何も残さないターン（プロンプトを渡す前に終わった）
      if (prompt === 'empty') return { done: true };
      const n = ++turnSeq;
      const turn = { id: `turn${n}`, at: new Date(START + n * 60_000).toISOString(), items: [] };
      thread(nativeId).turns.push(turn);
      const id = (kind) => reuseIds === 'all' || (reuseIds === 'early' && kind !== 'r') ? kind : `${kind}${n}`;
      const row = (fields) => { const value = { at: turn.at, ...fields }; turn.items.push({ row: value }); return value; };
      row({ role: 'user', uuid: id('u'), text: prompt });
      const call = { id: id('c'), name: 'Bash', input: { command: `echo ${prompt}` } };
      // ターンの途中に会話を読む: 'mid-tool' はツールの結果がまだ無いところ（ツールの後に本文が続く行。返答の行の形でも起点にしない）、
      // 'mid-text' は返答を書いている途中
      if (prompt === 'mid-tool') {
        row({ role: 'assistant', uuid: id('t'), text: 'checking', tools: ['Bash'], toolCalls: [call], textAfterTools: true });
        await native.midTurn?.();
      } else row({ role: 'assistant', uuid: id('t'), text: '', tools: ['Bash'], toolCalls: [call] });
      call.result = { text: `ok ${prompt}` };
      if (prompt === 'mid-text') {
        const partial = row({ role: 'assistant', uuid: id('p'), text: 'partial te' });
        await native.midTurn?.();
        partial.text = 'partial text done';
      }
      row({ role: 'assistant', uuid: id('r'), text: `done: ${prompt}` });
      // 返答の後の思考（codex.mjs の `${turn.id}-thinking` の行）
      if (prompt.includes('think')) row({ role: 'assistant', uuid: `${turn.id}-thinking`, text: '', thinking: 'after the reply' });
      return { done: true };
    },
    // 今の最後のターンの終わりに、圧縮の印を置く（自動の圧縮）
    addCompaction(nativeId) {
      thread(nativeId).turns.at(-1).items.push({ compaction: `cmp${++compactionSeq}` });
    },
    // Codex の thread/rollback と同じく、その発言のターンから後ろを捨てる
    async rewind(nativeId, { beforeMessageId }) {
      const turns = thread(nativeId).turns;
      const at = turns.findIndex(turn => turn.items.some(item => item.row?.uuid === beforeMessageId));
      if (at < 0) throw new Error(`no message ${beforeMessageId}`);
      turns.length = at;
      return { sessionId: nativeId };
    },
    // thread/fork と同じく、その発言のターンの手前までを、同じ item id のまま新しいスレッドへ写す
    async fork(nativeId, { beforeMessageId } = {}) {
      const turns = thread(nativeId).turns;
      const at = beforeMessageId ? turns.findIndex(turn => turn.items.some(item => item.row?.uuid === beforeMessageId)) : turns.length;
      if (at < 0) throw new Error(`no message ${beforeMessageId}`);
      const child = `thr${label}${++threadSeq}`;
      threads.set(child, { turns: structuredClone(turns.slice(0, at)) });
      return { sessionId: child };
    },
  };
  if (!tail) delete native.readTail;
  return native;
}

async function pair(options = {}) {
  const sides = [];
  for (const label of ['A', 'B']) {
    const native = makeNative(label, { ...options, tail: label === 'A' });
    const wrapped = wrapBackend(native);
    sides.push({ label, native, wrapped, id: await createConversation(native, {}) });
  }
  return sides;
}

// A のスレッドの id（thrA1）を B の id（thrB1）に揃えて比べる（同じ操作なら同じ番号になる）
const norm = (value) => JSON.parse(JSON.stringify(value ?? null).replaceAll('thrA', 'thrB'));
const turnArgs = (side, prompt) => ({ sessionId: side.id, prompt, cwd: scratch, signal: new AbortController().signal,
  emit: () => {}, askPermission: async () => ({ allow: true }) });
const userUuid = async (side, text) => (await conversation(side.id)).messages.find(m => m.role === 'user' && m.text === text)?.uuid;

/** 両方に同じ操作をして、A の読みの種類を返す */
async function step(sides, run) {
  const from = sides[0].native.calls.length;
  const results = [];
  for (const side of sides) results.push(await run(side));
  return { calls: sides[0].native.calls.slice(from), results };
}

/**
 * 今の記録（読む前）・会話を開いたときの発言・読んだ後の記録・圧縮の境目が、A と B で同じか。A の読みの種類も確かめる。
 * unique: 行の uuid が一意か（id を使い回す版は、全体を読んだときから重なる）
 */
async function same(sides, name, expected = ['tail'], { unique = true } = {}) {
  const { calls, results } = await step(sides, async (side) => {
    const before = structuredClone((await conversation(side.id)).messages);
    const shown = await side.wrapped.getMessages(side.id);
    const after = structuredClone((await conversation(side.id)).messages);
    return { before, shown, after, compactions: await side.wrapped.getCompactions(side.id) };
  });
  assert.deepEqual(calls, expected, `${name}: 末尾から読む側の読み`);
  const [a, b] = results;
  for (const key of ['before', 'shown', 'after', 'compactions']) assert.deepEqual(norm(a[key]), b[key], `${name}: ${key} が全体を読む側と違う`);
  const uuids = b.after.map(m => m.uuid);
  assert.ok(uuids.every(Boolean), `${name}: uuid の無い行`);
  if (unique) assert.equal(new Set(uuids).size, uuids.length, `${name}: 行が重複した`);
  return b;
}

const users = (view) => view.after.filter(m => m.role === 'user').map(m => m.text);

/** ターン・途中の読み・圧縮・巻き戻し・分岐・書き換わった起点・再起動を重ねて、毎回同じか */
async function differentialContracts() {
  const sides = await pair();
  let turn = await step(sides, side => side.wrapped.runTurn(turnArgs(side, 'first')));
  assert.deepEqual(turn.calls, ['full'], '最初のターンの終わりは全体を読む（起点がまだ無い）');
  await same(sides, '最初のターンの後');
  turn = await step(sides, side => side.wrapped.runTurn(turnArgs(side, 'second think')));
  assert.deepEqual(turn.calls, ['tail'], '次のターンの終わりは末尾だけ');
  await same(sides, '返答の後に思考の行があるターンの後');

  // 圧縮: ターンの終わりに印を置き、次のターンの前と後で境目を比べる（後ろの行は次のターンで決まる）
  for (const side of sides) side.native.addCompaction((await conversation(side.id)).nativeId);
  let view = await same(sides, '圧縮の直後（後ろの行がまだ無い）');
  assert.equal(view.compactions.length, 1);
  assert.equal(view.compactions[0].beforeMessageId, null);
  await step(sides, side => side.wrapped.runTurn(turnArgs(side, 'third')));
  view = await same(sides, '圧縮の後のターン');
  assert.ok(view.compactions[0].beforeMessageId?.endsWith(':u3'), '境目の後ろの行が次のターンの人の発言に決まる');

  // ターンの途中に会話を開く（ツールの結果がまだ無い・返答を書いている途中）
  const mid = new Map();
  for (const side of sides) side.native.midTurn = async () => { mid.set(side.label, await side.wrapped.getMessages(side.id)); };
  turn = await step(sides, side => side.wrapped.runTurn(turnArgs(side, 'mid-tool')));
  assert.deepEqual(turn.calls, ['tail', 'tail'], '結果の無いツールの行は起点にせず、ターンの終わりに読み直して直す');
  assert.deepEqual(norm(mid.get('A')), mid.get('B'), 'ツールの途中に開いた発言');
  await same(sides, 'ツールの途中に読んだターンの後');
  turn = await step(sides, side => side.wrapped.runTurn(turnArgs(side, 'mid-text')));
  assert.deepEqual(turn.calls, ['tail', 'tail', 'full'], '書きかけの返答を起点にしたら、本文が合わないので全体を読み直して直す');
  assert.deepEqual(norm(mid.get('A')), mid.get('B'), '返答の途中に開いた発言');
  view = await same(sides, '返答の途中に読んだターンの後');
  assert.ok(view.after.some(m => m.text === 'partial text done') && !view.after.some(m => m.text === 'partial te'), '書きかけの返答が書き終えた本文に直る');
  for (const side of sides) side.native.midTurn = null;

  // 巻き戻し（Codex は thread/rollback。記録を切り、末尾読みの起点を捨てる）
  const rewind = await step(sides, async side => side.wrapped.rewind(side.id, { beforeMessageId: await userUuid(side, 'third') }));
  assert.deepEqual(rewind.results.map(r => r.mode), ['thread', 'thread']);
  assert.deepEqual(rewind.calls, ['tail'], '巻き戻しの確かめの読みは末尾だけ');
  view = await same(sides, '巻き戻しの後', ['full']);
  assert.deepEqual(users(view), ['first', 'second think']);
  assert.equal(view.compactions.length, 1, '巻き戻した手前の圧縮は残る');
  await step(sides, side => side.wrapped.runTurn(turnArgs(side, 'fourth')));
  await same(sides, '巻き戻しの後のターン');

  // 分岐（ネイティブの thread/fork。子は親の uuid を継ぐ: forkIds）
  const fork = await step(sides, async side => side.wrapped.fork(side.id, { beforeMessageId: await userUuid(side, 'fourth') }));
  assert.deepEqual(fork.calls, ['tail'], '分岐の前の親の読みは末尾だけ');
  const children = sides.map((side, i) => ({ ...side, id: fork.results[i].sessionId }));
  view = await same(children, '分岐した子を最初に開く', ['full']);
  assert.deepEqual(users(view), ['first', 'second think']);
  await step(children, side => side.wrapped.runTurn(turnArgs(side, 'child one')));
  view = await same(children, '分岐した子のターンの後');
  assert.deepEqual(users(view), ['first', 'second think', 'child one']);
  view = await same(sides, '分岐の後の親');
  assert.deepEqual(users(view), ['first', 'second think', 'fourth']);

  // 記録の起点の行が書き換わっていたら（ネイティブと合わない）、末尾を重ねずに全体を読み直して直す
  for (const side of sides) (await conversation(side.id)).messages.findLast(m => m.text === 'done: fourth').text = 'tampered';
  view = await same(sides, '起点の本文が合わない', ['tail', 'full']);
  assert.ok(view.after.some(m => m.text === 'done: fourth') && !view.after.some(m => m.text === 'tampered'), '書き換わった起点が直る');

  // 再起動（記録を読み込み直す）の後も、覚えた起点から末尾だけを読む
  await step(sides, side => side.wrapped.runTurn(turnArgs(side, 'fifth')));
  await closeConversations();
  view = await same(sides, '読み込み直した後');
  assert.deepEqual(users(view), ['first', 'second think', 'fourth', 'fifth']);
  assert.ok(!sides[0].native.calls.includes('compactions'), '圧縮の境目は覚えた一覧を使い、全体を読み直さない');
  assert.ok(!sides[0].native.calls.includes('getMessages'), '末尾から読めるバックエンドは古い入口で全体を読まない');
  console.log('differential contracts passed');
}

/** 何も残さないターン: 最初のターンなら採用を戻して historyUnreadable、末尾だけを読んだ後なら空ではない */
async function emptyTurnContracts() {
  const sides = await pair();
  for (const side of sides) {
    await assert.rejects(side.wrapped.runTurn(turnArgs(side, 'empty')), { message: translate('conversations.historyUnreadable') });
    assert.equal((await conversation(side.id)).nativeId, null, `${side.label}: 何も残らなかった会話の採用を戻す`);
  }
  await step(sides, side => side.wrapped.runTurn(turnArgs(side, 'first')));
  await same(sides, '採用を戻した後の最初のターン');
  const empty = await step(sides, side => side.wrapped.runTurn(turnArgs(side, 'empty')));
  assert.deepEqual(empty.calls, ['tail'], '空のターンの終わりも末尾だけ（新しい行が無いのは空ではない）');
  await same(sides, '空のターンの後');
  console.log('empty turn contracts passed');
}

/** item id を使い回す版: 新しい行があるときは、当たった起点のターンか後ろの行の id が合わないので全体を読み直す */
async function reusedIdContracts() {
  for (const reuseIds of ['all', 'early']) {
    const sides = await pair({ reuseIds });
    await step(sides, side => side.wrapped.runTurn(turnArgs(side, 'one')));
    await same(sides, `${reuseIds}: 最初のターンの後`, ['tail'], { unique: false });
    for (const prompt of ['two', 'three']) {
      const turn = await step(sides, side => side.wrapped.runTurn(turnArgs(side, prompt)));
      assert.deepEqual(turn.calls, ['tail', 'full'], `${reuseIds}: ${prompt} の終わりは全体を読み直す`);
      await same(sides, `${reuseIds}: ${prompt} の後`, ['tail'], { unique: false });
    }
    const view = await same(sides, `${reuseIds}: 開き直し`, ['tail'], { unique: false });
    assert.deepEqual(users(view), ['one', 'two', 'three']);
  }
  console.log('reused id contracts passed');
}

try {
  await differentialContracts();
  await emptyTurnContracts();
  await reusedIdContracts();
} finally {
  // データ置き場を消す前に DB の接続を離す（Windows は開いたままのファイルを消せない）
  await closeConversations();
  (await import('../../core/store.mjs')).closeStore();
  await fs.rm(scratch, { recursive: true, force: true });
}
