import path from 'node:path';
import { rm } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { startMultiHostScreenFixture } from '../lib/multi-host-screen.mjs';
import { carryHistory, carryHosts } from '../../web/channels/carry.mjs';
import { unshared } from '../../web/channels/start-host.mjs';
import { chatHistory } from '../../core/host-carry.mjs';

export const name = 'host-carry';
export const title = '別ホストで会話を開始する。引き継ぎ、再試行、共有範囲';
export default async function (t) {
  const text = '引き継ぎ\n'.repeat(30000);
  const f = await startMultiHostScreenFixture({ remoteOptions: [{ conversations: [{ id: 'long', title: 'long', text }] }] });
  try {
    const invoke = (h, op, args) => h.client.cmd('invoke', { op, args });
    const copy = (args, key) => carryHistory(invoke, f.remote, f.local, { workspaceId: null, ...args }, key, () => {});
    const read = (h, sessionId) => invoke(h, 'sessions.carry', { workspaceId: null, sessionId, requestId: crypto.randomUUID(), offset: 0 });
    const before = await read(f.remote, 'long');
    const key = crypto.randomUUID();
    const ids = async () => (await invoke(f.local, 'sessions.list', {})).map(row => row.id);
    const original = await ids();
    await invoke(f.local, 'sessions.carry', { requestId: key, workspaceId: null, offset: 0, ...before });
    assert.deepEqual(await ids(), original);
    const made = await copy({ sessionId: 'long' }, key);
    assert.deepEqual(await copy({ sessionId: 'long' }, key), made);
    assert.equal((await ids()).filter(id => !original.includes(id)).length, 1);
    assert.deepEqual(await read(f.remote, 'long'), before);
    assert.deepEqual(await read(f.local, made.sessionId), before);
    t.ok('大きな会話を一度だけ写し、元を残す', !before.last && made.sessionId !== 'long');
    await assert.rejects(invoke(f.local, 'sessions.carry', { requestId: crypto.randomUUID(), workspaceId: null, offset: 0,
      chunk: JSON.stringify({ workspaceId: 'team', title: '', messages: [{ role: 'user', text: 'private' }] }), last: true }));
    await assert.rejects(copy({ sessionId: 'long', workspaceId: 'team' }, crypto.randomUUID()));
    const host = { hostStateOf: id => id === 'off' ? 'offline' : 'ready', ownHostId: () => 'home', remoteHosts: () => ({ off: { online: false }, other: { online: true } }),
      plusHosts: () => [{ id: 'other', mine: false }] };
    assert.deepEqual(carryHosts(host, null, 'home').map(h => [h.id, h.available]), [['off', false]]);
    assert.deepEqual(carryHosts(host, null, 'off'), []);
    host.workspace = () => ({ id: 'team', hosts: ['shared', 'cloud', 'private'].map(id => ({ id, workspaces: [{ tenantId: 'team', shared: id !== 'private' }] })) });
    assert.deepEqual(carryHosts(host, {}, 'shared').map(h => h.id), ['cloud']);
    t.ok('共有解除とオフラインを区別する', !!unshared(host, 'private') && !unshared(host, 'shared'));
    assert.deepEqual(chatHistory([{ role: 'user', text: 'a', sent: 'path', thinking: 'hidden', attachments: [1] }]), [{ role: 'user', text: 'a', at: undefined }]);
    const call = (op, args) => invoke(f.local, op, args);
    const bot = await call('bots.create', { name: 'Owl', icon: '🦉', backend: 'fake' });
    const { id } = await call('channels.create', { name: 'dev', members: [bot.id] });
    // 同じ定義が両方のホストに届いた状態にする。投稿と会話はホストごとに別。
    const { DatabaseSync, backup } = await import('node:sqlite');
    f.remote.client.close();
    await f.remote.server.stop();
    const offline = carryHosts({ ownHostId: () => f.local.hostId, remoteHosts: () => ({ [f.remote.hostId]: { online: false } }) }, null, f.local.hostId);
    t.ok('停止先は選べない', offline.length === 1 && !offline[0].available);
    const target = path.join(f.remote.dataDir, 'place.db');
    await rm(target);
    const db = new DatabaseSync(path.join(f.local.dataDir, 'place.db'), { readOnly: true });
    try { await backup(db, target); } finally { db.close(); }
    await f.remote.restart();
    await invoke(f.remote, 'bots.update', { botId: bot.id, folders: [{ path: f.remote.cwd, access: 'rw' }] });
    for (const channelId of [id, bot.dmChannelId]) {
      const root = await call('channels.post', { channelId, text: '@Owl echo:A' });
      const thread = (threadId, at = f.local) => invoke(at, 'channels.read', { channelId, threadId });
      for (let i = 0; i < 160; i++) {
        if ((await thread(root.id)).posts.some(p => p.state === 'done')) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      const { threadId } = await carryHistory(invoke, f.local, f.remote, { workspaceId: null, channelId, threadId: root.id }, crypto.randomUUID(), () => {});
      const newThread = await thread(threadId, f.remote);
      const content = p => [p.text, p.at];
      assert.deepEqual(newThread.posts.map(content), (await thread(root.id)).posts.map(content));
      assert.equal(newThread.posts[0].carriedBy, undefined);
      await invoke(f.remote, 'channels.post', { channelId, threadId, text: 'echo:B' });
      for (let i = 0; i < 150; i++) {
        if ((await thread(threadId, f.remote)).posts.some(p => p.turn?.botId === bot.id && p.state === 'done')) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      assert.ok((await thread(threadId, f.remote)).posts.some(p => p.turn?.botId === bot.id && p.state === 'done'));
      assert.equal((await thread(root.id)).posts.length, newThread.posts.length);
      t.ok('同じ bot が新しい会話で続ける', threadId !== root.id && !!newThread.threads[0].sessions[bot.id]);
    }
  } finally { await f.close(); }
}
