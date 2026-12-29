// 履歴を全部読み直さずに済ませるための道具（issue #37 段階 2）。
//   - retainPlan: 静かな読み直しで、画面に残す行と描き直す行の境目（画面の DOM は client.mjs が触る）
//   - syncRequest / serveFrom / joinReply: loadSession を「今持っている先頭の続きだけ」にする（画面が頼み、サーバーが切り、画面がつなぐ）
//   - serveHistory / windowStart / presentBaseFor / stubPresent: 会話を開くときに末尾の窓だけを運び（base = 窓の最初の発言の通し番号）、
//     大きい提示の本文（Visualize の HTML・画像）は印（lazy）だけにする。古い側は serveOlder で遡って運ぶ
//   - stubMessage / inputSig: ツール呼び出しの input の大きい文字列（コマンド・書き込みの本文・画像のデータ）も、頭だけにして印（lazyInput）を付ける。
//     全文は行を開いたときに /tool-input から取る（頼みに lazyInput: true がある時だけ）
// 中身の同じ発言を見分けるのは、発言全体の署名（messageSig）。uuid・本文だけでなく、後から付いたツールの結果・
// 圧縮の印など、行の見た目に効く値が変わっても「違う」になる（web/branches.mjs の commonPrefix は本文とツール名しか見ない）。
import { locate, tocPage } from './history-page.mjs';
import { buildItems, inlineAttachments } from "./timeline.mjs";
import { visualizeReferences } from "./visualize-reference.mjs";
import { hash53 } from "./hash53.mjs";
import { changeKind, changeOf } from "./tool-change.mjs";
import { isPleiadDelegateToolName } from "./delegate-result.mjs";
import { beforeCut, beforeCutGeneration, beforeCutValue } from "./before-cut.mjs";

const messageSigs = new WeakMap();
/** 発言 1 件の署名。同じオブジェクトなら 1 度しか数えない */
export function messageSig(message) {
  if (message === null || typeof message !== "object") return hash53(JSON.stringify(message) ?? "");
  let sig = messageSigs.get(message);
  if (sig === undefined) messageSigs.set(message, sig = hash53(JSON.stringify(message)));
  return sig;
}

const presentSigs = new WeakMap();
/**
 * 提示（Visualize の HTML・添付）1 件の署名。中身（content・dataUri）は 1MB を超えることがあるので、長さだけを見る。
 * 本文を印（lazy。stubPresent）に置き換えた提示は、印が持っている元の長さで数える。全文の提示と印の提示は同じ署名になる
 * （画面が本文を取り直しても、持っている提示とサーバーの提示を見比べる計算が変わらない）。
 * 記録は追記だけで、後から変わるのは添付を発言へ結んだ messageId（core/history.mjs の anchorAttachments）なので、これで足りる
 */
export function presentSig(present) {
  if (present === null || typeof present !== "object") return hash53(JSON.stringify(present) ?? "");
  let sig = presentSigs.get(present);
  if (sig === undefined) {
    const { content, dataUri, lazy, ...rest } = present;
    presentSigs.set(present, sig = hash53(JSON.stringify([rest, content?.length ?? lazy?.content ?? null, dataUri?.length ?? lazy?.dataUri ?? null])));
  }
  return sig;
}

/**
 * 遡り（older）の照合に使う署名。サーバーが後から付ける印（`!` の終了コード・渡していない印・予定の時刻）を除く。
 * 会話を開く窓は走っているターンの途中だと印を付ける前の発言から切られ、遡りは印を付けた発言から切られるので、
 * 印を含めると同じ発言でも署名が合わず、遡るたびに読み直しになる
 */
export function anchorSig(message) {
  if (message === null || typeof message !== "object") return messageSig(message);
  const { exitCode, pending, scheduledFor, ...rest } = message;
  return hash53(JSON.stringify(rest));
}

const sameMessage = (a, b) => a === b || messageSig(a) === messageSig(b);
const samePresent = (a, b) => a === b || presentSig(a) === presentSig(b);

/** 描く行の並び（buildItems）の 2 つの項目が、同じ行になるか */
function sameItem(a, b, refsChanged, attachmentsChanged) {
  if (a.kind !== b.kind) return false;
  // 子の会話の行（追加の指示・依頼）は発言を持たないので、行の中身で比べる
  if (a.kind === "instruction") return a.instruction?.id === b.instruction?.id && messageSig(a.instruction) === messageSig(b.instruction);
  if (a.kind === "request") return a.text === b.text && a.at === b.at;
  if (a.kind === "present") return a.pi === b.pi && a.anchorMi === b.anchorMi && samePresent(a.p, b.p);
  if (a.mi !== b.mi || !sameMessage(a.m, b.m)) return false;
  // 発言の本文に取り込んで描く添付（human の提示）が変わった（結び付いた・外れた）
  if (attachmentsChanged(b.mi)) return false;
  // 提示の印（visualize{…}）は、対応する提示が保存されているかで描き方が変わる
  return !(b.m.role === "assistant" && refsChanged(b.m.text));
}

// 要約の本文は比べない（開く返答は本文を運ばず hasSummary の印だけ。ライブの通知は本文つき。区切りの形は同じ）。要約が有るかどうかだけ比べる
const compactionOf = (entries) => new Map((entries ?? []).filter(e => ["complete", "failed"].includes(e?.phase))
  .map(({ summary, hasSummary, ...rest }) => [rest.id, JSON.stringify({ ...rest, summary: Boolean(summary || hasSummary) })]));

/**
 * 静かな読み直しで、今の画面の行を先頭から何項目まで残せるか。
 * old が今描いてある側、next が読み直した側（どちらも { messages, presents, compactions, base?, presentBase? }。base は窓の最初の通し番号）。
 * 返すのは { keepItems, items }（items は next の描く行の並び）。1 つも残せなければ null（全部描き直す）。
 * 圧縮の区切りが変わったときは、区切りの後ろの最初の発言から描き直す（区切りの直後の行は「続き」の形を変えるので）。
 * build は描く行の並びを作る関数（既定は buildItems。子の会話は追加の指示・依頼の行を足した並びを渡す）
 */
export function retainPlan(old, next, build = buildItems) {
  if (!old.messages?.length) return null;
  const oldItems = build(old.messages, old.presents ?? [], old.base ?? 0, old.presentBase ?? 0);
  const items = build(next.messages ?? [], next.presents ?? [], next.base ?? 0, next.presentBase ?? 0);
  const oldRefs = new Set((old.presents ?? []).map(p => p?.reference).filter(Boolean));
  const newRefs = new Set((next.presents ?? []).map(p => p?.reference).filter(Boolean));
  const refsChanged = (text) => typeof text === "string" && text.includes("visualize")
    && visualizeReferences(text).some(ref => oldRefs.has(ref.raw) !== newRefs.has(ref.raw));
  const oldAttached = inlineAttachments(oldItems), newAttached = inlineAttachments(items);
  const attachedSig = (list) => (list ?? []).map(presentSig).join(",");
  const attachmentsChanged = (mi) => attachedSig(oldAttached.get(mi)) !== attachedSig(newAttached.get(mi));
  let keepItems = 0;
  while (keepItems < oldItems.length && keepItems < items.length && sameItem(oldItems[keepItems], items[keepItems], refsChanged, attachmentsChanged)) keepItems++;

  const before = compactionOf(old.compactions), after = compactionOf(next.compactions);
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter(id => before.get(id) !== after.get(id));
  if (changed.length) {
    const entries = [...(next.compactions ?? []), ...(old.compactions ?? [])];
    const at = Math.min(...changed.map(id => Number(entries.find(e => e?.id === id)?.at) || 0));
    const first = items.findIndex(it => it.kind === "msg" && Date.parse(it.m.at ?? "") > at);
    keepItems = Math.min(keepItems, first < 0 ? items.length : first);
  }
  return keepItems > 0 ? { keepItems, items } : null;
}

// ---------------------------------------------------------------- loadSession の差分

/**
 * 差分の頼みで、画面が持っている発言の末尾のうち取り直す件数。末尾の発言は後から中身が変わることがある（結果の付き足し）。
 * 提示は取り直さない（1 件が 1MB を超えることがある）。中身が変わる（添付の結び付き）と署名が合わず、全量に戻る
 */
export const TAIL = 2;

/** Decide whether a saved reply can be adopted without rebuilding the visible window. */
export async function readHistoryUpdate(loadHistory, sessionId, previous) {
  if (previous.messages.some(message => message?.live)) return { kind: 'reload' };
  const data = await loadHistory({ sessionId }, previous, { window: true }).catch(() => null);
  if (!data) return { kind: 'unavailable' };
  if (data.base !== previous.base || data.presentBase !== previous.presentBase) return { kind: 'reload' };
  return { kind: 'saved', data };
}

/** list の [a, b) の署名の並びを 1 つにまとめた値。a = 0 は先頭 b 件（窓が無いときの、これまでの値と同じ） */
function digestOf(list, b, sigOf, a = 0) {
  let text = "";
  for (let i = a; i < b; i++) text += `${sigOf(list[i])},`;
  return hash53(text);
}

/**
 * 画面が持っている履歴（messages・presents）の続きだけを頼む引数。先頭が変わっていないかを、サーバーが同じ計算で確かめられるよう、
 * 先頭（発言は末尾の TAIL 件を除く。提示は全部）の署名の並びの値（check・presentCheck）を付ける。頼めるほど持っていなければ null（全量）。
 * 持っているのが末尾の窓のとき（opts.base = 窓の最初の発言の通し番号、opts.presentBase = 窓の最初の提示の通し番号）は、
 * from・presentFrom を通し番号で書き、base・presentBase を添える。check は窓の中の分だけの値
 */
export function syncRequest(messages, presents, { base = 0, presentBase = 0 } = {}) {
  const from = base + Math.max(0, messages.length - TAIL), presentFrom = presentBase + presents.length;
  if (from === base && presentFrom === presentBase) return null;
  return {
    from, check: digestOf(messages, from - base, messageSig), presentFrom, presentCheck: digestOf(presents, presents.length, presentSig),
    ...(base || presentBase ? { base, presentBase } : {}),
  };
}

/**
 * サーバー側。loadSession の応答（messages・presents を持つ）を、頼みの先頭が今の履歴と同じなら続きだけに切る。
 * 合わない（途中の発言が書き換わった・圧縮・Codex の書き換え・枝が変わった・件数が足りない）・頼みが無い・壊れているときは、そのまま全量を返す。
 * 差分のときは from・total（発言）と presentFrom・presentTotal（提示）を足す。画面はこの印があるときだけ差分として扱う。
 * 窓の頼み（base・presentBase）は serveHistory が扱う
 */
export function serveFrom(body, args) {
  const from = args?.from, presentFrom = args?.presentFrom;
  if (!Number.isInteger(from) || !Number.isInteger(presentFrom) || from < 0 || presentFrom < 0) return body;
  const messages = body.messages ?? [], presents = body.presents ?? [];
  if (from > messages.length || presentFrom > presents.length) return body;
  if (digestOf(messages, from, m => messageSig(beforeCutValue(m))) !== args.check || digestOf(presents, presentFrom, p => presentSig(beforeCutValue(p))) !== args.presentCheck) return body;
  return { ...body, messages: messages.slice(from), presents: presents.slice(presentFrom), from, total: messages.length, presentFrom, presentTotal: presents.length };
}

/**
 * 画面側。差分の応答を、持っていた履歴（prev。{ messages, presents, base?, presentBase? }）の先頭につないで全量（窓）にする。
 * 差分の印が無ければ（全量。古いサーバー・合わなかったとき）null、印はあるが頼んだ位置・件数と食い違うときは false（全量を取り直す）。
 * 先頭の要素は prev のものをそのまま使うので、続きの行だけが新しい
 */
export function joinReply(prev, data, request) {
  if (!Number.isInteger(data?.from)) return null;
  const messages = data.messages ?? [], presents = data.presents ?? [];
  const base = prev.base ?? 0, presentBase = prev.presentBase ?? 0;
  if (data.from !== request.from || data.presentFrom !== request.presentFrom
    || data.total !== data.from + messages.length || data.presentTotal !== data.presentFrom + presents.length
    || data.from > base + prev.messages.length || data.presentFrom > presentBase + prev.presents.length
    || (data.base ?? 0) !== base || (data.presentBase ?? 0) !== presentBase) return false;
  return { messages: [...prev.messages.slice(0, data.from - base), ...messages], presents: [...prev.presents.slice(0, data.presentFrom - presentBase), ...presents], base, presentBase };
}

// ---------------------------------------------------------------- 窓と本文の遅延

/**
 * 委譲先のエージェント（サブエージェント）を呼ぶツールの既定の一覧。作業ダイアログの過去の一覧は、この呼び出しから子を引き直す。
 * バックエンドは自分のツール名を subagentTools で申告する（describeBackends）。申告が無い・まだ届いていないときだけこの一覧を使う（互換）
 */
export const DEFAULT_SUBAGENT_TOOLS = new Set(['Task', 'Agent', 'collabAgentToolCall', 'subAgentActivity']);

/** 申告（配列・Set）を名前の集合に直す。空・無ければ既定の一覧 */
export const subagentToolSet = (tools) => (tools && (tools.size ?? tools.length) ? new Set(tools) : DEFAULT_SUBAGENT_TOOLS);

/**
 * messages の [from, to) にあるサブエージェントの呼び出しの要約 { id, said, done, failed, at }。
 * said は依頼の最初の行（120 字まで）、done は結果が付いているか、failed は結果がエラーか。窓の手前の分は、サーバーがこれで運ぶ。
 * tools: 認識する名前の集合（配列・Set。既定は DEFAULT_SUBAGENT_TOOLS）、または発言の backend から集合を引く関数
 * （会話の途中でエージェントを替えた履歴は、発言ごとの申告で見分ける。backend の無い発言は呼び出し側が決めた既定で引く）
 */
export function subagentCalls(messages, from = 0, to = messages.length, tools = null) {
  const uniform = typeof tools === "function" ? null : subagentToolSet(tools);
  const namesOf = typeof tools === "function" ? tools : () => uniform;
  const out = [];
  for (let i = from; i < to; i++) {
    const names = namesOf(messages[i]?.backend);
    for (const call of messages[i]?.toolCalls ?? []) {
      if (!names.has(call?.name) || !call.id) continue;
      const said = call.input?.description || call.input?.task || call.input?.prompt;
      out.push({ id: call.id, said: String(said ?? '').split(/\r?\n/).find(Boolean)?.slice(0, 120) ?? '', done: Boolean(call.result), failed: Boolean(call.result?.isError), at: messages[i].at ?? null });
    }
  }
  return out;
}
const earlierOf = (messages, start, tools = null) => {
  const calls = start > 0 ? subagentCalls(messages, 0, start, tools) : [];
  return calls.length ? { earlierCalls: calls } : {};
};

/** 会話を開くときに運ぶ発言の件数・大きさの目安（画面が頼み、サーバーが丸める） */
export const WINDOW_MESSAGES = 50;
export const WINDOW_BYTES = 256 * 1024;
/** 会話を開く最初の 1 回に運ぶ件数。最初の画面に要る分だけ（手前は上へ戻ったときに WINDOW_MESSAGES ずつ足す） */
export const OPEN_MESSAGES = 20;
/** 窓の発言は、大きさの上限に当たっても最低これだけは運ぶ */
const MIN_WINDOW = 6;
/** 頼みの上限（壊れた・悪意のある引数でも全部を数えない） */
const MAX_WINDOW_MESSAGES = 2000;
/** 遡りで特定の発言まで届かせる（reach）ときの大きさの目安。ふつうの遡り（WINDOW_BYTES）より大きい */
const REACH_BYTES = 2 * 1024 * 1024;
/** 本文をこの長さ以上の提示は印だけにする（小さい本文は印にするより直に運んだほうが速い） */
export const LAZY_MIN = 2048;

const sizeOf = (m) => JSON.stringify(m)?.length ?? 0;
const intArg = (v, max = Number.MAX_SAFE_INTEGER) => Number.isInteger(v) && v >= 0 && v <= max ? v : null;

/**
 * 末尾の窓の最初の発言の通し番号。最後の count 件・およそ bytes（0 なら件数だけ）までを運び、最低 MIN_WINDOW 件は運ぶ。
 * 窓の最初が AI の発言なら、手前の人の発言（20 件まで）に寄せる（連続する AI の発言の「続き」の形が窓の頭で変わらないように）。
 * 寄せる分にも容量の上限（頼んだ bytes。無ければ WINDOW_BYTES）を付け、超えるなら寄せず、AI の発言が頭の窓を許す
 * （ツールの結果の大きい AI の発言が続く会話で、さかのぼりだけで窓が上限の数倍にならないように）
 * measure は発言 1 件の大きさの数え方（既定は JSON の長さ）。入力を頭だけにして運ぶ頼みは、運ぶ形の大きさで数える
 */
export function windowStart(messages, count, bytes = 0, end = messages.length, measure = sizeOf) {
  const limit = Math.min(count, MAX_WINDOW_MESSAGES);
  let i = end, size = 0;
  while (i > 0 && end - i < limit) {
    if (bytes > 0 && end - i >= MIN_WINDOW && size >= bytes) break;
    i--;
    if (bytes > 0) size += measure(messages[i]);
  }
  const lookback = bytes > 0 ? bytes : WINDOW_BYTES;
  for (let k = 0, extra = 0; i > 0 && messages[i]?.role !== "user" && k < 20; k++) {
    if (extra + measure(messages[i - 1]) > lookback) break;
    extra += measure(messages[--i]);
  }
  return i;
}

// ---------------------------------------------------------------- ツール呼び出しの入力の遅延

/** 入力の大きい文字列に残す頭の長さ。行の要約（1 行目の 160 字まで）・開く前の見た目に足りる */
export const INPUT_HEAD = 200;
/** 大きい文字列を探す入れ子の深さの上限（壊れた・悪意のある入力でも全部は辿らない。これより深い文字列は全文のまま運ぶ） */
const MAX_INPUT_DEPTH = 16;

/** 入力 1 件の署名。呼び出しの印（lazyInput.sig）と、/tool-input が取りに来た入力を照らすのに使う */
export const inputSig = (input) => hash53(JSON.stringify(input) ?? "");

/** 頭だけの文字列。切り口が絵文字などの組（サロゲートペア）の前半なら 1 字手前で切る。切ったことが分かるよう「…」を足す */
function cutText(value) {
  const text = beforeCut(value);   // 切れ目にまたがる秘密の値の前半を残さない
  let end = INPUT_HEAD;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end--;
  return `${text.slice(0, end)}…`;
}

/** value の中の LAZY_MIN 以上の文字列を頭だけにした写し。変えるところが無ければ value そのもの（写しを作らない） */
function headOf(value, depth) {
  if (typeof value === "string") return value.length >= LAZY_MIN ? cutText(value) : value;
  if (value === null || typeof value !== "object" || depth >= MAX_INPUT_DEPTH) return value;
  let out = null;
  if (Array.isArray(value)) {
    value.forEach((item, k) => {
      const head = headOf(item, depth + 1);
      if (head !== item) { out ??= value.slice(); out[k] = head; }
    });
    return out ?? value;
  }
  for (const key of Object.keys(value)) {
    const head = headOf(value[key], depth + 1);
    if (head !== value[key]) { out ??= { ...value }; out[key] = head; }
  }
  return out ?? value;
}

// 入力のオブジェクトごとに、頭・大きさ・署名・量を 1 度だけ作る（同じ会話を何度も運んでも、数 MiB の入力を数え直さない）。
// 呼び出し（結果などが後から付く）は覚えず、入力だけを覚える。大きい文字列が無い入力は false
const inputInfos = new WeakMap();

/**
 * 呼び出し 1 件の、入力を頭だけにして印（lazyInput = { size, sig, change? }）を付けた写し。元は変えない。
 *   size = 入力の JSON の長さ / sig = inputSig / change = 行の右端の「−N +M」（編集・書き込みの量。画面が全文から数える代わりにサーバーが数えて添える）。
 *   change は、量を持つツールなら { path, del, add }、持たないと分かっているツール（hints が分かっている）なら null、
 *   バックエンドの申告（hints）が分からず種類を決められないときは付けない（画面が頭だけの入力から数える）
 * 運ばないもの: id の無い呼び出し（全文を指せない）・入力が文字列を持たない・LAZY_MIN 以上の文字列が無い・
 *   委譲の呼び出し（names = サブエージェントのツール名・pleiad_delegate。依頼文を画面の状態から読むので全文のまま）
 */
function stubCall(call, names, hints) {
  if (call === null || typeof call !== "object" || typeof call.id !== "string" || !call.id) return call;
  const input = call.input;
  if (input === null || typeof input !== "object") return call;
  if (names.has(call.name) || isPleiadDelegateToolName(call.name)) return call;
  let info = inputInfos.get(input);
  // 伏せる値が変わった後は、覚えた頭を作り直す
  const generation = beforeCutGeneration();
  if (info === undefined || (info && info.generation !== generation)) {
    const head = headOf(input, 0);
    if (head === input) info = false;
    else { const json = JSON.stringify(input); info = { head, size: json.length, sig: hash53(json), change: new Map(), generation }; }
    inputInfos.set(input, info);
  }
  if (!info) return call;
  const lazyInput = { size: info.size, sig: info.sig };
  const kind = changeKind(call.name, hints?.[call.name]?.shape);
  if (kind) {
    if (!info.change.has(kind)) info.change.set(kind, changeOf(kind, input));
    lazyInput.change = info.change.get(kind);
  } else if (hints) lazyInput.change = null;
  return { ...call, input: info.head, lazyInput };
}

/**
 * 発言の toolCalls の入力の大きい文字列を頭だけにして印を付けた写し（stubCall）。変える呼び出しが無ければ message そのもの。
 * tools は subagentCalls と同じ（委譲の呼び出しを見分ける名前の集合、または発言の backend から引く関数）。
 * hintsOf は発言の backend から toolHints（バックエンドが申告したツールの shape）を引く関数（無ければ量は添えない）
 */
export function stubMessage(message, tools = null, hintsOf = null) {
  const calls = message?.toolCalls;
  if (!Array.isArray(calls) || !calls.length) return message;
  const names = (typeof tools === "function" ? tools(message.backend) : null) ?? subagentToolSet(typeof tools === "function" ? null : tools);
  const hints = typeof hintsOf === "function" ? hintsOf(message.backend) : undefined;
  let out = null;
  calls.forEach((call, k) => {
    const stub = stubCall(call, names, hints);
    if (stub !== call) { out ??= calls.slice(); out[k] = stub; }
  });
  return out ? { ...message, toolCalls: out } : message;
}

/**
 * 窓（start 以降の発言）といっしょに運ぶ提示の最初の通し番号。窓の発言に結び付いた提示と、窓の最初の発言より後の時刻の提示（結び付かないもの）、
 * 時刻の無い提示のうち、いちばん小さい通し番号。窓より前に結び付く提示が後ろの番号に混じったときは、窓の中では結び付かない提示として出る
 */
export function presentBaseFor(messages, presents, start) {
  if (start <= 0) return 0;
  const items = buildItems(messages, presents);
  const first = items.find(it => it.kind === "msg" && it.mi === start);
  const firstAt = first?.sortAt ?? 0;
  let min = presents.length;
  for (const it of items) {
    if (it.kind !== "present" || it.pi >= min) continue;
    if (it.anchorMi >= start || (it.anchorMi < 0 && (!it.p?.at || it.sortAt >= firstAt))) min = it.pi;
  }
  return min;
}

/**
 * 大きい本文（content・dataUri）を印（lazy）に置き換えた提示。元は変えない。index = 提示の通し番号（本文を取りに行く URL が使う）。
 * lazy = { i, content?: 元の長さ, dataUri?: 元の長さ }。小さい本文はそのまま運ぶ
 */
export function stubPresent(present, index, minimum = LAZY_MIN) {
  if (present === null || typeof present !== "object") return present;
  present = beforeCutValue(present);
  const big = (v) => typeof v === "string" && v.length >= minimum;
  if (!big(present.content) && !big(present.dataUri)) return present;
  const { content, dataUri, ...rest } = present;
  const lazy = { i: index };
  if (big(content)) lazy.content = content.length; else if (content !== undefined) rest.content = content;
  if (big(dataUri)) lazy.dataUri = dataUri.length; else if (dataUri !== undefined) rest.dataUri = dataUri;
  return { ...rest, lazy };
}

const stubAll = (presents, from, lazy, exact) => lazy ? presents.map((p, k) => stubPresent(p, from + k, exact && (p.kind === 'visualization' || p.dataUri) ? 1 : LAZY_MIN)) : presents;

/**
 * サーバー側。loadSession の応答を、頼みに合わせた形にする。
 *   - 窓・遅延の頼みが無い（古い画面）: serveFrom（これまでの形そのまま）
 *   - older（遡り）: 手前の発言と提示だけ（serveOlder）
 *   - from・check（差分。窓があれば base 付き）が合う: 続きだけ。lazy なら提示は印にする。ただし窓を頼んでいて続きが窓に収まらない（from が窓の手前）なら、差分にせず窓を返す
 *   - tail（件数）: 末尾の窓。応答に base・total・presentBase・presentTotal を足す（差分の印 from は無い）
 *   - それ以外: 全量（lazy なら提示は印）
 * 応答の base の有無が、この仕組みを知っているサーバーの印になる（画面は base が無ければ窓なし・提示は全文として扱う）。
 * 頼みに lazyInput: true があるときだけ、ツール呼び出しの input の大きい文字列を頭だけにして印（lazyInput）を付ける（stubMessage）。
 * 提示の印（lazy）とは別の頼みにしてある（lazy だけを知っている古い画面に、取りに行けない入力を運ばない）。
 * 画面は運ばれた形の発言で署名（messageSig・anchorSig）を数えるので、差分・遡りの照合（check）も、このときは頭だけにした形で数える
 * tools は subagentCalls と同じ（委譲の呼び出しを見分ける名前の集合、または発言の backend から引く関数）。
 * hintsOf は発言の backend から toolHints を引く関数（印に添える変えた量の種類を決める。stubMessage）
 */
export function serveHistory(body, args, tools = null, hintsOf = null) {
  const inputLazy = args?.lazyInput === true;
  const page = args?.older ?? args;
  const rows = body.messages ?? [];
  if (page?.toc) return tocPage(rows, page.toc);
  if (page?.result) {
    const { index, id, sig } = page.result;
    const result = beforeCutValue(rows[index]?.toolCalls?.find(c => c.id === id)?.result);
    return result && hash53(JSON.stringify(result)) === sig ? { result } : { stale: true };
  }
  // 全履歴を伏せ直さず、運ぶ行と照合する行だけ。遅延読み込みの長さ・署名も伏せた後の値で作る。
  const view = (row) => {
    const m = beforeCutValue(row);
    if (!inputLazy) return m;
    const stub = stubMessage(m, tools, hintsOf);
    if (!page?.exact || !stub.toolCalls?.length) return stub;
    return { ...stub, toolCalls: stub.toolCalls.map(c => {
      if (!c.id || !c.result) return c;
      const raw = JSON.stringify(c.result);
      if (raw.length < LAZY_MIN) return c;
      return { ...c, result: { isError: Boolean(c.result.isError ?? c.result.is_error) }, resultSig: hash53(raw) };
    }) };
  };
  if (page?.around || page?.after !== undefined) {
    const presents = body.presents ?? [];
    const count = Math.min(64, intArg(page.count ?? page.tail) || 1);
    const target = page.around ? locate(rows, page.around) : -1;
    const start = target >= 0 ? Math.max(0, target - Math.min(2, Math.floor(count / 3)))
      : Math.min(rows.length, intArg(page.after) ?? Math.max(0, rows.length - count));
    if (page.after !== undefined && (!start || page.check !== anchorSig(view(rows[start - 1])))) return { stale: true };
    const end = Math.min(rows.length, start + count);
    const pb = presentBaseFor(rows, presents, start);
    const pe = end === rows.length ? presents.length : presentBaseFor(rows, presents, end);
    const tail = end === rows.length
      ? { stream: body.stream, streamCursor: body.streamCursor, initialMessageId: body.initialMessageId } : {};
    return { ...(args.older ? tail : body), messages: rows.slice(start, end).map(view), base: start, total: rows.length,
      presents: stubAll(presents.slice(pb, pe), pb, true, true), presentBase: pb, target,
      ...(end < rows.length ? { stream: null, next: end } : {}) };
  }
  if (args?.older && typeof args.older === "object") return serveOlder(body, args.older, args.lazy === true, view);
  const lazy = args?.lazy === true;
  const tail = intArg(args?.tail), windowed = tail !== null && tail > 0;
  const base = intArg(args?.base) ?? 0, presentBase = intArg(args?.presentBase) ?? 0;
  if (!lazy && !windowed && !base && !presentBase && !inputLazy) return serveFrom(body, args);
  const messages = body.messages ?? [], presents = body.presents ?? [];
  const start = windowed && args.exact ? Math.max(0, messages.length - Math.min(64, tail)) : windowed ? windowStart(messages, tail, intArg(args?.tailBytes) ?? 0, messages.length, inputLazy ? (m) => sizeOf(view(m)) : sizeOf) : 0;
  const from = intArg(args?.from), presentFrom = intArg(args?.presentFrom);
  // 差分が合うときは続きだけ。ただし窓を頼んでいるのに続きが窓（tail・tailBytes と頭寄せで決まる末尾の窓）に収まらない
  // （from が窓の手前にある）ときは、差分をやめて下の窓の応答を返す。つなぎ直した画面に窓より大きい続きを一度に送らない
  if (from !== null && presentFrom !== null && base <= from && presentBase <= presentFrom && from <= messages.length && presentFrom <= presents.length
    && (!windowed || from >= start)
    && digestOf(messages, from, (m) => messageSig(view(m)), base) === args.check && digestOf(presents, presentFrom, p => presentSig(beforeCutValue(p)), presentBase) === args.presentCheck) {
    return { ...body, messages: messages.slice(from).map(view), presents: stubAll(presents.slice(presentFrom), presentFrom, lazy, args.exact), from, total: messages.length, base, presentFrom, presentTotal: presents.length, presentBase, ...earlierOf(messages, base, tools) };
  }
  if (!windowed) return { ...body, ...(inputLazy ? { messages: messages.map(view) } : {}), presents: stubAll(presents, 0, lazy), base: 0, total: messages.length, presentBase: 0, presentTotal: presents.length };
  const pb = presentBaseFor(messages, presents, start);
  return { ...body, messages: messages.slice(start).map(view), presents: stubAll(presents.slice(pb), pb, lazy, args.exact), base: start, total: messages.length, presentBase: pb, presentTotal: presents.length, ...earlierOf(messages, start, tools) };
}

/**
 * 画面が窓の手前をさらに頼んだときの応答。older = { before: 窓の最初の通し番号, count, bytes, check: その発言の署名（anchorSig）, presentBefore: 窓の最初の提示の通し番号, reach?: 届かせたい発言の uuid }。
 * reach の発言が窓の手前にあるときは、count・bytes を超えてでもそこまでを 1 回で運ぶ（検索の抜粋から古い発言へ飛ぶとき。2000 件・REACH_BYTES が上限）。
 * before の発言の署名が合わない（手前が書き換わった・圧縮・件数が減った）ときは { stale: true } を返し、画面は読み直す。
 * 合うときは { older: true, messages, presents, base, presentBase } （手前の分だけ。画面は窓の前につなぐ）
 * view は発言を運ぶ形にする関数（入力を頭だけにする頼み。serveHistory）。画面が持っている発言の署名は運ばれた形で数えているので、照合もその形で数える
 */
export function serveOlder(body, older, lazy, view = beforeCutValue) {
  const messages = body.messages ?? [], presents = body.presents ?? [];
  const before = intArg(older.before), presentBefore = intArg(older.presentBefore);
  if (before === null || presentBefore === null || before <= 0 || before >= messages.length || presentBefore > presents.length || anchorSig(view(messages[before])) !== older.check) return { stale: true };
  let count = intArg(older.count) || WINDOW_MESSAGES, bytes = intArg(older.bytes) ?? 0;
  if (typeof older.reach === "string" && older.reach) {
    const at = messages.findIndex((m, i) => i < before && m?.uuid === older.reach);
    if (at >= 0 && before - at > count) { count = before - at; bytes = Math.max(bytes, REACH_BYTES); }
  }
  const start = older.exact ? Math.max(0, before - Math.min(64, count)) : windowStart(messages, count, bytes, before, (m) => sizeOf(view(m)));
  const pb = Math.min(presentBefore, presentBaseFor(messages, presents, start));
  return { older: true, messages: messages.slice(start, before).map(view), presents: stubAll(presents.slice(pb, presentBefore), pb, lazy, older.exact), base: start, presentBase: pb, until: before, presentUntil: presentBefore, total: messages.length };
}

/**
 * 画面側。遡りの応答（serveOlder）を、持っている窓（prev）の前につなぐ。応答が頼んだ位置とつながらないとき（stale・食い違い）は null。
 * 返すのは { messages, presents, base, presentBase }
 */
export function joinOlder(prev, data, request) {
  if (!data?.older || data.until !== request.before || data.presentUntil !== request.presentBefore) return null;
  const messages = data.messages ?? [], presents = data.presents ?? [];
  if (data.base + messages.length !== request.before || data.presentBase + presents.length !== request.presentBefore) return null;
  if (request.before !== (prev.base ?? 0) || request.presentBefore !== (prev.presentBase ?? 0)) return null;
  return { messages: [...messages, ...prev.messages], presents: [...presents, ...prev.presents], base: data.base, presentBase: data.presentBase };
}

/**
 * 静かな読み直しの応答を、画面が持っている窓より狭くしない。応答の窓は頼んだ時の画面を基に切られ、差分が合わなければ画面の高さ分になるので、
 * そのまま描くと読み足した古い行が消える。held は今の画面の窓の最初の通し番号、loadOlder は遡りの読み込み。読めなければそのまま返す
 */
export async function keepDepth(data, held, loadOlder) {
  let joined = data;
  while (joined?.base > held() && joined.messages?.length) {
    const request = { before: joined.base, presentBefore: joined.presentBase ?? 0 };
    const older = await loadOlder({ ...request, count: joined.base - held(), exact: true, check: anchorSig(joined.messages[0]) }).catch(() => null);
    const next = joinOlder(joined, older, request);
    if (!next) break;
    joined = { ...joined, ...next };
  }
  return joined;
}
