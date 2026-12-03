import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as Y from 'yjs';
import { createPlusBrowserTransport } from '../../web/transport.mjs';
import { createPlusWorkspaceReader, deletionScheduled } from '../../web/ui/data/plus-workspace.mjs';
import { WorkspaceError } from '../../core/workspace-data-core/validation.mjs';
import { blocksOf, createPageDocument, resolveRange, snapshotOf } from '../../core/workspace-data/document.mjs';
import { WorkspaceRelayError, attachmentName, capabilitiesFor, derivedRequestId, failureOf, pagesCapabilities, scheduledForDeletion,
  unsupportedOperations, workspaceItem, writeOperations } from '../../core/plus/workspace-operations.mjs';
import { offeredKinds } from '../../core/plus/workspace-definition.mjs';
import { startFakePlus } from '../lib/fake-plus.mjs';
import { installFakePlusWorkspace } from '../lib/fake-plus-workspace.mjs';

export const name = 'plus-workspace-browser-writes';
export const title = 'ブラウザー版のページ・データベース: セッション + CSRF で Plus を読み書きする（デスクトップの中継と同じ組み立て）';

const paragraph = text => ({ type: 'paragraph', content: [{ type: 'text', text }] });

// 組み立ての共有部分（node でもブラウザーでも同じ値を返す）
async function sharedTests(t) {
  const old = (requestId, label) => {
    const hex = createHash('sha256').update(label + ':' + requestId).digest('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  };
  const cases = [[randomUUID(), 'move-row'], ['abc', 'attachment'], ['日本語の requestId', 'move-row'], [randomUUID(), 'attachment']];
  const same = await Promise.all(cases.map(async ([id, label]) => (await derivedRequestId(id, label)) === old(id, label)));
  t.ok('requestId から決める別の requestId は、node の sha256 で決めていた値と同じ（再送が同じ要求に見える）', same.every(Boolean));
  t.ok('決めた requestId は UUID の形で、元と label が同じなら同じ値・違えば別の値',
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/.test(await derivedRequestId('x', 'a'))
    && await derivedRequestId('x', 'a') === await derivedRequestId('x', 'a') && await derivedRequestId('x', 'a') !== await derivedRequestId('x', 'b'));
  t.ok('requestId が無ければ決めない', await derivedRequestId(undefined, 'a') === undefined);

  const abort = new DOMException('stop', 'AbortError');
  const named = Object.assign(new Error('x'), { code: 'CONFLICT', status: 409 });
  const workspace = new WorkspaceError('NOT_FOUND', 'x');
  t.ok('取り消し（AbortError）と、画面の名前を持つ誤りは、そのまま返す', failureOf(abort) === abort && failureOf(named) === named && failureOf(workspace) === workspace);
  const quota = failureOf(Object.assign(new Error('full'), { status: 413, quota: { kind: 'pages', limit: 5 } }));
  t.ok('名前の無い 413 は QUOTA_EXCEEDED にして quota（上限の情報）を残す',
    quota instanceof WorkspaceRelayError && quota.code === 'QUOTA_EXCEEDED' && quota.status === 413 && quota.quota.limit === 5);
  t.ok('名前の無い HTTP の誤りは状態から決める（401 UNAUTHORIZED・404 NOT_FOUND・500 以上 UNAVAILABLE）',
    [[401, 'UNAUTHORIZED'], [404, 'NOT_FOUND'], [409, 'CONFLICT'], [500, 'UNAVAILABLE'], [503, 'UNAVAILABLE']]
      .every(([status, code]) => failureOf(Object.assign(new Error('x'), { status })).code === code));
  // 削除予定の組織への書き込みは、重なり（CONFLICT）ではなく READ_ONLY として残す（同じ 409 でも画面が出す文が違う）
  const readOnlyError = Object.assign(new Error('workspace_read_only'), { code: 'READ_ONLY', status: 409 });
  t.ok('Plus の READ_ONLY（409）は CONFLICT にせず、そのまま返す（画面は「読み取り専用」と出す）', failureOf(readOnlyError) === readOnlyError);
  t.ok('名前を持たない古い形の 409（小文字の conflict）は、今までどおり CONFLICT',
    failureOf(Object.assign(new Error('x'), { code: 'conflict', status: 409 })).code === 'CONFLICT');
  const conversion = failureOf(Object.assign(new Error('property_conversion'), { code: 'conflict', status: 409 }));
  const inUse = failureOf(Object.assign(new Error('property_used_in_formula'), { code: 'conflict', status: 409 }));
  t.ok('列の種類を変えられない 409（property_conversion・property_used_in_*）は、理由（message）を残した CONFLICT（画面がその文を出す）',
    conversion.code === 'CONFLICT' && conversion.message === 'property_conversion' && inUse.code === 'CONFLICT' && inUse.message === 'property_used_in_formula');
  t.ok('削除予定の印は deleteAt の文字列だけで決める（空・無し・日付以外は削除予定ではない）',
    scheduledForDeletion({ deleteAt: '2026-12-29T00:00:00.000Z' }) && !scheduledForDeletion({ deleteAt: '' })
    && !scheduledForDeletion({}) && !scheduledForDeletion(undefined) && !scheduledForDeletion({ deleteAt: 1 }));
  t.ok('capabilitiesFor: 削除予定の組織もゲストと同じく structure: false（作る・消す・動かすの入口を出さない）。通常の組織は印なし',
    capabilitiesFor({ role: 'owner', deleteAt: '2026-12-29T00:00:00.000Z' }).structure === false
    && capabilitiesFor({ role: 'guest' }).structure === false && !('structure' in capabilitiesFor({ role: 'owner' })));
  const doomed = workspaceItem({ id: 'a', name: 'Doomed', kind: 'organization', role: 'owner', deleteAt: '2026-12-29T00:00:00.000Z' });
  const healthy = workspaceItem({ id: 'b', name: 'Fine', kind: 'organization', role: 'owner' });
  t.ok('切り替えの一覧の項目: 削除予定は writable: false で deleteAt を持ち、通常の組織は deleteAt を持たない',
    doomed.writable === false && doomed.deleteAt === '2026-12-29T00:00:00.000Z' && healthy.writable === true && !('deleteAt' in healthy));
  const network = failureOf(new TypeError('fetch failed'));
  t.ok('つながらない誤り（TypeError）は 503 UNAVAILABLE', network.code === 'UNAVAILABLE' && network.status === 503);
  const plain = new Error('boom');
  t.ok('どれでもない誤りはそのまま返す', failureOf(plain) === plain);
  t.ok('添付の名前は、スラッシュ・円記号を _ にし、180 文字までにする',
    attachmentName('a/b\\c.txt') === 'a_b_c.txt' && attachmentName('x'.repeat(300)).length === 180 && attachmentName('  y.png ') === 'y.png');
  t.ok('書く操作と、まだ持たない操作の一覧に重なりが無い', !writeOperations.some(operation => unsupportedOperations.includes(operation)));
}

/**
 * 今の web/transport.mjs はまだ読み取り専用（書く操作を断る）。その間は、同じ口（/session/workspace-data/<op>・クッキー + CSRF）へ
 * 書く差し替えを試験の側で付けて、組み立ての試験を進める。transport.mjs が書けるようになったら、本物の口をそのまま使う（shim は使われない）。
 */
function withSessionWrites(transport, send) {
  const codes = { 401: 'UNAUTHORIZED', 403: 'FORBIDDEN', 404: 'NOT_FOUND' };
  return { ...transport, writable: true, shim: true, async workspaceRequest(operation, input, { signal } = {}) {
    const { scope, csrf } = await transport.loadScope();
    signal?.throwIfAborted();
    const response = await send('/session/workspace-data/' + operation, { method: 'POST', credentials: 'same-origin', cache: 'no-store',
      redirect: 'error', signal, headers: { 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...input, version: 1, scope }) });
    const json = await response.json();
    if (!response.ok) {
      const error = json.error ?? json;
      throw Object.assign(new Error(error.message ?? 'Plus request failed'), {
        code: /^[A-Z_]+$/.test(error.code) ? error.code : codes[response.status] ?? error.code, status: response.status, quota: error.quota });
    }
    return json;
  } };
}

async function browserTests(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plus-workspace-browser-'));
  const plus = await startFakePlus();
  const fake = installFakePlusWorkspace(plus, { dir: path.join(root, 'personal') });
  const { session } = fake.state;
  const requests = []; // ブラウザーが出した HTTP（クッキーは付けるが、Authorization は付けない）
  let offline = false;
  const send = (url, init = {}) => {
    requests.push({ method: init.method ?? 'GET', path: url, csrf: init.headers?.['X-CSRF-Token'], authorization: init.headers?.Authorization });
    if (offline) return Promise.reject(new TypeError('fetch failed'));
    return fetch(plus.url + url, { ...init, headers: { ...init.headers, cookie: session.cookie } });
  };
  const startup = `/_app/releases/${session.release}/startup.json`;
  const assigned = [];
  const open = (search = '') => {
    const transport = createPlusBrowserTransport(startup, { search }, send);
    const app = transport.writable === true ? transport : withSessionWrites(transport, send);
    const reader = createPlusWorkspaceReader(app, { location: { href: 'http://app.localhost/?x=1#pages', assign: url => assigned.push(url) }, fetch: send });
    return { transport, app, reader, run: (operation, input = {}, options) => reader.requestWorkspace(operation, input, options) };
  };
  const failure = async promise => promise.then(() => undefined, error => error);
  const page = id => fake.withStore(store => store.getPage({ id }));
  const sent = operation => fake.state.operations.filter(item => item.operation === operation);
  const count = () => fake.withStore(store => store.listPages({ all: true }).length);
  try {
    const personal = open();
    const real = personal.transport.writable === true;
    t.ok(real ? '試験の口: web/transport.mjs の本物（書ける口）' : '試験の口: transport.mjs はまだ読み取り専用なので、試験側の差し替えで同じ口へ書く（本物の口の試験は transport.mjs を直したあと）',
      personal.app.writable === true);
    t.ok('writable な口を受けた読み手は readOnly: false（画面は書く入口を出し、capabilities を問う）', personal.reader.readOnly === false);
    const locked = createPlusWorkspaceReader({ ...personal.app, writable: false }, { fetch: send });
    t.ok('writable でない口の読み手は readOnly: true で、書く操作は Plus へ出さずに 403 FORBIDDEN',
      locked.readOnly === true && (await failure(locked.requestWorkspace('createPage', { id: randomUUID(), title: '' }))).code === 'FORBIDDEN'
      && count() === 0 && !sent('createPage').length);

    // 範囲・capabilities・切り替えの一覧（所属は /session を最初に読むときに決まる。読む前に組織とゲストの所を足しておく）
    const guest = fake.addWorkspace({ name: 'Shared by Cho', role: 'guest' });
    const acme = fake.addWorkspace({ name: 'Acme', role: 'member' });
    const caps = await personal.run('capabilities');
    t.ok('capabilities はデスクトップの中継と同じ答え（Plus のページ形式で書けるブロックだけ・transfer false・structure の印なし。Plus が作れる新しい種類を足す）',
      JSON.stringify(caps) === JSON.stringify({ ...pagesCapabilities, propertyKinds: [...pagesCapabilities.propertyKinds, ...offeredKinds], propertyChange: true })
      && !('structure' in caps));
    const capsRequest = fake.state.operations.filter(item => item.operation === 'capabilities' && item.session).at(-1);
    t.ok('ブラウザー版の要求は propertyKinds: 3（ローカルのストアの種類をみな知る画面）を付ける', capsRequest?.body.propertyKinds === 3);
    const guestApp = open('?workspace=' + guest.tenantId);
    const guestCaps = await guestApp.run('capabilities');
    t.ok('ゲストとして入っている所の capabilities は structure: false（残りの印はほかと同じ）',
      guestCaps.structure === false && guestCaps.transfer === false && guestCaps.blocks.includes('paragraph'));
    const guestCreate = await failure(guestApp.run('createPage', { id: randomUUID(), parentId: null, requestId: randomUUID(), title: '' }));
    t.ok('ゲストの所でページを作ると 403 FORBIDDEN（Plus が断る。だから画面は入口を出さない）', guestCreate?.code === 'FORBIDDEN');
    const list = await personal.run('workspaces');
    t.ok('切り替えの一覧は /session の所属から作る（個人・組織・共有されたページ。key は uid と tenant の組）',
      list.key === 'user-1:' + fake.state.tenantId && list.email === session.email && list.current === fake.state.tenantId
      && list.items.map(item => item.group).join() === 'personal,shared,organization');
    const acmeApp = open('?workspace=' + acme.tenantId);
    const acmePage = await acmeApp.run('createPage', { id: randomUUID(), parentId: null, requestId: randomUUID(), title: '組織' });
    const acmeSent = sent('createPage').at(-1);
    t.ok('?workspace= で選んだ組織の範囲（tenantId・workspaceId）に書く。個人には入らない',
      acmeSent.body.scope.tenantId === acme.tenantId && acmeSent.body.scope.workspaceId === acme.workspaceId
      && fake.withStore(store => store.getPage({ id: acmePage.id }), acme).title === '組織' && count() === 0);
    const switched = await personal.run('selectWorkspace', { id: acme.tenantId });
    t.ok('切り替えは、アドレスの ?workspace= を変えて読み込み直す（選んだ印は保管しない）',
      switched.reload === true && switched.current === acme.tenantId && assigned.length === 1
      && new URL(assigned[0]).searchParams.get('workspace') === acme.tenantId && new URL(assigned[0]).hash === '#pleiad/pages');
    t.ok('一覧に無い所への切り替えは 404 NOT_FOUND で、アドレスは変えない',
      (await failure(personal.run('selectWorkspace', { id: randomUUID() })))?.code === 'NOT_FOUND' && assigned.length === 1);

    // 作る: 画面が決めた id と requestId のまま、セッション + CSRF で Plus に届く
    const id = randomUUID(), requestId = randomUUID();
    const created = await personal.run('createPage', { id, parentId: null, requestId, title: '' });
    const createdSent = sent('createPage').find(item => item.body.id === id);
    t.ok('ブラウザーからのページの作成が Plus に届く（id・requestId・個人の範囲。セッションの口で、Bearer は付かない）',
      created.id === id && page(id).title === '' && createdSent.body.requestId === requestId && createdSent.session === true
      && createdSent.authorization === undefined && createdSent.body.scope.tenantId === fake.state.tenantId);
    t.ok('出した HTTP は全部、同じオリジンの /session/…。書く POST には、セッションの CSRF トークンが付く',
      requests.every(item => item.path.startsWith('/session') || item.path.startsWith('/_app/'))
      && requests.filter(item => item.method === 'POST').every(item => item.csrf === session.csrf) && requests.every(item => !item.authorization));
    t.ok('同じ requestId の作り直しは同じページを返す（二重にならない）',
      (await personal.run('createPage', { id, parentId: null, requestId, title: '' })).id === id && count() === 1);

    // CSRF・セッションが合わないとき: 書かれない
    const goodCsrf = session.csrf;
    session.csrf = 'rotated-token';
    const csrfFail = await failure(personal.run('createPage', { id: randomUUID(), parentId: null, requestId: randomUUID(), title: '' }));
    session.csrf = goodCsrf;
    t.ok('CSRF トークンが合わない書き込みは 401 で断られ、何も書かれない', csrfFail?.status === 401 && count() === 1);
    session.enabled = false;
    const cookieFail = await failure(personal.run('createPage', { id: randomUUID(), parentId: null, requestId: randomUUID(), title: '' }));
    session.enabled = true;
    t.ok('セッション（クッキー）が切れた書き込みは 401 で断られ、何も書かれない', cookieFail?.status === 401 && count() === 1);

    // 子のページと本文の編集（Yjs のページ同期で書く。同期もセッション + CSRF）
    const childId = randomUUID();
    const child = await personal.run('createPage', { id: childId, parentId: id, requestId: randomUUID(), title: '' });
    t.ok('子のページは親の下に作られる', child.parentId === id);
    const listed = await personal.run('listPages', { all: true });
    t.ok('一覧（読み）は同じ Plus のページを返す', listed.map(item => item.id).sort().join() === [id, childId].sort().join());
    const before = await personal.run('getPage', { id, includeEmptyText: true });
    const block = { type: 'paragraph', attrs: { blockId: randomUUID() }, content: [{ type: 'text', text: '本文' }] };
    const edited = await personal.run('editBlocks', { id, ifRevision: before.revision, edits: [{ type: 'insert', at: 0, block }] });
    const doc = await personal.run('getPage', { id, includeEmptyText: true });
    t.ok('本文の編集が Plus に届き（ページ同期）、読み直すと同じ本文が返る',
      edited.page.id === id && page(id).blocks.some(item => item.attrs?.blockId === block.attrs.blockId)
      && doc.blocks.some(item => item.attrs?.blockId === block.attrs.blockId));
    t.ok('ページ同期の authorize・exchange もセッションの口で、更新（update）を持つ exchange が出ている',
      sent('sync.authorize').length >= 2 && sent('sync.authorize').every(item => item.session === true)
      && sent('sync.exchange').some(item => item.body.update) && sent('sync.exchange').every(item => item.session === true));
    const stale = await failure(personal.run('editBlocks', { id, ifRevision: before.revision - 1, edits: [{ type: 'insert', at: 0, block: paragraph('x') }] }));
    t.ok('古い版への編集は 409 CONFLICT（画面の「変わっていた」の扱いと同じ）', stale?.code === 'CONFLICT');
    const seeded = createPageDocument();
    const element = new Y.XmlElement('paragraph');
    seeded.getXmlFragment('default').insert(0, [element]);
    const text = new Y.XmlText();
    element.insert(0, [text]);
    text.insert(0, '番号つき');
    fake.withStore(store => store.exchange({ id: childId, generation: store.getPage({ id: childId }).generation,
      update: Buffer.from(snapshotOf(seeded)).toString('base64') }));
    const legacyDoc = await personal.run('getPage', { id: childId, includeEmptyText: true });
    await personal.run('editBlocks', { id: childId, ifRevision: legacyDoc.revision, edits: [{ type: 'delete', blockId: 'legacy-0' }] });
    t.ok('blockId の無いブロック（legacy-N）も、番号で指して消せる',
      legacyDoc.blocks[0].attrs.blockId === 'legacy-0' && page(childId).blocks.length === 0);

    // 名前・移動・削除と元に戻す
    const renamed = await personal.run('updatePage', { id: childId, title: '子', ifRevision: page(childId).revision });
    const moved = await personal.run('updatePage', { id: childId, parentId: null, position: 0, ifRevision: renamed.revision });
    t.ok('名前の変更と移動が Plus に届く', renamed.title === '子' && page(childId).title === '子' && moved.parentId === null && page(childId).parentId === null);
    const deletion = await personal.run('deletePage', { id: childId, ifRevision: moved.revision });
    t.ok('削除が Plus に届く（deletionId・pageIds つき）',
      typeof deletion.deletionId === 'string' && deletion.pageIds.includes(childId)
      && !fake.withStore(store => store.listPages({ all: true })).some(item => item.id === childId));
    const restored = await personal.run('restorePage', { deletionId: deletion.deletionId });
    t.ok('元に戻す（restorePage）で Plus のページが戻る', restored.pageIds.includes(childId) && restored.page.id === childId && page(childId).title === '子');

    // データベース: 名前を聞かずに作り、行を足す
    const databaseId = randomUUID();
    const database = await personal.run('createDatabase', { id: databaseId, parentId: null, requestId: randomUUID(), title: '', inline: false,
      views: [{ id: randomUUID(), name: '表', kind: 'table' }] });
    t.ok('データベースの作成が Plus に届き、{page} の形で返る',
      database.page.id === databaseId && database.page.kind === 'database' && sent('createDatabase')[0].body.initialView === 'table');
    const row = await personal.run('createRow', { databaseId, title: '', requestId: randomUUID() });
    t.ok('DB の行の追加が Plus に届く', fake.withStore(store => store.getRow({ id: row.id }).databaseId) === databaseId);
    const updated = await personal.run('updateRow', { id: row.id, ifVersion: row.version, title: '一行目', requestId: randomUUID() });
    t.ok('行の更新は databaseId を補って Plus に届く', sent('updateRow')[0].body.databaseId === databaseId && page(row.id).title === '一行目' && updated.id === row.id);
    const positionOf = rowId => fake.withStore(store => store.getRow({ id: rowId }).position);
    const second = await personal.run('createRow', { databaseId, title: '二', requestId: randomUUID() });
    const beforeRequest = randomUUID();
    const inserted = await personal.run('createRow', { databaseId, title: '先頭', beforeRowId: row.id, requestId: beforeRequest });
    const move = sent('updateRow').find(item => item.body.id === inserted.id);
    t.ok('「この行の前に」足した行は beforeId で動き、画面へ動かしたあとの版を返す',
      move?.body.beforeId === row.id && move.body.ifVersion === 1 && positionOf(inserted.id) < positionOf(row.id)
      && positionOf(row.id) < positionOf(second.id) && inserted.version === 2);
    const again = await personal.run('createRow', { databaseId, title: '先頭', beforeRowId: row.id, requestId: beforeRequest });
    t.ok('同じ要求の再送は、行を二重にも、動かす要求を別物にもしない（動かす要求の requestId は元から決まる）',
      again.id === inserted.id && new Set(sent('updateRow').filter(item => item.body.id === inserted.id).map(item => item.body.requestId)).size === 1
      && sent('updateRow').find(item => item.body.id === inserted.id).body.requestId === await derivedRequestId(beforeRequest, 'move-row'));
    await personal.run('updateRow', { id: row.id, ifVersion: fake.withStore(store => store.getRow({ id: row.id }).version), beforeRowId: second.id, requestId: randomUUID() });
    t.ok('行の並べ替え（beforeRowId）は updateRow の beforeId で届く',
      sent('updateRow').some(item => item.body.id === row.id && item.body.beforeId === second.id) && positionOf(row.id) < positionOf(second.id));

    // データベースの定義の保存: 画面は定義まるごとを送り、差を Plus の addProperty / changeProperty / saveView に分ける
    const definitionOf = () => fake.withStore(store => store.getDatabase({ id: databaseId }));
    const definitionWrites = ['addProperty', 'changeProperty', 'saveView', 'renameProperty', 'changeOptions'];
    const marker = () => fake.state.operations.length;
    const writesSince = start => fake.state.operations.slice(start).filter(item => definitionWrites.includes(item.operation));
    const first = await personal.run('getDatabase', { id: databaseId });
    const textId = randomUUID(), statusId = randomUUID(), boardId = randomUUID();
    const labels = ['未着手', '完了'];
    const mark = marker();
    const saved = await personal.run('saveDatabase', { id: databaseId, ifRevision: first.revision,
      properties: [...first.properties, { id: textId, name: '担当', kind: 'text' },
        { id: statusId, name: '状態', kind: 'select', options: labels.map(label => ({ id: randomUUID(), label })) }],
      views: [...first.views, { id: boardId, name: 'ボード', kind: 'board',
        settings: { filters: [], sorts: [{ propertyId: textId, direction: 'asc' }], propertyId: statusId, columns: [textId, statusId] } }] });
    const afterAdd = definitionOf();
    const addedText = afterAdd.properties.find(property => property.name === '担当');
    const addedStatus = afterAdd.properties.find(property => property.name === '状態');
    const addedBoard = afterAdd.views.find(view => view.name === 'ボード');
    t.ok('列と新しいビューの保存は、Plus の addProperty・saveView の順の個別の操作になる（セッションの口）',
      writesSince(mark).map(item => item.operation).join() === 'addProperty,addProperty,saveView' && writesSince(mark).every(item => item.session === true));
    t.ok('新しい列・ビューの id は Plus が決め、画面の id との対応 ids で返る。ビューの設定の列の id も Plus の id に直す',
      saved.ids[textId] === addedText.id && saved.ids[statusId] === addedStatus.id && saved.ids[boardId] === addedBoard.id
      && addedBoard.settings.propertyId === addedStatus.id && addedBoard.settings.sorts[0].propertyId === addedText.id
      && addedBoard.settings.columns.join() === [addedText.id, addedStatus.id].join());
    const [addText, addStatus, saveBoard] = writesSince(mark);
    t.ok('操作ごとに ifRevision は、前の操作のあとに読み直した revision（選択肢の数だけ余分に進む）',
      addText.body.ifRevision === first.revision && addStatus.body.ifRevision === first.revision + 1
      && saveBoard.body.ifRevision === first.revision + 1 + 1 + labels.length && saved.revision === saveBoard.body.ifRevision + 1);
    const current = await personal.run('getDatabase', { id: databaseId });
    const quiet = marker();
    const unchanged = await personal.run('saveDatabase', { id: databaseId, ifRevision: current.revision, properties: current.properties, views: current.views });
    t.ok('差が無い保存は Plus へ何も書かない', !writesSince(quiet).length && unchanged.revision === current.revision && !Object.keys(unchanged.ids).length);
    const oldRevision = await failure(personal.run('saveDatabase', { id: databaseId, ifRevision: current.revision - 1,
      properties: [...current.properties, { id: randomUUID(), name: '古い', kind: 'text' }], views: current.views }));
    t.ok('古い版（ifRevision が今の revision と違う）は 409 CONFLICT で、何も書かない', oldRevision?.code === 'CONFLICT' && !writesSince(quiet).length);
    const renameMark = marker();
    await personal.run('saveDatabase', { id: databaseId, ifRevision: current.revision, properties: current.properties,
      views: current.views.map(view => view.id === addedBoard.id ? { ...view, name: 'ボード2' } : view) });
    const [renameView] = writesSince(renameMark);
    t.ok('今あるビューの変更は、viewId つきの saveView 1 回だけ',
      writesSince(renameMark).length === 1 && renameView.operation === 'saveView' && renameView.body.viewId === addedBoard.id
      && definitionOf().views.find(view => view.id === addedBoard.id).name === 'ボード2');
    const now = await personal.run('getDatabase', { id: databaseId });
    const refusal = async (label, patch) => {
      const start = marker();
      const result = await failure(personal.run('saveDatabase', { id: databaseId, ifRevision: now.revision, ...patch }));
      t.ok('Plus が持たない変更は何も書かずに 501 UNSUPPORTED: ' + label, result?.code === 'UNSUPPORTED' && result.status === 501 && !writesSince(start).length);
    };
    await refusal('列の削除', { properties: now.properties.slice(0, -1), views: now.views });
    await refusal('列の名前', { properties: now.properties.map((property, index) => index ? property : { ...property, name: '改名' }), views: now.views });
    await refusal('ビューの削除', { properties: now.properties, views: now.views.slice(0, -1) });
    await refusal('列の幅', { properties: now.properties, views: now.views.map((view, index) => index ? view
      : { ...view, settings: { ...view.settings, columnWidths: { [now.properties[0].id]: 200 } } }) });
    const startBad = marker();
    const bad = await failure(personal.run('saveDatabase', { id: databaseId, ifRevision: now.revision, views: now.views,
      properties: [...now.properties, { id: randomUUID(), name: '  ', kind: 'text' }] }));
    t.ok('不正な定義（名前の無い列）は何も書かずに 400 INVALID', bad?.code === 'INVALID' && bad.status === 400 && !writesSince(startBad).length);
    const partMark = marker();
    fake.state.failOn = { operation: 'saveView', status: 503, body: { error: { code: 'unavailable', message: 'later' } } };
    const partial = await failure(personal.run('saveDatabase', { id: databaseId, ifRevision: now.revision, views: [...now.views,
      { id: randomUUID(), name: '一覧', kind: 'list', settings: { filters: [], sorts: [] } }],
    properties: [...now.properties, { id: randomUUID(), name: '補足', kind: 'text' }] }));
    t.ok('途中で Plus が失敗すると 409 CONFLICT（保存済みの分は残り、画面は読み直す）。ビューは保存されない',
      partial?.code === 'CONFLICT' && writesSince(partMark).map(item => item.operation).join() === 'addProperty,saveView'
      && definitionOf().properties.some(property => property.name === '補足') && !definitionOf().views.some(view => view.name === '一覧'));

    fake.state.atomicDefinition = true;
    const atomicBase = await personal.run('getDatabase', { id: databaseId });
    const atomicColumn = randomUUID();
    const atomicDraft = { id: databaseId, ifRevision: atomicBase.revision, requestId: randomUUID(), views: atomicBase.views,
      properties: [...atomicBase.properties, { id: atomicColumn, name: '一括保存', kind: 'text' }] };
    const atomicMark = marker();
    const atomicSaved = await personal.run('saveDatabase', atomicDraft);
    const atomicWrites = fake.state.operations.slice(atomicMark);
    t.ok('ブラウザー版は定義を 1 回で保存し、列の識別子と再送用の識別子を保つ',
      atomicSaved.properties.some(property => property.id === atomicColumn) && atomicWrites.length === 1
      && atomicWrites[0].operation === 'saveDefinition' && atomicWrites[0].session
      && atomicWrites[0].body.requestId === atomicDraft.requestId && atomicWrites[0].body.propertyKinds === undefined);
    t.ok('同じ要求を再送しても版は進まない',
      (await personal.run('saveDatabase', atomicDraft)).revision === atomicSaved.revision);
    fake.state.atomicDefinition = false;

    // コメント: 選んだ文字への範囲つきコメントは、同期した本文で相対位置を作って Plus に渡す。一覧は選択範囲と自分の名前をつける
    const commentBlock = block.attrs.blockId;
    const selection = { start: { blockId: commentBlock, leaf: 0, offset: 0 }, end: { blockId: commentBlock, leaf: 0, offset: 2 } };
    const commentRequest = randomUUID();
    const whole = await personal.run('addComment', { pageId: id, author: session.email, body: 'ページへ', requestId: randomUUID() });
    t.ok('範囲の無いコメントはそのまま Plus に届く（投稿者は Plus がセッションから決める）',
      whole.range === null && whole.blockId === null && whole.author === session.uid && whole.parentId === null);
    const ranged = await personal.run('addComment', { pageId: id, author: session.email, body: '選んだ所へ', range: selection, requestId: commentRequest });
    const rangedSent = sent('addComment').find(item => item.body.requestId === commentRequest);
    const synced = createPageDocument(Buffer.from(fake.withStore(store => store.exchange({ id, generation: store.getPage({ id }).generation }).update), 'base64'));
    t.ok('選んだ文字へのコメントは、文書の相対位置（blockId と relative）にして Plus に届き、今の本文の 0〜2 文字目を指す',
      typeof rangedSent.body.range.start.relative === 'string' && rangedSent.body.range.start.offset === undefined && ranged.blockId === commentBlock
      && JSON.stringify(resolveRange(synced, ranged.range)) === JSON.stringify(selection));
    synced.destroy();
    t.ok('同じ requestId の再送は、同じコメントを返す（二重にならない）',
      (await personal.run('addComment', { pageId: id, author: session.email, body: '選んだ所へ', range: selection, requestId: commentRequest })).id === ranged.id
      && fake.state.comments.filter(comment => comment.range).length === 1);
    const reply = await personal.run('addComment', { pageId: id, author: session.email, body: '返信', threadId: ranged.id, requestId: randomUUID(),
      range: selection, blockId: commentBlock });
    const replySent = sent('addComment').at(-1);
    t.ok('返信は threadId で届く（画面が付けてくる range・blockId は外す。Plus は返信のそれを断る）',
      reply.parentId === ranged.id && reply.range === null && replySent.body.threadId === ranged.id && !('range' in replySent.body) && !('blockId' in replySent.body));
    const outOfRange = await failure(personal.run('addComment', { pageId: id, author: session.email, body: '外', requestId: randomUUID(),
      range: { start: { blockId: commentBlock, leaf: 0, offset: 0 }, end: { blockId: commentBlock, leaf: 0, offset: 99 } } }));
    t.ok('本文の外を指す範囲は 400 INVALID（Plus へは届かない）', outOfRange?.code === 'INVALID' && fake.state.comments.length === 3);
    const noBlock = await failure(personal.run('addComment', { pageId: id, author: session.email, body: '無い', requestId: randomUUID(),
      range: { start: { blockId: randomUUID(), offset: 0 }, end: { blockId: randomUUID(), offset: 1 } } }));
    t.ok('無いブロックを指す範囲は 404 NOT_FOUND', noBlock?.code === 'NOT_FOUND');
    const comments = await personal.run('listComments', { pageId: id });
    const rangedRow = comments.find(comment => comment.id === ranged.id);
    t.ok('コメント一覧は、範囲を今の本文の位置（selection）にして返し、自分のコメントも Plus が付ける今の表示名で出す（メールアドレスにしない）',
      comments.length === 3 && JSON.stringify(rangedRow.selection) === JSON.stringify(selection) && comments.every(comment => comment.author === fake.state.commentAuthorName)
      && comments.find(comment => comment.id === whole.id).selection === null && comments.find(comment => comment.id === reply.id).threadId === ranged.id);
    // ほかの人のコメントは Plus の authorName で出る（デスクトップの中継と同じ共有の部品）。authorName の無い前の版の Plus の行は、
    // 自分の uid ならセッションのメールアドレス、ほかの人は uid のまま
    const { authorName: _own, ...withoutName } = fake.state.comments[0];
    fake.state.comments.push({ ...fake.state.comments[0], id: randomUUID(), author: 'someone-else', authorName: 'hanako.yamada', createdAt: new Date(Date.now() + 1000).toISOString() },
      { ...withoutName, id: randomUUID(), author: 'older-plus-member', createdAt: new Date(Date.now() + 2000).toISOString() },
      { ...withoutName, id: randomUUID(), createdAt: new Date(Date.now() + 3000).toISOString() });
    const withOther = await personal.run('listComments', { pageId: id });
    t.ok('ほかの人のコメントの投稿者は Plus の authorName（無ければ uid）', withOther.at(-3).author === 'hanako.yamada' && withOther.at(-2).author === 'older-plus-member');
    t.ok('authorName の無い前の版の Plus の行は、自分のものだけセッションのメールアドレスで出る', withOther.at(-1).author === session.email);
    const resolved = await personal.run('resolveComment', { pageId: id, id: ranged.id, resolved: true });
    t.ok('コメントの解決が Plus に届く', typeof resolved.resolvedAt === 'string' && (await personal.run('listComments', { pageId: id }))
      .find(comment => comment.id === ranged.id).resolvedAt === resolved.resolvedAt);

    // データベースの一覧と添付ファイル（添付の口もセッション + CSRF）
    const databases = await personal.run('listDatabases');
    t.ok('データベースの一覧は、Plus のページの木の kind が database のもの', databases.length === 1 && databases[0].id === databaseId);
    const bytes = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('png body')]).toString('base64');
    const attachmentRequest = randomUUID();
    const uploaded = await personal.run('addAttachment', { id: attachmentRequest, requestId: attachmentRequest, pageId: id, name: '図.png', mediaType: 'image/png', bytes });
    const uploadSent = sent('sharing.addAttachment')[0];
    const uploadHttp = requests.find(item => item.path.endsWith('/sharing/attachments'));
    t.ok('添付は Plus の共有の添付の口（個人の範囲・ページ別）へ、セッション + CSRF で requestId・名前・中身を届ける',
      uploadSent.tenant === fake.state.tenantId && uploadSent.workspace === fake.state.workspaceId && uploadSent.pageId === id
      && uploadSent.body.requestId === attachmentRequest && uploadSent.body.name === '図.png' && uploadSent.body.content === bytes
      && uploadSent.session === true && uploadHttp.path.startsWith('/session/tenants/') && uploadHttp.csrf === session.csrf && !uploadHttp.authorization);
    t.ok('返す id は Plus が決めた添付の id', typeof uploaded.id === 'string' && uploaded.pageId === id && uploaded.name === '図.png');
    const downloaded = await personal.run('getAttachment', { id: uploaded.id, pageId: id });
    t.ok('上げた添付を、同じ id と pageId で読み戻せる（種類は中身から Plus が決める）',
      downloaded.bytes === bytes && downloaded.mediaType === 'image/png' && downloaded.name === '図.png');
    t.ok('同じ requestId の再送は同じ添付を返す',
      (await personal.run('addAttachment', { id: attachmentRequest, requestId: attachmentRequest, pageId: id, name: '図.png', mediaType: 'image/png', bytes })).id === uploaded.id);
    const sanitized = await personal.run('addAttachment', { id: randomUUID(), pageId: id, name: 'a/b\\c.txt', mediaType: 'text/plain', bytes: Buffer.from('plain').toString('base64') });
    t.ok('Plus が受けない文字（スラッシュ・円記号）の入った名前は _ に直して送る', sent('sharing.addAttachment').at(-1).body.name === 'a_b_c.txt' && sanitized.name === 'a_b_c.txt');
    fake.state.attachmentLimit = 4;
    const tooBig = await failure(personal.run('addAttachment', { id: randomUUID(), pageId: id, name: '大.bin', bytes: Buffer.from('12345678').toString('base64') }));
    fake.state.attachmentLimit = null;
    t.ok('1 ファイルの上限を超えた添付は 413 QUOTA_EXCEEDED（kind: file-size）と上限を画面へ返す',
      tooBig?.code === 'QUOTA_EXCEEDED' && tooBig.status === 413 && tooBig.quota.kind === 'file-size' && tooBig.quota.limit === 4);
    const uploads = sent('sharing.addAttachment').length;
    const emptyFile = await failure(personal.run('addAttachment', { id: randomUUID(), pageId: id, name: '空', bytes: '' }));
    t.ok('空の添付は Plus へ送らず 400 INVALID', emptyFile?.code === 'INVALID' && sent('sharing.addAttachment').length === uploads);
    fake.state.stage = 'read';
    const readOnlyUpload = await failure(personal.run('addAttachment', { id: randomUUID(), pageId: id, name: 'r.bin', bytes: Buffer.from('r').toString('base64') }));
    const readOnlyWrite = await failure(personal.run('createPage', { id: randomUUID(), parentId: null, requestId: randomUUID(), title: '' }));
    fake.state.stage = 'write';
    t.ok('書けない状態の Plus への添付・作成は 403 FORBIDDEN', readOnlyUpload?.code === 'FORBIDDEN' && readOnlyWrite?.code === 'FORBIDDEN');

    // ブロックを外す（ファイルはどのブロックにも使われなくなったときだけごみ箱へ）・ごみ箱から戻す: 同じセッションの口。どちらの POST もセッション + CSRF。
    // ここで使う添付は、あとの試験が参照するものとは別に作る
    const attach = async name => personal.run('addAttachment', { id: randomUUID(), pageId: id, name, mediaType: 'text/plain', bytes: Buffer.from(name).toString('base64') });
    const trashMe = await attach('消す.txt');
    const trashed = await personal.run('deleteAttachment', { id: trashMe.id, pageId: id });
    const releaseSent = sent('attachment.release').at(-1);
    const releaseHttp = requests.filter(item => item.method === 'POST' && item.path.endsWith('/release')).at(-1);
    t.ok('ブロックを外すと、Plus の POST .../pages/{pageId}/sharing/attachments/{id}/release（個人の範囲）へ、セッション + CSRF で届く（Bearer は付かない）。使うブロックが無ければ { trashed: true }',
      JSON.stringify(trashed) === '{"trashed":true}' && releaseSent.id === trashMe.id && releaseSent.pageId === id && releaseSent.tenant === fake.state.tenantId
      && releaseSent.workspace === fake.state.workspaceId && releaseSent.session === true && releaseSent.authorization === undefined
      && releaseHttp.path.startsWith('/session/tenants/') && releaseHttp.path.endsWith(`/pages/${id}/sharing/attachments/${trashMe.id}/release`)
      && releaseHttp.csrf === session.csrf && !releaseHttp.authorization && fake.state.storage.trashed.has(trashMe.id));
    const shared = await attach('二つで使う.txt');
    const putBlock = async block => personal.run('editBlocks', { id, ifRevision: (await personal.run('getPage', { id })).revision, edits: [{ type: 'insert', at: 0, block }] });
    const dropBlock = async blockId => personal.run('editBlocks', { id, ifRevision: (await personal.run('getPage', { id })).revision, edits: [{ type: 'delete', blockId }] });
    const [copyA, copyB] = [randomUUID(), randomUUID()];
    for (const blockId of [copyA, copyB]) await putBlock({ type: 'file', attrs: { blockId, attachmentId: shared.id, name: '二つで使う.txt' }, content: [] });
    await dropBlock(copyA);
    const stays = await personal.run('deleteAttachment', { id: shared.id, pageId: id });
    await dropBlock(copyB);
    const last = await personal.run('deleteAttachment', { id: shared.id, pageId: id });
    t.ok('同じ添付を指すブロックが残っていれば { trashed: false }（ごみ箱へ移さない）、最後のブロックを外したときに { trashed: true }',
      JSON.stringify(stays) === '{"trashed":false}' && JSON.stringify(last) === '{"trashed":true}' && fake.state.storage.trashed.has(shared.id));
    const goneAlready = await failure(personal.run('deleteAttachment', { id: shared.id, pageId: id }));
    t.ok('もうごみ箱にあるファイルは Plus が知らない（404 NOT_FOUND）。誤りの code を画面へ返す', goneAlready?.code === 'NOT_FOUND' && goneAlready.status === 404);
    fake.state.storage.trashPurged = { files: 3, bytes: 4096 };
    const purgeMe = await attach('古いごみ箱.txt');
    const purged = await personal.run('deleteAttachment', { id: purgeMe.id, pageId: id });
    t.ok('ごみ箱が容量を超えて古いファイルが消えたとき（Plus は { trashed: true, trashPurged }）は、その本文を読んで { trashed, trashPurged: { files, bytes } } を返す',
      purged.trashed === true && purged.trashPurged?.files === 3 && purged.trashPurged.bytes === 4096 && fake.state.storage.trashPurged === null);
    fake.state.storage.trashPurged = { files: 'many', bytes: -1 };
    const odd = await personal.run('deleteAttachment', { id: (await attach('形が違う.txt')).id, pageId: id });
    fake.state.storage.trashPurged = null;
    t.ok('trashPurged の形が合わない 200 は読み捨てて { trashed } だけにする（件数が数でなければ知らせに足さない）', JSON.stringify(odd) === '{"trashed":true}');
    const noPage = await failure(personal.run('deleteAttachment', { id: trashMe.id }));
    const noId = await failure(personal.run('deleteAttachment', { pageId: id }));
    t.ok('pageId・id の無い削除は Plus へ送らず 400 INVALID', noPage?.code === 'INVALID' && noId?.code === 'INVALID');
    const fileRestored = await personal.run('restoreAttachment', { ids: [trashMe.id] });
    const restoreSent = sent('storage.restore').at(-1);
    const restoreHttp = requests.filter(item => item.method === 'POST' && item.path.endsWith('/storage/restore')).at(-1);
    t.ok('ごみ箱から戻すと、POST /storage/restore { ids } へセッション + CSRF で届き、{ restored, restoredBytes, usage } を返す',
      fileRestored.restored === 1 && fileRestored.restoredBytes === Buffer.byteLength('消す.txt') && fileRestored.usage?.limitBytes === fake.state.storage.usage.limitBytes
      && JSON.stringify(restoreSent.body) === JSON.stringify({ ids: [trashMe.id] }) && restoreSent.session === true
      && restoreHttp.path.startsWith('/session/tenants/') && restoreHttp.csrf === session.csrf && !restoreHttp.authorization
      && !fake.state.storage.trashed.has(trashMe.id));
    const noIds = await failure(personal.run('restoreAttachment', { ids: [] }));
    const tooMany = await failure(personal.run('restoreAttachment', { ids: Array.from({ length: 101 }, () => randomUUID()) }));
    t.ok('ids が空・101 件以上の戻す要求は Plus へ送らず 400 INVALID', noIds?.code === 'INVALID' && tooMany?.code === 'INVALID');
    fake.state.storage.usage.usedBytes = fake.state.storage.usage.limitBytes;
    const full = await failure(personal.run('restoreAttachment', { ids: [purgeMe.id] }));
    fake.state.storage.usage.usedBytes = 0;
    t.ok('容量が足りないと 413 QUOTA_EXCEEDED（workspace_storage_limit）。Plus の message は detail に残り、ファイルはごみ箱のまま',
      full?.code === 'QUOTA_EXCEEDED' && full.status === 413 && full.message === 'workspace_storage_limit'
      && full.detail === '保存容量が足りないため、ごみ箱のファイルを戻せません。不要なファイルを消すか、容量を追加してください。'
      && fake.state.storage.trashed.has(purgeMe.id));
    fake.state.stage = 'read';
    const readOnlyDelete = await failure(personal.run('deleteAttachment', { id: trashMe.id, pageId: id }));
    fake.state.stage = 'write';
    t.ok('書けない状態の Plus への添付の削除は 403 FORBIDDEN', readOnlyDelete?.code === 'FORBIDDEN');

    // 新しい 6 種類（画像・ファイル・Mermaid・Markdown の表・リンクしたビュー・子ページ）も、デスクトップの中継と同じ組み立てでブラウザーから書ける
    const insertBlock = async block => personal.run('editBlocks', { id, ifRevision: (await personal.run('getPage', { id })).revision, edits: [{ type: 'insert', at: 0, block }] });
    const inserted6 = async (label, block) => {
      await insertBlock(block);
      const found = (await personal.run('getPage', { id })).blocks.find(item => item.attrs?.blockId === block.attrs.blockId);
      if (!found) throw new Error(label + ' が読み直せない');
      return found;
    };
    const mermaid = await inserted6('Mermaid', { type: 'mermaid', attrs: { blockId: randomUUID() }, content: [{ type: 'text', text: 'graph TD; A-->B' }] });
    const table = await inserted6('表', { type: 'markdownTable', attrs: { blockId: randomUUID(), header: ['項目', '内容'], rows: [['', '']], align: [null, null] } });
    const image = await inserted6('画像', { type: 'image', attrs: { blockId: randomUUID(), attachmentId: uploaded.id, name: uploaded.name, alt: uploaded.name }, content: [] });
    const file = await inserted6('ファイル', { type: 'file', attrs: { blockId: randomUUID(), attachmentId: uploaded.id, name: uploaded.name, alt: uploaded.name }, content: [] });
    const linked = await inserted6('リンクしたビュー', { type: 'databaseView', attrs: { blockId: randomUUID(), databaseId, viewId: definitionOf().views[0].id, display: 'linked' }, content: [] });
    const grandchild = await personal.run('createPage', { id: randomUUID(), parentId: id, requestId: randomUUID(), title: '' });
    const childPage = await inserted6('子ページ', { type: 'childPage', attrs: { blockId: randomUUID(), pageId: grandchild.id }, content: [] });
    t.ok('ブラウザーから、Mermaid・表・画像・ファイル・リンクしたビュー・子ページを本文に書いて読み直せる（ページ同期はセッションの口）',
      mermaid.type === 'mermaid' && table.type === 'markdownTable' && image.type === 'image' && file.type === 'file'
      && linked.type === 'databaseView' && linked.attrs.display === 'linked' && childPage.type === 'childPage' && childPage.attrs.pageId === grandchild.id);
    const longName = await personal.run('addAttachment', { id: randomUUID(), pageId: id, name: 'あ'.repeat(300) + '.txt', mediaType: 'text/plain', bytes: Buffer.from('x').toString('base64') });
    t.ok('長い名前（300 字）の添付は 180 字に縮んだ名前で返る（画面はその名前をブロックに書く）', longName.name.length === 180);
    // 読めない参照の見せ方に要る references が、ブラウザーの読み口でも画面へ届く（読める先は名前つき、読めない先は null、本文の snapshot は渡さない）
    const withReferences = await personal.run('getPage', { id });
    fake.state.hiddenReferences.add(uploaded.id).add(grandchild.id);
    const hiddenEntries = (await personal.run('getPage', { id })).references;
    fake.state.hiddenReferences.clear();
    t.ok('ブラウザーの getPage に references が付く。読める先は名前つき、読めない先（添付・ページ）は null',
      withReferences.references?.attachments[uploaded.id]?.name === uploaded.name && withReferences.references.pages[grandchild.id] !== null
      && typeof withReferences.references.databases[withReferences.blocks.find(item => item.type === 'databaseView').attrs.databaseId]?.title === 'string'
      && !('snapshot' in withReferences)
      && hiddenEntries.attachments[uploaded.id] === null && hiddenEntries.pages[grandchild.id] === null);
    const revisionBefore = (await personal.run('getPage', { id })).revision;
    const refusals = [];
    for (const block of [
      { type: 'image', attrs: { blockId: randomUUID(), attachmentId: randomUUID(), name: 'x.png', alt: 'x.png' }, content: [] },
      { type: 'markdownTable', attrs: { blockId: randomUUID(), header: ['a', 'b'], rows: [['1']], align: [null, null] } },
      { type: 'databaseView', attrs: { blockId: randomUUID(), databaseId: randomUUID(), viewId: randomUUID(), display: 'linked' }, content: [] },
      { type: 'childPage', attrs: { blockId: randomUUID(), pageId: randomUUID() }, content: [] },
    ]) refusals.push(await failure(insertBlock(block)));
    // 表の形の誤りは文書を作る段（ブラウザーの中）で断られ、Plus へ出ない。残りは Plus が 400 で断る
    t.ok('取り決めに合わない書き込み（上げていない添付・行の長さの違う表・無いデータベース・無いページ）は INVALID で断られ、本文は変わらない',
      refusals.every(error => error?.code === 'INVALID') && refusals.filter(error => error.status === 400).length === 3
      // 読めない参照（添付・データベース・ページ）は message が invalid_reference（画面がリンク先が見つからないと伝える）。表の形の誤りは違う
      && refusals.map(error => error.message === 'invalid_reference').join() === 'true,false,true,true'
      && (await personal.run('getPage', { id })).revision === revisionBefore);

    // 誤り: 上限・つながらない・取り消し・まだ無い機能・古い Plus
    fake.state.failNext = { status: 413, body: { version: 1, code: 'QUOTA_EXCEEDED', quota: { kind: 'pages', limit: 50, used: 50, requested: 1 } } };
    const quota = await failure(personal.run('createPage', { id: randomUUID(), parentId: null, requestId: randomUUID(), title: '' }));
    t.ok('ページ数の上限は 413 QUOTA_EXCEEDED と quota を画面へ返す', quota?.code === 'QUOTA_EXCEEDED' && quota.status === 413 && quota.quota.limit === 50);
    fake.state.failNext = { status: 503, body: { error: { code: 'unavailable', message: 'later' } }, headers: { 'retry-after': '5' } };
    const unavailable = await failure(personal.run('listPages'));
    t.ok('Plus が一時的に使えないときは 503（画面は UNAVAILABLE として扱う）', unavailable?.status === 503 && failureOf(unavailable).code === 'UNAVAILABLE');
    offline = true;
    const lost = await failure(personal.run('createPage', { id: randomUUID(), parentId: null, requestId: randomUUID(), title: '' }));
    offline = false;
    t.ok('つながらないとき（fetch が失敗）は 503 UNAVAILABLE', lost?.code === 'UNAVAILABLE' && lost.status === 503);
    const controller = new AbortController();
    controller.abort();
    const aborted = await failure(personal.run('createPage', { id: randomUUID(), parentId: null, requestId: randomUUID(), title: '' }, { signal: controller.signal }));
    t.ok('取り消し（AbortError）は名前のまま画面へ返る（誤りとして数えない）', aborted?.name === 'AbortError');
    const kinds = await Promise.all(unsupportedOperations.map(operation => failure(personal.run(operation))));
    t.ok('まだ持たない操作（取り込み・書き出し・被リンク・数式の確認）は 501 UNSUPPORTED',
      kinds.every(error => error?.code === 'UNSUPPORTED' && error.status === 501));
    const pagesBefore = count();
    fake.state.honorIds = false;
    const old = await failure(personal.run('createPage', { id: randomUUID(), parentId: null, requestId: randomUUID(), title: '' }));
    fake.state.honorIds = true;
    t.ok('画面の id を使わない古い Plus には書かない（作られたページは片付けて 503 UNAVAILABLE）', old?.code === 'UNAVAILABLE' && count() === pagesBefore);
    const search = await personal.run('search', { text: '子' });
    t.ok('検索は、書いたあとのページの題から探せる', search.some(item => item.pageId === childId));

    // 先に新しい種類のブロックを持った Plus の本文: 落とさず、触らず、その編集は断る（デスクトップと同じ組み立て）
    const newerId = randomUUID();
    await personal.run('createPage', { id: newerId, parentId: null, requestId: randomUUID(), title: '' });
    const node = (type, attrs, children = []) => {
      const element = new Y.XmlElement(type);
      for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
      if (children.length) element.insert(0, children);
      return element;
    };
    const chartId = randomUUID();
    const raw = createPageDocument();
    const words = new Y.XmlText();
    words.insert(0, 'first');
    raw.getXmlFragment('default').insert(0, [node('paragraph', {}, [words]), node('fancyChart', { blockId: chartId, title: 'Sales' })]);
    fake.state.newerDocs.set(newerId, raw);
    const opened = await personal.run('getPage', { id: newerId, includeEmptyText: true });
    t.ok('新しい種類のブロックも、種類・属性のまま本文の同じ位置に読める（落とさない）',
      opened.blocks.map(item => item.type).join() === 'paragraph,fancyChart' && opened.blocks[1].attrs.title === 'Sales');
    const newerBefore = JSON.stringify(blocksOf(raw));
    const refused = await failure(personal.run('editBlocks', { id: newerId, ifRevision: opened.revision, edits: [{ type: 'delete', blockId: chartId }] }));
    t.ok('新しい種類のブロックを指す編集は 400 INVALID で断り、本文は変わらない', refused?.code === 'INVALID' && JSON.stringify(blocksOf(raw)) === newerBefore);
    await personal.run('editBlocks', { id: newerId, ifRevision: opened.revision, edits: [{ type: 'text', blockId: 'legacy-0', path: [], segment: 0, at: 5, remove: 0, insert: '!' }] });
    t.ok('ほかのブロックの編集は通り、新しい種類のブロックは中身そのまま',
      blocksOf(raw)[0].content[0].text === 'first!' && JSON.stringify(blocksOf(raw)[1]) === JSON.stringify(JSON.parse(newerBefore)[1]));
    t.ok('試験の間、Bearer（デスクトップのログイン）の口には一度も行っていない', requests.every(item => !item.path.startsWith('/v1')));
  } finally {
    fake.close();
    await plus.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/** 削除予定の組織: /session が deleteAt を持ち、画面は読むだけにする。それでも Plus へ書いたときの断り（READ_ONLY）は重なりと取り違えない */
async function deletionTests(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plus-workspace-deletion-'));
  const plus = await startFakePlus();
  const fake = installFakePlusWorkspace(plus, { dir: path.join(root, 'personal') });
  const { session } = fake.state;
  const send = (url, init = {}) => fetch(plus.url + url, { ...init, headers: { ...init.headers, cookie: session.cookie } });
  const startup = `/_app/releases/${session.release}/startup.json`;
  const deleteAt = '2026-12-29T00:00:00.000Z';
  const doomed = fake.addWorkspace({ name: 'Doomed', role: 'owner', deleteAt });
  const fine = fake.addWorkspace({ name: 'Fine', role: 'owner' });
  const open = tenantId => {
    const transport = createPlusBrowserTransport(startup, { search: '?workspace=' + tenantId }, send);
    return transport.writable === true ? transport : withSessionWrites(transport, send);
  };
  const failure = async promise => promise.then(() => undefined, error => error);
  const sent = operation => fake.state.operations.filter(item => item.operation === operation);
  try {
    t.ok('deletionScheduled: 削除予定の組織は true、通常の組織は false', await deletionScheduled(open(doomed.tenantId)) === true
      && await deletionScheduled(open(fine.tenantId)) === false);
    t.ok('deletionScheduled: 所属を読めないとき（ログイン切れなど）は false（ここで落とさず、あとの読み込みの誤りに任せる）',
      await deletionScheduled({ loadSession: async () => { throw new Error('offline'); } }) === false);

    // 画面のつなぎ（frame.mjs）と同じ: 削除予定なら readOnly で読み手を作る
    const app = open(doomed.tenantId);
    const reader = createPlusWorkspaceReader(app, { fetch: send, readOnly: await deletionScheduled(app) });
    t.ok('削除予定の組織の読み手は readOnly: true（writable な口でも、画面は書く入口を出さない）', app.writable === true && reader.readOnly === true);
    const refused = await failure(reader.requestWorkspace('createPage', { id: randomUUID(), parentId: null, requestId: randomUUID(), title: '' }));
    t.ok('readOnly の読み手は、書く操作を Plus へ出さずに 403 FORBIDDEN で断る', refused?.code === 'FORBIDDEN' && !sent('createPage').length);
    const caps = await reader.requestWorkspace('capabilities');
    t.ok('削除予定の組織の capabilities は structure: false', caps.structure === false);
    const list = await reader.requestWorkspace('workspaces');
    const doomedItem = list.items.find(item => item.id === doomed.tenantId);
    const fineItem = list.items.find(item => item.id === fine.tenantId);
    t.ok('切り替えの一覧: 削除予定の組織は deleteAt を持ち writable: false、通常の組織は deleteAt を持たない',
      doomedItem.deleteAt === deleteAt && doomedItem.writable === false && !('deleteAt' in fineItem) && fineItem.writable === true);

    // 入口を出さない画面の手前で書いてしまっても（古い画面・別のタブ）、Plus の断りは READ_ONLY のまま届く
    const open2 = createPlusWorkspaceReader(app, { fetch: send });
    const created = await failure(open2.requestWorkspace('createPage', { id: randomUUID(), parentId: null, requestId: randomUUID(), title: '' }));
    t.ok('readOnly にしていない読み手が削除予定の組織へ書くと、Plus は 409 READ_ONLY で断る（CONFLICT ではない）',
      created?.code === 'READ_ONLY' && created.status === 409 && sent('createPage').length === 1);
    t.ok('断られた書き込みは、ストアに何も残さない',
      fake.withStore(store => store.listPages({ all: true }).length, doomed) === 0);
    t.ok('通常の組織への書き込みは通る（READ_ONLY の判定は削除予定の組織だけ）',
      !(await failure(createPlusWorkspaceReader(open(fine.tenantId), { fetch: send })
        .requestWorkspace('createPage', { id: randomUUID(), parentId: null, requestId: randomUUID(), title: 'ok' }))));
  } finally {
    fake.close();
    await plus.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

export default async function (t) {
  await sharedTests(t);
  await browserTests(t);
  await deletionTests(t);
}
