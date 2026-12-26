// 人が直した・消した投稿を bot に伝える印。本物のチャンネルのサービスに身代わりの会話・バックエンドをつなぐ（tests/unit/bot-reactions-silence.mjs と同じ作り）。LLM は使わない。
//   - 直す・消すだけでは bot を起こさない
//   - 前に届けた投稿を直した・消したら、次にそのスレッドで届けるとき、edited="true"（直した後の全文）・deleted="true"（本文は空）の包みで先に並べる
//   - 一度伝えたら、次のターンでは繰り返さない。自分（その会話）の投稿を人が消しても、印にはしない（受け取った投稿ではない）
//   - まだ届けていない投稿は、直した本文をそのまま届ける（印は付けない）。消したら届けない
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { sleep } from '../lib/ws-client.mjs';
import { createChannelService } from '../../core/channels/service.mjs';
import { memoryPlaces } from '../lib/places.mjs';
import { createDispatcher } from '../../core/bots/dispatch.mjs';

export const name = 'bot-edited-marks';
export const title = '直した・消した投稿の印（起こさない・次に届けるときに edited / deleted の包みで先に並べる・一度だけ・自分の投稿と届ける前の投稿には付けない）';

const until = async (fn, { ms = 5000, label = '' } = {}) => {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) { last = await fn(); if (last) return last; await sleep(20); }
  throw new Error(`timeout: ${label} ${JSON.stringify(last ?? null)?.slice(0, 400)}`);
};

export default async function (t) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'bot-edited-'));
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

  const finish = async (run, texts) => {
    for (const text of texts) {
      d.onTurnEvent(run.turn, { type: 'text.delta', text });
      d.onTurnEvent(run.turn, { type: 'text.end' });
    }
    turns.delete(run.sessionId);
    await d.onTurnEnd(run.turn, { outcome: 'ok' });
  };
  const nextStart = (n, label) => until(() => started.length > n && started[n], { label });
  const quietWait = () => sleep(150);
  const marks = (prompt) => (prompt.match(/<pleiad-channel [^>]*(edited|deleted)="true"[^>]*>/g) ?? []);

  try {
    const channel = await channels.create({ name: 'dev', members: ['b_owl'] }, human);
    const root = await channels.post({ channelId: channel.id, text: '@Owl 仕様を書いて' }, human);
    const first = await nextStart(0, 'Owl が @ で起きる');
    t.ok('前提: 最初のターンには印が無い（基準の時刻を置くだけ）', marks(first.prompt).length === 0, first.prompt);
    await finish(first, ['書きました。']);
    const ownReply = (await channels.read({ channelId: channel.id, threadId: root.id, limit: 100 })).posts.find((p) => p.turn && !p.deletedAt);
    t.ok('前提: Owl の返事がターンの投稿になる', ownReply?.text === '書きました。', JSON.stringify(ownReply));

    const memo = await channels.post({ channelId: channel.id, threadId: root.id, text: '@Owl 期限は金曜です' }, human);
    const second = await nextStart(1, '2 つ目の @ で Owl が起きる');
    t.ok('前提: 2 つ目のターンにも印が無い（まだ何も直していない）', marks(second.prompt).length === 0 && second.prompt.includes('期限は金曜です'), second.prompt);
    await finish(second, ['承知しました。']);

    // ---- 届けた投稿を直す・消す（自分の投稿も人が消す）。どれも起こさない
    await channels.edit({ channelId: channel.id, postId: root.id, text: '@Owl 仕様を英語で書いて' }, human);
    await channels.remove({ channelId: channel.id, postId: memo.id }, human);
    await channels.remove({ channelId: channel.id, postId: ownReply.id }, human);
    await quietWait();
    t.ok('直す・消すだけでは bot を起こさない', started.length === 2, JSON.stringify(started.map((s) => s.sessionId)));

    // ---- 次に届けるとき、印を先に並べる
    const ask = await channels.post({ channelId: channel.id, threadId: root.id, text: '@Owl どうですか' }, human);
    const third = await nextStart(2, '3 つ目の @ で Owl が起きる');
    const p3 = third.prompt;
    const editedTag = marks(p3).find((m) => m.includes(`post="${root.id}"`)) ?? '';
    const deletedTag = marks(p3).find((m) => m.includes(`post="${memo.id}"`)) ?? '';
    t.ok('直した投稿は edited="true" の包みで、直した後の全文を本文にする（at は直した時刻）', editedTag.includes('edited="true"') && editedTag.includes('from="あなた"')
      && p3.includes(`${editedTag}@Owl 仕様を英語で書いて</pleiad-channel>`), p3);
    t.ok('消した投稿は deleted="true" の包みで、本文は空。消した中身は渡さない', deletedTag.includes('deleted="true"') && p3.includes(`${deletedTag}</pleiad-channel>`)
      && !p3.includes('期限は金曜'), p3);
    t.ok('自分（この会話）の投稿を人が消しても、印にはしない', !marks(p3).some((m) => m.includes(`post="${ownReply.id}"`)) && marks(p3).length === 2, JSON.stringify(marks(p3)));
    t.ok('印は起こした投稿より前に並ぶ', p3.indexOf(editedTag) < p3.indexOf(`post="${ask.id}"`) && p3.indexOf(deletedTag) < p3.indexOf(`post="${ask.id}"`), p3);
    await finish(third, ['英語で書き直します。']);
    const sb = sessions[third.sessionId]?.bot;
    t.ok('伝えた時刻を会話の記録（changesAt）に残す', Number.isFinite(sb?.changesAt), JSON.stringify(sb));

    // ---- 一度伝えたら繰り返さない
    await channels.post({ channelId: channel.id, threadId: root.id, text: '@Owl ありがとう' }, human);
    const fourth = await nextStart(3, '4 つ目の @ で Owl が起きる');
    t.ok('一度伝えた直し・削除は、次のターンで繰り返さない', marks(fourth.prompt).length === 0, fourth.prompt);
    await finish(fourth, ['どういたしまして。']);

    // ---- ターンの途中で届いた投稿を直したときも、次のターンで伝える（届けた時刻より後の直しだけ）
    const late = await channels.post({ channelId: channel.id, threadId: root.id, text: '@Owl 予算を見て' }, human);
    const fifth = await nextStart(4, '5 つ目の @ で Owl が起きる');
    await channels.edit({ channelId: channel.id, postId: late.id, text: '@Owl 予算を見直して' }, human);
    await finish(fifth, ['見ました。']);
    await channels.post({ channelId: channel.id, threadId: root.id, text: '@Owl 直しました' }, human);
    const sixth = await nextStart(5, '6 つ目の @ で Owl が起きる');
    t.ok('届けた後（ターンの途中）に直した投稿も、次のターンで edited の包みになる', marks(sixth.prompt).some((m) => m.includes(`post="${late.id}"`) && m.includes('edited="true"'))
      && sixth.prompt.includes('予算を見直して') && marks(sixth.prompt).length === 1, sixth.prompt);
    await finish(sixth, ['了解です。']);
  } finally {
    d.stop();
    await channels.close();
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}
