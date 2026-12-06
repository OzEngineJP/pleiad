// 共有ホストの受け入れと、外されたときの受け口（U-1-9。core/remote/shared-host.mjs・docs/specs/remote-relay.md「共有ホスト」）。
// 1) 受け入れ: 実物の中継と偽の Plus の券で、メンバー（ホストのアカウントと別の uid）の端末が入る・入れない場合を確かめる
// 2) 宣言: 登録（PUT /v1/hosts）と host の券に capabilities.sharedHost が毎回載る・共有先（workspaces）の差分が外された通知になる
// 3) 経路ごとの「非オーナー拒否・オーナー許可」: 画面の経路（WS の命令・HTTP・操作の関所）の関所の部品を、同じ入力で非オーナーとオーナーに掛ける
// 4) 外されたとき: 非オーナーが始めた動いている会話だけを止める。オーナーが始めた会話は止めない
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRelay } from '../../relay/server.mjs';
import { createRemoteHost } from '../../core/remote/connector.mjs';
import { createPlusLink } from '../../core/remote/plus-link.mjs';
import { createPlusConfig } from '../../core/plus/config.mjs';
import { createPlusClient } from '../../core/plus/client.mjs';
import { createPlusHost } from '../../core/plus/hosts.mjs';
import { createIdTokenVerifier } from '../../core/plus/verify.mjs';
import { createTicketIssuer, createTicketVerifier, issueTicket } from '../../core/plus/tickets.mjs';
import { createPlusRelayAuthz } from '../lib/plus-relay-authz.mjs';
import { plainCipher } from '../../core/secret-store.mjs';
import { startFakePlus } from '../lib/fake-plus.mjs';
import { admitDevice } from '../lib/remote-device.mjs';
import { generateKeyPair } from '../../core/remote/noise.mjs';
import {
  SHARED_HOST_CAPABILITIES, HOST_REMOVED_REASON, sharedWorkspaceIds, sharedBrowserTicket, plusDeviceBelongsTo, isNonOwnerScope,
  createSharedTurnLedger, createSharedRecheck, stopRemovedSharedTurns,
} from '../../core/remote/shared-host.mjs';
import { browserAccess, browserCommandTarget, browserHttpResource, browserWorkspaceKey } from '../../core/remote/browser-workspace.mjs';
import { createFixedScopeNarrow, firstOutsideSession, namedSessions } from '../../core/ops/workspace-scope.mjs';
import { REASONS as UI_INTERRUPT_REASONS } from '../../web/interrupt.mjs';

export const name = 'shared-host';
export const title = '共有ホスト: メンバーの受け入れ・capabilities の宣言・経路ごとの非オーナー拒否とオーナー許可・外されたときの停止';

const UID = 'user-1';
const MEMBER = 'user-2';
const ORIGIN = 'https://app.pleiad.dev';
const TENANT = '07e2684e-5f8e-4a90-831a-2f63cc0d9823';
const OTHER_TENANT = '9a1b2c3d-0000-4000-8000-000000000002';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const b64url = buf => Buffer.from(buf).toString('base64url');
async function until(fn, ms, label) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`${label} が ${ms}ms で満たされない`);
    await sleep(30);
  }
}
function within(p, ms, label) {
  let timer;
  return Promise.race([
    Promise.resolve(p).finally(() => clearTimeout(timer)),
    new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`${label} が ${ms}ms で終わらない`)), ms); }),
  ]);
}

async function harness({ hostKind, devicesPerHost = 8 } = {}) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-shared-host-')));
  const dataDir = path.join(scratch, 'data');
  const plus = await startFakePlus();
  const account = { uid: UID, status: 'plus', limits: { hosts: 4, devicesPerHost }, sync: {} };
  plus.state.accounts[UID] = account;
  const verifier = createIdTokenVerifier({ jwksUrl: plus.jwksUrl, projectId: () => 'test-project' });
  const authz = createPlusRelayAuthz({ verify: token => verifier.verify(token), keysUrl: plus.ticketKeysUrl,
    isBound: async (uid, hostId) => plus.state.hosts[hostId]?.uid === uid });
  const relay = createRelay({ enrollSecret: crypto.randomBytes(32).toString('base64url'), trustProxy: false, logger: () => {}, authz, admitPerMinute: 100 });
  const relayAddr = await relay.listen(0, '127.0.0.1');
  const relayUrl = `http://127.0.0.1:${relayAddr.port}`;
  const remote = createRemoteHost({ dataDir, cipher: plainCipher, target: () => ({ host: '127.0.0.1', port: 1 }), token: 'tok',
    env: {}, backoff: { minMs: 60, maxMs: 200 }, log: () => {}, hostKind });
  await remote.setSettings({ enabled: true, hostName: 'shared-host', plusConnect: true });
  const identity = await remote.store.identity();
  plus.state.hosts[identity.hostId] = { hostId: identity.hostId, uid: UID, name: 'shared-host', platform: 'linux',
    publicKey: b64url(identity.publicKey), createdAt: new Date().toISOString() };
  const plusConfig = createPlusConfig({ env: { PLEIAD_PLUS_API: plus.url }, dataDir, appVersion: 'test' });
  const client = createPlusClient({ config: plusConfig, getIdToken: async () => plus.issueIdToken(UID), appVersion: 'test' });
  const session = { snapshot: () => ({ signedIn: true, account }), getIdToken: async () => plus.issueIdToken(UID), client, setHost: () => {}, onChange: () => {} };
  const issuer = createTicketIssuer({ request: (method, p, body) => client.request(method, p, { body }), admission: () => 2 });
  const plusLink = createPlusLink({ session, verifier, issuer, ticketVerifier: createTicketVerifier({ keysUrl: () => plus.ticketKeysUrl }),
    remote, browserOrigin: ORIGIN, log: () => {} });
  remote.setPlusProvider(plusLink.provider);
  const sync = async (limits = account.limits) => {
    const r = await remote.status();
    plusLink.update({ enabled: r.enabled, signedIn: true, uid: UID, accountStatus: 'plus', connect: r.plus?.connect === true,
      hostState: 'registered', limits, relayUrl, admission: 2 });
    remote.refreshPlus();
  };
  await sync();
  await until(async () => (await remote.status()).links.plus.state === 'connected', 10_000, 'plus がつながる');
  const deviceTicket = keyPair => issueTicket({ request: (method, p, body) => client.request(method, p, { body }), purpose: 'device', keyPair, hostId: identity.hostId });
  const forged = (ticket, patch) => {
    const p = JSON.parse(Buffer.from(ticket.split('.')[1], 'base64url').toString('utf8'));
    return plus.signTicket({ ...p, jti: b64url(crypto.randomBytes(16)), ...patch });
  };
  /** uid・workspaceKind を指定して作るブラウザーの券（メンバーは uid が別・組織） */
  const admit = async (keyPair, patch = {}, { mode = 'admit', deviceKind = 'browser', platform = 'browser' } = {}) => {
    const base = await deviceTicket(keyPair);
    const p = JSON.parse(Buffer.from(base.admission.split('.')[1], 'base64url').toString('utf8'));
    const ticket = { relay: base.relay,
      admission: forged(base.admission, { deviceKind, origin: ORIGIN, tenantId: TENANT, workspaceKind: 'personal', exp: p.iat + 60, ...patch }) };
    return admitDevice({ relayUrl, hostId: identity.hostId, hostPublicKey: identity.publicKey, keyPair, ticket,
      plusHello: { ticket: ticket.admission, origin: ORIGIN }, platform, name: 'Plus Browser', mode });
  };
  const member = (keyPair, patch = {}, opts) => admit(keyPair, { uid: MEMBER, workspaceKind: 'organization', ...patch }, opts);
  const rows = async () => (await remote.store.devices()).filter(d => d.via === 'plus');
  return { plus, relay, remote, sync, admit, member, rows, identity, account,
    async close() { await relay.close(); await plus.close(); } };
}

const deniedWith = (r, reason) => r?.denied === true && r?.reason === reason;

export default async function (t) {
  // ---- 1) 受け入れ（ふつうの PC のホスト。オーナーは承認の窓が要るが、メンバーは窓なしで入る）
  {
    const h = await harness();
    try {
      const key = generateKeyPair();
      const first = await within(h.member(key), 15_000, 'メンバーの受け入れ');
      const row = (await h.rows()).find(d => d.id === first?.deviceId);
      t.ok('メンバー（別の uid・組織のブラウザーの券）は、承認の窓なしで許可される（共有ホストの受け入れ）',
        Boolean(first?.deviceId) && !first.denied && row?.platform === 'browser' && (await h.remote.status()).pairing.requests.length === 0, JSON.stringify(first));
      t.ok('メンバーの端末は shared:true・hostUid（ホストのアカウント）・plusUid（メンバー）で台帳に残る',
        row?.shared === true && row?.hostUid === UID && row?.plusUid === MEMBER, JSON.stringify(row && { shared: row.shared, hostUid: row.hostUid, plusUid: row.plusUid }));
      const status = await h.remote.status();
      const shown = status.devices?.find(d => d.id === first.deviceId);
      t.ok('オーナーの画面に出す一覧では shared:true の印が付く（見て取り消せる。U-5-2 が使う形）', shown?.shared === true, JSON.stringify(shown));
      t.ok('status().plus.sharedDevices はメンバーの端末の数で、plus.devices（オーナー自身の台数）には数えない',
        status.plus?.sharedDevices === 1 && status.plus?.devices === 0, JSON.stringify(status.plus));
      const again = await within(h.member(key), 15_000, 'メンバーの入り直し');
      t.ok('同じ鍵の入り直しは同じ端末のまま（増えない）', again?.deviceId === first.deviceId && (await h.rows()).length === 1, JSON.stringify(again));

      const personal = await h.admit(generateKeyPair(), { uid: MEMBER, workspaceKind: 'personal' });
      t.ok('別の uid でも、個人のワークスペースの券は denied account（共有できるのは組織だけ）', deniedWith(personal, 'account'), JSON.stringify(personal));
      const cloud = await h.member(generateKeyPair(), { cloudGeneration: 1 });
      t.ok('別の uid の券に cloudGeneration（クラウドのホストの印）が付いていたら denied account', deniedWith(cloud, 'account'), JSON.stringify(cloud));
      const roled = await h.member(generateKeyPair(), { workspaceRole: 'admin' });
      t.ok('別の uid の券に workspaceRole（オーナー・管理者の広げ方）が付いていたら denied account', deniedWith(roled, 'account'), JSON.stringify(roled));
      const phone = await h.member(generateKeyPair(), { cloudConfirmed: true }, { deviceKind: 'phone', platform: 'android' });
      t.ok('別の uid のスマホの券は denied account（メンバーの受け入れはブラウザーだけ）', deniedWith(phone, 'account'), JSON.stringify(phone));
      const plain = await h.member(generateKeyPair(), { deviceKind: undefined }, { deviceKind: undefined, platform: 'win32' });
      t.ok('別の uid で deviceKind の無い券は denied account', deniedWith(plain, 'account'), JSON.stringify(plain));
      t.ok('断った券は端末を作らない', (await h.rows()).length === 1);
    } finally { await h.close(); }
  }

  // ---- 1b) 台数: メンバーの端末の別枠。オーナーの devicesPerHost には数えず、オーナーの枠が満杯でもメンバーは入る
  {
    const h = await harness({ hostKind: 'cloud', devicesPerHost: 1 });
    try {
      const owner = await within(h.admit(generateKeyPair(), { uid: UID }), 15_000, 'オーナーの受け入れ');
      t.ok('台数 1 のオーナーは 1 台目が入る', Boolean(owner?.deviceId) && !owner.denied, JSON.stringify(owner));
      const full = await h.admit(generateKeyPair(), { uid: UID });
      t.ok('オーナー自身の 2 台目は denied devices', deniedWith(full, 'devices'), JSON.stringify(full));
      const m1 = await within(h.member(generateKeyPair()), 15_000, 'メンバー 1');
      const m2 = await within(h.member(generateKeyPair()), 15_000, 'メンバー 2');
      t.ok('オーナーの枠が満杯でも、メンバーの端末は別枠で入る（devicesPerHost に数えない）',
        Boolean(m1?.deviceId) && !m1.denied && Boolean(m2?.deviceId) && !m2.denied, JSON.stringify({ m1, m2 }));
      const status = await h.remote.status();
      t.ok('オーナーの台数 1 のまま・メンバーは 2', status.plus?.devices === 1 && status.plus?.sharedDevices === 2, JSON.stringify(status.plus));
    } finally { await h.close(); }
  }

  // ---- 2) 宣言: host の券と登録の PUT に capabilities.sharedHost が毎回載る
  {
    const h = await harness();
    try {
      const hostTickets = h.plus.state.tickets.filter(x => x.purpose === 'host');
      t.ok('host の券の申し込みに capabilities.sharedHost: true が載る（載せない古いホストは Plus が非オーナーを通さない）',
        hostTickets.length > 0 && hostTickets.every(x => x.capabilities?.sharedHost === true), JSON.stringify(hostTickets.map(x => x.capabilities ?? null)));
      const deviceTickets = h.plus.state.tickets.filter(x => x.purpose === 'device');
      t.ok('device の券には載せない（宣言は host だけ）', deviceTickets.every(x => x.capabilities === undefined));
    } finally { await h.close(); }
  }
  {
    const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-shared-host-reg-')));
    const plus = await startFakePlus({ relayUrl: 'http://127.0.0.1:9' });
    plus.state.accounts[UID] = { uid: UID, email: 'u@example.com', provider: 'test', status: 'plus', plan: { id: 'plus', name: 'Plus' },
      limits: { hosts: 2, devicesPerHost: 4, sessionsPerHost: 2 }, usage: { devices: 0, sessions: 0 }, sync: {} };
    const dataDir = path.join(scratch, 'data');
    const config = createPlusConfig({ env: { PLEIAD_PLUS_API: plus.url }, dataDir, appVersion: 'test' });
    const client = createPlusClient({ config, getIdToken: async () => plus.issueIdToken(UID), appVersion: 'test' });
    const session = { snapshot: () => ({ signedIn: true, account: plus.state.accounts[UID] }), getIdToken: async () => plus.issueIdToken(UID), client, setHost: () => {}, onChange: () => {} };
    const remote = createRemoteHost({ dataDir, cipher: plainCipher, target: () => ({ host: '127.0.0.1', port: 1 }), token: 'tok', env: {}, backoff: { minMs: 30, maxMs: 60 }, log: () => {} });
    const removed = [];
    const host = createPlusHost({ session, store: remote.store, appVersion: 'test', hostName: () => 'desk', plusDevices: () => 0, log: () => {},
      onWorkspacesRemoved: ids => removed.push(...ids) });
    try {
      await host.maybeRegister();
      const id = (await remote.store.peekIdentity()).hostId;
      t.ok('登録の PUT に capabilities.sharedHost: true を載せる', plus.state.hosts[id]?.capabilities?.sharedHost === true, JSON.stringify(plus.state.hosts[id]?.capabilities));
      t.ok('初回に見た共有先は「外された」にしない', removed.length === 0);
      plus.state.hosts[id].workspaces = [{ tenantId: TENANT.toUpperCase(), kind: 'organization', shared: true }, { tenantId: OTHER_TENANT, kind: 'organization', shared: true }];
      await host.recheck();
      t.ok('見直しで共有先が増えても通知しない', removed.length === 0);
      plus.state.hosts[id].workspaces = [{ tenantId: OTHER_TENANT, kind: 'organization', shared: true }];
      await host.recheck();
      t.ok('共有先から消えたワークスペースを onWorkspacesRemoved に渡す（鍵は小文字の tenantId）', removed.length === 1 && removed[0] === TENANT, JSON.stringify(removed));
      plus.state.hosts[id].workspaces = [{ tenantId: OTHER_TENANT, kind: 'organization', shared: false }];
      await host.recheck();
      t.ok('shared が false になったものも外された扱い', removed.includes(OTHER_TENANT), JSON.stringify(removed));
      await host.recheck();
      t.ok('同じ外れを重ねて通知しない', removed.length === 2, JSON.stringify(removed));
    } finally { await plus.close(); }
  }

  // ---- 3) 純粋な部品
  {
    t.ok('sharedWorkspaceIds: 共有している組織だけ・小文字',
      [...sharedWorkspaceIds({ workspaces: [
        { tenantId: 'AAA', kind: 'organization', shared: true }, { tenantId: 'bbb', kind: 'organization', shared: false },
        { tenantId: 'ccc', kind: 'personal', shared: true }, { kind: 'organization', shared: true }, null] })].join() === 'aaa');
    t.ok('sharedWorkspaceIds: workspaces が無い行は空', sharedWorkspaceIds({}).size === 0 && sharedWorkspaceIds(null).size === 0);
    const ok = { deviceKind: 'browser', workspaceKind: 'organization' };
    t.ok('sharedBrowserTicket: 組織のブラウザーの券だけ',
      sharedBrowserTicket(ok) && !sharedBrowserTicket({ ...ok, workspaceKind: 'personal' }) && !sharedBrowserTicket({ ...ok, deviceKind: 'phone' })
      && !sharedBrowserTicket({ ...ok, cloudGeneration: 0 }) && !sharedBrowserTicket({ ...ok, workspaceRole: 'member' }) && !sharedBrowserTicket(null));
    t.ok('plusDeviceBelongsTo: 自分の端末・自分のホストで来たメンバーの端末は自分のもの、別のアカウントのものと via の違うものは違う',
      plusDeviceBelongsTo({ via: 'plus', plusUid: 'a' }, 'a')
      && plusDeviceBelongsTo({ via: 'plus', plusUid: 'm', shared: true, hostUid: 'a' }, 'a')
      && !plusDeviceBelongsTo({ via: 'plus', plusUid: 'm', shared: true, hostUid: 'b' }, 'a')
      && !plusDeviceBelongsTo({ via: 'plus', plusUid: 'm', hostUid: 'a' }, 'a')
      && !plusDeviceBelongsTo({ via: 'own', plusUid: 'a' }, 'a') && !plusDeviceBelongsTo({ via: 'plus', plusUid: 'a' }, ''));
    t.ok('isNonOwnerScope: owner:false の接続だけ', isNonOwnerScope({ owner: false }) && !isNonOwnerScope({}) && !isNonOwnerScope(null) && !isNonOwnerScope({ owner: true }));
    t.ok('capabilities の宣言は固定（sharedHost: true だけ）', SHARED_HOST_CAPABILITIES.sharedHost === true && Object.isFrozen(SHARED_HOST_CAPABILITIES));
  }

  // ---- 4) 経路ごとの「非オーナー拒否・オーナー許可」
  {
    const member = Object.freeze({ deviceKind: 'browser', origin: ORIGIN, hostId: 'h', uid: MEMBER, devicePub: 'p', tenantId: TENANT, workspaceKind: 'organization', owner: false });
    const { owner: _memberMark, ...memberBase } = member;
    const ownerOrg = Object.freeze({ ...memberBase, uid: UID });
    const ownerPersonal = Object.freeze({ deviceKind: 'browser', origin: ORIGIN, hostId: 'h', uid: UID, devicePub: 'p', tenantId: OTHER_TENANT, workspaceKind: 'personal' });
    const ownerCloudAdmin = Object.freeze({ ...ownerOrg, hostKind: 'cloud', cloudGeneration: 1, workspaceRole: 'admin' });
    // 会話の所属: TENANT の会話は in-t、別の組織は in-o、個人は p-1
    const home = { 'in-t': TENANT, 'in-o': OTHER_TENANT, 'p-1': null };
    // conversationWorkspaceAccess と同じ形: ワークスペースの鍵 → (会話の id → そこの会話か) の約束
    const accessOf = async workspaceId => id => (home[id] === undefined ? false : (home[id] ?? null) === (workspaceId ?? null));
    const insideFor = scope => async id => (await accessOf(browserWorkspaceKey(scope)))(id);

    // (a) 範囲: メンバーは個人・組織どの券でも会話の範囲だけ。オーナーは個人の券・自分のクラウドの管理者で remote
    t.ok('範囲: メンバーは 会話 の範囲（remote にならない）', browserAccess(member) === 'conversation' && browserAccess(member, { cloudTenantId: TENANT }) === 'conversation');
    t.ok('範囲: メンバーが自分でクラウドの印・管理者の役割を名乗っても remote にならない',
      browserAccess({ ...member, hostKind: 'cloud', workspaceRole: 'admin' }, { cloudTenantId: TENANT }) === 'conversation');
    t.ok('範囲: オーナーは今までどおり（個人 = remote・自分のクラウドの管理者 = remote・PC の組織 = conversation）',
      browserAccess(ownerPersonal) === 'remote' && browserAccess(ownerCloudAdmin, { cloudTenantId: TENANT }) === 'remote' && browserAccess(ownerOrg) === 'conversation');

    // (b) WS の命令: 会話の命令は対象の id を返し、ホスト全体の命令（invoke・設定・端末）は会話の範囲では断る
    for (const command of ['loadSession', 'watchSession', 'sendMessage', 'listMessages', 'saveDraft', 'abort', 'resume', 'messageAction', 'attachFile']) {
      t.ok(`WS ${command}: 会話の範囲では対象の id（ワークスペースの関所に渡す）`, browserCommandTarget(command, { sessionId: 'in-o' }, 'conversation') === 'in-o');
    }
    for (const command of ['invoke', 'setSettings', 'listDevices', 'revokeDevice', 'shell', 'unknownCommand']) {
      t.ok(`WS ${command}: 会話の範囲では断る（undefined）`, browserCommandTarget(command, { sessionId: 'in-t', args: { sessionId: 'in-t' } }, 'conversation') === undefined);
    }
    t.ok('WS: 会話の命令で sessionId が無ければ断る', browserCommandTarget('sendMessage', {}, 'conversation') === undefined);
    t.ok('WS listSessions・newSession は sourceSessionId・sessionId を対象にする', browserCommandTarget('newSession', { sourceSessionId: 'in-o' }, 'conversation') === 'in-o'
      && browserCommandTarget('listSessions', {}, 'conversation') === null);

    // (c) 関所: 対象のほかに入力が名指す会話も、ワークスペースの外なら最初の 1 件を返す（メンバーだけがこの検査を受ける。server.mjs の WS の関所）
    const named = [
      ['sessionId', { sessionId: 'in-o' }],
      ['parentSessionId', { sessionId: 'in-t', parentSessionId: 'in-o' }],
      ['sourceSessionId', { sourceSessionId: 'p-1' }],
      ['sessionIds', { sessionIds: ['in-t', 'in-o'] }],
    ];
    for (const [key, args] of named) {
      const refused = await firstOutsideSession(args, insideFor(member));
      t.ok(`関所 ${key}: メンバーが入っていないワークスペースの会話を名指したら、その id を返して断れる`, typeof refused === 'string' && refused !== 'in-t', String(refused));
    }
    t.ok('関所: メンバーが自分のワークスペースの会話だけを名指すなら null（通す）',
      (await firstOutsideSession({ sessionId: 'in-t', sessionIds: ['in-t'] }, insideFor(member))) === null);
    t.ok('関所: 名指しが無ければ null', (await firstOutsideSession({}, insideFor(member))) === null && (await firstOutsideSession(undefined, insideFor(member))) === null);
    t.ok('関所: 命令の対象（extra）も同じ検査に入る', (await firstOutsideSession({}, insideFor(member), ['in-o'])) === 'in-o');
    t.ok('namedSessions: 3 つの欄と sessionIds を重ねずに拾う',
      namedSessions({ sessionId: 'a', parentSessionId: 'a', sourceSessionId: 'b', sessionIds: ['c', 'a', 3] }).join() === 'a,b,c');

    // (d) 操作の関所（ops: 人の画面の呼び出し）。メンバー = 断る・オーナー = 通す
    const delegation = { list: () => [] };
    const narrowFor = (scope, nonOwner) => createFixedScopeNarrow({ workspaceId: browserWorkspaceKey(scope), delegation, access: accessOf, nonOwner, locale: 'ja' });
    const op = { id: 'sessions.get' };
    for (const [key, args] of named) {
      let refusal = null;
      try { await narrowFor(member, true)({ by: 'human', via: 'ui' }, args, op); } catch (e) { refusal = e; }
      t.ok(`ops ${key}: メンバーは SESSION_NOT_FOUND で断られる（在ることを明かさない）`, refusal?.code === 'SESSION_NOT_FOUND', String(refusal?.code));
      let ownerRefusal = null;
      try { await narrowFor(member, false)({ by: 'human', via: 'ui' }, args, op); } catch (e) { ownerRefusal = e; }
      t.ok(`ops ${key}: 同じ入力をオーナーが送れば断られない（オーナーはどのワークスペースを選んでいても断らない）`, ownerRefusal === null, String(ownerRefusal?.code));
    }
    {
      let refusal = null;
      try { await narrowFor(ownerPersonal, false)({ by: 'human', via: 'ui' }, { sessionId: 'in-t' }, op); } catch (e) { refusal = e; }
      t.ok('ops: オーナーが個人のワークスペースを選んでいて別のワークスペースの会話を名指しても断られない', refusal === null);
      let memberOk = null;
      try { memberOk = await narrowFor(member, true)({ by: 'human', via: 'ui' }, { sessionId: 'in-t' }, op); } catch (e) { memberOk = e; }
      t.ok('ops: メンバーが自分のワークスペースの会話を名指すなら通る', !(memberOk instanceof Error), String(memberOk?.code));
    }

    // (e) HTTP の資源: 会話の範囲で出せるのは会話に結んだ口だけ（/file-preview・/computer-shot などは出さない）
    t.ok('HTTP: 会話の範囲では /present-body・/tool-input・/local-file だけ会話の資源（関所は sessionId を確かめる）',
      ['/present-body', '/tool-input', '/local-file'].every(p => browserHttpResource(p, 'conversation') === 'conversation'));
    t.ok('HTTP: 会話の範囲では /file-preview・/computer-shot と、知らない口は出さない（null）',
      browserHttpResource('/file-preview', 'conversation') === null && browserHttpResource('/computer-shot/' + 'a'.repeat(32) + '.jpg', 'conversation') === null
      && browserHttpResource('/api/anything', 'conversation') === null);
    t.ok('HTTP: オーナーの remote だけが /file-preview を出せる', browserHttpResource('/file-preview', 'remote') === 'conversation');
  }

  // ---- 5) server.mjs の配線（server.mjs は読み込むだけでは立たないので、関所の呼び出しの有無を原文で確かめる）
  {
    const src = await fs.readFile(new URL('../../core/server.mjs', import.meta.url), 'utf8');
    t.ok('配線: WS の関所がメンバーに限り名指された全会話を検査する', /isNonOwnerScope\(browserScope\)\s*&&\s*await firstOutsideSession\(args,/.test(src));
    t.ok('配線: 人の操作（ops）の関所へメンバーの印を渡す', /nonOwner:\s*isNonOwnerScope\(browserScope\)/.test(src) && /createFixedScopeNarrow\(\{[^}]*nonOwner/.test(src));
    t.ok('配線: 外されたら止める口が plusHost の onWorkspacesRemoved に結ばれる', /onWorkspacesRemoved:\s*removed\s*=>\s*\{\s*void stopSharedTurns\(removed\)/.test(src));
    t.ok('配線: 送る・再開するたびに始めた人を記録する（オーナーなら消す）', /sharedTurns\.note\(args\.sessionId,\s*isNonOwnerScope\(browserScope\)/.test(src));
    t.ok('配線: ターンが終わったら記録を消す', /runtime\.turns\.delete\(turn\.key\);\s*\n\s*sharedTurns\.clear\(turn\.key\)/.test(src));
    t.ok('配線: 画面の中断コマンドからは hostRemoved を渡せない（内部の中断だけ）', /internal\s*&&\s*reason\s*===\s*HOST_REMOVED_REASON/.test(src));
    t.ok('配線: アカウントの同期で、メンバーの端末を自分のものとして外さない', /plusDeviceBelongsTo\(d,\s*uid\)/.test(src));
  }

  // ---- 6) 外されたとき: 非オーナーが始めた動いている会話だけを止める
  {
    const ledger = createSharedTurnLedger();
    const running = new Set(['m-1', 'm-2', 'o-1', 'x-1']);
    const aborted = [];
    const abort = async o => { aborted.push(o); running.delete(o.sessionId); };
    ledger.note('m-1', TENANT);          // メンバーが TENANT で始めた（動いている）
    ledger.note('m-2', TENANT.toUpperCase());   // 鍵は小文字にそろえる
    ledger.note('m-3', TENANT);          // メンバーが始めたが、もう動いていない
    ledger.note('x-1', OTHER_TENANT);    // 別のワークスペースで始めた
    ledger.note('o-1', TENANT);          // メンバーが始めたあと…
    ledger.note('o-1', null);            // …オーナーが送って引き継いだ（記録を消す）
    t.ok('台帳: オーナーの送信は記録を消す・メンバーの送信は残る', ledger.size() === 4);
    const stopped = await stopRemovedSharedTurns({ ledger, removed: [TENANT], running: id => running.has(id), abort });
    t.ok('外されたワークスペースのメンバーの動いている会話だけを止める（中断の理由は hostRemoved）',
      stopped.sort().join() === 'm-1,m-2' && aborted.every(a => a.reason === HOST_REMOVED_REASON) && aborted.length === 2, JSON.stringify({ stopped, aborted }));
    t.ok('オーナーが続けている会話（o-1）・別のワークスペースの会話（x-1）は止めない', running.has('o-1') && running.has('x-1') && !aborted.some(a => ['o-1', 'x-1'].includes(a.sessionId)));
    t.ok('止めた分と止めなくてよい分の記録は消える・別のワークスペースの記録は残る', ledger.size() === 1);
    const again = await stopRemovedSharedTurns({ ledger, removed: [TENANT], running: id => running.has(id), abort });
    t.ok('同じ外れを重ねて受けても二重に止めない', again.length === 0 && aborted.length === 2);
    ledger.clear('x-1');
    t.ok('ターンの終わり（clear）で記録が消える', ledger.size() === 0);
    t.ok('台帳は空の id・型の違う id を無視する', (() => { ledger.note('', TENANT); ledger.note(undefined, TENANT); return ledger.size() === 0; })());
    const ja = JSON.parse(await fs.readFile(new URL('../../web/locales/ja/ui.json', import.meta.url), 'utf8'));
    t.ok('中断の理由 hostRemoved は画面の理由の一覧に在り、会話の末尾に「ホストが外されたため止まりました」が残る',
      UI_INTERRUPT_REASONS.includes(HOST_REMOVED_REASON) && ja.interrupt?.line?.[HOST_REMOVED_REASON] === 'ホストが外されたため止まりました'
      && typeof ja.interrupt?.label?.[HOST_REMOVED_REASON] === 'string');
    const serverSrc = await fs.readFile(new URL('../../core/server.mjs', import.meta.url), 'utf8');
    t.ok('サーバーの中断の理由の一覧にも hostRemoved が在る', /const INTERRUPT_REASONS = new Set\([^)]*HOST_REMOVED_REASON/.test(serverSrc));
  }

  // ---- 6b) 見直しの時計: 動く会話がある間だけ見る・外れた接続の切れ目に 1 回見る
  {
    const ledger = createSharedTurnLedger();
    let now = 1000;
    let calls = 0;
    const gap = 50;
    const recheck = createSharedRecheck({ ledger, recheck: () => { calls++; return Promise.resolve(); }, intervalMs: gap, now: () => now });
    recheck.watch();
    t.ok('動く会話が無ければ時計を回さない', !recheck.active());
    ledger.note('m-1', TENANT);
    recheck.watch();
    t.ok('メンバーの動く会話があると時計を回す', recheck.active());
    ledger.clear('m-1');
    await until(() => !recheck.active(), 2000, '会話が無くなったら時計が止まる');
    t.ok('会話が無くなったら時計は止まる', !recheck.active());
    recheck.stop();
    now = 2000; calls = 0;
    recheck.nudge();
    recheck.nudge();
    t.ok('接続が切れたときの見直しは 1 回（間隔の中では重ねない）', calls === 1, String(calls));
    now += gap;
    recheck.nudge();
    t.ok('間隔が過ぎたらまた見る', calls === 2, String(calls));
    recheck.stop();
  }
}
