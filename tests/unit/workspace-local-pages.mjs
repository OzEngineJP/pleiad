import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { registry } from '../../core/ops/index.mjs';
import { createWorkspaceOperations } from '../../core/plus/workspace.mjs';
import { createPlusClient, PlusError } from '../../core/plus/client.mjs';
import { relayErrorOf } from '../../core/plus/workspace-pages.mjs';
import { openWorkspaceStore } from '../../core/workspace-data/index.mjs';
import { makeWorkspaceDataHttp } from '../../core/workspace-data/http.mjs';
import { openData } from '../../core/data-schema.mjs';
import { createVoiceHost } from '../../core/voice/host.mjs';
import { createVoicesStore, SWEEP_GRACE_MS, voicesOwner, voicesReferenceCheckOf } from '../../core/voice/notes-voices.mjs';

export const name = 'workspace-local-pages';
export const title = 'この PC のページ: サインインなしの個人のワークスペース・AI の読み書き・組織の会話での拒否・Plus の断りの読み分け';

const code = name => error => error?.code === name;
const mode = async () => ({ scope: 'workspace', autonomy: 'ask' });
const own = { by: 'agent', via: 'mcp', sessionId: 'own' };
const teamActor = { by: 'agent', via: 'mcp', sessionId: 'team' };

/** Opens a store, runs fn and closes it (each call of the host opens the store the same way) */
function withStore(dir, fn) {
  const store = openWorkspaceStore(dir);
  try { return fn(store); } finally { store.close(); }
}
const allPages = dir => withStore(dir, store => store.listPages({ all: true, showInternal: true }));
const titled = (dir, title) => allPages(dir).filter(page => page.title === title);

/** An AI workspace call that needs approval: shows the card, then proceeds as the person approving it */
async function approved(actor, op, input, deps) {
  let card;
  const pending = await registry.invoke(actor, op, input, { ...deps, approve: async request => {
    card = request;
    return { pending: true, requestId: 'approval' };
  } });
  if (!pending.pending) return { ...pending, card };
  return { ...await card.proceed(), card };
}

/** The screen's POST /workspace-data/<operation> */
async function httpCall(handle, operation, body, target) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]);
  req.method = 'POST';
  req.url = '/workspace-data/' + operation + (target === undefined ? '' : '?personalPlace=' + encodeURIComponent(target));
  req.headers = { 'content-type': 'application/json' };
  let status;
  let text = '';
  const res = { writeHead(code) { status = code; }, end(value) { text = value ?? ''; }, setHeader() {} };
  await handle(req, res, '/workspace-data/' + operation);
  return { status, body: text ? JSON.parse(text) : null };
}

const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
/**
 * What the host makes of an answer from Plus: its Plus client (core/plus/client.mjs) reads the reply and the relay
 * (core/plus/workspace-pages.mjs) names the error. answer — () => a fetch Response, or throws as fetch does when offline
 */
async function plusAnswer(answer) {
  const client = createPlusClient({ config: { apiBase: 'https://plus.test' }, getIdToken: async () => 'token', fetchFn: async () => answer() });
  try { await client.request('POST', '/v1/workspace-data-v2/deletePage', { body: {} }); } catch (error) { return relayErrorOf(error); }
  throw new Error('Plus answered without an error');
}
// The replies Plus sends: its page and database operations answer {version, code}, its other routes (attachments,
// tenants) {error: {code, message}}
const refusal = (status, body) => plusAnswer(() => reply(status, body));
const offline = () => plusAnswer(() => { throw new TypeError('fetch failed'); });
const readOnlyError = () => refusal(409, { version: 1, code: 'READ_ONLY' });
const readOnlyRest = () => refusal(409, { error: { code: 'conflict', message: 'workspace_read_only' } });
const reusedOnPlus = () => refusal(409, { version: 1, code: 'CONFLICT' });
const changedOnPlus = () => refusal(409, { version: 1, code: 'conflict' });
const notPlus = () => reply(403, { error: { code: 'not_plus', message: 'not a plus account' } });

async function signedOutTests(t, dir) {
  const calls = [];
  const team = randomUUID();
  const session = {
    status: async () => ({ signedIn: false }),
    client: { async request(_method, p) { calls.push(p); throw new PlusError({ status: 401, code: 'unauthenticated' }); } },
  };
  const workspaceOf = async id => id === 'own' ? 'personal' : id === 'team' ? team : null;
  const operations = () => createWorkspaceOperations({ session, workspaceOf, placeStatus: () => ({ current: { kind: 'this-pc' } }), local: () => openWorkspaceStore(dir) });
  let deps = { workspace: operations(), modeOf: mode };

  const listed = await registry.invoke(own, 'workspace.listWorkspaces', {}, deps);
  t.ok('サインインしていなくても、個人の会話には個人のワークスペース（この PC だけ）が出る', listed.ok &&
    listed.result.current === 'personal' && listed.result.defaultPlace === 'pc' && listed.result.items.length === 1 &&
    listed.result.items[0].kind === 'personal' && JSON.stringify(listed.result.items[0].places) === '["pc"]');

  const created = await approved(own, 'workspace.edit', { action: { operation: 'createPage', title: '手元のメモ', requestId: randomUUID() } }, deps);
  const page = created.result;
  t.ok('サインインなしで、承認のあとにページをこの PC に作る', created.ok && typeof page?.id === 'string' &&
    created.card.change.rows.some(row => row.path === 'workspace.place' && row.after === '"pc"'));
  const database = await approved(own, 'workspace.edit', { action: { operation: 'createDatabase', title: '手元のタスク', requestId: randomUUID() } }, deps);
  const databaseId = database.result?.database?.id;
  t.ok('サインインなしで、データベースもこの PC に作る', database.ok && typeof databaseId === 'string');
  const task = await approved(own, 'workspace.createTask', { databaseId, title: '牛乳を買う', requestId: randomUUID() }, deps);
  t.ok('AI がこの PC のデータベースに行を足す', task.ok && typeof task.result?.id === 'string');
  t.ok('サインインしていない間は Plus に何も問い合わせない', calls.length === 0);

  // The host restarts: new operations, the store opened again from the same folder
  deps = { workspace: operations(), modeOf: mode };
  const roots = await registry.invoke(own, 'workspace.get', { action: { operation: 'listPages' } }, deps);
  t.ok('再起動のあとも、作ったページとデータベースがこの PC の印付きで残る', roots.ok &&
    roots.result.some(item => item.id === page.id && item.place === 'pc') &&
    roots.result.some(item => item.id === databaseId && item.place === 'pc') &&
    titled(dir, '牛乳を買う').length === 1);
  const query = await registry.invoke(own, 'workspace.queryDatabase', { databaseId }, deps);
  t.ok('再起動のあとも、データベースの行を読める', query.ok && query.result.rows.some(row => row.title === '牛乳を買う'));

  // The agent (a bot of the personal conversation) reads, writes and reads again
  const read = await registry.invoke(own, 'workspace.readPage', { pageId: page.id }, deps);
  t.ok('AI がこの PC のページを読む', read.ok && read.result.title === '手元のメモ' && /^\d+:\d+$/.test(read.result.version));
  const write = { pageId: page.id, baseVersion: read.result.version, requestId: randomUUID(),
    change: { kind: 'appendMarkdown', markdown: '# 買い物\n\n- 牛乳\n- パン' } };
  const written = await approved(own, 'workspace.writePage', write, deps);
  t.ok('AI がこの PC のページに書く（承認のカードに置き場所が出る）', written.ok && written.result.version !== read.result.version &&
    written.card.change.rows.some(row => row.path === 'workspace.place' && row.after === '"pc"'));
  const again = await registry.invoke(own, 'workspace.readPage', { pageId: page.id }, deps);
  t.ok('書いた中身を読み直せる', again.ok && again.result.markdown.includes('牛乳') && again.result.markdown.includes('# 買い物') &&
    again.result.version === written.result.version && again.result.blocks.length >= 2);
  const resent = await approved(own, 'workspace.writePage', write, deps);
  t.ok('同じ requestId の書き込みは 1 回だけ効く', resent.ok && resent.result.version === written.result.version &&
    (await registry.invoke(own, 'workspace.readPage', { pageId: page.id }, deps)).result.markdown.split('パン').length === 2);
  const stale = await approved(own, 'workspace.writePage', { ...write, requestId: randomUUID() }, deps);
  t.ok('古い版への書き込みは WORKSPACE_CONFLICT で断る', stale.code === 'WORKSPACE_CONFLICT');
  const found = await registry.invoke(own, 'workspace.search', { query: '手元' }, deps);
  t.ok('検索にこの PC のページが入る', found.ok && found.result.pages.length === 2 && found.result.pages.every(hit => hit.place === 'pc'));
  t.ok('コメントは Plus のページだけ（この PC のページでは PLUS_REQUIRED）',
    (await registry.invoke(own, 'workspace.get', { action: { operation: 'listComments', pageId: page.id } }, deps)).code === 'PLUS_REQUIRED');

  // A team conversation never reaches the pages kept on this PC
  t.ok('組織の会話から place: pc は WORKSPACE_FORBIDDEN',
    (await registry.invoke(teamActor, 'workspace.search', { place: 'pc' }, deps)).code === 'WORKSPACE_FORBIDDEN' &&
    (await registry.invoke(teamActor, 'workspace.readPage', { pageId: page.id, place: 'pc' }, deps)).code === 'WORKSPACE_FORBIDDEN' &&
    (await approved(teamActor, 'workspace.edit', { place: 'pc', action: { operation: 'createPage', title: 'x', requestId: randomUUID() } }, deps)).code === 'WORKSPACE_FORBIDDEN');
  t.ok('組織の会話は、ID がこの PC のページでも Plus に聞く（サインインしていなければサインインを求める）',
    (await registry.invoke(teamActor, 'workspace.readPage', { pageId: page.id }, deps)).code === 'WORKSPACE_SIGN_IN_REQUIRED' &&
    (await registry.invoke(teamActor, 'workspace.listWorkspaces', {}, deps)).code === 'WORKSPACE_SIGN_IN_REQUIRED');
  t.ok('個人の会話でも、組織のワークスペースを選んで place: pc は断る',
    (await registry.invoke(own, 'workspace.search', { place: 'pc', workspaceId: team }, deps)).code === 'WORKSPACE_FORBIDDEN');
  t.ok('ページを置かないホストでは place: pc を使えない', (await registry.invoke(own, 'workspace.search', { place: 'pc' },
    { workspace: createWorkspaceOperations({ session, workspaceOf }), modeOf: mode })).code === 'WORKSPACE_UNAVAILABLE');
  return { page, databaseId };
}

async function signedInTests(t, dir, { page }) {
  const personal = randomUUID();
  const plusPage = randomUUID();
  const calls = [];
  let reachable = true;
  const session = {
    status: async () => ({ signedIn: true, uid: 'user' }),
    client: { async request(method, p, { body } = {}) {
      calls.push(p);
      if (!reachable) throw new PlusError({ code: 'network' });
      if (method === 'GET' && p === '/v1/tenants?personalRead=1') return { tenants: [{ id: personal, kind: 'personal', own: true, name: 'Mine', role: 'owner' }] };
      if (p.endsWith('/grant')) return { tenantId: personal, ticket: 'opaque' };
      if (p.endsWith('/search')) return { pages: [{ pageId: plusPage, title: 'Plus のメモ', kind: 'page', databaseId: null }], more: false };
      if (p.endsWith('/readPage')) return { pageId: body.pageId, title: 'Plus のメモ', version: '1:1', markdown: '', blocks: [] };
      throw new PlusError({ status: 404, code: 'not_found' });
    } },
  };
  let current = { kind: 'this-pc', link: 'ok' };
  const deps = { modeOf: mode, workspace: createWorkspaceOperations({ session, workspaceOf: async () => 'personal',
    placeStatus: async () => ({ current }), local: () => openWorkspaceStore(dir) }) };
  const create = place => approved(own, 'workspace.edit', { place, action: { operation: 'createPage', title: 'あとで', requestId: randomUUID() } }, deps);
  const created = await create();
  const screen = makeWorkspaceDataHttp(dir, { authorize: () => true, local: () => openWorkspaceStore(dir) });
  const rows = await httpCall(screen, 'listPages', { place: 'pc' });
  t.ok('契約があっても「あとで」なら AI の新しいページは画面のこの PC の一覧にある',
    created.ok && rows.body.some(row => row.id === created.result.id) && !calls.length);
  const local = await registry.invoke(own, 'workspace.readPage', { pageId: page.id, workspaceId: personal }, deps);
  t.ok('個人の ID で指定しても今の保存先から読む', local.ok && local.result.title === '手元のメモ');
  current = { kind: 'plus', link: 'ok' };
  const listed = await registry.invoke(own, 'workspace.listWorkspaces', {}, deps);
  t.ok('個人の保存先は Plus だけ', listed.ok && listed.result.current === personal &&
    JSON.stringify(listed.result.items[0].places) === '["plus"]' && listed.result.defaultPlace === 'plus');
  const hits = await registry.invoke(own, 'workspace.search', {}, deps);
  t.ok('未移行のページはこの PC に残り、Plus の検索に混ざらない', hits.ok && hits.result.pages.length === 1 &&
    hits.result.pages[0].pageId === plusPage && hits.result.pages[0].place === 'plus' && allPages(dir).some(row => row.id === page.id));
  const wrong = await create('pc');
  t.ok('別の保存先を指定したら今の保存先を伝える', wrong.code === 'WORKSPACE_FORBIDDEN' && wrong.error.includes('plus'));
  current = { kind: 'this-pc', link: 'ok' };
  const grant = await deps.workspace.prepareScreen('own', undefined, undefined, { operation: 'createPage' });
  current = { kind: 'plus', link: 'ok' };
  await assert.rejects(deps.workspace.runScreen('createPage', { title: 'あとで' }, grant), code('WORKSPACE_UNAVAILABLE'));
  reachable = false;
  t.ok('Plus に届かなくてもこの PC を検索しない', (await registry.invoke(own, 'workspace.search', {}, deps)).code === 'WORKSPACE_UNAVAILABLE');
  calls.length = 0;
  for (current of [null, { kind: 'unknown' }, { kind: 'plus', link: 'down' }, { kind: 'this-pc', link: 'checking' }]) {
    assert.equal((await create()).code, 'WORKSPACE_UNAVAILABLE');
  }
  t.ok('保存先が不明・切断中のときはどこにも書かない', !calls.length && titled(dir, 'あとで').length === 1);

  // 会話の中のページのリンクのカードは、ほかの PC には保存先を言わず、その PC の個人のページとして聞く（web/client-wire/frame.mjs）
  current = { kind: 'server', link: 'ok' };
  const server = { run: async operation => ({ from: 'server', operation }) };
  const asked = of => createWorkspaceOperations({ session, workspaceOf: async () => of, placeStatus: async () => ({ current }),
    local: () => openWorkspaceStore(dir), ownPages: () => server });
  const host = asked('personal'), action = { operation: 'getPage', id: page.id };
  const read = await host.runScreen('getPage', { id: page.id }, await host.prepareScreen('own', 'personal', undefined, action));
  t.ok('保存先を言わない個人の読みは、そのホストの今の保存先へ行く', read.from === 'server');
  await assert.rejects(asked(randomUUID()).prepareScreen('own', 'personal', undefined, action), code('WORKSPACE_FORBIDDEN'));
  t.ok('チームの会話からは、個人のページを読めない', true);
}

/** The replies of Plus, read by the host's Plus client and relay */
// 移行の前の id を AI が読むとき、Plus の許可（grant）は id ごとなので、許可から取り直す
async function plusMovedTests(t, dir) {
  const personalId = randomUUID(), before = randomUUID(), after = randomUUID(), sent = [];
  const session = {
    status: async () => ({ signedIn: true, uid: 'u1' }),
    client: { request: async (method, url, { body } = {}) => {
      if (url === '/v1/workspace-agent/grant') {
        sent.push('grant ' + body.targetId);
        if (body.targetId === before) throw new PlusError({ status: 404, code: 'not_found', message: 'Not found' });
        return { tenantId: personalId, ticket: 't', expiresAt: Date.now() + 1000 };
      }
      if (url.endsWith('/workspace-agent/queryDatabase')) { sent.push('query ' + body.databaseId); return { properties: [], rows: [], nextOffset: null }; }
      throw new Error(url);
    } },
  };
  const workspace = createWorkspaceOperations({ session, dataDir: dir, workspaceOf: async () => 'personal',
    placeStatus: () => ({ current: { kind: 'plus' } }), movedPageIds: id => (id === before ? [after] : []) });
  const found = await registry.invoke(own, 'workspace.queryDatabase', { databaseId: before }, { workspace, modeOf: mode });
  t.ok('Plus の AI の読みは、前の id が無ければ、今の id の許可を取り直して読む', found.ok !== false && sent.join(', ') === ['grant ' + before, 'grant ' + after, 'query ' + after].join(', '), JSON.stringify([found, sent]));
}

async function plusErrorTests(t) {
  const errors = await Promise.all([readOnlyError(), readOnlyRest(), reusedOnPlus(), changedOnPlus(), offline(), plusAnswer(notPlus)]);
  t.ok('Plus の本番の応答の形を、ホストの Plus の口と中継が読み分ける（読むだけ 2 つの形・使い回し・編集の重なり・つながらない・not_plus）',
    JSON.stringify(errors.map(error => [error.code, error.message])) === JSON.stringify([['READ_ONLY', 'READ_ONLY'],
      ['READ_ONLY', 'workspace_read_only'], ['CONFLICT', 'CONFLICT'], ['CONFLICT', 'conflict'],
      ['UNAVAILABLE', 'Pleiad Plus cannot be reached'], ['FORBIDDEN', 'not_plus']]));
}

async function httpTests(t, pcDir) {
  const asked = [];
  const backend = { async run(operation, input) { asked.push([operation, input]); return { from: 'plus' }; } };
  const call = httpCall;
  const both = makeWorkspaceDataHttp(pcDir, { authorize: () => true, backend, local: () => openWorkspaceStore(pcDir) });
  const created = await call(both, 'createPage', { place: 'pc', title: '画面で作ったページ', requestId: randomUUID() });
  t.ok('画面の place: pc は、Plus につながるホストでもこの PC に書く', created.status === 200 && asked.length === 0 &&
    titled(pcDir, '画面で作ったページ').length === 1);
  const sent = await call(both, 'listPages', { place: 'plus' });
  t.ok('place: plus と省いた呼び出しは Plus へ（place は渡さない）', sent.status === 200 && sent.body.from === 'plus' &&
    !Object.hasOwn(asked[0][1], 'place') && (await call(both, 'listPages', {})).body.from === 'plus');
  t.ok('この PC のページにコメントの口は無い（404）',
    (await call(both, 'listComments', { place: 'pc', pageId: created.body.id })).status === 404);
  const named = await call(both, 'workspaces', { place: 'pc' });
  const personal = named.body.items?.[0];
  t.ok('place: pc の workspaces は、この PC のユーザー名の個人のワークスペース 1 つを返す（place を省くと従来どおり空）',
    named.status === 200 && named.body.current === 'personal' && named.body.items.length === 1 &&
    personal.id === 'personal' && personal.group === 'personal' && personal.writable === true &&
    personal.name === os.userInfo().username + "'s workspace" &&
    (await call(makeWorkspaceDataHttp(pcDir, { authorize: () => true }), 'workspaces', {})).body.items.length === 0);
  const plusOnlyHost = makeWorkspaceDataHttp(pcDir, { authorize: () => true, backend });
  t.ok('ページを置かないホストの place: pc は 404、知らない place は 400',
    (await call(plusOnlyHost, 'listPages', { place: 'pc' })).status === 404 &&
    (await call(both, 'listPages', { place: 'usb' })).status === 400);
  // A queued write still names the store the editor opened, even if the PC has since switched accounts.
  let current = 'plus:one';
  const writes = [];
  const pinned = makeWorkspaceDataHttp(pcDir, { authorize: () => true, backend, local: () => openWorkspaceStore(pcDir),
    personalTarget: () => current,
    personalPlusPages: async target => ({ run: async (_operation, input) => { writes.push([target, input.title]); return {}; } }),
  });
  const count = asked.length;
  const write = target => call(pinned, 'createPage', { title: '保存先の確認' }, target);
  t.ok('PC が開いている組織ではなく、指定した個人の Plus に書く',
    (await write('plus:one')).status === 200 && writes[0]?.[0] === 'plus:one');
  current = 'plus:two';
  t.ok('同じ種類でも保存先が変わると以前の保存先への書き込みを断る',
    (await write('plus:one')).status === 503 && (await write('')).status === 503);
  current = 'pc';
  t.ok('明記した宛先と保存先の種類が食い違うと、どちらにも書かない',
    (await call(pinned, 'createPage', { place: 'plus', title: '保存先の確認' }, 'pc')).status === 503 &&
    writes.length === 1 && asked.length === count && !titled(pcDir, '保存先の確認').length);

  const ownServer = makeWorkspaceDataHttp(pcDir, { authorize: () => true, backend, local: () => openWorkspaceStore(pcDir),
    ownPages: () => ({ run: async (operation, input) => ({ operation, input }) }) });
  const response = await call(ownServer, 'createPage', { place: 'server', title: 'サーバーだけ' });
  t.ok('画面の server は自分のサーバーへ送り、接続先が無ければ断る', response.body.operation === 'createPage' &&
    response.body.input.title === 'サーバーだけ' && !Object.hasOwn(response.body.input, 'place') &&
    (await call(both, 'createPage', { place: 'server', title: 'サーバーだけ' })).status === 503);
}

/**
 * The notetaker's voice files (core/voice/notes-voices.mjs) and blocks written to Plus: the cleanup never removes a file a block
 * still points at. The host pins the refs of anything it writes to Plus before the write (onPlusWrite), and the cleanup says
 * "not referenced" only for a file written on this PC that no page here (trash included) points at, all pages read.
 * The host and the cleanup are the real ones (core/voice/host.mjs with the check core/server.mjs gives it).
 */
async function voiceSweepTests(t, pcDir, plusDir, dataDir) {
  const clock = { at: Date.now() };
  const host = createVoiceHost({ dataDir, endpoint: async () => null, getPrefs: async () => ({}), uiLang: () => 'ja', t: key => key,
    resolveThread: async () => null, env: { PLEIAD_VOICE_MODEL: 'off' }, now: () => clock.at,
    voicesReferenced: async () => withStore(pcDir, store => voicesReferenceCheckOf([store])) });
  try {
    const voicesDir = path.join(dataDir, 'notetaker-voices');
    const voices = createVoicesStore({ dir: voicesDir });
    const info = { model: 'fake', dim: 4 };
    const write = owner => voices.write(info, new Map([['r1', { e: Float32Array.from([1, 0, 0, 0]), l: 0.1, d: 100 }]]), null, owner);
    const pcOwner = page => ({ place: 'pc', page, block: 'b1' });
    const notetaker = ref => ({ type: 'notetaker', attrs: { voices: { v: 1, ...info, ref } } });
    const pageWith = (dir, title, ref) => withStore(dir, store => {
      const page = store.createPage({ title });
      store.editBlocks({ id: page.id, ifRevision: page.revision, edits: [{ type: 'insert', block: notetaker(ref) }] });
      return page;
    });
    const owned = ref => 'owner' in JSON.parse(fs.readFileSync(path.join(voicesDir, `${ref}.json`), 'utf8'));
    // Pages deleted on this PC stay in its trash for 7 days; a delete made 8 days later empties it
    const emptyTrash = () => {
      const store = openWorkspaceStore(pcDir, { clock: () => new Date(Date.now() + 8 * 24 * 60 * 60_000) });
      try { const page = store.createPage({ title: 'ごみ箱を空にする' }); store.deletePage({ id: page.id, ifRevision: page.revision }); }
      finally { store.close(); }
    };

    const blockOut = write(pcOwner('p-block'));       // its block is copied into a Plus page and the PC page deleted
    const stays = write(pcOwner('p-stays'));          // its page stays on this PC
    const copied = write(pcOwner('p-copied'));        // its block is copied to another page here and the first page deleted
    const orphan = write(pcOwner('p-orphan'));        // nothing points at it
    const plusOwned = write({ place: 'plus', page: 'p-plus', block: 'b1' });
    const otherTenant = write({ place: 'plus', page: 'p-team', block: 'b1', tenant: 'team-1' });
    const ownerless = write(null);

    const blockPage = pageWith(pcDir, 'ブロックを Plus へ写すページ', blockOut);
    pageWith(pcDir, 'この PC に残るページ', stays);
    const original = pageWith(pcDir, '複製元のページ', copied);
    pageWith(pcDir, '複製先のページ', copied);
    withStore(pcDir, store => store.deletePage({ id: original.id, ifRevision: store.getPage({ id: original.id }).revision }));

    // A block copied into a Plus page, then the PC page deleted. The host's wiring (core/server.mjs): every Plus write
    // is pinned first
    const plusPage = withStore(plusDir, store => store.createPage({ title: 'ブロックを受ける Plus のページ' }));
    const edit = { id: plusPage.id, edits: [{ type: 'insert', block: notetaker(blockOut) }] };
    host.pinVoicesIn(edit);
    withStore(plusDir, store => store.editBlocks({ ...edit, ifRevision: store.getPage({ id: plusPage.id }).revision }));
    withStore(pcDir, store => store.deletePage({ id: blockPage.id, ifRevision: store.getPage({ id: blockPage.id }).revision }));
    t.ok('Plus のページへブロックを書くときも、書く前に pin する', !owned(blockOut));

    emptyTrash();
    const check = await withStore(pcDir, store => voicesReferenceCheckOf([store]));
    const verdicts = Object.fromEntries(Object.entries({ blockOut, stays, copied, orphan, plusOwned, otherTenant, ownerless })
      .map(([label, ref]) => [label, check({ ref, owner: voicesOwner(JSON.parse(fs.readFileSync(path.join(voicesDir, `${ref}.json`), 'utf8')).owner) })]));
    t.ok('整理の判定: この PC のページが指していれば true、pin したもの・Plus やほかのワークスペースで書いたもの・owner の無いものは null、誰も指していない pc のものだけ false',
      JSON.stringify(verdicts) === JSON.stringify({ blockOut: null, stays: true, copied: true, orphan: false,
        plusOwned: null, otherTenant: null, ownerless: null }), JSON.stringify(verdicts));

    clock.at += SWEEP_GRACE_MS + 1000;
    await host.sweepVoices();
    clock.at += SWEEP_GRACE_MS;
    await host.sweepVoices();
    const left = Object.fromEntries(Object.entries({ blockOut, stays, copied, orphan, plusOwned, otherTenant, ownerless })
      .map(([label, ref]) => [label, voices.has(ref)]));
    t.ok('整理を続けても、Plus へ写した・複製して元を消した・Plus で書いたファイルは残り、誰も指していないファイルだけが消える',
      JSON.stringify(left) === JSON.stringify({ blockOut: true, stays: true, copied: true, orphan: false,
        plusOwned: true, otherTenant: true, ownerless: true }), JSON.stringify(left));

    // A page here that cannot be read makes the whole round "not sure": nothing is removed
    const lost = write(pcOwner('p-lost'));
    const raw = openData(pcDir);
    try { raw.db.prepare('INSERT INTO workspace_trash (id, deleted_at, payload) VALUES (?, ?, ?)').run(randomUUID(), new Date().toISOString(), 'not a payload'); }
    finally { raw.release(); }
    const partial = await withStore(pcDir, store => voicesReferenceCheckOf([store]));
    clock.at += SWEEP_GRACE_MS + 1000;
    await host.sweepVoices();
    clock.at += SWEEP_GRACE_MS;
    await host.sweepVoices();
    t.ok('この PC のページが 1 つでも読めなければ、その回は誰も指していない pc のファイルも消さない', partial({ ref: lost, owner: pcOwner('p-lost') }) === null && voices.has(lost));
  } finally { await host.close(); }
}

export default async function (t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-local-pages-'));
  const dir = name => { const at = path.join(root, name); fs.mkdirSync(at); return at; };
  try {
    const pc = dir('pc');
    const made = await signedOutTests(t, pc);
    await signedInTests(t, pc, made);
    await plusErrorTests(t);
    await plusMovedTests(t, pc);
    await httpTests(t, dir('http-pc'));
    await voiceSweepTests(t, dir('voice-pc'), dir('voice-plus'), dir('voice-data'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
