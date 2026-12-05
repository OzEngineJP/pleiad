// 同期で届いたものの書き方（core/plus/sync/engine.mjs）。偽の Plus と 2 台のホストで、
// 届いた Pleiad の skill は待たずに書く（新しいファイル・変更・消す）・自分の PC が出した変更を上げ直さない・
// 前の版が残した受け入れ待ち（<data>/plus/sync-inbox）と競合の写し（<data>/plus/sync-conflicts）は読まず、消しもしない・
// 前の版の PC が上げた運ばない論理名（~/.claude/skills・~/.agents/skills・全体の指示ファイル・PC ごとの設定）は受けない
// （書かない・消さない・消した印を上げない）・中身の無い消した印を受けない、を確かめる。
// 時計と fs.watch は差し替える。LLM も外のネットワークも使わない。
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
import { createSyncEngine, SYNC_DEBOUNCE_MS } from '../../core/plus/sync/engine.mjs';
import { deriveItemKeys, encryptItem, fromB64url, itemIdFor, itemPlaintext } from '../../core/plus/sync/crypto.mjs';
import { SETTING_SCOPES } from '../../core/settings-scope.mjs';

export const name = 'plus-sync-inbox';
export const title = '同期で届いたもの: Pleiad の skill は待たずに書く・自分の変更は上げ直さない・前の版の受け入れ待ちと写しに触れない・運ばない論理名は受けない・中身の無い消した印を受けない';

const UID = 'inbox-user';
const T0 = Date.parse('2026-03-01T00:00:00.000Z');

export default async function (t) {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ps-inbox-')));
  const plus = await startFakePlus({ relayUrl: 'http://127.0.0.1:9' });
  // 券を知らない前の版の api の流れ（券・承認のある v2 の流れは plus-sync-admission）
  plus.state.noTickets = true;
  plus.state.accounts[UID] = { uid: UID, email: 'user@example.com', provider: 'test', status: 'plus', plan: { id: 'plus', name: 'Plus' }, limits: null, usage: null, sync: {} };
  const config = createPlusConfig({ env: { PLEIAD_PLUS_API: plus.url }, dataDir: path.join(tmp, 'cfg'), appVersion: 'test' });
  const put = async (file, data) => { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, data); };
  const read = file => fs.readFile(file, 'utf8').catch(() => null);
  const exists = p => fs.stat(p).then(() => true, () => false);
  const engines = [];
  let hostSeq = 0;

  async function makeHost(label) {
    const root = path.join(tmp, label);
    const dataDir = path.join(root, 'data');
    const hostId = `host-${label}`;
    const clock = fakeClock(T0);
    const logs = [];
    const calls = [];
    const base = createPlusClient({ config, getIdToken: async () => plus.issueIdToken(UID), appVersion: 'test' });
    const client = { request(method, p, opts) { calls.push(`${method} ${p.split('?')[0]}`); return base.request(method, p, opts); } };
    const secrets = createSecretStore({ file: path.join(dataDir, 'plus-secrets.json'), cipher: plainCipher });
    const store = {};
    const listeners = new Set();
    // colorish はアカウントだけに置けるキー、machineOnly は PC ごとのキー（運ばない）
    const def = (key, prefKey, extra) => ({ key, prefKeys: [prefKey], sync: true, default: 'red', read: async () => store[key] ?? null, write: async (_c, v) => { store[key] = v; }, ...extra });
    const prefs = { migrations: [SETTING_SCOPES], scopes: { account: {}, host: {}, folders: {} } };
    const settings = createSyncSettings({
      settings: [def('colorish', 'composerHistoryRecall'), def('machineOnly', 'shellTool', { sync: false, default: null })],
      ctx: () => ({ prefs: async () => prefs, writes: { reset: async () => { delete store.colorish; } } }),
      onWritten: k => { for (const fn of listeners) fn(k); },
    });
    const watchers = [];
    const watch = (dir, _opts, listener) => { const w = { dir, listener, close() { w.closed = true; }, on() {} }; watchers.push(w); return w; };
    const emit = file => {
      for (const w of watchers) {
        const rel = path.relative(w.dir, file);
        if (!w.closed && !rel.startsWith('..') && !path.isAbsolute(rel)) w.listener('change', rel);
      }
    };
    let engine = null;
    const keys = createSyncKeys({ client, secrets, uid: () => UID, hostId: () => hostId, log: l => logs.push(l), onShared: to => engine?.noteShared(to) });
    const targets = createSyncTargets({ dataDir, settings, log: l => logs.push(l) });
    engine = createSyncEngine({
      client, keys, targets, dataDir, uid: () => UID, hostId: () => hostId, log: l => logs.push(l), clock, watch,
      settingsEvents: { subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); } },
    });
    engines.push(engine);
    plus.state.hosts[hostId] = {
      hostId, uid: UID, publicKey: 'not-used', name: label, platform: 'linux', online: false, lastSeenAt: null,
      syncPublicKey: await keys.publicKey(), createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, ++hostSeq)).toISOString(), deviceCount: 0,
    };
    return { label, hostId, dataDir, clock, logs, calls, engine, targets, secrets, store, emit, skill: (...rel) => path.join(targets.skillRoots.pleiad, ...rel) };
  }

  const settle = async h => { await h.clock.flush(); await h.engine.idle(); };
  const adv = async (h, ms) => { await h.clock.advance(ms); await settle(h); };
  const puts = h => h.calls.filter(c => c.startsWith('PUT /v1/sync/items/')).length;
  const rejected = h => h.logs.filter(l => l.startsWith('sync item rejected')).length;
  /** 前の版の PC が同じ K で上げた項目（この版では運ばない論理名） */
  const oldClient = createPlusClient({ config, getIdToken: async () => plus.issueIdToken(UID), appVersion: 'test' });
  async function putOld(k, hostId, logical, content, { deleted = false } = {}) {
    const { enc, id } = deriveItemKeys(fromB64url(k.key));
    const itemId = itemIdFor(id, logical);
    const cur = plus.state.sync[UID].items[itemId]?.rev ?? 0;
    const plaintext = itemPlaintext({ path: logical, mtime: T0 + 3_600_000, deleted, content: deleted ? null : Buffer.from(content), from: hostId });
    const ciphertext = encryptItem({ encKey: enc, keyId: k.keyId, uid: UID, itemId, rev: cur + 1, plaintext });
    await oldClient.request('PUT', `/v1/sync/items/${itemId}`, { body: { baseRev: cur, keyId: k.keyId, ciphertext, deleted, hostId } });
  }
  const SKILL = 'skills/pleiad/shared/SKILL.md';

  try {
    // ================= A が上げ、B が受ける =================
    const a = await makeHost('a');
    const b = await makeHost('b');
    await put(a.skill('shared', 'SKILL.md'), 'v1\n');
    a.store.colorish = 'blue';
    // 前の版が B に残した受け入れ待ち・競合の写し（この版は読まず、消しもしない）
    const oldInbox = path.join(b.dataDir, 'plus', 'sync-inbox', 'old-item');
    const oldConflict = path.join(b.dataDir, 'plus', 'sync-conflicts', 'old-copy.md');
    await put(path.join(oldInbox, 'incoming'), 'held by the previous version\n');
    await put(path.join(oldInbox, 'meta.json'), JSON.stringify({ from: 'host-x', at: new Date(T0).toISOString(), kind: 'change' }));
    await put(oldConflict, 'conflict copy\n');
    await a.engine.start();
    await b.engine.start();
    await adv(a, 5 * 60_000);   // A の見回りで B に鍵を渡す
    await b.engine.run();
    t.ok('B は鍵を受けて idle', b.engine.status().state === 'idle', JSON.stringify(b.engine.status()));
    t.ok('届いた Pleiad の skill は待たずに書く（同じバイト列）', (await read(b.skill('shared', 'SKILL.md'))) === 'v1\n');
    t.ok('設定の項目も書く', b.store.colorish === 'blue');
    t.ok('状態に受け入れ待ちの件数は無く、エンジンに受け入れ待ちの口も無い', !('inbox' in b.engine.status()) && b.engine.inbox === undefined, JSON.stringify(b.engine.status()));
    t.ok('前の版の受け入れ待ち・競合の写しは読まず、消しもしない',
      (await read(path.join(oldInbox, 'incoming'))) === 'held by the previous version\n' && (await exists(path.join(oldInbox, 'meta.json'))) && (await read(oldConflict)) === 'conflict copy\n');
    t.ok('受けて書いた B は、受けた版を上げ直さない', puts(b) === 0, String(puts(b)));

    // ================= 自分で書いたものは上げ直さない =================
    const putsB = puts(b);
    b.emit(b.skill('shared', 'SKILL.md'));
    await settle(b);
    await adv(b, SYNC_DEBOUNCE_MS + 1000);
    await b.engine.run();
    t.ok('受けて書いたファイルの watch の出来事でも上げ直さない', puts(b) === putsB, String(puts(b) - putsB));

    // ================= 変更が相手に届く =================
    await put(b.skill('shared', 'SKILL.md'), 'v2 from b\n');
    b.emit(b.skill('shared', 'SKILL.md'));
    await settle(b);
    await adv(b, SYNC_DEBOUNCE_MS);
    t.ok('B が変えた版を 1 回上げる', puts(b) === putsB + 1, String(puts(b) - putsB));
    await a.engine.run();
    t.ok('A には変更がそのまま届く', (await read(a.skill('shared', 'SKILL.md'))) === 'v2 from b\n');
    const putsA = puts(a);
    await a.engine.run();
    t.ok('受けた A は上げ直さない', puts(a) === putsA);

    // ================= 消すのも伝わる =================
    await put(a.skill('gone', 'SKILL.md'), 'to be removed\n');
    a.emit(a.skill('gone', 'SKILL.md'));
    await settle(a);
    await adv(a, SYNC_DEBOUNCE_MS);
    await b.engine.run();
    t.ok('B に新しいファイルが届く', (await read(b.skill('gone', 'SKILL.md'))) === 'to be removed\n');
    await fs.rm(a.skill('gone', 'SKILL.md'));
    a.emit(a.skill('gone', 'SKILL.md'));
    await settle(a);
    await adv(a, SYNC_DEBOUNCE_MS);
    await b.engine.run();
    t.ok('消したのが届くと B のファイルも消える（Pleiad の skill の置き場の中だけ）', !(await exists(b.skill('gone', 'SKILL.md'))) && (await exists(b.skill('shared', 'SKILL.md'))));

    // ================= 前の版の PC が上げた運ばない論理名は受けない =================
    // B の手元に、前の版なら運んでいた場所と同じ名前のファイルがあっても、この版は <data> の外を知らない。
    // 受けない（書かない・消さない）ことは、項目が「受けない」とログに出て、B の手元の覚えに載らず、何も上げないことで見る
    const k = await a.secrets.get(SYNC_ACCOUNT_KEY);
    const oldNames = ['skills/claude/legacy/SKILL.md', 'skills/agents/legacy/SKILL.md', 'instructions/claude', 'instructions/agents', 'settings/machineOnly'];
    const rej0 = rejected(b), putsOld0 = puts(b);
    for (const logical of oldNames) await putOld(k, a.hostId, logical, `old ${logical}\n`);
    await b.engine.run();
    const bState = JSON.parse(await fs.readFile(b.engine.stateFile, 'utf8'));
    t.ok('前の版が上げた運ばない論理名の項目は受けない（ログは「受けない」だけで、論理名を出さない）', rejected(b) === rej0 + oldNames.length
      && !b.logs.some(l => /skills\/(claude|agents)|instructions\//.test(l)), JSON.stringify(b.logs.slice(-6)));
    t.ok('受けなかった項目は手元の覚えに載らない', oldNames.every(n => !(n in bState.items)), JSON.stringify(Object.keys(bState.items)));
    t.ok('受けなかった項目について何も上げない（消した印も上げない）', puts(b) === putsOld0, String(puts(b) - putsOld0));
    t.ok('PC ごとの設定も書かない', b.store.machineOnly === undefined);
    // 前の版の PC が、運ばない論理名を消した印で上げ直しても同じ
    for (const logical of oldNames) await putOld(k, a.hostId, logical, null, { deleted: true });
    await b.engine.run();
    t.ok('運ばない論理名の消した印も受けない（何も消さない・何も上げない）', rejected(b) === rej0 + oldNames.length * 2 && puts(b) === putsOld0
      && (await exists(b.skill('shared', 'SKILL.md'))), JSON.stringify(b.logs.slice(-4)));
    await a.engine.run();
    t.ok('A も同じく受けず、何も上げない', !a.logs.some(l => /skills\/(claude|agents)|instructions\//.test(l)) && puts(a) === putsA + 2, String(puts(a) - putsA));

    // ================= 中身の無い消した印を受けない =================
    const rec = bState.items[SKILL];
    const ledger = plus.state.sync[UID];
    const rejBefore = rejected(b);
    const fileBefore = await read(b.skill('shared', 'SKILL.md'));
    // サーバーの台帳の項目を、中身の無い消した印に差し替えて配る
    const live = { ...ledger.items[rec.itemId] };
    ledger.items[rec.itemId] = { ...live, rev: rec.rev + 1, seq: ++ledger.seq, ciphertext: null, deleted: true };
    await b.engine.run();
    t.ok('中身（暗号文）の無い消した印は受けない（ファイルは変わらない）', (await read(b.skill('shared', 'SKILL.md'))) === fileBefore
      && rejected(b) === rejBefore + 1, JSON.stringify(b.logs.slice(-3)));
    // サーバーの deleted が平文と食い違うものも受けない
    ledger.items[rec.itemId] = { ...live, seq: ++ledger.seq, deleted: true };   // 暗号文は本物（同じ rev）、deleted だけ違う
    await b.engine.run();
    t.ok('サーバーの deleted と中身の deleted が食い違う項目は受けない', (await read(b.skill('shared', 'SKILL.md'))) === fileBefore
      && rejected(b) === rejBefore + 2, JSON.stringify(b.logs.slice(-3)));
    ledger.items[rec.itemId] = { ...live, seq: ++ledger.seq };
    t.ok('前の版の受け入れ待ち・競合の写しは最後まで残っている', (await exists(path.join(oldInbox, 'incoming'))) && (await exists(oldConflict)));
  } finally {
    for (const e of engines) e.stop();
    await plus.close();
    await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
  }
}
