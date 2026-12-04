// 使用量の上限で休んでいる bot の会話へは、ply_shell のジョブの終わりの知らせでターンを始めない。
// 始めると上限の 1 文で終わり、知らせを渡したことになってしまう（Issue #329）。休みが明けたら届ける（時間では諦めない）。
// 実サーバーで、bot の DM の会話にジョブを置き、上限（fake の LIMIT_TURN）で休ませてから、ジョブを終わらせる。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';

export const name = 'server-shell-end-resting';
export const title = '休憩中の bot の会話へは、ジョブの終わりの知らせでターンを始めず、休みが明けたら渡す（Issue #329）';

// 休みの長さ。ジョブが終わってから「届かない」を見る時間（HOLD_MS）より長く取る
const REST_MS = 9000;
const HOLD_MS = 2500;
const AFTER_MS = 8000;

export default async function (t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-shell-end-resting-'));
  const server = await startServer({ dataDir: scratch, env: { AGENT_HOST_BACKENDS: 'fake' } });
  const c = await open({ port: server.port, token: server.token, autoAllow: true });
  const invoke = (op, args) => c.cmd('invoke', { op, args });
  const endNotices = async sessionId => (await c.cmd('loadSession', { sessionId })).messages.filter(m => m.role === 'user' && String(m.text ?? '').includes('Pleiad シェルのジョブの終わり'));
  const node = JSON.stringify(process.execPath.replace(/\\/g, '/'));
  try {
    await invoke('settings.set', { key: 'botEnabled', value: true });
    const made = await invoke('bots.create', { name: 'Owl', icon: '🦉', backend: 'fake' });
    const from = c.mark();
    await invoke('channels.post', { channelId: made.dmChannelId, text: 'control-info' });
    await c.waitFor((e) => e.type === 'turnEnd', { from, ms: 30_000 });
    const bot = await invoke('bots.get', { botId: made.id });
    const sessionId = bot.dmSessionId;
    const restingUntil = async () => (await invoke('bots.get', { botId: made.id })).restingUntil ?? null;

    // bot の会話にジョブを置く（ゲートのファイルができたら終わる）
    const gate = path.join(scratch, 'gate').replace(/\\/g, '/');
    const code = JSON.stringify(`const f = require('node:fs'); const timer = setInterval(() => { if (f.existsSync(${JSON.stringify(gate)})) { clearInterval(timer); } }, 50);`);
    await sleep(1000);
    await c.runTurn({ sessionId, prompt: `shell:${JSON.stringify({ name: 'start', arguments: { command: `${node} -e ${code}` } })}` });

    // 上限で休ませる
    const limitFrom = c.mark();
    await invoke('channels.post', { channelId: made.dmChannelId, text: `LIMIT_TURN:${Date.now() + REST_MS}` });
    await c.waitFor((e) => e.type === 'turnEnd', { from: limitFrom, ms: 30_000 });
    for (let i = 0; i < 100 && !(await restingUntil()); i++) await sleep(50);
    t.ok('前提: bot は上限で休んでいる', Boolean(await restingUntil()));
    const before = (await endNotices(sessionId)).length;

    await fs.writeFile(gate, 'open');
    await sleep(HOLD_MS);
    t.ok('休んでいる間は、ジョブが終わってもターンを始めず、知らせを渡さない', (await endNotices(sessionId)).length === before, `知らせ=${(await endNotices(sessionId)).length}`);

    for (let i = 0; i < AFTER_MS / 100 && (await endNotices(sessionId)).length === before; i++) await sleep(100);
    t.ok('休みが明けたら、時間で諦めず知らせが届く', (await endNotices(sessionId)).length === before + 1 && !(await restingUntil()), `知らせ=${(await endNotices(sessionId)).length} 休み=${await restingUntil()}`);
  } finally {
    c.close();
    await server.stop();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
