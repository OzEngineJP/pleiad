// 秘密情報と変数のアカウントの層を、Plus の同期（core/plus/sync/）で 2 台の PC へ運ぶ。偽の Plus（tests/lib/fake-plus.mjs）を使い、
// LLM も外のネットワークも使わない。docs/specs/host.md の秘密情報の節。
//   - アカウントの層の項目は、同じ id のまま別の PC へ届き、その PC の env に入る。この PC の層の項目は運ばない
//   - api に届く本文・サーバーの台帳・呼んだ口・ログ・手元の覚え（sync-state.json）に、値・名前・論理名が平文でも base64 でも出ない
//   - 受けた PC がこの PC の層で同じ名前を上書きし、外すとアカウントの層の値に戻る
//   - 変えた・消したが伝わる。値を読めない起動・壊れた台帳では、上げず・消した印も上げない
//   - 暗号化できない起動では受けた秘密の値を置かず（平文で書かない）、置けるようになった起動で受け直す
//   - 台帳のファイルを失った・前の版の覚え（secrets の欄が無い）からは、消した印を上げずに受け直す
//   - 値の置き場の値だけが欠けた項目は、覚えと同じ版でもサーバーの版を受け直して値を戻す
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startFakePlus } from '../lib/fake-plus.mjs';
import { fakeClock } from '../lib/fake-clock.mjs';
import { createPlusConfig } from '../../core/plus/config.mjs';
import { createPlusClient } from '../../core/plus/client.mjs';
import { createSecretStore, plainCipher } from '../../core/secret-store.mjs';
import { createSecrets } from '../../core/secrets.mjs';
import { createSyncKeys, SYNC_ACCOUNT_KEY } from '../../core/plus/sync/keys.mjs';
import { createSyncTargets } from '../../core/plus/sync/targets.mjs';
import { createSyncEngine, SYNC_DEBOUNCE_MS } from '../../core/plus/sync/engine.mjs';
import { decryptItem, deriveItemKeys, fromB64url, itemIdFor } from '../../core/plus/sync/crypto.mjs';

export const name = 'plus-sync-secrets';
export const title = '秘密情報のアカウントの層の同期: 同じ id で届く・api には暗号文だけ・この PC が上書き／外すと戻る・変える／消すが伝わる・読めない起動と壊れた台帳は消した印を上げない・平文で置かない・失った台帳と前の版の覚えから受け直す';

const UID = 'test-user-secrets';
const T0 = Date.parse('2026-03-01T00:00:00.000Z');
const rand = () => crypto.randomBytes(6).toString('hex');
const A_SECRET = `acct-secret-${rand()}-v`;
const A_SECRET2 = `acct-secret2-${rand()}-v`;
const A_PASSWORD = `acct-pass-${rand()}-w`;
const A_VAR = `acct-var-${rand()}-v`;
const H_SECRET = `host-secret-${rand()}-v`;
const B_OVERRIDE = `b-override-${rand()}-v`;
const LATE_SECRET = `late-secret-${rand()}-v`;
const LABEL = `label-${rand()}`;
const LOGIN_USER = `user-${rand()}`;
const ENV_NAME = `TOKEN_${rand().toUpperCase()}`;
const SECRETS = [A_SECRET, A_SECRET2, A_PASSWORD, H_SECRET, B_OVERRIDE, LATE_SECRET];
// 平文で出てはいけないもの（値・名前・変数名・論理名の頭）
const PLAIN = [...SECRETS, A_VAR, LABEL, LOGIN_USER, ENV_NAME, 'secrets/'];

/** 試験用の暗号器（AES-GCM。鍵は起動ごとの乱数）。off にすると暗号化できない起動（暗号化済みの値は読めない）になる */
function testCipher() {
  const key = crypto.randomBytes(32);
  const c = {
    on: true,
    async status() { return c.on ? { encrypted: true, backend: 'test' } : { encrypted: false, backend: 'none' }; },
    async encrypt(text) {
      const iv = crypto.randomBytes(12);
      const ci = crypto.createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([ci.update(text, 'utf8'), ci.final()]);
      return Buffer.concat([iv, ci.getAuthTag(), body]).toString('base64');
    },
    async decrypt(data) {
      const b = Buffer.from(data, 'base64');
      const de = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
      de.setAuthTag(b.subarray(12, 28));
      return Buffer.concat([de.update(b.subarray(28)), de.final()]).toString('utf8');
    },
  };
  return c;
}

/** 文字列に、どれかの語（そのまま・base64・JSON の中の書き方）が出ていれば、その頭を返す */
const leakIn = (text, words = PLAIN) => {
  for (const v of words) {
    for (const form of [v, Buffer.from(v).toString('base64'), JSON.stringify(v).slice(1, -1)]) if (text.includes(form)) return v.slice(0, 10);
  }
  return null;
};

export default async function (t) {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-sync-secrets-')));
  const plus = await startFakePlus({ relayUrl: 'http://127.0.0.1:9' });
  plus.state.noTickets = true;
  plus.state.accounts[UID] = { uid: UID, email: 'user@example.com', provider: 'test', status: 'plus', plan: { id: 'plus', name: 'Plus' }, limits: null, usage: null, sync: {} };
  const config = createPlusConfig({ env: { PLEIAD_PLUS_API: plus.url }, dataDir: path.join(tmp, 'cfg'), appVersion: 'test' });
  const exists = p => fs.stat(p).then(() => true, () => false);
  const proj = path.join(tmp, 'proj');
  await fs.mkdir(proj, { recursive: true });
  const engines = [];
  let hostSeq = 0;

  /** 1 台のホスト: 自分の <data>・秘密情報の台帳と値の置き場・同期の鍵・時計。restart で台帳・口・エンジンを作り直す（起動し直し） */
  async function makeHost(label, { cipher = testCipher() } = {}) {
    const dataDir = path.join(tmp, label, 'data');
    await fs.mkdir(dataDir, { recursive: true });
    const hostId = `host-${label}`;
    const clock = fakeClock(T0);
    const logs = [];
    const calls = [];
    const log = (line, f) => logs.push(f ? `${line} ${JSON.stringify(f)}` : String(line));
    const base = createPlusClient({ config, getIdToken: async () => plus.issueIdToken(UID), appVersion: 'test' });
    const client = { async request(method, p, opts) { calls.push(`${method} ${p.split('?')[0]}`); return base.request(method, p, opts); } };
    const keySecrets = createSecretStore({ file: path.join(dataDir, 'plus-secrets.json'), cipher: plainCipher });
    const listeners = new Set();
    const watch = () => ({ close() {}, on() {} });
    let h = null;
    const keys = createSyncKeys({ client, secrets: keySecrets, uid: () => UID, hostId: () => hostId, log, onShared: to => h?.engine.noteShared(to) });
    const wire = () => {
      const values = createSecretStore({ file: path.join(dataDir, 'secret-values.json'), cipher });
      // 人の変更だけを同期へ知らせる（core/server.mjs の secretsChanged と同じ条件）
      const store = createSecrets({
        dataDir, values, accountUid: () => UID, log,
        onChange: c => { if ((c.layers ?? []).includes('account') && !c.synced && !c.use) for (const fn of listeners) fn(); },
      });
      const targets = createSyncTargets({ dataDir, settings: null, accountSecrets: store.accountSync, uid: () => UID, log });
      const engine = createSyncEngine({
        client, keys, targets, dataDir, uid: () => UID, hostId: () => hostId, log, clock, watch,
        secretsEvents: { subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); } },
      });
      engines.push(engine);
      return { store, targets, engine, values };
    };
    plus.state.hosts[hostId] = {
      hostId, uid: UID, publicKey: 'not-used', name: label, platform: 'linux', online: false, lastSeenAt: null,
      syncPublicKey: await keys.publicKey(), createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, ++hostSeq)).toISOString(), deviceCount: 0,
    };
    h = {
      label, hostId, dataDir, clock, logs, calls, keys, keySecrets, cipher, ...wire(),
      accountFile: path.join(dataDir, 'secrets-account.json'),
      valuesFile: path.join(dataDir, 'secret-values.json'),
      /** 起動し直す（台帳・値の置き場・同期の口・エンジンを作り直す。鍵の置き場と <data> はそのまま） */
      async restart() { h.engine.stop(); Object.assign(h, wire()); await h.engine.start(); return h; },
    };
    return h;
  }
  const settle = async h => { await h.clock.flush(); await h.engine.idle(); };
  const adv = async (h, ms) => { await h.clock.advance(ms); await settle(h); };
  const ledger = () => plus.state.sync[UID];
  const envOf = async h => (await h.store.envFor(proj)).vars;
  /** K を持つ側として、論理名 → サーバーの項目（rev・deleted・開いた中身） */
  const serverItem = async (h, logical) => {
    const k = await h.keySecrets.get(SYNC_ACCOUNT_KEY);
    const { enc, id } = deriveItemKeys(fromB64url(k.key));
    const itemId = itemIdFor(id, logical);
    const it = ledger().items[itemId];
    if (!it) return null;
    const opened = it.ciphertext ? decryptItem({ encKey: enc, idKey: id, keyId: ledger().keyId, uid: UID, itemId, rev: it.rev, ciphertext: it.ciphertext }) : null;
    return { rev: it.rev, deleted: it.deleted === true, opened };
  };
  const openAll = async h => {
    const k = await h.keySecrets.get(SYNC_ACCOUNT_KEY);
    const { enc, id } = deriveItemKeys(fromB64url(k.key));
    return Object.entries(ledger().items).filter(([, it]) => it.ciphertext)
      .map(([itemId, it]) => decryptItem({ encKey: enc, idKey: id, keyId: ledger().keyId, uid: UID, itemId, rev: it.rev, ciphertext: it.ciphertext }));
  };
  const tombstones = () => Object.values(ledger().items).filter(it => it.deleted === true).length;
  const stateOf = async h => JSON.parse(await fs.readFile(h.engine.stateFile, 'utf8'));
  const wireText = () => JSON.stringify(plus.state.syncBodies) + JSON.stringify(plus.state.sync) + JSON.stringify(plus.state.calls ?? []) + JSON.stringify(plus.state.hosts);

  try {
    // ================= A: アカウントの層に作って上げる =================
    const a = await makeHost('a');
    const aTok = await a.store.create({ kind: 'secret', label: LABEL, value: A_SECRET, env: { name: ENV_NAME, scope: 'all' } }, { layer: 'account' });
    const aLogin = await a.store.create({ kind: 'login', label: 'Example login', username: LOGIN_USER, password: A_PASSWORD, sites: ['example.com'] }, { layer: 'account' });
    const aVar = await a.store.create({ kind: 'var', label: 'DB_URL', value: A_VAR, env: { name: 'DB_URL', scope: 'all' } }, { layer: 'account' });
    const aHost = await a.store.create({ kind: 'secret', label: 'HOST_ONLY', value: H_SECRET, env: { name: 'HOST_ONLY', scope: 'all' } });
    await a.engine.start();
    t.ok('A: 鍵を作り、アカウントの層の 3 項目だけを上げる', a.engine.status().state === 'idle' && Object.keys(ledger()?.items ?? {}).length === 3,
      JSON.stringify({ s: a.engine.status(), n: Object.keys(ledger()?.items ?? {}).length }));
    const opened = await openAll(a);
    t.ok('K で開くと、論理名は secrets/<id>（この PC の層の項目は入っていない）',
      opened.length === 3 && opened.every(Boolean) && [aTok, aLogin, aVar].every(i => opened.some(o => o.path === `secrets/${i.id}`))
      && opened.every(o => !o.content.toString('utf8').includes(H_SECRET)), JSON.stringify(opened.map(o => o?.path)));

    // ================= B: 鍵を受けて、同じ id で受ける =================
    const b = await makeHost('b');
    await b.engine.start();
    await adv(a, 5 * 60_000);
    await b.engine.run();
    const bRows = (await b.store.list()).rows;
    const bAcc = bRows.filter(r => r.layer === 'account').map(r => r.id).sort();
    t.ok('B: アカウントの層の項目が同じ id で届く（この PC の層の項目は届かない）',
      JSON.stringify(bAcc) === JSON.stringify([aTok.id, aLogin.id, aVar.id].sort()) && !bRows.some(r => r.id === aHost.id), JSON.stringify({ bAcc, logs: b.logs }));
    const bEnv = await envOf(b);
    t.ok('B: 届いた値が env に入る（秘密の値と変数）', bEnv[ENV_NAME] === A_SECRET && bEnv.DB_URL === A_VAR && !('HOST_ONLY' in bEnv));
    const bLogin = await b.store.loginFor(aLogin.id, 'https://example.com').catch(() => null);
    t.ok('B: ログイン情報も届く（同じ id・サイトで引ける）', bLogin?.username === LOGIN_USER && bLogin?.password === A_PASSWORD && bLogin?.item?.layer === 'account',
      JSON.stringify(Object.keys(bLogin ?? {})));
    const bValues = await fs.readFile(b.valuesFile, 'utf8');
    t.ok('B: 受けた秘密の値は、値の置き場に暗号化して置く（平文で書かない）', !leakIn(bValues, SECRETS) && bValues.includes('safeStorage'));
    const bLedgerText = await fs.readFile(b.accountFile, 'utf8');
    t.ok('B: アカウントの層の台帳に値は無い', !leakIn(bLedgerText, SECRETS));

    // ================= 漏れない =================
    const leaked = leakIn(wireText());
    t.ok('api に届いた本文・サーバーの台帳・呼んだ口に、値・名前・変数名・論理名が出ない（平文・base64）', !leaked, String(leaked));
    for (const h of [a, b]) {
      const st = await fs.readFile(h.engine.stateFile, 'utf8');
      const parsed = JSON.parse(st);
      t.ok(`${h.label}: 手元の覚えは秘密情報を secrets の欄に分けて持ち、items には入れない・値は無い`,
        Object.keys(parsed.secrets ?? {}).length === 3 && !Object.keys(parsed.items).some(k => k.startsWith('secrets/')) && !leakIn(st, SECRETS),
        JSON.stringify({ secrets: Object.keys(parsed.secrets ?? {}).length, items: Object.keys(parsed.items) }));
    }

    // ================= B: この PC の層が上書きし、外すとアカウントの層に戻る =================
    const bOver = await b.store.create({ kind: 'secret', label: 'override', value: B_OVERRIDE, env: { name: ENV_NAME, scope: 'all' } });
    t.ok('B: この PC の層の同じ名前が、アカウントの層を上書きする', (await envOf(b))[ENV_NAME] === B_OVERRIDE);
    const putsBefore = plus.state.syncBodies.length;
    await adv(b, SYNC_DEBOUNCE_MS + 1);
    await b.engine.run();
    t.ok('B: この PC の層の変更は上げない（アカウントの層の 3 項目のまま）',
      Object.keys(ledger().items).length === 3 && !plus.state.syncBodies.slice(putsBefore).some(x => x.method === 'PUT' && x.path.startsWith('/v1/sync/items/')));
    await b.store.remove(bOver.id);
    t.ok('B: この PC の層を外すと、アカウントの層の値に戻る', (await envOf(b))[ENV_NAME] === A_SECRET);

    // ================= A で変える・消す → B に伝わる =================
    await a.store.update(aTok.id, { secretValue: A_SECRET2 });
    await adv(a, SYNC_DEBOUNCE_MS + 1);
    t.ok('A: 人が変えると 5 秒まとめで上げる（rev が上がる）', (await serverItem(a, `secrets/${aTok.id}`))?.rev === 2);
    await b.engine.run();
    t.ok('B: 変えた値が届く', (await envOf(b))[ENV_NAME] === A_SECRET2);
    await a.store.remove(aVar.id);
    await adv(a, SYNC_DEBOUNCE_MS + 1);
    const varItem = await serverItem(a, `secrets/${aVar.id}`);
    t.ok('A: 消すと消した印を上げる', varItem?.deleted === true, JSON.stringify(varItem && { rev: varItem.rev, deleted: varItem.deleted }));
    await b.engine.run();
    t.ok('B: 消したのが伝わる（台帳と env から外れる）', !(await b.store.list()).rows.some(r => r.id === aVar.id) && !('DB_URL' in (await envOf(b))));

    // ================= B: 値を読めない起動では、上げず・消した印も上げない。受けた版は置けるようになってから =================
    b.cipher.on = false;
    const tombBefore = tombstones();
    const putsLocked = plus.state.syncBodies.length;
    await b.restart();
    await b.engine.run();
    t.ok('B（読めない起動）: 秘密の値の項目を上げず、消した印も上げない',
      tombstones() === tombBefore && !plus.state.syncBodies.slice(putsLocked).some(x => x.method === 'PUT'), JSON.stringify(b.logs.slice(-5)));
    t.ok('B（読めない起動）: 台帳の項目は消さない', (await b.store.list()).rows.filter(r => r.layer === 'account').length === 2);
    await a.store.update(aTok.id, { secretValue: LATE_SECRET });
    await adv(a, SYNC_DEBOUNCE_MS + 1);
    await b.engine.run();
    const lockedValues = await fs.readFile(b.valuesFile, 'utf8');
    t.ok('B（読めない起動）: 受けた秘密の値を平文で置かない', !leakIn(lockedValues, SECRETS));
    t.ok('B（読めない起動）: 置けなかったので、受け直す印を覚える', (await stateOf(b)).secretsBehind === true);
    b.cipher.on = true;
    await b.restart();
    await b.engine.run();
    t.ok('B（置ける起動）: cursor を 0 から受け直し、遅れた値が届く', (await envOf(b))[ENV_NAME] === LATE_SECRET && (await stateOf(b)).secretsBehind !== true,
      JSON.stringify({ behind: (await stateOf(b)).secretsBehind }));

    // ================= B: 壊れた台帳では何も上げない・消した印も上げない・上書きしない =================
    const goodLedger = await fs.readFile(b.accountFile);
    await fs.writeFile(b.accountFile, '{ broken');
    const putsBroken = plus.state.syncBodies.length;
    await b.restart();
    await b.engine.run();
    t.ok('B（壊れた台帳）: 何も上げず、消した印も上げない', !plus.state.syncBodies.slice(putsBroken).some(x => x.method === 'PUT') && tombstones() === tombBefore);
    t.ok('B（壊れた台帳）: 壊れた台帳を上書きしない', (await fs.readFile(b.accountFile, 'utf8')) === '{ broken');
    await fs.writeFile(b.accountFile, goodLedger);

    // ================= B: 台帳のファイルを失った → 消した印を上げずに受け直す =================
    await fs.rm(b.accountFile);
    const putsLost = plus.state.syncBodies.length;
    await b.restart();
    await b.engine.run();
    const restored = (await b.store.list()).rows.filter(r => r.layer === 'account').map(r => r.id).sort();
    t.ok('B（台帳を失った）: 消した印を上げない', !plus.state.syncBodies.slice(putsLost).some(x => x.method === 'PUT') && tombstones() === tombBefore,
      JSON.stringify(plus.state.syncBodies.slice(putsLost).map(x => `${x.method} ${x.path.slice(0, 20)}`)));
    t.ok('B（台帳を失った）: サーバーから受け直して戻る', JSON.stringify(restored) === JSON.stringify([aTok.id, aLogin.id].sort()) && (await envOf(b))[ENV_NAME] === LATE_SECRET,
      JSON.stringify({ restored, logs: b.logs.slice(-4) }));

    // ================= B: 値の置き場の値だけが欠けた（台帳と覚えはサーバーと同じ版）→ 消した印を上げずに、サーバーの版から値を戻す =================
    await b.values.delete(`account:${aTok.id}`);
    t.ok('B（値が欠けた）: 値を読めない項目（held）になる', (await b.store.accountSync.scan(UID)).held.includes(aTok.id));
    const putsMissing = plus.state.syncBodies.length;
    const tombMissing = tombstones();
    await b.restart();
    await b.engine.run();
    t.ok('B（値が欠けた）: 覚えと同じ版でも受け直して値を戻す。消した印も、手元の版も上げない',
      (await envOf(b))[ENV_NAME] === LATE_SECRET && (await b.store.accountSync.scan(UID)).held.length === 0
      && !plus.state.syncBodies.slice(putsMissing).some(x => x.method === 'PUT') && tombstones() === tombMissing,
      JSON.stringify({ env: Boolean((await envOf(b))[ENV_NAME]), puts: plus.state.syncBodies.slice(putsMissing).filter(x => x.method === 'PUT').length }));

    // ================= C: 前の版の覚え（secrets の欄が無く cursor が進んでいる）から上げた PC =================
    const c = await makeHost('c');
    await c.engine.start();
    await adv(a, 5 * 60_000);
    await c.engine.run();
    t.ok('C: 受ける', (await envOf(c))[ENV_NAME] === LATE_SECRET);
    // 前の版が書いた覚えの形へ戻す（秘密情報を知らない版は secrets の欄を書かず、受けた項目を運ばずに cursor を進める）
    const old = await stateOf(c);
    delete old.secrets;
    delete old.secretsBehind;
    await fs.writeFile(c.engine.stateFile, JSON.stringify(old));
    await fs.rm(c.accountFile);
    const putsOld = plus.state.syncBodies.length;
    await c.restart();
    await c.engine.run();
    t.ok('C（前の版の覚え）: 消した印を上げずに、cursor を 0 から受け直して戻る',
      !plus.state.syncBodies.slice(putsOld).some(x => x.method === 'PUT') && (await envOf(c))[ENV_NAME] === LATE_SECRET && Object.keys((await stateOf(c)).secrets ?? {}).length >= 2,
      JSON.stringify({ secrets: Object.keys((await stateOf(c)).secrets ?? {}).length }));

    // ================= D: 暗号化できない PC（平文の置き場）は秘密の値を置かない =================
    const d = await makeHost('d', { cipher: plainCipher });
    await d.engine.start();
    await adv(a, 5 * 60_000);
    await d.engine.run();
    const dValues = await fs.readFile(d.valuesFile, 'utf8').catch(() => '');
    t.ok('D（暗号化できない PC）: 秘密の値を置かない（平文の置き場に書かない）・ログイン情報も置かない',
      !leakIn(dValues, SECRETS) && !(await d.store.list()).rows.some(r => r.layer === 'account' && r.kind !== 'var') && !(ENV_NAME in (await envOf(d))));
    t.ok('D（暗号化できない PC）: 受け直す印を覚え、消した印も上げない', (await stateOf(d)).secretsBehind === true && tombstones() === tombBefore);

    // ================= ログ・返り値 =================
    const allLogs = [a, b, c, d].flatMap(h => h.logs).join('\n');
    t.ok('ログに値・名前・変数名・論理名を出さない', !leakIn(allLogs), String(leakIn(allLogs)));
    const finalWire = leakIn(wireText());
    t.ok('最後まで、api に届いたものに値・名前・論理名が出ない', !finalWire, String(finalWire));
    t.ok('サーバーに置いた鍵の包みはそのまま（運営は K を持たない）', !wireText().includes((await a.keySecrets.get(SYNC_ACCOUNT_KEY)).key));
  } finally {
    for (const e of engines) { try { e.stop(); } catch {} }
    await plus.close?.();
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}
