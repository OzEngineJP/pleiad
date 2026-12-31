import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAgentTasks } from '../../core/agent-tasks.mjs';
import { createRemoteDelegation } from '../../core/remote-delegation.mjs';

export const name = 'agent-tasks-remote-instructions';
export const title = 'ホストの子の追加指示: 捨てた・不明・待ちの知らせと理由が、依頼元へ 1 回だけ届く';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const id = n => `ply-task-${String(n).padStart(8, '0')}-0000-0000-0000-000000000000`;
async function until(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await sleep(15); }
  return false;
}
// 通知の周期（500ms）を 2 回まわす。「届かない」ことを確かめる待ち
const quiet = () => sleep(1100);

export default async function (t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-remote-instructions-'));
  const notices = [];
  let parentReady = true;
  const manager = await createAgentTasks({ dataDir: dir, silenceMinutes: 0, commandMinutes: 0, backgroundMinutes: 0, log: () => {},
    prepare: async () => ({ sessionId: 'local', backend: 'fake' }), execute: async () => ({ outcome: 'ok' }),
    ready: async () => parentReady,
    deliver: async tasks => { for (const task of tasks) notices.push({ taskId: task.taskId, status: task.status, events: structuredClone(task.events ?? []) }); return 'ok'; },
  });
  const listeners = [];
  const bridge = { hosts: [{ hostId: 'h1', name: 'remote-host', state: 'ready', allowed: true }],
    onEvent: fn => { listeners.push(fn); return () => {}; }, onState: () => () => {}, onReady: () => () => {}, onHosts: () => () => {},
    refresh: async () => {}, sync: async () => true };
  const remote = createRemoteDelegation({ bridge, tasks: () => manager, agentT: () => '', log: () => {} });
  remote.start();
  const adopt = n => manager.adopt({ taskId: id(n), parentSessionId: 'parent', host: { hostId: 'h1', name: 'remote-host' }, status: 'running', title: `task ${n}` }, 'ja');
  const emit = (n, ev) => Promise.all(listeners.map(fn => fn('h1', { t: 'task', task: { taskId: id(n), status: 'running', ...ev } })));
  const of = n => notices.filter(x => x.taskId === id(n));
  const ids = n => of(n).flatMap(x => x.events.map(e => e.id));
  const waitEvent = eventId => ({ id: eventId, at: Date.now(), kind: 'instructionWait', count: 1, minutes: 5, reasons: ['compacting'], texts: ['つづき'] });
  const dropEvent = (eventId, reason) => ({ id: eventId, at: Date.now(), kind: 'instructions', reason, count: 1, texts: ['つづき'] });

  try {
    // ---- 同じ便りが 2 回来る
    await adopt(1);
    await emit(1, { events: [waitEvent('w1')] });
    await until(() => of(1).length === 1);
    await emit(1, { events: [waitEvent('w1')] });
    await quiet();
    t.ok('待たされている知らせは依頼元へ 1 回だけ届き、同じ便りがもう一度来ても増えない',
      of(1).length === 1 && ids(1).join() === 'w1' && of(1)[0].events[0].reasons.join() === 'compacting', JSON.stringify(of(1)));

    // ---- ホストが渡し終えた後の空の便りが、端末の配達より先に来る
    parentReady = false;
    await adopt(2);
    await emit(2, { events: [dropEvent('u2', 'unknown')] });
    await emit(2, { events: [] });
    await quiet();
    parentReady = true;
    await until(() => of(2).length === 1);
    await quiet();
    t.ok('空の便りが先に来ても、届けていない出来事は消えず 1 回だけ届く', of(2).length === 1 && ids(2).join() === 'u2', JSON.stringify(of(2)));

    // ---- 古いホスト（便りに項目が無い）
    parentReady = false;
    await adopt(3);
    await emit(3, { events: [waitEvent('w3')] });
    await emit(3, { pendingMessages: 1 });
    parentReady = true;
    await until(() => of(3).length === 1);
    t.ok('項目の無い便り（古いホスト）で、届けていない出来事が消えない', ids(3).join() === 'w3', JSON.stringify(of(3)));
    await adopt(4);
    await emit(4, { pendingMessages: 2 });
    await quiet();
    t.ok('古いホストの子は、件数だけ写り、知らせも誤って作らない',
      of(4).length === 0 && manager.get(id(4)).pendingMessages === 2 && !manager.get(id(4)).pendingInstructions, JSON.stringify(manager.get(id(4))));

    // ---- 取り消しで捨てた分
    await adopt(5);
    await emit(5, { status: 'cancelled', events: [dropEvent('c5', 'cancelled')] });
    await until(() => of(5).length === 1);
    await emit(5, { status: 'cancelled', events: [dropEvent('c5', 'cancelled')] });
    await quiet();
    t.ok('取り消しで捨てた指示は、終わりの知らせ 1 通で届く', of(5).length === 1 && of(5)[0].status === 'cancelled' && ids(5).join() === 'c5', JSON.stringify(of(5)));
    await adopt(6);
    await emit(6, { status: 'cancelled', events: [] });
    await quiet();
    t.ok('捨てた指示の無い取り消しは、今までどおり知らせない', of(6).length === 0, JSON.stringify(of(6)));
    // 依頼元が取り消した後に、ホストの出来事が遅れて届く
    await adopt(7);
    await manager.cancel(id(7), { by: 'parent' });
    await emit(7, { status: 'cancelled', events: [dropEvent('c7', 'cancelled')] });
    await until(() => of(7).length === 1);
    t.ok('依頼元・人がこの子を止めた後に届く、捨てた指示の出来事は知らせる', of(7).length === 1 && ids(7).join() === 'c7', JSON.stringify(of(7)));
    // 会話ごと止めた（通知を止める取り消し）。依頼元を起こさない
    await adopt(8);
    await manager.cancelOwner('parent');
    await emit(8, { status: 'cancelled', events: [dropEvent('c8', 'cancelled')] });
    await emit(8, { status: 'cancelled', events: [dropEvent('u8', 'unknown')] });
    await quiet();
    t.ok('通知を止めた取り消しの後は、ホストの出来事で依頼元を起こさない', of(8).length === 0, JSON.stringify(of(8)));

    // ---- 子の回の終わり（run）は状態の変化から知らせる。出来事としては写さない
    await adopt(9);
    await emit(9, { status: 'completed', result: 'done', resultLength: 4, events: [{ id: 'r9', at: Date.now(), kind: 'run', status: 'completed', result: 'done' }] });
    await until(() => of(9).length === 1);
    await quiet();
    t.ok('回の終わりは出来事として写さず、知らせは 1 通', of(9).length === 1 && of(9)[0].events.length === 0, JSON.stringify(of(9)));

    // ---- 次の回へ続いた失敗は、ホストの状態に出ないので出来事で届く。最後の回の終わりは状態の変化から知らせる
    const failed = { id: 'f11', at: Date.now(), kind: 'run', status: 'failed', continued: true, result: '', error: 'injected', limit: { resetsAt: Date.now() + 3600_000, window: 'five_hour' } };
    await adopt(11);
    await emit(11, { events: [failed] });
    await until(() => of(11).length === 1);
    await emit(11, { events: [failed] });
    await quiet();
    t.ok('次の回へ続いた失敗は、枠の時刻と一緒に 1 回だけ届く', of(11).length === 1 && ids(11).join() === 'f11'
      && of(11)[0].events[0].limit?.window === 'five_hour' && of(11)[0].events[0].error === 'injected', JSON.stringify(of(11)));
    await emit(11, { status: 'completed', result: 'done', resultLength: 4, events: [] });
    await until(() => of(11).length === 2);
    t.ok('続きの回の終わりも知らせる', of(11).length === 2 && of(11)[1].status === 'completed', JSON.stringify(of(11)));

    // ---- 理由がホストから届く
    await adopt(10);
    await emit(10, { pendingMessages: 1, pendingInstructions: [{ id: 'i1', at: Date.now(), reason: 'compacting', text: 'つづき' }] });
    const pending = manager.get(id(10)).pendingInstructions?.[0];
    t.ok('ホストの子の渡せない理由と短い文が、端末の写しに出る', pending?.reason === 'compacting' && Boolean(pending.reasonText), JSON.stringify(pending));
  } finally {
    await manager.close().catch(() => {});
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }

  // ---- ホスト側: 端末への便りに載せる形（server の remoteTaskEvent が pendingForWire と events を使う）
  const hostDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-remote-instructions-host-'));
  const delivered = [];
  const host = await createAgentTasks({ dataDir: hostDir, silenceMinutes: 0, commandMinutes: 0, backgroundMinutes: 0, instructionMinutes: 0.01, log: () => {},
    prepare: async () => ({ sessionId: 'host-child', backend: 'fake' }),
    execute: async (_task, _prompt, signal) => { await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true })); return { outcome: 'aborted' }; },
    deliver: async tasks => { for (const task of tasks) delivered.push(...(task.events ?? [])); return 'ok'; },
    childSteerable: async () => false, instructionHold: async () => ({ code: 'compacting' }),
  });
  try {
    const job = await host.call('remote:dev:parent', 'pleiad_delegate', { backend: 'fake', task: 'hold' });
    await until(() => host.get(job.taskId)?.status === 'running');
    const long = `長い指示 ${'あ'.repeat(8000)} 末尾`;
    await host.call('remote:dev:parent', 'pleiad_task_send', { taskId: job.taskId, message: long });
    const [wire] = host.pendingForWire(job.taskId);
    t.ok('便りの待機中の指示は、理由が入り、本文は書き出しだけ',
      wire?.reason === 'compacting' && wire.text.startsWith('長い指示') && wire.text.length < long.length && !wire.text.includes('末尾') && !wire.reasonText,
      JSON.stringify({ reason: wire?.reason, length: wire?.text?.length }));
    await until(() => delivered.some(e => e.kind === 'instructionWait'));
    await quiet();
    const waits = delivered.filter(e => e.kind === 'instructionWait');
    t.ok('ホストの 5 分の知らせは理由を載せて 1 回だけ出る', waits.length === 1 && waits[0].reasons.join() === 'compacting', JSON.stringify(waits.map(e => e.reasons)));
    await host.cancel(job.taskId);
  } finally {
    await host.close().catch(() => {});
    await fs.rm(hostDir, { recursive: true, force: true }).catch(() => {});
  }
}
