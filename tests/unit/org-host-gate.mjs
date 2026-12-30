// 組織の会話を動かす関所（core/server.mjs の requireWorkspaceHost）と、画面以外の接続から作る会話の置き場所。
// 偽の Plus（tests/lib/fake-plus.mjs）の GET /v1/hosts を遅らせ、送信がそれを待つか・何回読むかを数える。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { startServer } from '../lib/server.mjs';
import { randomBytes, randomUUID } from 'node:crypto';
import { createRelay } from '../../relay/server.mjs';
import { connectDevice, pairDevice } from '../lib/remote-device.mjs';
import { startFakePlus } from '../lib/fake-plus.mjs';
import { startPlusHost, PLUS_ACCOUNT } from '../lib/plus-host.mjs';
import { open } from '../lib/ws-client.mjs';
import { seedChannels } from '../lib/places.mjs';
import { createSharedTurnLedger } from '../../core/remote/shared-host.mjs';
import { BROWSER_SCOPE_HEADER } from '../../core/remote/browser-workspace.mjs';

export const name = 'org-host-gate';
export const title = '組織の会話の関所: 新しく確かめた共有先は Plus を待たず、古ければ読み直し、読めなければ断る。中継越しの端末の新しい会話は選んでいる所に作る';

const TEAM = randomUUID();
const PERSONAL = randomUUID();
const FRESH_MS = 1500;   // 共有先の見直しの間隔（PLEIAD_SHARED_RECHECK_MS）。これより新しい確かめは使い回す
const ROUND_TRIP_MS = 400;   // Plus との往復を装う遅れ
const ENV = { PLEIAD_BACKENDS: 'fake', PLEIAD_BIND: '127.0.0.1', PLEIAD_SHARED_RECHECK_MS: String(FRESH_MS) };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function markTeam(dir, id, workspaceId) {
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
  const db = new DatabaseSync(path.join(dir, 'pleiad.db'));
  try {
    const row = db.prepare('SELECT data FROM conversations WHERE id = ?').get(id);
    if (!row) throw new Error(`no conversation ${id}`);
    const data = JSON.parse(row.data);
    data.info = { ...data.info, workspaceId };
    db.prepare('UPDATE conversations SET data = ? WHERE id = ?').run(JSON.stringify(data), id);
  } finally { db.close(); }
}

async function ownHostOf(server) {
  for (let i = 0; i < 100; i++) {
    const host = Object.values(server.plus.state.hosts).find(h => h.uid === PLUS_ACCOUNT.uid);
    if (host) return host;
    await sleep(100);
  }
  throw new Error('この PC が Plus に登録されない');
}

function ledgerRules(t) {
  let clock = 1_000;
  const ledger = createSharedTurnLedger({ now: () => clock });
  t.ok('一度も読めていなければ新しくない', !ledger.isSharedFresh(TEAM, FRESH_MS));
  ledger.syncShared([TEAM]);
  t.ok('読めた直後の共有先は新しい', ledger.isSharedFresh(TEAM, FRESH_MS) && ledger.isSharedFresh(TEAM.toUpperCase(), FRESH_MS));
  t.ok('共有していない組織は新しくない', !ledger.isSharedFresh('tenant-b', FRESH_MS));
  clock += FRESH_MS;
  t.ok('見直しの間隔が過ぎたら古い', !ledger.isSharedFresh(TEAM, FRESH_MS));
  ledger.syncShared([TEAM]);
  ledger.markRemoved([TEAM]);
  t.ok('外された知らせは、新しい確かめの中でもすぐ効く', !ledger.isSharedFresh(TEAM, FRESH_MS) && ledger.isRemoved(TEAM));
}

async function sendGate(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-org-host-gate-'));
  let server = await startServer({ env: ENV, dataDir: dir });
  let client = await open({ port: server.port, token: server.token });
  const sessionId = (await client.cmd('newSession', { backend: 'fake', cwd: dir })).sessionId;
  await client.runTurn({ prompt: 'hello', sessionId, cwd: dir, backend: 'fake', mode: 'bypass' }, { ms: 30_000 });
  client.close();
  await server.kill();
  markTeam(dir, sessionId, TEAM);

  server = await startPlusHost({ env: ENV, dataDir: dir });
  client = await open({ port: server.port, token: server.token });
  try {
    const plus = server.plus.state;
    (await ownHostOf(server)).workspaces = [{ tenantId: TEAM, kind: 'organization', shared: true }];
    plus.delayMs = { 'GET /v1/hosts': ROUND_TRIP_MS };
    const reads = () => plus.calls.filter(c => c.method === 'GET' && c.path === '/v1/hosts').length;
    const send = async (prompt) => {
      const before = reads();
      const start = performance.now();
      const error = await client.runTurn({ prompt, sessionId, cwd: dir, backend: 'fake', mode: 'bypass' }, { ms: 30_000 }).then(() => null, e => e);
      return { ms: performance.now() - start, reads: reads() - before, error };
    };

    const first = await send('first');
    t.ok('確かめたことが無ければ、Plus を読んでから送る', !first.error && first.reads === 1 && first.ms >= ROUND_TRIP_MS, JSON.stringify(first));
    const fresh = await send('fresh');
    t.ok('新しく確かめた共有先なら、Plus を待たずに送る', !fresh.error && fresh.reads === 0 && fresh.ms < ROUND_TRIP_MS, JSON.stringify(fresh));

    await sleep(FRESH_MS + 100);
    const stale = await send('stale');
    t.ok('見直しの間隔が過ぎていれば、Plus を読み直してから送る', !stale.error && stale.reads === 1 && stale.ms >= ROUND_TRIP_MS, JSON.stringify(stale));

    await sleep(FRESH_MS + 100);
    plus.down = true;
    const down = await send('down');
    plus.down = false;
    t.ok('古くて Plus が読めなければ、前に共有中だったものでも断る', /HOST_NOT_IN_WORKSPACE|組織のワークスペースにつながっていません/.test(String(down.error?.code ?? down.error?.message ?? down.error)),
      String(down.error?.message ?? down.error));
    const back = await send('back');
    t.ok('Plus が戻れば読み直して送る', !back.error && back.reads === 1, JSON.stringify(back));
  } finally {
    client.close();
    await server.stop();
  }
}

async function pairedTarget(t, client, dir) {
  const enrollSecret = randomBytes(32).toString('base64url');
  const relay = createRelay({ enrollSecret, logger: () => {} });
  let device;
  try {
    const { port } = await relay.listen(0, '127.0.0.1');
    await client.cmd('setRemoteSettings', { relayUrl: `http://127.0.0.1:${port}`, enrollSecret, enabled: true });
    await client.cmd('sharedHostPolicySet', { tenantId: TEAM, folders: [dir], secrets: [] });
    const { payload } = await client.cmd('remotePairingStart'), from = client.mark();
    const pairing = pairDevice({ payload, platform: 'android' });
    const { request } = await client.waitFor(e => e.type === 'remotePairing' && e.phase === 'request', { from });
    await client.cmd('remotePairingApprove', { id: request.id });
    device = await connectDevice(await pairing.result);
    const socket = await device.ws('/ws');
    async function command(command) {
      const id = randomUUID();
      await socket.send(JSON.stringify({ kind: 'command', command, id, args: {} }));
      for (;;) {
        const reply = JSON.parse(await socket.next());
        if (reply.id === id) return reply;
      }
    }
    const { result, code } = await command('workspaceHosts');
    t.ok('ペアリング端末のチーム投稿先は接続中の PC だけ', result?.workspaceId === TEAM &&
      result.localShared && result.localAccepts && !result.localNeedsFolder && result.hosts.length === 0, code);
    t.ok('ペアリング端末に共有設定の変更を許さない', (await command('sharedHostPolicySet')).code === 'host_only');
  } finally {
    device?.close();
    await relay.close();
  }
}

// チームのチャンネルのスレッドは、共有していて持ち主が同意したホストでだけ始める
async function threadGate(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-org-host-thread-'));
  await fs.writeFile(path.join(dir, 'prefs.json'), JSON.stringify({ botEnablement: { enabled: true, since: 0 } }));
  await fs.writeFile(path.join(dir, 'plus-workspace.json'),
    JSON.stringify({ version: 1, uid: PLUS_ACCOUNT.uid, tenantId: TEAM, kind: 'organization' }) + '\n', 'utf8');
  const team = 'c_000000000aaaaaa';
  await seedChannels(dir, [{ id: team, kind: 'channel', name: 'team', workspaceId: TEAM,
    people: [{ uid: PLUS_ACCOUNT.uid, addedBy: null, addedAt: Date.now() }], createdAt: Date.now() }]);
  const server = await startPlusHost({ env: ENV, dataDir: dir, plusOptions: { tenants: [{ id: TEAM, kind: 'organization', name: 'team', role: 'member', own: false }] } });
  const client = await open({ port: server.port, token: server.token });
  try {
    const invoke = (op, args) => client.cmd('invoke', { op, args }).then(result => ({ result }), e => ({ code: e.code ?? e.message, text: e.message }));
    const post = (channelId, args = {}) => invoke('channels.post', { channelId, text: 'hello', ...args });
    const consent = value => client.cmd('sharedHostPolicySet', { consent: value });
    const refused = r => r.code === 'HOST_NOT_IN_WORKSPACE';
    const share = async list => { (await ownHostOf(server)).workspaces = list; await sleep(FRESH_MS + 100); };
    await consent(true);
    const says = async key => (await Promise.all(['ja', 'en'].map(async lang => JSON.parse(await fs.readFile(new URL(`../../web/locales/${lang}/server.json`, import.meta.url), 'utf8')).remote[key])));
    await share([]);
    t.ok('チームに共有していないホストでは、チームのスレッドを始めない', refused(await post(team)));
    await consent(false);
    const unshared = await post(team);
    t.ok('共有も同意も無ければ、共有していないことを先に知らせる', refused(unshared) && (await says('workspaceHostRequired')).includes(unshared.text), JSON.stringify(unshared));
    await share([{ tenantId: TEAM, kind: 'organization', shared: true }]);
    const closed = await post(team);
    t.ok('共有していても、持ち主が同意していなければ始めず、設定 › 共有 で許せることを知らせる', refused(closed) && (await says('hostConsentRequired')).includes(closed.text), JSON.stringify(closed));
    await consent(true);
    server.plus.route('GET', `/v1/tenants/${TEAM}/directory`, (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ tenantId: TEAM, members: [{ uid: PLUS_ACCOUNT.uid, role: 'member' }] }));
    });
    const root = await post(team);
    await pairedTarget(t, client, dir);
    t.ok('共有していて同意もあれば、普通のメンバーの PC でも、持ち主の入っているチャンネルで始められる', Boolean(root.result?.id), JSON.stringify(root));
    await consent(false);
    const reply = await post(team, { threadId: root.result?.id });
    t.ok('始めた後のスレッドへの返信は断らない', reply.result?.threadId === root.result?.id, JSON.stringify(reply));
    const branch = await invoke('channels.branchThread', { channelId: team, threadId: root.result?.id, atPostId: root.result?.id });
    t.ok('分岐も新しいスレッドなので始めない', refused(branch), JSON.stringify(branch));
    const { result } = await invoke('channels.read', { channelId: team });
    t.ok('断った時は何も書かない', result?.posts?.length === 1 && result.posts[0].id === root.result?.id, JSON.stringify(result?.posts?.map(p => p.id)));
    const reads = server.plus.state.calls.filter(({ path: at }) => at.startsWith('/v1/tenants?')).length;
    t.ok('組織の一覧は、ログインや共有が変わった時だけ読む', reads > 0 && reads < 15, String(reads));
  } finally {
    client.close();
    await server.stop();
  }
}

// 組織のクラウドも、持ち主の役割で決める（人のサインインは無いので、持ち主は起動の時に渡され、役割はホストの資格で読む）。
// メンバーの画面から、持ち主との DM と、持ち主の入っていない DM で始めてみた結果を返す
async function cloudThreadGate(t, role) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-org-host-cloud-'));
  await fs.writeFile(path.join(dir, 'prefs.json'), JSON.stringify({ botEnablement: { enabled: true, since: 0 } }));
  const [mine, others] = ['c_000000000aaaaaa', 'c_000000000bbbbbb'];
  const direct = (id, uids) => ({ id, kind: 'direct', name: '', workspaceId: TEAM, people: uids.map(uid => ({ uid, addedBy: null, addedAt: Date.now() })), createdAt: Date.now() });
  await seedChannels(dir, [direct(mine, ['cloud-owner', 'user-x']), direct(others, ['user-x', 'user-y'])]);
  const plus = await startFakePlus();
  plus.route('POST', '/v1/cloud-runtime/directory', (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ tenantId: TEAM, members: [{ uid: 'cloud-owner', role }] }));
  });
  const handle = path.join(dir, 'browser-handle');
  const server = await startServer({ dataDir: dir, entry: fileURLToPath(new URL('../lib/cloud-browser-server.mjs', import.meta.url)), env: { ...ENV,
    TEST_BROWSER_HANDLE: handle, TEST_BROWSER_SCOPE: JSON.stringify({ uid: 'user-x', owner: false, workspaceRole: 'member', cloudShared: true }),
    PLEIAD_PLUS_API: plus.url, PLEIAD_KIND: 'cloud', PLEIAD_CLOUD_TENANT_ID: TEAM,
    PLEIAD_CLOUD_HOST_ID: 'cloud-a', PLEIAD_CLOUD_GENERATION: '1', PLEIAD_CLOUD_RUNTIME_TOKEN: 'r'.repeat(43), PLEIAD_CLOUD_UID: 'cloud-owner' } });
  const client = await open({ port: server.port, token: server.token, headers: { [BROWSER_SCOPE_HEADER]: await fs.readFile(handle, 'utf8') } });
  try {
    const post = channelId => client.cmd('invoke', { op: 'channels.post', args: { channelId, text: 'hello' } }).then(r => (r?.id ? 'started' : r), e => e.code ?? e.message);
    t.ok('共有ホストを利用する別のメンバーにはホスト一覧を返さない',
      await client.cmd('workspaceHosts').then(() => false, () => true));
    return [await post(mine), await post(others)];
  } finally {
    client.close();
    await server.stop();
    await plus.close();
  }
}

// 組織のクラウドでチャンネルを作ると、作った人（持ち主か、共有で入った別のメンバー）が入る。
// 持ち主の接続の券の uid は起動の時の uid と同じ。ほかの人はメンバーの接続になる
async function cloudChannelCreate(t, scope) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-org-cloud-channel-'));
  await fs.writeFile(path.join(dir, 'prefs.json'), JSON.stringify({ botEnablement: { enabled: true, since: 0 } }));
  const plus = await startFakePlus();
  plus.route('POST', '/v1/cloud-runtime/directory', (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ tenantId: TEAM, members: [{ uid: 'cloud-owner', role: 'owner' }, { uid: 'user-x', role: 'member' }] }));
  });
  const handle = path.join(dir, 'browser-handle');
  const server = await startServer({ dataDir: dir, entry: fileURLToPath(new URL('../lib/cloud-browser-server.mjs', import.meta.url)), env: { ...ENV,
    TEST_BROWSER_HANDLE: handle, TEST_BROWSER_SCOPE: JSON.stringify(scope),
    PLEIAD_PLUS_API: plus.url, PLEIAD_KIND: 'cloud', PLEIAD_CLOUD_TENANT_ID: TEAM,
    PLEIAD_CLOUD_HOST_ID: 'cloud-a', PLEIAD_CLOUD_GENERATION: '1', PLEIAD_CLOUD_RUNTIME_TOKEN: 'r'.repeat(43), PLEIAD_CLOUD_UID: 'cloud-owner' } });
  const client = await open({ port: server.port, token: server.token, headers: { [BROWSER_SCOPE_HEADER]: await fs.readFile(handle, 'utf8') } });
  try {
    const invoke = (op, args) => client.cmd('invoke', { op, args }).catch(e => ({ code: e.code ?? e.message }));
    const who = scope.owner ? 'ホストの持ち主' : '別のメンバー';
    const created = await invoke('channels.create', { name: 'made-in-cloud' });
    const uids = created?.people?.map(p => p.uid).sort().join();
    t.ok(`組織のクラウドで${who}がチャンネルを作れて、作った人とホストの持ち主が入る`,
      created?.createdBy === scope.uid && uids === [...new Set(['cloud-owner', scope.uid])].sort().join(), JSON.stringify(created));
    const posted = await invoke('channels.post', { channelId: created?.id, text: 'hello' });
    t.ok(`組織のクラウドの投稿の書き手は${who}`, posted?.author?.uid === scope.uid, JSON.stringify(posted));
  } finally {
    client.close();
    await server.stop();
    await plus.close();
  }
}

// 個人のクラウドは、組織の people を付けずに今までどおり作れる
async function personalCloudChannelCreate(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-personal-cloud-channel-'));
  await fs.writeFile(path.join(dir, 'prefs.json'), JSON.stringify({ botEnablement: { enabled: true, since: 0 } }));
  const plus = await startFakePlus();
  const handle = path.join(dir, 'browser-handle');
  const server = await startServer({ dataDir: dir, entry: fileURLToPath(new URL('../lib/cloud-browser-server.mjs', import.meta.url)), env: { ...ENV,
    TEST_BROWSER_HANDLE: handle, TEST_BROWSER_SCOPE: JSON.stringify({ uid: 'user-admin', owner: true, workspaceKind: 'personal', workspaceRole: null, tenantId: PERSONAL }),
    PLEIAD_PLUS_API: plus.url, PLEIAD_KIND: 'cloud', PLEIAD_CLOUD_TENANT_ID: PERSONAL,
    PLEIAD_CLOUD_HOST_ID: 'cloud-personal', PLEIAD_CLOUD_GENERATION: '1', PLEIAD_CLOUD_RUNTIME_TOKEN: 'r'.repeat(43), PLEIAD_CLOUD_UID: 'user-admin' } });
  const client = await open({ port: server.port, token: server.token, headers: { [BROWSER_SCOPE_HEADER]: await fs.readFile(handle, 'utf8') } });
  try {
    const mine = await client.cmd('newSession', { backend: 'pleiad-agent', workspaceId: null });
    const mismatch = await client.cmd('newSession', { backend: 'pleiad-agent', workspaceId: PERSONAL }).catch(error => error);
    t.ok('ブラウザー版の個人は null で作成でき、個人の識別子を直接渡すと断る', mine.sessionId && mismatch.code === 'WORKSPACE_MISMATCH');
    const created = await client.cmd('invoke', { op: 'channels.create', args: { name: 'personal-cloud' } });
    t.ok('個人クラウドでは組織の people を付けずにチャンネルを作れる',
      created?.createdBy === 'user-admin' && !created?.people, JSON.stringify(created));
  } finally {
    client.close();
    await server.stop();
    await plus.close();
  }
}

// 中継越しの端末（今の版は newSession に workspaceId を渡さない）が作る会話は、デスクトップで選んでいる組織に入る
async function remoteNewSession(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-org-host-new-'));
  await fs.writeFile(path.join(dir, 'plus-workspace.json'),
    JSON.stringify({ version: 1, uid: PLUS_ACCOUNT.uid, tenantId: TEAM, kind: 'organization' }) + '\n', 'utf8');
  const server = await startPlusHost({ env: ENV, dataDir: dir, plusOptions: { tenants: [
    { id: PERSONAL, own: true, kind: 'personal' }, { id: TEAM, own: false, kind: 'organization' },
  ] } });
  const local = await open({ port: server.port, token: server.token });
  // 中継越しの端末の画面（接続口 core/remote/forward.mjs と同じ印）
  const remote = await open({ port: server.port, token: server.token, headers: { 'x-forwarded-for': 'pleiad-remote' } });
  try {
    const listed = async () => (await local.cmd('listSessions')).map(row => row.id);
    const fromDesk = (await local.cmd('newSession', { backend: 'fake', cwd: dir })).sessionId;
    const fromPhone = (await remote.cmd('newSession', { backend: 'fake', cwd: dir })).sessionId;
    const fromPhoneWithId = (await remote.cmd('newSession', { backend: 'fake', cwd: dir, requestId: 'phone-request-0001' })).sessionId;
    const personal = (await remote.cmd('newSession', { backend: 'fake', cwd: dir, workspaceId: null })).sessionId;
    const earlier = (await local.cmd('newSession', { backend: 'fake', cwd: dir, workspaceId: null, requestId: 'before-switch' })).sessionId;
    await local.runTurn({ sessionId: earlier, prompt: 'before-switch', cwd: dir, backend: 'fake', mode: 'bypass' }, { ms: 30_000 });
    const history = await local.cmd('loadSession', { sessionId: earlier });
    t.ok('切り替え前の個人の会話に本文が一度だけ届く', history.messages.filter(m => m.role === 'user' && m.text === 'before-switch').length === 1);
    server.plus.state.down = true;
    const offline = await local.cmd('newSession', { backend: 'fake', cwd: dir, workspaceId: null }).catch(error => error);
    server.plus.state.down = false;
    const other = await local.cmd('newSession', { backend: 'fake', cwd: dir, workspaceId: randomUUID() }).catch(error => error);
    const refused = other.sessionId && await local.cmd('sendMessage', {
      sessionId: other.sessionId, messageId: randomUUID(), prompt: 'unshared',
    }).catch(error => error);
    const rows = await listed();
    t.ok('PC で組織へ切り替えた後も個人宛ての作成要求は組織に入らない', earlier && !rows.includes(earlier));
    t.ok('組織を選んだまま Plus が読めない PC でも個人宛てに作れる', offline.sessionId && !rows.includes(offline.sessionId));
    t.ok('共有していない組織の会話は作成後の送信で断る', refused?.code === 'HOST_NOT_IN_WORKSPACE', refused?.code);
    const unsent = (await local.cmd('listSessions')).find(row => row.id === fromPhoneWithId);
    t.ok('未送信の行は作成要求の識別子を返す', unsent?.unsent && unsent.creationRequestId === 'phone-request-0001');
    t.ok('デスクトップで組織を選んでいれば、画面の新しい会話はその組織の一覧に出る', rows.includes(fromDesk), JSON.stringify(rows));
    t.ok('中継越しの端末が workspaceId を渡さずに作った会話も、選んでいる組織に入る（個人にしない）',
      rows.includes(fromPhone) && rows.includes(fromPhoneWithId), JSON.stringify({ rows, fromPhone, fromPhoneWithId }));
    t.ok('workspaceId を渡した端末は、その所に作る（null は個人）', !rows.includes(personal), JSON.stringify({ rows, personal }));
  } finally {
    local.close();
    remote.close();
    await server.stop();
  }
}

// 個人のワークスペースが Plus の一覧に無い人（契約の無い人・読むだけの期間の人）。画面は失敗の答えを「返事がない」と知らせる
async function noPersonalHosts(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-org-host-none-'));
  const server = await startPlusHost({ env: ENV, dataDir, plusOptions: { tenants: [{ id: TEAM, kind: 'organization', name: 'team', role: 'member', own: false }] } });
  const client = await open({ port: server.port, token: server.token });
  try {
    const hosts = await client.cmd('workspaceHosts').catch(e => e.message);
    t.ok('個人のワークスペースが無い人には、失敗ではなく空のホスト一覧を返す', hosts?.workspaceId === null && hosts.hosts.length === 0, JSON.stringify(hosts));
  } finally {
    client.close();
    await server.stop();
  }
}

export default async function (t) {
  ledgerRules(t);
  await sendGate(t);
  await threadGate(t);
  await noPersonalHosts(t);
  const [member, admin] = [await cloudThreadGate(t, 'member'), await cloudThreadGate(t, 'admin')];
  t.ok('普通のメンバーのクラウドでは、持ち主の入っている所だけで始められる', member.join() === 'started,HOST_NOT_IN_WORKSPACE', JSON.stringify(member));
  t.ok('管理者のクラウドでは、持ち主の入っていない所でも始められる', admin.join() === 'started,started', JSON.stringify(admin));
  await cloudChannelCreate(t, { uid: 'cloud-owner', owner: true, workspaceRole: 'owner' });
  await cloudChannelCreate(t, { uid: 'user-x', owner: false, workspaceRole: 'member', cloudShared: true });
  await personalCloudChannelCreate(t);
  await remoteNewSession(t);
}
