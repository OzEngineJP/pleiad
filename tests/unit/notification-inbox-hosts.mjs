// 受信箱・あなた待ちが、手元のほかに、つながっているクラウドのホスト（組織の共有ホストなど）の通知も読むこと（web/ui/data/notification-inbox.mjs・open-waits.mjs）。
// 組織のクラウドのホストで起きた bot の完了・@ の知らせ・承認待ちは、そのホストの受信箱にある。手元だけを読んでいると、ブラウザー版の受信箱・「あなた待ち」へ届かない。
import { createRequire } from 'node:module';
import { createCompletionNotifications } from '../../web/notifications.mjs';
import { createNotificationInbox } from '../../web/ui/data/notification-inbox.mjs';
import { createOpenWaits } from '../../web/ui/data/open-waits.mjs';
import { createUiStore } from '../../web/ui/data/ui-store.mjs';

export const name = 'notification-inbox-hosts';
export const title = '受信箱・あなた待ち: 手元のほかにつながっているクラウドのホストの通知を読む（行へ hostId・件数は合計・既読と行き先はそのホストへ）';

// 偽のホストの実 ID（/^[a-z2-7]{26}$/）。ORG は組織のクラウドのホスト、DOWN は読めないホスト
const ORG = 'cloudorgzzzzzzzzzzzhrk7qn5';
const DOWN = 'clouddownzzzzzzzzzzzzzzzzz';

const settle =(ms = 20) => new Promise(resolve => setTimeout(resolve, ms));

export default async function (t) {
  const { createDesktopNotifications } = createRequire(import.meta.url)('../../desktop/notifications.cjs');
  const shown = [], closed = [], sent = [];
  class Notice {
    static isSupported() { return true; }
    on() {}
    show() { shown.push(this); }
    close() { closed.push(this); }
  }
  const send = createDesktopNotifications({ Notification: Notice, getWindow: () => null });
  let click;
  const opened = [];
  const alerts = createCompletionNotifications({ host: { plyDesktop: {
    notifyCompletion: notice => { sent.push(notice); send(notice); },
    onNotificationClick: listener => { click = listener; },
  } }, openSession: id => opened.push(id), openInbox: () => opened.push('inbox') });
  for (const host of [ORG, DOWN, ORG]) {
    alerts.completed({ type: 'completionReady', completedAt: 1, sessionId: 'same',
      channelPost: { channelId: 'same', excerpt: 'x', actor: { name: 'bot' } } }, null, false, host);
    alerts.waiting({ type: 'permission', sessionId: 'same', id: 'ask', notifyReply: true }, null, false, host);
    alerts.loginExpired({ type: 'loginExpired', login: { backend: 'claude', stopped: 1, at: 1 } }, false, host);
  }
  t.ok('同じ投稿・承認番号・ログイン切れも PC ごとに一度ずつ通知し、別の PC の通知を閉じない', sent.length === 6 && shown.length === 6 && !closed.length);
  click('same');
  click('settings:updates');
  t.ok('発生元が分からない会話はベルへ、手元の更新通知は更新画面へ', opened.join() === 'inbox,settings:updates');
  alerts.dispose();

  const sharedStore = createUiStore();
  const makePage = id => ({
    items: [{ id, at: 10, seq: 1, kind: 'wait', unread: true, wait: { sharedId: 'same' } }],
    shared: [{ id, sharedId: 'same', unread: true }], unread: 1, waiting: 1, hasMore: false,
  });
  const marked = [];
  const copies = createNotificationInbox({ store: sharedStore, hosts: () => [ORG], openTarget() {},
    invoke: async (op, args) => {
      if (op === 'notifications.markRead') return marked.push(args.ids[0]);
      const page = makePage('a');
      page.items[0].unread = page.shared[0].unread = false;
      page.unread = 0;
      return page;
    }, invokeOn: async (_, op, args) => op === 'notifications.markRead' ? marked.push(args.ids[0]) : makePage('b') });
  await copies.reconnected();
  t.ok('同じ承認はベルに一件', sharedStore.getState().notificationInbox.waiting === 1);
  copies.setActive(true);
  await settle();
  const merged = sharedStore.getState().notificationInbox;
  t.ok('同じ承認は一覧も未読も一件', merged.items.length === 1 && merged.unread === 1);
  copies.markOne(merged.items[0].id);
  t.ok('一方が未読ならまとめた行から両方を既読にする', merged.items[0].unread && marked.join() === 'a,b');
  copies.dispose();
  // ---- 受信箱
  const own = [{ id: 'own2', seq: 2, at: 20, kind: 'done', unread: true, target: { sessionId: 's-own' } }, { id: 'own1', seq: 1, at: 10, kind: 'done', unread: false, target: { sessionId: 's-old' } }];
  const org = [{ id: 'org9', seq: 9, at: 30, kind: 'mention', unread: true, target: { channelId: 'c-org', threadId: 't1', postId: 'p1' } }, { id: 'org8', seq: 8, at: 15, kind: 'wait', ask: 'approval', unread: true, target: { sessionId: 's-org' } }];
  const calls = [];
  let hosts = [ORG];
  const rowsOf = rows => args => {
    const found = rows.filter(row => !args.before || row.seq < args.before).slice(0, args.limit);
    return { items: found, unread: rows.filter(row => row.unread).length, waiting: rows.filter(row => row.kind === 'wait').length,
      hasMore: rows.filter(row => !args.before || row.seq < args.before).length > found.length };
  };
  const store = createUiStore();
  let visited;
  const inbox = createNotificationInbox({
    store, hosts: () => hosts, openTarget: target => { visited = target; },
    invoke: async (op, args) => { calls.push({ at: 'local', op, args }); return op === 'notifications.count' ? { unread: 1, waiting: 0 } : op === 'notifications.list' ? rowsOf(own)(args) : { changed: 1 }; },
    invokeOn: async (hostId, op, args) => { calls.push({ at: hostId, op, args }); return op === 'notifications.count' ? { unread: 2, waiting: 1 } : op === 'notifications.list' ? rowsOf(org)(args) : { changed: 1 }; },
  });
  const current = () => store.getState().notificationInbox;
  inbox.setActive(true);
  await settle();
  t.ok('組織のクラウドのホストの行も、手元の行と合わせて新しい順に出る（その行にはホストの id が付く）',
    current().items.map(row => row.id).join() === 'org9,own2,org8,own1' && current().items.find(row => row.id === 'org9').hostId === ORG && current().items.find(row => row.id === 'own2').hostId === undefined,
    current().items.map(row => row.id).join());
  t.ok('件数（左の印）は全部のホストの合計', current().unread === 3 && current().waiting === 1, JSON.stringify([current().unread, current().waiting]));

  // 出来事（クラウドのホストの notificationsChanged）で、全部のホストの数を取り直す
  calls.length = 0;
  inbox.onEvent({ type: 'notificationsChanged', unread: 5, waiting: 5, hostId: ORG });
  await settle(200);
  t.ok('クラウドのホストの notificationsChanged でも、手元とクラウドの両方を読み直す', calls.some(c => c.at === ORG) && calls.some(c => c.at === 'local'), JSON.stringify(calls));

  calls.length = 0;
  inbox.markOne('org9');
  await settle();
  t.ok('クラウドのホストの行の既読は、そのホストへ送る（手元へ送らない）',
    calls.some(c => c.at === ORG && c.op === 'notifications.markRead' && c.args.ids?.[0] === 'org9') && !calls.some(c => c.at === 'local' && c.op === 'notifications.markRead'), JSON.stringify(calls));
  inbox.visit(current().items.find(row => row.id === 'org8'));
  t.ok('クラウドのホストの行を押すと、そのホストの会話として開く（行き先に hostId が付く）', visited?.sessionId === 's-org' && visited.hostId === ORG, JSON.stringify(visited));
  inbox.visit(current().items.find(row => row.id === 'own2'));
  t.ok('手元の行の行き先には hostId を付けない', visited?.sessionId === 's-own' && visited.hostId === undefined, JSON.stringify(visited));

  calls.length = 0;
  await inbox.markAllRead();
  await settle();
  t.ok('すべて既読は、手元とクラウドのホストの両方へ送る', calls.filter(c => c.op === 'notifications.markRead' && c.args.all === true).map(c => c.at).sort().join() === [ORG, 'local'].sort().join(), JSON.stringify(calls));

  // 続きの読み込みはホストごとに、そのホストの行の手前から
  const big = Array.from({ length: 30 }, (_, i) => ({ id: `b${30 - i}`, seq: 30 - i, at: 1000 + (30 - i), kind: 'done', unread: true, target: { sessionId: `sb${i}` } }));
  org.splice(0, org.length, ...big);
  calls.length = 0;
  inbox.reload?.();
  await settle();
  await inbox.loadMore();
  const more = calls.filter(c => c.op === 'notifications.list' && c.args.before);
  t.ok('続きは、先があるホストだけ、そのホストの一番古い行の手前から読む（手元の番号と混ぜない）', more.length === 1 && more[0].at === ORG && more[0].args.before === 11, JSON.stringify(more));

  // クラウドのホストが読めなくても、手元の分は出す
  hosts = [ORG, DOWN];
  const downStore = createUiStore();
  const partial = createNotificationInbox({
    store: downStore, hosts: () => [DOWN], openTarget: () => {},
    invoke: async (op, args) => (op === 'notifications.count' ? { unread: 1, waiting: 0 } : rowsOf(own)(args)),
    invokeOn: async () => { throw new Error('host down'); },
  });
  partial.setActive(true);
  await settle();
  const now = downStore.getState().notificationInbox;
  t.ok('つながっていないクラウドのホストが読めなくても、手元の行は出す（一覧は失敗にしない）', now.loaded && !now.failed && now.items.length === 2, JSON.stringify([now.loaded, now.failed, now.items.length]));
  partial.dispose();

  // 手元だけ（今までどおり）
  const soloStore = createUiStore();
  const soloCalls = [];
  const solo = createNotificationInbox({ store: soloStore, openTarget: () => {}, invoke: async (op, args) => { soloCalls.push(op); return rowsOf(own)(args); } });
  solo.setActive(true);
  await settle();
  t.ok('ホストの指定が無ければ、今までどおり手元だけを読む', soloStore.getState().notificationInbox.items.map(row => row.id).join() === 'own2,own1' && soloCalls.length === 1);
  solo.dispose();
  inbox.dispose();

  // ---- あなた待ち
  const waitRow = (id, hostPlace) => ({ id, at: 1, kind: 'wait', target: { sessionId: hostPlace },
    wait: { ask: 'approval', place: { kind: 'chat', id: `s/${hostPlace}` }, source: { card: `card-${id}` } } });
  const wCalls = [];
  let state = { openWaits: { items: [], waiting: 0, loaded: false } };
  const wStore = { getState: () => state, setState: fn => { state = { ...state, ...fn(state) }; } };
  const waits = createOpenWaits({
    store: wStore, hosts: () => [ORG],
    invoke: async (op, args) => { wCalls.push({ at: 'local', op, args }); return { items: [waitRow('wl', 'own')], waiting: 1 }; },
    invokeOn: async (hostId, op, args) => { wCalls.push({ at: hostId, op, args }); return { items: [waitRow('wo', 'org')], waiting: 1 }; },
  });
  await waits.load();
  t.ok('あなた待ちにも、クラウドのホストの待ちが出る（行に hostId・数は合計）',
    state.openWaits.items.map(row => row.id).join() === 'wl,wo' && state.openWaits.items[1].hostId === ORG && state.openWaits.items[0].hostId === undefined && state.openWaits.waiting === 2,
    JSON.stringify(state.openWaits));
  await waits.load();
  t.ok('前に見えていた行（known）は、そのホストの分だけをそのホストへ渡す',
    wCalls.at(-1).args.known?.join() === 'wo' && wCalls.at(-2).args.known?.join() === 'wl', JSON.stringify(wCalls.slice(-2)));
  waits.dispose();

  // 読めなかったホストの行は、前の写しを残す
  let down = false;
  const keepStore = { getState: () => state, setState: fn => { state = { ...state, ...fn(state) }; } };
  state = { openWaits: { items: [], waiting: 0, loaded: false } };
  const keeper = createOpenWaits({
    store: keepStore, hosts: () => [ORG],
    invoke: async () => ({ items: [], waiting: 0 }),
    invokeOn: async () => { if (down) throw new Error('down'); return { items: [waitRow('wo', 'org')], waiting: 1 }; },
  });
  await keeper.load();
  down = true;
  await keeper.load();
  t.ok('クラウドのホストが一時的に読めなくても、その待ちを一覧から消さない', state.openWaits.items.map(row => row.id).join() === 'wo' && state.openWaits.waiting === 1, JSON.stringify(state.openWaits));
  keeper.dispose();
}
