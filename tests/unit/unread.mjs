import { createConversationReadState, createDisplayedCompletions, createReadCompletions, READ_STORE } from "../../web/unread.mjs";

export const name = "unread";
export const title = "完了と確認を区別し、確認はホストへ送る・古い確認で巻き戻らない・旧版の確認済みを 1 度だけ移す";

const tick = () => new Promise(r => setTimeout(r, 0));

export default async function(t) {
  const displayedReads = createReadCompletions();
  let unread = 2, refreshes = 0;
  const state = createConversationReadState({
    sessions: [{ id: 'visible' }], sessionList: { externalState: () => ({ unread }) },
    renderSessions() {}, async scheduleRefresh() { refreshes++; },
  });
  state.displayed.onEvent({ type: 'read', reads: [['visible', 100]] });
  t.ok('一覧内だけの既読通知では再取得しない', refreshes === 0);
  state.displayed.onEvent({ type: 'read', reads: [['visible', 110], ['outside', 120]] });
  t.ok('一覧外を含む既読通知で集計を一度更新する', refreshes === 1);
  unread = 0;
  state.displayed.onEvent({ type: 'read', reads: [['outside', 130]] });
  t.ok('一覧外の未読がなければ再取得しない', refreshes === 1);
  let visible = false;
  let changes = 0;
  const displayed = createDisplayedCompletions({ reads: displayedReads, isVisible: () => visible, onChange: () => changes++ });
  displayed.acknowledge('visible', 100);
  displayed.noteCompletion('visible', 80);
  displayed.noteShown('visible', 100);
  displayed.noteShown('visible', 80);
  visible = true;
  displayed.foregroundChanged({ sessionId: 'visible', loading: true });
  t.ok('背面または履歴の読み込み中は既読にせず、表示した時刻は巻き戻さない', displayedReads.readAt('visible') === 0 && displayed.shownUpTo('visible') === 100);
  displayed.foregroundChanged({ sessionId: 'visible', loading: false });
  displayed.clearShown('visible');
  t.ok('前面で履歴を表示して完了を既読にし、表示時刻は個別に消去できる', displayedReads.readAt('visible') === 100 && displayed.shownUpTo('visible') === null);
  const before = changes;
  displayed.onEvent({ type: 'read', reads: [['visible', 120]] });
  displayed.dispose();
  displayed.onEvent({ type: 'read', reads: [['visible', 130]] });
  t.ok('ホストの既読を反映し、解除した後は配布しない', displayedReads.readAt('visible') === 120 && changes === before + 1);

  const values = new Map();
  const storage = { getItem: k => values.get(k), setItem: (k, v) => values.set(k, v), removeItem: k => values.delete(k) };
  const sent = [];
  let online = true;
  const send = async reads => { if (!online) throw new Error("offline"); sent.push(reads); };

  const read = createReadCompletions({ storage, send });
  t.ok("既存の履歴と未送信には印を付けない", !read.hasUnread({ id: "a" }));
  t.ok("完了した結果は未確認", read.hasUnread({ id: "a", completedAt: 100 }));
  read.mark("a", 100);
  t.ok("表示済みの完了は確認済み", !read.hasUnread({ id: "a", completedAt: 100 }));
  await tick(); await tick();
  t.ok("確認はホストへ送る", JSON.stringify(sent) === JSON.stringify([[["a", 100]]]), JSON.stringify(sent));
  t.ok("次の完了は再び未確認", read.hasUnread({ id: "a", completedAt: 200 }));
  read.mark("a", 100);
  t.ok("遅れた履歴読み込みで新しい完了を消さない", read.hasUnread({ id: "a", completedAt: 200 }));
  t.ok("localStorage には書かない", !values.has(READ_STORE));

  // ---- ホストの確認（一覧の readAt・read イベント）を取り込む ----
  t.ok("read イベントを取り込むと変わったと答える", read.apply([["a", 200]]) === true);
  t.ok("別の窓・端末の確認で消える", !read.hasUnread({ id: "a", completedAt: 200 }));
  t.ok("古い確認で巻き戻らない", read.apply([["a", 50]]) === false && !read.hasUnread({ id: "a", completedAt: 200 }));
  const fresh = createReadCompletions({ storage, send });
  fresh.fromSessions([{ id: "b", completedAt: 300, readAt: 300 }, { id: "c", completedAt: 400, readAt: null }]);
  t.ok("再読み込み後は一覧の readAt から確認済みを得る", !fresh.hasUnread({ id: "b", completedAt: 300 }) && fresh.hasUnread({ id: "c", completedAt: 400 }));

  // ---- つながっていない間の確認は残し、つながったら送る ----
  online = false;
  sent.length = 0;
  read.mark("d", 500);
  await tick(); await tick();
  t.ok("切れている間もこの窓では確認済み", !read.hasUnread({ id: "d", completedAt: 500 }));
  online = true;
  await read.flush();
  t.ok("つながったら送り直す", JSON.stringify(sent) === JSON.stringify([[["d", 500]]]), JSON.stringify(sent));
  sent.length = 0;
  await read.flush();
  t.ok("受け取られた分は二度送らない", sent.length === 0, JSON.stringify(sent));

  // ---- 旧版の確認済み（localStorage）を 1 度だけ移す ----
  values.set(READ_STORE, JSON.stringify([["x", 700], ["y", 800], ["bad", "no"]]));
  online = false;
  const migrating = createReadCompletions({ storage, send });
  t.ok("旧版の確認済みはすぐ画面に効く", !migrating.hasUnread({ id: "x", completedAt: 700 }));
  await migrating.flush();
  t.ok("送れなければ旧版の分は消さない", values.has(READ_STORE));
  online = true;
  sent.length = 0;
  await migrating.flush();
  t.ok("つながったら旧版の分を送る", JSON.stringify(sent) === JSON.stringify([[["x", 700], ["y", 800]]]), JSON.stringify(sent));
  t.ok("受け取られたら旧版の分を消す", !values.has(READ_STORE));
  sent.length = 0;
  await createReadCompletions({ storage, send }).flush();
  t.ok("次に開いたときは送らない", sent.length === 0);

  const blocked = createReadCompletions({ storage: { getItem() { throw Error(); }, removeItem() { throw Error(); } }, send });
  blocked.mark("a", 100);
  t.ok("保存場所が使えなくても動作", !blocked.hasUnread({ id: "a", completedAt: 100 }));
  values.set(READ_STORE, "broken");
  t.ok("壊れた保存内容で起動を妨げない", createReadCompletions({ storage, send }).hasUnread({ id: "a", completedAt: 100 }));
  const noSend = createReadCompletions();
  noSend.mark("a", 100);
  t.ok("送り先が無くても落ちない", !noSend.hasUnread({ id: "a", completedAt: 100 }));
}
