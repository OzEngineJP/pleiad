import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registry } from '../../core/ops/index.mjs';
import { createWorkspaceOperations } from '../../core/plus/workspace.mjs';
import { PlusError } from '../../core/plus/client.mjs';
import { applyPageEdits, pageBlocks } from '../../core/plus/workspace-operations.mjs';
import { blocksOf, createPageDocument, insertBlock, moveBlock, validateNode } from '../../core/workspace-data/document.mjs';
import { openWorkspaceStore } from '../../core/workspace-data/index.mjs';
import { parseMarkdown, writeMarkdown } from '../../core/workspace-data/markdown.mjs';

export const name = 'workspace-agent-pages';
export const title = 'AI がページを作る: 読むときと書くときのブロックの番号・断る理由の場所・注意書きと折りたたみ・子ページ・リンク・ファイルの添付';

const paragraph = (blockId, text) => ({ type: 'paragraph', attrs: { blockId }, content: [{ type: 'text', text }] });
const ids = blocks => blocks.map(block => block.attrs?.blockId);
const thrown = fn => { try { fn(); } catch (error) { return error; } return null; };

function markdownTests(t) {
  const source = [
    '> [!NOTE]', '> 注意の本文', '> - 項目', '',
    '<details>', '<summary>開く **太字**</summary>', '', '中の段落', '',
    '```html', '</details>', '```', '',
    '<details><summary>入れ子</summary>', '内側', '</details>', '',
    '</details>', '',
    '> 普通の引用', '',
    '<details>', '<summary>空</summary>', '</details>',
  ].join('\n');
  const blocks = parseMarkdown(source);
  t.ok('「> [!NOTE]」は注意書き、<details> は折りたたみ（題が先頭、入れ子・コードの中の </details> はそのまま）になる',
    JSON.stringify(blocks.map(block => block.type)) === '["pageCallout","pageToggle","blockquote","pageToggle"]'
    && blocks[0].content.map(block => block.type).join() === 'paragraph,bulletList'
    && blocks[1].content.map(block => block.type).join() === 'toggleTitle,paragraph,codeBlock,pageToggle'
    && blocks[1].content[2].content[0].text === '</details>' && blocks[1].content[2].attrs.language === 'html'
    && blocks[3].content.length === 2 && blocks[3].content[1].type === 'paragraph');
  t.ok('作った注意書き・折りたたみは本文のブロックの決まり（validateNode）を満たす', blocks.every(block => !thrown(() => validateNode(block))));
  t.ok('書き出した Markdown を読み直すと同じブロックになる（注意書き・折りたたみが読むときにも残る）',
    JSON.stringify(parseMarkdown(writeMarkdown(blocks))) === JSON.stringify(blocks)
    && writeMarkdown(blocks).includes('> [!NOTE]') && writeMarkdown(blocks).includes('<details>'));
  const unclosed = parseMarkdown('<details>\n<summary>閉じない</summary>\n\n本文');
  t.ok('閉じない <details> は折りたたみにしない（中身を落とさない）',
    !unclosed.some(block => block.type === 'pageToggle') && writeMarkdown(unclosed).includes('本文'));
  const titles = new Map([['page-1', '今の題'], ['db-1', 'タスク'], ['file-1', 'report.pdf']]);
  const read = writeMarkdown([
    { type: 'childPage', attrs: { blockId: 'a', pageId: 'page-1' } },
    { type: 'databaseView', attrs: { blockId: 'b', databaseId: 'db-1', viewId: 'view-1' } },
    { type: 'file', attrs: { blockId: 'c', attachmentId: 'file-1' } },
  ], { titleOf: id => titles.get(id) });
  t.ok('読むとき、子ページ・データベースのビュー・ファイルは今の名前で出る（「表示できない項目」や ID だけにしない）',
    read.includes('[今の題](') && read.includes('[タスク](pleiad-database:db-1/view-1)') && read.includes('[report.pdf]('));
}

function blockIndexTests(t) {
  // Plus は本文の外にあるデータベースのビューを、読み手に先頭（position 0）へ差し込んで見せる
  const names = new Map(['view', 'a', 'b', 'n', 'x', 'y'].map(label => [label, randomUUID()]));
  const id = label => names.get(label);
  const labels = blocks => ids(blocks).map(blockId => [...names].find(([, value]) => value === blockId)?.[0] ?? blockId);
  const views = [{ blockId: id('view'), databaseId: randomUUID(), viewId: randomUUID(), position: 0, inline: true }];
  const make = () => {
    const doc = createPageDocument();
    insertBlock(doc, paragraph(id('a'), '一'));
    insertBlock(doc, paragraph(id('b'), '二'));
    return doc;
  };
  const doc = make();
  t.ok('読み手の並びはビューが先頭', labels(pageBlocks(doc, views)).join() === 'view,a,b');
  applyPageEdits(doc, [{ type: 'insert', at: 1, block: paragraph(id('n'), '間') }], { databaseViews: views });
  t.ok('読んだ番号（ビューを含む）で入れると、読み手が見ていた位置に入る', labels(pageBlocks(doc, views)).join() === 'view,n,a,b'
    && labels(blocksOf(doc)).join() === 'view,n,a,b', labels(pageBlocks(doc, views)).join());
  const moved = make();
  applyPageEdits(moved, [{ type: 'move', blockId: id('view'), at: 2 }], { databaseViews: views });
  t.ok('ページの中のデータベースのビューを、ほかのブロックと同じに動かせる', labels(pageBlocks(moved, views)).join() === 'a,b,view');

  const refused = thrown(() => applyPageEdits(make(), [{ type: 'insert', at: 0, block: paragraph(id('x'), 'ok') },
    { type: 'insert', at: 9, block: paragraph(id('y'), 'ng') }]));
  t.ok('断るときは、何番目の編集のどこが悪いか（edits[1]・入れられる番号）を言う',
    /^edits\[1\]: Invalid position 9: the page has 3 blocks \(use 0-3\)/.test(refused?.message ?? ''), refused?.message);
  const missing = thrown(() => moveBlock(make(), 'nothing', 0));
  t.ok('無いブロックを指したら、その ID を言う', /Block does not exist: nothing/.test(missing?.message ?? ''), missing?.message);
  const nested = thrown(() => validateNode({ type: 'pageToggle', content: [{ type: 'toggleTitle', content: [] },
    { type: 'paragraph', content: [{ type: 'unknownInline' }] }] }));
  t.ok('入れ子の中の悪い所は content[i] の道筋で言う', /content\[1\]/.test(nested?.message ?? ''), nested?.message);
}

/** An AI workspace call that needs approval: shows the card, then proceeds as the person approving it */
async function approved(actor, op, input, deps) {
  let card;
  const pending = await registry.invoke(actor, op, input, { ...deps, approve: async request => {
    card = request;
    return { pending: true, requestId: 'approval' };
  } });
  if (!pending.pending) return pending;
  return card.proceed();
}

async function agentTests(t, root) {
  const dir = path.join(root, 'pages');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dir);
  fs.mkdirSync(dataDir);
  const picture = path.join(root, 'picture.png');
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  fs.writeFileSync(picture, bytes);
  const secret = path.join(dataDir, 'secret.txt');
  fs.writeFileSync(secret, 'secret');
  const session = {
    status: async () => ({ signedIn: false }),
    client: { async request() { throw new PlusError({ status: 401, code: 'unauthenticated' }); } },
  };
  const workspace = createWorkspaceOperations({ session, placeStatus: () => ({ current: { kind: 'this-pc' } }), workspaceOf: async () => 'personal', local: () => openWorkspaceStore(dir),
    fileAccess: () => ({ dataDir }) });
  const deps = { workspace, modeOf: async () => ({ scope: 'workspace', autonomy: 'ask' }) };
  const actor = { by: 'agent', via: 'mcp', sessionId: 'own' };
  const edit = action => approved(actor, 'workspace.edit', { action }, deps);
  const get = async action => (await registry.invoke(actor, 'workspace.get', { action }, deps)).result;

  const parent = (await edit({ operation: 'createPage', title: '親', requestId: randomUUID() })).result;
  t.ok('作ったページには、画面で開くリンクが付く', parent?.link === '#pleiad/pages/' + parent?.id);
  const revision = async pageId => (await get({ operation: 'getPage', id: pageId })).revision;
  assert.equal((await edit({ operation: 'editBlocks', id: parent.id, ifRevision: await revision(parent.id),
    edits: [{ type: 'insert', block: paragraph(randomUUID(), '前書き') }] })).ok, true);

  const childId = randomUUID();
  const childRequest = randomUUID();
  const child = (await edit({ operation: 'createPage', id: childId, parentId: parent.id, title: '子', requestId: childRequest })).result;
  let blocks = (await get({ operation: 'getPage', id: parent.id })).blocks;
  t.ok('親を指して作ったページは、画面と同じに親の本文の末尾へ子ページのブロックとして入る',
    child?.id === childId && blocks.length === 2 && blocks[1].type === 'childPage' && blocks[1].attrs.pageId === childId
    && !Object.hasOwn(blocks[1].attrs, 'title'));
  await edit({ operation: 'createPage', id: childId, parentId: parent.id, title: '子', requestId: childRequest });
  const top = (await edit({ operation: 'createPage', parentId: parent.id, title: '先頭', blockAt: 0, requestId: randomUUID() })).result;
  const read = await get({ operation: 'getPage', id: parent.id });
  blocks = read.blocks;
  t.ok('同じ requestId で作り直しても子ページのブロックは 1 つ、blockAt を渡すとその位置に入る',
    blocks.filter(block => block.attrs?.pageId === childId).length === 1 && blocks[0].attrs.pageId === top?.id);
  t.ok('getPage にもリンクが付く', read.link === '#pleiad/pages/' + parent.id);

  const childPage = await get({ operation: 'getPage', id: childId });
  await edit({ operation: 'updatePage', id: childId, title: '改めた題', ifRevision: childPage.revision });
  const before = await registry.invoke(actor, 'workspace.readPage', { pageId: parent.id }, deps);
  t.ok('readPage の子ページは、今の題で出る', before.ok && before.result.markdown.includes('[改めた題]('), before.result?.markdown);

  const written = await approved(actor, 'workspace.writePage', { pageId: parent.id, baseVersion: before.result.version, requestId: randomUUID(),
    change: { kind: 'appendMarkdown', markdown: '> [!NOTE]\n> 気をつける\n\n<details>\n<summary>詳しく</summary>\n\n中身\n\n</details>' } }, deps);
  const after = await registry.invoke(actor, 'workspace.readPage', { pageId: parent.id }, deps);
  t.ok('appendMarkdown で注意書きと折りたたみを書け、読み直すと同じ書き方で出る', written.ok
    && after.result.markdown.includes('> [!NOTE]\n> 気をつける') && after.result.markdown.includes('<summary>詳しく</summary>')
    && (await get({ operation: 'getPage', id: parent.id })).blocks.some(block => block.type === 'pageToggle'), written.error ?? after.result?.markdown);
  const image = await approved(actor, 'workspace.writePage', { pageId: parent.id, baseVersion: after.result.version, requestId: randomUUID(),
    change: { kind: 'appendMarkdown', markdown: '段落\n\n![図](https://example.com/a.png)' } }, deps);
  t.ok('書けないブロックを断るときは、何番目のブロックか（blocks[1] (image)）を言う',
    image.code === 'INVALID' && /blocks\[1\] \(image\)/.test(image.error?.message ?? image.message ?? JSON.stringify(image)), JSON.stringify(image));

  const badEdit = await edit({ operation: 'editBlocks', id: parent.id, ifRevision: await revision(parent.id), edits: [{ type: 'insert', at: 0, block: paragraph(randomUUID(), 'ok') },
    { type: 'insert', at: 99, block: paragraph(randomUUID(), 'ng') }] });
  t.ok('editBlocks で断るときは edits[i] と入れられる番号を言い、ほかの編集も入れない',
    !badEdit.ok && /edits\[1\]: Invalid position 99/.test(JSON.stringify(badEdit))
    && !(await get({ operation: 'getPage', id: parent.id })).blocks.some(block => block.content?.[0]?.text === 'ok'), JSON.stringify(badEdit));

  const database = await edit({ operation: 'createDatabase', parentId: parent.id, inline: true, blockAt: 1, title: '表', requestId: randomUUID() });
  blocks = (await get({ operation: 'getPage', id: parent.id })).blocks;
  t.ok('ページの中のデータベースは blockAt の位置に置ける', database.ok && blocks[1].type === 'databaseView'
    && blocks[1].attrs.databaseId === database.result.page.id && database.result.page.link === '#pleiad/pages/' + database.result.page.id,
  JSON.stringify(database.error ?? database.code));

  const attached = await edit({ operation: 'addAttachment', pageId: parent.id, path: picture, requestId: randomUUID() });
  const stored = attached.ok && await get({ operation: 'getAttachment', id: attached.result.id, pageId: parent.id });
  t.ok('addAttachment は、この PC のファイルの path を渡せる（名前と種類はファイルから）', attached.ok
    && stored?.bytes === bytes.toString('base64') && stored?.name === 'picture.png' && stored?.mediaType === 'image/png',
  JSON.stringify(attached.error ?? attached.code));
  const both = await edit({ operation: 'addAttachment', pageId: parent.id, path: picture, name: 'x.png', bytes: 'AAE=', requestId: randomUUID() });
  const neither = await edit({ operation: 'addAttachment', pageId: parent.id, name: 'x.png', requestId: randomUUID() });
  const guarded = await edit({ operation: 'addAttachment', pageId: parent.id, path: secret, requestId: randomUUID() });
  t.ok('bytes と path は片方だけ。データの置き場のファイルは画面と同じに読まない',
    both.code === 'INVALID' && neither.code === 'INVALID' && guarded.code === 'INVALID'
    && /path cannot be read/.test(JSON.stringify(guarded)), JSON.stringify([both.code, neither.code, guarded.code]));
}

export default async function (t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-agent-pages-'));
  // 組ごとに流す（1 つの組の例外で、ほかの組の判定を止めない）
  const groups = { markdownTests, blockIndexTests, agentTests: () => agentTests(t, root) };
  try {
    for (const [group, run] of Object.entries(groups)) {
      try { await run(t); } catch (error) { t.ok(group + ' が最後まで流れる', false, error?.stack ?? String(error)); }
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
