// Grok・Devin の返答は Claude と同じ「文・道具・文」の行に分けて持つ（2026-12）。
// 1 行にまとめると、履歴の画面（1 行を「考えた内容 → 道具 → 本文」の順に描く）が再読込のとき道具を本文の上へ移し、
// 流れている最中の画面（2 つの吹き出し）と食い違った。ここでは行の分け方・uuid・text.end の順・委譲の結果・
// 末尾の「書いている」の行の後の見出しを検査する。LLM も CLI も呼ばない
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createDevinMapper } from '../../core/backends/devin-normalize.mjs';
import { createGrokMapper } from '../../core/backends/grok-normalize.mjs';
import { finalReply } from '../../core/agent-tasks.mjs';
import { createLiveTurn } from '../../web/live-turn.mjs';

export const name = 'acp-bubble-split';
export const title = 'Grok・Devin の返答は「文・道具・文」の行に分かれ、流れている最中と再読込で同じ並びになる';

const chunk = (role, text) => ({ sessionUpdate: `${role}_message_chunk`, content: { type: 'text', text } });
const call = id => ({ sessionUpdate: 'tool_call', toolCallId: id, title: 'Read file', rawInput: { path: id }, status: 'running' });
const done = id => ({ sessionUpdate: 'tool_call_update', toolCallId: id, status: 'completed', rawOutput: 'ok' });
const FIRST = '確認します。', LAST = '結果は問題ありません。';
const updates = [chunk('agent', FIRST), call('t1'), done('t1'), chunk('agent', LAST)];
const mappers = [
  ['Devin', (sid, emit) => createDevinMapper(sid, emit)],
  ['Grok', (sid, emit) => createGrokMapper(sid, emit)],
  ['Grok（名前空間つき）', (sid, emit) => createGrokMapper(sid, emit, { messageNamespace: 'ns' })],
];

/** 進行中の発言を実際に作らせ、直前の行から cont（続き）が決まるかを見る */
function continuationProbe(thread) {
  const continuations = [];
  const live = createLiveTurn({
    thread, log: thread,
    isRunning: () => true, stopping: () => false, behind: () => null, backgroundCounts: () => ({ live: 0 }),
    turnStart: () => null,
    aiMsg: (opts) => { continuations.push(Boolean(opts.cont)); const node = thread.ownerDocument.createElement('div'); node.className = 'm ai'; return node; },
    placeRow: (node) => { const wrap = thread.ownerDocument.createElement('div'); wrap.className = 'mw'; wrap.dataset.live = '1'; wrap.append(node); thread.append(wrap); },
    atBottom: () => false, followBottom: () => {}, relayout: () => {}, onActivity: () => {}, stopComputer: () => {},
    replaying: () => false, painting: () => false, nextSeq: () => continuations.length,
  });
  return { live, continuations };
}

export default function (t) {
  for (const [label, create] of mappers) {
    const ns = label.includes('名前空間') ? 'ns:' : '';
    const events = [], live = create('s', e => events.push(e));
    live.beginTurn('見て');
    for (const u of updates) live.accept(u);
    live.finish();
    const rows = live.messages();
    assert.deepEqual(rows.map(m => [m.role, m.text, (m.toolCalls ?? []).map(c => c.id)]),
      [['user', '見て', []], ['assistant', FIRST, []], ['assistant', '', ['t1']], ['assistant', LAST, []]]);
    t.ok(`${label}: 文・道具・文が 3 つの行になり、道具の行は本文を持たない`, true);
    // 1 件目の番号は今までのまま（既存の会話の uuid を変えない）。2 件目以降にだけ印が付く
    assert.deepEqual(rows.map(m => m.uuid), [`s:${ns}user:0`, `s:${ns}assistant:1`, `s:${ns}assistant:1:2`, `s:${ns}assistant:1:3`]);
    t.ok(`${label}: 1 件目の uuid は今までと同じで、2 件目以降にだけ印が付く`, true);

    // 流れる順: 文 → 行を閉じる → 道具の行（行を閉じる）→ 道具 → 文 → 行を閉じる。Claude と同じ
    const order = events.filter(e => ['text.delta', 'text.end', 'tool.start'].includes(e.type)).map(e => e.type === 'text.delta' ? e.text : e.type === 'text.end' ? `end:${e.uuid}` : `tool:${e.id}`);
    assert.deepEqual(order, [FIRST, `end:s:${ns}assistant:1`, `end:s:${ns}assistant:1:2`, 'tool:t1', LAST, `end:s:${ns}assistant:1:3`]);
    t.ok(`${label}: 流れる順は「文・行の区切り・道具・文・行の区切り」で、区切りは行の uuid を持つ`, true);
    assert.ok(events.filter(e => e.type === 'text.end').every(e => e.liveUuid && e.liveUuid !== e.uuid));
    t.ok(`${label}: 行の区切りは、ホスト記録に重ねるための liveUuid を持つ`, true);

    // 再読込（session/load の再生）でも同じ行・同じ uuid
    const replay = create('s');
    replay.accept(chunk('user', '見て'));
    for (const u of updates) replay.accept(u);
    assert.deepEqual(replay.messages().map(m => m.uuid), rows.map(m => m.uuid));
    assert.deepEqual(replay.messages().map(m => [m.role, m.text, (m.toolCalls ?? []).map(c => c.id)]), rows.map(m => [m.role, m.text, (m.toolCalls ?? []).map(c => c.id)]));
    t.ok(`${label}: 再生の行は流れていたときと同じ行・同じ uuid（再読込で順序が入れ替わらない）`, true);

    // 次の発言の uuid の番号は分けた行の数に引きずられない（分ける前の記録の uuid と同じ）
    live.beginTurn('次');
    live.accept(chunk('agent', '了解'));
    live.finish();
    assert.deepEqual(live.messages().slice(-2).map(m => m.uuid), [`s:${ns}user:2`, `s:${ns}assistant:3`]);
    t.ok(`${label}: あとの発言の uuid は今までと同じ番号のまま`, true);

    // 委譲の結果は、最後の道具の後の本文だけ（Claude と同じ）
    t.ok(`${label}: 委譲の結果は最後の道具の後の本文だけ`, finalReply(rows) === LAST, JSON.stringify(finalReply(rows)));

    // 思考は道具の後なら次の行へ。前なら道具と同じ行
    const think = create('s'), thought = text => ({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text } });
    think.accept(chunk('user', 'x')); think.accept(thought('先に考える')); think.accept(call('a')); think.accept(done('a'));
    think.accept(thought('結果を見て考える')); think.accept(chunk('agent', '以上'));
    assert.deepEqual(think.messages().slice(1).map(m => [m.thinking ?? null, m.text, (m.toolCalls ?? []).length]),
      [['先に考える', '', 1], ['結果を見て考える', '以上', 0]]);
    t.ok(`${label}: 道具の前の思考は道具と同じ行、道具の後の思考は次の行`, true);

    // 道具の行でターンが終わるとき（finish()）、text.end が二重に出ないこと（文 → 道具 / 思考 → 道具）
    const endAfterTextEvents = [], endAfterText = create('s', e => endAfterTextEvents.push(e));
    endAfterText.beginTurn('実行して');
    endAfterText.accept(chunk('agent', FIRST));
    endAfterText.accept(call('t1'));
    endAfterText.accept(done('t1'));
    endAfterText.finish();
    assert.deepEqual(endAfterTextEvents.filter(e => e.type === 'text.end').map(e => e.uuid),
      [`s:${ns}assistant:1`, `s:${ns}assistant:1:2`]);
    t.ok(`${label}: 文 → 道具で終了（finish）しても text.end が各行 1 回だけ`, true);

    const endAfterThinkEvents = [], endAfterThink = create('s', e => endAfterThinkEvents.push(e));
    endAfterThink.beginTurn('考えて実行');
    endAfterThink.accept(thought('先に考える'));
    endAfterThink.accept(call('t1'));
    endAfterThink.accept(done('t1'));
    endAfterThink.finish();
    assert.deepEqual(endAfterThinkEvents.filter(e => e.type === 'text.end').map(e => e.uuid),
      [`s:${ns}assistant:1`]);
    t.ok(`${label}: 思考 → 道具で終了（finish）しても text.end が 1 回だけ`, true);
  }

  // ---- 流れている最中の画面: 直前の発言が AI なら見出しを繰り返さない。末尾の「書いている」の行は発言ではないので飛ばす
  const dom = new JSDOM('<div id="thread"></div>');
  const { document } = dom.window;
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: document, configurable: true, writable: true });
  try {
    const thread = document.getElementById('thread');
    const probe = continuationProbe(thread);
    const row = (cls, wrap = '') => {
      const mw = document.createElement('div'); mw.className = `mw ${wrap}`.trim();
      const m = document.createElement('div'); m.className = `m ${cls}`;
      mw.append(m); thread.append(mw); return mw;
    };
    const fresh = () => { for (const node of thread.querySelectorAll('[data-live]')) node.remove(); probe.live.turnEl = null; probe.live.ensureTurnEl(); return probe.continuations.at(-1); };
    row('user');
    t.ok('直前が人の発言なら続きではない', fresh() === false);
    row('ai');
    t.ok('直前が AI の発言なら続き（見出しを繰り返さない）', fresh() === true);
    row('activity', 'activity');
    t.ok('末尾が「書いている」の行でも、その前の AI の発言を続きとして扱う（2 つ目以降の発言に見出しを付け直さない）', fresh() === true);
    thread.replaceChildren(); row('user'); row('activity', 'activity');
    t.ok('「書いている」の行の前が人の発言なら続きではない', fresh() === false);
    thread.replaceChildren(); row('activity', 'activity');
    t.ok('「書いている」の行だけなら続きではない', fresh() === false);
  } finally {
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else delete globalThis.document;
    dom.window.close();
  }
}
