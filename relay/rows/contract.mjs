// 一覧の行の口の決まり（docs/specs/remote-relay.md）。
//
// 行 = チャットかスレッド 1 件の、一覧に出す分だけの情報。正本はその会話のホストで、置き場は写しを持つ。
// 置き場は 3 種類あり、どれも下の Place を同じ意味で実装する。違いを画面とホストに見せない。
//   自前の中継        sqlite.mjs
//   アカウントで使う所  その API のデータベース
//   PC の中          今ある会話とスレッドの表から行を作って返す（写しを持たない。check・put・remove は無い）
// 実装は conformance.mjs の試験に通す。このファイルは何も読み込まない（ブラウザーでも読める）。
//
// ── 口 ─────────────────────────────────────────────────────────
// 本文も返事も JSON。http.mjs がこの形で受ける。認証は、置き場ごとの今のつなぎ方の資格をヘッダーに付ける。
//
//   ホストが送る（ホストの資格）
//     POST /v1/rows/check   { rows: [{ id, hash, state, activityAt, readAt }] } → { need: [id], reads: [{ id, readAt }] }
//     POST /v1/rows/put     { rows: [HostRow] }                         → { skipped: [id] }
//     POST /v1/rows/remove  { ids: [id] }                               → {}
//   端末が読む・既読を書く（端末の資格）
//     POST /v1/rows/list    { cursor?, limit? }      → { epoch, seq, rows: [Row], next, olderThan, hosts: [Host] }
//     POST /v1/rows/changes { epoch, since }         → { epoch, seq, rows: [Row], removed: [{ hostId, id }], hosts: [Host] } か { reset: true }
//     GET  /v1/rows/events                           → text/event-stream。変わるたびに、中身の無い合図（data: {}）
//     POST /v1/rows/read    { reads: [{ hostId, id, readAt }] } → {}
//   断り: { error: code }。code は ERRORS の鍵。
// PC の中の置き場は、つながっている画面が WS の操作 rows.list・rows.changes・rows.read・rows.watch（合図）で読む。返事の形は同じ。
//
// ── 使い方 ───────────────────────────────────────────────────────
// ホスト: つながるたびに、自分の行を全部並べて check を 1 回送る。並びに無い行は置き場から消えるので、一覧を読み終える前に送らない。
//   need の行を put で送り、reads（置き場の方が新しい既読）を自分の既読に取り込む。その後は、変わった行をまるごと put、消えた行を remove。
//   既読だけが変わった時も、その行を put で送り直す。1 台のホストの要求は 1 本ずつ順に送る（追い越すと古い行が残る）。
//   写しをやめる時は、空の check を送る。
// 端末: list を next が null になるまで読み、最初のページの epoch と seq を覚える。events を開き、つながった時と合図が来るたびに、
//   changes を聞いて重ね、返った seq を次の since にする。reset なら list から読み直す。
//   olderThan が null でなければ、それ以前の行は上限で消えていて、一覧に出ない（端末は、つながっているホストに聞いて補うことはしない）。
// 既読: 大きい方の時刻だけが残る。ホストにつながっていれば今までどおりホストへ送り、ホストが put で届ける。止まっているホストの行だけ read で直接書く。
//
// ── 誰が何をできるか ───────────────────────────────────────────────
// 書く: 書ける範囲（Scope）は、要求の資格から決まる。行の中にホストや持ち主を書く欄は無く、範囲の外の行には届かない。
// 読む: canReadRow が真の行だけ。ホストの資格では題を読めない（check が返すのは id と時刻だけ）。
// 題と名前を、ログ・例外の文・要求の path・監査の記録に入れない。

export const LIMITS = Object.freeze({
  rowBytes: 4096,
  title: 200,
  status: 100,
  agent: 40,
  folder: 255,
  id: 200,
  hash: 64,
  checkRows: 100_000,
  putRows: 500,
  readRows: 1000,
  listDefault: 1000,
  listMax: 5000,
});

/** 断りの code と HTTP の状態 */
export const ERRORS = Object.freeze({
  INVALID: 400,       // 形・上限が違う
  UNAUTHORIZED: 401,  // 資格が合わない
  NO_TEAM: 403,       // チームの行は受け取らない（つながっているホストから読む）
  NOT_FOUND: 404,     // その口が無い（古い中継は本文が JSON ではない）。NO_STORAGE と同じに扱う
  TOO_LARGE: 413,     // 本文が大きすぎる
  LIMIT: 429,         // 失敗が続いた接続元・開きすぎた events
  FAILED: 500,
  NO_STORAGE: 501,    // 保存先が無い。今までどおり、つながっているホストに一覧を聞く
});

/** detail は欄の名前だけ。値を入れない */
export class RowError extends Error {
  constructor(code, detail = '') {
    super(detail ? `${code}: ${detail}` : code);
    this.code = code;
  }
}

/** @typedef {'working'|'waiting'|'failed'|'calling'} RowState 動作中・返事待ち・失敗・通話中 */

/**
 * ホストが送る行。時刻はどれもホストの時計のミリ秒。
 * @typedef {object} HostRow
 * @property {string} id                 ホストの中で一意（チャットは会話の id、スレッドは根の投稿の id）
 * @property {string} hash               行の中身が変われば変わる印。作り方はホストが決め、置き場は比べるだけ。readAt は含めない
 * @property {'chat'|'thread'} kind
 * @property {string|null} channelId     スレッドだけ
 * @property {null} workspaceId          個人の行だけを受け取る
 * @property {string|null} agent         エージェントの種類の id（スレッドは null）
 * @property {string} title
 * @property {string|null} folder        作業フォルダーの末尾の名前だけ（パスは断る）。worktree なら元の場所の名前
 * @property {boolean} worktree
 * @property {string|null} status        画面に出す状態の名前（'archive' = アーカイブ、null = 状態なし）
 * @property {RowState|null} state
 * @property {number} createdAt
 * @property {number} activityAt         最後の動き。一覧の並び
 * @property {number|null} newsAt        最後の返信か完了。readAt より後なら未読
 * @property {number} replyCount
 * @property {string[]} botIds           後ろほど新しい
 * @property {number|null} mentionAt     持ち主が最後に @ された時刻
 * @property {number} [readAt]           持ち主の既読
 */

/** 端末が受け取る行。つながっているホストから読む時だけ、チームの行（workspaceId が文字列）もある @typedef {Omit<HostRow, 'hash'|'workspaceId'> & { hostId: string, workspaceId: string|null, readAt: number }} Row */
/** @typedef {{ hostId: string, online: boolean, seenAt: number|null }} Host seenAt: 最後につながっていた時刻 */
/** @typedef {[activityAt: number, hostId: string, id: string]} Cursor 前のページの最後の行の位置。端末は next をそのまま返す */

/**
 * 書くホストと、その行の区切り。要求の資格から決める。照合・置き換え・削除は、必ずこの 3 つで区切る。
 * @typedef {{ workspaceId: string|null, ownerUid: string, hostId: string }} Scope workspaceId: 保存先では、いつも null
 */
/**
 * 読む人。要求の資格から決める。
 * @typedef {{ uid: string, hostIds?: string[], workspaceId?: string|null }} Viewer
 *   hostIds: 資格がホストごとのとき、読めるホスト（無ければホストでは絞らない）
 *   workspaceId: 読むワークスペース（無いか null は個人）。1 回に読めるのは 1 つだけ
 */

/**
 * 置き場。引数は parse* を通した物。
 * epoch と seq: 書き込みのたびに seq が増え、同じ epoch の間は「seq がいくつより後に変わった行」を答えられる。
 * バックアップから戻した時は、必ず違う epoch にする（失われた書き込みの seq を、端末がもう読んでいるため）。
 * 読めるホスト（Viewer.hostIds）が違えば、epoch も違う（読めるようになったホストの、変わっていない行は changes に出ないため）。
 * @typedef {object} Place
 * @property {(scope: Scope, entries: { id: string, hash: string, state: RowState|null, activityAt: number, readAt: number }[]) => Promise<{ need: string[], reads: { id: string, readAt: number }[] }>} check
 *   並びに無い、その区切りの行を消し、足りない行と hash の違う行の id を返す。上限で消した境（olderThan）以前の、持っていない行は求めない（keepRow の行は求める）
 * @property {(scope: Scope, rows: HostRow[]) => Promise<{ skipped: string[] }>} put
 *   行をまるごと置き換える。持ち主の行の合計が上限を超えたら古い行から消す（keepRow の行は残す）。
 *   olderThan 以前の、持っていない行は受け取らず skipped に返す（keepRow の行は受け取る）
 * @property {(scope: Scope, ids: string[]) => Promise<void>} remove
 * @property {(viewer: Viewer, query: { cursor: Cursor|null, limit: number }) => Promise<{ epoch: string, seq: number, rows: Row[], next: Cursor|null, olderThan: number|null }>} list
 *   activityAt・hostId・id の降順。seq は rows を読む前の値（読む間に変わった行は changes で届く）
 * @property {(viewer: Viewer, query: { epoch: string, since: number }) => Promise<{ epoch: string, seq: number, rows: Row[], removed: { hostId: string, id: string }[] } | { reset: true }>} changes
 *   since より後に変わった行の今の形と、消えた行。epoch が違う・古すぎて答えられないなら reset
 * @property {(viewer: Viewer, reads: { hostId: string, id: string, readAt: number }[]) => Promise<void>} read
 *   読めない行・無い行の分は捨てる
 * @property {(viewer: Viewer, onChange: () => void) => Promise<() => void>} watch
 *   読める行が変わるたびに、書き込みが済んでから知らせる（まとめてよい）。返り値でやめる
 */

/**
 * その人がその行（題を含む）を読めるか。見える範囲の判定はここに揃える。
 * 読んでいるワークスペースの、持ち主の行だけ。チームの行を持つのは PC の中の置き場だけで（送れないので保存先には無い）、
 * その人がそのワークスペースに入っているかは、Viewer を作る所が資格で確かめる。
 * @param {Viewer} viewer
 * @param {Scope} scope 行の区切り
 */
export function canReadRow(viewer, { workspaceId, ownerUid, hostId }) {
  return workspaceId === (viewer.workspaceId ?? null) && ownerUid === viewer.uid && (!viewer.hostIds || viewer.hostIds.includes(hostId));
}

export const isUnread = row => (row.newsAt ?? 0) > row.readAt;

/** 上限を超えても消さない行 */
export const keepRow = row => row.state === 'working' || row.state === 'waiting';

/** 行の大きさ（上限の数え方。UTF-8 の JSON） */
export const rowBytes = row => new TextEncoder().encode(JSON.stringify(row)).length;

/** ホストが送る前に、1 行の上限へ収める。botIds を古い方から削る */
export function fitRow(row) {
  let fitted = row;
  while (rowBytes(fitted) > LIMITS.rowBytes && fitted.botIds.length) fitted = { ...fitted, botIds: fitted.botIds.slice(1) };
  return fitted;
}

// ── 検証 ────────────────────────────────────────────────────────

function need(ok, detail) {
  if (!ok) throw new RowError('INVALID', detail);
}
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isTime = v => Number.isSafeInteger(v) && v >= 0;
const isText = (v, max) => typeof v === 'string' && v.length <= max && !v.includes('\0');
const isState = v => [null, 'working', 'waiting', 'failed', 'calling'].includes(v);
const isId = v => isText(v, LIMITS.id) && v.length > 0;

function listOf(body, key, max) {
  need(isObject(body) && Array.isArray(body[key]) && body[key].length <= max, key);
  return body[key];
}

function needIds(ids) {
  need(ids.every(isId) && new Set(ids).size === ids.length, 'id');
}

/** 知らない欄は捨てる（新しいホストと古い置き場の組み合わせで断らない） */
export function parseRow(input) {
  need(isObject(input) && isId(input.id), 'id');
  if (typeof input.workspaceId === 'string') throw new RowError('NO_TEAM');
  need(input.workspaceId === null, 'workspaceId');
  need(isText(input.hash, LIMITS.hash) && input.hash.length > 0, 'hash');
  need(input.kind === 'chat' || input.kind === 'thread', 'kind');
  need(input.kind === 'thread' ? isId(input.channelId) : input.channelId === null, 'channelId');
  need(input.kind === 'chat' ? isText(input.agent, LIMITS.agent) && input.agent.length > 0 : input.agent === null, 'agent');
  need(isText(input.title, LIMITS.title), 'title');
  need(input.folder === null || (isText(input.folder, LIMITS.folder) && !/[\\/]/.test(input.folder)), 'folder');
  need(typeof input.worktree === 'boolean', 'worktree');
  need(input.status === null || isText(input.status, LIMITS.status), 'status');
  need(isState(input.state), 'state');
  need(isTime(input.createdAt) && isTime(input.activityAt) && isTime(input.replyCount), 'number');
  need(input.newsAt === null || isTime(input.newsAt), 'newsAt');
  need(Array.isArray(input.botIds) && input.botIds.every(isId), 'botIds');
  need(input.mentionAt === null || isTime(input.mentionAt), 'mentionAt');
  need(input.readAt === undefined || isTime(input.readAt), 'readAt');
  const { id, hash, kind, channelId, workspaceId, agent, title, folder, worktree, status, state, createdAt, activityAt, newsAt, replyCount, botIds, mentionAt, readAt = 0 } = input;
  const row = { id, hash, kind, channelId, workspaceId, agent, title, folder, worktree, status, state, createdAt, activityAt, newsAt, replyCount, botIds, mentionAt, readAt };
  need(rowBytes(row) <= LIMITS.rowBytes, 'row size');
  return row;
}

export function parseCheck(body) {
  const rows = listOf(body, 'rows', LIMITS.checkRows).map(row => {
    need(isObject(row) && isText(row.hash, LIMITS.hash) && isState(row.state) && isTime(row.activityAt) && isTime(row.readAt), 'check');
    return { id: row.id, hash: row.hash, state: row.state, activityAt: row.activityAt, readAt: row.readAt };
  });
  needIds(rows.map(r => r.id));
  return rows;
}

export function parsePut(body) {
  const rows = listOf(body, 'rows', LIMITS.putRows).map(parseRow);
  needIds(rows.map(r => r.id));
  return rows;
}

export function parseRemove(body) {
  const ids = listOf(body, 'ids', LIMITS.checkRows);
  needIds(ids);
  return ids;
}

export function parseList(body) {
  need(isObject(body), 'list');
  const { cursor = null, limit = LIMITS.listDefault } = body;
  need(cursor === null || (Array.isArray(cursor) && cursor.length === 3 && isTime(cursor[0]) && isId(cursor[1]) && isId(cursor[2])), 'cursor');
  need(Number.isSafeInteger(limit) && limit >= 1 && limit <= LIMITS.listMax, 'limit');
  return { cursor, limit };
}

export function parseChanges(body) {
  need(isObject(body) && isId(body.epoch) && isTime(body.since), 'changes');
  return { epoch: body.epoch, since: body.since };
}

export function parseRead(body) {
  return listOf(body, 'reads', LIMITS.readRows).map(r => {
    need(isObject(r) && isId(r.hostId) && isId(r.id) && isTime(r.readAt), 'reads');
    return { hostId: r.hostId, id: r.id, readAt: r.readAt };
  });
}
