// ほかのホストごとの稼働状況（web/host-activity.mjs）。会話の id がホストをまたいで重なっても、印の材料が混ざらないこと。
import { createHostActivity, activityForHost } from '../../web/host-activity.mjs';
import { runningProjection } from '../../web/work-status.mjs';
import { threadMarkState } from '../../web/sidebar-rows.mjs';

export const name = 'host-activity';
export const title = 'ホスト別の稼働状況: 同じ会話 id が 2 つのホストにあっても走り・衛星・待ちが混ざらない';

const work = (sessionId, { background = false } = {}) => ({
  count: 1,
  turns: background ? [] : [{ kind: 'turn', sessionId, phase: 'running', startedAt: '2026-12-20T00:00:00Z' }],
  background: background ? [{ kind: 'background', sessionId, tasks: [{ kind: 'shell', waitable: true }] }] : [],
  subagents: [],
  tasks: [],
  permissions: [],
});

export default function (t) {
  const store = createHostActivity();
  store.setRunning('host-a', work('same'));
  store.setRunning('host-b', work('same', { background: true }));
  const a = store.forHost('host-a');
  const b = store.forHost('host-b');
  t.ok('同じ会話 id でも running は A だけ、衛星は B だけ', a.runningIds.has('same') && !a.bgWaiting.has('same')
    && !b.runningIds.has('same') && b.bgWaiting.get('same') === 1,
    JSON.stringify({ a: [...a.runningIds], ab: [...a.bgWaiting], b: [...b.runningIds], bb: [...b.bgWaiting] }));

  a.stopping.add('same');
  store.setRunning('host-a', work('same'));
  t.ok('相手から中断受付前の通知が来ても中断中を維持する', a.stopping.has('same') && !b.stopping.has('same'));
  const pending = runningProjection({ turns: [{ sessionId: 'same' }, { sessionId: 'other', stopping: true }] }, ['same', 'ended']);
  t.ok('手元で押した中断とサーバーの中断を合わせ、終了した会話を除く',
    pending.stopping.size === 2 && pending.stopping.has('same') && pending.stopping.has('other'));
  store.setRunning('host-a', { turns: [] });
  t.ok('終了したら中断中が消える', !a.stopping.size);
  store.setRunning('host-a', work('same'));
  store.setWaitingCards('host-b', new Map([['card-b', { id: 'card-b', sessionId: 'same', kind: 'question' }]]));
  t.ok('待ちもホストごと（B の質問は A の回答待ちに出ない）', !store.forHost('host-a').waitingIds.has('same')
    && store.forHost('host-b').waitingIds.has('same') && store.forHost('host-b').answerWaitIds.has('same'));

  const localState = { runningIds: new Set(['same']), bgWaiting: new Map(), waitingIds: new Set(), chromeWaitIds: new Set(), answerWaitIds: new Set() };
  const local = activityForHost(null, localState, store, 'host-own');
  const remote = activityForHost('host-b', localState, store, 'host-own');
  t.ok('activityForHost: 手元は state、ほかのホストはそのホストの写し', local.runningIds.has('same') && !local.bgWaiting.has('same')
    && remote.bgWaiting.has('same') && !remote.runningIds.has('same'));

  const thread = { channelId: 'c', threadId: 'th', sessions: { bot: 'same' }, state: 'idle', live: {}, unread: false };
  const mark = threadMarkState(thread, remote, { remote: true });
  t.ok('threadMarkState は remote でも渡したホストの衛星をそのまま印にする', mark.behind === 1 && mark.activityKind === 'behind');

  const changes = [];
  store.subscribe((id, kind) => changes.push([id, kind]));
  store.setRunning('host-b', work('same', { background: true }));
  t.ok('同じ稼働通知では再描画しない', changes.length === 0);
  store.setOpenWaits('host-a', [{ wait: { ask: 'text', source: { todo: { id: 'q' } } }, target: { sessionId: 'other' } }]);
  t.ok('回答待ちは通知元のホストだけ', a.answerWaitIds.has('other') && !b.waitingIds.has('other'));
  store.setSchedules('host-b', [{ kind: 'send', sessionId: 'same', at: 100 }]);
  store.setReads('host-b', [['same', 20]]);
  store.setReads('host-b', [['same', 10]]);
  t.ok('送信予定と既読位置も B だけに残り、古い既読通知では戻らない',
    b.schedules.get('same')?.next === 100 && b.reads.get('same') === 20 && !a.schedules.size && !a.reads.size);
  store.drop('host-b');
  t.ok('口が切れたホストの写しは捨てる', !store.forHost('host-b').bgWaiting.has('same') && store.forHost('host-a').runningIds.has('same'));
  store.clear();
  t.ok('ワークスペースの切り替えですべて捨てる', !store.forHost('host-a').runningIds.size && !store.forHost('host-b').reads.size);
}
