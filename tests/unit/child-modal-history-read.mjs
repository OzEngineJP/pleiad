// 作業のダイアログ（モーダル）の子の会話の履歴の読み方を、主の会話の画面にそろえる（-6 の追補）。
//   1. 差分の読み直し: syncModalChildHistory は今持っている窓の続きだけを頼む（from・check）。つないだ結果が画面に描かれる
//   2. 大きい返事の圧縮（bulk）: 読み込みを頼む前に取り置きを始めてあるので、返事が出来事より遅れても streamSeq で順に流し直せる（重複も欠けも無い）
//   3. 末尾の近くから高さを確定し、目次を開いたら手前の発言を読み足す。
import { createReadonlyHistory } from "../../web/conversation-presentation.mjs";
import { conversationView } from "../lib/conversation-page.mjs";
import { withReactHistory } from "../lib/history-react.mjs";
import { createThreadNav } from "../../web/thread-nav.mjs";
import { createConversationToc } from "../../web/conversation-toc.mjs";
import { serveHistory, serveOlder } from "../../web/history-sync.mjs";
import { serveFrom, WINDOW_MESSAGES } from "../../web/history-sync.mjs";
import { createClientWorkDetail } from "../../web/work-detail.mjs";
import { createSessionLoads } from "../../web/session-stream.mjs";
import { createSessionStore } from "../../web/session-store.mjs";

export const name = "child-modal-history-read";
export const title = "モーダルの子の履歴の読み方: 差分・bulk（出来事との順序）・画面外の行を省く・目次の onOpen が主と同じ";

const at = n => new Date(Date.UTC(2026, 10, 15, 0, n)).toISOString();
const conv = n => Array.from({ length: n }, (_, i) => i % 2 === 0
  ? { uuid: `u${i}`, role: "user", text: `質問 ${i}`, at: at(i) }
  : { uuid: `a${i}`, role: "assistant", text: `答え ${i}`, at: at(i) });
const clone = x => JSON.parse(JSON.stringify(x));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export default async function (t) {

  /**
   * 子の実例の身代わり。server は子の会話の保存された履歴（先頭からの全量）。
   * cmd は serveFrom で応え、頼みと bulk の印を残す。gate を渡すと、返事をその Promise が解けるまで止める（bulk の返事が遅れる場面）
   */
  function build({ remote = [], pane = remote.slice(0, 40), live = true, gate = null, serve = serveFrom } = {}) {
    const calls = [], order = [], applied = [], paints = [];
    const loads = createSessionLoads();
    const realBegin = loads.begin;
    loads.begin = (id) => { order.push("begin"); return realBegin(id); };
    const historyPane = { messages: clone(pane), presents: [], base: 0, presentBase: 0 };
    const knobs = { live };
    const view = {
      loads, displayLoad: null, historyPane,
      thread: { querySelector: selector => (knobs.live && selector.includes('live:') ? {} : null) },
      // 静かな読み直しの境目（実例の planFor）: adopt の前・読み直した側で決める
      planFor(next) { order.push("plan"); return { keepItems: 0, items: [], next }; },
      adopt(data) { order.push("adopt"); historyPane.messages = data.messages; historyPane.presents = data.presents ?? []; historyPane.base = data.base ?? 0; },
      async paint(data, opts) {
        order.push("paint");
        paints.push(opts);
        const restored = await loads.replay(opts.load, data, { current: () => true, apply: (ev) => { applied.push(ev.streamSeq); view.onApply?.(ev, opts); } });
        return restored ? { atEnd: true } : null;
      },
      finish() { order.push("finish"); },
      setInstructions(list) { view.instructions = list; },
      setChild() { order.push("settle"); },
      liveTurn: { activity: { el: { isConnected: true } } },
    };
    const owner = { item: { live: true, instructionRevision: 0 } };
    const mc = { view, id: "child-1", ready: true, owner };
    const ctx = {
      modalChild: mc, bg: { view: owner }, $: () => ({ open: true, querySelector: () => null }),
      state: { waitingCards: new Map() },
      paintDelegateStates: () => {}, elapsedText: () => '',
      get modalToc() { return { refresh: () => order.push("toc") }; },
      // 描き終えた位置の覚え（閲覧状況の報告の shownAt）。ここでは順序だけを見るので受け流す
      noteShown: () => {},
      cmd: async (command, args, opts = {}) => {
        order.push("cmd");
        calls.push({ command, args: clone(args), bulk: opts.bulk === true });
        if (gate) await gate.wait();
        return serve({ messages: clone(remote), presents: [], completedAt: 1, draft: null, streamCursor: 5, stream: { events: [{ type: "text.delta", sessionId: "child-1", streamSeq: 4 }, { type: "text.delta", sessionId: "child-1", streamSeq: 5 }] } }, args);
      },
    };
    ctx.loadHistory = createSessionStore({ cmd: ctx.cmd }).loadHistory;
    ctx.sync = createClientWorkDetail(ctx).syncModalChildHistory;
    return { ctx, mc, view, calls, order, applied, paints, loads, knobs };
  }
  const settle = (ms = 0) => new Promise(r => setTimeout(r, ms));
  /** 手動で開ける門。wait() は open() まで待つ */
  const makeGate = () => { let open; const p = new Promise(r => { open = r; }); return { wait: () => p, open }; };

  // ---------------------------------------------------------------- 1. 差分の読み直し
  {
    const r = build({ remote: [{ role: "user", uuid: "delivery", text: "first\n\nsecond" }] });
    const gate = makeGate();
    const instructions = ["first", "second"].map((text, i) => ({ id: String(i), text, state: "delivered", nativeId: "delivery" }));
    r.mc.owner.item.instructionRevision = 2;
    r.ctx.conversationSupport = { instructions: async () => { await gate.wait(); return { instructions }; } };
    let planned;
    r.view.planFor = () => { planned = r.view.instructions; return { keepItems: 0, items: [] }; };
    const running = r.ctx.sync(r.view);
    await settle();
    t.ok("Delivery metadata must arrive before the saved history is painted", r.paints.length === 0);
    gate.open();
    await running;
    t.ok("The history plan uses the delivered batch IDs, even when its response arrived first", same(planned, instructions) && r.paints.length === 1);
  }
  {
    const remote = conv(42);
    const r = build({ remote });
    await r.ctx.sync(r.view);
    const a = r.calls[0]?.args;
    t.ok("差分: 今持っている窓の続きだけを頼む（from は持っている件数 − TAIL・check・窓の頼み・live）",
      r.calls.length === 1 && r.calls[0].command === "loadSession" && a.from === 38 && typeof a.check === "number" && a.lazy === true && a.tail === WINDOW_MESSAGES && a.live === true && a.sessionId === "child-1",
      JSON.stringify(a));
    t.ok("差分: 大きい返事は bulk で頼む（主の静かな読み直しと同じ）", r.calls[0].bulk === true);
    t.ok("差分: つないだ結果は全量と同じ発言になり、画面（adopt → paint）に渡る", same(r.view.historyPane.messages, remote));
    const p = r.paints[0];
    t.ok("描き方: 静かな読み直し（quiet）・残す境目（plan。変わる前の側と読み直した側で adopt の前に決める）・取り置きの読み込みを渡す",
      p.quiet === true && p.plan && p.plan.next?.messages?.length === 42 && p.id === "child-1" && p.load && r.loads.isPending(p.load) === false);
    t.ok("順序: 読み込みを始める（begin）→ 頼む（cmd）→ 境目を決める（plan）→ 持ち物にする（adopt）→ 描く（paint）→ 仕上げ（finish・settle・目次）",
      r.order.join() === "begin,cmd,plan,adopt,paint,finish,settle,toc", r.order.join());
  }
  {
    // 手元の先頭がサーバーと違う: サーバーは全量を返し、全量に置き換える（差分の失敗の戻り先は主と同じ）
    const remote = conv(42);
    const pane = clone(remote.slice(0, 40)); pane[5] = { ...pane[5], text: "手元だけ違う" };
    const r = build({ remote, pane });
    await r.ctx.sync(r.view);
    t.ok("差分: 手元の履歴がサーバーと違えば全量を受けて置き換える（ライブで描いた仮の発言が混じった場合も同じ）", same(r.view.historyPane.messages, remote) && r.calls.length === 1);
  }
  {
    // 差分の件数が合わない: 全量を頼み直す（2 回目は頼みなし）
    const remote = conv(42);
    const r = build({ remote, serve: (body, args) => { const x = serveFrom(body, args); return "from" in x ? { ...x, total: x.total + 5 } : x; } });
    await r.ctx.sync(r.view);
    t.ok("差分: 件数が食い違えば、頼み直す（2 回目は from なし・bulk のまま）", r.calls.length === 2 && !("from" in r.calls[1].args) && r.calls[1].bulk === true && same(r.view.historyPane.messages, remote));
  }
  {
    // 持っている窓が空: 頼みは全量（from なし）
    const r = build({ remote: conv(10), pane: [] });
    await r.ctx.sync(r.view);
    t.ok("持っている窓が空なら、続きではなく窓を頼む", r.calls.length === 1 && !("from" in r.calls[0].args) && r.calls[0].args.lazy === true && r.calls[0].bulk === true);
  }
  {
    // 読み直す理由が無いとき（ライブで描いた行が無い）は頼まない。force は理由が無くても読む
    const quiet = build({ remote: conv(42), live: false });
    await quiet.ctx.sync(quiet.view);
    t.ok("ライブで描いた行も仮の発言も無ければ読み直さない", quiet.calls.length === 0 && quiet.order.length === 0);
    const middle = build({ remote: conv(80), live: true });
    middle.view.historyPane.next = 42;
    middle.view.log = { clientHeight: 600 };
    await middle.ctx.sync(middle.view);
    t.ok("途中の履歴にはライブの同期を反映しない", middle.calls.length === 0);
    await middle.ctx.sync(middle.view, { force: true });
    const latest = middle.calls[0]?.args;
    t.ok("途中から最新へ移るときは差分を飛ばして末尾だけ読む", latest?.exact && latest.tail === 4 && latest.from === undefined);
    const forced = build({ remote: conv(42), live: false });
    await forced.ctx.sync(forced.view, { force: true });
    t.ok("force: ライブで描いた行が無くても読み直す（手前の読み足しがつながらなかったとき）", forced.calls.length === 1 && forced.calls[0].args.from === 38);
  }

  // ---------------------------------------------------------------- 2. bulk と出来事の順序
  {
    // 読み込みを頼んだ後、返事（bulk）が遅れて届く。その間に届いた出来事は取り置かれ、スナップショットの後に streamSeq の順で 1 回ずつ流される
    const gate = makeGate();
    const r = build({ remote: conv(42), gate });
    const running = r.ctx.sync(r.view);
    await settle();
    const ev = (n) => ({ type: "text.delta", sessionId: "child-1", streamSeq: n, text: String(n) });
    const deferred = [ev(5), ev(6), ev(7)].map(e => r.loads.capture(e, "child-1"));
    t.ok("返事が届く前の出来事は取り置かれる（routeModalChild の capture が true を返し、実例は描かない）", deferred.every(x => x === true) && r.applied.length === 0);
    gate.open();
    await running;
    t.ok("返事が遅れても、出来事は 1 回ずつ streamSeq の順に流れる（スナップショットの 4・5 の後に 6・7。取り置きの 5 は重ならない）", r.applied.join() === "4,5,6,7", r.applied.join());
  }
  {
    // 流し直しの最中に届いた出来事も、取り置かれて同じ流しの中で順に描かれる
    const r = build({ remote: conv(42) });
    r.view.onApply = (ev, opts) => { if (ev.streamSeq === 4) r.loads.capture({ type: "text.delta", sessionId: "child-1", streamSeq: 6 }, "child-1"); };
    await r.ctx.sync(r.view);
    t.ok("流し直しの間に届いた出来事も、取り置かれて同じ流しの最後に描かれる", r.applied.join() === "4,5,6", r.applied.join());
  }
  {
    // ターンが終わる出来事が流し直しの間にあった（displayLoad.syncHistory）: もう 1 回読む（主の loadAndPaint の後と同じ）
    const r = build({ remote: conv(42) });
    let first = true;
    r.view.onApply = (ev, opts) => { if (first) { first = false; opts.load.syncHistory = true; } };
    await r.ctx.sync(r.view);
    await settle();
    t.ok("流し直しの間にターンが終わったら、読み直しをもう 1 回する（2 回目は止まる）", r.calls.length === 2 && r.order.filter(x => x === "begin").length === 2);
    t.ok("2 回目は 1 回目の結果の続きだけを頼む（差分）", r.calls[1].args.from === 40 && r.calls[1].bulk === true, JSON.stringify(r.calls[1]?.args));
  }

  // ---------------------------------------------------------------- 重なって呼ばれたとき・閉じたとき
  {
    const gate = makeGate();
    const r = build({ remote: conv(42), gate });
    const first = r.ctx.sync(r.view);
    await settle();
    void r.ctx.sync(r.view);   // 読んでいる間の呼び出し: 重ねず、あとで 1 回だけやり直す
    void r.ctx.sync(r.view);
    t.ok("読んでいる間に呼ばれても重ねない（頼みは 1 つ）", r.calls.length === 1 && r.mc.syncAgain === true);
    gate.open();
    await first;
    await settle();
    t.ok("終わったあと、やり直しは 1 回だけ", r.calls.length === 2);
  }
  {
    // 強制の読み直しが、読んでいる最中に呼ばれた: ライブの行が無くなっていても、終わったあとにもう 1 回読む
    const gate = makeGate();
    const r = build({ remote: conv(42), gate });
    const first = r.ctx.sync(r.view);
    await settle();
    r.knobs.live = false;                  // ライブの行は 1 回目で履歴に変わる
    void r.ctx.sync(r.view, { force: true });
    gate.open();
    await first;
    await settle();
    t.ok("強制の読み直しは、重なっても落とさず、ライブの行が無くなっていても 1 回読む", r.calls.length === 2);
    void r.ctx.sync(r.view);
    await settle();
    t.ok("強制の印は 1 回で下りる（次の普通の呼び出しは、ライブの行が無ければ読まない）", r.calls.length === 2);
  }
  {
    // 実例を閉じた（modalChild が替わった）あと返事が届いても、描かない
    const gate = makeGate();
    const r = build({ remote: conv(42), gate });
    const running = r.ctx.sync(r.view);
    await settle();
    r.ctx.modalChild = null;
    gate.open();
    await running;
    t.ok("閉じたあとに届いた返事は描かない（adopt も paint もしない）", !r.order.includes("adopt") && !r.order.includes("paint"));
  }

  await withReactHistory(async () => {
    const nodes = new Map();
    const $ = id => {
      if (!nodes.has(id)) nodes.set(id, document.createElement('div'));
      return nodes.get(id);
    };
    $('workDialog').open = true;
    const r = build({ remote: conv(40) });
    const view = { ...r.view, isInstructionEvent: () => false, setInstructions() {}, dispose() {},
      historyPane: { ...r.view.historyPane, loadAllOlder: () => r.order.push('older') },
    };
    let hooks;
    const ctx = {
      ...r.ctx, $, sessionStore: {}, bg: {}, modalChild: null, state: { current: 'parent', waitingCards: new Map() },
      panels: { openPanel() {} }, navNarrow: new window.EventTarget(), syncDialogPanels() {}, modalPresence: { report() {} },
      conversationSupport: { async watchModal() {} }, paintDetailHead() {}, syncWorkStop() {},
      async refreshOutbox() {}, itemAccount() {}, displayed: { clearShown() {} }, capsOf: () => ({}),
      mountHistoryView(options) { hooks = options.hooks; return view; },
      createTocRowsPresentation: () => () => {},
    };
    const detail = createClientWorkDetail(ctx);
    const { modalToc } = detail.mountChildNavigation();
    try {
      detail.openDetail({ key: 'task', source: 'task', group: 'agent', childId: 'child-1', instructionRevision: 0, live: true });
      const first = ctx.bg.view.firstPaint;
      const captured = detail.routeModalChild({ type: 'text.delta', sessionId: 'child-1', streamSeq: 6 });
      await first;
      const call = r.calls[0];
      t.ok('子を開いてから返事が来るまでの差分は履歴の直後に一度だけ描く',
        captured && same(r.applied, [4, 5, 6]) && same(r.order.filter(event => ['begin', 'cmd'].includes(event)), ['begin', 'cmd']), r.order.join());
      t.ok('ライブの子自身の末尾をまとめて頼む', call?.bulk && call.args.sessionId === 'child-1'
        && call.args.live && call.args.tail > 0 && call.args.tail < WINDOW_MESSAGES && call.args.exact && !('from' in call.args) && detail.workThread().classList.contains('live-child'));
      const readonly = createReadonlyHistory({ historyBodies: { commit() {} } }).readonlyThread([], { item: {} });
      t.ok('閲覧用にはライブの子の表示設定を付けない', !readonly.classList.contains('live-child'));
      modalToc.open();
      t.ok('子の目次を開くだけでは履歴を遡らない', !r.order.includes('older'));
      hooks.syncHistory();
      await settle();
      r.knobs.live = false;
      await hooks.select('child-1', { reload: true });
      t.ok('終了と強制更新のどちらも同じ子を読み直す', r.calls.length === 3 && r.calls.every(c => c.args.sessionId === 'child-1'));
    } finally {
      detail.disposeModalChild();
      modalToc.dispose();
    }
  })(t);

  for (const role of ['child', 'main']) await withReactHistory(async () => {
    const messages = conv(240);
    const reads = [];
    let stale = false, reload = 0, hold;
    const { view, pane, thread, log } = conversationView(role, {
      loadOlderHistory: async (_, request) => {
        reads.push(request);
        if (hold) await hold.promise;
        return stale ? { stale: true } : serveHistory({ messages }, { older: request, lazy: true });
      },
      select: (_, options) => { if (options.reload) reload++; },
    });
    let generation = 1, listNode;
    const nav = createThreadNav({ log, thread: () => thread, generation: () => generation });
    const toc = createConversationToc({
      thread, log, nav, narrow: new window.EventTarget(), preview: { openPanel() {}, panelOpen: () => false },
      createRows: list => rows => (listNode = list).replaceChildren(...rows.map(row => {
        const button = document.createElement('button');
        button.className = 'toc-row';
        button.dataset.id = row.id;
        button.textContent = row.title;
        return button;
      })),
    });
    const tail = { base: 200, messages: messages.slice(200), presents: [] };
    try {
      view.prepare({});
      view.adopt(tail);
      const result = await view.paint(tail, { id: 'target' });
      pane.flushBackfill();
      Object.defineProperty(log, 'clientHeight', { value: 500 });
      Object.defineProperty(log, 'scrollHeight', { value: 2400 });
      view.finish(result, {});
      t.ok('画面外は仮の高さに残し末尾を先に確定する',
        thread.querySelector('.mw[data-key="m:239"].height-ready') && thread.querySelector('.mw[data-key="m:200"]:not(.height-ready)'));
      toc.open();
      await settle();
      t.ok(role + ' の目次を開いても本文の窓を動かさない', reads[0]?.toc && pane.base === 200);
      // 行の実寸がない試験では次の描画で不足分の取得が始まる。移動の応答を直接待って判定する。
      const seek = pane.seek;
      let moved;
      pane.seek = target => (moved = seek(target));
      listNode.querySelector('.toc-row').click();
      pane.seek = seek;
      t.ok(role + ' の最初の発言の前後だけへ移動できる',
        await moved && reads.some(r => r.around) && pane.base === 0 && pane.messages.length < 10);
      generation++;
      log.scrollTop = 0;
      await new Promise(requestAnimationFrame);
      t.ok('別の会話に切り替えると以前の位置に引き戻さない', log.scrollTop === 0);
      view.prepare({});
      view.adopt(tail);
      stale = true;
      t.ok('境界が変わったら窓を読み直す', !(await pane.loadOlder()) && reload === 1);
      stale = false;
      hold = Promise.withResolvers();
      const count = reads.length;
      const pending = pane.loadOlder();
      view.dispose();
      hold.resolve();
      t.ok('閉じた後の応答を捨て、次を読まない', !(await pending) && pane.base === 200 && !(await pane.loadOlder()) && reads.length === count + 1);
    } finally {
      toc.dispose();
      view.dispose();
    }
  })(t);
  // ---- React 側の作業詳細（createWorkDetail / conversationSupport.childTimeline）も末尾の 1 窓だけを読み、遡りの口（loadOlder）を渡す
  {
    const { createConversationSupportOperations } = await import("../../web/ui/data/conversation-support.mjs");
    const { createWorkDetail } = await import("../../web/work-detail.mjs");
    const { WINDOW_MESSAGES, WINDOW_BYTES } = await import("../../web/history-sync.mjs");
    const calls = [];
    const ops = createConversationSupportOperations((cmd, args, opts) => {
      calls.push([cmd, args, opts ?? null]);
      return Promise.resolve({ messages: [], base: 0, total: 0 });
    });
    await ops.childTimeline("c-tail", { window: true, bulk: true });
    await ops.childTimeline("c-tail", { older: { before: 250, count: 50, bytes: 262144 }, bulk: true });
    await ops.childTimeline("c-plain");
    t.ok("conversationSupport.childTimeline({ window: true, bulk: true }) は末尾 1 窓（tail・tailBytes・lazy・bulk）を頼む",
      calls[0][0] === "loadSession" && calls[0][1].sessionId === "c-tail" && calls[0][1].live === true
      && calls[0][1].lazy === true && calls[0][1].lazyInput === true
      && calls[0][1].tail === WINDOW_MESSAGES && calls[0][1].tailBytes === WINDOW_BYTES
      && calls[0][2]?.bulk === true);
    t.ok("conversationSupport.childTimeline({ older, bulk: true }) は上への遡り（older）を頼む",
      calls[1][0] === "loadSession" && calls[1][1].sessionId === "c-tail" && calls[1][1].lazy === true && calls[1][1].older?.before === 250
      && calls[1][2]?.bulk === true);
    t.ok("引数なしの childTimeline は従来の live 読み互換を保つ",
      calls[2][0] === "loadSession" && calls[2][1].sessionId === "c-plain" && calls[2][1].live === true && calls[2][1].tail === undefined);

    // サブエージェントの面の読み込み（窓・続き・遡り）も、子のモーダルと同じく大きい返事を WS の外（bulk）で受ける
    calls.length = 0;
    await ops.loadSubagent("p-1", "a-1", { tail: WINDOW_MESSAGES, tailBytes: WINDOW_BYTES });
    await ops.loadSubagent("p-1", "a-1", { older: { before: 120, presentBefore: 0, count: 50, bytes: 262144 } });
    t.ok("conversationSupport.loadSubagent は窓と遡りを bulk で頼む",
      calls.length === 2 && calls.every(([cmd, args, opts]) => cmd === "loadSubagent" && args.sessionId === "p-1" && args.agentId === "a-1" && opts?.bulk === true)
      && calls[0][1].window?.tail === WINDOW_MESSAGES && calls[1][1].window?.older?.before === 120, JSON.stringify(calls));

    const readCalls = [];
    let mountedTarget = null;
    const detailOps = {
      childTimeline: (id, opt) => { readCalls.push([id, opt ?? null]); return Promise.resolve({ messages: [{ text: "tail" }], base: 250, total: 300 }); },
      instructions: async () => ({ instructions: [] }),
      watchModal: async () => {},
    };
    const wd = createWorkDetail({
      operations: detailOps,
      mountHistory: (_host, target) => {
        mountedTarget = target;
        return { setSnapshot() {}, update() {}, onEvent() {}, dispose() {} };
      },
      mountComposer: () => ({ update() {}, onEvent() {}, dispose() {} }),
      mountRightPanel: () => ({ dispose() {} }),
      mountCommand: () => ({ dispose() {} }),
      currentSession: () => "parent",
      onHostTree: () => {},
      onStatus: () => {},
      hold: () => {},
    });
    wd.select({ key: "t:1", source: "task", group: "agent", taskId: "t1", childId: "c1", live: true }, { history: {}, frame: {}, composer: {}, rightPanel: {} });
    await wd.waitForDetail("t:1");
    t.ok("createWorkDetail は子の読み込みに { window: true, bulk: true } を渡し、全文を読まない",
      readCalls[0]?.[0] === "c1" && readCalls[0]?.[1]?.window === true && readCalls[0]?.[1]?.bulk === true, JSON.stringify(readCalls));
    await mountedTarget?.loadOlder?.({ before: 250, count: 50, bytes: 262144 }, { bulk: true });
    t.ok("createWorkDetail は mountHistory に上へ遡る loadOlder の口を渡す",
      readCalls[1]?.[0] === "c1" && readCalls[1]?.[1]?.older?.before === 250 && readCalls[1]?.[1]?.bulk === true, JSON.stringify(readCalls));
    wd.dispose();
  }

  // ---- 完了した子の詳細（client の taskThread）も末尾の 1 窓で読み、2 回目は続きだけ・筋は前の行を残して当てる。上へ巻いたら手前を読む
  {
    const { N } = await import("../lib/dom-stub.mjs");
    const msgs = Array.from({ length: 12 }, (_, i) => ({
      role: i % 2 === 0 ? "user" : "assistant", uuid: `q${i}`, text: `本文 ${i}`,
      at: new Date(Date.UTC(2026, 10, 15, 0, i)).toISOString(),
    }));
    const body = new N("div");
    body.scrollHeight = 1000; body.clientHeight = 500; body.scrollTop = 0;
    body.getBoundingClientRect = () => ({ top: 0, bottom: 500, height: 500 });
    const view = { key: "t:9", item: null };
    const calls = [];
    const threads = [];
    let reply = { messages: msgs, presents: [], base: 0, presentBase: 0, total: 12 };
    const detail = createClientWorkDetail({
      $: (id) => id === "workBody" ? body : id === "workDialog" ? { open: true, dataset: {} } : new N("div"),
      bg: { view },
      state: { waitingCards: new Map(), current: "root" },
      conversationSupport: {
        instructions: async () => ({ instructions: [] }),
        childTimeline: (id, opt) => { calls.push(["childTimeline", id, opt ?? null]); return Promise.resolve(reply); },
        watchModal: async () => {},
      },
      loadHistory: (args, prev, opts) => { calls.push(["loadHistory", args.sessionId, prev, opts]); return Promise.resolve(reply); },
      readonlyThread: (messages, opts) => { const th = new N("div"); threads.push({ messages, opts, th }); return th; },
      workComposer: { offerDraft() {} },
      syncDialogPanels: () => {},
      modalPresence: { report() {}, reset() {} },
    });
    const item = { source: "task", group: "agent", taskId: "task-9", childId: "child-9", backend: "claude", live: false, request: "お願いします" };
    view.item = item;
    const prevRaf = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = (fn) => { fn(); return 1; };
    try {
      await detail.taskThread(item);
      t.ok("taskThread: 開くときは末尾の 1 窓を頼む（全量の childTimeline を読まない）",
        calls[0]?.[0] === "loadHistory" && calls[0][1] === "child-9" && calls[0][2] === null
        && calls[0][3]?.window === true && calls[0][3]?.bulk === true && !calls.some(c => c[0] === "childTimeline"),
        JSON.stringify(calls));
      const first = threads[0]?.opts;
      t.ok("taskThread: 最初は頼み文を添えた筋を、前に描いた筋なし（into なし）で描く",
        first?.base === 0 && first?.prompt === "お願いします" && first?.sessionId === "child-9" && first?.reuse === true && first?.into === null,
        JSON.stringify({ base: first?.base, prompt: first?.prompt, into: first?.into }));

      // 2 回目: 持っている窓の続きだけを頼み、筋は前のものを into に渡す（行を作り直さない）
      body.append(threads[0].th);
      reply = { messages: msgs.slice(6).concat([{ role: "assistant", uuid: "qnew", text: "あとから", at: msgs[11].at }]), presents: [], base: 6, presentBase: 0, total: 13 };
      await detail.taskThread(item);
      const again = calls[1];
      t.ok("taskThread: 2 回目は持っている窓を添えて続きだけを頼む",
        again?.[0] === "loadHistory" && again[1] === "child-9" && again[2]?.base === 0 && again[2]?.messages?.length === 12
        && again[3]?.window === true && again[3]?.bulk === true, JSON.stringify(again?.slice?.(1)));
      const second = threads[1]?.opts;
      t.ok("taskThread: 2 回目は前の筋（into）へ当て、窓の途中なので頼み文は添えない",
        second?.base === 6 && second?.prompt === null && second?.into === threads[0].th && second?.reuse === true
        && threads[1].messages.length === 7, JSON.stringify({ base: second?.base, prompt: second?.prompt, into: !!second?.into, n: threads[1]?.messages?.length }));
      t.ok("taskThread: view は今描いた窓と筋を持つ（次回の続きと遡りの手がかり）",
        view.task?.childId === "child-9" && view.task?.base === 6 && view.taskThread === threads[1].th);

      // 上へ巻いたら、窓の手前（before = 窓の先頭）を 1 まとまり読んで、前の筋へ足す
      body.replaceChildren(threads[1].th);
      const olderReply = { older: true, messages: msgs.slice(0, 6), presents: [], base: 0, presentBase: 0, until: 6, presentUntil: 0, total: 13 };
      const beforeOlder = calls.length;
      const prevTimeline = detail.taskThread;
      reply = olderReply;
      // taskPull は paintTask が作る。上へのホイールで手前を読む
      body.dispatchEvent({ type: "wheel", deltaY: -1 });
      await new Promise((r) => setTimeout(r, 10));
      const olderCall = calls.slice(beforeOlder).find(c => c[0] === "childTimeline");
      t.ok("taskThread: 上へ巻いたら窓の手前を 1 まとまり読む（before は窓の先頭）",
        olderCall?.[1] === "child-9" && olderCall[2]?.older?.before === 6 && olderCall[2]?.older?.count > 0
        && olderCall[2]?.older?.check && olderCall[2]?.bulk === true, JSON.stringify(olderCall));
      const third = threads[2]?.opts;
      t.ok("taskThread: 手前を足したら、前の筋へ当てて窓の先頭を下げる（見ていた行は作り直さない）",
        third?.base === 0 && third?.into === threads[1].th && third?.splits?.includes(6) && threads[2].messages.length === 13,
        JSON.stringify({ base: third?.base, into: !!third?.into, splits: third?.splits, n: threads[2]?.messages?.length }));
      t.ok("taskThread は遡りの読み直しの口を持ったまま", typeof prevTimeline === "function");
    } finally {
      globalThis.requestAnimationFrame = prevRaf;
    }
  }

  // ---- 上へ遡る paintOlder で、oldBase より前へ移る追加の指示行を正しい時系列位置へ描き直す
  {
    const { createConversationView } = await import("../../web/conversation-view.mjs");
    const { N } = await import("../lib/dom-stub.mjs");
    class Row extends N {
      matches(sel) {
        const tokens = sel.trim().match(/:not\([^)]*\)|\.[\w-]+|\[[\w-]+(?:="[^"]*")?\]|[a-z]+/gi) ?? [];
        return tokens.every(tok => {
          if (tok.startsWith(":not(")) return !this.matches(tok.slice(5, -1));
          if (tok.startsWith(".")) return this._classes().includes(tok.slice(1));
          if (tok.startsWith("[")) {
            const m = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(tok);
            return m ? (m[2] !== undefined ? this.attrs[m[1]] === m[2] : m[1] in this.attrs) : false;
          }
          return this.tagName === tok.toUpperCase();
        });
      }
      querySelectorAll(sel) {
        const parts = sel.replace(/^:scope\s*>?\s*/, "").trim().split(/\s*>\s*|\s+/);
        const direct = /^:scope\s*>/.test(sel);
        const out = [];
        const walk = (n, depth) => {
          for (const c of n.children) {
            if (this.matches.call(c, parts.at(-1))) out.push(c);
            if (!direct || depth > 0) walk(c, depth + 1);
          }
        };
        walk(this, 0);
        return out;
      }
      querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
      get nextElementSibling() {
        if (!this.parent) return null;
        const sibs = this.parent.children;
        return sibs[sibs.indexOf(this) + 1] ?? null;
      }
      getBoundingClientRect() { return { top: 0, bottom: 20, height: 20, left: 0, right: 100, width: 100 }; }
    }
    const mk = (tag, cls) => { const n = new Row(tag); if (cls) n.className = cls; return n; };
    const thread = mk("div", "thread");
    const spine = mk("svg", "spine");
    thread.append(spine);
    const log = mk("div", "log");
    const frame = mk("div", "frame");
    log.scrollHeight = 1000; log.clientHeight = 500; log.scrollTop = 0;
    const allMsgs = Array.from({ length: 12 }, (_, i) => ({
      role: i % 2 === 0 ? "user" : "assistant",
      text: i === 2 ? "途中の指示" : `本文 ${i}`,
      uuid: `m${i}`,
      at: new Date(Date.UTC(2026, 8, 29, 0, i)).toISOString(),
    }));
    const inst = { id: "early-1", text: "途中の指示", at: Date.parse(allMsgs[2].at), state: "delivered", nativeId: "m2" };
    const { joinOlder, serveOlder } = await import("../../web/history-sync.mjs");
    const loadOlderHistory = async (_id, req) => serveOlder({ messages: allMsgs, presents: [] }, req, true);
    const hookMap = {
      userMsg: (text) => { const m = mk("div", "m user"); const w = mk("div", "who"); w.append(mk("span")); const b = mk("div", "body"); b.textContent = text; m.append(w, b); return m; },
      aiMsg: (m) => { const r = mk("div", "m ai"); r.textContent = m?.text ?? ""; return r; },
      historyRow: (m) => { const r = mk("div", "m"); r.textContent = m?.text ?? ""; return r; },
      renderPresent: () => mk("div", "m"),
      spine: () => mk("svg", "spine"),
      mountHistoryBodies: undefined,
      historyBodies: {
        assistant(target, text) {
          const body = mk("div", "body");
          body.dataset.raw = text;
          body.textContent = text;
          target.append(body);
        },
        older() {},
        commit() {},
      },
      isBusy: () => false, isLoadingSession: () => false, isEditing: () => false,
      currentSession: () => "c-inst", backendVocab: () => null,
      loadOlderHistory, joinOlder,
      settle: (fn) => fn?.(), schedule: (fn) => fn(), cancelFrame: () => {},
      onViewport: () => () => {}, resizeComposer: () => () => {},
      clearRunningTools: () => {}, updateRunningCount: () => {}, syncToolExpandAll: () => {}, updateBranches: () => {}, syncEdit: () => {},
    };
    const cv = createConversationView({
      sessionId: "c-inst", role: "child", log, thread, frame,
      hooks: new Proxy(hookMap, { get: (t, k) => (k in t ? t[k] : () => undefined) }),
    });
    cv.setInstructions([inst]);
    const tailData = { messages: allMsgs.slice(8), presents: [], base: 8, total: 12, presentBase: 0 };
    cv.adopt(tailData);
    await cv.paint(tailData, { id: "c-inst" });
    const rowProto = Object.getPrototypeOf(thread.children.find(c => c.dataset?.key));
    const hadRect = Object.hasOwn(rowProto, "getBoundingClientRect");
    const prevRect = rowProto.getBoundingClientRect;
    const hadNext = Object.hasOwn(rowProto, "nextElementSibling");
    const prevNext = Object.getOwnPropertyDescriptor(rowProto, "nextElementSibling");
    const prevRaf = globalThis.requestAnimationFrame;
    const prevCaf = globalThis.cancelAnimationFrame;
    globalThis.requestAnimationFrame = () => 1;
    globalThis.cancelAnimationFrame = () => {};
    rowProto.getBoundingClientRect = () => ({ top: 0, bottom: 20, height: 20, left: 0, right: 100, width: 100 });
    Object.defineProperty(rowProto, "nextElementSibling", {
      configurable: true,
      get() {
        const sibs = this.parent?.children;
        return sibs ? sibs[sibs.indexOf(this) + 1] ?? null : null;
      },
    });
    try {
      await cv.historyPane.loadOlder({ count: 8 });
      const keys = [...thread.children].map(c => c.dataset?.key).filter(Boolean);
      const expected = ["m:0", "m:1", "instruction:early-1", "m:3", "m:4", "m:5", "m:6", "m:7", "m:8", "m:9", "m:10", "m:11"];
      t.ok("遡り後の追加の指示行は古い範囲（m:1 と m:3 の間）に並び、oldBase（m:8）に留まらない",
        JSON.stringify(keys) === JSON.stringify(expected), JSON.stringify(keys));
    } finally {
      if (hadRect) rowProto.getBoundingClientRect = prevRect; else delete rowProto.getBoundingClientRect;
      if (hadNext && prevNext) Object.defineProperty(rowProto, "nextElementSibling", prevNext); else delete rowProto.nextElementSibling;
      globalThis.requestAnimationFrame = prevRaf;
      globalThis.cancelAnimationFrame = prevCaf;
      cv.dispose();
    }

    // ---- 開いた直後は手前を読まない。人が上へ巻いたとき（ホイール・スクロールバー）だけ読む
    // 窓が短く、末尾にいても先頭から 900px 以内（OLDER_REACH）の会話。前は描き終えた直後に手前を読み、古い行が上に足されていた
    const pane = (name) => {
      const thread2 = mk("div", "thread");
      thread2.append(mk("svg", "spine"));
      const log2 = mk("div", "log");
      let top = 0;
      Object.defineProperty(log2, "scrollTop", { configurable: true, get: () => top, set: (v) => { top = Math.max(0, Math.min(v, 100)); } });
      log2.scrollHeight = 600; log2.clientHeight = 500;
      const reads = [];
      const view = createConversationView({
        sessionId: name, role: "child", log: log2, thread: thread2, frame: mk("div", "frame"),
        hooks: new Proxy({ ...hookMap, currentSession: () => name, loadOlderHistory: (id, req) => { reads.push(req.before); return loadOlderHistory(id, req); } },
          { get: (t, k) => (k in t ? t[k] : () => undefined) }),
      });
      return { view, log: log2, reads };
    };
    const frames = [];
    const runFrames = () => { for (let i = 0; i < 200 && frames.length; i++) frames.shift()?.(); };
    const prevRaf2 = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = (cb) => { frames.push(cb); return frames.length; };
    rowProto.getBoundingClientRect = () => ({ top: 0, bottom: 20, height: 20, left: 0, right: 100, width: 100 });
    Object.defineProperty(rowProto, "nextElementSibling", {
      configurable: true,
      get() {
        const sibs = this.parent?.children;
        return sibs ? sibs[sibs.indexOf(this) + 1] ?? null : null;
      },
    });
    const opened = async (name) => {
      const p = pane(name);
      const tail = { messages: allMsgs.slice(8), presents: [], base: 8, total: 12, presentBase: 0 };
      p.view.adopt(tail);
      const res = await p.view.paint(tail, { id: name });
      p.view.finish(res, {});   // 開くときの道（work-detail の openLiveChild）と同じ: 末尾へ送り、手前の読み足しの見張りを始める
      for (let i = 0; i < 5; i++) { runFrames(); await new Promise((r) => setTimeout(r, 30)); }   // 末尾への送り・手前の小分けの描き足し（idle）を終える
      return p;
    };
    try {
      const a = await opened("c-pull-wheel");
      t.ok("開いて描き終えても、人が巻くまで手前（窓の前）を読まない", a.reads.length === 0 && a.log.scrollTop <= 900, JSON.stringify(a.reads));
      a.log.scrollTop = 0;
      a.log.dispatchEvent({ type: "scroll" });
      a.log.dispatchEvent({ type: "wheel", deltaY: 40 });
      runFrames();
      t.ok("画面が自分で上へ動いた・下へのホイールでは、手前を読まない", a.reads.length === 0, JSON.stringify(a.reads));
      a.log.dispatchEvent({ type: "wheel", deltaY: -40 });
      await new Promise((r) => setTimeout(r, 30));
      runFrames();
      t.ok("上へのホイールで、窓の手前を 1 回読む", a.reads.length === 1 && a.reads[0] === 8, JSON.stringify(a.reads));
      a.view.dispose();

      const b = await opened("c-pull-bar");
      b.log.scrollTop = 100;
      b.log.dispatchEvent({ type: "scroll" });
      b.log.dispatchEvent({ type: "pointerdown", target: b.log });   // スクロールバーを掴む（log 自身に当たる）
      b.log.scrollTop = 20;
      b.log.dispatchEvent({ type: "scroll" });
      await new Promise((r) => setTimeout(r, 30));
      t.ok("スクロールバーを掴んで上へ動かしたら、窓の手前を読む", b.reads.length === 1, JSON.stringify(b.reads));
      b.view.dispose();
    } finally {
      if (hadRect) rowProto.getBoundingClientRect = prevRect; else delete rowProto.getBoundingClientRect;
      if (hadNext && prevNext) Object.defineProperty(rowProto, "nextElementSibling", prevNext); else delete rowProto.nextElementSibling;
      globalThis.requestAnimationFrame = prevRaf2;
    }
  }

  // ---- ターンの終わりの描き直し（#469）: 変わらない行は同じ DOM のまま残し、変わった行と足した行だけ描く
  {
    const { createConversationView } = await import("../../web/conversation-view.mjs");
    const { N } = await import("../lib/dom-stub.mjs");
    class Row extends N {
      matches(sel) {
        const tokens = sel.trim().match(/:not\([^)]*\)|\.[\w-]+|\[[\w-]+(?:="[^"]*")?\]|[a-z]+/gi) ?? [];
        return tokens.every(tok => {
          if (tok.startsWith(":not(")) return !this.matches(tok.slice(5, -1));
          if (tok.startsWith(".")) return this._classes().includes(tok.slice(1));
          if (tok.startsWith("[")) {
            const m = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(tok);
            return m ? (m[2] !== undefined ? this.attrs[m[1]] === m[2] : m[1] in this.attrs) : false;
          }
          return this.tagName === tok.toUpperCase();
        });
      }
      querySelectorAll(sel) {
        const parts = sel.replace(/^:scope\s*>?\s*/, "").trim().split(/\s*>\s*|\s+/);
        const direct = /^:scope\s*>/.test(sel);
        const out = [];
        const walk = (n, depth) => {
          for (const c of n.children) {
            if (this.matches.call(c, parts.at(-1))) out.push(c);
            if (!direct || depth > 0) walk(c, depth + 1);
          }
        };
        walk(this, 0);
        return out;
      }
      querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
      getBoundingClientRect() { return { top: 0, bottom: 20, height: 20, left: 0, right: 100, width: 100 }; }
    }
    const mk = (tag, cls) => { const n = new Row(tag); if (cls) n.className = cls; return n; };
    const thread = mk("div", "thread");
    thread.append(mk("svg", "spine"));
    const log = mk("div", "log");
    log.scrollHeight = 1000; log.clientHeight = 500; log.scrollTop = 0;
    const hookMap = {
      userMsg: (text) => { const m = mk("div", "m user"); const w = mk("div", "who"); w.append(mk("span")); const b = mk("div", "body"); b.textContent = text; m.append(w, b); return m; },
      aiMsg: (m) => { const r = mk("div", "m ai"); r.textContent = m?.text ?? ""; return r; },
      historyRow: (m) => { const r = mk("div", "m"); r.textContent = m?.text ?? ""; return r; },
      renderPresent: () => mk("div", "m"), spine: () => mk("svg", "spine"),
      historyBodies: { assistant(t, text) { const b = mk("div", "body"); b.dataset.raw = text; b.textContent = text; t.append(b); }, older() {}, commit() {} },
      isBusy: () => false, isLoadingSession: () => false, isEditing: () => false,
      currentSession: () => "c-turn", backendVocab: () => null,
      settle: (fn) => fn?.(), schedule: (fn) => fn(), cancelFrame: () => {},
      onViewport: () => () => {}, resizeComposer: () => () => {},
      clearRunningTools: () => {}, updateRunningCount: () => {}, syncToolExpandAll: () => {}, updateBranches: () => {}, syncEdit: () => {},
    };
    const view = createConversationView({
      sessionId: "c-turn", role: "child", log, thread, frame: mk("div", "frame"),
      hooks: new Proxy(hookMap, { get: (t, k) => (k in t ? t[k] : () => undefined) }),
    });
    const prevRaf = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = () => 1;
    try {
      const msgs = Array.from({ length: 12 }, (_, i) => ({
        role: i % 2 === 0 ? "user" : "assistant", uuid: `t${i}`, text: i === 4 ? "途中の指示" : `本文 ${i}`,
        at: new Date(Date.UTC(2026, 10, 15, 0, i)).toISOString(),
      }));
      const inst = { id: "turn-1", text: "途中の指示", at: Date.parse(msgs[4].at), state: "delivered", nativeId: msgs[4].uuid };
      view.setInstructions([inst]);
      const data1 = { messages: msgs, presents: [], base: 0, total: 12, presentBase: 0 };
      view.adopt(data1);
      const res = await view.paint(data1, { id: "c-turn" });
      view.finish(res, {});
      const painted = () => new Map([...thread.children].filter(c => c.dataset?.h && c.dataset?.key).map(c => [c.dataset.key, c]));
      const before = painted();
      t.ok("準備: 12 発言と途中の指示の行が描けている（届いた発言の行は指示の行に置き換わる）", before.size === 12 && before.has("instruction:turn-1") && !before.has("m:4"), JSON.stringify([...before.keys()]));

      const msgs2 = msgs.map((m, i) => i === 10 ? { ...m, text: "本文 10（確定）" } : m);
      msgs2.push({ role: "assistant", uuid: "t-new", text: "ターンの終わりの答え", at: new Date(Date.UTC(2026, 10, 15, 1, 0)).toISOString() });
      const data2 = { messages: msgs2, presents: [], base: 0, total: 13, presentBase: 0 };
      const plan = view.planFor(data2);                 // adopt の前（syncModalChildHistory と同じ）
      view.adopt(data2);
      const res2 = await view.paint(data2, { id: "c-turn", quiet: true, plan });
      view.finish(res2, { quiet: true });
      const after = painted();
      const kept = [...before].filter(([k, node]) => after.get(k) === node).map(([k]) => k);
      const fresh = [...after.keys()].filter(k => !kept.includes(k));
      t.ok("ターンの終わり: 残す境目（plan）があり、先頭から変わらない行は同じ DOM のまま残る", plan && plan.keepItems > 0 && kept.length >= 10, `keepItems=${plan?.keepItems} kept=${kept.length}`);
      t.ok("ターンの終わり: 描き直すのは変わった行と足した行だけ（残した行を全部描き直さない）", fresh.length <= 3 && fresh.includes("m:10") && fresh.includes("m:12"), JSON.stringify(fresh));
      t.ok("ターンの終わり: 途中の指示の行も残る（子の筋の添字がずれない）", kept.includes("instruction:turn-1"), JSON.stringify([...after.keys()]));
      t.ok("ターンの終わり: 行の並びは全量を描いたときと同じ", JSON.stringify([...after.keys()]) === JSON.stringify(["m:0", "m:1", "m:2", "m:3", "instruction:turn-1", "m:5", "m:6", "m:7", "m:8", "m:9", "m:10", "m:11", "m:12"]), JSON.stringify([...after.keys()]));
    } finally {
      globalThis.requestAnimationFrame = prevRaf;
      view.dispose();
    }
  }
}
