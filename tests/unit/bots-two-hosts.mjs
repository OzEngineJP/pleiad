// bot とルーティンを 2 台のホストで動かす（正本は 1 つ。core/bots/{store,service}.mjs・core/routines/{store,service}.mjs・core/place/kinds/{bot,routine}.mjs）。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createBotService } from '../../core/bots/service.mjs';
import { botCandidates, botRoutingSettings } from '../../core/bots/routing.mjs';
import { createRoutineService } from '../../core/routines/service.mjs';
import { readOld as readOldBots } from '../../core/place/kinds/bot.mjs';
import { readOld as readOldRoutines } from '../../core/place/kinds/routine.mjs';
import { openThisHost } from '../../core/place/this-host.mjs';
import { memoryStore } from '../lib/places.mjs';
import { testPlaces } from '../lib/test-places.mjs';

export const name = 'bots-two-hosts';
export const title = 'bot とルーティンを 2 台で動かす: 移す前と同じに動く・メインと同じ／専用・アカウントは同じ人だけ・ルーティンは 1 台だけ・消すのは 1 回の書き込み';

const HUMAN = { kind: 'human' };
const MODES = { ask: { label: 'ask', scope: 'workspace', autonomy: 'ask' }, full: { label: 'full', scope: 'full', autonomy: 'never' } };
const backend = (id) => ({ id, modes: () => MODES, capabilities: { accounts: 'token', compatEndpoints: true } });
const withModes = (id, modes) => ({ ...backend(id), modes: () => modes });
const BACKENDS = {
  claude: backend('claude'), codex: backend('codex'),
  devin: withModes('devin', { careful: { scope: 'workspace', autonomy: 'ask' }, open: { scope: 'full', autonomy: 'never' } }),
  opencode: withModes('opencode', { guarded: { scope: 'workspace', autonomy: 'ask' }, open: { scope: 'full', autonomy: 'never' } }),
};
const code = async (fn) => { try { await fn(); return null; } catch (e) { return e.code ?? String(e); } };
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 5)); };

export default async function (t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bots-two-hosts-'));
  const dirs = { a: path.join(root, 'a'), b: path.join(root, 'b'), work: path.join(root, 'work') };
  for (const dir of Object.values(dirs)) await fs.mkdir(dir);
  let now = new Date(2026, 0, 5, 8, 0).getTime();
  const services = [];

  /** 1 台のホスト。bot とルーティンの定義は store の 1 つを見る */
  async function openHost(id, store, people = [], keyId = id, alias = null) {
    const places = await testPlaces({ store });
    const dataDir = dirs[id] ?? path.join(root, id);
    await fs.mkdir(dataDir, { recursive: true });
    const thisHost = await openThisHost({ dataDir, places, person: () => null, keyId: async () => keyId, stableId: id });
    const marks = { hostId: thisHost.hostId, isThisHost: (mark) => thisHost.isThisHost(mark) || mark === alias };
    const sessions = {}, events = [], runs = [], timers = new Set(), cleaned = [];
    const host = {
      getBackend: (name_) => BACKENDS[name_] ?? null, modeSource: async (name_) => BACKENDS[name_] ?? null, listBackends: () => Object.values(BACKENDS), currentLocale: () => 'ja',
      resolveModel: async (_s, model) => model ?? '', resolveEffort: async (_s, effort) => effort ?? '',
      accountPeople: () => people, accountList: async () => people.filter((p) => p.account).map((p) => ({ id: p.account, name: p.account, ready: true })),
      accountBackend: async (base, account) => { if (!people.some((p) => p.account === account)) throw Object.assign(new Error('no account'), { code: 'NO_ACCOUNT' }); return base; },
      createConversation: async () => `s_${id}_${Object.keys(sessions).length + 1}`,
      cleanupBot: async (bot) => { cleaned.push(bot); }, deleteHidden: async () => true,
      store: {
        getAll: async () => sessions, get: async (sid) => sessions[sid] ?? {}, getPrefs: async () => ({}), removeSession: async (sid) => { delete sessions[sid]; },
        setMeta: async (sid, patch) => { sessions[sid] = { ...sessions[sid], ...patch }; },
        setMode: async (sid, mode) => { sessions[sid].mode = mode; }, setModel: async (sid, model) => { sessions[sid].model = model; },
        setSessionData: async (sid, key, value) => { sessions[sid] = { ...sessions[sid], [key]: value }; },
      },
    };
    const bots = createBotService({ dataDir, places, ...marks, channels: { createDm: places.createDm }, host, emit: (e) => events.push(e), now: () => now });
    const clock = { now: () => now, setTimer: (fn, delay) => { const timer = { fn, at: now + delay }; timers.add(timer); return timer; }, clearTimer: (timer) => timers.delete(timer) };
    const channels = { get: async ({ channelId }) => ({ id: channelId, kind: 'channel' }), workspaceOf: async () => null };
    const routines = createRoutineService({ dataDir, places, ...marks, channels, bots, dispatch: {}, host, emit: (e) => events.push(e), clock });
    Object.assign(routines.runner, { run: async (r, { source }) => { runs.push(`${id}:${r.name}:${source}`); return { postId: 'p', runId: 'r', state: 'done' }; }, restoreRun: async () => {}, settleLost: async () => {} });
    places.onChange((ws, marks) => { bots.placeChanged(ws, marks); routines.placeChanged(marks); });
    services.push(routines);
    return { id, places, bots, routines, sessions, events, runs, cleaned, host,
      start: async () => { await thisHost.follow(); await bots.start(); await routines.start(); await bots.finishRemovals(); await settle(); },
      tick: async () => { for (const timer of [...timers]) if (timer.at <= now) { timers.delete(timer); timer.fn(); } await settle(); } };
  }

  try {
    // ---- 前の形のファイルから
    const routing = { levels: [{ id: 'level_1', name: '' }], tiers: { level_1: ['claude@acct-aaaaaaaaaaaa:opus', 'codex:gpt'] }, efforts: { level_1: { 'claude@acct-aaaaaaaaaaaa:opus': 'high' } } };
    const old = {
      id: 'bot_1', name: 'Owl', icon: '', iconImage: path.join(dirs.a, 'icon.png'), persona: 'p', color: 3, backend: 'claude', model: 'opus', effort: 'high', mode: 'full', account: 'acct-aaaaaaaaaaaa', endpoint: '',
      routing, folders: [{ path: dirs.work, access: 'ro' }], sendToOthers: false, pulse: { on: true, everyMin: 20, backend: '', model: '', channelId: '' },
      memory: { autoLearn: true, paused: false, at: '03:00', backend: '', since: 5 }, dmChannelId: 'dm_bot_1', createdAt: 1, updatedAt: 2,
    };
    const limited = { ...old, id: 'bot_2', name: 'Fox', mode: 'ask', account: '', model: '', effort: '', routing: undefined, folders: [], iconImage: '' };
    await fs.writeFile(path.join(dirs.a, 'bots.json'), JSON.stringify({ version: 1, bots: [old, limited, { ...limited, id: 'bot_p', name: 'Agent', plain: true }, { ...limited, id: 'bot_t', name: 'Team' }] }));
    await fs.writeFile(path.join(dirs.a, 'bots.workspaces.json'), JSON.stringify({ version: 1, bots: { bot_t: 'tenant_1' } }));
    const routine = { id: 'routine_1', name: 'morning', botId: 'bot_1', channelId: 'channel_1', prompt: 'x', trigger: { kind: 'daily', at: '09:00' }, mode: 'full', approvalTimeoutMin: 5, notify: 'all',
      paused: false, createdBy: HUMAN, createdAt: 1, armedAt: now, last: { at: now - 1000, runId: 'run_1', state: 'done' } };
    await fs.writeFile(path.join(dirs.a, 'routines.json'), JSON.stringify({ version: 1, routines: [routine] }));
    const before = await fs.readFile(path.join(dirs.a, 'bots.json'), 'utf8');

    const place = memoryStore();
    const seed = await testPlaces({ store: place });
    const writes = [...await readOldBots(dirs.a, { hostId: 'a' }), ...await readOldRoutines(dirs.a, { hostId: 'a' })];
    t.ok('readOld は個人の bot とそのホストの動かし方・ルーティンだけを返す（組み込みの bot・組織の bot は入らない）',
      writes.map((w) => `${w.kind}/${w.id}/${w.base}`).join() === 'bot/bot_1/0,bot_host/bot_1:a/0,bot/bot_2/0,bot_host/bot_2:a/0,routine/routine_1/0', writes.map((w) => `${w.kind}/${w.id}`).join());
    t.ok('組織の bot は、そのワークスペースを渡すと返る', (await readOldBots(dirs.a, { hostId: 'a', workspaceId: 'tenant_1' })).map((w) => w.id).join() === 'bot_t,bot_t:a');
    await seed.of(null).write(() => writes);
    await seed.channel('dm_bot_1', { kind: 'dm', botId: 'bot_1', members: ['bot_1'] });
    await seed.channel('channel_1', { members: ['bot_1', 'bot_2'] });

    const personA = { org: 'org', email: 'me@example.com' };
    const a = await openHost('a', place, [{ account: '', org: 'org', email: 'other@example.com' }, { account: 'acct-aaaaaaaaaaaa', ...personA }]);
    await a.start();
    const same = (bot, from) => ['name', 'icon', 'iconImage', 'persona', 'color', 'backend', 'model', 'effort', 'mode', 'account', 'endpoint', 'folders', 'sendToOthers', 'pulse', 'memory', 'dmChannelId', 'createdAt', 'updatedAt']
      .filter((key) => JSON.stringify(bot[key]) !== JSON.stringify(from[key]));
    const owl = await a.bots.get({ botId: 'bot_1' });
    t.ok('1 台で使っている人の bot は、候補・承認モード・フォルダー・アカウントを含めて移す前と同じ', same(owl, old).length === 0 && JSON.stringify(botCandidates(botRoutingSettings(owl))) === JSON.stringify(routing.tiers.level_1), same(owl, old));
    t.ok('移したホストがメインのホストになる', owl.usualHostId === 'a' && owl.onMainHost && !owl.ownRun);
    t.ok('組み込みの bot は、このホストに残る', (await a.bots.list()).some((bot) => bot.id === 'bot_p' && bot.plain));
    t.ok('最後に動いた時刻も引き継ぐ', (await a.routines.get({ routineId: 'routine_1' })).last?.runId === 'run_1');
    t.ok('前の形のファイルは変えない', await fs.readFile(path.join(dirs.a, 'bots.json'), 'utf8') === before);
    await a.bots.notePeople();
    const stored = JSON.stringify(a.places.all('bot'));
    t.ok('アカウントの持ち主は、メールも組織も置き場に出さない', /"accounts":\{"acct-aaaaaaaaaaaa":"[0-9a-f]{64}"\}/.test(stored) && !stored.includes('me@example.com') && !stored.includes('"org"'));

    // ---- 2 台目: アカウント
    const b = await openHost('b', place, [{ account: '', org: 'org', email: 'other@example.com' }]);
    await b.start();
    const onB = async () => b.bots.get({ botId: 'bot_1' });
    t.ok('2 台目は何もしなくても「メインのホストと同じ」で、フォルダーは空', (await onB()).mode === 'full' && !(await onB()).onMainHost && !(await onB()).ownRun && (await onB()).folders.length === 0);
    t.ok('同じ人のアカウントが無いホストでは、番号をそのまま残す（ログイン中のアカウントに替えない）', (await onB()).account === 'acct-aaaaaaaaaaaa' && botCandidates(botRoutingSettings(await onB()))[0] === 'claude@acct-aaaaaaaaaaaa:opus');
    const c = await openHost('c', place, [{ account: '', org: 'org2', email: 'x@example.com' }, { account: 'acct-cccccccccccc', org: 'org', email: 'ME@example.com' }]);
    await c.start();
    const onC = await c.bots.get({ botId: 'bot_1' });
    t.ok('同じ人のアカウントがあれば、そのホストの番号に読み替える（候補も、強さの鍵も）', onC.account === 'acct-cccccccccccc' && onC.routing.tiers.level_1.join() === 'claude@acct-cccccccccccc:opus,codex:gpt'
      && onC.routing.efforts.level_1['claude@acct-cccccccccccc:opus'] === 'high', JSON.stringify(onC.routing));
    const half = await openHost('d', place, [{ account: 'acct-dddddddddddd', email: 'me@example.com' }]);
    t.ok('メールだけの一致では当てない', (await half.bots.get({ botId: 'bot_1' })).account === 'acct-aaaaaaaaaaaa');

    // ---- 動かし方: 同じ・専用・メイン
    t.ok('「同じ」のホストからは、候補も承認モードも変えられない', await code(() => b.bots.setMode({ botId: 'bot_1', mode: 'ask' }, HUMAN)) === 'BOT_FOLLOWS_MAIN'
      && await code(() => b.bots.update({ botId: 'bot_1', model: 'sonnet' }, HUMAN)) === 'BOT_FOLLOWS_MAIN' && (await a.bots.get({ botId: 'bot_1' })).mode === 'full');
    b.events.length = 0;
    await a.bots.setMode({ botId: 'bot_1', mode: 'ask' }, HUMAN); await settle();
    t.ok('メインで変えると「同じ」のホストも変わり、画面へ知らせる', (await onB()).mode === 'ask' && b.events.some((e) => e.type === 'botsChanged' && e.bot?.mode === 'ask'));
    await a.bots.setMode({ botId: 'bot_1', mode: 'full' }, HUMAN); await settle();
    const own = await b.bots.setHost({ botId: 'bot_1', own: true });
    t.ok('専用にすると、今のメインの写しから始まる', own.ownRun && own.mode === 'full' && botCandidates(botRoutingSettings(own)).length === 2);
    await b.bots.setMode({ botId: 'bot_1', mode: 'ask' }, HUMAN); await settle();
    t.ok('専用の変更は、メインにもほかのホストにも出ない', (await a.bots.get({ botId: 'bot_1' })).mode === 'full' && (await c.bots.get({ botId: 'bot_1' })).mode === 'full' && (await onB()).mode === 'ask');
    await b.bots.setHost({ botId: 'bot_1', own: false });
    const followed = (await onB()).mode;
    await b.bots.setHost({ botId: 'bot_1', own: true });
    t.ok('「同じ」に戻すとメインの設定になり、もう一度専用にすると前の専用の設定が戻る', followed === 'full' && (await onB()).mode === 'ask');
    t.ok('フォルダーはホストごと', (await b.bots.update({ botId: 'bot_1', folders: [{ path: dirs.b, access: 'rw' }] }, HUMAN)).folders[0].path === dirs.b && (await a.bots.get({ botId: 'bot_1' })).folders[0].path === dirs.work);
    t.ok('bots.get の hosts に、メイン・専用が出る', JSON.stringify((await b.bots.overview({ botId: 'bot_1' }))[0].hosts) === JSON.stringify([{ hostId: 'a', main: true, own: false }, { hostId: 'b', main: false, own: true }]));
    await b.bots.setHost({ botId: 'bot_1', main: true }); await settle();
    const [nextA, nextB] = [await a.bots.get({ botId: 'bot_1' }), await onB()];
    t.ok('専用のホストをメインにしても、前のメインはその時の設定のまま動く', nextB.onMainHost && nextB.mode === 'ask' && !nextA.onMainHost && nextA.ownRun && nextA.mode === 'full' && nextA.account === 'acct-aaaaaaaaaaaa');
    t.ok('own と main は、どちらか 1 つだけ', await code(() => b.bots.setHost({ botId: 'bot_1' })) === 'INVALID' && await code(() => b.bots.setHost({ botId: 'bot_1', own: true, main: true })) === 'INVALID');
    await a.bots.setHost({ botId: 'bot_1', main: true }); await settle();
    t.ok('メインのホストは専用にできない', await code(() => a.bots.setHost({ botId: 'bot_1', own: true })) === 'INVALID');

    // ---- bot のエージェントを替えたとき、ルーティンのモードを写す範囲
    const carrier = await a.bots.create({ name: 'Carrier', backend: 'claude' }, HUMAN);
    const modeRoutine = (id, host) => ({ id, name: id, botId: carrier.id, channelId: 'channel_1', hostId: host, prompt: 'p', trigger: { kind: 'daily', at: '09:00' }, mode: 'ask', approvalTimeoutMin: 30, notify: 'all', paused: true, createdBy: HUMAN, createdAt: 1 });
    for (const host of ['a', 'b', 'c']) await a.places.put('routine', `r_mode_${host}`, modeRoutine(`r_mode_${host}`, host));
    await settle();
    await b.bots.setHost({ botId: carrier.id, own: true }); await settle();
    await b.bots.update({ botId: carrier.id, backend: 'devin' }, HUMAN); await settle();
    const routineModeOf = (id) => a.places.of(null).get('routine', id)?.data.mode;
    t.ok('専用のホストで替えても、ほかのホストで動くルーティンのモードは変わらない',
      routineModeOf('r_mode_b') === 'careful' && routineModeOf('r_mode_a') === 'ask' && routineModeOf('r_mode_c') === 'ask',
      JSON.stringify(['a', 'b', 'c'].map((host) => routineModeOf(`r_mode_${host}`))));
    await a.bots.update({ botId: carrier.id, backend: 'opencode' }, HUMAN); await settle();
    t.ok('メインで替えると、メインに従うホストのルーティンだけ変わり、専用のホストのルーティンは変わらない',
      routineModeOf('r_mode_a') === 'guarded' && routineModeOf('r_mode_c') === 'guarded' && routineModeOf('r_mode_b') === 'careful',
      JSON.stringify(['a', 'b', 'c'].map((host) => routineModeOf(`r_mode_${host}`))));

    // ---- ホストで動かせない候補を持つ動かし方
    const cloudOnly = {
      levels: [{ id: 'level_1', name: '' }, { id: 'level_2', name: '' }],
      tiers: { level_1: ['pleiad-agent:plus-a'], level_2: ['pleiad-agent:plus-b'] },
      efforts: { level_1: { 'pleiad-agent:plus-a': 'high' }, level_2: { 'pleiad-agent:plus-b': 'low' } },
    };
    const flat2 = a.places.of(null).get('bot', 'bot_2').data;
    await a.places.put('bot', 'bot_2', { ...flat2, run: { ...flat2.run, backend: 'pleiad-agent', model: 'plus-a', routing: cloudOnly } });
    await settle();
    const dedicated = await b.bots.setHost({ botId: 'bot_2', own: true });
    const dedicatedIds = botCandidates(botRoutingSettings(dedicated));
    t.ok('専用にするとき、メインの写しからこのホストで動かせない候補を全部のレベルで落とす。全部落ちたらこのホストの既定にする',
      dedicated.ownRun && dedicatedIds.length === 2 && dedicatedIds.every((id) => id.startsWith('claude:')) && dedicated.backend === 'claude', dedicatedIds.join());
    const ownRow = b.places.of(null).get('bot_host', 'bot_2:b').data;
    await b.places.put('bot_host', 'bot_2:b', { ...ownRow, run: { ...ownRow.run, backend: 'pleiad-agent', model: 'plus-a', routing: cloudOnly } });
    await settle();
    const reread = await b.bots.get({ botId: 'bot_2' });
    const rereadIds = botCandidates(botRoutingSettings(reread));
    t.ok('すでに保存されている専用の動かし方も、読むときに同じ決まりで直す（移行の処理は要らない）',
      rereadIds.length === 2 && rereadIds.every((id) => id.startsWith('claude:')) && reread.backend === 'claude', rereadIds.join());
    const validRouting = {
      levels: [{ id: 'level_1', name: '' }, { id: 'level_2', name: '' }, { id: 'level_3', name: '' }],
      tiers: { level_1: ['claude@acct-flat:opus'], level_2: [], level_3: ['codex:gpt'] },
      efforts: { level_1: { 'claude@acct-flat:opus': 'high' }, level_2: {}, level_3: { 'codex:gpt': 'low' } },
    };
    const validRun = { backend: 'claude', model: 'flat-model', effort: 'medium', mode: 'ask', routing: validRouting };
    await b.places.put('bot_host', 'bot_2:b', { ...ownRow, own: true, run: validRun, account: 'acct-other', endpoint: 'ep-flat', folders: [] });
    await settle();
    const exact = await b.bots.get({ botId: 'bot_2' });
    t.ok('動かせない候補の無い専用の動かし方は、空のレベル・上の階の値・アカウント・接続先まで読んでも同じ',
      JSON.stringify(exact.routing) === JSON.stringify(validRouting)
      && exact.backend === 'claude' && exact.model === 'flat-model' && exact.effort === 'medium' && exact.account === 'acct-other' && exact.endpoint === 'ep-flat', JSON.stringify(exact.routing));

    await b.bots.setHost({ botId: 'bot_2', own: false });
    await a.places.put('bot', 'bot_2', flat2);
    await settle();
    await a.places.put('bot', 'bot_2', { ...flat2, run: { ...flat2.run, backend: 'pleiad-agent', model: 'plus-a', routing: cloudOnly } });
    await settle();
    const sharedBefore = structuredClone(a.places.of(null).get('bot', 'bot_2').data.run);
    await b.bots.setHost({ botId: 'bot_2', main: true }); await settle();
    const sharedOnB = structuredClone(a.places.of(null).get('bot', 'bot_2').data.run);
    t.ok('共通に従っているホストをメインにしても、共通の候補・エージェント・モデルは変わらない', JSON.stringify(sharedOnB) === JSON.stringify(sharedBefore), JSON.stringify(sharedOnB));
    await a.bots.setHost({ botId: 'bot_2', main: true }); await settle();
    const sharedBack = structuredClone(a.places.of(null).get('bot', 'bot_2').data.run);
    t.ok('前のメインに戻しても、共通の候補・エージェント・モデルは変わらない', JSON.stringify(sharedBack) === JSON.stringify(sharedBefore), JSON.stringify(sharedBack));
    await a.places.put('bot', 'bot_2', flat2);
    await settle();


    // ---- 承認モードとフォルダー
    const channel = { id: 'channel_1', name: 'x', kind: 'channel' };
    const start = (host, botId) => host.bots.createSession({ botId, channel, threadId: 'p', kind: 'thread' });
    t.ok('範囲を限るモードで、フォルダーが選ばれていないホストでは始めない', await code(() => start(b, 'bot_2')) === 'BOT_NEEDS_FOLDER' && Object.keys(b.sessions).length === 0);
    t.ok('メインのホストでは、フォルダーが無くても今までどおり始まる', (await start(a, 'bot_2')).mode === 'ask');
    await a.bots.setMode({ botId: 'bot_2', mode: 'full' }, HUMAN); await settle();
    t.ok('範囲を限らないモードなら、フォルダーを選ばなくても始まる', (await start(b, 'bot_2')).mode === 'full');
    t.ok('アカウントの無いホストでは、別のアカウントで始めずに止まる', await code(() => c.bots.createSession({ botId: 'bot_1', channel, threadId: 'p', kind: 'thread' })) === null && await code(async () => {
      const e = await openHost('e', place, [{ account: '', org: 'org', email: 'other@example.com' }]);
      await e.bots.createSession({ botId: 'bot_1', channel, threadId: 'p', kind: 'thread' });
    }) === 'NO_ACCOUNT');

    // ---- ルーティン
    now = new Date(2026, 0, 5, 9, 0).getTime();
    await a.tick(); await b.tick(); await c.tick();
    t.ok('ルーティンは、定義の hostId のホストだけが 1 回動かす', a.runs.join() === 'a:morning:schedule' && !b.runs.length && !c.runs.length, [...a.runs, ...b.runs, ...c.runs].join());
    t.ok('別のホストからは、手でも webhook でも動かせず、秘密も作れない', await code(() => b.routines.run({ routineId: 'routine_1' })) === 'ROUTINE_OTHER_HOST' && await code(() => b.routines.fire('routine_1')) === 'ROUTINE_OTHER_HOST'
      && await code(() => b.routines.rotateSecret({ routineId: 'routine_1' })) === 'ROUTINE_OTHER_HOST');
    await b.routines.update({ routineId: 'routine_1', trigger: { kind: 'daily', at: '08:30' } }); await settle();
    await a.tick();
    t.ok('別のホストから時刻を変えると、動かすホストが予約し直す。過ぎた時刻は取りこぼしに数えない', a.runs.length === 1
      && (await a.routines.get({ routineId: 'routine_1' })).nextAt === new Date(2026, 0, 6, 8, 30).getTime());
    now = new Date(2026, 0, 6, 8, 30).getTime();
    await b.tick(); await a.tick();
    t.ok('変えた時刻に、動かすホストで 1 回動く', a.runs.length === 2 && !b.runs.length);
    a.routines.stop();
    now = new Date(2026, 0, 9, 12, 0).getTime();
    const again = await openHost('a', place, []);
    const [once, other] = [again, await openHost('b', place, [])];
    await once.start(); await other.start();
    t.ok('止まっていた間の分は、動かすホストが最新の 1 回だけ動かす', once.runs.join() === 'a:morning:missed' && !other.runs.length, [...once.runs, ...other.runs].join());

    // ---- このホストの id が変わった（リモートを有効にした・鍵を作り直した）
    once.routines.stop();
    const renamed = await openHost('a', place, [], 'a2');
    await renamed.start();
    const moved = await renamed.bots.get({ botId: 'bot_1' });
    const rows = renamed.places.of(null);
    t.ok('ホストの id が変わっても、メインのホスト・フォルダー・ルーティンは引き継ぐ', moved.onMainHost && moved.usualHostId === 'a2' && moved.folders[0]?.path === dirs.work && rows.get('routine', 'routine_1').data.hostId === 'a2'
      && !rows.list('bot_host').some((row) => row.data.hostId === 'a') && await code(() => renamed.routines.run({ routineId: 'routine_1' })) === null);
    renamed.routines.stop();
    const back = await openHost('a', place, []);
    await back.start();
    t.ok('元の id へも戻せる', (await back.bots.get({ botId: 'bot_1' })).onMainHost && rows.get('routine', 'routine_1').data.hostId === 'a');

    // ---- メインのホストが無い bot
    const lone = a.places.of(null).get('bot', 'bot_2').data;
    await a.places.put('bot', 'bot_2', { ...lone, usualHostId: null }); await settle();
    const claimed = [a, b, c].map((host) => host.places.of(null).get('bot', 'bot_2').data.usualHostId);
    t.ok('メインのホストが決まっていない bot は、1 台だけがなる', claimed[0] && new Set(claimed).size === 1
      && (await Promise.all([a, b, c].map((host) => host.bots.get({ botId: 'bot_2' })))).filter((bot) => bot.onMainHost).length === 1, claimed.join());

    // ---- 削除
    const selection = { candidate: 'codex:gpt', target: { backend: BACKENDS.codex, mode: 'full', model: 'gpt', effort: '', account: '', endpoint: '' } };
    const thread = await b.bots.createSession({ botId: 'bot_1', channel, threadId: 'p', kind: 'thread', selection });
    const seen = [];
    c.places.onChange((_ws, marks) => seen.push(marks.map((m) => `${m.kind}/${m.id}`).sort().join()));
    await a.bots.remove({ botId: 'bot_1' }, HUMAN); await settle();
    const left = c.places.of(null);
    t.ok('bot・DM・参加・ルーティンの停止が 1 回で届く', seen.length === 1 && !left.get('bot', 'bot_1') && !left.list('bot_host').some((row) => row.data.botId === 'bot_1')
      && left.get('channel', 'dm_bot_1').data.archivedAt && left.get('channel', 'channel_1').data.members.join() === 'bot_2' && left.get('routine', 'routine_1').data.paused, seen.join(' | '));
    t.ok('別のホストで消した bot の会話も、閲覧用になり片付く', b.sessions[thread.sessionId].bot === null && b.sessions[thread.sessionId].deletedBot?.name === 'Owl' && b.cleaned.some((bot) => bot.id === 'bot_1')
      && b.events.some((e) => e.type === 'botsChanged' && e.removed === 'bot_1'));

    // ---- 消す・直す途中で、保存先を替える
    const home = memoryStore();
    const x = await openHost('x', home), y = await openHost('y', home);
    await x.start(); await y.start();
    const mirror = x.places.of(null);
    const talk = async (botName) => {
      const bot = await x.bots.create({ name: botName, backend: 'claude', mode: 'full' }, HUMAN);
      return { id: bot.id, ...await x.bots.createSession({ botId: bot.id, channel, threadId: 'p', kind: 'thread' }) };
    };
    const kept = (made) => x.sessions[made.sessionId].bot?.botId === made.id && !x.sessions[made.sessionId].deletedBot && !x.cleaned.some((bot) => bot.id === made.id);
    const goHome = async () => { await mirror.switchTo('home', home); await settle(); };
    const edited = await talk('Edited');
    const edit = x.bots.update({ botId: edited.id, persona: 'new' }, HUMAN);
    await mirror.switchTo('next', memoryStore());
    await Promise.allSettled([edit]); await settle();
    t.ok('直した直後に保存先を替えても、前の保存先の bot の会話と専用の物を片付けない', kept(edited) && !await x.bots.get({ botId: edited.id }));
    await goHome();
    await y.bots.update({ botId: edited.id, icon: '🦉' }, HUMAN);
    await mirror.switchTo('next', memoryStore()); await settle();
    t.ok('ほかのホストが直した直後でも同じ', kept(edited));
    await goHome();
    t.ok('戻すと、また見えて使える', (await x.bots.get({ botId: edited.id })).icon === '🦉' && (await x.bots.get({ botId: edited.id })).persona === 'new');

    x.host.refuseBotRemoval = () => mirror.switchTo('next', memoryStore());
    const failed = await code(() => x.bots.remove({ botId: edited.id }, HUMAN));
    x.host.refuseBotRemoval = null;
    await settle();
    await x.bots.finishRemovals();
    t.ok('消し始めた直後に保存先を替えると、何も片付けずに断る', failed === 'BOT_NOT_FOUND' && kept(edited), failed);
    await goHome();
    t.ok('戻すと、消している途中の印も残らない', (await x.bots.get({ botId: edited.id })).deletionPending === undefined && Boolean(await y.bots.get({ botId: edited.id })));

    const removed = await talk('Removed');
    const { setSessionData } = x.host.store;
    x.host.store.setSessionData = async (...args) => { x.host.store.setSessionData = setSessionData; await mirror.switchTo('next', memoryStore()); return setSessionData(...args); };
    await y.bots.remove({ botId: removed.id }, HUMAN); await settle();
    await x.bots.finishRemovals();
    t.ok('片付けている間に保存先が替わったら、そこで止める', !x.cleaned.length);
    await goHome();
    t.ok('戻すと、ほかのホストで消した bot の続きを片付ける', x.cleaned.map((bot) => bot.id).join() === removed.id && x.sessions[removed.sessionId].deletedBot?.name === 'Removed' && kept(edited), JSON.stringify(x.cleaned));

    // ---- ルーティンを動かすホストを替える
    // 置き場の番号は実の時計で付くので、それより後の日付で試す
    const at = (day, hour) => new Date(2099, 1, day, hour, 0).getTime();
    const shared = memoryStore();
    now = at(2, 8);
    let p = await openHost('p', shared);
    const q = await openHost('q', shared, [], 'q', 'q-remote');
    await p.start(); await q.start();
    const nine = await p.bots.create({ name: 'Nine', backend: 'claude', mode: 'full' }, HUMAN);
    const { id: routineId } = await p.routines.create({ name: 'nine', botId: nine.id, channelId: 'channel_1', prompt: 'x', trigger: { kind: 'daily', at: '09:00' } }, HUMAN);
    await settle();
    const leave = async (host) => { host.routines.stop(); await host.places.cut(); };
    const nextOn = async (host) => (await host.routines.get({ routineId })).nextAt;

    await leave(p);
    now = at(5, 12);
    await q.routines.update({ routineId, hostId: 'q' }); await settle(); await q.tick();
    t.ok('前のホストが止まったままでも替えられ、止まっていた間の分は動かさない', !q.runs.length && await nextOn(q) === at(6, 9), JSON.stringify([q.runs, await nextOn(q)]));
    p = await openHost('p', shared);
    await p.start();
    now = at(6, 9);
    await p.tick(); await q.tick();
    t.ok('次の予定から、替えた先だけが 1 回動かす', q.runs.join() === 'q:nine:schedule' && !p.runs.length, [...p.runs, ...q.runs].join());
    for (let day = 7; day < 10; day++) { now = at(day, 9); await p.tick(); await q.tick(); }
    now = at(9, 12); q.runs.length = 0;
    await q.routines.update({ routineId, hostId: 'p' }); await settle(); await p.tick(); await q.tick();
    const backOn = await nextOn(p);
    p.routines.stop();
    p = await openHost('p', shared);
    await p.start();
    t.ok('前のホストへ戻しても、替えていた間の分は動かさない（起動し直しても）', !p.runs.length && !q.runs.length && backOn === at(10, 9), JSON.stringify([p.runs, q.runs, backOn]));
    now = at(10, 9);
    await p.tick(); await q.tick();
    t.ok('戻した後も、次の予定で 1 回だけ動く', p.runs.join() === 'p:nine:schedule' && !q.runs.length, [...p.runs, ...q.runs].join());
    await leave(p);
    now = at(10, 12);
    await q.routines.update({ routineId, hostId: 'r' }); await settle();
    now = at(13, 12);
    const r = await openHost('r', shared);
    await r.start();
    t.ok('替えた先が止まっていたら、替えた後の分だけを、起動した時に 1 回動かす', r.runs.join() === 'r:nine:missed', r.runs.join());

    q.host.assertBackendAllowed = () => { throw Object.assign(new Error('not allowed here'), { code: 'MANAGED_BACKEND_DENIED' }); };
    await leave(r);
    const paused = await q.routines.pause({ routineId });
    const resumed = await q.routines.resume({ routineId });
    t.ok('動かすホストが止まっていても、ほかのホストから止める・再開できる（そのホストで使えないエージェントでも）', paused.paused && paused.nextAt === null && !resumed.paused && resumed.nextAt === at(14, 9));
    t.ok('このホストで使えないエージェントのルーティンは、このホストへ替えられない', await code(() => q.routines.update({ routineId, hostId: 'q' })) === 'MANAGED_BACKEND_DENIED');
    // リモートを有効にした直後など、このホストを指す id が、定義に残す id と違う時
    q.host.assertBackendAllowed = null;
    await q.routines.update({ routineId, hostId: 'q-remote' }); await settle();
    const adopted = await q.routines.get({ routineId });
    t.ok('画面が使うこのホストの id で替えても、定義にはいつもの id が残り、このホストが動かす', adopted.hostId === 'q' && adopted.runsHere, JSON.stringify(adopted));
    await q.places.put('routine', routineId, { ...q.places.of(null).get('routine', routineId).data, hostId: 'q-remote' }); await settle();
    const pointed = await q.routines.get({ routineId });
    await q.routines.update({ routineId, hostId: 'q-remote' });
    t.ok('ほかのホストが、その id を定義に入れても、このホストが動かす', pointed.runsHere && (await q.routines.get({ routineId })).movedAt === adopted.movedAt);
    await q.routines.update({ routineId, hostId: 'r' }); await settle();
    t.ok('ほかのホストへ替えると、このホストは動かす側でなくなる', !(await q.routines.get({ routineId })).runsHere);
    await q.routines.remove({ routineId });
    t.ok('動かすホストが止まっていても、ほかのホストから消せる', !await q.routines.get({ routineId }) && !q.places.of(null).get('routine', routineId));
    now = at(14, 9);
    const gone = await openHost('r', shared);
    await gone.start(); await gone.tick(); await q.tick();
    t.ok('消した後は、どのホストも動かさない', !gone.runs.length && !q.runs.length);
    const place1 = { id: 'channel_1', name: 'x', kind: 'channel' };
    const begin = (more) => p.bots.createSession({ botId: nine.id, channel: place1, threadId: 'p', kind: 'routine', needsFolder: true, ...more });
    t.ok('ホストを替えたルーティンは、範囲を限らないモードのメインのホストでも、フォルダーが無ければ始めない', await code(begin) === 'BOT_NEEDS_FOLDER'
      && await code(() => begin({ channel: { ...place1, cwd: dirs.work } })) === null);

    // ---- つながらない時
    await b.places.cut();
    t.ok('つながらない間の変更は断り、読むのは写しから続ける', await code(() => b.bots.update({ botId: 'bot_2', name: 'Wolf' }, HUMAN)) === 'OFFLINE' && (await b.bots.get({ botId: 'bot_2' })).name === 'Fox');
  } finally {
    for (const service of services) service.stop();
    await settle();
    await fs.rm(root, { recursive: true, force: true });
  }
}
