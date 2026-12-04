// Codex の会話の履歴を読む（thread/read の代わり）。
//
// thread/read { includeTurns: true } は会話を 1 行の応答で丸ごと返す。画像を作った会話は 1 枚につき 1.6 MB ほどの
// base64（imageGeneration の result）を抱えるので、14 枚で 22 MB を超え、保持役の 1 行の上限（16 MiB）で捨てられる
// （応答が来ないまま待ち続け、会話が開けない・追加の指示が届かない・終わった子が「実行中」のまま残る）。
//
// paginated のスレッド（codex-cli 0.156 以降に作った会話）は、メタデータだけの thread/read の後に
//   thread/turns/list { itemsView: "notLoaded" }  … ターンの並びと時刻（数百バイト）
//   thread/items/list { limit }                   … アイテムを少しずつ
// で読む。画像を含むページの後はページを小さくし、1 行が上限を超えたら（CodexRpc が LINE_OVERFLOW で失敗にする）
// 同じ位置を半分の大きさで読み直す。legacy のスレッドとページ読みを知らない版は、今までどおり 1 回で読む。
// どちらも、保存先（savedPath）がある画像の base64 は捨てる（画面は /local-file で保存先を開く）。
// 1 回の応答は HISTORY_TIMEOUT_MS で打ち切る（他の thread/read と同じ 30 秒）。
//
// codex の thread_history_1.sqlite（thread_items）を直に読む手もあるが、codex の内部の形で、legacy のスレッドが載らず、
// CODEX_HOME ごとに場所が変わるので使わない（docs/specs/host.md「Codex の履歴の読み出し」）。

import { t } from "../i18n.mjs";

export const HISTORY_TIMEOUT_MS = 30_000;
/** CodexRpc が「応答の 1 行が保持役の上限を超えて捨てられた」ときに付ける code */
export const LINE_OVERFLOW = "LINE_OVERFLOW";
/** CodexRpc が時間切れに付ける code */
export const RPC_TIMEOUT = "RPC_TIMEOUT";

const TURNS_PAGE = 100;
const ITEMS_PAGE = 32;
/** 画像を含むページの次の大きさ（1 枚 1.6 MB ほど。上限の 16 MiB に十分な余裕を持たせる） */
const IMAGE_PAGE = 2;
const MAX_PAGES = 20_000;

const noSuchMethod = (err) =>
  err?.code === -32601 || (err?.code === -32600 && /unknown variant/i.test(String(err?.message ?? "")));

/** ページ読みを知らない版だと分かったら、以後は 1 回で読む */
let paging = true;

/** テスト用: 覚えたことを忘れる */
export function resetHistoryState() {
  paging = true;
  tailPaging = true;
}

/** 保存先のある画像から base64 を外す。保存先が無い（古い版・保存に失敗した）ときは画面に出す元なので残す */
export function stripImageData(item) {
  if (item?.type !== "imageGeneration" || !item.savedPath || item.result == null) return item;
  const { result: _drop, ...rest } = item;
  return rest;
}

/**
 * 時間切れと上限超えを、履歴の読み出しの言葉に直す。code はそのまま残す（呼び出し側が見分ける）
 */
export function historyError(err, method, timeoutMs) {
  if (err?.code === LINE_OVERFLOW) {
    return Object.assign(new Error(t("codex.errors.historyTooLarge", { method })), { code: LINE_OVERFLOW, cause: err });
  }
  if (err?.code === RPC_TIMEOUT) {
    return Object.assign(new Error(t("codex.errors.historyTimeout", { method, seconds: Math.round(timeoutMs / 1000) })), { code: RPC_TIMEOUT, cause: err });
  }
  return err;
}

/**
 * スレッドを thread/read { includeTurns: true } と同じ形（thread.turns[].items[]）で返す。無ければ null。
 * 画像の base64 は運ばない（上の説明）
 */
export async function readThread(rpc, threadId, { timeoutMs = HISTORY_TIMEOUT_MS } = {}) {
  const thread = await readThreadTail(rpc, threadId, { timeoutMs });
  if (!thread) return null;
  const { from: _whole, ...rest } = thread;
  return rest;
}

/**
 * 末尾から読む（会話を開くたび・ターンの終わりに、記録に写した分を読み直さない）。
 * anchors は呼び出し側（core/conversations.mjs）が記録に写してある返答（agentMessage）の item id。
 * 新しい方から thread/items/list { sortDirection: "desc" } で読み、最初に当たった返答で止める。
 * 返すのはその返答より後ろのアイテムだけ（並びは古い方から。thread/read と同じ形）と、当たった返答 from: { item, turn }。
 * 必要なターンの時刻は thread/turns/list も新しい方から、当たった返答のターンに届くまで読む。
 * anchors が空・当たらなかった（全部読んだ）・legacy のスレッド・ページ読みを知らない版は、全体を返す（from: null）。
 * 当たらなかったときは読んだアイテムをそのまま使い、読み直さない
 */
export async function readThreadTail(rpc, threadId, { anchors = null, timeoutMs = HISTORY_TIMEOUT_MS } = {}) {
  const call = (method, params) => rpc.request(method, params, timeoutMs);
  const meta = await call("thread/read", { threadId }).catch((err) => { throw historyError(err, "thread/read", timeoutMs); });
  const thread = meta?.thread;
  if (!thread) return null;
  if (paging && thread.historyMode === "paginated") {
    try {
      if (tailPaging && anchors?.size) {
        try {
          return { ...thread, ...await readTailPaged(call, threadId, anchors, timeoutMs) };
        } catch (err) {
          if (!badRequest(err) || noSuchMethod(err)) throw err;
          // 新しい方からの読み（sortDirection: "desc"）を知らない版。以後は全体を前から読む
          tailPaging = false;
          console.error("  codex: thread/items/list を新しい方から読めない版。履歴は前から全体を読む");   // i18n-ignore: サーバーのログ
        }
      }
      return { ...thread, turns: await readPaged(call, threadId, timeoutMs), from: null };
    } catch (err) {
      if (!noSuchMethod(err)) throw err;
      paging = false;
      console.error("  codex: thread/turns/list・thread/items/list を使えない版。履歴は thread/read で 1 回で読む");   // i18n-ignore: サーバーのログ
    }
  }
  const full = await call("thread/read", { threadId, includeTurns: true })
    .catch((err) => { throw historyError(err, "thread/read", timeoutMs); });
  if (!full?.thread) return null;
  return { ...full.thread, turns: (full.thread.turns ?? []).map((turn) => ({ ...turn, items: (turn.items ?? []).map(stripImageData) })), from: null };
}

/** 引数を受け付けない（知らない値・知らない欄）と断られた */
const badRequest = (err) => err?.code === -32602 || err?.code === -32600;

/** 新しい方からの読みを知らない版だと分かったら、以後は前から全体を読む */
let tailPaging = true;

/** ターンの並び（アイテム抜き）と、アイテムの行（{ turnId, item, startedAtMs }。古い方から）を thread/read の形に組む */
function assemble(listed, rows) {
  const turns = [];
  const byId = new Map();
  for (const turn of listed) {
    if (!turn?.id || byId.has(turn.id)) continue;
    const entry = { ...turn, items: [] };
    delete entry.itemsView;
    byId.set(turn.id, entry);
    turns.push(entry);
  }
  for (const row of rows) {
    let turn = byId.get(row.turnId);
    if (!turn) {
      // ターンの一覧を読んだ後に始まったターン。並びの末尾に足す
      turn = synthesizedTurn(row);
      if (row.turnId) byId.set(row.turnId, turn);
      turns.push(turn);
    }
    turn.items.push(row.item);
  }
  return { turns, byId };
}

const synthesizedTurn = (row) => ({ id: row.turnId ?? null, items: [], status: "inProgress", startedAt: row.startedAtMs != null ? Math.floor(row.startedAtMs / 1000) : null });

/** 画像の base64 はページを受け取ったその場で外す（全部読み終えるまで抱えない） */
const keptRow = (row) => ({ turnId: row.turnId, startedAtMs: row.startedAtMs, item: stripImageData(row.item) });

/**
 * thread/items/list を 1 方向に読む。onRow が true を返したらそこで止める（返り値 true）。最後まで読んだら false。
 * 画像を含むページの後はページを小さくし、1 行が上限を超えたら同じ位置を半分の大きさで読み直す
 */
async function readItems(call, threadId, timeoutMs, { sortDirection, first, onRow }) {
  let limit = first;
  let cursor = null;
  let pages = 0;
  // 読み直し（continue）は同じ位置から。do-while の continue は条件を見るので、最初のページで抜けてしまう
  for (;;) {
    if (++pages > MAX_PAGES) throw new Error(t("codex.errors.historyTooManyPages", { pages: MAX_PAGES, method: "thread/items/list" }));
    let res;
    try {
      res = await call("thread/items/list", { threadId, cursor, limit, sortDirection });
    } catch (err) {
      // 1 行が上限を超えた。同じ位置を小さく読み直す（1 件でも超えるなら読めない）
      if (err?.code === LINE_OVERFLOW && limit > 1) {
        limit = Math.max(1, Math.floor(limit / 2));
        pages--;
        continue;
      }
      throw historyError(err, "thread/items/list", timeoutMs);
    }
    let images = false;
    for (const row of res?.data ?? []) {
      if (!row?.item) continue;
      if (row.item.type === "imageGeneration") images = true;
      if (onRow(row)) return true;
    }
    limit = images ? IMAGE_PAGE : Math.min(ITEMS_PAGE, limit * 2);
    cursor = res?.nextCursor ?? null;
    if (!cursor) return false;
  }
}

/** thread/turns/list を 1 方向に読む。done が true を返したらそこで止める */
async function readTurns(call, threadId, timeoutMs, { sortDirection, first, done = () => false }) {
  const listed = [];
  let limit = first;
  let cursor = null;
  let pages = 0;
  do {
    if (++pages > MAX_PAGES) throw new Error(t("codex.errors.historyTooManyPages", { pages: MAX_PAGES, method: "thread/turns/list" }));
    const res = await call("thread/turns/list", { threadId, cursor, limit, sortDirection, itemsView: "notLoaded" })
      .catch((err) => { throw historyError(err, "thread/turns/list", timeoutMs); });
    for (const turn of res?.data ?? []) listed.push(turn);
    limit = Math.min(TURNS_PAGE, limit * 2);
    cursor = res?.nextCursor ?? null;
  } while (cursor && !done(listed));
  return listed;
}

async function readPaged(call, threadId, timeoutMs) {
  const listed = await readTurns(call, threadId, timeoutMs, { sortDirection: "asc", first: TURNS_PAGE });
  const rows = [];
  await readItems(call, threadId, timeoutMs, { sortDirection: "asc", first: ITEMS_PAGE, onRow: (row) => { rows.push(keptRow(row)); } });
  return assemble(listed, rows).turns;
}

/**
 * 末尾の読みの最初のページ。アイテムは 1 件から倍にしていく: 終わった会話では最新のアイテムが起点の返答で、1 件で済む。
 * 起点より前を読みすぎるのは最後のページの分だけで、それまでに読んだ件数を超えない（最初を大きくすると、返答の直前の画像や長い出力まで引く）。
 * ターンの一覧は 1 件が小さいので数件から
 */
const TAIL_FIRST_ITEMS = 1;
const TAIL_FIRST_TURNS = 4;

async function readTailPaged(call, threadId, anchors, timeoutMs) {
  const rows = [];   // 新しい方から
  let anchor = null;
  await readItems(call, threadId, timeoutMs, { sortDirection: "desc", first: TAIL_FIRST_ITEMS, onRow: (row) => {
    if (row.item.type === "agentMessage" && anchors.has(row.item.id)) { anchor = row; return true; }
    rows.push(keptRow(row));
    return false;
  } });
  rows.reverse();
  if (!anchor) {
    // 当たらなかった: 全部読んである。ターンの並びだけ足して全体として返す
    const listed = await readTurns(call, threadId, timeoutMs, { sortDirection: "asc", first: TURNS_PAGE });
    return { turns: assemble(listed, rows).turns, from: null };
  }
  // 後ろのアイテムのターンはどれも当たった返答のターンより新しい。ターンの並びも新しい方から、そのターンに届くまで読む。
  // 走っている間のターンは一覧に載らないことがある（載る前のターンは assemble が行から作る）。そのターンより前に始まったターンまで来たら止める
  const anchorStarted = anchor.startedAtMs != null ? Math.floor(anchor.startedAtMs / 1000) : null;
  const listed = anchor.turnId ? (await readTurns(call, threadId, timeoutMs, { sortDirection: "desc", first: TAIL_FIRST_TURNS,
    done: (turns) => turns.some((turn) => turn?.id === anchor.turnId
      || (anchorStarted != null && Number.isFinite(turn?.startedAt) && turn.startedAt < anchorStarted)) })).reverse() : [];
  // 一覧に無いターンは、全体の読み（assemble）と同じく、そのターンの最初のアイテムの時刻で作る（行の時刻はアイテムごと。後ろだけでは最初が分からない）。
  // 読めなければ手元の最初の行で作る（時刻が後ろにずれるだけ。呼び出し側の確かめが合わなければ全体を読み直す）
  const known = new Set(listed.map((turn) => turn?.id));
  for (const turnId of new Set([anchor, ...rows].map((row) => row.turnId))) {
    if (!turnId || known.has(turnId)) continue;
    known.add(turnId);
    const first = await call("thread/items/list", { threadId, turnId, limit: 1, sortDirection: "asc" }).then((res) => res?.data?.[0] ?? null, () => null);
    if (first?.turnId === turnId) listed.push(synthesizedTurn(first));
  }
  const { turns, byId } = assemble(listed, rows);
  return { turns: turns.filter((turn) => turn.items.length), from: { item: anchor.item, turn: byId.get(anchor.turnId) ?? synthesizedTurn(anchor) } };
}
