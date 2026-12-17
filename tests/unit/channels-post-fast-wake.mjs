// 休憩中の bot のいるスレッドへ投稿すると、起こすかどうかの判断（使用量の読み直し）が遅くても、channels.post の応答はすぐ返る。
// 判断は後ろで続き、使える候補があれば bot は起き、無ければ休憩のまま送信待ちに積まれる。
// 本物のチャンネルのサービスに身代わりの会話・バックエンドをつなぐ（tests/unit/bot-edited-marks.mjs と同じ作り）。LLM は使わない。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { sleep } from '../lib/ws-client.mjs';
import { createChannelService } from '../../core/channels/service.mjs';
import { createDispatcher } from '../../core/bots/dispatch.mjs';

export const name = 'channels-post-fast-wake';
export const title = '休憩中の bot のいるスレッドへの投稿: 起こす判断が遅くても channels.post はすぐ返り、後ろで起きるか休憩のままかが決まる';

const until = async (fn, { ms = 5000, label = '' } = {}) => {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) { last = await fn(); if (last) return last; await sleep(20); }
  throw new Error(`timeout: ${label} ${JSON.stringify(last ?? null)?.slice(0, 400)}`);
};

export default async function (t) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'channels-post-fast-'));
  const human = { kind: 'human' };
  const BOTS = [{ id: 'b_owl', name: 'Owl', icon: '🦉', dmChannelId: null, dmSessionId: null }];
  const sessions = {};
  const started = [];
  const turns = new Map();
  let d = null;
  const channels = createChannelService({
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
    ensureDmSession: async () => ({ sessionId: 's_dm' }),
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
  const restBot = async (run, resetsAt) => {
    d.onTurnEvent(run.turn, { type: 'turnResult', outcome: 'limited', error: 'Individual quota reached.' });
    await d.onTurnEnd(run.turn, { outcome: 'limited', interrupted: { reason: 'limit', resetsAt } });
    turns.delete(run.sessionId);
    await until(() => d.restingUntil(BOTS[0]) === resetsAt, { label: 'bot が休憩中になる' });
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
    await restBot(first, Date.now() + 3 * 3600_000);

    // ---- 1. 使用量を読み直して候補が使えれば、応答はすぐ返り、後ろで bot が起きる
    {
      const g = makeGate();
      host.refreshBotRouting = g.refreshBotRouting;
      host.botSlots = { next: async () => ({ target: { backend: 'fake', model: '' } }) };
      const before = started.length;
      const { res, elapsed } = await timedPost({ channelId: channel.id, threadId: root.id, text: '@Owl まだ？' });
      t.ok('休憩中の bot のいるスレッドへ投稿すると、起こす判断が遅くても応答がすぐ返る（保存した投稿が返る）', Boolean(res?.id) && elapsed < 1000, JSON.stringify({ elapsed, res }));
      const saved = res?.id ? (await channels.read({ channelId: channel.id, threadId: root.id, limit: 100 })).posts.find((p) => p.id === res.id) : null;
      t.ok('前提: 応答が返った時点で投稿は保存され、起こす判断はまだ終わっていない', saved?.text === '@Owl まだ？' && started.length === before && g.entered() && !g.finished(), JSON.stringify({ started: started.length - before, entered: g.entered(), finished: g.finished() }));
      g.release();
      await until(() => started.length > before, { label: '後ろで bot が起きる' });
      t.ok('後ろで使用量を読み直し、候補が使えれば休憩が解けて bot が起きる', d.restingUntil(BOTS[0]) === null && started[before].prompt.includes('まだ？') && g.entered(), JSON.stringify({ resting: d.restingUntil(BOTS[0]), prompt: started[before]?.prompt?.slice(0, 200) }));
      await finishOk(started[before], '起きました。');
    }

    // ---- 2. 使用量を読み直しても候補が使えなければ、応答はすぐ返り、後ろで休憩のまま送信待ちに積まれる
    {
      await channels.post({ channelId: channel.id, threadId: root.id, text: '@Owl もう一度' }, human);
      const second = await nextStart(2, '2 回目のターン');
      host.botSlots = { next: async () => ({ target: null, until: null }) };
      const resetsAt = Date.now() + 3 * 3600_000;
      await restBot(second, resetsAt);
      const g = makeGate();
      host.refreshBotRouting = g.refreshBotRouting;
      host.botSlots = { next: async () => ({ target: null, until: null }) };
      const before = started.length;
      const { res, elapsed } = await timedPost({ channelId: channel.id, threadId: root.id, text: '@Owl 休み中？' });
      t.ok('休憩中の bot のいるスレッドへ投稿すると、起こす判断が遅くても応答がすぐ返る（保存した投稿が返る）', Boolean(res?.id) && elapsed < 1000, JSON.stringify({ elapsed, res }));
      g.release();
      await until(async () => (await d.pendingPosts({ channelId: channel.id, threadId: root.id })).items.some((x) => x.postId === res?.id && x.resting && x.until === resetsAt), { label: '送信待ちに積まれる' });
      t.ok('後ろで使用量を読み直し、候補が使えなければ休憩のまま送信待ちに積まれる（bot は起きない）', d.restingUntil(BOTS[0]) === resetsAt && started.length === before && g.entered(), JSON.stringify({ resting: d.restingUntil(BOTS[0]), started: started.length - before, entered: g.entered() }));
    }
  } finally {
    d.stop();
    await channels.close().catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  }
}
