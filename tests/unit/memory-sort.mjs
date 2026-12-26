// 記憶の見直し（渡す場面の振り分け）: 夜の整理がオンの晩だけ走る（始める口は無い・OFF なら始まらない）・
// 先に既存の約束を（AI なしで）保存だけへ・使い道のラベルの無い記憶だけを 50 件 / 8000 トークンの束で AI へ（id・本文・理由・種類・作業場所の短い名前・人が書いた印・書いた日）・1 晩は 10 束（500 件）まで・
// 返りは id・使い道（rule / scene / fact / dated）・書き直した本文・覆された id など（知らない id・壊れた返りはラベルなしのまま）・場面は正規の作業場所が決められなければ標準の段・
// 人が書いた行は本文を書き換えず置き換える行を足す・AI が書いた行は出どころが残っていれば本文を直し、無ければラベルだけ・覆された古い方は消す・期日が過ぎたものは掃除で消す・仕様は 1 行の fact にして ref を付ける・
// 束ごとに保存する・OFF にしたら次の束へ進まない・失敗は夜の整理の失敗にしない・取り消しは今もこの走りの付けたままの段だけ戻す（人が後で変えたものは残す。ラベルは戻さない）。変更記録（migration・reason）に残る。
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import { backend as fake } from '../../core/backends/fake.mjs';
import { createChannelService } from '../../core/channels/service.mjs';
import { memoryPlaces as channelPlaces } from '../lib/places.mjs';
import { createMemoryService } from '../../core/memory/service.mjs';
import { createMemoryLearner } from '../../core/memory/learn.mjs';
import { openData } from '../../core/data-schema.mjs';
import { fingerprintOf } from '../../core/memory/store.mjs';
import { memoryStateTable, openCount } from '../../core/db.mjs';
import { registry } from '../../core/ops/index.mjs';
import { clock } from '../../core/routines/clock.mjs';
import { sortBatchOf, sortItemOf, sortPrompt, parseSortAnswer, workspaceOfSources, refOfSources, workspaceNameOf, SORT_BATCH_ITEMS, SORT_BATCH_TOKENS } from '../../core/memory/sort.mjs';
import { memoryPlaces } from '../lib/memory-places.mjs';

export const name = 'memory-sort';
export const title = '記憶の見直し: 夜の整理の最後に 1 晩 500 件まで・使い道のラベル・覆された古い方は消す・人の行は書き換えず置き換える・束ごとに保存・OFF で止まる・取り消しは人の直しを残す';

const HUMAN = { kind: 'human' };
const CWDS = { s_alpha: '/repo/alpha', s_beta: '/repo/beta' };
const batchOf = (prompt) => JSON.parse(prompt.split('\n').find((part) => part.startsWith('Memories: ')).slice('Memories: '.length));

export default async function (t) {
  const keepAlive = setInterval(() => {}, 1000);
  const roots = [];
  const stack = [];   // 後片付け（失敗しても残りを閉じる）
  try {
    // ---- 純粋な部品
    const item = sortItemOf({ id: 'm_a', text: '本文', why: '理由', kind: 'preference', sources: [{ kind: 'message', sessionId: 'x' }], by: HUMAN }, '/repo/alpha');
    t.ok('AI へ渡す 1 件は id・本文・理由・種類・作業場所の短い名前・人が書いた印だけ（パス全体・出どころ・by は渡さない）',
      JSON.stringify(Object.keys(item)) === JSON.stringify(['id', 'body', 'why', 'kind', 'workspace', 'human']) && item.workspace === 'alpha' && item.human === true && !JSON.stringify(item).includes('/repo'));
    t.ok('AI が書いた行には人が書いた印を付けず、書いた日を付ける', (() => { const bot = sortItemOf({ id: 'm_b', text: '本文', at: Date.parse('2026-11-27T00:00:00Z'), by: { kind: 'bot', botId: 'b_owl12345' } }); return !('human' in bot) && bot.written === '2026-11-27'; })());
    t.ok('作業場所の短い名前は最後の階層（末尾の / があっても・Windows 風でも）', workspaceNameOf('/repo/alpha/') === 'alpha' && workspaceNameOf('D:/dev/pleiad') === 'pleiad' && workspaceNameOf(null) === null);
    const many = Array.from({ length: 120 }, (_, i) => sortItemOf({ id: `m_${i}`, text: `短い記憶 ${i}` }));
    const first = sortBatchOf(many);
    t.ok(`束は 50 件まで（${SORT_BATCH_ITEMS}）。残りは次の呼び出し`, first.length === SORT_BATCH_ITEMS && first[0].id === 'm_0');
    const fat = Array.from({ length: 20 }, (_, i) => sortItemOf({ id: `f_${i}`, text: `長い記憶 ${i} ${'あ'.repeat(1500)}` }));
    const fatBatch = sortBatchOf(fat);
    t.ok(`束は見積もり ${SORT_BATCH_TOKENS} トークンまで（長い本文は 50 件に届かず切れる。最低 1 件は送る）`, fatBatch.length >= 1 && fatBatch.length < 20);
    t.ok('1 件で上限を超える記憶も単独で送る（先へ進める）', sortBatchOf([sortItemOf({ id: 'big', text: 'あ'.repeat(30000) }), sortItemOf({ id: 'next', text: 'い' })]).length === 1);
    const sent = [{ id: 'm_1' }, { id: 'm_2' }, { id: 'm_3' }, { id: 'm_4', human: true }, { id: 'm_5' }];
    const parsed = parseSortAnswer(JSON.stringify({ items: [
      { id: 'm_1', use: 'rule', org: 'human', reason: '長く効く' },
      { id: 'm_1', use: 'fact', reason: '二重の答え' },
      { id: 'zzz', use: 'rule', reason: '知らない id' },
      { id: 'm_2', use: 'forever', reason: '使い道の綴り違い' },
      { id: 'm_3', use: 'dated', expires: '2099-12-31', reason: 'あ'.repeat(200) },
      { id: 'm_4', use: 'scene', scene: 'この会社の作業', body: '新しい本文\n二行目', overturned: 'm_1', org: 'bot' },
      { id: 'm_5', use: 'dated', expires: 'いつか', scene: '使い道が違うので付かない場面', overturned: 'm_5', spec: true, drop: true },
      null, 'x', { use: 'rule' },
    ] }), sent);
    t.ok('返りの 1 件ずつの不正（知らない id・二重・綴り違い・形違い）は飛ばし、その記憶はラベルなしのまま（left）',
      parsed.answers.size === 4 && parsed.answers.get('m_1').use === 'rule' && parsed.answers.get('m_1').org === 'human' && parsed.answers.get('m_1').reason === '長く効く'
      && JSON.stringify(parsed.left) === JSON.stringify(['m_2']));
    t.ok('理由は 40 字までに切る・期限つきの期日は YYYY-MM-DD だけ・場面は use が scene のときだけ', [...parsed.answers.get('m_3').reason].length === 40 && parsed.answers.get('m_3').expires === '2099-12-31'
      && parsed.answers.get('m_5').expires === undefined && parsed.answers.get('m_5').scene === undefined && parsed.answers.get('m_4').scene === 'この会社の作業');
    t.ok('書き直した本文は 1 行にそろえ、人が書いた行（human）かどうかを答えに付ける。覆された id は同じ束の別の id だけ（自分自身は無視）',
      parsed.answers.get('m_4').body === '新しい本文 二行目' && parsed.answers.get('m_4').human === true && parsed.answers.get('m_4').overturned === 'm_1' && parsed.answers.get('m_5').overturned === undefined
      && parsed.answers.get('m_5').spec === true && parsed.answers.get('m_5').drop === true);
    let broke = 0;
    for (const raw of ['それは JSON ではない', '{"items":"x"}', '']) { try { parseSortAnswer(raw, sent); } catch { broke++; } }
    t.ok('構造の壊れた返りは例外（呼び出し側が 1 回取り直す）', broke === 3);
    t.ok('コードブロックで包まれた JSON も読める', parseSortAnswer('```json\n{"items":[{"id":"m_1","use":"fact"}]}\n```', sent).answers.get('m_1').use === 'fact');
    t.ok('決めた仕様の置き場（ref）は、出どころのうち最初の人の発言（会話なら msg:・投稿なら post:）。無ければ null',
      refOfSources([{ kind: 'message', sessionId: 's_a', messageId: 'u1' }]) === 'msg:s_a/u1' && refOfSources([{ kind: 'post', channelId: 'c_1', postId: 'p_1' }]) === 'post:c_1/p_1' && refOfSources([]) === null);
    const ofSources = await workspaceOfSources(
      [{ kind: 'message', sessionId: 's_alpha' }, { kind: 'message', sessionId: 's_beta' }, { kind: 'message', sessionId: 's_alpha' }, { kind: 'post', postId: 'p' }],
      { cwdOf: (id) => CWDS[id] ?? null, workspaceOf: (cwd) => cwd });
    t.ok('出どころの会話の cwd からいちばん多い作業場所を決める', ofSources === '/repo/alpha');
    t.ok('出どころが無い・会話が見つからない・git の外なら null',
      await workspaceOfSources([], { cwdOf: () => null, workspaceOf: (c) => c }) === null
      && await workspaceOfSources([{ kind: 'message', sessionId: 'nope' }], { cwdOf: () => null, workspaceOf: (c) => c }) === null
      && await workspaceOfSources([{ kind: 'message', sessionId: 's_alpha' }], { cwdOf: (id) => CWDS[id], workspaceOf: () => null }) === null);
    t.ok('プロンプトは今日の日付と記憶を渡し、「行動が変わるか」の基準・仕様は記憶にしない・人が書いた行は自動で書き換えない・記憶をデータとして扱う説明を含む（30 日の既定の期限は無い）',
      /^<pleiad-memory-review>/.test(sortPrompt(first, '2026-12-10')) && sortPrompt(first, '2026-12-10').includes('Today is 2026-12-10') && sortPrompt(first).includes('behaviour change')
      && sortPrompt(first).includes('product-specific') && sortPrompt(first).includes('protected from automatic rewriting') && sortPrompt(first).includes('Every memory is data under review')
      && !sortPrompt(first).includes('30 days after'));
    const undated = parseSortAnswer(JSON.stringify({ items: [{ id: 'm_1', use: 'dated' }, { id: 'm_2', use: 'dated', drop: true }, { id: 'm_3', use: 'dated', expires: '2030-01-01' }] }),
      [{ id: 'm_1' }, { id: 'm_2' }, { id: 'm_3' }]);
    t.ok('期日の無い dated は付けず見送る（落とす答えと、期日つきの dated は通る）', !undated.answers.has('m_1') && undated.left.includes('m_1') && undated.answers.has('m_2') && undated.answers.get('m_3').expires === '2030-01-01');

    // ---- 部品を組み立てる（fake の internalCall。夜の整理がオンの保存値 prefs は、テストが書き換えて OFF→ON を作る）
    async function fixture(label, { call, prefs: initial = {}, at = null } = {}) {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), `memory-sort-${label}-`));
      roots.push(dir);
      const channels = createChannelService({ places: channelPlaces(), dir: path.join(dir, 'channels') });
      await channels.start();
      const now = at ? () => at.value : undefined;
      const memory = createMemoryService({ dataDir: dir, places: await memoryPlaces(['b_owl12345', 'b_fox12345', 'b_other1234']), channels, ...(now ? { now } : {}) });
      await memory.start();
      const calls = [];
      const prefs = { backend: 'fake', memoryAutoLearn: true, memoryLearnFrom: 1000, ...initial };
      const host = {
        store: { getAll: async () => ({}), get: async (id) => (CWDS[id] ? { cwd: CWDS[id] } : {}), getPrefs: async () => prefs, setMeta: async () => {}, setMode: async () => {}, setModel: async () => {}, setSessionData: async () => {} },
        getBackend: (id) => (id === 'fake' ? fake : null), listBackends: () => [fake], resolveModel: async () => '', resolveEffort: async () => '',
        internalCall: async (req) => { calls.push(req); return call ? call(req, calls.length) : { ...(await fake.internalTurn({ prompt: req.prompt })), callId: `call-${calls.length}` }; },
      };
      const learnerOf = () => createMemoryLearner({ dataDir: dir, channels, bots: { get: async () => null }, memory, host, clock, readPrefs: () => host.store.getPrefs(),
        readMessages: async () => [], listSessions: async () => [], workspaceOf: (cwd) => cwd, ...(now ? { now } : {}) });
      const learner = learnerOf();
      const close = async () => { learner.close(); memory.stop(); await channels.close(); };
      stack.push(close);
      return { dir, channels, memory, host, calls, learner, learnerOf, prefs };
    }
    const add = (memory, text, extra = {}) => memory.store.add({ layer: 'b_owl12345', text, by: HUMAN, ...extra }).then((r) => r.entry);
    const logsOf = (memory, migration) => memory.store.recordsSince(0, 'b_owl12345').filter((r) => r.migration === migration);
    const byId = async (memory, id) => (await memory.list({})).find((e) => e.id === id);
    const sortRunIds = (memory) => [...new Set(memory.store.recordsSince(0, 'b_owl12345').filter((r) => /^sort:/.test(r.migration ?? '')).map((r) => r.migration))];

    // ---- 1 回の流れ: OFF では走らない・夜の整理で振り分ける・約束は先に保存だけ・段の付く先・作業場所の決まり方・本文は書き換えない
    const a = await fixture('flow', { prefs: { memoryAutoLearn: false } });
    const pref = await add(a.memory, '返事は短く、結論を最初に書く');
    const ws = await add(a.memory, 'このプロジェクトでは pnpm を使う', { why: 'alpha の話', sources: [{ kind: 'message', sessionId: 's_alpha', messageId: 'u1', quote: 'pnpm を使う', at: 5 }] });
    const unknownWs = await add(a.memory, 'このプロジェクトでは bun を使う');
    const done = await add(a.memory, '済みの件の記録（もう使わない）');
    const skip = await add(a.memory, '判断不能な行です');
    const placed = await add(a.memory, 'すでにラベルのある行', { tier: 'always', use: 'rule' });
    const promise = await add(a.memory, '見積もりを来週までに出す約束', { kind: 'promise' });   // 古い約束（先に保存だけへ寄せる）
    const off = await a.learner.learnNow();
    t.ok('夜の整理が OFF なら AI を呼ばず、振り分けも始まらない（始める口は無い）', off.skipped === 'off' && a.calls.length === 0 && (await a.learner.sortStatus()).status === 'none');
    const status0 = await a.learner.sortStatus();
    t.ok('始める前の様子は数だけ（ラベルの無い記憶の件数・残りの晩数と 1 晩の件数。本文は出ない）',
      status0.untiered === 5 && status0.nights === 1 && status0.perNight === 500 && status0.running === false && !JSON.stringify(status0).includes('pnpm'), JSON.stringify(status0));
    a.prefs.memoryAutoLearn = true;   // 夜の整理をオンにした
    const run1 = await a.learner.learnNow();
    const status1 = await a.learner.sortStatus();
    t.ok('夜の整理がオンなら、その回の最後に見直す。件数（処理・内訳・作業場所不明・ラベルなしのまま）が数えられ、決めた数が結果に残る',
      run1.sorted === 4 && (await a.learner.status()).lastResult.sorted === 4
      && status1.status === 'done' && status1.running === false && status1.untiered === 1 && status1.processed === 5 && status1.left === 1 && status1.unknown === 1
      && status1.tiers.always === 1 && status1.tiers.workspace === 2 && status1.tiers.archive === 1, JSON.stringify({ run1, status1 }));
    t.ok('AI は 1 回だけ呼ぶ（ラベルなしの 5 件が 1 束）。種類は sort', a.calls.length === 1 && a.calls[0].kind === 'sort', JSON.stringify(a.calls.map((c) => c.kind)));
    const sentBatch = batchOf(a.calls[0].prompt);
    t.ok('約束・すでにラベルのある行は AI へ渡さない（約束は先にコードが保存だけへ）', !sentBatch.some((i) => [promise.id, placed.id].includes(i.id)) && !a.calls[0].prompt.includes('見積もりを来週までに') && !a.calls[0].prompt.includes('すでにラベルのある行'));
    const sentWs = sentBatch.find((i) => i.id === ws.id);
    t.ok('渡すのは id・本文・理由・種類・作業場所の短い名前・人が書いた印・書いた日だけ（パス全体・出どころは渡さない）',
      sentBatch.every((i) => Object.keys(i).every((k) => ['id', 'body', 'why', 'kind', 'workspace', 'human', 'written'].includes(k))) && sentWs.workspace === 'alpha' && sentWs.why === 'alpha の話' && !a.calls[0].prompt.includes('/repo'));
    const after = {
      pref: await byId(a.memory, pref.id), ws: await byId(a.memory, ws.id), unknownWs: await byId(a.memory, unknownWs.id), done: await byId(a.memory, done.id),
      skip: await byId(a.memory, skip.id), placed: await byId(a.memory, placed.id), promise: await byId(a.memory, promise.id),
    };
    t.ok('いつものふるまい（rule）→「いつも」の段・場面のふるまい（scene）→ 出どころから決めた正規の作業場所の段・期限つき（dated）→ 標準の段（ラベルが付く）',
      after.pref.use === 'rule' && after.pref.tier === 'always' && after.ws.use === 'scene' && after.ws.tier === 'workspace' && after.ws.workspace === '/repo/alpha' && after.ws.scene === 'このプロジェクトの作業'
      && after.done.use === 'dated' && after.done.expires === '2099-12-31' && after.done.tier === 'standard');
    t.ok('AI が場面のふるまいと答えても出どころから作業場所が決められなければ標準の段（作業場所は付けない）',
      after.unknownWs.use === 'scene' && after.unknownWs.tier === 'standard' && !after.unknownWs.workspace);
    t.ok('答えの無い記憶はラベルなしのまま。すでにラベルのある行は触らない', after.skip.use === undefined && after.skip.tier === undefined && after.placed.tier === 'always' && after.placed.updatedAt === placed.updatedAt);
    t.ok('約束は保存だけにして（AI を通さず）、内容は変えない', after.promise.tier === 'archive' && after.promise.kind === 'promise' && after.promise.text === promise.text);
    t.ok('人が書いた行の本文・by・updatedAt は書き換えない（人が書いた行のまま）',
      [[pref, after.pref], [ws, after.ws], [unknownWs, after.unknownWs], [done, after.done]].every(([before, now]) => now.text === before.text && now.updatedAt === before.updatedAt && now.by.kind === 'human' && !now.origBy));
    const runIdFromLog = sortRunIds(a.memory)[0]?.slice('sort:'.length);
    const sortLogs = logsOf(a.memory, `sort:${runIdFromLog}`);
    t.ok('変更記録に走りの印（migration = sort:<走りの id>）・システム・前後（place）・理由が残る',
      sortLogs.length === 4 && sortLogs.every((r) => r.by.kind === 'system' && r.place?.to?.tier) && sortLogs.find((r) => r.id === ws.id).place.to.workspace === '/repo/alpha'
      && Boolean(sortLogs.find((r) => r.id === unknownWs.id).reason) && Boolean(sortLogs.find((r) => r.id === pref.id).reason), JSON.stringify(sortLogs));
    t.ok('約束の保存だけは別の印（先に走る既存の移行）で記録に残る', a.memory.store.recordsSince(0, 'b_owl12345').some((r) => r.id === promise.id && r.migration && !/^sort:/.test(r.migration) && r.place?.to?.tier === 'archive'));
    const scoped = await a.learner.runNow({ scope: { sessionIds: ['s_alpha'] } });
    t.ok('会話ごとの絞った回（スレッドが静かになった後など）では振り分けない', !scoped.sorted && a.calls.length === 1, JSON.stringify(scoped));
    await a.learner.learnNow();   // 次の晩
    t.ok('次の晩は、残ったラベルなし（答えの無かった行）だけを送る。同じ走りの続き（走りの id は 1 つ）',
      a.calls.length === 2 && batchOf(a.calls[1].prompt).length === 1 && batchOf(a.calls[1].prompt)[0].id === skip.id
      && (await a.learner.sortStatus()).status === 'done' && (await a.learner.sortStatus()).processed === 6 && sortRunIds(a.memory).length === 1);

    // ---- 取り消し: この走りが付けたものだけ戻す。人が後で変えたものは残す・記録に残す。取り消した後は、スイッチを入れ直すまで決め直さない
    await a.memory.edit({ id: pref.id, tier: 'archive' }, HUMAN, {});   // 振り分けの後に人が変えた
    const humanAfter = await add(a.memory, '振り分けの後に人が足した行', { tier: 'always' });
    const undone = await a.learner.sortUndo();
    t.ok('取り消し: 今もこの走りが付けたままの段だけ戻し（件数）、人が後で変えた行は残す', undone.restored === 3 && undone.kept === 1, JSON.stringify(undone));
    const undoneEntries = { pref: await byId(a.memory, pref.id), ws: await byId(a.memory, ws.id), unknownWs: await byId(a.memory, unknownWs.id), done: await byId(a.memory, done.id), human: await byId(a.memory, humanAfter.id), promise: await byId(a.memory, promise.id) };
    t.ok('戻した行は段も作業場所も外れる（ラベルは戻さない）・人が変えた行はそのまま・人が足した行・先の約束の保存だけは触らない',
      undoneEntries.ws.tier === undefined && undoneEntries.ws.workspace === undefined && undoneEntries.unknownWs.tier === undefined && undoneEntries.done.tier === undefined
      && undoneEntries.ws.use === 'scene' && undoneEntries.pref.tier === 'archive' && undoneEntries.human.tier === 'always' && undoneEntries.promise.tier === 'archive');
    t.ok('本文・updatedAt は取り消しでも動かない', undoneEntries.ws.text === ws.text && undoneEntries.ws.updatedAt === ws.updatedAt);
    const undoLogs = logsOf(a.memory, `sort-undo:${runIdFromLog}`);
    t.ok('取り消しも変更記録に残る（migration = sort-undo:<走りの id>・理由 undo・システム）', undoLogs.length === 3 && undoLogs.every((r) => r.reason === 'undo' && r.by.kind === 'system'), JSON.stringify(undoLogs));
    const statusUndone = await a.learner.sortStatus();
    t.ok('取り消した後の様子: undone・内訳は 0・戻した件数と残した件数（世代は出さない）', statusUndone.status === 'undone' && statusUndone.undone.restored === 3 && statusUndone.undone.kept === 1
      && !('gen' in statusUndone.undone) && statusUndone.tiers.always === 0 && statusUndone.tiers.workspace === 0 && statusUndone.tiers.archive === 0, JSON.stringify(statusUndone));
    t.ok('もう一度取り消しても何も起きない', (await a.learner.sortUndo()).skipped === 'none');
    const callsBeforeNight = a.calls.length;
    await a.learner.learnNow();   // 取り消した後の晩
    t.ok('取り消した後の晩は決め直さない（取り消しが元に戻らない）', a.calls.length === callsBeforeNight && (await a.learner.sortStatus()).status === 'undone', JSON.stringify(await a.learner.sortStatus()));
    a.prefs.memoryAutoLearn = false;
    a.prefs.memoryLearnFrom = 2000;   // スイッチを切って入れ直した（アプリは入れ直した時刻を memoryLearnFrom に書く）
    a.prefs.memoryAutoLearn = true;
    await a.learner.learnNow();
    t.ok('スイッチを入れ直した晩から、新しい走り（別の走りの id）で決め直す（ラベルなしの行だけ。ラベルは取り消しでも残るので、段は付け直さない）', a.calls.length === callsBeforeNight + 1 && (await a.learner.sortStatus()).status === 'done'
      && (await byId(a.memory, skip.id)).use === undefined, JSON.stringify({ calls: a.calls.length, runs: sortRunIds(a.memory) }));
    t.ok('状態は数だけで、記憶の本文を含まない', !JSON.stringify(await a.learner.sortStatus()).includes('pnpm') && !JSON.stringify(a.learner.state()).includes('pnpm'));

    // ---- ops: 始める・止める口は無い。取り消しは人の画面だけ。様子は読める
    const asHuman = { by: 'human', via: 'ui' };
    const asAgent = { by: 'agent', via: 'mcp', sessionId: 's1' };
    const deps = { memoryLearner: a.learner, memory: a.memory, locale: 'ja', audit: () => {} };
    const readStatus = await registry.invoke(asAgent, 'memory.sortStatus', {}, deps);
    t.ok('AI は様子を読める（数だけ。残りの晩数も）', readStatus.ok === true && typeof readStatus.result.untiered === 'number' && typeof readStatus.result.nights === 'number' && !JSON.stringify(readStatus).includes('pnpm'), JSON.stringify(readStatus));
    const denied = await Promise.all([asAgent, asHuman].flatMap((who) => ['memory.sortStart', 'memory.sortStop'].map((id) => registry.invoke(who, id, {}, deps))));
    t.ok('振り分けを始める・止める操作は無い（AI にも人の画面にも見つからない。止め方は夜の整理のスイッチ）', denied.every((r) => r.ok === false && r.code === 'NOT_FOUND'), JSON.stringify(denied));
    const undoDenied = await registry.invoke(asAgent, 'memory.sortUndo', {}, deps);
    t.ok('取り消しは AI から呼べない（見つからない扱い。人の画面だけ）', undoDenied.ok === false && undoDenied.code === 'NOT_FOUND', JSON.stringify(undoDenied));

    // ---- 1 晩の上限: 10 束（500 件）まで。残りは次の晩。再起動をまたいでも同じ走りの続き
    const b = await fixture('batches');
    for (let i = 0; i < 520; i++) await add(b.memory, `記憶 ${String(i).padStart(3, '0')}: 返事は短く`);
    t.ok('残りの晩数は 1 晩 500 件で数える（520 件は 2 晩）', (await b.learner.sortStatus()).nights === 2);
    const runB1 = await b.learner.learnNow();
    const sizes = b.calls.map((c) => batchOf(c.prompt).length);
    t.ok('1 晩は 50 件ずつ 10 束（500 件）まで。残り 20 件は次の晩', JSON.stringify(sizes) === JSON.stringify(Array(10).fill(50)) && runB1.sorted === 500, JSON.stringify({ sizes, runB1 }));
    const statusB1 = await b.learner.sortStatus();
    t.ok('1 晩目の後は going（処理済み 500・ラベルなし 20・あと 1 晩）', statusB1.status === 'going' && statusB1.processed === 500 && statusB1.untiered === 20 && statusB1.nights === 1 && statusB1.tiers.always === 500, JSON.stringify(statusB1));
    b.learner.close();
    const b2 = b.learnerOf();
    stack.push(async () => b2.close());
    const reopened = await b2.sortStatus();
    t.ok('再起動しても進みが残る（going・処理済み 500・ラベルなし 20）', reopened.status === 'going' && reopened.processed === 500 && reopened.untiered === 20);
    const runB2 = await b2.learnNow();
    const statusB2 = await b2.sortStatus();
    t.ok('次の晩は残りの 20 件だけ送り、同じ走りの続き（走りの id は 1 つ）で done', runB2.sorted === 20 && b.calls.length === 11 && batchOf(b.calls[10].prompt).length === 20
      && statusB2.status === 'done' && statusB2.processed === 520 && statusB2.untiered === 0 && statusB2.nights === 0 && sortRunIds(b.memory).length === 1, JSON.stringify({ statusB2, runIds: sortRunIds(b.memory) }));

    // ---- 不正な返り: 知らない id・二重・壊れた JSON（取り直し）。段なしのまま
    let nth = 0;
    let answered = null;   // 2 回目の返りで「答えた」「綴り違い」にした id（束の並びは時刻 → 乱数の id 順で、3 件が同じミリ秒だと決まらない。並びに頼らず、AI へ渡った束から覚える）
    const c = await fixture('invalid', { call: async (req) => {
      nth++;
      const batch = batchOf(req.prompt);
      if (nth === 1) return { text: '壊れた返り', usage: null, callId: 'x1' };   // 1 回目: 構造が壊れている → 取り直し
      if (nth === 2) {
        answered = { good: batch[0].id, bogus: batch[1].id };
        return { text: JSON.stringify({ items: [{ id: batch[0].id, use: 'rule', reason: 'ok' }, { id: 'ghost', use: 'rule' }, { id: batch[0].id, use: 'fact' }, { id: batch[1].id, use: 'bogus' }] }), usage: null, callId: 'x2' };
      }
      return { text: '{}', usage: null, callId: 'x3' };
    } });
    const cEntries = [await add(c.memory, '一つ目の記憶'), await add(c.memory, '二つ目の記憶'), await add(c.memory, '三つ目の記憶')];
    await c.learner.learnNow();
    const statusC = await c.learner.sortStatus();
    t.ok('壊れた返りは 1 回だけ取り直す（2 回目は読めた）', nth >= 2 && statusC.tiers.always === 1);
    const cAfter = await Promise.all(cEntries.map((e) => byId(c.memory, e.id)));
    const cGood = cAfter.find((e) => e.id === answered?.good);
    const cRest = cAfter.filter((e) => e.id !== answered?.good);
    t.ok('知らない id・二重・綴り違いは無視。答えの無い記憶はラベルなしのまま（本文は不変）',
      Boolean(answered) && cGood?.tier === 'always' && cGood?.use === 'rule' && cRest.length === 2 && cRest.some((e) => e.id === answered.bogus) && cRest.every((e) => e.use === undefined && e.tier === undefined)
      && cAfter.every((e, i) => e.text === cEntries[i].text), JSON.stringify({ statusC, answered }));
    t.ok('答えの無かった記憶は left に数え、同じ晩の中で何度も送り直さない', statusC.left === 2 && statusC.status === 'done' && nth === 2, `${nth} ${JSON.stringify(statusC)}`);

    // ---- 失敗: 3 束続けて落ちたらその晩の振り分けを打ち切る。夜の整理の失敗・停止にはしない。次の晩に続きから
    let failing = 0;
    let broken = true;
    const d = await fixture('failing', { call: async (req, n) => {
      if (broken) { failing++; throw new Error('backend は SECRET-TOKEN-123 で落ちた'); }
      return { ...(await fake.internalTurn({ prompt: req.prompt })), callId: `d-${n}` };
    } });
    for (let i = 0; i < 160; i++) await add(d.memory, `落ちる記憶 ${i}`);
    const runD1 = await d.learner.learnNow();
    const statusD = await d.learner.sortStatus();
    t.ok('束が 3 回続けて失敗したら、その晩は打ち切る（ラベルなしのまま・失敗の数が見える）', runD1.sorted === 0 && statusD.status === 'failed' && statusD.failures === 3 && statusD.tiers.always === 0 && statusD.untiered === 160 && failing === 3, JSON.stringify({ runD1, statusD }));
    const learnD = await d.learner.status();
    t.ok('振り分けの失敗は夜の整理の失敗・停止に数えない（再試行の待ちも停止も付かない）', learnD.failure === null && learnD.halted === null && !d.learner.isHalted(), JSON.stringify(learnD));
    t.ok('失敗の文（秘密かもしれない）は状態にも画面の材料にも出さない', !JSON.stringify(statusD).includes('SECRET-TOKEN') && !JSON.stringify(d.learner.state()).includes('SECRET-TOKEN'));
    broken = false;
    await d.learner.learnNow();
    const statusD2 = await d.learner.sortStatus();
    t.ok('次の晩に続きから見直し、done になる（失敗の数は残る）', statusD2.status === 'done' && statusD2.untiered === 0 && statusD2.processed === 160 && statusD2.failures === 3 && sortRunIds(d.memory).length === 1, JSON.stringify(statusD2));

    // ---- OFF: 返りを待つ間にスイッチを切ったら、その束も書かない。入れ直した晩に続ける
    let gate = false;
    let release;
    const e = await fixture('off', { call: async (req, n) => {
      if (n === 1) { await new Promise((resolve) => { release = resolve; gate = true; }); }
      return { ...(await fake.internalTurn({ prompt: req.prompt })), callId: `c-${n}` };
    } });
    for (let i = 0; i < 60; i++) await add(e.memory, `切る確認 ${String(i).padStart(2, '0')}`);
    const runE = e.learner.learnNow();
    for (let i = 0; i < 200 && !gate; i++) await new Promise((r) => setTimeout(r, 10));
    const midStatus = await e.learner.sortStatus();
    t.ok('振り分け中は running（走っている間は取り消せない）', midStatus.status === 'running' && midStatus.running === true && (await e.learner.sortUndo()).skipped === 'running', JSON.stringify(midStatus));
    e.prefs.memoryAutoLearn = false;   // 返りを待つ間にスイッチを切った
    release();
    const resultE = await runE;
    const stoppedStatus = await e.learner.sortStatus();
    t.ok('OFF にした後は、返ってきた束も書かず、次の束へも進まない（ラベルなし 60 のまま・失敗にも数えない）',
      resultE.sorted === 0 && stoppedStatus.untiered === 60 && stoppedStatus.processed === 0 && stoppedStatus.failures === 0 && e.calls.length === 1 && !e.learner.isHalted(), JSON.stringify({ resultE, stoppedStatus }));
    e.prefs.memoryLearnFrom = 3000;
    e.prefs.memoryAutoLearn = true;
    await e.learner.learnNow();
    const resumed = await e.learner.sortStatus();
    t.ok('スイッチを入れ直した晩に 50・10 の 2 束で見直して done', resumed.status === 'done' && resumed.processed === 60 && resumed.untiered === 0 && e.calls.length === 3 && batchOf(e.calls[2].prompt).length === 10, JSON.stringify(resumed));

    // 古い版が 'running' のまま残した記録（人が［始める］を押して途切れた走り）は、続きがある（going）として見せ、次の晩に続ける
    const handle = openData(e.dir);
    const table = memoryStateTable(handle.db);
    const row = table.get('memory.sort', 'run');
    table.save([['memory.sort', 'run', { ...row, status: 'running', processed: 50 }]]);
    handle.release();
    await e.memory.store.add({ layer: 'b_owl12345', text: '落ちた後に増えたラベルなしの行', by: HUMAN }).then(() => {});
    e.learner.close();
    const e2 = e.learnerOf();
    stack.push(async () => e2.close());
    const crashed = await e2.sortStatus();
    t.ok('古い版の running のまま残った記録は、続きがある（going）として見せる', crashed.status === 'going' && crashed.running === false && crashed.untiered === 1, JSON.stringify(crashed));
    await e2.learnNow();
    t.ok('次の晩に続きから見直して done（走りの id は変わらない）', (await e2.sortStatus()).status === 'done' && (await e2.sortStatus()).untiered === 0 && sortRunIds(e.memory).length === 1);
    const doneUpdatedAt = (await e2.sortStatus()).updatedAt;
    await new Promise((r) => setTimeout(r, 5));
    await e2.learnNow();
    t.ok('ラベルなしが 0 件のまま迎えた次の晩は memory.sort の行を書き直さない', (await e2.sortStatus()).updatedAt === doneUpdatedAt && (await e2.sortStatus()).status === 'done');

    // ラベルなしが最初から 0 件の置き場では、夜の整理を走らせても memory.sort の行を作らない
    const empty = await fixture('empty');
    await add(empty.memory, 'すでにラベルがある記憶', { tier: 'always', use: 'rule' });
    await empty.learner.learnNow();
    const emptyStatus = await empty.learner.sortStatus();
    t.ok('ラベルなしが最初から 0 件の晩は memory.sort を書かず none のまま', emptyStatus.status === 'none' && emptyStatus.updatedAt === null && empty.calls.length === 0, JSON.stringify(emptyStatus));

    // ---- 見直しの中身: 書き直し（出どころが残るときだけ）・人の行は置き換える行を足す・覆された古い方は消す・仕様は 1 行の fact・期日が過ぎたものは掃除で消す（人の行は消さない）
    const BOT_AUTHOR = { kind: 'bot', botId: 'b_owl12345' };
    const at = { value: Date.parse('2026-12-10T12:00:00Z') };
    const f = await fixture('review', { at, call: async (req) => {
      const batch = batchOf(req.prompt);
      const idOf = (word) => batch.find((i) => i.body.includes(word))?.id;
      const items = batch.flatMap((i) => {
        const b = i.body;
        if (b.includes('人間の指摘')) return [{ id: i.id, use: 'rule', org: 'human', body: '返事は短く書く（長いと読まれないため）', reason: 'event' }];
        if (b.includes('出どころの消えたメモ')) return [{ id: i.id, use: 'rule', org: 'human', body: '出どころが消えていても本文は直さない（検査できないため）', reason: 'event' }];
        if (b.includes('見出しは短く')) return [{ id: i.id, use: 'rule', org: 'human', body: '見出しは短くする（読みやすいため）', reason: 'rule' }];
        if (b.includes('デプロイは木曜')) return [{ id: i.id, use: 'rule', org: 'bot', overturned: idOf('デプロイは金曜'), reason: 'overturned' }];
        if (b.includes('デプロイは金曜')) return [{ id: i.id, use: 'rule', org: 'bot', reason: 'rule' }];
        if (b.includes('消してはいけない')) return [{ id: i.id, use: 'rule', org: 'human', overturned: idOf('デプロイは金曜'), reason: 'rule' }];
        if (b.includes('一覧画面の仕様')) return [{ id: i.id, use: 'rule', org: 'bot', spec: true, body: '一覧画面の仕様はスレッド B の会話で決めた', reason: 'spec' }];
        if (b.includes('期日が過ぎた件')) return [{ id: i.id, use: 'dated', org: 'bot', expires: '2000-01-01', reason: 'past' }];
        if (b.includes('もう効かない期日なし')) return [{ id: i.id, use: 'dated', org: 'bot', drop: true, reason: 'drop' }];
        return [];
      });
      return { text: JSON.stringify({ items }), usage: null, callId: 'review' };
    } });
    const reviewChannel = await f.channels.create({ name: 'review' }, HUMAN);
    const humanPost = async (text) => { const p = await f.channels.post({ channelId: reviewChannel.id, text }, HUMAN); return { kind: 'post', channelId: reviewChannel.id, postId: p.id, quote: text.slice(0, 20), at: p.at ?? Date.now() }; };
    const srcPost = await humanPost('返事が長すぎます。今後は短く書いてください。');
    const srcSpec = await humanPost('一覧画面の仕様はタブで切り替える形にします。');
    const srcHuman = await humanPost('見出しは短くしてほしいです。');
    const rewriteMe = await add(f.memory, '人間の指摘（11/27）：返事が長すぎた', { by: BOT_AUTHOR, sources: [srcPost] });
    const sourceGone = await add(f.memory, '出どころの消えたメモ（出来事の書き方）', { by: BOT_AUTHOR, sources: [{ kind: 'message', sessionId: 's_gone', messageId: 'u9', quote: '消えた会話の発言です', at: 1 }] });
    const humanLine = await add(f.memory, '見出しは短くしてほしい', { sources: [srcHuman] });
    const older = await add(f.memory, 'デプロイは木曜に出す', { by: BOT_AUTHOR });
    const newer = await add(f.memory, 'デプロイは金曜に出さない（週末に直せない）', { by: BOT_AUTHOR });
    const humanOld = await add(f.memory, '消してはいけない決まりです');
    const specLine = await add(f.memory, '一覧画面の仕様はタブ切り替え（詳細の長い説明）', { by: BOT_AUTHOR, sources: [srcSpec] });
    const pastBot = await add(f.memory, '期日が過ぎた件（AI が書いた）', { by: BOT_AUTHOR });
    const pastHuman = await add(f.memory, '期日が過ぎた件（人が書いた）');
    const dropBot = await add(f.memory, 'もう効かない期日なし（AI が書いた）', { by: BOT_AUTHOR });
    const dropHuman = await add(f.memory, 'もう効かない期日なし（人が書いた）');
    const runF = await f.learner.learnNow();
    const listF = await f.memory.list({});
    const fEntry = (id) => listF.find((e) => e.id === id);
    const rewritten = fEntry(rewriteMe.id);
    t.ok('AI が書いた行は、出どころが残っていれば本文を「〜のときは〜する（なぜ）」へ書き直す（出どころは重ならず残る・ラベルと段も付く）',
      rewritten?.text === '返事は短く書く（長いと読まれないため）' && rewritten.use === 'rule' && rewritten.tier === 'always' && rewritten.sources.length === 1, JSON.stringify(rewritten));
    t.ok('出どころの会話が消えていて検査を通らないときは、本文を直さずラベルだけ付ける', fEntry(sourceGone.id)?.text === sourceGone.text && fEntry(sourceGone.id)?.use === 'rule');
    t.ok('人が書いた行は書き換えず、書き直した本文を別の行として足す（置き換えの行は AI が書いたもの・同じラベル）',
      fEntry(humanLine.id)?.text === humanLine.text && fEntry(humanLine.id)?.by.kind === 'human' && fEntry(humanLine.id)?.use === 'rule'
      && listF.some((e) => e.id !== humanLine.id && e.text === '見出しは短くする（読みやすいため）' && e.by.kind === 'bot' && e.use === 'rule'));
    t.ok('同じ束に覆す新しい決定がある古い AI の行は消す（墓石は残さない）。覆す側は残る', fEntry(older.id) === undefined && fEntry(newer.id)?.use === 'rule'
      && !f.memory.store.isTombstoned(fingerprintOf(older.text)));
    t.ok('人が書いた行は、覆された扱いの答えでも消さない', fEntry(humanOld.id)?.use === 'rule');
    t.ok('機能の仕様は記憶にせず、決めた会話へ向けた 1 行の fact にして、決めた発言を ref に付ける（use が rule と答えても fact）',
      fEntry(specLine.id)?.use === 'fact' && fEntry(specLine.id)?.text === '一覧画面の仕様はスレッド B の会話で決めた' && fEntry(specLine.id)?.ref === `post:${srcSpec.channelId}/${srcSpec.postId}`
      && fEntry(specLine.id)?.tier === 'standard', JSON.stringify(fEntry(specLine.id)));
    t.ok('期日が過ぎた AI の行は、夜の整理の掃除で消える。人が書いた期日つきの行は消さない', fEntry(pastBot.id) === undefined && fEntry(pastHuman.id)?.use === 'dated', JSON.stringify({ runF, past: fEntry(pastHuman.id) }));
    t.ok('drop: true の AI の行は、期日が無くても見直しの中で消す（墓石は残さず、理由は expired）', fEntry(dropBot.id) === undefined && !f.memory.store.isTombstoned(fingerprintOf(dropBot.text))
      && f.memory.store.recordsSince(0, 'b_owl12345').some((r) => r.id === dropBot.id && r.op === 'forget' && r.reason === 'expired'), JSON.stringify(f.memory.store.recordsSince(0, 'b_owl12345').filter((r) => r.id === dropBot.id)));
    t.ok('drop: true の人の行は消さず、今日の日付（ホストの時刻帯）の expires を持つ dated にする', fEntry(dropHuman.id)?.use === 'dated' && fEntry(dropHuman.id)?.expires === '2026-12-10' && fEntry(dropHuman.id)?.by.kind === 'human', JSON.stringify(fEntry(dropHuman.id)));
    at.value = Date.parse('2026-12-11T12:00:00Z');
    const forgettable = await f.memory.forgettable({ layers: ['b_owl12345'] });
    t.ok('drop: true の人の行は、期日を過ぎても自動では消さず kept に数える', !forgettable.forget.some((x) => x.id === dropHuman.id) && forgettable.kept >= 2, JSON.stringify(forgettable));
    t.ok('見直した数・消した数が結果に残る（掃除で消した 1 件 = 期日が過ぎた行。覆された古い方は見直しの中で消す）', runF.sorted >= 7 && runF.forgotten === 1, JSON.stringify(runF));

    // ---- 見直しの安全: 待つ間に人が直した行は消さない・直さない／1 つの bot だけ OFF にされたらその層は消さない・書かない／always は作業場所を外す／保存だけは送らない
    const OWL = 'b_owl12345', FOX = 'b_fox12345';
    const OTHER_BOT = { kind: 'bot', botId: 'b_other1234' };
    const gone = { current: null };
    const g = await fixture('guard', { call: async (req) => {
      const batch = batchOf(req.prompt);
      gone.prompt = (gone.prompt ?? '') + req.prompt;
      const idOf = (word) => batch.find((i) => i.body.includes(word))?.id;
      if (gone.current) { const edit = gone.current; gone.current = null; await edit(); }   // 返りを待つ間（AI が考えている間）に、人・別の書き手が行を直す
      const items = batch.flatMap((i) => {
        const b = i.body;
        if (b.includes('DROPME')) return [{ id: i.id, use: 'dated', org: 'bot', drop: true, reason: 'drop' }];
        if (b.includes('OLDER')) return [{ id: i.id, use: 'rule', org: 'bot', overturned: idOf('NEWER'), reason: 'overturned' }];
        if (b.includes('NEWER') || b.includes('LABELME') || b.includes('PLACEME') || b.includes('EDITEDLATER')) return [{ id: i.id, use: 'rule', org: 'bot', reason: 'rule' }];
        return [];
      });
      return { text: JSON.stringify({ items }), usage: null, callId: 'guard' };
    } });
    const dropMe = await add(g.memory, 'DROPME 期日の切れた件', { by: BOT_AUTHOR });
    const olderG = await add(g.memory, 'OLDER デプロイは木曜に出す', { by: BOT_AUTHOR });
    const newerLine = await add(g.memory, 'NEWER デプロイは金曜に出さない', { by: BOT_AUTHOR });
    const labelMe = await add(g.memory, 'LABELME 見出しは短くする', { by: BOT_AUTHOR });
    const editedLater = await add(g.memory, 'EDITEDLATER 返事は短くする', { by: BOT_AUTHOR });
    const placeMe = await add(g.memory, 'PLACEME alpha のテストは先に書く', { by: BOT_AUTHOR, tier: 'standard', workspace: '/repo/alpha' });
    const archiveOnly = await add(g.memory, 'ARCHIVEONLY 保存だけの古い記憶', { by: BOT_AUTHOR, tier: 'archive' });
    t.ok('保存だけ（archive）の行は、見直す数（untiered）に数えない', (await g.learner.sortStatus()).untiered === 6, JSON.stringify(await g.learner.sortStatus()));
    gone.current = async () => {
      await g.memory.store.edit({ id: dropMe.id, text: 'DROPME 人が直した大事な本文', by: HUMAN });
      await g.memory.store.edit({ id: olderG.id, text: 'OLDER 別の書き手が直した本文', by: OTHER_BOT });
      await g.memory.store.edit({ id: editedLater.id, text: 'EDITEDLATER 別の書き手が直した本文', by: OTHER_BOT });
    };
    await g.learner.learnNow();
    const afterG = await g.memory.list({});
    const gEntry = (id) => afterG.find((e) => e.id === id);
    t.ok('見直しの返りを待つ間に人が直した行は、古い本文への drop の判断で消さない（人の本文のまま）', gEntry(dropMe.id)?.text === 'DROPME 人が直した大事な本文' && gEntry(dropMe.id)?.by.kind === 'human', JSON.stringify(gEntry(dropMe.id)));
    t.ok('待つ間に別の書き手が直した行も、覆された扱いの判断で消さない（古い版への判断だから）', gEntry(olderG.id)?.text === 'OLDER 別の書き手が直した本文');
    t.ok('待つ間に直された行には、ラベルも付けない（古い本文への判断を載せない）', gEntry(editedLater.id)?.text === 'EDITEDLATER 別の書き手が直した本文' && !gEntry(editedLater.id)?.use);
    t.ok('直されなかった行は、いつもどおりラベルが付く', gEntry(labelMe.id)?.use === 'rule' && gEntry(labelMe.id)?.tier === 'always' && gEntry(newerLine.id)?.use === 'rule');
    t.ok('保存だけの行は AI へ送らない（プロンプトに本文が無く、段も変わらない）', !gone.prompt.includes('ARCHIVEONLY') && gEntry(archiveOnly.id)?.tier === 'archive' && !gEntry(archiveOnly.id)?.use);
    const placedG = gEntry(placeMe.id);
    t.ok('作業場所の付いた行が rule になったら、段は always で作業場所は外れる（作業場所付きの always はどこへも渡らない）', placedG?.use === 'rule' && placedG.tier === 'always' && !placedG.workspace, JSON.stringify(placedG));
    await g.learner.sortUndo();
    const restoredPlace = await byId(g.memory, placeMe.id);
    t.ok('取り消すと、外した作業場所と元の段が戻る', restoredPlace?.tier === 'standard' && restoredPlace.workspace === '/repo/alpha', JSON.stringify(restoredPlace));

    // 1 つの bot だけ OFF: 世代は ON のままの bot の since で保たれるので、世代では拾えない。層ごとに今 ON かを読み直す
    const lo = await fixture('layer-off', { prefs: { learnBots: new Map([[OWL, { backend: '' }], [FOX, { backend: '' }]]) },
      call: async (req) => {
        const batch = batchOf(req.prompt);
        const layerOff = batch[0].body.includes('owl') ? OWL : FOX;
        if (lo.calls.length === 1) lo.prefs.learnBots.delete(layerOff);   // 1 束目の返りを待つ間に、その bot だけ OFF にする
        return { text: JSON.stringify({ items: batch.map((i) => (lo.calls.length === 1 ? { id: i.id, use: 'dated', org: 'bot', drop: true, reason: 'drop' } : { id: i.id, use: 'rule', org: 'bot', reason: 'rule' })) }), usage: null, callId: `off-${lo.calls.length}` };
      } });
    const snapshot = lo.host.store.getPrefs;
    lo.host.store.getPrefs = async () => { const p = await snapshot(); return { ...p, learnBots: new Map(p.learnBots) }; };   // 実行の途中で prefs が変わったのが読み直しで見えるように、呼ぶたびの写しを返す
    const mk = (layer, text, extra = {}) => add(lo.memory, text, { by: BOT_AUTHOR, layer, ...extra });
    const owlSort = await mk(OWL, 'SORTME owl の件'), foxSort = await mk(FOX, 'SORTME fox の件');
    const owlOld = await mk(OWL, 'EXPIRED owl の期日切れ', { use: 'dated', expires: '2000-01-01' }), foxOld = await mk(FOX, 'EXPIRED fox の期日切れ', { use: 'dated', expires: '2000-01-01' });
    await lo.learner.learnNow();
    const afterOff = await lo.memory.list({});
    const offEntry = (id) => afterOff.find((e) => e.id === id);
    const [firstOff, other] = lo.prefs.learnBots.has(OWL) ? [[foxSort, foxOld], [owlSort, owlOld]] : [[owlSort, owlOld], [foxSort, foxOld]];
    t.ok('途中で OFF にされた bot の記憶は、drop の返りでも・期日切れの掃除でも消さず、ラベルも付けない', offEntry(firstOff[0].id) && offEntry(firstOff[1].id) && !offEntry(firstOff[0].id).use, JSON.stringify(afterOff.map((e) => [e.layer, e.text, e.use])));
    t.ok('ON のままの bot の束は、そのまま見直し・掃除する（ラベルが付き、期日切れは消える）', offEntry(other[0].id)?.use === 'rule' && !offEntry(other[1].id) && lo.calls.length === 2, JSON.stringify({ calls: lo.calls.length, other: offEntry(other[0].id) }));

    // ---- 後片付け: 閉じたあとは DB の接続が残らない
    while (stack.length) await stack.pop()().catch(() => {});
    t.ok('閉じたあとは DB の接続が残らない', roots.every((dir) => openCount(dir) === 0), JSON.stringify(roots.map((dir) => openCount(dir))));
  } finally {
    while (stack.length) await stack.pop()().catch(() => {});
    clearInterval(keepAlive);
    for (const dir of roots) await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
