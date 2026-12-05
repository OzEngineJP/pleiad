// 前の版の PC と並べた同期。この版の PC（設定と Pleiad の skill だけを運ぶ）と、前の版の PC（tests/fixtures/plus-sync-previous の写し。
// ~/.claude/skills・~/.agents/skills・全体の指示ファイルも運び、届いた skill・指示ファイルは受け入れ待ちに置く）を 1 つのアカウントで回す。
//   1. 2 台とも前の版で運ぶ（試験の前提: ~/.claude/skills などの項目がサーバーに載る）
//   2. A だけこの版へ上がる: 前の版の覚えを外し、1 回だけ作り直す（POST /v1/sync/reset）。運ばない論理名は、消した印も含めて 1 つも上げない
//   3. 前の版の B が新しい鍵で受け直し、手元のものを上げ直す。B の ~/.claude/skills・~/.agents/skills・指示ファイルはそのまま
//   4. A は B が上げ直した運ばない論理名を受けない（A の home にも <data> にも書かない・上げ返さない）
//   5. その後も、A の Pleiad の skill の変更・削除と B の ~/.claude の変更を回して、B の手元が消えないこと
// 置き場はすべて一時フォルダー（前の版の home も一時フォルダー。CLAUDE_CONFIG_DIR・CODEX_HOME は空の env で読まない）。時計と fs.watch は差し替える。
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
import { createSyncEngine } from '../../core/plus/sync/engine.mjs';
import { decryptItem, deriveItemKeys, fromB64url } from '../../core/plus/sync/crypto.mjs';
import { SETTING_SCOPES } from '../../core/settings-scope.mjs';
import { createSyncEngine as createPreviousEngine } from '../fixtures/plus-sync-previous/engine.mjs';
import { createSyncTargets as createPreviousTargets } from '../fixtures/plus-sync-previous/targets.mjs';

export const name = 'plus-sync-previous';
export const title = '前の版の PC と並べた同期: この版の片付けと作り直しのあとも、前の版の PC の ~/.claude/skills・~/.agents/skills・指示ファイルが消えない・運ばない論理名を上げない';

const UID = 'test-user';
const T0 = Date.parse('2026-03-01T00:00:00.000Z');
const SHARE_MS = 5 * 60_000;

export default async function (t) {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ps-prev-')));
  const plus = await startFakePlus({ relayUrl: 'http://127.0.0.1:9' });
  // 前の版も知っている券の無い api の流れ（鍵を持つ PC が、宛ての無い PC へ見回りで鍵を渡す）
  plus.state.noTickets = true;
  plus.state.accounts[UID] = { uid: UID, email: 'user@example.com', provider: 'test', status: 'plus', plan: { id: 'plus', name: 'Plus' }, limits: null, usage: null, sync: {} };
  const config = createPlusConfig({ env: { PLEIAD_PLUS_API: plus.url }, dataDir: path.join(tmp, 'cfg'), appVersion: 'test' });
  const put = async (file, data) => { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, data); };
  const read = file => fs.readFile(file, 'utf8').catch(() => null);
  const exists = p => fs.stat(p).then(() => true, () => false);
  const engines = [];
  let hostSeq = 0;

  /** 1 台のホスト。previous: 前の版のエンジンと対象で作る。upgrade() で同じ <data>・鍵の置き場のまま、この版のエンジンへ替える（この版なら起動し直し） */
  async function makeHost(label, { previous }) {
    const root = path.join(tmp, label);
    const dataDir = path.join(root, 'data');
    const home = path.join(root, 'home');
    const hostId = `host-${label}`;
    const clock = fakeClock(T0);
    const logs = [];
    const client = createPlusClient({ config, getIdToken: async () => plus.issueIdToken(UID), appVersion: 'test' });
    const secrets = createSecretStore({ file: path.join(dataDir, 'plus-secrets.json'), cipher: plainCipher });
    const store = {};
    const defs = [{ key: 'colorish', prefKeys: ['composerHistoryRecall'], sync: true, default: 'red', read: async () => store.colorish ?? null, write: async (_c, v) => { store.colorish = v; } }];
    const prefs = { migrations: [SETTING_SCOPES], scopes: { account: {}, host: {}, folders: {} } };
    const listeners = new Set();
    const settings = createSyncSettings({
      settings: defs,
      ctx: () => ({ prefs: async () => prefs, writes: { reset: async () => { delete store.colorish; } } }),
      onWritten: k => { for (const fn of listeners) fn(k); },
    });
    const settingsEvents = { subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); } };
    const watch = () => ({ close() {}, on() {} });
    let h = null;
    const keys = createSyncKeys({ client, secrets, uid: () => UID, hostId: () => hostId, log: l => logs.push(l), onShared: to => h?.engine.noteShared(to) });
    const build = () => {
      const targets = h.previous
        ? createPreviousTargets({ dataDir, home, env: {}, settings, log: l => logs.push(l) })
        : createSyncTargets({ dataDir, settings, log: l => logs.push(l) });
      const make = h.previous ? createPreviousEngine : createSyncEngine;
      const e = make({ client, keys, targets, dataDir, uid: () => UID, hostId: () => hostId, log: l => logs.push(l), settingsEvents, clock, watch });
      engines.push(e);
      h.targets = targets;
      h.engine = e;
    };
    plus.state.hosts[hostId] = {
      hostId, uid: UID, publicKey: 'not-used', name: label, platform: 'linux', online: false, lastSeenAt: null,
      syncPublicKey: await keys.publicKey(), createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, ++hostSeq)).toISOString(), deviceCount: 0,
    };
    h = {
      label, hostId, dataDir, home, clock, logs, secrets, store, previous,
      claudeSkill: (...rel) => path.join(home, '.claude', 'skills', ...rel),
      agentsSkill: (...rel) => path.join(home, '.agents', 'skills', ...rel),
      claudeMd: path.join(home, '.claude', 'CLAUDE.md'),
      codexMd: path.join(home, '.codex', 'AGENTS.md'),
      skill: (...rel) => path.join(dataDir, 'skills', ...rel),
      upgrade() { h.engine.stop(); h.previous = false; build(); },
    };
    build();
    return h;
  }

  /** 手元の ~/.claude・~/.agents・指示ファイルを置く（中身はホストごと） */
  async function seedHome(h) {
    const files = {
      [h.claudeSkill(`${h.label}-claude`, 'SKILL.md')]: `claude skill on ${h.label}\n`,
      [h.claudeSkill(`${h.label}-claude`, 'notes.md')]: `notes on ${h.label}\n`,
      [h.agentsSkill(`${h.label}-agents`, 'SKILL.md')]: `agents skill on ${h.label}\n`,
      [h.claudeMd]: `# CLAUDE.md on ${h.label}\n`,
      [h.codexMd]: `# AGENTS.md on ${h.label}\n`,
    };
    for (const [file, text] of Object.entries(files)) await put(file, text);
    return files;
  }
  /** 置いたファイルが、置いたときと同じ中身で全部残っているか（違うものの一覧を返す） */
  async function missing(files) {
    const out = [];
    for (const [file, text] of Object.entries(files)) if ((await read(file)) !== text) out.push(file);
    return out;
  }
  /** home の下のファイルの一覧（相対パス） */
  async function listHome(h) {
    const out = [];
    const walk = async dir => {
      for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) await walk(p); else out.push(path.relative(h.home, p).split(path.sep).join('/'));
      }
    };
    await walk(h.home);
    return out.sort();
  }
  const settle = async h => { await h.clock.flush(); await h.engine.idle(); };
  const adv = async (h, ms) => { await h.clock.advance(ms); await settle(h); };
  const resets = () => plus.state.syncBodies.filter(x => x.path === '/v1/sync/reset').length;
  /** body の数から先の、host が上げた項目の PUT を K で開く（{ path, deleted }。開けないものは path: null） */
  async function putsOf(h, from) {
    const k = await h.secrets.get(SYNC_ACCOUNT_KEY);
    const { enc, id } = deriveItemKeys(fromB64url(k.key));
    return plus.state.syncBodies.slice(from).filter(x => x.method === 'PUT' && x.path.startsWith('/v1/sync/items/')).map(x => ({ ...x, json: JSON.parse(x.body) }))
      .filter(x => x.json.hostId === h.hostId)
      .map(x => {
        const itemId = x.path.split('/').pop();
        const plain = x.json.keyId === k.keyId
          ? decryptItem({ encKey: enc, idKey: id, keyId: x.json.keyId, uid: UID, itemId, rev: x.json.baseRev + 1, ciphertext: x.json.ciphertext })
          : null;
        return { path: plain?.path ?? null, deleted: x.json.deleted };
      });
  }
  /** サーバーに今ある項目を K で開き、論理名を返す */
  async function serverPaths(h) {
    const k = await h.secrets.get(SYNC_ACCOUNT_KEY);
    const { enc, id } = deriveItemKeys(fromB64url(k.key));
    const ledger = plus.state.sync[UID];
    return Object.entries(ledger.items).filter(([, it]) => it.ciphertext && !it.deleted)
      .map(([itemId, it]) => decryptItem({ encKey: enc, idKey: id, keyId: ledger.keyId, uid: UID, itemId, rev: it.rev, ciphertext: it.ciphertext })?.path ?? null);
  }
  const rejected = h => h.logs.filter(l => l.startsWith('sync item rejected ')).length;
  const OLD_PREFIXES = ['skills/claude/', 'skills/agents/', 'instructions/'];
  const isOld = p => OLD_PREFIXES.some(x => p.startsWith(x));

  try {
    // ================= 1. 2 台とも前の版で運ぶ =================
    const a = await makeHost('a', { previous: true });
    const b = await makeHost('b', { previous: true });
    const aHome = await seedHome(a);
    const bHome = await seedHome(b);
    await put(a.skill('a-pleiad', 'SKILL.md'), 'pleiad skill on a\n');
    await put(b.skill('b-pleiad', 'SKILL.md'), 'pleiad skill on b\n');
    a.store.colorish = 'blue';
    await a.engine.start();
    await b.engine.start();
    await adv(a, SHARE_MS);
    await b.engine.run();
    await a.engine.run();
    const before = await serverPaths(a);
    t.ok('前の版どうしでは ~/.claude/skills・~/.agents/skills・指示ファイルも運ぶ（試験の前提）',
      ['skills/claude/a-claude/SKILL.md', 'skills/agents/a-agents/SKILL.md', 'instructions/claude', 'skills/claude/b-claude/SKILL.md', 'skills/agents/b-agents/SKILL.md'].every(p => before.includes(p))
      && a.engine.status().state === 'idle' && b.engine.status().state === 'idle', JSON.stringify({ before, a: a.engine.status().state, b: b.engine.status() }));
    t.ok('前の版の B は、届いた A の ~/.claude の skill を書かずに受け入れ待ちに置く（試験の前提）',
      !(await exists(b.claudeSkill('a-claude', 'SKILL.md'))) && b.engine.status().inbox > 0, JSON.stringify(b.engine.status()));

    // ================= 2. A だけこの版へ上がる =================
    const keyBefore = plus.state.sync[UID].keyId;
    const resets0 = resets();
    const bodies0 = plus.state.syncBodies.length;
    a.upgrade();
    await a.engine.start();
    t.ok('この版の A: 前の版の覚えを外して 1 回だけ作り直す（reset 1 回・鍵が替わる）',
      resets() === resets0 + 1 && plus.state.sync[UID].keyId !== keyBefore && a.engine.status().state === 'idle', JSON.stringify({ resets: resets() - resets0, s: a.engine.status() }));
    const aState = JSON.parse(await fs.readFile(a.engine.stateFile, 'utf8'));
    t.ok('この版の A: 手元の覚えは運ぶ論理名だけ', Object.keys(aState.items).length > 0 && Object.keys(aState.items).every(p => a.targets.carried(p)), JSON.stringify(Object.keys(aState.items)));
    const upgradePuts = await putsOf(a, bodies0);
    t.ok('この版の A: 上げたのは運ぶ論理名だけで、消した印は 1 つも無い',
      upgradePuts.length > 0 && upgradePuts.every(x => x.path && a.targets.carried(x.path) && x.deleted === false), JSON.stringify(upgradePuts));
    t.ok('作り直しの後のサーバーには、運ぶ論理名だけが載る', (await serverPaths(a)).every(p => p && a.targets.carried(p)));
    t.ok('この版の A: 自分の ~/.claude/skills・~/.agents/skills・指示ファイルはそのまま', (await missing(aHome)).length === 0, JSON.stringify(await missing(aHome)));
    t.ok('この版の A: Pleiad の skill もそのまま', (await read(a.skill('a-pleiad', 'SKILL.md'))) === 'pleiad skill on a\n');
    t.ok('作り直しの間、前の版の B の手元は変わらない', (await missing(bHome)).length === 0, JSON.stringify(await missing(bHome)));

    // ================= 3. 前の版の B が新しい鍵で受け直す =================
    await b.engine.run();
    t.ok('作り直しの直後に回った前の版の B も、手元の ~/.claude などを消さない', (await missing(bHome)).length === 0, JSON.stringify(await missing(bHome)));
    await adv(a, SHARE_MS);
    b.engine.stop();
    await b.engine.start();
    await b.engine.run();
    t.ok('前の版の B: 新しい鍵を受けて idle', b.engine.status().state === 'idle' && (await b.secrets.get(SYNC_ACCOUNT_KEY))?.keyId === plus.state.sync[UID].keyId,
      JSON.stringify({ s: b.engine.status(), logs: b.logs.slice(-5) }));
    t.ok('前の版の B: ~/.claude/skills・~/.agents/skills・CLAUDE.md・AGENTS.md は同じ中身で全部残る', (await missing(bHome)).length === 0, JSON.stringify(await missing(bHome)));
    t.ok('前の版の B: Pleiad の skill も残る', (await read(b.skill('b-pleiad', 'SKILL.md'))) === 'pleiad skill on b\n');
    const after = await serverPaths(b);
    t.ok('前の版の B は、新しい鍵で自分の ~/.claude の skill などを上げ直す（前の版のまま）', after.includes('skills/claude/b-claude/SKILL.md') && after.includes('instructions/claude'), JSON.stringify(after));

    // ================= 4. この版の A は運ばない論理名を受けない =================
    const rej0 = rejected(a);
    const bodies1 = plus.state.syncBodies.length;
    const aHomeList = await listHome(a);
    await a.engine.run();
    t.ok('この版の A: B が上げ直した運ばない論理名を受けない（受けない記録が残る）', rejected(a) > rej0, String(rejected(a) - rej0));
    t.ok('この版の A: B の Pleiad の skill は受ける', (await read(a.skill('b-pleiad', 'SKILL.md'))) === 'pleiad skill on b\n');
    t.ok('この版の A: home には何も足さず、何も消さない', JSON.stringify(await listHome(a)) === JSON.stringify(aHomeList) && (await missing(aHome)).length === 0, JSON.stringify(await listHome(a)));
    t.ok('この版の A: <data> の skill の置き場にも、運ばない論理名のものを書かない',
      !(await exists(a.skill('b-claude'))) && !(await exists(a.skill('b-agents'))), JSON.stringify(await fs.readdir(path.join(a.dataDir, 'skills')).catch(() => [])));
    t.ok('この版の A: 受けた後も、運ばない論理名を上げ返さない（消した印も）', (await putsOf(a, bodies1)).every(x => x.path && a.targets.carried(x.path)));
    const aState2 = JSON.parse(await fs.readFile(a.engine.stateFile, 'utf8'));
    t.ok('この版の A: 運ばない論理名を手元の覚えに入れない', Object.keys(aState2.items).every(p => a.targets.carried(p)), JSON.stringify(Object.keys(aState2.items)));

    // ================= 5. その後も回し続ける =================
    // A が Pleiad の skill を消す（運ぶ論理名の消した印は上げる）・B が ~/.claude の skill を変える
    const bodies2 = plus.state.syncBodies.length;
    await fs.rm(a.skill('a-pleiad'), { recursive: true });
    await a.engine.run();
    const delPuts = await putsOf(a, bodies2);
    t.ok('この版の A: Pleiad の skill を消すと、その論理名の消した印だけを上げる',
      delPuts.length === 1 && delPuts[0].path === 'skills/pleiad/a-pleiad/SKILL.md' && delPuts[0].deleted === true, JSON.stringify(delPuts));
    bHome[b.claudeSkill('b-claude', 'SKILL.md')] = 'claude skill on b, edited\n';
    await put(b.claudeSkill('b-claude', 'SKILL.md'), 'claude skill on b, edited\n');
    await b.engine.run();
    t.ok('前の版の B: 届いた Pleiad の skill の削除は受け入れ待ちに置き、~/.claude などはそのまま', (await missing(bHome)).length === 0, JSON.stringify(await missing(bHome)));
    const rej1 = rejected(a);
    const bodies3 = plus.state.syncBodies.length;
    await a.engine.run();
    await adv(a, 10 * 60_000);
    t.ok('この版の A: B の変えた ~/.claude の skill も受けず、上げ返さない',
      rejected(a) > rej1 && (await putsOf(a, bodies3)).every(x => x.path && !isOld(x.path)) && JSON.stringify(await listHome(a)) === JSON.stringify(aHomeList));
    a.upgrade();
    await a.engine.start();
    await b.engine.run();
    t.ok('起動し直しても作り直さない（作り直しは前の版から上がったときの 1 回だけ）', resets() === resets0 + 1, String(resets() - resets0));
    const allAPuts = await putsOf(a, bodies0);
    t.ok('この版へ上がってから A が上げたものに、運ばない論理名（~/.claude・~/.agents・指示ファイル）は 1 つも無い',
      allAPuts.every(x => x.path && !isOld(x.path)), JSON.stringify(allAPuts.filter(x => !x.path || isOld(x.path))));
    t.ok('最後に: 前の版の B の手元は同じ中身で全部残る', (await missing(bHome)).length === 0 && b.engine.status().state === 'idle', JSON.stringify(await missing(bHome)));
  } finally {
    for (const e of engines) e.stop();
    await plus.close();
    await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
  }
}
