import { mergeMessages, coveredRowIds } from "../../core/conversations.mjs";
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createConversation, conversation, wrapBackend } from '../../core/conversations.mjs';
import { t as translate } from '../../core/i18n.mjs';
import { WORK_NOTES_VERSION } from '../../core/brain/inner.mjs';
export const name = "conversations";
export const title = "統合履歴は圧縮と繰り返し発言で欠落しない";
export default async function(t) {
  const r = { base: 1, messages: [{ uuid: "old", text: "previous engine" },
    { uuid: "a", role: "user", text: "first request" }], injected: "injected context", original: "original request" };
  mergeMessages(r, [{ uuid: "b", role: "user", text: "later request" }], "codex");
  t.ok("ネイティブで圧縮された発言を残す", r.messages.map(m => m.uuid).join() === "old,a,b");
  t.ok("圧縮後の先頭発言を書き換えない", r.messages[2].text === "later request");
  mergeMessages(r, [{ uuid: "b", role: "user", text: "later request" }], "codex");
  t.ok("同じ履歴の読み直しで重複しない", r.messages.length === 3);
  t.ok("発言の生成元を保存", r.messages[2].backend === "codex");
  const noIds = { base: 0, messages: [] };
  const repeated = [{ role: "user", text: "again" }, { role: "user", text: "again" }];
  mergeMessages(noIds, repeated, "codex");
  mergeMessages(noIds, repeated, "codex");
  t.ok("IDがない同文の発言もそれぞれ残す", noIds.messages.length === 2);
  const reused = { base: 1, nativeId: "child", messages: [{ role: "user", uuid: "u1", text: "prefix" }] };
  mergeMessages(reused, [{ role: "user", uuid: "u1", text: "continuation" }], "codex");
  mergeMessages(reused, [{ role: "user", uuid: "u1", text: "continuation" }], "codex");
  t.ok("別実行の同じネイティブIDを分岐点として区別", reused.messages.length === 2 && reused.messages[1].uuid !== "u1");
  const largeImgMsg = [{ role: "assistant", toolCalls: [{ name: "imageGeneration", result: {
    text: JSON.stringify({ type: "imageGeneration", savedPath: "C:/images/test.png", result: "A".repeat(20000) })
  } }] }];
  mergeMessages(r, largeImgMsg, "codex");
  const parsedRes = JSON.parse(r.messages.at(-1).toolCalls[0].result.text);
  t.ok("画像生成の巨大Base64はサニタイズされる", parsedRes.result === "[image saved to C:/images/test.png]");
  dirtyContracts(t);
  coveredContracts(t);
  const child = await promisify(execFile)(process.execPath,
    [fileURLToPath(new URL('../lib/conversations-compaction-worker.mjs', import.meta.url))], { timeout: 30000 });
  t.ok('圧縮の ID 変換・未送信・旧来会話・Claude の経路', child.stdout.includes('compaction contracts passed'));
  t.ok('会話を開くたびの写しは前の structuredClone と同じ発言を返し、記録とオブジェクトを共有しない（返した発言を書き換えても記録は変わらない）', child.stdout.includes('read copy contracts passed'), child.stdout + child.stderr);
  t.ok('旧プロンプトの bot 会話は履歴を保持して文脈を切り替え、以後の引継ぎにも旧メモを混ぜない', child.stdout.includes('bot context contracts passed'), child.stdout + child.stderr);
  t.ok('引き継ぎの写しは成功したターンの後に消し、失敗と送り直し待ちは残す', child.stdout.includes('handoff cleanup contracts passed'), child.stdout + child.stderr);
  t.ok('30 日動きの無い会話の引き継ぎの写しは消し、次の送信・巻き戻し・画面で開く前に同じ中身で作り直す（実行中・29 日・作り直せないものは残す）', child.stdout.includes('handoff expiry contracts passed'), child.stdout + child.stderr);
  t.ok('記録から組み立て直す機能は、記憶の受け渡しに頼らずふつうの会話で動く（ON なら記録から組み立てた引き継ぎ・OFF なら JSON の写し）', child.stdout.includes('rebuild contracts passed'), child.stdout + child.stderr);
  t.ok('隠れた会話の片付けは、ネイティブの会話を消せるときだけ記録ごと消す（一覧に戻ってこない）', child.stdout.includes('hidden delete contracts passed'), child.stdout + child.stderr);
  t.ok('プロンプトを渡す前に終わったターンの session id は採用を戻し、transcript の無い id の会話は記録から組み立て直して新しく始める（不明なら外さない）', child.stdout.includes('abandoned session contracts passed'), child.stdout + child.stderr);
  t.ok('transcript の無い nativeId の会話は、題・状態の変更と削除を Pleiad の記録だけで通す（別の失敗は隠さない）', child.stdout.includes('missing transcript contracts passed'), child.stdout + child.stderr);
  t.ok('送った会話の削除は Pleiad の記録だけを消し、ネイティブの会話は残したまま一覧に戻さない（再起動の後も。ネイティブだけの行も消せる）', child.stdout.includes('delete contracts passed'), child.stdout + child.stderr);
  t.ok('分岐した会話は、閉じた Chrome の窓の静止画を自分の置き場へ複製して指す（元の会話の置き場が消えても残る）', child.stdout.includes('window shot fork contracts passed'), child.stdout + child.stderr);
  t.ok('ネイティブの分岐（Claude の SDK の forkSession。UUID を付け直して transcript だけを写す）でも、切り口までの提示を子へ写し、閉じた窓の静止画を複製し、添付の結び付けを新しい UUID へ移す', child.stdout.includes('native fork present contracts passed'), child.stdout + child.stderr);
}

// #612 より前の取り込みが記録した、区間のツール呼び出しを 1 つに連ねた assistant 行は、今の読みの行に中身が全部あるときだけ読み出しで落とす（記録は書き換えない）
function coveredContracts(t) {
  const call = id => ({ id, name: "Bash", input: { command: "ls" }, result: { text: "ok" } });
  const rawOf = uuid => (uuid.startsWith("claude:s:") ? uuid.slice("claude:s:".length) : null);
  const fresh = [
    { uuid: "a1", role: "assistant", text: "step one", toolCalls: [call("c1")] },
    { uuid: "a2", role: "assistant", text: "", toolCalls: [call("c2")] },
  ];
  const merged = { uuid: "claude:s:m1", role: "assistant", text: "", toolCalls: [call("c1"), call("c2")] };
  const rows = [
    { uuid: "claude:s:u0", role: "user", text: "go" },
    merged,
    { uuid: "claude:s:a1", role: "assistant", text: "step one", toolCalls: [call("c1")] },
    { uuid: "claude:s:a2", role: "assistant", text: "", toolCalls: [call("c2")] },
    { uuid: "claude:s:gone", role: "assistant", text: "", toolCalls: [call("c9")] },
    { uuid: "claude:s:said", role: "assistant", text: "not in fresh", toolCalls: [call("c1")] },
    { uuid: "note", role: "assistant", kind: "contextNote", toolCalls: [call("c1")] },
    { uuid: "own:1", role: "assistant", text: "", toolCalls: [call("c1")] },
  ];
  const before = JSON.stringify(rows);
  const dropped = coveredRowIds(rows, fresh, rawOf);
  t.ok("連ねた行は、ツール呼び出しの id が全部今の読みにあるので落とす", dropped.has("claude:s:m1"));
  t.ok("今の読みがまだ返す行（生の uuid が同じ）は落とさない", !dropped.has("claude:s:a1") && !dropped.has("claude:s:a2"));
  t.ok("今の読みに無い id を含む行・本文が今の読みに無い行は残す", !dropped.has("claude:s:gone") && !dropped.has("claude:s:said"));
  t.ok("ネイティブの行でない・kind の付いた行・ユーザーの行は残す", !dropped.has("own:1") && !dropped.has("note") && !dropped.has("claude:s:u0"));
  t.ok("落とす行を選ぶだけで、渡した行を書き換えない", JSON.stringify(rows) === before && dropped.size === 1);
  // ACP（Devin など）の読みは、今の読みの行を記録のライブの uuid の行へ当てて中身を更新する。今の読みの行は rows に別の行として残らず、
  // その行が唯一のツール呼び出しの行なので落とさない（落とすと画面からツール呼び出しが消える）
  const liveRows = [
    { uuid: "claude:s:live-u", role: "user", text: "go" },
    { uuid: "claude:s:live-a", role: "assistant", text: "", toolCalls: [call("c1")] },
  ];
  t.ok("今の読みの行が別の行として残っていなければ、ツール呼び出しの id が今の読みにあっても落とさない",
    coveredRowIds(liveRows, fresh, rawOf).size === 0);
}

// 会話を開くたびの読み直し（同じ履歴）では保存の印を付けない。変わったときだけ付け、当て方は前の findIndex の当て方と同じ
function dirtyContracts(t) {
  const tool = (id, text) => ({ id, name: "shell", input: { command: "ls" }, result: { text } });
  const native = () => [{ uuid: "u1", role: "user", text: "q" }, { uuid: "a1", role: "assistant", text: "done", toolCalls: [tool("c1", "out")] }];
  const r = { base: 0, nativeId: "n1", messages: [] };
  mergeMessages(r, native(), "codex");
  t.ok("新しい発言を足したら保存の印が付く", r._dirty === true && r.messages.length === 2);
  r._dirty = false;
  const kept = r.messages;
  mergeMessages(r, native(), "codex");
  t.ok("同じ履歴の読み直しでは保存の印を付けず、記録の並びも替えない", r._dirty === false && r.messages === kept && r.messages.length === 2);
  const grown = native();
  grown[1].toolCalls[0].result.text = "out (more)";
  mergeMessages(r, grown, "codex");
  t.ok("中身が変わった発言は置き換えて保存の印を付ける", r._dirty === true && r.messages[1].toolCalls[0].result.text === "out (more)" && r.messages.length === 2);
  r._dirty = false;
  const reordered = native().map((m) => Object.fromEntries(Object.entries(m).reverse()));
  reordered[0].extra = undefined;
  mergeMessages(r, [reordered[0]], "codex");
  t.ok("鍵の順・undefined の鍵だけの違いは変更とみなさない", r._dirty === false);
  const positional = { base: 0, messages: [] };
  const replay = () => [{ role: "user", text: "q", positional: true }, { role: "assistant", text: "a", positional: true }];
  mergeMessages(positional, replay(), "devin");
  positional._dirty = false;
  mergeMessages(positional, replay(), "devin");
  t.ok("位置で当てる再生（ACP）も、同じ再生なら保存の印を付けない", positional._dirty === false && positional.messages.length === 2);

  // 前の当て方（記録の区間を前から findIndex で探す）と、並び・中身が同じになる。uuid の有無・同じ本文・ライブの uuid を混ぜる
  const reference = (record, recent, backend) => {
    const segment = record.messages.slice(record.base), used = new Set();
    const found = recent.map((raw) => {
      const m = { ...raw, backend };
      if (typeof m.liveUuid === "string") m.uuid = m.liveUuid;
      delete m.liveUuid;
      const at = segment.findIndex((old, index) => !used.has(index) && (m.uuid ? old.uuid === m.uuid || old.uuid === raw.uuid :
        !old.uuid && old.role === m.role && old.text === m.text));
      if (at >= 0) used.add(at);
      return { m, at };
    });
    // 当たらなかった行は、後ろに当たった行があれば前の行の直後（前に当たった行が無ければ最初に当たった行の手前）、無ければ末尾
    const out = segment.slice();
    const lastHit = found.findLastIndex((f) => f.at >= 0);
    let prev = null;
    found.forEach((f, i) => {
      if (f.at >= 0) { f.m.uuid = segment[f.at].uuid; out[out.indexOf(segment[f.at])] = f.m; prev = f.m; return; }
      if (i > lastHit) { out.push(f.m); return; }
      const first = segment[found.find((x) => x.at >= 0).at];
      out.splice(prev ? out.indexOf(prev) + 1 : out.indexOf(first), 0, f.m);
      prev = f.m;
    });
    return [...record.messages.slice(0, record.base), ...out];
  };
  let seed = 7;
  const rand = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const row = () => {
    const m = { role: ["user", "assistant"][rand(2)], text: ["a", "b", "c"][rand(3)] };
    const id = rand(5);
    if (id < 3) m.uuid = `u${rand(4)}`; else if (id === 3) m.liveUuid = `l${rand(3)}`;
    if (rand(3) === 0) m.at = rand(3);
    return m;
  };
  // 鍵の順は見ない（同じ中身の行は前の行の形のまま残す）
  const canon = (v) => JSON.stringify(v, (_, x) => x && typeof x === "object" && !Array.isArray(x)
    ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x);
  let same = 0, trials = 300;
  for (let i = 0; i < trials; i++) {
    const old = Array.from({ length: rand(7) }, () => ({ ...row(), backend: "codex" })).map((m) => { if (m.liveUuid) { m.uuid = m.liveUuid; delete m.liveUuid; } return m; });
    const base = old.length ? rand(old.length) : 0;
    const recent = Array.from({ length: rand(7) }, row);
    const expected = reference({ base, messages: structuredClone(old) }, structuredClone(recent), "codex");
    const record = { base, messages: structuredClone(old) };
    mergeMessages(record, structuredClone(recent), "codex");
    if (canon(record.messages) === canon(expected) && Boolean(record._dirty) === (canon(expected) !== canon(old))) same++;
  }
  t.ok("読み直しの当て方は前と同じ（重複も欠けも出さない）で、並びが変わったときだけ保存の印を付ける", same === trials, `${same}/${trials}`);
}

// Run in a child with its own store: other suites import the store before this test runs.
export async function compactionContracts() {
  const calls = [], events = [], permissions = [];
  const boundary = [{ id: 'native-boundary', phase: 'complete', beforeMessageId: 'next', afterMessageId: 'previous' }];
  const native = { id: 'codex', capabilities: { compact: true },
    async compact(args) {
      calls.push(args);
      args.emit({ type: 'compaction', phase: 'complete' });
      args.emit({ type: 'session', sessionId: args.sessionId, first: true });
      args.emit({ type: 'compaction', sessionId: 'other-native', phase: 'start' });
      await args.askPermission({ sessionId: args.sessionId, kind: 'tool' });
      return { done: true };
    },
    async getCompactions(id) { calls.push(id); return boundary; },
  };
  const wrapped = wrapBackend(native);
  const id = await createConversation(native, {});
  const args = { sessionId: id, cwd: 'cwd', trigger: 'manual', hooksRuntime: { marker: true },
    signal: new AbortController().signal, emit: e => events.push(e), askPermission: async e => permissions.push(e) };
  assert.deepEqual(await wrapped.getCompactions(id), []);
  await assert.rejects(wrapped.compact(args), { message: translate('compaction.notStarted') });
  assert.equal(calls.length, 0, 'No native calls before the first turn');
  const entry = await conversation(id);
  entry.nativeId = 'native-thread';
  assert.notEqual(id, entry.nativeId);
  assert.deepEqual(await wrapped.compact(args), { done: true });
  assert.equal(calls[0].sessionId, 'native-thread');
  assert.equal(calls[0].hostSessionId, id);
  assert.equal(calls[0].hostBackend, wrapped);
  for (const key of ['cwd', 'trigger', 'hooksRuntime', 'signal']) assert.equal(calls[0][key], args[key]);
  assert.deepEqual(events.map(e => e.sessionId), [id, id, 'other-native']);
  assert.equal(events[1].first, false);
  assert.equal(permissions[0].sessionId, id);
  assert.deepEqual(await wrapped.getCompactions(id), [{ ...boundary[0],
    beforeMessageId: 'codex:native-thread:next', afterMessageId: 'codex:native-thread:previous' }]);
  assert.equal(boundary[0].beforeMessageId, 'next', 'Native anchors are not mutated');
  entry.messages = [{ uuid: 'previous' }, { uuid: 'next' }];
  assert.deepEqual(await wrapped.getCompactions(id), boundary, 'Preserve legacy message UUIDs used by saved history');
  entry.base = 2;
  assert.deepEqual(await wrapped.getCompactions(id), [{ ...boundary[0],
    beforeMessageId: 'codex:native-thread:next', afterMessageId: 'codex:native-thread:previous' }],
  'Do not anchor to matching raw UUIDs in an earlier execution segment');
  entry.base = 0;
  entry.messages = [{ uuid: 'previous' }, { uuid: 'next' }, { uuid: 'codex:native-thread:previous' }, { uuid: 'codex:native-thread:next' }];
  assert.deepEqual(await wrapped.getCompactions(id), [{ ...boundary[0],
    beforeMessageId: 'codex:native-thread:next', afterMessageId: 'codex:native-thread:previous' }],
  'Prefer scoped UUIDs when both representations exist');
  assert.equal(calls.at(-1), 'native-thread');
  entry.nativeId = null;
  entry.messages = [{ role: 'user', text: 'inherited history' }];
  const beforeHandoff = calls.length;
  await assert.rejects(wrapped.compact(args), { message: translate('compaction.notStarted') });
  assert.deepEqual(await wrapped.getCompactions(id), []);
  assert.equal(calls.length, beforeHandoff, 'A pending handoff must not start a native thread');
  entry.backend = 'claude';
  const before = calls.length;
  await assert.rejects(wrapped.compact(args), { message: translate('conversations.backendMismatch') });
  await assert.rejects(wrapped.getCompactions(id), { message: translate('conversations.backendMismatch') });
  assert.equal(calls.length, before);
  const legacy = { ...args, sessionId: 'legacy-native' };
  await wrapped.compact(legacy);
  assert.equal(calls.at(-1), legacy, 'Legacy arguments pass through unchanged');
  assert.deepEqual(await wrapped.getCompactions('legacy-native'), boundary);
  assert.equal(calls.at(-1), 'legacy-native');

  const turns = [];
  const claude = wrapBackend({ id: 'claude', capabilities: { compact: true },
    async runTurn(args) {
      turns.push(args);
      args.onPromptDelivered?.('input-uuid');
      args.emit({ type: 'session', sessionId: 'claude-native' });
      args.emit({ type: 'userMessage.delivered', messageId: 'delivery-id', nativeId: 'input-uuid' });
      args.emit({ type: 'compaction', phase: 'complete', nativeId: 'native-boundary' });
    },
    async getMessages() { return [{ role: 'user', uuid: 'input-uuid', text: 'hello' }]; },
    async getSession() { return { title: 'hello' }; },
    async getCompactions(id) { assert.equal(id, 'claude-native'); return boundary; },
  });
  assert.equal(claude.compact, undefined, 'Keep the runTurn fallback for Claude');
  const cid = await createConversation(claude, {});
  const deliveries = [];
  for (const compact of [undefined, 'manual', 'idle']) {
    await claude.runTurn({ ...args, sessionId: cid, prompt: compact ? '/compact' : 'hello', compact, onPromptDelivered: value => deliveries.push(value) });
  }
  assert.deepEqual(deliveries, Array(3).fill('claude:claude-native:input-uuid'));
  assert.equal(events.filter(e => e.type === 'userMessage.delivered').at(-1).nativeId, 'claude:claude-native:input-uuid');
  assert.equal(events.filter(e => e.type === 'compaction').at(-1).nativeId, 'native-boundary');
  assert.equal((await claude.getMessages(cid)).find(m => m.role === 'user').uuid, deliveries[0]);
  assert.deepEqual(turns.map(a => a.sessionId), [null, 'claude-native', 'claude-native']);
  assert.deepEqual(turns.map(a => a.compact), [undefined, 'manual', 'idle']);
  assert.deepEqual(await claude.getCompactions(cid), [{ ...boundary[0],
    beforeMessageId: 'claude:claude-native:next', afterMessageId: 'claude:claude-native:previous' }]);

  // 履歴の読み込みは pleiad_delegate の結果を切らない（画面が JSON の taskId でカードを子に結び付ける。tests/unit/delegate-card.mjs）
  const long = JSON.stringify({ routing: { skipped: 'r'.repeat(2500) }, taskId: 'ply-task-22222222-2222-4222-8222-222222222222' });
  const tools = wrapBackend({ id: 'claude', capabilities: {},
    async runTurn(a) { a.emit({ type: 'session', sessionId: 'tools-native' }); },
    async getMessages() { return [{ role: 'user', uuid: 'tu', text: 'go' }, { role: 'assistant', uuid: 'ta', text: '', toolCalls: [
      { id: 'd', name: 'mcp__pleiad_agents__pleiad_delegate', input: {}, result: { text: long, isError: false } },
      { id: 'b', name: 'Bash', input: {}, result: { text: long, isError: false } }] }]; },
    async getSession() { return { title: 'go' }; },
  });
  const tid = await createConversation(tools, {});
  await tools.runTurn({ ...args, sessionId: tid, prompt: 'go' });
  const shown = (await tools.getMessages(tid)).find(m => m.toolCalls)?.toolCalls ?? [];
  assert.equal(shown[0]?.result.text, long);
  assert.equal(shown[0]?.result.truncated, undefined);
  assert.equal(shown[1]?.result.truncated, true);
  assert.ok(shown[1].result.text.length < long.length);
}

// 会話を開くたびの写し（core/conversations.mjs の copyRows。文字列を共有する）: 前の structuredClone → 見分け → 切り詰めと同じ発言を返し、
// 返した発言のどのオブジェクトも記録と共有しない（返した発言をどう書き換えても、記録と次に開いたときの発言は変わらない）
export async function readCopyContracts() {
  const { classifySystemMessages } = await import('../../core/system-messages.mjs');
  const { cutToolResult } = await import('../../core/backends/shared.mjs');
  const big = 'r'.repeat(20000);
  // 見分けがまとめる行（コマンドとその出力・`!` の入力と出力）、圧縮の要約、大小の結果、入れ子の入力、undefined の値、"__proto__" の鍵、Date
  const rows = () => [
    { role: 'user', uuid: 'cmd', text: '<command-name>/model</command-name><command-args>opus</command-args>' },
    { role: 'user', uuid: 'cmd-out', text: '<local-command-stdout>Set model to opus</local-command-stdout>' },
    { role: 'user', uuid: 'sh', text: '<bash-input>ls</bash-input>' },
    { role: 'user', uuid: 'sh-out', text: '<bash-stdout>a.txt</bash-stdout><bash-stderr></bash-stderr>' },
    { role: 'user', uuid: 'u1', text: 'go', attachments: [{ name: 'a.png', path: 'C:/shots/a.png' }], note: undefined },
    { role: 'assistant', uuid: 'a1', text: '', at: new Date(Date.UTC(2026, 10, 1)), toolCalls: [
      { id: 'big', name: 'Bash', input: { command: 'cat big', env: { A: ['1', { deep: [true, null, 2] }] } }, result: { text: big, isError: false } },
      { id: 'small', name: 'Bash', input: JSON.parse('{"__proto__":{"polluted":true},"command":"echo"}'), result: { text: 'ok', isError: false } },
      { id: 'pending', name: 'Read', input: { path: 'x' }, result: undefined }] },
    { role: 'user', uuid: 'sum', text: 'This session is being continued from a previous conversation. Summary here.' },
    { role: 'assistant', uuid: 'a2', text: 'done' },
  ];
  const wrapped = wrapBackend({ id: 'claude', capabilities: {},
    async runTurn(a) { a.emit({ type: 'session', sessionId: 'copy-native' }); },
    async getMessages() { return rows(); },
    async getSession() { return { title: 'go' }; },
  });
  const id = await createConversation(wrapped, {});
  await wrapped.runTurn({ sessionId: id, prompt: 'go', cwd: 'cwd', signal: new AbortController().signal, emit: () => {}, askPermission: async () => ({ allow: true }) });
  const record = async () => (await conversation(id)).messages;
  // 前の作り方（structuredClone の写しに見分けと切り詰めをかける）
  const before = (list, cut) => {
    const messages = classifySystemMessages(structuredClone(list));
    if (cut) for (const m of messages) for (const call of m.toolCalls ?? []) {
      if (call.result) call.result = cutToolResult(call.name, call.result, translate('conversations.truncated'));
    }
    return messages;
  };
  const objects = (value, into = new Set()) => {
    if (value && typeof value === 'object' && !into.has(value)) { into.add(value); for (const v of Object.values(value)) objects(v, into); }
    return into;
  };
  // 返した発言の中を全部書き換える（文字列・数は変え、配列には足し、オブジェクトには鍵を足す）
  const scribble = (value, seen = new Set()) => {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    for (const key of Object.keys(value)) {
      scribble(value[key], seen);
      if (typeof value[key] === 'string') value[key] += '!';
      else if (typeof value[key] === 'number') value[key] += 1;
    }
    if (Array.isArray(value)) value.push('extra'); else value.scribbled = true;
  };
  for (const fullResults of [false, true]) {
    const label = fullResults ? 'fullResults' : '切り詰め';
    const shown = await wrapped.getMessages(id, fullResults ? { fullResults } : undefined);
    const kept = await record();
    assert.deepStrictEqual(shown, before(kept, !fullResults), `${label}: 前の写し方と同じ発言`);
    assert.ok(shown.some(m => m.kind === 'command' && m.output) && shown.some(m => m.kind === 'shell' && m.stdout) && shown.some(m => m.kind === 'compactSummary'),
      `${label}: 見分けがまとめた行がある（試験の前提）`);
    const bigCall = shown.find(m => m.toolCalls)?.toolCalls.find(c => c.id === 'big');
    assert.equal(Boolean(bigCall.result.truncated), !fullResults, `${label}: 大きい結果の切り詰め`);
    const shared = objects(kept);
    assert.ok([...objects(shown)].every(o => !shared.has(o)), `${label}: 返した発言のオブジェクトを記録と共有しない`);
    const saved = JSON.stringify(kept);
    scribble(shown);
    assert.equal(JSON.stringify(await record()), saved, `${label}: 返した発言を書き換えても記録は変わらない`);
    assert.equal(kept.find(m => m.toolCalls)?.toolCalls.find(c => c.id === 'big').result.text, big, `${label}: 記録の結果は切り詰めない`);
    assert.deepStrictEqual(await wrapped.getMessages(id, fullResults ? { fullResults } : undefined), before(await record(), !fullResults), `${label}: 次に開いた発言も同じ`);
  }
  assert.equal({}.polluted, undefined, '"__proto__" の鍵で原型を汚さない');
}

export async function botContextContracts() {
  const store = await import('../../core/store.mjs');
  const legacy = [{ role: 'user', uuid: 'old-input', text: '<pleiad-inner kind="tail">legacy-private-note</pleiad-inner>\n<pleiad-channel from="human">public-request</pleiad-channel>' },
    { role: 'assistant', uuid: 'old-answer', text: 'public-response' }];
  const histories = new Map([['old-bot-native', legacy], ['user-native', legacy]]);
  const turns = [], released = [];
  let seq = 0;
  const native = { id: 'fake',
    async getMessages(id) { return histories.get(id) ?? []; },
    async getSession() { return { title: 'Bot conversation' }; },
    async releaseConversation(id) { released.push(id); },
    async runTurn(args) {
      turns.push(args);
      const id = args.sessionId ?? `new-native-${++seq}`;
      const rows = histories.get(id) ?? [];
      rows.push({ role: 'user', uuid: `input-${turns.length}`, text: [...(args.notes ?? []), args.prompt].join('\n') }, { role: 'assistant', uuid: `answer-${turns.length}`, text: 'done' });
      histories.set(id, rows);
      args.emit({ type: 'session', sessionId: id });
      return 'ok';
    },
  };
  const wrapped = wrapBackend(native);
  const id = await createConversation(native, { title: 'Bot conversation' });
  const record = await conversation(id);
  record.nativeId = 'old-bot-native';
  record.segments.push({ backend: 'fake', nativeId: 'old-bot-native' });
  await store.setSessionData(id, 'bot', { botId: 'b_legacy', kind: 'thread', channelId: 'c_1', threadId: 'p_1', postCursor: 'p_2' }, { durable: true });
  const args = { sessionId: id, prompt: 'current-request', locale: 'en', emit() {}, askPermission: async () => ({ behavior: 'deny' }) };
  await wrapped.prepareTurn(id);
  assert.equal((await store.get(id)).bot.snapshotDue, true);
  assert.deepEqual((await store.get(id)).bot.delivered, []);
  assert.equal((await (await import('../../core/conversations.mjs')).pendingHandoff(id)), true);
  await wrapped.runTurn({ ...args, notes: ['<pleiad-turn-context>current memory</pleiad-turn-context>'] });
  assert.equal(turns[0].sessionId, null);
  assert.equal(turns[0].prompt.includes('legacy-private-note'), false);
  assert.equal(turns[0].prompt, 'current-request');
  assert.ok(turns[0].notes.join().includes('public-request') && turns[0].notes.join().includes('public-response'));
  assert.equal(turns[0].notes.join().includes('legacy-private-note'), false);
  const visible = await wrapped.getMessages(id, { fullResults: true });
  assert.ok(visible.some((m) => m.kind === 'contextNote' && m.tag === 'bot-recent'));
  assert.ok(visible.filter((m) => m.role === 'user' && !m.kind).every((m) => !m.text.includes('public-request')));
  assert.ok((await wrapped.getMessages(id, { fullResults: true })).some((m) => m.kind === 'contextNote' && m.body.includes('legacy-private-note')));
  assert.deepEqual(released, ['old-bot-native']);
  assert.equal((await store.get(id)).bot.postCursor, 'p_2');
  assert.equal((await store.get(id)).bot.workNotesVersion, 1);
  assert.equal((await store.get(id)).bot.snapshotDue, true);
  await wrapped.runTurn({ ...args, prompt: 'next-request' });
  assert.equal(turns[1].sessionId, 'new-native-1');
  assert.equal(turns[1].prompt, 'next-request');
  assert.deepEqual(released, ['old-bot-native']);
  const { closeConversations } = await import('../../core/conversations.mjs');
  await closeConversations();
  const restored = await conversation(id);
  assert.equal(restored.contextStart, 2);
  restored.base = restored.messages.length;
  restored.nativeId = null;
  await wrapped.runTurn({ ...args, prompt: 'handoff-request' });
  assert.equal(turns[2].prompt.includes('legacy-private-note'), false);
  assert.ok(turns[2].prompt.includes('next-request'));
  const fork = await wrapped.fork(id);
  const forked = await conversation(fork.sessionId);
  assert.ok(forked.contextStart > 2, 'Fork maps the raw boundary to classified visible rows');
  const beforeForkTurn = turns.length;
  await wrapped.runTurn({ ...args, sessionId: fork.sessionId, prompt: 'fork-request' });
  assert.equal(turns[beforeForkTurn].prompt.includes('legacy-private-note'), false);
  assert.equal(turns[beforeForkTurn].notes.join().includes('legacy-private-note'), false);
  assert.ok(turns[beforeForkTurn].prompt.includes('next-request'));
  const user = await createConversation(native, {});
  (await conversation(user)).nativeId = 'user-native';
  await wrapped.runTurn({ ...args, sessionId: user });
  assert.equal(turns.at(-1).sessionId, 'user-native', 'User conversations keep their execution context');
}

// 30 日動きの無い会話の引き継ぎの写しは、起動の後の裏の片付けで消し、要るとき（次の送信・巻き戻し・画面で開く）に同じ中身へ作り直す
export async function handoffExpiryContracts() {
  const fs = (await import('node:fs/promises')).default;
  const path = await import('node:path');
  const store = await import('../../core/store.mjs');
  const { closeConversations, startConversationCompression, sessionFilePath, handoffFileName, ensureHandoffFile, createConversation, conversation, wrapBackend } = await import('../../core/conversations.mjs');
  const DAY = 24 * 60 * 60 * 1000;
  const fileFor = id => path.join(store.dataDir, handoffFileName(id));
  const exists = async file => fs.stat(file).then(() => true, () => false);
  const sessions = new Map();
  let seq = 0, rowSeq = 0, seen = null, during = null;
  const native = { id: 'claude', capabilities: {},
    async getMessages(id) { return structuredClone(sessions.get(id) ?? []); },
    async getSession(id) { return sessions.has(id) ? { sessionId: id, title: id } : null; },
    async runTurn(args) {
      const id = args.sessionId ?? `expiry-native-${++seq}`;
      if (!args.sessionId) args.emit({ type: 'session', sessionId: id, first: true });
      // エージェントが動き始めた時点で、写しが読めるか
      seen = await fs.readFile(fileFor(args.hostSessionId), 'utf8').catch(() => null);
      await during?.(args);
      const rows = sessions.get(id) ?? [];
      rows.push({ role: 'user', uuid: `eu${++rowSeq}`, text: args.prompt }, { role: 'assistant', uuid: `ea${rowSeq}`, text: 'done' });
      sessions.set(id, rows);
      return { sessionId: id };
    },
  };
  const wrapped = wrapBackend(native);
  const base = { emit() {}, askPermission: async () => ({ behavior: 'deny' }) };
  const age = async (id, { copy = 31, moved = 31 } = {}) => {
    const at = days => new Date(Date.now() - days * DAY);
    await fs.utimes(fileFor(id), at(copy), at(copy));
    await store.setMeta(id, { lastModified: at(moved).getTime() });
  };
  // 引き継ぎを 1 回送って、写しのある会話を作る
  const handedOff = async (ages) => {
    const id = await createConversation(native, {});
    Object.assign(await conversation(id), { messages: [
      { role: 'user', uuid: `${id}-1`, text: 'first request' },
      { role: 'assistant', uuid: `${id}-2`, text: 'first answer', thinking: 'private reasoning' },
    ], presents: [{ at: '2026-01-01T00:00:00.000Z', kind: 'text', content: 'shown to user' }], base: 2, nativeId: null, _dirty: true });
    await wrapped.runTurn({ ...base, sessionId: id, prompt: 'continue' });
    await age(id, ages);
    return { id, text: await fs.readFile(fileFor(id), 'utf8') };
  };
  // 読み込んだままの会話は「使用中」として残るので、起動し直してから片付ける
  // 裏の片付けのタイマーは unref なので、待つ間はプロセスを生かしておく
  const sweep = async () => {
    const alive = setInterval(() => {}, 1000);
    try { await startConversationCompression({ delayMs: 0 }); } finally { clearInterval(alive); }
  };
  const restartAndSweep = async () => { await closeConversations(); await sweep(); };

  const old = await handedOff();
  const boundary = await handedOff({ copy: 29, moved: 29 });
  const activeConversation = await handedOff({ copy: 31, moved: 29 });
  const freshCopy = await handedOff({ copy: 29, moved: 31 });
  const noLastModified = await handedOff();
  await store.setMeta(noLastModified.id, { lastModified: null });
  const oldBody = new Date(Date.now() - 31 * DAY);
  await fs.utimes(sessionFilePath(noLastModified.id), oldBody, oldBody);
  const noBody = await handedOff();
  const damaged = await handedOff();
  const lost = await handedOff();
  const lostRecord = await conversation(lost.id);
  Object.assign(lostRecord, { messages: lostRecord.messages.slice(1), base: 1, _dirty: true });
  await createConversation(native, {});   // lost の変更を保存に通す
  await closeConversations();
  await fs.rm(sessionFilePath(noBody.id));
  await fs.writeFile(sessionFilePath(damaged.id), '{broken');
  await sweep();
  assert.equal(await exists(fileFor(old.id)), false, '写しも会話も 31 日動いていなければ消す');
  assert.equal(await exists(fileFor(noLastModified.id)), false, 'lastModified の無い会話は本文のファイルの更新日時で見る');
  assert.equal(await exists(fileFor(boundary.id)), true, '29 日は残す');
  assert.equal(await exists(fileFor(activeConversation.id)), true, '会話が 29 日前に動いていれば残す');
  assert.equal(await exists(fileFor(freshCopy.id)), true, '写しが 29 日前のものなら残す');
  assert.equal(await exists(fileFor(noBody.id)), true, '本文が無く作り直せない写しは残す');
  assert.equal(await exists(fileFor(damaged.id)), true, '本文が壊れていて作り直せない写しは残す');
  assert.equal(await exists(fileFor(lost.id)), true, '写しの発言が本文に残っていなければ消さない');

  // 次の送信: エージェントが動き始める前に、消す前と同じ中身で戻る
  seen = null;
  await wrapped.runTurn({ ...base, sessionId: old.id, prompt: 'after a month' });
  assert.equal(seen, old.text, '消した写しは、エージェントに渡る前に同じ中身で戻る');
  assert.equal(seen.includes('private reasoning'), false, '作り直した写しにも推論は入らない');
  // その後の発言が増えても、作り直すのは渡した範囲
  await fs.rm(fileFor(old.id));
  await ensureHandoffFile(old.id);
  assert.equal(await fs.readFile(fileFor(old.id), 'utf8'), old.text, '画面で開く前の作り直しは、渡した全文と同じ');

  // 巻き戻しは、発言を減らす前に写しを作り直す
  await age(old.id);
  await restartAndSweep();
  assert.equal(await exists(fileFor(old.id)), false);
  const target = (await wrapped.getMessages(old.id, { fullResults: true })).find(m => m.role === 'user' && m.text === 'after a month');
  await wrapped.rewind(old.id, { beforeMessageId: target.uuid });
  assert.equal(await fs.readFile(fileFor(old.id), 'utf8'), old.text, '巻き戻しの前に写しを作り直す');

  // 実行中の会話の写しは、古くても消さない
  const running = await handedOff();
  await closeConversations();
  during = async (args) => {
    if (args.hostSessionId !== running.id) return;
    await age(running.id);
    await sweep();
    assert.equal(await exists(fileFor(running.id)), true, '実行中の会話の写しは消さない');
  };
  await wrapped.runTurn({ ...base, sessionId: running.id, prompt: 'long turn' });
  during = null;

  // 消している最中（中身を確かめている間）に送信が来たら、消さない
  const racing = await handedOff();
  await closeConversations();
  const readFile = fs.readFile;
  let sending = null;
  fs.readFile = async function (file, ...rest) {
    if (!sending && file === fileFor(racing.id)) {
      fs.readFile = readFile;
      seen = null;
      sending = wrapped.runTurn({ ...base, sessionId: racing.id, prompt: 'while sweeping' });
    }
    return readFile.call(this, file, ...rest);
  };
  try { await sweep(); } finally { fs.readFile = readFile; }
  assert.ok(sending, '片付けが写しを読んでいる間に送信を始めた');
  await sending;
  assert.equal(seen, racing.text, '送信中の会話のエージェントは写しを読める');
  assert.equal(await exists(fileFor(racing.id)), true, '送信が来た会話の写しは残る');
}

// 引き継ぎは非公開の推論を除いた写し（handoff-<sha256>.json）を指す。ネイティブの会話が 2 ターン目以降も読むので、ターンが成功しても消さない。
// 起動時の片付けは、どの会話にも対応しない写しだけを消す（会話が残っているものは、nativeId の有無に関わらず残す）
export async function handoffCleanupContracts() {
  const fs = await import('node:fs/promises');
  const path = await import('node:path');
  const crypto = await import('node:crypto');
  const store = await import('../../core/store.mjs');
  const { closeConversations } = await import('../../core/conversations.mjs');
  const fileFor = id => path.join(store.dataDir, `handoff-${crypto.createHash('sha256').update(id).digest('hex')}.json`);
  const exists = async file => fs.stat(file).then(() => true, () => false);
  const sessions = new Map();
  let seq = 0, rowSeq = 0, promptRef = null, copyDuringTurn = null;
  const native = { id: 'claude', capabilities: {},
    async getMessages(id) { return structuredClone(sessions.get(id) ?? []); },
    async getSession(id) { return sessions.has(id) ? { sessionId: id, title: id } : null; },
    async transcriptFileMissing(id) { return !sessions.has(id); },
    async runTurn(args) {
      const id = args.sessionId ?? `handoff-native-${++seq}`;
      if (!args.sessionId) args.emit({ type: 'session', sessionId: id, first: true });
      if (args.hostSessionId) {
        promptRef = args.prompt.includes(fileFor(args.hostSessionId)) ? fileFor(args.hostSessionId) : null;
        copyDuringTurn = promptRef ? JSON.parse(await fs.readFile(promptRef, 'utf8')) : null;
      }
      if (args.fail) throw new Error('handoff failed');
      const rows = sessions.get(id) ?? [];
      rows.push({ role: 'user', uuid: `hu${++rowSeq}`, text: args.prompt }, { role: 'assistant', uuid: `ha${rowSeq}`, text: 'done' });
      sessions.set(id, rows);
      return { sessionId: id };
    },
  };
  const wrapped = wrapBackend(native);
  const base = { emit() {}, askPermission: async () => ({ behavior: 'deny' }) };
  const id = await createConversation(native, {});
  Object.assign(await conversation(id), { messages: [{ role: 'assistant', uuid: 'old-handoff', text: 'kept handoff history', thinking: 'private reasoning' }], base: 1, nativeId: null, _dirty: true });

  await wrapped.runTurn({ ...base, sessionId: id, prompt: 'continue handoff' });
  assert.equal(promptRef, fileFor(id), '引き継ぎの文は写しのファイルを指す');
  assert.equal(copyDuringTurn.messages[0].text, 'kept handoff history', '写しに前のターンまでの発言が入る');
  assert.equal(copyDuringTurn.messages[0].thinking, undefined, '写しに非公開の推論は入らない');
  assert.ok((await conversation(id)).nativeId, '新しいネイティブの会話を採用している');
  assert.equal(await exists(fileFor(id)), true, '成功したターンの後も写しは残る（2 ターン目以降も読む）');

  Object.assign(await conversation(id), { nativeId: null, base: (await conversation(id)).messages.length, _dirty: true });
  await assert.rejects(wrapped.runTurn({ ...base, sessionId: id, prompt: 'failed handoff', fail: true }), { message: 'handoff failed' });
  assert.equal(await exists(fileFor(id)), true, '失敗したターンの後も写しは残る');

  // 既に溜まった写しの起動時の片付け: どの会話にも対応しないものだけを外し、会話が残っているものは nativeId の有無に関わらず残す
  const pending = await createConversation(native, {});
  Object.assign(await conversation(pending), { messages: [{ role: 'user', uuid: 'pending-handoff', text: 'pending history' }], base: 1, nativeId: null, _dirty: true });
  await createConversation(native, {});   // pending の変更を保存に通す
  const adoptedFile = fileFor(id), pendingFile = fileFor(pending);
  const orphanFile = path.join(store.dataDir, `handoff-${crypto.createHash('sha256').update('no-such-conversation').digest('hex')}.json`);
  await fs.writeFile(pendingFile, '{}');
  await fs.writeFile(orphanFile, '{}');
  await closeConversations();
  await conversation(pending);
  assert.equal(await exists(adoptedFile), true, '会話が残っている写しは nativeId があっても残す');
  assert.equal(await exists(pendingFile), true, '会話が残っている写しは nativeId が無くても残す');
  assert.equal(await exists(orphanFile), false, '持ち主の無い写しは起動時に外す');
}

// 「会話の区切りで、記録から組み立て直す」は、記憶の受け渡しに頼らない（全 bot 共通の記憶を廃したあとも bot でないふつうの会話で動く）。
// 区切りの印（rebuild）が立ち、設定が ON なら、次の送信の引き継ぎは記録から組み立てた文になり、新しい会話を採用した区切りで印を使い切る。OFF なら今の JSON の写しのまま
export async function rebuildContracts() {
  const store = await import('../../core/store.mjs');
  const { agentT } = await import('../../core/i18n.mjs');
  const turns = [], reports = [];
  let seq = 0;
  const native = { id: 'fake',
    async getMessages() { return [{ role: 'user', uuid: 'rebuild-input', text: 'ok' }]; },
    async getSession() { return { title: 'Rebuild' }; },
    async runTurn(args) {
      turns.push(args);
      args.emit({ type: 'session', sessionId: `rebuild-native-${++seq}` });
      return 'ok';
    },
  };
  const wrapped = wrapBackend(native);
  const args = { prompt: 'next-request', locale: 'en', emit() {}, askPermission: async () => ({ behavior: 'deny' }), onContextRebuild: (info) => reports.push(info) };
  const marked = async () => {
    const id = await createConversation(native, { title: 'Rebuild' });
    const record = await conversation(id);
    record.messages = [{ role: 'user', uuid: 'r-1', text: 'rebuild-first-request' }, { role: 'assistant', uuid: 'r-2', text: 'rebuild-first-answer' }];
    record.base = record.messages.length;
    record.rebuild = { kind: 'switch', beforeTokens: 1000 };
    return { id, record };
  };

  await store.setPref('contextRebuild', true);
  const on = await marked();
  assert.equal((await store.get(on.id))?.bot, undefined, 'The conversation is an ordinary one (no bot)');
  await wrapped.runTurn({ ...args, sessionId: on.id });
  assert.equal(turns[0].sessionId, null);
  assert.ok(turns[0].prompt.includes('rebuild-first-request') && turns[0].prompt.includes('next-request'));
  assert.ok(turns[0].prompt.includes(agentT('en', 'handoff.rebuild.userTitle', { count: 1 })), 'The handoff is rebuilt from the records');
  assert.equal(turns[0].prompt.includes('"messages"'), false, 'It is not the JSON copy of the history');
  assert.deepEqual(reports.map((r) => [r.kind, r.phase]), [['switch', 'start'], ['switch', 'complete']]);
  assert.equal(on.record.rebuild, undefined, 'The mark is used up when the new conversation is adopted');

  await store.setPref('contextRebuild', false);
  reports.length = 0;
  const off = await marked();
  await wrapped.runTurn({ ...args, sessionId: off.id });
  assert.ok(turns[1].prompt.includes('"messages"') && turns[1].prompt.includes('rebuild-first-request'), 'Off: the JSON copy as before');
  assert.equal(turns[1].prompt.includes(agentT('en', 'handoff.rebuild.userTitle', { count: 1 })), false);
  assert.deepEqual(reports, []);
}

// 隠れた会話（夜の整理・心拍）の片付け。ネイティブの会話を消せるときだけ host の記録ごと消す。
// host の記録だけを消すと、隠していたネイティブの会話が一覧に出てくる（wrapBackend の listSessions は記録が持つネイティブの id だけを隠す）
export async function hiddenDeleteContracts() {
  const { deleteHiddenConversation } = await import('../../core/conversations.mjs');
  const deleted = [];
  const natives = new Set(['n-old', 'n-now', 'n-user']);
  const native = { id: 'fakeish', capabilities: {},
    async listSessions() { return [...natives].map(sessionId => ({ sessionId, title: sessionId })); },
    async getSession(id) { return natives.has(id) ? { sessionId: id } : null; },
    async deleteSession(id) { deleted.push(id); natives.delete(id); },
  };
  const wrapped = wrapBackend(native);
  const id = await createConversation(native, { title: 'learner' });
  const entry = await conversation(id);
  entry.nativeId = 'n-now';
  entry.segments = [{ backend: 'fakeish', nativeId: 'n-old' }, { backend: 'fakeish', nativeId: 'n-now' }];
  const before = (await wrapped.listSessions()).map(r => r.sessionId);
  assert.ok(before.includes(id) && !before.includes('n-now') && !before.includes('n-old') && before.includes('n-user'), 'The record hides its native segments');
  assert.equal(await deleteHiddenConversation(id, () => wrapped), true);
  assert.deepEqual(deleted.sort(), ['n-now', 'n-old'], 'Every native segment is deleted');
  assert.equal(await conversation(id), null, 'The host record is gone');
  const after = (await wrapped.listSessions()).map(r => r.sessionId);
  assert.deepEqual(after, ['n-user'], 'Neither the record nor its native sessions come back in the list');

  // ネイティブの会話を消せないバックエンドなら何もしない（記録が残り、ネイティブの会話は隠れたまま）
  const keepNative = { id: 'nodelete', capabilities: {}, async listSessions() { return [{ sessionId: 'k-1' }]; }, async getSession() { return null; } };
  const keepWrapped = wrapBackend(keepNative);
  const kept = await createConversation(keepNative, { title: 'pulse' });
  Object.assign(await conversation(kept), { nativeId: 'k-1', segments: [{ backend: 'nodelete', nativeId: 'k-1' }] });
  assert.equal(await deleteHiddenConversation(kept, () => keepWrapped), false);
  assert.ok(await conversation(kept), 'The record stays');
  assert.ok(!(await keepWrapped.listSessions()).some(r => r.sessionId === 'k-1'), 'Its native session stays hidden');
  // まだ送っていない（ネイティブの会話が無い）なら、消せないバックエンドでも消す
  const unsent = await createConversation(keepNative, {});
  assert.equal(await deleteHiddenConversation(unsent, () => keepWrapped), true);
  assert.equal(await conversation(unsent), null);
}

// 送った会話の削除（sessions.delete）。Pleiad の記録（索引・本文のファイル）だけを消し、ネイティブの会話は消さない（deleteSession を呼ばない）。
// 残したネイティブの会話は、消した印（DB の deleted_natives）で一覧から隠す。再起動（接続の開き直し）の後も隠れたまま
export async function deleteContracts() {
  const fs = await import('node:fs/promises');
  const path = await import('node:path');
  const store = await import('../../core/store.mjs');
  const { deleteConversation, closeConversations } = await import('../../core/conversations.mjs');
  const deleted = [];
  const natives = new Set(['d-old', 'd-now', 'd-cli', 'd-other']);
  const native = { id: 'keeper', capabilities: {},
    async listSessions() { return [...natives].map(sessionId => ({ sessionId, title: sessionId })); },
    async getSession(id) { return natives.has(id) ? { sessionId: id, title: id } : null; },
    async deleteSession(id) { deleted.push(id); natives.delete(id); },
  };
  const wrapped = wrapBackend(native);
  const id = await createConversation(native, { title: 'sent' });
  Object.assign(await conversation(id), { nativeId: 'd-now', segments: [{ backend: 'keeper', nativeId: 'd-old' }, { backend: 'keeper', nativeId: 'd-now' }],
    messages: [{ role: 'user', uuid: 'u1', text: 'hello' }], _dirty: true });
  await createConversation(native, { title: 'flush' });   // 本文のファイルを書かせる（save は _dirty の会話を書く）
  const file = path.join(store.dataDir, 'conversations', `${id}.json`);
  assert.ok(await fs.stat(file).then(() => true, () => false), 'The body file exists before deleting');
  assert.equal(await deleteConversation(id), true);
  assert.deepEqual(deleted, [], 'The native conversations are not deleted');
  assert.ok(natives.has('d-old') && natives.has('d-now'), 'The native transcripts stay');
  assert.equal(await conversation(id), null, 'The host record is gone');
  assert.ok(!(await fs.stat(file).then(() => true, () => false)), 'The body file is gone');
  let listed = (await wrapped.listSessions()).map(r => r.sessionId);
  assert.ok(!listed.includes(id) && !listed.includes('d-old') && !listed.includes('d-now') && listed.includes('d-cli'), `Deleted natives do not come back: ${listed}`);
  assert.equal(await wrapped.getSession('d-now'), null, 'A deleted native id is not found by id either');
  // ネイティブだけの行（Pleiad の記録が無い。id がネイティブの id）も消せる
  assert.equal(await deleteConversation('d-cli', 'keeper'), false);
  listed = (await wrapped.listSessions()).map(r => r.sessionId);
  assert.ok(!listed.includes('d-cli') && listed.includes('d-other') && natives.has('d-cli'), `A native-only row is hidden and kept: ${listed}`);
  // 開き直し（再起動）の後も隠れたまま
  await closeConversations();
  listed = (await wrapped.listSessions()).map(r => r.sessionId);
  assert.ok(!['d-old', 'd-now', 'd-cli'].some(x => listed.includes(x)) && listed.includes('d-other'), `Still hidden after reopening: ${listed}`);
  assert.deepEqual(deleted, []);
}

// Claude Code は、プロンプトを渡す前に中断されたターンでも session_id を先に返すが、その transcript は作られない（core/conversations.mjs の runOnce）。
// 採用した id を残すと、次のターンが `No conversation found with session ID` で毎回落ちる。身代わりは transcript の有無だけを持つ
export async function abandonedSessionContracts() {
  const sessions = new Map(), calls = [];
  let seq = 0, rowSeq = 0;
  const native = { id: 'claude', capabilities: {},
    async getMessages(id) { return structuredClone(sessions.get(id) ?? []); },
    async getSession(id) { return sessions.has(id) ? { sessionId: id } : null; },
    async transcriptFileMissing(id) { return !sessions.has(id); },
    async runTurn(args) {
      calls.push({ sessionId: args.sessionId, prompt: args.prompt });
      if (args.sessionId && !sessions.has(args.sessionId)) throw new Error(`Claude Code returned an error result: No conversation found with session ID: ${args.sessionId}`);
      const id = args.sessionId ?? `claude-native-${++seq}`;
      if (!args.sessionId) args.emit({ type: 'session', sessionId: id, first: true });
      if (args.abandon) return { sessionId: id };       // プロンプトを渡す前に中断。transcript は作られない
      const rows = sessions.get(id) ?? [];
      rows.push({ role: 'user', uuid: `u${++rowSeq}`, text: args.prompt }, { role: 'assistant', uuid: `a${rowSeq}`, text: 'done' });
      sessions.set(id, rows);
      return { sessionId: id };
    },
  };
  const wrapped = wrapBackend(native);
  const rebuildReports = [];
  const base = { emit() {}, askPermission: async () => ({ behavior: 'deny' }), onContextRebuild: async info => { rebuildReports.push(info); } };
  // server と同じく AbortController を渡す（core/server.mjs の signal: turn.ac）
  const abort = new AbortController(); abort.abort();

  // (a) 最初のターンが session id だけ出して、プロンプトを渡さずに終わる。nativeId は残らず、次のターンは resume を付けずに新規で走る
  const id = await createConversation(native, {});
  const aborted = await wrapped.runTurn({ ...base, sessionId: id, prompt: 'first', abandon: true, signal: abort });
  assert.equal(aborted.sessionId, 'claude-native-1', '中断は中断のまま返る（historyUnreadable で上書きしない）');
  const record = await conversation(id);
  assert.equal(record.nativeId, null);
  assert.deepEqual(record.segments, []);
  // 失敗で終わるターンも元のエラーのまま
  const failing = wrapBackend({ ...native, async runTurn(args) { args.emit({ type: 'session', sessionId: 'claude-native-x', first: true }); throw new Error('boom before prompt'); } });
  const failId = await createConversation(native, {});
  await assert.rejects(failing.runTurn({ ...base, sessionId: failId, prompt: 'x' }), { message: 'boom before prompt' });
  assert.equal((await conversation(failId)).nativeId, null);
  await wrapped.runTurn({ ...base, sessionId: id, prompt: 'second' });
  assert.deepEqual(calls.map(c => c.sessionId), [null, null], '次のターンは resume を付けない');
  assert.equal(record.nativeId, 'claude-native-2');
  assert.deepEqual(record.segments.map(s => s.nativeId), ['claude-native-2']);
  assert.ok(sessions.has('claude-native-2') && record.messages.some(m => m.text === 'second'));
  // ターンが成功したのに transcript が無いのは、これまでどおり historyUnreadable
  const silent = wrapBackend({ ...native, async runTurn(args) { args.emit({ type: 'session', sessionId: 'claude-native-ok', first: true }); return {}; } });
  const silentId = await createConversation(native, {});
  await assert.rejects(silent.runTurn({ ...base, sessionId: silentId, prompt: 'x' }), { message: translate('conversations.historyUnreadable') });

  // ターン前から nativeId があって transcript もある会話は、今までどおり
  calls.length = 0;
  await wrapped.runTurn({ ...base, sessionId: id, prompt: 'third' });
  assert.deepEqual(calls.map(c => c.sessionId), ['claude-native-2']);
  assert.equal(record.nativeId, 'claude-native-2');

  // (b) すでに transcript の無い nativeId を持つ空の会話は、次のターンで新規に始まる（壊れた会話の救済）
  const broken = await createConversation(native, {});
  Object.assign(await conversation(broken), { nativeId: 'ghost', segments: [{ backend: 'claude', nativeId: 'ghost' }] });
  calls.length = 0;
  await wrapped.runTurn({ ...base, sessionId: broken, prompt: 'rescue' });
  assert.deepEqual(calls.map(c => c.sessionId), [null], 'resume を付けずに新しい session で始める');
  const rescued = await conversation(broken);
  assert.equal(rescued.nativeId, 'claude-native-3');
  assert.deepEqual(rescued.segments.map(s => s.nativeId), ['claude-native-3']);
  // それでも空で終わるなら、無限に繰り返さず採用を戻す（送り直しは 1 回だけ）
  const stuck = await createConversation(native, {});
  Object.assign(await conversation(stuck), { nativeId: 'ghost-2', segments: [{ backend: 'claude', nativeId: 'ghost-2' }] });
  calls.length = 0;
  await wrapped.runTurn({ ...base, sessionId: stuck, prompt: 'again', abandon: true, signal: abort });
  assert.equal(calls.length, 1);
  assert.equal((await conversation(stuck)).nativeId, null);

  // (c) 本文のある会話でも、消えた transcript は Pleiad の記録から組み立て直して続ける
  const full = await createConversation(native, {});
  Object.assign(await conversation(full), { nativeId: 'ghost-3', segments: [{ backend: 'claude', nativeId: 'ghost-3' }], messages: [{ role: 'user', uuid: 'old', text: 'kept' }] });
  calls.length = 0;
  await wrapped.runTurn({ ...base, sessionId: full, prompt: 'continue-after-loss' });
  assert.deepEqual(calls.map(c => c.sessionId), [null], '消えた transcript は resume せず新しい session で始める');
  assert.match(calls[0].prompt, /HISTORY[\s\S]*kept[\s\S]*continue-after-loss/, '記録からの引き継ぎをプロンプトに載せる');
  const rescuedFull = await conversation(full);
  assert.notEqual(rescuedFull.nativeId, 'ghost-3');
  assert.ok(rescuedFull.nativeId?.startsWith('claude-native-'), '新しい nativeId を採用する');
  assert.deepEqual(rescuedFull.segments.map(s => s.nativeId), [rescuedFull.nativeId], '消えた nativeId は段から外す');
  assert.ok(rescuedFull.messages.some(m => m.text === 'kept'), 'Pleiad 側の記録は消えない');
  assert.equal(rescuedFull.messages.filter(m => m.kind === 'contextNote' && m.tag === 'transcript-rescue').length, 0, 'transcript の救済の注は残さない（区切りは rebuild の記録）');
  assert.ok(!calls[0].prompt.includes('"messages"'), '記録から組み立て直した引き継ぎ（JSON の写しではない）を渡す');
  const recoveredStart = rebuildReports.find(info => info.kind === 'recover' && info.phase === 'start');
  const recoveredDone = rebuildReports.find(info => info.kind === 'recover' && info.phase === 'complete');
  assert.ok(recoveredStart && recoveredDone, 'recover の区切りは start と complete を報告する');
  assert.equal(recoveredDone.id, recoveredStart.id, '組み立て中の印とできた区切りは同じ id');
  assert.ok(recoveredDone.ref && recoveredDone.stats, 'complete は渡した全文と内訳を持つ');
  const firstNewUser = rescuedFull.messages.findIndex(m => m.text === 'continue-after-loss');
  assert.equal(rescuedFull.base, firstNewUser, '組み立てた部分と新しいターンの境を base に残す');
  // 次のターンは新しい nativeId を再開し、知らせを増やさない
  calls.length = 0;
  await wrapped.runTurn({ ...base, sessionId: full, prompt: 'next-after-loss' });
  assert.deepEqual(calls.map(c => c.sessionId), [rescuedFull.nativeId]);
  const afterNext = await conversation(full);
  assert.equal(afterNext.messages.filter(m => m.kind === 'contextNote' && m.tag === 'transcript-rescue').length, 0);
  // 新しい区間の発言から巻き戻せる（古い nativeId を外しても uuid の解釈で例外にならない）
  const rewindTarget = afterNext.messages.find(m => m.text === 'continue-after-loss')?.uuid;
  assert.ok(rewindTarget?.startsWith(`claude:${rescuedFull.nativeId}:`), '新しい区間の発言は新しい nativeId の uuid を持つ');
  const rewound = await wrapped.rewind(full, { beforeMessageId: rewindTarget });
  assert.equal(rewound.mode, 'host');
  const rewoundRecord = await conversation(full);
  assert.equal(rewoundRecord.nativeId, null);
  assert.ok(rewoundRecord.messages.some(m => m.text === 'kept'));
  assert.ok(!rewoundRecord.messages.some(m => m.text === 'continue-after-loss'));
  // transcript のファイルが無いと言い切れない（EBUSY・EACCES・解析の失敗）ときは、本文があっても外さない
  for (const [label, fileMissing] of [['EBUSY', null], ['EACCES', null], ['parse-failure', false]]) {
    const guarded = wrapBackend({ ...native, async transcriptFileMissing() { return fileMissing; } });
    const ghost = `ghost-${label}`;
    const guardedId = await createConversation(native, {});
    Object.assign(await conversation(guardedId), { nativeId: ghost, segments: [{ backend: 'claude', nativeId: ghost }], messages: [{ role: 'user', uuid: 'old', text: 'kept' }] });
    calls.length = 0;
    await assert.rejects(guarded.runTurn({ ...base, sessionId: guardedId, prompt: 'x' }), new RegExp(ghost));
    assert.equal((await conversation(guardedId)).nativeId, ghost, `${label} では nativeId を外さない`);
  }
  // Claude 以外でも、記録の有無を確かめる口（transcriptFileMissing）を持つ接続先は同じ道で救う（Devin は夜の整理が古い会話を消す）
  {
    const devinLike = { ...native, id: 'devin', async transcriptFileMissing(id) { return id === 'devin-swept'; } };
    const swept = wrapBackend(devinLike);
    const sweptId = await createConversation(devinLike, {});
    Object.assign(await conversation(sweptId), { nativeId: 'devin-swept', segments: [{ backend: 'devin', nativeId: 'devin-swept' }], messages: [{ role: 'user', uuid: 'old', text: 'kept' }] });
    calls.length = 0; rebuildReports.length = 0;
    await swept.runTurn({ ...base, sessionId: sweptId, prompt: 'after-sweep' });
    assert.ok(calls.every(c => c.sessionId !== 'devin-swept'), '消えた Devin の会話を resume しない');
    assert.ok(rebuildReports.some(info => info.kind === 'recover' && info.phase === 'complete'), '記録から組み立て直して新しい会話へ引き継ぐ');
    assert.match(calls.at(-1).prompt, /kept[\s\S]*after-sweep/, '本文は記録から引き継ぐ');
  }
  // 言い切れなかったのに、Claude が resume を断った（nativeUnusable。プロンプトは渡す前）ときは、記録からの引き継ぎで 1 回だけやり直す。二重には送らない
  {
    const refusing = { ...native, async transcriptFileMissing() { return null; },
      async runTurn(args) {
        if (args.sessionId) {
          calls.push({ sessionId: args.sessionId, prompt: args.prompt });
          throw Object.assign(new Error(`Claude Code returned an error result: No conversation found with session ID: ${args.sessionId}`), { nativeUnusable: true });
        }
        return native.runTurn(args);
      } };
    const refused = wrapBackend(refusing);
    const refusedId = await createConversation(native, {});
    Object.assign(await conversation(refusedId), { nativeId: 'ghost-refused', segments: [{ backend: 'claude', nativeId: 'ghost-refused' }], messages: [{ role: 'user', uuid: 'old', text: 'kept' }] });
    calls.length = 0; rebuildReports.length = 0;
    const sessionsBefore = sessions.size;
    await refused.runTurn({ ...base, sessionId: refusedId, prompt: 'after-refusal' });
    assert.deepEqual(calls.map(c => c.sessionId), ['ghost-refused', null], '断られたら resume を付けずに 1 回だけやり直す');
    assert.equal(sessions.size, sessionsBefore + 1, '断りはプロンプトを渡す前なので、新しい会話に届くのは 1 回だけ');
    assert.match(calls[1].prompt, /HISTORY[\s\S]*kept[\s\S]*after-refusal/);
    assert.ok(rebuildReports.some(info => info.kind === 'recover' && info.phase === 'complete'), '区切りは recover の 1 本');
    const refusedRecord = await conversation(refusedId);
    assert.ok(refusedRecord.nativeId?.startsWith('claude-native-'));
    assert.ok(!refusedRecord.segments.some(s => s.nativeId === 'ghost-refused'));
    // 新しい会話がまた断ったら、同じ会話へ送り続けずに失敗にする
    const hopeless = wrapBackend({ ...refusing, async runTurn(args) { calls.push({ sessionId: args.sessionId }); throw Object.assign(new Error('No conversation found with session ID: z'), { nativeUnusable: true }); } });
    const hopelessId = await createConversation(native, {});
    Object.assign(await conversation(hopelessId), { nativeId: 'ghost-z', segments: [{ backend: 'claude', nativeId: 'ghost-z' }], messages: [{ role: 'user', uuid: 'old', text: 'kept' }] });
    calls.length = 0;
    await assert.rejects(hopeless.runTurn({ ...base, sessionId: hopelessId, prompt: 'x' }), /No conversation found/);
    assert.equal(calls.length, 2, '試すのは 1 回きり');
  }

  // bot の会話を組み立て直したときは、核の記憶と差分の文脈を次のターンで取り直す
  const store = await import('../../core/store.mjs');
  const botFull = await createConversation(native, {});
  Object.assign(await conversation(botFull), { nativeId: 'ghost-bot', segments: [{ backend: 'claude', nativeId: 'ghost-bot' }], messages: [{ role: 'user', uuid: 'old', text: 'kept' }] });
  await store.setSessionData(botFull, 'bot', { botId: 'b_rescue', kind: 'dm', channelId: 'c_rescue', threadId: 'p_rescue', postCursor: 'p_rescue',
    workNotesVersion: WORK_NOTES_VERSION, snapshotDue: false, delivered: ['memo'], todoVersions: { todo: 1 }, botTodoVersions: { botTodo: 1 }, otherThreadsVersions: { other: 1 } }, { durable: true });
  await wrapped.prepareTurn(botFull);
  const preparedBot = (await store.get(botFull)).bot;
  assert.equal(preparedBot.snapshotDue, true, 'server が notes を組み立てる前の prepareTurn で取り直しを立てる');
  assert.equal((await conversation(botFull)).nativeId, null, 'prepareTurn で消えた nativeId を外す');
  await wrapped.runTurn({ ...base, sessionId: botFull, prompt: 'continue-bot' });
  const rescuedBot = (await store.get(botFull)).bot;
  assert.equal(rescuedBot.snapshotDue, true);
  assert.deepEqual(rescuedBot.delivered, []);
  assert.deepEqual(rescuedBot.todoVersions, {});
  assert.deepEqual(rescuedBot.botTodoVersions, {});
  assert.deepEqual(rescuedBot.otherThreadsVersions, {});
}

// transcript の無い nativeId を持つ会話の、題・状態の変更と削除（core/conversations.mjs の nativeSessionMissing）。
// SDK は transcript が無いと renameSession・tagSession・deleteSession を `Session <id> not found in any project directory` で断る。Pleiad の記録だけで通す
export async function missingTranscriptContracts() {
  const store = await import('../../core/store.mjs');
  const { deleteHiddenConversation } = await import('../../core/conversations.mjs');
  const gone = id => Object.assign(new Error(`Session ${id} not found in any project directory`), { code: 'ENOENT' });
  const calls = [];
  const native = { id: 'claude', capabilities: { title: true, tag: true },
    async setTitle(id) { calls.push(['setTitle', id]); throw gone(id); },
    async setTag(id) { calls.push(['setTag', id]); throw gone(id); },
    async deleteSession(id) { calls.push(['deleteSession', id]); throw gone(id); },
  };
  const wrapped = wrapBackend(native);
  for (const messages of [[], [{ role: 'user', uuid: 'old', text: 'kept' }]]) {
    calls.length = 0;
    const id = await createConversation(native, { title: 'old title' });
    Object.assign(await conversation(id), { nativeId: 'ghost-m', segments: [{ backend: 'claude', nativeId: 'ghost-m' }], messages });
    await wrapped.setTag(id, 'doing');
    await wrapped.setTitle(id, 'new title');
    const meta = await store.get(id);
    assert.equal(meta.status, 'doing', '状態は Pleiad の記録に残る');
    assert.equal(meta.title, 'new title', '題は Pleiad の記録に残る');
    assert.deepEqual(calls, [['setTag', 'ghost-m'], ['setTitle', 'ghost-m']], 'ネイティブへは書こうとして、断られても失敗にしない');
    assert.equal(await deleteHiddenConversation(id, () => wrapped), true, 'ネイティブに消す物が無ければ消せたとみなす');
    assert.equal(await conversation(id), null);
  }
  // Pleiad の記録が無いネイティブだけの会話でも、transcript が消えていれば題・状態の変更は失敗にしない
  await wrapped.setTitle('native-only-ghost', 'x');
  await wrapped.setTag('native-only-ghost', 'doing');
  // 外で作った会話の印と、Pleiad で続けた位置は、見つかったときに小さな印だけ sidecar へ残す。transcript が消えても印は残る
  {
    let origin = { source: 'cli', cwd: 'C:/work' }, handoff = { beforeMessageId: 'm9' };
    const marked = wrapBackend({ id: 'claude', capabilities: {}, async originOf() { return origin; }, async handoffOf() { return handoff; } });
    const markedId = await createConversation(native, {});
    Object.assign(await conversation(markedId), { nativeId: 'ghost-marks', segments: [{ backend: 'claude', nativeId: 'ghost-marks' }], messages: [{ role: 'user', uuid: 'old', text: 'kept' }] });
    assert.deepEqual(await marked.originOf(markedId), origin);
    assert.equal((await marked.handoffOf(markedId)).beforeMessageId, 'claude:ghost-marks:m9');
    origin = null; handoff = null;
    assert.deepEqual(await marked.originOf(markedId), { source: 'cli', cwd: 'C:/work' }, 'transcript が消えても外の印は残る');
    assert.equal((await marked.handoffOf(markedId)).beforeMessageId, 'claude:ghost-marks:m9', '続けた位置も残る');
    assert.ok(!JSON.stringify((await store.get(markedId)).externalMarks).includes('kept'), '印だけで本文は写さない');
  }
  // 別の失敗は隠さない
  const broken = wrapBackend({ ...native, async setTag() { throw new Error('EPERM: operation not permitted'); }, async deleteSession() { throw new Error('EPERM: operation not permitted'); } });
  const id = await createConversation(native, {});
  Object.assign(await conversation(id), { nativeId: 'real', segments: [{ backend: 'claude', nativeId: 'real' }] });
  await assert.rejects(broken.setTag(id, 'x'), /EPERM/);
  await assert.rejects(deleteHiddenConversation(id, () => broken), /EPERM/);
  assert.ok(await conversation(id), '消せなかった会話は残る');
}

// 分岐した会話は、閉じた Chrome の窓の静止画を自分の置き場へ複製して指す（元の会話を消すと置き場も消えるため。core/chrome/window-shots.mjs）
export async function windowShotForkContracts() {
  const store = await import('../../core/store.mjs');
  const { windowShotFolder } = await import('../../core/chrome/window-shots.mjs');
  const fs = await import('node:fs/promises');
  const path = await import('node:path');
  const native = { id: 'shots', capabilities: {},
    async getMessages() { return []; },
    async getSession() { return { title: 'window shots' }; } };
  const wrapped = wrapBackend(native);
  const id = await createConversation(native, { title: 'window shots' });
  const entry = await conversation(id);
  const folder = windowShotFolder(store.dataDir, id);
  await fs.mkdir(folder, { recursive: true });
  const file = path.join(folder, '1-aaa.png');
  await fs.writeFile(file, 'PNG-BYTES');
  entry.backend = native.id;
  entry.messages = [{ role: 'user', uuid: 'u1', text: 'open it', at: '2026-01-01T00:00:00.000Z' }, { role: 'assistant', uuid: 'a1', text: 'done', at: '2026-01-01T00:00:01.000Z' }];
  entry.base = entry.messages.length;
  entry.presents = [{ kind: 'chromeClosed', by: 'ai', at: '2026-01-01T00:00:02.000Z', path: file, chromeClosed: { by: 'agent' } },
    { kind: 'chromeClosed', by: 'ai', at: '2026-01-01T00:00:03.000Z', path: path.join(store.dataDir, 'uploads', 'chrome-window', 'elsewhere', 'x.png'), chromeClosed: { by: 'agent' } }];
  const child = (await wrapped.fork(id)).sessionId;
  const shots = (await conversation(child)).presents.filter(p => p.kind === 'chromeClosed');
  const mine = windowShotFolder(store.dataDir, child);
  assert.equal(path.dirname(shots[0].path), mine, '分岐した会話の置き場を指す');
  assert.equal(await fs.readFile(shots[0].path, 'utf8'), 'PNG-BYTES', '中身を複製する');
  assert.equal(await fs.readFile(file, 'utf8'), 'PNG-BYTES', '元の画像は残る');
  assert.equal(shots[1].path, null, '元の置き場の外のパスは複製せず、指さない');
  // 元の会話の置き場を消しても、分岐した会話の画像は残る
  await fs.rm(folder, { recursive: true, force: true });
  assert.equal(await fs.readFile(shots[0].path, 'utf8'), 'PNG-BYTES');
}

// ネイティブの分岐（Claude の停止中の会話。SDK の forkSession は UUID を付け直して transcript だけを写す）でも、
// 提示（添付・git の行・閉じた窓の静止画。core/history.mjs の会話ごとの記録）は切り口までの分を子へ写す
export async function nativeForkPresentContracts() {
  const store = await import('../../core/store.mjs');
  const { windowShotFolder } = await import('../../core/chrome/window-shots.mjs');
  const { recordPresent, anchorAttachments } = await import('../../core/history.mjs');
  const fs = await import('node:fs/promises');
  const path = await import('node:path');
  const transcripts = new Map([['sdk-source', [
    { role: 'user', uuid: 'u1', text: '[添付] C:/work/a.png', at: '2026-01-01T00:00:00.000Z' },
    { role: 'assistant', uuid: 'a1', text: 'opened', at: '2026-01-01T00:00:01.000Z' },
    { role: 'user', uuid: 'u2', text: 'more', at: '2026-01-01T00:00:10.000Z' },
    { role: 'assistant', uuid: 'a2', text: 'done', at: '2026-01-01T00:00:11.000Z' }]]]);
  let forks = 0;
  const native = { id: 'sdkfork', capabilities: { forkMessage: true },
    async getMessages(id) { return structuredClone(transcripts.get(id) ?? []); },
    async getSession(id) { return transcripts.has(id) ? { sessionId: id, title: 'sdk' } : null; },
    async fork(id, { upToMessageId } = {}) {
      const source = transcripts.get(id);
      const cut = upToMessageId ? source.findIndex(m => m.uuid === upToMessageId) : source.length - 1;
      const child = `sdk-child-${++forks}`;
      transcripts.set(child, source.slice(0, cut + 1).map(m => ({ ...m, uuid: `${child}-${m.uuid}` })));
      return { sessionId: child };
    } };
  const wrapped = wrapBackend(native);
  const folder = windowShotFolder(store.dataDir, 'sdk-source');
  await fs.mkdir(folder, { recursive: true });
  const shot = path.join(folder, '1-bbb.png');
  await fs.writeFile(shot, 'SHOT');
  await recordPresent('sdk-source', { kind: 'file', by: 'human', path: 'C:/work/a.png', turnKey: 'k1' });
  await anchorAttachments('sdk-source', 'k1', 'u1');
  // 時刻を渡せる種類（worktree の印の行）で、切り口の前後に並ぶ提示を作る（kind: 'git' は で記録をやめた）
  await recordPresent('sdk-source', { kind: 'worktree', at: '2026-01-01T00:00:00.500Z', worktree: { id: 'w1', branch: 'pleiad/ply-1', origin: 'main', conflicts: [], count: 0 } });
  await recordPresent('sdk-source', { kind: 'chromeClosed', by: 'ai', path: shot, chromeClosed: { by: 'agent' } });
  const kinds = async id => (await wrapped.getPresents(id)).map(p => p.kind);

  // 会話全体の分岐（切り口なし）: 全部写す
  const whole = (await wrapped.fork('sdk-source')).sessionId;
  assert.deepEqual(await kinds(whole), ['file', 'worktree', 'chromeClosed'], '提示を丸ごと写す');
  const copied = await wrapped.getPresents(whole);
  assert.equal(copied[0].messageId, `${whole}-u1`, '添付の結び付けを、付け直した UUID へ移す');
  assert.equal(path.dirname(copied[2].path), windowShotFolder(store.dataDir, whole), '閉じた窓の静止画は分岐した会話の置き場を指す');
  assert.equal(await fs.readFile(copied[2].path, 'utf8'), 'SHOT', '静止画を複製する');
  const timeline = (await import('../../web/timeline.mjs')).buildItems(await wrapped.getMessages(whole), copied);
  assert.equal(timeline.find(item => item.kind === 'present' && item.p.kind === 'file')?.anchorMi, 0, '添付は分岐先でも元の発言の後に出る');

  // ここから分岐（upToMessageId）: 切り口より後の提示は写さない
  const upTo = (await wrapped.fork('sdk-source', { upToMessageId: 'a1' })).sessionId;
  assert.deepEqual(await kinds(upTo), ['file', 'worktree'], '切り口までの提示だけを写す');
  assert.equal((await fs.readdir(windowShotFolder(store.dataDir, upTo)).catch(() => [])).length, 0, '写さない静止画は複製しない');

  // 元の会話の提示は変わらない
  assert.deepEqual(await kinds('sdk-source'), ['file', 'worktree', 'chromeClosed']);
}

// 返答の下の変更の行（kind: 'git'）は記録をやめた。古い会話のファイルに残った行は、
// 書き換えずに残し、画面へ返すときと画面で並べるときに黙って省く（壊れた表示や「未知の種類」の表示にしない）
export async function legacyGitPresentContracts() {
  const history = await import('../../core/history.mjs');
  const { buildItems, showsAsCard } = await import('../../web/timeline.mjs');
  const sid = 'legacy-git-present';
  const legacy = (at, n) => ({ at, kind: 'git', caption: null, path: null, by: 'ai', git: { files: n, additions: n, deletions: 0, commits: 1, rows: [] } });

  // 新しく記録しようとしても残さない（返り値は null。ファイルも作らない）
  assert.equal(await history.recordPresent(sid, { kind: 'git', git: { files: 1 } }), null, 'git の present は記録しない');
  assert.deepEqual(await history.readPresents(sid), [], '記録しなかったので、ファイルも空');

  // 古い版が残した行を、そのままの形でファイルに置く（file・text の並びの間に git が挟まる）
  await history.seedPresents(sid, [
    legacy('2026-01-01T00:00:01.000Z', 3),
    { at: '2026-01-01T00:00:02.000Z', kind: 'text', caption: null, path: null, by: 'ai', content: 'first-body' },
    legacy('2026-01-01T00:00:03.000Z', 5),
    { at: '2026-01-01T00:00:04.000Z', kind: 'text', caption: null, path: null, by: 'ai', content: 'second-body' },
  ]);
  const raw = await history.readPresents(sid);
  assert.deepEqual(raw.map(p => p.kind), ['git', 'text', 'git', 'text'], '保存した行は書き換えず、読むときの並びのまま');
  assert.deepEqual(history.shownPresents(raw).map(p => p.kind), ['text', 'text'], '画面へ返す提示から git を省く');
  assert.equal(history.shownPresents(undefined), undefined, '配列でないものは触らない');

  // 画面へ返す履歴（loadTranscript）にも git は出ない
  const loaded = await history.loadTranscript(sid, { getMessages: async () => [] });
  assert.deepEqual(loaded.presents.map(p => p.kind), ['text', 'text'], '履歴の提示に git は含まれない');

  // 本文を取りに行く口（/present-body）は、画面が持つ並び（git を省いた並び）の通し番号で指す
  assert.equal(await history.findPresentBody(sid, null, { i: 0, at: '2026-01-01T00:00:02.000Z', field: 'content' }), 'first-body');
  assert.equal(await history.findPresentBody(sid, null, { i: 1, at: '2026-01-01T00:00:04.000Z', field: 'content' }), 'second-body');
  assert.equal(await history.findPresentBody(sid, null, { i: 1, at: '2026-01-01T00:00:03.000Z', field: 'content' }), null, 'git の行の本文は取れない');

  // 巻き戻しは記録のままの並び（git を含む）で数えるので、残す添字で git の行も一緒に落ちる・残る
  await history.keepPresents(sid, new Set([0, 1]));
  assert.deepEqual((await history.readPresents(sid)).map(p => p.kind), ['git', 'text'], '記録の並びの添字で残す');
  await history.forgetPresents(sid);
  assert.deepEqual(await history.readPresents(sid), []);

  // 画面の並べ方（web/timeline.mjs）: 古い git の行は、時刻があっても発言の間に出さない。ほかの提示の通し番号は詰めない
  const messages = [{ role: 'user', text: 'a', at: '2026-01-01T00:00:00.000Z' }, { role: 'assistant', text: 'b', at: '2026-01-01T00:00:05.000Z' }];
  const items = buildItems(messages, raw);
  const presents = items.filter(i => i.kind === 'present');
  assert.deepEqual(presents.map(i => i.p.kind), ['text', 'text'], '並べた行に git は無い');
  assert.deepEqual(presents.map(i => i.pi), [1, 3], '通し番号は記録の並びのまま');
  assert.equal(presents.every(i => showsAsCard(i, new Set())), true, '残った行は別カードで出す');
  assert.equal(showsAsCard({ p: { kind: 'git' }, anchorMi: -1 }, new Set()), false, '古い git の行は、渡されても別カードで出さない');
}
