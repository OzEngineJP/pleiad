// 更新の門（update-lock）と、返答を終えて pleiad_shell のジョブを待っている委譲の子（docs/specs/host.md）。
// 2026-12 の α6 で、ほかの会話の子 2 つが「再起動して更新」を断らせた（理由は委譲）。子の返答は終わっていて、
// 残っていたのは保持役に載った pleiad_shell のジョブ（pnpm run dev・エミュレータ・flutter run）だけだった。
//   1. 保持役に載ったジョブだけを待つ子は門を止めない。止めて起こし直したサーバーが子を running のまま付け直し、
//      ジョブの終わりを子へ渡して結果を確定し、依頼元へ完了通知を 1 回だけ届ける
//   2. 保持役に載らないジョブ（PLEIAD_TOOL_SHELL_HOLDER=off）を待つ子は門を止める。理由は裏の作業で、
//      止めている会話（子の会話の id と題名）を返す
// 完了の知らせを渡している最中の子が止めることは agent-tasks-adopt が見る（ここは本物のサーバーの通し）
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { readAgentTasks } from '../lib/data-store.mjs';
import { ensureHolder, connectHolder } from '../../core/holder/client.mjs';
import { uninstallRestartMode } from '../lib/restart.mjs';
import { ownPid, stopOwn } from '../lib/own-process.mjs';

const { createServerLink, readLinkInfo } = createRequire(import.meta.url)('../../desktop/server-link.cjs');

export const name = 'restart-delegation-shell';
export const title = '更新の門: 返答を終えて保持役のジョブだけを待つ委譲の子は止めず、起こし直した先で結果を確定する。保持役に載らないジョブの子は止め、止めている会話を返す';

const WAIT_MS = 40_000;
const tool = (name, args) => 'ply:' + JSON.stringify({ name, arguments: args });
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
async function until(check, ms, label) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timeout: ${label}`);
    await sleep(50);   // wait: サーバーの状態が変わるまで
  }
}
// ゲートのファイルができたら終わる pleiad_shell のジョブ（start）を、委譲の子が始めて返答を終える
const node = JSON.stringify(process.execPath.replace(/\\/g, '/'));
const gatedJob = gate => {
  // wait: ジョブのプロセスがゲートのファイルを見に行く間隔
  const code = JSON.stringify(`const f = require('node:fs'); const timer = setInterval(() => { if (f.existsSync(${JSON.stringify(gate)})) clearInterval(timer); }, 50);`);
  return `shell:${JSON.stringify({ name: 'start', arguments: { command: `${node} -e ${code}` } })}`;
};

/** 委譲して、子が返答を終えてジョブだけを待つところまで進める。戻り値は { parent, task } */
async function delegateWaitingChild(c, gate, childTitle) {
  const parent = (await c.runTurn({ backend: 'fake', cwd: ROOT, prompt: 'echo:parent' }, { ms: WAIT_MS })).sessionId;
  const from = c.mark();
  const turn = await c.runTurn({ sessionId: parent, prompt: tool('pleiad_delegate', { kind: 'mechanical', backend: 'fake', title: childTitle, task: gatedJob(gate) }) }, { ms: WAIT_MS });
  assert.equal(turn.outcome, 'ok');
  const created = await until(async () => (await c.cmd('agentTasks')).find(row => row.parentSessionId === parent) ?? null, WAIT_MS, '委譲のタスク');
  await c.waitFor(event => event.type === 'turnEnd' && event.sessionId === created.sessionId, { ms: WAIT_MS, from });
  const task = await until(async () => {
    const row = (await c.cmd('agentTasks')).find(item => item.taskId === created.taskId);
    return row?.status === 'running' && row.backgroundWaiting?.tasks?.some(x => x.kind === 'shell') ? row : null;
  }, WAIT_MS, '子が返答を終えてジョブを待つ');
  // 依頼元のターンも終わっている（走っているターンは付け直しの判定に入るので、門の答えを子のぶんだけにする）
  await until(async () => !(await c.cmd('running')).turns?.some(row => row.sessionId === parent || row.sessionId === task.sessionId), WAIT_MS, 'ターンが残っていない');
  return { parent, task };
}

/** 委譲の子が孫を委譲して返答を終え、孫の完了を待つところまで進める。戻り値は { parent, child, grandchild } */
async function delegateWaitingGrandchild(c, { childTitle, grandchildTitle, grandchildTask }) {
  const parent = (await c.runTurn({ backend: 'fake', cwd: ROOT, prompt: 'echo:parent' }, { ms: WAIT_MS })).sessionId;
  const grandchildCall = tool('pleiad_delegate', { kind: 'mechanical', backend: 'fake', title: grandchildTitle, task: grandchildTask });
  const childCall = tool('pleiad_delegate', { kind: 'mechanical', backend: 'fake', title: childTitle, task: grandchildCall });
  const from = c.mark();
  const turn = await c.runTurn({ sessionId: parent, prompt: childCall }, { ms: WAIT_MS });
  assert.equal(turn.outcome, 'ok');
  const child = await until(async () => (await c.cmd('agentTasks')).find(row => row.parentSessionId === parent) ?? null, WAIT_MS, '子のタスク');
  const grandchild = await until(async () => (await c.cmd('agentTasks')).find(row => row.parentSessionId === child.sessionId) ?? null, WAIT_MS, '孫のタスク');
  await c.waitFor(event => event.type === 'turnEnd' && event.sessionId === child.sessionId, { ms: WAIT_MS, from });
  await until(async () => !(await c.cmd('running')).turns?.some(row => row.sessionId === parent || row.sessionId === child.sessionId), WAIT_MS, '親と子のターンが残っていない');
  return { parent, child, grandchild };
}

/** 偽の main（core/main-link.mjs の口）: パイプにつなぎ、受けたメッセージを溜める（adopt-finished と同じ） */
async function attachMain(dataDir, server) {
  const deadline = Date.now() + WAIT_MS;
  let info = null;
  while (!(info = readLinkInfo(dataDir)) || info.pid !== server.child.pid) {
    if (Date.now() > deadline) throw new Error(`main-link.json が出ない\n${server.tail(15)}`);
    await sleep(25);   // wait: サーバーが main の口を書くまで
  }
  const link = createServerLink({ pipe: info.pipe, secret: info.secret, appVersion: '0.0.1' });
  const messages = [];
  link.on('message', message => {
    messages.push(message);
    // Chrome の層は無い（答えないと、ターンごとに層の準備を待たされる）
    if (message.type === 'chrome-os-ready-request') link.postMessage({ type: 'chrome-os-ready', supported: false, reason: 'platform' });
  });
  await link.connect();
  link.lock = async () => {
    const id = randomUUID();
    link.postMessage({ type: 'update-lock', id, leaseId: id, preserveTurns: true });
    return until(() => messages.find(m => m.type === 'update-lock' && m.id === id), WAIT_MS, 'update-lock の答え');
  };
  return link;
}

export default async function (t) {
  // 自分で止めて起こし直す（環境変数の仕掛け PLEIAD_TEST_RESTART が入っていても外す。偽の main の口は付け直さない）
  uninstallRestartMode();
  // ---- 1. ジョブだけを待つ間と、終了通知で再開したターンの途中でそれぞれ更新する
  for (const duringReply of [false, true]) {
    const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-restart-delegation-shell-')));
    const dataDir = path.join(scratch, 'data');
    const root = path.join(scratch, 'runtime');
    const gate = path.join(scratch, 'gate').replace(/\\/g, '/');
    const env = { PLEIAD_BACKENDS: 'fake', PLEIAD_RUNTIME_ROOT: root };
    if (duringReply) {
      env.PLEIAD_FAKE_VOICE_REPLY = path.join(scratch, 'reply.json');
      await fs.writeFile(env.PLEIAD_FAKE_VOICE_REPLY, JSON.stringify({
        prefix: '[Pleiad シェルのジョブの終わり /', script: 'held:bg 1 gate:finish auto-compact',
      }));
      env.PLEIAD_FAKE_GATE_DIR = scratch;
      env.PLEIAD_FAKE_STEER_CONFIRM_MS = '10';
    }
    let holderPid = null, a = null, b = null, ca = null, cb = null, link = null;
    const childPids = new Set();
    try {
      const found = await ensureHolder({ dataDir, root, idleMs: 60_000, timeoutMs: 20_000 });
      holderPid = ownPid(found.pid);
      found.client.close();
      a = await startServer({ env: { ...env, PLEIAD_HANDOVER: 'on' }, dataDir, timeoutMs: 30_000 });
      link = await attachMain(dataDir, a);
      ca = await open({ port: a.port, token: a.token, autoAllow: true });
      const { parent, task } = await delegateWaitingChild(ca, gate, '保持役のジョブを待つ子').catch(error => { throw new Error(`${error.message}\n${a.tail(60)}`); });

      const sendDuringReply = async (client, message) => {
        await client.runTurn({ sessionId: parent, prompt: tool('pleiad_task_send', { taskId: task.taskId, message }) }, { ms: WAIT_MS });
        return until(() => readAgentTasks(dataDir)[task.taskId].instructions?.find(i =>
          i.text === message && i.state === 'delivered' && i.deliveryId), WAIT_MS, `途中送信 ${message}`);
      };
      if (duringReply) {
        const from = ca.mark();
        await fs.writeFile(gate, 'open');
        await ca.waitFor(e => e.sessionId === task.sessionId && e.type === 'compaction' && e.phase === 'complete', { from, ms: WAIT_MS });
        const delivered = await sendDuringReply(ca, 'follow-up');
        await until(async () => !(await ca.cmd('running')).turns.some(row => row.sessionId === parent), WAIT_MS, '親の返答が終わる');
        t.ok('ジョブの通知で起きた子へ自動圧縮後も途中送信できる', delivered.deliveryId === `task-send-${delivered.id}`);
        const running = await ca.cmd('running');
        t.ok('引き継げる子の返答中に更新を止める予告がない', running.turns.some(row => row.sessionId === task.sessionId && row.held) && running.updateStops.count === 0, JSON.stringify(running.updateStops));
      }
      const lock = await link.lock();
      t.ok(duringReply ? 'ジョブの通知で起きた子が返答中でも更新できる' : '返答を終えて保持役のジョブだけを待つ子は、更新の門を止めない', lock.ok === true && lock.reason === null && Array.isArray(lock.sessions) && lock.sessions.length === 0,
        JSON.stringify({ ok: lock.ok, reason: lock.reason, sessions: lock.sessions, tail: lock.ok ? undefined : a.tail(20) }));

      // 更新と同じく普通に止め、同じ置き場・ポート・トークンで起こし直す（ジョブのプロセスは保持役の子として残る）
      const port = a.port, token = a.token;
      ca.close(); ca = null;
      link.leave(); link = null;
      await a.stop(); a = null;
      b = await startServer({ env: { ...env, PLEIAD_PORT: String(port), PLEIAD_TOKEN: token }, dataDir, timeoutMs: 30_000 });
      cb = await open({ port, token, autoAllow: true });
      const from = cb.mark();
      const adopted = await until(async () => {
        const row = (await cb.cmd('agentTasks')).find(item => item.taskId === task.taskId);
        if (duringReply) return row?.status === 'running' && (await cb.cmd('running')).turns.some(x => x.sessionId === task.sessionId && x.held);
        return row?.status === 'running' && row.backgroundWaiting?.tasks?.some(x => x.kind === 'shell') ? row : null;
      }, WAIT_MS, '起こし直した先で子が running のまま続く');
      t.ok(duringReply ? '更新後も通知で始まったターンが続く' : '更新後も子がジョブを待っている', Boolean(adopted));
      if (duringReply) {
        const delivered = await sendDuringReply(cb, 'after-update');
        t.ok('更新後も同じターンへ途中送信できる', delivered.deliveryId === `task-send-${delivered.id}`);
      }

      await fs.writeFile(duringReply ? path.join(scratch, 'finish') : gate, 'open');
      const notice = await cb.waitFor(event => event.type === 'taskNotice' && event.sessionId === parent && String(event.text).includes(task.taskId), { ms: WAIT_MS, from });
      const saved = await until(() => {
        const row = readAgentTasks(dataDir)[task.taskId];
        return row?.notification === 'sent' ? row : null;
      }, WAIT_MS, '完了通知の配送が済む');
      const child = await cb.cmd('loadSession', { sessionId: task.sessionId });
      t.ok('ジョブが終わると、子が終わりの知らせを受けて返答し、結果が completed で確定する', saved.status === 'completed'
        && child.messages.some(message => String(message.text ?? '').includes('Pleiad シェルのジョブの終わり')),
        JSON.stringify({ status: saved.status, result: String(saved.result ?? '').slice(0, 200) }));
      await sleep(1000);   // wait: 2 回目の完了通知が来ないことを見る間
      const notices = cb.since(from).filter(event => event.type === 'taskNotice' && event.sessionId === parent && String(event.text).includes(task.taskId));
      t.ok('依頼元への完了通知は 1 回だけ', Boolean(notice) && notices.length === 1, JSON.stringify(notices.map(event => String(event.text).slice(0, 120))));
      assert.ok(!b.tail(300).includes('[unhandledRejection]'), b.tail(20));
    } finally {
      ca?.close(); cb?.close();
      link?.leave();
      await a?.stop().catch(() => {});
      await b?.stop().catch(() => {});
      if (holderPid && alive(holderPid)) {
        const probe = await connectHolder({ dataDir, root }).catch(() => null);
        for (const child of probe?.welcome.children ?? []) if (child.pid) childPids.add(child.pid);
        probe?.shutdown();
        probe?.close();
        await until(() => !alive(holderPid), 10_000, '保持役が終わる').catch(() => { stopOwn(holderPid); });
      }
      for (const pid of childPids) await until(() => !alive(pid), 10_000, `子（${pid}）が終わる`).catch(() => {});
      await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
    }
  }

  // ---- 1b. 保持役のジョブに加えて、待たない端末（Codex。保持役に載る）が残った子も、門を止めない（終わりを待つのは保持役のジョブだけ）
  {
    const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-restart-delegation-shell-term-')));
    const dataDir = path.join(scratch, 'data');
    const root = path.join(scratch, 'runtime');
    const gate = path.join(scratch, 'gate').replace(/\\/g, '/');
    const env = { PLEIAD_BACKENDS: 'fake', PLEIAD_RUNTIME_ROOT: root, FAKE_HOLDS_ACCOUNT: 'registered' };
    let holderPid = null, a = null, c = null, link = null;
    try {
      const found = await ensureHolder({ dataDir, root, idleMs: 60_000, timeoutMs: 20_000 });
      holderPid = ownPid(found.pid);
      found.client.close();
      a = await startServer({ env: { ...env, PLEIAD_HANDOVER: 'on' }, dataDir, timeoutMs: 30_000 });
      link = await attachMain(dataDir, a);
      c = await open({ port: a.port, token: a.token, autoAllow: true });
      const { task } = await delegateWaitingChild(c, gate, '保持役のジョブと端末を待つ子').catch(error => { throw new Error(`${error.message}\n${a.tail(60)}`); });
      // 子の会話に、保持役に載る端末（結果を待たない）を足す。子はまだジョブの終わりだけを待っている
      await c.runTurn({ sessionId: task.sessionId, prompt: 'term account:registered 端末を残した' }, { ms: WAIT_MS });
      await until(async () => !(await c.cmd('running')).turns?.some(row => row.sessionId === task.sessionId), WAIT_MS, '子のターンが終わる');
      const terminal = (await c.cmd('running')).background?.find(row => row.sessionId === task.sessionId);
      const lock = await link.lock();
      t.ok('保持役のジョブと、待たない端末（保持役に載る）だけが残った子は、更新の門を止めない',
        terminal?.held === true && lock.ok === true && lock.sessions.length === 0,
        JSON.stringify({ terminal, ok: lock.ok, reason: lock.reason, sessions: lock.sessions, tail: lock.ok ? undefined : a.tail(20) }));
    } finally {
      c?.close();
      link?.leave();
      await a?.stop().catch(() => {});
      await fs.writeFile(gate, 'open').catch(() => {});
      if (holderPid && alive(holderPid)) {
        const probe = await connectHolder({ dataDir, root }).catch(() => null);
        probe?.shutdown();
        probe?.close();
        await until(() => !alive(holderPid), 10_000, '保持役が終わる').catch(() => { stopOwn(holderPid); });
      }
      await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
    }
  }

  // ---- 1c. 付け直せるターンを持つ孫だけを待つ子: 門を止めず、再起動後に孫 → 子 → 親の順で結果が確定する
  {
    const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-restart-delegation-grandchild-')));
    const dataDir = path.join(scratch, 'data');
    const root = path.join(scratch, 'runtime');
    const gates = path.join(scratch, 'gates');
    await fs.mkdir(gates, { recursive: true });
    const version = JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8')).version;
    const env = {
      PLEIAD_BACKENDS: 'fake', PLEIAD_RUNTIME_ROOT: root, PLEIAD_FAKE_GATE_DIR: gates,
      PLEIAD_FAKE_CHILD_SESSION_MS: '10', PLEIAD_FAKE_TURN_CARD_MS: '10', AGENT_HOST_VERSION: version,
    };
    let holderPid = null, a = null, b = null, c = null, d = null, link = null;
    try {
      const found = await ensureHolder({ dataDir, root, idleMs: 60_000, timeoutMs: 20_000 });
      holderPid = ownPid(found.pid);
      found.client.close();
      a = await startServer({ env: { ...env, PLEIAD_HANDOVER: 'on' }, dataDir, timeoutMs: 30_000 });
      link = await attachMain(dataDir, a);
      c = await open({ port: a.port, token: a.token, autoAllow: true });
      const { parent, child, grandchild } = await delegateWaitingGrandchild(c, {
        childTitle: '孫を待つ子',
        grandchildTitle: '保持される孫',
        grandchildTask: `held:steps:${JSON.stringify({ steps: [{ tool: 'Read', input: { path: 'x' }, result: 'done', ms: 10_000 }, { text: 'grandchild finished' }] })}`,
      });
      await until(async () => (await c.cmd('agentTasks')).find(row => row.taskId === grandchild.taskId)?.status === 'running', WAIT_MS, '孫が running');
      await until(async () => (await c.cmd('running')).turns?.some(row => row.sessionId === grandchild.sessionId && row.held === true), WAIT_MS, '孫のターンが保持役に載る');
      const lock = await link.lock();
      t.ok('付け直せる孫を待つ子は、更新の門を止めない', lock.ok === true && lock.sessions.length === 0,
        JSON.stringify({ ok: lock.ok, reason: lock.reason, sessions: lock.sessions, tail: lock.ok ? undefined : a.tail(20) }));
      await a.stop();
      a = null;

      b = await startServer({ env: { ...env, PLEIAD_HANDOVER: 'on' }, dataDir, timeoutMs: 30_000 });
      d = await open({ port: b.port, token: b.token, autoAllow: true });
      await until(async () => {
        const rows = await d.cmd('agentTasks');
        return rows.find(row => row.taskId === child.taskId)?.status === 'running' && rows.find(row => row.taskId === grandchild.taskId)?.status === 'running';
      }, WAIT_MS, '再起動後も子と孫が running');
      await fs.writeFile(path.join(gates, 'grand-gate'), 'open');
      await until(async () => {
        const rows = await d.cmd('agentTasks');
        const childRow = rows.find(row => row.taskId === child.taskId);
        const grandchildRow = rows.find(row => row.taskId === grandchild.taskId);
        return childRow?.status === 'completed' && childRow?.notification === 'sent'
          && grandchildRow?.status === 'completed' && grandchildRow?.notification === 'sent';
      }, WAIT_MS, '孫の完了が子を起こし、子の完了が親へ届く');
      const rows = Object.values(await readAgentTasks(dataDir));
      const childRow = rows.find(row => row.taskId === child.taskId);
      const grandchildRow = rows.find(row => row.taskId === grandchild.taskId);
      t.ok('再起動後も子と孫の行が残り、interrupted にならない',
        childRow && grandchildRow && !childRow.error && !grandchildRow.error,
        JSON.stringify({ child: childRow?.status, childError: childRow?.error, grandchild: grandchildRow?.status, grandchildError: grandchildRow?.error }));
      const textOf = loaded => loaded.messages.flatMap(m => [m.text, ...(m.toolCalls ?? []).map(call => call.result?.text)]).filter(Boolean).join('\n');
      const childLoaded = await d.cmd('loadSession', { sessionId: child.sessionId });
      const parentLoaded = await d.cmd('loadSession', { sessionId: parent });
      t.ok('再起動後、子へ孫の結果（grandchild finished）が届き、親へ子の完了が届く',
        textOf(childLoaded).includes('grandchild finished') && /completed|完了|保持される孫/.test(textOf(parentLoaded)),
        JSON.stringify({ child: textOf(childLoaded).slice(-500), parent: textOf(parentLoaded).slice(-500) }));
    } finally {
      d?.close();
      c?.close();
      link?.leave();
      await b?.stop().catch(() => {});
      await a?.stop().catch(() => {});
      await fs.writeFile(path.join(gates, 'grand-gate'), 'open').catch(() => {});
      if (holderPid && alive(holderPid)) {
        const probe = await connectHolder({ dataDir, root }).catch(() => null);
        probe?.shutdown();
        probe?.close();
        await until(() => !alive(holderPid), 10_000, '保持役が終わる').catch(() => { stopOwn(holderPid); });
      }
      await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
    }
  }

  // ---- 2. 保持役に載らないジョブを待つ子: 門は断り、理由は裏の作業、止めている会話（子）を返す
  {
    const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-restart-delegation-shell-off-')));
    const dataDir = path.join(scratch, 'data');
    const gate = path.join(scratch, 'gate').replace(/\\/g, '/');
    const env = { PLEIAD_BACKENDS: 'fake', PLEIAD_RUNTIME_ROOT: path.join(scratch, 'runtime'), PLEIAD_HANDOVER: 'on', PLEIAD_TOOL_SHELL_HOLDER: 'off' };
    let s = null, c = null, link = null;
    try {
      s = await startServer({ env, dataDir, timeoutMs: 30_000 });
      link = await attachMain(dataDir, s);
      c = await open({ port: s.port, token: s.token, autoAllow: true });
      const childTitle = '保持役に載らないジョブを待つ子';
      const { task } = await delegateWaitingChild(c, gate, childTitle);

      const lock = await link.lock();
      t.ok('保持役に載らないジョブを待つ子は、更新の門を止める（理由は委譲ではなく裏の作業）', lock.ok === false && /バックグラウンド作業|background work/.test(String(lock.reason)),
        JSON.stringify({ ok: lock.ok, reason: lock.reason }));
      const blocker = (lock.sessions ?? []).find(item => item.sessionId === task.sessionId);
      t.ok('断りの答えに、止めている会話（子の会話の id と題名）が載る', lock.sessions?.length === 1 && blocker?.title === childTitle,
        JSON.stringify(lock.sessions));

      // ジョブが終わり、子が結果を確定したら門は通る（止めた会話が残らない）
      await fs.writeFile(gate, 'open');
      await until(async () => (await c.cmd('agentTasks')).find(item => item.taskId === task.taskId)?.notification === 'sent', WAIT_MS, '子の結果が確定する');
      await until(async () => !(await c.cmd('running')).turns?.length, WAIT_MS, 'ターンが残っていない');
      const after = await link.lock();
      t.ok('ジョブが終わって子の結果が決まったら、門は通る', after.ok === true && after.sessions.length === 0, JSON.stringify({ ok: after.ok, reason: after.reason, sessions: after.sessions }));
    } finally {
      c?.close();
      link?.leave();
      await s?.stop().catch(() => {});
      await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
    }
  }
}
