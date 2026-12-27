import { createWorkspaceOperations } from '../../core/plus/workspace.mjs';
import { createCallPages } from '../../core/call/pages.mjs';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createPagesHttp, PAGES_PATH } from '../../relay/pages.mjs';
import { RowError } from '../../relay/rows/contract.mjs';
import { createPagesClient } from '../../core/workspace-data/client.mjs';
import { openWorkspaceData } from '../../core/workspace-data/index.mjs';
import { toBase64 } from '../../core/workspace-data-core/validation.mjs';

export const name = 'relay-pages';
export const title = '自分のサーバーのページの口: PC のストアと同じ結果・持ち主ごとの区切り・途中で切れた添付・合図と断り';

const ROOT = '00000000-0000-4000-8000-000000000001';
const CHILD = '00000000-0000-4000-8000-000000000002';
const BLOCK = '00000000-0000-4000-8000-000000000003';
const FILE = '00000000-0000-4000-8000-000000000004';
const DB = '00000000-0000-4000-8000-000000000005';
const ROW = '00000000-0000-4000-8000-000000000006';
const CUT = '00000000-0000-4000-8000-000000000007';
const bytes = text => toBase64(new TextEncoder().encode(text));
const paragraph = text => ({ type: 'paragraph', content: [{ type: 'text', text }] });

/** 中継の代わり。資格は「Bearer <持ち主の名前>」。revoked に入れた名前は断る */
async function serve(dir) {
  const revoked = new Set(), errors = [];
  const who = req => {
    const owner = /^Bearer (\w+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (!owner || revoked.has(owner)) throw new RowError('UNAUTHORIZED');
    return owner;
  };
  const pages = createPagesHttp({ dir, scopeOf: req => ({ ownerUid: who(req) }), viewerOf: req => ({ uid: who(req) }), onError: e => errors.push(e) });
  const server = http.createServer((req, res) => {
    if (req.url.startsWith(PAGES_PATH)) return void pages.handle(req, res);
    res.writeHead(404).end('not found');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}`;
  const clientOf = owner => createPagesClient({ url: route => url + route, headers: () => ({ authorization: `Bearer ${owner}` }) });
  return {
    url, pages, revoked, errors, clientOf,
    async close() { pages.close(); server.closeAllConnections(); server.close(); await once(server, 'close'); },
  };
}

/** 置き場の下の、添付と書きかけのファイル */
function attachedFiles(dir) {
  return fs.readdirSync(dir, { recursive: true }).map(String).filter(file => /(^|[\\/])attachments[\\/]/.test(file));
}

const codeOf = async work => { try { await work; return 'ok'; } catch (error) { return error.code; } };

/** 同じ操作を通して、結果を並べる。run は PC のストアか、サーバーの client */
async function scenario(run) {
  const out = [];
  const keep = async (operation, input) => { const result = await run(operation, input); out.push([operation, result]); return result; };
  const root = await keep('createPage', { id: ROOT, title: '親' });
  await keep('createPage', { id: CHILD, parentId: ROOT, title: '子' });
  const edited = await keep('editBlocks', { id: ROOT, ifRevision: (await run('getPage', { id: ROOT })).revision,
    edits: [{ type: 'insert', block: { ...paragraph('探したい言葉'), attrs: { blockId: BLOCK } } }] });
  await keep('addAttachment', { id: FILE, pageId: ROOT, name: 'memo.txt', mediaType: 'text/plain', bytes: bytes('添付の中身') });
  await keep('getAttachment', { id: FILE });
  await keep('getPage', { id: ROOT });
  await keep('listPages', { all: true });
  await keep('search', { text: '探したい' });
  await keep('createDatabase', { id: DB, title: '表' });
  await keep('createRow', { id: ROW, databaseId: DB, title: '1 行目' });
  await keep('getView', { databaseId: DB, viewId: (await run('getDatabase', { id: DB })).views[0].id });
  await keep('exportWorkspace', {});
  await keep('exportMarkdown', { pageId: ROOT });
  const removed = await keep('deletePage', { id: ROOT, ifRevision: (await run('getPage', { id: ROOT })).revision });
  await keep('listPages', { all: true });
  await keep('search', { text: '探したい' });
  await keep('listTrash', {});
  await keep('restorePage', { deletionId: removed.deletionId });
  await keep('getAttachment', { id: FILE });
  await keep('search', { text: '探したい' });
  return { out, root, edited };
}

// 版の印・時刻・乱数の ID は置き場ごとに違うので、比べる前に落とす
const volatile = new Set(['createdAt', 'updatedAt', 'deletedAt', 'snapshot', 'vector', 'update', 'deletionId']);
const comparable = value => JSON.stringify(value, (key, item) => volatile.has(key) ? undefined
  : typeof item === 'string' ? item.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<id>') : item);

export default async function (t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-relay-pages-'));
  const serverDir = path.join(dir, 'server'), pcDir = path.join(dir, 'pc');
  let relay = await serve(serverDir);
  let local;
  try {
    const server = relay.clientOf('agent');
    let connected = server;
    const workspace = createWorkspaceOperations({ session: { status: async () => ({ signedIn: false }) },
      workspaceOf: async () => 'personal', ownPages: () => connected, placeStatus: () => ({ current: { kind: 'server', link: 'ok' } }) });
    const screen = async (operation, input) => workspace.runScreen(operation, input,
      await workspace.prepareScreen('own', undefined, 'server', { operation }));
    const agent = async (op, input) => workspace.execute(op, input, await workspace.prepare('own', op, input));
    const created = await screen('createPage', { title: 'サーバーのページ', requestId: ROOT });
    const initial = await agent('readPage', { pageId: created.id });
    await agent('writePage', { pageId: created.id, baseVersion: initial.version, requestId: BLOCK,
      change: { kind: 'appendBlocks', blocks: [paragraph('追記')] } });
    const found = await agent('search', { query: 'サーバー' });
    const removed = await screen('deletePage', { id: created.id, ifRevision: (await server.run('getPage', { id: created.id })).revision });
    const empty = await server.run('listPages');
    await screen('restorePage', { deletionId: removed.deletionId });
    const list = await workspace.list('own');
    t.ok('AI の作成・読み書き・検索・削除・復元は自分のサーバーだけを使う', list.defaultPlace === 'server' &&
      list.items[0].places.join() === 'server' && initial.title === created.title && found.pages[0].place === 'server' &&
      !empty.length && (await agent('readPage', { pageId: created.id })).markdown.includes('追記'));
    const grant = await workspace.prepareScreen('own', undefined, 'server', { operation: 'listPages' });
    connected = relay.clientOf('agent');
    const reconnectError = await workspace.runScreen('listPages', {}, grant).catch(error => error.code);
    t.ok('再接続前に許可した操作を新しい接続へ送らない', reconnectError === 'WORKSPACE_UNAVAILABLE');
    const alice = relay.clientOf('alice'), bob = relay.clientOf('bob');

    // ---- PC のストアと同じ結果
    local = openWorkspaceData(pcDir);
    const onPc = await scenario(async (operation, input) => operation === 'capabilities' ? null : local[operation](input));
    const onServer = await scenario((operation, input) => alice.run(operation, input));
    const differs = onPc.out.findIndex((step, i) => comparable(step) !== comparable(onServer.out[i]));
    t.ok('ページの読み書き・検索・添付・データベース・控え・削除とごみ箱が、PC のストアと同じ結果になる', differs < 0 && onPc.out.length === onServer.out.length,
      differs < 0 ? '' : `${differs}: ${onPc.out[differs][0]}`);
    t.ok('戻した後も、添付を読めて本文を検索できる', (await alice.run('getAttachment', { id: FILE })).bytes === bytes('添付の中身')
      && (await alice.run('search', { text: '探したい' })).some(hit => hit.pageId === ROOT));

    // ---- 通話の記録は、自分のサーバーの同じ口へ書く（2 台は同じ決まった id に寄る）
    const callT = (key, params) => key === 'agent:callPages.parent' ? 'Call records'
      : key === 'agent:callPages.channel' ? 'Channel' : `${params.channel} call ${params.date} ${params.time}`;
    const openServerPages = () => (operation, input) => alice.run(operation, input);
    const callPagesA = createCallPages({ file: path.join(dir, 'server-call-pages-a.json'), openPages: openServerPages, enabled: () => true, t: callT });
    const callPagesB = createCallPages({ file: path.join(dir, 'server-call-pages-b.json'), openPages: openServerPages, enabled: () => true, t: callT });
    const serverRoom = { kind: 'channel', channelId: 'channel-1' };
    const serverCall = { callId: 'call-server', room: serverRoom, channelId: serverRoom.channelId, channelName: 'Channel', threadId: 'start-1', startId: 'start-1', noticeId: 'end-1',
      startedAt: 1_800_000_000_000, endedAt: 1_800_000_060_000, workspaceId: null, keep: true };
    const serverChunk = { hostId: 'host-1', call: serverCall, selfId: 'person-1', selfName: 'Self', offset: 0, complete: true,
      posts: [{ id: 'row-1', at: 1_800_000_000_100, author: { kind: 'person', id: 'person-1', name: 'Self' }, text: 'Hello' }] };
    const serverMadeA = await callPagesA.save(serverChunk);
    const serverMadeB = await callPagesB.save(serverChunk);
    const serverPage = await alice.run('getPage', { id: serverMadeA.pageId });
    t.ok('通話の記録を自分のサーバーに作り、2 台目の同期は同じページに寄る',
      serverMadeA.created === true && serverMadeB.created === false && serverMadeA.pageId === serverMadeB.pageId
      && serverPage.blocks[0]?.attrs.origin.host === 'host-1' && serverPage.parentId !== null);
    const beforeServerDelete = (await alice.run('listPages', { all: true, showInternal: true })).length;
    await alice.run('deletePage', { id: serverMadeA.pageId, ifRevision: serverPage.revision });
    const serverGone = await callPagesB.save(serverChunk);
    t.ok('自分のサーバーのゴミ箱にある通話の記録は作り直さない',
      serverGone.reason === 'gone' && (await alice.run('listPages', { all: true, showInternal: true })).length === beforeServerDelete - 1);

    // ---- PC の控えを、そのままサーバーへ取り込める（移行が使う形）
    const carried = relay.clientOf('carol');
    const imported = await carried.run('importWorkspace', { bundle: local.exportWorkspace(), requestId: '00000000-0000-4000-8000-000000000008' });
    const again = await carried.run('importWorkspace', { bundle: local.exportWorkspace(), requestId: '00000000-0000-4000-8000-000000000008' });
    const there = await carried.run('exportWorkspace');
    const here = local.exportWorkspace();
    t.ok('PC の控えをサーバーに取り込むと、件数と添付の中身が合い、同じ requestId の送り直しで増えない',
      JSON.stringify(imported) === JSON.stringify(again) && there.pages.length === here.pages.length
      && there.rows.length === here.rows.length && there.databases.length === here.databases.length
      && JSON.stringify(there.attachments.map(item => item.bytes)) === JSON.stringify(here.attachments.map(item => item.bytes)),
      `${there.pages.length} / ${here.pages.length}`);

    // ---- 別の持ち主
    const seen = await alice.run('getPage', { id: ROOT });
    const denied = await Promise.all([
      codeOf(bob.run('getPage', { id: ROOT })),
      codeOf(bob.run('getAttachment', { id: FILE })),
      codeOf(bob.run('getRow', { id: ROW })),
      codeOf(bob.run('updatePage', { id: ROOT, title: 'x' })),
      codeOf(bob.run('deletePage', { id: ROOT, ifRevision: seen.revision })),
      codeOf(bob.run('addAttachment', { pageId: ROOT, name: 'x', bytes: bytes('x') })),
      codeOf(bob.run('exportWorkspace', { pageIds: [ROOT] })),
    ]);
    t.ok('別の持ち主のページ・添付・行は、読むことも書くこともできない（NOT_FOUND）', denied.every(code => code === 'NOT_FOUND'), denied.join(','));
    const bobs = [await bob.run('listPages', { all: true }), await bob.run('search', { text: '探したい' }), await bob.run('listTrash'),
      (await bob.run('exportWorkspace')).pages];
    t.ok('別の持ち主の一覧・検索・ごみ箱・控えに、ほかの持ち主の物が出ない', bobs.every(list => list.length === 0), JSON.stringify(bobs.map(list => list.length)));
    t.ok('ホストと端末の資格は、同じ持ち主の同じページを読む',
      await fetch(relay.url + PAGES_PATH + 'getPage', { method: 'POST', headers: { authorization: 'Bearer alice', 'x-pleiad-device': 'd1' },
        body: JSON.stringify({ id: ROOT }) }).then(async res => (await res.json()).title) === '親');

    // ---- 断り
    const stale = await alice.run('updatePage', { id: ROOT, title: 'x', ifRevision: -1 }).catch(error => error);
    t.ok('版の食い違いは PC と同じ CONFLICT（409）で、何も変えない',
      stale.code === 'CONFLICT' && stale.status === 409 && (await alice.run('getPage', { id: ROOT })).title === '親');
    t.ok('資格が合わなければ UNAUTHORIZED、口に無い操作は NOT_FOUND',
      await codeOf(relay.clientOf('').run('listPages')) === 'UNAUTHORIZED' && await codeOf(alice.run('close')) === 'NOT_FOUND'
      && await codeOf(alice.run('transfer')) === 'NOT_FOUND' && await codeOf(alice.run('constructor')) === 'NOT_FOUND');
    const huge = http.request(relay.url + PAGES_PATH + 'addAttachment', { method: 'POST',
      headers: { authorization: 'Bearer alice', 'content-length': 600 * 1024 * 1024 } });
    huge.on('error', () => {});
    huge.flushHeaders();
    const [tooLarge] = await once(huge, 'response');
    huge.destroy();
    t.ok('本文の上限を超える長さは、読む前に 413 で断る', tooLarge.statusCode === 413, String(tooLarge.statusCode));

    // ---- 途中で切れた添付の送信
    const before = attachedFiles(serverDir);
    const whole = JSON.stringify({ id: CUT, pageId: ROOT, name: 'cut.bin', bytes: bytes('途中で切れる添付'.repeat(1000)) });
    // 半分で切る。全部届いて見える JSON でも、言った長さに足りなければ書かない。長さを言わない送り方（chunked）も同じ
    for (const [sent, length] of [[whole.slice(0, whole.length / 2), Buffer.byteLength(whole)], [whole, Buffer.byteLength(whole) + 10],
      [whole.slice(0, whole.length / 2), null]]) {
      const req = http.request(relay.url + PAGES_PATH + 'addAttachment', { method: 'POST',
        headers: { authorization: 'Bearer alice', ...(length && { 'content-length': length }) } });
      req.on('error', () => {});
      await new Promise(resolve => req.write(sent, resolve));
      await delay(100);
      req.destroy();
      await delay(100);
    }
    const after = await alice.run('getPage', { id: ROOT });
    t.ok('途中で切れた添付の送信は、ファイルも行も残さず、失敗の記録も出さない',
      JSON.stringify(attachedFiles(serverDir)) === JSON.stringify(before) && !before.some(file => file.endsWith('.tmp'))
      && after.attachments.every(item => item.id !== CUT) && relay.errors.length === 0,
      JSON.stringify({ before: before.length, after: attachedFiles(serverDir).length, errors: relay.errors.length }));
    await alice.run('addAttachment', JSON.parse(whole));
    t.ok('切れた後に送り直すと 1 件入る', (await alice.run('getPage', { id: ROOT })).attachments.filter(item => item.id === CUT).length === 1);

    // ---- 変化の合図
    const listen = async owner => {
      const controller = new AbortController();
      const res = await fetch(relay.url + PAGES_PATH + 'events', { headers: { authorization: `Bearer ${owner}` }, signal: controller.signal });
      const got = { text: '', ended: false };
      void (async () => {
        try { for await (const chunk of res.body) got.text += Buffer.from(chunk).toString('utf8'); } catch { /* 切った */ }
        got.ended = true;
      })();
      return { got, count: () => got.text.split('data: {}').length - 1, stop: () => controller.abort() };
    };
    const mine = await listen('alice'), theirs = await listen('bob');
    const page = await alice.run('getPage', { id: ROOT });
    await alice.run('search', { text: '探したい' });
    await alice.run('exchange', { id: ROOT, generation: page.generation, vector: page.vector });
    await delay(100);
    t.ok('読むだけの操作は合図を出さない', mine.count() === 0, mine.got.text);
    await alice.run('updatePage', { id: ROOT, title: '直した' });
    for (let i = 0; i < 50 && mine.count() === 0; i++) await delay(20);
    await delay(100);
    t.ok('書き込みは、その持ち主の events にだけ中身の無い合図を出す', mine.count() === 1 && theirs.count() === 0 && !mine.got.text.includes('直した'),
      JSON.stringify([mine.got.text, theirs.got.text]));
    relay.revoked.add('alice');
    await relay.pages.recheck();
    for (let i = 0; i < 50 && !mine.got.ended; i++) await delay(20);
    t.ok('資格を取り消すと、その持ち主の events だけを切る', mine.got.ended && !theirs.got.ended);
    theirs.stop();
    relay.revoked.clear();

    // ---- 起動し直し
    await relay.close();
    relay = await serve(serverDir);
    t.ok('中継を起動し直しても、ページと添付が残る',
      (await relay.clientOf('alice').run('getPage', { id: ROOT })).title === '直した'
      && (await relay.clientOf('alice').run('getAttachment', { id: FILE })).bytes === bytes('添付の中身'));

    // ---- 口が無い・つながらない
    const answering = async (status, body) => {
      const server = http.createServer((req, res) => res.writeHead(status).end(body));
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const url = `http://127.0.0.1:${server.address().port}`;
      const client = createPagesClient({ url: route => url.replace('http', 'ws') + route, headers: () => ({}) });
      const code = await codeOf(client.run('listPages'));
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
      return [code, await codeOf(client.run('listPages'))];
    };
    const [old, gone] = await answering(404, 'not found');
    const [none] = await answering(501, '{"error":"NO_STORAGE"}');
    t.ok('古い中継と保存先の無い中継は NO_STORAGE、つながらなければ UNAVAILABLE', old === 'NO_STORAGE' && none === 'NO_STORAGE' && gone === 'UNAVAILABLE',
      [old, none, gone].join(','));
    t.ok('想定しない失敗は記録されていない', relay.errors.length === 0, String(relay.errors[0]?.code ?? ''));
  } finally {
    local?.close();
    await relay.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
