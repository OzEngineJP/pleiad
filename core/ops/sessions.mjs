// sessions.*: 会話に関する操作（検索・一覧・メタ・本文の範囲・題と状態）。
// 画面は WS の invoke から、MCP・CLI も同じ入口から呼ぶ。handler は人間の操作と同じ store・同じイベントを使う。
// 本体はサーバーが ctx.sessions で渡す（list・get・read・setTitle・setStatus。core/server.mjs の opsDeps）。
// sessions.search は会話の題・状態・場所・本文を探す（core/session-search.mjs）。ctx.app.searchSessions を呼ぶ。入力と出力の形が SearchInput / SearchResult。
import { isUnreadCompletion } from '../../web/unread.mjs';
import { z } from 'zod';
import { agentT } from '../i18n.mjs';
import { isInternalConversationMeta } from '../channels/types.mjs';
import { isAutomatedOrigin } from '../external-origin.mjs';
import { defineOp, OpError } from './registry.mjs';
import { CHILD_HOSTS_MAX, normalizeChildHosts } from '../remote/agent-protocol.mjs';
import { beforeCut } from '../../web/before-cut.mjs';
import { maskExcerpt } from './host.mjs';
import { slimRow } from '../session-list-delta.mjs';
import { windowRows } from '../session-list-window.mjs';

const D = (id, key) => `agent:ops.sessions.${id}.${key}`;

/**
 * 「子にも許可」の一覧を変えると、任せられるホストが増えるか（null は制限なし。増える = 広がる）。
 * 保存される形（空白を除いて重複なし）に直してから比べる。大文字小文字は別の ID として扱う（増えたと見なして確かめる側に倒す）
 */
export function widensChildHosts(before, after) {
  if (before === null) return false;
  if (after === null) return true;
  const had = new Set(normalizeChildHosts(before) ?? []);
  return (normalizeChildHosts(after) ?? []).some((h) => !had.has(h));
}

// ---- 上限（定義に書く。AI が 1 回の呼び出しで読む量を抑える）
export const LIST_DEFAULT = 30;
export const LIST_MAX = 100;
/** sessions.roots: 1 回の件数（既定・上限）と、根の本文の字数 */
export const ROOTS_DEFAULT = 30;
export const ROOTS_MAX = 100;
export const ROOT_TEXT_MAX = 2_000;
/** sessions.sentMessages: 1 回の件数（既定・上限）と、1 件の本文の字数 */
export const SENT_DEFAULT = 1;
export const SENT_MAX = 200;
export const SENT_TEXT_MAX = 20_000;
/** sessions.read: messageId の前後それぞれの件数の上限 */
export const READ_SIDE_MAX = 20;
export const READ_SIDE_DEFAULT = 4;
/** sessions.read: 1 件の本文の字数（既定・上限）と、1 回の返りの本文の合計の上限 */
export const READ_CHARS_DEFAULT = 2_000;
export const READ_CHARS_MAX = 8_000;
export const READ_TOTAL_MAX = 40_000;
/** sessions.messageBody: 引用カードに返す 1 件の本文の字数の上限（画面は共通の畳みで切るので、字数では切らない。異常に大きい発言だけ守る） */
export const MESSAGE_BODY_MAX = 200_000;
/** sessions.get の変更の記録（新しい方から）の件数 */
export const GET_CHANGES = 10;

// ---- 純粋な部分（tests/unit/ops-sessions.mjs が直接呼ぶ）

const lastModifiedOf = (row) => (Number.isFinite(row?.lastModified) ? row.lastModified : 0);
export const parentIdOf = (row) => (typeof row?.parent === 'string' ? row.parent : row?.parent?.sessionId ?? null);
const fold = (s) => String(s ?? '').normalize('NFKC').toLowerCase();
const normPath = (p) => String(p ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

/** 新しい順、同じ時刻なら id の昇順。ページ送りの順序を決める */
const order = (a, b) => (lastModifiedOf(b) - lastModifiedOf(a)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export const encodeCursor = (row) => Buffer.from(JSON.stringify([lastModifiedOf(row), row.id])).toString('base64url');
export function decodeCursor(cursor) {
  try {
    const [at, id] = JSON.parse(Buffer.from(String(cursor), 'base64url').toString('utf8'));
    if (Number.isFinite(at) && typeof id === 'string') return { at, id };
  } catch { /* 下で INVALID */ }
  return null;
}

/** 一覧の 1 行（外へ出す欄だけ。アカウント・接続先・下書きなどは出さない） */
export const listRowOf = (row) => ({
  id: row.id, title: row.title ?? '', backend: row.backend, status: row.status ?? null, cwd: row.cwd ?? null, parent: parentIdOf(row),
  delegated: Boolean(row.delegation), lastModified: row.lastModified ?? null, createdAt: row.createdAt ?? null,
});

/**
 * 絞り込みとページ送り。rows は会話の一覧（server.mjs の sessionList。まだ送っていない下書きと、自動で走った会話は除く）。
 * cursor は直前の最後の行の（更新時刻・id）。そこより後ろから返すので、間に会話が増えても重複・取りこぼしが出にくい。
 */
export function pageSessions(rows, { backend, cwd, status, parent, query, includeDelegated = true, limit = LIST_DEFAULT, cursor } = {}) {
  const after = cursor === undefined ? null : decodeCursor(cursor);
  if (cursor !== undefined && !after) throw new OpError('INVALID', 'cursor');
  const needle = query ? fold(query).trim() : '';
  const root = cwd ? normPath(cwd) : '';
  const picked = rows.filter((r) => r && !r.unsent)
    // 旧内部会話（心拍・学習の隠れた会話。Issue #180）は includeDelegated と独立に常に外す
    .filter((r) => !isInternalConversationMeta(r))
    // 自動で走った会話（codex exec・claude -p など）は、画面の一覧と同じ判定で外す。探すときは sessions.search（作成元の絞り込みも）
    .filter((r) => !isAutomatedOrigin(r.origin))
    .filter((r) => !backend || r.backend === backend)
    .filter((r) => status === undefined || (r.status ?? null) === (status === '' ? null : status))
    .filter((r) => !parent || parentIdOf(r) === parent)
    .filter((r) => includeDelegated || !r.delegation)
    .filter((r) => !root || (normPath(r.cwd) === root || normPath(r.cwd).startsWith(`${root}/`)))
    .filter((r) => !needle || fold(r.title).includes(needle))
    .sort(order);
  const { page, next } = slicePage(picked, limit, after);
  return { total: picked.length, sessions: page.map(listRowOf), next };
}

function slicePage(picked, limit, after) {
  const start = after ? picked.findIndex(r => order({ id: after.id, lastModified: after.at }, r) < 0) : 0;
  const page = start < 0 ? [] : picked.slice(start, start + limit);
  return { page, next: page.length && start + limit < picked.length ? encodeCursor(page.at(-1)) : null };
}

/** 脇の一覧。選択中の行とその親はページの位置に含めない。 */
export function sidebarPage(rows, { size, cursor, keep, recentOnly = false, listed: withBots = false }) {
  const byId = new Map(rows.map(r => [r.id, r]));
  const listed = rows.filter(r => (withBots || !r.bot) && (!r.delegation || r.delegation.remote || !byId.has(r.delegation.parentSessionId)));
  const after = cursor ? decodeCursor(cursor) : null;
  if (cursor && !after) throw new OpError('INVALID', 'cursor');
  listed.sort(order);
  // 続きの位置までを差分の対象に残す。間に先頭へ増えた分も含める。
  const start = after ? listed.findIndex(r => order({ id: after.id, lastModified: after.at }, r) < 0) : 0;
  // 閉じた引き出しの 1 件は、起動時に開ける最近の会話（mostRecentSession）にする。
  const recent = recentOnly && listed.find(row => !row.unsent && !row.delegation);
  const { page, next } = recentOnly
    ? { page: recent ? [recent] : [], next: null }
    : slicePage(listed, start < 0 ? listed.length : start + size, null);
  const selected = new Set(page);
  // listed の一覧は bot の題も検索する。開いている家族はページの件数に含めない。
  if (withBots) {
    // ほかのホストの画面の中断の帯は件数が要るので、更新で中断した会話はページの外でも返す（帯は委譲の子を数えない）
    for (const r of listed) if (r.interrupted?.reason === 'update' && !r.delegation) selected.add(r);
    const shown = windowRows(rows, { page: selected, keep });
    return { rows: shown, next, loaded: page.length, unread: 0 };
  }
  for (const id of Array.isArray(keep) ? keep.slice(0, 20) : []) {
    let row = byId.get(id);
    const seen = new Set();
    while (row && !seen.has(row)) {
      seen.add(row);
      selected.add(row);
      row = byId.get(row.delegation?.parentSessionId ?? parentIdOf(row));
    }
  }
  // 返した行は手元の既読も踏まえて画面で判定する。
  const unread = listed.filter(r => !selected.has(r) && isUnreadCompletion(r.completedAt, r.readAt)).length;
  return { rows: [...selected], next, loaded: page.length, unread };
}

/**
 * messageId の前後の発言を返す。messageId を省けば末尾（最後の発言を中心にする）。
 * 1 件は maxChars 字まで、合計は READ_TOTAL_MAX 字まで。超えた分は切り、truncated・hasMoreAfter で知らせる。
 */
export function readWindow(messages, { messageId, before = READ_SIDE_DEFAULT, after = READ_SIDE_DEFAULT, maxChars = READ_CHARS_DEFAULT, masker = null } = {}) {
  const list = messages.filter((m) => m && typeof m === 'object' && (m.role === 'user' || m.role === 'assistant'));
  if (!list.length) return { total: 0, from: 0, to: 0, messages: [], hasMoreBefore: false, hasMoreAfter: false };
  const anchor = messageId === undefined ? list.length - 1 : list.findIndex((m) => m.uuid === messageId);
  if (anchor < 0) throw new OpError('MESSAGE_NOT_FOUND', 'message');
  const lo = Math.max(0, anchor - before), hi = Math.min(list.length - 1, anchor + after);
  let budget = READ_TOTAL_MAX;
  const out = [];
  let stoppedAt = null;
  for (let i = lo; i <= hi; i++) {
    if (budget <= 0) { stoppedAt = i; break; }
    const m = list[i];
    // 返す本文は、1 件の字数と合計の字数で切る前に伏せる（値の途中で切れた前半・後半を残さない）
    const full = masker ? masker.json(String(m.text ?? '')) : beforeCut(String(m.text ?? ''));
    const text = full.slice(0, Math.min(maxChars, budget));
    budget -= text.length;
    const tools = Array.isArray(m.toolCalls) ? m.toolCalls.map((c) => c?.name).filter(Boolean) : [];
    out.push({ index: i, uuid: m.uuid ?? null, role: m.role, at: m.at ?? null, text, truncated: text.length < full.length, ...(tools.length ? { tools } : {}) });
  }
  return { total: list.length, from: lo, to: out.length ? out[out.length - 1].index : lo, messages: out, hasMoreBefore: lo > 0, hasMoreAfter: (stoppedAt ?? hi + 1) < list.length };
}

/** 変更の記録の 1 行（新しい方から GET_CHANGES 件）。誰が・どこから・どの会話の AI かを残す */
export const changeRow = (c) => ({ at: c.at, by: c.by, ...(c.via ? { via: c.via } : {}), ...(c.bySession ? { bySession: c.bySession } : {}),
  ...(c.byDevice ? { byDevice: c.byDevice } : {}),
  field: c.field, from: c.from ?? null, to: c.to ?? null, reason: c.reason ?? null });

// ---- 操作

// ---- sessions.search（本文まで探す）
const DS = (key) => `agent:ops.sessions.search.${key}`;

const stamp = z.union([z.string(), z.number()]);

const searchInput = z.object({
  query: z.string().max(2000).describe(DS('query')),
  filters: z.object({
    backends: z.array(z.string()).max(20).optional().describe(DS('backends')),
    origin: z.enum(['pleiad', 'external']).optional().describe(DS('origin')),
    cwd: z.string().optional().describe(DS('cwd')),
    status: z.string().nullable().optional().describe(DS('status')),
    since: stamp.optional().describe(DS('since')),
    until: stamp.optional().describe(DS('until')),
    speaker: z.enum(['any', 'user', 'assistant']).optional().describe(DS('speaker')),
    includeDelegated: z.boolean().optional().describe(DS('includeDelegated')),
    includeToolInputs: z.boolean().optional().describe(DS('includeToolInputs')),
    sessionIds: z.array(z.string()).max(500).optional().describe(DS('sessionIds')),
  }).strict().optional().describe(DS('filters')),
  sort: z.enum(['relevance', 'recent']).optional().describe(DS('sort')),
  limit: z.number().int().min(1).max(200).optional().describe(DS('limit')),
  cursor: z.string().optional().describe(DS('cursor')),
  hitsPerSession: z.number().int().min(1).max(10).optional().describe(DS('hitsPerSession')),
});

const hit = z.object({
  uuid: z.string(),
  index: z.number().int(),
  role: z.enum(['user', 'assistant', 'tool']),
  at: z.string(),
  excerpt: z.string(),
  ranges: z.array(z.tuple([z.number().int(), z.number().int()])),
});

const searchOutput = z.object({
  total: z.number().int(),
  partial: z.boolean(),
  nextCursor: z.string().optional(),
  sessions: z.array(z.object({
    sessionId: z.string(),
    title: z.string(),
    status: z.string().nullable(),
    cwd: z.string(),
    backend: z.string(),
    lastModified: z.number(),
    parentSessionId: z.string().optional(),
    origin: z.object({ by: z.enum(['pleiad', 'external', 'automated']), place: z.string().optional() }).optional(),
    score: z.number(),
    matched: z.array(z.enum(['title', 'status', 'place', 'message', 'toolInput'])),
    hitCount: z.number().int(),
    hits: z.array(hit),
  })),
});

const searchOps = [
  defineOp({
    whenStopped: 'unavailable',
    id: 'sessions.search',
    summary: 'agent:ops.sessions.search.summary',
    risk: 'read',
    input: searchInput,
    output: searchOutput,
    surfaces: { ui: true, mcp: 'direct', cli: { path: ['sessions', 'search'], positional: 'query' } },
    // サーバーが ctx.app.searchSessions（core/session-search.mjs の search）を渡す。壊れた入力（語が多すぎる・cursor）は INVALID にする
    handler: async (ctx, args) => {
      try {
        return await ctx.app.searchSessions(args, { maskValues: ctx.secretMask?.values });
      } catch (e) {
        if (e instanceof TypeError || e instanceof RangeError) throw new OpError('INVALID', e.message);
        throw e;
      }
    },
  }),
  // 入力欄の ↑ で呼び出す送信済みのメッセージ。画面だけが使う。本文は検索の写しから
  defineOp({
    whenStopped: 'unavailable',
    id: 'sessions.sentMessages',
    summary: 'agent:ops.sessions.sentMessages.summary',
    risk: 'read',
    input: z.object({
      sessionId: z.string().min(1).max(200).optional().describe(D('sentMessages', 'sessionId')),
      shell: z.boolean().optional().describe(D('sentMessages', 'shell')),
      limit: z.number().int().min(1).max(SENT_MAX).optional().describe(D('sentMessages', 'limit')),
      offset: z.number().int().min(0).max(100000).optional().describe(D('sentMessages', 'offset')),
    }),
    output: z.object({ items: z.array(z.object({ sessionId: z.string(), title: z.string(), uuid: z.string(), at: z.string().nullable(), text: z.string() })), nextOffset: z.number().int().nullable() }),
    surfaces: { ui: true, mcp: false, cli: false },
    handler: (ctx, args) => ctx.app.sentMessages(args),
  }),
  // 一時チャットの流れ: 会話ごとに、最初のあなたの発言を根の投稿に見立てた行。新しい順に limit 件
  defineOp({
    whenStopped: 'background',
    id: 'sessions.roots',
    summary: 'agent:ops.sessions.roots.summary',
    risk: 'read',
    input: z.object({
      before: z.number().int().positive().optional().describe(D('roots', 'before')),
      limit: z.number().int().min(1).max(ROOTS_MAX).optional().describe(D('roots', 'limit')),
    }),
    output: z.object({ roots: z.array(z.object({ sessionId: z.string(), title: z.string(), lastModified: z.number(), createdAt: z.union([z.string(), z.number()]).nullable(),
      first: z.object({ uuid: z.string(), at: z.string().nullable(), text: z.string() }).nullable(), count: z.number().int().nullable() })), nextBefore: z.number().nullable() }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['sessions', 'roots'] } },
    handler: (ctx, args) => ctx.app.sessionRoots(args, ctx.secretMask),
  }),
];

// ---- 会話の一覧・メタ・本文・題と状態
const sessionId = (id) => z.string().min(1).max(200).describe(D(id, 'sessionId'));
const optionalSessionId = (id) => z.string().min(1).max(200).optional().describe(D(id, 'sessionId'));
const reasonFields = (id) => ({
  reasonKey: z.string().max(80).optional().describe(D(id, 'reasonKey')),
  reasonParams: z.record(z.string(), z.unknown()).optional().describe(D(id, 'reasonParams')),
  backend: z.string().max(40).optional().describe(D(id, 'backend')),
});

/** AI は sessionId を省けば自分の会話。人間（画面）は省けない */
function targetOf(ctx, given) {
  const id = given ?? ctx.actor.sessionId;
  if (!id) throw new OpError('INVALID', agentT(ctx.locale, 'ops.errors.sessionRequired'));
  return id;
}
const missing = (ctx, id) => new OpError('SESSION_NOT_FOUND', agentT(ctx.locale, 'ops.errors.SESSION_NOT_FOUND', { id }));

async function sessionFound(ctx, { sessionId: id, includeInternal }) {
  const found = await ctx.sessions.get(id, { includeInternal: Boolean(includeInternal) });
  if (!found) throw missing(ctx, id);
  return found;
}
function getRow({ row, children, history }, ctx) {
  // 設定の変更履歴には JSON の先頭と省略記号だけが保存されることがある。
  const setting = item => typeof item?.value === 'string' && item.value.endsWith('…')
    ? { ...item, value: maskExcerpt(ctx, item.value, true, '…') } : item;
  const change = c => c.field === 'setting' && ctx?.secretMask
    ? changeRow({ ...c, from: setting(c.from), to: setting(c.to) }) : changeRow(c);
  return { ...listRowOf(row), mode: row.mode ?? null, model: row.model || null, effort: row.effort || null, children,
    changes: (history ?? []).slice(-GET_CHANGES).reverse().map(change) };
}

const listItem = z.object({ id: z.string(), title: z.string(), backend: z.string(), status: z.string().nullable(), cwd: z.string().nullable(),
  parent: z.string().nullable(), delegated: z.boolean(), lastModified: z.number().nullable(), createdAt: z.union([z.string(), z.number()]).nullable() });

export const sessionOps = [
  ...searchOps,

  defineOp({
    whenStopped: 'background',
    id: 'sessions.list',
    summary: 'agent:ops.sessions.list.summary',
    risk: 'read',
    input: z.object({
      backend: z.string().max(40).optional().describe(D('list', 'backend')),
      cwd: z.string().max(4096).optional().describe(D('list', 'cwd')),
      status: z.string().max(200).optional().describe(D('list', 'status')),
      parent: z.string().max(200).optional().describe(D('list', 'parent')),
      query: z.string().max(200).optional().describe(D('list', 'query')),
      includeDelegated: z.boolean().optional().describe(D('list', 'includeDelegated')),
      limit: z.number().int().min(1).max(LIST_MAX).optional().describe(D('list', 'limit')),
      cursor: z.string().max(400).optional().describe(D('list', 'cursor')),
    }),
    output: z.object({ total: z.number().int(), sessions: z.array(listItem), next: z.string().nullable() }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['sessions', 'list'] } },
    legacyCommand: 'listSessions',
    handler: async (ctx, args) => {
      try { return pageSessions(await ctx.sessions.list(), args); }
      catch (e) { if (e instanceof OpError && e.code === 'INVALID') throw new OpError('INVALID', agentT(ctx.locale, 'ops.errors.badCursor')); throw e; }
    },
    // 画面のサイドバーは、下書きの会話・状態・圧縮・中断・委譲の記録・作業場所など全部の欄を持つ行を、上限なしで読む
    uiHandler: (ctx) => ctx.sessions.rows(),
  }),

  defineOp({
    whenStopped: 'unavailable',
    paging: { fixed: 'One session and its metadata' },
    id: 'sessions.get',
    summary: 'agent:ops.sessions.get.summary',
    risk: 'read',
    scope: 'session',
    input: z.object({ sessionId: sessionId('get'),
      // 確実な旧内部会話（心拍・学習の隠れた会話。Issue #180）は既定で返さない。診断のときだけ true で読む
      includeInternal: z.boolean().optional().describe(D('get', 'includeInternal')) }),
    output: listItem.extend({ mode: z.string().nullable(), model: z.string().nullable(), effort: z.string().nullable(), children: z.array(z.string()),
      changes: z.array(z.object({ at: z.string(), by: z.string(), via: z.string().optional(), bySession: z.string().optional(), field: z.string(), from: z.unknown(), to: z.unknown(), reason: z.string().nullable() })) }),
    surfaces: { ui: true, mcp: 'direct', cli: { path: ['sessions', 'get'], positional: ['sessionId'] } },
    handler: async (ctx, args) => getRow(await sessionFound(ctx, args), ctx),
    // 画面（人）には、一覧の行と同じ全部の欄（次のターンの予約 nextSettings・自動選択 autoPick・接続先など）も添える。
    // ほかのホストの会話は手元の一覧に無いので、開いている会話の入力欄はこの 1 行だけをそのホストから読む
    uiHandler: async (ctx, args) => {
      const found = await sessionFound(ctx, args);
      return { ...slimRow(found.row), ...getRow(found) };
    },
  }),

  defineOp({
    whenStopped: 'unavailable',
    id: 'sessions.read',
    summary: 'agent:ops.sessions.read.summary',
    risk: 'read',
    scope: 'session',
    input: z.object({
      sessionId: sessionId('read'),
      messageId: z.string().min(1).max(200).optional().describe(D('read', 'messageId')),
      before: z.number().int().min(0).max(READ_SIDE_MAX).optional().describe(D('read', 'before')),
      after: z.number().int().min(0).max(READ_SIDE_MAX).optional().describe(D('read', 'after')),
      maxChars: z.number().int().min(100).max(READ_CHARS_MAX).optional().describe(D('read', 'maxChars')),
      // 確実な旧内部会話は既定で返さない（Issue #180）。診断のときだけ true で読む
      includeInternal: z.boolean().optional().describe(D('read', 'includeInternal')),
    }),
    output: z.object({ total: z.number().int(), from: z.number().int(), to: z.number().int(), hasMoreBefore: z.boolean(), hasMoreAfter: z.boolean(),
      messages: z.array(z.object({ index: z.number().int(), uuid: z.string().nullable(), role: z.string(), at: z.string().nullable(), text: z.string(), truncated: z.boolean(), tools: z.array(z.string()).optional() })) }),
    surfaces: { ui: true, mcp: 'direct', cli: { path: ['sessions', 'read'], positional: ['sessionId'] } },
    handler: async (ctx, { sessionId: id, includeInternal, ...window }) => {
      const messages = await ctx.sessions.read(id, { includeInternal: Boolean(includeInternal) });
      if (messages === null) throw missing(ctx, id);
      try {
        return { sessionId: id, ...readWindow(messages, { ...window, masker: ctx.secretMask }) };
      } catch (e) { if (e instanceof OpError && e.code === 'MESSAGE_NOT_FOUND') throw new OpError('MESSAGE_NOT_FOUND', agentT(ctx.locale, 'ops.errors.MESSAGE_NOT_FOUND', { id: window.messageId })); throw e; }
    },
  }),

  // 画面の引用カード専用。発言 1 件の全文と、その発言に付いた提示（visualize・画像・HTML）を返す。bot・CLI には出さない（本文は sessions.read）
  defineOp({
    whenStopped: 'background',
    paging: { fixed: 'One message and its embedded attachments' },
    id: 'sessions.messageBody',
    summary: 'agent:ops.sessions.messageBody.summary',
    risk: 'read',
    scope: 'session',
    input: z.object({
      sessionId: sessionId('messageBody'),
      messageId: z.string().min(1).max(200).describe(D('messageBody', 'messageId')),
    }),
    output: z.object({ uuid: z.string().nullable(), role: z.string(), at: z.string().nullable(), text: z.string(), truncated: z.boolean(),
      presents: z.array(z.record(z.string(), z.unknown())) }),
    surfaces: { ui: true, mcp: false, cli: false },
    handler: async (ctx, { sessionId: id, messageId }) => {
      const found = await ctx.sessions.messageBody(id, messageId);
      if (found === null) throw missing(ctx, id);
      if (!found.message) throw new OpError('MESSAGE_NOT_FOUND', agentT(ctx.locale, 'ops.errors.MESSAGE_NOT_FOUND', { id: messageId }));
      const { message, presents } = found;
      const full = String(message.text ?? '');
      const text = full.slice(0, MESSAGE_BODY_MAX);
      return { uuid: message.uuid ?? null, role: message.role, at: message.at ?? null, text, truncated: text.length < full.length, presents };
    },
  }),

  defineOp({
    whenStopped: 'wake',
    id: 'sessions.setTitle',
    summary: 'agent:ops.sessions.setTitle.summary',
    risk: 'write',
    riskReason: "The title change is kept in the conversation's change log (previous value, reason, who changed it) and can be undone. A human can change another conversation's title too, so an agent is treated the same",
    scope: 'session',
    input: z.object({
      sessionId: optionalSessionId('setTitle'),
      title: z.string().trim().min(1).max(200).describe(D('setTitle', 'title')),
      reason: z.string().max(500).optional().describe(D('setTitle', 'reason')),
      ...reasonFields('setTitle'),
    }),
    output: z.object({ sessionId: z.string(), title: z.string() }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['sessions', 'rename'], positional: ['sessionId', 'title'] } },
    legacyCommand: 'setTitle',
    handler: async (ctx, { sessionId: given, title, reason, reasonKey, reasonParams, backend }) => {
      const id = targetOf(ctx, given);
      if (!(await ctx.sessions.get(id))) throw missing(ctx, id);
      await ctx.sessions.setTitle(id, title, { actor: ctx.actor, reason: ctx.principal.by === 'human' ? (ctx.sessions.clientReason?.({ reason, reasonKey, reasonParams }) ?? reason) : reason, backend });
      return { sessionId: id, title };
    },
  }),

  defineOp({
    whenStopped: 'wake',
    id: 'sessions.setStatus',
    summary: 'agent:ops.sessions.setStatus.summary',
    risk: 'write',
    riskReason: "The status change is kept in the conversation's change log (previous value, reason, who changed it) and can be undone. A human can change another conversation's status too, so an agent is treated the same",
    scope: 'session',
    input: z.object({
      sessionId: optionalSessionId('setStatus'),
      status: z.string().trim().max(60).describe(D('setStatus', 'status')),
      reason: z.string().max(500).optional().describe(D('setStatus', 'reason')),
      alone: z.boolean().optional().describe(D('setStatus', 'alone')),
      icon: z.string().max(16).optional().describe(D('setStatus', 'icon')),
      ...reasonFields('setStatus'),
    }),
    output: z.object({ sessionId: z.string(), status: z.string(), moved: z.array(z.string()) }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['sessions', 'status'], positional: ['sessionId', 'status'] } },
    legacyCommand: 'setStatus',
    handler: async (ctx, { sessionId: given, status, reason, alone, icon, reasonKey, reasonParams, backend }) => {
      const id = targetOf(ctx, given);
      if (!(await ctx.sessions.get(id))) throw missing(ctx, id);
      const moved = await ctx.sessions.setStatus(id, status, { actor: ctx.actor, reason: ctx.principal.by === 'human' ? (ctx.sessions.clientReason?.({ reason, reasonKey, reasonParams }) ?? reason) : reason, alone, backend });
      if (icon) await ctx.statuses.setIcon(status, icon, ctx.actor);
      return { sessionId: id, status, moved };
    },
  }),

  // 会話の「子にも許可」のホスト。この会話の AI が、ほかの PC（ホスト）へ子を任せてよい範囲。まだ決めていない会話は一覧の制限なし（hosts: null）
  defineOp({
    whenStopped: 'unavailable',
    paging: { fixed: 'Host routing settings for one session' },
    id: 'sessions.childHosts',
    summary: 'agent:ops.sessions.childHosts.summary',
    risk: 'read',
    scope: 'session',
    input: z.object({ sessionId: sessionId('childHosts') }),
    output: z.object({ sessionId: z.string(), hosts: z.array(z.string()).nullable(), by: z.string().nullable(), via: z.string().nullable(), at: z.string().nullable() }),
    surfaces: { ui: true, mcp: false, cli: false },
    handler: async (ctx, { sessionId: id }) => {
      if (!(await ctx.sessions.get(id))) throw missing(ctx, id);
      const rec = await ctx.sessions.childHosts(id);
      return { sessionId: id, hosts: rec?.hosts ?? null, by: rec?.by ?? null, via: rec?.via ?? null, at: rec?.at ?? null };
    },
  }),

  // 「子にも許可」のホストを決める。hosts は hostId の配列で、空の配列は「どのホストにも任せない」、null は「一覧の制限なし」に戻す。
  // 人は承認カードなしで変えられる。AI が広げる向き（一覧を増やす・制限なしに戻す）は関所を緩めるので承認カード（guarded）を挟み、
  // 狭める向きは確認なしで通す。変えた人・経路は変更の記録に残る
  defineOp({
    whenStopped: 'wake',
    id: 'sessions.setChildHosts',
    summary: 'agent:ops.sessions.setChildHosts.summary',
    risk: 'write',
    riskReason: 'Narrowing the list of hosts a conversation may hand children to only closes a gate, and a human can set any list. Widening it (adding a host, or going back to no limit) lets the conversation delegate to more machines, so riskOf raises that to guarded when an AI asks',
    scope: 'session',
    input: z.object({
      sessionId: sessionId('setChildHosts'),
      hosts: z.array(z.string().min(1).max(200)).max(CHILD_HOSTS_MAX).nullable().describe(D('setChildHosts', 'hosts')),
      reason: z.string().max(500).optional().describe(D('setChildHosts', 'reason')),
    }),
    output: z.object({ sessionId: z.string(), hosts: z.array(z.string()).nullable(), changed: z.boolean() }),
    riskOf: async (ctx, args) => {
      if (ctx.principal?.by !== 'agent') return 'write';
      const id = targetOf(ctx, args.sessionId);
      return widensChildHosts((await ctx.sessions.childHosts(id))?.hosts ?? null, args.hosts) ? 'guarded' : 'write';
    },
    confirm: async (ctx, args) => {
      const id = targetOf(ctx, args.sessionId);
      const before = (await ctx.sessions.childHosts(id))?.hosts ?? null;
      const show = (list) => (list === null ? null : list.length ? list.join(', ') : '[]');
      return { before: { hosts: before }, loosens: widensChildHosts(before, args.hosts), rows: [{ path: 'childHosts', before: show(before), after: show(args.hosts) }] };
    },
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['sessions', 'setChildHosts'], positional: ['sessionId'] } },
    handler: async (ctx, { sessionId: given, hosts }) => {
      const id = targetOf(ctx, given);
      if (!(await ctx.sessions.get(id))) throw missing(ctx, id);
      const out = await ctx.sessions.setChildHosts(id, hosts, { actor: ctx.actor, via: ctx.principal.via });
      return { sessionId: id, hosts: out.hosts, changed: out.changed };
    },
  }),

  // 会話を分ける（画面の「ここから分岐」と同じ経路）。親の履歴をそのまま写した新しい会話ができるだけで、親は変わらない。分岐は親と同じ承認モードで始まる
  defineOp({
    whenStopped: 'wake',
    id: 'sessions.fork',
    summary: 'agent:ops.sessions.fork.summary',
    risk: 'write',
    riskReason: 'Forking only creates a new conversation as a copy of the history; the parent is untouched and the copy starts with the same approval mode as the parent, so no gate is loosened. A human can fork any conversation, so an agent is treated the same',
    scope: 'session',
    input: z.object({
      sessionId: optionalSessionId('fork'),
      upToMessageId: z.string().min(1).max(200).optional().describe(D('fork', 'upToMessageId')),
      beforeMessageId: z.string().min(1).max(200).optional().describe(D('fork', 'beforeMessageId')),
      title: z.string().trim().min(1).max(200).optional().describe(D('fork', 'title')),
      reason: z.string().max(500).optional().describe(D('fork', 'reason')),
      ...reasonFields('fork'),
    }),
    output: z.object({ sessionId: z.string(), parent: z.string() }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['sessions', 'fork'], positional: ['sessionId'] } },
    legacyCommand: 'fork',
    handler: async (ctx, { sessionId: given, upToMessageId, beforeMessageId, title, reason, reasonKey, reasonParams, backend }) => {
      const id = targetOf(ctx, given);
      if (!(await ctx.sessions.get(id))) throw missing(ctx, id);
      const forked = await ctx.sessions.fork({ sessionId: id, upToMessageId, beforeMessageId, title,
        reason: ctx.principal.by === 'human' ? (ctx.sessions.clientReason?.({ reason, reasonKey, reasonParams }).reason ?? reason) : reason, backend }, { actor: ctx.actor });
      return { sessionId: forked.sessionId, parent: id };
    },
  }),

  // 会話のモデルを替える。走っているターンにも即時に伝える（できるエージェントだけ）。人間の操作は、新しい会話の既定のモデルとしても覚える
  defineOp({
    whenStopped: 'wake',
    id: 'sessions.setModel',
    summary: 'agent:ops.sessions.setModel.summary',
    risk: 'write',
    riskReason: "Picks among the models the agent offers (or the model list of the conversation's endpoint); it does not touch the approval mode or the endpoint. The change is kept in the conversation's change log and can be switched back. The default for new conversations is remembered only from a human's change",
    scope: 'session',
    input: z.object({
      sessionId: optionalSessionId('setModel'),
      model: z.string().max(200).describe(D('setModel', 'model')),
      reason: z.string().max(500).optional().describe(D('setModel', 'reason')),
      ...reasonFields('setModel'),
    }),
    output: z.object({ sessionId: z.string(), model: z.string(), live: z.boolean() }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['sessions', 'model'], positional: ['sessionId', 'model'] } },
    legacyCommand: 'setModel',
    handler: async (ctx, { sessionId: given, model, reason, reasonKey, reasonParams, backend }) => {
      const id = targetOf(ctx, given);
      // 画面はまだ送っていない下書きのモデルも替える（一覧に出ない）。AI は在る会話だけ
      if (ctx.principal.by !== 'human' && !(await ctx.sessions.get(id))) throw missing(ctx, id);
      const { live } = await ctx.sessions.setModel(id, model, { actor: ctx.actor, reason: ctx.principal.by === 'human' ? (ctx.sessions.clientReason?.({ reason, reasonKey, reasonParams }) ?? reason) : reason, backend });
      return { sessionId: id, model, live };
    },
  }),
];
