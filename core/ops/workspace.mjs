import { z } from 'zod';
import { defineOp, OpError } from './registry.mjs';
import { validateNode } from '../workspace-data/document.mjs';
import { parseMarkdown } from '../workspace-data/markdown.mjs';

const id = z.uuid();
const session = { sessionId: z.string().min(1).max(200).optional() };
const workspaceRef = z.union([z.literal('personal'), id]);
const workspaceSelection = { workspaceId: workspaceRef.optional() };
// Where the pages are kept: this PC ('pc') or Pleiad Plus ('plus')
const placeName = z.enum(['pc', 'plus']);
const placeSelection = { place: placeName.optional() };
const property = z.union([z.literal('title'), id]);
const value = z.union([
  z.string().max(8000), z.number(), z.boolean(), z.array(id).max(100),
  z.strictObject({ date: z.iso.date() }), z.strictObject({ instant: z.string(), timeZone: z.string() }),
]);
const filter = z.union([
  z.strictObject({ propertyId: property, op: z.enum(['empty', 'not_empty']) }),
  z.strictObject({ propertyId: property, op: z.enum(['eq', 'ne', 'lt', 'lte', 'gt', 'gte', 'contains']), value }),
]);
const change = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('appendMarkdown'), markdown: z.string().min(1).max(16_000)
    .regex(/^[^\x00-\x08\x0b\x0c\x0e-\x1f]+$/).refine(text => text.trim().length > 0) }),
  z.strictObject({ kind: z.literal('replaceText'), text: z.string().max(16_000).regex(/^[^\x00-\x1f]*$/) }),
]);
const version = z.string().regex(/^\d+:\d+$/);
const revision = z.int().positive();
const position = z.int().nonnegative();
const jsonObject = z.record(z.string(), z.json());
const action = (operation, shape = {}) => z.strictObject({ operation: z.literal(operation), ...shape });
const page = { id };
const newPage = { id: id.optional(), title: z.string().optional(), parentId: id.nullable().optional(), requestId: id };
const row = { title: z.string().optional(), cells: jsonObject.optional(), beforeRowId: id.nullable().optional(), requestId: id };
const sharing = { pageId: id.optional(), id: id.optional(), body: jsonObject.optional() };
const point = z.strictObject({ blockId: z.string(), leaf: position.optional(), offset: position });
const blockId = z.string();
const segment = { blockId, path: z.array(position), segment: position };
const blockEdit = (type, fields = {}) => z.strictObject({ type: z.literal(type), ...fields });
const edit = z.discriminatedUnion('type', [
  blockEdit('insert', { block: jsonObject, at: position.optional() }),
  blockEdit('move', { blockId, at: position }), blockEdit('duplicate', { blockId, at: position }),
  blockEdit('attributes', { blockId, attributes: jsonObject }), blockEdit('delete', { blockId }),
  blockEdit('ensureBlockIds'),
  blockEdit('text', { ...segment, at: position, remove: position, insert: z.string() }),
  blockEdit('format', { ...segment, at: position, length: position, mark: z.string(), attrs: z.record(z.string(), z.string()).nullable() }),
]);

const readAction = z.discriminatedUnion('operation', [
  action('capabilities'), action('listPages'), action('getPage', page),
  action('getAttachment', { id, pageId: id }), action('storageUsage'),
  action('listComments', { pageId: id }),
  action('listDatabases'), action('getDatabase', page),
  action('getRow', { id, databaseId: id.optional(), includeValues: z.boolean().optional() }),
  action('getView', { databaseId: id, viewId: id, allRows: z.boolean().optional() }),
  action('resolveView', { pageId: id, blockId: z.string(), viewId: id.optional() }),
  action('listPeople', { databaseId: id, rowId: id.nullable().optional() }),
  action('parseFormula', { databaseId: id, source: z.string() }),
  action('pageSharing', { pageId: id.optional(), action: z.enum(['settings', 'grants', 'policy']) }),
]);
// blockAt: 親のページの本文のどこに置くか（getPage の blocks の番号。省くと末尾）。画面で作るときと同じに、親の本文へ置く
const placed = { blockAt: position.optional() };
const writeAction = z.discriminatedUnion('operation', [
  action('createPage', { ...newPage, ...placed }),
  action('updatePage', { id, title: z.string().optional(), parentId: id.nullable().optional(), position: position.optional(), ifRevision: revision }),
  action('deletePage', { id, ifRevision: revision }), action('restorePage', { deletionId: id }),
  action('editBlocks', { id, ifRevision: revision.optional(), edits: z.array(edit).min(1) }),
  action('createDatabase', { ...newPage, ...placed, inline: z.boolean().optional(), views: z.array(jsonObject).optional() }),
  action('saveDatabase', { id, ifRevision: revision, properties: z.array(jsonObject), views: z.array(jsonObject), requestId: id }),
  action('createRow', { ...row, databaseId: id }),
  action('updateRow', { ...row, id, databaseId: id.optional(), ifVersion: revision }),
  action('addComment', { pageId: id, threadId: id.optional(), blockId: z.string().optional(),
    range: z.strictObject({ start: point, end: point }).optional(), body: z.string().min(1), requestId: id }),
  action('resolveComment', { pageId: id, id, resolved: z.boolean() }),
  // 中身は bytes（base64）か、この PC のファイルの path のどちらか 1 つ。path なら name と mediaType は省ける
  action('addAttachment', { id: id.optional(), pageId: id, name: z.string().optional(), mediaType: z.string().optional(),
    bytes: z.base64().optional(), path: z.string().min(1).max(4096).optional(), requestId: id }),
  action('deleteAttachment', { pageId: id, id }),
  action('restoreAttachment', { ids: z.array(id).min(1).max(100) }),
  action('pageSharing', { ...sharing, action: z.enum(['publish', 'reissue', 'stop', 'candidates', 'invite', 'guest', 'revoke', 'grant', 'inherit', 'setPolicy']) }),
]);

function requestOf(ctx, { sessionId: requested, workspaceId, place, ...input }) {
  const bound = ctx.actor.sessionId;
  if (ctx.actor.by === 'agent' && (!bound || requested && requested !== bound)) {
    throw new OpError('WORKSPACE_CONVERSATION_REQUIRED', 'Use the workspace of the conversation that made this call.');
  }
  const sessionId = bound ?? requested;
  if (!sessionId) throw new OpError('WORKSPACE_CONVERSATION_REQUIRED', 'Choose a conversation first.');
  return { sessionId, workspaceId, place, input };
}

const described = shape => Object.fromEntries(Object.entries(shape)
  .map(([key, schema]) => [key, schema.describe('agent:ops.workspace.fields.' + key)]));

function operationInput(ctx, args, name) {
  const request = requestOf(ctx, args);
  const { input } = request;
  if (name === 'writePage' && (input.change.kind === 'replaceText') !== Boolean(input.blockId)) {
    throw new OpError('INVALID', 'Supply a block ID to replace text. Omit it to append Markdown.');
  }
  return request;
}

// What an agent may write with appendMarkdown. Images, files, page links and database views need references the agent does not hold
// (add them with workspace.edit: addAttachment, then an insert edit). Callouts are "> [!NOTE]" quotes; toggles are <details> blocks.
const writableBlocks = new Set(['paragraph', 'heading', 'bulletList', 'orderedList', 'listItem', 'checklistItem', 'blockquote',
  'codeBlock', 'mermaid', 'horizontalRule', 'markdownTable', 'pageCallout', 'pageToggle', 'toggleTitle']);

function fitBlock(block) {
  if (block.type === 'text') return block;
  if (!writableBlocks.has(block.type)) throw new OpError('INVALID', `Markdown ${block.type} blocks cannot be written here. Use text, headings, lists, quotes, callouts, toggles, code and tables; add images and files with workspace.edit.`);
  return {
    ...block,
    // Pages hold headings 1-3 only.
    ...(block.type === 'heading' ? { attrs: { ...block.attrs, level: Math.min(3, block.attrs?.level ?? 1) } } : {}),
    ...(block.content ? { content: block.content.map(fitBlock) } : {}),
  };
}

/** The Plus server takes blocks, not Markdown. The conversion is deterministic so the grant digest taken on this form matches the write. */
function wireInput(name, input) {
  if (name !== 'writePage' || input.change.kind !== 'appendMarkdown') return input;
  let blocks;
  try {
    blocks = parseMarkdown(input.change.markdown);
  } catch (error) {
    throw new OpError('INVALID', error?.message ?? 'Invalid Markdown');
  }
  // 断るときは、どのブロック（Markdown から作った並びの何番目）が悪いかを添える
  blocks = blocks.map((block, index) => {
    try {
      const fitted = fitBlock(block);
      validateNode(fitted);
      return fitted;
    } catch (error) {
      throw new OpError('INVALID', `blocks[${index}] (${block.type}): ${error?.message ?? 'Invalid block'}`);
    }
  });
  if (!blocks.length) throw new OpError('INVALID', 'The Markdown has no content to write.');
  return { ...input, change: { kind: 'appendBlocks', blocks } };
}

// 止まったクラウドの間の扱い（id ごと）。読み取りは起動すると使える、一覧は画面が裏で読む、書きは起こして届ける
const WHEN_STOPPED = {
  listWorkspaces: 'background', search: 'unavailable', readPage: 'unavailable', queryDatabase: 'unavailable', get: 'unavailable',
  writePage: 'wake', createTask: 'wake', edit: 'wake',
};

function workspaceOp(name, shape, output, write = false, screen = false) {
  const prepared = new WeakMap();
  // Each call goes to one place (or, for a search or a list, both): the place given, else where the page is kept
  const prepare = (ctx, sessionId, input, workspaceId, place) => screen
    ? ctx.workspace.prepareScreen(sessionId, workspaceId, place, input.action)
    : ctx.workspace.prepare(sessionId, name, input, workspaceId, place);
  return defineOp({
    paging: name === 'readPage' ? { fixed: 'Blocks of one requested page' } : undefined,
    whenStopped: WHEN_STOPPED[name],
    id: 'workspace.' + name,
    summary: 'agent:ops.workspace.' + name + '.summary',
    risk: write ? 'guarded' : 'read',
    scope: 'session',
    input: z.object(described({ ...session, ...workspaceSelection, ...(name !== 'listWorkspaces' && placeSelection), ...shape })),
    output,
    surfaces: { ui: true, cli: false, mcp: 'catalog' },
    ...(write ? { async confirm(ctx, args) {
      const { sessionId, workspaceId, place, input } = operationInput(ctx, args, name);
      const grant = await prepare(ctx, sessionId, wireInput(name, input), workspaceId, place);
      prepared.set(ctx, grant);
      const details = screen ? input.action : input;
      return {
        before: { tenantId: grant.tenantId, uid: grant.uid, sessionId, place: grant.place },
        rows: Object.entries({ workspace: grant.tenantId, place: grant.place, ...details }).map(([key, after]) =>
          ({ path: 'workspace.' + key, before: null, after: key === 'bytes' && screen
            ? `${after.length} base64 characters` : JSON.stringify(after) })),
      };
    } } : {}),
    async handler(ctx, args) {
      const { sessionId, workspaceId, place, input } = operationInput(ctx, args, name);
      if (name === 'listWorkspaces') return ctx.workspace.list(sessionId);
      const sent = wireInput(name, input);
      const grant = prepared.get(ctx) ?? await prepare(ctx, sessionId, sent, workspaceId, place);
      if (screen) {
        const { operation, ...args } = input.action;
        return ctx.workspace.runScreen(operation, args, grant, { sessionId });
      }
      return ctx.workspace.execute(name, sent, grant);
    },
  });
}

/**
 * Moves pages of the personal workspace between this PC and Pleiad Plus (core/plus/page-moves.mjs). The approval card
 * shows what moves and what cannot be carried; the same request ID again finishes the same move instead of copying twice.
 */
function movePagesOp() {
  const shape = { ...session, ...workspaceSelection, pageIds: z.array(id).min(1).max(50), to: placeName, requestId: id };
  const checked = new WeakSet();
  return defineOp({
    whenStopped: 'wake',
    id: 'workspace.movePages',
    summary: 'agent:ops.workspace.movePages.summary',
    risk: 'guarded',
    scope: 'session',
    input: z.object(described(shape)),
    output: z.json(),
    surfaces: { ui: true, cli: false, mcp: 'catalog' },
    async confirm(ctx, args) {
      const { sessionId, workspaceId, input: { pageIds, to } } = requestOf(ctx, args);
      const { uid } = await ctx.workspace.prepareMove(sessionId, workspaceId);
      checked.add(ctx);
      const plan = await ctx.workspace.planMove({ pageIds, to });
      const counts = { pages: plan.pages, databases: plan.databases, rows: plan.rows, attachments: plan.attachments };
      const rows = { to, ...counts, ...(plan.attachmentBytes !== null && { attachmentBytes: plan.attachmentBytes }),
        ...(plan.comments && { commentsLeftBehind: plan.comments }), ...(plan.cut.length && { cannotCarry: plan.cut }),
        ...(plan.overCapacity && { overCapacity: true }), ...(to === 'pc' && { onlyOnThisPc: true }) };
      return {
        // The receipt changes when the pages changed after the card was shown, so the person is asked again
        before: { uid, sessionId, to, ...counts },
        rows: Object.entries(rows).map(([key, after]) => ({ path: 'workspace.move.' + key, before: null, after: JSON.stringify(after) })),
      };
    },
    async handler(ctx, args) {
      const { sessionId, workspaceId, input: { pageIds, to, requestId } } = requestOf(ctx, args);
      if (!checked.has(ctx)) await ctx.workspace.prepareMove(sessionId, workspaceId);
      return ctx.workspace.move({ pageIds, to, requestId });
    },
  });
}

const placeList = z.array(placeName);
export const workspaceOps = [
  workspaceOp('listWorkspaces', {}, z.object({
    current: workspaceRef.nullable(), defaultPlace: placeName, plusUnavailable: z.boolean().optional(),
    items: z.array(z.object({
      id: workspaceRef, name: z.string(), kind: z.string(), role: z.string(), group: z.string(), writable: z.boolean(),
      deleteAt: z.string().optional(), places: placeList,
    })),
  })),
  workspaceOp('search', { query: z.string().max(256).optional(), limit: z.int().min(1).max(100).optional() },
    z.object({ pages: z.array(z.object({ pageId: id, title: z.string(), kind: z.string(), databaseId: id.nullable(), place: placeName })),
      more: z.boolean(), plusUnavailable: z.boolean().optional() })),
  workspaceOp('readPage', { pageId: id },
    z.object({ pageId: id, title: z.string(), version, markdown: z.string(), blocks: z.array(z.object({ id, type: z.string() })) })),
  workspaceOp('writePage', { pageId: id, baseVersion: version, blockId: id.optional(), change, requestId: id },
    z.object({ pageId: id, blockId: id, version }), true),
  workspaceOp('queryDatabase', {
    databaseId: id, viewId: id.optional(), filters: z.array(filter).max(20).optional(),
    sorts: z.array(z.strictObject({ propertyId: property, direction: z.enum(['asc', 'desc']) })).max(8).optional(),
    offset: z.int().min(0).max(2147483647).optional(), limit: z.int().min(1).max(500).optional(),
  }, z.object({ properties: z.array(z.object({
    id, name: z.string(), kind: z.string(), options: z.array(z.object({ id, label: z.string() })),
  })), rows: z.array(z.object({ id, title: z.string(), version: z.number(), values: z.record(id, value.nullable()) })), nextOffset: z.number().nullable() })),
  workspaceOp('createTask', { databaseId: id, title: z.string().min(1).max(200), values: z.record(id, value.nullable()).optional(), requestId: id },
    z.object({ id, version: z.number() }), true),
  workspaceOp('get', { action: readAction }, z.json(), false, true),
  workspaceOp('edit', { action: writeAction }, z.json(), true, true),
  movePagesOp(),
];
