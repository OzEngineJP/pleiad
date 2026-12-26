import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PlusError, createPlusClient } from '../../core/plus/client.mjs';
import { createPlusWorkspacePages, relayErrorOf } from '../../core/plus/workspace-pages.mjs';
import { STORAGE_LIMIT, createPlusStorageOperations, isStorageLimit, normalizeStorageUsage, storagePath }
  from '../../core/plus/storage.mjs';
import { WorkspaceRelayError } from '../../core/plus/workspace-operations.mjs';
import { makeWorkspaceDataHttp } from '../../core/workspace-data/http.mjs';
import { createPlusBrowserTransport } from '../../web/transport.mjs';
import { createPlusWorkspaceReader } from '../../web/ui/data/plus-workspace.mjs';
import { startFakePlus } from '../lib/fake-plus.mjs';
import { installFakePlusWorkspace } from '../lib/fake-plus-workspace.mjs';

export const name = 'plus-storage';
export const title = 'ストレージ（保存容量）: 使用量の読み取りを、デスクトップの中継とブラウザー版が同じ組み立てで Plus から読む';

const failure = async promise => promise.then(() => undefined, error => error);

// 使用量の答えの読み方・誤りの名前・操作の組み立て（Plus へ出す口は差し替え）
async function sharedTests(t) {
  const full = { usedBytes: 800, limitBytes: 1000, remainingBytes: 200, filesBytes: 500, hostsBytes: 300, hostsKnown: true, warningPercent: 80, canAddCapacity: true };
  t.ok('使用量の答えは、そのままの欄で読める', JSON.stringify(normalizeStorageUsage(full)) === JSON.stringify(full));
  t.ok('ホストの分が分からないとき（hostsKnown が偽）は hostsBytes を null にする',
    normalizeStorageUsage({ ...full, hostsKnown: false, hostsBytes: 300 }).hostsBytes === null
    && normalizeStorageUsage({ ...full, hostsKnown: true, hostsBytes: null }).hostsBytes === null);
  t.ok('使用量か上限が数でない答えは読めない（バナーを出さない側に倒す）',
    normalizeStorageUsage({ ...full, usedBytes: '800' }) === undefined && normalizeStorageUsage({ ...full, limitBytes: -1 }) === undefined
    && normalizeStorageUsage(null) === undefined && normalizeStorageUsage([]) === undefined);
  t.ok('警告の段階は 0・80・95・100 だけ。ほかの値のときは使った割合から決める',
    normalizeStorageUsage({ ...full, warningPercent: 50 }).warningPercent === 80
    && normalizeStorageUsage({ usedBytes: 950, limitBytes: 1000 }).warningPercent === 95
    && normalizeStorageUsage({ usedBytes: 1000, limitBytes: 1000 }).warningPercent === 100
    && normalizeStorageUsage({ usedBytes: 10, limitBytes: 1000 }).warningPercent === 0);
  t.ok('残り・容量の追加の欄が無いときは、上限と使用量から残りを決め、容量の追加は出さない（canAddCapacity は true のときだけ true）',
    normalizeStorageUsage({ usedBytes: 300, limitBytes: 1000 }).remainingBytes === 700
    && normalizeStorageUsage({ usedBytes: 300, limitBytes: 1000 }).canAddCapacity === false
    && normalizeStorageUsage({ ...full, canAddCapacity: 'yes' }).canAddCapacity === false);

  t.ok('413 workspace_storage_limit は、誤りの名前の残り方 3 通り（code・message・body）のどれでも見分ける',
    isStorageLimit({ code: STORAGE_LIMIT }) && isStorageLimit({ code: 'QUOTA_EXCEEDED', message: STORAGE_LIMIT })
    && isStorageLimit({ body: { code: STORAGE_LIMIT } }) && isStorageLimit({ body: { error: { code: STORAGE_LIMIT } } })
    && !isStorageLimit({ code: 'QUOTA_EXCEEDED', message: 'pages' }) && !isStorageLimit(undefined));
  t.ok('Plus の道は、tenant の id を符号化して、口の prefix（/v1 か /session）の下に置く',
    storagePath('/v1', 'a b', 'usage') === '/v1/tenants/a%20b/storage/usage' && storagePath('/session', 't1', 'usage') === '/session/tenants/t1/storage/usage');

  // 組み立て（Plus の口は差し替え）
  const calls = [];
  const send = answer => ({ app: { storageRequest: async (...args) => { calls.push(args); return typeof answer === 'function' ? answer(...args) : answer; } } });
  const ok = createPlusStorageOperations(send(full));
  t.ok('使用量は GET usage を 1 回だけ呼ぶ（重い一覧は呼ばない）', JSON.stringify(await ok.storageUsage({})) === JSON.stringify(full)
    && calls.length === 1 && calls[0][0] === 'GET' && calls[0][1] === 'usage' && calls[0][2] === undefined);
  const unreadable = await failure(createPlusStorageOperations(send({ nope: true })).storageUsage({}));
  t.ok('読めない使用量は UNAVAILABLE（画面は、バナーを出さないだけ）', unreadable instanceof WorkspaceRelayError && unreadable.code === 'UNAVAILABLE');
  const other = Object.assign(new Error('later'), { code: 'unavailable', status: 503 });
  t.ok('Plus の誤りは、組み立てを変えずそのまま投げる', (await failure(createPlusStorageOperations(send(() => { throw other; })).storageUsage({}))) === other);
}

// ホストの HTTP の口: ローカルのストアは使用量を持たない（404）。Plus につながる backend は容量の誤りを {code, message, quota} で返す
async function hostHttpTests(t) {
  const calls = [];
  const backend = { run: async (operation, input) => {
    calls.push([operation, input]);
    if (input.full) throw new WorkspaceRelayError('QUOTA_EXCEEDED', 'いっぱいです', { quota: { kind: 'storage', limit: 10 } });
    return { operation };
  } };
  const post = async (server, operation, body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/workspace-data/${operation}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  const serve = async handler => {
    const server = http.createServer((req, res) => { void handler(req, res, new URL(req.url, 'http://x').pathname); });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return server;
  };
  const local = await serve(makeWorkspaceDataHttp(os.tmpdir(), { authorize: () => true }));
  const plus = await serve(makeWorkspaceDataHttp(os.tmpdir(), { authorize: () => true, backend }));
  try {
    const localUsage = await post(local, 'storageUsage', {});
    t.ok('ローカルのストアには使用量が無い（404 NOT_FOUND。画面はバナーを出さない）',
      localUsage.status === 404 && localUsage.body.code === 'NOT_FOUND');
    const noDelete = await post(local, 'deleteAttachment', { id: 'a', pageId: 'p' });
    const noRestore = await post(local, 'restoreAttachment', { ids: ['a'] });
    t.ok('ローカルのストアにはごみ箱が無い（添付の削除・戻すは 404 NOT_FOUND。画面は「ファイルを削除」を出さない）',
      noDelete.status === 404 && noDelete.body.code === 'NOT_FOUND' && noRestore.status === 404 && noRestore.body.code === 'NOT_FOUND');
    const usage = await post(plus, 'storageUsage', {});
    t.ok('Plus につながる backend は、使用量の操作をそのまま回す', usage.status === 200 && usage.body.operation === 'storageUsage' && calls.at(-1)[0] === 'storageUsage');
    const refused = await post(plus, 'storageUsage', { full: true });
    t.ok('容量で断られた操作は、413 と Plus の文（message）と quota を画面へ返す',
      refused.status === 413 && refused.body.code === 'QUOTA_EXCEEDED' && refused.body.message === 'いっぱいです' && refused.body.quota.limit === 10);
  } finally {
    await Promise.all([local, plus].map(server => new Promise(resolve => server.close(resolve))));
  }
}

async function browserTests(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plus-storage-browser-'));
  const plus = await startFakePlus();
  const fake = installFakePlusWorkspace(plus, { dir: path.join(root, 'personal') });
  const { session } = fake.state;
  const requests = [];
  const send = (url, init = {}) => {
    requests.push({ method: init.method ?? 'GET', path: url, csrf: init.headers?.['X-CSRF-Token'], authorization: init.headers?.Authorization });
    return fetch(plus.url + url, { ...init, headers: { ...init.headers, cookie: session.cookie } });
  };
  const startup = `/_app/releases/${session.release}/startup.json`;
  const open = (extra = {}) => {
    const transport = createPlusBrowserTransport(startup, { search: '' }, send);
    const reader = createPlusWorkspaceReader({ ...transport, ...extra }, { location: { href: 'http://app.localhost/#pages', assign() {} }, fetch: send });
    return { reader, run: (operation, input = {}) => reader.requestWorkspace(operation, input) };
  };
  const sent = operation => fake.state.operations.filter(item => item.operation === operation);
  try {
    const writer = open();
    fake.state.storage.usage = { usedBytes: 850_000_000, limitBytes: 1_000_000_000, filesBytes: 600_000_000, hostsBytes: 250_000_000, hostsKnown: true, canAddCapacity: true };
    const usage = await writer.run('storageUsage');
    const usageHttp = requests.find(item => item.path.endsWith('/storage/usage'));
    t.ok('ブラウザー版の使用量は、自分の tenant の /session/tenants/{id}/storage/usage へ GET（クッキーだけ。Authorization は付けない）',
      usageHttp.method === 'GET' && usageHttp.path === `/session/tenants/${fake.state.tenantId}/storage/usage` && !usageHttp.csrf && !usageHttp.authorization
      && sent('storage.usage').length === 1 && sent('storage.usage')[0].tenant === fake.state.tenantId && sent('storage.usage')[0].session === true);
    t.ok('使用量は Plus の答えをそのまま読み、警告の段階（80）と残りも持つ',
      usage.usedBytes === 850_000_000 && usage.remainingBytes === 150_000_000 && usage.warningPercent === 80 && usage.hostsKnown === true && usage.canAddCapacity === true);
    t.ok('使用量の取得だけで、一覧（workspace-data）は呼ばない', !fake.state.operations.some(item => item.operation === 'listPages'));

    const lockedReader = open({ writable: false });
    t.ok('読み取り専用の読み手も使用量は読める（メーターは書き込みではない）', (await lockedReader.run('storageUsage')).usedBytes === 850_000_000);
    t.ok('使用量を読むだけでは、ストレージへ書き込み（POST・DELETE）を送らない', !requests.some(item => item.method !== 'GET' && item.path.includes('/storage/')));

    fake.state.storage.usageFail = { status: 503, body: { error: { code: 'unavailable', message: 'later' } } };
    const down = await failure(writer.run('storageUsage'));
    t.ok('使用量が取れない（503）ときは UNAVAILABLE を返す（画面はバナーを出さず、誤りも出さない）', down?.code === 'UNAVAILABLE' && down.status === 503);
    fake.state.storage.usageFail = { status: 404, body: { error: { code: 'not_found', message: 'storage' } } };
    t.ok('ストレージを持たない版の Plus（404）は NOT_FOUND', (await failure(writer.run('storageUsage')))?.code === 'NOT_FOUND');

    // 添付が保存容量で断られたとき（画面は「保存容量がいっぱいのため、追加できませんでした」を出す）
    const attachment = { id: '11111111-1111-4111-8111-111111111111', pageId: '22222222-2222-4222-8222-222222222222', name: '大.bin', bytes: Buffer.from('x').toString('base64') };
    const page = await writer.run('createPage', { id: attachment.pageId, parentId: null, requestId: attachment.id, title: '' });
    fake.state.failOn = { operation: 'sharing.addAttachment', status: 413, body: { error: { code: STORAGE_LIMIT, message: 'storage is full' } } };
    const full = await failure(writer.run('addAttachment', { ...attachment, pageId: page.id }));
    t.ok('保存容量で断られた添付は、ブラウザー版では 413 QUOTA_EXCEEDED + 名前 workspace_storage_limit で、isStorageLimit が見分ける',
      full?.code === 'QUOTA_EXCEEDED' && full.status === 413 && full.message === STORAGE_LIMIT && isStorageLimit(full));
    fake.state.failOn = { operation: 'sharing.addAttachment', status: 413, body: { version: 1, code: 'QUOTA_EXCEEDED', quota: { kind: 'file-size', limit: 4 } } };
    const tooBig = await failure(writer.run('addAttachment', { ...attachment, pageId: page.id }));
    t.ok('1 ファイルの上限（file-size）は保存容量とは別: isStorageLimit は偽', tooBig?.code === 'QUOTA_EXCEEDED' && !isStorageLimit(tooBig));
  } finally {
    fake.close();
    await plus.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function desktopTests(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plus-storage-desktop-'));
  const plus = await startFakePlus();
  const fake = installFakePlusWorkspace(plus, { dir: path.join(root, 'personal') });
  const real = createPlusClient({ config: { apiBase: plus.url }, getIdToken: async () => 'id-token' });
  const pages = createPlusWorkspacePages({ session: { status: async () => ({ signedIn: true, uid: 'user-1', email: 'user@example.com' }), client: real } });
  const sent = operation => fake.state.operations.filter(item => item.operation === operation);
  try {
    fake.state.storage.usage = { usedBytes: 1_000_000_000, limitBytes: 1_000_000_000, filesBytes: 1_000_000_000, hostsBytes: null, hostsKnown: false, canAddCapacity: false };
    const usage = await pages.run('storageUsage', {});
    t.ok('デスクトップの使用量は、ログイン（Bearer）で /v1/tenants/{id}/storage/usage を読み、100 の段階を返す',
      usage.warningPercent === 100 && usage.remainingBytes === 0 && usage.hostsBytes === null && sent('storage.usage')[0].tenant === fake.state.tenantId
      && /^Bearer /.test(sent('storage.usage')[0].authorization) && !sent('storage.usage')[0].session);
    let failWith, unreachable = 0;
    const lost = createPlusWorkspacePages({ session: { status: async () => ({ signedIn: true, uid: 'user-1', email: 'user@example.com' }),
      client: { request: async () => { throw new PlusError(failWith); } } }, onUnreachable: () => unreachable++ });
    const calls = [];
    for (failWith of [{ code: 'network' }, { code: 'unavailable', status: 503 }, { code: 'forbidden', status: 403 }]) {
      await failure(lost.run('listPages', {}));
      calls.push(unreachable);
    }
    t.ok('届かない・503 の時だけ、保存先の確かめ直しを頼む', calls.join() === '1,2,2', calls.join());
    t.ok('ログインしていなければ Plus へ出さず UNAUTHORIZED', await (async () => {
      const signedOut = createPlusWorkspacePages({ session: { status: async () => ({ signedIn: false }), client: real } });
      return (await failure(signedOut.run('storageUsage', {})))?.code === 'UNAUTHORIZED';
    })());

    const attachment = { id: '33333333-3333-4333-8333-333333333333', pageId: '44444444-4444-4444-8444-444444444444', name: '大.bin', bytes: Buffer.from('x').toString('base64') };
    await pages.run('createPage', { id: attachment.pageId, parentId: null, requestId: attachment.id, title: '' });
    fake.state.failOn = { operation: 'sharing.addAttachment', status: 413, body: { error: { code: STORAGE_LIMIT, message: 'storage is full' } } };
    const full = await failure(pages.run('addAttachment', attachment));
    t.ok('保存容量で断られた添付は、デスクトップでは 413 QUOTA_EXCEEDED + 名前 workspace_storage_limit で、isStorageLimit が見分ける',
      full?.code === 'QUOTA_EXCEEDED' && full.status === 413 && isStorageLimit(full) && isStorageLimit(relayErrorOf(full)));
  } finally {
    fake.close();
    await plus.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

export default async function (t) {
  await sharedTests(t);
  await hostHttpTests(t);
  await browserTests(t);
  await desktopTests(t);
}
