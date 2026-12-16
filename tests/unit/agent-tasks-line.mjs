// 委譲の子の圧縮の線（Issue #1339）の、行と通知の側（core/agent-tasks.mjs）。
//   - pleiad_delegate の contextLimit を確かめる（範囲の外・整数でない値は何も作らずに断る。渡さなければ prepare に足さない）
//   - compacted: 圧縮の回数・最後の時刻・かかった時間の合計を残し、pleiad_task_status・pleiad_task_list に compactions として並べる（動かない子には足さない）
//   - lineWidened: 線を広げた事実を出来事に残すだけで、依頼元は起こさない
//   - lineStuck: モデルの長さまで広げても空回りなら依頼元を起こす。同じ線では 1 回だけ。線を決め直す（lineSet）と、また知らせられる
// 実際に線を替える・走っている子へ効かせる側は tests/unit/server-compaction-idle.mjs が確かめる。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAgentTasks } from '../../core/agent-tasks.mjs';
import { CONTEXT_LIMIT_MIN } from '../../core/compaction-settings.mjs';

export const name = 'agent-tasks-line';
export const title = '委譲の圧縮の線: contextLimit を確かめ、圧縮の回数と時間を状態・一覧に並べ、広げたことは起こさず出来事に残し、広げ切っても空回りなら 1 回だけ起こす';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, ms = 20000) { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return; await sleep(15); } throw new Error('timeout'); }

export default async function(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-task-line-'));
  let seq = 0;
  const prepared = [];
  const switches = [];
  const manager = await createAgentTasks({
    dataDir: dir, log: () => {}, silenceMinutes: 0, commandMinutes: 0,
    prepare: async (_owner, a) => { prepared.push(a); return { sessionId: `child-${++seq}`, backend: a.backend }; },
    execute: async (_task, prompt, signal) => {
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      return { outcome: 'aborted', text: `result:${prompt}` };
    },
    ready: async () => false,
    deliver: async () => 'requeue',
    deliverLimitSwitch: async (task, target) => { switches.push({ taskId: task.taskId, target }); return 'ok'; },
  });
  const delegate = args => manager.call('root', 'pleiad_delegate', { backend: 'fake', task: 'work', ...args });
  const refusal = async args => { try { await delegate(args); return null; } catch (e) { return String(e.message); } };
  try {
    // ---- 確かめる
    const before = prepared.length;
    for (const bad of [0, CONTEXT_LIMIT_MIN - 1, 150000.5, '200000', null, NaN, 1e300]) {
      t.ok(`contextLimit ${JSON.stringify(bad)} は断る`, (await refusal({ contextLimit: bad }))?.includes('contextLimit'));
    }
    t.ok('断ったときは何も作らない', prepared.length === before && (await manager.call('root', 'pleiad_task_list', {})).tasks.length === 0);

    // ---- 渡さなければ何も足さない・渡せば prepare に渡る
    const plain = await delegate({ task: 'plain' });
    t.ok('渡さなければ prepare に足さない', !('contextLimit' in prepared.at(-1)));
    const set = await delegate({ task: 'set', contextLimit: 250000 });
    t.ok('渡せば prepare に渡る', prepared.at(-1).contextLimit === 250000);
    await until(() => manager.get(plain.taskId).status === 'running' && manager.get(set.taskId).status === 'running');

    // ---- 圧縮の回数・時間
    const none = await manager.call('root', 'pleiad_task_status', { taskId: plain.taskId });
    t.ok('圧縮の無い子には compactions を足さない', !('compactions' in none), JSON.stringify(none).slice(0, 300));
    const t0 = Date.parse('2026-01-01T00:00:00Z');
    const first = await manager.compacted('child-1', { endedAt: t0, ms: 12_000, auto: true });
    t.ok('compacted: taskId と、直前の自動圧縮（無し）を返す', first?.taskId === plain.taskId && first.previousAutoEndAt === null, JSON.stringify(first));
    const second = await manager.compacted('child-1', { endedAt: t0 + 60_000, ms: 8_000, auto: true });
    t.ok('compacted: 2 回目は直前の自動圧縮の終わりを返す', second.previousAutoEndAt === t0, JSON.stringify(second));
    await manager.compacted('child-1', { endedAt: t0 + 90_000, ms: 1_000, auto: false });
    const third = await manager.compacted('child-1', { endedAt: t0 + 100_000, ms: 1_000, auto: true });
    t.ok('compacted: 手で始めた圧縮は直前の自動圧縮に数えない', third.previousAutoEndAt === t0 + 60_000, JSON.stringify(third));
    t.ok('compacted: 委譲の子でない会話は null', (await manager.compacted('nobody', { endedAt: t0, ms: 1, auto: true })) === null);
    const status = await manager.call('root', 'pleiad_task_status', { taskId: plain.taskId });
    t.ok('状態: 回数・最後の時刻・かかった時間の合計が並ぶ', status.compactions?.count === 4 && status.compactions.lastAt === new Date(t0 + 100_000).toISOString()
      && status.compactions.totalSeconds === 22, JSON.stringify(status.compactions));
    t.ok('状態: 内部の控え（compactStats など）は載せない', !('compactStats' in status) && !('lastAutoCompactAt' in status) && !('lineStuckAt' in status), Object.keys(status).join());
    const list = await manager.call('root', 'pleiad_task_list', {});
    t.ok('一覧: 同じ compactions が並ぶ', list.tasks.find(x => x.taskId === plain.taskId)?.compactions?.count === 4
      && !('compactions' in list.tasks.find(x => x.taskId === set.taskId)), JSON.stringify(list.tasks.map(x => x.compactions)));
    t.ok('圧縮を知らせても依頼元は起こさない', switches.length === 0 && manager.get(plain.taskId).notification !== 'pending');

    // ---- 線を広げた: 出来事に残すだけで起こさない
    const widenedId = await manager.lineWidened('child-1', { from: 170000, to: 270000, intervalMinutes: 10 });
    const row = manager.get(plain.taskId);
    const event = row.events.find(e => e.kind === 'line');
    t.ok('広げた事実が出来事に残る', widenedId === plain.taskId && event?.from === 170000 && event.to === 270000 && event.intervalMinutes === 10, JSON.stringify(row.events));
    await sleep(100);
    t.ok('広げただけでは起こさない（通知は保留にならず、上限の知らせも出ない）', row.notification !== 'pending' && switches.length === 0, JSON.stringify({ n: row.notification, switches }));
    t.ok('委譲の子でない会話は null', (await manager.lineWidened('nobody', { from: 1, to: 2, intervalMinutes: 1 })) === null);

    // ---- 広げ切っても空回り: 1 回だけ起こす
    const info = { line: 1_000_000, intervalMinutes: 10 };
    t.ok('lineStuck: 初めての線は知らせる', (await manager.lineStuck('child-1', info)) === true);
    await until(() => switches.length === 1);
    t.ok('lineStuck: 上限の切り替えと同じ口で、reason idle と線を渡す', switches[0].taskId === plain.taskId && switches[0].target.reason === 'idle'
      && switches[0].target.line === 1_000_000 && switches[0].target.intervalMinutes === 10, JSON.stringify(switches));
    t.ok('lineStuck: 同じ線では 2 度目を知らせない', (await manager.lineStuck('child-1', info)) === false);
    await sleep(100);
    t.ok('lineStuck: 2 度目は何も積まない', switches.length === 1);
    await manager.lineSet('child-1');
    t.ok('lineSet: 線を決め直したら、同じ線でもまた知らせられる', (await manager.lineStuck('child-1', info)) === true);
    await until(() => switches.length === 2);
    t.ok('委譲の子でない会話は知らせない', (await manager.lineStuck('nobody', info)) === false);

    // ---- 知らせが届く前に再起動した: 同じ線で空回りしたら、また知らせる（届かないより、2 回届くほうがよい）
    const restartDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-task-line-restart-'));
    try {
      const restartSwitches = [];
      const open = deliverLimitSwitch => createAgentTasks({
        dataDir: restartDir, log: () => {}, silenceMinutes: 0, commandMinutes: 0,
        prepare: async (_owner, a) => ({ sessionId: 'restart-child', backend: a.backend }),
        execute: async (_task, prompt, signal) => {
          await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
          return { outcome: 'aborted', text: `result:${prompt}` };
        },
        ready: async () => false,
        deliver: async () => 'requeue',
        deliverLimitSwitch,
      });
      // 1 回目の起動: 知らせは届かないまま（受け取る側が詰まっている）再起動する
      const first = await open(() => new Promise(() => {}));
      const started = await first.call('root', 'pleiad_delegate', { backend: 'fake', task: 'work' });
      await until(() => first.get(started.taskId).status === 'running');
      t.ok('（準備）広げ切っても空回りで、1 回目の知らせを積む', (await first.lineStuck('restart-child', info)) === true);
      await sleep(100);
      t.ok('（準備）知らせは届いていない', restartSwitches.length === 0);
      first.close();
      // 2 回目の起動: メモリの知らせは消えている。同じ線でまた空回りしたら、知らせを積み直す
      const second = await open(async (task, target) => { restartSwitches.push({ taskId: task.taskId, target }); return 'ok'; });
      try {
        t.ok('再起動の後、同じ線でまた空回りしたら知らせる（届かなかった知らせを二度と出さない、にならない）', (await second.lineStuck('restart-child', info)) === true);
        await until(() => restartSwitches.length === 1);
        t.ok('知らせは上限の切り替えと同じ口で、reason idle と線を渡す', restartSwitches[0].target.reason === 'idle' && restartSwitches[0].target.line === info.line, JSON.stringify(restartSwitches));
        t.ok('再起動の後も、その子の行は残っている（知らせの控えだけがメモリ）', second.get(started.taskId)?.sessionId === 'restart-child');
      } finally {
        await second.cancelOwner('root').catch(() => {});
        second.close();
      }
    } finally {
      await fs.rm(restartDir, { recursive: true, force: true }).catch(() => {});
    }

    // ---- 不正な追加指示の確かめ（checkInstruction）: 空白だけ・長すぎる指示は、線などを変える前に断る
    t.ok('checkInstruction: 普通の指示は通す', manager.checkInstruction('続けて', 'ja') === undefined);
    for (const bad of ['', '   ', undefined, 123, 'x'.repeat(60001)]) {
      let message = null;
      try { manager.checkInstruction(bad, 'ja'); } catch (e) { message = String(e.message); }
      t.ok(`checkInstruction: ${JSON.stringify(bad)?.slice(0, 20)} は message として断る`, message?.includes('message'), String(message));
    }
  } finally {
    await manager.cancelOwner('root').catch(() => {});
    manager.close();
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
