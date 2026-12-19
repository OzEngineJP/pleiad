import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as Y from 'yjs';
import { openWorkspaceData, openWorkspaceStore } from '../../core/workspace-data/index.mjs';
import { makeWorkspaceDataHttp } from '../../core/workspace-data/http.mjs';
import { createPageDocument, diffOf, editText, insertBlock, snapshotOf } from '../../core/workspace-data/document.mjs';
import { rowCalculator } from '../../core/workspace-data-core/database.mjs';
import { pageSync } from '../../core/workspace-data/sync.mjs';
import { parseCsv } from '../../core/workspace-data/transfer.mjs';
import { parseMarkdown, writeMarkdown } from '../../core/workspace-data/markdown.mjs';
import { fromBase64, toBase64 } from '../../core/workspace-data-core/validation.mjs';
import { openData } from '../../core/data-schema.mjs';

export const name = 'workspace-data';
export const title = 'ページ・データベースの保存、参照、復元、共同編集';
const code = name => ({ code: name });
const uuid = randomUUID;
const paragraph = text => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const parse = (s, db, source) => s.parseFormula({ databaseId: db.id, source });
const values = (s, db, view) => s.getView({ databaseId: db.id, viewId: view ?? db.views[0].id }).rows;

function pageTests(t, s) {
  const key = uuid();
  const root = s.createPage({ title: '手元の文書', requestId: key });
  assert.deepEqual(s.createPage({ title: '手元の文書', requestId: key }), root);
  assert.throws(() => s.createPage({ title: 'different', requestId: key }), code('CONFLICT'));
  const child = s.createPage({ parentId: root.id });
  const child2 = s.createPage({ parentId: root.id, title: '挿入', position: 0 });
  assert.deepEqual(s.listPages({ parentId: root.id }).map(p => p.id), [child2.id, child.id]);
  assert.equal(child.title, '');
  assert.throws(() => s.updatePage({ id: root.id, parentId: child.id }), code('INVALID'));
  s.updatePage({ id: child.id, parentId: null, position: 0, ifRevision: child.revision });
  assert.throws(() => s.updatePage({ id: child.id, title: '古い版', ifRevision: child.revision }), code('CONFLICT'));
  assert.deepEqual(s.listPages().map(p => p.id), [child.id, root.id]);
  t.ok('手元だけでページを作り、木の順番と親を更新し、循環と古い版を断る', true);

  const blockId = uuid();
  const added = s.editBlocks({ id: root.id, ifRevision: root.revision, edits: [
    { type: 'insert', block: { ...paragraph('alphabet'), attrs: { blockId } } },
    { type: 'insert', block: { type: 'childPage', attrs: { pageId: child2.id } } },
    { type: 'insert', block: { type: 'horizontalRule' } },
  ] });
  const position = offset => ({ blockId, offset });
  const thread = s.addComment({ pageId: root.id, range: { start: position(2), end: position(6) }, author: 'A', body: 'range' });
  const reply = s.addComment({ pageId: root.id, threadId: thread.id, author: 'B', body: 'reply' });
  assert.throws(() => s.addComment({ pageId: root.id, threadId: reply.id, author: 'A', body: 'nested' }), code('INVALID'));
  const edited = s.editBlocks({ id: root.id, ifRevision: added.page.revision, edits: [
    { type: 'text', blockId, at: 0, insert: 'prefix ' },
    { type: 'move', blockId, at: 2 },
    { type: 'duplicate', blockId },
  ] });
  const read = () => s.listComments({ pageId: root.id }).find(comment => comment.id === thread.id);
  assert.deepEqual(read().selection, { start: { blockId, leaf: 0, offset: 9 }, end: { blockId, leaf: 0, offset: 13 } });
  assert.ok(s.resolveComment({ pageId: root.id, id: thread.id, resolved: true }).resolvedAt);
  assert.equal(s.resolveComment({ pageId: root.id, id: thread.id, resolved: false }).resolvedAt, null);
  assert.ok(s.search({ text: 'alphabet' }).some(hit => hit.blockId === blockId));
  assert.equal(s.search({ text: '文書' })[0].pageId, root.id);
  assert.throws(() => s.editBlocks({ id: root.id, ifRevision: edited.page.revision, edits: [
    { type: 'delete', blockId }, { type: 'delete', blockId: uuid() },
  ] }), code('NOT_FOUND'));
  assert.ok(read().selection);
  s.editBlocks({ id: root.id, ifRevision: edited.page.revision, edits: [{ type: 'delete', blockId }] });
  assert.equal(read().selection, null);
  t.ok('コメントの範囲が文字の追加とブロック移動に追従し、削除で外れる。スレッド、解決、索引、失敗時の巻き戻しも保存する', true);

  assert.deepEqual(new Set(s.listPages({ all: true }).map(page => page.id)), new Set([root.id, child.id, child2.id]));
  const listId = uuid();
  const listPage = s.getPage({ id: child.id });
  const list = s.editBlocks({ id: child.id, ifRevision: listPage.revision, edits: [{ type: 'insert', block: {
    type: 'bulletList', attrs: { blockId: listId },
    content: [{ type: 'listItem', content: [paragraph('first'), paragraph('second')] }],
  } }] });
  s.editBlocks({ id: child.id, ifRevision: list.page.revision, edits: [
    { type: 'text', blockId: listId, path: [0, 0], segment: 0, at: 0, remove: 5 },
    { type: 'format', blockId: listId, path: [0, 1], segment: 0, at: 0, length: 3, mark: 'bold', attrs: {} },
  ] });
  const [first, second] = s.getPage({ id: child.id, includeEmptyText: true }).blocks[0].content[0].content;
  assert.equal(first.content[0].text, '');
  assert.deepEqual(second.content.map(node => [node.text, node.marks]), [['sec', [{ type: 'bold', attrs: {} }]], ['ond', undefined]]);
  assert.deepEqual(s.getPage({ id: child.id }).blocks[0].content[0].content[0].content, []);
  const range = { start: { blockId: listId, leaf: 1, offset: 0 }, end: { blockId: listId, leaf: 1, offset: 3 } };
  s.addComment({ pageId: child.id, range, author: 'A', body: 'second' });
  assert.deepEqual(s.listComments({ pageId: child.id })[0].selection, range);
  t.ok('子階層の文字と書式を編集し、空になった段落の次の段落にコメントを付けられる', true);
  return root;
}

function databaseTests(t, s, root) {
  const amount = uuid(), status = uuid(), active = uuid(), options = uuid(), due = uuid(), notes = uuid();
  const estimates = s.createDatabase({ title: '見積もり', properties: [{ id: amount, name: 'Amount', kind: 'number' }] }).database;
  const a = s.createRow({ databaseId: estimates.id, title: '見積A', cells: { [amount]: 12.5 } });
  const b = s.createRow({ databaseId: estimates.id, title: '見積B', cells: { [amount]: 7.5 } });
  const related = uuid(), aggregate = uuid(), formula = uuid(), failed = uuid(), created = uuid();
  const list = uuid(), board = uuid(), calendar = uuid(), table = uuid();
  const requestId = uuid();
  const description = {
    title: '案件', parentId: root.id, inline: true, requestId,
    properties: [{ id: status, name: 'Status', kind: 'select', options: [{ id: active, label: 'Doing' }] },
      { id: due, name: 'Due', kind: 'date' }, { id: notes, name: 'Notes', kind: 'text' },
      { id: options, name: 'Tags', kind: 'multi_select', options: [{ id: active, label: 'Doing' }] },
      { id: related, name: 'Related', kind: 'relation', databaseId: estimates.id, multiple: true },
      { id: aggregate, name: 'Total', kind: 'rollup', relationId: related, propertyId: amount, operation: 'sum' },
      { id: created, name: 'Created', kind: 'created_time' }],
    views: [
      { id: table, kind: 'table', name: 'All' },
      { id: board, kind: 'board', name: 'Doing', settings: { propertyId: status, columns: ['title', aggregate],
        filters: [{ propertyId: options, op: 'contains', value: active }], sorts: [{ propertyId: aggregate, direction: 'desc' }] } },
      { id: list, kind: 'list', name: 'List', settings: { groupBy: status, filters: [{ propertyId: aggregate, op: 'gte', value: 12 }] } },
      { id: calendar, kind: 'calendar', name: 'Dates', settings: { propertyId: due } },
    ],
  };
  const anchor = s.createDatabase(description);
  assert.deepEqual(s.createDatabase(description), anchor);
  assert.ok(!s.listPages({ parentId: root.id }).some(p => p.id === anchor.database.id));
  let db = anchor.database;
  const x = s.createRow({ databaseId: db.id, title: '案件X', cells: {
    [status]: active, [options]: [active], [related]: [a.id, b.id], [due]: { date: '2024-02-29' }, [notes]: '再見積もり' } });
  const y = s.createRow({ databaseId: db.id, title: '案件Y', cells: { [status]: active, [options]: [active], [related]: [b.id] } });
  const z = s.createRow({ databaseId: db.id, title: '案件Z', cells: { [related]: [a.id] } });
  assert.throws(() => s.updateRow({ id: y.id, ifVersion: y.version, cells: { [related]: [x.id] } }), code('INVALID'));
  assert.throws(() => s.updateRow({ id: y.id, ifVersion: y.version, cells: { [due]: { date: '2023-02-29' } } }), code('FORMULA_TYPE'));
  assert.equal(s.getPage({ id: x.id }).kind, 'row');
  const linkedPage = s.createPage({ title: 'リンクしたビュー' });
  const { results: [linkedBlock] } = s.editBlocks({ id: linkedPage.id, ifRevision: linkedPage.revision,
    edits: [{ type: 'insert', block: { type: 'databaseView', attrs: { databaseId: db.id, viewId: board, display: 'linked' } } }] });
  assert.deepEqual(s.resolveView({ pageId: linkedPage.id, blockId: linkedBlock }).rows.map(row => row.id), [x.id, y.id]);
  assert.equal(s.resolveView({ pageId: root.id, blockId: anchor.blockId }).rows.length, 3);
  assert.deepEqual(values(s, db, list).map(row => row.id), [x.id, z.id]);
  assert.deepEqual(values(s, db, calendar)[0].date, { date: '2024-02-29' });
  assert.equal(s.getView({ databaseId: db.id, viewId: board, limit: 1 }).nextOffset, 1);
  assert.equal(s.getView({ databaseId: db.id, viewId: board }).groups[0].value, active);
  assert.throws(() => s.saveDatabase({ id: db.id, properties: db.properties, ifRevision: db.revision,
    views: db.views.filter(view => view.id !== board) }), error => error?.code === 'CONFLICT' && error.message === 'view_in_use');
  t.ok('ほかのページにリンクされたビューは view_in_use で消せない', true);
  t.ok('インラインと別ページからの参照は同じ行を表示し、表・ボード・リスト・カレンダーに絞り込み、並べ替え、まとめを適用する', true);

  const expression = parse(s, db, 'if(empty(prop("Due")), 0, round(prop("Total") * 1.1, 2))');
  const failing = parse(s, db, '2 / 0');
  const badTypes = parse(s, db, 'prop("Notes") / 3');
  const props = [...db.properties, { id: formula, name: 'Taxed', kind: 'formula', formula: expression },
    { id: failed, name: 'Broken', kind: 'formula', formula: failing }];
  assert.throws(() => s.saveDatabase({ id: db.id, properties: [...props, { id: uuid(), name: 'Bad', kind: 'formula', formula: badTypes }],
    views: db.views, ifRevision: db.revision }), code('FORMULA_TYPE'));
  db = s.saveDatabase({ id: db.id, properties: props, views: db.views, ifRevision: db.revision });
  const calc = (id, row = x.id) => values(s, db, table).find(candidate => candidate.id === row).values[id];
  assert.equal(calc(formula).value, 22);
  assert.equal(calc(formula, y.id).value, 0);
  assert.equal(calc(failed).error.code, 'FORMULA_VALUE');
  assert.equal(calc(created).value.timeZone, 'UTC');
  assert.throws(() => parse(s, db, 'constructor(2).eval()'), code('FORMULA_SYNTAX'));
  assert.throws(() => parse(s, db, '('.repeat(40) + '2' + ')'.repeat(40)), code('FORMULA_LIMIT'));
  const circular = { version: 1, ast: { op: 'prop', id: formula } };
  assert.throws(() => s.saveDatabase({ id: db.id, properties: db.properties.map(p => p.id === formula ? { ...p, formula: circular } : p),
    views: db.views, ifRevision: db.revision }), code('FORMULA_CYCLE'));
  const readArgs = { getRow: id => s.getRow({ id }), getDatabase: id => s.getDatabase({ id }), now: '2026-01-01T00:00:00.000Z' };
  const row = s.getRow({ id: x.id });
  assert.equal(rowCalculator({ ...readArgs, canReadRow: row => row.id !== b.id })(db, row, aggregate).value, 12.5);
  assert.equal(rowCalculator({ ...readArgs, canReadDatabase: () => false })(db, row, formula).value, null);
  assert.equal(rowCalculator({ ...readArgs, limits: { steps: 1, depth: 30 } })(db, row, aggregate).error.code, 'FORMULA_LIMIT');
  assert.equal(s.backlinks({ rowId: b.id }).length, 2);
  db = s.saveDatabase({ id: db.id, properties: db.properties.map(p => p.id === aggregate ? { ...p, name: 'Sum' } : p),
    views: db.views, ifRevision: db.revision });
  assert.equal(calc(formula).value, 22);
  s.updateRow({ id: b.id, cells: { [amount]: 20 }, ifVersion: b.version });
  assert.throws(() => s.updateRow({ id: b.id, cells: { [amount]: 8 }, ifVersion: b.version }), code('CONFLICT'));
  assert.equal(calc(aggregate).value, 32.5);
  const target = s.getPage({ id: b.id });
  s.deletePage({ id: b.id, ifRevision: target.revision });
  assert.deepEqual(s.getRow({ id: x.id }).cells[related], [a.id]);
  assert.equal(calc(aggregate).value, 12.5);
  assert.equal(calc(aggregate, y.id).value, 0);
  assert.ok(s.search({ text: '再見積' }).some(hit => hit.pageId === x.id));
  t.ok('関係と集計が参照先更新・削除に追従し、数式は型・循環・予算・アクセス範囲を確認し、列名の変更にも追従する', true);
  return { db, x, a, related, formula, board, notes, status };
}

function transferTests(t, s, copy, fixture) {
  const { db, x, a, related, formula, board, notes, status } = fixture;
  const source = '# 見出し\n\n本文 **太字** と *強調*\n\n- [x] 完了\n- 項目\n\n> 引用\n\n---\n\n'
    + '| 識別子 | 空 | 配置 |\n| :--- | ---: | :---: |\n| 日\\|本 | | 中央 |\n\n'
    + '~~~mermaid\ngraph TD\n~~~\n\n~~~js\nlet i = 0\n~~~\n';
  const md = parseMarkdown(source);
  assert.deepEqual(md.map(block => block.type), ['heading', 'paragraph', 'checklistItem', 'bulletList', 'blockquote', 'horizontalRule', 'markdownTable', 'mermaid', 'codeBlock']);
  const table = md.find(block => block.type === 'markdownTable');
  assert.deepEqual(table.attrs.rows, [['日|本', '', '中央']]);
  assert.deepEqual(parseMarkdown(writeMarkdown(md)).find(b => b.type === 'markdownTable').attrs, table.attrs);
  const { rootIds: [folder] } = s.importMarkdown({ files: {
    'sample/index.md': '# Sample\n\n[Sub](nested/index.md)\n\n![picture](../assets/picture.png)\n\n[doc](../assets/doc.pdf)',
    'sample/nested/index.md': '# Sub\n\n' + source,
  }, attachments: {
    'assets/picture.png': { bytes: 'AAE=', mediaType: 'image/png' },
    'assets/doc.pdf': { bytes: 'AAI=', mediaType: 'application/pdf' },
  } });
  const page = s.getPage({ id: folder });
  assert.deepEqual(page.blocks.map(block => block.type), ['childPage', 'image', 'file']);
  assert.deepEqual(s.listPages({ parentId: folder }).map(p => p.id), [page.blocks[0].attrs.pageId]);
  const attachmentId = page.blocks[1].attrs.attachmentId;
  assert.equal(s.getAttachment({ id: attachmentId }).bytes, 'AAE=');
  const { rootIds: [top], files } = s.importMarkdown({ files: {
    'index.md': '# Top\n\n[Article](nested/deeper/article.md)',
    'nested/deeper/article.md': '# Article\n\n[unsafe](javascript:alert%281%29)',
  } });
  const [nested] = s.listPages({ parentId: top });
  assert.equal(nested.title, 'nested');
  const [deeper] = s.listPages({ parentId: nested.id });
  const article = s.getPage({ id: files['nested/deeper/article.md'] });
  assert.equal(article.parentId, deeper.id);
  assert.equal(s.getPage({ id: top }).blocks[0].attrs.pageId, article.id);
  assert.ok(!JSON.stringify(article.blocks).includes('"type":"link"'));
  assert.throws(() => s.importMarkdown({ files: { '../wrong.md': '# Wrong' } }), code('INVALID'));
  const current = s.getPage({ id: x.id });
  const { results: [block] } = s.editBlocks({ id: x.id, ifRevision: current.revision, edits: [{ type: 'insert', block: paragraph('comment range') }] });
  s.addComment({ pageId: x.id, author: 'A', body: 'tested', range: { start: { blockId: block, offset: 0 }, end: { blockId: block, offset: 7 } } });
  t.ok('Markdown の階層、相対リンク、添付、ブロック、エスケープされたパイプと空セルの往復', true);

  const csv = 'Title,Status,Notes\r\n"引用""を含む,題",Doing,"1行\n2行"\r\n';
  assert.equal(s.previewCsv({ databaseId: db.id, csv }).rows[0].cells[notes], '1行\n2行');
  assert.equal(s.previewCsv({ databaseId: db.id, csv: 'Title,Status\nX,Invalid' }).errors.length, 1);
  const requestId = uuid();
  const args = { databaseId: db.id, csv, requestId, ifRevision: db.revision };
  const imported = s.importCsv(args);
  assert.deepEqual(s.importCsv(args), imported);
  assert.equal(s.getRow({ id: imported.rowIds[0] }).cells[status], db.properties.find(p => p.id === status).options[0].id);
  const guard = s.createRow({ databaseId: db.id, title: '=1+1' });
  assert.ok(parseCsv(s.exportCsv({ databaseId: db.id, viewId: db.views[0].id }).csv).some(row => row[0] === "'=1+1"));
  assert.ok(parseCsv(s.exportCsv({ databaseId: db.id, viewId: db.views[0].id }).csv).some(row => row.includes('["見積A"]')));
  assert.throws(() => s.importCsv({ databaseId: db.id, csv: 'Title,Status\nThis would be valid,Doing\nX,Invalid' }), code('INVALID'));
  assert.ok(!values(s, db).some(row => row.title === 'This would be valid'));
  assert.throws(() => parseCsv('"unclosed'), code('INVALID'));
  t.ok('CSV は列の割り当て、型の検査、引用符・改行、再試行、行の一括追加、関係の表示名と式の保護に対応する', true);

  const packageFile = s.exportWorkspace();
  const exported = s.exportMarkdown();
  assert.ok(Object.values(exported.files).find(source => source.includes('日\\|本')));
  assert.ok(copy.previewWorkspace({ bundle: packageFile }).attachments >= 2);
  const wrong = structuredClone(packageFile);
  wrong.rows.find(row => row.id === x.id).cells[related] = [uuid()];
  assert.throws(() => copy.importWorkspace({ bundle: wrong }), code('INVALID'));
  assert.equal(copy.listPages().length, 0);
  const key = uuid();
  const { pageIds } = copy.importMarkdown({ ...exported, requestId: key });
  assert.deepEqual(copy.importMarkdown({ ...exported, requestId: key }).pageIds, pageIds);
  const importedDb = copy.getDatabase({ id: pageIds[db.id] });
  assert.deepEqual(importedDb.views, db.views);
  assert.deepEqual(copy.getRow({ id: pageIds[x.id] }).cells[related], [pageIds[a.id]]);
  assert.deepEqual(copy.getPage({ id: pageIds[folder] }).blocks[0].attrs.pageId, pageIds[page.blocks[0].attrs.pageId]);
  assert.equal(copy.getAttachment({ id: copy.getPage({ id: pageIds[folder] }).blocks[1].attrs.attachmentId }).bytes, 'AAE=');
  assert.equal(copy.listComments({ pageId: pageIds[x.id] })[0].selection.end.offset, 7);
  assert.ok(values(copy, importedDb, board).some(row => row.id === pageIds[x.id]));
  assert.equal(values(copy, importedDb).find(row => row.id === pageIds[x.id]).values[formula].value, 13.75);
  assert.ok(pageIds[guard.id]);
  const selected = s.exportWorkspace({ pageIds: [x.id] });
  assert.deepEqual(new Set(selected.pages.map(page => page.id)), new Set([db.id, x.id]));
  assert.ok(selected.externalIds.includes(a.id));
  const { pageIds: selectedIds } = copy.importWorkspace({ bundle: selected });
  assert.deepEqual(copy.getRow({ id: selectedIds[x.id] }).cells[related], []);
  assert.equal(values(copy, copy.getDatabase({ id: selectedIds[db.id] })).length, 1);
  t.ok('構造データで親子・行ページ・列型・ビュー・関係・数式・添付・コメントを復元し、再試行と失敗を原子的に扱う', true);
  return attachmentId;
}

function databaseViewEditingTests(t, s, root) {
  const column = uuid(), link = uuid(), table = uuid(), secondView = uuid();
  const target = s.createDatabase({ title: '関係先', properties: [{ id: column, name: '額', kind: 'number' }] }).database;
  const related = s.createRow({ databaseId: target.id, title: '参照する行', cells: { [column]: 5 } });
  const { database, blockId } = s.createDatabase({ title: '列幅と行順', parentId: root.id, inline: true,
    properties: [{ id: link, name: '関係', kind: 'relation', databaseId: target.id, multiple: true }],
    views: [
      { id: table, name: '表', kind: 'table', settings: { columnWidths: { title: 171 }, titleName: '案件名' } },
      { id: secondView, name: 'リスト', kind: 'list', settings: { filters: [{ propertyId: 'title', op: 'contains', value: '先頭' }] } },
    ] });
  assert.ok(s.listDatabases().some(database => database.title === '列幅と行順'));
  const a = s.createRow({ databaseId: database.id, title: '先頭', cells: { [link]: [related.id] } });
  const c = s.createRow({ databaseId: database.id, title: '末尾' });
  const request = { databaseId: database.id, title: '途中', beforeRowId: c.id, requestId: uuid() };
  const b = s.createRow(request);
  assert.equal(s.createRow(request).id, b.id);
  assert.deepEqual(values(s, database).map(row => row.id), [a.id, b.id, c.id]);
  assert.throws(() => s.createRow({ ...request, requestId: uuid(), beforeRowId: related.id }), code('INVALID'));
  s.updateRow({ id: c.id, ifVersion: c.version, beforeRowId: b.id });
  assert.deepEqual(values(s, database).map(row => row.id), [a.id, c.id, b.id]);
  s.updateRow({ id: a.id, ifVersion: a.version, beforeRowId: b.id });
  assert.deepEqual(values(s, database).map(row => row.id), [c.id, a.id, b.id]);
  assert.equal(s.getRow({ id: a.id, includeValues: true }).relatedTitles[related.id], '参照する行');
  assert.equal(s.resolveView({ pageId: root.id, blockId }).relatedTitles[related.id], '参照する行');
  assert.equal(s.resolveView({ pageId: root.id, blockId, viewId: secondView }).rows.length, 1);
  assert.throws(() => s.resolveView({ pageId: root.id, blockId, viewId: target.views[0].id }), code('NOT_FOUND'));
  assert.equal(s.getDatabase({ id: database.id }).views[0].settings.columnWidths.title, 171);
  const badView = { ...database.views[0], settings: { columnWidths: { title: 47 } } };
  assert.throws(() => s.saveDatabase({ id: database.id, properties: database.properties,
    ifRevision: database.revision, views: [badView, database.views[1]] }), code('INVALID'));
  let current = s.getDatabase({ id: database.id });
  current = s.saveDatabase({ id: database.id, properties: database.properties, ifRevision: current.revision,
    views: [{ ...current.views[0], settings: { filters: [], sorts: [] } }, current.views[1]] });
  assert.equal(current.views[0].settings.titleName, '案件名');
  assert.equal(current.views[0].settings.columnWidths.title, 171);
  const cleared = s.saveDatabase({ id: database.id, properties: database.properties, ifRevision: current.revision,
    views: [{ ...current.views[0], settings: { ...current.views[0].settings, titleName: null } }, current.views[1]] });
  assert.equal(Object.hasOwn(cleared.views[0].settings, 'titleName'), false);
  s.saveDatabase({ id: database.id, properties: database.properties, ifRevision: cleared.revision,
    views: [{ ...cleared.views[0], settings: { ...cleared.views[0].settings, titleName: '案件名' } }, cleared.views[1]] });
  t.ok('ビューの保存は送られなかったキーを残し、null はそのキーを外す（古い画面が幅・見出し名を消さない）', true);
  t.ok('列幅と見出し名を保存し、行の前への挿入・移動を同じデータベースに限定し、関係先の表示名を返す', true);

  const { markdown } = s.exportMarkdown({ databaseId: database.id, viewId: table });
  assert.match(markdown, /案件名.*関係/);
  assert.match(markdown, /先頭.*参照する行/);
  assert.doesNotMatch(s.exportCsv({ databaseId: database.id, viewId: secondView }).csv, /途中/);
  assert.match(s.exportCsv({ databaseId: database.id, viewId: secondView, allRows: true }).csv, /途中/);
  assert.deepEqual(s.previewCsv({ databaseId: database.id, csv: '案件名,未対応\n案件,値\n', headersOnly: true }),
    { headers: ['案件名', '未対応'] });
  t.ok('Markdown と CSV はビューの列名と範囲で書き出し、CSV プレビューに未対応の見出しも返す', true);
}

async function syncTests(t, s) {
  const { id, generation } = s.createPage({ title: 'Collaborative' });
  // The existing Plus editor writes a ProseMirror XML fragment with formatted XmlText.
  const legacy = new Y.Doc();
  const checklist = new Y.XmlElement('checklistItem');
  const legacyId = uuid();
  checklist.setAttribute('blockId', legacyId);
  checklist.setAttribute('checked', true);
  const marked = new Y.XmlText();
  marked.insert(0, 'Plus', { bold: {} });
  checklist.insert(0, [marked]);
  legacy.getXmlFragment('default').insert(0, [checklist]);
  const updated = s.exchange({ id, generation, update: toBase64(Y.encodeStateAsUpdate(legacy)) });
  assert.deepEqual(s.getPage({ id }).blocks[0], { type: 'checklistItem', attrs: { blockId: legacyId, checked: true },
    content: [{ type: 'text', text: 'Plus', marks: [{ type: 'bold', attrs: {} }] }] });
  Y.applyUpdate(legacy, fromBase64(updated.update));
  assert.equal(legacy.getXmlFragment('default').get(0).getAttribute('checked'), true);
  legacy.destroy();
  const another = s.createPage({ title: 'Concurrent edits' });
  await retryTests(t, s, another);
  await moveSyncTests(t, s);
}

async function moveSyncTests(t, s) {
  const { id, generation } = s.createPage({ title: 'Open page' });
  const parent = s.createPage({ title: 'Destination' });
  const scope = { tenantId: 't', workspaceId: uuid(), pageId: id, generation };
  const doc = createPageDocument();
  let epoch = 1;
  let access = 'edit';
  const requests = [];
  const states = [];
  const sync = pageSync({ doc, scope, onState: state => states.push(state), transport: {
    authorize: async () => ({ version: 1, scope, access, ticket: String(epoch) }),
    exchange: async request => {
      requests.push(request);
      if (request.ticket !== String(epoch) || (request.update && access !== 'edit')) {
        throw Object.assign(new Error('Forbidden'), { code: 'FORBIDDEN' });
      }
      const { update } = s.exchange({ id, generation, update: request.update, vector: request.vector });
      return { version: 1, scope, update, ack: { requestId: request.requestId, durable: true } };
    },
  } });
  try {
    await sync.sync();
    const blockId = insertBlock(doc, paragraph('still editing'));
    s.updatePage({ id, parentId: parent.id, position: 0 });
    epoch++;
    await sync.sync();
    assert.equal(s.getPage({ id }).parentId, parent.id);
    assert.equal(s.getPage({ id }).blocks[0].content[0].text, 'still editing');
    assert.equal(requests[1].requestId, requests[2].requestId);
    assert.equal(requests[1].update, requests[2].update);
    assert.ok(!states.some(state => state.status === 'blocked'));
    assert.deepEqual(sync.status(), { status: 'connected', dirty: false });
    t.ok('移動後も編集できる人は新しい券で同じ未送信の差分を保存できる', true);

    editText(doc, blockId, { at: 0, insert: 'unsent ' });
    s.updatePage({ id, parentId: null, position: 0 });
    epoch++;
    access = 'read';
    await assert.rejects(sync.sync(), code('FORBIDDEN'));
    assert.deepEqual(sync.status(), { status: 'blocked', code: 'FORBIDDEN', dirty: true });
    assert.equal(requests.length, 4);
    assert.equal(s.getPage({ id }).blocks[0].content[0].text, 'still editing');
    t.ok('移動後に閲覧権限だけになった人の差分は新しい券で送らない', true);
  } finally {
    sync.close({ discard: true });
    doc.destroy();
  }
}

async function retryTests(t, s, { id, generation }) {
  const initial = s.getPage({ id });
  const primary = createPageDocument(fromBase64(initial.snapshot));
  const secondary = createPageDocument(fromBase64(initial.snapshot));
  const blockId = insertBlock(primary, paragraph('base'));
  const withBase = s.exchange({ id, generation, update: toBase64(snapshotOf(primary)) });
  const scope = { tenantId: 't', workspaceId: uuid(), pageId: id, generation };
  let loseAck = true, grants = 0, nextGeneration = generation;
  let quotaFull = false;
  const quota = { kind: 'storage', limit: 1000, used: 999, requested: 12 };
  const states = [];
  const requests = [];
  const sync = pageSync({ doc: secondary, scope, onState: status => states.push(status), transport: {
    authorize: async () => { grants++; return { version: 1, scope: { ...scope, generation: nextGeneration }, access: 'edit', ticket: 'short-ticket' }; },
    exchange: async request => {
      requests.push(request);
      if (quotaFull) throw Object.assign(new Error('Storage quota reached'), { code: 'QUOTA_EXCEEDED', quota });
      const result = s.exchange({ id, generation, update: request.update, vector: request.vector });
      if (requests.length > 1 && loseAck) { loseAck = false; throw new Error('disconnected after save'); }
      return { version: 1, scope, update: result.update, ack: { requestId: request.requestId, durable: true } };
    },
  } });
  try {
    await sync.sync();
    assert.equal(requests[0].update, undefined);
    editText(primary, blockId, { at: 4, insert: '-A' });
    editText(secondary, blockId, { at: 0, insert: 'B-' });
    s.exchange({ id, generation, update: toBase64(diffOf(primary, fromBase64(withBase.vector))) });
    await assert.rejects(sync.sync(), /disconnected/);
    assert.equal(sync.close(), false);
    await sync.sync({ reconnect: true });
    assert.equal(grants, 2);
    assert.equal(requests[1].requestId, requests[2].requestId);
    assert.equal(requests[1].update, requests[2].update);
    assert.equal(s.getPage({ id }).blocks[0].content[0].text, 'B-base-A');
    assert.equal(sync.status().dirty, false);
    assert.throws(() => s.exchange({ id, generation: 999 }), code('GENERATION'));
    t.ok('Yjs の同時編集が合流し、保存応答を失っても同じ差分を再送する', true);

    quotaFull = true;
    editText(secondary, blockId, { at: 0, insert: 'quota-' });
    await assert.rejects(sync.sync(), code('QUOTA_EXCEEDED'));
    const status = { status: 'quota-exceeded', code: 'QUOTA_EXCEEDED', quota, dirty: true };
    assert.deepEqual(sync.status(), status);
    assert.deepEqual(states.at(-1), status);
    assert.equal(sync.close(), false);
    assert.equal(s.getPage({ id }).blocks[0].content[0].text, 'B-base-A');
    editText(secondary, blockId, { at: 0, insert: 'keep-' });
    assert.deepEqual(states.at(-1), status);
    assert.equal(requests.length, 4);
    quotaFull = false;
    await sync.sync({ reconnect: true });
    assert.equal(requests[3].requestId, requests[4].requestId);
    assert.equal(requests[3].update, requests[4].update);
    assert.deepEqual(sync.status(), { status: 'connected', dirty: true });
    assert.equal(s.getPage({ id }).blocks[0].content[0].text, 'quota-B-base-A');
    await sync.sync();
    assert.equal(s.getPage({ id }).blocks[0].content[0].text, 'keep-quota-B-base-A');
    assert.equal(sync.status().dirty, false);
    t.ok('Plus の上限超過を表示用に返し、送れなかった差分と後から加えた差分を保持して再送する', true);

    nextGeneration++;
    editText(secondary, blockId, { at: 0, insert: 'unsent' });
    await assert.rejects(sync.sync({ reconnect: true }), code('GENERATION'));
    assert.equal(requests.length, 6);
    assert.deepEqual(sync.status(), { status: 'blocked', code: 'GENERATION', dirty: true });
    assert.equal(sync.close({ discard: true }), true);
    t.ok('世代が変わったら Plus への差分送信を止め、未送信分を保持する', true);
  } finally {
    sync.close({ discard: true });
    primary.destroy();
    secondary.destroy();
  }
}

// A removed column keeps its values for 7 days (undo); after that they are purged
function propertyTrashTests(t, dir) {
  let now = '2026-12-01T00:00:00.000Z';
  const s = openWorkspaceData(dir, { clock: () => new Date(now) });
  try {
    const memo = uuid(), count = uuid();
    const properties = [{ id: memo, name: 'Memo', kind: 'text' }, { id: count, name: 'Count', kind: 'number' }];
    let db = s.createDatabase({ title: '列の削除', properties }).database;
    const row = s.createRow({ databaseId: db.id, title: 'R', cells: { [memo]: 'hello', [count]: 3 } });
    const read = () => s.getView({ databaseId: db.id, viewId: db.views[0].id }).rows.find(item => item.id === row.id).values;
    const save = next => { db = s.saveDatabase({ id: db.id, properties: next, views: db.views, ifRevision: db.revision }); };
    save([properties[1]]);
    assert.equal(read()[memo], undefined);
    now = '2026-12-07T00:00:00.000Z';        // 6 days later: the undo still works
    save(properties);
    assert.equal(read()[memo].value, 'hello');
    assert.equal(read()[count].value, 3);
    save([properties[1]]);
    now = '2026-12-14T00:00:01.000Z';        // just over 7 days after the second removal: the values are purged
    save([properties[1], { id: uuid(), name: 'Other', kind: 'text' }]);
    save([...db.properties, properties[0]]);
    assert.equal(read()[memo].value, null);
    assert.equal(read()[count].value, 3);
    t.ok('消した列の値は 7 日のあいだ残り、列を戻すと戻り、7 日を過ぎると消える', true);
    // Only the columns in this database's property trash carry their values; any other unknown id is refused
    const other = s.createRow({ databaseId: db.id, title: 'O' });
    assert.throws(() => s.updateRow({ id: other.id, ifVersion: other.version, cells: { [uuid()]: 'x' } }), error => error?.code === 'INVALID');
    t.ok('消した列の id 以外の知らない欄は、値として残さず断る', true);
    // The purge also runs when a page is deleted, so that values do not stay while no definition is saved
    const note = uuid();
    const keep = [...db.properties, { id: note, name: 'Note', kind: 'text' }];
    save(keep);
    s.updateRow({ id: row.id, ifVersion: s.getRow({ id: row.id }).version, cells: { [note]: 'kept' } });
    save(keep.filter(item => item.id !== note));
    assert.equal(read()[note], undefined);
    now = '2026-12-22T00:00:02.000Z';
    const extraRow = s.createRow({ databaseId: db.id, title: 'E' });
    s.deletePage({ id: extraRow.id, ifRevision: s.getPage({ id: extraRow.id }).revision });
    save(keep);
    assert.equal(read()[note].value, null);
    t.ok('7 日を過ぎた列の値は、定義を保存しなくても、ページを消したときに掃除される', true);
  } finally { s.close(); }
}

// 木と本文の子ページブロックが、移動・削除・元に戻すで食い違わない（Notion と同じ）
function childLinkTests(t, dir) {
  const s = openWorkspaceData(dir);
  try {
    const linkIds = id => s.getPage({ id }).blocks.filter(block => block.type === 'childPage').map(block => block.attrs.pageId);
    const link = (parent, child) => s.editBlocks({ id: parent.id, ifRevision: s.getPage({ id: parent.id }).revision, edits: [
      { type: 'insert', block: { type: 'childPage', attrs: { pageId: child.id } } }] });
    const { files: imported } = s.importMarkdown({ files: { 'A.md': '[B](B.md)', 'B.md': '# B' } });
    const a = s.getPage({ id: imported['A.md'] });
    const sibling = s.getPage({ id: imported['B.md'] });
    link(a, sibling);
    s.editBlocks({ id: a.id, ifRevision: s.getPage({ id: a.id }).revision, edits: [{ type: 'insert', at: 2, block: { type: 'paragraph' } }] });
    assert.deepEqual(linkIds(a.id), [sibling.id]);
    assert.equal(s.getPage({ id: a.id }).blocks[0].attrs.title, 'B');
    t.ok('同じ階層への Markdown リンクを残し、木とずれた子ページだけを保存時に外す', true);
    const actualChild = s.createPage({ title: 'child', parentId: a.id });
    for (const attributes of [{ title: '別ページ' }, { pageId: actualChild.id }]) {
      const { page, results: [blockId] } = link(a, sibling);
      s.editBlocks({ id: a.id, ifRevision: page.revision, edits: [{ type: 'attributes', blockId, attributes }] });
      const saved = s.getPage({ id: a.id }).blocks.find(block => block.attrs?.blockId === blockId);
      assert.equal(saved?.attrs.pageId, attributes.pageId ?? sibling.id);
      assert.equal(saved.attrs.title, attributes.title);
    }
    t.ok('保存時にラベルを付けたリンクと実際の子に向け直したリンクを残す', true);
    const b = s.createPage({ title: 'B' });
    const d = s.createPage({ title: 'D' });
    const c = s.createPage({ title: 'C', parentId: b.id });
    const other = s.createPage({ title: 'other', parentId: b.id });
    link(b, c);
    link(b, other);
    s.editBlocks({ id: b.id, ifRevision: s.getPage({ id: b.id }).revision, edits: [
      { type: 'insert', block: paragraph('keep me') }] });

    s.updatePage({ id: c.id, parentId: d.id, ifRevision: s.getPage({ id: c.id }).revision });
    assert.deepEqual(linkIds(b.id), [other.id]);
    assert.deepEqual(linkIds(d.id), [c.id]);
    assert.ok(s.getPage({ id: b.id }).blocks.some(block => block.type === 'paragraph'));
    t.ok('別の親へ動かすと、元の親の本文からブロックが消え、新しい親の本文の最後に 1 つ付く', true);

    s.updatePage({ id: c.id, parentId: d.id, position: 0, ifRevision: s.getPage({ id: c.id }).revision });
    assert.deepEqual(linkIds(d.id), [c.id]);
    t.ok('同じ親の中で並べ替えただけでは、ブロックは増えも減りもしない', true);

    s.updatePage({ id: c.id, parentId: null, ifRevision: s.getPage({ id: c.id }).revision });
    assert.deepEqual(linkIds(d.id), []);
    assert.equal(s.getPage({ id: c.id }).parentId, null);
    t.ok('いちばん上へ動かすと、元の親のブロックだけが消え、ページは残る', true);

    s.updatePage({ id: c.id, parentId: d.id, ifRevision: s.getPage({ id: c.id }).revision });
    const before = s.getPage({ id: d.id }).blocks;
    const gone = s.deletePage({ id: c.id, ifRevision: s.getPage({ id: c.id }).revision });
    assert.deepEqual(linkIds(d.id), []);
    s.restorePage({ deletionId: gone.deletionId });
    assert.deepEqual(s.getPage({ id: d.id }).blocks.map(block => block.attrs?.pageId), before.map(block => block.attrs?.pageId));
    assert.deepEqual(linkIds(d.id), [c.id]);
    t.ok('消すと親の本文のブロックも消え、元に戻すと同じ場所にブロックが戻る（重ならない）', true);

    // 先にブロックが戻っていても（別の編集で入れ直した等）、戻したあとにブロックは 1 つのまま
    const again = s.deletePage({ id: other.id, ifRevision: s.getPage({ id: other.id }).revision });
    link(b, other);
    s.restorePage({ deletionId: again.deletionId });
    assert.equal(linkIds(b.id).filter(id => id === other.id).length, 1);
    assert.equal(s.getPage({ id: other.id }).parentId, b.id);
    t.ok('ブロックが先に入れ直されていても、元に戻したあとのブロックは 1 つで、ページも消えない', true);
  } finally { s.close(); }
}

function trashTests(t, dir) {
  const at = iso => ({ clock: () => new Date(iso) });
  let s = openWorkspaceData(dir, at('2026-11-30T00:00:00Z'));
  try {
    const top = s.createPage({ title: '親' });
    const doomed = s.createPage({ title: '消す', parentId: top.id });
    const sibling = s.createPage({ title: '弟', parentId: top.id });
    const grandchild = s.createPage({ title: '孫', parentId: doomed.id });
    const blockId = uuid();
    const body = s.editBlocks({ id: doomed.id, ifRevision: doomed.revision, edits: [
      { type: 'insert', block: { ...paragraph('alphabet'), attrs: { blockId } } }] });
    const thread = s.addComment({ pageId: doomed.id, range: { start: { blockId, offset: 2 }, end: { blockId, offset: 6 } }, author: 'A', body: 'range' });
    s.addComment({ pageId: doomed.id, threadId: thread.id, author: 'B', body: 'reply' });
    const before = { page: s.getPage({ id: doomed.id }), comments: s.listComments({ pageId: doomed.id }) };

    const gone = s.deletePage({ id: doomed.id, ifRevision: body.page.revision });
    assert.deepEqual([gone.deleted, gone.pageIds.sort()], [2, [doomed.id, grandchild.id].sort()]);
    assert.match(gone.deletionId, /^[0-9a-f-]{36}$/);
    assert.deepEqual(s.listPages({ parentId: top.id }).map(p => ({ id: p.id, position: p.position })), [{ id: sibling.id, position: 0 }]);
    assert.throws(() => s.getPage({ id: grandchild.id }), code('NOT_FOUND'));
    const back = s.restorePage({ deletionId: gone.deletionId });
    assert.deepEqual(back.pageIds.sort(), gone.pageIds.sort());
    assert.deepEqual(s.listPages({ parentId: top.id }).map(p => p.id), [doomed.id, sibling.id]);
    assert.deepEqual(s.listPages({ parentId: doomed.id }).map(p => p.id), [grandchild.id]);
    assert.deepEqual({ page: s.getPage({ id: doomed.id }), comments: s.listComments({ pageId: doomed.id }) }, before);
    assert.ok(s.search({ text: '孫' }).some(hit => hit.pageId === grandchild.id));
    assert.throws(() => s.restorePage({ deletionId: gone.deletionId }), code('NOT_FOUND'));
    assert.throws(() => s.restorePage({ deletionId: 'not-an-id' }), code('INVALID'));
    t.ok('ページを消すと下のページごと消え、戻すと位置・本文・コメント・検索が元に戻り、同じ取り消しは 1 度だけ使える', true);

    const spare = s.createPage({ title: '一覧の例', parentId: top.id });
    const listedGone = s.deletePage({ id: spare.id, ifRevision: spare.revision });
    const listed = s.listTrash().find(entry => entry.deletionId === listedGone.deletionId);
    assert.deepEqual([listed.pageId, listed.title, listed.parentId, listed.pageIds], [spare.id, '一覧の例', top.id, [spare.id]]);
    assert.deepEqual(s.purgeTrash({ deletionId: listedGone.deletionId }), { purged: true, deletionId: listedGone.deletionId });
    assert.ok(!s.listTrash().some(entry => entry.deletionId === listedGone.deletionId));
    assert.throws(() => s.restorePage({ deletionId: listedGone.deletionId }), code('NOT_FOUND'));
    assert.throws(() => s.purgeTrash({ deletionId: listedGone.deletionId }), code('NOT_FOUND'));
    t.ok('ゴミ箱の一覧は元の場所つきで読め、完全に削除すると戻せなくなる', true);

    const second = s.deletePage({ id: doomed.id, ifRevision: s.getPage({ id: doomed.id }).revision });
    s.deletePage({ id: top.id, ifRevision: s.getPage({ id: top.id }).revision });
    s.restorePage({ deletionId: second.deletionId });
    assert.equal(s.getPage({ id: doomed.id }).parentId, null);
    t.ok('戻す前に親が消えていたときは、いちばん上に戻す', true);

    const live = s.createPage({ title: '残る' });
    s.editBlocks({ id: live.id, ifRevision: live.revision, edits: [{ type: 'insert', block: { ...paragraph('live-marker'), attrs: { blockId: uuid() } } }] });
    const binned = s.createPage({ title: '捨てる' });
    const binnedBody = s.editBlocks({ id: binned.id, ifRevision: binned.revision, edits: [{ type: 'insert', block: { ...paragraph('trash-marker'), attrs: { blockId: uuid() } } }] });
    s.deletePage({ id: binned.id, ifRevision: binnedBody.page.revision });
    const seen = [];
    const withTransfer = openWorkspaceStore(dir, at('2026-11-30T00:00:00Z'));
    let walked;
    try { walked = withTransfer.transfer.eachPageBlocks(blocks => seen.push(JSON.stringify(blocks))); } finally { withTransfer.close(); }
    assert.ok(seen.some(text => text.includes('live-marker')));
    assert.ok(seen.some(text => text.includes('trash-marker')));
    assert.equal(walked.skipped, 0);
    assert.equal(walked.pages, seen.length);
    t.ok('ページのブロックを全部たどるとき、ごみ箱のページ（戻せる）も含める（声の特徴の片付けが消さないため）', true);

    // 読めないごみ箱の中身があれば、黙って飛ばさずに数えて返す（呼ぶ側はその回を「分からない」にする）
    const brokenId = uuid();
    const rawTrash = sql => { const raw = openData(dir); try { sql(raw.db); } finally { raw.release(); } };
    rawTrash(db => db.prepare('INSERT INTO workspace_trash (id, deleted_at, payload) VALUES (?, ?, ?)').run(brokenId, '2026-11-30T00:00:00.000Z', 'not a payload'));
    const afterBroken = openWorkspaceStore(dir, at('2026-11-30T00:00:00Z'));
    let partial;
    try { partial = afterBroken.transfer.eachPageBlocks(() => {}); } finally { afterBroken.close(); }
    rawTrash(db => db.prepare('DELETE FROM workspace_trash WHERE id = ?').run(brokenId));
    assert.equal(partial.skipped, 1);
    assert.equal(partial.pages, walked.pages);
    t.ok('ページのブロックをたどるとき、読めないごみ箱の中身は数えて返す（黙って飛ばさない）', true);

    const projects = s.createDatabase({ title: '案件', properties: [] }).database;
    const items = s.createDatabase({ title: '項目', properties: [] }).database;
    const link = uuid();
    const saved = s.saveDatabase({ id: projects.id, ifRevision: projects.revision, views: projects.views,
      properties: [{ id: link, name: 'Items', kind: 'relation', databaseId: items.id, multiple: true }] });
    const one = s.createRow({ databaseId: items.id, title: '一' });
    const two = s.createRow({ databaseId: items.id, title: '二' });
    const owner = s.createRow({ databaseId: saved.id, title: '持ち主', cells: { [link]: [one.id, two.id] } });
    const removed = s.deletePage({ id: one.id, ifRevision: s.getPage({ id: one.id }).revision });
    assert.deepEqual(s.getRow({ id: owner.id }).cells[link], [two.id]);
    assert.throws(() => s.backlinks({ rowId: one.id }), code('NOT_FOUND'));
    s.updateRow({ id: owner.id, ifVersion: s.getRow({ id: owner.id }).version, cells: { [link]: [two.id] } });
    s.restorePage({ deletionId: removed.deletionId });
    assert.deepEqual(s.getRow({ id: owner.id }).cells[link].sort(), [one.id, two.id].sort());
    assert.equal(s.backlinks({ rowId: one.id }).length, 1);
    t.ok('行を消して戻すと、ほかの行からの関係も戻る', true);

    const wholeDatabase = { database: s.getDatabase({ id: saved.id }), row: s.getRow({ id: owner.id }) };
    const dropped = s.deletePage({ id: saved.id, ifRevision: s.getPage({ id: saved.id }).revision });
    assert.deepEqual([dropped.deleted, s.listDatabases().some(d => d.id === saved.id)], [2, false]);
    assert.throws(() => s.getRow({ id: owner.id }), code('NOT_FOUND'));
    s.restorePage({ deletionId: dropped.deletionId });
    assert.deepEqual({ database: s.getDatabase({ id: saved.id }), row: s.getRow({ id: owner.id }) }, wholeDatabase);
    assert.equal(s.backlinks({ rowId: one.id }).length, 1);
    t.ok('データベースを消して戻すと、列・ビュー・行・関係が同じ形で戻る', true);

    const old = s.createPage({ title: '古い' });
    const stale = s.deletePage({ id: old.id, ifRevision: old.revision });
    s.close();
    s = openWorkspaceData(dir, at('2026-12-09T00:00:00Z'));
    const fresh = s.deletePage({ id: one.id, ifRevision: s.getPage({ id: one.id }).revision });
    assert.throws(() => s.restorePage({ deletionId: stale.deletionId }), code('NOT_FOUND'));
    s.close();
    s = openWorkspaceData(dir, at('2026-12-12T00:00:00Z'));
    s.deletePage({ id: two.id, ifRevision: s.getPage({ id: two.id }).revision });
    assert.equal(s.restorePage({ deletionId: fresh.deletionId }).restored, 1);
    t.ok('取り消しの記録は 7 日たつと消え、それより新しいものは残る', true);
  } finally { s.close(); }
}

async function httpTests(t, dir) {
  const handle = makeWorkspaceDataHttp(dir, { authorize: req => req.headers.cookie === 'test=yes' });
  const server = http.createServer((req, res) => handle(req, res, req.url));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port + '/workspace-data/';
  const post = (operation, headers = {}, body = '{}') => fetch(origin + operation, { method: 'POST',
    headers: { 'content-type': 'application/json', ...headers }, body });
  try {
    assert.equal((await post('listPages')).status, 401);
    assert.equal((await post('createPage', { cookie: 'test=yes', 'sec-fetch-site': 'cross-site' })).status, 401);
    assert.equal((await post('createPage', { cookie: 'test=yes', 'content-type': 'text/plain' })).status, 415);
    assert.equal((await post('constructor', { cookie: 'test=yes' })).status, 404);
    assert.equal((await post('restorePage', { cookie: 'test=yes' }, '{"deletionId":"x"}')).status, 400);
    const res = await post('createPage', { cookie: 'test=yes' }, '{"title":"HTTP"}');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal((await res.json()).title, 'HTTP');
    t.ok('ホストへの入口は同じオリジンの認証 Cookie と JSON を確認し、公開した操作だけを通す', true);
    const capabilities = await post('capabilities', { cookie: 'test=yes' });
    t.ok('ローカルのストアの capabilities は、新しいビューの操作だけを明示する（ほかの印が無い = 全部出す）',
      capabilities.status === 200 && JSON.stringify(await capabilities.json()) === '{"groupBy":true,"subItems":true,"viewDelete":true}');
  } finally {
    server.close();
    await once(server, 'close');
  }
}

function newKindTests(t, dir) {
  let person = '梅';
  let now = '2026-12-01T00:00:00.000Z';
  const s = openWorkspaceData(dir, { clock: () => new Date(now), actor: () => person });
  try {
    const mail = uuid(), phone = uuid(), files = uuid(), author = uuid(), editor = uuid(), amount = uuid(), done = uuid(), due = uuid(), tags = uuid();
    const tag = uuid();
    const tasks = s.createDatabase({ title: 'タスク', properties: [
      { id: amount, name: 'Hours', kind: 'number' }, { id: done, name: 'Done', kind: 'boolean' }, { id: due, name: 'Due', kind: 'date' },
      { id: mail, name: 'Mail', kind: 'email' }, { id: phone, name: 'Phone', kind: 'phone' }, { id: files, name: 'Files', kind: 'file' },
      { id: author, name: 'Author', kind: 'created_by' }, { id: editor, name: 'Editor', kind: 'updated_by' },
      { id: tags, name: 'Tags', kind: 'multi_select', options: [{ id: tag, label: 'x' }] },
    ] }).database;
    const t1 = s.createRow({ databaseId: tasks.id, title: 'T1', cells: { [amount]: 3, [done]: true, [due]: { date: '2026-12-05' },
      [mail]: 'a@example.com', [phone]: '+81 (3) 1234-5678', [tags]: [tag] } });
    const t2 = s.createRow({ databaseId: tasks.id, title: 'T2', cells: { [amount]: 5, [due]: { date: '2026-12-02' } } });
    const t3 = s.createRow({ databaseId: tasks.id, title: 'T3', cells: { [amount]: 10, [done]: false } });
    assert.throws(() => s.updateRow({ id: t2.id, ifVersion: t2.version, cells: { [mail]: 'no-at-sign' } }), code('INVALID'));
    assert.throws(() => s.updateRow({ id: t2.id, ifVersion: t2.version, cells: { [phone]: 'call me' } }), code('INVALID'));
    assert.throws(() => s.updateRow({ id: t2.id, ifVersion: t2.version, cells: { [author]: 'x' } }), code('INVALID'));
    const own = s.addAttachment({ pageId: t2.id, name: 'spec.pdf', mediaType: 'application/pdf', bytes: 'AAE=' });
    const other = s.addAttachment({ pageId: t1.id, name: 'other.txt', mediaType: 'text/plain', bytes: 'AAE=' });
    assert.throws(() => s.updateRow({ id: t2.id, ifVersion: t2.version, cells: { [files]: [other.id] } }), code('INVALID'));
    person = '輝';
    now = '2026-12-01T01:00:00.000Z';
    const edited = s.updateRow({ id: t2.id, ifVersion: t2.version, cells: { [files]: [own.id] } });
    assert.deepEqual([edited.createdBy, edited.updatedBy, edited.updatedAt], ['梅', '輝', now]);
    const table = tasks.views[0].id;
    let view = s.getView({ databaseId: tasks.id, viewId: table });
    const cell = (id, rowId) => view.rows.find(row => row.id === rowId).values[id].value;
    assert.equal(cell(author, t2.id), '梅');
    assert.equal(cell(editor, t2.id), '輝');
    assert.deepEqual(cell(files, t2.id), [own.id]);
    assert.deepEqual(view.files[own.id], { id: own.id, name: 'spec.pdf', mediaType: 'application/pdf', size: 2 });
    const sorted = (propertyId, op, value) => s.saveDatabase({ id: tasks.id, properties: s.getDatabase({ id: tasks.id }).properties,
      views: [{ id: table, kind: 'table', name: 'All', settings: { filters: op ? [{ propertyId, op, value }] : [], sorts: [{ propertyId, direction: 'asc' }] } }],
      ifRevision: s.getDatabase({ id: tasks.id }).revision });
    sorted(mail, 'contains', 'example');
    assert.deepEqual(values(s, tasks, table).map(row => row.title), ['T1']);
    sorted(editor, 'eq', '輝');
    assert.deepEqual(values(s, tasks, table).map(row => row.title), ['T2']);
    sorted(files, 'contains', own.id);
    assert.deepEqual(values(s, tasks, table).map(row => row.title), ['T2']);
    sorted(phone, 'not_empty');
    assert.deepEqual(values(s, tasks, table).map(row => row.title), ['T1']);
    sorted(phone);
    person = '本文の人';
    now = '2026-12-01T02:00:00.000Z';
    const t3page = s.getPage({ id: t3.id });
    s.editBlocks({ id: t3.id, ifRevision: t3page.revision, edits: [{ type: 'insert', block: paragraph('memo') }] });
    view = s.getView({ databaseId: tasks.id, viewId: table });
    assert.deepEqual([cell(author, t3.id), cell(editor, t3.id)], ['梅', '本文の人']);
    const gone = s.deletePage({ id: t3.id, ifRevision: s.getPage({ id: t3.id }).revision });
    s.restorePage({ deletionId: gone.deletionId });
    assert.deepEqual([s.getRow({ id: t3.id }).createdBy, s.getRow({ id: t3.id }).updatedBy], ['梅', '本文の人']);
    t.ok('メール・電話・ファイル・作成者・更新者の列を作り、入力を確かめ、絞り込みと並べ替えに使える（ファイルはその行の添付だけ）', true);

    const targetDb = s.createDatabase({ title: 'Target', views: [{ id: uuid(), name: 'Table', kind: 'table', settings: {} }] }).database;
    const forward = uuid(), reverse = uuid();
    const sourceDb = s.createDatabase({ title: 'Source', properties: [
      { id: forward, name: 'Target', kind: 'relation', databaseId: targetDb.id, multiple: true, pairedPropertyId: reverse, pairedName: '依頼元' },
    ] }).database;
    const pairedDb = s.getDatabase({ id: targetDb.id });
    s.saveDatabase({ ...pairedDb, ifRevision: pairedDb.revision, views: pairedDb.views.map(view => ({ ...view,
      settings: { columns: ['title', reverse], columnWidths: { [reverse]: 234 } } })) });
    s.saveDatabase({ ...sourceDb, properties: [], ifRevision: sourceDb.revision });
    s.saveDatabase({ ...sourceDb, ifRevision: s.getDatabase({ id: sourceDb.id }).revision });
    const recovered = s.getDatabase({ id: targetDb.id });
    t.ok('列の復元で相手側の名前と列幅も戻る', recovered.properties.find(p => p.id === reverse)?.name === '依頼元'
      && recovered.views[0].settings.columnWidths?.[reverse] === 234);
    s.saveDatabase({ ...sourceDb, properties: [], ifRevision: s.getDatabase({ id: sourceDb.id }).revision });
    const unpaired = s.getDatabase({ id: targetDb.id });
    const taken = { id: uuid(), name: '依頼元', kind: 'text' };
    s.saveDatabase({ ...unpaired, properties: [...unpaired.properties, taken], ifRevision: unpaired.revision });
    s.saveDatabase({ ...sourceDb, ifRevision: s.getDatabase({ id: sourceDb.id }).revision });
    const renamed = s.getDatabase({ id: targetDb.id });
    t.ok('相手側で同名の列ができたら復元する列だけに番号を付ける',
      renamed.properties.find(p => p.id === reverse)?.name === '依頼元 2'
      && renamed.properties.find(p => p.id === taken.id)?.name === '依頼元'
      && renamed.views[0].settings.columnWidths?.[reverse] === 234);

    // A two-way relation: Projects.Tasks ↔ Tasks.Project (made on the other side by naming pairedPropertyId).
    const link = uuid(), back = uuid();
    const rollups = Object.fromEntries(['count', 'count_values', 'count_unique', 'count_empty', 'count_not_empty', 'percent_empty',
      'percent_not_empty', 'sum', 'average', 'median', 'min', 'max', 'range', 'earliest', 'latest', 'checked', 'unchecked',
      'percent_checked', 'percent_unchecked'].map(operation => [operation, uuid()]));
    const target = { sum: amount, average: amount, median: amount, min: amount, max: amount, range: amount, earliest: due, latest: due,
      checked: done, unchecked: done, percent_checked: done, percent_unchecked: done, count_values: tags, count_unique: amount };
    const projects = s.createDatabase({ title: 'プロジェクト', properties: [
      { id: link, name: 'Tasks', kind: 'relation', databaseId: tasks.id, multiple: true, pairedPropertyId: back, pairedName: 'Project' },
      ...Object.entries(rollups).map(([operation, id]) => ({ id, name: operation, kind: 'rollup', relationId: link, operation,
        ...(operation === 'count' ? {} : { propertyId: target[operation] ?? due }) })),
    ] }).database;
    const pair = s.getDatabase({ id: tasks.id }).properties.find(p => p.id === back);
    assert.deepEqual(pair, { id: back, name: 'Project', kind: 'relation', databaseId: projects.id, multiple: true, pairedPropertyId: link });
    assert.throws(() => s.saveDatabase({ id: projects.id, properties: [...projects.properties,
      { id: uuid(), name: 'Bad', kind: 'rollup', relationId: link, operation: 'sum', propertyId: mail }], views: projects.views,
      ifRevision: projects.revision }), code('INVALID'));
    const p1 = s.createRow({ databaseId: projects.id, title: 'P1', cells: { [link]: [t1.id, t2.id, t3.id] } });
    assert.deepEqual(s.getRow({ id: t3.id }).cells[back], [p1.id]);
    const results = s.getRow({ id: p1.id, includeValues: true }).values;
    const result = operation => results[rollups[operation]].value;
    assert.deepEqual(Object.fromEntries(Object.keys(rollups).filter(op => !['earliest', 'latest'].includes(op)).map(op => [op, result(op)])), {
      count: 3, count_values: 1, count_unique: 3, count_empty: 1, count_not_empty: 2, percent_empty: 1 / 3, percent_not_empty: 2 / 3,
      sum: 18, average: 6, median: 5, min: 3, max: 10, range: 7, checked: 1, unchecked: 2, percent_checked: 1 / 3, percent_unchecked: 2 / 3 });
    assert.deepEqual([result('earliest'), result('latest')], [{ date: '2026-12-02' }, { date: '2026-12-05' }]);
    t.ok('集計は Notion と同じ種類（件数・値・一意・空・割合・合計・平均・中央値・最小・最大・範囲・最早・最遅・チェック）を返す', true);

    const p2 = s.createRow({ databaseId: projects.id, title: 'P2' });
    const t3now = s.getRow({ id: t3.id });
    s.updateRow({ id: t3.id, ifVersion: t3now.version, cells: { [back]: [p2.id] } });
    assert.deepEqual(s.getRow({ id: p1.id }).cells[link], [t1.id, t2.id]);
    assert.deepEqual(s.getRow({ id: p2.id }).cells[link], [t3.id]);
    // The task side holds one project: linking T1 from P2 moves it off P1.
    let tasksDb = s.getDatabase({ id: tasks.id });
    s.saveDatabase({ id: tasks.id, properties: tasksDb.properties.map(p => p.id === back ? { ...p, multiple: false } : p),
      views: tasksDb.views, ifRevision: tasksDb.revision });
    const p2now = s.getRow({ id: p2.id });
    s.updateRow({ id: p2.id, ifVersion: p2now.version, cells: { [link]: [t3.id, t1.id] } });
    assert.deepEqual(s.getRow({ id: t1.id }).cells[back], [p2.id]);
    assert.deepEqual(s.getRow({ id: p1.id }).cells[link], [t2.id]);
    t.ok('両方向の関係は片方の書き込みでもう片方が揃い、相手が 1 件だけの側は前の行から付け替わる', true);

    const projectsNow = s.getDatabase({ id: projects.id });
    s.saveDatabase({ id: projects.id, properties: projectsNow.properties.map(p => p.id === link ? { ...p, pairedPropertyId: undefined } : p),
      views: projectsNow.views, ifRevision: projectsNow.revision });
    tasksDb = s.getDatabase({ id: tasks.id });
    assert.ok(!tasksDb.properties.some(p => p.id === back));
    assert.ok(!(back in s.getRow({ id: t1.id }).cells));
    assert.deepEqual(s.getRow({ id: p2.id }).cells[link], [t3.id, t1.id]);
    t.ok('両方向をやめると相手の列とその値が消え、こちらの関係は残る', true);

    // Changing a column's kind: values move when the new kind takes them, otherwise nothing changes (CONFLICT, as Plus).
    const note = uuid();
    tasksDb = s.getDatabase({ id: tasks.id });
    s.saveDatabase({ id: tasks.id, properties: [...tasksDb.properties, { id: note, name: 'Note', kind: 'text' }], views: tasksDb.views,
      ifRevision: tasksDb.revision });
    const write = (rowId, cells) => s.updateRow({ id: rowId, ifVersion: s.getRow({ id: rowId }).version, cells });
    write(t1.id, { [note]: '12' });
    write(t2.id, { [note]: 'abc' });
    const change = (id, edit) => {
      const current = s.getDatabase({ id: tasks.id });
      return s.saveDatabase({ id: tasks.id, properties: current.properties.map(p => p.id === id ? edit(p) : p), views: current.views,
        ifRevision: current.revision });
    };
    assert.throws(() => change(note, p => ({ id: p.id, name: p.name, kind: 'number' })), error => error.code === 'CONFLICT'
      && /^property_conversion\b/.test(error.message));
    assert.equal(s.getDatabase({ id: tasks.id }).properties.find(p => p.id === note).kind, 'text');
    assert.deepEqual([s.getRow({ id: t1.id }).cells[note], s.getRow({ id: t2.id }).cells[note]], ['12', 'abc']);
    write(t2.id, { [note]: '3.5' });
    change(note, p => ({ id: p.id, name: p.name, kind: 'number' }));
    assert.deepEqual([s.getRow({ id: t1.id }).cells[note], s.getRow({ id: t2.id }).cells[note]], [12, 3.5]);
    assert.throws(() => change(mail, p => ({ id: p.id, name: p.name, kind: 'url' })), code('CONFLICT'));
    change(mail, p => ({ id: p.id, name: p.name, kind: 'text' }));
    assert.equal(s.getRow({ id: t1.id }).cells[mail], 'a@example.com');
    t.ok('列の種類を変えると値を新しい種類に移し、移せない値が 1 つでもあれば何も変えない（CONFLICT property_conversion）', true);

    change(note, p => ({ id: p.id, name: p.name, kind: 'formula', formula: parse(s, tasks, '1 + 1') }));
    assert.ok(!(note in s.getRow({ id: t1.id }).cells));
    const elsewhere = s.createDatabase({ title: 'ほか' }).database;
    const plain = uuid();
    let projectsDb = s.getDatabase({ id: projects.id });
    s.saveDatabase({ id: projects.id, properties: [...projectsDb.properties, { id: plain, name: 'Refs', kind: 'relation', databaseId: tasks.id, multiple: true }],
      views: projectsDb.views, ifRevision: projectsDb.revision });
    s.updateRow({ id: p2.id, ifVersion: s.getRow({ id: p2.id }).version, cells: { [plain]: [t1.id] } });
    projectsDb = s.getDatabase({ id: projects.id });
    s.saveDatabase({ id: projects.id, properties: projectsDb.properties.map(p => p.id === plain ? { ...p, databaseId: elsewhere.id } : p),
      views: projectsDb.views, ifRevision: projectsDb.revision });
    assert.ok(!(plain in s.getRow({ id: p2.id }).cells));
    assert.deepEqual(s.getRow({ id: p2.id }).cells[link], [t3.id, t1.id]);
    t.ok('計算の列（数式）に変えると値が消え、関係の先を別のデータベースに変えるとつながりが消える', true);
  } finally { s.close(); }
}

// Select options as in Notion and Plus's changeOptions: colours, renaming, reordering and deleting; clearing values; natural sort
function optionTests(t, s) {
  const single = uuid(), multi = uuid(), name = uuid(), when = uuid(), table = uuid();
  const [todo, done, red, blue] = [uuid(), uuid(), uuid(), uuid()];
  let db = s.createDatabase({ title: '選択肢', properties: [
    { id: single, name: '状態', kind: 'select', options: [{ id: todo, label: '未着手' }, { id: done, label: '完了', color: 'green' }] },
    { id: multi, name: 'タグ', kind: 'multi_select', options: [{ id: red, label: '赤', color: 'red' }, { id: blue, label: '青', color: 'default' }] },
    { id: name, name: '名前', kind: 'text' }, { id: when, name: '日付', kind: 'date' }],
  views: [{ id: table, kind: 'table', name: 'All', settings: { filters: [{ propertyId: single, op: 'eq', value: done },
    { propertyId: multi, op: 'contains', value: blue }, { propertyId: single, op: 'not_empty' }] } }] }).database;
  const options = id => db.properties.find(p => p.id === id).options;
  assert.deepEqual(options(single), [{ id: todo, label: '未着手' }, { id: done, label: '完了', color: 'green' }]);
  assert.deepEqual(options(multi)[1], { id: blue, label: '青' });
  assert.throws(() => s.saveDatabase({ id: db.id, ifRevision: db.revision, views: db.views,
    properties: db.properties.map(p => p.id === single ? { ...p, options: [{ id: todo, label: '未着手', color: 'teal' }] } : p) }), code('INVALID'));
  t.ok('選択肢の色は Notion の 10 色だけを持ち、default は持たない（知らない色は INVALID）', true);

  const row = s.createRow({ databaseId: db.id, title: '一', cells: { [single]: done, [multi]: [red, blue], [when]: { date: '2026-12-01' } } });
  const other = s.createRow({ databaseId: db.id, title: '二', cells: { [single]: todo } });
  const fresh = uuid();
  db = s.saveDatabase({ id: db.id, ifRevision: db.revision, views: db.views, properties: db.properties.map(p =>
    p.id === single ? { ...p, options: [{ id: fresh, label: '進行中', color: 'blue', icon: '🚀' }, { id: todo, label: '未着手!', color: 'red' }] }
    : p.id === multi ? { ...p, options: [{ id: red, label: '赤', icon: '🔥' }] } : p) });
  assert.deepEqual(options(single).map(o => [o.label, o.color ?? 'default', o.icon ?? '']), [['進行中', 'blue', '🚀'], ['未着手!', 'red', '']]);
  assert.deepEqual(options(multi), [{ id: red, label: '赤', icon: '🔥' }]);
  const after = s.getRow({ id: row.id });
  assert.ok(!(single in after.cells) && after.cells[multi].join() === red && after.version > row.version);
  assert.equal(s.getRow({ id: other.id }).cells[single], todo);
  assert.deepEqual(db.views[0].settings.filters, [{ propertyId: single, op: 'not_empty' }]);
  t.ok('選択肢の追加・名前・色・アイコン・並び・削除を 1 回で保存し、消した選択肢は行から外れ（複数選択はその選択肢だけ）、それを値にした絞り込みも外れる', true);

  // アイコンは空文字・null・省略で外せ、長すぎる文字列や文字列以外は INVALID
  assert.throws(() => s.saveDatabase({ id: db.id, ifRevision: db.revision, views: db.views,
    properties: db.properties.map(p => p.id === single ? { ...p, options: [{ id: fresh, label: '進行中', icon: 'a'.repeat(33) }, { id: todo, label: '未着手!' }] } : p) }), code('INVALID'));
  assert.throws(() => s.saveDatabase({ id: db.id, ifRevision: db.revision, views: db.views,
    properties: db.properties.map(p => p.id === single ? { ...p, options: [{ id: fresh, label: '進行中', icon: 123 }, { id: todo, label: '未着手!' }] } : p) }), code('INVALID'));
  db = s.saveDatabase({ id: db.id, ifRevision: db.revision, views: db.views, properties: db.properties.map(p =>
    p.id === single ? { ...p, options: [{ id: fresh, label: '進行中', color: 'blue', icon: '' }, { id: todo, label: '未着手!', color: 'red', icon: null }] } : p) });
  assert.deepEqual(options(single), [{ id: fresh, label: '進行中', color: 'blue' }, { id: todo, label: '未着手!', color: 'red' }]);
  t.ok('選択肢のアイコンは空で外せ、長すぎる値や文字列以外は INVALID', true);

  const cleared = s.updateRow({ id: other.id, ifVersion: s.getRow({ id: other.id }).version, cells: { [single]: null } });
  const emptied = s.updateRow({ id: row.id, ifVersion: after.version, cells: { [multi]: [], [when]: null } });
  assert.ok(!(single in cleared.cells) && !(multi in emptied.cells) && !(when in emptied.cells));
  t.ok('選択・日付は null で空に戻り、複数選択は全部外すと（[] でも）空のセルになる（Plus と同じ）', true);

  const titles = ['第10章', 'か', '第2章', 'あ', '第1章'];
  for (const title of titles) s.createRow({ databaseId: db.id, title: '', cells: { [name]: title } });
  db = s.saveDatabase({ id: db.id, ifRevision: db.revision, properties: db.properties,
    views: [{ ...db.views[0], settings: { filters: [{ propertyId: name, op: 'not_empty' }], sorts: [{ propertyId: name, direction: 'asc' }] } }] });
  assert.deepEqual(values(s, db).map(r => r.values[name].value), ['あ', 'か', '第1章', '第2章', '第10章']);
  t.ok('文字の並べ替えは日本語の自然な順（数字は数の大きさで並ぶ。Plus の plus.natural_ja と同じ）', true);
}

function subItemTests(t, s) {
  const status = uuid(), parent = uuid(), table = uuid(), board = uuid();
  const [todo, done] = [uuid(), uuid()];
  const created = s.createDatabase({ title: 'サブアイテム', properties: [
    { id: status, name: '状態', kind: 'select', options: [{ id: todo, label: '未着手' }, { id: done, label: '完了', color: 'green' }] }] }).database;
  const withParent = s.saveDatabase({ id: created.id, ifRevision: created.revision,
    properties: [...created.properties, { id: parent, name: '親アイテム', kind: 'relation', databaseId: created.id, multiple: false }],
    views: [
      { id: table, name: '表', kind: 'table', settings: { columns: ['title', status], subItems: parent } },
      { id: board, name: 'ボード', kind: 'board', settings: { propertyId: status, groupBy: parent, subItems: parent } },
    ] });
  const epic = s.createRow({ databaseId: created.id, title: '親', cells: { [status]: todo } });
  const story = s.createRow({ databaseId: created.id, title: '子', cells: { [status]: done, [parent]: [epic.id] } });
  const shown = s.getView({ databaseId: created.id, viewId: table });
  assert.deepEqual(shown.rows.find(row => row.id === story.id).values[parent].value, [epic.id]);
  t.ok('サブアイテムの列は、ビューが列を隠していても行の値に入る（画面が親子を組む）', true);
  const lanes = s.getView({ databaseId: created.id, viewId: board });
  assert.deepEqual(lanes.groups.map(group => group.value).sort(), [done, todo].sort());
  assert.equal(lanes.relatedTitles[epic.id], '親');
  t.ok('ボードの列は列の設定（propertyId）で分け、groupBy の関係は横のまとまりとして行の値で返す', true);
  let merged = s.getDatabase({ id: created.id });
  merged = s.saveDatabase({ id: created.id, ifRevision: merged.revision, properties: merged.properties,
    views: merged.views.map(view => view.id === board ? { ...view, settings: { propertyId: status, filters: [], sorts: [] } } : view) });
  assert.equal(merged.views.find(view => view.id === board).settings.groupBy, parent);
  assert.equal(merged.views.find(view => view.id === board).settings.subItems, parent);
  const unset = s.saveDatabase({ id: created.id, ifRevision: merged.revision, properties: merged.properties,
    views: merged.views.map(view => view.id === board ? { ...view, settings: { ...view.settings, groupBy: null, subItems: null } } : view) });
  assert.equal(Object.hasOwn(unset.views.find(view => view.id === board).settings, 'groupBy'), false);
  assert.equal(Object.hasOwn(unset.views.find(view => view.id === board).settings, 'subItems'), false);
  t.ok('古い画面が送らなかった groupBy・subItems は残り、null では外せる', true);
  const other = s.createDatabase({ title: '別の表', properties: [] }).database;
  const foreign = uuid();
  const later = s.getDatabase({ id: withParent.id });
  assert.throws(() => s.saveDatabase({ id: later.id, ifRevision: later.revision,
    properties: [...later.properties, { id: foreign, name: '別', kind: 'relation', databaseId: other.id, multiple: false }],
    views: [{ ...later.views[0], settings: { ...later.views[0].settings, subItems: foreign } }, later.views[1]] }), code('INVALID'));
  t.ok('サブアイテムには、同じデータベースを指す関係の列だけを選べる', true);
  assert.throws(() => s.saveDatabase({ id: later.id, ifRevision: later.revision, properties: later.properties, views: [] }), code('INVALID'));
  assert.throws(() => s.saveDatabase({ id: later.id, ifRevision: later.revision,
    properties: later.properties.filter(property => property.id !== parent), views: later.views }), /Unknown property/);
  t.ok('ビューを全部は消せず、サブアイテムに使っている列は設定を外さずには消せない', true);
}

function attachmentPublicationTests(t, s, { dir, restoreDir, pageId, previousId }) {
  const files = path.join(dir, 'workspace-attachments');
  const input = { id: uuid(), pageId, name: 'pending.bin', bytes: 'AgME' };
  const rename = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (path.dirname(from) === files) throw new Error('attachment publication interrupted');
    return rename(from, to);
  };
  try {
    assert.throws(() => s.addAttachment(input), /attachment publication interrupted/);
  } finally {
    fs.renameSync = rename;
  }
  assert.ok(!s.getPage({ id: pageId }).attachments.some(({ id }) => id === input.id));
  assert.throws(() => s.getAttachment({ id: input.id }), code('NOT_FOUND'));
  assert.ok(fs.readdirSync(files).every((name) => !name.endsWith('.tmp')));

  let backup;
  fs.renameSync = (from, to) => {
    rename(from, to);
    if (path.dirname(from) !== files) return;
    // 実体を保存してから目録を確定するまでの間に、別プロセスで控えを取る。
    backup = spawnSync(process.execPath, [fileURLToPath(new URL('../../scripts/copy-data-dir.mjs', import.meta.url)),
      restoreDir, '--source', dir, '--light'], { encoding: 'utf8' });
  };
  let published;
  try {
    published = s.addAttachment(input);
  } finally {
    fs.renameSync = rename;
  }
  assert.equal(s.getAttachment({ id: input.id }).bytes, input.bytes);
  assert.equal(backup?.status, 0, backup?.stderr);
  const restored = openWorkspaceData(restoreDir);
  try {
    assert.equal(restored.getAttachment({ id: previousId }).bytes, 'AAE=');
    assert.throws(() => restored.getAttachment({ id: input.id }), code('NOT_FOUND'));
    assert.equal(fs.existsSync(path.join(restoreDir, 'workspace-attachments', published.digest)), false);
  } finally {
    restored.close();
  }
  t.ok('添付は実体を保存してから目録に載せ、更新中の控えには確定済みの添付だけが入る', true);
}

export default async function (t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-data-'));
  const dir = path.join(root, 'original'), copyDir = path.join(root, 'copy'), restoreDir = path.join(root, 'restore');
  fs.mkdirSync(dir);
  fs.mkdirSync(copyDir);
  let s = openWorkspaceData(dir, { clock: () => new Date('2026-11-30T00:00:00Z') });
  const copy = openWorkspaceData(copyDir);
  try {
    const page = pageTests(t, s);
    const fixture = databaseTests(t, s, page);
    const attachmentId = transferTests(t, s, copy, fixture);
    databaseViewEditingTests(t, s, page);
    optionTests(t, s);
    subItemTests(t, s);
    fs.mkdirSync(path.join(root, 'trash'));
    trashTests(t, path.join(root, 'trash'));
    fs.mkdirSync(path.join(root, 'property-trash'));
    propertyTrashTests(t, path.join(root, 'property-trash'));
    fs.mkdirSync(path.join(root, 'links'));
    childLinkTests(t, path.join(root, 'links'));
    fs.mkdirSync(path.join(root, 'kinds'));
    newKindTests(t, path.join(root, 'kinds'));
    await syncTests(t, s);
    s.close();
    s = openWorkspaceData(dir);
    assert.equal(s.getPage({ id: page.id }).title, page.title);
    const backup = spawnSync(process.execPath, [fileURLToPath(new URL('../../scripts/copy-data-dir.mjs', import.meta.url)),
      restoreDir, '--source', dir, '--light'], { encoding: 'utf8' });
    assert.equal(backup.status, 0, backup.stderr);
    const restored = openWorkspaceData(restoreDir);
    try { assert.equal(restored.getAttachment({ id: attachmentId }).bytes, 'AAE='); }
    finally { restored.close(); }
    t.ok('データの置き場を開き直し、既存の控え作成コマンドで本文・添付を復元できる', true);
    attachmentPublicationTests(t, s, { dir, restoreDir: path.join(root, 'overlap'), pageId: page.id, previousId: attachmentId });
    await httpTests(t, dir);
  } finally {
    s.close();
    copy.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}
