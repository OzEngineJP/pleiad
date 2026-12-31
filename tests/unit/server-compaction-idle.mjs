import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { startFakeCompatApi } from '../lib/fake-compat-api.mjs';

export const name = 'server-compaction-idle';
export const title = '委譲の子の圧縮の空回り（Issue #1339）: 短い間隔で自動圧縮が続いたら線を「固定の部分 + 空き × 2」へ自動で広げて子の会話に残し、依頼元は起こさず次の知らせに載せる。依頼元は contextLimit で線を決められる';
const ply = (name, args) => 'ply:' + JSON.stringify({ name, arguments: args });
const VARIABLE = 'CLAUDE_CODE_AUTO_COMPACT_WINDOW';

async function pollTask(c, parent, fn, ms = 30_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const found = (await c.cmd('agentTasks')).find(row => row.parentSessionId === parent && fn(row));
    if (found) return found;
    await sleep(50);
  }
  throw new Error('委譲タスクが条件を満たさなかった');
}

/** 親の会話へ送る。前の子の完了の知らせが親に届くターンと重なったら、終わるのを待って送り直す */
async function parentTurn(c, parent, prompt) {
  const end = Date.now() + 20_000;
  for (;;) {
    try { return await c.runTurn({ prompt, sessionId: parent, cwd: ROOT, backend: 'fake', mode: 'default' }, { ms: 20_000 }); }
    catch (err) {
      if (Date.now() > end || !/切り替え中|実行中/.test(String(err?.message ?? err))) throw err;
      await sleep(100);
    }
  }
}

const transcript = async (c, sessionId) => JSON.stringify((await c.cmd('loadSession', { sessionId })).messages ?? []);
/** 子の会話で compact-window の台本が返した値（compactWindow:…）をすべて読む */
const windows = async (c, sessionId) => [...(await transcript(c, sessionId)).matchAll(/compactWindow:(\w+)/g)].map(m => m[1]);
const taskRow = async (c, taskId) => (await c.cmd('agentTasks')).find(row => row.taskId === taskId);
async function waitFor(fn, ms = 30_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > end) throw new Error('条件を満たさなかった');
    await sleep(50);
  }
}
/** 子の会話へ追加の指示を送り、その回が終わる（子が止まる）のを待つ */
async function sendAndSettle(c, parent, taskId, message, args = {}) {
  const before = (await taskRow(c, taskId)).endedAt ?? 0;
  await parentTurn(c, parent, ply('pleiad_task_send', { taskId, message, ...args }));
  return waitFor(async () => {
    const row = await taskRow(c, taskId);
    return row.status === 'completed' && (row.endedAt ?? 0) > before ? row : null;
  }).catch(async err => { throw new Error(`${err.message}: ${JSON.stringify(await taskRow(c, taskId)).slice(0, 1800)}`); });
}

export default async function (t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-compact-idle-'));
  const dataDir = path.join(scratch, 'data');
  await fs.mkdir(dataDir, { recursive: true });
  // 利用者の環境変数が漏れ込まないよう、空文字（= 無いもの）で上書きする
  const server = await startServer({ dataDir, env: { PLEIAD_BACKENDS: 'fake', [VARIABLE]: '' }, timeoutMs: 30_000 });
  const c = await open({ port: server.port, token: server.token, autoAllow: true });
  try {
    const parent = (await c.runTurn({ prompt: 'echo:first', sessionId: null, cwd: ROOT, backend: 'fake', mode: 'default' }, { ms: 20_000 })).sessionId;

    // fake のモデルの長さは 200000。線の初期値は 70000 + 100000 = 170000 なので、広げると長さの 200000 で丸まる
    // ---- 空回り: 1 回目の自動圧縮では広げず、短い間隔で 2 回目が来たら広げる
    await parentTurn(c, parent, ply('pleiad_delegate', { kind: 'mechanical', backend: 'fake', task: 'compact' }));
    const child = await pollTask(c, parent, row => row.sessionId && row.status === 'completed');
    t.ok('1 回目の自動圧縮では広げない（回数だけ並ぶ）', child.compactions?.count === 1 && !(await transcript(c, parent)).includes('空回り'), JSON.stringify(child.compactions));

    await sendAndSettle(c, parent, child.taskId, 'compact');
    t.ok('2 回目の圧縮も数える', (await taskRow(c, child.taskId)).compactions?.count === 2);
    // 広げた事実は、次に依頼元へ届く知らせの出来事に載る（広げただけでは起こさない）
    await sendAndSettle(c, parent, child.taskId, 'compact-window');
    await waitFor(async () => /170000 から 200000 トークン（モデルの長さ）まで自動で広げ/.test(await transcript(c, parent)));
    t.ok('広げた事実が次の知らせに載る（170000 → 200000 = モデルの長さ）', true);
    t.ok('次の回の窓は、線がモデルの長さ以上なので CLI の既定のまま（渡さない）', (await windows(c, child.sessionId)).at(-1) === 'none', String(await windows(c, child.sessionId)));

    // ---- モデルの長さまで広げても空回りなら、依頼元を起こして知らせる
    await sendAndSettle(c, parent, child.taskId, 'compact');
    await waitFor(async () => /まで広げても、前の圧縮から約 \d+ 分でまた圧縮しています/.test(await transcript(c, parent)));
    t.ok('モデルの長さまで広げても空回りなら、依頼元に知らせる', true);
    t.ok('知らせの長さは実際のモデルの長さ', (await transcript(c, parent)).includes('モデルの長さ（200000 トークン）まで広げても'));

    // ---- 依頼元が線を決める: pleiad_delegate の contextLimit
    await parentTurn(c, parent, ply('pleiad_delegate', { kind: 'mechanical', backend: 'fake', task: 'compact-window', contextLimit: 190000 }));
    const chosen = await pollTask(c, parent, row => row.sessionId && row.taskId !== child.taskId && row.status === 'completed');
    t.ok('pleiad_delegate の contextLimit が子の窓になる（190000 + 33000 = 223000）', (await windows(c, chosen.sessionId)).at(-1) === '223000', String(await windows(c, chosen.sessionId)));

    // ---- 依頼元が止まっている子の線を後から決める: pleiad_task_send の contextLimit（次の回から効く）
    await sendAndSettle(c, parent, chosen.taskId, 'compact-window', { contextLimit: 120000 });
    t.ok('pleiad_task_send の contextLimit が次の回の窓になる（120000 + 33000 = 153000）', (await windows(c, chosen.sessionId)).at(-1) === '153000', String(await windows(c, chosen.sessionId)));
    t.ok('決めた線が親へ返る（contextLimit・いつ効くか）', (await transcript(c, parent)).includes('contextLimitAppliesTo'));
    t.ok('モデルの長さより短い線には知らせを足さない', !(await transcript(c, parent)).includes('contextLimitWarning'));

    // ---- モデルの長さより大きい線は断らず、返り値と空回りの知らせで実際の長さを伝える
    await parentTurn(c, parent, ply('pleiad_delegate', { kind: 'mechanical', backend: 'fake', task: 'compact', contextLimit: 500000 }));
    const over = await pollTask(c, parent, row => row.sessionId && ![child.taskId, chosen.taskId].includes(row.taskId) && row.status === 'completed');
    await sendAndSettle(c, parent, over.taskId, 'compact');
    await waitFor(async () => (await transcript(c, parent)).includes('圧縮の線（500000 トークン）はモデルの長さ（200000 トークン）より大きいので、効いていません'));
    t.ok('空回りの知らせは、頼んだ線が効いていないことと実際の長さを書く', true);
    await parentTurn(c, parent, ply('pleiad_task_send', { taskId: over.taskId, contextLimit: 500000 }));
    const replied = await transcript(c, parent);
    t.ok('pleiad_task_send の返り値が、長さまでしか効かないことを知らせる',
      replied.includes('context_limit_over_model') && replied.includes('モデルの長さ（200000 トークン）以上'), replied.slice(-1200));
  } finally {
    c.close();
    await server.stop();
    await fs.rm(scratch, { recursive: true, force: true });
  }
  await compatEndpoint(t);
}

/** 長さを宣言していない互換の接続先（偽の Codex・偽の Responses）の子 */
async function compatEndpoint(t) {
  const KEY = 'sk-idle-' + 'c'.repeat(24);
  const MODEL = 'vendor/fake-large';
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-compact-compat-'));
  const log = path.join(scratch, 'fake-codex.log');
  const api = await startFakeCompatApi({ keys: [KEY], auth: 'bearer', models: [MODEL] });
  const server = await startServer({ dataDir: scratch, timeoutMs: 30_000,
    env: { PLEIAD_BACKENDS: 'codex', PLEIAD_CODEX_BIN: `node "${path.join(ROOT, 'tests/lib/fake-codex.mjs')}"`, FAKE_CODEX_LOG: log } });
  const c = await open({ port: server.port, token: server.token, autoAllow: true });
  const agents = (name, args) => 'agents:' + JSON.stringify({ name, arguments: args });
  const run = (prompt, sessionId) => c.runTurn({ prompt, sessionId, cwd: ROOT, backend: 'codex' }, { ms: 30_000 });
  const tell = async (parent, prompt) => {
    const end = Date.now() + 20_000;
    for (;;) {
      try { return await run(prompt, parent); }
      catch (err) {
        if (Date.now() > end || !/切り替え中|実行中/.test(String(err?.message ?? err))) throw err;
        await sleep(100);
      }
    }
  };
  const use = async name => {
    const input = { agent: 'codex', name, preset: 'custom', baseUrl: `${api.url}/v1`, authMode: 'bearer', key: KEY, roles: { main: MODEL } };
    const checked = await c.cmd('compatEndpointCheck', { input });
    const { id } = await c.cmd('compatEndpointSave', { input, receipt: checked.receipt });
    await c.cmd('compatEndpointDefault', { agent: 'codex', id });
  };
  const windowsSent = async () => (await fs.readFile(log, 'utf8')).split('\n').filter(Boolean).map(l => JSON.parse(l))
    .map(e => e.config?.model_context_window ?? e.params?.config?.model_context_window).filter(Boolean);
  const done = parent => pollTask(c, parent, row => row.sessionId && row.status === 'completed');
  try {
    await use('長さの無い接続先');
    const parent = (await run('hello', null)).sessionId;
    await tell(parent, agents('pleiad_delegate', { kind: 'mechanical', backend: 'codex', task: 'compact-loop', contextLimit: 500000 }));
    const child = await done(parent);
    const replied = await transcript(c, parent);
    t.ok('長さが分からない接続先への contextLimit は断らず、分からないことと設定の場所を返す',
      replied.includes('context_length_unknown') && replied.includes('コンテキスト長（tokens）'), replied.slice(-1500));
    // 子の最初のターンの途中（窓が会話の記録に残る前）の空回りでも、走っているターンが測った長さを出す
    await waitFor(async () => (await transcript(c, parent)).includes('圧縮の線（500000 トークン）はモデルの長さ（258400 トークン）より大きい'));
    t.ok('空回りの知らせは実測の長さ（258400）と、接続先の設定にコンテキスト長が無いことを書く',
      (await transcript(c, parent)).includes('接続先の設定にコンテキスト長が無いので'));
    await tell(parent, agents('pleiad_task_send', { taskId: child.taskId, contextLimit: 500000 }));
    const sent = await transcript(c, parent);
    t.ok('pleiad_task_send の返り値は、測った長さまでしか効かないことと設定の場所を返す',
      sent.includes('context_limit_over_model') && sent.includes('モデルの長さ（258400 トークン）以上'), sent.slice(-1500));

    api.set({ models: [{ id: MODEL, object: 'model', context_length: 128000 }] });
    await use('一覧に長さがある接続先');
    const other = (await run('hello', null)).sessionId;
    await tell(other, agents('pleiad_delegate', { kind: 'mechanical', backend: 'codex', task: 'hello-child', contextLimit: 500000 }));
    await done(other);
    const listed = await transcript(c, other);
    t.ok('一覧の長さが Codex の設定（model_context_window）に渡る', (await windowsSent()).includes(128000), JSON.stringify(await windowsSent()));
    t.ok('一覧の長さを超える線は、その長さで知らせる',
      listed.includes('モデルの長さ（128000 トークン）以上') && !listed.includes('接続先の設定にコンテキスト長が無い'), listed.slice(-1500));
  } finally {
    c.close();
    await server.stop();
    await api.close();
    await fs.rm(scratch, { recursive: true, force: true });
  }
}
