// ホストの鍵（hostId）をログインするアカウントごとに持つ（core/remote/host-accounts.mjs・docs/specs/remote-relay.md）。
// 置き場だけの確かめ・途中で落ちたとき・実物の中継に端末をつなぐ確かめ・fake の Plus への登録の確かめ。
// LLM も外のネットワークも使わない。鍵の値は出力しない。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import { createRelay } from '../../relay/server.mjs';
import { createRemoteHost } from '../../core/remote/connector.mjs';
import { createRemoteStore } from '../../core/remote/devices.mjs';
import { createSharedHostPolicy } from '../../core/remote/shared-host-policy.mjs';
import { createPlusConfig } from '../../core/plus/config.mjs';
import { createPlusClient } from '../../core/plus/client.mjs';
import { createPlusHost } from '../../core/plus/hosts.mjs';
import { plainCipher } from '../../core/secret-store.mjs';
import { generateKeyPair, hostIdFor } from '../../core/remote/noise.mjs';
import { connectDevice } from '../lib/remote-device.mjs';
import { startFakePlus } from '../lib/fake-plus.mjs';

export const name = 'host-key-accounts';
export const title = 'ホストの鍵はアカウントごと: A → B → A で hostId が戻る・B の間は A の端末がつながらない・1 人なら変わらない・途中で落ちても鍵が残る';

const A = 'uid-account-a';
const B = 'uid-account-b';
const C = 'uid-account-c';
const SECRET = crypto.randomBytes(32).toString('base64url');
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms, label) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`${label} が ${ms}ms で満たされない`);
    await sleep(30);
  }
}
const rejects = p => p.then(v => { v.close(); return null; }, e => e);

function deviceRecord({ name = 'phone', via = 'own', uid, createdAt = new Date().toISOString() } = {}) {
  const keyPair = generateKeyPair();
  const token = crypto.randomBytes(32);
  return {
    keyPair, token: token.toString('base64url'),
    record: {
      id: `d${crypto.randomBytes(12).toString('base64url')}`, name, platform: 'android', app: 'test',
      publicKey: keyPair.publicKey.toString('base64url'),
      tokenHash: crypto.createHash('sha256').update(token).digest('hex'),
      createdAt, lastSeenAt: null, via,
      ...(via === 'plus' ? { plusUid: uid, approvedBy: 'host', approvedAt: createdAt } : {}),
    },
  };
}

/** 前の版が置いた鍵（remote/secrets.json の hostKey だけ。account.json は無い） */
async function seedLegacyKey(dataDir) {
  const kp = generateKeyPair();
  await fs.mkdir(path.join(dataDir, 'remote'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'remote', 'secrets.json'), JSON.stringify({ version: 1, entries: {
    hostKey: { enc: 'plain', data: JSON.stringify(kp.privateKey.toString('base64url')), at: new Date().toISOString() },
  } }));
  return hostIdFor(kp.publicKey);
}

const hostIdOf = async store => (await store.identity()).hostId;
const names = async store => (await store.devices()).map(d => d.name).sort().join();
const accountFile = dataDir => path.join(dataDir, 'remote', 'account.json');
const readAccount = async dataDir => JSON.parse(await fs.readFile(accountFile(dataDir), 'utf8'));

/** account.json の書き換えだけを失敗させて fn を走らせ、中身を元へ戻す（書き換えの直前に落ちたのと同じ置き場が残る） */
async function dieBeforeAccountWrite(dataDir, fn) {
  const file = accountFile(dataDir);
  const before = await fs.readFile(file, 'utf8').catch(() => null);
  await fs.rm(file, { force: true });
  await fs.mkdir(file, { recursive: true });
  try { return await fn().then(() => null, e => e); }
  finally {
    await fs.rm(file, { recursive: true, force: true });
    if (before !== null) await fs.writeFile(file, before);
  }
}

async function storeChecks(t, scratch) {
  const dataDir = path.join(scratch, 'store');
  const legacyId = await seedLegacyKey(dataDir);
  let store = createRemoteStore({ dataDir });
  const reopen = () => { store = createRemoteStore({ dataDir }); return store; };

  t.ok('前の版の鍵のファイルはそのまま読める（hostId が同じ・account.json は作らない）',
    await hostIdOf(store) === legacyId && await fs.stat(accountFile(dataDir)).then(() => false, () => true));
  const paired = deviceRecord({ name: 'a-phone' });
  await store.addDevice(paired.record);

  t.ok('最初にログインした人が今の鍵を引き受ける（使う鍵は替わらない）', await store.switchesKey(A) === false);
  await store.useAccount(A);
  t.ok('引き受けても hostId も端末一覧も変わらない',
    await hostIdOf(store) === legacyId && await names(store) === 'a-phone' && (await readAccount(dataDir)).owner === A);
  await store.useAccount(null);
  t.ok('ログアウトでは変えない', store.account() === A && await hostIdOf(store) === legacyId);
  t.ok('起動し直しても同じ', await hostIdOf(reopen()) === legacyId && store.account() === A);

  t.ok('別の人は使う鍵が替わる', await store.switchesKey(B) === true);
  await store.useAccount(B);
  const bId = await hostIdOf(store);
  t.ok('新しい人には新しい鍵と空の端末一覧', bId !== legacyId && await names(store) === '' && store.policyDir() !== dataDir);
  await store.addDevice(deviceRecord({ name: 'b-phone' }).record);
  t.ok('起動し直しても B の鍵', await hostIdOf(reopen()) === bId);
  await store.useAccount(A);
  t.ok('A → B → A で hostId が元に戻り、端末一覧も A のもの', await hostIdOf(store) === legacyId && await names(store) === 'a-phone' && store.policyDir() === dataDir);
  await store.useAccount(B);
  t.ok('B が戻ると B の鍵', await hostIdOf(store) === bId && await names(store) === 'b-phone');
  await store.useAccount(C);
  const cId = await hostIdOf(store);
  t.ok('3 人目も別の鍵', cId !== legacyId && cId !== bId);

  await store.useAccount(B);
  const bNew = (await store.regenerateIdentity()).hostId;
  await store.useAccount(A);
  t.ok('作り直し（つなぎ直す）は今のアカウントの鍵だけを替える', bNew !== bId && await hostIdOf(store) === legacyId);
  await store.useAccount(B);
  t.ok('作り直した鍵は残る', await hostIdOf(reopen()) === bNew);

  // ---- 途中で落ちても鍵が残る
  await store.useAccount(A);
  const failed = await dieBeforeAccountWrite(dataDir, () => store.useAccount('uid-account-d'));
  t.ok('切り替えの書き換えに失敗しても、前の人の鍵をこの起動では使わない', failed !== null && await hostIdOf(store) !== legacyId);
  reopen();
  t.ok('起動し直すと前の覚えのままで、A の鍵が残っている', store.account() === A && await hostIdOf(store) === legacyId && await names(store) === 'a-phone');
  await store.useAccount(B);
  t.ok('ほかの人の鍵も残っている', await hostIdOf(store) === bNew);

  // ---- 読めない account.json では、誰の鍵も使わない
  const saved = await fs.readFile(accountFile(dataDir), 'utf8');
  await fs.writeFile(accountFile(dataDir), '{broken');
  const broken = createRemoteStore({ dataDir });
  t.ok('account.json が読めないときは鍵も端末一覧も出さない（前の版の場所へ倒さない）',
    await broken.identity().then(() => false, () => true) && await broken.devices().then(() => false, () => true) && broken.policyDir() !== dataDir);
  await fs.writeFile(accountFile(dataDir), saved);
}

/** host_taken（今の鍵がほかのアカウントの物）: 鍵は持ち主に残す */
async function releaseChecks(t, scratch) {
  const dataDir = path.join(scratch, 'release');
  const legacyId = await seedLegacyKey(dataDir);
  let store = createRemoteStore({ dataDir });
  await store.addDevice(deviceRecord({ name: 'a-phone', createdAt: '2026-01-01T00:00:00.000Z' }).record);
  const publicKey = (await store.identity()).publicKey.toString('base64url');
  await store.useAccount(B);   // 前の版でログアウトしていた PC に、別の人が最初にログインした
  await store.addDevice(deviceRecord({ name: 'b-phone' }).record);
  const policy = createSharedHostPolicy({ dataDir, dir: () => store.policyDir() });
  await policy.setConsent(true);

  const failed = await dieBeforeAccountWrite(dataDir, () => store.releaseKey());
  store = createRemoteStore({ dataDir });
  t.ok('鍵を返す途中で落ちても、元の鍵は残る', failed !== null && await hostIdOf(store) === legacyId);

  t.ok('返却の保存に失敗したら、端末と共有の同意も残る',
    await names(store) === 'a-phone,b-phone' && createSharedHostPolicy({ dataDir }).consented());

  // 端末を片付けた後で同意の読み込みに失敗させる。
  const policyFile = path.join(dataDir, 'shared-host.json');
  await fs.rename(policyFile, policyFile + '.saved');
  await fs.mkdir(policyFile);
  t.ok('片付けの途中で止まっても返却は確定する', await store.releaseKey() === true && Boolean((await readAccount(dataDir)).claimedAt));
  await store.useAccount(A);
  const blocked = await store.restoreKey(A, [{ hostId: legacyId, publicKey }]).then(() => false, () => true);
  t.ok('本人の台帳に一致しても片付けが済むまで旧鍵には戻らない', blocked && await hostIdOf(store) !== legacyId);
  await store.useAccount(B);
  await fs.rmdir(policyFile);
  await fs.rename(policyFile + '.saved', policyFile);
  const bId = await hostIdOf(store);
  t.ok('返したあと、今の人は新しい鍵と空の端末一覧', bId !== legacyId && await names(store) === '');
  t.ok('起動し直しても、返した鍵を引き受け直さない', await hostIdOf(createRemoteStore({ dataDir })) === bId);
  store = createRemoteStore({ dataDir });
  await store.useAccount(B);
  await store.useAccount(B);
  t.ok('再起動後に片付けが完了し、同じ人の見直しでは戻らない', await hostIdOf(store) === bId && (await readAccount(dataDir)).claimedAt === null);
  await store.useAccount(C);
  t.ok('第三者は返却済みの鍵も端末も引き受けない', await hostIdOf(store) !== legacyId && await names(store) === '');
  await store.useAccount(A);
  t.ok('台帳の公開鍵が違うと A にも返さない', !await store.restoreKey(A, [{ hostId: legacyId, publicKey: 'other' }]) && await hostIdOf(store) !== legacyId);
  const kept = JSON.parse(await fs.readFile(path.join(dataDir, 'remote', 'devices.json'), 'utf8'));
  t.ok('持ち主の端末だけが残る', kept.devices.map(d => d.name).join() === 'a-phone');
  t.ok('間に入れた共有の同意も持ち主に渡らない', createSharedHostPolicy({ dataDir }).consented() === false);
  await store.useAccount(B);
  t.ok('返した鍵ではない自分の鍵は「作り直す」側', await store.releaseKey() === false);
}

async function policyChecks(t, scratch) {
  const dataDir = path.join(scratch, 'policy');
  const store = createRemoteStore({ dataDir });
  const policy = createSharedHostPolicy({ dataDir, dir: () => store.policyDir() });
  const tenant = '11111111-2222-3333-4444-555555555555';
  await store.useAccount(A);
  await policy.setConsent(true);
  await policy.setWorkspace(tenant, { secrets: ['secret-a'], folders: [] });
  await store.useAccount(B);
  t.ok('A の共有の同意・登録は B に効かない', policy.consented() === false && policy.workspace(tenant).secrets.length === 0);
  await policy.setWorkspace(tenant, { secrets: ['secret-b'], folders: [] });
  await store.useAccount(A);
  t.ok('A が戻ると A の同意と登録のまま', policy.consented() === true && policy.workspace(tenant).secrets.join() === 'secret-a');
}

/** 実物の中継（自分の中継）に、ペアリング済みの端末をつなぐ */
async function relayChecks(t, scratch) {
  const dataDir = path.join(scratch, 'relay');
  const relay = createRelay({ enrollSecret: SECRET, trustProxy: false, logger: () => {} });
  const addr = await relay.listen(0, '127.0.0.1');
  const relayUrl = `http://127.0.0.1:${addr.port}`;
  const target = http.createServer((q, s) => s.end('ok'));
  await new Promise(r => target.listen(0, '127.0.0.1', r));
  const switched = [];
  const host = createRemoteHost({ dataDir, cipher: plainCipher, target: () => ({ host: '127.0.0.1', port: target.address().port }),
    token: 'tok', env: {}, backoff: { minMs: 40, maxMs: 200 }, log: () => {}, onAccountSwitch: () => switched.push(1) });
  const live = [];
  const isOpen = async d => await Promise.race([d.closed.then(() => false), sleep(150).then(() => true)]);
  const connected = () => until(async () => (await host.status()).links.own.state === 'connected', 10_000, 'own がつながる');
  try {
    const dev = deviceRecord({ name: 'a-phone' });
    const plusDev = deviceRecord({ name: 'a-plus-phone', via: 'plus', uid: A });
    await host.store.addDevice(dev.record);
    await host.store.addDevice(plusDev.record);
    await host.setSettings({ relayUrl, enrollSecret: SECRET, enabled: true, hostName: 'accounts' });
    await connected();
    const identity = await host.store.identity();
    const creds = (id = identity) => ({ hostId: id.hostId, hostPublicKey: id.publicKey, relayUrl, deviceId: dev.record.id, token: dev.token, keyPair: dev.keyPair });
    const first = await connectDevice(creds());
    live.push(first);

    // ---- 1 アカウントだけの人は何も変わらない
    const since = (await host.status()).links.own.since;
    await host.setAccount(A);
    await host.setAccount(null);
    await host.setAccount(A);
    const same = await host.status();
    t.ok('1 人のログイン・ログアウトでは hostId も端末もつながりも変わらない',
      same.hostId === identity.hostId && same.devices.length === 2 && same.links.own.since === since && switched.length === 0
      && await isOpen(first), JSON.stringify({ hostId: same.hostId === identity.hostId, devices: same.devices.length, switched: switched.length }));

    // ---- B がログイン
    await host.startPairing();
    const failed = await dieBeforeAccountWrite(dataDir, () => host.setAccount(B));
    t.ok('保存失敗時には A の接続を閉じ、A の鍵も使わない',
      failed !== null && !await isOpen(first) && await hostIdOf(host.store) !== identity.hostId);
    const settings = host.store.settings;
    host.store.settings = async () => { throw new Error('settings unavailable'); };
    const reconnectFailed = await host.setAccount(B).then(() => false, () => true);
    host.store.settings = settings;
    t.ok('同じ B で保存をやり直し、中継の設定が読めなければ未完了のまま', reconnectFailed && (await readAccount(dataDir)).active === B);
    await host.setAccount(B);
    await connected();
    const forB = await host.status();
    t.ok('B の間は別の hostId・端末一覧は空・作りかけのペアリングは消える',
      forB.hostId !== identity.hostId && forB.devices.length === 0 && forB.pairing.offer === null && switched.length === 1);
    t.ok('A の端末の今の接続は切れる', await isOpen(first) === false);
    const idB = await host.store.identity();
    const atOld = await rejects(connectDevice(creds()));
    const atNew = await rejects(connectDevice(creds(idB)));
    t.ok('A の端末は、前の hostId にも B のホストにもつながれない', atOld !== null && atNew !== null, `${atOld?.closeCode ?? atOld?.status} / ${atNew?.closeCode ?? atNew?.status}`);

    // 行などホストから中継へ送る物は、今の人の hostId でだけ出る
    const sent = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => { sent.push(init.headers['x-pleiad-host']); return new Response('{}'); };
    try { await host.postRelay('/v1/host/rows/check', { rows: [] }); }
    finally { globalThis.fetch = realFetch; }
    t.ok('B の間に中継へ送るホストの ID は B のもの（A の行を書き換えない）', sent.join() === idB.hostId && host.hostInfo().hostId === idB.hostId);

    // ---- A が戻る
    await host.setAccount(A);
    await connected();
    const back = await host.status();
    t.ok('A が戻ると同じ hostId と A の端末', back.hostId === identity.hostId && back.devices.map(d => d.name).join() === 'a-phone');
    t.ok('出ていくときに取り消さなかった自分の中継の端末だけが残る（Plus の端末はログアウトと同じく外れる）',
      back.revoked.length === 0 && !back.devices.some(d => d.via === 'plus'));
    const again = await until(() => connectDevice(creds()).catch(() => null), 10_000, 'A の端末がつながり直す');
    live.push(again);
    t.ok('A の端末はペアリングし直さずにつながる', (await again.get('/')).status === 200);
  } finally {
    for (const d of live) d.close();
    host.stop();
    await relay.close();
    await new Promise(r => target.close(r));
  }
}

/** Plus の台帳への登録（server.mjs と同じ組み方） */
async function plusChecks(t, scratch) {
  const plus = await startFakePlus({ relayUrl: 'http://127.0.0.1:9' });
  for (const uid of [A, B, C]) {
    plus.state.accounts[uid] = { uid, email: 'u@example.com', provider: 'test', status: 'plus', plan: { id: 'plus', name: 'Plus' },
      limits: { hosts: 4, devicesPerHost: 4, sessionsPerHost: 2 }, usage: { devices: 0, sessions: 0 }, sync: {} };
  }
  const started = [];
  /** 1 台の PC。起動し直しは start をもう一度呼ぶ */
  function start(dataDir, port = 1, log = () => {}) {
    const st = { uid: null, gate: null };
    const config = createPlusConfig({ env: { PLEIAD_PLUS_API: plus.url }, dataDir, appVersion: 'test' });
    const client = createPlusClient({ config, appVersion: 'test',
      // 本物の session と同じく、頼まれた uid と違う人がログインしていれば渡さない
      getIdToken: async ({ expectedUid } = {}) => {
        if (expectedUid !== undefined && expectedUid !== st.uid) throw new Error('account changed');
        return plus.issueIdToken(st.uid);
      } });
    const session = {
      snapshot: () => ({ signedIn: Boolean(st.uid), uid: st.uid, account: st.uid ? plus.state.accounts[st.uid] : null }),
      client: { request: async (method, p, o) => { if (st.gate && method === 'PUT') await st.gate(); return client.request(method, p, o); } },
      setHost: () => {}, onChange: () => {},
    };
    let host = null;
    const remote = createRemoteHost({ dataDir, cipher: plainCipher, target: () => ({ host: '127.0.0.1', port }), token: 'tok', env: {},
      backoff: { minMs: 30, maxMs: 60 }, log, onIdentity: () => { void host.maybeRegister(); }, onAccountSwitch: () => host.reset() });
    host = createPlusHost({ session, store: remote.store, appVersion: 'test', hostName: () => 'pc', plusDevices: () => 0, recheckMs: 0, retryMs: 60_000,
      prepare: () => remote.setAccount(st.uid), restore: remote.setAccount, onHostState: s => remote.setPlusHostState(s) });
    started.push(remote);
    return { st, remote, host };
  }
  const ownerOf = hostId => plus.state.hosts[hostId]?.uid ?? null;
  try {
    const pc = start(path.join(scratch, 'plus'));
    const login = async uid => { pc.st.uid = uid; await pc.host.maybeRegister(); return pc.host.host(); };
    const a1 = await login(A);
    const b1 = await login(B);
    t.ok('A と B はそれぞれ別の hostId で登録する', a1.state === 'registered' && b1.state === 'registered' && a1.hostId !== b1.hostId
      && ownerOf(a1.hostId) === A && ownerOf(b1.hostId) === B, JSON.stringify([a1.state, b1.state]));
    const a2 = await login(A);
    t.ok('A が戻ると同じ hostId で登録済みになる', a2.state === 'registered' && a2.hostId === a1.hostId);

    // ---- A の登録の途中で B がログインする
    delete plus.state.hosts[a1.hostId];
    let release, entered;
    const waiting = new Promise(r => { entered = r; });
    pc.st.gate = () => { entered(); return new Promise(r => { release = r; }); };
    const slow = pc.host.maybeRegister();
    await waiting;
    pc.st.gate = null;
    pc.st.uid = B;
    await pc.remote.setAccount(B);
    release();
    await slow;
    await pc.host.maybeRegister();
    t.ok('途中だった A の鍵の登録は、B の台帳に載らない', ownerOf(a1.hostId) === null, String(ownerOf(a1.hostId)));
    t.ok('古い登録の失敗は B の状態に出ない', pc.host.host().state === 'registered' && pc.host.host().hostId === b1.hostId, JSON.stringify(pc.host.host()));

    // ---- 前の版でログアウトしていた PC に、別の人が最初にログインする（持ち主の分からない鍵）
    const dataDir = path.join(scratch, 'plus-legacy');
    const legacyId = await seedLegacyKey(dataDir);
    const old = start(dataDir);
    const publicKey = (await old.remote.store.identity()).publicKey.toString('base64url');
    plus.state.hosts[legacyId] = { hostId: legacyId, uid: A, name: 'pc', platform: 'linux', publicKey, createdAt: new Date().toISOString() };
    await old.remote.store.addDevice(deviceRecord({ name: 'a-phone', createdAt: '2026-01-01T00:00:00.000Z' }).record);
    old.st.uid = B;
    await old.host.maybeRegister();
    t.ok('ほかのアカウントに登録されている鍵は host_taken', old.host.host().state === 'taken' && old.host.host().hostId === legacyId, JSON.stringify(old.host.host()));
    const rebound = await old.remote.plusHostRebind();
    await until(() => old.host.host().state === 'registered', 5000, 'B の新しい鍵で登録する');
    t.ok('つなぎ直すと B は新しい hostId で登録する', rebound.hostId !== legacyId && old.host.host().hostId === rebound.hostId && ownerOf(rebound.hostId) === B);
    old.st.uid = C;
    await old.host.maybeRegister();
    t.ok('C は自分の鍵で登録し、A の端末を受け取らない', old.host.host().state === 'registered'
      && old.host.host().hostId !== legacyId && ownerOf(old.host.host().hostId) === C && await names(old.remote.store) === '');
    old.st.uid = A;
    await old.host.maybeRegister();
    t.ok('A がログインすると、捨てられていない元の鍵で登録する', old.host.host().state === 'registered' && old.host.host().hostId === legacyId && ownerOf(legacyId) === A, JSON.stringify(old.host.host()));
    t.ok('A の端末も残っている', (await old.remote.store.devices()).map(d => d.name).join() === 'a-phone');

    // B が旧鍵を返す前に A が専用の鍵で登録し、端末をペアリングしていた場合。
    const dir = path.join(scratch, 'plus-both');
    const previous = await seedLegacyKey(dir);
    const before = start(dir);
    const previousKey = (await before.remote.store.identity()).publicKey.toString('base64url');
    plus.state.hosts[previous] = { hostId: previous, uid: A, name: 'pc', platform: 'linux', publicKey: previousKey };
    await before.remote.setAccount(B);
    before.st.uid = A;
    await before.host.maybeRegister();
    const dedicated = await before.remote.store.identity();
    const phone = deviceRecord();
    await before.remote.store.addDevice(phone.record);
    t.ok('A の台帳には旧鍵と専用の鍵の両方がある', previous !== dedicated.hostId
      && ownerOf(previous) === A && ownerOf(dedicated.hostId) === A);
    before.st.uid = B;
    await before.host.maybeRegister();
    const policyFile = path.join(dir, 'shared-host.json');
    await fs.mkdir(policyFile);
    await before.remote.plusHostRebind();
    await until(() => before.host.host().state === 'registered', 5000, '片付け前に B が登録できる');
    before.remote.stop();

    const relay = createRelay({ enrollSecret: SECRET, trustProxy: false, logger: () => {} });
    const target = http.createServer((q, s) => s.end('ok'));
    let device;
    try {
      const addr = await relay.listen(0, '127.0.0.1');
      const relayUrl = `http://127.0.0.1:${addr.port}`;
      await new Promise(r => target.listen(0, '127.0.0.1', r));
      let deferred = false;
      const next = start(dir, target.address().port, line => { if (line.includes('旧鍵')) deferred = true; });
      const { remote, host, st } = next;
      await remote.setSettings({ relayUrl, enrollSecret: SECRET, enabled: true, hostName: 'pc' });
      const loginAndConnect = async uid => {
        st.uid = uid;
        await remote.setAccount(uid);
        await host.maybeRegister();
        await until(async () => (await remote.status()).links.own.state === 'connected'
          && host.host().state === 'registered' && ownerOf(host.host().hostId) === uid, 10000, '自前の中継と Plus 登録');
      };
      await loginAndConnect(C);
      t.ok('旧同意が読めなくても C の中継と Plus 登録は進み、片付けは保留する',
        deferred && Boolean((await readAccount(dir)).claimedAt) && host.host().hostId !== previous);
      await fs.rmdir(policyFile);
      await loginAndConnect(A);
      t.ok('片付け後も A は登録済みの専用の鍵を使う', !(await readAccount(dir)).claimedAt && host.host().hostId === dedicated.hostId);
      device = await connectDevice({ hostId: dedicated.hostId, hostPublicKey: dedicated.publicKey,
        relayUrl, deviceId: phone.record.id, token: phone.token, keyPair: phone.keyPair });
      t.ok('専用の鍵でペアリングした端末がそのままつながる', (await device.get('/')).status === 200);
    } finally {
      device?.close();
      started.at(-1).stop();
      await relay.close();
      await new Promise(r => target.close(r));
    }
  } finally {
    for (const r of started) r.stop();
    await plus.close();
  }
}

export default async function (t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'host-key-accounts-')));
  try {
    await storeChecks(t, scratch);
    await releaseChecks(t, scratch);
    await policyChecks(t, scratch);
    await relayChecks(t, scratch);
    await plusChecks(t, scratch);
  } finally {
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
