import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { registry } from '../../core/ops/index.mjs';
import { createWorkspaceOperations } from '../../core/plus/workspace.mjs';
import { createPlusClient, PlusError } from '../../core/plus/client.mjs';
import { createPageMoves } from '../../core/plus/page-moves.mjs';
import { relayErrorOf } from '../../core/plus/workspace-pages.mjs';
import { openWorkspaceStore } from '../../core/workspace-data/index.mjs';
import { makeWorkspaceDataHttp } from '../../core/workspace-data/http.mjs';
import { createPageMover, REUSED } from '../../core/workspace-data/move.mjs';
import { openData } from '../../core/data-schema.mjs';
import { createVoiceHost } from '../../core/voice/host.mjs';
import { createVoicesStore, SWEEP_GRACE_MS, voicesOwner, voicesReferenceCheckOf } from '../../core/voice/notes-voices.mjs';

export const name = 'workspace-local-pages';
export const title = 'この PC のページ: サインインなしの個人のワークスペース・AI の読み書き・組織の会話での拒否・Plus との移動';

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
async function httpCall(handle, operation, body) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]);
  req.method = 'POST';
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

/** The reply Plus sends for an error of its store (request_id_reused is named CONFLICT there; a revision that moved on stays conflict) */
function plusReplyOf(error) {
  if (error?.code === 'NOT_FOUND') return refusal(404, { version: 1, code: 'NOT_FOUND' });
  if (error?.code === 'CONFLICT') return error.message === REUSED ? reusedOnPlus() : changedOnPlus();
  if (error?.code === 'INVALID') return refusal(400, { version: 1, code: 'bad_request' });
  return error;
}

async function signedOutTests(t, dir) {
  const calls = [];
  const team = randomUUID();
  const session = {
    status: async () => ({ signedIn: false }),
    client: { async request(_method, p) { calls.push(p); throw new PlusError({ status: 401, code: 'unauthenticated' }); } },
  };
  const workspaceOf = async id => id === 'own' ? 'personal' : id === 'team' ? team : null;
  const operations = () => createWorkspaceOperations({ session, workspaceOf, local: () => openWorkspaceStore(dir) });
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
      if (method === 'GET' && p === '/v1/tenants') return { tenants: [{ id: personal, kind: 'personal', own: true, name: 'Mine', role: 'owner' }] };
      if (p.endsWith('/grant')) return { tenantId: personal, ticket: 'opaque' };
      if (p.endsWith('/search')) return { pages: [{ pageId: plusPage, title: 'Plus のメモ', kind: 'page', databaseId: null }], more: false };
      if (p.endsWith('/readPage')) return { pageId: body.pageId, title: 'Plus のメモ', version: '1:1', markdown: '', blocks: [] };
      throw new PlusError({ status: 404, code: 'not_found' });
    } },
  };
  const deps = { modeOf: mode, workspace: createWorkspaceOperations({ session, workspaceOf: async id => id === 'own' ? 'personal' : null,
    local: () => openWorkspaceStore(dir) }) };
  const listed = await registry.invoke(own, 'workspace.listWorkspaces', {}, deps);
  t.ok('Plus の人の個人のワークスペースは、この PC と Plus の両方に置ける', listed.ok && listed.result.current === personal &&
    JSON.stringify(listed.result.items[0].places) === '["pc","plus"]' && listed.result.defaultPlace === 'plus');
  calls.length = 0;
  const local = await registry.invoke(own, 'workspace.readPage', { pageId: page.id }, deps);
  t.ok('この PC にある ID は、サインインしていてもこの PC で読む（Plus に許可を取りに行かない）',
    local.ok && local.result.title === '手元のメモ' && !calls.some(p => p.endsWith('/grant')));
  const remote = await registry.invoke(own, 'workspace.readPage', { pageId: plusPage }, deps);
  t.ok('この PC に無い ID は Plus で読む', remote.ok && remote.result.title === 'Plus のメモ');
  const both = await registry.invoke(own, 'workspace.search', {}, deps);
  t.ok('検索は両方の場所をまとめ、どこにあるかを印で返す', both.ok &&
    both.result.pages.some(hit => hit.pageId === page.id && hit.place === 'pc') &&
    both.result.pages.some(hit => hit.pageId === plusPage && hit.place === 'plus'));
  const limited = await registry.invoke(own, 'workspace.search', { limit: 1 }, deps);
  t.ok('まとめた検索も limit を守り、続きがあると言う', limited.ok && limited.result.pages.length === 1 && limited.result.more);
  reachable = false;
  const offline = await registry.invoke(own, 'workspace.search', {}, deps);
  t.ok('Plus につながらない間、検索はこの PC の分だけ返し、そのことを伝える', offline.ok && offline.result.plusUnavailable &&
    offline.result.pages.length > 0 && offline.result.pages.every(hit => hit.place === 'pc'));
  const offlineList = await registry.invoke(own, 'workspace.listWorkspaces', {}, deps);
  t.ok('Plus につながらない間も、個人のワークスペース（この PC）は一覧に出る', offlineList.ok && offlineList.result.plusUnavailable &&
    JSON.stringify(offlineList.result.items[0].places) === '["pc"]');
  t.ok('Plus につながらない間、この PC に無いページは Plus につながらないと言う（この PC にあると言わない）',
    (await registry.invoke(own, 'workspace.readPage', { pageId: plusPage }, deps)).code === 'WORKSPACE_UNAVAILABLE');
}

/**
 * A stand-in for the Plus relay of the personal workspace: a second store, answering like the relay does, with failures
 * that can be set per operation (fail.set(operation, (n) => error | a promise of one | undefined), n counting from 1).
 * Its errors, set or from its store, are what the host makes of the replies Plus sends (plusAnswer).
 */
function fakePlus(dir) {
  const counts = new Map();
  const fail = new Map();
  const log = [];
  async function remote(operation, input) {
    const n = (counts.get(operation) ?? 0) + 1;
    counts.set(operation, n);
    log.push(operation);
    const error = await fail.get(operation)?.(n);
    if (error) throw error;
    try {
      return withStore(dir, store => {
        if (operation === 'listPages') return store.listPages({ all: true, showInternal: true });
        // Plus takes block edits without a revision from the host
        if (operation === 'editBlocks') return store.editBlocks({ ...input, ifRevision: store.getPage({ id: input.id }).revision });
        if (operation === 'storageUsage') return { remainingBytes: 1_000_000 };
        return store[operation](input);
      });
    } catch (error) { throw await plusReplyOf(error); }
  }
  return { remote, fail, log, reset() { counts.clear(); fail.clear(); log.length = 0; } };
}

/** A page with a subpage, a database with two rows and an attachment, kept in the store of dir */
function tree(dir, label) {
  return withStore(dir, store => {
    const root = store.createPage({ title: label });
    const child = store.createPage({ parentId: root.id, title: label + 'の子' });
    const { database } = store.createDatabase({ parentId: root.id, title: label + 'の表' });
    store.createRow({ databaseId: database.id, title: label + 'の行1' });
    store.createRow({ databaseId: database.id, title: label + 'の行2' });
    const attachment = store.addAttachment({ pageId: child.id, name: 'note.txt', mediaType: 'text/plain', bytes: Buffer.from(label).toString('base64') });
    // On Plus a file is always placed in a page (an attachment nothing points at is not carried)
    store.editBlocks({ id: child.id, ifRevision: store.getPage({ id: child.id }).revision,
      edits: [{ type: 'insert', block: { type: 'file', attrs: { attachmentId: attachment.id, name: 'note.txt' } } }] });
    // the page, its subpage, the database and its two rows
    return { root, child, database, count: 5 };
  });
}

async function moveTests(t, pcDir, plusDir) {
  const plus = fakePlus(plusDir);
  const running = new Set();
  // One mover over a store opened for it, closed when the (async) call ends, as the host does (core/plus/page-moves.mjs)
  const withMover = async fn => {
    const local = openWorkspaceStore(pcDir);
    try { return await fn(createPageMover({ local, remote: plus.remote, running })); } finally { local.close(); }
  };
  const move = input => withMover(mover => mover.move(input));
  const pendingMoves = () => withStore(pcDir, local => createPageMover({ local, remote: plus.remote, running }).pending());
  const keptMoves = () => withStore(pcDir, local => createPageMover({ local, remote: plus.remote, running }).kept());
  const record = requestId => withStore(pcDir, store => store.transfer.moves.get(requestId));

  const shapes = await Promise.all([readOnlyError(), readOnlyRest(), reusedOnPlus(), changedOnPlus(), offline(), plusAnswer(notPlus)]);
  t.ok('偽の Plus の断りは、Plus の本番の応答の形をホストの Plus の口と中継に読ませて作る（読むだけ 2 つの形・使い回し・編集の重なり・つながらない・not_plus）',
    JSON.stringify(shapes.map(error => [error.code, error.message])) === JSON.stringify([['READ_ONLY', 'READ_ONLY'],
      ['READ_ONLY', 'workspace_read_only'], ['CONFLICT', 'CONFLICT'], ['CONFLICT', 'conflict'],
      ['UNAVAILABLE', 'Pleiad Plus cannot be reached'], ['FORBIDDEN', 'not_plus']]));

  // ---- this PC → Plus ----
  const first = tree(pcDir, '移すページ');
  const plan = await withMover(mover => mover.plan({ pageIds: [first.root.id], to: 'plus' }));
  t.ok('移す前の見積もりは、ページ・データベース・行・添付の数を数え、何も書かない', plan.pages === first.count &&
    plan.databases === 1 && plan.rows === 2 && plan.attachments === 1 && !plan.overCapacity && allPages(plusDir).length === 0);
  const key = randomUUID();
  plus.fail.set('createRow', n => n === 2 ? reusedOnPlus() : undefined);
  await assert.rejects(move({ pageIds: [first.root.id], to: 'plus', requestId: key }), code('CONFLICT'));
  t.ok('Plus へ移す途中で Plus が断ると（request_id_reused）、Plus に書いた分を消し、この PC のページはそのまま残る',
    titled(pcDir, '移すページ').length === 1 && allPages(pcDir).filter(page => page.title.startsWith('移すページ')).length === first.count &&
    allPages(plusDir).length === 0 && record(key).state === 'failed' && pendingMoves().length === 0);
  plus.reset();
  const done = await move({ pageIds: [first.root.id], to: 'plus', requestId: key });
  t.ok('同じ requestId でやり直すと最後まで移り、この PC から消える（ごみ箱へ）',
    done.to === 'plus' && titled(plusDir, '移すページ').length === 1 && titled(plusDir, '移すページの行2').length === 1 &&
    allPages(plusDir).length === first.count && titled(pcDir, '移すページ').length === 0);
  t.ok('添付と、行・子ページの親子も一緒に移る', withStore(plusDir, store => {
    const child = titled(plusDir, '移すページの子')[0];
    const [attachment] = store.getPage({ id: child.id }).attachments;
    return attachment && store.getAttachment({ id: attachment.id }).bytes === Buffer.from('移すページ').toString('base64') &&
      child.parentId === done.rootIds[0];
  }));
  const repeated = await move({ pageIds: [first.root.id], to: 'plus', requestId: key });
  t.ok('終わった移動を同じ requestId で呼び直しても、2 つ目の写しを作らない',
    JSON.stringify(repeated) === JSON.stringify(done) && allPages(plusDir).length === first.count);
  const reused = await move({ pageIds: [randomUUID()], to: 'plus', requestId: key }).catch(error => error);
  t.ok('同じ requestId で違う移動を頼むと断り、何も書かない', reused.code === 'CONFLICT' && reused.message === REUSED &&
    allPages(plusDir).length === first.count && JSON.stringify(record(key).pageIds) === JSON.stringify([first.root.id]) &&
    record(key).state === 'done');

  // A move that failed with nothing left on Plus, then a move that stops before it can take its part copy away (the
  // rollback cannot reach Plus either)
  const waiting = tree(pcDir, '待つページ');
  const waitingKey = randomUUID();
  plus.reset();
  plus.fail.set('createPage', n => n === 2 ? offline() : undefined);
  await assert.rejects(move({ pageIds: [waiting.root.id], to: 'plus', requestId: waitingKey }), code('UNAVAILABLE'));
  const second = tree(pcDir, '止まるページ');
  const stuck = randomUUID();
  plus.reset();
  plus.fail.set('createPage', n => n === 2 ? offline() : undefined);
  plus.fail.set('getPage', () => offline());
  await assert.rejects(move({ pageIds: [second.root.id], to: 'plus', requestId: stuck }), code('UNAVAILABLE'));
  t.ok('Plus に書いた分を消せないまま止まると、その移動は「終わっていない」として残る',
    titled(plusDir, '止まるページ').length === 1 && titled(pcDir, '止まるページ').length === 1 &&
    pendingMoves().some(entry => entry.requestId === stuck));
  plus.reset();
  await assert.rejects(move({ pageIds: [second.root.id], to: 'plus', requestId: randomUUID() }), error => error.code === 'CONFLICT');
  t.ok('終わっていない移動があると、別の requestId の移動は始めない（写しが 2 つにならない）', titled(plusDir, '止まるページ').length === 1);
  const waited = await move({ pageIds: [waiting.root.id], to: 'plus', requestId: waitingKey }).catch(error => error);
  t.ok('失敗で終わった移動も、ほかの移動が終わっていない間は、同じ requestId で呼び直しても始めない',
    waited.code === 'CONFLICT' && /has not finished/.test(waited.message) && record(waitingKey).state === 'failed' &&
    titled(plusDir, '待つページ').length === 0 && titled(pcDir, '待つページ').length === 1);
  await move({ pageIds: [second.root.id], to: 'plus', requestId: stuck });
  t.ok('同じ requestId で呼び直すと、残った写しを消してから移し直し、写しは 1 つだけになる',
    titled(plusDir, '止まるページ').length === 1 && titled(plusDir, '止まるページの行1').length === 1 &&
    titled(pcDir, '止まるページ').length === 0 && pendingMoves().length === 0);
  const resumed = await move({ pageIds: [waiting.root.id], to: 'plus', requestId: waitingKey });
  t.ok('終わっていない移動が片付いたあとは、失敗した移動も同じ requestId で最後まで移る', resumed.to === 'plus' &&
    titled(plusDir, '待つページ').length === 1 && titled(pcDir, '待つページ').length === 0);

  // Plus becomes read-only (the contract ended) in the middle of a move to Plus
  const third = tree(pcDir, '読むだけになるページ');
  const ended = randomUUID();
  plus.reset();
  plus.fail.set('addAttachment', () => readOnlyRest());
  plus.fail.set('deletePage', () => readOnlyError());
  await assert.rejects(move({ pageIds: [third.root.id], to: 'plus', requestId: ended }), code('READ_ONLY'));
  t.ok('移す途中で Plus が読むだけになっても（添付の口の workspace_read_only）、この PC のページは消えず、Plus に残った分を記録する',
    allPages(pcDir).filter(page => page.title.startsWith('読むだけになるページ')).length === third.count &&
    record(ended).state === 'failed' && record(ended).leftOnPlus?.length === 1 && pendingMoves().length === 0);
  const leftover = record(ended).leftOnPlus[0];
  t.ok('Plus に残った写しは、移動の状態（kept）に読むだけとして出る', keptMoves().some(entry => entry.requestId === ended &&
    entry.to === 'plus' && entry.readOnly && entry.onPlus[0] === leftover && entry.onPc[0] === third.root.id));
  plus.reset();

  // Stopped before anything left this PC
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(move({ pageIds: [third.root.id], to: 'plus', requestId: randomUUID(), signal: controller.signal }), code('STOPPED'));
  t.ok('止めると、何も移さずに終わる', titled(pcDir, '読むだけになるページ').length === 1 &&
    titled(plusDir, '読むだけになるページ').length === 1 && running.size === 0);

  const twice = await move({ pageIds: [third.root.id], to: 'plus', requestId: randomUUID() }).catch(error => error);
  t.ok('Plus に写しの一部が残っている間は、同じページを別の requestId で Plus へ移さない（写しが 2 つにならない）',
    twice.code === 'CONFLICT' && /left part of a copy/.test(twice.message) && titled(plusDir, '読むだけになるページ').length === 1 &&
    titled(pcDir, '読むだけになるページ').length === 1);
  plus.reset();
  plus.fail.set('deletePage', () => readOnlyError());
  const stillReadOnly = await move({ pageIds: [third.root.id], to: 'plus', requestId: ended }).catch(error => error);
  t.ok('同じ requestId で呼び直しても Plus がまだ読むだけなら、何も書かずに READ_ONLY で断り、残った写しを記録したまま',
    stillReadOnly.code === 'READ_ONLY' && record(ended).leftOnPlus?.[0] === leftover && !plus.log.includes('createPage') &&
    titled(plusDir, '読むだけになるページ').length === 1 && titled(pcDir, '読むだけになるページ').length === 1);
  plus.reset();
  const cleaned = await move({ pageIds: [third.root.id], to: 'plus', requestId: ended });
  t.ok('Plus が書けるようになってから同じ requestId で呼び直すと、残った写しを消してから移し、写しは 1 つだけ',
    cleaned.to === 'plus' && titled(plusDir, '読むだけになるページ').length === 1 &&
    allPages(plusDir).filter(page => page.title.startsWith('読むだけになるページ')).length === third.count &&
    titled(pcDir, '読むだけになるページ').length === 0 && !keptMoves().some(entry => entry.requestId === ended));

  // ---- Plus → this PC ----
  const onPlus = tree(plusDir, 'Plus のページ');
  plus.fail.set('getAttachment', () => offline());
  await assert.rejects(move({ pageIds: [onPlus.root.id], to: 'pc', requestId: randomUUID() }), code('UNAVAILABLE'));
  t.ok('この PC へ移す途中（読む間）に失敗すると、この PC には何も書かず、Plus のものはそのまま',
    titled(pcDir, 'Plus のページ').length === 0 && titled(plusDir, 'Plus のページ').length === 1 &&
    allPages(plusDir).filter(page => page.title.startsWith('Plus のページ')).length === onPlus.count && pendingMoves().length === 0);
  plus.reset();
  const back = randomUUID();
  plus.fail.set('deletePage', n => n === 1 ? offline() : undefined);
  await assert.rejects(move({ pageIds: [onPlus.root.id], to: 'pc', requestId: back }), code('MOVE_INCOMPLETE'));
  t.ok('この PC に書いたあと Plus から消せなかったら MOVE_INCOMPLETE（写しはこの PC に 1 つ、Plus のものは残る）',
    titled(pcDir, 'Plus のページ').length === 1 && titled(plusDir, 'Plus のページ').length === 1 && record(back).state === 'written');
  const finished = await move({ pageIds: [onPlus.root.id], to: 'pc', requestId: back });
  t.ok('同じ requestId で呼び直すと Plus から消して終わり、この PC の写しは増えない',
    finished.to === 'pc' && titled(plusDir, 'Plus のページ').length === 0 && titled(pcDir, 'Plus のページ').length === 1 &&
    allPages(pcDir).filter(page => page.title.startsWith('Plus のページ')).length === onPlus.count &&
    withStore(pcDir, store => store.getAttachment({ id: store.getPage({ id: titled(pcDir, 'Plus のページの子')[0].id }).attachments[0].id }).bytes)
      === Buffer.from('Plus のページ').toString('base64'));

  const kept = tree(plusDir, '契約が切れたページ');
  const keptKey = randomUUID();
  plus.fail.set('deletePage', () => readOnlyError());
  const keptResult = await move({ pageIds: [kept.root.id], to: 'pc', requestId: keptKey });
  t.ok('Plus が読むだけなら、この PC に写して Plus のものは消せずに残ったと返す',
    keptResult.readOnly && keptResult.keptOnPlus?.includes(kept.root.id) && titled(pcDir, '契約が切れたページ').length === 1);
  plus.reset();
  const copiedAgain = await move({ pageIds: [kept.root.id], to: 'pc', requestId: randomUUID() }).catch(error => error);
  t.ok('もう写したページを、別の requestId でもう一度この PC に写さない', copiedAgain.code === 'CONFLICT' &&
    /already copied/.test(copiedAgain.message) && titled(pcDir, '契約が切れたページ').length === 1);

  // Changed on Plus after the copy (Plus answers conflict to the delete): both copies are kept as well
  const edited = tree(plusDir, '向こうで直されたページ');
  const editedKey = randomUUID();
  plus.fail.set('deletePage', () => changedOnPlus());
  const editedResult = await move({ pageIds: [edited.root.id], to: 'pc', requestId: editedKey });
  plus.reset();
  const editedAgain = await move({ pageIds: [edited.root.id], to: 'pc', requestId: randomUUID() }).catch(error => error);
  t.ok('写したあと Plus で直されて残ったページも、別の requestId でもう一度この PC に写さない', editedResult.keptOnPlus?.includes(edited.root.id) &&
    !editedResult.readOnly && editedAgain.code === 'CONFLICT' && /already copied/.test(editedAgain.message) &&
    titled(pcDir, '向こうで直されたページ').length === 1 && titled(plusDir, '向こうで直されたページ').length === 1);
  const editedCopy = editedResult.pageIds[edited.root.id];
  const both = keptMoves();
  t.ok('両方に残ったページは、移動の状態（kept）に Plus の ID とこの PC の ID の組で出る（読むだけで残ったかも）',
    both.some(entry => entry.requestId === keptKey && entry.to === 'pc' && entry.readOnly && entry.onPlus[0] === kept.root.id &&
      entry.onPc[0] === keptResult.pageIds[kept.root.id]) &&
    both.some(entry => entry.requestId === editedKey && !entry.readOnly && entry.onPlus[0] === edited.root.id && entry.onPc[0] === editedCopy));
  withStore(pcDir, store => store.deletePage({ id: editedCopy, ifRevision: store.getPage({ id: editedCopy }).revision }));
  const afterDelete = await move({ pageIds: [edited.root.id], to: 'pc', requestId: randomUUID() });
  t.ok('この PC の写しを消せば、同じページをもう一度この PC へ移せる（写しは 1 つ）', afterDelete.to === 'pc' &&
    titled(pcDir, '向こうで直されたページ').length === 1 && titled(plusDir, '向こうで直されたページ').length === 0 &&
    !keptMoves().some(entry => entry.requestId === editedKey));

  const given = tree(plusDir, 'やめるページ');
  const givenKey = randomUUID();
  plus.fail.set('deletePage', () => offline());
  await assert.rejects(move({ pageIds: [given.root.id], to: 'pc', requestId: givenKey }), code('MOVE_INCOMPLETE'));
  plus.reset();
  const abandoned = await withMover(mover => mover.abandon(givenKey));
  t.ok('途中の移動をやめると、この PC に書いた写しを消し（ごみ箱へ）、Plus のものはそのまま',
    abandoned.state === 'abandoned' && titled(pcDir, 'やめるページ').length === 0 && titled(plusDir, 'やめるページ').length === 1 &&
    pendingMoves().length === 0);
  plus.reset();
  const rerun = await move({ pageIds: [given.root.id], to: 'pc', requestId: givenKey }).catch(error => error);
  t.ok('やめた移動を同じ requestId で呼び直すと MOVE_ABANDONED で断り、Plus に聞かず、この PC に写しを作らない',
    rerun.code === 'MOVE_ABANDONED' && plus.log.length === 0 && titled(pcDir, 'やめるページ').length === 0 &&
    titled(plusDir, 'やめるページ').length === 1 && record(givenKey).state === 'abandoned');

  // Two pages: the first left Plus, the second could not; giving the move up keeps the first one's copy here
  const firstOut = tree(plusDir, '先に消えたページ');
  const secondOut = tree(plusDir, '残ったページ');
  const splitKey = randomUUID();
  plus.fail.set('deletePage', n => n === 2 ? offline() : undefined);
  await assert.rejects(move({ pageIds: [firstOut.root.id, secondOut.root.id], to: 'pc', requestId: splitKey }), code('MOVE_INCOMPLETE'));
  plus.reset();
  const split = await withMover(mover => mover.abandon(splitKey));
  t.ok('Plus から一部だけ消えたあとでやめると、消えた分はこの PC の写しを残し、残った分だけ写しを消す（どのページも 1 つずつ）',
    split.keptOnPc?.length === 1 && titled(pcDir, '先に消えたページ').length === 1 && titled(plusDir, '先に消えたページ').length === 0 &&
    titled(pcDir, '残ったページ').length === 0 && titled(plusDir, '残ったページ').length === 1 && pendingMoves().length === 0);

  // ---- giving up a move to Plus that stopped with part of its copy there ----
  const dropped = tree(pcDir, 'やめて残すページ');
  const droppedKey = randomUUID();
  plus.fail.set('createPage', n => n === 2 ? offline() : undefined);
  plus.fail.set('getPage', () => offline());
  await assert.rejects(move({ pageIds: [dropped.root.id], to: 'plus', requestId: droppedKey }), code('UNAVAILABLE'));
  plus.reset();
  const droppedResult = await withMover(mover => mover.abandon(droppedKey));
  plus.reset();
  const droppedAgain = await move({ pageIds: [dropped.root.id], to: 'plus', requestId: droppedKey }).catch(error => error);
  t.ok('Plus へ移す途中でやめると Plus の写しを消し、同じ requestId で呼び直しても MOVE_ABANDONED で断って何も書かない',
    droppedResult.state === 'abandoned' && droppedAgain.code === 'MOVE_ABANDONED' && plus.log.length === 0 &&
    titled(plusDir, 'やめて残すページ').length === 0 && titled(pcDir, 'やめて残すページ').length === 1 && pendingMoves().length === 0);

  // ---- the host's moves (core/plus/page-moves.mjs) with its Plus client, from the screen and from the AI ----
  let member = true;
  const client = createPlusClient({ config: { apiBase: 'https://plus.test' }, getIdToken: async () => 'token', fetchFn: async url =>
    new URL(url).pathname !== '/v1/tenants' ? reply(404, { error: { code: 'not_found', message: 'not_found' } })
      : member ? reply(200, { tenants: [{ id: randomUUID(), kind: 'personal', own: true, name: 'Mine', role: 'owner' }] }) : notPlus() });
  const session = { status: async () => ({ signedIn: true, uid: 'user' }), client };
  const hostMoves = createPageMoves({ session, openLocal: () => openWorkspaceStore(pcDir) });
  const screen = makeWorkspaceDataHttp(pcDir, { authorize: () => true, backend: { async run() { return {}; } }, local: true, moves: hostMoves });
  const screenRerun = await httpCall(screen, 'movePages', { pageIds: [given.root.id], to: 'pc', requestId: givenKey });
  t.ok('画面から呼び直しても、やめた移動は 409 MOVE_ABANDONED', screenRerun.status === 409 &&
    screenRerun.body.code === 'MOVE_ABANDONED' && titled(pcDir, 'やめるページ').length === 0);
  const screenStatus = await httpCall(screen, 'moveStatus', {});
  t.ok('画面の移動の状態に、両方に残ったページ（kept）が出る', screenStatus.status === 200 && screenStatus.body.running === null &&
    screenStatus.body.pending.length === 0 && screenStatus.body.kept.length === 1 && screenStatus.body.kept[0].requestId === keptKey &&
    screenStatus.body.kept[0].readOnly === true);
  const deps = { modeOf: mode, workspace: createWorkspaceOperations({ session, moves: hostMoves, local: () => openWorkspaceStore(pcDir),
    workspaceOf: async id => id === 'own' ? 'personal' : null }) };
  const aiRerun = await approved(own, 'workspace.movePages', { pageIds: [dropped.root.id], to: 'plus', requestId: droppedKey }, deps);
  t.ok('AI が呼び直しても、やめた移動は MOVE_ABANDONED で断る', aiRerun.code === 'MOVE_ABANDONED' && Boolean(aiRerun.card) &&
    titled(pcDir, 'やめて残すページ').length === 1 && titled(plusDir, 'やめて残すページ').length === 0);
  member = false;
  const notMember = await approved(own, 'workspace.movePages', { pageIds: [dropped.root.id], to: 'plus', requestId: randomUUID() }, deps);
  const screenNotMember = await httpCall(screen, 'movePages', { pageIds: [dropped.root.id], to: 'plus', requestId: randomUUID() });
  t.ok('Plus が not_plus で断ると、AI の移動は PLUS_REQUIRED、画面は 403 FORBIDDEN（何も移さない）', notMember.code === 'PLUS_REQUIRED' &&
    screenNotMember.status === 403 && screenNotMember.body.code === 'FORBIDDEN' && screenNotMember.body.message === 'not_plus' &&
    titled(pcDir, 'やめて残すページ').length === 1 && titled(plusDir, 'やめて残すページ').length === 0);
}

async function moveOpTests(t, pcDir, plusDir) {
  const plus = fakePlus(plusDir);
  const running = new Set();
  const withMover = fn => {
    const local = openWorkspaceStore(pcDir);
    return Promise.resolve().then(() => fn(createPageMover({ local, remote: plus.remote, running }))).finally(() => local.close());
  };
  const moves = { plan: input => withMover(mover => mover.plan(input)), move: input => withMover(mover => mover.move(input)) };
  let signedIn = true;
  const team = randomUUID();
  const session = { status: async () => signedIn ? { signedIn: true, uid: 'user' } : { signedIn: false },
    client: { async request() { return { tenants: [] }; } } };
  const deps = { modeOf: mode, workspace: createWorkspaceOperations({ session, moves, local: () => openWorkspaceStore(pcDir),
    workspaceOf: async id => id === 'own' ? 'personal' : id === 'team' ? team : null }) };
  const page = tree(pcDir, 'カードで移すページ');
  const input = { pageIds: [page.root.id], to: 'plus', requestId: randomUUID() };
  const result = await approved(own, 'workspace.movePages', input, deps);
  const rows = Object.fromEntries(result.card?.change.rows.map(row => [row.path, JSON.parse(row.after)]) ?? []);
  t.ok('AI の移動は承認のカードに、移し先と移る数を出してから移す', result.ok && rows['workspace.move.to'] === 'plus' &&
    rows['workspace.move.pages'] === page.count && rows['workspace.move.attachments'] === 1 &&
    titled(plusDir, 'カードで移すページ').length === 1 && titled(pcDir, 'カードで移すページ').length === 0);
  const other = tree(pcDir, '別のページ');
  const again = await approved(own, 'workspace.movePages', { ...input, pageIds: [other.root.id] }, deps);
  t.ok('AI の移動も、同じ requestId の違う移動は REQUEST_ID_REUSED', again.code === 'REQUEST_ID_REUSED' &&
    titled(pcDir, '別のページ').length === 1);
  const late = tree(pcDir, '戻れない点を知らせるページ');
  let passed = 0;
  await withMover(mover => mover.move({ pageIds: [late.root.id], to: 'plus', requestId: randomUUID(), unstoppable: () => { passed++; } }));
  const early = tree(pcDir, '戻れない点の前で止まるページ');
  const earlyStop = new AbortController();
  earlyStop.abort();
  let passedEarly = 0;
  await assert.rejects(withMover(mover => mover.move({ pageIds: [early.root.id], to: 'plus', requestId: randomUUID(),
    signal: earlyStop.signal, unstoppable: () => { passedEarly++; } })), code('STOPPED'));
  t.ok('移動は、元を消し始める戻れない点を過ぎるときに一度だけ知らせ、止められた移動は知らせない', passed === 1 && passedEarly === 0 &&
    titled(plusDir, '戻れない点を知らせるページ').length === 1 && titled(pcDir, '戻れない点の前で止まるページ').length === 1);
  t.ok('組織の会話からは移せない', (await approved(teamActor, 'workspace.movePages', { ...input, requestId: randomUUID() }, deps)).code === 'WORKSPACE_FORBIDDEN');
  signedIn = false;
  t.ok('サインインしていなければ移せない', (await approved(own, 'workspace.movePages', { ...input, requestId: randomUUID() }, deps)).code === 'WORKSPACE_SIGN_IN_REQUIRED');
}

/** The screen's POST /workspace-data/<operation> with place */
async function httpTests(t, pcDir) {
  const asked = [];
  const backend = { async run(operation, input) { asked.push([operation, input]); return { from: 'plus' }; } };
  const call = httpCall;
  const both = makeWorkspaceDataHttp(pcDir, { authorize: () => true, backend, local: true });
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
  t.ok('移動の口は moves を渡したホストだけ', (await call(both, 'moveStatus', {})).status === 404);
}

/**
 * Stopping a move through the host (core/plus/page-moves.mjs): before the pages leave their first place the move ends with
 * everything where it was; after it, stop says it cannot stop and the move is finished
 */
async function hostStopTests(t, pcDir, plusDir) {
  const plus = fakePlus(plusDir);
  // A step of the move can be held where the test wants to ask the host to stop (match picks the operation; the first one is held)
  let gate = null;
  const hold = match => {
    let reached;
    let release;
    const arrived = new Promise(resolve => { reached = resolve; });
    const open = new Promise(resolve => { release = resolve; });
    let taken = false;
    gate = async operation => { if (taken || !match(operation)) return; taken = true; reached(); await open; };
    return { arrived, release };
  };
  const session = { status: async () => ({ signedIn: true, uid: 'user' }),
    client: { async request() { return { tenants: [{ id: randomUUID(), kind: 'personal', own: true, name: 'Mine', role: 'owner' }] }; } } };
  const moves = createPageMoves({ session, openLocal: () => openWorkspaceStore(pcDir),
    relayOf: () => ({ run: async (operation, input) => { await gate?.(operation); return plus.remote(operation, input); } }) });

  const before = tree(pcDir, '地点の前で止めるページ');
  const beforeKey = randomUUID();
  const early = hold(() => true);
  const earlyMove = moves.move({ pageIds: [before.root.id], to: 'plus', requestId: beforeKey }).catch(error => error);
  await early.arrived;
  const earlyRunning = moves.status().running;
  const earlyAnswer = moves.stop({ requestId: beforeKey });
  early.release();
  const earlyOutcome = await earlyMove;
  t.ok('ホストの中止は、戻れない点の前なら止まり（stopping: true）、ページは元の所に残って Plus には何も残らない',
    earlyRunning?.stoppable === true && earlyAnswer.stopping === true && earlyAnswer.stoppable === true &&
    earlyOutcome.code === 'STOPPED' && titled(pcDir, '地点の前で止めるページ').length === 1 &&
    titled(plusDir, '地点の前で止めるページ').length === 0 && moves.status().running === null);

  const after = tree(plusDir, '地点の後で止められないページ');
  const afterKey = randomUUID();
  const late = hold(operation => operation === 'deletePage');
  const lateMove = moves.move({ pageIds: [after.root.id], to: 'pc', requestId: afterKey }).catch(error => error);
  await late.arrived;
  const lateRunning = moves.status().running;
  const lateAnswer = moves.stop({ requestId: afterKey });
  late.release();
  const lateOutcome = await lateMove;
  t.ok('ホストの中止は、戻れない点を過ぎたら止められないと返し（stopping: false, stoppable: false）、移動は最後まで終わる',
    lateRunning?.stoppable === false && lateAnswer.stopping === false && lateAnswer.stoppable === false &&
    lateOutcome.to === 'pc' && titled(pcDir, '地点の後で止められないページ').length === 1 &&
    titled(plusDir, '地点の後で止められないページ').length === 0 && moves.status().running === null);
  assert.throws(() => moves.stop({ requestId: afterKey }), code('NOT_FOUND'));

  // A move to this PC that stopped with its copy written here (Plus could not be changed) and is run again: only taking the
  // pages from Plus is left, so it cannot be stopped from the start
  const written = tree(plusDir, '写しを書いたあとに再開するページ');
  const writtenKey = randomUUID();
  plus.fail.set('deletePage', () => offline());
  const interrupted = await moves.move({ pageIds: [written.root.id], to: 'pc', requestId: writtenKey }).catch(error => error);
  plus.reset();
  const resumed = hold(operation => operation === 'deletePage');
  const resumedMove = moves.move({ pageIds: [written.root.id], to: 'pc', requestId: writtenKey }).catch(error => error);
  await resumed.arrived;
  const resumedRunning = moves.status().running;
  const resumedAnswer = moves.stop({ requestId: writtenKey });
  resumed.release();
  const resumedOutcome = await resumedMove;
  t.ok('写しを書いたあとで止まった移動を再開すると、すぐ止められなくなり、中止は stoppable: false で断り、最後まで終わる',
    interrupted.code === 'MOVE_INCOMPLETE' && resumedRunning?.stoppable === false &&
    resumedAnswer.stopping === false && resumedAnswer.stoppable === false && resumedOutcome.to === 'pc' &&
    titled(pcDir, '写しを書いたあとに再開するページ').length === 1 && titled(plusDir, '写しを書いたあとに再開するページ').length === 0);

  // While a move runs, a second move and a give-up are refused with CONFLICT and leave the running move as it is
  const busy = tree(plusDir, '走っている間に割り込まれるページ');
  const other = tree(plusDir, '割り込もうとするページ');
  const busyKey = randomUUID();
  plus.fail.set('deletePage', () => offline());
  const stopped = await moves.move({ pageIds: [busy.root.id], to: 'pc', requestId: busyKey }).catch(error => error);
  plus.reset();
  const running = hold(operation => operation === 'deletePage');
  const busyMove = moves.move({ pageIds: [busy.root.id], to: 'pc', requestId: busyKey }).catch(error => error);
  await running.arrived;
  const second = await moves.move({ pageIds: [other.root.id], to: 'pc', requestId: randomUUID() }).catch(error => error);
  const gaveUp = await moves.abandon({ requestId: busyKey }).catch(error => error);
  const still = moves.status().running;
  const busyOutcome = (running.release(), await busyMove);
  t.ok('走っている間の 2 つ目の移動とやめるは CONFLICT（Another move is running）で断られ、走っている移動は書き換わらない',
    stopped.code === 'MOVE_INCOMPLETE' && second.code === 'CONFLICT' && /Another move is running/.test(second.message) &&
    gaveUp.code === 'CONFLICT' && /Another move is running/.test(gaveUp.message) &&
    still?.requestId === busyKey && still.to === 'pc' && busyOutcome.to === 'pc' &&
    still.pageIds?.length === 1 && still.pageIds[0] === busy.root.id &&
    moves.status().finished?.requestId === busyKey && moves.status().finished.result === busyOutcome &&
    titled(pcDir, '走っている間に割り込まれるページ').length === 1 && titled(plusDir, '割り込もうとするページ').length === 1 &&
    titled(pcDir, '割り込もうとするページ').length === 0 && moves.status().running === null);
}

/**
 * The notetaker's voice files (core/voice/notes-voices.mjs) and pages leaving for Plus: the cleanup never removes a file a block
 * still points at. The host pins the refs of anything it writes to Plus before the write (onPlusWrite), and the cleanup says
 * "not referenced" only for a file written on this PC that no page here (trash included) points at, all pages read.
 * The host and the cleanup are the real ones (core/voice/host.mjs with the check core/server.mjs gives it).
 */
async function voiceSweepTests(t, pcDir, plusDir, dataDir) {
  const plus = fakePlus(plusDir);
  const clock = { at: Date.now() };
  const host = createVoiceHost({ dataDir, endpoint: async () => null, getPrefs: async () => ({}), uiLang: () => 'ja', t: key => key,
    resolveThread: async () => null, env: { PLEIAD_VOICE_MODEL: 'off' }, now: () => clock.at,
    voicesReferenced: async () => withStore(pcDir, store => voicesReferenceCheckOf(store)) });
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

    const moved = write(pcOwner('p-moved'));          // its page is moved to Plus
    const blockOut = write(pcOwner('p-block'));       // its block is copied into a Plus page and the PC page deleted
    const unreached = write(pcOwner('p-unreached'));  // its page is moved while Plus cannot be reached
    const stays = write(pcOwner('p-stays'));          // its page stays on this PC
    const copied = write(pcOwner('p-copied'));        // its block is copied to another page here and the first page deleted
    const orphan = write(pcOwner('p-orphan'));        // nothing points at it
    const plusOwned = write({ place: 'plus', page: 'p-plus', block: 'b1' });
    const otherTenant = write({ place: 'plus', page: 'p-team', block: 'b1', tenant: 'team-1' });
    const ownerless = write(null);

    const movedPage = pageWith(pcDir, '声の特徴を持つページ', moved);
    const blockPage = pageWith(pcDir, 'ブロックを Plus へ写すページ', blockOut);
    const unreachedPage = pageWith(pcDir, 'Plus に届かないときに移すページ', unreached);
    pageWith(pcDir, 'この PC に残るページ', stays);
    const original = pageWith(pcDir, '複製元のページ', copied);
    pageWith(pcDir, '複製先のページ', copied);
    withStore(pcDir, store => store.deletePage({ id: original.id, ifRevision: store.getPage({ id: original.id }).revision }));

    // The host's wiring (core/server.mjs): every Plus write goes through onPlusWrite first, and a failed pin stops the write
    const onPlusWrite = (_operation, input) => { host.pinVoicesIn(input); };
    let reachable = true;
    const given = [];
    const relayOf = options => {
      given.push(options.onWrite);
      return { run: async (operation, input) => {
        await options.onWrite?.(operation, input);
        if (!reachable) throw await offline();
        return plus.remote(operation, input);
      } };
    };
    const session = { status: async () => ({ signedIn: true, uid: 'user' }),
      client: { async request() { return { tenants: [{ id: randomUUID(), kind: 'personal', own: true, name: 'Mine', role: 'owner' }] }; } } };
    const moves = createPageMoves({ session, openLocal: () => openWorkspaceStore(pcDir), relayOf, onPlusWrite });

    await moves.move({ pageIds: [movedPage.id], to: 'plus', requestId: randomUUID() });
    t.ok('PC から Plus へ移すとき、移動は Plus の中継に onPlusWrite を渡し、ブロックが指す声の特徴のファイルを書く前に pin する（owner を外す）',
      given.length > 0 && given.every(onWrite => onWrite === onPlusWrite) && titled(plusDir, '声の特徴を持つページ').length === 1
      && !owned(moved) && owned(stays) && owned(orphan));

    // A block copied into a Plus page through the relay (the screen's and the AI's Plus writes), then the PC page deleted
    const plusPage = withStore(plusDir, store => store.createPage({ title: 'ブロックを受ける Plus のページ' }));
    await relayOf({ onWrite: onPlusWrite }).run('editBlocks', { id: plusPage.id, edits: [{ type: 'insert', block: notetaker(blockOut) }] });
    withStore(pcDir, store => store.deletePage({ id: blockPage.id, ifRevision: store.getPage({ id: blockPage.id }).revision }));
    t.ok('Plus のページへブロックを書くときも、書く前に pin する', !owned(blockOut));

    reachable = false;
    const failed = await moves.move({ pageIds: [unreachedPage.id], to: 'plus', requestId: randomUUID() }).catch(error => error);
    reachable = true;
    t.ok('Plus に届かないときは移らず、ページはこの PC に残る', failed instanceof Error && titled(pcDir, 'Plus に届かないときに移すページ').length === 1);

    emptyTrash();
    const check = await withStore(pcDir, store => voicesReferenceCheckOf(store));
    const verdicts = Object.fromEntries(Object.entries({ moved, blockOut, unreached, stays, copied, orphan, plusOwned, otherTenant, ownerless })
      .map(([label, ref]) => [label, check({ ref, owner: voicesOwner(JSON.parse(fs.readFileSync(path.join(voicesDir, `${ref}.json`), 'utf8')).owner) })]));
    t.ok('整理の判定: この PC のページが指していれば true、pin したもの・Plus やほかのワークスペースで書いたもの・owner の無いものは null、誰も指していない pc のものだけ false',
      JSON.stringify(verdicts) === JSON.stringify({ moved: null, blockOut: null, unreached: true, stays: true, copied: true, orphan: false,
        plusOwned: null, otherTenant: null, ownerless: null }), JSON.stringify(verdicts));

    clock.at += SWEEP_GRACE_MS + 1000;
    await host.sweepVoices();
    clock.at += SWEEP_GRACE_MS;
    await host.sweepVoices();
    const left = Object.fromEntries(Object.entries({ moved, blockOut, unreached, stays, copied, orphan, plusOwned, otherTenant, ownerless })
      .map(([label, ref]) => [label, voices.has(ref)]));
    t.ok('整理を続けても、Plus へ移した・Plus へ写した・Plus に届かなかった・複製して元を消した・Plus で書いたファイルは残り、誰も指していないファイルだけが消える',
      JSON.stringify(left) === JSON.stringify({ moved: true, blockOut: true, unreached: true, stays: true, copied: true, orphan: false,
        plusOwned: true, otherTenant: true, ownerless: true }), JSON.stringify(left));

    // A page here that cannot be read makes the whole round "not sure": nothing is removed
    const lost = write(pcOwner('p-lost'));
    const raw = openData(pcDir);
    try { raw.db.prepare('INSERT INTO workspace_trash (id, deleted_at, payload) VALUES (?, ?, ?)').run(randomUUID(), new Date().toISOString(), 'not a payload'); }
    finally { raw.release(); }
    const partial = await withStore(pcDir, store => voicesReferenceCheckOf(store));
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
    await moveTests(t, dir('moves-pc'), dir('moves-plus'));
    await moveOpTests(t, dir('op-pc'), dir('op-plus'));
    await hostStopTests(t, dir('stop-pc'), dir('stop-plus'));
    await httpTests(t, dir('http-pc'));
    await voiceSweepTests(t, dir('voice-pc'), dir('voice-plus'), dir('voice-data'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
