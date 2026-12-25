// brain.wakeAdd を作れる会話: スレッドのある bot の会話（DM のスレッドも）。ルーティンが立てたスレッドも、人が立てたスレッドと同じに通る。
// スレッドの無い会話（ルーティンの試しの実行・心拍・記憶の整理）と、人の画面・組み込みの bot は WAKE_CONVERSATION で断る。
// ops の handler を、会話の sidecar を返す身代わりの ctx で直に呼ぶ（バックエンドに依らない判定なので、どの bot でも同じ）。
import { brainOps } from '../../core/ops/brain.mjs';
import { isChannelThreadConversation } from '../../core/channels/types.mjs';

export const name = 'brain-wake-conversations';
export const title = '予約を作れる会話: ルーティンのスレッドも普通のスレッドと同じ・スレッドの無い会話は断る';

const add = brainOps.find((o) => o.id === 'brain.wakeAdd');

export default async function (t) {
  const bot = { id: 'b_1', name: 'Owl', dmChannelId: 'c_dm' };
  const plain = { id: 'b_plain', plain: true };
  const sessions = {
    thread: { botId: bot.id, kind: 'thread', channelId: 'c_1', threadId: 't_1' },
    routineThread: { botId: bot.id, kind: 'routine', routineId: 'r_1', channelId: 'c_1', threadId: 't_2' },
    routineDry: { botId: bot.id, kind: 'routine', routineId: 'r_1', channelId: 'c_1', threadId: null },
    dm: { botId: bot.id, kind: 'thread', channelId: 'c_dm', threadId: 't_dm' },
    pulse: { botId: bot.id, kind: 'pulse' },
    learner: { botId: bot.id, kind: 'learner' },
    webhookRoutine: { botId: bot.id, kind: 'routine', routineId: 'r_2', channelId: 'c_1', threadId: 't_3', taint: 'webhook' },
    plainThread: { botId: plain.id, kind: 'thread', channelId: 'c_1', threadId: 't_4' },
  };
  const added = [];
  const ctx = (sessionId, by = 'agent') => ({
    principal: { by }, actor: { sessionId }, locale: 'ja',
    botOfSession: async (id) => sessions[id] ?? null,
    bots: { get: async ({ botId }) => [bot, plain].find((b) => b.id === botId) ?? null },
    wakes: { now: () => 1_000_000, add: (w) => { added.push(w); return { id: 'w1', status: 'pending', createdAt: 1_000_000, ...w }; } },
  });
  const run = async (sessionId, by) => {
    added.length = 0;
    try { return { out: await add.handler(ctx(sessionId, by), { inMin: 30, note: 'x' }), wake: added[0] }; } catch (e) { return { code: e.code }; }
  };

  const thread = await run('thread');
  t.ok('人が立てたスレッドの会話は作れる（行き先はそのスレッド）', thread.wake?.threadId === 't_1' && thread.wake.channelId === 'c_1' && thread.wake.sessionId === 'thread');
  const routine = await run('routineThread');
  t.ok('ルーティンが立てたスレッドの会話も作れる。行き先・会話・時刻は普通のスレッドと同じ形',
    routine.wake?.threadId === 't_2' && routine.wake.channelId === 'c_1' && routine.wake.sessionId === 'routineThread' && routine.wake.at === thread.wake.at
    && JSON.stringify(Object.keys(routine.wake).sort()) === JSON.stringify(Object.keys(thread.wake).sort()));
  const hook = await run('webhookRoutine');
  t.ok('外から来たルーティンのスレッドの予約は、taint を持ち越す（普通のスレッドと同じ）', hook.wake?.taint === 'webhook' && thread.wake.taint === null);
  const dm = await run('dm');
  t.ok('DM のスレッドの会話は、そのスレッドへ', dm.wake?.channelId === 'c_dm' && dm.wake.threadId === 't_dm');
  t.ok('スレッドの無いルーティンの会話（試しの実行）は断る', (await run('routineDry')).code === 'WAKE_CONVERSATION');
  t.ok('心拍・記憶の整理の会話は断る', (await run('pulse')).code === 'WAKE_CONVERSATION' && (await run('learner')).code === 'WAKE_CONVERSATION');
  t.ok('人の画面（bot の会話でない主体）・組み込みの bot は断る', (await run('thread', 'human')).code === 'WAKE_CONVERSATION' && (await run('plainThread')).code === 'WAKE_CONVERSATION');
  t.ok('isChannelThreadConversation: スレッドのある投稿できる会話だけ', [sessions.thread, sessions.routineThread, sessions.dm].every(isChannelThreadConversation)
    && ![sessions.routineDry, sessions.pulse, sessions.learner, null, undefined].some(isChannelThreadConversation));
}
