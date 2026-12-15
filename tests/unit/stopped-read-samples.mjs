// Plus の「停止中読み取り」の見本（tests/fixtures/stopped-read-samples.json）。
// Plus（pleiad-plus の deploy/kagoya/postgres/cloud-storage.py の stopped-read）は、組織のクラウドのホストが止まっている間、ホストを起こさずに
// ディスクの bots.json・bots.workspaces.json・channels/index.json から bots.list・channels.list・channels.people と同じ答えを返す。
// その「動いているホストの答え」を決めるのは Pleiad（core/ops の op・core/ops/workspace-scope.mjs の関所）。Plus の試験に期待値を手で書くと、
// Pleiad が変わっても Plus の試験は通り続ける（PR #271: メンバーに bot と人が空に見えた）。そこで、
//   1) この試験が、本物のチャンネル・bot の保存と本物の op（bots.create・channels.create・channels.update・channels.direct・channels.archive で世界を作り、
//      bots.list・channels.list・channels.people で答えを取る）から、見本（世界のファイルの中身 + 読む人ごとの答え）を作る
//   2) 作った見本を、コミットした見本と突き合わせる。食い違えば落ちる（op・関所を変えたら、見本を作り直して Plus へ写すまで通らない）
//   3) Plus の試験（deploy/kagoya/test/test_cloud_storage.py）が、同じ見本の写しを使い、止まっている間の読み取りの答えを見本の答えと突き合わせる。
//      写しが見本とずれても Plus の試験が落ちる（見本の写しは Pleiad の見本と 1 バイトも違わないことを Plus 側で確かめる）
// 見本を作り直す: UPDATE_STOPPED_READ_SAMPLES=1 node tests/run.mjs stopped-read-samples（出た tests/fixtures/stopped-read-samples.json を Plus の
// deploy/kagoya/test/fixtures/stopped-read-samples.json へ写す）
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { registry } from '../../core/ops/index.mjs';
import { createFixedScopeNarrow } from '../../core/ops/workspace-scope.mjs';
import { createChannelService } from '../../core/channels/service.mjs';
import { createBotService } from '../../core/bots/service.mjs';

export const name = 'stopped-read-samples';
export const title = 'Plus の停止中読み取りの見本: 本物の op（bots.list・channels.list・channels.people）の答えを、読む人（オーナー・メンバー）ごとに作り、コミットした見本と突き合わせる';

const FIXTURE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'stopped-read-samples.json');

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

const read = async (file) => { try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };

/** 本物の保存・op で世界を作り、読む人ごとの答えを取る。id は読みやすい別名に置き換える */
export async function buildSamples(check) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'stopped-read-samples-'));
  // 初期設定を 1 秒目とし、進捗表示などの Date.now() では見本の時計を進めない。
  let clock = Date.UTC(2026, 0, 1, 0, 0, 1);
  const now = () => (clock += 1000);
  let channels = null;
  try {
    const dataDir = path.join(tmp, 'data');
    await fs.mkdir(path.join(dataDir, 'channels'), { recursive: true });
    const botsRef = { service: null };
    channels = createChannelService({ dir: path.join(dataDir, 'channels'), now, ownerUid: () => OWNER, listBots: async () => botsRef.service.list() });
    const enablement = { requireEnabled: async () => {}, load: async () => ({ enabled: true }) };
    const host = {
      getBackend: () => ({ modes: () => ({ default: { label: 'Default' } }), traits: {} }), listBackends: () => [{ id: 'fake' }],
      store: { getPrefs: async () => ({}) }, botEnablement: enablement, currentLocale: () => 'ja',
    };
    const bots = botsRef.service = createBotService({ dataDir, channels, host, now });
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
    await channel('general', as(OWNER, ORG_A), { name: 'general', purpose: 'everyone', members: [owl.id] });   // オーナーが作った（people の欄なし）
    await channel('alpha', as(ALICE, ORG_A), { name: 'alpha', members: [fox.id] });                           // Alice が作った（people = Alice）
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

    // ---- 読む人ごとの答え（本物の関所 createFixedScopeNarrow を通す。Plus が動いているホストを呼ぶときと同じ作り）
    const belongings = {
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
        try { return await op.handler({ ...ctx, ...(await narrow(human, args, op)) }, args); }
        catch (e) { return { error: e?.code ?? String(e) }; }
      };
      const listed = await ask('bots.list', {});
      const chans = await ask('channels.list', {});
      const people = {};
      for (const id of channelIds) people[id] = await ask('channels.people', { channelId: id });
      answers.push({ ...reader, bots: listed.bots ?? listed, channels: chans.channels ?? chans, people });
    }

    if (check) await check({ tmp, dataDir, answers, channelIds, aliases, owner: OWNER, rosters: ROSTERS, channels, ctxOf, belongings });
    const files = {};
    for (const file of ['bots.json', 'bots.workspaces.json', path.join('channels', 'index.json')]) files[file.replace('\\', '/')] = await read(path.join(dataDir, file));
    // 画面の ctx が運ぶ別名の写しを、文字列のまま全部置き換える（id は乱数を含むので、見本には別名で残す）
    let text = JSON.stringify({ hostOwnerUid: OWNER, rosters: ROSTERS, files, readers: answers });
    for (const [id, label] of aliases) text = text.split(id).join(label);
    // digest: 本文（digest を除く）を詰めた JSON にした sha256。Plus の写しが手で書き換えられていないかを、Plus の試験が確かめる
    const body = JSON.parse(text);
    const digest = crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex');
    return `${JSON.stringify({ digest, ...body }, null, 2)}\n`;
  } finally {
    await channels?.close().catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

export default async function (t) {
  const text = await buildSamples();
  const samples = JSON.parse(text);
  const byReader = Object.fromEntries(samples.readers.map((r) => [r.id, r]));
  const ids = (rows) => rows.map((row) => row.id).sort().join(',');

  // 見本が空振りしていない（この形の違いを、Plus の読み取りが見分けられなければ意味が無い）
  t.ok('見本: オーナーの組織 A には、組織 A の bot（メンバーが作った bot を含む）と組み込みの bot だけが見える', ids(byReader['owner@org_a'].bots) === 'b_fox,b_owl,b_plain', ids(byReader['owner@org_a'].bots));
  t.ok('見本: メンバーにも、自分の組織の bot と組み込みの bot が見える（空ではない）', ids(byReader['bob@org_a'].bots) === 'b_fox,b_owl,b_plain', ids(byReader['bob@org_a'].bots));
  t.ok('見本: メンバーには、people に居るチャンネルだけが見える（居ないチャンネル・people の無いチャンネルは見えない）',
    ids(byReader['bob@org_a'].channels) === 'c_beta,c_direct_alice_bob,c_shared', ids(byReader['bob@org_a'].channels));
  t.ok('見本: メンバーが入っていないチャンネルの people は CHANNEL_NOT_FOUND', byReader['carl@org_a'].people.c_general.error === 'CHANNEL_NOT_FOUND', JSON.stringify(byReader['carl@org_a'].people.c_general));
  t.ok('見本: メンバーが居るチャンネルの people は、オーナーが先頭に並ぶ', byReader['alice@org_a'].people.c_shared.people?.[0]?.uid === OWNER, JSON.stringify(byReader['alice@org_a'].people.c_shared));

  let committed = null;
  // Windows で CRLF にチェックアウトされた見本も同じに読む（tests/unit/ops-surface.mjs の snapshot と同じ）
  try { committed = (await fs.readFile(FIXTURE, 'utf8')).replace(/\r\n/g, '\n'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (process.env.UPDATE_STOPPED_READ_SAMPLES === '1') {
    await fs.mkdir(path.dirname(FIXTURE), { recursive: true });
    await fs.writeFile(FIXTURE, text);
    console.log(`  updated ${FIXTURE}`);
    committed = text;
  }
  t.ok('見本: コミットした見本（tests/fixtures/stopped-read-samples.json）が、今の op・関所の答えと同じ。違えば UPDATE_STOPPED_READ_SAMPLES=1 で作り直し、Plus の deploy/kagoya/test/fixtures/stopped-read-samples.json へ写す',
    committed === text, committed === text ? undefined : committed === null ? 'no fixture' : `first difference at ${[...text].findIndex((c, i) => c !== committed[i])}`);
}
