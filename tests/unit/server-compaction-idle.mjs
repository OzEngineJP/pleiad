import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';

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

    // ---- 依頼元が線を決める: pleiad_delegate の contextLimit
    await parentTurn(c, parent, ply('pleiad_delegate', { kind: 'mechanical', backend: 'fake', task: 'compact-window', contextLimit: 190000 }));
    const chosen = await pollTask(c, parent, row => row.sessionId && row.taskId !== child.taskId && row.status === 'completed');
    t.ok('pleiad_delegate の contextLimit が子の窓になる（190000 + 33000 = 223000）', (await windows(c, chosen.sessionId)).at(-1) === '223000', String(await windows(c, chosen.sessionId)));

    // ---- 依頼元が止まっている子の線を後から決める: pleiad_task_send の contextLimit（次の回から効く）
    await sendAndSettle(c, parent, chosen.taskId, 'compact-window', { contextLimit: 120000 });
    t.ok('pleiad_task_send の contextLimit が次の回の窓になる（120000 + 33000 = 153000）', (await windows(c, chosen.sessionId)).at(-1) === '153000', String(await windows(c, chosen.sessionId)));
    t.ok('決めた線が親へ返る（contextLimit・いつ効くか）', (await transcript(c, parent)).includes('contextLimitAppliesTo'));
  } finally {
    c.close();
    await server.stop();
    await fs.rm(scratch, { recursive: true, force: true });
  }
}
