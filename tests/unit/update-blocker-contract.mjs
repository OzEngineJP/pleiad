// 更新を止める理由の契約: 正本・辞書・update-lock の返り値・押す前の印がずれない。
// 回帰の不変条件（見えない止め方を足せないこと）:
//   - remoteRelay（ホストの子の承認の写し）・localRelay（祖先への複製）・detached* は update-lock を通る
//   - surface: 'sessions' の理由は、開ける会話を 1 件以上返す
//   - preNotice: true の残存理由は running の updateStops に先に出る
//   - 登録した接続先の保持役に載った Codex 端末と、保持役のジョブだけを待つ子は止めない
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { UPDATE_BLOCKER_REASONS, WAITING_CARD_POLICY } from '../../core/update-blockers.mjs';
import { lintRepo, selftest } from '../lint-update-blockers.mjs';
import { withServer } from '../lib/server-harness/server.mjs';
import { sleep } from '../lib/ws-client.mjs';
import { createAgentTasks } from '../../core/agent-tasks.mjs';

export const name = 'update-blocker-contract';
export const title = '更新ブロッカー契約: 理由は正本どおり全部返り、押す前の印に残り、写し・detached・保持役の作業は止めない';

async function until(check, ms, label) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timeout: ${label}`);
    await sleep(50);   // wait: サーバーの状態が変わるまで
  }
}

function sessionContract(lock) {
  return (lock.reasons ?? []).every(row => UPDATE_BLOCKER_REASONS[row.id]?.surface !== 'sessions' || (row.sessions ?? []).length >= 1);
}

export default async function (t) {
  const lint = lintRepo().problems;
  t.ok('lint: 正本と辞書に問題が無い', lint.length === 0, lint.map(x => `${x.rule}:${x.message}`).join('\n'));
  t.ok('lint の自己診断が通る（見えない止め方・必須項目の欠け・kind の表の欠落を落とす）', selftest(() => {}) === 0);
  t.ok('WAITING_CARD_POLICY は必要な 8 種別を持ち、blocksUpdate の種別は開ける場所を持つ',
    ['nativeReplayable', 'serverMcpTool', 'chromeHandoff', 'detachedSetting', 'detachedSecret', 'detachedThreadCwd', 'localRelay', 'remoteRelay']
      .every(kind => WAITING_CARD_POLICY[kind]) &&
    Object.values(WAITING_CARD_POLICY).every(row => !row.blocksUpdate || row.visibleIn.some(place => ['blockers', 'inbox'].includes(place))));

  await withServer(async (client, run) => {
    const { sessionId } = await client.cmd('newSession', { backend: 'fake', cwd: process.cwd() });
    const id = await run('remoteCard', sessionId);
    await client.waitFor(e => e.type === 'waitingCards' && e.cards.some(c => c.id === id), { ms: 5000 });
    const lock = await run('lockInfo');
    const work = await client.cmd('running');
    t.ok('remoteRelay: ホストの子の承認の写しだけでは update-lock を通り、押す前の印も出ない',
      lock.ok === true && lock.sessions.length === 0 && work.updateStops?.count === 0, JSON.stringify({ lock, stops: work.updateStops }));
  });

  await withServer(async (client, run) => {
    const { sessionId } = await client.cmd('newSession', { backend: 'fake', cwd: process.cwd() });
    for (const kind of ['setting', 'secret', 'thread']) await run('detachedCard', sessionId, kind);
    await client.waitFor(e => e.type === 'waitingCards' && e.cards.filter(c => c.sessionId === sessionId).length >= 3, { ms: 5000 });
    const lock = await run('lockInfo');
    const work = await client.cmd('running');
    t.ok('detachedSetting / detachedSecret / detachedThreadCwd: ターンを止めないカードは update-lock を通り、押す前の印も出ない',
      lock.ok === true && lock.sessions.length === 0 && work.updateStops?.count === 0, JSON.stringify({ lock, stops: work.updateStops, cards: client.waitingCards }));
  });

  await withServer(async (client, run) => {
    const { sessionId: parent } = await client.cmd('newSession', { backend: 'fake', cwd: process.cwd() });
    const { sessionId: child } = await client.cmd('newSession', { backend: 'fake', cwd: process.cwd() });
    await run('localChildCard', child, parent);
    await client.waitFor(e => e.type === 'waitingCards' && e.cards.some(c => c.sessionId === parent) && e.cards.some(c => c.sessionId === child), { ms: 5000 });
    const lock = await run('lockInfo');
    const work = await client.cmd('running');
    const approval = (lock.reasons ?? []).find(row => row.id === 'approvals');
    t.ok('localRelay: 元の承認だけが止め、複製の親は返さない。surface: sessions の理由は開ける会話を返す',
      lock.ok === false && approval?.sessions?.length === 1 && approval.sessions[0].sessionId === child && sessionContract(lock), JSON.stringify(lock));
    t.ok('preNotice: 残る承認待ちは、更新を押す前の running.updateStops に同じ理由で出る',
      work.updateStops?.count === 1 && work.updateStops.reasons?.some(row => row.id === 'approvals' && row.sessionIds.includes(child)), JSON.stringify(work.updateStops));
  });

  await withServer(async (client, run) => {
    const mine = (await client.cmd('newSession', { backend: 'fake', cwd: process.cwd() })).sessionId;
    await client.runTurn({ sessionId: mine, prompt: 'term account:registered 端末を残した' }, { ms: 30_000 });
    await until(async () => !(await client.cmd('running')).turns?.length, 10_000, 'ターンが終わる');
    const lock = await run('lockInfo');
    const work = await client.cmd('running');
    t.ok('登録した接続先の保持役に載った Codex 端末は update-lock を通り、押す前の印も出ない',
      lock.ok === true && lock.sessions.length === 0 && work.updateStops?.count === 0, JSON.stringify({ lock, stops: work.updateStops }));
  }, { env: { FAKE_HOLDS_ACCOUNT: 'registered' } });

  // 保持役のジョブだけを待つ子の契約は、agentTasks.restartBlockers の handover 判定が支える。
  // 本物のサーバーでの起こし直しまで含む回帰は restart-delegation-shell が見る。ここでは門の数え方の契約を直接確かめる
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-update-blocker-contract-'));
  const hands = new Map();
  let seq = 0;
  const manager = await createAgentTasks({
    dataDir: dir, log: () => {}, silenceMinutes: 0, commandMinutes: 0,
    prepare: async () => ({ sessionId: `child-${++seq}`, backend: 'fake' }),
    execute: async (task, prompt, signal) => new Promise(resolve => {
      hands.set(task.taskId, () => {});
      signal.addEventListener('abort', () => resolve({ outcome: 'aborted' }), { once: true });
    }),
    deliver: async () => 'ok',
  });
  try {
    const job = await manager.call('parent', 'pleiad_delegate', { backend: 'fake', task: 'held job' });
    await until(() => manager.get(job.taskId).status === 'running' && hands.has(job.taskId), 5000, '委譲の子が走る');
    const handover = task => task.taskId === job.taskId && task.sessionId === manager.get(job.taskId).sessionId && task.status === 'running';
    t.ok('保持役のジョブだけを待つ子（handover が true）は restartBlockers に残らず、update-lock 側は ok === true に進める',
      manager.restartBlockers({ handover }).length === 0 && !manager.blocksRestart(new Set(), handover), JSON.stringify(manager.restartBlockers({ handover })));
    t.ok('handover が false の動いている子は止める。返す行は子の会話を持つ（会話無しの正体不明にしない）',
      manager.restartBlockers().length === 1 && manager.restartBlockers()[0].sessionId === manager.get(job.taskId).sessionId, JSON.stringify(manager.restartBlockers()));
  } finally {
    await manager.close().catch(() => {});
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }

  // 委譲の prepare は、行ができる前の過渡期。restartBlockers が preparing として返し、update-lock のドレインの対象にする
  const dir2 = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-update-blocker-prepare-'));
  const started = Promise.withResolvers();
  let releasePrepare;
  const preparingManager = await createAgentTasks({
    dataDir: dir2, log: () => {}, silenceMinutes: 0, commandMinutes: 0,
    prepare: async () => {
      started.resolve();
      return new Promise(resolve => { releasePrepare = () => resolve({ sessionId: 'preparing-child', backend: 'fake' }); });
    },
    execute: async () => ({ outcome: 'ok', text: 'done' }),
    deliver: async () => 'ok',
  });
  try {
    const pendingCall = preparingManager.call('parent', 'pleiad_delegate', { backend: 'fake', task: 'prepare' });
    await started.promise;
    await until(() => preparingManager.restartBlockers().some(row => row.preparing), 5000, 'prepare が restartBlockers に出る');
    const row = preparingManager.restartBlockers().find(item => item.preparing);
    t.ok('委譲の prepare（行ができる前）は過渡期として restartBlockers に出る。会話は依頼元を指す',
      row?.status === 'preparing' && row.parentSessionId === 'parent', JSON.stringify(row));
    releasePrepare();
    await pendingCall;
  } finally {
    await preparingManager.close().catch(() => {});
    await fs.rm(dir2, { recursive: true, force: true }).catch(() => {});
  }
}
