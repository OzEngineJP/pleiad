import assert from 'node:assert/strict';
import { createDevinMapper, MAX_DEVIN_TOOL_CHARS } from '../../core/backends/devin-normalize.mjs';

export const name = 'devin-normalize';
export const title = 'Devin ACP replay と本文・思考・ツールを同じ正規化履歴へ写し、再読込で UUID を保つ';
const chunk = (role, text) => ({ sessionUpdate: `${role}_message_chunk`, content: { type: 'text', text } });
export default function (t) {
  const events = [], live = createDevinMapper('s', e => events.push(e));
  live.beginTurn('hello'); live.accept(chunk('user', 'hel')); live.accept(chunk('user', 'lo'));
  live.accept({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'think' } });
  live.accept({ sessionUpdate: 'tool_call', toolCallId: 'tool', title: 'Read file', rawInput: { path: 'test' }, status: 'running' });
  live.accept({ sessionUpdate: 'tool_call_update', toolCallId: 'tool', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'result' } }] });
  live.accept(chunk('agent', '日本語')); live.accept(chunk('agent', '🙂')); live.finish();
  const first = live.messages();
  // 道具の後の本文は別の行（Claude と同じ「考えた内容・道具」の行と「本文」の行）。履歴の画面が道具を本文の上へ移さない
  assert.deepEqual(first.map(m => [m.role, m.text]), [['user', 'hello'], ['assistant', ''], ['assistant', '日本語🙂']]);
  t.ok('入力の echo を重複させず、本文はチャンクを連結する', true);
  t.ok('思考とツールの入出力は既存 backend の履歴形式に合う', first[1].thinking === 'think' && first[1].toolCalls[0].input.path === 'test' && first[1].toolCalls[0].result.text === 'result' && !first[2].toolCalls);
  t.ok('本文・思考・ツールと本文の区切りを逐次流す', ['text.delta', 'thinking.start', 'thinking.delta', 'tool.start', 'tool.result', 'text.end'].every(type => events.some(e => e.type === type)));
  const replayEvents = [], replay = createDevinMapper('s', e => replayEvents.push(e));
  replay.accept(chunk('user', 'hello')); replay.accept({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'think' } });
  replay.accept({ sessionUpdate: 'tool_call', toolCallId: 'tool', title: 'Read file', rawInput: { path: 'test' } });
  replay.accept({ sessionUpdate: 'tool_call_update', toolCallId: 'tool', status: 'completed', rawOutput: 'result' });
  replay.accept(chunk('agent', '日本語🙂'));
  const content = rows => rows.map(({ uuid, liveUuid, at, sent, positional, ...m }) => m);
  assert.deepEqual(content(replay.messages()), content(first));
  t.ok('replay はライブの出来事を出さず同じ履歴を再現し、再生の行に位置の印を付ける', replayEvents.length === 0
    && replay.messages().every(m => m.positional && !m.liveUuid) && first.every(m => !m.positional && m.liveUuid));
  // ホスト記録の無いネイティブの会話は uuid をそのまま使うので、ライブで出た行と後の再生の行は同じ uuid になる
  t.ok('ライブの行と再生の行は、同じ位置なら同じ uuid になる', replay.messages().every((m, i) => m.uuid === first[i].uuid));
  const replayed = replay.messages().map(m => m.uuid);
  replay.beginTurn('next'); replay.accept(chunk('agent', 'answer')); replay.finish();
  replay.beginTurn('next'); replay.accept(chunk('agent', 'answer')); replay.finish();
  const continued = replay.messages();
  const again = createDevinMapper('s');
  again.accept(chunk('user', 'hello')); again.accept({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'think' } });
  again.accept({ sessionUpdate: 'tool_call', toolCallId: 'tool', title: 'Read file', rawInput: { path: 'test' } });
  again.accept({ sessionUpdate: 'tool_call_update', toolCallId: 'tool', status: 'completed', rawOutput: 'result' });
  for (const m of continued.slice(2)) again.accept(chunk(m.role === 'user' ? 'user' : 'agent', m.text));
  t.ok('続きで前の発言の UUID を変えず、続きの行の uuid は再読込の再生と同じで、liveUuid は同じ本文でもターンごとに別になる', continued.length === 7
    && replayed.every((uuid, i) => continued[i].uuid === uuid)
    && again.messages().every((m, i) => m.uuid === continued[i].uuid)
    && new Set(continued.slice(3).map(m => m.liveUuid)).size === 4 && continued.slice(3).every(m => !m.positional));

  // 送る全文（指示を前に足したもの）と記録する原文を分ける。分割されたエコーも全文と照合して重ねない（#97）
  const injected = createDevinMapper('inj');
  injected.beginTurn('<host-instructions>\nfixture\n</host-instructions>\n\nhello', 'hello');
  injected.accept(chunk('user', '<host-instructions>\nfix')); injected.accept(chunk('user', 'ture\n</host-instructions>\n\nhel')); injected.accept(chunk('user', 'lo'));
  injected.accept(chunk('agent', 'hi')); injected.finish();
  assert.deepEqual(injected.messages().map(m => [m.role, m.text]), [['user', 'hello'], ['assistant', 'hi']]);
  assert.equal(injected.messages()[0].sent, '<host-instructions>\nfixture\n</host-instructions>\n\nhello');
  t.ok('発言の行は人が書いた分で、送った全文はエコーの照合と記録の照合用に別に持つ', true);
  // 回の途中で届いた発言（途中送信）は、エコーと取り違えず別の行にする
  injected.beginTurn('<host-instructions>\nfixture\n</host-instructions>\n\nsecond', 'second');
  injected.accept(chunk('user', '<host-instructions>\nfixture\n</host-instructions>\n\nsecond'));
  injected.accept(chunk('agent', 'working')); injected.accept(chunk('user', 'steer-note')); injected.accept(chunk('agent', 'steered')); injected.finish();
  const steered = injected.messages().slice(2);
  assert.deepEqual(steered.map(m => [m.role, m.text]), [['user', 'second'], ['assistant', 'working'], ['user', 'steer-note'], ['assistant', 'steered']]);
  t.ok('途中送信の発言は原文のまま別の行になり、送った全文を持たない', steered[2].sent === undefined && !steered[2].positional);
  const failed = createDevinMapper('f'); failed.accept(chunk('user', 'x'));
  failed.accept({ sessionUpdate: 'tool_call_update', toolCallId: 'failed', status: 'failed', rawOutput: 'x'.repeat(5000) });
  t.ok('失敗ツールと長い結果を保持し、表示用の結果を制限する', failed.messages()[1].toolCalls[0].result.isError && failed.messages()[1].toolCalls[0].result.truncated);
  const snapshot = replay.messages(); snapshot[0].text = 'modified';
  t.ok('読み出した配列を書き換えても内部履歴は変わらない', replay.messages()[0].text === 'hello');

  // ツールを挟んだ本文は別の行に分け、同じ段の中の断片は連結する。分けた行の番号は 2 件目以降にだけ印を足す（1 件目は今までの uuid のまま）
  const sepEvents = [], sep = createDevinMapper('sep', e => sepEvents.push(e));
  sep.beginTurn('go');
  sep.accept(chunk('agent', '一行目'));
  sep.accept({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'run', status: 'running' });
  sep.accept({ sessionUpdate: 'tool_call', toolCallId: 't1b', title: 'run1b', status: 'running' });
  sep.accept(chunk('agent', '二行目')); sep.accept(chunk('agent', 'の続き'));
  sep.accept({ sessionUpdate: 'tool_call', toolCallId: 't2', title: 'run2', status: 'running' });
  sep.accept(chunk('agent', '別の段'));
  sep.accept({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '考え' } });
  sep.accept({ sessionUpdate: 'tool_call', toolCallId: 't3', title: 'run3', status: 'running' });
  sep.accept({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'の続き' } });
  sep.finish();
  assert.deepEqual(sep.messages().slice(1).map(m => [m.uuid, m.text, m.thinking ?? null, (m.toolCalls ?? []).map(c => c.id)]), [
    ['sep:assistant:1', '一行目', null, []],
    ['sep:assistant:1:2', '', null, ['t1', 't1b']],
    ['sep:assistant:1:3', '二行目の続き', null, []],
    ['sep:assistant:1:4', '', null, ['t2']],
    ['sep:assistant:1:5', '別の段', null, []],
    ['sep:assistant:1:6', '', '考え', ['t3']],
    ['sep:assistant:1:7', '', 'の続き', []],
  ]);
  // 行を閉じる text.end は行の順に 1 回ずつ。道具の行は最初の道具の前に出し、続く道具では出さない
  const ends = sepEvents.filter(e => e.type === 'text.end').map(e => e.uuid);
  assert.deepEqual(ends, ['sep:assistant:1', 'sep:assistant:1:2', 'sep:assistant:1:3', 'sep:assistant:1:4', 'sep:assistant:1:5', 'sep:assistant:1:6', 'sep:assistant:1:7']);
  const order = sepEvents.filter(e => ['text.delta', 'tool.start', 'text.end'].includes(e.type)).map(e => e.type === 'text.end' ? 'end' : e.type === 'tool.start' ? e.id : e.text);
  assert.deepEqual(order.slice(0, 7), ['一行目', 'end', 'end', 't1', 't1b', '二行目', 'の続き']);
  t.ok('道具を挟んだ本文は「本文・道具・本文」の行に分かれ、行の uuid は 2 件目以降だけ印が付く', true);
  // 再生でも同じ行に分かれ、uuid が一致する（再読込で順序が入れ替わらない）
  const sepReplay = createDevinMapper('sep');
  sepReplay.accept(chunk('user', 'go')); sepReplay.accept(chunk('agent', '一行目'));
  sepReplay.accept({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'run' });
  sepReplay.accept(chunk('agent', '二行目'));
  assert.deepEqual(sepReplay.messages().map(m => m.uuid), ['sep:user:0', 'sep:assistant:1', 'sep:assistant:1:2', 'sep:assistant:1:3']);
  t.ok('再生の行も同じ分け方で、ライブの行と同じ uuid になる', true);

  const partialEvents = [], partial = createDevinMapper('partial', event => partialEvents.push(event));
  partial.beginTurn('tool updates');
  const patch = (toolCallId, fields) => partial.accept({ sessionUpdate: 'tool_call_update', toolCallId, ...fields });
  const resultOf = id => partial.messages()[1].toolCalls.find(call => call.id === id).result;
  const resultEvents = id => partialEvents.filter(event => event.type === 'tool.result' && event.id === id);
  partial.accept({ sessionUpdate: 'tool_call', toolCallId: 'content-first', title: 'Execute example', rawInput: { command: 'example --target important' }, status: 'pending' });
  patch('content-first', { status: 'in_progress', content: [{ type: 'content', content: { type: 'text', text: 'saved output' } }] });
  patch('content-first', { status: 'completed' });
  assert.equal(resultOf('content-first').text, 'saved output');
  patch('content-first', { title: null, rawInput: null, rawOutput: null, content: null, status: 'completed' });
  patch('content-first', { status: 'completed' });
  assert.equal(resultOf('content-first').text, 'saved output');
  assert.equal(resultEvents('content-first').length, 1);
  assert.equal(partial.getToolCall('content-first').title, 'Execute example');
  assert.equal(partial.getToolCall('content-first').rawInput.command, 'example --target important');
  t.ok('出力→status-only 完了でも出力を保持し、省略・null・重複 status は空で上書きしない', true);

  patch('output-first', { title: 'Output', rawInput: { path: 'owned' }, status: 'completed', rawOutput: 'later result' });
  patch('output-first', { status: 'completed', rawOutput: null, rawInput: null });
  assert.equal(resultOf('output-first').text, 'later result');
  assert.equal(resultEvents('output-first').length, 1);
  patch('output-first', { rawOutput: 'updated result' });
  assert.equal(resultOf('output-first').text, 'updated result');
  patch('output-first', { content: [{ type: 'content', content: { type: 'text', text: 'content after completion' } }] });
  assert.equal(resultOf('output-first').text, 'content after completion');
  assert.equal(resultEvents('output-first').length, 3);
  t.ok('完了後の rawOutput-only/content-only 更新も保持済み status を使い結果を更新する', true);

  patch('status-first', { status: 'completed' });
  patch('status-first', { content: [{ type: 'content', content: { type: 'text', text: 'delayed output' } }] });
  patch('status-first', { status: null, content: null });
  assert.equal(resultOf('status-first').text, 'delayed output');
  assert.equal(resultEvents('status-first').length, 2);
  patch('status-first', { title: 'Known operation', rawInput: false, rawOutput: false });
  patch('status-first', { rawInput: null, rawOutput: null });
  assert.equal(partial.getToolCall('status-first').rawInput, false);
  assert.equal(partial.getToolCall('status-first').rawOutput, false);
  const detail = partial.getToolCall('content-first'); detail.rawInput.command = 'changed';
  assert.equal(partial.getToolCall('content-first').rawInput.command, 'example --target important');
  assert.equal(partial.getToolCall('unknown'), null);
  t.ok('完了→出力の順序、非 null の falsy 値と既知詳細の参照を保ち、不明 ID は null', true);

  const hugeEvents = [], huge = createDevinMapper('huge', e => hugeEvents.push(e));
  huge.beginTurn('edit');
  const common = 'line of source 日本語🙂\n'.repeat(30000);
  const diff = { type: 'diff', path: 'large.mjs', oldText: common + 'before' + common, newText: common + 'after' + common };
  const update = { sessionUpdate: 'tool_call', toolCallId: 'edit', title: 'Edit file', kind: 'edit', locations: [{ path: 'large.mjs' }], rawInput: { file_path: 'large.mjs', oldText: diff.oldText, newText: diff.newText }, content: [diff] };
  huge.accept(update);
  huge.accept({ sessionUpdate: 'tool_call_update', toolCallId: 'edit', status: 'completed' });
  const state = huge.getToolCall('edit'), call = huge.messages()[1].toolCalls[0];
  assert.ok(JSON.stringify(state).length < MAX_DEVIN_TOOL_CHARS * 3);
  assert.ok(JSON.stringify(hugeEvents).length < MAX_DEVIN_TOOL_CHARS * 3);
  assert.equal(state.content[0].path, 'large.mjs');
  assert.equal(state.locations[0].path, 'large.mjs');
  assert.equal(state.content[0].oldLength, diff.oldText.length);
  assert.equal(state.content[0].truncated, true);
  assert.ok(call.input.oldText.includes('before'));
  assert.ok(call.input.newText.includes('after'));
  assert.ok(call.result.text.includes('before') && call.result.text.includes('after'));
  assert.equal(call.result.truncated, true);
  assert.equal(update.content[0].oldText, diff.oldText);
  t.ok('巨大 diff は変更箇所・場所・元の長さと省略の印だけを上限付きで保持・表示する', true);
  huge.accept({ sessionUpdate: 'tool_call_update', toolCallId: 'edit', rawOutput: { text: 'x'.repeat(2e6), many: Array(10000).fill('value') }, content: null });
  assert.ok(JSON.stringify(huge.getToolCall('edit')).length < MAX_DEVIN_TOOL_CHARS * 4);
  huge.accept({ sessionUpdate: 'tool_call_update', toolCallId: 'edit', content: Array.from({ length: 10000 }, () => ({ type: 'text', text: 'x' })) });
  assert.ok(huge.getToolCall('edit').content.length <= 256);
  assert.equal(huge.getToolCall('edit').status, 'completed');
  t.ok('部分更新の巨大な出力と多数の小さい項目にも総量の上限を適用する', true);
  huge.accept({ sessionUpdate: 'tool_call_update', toolCallId: 'replace', status: 'completed', content: [{ type: 'diff', path: 'replace.mjs', oldText: 'a'.repeat(2e6), newText: 'b'.repeat(2e6) }] });
  const replacement = huge.getToolCall('replace').content[0];
  assert.ok(replacement.oldText.startsWith('a') && replacement.newText.startsWith('b'));
  assert.equal(replacement.oldLength, 2e6);
  assert.equal(replacement.newLength, 2e6);
  assert.equal(replacement.truncated, true);
  assert.ok(JSON.stringify(replacement).length < MAX_DEVIN_TOOL_CHARS);
  t.ok('全文を置き換える巨大 diff でも変更前後の両方を残す', true);

  // usage_update（ACP）: used/size は文脈の占有、cost は USD のときだけ費用として出す
  const usev = [], um = createDevinMapper('u', e => usev.push(e));
  um.beginTurn('turn');
  um.accept({ sessionUpdate: 'usage_update', used: 1200, size: 4000, cost: { amount: 0.5, currency: 'USD' } });
  um.accept({ sessionUpdate: 'usage_update', used: 'x', size: 0, cost: { amount: 1, currency: 'EUR' } });
  um.accept({ sessionUpdate: 'usage_update', used: 10, size: 100 });
  assert.deepEqual(usev.map(({ type, sessionId, ...rest }) => [type, rest]), [
    ['contextWindow', { usedTokens: 1200, windowTokens: 4000 }],
    ['usage', { costUsd: 0.5 }],
    ['contextWindow', { usedTokens: 10, windowTokens: 100 }],
  ]);
  t.ok('usage_update は文脈の占有と費用（USD のみ）の出来事に変え、読めない値は出さない', true);
}
