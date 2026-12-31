import assert from 'node:assert/strict';
import { createDevinMapper } from '../../core/backends/devin-normalize.mjs';
import { createGrokMapper } from '../../core/backends/grok-normalize.mjs';
import { mergeMessages } from '../../core/conversations.mjs';

export const name = 'acp-record-merge';
export const title = 'ACP の再生を記録に重ねても、圧縮で位置がずれた発言を重ねず上書きせず、送った全文でなく原文を残す（#97）';

const HOST = '<host-instructions>\nfixture instruction\n</host-instructions>';
const chunk = (role, text) => ({ sessionUpdate: `${role}_message_chunk`, content: { type: 'text', text } });
const sentOf = shown => `${HOST}\n\n${shown}`;
const tool = (id, result) => [
  { sessionUpdate: 'tool_call', toolCallId: id, title: 'Read file', rawInput: { path: id }, status: 'pending' },
  ...(result ? [{ sessionUpdate: 'tool_call_update', toolCallId: id, status: 'completed', rawOutput: result }] : []),
];
// ターン = 人が書いた分と、返答の ACP の更新の並び
const turnOf = (shown, ...updates) => ({ shown, sent: sentOf(shown), updates: updates.flat().map(u => typeof u === 'string' ? chunk('agent', u) : u) });
// このプロセスが送るターン（エコーは全文を 2 つに割って返す）
function live(mapper, turn) {
  mapper.beginTurn(turn.sent, turn.shown);
  const half = Math.ceil(turn.sent.length / 2);
  mapper.accept(chunk('user', turn.sent.slice(0, half))); mapper.accept(chunk('user', turn.sent.slice(half)));
  for (const update of turn.updates) mapper.accept(update);
  mapper.finish();
  return mapper;
}
// session/load の再生（ネイティブに残っているターンだけ。user は送った全文で返る）
function replay(turns, { sid = 'nid', rows = [] } = {}) {
  const mapper = createDevinMapper(sid);
  for (const update of rows) mapper.accept(update);
  for (const turn of turns) {
    mapper.accept(chunk('user', turn.sent));
    for (const update of turn.updates) mapper.accept(update);
  }
  return mapper;
}
const record = () => ({ base: 0, nativeId: 'nid', messages: [] });
const view = r => r.messages.map(m => [m.role, m.text]);
const uuids = r => r.messages.map(m => m.uuid);

export default function (t) {
  // ---- 圧縮後の位置の再利用: u0/a1/u2/a3 の後、圧縮の再生で 2 ターン目だけが位置 0・1 で返る
  {
    const r = record(), mapper = createDevinMapper('nid');
    const one = turnOf('User original', 'First answer'), two = turnOf('Second original', 'Second answer');
    mergeMessages(r, live(mapper, one).messages(), 'devin');
    mergeMessages(r, live(mapper, two).messages(), 'devin');
    const before = uuids(r);
    mergeMessages(r, replay([two]).messages(), 'devin');
    assert.deepEqual(view(r), [['user', 'User original'], ['assistant', 'First answer'], ['user', 'Second original'], ['assistant', 'Second answer']]);
    assert.deepEqual(uuids(r), before);
    t.ok('圧縮の再生で位置が前にずれても、1 ターン目を上書きせず 4 行を保ち UUID も変えない', true);
    assert.ok(r.messages.every(m => !m.text.includes('fixture instruction') && m.sent === undefined && m.positional === undefined));
    t.ok('ライブと再生のどちらの経路でも、記録の発言は人が書いた分（指示の全文と印は残さない）', true);
  }

  // ---- 正当な同じ本文の繰り返し（「OK」「続けて」と同じ返答）は数を保つ
  {
    const r = record(), mapper = createDevinMapper('nid');
    const ok = turnOf('OK', 'X'), more = turnOf('続けて', 'Y');
    for (const turn of [ok, ok, more, ok]) mergeMessages(r, live(mapper, turn).messages(), 'devin');
    const before = uuids(r), shape = view(r);
    assert.equal(r.messages.length, 8);
    mergeMessages(r, replay([ok, ok, more, ok]).messages(), 'devin');
    assert.deepEqual(view(r), shape); assert.deepEqual(uuids(r), before);
    mergeMessages(r, replay([more, ok]).messages(), 'devin');
    assert.deepEqual(view(r), shape); assert.deepEqual(uuids(r), before);
    mergeMessages(r, replay([ok]).messages(), 'devin');
    assert.deepEqual(view(r), shape); assert.deepEqual(uuids(r), before);
    t.ok('同じ本文のターンは、全部の再生でも圧縮後の一部の再生でも数と UUID を保つ', true);
    // 圧縮で 1 ターンだけ残った会話に、前と同じ「OK」を送ると新しい 2 行が足される（再起動の後の再生でも重ならない）
    const resumed = replay([ok]);
    mergeMessages(r, live(resumed, ok).messages(), 'devin');
    assert.equal(r.messages.length, 10);
    assert.deepEqual(view(r).slice(-2), [['user', 'OK'], ['assistant', 'X']]);
    const after = uuids(r);
    mergeMessages(r, replay([ok, ok]).messages(), 'devin');
    assert.deepEqual(uuids(r), after);
    // ネイティブが全部落とした後（再生が空）の同じ本文のターンも足される
    const empty = createDevinMapper('nid');
    mergeMessages(r, live(empty, ok).messages(), 'devin');
    assert.equal(r.messages.length, 12);
    t.ok('圧縮の後に前と同じ本文の新しいターンを送ると足され、次の再生で重ならない', new Set(uuids(r)).size === 12);
  }

  // ---- ツール付きの返答: 結果は後から埋まり、同じ本文でもツールの違う行は取り違えない
  {
    const r = record(), mapper = createDevinMapper('nid');
    const first = turnOf('read a', tool('ta', null), 'done'), second = turnOf('read b', tool('tb', 'b-result'), 'done');
    mergeMessages(r, live(mapper, first).messages(), 'devin');
    mergeMessages(r, live(mapper, second).messages(), 'devin');
    const before = uuids(r);
    assert.equal(r.messages[1].toolCalls[0].result, null);
    mergeMessages(r, replay([turnOf('read a', tool('ta', 'a-result'), 'done'), second]).messages(), 'devin');
    assert.deepEqual(uuids(r), before);
    assert.equal(r.messages[1].toolCalls[0].result.text, 'a-result');
    mergeMessages(r, replay([second]).messages(), 'devin');
    assert.deepEqual(uuids(r), before);
    assert.deepEqual(r.messages.filter(m => m.toolCalls?.length).map(m => m.toolCalls[0].id), ['ta', 'tb']);
    assert.equal(r.messages.length, 6);
    t.ok('ツールの結果は再生で埋まり、同じ本文でツールの違う返答は別の行のまま保つ', r.messages[1].toolCalls[0].result.text === 'a-result');
  }

  // ---- 修正前の記録（位置の UUID）: 再生の位置の UUID が別の発言の記録の UUID と同じでも上書きしない
  {
    const legacy = (role, i, text) => ({ uuid: `devin:nid:nid:${role}:${i}`, role, text, backend: 'devin', at: null });
    const r = { base: 0, nativeId: 'nid', messages: [legacy('user', 0, 'u0'), legacy('assistant', 1, 'a1'), legacy('user', 2, 'u2'), legacy('assistant', 3, 'a3')] };
    // 圧縮で u0/a1 が落ち、Pleiad の外で u4/a5 が足された再生。位置の UUID は u0・a1・u2・a3 の記録の UUID と同じになる
    const compacted = createDevinMapper('nid');
    for (const update of [chunk('user', 'u2'), chunk('agent', 'a3'), chunk('user', 'u4'), chunk('agent', 'a5')]) compacted.accept(update);
    assert.equal(compacted.messages()[0].uuid, 'nid:user:0');
    mergeMessages(r, compacted.messages(), 'devin');
    assert.deepEqual(view(r), [['user', 'u0'], ['assistant', 'a1'], ['user', 'u2'], ['assistant', 'a3'], ['user', 'u4'], ['assistant', 'a5']]);
    assert.deepEqual(uuids(r).slice(0, 4), ['devin:nid:nid:user:0', 'devin:nid:nid:assistant:1', 'devin:nid:nid:user:2', 'devin:nid:nid:assistant:3']);
    t.ok('修正前の位置の UUID の記録に圧縮の再生が来ても、同じ UUID の別の発言を上書きせず、増えた行は別の UUID で足す', new Set(uuids(r)).size === 6);
    const before = uuids(r);
    mergeMessages(r, compacted.messages(), 'devin');
    t.ok('同じ再生の読み直しで、足した行が重ならない', r.messages.length === 6 && uuids(r).every((u, i) => u === before[i]));
  }

  // ---- 再起動の後の再生（キャッシュの無い mapper）でも原文に戻す。全文が一致したときだけ
  {
    const r = record(), mapper = createDevinMapper('nid');
    const spaced = turnOf('f(a,  b)', 'two spaces'), single = turnOf('f(a, b)', 'one space');
    mergeMessages(r, live(mapper, spaced).messages(), 'devin');
    mergeMessages(r, live(mapper, single).messages(), 'devin');
    const before = uuids(r);
    mergeMessages(r, replay([spaced, single]).messages(), 'devin');
    assert.deepEqual(view(r), [['user', 'f(a,  b)'], ['assistant', 'two spaces'], ['user', 'f(a, b)'], ['assistant', 'one space']]);
    assert.deepEqual(uuids(r), before);
    t.ok('再起動の後の再生でも原文に戻し、空白だけ違う別の本文を取り違えない', true);
    const crlf = { ...single, sent: single.sent.replace(/\n/g, '\r\n') };
    mergeMessages(r, replay([spaced, crlf]).messages(), 'devin');
    t.ok('改行コードだけが違う全文も同じ発言として原文に戻す', r.messages.length === 4 && r.messages[2].text === 'f(a, b)');
    const unknown = turnOf('never recorded', 'reply');
    mergeMessages(r, replay([spaced, single, unknown]).messages(), 'devin');
    t.ok('記録に無いターン（Pleiad の外で打った分）は、送った全文のまま足す（推測で剥がさない）', r.messages.length === 6 && r.messages[4].text === unknown.sent);
  }

  // ---- 引き継ぎの文（バックエンドの切り替え）: 先頭のメモや `!` の結果が付いても原文に戻し、record.injected を消した後の再生でも戻る
  {
    const handoff = 'HANDOFF: read the transcript at C:/x.json\n\nUser: orig';
    const r = { ...record(), injected: handoff, original: 'orig' };
    const mapper = createDevinMapper('nid');
    const note = '<pleiad-note>\nnote\n</pleiad-note>', shell = '$ ls\nfile.txt';
    const plain = turnOf(handoff, 'first'), noted = turnOf(`${shell}\n\n${note}\n\n${handoff}`, 'second');
    mergeMessages(r, live(mapper, plain).messages(), 'devin');
    mergeMessages(r, live(mapper, noted).messages(), 'devin');
    assert.deepEqual(view(r).filter(([role]) => role === 'user'), [['user', 'orig'], ['user', `${shell}\n\n${note}\n\norig`]]);
    t.ok('引き継ぎの文は、メモや `!` の結果が前に付いた行でも原文に戻る', true);
    const before = uuids(r), shape = view(r);
    // 再生の全文（指示 + `!` の結果 + メモ + 引き継ぎの文）は、末尾の引き継ぎの文を書き換える前の全文のハッシュで原文に戻す
    mergeMessages(r, replay([plain, noted]).messages(), 'devin');
    assert.deepEqual(view(r), shape); assert.deepEqual(uuids(r), before);
    t.ok('指示と引き継ぎの文とメモの再生は、引き継ぎの印が残っている間も原文のまま重ならない', true);
    delete r.injected; delete r.original;
    mergeMessages(r, replay([plain, noted]).messages(), 'devin');
    assert.deepEqual(view(r), shape); assert.deepEqual(uuids(r), before);
    t.ok('引き継ぎの印を消した後の再生でも原文のまま', r.messages[0].text === 'orig' && r.messages[2].text === `${shell}\n\n${note}\n\norig`);
    // 修正前の記録（送った全文のまま・ハッシュ無し）に引き継ぎの印が残っていても、再生の行の末尾だけを書き換えて別の行にしない
    const legacy = { ...record(), injected: handoff, original: 'orig', messages: [
      { uuid: 'devin:nid:nid:user:0', role: 'user', text: noted.sent, backend: 'devin' },
      { uuid: 'devin:nid:nid:assistant:1', role: 'assistant', text: 'second', backend: 'devin' }] };
    mergeMessages(legacy, replay([noted]).messages(), 'devin');
    t.ok('修正前の全文の発言は、引き継ぎの印が残っていても再生で重ならない', legacy.messages.length === 2 && legacy.messages[0].text === noted.sent);
    // 修正前の記録が原文（ハッシュ無し）で、指示を足さずに送った引き継ぎの文がそのまま再生で返る
    const bare = { ...record(), injected: handoff, original: 'orig', messages: [
      { uuid: 'devin:nid:nid:user:0', role: 'user', text: 'orig', backend: 'devin' },
      { uuid: 'devin:nid:nid:assistant:1', role: 'assistant', text: 'first', backend: 'devin' }] };
    const unprefixed = createDevinMapper('nid');
    for (const update of [chunk('user', handoff), chunk('agent', 'first')]) unprefixed.accept(update);
    mergeMessages(bare, unprefixed.messages(), 'devin');
    assert.deepEqual(view(bare), [['user', 'orig'], ['assistant', 'first']]);
    t.ok('修正前の原文の発言（ハッシュ無し）は、引き継ぎの文と全文が一致する再生で原文に戻り重ならない', bare.messages[0].uuid === 'devin:nid:nid:user:0');
    const codex = { base: 0, messages: [], injected: 'handoff', original: 'orig' };
    mergeMessages(codex, [{ uuid: 'u', role: 'user', text: 'handoff' }, { uuid: 'v', role: 'user', text: 'note\n\nhandoff' }], 'codex');
    t.ok('ほかのバックエンドの引き継ぎの戻しも同じに効く', codex.messages[0].text === 'orig' && codex.messages[1].text === 'note\n\norig');
  }

  // ---- 途中送信の発言（回の途中の user_message_chunk）も再生で重ならない
  {
    const r = record(), mapper = createDevinMapper('nid');
    const turn = turnOf('start', 'working', chunk('user', 'steer-note'), 'steered');
    mergeMessages(r, live(mapper, turn).messages(), 'devin');
    assert.deepEqual(view(r), [['user', 'start'], ['assistant', 'working'], ['user', 'steer-note'], ['assistant', 'steered']]);
    const before = uuids(r);
    mergeMessages(r, replay([turn]).messages(), 'devin');
    t.ok('途中送信の発言を含むターンも、再生で数と UUID を保つ', r.messages.length === 4 && uuids(r).every((u, i) => u === before[i]));
    // 返答の前に届いた途中送信は、同じ発言の行に続く。再生でも同じ行に続くので、送った全文にも足しておく
    const early = turnOf('begin', chunk('user', 'early-steer'), 'reply');
    mergeMessages(r, live(mapper, early).messages(), 'devin');
    assert.deepEqual(view(r).slice(-2), [['user', 'beginearly-steer'], ['assistant', 'reply']]);
    const grown = uuids(r);
    mergeMessages(r, replay([turn, early]).messages(), 'devin');
    t.ok('返答の前の途中送信を含む発言も、再生で原文のまま重ならない', r.messages.length === 6 && uuids(r).every((u, i) => u === grown[i]));
  }

  // ---- 長い会話: 照合の表を作れない長さでも、時間とメモリを使い切らずに行を失わない
  {
    const turns = Array.from({ length: 3000 }, (_, i) => turnOf(i % 3 ? `step ${i}` : 'OK', i % 2 ? 'X' : `answer ${i}`));
    const r = record();
    mergeMessages(r, replay(turns).messages(), 'devin');
    const before = uuids(r), started = performance.now();
    // 最後に再生にだけある行が来ると、末尾の一致で済まず、残りの照合に回る
    const extra = replay(turns); extra.accept(chunk('user', 'native only'));
    mergeMessages(r, extra.messages(), 'devin');
    const elapsed = performance.now() - started;
    assert.equal(r.messages.length, 6001);
    assert.deepEqual(uuids(r).slice(0, 6000), before);
    t.ok('6000 行の再生の照合を上限の内で終え、全部の行を保って 1 行だけ足す', elapsed < 5000, `${Math.round(elapsed)} ms`);
  }

  // ---- Grok の mapper も同じ形（指示を前に足して送り、再生は位置の UUID）
  {
    const r = record(), mapper = createGrokMapper('nid');
    const one = turnOf('User original', 'First answer'), two = turnOf('Second original', 'Second answer');
    mergeMessages(r, live(mapper, one).messages(), 'grok');
    mergeMessages(r, live(mapper, two).messages(), 'grok');
    const before = uuids(r);
    const replayed = createGrokMapper('nid');
    for (const update of [chunk('user', two.sent), chunk('agent', 'Second answer')]) replayed.accept(update);
    mergeMessages(r, replayed.messages(), 'grok');
    assert.deepEqual(view(r), [['user', 'User original'], ['assistant', 'First answer'], ['user', 'Second original'], ['assistant', 'Second answer']]);
    t.ok('Grok でも、発言は原文で記録し、位置のずれた再生で前の行を上書きしない', uuids(r).every((u, i) => u === before[i]));
  }

  // ---- Grok の途中送信: 再生では包み（The user sent a message while you were working: <user_query>…）に入って返り、
  //      続けて送った分は 1 行につながる。包みを外して 1 通ずつにし、ライブで置いた行と重ねる（読み直しで二重に出さない。Issue #109）
  {
    const wrap = text => `The user sent a message while you were working:\n<user_query>\n${text}\n</user_query>\nIf the user is asking for a response, address the user first. After replying, complete any unfinished tasks from previous turns.`;
    const turn = turnOf('Run the steps');
    const r = record(), mapper = createGrokMapper('nid');
    mapper.beginTurn(turn.sent, turn.shown);
    mapper.accept(chunk('user', turn.sent));
    for (const u of [chunk('agent', 'STEP_A'), ...tool('t1', 'ok')]) mapper.accept(u);
    mapper.injectUser('Instruction X', 'ix');
    for (const u of [chunk('agent', 'STEP_B'), ...tool('t2', 'ok')]) mapper.accept(u);
    mapper.injectUser('Instruction Y', 'iy1');
    mapper.injectUser('Instruction Y', 'iy2');
    mapper.accept(chunk('agent', 'FINISHED'));
    mapper.finish();
    mergeMessages(r, mapper.messages(), 'grok');
    const before = view(r);
    const replayed = createGrokMapper('nid');
    for (const u of [chunk('user', turn.sent), chunk('agent', 'STEP_A'), ...tool('t1', 'ok'), chunk('user', wrap('Instruction X')),
      chunk('agent', 'STEP_B'), ...tool('t2', 'ok'), chunk('user', wrap('Instruction Y') + wrap('Instruction Y')), chunk('agent', 'FINISHED')]) replayed.accept(u);
    mergeMessages(r, replayed.messages(), 'grok');
    assert.deepEqual(view(r), before);
    assert.deepEqual(view(r).filter(([role]) => role === 'user').map(([, text]) => text), ['Run the steps', 'Instruction X', 'Instruction Y', 'Instruction Y']);
    t.ok('Grok の途中送信の再生は、包みを外して 1 通ずつライブの行に重なり、読み直しても同じ指示が二重に出ない', true);
  }

  // ---- Devin: 折り込まれた途中送信がライブでエコーされないとき（実機 2026-11-09）:
  //      途中送信は回の末尾にまとめて立ち、応答は前後の分を 1 行に連結する。再生（折り込みの位置）との併合で、
  //      連結の行は再生の並びを正として外れ、二重に出ない。当たらなかった記録の行は残す原則は、中身が全部
  //      再生側に残る行（=連結の行）には及ばない
  {
    const r = record(), mapper = createDevinMapper('nid');
    const t1 = tool('t1', 'r1'), t2 = tool('t2', 'r2');
    const sent = sentOf('task');
    mapper.beginTurn(sent, 'task');
    mapper.accept(chunk('user', sent));
    mapper.accept(chunk('agent', 'part1'));
    for (const u of t1) mapper.accept(u);
    mapper.queueUser('steer1');            // 受理。Devin は折り込みを user_message_chunk で流さないので、エコーは来ない
    mapper.accept(chunk('agent', 'part2'));
    mapper.queueUser('steer2');
    for (const u of t2) mapper.accept(u);
    mapper.accept(chunk('agent', 'part3'));
    mapper.finish();                       // steer1・steer2 は末尾に立つ
    // 返答は「文・道具・文」の行に分かれ、途中送信はライブでは回の末尾に立つ
    const liveRows = mapper.messages();
    const legacyRows = [
      { ...liveRows[0] },
      { uuid: 'nid:assistant:1', liveUuid: liveRows[1].liveUuid, role: 'assistant', text: 'part1\n\npart2\n\npart3', toolCalls: [{ id: 't1' }, { id: 't2' }], at: null },
      ...liveRows.filter(m => m.role === 'user').slice(1),
    ];
    mergeMessages(r, liveRows, 'devin');
    assert.deepEqual(view(r), [['user', 'task'], ['assistant', 'part1'], ['assistant', ''], ['assistant', 'part2'], ['assistant', ''], ['assistant', 'part3'], ['user', 'steer1'], ['user', 'steer2']]);
    const interleaved = [['user', 'task'], ['assistant', 'part1'], ['assistant', ''], ['user', 'steer1'], ['assistant', 'part2'], ['user', 'steer2'], ['assistant', ''], ['assistant', 'part3']];
    const replayed = createDevinMapper('nid');
    for (const u of [chunk('user', sent), chunk('agent', 'part1'), ...t1, chunk('user', 'steer1'),
      chunk('agent', 'part2'), chunk('user', 'steer2'), ...t2, chunk('agent', 'part3')]) replayed.accept(u);
    const kept = r.messages.map(m => m.uuid);
    mergeMessages(r, replayed.messages(), 'devin');
    assert.deepEqual(view(r), interleaved);
    assert.equal(r.messages[2].toolCalls?.length, 1);
    assert.equal(r.messages[6].toolCalls?.length, 1);
    // 当たった行の uuid は記録のまま。末尾に立っていた途中送信の uuid は、折り込みの位置の行が引き継ぐ
    assert.ok(kept.slice(0, 3).every((u, i) => r.messages[i].uuid === u));
    assert.equal(r.messages[3].uuid, kept[6]); assert.equal(r.messages[5].uuid, kept[7]);
    t.ok('末尾に立った途中送信は、再生の折り込みの位置に直り二重に出ない（uuid は引き継ぐ）', true);
    const before = uuids(r), shape = view(r);
    mergeMessages(r, replayed.messages(), 'devin');
    assert.deepEqual(view(r), shape); assert.deepEqual(uuids(r), before);
    t.ok('直ったあとの再生でも重ならない', true);

    // 分ける前の記録（1 つの行に連結されている形）は、再生の 3 行以上に置き換わり、外れた行の uuid を最初の行が引き継ぐ
    const old = record();
    mergeMessages(old, legacyRows, 'devin');
    const oldUuids = uuids(old);
    assert.deepEqual(view(old), [['user', 'task'], ['assistant', 'part1\n\npart2\n\npart3'], ['user', 'steer1'], ['user', 'steer2']]);
    mergeMessages(old, replayed.messages(), 'devin');
    assert.deepEqual(view(old), interleaved);
    assert.equal(old.messages[1].uuid, oldUuids[1]);
    assert.deepEqual(old.messages.map(m => m.uuid).filter((u, i, all) => all.indexOf(u) !== i), []);
    t.ok('分ける前の連結の行の記録は、再生の行に置き換わり、最初の行が元の uuid を引き継ぐ', true);
    // 修正前の併合で既に二重になった記録（連結の行と再生の行が並ぶ形）も、次の併合で連結の行だけ外れて落ち着く
    const broken = { ...r, messages: structuredClone(r.messages) };
    broken.messages.splice(2, 0, { uuid: 'devin:nid:nid:OLD:assistant:1', role: 'assistant',
      text: 'part1\n\npart2\n\npart3', toolCalls: [{ id: 't1' }, { id: 't2' }], backend: 'devin', at: null });
    mergeMessages(broken, replayed.messages(), 'devin');
    assert.deepEqual(view(broken), shape);
    t.ok('既に二重に記録された会話も、次の併合で連結の行だけ外れて落ち着く', true);
  }

  // ---- 連結の判定が誤って消さないこと:
  //      (a) 1 行との一致（正当な同じ本文の繰り返し。圧縮で片方だけ残った再生でも、もう片方の記録を消さない）
  //      (b) 中身が再生の行と違う行（連結ではない行）は残る
  {
    const r = record(), mapper = createDevinMapper('nid');
    const ok2 = turnOf('go', 'same answer');
    mergeMessages(r, live(mapper, ok2).messages(), 'devin');
    mergeMessages(r, live(mapper, ok2).messages(), 'devin');
    mergeMessages(r, replay([ok2]).messages(), 'devin');   // 1 ターン分の再生（もう 1 ターンは圧縮で落ちた形）
    t.ok('同じ本文の発言が 1 行の再生と一致しても、記録の行は消えない', r.messages.length === 4);
    // 連結ではない行（再生の行に無い中身を持つ）は残る
    const r2 = record(), m2 = createDevinMapper('nid');
    mergeMessages(r2, live(m2, turnOf('q', 'alpha beta gamma')).messages(), 'devin');
    const partial = createDevinMapper('nid');
    for (const u of [chunk('user', sentOf('q')), chunk('agent', 'alpha'), chunk('user', 'mid'), chunk('agent', 'beta')]) partial.accept(u);
    mergeMessages(r2, partial.messages(), 'devin');
    const texts = r2.messages.map(m => m.text);
    t.ok('再生の断片で埋め尽くせない行は残る（"alpha beta gamma" は alpha+beta では作れない）',
      texts.includes('alpha beta gamma') && texts.includes('mid'));
  }

  // 改行を本文と区切りのどちらに取るかは次の断片で決まる。末尾の改行は区切りにできない。
  {
    const r = record();
    r.messages.push(
      { uuid: 'joined', role: 'assistant', text: 'OK\r\nOK', thinking: 'x\r\n\r\ny', at: 42, toolCalls: [{ id: 't' }] },
      { uuid: 'keep', role: 'assistant', text: 'OK\nOK\n', thinking: 'x\n\ny', toolCalls: [{ id: 't' }] },
    );
    mergeMessages(r, [
      { uuid: 'a', positional: true, role: 'assistant', text: 'OK', thinking: 'x' },
      { uuid: 'b', positional: true, role: 'assistant', text: '', toolCalls: [{ id: 't' }] },
      { uuid: 'c', positional: true, role: 'assistant', text: '\nOK', thinking: 'y' },
    ], 'devin');
    assert.deepEqual(uuids(r), ['keep', 'joined', 'devin:nid:b', 'devin:nid:c']);
    assert.equal(r.messages[1].at, 42);
    t.ok('空の断片を挟んで本文と考えた内容がそれぞれ一致する行だけを置き換える', true);
  }

  // 半分はツールが再生に無く、残りはツールがそろうが考えた内容が一致しない。
  {
    const replayCount = 160, oldCount = 1000;
    const r = record();
    for (let i = 0; i < oldCount; i++) r.messages.push({
      uuid: `devin:nid:old:${i}`, role: 'assistant', text: '', thinking: `old-${i}`,
      toolCalls: i % 2 ? [{ id: `old-tool-${i}` }] : [{ id: 'replay-tool-0' }, { id: 'replay-tool-1' }],
      backend: 'devin', at: null,
    });
    const rows = Array.from({ length: replayCount }, (_, i) => ({
      uuid: `nid:assistant:${i}`, positional: true, role: 'assistant', text: '', thinking: `replay-${i}`,
      toolCalls: [{ id: `replay-tool-${i}` }], at: null,
    }));
    const stats = { comparisons: 0 };
    mergeMessages(r, rows, 'devin', stats);
    assert.equal(r.messages.length, oldCount + replayCount);
    t.ok('本文の無い行が 1,000 件残る併合でも、連結の判定の比較を行数にほぼ比例した回数で終える',
      stats.comparisons > 0 && stats.comparisons <= oldCount * replayCount, `${stats.comparisons} comparisons`);
  }
}
