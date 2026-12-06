// 持ち物（チャンネル・bot の人格と指示・ToDo・記憶・brain）の関所（core/ops/workspace-scope.mjs の belongings）。
// 個人の会話の AI が、チームの bot のスレッド・ToDo・記憶・brain・人格を読めない・書けない。逆（チームの AI から個人の持ち物）も同じ。
// 読めない・書けないは、無い持ち物と同じ CHANNEL_NOT_FOUND・BOT_NOT_FOUND（在ることを明かさない）で、handler は走らない（書き込みの数が増えない）。
// サーバーを立てずに、本物のチャンネルのサービス・ToDo の保管（一時ディレクトリ）と偽の bot・記憶・brain で、registry.invoke を通す。
// あわせて、チャンネルの workspaceId が古い版の書き直し（{...c, ...patch}）を通っても残ること、作成の知らせ（eventForDesktop）が別の所へ行を渡さないこと。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { registry } from '../../core/ops/index.mjs';
import { createChannelService } from '../../core/channels/service.mjs';
import { createTodos } from '../../core/todos.mjs';
import { BotStoreError } from '../../core/bots/store.mjs';
import { createOpsNarrow, createFixedScopeNarrow } from '../../core/ops/workspace-scope.mjs';
import { eventForDesktop } from '../../core/session-list.mjs';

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
    const threadsText = JSON.stringify(await asMe('channels.threads', { all: true }));
    t.ok('channels.threads: 渡さない一覧（all）は、個人の所のチャンネルのスレッドだけ', !threadsText.includes(teamRoom.result.id) && threadsText.includes(meRoom.result.id), threadsText);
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

    // ---- 人の画面（所を固定）: 断らないが、一覧・検索は選んでいる所に狭まる
    const screen = createFixedScopeNarrow({ workspaceId: TEAM, belongings, locale: 'ja', delegation: undefined, access: async () => () => true });
    const screenDeps = { ...deps, narrow: screen, actorWorkspaceId: TEAM };
    const screenList = JSON.stringify(await run(HUMAN, 'channels.list', {}, screenDeps));
    t.ok('画面（チームを選んでいる）: channels.list はチームの部屋だけ・bots.list はチームの bot と組み込みの bot だけ',
      screenList.includes(teamRoom.result.id) && !screenList.includes(meRoom.result.id)
      && !JSON.stringify(await run(HUMAN, 'bots.list', {}, screenDeps)).includes('b_me'));
    t.ok('画面（チームを選んでいる）: memory.search はチームの層だけ', !JSON.stringify(await run(HUMAN, 'memory.search', { query: 'note' }, screenDeps)).includes('my note'));
    t.ok('画面は、名指した id を断らない（開いている部屋・bot はそのまま読める）', (await run(HUMAN, 'channels.get', { channelId: meRoom.result.id }, screenDeps)).ok);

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
  } finally {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}
