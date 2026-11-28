import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRegistry } from '../../core/ops/registry.mjs';
import { conversationOps } from '../../core/ops/conversations.mjs';
import { createBotService } from '../../core/bots/service.mjs';
import { startServer, ROOT } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';

export const name = 'sessions-send-bot';
export const title = 'bot の代理送信: 送信スイッチ・共通の歯止め・履歴の名前とアイコン';
const ASK = { scope: 'workspace', autonomy: 'ask', label: 'ask' };
const FULL = { scope: 'full', autonomy: 'never', label: 'full' };
const HUMAN = { kind: 'human' };

export default async function (t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-send-bot-'));
  const rows = Object.fromEntries(['bot-send-sender', 'target', 'strong', 'parent', 'child', 'plain'].map((id) => [id, { id, title: `Title ${id}`, backend: 'fake' }]));
  rows['bot-send-sender'].delegation = { parentSessionId: 'parent' };
  rows.child.delegation = { parentSessionId: 'bot-send-sender' };
  const modes = { 'bot-send-sender': ASK, strong: FULL };
  const host = { store: { getAll: async () => rows, get: async (id) => rows[id] }, getBackend: () => ({ modes: () => ({ default: ASK }) }) };
  const bots = createBotService({ dataDir, host });
  await bots.start();
  const bot = await bots.create({ name: 'Owl', icon: '🦉', backend: 'fake' }, HUMAN);
  const binding = { botId: bot.id, kind: 'dm' };
  const registry = createRegistry({ ops: conversationOps });
  const sent = [], refused = [], order = [];
  let approval;
  let relayHops = 0;
  const deps = {
    locale: 'ja', modeOf: async (id) => modes[id] ?? ASK,
    sessions: { get: async (id) => rows[id] ? { row: rows[id] } : null },
    botOfSession: async (id) => id === 'bot-send-sender' ? binding : null,
    bots,
    conversations: {
      modesOf: async (id) => { order.push('mode'); return [modes[id] ?? ASK]; }, relayHops: () => relayHops,
      refused: async (r) => refused.push(r),
      send: async (args) => { sent.push(args); return { id: `msg-${sent.length}`, status: 'queued' }; },
    },
    approve: async (card) => { approval = card; return { pending: true, requestId: 'approval' }; },
  };
  const actor = { by: 'agent', via: 'mcp', sessionId: 'bot-send-sender' };
  const send = (id, extra = {}) => registry.invoke(actor, 'sessions.send', { sessionId: id, text: 'hello' }, { ...deps, ...extra });
  const update = (patch) => bots.update({ botId: bot.id, ...patch }, HUMAN);
  try {
    const delivered = await send('target');
    t.ok('ON なら事前に共有していない別の会話に送れる', delivered.ok && !delivered.pending, JSON.stringify(delivered));
    t.ok('既存の sentBy に bot の名前・アイコンを載せる', sent[0]?.sentBy.name === 'Owl' && sent[0].sentBy.icon === '🦉' && sent[0].sentBy.botId === bot.id && sent[0].sentBy.hops === 1);
    await update({ sendToOthers: false });
    t.ok('OFF なら送れず、拒否の理由を変更記録へ渡す', (await send('target')).code === 'BOT_SEND_DISABLED' && refused.at(-1)?.code === 'BOT_SEND_DISABLED');
    t.ok('共通の検査は bot の検査より先（自身への送信）', (await send('bot-send-sender')).code === 'SEND_SELF');
    const wrapped = { ...bots, get: async (args) => { order.push('bot'); return bots.get(args); } };
    order.length = 0;
    await send('strong', { bots: wrapped });
    t.ok('強さの比較のあとで bot の設定を調べる', order[0] === 'mode' && order[1] === 'bot', JSON.stringify(order));
    await update({ sendToOthers: true });
    const before = sent.length;
    const strong = await send('strong');
    t.ok('強い宛先は既存の承認カードへ進み、許可前には送らない', strong.pending && approval?.op === 'sessions.send' && sent.length === before, JSON.stringify(strong));
    await approval.proceed();
    t.ok('許可すれば強い宛先へ送れる', sent.length === before + 1);
    await send('strong');
    await update({ sendToOthers: false });
    const off = await approval.proceed();
    t.ok('承認待ちに OFF にしたら送信直前の検査で止まる', off.code === 'BOT_SEND_DISABLED' && sent.length === before + 1, JSON.stringify(off));
    await update({ sendToOthers: true });
    t.ok('ON でも自分自身への送信は断る', (await send(actor.sessionId)).code === 'SEND_SELF');
    t.ok('委譲した子への送信は断る', (await send('child')).code === 'SEND_TO_CHILD');
    t.ok('委譲元の親への送信は断る', (await send('parent')).code === 'SEND_TO_PARENT');
    relayHops = 2;
    t.ok('連鎖の 3 回目は送れる', (await send('target')).ok && sent.at(-1).sentBy.hops === 3);
    relayHops = 3;
    t.ok('連鎖の 4 回目は断る', (await send('target')).code === 'RELAY_LIMIT');
    relayHops = 0;
    for (let count = sent.length; count < 20; count++) await send('target');
    t.ok('10 分以内の 20 件目までは送れる', sent.length === 20);
    t.ok('10 分以内の 21 件目は断る', (await send('target')).code === 'SEND_RATE' && sent.length === 20);
    t.ok('bot ではない会話の送信は制限しない', (await registry.invoke({ ...actor, sessionId: 'plain' }, 'sessions.send', { sessionId: 'target', text: 'hi' }, deps)).ok);
  } finally {
    bots.stop();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
  await integration(t);
}

async function integration(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-send-bot-server-'));
  const server = await startServer({ dataDir, env: { AGENT_HOST_BACKENDS: 'fake' } });
  const c = await open({ port: server.port, token: server.token });
  try {
    const invoke = async (op, args) => c.cmd('invoke', { op, args });
    const target = await c.runTurn({ prompt: 'echo:target', cwd: ROOT, backend: 'fake', mode: 'default' });
    await invoke('settings.set', { key: 'botEnabled', value: true });
    const made = await invoke('bots.create', { name: 'Owl', icon: '🦉', backend: 'fake' });
    const bot = made;
    const from = c.mark();
    await invoke('channels.post', { channelId: bot.dmChannelId, text: 'control-info' });
    await c.waitFor((e) => e.type === 'turnEnd' && e.sessionId !== target.sessionId, { from, ms: 30_000 });
    const current = await invoke('bots.get', { botId: bot.id });
    const loaded = await c.cmd('loadSession', { sessionId: current.dmSessionId });
    const token = JSON.parse(loaded.messages.at(-1).text).token;
    const sendMark = c.mark();
    const res = await fetch(`http://127.0.0.1:${server.port}/api/ops/sessions.send`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: target.sessionId, text: 'echo:from owl' }) });
    const sent = await res.json();
    t.ok('実サーバー: bot は ON なら人が示していない宛先へ送れる', sent.ok && !sent.pending, JSON.stringify(sent));
    await c.waitFor((e) => e.type === 'turnEnd' && e.sessionId === target.sessionId, { from: sendMark, ms: 30_000 });
    const live = c.events.slice(sendMark).find((e) => e.type === 'userMessage' && e.sessionId === target.sessionId);
    const history = (await c.cmd('loadSession', { sessionId: target.sessionId })).messages.find((m) => m.text === 'echo:from owl');
    t.ok('実サーバー: 流れと読み直した履歴の両方に bot の名前・アイコンが残る', live?.sentBy?.name === 'Owl' && live.sentBy.icon === '🦉' && history?.sentBy?.name === 'Owl' && history.sentBy.icon === '🦉');
    await invoke('bots.update', { botId: bot.id, sendToOthers: false });
    const off = await fetch(`http://127.0.0.1:${server.port}/api/ops/sessions.send`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: target.sessionId, text: 'echo:off' }) });
    t.ok('実サーバー: OFF は HTTP 403 と BOT_SEND_DISABLED', off.status === 403 && (await off.json()).code === 'BOT_SEND_DISABLED');
  } finally {
    c.close(); await server.stop(); await fs.rm(dataDir, { recursive: true, force: true });
  }
}
