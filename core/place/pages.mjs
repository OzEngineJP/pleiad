// ページを、保存先から保存先へ写す部品。束の出し入れは core/workspace-data の transfer.mjs と move.mjs。
// 入れたページの id は、頼みの requestId と元の id から決まる（importedId）。返事を失っても、書いた物を名指しして外せる。
import { ItemError } from '../../relay/items/contract.mjs';
import { blocksOf, createPageDocument, makeRange, resolveRange } from '../workspace-data/document.mjs';
import { cutBundle, derivedId, plusSide } from '../workspace-data/move.mjs';
import { fromBase64 } from '../workspace-data-core/validation.mjs';
import { hashOf } from './copy.mjs';

/**
 * 1 つの保存先のページ。
 * @typedef {object} Pages
 * @property {() => Promise<number>} count  ページの数（行とゴミ箱は数えない）
 * @property {() => Promise<string[]>} roots  いちばん上のページの id
 * @property {(pageIds?: string[]) => Promise<object>} export  exportWorkspace の束。省くと全部
 * @property {(bundle: object, requestId: string) => Promise<Record<string, string>>} import
 *   入れて、読み戻して比べる（合わなければ MISMATCH）。元の id → 入れた先の id を返す
 * @property {(ids: string[]) => Promise<void>} remove  下のページごとゴミ箱へ入れる。もう無い物は飛ばす
 * @property {(ids: string[]) => Promise<void>} erase  下のページごと消す。ゴミ箱に残さない
 */

export const importedId = derivedId;

const isRoot = page => (page.parentId ?? null) === null;
export const rootIdsOf = pages => pages.filter(isRoot).map(({ id }) => id);

/**
 * どの保存先にも同じ所。read は束を読み、write は書いて { sent: 書くつもりだった束, pageIds } を返す
 * @param {(operation: string, input: object) => Promise<any>} run
 * @returns {Pages}
 */
function pagesOver(run, { read, write }) {
  const tree = () => run('listPages', { all: true, showInternal: true });
  const roots = async () => rootIdsOf(await tree());

  /** @returns {Promise<string|null>} ゴミ箱の中の名前 */
  async function remove(ids) {
    const live = new Map((await tree()).map(page => [page.id, page])), there = ids.filter(id => live.has(id));
    if (!there.length) return null;
    let top = there[0];
    if (there.length > 1) {
      // 互いを指すデータベースは、片方ずつでは消せない。1 つのページの下に集めて、まとめて消す
      top = derivedId(there[0], 'remove');
      if (!live.has(top)) await run('createPage', { id: top, title: '' });
      // 位置を言わないと、Plus は今の番号のまま動かそうとして断る
      for (const id of there) if (live.get(id).parentId !== top) await run('updatePage', { id, parentId: top, position: 0 });
    }
    const { revision } = await run('getPage', { id: top });
    return (await run('deletePage', { id: top, ifRevision: revision })).deletionId;
  }

  return {
    count: async () => (await tree()).filter(({ kind }) => kind !== 'row').length,
    roots,
    export: async pageIds => read(pageIds ?? await roots()),
    async import(bundle, requestId) {
      const { sent, pageIds } = await write(bundle, requestId);
      if (bundleHash(await read(rootIdsOf(bundle.pages).map(id => pageIds[id]))) !== bundleHash(sent, pageIds)) throw new ItemError('MISMATCH', 'pages');
      return pageIds;
    },
    remove: async (ids) => { await remove(ids); },
    async erase(ids) {
      const deletionId = await remove(ids);
      if (deletionId) await run('purgeTrash', { deletionId });
    },
  };
}

/**
 * この PC と、自分のサーバー。
 * @param {(operation: string, input: object) => Promise<any>} run core/workspace-data のストアの操作（サーバーなら core/workspace-data/client.mjs の run）
 */
export const storePages = run => pagesOver(run, {
  read: pageIds => run('exportWorkspace', { pageIds }),
  write: async (bundle, requestId) => ({ sent: bundle, pageIds: (await run('importWorkspace', { bundle, requestId })).pageIds }),
});

// ── Plus ───────────────────────────────────────────────────────
// Plus は束を受けず、1 件ずつの操作で書く。Plus が持てない物: どこも指していないブロックと列・添付、コメントの書き手と時刻（書いた人と、移した時になる）。

/** @param {(operation: string, input: object) => Promise<any>} run 個人のワークスペースの操作（core/plus/workspace-pages.mjs の run） */
export function plusPages(run) {
  const { plusBundle, writeToPlus } = plusSide({ remote: run, pageLimit: Infinity });

  async function read(pageIds) {
    const { bundle } = await plusBundle(pageIds, { withBytes: true });
    const comments = [];
    for (const page of bundle.pages) {
      const found = await run('listComments', { pageId: page.id });
      if (found.length) withDocument(page, doc => {
        for (const { id, threadId, blockId, selection, body, author, createdAt, resolvedAt } of found) {
          comments.push({ id, pageId: page.id, threadId: threadId ?? null, blockId: threadId ? null : blockId ?? null,
            range: selection && !threadId ? rangeOf(doc, selection) : null, body, author, createdAt, resolvedAt: resolvedAt ?? null });
        }
      });
    }
    return cutBundle({ ...bundle, comments }, 'pc').bundle;
  }

  async function write(bundle, requestId) {
    const { bundle: sent } = cutBundle({ ...bundle, attachments: usedAttachments(bundle) }, 'plus');
    const ids = new Map(sent.pages.filter(({ kind }) => kind !== 'row').map(({ id }) => [id, importedId(requestId, id)]));
    const { pageIds } = await writeToPlus(sent, ids, requestId, run, () => {});
    const pages = new Map(sent.pages.map(page => [page.id, page])), threads = new Map();
    for (const { id, pageId, threadId, blockId, range, body, resolvedAt } of [...sent.comments].sort((a, b) => Number(a.threadId !== null) - Number(b.threadId !== null))) {
      // 指していた文字やブロックがもう無ければ、ページへのコメントにする
      const place = threadId ? { threadId: threads.get(threadId) } : withDocument(pages.get(pageId), (doc) => {
        const selection = resolveRange(doc, range);
        return selection ? { range: selection } : blocksOf(doc).some(({ attrs }) => attrs.blockId === blockId) ? { blockId } : {};
      });
      const added = await run('addComment', { pageId: pageIds[pageId], body, ...place, requestId: derivedId(requestId, `comment:${id}`) });
      threads.set(id, added.id);
      if (resolvedAt) await run('resolveComment', { pageId: pageIds[pageId], id: added.id, resolved: true });
    }
    return { sent, pageIds };
  }

  return pagesOver(run, { read, write });
}

function withDocument({ snapshot }, fn) {
  const doc = createPageDocument(fromBase64(snapshot));
  try { return fn(doc); } finally { doc.destroy(); }
}

/** 指していた文字が無ければ null */
function rangeOf(doc, selection) {
  try { return makeRange(doc, selection); } catch { return null; }
}

/** 本文かファイルの列が指している添付だけ。Plus の添付は、指しているページの物としてしか読めない */
function usedAttachments({ pages, rows, attachments }) {
  const users = new Map(attachments.map(({ id }) => [id, new Set()]));
  const visit = pageId => function each({ attrs, content = [] }) { users.get(attrs?.attachmentId)?.add(pageId); content.forEach(each); };
  for (const page of pages) withDocument(page, doc => blocksOf(doc).forEach(visit(page.id)));
  for (const { id, cells } of rows) for (const value of Object.values(cells).flat()) users.get(value)?.add(id);
  return attachments.filter(({ id }) => users.get(id).size)
    .map(item => (users.get(item.id).has(item.pageId) ? item : { ...item, pageId: [...users.get(item.id)][0] }));
}

// ── 照合 ───────────────────────────────────────────────────────

const LEFT_OUT = 'external';
/** 保存先が読む時に付ける・付け直す物 */
const ADDED = new Set(['blockId', 'position', 'resultType', 'dependencies', 'unavailable']);
const isBlank = value => value === null || value === undefined || (Array.isArray(value) && !value.length);

/**
 * 束の中身の要約値。保存先ごとに違ってよい物（id・版・位置・時刻・コメントの書き手・列の並び）は比べない。添付は中身で比べる。
 * ページの中のデータベースは、置いた位置でなく、どのページの中かで比べる。
 * @param {Record<string, string>} [pageIds] 元の id → 入れた先の id
 */
export function bundleHash(bundle, pageIds = {}) {
  const names = new Map([...bundle.externalIds.map(id => [id, LEFT_OUT]), ...bundle.pages.map(({ id }) => [id, pageIds[id] ?? id]),
    ...bundle.attachments.map(({ id, bytes }) => [id, hashOf(bytes)])]);
  const named = value => (typeof value === 'string' ? names.get(value) ?? value
    : Array.isArray(value) ? value.map(named)
      : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).filter(([key, item]) => !ADDED.has(key) && !isBlank(item)).map(([key, item]) => [key, named(item)])) : value);
  // 束に無い物を指すセルは、入れる時に外れる
  const cells = row => Object.fromEntries(Object.entries(named(row.cells)).map(([key, value]) => [key, Array.isArray(value) ? value.filter(item => item !== LEFT_OUT) : value]).filter(([, value]) => !isBlank(value)));
  const inline = ({ type, attrs }) => type === 'databaseView' && attrs?.display === 'inline';
  const blocks = page => withDocument(page, doc => blocksOf(doc).filter(block => !inline(block) && !(block.type === 'paragraph' && !block.content.length)));
  const list = (items, view) => items.map(item => hashOf(view(item))).sort();
  return hashOf({
    pages: list(bundle.pages, page => named({ id: page.id, parentId: page.parentId, title: page.title, kind: page.kind, inline: page.inline, blocks: blocks(page) })),
    databases: list(bundle.databases, ({ id, properties, views }) => ({ id: named(id), properties: list(properties, named), views: list(views, named) })),
    rows: list(bundle.rows, row => ({ id: named(row.id), databaseId: named(row.databaseId), cells: cells(row) })),
    attachments: list(bundle.attachments, ({ id, pageId }) => named([id, pageId])),
    comments: list(bundle.comments, ({ pageId, threadId, body, resolvedAt }) => named({ pageId, body, reply: Boolean(threadId), resolved: Boolean(resolvedAt) })),
  });
}
