// 別のホスト（組織のクラウド・ほかの PC）から届く出来事の扱い（web/client-wire/remote-events.mjs）。
// ホストが画面へ送る種類のうち、扱い（通す・捨てる）を決めていないものがあれば落ちる。
// 捨てるのが既定のままだと、別のホストでだけ画面に出ない出来事が気づかれずに生まれる（チャンネルの bot の返事が開き直すまで出なかった不具合）。
import { matchesPanelHost } from '../../web/host-ref.mjs';
import { createHostActivity } from '../../web/host-activity.mjs';
import { EVENTS } from '../../core/protocol.mjs';
import { BACKEND_EVENTS } from '../../core/backends/contract.mjs';
import { REMOTE_EVENT_POLICY, remoteEventPolicy } from '../../web/client-wire/remote-events.mjs';
import { handleOtherHostSessionEvent, onRemoteHostMessage } from '../../web/client-wire/hosts.mjs';
import { app } from '../../web/client-app.mjs';

export const name = 'remote-event-policy';
export const title = '別のホストから届く出来事: 送る種類は全部、通す・捨てるが決まっている（決めていない種類を足すと落ちる）';

const POLICIES = new Set(['channel', 'special', 'session', 'host']);
/** ターンの外に出さず、画面へ流さない（core/backends/contract.mjs のコメント） */
const NOT_ON_WIRE = new Set(['task.activity', 'task.command']);

/** 試験用に、表に無い種類があるかを調べる。足りない種類の一覧を返す */
function undecidedTypes(sent, policy = REMOTE_EVENT_POLICY) {
  return [...sent].filter(type => !(type in policy)).sort();
}

export default async function (t) {
  const sent = new Set([...EVENTS, ...Object.keys(BACKEND_EVENTS).filter(type => !NOT_ON_WIRE.has(type))]);
  const undecided = undecidedTypes(sent);
  t.ok('ホストが画面へ送る種類は、全部が web/client-wire/remote-events.mjs で扱い（channel・special・session・host）を決めている'
    + '（足りない種類は、扱いを表へ足す）', undecided.length === 0, undecided.join(', '));
  t.ok('表の扱いは 4 種類のどれか', Object.values(REMOTE_EVENT_POLICY).every(policy => POLICIES.has(policy)));
  const stale = Object.keys(REMOTE_EVENT_POLICY).filter(type => !sent.has(type));
  t.ok('表に、ホストがもう送らない種類は残っていない', stale.length === 0, stale.join(', '));

  // 決めていない種類を足すと落ちる（見つける関数そのものの確かめ）
  t.ok('表に無い種類を足すと、決めていない種類として見つかる', undecidedTypes(new Set([...sent, 'newThingChanged'])).join() === 'newThingChanged');
  t.ok('表に無い種類は、会話の出来事として扱う（今までの動き）', remoteEventPolicy('newThingChanged') === 'session');

  // 表のとおりに onRemoteHostMessage が動く: 通す種類は onEvent へ（hostId つき）、捨てる種類は渡さない
  const seen = [], settings = [], todos = [];
  const prevApp = { ...app };
  Object.assign(app, {
    hostActivity: createHostActivity(),
    onEvent: (ev, replay, host) => { seen.push({ type: ev.type, hostId: ev.hostId, host }); },
    hostRouter: { recordEvent: () => {}, currentHostId: 'local', matchesCurrent: host => host === 'local' },
    cards: { receiveTaskSettings: (ev, host) => settings.push([ev.taskId, host]) },
    sessionTodo: { onEvent: (ev, host) => todos.push([ev.sessionId, host]) },
    approvals: { apply: () => false },
    state: { current: null, runningIds: new Set() },
    sys: () => {},
  });
  try {
    const sendOf = (type, extra) => { seen.length = 0; onRemoteHostMessage('cloudorgzzzzzzzzzzzhrk7qn5', { kind: 'event', event: { type, ...extra } }); return seen.slice(); };
    const remote = 'cloudorgzzzzzzzzzzzhrk7qn5';
    const local = 'hoststudiozzzzzzzzzzzzzzzz';
    for (const source of [local, remote]) {
      t.ok('作業ツリーと共有 ToDo は同じホストの欄だけを更新する', matchesPanelHost(source, source)
        && !matchesPanelHost(source, source === local ? remote : local));
    }
    for (const type of ['worktreesChanged', 'todoListChanged']) {
      const events = sendOf(type);
      t.ok(type + ' も会話番号がなくても送信元を添えて欄へ渡す', events.length === 1 && events[0].host === remote);
    }
    sendOf('read', { reads: [['s1', 42]] });
    sendOf('schedules', { entries: [{ kind: 'send', sessionId: 's1', at: 80 }] });
    sendOf('todoWaits', { items: [{ itemId: 'item', sessionIds: ['s1'] }] });
    const activity = app.hostActivity.forHost(remote);
    t.ok('既読・送信予定・回答待ちは通知元のホストにだけ残す',
      ['read', 'schedules', 'todoWaits'].every(type => remoteEventPolicy(type) === 'special')
      && activity.reads.get('s1') === 42 && activity.schedules.get('s1').next === 80
      && activity.todoWaits.length === 1 && !app.hostActivity.forHost('local').reads.size);
    const withoutId = sendOf('agentTaskChanged', { taskId: 'one' });
    const withId = sendOf('agentTaskChanged', { taskId: 'two', sessionId: 's1' });
    t.ok('委譲の設定変更は会話番号の有無によらず送信元を添えてカードだけに渡す',
      remoteEventPolicy('agentTaskChanged') === 'special' && !withoutId.length && !withId.length
      && JSON.stringify(settings) === JSON.stringify([['one', remote], ['two', remote]]), JSON.stringify(settings));

    app.state.current = 's1';
    const trees = [], windows = [];
    app.conversationPanels = { worktreeEvent: (ev, host) => trees.push([ev.sessionId, host]) };
    app.panels = { windowBrowserEvent: (ev, host) => {
      if (ev.type === 'chromeWindow') windows.push([ev.sessionId, host]);
    } };
    const todo = { type: 'todosChanged', sessionId: 's1' };
    t.ok('同じ番号の別ホストの出来事は隔離し、会話の ToDo だけ通知元に印を残す',
      handleOtherHostSessionEvent(todo, remote)
      && handleOtherHostSessionEvent({ ...todo, scopeKind: 'bot' }, remote)
      && handleOtherHostSessionEvent({ ...todo, type: 'text.delta' }, remote)
      && !handleOtherHostSessionEvent(todo, 'local')
      && !handleOtherHostSessionEvent({ ...todo, sessionId: 's2' }, remote)
      && JSON.stringify(todos) === JSON.stringify([['s1', remote]]));
    t.ok('同じ番号の別ホストの作業ツリーと別窓の映像は、それぞれ送信元を添えて渡す',
      handleOtherHostSessionEvent({ ...todo, type: 'worktreesChanged' }, remote)
      && handleOtherHostSessionEvent({ ...todo, type: 'chromeWindow' }, remote)
      && JSON.stringify(trees) === JSON.stringify([['s1', remote]])
      && JSON.stringify(windows) === JSON.stringify([['s1', remote]]));
    app.conversationPanels = prevApp.conversationPanels;
    app.panels = prevApp.panels;
    app.state.current = null;
    const wrong = [];
    for (const [type, policy] of Object.entries(REMOTE_EVENT_POLICY)) {
      if (policy === 'special') continue;
      const withoutSession = sendOf(type, { channelId: 'c1' });
      const withSession = sendOf(type, { sessionId: 's1', channelId: 'c1' });
      const wantWithout = policy === 'channel';
      const wantWith = policy === 'channel' || policy === 'session';
      if ((withoutSession.length === 1) !== wantWithout) wrong.push(`${type}: sessionId なし ${policy}`);
      if ((withSession.length === 1) !== wantWith) wrong.push(`${type}: sessionId あり ${policy}`);
      if (policy === 'channel' && withoutSession[0] && (withoutSession[0].hostId !== 'cloudorgzzzzzzzzzzzhrk7qn5' || withoutSession[0].host !== 'cloudorgzzzzzzzzzzzhrk7qn5')) wrong.push(`${type}: hostId を添えない`);
    }
    t.ok('onRemoteHostMessage は表のとおりに通す・捨てる（channel は sessionId が無くても hostId を添えて、session は sessionId があるときだけ、host は常に捨てる）',
      wrong.length === 0, wrong.join(' / '));
  } finally {
    for (const key of Object.keys(app)) delete app[key];
    Object.assign(app, prevApp);
  }
}
