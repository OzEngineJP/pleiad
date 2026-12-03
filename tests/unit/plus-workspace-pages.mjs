import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as Y from 'yjs';
import { createPlusClient, PlusError } from '../../core/plus/client.mjs';
import { createPlusWorkspacePages, relayErrorOf } from '../../core/plus/workspace-pages.mjs';
import { createWorkspaceSelection } from '../../core/plus/workspace-selection.mjs';
import { blocksOf, createPageDocument, resolveRange, snapshotOf } from '../../core/workspace-data/document.mjs';
import { openWorkspaceData } from '../../core/workspace-data/index.mjs';
import { startFakePlus } from '../lib/fake-plus.mjs';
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

// ワークスペースの切り替え（段 3）: 中継だけを、偽の Plus（個人・組織・ゲストの所）と話させて確かめる
async function workspaceSwitchTests(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plus-workspace-switch-'));
  const plus = await startFakePlus();
  const fake = installFakePlusWorkspace(plus, { dir: path.join(root, 'personal') });
  const file = path.join(root, 'plus-workspace.json');
  const failing = new Set();
  let account = { signedIn: true, uid: 'user-1', email: 'user@example.com' };
  const real = createPlusClient({ config: { apiBase: plus.url }, getIdToken: async () => 'id-token' });
  const session = { status: async () => account, client: { request: (method, requestPath, options) => failing.has(requestPath)
    ? Promise.reject(new PlusError({ status: 503, code: 'unavailable' })) : real.request(method, requestPath, options) } };
  const relay = () => createPlusWorkspacePages({ session, selection: createWorkspaceSelection({ file }) });
  const code = async promise => promise.then(() => undefined, error => relayErrorOf(error).code);
  try {
    let pages = relay();
    const only = await pages.run('workspaces', {});
    t.ok('ワークスペースが 1 つだけなら、一覧は個人の 1 件（key は uid と tenant の組）',
      only.items.length === 1 && only.items[0].id === fake.state.tenantId && only.items[0].group === 'personal'
      && only.current === fake.state.tenantId && only.key === 'user-1:' + fake.state.tenantId && only.email === 'user@example.com');

    const acme = fake.addWorkspace({ name: 'Acme', role: 'owner' });
    const beta = fake.addWorkspace({ name: 'Beta', role: 'member' });
    const guest = fake.addWorkspace({ name: 'Shared by Cho', role: 'guest' });
    const all = await pages.run('workspaces', {});
    t.ok('一覧は個人・組織・共有されたページ（ゲストとして入っている所）に分かれ、いつも Plus に聞き直す（足した所がすぐ出る）',
      all.items.map(item => item.group + ':' + item.name).join() === 'personal:Personal,organization:Acme,organization:Beta,shared:Shared by Cho'
      && all.items.find(item => item.id === guest.tenantId).writable === false && all.items.find(item => item.id === acme.tenantId).writable === true
      && all.current === fake.state.tenantId);
    t.ok('選んでいなければ個人の範囲で読み書きする（今までと同じ）',
      (await pages.run('createPage', { id: randomUUID(), parentId: null, requestId: randomUUID(), title: '個人のページ' })).title === '個人のページ'
      && fake.withStore(store => store.listPages({ all: true }).length) === 1);

    // 切り替え: 選んだ所のページ・データベースを読み書きする。保管して、次の起動でも同じ所
    fake.withStore(store => store.createPage({ parentId: null, title: 'Acme の資料', position: 0, requestId: randomUUID() }), acme);
    const selected = await pages.run('selectWorkspace', { id: acme.tenantId });
    t.ok('組織を選ぶと current が変わり、key も変わる（画面はこれで今の所が変わったと知る）',
      selected.current === acme.tenantId && selected.key === 'user-1:' + acme.tenantId && (await pages.run('workspaces', {})).current === acme.tenantId);
    const acmeTree = await pages.run('listPages', { all: true });
    t.ok('選んだ組織のページだけが一覧に出る（個人のページは出ない）', acmeTree.map(page => page.title).join() === 'Acme の資料');
    const orgPage = await pages.run('createPage', { id: randomUUID(), parentId: null, requestId: randomUUID(), title: '組織で作った' });
    const orgCreate = fake.state.operations.filter(item => item.operation === 'createPage').at(-1);
    t.ok('作るのは選んだ組織の範囲（tenantId・workspaceId）で、その所のストアに入る。個人には入らない',
      orgCreate.body.scope.tenantId === acme.tenantId && orgCreate.body.scope.workspaceId === acme.workspaceId
      && fake.withStore(store => store.getPage({ id: orgPage.id }), acme).title === '組織で作った'
      && fake.withStore(store => store.listPages({ all: true }).length) === 1);
    t.ok('ページ同期（本文）の範囲も選んだ組織になる',
      (await pages.run('editBlocks', { id: orgPage.id, ifRevision: orgPage.revision, edits: [{ type: 'insert', at: 0, block: { type: 'paragraph',
        attrs: { blockId: randomUUID() }, content: [{ type: 'text', text: '組織の本文' }] } }] })).page.id === orgPage.id
      && fake.state.operations.filter(item => item.operation === 'sync.authorize').at(-1).body.scope.tenantId === acme.tenantId);
    t.ok('保管したファイルは tenant の id と uid だけ（秘密を入れない）',
      JSON.stringify(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))).sort()) === JSON.stringify(['tenantId', 'uid', 'version'])
      && JSON.parse(fs.readFileSync(file, 'utf8')).tenantId === acme.tenantId);

    pages = relay();
    t.ok('ホストを起こし直しても（新しい中継と選択の保管）、同じ所を開く',
      (await pages.run('workspaces', {})).current === acme.tenantId
      && (await pages.run('listPages', { all: true })).some(page => page.title === 'Acme の資料'));

    // 役割: ゲストは読むだけ。画面に作る・消す・動かす入口を出さない印を返す
    const memberCaps = await pages.run('capabilities', {});
    t.ok('メンバーの所の capabilities には structure の印が無い（作る入口を全部出す）', !('structure' in memberCaps));
    await pages.run('selectWorkspace', { id: guest.tenantId });
    const guestCaps = await pages.run('capabilities', {});
    t.ok('ゲストとして入っている所は capabilities.structure が false（残りの印はほかと同じ）',
      guestCaps.structure === false && guestCaps.transfer === false && guestCaps.blocks.includes('paragraph'));
    t.ok('ゲストの所でページを作ると、Plus が 403 FORBIDDEN にする（だから入口を出さない）',
      await code(pages.run('createPage', { id: randomUUID(), parentId: null, requestId: randomUUID(), title: '' })) === 'FORBIDDEN');
    await pages.run('selectWorkspace', { id: beta.tenantId });
    t.ok('メンバーの所に戻すと structure の印は消える', !('structure' in await pages.run('capabilities', {})));

    // 切り替えられないとき: 元の所のまま（保管も戻る）
    failing.add(`/v1/tenants/${acme.tenantId}/workspace`);
    t.ok('切り替え先のワークスペースが開けないときは誤りを返し、選びは元のまま',
      await code(pages.run('selectWorkspace', { id: acme.tenantId })) === 'UNAVAILABLE'
      && JSON.parse(fs.readFileSync(file, 'utf8')).tenantId === beta.tenantId && (await pages.run('workspaces', {})).current === beta.tenantId);
    failing.clear();
    t.ok('一覧に無い id は 404 NOT_FOUND で、選びは変わらない',
      await code(pages.run('selectWorkspace', { id: randomUUID() })) === 'NOT_FOUND' && JSON.parse(fs.readFileSync(file, 'utf8')).tenantId === beta.tenantId);
    t.ok('id の無い切り替えは 400 INVALID', await code(pages.run('selectWorkspace', {})) === 'INVALID');

    // 所属が外れた: 個人に戻して、保管も消す
    fake.removeWorkspace(beta.tenantId);
    const lost = await pages.run('workspaces', {});
    t.ok('選んでいた組織から外れたら、一覧は個人を今の所にして、保管した選びも消す',
      lost.current === fake.state.tenantId && !fs.existsSync(file) && lost.items.every(item => item.id !== beta.tenantId));
    const afterLost = await pages.run('listPages', { all: true });
    t.ok('外れたあとの読み書きは個人の範囲（開けなくなった組織を指し続けない）',
      afterLost.map(page => page.title).join() === '個人のページ'
      && fake.state.operations.filter(item => item.operation === 'listPages').at(-1).body.scope.tenantId === fake.state.tenantId);
    await pages.run('selectWorkspace', { id: acme.tenantId });
    fake.removeWorkspace(acme.tenantId);
    await pages.run('workspaces', {}); // 画面は、ページの一覧を開くたびに一覧を聞き直す
    t.ok('一覧を聞き直した時点で所属が外れていたら、読み書きは個人の範囲に戻る',
      (await pages.run('listPages', { all: true })).map(page => page.title).join() === '個人のページ' && !fs.existsSync(file));

    // ログインし直して別のアカウントになったら個人に戻す（前の人の選びを使わない）
    const again = fake.addWorkspace({ name: 'Again', role: 'admin' });
    await pages.run('selectWorkspace', { id: again.tenantId });
    account = { signedIn: true, uid: 'user-2', email: 'other@example.com' };
    pages = relay();
    const other = await pages.run('workspaces', {});
    t.ok('別のアカウントでは個人に戻り、前の人の選びは消える',
      other.current === fake.state.tenantId && other.key === 'user-2:' + fake.state.tenantId && !fs.existsSync(file)
      && other.email === 'other@example.com');
    account = { signedIn: true, uid: 'user-1', email: 'user@example.com' };
    t.ok('元の人に戻っても、前の選びは戻らない（個人から始まる）', (await relay().run('workspaces', {})).current === fake.state.tenantId);

    // 同じ中継が動いている間のアカウント切り替え（選びを引き継がない）
    pages = relay();
    await pages.run('selectWorkspace', { id: again.tenantId });
    account = { signedIn: true, uid: 'user-3', email: 'third@example.com' };
    t.ok('動いている中継でログインが別の人に変わっても、前の人の範囲を使わない',
      (await pages.run('workspaces', {})).current === fake.state.tenantId);
    account = { signedIn: false };
    t.ok('ログアウト中は workspaces が 401 UNAUTHORIZED、capabilities は落ちずに共通の印を返す',
      await code(pages.run('workspaces', {})) === 'UNAUTHORIZED' && !('structure' in await pages.run('capabilities', {})));
    account = { signedIn: true, uid: 'user-1', email: 'user@example.com' };
    const bare = createPlusWorkspacePages({ session });
    await bare.run('selectWorkspace', { id: again.tenantId });
    t.ok('保管するファイルを渡さない中継は、この起動の間だけ選びを覚える（ファイルは作らない）',
      (await bare.run('workspaces', {})).current === again.tenantId && !fs.existsSync(file));
  } finally {
    fake.close();
    await plus.close();
    fs.rmSync(root, { recursive: true, force: true });
  }

  // 選びの保管そのもの
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plus-workspace-selection-'));
  try {
    const stored = path.join(dir, 'sub', 'selection.json');
    const first = createWorkspaceSelection({ file: stored });
    t.ok('選んでいない間は undefined', first.get('u1') === undefined);
    first.set('u1', 't1');
    t.ok('保管して、新しく開き直しても同じ値（次の起動）', createWorkspaceSelection({ file: stored }).get('u1') === 't1');
    t.ok('別の uid には返さず、保管も消す', createWorkspaceSelection({ file: stored }).get('u2') === undefined && !fs.existsSync(stored));
    fs.writeFileSync(stored, '{ broken');
    t.ok('壊れたファイルは「選んでいない」として扱う（止めない）', createWorkspaceSelection({ file: stored }).get('u1') === undefined);
    createWorkspaceSelection({ file: stored }).set('u1', undefined);
    t.ok('空を入れると選びが消える', !fs.existsSync(stored));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// この版の知らない種類のブロック（段 4）: Plus が先に新しい種類を持ったとき、読んでも書いても壊さない
async function newerBlockTests(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plus-workspace-newer-'));
  const plus = await startFakePlus();
  const fake = installFakePlusWorkspace(plus, { dir: path.join(root, 'personal') });
  const real = createPlusClient({ config: { apiBase: plus.url }, getIdToken: async () => 'id-token' });
  const pages = createPlusWorkspacePages({ session: { status: async () => ({ signedIn: true, uid: 'user-1', email: 'user@example.com' }), client: real } });
  const code = async promise => promise.then(() => undefined, error => relayErrorOf(error).code);
  try {
    const id = randomUUID();
    await pages.run('createPage', { id, parentId: null, requestId: randomUUID(), title: '' });
    const element = (name, attrs, children = []) => {
      const node = new Y.XmlElement(name);
      for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
      if (children.length) node.insert(0, children);
      return node;
    };
    const text = value => { const node = new Y.XmlText(); node.insert(0, value); return node; };
    const chartId = randomUUID();
    const secondId = randomUUID();
    const raw = createPageDocument();
    // 段落（blockId なし）・新しい種類（入れ子つき）・段落・新しい種類（blockId なし）。種類の名前はこの版が知らないもの
    raw.getXmlFragment('default').insert(0, [
      element('paragraph', {}, [text('first')]),
      element('fancyChart', { blockId: chartId, title: 'Sales', series: '[1,2,3]' }, [element('fancyLegend', { position: 'right' }, [text('legend')])]),
      element('paragraph', { blockId: secondId }, [text('second')]),
      element('fancyNote', { tone: 'warm' }),
    ]);
    fake.state.newerDocs.set(id, raw);
    const newerOf = () => blocksOf(raw).filter(block => block.type.startsWith('fancy'));
    const original = JSON.stringify(newerOf());
    const edit = async (edits, revision) => pages.run('editBlocks', { id, ifRevision: revision ?? (await pages.run('getPage', { id })).revision, edits });

    const opened = await pages.run('getPage', { id, includeEmptyText: true });
    t.ok('新しい種類のブロックも、種類・属性・入れ子の中身のまま、本文の同じ位置に読める（落とさない）',
      opened.blocks.map(block => block.type).join() === 'paragraph,fancyChart,paragraph,fancyNote'
      && opened.blocks[1].attrs.title === 'Sales' && opened.blocks[1].content[0].type === 'fancyLegend'
      && opened.blocks[1].content[0].content[0].text === 'legend');
    t.ok('blockId の無いブロックは、新しい種類でも legacy-<番号> で呼ばれる',
      opened.blocks[0].attrs.blockId === 'legacy-0' && opened.blocks[1].attrs.blockId === chartId && opened.blocks[3].attrs.blockId === 'legacy-3');

    // ほかのブロックの編集は通り、新しい種類のブロックには触れない（blockId も足さない）
    await edit([{ type: 'text', blockId: 'legacy-0', path: [], segment: 0, at: 5, remove: 0, insert: '!' }], opened.revision);
    const afterText = blocksOf(raw);
    t.ok('legacy-N で指した段落の編集が通り、その段落にだけ blockId が付く（新しい種類のブロックには付けない）',
      afterText[0].content[0].text === 'first!' && Boolean(afterText[0].attrs.blockId)
      && JSON.stringify(newerOf()) === original && newerOf()[1].attrs.blockId === undefined);
    await edit([{ type: 'move', blockId: secondId, at: 0 }]);
    t.ok('ほかのブロックを動かしても、新しい種類のブロックは中身そのまま（位置は相対で残る）',
      blocksOf(raw).map(block => block.type).join() === 'paragraph,paragraph,fancyChart,fancyNote' && JSON.stringify(newerOf()) === original);
    await edit([{ type: 'insert', at: 3, block: paragraph('inserted') }]);
    await edit([{ type: 'delete', blockId: secondId }]);
    t.ok('間に足す・隣を消すあとも、新しい種類のブロックは中身そのまま',
      blocksOf(raw).map(block => block.type).join() === 'paragraph,fancyChart,paragraph,fancyNote' && JSON.stringify(newerOf()) === original);

    // 新しい種類のブロックを指す編集は断る（書き換えない・消さない・複製しない）。同じ要求のほかの編集も通さない
    const before = JSON.stringify(blocksOf(raw));
    const refusals = [
      ['新しい種類のブロックを消す', { type: 'delete', blockId: chartId }],
      ['新しい種類のブロックを動かす', { type: 'move', blockId: chartId, at: 0 }],
      ['新しい種類のブロックを複製する', { type: 'duplicate', blockId: chartId, at: 0 }],
      ['新しい種類のブロックの属性を変える', { type: 'attributes', blockId: chartId, attributes: { title: 'x' } }],
      ['新しい種類のブロックの文字を書き換える', { type: 'text', blockId: chartId, path: [0], segment: 0, at: 0, remove: 0, insert: 'x' }],
      ['blockId の無い新しい種類のブロックを、番号（legacy-N）で消す', { type: 'delete', blockId: 'legacy-3' }],
      ['blockId の無い新しい種類のブロックの属性を、番号（legacy-N）で変える', { type: 'attributes', blockId: 'legacy-3', attributes: { tone: 'cold' } }],
    ];
    for (const [label, refused] of refusals) {
      t.ok(`${label}編集は 400 INVALID で断り、本文は変わらない`,
        await code(edit([refused])) === 'INVALID' && JSON.stringify(blocksOf(raw)) === before);
    }
    const mixed = await code(edit([{ type: 'text', blockId: 'legacy-2', path: [], segment: 0, at: 0, remove: 0, insert: 'X' }, { type: 'delete', blockId: chartId }]));
    t.ok('同じ要求に新しい種類のブロックを指す編集が混ざると、要求ぜんたいを断る（途中までは書かない）',
      mixed === 'INVALID' && JSON.stringify(blocksOf(raw)) === before);
    await edit([{ type: 'ensureBlockIds' }]);
    t.ok('「blockId を付ける」の編集も、新しい種類のブロックには付けない', JSON.stringify(newerOf()) === original);
  } finally {
    fake.close();
    await plus.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

export default async function (t) {
  await clientErrorTests(t);
  await workspaceSwitchTests(t);
  await newerBlockTests(t);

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
    const definitionWrites = ['addProperty', 'changeProperty', 'saveView', 'renameProperty', 'changeOptions', 'deleteView'];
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
    await refusal('Plus が足せない種類の列', { views: now.views, properties: [...now.properties, { id: randomUUID(), name: '未対応', kind: 'unknown' }] });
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

    // 列の名前の変更（renameProperty）と選択肢の編集（changeOptions）は、それを持つと答える新しい Plus にだけ送る
    fake.state.rename = true;
    fake.state.optionEdits = true;
    const newPlus = await ok('capabilities', {});
    t.ok('renameProperty・changeOptions を持つ Plus なら capabilities に propertyRename・propertyOptions: true が載る',
      newPlus.propertyRename === true && newPlus.propertyOptions === true);
    const beforeRename = await ok('getDatabase', { id: databaseId });
    const renameColumn = marker();
    await ok('saveDatabase', { id: databaseId, ifRevision: beforeRename.revision, views: beforeRename.views,
      properties: beforeRename.properties.map(property => property.id === addedStatus.id ? { ...property, name: '  進み具合 ' } : property) });
    t.ok('列の名前の変更は renameProperty 1 回（名前は前後の空白を除く。ほかの列・ビューには触れない）',
      writesSince(renameColumn).map(item => item.operation).join() === 'renameProperty'
      && writesSince(renameColumn)[0].body.propertyId === addedStatus.id && writesSince(renameColumn)[0].body.name === '進み具合'
      && definitionOf().properties.find(property => property.id === addedStatus.id).name === '進み具合',
      JSON.stringify(writesSince(renameColumn).map(item => [item.operation, item.body.name])));
    // 「完了」を値にした行と絞り込みを用意し、「完了」を消す・「未着手」の名前と色を変える・「進行中」を先頭に足す
    const [todo, done] = definitionOf().properties.find(property => property.id === addedStatus.id).options;
    const doneRow = await ok('createRow', { databaseId, title: '済み', cells: { [addedStatus.id]: done.id }, requestId: randomUUID() });
    const withFilter = await ok('getDatabase', { id: databaseId });
    await ok('saveDatabase', { id: databaseId, ifRevision: withFilter.revision, properties: withFilter.properties,
      views: withFilter.views.map(view => view.id === addedBoard.id ? { ...view, settings: { ...view.settings,
        filters: [{ propertyId: addedStatus.id, op: 'eq', value: done.id }, { propertyId: addedStatus.id, op: 'not_empty' }] } } : view) });
    const beforeOptions = await ok('getDatabase', { id: databaseId });
    const doing = randomUUID();
    const optionsMark = marker();
    await ok('saveDatabase', { id: databaseId, ifRevision: beforeOptions.revision, views: beforeOptions.views,
      properties: beforeOptions.properties.map(property => property.id === addedStatus.id
        ? { ...property, options: [{ id: doing, label: '進行中', color: 'blue' }, { ...todo, label: '未着手!', color: 'red' }] } : property) });
    const [changeOptions] = writesSince(optionsMark);
    const afterOptions = definitionOf();
    const optionsNow = afterOptions.properties.find(property => property.id === addedStatus.id).options;
    t.ok('選択肢の追加・名前・色・並び・削除は、一覧まるごとの changeOptions 1 回（色は default も含めて必ず付ける）',
      writesSince(optionsMark).length === 1 && changeOptions.operation === 'changeOptions' && changeOptions.body.propertyId === addedStatus.id
      && JSON.stringify(changeOptions.body.options) === JSON.stringify([{ id: doing, label: '進行中', color: 'blue' }, { id: todo.id, label: '未着手!', color: 'red' }]),
      JSON.stringify(writesSince(optionsMark).map(item => [item.operation, item.body.options])));
    t.ok('Plus の選択肢は送った並び・名前・色になり、画面の決めた新しい id が残る',
      optionsNow.map(option => [option.id, option.label, option.color].join(':')).join() === [doing + ':進行中:blue', todo.id + ':未着手!:red'].join());
    t.ok('消した選択肢を値にしていた行は空になり、それを値にした絞り込みだけが外れる（Notion と同じく、行は残る）',
      fake.withStore(store => store.getRow({ id: doneRow.id }).cells[addedStatus.id]) === undefined
      && JSON.stringify(afterOptions.views.find(view => view.id === addedBoard.id).settings.filters) === JSON.stringify([{ propertyId: addedStatus.id, op: 'not_empty' }]));
    const badOptions = await call('saveDatabase', { id: databaseId, ifRevision: (await ok('getDatabase', { id: databaseId })).revision, views: afterOptions.views,
      properties: afterOptions.properties.map(property => property.id === addedStatus.id
        ? { ...property, options: [...property.options, { id: randomUUID(), label: '進行中' }] } : property) });
    t.ok('同じ名前の選択肢は、書く前に 400 INVALID', badOptions.status === 400 && badOptions.body.code === 'INVALID');
    // 選択肢のアイコンは propertyOptionIcons: true と答える Plus だけ（それ以前の Plus には書く前に 501 UNSUPPORTED）
    const iconBefore = marker();
    const unsupportedIcon = await call('saveDatabase', { id: databaseId, ifRevision: (await ok('getDatabase', { id: databaseId })).revision, views: afterOptions.views,
      properties: afterOptions.properties.map(property => property.id === addedStatus.id
        ? { ...property, options: property.options.map(option => option.id === doing ? { ...option, icon: '🚀' } : option) } : property) });
    t.ok('propertyOptionIcons を持たない Plus へアイコンを保存しようとすると書く前に 501 UNSUPPORTED',
      unsupportedIcon.status === 501 && unsupportedIcon.body.code === 'UNSUPPORTED' && writesSince(iconBefore).length === 0);
    fake.state.optionIcons = true;
    t.ok('propertyOptionIcons を持つ Plus なら capabilities に propertyOptionIcons: true が載る',
      (await ok('capabilities', {})).propertyOptionIcons === true);
    const iconMark = marker();
    await ok('saveDatabase', { id: databaseId, ifRevision: (await ok('getDatabase', { id: databaseId })).revision, views: afterOptions.views,
      properties: afterOptions.properties.map(property => property.id === addedStatus.id
        ? { ...property, options: property.options.map(option => option.id === doing ? { ...option, icon: '🚀' } : option) } : property) });
    const [iconChange] = writesSince(iconMark);
    const withIcon = definitionOf().properties.find(property => property.id === addedStatus.id).options;
    t.ok('propertyOptionIcons を持つ Plus なら changeOptions に icon が渡り、読み戻せる',
      iconChange?.operation === 'changeOptions' && iconChange.body.options[0].icon === '🚀' && iconChange.body.options[1].icon === undefined
      && withIcon[0].icon === '🚀' && withIcon[1].icon === undefined);
    const clearIconMark = marker();
    await ok('saveDatabase', { id: databaseId, ifRevision: (await ok('getDatabase', { id: databaseId })).revision, views: definitionOf().views,
      properties: definitionOf().properties.map(property => property.id === addedStatus.id
        ? { ...property, options: property.options.map(({ icon: _icon, ...option }) => option) } : property) });
    const [clearedIcon] = writesSince(clearIconMark);
    t.ok('アイコンを外すと changeOptions から icon が消え、保存後も外れる',
      clearedIcon?.operation === 'changeOptions' && clearedIcon.body.options[0].icon === undefined
      && definitionOf().properties.find(property => property.id === addedStatus.id).options[0].icon === undefined);
    // ビューのグループ分け・サブアイテム・削除は、それを持つと答える新しい Plus（groupBy・subItems・viewDelete: true）にだけ送る
    fake.state.viewEdits = true;
    const viewPlus = await ok('capabilities', {});
    t.ok('groupBy・subItems・viewDelete を持つ Plus なら capabilities にそれぞれ true が載る',
      viewPlus.groupBy === true && viewPlus.subItems === true && viewPlus.viewDelete === true);
    const parentId = randomUUID();
    const beforeParent = await ok('getDatabase', { id: databaseId });
    const withParent = await ok('saveDatabase', { id: databaseId, ifRevision: beforeParent.revision, views: beforeParent.views,
      properties: [...beforeParent.properties, { id: parentId, name: '親アイテム', kind: 'relation', databaseId, multiple: false }] });
    const parentColumn = withParent.ids[parentId];
    const nestMark = marker();
    await ok('saveDatabase', { id: databaseId, ifRevision: withParent.revision, properties: withParent.properties,
      views: withParent.views.map(view => view.id === addedBoard.id
        ? { ...view, settings: { ...view.settings, groupBy: parentColumn, subItems: parentColumn } } : view) });
    const [nestView] = writesSince(nestMark);
    const nested = definitionOf().views.find(view => view.id === addedBoard.id);
    t.ok('サブアイテムとボードの横のまとまり（groupBy）は saveView の設定で送り、読み戻せる',
      nestView?.operation === 'saveView' && nestView.body.settings.subItems === parentColumn && nestView.body.settings.groupBy === parentColumn
      && nested.settings.subItems === parentColumn && nested.settings.groupBy === parentColumn);
    // merge の取り決め: 送られなかったキーは残し、null はそのキーを外す。中継は「無い」を空の filters・sorts に入れ替えない
    const beforeOmit = await ok('getDatabase', { id: databaseId });
    const nestedBoard = beforeOmit.views.find(view => view.id === addedBoard.id);
    const { filters: _filters, sorts: _sorts, groupBy: _groupBy, subItems: _subItems, ...partialSettings } = nestedBoard.settings;
    const omitMark = marker();
    await ok('saveDatabase', { id: databaseId, ifRevision: beforeOmit.revision, properties: beforeOmit.properties,
      views: beforeOmit.views.map(view => view.id === addedBoard.id ? { ...view, name: 'ボード2（省略）', settings: partialSettings } : view) });
    const [omittedSave] = writesSince(omitMark);
    const afterOmit = definitionOf().views.find(view => view.id === addedBoard.id);
    t.ok('ビューの保存で送らなかった filters・sorts・groupBy・subItems は Plus にも送らず残る',
      omittedSave?.operation === 'saveView' && !Object.hasOwn(omittedSave.body.settings, 'filters') && !Object.hasOwn(omittedSave.body.settings, 'sorts')
      && !Object.hasOwn(omittedSave.body.settings, 'groupBy') && !Object.hasOwn(omittedSave.body.settings, 'subItems')
      && afterOmit.settings.filters.length === 1 && afterOmit.settings.groupBy === parentColumn && afterOmit.settings.subItems === parentColumn);
    const beforeClear = await ok('getDatabase', { id: databaseId });
    const clearMark = marker();
    await ok('saveDatabase', { id: databaseId, ifRevision: beforeClear.revision, properties: beforeClear.properties,
      views: beforeClear.views.map(view => view.id === addedBoard.id
        ? { ...view, settings: { ...view.settings, groupBy: null, subItems: null } } : view) });
    const [clearSave] = writesSince(clearMark);
    const afterClear = definitionOf().views.find(view => view.id === addedBoard.id);
    t.ok('groupBy・subItems の null はそのまま Plus に送り、保存後は外れる',
      clearSave?.operation === 'saveView' && clearSave.body.settings.groupBy === null && clearSave.body.settings.subItems === null
      && !Object.hasOwn(afterClear.settings, 'groupBy') && !Object.hasOwn(afterClear.settings, 'subItems'));
    const beforeDelete = await ok('getDatabase', { id: databaseId });
    const deleteMark = marker();
    await ok('saveDatabase', { id: databaseId, ifRevision: beforeDelete.revision, properties: beforeDelete.properties,
      views: beforeDelete.views.filter(view => view.id !== addedBoard.id) });
    const [removal] = writesSince(deleteMark);
    t.ok('定義から外したビューは deleteView 1 回で消す（ほかのビュー・列には触れない）',
      writesSince(deleteMark).length === 1 && removal.operation === 'deleteView' && removal.body.viewId === addedBoard.id
      && !definitionOf().views.some(view => view.id === addedBoard.id));
    fake.state.viewEdits = false;
    fake.state.optionIcons = false;
    fake.state.rename = false;
    fake.state.optionEdits = false;
    const capabilities = await ok('capabilities', {});
    t.ok('capabilities は、この版の Plus のページで出す入口の印を返す（列の種類・列の編集・幅・グループ分け・「含む」）',
      capabilities.propertyKinds.slice(0, 6).join() === 'text,number,boolean,select,multi_select,date' && capabilities.propertyEdit === false
      && capabilities.columnWidths === false && capabilities.groupBy === false && capabilities.filterContains.join() === 'text,multi_select'
      && capabilities.transfer === false);
    t.ok('capabilities の blocks は、Plus のページ形式（取り決め）が本文に持てるブロック全部（画像・ファイル・Mermaid・表・リンクしたビュー・子ページ・データベースを含む）',
      ['paragraph', 'heading', 'blockquote', 'horizontalRule', 'bulletList', 'orderedList', 'checklistItem', 'codeBlock', 'childPage', 'databaseView',
        'image', 'file', 'mermaid', 'markdownTable', 'linked'].every(type => capabilities.blocks.includes(type)));

    // 数式の列: Plus が作れると答えたときだけ入口を出す。式の確認・保存・計算は Plus がする（手元のストアと同じ計算の部品）
    t.ok('ローカルのストアの種類をみな作れる Plus なら、capabilities の propertyKinds にユーザー・数式・URL・メール・電話・ファイル・関係・集計・作成と最終更新が加わる',
      (await ok('capabilities', {})).propertyKinds.join() === 'text,number,boolean,select,multi_select,date,person,formula,url,email,phone,file,relation,rollup,'
        + 'created_time,updated_time,created_by,updated_by'
      && sent('capabilities').at(-1)?.body.propertyKinds === 3);
    t.ok('作れる種類を答える Plus なら propertyChange: true（列の種類・関係先・数式・集計を変える入口を出す。名前の変更は出さない）',
      (await ok('capabilities', {})).propertyChange === true);
    const people = await ok('listPeople', { databaseId });
    t.ok('ホストの中継は個人のワークスペースで本人の識別子と表示名を返す',
      people.people.length === 1 && people.people[0].id === 'user-1'
      && people.people[0].displayName === 'Hanako Yamada');
    fake.state.allKinds = false;
    const formulaPlus = await ok('capabilities', {});
    fake.state.allKinds = true;
    t.ok('数式までしか持たない Plus なら、formula だけが加わる',
      formulaPlus.propertyKinds.join() === 'text,number,boolean,select,multi_select,date,formula');
    fake.state.formulas = false;
    const oldPlus = await ok('capabilities', {});
    fake.state.formulas = true;
    t.ok('数式を持たない古い Plus（capabilities が無い）なら、formula は出さない（ほかの印は同じ）',
      oldPlus.propertyKinds.join() === 'text,number,boolean,select,multi_select,date' && oldPlus.propertyEdit === false);
    t.ok('古い Plus には propertyChange を付けない（列を変える入口を出さない。Plus より先に Pleiad が出ても壊れない）',
      !('propertyChange' in oldPlus));
    t.ok('中継は Plus への要求に propertyKinds: 3（ローカルのストアの種類をみな知る画面）を付ける',
      sent('getDatabase').at(-1)?.body.propertyKinds === 3);
    const parsed = await ok('parseFormula', { databaseId, source: 'prop("担当") * 2' });
    t.ok('式の確認（parseFormula）は Plus が列の名前で解く（列の id の参照になる）',
      parsed?.ast && JSON.stringify(parsed).includes(addedText.id) && sent('parseFormula').at(-1).body.source === 'prop("担当") * 2');
    const broken = await call('parseFormula', { databaseId, source: 'prop("無い列")' });
    t.ok('解けない式は Plus の FORMULA_* の誤りと理由（message）がそのまま画面に届く',
      broken.status === 400 && /^FORMULA_/.test(broken.body.code) && typeof broken.body.message === 'string' && broken.body.message !== broken.body.code);
    const formulaScreenId = randomUUID();
    const beforeFormula = await ok('getDatabase', { id: databaseId });
    const formulaMark = marker();
    const withFormula = await ok('saveDatabase', { id: databaseId, ifRevision: beforeFormula.revision, views: beforeFormula.views,
      properties: [...beforeFormula.properties, { id: formulaScreenId, name: '倍', kind: 'formula', formula: parsed }] });
    const formulaId = withFormula.ids[formulaScreenId];
    const addFormula = writesSince(formulaMark)[0];
    const formulaColumn = (await ok('getDatabase', { id: databaseId })).properties.find(property => property.id === formulaId);
    t.ok('数式の列の追加は、式（formula）つきの addProperty 1 回で届き、型（resultType）と参照する列（dependencies）が読める',
      writesSince(formulaMark).length === 1 && addFormula.operation === 'addProperty' && addFormula.body.kind === 'formula'
      && JSON.stringify(addFormula.body.formula) === JSON.stringify(parsed)
      && formulaColumn?.resultType === 'number' && formulaColumn.dependencies.join() === addedText.id);
    const rowVersionNow = fake.withStore(store => store.getRow({ id: row.id }).version);
    await ok('updateRow', { id: row.id, ifVersion: rowVersionNow, cells: { [addedText.id]: 21 }, requestId: randomUUID() });
    const tableView = (await ok('getDatabase', { id: databaseId })).views.find(view => view.kind === 'table');
    const calculated = await ok('getView', { databaseId, viewId: tableView.id });
    t.ok('数式の値は Plus が計算し、画面には {value} のセルで届く',
      calculated.rows.find(item => item.id === row.id)?.values[formulaId]?.value === 42);
    const divide = await ok('parseFormula', { databaseId, source: '1 / 0' });
    const beforeEdit = await ok('getDatabase', { id: databaseId });
    const editMark = marker();
    await ok('saveDatabase', { id: databaseId, ifRevision: beforeEdit.revision, views: beforeEdit.views,
      properties: beforeEdit.properties.map(property => property.id === formulaId ? { ...property, formula: divide } : property) });
    const [editFormula] = writesSince(editMark);
    t.ok('式だけを直した数式は、同じ種類のまま changeProperty（式つき）1 回で置き換わる',
      writesSince(editMark).length === 1 && editFormula.operation === 'changeProperty' && editFormula.body.kind === 'formula'
      && editFormula.body.propertyId === formulaId && JSON.stringify(editFormula.body.formula) === JSON.stringify(divide));
    const failedCell = (await ok('getView', { databaseId, viewId: tableView.id })).rows.find(item => item.id === row.id)?.values[formulaId];
    t.ok('計算の失敗（errors[列]）は、手元のストアと同じ {value: null, error: {code, message}} のセルになる',
      failedCell?.value === null && failedCell.error?.code === 'FORMULA_VALUE' && typeof failedCell.error.message === 'string');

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
    t.ok('コメント一覧は、範囲を今の本文の位置（selection）にして返し、自分のコメントも Plus が付ける今の表示名で出す（メールアドレスにしない）',
      comments.length === 3 && JSON.stringify(rangedRow.selection) === JSON.stringify(selection) && comments.every(comment => comment.author === fake.state.commentAuthorName)
      && comments.find(comment => comment.id === whole.id).selection === null && comments.find(comment => comment.id === reply.id).threadId === ranged.id);
    // ほかの人のコメントは Plus の authorName で出る（uid もメールアドレスも出さない）。authorName の無い前の版の Plus の行は、
    // 自分の uid ならメールアドレス、ほかの人は uid のまま
    const { authorName: _own, ...withoutName } = fake.state.comments[0];
    fake.state.comments.push({ ...fake.state.comments[0], id: randomUUID(), author: 'someone-else', authorName: 'hanako.yamada', createdAt: new Date(Date.now() + 1000).toISOString() },
      { ...withoutName, id: randomUUID(), author: 'older-plus-member', createdAt: new Date(Date.now() + 2000).toISOString() },
      { ...withoutName, id: randomUUID(), createdAt: new Date(Date.now() + 3000).toISOString() });
    const withOther = await ok('listComments', { pageId: id });
    t.ok('ほかの人のコメントの投稿者は Plus の authorName（無ければ uid）', withOther.at(-3).author === 'hanako.yamada' && withOther.at(-2).author === 'older-plus-member'
      && !JSON.stringify(withOther.slice(-3, -1)).includes('someone-else'));
    t.ok('authorName の無い前の版の Plus の行は、自分のものだけメールアドレスで出る', withOther.at(-1).author === 'user-1@example.com');
    // 名前を変えた後の読み出しは、過去のコメントも新しい名前で出る（書いたときの名前を固めない）
    fake.state.commentAuthorName = 'Hana';
    for (const row of fake.state.comments.filter(comment => comment.authorName === 'Hanako Yamada')) row.authorName = 'Hana';
    t.ok('名前を変えると過去の自分のコメントも新しい名前で出る',
      (await ok('listComments', { pageId: id })).filter(comment => comment.author === 'Hana').length === 3);
    const resolved = await ok('resolveComment', { pageId: id, id: ranged.id, resolved: true });
    t.ok('コメントの解決が Plus に届く', typeof resolved.resolvedAt === 'string' && (await ok('listComments', { pageId: id }))
      .find(comment => comment.id === ranged.id).resolvedAt === resolved.resolvedAt);

    // データベースの一覧と添付ファイル
    const databases = await ok('listDatabases', {});
    t.ok('データベースの一覧は、Plus のページの木の kind が database のもの', databases.length === 1 && databases[0].id === databaseId
      && databases[0].kind === 'database');

    // propertyKinds 3 の列: 関係（ほかのデータベースへ・双方向）・集計・URL・ファイル・作成日時。画面の列の形を Plus の入力の名前にして送る
    const clientsId = randomUUID();
    await ok('createDatabase', { id: clientsId, parentId: null, requestId: randomUUID(), title: '顧客', inline: false,
      views: [{ id: randomUUID(), name: '表', kind: 'table' }] });
    const client = await ok('createRow', { databaseId: clientsId, title: '山田商事', requestId: randomUUID() });
    const kindsBefore = await ok('getDatabase', { id: databaseId });
    const relScreen = randomUUID(), pairScreen = randomUUID(), rollScreen = randomUUID(), urlScreen = randomUUID();
    const fileScreen = randomUUID(), createdScreen = randomUUID();
    const kindsMark = marker();
    const withKinds = await ok('saveDatabase', { id: databaseId, ifRevision: kindsBefore.revision, views: kindsBefore.views,
      properties: [...kindsBefore.properties,
        { id: relScreen, name: '顧客', kind: 'relation', databaseId: clientsId, multiple: true, pairedPropertyId: pairScreen, pairedName: '案件' },
        { id: rollScreen, name: '顧客数', kind: 'rollup', relationId: relScreen, operation: 'count' },
        { id: urlScreen, name: 'リンク', kind: 'url' }, { id: fileScreen, name: '資料', kind: 'file' },
        { id: createdScreen, name: '作成日時', kind: 'created_time' }] });
    const [addRelation, addRollup, addUrl, addFile, addCreated] = writesSince(kindsMark);
    const relId = withKinds.ids[relScreen], rollId = withKinds.ids[rollScreen], fileId = withKinds.ids[fileScreen];
    t.ok('関係の列は、先を targetDatabaseId（databaseId は変えるデータベース）・multiple・もう片方（pairedPropertyId・pairedName）で送る',
      writesSince(kindsMark).length === 5 && addRelation.operation === 'addProperty' && addRelation.body.kind === 'relation'
      && addRelation.body.targetDatabaseId === clientsId && addRelation.body.databaseId === databaseId && addRelation.body.multiple === true
      && addRelation.body.pairedPropertyId === pairScreen && addRelation.body.pairedName === '案件');
    t.ok('同じ保存で足した関係を読む集計は、Plus が付けた関係の列の id（relationId）と operation で送る（count は propertyId なし）',
      addRollup.body.kind === 'rollup' && addRollup.body.relationId === relId && relId !== relScreen && addRollup.body.operation === 'count'
      && !('propertyId' in addRollup.body));
    t.ok('URL・ファイル・作成日時の列は、種類だけの addProperty で足せる',
      [addUrl, addFile, addCreated].map(item => item.body.kind).join() === 'url,file,created_time'
      && [addUrl, addFile, addCreated].every(item => Object.keys(item.body).filter(key => !['version', 'scope', 'propertyKinds'].includes(key))
        .sort().join() === 'databaseId,ifRevision,kind,name'));
    const clientsDefinition = () => fake.withStore(store => store.getDatabase({ id: clientsId }));
    t.ok('双方向の関係は、関係の先のデータベースにもう片方（pairedName の名前）ができる',
      clientsDefinition().properties.some(property => property.kind === 'relation' && property.name === '案件' && property.databaseId === databaseId));
    const rowVersionKinds = fake.withStore(store => store.getRow({ id: row.id }).version);
    const fileBytes = Buffer.from('memo').toString('base64');
    // 添付の上げ方は後の添付の試験で見る。ここでは Plus に置いた添付をファイルの列が指す
    const memo = fake.withStore(store => store.addAttachment({ requestId: randomUUID(), pageId: row.id, name: 'memo.txt', mediaType: 'text/plain',
      bytes: fileBytes }));
    await ok('updateRow', { id: row.id, ifVersion: rowVersionKinds, cells: { [relId]: [client.id], [fileId]: [memo.id] }, requestId: randomUUID() });
    const kindsTable = (await ok('getDatabase', { id: databaseId })).views.find(view => view.kind === 'table');
    const kindsView = await ok('getView', { databaseId, viewId: kindsTable.id });
    const kindsRow = kindsView.rows.find(item => item.id === row.id);
    t.ok('ほかのデータベースの関係の先の名前（relatedTitles）とファイルの列の添付（files）が、Plus の答えから画面に届く',
      kindsRow?.values[relId]?.value?.join() === client.id && kindsView.relatedTitles[client.id] === '山田商事'
      && kindsView.relatedTitles[row.id] === kindsRow.title && kindsView.files[memo.id]?.name === 'memo.txt');
    t.ok('集計の値は Plus が計算する', kindsRow.values[rollId]?.value === 1);
    const kindsRowRead = await ok('getRow', { id: row.id });
    t.ok('行を開いたとき（getRow）も、関係の先の名前とファイルの添付が届く',
      kindsRowRead.relatedTitles?.[client.id] === '山田商事' && kindsRowRead.files?.[memo.id]?.name === 'memo.txt');

    // 今ある関係・集計の設定の変更は、同じ種類のまま changeProperty。画面が知らない pairedPropertyId を落としても、もう片方は保つ
    const kindsNow = await ok('getDatabase', { id: databaseId });
    const keepMark = marker();
    await ok('saveDatabase', { id: databaseId, ifRevision: kindsNow.revision, views: kindsNow.views,
      properties: kindsNow.properties.map(({ pairedPropertyId, ...property }) => property) });
    t.ok('pairedPropertyId を持たない（知らない）画面の保存は、何も変えない', !writesSince(keepMark).length);
    const rollupMark = marker();
    await ok('saveDatabase', { id: databaseId, ifRevision: kindsNow.revision, views: kindsNow.views,
      properties: kindsNow.properties.map(property => property.id === rollId ? { ...property, operation: 'count_values', propertyId: 'title' } : property) });
    const [changeRollup] = writesSince(rollupMark);
    t.ok('集計の計算を変えると、changeProperty（relationId・operation・propertyId つき）1 回で届く',
      writesSince(rollupMark).length === 1 && changeRollup.operation === 'changeProperty' && changeRollup.body.kind === 'rollup'
      && changeRollup.body.propertyId === rollId && changeRollup.body.relationId === relId && changeRollup.body.operation === 'count_values'
      && changeRollup.body.targetPropertyId === 'title'
      && fake.withStore(store => store.getDatabase({ id: databaseId })).properties.find(property => property.id === rollId)?.propertyId === 'title');
    const unpairBase = await ok('getDatabase', { id: databaseId });
    const unpairMark = marker();
    await ok('saveDatabase', { id: databaseId, ifRevision: unpairBase.revision, views: unpairBase.views,
      properties: unpairBase.properties.map(property => property.id === relId ? { ...property, pairedPropertyId: null } : property) });
    const [unpair] = writesSince(unpairMark);
    t.ok('pairedPropertyId: null は、もう片方を外す changeProperty（先と multiple はそのまま）になり、関係の先のもう片方が消える',
      writesSince(unpairMark).length === 1 && unpair.body.kind === 'relation' && unpair.body.targetDatabaseId === clientsId
      && unpair.body.multiple === true && !('pairedPropertyId' in unpair.body)
      && !clientsDefinition().properties.some(property => property.name === '案件'));
    const badKinds = await ok('getDatabase', { id: databaseId });
    const badMark = marker();
    const noTarget = await call('saveDatabase', { id: databaseId, ifRevision: badKinds.revision, views: badKinds.views,
      properties: [...badKinds.properties, { id: randomUUID(), name: '先なし', kind: 'relation', multiple: true }] });
    const noField = await call('saveDatabase', { id: databaseId, ifRevision: badKinds.revision, views: badKinds.views,
      properties: [...badKinds.properties, { id: randomUUID(), name: '列なし', kind: 'rollup', relationId: relId, operation: 'sum' }] });
    t.ok('先の無い関係・集める列の無い集計は、何も書かずに 400 INVALID',
      noTarget.status === 400 && noTarget.body.code === 'INVALID' && noField.status === 400 && noField.body.code === 'INVALID'
      && !writesSince(badMark).length);
    fake.state.atomicDefinition = true;
    const atomicBase = await ok('getDatabase', { id: databaseId });
    const atomicColumn = randomUUID();
    const atomicDraft = { id: databaseId, ifRevision: atomicBase.revision, requestId: randomUUID(), views: atomicBase.views,
      properties: [...atomicBase.properties, { id: atomicColumn, name: '一括保存', kind: 'text' }] };
    const atomicMark = marker();
    const atomicSaved = await ok('saveDatabase', atomicDraft);
    const atomicWrites = fake.state.operations.slice(atomicMark);
    t.ok('新しい Plus には識別子と版を保って定義を 1 回送る',
      atomicSaved.properties.some(property => property.id === atomicColumn) && atomicWrites.length === 1
      && atomicWrites[0].operation === 'saveDefinition' && atomicWrites[0].body.requestId === atomicDraft.requestId
      && atomicWrites[0].body.propertyKinds === undefined);
    const atomicConflictMark = marker();
    const atomicConflict = await call('saveDatabase', { ...atomicDraft, requestId: randomUUID() });
    t.ok('定義の版が競合しても旧経路へ切り替えない',
      atomicConflict.status === 409 && fake.state.operations.slice(atomicConflictMark).map(item => item.operation).join() === 'saveDefinition');
    fake.state.atomicDefinition = false;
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

    // ブロックを外す（ファイルはどのブロックにも使われなくなったときだけごみ箱へ）・ごみ箱から戻す:
    // Plus の Bearer で POST .../sharing/attachments/{id}/release と POST /storage/restore。あとの試験が参照する添付には触れない
    const attach = async name => ok('addAttachment', { id: randomUUID(), pageId: id, name, mediaType: 'text/plain', bytes: Buffer.from(name).toString('base64') });
    const trashMe = await attach('消す.txt');
    const trashed = await call('deleteAttachment', { id: trashMe.id, pageId: id });
    const releaseSent = sent('attachment.release').at(-1);
    t.ok('ブロックを外すと、Plus の POST .../pages/{pageId}/sharing/attachments/{id}/release（個人の範囲）へ Bearer で届く。使うブロックが無ければ { trashed: true }',
      trashed.status === 200 && JSON.stringify(trashed.body) === '{"trashed":true}' && releaseSent.id === trashMe.id && releaseSent.pageId === id
      && releaseSent.tenant === fake.state.tenantId && releaseSent.workspace === fake.state.workspaceId && /^Bearer /.test(releaseSent.authorization)
      && fake.state.storage.trashed.has(trashMe.id));
    const shared = await attach('二つで使う.txt');
    const sharedBlock = () => ({ type: 'file', attrs: { blockId: randomUUID(), attachmentId: shared.id, name: '二つで使う.txt' }, content: [] });
    const putBlock = async block => call('editBlocks', { id, ifRevision: (await ok('getPage', { id })).revision, edits: [{ type: 'insert', at: 0, block }] });
    const [copyA, copyB] = [sharedBlock(), sharedBlock()];
    assert.equal((await putBlock(copyA)).status, 200);
    assert.equal((await putBlock(copyB)).status, 200);
    const dropBlock = async block => call('editBlocks', { id, ifRevision: (await ok('getPage', { id })).revision, edits: [{ type: 'delete', blockId: block.attrs.blockId }] });
    assert.equal((await dropBlock(copyA)).status, 200);
    const stays = await call('deleteAttachment', { id: shared.id, pageId: id });
    t.ok('同じ添付を指すブロックがほかに残っていれば、ファイルはごみ箱へ移さない（{ trashed: false }）',
      stays.status === 200 && JSON.stringify(stays.body) === '{"trashed":false}' && !fake.state.storage.trashed.has(shared.id));
    assert.equal((await dropBlock(copyB)).status, 200);
    const last = await call('deleteAttachment', { id: shared.id, pageId: id });
    t.ok('最後のブロックを外したときに初めてごみ箱へ移す（{ trashed: true }）', last.status === 200 && last.body.trashed === true && fake.state.storage.trashed.has(shared.id));
    const goneAlready = await call('deleteAttachment', { id: shared.id, pageId: id });
    t.ok('もうごみ箱にあるファイルは Plus が知らない（404 NOT_FOUND）。誤りの code をそのまま画面へ返す', goneAlready.status === 404 && goneAlready.body.code === 'NOT_FOUND');
    fake.state.storage.trashPurged = { files: 2, bytes: 8192 };
    const purgeMe = await attach('古いごみ箱.txt');
    const purged = await call('deleteAttachment', { id: purgeMe.id, pageId: id });
    t.ok('ごみ箱が容量を超えて古いファイルが消えたとき（Plus は { trashed: true, trashPurged }）は、その本文を読んで { trashed, trashPurged: { files, bytes } } を返す',
      purged.status === 200 && purged.body.trashed === true && purged.body.trashPurged?.files === 2 && purged.body.trashPurged.bytes === 8192
      && fake.state.storage.trashPurged === null);
    fake.state.storage.trashPurged = { files: 'many', bytes: -1 };
    const odd = await call('deleteAttachment', { id: (await attach('形が違う.txt')).id, pageId: id });
    fake.state.storage.trashPurged = null;
    t.ok('trashPurged の形が合わない 200 は読み捨てて { trashed } だけにする（件数が数でなければ知らせに足さない）',
      odd.status === 200 && JSON.stringify(odd.body) === '{"trashed":true}');
    const noDeletePage = await call('deleteAttachment', { id: trashMe.id });
    const noDeleteId = await call('deleteAttachment', { pageId: id });
    t.ok('pageId・id の無い削除は Plus へ送らず 400 INVALID', noDeletePage.body.code === 'INVALID' && noDeleteId.body.code === 'INVALID'
      && sent('attachment.release').length === 6);
    const fileRestored = await call('restoreAttachment', { ids: [trashMe.id] });
    const restoreSent = sent('storage.restore').at(-1);
    t.ok('ごみ箱から戻すと、POST /storage/restore { ids } へ Bearer で届き、{ restored, restoredBytes, usage } を返す',
      fileRestored.status === 200 && fileRestored.body.restored === 1 && fileRestored.body.restoredBytes === Buffer.byteLength('消す.txt')
      && fileRestored.body.usage?.limitBytes === fake.state.storage.usage.limitBytes && JSON.stringify(restoreSent.body) === JSON.stringify({ ids: [trashMe.id] })
      && /^Bearer /.test(restoreSent.authorization) && !fake.state.storage.trashed.has(trashMe.id));
    const noIds = await call('restoreAttachment', { ids: [] });
    const tooMany = await call('restoreAttachment', { ids: Array.from({ length: 101 }, () => randomUUID()) });
    t.ok('ids が空・101 件以上の戻す要求は Plus へ送らず 400 INVALID', noIds.body.code === 'INVALID' && tooMany.body.code === 'INVALID'
      && sent('storage.restore').length === 1);
    fake.state.storage.usage.usedBytes = fake.state.storage.usage.limitBytes;
    const full = await call('restoreAttachment', { ids: [purgeMe.id] });
    fake.state.storage.usage.usedBytes = 0;
    t.ok('容量が足りないと 413 QUOTA_EXCEEDED（workspace_storage_limit）。Plus の message は detail に残り、ファイルはごみ箱のまま',
      full.status === 413 && full.body.code === 'QUOTA_EXCEEDED' && full.body.message === 'workspace_storage_limit'
      && full.body.detail === '保存容量が足りないため、ごみ箱のファイルを戻せません。不要なファイルを消すか、容量を追加してください。'
      && fake.state.storage.trashed.has(purgeMe.id));
    fake.state.stage = 'read';
    const readOnlyDelete = await call('deleteAttachment', { id: trashMe.id, pageId: id });
    fake.state.stage = 'write';
    t.ok('書けない状態の Plus への添付の削除は 403 FORBIDDEN', readOnlyDelete.status === 403 && readOnlyDelete.body.code === 'FORBIDDEN');

    // 新しい 6 種類（画像・ファイル・Mermaid・Markdown の表・リンクしたビュー・子ページ）: 画面と同じ形で書くと Plus に届き、読み直しても同じ
    const insertBlock = async block => call('editBlocks', { id, ifRevision: (await ok('getPage', { id })).revision, edits: [{ type: 'insert', at: 0, block }] });
    const inserted6 = async (label, block) => {
      const result = await insertBlock(block);
      assert.equal(result.status, 200, label + ': ' + JSON.stringify(result.body));
      const found = (await ok('getPage', { id })).blocks.find(item => item.attrs?.blockId === block.attrs.blockId);
      assert.ok(found, label + ' が読み直せない');
      return found;
    };
    const mermaid = await inserted6('Mermaid', { type: 'mermaid', attrs: { blockId: randomUUID() }, content: [{ type: 'text', text: 'graph TD; A-->B' }] });
    t.ok('Mermaid（元の文章つき）を本文に書いて読み直せる', mermaid.type === 'mermaid' && JSON.stringify(mermaid.content).includes('A-->B'));
    const table = await inserted6('表', { type: 'markdownTable', attrs: { blockId: randomUUID(), header: ['項目', '内容'], rows: [['', '']], align: [null, null] } });
    t.ok('Markdown の表（header・rows・align）を本文に書いて読み直せる',
      table.type === 'markdownTable' && table.attrs.header.join() === '項目,内容' && table.attrs.rows.length === 1 && table.attrs.align.length === 2);
    const image = await inserted6('画像', { type: 'image', attrs: { blockId: randomUUID(), attachmentId: uploaded.id, name: uploaded.name, alt: uploaded.name }, content: [] });
    const file = await inserted6('ファイル', { type: 'file', attrs: { blockId: randomUUID(), attachmentId: uploaded.id, name: uploaded.name, alt: uploaded.name }, content: [] });
    t.ok('画像・ファイルのブロック（上げた添付の id を指す）を本文に書いて読み直せる', image.type === 'image' && file.type === 'file' && image.attrs.attachmentId === uploaded.id);
    const longName = await ok('addAttachment', { id: randomUUID(), pageId: id, name: 'あ'.repeat(300) + '.txt', mediaType: 'text/plain', bytes: Buffer.from('x').toString('base64') });
    const longFile = await inserted6('長い名前のファイル', { type: 'file', attrs: { blockId: randomUUID(), attachmentId: longName.id, name: longName.name, alt: longName.name }, content: [] });
    t.ok('長い名前（300 字）の添付は Plus が 180 字に縮めて返し、画面はその名前をブロックに書く（ページ形式の 256 字の上限を超えない）',
      longName.name.length === 180 && longFile.attrs.name === longName.name);
    const view = definitionOf().views[0];
    const linked = await inserted6('リンクしたビュー', { type: 'databaseView', attrs: { blockId: randomUUID(), databaseId, viewId: view.id, display: 'linked' }, content: [] });
    t.ok('リンクしたビュー（databaseView、display: linked）を本文に書いて読み直せる', linked.type === 'databaseView' && linked.attrs.databaseId === databaseId && linked.attrs.display === 'linked');
    const grandchild = await ok('createPage', { id: randomUUID(), parentId: id, requestId: randomUUID(), title: '' });
    const childPage = await inserted6('子ページ', { type: 'childPage', attrs: { blockId: randomUUID(), pageId: grandchild.id }, content: [] });
    t.ok('子ページのブロック（pageId）を本文に書いて読み直せる', childPage.type === 'childPage' && childPage.attrs.pageId === grandchild.id);

    // 取り決めの断り方: 形の誤り・持たない属性・読めない参照は 400 INVALID で断られ、本文は変わらない
    const revisionBefore = (await ok('getPage', { id })).revision;
    // 読めない参照（reference）の断りだけ、message が invalid_reference で返る（画面が「リンク先が見つからない」と伝える。形の誤りと分ける）
    const refused = async (label, block, reference = false) => {
      const result = await insertBlock(block);
      t.ok(label + ' は 400 INVALID で断られ、本文は変わらない', result.status === 400 && result.body.code === 'INVALID' && (await ok('getPage', { id })).revision === revisionBefore
        && (result.body.message === 'invalid_reference') === reference);
    };
    await refused('上げていない添付を指す画像', { type: 'image', attrs: { blockId: randomUUID(), attachmentId: randomUUID(), name: 'x.png', alt: 'x.png' }, content: [] }, true);
    await refused('添付の id も url も無い画像', { type: 'image', attrs: { blockId: randomUUID(), name: 'x.png' }, content: [] });
    await refused('256 字を超える名前のファイル', { type: 'file', attrs: { blockId: randomUUID(), attachmentId: uploaded.id, name: 'あ'.repeat(257), alt: 'x' }, content: [] });
    await refused('取り決めに無い属性を持つ画像', { type: 'image', attrs: { blockId: randomUUID(), attachmentId: uploaded.id, width: 100 }, content: [] });
    await refused('行の長さが header と違う表', { type: 'markdownTable', attrs: { blockId: randomUUID(), header: ['a', 'b'], rows: [['1']], align: [null, null] } });
    await refused('無いデータベースを指すリンクしたビュー', { type: 'databaseView', attrs: { blockId: randomUUID(), databaseId: randomUUID(), viewId: randomUUID(), display: 'linked' }, content: [] }, true);
    await refused('無いビューを指すリンクしたビュー', { type: 'databaseView', attrs: { blockId: randomUUID(), databaseId, viewId: randomUUID(), display: 'linked' }, content: [] }, true);
    await refused('無いページを指す子ページ', { type: 'childPage', attrs: { blockId: randomUUID(), pageId: randomUUID() }, content: [] }, true);
    // sharedPage.references: 本文のブロックが指す先の名前・大きさを、中継は落とさず画面へ渡す（中身のバイトは付かない）。読めない先は null
    const withReferences = await ok('getPage', { id });
    const entries = withReferences.references;
    t.ok('getPage は Plus の references（添付の名前・種類・大きさ、ページとデータベースの名前、ビューの名前）を画面へそのまま渡す。本文の snapshot は渡さない',
      entries?.attachments[uploaded.id]?.name === uploaded.name && entries.attachments[uploaded.id].mediaType === 'image/png'
      && Number.isInteger(entries.attachments[uploaded.id].size) && !('bytes' in entries.attachments[uploaded.id]) && !('content' in entries.attachments[uploaded.id])
      && typeof entries.pages[grandchild.id]?.title === 'string'
      && typeof entries.databases[databaseId]?.title === 'string' && typeof entries.databases[databaseId].views[view.id] === 'string'
      && !('snapshot' in withReferences));
    fake.state.hiddenReferences.add(uploaded.id).add(databaseId);
    const hiddenEntries = (await ok('getPage', { id })).references;
    fake.state.hiddenReferences.clear();
    t.ok('在るが読めない添付とデータベースは、references で null になる（名前も大きさも渡らない）。読める先はそのまま',
      hiddenEntries.attachments[uploaded.id] === null && hiddenEntries.databases[databaseId] === null && typeof hiddenEntries.pages[grandchild.id]?.title === 'string');
    // 参照は新しく書くときだけ確かめる: 指す先のページを消したあとも、そのページ（本文）は書き続けられる
    await ok('deletePage', { id: grandchild.id, ifRevision: (await ok('getPage', { id: grandchild.id })).revision });
    const afterDelete = await insertBlock(paragraph('消したあとも書ける'));
    t.ok('子ページのブロックが指す先を消しても、そのページの本文は書き続けられる', afterDelete.status === 200);
    t.ok('消したページは references で null になる（ごみ箱の先も読めない先と区別しない）。ブロックは本文に残る',
      (await ok('getPage', { id })).references.pages[grandchild.id] === null
      && (await ok('getPage', { id })).blocks.some(item => item.type === 'childPage' && item.attrs.pageId === grandchild.id));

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
      'importWorkspace', 'backlinks'].map(operation => call(operation, {})));
    t.ok('取り込み・書き出し・被リンクは 501 UNSUPPORTED（画面は capabilities で入口を出さない・呼ばない）',
      unsupportedKinds.every(result => result.status === 501 && result.body.code === 'UNSUPPORTED'));

    // 古い Plus（画面の id を使わない）: 作ったものを片付けて、使えないと返す
    const count = () => fake.withStore(store => store.listPages({ all: true }).length);
    const pagesBefore = count();
    fake.state.honorIds = false;
    const old = await call('createPage', { id: randomUUID(), parentId: null, requestId: randomUUID(), title: '' });
    fake.state.honorIds = true;
    t.ok('画面の id を使わない古い Plus には書かない（作られたページは片付けて 503 UNAVAILABLE）',
      old.status === 503 && old.body.code === 'UNAVAILABLE' && count() === pagesBefore);

    // ホスト（画面の POST /workspace-data/<op>）から。個人 1 つなら一覧は 1 件、組織を足すと選べて、保管はホストの dataDir に残る
    const hostList = await ok('workspaces', {});
    t.ok('ホスト経由: ワークスペースが 1 つなら一覧は個人の 1 件', hostList.items.length === 1 && hostList.items[0].group === 'personal'
      && hostList.current === fake.state.tenantId);
    const team = fake.addWorkspace({ name: 'Team', role: 'owner' });
    const switched = await ok('selectWorkspace', { id: team.tenantId });
    t.ok('ホスト経由: 組織を選ぶと、その所のページ・データベースを読み、選びがホストの dataDir に保管される',
      switched.current === team.tenantId && (await ok('listPages', { all: true })).length === 0
      && JSON.parse(fs.readFileSync(path.join(dataDir, 'plus-workspace.json'), 'utf8')).tenantId === team.tenantId);
    const unknownSwitch = await call('selectWorkspace', { id: randomUUID() });
    t.ok('ホスト経由: 一覧に無い所を選ぶと 404 NOT_FOUND', unknownSwitch.status === 404 && unknownSwitch.body.code === 'NOT_FOUND');
    await ok('selectWorkspace', { id: fake.state.tenantId });
    fake.removeWorkspace(team.tenantId);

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
