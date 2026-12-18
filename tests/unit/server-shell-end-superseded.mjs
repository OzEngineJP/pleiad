// pleiad_shell の長時間の知らせとジョブの終わりの知らせは、ジョブを始めた bot の会話が
// 送り直しで置き換えられていれば、古い会話ではなく supersededBy の鎖の先の今の会話へ届く。
// fake バックエンドでサーバー全体を通す（LLM は呼ばない）。FAKE_REWIND=reject で会話を巻き戻せない形にし、
// channels.resend が古い会話をスレッドから外して次の会話へつなぐ道を使う。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { readSessions } from '../lib/data-store.mjs';

export const name = 'server-shell-end-superseded';
export const title = 'pleiad_shell の長時間・終わりの知らせ: 置き換えられた bot の会話では今の会話へ届く';

const until = async (fn, { ms = 20_000, label = '' } = {}) => {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) { last = await fn(); if (last) return last; await sleep(60); }
  throw new Error(`timeout: ${label} ${JSON.stringify(last ?? null)?.slice(0, 600)}`);
};

export default async function (t) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'shell-end-superseded-'));
  let server = null, c = null;
  try {
    const dataDir = path.join(tmp, 'data');
    server = await startServer({
      env: { PLEIAD_BACKENDS: 'fake', PLEIAD_SESSION_COMMAND_MINUTES: '0.2' },
      dataDir, timeoutMs: 60_000,
    });
    c = await open({ port: server.port, token: server.token, autoAllow: true });
    const call = (op, args) => c.cmd('invoke', { op, args });
    await call('settings.set', { key: 'botEnabled', value: true });
    const owl = await call('bots.create', { name: 'Owl', icon: '🦉', backend: 'fake' });
    const lynx = await call('bots.create', { name: 'Lynx', icon: '🐱', backend: 'fake' });
    const dev = await call('channels.create', { name: 'dev', members: [owl.id, lynx.id] });
    const read = () => call('channels.read', { channelId: dev.id, threadId: root.id, limit: 100 });
    const done = async (bot) => (await read()).posts.filter((p) => p.turn?.botId === bot.id && p.state === 'done');
    const idle = () => until(async () => { const th = (await read()).threads[0]; return th?.state === 'idle' ? th : null; }, { label: 'idle' });
    const messages = async (sessionId) => (await c.cmd('loadSession', { sessionId })).messages;
    const notices = async (sessionId, mark) => (await messages(sessionId)).filter((m) => m.role === 'user' && String(m.text ?? m.body ?? '').includes(mark));

    const root = await call('channels.post', { channelId: dev.id, text: '@Owl echo:A' });
    await until(async () => (await done(owl)).length === 1, { label: 'A の返事' });
    await idle();
    const h = await call('channels.post', { channelId: dev.id, threadId: root.id, text: 'echo:X' });
    await until(async () => (await done(owl)).length === 2, { label: 'X の返事' });
    await idle();

    // H より後に始まった Lynx の会話で、終わりを制御できる長いジョブを始める。
    // H を送り直すと Lynx は巻き戻す対象が無くスレッドから外れる（巻き戻しに失敗して外れる道と同じ置き換え）
    const gate = path.join(tmp, 'gate').replace(/\\/g, '/');
    const node = JSON.stringify(process.execPath.replace(/\\/g, '/'));
    const code = JSON.stringify(`const f = require('node:fs'); const timer = setInterval(() => { if (f.existsSync(${JSON.stringify(gate)})) { clearInterval(timer); } }, 50);`);
    const command = `${node} -e ${code}`;
    const shell = `shell:${JSON.stringify({ name: 'start', arguments: { command } })}`;
    await call('channels.post', { channelId: dev.id, threadId: root.id, text: `@Lynx ${shell}` });
    await until(async () => (await done(lynx)).length === 1, { label: 'ジョブを始めた返事' });
    const before = await idle();
    const oldSession = before.sessions[lynx.id];
    t.ok('前提: ジョブを始めた会話がある', Boolean(oldSession));

    // 古い会話はスレッドから外れ、送り直した別の本文で新しい会話ができる
    await call('channels.resend', { channelId: dev.id, postId: h.id, text: '@Lynx echo:replacement', clientId: 'resend-shell-1' });
    await until(async () => {
      if ((await done(lynx)).some((p) => p.text === 'replacement')) return true;
      const view = await read();
      return { posts: view.posts.map((p) => [p.id, p.text, p.state, p.author?.kind]), thread: view.threads[0] ? { state: view.threads[0].state, sessions: view.threads[0].sessions, predecessors: view.threads[0].sessionPredecessors } : null, tail: server.tail(20) };
    }, { label: '新しい会話の返事' });
    const after = await idle();
    const currentSession = after.sessions[lynx.id];
    t.ok('送り直しで新しい会話に置き換わり、supersededBy の鎖がつながる',
      Boolean(currentSession) && currentSession !== oldSession && readSessions(dataDir)[oldSession]?.bot?.supersededBy === currentSession,
      JSON.stringify({ oldSession, currentSession, old: readSessions(dataDir)[oldSession]?.bot }));

    // 長時間の知らせは今の会話へ届く（古い会話へは始めない）
    const longNotice = await until(async () => (await notices(currentSession, 'コマンド長時間通知'))[0] ?? null, { label: '長時間の知らせ' });
    t.ok('長時間の知らせは今の会話へ届く', Boolean(longNotice), JSON.stringify(longNotice).slice(0, 400));
    t.ok('長時間の知らせは古い会話へ届かない', (await notices(oldSession, 'コマンド長時間通知')).length === 0);

    // ジョブを終わらせると、終わりの知らせも今の会話へ届く
    await fs.writeFile(gate, 'open');
    const endNotice = await until(async () => (await notices(currentSession, 'シェルのジョブの終わり'))[0] ?? null, { label: '終わりの知らせ' });
    t.ok('ジョブの終わりの知らせは今の会話へ届く', Boolean(endNotice), JSON.stringify(endNotice).slice(0, 400));
    t.ok('ジョブの終わりの知らせは古い会話へ届かない', (await notices(oldSession, 'シェルのジョブの終わり')).length === 0);
    t.ok('サーバーのログに例外が出ていない', !/Unhandled|TypeError|ReferenceError/.test(server.tail(80)), server.tail(30));
  } finally {
    c?.close();
    await server?.stop().catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}
