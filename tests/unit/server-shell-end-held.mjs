// pleiad_shell の start のジョブが、会話が塞がっている間に終わったとき。終わりの知らせを捨てず、会話が空いた出来事（ターンの片付け）で 1 回だけ渡す。
// 以前は 15 秒ごとに「渡せるか」を見て、30 分で諦めていた（Issue #307）。空いてから最大 15 秒遅れ、30 分より長く塞がっていれば黙って消えた。
// fake バックエンドでサーバー全体を通す（LLM は呼ばない）。30 分は待てないので、「空いた直後に届く（巡回を待たない）」で見る
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';

export const name = 'server-shell-end-held';
export const title = 'pleiad_shell のジョブが会話の塞がっている間に終わっても、知らせを捨てず、空いた直後に 1 回だけ渡す';

// 会話が塞がっている時間。以前の巡回（15 秒）より短く、ジョブが終わった後も十分に塞がるよう、ジョブの長さの倍ほど取る
const JOB_MS = 1200;
const BLOCKED_MS = 4000;
// 空いてから知らせが届くまでの許容。以前は最初の見回りの 15 秒後だったので、その半分より短く取る
const DELIVERY_LIMIT_MS = 6000;

export default async function (t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-shell-end-held-'));
  const server = await startServer({ dataDir: scratch, env: { PLEIAD_BACKENDS: 'fake' } });
  const c = await open({ port: server.port, token: server.token, autoAllow: true });
  const endNotices = async sessionId => (await c.cmd('loadSession', { sessionId })).messages.filter(m => m.role === 'user' && String(m.text ?? '').includes('Pleiad シェルのジョブの終わり'));
  try {
    const node = JSON.stringify(process.execPath.replace(/\\/g, '/'));
    const command = `${node} -e "setTimeout(() => {}, ${JOB_MS})"`;
    const { sessionId } = await c.runTurn({ backend: 'fake', cwd: ROOT, prompt: `shell:${JSON.stringify({ name: 'start', arguments: { command } })}` });

    // ジョブが走っている間に、返らないターンで会話を塞ぐ（途中送信も受けない）
    await c.cmd('runTurn', { sessionId, prompt: 'slow' });
    for (let i = 0; i < 200 && !(await c.cmd('running')).turns?.some(x => x.sessionId === sessionId); i++) await sleep(50);
    await sleep(BLOCKED_MS);
    t.ok('塞がっている間は、ジョブが終わっても知らせは渡さない（ターンへ割り込まない）', (await endNotices(sessionId)).length === 0);

    const releasedAt = Date.now();
    await c.cmd('abort', { sessionId });
    let delivered = null;
    while (!delivered && Date.now() - releasedAt < 20_000) {
      delivered = (await endNotices(sessionId))[0] ?? null;
      if (!delivered) await sleep(100);
    }
    const latency = Date.now() - releasedAt;
    t.ok('空いたら、巡回を待たずに知らせが届く', delivered !== null && latency < DELIVERY_LIMIT_MS, `latency=${latency}ms`);
    await sleep(1500);
    t.ok('知らせは 1 回だけ', (await endNotices(sessionId)).length === 1);

    // 塞がっている間に、ジョブが複数本終わる。空いたとき、待っていた知らせが同時に起きて 1 つのターンを奪い合っても、全部が 1 回ずつ届く
    for (const count of [2, 3]) {
      const gate = path.join(scratch, `gate-${count}`).replace(/\\/g, '/');
      const waits = JSON.stringify(`const f = require('node:fs'); const timer = setInterval(() => { if (f.existsSync(${JSON.stringify(gate)})) { clearInterval(timer); } }, 50);`);
      const started = await c.runTurn({ backend: 'fake', cwd: ROOT, prompt: 'ready' });
      for (let i = 0; i < count; i++) {
        await c.runTurn({ sessionId: started.sessionId, prompt: `shell:${JSON.stringify({ name: 'start', arguments: { command: `${node} -e ${waits}` } })}` });
      }
      await c.cmd('runTurn', { sessionId: started.sessionId, prompt: 'slow' });
      for (let i = 0; i < 200 && !(await c.cmd('running')).turns?.some(x => x.sessionId === started.sessionId); i++) await sleep(50);
      await fs.writeFile(gate, 'open');
      await sleep(BLOCKED_MS);
      t.ok(`ジョブ ${count} 本: 塞がっている間は、終わっても知らせは渡さない`, (await endNotices(started.sessionId)).length === 0);
      await c.cmd('abort', { sessionId: started.sessionId });
      let got = [];
      const from = Date.now();
      while (got.length < count && Date.now() - from < 20_000) {
        got = await endNotices(started.sessionId);
        if (got.length < count) await sleep(100);
      }
      await sleep(1500);
      got = await endNotices(started.sessionId);
      t.ok(`ジョブ ${count} 本: 空けた後に、全部が 1 回ずつ届く`, got.length === count && new Set(got.map(m => m.text)).size === count, `届いた数=${got.length}`);
    }
  } finally {
    c.close();
    await server.stop();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
