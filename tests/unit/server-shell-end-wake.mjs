// ply_shell のジョブの終わりの知らせが「渡せない」で待っているとき、渡せない理由が解けた出来事で、その場で渡し直す（Issue #307）。
// 解けても notifyFree を呼ばない経路があると、知らせは次のターンの終わりまで遅れる（失われはしない）。ターンは終わらせずに見る。
//   1. ターンの立ち上がり中（途中送信を受ける口が付く前）に終わった → 口が付いた出来事（control.onReady）で渡す
//   2. 設定の予約が残る間は割り込めない → 予約を取り消した出来事で渡す
// fake の "slow" が途中送信を受ける（AGENT_HOST_FAKE_SLOW_STEER=1）。口が付くまでの間は AGENT_HOST_FAKE_SLOW_READY_MS で作る
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';

export const name = 'server-shell-end-wake';
export const title = 'ply_shell のジョブの終わりの知らせは、渡せない理由（立ち上がり中・設定の予約）が解けた出来事で、ターンの終わりを待たずに渡す';

// 口が付くまでの間。この間にジョブが終わるよう、ジョブ（ゲートを開いてから数百 ms で終わる）より十分長く取る
const READY_MS = 2500;
// 理由が解けてから知らせが届くまでの許容（ターンの終わりを待たないことを見る。slow は中断するまで終わらない）
const WAKE_LIMIT_MS = 5000;

export default async function (t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-shell-end-wake-'));
  const server = await startServer({ dataDir: scratch, env: { AGENT_HOST_BACKENDS: 'fake', AGENT_HOST_FAKE_SLOW_STEER: '1', AGENT_HOST_FAKE_SLOW_READY_MS: String(READY_MS) } });
  const c = await open({ port: server.port, token: server.token, autoAllow: true });
  const endNotices = async sessionId => (await c.cmd('loadSession', { sessionId })).messages.filter(m => m.role === 'user' && String(m.text ?? '').includes('Pleiad シェルのジョブの終わり'));
  const node = JSON.stringify(process.execPath.replace(/\\/g, '/'));
  // ゲートのファイルができたら終わるジョブ
  const gateJob = async (label) => {
    const gate = path.join(scratch, `gate-${label}`).replace(/\\/g, '/');
    const code = JSON.stringify(`const f = require('node:fs'); const timer = setInterval(() => { if (f.existsSync(${JSON.stringify(gate)})) { clearInterval(timer); } }, 50);`);
    const { sessionId } = await c.runTurn({ backend: 'fake', cwd: ROOT, prompt: `shell:${JSON.stringify({ name: 'start', arguments: { command: `${node} -e ${code}` } })}` });
    return { sessionId, open: () => fs.writeFile(gate, 'open') };
  };
  const waitRunning = async sessionId => { for (let i = 0; i < 200 && !(await c.cmd('running')).turns?.some(x => x.sessionId === sessionId); i++) await sleep(50); };
  const waitNotice = async (sessionId, limitMs) => {
    const from = Date.now();
    while (Date.now() - from < limitMs) { if ((await endNotices(sessionId)).length) return Date.now() - from; await sleep(100); }
    return null;
  };
  try {
    // 1. 立ち上がり中に終わる
    {
      const job = await gateJob('startup');
      const startedAt = Date.now();
      await c.cmd('runTurn', { sessionId: job.sessionId, prompt: 'slow' });
      await waitRunning(job.sessionId);
      await job.open();
      await sleep(READY_MS / 2);
      t.ok('立ち上がり中は、ジョブが終わっても知らせは渡さない', (await endNotices(job.sessionId)).length === 0);
      const waited = await waitNotice(job.sessionId, READY_MS + WAKE_LIMIT_MS);
      t.ok('口が付いたら、ターンの終わりを待たずに知らせが届く', waited !== null, `経過=${Date.now() - startedAt}ms`);
      await c.cmd('abort', { sessionId: job.sessionId });
    }

    // 2. 設定の予約が残る間は割り込めない → 取り消したら届く
    {
      const job = await gateJob('reserved');
      await c.cmd('runTurn', { sessionId: job.sessionId, prompt: 'slow' });
      await waitRunning(job.sessionId);
      await sleep(READY_MS + 500);
      await c.cmd('setTurnSettings', { sessionId: job.sessionId, model: 'fast', effort: 'high' });
      await job.open();
      await sleep(2000);
      t.ok('設定の予約が残る間は、ジョブが終わっても知らせは渡さない', (await endNotices(job.sessionId)).length === 0);
      await c.cmd('setTurnSettings', { sessionId: job.sessionId, cancel: true });
      const waited = await waitNotice(job.sessionId, WAKE_LIMIT_MS);
      t.ok('予約を取り消したら、ターンの終わりを待たずに知らせが届く', waited !== null, `待った=${waited}ms`);
      await c.cmd('abort', { sessionId: job.sessionId });
    }
  } finally {
    c.close();
    await server.stop();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
