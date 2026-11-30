import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as Y from 'yjs';
import { createPlusClient, PlusError } from '../../core/plus/client.mjs';
import { createPageDocument, snapshotOf } from '../../core/workspace-data/document.mjs';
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
    const unsupported = await call('saveDatabase', { id: databaseId, properties: [], views: [], ifRevision: 1 });
    t.ok('中継がまだ持たない操作は 501 UNSUPPORTED', unsupported.status === 501 && unsupported.body.code === 'UNSUPPORTED');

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
