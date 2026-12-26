// 持ち物（チャンネル・bot の人格と指示・ToDo・記憶・brain）の関所（core/ops/workspace-scope.mjs の belongings）。
// 個人の会話の AI が、チームの bot のスレッド・ToDo・記憶・brain・人格を読めない・書けない。逆（チームの AI から個人の持ち物）も同じ。
// 読めない・書けないは、無い持ち物と同じ CHANNEL_NOT_FOUND・BOT_NOT_FOUND（在ることを明かさない）で、handler は走らない（書き込みの数が増えない）。
// サーバーを立てずに、本物のチャンネルのサービス・ToDo の保管（一時ディレクトリ）と偽の bot・記憶・brain で、registry.invoke を通す。
// あわせて、チャンネルの workspaceId が古い版の書き直し（{...c, ...patch}）を通っても残ること、作成の知らせ（eventForDesktop）が別の所へ行を渡さないこと。
// ルーティン（持ち主は動かす bot・plain なら投稿先のチャンネル。routineId・見張る会話・bot・チャンネルを名指せない・一覧に並ばない・イベントのトリガが別の所の会話に反応しない）、
// bots.update の pulse.channelId、通知の受信箱（一覧・件数・既読が主体の所の通知だけ）も同じ形で閉じる。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { registry } from '../../core/ops/index.mjs';
import { createChannelService } from '../../core/channels/service.mjs';
import { createTodos } from '../../core/todos.mjs';
import { BotStoreError } from '../../core/bots/store.mjs';
import { createOpsNarrow, createFixedScopeNarrow, narrowNotifications } from '../../core/ops/workspace-scope.mjs';
import { createMemoryService } from '../../core/memory/service.mjs';
import { eventForDesktop } from '../../core/session-list.mjs';
import { RoutineError } from '../../core/routines/service.mjs';
import { routineWorkspaceId } from '../../core/routines/workspace.mjs';
import { matchingRoutines } from '../../core/routines/events.mjs';
import { createNotifications } from '../../core/notifications.mjs';
import { createBotSessions } from '../../core/bots/sessions.mjs';
import { memoryPlaces } from '../lib/memory-places.mjs';

export const name = 'workspace-belongings';
export const title = '持ち物の関所: 個人の AI はチームの bot のチャンネル・人格・ToDo・記憶・brain を読み書きできない（逆も）。チャンネルの所は古い版を通っても残る。作成の知らせは別の所へ行を渡さない';

const TEAM = 'ws-team';
const agent = (sessionId) => ({ by: 'agent', via: 'mcp', sessionId });
const HUMAN = { by: 'human', via: 'ui', local: true };

export default async function (t) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'workspace-belongings-'));
  try {
    // ---- 持ち主: bot（b_me は個人・b_team はチーム・b_agent は組み込み）
    const bots = [
      { id: 'b_me', name: 'Mine', persona: 'MY-PERSONA', createdAt: 1 },
      { id: 'b_team', name: 'Team', persona: 'TEAM-PERSONA', workspaceId: TEAM, createdAt: 2 },
      { id: 'b_agent', name: 'Agent', plain: true, persona: '', createdAt: 0 },
    ];
    const writes = { memory: 0, brain: 0, bots: 0 };
    const botsDep = {
      get: async ({ botId }) => bots.find((b) => b.id === botId) ?? null,
      list: async () => bots,
      // 実物と同じく、無い bot は BOT_NOT_FOUND を投げる（ops が OpError にする）
      overview: async ({ botId } = {}) => {
        if (botId && !bots.some((b) => b.id === botId)) throw new BotStoreError('BOT_NOT_FOUND', 'no such bot', { id: botId });
        return (botId ? bots.filter((b) => b.id === botId) : bots).map((b) => ({ ...b, state: 'idle' }));
      },
      planUpdate: async () => ({ before: {}, rows: [{ path: 'persona' }], loosens: false }),
      update: async (input) => { writes.bots++; return bots.find((b) => b.id === input.botId); },
    };
    let clock = 1000;
    const channelsDir = path.join(tmp, 'channels');
    const channels = createChannelService({ dir: channelsDir, now: () => (clock += 10), listBots: async () => bots });
    await channels.start();
    const dm = await channels.createDm({ bot: bots[1] });
    const meDm = await channels.createDm({ bot: bots[0] });

    // ---- 会話の持ち主: s_me は個人・s_team はチーム
    const sessionOwner = { s_me: null, s_team: TEAM };
    const belongings = {
      bot: async (id) => bots.find((b) => b.id === id) ?? null,
      bots: async () => bots,
      channel: async (id) => { const ws = await channels.workspaceOf(id); return ws === undefined ? null : { workspaceId: ws }; },
    };
    const narrow = createOpsNarrow({ locale: 'ja', belongings,
      workspaceOfActor: async (actor) => sessionOwner[actor.sessionId] ?? null,
      access: async (ws) => (id) => Object.hasOwn(sessionOwner, id) && sessionOwner[id] === ws,
      // #944 で組織での作成にメンバー確認が要るようになったため、チームの AI の作成だけメンバーとして扱う
      canManageBots: async (actor, workspaceId, creating) => creating && workspaceId === TEAM && actor.sessionId === 's_team',
      sessionsFor: () => ({ list: () => [], get: async () => null }), appFor: () => ({}) });

    // ---- ToDo・記憶・brain の中身（チームの bot の分と個人の bot の分）
    const todos = createTodos({ dataDir: path.join(tmp, 'todos') });
    const by = { kind: 'user' };
    todos.add({ kind: 'bot', id: 'b_team' }, { entries: [{ text: 'TEAM-TODO' }], by });
    todos.add({ kind: 'bot', id: 'b_me' }, { entries: [{ text: 'MY-TODO' }], by });
    const entries = [
      { id: 'm_team', layer: 'b_team', text: 'team note', sources: [], at: 1, updatedAt: 1, by: { kind: 'human' } },
      { id: 'm_me', layer: 'b_me', text: 'my note', sources: [], at: 1, updatedAt: 1, by: { kind: 'human' } },
    ];
    // 実物（core/memory/index.mjs）と同じく、layers が空の配列は「絞らない」と読む
    const memory = {
      list: async ({ layer }) => entries.filter((e) => e.layer === layer),
      get: async ({ id }) => entries.find((e) => e.id === id) ?? null,
      search: async ({ query, layer, layers }) => entries.filter((e) => e.text.includes(query)
        && (layer ? e.layer === layer : !layers?.length || layers.includes(e.layer))),
      write: async () => { writes.memory++; return entries[0]; },
    };
    const brain = {
      list: () => [], loops: () => [], count: () => 0, state: () => ({ paused: false }),
      applyLoops: () => { writes.brain++; return { applied: [] }; },
    };
    const deps = {
      locale: 'ja', channels, bots: botsDep, todos, memory, brain, pulse: { status: async () => ({}) },
      botOfSession: async () => null, modeOf: async () => ({ scope: 'workspace', autonomy: 'ask' }), audit: () => {},
      sessions: { get: async () => null, list: () => [] }, narrow,
    };
    const run = (principal, id, args, over = {}) => registry.invoke(principal, id, args, { ...deps, ...over });
    const asMe = (id, args) => run(agent('s_me'), id, args);
    const asTeam = (id, args) => run(agent('s_team'), id, args);

    // チャンネル: 個人の部屋と、チームの部屋（チームの AI が作る）
    const meRoom = await asMe('channels.create', { name: 'me-room', members: ['b_me'] });
    const teamRoom = await asTeam('channels.create', { name: 'team-room', members: ['b_team'] });
    t.ok('チャンネルの所は作った会話のワークスペース（個人の AI は欄なし・チームの AI は ws-team）', meRoom.ok && teamRoom.ok
      && await channels.workspaceOf(meRoom.result.id) === null && await channels.workspaceOf(teamRoom.result.id) === TEAM, JSON.stringify([meRoom, teamRoom]));
    const mePost = await asMe('channels.post', { channelId: meRoom.result.id, text: 'ME-POST' });
    const teamPost = await asTeam('channels.post', { channelId: teamRoom.result.id, text: 'TEAM-POST' });
    t.ok('それぞれの AI は自分の所の部屋に書ける', mePost.ok && teamPost.ok, JSON.stringify([mePost, teamPost]));
    t.ok('個人の AI は、チームの bot をメンバーにして部屋を作れない（無い bot と同じ断り）', !(await asMe('channels.create', { name: 'sneaky', members: ['b_team'] })).ok);

    const same = async (outside, args, id, ask = asMe) => {
      const a = await ask(id, args(outside));
      const b = await ask(id, args('c_none_such'));
      return !a.ok && a.code === b.code && a.error.replace(outside, 'X') === b.error.replace('c_none_such', 'X');
    };

    // ---- channels.list / get / read / threads / search
    const list = await asMe('channels.list', {});
    const listText = JSON.stringify(list);
    t.ok('channels.list: 個人の AI はチームの部屋・チームの bot の DM を一覧に見ない（自分の部屋・自分の bot の DM は見る）',
      list.ok && !listText.includes(teamRoom.result.id) && !listText.includes(dm.id) && listText.includes(meRoom.result.id) && listText.includes(meDm.id), listText);
    const teamList = JSON.stringify(await asTeam('channels.list', {}));
    t.ok('channels.list: チームの AI は、チームの部屋とチームの bot の DM だけ', teamList.includes(teamRoom.result.id) && teamList.includes(dm.id)
      && !teamList.includes(meRoom.result.id) && !teamList.includes(meDm.id), teamList);
    t.ok('channels.get: ほかの所のチャンネル（部屋・DM）は、無いチャンネルと同じ CHANNEL_NOT_FOUND',
      await same(teamRoom.result.id, (c) => ({ channelId: c }), 'channels.get') && await same(dm.id, (c) => ({ channelId: c }), 'channels.get'));
    t.ok('channels.get: 同じ所は読める', (await asTeam('channels.get', { channelId: teamRoom.result.id })).ok && (await asMe('channels.get', { channelId: meRoom.result.id })).ok);
    const readOutside = await asMe('channels.read', { channelId: teamRoom.result.id });
    t.ok('channels.read: ほかの所のチャンネルは読めない（投稿の本文は返らない・無いチャンネルと同じ断り）',
      await same(teamRoom.result.id, (c) => ({ channelId: c }), 'channels.read') && !JSON.stringify(readOutside).includes('TEAM-POST'));
    t.ok('channels.read: 同じ所の投稿は読める', JSON.stringify(await asTeam('channels.read', { channelId: teamRoom.result.id })).includes('TEAM-POST'));
    t.ok('channels.threads: channelId にほかの所のチャンネルを渡すと断る', await same(teamRoom.result.id, (c) => ({ channelId: c }), 'channels.threads'));
    const threadsText = JSON.stringify(await asMe('channels.threads', { perChannel: 50 }));
    t.ok('channels.threads: チャンネルを指定しない一覧は、個人の所のチャンネルのスレッドだけ', !threadsText.includes(teamRoom.result.id) && threadsText.includes(meRoom.result.id), threadsText);
    const searchText = JSON.stringify(await asMe('channels.search', { query: 'POST' }));
    t.ok('channels.search: 検索の結果にほかの所の投稿が混ざらない・channelId を渡すと断る',
      searchText.includes('ME-POST') && !searchText.includes('TEAM-POST') && await same(teamRoom.result.id, (c) => ({ channelId: c, query: 'POST' }), 'channels.search'));

    // ---- 書き込み: 部屋・DM への投稿、宛先（to）、メンバーの書き換え
    const before = JSON.stringify(await asTeam('channels.read', { channelId: teamRoom.result.id }));
    const crossPost = await asMe('channels.post', { channelId: teamRoom.result.id, text: 'INTRUDER' });
    const crossDm = await asMe('channels.post', { channelId: dm.id, text: 'INTRUDER-DM' });
    const crossTo = await asMe('channels.post', { channelId: meRoom.result.id, text: 'INTRUDER-TO', to: 'b_team' });
    const after = JSON.stringify(await asTeam('channels.read', { channelId: teamRoom.result.id }));
    t.ok('channels.post: 個人の AI はチームの部屋・チームの bot の DM に書けない・宛先（to）にチームの bot を指せない（書き込みは増えない）',
      !crossPost.ok && !crossDm.ok && !crossTo.ok && before === after && !after.includes('INTRUDER')
      && !JSON.stringify(await asTeam('channels.read', { channelId: dm.id })).includes('INTRUDER-DM'), JSON.stringify([crossPost, crossDm, crossTo]));
    t.ok('channels.update: ほかの所のチャンネルは書き換えられない', !(await asMe('channels.update', { channelId: teamRoom.result.id, purpose: 'HACK' })).ok
      && (await channels.get({ channelId: teamRoom.result.id })).purpose !== 'HACK');
    const mention = await asMe('channels.post', { channelId: meRoom.result.id, text: '@Team 聞こえますか' });
    t.ok('メンション: 個人の部屋の「@Team」はチームの bot に解けない（宛先に入らない）', mention.ok && !JSON.stringify(mention.result.mentions ?? []).includes('b_team'), JSON.stringify(mention));

    // ---- bots.get / bots.list / bots.update（人格と指示）
    const botGet = await asMe('bots.get', { botId: 'b_team' });
    t.ok('bots.get: 個人の AI はチームの bot の人格を読めない（無い bot と同じ BOT_NOT_FOUND）',
      !botGet.ok && botGet.code === 'BOT_NOT_FOUND' && !JSON.stringify(botGet).includes('TEAM-PERSONA')
      && botGet.error.replace('b_team', 'X') === (await asMe('bots.get', { botId: 'b_none' })).error.replace('b_none', 'X'), JSON.stringify(botGet));
    t.ok('bots.get: 自分の所の bot・組み込みの bot は読める', (await asMe('bots.get', { botId: 'b_me' })).ok && (await asMe('bots.get', { botId: 'b_agent' })).ok
      && (await asTeam('bots.get', { botId: 'b_team' })).result?.persona === 'TEAM-PERSONA' && (await asTeam('bots.get', { botId: 'b_me' })).code === 'BOT_NOT_FOUND');
    const botList = JSON.stringify(await asMe('bots.list', {}));
    t.ok('bots.list: 個人の AI はチームの bot を並べない（組み込みの bot は並ぶ）', !botList.includes('b_team') && botList.includes('b_me') && botList.includes('b_agent'), botList);
    const personaWrite = await asMe('bots.update', { botId: 'b_team', persona: 'HIJACK' });
    t.ok('bots.update: 個人の AI はチームの bot の人格を書き換えられない（書き込みは走らない）', !personaWrite.ok && personaWrite.code === 'BOT_NOT_FOUND' && writes.bots === 0, JSON.stringify(personaWrite));

    // ---- todos（botId）
    const todoOut = await asMe('todos.list', { botId: 'b_team' });
    t.ok('todos.list: 個人の AI はチームの bot の ToDo を読めない（無い bot と同じ BOT_NOT_FOUND）',
      !todoOut.ok && todoOut.code === 'BOT_NOT_FOUND' && !JSON.stringify(todoOut).includes('TEAM-TODO'), JSON.stringify(todoOut));
    const todoAdd = await asMe('todos.add', { botId: 'b_team', items: [{ text: 'INTRUDER-TODO' }] });
    t.ok('todos.add: 個人の AI はチームの bot の ToDo に書けない（保管は変わらない）', !todoAdd.ok && todoAdd.code === 'BOT_NOT_FOUND'
      && todos.list({ kind: 'bot', id: 'b_team' }).items.length === 1, JSON.stringify(todoAdd));
    t.ok('todos.list: 同じ所の bot の ToDo は読める', JSON.stringify(await asMe('todos.list', { botId: 'b_me' })).includes('MY-TODO')
      && JSON.stringify(await asTeam('todos.list', { botId: 'b_team' })).includes('TEAM-TODO'));

    // ---- memory.list / memory.search（bot の層）
    const memList = await asMe('memory.list', { layer: 'b_team' });
    t.ok('memory.list: 個人の AI はチームの bot の層を読めない（記憶の本文は返らない）', !memList.ok && memList.code === 'BOT_NOT_FOUND' && !JSON.stringify(memList).includes('team note'), JSON.stringify(memList));
    t.ok('memory.list: 自分の所の層は読める', JSON.stringify(await asMe('memory.list', { layer: 'b_me' })).includes('my note'));
    const memSearch = JSON.stringify(await asMe('memory.search', { query: 'note' }));
    t.ok('memory.search: 層を渡さない検索は、主体の所の bot の層だけ（個人の AI はチームの層が混ざらない・逆も）',
      memSearch.includes('my note') && !memSearch.includes('team note')
      && JSON.stringify(await asTeam('memory.search', { query: 'note' })).includes('team note')
      && !JSON.stringify(await asTeam('memory.search', { query: 'note' })).includes('my note'), memSearch);
    t.ok('memory.search: 層を渡して、ほかの所の層を指すと断る', (await asMe('memory.search', { query: 'note', layer: 'b_team' })).code === 'BOT_NOT_FOUND');
    const writeOut = await asMe('memory.write', { layer: 'b_team', text: 'INTRUDER-NOTE', why: 'x', sources: [] });
    t.ok('memory.write: 個人の AI はチームの bot の層に書けない（書き込みは走らない）', !writeOut.ok && writes.memory === 0, JSON.stringify(writeOut));
    // 承認の口がある呼び出し: 承認カードが出たあと、人が許可した体で proceed を呼ぶ（許可しても、ほかの所の記憶は無い記憶と同じ）
    const proceeded = async (out) => out.result?.code === 'PENDING_APPROVAL' ? await lastProceed() : out;
    let lastProceed = async () => null;
    const withApproval = { approve: async (req) => { lastProceed = req.proceed; return { pending: true, requestId: 'r1' }; } };
    const forgetOut = await proceeded(await run(agent('s_me'), 'memory.forget', { id: 'm_team' }, withApproval));
    const editOut = await proceeded(await run(agent('s_me'), 'memory.edit', { id: 'm_team', text: 'HACK', why: 'x' }, withApproval));
    t.ok('memory.edit / forget: ほかの所の層の記憶 id を名指しても無い記憶と同じ（MEMORY_NOT_FOUND）',
      forgetOut.code === 'MEMORY_NOT_FOUND' && editOut.code === 'MEMORY_NOT_FOUND', JSON.stringify([forgetOut, editOut]));
    // 空の絞り込み（見える bot が居ない）は「絞らない」でなく、空で返す
    const loneDeps = { ...deps, narrow: createOpsNarrow({ locale: 'ja', belongings: { ...belongings, bots: async () => [] },
      workspaceOfActor: async () => null, access: async () => () => false, sessionsFor: () => ({ list: () => [] }), appFor: () => ({}) }) };
    t.ok('memory.search: 見える bot が居ないときは空（層を絞らない扱いにして全部を返さない）',
      JSON.stringify((await run(agent('s_me'), 'memory.search', { query: 'note' }, loneDeps)).result) === '[]');

    // ---- brain（botId）
    const view = await asMe('brain.view', { botId: 'b_team' });
    t.ok('brain.view: 個人の AI はチームの bot の頭の中（brain）を読めない（無い bot と同じ BOT_NOT_FOUND）', !view.ok && view.code === 'BOT_NOT_FOUND', JSON.stringify(view));
    const loop = await asMe('brain.loopAdd', { botId: 'b_team', text: 'INTRUDER-LOOP' });
    t.ok('brain.loopAdd: 個人の AI はチームの bot の気がかりを足せない（書き込みは走らない）', !loop.ok && loop.code === 'BOT_NOT_FOUND' && writes.brain === 0, JSON.stringify(loop));
    t.ok('brain.view: 同じ所の bot は読める', (await asTeam('brain.view', { botId: 'b_team' })).ok);

    // ---- bots.update の pulse.channelId（心拍の投稿先）: ほかの所のチャンネルを指せない
    const pulseOut = await asMe('bots.update', { botId: 'b_me', pulse: { channelId: teamRoom.result.id } });
    // 無いチャンネルは、bots.update では承認の前提（guarded）に進むので、文の比べ先は channels.get の「無いチャンネル」
    const pulseNone = await asMe('channels.get', { channelId: 'c_none_such' });
    t.ok('bots.update: pulse.channelId にほかの所のチャンネルを渡すと CHANNEL_NOT_FOUND（書き込みは走らない）',
      !pulseOut.ok && pulseOut.code === 'CHANNEL_NOT_FOUND' && writes.bots === 0, JSON.stringify([pulseOut, writes]));
    t.ok('bots.update: ほかの所のチャンネルの断りは、無いチャンネルと同じ文', pulseOut.error?.replace(teamRoom.result.id, 'X') === pulseNone.error?.replace('c_none_such', 'X'), JSON.stringify(pulseNone));
    const pulseOwn = await asMe('bots.update', { botId: 'b_me', pulse: { channelId: meRoom.result.id } });
    t.ok('bots.update: 同じ所のチャンネルは pulse.channelId に渡せる（断らない）', pulseOwn.code !== 'CHANNEL_NOT_FOUND' && pulseOwn.code !== 'BOT_NOT_FOUND', JSON.stringify(pulseOwn));

    // ---- routines（持ち主は動かす bot。plain の bot なら投稿先のチャンネル）
    const routineRow = (id, botId, channelId, trigger = { kind: 'daily', at: '09:00' }) => ({
      id, name: `name-${id}`, botId, channelId, prompt: 'p', trigger, mode: 'default', approvalTimeoutMin: 30, paused: false,
      createdBy: { kind: 'human' }, createdAt: 1, nextAt: null,
    });
    const meCh = meRoom.result.id, teamCh = teamRoom.result.id;
    const routineRows = [
      routineRow('r_me', 'b_me', meCh), routineRow('r_team', 'b_team', teamCh),
      routineRow('r_plain_me', 'b_agent', meCh), routineRow('r_plain_team', 'b_agent', teamCh),
      routineRow('r_cross', 'b_me', teamCh),   // 個人の bot のルーティンが、チームの部屋へ投稿する（持ち主は bot）
    ];
    const rw = { create: 0, update: 0, pause: 0, resume: 0, run: 0, remove: 0 };
    const needRoutine = (id) => { const r = routineRows.find((x) => x.id === id); if (!r) throw new RoutineError('ROUTINE_NOT_FOUND', { id }); return r; };
    const routinesDep = {
      list: async () => routineRows,
      get: async ({ routineId }) => routineRows.find((r) => r.id === routineId) ?? null,
      planCreate: async () => ({ loosens: false, label: 'default' }),
      planUpdate: async ({ routineId }) => ({ routine: needRoutine(routineId), next: {}, loosens: false, reasons: [], rows: [{ path: 'name', before: 'a', after: 'b' }] }),
      create: async (input) => { rw.create++; return routineRow('r_new', input.botId, input.channelId, input.trigger); },
      update: async ({ routineId }) => { const r = needRoutine(routineId); rw.update++; return r; },
      pause: async ({ routineId }) => { const r = needRoutine(routineId); rw.pause++; return r; },
      resume: async ({ routineId }) => { const r = needRoutine(routineId); rw.resume++; return r; },
      run: async ({ routineId }) => { needRoutine(routineId); rw.run++; return { state: 'started' }; },
      remove: async ({ routineId }) => { needRoutine(routineId); rw.remove++; },
      workspaceOf: (r) => routineWorkspaceId(r, { bot: (id) => botsDep.get({ botId: id }), channelWorkspace: (id) => channels.workspaceOf(id) }),
    };
    belongings.routine = async (id) => routinesDep.get({ routineId: id });
    belongings.routineWorkspace = (r) => routinesDep.workspaceOf(r);
    let asked = 0;
    const approving = { routines: routinesDep, approve: async (req) => { asked++; lastProceed = req.proceed; return { pending: true, requestId: 'r1' }; } };
    const rrun = (principal, id, args, over = {}) => run(principal, id, args, { routines: routinesDep, ...over });
    const rMe = (id, args) => rrun(agent('s_me'), id, args);
    const rTeam = (id, args) => rrun(agent('s_team'), id, args);
    const sameRoutine = async (outside, args, id, ask = rMe) => {
      const a = await ask(id, args(outside));
      const b = await ask(id, args('r_none_such'));
      return !a.ok && a.code === 'ROUTINE_NOT_FOUND' && a.code === b.code && a.error.replace(outside, 'X') === b.error.replace('r_none_such', 'X');
    };

    t.ok('ルーティンの持ち主: 個人の bot は個人・チームの bot はチーム・plain は投稿先のチャンネルの持ち主・bot が先（個人の bot がチームの部屋へ投稿しても個人）',
      await routinesDep.workspaceOf(routineRows[0]) === null && await routinesDep.workspaceOf(routineRows[1]) === TEAM
      && await routinesDep.workspaceOf(routineRows[2]) === null && await routinesDep.workspaceOf(routineRows[3]) === TEAM && await routinesDep.workspaceOf(routineRows[4]) === null);
    t.ok('ルーティンの持ち主: bot もチャンネルも引けない（消えた）ものは個人', await routineWorkspaceId({ botId: 'b_gone', channelId: 'c_gone' }, { bot: async () => null, channelWorkspace: async () => undefined }) === null);
    let channelReads = 0;
    const countedChannelWorkspace = async () => { channelReads += 1; return TEAM; };
    t.ok('ルーティンの持ち主: 通常 bot では部屋を引かず、plain では部屋を 1 回引く',
      await routineWorkspaceId({ botId: 'b_team', channelId: teamCh }, { bot: async () => bots[1], channelWorkspace: countedChannelWorkspace }) === TEAM && channelReads === 0
      && await routineWorkspaceId({ botId: 'b_agent', channelId: teamCh }, { bot: async () => bots[2], channelWorkspace: countedChannelWorkspace }) === TEAM && channelReads === 1);
    t.ok('ルーティンの bot が見つからないときは投稿先の所属を使う',
      await routineWorkspaceId({ botId: 'b_gone', channelId: teamCh }, { bot: async () => null, channelWorkspace: countedChannelWorkspace }) === TEAM);
    channelReads = 0;
    t.ok('「bot なし」で投稿先の指定がなければチャンネルを取得せず個人に属する',
      await routineWorkspaceId({ botId: 'b_agent' }, { bot: async () => bots[2], channelWorkspace: countedChannelWorkspace }) === null && channelReads === 0);

    // 一覧
    const rList = (await rMe('routines.list', {})).result.routines.map((r) => r.id).sort().join();
    const rListTeam = (await rTeam('routines.list', {})).result.routines.map((r) => r.id).sort().join();
    t.ok('routines.list: 個人の AI は個人の bot のルーティン・個人の部屋の plain のルーティンだけ（チームのものを並べない）', rList === 'r_cross,r_me,r_plain_me', rList);
    t.ok('routines.list: チームの AI はチームの bot のルーティン・チームの部屋の plain のルーティンだけ', rListTeam === 'r_plain_team,r_team', rListTeam);
    // 書き込み（update・pause は write。resume・run・delete は guarded）: ほかの所の id は、無い id と同じ断りで、確認の前に断る
    const outsideId = 'r_team';
    t.ok('routines.get: ほかの所のルーティンは、無いルーティンと同じ ROUTINE_NOT_FOUND', await sameRoutine(outsideId, (id) => ({ routineId: id }), 'routines.get'));
    t.ok('routines.update: ほかの所のルーティンは書き換えられない（無い id と同じ断り・書き込みは走らない）',
      await sameRoutine(outsideId, (id) => ({ routineId: id, name: 'HACK' }), 'routines.update') && rw.update === 0);
    t.ok('routines.pause: ほかの所のルーティンは止められない（書き込みは走らない）', await sameRoutine(outsideId, (id) => ({ routineId: id }), 'routines.pause') && rw.pause === 0);
    const guardedOut = [];
    for (const id of ['routines.resume', 'routines.run', 'routines.delete']) guardedOut.push(await rrun(agent('s_me'), id, { routineId: outsideId }, approving));
    t.ok('routines.resume・run・delete: ほかの所のルーティンは、承認カードを出す前に ROUTINE_NOT_FOUND で断る（承認の口は呼ばれず、書き込みは走らない）',
      guardedOut.every((o) => !o.ok && o.code === 'ROUTINE_NOT_FOUND') && asked === 0 && rw.resume === 0 && rw.run === 0 && rw.remove === 0, JSON.stringify(guardedOut));
    const delNone = await rrun(agent('s_me'), 'routines.delete', { routineId: 'r_none_such' }, approving);
    t.ok('routines.delete: 無い id もほかの所の id と同じ ROUTINE_NOT_FOUND で断る（承認カードを出さず、書き込みは走らない）',
      !delNone.ok && delNone.code === 'ROUTINE_NOT_FOUND' && asked === 0 && rw.remove === 0
      && delNone.error.replace('r_none_such', 'X') === guardedOut[2].error.replace(outsideId, 'X'), JSON.stringify(delNone));
    t.ok('チームの AI からも、個人のルーティン（bot が個人なら、チームの部屋に投稿するものも）は同じに断る',
      await sameRoutine('r_me', (id) => ({ routineId: id }), 'routines.get', rTeam) && await sameRoutine('r_cross', (id) => ({ routineId: id }), 'routines.get', rTeam)
      && await sameRoutine('r_plain_me', (id) => ({ routineId: id, name: 'HACK' }), 'routines.update', rTeam) && rw.update === 0);
    // create・update の入力: 見張る会話（trigger.scope.sessionIds）・bot・チャンネル
    const watchTeam = { kind: 'event', on: 'failed', scope: { sessionIds: ['s_team'] } };
    const createWatch = await rrun(agent('s_me'), 'routines.create', { name: 'n', botId: 'b_me', channelId: meCh, prompt: 'p', trigger: watchTeam }, approving);
    const updateWatch = await rrun(agent('s_me'), 'routines.update', { routineId: 'r_me', trigger: watchTeam }, approving);
    t.ok('routines.create・update: trigger.scope.sessionIds にほかの所の会話を入れると SESSION_NOT_FOUND（無い会話と同じ断り・書き込みは走らない）',
      !createWatch.ok && createWatch.code === 'SESSION_NOT_FOUND' && !updateWatch.ok && updateWatch.code === 'SESSION_NOT_FOUND' && rw.create === 0 && rw.update === 0
      && createWatch.error.replace('s_team', 'X') === (await rMe('routines.create', { name: 'n', botId: 'b_me', channelId: meCh, prompt: 'p', trigger: { ...watchTeam, scope: { sessionIds: ['s_none_such'] } } })).error.replace('s_none_such', 'X'), JSON.stringify([createWatch, updateWatch]));
    // 実物の access（conversationWorkspaceAccess）は、知らない会話の id を「個人」に数える。上の偽の access（知らない id は false）はこの穴を隠していたので、
    // 実物と同じ決め方の access（知らない id は個人だけ通す）と、会話が在るかの引き当て（sessionExists）で試す
    const serverNarrow = createOpsNarrow({ locale: 'ja', belongings,
      workspaceOfActor: async (actor) => sessionOwner[actor.sessionId] ?? null,
      access: async (ws) => (id) => (Object.hasOwn(sessionOwner, id) ? sessionOwner[id] === ws : ws === null),
      sessionExists: async (id) => Object.hasOwn(sessionOwner, id),
      sessionsFor: () => ({ list: () => [], get: async () => null }), appFor: () => ({}) });
    const sMe = (id, args) => rrun(agent('s_me'), id, args, { ...approving, narrow: serverNarrow });
    const sTeam = (id, args) => rrun(agent('s_team'), id, args, { ...approving, narrow: serverNarrow });
    const watching = (ids) => ({ kind: 'event', on: 'failed', scope: { sessionIds: ids } });
    const mkWatch = (ids, botId = 'b_me', channelId = meCh) => ({ name: 'n', botId, channelId, prompt: 'p', trigger: watching(ids) });
    const [rwCreate, rwUpdate] = [rw.create, rw.update];
    const askedBefore = asked;
    const noneMe = await sMe('routines.create', mkWatch(['s_none_such']));
    const noneMeUpdate = await sMe('routines.update', { routineId: 'r_me', trigger: watching(['s_none_such']) });
    const outsideMe = await sMe('routines.create', mkWatch(['s_team']));
    const noneTeam = await sTeam('routines.create', mkWatch(['s_none_such'], 'b_team', teamCh));
    const mixed = await sMe('routines.create', mkWatch(['s_me', 's_none_such']));
    t.ok('routines.create・update（個人の AI）: trigger.scope.sessionIds に無い会話を入れると SESSION_NOT_FOUND（承認カードも出さず・書き込みも走らない）',
      !noneMe.ok && noneMe.code === 'SESSION_NOT_FOUND' && !noneMeUpdate.ok && noneMeUpdate.code === 'SESSION_NOT_FOUND' && !mixed.ok && mixed.code === 'SESSION_NOT_FOUND'
      && rw.create === rwCreate && rw.update === rwUpdate && asked === askedBefore, JSON.stringify([noneMe, noneMeUpdate, mixed]));
    t.ok('routines.create（個人の AI）: 無い会話の断りは、ほかの所の会話の断りと同じ文（在るか無いかが外から分からない）。チームの AI の無い会話も同じ',
      !outsideMe.ok && outsideMe.code === noneMe.code && outsideMe.error.replace('s_team', 'X') === noneMe.error.replace('s_none_such', 'X')
      && !noneTeam.ok && noneTeam.code === 'SESSION_NOT_FOUND' && noneTeam.error.replace('s_none_such', 'X') === noneMe.error.replace('s_none_such', 'X'), JSON.stringify([outsideMe, noneMe, noneTeam]));
    const ownWatch = await sMe('routines.create', mkWatch(['s_me']));
    const teamOwnWatch = await sTeam('routines.create', mkWatch(['s_team'], 'b_team', teamCh));
    t.ok('routines.create: 在る自分の所の会話を見張るのは断らない（承認カードまで進む。個人・チームどちらの AI も）',
      [ownWatch, teamOwnWatch].every((o) => o.ok && o.result?.code === 'PENDING_APPROVAL') && asked === askedBefore + 2, JSON.stringify([ownWatch, teamOwnWatch]));
    const crossBot = await rrun(agent('s_me'), 'routines.create', { name: 'n', botId: 'b_team', channelId: meCh, prompt: 'p', trigger: { kind: 'daily', at: '09:00' } }, approving);
    const crossChannel = await rrun(agent('s_me'), 'routines.create', { name: 'n', botId: 'b_me', channelId: teamCh, prompt: 'p', trigger: { kind: 'daily', at: '09:00' } }, approving);
    t.ok('routines.create: ほかの所の bot・チャンネルを指すと BOT_NOT_FOUND・CHANNEL_NOT_FOUND（書き込みは走らない）',
      crossBot.code === 'BOT_NOT_FOUND' && crossChannel.code === 'CHANNEL_NOT_FOUND' && rw.create === 0, JSON.stringify([crossBot, crossChannel]));
    // 断りすぎない: 個人の AI は個人・plain、チームの AI はチーム・plain を、いつもどおり使える
    t.ok('個人の AI: 自分のルーティン（個人の bot・個人の部屋の plain）を get・update・pause できる',
      (await rMe('routines.get', { routineId: 'r_me' })).ok && (await rMe('routines.get', { routineId: 'r_plain_me' })).ok && (await rMe('routines.get', { routineId: 'r_cross' })).ok
      && (await rMe('routines.update', { routineId: 'r_me', name: 'ok' })).ok && (await rMe('routines.update', { routineId: 'r_plain_me', name: 'ok' })).ok
      && (await rMe('routines.pause', { routineId: 'r_me' })).ok && rw.update === 2 && rw.pause === 1);
    t.ok('チームの AI: チームの bot・チームの部屋の plain のルーティンを get・update・pause できる',
      (await rTeam('routines.get', { routineId: 'r_team' })).ok && (await rTeam('routines.get', { routineId: 'r_plain_team' })).ok
      && (await rTeam('routines.update', { routineId: 'r_team', name: 'ok' })).ok && (await rTeam('routines.pause', { routineId: 'r_plain_team' })).ok && rw.update === 3 && rw.pause === 2);
    const own = [
      await proceeded(await rrun(agent('s_me'), 'routines.delete', { routineId: 'r_me' }, approving)),
      await proceeded(await rrun(agent('s_team'), 'routines.run', { routineId: 'r_team' }, approving)),
      await proceeded(await rrun(agent('s_me'), 'routines.create', { name: 'n', botId: 'b_agent', channelId: meCh, prompt: 'p', trigger: { kind: 'event', on: 'failed', scope: 'all' } }, approving)),
    ];
    t.ok('自分の所の delete・run・create（承認のあと）は走る。plain の bot・scope: all の作成も断らない', own.every((o) => o?.ok) && rw.remove === 1 && rw.run === 1 && rw.create === 1, JSON.stringify(own));

    // イベントのトリガ（scope: 'all'）: ほかの所の会話の完了・失敗に反応しない
    const eventRoutines = [
      routineRow('e_me', 'b_me', meCh, { kind: 'event', on: 'failed', scope: 'all' }),
      routineRow('e_team', 'b_team', teamCh, { kind: 'event', on: 'failed', scope: 'all' }),
      routineRow('e_plain_team', 'b_agent', teamCh, { kind: 'event', on: 'failed', scope: 'all' }),
      routineRow('e_me_watch_team', 'b_me', meCh, { kind: 'event', on: 'failed', scope: { sessionIds: ['s_team'] } }),
    ];
    const owners = new Map();
    for (const r of eventRoutines) owners.set(r.id, await routinesDep.workspaceOf(r));
    const hit = (sessionWorkspace) => matchingRoutines(eventRoutines, { on: 'failed', sessionId: 's_team', sessionWorkspace, routineWorkspace: (r) => owners.get(r.id) }).map((r) => r.id).join();
    t.ok('イベント（scope: all）: チームの会話の失敗はチームのルーティンだけが拾い、個人のルーティンは動かない', hit(TEAM) === 'e_team,e_plain_team', hit(TEAM));
    t.ok('イベント（scope: all）: 個人の会話の失敗は個人のルーティンだけ（チームのルーティンは動かない）',
      matchingRoutines(eventRoutines, { on: 'failed', sessionId: 's_me', sessionWorkspace: null, routineWorkspace: (r) => owners.get(r.id) }).map((r) => r.id).join() === 'e_me');
    t.ok('イベント（sessionIds）: 個人のルーティンがチームの会話を名指していても、その会話（チームの所）の失敗では動かない', !hit(TEAM).includes('e_me_watch_team'));
    t.ok('イベント: ワークスペースを渡さない呼び出し（今までの形）は、今までどおり scope だけで選ぶ',
      matchingRoutines(eventRoutines, { on: 'failed', sessionId: 's_team' }).map((r) => r.id).join() === 'e_me,e_team,e_plain_team,e_me_watch_team');

    // ---- notifications（受信箱）: 行の target.channelId はチャンネルの持ち主・target.sessionId は会話の持ち主・どちらも無い行は host の行でどこでも見える
    const inbox = createNotifications({ dataDir: path.join(tmp, 'notifications') });
    const nAdd = (kind, dedupeKey, over = {}) => inbox.add({ kind, dedupeKey, ...over }).id;
    const nMeSession = nAdd('done', 'done:s_me:1', { sessionId: 's_me' });
    const nTeamSession = nAdd('done', 'done:s_team:1', { sessionId: 's_team' });
    const nMeChannel = nAdd('mention', 'mention:p1', { channelId: meCh });
    const nTeamChannel = nAdd('mention', 'mention:p2', { channelId: teamCh });
    const nTeamWait = nAdd('wait', 'wait:a1', { sessionId: 's_team', data: { ask: 'approval' } });
    const nTeamDm = nAdd('failed', 'failed:dm:1', { channelId: dm.id, sessionId: 's_me' });   // チームの bot の DM（会話が個人でも、チャンネルの持ち主に従う）
    const nHost = inbox.standing('sync', { version: 1, data: { ask: 'syncApproval' } }).id;      // どのチャンネル・会話も指さない host の待ち
    const idsOf = (out) => out.result.items.map((i) => i.id).sort().join();
    const ids = (...list) => list.sort().join();
    const nMe = (id, args = {}) => rrun(agent('s_me'), id, args, { notifications: inbox });
    const nTeam = (id, args = {}) => rrun(agent('s_team'), id, args, { notifications: inbox });
    t.ok('notifications.list: 個人の AI は個人の会話・個人のチャンネルの通知と host の通知だけ（チームの会話・チャンネル・チームの bot の DM の通知は並ばない）',
      idsOf(await nMe('notifications.list')) === ids(nMeSession, nMeChannel, nHost), idsOf(await nMe('notifications.list')));
    t.ok('notifications.list: チームの AI はチームの通知（チャンネルを指す行はチャンネルの持ち主に従う）だけ。host の通知（端末の承認待ち・同期）は見えない',
      idsOf(await nTeam('notifications.list')) === ids(nTeamSession, nTeamChannel, nTeamWait, nTeamDm), idsOf(await nTeam('notifications.list')));
    const meCount = (await nMe('notifications.count')).result;
    const teamCount = (await nTeam('notifications.count')).result;
    t.ok('notifications.count: 件数も見える通知から数える（ほかの所の未読・あなた待ちが混ざらない。host の行はチームの AI の数に入らない）',
      meCount.unread === 3 && meCount.waiting === 1 && teamCount.unread === 4 && teamCount.waiting === 1 && (await nMe('notifications.list')).result.unread === 3, JSON.stringify([meCount, teamCount]));
    const waitOnly = idsOf(await nTeam('notifications.list', { filter: 'wait' }));
    t.ok('notifications.list: 種類の絞り込み（wait）も同じ範囲の中だけ', waitOnly === ids(nTeamWait) && idsOf(await nMe('notifications.list', { filter: 'wait' })) === nHost);
    const paged = [];
    let cursor;
    for (let i = 0; i < 6; i++) {
      const page = (await nMe('notifications.list', { limit: 1, ...(cursor ? { before: cursor } : {}) })).result;
      paged.push(...page.items.map((x) => x.id));
      if (!page.hasMore) break;
      cursor = page.items[0].seq;
    }
    t.ok('notifications.list: 頁をめくっても（limit 1・before）見える通知を 1 件ずつ過不足なく返し、見えない行で頁が欠けない', paged.sort().join() === ids(nMeSession, nMeChannel, nHost), paged.join());
    // 画面（所を固定）: 選んでいる所の通知だけ
    const accessOf = async (ws) => (id) => Object.hasOwn(sessionOwner, id) && sessionOwner[id] === ws;
    const screenOf = (ws) => ({ ...deps, notifications: inbox, narrow: createFixedScopeNarrow({ workspaceId: ws, belongings, locale: 'ja', delegation: undefined, access: accessOf }), actorWorkspaceId: ws });
    const teamScreen = screenOf(TEAM), meScreen = screenOf(null);
    t.ok('画面（チームを選んでいる）: notifications.list・count はチームの通知と host の通知だけ',
      idsOf(await run(HUMAN, 'notifications.list', {}, teamScreen)) === ids(nTeamSession, nTeamChannel, nTeamWait, nTeamDm, nHost)
      && (await run(HUMAN, 'notifications.count', {}, teamScreen)).result.unread === 5);
    t.ok('画面（個人を選んでいる）: notifications.list・count は個人の通知と host の通知だけ',
      idsOf(await run(HUMAN, 'notifications.list', {}, meScreen)) === ids(nMeSession, nMeChannel, nHost) && (await run(HUMAN, 'notifications.count', {}, meScreen)).result.waiting === 1);
    const screenRoutines = async (ws, over = {}) => (await run(HUMAN, 'routines.list', {}, { ...screenOf(ws), routines: routinesDep, ...over })).result.routines.map((r) => r.id).sort().join();
    t.ok('画面: routines.list は選んでいる所のルーティンだけ（チーム・個人どちらでも）・名指した id は断らない',
      await screenRoutines(TEAM) === 'r_plain_team,r_team' && await screenRoutines(null) === 'r_cross,r_me,r_plain_me'
      && (await run(HUMAN, 'routines.get', { routineId: 'r_me' }, { ...teamScreen, routines: routinesDep })).ok);
    // 既読: ids でも all でも、見える通知だけ（ほかの所の通知は未読のまま）
    const unreadOf = () => new Set(inbox.list({ limit: 100 }).items.filter((i) => i.unread).map((i) => i.id));
    const markIds = await nMe('notifications.markRead', { ids: [nTeamSession, nTeamChannel, nMeSession] });
    t.ok('notifications.markRead ids: ほかの所の通知の id を渡しても既読にならない（見える通知の分だけ changed）',
      markIds.ok && markIds.result.changed === 1 && unreadOf().has(nTeamSession) && unreadOf().has(nTeamChannel) && !unreadOf().has(nMeSession), JSON.stringify(markIds));
    const markAll = await nMe('notifications.markRead', { all: true });
    const unreadNow = unreadOf();
    t.ok('notifications.markRead all: 個人の AI は、ほかの所（チーム）の未読を消さない・自分の所と host の通知は既読にする',
      markAll.result.changed === 2 && [nTeamSession, nTeamChannel, nTeamWait, nTeamDm].every((id) => unreadNow.has(id)) && !unreadNow.has(nMeChannel) && !unreadNow.has(nHost)
      && markAll.result.unread === 0 && (await nTeam('notifications.count')).result.unread === 4, JSON.stringify([markAll, [...unreadNow]]));
    const nMeLater = nAdd('done', 'done:s_me:2', { sessionId: 's_me' });
    const teamAll = await run(HUMAN, 'notifications.markRead', { all: true }, teamScreen);
    t.ok('画面（チームを選んでいる）の markRead all: チームの通知だけ既読にし、個人の未読は残る',
      teamAll.result.changed === 4 && unreadOf().has(nMeLater) && ![nTeamSession, nTeamChannel, nTeamWait, nTeamDm].some((id) => unreadOf().has(id)), JSON.stringify(teamAll));
    t.ok('個人の通知は、個人の画面・AI からいつもどおり既読にできる（断りすぎない）',
      (await nMe('notifications.markRead', { ids: [nMeLater] })).result.changed === 1 && !unreadOf().has(nMeLater));
    // host の行（端末の承認待ち）: チームの AI は読めず、markRead の all・ids の対象にもならない。個人の AI は読めて既読にできる
    const nDevice = nAdd('wait', 'wait:device:d1', { data: { ask: 'device', title: 'OWNER-iPhone' } });
    const unreadDevice = () => unreadOf().has(nDevice);
    const teamHostAll = await nTeam('notifications.markRead', { all: true });
    const teamHostIds = await nTeam('notifications.markRead', { ids: [nDevice] });
    t.ok('notifications.markRead: チームの AI の all・ids は host の行（端末の承認待ち）を既読にしない',
      teamHostAll.ok && teamHostIds.ok && teamHostIds.result.changed === 0 && unreadDevice(), JSON.stringify([teamHostAll, teamHostIds]));
    t.ok('notifications.list: 個人の AI には host の行が見え、既読にできる（断りすぎない）',
      idsOf(await nMe('notifications.list')).includes(nDevice) && (await nMe('notifications.markRead', { ids: [nDevice] })).result.changed === 1 && !unreadDevice());

    // ---- narrowNotifications: 1 回の呼び出しで受信箱の行を 1 度だけなめる（見えるかの判定は 1 行 1 回）。結果は、なめ方を変える前と同じ
    // 130 件（100 件ずつの頁を 2 つまたぐ）。5 件に 1 件が あなた待ち（うち 2 件は決着済み）・3 件に 1 件がメンション・残りは完了。session の番号が奇数の行は「見えない」
    const bulk = createNotifications({ dataDir: path.join(tmp, 'notifications-narrow') });
    for (let i = 0; i < 130; i++) {
      bulk.add({ kind: i % 5 === 0 ? 'wait' : i % 3 === 0 ? 'mention' : 'done', dedupeKey: `bulk:${i}`, sessionId: `s_bulk_${i}`, viewing: i % 7 === 0 });
    }
    bulk.settle('bulk:0', 'approved'); bulk.settle('bulk:10', 'denied');
    const bulkRows = () => bulk.list({ limit: 100 }).items.concat(bulk.list({ limit: 100, before: bulk.list({ limit: 100 }).items.at(-1).seq }).items);
    const bulkAll = bulkRows();
    const rowNo = (row) => Number(row.target.sessionId.split('_').at(-1));
    const evenOnly = (row) => rowNo(row) % 2 === 0;
    const visits = new Map();
    const counted = (predicate) => async (row) => { visits.set(row.id, (visits.get(row.id) ?? 0) + 1); return predicate(row); };
    const maxVisits = () => Math.max(0, ...visits.values());
    t.ok('試験の下ごしらえ: 130 件を 2 頁ぶん並べられている（頁をまたぐ試験になっている）', bulkAll.length === 130 && bulk.counts().unread > 0 && bulk.counts().waiting === 24, `${bulkAll.length} ${JSON.stringify(bulk.counts())}`);

    // 判定の回数: list・counts・markRead のどれも、行 1 つに付き判定は 1 回（今までは list が 2 回なめていた）
    const spy = narrowNotifications(bulk, counted(evenOnly));
    const nPlain = await spy.list();
    t.ok('narrowNotifications.list: 見えるかの判定は行 1 つに付き 1 回（全部の行をなめても）', visits.size === 130 && maxVisits() === 1, `${visits.size} 行・最大 ${maxVisits()} 回`);
    visits.clear(); await spy.list({ filter: 'wait', limit: 5 });
    t.ok('narrowNotifications.list: 種類を絞っても（wait・limit 5）判定は行 1 つに付き 1 回', visits.size === 130 && maxVisits() === 1, `${visits.size} 行・最大 ${maxVisits()} 回`);
    visits.clear(); await spy.list({ before: nPlain.items[3].seq, limit: 7 });
    t.ok('narrowNotifications.list: before で頁をめくっても判定は行 1 つに付き 1 回', maxVisits() === 1, `最大 ${maxVisits()} 回`);
    visits.clear(); await spy.counts();
    t.ok('narrowNotifications.counts: 判定は行 1 つに付き 1 回', visits.size === 130 && maxVisits() === 1, `${visits.size} 行・最大 ${maxVisits()} 回`);

    // 結果が変わらない: 全部見える判定なら、元の受信箱の list と同じ答え（種類の絞り込み・before・limit・件数・hasMore）
    const freshInbox = createNotifications({ dataDir: path.join(tmp, 'notifications-narrow-fresh') });
    for (let i = 0; i < 130; i++) freshInbox.add({ kind: i % 5 === 0 ? 'wait' : i % 3 === 0 ? 'mention' : 'done', dedupeKey: `fresh:${i}`, sessionId: `s_bulk_${i}`, viewing: i % 7 === 0 });
    freshInbox.settle('fresh:0', 'approved'); freshInbox.settle('fresh:10', 'denied');
    const everyone = narrowNotifications(freshInbox, async () => true);
    const midSeq = freshInbox.list({ limit: 100 }).items[60].seq;
    const sameAsRaw = [];
    for (const filter of [undefined, 'all', 'wait', 'mention', 'done', 'bogus']) {
      for (const limit of [undefined, 1, 7, 50, 100, 500, 0]) {
        for (const before of [undefined, midSeq, 1, 999999]) {
         for (const unread of [undefined, true]) {
          const args = { ...(filter !== undefined ? { filter } : {}), ...(limit !== undefined ? { limit } : {}), ...(before !== undefined ? { before } : {}), ...(unread ? { unread } : {}) };
          const a = JSON.stringify(await everyone.list(args)), b = JSON.stringify(freshInbox.list(args));
          if (a !== b) sameAsRaw.push(`${JSON.stringify(args)}\n  ${a.slice(0, 200)}\n  ${b.slice(0, 200)}`);
         }
        }
      }
    }
    t.ok('narrowNotifications.list: 全部見える判定なら、元の受信箱の list と同じ答え（filter・limit・before・unread の組み合わせ 336 通り。items・hasMore・unread・waiting）', sameAsRaw.length === 0, sameAsRaw.slice(0, 2).join('\n'));
    t.ok('narrowNotifications.counts: 全部見える判定なら、元の受信箱の件数と同じ', JSON.stringify(await everyone.counts()) === JSON.stringify(freshInbox.counts()));

    // 一部だけ見える判定: 見える行だけが新しい順に過不足なく並び、件数は見える行から数える（頁・種類の絞り込みの外の行も数に入る）
    const seeFor = (kindFilter) => bulkAll.filter((r) => evenOnly(r) && (kindFilter === 'all' || r.kind === kindFilter));
    const part = narrowNotifications(bulk, evenOnly);
    const pageAll = await part.list({ limit: 100 });
    const wantAll = seeFor('all');
    t.ok('narrowNotifications.list: 見える行（偶数）だけが新しい順に並ぶ・件数は見える行の数（頁の外の行・種類の絞り込みの外の行も数える）',
      pageAll.items.map((r) => r.id).join() === wantAll.slice(0, 65).map((r) => r.id).join() && !pageAll.hasMore
      && pageAll.unread === wantAll.filter((r) => r.unread).length && pageAll.waiting === wantAll.filter((r) => r.kind === 'wait' && r.resolvedAt === undefined).length,
      JSON.stringify({ n: pageAll.items.length, want: wantAll.length, unread: pageAll.unread, waiting: pageAll.waiting }));
    const walked = [];
    let oldest;
    for (let i = 0; i < 20; i++) {
      const page = await part.list({ filter: 'mention', limit: 4, ...(oldest ? { before: oldest } : {}) });
      walked.push(...page.items.map((r) => r.id));
      if (!page.hasMore) break;
      oldest = page.items.at(-1).seq;
    }
    t.ok('narrowNotifications.list: 種類（mention）を絞って 4 件ずつめくると、見える行を過不足なく 1 度ずつ返す（頁の継ぎ目の行が欠けない・重ならない）',
      walked.join() === seeFor('mention').map((r) => r.id).join() && walked.length === new Set(walked).size, `${walked.length} / ${seeFor('mention').length}`);
    const small = await part.list({ filter: 'wait', limit: 3 });
    t.ok('narrowNotifications.list: hasMore は、見える行が頁の件数より多いときだけ true', small.items.length === 3 && small.hasMore
      && !(await part.list({ filter: 'wait', limit: 100 })).hasMore, JSON.stringify({ items: small.items.length, hasMore: small.hasMore }));
    // 既読（ここから受信箱が変わる）: 判定は行 1 つに付き 1 回・見える行（偶数）の未読だけが既読になり、見えない行（奇数）は未読のまま
    const unreadBefore = bulk.counts();
    visits.clear();
    const marked = await spy.markRead({ all: true });
    const markVisits = `${visits.size} 行・最大 ${maxVisits()} 回`;
    const unreadEven = wantAll.filter((r) => r.unread).length;
    const afterRead = bulkRows();
    t.ok('narrowNotifications.markRead all: 判定は行 1 つに付き 1 回', visits.size === 130 && maxVisits() === 1, markVisits);
    t.ok('narrowNotifications.markRead all: 見える行（偶数）の未読だけが既読になり、見えない行（奇数）は未読のまま',
      marked.changed === unreadEven && afterRead.filter((r) => r.unread && evenOnly(r)).length === 0
      && afterRead.filter((r) => r.unread).length === unreadBefore.unread - unreadEven, JSON.stringify({ marked, unreadEven, unreadBefore }));
    visits.clear(); const oddUnread = afterRead.find((r) => r.unread && !evenOnly(r));
    const markIdsOdd = await spy.markRead({ ids: [oddUnread.id] });
    t.ok('narrowNotifications.markRead ids: 見えない行の id を渡しても既読にならない（判定は行 1 つに付き 1 回）',
      markIdsOdd.changed === 0 && bulkRows().find((r) => r.id === oddUnread.id)?.unread === true && maxVisits() === 1);

    // ---- 人の画面（所を固定）: 断らないが、一覧・検索は選んでいる所に狭まる
    const screen =createFixedScopeNarrow({ workspaceId: TEAM, belongings, locale: 'ja', delegation: undefined, access: async () => () => true });
    const screenDeps = { ...deps, narrow: screen, actorWorkspaceId: TEAM };
    const screenList = JSON.stringify(await run(HUMAN, 'channels.list', {}, screenDeps));
    const membership = async channelId => (await run(HUMAN, 'channels.list', { channelId, summaryOnly: true }, screenDeps)).result;
    const here = await membership(teamRoom.result.id);
    const elsewhere = await membership(meRoom.result.id);
    t.ok('channels.list: ID で所属を確認するとチャンネルの行は返さない',
      here.included === true && elsewhere.included === false && !here.channels.length && !elsewhere.channels.length);
    t.ok('画面（チームを選んでいる）: channels.list はチームの部屋だけ・bots.list はチームの bot と組み込みの bot だけ',
      screenList.includes(teamRoom.result.id) && !screenList.includes(meRoom.result.id)
      && !JSON.stringify(await run(HUMAN, 'bots.list', {}, screenDeps)).includes('b_me'));
    t.ok('画面（チームを選んでいる）: memory.search はチームの層だけ', !JSON.stringify(await run(HUMAN, 'memory.search', { query: 'note' }, screenDeps)).includes('my note'));
    t.ok('画面は、名指した id を断らない（開いている部屋・bot はそのまま読める）', (await run(HUMAN, 'channels.get', { channelId: meRoom.result.id }, screenDeps)).ok);

    // ---- 人の書き込みの安全網: 切り替えの前に開いていた画面などから、今のワークスペースの外の bot・brain・チャンネル・ルーティン・記憶の層へ
    // id を指して書くと、無いものと同じに断る（書き込みは走らない）。読むのは断らない。今のワークスペースの中と一時チャット（home）には今までどおり書ける
    const homeRoom = await channels.ensureHome();
    // サーバー（core/server.mjs の opsBelongings）と同じく、一時チャットは個人のものだが home の印を付ける
    const homeAware = { ...belongings, channel: async (id) => (id === homeRoom.id ? { workspaceId: null, home: true } : belongings.channel(id)) };
    // 画面の人は組織の管理者とする（bot の管理の名簿の確認は tests/unit/shared-host.mjs が見る。ここは所の関所だけを見る）
    const humanScreen = (ws) => ({ ...deps, routines: routinesDep, actorWorkspaceId: ws,
      narrow: createFixedScopeNarrow({ workspaceId: ws, belongings: homeAware, locale: 'ja', delegation: undefined, access: async () => () => true,
        actorUid: 'user-org-admin', canManageBots: async () => true }) });
    const onTeam = (id, args) => run(HUMAN, id, args, humanScreen(TEAM));
    const onMe = (id, args) => run(HUMAN, id, args, humanScreen(null));
    const writeCounts = () => JSON.stringify([writes, rw]);
    const countsBefore = writeCounts();
    const outsideHuman = {
      post: await onTeam('channels.post', { channelId: meRoom.result.id, text: 'STALE-SCREEN-POST' }),
      purpose: await onTeam('channels.update', { channelId: meRoom.result.id, purpose: 'STALE' }),
      bot: await onTeam('bots.update', { botId: 'b_me', persona: 'STALE' }),
      brain: await onTeam('brain.loopAdd', { botId: 'b_me', text: 'STALE-LOOP' }),
      routine: await onTeam('routines.update', { routineId: 'r_me', name: 'stale' }),
      pause: await onTeam('routines.pause', { routineId: 'r_me' }),
      memory: await onTeam('memory.write', { layer: 'b_me', text: 'STALE-NOTE', why: 'x', sources: [] }),
    };
    const codes = Object.fromEntries(Object.entries(outsideHuman).map(([k, v]) => [k, v.code]));
    t.ok('人の画面（チームを選んでいる）: 個人の部屋・bot・brain・ルーティン・記憶の層へ id を指して書くと、無いものと同じ CHANNEL_NOT_FOUND・BOT_NOT_FOUND・ROUTINE_NOT_FOUND',
      JSON.stringify(codes) === JSON.stringify({ post: 'CHANNEL_NOT_FOUND', purpose: 'CHANNEL_NOT_FOUND', bot: 'BOT_NOT_FOUND', brain: 'BOT_NOT_FOUND',
        routine: 'ROUTINE_NOT_FOUND', pause: 'ROUTINE_NOT_FOUND', memory: 'BOT_NOT_FOUND' }), JSON.stringify(codes));
    t.ok('人の画面: 断ったときは何も書かれない（投稿・チャンネル・bot・brain・ルーティン・記憶）', writeCounts() === countsBefore
      && !JSON.stringify(await asMe('channels.read', { channelId: meRoom.result.id })).includes('STALE-SCREEN-POST')
      && (await channels.get({ channelId: meRoom.result.id })).purpose !== 'STALE', writeCounts());
    const notFoundText = (await onTeam('channels.post', { channelId: 'c_none_such', text: 'x' })).error;
    t.ok('人の画面: ほかの所の部屋の断りは、無いチャンネルの断りと同じ文（在ることを明かさない）',
      typeof notFoundText === 'string' && outsideHuman.post.error?.replace(meRoom.result.id, 'X') === notFoundText.replace('c_none_such', 'X'), JSON.stringify([outsideHuman.post, notFoundText]));
    const insideHuman = {
      post: await onTeam('channels.post', { channelId: teamRoom.result.id, text: 'TEAM-SCREEN-POST' }),
      routine: await onTeam('routines.update', { routineId: 'r_team', name: 'ok' }),
      memory: await onTeam('memory.write', { layer: 'b_team', text: 'team screen note', why: 'x', sources: [] }),
      home: await onTeam('channels.post', { channelId: homeRoom.id, text: 'HOME-FROM-TEAM' }),
      bot: await onTeam('bots.update', { botId: 'b_team', persona: 'TEAM-PERSONA' }),
    };
    t.ok('人の画面: 今のワークスペースの部屋・ルーティン・記憶の層・bot と、一時チャット（home）には今までどおり書ける（断りすぎない）',
      insideHuman.post.ok && insideHuman.routine.ok && insideHuman.memory.ok && insideHuman.home.ok && insideHuman.bot.ok, JSON.stringify(insideHuman));
    const readsHuman = [
      await onTeam('channels.read', { channelId: meRoom.result.id }), await onTeam('bots.get', { botId: 'b_me' }),
      await onTeam('routines.get', { routineId: 'r_me' }), await onTeam('brain.view', { botId: 'b_me' }),
    ];
    t.ok('人の画面: 読むのは断らない（個人の部屋・bot・ルーティン・brain を id で読める）', readsHuman.every((out) => out.ok), JSON.stringify(readsHuman.map((out) => out.code ?? 'ok')));
    const fromMe = { post: await onMe('channels.post', { channelId: teamRoom.result.id, text: 'STALE-FROM-ME' }),
      routine: await onMe('routines.run', { routineId: 'r_team' }), memory: await onMe('memory.write', { layer: 'b_team', text: 'STALE', why: 'x', sources: [] }) };
    t.ok('人の画面（個人を選んでいる）: チームの部屋・ルーティン・記憶の層への書き込みも同じく断る。個人の部屋と一時チャットには書ける',
      fromMe.post.code === 'CHANNEL_NOT_FOUND' && fromMe.routine.code === 'ROUTINE_NOT_FOUND' && fromMe.memory.code === 'BOT_NOT_FOUND'
      && (await onMe('channels.post', { channelId: meRoom.result.id, text: 'ME-SCREEN-POST' })).ok
      && (await onMe('channels.post', { channelId: homeRoom.id, text: 'HOME-FROM-ME' })).ok, JSON.stringify(fromMe));

    // 一時チャット（home）の一覧・索引・検索は、個人を選んでいる画面にだけ出る（組織を跨がない）
    await onMe('channels.post', { channelId: homeRoom.id, text: 'HOMEVISIBLETOKEN' });
    const homeListTeam = JSON.stringify(await onTeam('channels.list', {}));
    const homeListMe = JSON.stringify(await onMe('channels.list', {}));
    const homeThreadsTeam = JSON.stringify(await onTeam('channels.threads', { perChannel: 50 }));
    const homeThreadsMe = JSON.stringify(await onMe('channels.threads', { perChannel: 50 }));
    const homeSearchTeam = JSON.stringify(await onTeam('channels.search', { query: 'HOMEVISIBLETOKEN' }));
    const homeSearchMe = JSON.stringify(await onMe('channels.search', { query: 'HOMEVISIBLETOKEN' }));
    const aiHomeListTeam = JSON.stringify(await asTeam('channels.list', {}));
    const aiHomeListMe = JSON.stringify(await asMe('channels.list', {}));
    const aiHomeThreadsTeam = JSON.stringify(await asTeam('channels.threads', { perChannel: 50 }));
    const aiHomeThreadsMe = JSON.stringify(await asMe('channels.threads', { perChannel: 50 }));
    const aiHomeSearchTeam = JSON.stringify(await asTeam('channels.search', { query: 'HOMEVISIBLETOKEN' }));
    const aiHomeSearchMe = JSON.stringify(await asMe('channels.search', { query: 'HOMEVISIBLETOKEN' }));
    t.ok('人の画面も AI も: home は組織の一覧・索引・検索に出ず、個人では出る',
      !homeListTeam.includes(homeRoom.id) && homeListMe.includes(homeRoom.id)
      && !homeThreadsTeam.includes(homeRoom.id) && homeThreadsMe.includes(homeRoom.id)
      && !homeSearchTeam.includes('HOMEVISIBLETOKEN') && homeSearchMe.includes('HOMEVISIBLETOKEN')
      && !aiHomeListTeam.includes(homeRoom.id) && aiHomeListMe.includes(homeRoom.id)
      && !aiHomeThreadsTeam.includes(homeRoom.id) && aiHomeThreadsMe.includes(homeRoom.id)
      && !aiHomeSearchTeam.includes('HOMEVISIBLETOKEN') && aiHomeSearchMe.includes('HOMEVISIBLETOKEN'),
      JSON.stringify({ homeListTeam, homeListMe, homeThreadsTeam, homeThreadsMe, homeSearchTeam, homeSearchMe,
        aiHomeListTeam, aiHomeListMe, aiHomeThreadsTeam, aiHomeThreadsMe, aiHomeSearchTeam, aiHomeSearchMe }));
    // 束縛されない口（CLI・HTTP）の人も、選んでいるワークスペースで同じに断る（createOpsNarrow）
    const cliDeps = { ...deps, routines: routinesDep, narrow: createOpsNarrow({ locale: 'ja', belongings: homeAware,
      workspaceOfActor: async (actor) => (actor.by === 'human' ? TEAM : sessionOwner[actor.sessionId] ?? null),
      access: async (ws) => (id) => Object.hasOwn(sessionOwner, id) && sessionOwner[id] === ws,
      sessionsFor: () => ({ list: () => [], get: async () => null }), appFor: () => ({}) }) };
    const cliOut = await run(HUMAN, 'channels.post', { channelId: meRoom.result.id, text: 'STALE-CLI' }, cliDeps);
    const cliRoutine = await run(HUMAN, 'routines.update', { routineId: 'r_me', name: 'stale' }, cliDeps);
    const cliRead = await run(HUMAN, 'channels.read', { channelId: meRoom.result.id }, cliDeps);
    t.ok('CLI・HTTP の口の人も、選んでいるワークスペースの外への書き込みは断り、読むのは断らない',
      cliOut.code === 'CHANNEL_NOT_FOUND' && cliRoutine.code === 'ROUTINE_NOT_FOUND' && cliRead.ok, JSON.stringify([cliOut, cliRoutine, cliRead.code]));

    // ---- memory.write・edit の sources[].channelId（記憶の出どころの投稿のチャンネル）: ほかの所・無いチャンネルは、ほかの op と同じ CHANNEL_NOT_FOUND
    // 本物の記憶サービス（出どころを実物のチャンネルで確かめる）で試す。ほかの所の人の投稿を根拠にして書けてしまうと、その所のチャンネルの在る・無い・引用の当たり外れが分かる
    // 記憶の層の id は「b_ + 小文字英数 6 字以上」の形でないと使えない（b_me・b_team は短くて通らない）ので、この節だけの bot を足す
    const LAYER_ME = 'b_memmine01', LAYER_TEAM = 'b_memteam01';
    const memBots = [{ id: LAYER_ME, name: 'MemMine', persona: '', createdAt: 3 }, { id: LAYER_TEAM, name: 'MemTeam', persona: '', workspaceId: TEAM, createdAt: 4 }];
    bots.push(...memBots);
    const memSvc = createMemoryService({ dataDir: path.join(tmp, 'memory'), places: await memoryPlaces([LAYER_ME, LAYER_TEAM]), channels });
    await memSvc.start();
    try {
      const realMem = { ...deps, memory: memSvc };
      const mMe = (id, args) => run(agent('s_me'), id, args, realMem);
      const mTeam = (id, args) => run(agent('s_team'), id, args, realMem);
      const Q_ME = '個人の部屋の話: レビューは小さく分けてください', Q_TEAM = 'チームの部屋の話: 本番のデプロイは金曜に出さないでほしい';
      const humanMe = await channels.post({ channelId: meCh, text: `${Q_ME}。大きい差分は確認しづらいです` }, { kind: 'human' });
      const humanTeam = await channels.post({ channelId: teamCh, text: `${Q_TEAM}。週末に直せないから` }, { kind: 'human' });
      const srcMe = (channelId = meCh) => ({ kind: 'post', channelId, postId: humanMe.id, quote: Q_ME });
      const srcTeam = (channelId = teamCh) => ({ kind: 'post', channelId, postId: humanTeam.id, quote: Q_TEAM });
      const layerRows = async (layer) => (await memSvc.list({ layer })).map((e) => e.text);
      const notFound = (out, id) => !out.ok && out.code === 'CHANNEL_NOT_FOUND' && out.error.includes(id);

      // 自分の所の出どころは今までどおり書ける（断りすぎない）: id でも #名前でも
      const okMe = await mMe('memory.write', { layer: LAYER_ME, text: 'レビューは小さく分ける', sources: [srcMe()] });
      const okMeByName = await mMe('memory.write', { layer: LAYER_ME, text: '大きい差分は避ける', sources: [srcMe('#me-room')] });
      const okTeam = await mTeam('memory.write', { layer: LAYER_TEAM, text: 'デプロイは金曜に出さない', sources: [srcTeam()] });
      const okTeamByName = await mTeam('memory.write', { layer: LAYER_TEAM, text: '週末は直せないので金曜は避ける', sources: [srcTeam('#team-room')] });
      t.ok('memory.write: 自分の所のチャンネルの人の投稿を出どころにして書ける（id・#名前どちらも。個人・チームどちらの AI も）',
        okMe.ok && okMeByName.ok && okTeam.ok && okTeamByName.ok && okMe.result.sources?.[0]?.channelId === meCh && okMeByName.result.sources?.[0]?.channelId === meCh,
        JSON.stringify([okMe, okMeByName, okTeam, okTeamByName]));

      // ほかの所のチャンネル（id・#名前）: 出どころに書けない。書き込みは増えない
      const rowsBefore = [await layerRows(LAYER_ME), await layerRows(LAYER_TEAM)];
      const meToTeam = await mMe('memory.write', { layer: LAYER_ME, text: 'チームの話を個人の記憶へ', sources: [srcTeam()] });
      const meToTeamByName = await mMe('memory.write', { layer: LAYER_ME, text: 'チームの話を個人の記憶へ（名前）', sources: [srcTeam('#team-room')] });
      const teamToMe = await mTeam('memory.write', { layer: LAYER_TEAM, text: '個人の話をチームの記憶へ', sources: [srcMe()] });
      const teamToMeByName = await mTeam('memory.write', { layer: LAYER_TEAM, text: '個人の話をチームの記憶へ（名前）', sources: [srcMe('#me-room')] });
      const mixedSources = await mMe('memory.write', { layer: LAYER_ME, text: '自分の所と他所の出どころが混ざる', sources: [srcMe(), srcTeam()] });
      const dmOut = await mMe('memory.write', { layer: LAYER_ME, text: 'チームの bot の DM を出どころに', sources: [srcTeam(dm.id)] });
      t.ok('memory.write: ほかの所のチャンネル（id・#名前・DM・自分の所の出どころと混ぜても）を sources に書くと CHANNEL_NOT_FOUND（個人・チームどちらの AI も）',
        notFound(meToTeam, teamCh) && notFound(meToTeamByName, '#team-room') && notFound(teamToMe, meCh) && notFound(teamToMeByName, '#me-room')
        && notFound(mixedSources, teamCh) && notFound(dmOut, dm.id), JSON.stringify([meToTeam, meToTeamByName, teamToMe, teamToMeByName, mixedSources, dmOut]));
      t.ok('memory.write: 断ったときは記憶に何も書かれない', JSON.stringify(rowsBefore) === JSON.stringify([await layerRows(LAYER_ME), await layerRows(LAYER_TEAM)]));

      // 無いチャンネル: ほかの所のチャンネルと同じ CHANNEL_NOT_FOUND・同じ文（在るか無いかを出どころの断りで分けない）
      const noneId = await mMe('memory.write', { layer: LAYER_ME, text: '無いチャンネルを出どころに', sources: [srcMe('c_none_such')] });
      const noneName = await mMe('memory.write', { layer: LAYER_ME, text: '無い名前を出どころに', sources: [srcMe('#none-such')] });
      const noneTeam = await mTeam('memory.write', { layer: LAYER_TEAM, text: '無いチャンネルを出どころに', sources: [srcTeam('c_none_such')] });
      const sameText = (a, aId, b, bId) => typeof a.error === 'string' && typeof b.error === 'string' && a.error.replace(aId, 'X') === b.error.replace(bId, 'X');
      t.ok('memory.write: 無いチャンネル（id・#名前）も CHANNEL_NOT_FOUND で断る（個人・チームどちらの AI も）',
        notFound(noneId, 'c_none_such') && notFound(noneName, '#none-such') && notFound(noneTeam, 'c_none_such'), JSON.stringify([noneId, noneName, noneTeam]));
      t.ok('memory.write: ほかの所のチャンネルの断りは、無いチャンネルの断りと同じ文（channels.get の無いチャンネルとも同じ）',
        sameText(meToTeam, teamCh, noneId, 'c_none_such') && sameText(meToTeamByName, '#team-room', noneName, '#none-such')
        && sameText(noneId, 'c_none_such', await asMe('channels.get', { channelId: 'c_none_such' }), 'c_none_such'),
        JSON.stringify([meToTeam, noneId]));

      // memory.edit も同じ口（本文を変えるときの sources。人が書いた記憶を直すときは guarded だが、確認の前に断る）
      const target = okMe.result?.id;
      const editOutside = await mMe('memory.edit', { id: target, text: 'チームの話で書き換える', sources: [srcTeam()] });
      const editNone = await mMe('memory.edit', { id: target, text: '無いチャンネルで書き換える', sources: [srcMe('c_none_such')] });
      const editOwn = await mMe('memory.edit', { id: target, text: 'レビューは小さく分けて出す', sources: [srcMe()] });
      t.ok('memory.edit: sources にほかの所・無いチャンネルを書くと CHANNEL_NOT_FOUND（本文は変わらない）。自分の所の出どころなら直せる',
        notFound(editOutside, teamCh) && notFound(editNone, 'c_none_such') && editOwn.ok && editOwn.result.text === 'レビューは小さく分けて出す',
        JSON.stringify([editOutside, editNone, editOwn]));

      // 人が書いた記憶を直すとき（riskOf が guarded）でも、他所の出どころ・無い出どころは承認カードを出す前に CHANNEL_NOT_FOUND で断る
      const humanWrite = await run(HUMAN, 'memory.write', { layer: LAYER_ME, text: '人が画面から書く', sources: [srcTeam()] }, { ...realMem, actorWorkspaceId: null });
      t.ok('memory.write: 人の呼び出しは出どころの所で断らない（今までどおり）', humanWrite.ok, JSON.stringify(humanWrite));
      const humanEntryId = humanWrite.result?.id;
      const askedMemBefore = asked;
      const mApprove = { ...realMem, approve: approving.approve };
      const guardEditId = await run(agent('s_me'), 'memory.edit', { id: humanEntryId, text: '書き換える', sources: [srcTeam()] }, mApprove);
      const guardEditName = await run(agent('s_me'), 'memory.edit', { id: humanEntryId, text: '書き換える', sources: [srcTeam('#team-room')] }, mApprove);
      const guardEditNone = await run(agent('s_me'), 'memory.edit', { id: humanEntryId, text: '書き換える', sources: [srcMe('c_none_such')] }, mApprove);
      t.ok('memory.edit（人が書いた記憶・guarded）: sources に他所（id・#名前）・無いチャンネルを書くと承認カードを出さずに CHANNEL_NOT_FOUND',
        notFound(guardEditId, teamCh) && notFound(guardEditName, '#team-room') && notFound(guardEditNone, 'c_none_such') && asked === askedMemBefore,
        JSON.stringify([guardEditId, guardEditName, guardEditNone, asked - askedMemBefore]));

      // 一時チャット（home）は個人のもの: 個人の AI は 'home' を出どころに書け、チームの AI は CHANNEL_NOT_FOUND で断られる
      const homeCh = await channels.ensureHome();
      const Q_HOME = '一時チャットでの約束: 朝に確認してから進める';
      const humanHome = await channels.post({ channelId: homeCh.id, text: `${Q_HOME}こと` }, { kind: 'human' });
      const srcHome = (channelId = 'home') => ({ kind: 'post', channelId, postId: humanHome.id, quote: Q_HOME });
      const okHome = await mMe('memory.write', { layer: LAYER_ME, text: '朝に確認してから進める', sources: [srcHome('home')] });
      const teamHome = await mTeam('memory.write', { layer: LAYER_TEAM, text: '一時チャットの話をチームへ', sources: [srcHome('home')] });
      const teamHomeId = await mTeam('memory.write', { layer: LAYER_TEAM, text: '一時チャットの話をチームへ（id）', sources: [srcHome(homeCh.id)] });
      t.ok('memory.write: 一時チャット（home）は個人の AI だけが出どころに書け、チームの AI は CHANNEL_NOT_FOUND（home でも id でも）',
        okHome.ok && okHome.result.sources?.[0]?.channelId === homeCh.id && notFound(teamHome, 'home') && notFound(teamHomeId, homeCh.id),
        JSON.stringify([okHome, teamHome, teamHomeId]));
    } finally {
      memSvc.stop();
      for (const b of memBots) bots.splice(bots.indexOf(b), 1);
    }

    // ---- チャンネルの所は古い版の書き直しを通っても残る（保存の欄は、旧版が {...c, ...patch} で書き戻しても消えない）
    const indexFile = path.join(channelsDir, 'index.json');
    const indexDir = await fs.readdir(channelsDir);
    const raw = JSON.parse(await fs.readFile(indexFile, 'utf8').catch(() => 'null') ?? 'null');
    const stored = Array.isArray(raw) ? raw : raw?.channels;
    t.ok('保存: チームの部屋は workspaceId を欄に持ち、個人の部屋は欄なし', Array.isArray(stored)
      && stored.find((c) => c.id === teamRoom.result.id)?.workspaceId === TEAM && !('workspaceId' in stored.find((c) => c.id === meRoom.result.id)), indexDir.join());
    const rewritten = stored.map((c) => ({ ...c, ...(c.id === teamRoom.result.id ? { purpose: '旧版が書き直した' } : {}) }));
    await fs.writeFile(indexFile, JSON.stringify(Array.isArray(raw) ? rewritten : { ...raw, channels: rewritten }, null, 2));
    const reopened = createChannelService({ dir: channelsDir, now: () => (clock += 10), listBots: async () => bots });
    await reopened.start();
    t.ok('旧版が書き直した後に開き直しても、チームの部屋の所は残る（個人の部屋は個人のまま）',
      await reopened.workspaceOf(teamRoom.result.id) === TEAM && await reopened.workspaceOf(meRoom.result.id) === null);
    const stillThere = await reopened.list();
    t.ok('開き直した一覧でも、チームの部屋は所で絞れる（owned の所が付く）', stillThere.find((c) => c.id === teamRoom.result.id)?.workspaceId === TEAM
      && !('workspaceId' in stillThere.find((c) => c.id === meRoom.result.id)));

    // ---- 作成の知らせ（eventForDesktop）: 行がまだ一覧に載っていなくても、別の所の画面へは行を渡さない
    const created = { type: 'sessionsChanged', sessionId: 's_new', session: { id: 's_new' }, workspaceId: TEAM };
    const unlisted = { workspaceOf: () => null, desktopWorkspace: null };   // 一覧にまだ無い会話は個人に数えられる
    t.ok('作成の知らせ: チームの会話が、まだ一覧に載っていない作成でも、個人の画面には行（session）を渡さない',
      eventForDesktop(created, unlisted).session === undefined && eventForDesktop(created, unlisted).sessionId === 's_new');
    t.ok('作成の知らせ: 同じ所の画面には行を渡す（同じ object）', eventForDesktop(created, { workspaceOf: () => null, desktopWorkspace: TEAM }) === created);
    t.ok('作成の知らせ: 個人の会話の作成は、チームの画面へ行を渡さない・個人の画面へは渡す',
      eventForDesktop({ ...created, workspaceId: null }, { workspaceOf: () => TEAM, desktopWorkspace: TEAM }).session === undefined
      && eventForDesktop({ ...created, workspaceId: null }, { workspaceOf: () => TEAM, desktopWorkspace: null }).session?.id === 's_new');
    t.ok('作成でない知らせ（所を載せない）は、一覧の引き当てで決める・行が無い知らせはそのまま',
      eventForDesktop({ type: 'sessionsChanged', sessionId: 's_a', session: { id: 's_a' } }, { workspaceOf: () => TEAM, desktopWorkspace: null }).session === undefined
      && eventForDesktop({ type: 'sessionsChanged' }, unlisted).type === 'sessionsChanged' && eventForDesktop({ type: 'other', session: {} }, unlisted).session !== undefined);
    // ---- bot の会話の所: チームの bot はその bot の所・組み込みの plain は起きた部屋の所（ルーティンと同じ決め方）・部屋が無ければ個人
    const made = [];
    const sessHost = {
      getBackend: () => ({ id: 'fake', modes: () => ({ default: { scope: 'workspace', autonomy: 'ask' } }), capabilities: {} }),
      resolveModel: async () => '', resolveEffort: async () => '', currentLocale: () => 'ja',
      createConversation: async (_backend, info) => { made.push(info); return `sess-${made.length}`; },
      store: { get: async () => ({}), setMeta: async () => {}, setMode: async () => {}, setModel: async () => {}, setSessionData: async () => {}, removeSession: async () => {} },
    };
    const botSessions = createBotSessions({ host: sessHost });
    const plain = { id: 'b_agent', name: 'Agent', plain: true, backend: 'fake' };
    await botSessions.create({ bot: plain, channel: { id: teamCh, kind: 'channel', name: 'team-room', workspaceId: TEAM }, kind: 'thread', rootText: 'hi' });
    await botSessions.create({ bot: plain, channel: { id: meCh, kind: 'channel', name: 'me-room' }, kind: 'thread', rootText: 'hi' });
    await botSessions.create({ bot: plain, kind: 'learner' });
    await botSessions.create({ bot: { ...bots[1], backend: 'fake' }, channel: { id: dm.id, kind: 'dm', name: 'Team', workspaceId: TEAM }, kind: 'dm' });
    await botSessions.create({ bot: { ...bots[0], backend: 'fake' }, channel: { id: teamCh, kind: 'channel', name: 'team-room', workspaceId: TEAM }, kind: 'thread', rootText: 'hi' });
    t.ok('チームの部屋で plain の bot を呼んだ会話は、その部屋の所（ws-team）に属する。個人の部屋・部屋の無い会話は個人（欄なし）',
      made[0].workspaceId === TEAM && !('workspaceId' in made[1]) && !('workspaceId' in made[2]), JSON.stringify(made.slice(0, 3)));
    t.ok('チームの bot の会話は bot の所・個人の bot の会話は、チームの部屋に居ても個人（bot が先）', made[3].workspaceId === TEAM && !('workspaceId' in made[4]), JSON.stringify(made.slice(3)));
    // ---- 控え（bots.workspaces.json）が読めない bot（workspaceUnavailable）: 新しい会話を作らない。plain は部屋の持ち主を写すので今までどおり
    const beforeRefusal = made.length;
    const refused = await botSessions.create({ bot: { ...bots[1], backend: 'fake', workspaceUnavailable: true }, channel: { id: teamCh, kind: 'channel', name: 'team-room', workspaceId: TEAM }, kind: 'thread', rootText: 'hi' })
      .then(() => null, (e) => e);
    t.ok('控えが読めない bot はスレッドの会話を作らずに断る（個人のワークスペースに付けない）', refused?.code === 'BOT_WORKSPACE_UNAVAILABLE' && made.length === beforeRefusal, String(refused?.code ?? null));
    await botSessions.create({ bot: { ...plain, workspaceUnavailable: true }, channel: { id: teamCh, kind: 'channel', name: 'team-room', workspaceId: TEAM }, kind: 'thread', rootText: 'hi' });
    t.ok('plain の bot は印があっても、起きた部屋の所で会話を作る', made.at(-1).workspaceId === TEAM);
    inbox.close();
  } finally {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}
