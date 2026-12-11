// 通知の一覧の画面（web/notification-inbox.mjs）の、DOM を持たない部分: 通知 1 件の文（種類・名前・題・場所・決着）とベルの印・名前。
// 描画・キー・飛ぶ・強調は tests/browser/notification-inbox.cjs。辞書は日本語と英語の両方で、組み立てたキーがどれも訳されていることを見る。
import { t, setLanguage } from '../../web/i18n.mjs';
import { describeNotification, badgeState, notificationTarget } from '../../web/notification-inbox.mjs';
import { createNotificationInbox } from '../../web/ui/data/notification-inbox.mjs';
import { createUiStore } from '../../web/ui/data/ui-store.mjs';

export const name = 'notification-inbox-ui';
export const title = '通知の一覧の画面: 通知の文（あなた待ち・失敗・完了・@あなた）・場所・決着・ベルの印と名前（日本語・英語）';

export default async function (tt) {
  const store = createUiStore();
  const calls = [];
  const items = [
    { id: 'n2', seq: 2, kind: 'mention', unread: true, at: 2, target: { channelId: 'c1', threadId: 't1', postId: 'p1' } },
    { id: 'n1', seq: 1, kind: 'done', unread: true, at: 1, target: { sessionId: 's1', uuid: 'm1' } },
  ];
  let visited, visitedNotice;
  const actions = createNotificationInbox({ store, openTarget: (target, notice) => { visited = target; visitedNotice = notice; },
    invoke: async (op, args) => {
      calls.push({ op, args });
      if (op === 'notifications.list') return { items, unread: 2, waiting: 0, hasMore: false };
      if (op === 'notifications.count') return scopedCount;
      return { unread: 1, waiting: 0, changed: 1 };
    },
  });
  let scopedCount = { unread: 0, waiting: 0 };
  actions.show();
  await Promise.resolve();
  const current = () => store.getState().notificationInbox;
  tt.ok('一覧の応答を共有ストアへ読み込む', current().open && current().unread === 2 && current().items.length === 2);
  if (current().items[0]) actions.visit(current().items[0]);
  tt.ok('通知を開くと一覧が閉じ、未読が 1 件下がり、元の投稿を指定する',
    !current().open && current().unread === 1 && current().items[0]?.unread === false
    && visited?.postId === 'p1' && visited.threadId === 't1'
    && calls.some(call => call.op === 'notifications.markRead' && call.args.ids?.[0] === 'n2'));
  tt.ok('開く先といっしょに通知そのものも渡す（ToDo の返事待ちは開いた後にその項目を見せる）', visitedNotice?.id === 'n2');
  // 出来事の数はホスト全体の数。ベルには使わず、この画面の所の数（notifications.count）で取り直す
  scopedCount = { unread: 2, waiting: 1 };
  actions.onEvent({ unread: 4, waiting: 3 });
  tt.ok('出来事の数（ホスト全体）をベルに入れない', current().unread === 1 && current().waiting === 0);
  await new Promise(resolve => setTimeout(resolve, 20));
  tt.ok('閉じている間も通知の出来事で、この所の数を取り直して未読と待機件数が変わる',
    current().unread === 2 && current().waiting === 1 && calls.filter(call => call.op === 'notifications.count').length === 1);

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
    tt.ok('新しい PC 1 台が同期の許可を待つと、名前と設定への入口を表示する', d.line === 'lap が同期の許可を待っています' && d.icon === 'wait' && d.place === '設定 › 設定同期' && d.open === true, JSON.stringify(d));
    d = describeNotification({ id: 'n9', kind: 'wait', ask: 'syncApproval', count: 2, title: 'lap', at: 1, unread: true, target: { settings: 'sync' } }, t);
    tt.ok('2 台以上・名前の無い 1 台は台数で書く', d.line === '2 台の PC が同期の許可を待っています'
      && describeNotification({ id: 'n10', kind: 'wait', ask: 'syncApproval', count: 1, title: '', at: 1, unread: true, target: { settings: 'sync' } }, t).line === '1 台の PC が同期の許可を待っています', d.line);
    d = describeNotification({ id: 'n11', kind: 'wait', ask: 'syncRecovery', title: 'tablet', at: 1, unread: true, target: { settings: 'sync' } }, t);
    tt.ok('始め直しの待機中は、依頼した PC の名前と設定への入口を表示する',
      d.line === 'tablet が同期を始め直そうとしています' && d.icon === 'wait' && d.place === '設定 › 設定同期' && d.open === true
      && describeNotification({ id: 'n12', kind: 'wait', ask: 'syncRecovery', title: '', at: 1, unread: true, target: { settings: 'sync' } }, t).line === 'ほかの PC が同期を始め直そうとしています', JSON.stringify(d));
    d = describeNotification({ id: 'n13', kind: 'wait', ask: 'syncRestarted', title: 'tablet', at: 1, unread: true, target: { settings: 'sync' } }, t);
    tt.ok('始め直しの完了後は、始め直した PC の名前と設定への入口を表示する',
      d.line === 'tablet で同期が始め直されました' && d.icon === 'wait' && d.place === '設定 › 設定同期' && d.open === true
      && describeNotification({ id: 'n14', kind: 'wait', ask: 'syncRestarted', title: '', at: 1, unread: true, target: { settings: 'sync' } }, t).line === '同期が始め直されました', JSON.stringify(d));

    tt.ok('同期の通知（許可待ち・始め直し）は 設定同期の面を開く（面の中の区画は指さない）',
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

    let b = badgeState({ unread: 0, waiting: 0 }, t);
    tt.ok('未読が無ければ印なし・名前は「通知」', b.show === false && b.label === '通知' && b.text === '');
    b = badgeState({ unread: 0, waiting: 1 }, t);
    tt.ok('既読でも解決まで ◆ と待ちの数・読み上げ名が残る', b.show && b.wait && b.text === '1' && b.label === '通知（あなた待ち 1 件）');
    b = badgeState({ unread: 3, waiting: 0 }, t);
    tt.ok('未読があれば件数・名前に件数', b.show && b.text === '3' && b.wait === false && b.label === '通知（未読 3 件）');
    b = badgeState({ unread: 4, waiting: 2 }, t);
    // 数は開いた待ちの数（入力欄の上の数と同じ元）。未読の数を出していた頃は、ここが 4 になり入力欄の上の 2 と食い違った
    tt.ok('あなた待ちがあれば ◆ と待ちの数（未読の数ではない）、名前に両方', b.wait === true && b.text === '2' && b.label === '通知（あなた待ち 2 件・未読 4 件）');
    tt.ok('待ちの数も 99+ で頭打ち', badgeState({ unread: 0, waiting: 120 }, t).text === '99+');
    tt.ok('件数は 99+ で頭打ち', badgeState({ unread: 250, waiting: 0 }, t).text === '99+');

    await setLanguage('en');
    d = describeNotification(wait, t);
    tt.ok('英語: あなた待ち・決着・ベルの名前', d.line === 'Owl is waiting for your approval' && describeNotification({ ...wait, resolvedAt: 5, outcome: 'allowed' }, t).outcome === 'Approved'
      && badgeState({ unread: 2, waiting: 1 }, t).label === 'Notifications (1 waiting for you, 2 unread)');
    tt.ok('英語: 失敗・完了・@you', describeNotification({ id: 'x', kind: 'failed', actor: { name: 'Kit' }, at: 1, unread: true, target: {} }, t).line === "Kit's reply failed"
      && describeNotification({ id: 'x', kind: 'done', at: 1, unread: true, target: { sessionId: 's' }, title: 'Fix login' }, t).line === 'Fix login finished'
      && describeNotification({ id: 'x', kind: 'mention', actor: { name: 'Lynx' }, at: 1, unread: true, target: { channelId: 'c' } }, t).line === 'Lynx wrote @you');
    tt.ok('英語: 題の無い ToDo の返事待ち', describeNotification({ id: 'x', kind: 'wait', ask: 'todo', at: 1, unread: true, target: { sessionId: 's' } }, t).line === 'A to-do needs your reply');
  } finally { await setLanguage(before); }
}
