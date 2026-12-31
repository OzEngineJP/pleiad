import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { createAgentTasks } from '../../core/agent-tasks.mjs';
import { createSecretMasker } from '../../core/secret-mask.mjs';
import { setBeforeCut } from '../../web/before-cut.mjs';
import { hookedTaskStorage } from '../lib/task-storage.mjs';
import { readAgentTasks, writeAgentTasks } from '../lib/data-store.mjs';
import { createAgentBridge, DELEGATING_TOOLS } from '../../core/agent-bridge.mjs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

export const name = 'agent-tasks';
export const title = 'Pleiad 委譲の所有権・継続・通知・中断・MCP 名前空間';
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn) { for (let i = 0; i < 200; i++) { if (await fn()) return; await sleep(20); } throw new Error('timeout'); }
export default async function(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-tasks-'));
  let seq = 0, release, rolledBack = 0;
  const calls = [], notifications = [];
  let notifyBlocked = true, retry = true, gated, renameBroken = false;
  // 保存の失敗は保存（SQLite の書き込み）に差し込む
  // renameHold: 条件が真の間の保存を、開くまで止める（止めた後の後片付けの間に指示を割り込ませる）
  let renameHold = null;
  const hooked = hookedTaskStorage(dir, { beforeSave: async () => { if (renameHold?.when()) await renameHold.opened; if (renameBroken) throw Object.assign(new Error('injected'), { code: 'ENOSPC', syscall: 'write' }); } });
  const options = { dataDir: dir, taskStorage: hooked.taskStorage, log: () => {}, prepare: async (_owner, a) => ({ sessionId: `child-${++seq}`, backend: a.backend }),
    rollback: async () => { rolledBack++; },
    execute: async (r, prompt, signal) => {
      calls.push([r.taskId, prompt]);
      if (prompt === 'retry' && retry) { retry = false; return { requeue: true }; }
      if (prompt === 'hold') await new Promise(resolve => { release = resolve; signal.addEventListener('abort', resolve, { once: true }); });
      if (prompt === 'hold-fail') await new Promise(resolve => { release = resolve; signal.addEventListener('abort', resolve, { once: true }); });
      if (prompt === 'gate') await Promise.race([gated, new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))]);
      if (prompt === 'error') throw new Error('fixture failure');
      return { outcome: signal.aborted ? 'aborted' : prompt === 'hold-fail' ? 'error' : 'ok', text: prompt === 'large' ? 'x'.repeat(40000) : prompt };
    },
    deliver: async tasks => { if (notifyBlocked) return 'requeue'; for (const r of tasks) notifications.push([r.taskId, r.result]); return 'ok'; },
  };
  let manager = await createAgentTasks(options);
  const bridge = createAgentBridge({ call: (owner, name, args) => manager.call(owner, name, args) });
  const server = http.createServer(bridge.handle);
  const client = new Client({ name: 'test', version: '1' }, { capabilities: {} });
  try {
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const connection = bridge.open({ origin: `http://127.0.0.1:${server.address().port}`, owner: () => 'parent' });
    await client.connect(new StreamableHTTPClientTransport(new URL(connection.url), { requestInit: { headers: connection.headers } }));
    const tools = (await client.listTools()).tools;
    const names = tools.map(t => t.name);
    t.ok('SDK クライアントから7ツールが見え、native 名と重ならない', names.length === 7 && names.every(n => n.startsWith('pleiad_')) && !names.includes('spawn_agent'));
    const usageTool = tools.find(t => t.name === 'pleiad_usage');
    t.ok('pleiad_usage は backend を任意の文字列で受ける', usageTool?.inputSchema?.properties?.backend?.type === 'string' && usageTool.inputSchema.required.length === 0);
    t.ok('pleiad_usage は読み取り・計画モードの制限に掛けない', !DELEGATING_TOOLS.includes('pleiad_usage') && DELEGATING_TOOLS.includes('pleiad_delegate'));
    const delegateTool = tools.find(t => t.name === 'pleiad_delegate');
    t.ok('任意の title 引数を公開する', delegateTool?.inputSchema?.properties?.title?.type === 'string' && !delegateTool.inputSchema.required.includes('title'));
    t.ok('backend enum に antigravity が含まれる', delegateTool?.inputSchema?.properties?.backend?.enum?.includes('antigravity'));
    t.ok('backend enum に procway は無い（対応を終えた）', !delegateTool?.inputSchema?.properties?.backend?.enum?.includes('procway'));
    const result = await client.callTool({ name: 'pleiad_delegate', arguments: { backend: 'codex', task: 'hold' } });
    const job = JSON.parse(result.content[0].text);
    t.ok('結果を待たずに Pleiad の ID を返す', /^pleiad-task-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(job.taskId));
    t.ok('title 未指定は依頼文に戻して返す', job.title === 'hold');
    await until(() => release);
    for (const operation of ['pleiad_task_status', 'pleiad_task_wait']) {
      const denied = await manager.call('stranger', operation, { taskId: job.taskId, seconds: 1 }).catch(e => e);
      t.ok(`別の会話からの委譲詳細・待機を拒む（${operation}）`, denied instanceof Error);
    }
    await manager.call('parent', 'pleiad_task_send', { taskId: job.taskId, message: 'second' });
    await manager.call('parent', 'pleiad_task_send', { taskId: job.taskId, message: 'second' });
    const pending = manager.instructions(job.taskId).instructions;
    t.ok('実行中に積んだ同文の指示が別 ID で待機中として見える', calls.length === 1 && pending.length === 2
      && pending[0].id !== pending[1].id && pending.every(x => x.text === 'second' && x.state === 'queued')
      && manager.get(job.taskId).pendingMessages === 2);
    release();
    await until(() => manager.get(job.taskId).status === 'completed');
    t.ok('同じ子の会話で追加指示を FIFO 配送し、配送済みを待機表示から外す', calls.length === 2
      && calls[1][1] === 'second\n\nsecond' && manager.get(job.taskId).result === 'second\n\nsecond'
      && manager.instructions(job.taskId).instructions.every(x => x.state === 'delivered') && manager.get(job.taskId).pendingMessages === 0);
    notifyBlocked = false;
    await until(() => manager.get(job.taskId).notification === 'sent');
    await sleep(550);
    t.ok('親が空いてから通知し、重複送信しない', notifications.length === 1);
    await manager.call('parent', 'pleiad_task_send', { taskId: job.taskId, message: 'retry' });
    await until(() => manager.get(job.taskId).notification === 'sent');
    t.ok('未受領の requeue のみ再試行できる', calls.filter(c => c[1] === 'retry').length === 2);
    const large = await manager.call('parent', 'pleiad_delegate', { backend: 'codex', task: 'large' });
    await until(() => manager.get(large.taskId).status === 'completed');
    const part = await manager.call('parent', 'pleiad_task_status', { taskId: large.taskId, offset: 32000 });
    t.ok('長い結果を省略せずページ取得できる', part.resultLength === 40000 && part.result.length === 8000 && part.nextOffset === null);
    const token = 'fixture-' + 'Q'.repeat(31);
    const masker = createSecretMasker();
    masker.set([token]);
    let scans = 0;
    setBeforeCut(text => { scans++; return masker.json(text); });
    try {
      t.ok('伏せる値を含まない結果は変わらない', manager.get(job.taskId).result === 'retry'
        && manager.get(large.taskId, 32000).result === 'x'.repeat(8000));
      for (const size of [15999, 16000, 16001, 16036, 16037]) {
        const task = ('前' + token).padEnd(size, '後');
        const expected = '前***' + task.slice(1 + token.length);
        const { taskId } = await manager.call('parent', 'pleiad_delegate', { backend: 'codex', task });
        await until(() => manager.get(taskId).status === 'completed');
        const first = manager.get(taskId);
        const rest = await manager.call('parent', 'pleiad_task_status', { taskId, offset: first.nextOffset ?? 4 });
        t.ok(`伏せた結果の字数と続きを読む位置がそろう（${size} 字）`,
          first.result === expected.slice(0, 16000) && first.resultLength === expected.length
          && first.nextOffset === (expected.length > 16000 ? 16000 : null)
          && rest.resultOffset === (first.nextOffset ?? 4) && rest.result === expected.slice(rest.resultOffset) && rest.nextOffset === null
          && masker.json(first.result) === first.result);
      }
      manager.list();
      scans = 0;
      manager.list();
      t.ok('一覧を続けて読んでも同じ結果を伏せ直さない', scans === 0);
      setBeforeCut(null);
      t.ok('伏せる設定が変わると結果を読み直す', manager.list().some(r => r.result.startsWith('前' + token)));
    } finally { setBeforeCut(null); }
    release = null;
    const slow = await manager.call('parent', 'pleiad_delegate', { backend: 'claude', task: 'hold' });
    await until(() => release);
    await manager.call('parent', 'pleiad_task_send', { taskId: slow.taskId, message: 'stop pending' });
    const deniedCancel = await manager.call('stranger', 'pleiad_task_cancel', { taskId: slow.taskId }).catch(e => e);
    t.ok('別の会話からの委譲停止を拒み、子は実行中のまま',
      deniedCancel instanceof Error && manager.get(slow.taskId).status === 'running');
    const sentBefore = notifications.length;
    const cancelOut = await manager.call('parent', 'pleiad_task_cancel', { taskId: slow.taskId });
    t.ok('pleiad_task_cancel は止める合図を送ってすぐ戻り、結果は渡さない',
      ['cancelling', 'cancelled'].includes(cancelOut.status) && typeof cancelOut.message === 'string' && !('result' in cancelOut), JSON.stringify(cancelOut));
    await until(() => manager.get(slow.taskId).status === 'cancelled');
    await until(() => manager.get(slow.taskId).notification === 'sent');
    await sleep(100);
    t.ok('停止を実行に伝播し、止まったら終了通知を 1 つ届ける（止めた時点までの返答）',
      notifications.slice(sentBefore).filter(([id]) => id === slow.taskId).length === 1
      && notifications.slice(sentBefore).find(([id]) => id === slow.taskId)?.[1] === 'hold');
    const again = await manager.call('parent', 'pleiad_task_cancel', { taskId: slow.taskId });
    await sleep(100);
    t.ok('終わって通知も届いた子の pleiad_task_cancel は「もう終わっています」だけで、通知を足さない',
      again.status === 'cancelled' && /もう終わっています|already ended/.test(again.message) && !('result' in again)
      && notifications.slice(sentBefore).filter(([id]) => id === slow.taskId).length === 1, JSON.stringify(again));
    t.ok('停止後も未配送の本文を残す', manager.instructions(slow.taskId).instructions[0]?.state === 'dropped'
      && manager.instructions(slow.taskId).instructions[0]?.text === 'stop pending');
    await manager.call('parent', 'pleiad_task_send', { taskId: slow.taskId, message: 'after stop' });
    await until(() => manager.get(slow.taskId).status === 'completed');
    t.ok('停止で未配送になった指示を、後の配送後も残す', manager.instructions(slow.taskId).instructions.map(x => x.state).join() === 'dropped,delivered'
      && calls.some(([taskId, prompt]) => taskId === slow.taskId && prompt === 'after stop'));
    // 止まった（cancelled）直後、後片付けの保存が終わる前に送った指示も、捨てずに走らせる。
    // 止めた回の結果の保存を止めておき、その間に送る（CI の遅い保存で落ちた並び。後片付けの run.cancelled より送信が先に入る）
    release = null;
    const racing = await manager.call('parent', 'pleiad_delegate', { backend: 'claude', task: 'hold' });
    await until(() => release);
    let open;
    renameHold = { when: () => manager.get(racing.taskId).status === 'cancelled', opened: new Promise(r => { open = r; }) };
    await manager.call('parent', 'pleiad_task_cancel', { taskId: racing.taskId });
    await until(() => manager.get(racing.taskId).status === 'cancelled');
    const sending = manager.call('parent', 'pleiad_task_send', { taskId: racing.taskId, message: 'right after stop' });
    await sleep(50);
    renameHold = null; open();
    await sending;
    const ranAfterStop = await until(() => manager.get(racing.taskId).status === 'completed').then(() => true, () => false);
    t.ok('止まった直後（後片付けの保存の前）に送った指示も捨てずに走らせて完了する', ranAfterStop
      && calls.some(([taskId, prompt]) => taskId === racing.taskId && prompt === 'right after stop')
      && manager.instructions(racing.taskId).instructions.map(x => `${x.text}:${x.state}`).join() === 'right after stop:delivered',
      JSON.stringify({ status: manager.get(racing.taskId).status, instructions: manager.instructions(racing.taskId).instructions.map(x => `${x.text}:${x.state}`) }));
    release = null;
    const stoppedSending = await manager.call('parent', 'pleiad_delegate', { backend: 'claude', task: 'hold' });
    await until(() => release);
    await manager.call('parent', 'pleiad_task_send', { taskId: stoppedSending.taskId, message: 'hold' });
    const firstRelease = release; release = null; firstRelease();
    await until(() => manager.instructions(stoppedSending.taskId).instructions[0]?.state === 'sending' && release);
    await manager.promptAccepted(stoppedSending.taskId);
    await manager.call('parent', 'pleiad_task_cancel', { taskId: stoppedSending.taskId });
    await until(() => manager.get(stoppedSending.taskId).status === 'cancelled');
    t.ok('送信中に停止しても履歴へ渡った指示は配送済みのまま', manager.instructions(stoppedSending.taskId).instructions[0]?.state === 'delivered');
    release = null;
    const failing = await manager.call('parent', 'pleiad_delegate', { backend: 'codex', task: 'hold-fail' });
    await until(() => release);
    await manager.call('parent', 'pleiad_task_send', { taskId: failing.taskId, message: 'failure pending' });
    release();
    await until(() => manager.get(failing.taskId).status === 'completed');
    t.ok('failed run carries a queued follow-up into the next run', manager.instructions(failing.taskId).instructions[0]?.state === 'delivered'
      && manager.instructions(failing.taskId).instructions[0]?.text === 'failure pending'
      && calls.some(([taskId, prompt]) => taskId === failing.taskId && prompt === 'failure pending'));
    release = null;
    const throwing = await manager.call('parent', 'pleiad_delegate', { backend: 'codex', task: 'hold' });
    await until(() => release);
    await manager.call('parent', 'pleiad_task_send', { taskId: throwing.taskId, message: 'error' });
    release();
    await until(() => manager.get(throwing.taskId).status === 'failed');
    t.ok('実行が例外を投げた追加指示は未配送で残す', manager.instructions(throwing.taskId).instructions[0]?.state === 'dropped');
    const failed = await manager.call('parent', 'pleiad_delegate', { backend: 'codex', task: 'error' });
    await until(() => manager.get(failed.taskId).status === 'failed');
    t.ok('実行失敗を成功として扱わない', manager.get(failed.taskId).error === 'fixture failure');
    manager.close();
    await sleep(100);
    const raw = readAgentTasks(dir);
    raw[slow.taskId].status = 'running'; raw[slow.taskId].notification = 'delivering';
    raw[slow.taskId].queue = ['legacy pending']; delete raw[slow.taskId].instructions;
    raw[failing.taskId].status = 'running';
    raw[failing.taskId].instructions = [{ id: 'restarting-sending', text: 'already started', at: Date.now(), state: 'sending' }];
    raw[failing.taskId].queue = [];
    writeAgentTasks(dir, raw);
    const before = calls.length;
    manager = await createAgentTasks(options);
    t.ok('再起動で実行を再送せず中断・配送不明にする', manager.get(slow.taskId).status === 'interrupted' && manager.get(slow.taskId).notification === 'unknown' && calls.length === before);
    t.ok('旧形式の queue を読み、再起動で未配送として残す', manager.instructions(slow.taskId).instructions[0]?.text === 'legacy pending'
      && manager.instructions(slow.taskId).instructions[0]?.state === 'dropped');
    t.ok('再起動前に送信を始めた指示は配送済みとして残す', manager.get(failing.taskId).status === 'interrupted'
      && manager.instructions(failing.taskId).instructions[0]?.state === 'delivered');
    renameBroken = true;
    const count = manager.list().length;
    const rejected = await manager.call('parent', 'pleiad_delegate', { backend: 'codex', task: 'must not run' }).then(() => false, () => true);
    t.ok('保存失敗で未受領のタスクを実行しない', rejected && manager.list().length === count && rolledBack === 1 && calls.length === before);
    renameBroken = false;
    // 件数・深さ・追加指示に上限は置かない（docs/specs/host.md）
    let openGate; gated = new Promise(resolve => { openGate = resolve; });
    const many = [];
    for (let i = 0; i < 12; i++) many.push(await manager.call('parent', 'pleiad_delegate', { backend: 'codex', task: 'gate' }));
    await until(() => many.every(j => manager.get(j.taskId).status === 'running'));
    t.ok('同時に動く委譲の件数に上限が無い（12 件が同時に実行中）', many.length === 12);
    for (let i = 0; i < 25; i++) await manager.call('parent', 'pleiad_task_send', { taskId: many[0].taskId, message: `more ${i}` });
    t.ok('追加指示の件数に上限が無い（25 件積める）', manager.get(many[0].taskId).pendingMessages === 25);
    let owner = 'parent', deepest;
    for (let i = 0; i < 6; i++) { deepest = await manager.call(owner, 'pleiad_delegate', { backend: 'codex', task: 'deep' }); owner = deepest.sessionId; }
    t.ok('委譲の深さに上限が無い（6 階層まで委譲できる）', deepest.depth === 6);
    owner = 'parent';
    for (let i = 0; i < 6; i++) { deepest = await manager.call(owner, 'pleiad_delegate', { backend: 'codex', task: 'deep', ...(i === 0 ? { remote: { deviceId: 'dev', deviceName: 'laptop', sessionId: 'conv', title: 't', mode: {} } } : {}) }); owner = deepest.sessionId; }
    t.ok('端末の AI から任された作業の鎖にも、深さの上限が無い（6 階層まで委譲できる）', deepest.depth === 6);
    openGate();
    await until(() => many.every(j => manager.get(j.taskId).status === 'completed'));
    t.ok('積んだ追加指示を順に全部実行する', manager.get(many[0].taskId).result.endsWith('more 24') && calls.filter(c => c[0] === many[0].taskId).flatMap(c => c[1].split('\n\n')).filter(p => p.startsWith('more ')).length === 25);
    const japanese = '日本語の依頼';
    const payload = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'pleiad_delegate', arguments: { backend: 'claude', task: japanese } } }));
    const split = payload.indexOf(Buffer.from(japanese)) + 1;
    const chunked = await new Promise((resolve, reject) => {
      const req = http.request(connection.url, { method: 'POST', headers: { ...connection.headers, 'content-type': 'application/json' } }, res => {
        const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve(JSON.parse(Buffer.concat(chunks).toString())));
      });
      req.on('error', reject); req.write(payload.subarray(0, split)); setTimeout(() => req.end(payload.subarray(split)), 20);
    });
    const japaneseTask = JSON.parse(chunked.result.content[0].text);
    t.ok('UTF-8 の文字途中で分割された依頼も保持する', japaneseTask.task === japanese);
    await until(() => manager.get(japaneseTask.taskId).notification === 'sent');
    connection.close();
    t.ok('失効した接続を拒否する', (await fetch(connection.url, { method: 'POST', headers: connection.headers, body: '{}' })).status === 401);
  } finally { await manager.close(); hooked.close(); await client.close(); server.closeAllConnections(); await new Promise(r => server.close(r)); await fs.rm(dir, { recursive: true, force: true }); }
}
