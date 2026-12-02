// クラウドのホストへの Plus ブラウザーの受け入れ。実物の中継と偽の Plus の券で確かめる。
// クラウドでは券を通った新しいブラウザー鍵を確認なしで許可し、ふつうの PC では今までどおり承認の窓へ回す。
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
import { createTicketIssuer, createTicketVerifier, issueTicket } from '../../core/plus/tickets.mjs';
import { createPlusRelayAuthz } from '../lib/plus-relay-authz.mjs';
import { plainCipher } from '../../core/secret-store.mjs';
import { startFakePlus } from '../lib/fake-plus.mjs';
import { admitDevice } from '../lib/remote-device.mjs';
import { generateKeyPair } from '../../core/remote/noise.mjs';

export const name = 'remote-cloud-browser';
export const title = 'クラウドのホスト: Plus ブラウザーを券の確かめのあと確認なしで許可する';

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

async function harness({ hostKind, admitLimit } = {}) {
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
    env: {}, backoff: { minMs: 60, maxMs: 200 }, log: () => {}, hostKind });
  await remote.setSettings({ enabled: true, hostName: 'cloud-host', plusConnect: true });
  const identity = await remote.store.identity();
  plus.state.hosts[identity.hostId] = { hostId: identity.hostId, uid: UID, name: 'cloud-host', platform: 'linux',
    publicKey: b64url(identity.publicKey), createdAt: new Date().toISOString() };
  const plusConfig = createPlusConfig({ env: { AGENT_HOST_PLUS_API: plus.url }, dataDir, appVersion: 'test' });
  const client = createPlusClient({ config: plusConfig, getIdToken: async () => plus.issueIdToken(UID), appVersion: 'test' });
  const session = { snapshot: () => ({ signedIn: true, account }), getIdToken: async () => plus.issueIdToken(UID), client, setHost: () => {}, onChange: () => {} };
  const issuer = createTicketIssuer({ request: (method, p, body) => client.request(method, p, { body }), admission: () => 2 });
  const plusLink = createPlusLink({ session, verifier, issuer, ticketVerifier: createTicketVerifier({ keysUrl: () => plus.ticketKeysUrl }),
    remote, browserOrigin: ORIGIN, log: () => {}, admitLimit });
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
  return { plus, relay, remote, sync, admitBrowser,
    async close() { await relay.close(); await plus.close(); } };
}

export default async function (t) {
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

  // ---- 1 時間の回数の上限も自動許可で守る
  {
    const h = await harness({ hostKind: 'cloud', admitLimit: 0 });
    try {
      const limited = await h.admitBrowser(generateKeyPair());
      t.ok('クラウド: 1 時間の申し込みの上限は自動許可でも守る（denied rate）', limited?.denied === true && limited?.reason === 'rate', JSON.stringify(limited));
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
}
