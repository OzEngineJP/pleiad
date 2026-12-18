// 委譲の子に残った裏の作業は止めない。返答前のコマンドは時間の通知だけ、返答後の裏の作業は依頼元へ裏待ちの通知を周期で送り、
// 終われば完了通知を届ける。fake バックエンドでサーバー全体を通す（LLM は呼ばない）。
//   - "bg-shell": Claude で、裏へ回ったコマンドが終わらず main だけが止まった形（phase: waiting のままターンが続く）。
//     2026-10-08 に、裏へ回った長い試験を 10 分で止め、途中の報告が完了として届いた（docs/specs/host.md）。
//     "bg-shell gate:<名前>" はゲートを開くと裏のコマンドが終わり、main が再開して返答を終える
//   - "active-shell": main が返答前で、コマンドの結果を待っている形。自動停止しない
//   - "bg": 裏のサブエージェント。自分で終わるので止めない
//   - "term": Codex のバックグラウンド端末（ターンの外に残る。終わっても main は再開しない）。子にも親にも残る形
//   - "hook-follow": 報告の後に Stop フックが続けさせ、調べものだけして一言書いた形。結果と通知は報告（docs/specs/host.md）
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRelay } from '../../relay/server.mjs';
import { createRemoteDevice } from '../../core/remote/device.mjs';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { createFakeGates } from '../lib/fake-gate.mjs';

export const name = 'server-delegation-background';
export const title = '委譲の子の終わり方: 報告後の裏の作業は止めずに依頼元へ周期で知らせ、終われば完了通知・返答前は通知だけ（コマンド・サブエージェント・端末）・Stop フックの続きの一言を結果にしない';

const prompt = (name, args) => 'ply:' + JSON.stringify({ name, arguments: args });
// 裏待ちの通知の周期（PLEIAD_TASK_BACKGROUND_MINUTES = 0.02 分）。最初の通知もこれだけ待つ
const INTERVAL_MS = 1200;

export default async function (t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-delegation-bg-'));
  const gates = await createFakeGates(scratch);
  const server = await startServer({ dataDir: scratch, env: { PLEIAD_BACKENDS: 'fake', PLEIAD_TASK_COMMAND_MINUTES: '0.01', PLEIAD_TASK_SILENCE_MINUTES: '0',
    PLEIAD_TASK_BACKGROUND_MINUTES: String(INTERVAL_MS / 60000), ...gates.env } });
  const c = await open({ port: server.port, token: server.token, autoAllow: true });
  const taskOf = async (taskId) => (await c.cmd('agentTasks')).find((r) => r.taskId === taskId);
  // fn 自体が返らない（cmd の返事が来ない）ときも、ms で打ち切る。CI で fn が返らず 30 分黙って止まった（2026-10）ので、止まったらサーバーの出力を残す
  const until = async (fn, ms = 30000) => {
    const deadline = Date.now() + ms;
    for (;;) {
      const call = Promise.resolve().then(fn);
      call.catch(() => {});
      const left = Math.max(0, deadline - Date.now());
      let timer;
      const stalled = Symbol('stalled');
      const v = await Promise.race([call, new Promise((r) => { timer = setTimeout(() => r(stalled), left + 1000); })]);
      clearTimeout(timer);
      if (v === stalled) {
        console.log(`  until の fn が返らないまま ${ms}ms を過ぎた: ${String(fn).replace(/\s+/g, ' ').slice(0, 160)}
--- server.tail ---
${server.tail(40)}`);
        return null;
      }
      if (v || Date.now() > deadline) return v;
      await sleep(50);
    }
  };
  // 依頼元のターンの終わりは待たない（fake は返りの JSON を少しずつ流すので、その間に子が先へ進む）。
  // ツールの結果が届いた時点で返し、from（目印）も返す
  const delegate = async (task, sessionId) => {
    const from = c.mark();
    await c.cmd('runTurn', { ...(sessionId ? { sessionId } : { backend: 'fake', cwd: ROOT }), prompt: prompt('pleiad_delegate', { kind: 'mechanical', backend: 'fake', task }) });
    const ev = await c.waitFor((e) => e.type === 'tool.result' && String(e.text).includes('"taskId"'), { from, ms: 30000 });
    return { parent: ev.sessionId, task: JSON.parse(ev.text), from };
  };
  // その会話から Pleiad の MCP ツールを 1 回呼び、戻りの JSON を読む
  const callTool = async (sessionId, name, args) => {
    const from = c.mark();
    await c.runTurn({ sessionId, prompt: prompt(name, args) });
    const ev = await c.waitFor((e) => e.type === 'tool.result' && e.sessionId === sessionId, { from, ms: 30000 });
    return JSON.parse(ev.text);
  };
  const notices = async (sessionId) => (await c.cmd('loadSession', { sessionId })).messages.filter((m) => m.internalTaskNotice);
  const phaseOf = async (sessionId) => (await c.cmd('running')).turns?.find((x) => x.sessionId === sessionId)?.phase;
  try {
    // ---- 1. 裏へ回ったコマンド（長い試験など）を抱えたまま main が返答を終えた子（Claude の形）。止めずに知らせ、終われば完了
    {
      // 裏のコマンドの出力ファイル（Claude の tracker が拾う outputFile）。3 分前から伸びていない形にする（#156）
      const outputFile = path.join(scratch, 'long-test.output');
      await fs.writeFile(outputFile, 'running 1/40\n');
      const quietSince = new Date(Date.now() - 3 * 60000 - 5000);
      await fs.utimes(outputFile, quietSince, quietSince);
      const { parent, task, from } = await delegate(`bg-shell gate:long-test output:${outputFile} 子の報告: 試験を裏で流している`);
      await c.waitFor((e) => e.type === 'phase' && e.sessionId === task.sessionId && e.state === 'waiting', { from, ms: 20000 });
      const early = await taskOf(task.taskId);
      t.ok('報告直後は裏のコマンドと台帳を残して待つ', early.status === 'running' && early.activeCommands.length === 1);
      const bgNotices = async () => (await notices(parent)).filter(m => m.text.includes('Pleiad タスク裏作業通知'));
      const first = await until(async () => (await bgNotices())[0]);
      t.ok('裏待ちの最初の通知に、子の返答・走っている作業・止め方が載る', first?.text.includes(task.taskId) && first.text.includes('子の報告: 試験を裏で流している')
        && first.text.includes('cat >> /dev/null') && first.text.includes('完了通知で届けます') && first.text.includes('pleiad_task_cancel')
        && first.text.includes('子の会話の入力欄の中断ボタン'), first?.text);
      t.ok('裏待ちの通知に、出力の大きさと最後に伸びてからの時間が載る', first?.text.includes('- cat >> /dev/null（出力 13 バイト。最後に伸びてから 3 分）'), first?.text);
      const again = await until(async () => (await bgNotices()).find(m => m.text.includes('たってもまだ走っています')));
      t.ok('走り続けている間は周期で知らせ直す', again?.text.includes('cat >> /dev/null') && !again.text.includes('子のここまでの返答'), again?.text);
      await sleep(INTERVAL_MS + 300);
      const waiting = await taskOf(task.taskId);
      t.ok('周期を何度過ぎても止めない（running のまま・phase: waiting・完了通知なし）', waiting?.status === 'running' && waiting.activeCommands.length === 1
        && (await phaseOf(task.sessionId)) === 'waiting' && !(await notices(parent)).some(m => m.text.includes('Pleiad タスク完了通知')));
      t.ok('タスクの状態に待っている裏の作業が載る', waiting?.backgroundWaiting?.tasks?.[0]?.label === 'cat >> /dev/null' && Number.isInteger(waiting.backgroundWaiting.minutes)
        && waiting.silenceMinutes === null, JSON.stringify(waiting?.backgroundWaiting));
      t.ok('タスクの状態の裏の作業に、出力の大きさと最後に伸びてからの分が載る（出力ファイルの場所は渡さない）',
        waiting?.backgroundWaiting?.tasks?.[0]?.output?.bytes === 13 && waiting.backgroundWaiting.tasks[0].output.quietMinutes === 3
        && !('outputFile' in waiting.backgroundWaiting.tasks[0]), JSON.stringify(waiting?.backgroundWaiting));
      await fs.appendFile(outputFile, 'running 2/40\n');
      const grown = await until(async () => { const r = await taskOf(task.taskId); return r?.backgroundWaiting?.tasks?.[0]?.output?.bytes === 26 ? r : null; }, 5000);
      t.ok('出力が伸びると、最後に伸びてからの分が 0 に戻る', grown?.backgroundWaiting.tasks[0].output.quietMinutes === 0, JSON.stringify(grown?.backgroundWaiting));
      t.ok('裏待ちの間は無音・コマンドの時間の通知を重ねない', !(await notices(parent)).some(m => m.text.includes('Pleiad タスク無音通知') || m.text.includes('Pleiad コマンド長時間通知')));

      await gates.open('long-test');
      const done = await until(async () => { const r = await taskOf(task.taskId); return r?.notification === 'sent' ? r : null; });
      t.ok('裏の作業が終わり、子が返答を終えたら completed', done?.status === 'completed' && done.result === '裏のコマンドが終わった'
        && done.activeCommands.length === 0 && !done.backgroundWaiting, JSON.stringify({ status: done?.status, result: done?.result }));
      const received = (await notices(parent)).filter(m => m.text.includes('Pleiad タスク完了通知'));
      t.ok('完了通知は一度だけ届く', received.length === 1 && received[0].text.includes('裏のコマンドが終わった'));
      const count = (await bgNotices()).length;
      await sleep(INTERVAL_MS + 500);
      t.ok('完了の後は裏待ちの通知を送らない', (await bgNotices()).length === count);
    }

    // ---- 1b. 裏待ちの子は依頼元の pleiad_task_cancel で止められる
    {
      const { parent, task, from } = await delegate('bg-shell 子の報告: 止められるのを待つ');
      await c.waitFor((e) => e.type === 'phase' && e.sessionId === task.sessionId && e.state === 'waiting', { from, ms: 20000 });
      await until(async () => (await notices(parent)).some(m => m.text.includes('Pleiad タスク裏作業通知')));
      await until(async () => !(await c.cmd('running')).turns?.some(r => r.sessionId === parent));
      await callTool(parent, 'pleiad_task_cancel', { taskId: task.taskId });
      t.ok('裏待ちの子は依頼元が取り消すと cancelled になり、子のターンも終わる', await until(async () => (await taskOf(task.taskId))?.status === 'cancelled'
        && !(await c.cmd('running')).turns?.some(r => r.sessionId === task.sessionId)));
    }

    // ---- 1c. pleiad_shell のジョブを残してターンを終えた子。完了にせず、終わりの知らせで子をもう一度動かす
    {
      const node = JSON.stringify(process.execPath.replace(/\\/g, '/'));
      const command = `${node} -e "setTimeout(() => {}, 900)"`;
      const script = `shell:${JSON.stringify({ name: 'start', arguments: { command } })}`;
      const { parent, task } = await delegate(script);
      const waiting = await until(async () => { const r = await taskOf(task.taskId); return r?.backgroundWaiting?.tasks?.some((x) => x.kind === 'shell') ? r : null; });
      t.ok('pleiad_shell のジョブが走っている間は completed にせず、状態に裏のジョブを出す',
        waiting?.status === 'running' && waiting.backgroundWaiting.tasks[0].label.includes('setTimeout'), JSON.stringify({ status: waiting?.status, backgroundWaiting: waiting?.backgroundWaiting }));
      const done = await until(async () => { const r = await taskOf(task.taskId); return r?.notification === 'sent' ? r : null; });
      t.ok('ジョブの終わりを子へ届け、子が返答を終えてから completed になる', done?.status === 'completed' && !done.backgroundWaiting,
        JSON.stringify({ status: done?.status, notification: done?.notification }));
      const child = await c.cmd('loadSession', { sessionId: task.sessionId });
      t.ok('子の会話にはジョブの終わりの知らせが残る', child.messages.some((m) => String(m.text ?? '').includes('Pleiad シェルのジョブの終わり')));
      t.ok('完了通知は一度だけ届く', (await notices(parent)).filter((m) => m.text.includes('Pleiad タスク完了通知')).length === 1);
    }

    // main がまだコマンドの結果を待っている子。background でも報告前なら裏待ちの通知は送らず、止めない。
    {
      const { parent, task, from } = await delegate('active-shell');
      await c.waitFor(e => e.type === 'phase' && e.sessionId === task.sessionId && e.state === 'active', { from, ms: 20000 });
      await sleep(INTERVAL_MS + 500);
      const running = await taskOf(task.taskId);
      t.ok('返答前のコマンドは止めない', running?.status === 'running' && running.activeCommands.length === 1
        && !running.backgroundWaiting && (await phaseOf(task.sessionId)) === 'active');
      const notice = await until(async () => (await notices(parent)).find(m => m.text.includes('Pleiad コマンド長時間通知')));
      t.ok('返答前にはコマンドの時間通知だけが届く', notice?.text.includes('cat >> /dev/null') && !(await notices(parent)).some(m => m.text.includes('Pleiad タスク完了通知')));
      await until(async () => !(await c.cmd('running')).turns?.some(r => r.sessionId === parent));
      await callTool(parent, 'pleiad_task_cancel', { taskId: task.taskId });
      t.ok('返答前のコマンドは親が明示的に取り消せる', await until(async () => (await taskOf(task.taskId))?.status === 'cancelled'));
    }

    // 通常の会話では、報告後の waiting で止めず、委譲の通知も送らない。
    {
      const from = c.mark();
      await c.cmd('runTurn', { backend: 'fake', cwd: ROOT, prompt: 'bg-shell 通常の会話の報告' });
      const ev = await c.waitFor(e => e.type === 'phase' && e.state === 'waiting', { from, ms: 10000 });
      await sleep(INTERVAL_MS + 500);
      t.ok('ユーザーの会話は報告後も自動停止しない', (await phaseOf(ev.sessionId)) === 'waiting');
      await c.cmd('abort', { sessionId: ev.sessionId });
      await c.waitFor(e => e.type === 'turnEnd' && e.sessionId === ev.sessionId, { from, ms: 10000 });
    }

    // ---- 2. 裏のサブエージェントも止めない（自分で終わる）
    {
      const { task } = await delegate('bg 1 3');
      const done = await until(async () => { const r = await taskOf(task.taskId); return r?.notification === 'sent' ? r : null; });
      t.ok('周期を過ぎてもサブエージェントは止めず、終わるのを待って completed', done?.status === 'completed'
        && done.result === 'サブエージェント 1 が終わった', JSON.stringify({ status: done?.status, result: done?.result }));
      const received = (await notices(task.parentSessionId)).filter(m => m.text.includes('Pleiad タスク完了通知'));
      t.ok('サブエージェントを待った子の完了通知も一度だけ', received.length === 1);
    }

    // ---- 3. 端末（Codex の形）。子に残っても、親に残っていても止まらない
    {
      const { task } = await delegate('term 子の報告: 端末を残して終えた');
      const done = await until(async () => { const r = await taskOf(task.taskId); return r?.notification === 'sent' ? r : null; }, 15000);
      t.ok('子に端末が残っていても completed になり通知される（端末は終わっても main が再開しないので待たない）',
        done?.status === 'completed' && done.result === '子の報告: 端末を残して終えた', JSON.stringify({ status: done?.status, notification: done?.notification }));
      const running = await c.cmd('running');
      t.ok('子の端末はそのまま残す（止めない）', running.background?.some((b) => b.sessionId === task.sessionId && b.tasks.some((x) => x.kind === 'terminal')));

      await until(async () => (await notices(task.parentSessionId)).some(m => m.text.includes('Pleiad コマンド長時間通知')));
      await until(async () => !(await c.cmd('running')).turns?.some(r => r.sessionId === task.parentSessionId));
      await callTool(task.parentSessionId, 'pleiad_task_cancel', { taskId: task.taskId });
      t.ok('ターン外の終了で台帳も閉じる', await until(async () => !(await taskOf(task.taskId)).activeCommands.length));

      const mark = c.mark();
      await c.cmd('runTurn', { backend: 'fake', cwd: ROOT, prompt: 'term 親の端末' });
      const parent = (await c.waitFor((e) => e.type === 'session' && e.sessionId, { from: mark, ms: 10000 })).sessionId;
      await c.waitFor((e) => e.type === 'turnEnd' && e.sessionId === parent, { from: mark, ms: 10000 });
      t.ok('親の会話に端末が残っている', (await c.cmd('running')).background?.some((b) => b.sessionId === parent));
      const { task: second } = await delegate('echo:CHILD_OF_TERMINAL_PARENT', parent);
      const sent = await until(async () => { const r = await taskOf(second.taskId); return r?.notification === 'sent' ? r : null; }, 15000);
      t.ok('親に端末が残っていても完了通知が届く', sent?.status === 'completed' && (await notices(parent)).some((m) => m.text.includes(second.taskId)),
        JSON.stringify({ status: sent?.status, notification: sent?.notification }));
    }

    // ---- 4. 報告の後に Stop フックが続けさせた一言は結果にしない
    {
      const { parent, task } = await delegate('hook-follow 子の報告: デザインを直した');
      const done = await until(async () => { const r = await taskOf(task.taskId); return r?.notification === 'sent' ? r : null; }, 15000);
      t.ok('結果は報告（Stop フックの続きの「ナレッジ化対象なし」ではない）', done?.status === 'completed' && done.result === '子の報告: デザインを直した', JSON.stringify({ status: done?.status, result: done?.result }));
      const child = await c.cmd('loadSession', { sessionId: task.sessionId });
      t.ok('子の会話には続きの一言も残る（印付き）', child.messages.at(-1)?.text === 'ナレッジ化対象なし' && child.messages.at(-1)?.stopHookFollowUp === true);
      const text = (await notices(parent))[0]?.text ?? '';
      t.ok('完了通知の結果も報告', text.includes('子の報告: デザインを直した') && !text.includes('ナレッジ化対象なし'), text.slice(0, 300));
    }

    // ---- 5. ローカルの子: pleiad_shell の終わらない裏ジョブだけが残る状態で、無音ではなく裏待ち通知が届き、pleiad_task_send が裏の終わりを待たずに届く
    {
      const localDir = await fs.mkdtemp(path.join(scratch, 'local-shell-'));
      const gate = path.join(localDir, 'gate').replace(/\\/g, '/');
      const node = JSON.stringify(process.execPath.replace(/\\/g, '/'));
      const code = JSON.stringify(`const f = require('node:fs'); const timer = setInterval(() => { if (f.existsSync(${JSON.stringify(gate)})) clearInterval(timer); }, 50);`);
      const script = `shell:${JSON.stringify({ name: 'start', arguments: { command: `${node} -e ${code}` } })}`;
      const localServer = await startServer({
        dataDir: localDir,
        env: { PLEIAD_BACKENDS: 'fake', PLEIAD_TASK_SILENCE_MINUTES: '0.01', PLEIAD_TASK_BACKGROUND_MINUTES: String(INTERVAL_MS / 60000), PLEIAD_TASK_COMMAND_MINUTES: '0' },
      });
      const lc = await open({ port: localServer.port, token: localServer.token, autoAllow: true });
      const lNotices = async sessionId => (await lc.cmd('loadSession', { sessionId })).messages.filter(m => m.internalTaskNotice);
      const lTaskOf = async taskId => (await lc.cmd('agentTasks')).find(r => r.taskId === taskId);
      const lCall = async (sessionId, toolName, args) => {
        for (let i = 0; ; i++) {
          try {
            const from = lc.mark();
            await lc.runTurn({ sessionId, prompt: prompt(toolName, args) });
            const ev = await lc.waitFor(e => e.type === 'tool.result' && e.sessionId === sessionId, { from, ms: 30000 });
            return JSON.parse(ev.text);
          } catch (e) {
            if (i < 40 && /切り替え中/.test(e.message)) { await sleep(150); continue; }
            throw e;
          }
        }
      };
      try {
        const from = lc.mark();
        await lc.cmd('runTurn', { backend: 'fake', cwd: ROOT, prompt: prompt('pleiad_delegate', { kind: 'mechanical', backend: 'fake', task: script, title: 'ローカル裏ジョブ' }) });
        const ev = await lc.waitFor(e => e.type === 'tool.result' && String(e.text).includes('"taskId"'), { from, ms: 30000 });
        const parent = ev.sessionId;
        const task = JSON.parse(ev.text);
        await until(async () => (await lTaskOf(task.taskId))?.backgroundWaiting?.tasks?.some(x => x.kind === 'shell'));
        const bgNotice = await until(async () => (await lNotices(parent)).find(m => m.text.includes('Pleiad タスク裏作業通知')));
        t.ok('ローカルの裏ジョブ待ちでは無音ではなく裏待ち通知（コマンド・経過分・止め方）が届く',
          bgNotice?.text.includes('setInterval') && /返答から \d+ 分/.test(bgNotice.text) && bgNotice.text.includes('pleiad_task_cancel')
          && !(await lNotices(parent)).some(m => m.text.includes('Pleiad タスク無音通知')), bgNotice?.text);
        await until(async () => !(await lc.cmd('running')).turns?.some(r => r.sessionId === parent));
        await lCall(parent, 'pleiad_task_send', { taskId: task.taskId, message: 'echo:FOLLOWUP_LOCAL_BG' });
        const delivered = await until(async () => {
          const hist = await lc.cmd('loadSession', { sessionId: task.sessionId });
          const ins = (await lc.cmd('agentTaskInstructions', { taskId: task.taskId })).instructions;
          return hist.messages.some(m => m.role === 'assistant' && m.text.includes('FOLLOWUP_LOCAL_BG'))
            && ins.some(x => x.text === 'echo:FOLLOWUP_LOCAL_BG' && x.state === 'delivered');
        });
        const stillRunning = await lTaskOf(task.taskId);
        t.ok('裏のシェルのジョブが走ったままでも pleiad_task_send が子に届いて返答し、裏ジョブ中は running のまま',
          Boolean(delivered) && stillRunning?.status === 'running' && stillRunning.pendingMessages === 0,
          JSON.stringify({ delivered, status: stillRunning?.status, pending: stillRunning?.pendingMessages }));
        await fs.writeFile(gate, 'open');
        const done = await until(async () => { const r = await lTaskOf(task.taskId); return r?.status === 'completed' && r?.notification === 'sent' ? r : null; });
        t.ok('裏ジョブが終わると完了通知が届き、その間も無音通知は出ない',
          Boolean(done) && !(await lNotices(parent)).some(m => m.text.includes('Pleiad タスク無音通知')),
          JSON.stringify({ status: done?.status, notices: (await lNotices(parent)).map(m => m.text.slice(0, 80)) }));
      } finally {
        await fs.writeFile(gate, 'open').catch(() => {});
        lc.close();
        await localServer.stop();
      }
    }

    // ---- 6. ホストの子: pleiad_shell の終わらない裏ジョブだけが残る状態で、端末へ無音ではなく裏待ち通知が届き、pleiad_task_send がホストの子へ届く
    {
      const remoteScratch = await fs.realpath(await fs.mkdtemp(path.join(scratch, 'remote-shell-')));
      const hostDir = path.join(remoteScratch, 'host');
      const termDir = path.join(remoteScratch, 'term');
      const devDir = path.join(remoteScratch, 'device');
      const gate = path.join(remoteScratch, 'gate').replace(/\\/g, '/');
      const secret = crypto.randomBytes(32).toString('base64url');
      const relay = createRelay({ enrollSecret: secret, trustProxy: false, logger: () => {} });
      const relayPort = (await relay.listen(0, '127.0.0.1')).port;
      const node = JSON.stringify(process.execPath.replace(/\\/g, '/'));
      const code = JSON.stringify(`const f = require('node:fs'); const timer = setInterval(() => { if (f.existsSync(${JSON.stringify(gate)})) clearInterval(timer); }, 50);`);
      const script = `shell:${JSON.stringify({ name: 'start', arguments: { command: `${node} -e ${code}` } })}`;
      const hostServer = await startServer({ env: { PLEIAD_BACKENDS: 'fake' }, dataDir: hostDir, timeoutMs: 30_000 });
      const ch = await open({ port: hostServer.port, token: hostServer.token, autoAllow: true });
      let termServer = null, ct = null;
      try {
        await ch.cmd('setRemoteSettings', { relayUrl: `http://127.0.0.1:${relayPort}`, enrollSecret: secret, enabled: true, hostName: 'desk-bg' });
        await ch.waitFor(e => e.type === 'remoteStatus' && e.status.connection.state === 'connected', { from: 0, ms: 10_000 });
        const offer = await ch.cmd('remotePairingStart');
        const dev = createRemoteDevice({ dir: devDir, app: 'test', name: 'laptop-bg', platform: 'desktop' });
        const pFrom = ch.mark();
        const paired = dev.pair(offer.payload, { onCode: () => {} });
        const req = await ch.waitFor(e => e.type === 'remotePairing' && e.phase === 'request', { from: pFrom, ms: 10_000 });
        await ch.cmd('remotePairingApprove', { id: req.request.id });
        await paired;
        await dev.closeAll();

        termServer = await startServer({
          env: { PLEIAD_BACKENDS: 'fake', FAKE_REMOTE_DEVICE_DIR: devDir, PLEIAD_TASK_SILENCE_MINUTES: '0.01', PLEIAD_TASK_BACKGROUND_MINUTES: String(INTERVAL_MS / 60000), PLEIAD_TASK_COMMAND_MINUTES: '0' },
          dataDir: termDir,
          entry: path.join(ROOT, 'tests', 'lib', 'remote-agent-parent-port.mjs'),
          timeoutMs: 60_000,
        });
        ct = await open({ port: termServer.port, token: termServer.token, autoAllow: true });
        const rTool = async (sessionId, toolName, args) => {
          for (let i = 0; ; i++) {
            try {
              const from = ct.mark();
              const r = await ct.runTurn({ ...(sessionId ? { sessionId } : { backend: 'fake', cwd: ROOT }), prompt: prompt(toolName, args) }, { ms: 60_000 });
              if (!r.events.some(e => e.type === 'tool.result')) {
                await ct.waitFor(e => e.type === 'tool.result', { from, ms: 30_000 });
                return ct.turnResult(from, { sessionId: r.sessionId });
              }
              return r;
            } catch (e) {
              if (i < 40 && /切り替え中/.test(e.message)) { await sleep(200); continue; }
              throw e;
            }
          }
        };
        const rJson = r => { const e = r.events.findLast(x => x.type === 'tool.result'); return { isError: Boolean(e?.isError), text: e?.text ?? '', json: (() => { try { return JSON.parse(e?.text); } catch { return null; } })() }; };
        const tNotices = async sessionId => (await ct.cmd('loadSession', { sessionId })).messages.filter(m => m.internalTaskNotice);
        const parent = (await ct.cmd('newSession', { backend: 'fake', cwd: ROOT })).sessionId;
        const started = await until(async () => {
          const r = rJson(await rTool(parent, 'pleiad_delegate', { host: 'desk-bg', kind: 'mechanical', backend: 'fake', task: script, title: 'ホスト裏ジョブ' }));
          return r.isError ? null : r;
        }, 30_000);
        const taskId = started?.json?.taskId;
        t.ok('ホストへの委譲が始まる', Boolean(taskId), started?.text);
        const bgNotice = await until(async () => (await tNotices(parent)).find(m => m.text.includes('Pleiad タスク裏作業通知')), 30_000);
        t.ok('ホストの子の裏ジョブ待ちでも無音ではなく裏待ち通知（コマンド・経過分・止め方）が端末へ届く',
          bgNotice?.text.includes('setInterval') && /返答から \d+ 分/.test(bgNotice.text) && bgNotice.text.includes('pleiad_task_cancel')
          && !(await tNotices(parent)).some(m => m.text.includes('Pleiad タスク無音通知')), bgNotice?.text);
        const hostRow = (await ch.cmd('agentTasks')).find(r => r.taskId === taskId);
        await until(async () => !(await ct.cmd('running')).turns?.some(r => r.sessionId === parent), 15_000);
        const sent = rJson(await rTool(parent, 'pleiad_task_send', { taskId, message: 'echo:FOLLOWUP_REMOTE_BG' }));
        t.ok('ホストの子へ pleiad_task_send が通る', !sent.isError, sent.text);
        const delivered = await until(async () => {
          const hist = await ch.cmd('loadSession', { sessionId: hostRow.sessionId });
          const ins = (await ch.cmd('agentTaskInstructions', { taskId })).instructions;
          return hist.messages.some(m => m.role === 'assistant' && m.text.includes('FOLLOWUP_REMOTE_BG'))
            && ins.some(x => x.text === 'echo:FOLLOWUP_REMOTE_BG' && x.state === 'delivered');
        }, 30_000);
        t.ok('ホストの子でも裏ジョブの終わりを待たずに pleiad_task_send が届いて返答する', Boolean(delivered));
        await fs.writeFile(gate, 'open');
        const done = await until(async () => (await ct.cmd('agentTasks')).find(r => r.taskId === taskId && r.status === 'completed' && r.notification === 'sent'), 30_000);
        t.ok('ホストの裏ジョブが終わると端末へ完了通知が届き、その間も無音通知は出ない',
          Boolean(done) && !(await tNotices(parent)).some(m => m.text.includes('Pleiad タスク無音通知')),
          JSON.stringify({ status: done?.status, notices: (await tNotices(parent)).map(m => m.text.slice(0, 80)) }));
      } finally {
        await fs.writeFile(gate, 'open').catch(() => {});
        ct?.close();
        ch.close();
        await termServer?.stop().catch(() => {});
        await hostServer.stop().catch(() => {});
        await relay.close().catch(() => {});
      }
    }
  } finally {
    c.close();
    await server.stop();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
