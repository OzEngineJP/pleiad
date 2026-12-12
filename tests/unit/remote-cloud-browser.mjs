// クラウドのホストへの Plus ブラウザーの受け入れ。実物の中継と偽の Plus の券で確かめる。
// クラウドでは券を通った新しいブラウザー鍵を確認なしで許可し、ふつうの PC では今までどおり承認の窓へ回す。
import { createBrowserHaltMonitor } from '../../core/remote/browser-halt.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRelay } from '../../relay/server.mjs';
import { createRemoteHost } from '../../core/remote/connector.mjs';
import { createPlusLink } from '../../core/remote/plus-link.mjs';
import { createPlusConfig } from '../../core/plus/config.mjs';
import { createPlusClient } from '../../core/plus/client.mjs';
import { createIdTokenVerifier } from '../../core/plus/verify.mjs';
import { createTicketIssuer, createTicketVerifier, issueTicket, proofFor } from '../../core/plus/tickets.mjs';
import { createPlusRelayAuthz } from '../lib/plus-relay-authz.mjs';
import { plainCipher } from '../../core/secret-store.mjs';
import { startFakePlus } from '../lib/fake-plus.mjs';
import { admitDevice, connectDevice } from '../lib/remote-device.mjs';
import { generateKeyPair } from '../../core/remote/noise.mjs';

export const name = 'remote-cloud-browser';
export const title = 'クラウドのホスト: Plus ブラウザーを券の確かめのあと確認なしで許可する・スマホの券は新しい端末の確認を通った鍵だけ結ぶ';

const UID = 'user-1';
const ORIGIN = 'https://app.pleiad.dev';
const TENANT = '07e2684e-5f8e-4a90-831a-2f63cc0d9823';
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

async function harness({ hostKind, browserHaltOptions = { fetchImpl: async () => Response.json({ v: 1, halted: false }) }, admitLimit, cloud = hostKind === 'cloud' ? { tenantId: TENANT, generation: 1 } : null } = {}) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-cloud-browser-')));
  const dataDir = path.join(scratch, 'data');
  const plus = await startFakePlus();
  const account = { uid: UID, status: 'plus', limits: { hosts: 4, devicesPerHost: 8 }, sync: {} };
  plus.state.accounts[UID] = account;
  const verifier = createIdTokenVerifier({ jwksUrl: plus.jwksUrl, projectId: () => 'test-project' });
  const authz = createPlusRelayAuthz({ verify: token => verifier.verify(token), keysUrl: plus.ticketKeysUrl,
    isBound: async (uid, hostId) => plus.state.hosts[hostId]?.uid === uid });
  const relay = createRelay({ enrollSecret: crypto.randomBytes(32).toString('base64url'), trustProxy: false, logger: () => {}, authz, admitPerMinute: 100 });
  const relayAddr = await relay.listen(0, '127.0.0.1');
  const relayUrl = `http://127.0.0.1:${relayAddr.port}`;
  const remote = createRemoteHost({ dataDir, cipher: plainCipher, target: () => ({ host: '127.0.0.1', port: 1 }), token: 'tok',
    env: {}, backoff: { minMs: 60, maxMs: 200 }, log: () => {}, hostKind, browserHaltOptions });
  await remote.setSettings({ enabled: true, hostName: 'cloud-host', plusConnect: true });
  const identity = await remote.store.identity();
  plus.state.hosts[identity.hostId] = { hostId: identity.hostId, uid: UID, name: 'cloud-host', platform: 'linux',
    publicKey: b64url(identity.publicKey), createdAt: new Date().toISOString() };
  const plusConfig = createPlusConfig({ env: { PLEIAD_PLUS_API: plus.url }, dataDir, appVersion: 'test' });
  const client = createPlusClient({ config: plusConfig, getIdToken: async () => plus.issueIdToken(UID), appVersion: 'test' });
  const session = { snapshot: () => ({ signedIn: true, account }), getIdToken: async () => plus.issueIdToken(UID), client, setHost: () => {}, onChange: () => {} };
  const issuer = createTicketIssuer({ request: (method, p, body) => client.request(method, p, { body }), admission: () => 2 });
  const plusLink = createPlusLink({ session, verifier, issuer, ticketVerifier: createTicketVerifier({ keysUrl: () => plus.ticketKeysUrl }),
    remote, browserOrigin: ORIGIN, log: () => {}, admitLimit, cloud });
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
  const browserTicket = async (keyPair, patch = {}) => {
    const base = await deviceTicket(keyPair);
    const p = JSON.parse(Buffer.from(base.admission.split('.')[1], 'base64url').toString('utf8'));
    return { relay: base.relay,
      admission: forged(base.admission, { deviceKind: 'browser', origin: ORIGIN, tenantId: TENANT, workspaceKind: 'personal', exp: p.iat + 60, ...patch }) };
  };
  const admitBrowser = async (keyPair, { mode = 'admit', patch, ...extra } = {}) => {
    const ticket = await browserTicket(keyPair, patch);
    return admitDevice({ relayUrl, hostId: identity.hostId, hostPublicKey: identity.publicKey, keyPair, ticket,
      plusHello: { ticket: ticket.admission, origin: ORIGIN }, platform: 'browser', name: 'Plus Browser', mode, ...extra });
  };
  // スマホの切符: deviceKind 'phone'。cloudConfirmed は Plus が新しい端末の確認（直近のログイン）を通したときだけ載せる印
  const phoneTicket = async (keyPair, patch = {}) => {
    const base = await deviceTicket(keyPair);
    const p = JSON.parse(Buffer.from(base.admission.split('.')[1], 'base64url').toString('utf8'));
    const cloudClaims = cloud ? { tenantId: cloud.tenantId, cloudGeneration: cloud.generation } : {};
    return { relay: base.relay, admission: forged(base.admission, { deviceKind: 'phone', ...cloudClaims, exp: p.iat + 60, ...patch }) };
  };
  const admitPhone = async (keyPair, { mode = 'admit', patch, platform = 'android', ...extra } = {}) => {
    const ticket = await phoneTicket(keyPair, patch);
    return admitDevice({ relayUrl, hostId: identity.hostId, hostPublicKey: identity.publicKey, keyPair, ticket, platform, name: 'Phone', mode, ...extra });
  };
  /** 券に deviceKind を載せない前の版の Plus の券（デスクトップの端末など）。 */
  const admitPlain = async (keyPair, { mode = 'admit', patch, platform = 'win32', ...extra } = {}) => {
    const base = await deviceTicket(keyPair);
    const ticket = patch ? { relay: base.relay, admission: forged(base.admission, patch) } : base;
    return admitDevice({ relayUrl, hostId: identity.hostId, hostPublicKey: identity.publicKey, keyPair, ticket, platform, name: 'Desktop', mode, ...extra });
  };
  const rows = async () => (await remote.store.devices()).filter(d => d.via === 'plus');
  return { plus, relay, relayUrl, remote, identity, sync, admitBrowser, admitPhone, admitPlain, rows,
    async close() { await relay.close(); await plus.close(); } };
}

export default async function (t) {
  {
    let at = 0, calls = 0;
    const logs = [];
    const halt = () => Response.json({ v: 1, halted: true });
    let reply = halt;
    const monitor = createBrowserHaltMonitor({ now: () => at, log: line => logs.push(line), cancelPending() {},
      fetchImpl: async () => { calls++; return reply(); } });
    const results = await Promise.all([monitor.check(), monitor.check()]);
    at = 29_999;
    t.ok('同時の確認と 30 秒未満の確認は同じ結果を使う', results.every(Boolean) && await monitor.check() && calls === 1);
    for (const [label, bad] of [
      ['通信失敗', () => { throw new Error(); }],
      ['時間切れ', () => { throw new DOMException('timeout', 'TimeoutError'); }],
      ['200 以外', () => Response.json({ v: 1, halted: true }, { status: 201 })],
      ['不正な JSON', () => new Response('{')],
      ['未知の版', () => Response.json({ v: 2, halted: true })],
      ['真偽値でない', () => Response.json({ v: 1, halted: 'true' })],
      ['解除', () => Response.json({ v: 1, halted: false })],
    ]) {
      reply = bad;
      at += 30_000;
      t.ok(label + ' なら前回停止していても通す', !await monitor.check());
      reply = halt;
      at += 30_000;
      await monitor.check();
    }
    t.ok('解除の記録は明示的な解除だけ', logs.filter(line => line.endsWith('cleared')).length === 1);
  }
  {
    let reads = 0;
    const h = await harness({ hostKind: 'cloud', browserHaltOptions: {
      fetchImpl: async () => { reads++; return Response.json({ v: 1, halted: true }); },
    } });
    try {
      const phone = await h.admitPhone(generateKeyPair(), { patch: { cloudConfirmed: true } });
      const pc = await h.admitPlain(generateKeyPair());
      t.ok('スマホ・PC では印を読まない', reads === 0 && Boolean(phone.deviceId) && pc.reason !== 'browser_halted');
      const result = await h.admitBrowser(generateKeyPair());
      t.ok('クラウドも停止中はブラウザーを自動承認しない', reads === 1 && result.reason === 'browser_halted');
    } finally { await h.close(); }
  }
  // ---- クラウドのホスト: 券を通った新しいブラウザー鍵は確認なしで入る。別のアカウントと上限は断る
  {
    const h = await harness({ hostKind: 'cloud' });
    try {
      const keyPair = generateKeyPair();
      const first = await within(h.admitBrowser(keyPair), 15_000, 'クラウドのブラウザー受け入れ');
      const devices = await h.remote.store.devices();
      const row = devices.find(d => d.id === first?.deviceId);
      t.ok('クラウド: 新しいブラウザー鍵が mode admit のまま許可される（token は出さない）',
        Boolean(first?.deviceId) && !first.denied && !first.token && row?.platform === 'browser' && row?.approvedBy === 'host', JSON.stringify(first));
      t.ok('クラウド: 承認の窓には出さない', (await h.remote.status()).pairing.requests.length === 0);
      const again = await within(h.admitBrowser(keyPair), 15_000, '同じブラウザー鍵の受け入れ');
      t.ok('クラウド: 許可した鍵は同じ端末で入り直せる', again?.deviceId === first.deviceId && (await h.remote.store.devices()).filter(d => d.platform === 'browser').length === 1);

      const wrong = await h.admitBrowser(generateKeyPair(), { patch: { uid: 'user-2' } });
      t.ok('クラウド: 別のアカウントの券は denied account（登録しない）', wrong?.denied === true && wrong?.reason === 'account'
        && (await h.remote.store.devices()).filter(d => d.platform === 'browser').length === 1, JSON.stringify(wrong));

      h.plus.state.accounts[UID].limits = { hosts: 4, devicesPerHost: 1 };
      await h.sync(h.plus.state.accounts[UID].limits);
      const full = await h.admitBrowser(generateKeyPair());
      t.ok('クラウド: 台数の上限は自動許可でも守る（denied devices）', full?.denied === true && full?.reason === 'devices', JSON.stringify(full));
    } finally { await h.close(); }
  }

  // ---- 同時に来た新しい鍵でも、台数の上限（空きが 1 台）を超えて許可しない（台数を数えてから記録するまでを 1 件ずつにする）
  {
    const h = await harness({ hostKind: 'cloud' });
    try {
      h.plus.state.accounts[UID].limits = { hosts: 4, devicesPerHost: 1 };
      await h.sync(h.plus.state.accounts[UID].limits);
      const both = await within(Promise.all([h.admitBrowser(generateKeyPair()), h.admitBrowser(generateKeyPair())]), 20_000, '同時の 2 台');
      const admittedNow = both.filter(r => r?.deviceId && !r.denied).length;
      const refusedNow = both.filter(r => r?.denied === true && r.reason === 'devices').length;
      t.ok('クラウド: 空きが 1 台のとき、同時に来た 2 つの新しい鍵のうち許可されるのは 1 台だけ（もう 1 台は denied devices）',
        admittedNow === 1 && refusedNow === 1 && (await h.rows()).length === 1, JSON.stringify(both));
    } finally { await h.close(); }
  }

  // ---- 1 時間の回数の上限も自動許可で守る
  {
    const h = await harness({ hostKind: 'cloud', admitLimit: 0 });
    try {
      const limited = await h.admitBrowser(generateKeyPair());
      t.ok('クラウド: 1 時間の申し込みの上限は自動許可でも守る（denied rate）', limited?.denied === true && limited?.reason === 'rate', JSON.stringify(limited));
    } finally { await h.close(); }
  }

  // ---- クラウドのホスト: スマホの切符は、新しい端末の確認を通った鍵だけ新しく結ぶ
  {
    const h = await harness({ hostKind: 'cloud' });
    try {
      // 今の利用者の端末（deviceKind の無い前の版の券）は今までどおり新しい鍵でも入る
      const desktop = generateKeyPair();
      const first = await within(h.admitPlain(desktop), 15_000, '承認済みの端末の受け入れ');
      t.ok('クラウド: deviceKind の無い券の新しい鍵は今までどおり自動で許可される（切らない）',
        Boolean(first?.deviceId) && Boolean(first.token) && !first.denied, JSON.stringify(first));
      const before = await h.rows();

      // 確かめていない端末: 確認の印の無いスマホの券では結べない
      const phone = generateKeyPair();
      const bare = await within(h.admitPhone(phone), 15_000, '確認なしのスマホ');
      t.ok('クラウド: 確認の印の無いスマホの新しい鍵は denied approval（端末も承認の窓も作らない）',
        bare?.denied === true && bare?.reason === 'approval' && !bare.token
        && (await h.rows()).length === before.length && (await h.remote.status()).pairing.requests.length === 0, JSON.stringify(bare));
      const asked = await h.admitPhone(phone, { mode: 'pair' });
      t.ok('クラウド: 人が選んだつなぎ（pair）でも、確認の印が無ければ denied approval',
        asked?.denied === true && asked?.reason === 'approval' && (await h.rows()).length === before.length, JSON.stringify(asked));
      for (const bad of [false, 'true', 1, null]) {
        const odd = await h.admitPhone(phone, { patch: { cloudConfirmed: bad } });
        t.ok(`クラウド: cloudConfirmed が ${JSON.stringify(bad)} のスマホの新しい鍵は denied approval`,
          odd?.denied === true && odd?.reason === 'approval' && (await h.rows()).length === before.length, JSON.stringify(odd));
      }
      // ブラウザーの券の印を借りても、スマホの券にならない（platform と deviceKind がずれる）
      const mismatch = await h.admitPhone(phone, { platform: 'browser', patch: { cloudConfirmed: true } });
      t.ok('クラウド: platform が browser のスマホの券は denied account',
        mismatch?.denied === true && mismatch?.reason === 'account' && (await h.rows()).length === before.length, JSON.stringify(mismatch));
      const unknownKind = await h.admitPhone(phone, { patch: { deviceKind: 'tablet', cloudConfirmed: true } });
      t.ok('クラウド: 知らない deviceKind の券は denied account',
        unknownKind?.denied === true && unknownKind?.reason === 'account' && (await h.rows()).length === before.length, JSON.stringify(unknownKind));
      const stale = await h.admitPhone(phone, { patch: { cloudConfirmed: true, exp: Math.floor(Date.now() / 1000) + 3600 } });
      t.ok('クラウド: 期限が 60 秒より長いスマホの券は denied account（確認済みの券を長く使わせない）',
        stale?.denied === true && stale?.reason === 'account' && (await h.rows()).length === before.length, JSON.stringify(stale));
      const other = await h.admitPhone(phone, { patch: { cloudConfirmed: true, uid: 'user-2' } });
      t.ok('クラウド: 別のアカウントのスマホの券は確認の印があっても denied account',
        other?.denied === true && other?.reason === 'account' && (await h.rows()).length === before.length, JSON.stringify(other));

      const wrongTenant = await h.admitPhone(phone, { patch: { cloudConfirmed: true, tenantId: '11111111-1111-4111-8111-111111111111' } });
      t.ok('クラウド: 別の tenantId のスマホの券は denied account',
        wrongTenant?.denied === true && wrongTenant?.reason === 'account' && (await h.rows()).length === before.length, JSON.stringify(wrongTenant));

      const wrongGen = await h.admitPhone(phone, { patch: { cloudConfirmed: true, cloudGeneration: 2 } });
      t.ok('クラウド: 別の cloudGeneration のスマホの券は denied account',
        wrongGen?.denied === true && wrongGen?.reason === 'account' && (await h.rows()).length === before.length, JSON.stringify(wrongGen));

      // 確認の印のあるスマホの券: 新しい鍵を結ぶ
      const ok = await within(h.admitPhone(phone, { patch: { cloudConfirmed: true } }), 15_000, '確認済みのスマホ');
      const row = (await h.rows()).find(d => d.id === ok?.deviceId);
      t.ok('クラウド: 確認の印のあるスマホの新しい鍵は許可され、中継用トークンが出る',
        Boolean(ok?.deviceId) && Boolean(ok.token) && !ok.denied && row?.platform === 'android' && row?.approvedBy === 'host', JSON.stringify(ok));
      // 結んだ鍵は、印の無い券でも入り直せる（確認は新しい鍵のときだけ）
      const again = await within(h.admitPhone(phone), 15_000, '結んだスマホの入り直し');
      t.ok('クラウド: 結んだスマホの鍵は確認の印が無くても入り直せる（同じ端末のまま）',
        again?.deviceId === ok.deviceId && Boolean(again.token) && !again.denied, JSON.stringify(again));
      // 今の利用者の端末は、スマホの券の導入の前後で切れない
      const desktopAgain = await within(h.admitPlain(desktop), 15_000, '承認済みの端末の入り直し');
      t.ok('クラウド: 承認済みの端末は、スマホの券の確認を足した後も同じ端末で入り直せる',
        desktopAgain?.deviceId === first.deviceId && Boolean(desktopAgain.token) && !desktopAgain.denied, JSON.stringify(desktopAgain));
      const asPhone = await within(h.admitPhone(desktop), 15_000, '承認済みの鍵をスマホの券で');
      t.ok('クラウド: 承認済みの鍵はスマホの券（印なし）でも許可済みとして通る',
        Boolean(asPhone?.deviceId) && Boolean(asPhone.token) && !asPhone.denied, JSON.stringify(asPhone));
      const unmarked = await h.admitPlain(generateKeyPair(), { patch: { cloudConfirmed: false } });
      t.ok('クラウド: deviceKind の無い券は cloudConfirmed が false でも今までどおり新しい鍵を許可する（互換）',
        Boolean(unmarked?.deviceId) && !unmarked.denied, JSON.stringify(unmarked));
    } finally { await h.close(); }
  }

  // ---- ふつうの PC: 確認の印があっても自動では許可しない（承認の窓か断る）
  {
    const h = await harness();
    try {
      const phone = generateKeyPair();
      const marked = await h.admitPhone(phone, { patch: { cloudConfirmed: true } });
      t.ok('PC: 確認の印のあるスマホの新しい鍵も mode admit は denied approval（窓を出さず、結ばない）',
        marked?.denied === true && marked?.reason === 'approval' && (await h.rows()).length === 0
        && (await h.remote.status()).pairing.requests.length === 0, JSON.stringify(marked));
    } finally { await h.close(); }
  }

  // ---- ふつうの PC: 裏のつなぎ直しは断り、人が選んだつなぎは承認の窓へ回す
  {
    const h = await harness();
    try {
      const keyPair = generateKeyPair();
      const quiet = await h.admitBrowser(keyPair);
      t.ok('PC: 新しいブラウザー鍵の mode admit は denied approval（窓を出さない）',
        quiet?.denied === true && quiet?.reason === 'approval' && (await h.remote.status()).pairing.requests.length === 0, JSON.stringify(quiet));
      let shown = null;
      const pending = h.admitBrowser(keyPair, { mode: 'pair', onCode: code => { shown = code; } });
      pending.catch(() => {});
      const req = await until(async () => (await h.remote.status()).pairing.requests.find(r => r.via === 'plus'), 10_000, '承認の窓に出る');
      await until(() => shown, 5000, '確認コード');
      await h.remote.approve(req.id);
      const approved = await within(pending, 15_000, 'PC の承認の答え');
      t.ok('PC: 人が選んだつなぎは承認の窓を通り、許可で入る', Boolean(approved?.deviceId) && req.platform === 'browser' && req.code === shown,
        JSON.stringify(approved?.denied ? approved : approved?.deviceId));
    } finally { await h.close(); }
  }

  // ---- fake-plus の cloud-ticket と cloud-relay-ticket: 結び付け → 切断 → 6 分後のつなぎ直しまで通す
  {
    const h = await harness({ hostKind: 'cloud', cloud: { tenantId: TENANT, generation: 1 } });
    try {
      h.plus.state.cloudPhoneTickets = true;
      h.plus.state.cloudHosts[TENANT] = {
        hostId: h.identity.hostId,
        relay_host_id: h.identity.hostId,
        relay_public_key: b64url(h.identity.publicKey),
        uid: UID,
        generation: 1,
        workspaceKind: 'org',
        members: { [UID]: { status: 'active', role: 'owner' } },
        state: 'running',
      };
      const postCloud = async (idToken, endpoint, body) => {
        const res = await fetch(`${h.plus.url}${endpoint}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${idToken}`, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
        return { status: res.status, headers: res.headers, body: await res.json().catch(() => null) };
      };
      const takeCloudTicket = async (idToken, kind, keyPair) => {
        const base = `/v1/tenants/${TENANT}/hosts/${h.identity.hostId}/${kind}`;
        const ch = await postCloud(idToken, `${base}/challenge`, {
          publicKey: b64url(keyPair.publicKey), deviceKind: 'phone', deviceId: '00000000-0000-4000-8000-000000000001',
        });
        if (ch.status !== 200) return ch;
        const proof = proofFor({
          privateKey: keyPair.privateKey, hostId: h.identity.hostId,
          nonce: ch.body.nonce, serverPublicKey: ch.body.serverPublicKey, purpose: 'device',
        });
        return postCloud(idToken, base, kind === 'cloud-ticket'
          ? { challengeId: ch.body.challengeId, proof, deviceKind: 'phone', deviceId: '00000000-0000-4000-8000-000000000001' }
          : { challengeId: ch.body.challengeId, proof });
      };

      const kp = generateKeyPair();
      const freshToken = h.plus.issueIdToken(UID);
      const pairRes = await takeCloudTicket(freshToken, 'cloud-ticket', kp);
      t.ok('cloud-ticket: 直近のログインで relay と admission が出る',
        pairRes.status === 200 && Boolean(pairRes.body?.relay) && Boolean(pairRes.body?.admission), JSON.stringify(pairRes));

      const creds = await within(admitDevice({
        relayUrl: h.relayUrl,
        hostId: h.identity.hostId, hostPublicKey: h.identity.publicKey, keyPair: kp,
        ticket: pairRes.body, platform: 'android', name: 'Cloud Phone', mode: 'pair',
      }), 15_000, 'cloud-ticket でスマホを結び付ける');
      t.ok('cloud-ticket でスマホが承認なしに結ばれる', Boolean(creds?.deviceId) && Boolean(creds?.token) && !creds.denied, JSON.stringify(creds));

      const firstRelay = await takeCloudTicket(freshToken, 'cloud-relay-ticket', kp);
      t.ok('cloud-relay-ticket: 初回接続用に relay だけ出る（admission は無い）',
        firstRelay.status === 200 && Boolean(firstRelay.body?.relay) && firstRelay.body.admission === undefined, JSON.stringify(firstRelay));
      const d1 = await within(connectDevice(creds, { extraHeaders: { 'x-pleiad-ticket': firstRelay.body.relay } }), 15_000, 'cloud-relay-ticket 初回接続');
      t.ok('cloud-relay-ticket で 1 回目の接続が通る', Boolean(d1?.hello), JSON.stringify(d1?.hello));
      d1.close();

      // 6 分後（auth_time が 360 秒前）: 本物と同じく、どちらの券でも最近のログインが要る
      const oldToken = h.plus.issueIdToken(UID, { auth_time: Math.floor(Date.now() / 1000) - 360 });
      const blockedPair = await takeCloudTicket(oldToken, 'cloud-ticket', kp);
      const blockedRelay = await takeCloudTicket(oldToken, 'cloud-relay-ticket', kp);
      t.ok('6 分後の cloud-ticket / cloud-relay-ticket はどちらも 403 reauth_required で止まる',
        blockedPair.status === 403 && blockedPair.body?.error?.code === 'reauth_required'
          && blockedRelay.status === 403 && blockedRelay.body?.error?.code === 'reauth_required',
        JSON.stringify({ pair: blockedPair, relay: blockedRelay }));

      const reconnectRelay = await takeCloudTicket(freshToken, 'cloud-relay-ticket', kp);
      const d2 = await within(connectDevice(creds, { extraHeaders: { 'x-pleiad-ticket': reconnectRelay.body.relay } }), 15_000, '再認証後の再接続');
      t.ok('最近のログインなら cloud-relay-ticket でクラウドのホストへつなぎ直せる', Boolean(d2?.hello), JSON.stringify(d2?.hello));
      d2.close();

      // 個人ワークスペースと組織のメンバーは cloud-relay-ticket を使えず、切り替え前のアプリに update を促す材料になる
      const personalCloud = { ...h.plus.state.cloudHosts[TENANT], workspaceKind: 'personal', members: undefined };
      h.plus.state.cloudHosts[TENANT] = personalCloud;
      const personalRelay = await takeCloudTicket(freshToken, 'cloud-relay-ticket', kp);
      h.plus.state.cloudHosts[TENANT] = { ...personalCloud, workspaceKind: 'org', members: { [UID]: { status: 'active', role: 'member' } } };
      const memberRelay = await takeCloudTicket(freshToken, 'cloud-relay-ticket', kp);
      t.ok('個人ワークスペースと組織のメンバーの cloud-relay-ticket は 403 cloud_phone_unsupported',
        personalRelay.status === 403 && personalRelay.body?.error?.message === 'cloud_phone_unsupported'
          && memberRelay.status === 403 && memberRelay.body?.error?.message === 'cloud_phone_unsupported',
        JSON.stringify({ personalRelay, memberRelay }));
      h.plus.state.cloudHosts[TENANT] = { ...personalCloud, workspaceKind: 'org', members: { [UID]: { status: 'active', role: 'guest' } } };
      const guestRelay = await takeCloudTicket(freshToken, 'cloud-relay-ticket', kp);
      t.ok('組織のゲストは 403 cloud_host_role で断られる',
        guestRelay.status === 403 && guestRelay.body?.error?.message === 'cloud_host_role', JSON.stringify(guestRelay));
      h.plus.state.cloudHosts[TENANT] = { ...personalCloud, workspaceKind: 'org', members: { [UID]: { status: 'active', role: 'owner' } } };

      // 止まったクラウドのホストへのつなぎ直し: 本物の Plus（ランナーの change()）と同じく停止時は relay_host_id を消す（relay_public_key は残る）。
      // それでも relay_public_key から引いて 404（removed）ではなく 503 cloud_host_not_running + Retry-After を返し、起動後は再接続できる
      Object.assign(h.plus.state.cloudHosts[TENANT], { state: 'stopped', relay_host_id: null, hostId: null });
      const stoppedInspect = await fetch(`${h.plus.url}/v1/tenants/${TENANT}/cloud-host`, {
        headers: { authorization: `Bearer ${oldToken}` },
      }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }));
      t.ok('止まったクラウドのホストの inspect は 200 stopped で relayHostId を載せない',
        stoppedInspect.status === 200 && stoppedInspect.body?.state === 'stopped' && stoppedInspect.body?.relayHostId === undefined,
        JSON.stringify(stoppedInspect));
      const stoppedRelay = await takeCloudTicket(freshToken, 'cloud-relay-ticket', kp);
      t.ok('止まったクラウドのホスト（relay_host_id なし）の cloud-relay-ticket は 404 ではなく 503 cloud_host_not_running（Retry-After 付き）',
        stoppedRelay.status === 503 && stoppedRelay.body?.error?.code === 'cloud_host_not_running'
          && Boolean(stoppedRelay.headers.get('retry-after')), JSON.stringify({ status: stoppedRelay.status, body: stoppedRelay.body }));
      Object.assign(h.plus.state.cloudHosts[TENANT], { state: 'starting', relay_host_id: null, hostId: null });
      const startingInspect = await fetch(`${h.plus.url}/v1/tenants/${TENANT}/cloud-host`, {
        headers: { authorization: `Bearer ${oldToken}` },
      }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }));
      t.ok('起動中のクラウドのホストの inspect は本物と同じ 202 starting で relayHostId を載せない',
        startingInspect.status === 202 && startingInspect.body?.state === 'starting' && startingInspect.body?.relayHostId === undefined,
        JSON.stringify(startingInspect));
      const startingRelay = await takeCloudTicket(freshToken, 'cloud-relay-ticket', kp);
      t.ok('起動中のクラウドのホスト（relay_host_id なし）も 503 cloud_host_not_running を返す',
        startingRelay.status === 503 && startingRelay.body?.error?.code === 'cloud_host_not_running',
        JSON.stringify({ status: startingRelay.status, body: startingRelay.body }));
      h.plus.state.cloudHosts[TENANT].revoked = true;
      const revokedRelay = await takeCloudTicket(freshToken, 'cloud-relay-ticket', kp);
      t.ok('失効したクラウドのホストは 503 ではなく本文の無い 404 を返す（unknown host）',
        revokedRelay.status === 404 && revokedRelay.body === null,
        JSON.stringify({ status: revokedRelay.status, body: revokedRelay.body }));
      h.plus.state.cloudHosts[TENANT].revoked = false;
      Object.assign(h.plus.state.cloudHosts[TENANT], { state: 'running', relay_host_id: h.identity.hostId, hostId: h.identity.hostId });
      const resumedRelay = await takeCloudTicket(freshToken, 'cloud-relay-ticket', kp);
      const d3 = await within(connectDevice(creds, { extraHeaders: { 'x-pleiad-ticket': resumedRelay.body.relay } }), 15_000, '停止後の再起動で再接続');
      t.ok('クラウドのホストが再び running になれば cloud-relay-ticket でつなぎ直せる', Boolean(d3?.hello), JSON.stringify(d3?.hello));
      d3.close();

      // 鍵を知らないスマホが、受け入れの切符なし（中継の切符だけ）で hello を送ると update_required で断られる（plus-link.mjs）
      const beforeRows = (await h.rows()).length;
      const strangerKp = generateKeyPair();
      const strangerRelay = await takeCloudTicket(freshToken, 'cloud-relay-ticket', strangerKp);
      t.ok('知らない鍵でも中継の切符だけは取れる（admission は無い）',
        strangerRelay.status === 200 && Boolean(strangerRelay.body?.relay) && strangerRelay.body.admission === undefined, JSON.stringify(strangerRelay));
      const noAdmission = await within(admitDevice({
        relayUrl: h.relayUrl,
        hostId: h.identity.hostId, hostPublicKey: h.identity.publicKey, keyPair: strangerKp,
        ticket: strangerRelay.body, platform: 'android', name: 'Stranger Phone', mode: 'pair',
      }), 15_000, '受け入れ切符なしの hello');
      t.ok('鍵を知らないスマホが受け入れ切符なし（中継の切符だけ）で hello を送ると denied update_required（登録しない）',
        noAdmission?.denied === true && noAdmission?.reason === 'update_required'
          && (await h.rows()).length === beforeRows && (await h.remote.status()).pairing.requests.length === 0,
        JSON.stringify(noAdmission));
    } finally { await h.close(); }
  }
}
