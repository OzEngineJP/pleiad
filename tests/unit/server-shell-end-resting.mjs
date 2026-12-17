// 使用量の上限で断られた bot は休まない（応急の直し 2026-12-17。従量課金で CLI が動けることがあるので、Pleiad が手前で止めない）。
// 実サーバーで、bot の DM の会話にジョブを置き、上限（fake の LIMIT_TURN）で断らせてから、
// 断られた知らせが出ること・休憩中にならないこと・次の投稿でまた送ること・ジョブの終わりの知らせが休みを待たずに届くことを見る。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';

export const name = 'server-shell-end-resting';
export const title = '上限で断られた bot は休まない: 断られた知らせ・次の投稿でまた送る・ジョブの終わりの知らせはすぐ届く';

// 断られたターンが告げる解除の時刻（遠い先）。休むならこの時刻まで届かない
const RESET_MS = 3600_000;
const AFTER_MS = 8000;

export default async function (t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-shell-end-resting-'));
  const server = await startServer({ dataDir: scratch, env: { PLEIAD_BACKENDS: 'fake' } });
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
    const refusedNotices = async () => (await invoke('channels.read', { channelId: made.dmChannelId })).posts
      .filter((p) => p.author?.kind === 'system' && String(p.text ?? '').includes('使用量の上限で断られました'));

    // bot の会話にジョブを置く（ゲートのファイルができたら終わる）
    const gate = path.join(scratch, 'gate').replace(/\\/g, '/');
    const code = JSON.stringify(`const f = require('node:fs'); const timer = setInterval(() => { if (f.existsSync(${JSON.stringify(gate)})) { clearInterval(timer); } }, 50);`);
    await sleep(1000);
    await c.runTurn({ sessionId, prompt: `shell:${JSON.stringify({ name: 'start', arguments: { command: `${node} -e ${code}` } })}` });

    // 上限で断らせる
    const limitFrom = c.mark();
    await invoke('channels.post', { channelId: made.dmChannelId, text: `LIMIT_TURN:${Date.now() + RESET_MS}` });
    await c.waitFor((e) => e.type === 'turnEnd', { from: limitFrom, ms: 30_000 });
    for (let i = 0; i < 100 && !(await refusedNotices()).length; i++) await sleep(50);
    const notices = await refusedNotices();
    t.ok('上限で断られたら「使用量の上限で断られました（解除の目安）」を 1 回出し、休憩中にしない',
      notices.length === 1 && notices[0].text.includes('解除の目安') && !(await restingUntil()), JSON.stringify([notices.map((p) => p.text), await restingUntil()]));

    // 一度断られても、次の投稿は休まずにまた送る（ターンが始まる）
    const againFrom = c.mark();
    await invoke('channels.post', { channelId: made.dmChannelId, text: 'control-info' });
    const again = await c.waitFor((e) => e.type === 'turnEnd' && e.sessionId === sessionId, { from: againFrom, ms: 30_000 }).catch(() => null);
    t.ok('一度断られても、次の投稿で休まずにまた送る（ターンが始まる）', Boolean(again) && !(await restingUntil()));

    const before = (await endNotices(sessionId)).length;
    await fs.writeFile(gate, 'open');
    for (let i = 0; i < AFTER_MS / 100 && (await endNotices(sessionId)).length === before; i++) await sleep(100);
    t.ok('ジョブの終わりの知らせは、解除の時刻を待たずに届く', (await endNotices(sessionId)).length === before + 1 && !(await restingUntil()),
      `知らせ=${(await endNotices(sessionId)).length} 休み=${await restingUntil()}`);
  } finally {
    c.close();
    await server.stop();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
