import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as Y from 'yjs';
import { createPlusClient, PlusError } from '../../core/plus/client.mjs';
import { createCallPages } from '../../core/call/pages.mjs';
import { createPlusWorkspacePages, relayErrorOf } from '../../core/plus/workspace-pages.mjs';
import { createWorkspaceOperations } from '../../core/plus/workspace.mjs';
import { registry } from '../../core/ops/index.mjs';
import { conversationWorkspaceOfTenant, createLastConversations, createWorkspaceSelection } from '../../core/plus/workspace-selection.mjs';
import { tenantKind } from '../../web/workspace-key.mjs';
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
  // GET /v1/account の答え（表示名を含む）。偽の Plus はこの試験の券から uid を読めないので、ここで返す
  let profile = { uid: 'user-1', email: 'user@example.com', status: 'plus' };
  const session = { status: async () => account, client: { request: (method, requestPath, options) => failing.has(requestPath)
    ? Promise.reject(new PlusError({ status: 503, code: 'unavailable' }))
    : requestPath === '/v1/account' ? Promise.resolve(profile) : real.request(method, requestPath, options) } };
  // ワークスペースごとの前の会話。起こし直しは、ファイルから読み直す新しい保管で確かめる
  const lastFile = path.join(root, 'workspace-last.json');
  let last = createLastConversations({ file: lastFile });
  // 切り替えの後にホストが受け取る知らせ（画面の一覧の取り直しの合図）
  const switches = [];
  const relay = () => createPlusWorkspacePages({ session, dataDir: root, selection: createWorkspaceSelection({ file }), lastConversation: id => last.get(id),
    onSwitch: switched => switches.push(switched) });
  const code = async promise => promise.then(() => undefined, error => relayErrorOf(error).code);
  try {
    let pages = relay();
    const only = await pages.run('workspaces', {});
    t.ok('ワークスペースが 1 つだけなら、一覧は個人の 1 件（key は uid と tenant の組）',
      only.items.length === 1 && only.items[0].id === fake.state.tenantId && only.items[0].group === 'personal'
      && only.current === fake.state.tenantId && only.key === 'user-1:' + fake.state.tenantId && only.email === 'user@example.com'
      && !Object.hasOwn(only, 'displayName'));

    // 個人の所の頭文字に使う表示名。ブラウザー版と同じく、表示名があれば渡し、無い・使えない・読めないときはメールだけ
    profile = { ...profile, displayName: '  Hanako Yamada ' };
    const named = await pages.run('workspaces', {});
    t.ok('Plus のアカウントに表示名があれば、一覧に表示名（前後の空白を落とす）とメールの両方が載る',
      named.displayName === 'Hanako Yamada' && named.email === 'user@example.com');
    profile = { ...profile, displayName: 'x'.repeat(41) };
    const tooLong = await pages.run('workspaces', {});
    profile = { ...profile, uid: 'user-2', displayName: 'Taro Suzuki' };
    const otherUser = await pages.run('workspaces', {});
    profile = { uid: 'user-1', email: 'user@example.com', status: 'plus', displayName: 'Hanako Yamada' };
    failing.add('/v1/account');
    const unreadable = await pages.run('workspaces', {});
    failing.clear();
    t.ok('表示名が長すぎる・別の人のアカウントの答え・アカウントが読めないときは、表示名を載せず一覧は出す（頭文字はメール）',
      [tooLong, otherUser, unreadable].every(list => !Object.hasOwn(list, 'displayName') && list.email === 'user@example.com'
        && list.items.length === 1));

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
      selected.current === acme.tenantId && selected.key === 'user-1:' + acme.tenantId && typeof selected.switchId === 'number'
      && (await pages.run('workspaces', {})).current === acme.tenantId);
    t.ok('切り替えが通った後、選んだ所・種類・前の会話（まだ無ければ null）をホストに知らせる（画面が一覧を読み直す合図）',
      switches.at(-1)?.tenantId === acme.tenantId && switches.at(-1)?.kind === 'organization'
      && Object.hasOwn(switches.at(-1) ?? {}, 'lastSessionId') && switches.at(-1)?.lastSessionId === null
      && switches.at(-1)?.switchId === selected.switchId);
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
    t.ok('保管したファイルは tenant の id・種類と uid だけ（秘密を入れない）',
      JSON.stringify(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))).sort()) === JSON.stringify(['kind', 'tenantId', 'uid', 'version'])
      && JSON.parse(fs.readFileSync(file, 'utf8')).tenantId === acme.tenantId && JSON.parse(fs.readFileSync(file, 'utf8')).kind === 'organization');
    t.ok('組織を選んでいる間、会話・bot に付けるワークスペースはその tenant の id（別の人には付けない）',
      createWorkspaceSelection({ file }).conversationWorkspace('user-1') === acme.tenantId
      && createWorkspaceSelection({ file }).conversationWorkspace(null) === null);

    const workspace = createWorkspaceOperations({ session, placeStatus: () => ({ current: { kind: 'plus' } }),
      local: () => { throw new Error('Must not open unmigrated pages'); }, workspaceOf: async () => 'personal' });
    const actor = { by: 'agent', via: 'mcp', sessionId: 'bot-session' };
    const invoke = (op, input) => registry.invoke(actor, 'workspace.' + op, input, {
      workspace, modeOf: async () => ({ scope: 'workspace', autonomy: 'ask' }),
      approve: async (request) => { approval = request; return { pending: true, requestId: 'approval' }; },
    });
    let approval;
    const personalPages = await invoke('get', { action: { operation: 'listPages' } });
    t.ok('Plus の一覧だけを読み、未移行の PC のページを開かない', personalPages.ok && personalPages.result.every(row => row.place === 'plus'));
    const workspaces = await invoke('listWorkspaces', {});
    t.ok('Bot discovers its member organizations without changing the screen selection',
      workspaces.result?.items.some(item => item.id === beta.tenantId) && !Object.hasOwn(workspaces.result, 'email')
      && (await pages.run('workspaces', {})).current === acme.tenantId);
    const insert = { operation: 'editBlocks', id: orgPage.id, edits: [
      { type: 'insert', at: 0, block: { type: 'heading', attrs: { blockId: randomUUID(), level: 2 }, content: [{ type: 'text', text: '見出し' }] } },
      { type: 'insert', at: 1, block: { type: 'markdownTable', attrs: { blockId: randomUUID(), header: ['項目'], rows: [['値']], align: [null] } } },
    ] };
    const pending = await invoke('edit', { workspaceId: acme.tenantId, action: insert });
    t.ok('Structured page changes wait for approval', pending.pending === true &&
      !(await pages.run('getPage', { id: orgPage.id })).blocks.some(block => block.type === 'markdownTable'));
    const saved = await approval?.proceed();
    const read = await invoke('get', { workspaceId: acme.tenantId, action: { operation: 'getPage', id: orgPage.id } });
    t.ok('The screen and the agent read the same heading and table', saved?.ok &&
      read.result?.blocks.some(block => block.type === 'heading') &&
      read.result?.blocks.some(block => block.type === 'markdownTable' && block.attrs.rows[0][0] === '値') &&
      (await pages.run('getPage', { id: orgPage.id })).blocks.some(block => block.type === 'markdownTable'));
    const forbiddenRead = await invoke('get', { workspaceId: randomUUID(), action: { operation: 'listPages' } });
    const forbiddenWrite = await invoke('edit', { workspaceId: guest.tenantId,
      action: { operation: 'createPage', title: 'Guest write', requestId: randomUUID() } });
    t.ok('A non-member workspace is refused, and a guest cannot create a page',
      forbiddenRead.code === 'WORKSPACE_FORBIDDEN' && forbiddenWrite.pending &&
      (await approval?.proceed())?.code === 'WORKSPACE_FORBIDDEN');
    t.ok('The read operation cannot invoke workspace changes',
      !(await invoke('get', { workspaceId: acme.tenantId, action: { operation: 'createPage', title: 'Invalid' } })).ok);

    const edit = async action => {
      const queued = await invoke('edit', { workspaceId: acme.tenantId, action });
      assert.equal(queued.pending, true);
      const reply = await approval.proceed();
      assert.equal(reply.ok, true, reply.error);
      return reply.result;
    };
    const databaseId = randomUUID();
    await edit({ operation: 'createDatabase', id: databaseId, title: 'Agent database', requestId: randomUUID() });
    const definition = await pages.run('getDatabase', { id: databaseId });
    const row = await edit({ operation: 'createRow', databaseId, title: 'Before', requestId: randomUUID() });
    await edit({ operation: 'updateRow', id: row.id, ifVersion: row.version, title: 'After', requestId: randomUUID() });
    const view = await invoke('get', { workspaceId: acme.tenantId,
      action: { operation: 'getView', databaseId, viewId: definition.views[0].id } });
    t.ok('The agent can create a database and edit a row through the screen operations',
      view.result?.rows.some(item => item.id === row.id && item.title === 'After') &&
      (await pages.run('getRow', { id: row.id })).title === 'After');
    const attachmentId = randomUUID();
    const attachment = await edit({ operation: 'addAttachment', id: attachmentId, pageId: orgPage.id,
      name: 'note.txt', mediaType: 'text/plain', bytes: 'dGVzdA==', requestId: attachmentId });
    t.ok('The screen can read a file attached by the agent', attachment.pageId === orgPage.id &&
      (await pages.run('getAttachment', { id: attachment.id, pageId: orgPage.id })).bytes === 'dGVzdA==');

    // 親のあるページを AI が作ると、画面と同じに親の本文へ子ページのブロックが入る（題は持たない。Plus は childPage の attrs.title を断る）
    const childRequest = randomUUID();
    const childId = randomUUID();
    const child = await edit({ operation: 'createPage', id: childId, parentId: orgPage.id, title: '子のページ', requestId: childRequest });
    const childBlocks = () => pages.run('getPage', { id: orgPage.id }).then(page => page.blocks.filter(block => block.type === 'childPage'));
    const placedChild = await childBlocks();
    t.ok('Plus: 親を指して作ったページは、親の本文の末尾に子ページのブロックとして入り、Plus のリンク（?workspace=）が返る',
      placedChild.length === 1 && placedChild[0].attrs.pageId === child.id && !Object.hasOwn(placedChild[0].attrs, 'title')
      && (await pages.run('getPage', { id: orgPage.id })).blocks.at(-1).attrs.pageId === child.id
      && child.link === '?workspace=' + encodeURIComponent(acme.tenantId) + '#pleiad/pages/' + child.id);
    await edit({ operation: 'createPage', id: childId, parentId: orgPage.id, title: '子のページ', requestId: childRequest });
    const topChild = await edit({ operation: 'createPage', parentId: orgPage.id, title: '先頭の子', blockAt: 0, requestId: randomUUID() });
    const afterBoth = await pages.run('getPage', { id: orgPage.id });
    t.ok('Plus: 同じ requestId で作り直しても子ページのブロックは 1 つのまま、blockAt を渡すとその位置に入る',
      afterBoth.blocks.filter(block => block.attrs?.pageId === child.id).length === 1 && afterBoth.blocks[0].attrs.pageId === topChild.id);
    const trashed = await pages.run('deletePage', { id: topChild.id, ifRevision: (await pages.run('getPage', { id: topChild.id })).revision });
    pages = relay();
    failing.add('/v1/workspace-page-sync/authorize');
    t.ok('親の同期失敗を成功扱いにしない', !!await code(pages.run('restorePage', { deletionId: trashed.deletionId })));
    pages = relay();
    const reloadTree = () => pages.run('listPages', { all: true, showInternal: true });
    t.ok('親の同期が失敗し続けても子は一覧に戻り、ごみ箱には残らない',
      (await reloadTree()).some(page => page.id === topChild.id)
      && !(await pages.run('listTrash', {})).some(entry => entry.pageIds.includes(topChild.id)));
    failing.delete('/v1/workspace-page-sync/authorize');
    pages = relay();
    await reloadTree();
    t.ok('中継の再起動後でも親の同じ位置に同じブロックが戻る',
      (await pages.run('getPage', { id: orgPage.id })).blocks[0]?.attrs.blockId === afterBoth.blocks[0].attrs.blockId);
    const readBack = await invoke('get', { workspaceId: acme.tenantId, action: { operation: 'getPage', id: child.id } });
    t.ok('Plus: getPage にも画面で開くリンクが付く',
      readBack.result?.link === '?workspace=' + encodeURIComponent(acme.tenantId) + '#pleiad/pages/' + child.id);

    const scopedWorkspace = createWorkspaceOperations({ session, workspaceOf: async () => acme.tenantId });
    const scopedList = await scopedWorkspace.list(actor.sessionId);
    t.ok('An organization-bound browser conversation stays within its organization', scopedList.items.length === 1 &&
      scopedList.current === acme.tenantId &&
      await code(scopedWorkspace.prepareScreen(actor.sessionId, beta.tenantId)) === 'WORKSPACE_FORBIDDEN');

    pages = relay();
    t.ok('ホストを起こし直しても（新しい中継と選択の保管）、同じ所を開く',
      (await pages.run('workspaces', {})).current === acme.tenantId
      && (await pages.run('listPages', { all: true })).some(page => page.title === 'Acme の資料'));

    // 古い版が plus-workspace.json を書き直して種類（kind）が落ちた: 分かるまで会話は個人に付け（安全な側）、一覧を読むと覚え直す
    fs.writeFileSync(file, JSON.stringify({ version: 1, uid: 'user-1', tenantId: acme.tenantId }) + '\n');
    const dropped = createWorkspaceSelection({ file });
    t.ok('種類の落ちた選びは「分からない」で、会話・bot は個人に付ける（選びそのものは残る）',
      dropped.unknownKind('user-1') && dropped.conversationWorkspace('user-1') === null && dropped.get('user-1') === acme.tenantId);
    await createPlusWorkspacePages({ session, selection: dropped }).run('workspaces', {});
    t.ok('一覧を読むと選んでいる所の種類を覚え直し、保管にも戻る',
      !dropped.unknownKind('user-1') && dropped.conversationWorkspace('user-1') === acme.tenantId
      && JSON.parse(fs.readFileSync(file, 'utf8')).kind === 'organization');

    // 前の会話: 一覧と切り替えの答えに、その所で前に開いていた会話が載る。次の起動でも同じ
    t.ok('前の会話を覚えていない所の答えには lastSessionId を載せない', !('lastSessionId' in await pages.run('workspaces', {})));
    last.set(acme.tenantId, 'conv-acme');
    last.set(null, 'conv-personal');
    last = createLastConversations({ file: lastFile });
    pages = relay();
    t.ok('ホストを起こし直しても、今の所（組織）の前の会話が一覧の答えに載る', (await pages.run('workspaces', {})).lastSessionId === 'conv-acme');
    const toPersonal = await pages.run('selectWorkspace', { id: fake.state.tenantId });
    t.ok('個人に切り替えると個人の前の会話が載り、会話に付けるワークスペースは個人（null）になる',
      toPersonal.lastSessionId === 'conv-personal' && JSON.parse(fs.readFileSync(file, 'utf8')).kind === 'personal'
      && createWorkspaceSelection({ file }).conversationWorkspace('user-1') === null);
    t.ok('切り替えの知らせにも、その所で前に開いていた会話が載る（画面が開き直せる）',
      switches.at(-1)?.tenantId === fake.state.tenantId && switches.at(-1)?.kind === 'personal' && switches.at(-1)?.lastSessionId === 'conv-personal');
    t.ok('組織に戻すと組織の前の会話が載る', (await pages.run('selectWorkspace', { id: acme.tenantId })).lastSessionId === 'conv-acme');

    // 素早く 2 回: 先の切り替えの範囲の読み込みを遅らせ、後の切り替えが先に終わっても、知らせは最後の 1 回だけ
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let held = false;
    const slowSession = { status: session.status, client: { request: async (method, requestPath, options) => {
      if (!held && requestPath === `/v1/tenants/${acme.tenantId}/workspace`) { held = true; await gate; }
      return session.client.request(method, requestPath, options);
    } } };
    const raced = [];
    const racePages = createPlusWorkspacePages({ session: slowSession, selection: createWorkspaceSelection({ file }),
      lastConversation: id => last.get(id), onSwitch: switched => raced.push(switched) });
    const first = racePages.run('selectWorkspace', { id: acme.tenantId });
    const second = racePages.run('selectWorkspace', { id: beta.tenantId });
    await second;
    release();
    await first;
    t.ok('切り替えの世代は起動の時刻から数える（ホストを起動し直しても 0 から数え直して、画面の覚えている世代より小さくならない）',
      raced[0].switchId > Date.now() - 24 * 60 * 60 * 1000, String(raced[0]?.switchId));
    t.ok('素早く 2 回切り替えたら、先の切り替えが後から返っても知らせは最後の 1 回だけ（古い答えで上書きしない）',
      raced.length === 1 && raced[0].tenantId === beta.tenantId && typeof raced[0].switchId === 'number'
      && JSON.parse(fs.readFileSync(file, 'utf8')).tenantId === beta.tenantId);

    // 一覧（GET /v1/tenants）の答えの順を入れ替える: 先の切り替えの一覧を遅らせ、後の切り替えが先に終わってから古い答えを返す。
    // 古い答えは選び（plus-workspace.json）も範囲（/workspace を開く呼び出し）も変えない
    let releaseTenants;
    const tenantsGate = new Promise(resolve => { releaseTenants = resolve; });
    let heldTenants = false;
    const opened = [];
    const slowTenantsSession = { status: session.status, client: { request: async (method, requestPath, options) => {
      if (!heldTenants && requestPath === '/v1/tenants?personalRead=1') { heldTenants = true; await tenantsGate; }
      if (requestPath.endsWith('/workspace')) opened.push(requestPath);
      return session.client.request(method, requestPath, options);
    } } };
    const racedTenants = [];
    const raceTenantPages = createPlusWorkspacePages({ session: slowTenantsSession, selection: createWorkspaceSelection({ file }),
      lastConversation: id => last.get(id), onSwitch: switched => racedTenants.push(switched) });
    const staleSwitch = raceTenantPages.run('selectWorkspace', { id: acme.tenantId });
    const latestSwitch = raceTenantPages.run('selectWorkspace', { id: beta.tenantId });
    await latestSwitch;
    releaseTenants();
    await staleSwitch;
    t.ok('一覧の答えが後から届いても、古い切り替えは選びも範囲も上書きしない（最後の切り替えが勝つ）',
      JSON.parse(fs.readFileSync(file, 'utf8')).tenantId === beta.tenantId
      && racedTenants.length === 1 && racedTenants[0].tenantId === beta.tenantId
      && opened.length === 1 && opened[0].includes(beta.tenantId));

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

    // 先の切り替えが選びを書いて範囲を読んでいる間に、後の切り替えが始まって失敗したら、どちらの選びも残さず、先の前の選びへ戻す
    {
      let releaseFirst;
      const firstGate = new Promise(resolve => { releaseFirst = resolve; });
      let reachFirst;
      const firstReached = new Promise(resolve => { reachFirst = resolve; });
      let heldFirst = false;
      const chainSession = { status: session.status, client: { request: async (method, requestPath, options) => {
        if (!heldFirst && requestPath === `/v1/tenants/${guest.tenantId}/workspace`) { heldFirst = true; reachFirst(); await firstGate; }
        return session.client.request(method, requestPath, options);
      } } };
      const chained = [];
      const chainPages = createPlusWorkspacePages({ session: chainSession, selection: createWorkspaceSelection({ file }),
        lastConversation: id => last.get(id), onSwitch: switched => chained.push(switched) });
      const before = JSON.parse(fs.readFileSync(file, 'utf8')).tenantId;
      const firstSwitch = chainPages.run('selectWorkspace', { id: guest.tenantId });
      await firstReached;
      failing.add(`/v1/tenants/${acme.tenantId}/workspace`);
      const lastSwitch = code(chainPages.run('selectWorkspace', { id: acme.tenantId }));
      t.ok('後の切り替えが失敗したら誤りを返す', await lastSwitch === 'UNAVAILABLE');
      failing.clear();
      releaseFirst();
      await firstSwitch.catch(() => null);
      t.ok('先の切り替えの選びも残さず、先の前の選びへ戻り、切り替えの知らせも出ない',
        JSON.parse(fs.readFileSync(file, 'utf8')).tenantId === before && chained.length === 0
        && (await chainPages.run('workspaces', {})).current === before,
        JSON.stringify({ before, now: JSON.parse(fs.readFileSync(file, 'utf8')).tenantId, chained }));
    }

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

    // 新しいワークスペースを作る: Plus に作って、そのまま選ぶ（名前の前後の空白は落とす）
    const making = relay();
    const created = await making.run('createWorkspace', { name: '  Seamth ' });
    const made = (await making.run('workspaces', {})).items.find(item => item.id === created.current);
    t.ok('作ると Plus に名前だけを送り、作った所が今の所になって保管される',
      fake.state.operations.filter(item => item.operation === 'tenant.create').at(-1)?.body.name === 'Seamth'
      && made?.name === 'Seamth' && made.group === 'organization' && made.writable === true
      && created.key === 'user-1:' + created.current && JSON.parse(fs.readFileSync(file, 'utf8')).tenantId === created.current);
    const tries = () => fake.state.operations.filter(item => item.operation === 'tenant.create').length;
    const before = tries();
    t.ok('名前が空白だけなら Plus に送らず 400 INVALID', await code(making.run('createWorkspace', { name: '   ' })) === 'INVALID' && tries() === before);
    fake.state.createFail = { status: 403, body: { error: { code: 'forbidden', message: 'plan' } } };
    t.ok('Plus が断ったら誤りを返し、選びは元のまま',
      await code(making.run('createWorkspace', { name: 'Other' })) === 'FORBIDDEN'
      && (await making.run('workspaces', {})).current === created.current && JSON.parse(fs.readFileSync(file, 'utf8')).tenantId === created.current);
    const fixed = createPlusWorkspacePages({ session, fixed: { uid: 'user-1', tenantId: created.current } });
    t.ok('1 つのワークスペースに結び付いた中継からは作らない（403 FORBIDDEN）',
      await code(fixed.run('createWorkspace', { name: 'Fixed' })) === 'FORBIDDEN' && tries() === before + 1);
    account = { signedIn: false };
    t.ok('ログアウト中に作ると 401 UNAUTHORIZED', await code(making.run('createWorkspace', { name: 'Out' })) === 'UNAUTHORIZED' && tries() === before + 1);
    account = { signedIn: true, uid: 'user-1', email: 'user@example.com' };

    // 契約が終わって読むだけの期間: 個人は、読める期限つきで一覧に残り、起動し直した後も読める。書く入口は出さない
    {
      const until = '2027-01-22T00:00:00.000Z', reading = relay();
      const agent = createWorkspaceOperations({ session, placeStatus: () => ({ current: { kind: 'plus' } }), workspaceOf: async () => 'personal' });
      const personal = async () => (await reading.run('workspaces', {})).items.find(item => item.kind === 'personal');
      await reading.run('selectWorkspace', { id: fake.state.tenantId });
      fake.primary.deleteAt = until;
      const restarted = relay();
      const listed = await personal(), screen = await agent.prepareScreen('conversation', undefined, 'plus');
      t.ok('読むだけの期間の個人は、読める期限つき・書けない所として一覧に載る', listed?.id === fake.state.tenantId && listed.writable === false && listed.deleteAt === until);
      t.ok('起動し直した後も個人のページが読め、作る・消す・動かす入口は出ない（書いても断られる）',
        (await restarted.run('listPages', { all: true })).some(page => page.title === '個人のページ')
        && (await restarted.run('capabilities', {})).structure === false && screen.tenantId === fake.state.tenantId
        && await code(restarted.run('createPage', { id: randomUUID(), parentId: null, requestId: randomUUID(), title: '' })) === 'READ_ONLY');

      // 頼みを知らない古い Plus は、個人を返さない。今までと同じに動く
      const asked = session.client.request;
      session.client.request = (method, requestPath, options) => asked(method, requestPath.replace('?personalRead=1', ''), options);
      t.ok('頼みを知らない Plus では、個人は一覧に出ない', await personal() === undefined);
      session.client.request = asked;
      delete fake.primary.deleteAt;
      t.ok('契約を戻すと、期限は消えて書ける', (await personal()).writable === true && !('structure' in await relay().run('capabilities', {})));
      await reading.run('selectWorkspace', { id: created.current });
    }

    // Plus へ出ていく前に onWrite（ノートテイカーの声の特徴のファイルを pin する）を通す。onWrite が投げたら Plus へ送らない
    const seenWrites = [];
    const pinning = createPlusWorkspacePages({ session, onWrite: (operation, input) => { seenWrites.push([operation, input]); } });
    await pinning.run('createWorkspace', { name: 'Pinned' });
    const refused = createPlusWorkspacePages({ session, onWrite: () => { throw new Error('pin failed'); } });
    const refusedCode = await refused.run('createWorkspace', { name: 'Never' }).then(() => 'sent', error => error?.message === 'pin failed' ? 'refused' : String(error));
    t.ok('Plus の中継は、どの操作も Plus へ送る前に onWrite に中身を渡し、onWrite が失敗したら送らない',
      seenWrites.length === 1 && seenWrites[0][0] === 'createWorkspace' && seenWrites[0][1].name === 'Pinned' && tries() === before + 2
      && refusedCode === 'refused' && !fake.state.operations.some(item => item.operation === 'tenant.create' && item.body.name === 'Never'),
      JSON.stringify({ seen: seenWrites.map(([operation]) => operation), tries: tries() - before, refusedCode }));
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
    if (process.platform === 'win32') {
      // 置き換えを許さずに開き、親が保存を始める合図を送ってから少しだけ保持する。
      const reader = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
        $ErrorActionPreference = 'Stop'
        $file = [IO.File]::OpenRead($env:SELECTION_FILE)
        try {
          [Console]::WriteLine('ready')
          [void][Console]::ReadLine()
          [Threading.Thread]::Sleep(50)
        } finally { $file.Dispose() }
      `], { windowsHide: true, env: { ...process.env, SELECTION_FILE: stored } });
      const closed = once(reader, 'close');
      const [ready] = await Promise.race([once(reader.stdout, 'data'), closed]);
      if (String(ready).trim() !== 'ready') throw new Error('workspace reader failed to start');
      reader.stdin.end('save\n');
      first.set('u1', 't2', 'organization');
      const [code] = await closed;
      t.ok('別のプロセスがファイルを閉じた後、新しい選びと種類が残る',
        code === 0 && createWorkspaceSelection({ file: stored }).conversationWorkspace('u1') === 't2');
    }
    t.ok('別の uid には返さず、保管も消す', createWorkspaceSelection({ file: stored }).get('u2') === undefined && !fs.existsSync(stored));
    fs.writeFileSync(stored, '{ broken');
    t.ok('壊れたファイルは「選んでいない」として扱う（止めない）', createWorkspaceSelection({ file: stored }).get('u1') === undefined);
    createWorkspaceSelection({ file: stored }).set('u1', undefined);
    t.ok('空を入れると選びが消える', !fs.existsSync(stored));

    // 種類: 自分の個人の所だけ personal。ゲストとして入っている所（ほかの人の個人の所を含む）は organization
    t.ok('種類の決まり: 自分の個人の所は personal（会話は null）、組織・ゲストの所は organization（会話は tenant の id）',
      tenantKind({ id: 'p', kind: 'personal', role: 'owner', own: true }) === 'personal' && conversationWorkspaceOfTenant({ id: 'p', kind: 'personal', role: 'owner', own: true }) === null
      && tenantKind({ id: 'g', kind: 'personal', role: 'guest' }) === 'organization' && conversationWorkspaceOfTenant({ id: 'g', kind: 'personal', role: 'guest' }) === 'g'
      && conversationWorkspaceOfTenant({ id: 'o', kind: 'organization', role: 'member' }) === 'o');
    const kinds = createWorkspaceSelection({ file: stored });
    kinds.set('u1', 't1', 'organization');
    kinds.learn('u1', 'other', 'personal');
    kinds.learn('u2', 't1', 'personal');
    t.ok('learn は、その人が選んでいる所の種類だけを覚え直す（ほかの所・ほかの人の分は無視）',
      createWorkspaceSelection({ file: stored }).conversationWorkspace('u1') === 't1');
    kinds.set('u1', 't1', 'unknown-kind');
    t.ok('知らない種類は保管しない（分からない扱い。会話は個人）',
      kinds.unknownKind('u1') && !('kind' in JSON.parse(fs.readFileSync(stored, 'utf8'))) && kinds.conversationWorkspace('u1') === null);

    // ワークスペースごとの前の会話（workspace-last.json）
    const lastStored = path.join(dir, 'sub', 'last.json');
    const lastOne = createLastConversations({ file: lastStored });
    t.ok('前の会話を覚えていない所は null', lastOne.get('t1') === null && lastOne.get(null) === null);
    lastOne.set('t1', 's1');
    lastOne.set(null, 's2');
    lastOne.set('t2', 's1');
    const reopened = createLastConversations({ file: lastStored });
    t.ok('所ごとに覚え、新しく開き直しても同じ（個人は personal の鍵）',
      reopened.get('t1') === 's1' && reopened.get(null) === 's2' && reopened.get('') === 's2'
      && JSON.parse(fs.readFileSync(lastStored, 'utf8')).last.personal === 's2');
    reopened.forget('s1');
    t.ok('消した会話は、どの所の前の会話からも外す', createLastConversations({ file: lastStored }).get('t1') === null
      && createLastConversations({ file: lastStored }).get('t2') === null && createLastConversations({ file: lastStored }).get(null) === 's2');
    reopened.set('t1', '');
    t.ok('空の id は覚えない', createLastConversations({ file: lastStored }).get('t1') === null);
    fs.writeFileSync(lastStored, '{ broken');
    t.ok('壊れたファイルは「覚えていない」として扱う（止めない）', createLastConversations({ file: lastStored }).get(null) === null);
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

// 終わった通話の記録: 個人の保存先が Plus の 2 台（控えは別々）
async function callRecordTests(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plus-call-records-'));
  const plus = await startFakePlus();
  const fake = installFakePlusWorkspace(plus, { dir: path.join(root, 'personal') });
  const real = createPlusClient({ config: { apiBase: plus.url }, getIdToken: async () => 'id-token' });
  const relay = () => createPlusWorkspacePages({ session: { status: async () => ({ signedIn: true, uid: 'user-1', email: 'user@example.com' }), client: real }, dataDir: root });
  const pc = name => {
    const pages = relay();
    return createCallPages({ file: path.join(root, name + '.json'), openPages: () => (operation, input) => pages.run(operation, input),
      enabled: () => true, t: key => key });
  };
  const room = { kind: 'channel', channelId: 'channel-1' };
  const call = { callId: 'call-plus', room, channelId: room.channelId, channelName: 'Channel', threadId: 'start-1', startId: 'start-1', noticeId: 'end-1',
    startedAt: 1_800_000_000_000, endedAt: 1_800_000_060_000, workspaceId: null, keep: true };
  const chunk = { hostId: 'host-1', call, selfId: 'person-1', selfName: 'Self', offset: 0, complete: true,
    posts: [{ id: 'row-1', at: 1_800_000_000_100, author: { kind: 'person', id: 'person-1', name: 'Self' }, text: 'Hello' }] };
  const all = () => fake.withStore(store => store.listPages({ all: true, showInternal: true }));
  const pageOf = id => fake.withStore(store => store.getPage({ id }));
  try {
    const two = [pc('a'), pc('b')];
    const first = await Promise.allSettled(two.map(one => one.save(chunk)));
    // 重なった後の書き込みは Plus が断る（同じブロックの id）。断られた側は次の同期で合う
    const [a, b] = await Promise.all(two.map((one, i) => first[i].value ?? one.save(chunk)));
    const page = pageOf(a.pageId);
    const records = () => pageOf(a.pageId).blocks.filter(block => block.type === 'notetaker');
    const links = () => pageOf(page.parentId).blocks.filter(block => block.type === 'childPage');
    t.ok('通話の記録: 2 台が同時に同期しても、Plus の親・ページ・本文は 1 つ', a.pageId === b.pageId && all().length === 2
      && records().length === 1 && links().length === 1);
    const screen = relay();
    const revisionOf = async id => (await screen.run('getPage', { id })).revision;
    const [original] = records();
    const copies = [randomUUID(), randomUUID()];
    await screen.run('editBlocks', { id: a.pageId, ifRevision: await revisionOf(a.pageId), edits: [
      { type: 'duplicate', blockId: original.attrs.blockId, newBlockId: copies[0] },
      { type: 'duplicate', blockId: original.attrs.blockId, newBlockId: copies[1] },
      { type: 'attributes', blockId: copies[1], attributes: { title: 'Edited heading' } },
    ] });
    await screen.run('editBlocks', { id: page.parentId, ifRevision: await revisionOf(page.parentId), edits: [
      { type: 'duplicate', blockId: links()[0].attrs.blockId, newBlockId: randomUUID() }] });
    await pc('f').save(chunk);
    t.ok('通話の記録: 人が複製したブロックとリンクは、控えの無い PC の同期でも残る',
      copies.every(id => records().some(block => block.attrs.blockId === id)) && records().length === 3 && links().length === 2);
    await screen.run('deletePage', { id: a.pageId, ifRevision: (await screen.run('getPage', { id: a.pageId })).revision });
    const trashed = await pc('c').save(chunk);
    t.ok('通話の記録: Plus のゴミ箱にある記録は作り直さない', trashed.reason === 'gone' && all().length === 1);
    const trash = await screen.run('listTrash', {});
    await screen.run('purgeTrash', { deletionId: trash.find(entry => entry.pageIds.includes(a.pageId)).deletionId });
    const purged = await pc('d').save(chunk);
    t.ok('通話の記録: Plus で完全に消した記録も作り直さない', purged.reason === 'gone' && all().length === 1);
    await plus.close();
    const offline = await pc('e').save({ ...chunk, call: { ...call, callId: 'call-offline' } }).then(() => false, () => true);
    t.ok('通話の記録: Plus につながらなければ失敗にする（控えに書かず、次の同期で書き直す）', offline && !fs.existsSync(path.join(root, 'e.json')));
  } finally {
    fake.close();
    await plus.close().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
  }
}

export default async function (t) {
  await clientErrorTests(t);
  await workspaceSwitchTests(t);
  await newerBlockTests(t);
  await callRecordTests(t);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plus-workspace-pages-'));
  const dataDir = path.join(root, 'host');
  const server = await startPlusHost({ dataDir, env: { PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: '' } });
  const fake = installFakePlusWorkspace(server.plus, { dir: path.join(root, 'plus') });
  const base = `http://127.0.0.1:${server.port}`;
  const call = async (operation, input = {}, { cookie = true } = {}) => {
    const response = await fetch(`${base}/workspace-data/${operation}`, { method: 'POST',
      headers: { 'content-type': 'application/json', ...(cookie && { cookie: 'pleiad_token=' + server.token }) },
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

    const marker = () => fake.state.operations.length;
    const capabilities = await ok('capabilities', {});
    t.ok('簡易版の種類に切り替えずに Plus の列とビューの編集を表示する',
      capabilities.propertyKinds.includes('formula') && capabilities.propertyKinds.includes('rollup')
      && capabilities.propertyChange && capabilities.groupBy
      && capabilities.subItems && capabilities.viewDelete && sent('capabilities').length === 0);
    t.ok('中継は共有 API に版別の列の種類を送らない', sent('getDatabase').every(item => !('propertyKinds' in item.body)));

    const config = await ok('getDatabase', { id: databaseId });
    const pointsId = randomUUID(), formulaId = randomUUID(), viewId = randomUUID();
    const draft = { id: databaseId, ifRevision: config.revision, requestId: randomUUID(),
      properties: [...config.properties, { id: pointsId, name: 'Points', kind: 'number' },
        { id: formulaId, name: 'Doubled', kind: 'formula', formula: { version: 1,
          ast: { op: '*', args: [{ op: 'prop', id: pointsId }, { op: 'literal', value: 2 }] } } }],
      views: [...config.views, { id: viewId, name: '計算', kind: 'table',
        settings: { columns: [pointsId, formulaId], sorts: [{ propertyId: formulaId, direction: 'asc' }] } }] };
    const mark = marker();
    const saved = await ok('saveDatabase', draft);
    t.ok('定義を 1 回で保存し、画面が作った列とビューの識別子を使う',
      fake.state.operations.slice(mark).map(item => item.operation).join() === 'saveDefinition'
      && sent('saveDefinition').at(-1).body.requestId === draft.requestId
      && saved.properties.some(property => property.id === formulaId)
      && saved.views.some(view => view.id === viewId && view.settings.columns.includes(pointsId)));
    const parsed = await ok('parseFormula', { databaseId, source: 'prop("Points") * 2' });
    assert.deepEqual(parsed, draft.properties.at(-1).formula);
    const failed = await call('parseFormula', { databaseId, source: 'prop("Absent")' });
    t.ok('式を解けない理由を画面まで返す', failed.status === 400 && failed.body.code === 'FORMULA_TYPE');
    t.ok('再送では版が進まない', (await ok('saveDatabase', draft)).revision === saved.revision);
    const conflictMark = marker();
    const conflict = await call('saveDatabase', { ...draft, requestId: randomUUID() });
    t.ok('版の競合は 409 で返り、追加の要求を送らない',
      conflict.status === 409 && fake.state.operations.slice(conflictMark).map(item => item.operation).join() === 'saveDefinition');
    for (const [status, code, expected] of [[404, 'not_found', 'NOT_FOUND'], [426, 'update_required', 'UPDATE_REQUIRED']]) {
      fake.state.failOn = { operation: 'saveDefinition', status, body: { code } };
      const failed = await call('saveDatabase', { ...draft, requestId: randomUUID() });
      assert.equal(failed.status, status);
      assert.equal(failed.body.code, expected);
      assert.equal((await ok('getDatabase', { id: databaseId })).revision, saved.revision);
    }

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
    // 自分の uid ならメールの @ より前（personName。メールアドレスそのものは出さない）、ほかの人は uid のまま。
    // ここでは uid とメールの @ より前がどちらも user-1 で見分けられないので、置き換えたことは plus-workspace-browser-writes（person）で見る
    const { authorName: _own, ...withoutName } = fake.state.comments[0];
    fake.state.comments.push({ ...fake.state.comments[0], id: randomUUID(), author: 'someone-else', authorName: 'hanako.yamada', createdAt: new Date(Date.now() + 1000).toISOString() },
      { ...withoutName, id: randomUUID(), author: 'older-plus-member', createdAt: new Date(Date.now() + 2000).toISOString() },
      { ...withoutName, id: randomUUID(), createdAt: new Date(Date.now() + 3000).toISOString() });
    const withOther = await ok('listComments', { pageId: id });
    t.ok('ほかの人のコメントの投稿者は Plus の authorName（無ければ uid）', withOther.at(-3).author === 'hanako.yamada' && withOther.at(-2).author === 'older-plus-member'
      && !JSON.stringify(withOther.slice(-3, -1)).includes('someone-else'));
    t.ok('authorName の無い前の版の Plus の行は、自分のものだけメールの @ より前で出る（メール全体は出さない）',
      withOther.at(-1).author === 'user-1' && !JSON.stringify(withOther).includes('@'));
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
    // 共有の画面の中継: 人の検索は問い合わせ（?q=）に載せ、リンクの作り直しは空の本文で、決まった経路へ Bearer で届く
    const candidates = await call('pageSharing', { pageId: id, action: 'candidates', body: { q: '山田 太郎&a=1' } });
    const candidatesSent = sent('page-sharing').at(-1);
    t.ok('人の検索は GET .../sharing/candidates?q=（文字は URL に直して載せる。本文は送らない）へ Bearer で届く',
      candidates.status === 200 && candidatesSent.method === 'GET' && candidatesSent.tail === 'sharing/candidates'
      && candidatesSent.query === '?q=' + encodeURIComponent('山田 太郎&a=1') && candidatesSent.body === undefined
      && candidatesSent.pageId === id && /^Bearer /.test(candidatesSent.authorization));
    const publicationId = randomUUID();
    const reissued = await call('pageSharing', { pageId: id, action: 'reissue', id: publicationId, body: {} });
    const reissueSent = sent('page-sharing').at(-1);
    t.ok('リンクの作り直しは POST .../sharing/publications/{id}/reissue へ届き、Plus の答え（url）をそのまま返す',
      reissued.status === 200 && reissued.body.url === 'https://example.invalid/p/reissued' && reissueSent.method === 'POST'
      && reissueSent.tail === 'sharing/publications/' + publicationId + '/reissue');
    // Plus が共有を断る理由は message にだけ入る（code は conflict/forbidden のまま）。画面が理由を出せるよう、中継は message を残す
    const refusals = [['inherit', 409, 'conflict', 'share_lockout'], ['reissue', 409, 'conflict', 'publication_expired'], ['reissue', 403, 'forbidden', 'publication_scope']];
    for (const [action, status, code, message] of refusals) {
      fake.state.sharing.fail = { status, code, message };
      const refused = await call('pageSharing', { pageId: id, action, id: publicationId, body: action === 'inherit' ? { restricted: true } : {} });
      t.ok(`共有の操作（${action}）を Plus が ${status} ${message} で断ると、理由（message: ${message}）を画面へそのまま返す`,
        refused.status === status && refused.body.code === (status === 409 ? 'CONFLICT' : 'FORBIDDEN') && refused.body.message === message);
    }
    fake.state.sharing.fail = { status: 409, code: 'conflict', message: 'something_else' };
    const otherConflict = await call('pageSharing', { pageId: id, action: 'candidates', body: { q: 'a' } });
    t.ok('共有の理由でない 409 は、今までどおり message を理由として運ばない（ほかの画面の戻り値を変えない）',
      otherConflict.status === 409 && otherConflict.body.code === 'CONFLICT' && otherConflict.body.message === 'conflict');
    const badShare = await call('pageSharing', { pageId: 'x', action: 'candidates', body: { q: 'a' } });
    const badAction = await call('pageSharing', { pageId: id, action: 'nothing' });
    t.ok('ページの id が UUID でない・知らない操作は Plus へ送らず 400 INVALID', badShare.body.code === 'INVALID' && badAction.body.code === 'INVALID');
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
    const view = (await ok('getDatabase', { id: databaseId })).views[0];
    const linked = await inserted6('リンクしたビュー', { type: 'databaseView', attrs: { blockId: randomUUID(), databaseId, viewId: view.id, display: 'linked' }, content: [] });
    t.ok('リンクしたビュー（databaseView、display: linked）を本文に書いて読み直せる', linked.type === 'databaseView' && linked.attrs.databaseId === databaseId && linked.attrs.display === 'linked');
    const grandchild = await ok('createPage', { id: randomUUID(), parentId: id, requestId: randomUUID(), title: '' });
    const childPage = await inserted6('子ページ', { type: 'childPage', attrs: { blockId: randomUUID(), pageId: grandchild.id }, content: [] });
    t.ok('子ページのブロック（pageId）を本文に書いて読み直せる', childPage.type === 'childPage' && childPage.attrs.pageId === grandchild.id);
    // ノートテイカー: 録るのは置いた PC。本文には記録（文字起こし・話し手・要約・メモ）の attrs だけが載り、メンバーが読める
    const record = {
      title: '定例', language: 'ja', format: 'team', memo: [{ text: '議題', checked: false }],
      startedAt: '2026-12-01T01:00:00.000Z', endedAt: '2026-12-01T01:30:00.000Z', durationMs: 1_800_000,
      transcript: { v: 1, rows: [{ id: 'r1', at: 0, end: 1200, source: 'mic', speaker: 'm1', text: 'はじめます' },
        { id: 'r2', at: 1500, end: 3000, source: 'system', speaker: 'p1', text: 'お願いします' }], speakers: { p1: { name: '佐藤' } }, me: 'm1' },
      summary: { v: 1, model: 'test', at: '2026-12-01T01:31:00.000Z', sections: [{ kind: 'decisions', items: [{ text: '来週も同じ時間', cites: ['r1'] }] }] },
      split: 'them',
    };
    const notetaker = await inserted6('ノートテイカー', { type: 'notetaker', attrs: { blockId: randomUUID(), ...record }, content: [] });
    t.ok('ノートテイカー（文字起こし・話し手・要約・メモ）を本文に書いて読み直せる',
      notetaker.type === 'notetaker' && notetaker.attrs.transcript.rows[1].text === 'お願いします' && notetaker.attrs.transcript.speakers.p1.name === '佐藤'
      && notetaker.attrs.summary.sections[0].items[0].text === '来週も同じ時間' && notetaker.attrs.memo[0].text === '議題');
    const blank = await inserted6('置いたばかりのノートテイカー', { type: 'notetaker', attrs: { blockId: randomUUID() }, content: [] });
    t.ok('置いたばかり（記録の無い）ノートテイカーも本文に書ける', blank.type === 'notetaker');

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
    await refused('形の誤った文字起こしを持つノートテイカー', { type: 'notetaker', attrs: { blockId: randomUUID(), transcript: { v: 2, rows: [] } }, content: [] });
    await refused('取り決めに無い属性を持つノートテイカー', { type: 'notetaker', attrs: { blockId: randomUUID(), audio: 'x.webm' }, content: [] });
    await refused('無いページを指す子ページ',{ type: 'childPage', attrs: { blockId: randomUUID(), pageId: randomUUID() }, content: [] }, true);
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
    t.ok('子ページを消すと、親の本文からそのページのブロックも外れる（指す先を失ったブロックを残さない）',
      !(await ok('getPage', { id })).blocks.some(item => item.type === 'childPage' && item.attrs.pageId === grandchild.id));
    // 消す・戻す・移す: 親の本文のブロックが木と揃う。戻すと元の位置に戻る。ページ自体は消えない
    const link = async pageId => (await ok('getPage', { id })).blocks.findIndex(item => item.type === 'childPage' && item.attrs.pageId === pageId);
    const mover = await ok('createPage', { id: randomUUID(), parentId: id, requestId: randomUUID(), title: '' });
    await inserted6('動かす子', { type: 'childPage', attrs: { blockId: randomUUID(), pageId: mover.id }, content: [] });
    await insertBlock(paragraph('別の段落'));
    const linkedAt = await link(mover.id);
    t.ok('子ページのブロックを置いた', linkedAt >= 0);
    const removed = await ok('deletePage', { id: mover.id, ifRevision: (await ok('getPage', { id: mover.id })).revision });
    t.ok('消した子のブロックは親の本文から外れ、ほかのブロックは残る',
      await link(mover.id) < 0 && (await ok('getPage', { id })).blocks.some(item => item.type === 'paragraph' && JSON.stringify(item).includes('別の段落')));
    await ok('restorePage', { deletionId: removed.deletionId });
    t.ok('元に戻すと、親の本文の元の位置にブロックが戻る（重ならない）', await link(mover.id) === linkedAt
      && (await ok('getPage', { id })).blocks.filter(item => item.type === 'childPage' && item.attrs.pageId === mover.id).length === 1);
    const elsewhere = await ok('createPage', { id: randomUUID(), parentId: null, requestId: randomUUID(), title: '' });
    await ok('updatePage', { id: mover.id, parentId: elsewhere.id, ifRevision: (await ok('getPage', { id: mover.id })).revision });
    const elsewhereBlocks = (await ok('getPage', { id: elsewhere.id })).blocks;
    t.ok('別の親へ移すと、元の親の本文からブロックが外れ、移した先の本文の末尾にブロックができる',
      await link(mover.id) < 0 && elsewhereBlocks.at(-1)?.type === 'childPage' && elsewhereBlocks.at(-1).attrs.pageId === mover.id);
    await ok('updatePage', { id: mover.id, parentId: null, ifRevision: (await ok('getPage', { id: mover.id })).revision });
    t.ok('最上位へ移すと、元の親からブロックが外れるだけ（移した先の本文は増えない）。ページは残る',
      !(await ok('getPage', { id: elsewhere.id })).blocks.some(item => item.type === 'childPage' && item.attrs.pageId === mover.id)
      && (await ok('getPage', { id: mover.id })).id === mover.id);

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
