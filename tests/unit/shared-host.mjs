import { createChannelStore } from '../../core/channels/store.mjs';
import { ACTOR_PROOF_PATH, sendActorProof } from '../../web/remote/actor-proof-refresh.mjs';
import { RESET_CODE } from '../../core/remote/frames.mjs';
// 共有ホストの受け入れと、外されたときの受け口（U-1-9。core/remote/shared-host.mjs・docs/specs/remote-relay.md）。
// 1) 受け入れ: 実物の中継と偽の Plus の券で、メンバー（ホストのアカウントと別の uid）の端末が入る・入れない場合を確かめる
// 2) 同意: 同意の無い PC（plus-link・plus/hosts の既定）は capabilities を送らず・メンバーを断る。同意した PC とクラウド（server の sharedHostOn）は登録（PUT /v1/hosts）と host の券に capabilities.sharedHost が毎回載り・メンバーが入る。同意を外すと次の券から載せず・断る。共有先（workspaces）の差分が外された通知になる
// 3) 経路ごとの「非オーナー拒否・オーナー許可」: 画面の経路（WS の命令・HTTP・操作の関所）の関所の部品を、同じ入力で非オーナーとオーナーに掛ける
// 4) 外されたとき・actorUid: 部品と実サーバー（core/server.mjs + fake + 実物の中継）で、B2（actorUid 偽装不可）と B3（送信待ち・委譲・起こされた依頼元・持ち主のターン保護・失敗送信・再開）を確かめる
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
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
import { Handshake, generateKeyPair, prologueFor } from '../../core/remote/noise.mjs';
import { Channel } from '../../core/remote/channel.mjs';
import { relayWsUrl } from '../../core/remote/pairing.mjs';
import { startServer } from '../lib/server.mjs';
import { createBotEnablement } from '../../web/bot-enablement.mjs';
import { open as openWs } from '../lib/ws-client.mjs';
import { createFakeGates } from '../lib/fake-gate.mjs';
import { createMessageQueue } from '../../core/message-queue.mjs';
import { createAgentTasks } from '../../core/agent-tasks.mjs';
import { createActorProofStore, isActorProofRef } from '../../core/plus/actor-proofs.mjs';
import {
  SHARED_HOST_CAPABILITIES_ON, HOST_REMOVED_REASON,
  sharedWorkspaceIds, sharedBrowserTicket, cloudSharedTicket, plusDeviceBelongsTo, isNonOwnerScope, eventForScope,
  createSharedTurnLedger, createSharedRecheck, stopRemovedSharedTurns, actorOf, actorFromArgs, actorArgs, sameActor, sharedWakeActor,
  createJobActors,
} from '../../core/remote/shared-host.mjs';
import { browserAccess, browserCommandTarget, browserHttpResource, browserWorkspaceKey, takeBrowserScope, BROWSER_SCOPE_HEADER } from '../../core/remote/browser-workspace.mjs';
import { createFixedScopeNarrow, createOpsNarrow, firstOutsideSession, namedSessions, isHostWideWriteOp, isBotManageOp } from '../../core/ops/workspace-scope.mjs';
import { createOrgRoles, orgRosterReader, ORG_ROLE_TTL_MS } from '../../core/plus/org-roles.mjs';
import { REASONS as UI_INTERRUPT_REASONS } from '../../web/interrupt.mjs';
import { apiKeyOps, narrowApiKeyList } from '../../core/ops/api-keys.mjs';
import { secretOps } from '../../core/ops/secrets.mjs';
import { createSharedHostPolicy, folderAllowed, folderAllowedViaWorktree, normalizeWorkspacePolicy, SharedHostPolicyError, MAX_POLICY_FOLDERS, MAX_POLICY_SECRETS, POLICY_FILE } from '../../core/remote/shared-host-policy.mjs';
import { createSecretFill } from '../../core/secret-fill.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const name = 'shared-host';
export const title = '共有ホスト: 同意の前後のメンバーの受け入れと capabilities・経路ごとの非オーナー拒否とオーナー許可・外されたときの停止';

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

async function harness({ hostKind, browserHaltOptions = { fetchImpl: async () => Response.json({ v: 1, halted: false }) }, devicesPerHost = 8, sharedHost, capabilities, cloud, onActorProof, target = () => ({ host: '127.0.0.1', port: 1 }) } = {}) {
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
  const remote = createRemoteHost({ dataDir, cipher: plainCipher, target, token: 'tok',
    env: {}, backoff: { minMs: 60, maxMs: 200 }, log: () => {}, hostKind, browserHaltOptions });
  await remote.setSettings({ enabled: true, hostName: 'shared-host', plusConnect: true });
  const identity = await remote.store.identity();
  plus.state.hosts[identity.hostId] = { hostId: identity.hostId, uid: UID, name: 'shared-host', platform: 'linux',
    publicKey: b64url(identity.publicKey), createdAt: new Date().toISOString() };
  const plusConfig = createPlusConfig({ env: { PLEIAD_PLUS_API: plus.url }, dataDir, appVersion: 'test' });
  const client = createPlusClient({ config: plusConfig, getIdToken: async () => plus.issueIdToken(UID), appVersion: 'test' });
  const session = { snapshot: () => ({ signedIn: true, account }), getIdToken: async () => plus.issueIdToken(UID), client, setHost: () => {}, onChange: () => {} };
  const issuer = createTicketIssuer({ request: (method, p, body) => client.request(method, p, { body }), admission: () => 2 });
  const plusLink = createPlusLink({ session, verifier, issuer, ticketVerifier: createTicketVerifier({ keysUrl: () => plus.ticketKeysUrl }),
    remote, browserOrigin: ORIGIN, log: () => {}, ...(onActorProof ? { onActorProof } : {}),
    ...(sharedHost !== undefined ? { sharedHost } : {}), ...(capabilities !== undefined ? { capabilities } : {}), ...(cloud !== undefined ? { cloud } : {}) });
  // ブラウザーの接続に渡った scope（使った人の証の札 actorProof.ref を持つ）を覚える。中身は plusLink.provider のまま
  const scopes = [];
  remote.setPlusProvider({ ...plusLink.provider,
    onIncomingAdmit: ctx => plusLink.provider.onIncomingAdmit({ ...ctx,
      startBrowser: (device, transport, scope) => { scopes.push(scope); return ctx.startBrowser(device, transport, scope); } }) });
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
  /** uid・workspaceKind を指定して作るブラウザーの券（中継の券 relay と受け入れの券 admission） */
  const browserTicket = async (keyPair, patch = {}, deviceKind = 'browser') => {
    const base = await deviceTicket(keyPair);
    const p = JSON.parse(Buffer.from(base.admission.split('.')[1], 'base64url').toString('utf8'));
    return { relay: base.relay,
      admission: forged(base.admission, { deviceKind, origin: ORIGIN, tenantId: TENANT, workspaceKind: 'personal', exp: p.iat + 60, ...patch }) };
  };
  /** uid・workspaceKind を指定して作るブラウザーの券で入る（メンバーは uid が別・組織） */
  const admit = async (keyPair, patch = {}, { mode = 'admit', deviceKind = 'browser', platform = 'browser', actorProof } = {}) => {
    const ticket = await browserTicket(keyPair, patch, deviceKind);
    return admitDevice({ relayUrl, hostId: identity.hostId, hostPublicKey: identity.publicKey, keyPair, ticket,
      plusHello: { ticket: ticket.admission, origin: ORIGIN, ...(actorProof !== undefined ? { actorProof } : {}) }, platform, name: 'Plus Browser', mode });
  };
  const member = (keyPair, patch = {}, opts) => admit(keyPair, { uid: MEMBER, workspaceKind: 'organization', ...patch }, opts);
  const rows = async () => (await remote.store.devices()).filter(d => d.via === 'plus');
  return { plus, relay, relayUrl, remote, plusLink, scopes, sync, admit, member, browserTicket, rows, identity, account,
    async close() { await relay.close(); await plus.close(); } };
}

const deniedWith = (r, reason) => r?.denied === true && r?.reason === reason;

export default async function (t) {
  {
    let halted = false;
    const h = await harness({ sharedHost: true, browserHaltOptions: {
      fetchImpl: async () => Response.json({ v: 1, halted }), pollMs: 100,
    } });
    try {
      const key = generateKeyPair();
      const conn = await connectBrowserViaRelay({ relayUrl: h.relayUrl, hostId: h.identity.hostId, hostPublicKey: h.identity.publicKey,
        keyPair: key, ticket: await h.browserTicket(key, { uid: MEMBER, workspaceKind: 'organization' }) });
      try {
        halted = true;
        await within(conn.wsClosed, 5000, '停止の印でメンバーの接続を切る');
        t.ok('共有 PC で接続済みのメンバーにも停止の理由を送る', conn.closeInfo.goaway === 'browser_halted');
        t.ok('停止中は承認済みのメンバーも新規メンバーも断る',
          deniedWith(await h.member(key), 'browser_halted') && deniedWith(await h.member(generateKeyPair()), 'browser_halted'));
      } finally { conn.close(); }
    } finally { await h.close(); }
  }
  // ---- 1) 受け入れ（同意の無い PC＝plus-link の既定 sharedHost: false では断る。同意した PC〈sharedHost: true〉ならメンバーは窓なしで入る）
  {
    const hOff = await harness();
    try {
      const refused = await hOff.member(generateKeyPair());
      t.ok('同意の無い PC（既定）: メンバーの券をホスト側でも denied account で断り、端末を作らない',
        deniedWith(refused, 'account') && (await hOff.rows()).length === 0, JSON.stringify(refused));
    } finally { await hOff.close(); }
  }
  {
    const h = await harness({ sharedHost: true });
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
      const cloudShared = await h.member(generateKeyPair(), { cloudShared: true, cloudGeneration: 1 });
      const cloudSharedOnly = await h.member(generateKeyPair(), { cloudShared: true });
      t.ok('クラウドのホストでない PC（cloud なし）は、クラウドの共有の券（cloudShared）を denied account で断る',
        deniedWith(cloudShared, 'account') && deniedWith(cloudSharedOnly, 'account'), JSON.stringify({ cloudShared, cloudSharedOnly }));
      const ownerShared = await h.admit(generateKeyPair(), { uid: UID, workspaceKind: 'organization', cloudShared: true });
      t.ok('オーナーの券に cloudShared が付いていても denied account（メンバーの券だけの印）', deniedWith(ownerShared, 'account'), JSON.stringify(ownerShared));
      const roled = await h.member(generateKeyPair(), { workspaceRole: 'admin' });
      t.ok('別の uid の券に workspaceRole（オーナー・管理者の広げ方）が付いていたら denied account', deniedWith(roled, 'account'), JSON.stringify(roled));
      const phone = await h.member(generateKeyPair(), { cloudConfirmed: true }, { deviceKind: 'phone', platform: 'android' });
      t.ok('別の uid のスマホの券は denied account（メンバーの受け入れはブラウザーだけ）', deniedWith(phone, 'account'), JSON.stringify(phone));
      const plain = await h.member(generateKeyPair(), { deviceKind: undefined }, { deviceKind: undefined, platform: 'win32' });
      t.ok('別の uid で deviceKind の無い券は denied account', deniedWith(plain, 'account'), JSON.stringify(plain));
      t.ok('断った券は端末を作らない', (await h.rows()).length === 1);
    } finally { await h.close(); }
  }

  // ---- 1a) 使った人の証（plus.actorProof）: メンバーのブラウザーの hello で受け取り、uid・組織・ホストが合う生きた証だけ onActorProof へ渡す。
  //          合わない証は覚えないだけで、受け入れは断らない（モデルの券を Plus が actor_proof_required で断る）
  {
    const kept = [];
    const store = createActorProofStore();
    const h = await harness({ sharedHost: true, onActorProof: p => { kept.push(p); return store.put(p); } });
    try {
      const hostId = h.identity.hostId;
      const proof = h.plus.actorProof({ uid: MEMBER, tenantId: TENANT.toUpperCase(), hostId });
      const ok = await within(h.member(generateKeyPair(), {}, { actorProof: proof }), 15_000, '証つきのメンバーの受け入れ');
      t.ok('メンバーのブラウザーの hello の plus.actorProof（uid・組織・ホストが合う）は onActorProof に uid・tenantId・token・exp で渡る',
        Boolean(ok?.deviceId) && !ok.denied && kept.length === 1 && kept[0].uid === MEMBER && kept[0].tenantId === TENANT
          && kept[0].token === proof && Number.isFinite(kept[0].exp) && kept[0].exp * 1000 > Date.now(),
        JSON.stringify({ ok, kept: kept.map(k => ({ ...k, token: k.token === proof })) }));

      // B1-3: 証は接続のメモリ（uid ごとの最新）ではなく、その接続の scope の札（actorProof.ref）として持つ
      const scope = h.scopes.at(-1);
      const firstRef = scope?.actorProof?.ref;
      t.ok('受け入れた接続の scope は onActorProof が返した札を actorProof.ref に持ち、台帳でその人の証に引ける',
        scope?.owner === false && isActorProofRef(firstRef) && store.resolve(firstRef, { tenantId: TENANT, uid: MEMBER }) === proof,
        JSON.stringify({ owner: scope?.owner, ref: isActorProofRef(firstRef) }));
      t.ok('札は列挙されない欄（scope を写す所・記録へは出ない）で、scope 自体は凍ったまま',
        Object.isFrozen(scope) && !Object.keys(scope).includes('actorProof') && !JSON.stringify(scope).includes('ap_') && { ...scope }.actorProof === undefined,
        JSON.stringify(Object.keys(scope ?? {})));
      t.ok('札は別の人・別の組織には引けない', store.resolve(firstRef, { tenantId: TENANT, uid: UID }) === null
        && store.resolve(firstRef, { tenantId: OTHER_TENANT, uid: MEMBER }) === null);

      // つないだままの取り直し（refreshActorProof）: 同じ確かめを通った証だけ、その接続の札を差し替える
      const fresh = h.plus.actorProof({ uid: MEMBER, tenantId: TENANT, hostId, ttlSec: 6 * 3600 });
      kept.length = 0;
      const swapped = await h.plusLink.refreshActorProof(scope, fresh);
      const freshRef = scope.actorProof.ref;
      t.ok('取り直した証（uid・組織・ホストが合う）は接続の札を新しい札に差し替える（つなぎ直さない）',
        swapped === true && isActorProofRef(freshRef) && freshRef !== firstRef && store.resolve(freshRef, { tenantId: TENANT, uid: MEMBER }) === fresh,
        JSON.stringify({ swapped, changed: freshRef !== firstRef }));
      t.ok('差し替えの前に結び付いた札（送信待ちなどの続き）は、その証の期限まで引ける',
        store.resolve(firstRef, { tenantId: TENANT, uid: MEMBER }) === proof);

      kept.length = 0;
      const pcProof = h.plus.signTicket({ ...JSON.parse(Buffer.from(proof.split('.')[1], 'base64url').toString('utf8')), aud: 'pleiad-model-host' });
      const badRefresh = [
        ['別の uid の証', h.plus.actorProof({ uid: 'user-3', tenantId: TENANT, hostId })],
        ['別の組織の証', h.plus.actorProof({ uid: MEMBER, tenantId: OTHER_TENANT, hostId })],
        ['別のホストの証', h.plus.actorProof({ uid: MEMBER, tenantId: TENANT, hostId: 'otherhostzzzzzzzzzzjpwmnbn' })],
        ['期限切れの証', h.plus.actorProof({ uid: MEMBER, tenantId: TENANT, hostId, ttlSec: -60 })],
        ['aud の違う券', pcProof],
        ['署名の壊れた証', `${fresh.slice(0, -4)}AAAA`],
        ['文字列でない証', 42],
        ['空の証', ''],
      ];
      for (const [label, token] of badRefresh) {
        const r = await h.plusLink.refreshActorProof(scope, token);
        t.ok(`取り直し: ${label}は false で、接続の札は前のまま`, r === false && scope.actorProof.ref === freshRef && kept.length === 0, JSON.stringify({ r, kept: kept.length }));
      }
      const ownerScope = Object.defineProperty({ uid: UID, tenantId: TENANT, hostId }, 'actorProof', { value: { ref: null }, enumerable: false });
      const noHolder = Object.freeze({ uid: MEMBER, tenantId: TENANT, hostId, owner: false });
      t.ok('取り直し: オーナーの接続・札の欄の無い scope・scope 無しは false（何も覚えない）',
        await h.plusLink.refreshActorProof(ownerScope, h.plus.actorProof({ uid: UID, tenantId: TENANT, hostId })) === false
          && ownerScope.actorProof.ref === null
          && await h.plusLink.refreshActorProof(noHolder, fresh) === false
          && await h.plusLink.refreshActorProof(null, fresh) === false && kept.length === 0);

      kept.length = 0;
      const bad = [
        ['別の uid の証', h.plus.actorProof({ uid: 'user-3', tenantId: TENANT, hostId })],
        ['別の組織の証', h.plus.actorProof({ uid: MEMBER, tenantId: OTHER_TENANT, hostId })],
        ['別のホストの証', h.plus.actorProof({ uid: MEMBER, tenantId: TENANT, hostId: 'otherhostzzzzzzzzzzjpwmnbn' })],
        ['期限切れの証', h.plus.actorProof({ uid: MEMBER, tenantId: TENANT, hostId, ttlSec: -60 })],
        ['aud の違う券', pcProof],
        ['署名の壊れた証', `${proof.slice(0, -4)}AAAA`],
        ['文字列でない証', 42],
        ['空の証', ''],
      ];
      for (const [label, actorProof] of bad) {
        const r = await within(h.member(generateKeyPair(), {}, { actorProof }), 15_000, label);
        t.ok(`${label}は覚えない（受け入れは断らない。接続の札は空）`, Boolean(r?.deviceId) && !r.denied && kept.length === 0 && h.scopes.at(-1)?.actorProof?.ref === null,
          JSON.stringify({ r, kept: kept.length }));
      }
      const none = await within(h.member(generateKeyPair()), 15_000, '証なしのメンバー');
      const noneScope = h.scopes.at(-1);
      t.ok('証の無い hello（証を出さない前の版の Plus）も今までどおり入り、何も覚えない（札は空）',
        Boolean(none?.deviceId) && !none.denied && kept.length === 0 && noneScope?.actorProof?.ref === null, JSON.stringify(none));
      t.ok('証なしで入った接続も、後から取り直した証で札を持てる',
        await h.plusLink.refreshActorProof(noneScope, fresh) === true && isActorProofRef(noneScope.actorProof.ref));
      kept.length = 0;
      const owner = await within(h.admit(generateKeyPair(), { uid: UID },
        { actorProof: h.plus.actorProof({ uid: UID, tenantId: TENANT, hostId }) }), 15_000, '証つきのオーナー');
      // PC のホストではオーナーの新しいブラウザーは承認の窓で止まる（denied approval は券の確かめを通った後の結果）
      t.ok('オーナーの接続の証は覚えない（持ち主は使った人の証が要らない）',
        (Boolean(owner?.deviceId) || deniedWith(owner, 'approval')) && kept.length === 0, JSON.stringify(owner));
    } finally { await h.close(); }
  }

  // ---- 1b) 台数: メンバーの端末の別枠。オーナーの devicesPerHost には数えず、オーナーの枠が満杯でもメンバーは入る
  {
    const h = await harness({ hostKind: 'cloud', devicesPerHost: 1, sharedHost: true });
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

  // ---- 1c) 組織のクラウドのホスト: Plus のクラウドの共有の券（cloudShared:true・workspaceRole なし・その組織・今の世代）のメンバーだけ入る
  {
    const GEN = 3;
    // ホストの身元の組織は大文字で持たせ、券（小文字）と小文字で比べることも確かめる
    const cloud = { tenantId: TENANT.toUpperCase(), generation: GEN };
    const hOff = await harness({ hostKind: 'cloud', cloud });
    try {
      const refused = await hOff.member(generateKeyPair(), { cloudShared: true, cloudGeneration: GEN });
      t.ok('クラウドのホストでも sharedHost が効いていなければ（plus-link の既定）、クラウドの共有の券を denied account で断り、端末を作らない',
        deniedWith(refused, 'account') && (await hOff.rows()).length === 0, JSON.stringify(refused));
      const owner = await within(hOff.admit(generateKeyPair(), { uid: UID, workspaceKind: 'organization', cloudGeneration: GEN }), 15_000, 'オーナーの受け入れ');
      t.ok('sharedHost が効いていないクラウドのホストでも、オーナーの券は今までどおり入る', Boolean(owner?.deviceId) && !owner.denied, JSON.stringify(owner));
    } finally { await hOff.close(); }

    // 入った接続の範囲を、ローカルのサーバーの代わりに受ける口で見る（forward.mjs が渡す一回きりの handle から読む）
    const scopes = [];
    const local = http.createServer((req, res) => {
      scopes.push(takeBrowserScope(req.headers[BROWSER_SCOPE_HEADER]) ?? null);
      res.end('ok');
    });
    await new Promise(resolve => local.listen(0, '127.0.0.1', resolve));
    const h = await harness({ hostKind: 'cloud', sharedHost: true, cloud, target: () => ({ host: '127.0.0.1', port: local.address().port }) });
    try {
      const shared = (patch = {}) => ({ uid: MEMBER, workspaceKind: 'organization', cloudShared: true, cloudGeneration: GEN, ...patch });
      const key = generateKeyPair();
      const first = await within(h.member(key, shared()), 15_000, 'クラウドのメンバーの受け入れ');
      const row = (await h.rows()).find(d => d.id === first?.deviceId);
      t.ok('sharedHost が効いている（server ではクラウドはいつも）・組織と世代が合うクラウドの共有の券のメンバーは、承認の窓なしで入る',
        Boolean(first?.deviceId) && !first.denied && (await h.remote.status()).pairing.requests.length === 0, JSON.stringify(first));
      t.ok('クラウドのメンバーの端末も shared:true・hostUid（ホストのアカウント）・plusUid（メンバー）で台帳に残る',
        row?.shared === true && row?.hostUid === UID && row?.plusUid === MEMBER, JSON.stringify(row && { shared: row.shared, hostUid: row.hostUid, plusUid: row.plusUid }));

      const conn = await within(connectBrowserViaRelay({ relayUrl: h.relayUrl, hostId: h.identity.hostId, hostPublicKey: h.identity.publicKey,
        keyPair: key, ticket: await h.browserTicket(key, shared()) }), 15_000, 'クラウドのメンバーの接続');
      try {
        const got = await conn.get('/');
        const scope = scopes.at(-1);
        t.ok('入ったクラウドのメンバーの接続は owner:false（uid はメンバー・その組織）で、ローカルのサーバーへ渡る',
          got.status === 200 && scope?.owner === false && scope?.uid === MEMBER && scope?.tenantId === TENANT && scope?.hostKind === 'cloud',
          JSON.stringify({ status: got.status, scope }));
        t.ok('入ったクラウドのメンバーの範囲は conversation（ホストの組織と同じでも remote に広げない）',
          browserAccess(scope, { cloudTenantId: TENANT }) === 'conversation', JSON.stringify(scope));
      } finally { conn.close(); }

      const cases = [
        ['別の組織（tenantId がホストの組織と違う）', shared({ tenantId: OTHER_TENANT })],
        ['別の世代（cloudGeneration がホストの今の世代と違う）', shared({ cloudGeneration: GEN - 1 })],
        ['世代の無い券', shared({ cloudGeneration: undefined })],
        ['cloudShared の無い券（cloudGeneration だけ）', shared({ cloudShared: undefined })],
        ['cloudShared が true でない券', shared({ cloudShared: 'true' })],
        ['workspaceRole の付いた券', shared({ workspaceRole: 'member' })],
        ['PC のメンバーの券（クラウドの印なし）', shared({ cloudShared: undefined, cloudGeneration: undefined })],
        ['個人のワークスペースの券', shared({ workspaceKind: 'personal' })],
      ];
      for (const [label, patch] of cases) {
        const r = await h.admit(generateKeyPair(), patch);
        t.ok(`クラウドのホスト: ${label}は denied account`, deniedWith(r, 'account'), JSON.stringify(r));
      }
      const phone = await h.member(generateKeyPair(), shared({ cloudConfirmed: true }), { deviceKind: 'phone', platform: 'android' });
      t.ok('クラウドのホスト: 別の uid のスマホの券は cloudShared があっても denied account', deniedWith(phone, 'account'), JSON.stringify(phone));
      t.ok('クラウドのホスト: 断った券は端末を作らない', (await h.rows()).length === 1, JSON.stringify(await h.rows()));
      const owner = await within(h.admit(generateKeyPair(), { uid: UID, workspaceKind: 'organization', cloudGeneration: GEN }), 15_000, 'オーナーの受け入れ');
      t.ok('sharedHost が効いているクラウドのホストでも、オーナーの券は今までどおり入る（owner:false を付けない）', Boolean(owner?.deviceId) && !owner.denied
        && (await h.rows()).find(d => d.id === owner.deviceId)?.shared !== true, JSON.stringify(owner));
    } finally { await h.close(); await new Promise(resolve => local.close(resolve)); }
  }

  // ---- 2) capabilities: 同意の無い PC（既定）では送らない。同意した PC・クラウド（SHARED_HOST_CAPABILITIES_ON）では host の券と登録の PUT に毎回載る
  {
    const hOff = await harness();
    try {
      const hostTickets = hOff.plus.state.tickets.filter(x => x.purpose === 'host');
      t.ok('同意の無い PC（既定）: host の券の申し込みに capabilities を載せない',
        hostTickets.length > 0 && hostTickets.every(x => x.capabilities === undefined), JSON.stringify(hostTickets.map(x => x.capabilities ?? null)));
    } finally { await hOff.close(); }
    const h = await harness({ sharedHost: true });
    try {
      const hostTickets = h.plus.state.tickets.filter(x => x.purpose === 'host');
      t.ok('同意した PC: host の券の申し込みに capabilities.sharedHost: true が載る（載せないホストは Plus が非オーナーを通さない）',
        hostTickets.length > 0 && hostTickets.every(x => x.capabilities?.sharedHost === true), JSON.stringify(hostTickets.map(x => x.capabilities ?? null)));
      const deviceTickets = h.plus.state.tickets.filter(x => x.purpose === 'device');
      t.ok('device の券には載せない（capabilities は host の券だけ）', deviceTickets.every(x => x.capabilities === undefined));
    } finally { await h.close(); }
  }
  // ---- 2a) B1-8: 共有ホストは設定 › 共有 の同意だけで決まる（server と同じく sharedHost を関数で渡し、毎回読む）。
  // 同意の前は載せず・メンバーを断り、同意して張り直すと載り・入れる。同意を外して張り直すと、また載せず・断る
  {
    let consented = false;
    const h = await harness({ sharedHost: () => consented });
    try {
      const before = h.plus.state.tickets.filter(x => x.purpose === 'host');
      t.ok('B1-8: 同意の前は host の券に capabilities を載せない', before.length > 0 && before.every(x => x.capabilities === undefined),
        JSON.stringify(before.map(x => x.capabilities ?? null)));
      t.ok('B1-8: 同意の前はメンバーの券を denied account で断る', deniedWith(await h.member(generateKeyPair()), 'account'));
      consented = true;
      const seen = h.plus.state.tickets.length;
      h.remote.restartPlus();
      await until(async () => (await h.remote.status()).links.plus.state === 'connected' && h.plus.state.tickets.length > seen, 10_000, '同意の後の張り直し');
      const after = h.plus.state.tickets.slice(seen).filter(x => x.purpose === 'host');
      t.ok('B1-8: 同意して張り直すと、新しい host の券に capabilities.sharedHost: true が載る',
        after.length > 0 && after.every(x => x.capabilities?.sharedHost === true), JSON.stringify(after.map(x => x.capabilities ?? null)));
      const joined = await within(h.member(generateKeyPair()), 15_000, '同意の後のメンバーの受け入れ');
      t.ok('B1-8: 同意の後はメンバーが入れる', Boolean(joined?.deviceId) && !joined.denied, JSON.stringify(joined));
      consented = false;
      const seenOff = h.plus.state.tickets.length;
      h.remote.restartPlus();
      await until(async () => (await h.remote.status()).links.plus.state === 'connected' && h.plus.state.tickets.length > seenOff, 10_000, '同意を外した後の張り直し');
      const withdrawn = h.plus.state.tickets.slice(seenOff).filter(x => x.purpose === 'host');
      t.ok('B1-8: 同意を外して張り直すと、新しい host の券に capabilities を載せない',
        withdrawn.length > 0 && withdrawn.every(x => x.capabilities === undefined), JSON.stringify(withdrawn.map(x => x.capabilities ?? null)));
      const rowsBefore = (await h.rows()).length;
      const refusedAgain = await h.member(generateKeyPair());
      t.ok('B1-8: 同意を外した後は、メンバーの新しい券を denied account で断り、端末を作らない',
        deniedWith(refusedAgain, 'account') && (await h.rows()).length === rowsBefore, JSON.stringify(refusedAgain));
    } finally { await h.close(); }
  }
  // ---- 2b) B1-8: 同意とワークスペースごとの登録の台帳（core/remote/shared-host-policy.mjs）
  {
    const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-shared-policy-')));
    const dataDir = path.join(scratch, 'data');
    const inside = path.join(scratch, 'work', 'app');
    const outside = path.join(scratch, 'other');
    await fs.mkdir(inside, { recursive: true });
    await fs.mkdir(outside, { recursive: true });
    const changes = [];
    const policy = createSharedHostPolicy({ dataDir, now: () => Date.parse('2026-12-11T00:00:00Z'), onChange: s => changes.push(s) });
    t.ok('B1-8 台帳: 置き場が無ければ同意なし・どのワークスペースも空（何も使えない）',
      policy.consented() === false && JSON.stringify(policy.workspace(TENANT)) === '{"folders":[],"secrets":[]}');
    await policy.setConsent(true);
    await policy.setWorkspace(TENANT.toUpperCase(), { folders: [path.join(scratch, 'work'), path.join(scratch, 'work'), 'relative/x', 42], secrets: ['item-1', 'bad id!', 'item-1', 'key-aaaaaaaaaaaa'] });
    const ws = policy.workspace(TENANT);
    t.ok('B1-8 台帳: 組織は小文字にそろえ、フォルダーは絶対パスだけ・秘密情報は id の形だけ・重ねない',
      ws.folders.length === 1 && ws.secrets.join() === 'item-1,key-aaaaaaaaaaaa', JSON.stringify(ws));
    t.ok('B1-8 台帳: 組織でない id は INVALID_WORKSPACE', (await policy.setWorkspace('personal', { folders: [], secrets: [] }).then(() => null, e => e)) instanceof SharedHostPolicyError);
    const reread = createSharedHostPolicy({ dataDir });
    t.ok('B1-8 台帳: <dataDir>/shared-host.json に残り、起動し直しても同じ（値は持たない）',
      reread.consented() && reread.snapshot().consent.at === '2026-12-11T00:00:00.000Z' && reread.workspace(TENANT).secrets.length === 2
        && fsSync.existsSync(path.join(dataDir, POLICY_FILE)), JSON.stringify(reread.snapshot()));
    t.ok('B1-8 台帳: 変えるたびに onChange', changes.length === 2 && changes[1].workspaces[TENANT]?.secrets.length === 2);
    await policy.setConsent(false);
    t.ok('B1-8 台帳: 同意を外せる（登録は残す）', policy.consented() === false && policy.workspace(TENANT).folders.length === 1);
    t.ok('B1-8 台帳: 別の組織の登録は混ざらない', policy.workspace(OTHER_TENANT).folders.length === 0);
    t.ok('B1-8 folderAllowed: 登録したフォルダーそのものと中は通り、外・空の登録・相対パスは通さない',
      folderAllowed(path.join(scratch, 'work'), ws.folders) && folderAllowed(inside, ws.folders)
        && !folderAllowed(outside, ws.folders) && !folderAllowed(scratch, ws.folders) && !folderAllowed(inside, []) && !folderAllowed('work/app', ws.folders));
    // リンクで外へ出る作業場所は、実体の場所で比べて断る（Windows はジャンクション）
    const link = path.join(scratch, 'work', 'escape');
    const linked = await fs.symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir').then(() => true, () => false);
    if (linked) t.ok('B1-8 folderAllowed: 登録したフォルダーの中のリンクが外を指すなら断る', !folderAllowed(link, ws.folders));
    const big = normalizeWorkspacePolicy({ folders: Array.from({ length: MAX_POLICY_FOLDERS + 5 }, (_, i) => path.join(scratch, `f${i}`)),
      secrets: Array.from({ length: MAX_POLICY_SECRETS + 5 }, (_, i) => `s${i}`) });
    t.ok('B1-8 台帳: 数の上限で切る', big.folders.length === MAX_POLICY_FOLDERS && big.secrets.length === MAX_POLICY_SECRETS);
  }
  // ---- 2c) B1-8: fill_secret は会話のワークスペースに登録していない項目を「無い」と同じに断る
  {
    const known = { id: 'item-login', kind: 'login', label: 'GitHub' };
    const asked = [];
    const fill = createSecretFill({ relay: () => null, secrets: { known: id => (id === known.id ? known : null) },
      allowed: async (sessionId, item) => { asked.push([sessionId, item]); return sessionId === 'allowed-session'; } });
    const refused = await fill('org-session', { item: known.id, field: 'password' }, 'ja');
    const unknown = await fill('org-session', { item: 'nope', field: 'password' }, 'ja');
    const passed = await fill('allowed-session', { item: known.id, field: 'password' }, 'ja');
    t.ok('B1-8 fill_secret: 登録していない項目は、無い項目と同じ答えで断る（有るかどうかを漏らさない）',
      refused.ok === false && refused.text === unknown.text.replace('nope', known.id), JSON.stringify({ refused, unknown }));
    t.ok('B1-8 fill_secret: 登録した項目は先へ進む（ここでは中継が無いので別の理由で止まる）',
      passed.text !== refused.text && asked.some(([s, i]) => s === 'allowed-session' && i === known.id), JSON.stringify(passed));
  }
  // ---- 2d) 委譲の子の worktree: 登録したフォルダーのリポジトリから Pleiad が作ったものだけ、登録の中とみなす（台帳で確かめる）
  {
    const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-shared-wt-')));
    const repo = path.join(scratch, 'pleiad');
    const pleiadDir = `${repo}.pleiad`;
    const mk = async (id, sub = '') => { const p = path.join(pleiadDir, id); await fs.mkdir(path.join(p, sub), { recursive: true }); return p; };
    const slash = p => p.replace(/\\/g, '/');
    const wtA = await mk('ply-aaaa');
    const wtNested = await mk('ply-bbbb');
    const wtSub = await mk('ply-cccc', 'app');
    const wtOther = await mk('ply-dddd');
    const wtForeign = await mk('ply-eeee');
    const wtBroken = await mk('ply-ffff');
    const wtBusy = await mk('ply-gggg');
    const stray = path.join(pleiadDir, 'ply-zzzz');
    await fs.mkdir(path.join(repo, 'app'), { recursive: true });
    await fs.mkdir(stray, { recursive: true });
    const otherRepo = path.join(scratch, 'secret-repo');
    await fs.mkdir(otherRepo, { recursive: true });
    const entry = (id, p, over = {}) => ({ id, state: 'ready', repoDir: slash(repo), origin: slash(repo), sub: '', path: slash(p), branch: `pleiad/${id}`, ...over });
    const entries = [
      entry('ply-aaaa', wtA),
      entry('ply-bbbb', wtNested, { origin: slash(wtA) }),
      entry('ply-cccc', wtSub, { origin: slash(path.join(repo, 'app')), sub: 'app' }),
      entry('ply-dddd', wtOther, { origin: slash(otherRepo), repoDir: slash(otherRepo) }),
      entry('ply-eeee', wtForeign, { branch: 'feature/x' }),
      entry('ply-ffff', wtBroken, { state: 'removing' }),
      entry('ply-gggg', wtBusy, { state: 'creating' }),
    ];
    const ledger = {
      byPath: async p => entries.find(e => p.replace(/\\/g, '/').toLowerCase().startsWith(e.path.toLowerCase())) ?? null,
      owned: e => e.branch === `pleiad/${e.id}`,
      cwdOf: e => (e.sub ? `${e.path}/${e.sub}` : e.path),
    };
    const folders = [repo];
    t.ok('worktree: 登録したフォルダーそのものは今までどおり通る', await folderAllowedViaWorktree(repo, folders, ledger));
    t.ok('worktree: 登録のリポジトリから Pleiad が作った worktree（と中）は通る', await folderAllowedViaWorktree(wtA, folders, ledger) && await folderAllowedViaWorktree(path.join(wtA, 'x'), folders, ledger).then(v => v === true));
    t.ok('worktree: 入れ子（worktree の worktree）も、元をさかのぼって登録に着けば通る', await folderAllowedViaWorktree(wtNested, folders, ledger));
    t.ok('worktree: 台帳に無い隣のフォルダー（勝手な ply-xxxx）は通さない', !await folderAllowedViaWorktree(stray, folders, ledger));
    t.ok('worktree: 台帳が無ければ今までどおり（隣は通さない）', !await folderAllowedViaWorktree(wtA, folders, null));
    t.ok('worktree: 登録外のリポジトリから作った worktree は通さない', !await folderAllowedViaWorktree(wtOther, folders, ledger));
    t.ok('worktree: Pleiad の形（ブランチ）から外れた項目は通さない', !await folderAllowedViaWorktree(wtForeign, folders, ledger));
    t.ok('worktree: 片付け中・作成の途中は通さない', !await folderAllowedViaWorktree(wtBroken, folders, ledger) && !await folderAllowedViaWorktree(wtBusy, folders, ledger));
    t.ok('worktree: 登録が repo の下のサブフォルダーだけなら、サブフォルダーから作った worktree のサブフォルダーだけ通す',
      await folderAllowedViaWorktree(path.join(wtSub, 'app'), [path.join(repo, 'app')], ledger)
        && !await folderAllowedViaWorktree(wtSub, [path.join(repo, 'app')], ledger)
        && !await folderAllowedViaWorktree(wtA, [path.join(repo, 'app')], ledger));
    t.ok('worktree: 何も登録していなければ通さない', !await folderAllowedViaWorktree(wtA, [], ledger));
    // 輪になった台帳でも止まる（最大の段数で打ち切る）
    const loopA = entry('ply-hhhh', path.join(pleiadDir, 'ply-hhhh'), { origin: slash(path.join(pleiadDir, 'ply-iiii')) });
    const loopB = entry('ply-iiii', path.join(pleiadDir, 'ply-iiii'), { origin: slash(path.join(pleiadDir, 'ply-hhhh')) });
    await fs.mkdir(loopA.path, { recursive: true }); await fs.mkdir(loopB.path, { recursive: true });
    const loopLedger = { ...ledger, byPath: async p => [loopA, loopB].find(e => p.replace(/\\/g, '/').toLowerCase().startsWith(e.path.toLowerCase())) ?? null };
    t.ok('worktree: 元が輪になった台帳でも止まって断る', !await folderAllowedViaWorktree(loopA.path, folders, loopLedger));
  }
  // ---- 2e) 秘密情報の一覧の別の口（secrets.list・apiKeys.list）も、登録した項目だけ
  {
    const list = {
      migration: {}, storage: null,
      keys: [{ id: 'key-aaaaaaaaaaaa', provider: 'openrouter', label: 'A', uses: [] }, { id: 'key-bbbbbbbbbbbb', provider: 'openai', label: 'B', uses: [{ kind: 'voice' }] }],
      uses: { voice: 'key-bbbbbbbbbbbb', 'judge:routing': 'key-aaaaaaaaaaaa', 'computer:decider': null },
      guide: { provider: 'openai', keyIds: ['key-bbbbbbbbbbbb'] }, virtual: [{ id: 'plus' }], plus: { signedIn: true },
    };
    t.ok('apiKeys.list: 絞らなければそのまま', narrowApiKeyList(list, null) === list);
    const narrowed = narrowApiKeyList(list, new Set(['key-aaaaaaaaaaaa']));
    t.ok('apiKeys.list: 登録した項目のキーだけ残す（登録外の名前・割り当て・案内・Plus は返さない）',
      narrowed.keys.map(k => k.id).join() === 'key-aaaaaaaaaaaa' && narrowed.uses.voice === null && narrowed.uses['judge:routing'] === 'key-aaaaaaaaaaaa'
        && narrowed.guide === null && narrowed.virtual.length === 0 && narrowed.plus === undefined, JSON.stringify(narrowed));
    t.ok('apiKeys.list: 何も登録していなければ空', narrowApiKeyList(list, new Set()).keys.length === 0);
    const seen = [];
    const ctxFor = (by, only) => ({ principal: { by }, actor: { sessionId: 's1' },
      sharedSecretsOnly: async sid => { seen.push(sid); return only; },
      apiKeys: { list: async () => list, check: async id => ({ id, ok: true }) },
      secrets: { store: { agentList: async arg => ({ only: arg.only ? [...arg.only] : null }) } } });
    const op = id => [...apiKeyOps, ...secretOps].find(o => o.id === id);
    const only = new Set(['key-aaaaaaaaaaaa']);
    const orgList = await op('apiKeys.list').handler(ctxFor('agent', only));
    t.ok('apiKeys.list: 組織の会話のエージェントの呼び出しは絞る', orgList.keys.length === 1 && seen.at(-1) === 's1');
    const uiList = await op('apiKeys.list').handler(ctxFor('human', only));
    t.ok('apiKeys.list: 画面（人）の呼び出しは絞らない', uiList.keys.length === 2);
    t.ok('apiKeys.check: 登録外のキーは「無い」と同じに断る', await op('apiKeys.check').handler(ctxFor('agent', only), { id: 'key-bbbbbbbbbbbb' }).then(() => false, e => e?.code === 'NOT_FOUND'));
    t.ok('apiKeys.check: 登録したキーは確かめられる', (await op('apiKeys.check').handler(ctxFor('agent', only), { id: 'key-aaaaaaaaaaaa' })).ok === true);
    const secList = await op('secrets.list').handler(ctxFor('agent', only));
    t.ok('secrets.list: 組織の会話のエージェントの呼び出しは only で絞る', JSON.stringify(secList.only) === '["key-aaaaaaaaaaaa"]', JSON.stringify(secList));
    t.ok('secrets.list: 画面（人）の呼び出しは絞らない', (await op('secrets.list').handler(ctxFor('human', only))).only === null);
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
    const remoteOff = createRemoteHost({ dataDir: path.join(scratch, 'data-off'), cipher: plainCipher, target: () => ({ host: '127.0.0.1', port: 1 }), token: 'tok', env: {}, backoff: { minMs: 30, maxMs: 60 }, log: () => {} });
    const hostOff = createPlusHost({ session, store: remoteOff.store, appVersion: 'test', hostName: () => 'desk-off', plusDevices: () => 0, log: () => {} });
    const remote = createRemoteHost({ dataDir, cipher: plainCipher, target: () => ({ host: '127.0.0.1', port: 1 }), token: 'tok', env: {}, backoff: { minMs: 30, maxMs: 60 }, log: () => {} });
    const removed = [];
    const host = createPlusHost({ session, store: remote.store, appVersion: 'test', hostName: () => 'desk', plusDevices: () => 0, log: () => {},
      capabilities: SHARED_HOST_CAPABILITIES_ON, onWorkspacesRemoved: ids => removed.push(...ids) });
    try {
      await hostOff.maybeRegister();
      const offId = (await remoteOff.store.peekIdentity()).hostId;
      t.ok('同意の無い PC（既定）: 登録の PUT に capabilities を載せない', plus.state.hosts[offId]?.capabilities == null, JSON.stringify(plus.state.hosts[offId]?.capabilities));
      await host.maybeRegister();
      const id = (await remote.store.peekIdentity()).hostId;
      t.ok('同意した PC・クラウド: 登録の PUT に capabilities.sharedHost: true を載せる', plus.state.hosts[id]?.capabilities?.sharedHost === true, JSON.stringify(plus.state.hosts[id]?.capabilities));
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
      && !sharedBrowserTicket({ ...ok, cloudGeneration: 0 }) && !sharedBrowserTicket({ ...ok, workspaceRole: 'member' }) && !sharedBrowserTicket(null)
      && !sharedBrowserTicket({ ...ok, cloudShared: true }) && !sharedBrowserTicket({ ...ok, cloudShared: false }));
    {
      const host = { tenantId: TENANT.toUpperCase(), generation: 2 };
      const cs = { ...ok, cloudShared: true, tenantId: TENANT, cloudGeneration: 2 };
      t.ok('cloudSharedTicket: その組織（小文字で比べる）・今の世代・cloudShared:true・workspaceRole なしの組織のブラウザーの券だけ',
        cloudSharedTicket(cs, host) && cloudSharedTicket({ ...cs, tenantId: TENANT }, { tenantId: TENANT, generation: 2 })
        && !cloudSharedTicket(cs, null) && !cloudSharedTicket(null, host)
        && !cloudSharedTicket({ ...cs, tenantId: OTHER_TENANT }, host) && !cloudSharedTicket({ ...cs, cloudGeneration: 1 }, host)
        && !cloudSharedTicket({ ...cs, cloudGeneration: undefined }, host) && !cloudSharedTicket({ ...cs, cloudGeneration: '2' }, host)
        && !cloudSharedTicket({ ...cs, cloudShared: undefined }, host) && !cloudSharedTicket({ ...cs, cloudShared: 'true' }, host)
        && !cloudSharedTicket({ ...cs, workspaceRole: 'member' }, host) && !cloudSharedTicket({ ...cs, workspaceKind: 'personal' }, host)
        && !cloudSharedTicket({ ...cs, deviceKind: 'phone' }, host) && !cloudSharedTicket({ ...cs, tenantId: undefined }, host)
        && !cloudSharedTicket(cs, { tenantId: null, generation: 2 }) && !cloudSharedTicket(cs, { tenantId: 'not-a-uuid', generation: 2 })
        && !cloudSharedTicket({ ...cs, cloudGeneration: NaN }, { tenantId: TENANT, generation: NaN }) && !cloudSharedTicket(cs, { tenantId: TENANT, generation: -1 }));
    }
    t.ok('plusDeviceBelongsTo: 自分の端末・自分のホストで来たメンバーの端末は自分のもの、別のアカウントのものと via の違うものは違う',
      plusDeviceBelongsTo({ via: 'plus', plusUid: 'a' }, 'a')
      && plusDeviceBelongsTo({ via: 'plus', plusUid: 'm', shared: true, hostUid: 'a' }, 'a')
      && !plusDeviceBelongsTo({ via: 'plus', plusUid: 'm', shared: true, hostUid: 'b' }, 'a')
      && !plusDeviceBelongsTo({ via: 'plus', plusUid: 'm', hostUid: 'a' }, 'a')
      && !plusDeviceBelongsTo({ via: 'own', plusUid: 'a' }, 'a') && !plusDeviceBelongsTo({ via: 'plus', plusUid: 'a' }, ''));
    t.ok('isNonOwnerScope: owner:false の接続だけ', isNonOwnerScope({ owner: false }) && !isNonOwnerScope({}) && !isNonOwnerScope(null) && !isNonOwnerScope({ owner: true }));
    t.ok('SHARED_HOST_CAPABILITIES_ON: 中身は sharedHost: true だけで凍結（同意した PC・クラウドが Plus へ載せる値）',
      JSON.stringify(SHARED_HOST_CAPABILITIES_ON) === '{"sharedHost":true}' && Object.isFrozen(SHARED_HOST_CAPABILITIES_ON));
    {
      const mod = await import('../../core/remote/shared-host.mjs');
      t.ok('共有ホストの部品に、同意を飛ばすスイッチ・試験の口は無い（SHARED_HOST_DECLARED・SHARED_HOST_CAPABILITIES・testSharedHostAllowed）',
        !('SHARED_HOST_DECLARED' in mod) && !('SHARED_HOST_CAPABILITIES' in mod) && !('testSharedHostAllowed' in mod), Object.keys(mod).join());
    }
    t.ok('actorOf / actorFromArgs / actorArgs: メンバーの接続だけ actorUid・actorWorkspace を作り、オーナーは空',
      actorOf({ owner: false, uid: MEMBER, tenantId: TENANT.toUpperCase() })?.actorUid === MEMBER
      && actorOf({ owner: false, uid: MEMBER, tenantId: TENANT.toUpperCase() })?.actorWorkspace === TENANT
      && actorOf({ uid: UID, tenantId: TENANT }) === null && actorOf(null) === null
      && actorFromArgs({ actorUid: MEMBER, actorWorkspace: TENANT.toUpperCase() })?.workspace === TENANT
      && actorFromArgs({ actorUid: MEMBER }) === null && actorFromArgs(null) === null
      && actorArgs({ uid: MEMBER, workspace: TENANT.toUpperCase() }).actorUid === MEMBER
      && Object.keys(actorArgs(null)).length === 0);
    {
      // B1-3: 証はターンと一緒に持つ。送った時点の接続の札を actor に結び付け、続き（args・台帳）も同じ札を運ぶ
      const R1 = 'ap_AAAAAAAAAAAAAAAAAAAAAA';
      const R2 = 'ap_BBBBBBBBBBBBBBBBBBBBBB';
      const holder = { ref: R1 };
      const scope = Object.freeze(Object.defineProperty({ owner: false, uid: MEMBER, tenantId: TENANT }, 'actorProof', { value: holder, enumerable: false }));
      const sent = actorOf(scope);
      holder.ref = R2;
      const later = actorOf(scope);
      t.ok('actorOf: 送った時点の接続の札を actorProofRef に載せ、後の取り直しは作り済みの actor を変えない（次の送信から新しい札）',
        sent?.actorProofRef === R1 && later?.actorProofRef === R2, JSON.stringify({ sent, later }));
      holder.ref = null;
      const none = actorOf(scope);
      t.ok('actorOf: 札の無い接続のメンバーは actorProofRef 無し（uid・組織はそのまま。券が取れず止まる）',
        none?.actorUid === MEMBER && !('actorProofRef' in none));
      t.ok('actorOf: 札の形でない値（証そのもの・空・数）は載せない',
        ['eyJ.x.y', '', 42, 'ap_short'].every(v => { holder.ref = v; return !('actorProofRef' in actorOf(scope)); }));
      t.ok('actorOf: オーナーの接続は札があっても null',
        actorOf(Object.defineProperty({ uid: UID, tenantId: TENANT }, 'actorProof', { value: { ref: R1 }, enumerable: false })) === null);
      const fromArgs = actorFromArgs({ actorUid: MEMBER, actorWorkspace: TENANT, actorProofRef: R1 });
      t.ok('actorFromArgs / actorArgs: 札を proofRef ⇔ actorProofRef で運び、形の違う札は落とす',
        fromArgs?.proofRef === R1 && actorArgs(fromArgs).actorProofRef === R1
          && actorArgs({ actorUid: MEMBER, actorWorkspace: TENANT, actorProofRef: R2 }).actorProofRef === R2
          && !('proofRef' in actorFromArgs({ actorUid: MEMBER, actorWorkspace: TENANT, actorProofRef: 'token-itself' }))
          && !('actorProofRef' in actorArgs({ uid: MEMBER, workspace: TENANT, proofRef: 42 }))
          && Object.keys(actorArgs({ proofRef: R1 })).length === 0,
        JSON.stringify(fromArgs));
      const l = createSharedTurnLedger();
      l.start('turn-1', fromArgs);
      l.start('turn-2', { uid: MEMBER, workspace: TENANT, proofRef: 'bad' });
      t.ok('createSharedTurnLedger: 始めた人と一緒に札も持つ（ターンの間の券も送った時点の証で取る）',
        l.get('turn-1')?.proofRef === R1 && l.get('turn-2') && !('proofRef' in l.get('turn-2')));
    }
    t.ok('sameActor: オーナー同士・同じメンバー同士だけ true、オーナーとメンバー・別メンバーは false',
      sameActor(null, null) && sameActor({ uid: MEMBER, workspace: TENANT }, { actorUid: MEMBER, actorWorkspace: TENANT.toUpperCase() })
      && !sameActor(null, { uid: MEMBER, workspace: TENANT }) && !sameActor({ uid: MEMBER, workspace: TENANT }, null)
      && !sameActor({ uid: MEMBER, workspace: TENANT }, { uid: 'user-3', workspace: TENANT })
      && !sameActor({ uid: MEMBER, workspace: TENANT }, { uid: MEMBER, workspace: OTHER_TENANT }));
    t.ok('sharedWakeActor: 全部オーナーなら null、メンバーが含まれる・混ざる場合は持ち主（null）に倒さない',
      sharedWakeActor([{ actor: null }, {}]) === null
      && sharedWakeActor([{ actor: { uid: MEMBER, workspace: TENANT } }])?.uid === MEMBER
      && sharedWakeActor([{ actor: null }, { actor: { uid: MEMBER, workspace: TENANT } }])?.uid === MEMBER);
    t.ok('isHostWideWriteOp: PC 全体を変える書く操作を断り、読むだけと会話・ワークスペース内の書く操作は通す',
      isHostWideWriteOp({ id: 'settings.set', risk: 'write' }) && isHostWideWriteOp({ id: 'settings.reset', risk: 'write' })
      && isHostWideWriteOp({ id: 'secrets.setVariable', risk: 'write' }) && isHostWideWriteOp({ id: 'mcp.save', risk: 'guarded' })
      && isHostWideWriteOp({ id: 'hooks.save', risk: 'guarded' }) && isHostWideWriteOp({ id: 'compatEndpoints.delete', risk: 'guarded' })
      && isHostWideWriteOp({ id: 'routines.create', risk: 'write' }) && isHostWideWriteOp({ id: 'context.setPlyInstructions', risk: 'guarded' })
      && !isHostWideWriteOp({ id: 'settings.get', risk: 'read' }) && !isHostWideWriteOp({ id: 'secrets.list', risk: 'read' })
      && !isHostWideWriteOp({ id: 'sessions.setTitle', risk: 'write' }) && !isHostWideWriteOp({ id: 'todos.add', risk: 'write' })
      && !isHostWideWriteOp({ id: 'channels.post', risk: 'write' }) && !isHostWideWriteOp({ id: 'context.refresh', risk: 'write' }));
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
      ['parentSessionIds', { parentSessionIds: ['in-t', 'in-o'] }],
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
      let memberHostSetting = null;
      try { await narrowFor(member, true)({ by: 'human', via: 'ui' }, { key: 'locale', value: 'en' }, { id: 'settings.set', risk: 'write' }); } catch (e) { memberHostSetting = e; }
      let memberRowsNoticeSetting = null;
      try { await narrowFor(member, true)({ by: 'human', via: 'ui' }, { key: 'rowsNoticeShown', value: ['relay'] }, { id: 'settings.set', risk: 'write' }); } catch (e) { memberRowsNoticeSetting = e; }
      t.ok('ops B1(b): createFixedScopeNarrow でも nonOwner の PC 全体設定変更は HOST_OWNER_ONLY（rowsNoticeShown も同じ関所）',
        memberHostSetting?.code === 'HOST_OWNER_ONLY' && memberRowsNoticeSetting?.code === 'HOST_OWNER_ONLY',
        JSON.stringify({ host: memberHostSetting?.code, rowsNotice: memberRowsNoticeSetting?.code }));
      const agentNarrow = createOpsNarrow({
        workspaceOfActor: async () => TENANT, access: accessOf, sessionsFor: () => ({}), appFor: () => ({}),
        isNonOwner: async a => a.sessionId === 'in-t', locale: 'ja',
      });
      let agentRefused = null;
      try { await agentNarrow({ by: 'agent', sessionId: 'in-t' }, { key: 'locale', value: 'en' }, { id: 'settings.set', risk: 'write' }); } catch (e) { agentRefused = e; }
      let ownerAllowed = null;
      try { await agentNarrow({ by: 'agent', sessionId: 'owner-s' }, { key: 'locale', value: 'en' }, { id: 'settings.set', risk: 'write' }); } catch (e) { ownerAllowed = e; }
      t.ok('ops B1(b): createOpsNarrow はメンバー主体の AI の PC 全体設定変更を HOST_OWNER_ONLY で断り、持ち主の AI は通す',
        agentRefused?.code === 'HOST_OWNER_ONLY' && ownerAllowed === null, JSON.stringify({ agentRefused: agentRefused?.code, ownerAllowed: ownerAllowed?.code }));

      // B1-3: 組織のワークスペースの bot のターンの AI は、払い手（isNonOwner）に関係なく、PC 全体の書く操作と bot の管理を BOT_TURN_NOT_ALLOWED で断る。
      // bot を使うだけの操作・会話の操作・読む操作は通す。個人のワークスペースの bot（isOrgBotTurn が false）は今までどおり
      const botTurns = { 'org-bot': true, 'personal-bot': false };
      const asked = [];
      const botNarrow = (nonOwner) => createOpsNarrow({
        workspaceOfActor: async a => (a.sessionId === 'personal-bot' ? null : TENANT), access: accessOf, sessionsFor: () => ({}), appFor: () => ({}),
        isNonOwner: async () => nonOwner, isOrgBotTurn: async (a) => { asked.push(a.sessionId); return botTurns[a.sessionId] ?? false; }, locale: 'ja',
      });
      const codeOf = async (narrow, sessionId, op, args = {}) => { try { await narrow({ by: 'agent', sessionId }, args, op); return null; } catch (e) { return e?.code ?? String(e); } };
      const refusedOps = [{ id: 'settings.set', risk: 'write' }, { id: 'secrets.setVariable', risk: 'write' }, { id: 'routines.create', risk: 'write' },
        { id: 'bots.update', risk: 'write' }, { id: 'bots.setMode', risk: 'write' }, { id: 'bots.delete', risk: 'destructive' }];
      const passedOps = [{ id: 'bots.create', risk: 'write' }, { id: 'channels.create', risk: 'write' }, { id: 'bots.routing', risk: 'write' }, { id: 'bots.list', risk: 'read' }, { id: 'channels.post', risk: 'write' }, { id: 'settings.get', risk: 'read' }];
      const byPayer = {};
      for (const nonOwner of [false, true]) {
        byPayer[nonOwner ? 'member' : 'owner'] = {
          refused: await Promise.all(refusedOps.map(op => codeOf(botNarrow(nonOwner), 'org-bot', op, { key: 'locale', value: 'en' }))),
          passed: await Promise.all(passedOps.map(op => codeOf(botNarrow(nonOwner), 'org-bot', op))),
        };
      }
      t.ok('ops B1-3: 組織の bot のターンの AI は、払い手がオーナーでもメンバーでも、PC 全体の書く操作と bot の設定・削除を BOT_TURN_NOT_ALLOWED で断る',
        Object.values(byPayer).every(r => r.refused.every(c => c === 'BOT_TURN_NOT_ALLOWED')), JSON.stringify(byPayer));
      t.ok('ops B1-3: 組織の bot のターンの AI も、bot を使うだけの操作（bots.routing）・読む操作・チャンネルへの投稿は断らない',
        byPayer.owner.passed.every(c => c === null), JSON.stringify(byPayer.owner.passed));
      asked.length = 0;
      const personal = await codeOf(botNarrow(false), 'personal-bot', { id: 'settings.set', risk: 'write' }, { key: 'locale', value: 'en' });
      const personalBots = await codeOf(botNarrow(false), 'personal-bot', { id: 'bots.create', risk: 'write' });
      const readAsked = asked.length;
      await codeOf(botNarrow(false), 'org-bot', { id: 'sessions.get', risk: 'read' }, { sessionId: 'org-bot' });
      t.ok('ops B1-3: 個人のワークスペースの bot のターンは今までどおり（断らない）。対象でない操作では bot の会話かを調べない',
        personal === null && personalBots === null && readAsked === 2 && asked.length === 2, JSON.stringify({ personal, personalBots, asked }));
    }

    // (d1) B1-2: 組織のワークスペースの bot の設定・削除は、ホストのオーナーを含めて組織の owner・admin だけ（Plus の名簿）。
    // メンバーでも bot を使う操作と読み取りは通る。個人のワークスペースは見ない
    {
      t.ok('B1-2 isBotManageOp: bots の作成・更新・削除・承認モード・接続先・候補の設定は管理の操作。読み取り・起こす・候補を見るは違う。bots の外も違う',
        ['bots.create:write', 'bots.update:write', 'bots.delete:guarded', 'bots.setMode:human-only', 'bots.setAccount:human-only', 'bots.setRouting:human-only', 'bots.someNewWrite:write']
          .every(s => { const [id, risk] = s.split(':'); return isBotManageOp({ id, risk }); })
        && !['bots.list:read', 'bots.get:read', 'bots.routing:human-only', 'channels.create:write', 'settings.set:write']
          .some(s => { const [id, risk] = s.split(':'); return isBotManageOp({ id, risk }); }));
      const roles = { guest: 'guest', [MEMBER]: 'member', 'user-admin': 'admin', 'user-org-owner': 'owner' };
      const canManage = async (ws, uid, creating) => ws === TENANT && (['owner', 'admin'].includes(roles[uid]) || (creating && roles[uid] === 'member'));
      const fixedFor = (uid, extra = {}) => createFixedScopeNarrow({ workspaceId: TENANT, delegation, access: accessOf, nonOwner: true, actorUid: uid, canManageBots: canManage, locale: 'ja', ...extra });
      const refusalOf = async (fn) => { try { await fn(); return null; } catch (e) { return e.code ?? String(e); } };
      for (const id of ['bots.create', 'channels.create']) {
        const op = { id, risk: 'write' };
        const call = uid => refusalOf(() => fixedFor(uid)({ by: 'human', via: 'ui' }, {}, op));
        t.ok(id + ' は一般メンバーまで。ゲストと未確認の人は断る',
          await call(MEMBER) === null && await call('guest') === 'ORG_MEMBER_ONLY' && await call(null) === 'ORG_MEMBER_ONLY');
      }
      const update = { id: 'bots.update', risk: 'write' };
      t.ok('B1-2 画面: 組織の member の bot の更新・削除・承認モードの変更は ORG_ADMIN_ONLY',
        (await refusalOf(() => fixedFor(MEMBER)({ by: 'human', via: 'ui' }, { name: 'b' }, update))) === 'ORG_ADMIN_ONLY'
        && (await refusalOf(() => fixedFor(MEMBER)({ by: 'human', via: 'ui' }, { botId: 'x' }, { id: 'bots.delete', risk: 'guarded' }))) === 'ORG_ADMIN_ONLY'
        && (await refusalOf(() => fixedFor(MEMBER)({ by: 'human', via: 'ui' }, { botId: 'x', mode: 'm' }, { id: 'bots.setMode', risk: 'human-only' }))) === 'ORG_ADMIN_ONLY');
      t.ok('B1-2 画面: 組織の admin・owner は bot を更新できる',
        (await refusalOf(() => fixedFor('user-admin')({ by: 'human', via: 'ui' }, { name: 'b' }, update))) === null
        && (await refusalOf(() => fixedFor('user-org-owner')({ by: 'human', via: 'ui' }, { name: 'b' }, update))) === null);
      t.ok('B1-2 画面: member でも bot の一覧・候補を見るは通る',
        (await refusalOf(() => fixedFor(MEMBER)({ by: 'human', via: 'ui' }, {}, { id: 'bots.list', risk: 'read' }))) === null
        && (await refusalOf(() => fixedFor(MEMBER)({ by: 'human', via: 'ui' }, { botId: 'x' }, { id: 'bots.routing', risk: 'human-only' }))) === null);
      t.ok('B1-2 画面: uid が無い・名簿を引く口が無いメンバーは断る（安全側）',
        (await refusalOf(() => fixedFor(null)({ by: 'human', via: 'ui' }, { name: 'b' }, update))) === 'ORG_ADMIN_ONLY'
        && (await refusalOf(() => fixedFor('user-admin', { canManageBots: null })({ by: 'human', via: 'ui' }, { name: 'b' }, update))) === 'ORG_ADMIN_ONLY');
      const ownerFixed = (uid, workspaceId = TENANT) => createFixedScopeNarrow({ workspaceId, delegation, access: accessOf, nonOwner: false, actorUid: uid, canManageBots: canManage, locale: 'ja' });
      t.ok('B1-2 画面: ホストのオーナーも組織の役割で決める（組織の member なら ORG_ADMIN_ONLY、owner・admin なら通る、サインインしていなければ断る）',
        (await refusalOf(() => ownerFixed(MEMBER)({ by: 'human', via: 'ui' }, { name: 'b' }, update))) === 'ORG_ADMIN_ONLY'
        && (await refusalOf(() => ownerFixed('user-admin')({ by: 'human', via: 'ui' }, { botId: 'x' }, { id: 'bots.delete', risk: 'guarded' }))) === null
        && (await refusalOf(() => ownerFixed('user-org-owner')({ by: 'human', via: 'ui' }, { name: 'b' }, update))) === null
        && (await refusalOf(() => ownerFixed(null)({ by: 'human', via: 'ui' }, { name: 'b' }, update))) === 'ORG_ADMIN_ONLY');
      let personalAsked = 0;
      const personalFixed = createFixedScopeNarrow({ workspaceId: null, delegation, access: accessOf, actorUid: MEMBER, locale: 'ja',
        canManageBots: async () => { personalAsked += 1; return false; } });
      t.ok('B1-2 画面: 個人のワークスペースの bot は名簿を見ない（今までどおり更新できる）',
        (await refusalOf(() => personalFixed({ by: 'human', via: 'ui' }, { name: 'b' }, update))) === null && personalAsked === 0, String(personalAsked));
      const starters = { 'in-member': MEMBER, 'in-admin': 'user-admin' };
      // 本物（core/server.mjs の opsActorCanManageBots）と同じ形: メンバーのターンは始めた人、ほか（持ち主のターン）はホストのオーナーの役割
      const aiNarrow = (extra = {}, hostRole = 'owner') => createOpsNarrow({
        workspaceOfActor: async () => TENANT, access: async () => () => true, sessionsFor: () => ({}), appFor: () => ({}),
        isNonOwner: async a => Object.hasOwn(starters, a.sessionId) || a.sessionId === 'in-unknown',
        canManageBots: async (a, ws) => {
          if (Object.hasOwn(starters, a.sessionId)) return canManage(ws, starters[a.sessionId]);
          if (a.sessionId === 'in-unknown') return false;
          return ws === TENANT && ['owner', 'admin'].includes(hostRole);
        }, locale: 'ja', ...extra,
      });
      t.ok('B1-2 AI: member が始めたターンの AI の bots.update は ORG_ADMIN_ONLY、始めた人が分からないターンも断る',
        (await refusalOf(() => aiNarrow()({ by: 'agent', sessionId: 'in-member' }, { name: 'b' }, update))) === 'ORG_ADMIN_ONLY'
        && (await refusalOf(() => aiNarrow()({ by: 'agent', sessionId: 'in-unknown' }, { name: 'b' }, update))) === 'ORG_ADMIN_ONLY');
      t.ok('B1-2 AI: admin が始めたターンの AI・持ち主のターンの AI は通る。member のターンでも bots.list は通る',
        (await refusalOf(() => aiNarrow()({ by: 'agent', sessionId: 'in-admin' }, { name: 'b' }, update))) === null
        && (await refusalOf(() => aiNarrow()({ by: 'agent', sessionId: 'owner-s' }, { name: 'b' }, update))) === null
        && (await refusalOf(() => aiNarrow()({ by: 'agent', sessionId: 'in-member' }, {}, { id: 'bots.list', risk: 'read' }))) === null);
      t.ok('B1-2 AI: 名簿を引く口を渡さなければ、組織のワークスペースの bot の更新は誰のターンでも断る（安全側）',
        (await refusalOf(() => aiNarrow({ canManageBots: null })({ by: 'agent', sessionId: 'in-admin' }, { name: 'b' }, update))) === 'ORG_ADMIN_ONLY'
        && (await refusalOf(() => aiNarrow({ canManageBots: null })({ by: 'agent', sessionId: 'owner-s' }, { name: 'b' }, update))) === 'ORG_ADMIN_ONLY');
      t.ok('B1-2 AI: 持ち主のターンの AI・CLI も、ホストのオーナーが組織の member なら ORG_ADMIN_ONLY',
        (await refusalOf(() => aiNarrow({}, 'member')({ by: 'agent', sessionId: 'owner-s' }, { name: 'b' }, update))) === 'ORG_ADMIN_ONLY'
        && (await refusalOf(() => aiNarrow({}, 'member')({ by: 'cli' }, { botId: 'x' }, { id: 'bots.update', risk: 'write' }))) === 'ORG_ADMIN_ONLY'
        && (await refusalOf(() => aiNarrow({}, 'admin')({ by: 'cli' }, { botId: 'x' }, { id: 'bots.update', risk: 'write' }))) === null);
      let personalAiAsked = 0;
      const personalAi = aiNarrow({ workspaceOfActor: async () => null, canManageBots: async () => { personalAiAsked += 1; return false; } });
      t.ok('B1-2 AI: 個人のワークスペースの AI の bot の更新は名簿を見ない',
        (await refusalOf(() => personalAi({ by: 'agent', sessionId: 'owner-s' }, { name: 'b' }, update))) === null && personalAiAsked === 0, String(personalAiAsked));
      let nonOwnerAsked = 0;
      const counting = aiNarrow({ isNonOwner: async () => { nonOwnerAsked += 1; return true; } });
      await counting({ by: 'agent', sessionId: 'in-member' }, {}, { id: 'sessions.get', risk: 'read' });
      t.ok('B1-2 AI: 読む操作では、メンバーのターンかを確かめに行かない', nonOwnerAsked === 0, String(nonOwnerAsked));
      const refusalMessage = async (fn) => { try { await fn(); return ''; } catch (e) { return String(e.message ?? ''); } };
      const jaMessage = await refusalMessage(() => fixedFor(MEMBER)({ by: 'human', via: 'ui' }, { name: 'b' }, update));
      const enMessage = await refusalMessage(() => fixedFor(MEMBER, { locale: 'en' })({ by: 'human', via: 'ui' }, { name: 'b' }, update));
      t.ok('B1-2 ORG_ADMIN_ONLY の文は日本語と英語の両方にある（{{id}} を埋める）',
        jaMessage.includes('bots.update') && jaMessage.includes('管理者') && enMessage.includes('bots.update') && enMessage.includes('admins'),
        JSON.stringify({ jaMessage, enMessage }));
    }

    // (d1b) B1-2: 組織の役割の引き当て（core/plus/org-roles.mjs）。名簿を覚え、読めなければ null（断る側）
    {
      let clock = 1_000;
      const calls = [];
      let body = { members: [{ uid: MEMBER, role: 'member' }, { uid: 'user-admin', role: 'admin' }, { uid: 'user-org-owner', role: 'owner' }] };
      let fail = null;
      const orgRoles = createOrgRoles({ now: () => clock, readRoster: orgRosterReader({}, async (method, p) => {
        calls.push(`${method} ${p}`);
        if (fail) throw fail;
        return body;
      }) });
      t.ok('B1-2 名簿: owner・admin は bot を管理でき、member・名簿に居ない人はできない',
        await orgRoles.canManageBots(TENANT, 'user-admin') && await orgRoles.canManageBots(TENANT, 'user-org-owner')
        && !(await orgRoles.canManageBots(TENANT, MEMBER)) && !(await orgRoles.canManageBots(TENANT, 'user-stranger')));
      t.ok('B1-2 名簿: 1 分のあいだは 1 回だけ読む（GET /v1/tenants/{id}/directory）',
        calls.length === 1 && calls[0] === `GET /v1/tenants/${TENANT}/directory`, JSON.stringify(calls));
      body = { members: [{ uid: MEMBER, role: 'admin' }] };
      clock += ORG_ROLE_TTL_MS + 1;
      t.ok('B1-2 名簿: 1 分を過ぎたら読み直し、役割の変更が効く', await orgRoles.canManageBots(TENANT, MEMBER) && calls.length === 2);
      fail = Object.assign(new Error('offline'), { status: 503 });
      clock += ORG_ROLE_TTL_MS + 1;
      t.ok('B1-2 名簿: 読めなければ役割は null（admin だった人も断る側）', (await orgRoles.roleOf(TENANT, MEMBER)) === null);
      fail = null;
      t.ok('B1-2 名簿: 読めなかった結果は覚えず、次で読み直す', (await orgRoles.roleOf(TENANT, MEMBER)) === 'admin' && calls.length === 4, String(calls.length));
      const before = calls.length;
      orgRoles.clear();
      const [a, b] = await Promise.all([orgRoles.roleOf(TENANT, MEMBER), orgRoles.roleOf(TENANT, MEMBER)]);
      t.ok('B1-2 名簿: 捨てた後の同時の引き当ては 1 回の読みを分け合う', a === 'admin' && b === 'admin' && calls.length === before + 1, String(calls.length - before));
      t.ok('B1-2 名簿: 組織の id・uid の形が違えば読まずに null',
        (await orgRoles.roleOf('../x', MEMBER)) === null && (await orgRoles.roleOf(TENANT, '')) === null && (await orgRoles.roleOf(null, MEMBER)) === null
        && calls.length === before + 1);
    }

    // (d1c) 組織のクラウドのホストの名簿: 人のサインインではなく、ホストの資格情報で POST /v1/cloud-runtime/directory を読む
    {
      const CLOUD_TENANT = '11111111-2222-4333-8444-555555555555';
      const runtime = { tenantId: CLOUD_TENANT, cloudHostId: '66666666-7777-4888-8999-aaaaaaaaaaaa', generation: 3, token: 'runtime-token-gen3' };
      const calls = [];
      let reply = { tenantId: CLOUD_TENANT, members: [{ uid: 'user-admin', role: 'admin' }, { uid: MEMBER, role: 'member' }] };
      const orgRoles = createOrgRoles({ readRoster: orgRosterReader(runtime, async (method, p, opts) => {
        calls.push({ method, p, opts });
        if (reply instanceof Error) throw reply;
        return reply;
      }) });
      t.ok('クラウドの名簿: ホストの資格情報（Bearer）と { tenantId, cloudHostId, generation } で読み、人のサインインを付けない',
        await orgRoles.canManageBots(CLOUD_TENANT, 'user-admin') && !(await orgRoles.canManageBots(CLOUD_TENANT, MEMBER))
        && calls.length === 1 && calls[0].method === 'POST' && calls[0].p === '/v1/cloud-runtime/directory'
        && calls[0].opts.auth === false && calls[0].opts.headers.authorization === 'Bearer runtime-token-gen3'
        && JSON.stringify(calls[0].opts.body) === JSON.stringify({ tenantId: CLOUD_TENANT, cloudHostId: runtime.cloudHostId, generation: 3 }),
        JSON.stringify(calls));
      t.ok('クラウドの名簿: ほかの組織は Plus を呼ばずに null',
        (await orgRoles.roleOf(TENANT, 'user-admin')) === null && calls.length === 1, String(calls.length));
      orgRoles.clear();
      reply = Object.assign(new Error('unauthorized'), { status: 401 });
      t.ok('クラウドの名簿: 401（失効・世代違い）は null', (await orgRoles.roleOf(CLOUD_TENANT, 'user-admin')) === null && calls.length === 2);
      // 世代が替わったら、次の読みから新しい資格情報で呼ぶ（401 の結果は覚えていない）
      Object.assign(runtime, { generation: 4, token: 'runtime-token-gen4' });
      reply = { tenantId: CLOUD_TENANT, members: [{ uid: 'user-admin', role: 'owner' }] };
      t.ok('クラウドの名簿: 401 は覚えず、世代が替わった後は新しい資格情報で読み直す',
        (await orgRoles.roleOf(CLOUD_TENANT, 'user-admin')) === 'owner' && calls.length === 3
        && calls[2].opts.headers.authorization === 'Bearer runtime-token-gen4' && calls[2].opts.body.generation === 4,
        JSON.stringify(calls.at(-1)));
      orgRoles.clear();
      reply = Object.assign(new Error('forbidden'), { status: 403 });
      t.ok('クラウドの名簿: 403 も null で覚えない', (await orgRoles.roleOf(CLOUD_TENANT, 'user-admin')) === null
        && (await orgRoles.roleOf(CLOUD_TENANT, 'user-admin')) === null && calls.length === 5);
      orgRoles.clear();
      reply = { tenantId: TENANT, members: [{ uid: 'user-admin', role: 'owner' }] };
      t.ok('クラウドの名簿: 返った名簿がほかの組織のものなら使わない', (await orgRoles.roleOf(CLOUD_TENANT, 'user-admin')) === null);
    }

    // (d2) 持ち物の関所（U-1-14 と混ぜた形）: メンバーの画面の一覧は選んでいる所だけ・オーナーは自分の PC の持ち物を断らない
    {
      const bots = [{ id: 'b-mem', workspaceId: browserWorkspaceKey(member) }, { id: 'b-other', workspaceId: 'ws-other' }, { id: 'b-mine', workspaceId: null }];
      const belongings = {
        bot: async id => bots.find(b => b.id === id) ?? null, bots: async () => bots,
        channel: async () => null, routine: async () => null, routineWorkspace: async () => null,
      };
      const scopeOf = async (scope, nonOwner) => (await createFixedScopeNarrow({
        workspaceId: browserWorkspaceKey(scope), delegation, access: accessOf, belongings, nonOwner, locale: 'ja',
      })({ by: 'human', via: 'ui' }, {}, op))?.workspaceScope;
      const m = await scopeOf(member, true);
      const o = await scopeOf(member, false);
      t.ok('持ち物の関所: メンバーの画面は enforce され、bot の一覧が選んでいるワークスペースの所だけになる',
        m?.enforce === true && (await m.botIds()).join() === 'b-mem', JSON.stringify(await m?.botIds()));
      t.ok('持ち物の関所: オーナーの画面は enforce されない（自分の PC の持ち物を断らない）。一覧は選んでいる所の bot',
        o?.enforce === false && (await o.botIds()).join() === 'b-mem');
      // 会話もチャンネルも指さない通知の行（持ち主の端末の話）: オーナーの画面にはどこでも、メンバーの画面には個人の所の分だけ
      const hostRow = { target: {} };
      t.ok('通知の行（host の行）: オーナーの画面には見え、共有ホストのメンバーの画面には見えない',
        (await o.notificationVisible(hostRow)) === true && (await m.notificationVisible(hostRow)) === false);
      // 通知の件数（ホスト全体の数）は、メンバーの接続へはその人宛ての数にして送る（第 2 段 B1-5）
      const counts = { type: 'notificationsChanged', unread: 3, waiting: 2 };
      const perUid = { mem: { unread: 1, waiting: 0 } };
      const countsFor = (uid) => perUid[uid] ?? { unread: 0, waiting: 0 };
      const toMember = eventForScope(counts, { owner: false, uid: 'mem' }, { countsFor });
      t.ok('通知の件数: メンバーの接続へはその人宛ての数（ホスト全体の 3・2 ではない）',
        toMember.unread === 1 && toMember.waiting === 0 && toMember.type === 'notificationsChanged');
      const zero = (e) => e.unread === 0 && e.waiting === 0 && e.type === 'notificationsChanged';
      t.ok('通知の件数: 数え方が無い・uid が無い・数えるのが投げるときは 0（欄は残す）',
        zero(eventForScope(counts, { owner: false, uid: 'mem' })) && zero(eventForScope(counts, { owner: false }, { countsFor }))
        && zero(eventForScope(counts, { owner: false, uid: 'mem' }, { countsFor: () => { throw new Error('db'); } })));
      t.ok('通知の件数: オーナー・印の無い接続・ほかの知らせはそのまま',
        eventForScope(counts, { owner: true }, { countsFor }) === counts && eventForScope(counts, {}) === counts && eventForScope(counts, undefined) === counts
        && eventForScope({ type: 'sessionsChanged' }, { owner: false }).type === 'sessionsChanged');
      const rowsStatus = { type: 'remoteStatus', status: { rowsNotice: { destinations: ['relay', UID] } } };
      const memberRowsStatus = eventForScope(rowsStatus, { owner: false, uid: 'mem' });
      t.ok('一覧の行の案内の行き先は、メンバーの remoteStatus イベントへ届かない（オーナーはそのまま）',
        memberRowsStatus.status.rowsNotice.destinations.length === 0 && eventForScope(rowsStatus, { owner: true }) === rowsStatus);
    }

    // (e) HTTP の資源: 会話の範囲で出せるのは会話に結んだ口だけ（/file-preview・/computer-shot などは出さない）
    t.ok('HTTP: 会話の範囲では /present-body・/tool-input・/compaction-summary・/local-file だけ会話の資源（関所は sessionId を確かめる）',
      ['/present-body', '/tool-input', '/compaction-summary', '/local-file'].every(p => browserHttpResource(p, 'conversation') === 'conversation'));
    t.ok('HTTP: 会話の範囲では /file-preview・/computer-shot と、知らない口は出さない（null）',
      browserHttpResource('/file-preview', 'conversation') === null && browserHttpResource('/computer-shot/' + 'a'.repeat(32) + '.jpg', 'conversation') === null
      && browserHttpResource('/api/anything', 'conversation') === null);
    t.ok('HTTP: オーナーの remote だけが /file-preview を出せる', browserHttpResource('/file-preview', 'remote') === 'conversation');
  }

  // ジョブと送信待ちには、開始した人を記録する。
  {

    // B1-3: シェルのジョブの終わりで起きるターンは、ジョブを始めたターンの払い手（間に別の人のターンがあっても変わらない）
    {
      const jobs = createJobActors();
      const memberA = { uid: MEMBER, workspace: TENANT.toUpperCase() };
      jobs.remember('s1', 'job-a', memberA);            // メンバー A のターンで始めたジョブ
      jobs.remember('s1', 'job-o', null);               // オーナーのターンで始めたジョブ
      jobs.remember('s1', 'job-b', { uid: 'user-3', workspace: TENANT });   // 間に入った別の人のターンで始めたジョブ
      const a = jobs.take('s1', 'job-a');
      t.ok('B1-3 ジョブの actor: 間に別の人のターンがあっても、ジョブの終わりの払い手は始めた A（ワークスペースは小文字にそろう）',
        a?.uid === MEMBER && a?.workspace === TENANT.toLowerCase(), JSON.stringify(a));
      t.ok('B1-3 ジョブの actor: 一度取ったら消える（2 回目は控え無し = undefined）。知らないジョブ・別の会話も undefined',
        jobs.take('s1', 'job-a') === undefined && jobs.take('s1', 'job-x') === undefined && jobs.take('s2', 'job-b') === undefined);
      t.ok('B1-3 ジョブの actor: オーナーのターンで始めたジョブは null（オーナーが払う。最後にターンを始めた人へは落とさない）',
        jobs.take('s1', 'job-o') === null && jobs.take('s1', 'job-b')?.uid === 'user-3' && jobs.size === 0);
    }

    // outbox の retryPaused / accept(resumePaused) / action(retry) が actorUid・actorWorkspace を再開した人に合わせる
    const memStore = new Map([['s1', { outbox: [] }]]);
    const started = [];
    const queue = createMessageQueue({
      store: {
        get: async id => memStore.get(id) ?? { outbox: [] },
        getAll: async () => Object.fromEntries(memStore),
        setSessionData: async (id, key, val) => { const cur = memStore.get(id) ?? {}; cur[key] = val; memStore.set(id, cur); },
      },
      active: async () => ({ blocked: true }),
      start: async (args, onStarted) => { started.push(args); await onStarted(); return 'ok'; },
      changed: () => {},
      delivered: async () => {},
    });
    await queue.accept('s1', 'm-mem-1234', { prompt: 'hi', actorUid: MEMBER, actorWorkspace: TENANT });
    await queue.pause('s1');
    await queue.retryPaused('s1', { failed: true, actor: null });
    const afterOwnerResume = (await queue.list('s1')).find(m => m.id === 'm-mem-1234');
    t.ok('outbox retryPaused: オーナーが再開すると、保留だったメンバーの項目から actorUid を外す',
      afterOwnerResume?.args?.actorUid === undefined && afterOwnerResume?.args?.actorWorkspace === undefined, JSON.stringify(afterOwnerResume?.args));
    await queue.pause('s1');
    await queue.retryPaused('s1', { failed: true, actor: { actorUid: MEMBER, actorWorkspace: TENANT } });
    const afterMemResume = (await queue.list('s1')).find(m => m.id === 'm-mem-1234');
    t.ok('outbox retryPaused: メンバーが再開すると、保留の項目にメンバーの actorUid を付ける',
      afterMemResume?.args?.actorUid === MEMBER && afterMemResume?.args?.actorWorkspace === TENANT, JSON.stringify(afterMemResume?.args));
    await queue.pause('s1');
    await queue.action('s1', 'm-mem-1234', 'retry', { actor: null });
    const afterOwnerAction = (await queue.list('s1')).find(m => m.id === 'm-mem-1234');
    t.ok('outbox action(retry): オーナーの再送は actorUid を外す', afterOwnerAction?.args?.actorUid === undefined);
    await queue.pause('s1');
    await queue.accept('s1', 'm-mem-5678', { prompt: 'new', actorUid: MEMBER, actorWorkspace: TENANT }, { resumePaused: true });
    const afterMemAccept = (await queue.list('s1')).find(m => m.id === 'm-mem-1234');
    t.ok('outbox accept(resumePaused): メンバーの新規送信で保留を戻すときはメンバーの actorUid を付ける',
      afterMemAccept?.args?.actorUid === MEMBER && afterMemAccept?.args?.actorWorkspace === TENANT);
    await queue.accept('s1', 'm-own-9999', { prompt: 'owner-q' });
    await queue.pauseMatching(item => item.args?.actorWorkspace === TENANT);
    const afterPauseMatch = await queue.list('s1');
    const pausedMem = afterPauseMatch.find(m => m.id === 'm-mem-5678');
    const keptOwn = afterPauseMatch.find(m => m.id === 'm-own-9999');
    t.ok('outbox pauseMatching: 外されたワークスペースのメンバー項目だけ actorUid を保ったまま paused にし、オーナー項目は queued のまま',
      pausedMem?.status === 'paused' && pausedMem?.args?.actorUid === MEMBER && keptOwn?.status === 'queued',
      JSON.stringify({ pausedMem, keptOwn }));
    await queue.accept('s1', 'm-own-after-remove', { prompt: 'owner-after-remove' }, { resumePaused: true });
    await queue.retryPaused('s1', { failed: true, actor: null });
    await queue.accept('s1', 'm-other-after-remove', { prompt: 'other-after-remove', actorUid: 'user-3', actorWorkspace: TENANT }, { resumePaused: true });
    const heldAfterOthers = (await queue.list('s1')).find(m => m.id === 'm-mem-5678');
    t.ok('outbox hostRemoved 保留: 持ち主・別メンバーの送信や持ち主の再開では actorUid を書き換えず paused のまま',
      heldAfterOthers?.status === 'paused' && heldAfterOthers?.held === 'hostRemoved' && heldAfterOthers?.args?.actorUid === MEMBER,
      JSON.stringify(heldAfterOthers));
    await queue.accept('s1', 'm-same-after-reshare', { prompt: 'same-after-reshare', actorUid: MEMBER, actorWorkspace: TENANT }, { resumePaused: true });
    const releasedSame = (await queue.list('s1')).find(m => m.id === 'm-mem-5678');
    t.ok('outbox hostRemoved 保留: 再共有後に同じ始めた人が送れば queued に戻し、印を外す',
      releasedSame?.status === 'queued' && releasedSame?.held === undefined && releasedSame?.args?.actorUid === MEMBER,
      JSON.stringify(releasedSame));

    {
      // B1-3: 送信待ちの項目は積んだ時点の証の札を持ち、戻すときは戻した人の今の札に結び直す
      const R1 = 'ap_AAAAAAAAAAAAAAAAAAAAAA';
      const R2 = 'ap_BBBBBBBBBBBBBBBBBBBBBB';
      const mem = new Map([['p', { outbox: [] }]]);
      const q = createMessageQueue({
        store: {
          get: async id => mem.get(id) ?? { outbox: [] },
          getAll: async () => Object.fromEntries(mem),
          setSessionData: async (id, key, val) => { const cur = mem.get(id) ?? {}; cur[key] = val; mem.set(id, cur); },
        },
        active: async () => ({ blocked: true }),
        start: async (args, onStarted) => { await onStarted(); return 'ok'; },
        changed: () => {},
        delivered: async () => {},
      });
      const item = async () => (await q.list('p')).find(m => m.id === 'm-ref-0001');
      await q.accept('p', 'm-ref-0001', { prompt: 'hi', actorUid: MEMBER, actorWorkspace: TENANT, actorProofRef: R1 });
      let dup = null;
      try { await q.accept('p', 'm-ref-0001', { prompt: 'hi', actorUid: MEMBER, actorWorkspace: TENANT, actorProofRef: R2 }); } catch (e) { dup = e; }
      t.ok('outbox: 積んだ項目は札を持つ。つなぎ直して札が変わった同じ送り直しは idConflict にせず、積んだ時点の札のまま',
        dup === null && (await item())?.args?.actorProofRef === R1, String(dup?.message));
      let conflict = null;
      try { await q.accept('p', 'm-ref-0001', { prompt: 'changed', actorUid: MEMBER, actorWorkspace: TENANT, actorProofRef: R1 }); } catch (e) { conflict = e; }
      t.ok('outbox: 中身の違う同じ messageId は今までどおり idConflict', conflict !== null);
      await q.pause('p');
      await q.retryPaused('p', { failed: true, actor: { actorUid: MEMBER, actorWorkspace: TENANT, actorProofRef: R2 } });
      t.ok('outbox retryPaused: メンバーが戻すと、戻した時点の札に結び直す', (await item())?.args?.actorProofRef === R2, JSON.stringify((await item())?.args));
      await q.pause('p');
      await q.retryPaused('p', { failed: true, actor: { actorUid: MEMBER, actorWorkspace: TENANT } });
      const noRef = await item();
      t.ok('outbox retryPaused: 札の無い接続から戻すと、古い札を残さず外す（券が取れず止まる）',
        noRef?.args?.actorUid === MEMBER && !('actorProofRef' in (noRef?.args ?? {})), JSON.stringify(noRef?.args));
      await q.pause('p');
      await q.accept('p', 'm-ref-0002', { prompt: 'next', actorUid: MEMBER, actorWorkspace: TENANT, actorProofRef: R1 }, { resumePaused: true });
      t.ok('outbox accept(resumePaused): メンバーの新しい送信で戻すときは、その送信の札に結び直す', (await item())?.args?.actorProofRef === R1);
      await q.pause('p');
      await q.retryPaused('p', { failed: true, actor: null });
      const owner = await item();
      t.ok('outbox retryPaused: オーナーが戻すと、使った人と札の両方を外す',
        owner?.args?.actorUid === undefined && !('actorProofRef' in (owner?.args ?? {})), JSON.stringify(owner?.args));
    }

    // ターンを始める側が「外された（共有中と確かめられない）」と返した項目・再起動で保留にした項目も、始めた人のものとして保つ
    const store2 = new Map([['s2', { outbox: [] }]]);
    let outcome = 'hostRemoved';
    const queue2 = createMessageQueue({
      store: {
        get: async id => store2.get(id) ?? { outbox: [] },
        getAll: async () => Object.fromEntries(store2),
        setSessionData: async (id, key, val) => { const cur = store2.get(id) ?? {}; cur[key] = val; store2.set(id, cur); },
      },
      active: async () => null,
      start: async () => outcome,
      changed: () => {},
      delivered: async () => {},
    });
    const settle = async (id, messageId, want) => {
      for (let i = 0; i < 200; i++) {
        const item = (await queue2.list(id)).find(m => m.id === messageId);
        if (item?.status === want) return item;
        await new Promise(r => setImmediate(r));
      }
      return (await queue2.list(id)).find(m => m.id === messageId);
    };
    await queue2.accept('s2', 'm-sched-0001', { prompt: 'scheduled', actorUid: MEMBER, actorWorkspace: TENANT });
    const refusedItem = await settle('s2', 'm-sched-0001', 'paused');
    t.ok('outbox: 始める側が hostRemoved を返したメンバーの項目は、印を付けて保留にし、actorUid を保つ',
      refusedItem?.status === 'paused' && refusedItem?.held === 'hostRemoved' && refusedItem?.args?.actorUid === MEMBER, JSON.stringify(refusedItem));
    outcome = 'ok';
    await queue2.accept('s2', 'm-owner-0002', { prompt: 'owner' }, { resumePaused: true });
    const stillHeld = (await queue2.list('s2')).find(m => m.id === 'm-sched-0001');
    t.ok('outbox: 持ち主が同じ会話へ送っても、その保留のメンバーの項目は持ち主の項目にならない（actorUid を保ったまま paused）',
      stillHeld?.status === 'paused' && stillHeld?.held === 'hostRemoved' && stillHeld?.args?.actorUid === MEMBER, JSON.stringify(stillHeld));
    store2.set('s3', { outbox: [
      { id: 'm-rec-member', args: { prompt: 'm', actorUid: MEMBER, actorWorkspace: TENANT }, at: new Date().toISOString(), status: 'queued' },
      { id: 'm-rec-owner', args: { prompt: 'o' }, at: new Date().toISOString(), status: 'queued' },
    ] });
    await queue2.recover();
    const rec = (await queue2.list('s3'));
    const recMem = rec.find(m => m.id === 'm-rec-member');
    const recOwn = rec.find(m => m.id === 'm-rec-owner');
    t.ok('outbox recover: 再起動で保留にしたメンバーの項目にも印を付け（持ち主の項目は付けない）',
      recMem?.status === 'paused' && recMem?.held === 'hostRemoved' && recOwn?.status === 'paused' && recOwn?.held === undefined, JSON.stringify({ recMem, recOwn }));
    const released = await queue2.retryPaused('s3', { failed: true, actor: null });
    t.ok('outbox recover: 再起動で保留にしたメンバーの項目は、持ち主のまとめ再開では戻らない（持ち主の項目だけ戻る）',
      released.join() === 'm-rec-owner', JSON.stringify(released));

    // 設定付き（worktreePending など）の項目: prepare（worktree の切り出し）の前に、メンバーのワークスペースが共有中か確かめる
    const gated = async ({ sharedNow, prepareFails = false }) => {
      const data = new Map([['g', { outbox: [] }]]);
      const calls = { prepare: 0, start: [] };
      const q = createMessageQueue({
        store: {
          get: async id => data.get(id) ?? { outbox: [] },
          getAll: async () => Object.fromEntries(data),
          setSessionData: async (id, key, val) => { const cur = data.get(id) ?? {}; cur[key] = val; data.set(id, cur); },
        },
        active: async () => null,
        prepare: async (_id, item) => { calls.prepare++; if (prepareFails) throw new Error('worktree failed'); return item.args; },
        shared: async (_id, item) => sharedNow(item),
        start: async (args) => { calls.start.push(args.messageId); return 'ok'; },
        changed: () => {}, delivered: async () => {},
      });
      const wait = async (pred) => {
        for (let i = 0; i < 300; i++) {
          const items = await q.list('g');
          if (pred(items)) return items;
          await new Promise(r => setImmediate(r));
        }
        return q.list('g');
      };
      return { q, calls, wait };
    };
    const settings = { cwd: '/x', worktreePending: true };
    {
      const { q, calls, wait } = await gated({ sharedNow: () => false });
      await q.accept('g', 'm-gate-member', { prompt: 'm', settings, actorUid: MEMBER, actorWorkspace: TENANT });
      const [it] = await wait(items => items[0]?.status === 'paused');
      t.ok('outbox 共有の確認: 共有中と確かめられないメンバーの設定付き項目は、prepare へ進まず hostRemoved で保留にし、actorUid を保つ',
        it?.status === 'paused' && it?.held === 'hostRemoved' && it?.args?.actorUid === MEMBER && calls.prepare === 0 && calls.start.length === 0, JSON.stringify({ it, calls }));
      const back = await q.retryPaused('g', { failed: true, actor: null });
      t.ok('outbox 共有の確認: その保留は持ち主の「再開」で戻らない', back.length === 0, JSON.stringify(back));
    }
    {
      const { q, calls, wait } = await gated({ sharedNow: () => true, prepareFails: true });
      await q.accept('g', 'm-prep-member', { prompt: 'm', settings, actorUid: MEMBER, actorWorkspace: TENANT });
      const [it] = await wait(items => items[0]?.status === 'failed');
      t.ok('outbox prepare が失敗したメンバーの項目: failed になっても held を付け、actorUid・actorWorkspace を保つ',
        it?.status === 'failed' && it?.held === 'hostRemoved' && it?.args?.actorUid === MEMBER && it?.args?.actorWorkspace === TENANT && calls.prepare === 1, JSON.stringify({ it, calls }));
      const back = await q.retryPaused('g', { failed: true, actor: null });
      const after = (await q.list('g'))[0];
      t.ok('outbox prepare が失敗したメンバーの項目: 持ち主の「再開」で持ち主の項目にならない（actor が残り、failed のまま）',
        back.length === 0 && after?.status === 'failed' && after?.args?.actorUid === MEMBER, JSON.stringify({ back, after }));
      const own = await q.retryPaused('g', { failed: true, actor: { actorUid: MEMBER, actorWorkspace: TENANT } });
      t.ok('outbox prepare が失敗したメンバーの項目: 同じ始めた人の再開では戻る', own.join() === 'm-prep-member', JSON.stringify(own));
    }
    {
      const { q, calls, wait } = await gated({ sharedNow: item => !item.args.actorUid });
      await q.accept('g', 'm-order-member', { prompt: 'm', actorUid: MEMBER, actorWorkspace: TENANT });
      await wait(items => items[0]?.status === 'paused');
      await q.accept('g', 'm-order-owner', { prompt: 'o' });
      const items = await wait(items => items.find(m => m.id === 'm-order-owner')?.waiting);
      const owner = items.find(m => m.id === 'm-order-owner');
      // 今の動き（直さない）: 先頭の hostRemoved の保留が、後ろの持ち主の新しい送信を順序待ちで止める。画面の導線は共有ホストを ON にする前に決める
      t.ok('outbox 順序待ち: 先頭に hostRemoved のメンバーの項目があると、後ろの持ち主の新しい送信は waiting.reason = order で止まり、始まらない',
        items[0]?.held === 'hostRemoved' && owner?.status === 'queued' && owner?.waiting?.reason === 'order' && calls.start.length === 0, JSON.stringify({ items, calls }));
    }
  }

  // ---- 6) 外されたとき: 非オーナーが始めた動いているターンだけを止める（台帳の部品）
  {
    const ledger = createSharedTurnLedger();
    const running = new Set(['m-1', 'm-2', 'o-1', 'x-1']);
    const aborted = [];
    const abort = async o => { aborted.push(o); running.delete(o.sessionId); };
    ledger.start('m-1', { uid: MEMBER, workspace: TENANT });              // メンバーが TENANT で始めた（動いている）
    ledger.start('m-2', { uid: MEMBER, workspace: TENANT.toUpperCase() }); // 鍵は小文字にそろえる
    ledger.start('m-3', { uid: MEMBER, workspace: TENANT });              // メンバーが始めたが、もう動いていない
    ledger.start('x-1', { uid: MEMBER, workspace: OTHER_TENANT });        // 別のワークスペースで始めた
    ledger.start('o-1', { uid: MEMBER, workspace: TENANT });              // メンバーのターンのあと…
    ledger.start('o-1', null);                                            // …オーナーのターンが始まった（記録を消す）
    t.ok('台帳: オーナーのターンは記録を消す・メンバーのターンは uid と workspace を持つ',
      ledger.size() === 4 && ledger.get('m-1')?.uid === MEMBER && ledger.get('m-2')?.workspace === TENANT && ledger.get('o-1') === null);
    const stopped = await stopRemovedSharedTurns({ ledger, removed: [TENANT], running: id => running.has(id), abort });
    t.ok('外されたワークスペースのメンバーの動いているターンだけを止める（中断の理由は hostRemoved）',
      stopped.sort().join() === 'm-1,m-2' && aborted.every(a => a.reason === HOST_REMOVED_REASON) && aborted.length === 2, JSON.stringify({ stopped, aborted }));
    t.ok('オーナーのターン（o-1）・別のワークスペースのターン（x-1）は止めない', running.has('o-1') && running.has('x-1') && !aborted.some(a => ['o-1', 'x-1'].includes(a.sessionId)));
    t.ok('止めた分と止めなくてよい分の記録は消える・別のワークスペースの記録は残る', ledger.size() === 1);
    const again = await stopRemovedSharedTurns({ ledger, removed: [TENANT], running: id => running.has(id), abort });
    t.ok('同じ外れを重ねて受けても二重に止めない', again.length === 0 && aborted.length === 2);
    ledger.clear('x-1');
    t.ok('ターンの終わり（clear）で記録が消える', ledger.size() === 0);
    t.ok('台帳は空の id・型の違う id・欠けた starter を無視する', (() => {
      ledger.start('', { uid: MEMBER, workspace: TENANT });
      ledger.start(undefined, { uid: MEMBER, workspace: TENANT });
      ledger.start('m-bad', { uid: '', workspace: TENANT });
      return ledger.size() === 0;
    })());
    const ja = JSON.parse(await fs.readFile(new URL('../../web/locales/ja/ui.json', import.meta.url), 'utf8'));
    t.ok('中断の理由 hostRemoved は画面の理由の一覧に在り、会話の末尾に「ホストが外されたため止まりました」が残る',
      UI_INTERRUPT_REASONS.includes(HOST_REMOVED_REASON) && ja.interrupt?.line?.[HOST_REMOVED_REASON] === 'ホストが外されたため止まりました'
      && typeof ja.interrupt?.label?.[HOST_REMOVED_REASON] === 'string');
    t.ok('B1(a): 組織への共有 ON の確認文言に「組織の仕事専用で、個人のファイルや認証情報が入っていない PC だけを共有してください」がある',
      String(ja.settings?.remote?.workspaces?.shareConfirmBody ?? '').includes('組織の仕事専用で、個人のファイルや認証情報が入っていない PC だけを共有してください'));
    t.ok('台帳: 外されたワークスペースを覚え、再共有（syncShared）で解除する', (() => {
      const l = createSharedTurnLedger();
      l.syncShared([TENANT]);
      const s1 = l.isShared(TENANT) && !l.isRemoved(TENANT);
      l.markRemoved([TENANT]);
      const s2 = !l.isShared(TENANT) && l.isRemoved(TENANT);
      l.syncShared([TENANT]);
      const s3 = l.isShared(TENANT) && !l.isRemoved(TENANT);
      return s1 && s2 && s3;
    })());
  }

  // ---- 6b) 見直しの時計: 動く会話がある間だけ見る・外れた接続の切れ目に 1 回見る
  {
    const ledger = createSharedTurnLedger();
    let now = 1000;
    let calls = 0;
    let queued = false;
    const gap = 50;
    const recheck = createSharedRecheck({ ledger, hasPending: () => queued, recheck: () => { calls++; return Promise.resolve(); }, intervalMs: gap, now: () => now });
    recheck.watch();
    t.ok('動く会話が無ければ時計を回さない', !recheck.active());
    queued = true;
    recheck.watch();
    t.ok('G1: 動いているターンが無くても、送信待ちのメンバー項目等があれば時計を回す', recheck.active());
    queued = false;
    await until(() => !recheck.active(), 2000, '送信待ちが無くなったら時計が止まる');
    ledger.start('m-1', { uid: MEMBER, workspace: TENANT });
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

  // ---- 6c) G4: 始めた人の違う完了通知は、同じ依頼元でも混ぜずに分けて届ける
  {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-shared-g4-')));
    let seq = 0, parentReady = false;
    const batches = [];
    const manager = await createAgentTasks({
      dataDir: dir, log: () => {}, silenceMinutes: 0, commandMinutes: 0, backgroundMinutes: 0,
      prepare: async (_owner, a) => ({
        sessionId: `child-${++seq}`, backend: a.backend,
        ...(a.task.startsWith('mem:') ? { actor: { uid: MEMBER, workspace: TENANT } } : {}),
      }),
      execute: async (_task, prompt) => ({ outcome: 'ok', text: `ok:${prompt}` }),
      ready: async () => parentReady,
      deliver: async (tasks) => {
        batches.push(tasks.map(x => ({ id: x.taskId, uid: x.actor?.uid ?? null })));
        return 'ok';
      },
    });
    try {
      const tOwner = await manager.call('p-g4', 'pleiad_delegate', { backend: 'fake', task: 'own:1' });
      const tMem = await manager.call('p-g4', 'pleiad_delegate', { backend: 'fake', task: 'mem:1' });
      const tMem2 = await manager.call('p-g4', 'pleiad_delegate', { backend: 'fake', task: 'mem:2' });
      await until(() => [tOwner, tMem, tMem2].every(x => manager.get(x.taskId)?.status === 'completed'), 10_000, 'G4: 3 子完了');
      parentReady = true;
      await until(() => [tOwner, tMem, tMem2].every(x => manager.get(x.taskId)?.notification === 'sent'), 10_000, 'G4: 3 子通知完了');
      const mixed = batches.some(b => new Set(b.map(x => x.uid)).size > 1);
      t.ok('G4: 同じ依頼元に持ち主の子とメンバーの子の完了が同時に届いても、始めた人ごとに分けて届け、1 つに混ぜない',
        batches.length === 2 && !mixed && batches.some(b => b.length === 1 && b[0].uid === null) && batches.some(b => b.length === 2 && b.every(x => x.uid === MEMBER)),
        JSON.stringify(batches));
    } finally { await manager.close(); }
  }

  // ---- 7) 統合: 実サーバー（core/server.mjs + fake）にメンバーが実物の中継から入り、経路の関所・actorUid 偽装不可・hostRemoved（a〜d・再開）を確かめる
  await runServerIntegration(t);
}

/** メンバーのブラウザーとして中継へ Noise IK で入り、承認後にそのまま HTTP と /ws を開く試験クライアント */
async function connectBrowserViaRelay({ relayUrl, hostId, hostPublicKey, keyPair, ticket, approve }) {
  const ws = new WebSocket(relayWsUrl(relayUrl, '/v1/device'), {
    headers: { 'x-pleiad-host': hostId, 'x-pleiad-ticket': ticket.relay },
    perMessageDeflate: false, maxPayload: 70_000,
  });
  const inbox = [];
  const waiters = [];
  let sink = null;
  let closed = false;
  ws.on('error', () => {});
  ws.on('message', data => {
    const buf = Buffer.from(data);
    if (sink) return sink(buf);
    const w = waiters.shift();
    if (w) w(buf); else inbox.push(buf);
  });
  const nextRaw = (ms = 10_000) => new Promise((resolve, reject) => {
    if (inbox.length) return resolve(inbox.shift());
    if (closed) return reject(new Error('relay closed'));
    const timer = setTimeout(() => reject(new Error('relay message timeout')), ms);
    waiters.push(buf => { clearTimeout(timer); resolve(buf); });
  });
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('unexpected-response', (_req, res) => reject(new Error(`relay HTTP ${res.statusCode}`)));
    ws.once('error', reject);
  });
  const hs = new Handshake({ pattern: 'IK', initiator: true, prologue: prologueFor(hostId), staticKey: keyPair, remoteStatic: hostPublicKey });
  ws.send(hs.writeMessage(Buffer.from(JSON.stringify({ proto: 1, name: 'Plus Browser', platform: 'browser', app: 'test', plus: { ticket: ticket.admission, origin: ORIGIN } }))));
  hs.readMessage(await nextRaw());
  const transport = hs.split();
  ws.send(transport.encrypt(Buffer.from(JSON.stringify({ type: approve ? 'pair' : 'admit' }))));
  const receive = async () => JSON.parse(transport.decrypt(await nextRaw()).toString('utf8'));
  let admitMsg = await receive();
  if (admitMsg?.type === 'waiting' && approve) {
    await approve();
    admitMsg = await receive();
  }
  if (admitMsg?.type !== 'approved') { ws.close(); throw new Error(`member admit failed: ${JSON.stringify(admitMsg)}`); }
  const ch = new Channel({ role: 'device', transport, send: b => ws.send(b), hello: { app: 'test', shell: 'browser' }, bufferedAmount: () => ws.bufferedAmount });
  const hello = new Promise((res, rej) => {
    const timer = setTimeout(() => rej(new Error('channel hello timeout')), 10_000);
    ch.once('hello', h => { clearTimeout(timer); res(h); });
    ch.once('close', e => { clearTimeout(timer); rej(e ?? new Error('channel closed')); });
  });
  const closeInfo = { closed: false, code: null, reason: '' };
  ch.once('goaway', ({ code }) => { closeInfo.goaway = code; });
  let resolveWsClose;
  const wsClosed = new Promise(r => { resolveWsClose = r; });
  ws.on('close', (code, reason) => {
    closed = true;
    closeInfo.closed = true;
    closeInfo.code = code;
    closeInfo.reason = Buffer.isBuffer(reason) ? reason.toString('utf8') : String(reason ?? '');
    resolveWsClose(closeInfo);
    ch.close();
  });
  sink = b => ch.receive(b);
  for (const b of inbox.splice(0)) sink(b);
  ch.start();
  await hello;

  const get = (reqPath, { method = 'GET', headers = {} } = {}) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`HTTP ${reqPath} timeout`)), 10_000);
    const s = ch.openHttp({ method, path: reqPath, headers });
    const parts = [];
    let head = null;
    s.on('response', h => { head = h; });
    s.on('data', (chunk, release) => { parts.push(Buffer.from(chunk)); release(); });
    s.on('end', () => { clearTimeout(timer); resolve({ status: head?.status, headers: head?.headers ?? {}, body: Buffer.concat(parts).toString('utf8') }); });
    s.on('reset', code => { clearTimeout(timer); resolve({ reset: code }); });
    s.end().catch(() => {});
  });

  const openAppWs = async () => {
    const s = ch.openWs({ path: '/ws', protocols: [] });
    let seq = 0;
    const pending = new Map();
    const events = [];
    let resolveReady;
    const ready = new Promise(r => { resolveReady = r; });
    s.on('message', (data, text, release) => {
      const raw = text ? data.toString('utf8') : Buffer.from(data).toString('utf8');
      release();
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.kind === 'ready') return resolveReady(m);
      if (m.kind === 'response') {
        const p = pending.get(m.id);
        pending.delete(m.id);
        return m.ok ? p?.res(m.result) : p?.rej(Object.assign(new Error(String(m.error)), { code: m.code }));
      }
      if (m.kind === 'event') events.push(m.event);
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WS /ws accept timeout')), 10_000);
      s.on('accept', () => { clearTimeout(timer); resolve(); });
      s.on('reject', st => { clearTimeout(timer); reject(new Error(`WS /ws rejected ${st}`)); });
      s.on('reset', code => { clearTimeout(timer); reject(new Error(`WS /ws reset ${code}`)); });
    });
    const hello = await within(ready, 10_000, 'ブラウザー WS の ready');
    const failPending = (err) => { for (const [id, p] of [...pending]) { pending.delete(id); p.rej(err); } };
    s.on('close', (code, reason) => failPending(Object.assign(new Error(`ws closed ${code} ${reason ?? ''}`), { code: 'WS_CLOSED', wsCode: code, wsReason: reason ?? '' })));
    s.on('reset', (code) => failPending(Object.assign(new Error(`ws reset ${code}`), { code: 'WS_RESET' })));
    ch.once('close', () => failPending(Object.assign(new Error('channel closed'), { code: 'CHANNEL_CLOSED' })));
    const cmd = (command, args = {}) => new Promise((res, rej) => {
      if (closed) return rej(Object.assign(new Error('ws closed'), { code: 'WS_CLOSED' }));
      const id = String(++seq);
      const timer = setTimeout(() => { pending.delete(id); rej(new Error(`cmd ${command} timeout`)); }, 15_000);
      pending.set(id, { res: v => { clearTimeout(timer); res(v); }, rej: e => { clearTimeout(timer); rej(e); } });
      s.send(JSON.stringify({ kind: 'command', command, id, args })).catch(e => { pending.delete(id); clearTimeout(timer); rej(e); });
    });
    return { ready: hello, cmd, events, close: () => s.close(1000).catch(() => {}) };
  };

  return { get, openAppWs, refreshProof: token => sendActorProof(ch, token), closeInfo, wsClosed, close: () => { ch.close(); ws.close(1000); } };
}

async function runServerIntegration(t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-shared-int-')));
  const dataDir = path.join(scratch, 'data');
  const gates = await createFakeGates(scratch);
  const capture = path.join(dataDir, 'plus-external.log');
  await fs.mkdir(dataDir, { recursive: true });
  let plus;
  let relay;
  let server;
  let admin;
  let memConn;
  let memWs;
  let otherConn;
  let otherWs;
  const authzCheck = { hosts: () => plus.state.hosts };
  // B1-8: PC の共有ホストは設定 › 共有 の同意だけで効き（スイッチ・試験の口は無い）、組織の会話のターンは登録したフォルダーの中だけで動く。
  // 同意と登録を起動前に置く。TENANT は scratch だけを登録する（フォルダーの無い bot の作業場所＝ホームも scratch/home に向ける）。
  // scratch の外（outsideFolder）の TENANT の会話は断られる（下の 7.1b）
  const serverHome = path.join(scratch, 'home');
  const insideFolder = path.join(scratch, 'inside');
  await fs.mkdir(serverHome, { recursive: true });
  await fs.mkdir(insideFolder, { recursive: true });
  const outsideFolder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-shared-outside-')));
  await fs.writeFile(path.join(dataDir, POLICY_FILE), JSON.stringify({ v: 1, consent: { at: new Date().toISOString() },
    workspaces: { [TENANT]: { folders: [scratch], secrets: [] } } }));
  // B1-5: オーナーのチャンネルを作る（channels.create は bot がオンのときだけ）
  await fs.writeFile(path.join(dataDir, 'prefs.json'), JSON.stringify({ botEnablement: { enabled: true, since: 0 } }));
  const callChannel = 'c_000000000aaaaaa';
  const callee = 'user-4';
  await createChannelStore({ dir: path.join(dataDir, 'channels') }).saveChannel({
    id: callChannel, kind: 'channel', name: 'shared-call', workspaceId: TENANT,
    members: [], people: [MEMBER, callee].map(uid => ({ uid, addedAt: Date.now() })), createdAt: Date.now(),
  });
  const othersDm = 'c_000000000bbbbbb';   // 持ち主の入っていない、メンバーどうしの DM
  await createChannelStore({ dir: path.join(dataDir, 'channels') }).saveChannel({
    id: othersDm, kind: 'direct', name: '', workspaceId: TENANT,
    members: [], people: [MEMBER, callee].map(uid => ({ uid, addedAt: Date.now() })), createdAt: Date.now(),
  });
  // 先に relay のポートを決め、その URL で偽 Plus とサーバーを起こす
  let plusRef = null;
  const verifier = createIdTokenVerifier({ jwksUrl: () => plusRef.jwksUrl, projectId: () => 'test-project' });
  const authz = createPlusRelayAuthz({
    verify: token => verifier.verify(token),
    keysUrl: () => plusRef.ticketKeysUrl,
    isBound: async (uid, hostId) => authzCheck.hosts()[hostId]?.uid === uid,
  });
  relay = createRelay({ enrollSecret: crypto.randomBytes(32).toString('base64url'), trustProxy: false, logger: () => {}, authz, admitPerMinute: 100 });
  const relayAddr = await relay.listen(0, '127.0.0.1');
  const relayUrl = `http://127.0.0.1:${relayAddr.port}`;
  plus = await startFakePlus({ relayUrl });
  plusRef = plus;
  const account = { uid: UID, email: 'owner@example.com', provider: 'test', status: 'plus', plan: { name: 'Plus' },
    limits: { hosts: 4, devicesPerHost: 8, sessionsPerHost: 4 }, usage: { devices: 0, sessions: 0 }, sync: { enabled: false } };
  plus.state.accounts[UID] = account;
  try {
    server = await startServer({
      dataDir,
      entry: path.join(ROOT, 'tests', 'lib', 'plus-main-port.mjs'),
      env: {
        PLEIAD_BACKENDS: 'fake',
        PLEIAD_FAKE_SLOW_STEER: '1',
        PLEIAD_PLUS_API: plus.url,
        PLEIAD_SHARED_RECHECK_MS: '80',
        PLUS_EXTERNAL_CAPTURE: capture,
        PLEIAD_OS_OPEN: 'dry',
        USERPROFILE: serverHome,
        HOME: serverHome,
        ...gates.env,
      },
    });
    let approvalSession, approvalChild;
    const openAdmin = () => openWs({ port: server.port, token: server.token, onEvent(event, client) {
      if (event.type === 'permission' && event.sessionId !== approvalSession && event.sessionId !== approvalChild && !event.settingChange)
        return client.cmd('resolvePermission', { id: event.id, allow: true });
    } });
    admin = await openAdmin();
    // Plus へログインし、公式の中継をつなぐ
    await admin.cmd('plusLogin');
    const loginUrl = await until(() => {
      const lines = fsSync.existsSync(capture) ? fsSync.readFileSync(capture, 'utf8').trim().split('\n').filter(Boolean) : [];
      return lines.at(-1) || null;
    }, 10_000, 'Plus ログイン URL');
    await fetch(loginUrl, { redirect: 'follow' }).catch(() => {});
    await until(async () => (await admin.cmd('plusStatus')).signedIn, 15_000, 'Plus ログイン完了');
    await admin.cmd('setRemoteSettings', { enabled: true, hostName: 'shared-int', plusConnect: true });
    await until(async () => (await admin.cmd('remoteStatus')).links?.plus?.state === 'connected', 15_000, 'サーバーの Plus 中継接続');
    const hostId = Object.keys(plus.state.hosts)[0];
    const hostPublicKey = Buffer.from(plus.state.hosts[hostId].publicKey, 'base64url');
    t.ok('統合 T1: 同意した PC の実起動サーバーは、登録（PUT /v1/hosts）にも capabilities.sharedHost: true を載せる',
      plus.state.hosts[hostId]?.capabilities?.sharedHost === true, JSON.stringify(plus.state.hosts[hostId]?.capabilities ?? null));

    // 共有先 TENANT を登録し、メンバー用の券を作る helper
    plus.state.hosts[hostId].workspaces = [{ tenantId: TENANT, kind: 'organization', shared: true }];
    const plusCfg = createPlusConfig({ env: { PLEIAD_PLUS_API: plus.url }, dataDir: path.join(scratch, 'cli'), appVersion: 'test' });
    const plusClient = createPlusClient({ config: plusCfg, getIdToken: async () => plus.issueIdToken(UID), appVersion: 'test' });
    const makeMemberTicket = async (keyPair, tenantId = TENANT, uid = MEMBER) => {
      const base = await issueTicket({ request: (m, p, b) => plusClient.request(m, p, { body: b }), purpose: 'device', keyPair, hostId });
      const p = JSON.parse(Buffer.from(base.admission.split('.')[1], 'base64url').toString('utf8'));
      const workspaceKind = uid === UID ? 'personal' : 'organization';
      const admission = plus.signTicket({ ...p, jti: b64url(crypto.randomBytes(16)), uid, deviceKind: 'browser', origin: ORIGIN, tenantId, workspaceKind, exp: p.iat + 60 });
      return { relay: base.relay, admission };
    };

    // メンバー接続（TENANT）と、別組織の接続（OTHER_TENANT。別組織の会話を作るため）
    const memKey = generateKeyPair();
    memConn = await connectBrowserViaRelay({ relayUrl, hostId, hostPublicKey, keyPair: memKey, ticket: await makeMemberTicket(memKey, TENANT, MEMBER) });
    memWs = await memConn.openAppWs();
    // 1 回閉じて nudge() を起こし、plusHost の knownWorkspaces に TENANT を覚えさせる
    const callsBefore = plus.state.calls.filter(c => c.method === 'GET' && c.path === '/v1/hosts').length;
    const probeWs = await memConn.openAppWs();
    await probeWs.close();
    await until(() => plus.state.calls.filter(c => c.method === 'GET' && c.path === '/v1/hosts').length > callsBefore, 10_000, '初回 workspaces 読み取り');

    const otherKey = generateKeyPair();
    otherConn = await connectBrowserViaRelay({ relayUrl, hostId, hostPublicKey, keyPair: otherKey, ticket: await makeMemberTicket(otherKey, OTHER_TENANT, 'user-3') });
    otherWs = await otherConn.openAppWs();
    t.ok('異なる組織のメンバーはどちらも会話専用で接続する',
      [memWs, otherWs].every(client => client.ready.browserAccess === 'conversation'));
    const refuses = async (p) => { try { await p; return null; } catch (e) { return e.code || e.message; } };
    const ownerRowsNotice = await admin.cmd('remoteStatus');
    const memberRowsStatus = await refuses(memWs.cmd('remoteStatus'));
    t.ok('一覧の行の案内: Plus の行き先はオーナーの remoteStatus に出て、メンバーは remoteStatus を読めない',
      ownerRowsNotice.rowsNotice?.destinations?.includes(UID) === true && memberRowsStatus === 'SESSION_NOT_FOUND',
      JSON.stringify({ owner: ownerRowsNotice.rowsNotice, member: memberRowsStatus }));
    t.ok('一覧の行の案内: メンバーの接続からは rowsNoticeShown を書けない',
      (await refuses(memWs.cmd('invoke', { op: 'settings.set', args: { key: 'rowsNoticeShown', value: ['relay'] } }))) === 'SESSION_NOT_FOUND');
    const proof = plus.actorProof({ uid: MEMBER, tenantId: TENANT, hostId });
    t.ok('接続中の認証更新は同じ組織の本人に限る', await memConn.refreshProof(proof) && !(await otherConn.refreshProof(proof)));
    t.ok('認証更新の GET は転送せず拒否する', (await memConn.get(ACTOR_PROOF_PATH)).reset === RESET_CODE.FORBIDDEN);

    const newOrgSession = async (wsClient = memWs) => (await wsClient.cmd('newSession', { backend: 'fake', cwd: scratch })).sessionId;
    const sPersonal = (await admin.cmd('newSession', { backend: 'fake', cwd: scratch })).sessionId;
    const sOther = await newOrgSession(otherWs);
    const sOrg = await newOrgSession(memWs);

    // ---- 7.1) 実サーバーの WS・HTTP 関所（メンバーは他組織・個人を断られ、オーナーは通る）
    t.ok('統合 関所: メンバーが別組織・個人の会話を loadSession すると SESSION_NOT_FOUND',
      (await refuses(memWs.cmd('loadSession', { sessionId: sOther }))) === 'SESSION_NOT_FOUND'
      && (await refuses(memWs.cmd('loadSession', { sessionId: sPersonal }))) === 'SESSION_NOT_FOUND');
    t.ok('統合 関所: メンバーが別組織の会話へ sendMessage すると SESSION_NOT_FOUND',
      (await refuses(memWs.cmd('sendMessage', { sessionId: sOther, messageId: 'msg-other-1234', prompt: 'echo:no' }))) === 'SESSION_NOT_FOUND');
    t.ok('統合 関所: メンバーが invoke（チャンネル・知らせ・通話の合図の外: bots.get / todos.list / settings.get / settings.set）を呼ぶと SESSION_NOT_FOUND',
      (await refuses(memWs.cmd('invoke', { op: 'bots.get', args: { id: 'b1' } }))) === 'SESSION_NOT_FOUND'
      && (await refuses(memWs.cmd('invoke', { op: 'todos.list', args: {} }))) === 'SESSION_NOT_FOUND'
      && (await refuses(memWs.cmd('invoke', { op: 'settings.get', args: {} }))) === 'SESSION_NOT_FOUND'
      && (await refuses(memWs.cmd('invoke', { op: 'settings.set', args: { key: 'botEnabled', value: false } }))) === 'SESSION_NOT_FOUND');
    // B1-5: メンバーはチャンネルの一覧・読む op を呼べるが、見えるのは自分が people に居る組織のチャンネルだけ。オーナーの個人のチャンネルは無いものと同じ
    const memEventsFrom = memWs.events.length;
    const ownerEventsFrom = admin.mark();
    const ownerChannel = await admin.cmd('invoke', { op: 'channels.create', args: { name: 'owner-only-b15' } });
    const memList = await memWs.cmd('invoke', { op: 'channels.list', args: {} });
    t.ok('統合 B1-5: メンバーの channels.list に、オーナーの個人のチャンネル（名前も）は出ない',
      Array.isArray(memList?.channels) && !JSON.stringify(memList).includes('owner-only-b15'), JSON.stringify(memList));
    t.ok('統合 B1-5: オーナーのチャンネルを作成できる', Boolean(ownerChannel?.id));
    const denied = async (op, args, expected) => {
      const code = await refuses(memWs.cmd('invoke', { op, args: { channelId: ownerChannel.id, ...args } }));
      const version = op === 'call.join' ? `（版 ${args.version ?? 'なし'}）` : '';
      t.ok(`統合 B1-5: メンバーの ${op}${version} は ${expected}`, code === expected, code);
    };
    await denied('channels.read', {}, 'CHANNEL_NOT_FOUND');
    await denied('channels.post', { text: 'hi' }, 'CHANNEL_NOT_FOUND');
    await denied('call.join', { media: { audio: true } }, 'CALL_UPDATE_REQUIRED');
    await denied('call.join', { version: 2, media: { audio: true } }, 'CALL_UPDATE_REQUIRED');
    await denied('call.join', {
      version: 6, room: { kind: 'channel', channelId: ownerChannel.id },
      media: { audio: true, camera: false, screen: false }, intent: 'start', requestId: 'private-channel',
    }, 'CHANNEL_NOT_FOUND');
    // B1-5: チャンネルの出来事は、メンバーの接続へは people に居るチャンネルのものだけ流す（core/remote/member-channel-events.mjs）。
    // オーナーの個人のチャンネルの作成・投稿は、オーナーの画面には今までどおり届き、メンバーの接続には名前も id も届かない
    await admin.cmd('invoke', { op: 'channels.post', args: { channelId: ownerChannel.id, text: 'owner-secret-post-b15' } });
    await admin.waitFor(e => e.type === 'channelPost' && e.channelId === ownerChannel.id, { ms: 10_000, from: ownerEventsFrom });
    await memWs.cmd('invoke', { op: 'notifications.count', args: {} });   // 配る確かめ（非同期）が済むまで 1 往復待つ
    const memLeak = memWs.events.slice(memEventsFrom).filter(e => JSON.stringify(e).includes(ownerChannel.id) || JSON.stringify(e).includes('owner-only-b15'));
    t.ok('統合 B1-5: オーナーのチャンネルの作成・投稿の出来事は、オーナーには届き、メンバーの接続には（名前も id も）届かない',
      admin.since(ownerEventsFrom).some(e => e.type === 'channelsChanged' && e.channel?.id === ownerChannel.id) && memLeak.length === 0,
      JSON.stringify(memLeak));
    const phoneKey = generateKeyPair();
    const phoneConn = await connectBrowserViaRelay({ relayUrl, hostId, hostPublicKey, keyPair: phoneKey,
      ticket: await makeMemberTicket(phoneKey, TENANT, callee) });
    const phone = await phoneConn.openAppWs();
    try {
      const invoke = (client, id, args = {}) => client.cmd('invoke', { op: 'call.' + id, args: { version: 6, ...args } });
      const room = { kind: 'channel', channelId: callChannel };
      const media = { audio: true, camera: false, screen: false };
      const start = { room, channelId: callChannel, media, intent: 'start', requestId: 'start' };
      t.ok('別組織から新方式の通話にも入れない', await refuses(invoke(otherWs, 'join', start)) === 'CHANNEL_NOT_FOUND');
      const { callId } = await invoke(memWs, 'join', start);
      const ref = { room, channelId: callChannel, callId };
      const { rings } = await invoke(phone, 'pending');
      t.ok('着信は同じ組織の本人だけに届く', rings[0]?.callId === callId &&
        phone.events.some(e => e.signal === 'ring' && e.callId === callId) &&
        !(await invoke(otherWs, 'pending')).rings.length && !otherWs.events.some(e => e.callId === callId));
      const accepted = await invoke(phone, 'join', { ...ref, media, requestId: 'accept', intent: 'accept', ringId: rings[0].ringId });
      t.ok('着信から参加して相手の席を確認', accepted.peers[0]?.uid === MEMBER && !(await invoke(phone, 'pending')).rings.length);
      await phone.close();
      await until(async () => !(await invoke(memWs, 'snapshot', { ...ref, afterSeq: 0 })).peers.length, 5000, '相手だけ退出');
      t.ok('相手が切断しても発信者の席は残る', (await invoke(memWs, 'leave', ref)).left);
    } finally { await phoneConn.close(); }
    const httpOther = await memConn.get(`/present-body?sessionId=${encodeURIComponent(sOther)}&id=x`);
    const httpPreview = await memConn.get(`/file-preview?sessionId=${encodeURIComponent(sOrg)}&path=a`);
    t.ok('統合 関所: メンバーの HTTP（別組織の /present-body と /file-preview）は 404',
      httpOther.status === 404 && httpPreview.status === 404, JSON.stringify({ httpOther: httpOther.status, httpPreview: httpPreview.status }));
    t.ok('統合 関所: 同じサーバーでオーナーは個人・TENANT・別組織のどの会話も開ける',
      Boolean(await admin.cmd('loadSession', { sessionId: sPersonal }))
      && Boolean(await admin.cmd('loadSession', { sessionId: sOrg }))
      && Boolean(await admin.cmd('loadSession', { sessionId: sOther })));

    // ---- 7.1b) B1-8: 組織の会話のターンは、そのワークスペースに登録した作業フォルダーの中だけ（オーナーが始めても同じ。個人の会話は絞らない）
    const folderRefusals = new Set(['ja', 'en'].map(l => JSON.parse(fsSync.readFileSync(path.join(ROOT, 'web', 'locales', l, 'server.json'), 'utf8')).remote.workspaceFolderNotAllowed));
    const settled = async (sessionId, messageId) => until(async () => {
      const m = (await admin.cmd('listMessages', { sessionId })).find(x => x.id === messageId);
      return m && ['sent', 'failed', 'unknown'].includes(m.status) && !(await isRunningEarly(sessionId)) ? m : null;
    }, 10_000, `B1-8: ${messageId}`);
    const isRunningEarly = async id => Boolean((await admin.cmd('loadSession', { sessionId: id, live: true })).stream);
    const sOrgOut = (await memWs.cmd('newSession', { backend: 'fake', cwd: outsideFolder })).sessionId;
    await admin.cmd('sendMessage', { sessionId: sOrgOut, messageId: 'msg-b18-out-01', prompt: 'echo:outside' });
    const outMsg = await settled(sOrgOut, 'msg-b18-out-01');
    const outReplies = (await admin.cmd('loadSession', { sessionId: sOrgOut })).messages.filter(m => m.role === 'assistant');
    t.ok('統合 B1-8: 登録していないフォルダーの組織の会話は、オーナーが送ってもターンを始めず、理由（設定 › 共有 で登録）を残す',
      outMsg.status === 'failed' && folderRefusals.has(outMsg.error) && outReplies.length === 0, JSON.stringify({ status: outMsg.status, error: outMsg.error, replies: outReplies.length }));
    const sOrgIn = (await memWs.cmd('newSession', { backend: 'fake', cwd: insideFolder })).sessionId;
    await admin.cmd('sendMessage', { sessionId: sOrgIn, messageId: 'msg-b18-in-001', prompt: 'echo:inside' });
    const inMsg = await settled(sOrgIn, 'msg-b18-in-001');
    t.ok('統合 B1-8: 登録したフォルダーの中の組織の会話は動く', inMsg.status === 'sent'
      && (await admin.cmd('loadSession', { sessionId: sOrgIn })).messages.some(m => m.role === 'assistant' && String(m.text).includes('inside')), JSON.stringify(inMsg));
    const sPersonalOut = (await admin.cmd('newSession', { backend: 'fake', cwd: outsideFolder })).sessionId;
    await admin.cmd('sendMessage', { sessionId: sPersonalOut, messageId: 'msg-b18-per-01', prompt: 'echo:personal' });
    t.ok('統合 B1-8: 個人の会話はどのフォルダーでも絞らない', (await settled(sPersonalOut, 'msg-b18-per-01')).status === 'sent');
    // B1-5: オーナーの会話の完了・失敗の知らせはオーナーの受信箱に載るが、メンバーの件数・一覧には出ない（その人宛ての行だけ）
    const ownerCount = await until(async () => {
      const c = await admin.cmd('invoke', { op: 'notifications.count', args: {} });
      return c?.unread > 0 ? c : null;
    }, 10_000, 'オーナーの知らせ');
    const memCount = await memWs.cmd('invoke', { op: 'notifications.count', args: {} });
    const memInbox = await memWs.cmd('invoke', { op: 'notifications.list', args: {} });
    t.ok('統合 B1-5: メンバーの知らせの件数・一覧は、その人宛ての行だけ（オーナーの完了・失敗の知らせを見せない）',
      memCount?.unread === 0 && memInbox?.items?.length === 0, JSON.stringify({ ownerCount, memCount, items: memInbox?.items?.length }));
    const updates = memWs.events.slice(memEventsFrom).filter(e => e.type === 'notificationsChanged');
    t.ok('メンバーに配信する未読件数には持ち主の通知を含めない',
      updates.length > 0 && updates.every(e => e.unread === memCount.unread));
    const marked = await memWs.cmd('invoke', { op: 'notifications.markRead', args: { all: true } });
    const afterMemberRead = await admin.cmd('invoke', { op: 'notifications.count', args: {} });
    t.ok('メンバーの一括既読は持ち主の通知に届かない',
      marked.changed === 0 && afterMemberRead.unread >= ownerCount.unread);
    const peer = await openWs({ port: server.port, token: server.token });
    try {
      const status = '組織内だけ';
      await peer.cmd('createStatus', { status, workspaceId: TENANT });
      const has = rows => rows.some(row => row.status === status);
      t.ok('別の接続で作った状態は指定した組織だけに残る',
        has(await admin.cmd('listStatuses', { workspaceId: TENANT }))
        && !has(await admin.cmd('listStatuses', { workspaceId: OTHER_TENANT }))
        && !has(await admin.cmd('listStatuses', { workspaceId: null })));
      for (const command of ['createStatus', 'invoke']) {
        const args = command === 'invoke' ? { op: 'statuses.create', args: { status } } : { status };
        t.ok(command + ' は不正なワークスペース指定を拒む',
          await refuses(peer.cmd(command, { ...args, workspaceId: 42 })) === 'WORKSPACE_MISMATCH');
      }
    } finally { peer.close(); }
    const ownerKey = generateKeyPair();
    const from = admin.mark();
    const ownerConn = await connectBrowserViaRelay({
      relayUrl, hostId, hostPublicKey, keyPair: ownerKey, ticket: await makeMemberTicket(ownerKey, OTHER_TENANT, UID),
      approve: async () => {
        const event = await admin.waitFor(e => e.type === 'remotePairing' && e.phase === 'request', { from, ms: 10000 });
        await admin.cmd('remotePairingApprove', { id: event.request.id });
      },
    });
    try {
      // どの画面も個人の承認を受け取れない間に、承認待ちにする。
      const { sessionId } = await admin.cmd('newSession', { backend: 'fake', cwd: scratch });
      const beforeWait = memWs.events.length;
      await admin.cmd('sendMessage', { sessionId, messageId: 'msg-wait-owner', prompt: 'ask HOLD_TURN:owner-offline' });
      const disconnected = new Promise(resolve => admin.ws.once('close', resolve));
      admin.close();
      await disconnected;
      await gates.open('owner-offline');
      await until(() => memWs.events.slice(beforeWait).some(e => e.type === 'notificationsChanged'),
        10000, '承認待ちの通知件数の更新');
      const browser = await ownerConn.openAppWs();
      const card = await until(() => browser.events.find(e => e.type === 'permission' && e.sessionId === sessionId),
        10000, '個人のブラウザーに未通知の承認を届ける');
      t.ok('接続時の個人の承認は会話専用のメンバーに届かない',
        card.notifyReply && [memWs, otherWs].every(client => !client.events.some(e => e.id === card.id)));
      await browser.cmd('resolvePermission', { id: card.id, allow: false });
      admin = await openAdmin();
      t.ok('持ち主の個人ブラウザーにはリモートの権限を返す', browser.ready.browserAccess === 'remote');
      t.ok('持ち主の接続ではメンバーの認証を更新できない', !(await ownerConn.refreshProof(proof)));
      const avatar = '/plus-avatar/user-3';
      plus.state.avatars = { 'user-3': { type: 'image/png', bytes: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64') } };
      t.ok('持ち主が取得できる別組織のアバターをメンバーには返さない',
        (await ownerConn.get(avatar)).status === 200 && (await memConn.get(avatar)).status === 404);
      const channel = await admin.cmd('invoke', { op: 'channels.create', args: { name: 'owner-browser' } });
      const changed = e => e.type === 'channelsChanged' && e.channel?.id === channel.id;
      await until(() => browser.events.some(changed), 10000, '持ち主のブラウザーにチャンネルの作成を配信');
      await memWs.cmd('invoke', { op: 'notifications.count', args: {} });
      t.ok('個人のチャンネル作成は持ち主のブラウザーだけに届く',
        browser.events.some(changed) && !memWs.events.some(changed) && !otherWs.events.some(changed));
      const status = '個人ブラウザー限定';
      await browser.cmd('createStatus', { status });
      await browser.cmd('setStatusIcon', { status, icon: 'P', workspaceId: null });
      await browser.cmd('renameStatus', { from: status, to: '変更後', workspaceId: null });
      const personal = await browser.cmd('listStatuses', {});
      t.ok('ブラウザーで作成・変更した状態は個人だけに残る',
        personal.some(row => row.status === '変更後' && row.icon === 'P')
        && !(await admin.cmd('listStatuses', { workspaceId: TENANT })).some(row => row.status === '変更後'));
      for (const command of ['createStatus', 'invoke']) {
        const args = command === 'invoke' ? { op: 'statuses.create', args: { status } } : { status };
        const code = await refuses(browser.cmd(command, { ...args, workspaceId: TENANT }));
        t.ok(command + ' は個人接続から組織への書き込みを理由付きで拒む', code === 'WORKSPACE_MISMATCH', code);
      }
      for (const workspaceId of [null, TENANT]) {
        t.ok('拒否した状態はどちらにも残らない', !(await admin.cmd('listStatuses', { workspaceId })).some(row => row.status === status));
      }
    } finally { ownerConn.close(); }
    const policyView = await admin.cmd('sharedHostPolicy');
    t.ok('統合 B1-8: 設定 › 共有 の中身（同意・ワークスペースごとの登録）をオーナーの画面が読める（スイッチの有無 declared は返さない）',
      !('declared' in (policyView ?? {})) && policyView?.cloud === false && policyView?.consented === true && policyView.workspaces.some(w => w.id === TENANT && w.folders.length === 1),
      JSON.stringify(policyView));
    t.ok('統合 B1-8: メンバーは設定 › 共有 を読めず、変えられない',
      (await refuses(memWs.cmd('sharedHostPolicy'))) !== null
        && (await refuses(memWs.cmd('sharedHostPolicySet', { tenantId: TENANT, folders: [outsideFolder], secrets: [] }))) !== null
        && (await admin.cmd('sharedHostPolicy')).workspaces.find(w => w.id === TENANT)?.folders.length === 1);

    // ---- 7.2) B2: actorUid の付与と偽装不可
    const isRunning = async id => Boolean((await admin.cmd('loadSession', { sessionId: id, live: true })).stream);
    const interruptedReason = async id => (await admin.cmd('loadSession', { sessionId: id })).interrupted?.reason ?? null;
    {
      const { sessionId } = await admin.cmd('newSession', { backend: 'fake', cwd: scratch });
      await admin.cmd('sendMessage', { sessionId, messageId: 'msg-abort-user', prompt: 'slow' });
      await until(() => isRunning(sessionId), 10000, '中断するターンの開始');
      await admin.cmd('abort', { sessionId, reason: 'hostRemoved' });
      const reason = await until(() => interruptedReason(sessionId), 10000, '画面からの中断理由');
      t.ok('画面から共有解除の理由を指定しても利用者の中断として残る', reason === 'user', reason);
    }
    const memAccepted = await memWs.cmd('sendMessage', {
      sessionId: sOrg, messageId: 'msg-spoof-mem1', prompt: 'echo:ok',
      actorUid: 'spoofed-owner', actorWorkspace: OTHER_TENANT,
    });
    t.ok('統合 B2: メンバーの sendMessage はクライアントの actorUid を無視し、サーバーの browserScope.uid と TENANT を載せる',
      memAccepted?.args?.actorUid === MEMBER && memAccepted?.args?.actorWorkspace === TENANT, JSON.stringify(memAccepted?.args));
    await until(async () => !(await isRunning(sOrg)), 10_000, 'sOrg 完了');
    const ownerAccepted = await admin.cmd('sendMessage', {
      sessionId: sOrg, messageId: 'msg-spoof-own1', prompt: 'echo:owner',
      actorUid: 'spoofed-member', actorWorkspace: TENANT,
    });
    t.ok('統合 B2: オーナーの sendMessage はクライアントの actorUid を載せない',
      ownerAccepted?.args?.actorUid === undefined && ownerAccepted?.args?.actorWorkspace === undefined, JSON.stringify(ownerAccepted?.args));
    await until(async () => !(await isRunning(sOrg)), 10_000, 'sOrg オーナー完了');
    t.ok('統合 B2: メンバーは WS runTurn を呼べない（SESSION_NOT_FOUND）',
      (await refuses(memWs.cmd('runTurn', { sessionId: sOrg, prompt: 'echo:x', actorUid: 'spoofed' }))) === 'SESSION_NOT_FOUND');

    // ---- 7.2b) B1(b): メンバーの AI に PC 全体の設定を変える ops を許さない（持ち主の AI と会話の操作・読み取りは通る）
    const lastAssistant = async id => (await admin.cmd('loadSession', { sessionId: id })).messages.filter(m => m.role === 'assistant').at(-1)?.text ?? '';
    await memWs.cmd('sendMessage', {
      sessionId: sOrg, messageId: 'msg-b1b-mem-set',
      prompt: `control:${JSON.stringify([
        { name: 'set_setting', arguments: { key: 'locale', value: 'en' } },
        { name: 'call_op', arguments: { op: 'secrets.setVariable', args: { name: 'TEST_B1B', value: 'v' } } },
        { name: 'call_op', arguments: { op: 'hooks.toggle', args: { id: 'h1', enabled: false } } },
        { name: 'call_op', arguments: { op: 'mcp.save', args: { name: 'm1', mode: 'add', value: { command: 'echo' } } } },
        { name: 'call_op', arguments: { op: 'sessions.setTitle', args: { title: 'member-title-ok' } } },
        { name: 'get_setting', arguments: { key: 'locale' } },
      ])}`,
    });
    await until(async () => !(await isRunning(sOrg)) && (await admin.cmd('listMessages', { sessionId: sOrg })).some(m => m.id === 'msg-b1b-mem-set' && m.status === 'sent'), 10_000, 'B1(b): メンバー AI 完了');
    const b1bMemLines = (await lastAssistant(sOrg)).split('\n');
    const parseLine = s => { try { return JSON.parse(s); } catch { return s; } };
    const [b1bSet, b1bSecret, b1bHook, b1bMcp, b1bTitle, b1bGet] = b1bMemLines.map(parseLine);
    t.ok('統合 B1(b): メンバーの AI が PC 全体の設定を変える操作（settings.set・secrets・hooks・mcp）を呼ぶと HOST_OWNER_ONLY で断られる',
      b1bSet?.code === 'HOST_OWNER_ONLY' && b1bSecret?.code === 'HOST_OWNER_ONLY' && b1bHook?.code === 'HOST_OWNER_ONLY' && b1bMcp?.code === 'HOST_OWNER_ONLY',
      JSON.stringify({ b1bSet, b1bSecret, b1bHook, b1bMcp }));
    t.ok('統合 B1(b): メンバーの AI でも、会話の操作（sessions.setTitle）と読み取り（settings.get）は通る',
      b1bTitle?.title === 'member-title-ok' && b1bGet?.key === 'locale',
      JSON.stringify({ b1bTitle, b1bGet }));
    const ownerTurnFrom = admin.mark();
    await admin.cmd('sendMessage', {
      sessionId: sOrg, messageId: 'msg-b1b-own-set',
      prompt: `control:${JSON.stringify({ name: 'set_setting', arguments: { key: 'locale', value: 'en' } })}`,
    });
    await admin.waitFor(e => e.type === 'turnEnd' && e.sessionId === sOrg, { from: ownerTurnFrom, ms: 10_000 });
    await until(async () => !(await isRunning(sOrg)) && (await admin.cmd('listMessages', { sessionId: sOrg })).some(m => m.id === 'msg-b1b-own-set' && m.status === 'sent'), 10_000, 'B1(b): オーナー AI 完了');
    const b1bOwnSet = parseLine(await lastAssistant(sOrg));
    t.ok('統合 B1(b): 同じ組織の会話でも、持ち主の AI は HOST_OWNER_ONLY で断られない',
      b1bOwnSet?.code !== 'HOST_OWNER_ONLY' && (b1bOwnSet?.key === 'locale' || b1bOwnSet?.value === 'en'),
      JSON.stringify(b1bOwnSet));

    // ---- 7.2c) B1-2: 組織の member が始めたターンの AI は、bot の設定・削除を ORG_ADMIN_ONLY で断られる（役割は Plus の名簿）
    const startInDm = () => memWs.cmd('invoke', { op: 'channels.post', args: { channelId: othersDm, text: 'hi' } });
    const beforeRole = await refuses(startInDm());
    t.ok('持ち主が管理者と分からない PC では、持ち主の入っていない DM のスレッドを始めない', beforeRole === 'HOST_NOT_IN_WORKSPACE', beforeRole);
    const directoryCalls = [];
    plus.route('GET', /^\/v1\/tenants\/([^/]+)\/directory$/, (req, res, url, m) => {
      directoryCalls.push({ tenant: m[1], auth: Boolean(req.headers.authorization) });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ members: [{ uid: UID, role: 'owner' }, { uid: MEMBER, role: 'member' }, { uid: 'user-3', role: 'guest' }] }));
    });
    await memWs.cmd('sendMessage', {
      sessionId: sOrg, messageId: 'msg-b12-mem',
      prompt: `control:${JSON.stringify([
        { name: 'call_op', arguments: { op: 'bots.create', args: { name: 'PayBot', backend: 'fake' } } },
        { name: 'call_op', arguments: { op: 'bots.delete', args: { botId: 'bot-x' } } },
        { name: 'call_op', arguments: { op: 'bots.list', args: {} } },
      ])}`,
    });
    await until(async () => !(await isRunning(sOrg)) && (await admin.cmd('listMessages', { sessionId: sOrg })).some(m => m.id === 'msg-b12-mem' && m.status === 'sent'), 10_000, 'B1-2: メンバー AI 完了');
    const [b12Create, b12Delete, b12List] = (await lastAssistant(sOrg)).split('\n').map(parseLine);
    t.ok('統合 B1-2: 組織の member が始めたターンの AI の bot 作成は承認待ち、削除は管理者だけ',
      Boolean(b12Create?.requestId) && b12Delete?.code === 'ORG_ADMIN_ONLY', JSON.stringify({ b12Create, b12Delete }));
    t.ok('統合 B1-2: 同じターンでも bots.list（読むだけ）は断られない', b12List?.code !== 'ORG_ADMIN_ONLY', JSON.stringify(b12List));
    t.ok('統合 B1-2: 役割はホストのオーナーのサインインで Plus の名簿（GET /v1/tenants/{id}/directory）から引き、覚えて 1 回だけ読む',
      directoryCalls.length === 1 && directoryCalls[0].tenant === TENANT && directoryCalls[0].auth, JSON.stringify(directoryCalls));

    t.ok('持ち主が組織の所有者の PC では、持ち主の入っていない DM のスレッドも始められる', Boolean((await startInDm())?.id));

    const memberOp = (op, args = {}) => memWs.cmd('invoke', { op, args });
    const enabled = await createBotEnablement(memberOp).read();
    const created = await memberOp('channels.create', { name: 'by-member' });
    const memberBot = await memberOp('bots.create', { name: 'MemberBot', backend: 'fake' });
    t.ok('共有 PC のメンバーが組織に bot とチャンネルを作り、自分の一覧から開ける',
      enabled === true && memberBot.workspaceId === TENANT && (await memberOp('channels.list')).channels.some(c => c.id === created.id));
    const dmArgs = { channelId: memberBot.dmChannelId };
    t.ok('作成者は bot 一覧を取得できなくても自分の bot の DM を一覧から開いて読める',
      await refuses(memberOp('bots.list')) === 'SESSION_NOT_FOUND' &&
      (await memberOp('channels.list')).channels.some(c => c.id === dmArgs.channelId && c.botId === memberBot.id) &&
      (await memberOp('channels.get', dmArgs)).botId === memberBot.id &&
      Array.isArray((await memberOp('channels.read', dmArgs)).posts));
    for (const op of ['channels.create', 'bots.create']) {
      t.ok('ゲストは自分の組織でも作成を拒否 ' + op,
        await refuses(otherWs.cmd('invoke', { op, args: { name: 'guest-test' } })) === 'ORG_MEMBER_ONLY');
      t.ok('別の組織を指定した作成は拒否 ' + op,
        await refuses(memberOp(op, { name: 'outside', workspaceId: OTHER_TENANT })) === 'SESSION_NOT_FOUND');
    }

    // 同じ組織でも、承認を求めた人によって答えられる接続が変わる。
    approvalSession = await newOrgSession();
    for (const sender of [admin, memWs]) {
      const from = memWs.events.length;
      const ownerFrom = admin.mark();
      const own = sender === admin;
      await sender.cmd('sendMessage', { sessionId: approvalSession, messageId: own ? 'msg-owner-ask' : 'msg-member-ask', prompt: 'ask' });
      const observation = (ws, start, key, match) => ws.events.slice(start)
        .filter(e => e.type === 'waitingCards').flatMap(e => e[key] ?? []).find(match);
      // オーナーが自動回答すると、名簿を照会中のメンバーには回答後の一覧だけが届き得る。
      const card = await until(() => {
        const pending = observation(admin, ownerFrom, 'cards', c => c.sessionId === approvalSession);
        if (!pending) return null;
        if (!admin.waitingCards.some(c => c.id === pending.id))
          throw new Error('メンバーの回答権限を確かめる前に承認が終了した');
        return observation(memWs, from, 'cards', c => c.id === pending.id && c.sessionId === approvalSession);
      }, 10000, 'オーナーとメンバーに同じ承認カードを配信');
      const answer = { id: card.id, allow: true };
      if (own) {
        t.ok('オーナーの承認はメンバーには閲覧のみで、別組織には存在を明かさない',
          card.answerable === false && await refuses(otherWs.cmd('resolvePermission', answer)) === 'SESSION_NOT_FOUND');
        t.ok('メンバーが直接回答しても拒否され、承認待ちが残る',
          await refuses(memWs.cmd('resolvePermission', answer)) === 'NOT_ANSWERER'
          && admin.waitingCards.some(c => c.id === card.id));
      } else {
        t.ok('依頼したメンバー自身は回答できる', card.answerable !== false);
      }
      await sender.cmd('resolvePermission', answer);
      const resolved = ws => until(() => observation(ws, 0, 'resolutions', r => r.id === card.id), 10000, '承認の決着');
      const host = await resolved(admin), member = await resolved(memWs);
      t.ok('回答者の識別子を配らず、オーナー自身の回答だけオーナーに人名を出さない',
        !('answeredBy' in host) && !('answeredBy' in member) && member.by === 'person'
        && (own ? !host.by : host.by === 'person'));
      await until(async () => !(await isRunning(approvalSession)), 10000, '回答後の終了');
    }

    // 持ち主が委譲した子にはメンバーの情報がない。親をメンバーが使っている間に子から承認を求める。
    approvalSession = await newOrgSession();
    await admin.cmd('sendMessage', { sessionId: approvalSession, messageId: 'msg-delegate-ask',
      prompt: 'ply:{"name":"pleiad_delegate","arguments":{"kind":"trivial","backend":"fake","task":"ask HOLD_TURN:child-ask"}}' });
    approvalChild = await until(async () => {
      const [task] = await admin.cmd('agentTasks', { sessionId: approvalSession });
      return task?.sessionId && !(await isRunning(approvalSession)) && task.sessionId;
    }, 10000, '委譲後に親の最初の応答が終了');
    await memWs.cmd('sendMessage', { sessionId: approvalSession, messageId: 'msg-parent-member', prompt: 'HOLD_TURN:parent-member' });
    await until(() => isRunning(approvalSession), 10000, 'メンバーが親の会話を実行中');
    await gates.open('child-ask');
    const childCard = await until(() => admin.waitingCards.find(c => c.sessionId === approvalChild), 10000, '委譲した子の承認');
    await memWs.cmd('resolvePermission', { id: childCard.id, allow: true });
    await until(async () => !(await isRunning(approvalChild)), 10000, 'メンバーの回答で子が終了');
    t.ok('親の会話を実行中のメンバーが子の承認に回答できる', !admin.waitingCards.some(c => c.id === childCard.id));
    await gates.open('parent-member');

    // ---- 7.2d) B1-3: 組織のワークスペースの bot のターンの AI は、払い手に関係なく PC 全体の書く操作と bot の管理をしない
    // （払い手は料金・使用量のためだけ。メンバーが払うターンも、オーナーが払う・払い手が空のターンも BOT_TURN_NOT_ALLOWED）
    await admin.cmd('invoke', { op: 'settings.set', args: { key: 'botEnabled', value: true } });
    // 組織の bot と DM は、オーナーの画面（個人を選んでいる）からは書けないので、組織の会話の持ち主の AI に op を呼ばせる
    let b13Turn = 0;
    const ownerOp = async (op, args) => {
      const messageId = `msg-b13-own-${++b13Turn}`;
      await admin.cmd('sendMessage', { sessionId: sOrg, messageId, prompt: `control:${JSON.stringify({ name: 'call_op', arguments: { op, args } })}` });
      // 送った印（sent）を見てからターンの終わりを待つ（同時に見ると、始まる前の「走っていない」を拾う）
      await until(async () => (await admin.cmd('listMessages', { sessionId: sOrg })).some(m => m.id === messageId && m.status === 'sent'), 10_000, `B1-3: 持ち主の AI の ${op} を送る`);
      await until(async () => !(await isRunning(sOrg)), 10_000, `B1-3: 持ち主の AI の ${op}`);
      return parseLine(await lastAssistant(sOrg));
    };
    // メンバーの AI の作成依頼を承認する。AI の作成は承認待ち（guarded）。設定の変更のカードは受領証を添えて許可する（autoAllow は受領証を添えない）
    const b13Pending = b12Create;
    const b13Card = await until(() => admin.events.find(e => e.type === 'permission' && e.settingChange?.requestId === b13Pending?.requestId) ?? null, 10_000, 'B1-3: bot の作成の承認カード');
    await admin.cmd('resolvePermission', { id: b13Card.id, allow: true, receipt: b13Card.settingChange.receipt });
    // 許可の結果は組織の会話へ届いてターンを起こす。後の op のターンと重ならないよう、届いて終わるのを待つ
    await until(async () => (await admin.cmd('loadSession', { sessionId: sOrg })).messages.some(m => m.role === 'user' && String(m.text).includes(b13Pending.requestId)), 10_000, 'B1-3: 許可の結果が届く');
    await until(async () => !(await isRunning(sOrg)), 10_000, 'B1-3: 許可の結果のターン');
    // DM のチャンネルは bot の後に作られるので、id が付くまで待つ
    const orgBot = await until(async () => (await ownerOp('bots.list', {}))?.bots?.find(b => b.name === 'PayBot' && b.dmChannelId) ?? null, 15_000, 'B1-3: 組織の bot と DM のチャンネル');
    t.ok('ほかの人が作った bot の DM はメンバーに見えない',
      !(await memberOp('channels.list')).channels.some(c => c.id === orgBot.dmChannelId) &&
      Boolean(await refuses(memberOp('channels.get', { channelId: orgBot.dmChannelId }))));
    await ownerOp('channels.post', { channelId: orgBot.dmChannelId, text: '@PayBot hello' });
    const botDm = await until(async () => (await admin.cmd('invoke', { op: 'channels.read', args: { channelId: orgBot.dmChannelId } })).threads[0]?.sessions?.[orgBot.id] ?? null, 15_000, 'B1-3: bot の DM の会話');
    await until(async () => !(await isRunning(botDm)), 10_000, 'B1-3: オーナーが払う bot のターンの終わり');
    const botMemAccepted = await memWs.cmd('sendMessage', {
      sessionId: botDm, messageId: 'msg-b13-mem-set',
      prompt: `control:${JSON.stringify([
        { name: 'set_setting', arguments: { key: 'locale', value: 'en' } },
        { name: 'call_op', arguments: { op: 'secrets.setVariable', args: { name: 'TEST_B13', value: 'v' } } },
        { name: 'call_op', arguments: { op: 'bots.update', args: { botId: orgBot.id, name: 'Renamed' } } },
      ])}`,
    });
    await until(async () => (await admin.cmd('listMessages', { sessionId: botDm })).some(m => m.id === 'msg-b13-mem-set' && m.status === 'sent'), 10_000, 'B1-3: メンバーが払う bot のターンを送る');
    await until(async () => !(await isRunning(botDm)), 10_000, 'B1-3: メンバーが払う bot のターン');
    const [b13Set, b13Secret, b13Update] = (await lastAssistant(botDm)).split('\n').map(parseLine);
    t.ok('統合 B1-3: メンバーが払う bot のターン（組織の bot の会話・actorUid がメンバー）の AI が PC 全体の書く操作と bot の管理を呼ぶと BOT_TURN_NOT_ALLOWED で断られる',
      orgBot?.workspaceId === TENANT && botMemAccepted?.args?.actorUid === MEMBER
        && b13Set?.code === 'BOT_TURN_NOT_ALLOWED' && b13Secret?.code === 'BOT_TURN_NOT_ALLOWED' && b13Update?.code === 'BOT_TURN_NOT_ALLOWED',
      JSON.stringify({ workspaceId: orgBot?.workspaceId, actorUid: botMemAccepted?.args?.actorUid, b13Set, b13Secret, b13Update }));
    const botOwnAccepted = await admin.cmd('sendMessage', {
      sessionId: botDm, messageId: 'msg-b13-own-set',
      prompt: `control:${JSON.stringify([
        { name: 'set_setting', arguments: { key: 'locale', value: 'en' } },
        { name: 'call_op', arguments: { op: 'bots.create', args: { name: 'ChildBot', backend: 'fake' } } },
      ])}`,
    });
    await until(async () => (await admin.cmd('listMessages', { sessionId: botDm })).some(m => m.id === 'msg-b13-own-set' && m.status === 'sent'), 10_000, 'B1-3: オーナーが送る bot のターンを送る');
    await until(async () => !(await isRunning(botDm)), 10_000, 'B1-3: オーナーが送る bot のターン');
    const [b13OwnSet, b13OwnCreate] = (await lastAssistant(botDm)).split('\n').map(parseLine);
    t.ok('統合 B1-3: オーナーが送る（払い手が空の）組織の bot のターンも、PC 全体の設定は断り、bot の作成は承認待ち',
      botOwnAccepted?.args?.actorUid === undefined
        && b13OwnSet?.code === 'BOT_TURN_NOT_ALLOWED' && Boolean(b13OwnCreate?.requestId),
      JSON.stringify({ actorUid: botOwnAccepted?.args?.actorUid, b13OwnSet, b13OwnCreate }));

    // ---- 7.3) B3: 外されたときの止め方（直接・a 送信待ち・b 委譲の子と起こされた依頼元・c 持ち主のターン保護・d 失敗送信）

    // 準備: 7 本のシナリオを同じ TENANT に立てる
    const sMemDirect = await newOrgSession(memWs);
    const sOwner = await newOrgSession(memWs);
    const sQueue = await newOrgSession(memWs);
    const sParentWake = await newOrgSession(memWs);
    const sParentChild = await newOrgSession(memWs);
    const sOwnerQueuedByMember = await newOrgSession(memWs);
    const sMemberQueuedByOwner = await newOrgSession(memWs);
    const sSameSteer = await newOrgSession(memWs);
    const sG1 = await newOrgSession(memWs);
    const sG3Shell = await newOrgSession(memWs);
    const sFailedSend = await newOrgSession(memWs);
    // 再開テスト用: 先頭が HOLD_TURN（途中送信なし）、2 件目に slow を積む（外されたら 1 件目が止まり 2 件目が paused で残る）
    const sMemResume = await newOrgSession(memWs);
    const sOwnerResume = await newOrgSession(memWs);

    // 1) 直接のメンバーターン + 2) オーナーターン
    await memWs.cmd('sendMessage', { sessionId: sMemDirect, messageId: 'msg-direct-01', prompt: 'slow' });
    await admin.cmd('sendMessage', { sessionId: sOwner, messageId: 'msg-owner-001', prompt: 'slow' });

    // 3) a: 送信待ちに積まれたメンバーの分（1 件目が終わって 2 件目が走り出す）
    await memWs.cmd('sendMessage', { sessionId: sQueue, messageId: 'msg-queue-001', prompt: 'HOLD_TURN:q-first' });
    await until(() => isRunning(sQueue), 10_000, 'sQueue 1 件目開始');
    await memWs.cmd('sendMessage', { sessionId: sQueue, messageId: 'msg-queue-002', prompt: 'slow' });
    await gates.open('q-first');
    await until(async () => (await admin.cmd('listMessages', { sessionId: sQueue })).find(m => m.id === 'msg-queue-002')?.status === 'sent' && await isRunning(sQueue), 10_000, 'sQueue 2 件目開始');

    // 4) b1: 委譲の子の完了で起こされた依頼元（親の 1 回目は終わり、子が終わって親の 2 回目が HOLD_TURN で走る）
    await memWs.cmd('sendMessage', {
      sessionId: sParentWake, messageId: 'msg-wake-0001',
      prompt: 'ply:{"name":"pleiad_delegate","arguments":{"kind":"trivial","backend":"fake","task":"echo:done HOLD_TURN:wake-parent"}}',
    });
    await until(async () => {
      const tasks = await admin.cmd('agentTasks', { sessionId: sParentWake });
      return tasks.length === 1 && tasks[0].status === 'completed' && tasks[0].notification === 'sent' && await isRunning(sParentWake);
    }, 15_000, 'b1: 子の完了で依頼元が起きる');

    // 5) b2: 親が終わった後も走り続ける委譲の子（外されたら子だけ止まり、親を起こさない）
    await memWs.cmd('sendMessage', {
      sessionId: sParentChild, messageId: 'msg-child-001',
      prompt: 'ply:{"name":"pleiad_delegate","arguments":{"kind":"trivial","backend":"fake","task":"slow"}}',
    });
    let childSessionId = null;
    await until(async () => {
      const tasks = await admin.cmd('agentTasks', { sessionId: sParentChild });
      childSessionId = tasks[0]?.sessionId ?? null;
      return Boolean(childSessionId) && !(await isRunning(sParentChild)) && await isRunning(childSessionId);
    }, 15_000, 'b2: 親終了・子実行中');

    // 6) c + G6: 持ち主の途中送信を受けるターンへメンバーが送っても途中送信されず送信待ちに留まる（逆向きも同じ・同一主体は途中送信される）
    await admin.cmd('sendMessage', { sessionId: sOwnerQueuedByMember, messageId: 'msg-own-c-001', prompt: 'slow' });
    await until(() => isRunning(sOwnerQueuedByMember), 10_000, 'c: オーナー開始');
    await memWs.cmd('sendMessage', { sessionId: sOwnerQueuedByMember, messageId: 'msg-mem-c-002', prompt: 'echo:queued-behind-owner' });
    await memWs.cmd('sendMessage', { sessionId: sMemberQueuedByOwner, messageId: 'msg-mem-g6-001', prompt: 'slow' });
    await until(() => isRunning(sMemberQueuedByOwner), 10_000, 'G6: メンバー開始');
    await admin.cmd('sendMessage', { sessionId: sMemberQueuedByOwner, messageId: 'msg-own-g6-002', prompt: 'echo:queued-behind-member' });
    await admin.cmd('sendMessage', { sessionId: sSameSteer, messageId: 'msg-same-0001', prompt: 'slow' });
    await until(() => isRunning(sSameSteer), 10_000, 'G6: 同一主体開始');
    await admin.cmd('sendMessage', { sessionId: sSameSteer, messageId: 'msg-same-0002', prompt: 'echo:same-actor-steer' });
    await until(async () => (await admin.cmd('listMessages', { sessionId: sSameSteer })).find(m => m.id === 'msg-same-0002')?.status === 'sent', 10_000, '同一主体の途中送信');
    await sleep(150);
    const g6MemBehindOwner = (await admin.cmd('listMessages', { sessionId: sOwnerQueuedByMember })).find(m => m.id === 'msg-mem-c-002');
    const g6OwnerBehindMem = (await admin.cmd('listMessages', { sessionId: sMemberQueuedByOwner })).find(m => m.id === 'msg-own-g6-002');
    t.ok('統合 G6: メンバーの発言は持ち主の動いているターンへ途中送信されず送信待ちに留まる',
      g6MemBehindOwner?.status === 'queued', JSON.stringify(g6MemBehindOwner));
    t.ok('統合 G6(逆): 持ち主の発言もメンバーの動いているターンへ途中送信されず送信待ちに留まる',
      g6OwnerBehindMem?.status === 'queued', JSON.stringify(g6OwnerBehindMem));

    // G1: 持ち主の HOLD_TURN の後ろにメンバーの項目を送信待ちに積む（外した後にゲートを開けても走り出さないこと）
    await admin.cmd('sendMessage', { sessionId: sG1, messageId: 'msg-g1-own-001', prompt: 'HOLD_TURN:g1-owner' });
    await until(() => isRunning(sG1), 10_000, 'G1: 持ち主開始');
    await memWs.cmd('sendMessage', { sessionId: sG1, messageId: 'msg-g1-mem-001', prompt: 'slow' });

    // G3: メンバーのターンで裏のシェルジョブを起動してターンを終え、ジョブ終了の内部ターンが始まったあとに外すと hostRemoved で止まる
    const g3GateFile = path.join(scratch, 'gate-g3-shell').replace(/\\/g, '/');
    const g3Node = JSON.stringify(process.execPath.replace(/\\/g, '/'));
    const g3Code = JSON.stringify(`const f = require('node:fs'); const timer = setInterval(() => { if (f.existsSync(${JSON.stringify(g3GateFile)})) { clearInterval(timer); console.log('HOLD_' + 'TURN:g3-shell'); } }, 40);`);
    await memWs.cmd('sendMessage', {
      sessionId: sG3Shell, messageId: 'msg-g3-sh-001',
      prompt: `shell:${JSON.stringify({ name: 'start', arguments: { command: `${g3Node} -e ${g3Code}` } })}`,
    });
    await until(async () => !(await isRunning(sG3Shell)) && (await admin.cmd('listMessages', { sessionId: sG3Shell })).some(m => m.id === 'msg-g3-sh-001' && m.status === 'sent'), 10_000, 'G3: シェル起動ターン完了');
    await fs.writeFile(g3GateFile, 'open');
    await until(() => isRunning(sG3Shell), 15_000, 'G3: シェル終了の内部ターン開始');

    // 7) d: 失敗したメンバーの sendMessage の後、オーナーがターンを始める（記録が残らない）
    await refuses(memWs.cmd('sendMessage', { sessionId: sFailedSend, messageId: 'bad', prompt: 'echo:fail' }));
    await admin.cmd('sendMessage', { sessionId: sFailedSend, messageId: 'msg-own-d-001', prompt: 'slow' });

    // 再開テスト用の 2 会話（1 件目 HOLD_TURN・2 件目 slow を送信待ちに積む）
    await memWs.cmd('sendMessage', { sessionId: sMemResume, messageId: 'msg-mr-000001', prompt: 'HOLD_TURN:mr-first' });
    await until(() => isRunning(sMemResume), 10_000, 'sMemResume 1 件目開始');
    await memWs.cmd('sendMessage', { sessionId: sMemResume, messageId: 'msg-mr-000002', prompt: 'slow' });
    await memWs.cmd('sendMessage', { sessionId: sOwnerResume, messageId: 'msg-or-000001', prompt: 'HOLD_TURN:or-first' });
    await until(() => isRunning(sOwnerResume), 10_000, 'sOwnerResume 1 件目開始');
    await memWs.cmd('sendMessage', { sessionId: sOwnerResume, messageId: 'msg-or-000002', prompt: 'slow' });

    await until(async () => await isRunning(sMemDirect) && await isRunning(sOwner) && await isRunning(sFailedSend), 10_000, '全ターン開始');

    // ホストを TENANT から外す → 80ms の見直しで検知してメンバーのターンだけ止まる
    plus.state.hosts[hostId].workspaces = [];

    await until(async () => (await interruptedReason(sMemDirect)) === HOST_REMOVED_REASON
      && (await interruptedReason(sQueue)) === HOST_REMOVED_REASON
      && (await interruptedReason(sParentWake)) === HOST_REMOVED_REASON
      && (await interruptedReason(childSessionId)) === HOST_REMOVED_REASON
      && (await interruptedReason(sMemResume)) === HOST_REMOVED_REASON
      && (await interruptedReason(sOwnerResume)) === HOST_REMOVED_REASON, 15_000, 'hostRemoved でメンバーのターンが止まる');

    // 少し待ってもオーナーのターンは止まらず、子の停止で依頼元が起きないことを確かめる
    await gates.open('g1-owner');
    await sleep(300);
    const g1Item = (await admin.cmd('listMessages', { sessionId: sG1 })).find(m => m.id === 'msg-g1-mem-001');
    t.ok('統合 G1: 外された後に持ち主のターンが終わっても、送信待ちのメンバーの項目は保留のままで走り出さない（actorUid も保つ）',
      g1Item?.status === 'paused' && g1Item?.args?.actorUid === MEMBER && g1Item?.args?.actorWorkspace === TENANT && !(await isRunning(sG1)),
      JSON.stringify({ g1Item, running: await isRunning(sG1) }));
    // 組織の会話は、その組織につないだホストでだけ動く。外された後は持ち主の送信も断る
    const g1OwnerAfter = await refuses(admin.cmd('sendMessage', { sessionId: sG1, messageId: 'msg-g1-own-after', prompt: 'echo:owner-after-remove' }));
    await sleep(300);
    const g1HeldAfterOwner = (await admin.cmd('listMessages', { sessionId: sG1 })).find(m => m.id === 'msg-g1-mem-001');
    t.ok('統合 G1 負例: 外した後は持ち主の送信も HOST_NOT_IN_WORKSPACE で断り、メンバー項目は actorUid を保ったまま paused',
      g1OwnerAfter === 'HOST_NOT_IN_WORKSPACE'
      && g1HeldAfterOwner?.status === 'paused' && g1HeldAfterOwner?.args?.actorUid === MEMBER && g1HeldAfterOwner?.args?.actorWorkspace === TENANT,
      JSON.stringify({ g1OwnerAfter, g1HeldAfterOwner }));
    const g7NewSession = await refuses(memWs.cmd('newSession', { backend: 'fake', cwd: scratch }));
    let g7RejoinRefused = false;
    try { await connectBrowserViaRelay({ relayUrl, hostId, hostPublicKey, keyPair: memKey, ticket: await makeMemberTicket(memKey, TENANT, MEMBER) }); }
    catch (e) { g7RejoinRefused = /"reason":"account"/.test(String(e?.message ?? e)); }
    t.ok('統合 G7: 外されたワークスペースのメンバーの接続は 4401 account で閉じられ、newSession も再入場も断られる',
      memConn.closeInfo.closed && memConn.closeInfo.code === 4401 && g7NewSession !== null && g7RejoinRefused,
      JSON.stringify({ closeInfo: memConn.closeInfo, g7NewSession, g7RejoinRefused }));
    t.ok('統合 G3: メンバーの会話で起きた内部の知らせ（シェル終了）のターンも actorUid を引き継ぎ hostRemoved で止まる',
      (await interruptedReason(sG3Shell)) === HOST_REMOVED_REASON && !(await isRunning(sG3Shell)),
      JSON.stringify({ reason: await interruptedReason(sG3Shell), running: await isRunning(sG3Shell) }));
    t.ok('統合 B3: 直接のメンバーのターンは hostRemoved で止まる', (await interruptedReason(sMemDirect)) === HOST_REMOVED_REASON);
    t.ok('統合 B3(a): 送信待ちから走り出したメンバーのターンも hostRemoved で止まる', (await interruptedReason(sQueue)) === HOST_REMOVED_REASON);
    t.ok('統合 B3(b): 委譲の子の完了で起こされたメンバーの依頼元も hostRemoved で止まる', (await interruptedReason(sParentWake)) === HOST_REMOVED_REASON);
    t.ok('統合 B3(b): 親終了後に走っていた委譲の子も hostRemoved で止まり、依頼元を起こさない',
      (await interruptedReason(childSessionId)) === HOST_REMOVED_REASON && !(await isRunning(sParentChild)));
    t.ok('統合 B3: 横で動くオーナーのターンは続く', await isRunning(sOwner));
    t.ok('統合 B3(c): 持ち主のターンが動いている会話にメンバーが送っても、持ち主のターンは続く', await isRunning(sOwnerQueuedByMember));
    t.ok('統合 B3(d): 失敗したメンバーの送信は記録を残さず、後の持ち主のターンは続く', await isRunning(sFailedSend));

    // ---- 7.4) 再開（sessions.resume）: メンバーの再開は actorUid を保ち hostRemoved で止まる・オーナーの再開は actorUid を外し続く
    plus.state.hosts[hostId].workspaces = [{ tenantId: TENANT, kind: 'organization', shared: true }];
    // 再共有すると、新しいメンバー接続の受け入れ時の recheck で「外された」印が解けて再び入れる
    memConn = await connectBrowserViaRelay({ relayUrl, hostId, hostPublicKey, keyPair: memKey, ticket: await makeMemberTicket(memKey, TENANT, MEMBER) });
    memWs = await memConn.openAppWs();

    t.ok('統合 B2(resume): メンバーが resume に actorUid を混ぜて送るとスキーマで断られる',
      (await refuses(memWs.cmd('resume', { sessionId: sMemResume, actorUid: 'spoofed-on-resume' }))) === 'INVALID');
    await memWs.cmd('resume', { sessionId: sMemResume });
    await until(() => isRunning(sMemResume), 10_000, 'メンバーの再開ターンが走り出す');
    const ownerHeldBeforeRetry = (await admin.cmd('listMessages', { sessionId: sOwnerResume })).find(m => m.id === 'msg-or-000002');
    await admin.cmd('messageAction', { sessionId: sOwnerResume, messageId: 'msg-or-000002', action: 'retry' });
    await until(() => isRunning(sOwnerResume), 10_000, 'オーナーの 1 件再送ターンが走り出す');
    const memResumeItem = (await admin.cmd('listMessages', { sessionId: sMemResume })).find(m => m.id === 'msg-mr-000002');
    const ownerResumeItem = (await admin.cmd('listMessages', { sessionId: sOwnerResume })).find(m => m.id === 'msg-or-000002');
    t.ok('統合 B2(resume): メンバーの再開は actorUid=MEMBER を保って戻し、オーナーのまとめ再開では戻さず、1 件再送ではオーナーの項目にする',
      memResumeItem?.args?.actorUid === MEMBER && memResumeItem?.args?.actorWorkspace === TENANT
      && ownerHeldBeforeRetry?.status === 'paused' && ownerHeldBeforeRetry?.args?.actorUid === MEMBER
      && ownerResumeItem?.args?.actorUid === undefined,
      JSON.stringify({ mem: memResumeItem, before: ownerHeldBeforeRetry, owner: ownerResumeItem }));

    // もう一度 TENANT を外す → メンバーが再開した方だけ止まり、オーナーが再開した方は続く
    plus.state.hosts[hostId].workspaces = [];
    await until(async () => (await interruptedReason(sMemResume)) === HOST_REMOVED_REASON, 15_000, 'メンバー再開ターンが hostRemoved で止まる');
    await sleep(250);
    t.ok('統合 B3(resume): メンバーが再開したターンは hostRemoved で止まり、オーナーが再開したターンは続く',
      (await interruptedReason(sMemResume)) === HOST_REMOVED_REASON && await isRunning(sOwnerResume));

    // 後片付け: 残っているオーナーのターンを止めてからサーバーを閉じる
    await admin.cmd('abort', {});
    await gates.open('wake-parent');
    await gates.open('g3-shell');

    // ---- 7.5) B1-8: 同意を外すと、中継を張り直し、新しい host の券に capabilities を載せない（Plus はメンバーを通さなくなる）
    const ticketsBefore = plus.state.tickets.length;
    const offView = await admin.cmd('sharedHostPolicySet', { consent: false });
    await until(async () => plus.state.tickets.slice(ticketsBefore).some(x => x.purpose === 'host')
      && (await admin.cmd('remoteStatus')).links?.plus?.state === 'connected', 15_000, 'B1-8: 同意を外した後の張り直し');
    const offTickets = plus.state.tickets.slice(ticketsBefore).filter(x => x.purpose === 'host');
    t.ok('統合 B1-8: 同意を外すと張り直した host の券に capabilities を載せない',
      offView?.consented === false && offTickets.every(x => x.capabilities === undefined || x.capabilities?.sharedHost !== true), JSON.stringify(offTickets.map(x => x.capabilities ?? null)));
    const lateKey = generateKeyPair();
    const lateErr = await connectBrowserViaRelay({ relayUrl, hostId, hostPublicKey, keyPair: lateKey, ticket: await makeMemberTicket(lateKey) })
      .then(c => { c.close(); return null; }, e => String(e?.message ?? e));
    t.ok('統合 B1-8: 同意を外した後は、メンバーの新しい接続をホストが denied account で断る（券が通っても入れない）',
      /member admit failed: .*"denied".*"account"/.test(lateErr ?? ''), lateErr);
  } finally {
    await otherWs?.close().catch(() => {});
    otherConn?.close();
    await memWs?.close().catch(() => {});
    memConn?.close();
    admin?.close();
    await server?.stop().catch(() => {});
    await relay?.close().catch(() => {});
    await plus?.close().catch(() => {});
  }
}
