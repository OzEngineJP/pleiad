import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as Y from 'yjs';
import { createPlusClient, PlusError } from '../../core/plus/client.mjs';
import { createPageDocument, resolveRange, snapshotOf } from '../../core/workspace-data/document.mjs';
import { openWorkspaceData } from '../../core/workspace-data/index.mjs';
import { installFakePlusWorkspace } from '../lib/fake-plus-workspace.mjs';
import { startPlusHost } from '../lib/plus-host.mjs';

export const name = 'plus-workspace-pages';
export const title = 'デスクトップ版のページ・データベース: ホストの中継で Plus を読み書きする';

const paragraph = text => ({ type: 'paragraph', content: [{ type: 'text', text }] });

async function clientErrorTests(t) {
  let authFailures = 0;
  const reply = (status, body) => async () => ({ ok: false, status, headers: new Headers(), json: async () => body });
  const client = fetchFn => createPlusClient({ config: { apiBase: 'http://plus.invalid' }, getIdToken: async () => 'id-token',
    fetchFn, onAuthFailure: () => { authFailures += 1; } });
  const body = { version: 1, code: 'QUOTA_EXCEEDED', quota: { kind: 'pages', limit: 10 } };
  const quota = await client(reply(413, body)).request('POST', '/v1/workspace-data/createPage', { body: {} }).catch(error => error);
  t.ok('ページ・DB の誤りは最上位の code と本文（quota）を PlusError に残す',
    quota instanceof PlusError && quota.code === 'QUOTA_EXCEEDED' && quota.status === 413 && quota.body.quota.limit === 10);
  const ticket = await client(reply(401, { version: 1, code: 'TICKET_EXPIRED' })).request('POST', '/v1/workspace-page-sync/exchange', { body: {} })
    .catch(error => error);
  t.ok('ページ同期のチケット切れの 401 は、ログイン切れ（もう一度ログイン）に数えない',
    ticket.code === 'TICKET_EXPIRED' && authFailures === 0);
  const plain = await client(reply(401, null)).request('GET', '/v1/tenants').catch(error => error);
  t.ok('本文の無い 401 は今までどおり unauthenticated（取り直して、なお 401 ならログイン切れ）',
    plain.code === 'unauthenticated' && authFailures === 1);
}

export default async function (t) {
  await clientErrorTests(t);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plus-workspace-pages-'));
  const dataDir = path.join(root, 'host');
  const server = await startPlusHost({ dataDir, env: { AGENT_HOST_BACKENDS: 'fake', AGENT_HOST_LOCALE: '' } });
  const fake = installFakePlusWorkspace(server.plus, { dir: path.join(root, 'plus') });
  const base = `http://127.0.0.1:${server.port}`;
  const call = async (operation, input = {}, { cookie = true } = {}) => {
    const response = await fetch(`${base}/workspace-data/${operation}`, { method: 'POST',
      headers: { 'content-type': 'application/json', ...(cookie && { cookie: 'agent_host_token=' + server.token }) },
      body: JSON.stringify(input) });
    return { status: response.status, body: await response.json() };
  };
  const ok = async (operation, input) => {
    const { status, body } = await call(operation, input);
    assert.equal(status, 200, operation + ': ' + JSON.stringify(body));
    return body;
  };
  const plusPage = id => fake.withStore(store => store.getPage({ id }));
  const sent = operation => fake.state.operations.filter(item => item.operation === operation);
  try {
    t.ok('ログインしていないホストの要求（Cookie なし）は 401', (await call('listPages', {}, { cookie: false })).status === 401);
    assert.deepEqual(await ok('listPages', { all: true }), []);

    // 作る: 画面が決めた id と requestId のまま Plus に届き、ホストの Plus ログインの券と個人の範囲が付く
    const id = randomUUID(), requestId = randomUUID();
    const page = await ok('createPage', { id, parentId: null, requestId, title: '' });
    const created = sent('createPage')[0];
    t.ok('デスクトップからのページの作成が Plus に届く（id・requestId・個人の範囲・ホストの券）',
      page.id === id && plusPage(id).title === '' && created.body.id === id && created.body.requestId === requestId
      && created.body.scope.tenantId === fake.state.tenantId && created.body.scope.workspaceId === fake.state.workspaceId
      && /^Bearer /.test(created.authorization));
    assert.equal((await ok('createPage', { id, parentId: null, requestId, title: '' })).id, id);
    t.ok('同じ requestId の作り直しは同じページを返す（二重にならない）', fake.withStore(store => store.listPages({ all: true }).length) === 1);

    // 子のページと本文の編集（Yjs のページ同期で書く）
    const childId = randomUUID();
    const child = await ok('createPage', { id: childId, parentId: id, requestId: randomUUID(), title: '' });
    assert.equal(child.parentId, id);
    const listed = await ok('listPages', { all: true });
    t.ok('一覧（読み）は Plus のページを返す', listed.map(item => item.id).sort().join() === [id, childId].sort().join());
    const before = await ok('getPage', { id, includeEmptyText: true });
    const block = { type: 'paragraph', attrs: { blockId: randomUUID() }, content: [{ type: 'text', text: '本文' }] };
    const edited = await ok('editBlocks', { id, ifRevision: before.revision, edits: [{ type: 'insert', at: 0, block }] });
    const doc = await ok('getPage', { id, includeEmptyText: true });
    t.ok('本文の編集が Plus に届き、読み直すと同じ本文が返る',
      edited.page.id === id && plusPage(id).blocks.some(item => item.attrs?.blockId === block.attrs.blockId)
      && doc.blocks.some(item => item.attrs?.blockId === block.attrs.blockId));
    assert.ok(sent('sync.authorize').length >= 2 && sent('sync.exchange').some(item => item.body.update));
    const stale = await call('editBlocks', { id, ifRevision: before.revision - 1, edits: [{ type: 'insert', at: 0, block: paragraph('x') }] });
    t.ok('古い版への編集は 409 CONFLICT（画面の「変わっていた」の扱いと同じ）', stale.status === 409 && stale.body.code === 'CONFLICT');
    // blockId の無い古いブロックを Plus 側に置いておく（読み手は legacy-<番号> と呼ぶ）
    const seeded = createPageDocument();
    const element = new Y.XmlElement('paragraph');
    seeded.getXmlFragment('default').insert(0, [element]);
    const text = new Y.XmlText();
    element.insert(0, [text]);
    text.insert(0, '番号つき');
    fake.withStore(store => store.exchange({ id: childId, generation: store.getPage({ id: childId }).generation,
      update: Buffer.from(snapshotOf(seeded)).toString('base64') }));
    const legacyDoc = await ok('getPage', { id: childId, includeEmptyText: true });
    assert.equal(legacyDoc.blocks[0].attrs.blockId, 'legacy-0');
    await ok('editBlocks', { id: childId, ifRevision: legacyDoc.revision, edits: [{ type: 'delete', blockId: 'legacy-0' }] });
    t.ok('blockId の無いブロック（legacy-N）も、番号で指して消せる', plusPage(childId).blocks.length === 0);

    // 名前・移動・削除と元に戻す
    const renamed = await ok('updatePage', { id: childId, title: '子', ifRevision: plusPage(childId).revision });
    assert.equal(renamed.title, '子');
    const moved = await ok('updatePage', { id: childId, parentId: null, position: 0, ifRevision: renamed.revision });
    t.ok('名前の変更と移動が Plus に届く', plusPage(childId).title === '子' && moved.parentId === null && plusPage(childId).parentId === null);
    const deletion = await ok('deletePage', { id: childId, ifRevision: moved.revision });
    t.ok('削除が Plus に届く（deletionId・pageIds つき）',
      typeof deletion.deletionId === 'string' && deletion.pageIds.includes(childId)
      && !fake.withStore(store => store.listPages({ all: true })).some(item => item.id === childId));
    const restored = await ok('restorePage', { deletionId: deletion.deletionId });
    t.ok('元に戻す（restorePage）で Plus のページが戻る', restored.pageIds.includes(childId) && restored.page.id === childId && plusPage(childId).title === '子');

    // データベース: 名前を聞かずに作り、行を足す
    const databaseId = randomUUID();
    const created2 = await ok('createDatabase', { id: databaseId, parentId: null, requestId: randomUUID(), title: '', inline: false,
      views: [{ id: randomUUID(), name: '表', kind: 'table' }] });
    t.ok('データベースの作成が Plus に届き、{page} の形で返る', created2.page.id === databaseId && created2.page.kind === 'database'
      && sent('createDatabase')[0].body.initialView === 'table');
    const row = await ok('createRow', { databaseId, title: '', requestId: randomUUID() });
    t.ok('DB の行の追加が Plus に届く', fake.withStore(store => store.getRow({ id: row.id }).databaseId) === databaseId);
    const updated = await ok('updateRow', { id: row.id, ifVersion: row.version, title: '一行目', requestId: randomUUID() });
    t.ok('行の更新は databaseId を補って Plus に届く', sent('updateRow')[0].body.databaseId === databaseId
      && plusPage(row.id).title === '一行目' && updated.id === row.id);

    // 行の順: Plus の createRow は末尾に足すだけなので、「この行の前に」は足したあとに beforeId で動かす
    const positionOf = id => fake.withStore(store => store.getRow({ id }).position);
    const second = await ok('createRow', { databaseId, title: '二', requestId: randomUUID() });
    const beforeRequest = randomUUID();
    const inserted = await ok('createRow', { databaseId, title: '先頭', beforeRowId: row.id, requestId: beforeRequest });
    const move = sent('updateRow').find(item => item.body.id === inserted.id);
    t.ok('「この行の前に」足した行は beforeId で動き、画面へ動かしたあとの版を返す',
      move?.body.beforeId === row.id && move.body.ifVersion === 1 && positionOf(inserted.id) < positionOf(row.id)
      && positionOf(row.id) < positionOf(second.id) && inserted.version === 2);
    const again = await ok('createRow', { databaseId, title: '先頭', beforeRowId: row.id, requestId: beforeRequest });
    t.ok('同じ要求の再送は、行を二重にも、動かす要求を別物にもしない',
      again.id === inserted.id && sent('createRow').filter(item => item.body.requestId === beforeRequest).length === 2
      && new Set(sent('updateRow').filter(item => item.body.id === inserted.id).map(item => item.body.requestId)).size === 1);
    const rowVersion = fake.withStore(store => store.getRow({ id: row.id }).version);
    await ok('updateRow', { id: row.id, ifVersion: rowVersion, beforeRowId: second.id, requestId: randomUUID() });
    t.ok('行の並べ替え（beforeRowId）は updateRow の beforeId で届く',
      sent('updateRow').some(item => item.body.id === row.id && item.body.beforeId === second.id)
      && positionOf(row.id) < positionOf(second.id));

    // データベースの定義の保存: 画面は定義まるごとを送る。中継は今の定義との差を、Plus の addProperty / changeProperty / saveView に分ける
    const definitionOf = () => fake.withStore(store => store.getDatabase({ id: databaseId }));
    const definitionWrites = ['addProperty', 'changeProperty', 'saveView'];
    const writesSince = start => fake.state.operations.slice(start).filter(item => definitionWrites.includes(item.operation));
    const marker = () => fake.state.operations.length;
    const first = await ok('getDatabase', { id: databaseId });
    const textId = randomUUID(), statusId = randomUUID(), boardId = randomUUID();
    const labels = ['未着手', '完了'];
    const mark = marker();
    const saved = await ok('saveDatabase', { id: databaseId, ifRevision: first.revision,
      properties: [...first.properties, { id: textId, name: '担当', kind: 'text' },
        { id: statusId, name: '状態', kind: 'select', options: labels.map(label => ({ id: randomUUID(), label })) }],
      views: [...first.views, { id: boardId, name: 'ボード', kind: 'board',
        settings: { filters: [], sorts: [{ propertyId: textId, direction: 'asc' }], propertyId: statusId, columns: [textId, statusId] } }] });
    const afterAdd = definitionOf();
    const addedText = afterAdd.properties.find(property => property.name === '担当');
    const addedStatus = afterAdd.properties.find(property => property.name === '状態');
    const addedBoard = afterAdd.views.find(view => view.name === 'ボード');
    t.ok('列と新しいビューの保存は、Plus の addProperty・saveView の順の個別の操作になる',
      writesSince(mark).map(item => item.operation).join() === 'addProperty,addProperty,saveView');
    t.ok('新しい列・ビューの id は Plus が決め、画面の id との対応 ids で返る',
      saved.ids[textId] === addedText.id && saved.ids[statusId] === addedStatus.id && saved.ids[boardId] === addedBoard.id
      && addedText.id !== textId && addedStatus.options.map(option => option.label).join() === labels.join());
    t.ok('ビューの設定の列の id（並び・表示する列・ボードの列）は、Plus が付けた id に直して送る',
      addedBoard.settings.propertyId === addedStatus.id && addedBoard.settings.sorts[0].propertyId === addedText.id
      && addedBoard.settings.columns.join() === [addedText.id, addedStatus.id].join());
    const [addText, addStatus, saveBoard] = writesSince(mark);
    t.ok('操作ごとに ifRevision は、前の操作のあとに読み直した revision（選択肢の数だけ余分に進む）',
      addText.body.ifRevision === first.revision && addStatus.body.ifRevision === first.revision + 1
      && saveBoard.body.ifRevision === first.revision + 1 + 1 + labels.length && saved.revision === saveBoard.body.ifRevision + 1
      && addStatus.body.options.join() === labels.join() && saveBoard.body.viewId === undefined);

    const current = await ok('getDatabase', { id: databaseId });
    const quiet = marker();
    const unchanged = await ok('saveDatabase', { id: databaseId, ifRevision: current.revision, properties: current.properties, views: current.views });
    t.ok('差が無い保存は Plus へ何も書かない（読み直した定義と ids = {} を返す）',
      !writesSince(quiet).length && unchanged.revision === current.revision && !Object.keys(unchanged.ids).length);
    const oldRevision = await call('saveDatabase', { id: databaseId, ifRevision: current.revision - 1,
      properties: [...current.properties, { id: randomUUID(), name: '古い', kind: 'text' }], views: current.views });
    t.ok('古い版（ifRevision が今の revision と違う）は 409 CONFLICT で、何も書かない',
      oldRevision.status === 409 && oldRevision.body.code === 'CONFLICT' && !writesSince(quiet).length);

    const renameMark = marker();
    const renamed2 = await ok('saveDatabase', { id: databaseId, ifRevision: current.revision, properties: current.properties,
      views: current.views.map(view => view.id === addedBoard.id ? { ...view, name: 'ボード2' } : view) });
    const [renameView] = writesSince(renameMark);
    t.ok('今あるビューの変更は、viewId つきの saveView 1 回だけ（ほかのビュー・列には触れない）',
      writesSince(renameMark).length === 1 && renameView.operation === 'saveView' && renameView.body.viewId === addedBoard.id
      && renameView.body.name === 'ボード2' && renamed2.ids[addedBoard.id] === addedBoard.id
      && definitionOf().views.find(view => view.id === addedBoard.id).name === 'ボード2');
    const kindMark = marker();
    const live = await ok('getDatabase', { id: databaseId });
    await ok('saveDatabase', { id: databaseId, ifRevision: live.revision, views: live.views,
      properties: live.properties.map(property => property.id === addedText.id ? { ...property, kind: 'number' } : property) });
    t.ok('列の種類の変更は changeProperty（中継は持つ。画面の入口は今のところ出さない）',
      writesSince(kindMark).length === 1 && writesSince(kindMark)[0].operation === 'changeProperty'
      && writesSince(kindMark)[0].body.propertyId === addedText.id && definitionOf().properties.find(property => property.id === addedText.id).kind === 'number');

    // Plus が持たない変更は、書く前に 501 UNSUPPORTED で断る（半分だけ保存された状態を残さない）
    const now = await ok('getDatabase', { id: databaseId });
    const refusal = async (label, patch) => {
      const start = marker();
      const result = await call('saveDatabase', { id: databaseId, ifRevision: now.revision, ...patch });
      t.ok('Plus が持たない変更は何も書かずに 501 UNSUPPORTED: ' + label,
        result.status === 501 && result.body.code === 'UNSUPPORTED' && !writesSince(start).length);
    };
    await refusal('列の削除', { properties: now.properties.slice(0, -1), views: now.views });
    await refusal('列の名前', { properties: now.properties.map((property, index) => index ? property : { ...property, name: '改名' }), views: now.views });
    await refusal('選択肢の編集', { views: now.views, properties: now.properties.map(property => property.kind === 'select'
      ? { ...property, options: [...property.options, { id: randomUUID(), label: '追加' }] } : property) });
    await refusal('列の並べ替え', { properties: [...now.properties].reverse(), views: now.views });
    await refusal('ビューの削除', { properties: now.properties, views: now.views.slice(0, -1) });
    await refusal('ビューの並べ替え', { properties: now.properties, views: [...now.views].reverse() });
    await refusal('列の幅', { properties: now.properties, views: now.views.map((view, index) => index ? view
      : { ...view, settings: { ...view.settings, columnWidths: { [now.properties[0].id]: 200 } } }) });
    await refusal('グループ分け', { properties: now.properties, views: now.views.map((view, index) => index ? view
      : { ...view, settings: { ...view.settings, groupBy: now.properties[0].id } }) });
    await refusal('先頭列の名前', { properties: now.properties, views: now.views.map((view, index) => index ? view
      : { ...view, settings: { ...view.settings, titleName: '題' } }) });
    await refusal('Plus が足せない種類の列（person）', { views: now.views, properties: [...now.properties, { id: randomUUID(), name: '人', kind: 'person' }] });
    const bad = async (label, patch) => {
      const start = marker();
      const result = await call('saveDatabase', { id: databaseId, ifRevision: now.revision, ...patch });
      t.ok('不正な定義は何も書かずに 400 INVALID: ' + label, result.status === 400 && result.body.code === 'INVALID' && !writesSince(start).length);
    };
    await bad('名前の無い列', { views: now.views, properties: [...now.properties, { id: randomUUID(), name: '  ', kind: 'text' }] });
    await bad('同じ選択肢の名前', { views: now.views, properties: [...now.properties, { id: randomUUID(), name: '重複', kind: 'select',
      options: [{ id: randomUUID(), label: 'あ' }, { id: randomUUID(), label: 'あ' }] }] });
    await bad('無い列を指す絞り込み', { properties: now.properties, views: now.views.map((view, index) => index ? view
      : { ...view, settings: { ...view.settings, filters: [{ propertyId: randomUUID(), op: 'empty' }] } }) });

    // 途中で止まった: すでに保存した分は残り、残りは保存されない。画面は 409 の知らせで読み直す
    const extraId = randomUUID(), laterView = randomUUID();
    const partMark = marker();
    fake.state.failOn = { operation: 'saveView', status: 503, body: { error: { code: 'unavailable', message: 'later' } } };
    const partial = await call('saveDatabase', { id: databaseId, ifRevision: now.revision, views: [...now.views,
      { id: laterView, name: '一覧', kind: 'list', settings: { filters: [], sorts: [] } }],
      properties: [...now.properties, { id: extraId, name: '補足', kind: 'text' }] });
    t.ok('途中で Plus が失敗すると 409 CONFLICT（保存済みの分は残り、画面は読み直す）。ビューは保存されない',
      partial.status === 409 && partial.body.code === 'CONFLICT' && writesSince(partMark).map(item => item.operation).join() === 'addProperty,saveView'
      && definitionOf().properties.some(property => property.name === '補足') && !definitionOf().views.some(view => view.name === '一覧'));
    const noneMark = marker();
    fake.state.failOn = { operation: 'addProperty', status: 503, body: { error: { code: 'unavailable', message: 'later' } } };
    const latest = await ok('getDatabase', { id: databaseId });
    const nothing = await call('saveDatabase', { id: databaseId, ifRevision: latest.revision, views: latest.views,
      properties: [...latest.properties, { id: randomUUID(), name: '失敗', kind: 'text' }] });
    t.ok('1 つも保存できなかった失敗は、そのままの誤り（503 UNAVAILABLE）を返す',
      nothing.status === 503 && nothing.body.code === 'UNAVAILABLE' && !definitionOf().properties.some(property => property.name === '失敗')
      && writesSince(noneMark).length === 1);
    fake.state.stage = 'read';
    const readOnly = await call('saveDatabase', { id: databaseId, ifRevision: (await ok('getDatabase', { id: databaseId })).revision,
      properties: [...definitionOf().properties, { id: randomUUID(), name: '読むだけ', kind: 'text' }], views: definitionOf().views });
    fake.state.stage = 'write';
    t.ok('書けない状態の Plus への定義の保存は 403 FORBIDDEN', readOnly.status === 403 && readOnly.body.code === 'FORBIDDEN');
    const capabilities = await ok('capabilities', {});
    t.ok('capabilities は、この版の Plus のページで出す入口の印を返す（列の種類・列の編集・幅・グループ分け・「含む」）',
      capabilities.propertyKinds.join() === 'text,number,boolean,select,multi_select,date' && capabilities.propertyEdit === false
      && capabilities.columnWidths === false && capabilities.groupBy === false && capabilities.filterContains.join() === 'text,multi_select'
      && capabilities.transfer === false);
    t.ok('capabilities の blocks は、Plus のページ形式が本文に持てるブロックだけ（画像・ファイル・Mermaid・表・リンクしたビューは含まない）',
      ['paragraph', 'heading', 'blockquote', 'horizontalRule', 'bulletList', 'orderedList', 'checklistItem', 'codeBlock', 'childPage', 'databaseView']
        .every(type => capabilities.blocks.includes(type))
      && !['image', 'file', 'mermaid', 'markdownTable', 'linked'].some(type => capabilities.blocks.includes(type)));
    const beforeImage = await ok('getPage', { id });
    const imageBlock = { type: 'image', attrs: { blockId: randomUUID(), attachmentId: randomUUID(), name: 'x.png', alt: 'x.png' }, content: [] };
    const withImage = await call('editBlocks', { id, ifRevision: beforeImage.revision, edits: [{ type: 'insert', at: 0, block: imageBlock }] });
    t.ok('Plus のページ形式が持てないブロック（画像）を本文に書くと 400 INVALID で断られ、本文は変わらない（画面は入口を出さない）',
      withImage.status === 400 && withImage.body.code === 'INVALID' && (await ok('getPage', { id })).revision === beforeImage.revision);

    // コメント: 選んだ文字への範囲つきコメントは、中継が同期した本文で相対位置を作って Plus に渡す。一覧は選択範囲と自分の名前をつける
    const commentBlock = block.attrs.blockId;
    const selection = { start: { blockId: commentBlock, leaf: 0, offset: 0 }, end: { blockId: commentBlock, leaf: 0, offset: 2 } };
    const commentRequest = randomUUID();
    const whole = await ok('addComment', { pageId: id, author: 'user@example.com', body: 'ページへ', requestId: randomUUID() });
    t.ok('範囲の無いコメントはそのまま Plus に届く（投稿者は Plus がログインから決める）',
      whole.range === null && whole.blockId === null && whole.author === 'user-1' && whole.parentId === null);
    const ranged = await ok('addComment', { pageId: id, author: 'user@example.com', body: '選んだ所へ', range: selection, requestId: commentRequest });
    const rangedSent = sent('addComment').find(item => item.body.requestId === commentRequest);
    const syncedDoc = createPageDocument(Buffer.from(fake.withStore(store => store.exchange({ id, generation: store.getPage({ id }).generation }).update), 'base64'));
    t.ok('選んだ文字へのコメントは、文書の相対位置（blockId と relative）にして Plus に届く（offset のままは送らない）',
      typeof rangedSent.body.range.start.relative === 'string' && rangedSent.body.range.start.offset === undefined
      && rangedSent.body.range.start.blockId === commentBlock && rangedSent.body.blockId === commentBlock
      && ranged.blockId === commentBlock && ranged.range.end.blockId === commentBlock);
    t.ok('Plus が受けた相対位置は、本文の今の文字（0〜2 文字目）を指す',
      JSON.stringify(resolveRange(syncedDoc, ranged.range)) === JSON.stringify({ start: { blockId: commentBlock, leaf: 0, offset: 0 },
        end: { blockId: commentBlock, leaf: 0, offset: 2 } }));
    syncedDoc.destroy();
    const sameRequest = await ok('addComment', { pageId: id, author: 'user@example.com', body: '選んだ所へ', range: selection, requestId: commentRequest });
    t.ok('同じ requestId の再送は、同じコメントを返す（二重にならない）',
      sameRequest.id === ranged.id && fake.state.comments.filter(comment => comment.range).length === 1);
    const reply = await ok('addComment', { pageId: id, author: 'user@example.com', body: '返信', threadId: ranged.id, requestId: randomUUID(),
      range: selection, blockId: commentBlock });
    const replySent = sent('addComment').at(-1);
    t.ok('返信は threadId で Plus に届く（画面が付けてくる range・blockId は外す。Plus は返信のそれを断る）',
      reply.parentId === ranged.id && reply.blockId === commentBlock && reply.range === null
      && replySent.body.threadId === ranged.id && !('range' in replySent.body) && !('blockId' in replySent.body));
    const outOfRange = await call('addComment', { pageId: id, author: 'user@example.com', body: '外', requestId: randomUUID(),
      range: { start: { blockId: commentBlock, leaf: 0, offset: 0 }, end: { blockId: commentBlock, leaf: 0, offset: 99 } } });
    t.ok('本文の外を指す範囲は 400 INVALID（Plus へは届かない）',
      outOfRange.status === 400 && outOfRange.body.code === 'INVALID' && fake.state.comments.length === 3);
    const noBlock = await call('addComment', { pageId: id, author: 'user@example.com', body: '無い', requestId: randomUUID(),
      range: { start: { blockId: randomUUID(), offset: 0 }, end: { blockId: randomUUID(), offset: 1 } } });
    t.ok('無いブロックを指す範囲は 404 NOT_FOUND', noBlock.status === 404 && noBlock.body.code === 'NOT_FOUND');
    const comments = await ok('listComments', { pageId: id });
    const rangedRow = comments.find(comment => comment.id === ranged.id);
    t.ok('コメント一覧は、範囲を今の本文の位置（selection）にして返し、自分の uid は自分のメールアドレスにする',
      comments.length === 3 && JSON.stringify(rangedRow.selection) === JSON.stringify(selection) && comments.every(comment => comment.author === 'user-1@example.com')
      && comments.find(comment => comment.id === whole.id).selection === null && comments.find(comment => comment.id === reply.id).threadId === ranged.id);
    fake.state.comments.push({ ...fake.state.comments[0], id: randomUUID(), author: 'someone-else', createdAt: new Date(Date.now() + 1000).toISOString() });
    const withOther = await ok('listComments', { pageId: id });
    t.ok('ほかの人のコメントの投稿者は uid のまま（Plus に人の一覧の口が無い）', withOther.at(-1).author === 'someone-else');
    const resolved = await ok('resolveComment', { pageId: id, id: ranged.id, resolved: true });
    t.ok('コメントの解決が Plus に届く', typeof resolved.resolvedAt === 'string' && (await ok('listComments', { pageId: id }))
      .find(comment => comment.id === ranged.id).resolvedAt === resolved.resolvedAt);

    // データベースの一覧と添付ファイル
    const databases = await ok('listDatabases', {});
    t.ok('データベースの一覧は、Plus のページの木の kind が database のもの', databases.length === 1 && databases[0].id === databaseId
      && databases[0].kind === 'database');
    const bytes = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('png body')]).toString('base64');
    const attachmentRequest = randomUUID();
    const uploaded = await ok('addAttachment', { id: attachmentRequest, requestId: attachmentRequest, pageId: id, name: '図.png',
      mediaType: 'image/png', bytes });
    const uploadSent = sent('sharing.addAttachment')[0];
    t.ok('添付は Plus の共有の添付の口（個人の範囲・ページ別）へ requestId・名前・中身で届く',
      uploadSent.tenant === fake.state.tenantId && uploadSent.workspace === fake.state.workspaceId && uploadSent.pageId === id
      && uploadSent.body.requestId === attachmentRequest && uploadSent.body.name === '図.png' && uploadSent.body.content === bytes
      && uploadSent.body.version === 1 && /^Bearer /.test(uploadSent.authorization));
    t.ok('返す id は Plus が決めた添付の id（画面は本文の参照にそれを使う）', typeof uploaded.id === 'string' && uploaded.pageId === id
      && uploaded.name === '図.png');
    const downloaded = await ok('getAttachment', { id: uploaded.id, pageId: id });
    t.ok('上げた添付を、同じ id と pageId で読み戻せる（種類は中身から Plus が決める）',
      downloaded.bytes === bytes && downloaded.mediaType === 'image/png' && downloaded.name === '図.png');
    const noPage = await call('getAttachment', { id: uploaded.id });
    t.ok('pageId の無い添付の読み出しは Plus が断る（400 INVALID）', noPage.status === 400 && noPage.body.code === 'INVALID');
    const again2 = await ok('addAttachment', { id: attachmentRequest, requestId: attachmentRequest, pageId: id, name: '図.png', mediaType: 'image/png', bytes });
    t.ok('同じ requestId の再送は同じ添付を返す', again2.id === uploaded.id);
    const sanitized = await ok('addAttachment', { id: randomUUID(), pageId: id, name: 'a/b\\c.txt', mediaType: 'text/plain',
      bytes: Buffer.from('plain').toString('base64') });
    t.ok('Plus が受けない文字（スラッシュ・円記号）の入った名前は _ に直して送る',
      sent('sharing.addAttachment').at(-1).body.name === 'a_b_c.txt' && sanitized.name === 'a_b_c.txt'
      && (await ok('getAttachment', { id: sanitized.id, pageId: id })).mediaType === 'application/octet-stream');
    fake.state.attachmentLimit = 4;
    const tooBig = await call('addAttachment', { id: randomUUID(), pageId: id, name: '大.bin', mediaType: 'application/octet-stream',
      bytes: Buffer.from('12345678').toString('base64') });
    fake.state.attachmentLimit = null;
    t.ok('1 ファイルの上限を超えた添付は 413 QUOTA_EXCEEDED（kind: file-size）と上限を画面へ返す',
      tooBig.status === 413 && tooBig.body.code === 'QUOTA_EXCEEDED' && tooBig.body.quota.kind === 'file-size' && tooBig.body.quota.limit === 4);
    const emptyFile = await call('addAttachment', { id: randomUUID(), pageId: id, name: '空', bytes: '' });
    t.ok('空の添付は Plus へ送らず 400 INVALID', emptyFile.status === 400 && emptyFile.body.code === 'INVALID'
      && sent('sharing.addAttachment').length === 4);
    fake.state.stage = 'read';
    const readOnlyUpload = await call('addAttachment', { id: randomUUID(), pageId: id, name: 'r.bin', bytes: Buffer.from('r').toString('base64') });
    fake.state.stage = 'write';
    t.ok('書けない状態の Plus への添付は 403 FORBIDDEN', readOnlyUpload.status === 403 && readOnlyUpload.body.code === 'FORBIDDEN');

    // 誤り: 上限・読み取り専用・つながらない・ログアウト・まだ無い機能
    fake.state.failNext = { status: 413, body: { version: 1, code: 'QUOTA_EXCEEDED', quota: { kind: 'pages', limit: 50, used: 50, requested: 1 } } };
    const quota = await call('createPage', { id: randomUUID(), parentId: null, requestId: randomUUID(), title: '' });
    t.ok('ページ数の上限は 413 QUOTA_EXCEEDED と quota を画面へ返す',
      quota.status === 413 && quota.body.code === 'QUOTA_EXCEEDED' && quota.body.quota.limit === 50);
    fake.state.stage = 'read';
    const forbidden = await call('createPage', { id: randomUUID(), parentId: null, requestId: randomUUID(), title: '' });
    fake.state.stage = 'write';
    t.ok('書けない状態の Plus は 403 FORBIDDEN', forbidden.status === 403 && forbidden.body.code === 'FORBIDDEN');
    fake.state.failNext = { status: 503, body: { error: { code: 'unavailable', message: 'later' } }, headers: { 'retry-after': '5' } };
    const unavailable = await call('listPages', {});
    t.ok('Plus が一時的に使えないときは 503 UNAVAILABLE', unavailable.status === 503 && unavailable.body.code === 'UNAVAILABLE');
    const unsupported = await call('exportWorkspace', {});
    t.ok('中継がまだ持たない操作は 501 UNSUPPORTED', unsupported.status === 501 && unsupported.body.code === 'UNSUPPORTED');
    const unsupportedKinds = await Promise.all(['exportCsv', 'importCsv', 'exportMarkdown', 'importMarkdown', 'previewCsv', 'previewWorkspace',
      'importWorkspace', 'backlinks', 'parseFormula'].map(operation => call(operation, {})));
    t.ok('取り込み・書き出し・被リンク・数式の確認は 501 UNSUPPORTED（画面は capabilities で入口を出さない・呼ばない）',
      unsupportedKinds.every(result => result.status === 501 && result.body.code === 'UNSUPPORTED'));

    // 古い Plus（画面の id を使わない）: 作ったものを片付けて、使えないと返す
    const count = () => fake.withStore(store => store.listPages({ all: true }).length);
    const pagesBefore = count();
    fake.state.honorIds = false;
    const old = await call('createPage', { id: randomUUID(), parentId: null, requestId: randomUUID(), title: '' });
    fake.state.honorIds = true;
    t.ok('画面の id を使わない古い Plus には書かない（作られたページは片付けて 503 UNAVAILABLE）',
      old.status === 503 && old.body.code === 'UNAVAILABLE' && count() === pagesBefore);

    await server.signOut();
    const signedOut = await call('listPages', {});
    t.ok('ログアウト中は 401 UNAUTHORIZED（ローカルのページには落ちない）', signedOut.status === 401 && signedOut.body.code === 'UNAUTHORIZED');
  } finally {
    await server.stop();
  }
  // ホストを止めてから、ローカルの SQLite を開いて確かめる（同じ置き場を同時に 2 つは開けない）
  const local = openWorkspaceData(dataDir);
  try { t.ok('ローカルの SQLite にはページが作られない（画面に出ない）', local.listPages({ all: true, showInternal: true }).length === 0); }
  finally { local.close(); fs.rmSync(root, { recursive: true, force: true }); }
}
