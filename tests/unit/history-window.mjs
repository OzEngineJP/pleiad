// 会話を開く速さの純粋な部分。
//   - 窓（末尾の発言だけ）の切り方・提示の本文の印・遡り（older）・窓の差分。つないだ結果は全量と同じ。古い相手とは今までの形でやりとりする
//   - 画面で末尾を先に描き、手前の発言へ移動する。
// サーバーを起動して量と本文の取り方を確かめる試験は tests/unit/server-history-window.mjs。ブラウザーでの位置のずれは tests/browser/history-window.cjs
import { createClientWorkSupport } from "../../web/work-side.mjs";
import { conversationView } from "../lib/conversation-page.mjs";
import { withReactHistory } from "../lib/history-react.mjs";
import { createMainConversationSelection } from "../../web/ui/data/conversation-writes.mjs";
import { createSessionLoads } from "../../web/session-stream.mjs";
import { createSessionStore } from "../../web/session-store.mjs";
import { buildItems } from "../../web/timeline.mjs";
import {
  readHistoryUpdate, serveHistory, serveFrom, serveOlder, joinReply, joinOlder, keepDepth, syncRequest, windowStart, presentBaseFor, stubPresent, messageSig, anchorSig, presentSig, subagentCalls, subagentToolSet,
  WINDOW_MESSAGES, WINDOW_BYTES, LAZY_MIN,
} from "../../web/history-sync.mjs";

export const name = "history-window";
export const title = "会話の窓: 末尾だけ運び、本文は印、遡りでつなぐと全量と同じ。古い相手とは今までの形。手前は後から足す";

const at = n => new Date(Date.UTC(2026, 8, 29, 0, n)).toISOString();
const clone = x => JSON.parse(JSON.stringify(x));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** 人と AI が交互に並ぶ n 件 */
const conversation = n => Array.from({ length: n }, (_, i) => i % 2 === 0
  ? { uuid: `u${i}`, role: "user", text: `質問 ${i}`, at: at(i) }
  : { uuid: `a${i}`, role: "assistant", text: `答え ${i}`, at: at(i), toolCalls: [{ id: `t${i}`, name: "Read", input: { file: `f${i}` }, result: { text: `結果 ${i}`, isError: false } }] });
const bigHtml = i => `<div>${`図の中身 ${i} `.repeat(400)}</div>`;
/** 時刻で並ぶ（どの発言にも結び付かない）大きい提示 k 件 */
const presentsOf = (k, every = 17) => Array.from({ length: k }, (_, i) => ({ kind: "visualization", id: `v${i}`, at: at(i * every + 1), content: i % 5 === 4 ? "<p>小</p>" : bigHtml(i), reference: `visualize{"path":"/tmp/${i}.html"}`, by: "ai" }));

export default async function (t) {
  // ---------------------------------------------------------------- 窓の切り方
  const long = conversation(400);
  {
    const large = 'x'.repeat(100000);
    const payload = {
      messages: [{ role: 'assistant', uuid: 'a', toolCalls: [{ id: 'tool', name: 'Read', input: {}, result: { text: large } }] }],
      presents: [{ kind: 'visualization', content: '<div>' + large + '</div>' }, { kind: 'image', dataUri: 'data:image/png;base64,' + large }],
    };
    const page = serveHistory(payload, { tail: 1, exact: true, lazyInput: true, lazy: true });
    const bytes = data => Buffer.byteLength(JSON.stringify(data));
    const sig = page.messages[0].toolCalls[0].resultSig;
    const full = serveHistory(payload, { older: { result: { index: 0, id: 'tool', sig } } });
    const previous = serveHistory(payload, { tail: 20, lazyInput: true, lazy: true });
    t.ok('画面外の出力・HTML・画像は印だけを送り、指定した出力だけを後で読める',
      bytes(previous) > 100000 && bytes(page) < 500 && full.result.text === large && page.presents.every(p => p.lazy));
    const part = serveHistory({ messages: long }, { older: { around: { uuid: 'missing', at: at(100) }, count: 500 } });
    const after = { after: part.next, check: anchorSig(part.messages.at(-1)), count: 2 };
    const more = serveHistory({ messages: long }, { older: after });
    t.ok('発言が消えても時刻で復元し、上限を守り、次の発言から続ける',
      part.target === 100 && part.messages.length === 64 && more.messages[0] === long[part.next] && more.messages.length === 2);
    t.ok('履歴が入れ替わったら継ぎ足さない', serveHistory({ messages: long.slice(1) }, { older: after }).stale);
    const toc = serveHistory({ messages: long }, { older: { toc: { count: 3, cursor: 1, newestFirst: true } } });
    t.ok('目次は指定した順で抜粋だけを返す', toc.rows.length === 3 && toc.rows[0].uuid === 'u396' && toc.cursor === 4 && !toc.messages);
  }
  const start = windowStart(long, WINDOW_MESSAGES);
  t.ok("窓: 最後の WINDOW_MESSAGES 件が入る範囲で、最初が人の発言", start <= 400 - WINDOW_MESSAGES && 400 - start <= WINDOW_MESSAGES + 20 && long[start].role === "user", `start ${start}`);
  t.ok("窓: 人の発言が続く会話で、窓の最初が AI の発言なら手前の人の発言まで寄せる", windowStart(conversation(11), 4) % 2 === 0);
  t.ok("窓: 短い会話は全部（start = 0）", windowStart(conversation(30), 50) === 0);
  const heavy = long.map((m, i) => i >= 380 ? { ...m, text: "あ".repeat(4000) } : m);
  const byBytes = windowStart(heavy, 50, 20_000);
  t.ok("窓: 大きさの目安（bytes）に当たったら件数に届かなくても止める。ただし最低 6 件は運ぶ", 400 - byBytes < 20 && 400 - byBytes >= 6, `${400 - byBytes} 件`);
  t.ok("窓: 頼みの件数が壊れていても数え切らない（上限）", windowStart(long, 10 ** 9) === 0 && windowStart(long, -5) >= 0);
  // 頭寄せのさかのぼりにも容量の上限（頼んだ bytes。無ければ WINDOW_BYTES）。大きい AI の発言が続くときは超えてさかのぼらず、AI 頭の窓を許す
  const fatBack = conversation(40);
  for (const i of [33, 34, 35, 37]) fatBack[i] = { ...fatBack[i], role: "assistant", text: "あ".repeat(200_000) };
  const fatStart = windowStart(fatBack, 5, 250_000);
  t.ok("窓: さかのぼりが頼んだ大きさを超えるなら寄せをやめ、窓の頭は AI の発言のまま", fatBack[fatStart].role === "assistant" && fatStart === 34, `start ${fatStart}`);
  t.ok("窓: 寄せで足した分は頼んだ大きさの中（次の 1 件を足すと超える分は足さない）", JSON.stringify(fatBack.slice(fatStart, 35)).length <= 250_000);
  const smallBack = conversation(40).map((m, i) => [33, 34, 35].includes(i) ? { ...m, role: "assistant" } : m);
  t.ok("窓: さかのぼりが容量内なら今までどおり人の発言まで寄せる・bytes を頼まなければ WINDOW_BYTES が上限", windowStart(smallBack, 5, 250_000) === 32 && windowStart(fatBack, 5) === windowStart(fatBack, 5, WINDOW_BYTES));

  // ---------------------------------------------------------------- 提示の本文の印
  const small = { kind: "visualization", content: "<p>x</p>" }, big = { kind: "visualization", content: "x".repeat(LAZY_MIN), caption: "図" };
  t.ok("印: 小さい本文はそのまま（同じオブジェクト）", stubPresent(small, 3) === small);
  const stub = stubPresent(big, 7);
  t.ok("印: 大きい本文は lazy: { i, content: 長さ } に置き換え、ほかの欄は残し、元は変えない",
    !("content" in stub) && same(stub.lazy, { i: 7, content: LAZY_MIN }) && stub.caption === "図" && big.content.length === LAZY_MIN);
  const image = stubPresent({ kind: "image", dataUri: "data:image/png;base64," + "A".repeat(LAZY_MIN) }, 2);
  t.ok("印: 画像（dataUri）も印にする", !("dataUri" in image) && image.lazy.i === 2 && image.lazy.dataUri > LAZY_MIN);
  t.ok("印: 本文でない値（null・数）は触らない", stubPresent(null, 0) === null && stubPresent(5, 0) === 5);
  t.ok("印: 署名は本文の長さで決まるので、印のままでも全文と同じ（差分の照合が合う）",
    presentSig(stub) === presentSig(big) || presentSig(stubPresent(clone(big), 7)) === presentSig(stub));

  // ---------------------------------------------------------------- serveHistory の分かれ道
  const server = { messages: conversation(400), presents: presentsOf(20, 19), completedAt: 5, draft: null };
  const withAnchor = clone(server);
  const winArgs = { lazy: true, tail: WINDOW_MESSAGES, tailBytes: WINDOW_BYTES };

  t.ok("古い画面（lazy・tail・base が無い）には、今までの形（serveFrom）そのまま", same(serveHistory(clone(server), {}), serveFrom(clone(server), {})) && !("base" in serveHistory(clone(server), {})));
  const oldDiff = syncRequest(server.messages.slice(0, 390), server.presents);
  t.ok("古い画面の差分の頼みも今までの形", same(serveHistory(clone(server), oldDiff), serveFrom(clone(server), oldDiff)) && serveHistory(clone(server), oldDiff).from === 388);

  const win = serveHistory(clone(server), winArgs);
  t.ok("窓: base・total・presentBase・presentTotal が付き、差分の印（from）は付かない",
    win.base > 0 && win.base + win.messages.length === 400 && win.total === 400 && win.presentBase + win.presents.length === 20 && win.presentTotal === 20 && !("from" in win));
  t.ok("窓: 窓の発言は全量の末尾と同じ", same(win.messages, server.messages.slice(win.base)));
  t.ok("窓: 窓より手前の提示は運ばない", win.presentBase > 0 && win.presents.length < 20);
  t.ok("窓: 大きい提示は印・小さい提示は本文のまま。印の i は通し番号",
    win.presents.every((p, k) => p.lazy ? p.lazy.i === win.presentBase + k && p.lazy.content === server.presents[p.lazy.i].content.length : p.content === server.presents[win.presentBase + k].content));
  const full = serveHistory(clone(server), { lazy: true });
  t.ok("lazy だけ（窓なし）: 全量で base は 0、提示は印", full.base === 0 && full.messages.length === 400 && full.presents.length === 20 && full.presents.some(p => p.lazy) && full.presentBase === 0);
  const windowOnly = serveHistory(clone(server), { tail: 50 });
  t.ok("tail だけ（lazy なし）: 窓で、提示は本文のまま", windowOnly.base > 0 && windowOnly.presents.every(p => !p.lazy && typeof p.content === "string"));
  const broken = serveHistory(clone(server), { lazy: true, tail: "x", base: -1, presentBase: 1.5, from: "y" });
  t.ok("壊れた引数でも落ちず、全量（lazy）を返す", broken.messages.length === 400 && broken.base === 0);

  // ---------------------------------------------------------------- 遡り
  let have = { messages: win.messages, presents: win.presents, base: win.base, presentBase: win.presentBase };
  let ok = true, steps = 0;
  while (have.base > 0 && steps < 30) {
    const request = { before: have.base, count: WINDOW_MESSAGES, bytes: WINDOW_BYTES, check: anchorSig(have.messages[0]), presentBefore: have.presentBase };
    const older = serveHistory(clone(server), { lazy: true, older: request });
    const joined = joinOlder(have, older, request);
    if (!joined || joined.base >= have.base) { ok = false; break; }
    have = joined;
    steps++;
  }
  t.ok("遡り: base が 0 になるまで続けて取れる", ok && have.base === 0 && have.presentBase === 0 && steps >= 2 && steps <= 8, `${steps} 回`);
  t.ok("遡り: つないだ発言は全量と同じ・提示は全量の印と同じ", same(have.messages, server.messages) && same(have.presents, server.presents.map((p, i) => stubPresent(p, i))));
  const request = { before: win.base, count: 50, bytes: 0, check: anchorSig(win.messages[0]), presentBefore: win.presentBase };
  t.ok("遡り: 手前の発言が書き換わった（署名が合わない）・件数が減ったなら stale",
    serveOlder({ ...clone(server), messages: server.messages.map((m, i) => i === win.base ? { ...m, text: "書き換わった" } : m) }, request, true).stale === true
    && serveOlder({ messages: server.messages.slice(0, win.base), presents: [] }, request, true).stale === true);
  t.ok("遡り: 壊れた頼みは stale", [{}, { before: 0, presentBefore: 0 }, { before: "5", presentBefore: 0 }, { before: win.base, presentBefore: 999, check: request.check }].every(o => serveOlder(clone(server), o, true).stale === true));
  const older = serveOlder(clone(server), request, true);
  t.ok("遡り: 応答が頼んだ位置とつながらなければ使わない（null）",
    joinOlder({ ...have, base: 5, messages: have.messages.slice(5), presents: have.presents }, older, request) === null
    && joinOlder({ messages: win.messages, presents: win.presents, base: win.base, presentBase: win.presentBase }, { ...older, until: older.until + 1 }, request) === null
    && joinOlder({ messages: win.messages, presents: win.presents, base: win.base, presentBase: win.presentBase }, { stale: true }, request) === null);

  // 静かな読み直し: 応答の窓が画面より狭いとき、画面の深さまで遡ってから描く
  const asked = [];
  const loader = async page => { asked.push(page); return serveHistory(clone(server), { lazy: true, older: page }); };
  const deep = win.base - 100;
  const kept = await keepDepth(clone(win), () => deep, loader);
  t.ok("読み直し: 画面が持つ先頭まで遡ってつなぐ（64 件ずつ）",
    kept.base === deep && same(kept.messages, server.messages.slice(deep)) && asked.length === 2 && kept.total === win.total, `base ${kept.base} / ${asked.length} 回`);
  let now = win.base - 10;
  const followed = await keepDepth(clone(win), () => now, async page => { const reply = await loader(page); now = deep; return reply; });
  t.ok("読み直し: 待つ間に画面が手前を読み足したら、そこまで遡る", followed.base === deep, `base ${followed.base}`);
  asked.length = 0;
  const wide = clone(win);
  t.ok("読み直し: 応答が画面より狭くなければ、そのまま返して頼まない", await keepDepth(wide, () => win.base, loader) === wide && asked.length === 0);
  const narrow = clone(win);
  t.ok("読み直し: 手前が読めない（切れた・書き換わった）なら、応答をそのまま使う",
    await keepDepth(narrow, () => deep, async () => { throw new Error("offline"); }) === narrow
    && await keepDepth(narrow, () => deep, async () => ({ stale: true })) === narrow);

  // 照合の署名は、サーバーが後から付ける印（終了コード・渡していない印・予定の時刻）に依らない。
  // 走っているターンで開いた窓は印を付ける前の発言から切られ、遡りは印を付けた発言から切られる
  const marked = m => ({ ...m, exitCode: 0, pending: true, scheduledFor: 1234 });
  t.ok("anchorSig: 印（exitCode・pending・scheduledFor）の有る無しで変わらず、中身が違えば変わる。印の無い発言では messageSig と同じ",
    anchorSig(win.messages[0]) === anchorSig(marked(win.messages[0])) && anchorSig(win.messages[0]) === messageSig(win.messages[0])
    && messageSig(win.messages[0]) !== messageSig(marked(win.messages[0])) && anchorSig(win.messages[0]) !== anchorSig({ ...win.messages[0], text: "別" })
    && anchorSig(null) === messageSig(null));
  const markedServer = (on) => {
    const s = clone(server);
    if (on) s.messages = s.messages.map((m, i) => i === win.base ? marked(m) : m);
    return s;
  };
  const liveWindow = serveHistory(markedServer(false), winArgs);
  const markedRequest = { before: liveWindow.base, count: WINDOW_MESSAGES, bytes: WINDOW_BYTES, check: anchorSig(liveWindow.messages[0]), presentBefore: liveWindow.presentBase };
  const fromMarked = serveOlder(markedServer(true), markedRequest, true);
  t.ok("遡り: 印を付ける前の窓（走っているターン）から、印を付けた履歴で遡っても stale にならない（窓の読み直しにならない）",
    liveWindow.base === win.base && !("stale" in fromMarked) && joinOlder({ messages: liveWindow.messages, presents: liveWindow.presents, base: liveWindow.base, presentBase: liveWindow.presentBase }, fromMarked, markedRequest) !== null);
  t.ok("遡り: 発言の中身が違えば、印があっても stale",
    serveOlder({ ...markedServer(true), messages: markedServer(true).messages.map((m, i) => i === win.base ? { ...m, text: "書き換わった" } : m) }, markedRequest, true).stale === true);

  // reach: 特定の発言まで 1 回で届く
  const reachAt = (uuid, from = win.base, count = WINDOW_MESSAGES, source = server) => serveOlder(clone(source), { before: from, count, bytes: WINDOW_BYTES, check: anchorSig(source.messages[from]), presentBefore: win.presentBase, reach: uuid }, true);
  const normalOlder = reachAt(undefined);
  t.ok("遡り（reach）: 手前の発言を指すと、count を超えてでもそこまでを 1 回で運ぶ", reachAt(server.messages[0].uuid).base === 0 && reachAt(server.messages[0].uuid).messages.length === win.base);
  t.ok("遡り（reach）: 途中の発言を指しても、そこを含む（窓の最初は人の発言に寄る）", (() => { const r = reachAt(server.messages[120].uuid); return r.base <= 120 && r.base > 0 && server.messages[r.base].role === "user"; })());
  t.ok("遡り（reach）: 窓の中・手前に無い・壊れた uuid は、reach の無い頼みと同じ", [win.messages[3].uuid, "no-such", "", 5, null].every(u => reachAt(u).base === normalOlder.base));
  const huge = { messages: conversation(2600), presents: [] };
  const hugeReach = serveOlder(clone(huge), { before: 2600 - 50, count: 50, bytes: WINDOW_BYTES, check: anchorSig(huge.messages[2550]), presentBefore: 0, reach: "u0" }, true);
  t.ok("遡り（reach）: 運ぶ件数には上限がある（2000 件。画面は届くまで繰り返す）", hugeReach.base > 0 && 2550 - hugeReach.base <= 2000 + 20, `base ${hugeReach.base}`);
  const tiny = clone(server);
  tiny.messages = tiny.messages.map((m, i) => i < 5 ? m : { ...m, text: "あ".repeat(60_000) });
  const tinyReach = serveOlder(clone(tiny), { before: 395, count: 50, bytes: WINDOW_BYTES, check: anchorSig(tiny.messages[395]), presentBefore: 0, reach: "u0" }, true);
  t.ok("遡り（reach）: 大きさにも上限がある（REACH_BYTES を超えて運ばない）", tinyReach.base > 0 && JSON.stringify(tinyReach.messages).length < 3 * 1024 * 1024);

  // 窓の手前のサブエージェントの呼び出し（作業ダイアログの過去の一覧は、窓の外の子も引く）
  const callOf = (id, name, input, result) => ({ id, name, input, result });
  const withCalls = clone(server);
  withCalls.messages[1].toolCalls.push(callOf("s1", "Task", { description: "\n窓の外の調査\n詳しい依頼", prompt: "使わない" }, { text: "終わり", isError: false }));
  withCalls.messages[3].toolCalls.push(callOf("s2", "collabAgentToolCall", { prompt: "あ".repeat(300) }, { text: "失敗", isError: true }));
  withCalls.messages[5].toolCalls.push(callOf("s3", "Agent", {}, undefined), callOf("", "Task", { description: "id が無い" }, undefined), callOf("r1", "Read", { description: "子ではない" }, undefined));
  withCalls.messages[withCalls.messages.length - 1].toolCalls = [callOf("s4", "Task", { description: "窓の中" }, undefined)];
  const calls = subagentCalls(withCalls.messages, 0, 6);
  t.ok("subagentCalls: 委譲のツールだけを、id の有るものについて { id, said, done, failed, at } にする",
    calls.map(c => c.id).join() === "s1,s2,s3" && calls[0].said === "窓の外の調査" && calls[0].done && !calls[0].failed && calls[0].at === withCalls.messages[1].at
    && calls[1].said.length === 120 && calls[1].done && calls[1].failed && !calls[2].done && !calls[2].failed && calls[2].said === "");
  const winCalls = serveHistory(clone(withCalls), winArgs);
  t.ok("窓の手前: 窓の応答は、窓より手前の呼び出しを earlierCalls で運ぶ（窓の中の分は messages にあるので含めない）",
    same(winCalls.earlierCalls, calls) && !winCalls.earlierCalls.some(c => c.id === "s4"));
  t.ok("窓の手前: 手前に呼び出しが無ければ付けない・全量（base 0）にも付けない", !("earlierCalls" in win) && !("earlierCalls" in serveHistory(clone(withCalls), { lazy: true })) && !("earlierCalls" in serveFrom(clone(withCalls), {})));
  const callsDiff = serveHistory(clone(withCalls), { ...winArgs, ...syncRequest(winCalls.messages, winCalls.presents, { base: winCalls.base, presentBase: winCalls.presentBase }) });
  t.ok("窓の手前: 窓の差分の応答にも付く", "from" in callsDiff && same(callsDiff.earlierCalls, calls));
  const olderCalls = serveOlder(clone(withCalls), { before: winCalls.base, count: 50, bytes: WINDOW_BYTES, check: anchorSig(withCalls.messages[winCalls.base]), presentBefore: winCalls.presentBase }, true);
  t.ok("窓の手前: 遡りの応答には付けない（画面は最初の窓の分を持ち続ける。遡って読んだ分は messages に入る）", !("earlierCalls" in olderCalls));

  // バックエンドの申告（subagentTools）で見分える（OpenCode の小文字の task・subagent。既定の一覧は今までどおり）
  withCalls.messages[1].toolCalls.push(callOf("o1", "task", { description: "申告された委譲" }, undefined));
  t.ok("subagentCalls（申告）: 既定の一覧では小文字の task は拾わない", subagentCalls(withCalls.messages, 0, 6).map(c => c.id).join() === "s1,s2,s3");
  t.ok("subagentCalls（申告）: 渡した集合（['task','subagent']）で task を拾い、既定の Task などは拾わない",
    subagentCalls(withCalls.messages, 0, 6, ["task", "subagent"]).map(c => c.id).join() === "o1"
    && subagentCalls(withCalls.messages, 0, 6, new Set(["task"])).map(c => c.id).join() === "o1");
  withCalls.messages[3].backend = "opencode";
  withCalls.messages[3].toolCalls.push(callOf("o2", "task", { description: "発言のエージェントの委譲" }, undefined));
  const perMsg = (id) => subagentToolSet(id === "opencode" ? ["task", "subagent"] : ["Task", "Agent"]);
  t.ok("subagentCalls（申告）: 発言の backend でエージェントごとの申告を引ける（backend の無い発言は呼び出し側の既定）",
    subagentCalls(withCalls.messages, 0, 6, perMsg).map(c => c.id).join() === "s1,o2,s3");
  const ocWin = serveHistory(clone(withCalls), winArgs, ["task", "subagent"]);
  t.ok("窓の手前（申告）: 渡した集合で earlierCalls を作る（既定の Task・Agent は拾わない）", ocWin.earlierCalls?.map(c => c.id).join() === "o1,o2", JSON.stringify(ocWin.earlierCalls));
  const perMsgWin = serveHistory(clone(withCalls), winArgs, perMsg);
  t.ok("窓の手前（申告）: 発言ごとの申告を引く関数でも作れる", perMsgWin.earlierCalls?.map(c => c.id).join() === "s1,o2,s3");

  // ---------------------------------------------------------------- 窓の差分
  const mine = { messages: win.messages, presents: win.presents, base: win.base, presentBase: win.presentBase };
  const grown = clone(server);
  grown.messages.push(...conversation(404).slice(400).map((m, i) => ({ ...m, uuid: `n${i}`, at: at(500 + i) })));
  const diffRequest = syncRequest(mine.messages, mine.presents, { base: mine.base, presentBase: mine.presentBase });
  t.ok("窓の差分: 頼みは通し番号の from と base を持つ", diffRequest.base === win.base && diffRequest.from === win.base + win.messages.length - 2 && diffRequest.presentFrom === win.presentBase + win.presents.length);
  const diff = serveHistory(clone(grown), { ...winArgs, ...diffRequest });
  const joined = joinReply(mine, diff, diffRequest);
  t.ok("窓の差分: 増えた分だけ返り、つなぐと窓の末尾が伸びる（base は変わらない）",
    joined && diff.from === diffRequest.from && diff.messages.length === 6 && joined.base === win.base && joined.messages.length === win.messages.length + 4
    && same(joined.messages, grown.messages.slice(win.base)));
  const changedWindow = clone(server);
  changedWindow.messages[win.base + 3].text = "窓の中が書き換わった";
  const changed = serveHistory(clone(changedWindow), { ...winArgs, ...diffRequest });
  t.ok("窓の差分: 窓の中が違えば差分にせず、窓を返す（画面は置き換える）", !("from" in changed) && changed.base === win.base && joinReply(mine, changed, diffRequest) === null);
  const staleBase = serveHistory(clone(server), { ...winArgs, ...syncRequest(mine.messages.slice(0, 20), mine.presents, { base: win.base + 10, presentBase: win.presentBase }) });
  t.ok("窓の差分: 窓の位置がずれた頼み（先頭が合わない）も窓を返す", !("from" in staleBase));
  // 差分が合っても、続きが窓に収まらない（from が窓の手前）なら窓を返す。離れている間に大きく育った会話で、窓より大きい続きを一度に送らない
  const staleTail = syncRequest(server.messages.slice(0, 100), []);
  const instead = serveHistory(clone(server), { ...winArgs, ...staleTail });
  t.ok("窓の差分: 差分は合うが続きが窓に収まらない頼みには、差分ではなく窓を返す（画面は置き換える）",
    !("from" in instead) && instead.base === win.base && same(instead.messages, win.messages) && instead.messages.length <= WINDOW_MESSAGES + 20 && joinReply(mine, instead, staleTail) === null);

  // 新しい画面 × 古いサーバー: 古いサーバーは base を知らず、窓の頼みの署名（窓の中だけ）は全量の先頭の署名と合わないので、全量が返る。画面は全量を窓なし（base 0）として使う
  const oldHost = serveFrom(clone(server), { ...winArgs, ...diffRequest });
  t.ok("古いサーバー: 窓の差分の頼みは合わず、今までの全量が返る（base・差分の印が無い）", !("from" in oldHost) && !("base" in oldHost) && oldHost.messages.length === 400 && oldHost.presents.every(p => !p.lazy));
  t.ok("古いサーバー: 画面は差分の応答でないものを使わない（joinReply は null）", joinReply(mine, oldHost, diffRequest) === null);
  const opened = (reply) => ({ base: Number.isInteger(reply.base) ? reply.base : 0, presentBase: Number.isInteger(reply.presentBase) ? reply.presentBase : 0 });
  t.ok("古いサーバーの全量を画面が窓なしで受ける（base が無ければ 0）", opened(oldHost).base === 0 && opened(oldHost).presentBase === 0 && opened(win).base === win.base);

  // ---------------------------------------------------------------- 提示の組み分け（presentBaseFor）と通し番号つきの項目
  const items = buildItems(server.messages.slice(win.base), win.presents, win.base, win.presentBase);
  t.ok("項目: mi・pi は通し番号（窓の base・presentBase から数える）",
    items.filter(it => it.kind === "msg").map(it => it.mi).join() === Array.from({ length: win.messages.length }, (_, i) => win.base + i).join()
    && items.filter(it => it.kind === "present").every(it => it.pi >= win.presentBase && it.pi < 20));
  const wholeItems = buildItems(server.messages, server.presents);
  const strip = it => it.kind === "msg" ? `m${it.mi}` : `p${it.pi}`;
  t.ok("項目: 窓の項目の並びは、全量の項目の並びの末尾と同じ", wholeItems.map(strip).join().endsWith(items.map(strip).join()));
  const anchored = clone(server);
  anchored.presents.push({ kind: "image", by: "human", path: "/tmp/a.png", messageId: anchored.messages[10].uuid, at: at(11), dataUri: "data:image/png;base64,AAAA" });
  const anchoredStart = presentBaseFor(anchored.messages, anchored.presents, 300);
  t.ok("窓の提示: 窓より手前の発言に結び付く提示（番号が後ろ）が混じっても、窓の提示の最初の番号は窓の中の分だけ", anchoredStart >= 0 && anchoredStart <= anchored.presents.length - 1);
  const anchoredItems = buildItems(anchored.messages.slice(300), anchored.presents.slice(anchoredStart), 300, anchoredStart);
  t.ok("窓の提示: 結び付き先が窓の手前の提示は、窓の中では結び付かない提示（anchorMi = -1）として出る", anchoredItems.filter(it => it.kind === "present" && it.p.by === "human").every(it => it.anchorMi === -1 || it.anchorMi >= 300));

  await withReactHistory(async () => {
    const messages = conversation(160).map(({ role, text, uuid, at }) => ({ role, text, uuid, at }));
    const requests = [];
    const store = createSessionStore({ cmd: async (op, args, options) => {
      requests.push({ op, args, options });
      return args.older ? serveHistory({ messages }, args)
        : serveHistory({ messages, presents: [] }, args);
    } });
    let compactions = 0, junctions = 0, current = 'target';
    const { view, thread, pane } = conversationView('main', {
      loadOlderHistory: store.loadOlderHistory, currentSession: () => current,
      present: () => document.createElement('div'),
      paintCompactions: () => compactions++, placeJunctions: () => junctions++,
    });
    const keys = () => [...thread.querySelectorAll('.mw[data-key]')].map(row => row.dataset.key);
    const rows = () => keys().filter(key => key.startsWith('m:'));
    try {
      const data = await store.loadHistory({ sessionId: 'target' }, null, { window: true, bulk: true, open: true });
      const first = requests[0];
      t.ok('初回は本文を省いて末尾をまとめて頼む', first.options.bulk && first.args.lazy && first.args.lazyInput
        && first.args.lazySummary && first.args.tail > 0 && first.args.tailBytes === WINDOW_BYTES);
      view.prepare({});
      view.adopt(data);
      await view.paint(data, { id: 'target' });
      t.ok('初回の返事で最後の発言が見える', data.base === 140 && rows().at(-1) === 'm:159');
      const large = { messages: messages.slice(40), base: 40, earlierCalls: [{ id: 'before' }] };
      view.prepare({});
      view.adopt({ base: 40, messages: [{}, messages[41]] });
      t.ok('窓の先頭から時刻がある発言を探す', pane.paintedFloor().mi === 40 && pane.paintedFloor().at === Date.parse(at(41)));
      view.adopt({ base: 40, messages: [{}] });
      t.ok('窓の全発言に時刻がなければ区切りの時刻を決めない', Number.isNaN(pane.paintedFloor().at));
      for (const kind of ['command', 'shell', 'turnFailure', 'compactSummary', 'interrupt', 'teammate',
        'interruptionNote', 'modelSwitch', 'channelEvent', 'contextNote', 'internalTaskNotice']) {
        const before = kind === 'internalTaskNotice' ? { internalTaskNotice: true } : { kind };
        view.adopt({ ...large, messages: large.messages.with(-17, { ...messages[143], ...before }) });
        t.ok('境界の直前の行の発言者 ' + kind, pane.splitFirstPaint().tail.prevRole === (['command', 'shell'].includes(kind) ? 'user' : null));
      }
      large.presents = [
        { kind: 'visualization', by: 'ai', at: new Date(Date.parse(at(11)) + 500).toISOString(), id: 'early' },
        { kind: 'image', by: 'ai', at: at(135), messageId: messages[135].uuid, id: 'attached' },
      ];
      view.adopt(large);
      const lookups = [];
      const notes = [];
      let attempts = 0;
      const work = createClientWorkSupport({
        state: { current, earlierCalls: pane.earlierCalls, messages: [], work: {} },
        cardCtx: new Map(), cardNote: (_, note) => notes.push(note),
        allTasks: () => [], belongsHere: () => true,
        taskIndex: { forScope: () => ({ async fetch() {
          if (++attempts === 1) throw new Error('offline');
        } }) },
        $: () => Object.assign(document.createElement('div'), { open: true }),
        isRunningHere: () => false, activeBackendId: () => 'fake', subagentsHere: () => [],
        createWorkListPresentation() {}, createWorkDetailHeadPresentation() {},
        conversationSupport: { findSubagent: async (...args) => { lookups.push(args); return {}; } },
      });
      work.mountWorkList();
      const oldCard = { dataset: { taskId: 'older' }, isConnected: true };
      const go = { disabled: false };
      await work.openFromCard(oldCard, go);
      t.ok('古い札の取得失敗を知らせ、もう一度押せる', notes[0]?.includes('offline') && !go.disabled);
      await work.openFromCard(oldCard, go);
      t.ok('再試行でも目的の子がなければ開かず知らせる', attempts === 2 && notes.length === 2 && !go.disabled);
      work.restorePastSubagents(current);
      t.ok('窓より前の子を作業一覧から同じ会話で探す', same(lookups, [['target', 'before']]));
      await view.paint(large, { id: 'target' });
      t.ok('最初は末尾の16行だけ描く', same(rows(), messages.slice(-16).map((_, i) => 'm:' + (144 + i)))
        && pane.paintedFloor().mi === 144, JSON.stringify(rows()));
      t.ok('先頭の直前の発言者も引き継ぐ', pane.splitFirstPaint().tail.prevRole === messages[143].role);
      pane.maybeLoadOlder();
      t.ok('描きかけの間は前の窓を頼まない', requests.length === 1);
      let target;
      const scroll = row => { target = row.dataset.key; };
      const beforeFlush = compactions;
      await view.jumpTo({ uuid: 'u40', scroll });
      pane.flushBackfill();
      t.ok('まとめて描いた後の区切りの更新は一度だけ', compactions === beforeFlush + 1);
      t.ok('発言に付く提示は直後に並ぶ', keys()[keys().indexOf('m:135') + 1] === 'p:1');
      t.ok('読み込んだ範囲の先頭へ移動すると、通信せず手前を全て描く',
        target === 'm:40' && requests.length === 1 && rows().length === 120 && !pane.backfill);
      await view.jumpTo({ uuid: 'u0', scroll });
      const older = requests[1];
      t.ok('目的の発言の前後だけを頼む', older?.args.older.around.uuid === 'u0'
        && older.options.bulk && older.args.lazy && older.args.lazyInput && older.args.lazySummary);
      t.ok('移動先が一致し、間の発言を取らない', target === 'm:0' && rows().length === older.args.older.count && pane.next === rows().length);
      view.adopt({ messages: messages.slice(0, 20) });
      t.ok('短い会話は分けない', !pane.splitFirstPaint());
      view.adopt({ messages: messages.slice(0, 27) });
      t.ok('手前が11件なら分けない', !pane.splitFirstPaint());
      view.prepare({});
      const undated = messages.map(m => ({ ...m }));
      delete undated[144].at;
      // 描画を分けるたび、直前も AI なら続きとして見出しを省く。
      for (const m of undated) m.role = 'assistant';
      view.adopt({ messages: undated });
      const idle = new Set();
      const request = globalThis.requestIdleCallback;
      const cancel = globalThis.cancelIdleCallback;
      globalThis.requestIdleCallback = fn => { idle.add(fn); return fn; };
      globalThis.cancelIdleCallback = fn => idle.delete(fn);
      try {
        view.finish(await view.paint({ messages: undated }, { id: 'target' }), {});
        t.ok('先頭に時刻がなければ次の発言を基準にする', pane.paintedFloor().at === Date.parse(messages[145].at));
        const before = [compactions, junctions];
        const batches = [];
        const clock = performance.now;
        const original = Object.getOwnPropertyDescriptor(performance, 'now');
        let time = clock.call(performance);
        let ordered = true;
        while (pane.backfill && idle.size) {
          const count = rows().length;
          const step = pane.backfill.handle.idle;
          idle.delete(step);
          // 最初の描画だけ時間がかかり、続く描画はすぐに終わる端末。
          Object.defineProperty(performance, 'now', { configurable: true, value: () => { if (!batches.length) time += 100; return time; } });
          try { step(); } finally {
            if (original) Object.defineProperty(performance, 'now', original);
            else delete performance.now;
          }
          batches.push(rows().length - count);
          const actual = rows();
          ordered &&= same(actual, messages.slice(-actual.length).map(m => 'm:' + m.uuid.slice(1)));
          if (actual.length <= count) break;
        }
        t.ok('遅ければ減らし、速ければ上限まで増やす', same(batches.slice(0, 3), [8, 2, 48]), batches.join());
        t.ok('描画の境界でも先頭以外は直前の返答の続きになる',
          thread.querySelectorAll('.mw .ai.cont').length === messages.length - 1 && thread.querySelector('[data-key="m:0"] .ai:not(.cont)'));
        t.ok('描き終えて区切りと分岐点を置き直す', compactions === before[0] + 1 && junctions === before[1] + 1);
        t.ok('順序を保って手前を全件復元する', ordered && !pane.backfill && rows().length === messages.length && !pane.paintedFloor());
        view.prepare({});
        view.adopt({ messages });
        view.finish(await view.paint({ messages }, { id: 'target' }), {});
        current = 'other';
        pane.backfill.handle.idle();
        t.ok('別の会話なら予約済みの描画を進めない', !pane.backfill && rows().length === 16);
        view.prepare({});
        view.adopt({ messages });
        view.finish(await view.paint({ messages }, { id: current }), {});
        const pending = pane.backfill.handle.idle;
        pane.clearThread();
        t.ok('会話を切り替えたら予約した描画を取り消す', !pane.backfill && !rows().length && !idle.has(pending));
      } finally {
        if (request) globalThis.requestIdleCallback = request; else delete globalThis.requestIdleCallback;
        if (cancel) globalThis.cancelIdleCallback = cancel; else delete globalThis.cancelIdleCallback;
      }
      const state = { current: 'source', messages: [] };
      const selection = createMainConversationSelection({
        state, sessionLoads: createSessionLoads(), loadHistory: store.loadHistory,
        log: document.createElement('div'), branches: { boundary: () => null },
        finishBranchChange() {}, composerError(message) { throw new Error(message); },
      });
      const switching = selection.switchTo('branch');
      state.current = 'other';
      await switching;
      const branch = requests.at(-1);
      t.ok('枝の切り替えは移動先の末尾をまとめて読み、遅れた返事で会話を戻さない',
        branch.args.sessionId === 'branch' && branch.args.tail && branch.options.bulk && state.current === 'other');
      await readHistoryUpdate(store.loadHistory, 'target', data);
      const sync = requests.at(-1);
      t.ok('主の同期は同じ会話の差分を通常の通信で頼む', sync.args.sessionId === 'target' && sync.args.from > 0 && !sync.options.bulk);
      await store.loadHistory({ sessionId: 'target' });
      t.ok('全量を頼むときは窓の指定をしない', !requests.at(-1).options.bulk && !requests.at(-1).args.tail);
    } finally { view.dispose(); }
  })(t);
}
