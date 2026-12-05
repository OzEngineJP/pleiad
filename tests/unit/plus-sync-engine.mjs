// 同期のエンジン（core/plus/sync/engine.mjs）。偽の Plus（tests/lib/fake-plus.mjs）と 2 台のホストで、
// バイト列のまま運ぶ・秘密情報と変数を運ばない・api に届くのは暗号文だけ・消すのが伝わる・両方で変えたら新しい方を採る（負けた方は残さない）・
// 5 秒まとめ・10 分ごと・同時に 1 本・容量の上限と戻り・同期を切る・自分で書いたものを上げ直さない・決めた欄だけを送る、を確かめる。
// 前の版の覚え（運ばない論理名）を消した印なしで外し、1 回だけ作り直すことも見る。
// 登録が外れた PC（403 host）・鍵を持つ PC が外れてもデータを消さない・始め直したあとの設定の勝ち負けも見る。
// 時計と fs.watch は差し替える。LLM も外のネットワークも使わない。
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startFakePlus } from '../lib/fake-plus.mjs';
import { fakeClock } from '../lib/fake-clock.mjs';
import { createPlusConfig } from '../../core/plus/config.mjs';
import { createPlusClient } from '../../core/plus/client.mjs';
import { createSecretStore, plainCipher } from '../../core/secret-store.mjs';
import { createSyncKeys, SYNC_ACCOUNT_KEY } from '../../core/plus/sync/keys.mjs';
import { createSyncTargets } from '../../core/plus/sync/targets.mjs';
import { createSyncSettings } from '../../core/plus/sync/settings.mjs';
import { createSyncEngine, SYNC_DEBOUNCE_MS, SYNC_RECEIVE_MS } from '../../core/plus/sync/engine.mjs';
import { createPlusSync } from '../../core/plus/sync/index.mjs';
import { decryptItem, deriveItemKeys, encryptItem, fromB64url, itemIdFor, itemPlaintext } from '../../core/plus/sync/crypto.mjs';
import { SETTING_SCOPES } from '../../core/settings-scope.mjs';

export const name = 'plus-sync-engine';
export const title = '同期のエンジン: 2 台で運ぶ・バイト列のまま・秘密情報と変数を運ばない・api には暗号文だけ・消す・両方で変えたら新しい方・5 秒まとめ・10 分ごと・1 本だけ・容量・切る・自分の書き込み・前の版の覚えの片付け・登録の外れ・始め直しの設定';

const UID = 'test-user';
const UID2 = 'test-user-rejoin';                  // 登録の外れと始め直しを見るアカウント
const SECRET = 'SECRET-VALUE-zq81x';           // 秘密情報と変数の値（作り物）
const MACHINE = 'machine-only-value-k3';         // sync: false の設定の値
const LIMIT = 9_876_543;                          // 偽の容量の上限（作り物）
const T0 = Date.parse('2026-03-01T00:00:00.000Z');
const PUT_FIELDS = ['baseRev', 'ciphertext', 'deleted', 'hostId', 'keyId'];

export default async function (t) {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ps-eng-')));
  const plus = await startFakePlus({ relayUrl: 'http://127.0.0.1:9' });
  plus.state.syncLimitBytes = LIMIT;
  // 券を知らない前の版の api の流れ（券・承認のある v2 の流れは plus-sync-admission）
  plus.state.noTickets = true;
  for (const uid of [UID, UID2]) {
    plus.state.accounts[uid] = { uid, email: 'user@example.com', provider: 'test', status: 'plus', plan: { id: 'plus', name: 'Plus' }, limits: null, usage: null, sync: {} };
  }
  const config = createPlusConfig({ env: { PLEIAD_PLUS_API: plus.url }, dataDir: path.join(tmp, 'cfg'), appVersion: 'test' });
  const put = async (file, data) => { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, data); };
  const exists = p => fs.stat(p).then(() => true, () => false);
  const engines = [];
  let hostSeq = 0;

  /** 1 台のホスト: 自分の <data>・秘密の置き場・設定・時計・watch・api の客（呼んだ口を数える） */
  async function makeHost(label, { uid = UID } = {}) {
    const root = path.join(tmp, label);
    const dataDir = path.join(root, 'data');
    const hostId = `host-${label}`;
    const clock = fakeClock(T0);
    const logs = [];
    const calls = [];
    const errors = [];
    let inFlight = 0, maxInFlight = 0;
    const base = createPlusClient({ config, getIdToken: async () => plus.issueIdToken(uid), appVersion: 'test' });
    const client = {
      async request(method, p, opts) {
        calls.push(`${method} ${p.split('?')[0]}`);
        inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
        try { return await base.request(method, p, opts); }
        catch (e) { errors.push(`${method} ${p.split('/').slice(0, 4).join('/')} ${e.status} ${e.code} ${e.message}${e.body?.current ? ' +current' : ''}`); throw e; }
        finally { inFlight--; }
      },
    };
    const secrets = createSecretStore({ file: path.join(dataDir, 'plus-secrets.json'), cipher: plainCipher });
    // 秘密情報と変数（値の置き場と、名前の置き場）
    const secretValues = createSecretStore({ file: path.join(dataDir, 'secret-values.json'), cipher: plainCipher });
    await secretValues.set('MY_TOKEN', SECRET);
    await put(path.join(dataDir, 'secrets.json'), JSON.stringify({ version: 1, items: [{ name: 'MY_TOKEN', note: SECRET }] }));
    // 設定（defineSetting の形の作り物）。colorish はアカウントだけに置けるキー、machineOnly は sync: false（PC ごとのキー）
    const store = {};
    const def = (key, prefKey, extra) => ({ key, prefKeys: [prefKey], sync: true, default: 'red', read: async () => store[key] ?? null, write: async (_c, v) => { store[key] = v; }, ...extra });
    const defs = [def('colorish', 'composerHistoryRecall'), def('machineOnly', 'shellTool', { sync: false, default: null })];
    const prefs = { migrations: [SETTING_SCOPES], scopes: { account: {}, host: {}, folders: {} } };
    const listeners = new Set();
    const settings = createSyncSettings({
      settings: defs,
      ctx: () => ({
        prefs: async () => prefs,
        // 既定に戻す: アカウントの層からキーを外す（作り物では値を消す）
        writes: { reset: async (where, prefKeys) => { for (const s of defs) if (where.scope === 'account' && s.prefKeys.some(k => prefKeys.includes(k))) delete store[s.key]; } },
      }),
      onWritten: k => { for (const fn of listeners) fn(k); },
    });
    const settingsEvents = { subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); } };
    const changeSetting = (key, value) => { store[key] = value; for (const fn of listeners) fn([key]); };
    // fs.watch の差し替え: 張った場所を覚え、試験から出来事を起こす
    const watchers = [];
    const watch = (dir, opts, listener) => { const w = { dir, listener, close() { w.closed = true; }, on() {} }; watchers.push(w); return w; };
    const emit = (file) => {
      for (const w of watchers) {
        if (w.closed) continue;
        const rel = path.relative(w.dir, file);
        if (!rel.startsWith('..') && !path.isAbsolute(rel)) w.listener('change', rel);
      }
    };
    let h = null;
    const keys = createSyncKeys({ client, secrets, uid: () => uid, hostId: () => hostId, log: l => logs.push(l), onShared: to => h?.engine.noteShared(to) });
    const targets = createSyncTargets({ dataDir, settings, log: l => logs.push(l) });
    const statuses = [];
    let hostLost = 0;   // onHostLost（403 host）の回数
    // 同じ <data>・鍵の置き場のまま、エンジンを作り直せる（起動し直し。手元の覚えを読み直す）
    const build = () => {
      const e = createSyncEngine({
        client, keys, targets, dataDir, uid: () => uid, hostId: () => hostId, log: l => logs.push(l), settingsEvents, clock, watch,
        onStatus: s => statuses.push(s), onHostLost: () => { hostLost++; },
      });
      engines.push(e);
      return e;
    };
    plus.state.hosts[hostId] = {
      hostId, uid, publicKey: 'not-used', name: label, platform: 'linux', online: false, lastSeenAt: null,
      syncPublicKey: await keys.publicKey(), createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, ++hostSeq)).toISOString(), deviceCount: 0,
    };
    const skill = (...rel) => path.join(targets.skillRoots.pleiad, ...rel);
    h = {
      label, hostId, dataDir, clock, logs, calls, errors, engine: build(), targets, keys, secrets, settings, settingsEvents, store, changeSetting, emit, statuses, skill,
      maxInFlight: () => maxInFlight, resetInFlight: () => { maxInFlight = 0; }, hostLost: () => hostLost,
      reopen() { h.engine.stop(); h.engine = build(); return h.engine; },
    };
    return h;
  }

  // タイマーから始まった回は待てる約束を返さないので、engine.idle() で回と回の外の続き（watch の出来事の確かめなど）が終わるのを待つ
  const settle = async (h) => {
    await h.clock.flush();
    await h.engine.idle();
  };
  const adv = async (h, ms) => { await h.clock.advance(ms); await settle(h); };
  const itemPuts = () => plus.state.syncBodies.filter(b => b.method === 'PUT' && b.path.startsWith('/v1/sync/items/'));
  const count = (h, what) => h.calls.filter(c => c === what).length;
  const resetsOf = () => plus.state.syncBodies.filter(x => x.path === '/v1/sync/reset').length;
  // 前の版の受け入れ待ち・競合の写し（この版は作らない）
  const leftovers = async h => (await exists(path.join(h.dataDir, 'plus', 'sync-inbox'))) || (await exists(path.join(h.dataDir, 'plus', 'sync-conflicts')));
  /** K でサーバーの全項目を開き、論理名を返す（開けないものは null） */
  const openAll = (k, ledgerOf, uid) => {
    const { enc, id } = deriveItemKeys(fromB64url(k.key));
    return Object.entries(ledgerOf.items).filter(([, it]) => it.ciphertext)
      .map(([itemId, it]) => decryptItem({ encKey: enc, idKey: id, keyId: ledgerOf.keyId, uid, itemId, rev: it.rev, ciphertext: it.ciphertext })?.path ?? null);
  };
  const oldClient = createPlusClient({ config, getIdToken: async () => plus.issueIdToken(UID), appVersion: 'test' });
  /** 前の版の PC が同じ K で上げた項目（この版では運ばない論理名）。前の版の手元の覚えの形で返す */
  async function putOld(k, hostId, logical, text) {
    const { enc, id } = deriveItemKeys(fromB64url(k.key));
    const itemId = itemIdFor(id, logical);
    const plaintext = itemPlaintext({ path: logical, mtime: T0, content: Buffer.from(text) });
    const ciphertext = encryptItem({ encKey: enc, keyId: k.keyId, uid: UID, itemId, rev: 1, plaintext });
    const out = await oldClient.request('PUT', `/v1/sync/items/${itemId}`, { body: { baseRev: 0, keyId: k.keyId, ciphertext, deleted: false, hostId } });
    return { itemId, rev: out.rev, sha256: crypto.createHash('sha256').update(text).digest('hex'), deleted: false, mtime: plaintext.mtime };
  }
  /** 手元の覚え（sync-state.json）に、前の版が書いた項目を足す（エンジンを作り直して読ませる） */
  const addOld = async (h, recs) => {
    const st = JSON.parse(await fs.readFile(h.engine.stateFile, 'utf8'));
    Object.assign(st.items, recs);
    await fs.writeFile(h.engine.stateFile, JSON.stringify(st));
  };

  try {
    // ================= A: 最初の 1 台 =================
    const a = await makeHost('a');
    const crlfBom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('---\r\nname: demo\r\ndescription: 試験\r\n---\r\n本文 line\r\nlast line without newline', 'utf8')]);
    await put(a.skill('demo', 'SKILL.md'), crlfBom);
    await put(a.skill('mine', 'SKILL.md'), 'pleiad skill\n');
    // 秘密の名前・.env は skill の置き場の中にあっても運ばない
    await put(a.skill('demo', 'secret-notes.md'), SECRET);
    await put(a.skill('demo', '.env'), `TOKEN=${SECRET}`);
    a.store.colorish = 'blue';
    a.store.machineOnly = MACHINE;

    await a.engine.start();
    const ledger = plus.state.sync[UID];
    t.ok('A: 鍵を作り、手元の項目を上げて idle', a.engine.status().state === 'idle' && Boolean(ledger?.keyId) && Object.keys(ledger.items).length === 3,
      JSON.stringify({ status: a.engine.status(), items: Object.keys(ledger?.items ?? {}).length, logs: a.logs }));
    t.ok('A: lastSyncedAt は時計の今', a.engine.status().lastSyncedAt === new Date(T0).toISOString());
    t.ok('A: 状態に api の返す totalBytes と limitBytes が載る', a.engine.status().limitBytes === LIMIT);
    t.ok('A: watch は Pleiad の skill の置き場に張る', a.engine.watching().includes(a.targets.skillRoots.pleiad), JSON.stringify(a.engine.watching()));
    t.ok('A: 状態に受け入れ待ち・写しの数は無い', !('inbox' in a.engine.status()) && !('conflicts' in a.engine.status()), JSON.stringify(a.engine.status()));

    // ================= B: 2 台目は鍵を待つ → A が渡す → 受ける =================
    const b = await makeHost('b');
    await put(b.skill('from-b', 'SKILL.md'), 'written on b\n');
    await b.engine.start();
    t.ok('B: 自分宛ての鍵が無いので waiting_key（項目を上げない）', b.engine.status().state === 'waiting_key' && count(b, 'PUT /v1/sync/items') === 0);
    // A の 5 分ごとの見回りで鍵を渡す
    await adv(a, 5 * 60_000);
    t.ok('A: 5 分ごとの見回りで B に鍵を渡す', ledger.keys[b.hostId]?.wrappedBy === a.hostId, JSON.stringify(Object.keys(ledger.keys)));
    await b.engine.run();
    t.ok('B: 鍵を受けて idle', b.engine.status().state === 'idle', JSON.stringify({ s: b.engine.status(), logs: b.logs }));
    const bSkill = await fs.readFile(b.skill('demo', 'SKILL.md')).catch(() => null);
    t.ok('B: 届いた skill は待たずに書く（受け入れ待ちを作らない）', bSkill !== null && !(await leftovers(b)));
    t.ok('B: BOM・CRLF・末尾の改行の無さを含めて同じバイト列で届く', bSkill?.equals(crlfBom) === true);
    t.ok('B: ほかの Pleiad の skill も届く', (await fs.readFile(b.skill('mine', 'SKILL.md'), 'utf8').catch(() => '')) === 'pleiad skill\n');
    t.ok('B: sync の設定は normalize を通して届く・sync: false の設定は届かない', b.store.colorish === 'blue' && b.store.machineOnly === undefined);
    t.ok('B: 秘密の名前・.env のファイルは届かない', !(await exists(b.skill('demo', 'secret-notes.md'))) && !(await exists(b.skill('demo', '.env'))));
    t.ok('B: 受けたファイルの mtime は送った側の mtime', Math.abs((await fs.stat(b.skill('demo', 'SKILL.md'))).mtimeMs - (await fs.stat(a.skill('demo', 'SKILL.md'))).mtimeMs) < 2000);
    await a.engine.run();
    t.ok('A: B の skill を受ける', (await fs.readFile(a.skill('from-b', 'SKILL.md'), 'utf8').catch(() => '')) === 'written on b\n');

    // ---- 自分で書いたものは上げ直さない
    const bPutsBefore = count(b, 'PUT /v1/sync/items'), bStateBefore = count(b, 'GET /v1/sync/state');
    b.emit(b.skill('demo', 'SKILL.md'));
    await settle(b);
    await adv(b, SYNC_DEBOUNCE_MS + 1000);
    t.ok('B: 受けて書いたファイルの watch の出来事では回さない・上げ直さない',
      count(b, 'PUT /v1/sync/items') === bPutsBefore && count(b, 'GET /v1/sync/state') === bStateBefore, JSON.stringify(b.calls.slice(-5)));

    // ================= 秘密情報と変数を運ばない・運営は中身を読めない =================
    const wire = JSON.stringify(plus.state.syncBodies) + JSON.stringify(plus.state.sync) + JSON.stringify(plus.state.calls) + JSON.stringify(plus.state.hosts);
    t.ok('秘密情報と変数の値は、api に届いた本文・台帳のどこにも無い', !wire.includes(SECRET) && !wire.includes(Buffer.from(SECRET).toString('base64')));
    t.ok('sync: false の設定の値も api に届かない', !wire.includes(MACHINE) && !wire.includes(Buffer.from(JSON.stringify(MACHINE)).toString('base64')));
    const plainBits = ['SKILL.md', 'skills/', 'settings/', 'colorish', 'demo', 'from-b', 'pleiad skill', 'written on b', '本文', 'name: demo', crlfBom.toString('base64')];
    const seen = plainBits.filter(s => wire.includes(s));
    t.ok('api に届くのは暗号文だけ（論理名・中身・その base64 が本文・台帳に出ない）', seen.length === 0, seen.join());
    const kA = await a.secrets.get(SYNC_ACCOUNT_KEY);
    const kBuf = fromB64url(kA.key);
    t.ok('K は api に届かない（どの形でも）', [kBuf.toString('base64url'), kBuf.toString('base64'), kBuf.toString('hex')].every(s => !wire.includes(s)));
    // K を持つ側として api の全項目を開き、秘密が暗号文の中にも入っていないことを見る
    const { enc, id } = deriveItemKeys(kBuf);
    const opened = Object.entries(ledger.items).filter(([, it]) => it.ciphertext).map(([itemId, it]) =>
      decryptItem({ encKey: enc, idKey: id, keyId: ledger.keyId, uid: UID, itemId, rev: it.rev, ciphertext: it.ciphertext }));
    t.ok('K を持つ側が開いても、全項目が開け、秘密情報と変数・秘密の名前・sync: false の設定は入っていない',
      opened.length > 0 && opened.every(Boolean)
      && opened.every(o => !o.path.includes('secret') && !o.path.includes('.env') && !o.path.includes('machineOnly') && !o.content.toString('latin1').includes(SECRET) && !o.content.toString('utf8').includes(MACHINE)),
      JSON.stringify(opened.map(o => o?.path)));
    t.ok('運ぶのは Pleiad の skill とアカウントの設定だけ', opened.every(o => o.path.startsWith('skills/pleiad/') || o.path === 'settings/colorish'), JSON.stringify(opened.map(o => o?.path)));
    t.ok('K の無い者（別の K）には開けない', Object.entries(ledger.items).filter(([, it]) => it.ciphertext).every(([itemId, it]) => {
      const other = deriveItemKeys(crypto.randomBytes(32));
      return decryptItem({ encKey: other.enc, idKey: other.id, keyId: ledger.keyId, uid: UID, itemId, rev: it.rev, ciphertext: it.ciphertext }) === null;
    }));
    const localLedger = await fs.readFile(a.engine.stateFile, 'utf8');
    t.ok('手元の覚え（sync-state.json）にも秘密の値・鍵は無い', !localLedger.includes(SECRET) && !localLedger.includes(kA.key) && !localLedger.includes('secret-notes'));
    const putKeys = itemPuts().map(p => Object.keys(JSON.parse(p.body)).sort().join());
    t.ok('PUT items には決めた欄（baseRev・keyId・ciphertext・deleted・hostId）だけを送る', putKeys.length > 0 && putKeys.every(k => k === PUT_FIELDS.join()), [...new Set(putKeys)].join(' | '));
    const allLogs = [...a.logs, ...b.logs].join('\n');
    t.ok('ログに論理名・中身・秘密を出さない', !/SKILL\.md|skills\/|settings\/|colorish|pleiad skill|demo/.test(allLogs) && !allLogs.includes(SECRET), allLogs);

    // ================= 手元の変更: 5 秒まとめ =================
    await put(a.skill('demo', 'extra.md'), 'one');
    const aState0 = count(a, 'GET /v1/sync/state');
    a.emit(a.skill('demo', 'extra.md'));
    await adv(a, 2000);
    await put(a.skill('demo', 'extra2.md'), 'two');
    a.emit(a.skill('demo', 'extra2.md'));
    a.emit(a.skill('demo', 'node_modules', 'x.js'));
    await adv(a, SYNC_DEBOUNCE_MS - 2000 - 1);
    t.ok('最初の変更から 5 秒たつまでは回さない', count(a, 'GET /v1/sync/state') === aState0);
    await adv(a, 1);
    t.ok('5 秒たったら、まとめて 1 回だけ回す', count(a, 'GET /v1/sync/state') === aState0 + 1 && Object.keys(ledger.items).length === 6, JSON.stringify({ n: count(a, 'GET /v1/sync/state') - aState0, items: Object.keys(ledger.items).length }));
    const aState1 = count(a, 'GET /v1/sync/state');
    a.emit(a.skill('demo', 'node_modules', 'y.js'));
    a.emit(a.skill('demo', '.git', 'HEAD'));
    await adv(a, SYNC_DEBOUNCE_MS + 1);
    t.ok('入れないもの（node_modules・.git）の出来事では回さない', count(a, 'GET /v1/sync/state') === aState1);

    // ---- 設定の変更も 5 秒まとめで上げる
    a.changeSetting('colorish', 'green');
    a.changeSetting('machineOnly', 'machine-2');
    await adv(a, SYNC_DEBOUNCE_MS);
    t.ok('設定の変更で回して上げる', count(a, 'GET /v1/sync/state') === aState1 + 1);

    // ================= 10 分ごとに受ける =================
    const bState0 = count(b, 'GET /v1/sync/items');
    await adv(b, T0 + SYNC_RECEIVE_MS - 1 - b.clock.now());   // B を start したのは T0
    t.ok('B: 10 分たつまでは受けに行かない（5 分の見回りは鍵だけ）', count(b, 'GET /v1/sync/items') === bState0);
    await adv(b, 1);
    t.ok('B: 10 分ごとに受ける', count(b, 'GET /v1/sync/items') > bState0 && (await fs.readFile(b.skill('demo', 'extra2.md'), 'utf8').catch(() => '')) === 'two' && b.store.colorish === 'green');
    t.ok('B: sync: false の設定は変えても届かない', b.store.machineOnly === undefined);

    // ================= 同時に 1 本だけ =================
    a.resetInFlight();
    const s0 = count(a, 'GET /v1/sync/state');
    const p1 = a.engine.run(), p2 = a.engine.run(), p3 = a.engine.run();
    await Promise.all([p1, p2, p3]);
    t.ok('回っている間の呼び出しは同じ回を返し、終わったあとに 1 回だけまとめて回す', p1 === p2 && p2 === p3 && count(a, 'GET /v1/sync/state') - s0 === 2);
    t.ok('同時に api を呼ぶのは 1 本だけ', a.maxInFlight() === 1);

    // ================= 消すのが伝わる =================
    await fs.rm(a.skill('demo', 'extra.md'));
    a.emit(a.skill('demo', 'extra.md'));
    await adv(a, SYNC_DEBOUNCE_MS);
    const delPut = itemPuts().at(-1);
    t.ok('A: 消した項目を deleted: true で上げる', JSON.parse(delPut.body).deleted === true);
    await b.engine.run();
    t.ok('B: 消したのが届いてファイルが消える', !(await exists(b.skill('demo', 'extra.md'))) && (await exists(b.skill('demo', 'extra2.md'))));
    a.changeSetting('colorish', 'red');   // 既定に戻す → 項目は消える
    await adv(a, SYNC_DEBOUNCE_MS);
    await b.engine.run();
    t.ok('既定に戻した設定は、ほかの PC でもアカウントの層から外れる（既定に戻る）', b.store.colorish === undefined, String(b.store.colorish));

    // ================= 両方で変えたファイル: 平文の mtime の新しい方を採り、負けた方は残さない =================
    const target = 'conflict.md';
    const stamp = async (file, ms) => fs.utimes(file, new Date(ms), new Date(ms));
    await put(a.skill('demo', target), 'base');
    await a.engine.run(); await b.engine.run();
    await put(a.skill('demo', target), 'from a');
    await stamp(a.skill('demo', target), T0 + 100_000);
    await put(b.skill('demo', target), 'from b');
    await stamp(b.skill('demo', target), T0 + 200_000);
    await a.engine.run();
    await b.engine.run();
    t.ok('両方で変えたファイル: 手元の方が新しければ、相手の版で書き換えない', (await fs.readFile(b.skill('demo', target), 'utf8')) === 'from b');
    await a.engine.run();
    t.ok('もう一方は、前の回から手元を変えていないので新しい版を受けてそろう', (await fs.readFile(a.skill('demo', target), 'utf8')) === 'from b');
    t.ok('負けた版の写し・受け入れ待ちを作らない', !(await leftovers(a)) && !(await leftovers(b)));
    const putsSettled = itemPuts().length;
    await a.engine.run(); await b.engine.run();
    t.ok('そろったあとは上げ直さない', itemPuts().length === putsSettled);
    await put(a.skill('demo', target), 'newer on a');
    await stamp(a.skill('demo', target), T0 + 400_000);
    await put(b.skill('demo', target), 'older on b');
    await stamp(b.skill('demo', target), T0 + 300_000);
    await a.engine.run();
    await b.engine.run();
    t.ok('相手の方が新しければ相手の版を採る（手元の版は残さない）', (await fs.readFile(b.skill('demo', target), 'utf8')) === 'newer on a' && !(await leftovers(b)));
    await a.engine.run();
    t.ok('採られた側はそのまま', (await fs.readFile(a.skill('demo', target), 'utf8')) === 'newer on a');

    // ---- 設定: 両方で変えたら新しい方を採る（写しは残さない）
    await adv(b, Math.max(0, a.clock.now() - b.clock.now()) + 60_000);
    a.changeSetting('colorish', 'purple');   // A の時計で先
    await adv(a, SYNC_DEBOUNCE_MS);
    b.changeSetting('colorish', 'orange');   // B の時計で後
    await adv(b, SYNC_DEBOUNCE_MS);
    t.ok('設定の競合: 新しい方（B）を採り、写しを作らない', b.store.colorish === 'orange' && !(await leftovers(b)), String(b.store.colorish));
    await a.engine.run();
    t.ok('設定の競合: 勝った値がもう一方にも届く', a.store.colorish === 'orange');

    // ================= 1MB を超える項目 =================
    await put(a.skill('demo', 'big.bin'), crypto.randomBytes(900 * 1024));   // ファイルは 1MB 以下でも、平文（JSON）は 1MB を超える
    const putsBig = itemPuts().length;
    await a.engine.run();
    t.ok('平文が 1MB を超える項目は api に送らず、ログに too large', itemPuts().length === putsBig && a.logs.some(l => l.startsWith('sync item too large')) && a.engine.status().state === 'idle');
    await fs.rm(a.skill('demo', 'big.bin'));
    // api の 413 too_large: 中身が変わるまで上げ直さない
    plus.state.syncItemLimit = 300;
    await put(a.skill('demo', 'medium.md'), 'm'.repeat(400));
    await a.engine.run();
    const putsMed = itemPuts().length;
    await a.engine.run();
    t.ok('413 too_large の項目は中身が変わるまで上げ直さない', itemPuts().length === putsMed && a.engine.status().state === 'idle');
    plus.state.syncItemLimit = null;
    await put(a.skill('demo', 'medium.md'), 'm'.repeat(401));
    await a.engine.run();
    t.ok('中身が変われば上げ直す', itemPuts().length === putsMed + 1 && JSON.parse(itemPuts().at(-1).body).deleted === false);

    // ================= 容量の上限と戻り =================
    plus.state.syncLimitBytes = ledger.totalBytes + 50;   // 作り物の小さい上限
    await put(a.skill('demo', 'quota.md'), 'q'.repeat(2000));
    await a.engine.run();
    t.ok('容量を超えると 413 sync_quota で状態は quota、limitBytes は api の返す値', a.engine.status().state === 'quota' && a.engine.status().limitBytes === ledger.totalBytes + 50,
      JSON.stringify(a.engine.status()));
    t.ok('容量の上限では、その項目は台帳に載らない', !Object.values(ledger.items).some(it => it.ciphertext && it.size > 2000));
    await fs.rm(a.skill('demo', 'extra2.md'));
    await a.engine.run();
    t.ok('容量の上限でも、消すのは上げる', JSON.parse(itemPuts().at(-1).body).deleted === true);
    plus.state.syncLimitBytes = LIMIT;
    await a.engine.run();
    t.ok('上限が空けば戻り、残っていた項目を上げる', a.engine.status().state === 'idle' && a.engine.status().limitBytes === LIMIT && JSON.parse(itemPuts().at(-1).body).deleted === false);
    await b.engine.run();
    t.ok('戻ったあとの項目はほかの PC に届く', (await fs.readFile(b.skill('demo', 'quota.md'), 'utf8').catch(() => '')) === 'q'.repeat(2000));

    // ================= 409 rev を受けたら、受けてから上げ直す =================
    await put(a.skill('demo', 'race.md'), 'r0');
    await a.engine.run(); await b.engine.run();
    await put(b.skill('demo', 'race.md'), 'r-b');
    await stamp(b.skill('demo', 'race.md'), T0 + 20_000);
    await b.engine.run();
    // A は B の版を知らずに上げる → 409 rev → 受ける → A の方が新しいので上げ直す
    await put(a.skill('demo', 'race.md'), 'r-a');
    await stamp(a.skill('demo', 'race.md'), T0 + 30_000);
    const raceBodies = plus.state.syncBodies.length, raceErrors = a.errors.length;
    // 受ける口を 1 回だけ空で返させ、A に B の版を知らないまま上げさせる
    plus.state.syncFail.push({ method: 'GET', path: /^\/v1\/sync\/items$/, status: 200, extra: { items: [], cursor: 0, more: false } });
    await a.engine.run();
    const racePuts = plus.state.syncBodies.slice(raceBodies).filter(x => x.method === 'PUT' && x.path.startsWith('/v1/sync/items/'));
    t.ok('409 rev（current 付き）を受ける', a.errors.slice(raceErrors).some(e => e === 'PUT /v1/sync/items 409 conflict rev +current'), JSON.stringify(a.errors.slice(raceErrors)));
    t.ok('409 rev のあと、相手の古い版は書かず、手元の版を上げ直す', (await fs.readFile(a.skill('demo', 'race.md'), 'utf8')) === 'r-a' && !(await leftovers(a))
      && racePuts.length === 2 && JSON.parse(racePuts[1].body).baseRev === JSON.parse(racePuts[0].body).baseRev + 1, JSON.stringify(racePuts.map(x => x.body.slice(0, 40))));
    await b.engine.run();
    t.ok('上げ直した版がほかの PC に届く', (await fs.readFile(b.skill('demo', 'race.md'), 'utf8')) === 'r-a');
    plus.state.syncFail.length = 0;

    // ================= 誤りの扱い =================
    plus.state.syncFail.push({ method: 'GET', path: /^\/v1\/sync\/items$/, status: 429, code: 'rate_limited', message: 'slow down', headers: { 'retry-after': '42' } });
    await a.engine.run();
    t.ok('429: 状態は error（rate_limited）', a.engine.status().state === 'error' && a.engine.status().error === 'rate_limited');
    const s429 = count(a, 'GET /v1/sync/state');
    await adv(a, 41_000);
    t.ok('429: Retry-After の秒数までは呼ばない', count(a, 'GET /v1/sync/state') === s429);
    await adv(a, 1_000);
    t.ok('429: Retry-After のあとにやり直して戻る', count(a, 'GET /v1/sync/state') === s429 + 1 && a.engine.status().state === 'idle');
    plus.state.syncFail.push({ method: 'GET', path: /^\/v1\/sync\/items$/, status: 503, code: 'unavailable', message: 'down', count: 2 });
    await a.engine.run();
    const s503 = count(a, 'GET /v1/sync/state');
    await adv(a, 60_000);
    t.ok('503: 1 分あとにやり直す', count(a, 'GET /v1/sync/state') === s503 + 1 && a.engine.status().state === 'error');
    await adv(a, 2 * 60_000 - 1);
    t.ok('503 が続くと間を倍にする（2 分）', count(a, 'GET /v1/sync/state') === s503 + 1);
    await adv(a, 1);
    t.ok('間をおいたやり直しで戻る', count(a, 'GET /v1/sync/state') === s503 + 2 && a.engine.status().state === 'idle');

    // ================= 同期を切る =================
    plus.state.syncFail.push({ method: 'GET', path: /^\/v1\/sync\/items$/, status: 403, code: 'forbidden', message: 'sync_disabled' });
    await b.engine.run();
    t.ok('403 sync_disabled は disabled（誤りにしない）', b.engine.status().state === 'disabled' && b.engine.status().error === null);
    plus.state.accounts[UID].sync = { enabled: false };
    const putsOff = itemPuts().length;
    await put(a.skill('demo', 'while-off.md'), 'off');
    await a.engine.run();
    t.ok('アカウントの同期が切れていると disabled で、何も上げない', a.engine.status().state === 'disabled' && itemPuts().length === putsOff);
    plus.state.accounts[UID].sync = {};
    await a.engine.run();
    t.ok('入れ直すと上げる', a.engine.status().state === 'idle' && itemPuts().length === putsOff + 1);

    // ---- 401 は止める
    plus.state.syncFail.push({ method: 'GET', path: /^\/v1\/sync\/state$/, status: 401, code: 'unauthenticated', message: 'no', count: 5 });
    await b.engine.run();
    const b401 = count(b, 'GET /v1/sync/state');
    await adv(b, SYNC_RECEIVE_MS * 2);
    t.ok('401 は止める（error・やり直さない・見回りもしない）', b.engine.status().state === 'error' && count(b, 'GET /v1/sync/state') === b401);
    plus.state.syncFail.length = 0;

    // ================= 前の版から上がってきた PC: 運ばない論理名の覚えを外し、1 回だけ作り直す =================
    // 前の版の A が ~/.claude/skills・~/.agents/skills・全体の指示ファイル・PC ごとの設定を上げていた（サーバーと手元の覚えに残っている）
    a.engine.stop();
    const oldKeyId = ledger.keyId;
    const oldNames = ['skills/claude/legacy/SKILL.md', 'skills/agents/legacy/SKILL.md', 'instructions/claude', 'settings/machineOnly'];
    const oldRecs = {};
    for (const logical of oldNames) oldRecs[logical] = await putOld(await a.secrets.get(SYNC_ACCOUNT_KEY), a.hostId, logical, `old ${logical}\n`);
    await addOld(a, oldRecs);
    t.ok('前の版の項目がサーバーに載っている（試験の前提）', openAll(await a.secrets.get(SYNC_ACCOUNT_KEY), ledger, UID).filter(p => oldNames.includes(p)).length === oldNames.length);
    const resets0 = resetsOf(), bodies0 = plus.state.syncBodies.length;
    a.reopen();
    await a.engine.start();
    const afterPurge = JSON.parse(await fs.readFile(a.engine.stateFile, 'utf8'));
    t.ok('A: 手元の覚えから運ばない論理名を外す（片付けの印も残らない）', oldNames.every(n => !(n in afterPurge.items)) && afterPurge.purge === undefined && Object.keys(afterPurge.items).length > 0,
      JSON.stringify(Object.keys(afterPurge.items)));
    t.ok('A: 1 回だけ作り直す（reset を 1 回送り、鍵が替わる）', resetsOf() === resets0 + 1 && ledger.keyId !== oldKeyId && a.engine.status().state === 'idle',
      JSON.stringify({ resets: resetsOf() - resets0, s: a.engine.status() }));
    const purgePuts = plus.state.syncBodies.slice(bodies0).filter(x => x.method === 'PUT' && x.path.startsWith('/v1/sync/items/'));
    t.ok('A: 消した印（deleted: true）を 1 つも上げない', purgePuts.length > 0 && purgePuts.every(x => JSON.parse(x.body).deleted === false), String(purgePuts.length));
    const kNew = await a.secrets.get(SYNC_ACCOUNT_KEY);
    const pathsNew = openAll(kNew, ledger, UID);
    t.ok('サーバーに残っていた運ばない項目は作り直しで無くなり、新しい鍵で運ぶ論理名だけが載る',
      kNew.keyId === ledger.keyId && pathsNew.length > 0 && pathsNew.every(p => p && a.targets.carried(p)) && Object.values(ledger.items).every(it => it.keyId === ledger.keyId), JSON.stringify(pathsNew));
    await a.engine.run();
    a.reopen();
    await a.engine.start();
    t.ok('作り直しは 1 回だけ（回し直しても、起動し直しても送らない）', resetsOf() === resets0 + 1 && a.engine.status().state === 'idle');
    b.engine.stop(); await b.engine.start();
    t.ok('作り直した PC が新しい鍵を渡し、ほかの PC は新しい鍵で受け直す（手元の skill はそのまま）', b.engine.status().state === 'idle' && (await b.secrets.get(SYNC_ACCOUNT_KEY))?.keyId === ledger.keyId
      && (await fs.readFile(b.skill('demo', 'SKILL.md'))).equals(crlfBom) && (await exists(b.skill('from-b', 'SKILL.md'))), JSON.stringify({ s: b.engine.status(), logs: b.logs.slice(-5) }));

    // ---- 止める
    a.engine.stop();
    t.ok('stop で off・タイマーも watch も残らない', a.engine.status().state === 'off' && a.clock.pending() === 0 && a.engine.watching().length === 0);

    // ================= アカウントの停止と再開（index.mjs の update()）=================
    // A の置き場と鍵のまま、セッションと登録を差し替えて createPlusSync から回す。人の操作（今すぐ同期・起動し直し）はしない
    const clockS = fakeClock(a.clock.now());
    const callsS = [];
    let readAt = 1;
    let snap = { signedIn: true, account: { uid: UID, status: 'plus' }, accountReadAt: readAt };
    const readAccount = status => { readAt += 1; snap = { ...snap, account: { ...snap.account, status }, accountReadAt: readAt }; };
    const baseS = createPlusClient({ config, getIdToken: async () => plus.issueIdToken(UID), appVersion: 'test' });
    const clientS = {
      async request(m, p, o) {
        callsS.push(`${m} ${p.split('?')[0]}`);
        return baseS.request(m, p, o);
      },
    };
    const keyNow = ledger.keyId;
    const sync = createPlusSync({
      session: { client: clientS, snapshot: () => snap },
      host: () => ({ state: 'registered', hostId: a.hostId }), secrets: a.secrets, dataDir: a.dataDir, settings: a.settings, settingsEvents: a.settingsEvents,
      clock: clockS, watch: () => ({ close() {}, on() {} }),
    });
    engines.push(sync.engine);
    const hs = { clock: clockS, engine: sync.engine };
    const countS = what => callsS.filter(c => c === what).length;
    await sync.update();
    t.ok('停止の前: update() で回して idle（作り直さない）', sync.getSyncStatus().state === 'idle' && ledger.keyId === keyNow && resetsOf() === resets0 + 1, JSON.stringify(sync.getSyncStatus()));

    // 10 分ごとの受け取りで 403 account_disabled
    plus.state.syncFail.push({ method: 'GET', path: /^\/v1\/sync\/state$/, status: 403, code: 'account_disabled', message: 'disabled', count: 100 });
    await adv(hs, SYNC_RECEIVE_MS);
    const stopped = sync.getSyncStatus();
    t.ok('403 account_disabled: error ではなく stopped（理由は account_disabled）', stopped.state === 'stopped' && stopped.error === 'account_disabled', JSON.stringify(stopped));
    t.ok('403 account_disabled: タイマーを残さない（受け取りも鍵の受け渡しも張り直さない）', clockS.pending() === 0, String(clockS.pending()));
    const stoppedState = countS('GET /v1/sync/state');
    readAccount('disabled');
    await sync.update();
    await adv(hs, SYNC_RECEIVE_MS * 2);
    t.ok('停止の間（disabled と読めている）: api を呼ばず、stopped のまま', countS('GET /v1/sync/state') === stoppedState && sync.getSyncStatus().state === 'stopped');

    // 再開: アカウントを plus と読み直して update() → 1 回回って idle（error が残らない）
    plus.state.syncFail.length = 0;
    readAccount('plus');
    await sync.update();
    t.ok('再開: plus と読めた update() で 1 回回って idle', sync.getSyncStatus().state === 'idle' && sync.getSyncStatus().error === null && countS('GET /v1/sync/state') === stoppedState + 1,
      JSON.stringify({ s: sync.getSyncStatus(), n: countS('GET /v1/sync/state') - stoppedState }));
    const itemsBefore = countS('GET /v1/sync/items');
    await adv(hs, SYNC_RECEIVE_MS);
    t.ok('再開: 10 分たつと受け取りが走る（タイマーを張り直している）', countS('GET /v1/sync/items') === itemsBefore + 1 && sync.getSyncStatus().state === 'idle',
      JSON.stringify({ n: countS('GET /v1/sync/items') - itemsBefore, s: sync.getSyncStatus() }));

    // セッションがまだ plus と読んでいる間に api が not_plus を返した: 新しく plus と読めるまで回さない
    plus.state.syncFail.push({ method: 'GET', path: /^\/v1\/sync\/state$/, status: 403, code: 'not_plus', message: 'not plus', count: 100 });
    await adv(hs, SYNC_RECEIVE_MS);
    t.ok('403 not_plus: stopped（理由は not_plus）', sync.getSyncStatus().state === 'stopped' && sync.getSyncStatus().error === 'not_plus', JSON.stringify(sync.getSyncStatus()));
    plus.state.syncFail.length = 0;
    const notPlusState = countS('GET /v1/sync/state');
    await sync.update();
    t.ok('not_plus のあと、アカウントを読み直さないままの update() では回さない', countS('GET /v1/sync/state') === notPlusState && sync.getSyncStatus().state === 'stopped');
    readAccount('plus');
    await sync.update();
    t.ok('not_plus のあと、plus と読み直した update() で回して idle', sync.getSyncStatus().state === 'idle' && countS('GET /v1/sync/state') === notPlusState + 1);
    for (const reason of ['401', 'refresh_denied', 'logout']) {
      snap = { signedIn: false, reason, account: null };
      await sync.update();
      t.ok(`${reason}: サインアウトしても同期の鍵が残る`, (await a.secrets.get(SYNC_ACCOUNT_KEY))?.keyId === keyNow);
      snap = { signedIn: true, account: { uid: UID, status: 'plus' }, accountReadAt: ++readAt };
      await sync.update();
      t.ok(`${reason}: 同じアカウントに戻れば同期が続く`, sync.getSyncStatus().state === 'idle'
        && (await a.secrets.get(SYNC_ACCOUNT_KEY))?.keyId === keyNow);
    }
    snap = { signedIn: true, account: { uid: 'other-user', status: 'free' }, accountReadAt: ++readAt };
    await sync.update();
    const afterSwitch = JSON.parse(await fs.readFile(sync.engine.stateFile, 'utf8'));
    t.ok('別のアカウントでは前の鍵と同期の記録を捨てる', !(await a.secrets.get(SYNC_ACCOUNT_KEY)) && afterSwitch.keyId == null);
    sync.stop();

    // ================= 鍵を持つ PC が外れた（運営の画面）→ 新しい PC は消さずに待つ → 外れた PC が登録し直す =================
    const a2 = await makeHost('a2', { uid: UID2 });
    await put(a2.skill('mine-a2', 'SKILL.md'), 'skill on a2\n');
    a2.store.colorish = 'blue';
    await a2.engine.start();
    const l2 = plus.state.sync[UID2];
    const key1 = l2.keyId;
    const live = () => Object.values(l2.items).filter(it => it.deleted !== true).length;
    const items1 = live();
    t.ok('外れの前: A2 が鍵を作って項目を上げる', a2.engine.status().state === 'idle' && Boolean(key1) && items1 >= 2, JSON.stringify({ s: a2.engine.status(), items1 }));
    const a2Row = { ...plus.state.hosts[a2.hostId] };
    plus.unbindHost(a2.hostId, 'admin');
    const c2 = await makeHost('c2', { uid: UID2 });
    await put(c2.skill('mine-c2', 'SKILL.md'), 'skill on c2\n');
    c2.store.colorish = 'pink';
    const resets2 = resetsOf();
    await c2.engine.start();
    const c2Wait = c2.engine.status();
    t.ok('鍵を持つ PC が外れても、データがあれば新しい PC は始め直さずに待つ（reset を送らない・項目と keyId はそのまま）',
      c2Wait.state === 'waiting_key' && resetsOf() === resets2 && l2.keyId === key1 && live() === items1,
      JSON.stringify(c2Wait));
    t.ok('活動中の PC が居なければ自動で始め直す準備をする', c2Wait.wait?.kind === 'preparing', JSON.stringify(c2Wait.wait));
    // 外れた A2: 403 host → unregistered で止まり、上へ 1 回だけ知らせる
    await put(a2.skill('mine-a2', 'more.md'), 'while removed\n');
    await a2.engine.run();
    t.ok('外れた PC は 403 host で unregistered（error にしない・やり直しのタイマーを残さない）',
      a2.engine.status().state === 'unregistered' && a2.engine.status().error === null && a2.clock.pending() === 0, JSON.stringify(a2.engine.status()));
    t.ok('403 host で onHostLost を 1 回呼ぶ', a2.hostLost() === 1);
    await a2.engine.start();
    t.ok('外れたままもう一度回しても、onHostLost は呼び直さない', a2.engine.status().state === 'unregistered' && a2.hostLost() === 1, JSON.stringify({ s: a2.engine.status(), n: a2.hostLost(), logs: a2.logs.slice(-4) }));
    // 登録し直す（PUT /v1/hosts が鍵の行の detachedAt を外す。登録の側の動きは plus-hosts で確かめる）
    plus.state.hosts[a2.hostId] = a2Row;
    l2.keys[a2.hostId].detachedAt = null;
    delete plus.state.hostsRemoved[a2.hostId];
    await a2.engine.start();
    t.ok('登録し直した A2 は、元の鍵のまま回り直す（作り直さない）', a2.engine.status().state === 'idle' && l2.keyId === key1 && (await a2.secrets.get(SYNC_ACCOUNT_KEY))?.keyId === key1);
    t.ok('登録し直した A2 が C2 に鍵を渡す', l2.keys[c2.hostId]?.wrappedBy === a2.hostId && l2.keys[c2.hostId].keyId === key1);
    t.ok('鍵を渡した PC の状態の sharedTo に、渡した先（名前つき）が載る',
      a2.engine.status().sharedTo.length === 1 && a2.engine.status().sharedTo[0].hostId === c2.hostId && a2.engine.status().sharedTo[0].name === 'c2', JSON.stringify(a2.engine.status().sharedTo));
    await c2.engine.run();
    t.ok('C2 は鍵を受けて、A2 の項目を受ける', c2.engine.status().state === 'idle' && c2.engine.status().wait === null
      && (await fs.readFile(c2.skill('mine-a2', 'more.md'), 'utf8').catch(() => '')) === 'while removed\n');
    t.ok('初めて加わる PC は、アカウントの設定を採る（手元の pink ではなく blue）', c2.store.colorish === 'blue');
    t.ok('どの PC の手元のファイルも消えない', await exists(a2.skill('mine-a2', 'SKILL.md')) && await exists(c2.skill('mine-c2', 'SKILL.md')));
    await a2.engine.run();
    t.ok('C2 の手元にあったものも A2 に届く', (await fs.readFile(a2.skill('mine-c2', 'SKILL.md'), 'utf8').catch(() => '')) === 'skill on c2\n');

    // ================= 始め直したあと、鍵を受けた PC の設定が負けない =================
    // A2 を止めた（PC を落とした）間に、A2 の設定を変える。C2 を前の版から上げ直す（覚えに運ばない論理名がある）と、
    // 鍵を持つ C2 は確かめ無しで 1 回だけ作り直す
    a2.engine.stop();
    a2.store.colorish = 'green';
    c2.engine.stop();
    await addOld(c2, { 'skills/claude/legacy-c2/SKILL.md': { itemId: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', rev: 1, sha256: '0'.repeat(64), deleted: false, mtime: new Date(T0).toISOString() } });
    c2.reopen();
    await c2.engine.start();
    const key2 = plus.state.sync[UID2].keyId;
    t.ok('前の版の覚えのあった C2（鍵を持つ）は、確かめ無しで 1 回だけ作り直す', key2 !== key1 && resetsOf() === resets2 + 1 && c2.engine.status().state === 'idle', JSON.stringify(c2.engine.status()));
    // A2 を起動し直す（C2 より後の時刻）。新しい鍵を受けて、覚えを空にしてから受ける
    await a2.clock.advance(c2.clock.now() - a2.clock.now() + 60_000);
    await a2.engine.start();
    t.ok('起動し直した A2 は新しい鍵で idle', a2.engine.status().state === 'idle' && (await a2.secrets.get(SYNC_ACCOUNT_KEY))?.keyId === key2, JSON.stringify(a2.engine.status()));
    t.ok('鍵が替わったあと、手元で変えていた設定は、始め直した PC の「初めて上げた設定」に負けない', a2.store.colorish === 'green');
    t.ok('作り直したあとも、どの PC の手元の skill も消えない', await exists(a2.skill('mine-a2', 'SKILL.md')) && await exists(c2.skill('mine-c2', 'SKILL.md')) && await exists(a2.skill('mine-c2', 'SKILL.md')));
    const a2Local = JSON.parse(await fs.readFile(a2.engine.stateFile, 'utf8'));
    t.ok('手元の覚えに rejoinedAt（鍵が替わった時刻）が残る（起動し直しても使う）', a2Local.keyId === key2 && a2Local.rejoinedAt === a2.clock.now(), JSON.stringify({ k: a2Local.keyId === key2, r: a2Local.rejoinedAt }));
    t.ok('鍵を渡した先（sharedTo）は起動し直しても、鍵が替わっても残る', a2.engine.status().sharedTo.some(s => s.hostId === c2.hostId));
    await c2.engine.run();
    t.ok('勝った A2 の設定が C2 に届く', c2.store.colorish === 'green');
  } finally {
    for (const e of engines) e.stop();
    await plus.close();
    await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
  }
}
