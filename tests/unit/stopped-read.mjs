import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync } from 'node:fs';
import { execFile, spawnSync } from 'node:child_process';
import { isDeepStrictEqual, promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { withChannel } from '../lib/channels-page.mjs';
import { createStoppedCloudAccess } from '../../web/stopped-cloud-read.mjs';
import { createStoppedReader } from '../../core/stopped-read/reader.mjs';
import { parseCliArgs } from '../../core/stopped-read/cli.mjs';
import { readAgentHistory, historyMessages } from '../../core/backends/pleiad-agent.mjs';
import { acquire, conversationTable, createDb, dbPath, openRaw, sessionTable } from '../../core/db.mjs';
import { conversationScope } from '../../core/conversations.mjs';
import { isCompressed, writeConversationText } from '../../core/conversation-file.mjs';
import { DATA_SCHEMA } from '../../core/data-schema.mjs';
import { registry } from '../../core/ops/index.mjs';
import { createFixedScopeNarrow } from '../../core/ops/workspace-scope.mjs';
import { createChannelService } from '../../core/channels/service.mjs';
import { createBotService } from '../../core/bots/service.mjs';
import { createRoutineService } from '../../core/routines/service.mjs';
import { READ_LIMIT } from '../../core/stopped-read/sessions.mjs';
import { openPlaces } from '../../core/place/index.mjs';
import { openItemStore } from '../../relay/items/sqlite.mjs';
import { firstRun, PLACE_SCHEMA } from '../../core/place/first-run.mjs';
import { openLedger } from '../../core/place/ledger.mjs';
import { stoppedDbs } from '../../core/stopped-read/open-db.mjs';
import { openStoppedPlaces } from '../../core/stopped-read/places.mjs';
import { createHeading } from '../../core/place/kinds/heading.mjs';
import { sanitizeBotRow, sanitizeChannelRow, sanitizePost } from '../../core/stopped-read/sanitize.mjs';
import { oldHome } from '../lib/old-home.mjs';

const OWNER = 'u_owner', ALICE = 'u_alice', BOB = 'u_bob', CARL = 'u_carl', DAN = 'u_dan';
const ORG_A = 'org_a', ORG_B = 'org_b';
// 組織の名簿（Plus の cardRoster。channels.people の candidates・名前に使う）
const ROSTERS = {
  [ORG_A]: [{ uid: OWNER, role: 'owner', name: 'Owner' }, { uid: ALICE, role: 'member', name: 'Alice' }, { uid: BOB, role: 'member', name: 'Bob' }, { uid: CARL, role: 'member', name: 'Carl' }],
  [ORG_B]: [{ uid: OWNER, role: 'owner', name: 'Owner' }, { uid: DAN, role: 'member', name: 'Dan' }],
};
// 読む人。owner はホストのオーナーか（Plus の stopped-read の owner）。workspaceId は見ているワークスペース（個人は null）
const READERS = [
  { id: 'owner@org_a', uid: OWNER, owner: true, workspaceId: ORG_A },
  { id: 'owner@personal', uid: OWNER, owner: true, workspaceId: null },
  { id: 'owner@org_b', uid: OWNER, owner: true, workspaceId: ORG_B },
  { id: 'alice@org_a', uid: ALICE, owner: false, workspaceId: ORG_A },
  { id: 'bob@org_a', uid: BOB, owner: false, workspaceId: ORG_A },
  { id: 'carl@org_a', uid: CARL, owner: false, workspaceId: ORG_A },
  { id: 'dan@org_b', uid: DAN, owner: false, workspaceId: ORG_B },
];

const routineNow = () => Date.UTC(2026, 0, 10);
const enabledSince = Date.UTC(2026, 0, 5);

/** 本物の保存・op で世界を作り、読む人ごとの実行中の答えを取る。停止中リーダーは同じ保存データを読む */
async function withStoppedReadWorld(check) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'stopped-read-world-'));
  // 初期設定を 1 秒目とし、進捗表示などの Date.now() では世界の時計を進めない。
  let clock = Date.UTC(2026, 0, 1, 0, 0, 1);
  const now = () => (clock += 1000);
  let channels = null, places = null;
  try {
    const dataDir = path.join(tmp, 'data');
    await fs.mkdir(path.join(dataDir, 'channels'), { recursive: true });
    const botsRef = { service: null };
    places = await openPlaces({ dataDir, onError: (code) => { throw new Error(code); } });
    channels = createChannelService({ places, dir: path.join(dataDir, 'channels'), now, ownerUid: () => OWNER, listBots: async () => botsRef.service.list() });
    const enablement = { requireEnabled: async () => {}, load: async () => ({ enabled: true }) };
    const host = {
      getBackend: () => ({ modes: () => ({ default: { label: 'Default' } }), traits: {} }), listBackends: () => [{ id: 'fake' }],
      store: { getPrefs: async () => ({}) }, botEnablement: enablement, currentLocale: () => 'ja',
    };
    const bots = botsRef.service = createBotService({ dataDir, places, hostId: () => 'stopped-host', channels, host, now });
    await channels.start();
    await bots.start();

    const human = { by: 'human', via: 'ui' };
    const ctxOf = ({ uid, workspaceId }) => ({
      locale: 'ja', channels, bots, botEnablement: enablement, actor: human, principal: human, actorUid: uid, actorWorkspaceId: workspaceId,
      ownerUid: () => OWNER, sharedHost: true, directory: async (ws) => ROSTERS[ws] ?? null,
    });
    const call = (opId, ctx, args = {}) => registry.get(opId).handler(ctx, args);
    const as = (uid, workspaceId) => ctxOf({ uid, workspaceId });

    // ---- 世界（本物の op で作る）
    const aliases = new Map();
    const alias = (id, label) => { aliases.set(id, label); return id; };
    const bot = async (label, ctx, input) => { const b = await call('bots.create', ctx, { backend: 'fake', ...input }); alias(b.id, `b_${label}`); if (b.dmChannelId) alias(b.dmChannelId, `c_dm_${label}`); return b; };
    const owl = await bot('owl', as(OWNER, ORG_A), { name: 'Owl' });            // 組織 A の bot（オーナーが作った）
    const fox = await bot('fox', as(ALICE, ORG_A), { name: 'Fox' });            // 組織 A の bot（メンバーの Alice が作った。その DM は Alice のもの）
    await bot('bee', as(OWNER, ORG_B), { name: 'Bee' });                        // 組織 B の bot
    await bot('cat', as(OWNER, null), { name: 'Cat' });                         // 個人の bot
    await bot('dove', as(DAN, ORG_B), { name: 'Dove' });                        // 組織 B の bot（メンバーの Dan が作った）
    alias((await bots.ensurePlain()).id, 'b_plain');                            // 組み込みの bot（全員に）
    const channel = async (label, ctx, input) => { const c = await call('channels.create', ctx, input); alias(c.id, `c_${label}`); return c; };
    await channel('general', as(OWNER, ORG_A), { name: 'general', purpose: 'everyone', members: [owl.id] });   // オーナーが作った（参加者はオーナー）
    await channel('alpha', as(ALICE, ORG_A), { name: 'alpha', members: [fox.id] });                           // Alice が作った（参加者はオーナーと Alice）
    // 招待時刻（addedAt）は op が Date.now() を直接読む。招待ごとに一度だけ進め、処理中は固定する。
    const invite = async (ctx, channelId, people) => {
      const realNow = Date.now;
      const at = now();
      Date.now = () => at;
      try { await call('channels.update', ctx, { channelId, people }); }
      finally { Date.now = realNow; }
    };
    const beta = await channel('beta', as(OWNER, ORG_A), { name: 'beta' });
    await invite(as(OWNER, ORG_A), beta.id, [BOB]);                                                          // オーナーのチャンネルへ Bob を招く
    const shared = await channel('shared', as(ALICE, ORG_A), { name: 'shared' });
    await invite(as(ALICE, ORG_A), shared.id, [ALICE, BOB]);                                                 // Alice のチャンネルへ Bob を招く
    const old = await channel('old', as(OWNER, ORG_A), { name: 'old' });
    await call('channels.archive', as(OWNER, ORG_A), { channelId: old.id, on: true });                         // しまったチャンネル
    const direct = await call('channels.direct', as(ALICE, ORG_A), { uid: BOB });                              // Alice と Bob の 1 対 1
    alias(direct.id, 'c_direct_alice_bob');
    const hub = await channel('hub', as(OWNER, ORG_B), { name: 'hub' });
    await invite(as(OWNER, ORG_B), hub.id, [DAN]);
    await channel('notes', as(OWNER, null), { name: 'notes' });                                                 // 個人のチャンネル
    alias((await channels.ensureHome()).id, 'c_home');                                                          // 一時チャット

    const channelIds = (await channels.list({})).map((c) => c.id);
    const routines = createRoutineService({ dataDir, places, hostId: () => 'stopped-host', channels, bots, now: routineNow,
      host: { botEnablement: { enabled: () => true, since: () => enabledSince } } });
    const seed = (ws, botId, channelId, count) => places.of(ws).write(mirror =>
      Array.from({ length: count }, (_, i) => mirror.change('routine', 'r_' + botId + i, {
        name: 'Daily', botId, channelId, hostId: 'stopped-host', prompt: 'private',
        trigger: i ? { kind: 'daily', at: '03:00' } : { kind: 'webhook', hookId: 'h_test' },
        mode: '', approvalTimeoutMin: 5, notify: 'all', paused: false, createdBy: { kind: 'human' }, createdAt: now(),
      })));
    await seed(ORG_A, owl.id, owl.dmChannelId, READ_LIMIT + 1);
    await seed(ORG_B, (await bots.list()).find(b => b.name === 'Bee').id, hub.id, 1);

    // ---- 読む人ごとの答え（本物の関所 createFixedScopeNarrow を通す。Plus が動いているホストを呼ぶときと同じ作り）
    const belongings = {
      routineWorkspace: routines.workspaceOf,
      bot: async (id) => (await bots.get({ botId: id })) ?? null,
      bots: async () => bots.list(),
      channel: async (id) => {
        const ws = await channels.workspaceOf(id).catch(() => undefined);
        if (ws === undefined) return null;
        const home = ws === null && (await channels.home?.().catch(() => null))?.id === id;
        if (home) return { workspaceId: null, home: true };
        const c = await channels.get({ channelId: id }).catch(() => null);
        return { workspaceId: ws, kind: c?.kind, people: c?.people, createdBy: c?.createdBy };
      },
    };
    const answers = [];
    for (const reader of READERS) {
      const narrow = createFixedScopeNarrow({
        workspaceId: reader.workspaceId, delegation: { list: () => [] }, access: async () => () => true, belongings,
        nonOwner: !reader.owner, actorUid: reader.owner ? OWNER : reader.uid, canManageBots: async () => true, locale: 'ja',
      });
      const ask = async (opId, args) => {
        const op = registry.get(opId);
        // 動いているホストの画面の呼び出し（core/server.mjs opsDeps）と同じ: オーナーの actorUid は null（ホストのオーナーの uid は ownerUid が持つ）
        const ctx = ctxOf({ uid: reader.owner ? null : reader.uid, workspaceId: reader.workspaceId });
        try { return await op.handler({ ...ctx, routines, ...(await narrow(human, args, op)) }, args); }
        catch (e) { return { error: e?.code ?? String(e) }; }
      };
      const listed = await ask('bots.list', {});
      const chans = await ask('channels.list', {});
      const people = {};
      for (const id of channelIds) people[id] = await ask('channels.people', { channelId: id });
      answers.push({ ...reader, bots: listed.bots ?? listed, channels: chans.channels ?? chans, people, routines: (await ask('routines.list', {})).routines });
    }

    await check({ tmp, dataDir, answers, channelIds, aliases, owner: OWNER, rosters: ROSTERS, channels, places, ctxOf, belongings });
  } finally {
    await channels?.close().catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

export const name = 'stopped-read';
export const title = '停止中の読み取りと実行中のホストの可視範囲・保存内容が一致する';

async function snapshot(root) {
  const files = {};
  for (const rel of await fs.readdir(root, { recursive: true })) {
    const file = path.join(root, rel);
    const stat = await fs.stat(file, { bigint: true });
    if (stat.isFile()) files[rel] = [stat.mtimeNs, createHash('sha256').update(await fs.readFile(file)).digest('hex')];
  }
  return files;
}

const json = (file, value) => fs.writeFile(file, JSON.stringify(value));

// 本体は tests/lib/stopped-read-rows-worker.mjs（起きている時の読み方は本物の loadSession。データ置き場を作業用に向けるため別のプロセス）
const ROW_CHECKS = [
  ['fixture', '比べる会話は、切り分けた行・`!`・中断・長いツール結果を持つ'],
  ['unsaved', '起きているホストが写しを保存する前でも、止まっている時の行は起きている時と同じ（backend・uuid を含む）'],
  ['saved', '写しを保存した後も、止まっている時の行は起きている時と同じ'],
  ['stored', 'ネイティブの会話が無い保存分だけの会話も、同じ行になる'],
  ['pages', 'ページ送りの total と before は、整えた後の行で数える'],
  ['screen', '画面の読み足し（web/stopped-cloud-read.mjs）で、行の重なりも抜けも出ない'],
];

async function checkSameRows(t) {
  const worker = fileURLToPath(new URL('../lib/stopped-read-rows-worker.mjs', import.meta.url));
  const run = await promisify(execFile)(process.execPath, [worker], { timeout: 60_000 })
    .catch(error => ({ stdout: error.stdout ?? '', stderr: `${error.stderr ?? ''}\n${error.message}` }));
  for (const [key, label] of ROW_CHECKS) t.ok(label, run.stdout.includes(`${key} contracts passed`), `${run.stdout}\n${run.stderr ?? ''}`.slice(-3000));

  const post = { id: 'p', failedWithBody: true, callEnd: { kind: 'callEnded', call: 'c' }, branchOf: { postId: 'q' }, carriedBy: 'u', secret: 'x' };
  const { secret: _secret, ...shown } = post;
  t.ok('投稿の失敗の形・通話の終わり・分岐元・写した人は、止まっていても残る', isDeepStrictEqual(sanitizePost(post), shown));
}

const ids = rows => rows.map(r => r.id).sort();
// 停止中読み取りが外へ出してよい項目。実装の表を参照せず、ここで固定して漏れの追加を試験で止める。
const BOT_STOPPED_KEYS = new Set(['id', 'name', 'icon', 'color', 'backend', 'plain', 'createdAt']);
const CHANNEL_STOPPED_KEYS = new Set(['id', 'kind', 'name', 'purpose', 'home', 'botId', 'workspaceId', 'createdAt', 'archivedAt', 'lastPostAt', 'notify', 'members']);
const DIRECT_CHANNEL_STOPPED_KEYS = new Set([...CHANNEL_STOPPED_KEYS, 'people', 'viewerUid', 'peerUid']);
const PERSON_STOPPED_KEYS = new Set(['uid', 'name']);
const extraKeys = (row, allowed) => Object.keys(row).filter(key => !allowed.has(key));

const OLD_OWNER = { uid: 'a', owner: true, workspaceId: null };

/** その人に見える物の全部。今の形と突き合わせる */
async function everything(dataDir, scratchDir) {
  const reader = createStoppedReader({ dataDir, scratchDir });
  const answers = {};
  // 新しい読み手は bot の並びで組み込みの bot を先に出し、前の版はファイルの順だった。並びは比べない
  const plain = value => JSON.parse(JSON.stringify(value, (key, v) => (key === 'bots' && Array.isArray(v) ? [...v].sort((a, b) => a.id.localeCompare(b.id)) : v)));
  const readers = [OLD_OWNER, { ...OLD_OWNER, workspaceId: 'w' }, { ...OLD_OWNER, workspaceId: 'v' }, { uid: 'm', owner: false, workspaceId: 'w' }];
  try {
    for (const who of readers) {
      const ask = async (key, q) => { answers[`${who.uid}@${who.workspaceId} ${key}`] = plain(await reader.handle({ ...who, ...q })); };
      await ask('lists', { kind: 'lists' });
      for (const op of ['bots.list', 'channels.list', 'statuses.list']) await ask(op, { op });
      for (const channelId of ['c_home0001', 'c_room0001', 'c_dmowl001', 'c_team0001', 'c_teamdm01']) {
        for (const op of ['channels.get', 'channels.people']) await ask(`${op} ${channelId}`, { op, args: { channelId } });
      }
    }
  } finally { await reader.close(); }
  return answers;
}

/** 起動した時のサーバーと同じく、今の形へ作り変えて、置き場を一度開く */
async function toCurrentForm(dataDir) {
  await firstRun({ dataDir, hostId: 'h'.repeat(26), prefs: {}, ownerUid: 'a', openStore: file => openItemStore({ file, capBytes: Infinity }) });
  (await openPlaces({ dataDir, teams: Object.keys(openLedger(dataDir).state.teams), onError: () => {} })).close();
}

/** 形式 6（組織の前）: bot と見出しを組織に分けるファイルが無く、チャンネルもワークスペースを持たない */
async function toSchema6(dataDir) {
  for (const name of ['bots.workspaces.json', 'statuses.workspaces.json']) await fs.rm(path.join(dataDir, name));
  const file = path.join(dataDir, 'channels', 'index.json');
  const index = JSON.parse(await fs.readFile(file, 'utf8'));
  await json(file, { ...index, channels: index.channels.map(({ workspaceId: _, ...channel }) => channel) });
}

/** 正本が移る前の版のまま止まったホスト（place.db が無い）も、今の形と同じ物が見える。元の置き場には書かない */
async function checkBeforePlace(t) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'stopped-read-before-'));
  const scratchDir = path.join(tmp, 'scratch');
  await fs.mkdir(scratchDir);
  try {
    for (const schema of [6, 8, PLACE_SCHEMA - 1]) {
      const dataDir = await oldHome(path.join(tmp, `data${schema}`));
      if (schema === 6) await toSchema6(dataDir);
      await json(path.join(dataDir, 'data-schema.json'), { schema });
      const before = await snapshot(dataDir);
      const old = await everything(dataDir, scratchDir);
      const seen = who => [...(old[`${who} lists`].bots ?? []).filter(bot => !bot.plain), ...(old[`${who} lists`].channels ?? [])].map(row => row.id).sort().join(' ');
      const visible = [seen('a@null'), seen('a@w')].join(' | ');
      t.ok(`形式 ${schema} のまま止まったホストでも、bot・チャンネル・見出しが見える`,
        visible === (schema === 6 ? 'b_fox00001 b_owl00001 c_dmowl001 c_home0001 c_room0001 c_team0001 c_teamdm01 | '
          : 'b_owl00001 c_dmowl001 c_home0001 c_room0001 | b_fox00001 c_team0001 c_teamdm01')
        && ['進行中', '済み'].every(name => old['a@null statuses.list'].result?.some(row => row.status === name)), visible);
      t.ok(`形式 ${schema}: 元の置き場には書かず、一時コピーも残らない`, isDeepStrictEqual(await snapshot(dataDir), before) && !(await fs.readdir(scratchDir)).length);
      const current = path.join(tmp, `current${schema}`);
      await fs.cp(dataDir, current, { recursive: true });
      await toCurrentForm(current);
      const now = await everything(current, scratchDir);
      const differ = Object.keys(now).filter(key => !isDeepStrictEqual(now[key], old[key]));
      t.ok(`形式 ${schema}: 今の形へ作り変えた後と、返事の中身が同じ`, !differ.length, differ.length ? `${differ[0]} ${JSON.stringify([old[differ[0]], now[differ[0]]]).slice(0, 600)}` : '');
    }

    // 今の形も、読み込むのは返事に出る種類だけ
    const stocked = path.join(tmp, `current${PLACE_SCHEMA - 1}`);
    const opened = await openStoppedPlaces(stocked, { openDb: stoppedDbs(stocked, scratchDir).open });
    const loaded = ['channel', 'bot', 'bot_host', 'heading', 'memory', 'memory_log', 'memory_use', 'todo', 'routine'].filter(kind => opened.all(kind).length);
    opened.release();
    t.ok('今の形も、記憶・ToDoは読み込まない', loaded.join() === 'channel,bot,bot_host,heading,routine', loaded.join());

    // 読むのは、返事に出る物の前のファイルだけ。記憶や会話の DB は写さず、置き場も作らない
    const dataDir = path.join(tmp, `data${PLACE_SCHEMA - 1}`), copied = [];
    const copyFile = (from, to) => {
      copied.push(path.relative(dataDir, from).split(path.sep).join('/'));
      if (!existsSync(from)) return false;
      copyFileSync(from, to);
      return true;
    };
    const places = await openStoppedPlaces(dataDir, { openDb: null, before: { ownerUid: 'a', scratchDir, copyFile } });
    const kept = await fs.readdir(scratchDir);
    const kinds = ['channel', 'bot', 'heading', 'memory', 'todo', 'routine'].filter(kind => places.all(kind).length);
    places.release();
    t.ok('前の形は、チャンネル・bot・見出し・ルーティンのファイルだけを読み、置き場を作らない',
      copied.sort().join() === 'bots.json,bots.memory-seeded,bots.workspaces.json,channels/index.json,routines.json,statuses.json,statuses.workspaces.json'
      && !kept.length && kinds.join() === 'channel,bot,heading,routine', `${copied.join()} | ${kept.join()} | ${kinds.join()}`);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

const DBS = ['pleiad.db', 'place.db', 'place-mirror.db'];

/** DB は、-wal に中身がある時だけ写して開く。どの開き方でも答えは同じで、元の置き場には何も書かない */
async function checkOpenedDbs(t) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'stopped-read-dbs-'));
  const scratchDir = path.join(tmp, 'scratch');
  await fs.mkdir(scratchDir);
  try {
    const none = await oldHome(path.join(tmp, 'none #1%'));
    await toCurrentForm(none);
    acquire(none).release();
    assert.ok(!DBS.some(name => existsSync(path.join(none, `${name}-wal`))), '閉じた DB に -wal が残っている');
    const copyOf = async (name) => { const dir = path.join(tmp, name); await fs.cp(none, dir, { recursive: true }); return dir; };
    const empty = await copyOf('empty');
    for (const name of DBS) await fs.writeFile(path.join(empty, `${name}-wal`), '');

    // 落ちて止まったホスト: 最後の書き込みが -wal だけにある。SQLite は最後の接続を閉じる時に -wal を消すので、開いたまま写す
    const filled = await copyOf('filled'), crashed = path.join(tmp, 'crashed');
    const held = DBS.map(name => openRaw(path.join(filled, name)));
    for (const db of held) db.exec('PRAGMA wal_autocheckpoint = 0; CREATE TABLE last_words (id INTEGER); DROP TABLE last_words;');
    held[1].prepare("UPDATE items SET data = json_set(data, '$.name', 'only in wal') WHERE kind = 'channel' AND data IS NOT NULL").run();
    await fs.cp(filled, crashed, { recursive: true, filter: from => !from.endsWith('-shm') });
    held.forEach(db => db.close());

    const read = async (dir) => {
      const before = await snapshot(dir);
      const answer = await everything(dir, scratchDir);
      t.ok(`${path.basename(dir)}: 元の置き場に何も書かず（-shm も作らず）、一時コピーも残らない`, isDeepStrictEqual(await snapshot(dir), before) && !(await fs.readdir(scratchDir)).length);
      return answer;
    };
    const kept = async (dir) => {
      const dbs = stoppedDbs(dir, scratchDir);
      const copied = [];
      for (const name of DBS) {
        const db = dbs.open(name);
        db.prepare('SELECT count(*) FROM sqlite_master').get();
        db.close();
        copied.push(...(await fs.readdir(scratchDir, { recursive: true })).filter(file => path.basename(file) === name));
      }
      dbs.release();
      return copied.length;
    };
    const answer = await read(none);
    t.ok('-wal が無い時と 0 バイトの時は、同じ答えを写さずに返す', isDeepStrictEqual(await read(empty), answer) && await kept(none) === 0 && await kept(empty) === 0);
    const last = await read(crashed), after = await read(filled);
    t.ok('中身のある -wal が残る時は、3 つとも写して、-wal にだけある書き込みまで返す',
      isDeepStrictEqual(last, after) && JSON.stringify(last).includes('only in wal') && !JSON.stringify(answer).includes('only in wal') && await kept(crashed) === DBS.length);

    // 無い DB と、表を作る前に止まった DB は、空として読む
    const bare = await copyOf('bare');
    for (const name of DBS.slice(1)) await fs.rm(path.join(bare, name));
    const half = await copyOf('half');
    for (const name of DBS.slice(1)) await fs.writeFile(path.join(half, name), '');
    const nothing = await read(bare);
    t.ok('置き場の DB が無い時と、表がまだ無い時は、空の置き場として答える', isDeepStrictEqual(await read(half), nothing) && nothing['a@null channels.list'].ok && !nothing['a@null channels.list'].result.channels.length);

    // Windows は、ファイルへのリンクを作るのに権限が要ることがある。フォルダーへのリンクはいつも作れて、断る所は同じ
    const refused = [];
    for (const name of DBS) for (const suffix of ['', '-wal']) {
      const dir = await copyOf(`link-${name}${suffix}`), at = path.join(dir, name + suffix);
      await fs.rm(at, { force: true });
      if (process.platform === 'win32') await fs.symlink(none, at, 'junction');
      else await fs.symlink(path.join(none, name), at);
      const reader = createStoppedReader({ dataDir: dir, scratchDir });
      try { refused.push((await reader.handle({ ...OLD_OWNER, kind: 'lists' })).code); } finally { await reader.close(); }
    }
    t.ok('どの DB も、本体か -wal がリンクなら断る', refused.length === 6 && refused.every(code => code === 'UNSAFE_PATH') && !(await fs.readdir(scratchDir)).length, refused.join());
    const inside = path.join(none, 'scratch');
    await fs.mkdir(inside);
    assert.throws(() => stoppedDbs(none, inside).open('pleiad.db'), /outside the data directory/);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

export default async function (t) {
  await checkSameRows(t);
  await checkBeforePlace(t);
  await checkOpenedDbs(t);
  assert.throws(() => parseCliArgs([], {}), /dataDir is required/);
  assert.equal(parseCliArgs([], { PLEIAD_DATA: 'host' }).dataDir, 'host');
  assert.equal(parseCliArgs([], { PLEIAD_DATA: 'host', STOPPED_READ_DATA_DIR: 'reader' }).dataDir, 'reader');
  assert.equal(parseCliArgs(['--data-dir', 'explicit'], { STOPPED_READ_DATA_DIR: 'reader' }).dataDir, 'explicit');
  t.ok('データ置き場は引数・読み取り専用の環境変数・ホストの環境変数の順で、未指定なら起動しない', true);
  await withStoppedReadWorld(async ({ tmp, dataDir, answers, channelIds, aliases, owner, rosters, channels, places, ctxOf, belongings }) => {
    const byReader = Object.fromEntries(answers.map(reader => [reader.id, reader]));
    const realId = new Map([...aliases].map(([id, label]) => [label, id]));
    const labels = rows => rows.map(row => aliases.get(row.id) ?? row.id).sort();
    const expectedVisible = {
      'owner@org_a': { bots: ['b_fox', 'b_owl', 'b_plain'], channels: ['c_alpha', 'c_beta', 'c_dm_fox', 'c_dm_owl', 'c_general', 'c_old', 'c_shared'] },
      'owner@personal': { bots: ['b_cat', 'b_plain'], channels: ['c_dm_cat', 'c_home', 'c_notes'] },
      'owner@org_b': { bots: ['b_bee', 'b_dove', 'b_plain'], channels: ['c_dm_bee', 'c_dm_dove', 'c_hub'] },
      'alice@org_a': { bots: ['b_fox', 'b_owl', 'b_plain'], channels: ['c_alpha', 'c_direct_alice_bob', 'c_dm_fox', 'c_shared'] },
      'bob@org_a': { bots: ['b_fox', 'b_owl', 'b_plain'], channels: ['c_beta', 'c_direct_alice_bob', 'c_shared'] },
      'carl@org_a': { bots: ['b_fox', 'b_owl', 'b_plain'], channels: [] },
      'dan@org_b': { bots: ['b_bee', 'b_dove', 'b_plain'], channels: ['c_dm_dove', 'c_hub'] },
    };
    for (const [readerId, expected] of Object.entries(expectedVisible)) {
      assert.deepEqual(labels(byReader[readerId].bots), expected.bots, `${readerId} bots`);
      assert.deepEqual(labels(byReader[readerId].channels), expected.channels, `${readerId} channels`);
    }
    t.ok('実行中の答え: 読者ごとの bot・チャンネルの可視範囲が固定の期待と一致する', true);

    const peopleOf = (readerId, label) => byReader[readerId].people[realId.get(label)];
    const sharedPeople = peopleOf('alice@org_a', 'c_shared');
    assert.deepEqual(sharedPeople.people.map(({ uid, addedBy }) => [uid, addedBy]), [[OWNER, ALICE], [ALICE, ALICE], [BOB, ALICE]]);
    assert.deepEqual(sharedPeople.candidates.map(({ uid }) => uid), [CARL]);
    assert.equal(sharedPeople.canRemove, true);
    assert.equal(sharedPeople.viewerUid, ALICE);
    const betaPeople = peopleOf('bob@org_a', 'c_beta');
    assert.deepEqual(betaPeople.people.map(({ uid, addedBy }) => [uid, addedBy]), [[OWNER, OWNER], [BOB, OWNER]]);
    assert.deepEqual(betaPeople.candidates.map(({ uid }) => uid), [ALICE, CARL]);
    assert.equal(betaPeople.canRemove, false);
    const directPeople = peopleOf('alice@org_a', 'c_direct_alice_bob');
    assert.deepEqual({
      enabled: directPeople.enabled, people: directPeople.people, candidates: directPeople.candidates,
      canRemove: directPeople.canRemove, ownerUid: directPeople.ownerUid, viewerUid: directPeople.viewerUid,
    }, { enabled: false, people: [], candidates: [], canRemove: false, ownerUid: null, viewerUid: null });
    const hubPeople = peopleOf('dan@org_b', 'c_hub');
    assert.deepEqual(hubPeople.people.map(({ uid, addedBy }) => [uid, addedBy]), [[OWNER, OWNER], [DAN, OWNER]]);
    assert.deepEqual(hubPeople.candidates, []);
    for (const [readerId, label] of [
      ['carl@org_a', 'c_general'], ['bob@org_a', 'c_alpha'], ['bob@org_a', 'c_dm_fox'],
      ['owner@org_a', 'c_direct_alice_bob'], ['alice@org_a', 'c_hub'],
    ]) assert.equal(peopleOf(readerId, label).error, 'CHANNEL_NOT_FOUND', `${readerId} ${label}`);
    t.ok('実行中の答え: people の並び・追加者・候補・拒否が固定の期待と一致する', true);

    const agentDir = path.join(tmp, 'agent');
    const scratchDir = path.join(tmp, 'scratch');
    const schema = path.join(dataDir, 'data-schema.json');
    const options = { agentDir, dataDir, scratchDir };
    await fs.mkdir(scratchDir);
    await fs.mkdir(path.join(dataDir, 'conversations'));
    await json(schema, { schema: DATA_SCHEMA });
    const { db, release } = acquire(dataDir);
    const backend = 'pleiad-agent';
    const entries = {};
    const dir = id => path.join(agentDir, '.pleiad-agent', 'sessions', id);
    const saved = { role: 'assistant', uuid: 'kept', at: 12, ts: 12, text: 'stored' };
    for (const [id, workspaceId, nativeId] of [
      ['chat', 'org_a', 'native'], ['personal', null], ['stored', 'org_b'], ['missing', 'org_a', 'absent'],
      ['locked', 'org_a', 'encrypted'], ['large', 'org_a', 'big'], ['empty', 'org_a'], ['other', 'org_a', 'other'],
      ['bot', 'org_a'], ['broken', 'org_a', 'broken'],
    ]) {
      entries[id] = { backend, info: { workspaceId }, nativeId };
      sessionTable(db).writeAll(id, { title: id, backend: id === 'other' ? 'fake' : backend, bot: id === 'bot', unsent: id === 'empty' });
      if (!nativeId) await json(path.join(dataDir, 'conversations', id + '.json'), { messages: id === 'empty' ? [] : [{ ...saved, extra: 'hidden' }] });
      else await fs.mkdir(dir(nativeId), { recursive: true });
    }
    conversationTable(db).save(Object.entries(entries).map(([id, record]) => [id, JSON.stringify(record)]));
    release();
    await json(path.join(dir('native'), 'meta.json'), { id: 'native' });
    await json(path.join(dir('native'), 'snapshot.json'), { messages: ['user', 'assistant'].map((role, i) =>
      ({ role, id: 'm' + i, createdAt: i, content: [{ kind: 'text', text: role }] })) });
    await fs.writeFile(path.join(dir('encrypted'), 'snapshot.json'), 'PLEIADEA');
    await fs.writeFile(path.join(dir('broken'), 'snapshot.json'), '{');
    const big = await fs.open(path.join(dir('big'), 'snapshot.json'), 'w');
    await big.truncate(64 * 1024 * 1024 + 1);
    await big.close();
    const general = channelIds.find(id => aliases.get(id) === 'c_general');
    const root = await channels.post({ channelId: general, text: 'first', presents: [{ html: 'hidden' }] }, { kind: 'human' });
    const reply = uid => channels.post({ channelId: general, threadId: root.id, text: 'reply' }, { kind: 'human', uid });
    await reply('bob');
    await reply('alice');
    const last = await reply('bob');
    await createHeading(places.of('org_a'), 'sample');
    places.close();   // 置き場のファイルを書き切ってから、停止中の中身を撮る
    const nativeMessages = historyMessages((await readAgentHistory('native', agentDir)).messages);
    await json(path.join(dataDir, 'prefs.json'), { botEnablement: { enabled: false, since: 0 } });
    const before = await snapshot(tmp);
    assert.ok(before[path.join('data', 'pleiad.db-wal')]);
    const reader = createStoppedReader(options);
    const ownerA = { uid: owner, hostOwnerUid: owner, owner: true, workspaceId: 'org_a' };
    try {
      const bad = createStoppedReader({ ...options, scratchDir: dataDir });
      await assert.rejects(bad.handle({ ...ownerA, kind: 'lists' }), /scratchDir/);
      await bad.close();
      assert.deepEqual(reader.allowedOps(), new Set(registry.ops.filter(op => op.whenStopped === 'read').map(op => op.id)));
      for (const op of ['channels.post', 'bots.get', 'unknown']) assert.equal((await reader.handle({ op })).code, 'OP_NOT_ALLOWED');
      assert.equal((await reader.handle({ command: 'deleteSession' })).code, 'COMMAND_NOT_ALLOWED');
      const { access } = conversationScope(entries);
      const guest = { ...ownerA, uid: 'guest', owner: false };
      for (const workspaceId of [null, 'personal']) {
        const who = { ...guest, workspaceId };
        assert.deepEqual((await reader.handle({ ...who, kind: 'lists' })).sessions, []);
        assert.equal((await reader.handle({ ...who, kind: 'chat', sessionId: 'personal' })).reason, 'not_found');
        assert.deepEqual(ids((await reader.handle({ ...ownerA, workspaceId, kind: 'lists' })).sessions), ['personal']);
        assert.deepEqual((await reader.handle({ ...ownerA, workspaceId, kind: 'chat', sessionId: 'personal' })).messages, [saved]);
      }
      t.ok('個人の指定がどちらの形式でも、所有者だけが個人の会話を読める', true);
      for (const { uid, workspaceId, owner: isOwner, bots, channels: listed, people, routines } of answers) {
        const who = { uid, workspaceId, owner: isOwner, hostOwnerUid: owner };
        const ask = q => reader.handle({ ...who, ...q });
        const live = { ...ctxOf({ uid: isOwner ? null : uid, workspaceId }),
          narrow: createFixedScopeNarrow({ workspaceId, access, belongings, nonOwner: !isOwner, actorUid: uid, locale: 'ja' }) };
        const lists = await ask({ kind: 'lists' });
        assert.ok(Array.isArray(lists.routines));
        assert.deepEqual(ids(lists.routines), ids(routines));
        if (workspaceId === ORG_A) assert.equal(lists.routines.length, READ_LIMIT + 1);
        assert.ok(lists.routines.every(r => r.nextAt === null), 'bot が無効なら次の実行時刻はない');
        for (const row of lists.routines) assert.deepEqual(extraKeys(row, new Set(['id', 'name', 'botId', 'channelId', 'paused', 'nextAt', 'last'])), []);
        assert.deepEqual((await ask({ op: 'routines.list' })).result.routines, lists.routines);
        assert.deepEqual(lists.bots, bots.map(sanitizeBotRow));
        assert.deepEqual(ids(lists.channels), ids(listed));
        assert.deepEqual((await ask({ kind: 'lists', offset: 1 })).channels, lists.channels.slice(1));
        assert.deepEqual((await ask({ op: 'bots.list' })).result.bots, lists.bots);
        // lists の part・after・channelId・channelSummary（Plus の停止中読み取りと同じ答え）。part なしの全部入りと突き合わせる
        const part = (kind, query = {}) => ask({ kind: 'lists', part: kind, ...query });
        const shown = new Set(ids(lists.channels));
        const dm = new Map(lists.channels.filter(c => c.kind === 'dm' && c.botId).map(c => [c.botId, c.id]));
        const crawled = [];
        for (let cursor = null, more = true; more;) {
          const page = await part('channels', { limit: 1, ...(cursor ? { after: cursor } : {}) });
          assert.deepEqual([page.part, page.sessions, page.moreSessions], ['channels', [], 0]);
          assert.ok(page.channels.length <= 1);
          crawled.push(...page.channels);
          cursor = page.channels.at(-1)?.id;
          more = page.moreChannels > 0;
          assert.equal(more, Boolean(cursor) && crawled.length < lists.channels.length);
        }
        assert.deepEqual(crawled, lists.channels);
        assert.deepEqual((await part('channels', { after: 'missing' })).channels, []);
        assert.deepEqual((await part('channels', { offset: 1, limit: 200 })).channels, lists.channels.slice(1));
        const home = lists.channels.filter(c => c.home);
        const summary = await part('channelSummary');
        assert.deepEqual([summary.part, summary.channels, summary.moreChannels], ['channelSummary', home, lists.channels.length - home.length]);
        const sessionsOnly = await part('sessions');
        assert.ok(!('routines' in sessionsOnly));
        assert.deepEqual([sessionsOnly.sessions, sessionsOnly.bots, sessionsOnly.channels], [lists.sessions, [], []]);
        const botsOnly = await part('bots');
        assert.deepEqual([botsOnly.sessions, botsOnly.channels, botsOnly.moreChannels], [[], [], 0]);
        assert.deepEqual(botsOnly.bots, lists.bots.map(bot => dm.has(bot.id) ? { ...bot, dmChannelId: dm.get(bot.id) } : bot));
        for (const channelId of channelIds) {
          const one = await part('channels', { channelId, limit: 1 });
          assert.deepEqual(one.channels, shown.has(channelId) ? [lists.channels.find(c => c.id === channelId)] : []);
          const check = await part('channelSummary', { channelId });
          assert.deepEqual([check.included, check.channels], [shown.has(channelId), []]);
          assert.deepEqual((await part('channels', { after: channelId, limit: 200 })).channels,
            shown.has(channelId) ? lists.channels.slice(lists.channels.findIndex(c => c.id === channelId) + 1) : []);
        }
        for (const bad of [{ part: 'other' }, { part: 'channels', channelId: '../x' }, { part: 'channelSummary', after: 7 }]) {
          assert.equal((await ask({ kind: 'lists', ...bad })).code, 'INVALID_REQUEST');
        }
        // 新しい読み方（part つき）と古い Plus（part を無視して全部入りを返す）で、画面が受け取る答えが同じ
        const dropped = new Set(['part', 'channelId', 'after']);
        const modern = createStoppedCloudAccess({ read: (_, kind, params) => ask({ kind, ...params }) });
        const legacy = createStoppedCloudAccess({ read: (_, kind, params) => ask({ kind, ...Object.fromEntries(Object.entries(params).filter(([key]) => !dropped.has(key))) }) });
        const same = async (op, args) => assert.deepEqual(await modern.request('host', op, args), await legacy.request('host', op, args), op);
        await same('bots.list', {});
        await same('channels.list', { summaryOnly: true });
        await same('channels.list', { limit: 200 });
        for (const channelId of channelIds) {
          await same('channels.get', { channelId });
          await same('channels.list', { channelId, summaryOnly: true });
        }
        for (let cursor, more = true; more;) {
          const args = { limit: 1, ...(cursor ? { after: cursor } : {}) };
          await same('channels.list', args);
          cursor = (await modern.request('host', 'channels.list', args)).next;
          more = Boolean(cursor);
        }
        assert.deepEqual(ids((await ask({ op: 'channels.list' })).result.channels), ids(listed));
        if (listed.length > 1) {
          const first = (await ask({ op: 'channels.list', args: { limit: 1 } })).result;
          assert.equal(first.next, first.channels[0].id);
          const next = (await ask({ op: 'channels.list', args: { limit: 1, after: first.next } })).result;
          assert.notEqual(next.channels[0].id, first.next);
          const check = await ask({ op: 'channels.list', args: { channelId: first.next, summaryOnly: true } });
          assert.deepEqual(check.result, { channels: [], included: true });
        }
        for (const row of lists.bots) assert.deepEqual(extraKeys(row, BOT_STOPPED_KEYS), []);
        for (const row of lists.channels) {
          assert.deepEqual(extraKeys(row, row.kind === 'direct' ? DIRECT_CHANNEL_STOPPED_KEYS : CHANNEL_STOPPED_KEYS), []);
          for (const person of row.people ?? []) assert.deepEqual(extraKeys(person, PERSON_STOPPED_KEYS), []);
        }
        assert.ok(!JSON.stringify(lists).match(/"(persona|folders|iconImage|memo|createdBy)":/));
        for (const channelId of channelIds) {
          const args = { channelId };
          const get = await ask({ op: 'channels.get', args });
          const read = await ask({ op: 'channels.read', args });
          const channel = await ask({ kind: 'channel', channelId });
          const members = await ask({ kind: 'people', channelId });
          const visible = listed.find(c => c.id === channelId);
          if (!visible) {
            assert.equal(get.ok, false);
            assert.equal(read.ok, false);
            assert.equal(channel.reason, 'not_found');
            assert.equal(members.reason, 'not_found');
            continue;
          }
          const invoke = op => registry.invoke(live.principal, op, args, live);
          const expectedChannel = sanitizeChannelRow((await invoke('channels.get')).result);
          assert.deepEqual(get.result, expectedChannel);
          assert.deepEqual(lists.channels.find(c => c.id === channelId), expectedChannel);
          const { posts, summaries } = (await invoke('channels.read')).result;
          assert.deepEqual(channel.summaries, summaries);
          assert.deepEqual(read.result.summaries, summaries);
          assert.deepEqual(channel.posts, posts.map(({ presents, ...post }) =>
            presents?.length ? { ...post, presentsOmitted: true } : post));
          assert.deepEqual(read.result.posts, channel.posts);
          if (channelId === general) {
            assert.equal(summaries[root.id].count, 3);
            assert.equal(summaries[root.id].lastAt, last.at);
            assert.deepEqual(summaries[root.id].authors, [last.author]);
            const access = createStoppedCloudAccess({ read: (_, kind, params) => ask({ kind, ...params }) });
            const stoppedRead = params => access.request('host', 'channels.read', params);
            const stopped = await stoppedRead(args);
            assert.deepEqual(stopped.summaries, summaries);
            const liveRead = async params => (await registry.invoke(live.principal, 'channels.read', params, live)).result;
            for (const [page, readPage] of [[{ posts, summaries }, liveRead], [stopped, stoppedRead]]) {
              await withChannel(async ({ host, pane }) => {
                const fallback = host.invoke;
                host.invoke = (op, params) => op === 'channels.read' ? readPage(params) : fallback(op, params);
                let opening;
                host.openThread = (...params) => { opening = pane.openThread(...params); };
                const button = document.querySelector(`#chFeed [data-post-id="${root.id}"] .thread-summary`);
                assert.match(button.textContent, /3/);
                button.click();
                await opening;
                assert.equal(document.querySelector('#chThread .th-root [data-post-id]')?.dataset.postId, root.id);
                assert.equal(document.querySelectorAll('#chThread .th-replies [data-post-id]').length, 3);
                assert.match(document.querySelector('#chThread .th-rdiv').textContent, /3/);
              }, page);
            }
            const thread = { channelId, threadId: root.id, limit: 2 };
            const first = await stoppedRead(thread);
            assert.deepEqual([first.posts[0].id, first.posts.length, first.total, first.nextBefore], [root.id, 3, 3, 1]);
            const older = await stoppedRead({ ...thread, before: first.nextBefore });
            assert.equal(older.posts.length, 1);
            assert.equal(older.posts[0].threadId, root.id);
            assert.equal(older.nextBefore, null);
            assert.equal(channel.posts[0].presentsOmitted, true);
            assert.ok(!('presents' in channel.posts[0]));
          }
          const expected = people[channelId];
          assert.deepEqual(members.people, expected.people.map(({ uid, addedBy, addedAt }) => ({ uid, addedBy, addedAt })));
          assert.equal(members.enabled, expected.enabled);
          const full = await ask({ op: 'channels.people', args, roster: rosters[workspaceId] });
          assert.deepEqual(full.result, { ...expected, canRemove: false });
        }
        const visible = access(workspaceId);
        assert.deepEqual(ids(lists.sessions), Object.keys(entries).filter(id => visible(id) && !['bot', 'empty'].includes(id)).sort());
        assert.deepEqual((await ask({ command: 'listSessions' })).result.sessions, lists.sessions);
        for (const sessionId of Object.keys(entries)) {
          const chat = await ask({ kind: 'chat', sessionId, limit: 1 });
          const load = await ask({ command: 'loadSession', args: { sessionId, limit: 1 } });
          const reason = !visible(sessionId) || sessionId === 'bot' ? 'not_found' :
            ({ missing: 'no_snapshot', locked: 'encrypted', large: 'too_large', broken: 'no_snapshot', other: 'unsupported_backend' })[sessionId];
          assert.equal(chat.reason, reason, sessionId);
          assert.equal(load.reason, reason);
          if (reason) continue;
          assert.deepEqual(chat, { state: 'ready', ...load.result });
          if (sessionId === 'chat') {
            // 起きている時と同じく、行に生成元の backend と、その実行の名前を付けた uuid が付く
            assert.deepEqual(chat.messages, nativeMessages.slice(-1).map(m => ({ ...m, backend: 'pleiad-agent', uuid: `pleiad-agent:native:${m.uuid}` })));
            assert.equal(chat.messages[0].text, 'assistant');
            assert.equal(chat.nextBefore, 1);
            assert.equal((await ask({ kind: 'chat', sessionId, before: 1 })).messages[0].text, 'user');
          } else assert.deepEqual(chat.messages, sessionId === 'empty' ? [] : [saved]);
        }
        const statuses = await ask({ op: 'statuses.list' });
        assert.equal(statuses.ok, true);
        assert.equal(JSON.stringify(statuses.result).includes('sample'), workspaceId === 'org_a');
      }
      t.ok('全閲覧者・全チャンネル・全 bot・全会話を照合', true);
    } finally { await reader.close(); }
    const cli = spawnSync(process.execPath, [fileURLToPath(new URL('../../core/stopped-read/cli.mjs', import.meta.url)),
      '--data-dir', dataDir, '--scratch-dir', scratchDir, '--agent-dir', agentDir],
    { encoding: 'utf8', input: ['{', JSON.stringify({ ...ownerA, kind: 'lists' }), JSON.stringify({ ...ownerA, kind: 'chat', sessionId: 'chat' })].join('\n') });
    assert.equal(cli.status, 0, cli.stderr);
    const replies = cli.stdout.trim().split('\n').map(line => JSON.parse(line));
    assert.equal(replies[0].code, 'INVALID_JSON');
    assert.equal(replies[1].sessions.length, 6);
    assert.equal(replies[2].total, 2);
    assert.deepEqual(await snapshot(tmp), before);
    t.ok('読み取り前後で全ファイルの内容・更新時刻が同じで、一時コピーも残らない', true);
    await json(path.join(dataDir, 'place-host.json'), { version: 1, now: '', people: { '': { id: 'stopped-host', was: [] } } });
    const prefs = path.join(dataDir, 'prefs.json');
    const enabled = { botEnablement: { enabled: true, since: enabledSince } };
    await json(prefs, enabled);
    const scheduled = answers.find(a => a.owner && a.workspaceId === ORG_A).routines.find(r => r.runsHere && r.nextAt);
    assert.ok(scheduled.nextAt > enabledSince && scheduled.nextAt < routineNow());
    const timed = createStoppedReader({ ...options, now: routineNow });
    try {
      const lists = await timed.handle({ ...ownerA, kind: 'lists' });
      t.ok('有効にした時刻から数えた次の実行時刻が稼働時と同じ',
        lists.routines?.find(r => r.id === scheduled.id)?.nextAt === scheduled.nextAt);
      assert.ok(lists.sessions.length && lists.channels.length && lists.bots.length);
      for (const name of ['routines.host.json', 'prefs.json']) {
        const file = path.join(dataDir, name);
        await fs.writeFile(file, '{');
        const partial = await timed.handle({ ...ownerA, kind: 'lists' });
        const direct = await timed.handle({ ...ownerA, op: 'routines.list' });
        for (const key of ['sessions', 'channels', 'bots']) assert.deepEqual(partial[key], lists[key]);
        t.ok(name + ' が壊れても他の一覧は返り、ルーティンだけ取得失敗になる',
          !('routines' in partial) && direct.ok === false);
        if (file === prefs) await json(prefs, enabled);
        else await fs.unlink(file);
      }
      assert.deepEqual((await timed.handle({ ...ownerA, op: 'routines.list' })).result.routines, lists.routines);
    } finally { await timed.close(); }
    for (const version of [1, 5, 6, 7, 8, DATA_SCHEMA, DATA_SCHEMA + 1]) {
      await json(schema, { schema: version });
      const r = createStoppedReader(options);
      try {
        const answer = await r.handle({ ...ownerA, kind: 'lists' });
        if (version < 6 || version > DATA_SCHEMA) {
          assert.equal(answer.state, 'unavailable');
          assert.equal(answer.reason, version < 6 ? 'schema_too_old' : 'schema_too_new');
        } else assert.equal(answer.sessions.length, 6);
      } finally { await r.close(); }
      assert.equal(JSON.parse(await fs.readFile(schema)).schema, version);
    }
    t.ok('形式 6〜今の形式はそのまま読み、範囲外は拒否', true);
    {
      await json(schema, { schema: DATA_SCHEMA });
      const opened = acquire(dataDir), at = 'plus:' + owner;
      sessionTable(opened.db).writeAll('terminal', { title: 'terminal', backend });
      opened.release();
      const ledger = path.join(dataDir, 'data-place.json');
      const listed = async (more) => {
        await json(ledger, { version: 1, user: owner, people: { [owner]: { at } }, holds: { pc: { owner: null } }, move: null, leftovers: [], teams: {}, ...more });
        const r = createStoppedReader(options);
        try { return ids((await r.handle({ ...ownerA, workspaceId: null, kind: 'lists' })).sessions).join(); } finally { await r.close(); }
      };
      const mine = [await listed({ firstOwner: owner }), await listed({ holds: { pc: { owner } } }), await listed({})].join('|');
      const others = [await listed({ firstOwner: 'first' }), await listed({ holds: { pc: { owner: 'first' } } })].join('|');
      await fs.rm(ledger);
      const { db: again, release: done } = acquire(dataDir);
      sessionTable(again).remove('terminal');
      done();
      t.ok('止まっていても、外で始めた会話は、この PC の持ち主が今開いている保存先の一覧にだけ出る', mine === 'terminal|terminal|terminal' && others === '|', `${mine} / ${others}`);
    }

    // 会話のファイルの形（core/conversation-file.mjs）: 圧縮した形も同じに読む。壊れたもの・展開すると大きすぎるものは、展開せずに断る
    {
      await json(schema, { schema: DATA_SCHEMA });
      const file = path.join(dataDir, 'conversations', 'personal.json');
      const ask = async () => {
        const r = createStoppedReader(options);
        try { return await r.handle({ ...ownerA, workspaceId: null, kind: 'chat', sessionId: 'personal' }); } finally { await r.close(); }
      };
      const text = await fs.readFile(file, 'utf8');
      await writeConversationText(file, text);
      const packed = await fs.readFile(file);
      assert.ok(isCompressed(packed));
      assert.deepEqual((await ask()).messages, [saved]);
      await fs.writeFile(file, packed.subarray(0, packed.length - 5));
      const cut = await ask();
      assert.deepEqual([cut.state, cut.reason, cut.messages?.length ?? 0], ['ready', 'no_snapshot', 0]);
      await writeConversationText(file, JSON.stringify({ messages: [{ ...saved, text: ' '.repeat(64 * 1024 * 1024) }] }));
      assert.ok((await fs.stat(file)).size < 1024 * 1024);
      assert.equal((await ask()).reason, 'too_large');
      await fs.writeFile(file, text);
      t.ok('圧縮した会話も同じに読み、壊れたもの・展開すると 64 MiB を超えるものは断る', true);
    }

    const makeDataDir = async name => {
      const dir = path.join(tmp, name);
      await fs.mkdir(dir, { recursive: true });
      await json(path.join(dir, 'data-schema.json'), { schema: DATA_SCHEMA });
      createDb(dbPath(dir)).close();
      return dir;
    };
    const extendFile = async (file, size) => {
      await fs.writeFile(file, '', { flag: 'a' });
      const handle = await fs.open(file, 'r+');
      try { await handle.truncate(size); } finally { await handle.close(); }
    };
    const readLists = async stoppedDir => {
      const limited = createStoppedReader({ ...options, dataDir: stoppedDir });
      try { return await limited.handle({ ...ownerA, kind: 'lists' }); }
      finally { await limited.close(); }
    };
    const over256MiB = 256 * 1024 * 1024 + 1;
    // 上限は写す時だけ。写さずに開く DB の大きさは断る理由にならない
    const large = await makeDataDir('large-db');
    await extendFile(dbPath(large), over256MiB);
    assert.equal((await readLists(large)).reason, undefined);
    await fs.writeFile(`${dbPath(large)}-wal`, 'x');
    assert.equal((await readLists(large)).reason, 'too_large');
    const largeWal = await makeDataDir('large-wal');
    await extendFile(`${dbPath(largeWal)}-wal`, over256MiB);
    assert.equal((await readLists(largeWal)).reason, 'too_large');
    const linkTarget = await makeDataDir('linked-target');
    const linked = path.join(tmp, 'linked-data');
    await fs.symlink(linkTarget, linked, 'junction');
    try {
      const answer = await readLists(linked);
      assert.equal(answer.state, 'error');
      assert.equal(answer.code, 'UNSAFE_PATH');
    } finally {
      try { await fs.unlink(linked); }
      catch (e) {
        if (!['EPERM', 'EISDIR'].includes(e?.code)) throw e;
        await fs.rmdir(linked);
      }
    }
    t.ok('リンクを拒否し、写して開く時だけ 256 MiB を超える DB 本体・先行書き込みログも拒否', true);
  });
}
