// 既読の元を 1 つに（サーバー越しに、fake バックエンド）: 通知を既読にすると指す先（チャットの会話・スレッド）も既読になる・
// 「すべて既読」で、通知の行の無い未読（通知を切ったチャンネルのスレッド）も含め、チャットの一覧・チャンネル・スレッドの印が消える・
// スレッドを開くと、そのスレッドを指す通知が既読になる。前の版（notifications.markRead が行だけを既読にした）に戻すと落ちる。LLM もネットワークも使わない。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { createFakeGates } from '../lib/fake-gate.mjs';

export const name = 'read-marks-server';
export const title = '既読の元を 1 つに: 通知の既読 → 会話・スレッド・すべて既読でチャット・チャンネル・スレッドの印が消える・スレッドを開くと通知も既読';

const until = async (fn, { ms = 20_000, label = '' } = {}) => {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) { last = await fn(); if (last) return last; await sleep(40); }
  throw new Error(`timeout: ${label} ${JSON.stringify(last ?? null)?.slice(0, 600)}`);
};

export default async function (t) {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'read-marks-server-')));
  let server, host;
  try {
    const gates = await createFakeGates(tmp);
    server = await startServer({ env: { PLEIAD_BACKENDS: 'fake', PLEIAD_NOTIFY_MIN_TURN_MS: '0', ...gates.env }, dataDir: path.join(tmp, 'data'), timeoutMs: 60_000 });
    host = await open({ port: server.port, token: server.token });
    const call = (op, args) => host.cmd('invoke', { op, args });
    const run = (prompt, sessionId = null) => host.runTurn({ prompt, sessionId, cwd: ROOT, backend: 'fake', mode: 'default' }, { ms: 30_000 });
    const list = (args) => call('notifications.list', { limit: 100, ...args });
    const sessionRow = async (id) => (await host.cmd('listSessions')).find((s) => s.id === id);
    const chatUnread = (s) => !!s?.completedAt && (s.readAt ?? 0) < s.completedAt;
    const threadsOf = async (channelId) => (await call('channels.threads', { channelId, perChannel: 50 })).threads;
    const channelRow = async (channelId) => {
      const res = await call('channels.list', {});
      return (Array.isArray(res) ? res : res.channels).find((c) => c.id === channelId);
    };

    // ---- 通知（ids）を既読にすると、チャットの会話も既読
    const chatA = await run('echo:一つ目');
    const rowA = await until(async () => (await list()).items.find((x) => x.kind === 'done' && x.target.sessionId === chatA.sessionId && x.unread), { label: '会話の完了の行' });
    t.ok('（前提）チャットの会話は未読（完了 > 既読）', chatUnread(await sessionRow(chatA.sessionId)), JSON.stringify(await sessionRow(chatA.sessionId)));
    await call('notifications.markRead', { ids: [rowA.id] });
    t.ok('通知を 1 件既読にすると、指すチャットの会話の未読の印も消える', !chatUnread(await sessionRow(chatA.sessionId)), JSON.stringify(await sessionRow(chatA.sessionId)));

    // ---- bot のチャンネル: スレッドの完了の行。通知（ids）を既読にするとスレッドも既読
    await call('settings.set', { key: 'botEnabled', value: true });
    const owl = await call('bots.create', { name: 'Owl', icon: '🦉', backend: 'fake' });
    const dev = await call('channels.create', { name: 'dev', members: [owl.id] });
    const rootB = await call('channels.post', { channelId: dev.id, text: '@Owl echo:返事をください' });
    const rowB = await until(async () => (await list()).items.find((x) => x.kind === 'done' && x.target.threadId === rootB.id && x.unread), { label: 'スレッドの完了の行' });
    t.ok('（前提）返事の来たスレッドは未読', (await threadsOf(dev.id)).find((x) => x.threadId === rootB.id)?.unread === true);
    await call('notifications.markRead', { ids: [rowB.id] });
    t.ok('スレッドの通知を既読にすると、そのスレッドの未読の印も消える（スレッドの一覧・チャンネルの数）',
      (await threadsOf(dev.id)).find((x) => x.threadId === rootB.id)?.unread === false && (await channelRow(dev.id)).unread === 0,
      JSON.stringify([(await threadsOf(dev.id)).find((x) => x.threadId === rootB.id), await channelRow(dev.id)]));

    // ---- 未読を作る: チャット・スレッド（行あり）・通知を切ったチャンネルのスレッド（行なし）
    const chatC = await run('echo:二つ目');
    await until(async () => (await list()).items.find((x) => x.target.sessionId === chatC.sessionId && x.unread), { label: '2 つ目の会話の行' });
    const rootD = await call('channels.post', { channelId: dev.id, text: '@Owl echo:もう一つ' });
    await until(async () => (await list()).items.find((x) => x.target.threadId === rootD.id && x.unread), { label: '2 つ目のスレッドの行' });
    const hush = await call('channels.create', { name: 'hush', members: [owl.id] });
    await call('channels.update', { channelId: hush.id, notify: false });
    const rootE = await call('channels.post', { channelId: hush.id, text: '@Owl echo:静かに' });
    await until(async () => (await threadsOf(hush.id)).find((x) => x.threadId === rootE.id && x.unread && x.state !== 'working'), { label: '通知を切ったスレッドの未読' });
    t.ok('（前提）通知を切ったチャンネルのスレッドは、行が無いまま未読', !(await list()).items.some((x) => x.target.channelId === hush.id) && (await channelRow(hush.id)).unread > 0);

    // ---- すべて既読
    await call('notifications.markRead', { all: true });
    t.ok('すべて既読で通知の未読は 0', (await call('notifications.count', {})).unread === 0);
    t.ok('すべて既読でチャットの一覧の未読の印が消える', !chatUnread(await sessionRow(chatC.sessionId)), JSON.stringify(await sessionRow(chatC.sessionId)));
    const devThreads = await threadsOf(dev.id), hushThreads = await threadsOf(hush.id);
    t.ok('すべて既読でスレッドの一覧の未読の印が消える（通知を切ったチャンネルも）', ![...devThreads, ...hushThreads].some((x) => x.unread), JSON.stringify([...devThreads, ...hushThreads].map((x) => [x.threadId, x.unread])));
    const devRow = await channelRow(dev.id), hushRow = await channelRow(hush.id);
    t.ok('すべて既読でチャンネルの一覧の未読・@ の印が消える', devRow.unread === 0 && devRow.mentions === 0 && hushRow.unread === 0 && hushRow.mentions === 0, JSON.stringify([devRow, hushRow]));

    // ---- スレッドを開く（画面の channels.markRead）と、そのスレッドの通知も既読
    const rootF = await call('channels.post', { channelId: dev.id, text: '@Owl echo:開いて読む' });
    const rowF = await until(async () => (await list()).items.find((x) => x.target.threadId === rootF.id && x.unread), { label: '3 つ目のスレッドの行' });
    const shown = (await call('channels.read', { channelId: dev.id, threadId: rootF.id })).posts.reduce((m, p) => Math.max(m, p.completedAt ?? 0, p.at), 0);
    await call('channels.markRead', { channelId: dev.id, threadId: rootF.id, at: shown });
    t.ok('スレッドを開いて読むと、そのスレッドを指す通知も既読になる', (await until(async () => (await list()).items.find((x) => x.id === rowF.id && !x.unread), { label: '開いた既読' })) !== null);
  } finally {
    host?.close();
    await server?.stop().catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}
