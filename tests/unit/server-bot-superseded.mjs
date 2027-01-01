// 長い引き継ぎを残したまま再起動し、委譲の台帳と受け取った会話の両方を確かめる。
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { readSessions, writeSessions, readAgentTasks, writeAgentTasks } from '../lib/data-store.mjs';

export const name = 'server-bot-superseded';
export const title = '会話が何度替わっても、手元と別の PC の子の知らせは今の会話で一度だけ受け取る';

export default async function (t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bot-handoff-'));
  const start = () => startServer({ dataDir, env: { PLEIAD_BACKENDS: 'fake' } });
  let server, c;
  try {
    server = await start();
    c = await open({ port: server.port, token: server.token, autoAllow: true });
    const call = (op, args) => c.cmd('invoke', { op, args });
    await call('settings.set', { key: 'botEnabled', value: true });
    const bot = await call('bots.create', { name: 'Owl', icon: '🦉', backend: 'fake' });
    const from = c.mark();
    await call('channels.post', { channelId: bot.dmChannelId, text: 'echo:start' });
    const { sessionId: current } = await c.waitFor(e => e.type === 'turnEnd', { from, ms: 30_000 });
    c.close();
    await server.stop();

    // 止まっている間に終わった子の通知が未送信のまま、同じスレッドで会話が 40 回替わった状態。
    const sessions = readSessions(dataDir);
    const chain = [...Array.from({ length: 40 }, () => randomUUID()), current];
    const entry = sessions[current];
    for (const [i, id] of chain.slice(0, -1).entries()) {
      sessions[id] = { ...entry, bot: { ...entry.bot, supersededBy: chain[i + 1] } };
    }
    writeSessions(dataDir, sessions);
    const rows = ['手元で完了', '別の端末で上限'].map((title, i) => ({
      taskId: `pleiad-task-${randomUUID()}`, parentSessionId: chain[0], title, backend: 'fake',
      createdAt: Date.now(), updatedAt: Date.now(), notification: 'pending', instructions: [], queue: [],
      ...(i ? { manager: 'remote', host: { hostId: 'remote', name: 'remote' }, status: 'failed', error: 'limit' }
        : { status: 'completed', result: 'done' }),
    }));
    const sentBefore = { ...rows[0], taskId: `pleiad-task-${randomUUID()}`, title: '以前に受領', notification: 'sent' };
    writeAgentTasks(dataDir, Object.fromEntries([...rows, sentBefore].map(row => [row.taskId, row])));
    server = await start();
    c = await open({ port: server.port, token: server.token, autoAllow: true });
    const sent = () => {
      const saved = readAgentTasks(dataDir);
      return rows.every(row => saved[row.taskId]?.notification === 'sent');
    };
    for (const end = Date.now() + 20_000; !sent() && Date.now() < end;) await sleep(100);
    t.ok('両方の子が台帳で送信済みになる', sent());
    const saved = readSessions(dataDir);
    for (const { title, taskId } of rows) {
      const received = chain.flatMap((id, i) => saved[id]?.taskNoticeReceipts?.[taskId]?.state === 'received' ? [i] : []);
      t.ok(`${title}の受領記録は今の会話だけに残る`, received.join() === '40', JSON.stringify(received));
    }
    const { messages } = await c.cmd('loadSession', { sessionId: current });
    t.ok('更新前に送信済みの通知は再送しない', !messages.some(m => m.text?.includes(sentBefore.title))
      && !saved[current].taskNoticeReceipts?.[sentBefore.taskId]);
    for (const { title } of rows) {
      const inputs = messages.filter(m => m.role === 'user' && m.text?.includes(title));
      t.ok(`${title}の知らせが今の会話に一度だけ届く`, inputs.length === 1, String(inputs.length));
    }
  } finally {
    c?.close();
    await server?.stop();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
}
