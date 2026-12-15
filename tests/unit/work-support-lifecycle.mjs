import { createTaskIndex } from '../../web/task-cards.mjs';
import { createChildSubagentIndex } from '../../web/background-model.mjs';
import { createModalWatch } from '../../web/detail-follow.mjs';
import { createResumeController } from '../../web/interrupt.mjs';
import { createNotificationNavigation } from '../../web/notifications.mjs';
import { createConversationTargets } from '../../web/session-find.mjs';
import { createConversationSupportOperations } from '../../web/ui/data/conversation-support.mjs';
import { createClientWorkDetail, createWorkDetail } from '../../web/work-detail.mjs';
import { createUsageSource } from '../../web/usage-source.mjs';

export const name = 'work-support-lifecycle';
export const title = '作業ダイアログ・再開・通知の所有と解除';

export default async function(t) {
  {
    const chat = 'a'.repeat(26), channel = 'b'.repeat(26);
    const requests = [];
    const conversationSupport = createConversationSupportOperations(async (command, args) => {
      requests.push([command, args.taskId, args.hostId]);
      return { instructions: [args.hostId] };
    }, { currentHostId: () => chat, knownHostOf: () => null });
    const item = { taskId: 'same' };
    const received = [];
    const modalChild = { id: 'child', owner: { item }, ready: true,
      view: { isInstructionEvent: () => true, syncInstructions: rows => received.push(...rows) } };
    const bg = { scope: null };
    const detail = createClientWorkDetail({ conversationSupport, bg, modalChild, state: { current: 'parent' } });
    for (const scope of [null, { hostId: channel }]) {
      bg.scope = scope;
      await conversationSupport.instructions(item.taskId, scope?.hostId);
      detail.routeModalChild({ sessionId: 'child' });
      await new Promise(resolve => setImmediate(resolve));
    }
    t.ok('追加指示の初回取得と再取得は同じ委譲番号でも一覧のホストへ届く',
      JSON.stringify(requests) === JSON.stringify([chat, chat, channel, channel].map(id => ['agentTaskInstructions', 'same', id]))
        && received.join() === [chat, channel].join(), JSON.stringify(requests));
  }
  let finish;
  const index = createTaskIndex({
    taskTree: () => new Promise(resolve => { finish = resolve; }),
    tasks: async () => [], invalidateTaskTrees() {},
  });
  let calls = 0;
  const unwatch = index.watch(['parent'], () => calls++);
  unwatch();
  finish([{ taskId: 'late', parentSessionId: 'parent', status: 'completed' }]);
  await Promise.resolve();
  t.ok('監視解除後に届いた一覧を採用しない', index.get('late') === undefined && calls === 0);

  const watched = [];
  const watch = createModalWatch(async id => { watched.push(id); });
  await watch.select('a');
  await watch.select('a');
  await watch.select('b');
  await watch.reconnect();
  await watch.dispose();
  t.ok('監視は対象変更・再接続で送信し、閉じると解除する', JSON.stringify(watched) === '["a","b","b",null]');

  let accepted;
  const resume = createResumeController({
    resume: () => new Promise(resolve => { accepted = resolve; }),
  });
  const first = resume.start('a');
  t.ok('再開を続けて押しても一度だけ送る', await resume.start('a') === false);
  resume.settle('a');
  accepted();
  await first;
  t.ok('応答より前に届いた開始で再開待ちを解除する', !resume.pending('a'));
  resume.dispose();

  const navigation = [];
  let opened;
  const nav = createNotificationNavigation({
    openSession: id => { navigation.push(id); return new Promise(resolve => { opened = resolve; }); },
    jumpToMessage: async id => navigation.push(id),
    openChannel: async () => {}, openSettings: async () => {}, closeDrawer() {},
  });
  const target = { sessionId: 'a', uuid: 'message' };
  const one = nav.open(target), two = nav.open(target);
  opened(true);
  await Promise.all([one, two]);
  t.ok('通知の重複した操作をまとめ、履歴を開いてから発言へ一度だけ移る', navigation.join() === 'a,message');
  nav.dispose();

  const channels = [], sessions = [], failed = [];
  const botNav = createNotificationNavigation({
    openSession: async id => { sessions.push(id); return true; },
    jumpToMessage: async () => {}, openSettings: async () => {}, closeDrawer() {},
    openChannel: async target => { channels.push(target); return true; },
    resolveSession: id => id === 's_bot' ? { channelId: 'c1', threadId: 't1' } : id === 's_hidden' ? { bot: true } : null,
    openFailed: () => failed.push('failed'),
  });
  await botNav.open('s_bot');
  await botNav.open('s_hidden');
  t.ok('会話 id だけの通知は bot のスレッドへ解決し、行き先の無い内部会話は開かずに失敗を伝える',
    channels.length === 1 && channels[0].channelId === 'c1' && channels[0].threadId === 't1'
    && sessions.length === 0 && failed.length === 1);
  botNav.dispose();

  // 一覧を閉じて一部だけ読んでいる間（web/session-list-sync.mjs の createListRowsEnsure）: 行が無い会話は、行を足してもらってから行き先を決める
  const late = { channels: [], sessions: [], asked: [] };
  let arrived = false;
  const lateNav = createNotificationNavigation({
    openSession: async id => { late.sessions.push(id); return true; },
    jumpToMessage: async () => {}, openSettings: async () => {}, closeDrawer() {},
    openChannel: async target => { late.channels.push(target); return true; },
    resolveSession: id => (arrived && id === 's_old' ? { channelId: 'c9', threadId: 't9' } : null),
    ensureSession: id => (arrived ? null : (late.asked.push(id), Promise.resolve().then(() => { arrived = true; return true; }))),
  });
  await lateNav.open('s_old');
  t.ok('一覧に行が無い bot の会話は、行を足してから bot のスレッドへ開く（Chats で開かない）',
    late.asked.join() === 's_old' && late.sessions.length === 0 && late.channels[0]?.channelId === 'c9');
  lateNav.dispose();

  await verifyDetail(t);
  await verifyUsage(t);
  await verifyTargets(t);
}

async function verifyTargets(t) {
  const log = [];
  let here;
  const target = {
    sessionId: 'child',
    toc: { reset: () => log.push('reset toc'), carry: (_query, { scope }) => log.push(scope) },
    history: { prepareReveal: async uuid => () => log.push(uuid) },
  };
  const targets = createConversationTargets({
    openTarget: async () => { here = target; return target; },
    currentTarget: () => here,
    todo: { load: id => log.push(id), reset: () => log.push('reset todo') },
  });
  await targets.setTarget(target);
  await targets.openResult({ uuid: 'message', query: 'word', role: 'tool' });
  targets.dispose();
  t.ok('検索語を選んだ履歴の目次に引き継いでから発言に移動し、ToDo の対象を解除する',
    log.join() === 'child,tool,message,reset toc,reset todo');

  const read = [];
  const archive = createChildSubagentIndex({
    subagents: async id => { read.push(id); return { subagents: [{ agentId: 'native', origin: 'tool', description: 'saved' }] }; },
    changed() {},
  });
  const tasks = [{ sessionId: 'child', status: 'completed', updatedAt: 1 }];
  archive.rows('child', [{ sessionId: 'child', origin: 'tool', description: 'live title' }]);
  archive.update(tasks);
  archive.update(tasks);
  for (let i = 0; i < 6; i++) await Promise.resolve();
  t.ok('終わった子の孫を一度だけ取得し、ライブ配信で見た題を保つ',
    read.join() === 'child' && archive.rows('child', [])[0]?.description === 'live title');
  archive.dispose();
}

async function verifyDetail(t) {
  const log = [], reads = [];
  let current = 'parent', holding = false;
  const details = createWorkDetail({
    operations: {
      watchModal: async id => log.push(['watch', id]),
      childTimeline: id => { log.push(['read', id]); return new Promise(resolve => reads.push(resolve)); },
      instructions: async () => ({ instructions: [] }),
      hostTaskView: async ({ taskId }, cursor) => {
        log.push(['host', taskId, cursor?.from]);
        if (cursor) return { state: 'offline', since: 12 };
        return { state: 'ok', from: 0, total: 4, full: true, messages: ['a', 'b', 'c', 'd'].map(text => ({ role: 'assistant', text })) };
      },
      taskStatus: async () => null,
    },
    currentSession: () => current, hostInfo: () => undefined, onHostTree() {}, onStatus() {},
    hold: () => holding,
    mountHistory(_, { item }) {
      log.push(['mount', item.key]);
      return {
        setSnapshot: data => log.push(['snapshot', item.key, data.messages, data.hostState]),
        onEvent: event => log.push(['event', event.sessionId, event.text]), update() {},
        dispose: () => log.push(['history disposed', item.key]),
      };
    },
    mountComposer(_, { sessionId }) {
      return { adopt() {}, onEvent() {}, update() {}, dispose: () => log.push(['composer disposed', sessionId]) };
    },
    mountRightPanel: ({ sessionId }) => ({ dispose: () => log.push(['panel disposed', sessionId]) }),
  });
  const child = id => ({ key: id, source: 'task', group: 'agent', childId: id, taskId: id, live: true });
  const slots = {};
  const flush = () => new Promise(resolve => setImmediate(resolve));
  details.select(child('a'), slots);
  details.onEvent({ type: 'text.delta', sessionId: 'a', text: 'old' });
  details.select(child('b'), slots);
  details.onEvent({ type: 'text.delta', sessionId: 'parent', text: 'main' });
  details.onEvent({ type: 'text.delta', sessionId: 'b', text: 'new' });
  reads.shift()({ messages: ['old'] });
  reads.shift()({ messages: ['new'] });
  await flush();
  t.ok('切り替えのたびに履歴読み込みより先に子の監視を送る',
    log.filter(([type]) => ['watch', 'read'].includes(type)).map(parts => parts.join(':')).join() === 'watch:a,read:a,watch:b,read:b');
  t.ok('切り替え後は前の子の応答と親の差分を表示せず、新しい子の差分を流す',
    log.filter(([type]) => type === 'snapshot' || type === 'event').map(parts => parts.slice(0, 2).join(':')).join() === 'snapshot:b,event:b');
  t.ok('子の切り替えで前の子の履歴・入力欄・右パネルを解除する',
    ['history', 'composer', 'panel'].every(kind => log.some(parts => parts.join(':') === `${kind} disposed:a`)));
  holding = true;
  details.onEvent({ type: 'turnEnd', sessionId: 'b' });
  t.ok('選択や入力で読み直しを保留する間も、同じ履歴面を維持する', reads.length === 0);
  holding = false;
  current = 'b';
  details.select(child('b'), slots);
  reads.shift()({ messages: ['main'] });
  await flush();
  t.ok('メインが同じ子を開いても履歴を作り直さず、子の入力欄を解除する',
    log.filter(parts => parts.join(':') === 'mount:b').length === 1 && log.some(parts => parts.join(':') === 'composer disposed:b'));
  const remote = { ...child('remote'), host: { hostId: 'host' } };
  details.select(remote, slots);
  await flush();
  details.update({ ...remote, live: false });
  await flush();
  const snapshots = log.filter(parts => parts[0] === 'snapshot' && parts[1] === 'remote');
  t.ok('別ホストが切断しても取得済みの履歴を保持し、同じ発言を増やさない',
    snapshots.length === 2 && snapshots[1][3] === 'offline' && snapshots[1][2].length === 4 && log.some(parts => parts.join(':') === 'host:remote:1'));
  details.select(child('c'), slots);
  const open = details.waitForDetail('c');
  await details.close();
  reads.shift()({ messages: ['after-close'] });
  await flush();
  t.ok('閉じるとモーダル監視を解除し、遅れて到着した履歴を捨てる',
    await open === null && log.at(-1)[0] === 'watch' && log.at(-1)[1] === null && !log.some(parts => parts[0] === 'snapshot' && parts[1] === 'c'));
  details.dispose();
}

async function verifyUsage(t) {
  const requests = [], finishes = [];
  const source = createUsageSource((command, args) => {
    requests.push([command, args]);
    return new Promise(resolve => finishes.push(resolve));
  });
  let heading = 0, settings = 0;
  const release = source.onResult(() => heading++);
  source.onResult(() => settings++);
  const first = source.load('codex');
  const second = source.load('codex');
  finishes.shift()({ quota: { windows: [{ label: '5h' }] } });
  await Promise.all([first, second]);
  release();
  const refresh = source.load('codex', { force: true });
  finishes.shift()({ quota: { windows: [{ label: '5h' }] } });
  await refresh;
  t.ok('ヘッダーと設定が一度の取得を共有し、強制更新は同じ取得元の操作を通る',
    first === second && heading === 1 && settings === 2 && requests.length === 2
    && requests[0][0] === 'providerUsage' && requests[1][1].op === 'delegation.usageRefresh');
  source.dispose();
}
