// 上限で断られた bot のいるスレッドへ投稿すると、channels.post の応答はすぐ返り、bot は次の投稿でまた起きる（送信待ちに積まない）。
// 使用量の読み直し（refreshBotRouting）が遅くても、起こすのを待たせない（45 秒止まった件が戻らないための守り）。
// 本物のチャンネルのサービスに身代わりの会話・バックエンドをつなぐ（tests/unit/bot-edited-marks.mjs と同じ作り）。LLM は使わない。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { sleep } from '../lib/ws-client.mjs';
import { createChannelService } from '../../core/channels/service.mjs';
import { memoryPlaces } from '../lib/places.mjs';
import { createDispatcher } from '../../core/bots/dispatch.mjs';

export const name = 'channels-post-fast-wake';
export const title = '上限で断られた bot のいるスレッドへの投稿: channels.post はすぐ返り、bot は次の投稿でまた起きる（送信待ちに積まない）';

const until = async (fn, { ms = 5000, label = '' } = {}) => {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) { last = await fn(); if (last) return last; await sleep(20); }
  throw new Error(`timeout: ${label} ${JSON.stringify(last ?? null)?.slice(0, 400)}`);
};

export default async function (t) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'channels-post-fast-'));
  const human = { kind: 'human' };
  const BOTS = [{ id: 'b_owl', name: 'Owl', icon: '🦉', dmChannelId: null }];
  const sessions = {};
  const started = [];
  const turns = new Map();
  let d = null;
  const channels = createChannelService({
    places: memoryPlaces(),
    dir: path.join(tmp, 'channels'), listBots: async () => BOTS,
    hooks: {
      posted: (...a) => d.onPosted(...a), reacted: (...a) => d.onReacted(...a),
      stopThread: (...a) => d.stopThread(...a), botPost: (a) => d.claimPost(a),
    },
  });
  const host = {
    dataDir: tmp,
    store: { get: async (id) => structuredClone(sessions[id] ?? {}), setSessionData: async (id, f, v) => { sessions[id] = { ...sessions[id], [f]: v }; } },
    runtime: { turns }, noticeTarget: async () => null, noticeBlocked: async () => false,
    agentLocaleFor: async () => 'ja', currentLocale: () => 'ja', emitSession: () => {}, abortSessions: async () => {},
    runTurn: async (args) => {
      const turn = { info: { sessionId: args.sessionId }, agentLocale: 'ja', usage: {}, stream: {} };
      turns.set(args.sessionId, turn);
      await d.turnExtras(turn);
      started.push({ sessionId: args.sessionId, prompt: args.prompt, turn });
      return 'ok';
    },
  };
  const bots = {
    get: async ({ botId }) => BOTS.find((b) => b.id === botId) ?? null, list: async () => BOTS,
    createSession: async ({ botId, channel, threadId }) => {
      const sessionId = `s_${botId}_${threadId}`;
      sessions[sessionId] = { bot: { botId, kind: 'thread', channelId: channel.id, threadId, memRev: 0, snapshotDue: false, delivered: [], postCursor: null } };
      return { sessionId };
    },
  };
  const memory = { turnContext: async () => ({ notes: [], memRev: 0, delivered: [], snapshotDue: false }) };
  d = createDispatcher({ channels, bots, memory, host, now: () => Date.now() });
  await channels.start();
  await d.start();

  const nextStart = (n, label) => until(() => started.length > n && started[n], { label });
  const finishOk = async (run, text) => {
    d.onTurnEvent(run.turn, { type: 'text.delta', text });
    d.onTurnEvent(run.turn, { type: 'text.end' });
    turns.delete(run.sessionId);
    await d.onTurnEnd(run.turn, { outcome: 'ok' });
  };
  const refuse = async (run, resetsAt) => {
    d.onTurnEvent(run.turn, { type: 'turnResult', outcome: 'limited', error: 'Individual quota reached.' });
    await d.onTurnEnd(run.turn, { outcome: 'limited', interrupted: { reason: 'limit', resetsAt } });
    turns.delete(run.sessionId);
  };
  // 使用量の読み直しを止めておくゲート（refreshBotRouting がこれを待つ）
  const makeGate = () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    let entered = false, finished = false;
    const refreshBotRouting = async () => { entered = true; await gate; finished = true; };
    return { refreshBotRouting, release, entered: () => entered, finished: () => finished };
  };
  // 応答が返るまで待つ。返らなければ null
  const timedPost = async (args, limitMs = 1500) => {
    const t0 = Date.now();
    const res = await Promise.race([channels.post(args, human), sleep(limitMs).then(() => null)]);
    return { res, elapsed: Date.now() - t0 };
  };

  try {
    const channel = await channels.create({ name: 'dev', members: ['b_owl'] }, human);
    const root = await channels.post({ channelId: channel.id, text: '@Owl 仕様を書いて' }, human);
    const first = await nextStart(0, '最初のターン');
    await refuse(first, Date.now() + 3 * 3600_000);
    const afterRefuse = (await d.pendingPosts({ channelId: channel.id, threadId: root.id })).items;
    t.ok('前提: 上限で断られても bot は送信待ちに積まれない', afterRefuse.length === 0, JSON.stringify(afterRefuse));

    // ---- 1. 使用量の読み直しが遅くても、応答はすぐ返り、bot はまた起きる
    {
      const g = makeGate();
      host.refreshBotRouting = g.refreshBotRouting;
      host.botSlots = { next: async () => ({ target: { backend: 'fake', model: '' } }) };
      const before = started.length;
      const { res, elapsed } = await timedPost({ channelId: channel.id, threadId: root.id, text: '@Owl まだ？' });
      t.ok('断られた bot のいるスレッドへ投稿すると、応答がすぐ返る（保存した投稿が返る）', Boolean(res?.id) && elapsed < 1000, JSON.stringify({ elapsed, res }));
      await until(() => started.length > before, { label: 'bot がまた起きる' });
      const pending = (await d.pendingPosts({ channelId: channel.id, threadId: root.id })).items;
      t.ok('断られた後の投稿で bot はまた起きる（送信待ちに積まない）', started[before].prompt.includes('まだ？') && pending.length === 0, JSON.stringify({ prompt: started[before]?.prompt?.slice(0, 200), pending }));
      g.release();
      await finishOk(started[before], '起きました。');
    }

    // ---- 2. 2 回目も断られて、使える候補が無いと読めても、次の投稿は送信待ちに積まずに送る
    {
      await channels.post({ channelId: channel.id, threadId: root.id, text: '@Owl もう一度' }, human);
      const second = await nextStart(2, '2 回目のターン');
      host.botSlots = { next: async () => ({ target: null, until: null }) };
      await refuse(second, Date.now() + 3 * 3600_000);
      const g = makeGate();
      host.refreshBotRouting = g.refreshBotRouting;
      const before = started.length;
      const { res, elapsed } = await timedPost({ channelId: channel.id, threadId: root.id, text: '@Owl それで？' });
      t.ok('2 回目に断られた後も、投稿の応答はすぐ返る（保存した投稿が返る）', Boolean(res?.id) && elapsed < 1000, JSON.stringify({ elapsed, res }));
      await until(() => started.length > before, { label: '2 回目の後もまた起きる' });
      g.release();
      const pending = (await d.pendingPosts({ channelId: channel.id, threadId: root.id })).items;
      t.ok('2 回目に断られた後も、bot はまた起きて、送信待ちに積まない', started[before].prompt.includes('それで？') && pending.length === 0,
        JSON.stringify({ started: started.length - before, pending }));
    }
  } finally {
    d.stop();
    await channels.close().catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  }
}
