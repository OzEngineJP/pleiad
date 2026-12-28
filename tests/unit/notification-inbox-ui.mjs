// 通知の一覧の画面（web/notification-inbox.mjs・web/ui/data/notification-inbox.mjs）の、DOM を持たない部分: 通知 1 件の文（種類・名前・題・場所・決着）と、画面のデータ（絞り込み・検索・続きの読み込み・既読・左の印）。
// 描画・キー・飛ぶ・強調は tests/browser/notification-inbox.cjs。辞書は日本語と英語の両方で、組み立てたキーがどれも訳されていることを見る。
import { t, setLanguage } from '../../web/i18n.mjs';
import { describeNotification, notificationTarget } from '../../web/notification-inbox.mjs';
import { createNotificationInbox, searchTerms, railMark, PAGE_SIZE } from '../../web/ui/data/notification-inbox.mjs';
import { createUiStore } from '../../web/ui/data/ui-store.mjs';

export const name = 'notification-inbox-ui';
export const title = '通知の一覧の画面: 通知の文（あなた待ち・失敗・完了・@あなた・着信）・場所・決着、絞り込み・検索・続きの読み込み・既読・左の印（日本語・英語）';

const settle = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));

export default async function (tt) {
  tt.ok('検索語は空白で分けた各語（全角の空白も）で、空なら無い', searchTerms('  ヘッダー　余白 ').join('|') === 'ヘッダー|余白' && searchTerms('   ').length === 0 && searchTerms(undefined).length === 0);
  tt.ok('左の印: あなた待ちが先・無ければ未読・どちらも無ければ無い',
    railMark({ unread: 3, waiting: 1 }) === 'wait' && railMark({ unread: 3, waiting: 0 }) === 'unread' && railMark({ unread: 0, waiting: 0 }) === null && railMark() === null);

  const store = createUiStore();
  const calls = [];
  const all = Array.from({ length: PAGE_SIZE + 5 }, (_, i) => ({ id: `n${PAGE_SIZE + 5 - i}`, seq: PAGE_SIZE + 5 - i, kind: 'mention', unread: true, at: i, target: { channelId: 'c1', threadId: 't1', postId: `p${i}` } }));
  let visited, visitedNotice, visitedOptions, scopedCount = { unread: 0, waiting: 0 };
  const actions = createNotificationInbox({ store, openTarget: (target, notice, options) => { visited = target; visitedNotice = notice; visitedOptions = options; },
    invoke: async (op, args) => {
      calls.push({ op, args });
      if (op === 'notifications.list') {
        const rows = all.filter(row => !args.before || row.seq < args.before).slice(0, args.limit);
        return { items: rows, unread: all.length, waiting: 0, hasMore: all.filter(row => !args.before || row.seq < args.before).length > rows.length };
      }
      if (op === 'notifications.count') return scopedCount;
      return { unread: 1, waiting: 0, changed: 1 };
    },
  });
  const current = () => store.getState().notificationInbox;
  const lists = () => calls.filter(call => call.op === 'notifications.list');
  tt.ok('画面が出ていない間は一覧を読まない', !current().active && lists().length === 0);
  actions.setActive(true);
  await settle();
  tt.ok('画面を出すと 1 ページ分を共有ストアへ読み込み、続きがある印も付く',
    current().active && current().loaded && current().items.length === PAGE_SIZE && current().hasMore && lists()[0].args.limit === PAGE_SIZE && lists()[0].args.filter === 'all');
  await actions.loadMore();
  tt.ok('末尾が見えたら続きを読み、重ならずに足す（さらに表示のボタンは無い）',
    current().items.length === PAGE_SIZE + 5 && !current().hasMore && lists().at(-1).args.before === all[PAGE_SIZE - 1].seq
    && new Set(current().items.map(row => row.id)).size === current().items.length);

  actions.visit(current().items[0]);
  await settle();
  tt.ok('行を押すと既読にし、この画面のまま右の面へ行き先を開く（一覧は閉じない）',
    current().active && current().unread === all.length - 1 && current().items[0].unread === false
    && visited?.postId === all[0].target.postId && visited.threadId === 't1' && visitedNotice?.id === all[0].id && visitedOptions?.keepDrawer === true
    && calls.some(call => call.op === 'notifications.markRead' && call.args.ids?.[0] === all[0].id)
    && store.getState().frame.notificationMark === 'unread');

  actions.selectFilter('wait');
  tt.ok('タブを切り替えると読み直す（種類をサーバーへ渡す）', lists().at(-1).args.filter === 'wait' && current().filter === 'wait' && current().items.length === 0 && !current().loaded);
  await settle();
  actions.setUnreadOnly(true);
  tt.ok('「未読のみ」はサーバーへ unread を渡す', lists().at(-1).args.unread === true);
  await settle();
  actions.setQuery(' ヘッダー　余白 ');
  const beforeSearch = lists().length;
  await settle(400);
  tt.ok('検索は打ち終えてから 1 回だけ、語を空白で整えて q に渡す', lists().length === beforeSearch + 1 && lists().at(-1).args.q === 'ヘッダー 余白');
  actions.clearFilters();
  await settle();
  tt.ok('絞り込みを解除すると、タブ・未読のみ・検索がそろって元に戻る',
    current().filter === 'all' && !current().unreadOnly && current().query === '' && lists().at(-1).args.q === undefined && lists().at(-1).args.unread === undefined);

  // 出来事の数はホスト全体の数。印には使わず、この画面の所の数（notifications.count）で取り直す
  actions.setActive(false);
  scopedCount = { unread: 2, waiting: 1 };
  actions.onEvent({ unread: 4, waiting: 3 });
  await settle();
  tt.ok('出来事の数（ホスト全体）をそのまま使わず、閉じている間もこの所の数を取り直して左の印を保つ',
    current().unread === 2 && current().waiting === 1 && store.getState().frame.notificationMark === 'wait');
  actions.dispose();

  const before = (await import('../../web/i18n.mjs')).lang;
  try {
    await setLanguage('ja');
    const wait = { id: 'n1', kind: 'wait', ask: 'approval', actor: { kind: 'bot', name: 'Owl' }, at: 1, unread: true, target: { sessionId: 's1' }, title: '依存の更新' };
    let d = describeNotification(wait, t);
    tt.ok('あなた待ち（bot）: 「Owl が承認を待っています」・◆・場所は チャット › 会話の題', d.line === 'Owl が承認を待っています' && d.icon === 'wait' && d.place === 'チャット › 依存の更新' && d.open === true && d.outcome === '');
    d = describeNotification({ ...wait, actor: undefined }, t);
    tt.ok('あなた待ち（bot でない）は「エージェントが承認を待っています」', d.line === 'エージェントが承認を待っています');
    d = describeNotification({ ...wait, ask: 'question' }, t);
    tt.ok('質問は「…が質問への答えを待っています」', d.line === 'Owl が質問への答えを待っています');
    d = describeNotification({ ...wait, ask: 'chrome' }, t);
    tt.ok('Chrome の操作待ちは「…が Chrome の操作を待っています」（承認と言わない）', d.line === 'Owl が Chrome の操作を待っています' && d.open === true);
    d = describeNotification({ ...wait, ask: 'chrome', resolvedAt: 5, outcome: 'allowed', unread: false }, t);
    tt.ok('済んだ Chrome の操作待ちは過去形で、「承認済み」を付けない', d.line === 'Owl が Chrome の操作を待っていました' && d.icon === 'closed' && d.outcome === '', JSON.stringify(d));
    d = describeNotification({ ...wait, ask: 'command', actor: undefined }, t);
    tt.ok('戻らないコマンドは「コマンドが戻らず、会話が止まっているかもしれません」', d.line === 'コマンドが戻らず、会話が止まっているかもしれません' && d.open === true, JSON.stringify(d));
    d = describeNotification({ ...wait, ask: 'command', resolvedAt: 5, outcome: 'cancelled', unread: false }, t);
    tt.ok('済んだ戻らないコマンドは過去形で、決着の言葉を付けない', d.line === 'Owl のコマンドが戻らず、会話が止まっていました' && d.outcome === '', JSON.stringify(d));
    d = describeNotification({ ...wait, resolvedAt: 5, outcome: 'allowed', unread: false }, t);
    tt.ok('決着したあなた待ちは過去形・◇・「承認済み」（弱く出す）', d.line === 'Owl が承認を待っていました' && d.icon === 'closed' && d.outcome === '承認済み' && d.open === false);
    tt.ok('決着の言葉: 回答済み・却下・取り消し', ['answered', 'denied', 'cancelled'].map((o) => describeNotification({ ...wait, resolvedAt: 5, outcome: o }, t).outcome).join() === '回答済み,却下,取り消し');
    d = describeNotification({ id: 'n2', kind: 'failed', actor: { kind: 'bot', name: 'Kit' }, at: 1, unread: true, target: { channelId: 'c1', threadId: 't1' }, channelName: 'design', threadTitle: 'ヘッダーの余白を揃える' }, t);
    tt.ok('bot の失敗は「Kit の返事が失敗しました」（「ターン」は使う人の言葉でない）・✕・場所は #チャンネル › スレッドの題', d.line === 'Kit の返事が失敗しました' && d.icon === 'failed' && d.place === '#design › ヘッダーの余白を揃える');
    d = describeNotification({ id: 'n3', kind: 'done', at: 1, unread: false, target: { sessionId: 's2' }, title: '控えの題' }, t, (id) => (id === 's2' ? 'いまの題' : ''));
    tt.ok('完了は「<会話の題> が完了しました」。題は今の会話の題を先に使い（改名に追従）、無ければ控えの題', d.line === 'いまの題 が完了しました' && d.icon === 'done' && d.place === 'チャット › いまの題'
      && describeNotification({ id: 'n3', kind: 'done', at: 1, unread: false, target: { sessionId: 's2' }, title: '控えの題' }, t).line === '控えの題 が完了しました');
    d = describeNotification({ id: 'n4', kind: 'done', at: 1, unread: false, target: { sessionId: 's2' } }, t);
    tt.ok('題が無い会話は「会話が完了しました」・場所は無題の名前', d.line === '会話が完了しました' && d.place === 'チャット › 新しいセッション');
    d = describeNotification({ id: 'n5', kind: 'mention', actor: { kind: 'bot', name: 'Lynx' }, at: 1, unread: true, target: { channelId: 'c1', threadId: 't1', postId: 'p1' }, channelName: 'release-ci' }, t);
    tt.ok('@あなた は「Lynx が @あなた と書きました」・@・スレッドの題が無ければ #チャンネルだけ', d.line === 'Lynx が @あなた と書きました' && d.icon === 'mention' && d.place === '#release-ci');
    d = describeNotification({ id: 'n5c', kind: 'call', actor: { kind: 'bot', name: 'Lynx' }, at: 1, unread: true, target: { channelId: 'c1', threadId: 't1' }, channelName: 'release-ci' }, t);
    tt.ok('通話の始まりは「通話が始まりました」（名前は付けない・main の定義）', d.line === '通話が始まりました' && d.icon === 'call'
      && describeNotification({ id: 'n5d', kind: 'call', at: 1, unread: true, target: { channelId: 'c1' } }, t).line === '通話が始まりました');
    tt.ok('書いた人の名前が無い @あなた は「@あなた 宛ての投稿があります」', describeNotification({ id: 'n6', kind: 'mention', at: 1, unread: true, target: { channelId: 'c1' } }, t).line === '@あなた 宛ての投稿があります');

    // ToDo の人の返事待ち: 1 行目は項目の題。場所は会話・スレッド。返事待ちが外れたら「回答済み」
    const todoWait = { id: 'n7', kind: 'wait', ask: 'todo', at: 1, unread: true, target: { sessionId: 's1' }, title: 'リリースの準備',
      todo: { id: 'todo_a', scope: { kind: 'session', id: 's1' } }, todoTitle: '本番に出してよいか' };
    d = describeNotification(todoWait, t);
    tt.ok('ToDo の返事待ち: 1 行目は項目の題・◆・場所は チャット › 会話の題', d.line === '本番に出してよいか' && d.icon === 'wait' && d.open === true
      && d.place === 'チャット › リリースの準備' && d.outcome === '', JSON.stringify(d));
    // 「〜を待っています」は待ちの文言の検査（tests/lint-wait-text.mjs・#616）に当たるので、要る物を言う形にする
    tt.ok('ToDo の返事待ち: 題が無ければ「ToDo にあなたの返事が要ります」', describeNotification({ ...todoWait, todoTitle: undefined }, t).line === 'ToDo にあなたの返事が要ります');
    d = describeNotification({ ...todoWait, resolvedAt: 5, outcome: 'answered', unread: false }, t);
    tt.ok('返事待ちが外れた ToDo の行は ◇・「回答済み」', d.icon === 'closed' && d.outcome === '回答済み' && d.line === '本番に出してよいか', JSON.stringify(d));
    d = describeNotification({ ...todoWait, target: { sessionId: 's9', channelId: 'c1', threadId: 't1' }, channelName: 'design', threadTitle: 'ヘッダーの余白' }, t);
    tt.ok('bot のスレッドの ToDo の返事待ちは、場所が #チャンネル › スレッドの題', d.place === '#design › ヘッダーの余白', JSON.stringify(d));

    d = describeNotification({ id: 'n15', kind: 'wait', ask: 'memoryHalt', title: 'learner: no usable candidate', at: 1, unread: true, target: { settings: 'memory' } }, t);
    tt.ok('夜の記憶の整理が止まったら、理由と直す場所（設定 › bot）を表示する。設定の面 memory を開く',
      d.line === '夜の記憶の整理が止まりました（learner: no usable candidate）。使えるエージェントを選び直してください' && d.icon === 'wait' && d.open === true
      && d.place === '設定 › bot › 記憶のエージェント' && notificationTarget({ ask: 'memoryHalt', target: { settings: 'memory' } }).settings === 'memory'
      && describeNotification({ id: 'n16', kind: 'wait', ask: 'memoryHalt', title: '', at: 1, unread: true, target: { settings: 'memory' } }, t).line === '夜の記憶の整理が止まりました。使えるエージェントを選び直してください', JSON.stringify(d));

    d = describeNotification({ id: 'n8', kind: 'wait', ask: 'syncApproval', count: 1, title: 'lap', at: 1, unread: true, target: { settings: 'sync' } }, t);
    tt.ok('新しい PC 1 台が同期の許可を待つと、名前と設定への入口を表示する', d.line === 'lap が同期の許可を待っています' && d.icon === 'wait' && d.place === '設定 › Pleiad Plus' && d.open === true, JSON.stringify(d));
    d = describeNotification({ id: 'n9', kind: 'wait', ask: 'syncApproval', count: 2, title: 'lap', at: 1, unread: true, target: { settings: 'sync' } }, t);
    tt.ok('2 台以上・名前の無い 1 台は台数で書く', d.line === '2 台の PC が同期の許可を待っています'
      && describeNotification({ id: 'n10', kind: 'wait', ask: 'syncApproval', count: 1, title: '', at: 1, unread: true, target: { settings: 'sync' } }, t).line === '1 台の PC が同期の許可を待っています', d.line);
    d = describeNotification({ id: 'n11', kind: 'wait', ask: 'syncRecovery', title: 'tablet', at: 1, unread: true, target: { settings: 'sync' } }, t);
    tt.ok('始め直しの待機中は、依頼した PC の名前と設定への入口を表示する',
      d.line === 'tablet が同期を始め直そうとしています' && d.icon === 'wait' && d.place === '設定 › Pleiad Plus' && d.open === true
      && describeNotification({ id: 'n12', kind: 'wait', ask: 'syncRecovery', title: '', at: 1, unread: true, target: { settings: 'sync' } }, t).line === 'ほかの PC が同期を始め直そうとしています', JSON.stringify(d));
    d = describeNotification({ id: 'n13', kind: 'wait', ask: 'syncRestarted', title: 'tablet', at: 1, unread: true, target: { settings: 'sync' } }, t);
    tt.ok('始め直しの完了後は、始め直した PC の名前と設定への入口を表示する',
      d.line === 'tablet で同期が始め直されました' && d.icon === 'wait' && d.place === '設定 › Pleiad Plus' && d.open === true
      && describeNotification({ id: 'n14', kind: 'wait', ask: 'syncRestarted', title: '', at: 1, unread: true, target: { settings: 'sync' } }, t).line === '同期が始め直されました', JSON.stringify(d));

    tt.ok('同期の通知（許可待ち・始め直し）は Pleiad Plusの面を開く（面の中の区画は指さない）',
      notificationTarget({ ask: 'syncApproval', target: { settings: 'sync' } }).pane === undefined
      && notificationTarget({ ask: 'syncApproval', target: { settings: 'sync' } }).settings === 'sync'
      && notificationTarget({ ask: 'syncRecovery', target: { settings: 'sync' } }).pane === undefined
      && notificationTarget({ ask: 'syncRestarted', target: { settings: 'sync' } }).settings === 'sync'
      && notificationTarget({ kind: 'done', target: { sessionId: 's1' } }).sessionId === 's1'
      && Object.keys(notificationTarget({})).length === 0);

    // bot の返事の失敗は、中の会話（sessionId）でなく、失敗した返事のあるスレッド・DM を開く（postId で返事の位置へ）
    const failed = notificationTarget({ kind: 'failed', target: { sessionId: 's9', channelId: 'c1', threadId: 't1', postId: 'p9' } });
    const failedDm = notificationTarget({ kind: 'failed', target: { sessionId: 's9', channelId: 'c_dm', postId: 'p9' } });
    tt.ok('bot の失敗の通知は、元のスレッドへ戻る（会話の sessionId・uuid は渡さない）。DM は DM の流れへ',
      JSON.stringify(failed) === JSON.stringify({ channelId: 'c1', threadId: 't1', postId: 'p9' })
      && JSON.stringify(failedDm) === JSON.stringify({ channelId: 'c_dm', postId: 'p9' })
      && notificationTarget({ kind: 'failed', target: { sessionId: 's1', uuid: 'u1' } }).sessionId === 's1'
      && notificationTarget({ kind: 'failed', target: { sessionId: 's1', channelId: 'home' } }).sessionId === 's1', JSON.stringify([failed, failedDm]));
    const botDone = { kind: 'done', target: { sessionId: 's9', channelId: 'c1', threadId: 't1', postId: 'p9' },
      channelName: 'release-ci', threadTitle: '依存の更新', title: 'bot の会話' };
    d = describeNotification(botDone, t, () => 'bot の内部の題');
    tt.ok('bot の完了通知は「作業が完了しました」とスレッドの題を表示する',
      d.line === '作業が完了しました' && d.icon === 'done' && d.place.includes('依存の更新'), JSON.stringify(d));
    tt.ok('bot の完了通知も、返事のあるスレッド・DM を開く',
      JSON.stringify(notificationTarget(botDone)) === JSON.stringify(failed)
      && JSON.stringify(notificationTarget({ kind: 'done', target: { sessionId: 's9', channelId: 'c_dm', postId: 'p9' } })) === JSON.stringify(failedDm)
      && notificationTarget({ kind: 'done', target: { sessionId: 's1', channelId: 'home' } }).sessionId === 's1');
    d = describeNotification({ ...botDone, reply: true, excerpt: '依存を更新しました', actor: { kind: 'bot', name: 'Owl' } }, t);
    tt.ok('bot の返信の完了通知は「Owl：依存を更新しました」', d.line === 'Owl：依存を更新しました' && d.icon === 'reply', JSON.stringify(d));

    await setLanguage('en');
    d = describeNotification(wait, t);
    tt.ok('英語: あなた待ち・決着', d.line === 'Owl is waiting for your approval' && describeNotification({ ...wait, resolvedAt: 5, outcome: 'allowed' }, t).outcome === 'Approved');
    tt.ok('英語: 失敗・完了・@you', describeNotification({ id: 'x', kind: 'failed', actor: { name: 'Kit' }, at: 1, unread: true, target: {} }, t).line === "Kit's reply failed"
      && describeNotification({ id: 'x', kind: 'done', at: 1, unread: true, target: { sessionId: 's' }, title: 'Fix login' }, t).line === 'Fix login finished'
      && describeNotification({ id: 'x', kind: 'mention', actor: { name: 'Lynx' }, at: 1, unread: true, target: { channelId: 'c' } }, t).line === 'Lynx wrote @you');
    tt.ok('英語: 題の無い ToDo の返事待ち', describeNotification({ id: 'x', kind: 'wait', ask: 'todo', at: 1, unread: true, target: { sessionId: 's' } }, t).line === 'A to-do needs your reply');
  } finally { await setLanguage(before); }
}
