// 履歴を描く間、1 行足すたびに筋（#thread）の子孫を探し回らないこと（web/conversation-view.mjs の行の配置）。
// 稼働表示の行を毎回 querySelector で探すと、件数 × DOM の量で伸びて、スマホで長い会話を開くのに数十秒かかった（issue #37）。
// 時間ではなく、筋への querySelector の回数が件数に比例しないことで見る。実際の会話ビューで履歴を描いて確かめる。
import { withReactHistory } from '../lib/history-react.mjs';
import { conversationView } from '../lib/conversation-page.mjs';

export const name = "place-scan";
export const title = "履歴を描く間、1 行ごとに筋を探し回らない（稼働表示の行は activity.el で持つ）";

export default withReactHistory(async function (t) {
  const { view, thread, pane } = conversationView('main', { isBusy: () => true });
  let queries = 0;
  const select = thread.querySelector.bind(thread);
  const selectAll = thread.querySelectorAll.bind(thread);
  thread.querySelector = (...args) => { queries++; return select(...args); };
  thread.querySelectorAll = (...args) => { queries++; return selectAll(...args); };

  const paint = n => {
    thread.replaceChildren();
    pane.messages = Array.from({ length: n }, (_, i) => ({ uuid: `u${i}`, role: 'user', text: `質問 ${i}`, at: new Date(i * 1000).toISOString() }));
    pane.presents = [];
    pane.base = 0;
    pane.presentBase = 0;
    queries = 0;
    pane.paintHistory(0);
    return queries;
  };

  const few = paint(50), many = paint(500);
  t.ok("発言 50 件と 500 件で、筋への querySelector の回数が件数に比例して増えない", many <= few + 2, `50 件 ${few} 回、500 件 ${many} 回`);
  t.ok("履歴を描く間、筋への querySelector は 1 件あたり 1 回未満", many < 500, `${many} 回`);

  // 稼働表示の行があるときは、あとから足した行がその手前に入る（稼働表示は常に一番下）。行の配置は実際の append を通す
  thread.replaceChildren();
  const activity = view.liveTurn.activity;
  activity.show('writing');
  const activityWrap = activity.el?.closest('.mw');
  pane.messages = [
    { uuid: 'u0', role: 'user', text: '質問 0', at: new Date(0).toISOString() },
    { uuid: 'a1', role: 'assistant', text: '答え 1', at: new Date(1000).toISOString() },
  ];
  pane.presents = [];
  pane.base = 0;
  pane.presentBase = 0;
  queries = 0;
  const added = pane.paintHistory(0);
  const rows = [...thread.children];
  t.ok("稼働表示の行があれば、履歴から足した行はその手前に入る",
    rows.at(-1) === activityWrap && rows.indexOf(added[0]) < rows.indexOf(added[1]) && rows.indexOf(added[1]) < rows.indexOf(activityWrap), rows.map(r => r.className).join(' '));
  t.ok("履歴を描く間、稼働表示の位置は 1 行ごとに探し直さない", queries <= 1, `${queries} 回`);

  // 外れた稼働表示（筋を作り直したあと）は無いものとして、末尾に足す
  activityWrap?.remove();
  pane.messages = [...pane.messages, { uuid: 'a2', role: 'assistant', text: '答え 2', at: new Date(2000).toISOString() }];
  const more = pane.paintHistory(2);
  t.ok("外れた稼働表示は無いものとして、末尾に足す", [...thread.children].at(-1) === more[0]);
  activity.hide();
  view.dispose();
});
