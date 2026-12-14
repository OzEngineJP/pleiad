// ホストをまたぐ検索（と会話の一覧）のまとめ。DOM にも通信にも触らない純粋な部分と、1 ホストへの問い合わせを時間で打ち切る小さな非同期の部分。
// 画面は、使うホストごとに sessions.search（検索語が無ければ sessions.list）を呼び、答えをここへ渡す。サーバーはほかのホストに問い合わせない。
//
// ホストごとの状態（HostPage）
//   { hostId, rows, nextCursor, done, shown, total?, partial?, unreached? }
//   rows        取ったがまだ出していない行（そのホストの並びのまま）
//   nextCursor  まだ取っていない続きの位置。undefined = まだ 1 度も取っていない・null = 続きは無い
//   done        続きが無く、rows も空（そのホストはもう出すものが無い）
//   shown       もう出した行の sessionId（続きの頁で同じ行が来ても 2 回出さないため）
//   unreached   答えなかった理由 { state, reason? }。rows が残っていれば、それは今までどおり出す
//
// 並び（ホストをまたいでも、各ホストの中の並びは崩さない）
//   recent     lastModified の新しい順。同じなら hostId・sessionId の昇順
//   relevance  score の高い順（ホストどうしの点数はそのまま比べる）。同じなら lastModified の新しい順、hostId・sessionId の昇順

/** 口の状態の 8 分類（画面が見るのはこれだけ。元の名前では分けない） */
export const HOST_STATES = Object.freeze(['connecting', 'offline', 'cloud-stopped', 'approval-required', 'sign-in-required', 'no-access', 'update-required', 'error']);

/** 1 ホストの問い合わせを待つ長さ。サーバーは索引が古いとき最長 1.5 秒待って答える（core/session-search.mjs の staleWaitMs）。中継を越える分を足した */
export const HOST_SEARCH_TIMEOUT_MS = 10_000;
/** 1 回のまとめで、足りないホストへ取りに行く回数の上限（頁の途中で行が重なって捨てられたときだけ 2 回目以降が要る） */
export const FILL_ROUNDS_MAX = 4;

const TIMEOUT = Symbol('timeout');
const rowIdOf = (row) => row?.sessionId ?? row?.id;
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const modifiedOf = (row) => (Number.isFinite(row?.lastModified) ? row.lastModified : 0);
const scoreOf = (row) => (Number.isFinite(row?.score) ? row.score : 0);

/** 行の同一は (hostId, sessionId)。画面が「出した行」を覚えるときの鍵にも使う */
export const rowKey = (hostId, sessionId) => `${hostId}\u0000${sessionId}`;

const settle = (page) => ({ ...page, done: page.nextCursor === null && page.rows.length === 0 });

/** まだ何も取っていないホストの状態 */
export function newHostPage(hostId) {
  if (typeof hostId !== 'string' || !hostId) throw new TypeError('hostId must be a non-empty string');
  return { hostId, rows: [], nextCursor: undefined, done: false, shown: [] };
}

/**
 * 答えなかったホストにする。page を渡すと、取ってあった行はそのまま残す（出すのは続ける。続きは取りに行かない）。
 * 一覧・検索のために起こさないクラウドのホストや、承認を求めない PC は、はじめからこれで入れる。
 */
export function unreachedPage(hostId, unreached, page = newHostPage(hostId)) {
  const state = HOST_STATES.includes(unreached?.state) ? unreached.state : 'error';
  const reason = unreached?.reason;
  return { ...page, hostId, unreached: { state, ...(reason === undefined || reason === null ? {} : { reason: String(reason) }) } };
}

/**
 * 1 ホストの答え（sessions.search の { sessions, nextCursor, total, partial }、
 * または sessions.list の { sessions, next, total }）を、そのホストの状態の後ろに足す。
 * 取ってある行・もう出した行と同じ sessionId の行は足さない（続きの位置がずれて同じ行が返っても 2 回出さない）。
 * 答えられたので、答えなかった印は外す。
 */
export function appendHostResult(page, result) {
  if (!result || !Array.isArray(result.sessions)) throw new TypeError('host result must have a sessions array');
  const seen = new Set([...page.shown, ...page.rows.map(rowIdOf)]);
  const added = [];
  for (const row of result.sessions) {
    const id = rowIdOf(row);
    if (typeof id !== 'string' || seen.has(id)) continue;
    seen.add(id);
    added.push(row);
  }
  const next = result.nextCursor ?? result.next ?? null;
  const { unreached: _dropped, ...rest } = page;
  return settle({
    ...rest,
    rows: [...page.rows, ...added],
    nextCursor: typeof next === 'string' && next ? next : null,
    ...(Number.isFinite(result.total) ? { total: result.total } : {}),
    ...(typeof result.partial === 'boolean' ? { partial: result.partial } : {}),
  });
}

/** 続きを取りに行くホスト: 答えなかった印が無く、続きがあり、手元の行が limit に足りないもの（答えは appendHostResult で足す） */
export function hostsToFetch(pages, limit) {
  return pages.filter((p) => !p.unreached && p.nextCursor !== null && p.rows.length < limit);
}

/**
 * 手元の行から limit 行までを、並びの順に取り出す（純粋。入力は書き換えない）。
 * 続きを取っていないホストがあるときは、そのホストの行がどこへ入るか分からないので、そこで止める（needsFetch に出す）。
 * @returns {{ rows: object[], pages: object[], total: number, partial: boolean, unreached: object[], hasMore: boolean, needsFetch: string[] }}
 */
export function mergeSearchPage(pages, { sort = 'recent', limit } = {}) {
  if (!Array.isArray(pages)) throw new TypeError('pages must be an array');
  if (!Number.isInteger(limit) || limit < 1) throw new TypeError('limit must be a positive integer');
  if (!['recent', 'relevance'].includes(sort)) throw new TypeError('invalid sort');
  if (new Set(pages.map((p) => p.hostId)).size !== pages.length) throw new TypeError('hostId must be unique');

  const recent = (a, b) => modifiedOf(b.row) - modifiedOf(a.row) || cmp(a.hostId, b.hostId) || cmp(rowIdOf(a.row), rowIdOf(b.row));
  const before = sort === 'recent' ? recent : (a, b) => scoreOf(b.row) - scoreOf(a.row) || recent(a, b);

  const cursors = pages.map((page) => ({ page, at: 0 }));
  const out = [];
  while (out.length < limit) {
    // 続きを取っていないホスト・手元の行を出し切った続きのあるホストがあれば、次の行がどれか決められない
    if (cursors.some(({ page, at }) => !page.unreached && page.nextCursor !== null && at >= page.rows.length)) break;
    let best = null;
    for (const c of cursors) {
      if (c.at >= c.page.rows.length) continue;
      const cand = { c, hostId: c.page.hostId, row: c.page.rows[c.at] };
      if (best === null || before(cand, best) < 0) best = cand;
    }
    if (best === null) break;
    best.c.at++;
    out.push({ ...best.row, hostId: best.hostId });
  }

  const next = cursors.map(({ page, at }) => settle({
    ...page,
    rows: page.rows.slice(at),
    shown: at ? [...page.shown, ...page.rows.slice(0, at).map(rowIdOf)] : page.shown,
  }));
  return {
    rows: out,
    pages: next,
    total: pages.reduce((sum, p) => sum + (Number.isFinite(p.total) ? p.total : 0), 0),
    partial: pages.some((p) => p.partial === true),   // 答えなかったホストは unreached に出す（partial は「写しを読み込み中」だけ。止まったホストで回り続けない）
    unreached: pages.filter((p) => p.unreached).map((p) => ({ hostId: p.hostId, ...p.unreached })),
    hasMore: next.some((p) => p.rows.length > 0 || (!p.unreached && p.nextCursor !== null)),
    needsFetch: out.length < limit ? next.filter((p) => !p.unreached && p.nextCursor !== null && p.rows.length === 0).map((p) => p.hostId) : [],
  };
}

/** 失敗（口の失敗の形 { hostId, state, code?, message? }。それ以外は error）を、答えなかった理由にする */
function unreachedOf(error) {
  const state = HOST_STATES.includes(error?.state) ? error.state : 'error';
  const reason = error?.code ?? error?.message ?? (typeof error === 'string' ? error : undefined);
  return { state, ...(reason === undefined || reason === null || reason === '' ? {} : { reason: String(reason) }) };
}

/**
 * 1 ホストの続きを取って、そのホストの状態に足す。失敗・打ち切りは、答えなかった印を付けた状態で返す（投げない）。
 * 打ち切ったあとに届いた答えは使わない（人がやり直せる）。
 * @param {object} page そのホストの HostPage
 * @param {(hostId: string, args: { cursor?: string, limit: number }) => Promise<object>} request ホストの口で sessions.search（検索語が無ければ sessions.list）を呼ぶ
 */
export async function fetchHostPage(page, request, { limit, timeoutMs = HOST_SEARCH_TIMEOUT_MS } = {}) {
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(TIMEOUT), timeoutMs); });
  try {
    const asked = Promise.resolve().then(() => request(page.hostId, { ...(typeof page.nextCursor === 'string' ? { cursor: page.nextCursor } : {}), limit }));
    asked.catch(() => {});   // 打ち切ったあとの失敗を、誰にも拾われない reject にしない
    const result = await Promise.race([asked, timeout]);
    if (result === TIMEOUT) return unreachedPage(page.hostId, { state: 'error', reason: 'timeout' }, page);
    return appendHostResult(page, result);
  } catch (error) {
    return unreachedPage(page.hostId, unreachedOf(error), page);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 足りないホストへ並べて取りに行き、各ホストが limit 行を持つか、出し切るか、答えなくなるまで繰り返す。
 * @returns {Promise<object[]>} 新しい pages（mergeSearchPage にそのまま渡せる）
 */
export async function fillHostPages(pages, request, { limit, timeoutMs } = {}) {
  let current = pages;
  for (let round = 0; round < FILL_ROUNDS_MAX; round++) {
    const todo = hostsToFetch(current, limit);
    if (!todo.length) break;
    const fetched = await Promise.all(todo.map((page) => fetchHostPage(page, request, { limit, timeoutMs })));
    const byHost = new Map(fetched.map((p) => [p.hostId, p]));
    current = current.map((p) => byHost.get(p.hostId) ?? p);
  }
  return current;
}
