// 同じ保存データを、起きている時の読み方（loadSession）と止まっている時の読み方（stopped-read）で読み、行が同じかを比べる。
// tests/unit/stopped-read.mjs が別のプロセスで走らせる（データ置き場を作業用に向ける。core/store.mjs が読み込み時に決める）
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'stopped-read-rows-'));
const dataDir = path.join(scratch, 'data');
const agentDir = path.join(scratch, 'agent');
const readerDir = path.join(scratch, 'reader');
process.env.PLEIAD_DATA = dataDir;
process.env.AGENT_HOST_DATA = dataDir;

const { acquire, conversationTable, createDb, dbPath, sessionTable } = await import('../../core/db.mjs');
const { DATA_SCHEMA } = await import('../../core/data-schema.mjs');
const { messageShellKey } = await import('../../core/host-shell.mjs');

const BACKEND = 'pleiad-agent';
const HOST = 'hzzzzzzzzzzzzzzzzzzzzzzzzz';
const who = { uid: 'u', hostOwnerUid: 'u', owner: true, workspaceId: null };
const at = (i) => new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString();
const hashOf = (text) => createHash('sha256').update(text).digest('hex');
const json = (file, value) => fs.writeFile(file, JSON.stringify(value));

const context = '<pleiad-turn-context>\n実行の予算: 開始 2026-01-01 09:00 / 期限なし / 資源を使ってよい\n</pleiad-turn-context>';
const say = (i, role, text, more = []) => ({ role, id: `m${i}`, createdAt: at(i), content: [{ kind: 'text', text }, ...more] });
const native = [
  say(1, 'user', `${context}\n\n1+1 は？数字だけ答えてください`),
  say(2, 'assistant', '2', [{ kind: 'tool_use', toolCallId: 'call-1', name: 'bash', args: { command: 'seq 1 1000' } }]),
  { role: 'tool', content: [{ kind: 'tool_result', toolCallId: 'call-1', ok: true, result: { data: { text: 'x'.repeat(5000) } } }] },
  say(3, 'user', '<bash-input>ls</bash-input><bash-stdout>a.txt</bash-stdout><bash-stderr></bash-stderr>'),
  say(4, 'user', '依頼元からの追加の指示'),
  say(6, 'user', '予定した発言'),
  say(7, 'user', '<pleiad-interruption reason="auth">\n止めた作業の一覧\n</pleiad-interruption>'),
  say(8, 'user', 'This session is being continued from a previous conversation that ran out of context.\n\n要約'),
  say(9, 'user', '[Request interrupted by user]'),
  say(10, 'user', '人が直接送った発言'),
  say(11, 'user', '裏の作業が終わりました'),
  say(12, 'assistant', '了解しました'),
];
const sidecar = {
  relayed: [{ hash: hashOf('依頼元からの追加の指示'), sentBy: { by: 'agent', sessionId: 'parent', title: '依頼元', backend: 'claude' } }],
  deliveries: [{ hash: hashOf('人が直接送った発言'), by: 'human' }],
  taskNotices: [hashOf('裏の作業が終わりました')],
  scheduledSends: [{ text: '予定した発言', planned: Date.parse(at(5)) }],
  shellExits: { [messageShellKey({ command: 'ls', stdout: 'a.txt', stderr: null })]: 1 },
  shellKept: [{ command: 'pwd', stdout: '/w', exitCode: 0, at: at(5), backend: BACKEND, runId: 'run-kept' }],
  shellPending: [{ command: 'date', stdout: 'today', exitCode: 0, at: at(13), backend: BACKEND, runId: 'run-pending' }],
};

const sessionDir = path.join(agentDir, '.pleiad-agent', 'sessions', 'native');
await fs.mkdir(sessionDir, { recursive: true });
await fs.mkdir(path.join(dataDir, 'conversations'), { recursive: true });
await fs.mkdir(readerDir);
await json(path.join(sessionDir, 'meta.json'), { id: 'native' });
await json(path.join(sessionDir, 'snapshot.json'), { messages: native });
await json(path.join(dataDir, 'data-schema.json'), { schema: DATA_SCHEMA });
await json(path.join(dataDir, 'conversations', 'stored.json'), { messages: [
  { role: 'user', uuid: 's1', at: at(1), text: `${context}\n\n保存分だけの会話`, backend: BACKEND },
  { role: 'assistant', uuid: 's2', at: at(2), text: 'はい', backend: BACKEND },
] });

createDb(dbPath(dataDir)).close();
const { db, release } = acquire(dataDir);
const records = { talk: { backend: BACKEND, nativeId: 'native', base: 0, segments: [], info: { workspaceId: null } },
  stored: { backend: BACKEND, nativeId: null, base: 2, segments: [], info: { workspaceId: null } } };
for (const id of Object.keys(records)) sessionTable(db).writeAll(id, { title: id, backend: BACKEND, ...(id === 'talk' ? sidecar : {}) });
conversationTable(db).save(Object.entries(records).map(([id, record]) => [id, JSON.stringify(record)]));
release();

const { createStoppedReader } = await import('../../core/stopped-read/reader.mjs');
const { createStoppedCloudAccess } = await import('../../web/stopped-cloud-read.mjs');
const reader = createStoppedReader({ dataDir, agentDir, scratchDir: readerDir });
const stopped = (sessionId, page = {}) => reader.handle({ ...who, kind: 'chat', sessionId, limit: 200, ...page });
// 読む順に意味がある: 起きているホストがまだ写しを保存していない状態を、先に読む
const unsaved = await stopped('talk');

const { wrapBackend, closeConversations } = await import('../../core/conversations.mjs');
const { backend: pleiadAgent, historyMessages, readAgentHistory } = await import('../../core/backends/pleiad-agent.mjs');
const { loadSession } = await import('../../core/load-session.mjs');
const history = await import('../../core/history.mjs');
const store = await import('../../core/store.mjs');
const { createShellRuns } = await import('../../core/shell-runs.mjs');
const wrapped = wrapBackend({ id: BACKEND, capabilities: pleiadAgent.capabilities,
  getMessages: async () => historyMessages((await readAgentHistory('native', agentDir)).messages) });
const running = async (sessionId) => {
  let answer;
  await loadSession({ args: { sessionId } }, (ok, data) => { answer = { ok, data }; }, {
    runtime: { turns: new Map() }, liveReads: new Set(), getStreamSequence: () => 0,
    resolveBackendForSession: async () => wrapped, getBackend: () => wrapped, store, history,
    isInternalSessionId: async () => false, interruptedOf: () => null, sessionSearch: { refreshOpened() {} },
    shellRuns: createShellRuns({ store, emit() {} }), compactionScheduler: { get: () => null },
  });
  assert.equal(answer.ok, true, String(answer.data));
  return answer.data.messages;
};
const live = await running('talk');
const liveStored = await running('stored');

// 止まっている時の行は、無い欄を null で持つ。ts は at の写し
const comparable = (rows) => JSON.parse(JSON.stringify(rows)).map(m =>
  Object.fromEntries(Object.entries(m).filter(([key, value]) => value !== null && key !== 'ts')));
const check = async (key, run) => {
  try { await run(); console.log(`${key} contracts passed`); }
  catch (error) { console.log(`${key} failed: ${error.message.slice(0, 1500)}`); }
};

await check('fixture', () => {
  assert.deepEqual(live.map(m => m.kind ?? m.role), ['contextNote', 'user', 'assistant', 'shell', 'user', 'shell', 'user',
    'interruptionNote', 'interrupt', 'user', 'user', 'assistant', 'shell']);
  assert.equal(live[2].toolCalls[0].result.truncated, true);
});
await check('unsaved', () => assert.deepEqual(comparable(unsaved.messages), comparable(live)));
await closeConversations();
await check('saved', async () => assert.deepEqual(comparable((await stopped('talk')).messages), comparable(live)));
await check('stored', async () => assert.deepEqual(comparable((await stopped('stored')).messages), comparable(liveStored)));
await check('pages', async () => {
  const rows = [];
  for (let before = null, more = true; more;) {
    const page = await stopped('talk', { limit: 3, ...(before === null ? {} : { before }) });
    assert.equal(page.total, live.length);
    rows.unshift(...page.messages);
    before = page.nextBefore;
    more = before !== null;
  }
  assert.deepEqual(comparable(rows), comparable(live));
});
await check('screen', async () => {
  const access = createStoppedCloudAccess({ read: (_host, kind, params) => reader.handle({ ...who, kind, ...params }) });
  const first = await access.command(HOST, 'loadSession', { sessionId: 'talk', tail: 4 });
  let { messages, base } = first;
  assert.equal(base, live.length - 4);
  while (base > 0) {
    const older = await access.command(HOST, 'loadSession', { sessionId: 'talk', older: { before: base, count: 3 } });
    assert.equal(older.base + older.messages.length, base);
    assert.ok(older.base < base);
    messages = [...older.messages, ...messages];
    base = older.base;
  }
  assert.deepEqual(comparable(messages), comparable(live));
});

await reader.close();
await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
process.exit(0);
