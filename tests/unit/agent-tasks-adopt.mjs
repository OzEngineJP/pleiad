// サーバーを起こし直したときの委譲の子の復元: agentTasks.adoptRun。
// A の通常終了で manager を閉じた後も、保持役の子と DB の running 記録が残る。B は同じデータ置き場でそのタスクを復元し、
// 結果の確定（execute の後半）を adoptRun() から続ける。
//   - 起動の復元は付け直すタスクを interrupted にしない（付け直さないタスクは今までどおり interrupted）
//   - 終了した A は結果を書かない・通知しない（結果は起動した B が 1 回だけ書く）
//   - 途中送信で渡している最中の追加指示（sending）は claim として引き継ぎ、渡った合図（steered）で配送済みにする。合図なしで終われば待機へ戻して次のターンで 1 回
//   - 付け直せなかった子は停止確認に従う。取り消しの最中（cancelling）のタスクは、付け直しても cancelled で終わる
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAgentTasks } from '../../core/agent-tasks.mjs';
import { readAgentTasks, writeAgentTasks } from '../lib/data-store.mjs';

export const name = 'agent-tasks-adopt';
export const title = '委譲の子を起動で復元: 通常終了後も実行を続け、結果を 1 回だけ確定する（途中送信・あきらめ・取り消し）';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, ms = 8000) { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return; await sleep(15); } throw new Error('timeout'); }

export default async function(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-adopt-tasks-'));
  const delivered = [], executed = [];
  let seq = 0;
  // 実行中の子を表す execute。通常終了で manager が abort したら、ローカルの待ちだけ解いて結果は書かない
  const hands = new Map();
  const open = ({ adopting = [], execute, deliver, ...options }) => createAgentTasks({
    dataDir: dir, log: () => {}, silenceMinutes: 0, commandMinutes: 0, adopting, ...options,
    prepare: async (_owner, a) => ({ sessionId: `child-${++seq}`, backend: a.backend }),
    execute: async (task, prompt, signal) => {
      executed.push([task.taskId, prompt]);
      if (execute) return execute(task, prompt, signal);
      if (signal.aborted) return { outcome: 'aborted' };
      return new Promise(resolve => {
        hands.set(task.taskId, () => {});
        signal.addEventListener('abort', () => resolve({ outcome: 'aborted' }), { once: true });
      });
    },
    deliver: async tasks => { if (deliver) await deliver(tasks); delivered.push(...tasks.map(x => [x.taskId, x.status, x.result])); return 'ok'; },
    childSteerable: async () => true,
    steer: async () => 'pending',
  });
  const states = (manager, id) => manager.instructions(id).instructions.map(x => `${x.text}:${x.state}`).join();
  const start = async (manager, task) => {
    const job = await manager.call('p', 'pleiad_delegate', { backend: 'fake', task });
    await until(() => manager.get(job.taskId).status === 'running' && hands.has(job.taskId));
    return job.taskId;
  };
  let a = null, b = null;
  try {
    // ---- A: 子のターンを走らせ、追加指示を途中送信で渡して合図を待つ（sending）。普通に終了する
    a = await open({});
    const id = await start(a, 'work');
    const other = await start(a, 'other');   // 付け直さないタスク
    t.ok('委譲の子が並行して実行中でも、結果通知の確定を待つ必要はない', a.busy && !a.settling);
    await a.call('p', 'pleiad_task_send', { taskId: id, message: 'extra' });
    const extra = a.instructions(id).instructions[0];
    t.ok('旧サーバー: 途中送信で渡した追加指示は、渡った合図まで sending', extra.state === 'sending', extra.state);
    await a.close();
    t.ok('通常終了: 実行中の子の結果を確定せず、通知もしない（running のまま）', a.get(id).status === 'running' && a.get(id).notification === 'none' && delivered.length === 0,
      JSON.stringify(a.get(id)));
    a = null;

    // ---- B: 起動で復元するタスクだけ interrupted にしない
    let finish;
    b = await open({ adopting: [id], execute: async () => { throw new Error('execute は呼ばれない'); } });
    t.ok('復元: 付け直すタスクは running のまま', b.get(id).status === 'running', b.get(id).status);
    t.ok('復元: 付け直さないタスクは今までどおり interrupted（restored に載る）', b.get(other).status === 'interrupted' && b.restored.map(x => x.taskId).join() === other);
    t.ok('復元: 付け直すタスクの途中送信の追加指示（sending）はそのまま', states(b, id) === 'extra:sending', states(b, id));
    await sleep(700);
    t.ok('復元: 付け直す前に新しい実行・通知は始まらない', executed.length === 2 && b.get(id).status === 'running' && delivered.length === 0);
    const adopted = b.adoptRun(id, () => new Promise(resolve => { finish = resolve; }), { claims: [extra.id, 'unknown-id'] });
    t.ok('adoptRun は引き継げたら true、2 回目は引き継がない（false）', adopted === true && b.adoptRun(id, async () => ({ outcome: 'ok' })) === false);
    await b.steered(id, extra.id, 'delivered');
    t.ok('渡った合図で、引き継いだ追加指示が配送済みになる', states(b, id) === 'extra:delivered', states(b, id));
    finish({ outcome: 'ok', text: 'adopted result' });
    await until(() => b.get(id).status === 'completed' && b.get(id).notification === 'sent');
    t.ok('結果の確定: completed で、結果は付け直した側のもの。完了通知は 1 回', b.get(id).result === 'adopted result'
      && delivered.filter(x => x[0] === id).length === 1, JSON.stringify(delivered));
    t.ok('execute（実行の開始）は呼ばれていない', executed.length === 2);
    await b.close();
    b = null;

    // ---- 合図なしで子のターンが終わる: claim は待機へ戻り、次のターンで 1 回
    a = await open({});
    const id3 = await start(a, 'work3');
    await a.call('p', 'pleiad_task_send', { taskId: id3, message: 'extra3' });
    const extra3 = a.instructions(id3).instructions[0];
    await a.close();
    a = null;
    b = await open({ adopting: [id3], execute: async (task, prompt) => ({ outcome: 'ok', text: `second:${prompt}` }) });
    b.adoptRun(id3, async task => { await b.settleSteers(task.sessionId); return { outcome: 'ok', text: 'first' }; }, { claims: [extra3.id] });
    await until(() => b.get(id3).status === 'completed' && b.get(id3).result === 'second:extra3');
    t.ok('合図なしで終われば待機へ戻り、次のターンで 1 回だけ配送する', states(b, id3) === 'extra3:delivered'
      && executed.filter(x => x[0] === id3).length === 2 && executed.at(-1)[1] === 'extra3', JSON.stringify(executed));
    await b.close();
    b = null;

    // ---- 付け直した回のターン開始の指示: promptAccepted で delivered（途中送信の claim は除く）
    a = await open({ execute: async (task, prompt, signal) => prompt === 'work6'
      ? { outcome: 'ok', text: 'first' }
      : new Promise(resolve => { hands.set(task.taskId, () => {}); signal.addEventListener('abort', () => resolve({ outcome: 'aborted' }), { once: true }); }) });
    const job6 = await a.call('p', 'pleiad_delegate', { backend: 'fake', task: 'work6' });
    const id6 = job6.taskId;
    await until(() => a.get(id6).status === 'completed');
    await a.call('p', 'pleiad_task_send', { taskId: id6, message: 'next6' });
    await until(() => hands.has(id6) && states(a, id6) === 'next6:sending');
    await a.call('p', 'pleiad_task_send', { taskId: id6, message: 'steer6' });
    const steer6 = a.instructions(id6).instructions[1];
    t.ok('旧サーバー: ターン開始の指示と合図待ちの途中送信が sending で並ぶ', states(a, id6) === 'next6:sending,steer6:sending', states(a, id6));
    await a.close();
    a = null;
    b = await open({ adopting: [id6], execute: async () => ({ outcome: 'ok', text: 'resumed' }) });
    let finish6;
    t.ok('付け直せる', b.adoptRun(id6, () => new Promise(resolve => { finish6 = resolve; }), { claims: [steer6.id], prompt: 'work6' }) === true);
    await b.promptAccepted(id6);
    t.ok('ターン開始の指示は受け取りで配送済み、途中送信の claim は送信中のまま', states(b, id6) === 'next6:delivered,steer6:sending', states(b, id6));
    await b.steered(id6, steer6.id, 'delivered');
    finish6({ outcome: 'ok', text: 'resumed' });
    await until(() => b.get(id6).status === 'completed');
    t.ok('終われば全部配送済み', states(b, id6) === 'next6:delivered,steer6:delivered');
    await b.close();
    b = null;

    // ---- 付け直しをあきらめた（待ち受けのポートが取れないなど）: interrupted
    a = await open({});
    const id4 = await start(a, 'work4');
    await a.close();
    a = null;
    b = await open({ adopting: [id4], execute: async () => ({ outcome: 'ok' }) });
    t.ok('あきらめ: finish が無ければ false', b.adoptRun(id4, null) === false);
    await until(() => b.get(id4).status === 'interrupted');
    t.ok('あきらめたタスクは interrupted で、完了通知は出ない', b.get(id4).error && !delivered.some(x => x[0] === id4));
    await b.close();
    b = null;

    // ---- 保持役のターン復元が失敗しても、子は停止したことにはならない
    a = await open({});
    const orphan = await start(a, 'orphan');
    const failedReplay = await start(a, 'failed replay');
    const quitting = await start(a, 'quit');
    await a.call('p', 'pleiad_task_send', { taskId: orphan, message: 'previous' });
    await a.close();
    a = null;
    const alive = new Set([orphan, failedReplay, quitting]), unconfirmed = [];
    b = await open({ adopting: [failedReplay, quitting], stopUnconfirmed: async r => alive.has(r.taskId),
      reportUnconfirmedStop: async r => unconfirmed.push(r.taskId),
      execute: async (_task, prompt) => ({ outcome: 'ok', text: prompt }) });
    b.adoptRun(failedReplay, async () => ({ adoptionFailed: true }));
    await until(() => unconfirmed.includes(failedReplay));
    t.ok('札から復元できなかった子と再生で失敗した子は共に停止未確認で、止めた一覧に載らない',
      [orphan, failedReplay].every(id => unconfirmed.includes(id) && b.get(id).status === 'stopUnconfirmed' && !b.restored.some(x => x.taskId === id)));
    let refusal;
    try { await b.call('p', 'pleiad_task_send', { taskId: orphan, message: 'new work' }); }
    catch (error) { refusal = error; }
    t.ok('生存中は追加指示を受け付けず、前の指示を消さない', refusal?.message && states(b, orphan) === 'previous:sending'
      && readAgentTasks(dir)[orphan].instructions.length === 1 && executed.filter(x => x[0] === orphan).length === 1);
    alive.delete(orphan);
    await b.call('p', 'pleiad_task_send', { taskId: orphan, message: 'new work' });
    await until(() => b.get(orphan).status === 'completed');
    t.ok('終了の確認後だけ次のターンを開始し、追加指示を 1 回渡す',
      executed.filter(x => x[0] === orphan).map(x => x[1]).join(',') === 'orphan,new work' && b.get(orphan).result === 'new work');
    t.ok('アプリ終了の期限切れでは、停止済みの結果を残さない',
      await b.deferHeldStop(quitting, 'app-server') && (await b.settleHeldStop(quitting, false)).stopUnconfirmed
      && readAgentTasks(dir)[quitting].status === 'stopUnconfirmed');
    t.ok('アプリ終了で終了を確認した場合は取り消し済みになる',
      !(await b.settleHeldStop(quitting, true)).stopUnconfirmed && readAgentTasks(dir)[quitting].status === 'cancelled');
    b.adoptRun(quitting, null);
    await b.close();
    b = null;

    a = await open({});
    const timedOut = await start(a, 'quit timeout');
    await a.deferHeldStop(timedOut, 'app-server');
    await a.settleHeldStop(timedOut, false);
    await a.close();
    a = null;
    b = await open({ adopting: [timedOut], stopUnconfirmed: async task => task.heldQuit === 'app-server' });
    t.ok('アプリ終了で停止未確認の子は、再起動後も停止を確認するまで再開しない',
      b.get(timedOut).status === 'stopUnconfirmed' && !b.adoptRun(timedOut, async () => ({ outcome: 'ok' })));
    await b.close();
    b = null;

    // ---- 取り消しの最中（cancelling）に旧サーバーが落ちた: 付け直しても cancelled で終わる
    a = await open({});
    const id5 = await start(a, 'work5');
    await a.close();
    a = null;
    const rows = readAgentTasks(dir);
    rows[id5].status = 'cancelling';
    writeAgentTasks(dir, rows);
    b = await open({ adopting: [id5], execute: async () => ({ outcome: 'ok' }) });
    t.ok('取り消しの最中のタスクも、付け直すなら cancelling のまま', b.get(id5).status === 'cancelling', b.get(id5).status);
    b.adoptRun(id5, async (task, signal) => ({ outcome: signal.aborted ? 'aborted' : 'ok', text: 'stopped' }));
    await until(() => b.get(id5).status === 'cancelled');
    t.ok('取り消し済みの印のまま付け直すと、結果は cancelled', b.get(id5).status === 'cancelled');
    await b.close();
    b = null;

    // ---- 更新の門が数える子（restartBlockers）。返答を終えて保持役のジョブだけを待つ子（handover が true）は止めない。
    //      付け直さない更新（preserve: false）は handover を見ない（docs/specs/host.md「更新の前の知らせ」）
    a = await open({});
    const id7 = await start(a, 'work7');
    const blockers7 = a.restartBlockers();
    t.ok('動いている子は止めている行に載る（子の会話・題名・知らせの最中ではない）', blockers7.length === 1 && blockers7[0].taskId === id7
      && blockers7[0].sessionId === a.get(id7).sessionId && blockers7[0].parentSessionId === 'p' && 'title' in blockers7[0] && blockers7[0].settling === false, JSON.stringify(blockers7));
    const handover = task => task.taskId === id7 && task.sessionId === a.get(id7).sessionId && task.status === 'running';
    t.ok('保持役のジョブだけを待つ子（handover が true）は止めない', a.restartBlockers({ handover }).length === 0 && !a.blocksRestart(new Set(), handover));
    t.ok('付け直さない更新（preserve: false）は handover を見ずに止める', a.restartBlockers({ handover, preserve: false }).map(x => x.taskId).join() === id7);
    t.ok('付け直すターンが持つ子（preservedTasks）は止めない', a.restartBlockers({ preservedTasks: new Set([id7]) }).length === 0);
    await a.close();
    a = null;

    // ---- 完了の知らせを渡している最中の子は、handover が true でも止める。行は届け先（依頼元）の会話を持つ
    let release8 = null;
    a = await open({ deliver: () => new Promise(resolve => { release8 = resolve; }), execute: async () => ({ outcome: 'ok', text: 'done8' }) });
    const id8 = (await a.call('p', 'pleiad_delegate', { backend: 'fake', task: 'work8' })).taskId;
    await until(() => release8 && a.get(id8).notification === 'delivering');
    const blockers8 = a.restartBlockers({ handover: () => true });
    t.ok('知らせを渡している最中の子は止める（settling: true・届け先の会話）', blockers8.length === 1 && blockers8[0].taskId === id8
      && blockers8[0].settling === true && blockers8[0].parentSessionId === 'p', JSON.stringify(blockers8));
    release8();
    await until(() => a.get(id8).notification === 'sent');
    t.ok('渡し終えたら止めない', a.restartBlockers().length === 0);
    await a.close();
    a = null;

    // ---- 返答を終えて保持役のジョブだけを待っていた子の会話（adoptingSessions）: 起動の復元で interrupted にせず、
    //      waitingAdoptions に載せる。server が adoptRun で結果の確定を引き継ぐ（ジョブの終わりで続いた子の返答が結果）
    a = await open({});
    const id9 = await start(a, 'work9');
    const session9 = a.get(id9).sessionId;
    const id10 = await start(a, 'work10');   // ほかの会話の子は今までどおり interrupted
    await a.close();
    a = null;
    b = await open({ adoptingSessions: new Set([session9]), execute: async () => { throw new Error('execute は呼ばれない'); } });
    t.ok('ジョブだけを待っていた子は running のまま、ほかの子は interrupted', b.get(id9).status === 'running' && b.get(id10).status === 'interrupted'
      && !b.restored.some(x => x.taskId === id9), JSON.stringify({ id9: b.get(id9).status, id10: b.get(id10).status }));
    t.ok('waitingAdoptions に子と会話が載る', JSON.stringify(b.waitingAdoptions()) === JSON.stringify([{ taskId: id9, sessionId: session9 }]), JSON.stringify(b.waitingAdoptions()));
    t.ok('adoptRun で引き継げる', b.adoptRun(id9, async () => ({ outcome: 'ok', text: 'job ended' })) === true);
    await until(() => b.get(id9).status === 'completed' && b.get(id9).notification === 'sent');
    t.ok('結果は引き継いだ側の返答で 1 回だけ確定し、完了通知も 1 回', b.get(id9).result === 'job ended'
      && delivered.filter(x => x[0] === id9).length === 1 && !executed.some(x => x[0] === id9 && x[1] !== 'work9'), JSON.stringify(delivered));
    t.ok('引き継いだ後は waitingAdoptions に載らない', b.waitingAdoptions().length === 0);

    await b.close();
    b = null;

    // ---- 返答を終えた子がホストに任せた孫だけを待っている: 更新を止めず、起動の復元でも interrupted にしない
    a = await open({});
    const id11 = await start(a, 'waits remote grandchild');
    const session11 = a.get(id11).sessionId;
    const remote11 = `ply-task-${randomUUID()}`;
    await a.adopt({ taskId: remote11, parentSessionId: session11, host: { hostId: 'h1', name: 'host' }, title: 'remote grandchild', task: 'remote', status: 'running' }, 'ja');
    const handover11 = task => task.taskId === id11;
    t.ok('ホストに任せた孫だけを待つ子は更新を止めない', a.restartBlockers({ handover: handover11 }).length === 0,
      JSON.stringify(a.restartBlockers({ handover: handover11 })));
    await a.close();
    a = null;
    b = await open({ execute: async () => { throw new Error('execute は呼ばれない'); } });
    t.ok('ホストに任せた孫だけを待つ子は起動の復元で running のまま', b.get(id11).status === 'running'
      && b.waitingAdoptions().some(x => x.taskId === id11) && b.get(remote11).status === 'running', JSON.stringify({ child: b.get(id11).status, remote: b.get(remote11).status }));
    await b.close();
    b = null;

    // ---- 引き継げないローカル孫を待つ子は、handover が true でも止める
    a = await open({});
    const id12 = await start(a, 'waits local grandchild');
    const session12 = a.get(id12).sessionId;
    const grandchild12 = (await a.call(session12, 'pleiad_delegate', { backend: 'fake', task: 'unheld grandchild' })).taskId;
    await until(() => a.get(grandchild12).status === 'running');
    const blockers12 = a.restartBlockers({ handover: task => task.taskId === id12 }).map(x => x.taskId);
    t.ok('引き継げないローカル孫を待つ子は更新を止める', blockers12.includes(id12) && blockers12.includes(grandchild12), JSON.stringify(blockers12));
    await a.close();
    a = null;

    // ---- 次のサーバーが待ち行列を復元するときだけ、queued の孫は引き継げる
    let canStart13 = true;
    a = await open({ canStart: () => canStart13 });
    const id13 = await start(a, 'waits queued grandchild');
    const session13 = a.get(id13).sessionId;
    canStart13 = false;
    const grandchild13 = (await a.call(session13, 'pleiad_delegate', { backend: 'fake', task: 'queued grandchild' })).taskId;
    await until(() => a.get(grandchild13)?.status === 'queued');
    t.ok('queued の孫を復元しない更新では、待つ子は門を止める',
      a.restartBlockers({ handover: task => task.taskId === id13 }).some(x => x.taskId === id13), JSON.stringify(a.restartBlockers({ handover: task => task.taskId === id13 })));
    t.ok('queued の孫を復元する更新では、待つ子は門を止めない',
      !a.restartBlockers({ handover: task => task.taskId === id13, resumeQueued: true }).some(x => x.taskId === id13 || x.taskId === grandchild13), JSON.stringify(a.restartBlockers({ handover: task => task.taskId === id13, resumeQueued: true })));
    await a.close();
    a = null;

    // ---- 保持役に載らない pleiad_shell のジョブが 1 度でも走った子は、クラッシュ後の孫待ち復元に入れない
    a = await open({});
    const id14 = await start(a, 'shell and remote grandchild');
    const session14 = a.get(id14).sessionId;
    await a.shellJob(session14, 'sh-unheld', { unheld: true });
    const remote14 = `ply-task-${randomUUID()}`;
    await a.adopt({ taskId: remote14, parentSessionId: session14, host: { hostId: 'h1', name: 'host' }, title: 'remote grandchild', task: 'remote', status: 'running' }, 'ja');
    await a.close();
    a = null;
    b = await open({ execute: async () => { throw new Error('execute は呼ばれない'); } });
    t.ok('未保持のシェルジョブの印がある子は、ホスト孫がいても復元せず interrupted になる',
      b.get(id14).status === 'interrupted' && !b.waitingAdoptions().some(x => x.taskId === id14), JSON.stringify({ child: b.get(id14), waiting: b.waitingAdoptions() }));
    await b.close();
    b = null;
  } finally {
    await a?.close().catch(() => {});
    await b?.close().catch(() => {});
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
