// 記憶の整理の AI 呼び出しの払い先（料金 v2）: 整理する bot のワークスペースを払い先にし、
// 同じ束に別のワークスペースの bot が居ても分けて呼ぶ。個人の bot は今までどおり tenantId null。
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { backend as fake } from '../../core/backends/fake.mjs';
import { createChannelService } from '../../core/channels/service.mjs';
import { memoryPlaces as channelPlaces } from '../lib/places.mjs';
import { createMemoryService } from '../../core/memory/service.mjs';
import { createMemoryLearner } from '../../core/memory/learn.mjs';
import { openData } from '../../core/data-schema.mjs';
import { memoryStateTable } from '../../core/db.mjs';
import { PlusError } from '../../core/plus/client.mjs';
import { PlusModelError } from '../../core/plus/model-connection.mjs';
import { clock } from '../../core/routines/clock.mjs';
import { startPleiadAgentFixture } from '../lib/pleiad-agent-fixture.mjs';
import { memoryPlaces } from '../lib/memory-places.mjs';

export const name = 'memory-learn-billing';
export const title = '記憶の整理の払い先: 整理する bot のワークスペース。混在は分け、個人は tenantId null のまま';

const OWL = 'b_owl12345';
const FOX = 'b_fox12345';
const BEAR = 'b_bear1234';
const BAT = 'b_bat12345';
const OWL2 = 'b_owl22345';
const OWL3 = 'b_owl32345';
const W_ORG = '33333333-3333-4333-8333-333333333333';
const W_ORG2 = '44444444-4444-4444-8444-444444444444';
const W_ORG3 = '55555555-5555-4555-8555-555555555555';
const DAY = 86_400_000;
const CASE_TIMEOUT_MS = Number(process.env.PLEIAD_TEST_CASE_TIMEOUT_MS) || 15_000;
let currentCaseSignal = null;
const activeCaseCleanups = new Set();
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 試験 1 本ごとの時間切れ。無限ループ（例: 断られた組を done にしない不具合）で止まったままにならないようにする */
async function runCaseWithTimeout(label, fn, ms = CASE_TIMEOUT_MS) {
  const ac = new AbortController();
  const prevSignal = currentCaseSignal;
  currentCaseSignal = ac.signal;
  let timer;
  try {
    await Promise.race([
      fn(),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          ac.abort();
          for (const cleanup of [...activeCaseCleanups]) {
            try { cleanup(); } catch {}
          }
          reject(new Error(`${label}: timed out after ${ms}ms`));
        }, ms);
        timer.unref?.();
      }),
    ]);
  } finally {
    clearTimeout(timer);
    currentCaseSignal = prevSignal;
  }
}
const memoryOf = (extra = {}) => ({ autoLearn: true, paused: false, at: '02:00', backend: '', since: 1000, ...extra });
const statementsOf = (prompt) => JSON.parse(prompt.split('\n').find((line) => line.startsWith('Human statements: ')).slice('Human statements: '.length));
const sortItemsOf = (prompt) => JSON.parse(prompt.split('\n').find((line) => line.startsWith('Memories: ')).slice('Memories: '.length));
const learnerItems = (calls) => calls.filter((call) => call.kind === 'learner').flatMap((call) => statementsOf(call.prompt));
const countText = (items, text) => items.filter((item) => item.text.includes(text)).length;

export default async function (t) {
  await runCaseWithTimeout('basicBillingSplit', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-learn-billing-'));
  const keepAlive = setInterval(() => {}, 1000);
  const stopKeepAlive = () => clearInterval(keepAlive);
  activeCaseCleanups.add(stopKeepAlive);
  try {
    const rows = [
      { id: OWL, name: 'owl', plain: false, workspaceId: W_ORG, memory: memoryOf() },
      { id: FOX, name: 'fox', plain: false, memory: memoryOf({ backend: 'pleiad-agent' }) },
    ];
    const bots = { get: async ({ botId }) => rows.find((b) => b.id === botId) ?? null, list: async () => rows.map((b) => structuredClone(b)) };
    const channels = createChannelService({ places: channelPlaces(), ownerUid: () => 'u_owner', dir: path.join(dir, 'channels') });
    await channels.start();
    const memory = createMemoryService({ dataDir: dir, places: await memoryPlaces([OWL, FOX, BEAR, BAT, OWL2, OWL3]), channels });
    await memory.start();
    const side = new Map();
    const calls = [];
    const host = {
      store: {
        getAll: async () => Object.fromEntries(side), get: async (id) => side.get(id) ?? {},
        getPrefs: async () => ({ backend: 'fake', memoryEpisodeSummary: true }),
        setMeta: async () => {}, setMode: async () => {}, setModel: async () => {}, setSessionData: async () => {},
      },
      getBackend: (id) => (id === 'fake' ? fake : null), listBackends: () => [fake],
      resolveModel: async () => '', resolveEffort: async () => '',
      internalCall: async (req) => {
        calls.push(req);
        return { ...(await fake.internalTurn({ prompt: req.prompt })), callId: `call-${calls.length}` };
      },
    };
    const learner = createMemoryLearner({ dataDir: dir, channels, bots, memory, host, clock,
      readMessages: async (id) => fake.getMessages(id), listSessions: async () => [...side].map(([id, meta]) => ({ id, ...meta })) });

    // 組織の bot 宛ての投稿と、個人の bot の会話が同じ束に入る形を作る
    const channel = await channels.create({ name: 'org-work', members: [OWL], workspaceId: W_ORG }, { kind: 'human' });
    await channels.post({ channelId: channel.id, text: '覚えて: 組織の進捗は一行ずつ伝えてください。', mentions: [OWL] }, { kind: 'human' });
    const chat = `fake-${crypto.randomUUID()}`;
    for (const prompt of ['はじめまして。', '覚えて: 個人の返事は結論を最初に書いてください。']) {
      await fake.runTurn({ sessionId: chat, prompt, cwd: dir, mode: 'default', model: '',
        emit: () => {}, onPromptDelivered: () => {}, askPermission: async () => ({ allow: true }) });
    }
    side.set(chat, { backend: 'fake', lastModified: Date.now(), bot: { botId: FOX, kind: 'dm' } });

    const run = await learner.runNow();
    assert.equal(run.changed, 2, '組織の投稿と個人の会話の両方から記憶を書く');
    const learnerCalls = calls.filter((call) => call.kind === 'learner');
    assert.equal(learnerCalls.length, 2, 'ワークスペースの違う bot の発言は別の内部呼び出しに分ける');
    const orgCall = learnerCalls.find((call) => call.billing?.tenantId === W_ORG);
    const personalCall = learnerCalls.find((call) => call.billing && Object.hasOwn(call.billing, 'tenantId') && call.billing.tenantId === null);
    assert.ok(orgCall, '組織の bot の整理に組織の tenantId を付ける');
    assert.equal(personalCall.backend.id, 'fake', 'PC で登録されていない学習先は飛ばす');
    assert.ok(personalCall, '個人の bot の整理にも billing を付け、tenantId は null のまま');
    assert.deepEqual(orgCall.billing, { tenantId: W_ORG, purpose: 'conversation', source: 'internal' });
    assert.deepEqual(personalCall.billing, { tenantId: null, purpose: 'conversation', source: 'internal' });
    const orgStatements = statementsOf(orgCall.prompt).map((item) => item.text).join('\n');
    const personalStatements = statementsOf(personalCall.prompt).map((item) => item.text).join('\n');
    assert.ok(orgStatements.includes('組織の進捗') && !orgStatements.includes('個人の返事'), '組織の呼び出しに個人の発言を混ぜない');
    assert.ok(personalStatements.includes('個人の返事') && !personalStatements.includes('組織の進捗'), '個人の呼び出しに組織の発言を混ぜない');
    t.ok('夜の整理は払い先ごとに分け、個人は null のまま', true);

    // 静かなスレッドの要約（episode）も、要約する bot のワークスペースを払い先にする
    const episode = await learner.summarizeEpisode({ botId: OWL, channelId: channel.id, threadId: 'thread-1',
      posts: [{ id: 'p-episode', author: { kind: 'human' }, text: '覚えて: エピソードの整理でも組織の決まりを優先してください。', at: Date.now() }], previous: '' });
    assert.ok(episode, 'episode の要約を作る');
    const episodeCall = calls.find((call) => call.kind === 'episode');
    assert.deepEqual(episodeCall?.billing, { tenantId: W_ORG, purpose: 'conversation', source: 'internal' });
    t.ok('エピソード要約はその bot のワークスペースを払い先にする', true);

    // 渡す場面の振り分け（sort）も、記憶を持つ bot のワークスペースごとに分ける。
    // ここでは新しく足した行だけを数えるため、最初の夜の整理が見直した分の呼び出しは除く
    calls.length = 0;
    await memory.store.add({ layer: OWL, text: '組織の進捗は一行ずつ伝える決まり', by: { kind: 'human' } });
    await memory.store.add({ layer: FOX, text: '個人の返事は結論を最初に書く決まり', by: { kind: 'human' } });
    await learner.learnNow();
    const sortCalls = calls.filter((call) => call.kind === 'sort');
    assert.equal(sortCalls.length, 2, 'ワークスペースの違う bot の記憶は別の振り分け呼び出しに分ける');
    const orgSort = sortCalls.find((call) => call.billing?.tenantId === W_ORG);
    const personalSort = sortCalls.find((call) => call.billing && Object.hasOwn(call.billing, 'tenantId') && call.billing.tenantId === null);
    assert.deepEqual(orgSort?.billing, { tenantId: W_ORG, purpose: 'conversation', source: 'internal' });
    assert.deepEqual(personalSort?.billing, { tenantId: null, purpose: 'conversation', source: 'internal' });
    const orgSortText = sortItemsOf(orgSort.prompt).map((item) => item.body).join('\n');
    const personalSortText = sortItemsOf(personalSort.prompt).map((item) => item.body).join('\n');
    assert.ok(orgSortText.includes('組織の進捗') && !orgSortText.includes('個人の返事'), '組織の振り分けに個人の記憶を混ぜない');
    assert.ok(personalSortText.includes('個人の返事') && !personalSortText.includes('組織の進捗'), '個人の振り分けに組織の記憶を混ぜない');
    t.ok('振り分けも記憶を持つ bot のワークスペースごとに分ける', true);

    learner.close();
    memory.stop();
    await channels.close();
  } finally {
    activeCaseCleanups.delete(stopKeepAlive);
    clearInterval(keepAlive);
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  }
  });

  const cases = [
    payerLocks,
    twoPersonalBots,
    pausedBotLeftOut,
    billingGroupFailure,
    orgCreditExhaustionDoesNotStarvePersonal,
    sameChannelDoubleBilling,
    pleiadAgentManagedFailures,
    billingStopNeedsPlusMark,
    async function groupLimit(t) {
      const calls = [];
      let at = new Date(Date.now() + DAY).setHours(12, 0, 0, 0);
      const reset = at + 60 * 60_000;
      const internalCall = refusingCall(calls, billing => billing?.tenantId === W_ORG && at < reset,
        () => Object.assign(new Error('limit'), { backendLimit: { resetsAt: reset } }));
      const rows = orgAndPersonalRows();
      await withLearner(rows, { now: () => at, internalCall, backends: [fake, ...multiBackends()] }, async ({ learner, channels, memory }) => {
        const { mine } = await postBoth(channels);
        await learner.runNow();
        assert.equal((await learner.status()).failure, null);
        const count = tenant => calls.filter(c => c.kind === 'learner' && c.billing?.tenantId === tenant).length;
        assert.equal(count(null), 1);
        await channels.post({ channelId: mine.id, text: '覚えて: 返事は短く。', mentions: [FOX] }, { kind: 'human' });
        await learner.runNow();
        assert.equal(count(W_ORG), 1);
        assert.equal(count(null), 2);
        await channels.post({ channelId: mine.id, text: '覚えて: 日本語で。', mentions: [FOX] }, { kind: 'human' });
        await memory.store.add({ layer: FOX, text: '個人の未振り分け記憶', by: { kind: 'human' } });
        const before = await learner.status();
        const backend = rows[0].memory.backend;
        rows[0].memory.backend = 'codex';
        assert.equal((await learner.status()).limitWait, null, '接続先を替えた組の待ちは表示しない');
        rows[0].memory.backend = backend;
        const sorts = () => calls.filter(c => c.kind === 'sort').length;
        const sorted = sorts();
        at = reset + 1;
        await learner.runIfDue();
        assert.equal(count(W_ORG), 2);
        assert.equal(count(null), 2);
        assert.equal(sorts(), sorted);
        assert.equal((await learner.status()).lastRunAt, before.lastRunAt);
        assert.deepEqual(before.limitWait, { count: 1, retryAt: reset });
        assert.equal((await learner.status()).limitWait, null);
        t.ok('上限の組だけを待たせて解除後に未読を処理する', true);
      });
    },
    plusMarkedRefusalSkipsOnlyThatPayer,
    sortNightSkipsRefusedPayers,
    sortNightSkipsRemainingOfRefusedPayer,
    billingSkippedIsVisible,
    billingSkippedFollowsThePayers,
    learnAndSortShareRefusedPayers,
    billingSkippedStaysAfterLookbackExpires,
    sortUsesEachBotBackendAndSplitsByBackend,
    sortSkipsDisabledPausedAndNonBotMemories,
    refusalKeyDistinguishesBackends,
    refusalOfInactivePayerNotRecorded,
    sortStatusReturnsToGoingWhenNewPayerRefusedAfterDone,
    learnSplitsPersonalBotsByBackend,
    learnSplitsOrgBotsByBackend,
    legacyPayerCursorsAndBillingSkips,
    groupCursorsAreStoredWithoutNul,
    sortStatusCountsOnlyActiveLearnBots,
    episodeSummaryUsesEachBotBackend,
    sortReloadsPrefsBeforeSorting,
    botBackendSwitchedToNewGroup,
    botMovedToExistingGroup,
    defaultBackendChanged,
    botBackendSwitchedAndReturned,
    refusedBotMovedToAdvancedGroup,
    botMovedAcrossWorkspaces,
    unavailablePayerSuccessThenPersonal,
    unavailablePayerRefusedThenPersonal,
    personalUnavailablePersonalSendsEachOnce,
    legacyPr488GroupCursorsMigration,
    pausedBotResumedKeepsItsCursor,
    laggingBotDoesNotRewindAdvancedBot,
    stoppedBeforeCallKeepsCursor,
    stoppedAfterCallKeepsCursor,
    pausedSameSinceBotDuringCallKeepsCursor,
    pausedSameSinceBotDuringCallWritesLiveCandidates,
    pausedSameSinceBotDuringWriteKeepsCursor,
    stoppedDuringConcernKeepsCursor,
    pausedSameSinceBotDuringCallSkipsOnlyItsConcern,
    stoppedDuringTierKeepsCursor,
    pausedSameSinceBotDuringCallSkipsOnlyItsTier,
    legacyPathStopKeepsCursor,
    partialStopCountsAsAsked,
    resumedBotAfterSkipKeepsCursor,
    sortOnlyRefusalDoesNotWarnOldStatements,
  ];
  for (const fn of cases) {
    try {
      await runCaseWithTimeout(fn.name, () => fn(t));
    } catch (err) {
      t.ok(fn.name, false, err?.message ?? String(err));
    }
  }
}

/** 払い先を読めない bot は unavailable の群になり、個人の群に混ざらない */
async function payerLocks(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-learn-billing-'));
  const keepAlive = setInterval(() => {}, 1000);
  try {
    const rows = [
      { id: OWL, name: 'owl', plain: false, workspaceId: W_ORG, workspaceUnavailable: true, memory: memoryOf() },
      { id: FOX, name: 'fox', plain: false, memory: memoryOf() },
    ];
    const { calls, learner, channels, memory, side } = await learnerOf(dir, rows);
    const channel = await channels.create({ name: 'unread-org', members: [OWL] }, { kind: 'human' });
    await channels.post({ channelId: channel.id, text: '覚えて: 読めない組織の進捗は一行ずつ伝えてください。', mentions: [OWL] }, { kind: 'human' });
    const chat = `fake-${crypto.randomUUID()}`;
    for (const prompt of ['はじめまして。', '覚えて: 個人の返事は結論を最初に書いてください。']) {
      await fake.runTurn({ sessionId: chat, prompt, cwd: dir, mode: 'default', model: '',
        emit: () => {}, onPromptDelivered: () => {}, askPermission: async () => ({ allow: true }) });
    }
    side.set(chat, { backend: 'fake', lastModified: Date.now(), bot: { botId: FOX, kind: 'dm' } });
    await learner.runNow();
    const learnerCalls = calls.filter((call) => call.kind === 'learner');
    const blocked = learnerCalls.find((call) => call.billing?.unavailable === true);
    const personal = learnerCalls.find((call) => call.billing && call.billing.tenantId === null && call.billing.unavailable !== true);
    assert.equal(learnerCalls.length, 2, '払い先を読めない bot は個人の群に混ぜず別の呼び出しにする');
    assert.ok(blocked, 'workspaceUnavailable の bot は unavailable の群になる');
    assert.equal(blocked.billing.unavailable, true);
    assert.ok(personal, '個人の bot は unavailable の群に入らない');
    const blockedText = statementsOf(blocked.prompt).map((item) => item.text).join('\n');
    const personalText = statementsOf(personal.prompt).map((item) => item.text).join('\n');
    assert.ok(blockedText.includes('読めない組織') && !blockedText.includes('個人の返事'), 'unavailable の呼び出しに個人の発言を混ぜない');
    assert.ok(personalText.includes('個人の返事') && !personalText.includes('読めない組織'), '個人の呼び出しに unavailable の発言を混ぜない');
    t.ok('払い先を読めない bot は unavailable の群になり、個人の群に混ざらない', true);
    learner.close();
    memory.stop();
    await channels.close();
  } finally {
    clearInterval(keepAlive);
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  }
}

/** 個人の bot が 2 つでも、夜の整理の呼び出しは 1 回のまま */
async function twoPersonalBots(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-learn-billing-'));
  const keepAlive = setInterval(() => {}, 1000);
  try {
    const rows = [
      { id: FOX, name: 'fox', plain: false, memory: memoryOf() },
      { id: BEAR, name: 'bear', plain: false, memory: memoryOf() },
    ];
    const { calls, learner, channels, memory, side } = await learnerOf(dir, rows);
    for (const [botId, text] of [[FOX, '覚えて: 個人の返事は結論を最初に書いてください。'], [BEAR, '覚えて: もう1人の個人の bot にも同じ結論を先に書いてください。']]) {
      const chat = `fake-${crypto.randomUUID()}`;
      for (const prompt of ['はじめまして。', text]) {
        await fake.runTurn({ sessionId: chat, prompt, cwd: dir, mode: 'default', model: '',
          emit: () => {}, onPromptDelivered: () => {}, askPermission: async () => ({ allow: true }) });
      }
      side.set(chat, { backend: 'fake', lastModified: Date.now(), bot: { botId, kind: 'dm' } });
    }
    await learner.runNow();
    const learnerCalls = calls.filter((call) => call.kind === 'learner');
    assert.equal(learnerCalls.length, 1, '個人の bot が 2 つでも夜の整理の呼び出しは 1 回');
    assert.equal(learnerCalls[0].billing.tenantId, null);
    assert.notEqual(learnerCalls[0].billing.unavailable, true);
    const both = statementsOf(learnerCalls[0].prompt).map((item) => item.text).join('\n');
    assert.ok(both.includes('個人の返事') && both.includes('もう1人の個人'), '2 人の個人の発言を同じ呼び出しに入れる');
    t.ok('個人の bot が 2 つのとき夜の整理の呼び出しは 1 回のまま', true);
    learner.close();
    memory.stop();
    await channels.close();
  } finally {
    clearInterval(keepAlive);
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  }
}

/** 整理を止めている bot の気がかりと既存の記憶は、一緒に宛てた発言からも群に入れない */
async function pausedBotLeftOut(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-learn-billing-'));
  const keepAlive = setInterval(() => {}, 1000);
  try {
    const rows = [
      { id: FOX, name: 'fox', plain: false, memory: memoryOf() },
      { id: BAT, name: 'bat', plain: false, memory: memoryOf({ paused: true }) },
    ];
    const applied = [];
    const brain = {
      loops(botId) {
        return botId === BAT ? [{ id: 'c-paused', text: '止めたbotの気がかり', taint: null }] : [];
      },
      applyLoops(botId, ops) {
        applied.push(botId);
        return { applied: ops };
      },
    };
    const { calls, learner, channels, memory } = await learnerOf(dir, rows, { brain });
    await memory.store.add({ layer: FOX, text: '動いているbotの既存の記憶', by: { kind: 'human' } });
    await memory.store.add({ layer: BAT, text: '止めたbotの記憶', by: { kind: 'human' } });
    const channel = await channels.create({ name: 'both', members: [FOX, BAT] }, { kind: 'human' });
    await channels.post({ channelId: channel.id, text: '覚えて: 動いている bot の返事は短くしてください。', mentions: [FOX, BAT] }, { kind: 'human' });
    await learner.runNow();
    const prompt = calls.find((call) => call.kind === 'learner')?.prompt ?? '';
    assert.ok(prompt.includes('動いているbotの既存の記憶'), '整理している bot の記憶はプロンプトに残る');
    assert.ok(!prompt.includes('止めたbotの記憶'), '整理を止めている bot の記憶はプロンプトに入れない');
    assert.ok(!prompt.includes('止めたbotの気がかり'), '整理を止めている bot の気がかりはプロンプトに入れない');
    assert.deepEqual(applied, [], '整理を止めている bot の気がかりは解決済みにしない');
    t.ok('整理を止めている bot の気がかりと記憶は群に入れない', true);
    learner.close();
    memory.stop();
    await channels.close();
  } finally {
    clearInterval(keepAlive);
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  }
}

/**
 * 組織の群だけが払い先の理由で落ちても、個人の群は 1 回のまま、要約と次の夜の整理は止まらず、
 * 組織の発言は次の回に組織の払い先で呼ばれる
 */
async function billingGroupFailure(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-learn-billing-'));
  const keepAlive = setInterval(() => {}, 1000);
  try {
    const rows = [
      { id: OWL, name: 'owl', plain: false, workspaceId: W_ORG, memory: memoryOf() },
      { id: FOX, name: 'fox', plain: false, memory: memoryOf() },
    ];
    const calls = [];
    const { learner, channels, memory, side } = await learnerOf(dir, rows, {
      internalCall: async (req) => {
        calls.push(req);
        if (req.billing?.tenantId === W_ORG) throw new PlusModelError('pc_not_in_workspace', 'not in workspace');
        const out = await fake.internalTurn({ prompt: req.prompt, kind: req.kind });
        if (req.kind === 'learner') {
          const body = JSON.parse(out.text);
          body.concerns = [{ botId: BAT, id: 'c-paused', status: 'resolved', sourceIndexes: [0] }];
          return { text: JSON.stringify(body), callId: `call-${calls.length}` };
        }
        return { ...out, callId: `call-${calls.length}` };
      },
    });
    const channel = await channels.create({ name: 'org-work', members: [OWL] }, { kind: 'human' });
    await channels.post({ channelId: channel.id, text: '覚えて: 組織の進捗は一行ずつ伝えてください。', mentions: [OWL] }, { kind: 'human' });
    const chat = `fake-${crypto.randomUUID()}`;
    for (const prompt of ['はじめまして。', '覚えて: 個人の返事は結論を最初に書いてください。']) {
      await fake.runTurn({ sessionId: chat, prompt, cwd: dir, mode: 'default', model: '',
        emit: () => {}, onPromptDelivered: () => {}, askPermission: async () => ({ allow: true }) });
    }
    side.set(chat, { backend: 'fake', lastModified: Date.now(), bot: { botId: FOX, kind: 'dm' } });

    await learner.runNow();
    const personalLearner = () => calls.filter((call) => call.kind === 'learner' && call.billing && call.billing.tenantId === null && call.billing.unavailable !== true);
    assert.equal(learner.isHalted(), false, '組織の群が落ちても夜の整理は止まらない');
    const skipped = (await learner.status()).billingSkipped;
    assert.equal(skipped?.count, 1, '飛ばした払い先の数を状態に残す');
    assert.deepEqual([skipped?.personal, skipped?.org, skipped?.codes], [0, 1, ['pc_not_in_workspace']], '払い先の種類（組織）と断りのコードだけを持つ');
    assert.equal(personalLearner().length, 1, '個人の群の呼び出しは 1 回のまま');

    const orgEpisode = await learner.summarizeEpisode({ botId: OWL, channelId: channel.id, threadId: 'thread-org',
      posts: [{ id: 'p-org', author: { kind: 'human' }, text: '覚えて: 組織の要約も一行にしてください。', at: Date.now() }], previous: '' });
    assert.equal(orgEpisode, null, '組織の要約は払い先の理由で飛ばす');
    assert.equal(learner.isHalted(), false, '組織の要約が落ちても共有の停止にしない');
    const personalEpisode = await learner.summarizeEpisode({ botId: FOX, channelId: channel.id, threadId: 'thread-fox',
      posts: [{ id: 'p-fox', author: { kind: 'human' }, text: '覚えて: 個人の要約は結論を先に書いてください。', at: Date.now() }], previous: '' });
    assert.ok(personalEpisode?.text, '個人の bot の要約は止まらない');
    assert.equal(learner.isHalted(), false);

    const second = await learner.runNow();
    assert.notEqual(second.skipped, 'halted', '次の夜の整理が止まらない');
    assert.equal(learner.isHalted(), false);
    assert.equal(personalLearner().length, 1, 'やり直しても済んだ個人の群はもう呼ばない');
    const orgCalls = calls.filter((call) => call.kind === 'learner' && call.billing?.tenantId === W_ORG);
    assert.ok(orgCalls.length >= 2, '組織の発言は次の回にも呼ばれる');
    const again = statementsOf(orgCalls.at(-1).prompt).map((item) => item.text).join('\n');
    assert.ok(again.includes('組織の進捗'), '次の回は組織の払い先で組織の発言を呼ぶ');
    t.ok('組織の群が落ちても個人は 1 回のまま、要約と次の夜の整理は止まらない', true);

    learner.close();
    memory.stop();
    await channels.close();
  } finally {
    clearInterval(keepAlive);
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  }
}

/** 問題 1: 同じチャンネルに組織の bot と個人の bot がいても、個人の分を二重に払わない */
async function sameChannelDoubleBilling(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-learn-billing-'));
  const keepAlive = setInterval(() => {}, 1000);
  try {
    const rows = [
      { id: OWL, name: 'owl', plain: false, workspaceId: W_ORG, memory: memoryOf() },
      { id: FOX, name: 'fox', plain: false, memory: memoryOf() },
    ];
    const calls = [];
    let orgFail = true;
    const { learner, channels, memory } = await learnerOf(dir, rows, {
      internalCall: async (req) => {
        calls.push(req);
        if (orgFail && req.billing?.tenantId === W_ORG) throw new PlusModelError('pc_not_in_workspace', 'not in workspace');
        const out = await fake.internalTurn({ prompt: req.prompt, kind: req.kind });
        return { ...out, callId: `call-${calls.length}` };
      },
    });
    const channel = await channels.create({ name: 'shared-room', members: [OWL, FOX], workspaceId: W_ORG }, { kind: 'human' });
    await channels.post({ channelId: channel.id, text: '覚えて: 共有チャンネルの返事は結論から先に書いてください。', mentions: [OWL, FOX] }, { kind: 'human' });
    await channels.post({ channelId: channel.id, text: '覚えて: 個人の bot 宛ての補足は短く添えてください。', mentions: [FOX] }, { kind: 'human' });

    await learner.runNow();
    const personalCalls = () => calls.filter((call) => call.kind === 'learner' && call.billing && call.billing.tenantId === null && call.billing.unavailable !== true);
    assert.equal(personalCalls().length, 1, '1 回目の整理で個人の呼び出しが 1 回走る');
    assert.equal((await memory.list({ layer: FOX })).length, 2, '個人の bot の記憶が書かれる');
    assert.equal((await memory.list({ layer: OWL })).length, 0, '落ちた組織の bot の記憶はまだ書かれない');

    await learner.runNow();
    assert.equal(personalCalls().length, 1, '同じチャンネルの組織が落ち続けても、個人の分をもう一度払わない');

    orgFail = false;
    await learner.runNow();
    assert.equal(personalCalls().length, 1, '組織が直ってやり直しても、個人の分はもう呼ばない');
    assert.equal((await memory.list({ layer: OWL })).length, 1, '直った後は組織の bot の記憶だけが書かれる');
    t.ok('同じチャンネルに組織と個人の bot が居ても、個人の分を二重に払わない', true);

    learner.close();
    memory.stop();
    await channels.close();
  } finally {
    clearInterval(keepAlive);
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  }
}

/** 問題 2: 組織の払い先がクレジット切れ等で落ち続けても、同じチャンネルにいる個人の整理は進み続ける */
async function orgCreditExhaustionDoesNotStarvePersonal(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-learn-billing-'));
  const keepAlive = setInterval(() => {}, 1000);
  try {
    const rows = [
      { id: OWL, name: 'owl', plain: false, workspaceId: W_ORG, memory: memoryOf() },
      { id: FOX, name: 'fox', plain: false, memory: memoryOf() },
    ];
    const calls = [];
    const { learner, channels, memory, bots, host } = await learnerOf(dir, rows, {
      internalCall: async (req) => {
        calls.push(req);
        if (req.billing?.tenantId === W_ORG) throw new PlusError({ status: 429, code: 'insufficient_balance', message: 'insufficient balance' });
        const out = await fake.internalTurn({ prompt: req.prompt, kind: req.kind });
        return { ...out, callId: `call-${calls.length}` };
      },
    });
    const channel = await channels.create({ name: 'shared-busy', members: [OWL, FOX], workspaceId: W_ORG }, { kind: 'human' });
    // 1 束の上限（40 件）を超える組織向け投稿の後ろに、同じチャンネルの個人向け投稿を置く
    for (let i = 0; i < 45; i++) {
      await channels.post({ channelId: channel.id, text: `覚えて: 組織のルール ${i + 1} 番目を確認してください。`, mentions: [OWL] }, { kind: 'human' });
    }
    await channels.post({ channelId: channel.id, text: '覚えて: 同じチャンネルでも個人の 1 つ目の整理は進んでください。', mentions: [FOX] }, { kind: 'human' });

    const personalCalls = () => calls.filter((call) => call.kind === 'learner' && call.billing && call.billing.tenantId === null && call.billing.unavailable !== true);
    await learner.runNow();
    assert.equal(learner.isHalted(), false, '組織のクレジット切れで全体の停止（halted）にならない');
    assert.equal((await learner.status()).failure, null, '組織のクレジット切れで全体の失敗待ちにならない');
    assert.equal(personalCalls().length, 1, '45 件の組織投稿が落ちていても、同じチャンネルの個人の整理が走る');
    assert.ok((await memory.list({ layer: FOX })).some((entry) => entry.text.includes('個人の 1 つ目の整理')), '個人の 1 つ目の記憶が書かれる');

    // 2 回目: 組織が引き続きクレジット切れでも、同じチャンネルに追加された個人の新しい投稿が進み、前の分は再請求しない
    await channels.post({ channelId: channel.id, text: '覚えて: 組織が落ち続けても個人の 2 つ目の整理も進んでください。', mentions: [FOX] }, { kind: 'human' });
    await learner.runNow();
    assert.equal(learner.isHalted(), false);
    assert.equal(personalCalls().length, 2, '新しい個人の投稿の分だけ 2 回目の呼び出しが走る');
    const secondPrompt = statementsOf(personalCalls().at(-1).prompt).map((item) => item.text).join('\n');
    assert.ok(secondPrompt.includes('個人の 2 つ目の整理') && !secondPrompt.includes('個人の 1 つ目の整理'), '個人の 2 回目は新しい投稿だけを読む');
    assert.ok((await memory.list({ layer: FOX })).some((entry) => entry.text.includes('個人の 2 つ目の整理')), '個人の 2 つ目の記憶が書かれる');

    // エピソード要約も組織のクレジット切れで全体の停止にせず、個人の要約を止めない
    const orgEpisode = await learner.summarizeEpisode({ botId: OWL, channelId: channel.id, threadId: 'thread-org-credit',
      posts: [{ id: 'p-org-credit', author: { kind: 'human' }, text: '覚えて: 組織の要約はクレジット切れで飛ばす。', at: Date.now() }], previous: '' });
    assert.equal(orgEpisode, null, '組織のクレジット切れで要約は飛ばす');
    assert.equal(learner.isHalted(), false, '組織のクレジット切れ要約で共有の停止にしない');
    const personalEpisode = await learner.summarizeEpisode({ botId: FOX, channelId: channel.id, threadId: 'thread-fox-credit',
      posts: [{ id: 'p-fox-credit', author: { kind: 'human' }, text: '覚えて: 個人の要約は続けてください。', at: Date.now() }], previous: '' });
    assert.ok(personalEpisode?.text, '組織がクレジット切れでも個人の要約は進む');

    // 再起動後も払い先ごとのカーソルが保たれ、個人は再請求されない
    learner.close();
    const restarted = createMemoryLearner({ dataDir: dir, channels, bots, memory, host, clock,
      readMessages: async (id) => fake.getMessages(id), listSessions: async () => [] });
    await restarted.start();
    await restarted.runNow();
    assert.equal(personalCalls().length, 2, '再起動後も済んだ個人の投稿をもう一度呼ばない');
    t.ok('組織のクレジット切れが続いても、同じチャンネルの個人の整理は止まらず二重にも払わない', true);

    restarted.close();
    memory.stop();
    await channels.close();
  } finally {
    clearInterval(keepAlive);
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  }
}

/** Pleiad Agent の internalTurn 経由で (a) PlusModelError と (b) 中継 429 が起きても、個人と振り分けが進む */
async function pleiadAgentManagedFailures(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-learn-pa-'));
  const keepAlive = setInterval(() => {}, 1000);
  const fixture = await startPleiadAgentFixture({
    token: 'passthrough-key',
    reply: async (body) => {
      const prompt = String(body.messages?.at(-1)?.content ?? '');
      const kind = prompt.includes('<pleiad-memory-sort>') ? 'sort' : prompt.includes('<pleiad-memory-episode>') ? 'episode' : 'learner';
      return (await fake.internalTurn({ prompt, kind })).text;
    },
  });
  let mode = 'auth-error';
  const proxy = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    if (mode === 'proxy-429' && req.headers['x-pleiad-tenant'] === W_ORG) {
      res.writeHead(429, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'insufficient_balance', detail: 'upstream-body-ignored' } }));
      return;
    }
    const upstream = await fetch(fixture.model.baseUrl + '/chat/completions', {
      method: req.method,
      headers: { 'content-type': 'application/json', authorization: req.headers.authorization ?? '' },
      body,
    });
    res.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') || 'text/event-stream' });
    res.end(Buffer.from(await upstream.arrayBuffer()));
  });
  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  const proxyUrl = `http://127.0.0.1:${proxy.address().port}`;
  const savedEnv = {};
  for (const key of Object.keys(fixture.env)) savedEnv[key] = process.env[key];
  Object.assign(process.env, fixture.env, { PLEIAD_AGENT_MODEL: '', PLEIAD_AGENT_BASE_URL: '', PLEIAD_AGENT_API_KEY: '' });

  const { backend: pleiadAgent } = await import('../../core/backends/pleiad-agent.mjs');
  const plus = {
    url: new URL(proxyUrl + '/v1/chat/completions'),
    async models() { return { fixture: { label: 'Fixture', vision: false, context: 32_000 } }; },
    async authorization(model, signal, billing) {
      if (billing?.tenantId === W_ORG) {
        if (mode === 'auth-error') throw new PlusModelError('pc_not_in_workspace', 'not in workspace');
        return { key: 'org-key', headers: { 'x-pleiad-tenant': W_ORG } };
      }
      return { key: 'passthrough-key', headers: {} };
    },
  };
  pleiadAgent.attachHost({ pleiadAgentPlus: plus, pleiadAgentModelKey: async () => null });

  try {
    // 組織の bot を bots.list の先頭に置く
    const rows = [
      { id: OWL, name: 'owl', plain: false, workspaceId: W_ORG, memory: memoryOf() },
      { id: FOX, name: 'fox', plain: false, memory: memoryOf() },
    ];
    const bots = {
      get: async ({ botId }) => rows.find((b) => b.id === botId) ?? null,
      list: async () => rows.map((b) => structuredClone(b)),
    };
    const channels = createChannelService({ places: channelPlaces(), ownerUid: () => 'u_owner', dir: path.join(dir, 'channels') });
    await channels.start();
    const memory = createMemoryService({ dataDir: dir, places: await memoryPlaces([OWL, FOX, BEAR, BAT, OWL2, OWL3]), channels });
    await memory.start();
    const calls = [];
    const host = {
      store: {
        getAll: async () => ({}), get: async () => ({}),
        getPrefs: async () => ({ backend: 'pleiad-agent', memoryEpisodeSummary: true }),
        setMeta: async () => {}, setMode: async () => {}, setModel: async () => {}, setSessionData: async () => {},
      },
      getBackend: (id) => (id === 'pleiad-agent' ? pleiadAgent : null),
      listBackends: () => [pleiadAgent],
      resolveModel: async () => 'fixture',
      resolveEffort: async () => '',
      internalCall: async (req) => {
        calls.push(req);
        const out = await req.backend.internalTurn({
          prompt: req.prompt, model: req.model, effort: req.effort, cwd: req.cwd, billing: req.billing,
        });
        return { ...out, callId: `call-${calls.length}` };
      },
    };
    const learner = createMemoryLearner({
      dataDir: dir, channels, bots, memory, host, clock,
      readMessages: async () => [],
      listSessions: async () => [],
    });

    const channel = await channels.create({ name: 'pa-shared', members: [OWL, FOX], workspaceId: W_ORG }, { kind: 'human' });
    await channels.post({ channelId: channel.id, text: '覚えて: 組織の投稿 1 件目です。', mentions: [OWL] }, { kind: 'human' });
    await channels.post({ channelId: channel.id, text: '覚えて: 個人の投稿 1 件目は止まらずに進んでください。', mentions: [FOX] }, { kind: 'human' });
    await memory.store.add({ layer: FOX, text: '個人の振り分け 1 件目の記憶', by: { kind: 'human' } });

    // (a) authorization が PlusModelError('pc_not_in_workspace') を投げる場面
    const first = await learner.runNow();
    const personalLearnerCalls = () => calls.filter((call) => call.kind === 'learner' && call.billing?.tenantId === null);
    assert.equal(learner.isHalted(), false, 'Pleiad Agent 経由の PlusModelError でも halted にならない');
    assert.equal((await learner.status()).failure, null);
    assert.equal(personalLearnerCalls().length, 1, '組織が先頭でも個人の整理が呼ばれる');
    assert.ok((await memory.list({ layer: FOX })).some((entry) => entry.text.includes('個人の投稿 1 件目')), '個人の記憶が書かれる');
    assert.ok(first.sorted >= 1, '振り分けも走る');

    // (b) 中継が 429 を返す場面
    mode = 'proxy-429';
    await channels.post({ channelId: channel.id, text: '覚えて: 中継 429 でも個人の投稿 2 件目は進んでください。', mentions: [FOX] }, { kind: 'human' });
    await memory.store.add({ layer: FOX, text: '個人の振り分け 2 件目の記憶', by: { kind: 'human' } });
    const second = await learner.runNow();
    assert.equal(learner.isHalted(), false, 'Pleiad Agent 経由の中継 429 でも halted にならない');
    assert.equal((await learner.status()).failure, null);
    assert.equal(personalLearnerCalls().length, 2, '中継 429 でも個人の整理が 2 回目として進む');
    assert.ok((await memory.list({ layer: FOX })).some((entry) => entry.text.includes('個人の投稿 2 件目')), '個人の 2 件目の記憶が書かれる');
    assert.ok(second.sorted >= 1, '中継 429 でも振り分けが走る');

    // internalTurn が投げる失敗には Plus の断りの印が付く（learn の isBillingStop はこの印だけを見る。状態コードだけの Error は印にならない）
    mode = 'proxy-429';
    const refused = await pleiadAgent.internalTurn({ prompt: 'hi', model: 'fixture', cwd: dir,
      billing: { tenantId: W_ORG, purpose: 'conversation', source: 'internal' } }).then(() => null, (error) => error);
    assert.ok(refused instanceof Error, '中継 429 で internalTurn は投げる');
    assert.equal(refused.status, 429);
    assert.equal(refused.plusStop, true, 'Plus の断りには plusStop の印を付ける');
    const refusedPersonal = await pleiadAgent.internalTurn({ prompt: 'hi', model: 'fixture', cwd: dir,
      billing: { tenantId: null, purpose: 'conversation', source: 'internal' } }).then(() => null, (error) => error);
    assert.equal(refusedPersonal, null, '断られていない払い先の呼び出しは投げない');

    // 通常の会話ターンでは利用者向けの失敗文を変えない
    mode = 'auth-error';
    const turnEvents = [];
    await pleiadAgent.runTurn({
      prompt: 'hi', hostSessionId: `pa-${crypto.randomUUID()}`, cwd: dir, mode: 'plan', model: 'fixture',
      emit: (ev) => turnEvents.push(ev), onPromptDelivered: () => {}, askPermission: async () => ({ allow: false }),
      billing: { tenantId: W_ORG, purpose: 'conversation', source: 'conversation' },
    });
    const turnResult = turnEvents.find((ev) => ev.type === 'turnResult');
    assert.equal(turnResult?.outcome, 'error');
    assert.equal(turnResult?.error, 'Pleiad Agent could not complete the turn', '会話画面のエラー文は変えない');

    t.ok('Pleiad Agent の internalTurn 経由でも PlusModelError と中継 429 で個人と振り分けが進む', true);
    learner.close();
    memory.stop();
    await channels.close();
  } finally {
    clearInterval(keepAlive);
    pleiadAgent.attachHost({ pleiadAgentPlus: undefined, pleiadAgentModelKey: undefined });
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await new Promise((resolve) => proxy.close(resolve));
    await fixture.close();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  }
}

async function learnerOf(dir, rows, { brain = null, internalCall = null, now, defaultBackend = 'fake', backends = null, readPrefs = null } = {}) {
  const signal = currentCaseSignal;
  const prefs = { backend: defaultBackend, memoryEpisodeSummary: true };
  const bots = {
    get: async ({ botId }) => rows.find((b) => b.id === botId) ?? null,
    list: async () => (signal?.aborted ? [] : rows.map((b) => structuredClone(b))),
  };
  const channels = createChannelService({ places: channelPlaces(), ownerUid: () => 'u_owner', dir: path.join(dir, 'channels'), ...(now ? { now } : {}) });
  await channels.start();
  const memory = createMemoryService({ dataDir: dir, places: await memoryPlaces([OWL, FOX, BEAR, BAT, OWL2, OWL3]), channels });
  await memory.start();
  const side = new Map();
  const calls = [];
  const backendList = backends ?? [fake];
  const backendMap = new Map(backendList.map((b) => [b.id, b]));
  const host = {
    store: {
      getAll: async () => Object.fromEntries(side), get: async (id) => side.get(id) ?? {},
      getPrefs: async () => ({ ...prefs }),
      setMeta: async () => {}, setMode: async () => {}, setModel: async () => {}, setSessionData: async () => {},
    },
    getBackend: (id) => backendMap.get(id) ?? null, listBackends: () => backendList,
    resolveModel: async () => '', resolveEffort: async () => '',
    internalCall: internalCall ?? (async (req) => {
      calls.push(req);
      const out = await fake.internalTurn({ prompt: req.prompt, kind: req.kind });
      if (req.kind === 'learner') {
        const body = JSON.parse(out.text);
        body.concerns = [{ botId: BAT, id: 'c-paused', status: 'resolved', sourceIndexes: [0] }];
        return { text: JSON.stringify(body), callId: `call-${calls.length}` };
      }
      return { ...out, callId: `call-${calls.length}` };
    }),
  };
  const learner = createMemoryLearner({
    dataDir: dir, channels, bots, memory, brain, host, clock, ...(now ? { now } : {}), ...(readPrefs ? { readPrefs } : {}),
    readMessages: async (id) => fake.getMessages(id),
    listSessions: async () => [...side].map(([id, meta]) => ({ id, ...meta })),
  });
  return { calls, learner, channels, memory, side, host, bots, prefs };
}

/**
 * 後でよい 2: 払い先が理由の停止（isBillingStop）は、Plus の断りの印だけで決める。
 * ほかの backend の 429・403・状態コードだけ・課金っぽいコードだけの Error は、今までどおり全体の停止（halted）にする
 */
async function billingStopNeedsPlusMark(t) {
  const others = {
    '状態 429 だけ（ほかの backend の過負荷）': () => Object.assign(new Error('Too Many Requests'), { status: 429 }),
    '状態 403 だけ': () => Object.assign(new Error('Forbidden'), { status: 403 }),
    '状態 402 だけ': () => Object.assign(new Error('Payment Required'), { status: 402 }),
    '課金っぽいコードだけ（rate_limited）': () => Object.assign(new Error('slow down'), { code: 'rate_limited' }),
    'pc_ で始まるコードだけ': () => Object.assign(new Error('not allowed'), { code: 'pc_not_in_workspace' }),
    'Plus への接続失敗（network）': () => new PlusError({ code: 'network', message: 'fetch failed' }),
  };
  for (const [label, make] of Object.entries(others)) {
    const calls = [];
    await withLearner(orgAndPersonalRows(), { internalCall: refusingCall(calls, (billing) => billing?.tenantId === W_ORG, make) }, async ({ learner, channels }) => {
      await postBoth(channels);
      await assert.rejects(learner.runNow(), `${label}: 払い先の理由にせず、夜の整理を失敗させる`);
      assert.equal(learner.isHalted(), true, `${label}: 全体の停止（halted）になる`);
      assert.equal((await learner.status()).billingSkipped, null, `${label}: 飛ばした払い先として数えない`);
    });
  }
  t.ok('Plus の印の無い 429・403・402・課金っぽいコードだけ・接続失敗は、今までどおり全体の停止', true);
}

/** 後でよい 2: Plus の断りの印（plusStop・Plus の例外クラス）が付いていれば、その払い先だけを飛ばして個人は進む */
async function plusMarkedRefusalSkipsOnlyThatPayer(t) {
  const refusals = {
    '印だけ（状態もコードも無い）': () => Object.assign(new Error('Plus refused the call'), { plusStop: true }),
    'pleiad-agent が付ける形（状態・コード・印）': () => Object.assign(new Error('Pleiad Agent could not complete the turn'), { plusStop: true, status: 429, code: 'insufficient_balance' }),
    'PlusError の 429': () => new PlusError({ status: 429, code: 'insufficient_balance', message: 'insufficient balance' }),
    'PlusModelError': () => new PlusModelError('pc_not_in_workspace', 'not in workspace'),
  };
  for (const [label, make] of Object.entries(refusals)) {
    const calls = [];
    await withLearner(orgAndPersonalRows(), { internalCall: refusingCall(calls, (billing) => billing?.tenantId === W_ORG, make) }, async ({ learner, channels, memory }) => {
      await postBoth(channels);
      await learner.runNow();
      assert.equal(learner.isHalted(), false, `${label}: 全体の停止にしない`);
      assert.equal((await learner.status()).failure, null, `${label}: 失敗待ちにもしない`);
      const personal = calls.filter((call) => call.kind === 'learner' && call.billing?.tenantId === null);
      assert.equal(personal.length, 1, `${label}: 個人の整理は進む`);
      assert.ok((await memory.list({ layer: FOX })).some((entry) => entry.text.includes('個人の返事')), `${label}: 個人の記憶が書かれる`);
      assert.equal((await learner.status()).billingSkipped?.count, 1, `${label}: 飛ばした払い先は 1 つ`);
    });
  }
  t.ok('Plus の断りの印（plusStop・PlusError・PlusModelError）が付いた失敗は、その払い先だけを飛ばす', true);
}

/**
 * 後でよい 3: 振り分けで払い先の断りは、連続失敗（SORT_FAILED_STREAK）に数えない。
 * 断られた払い先の記憶は今夜の対象から外し、次の払い先の束へ進む（断られた呼び出しは支払いが起きていないので段も付けない）
 */
async function sortNightSkipsRefusedPayers(t) {
  const rows = () => [
    { id: OWL, name: 'owl', plain: false, workspaceId: W_ORG, memory: memoryOf() },
    { id: OWL2, name: 'owl2', plain: false, workspaceId: W_ORG2, memory: memoryOf() },
    { id: OWL3, name: 'owl3', plain: false, workspaceId: W_ORG3, memory: memoryOf() },
    { id: FOX, name: 'fox', plain: false, memory: memoryOf() },
  ];
  const addMemories = async (memory) => {
    // 組織の 3 つの払い先の記憶を、個人の記憶より前（at の昇順）に置く。同じ時刻にならないよう間を空ける
    for (const layer of [OWL, OWL2, OWL3]) {
      await memory.store.add({ layer, text: `組織の記憶 ${layer}`, by: { kind: 'human' } });
      await pause(5);
    }
    for (const n of [1, 2]) {
      await memory.store.add({ layer: FOX, text: `個人の記憶 ${n}`, by: { kind: 'human' } });
      await pause(5);
    }
  };

  // (a) 払い先の断り（Plus の 429）が 3 つ続いても、個人の記憶は振り分けられ、失敗の数にも入らない
  const calls = [];
  await withLearner(rows(), { internalCall: refusingCall(calls, (billing) => billing?.tenantId != null,
    () => new PlusError({ status: 429, code: 'insufficient_balance', message: 'insufficient balance' })) }, async ({ learner, memory }) => {
    await addMemories(memory);
    const run = await learner.runNow();
    assert.equal(run.sorted, 2, '組織の払い先が先に 3 つ断られても、個人の 2 件は振り分けられる');
    assert.ok((await memory.list({ layer: FOX })).every((entry) => entry.tier), '個人の記憶に段が付く');
    for (const layer of [OWL, OWL2, OWL3]) {
      assert.ok((await memory.list({ layer })).every((entry) => !entry.tier), `断られた払い先の記憶（${layer}）には段を付けない`);
    }
    const sort = await learner.sortStatus();
    assert.notEqual(sort.status, 'done', '断られた払い先の記憶が 1 束に収まっても、残っていれば done にしない');
    assert.notEqual(sort.status, 'failed', '払い先の断りで振り分けを failed にしない');
    assert.equal(sort.failures, 0, '払い先の断りは失敗の数に入れない');
    const sortCalls = calls.filter((call) => call.kind === 'sort');
    assert.equal(sortCalls.filter((call) => call.billing?.tenantId != null).length, 3, '断られた払い先は 1 晩に 1 回ずつだけ呼ぶ（同じ払い先を繰り返さない）');
    assert.equal(sortCalls.filter((call) => call.billing?.tenantId === null).length, 1, '個人の束は 1 回呼ぶ');
    assert.equal(learner.isHalted(), false);
    assert.equal((await learner.status()).failure, null);
  });

  // (b) 払い先の理由ではない失敗は今までどおり連続失敗に数え、3 束続けば打ち切って failed にする
  const failingCalls = [];
  await withLearner(rows(), { internalCall: refusingCall(failingCalls, (billing) => billing?.tenantId != null,
    () => new Error('sort backend crashed')) }, async ({ learner, memory }) => {
    await addMemories(memory);
    const run = await learner.runNow();
    assert.equal(run.sorted, 0, '払い先と関係ない失敗が 3 束続くと、その晩の振り分けは打ち切る');
    const sort = await learner.sortStatus();
    assert.equal(sort.status, 'failed');
    assert.equal(sort.failures, 3);
    assert.ok((await memory.list({ layer: FOX })).every((entry) => !entry.tier), '打ち切られた晩は個人の記憶も決めない');
  });
  t.ok('振り分けで払い先の断りは連続失敗に数えず、個人の束へ進む（ほかの失敗は今までどおり打ち切る）', true);
}

/**
 * 項目 1: 振り分けで断られた払い先に 51 件以上の記憶があっても、その払い先への振り分け呼び出しは 1 晩に 1 回だけで、
 * 残りの記憶を次の束で送り直さず、sortStatus().status は done にならない
 */
async function sortNightSkipsRemainingOfRefusedPayer(t) {
  const calls = [];
  await withLearner(orgAndPersonalRows(), {
    internalCall: refusingCall(calls, (billing) => billing?.tenantId === W_ORG,
      () => new PlusError({ status: 429, code: 'insufficient_balance', message: 'insufficient balance' })),
  }, async ({ learner, memory }) => {
    for (let i = 0; i < 55; i++) {
      await memory.store.add({ layer: OWL, text: `組織の未振り分け記憶 ${i + 1}`, by: { kind: 'human' } });
    }
    await pause(5);
    await memory.store.add({ layer: FOX, text: '個人の未振り分け記憶 1', by: { kind: 'human' } });

    const run = await learner.runNow();
    const sortCalls = calls.filter((call) => call.kind === 'sort');
    const orgSortCalls = sortCalls.filter((call) => call.billing?.tenantId === W_ORG);
    const personalSortCalls = sortCalls.filter((call) => call.billing?.tenantId === null);
    assert.equal(orgSortCalls.length, 1, '51 件以上ある断られた払い先への振り分け呼び出しは 1 晩に 1 回だけ');
    assert.equal(personalSortCalls.length, 1, '残りをスキップして個人の束へ進む');
    assert.equal(run.sorted, 1, '個人の 1 件は振り分けられる');
    assert.ok((await memory.list({ layer: OWL })).every((entry) => !entry.tier), '断られた払い先の記憶には段を付けない');
    assert.ok((await memory.list({ layer: FOX })).every((entry) => entry.tier), '個人の記憶には段が付く');
    const sort = await learner.sortStatus();
    assert.notEqual(sort.status, 'done', '断られた払い先の記憶が残っている間は done にしない');
    assert.notEqual(sort.status, 'failed', '払い先の断りで failed にしない');
    assert.equal(sort.failures, 0);
  });
  t.ok('51 件以上の記憶がある断られた払い先も 1 晩に 1 回しか呼ばず、done にしない', true);
}

/**
 * 後でよい 1: 払い先が理由で整理を飛ばしたことを status().billingSkipped に出す。
 * 払い先の種類（個人・組織）と数・断りのコード・飛ばし始めた時刻だけ。ワークスペースの ID・投稿の本文・秘密は持たない
 */
async function billingSkippedIsVisible(t) {
  let offset = 0;
  let orgFails = true;
  const calls = [];
  const secretish = () => Object.assign(new Error('Bearer sk-live-SECRET 組織の進捗'), { plusStop: true, status: 429, code: 'Bearer sk-live-SECRET' });
  let makeError = secretish;
  const internalCall = refusingCall(calls, (billing) => orgFails && billing?.tenantId === W_ORG, () => makeError());
  await withLearner(orgAndPersonalRows(), { now: () => Date.now() + offset, internalCall }, async ({ learner, channels, memory, bots, host, dir }) => {
    const rooms = await postBoth(channels);
    assert.equal((await learner.status()).billingSkipped, null, '飛ばしていないうちは null');

    const before = Date.now();
    await learner.runNow();
    const first = (await learner.status()).billingSkipped;
    assert.ok(first, '払い先の理由で飛ばしたら billingSkipped を出す');
    assert.equal(first.count, 1);
    assert.equal(first.personal, 0);
    assert.equal(first.org, 1);
    assert.deepEqual(first.codes, ['http_429'], '読めない形のコードは、そのまま出さず状態コードに置き換える');
    assert.ok(first.since >= before && first.since <= Date.now(), '飛ばし始めた時刻');
    assert.equal(first.nearLookback, false, '始めたばかりは古い発言の注意を出さない');
    const shown = JSON.stringify(await learner.status());
    for (const secret of [W_ORG, rooms.org.id, OWL, '組織の進捗', 'sk-live-SECRET', 'Bearer']) {
      assert.ok(!shown.includes(secret), `status() に ${secret === W_ORG ? 'ワークスペース ID' : secret} を載せない`);
    }

    // 同じ払い先が飛ばされ続けても、飛ばし始めた時刻は動かさない。断りのコードは新しいものにする
    makeError = () => new PlusError({ status: 429, code: 'insufficient_balance' });
    offset = 2 * DAY;
    await learner.runNow();
    const again = (await learner.status()).billingSkipped;
    assert.equal(again.since, first.since, '飛ばし始めた時刻は最初のまま');
    assert.deepEqual(again.codes, ['insufficient_balance']);
    assert.equal(again.nearLookback, false);

    // 読む範囲（14 日）に近づく・過ぎると、古い発言の注意の印が立つ
    offset = 12 * DAY;
    assert.equal((await learner.status()).billingSkipped.nearLookback, true, '14 日に近づいたら印を立てる');
    offset = 15 * DAY;
    assert.equal((await learner.status()).billingSkipped.nearLookback, true, '14 日を過ぎても印を立て続ける');
    offset = 2 * DAY;

    // 会話ごとの scoped の回は、その払い先の発言を読まなかったので、飛ばした記録を消さない
    await learner.runNow({ scope: { sessionIds: [], channelIds: [] } });
    assert.deepEqual((await learner.status()).billingSkipped, again, 'scoped の回で飛ばした記録を消さない');

    // 再起動しても残る
    learner.close();
    const restarted = createMemoryLearner({ dataDir: dir, channels, bots, memory, host, clock, now: () => Date.now() + offset,
      readMessages: async (id) => fake.getMessages(id), listSessions: async () => [] });
    await restarted.start();
    assert.deepEqual((await restarted.status()).billingSkipped, again, '再起動しても飛ばした記録は残る');

    // 払い先が直れば消える
    orgFails = false;
    await restarted.runNow();
    assert.equal((await restarted.status()).billingSkipped, null, '直って整理できたら billingSkipped を消す');
    assert.ok((await memory.list({ layer: OWL })).some((entry) => entry.text.includes('組織の進捗')), '直った後は組織の記憶が書かれる');
    restarted.close();
  });

  // 個人の払い先が断られたときは personal に数える
  await withLearner(orgAndPersonalRows(), { internalCall: refusingCall([], (billing) => billing?.tenantId === null,
    () => new PlusError({ status: 403, code: 'not_plus' })) }, async ({ learner, channels }) => {
    await postBoth(channels);
    await learner.runNow();
    const skipped = (await learner.status()).billingSkipped;
    assert.deepEqual([skipped?.count, skipped?.personal, skipped?.org, skipped?.codes], [1, 1, 0, ['not_plus']]);
  });
  t.ok('status().billingSkipped は払い先の種類・数・コード・始めた時刻だけを出し、ID と本文は載せない', true);
}

/** 後でよい 1（続き）: 整理をやめた bot の払い先・払い先の変わった bot は、飛ばした記録から外れる */
async function billingSkippedFollowsThePayers(t) {
  const rows = orgAndPersonalRows();
  const internalCall = refusingCall([], (billing) => billing?.tenantId === W_ORG, () => new PlusError({ status: 429, code: 'monthly_limit' }));
  await withLearner(rows, { internalCall }, async ({ learner, channels }) => {
    await postBoth(channels);
    await learner.runNow();
    assert.equal((await learner.status()).billingSkipped?.org, 1);
    rows[0].memory.paused = true;   // 組織の bot の整理を止める（払い先ごと整理の対象から外れる）
    await learner.runNow();
    assert.equal((await learner.status()).billingSkipped, null, '整理をやめた bot の払い先は、飛ばしている扱いから外す');
  });
  t.ok('整理をやめた bot の払い先は、飛ばした記録から外れる', true);
}

/**
 * 項目 3: 学びの回で断られた払い先は同じ晩の振り分けで呼ばず、振り分けだけで見つかった断りも billingSkipped に載せ、
 * 振り分けが通れば消す（ID や本文は出さない）
 */
async function learnAndSortShareRefusedPayers(t) {
  // (a) 学びの回で断られた払い先は、同じ晩の振り分けで 1 回も呼ばれない
  const callsA = [];
  await withLearner(orgAndPersonalRows(), {
    internalCall: refusingCall(callsA, (billing) => billing?.tenantId === W_ORG,
      () => new PlusError({ status: 429, code: 'insufficient_balance' })),
  }, async ({ learner, channels, memory }) => {
    await postBoth(channels, { personal: false });
    await memory.store.add({ layer: OWL, text: '組織の未振り分け記憶 1', by: { kind: 'human' } });
    await memory.store.add({ layer: FOX, text: '個人の未振り分け記憶 1', by: { kind: 'human' } });

    const run = await learner.runNow();
    assert.equal(callsA.filter((c) => c.kind === 'learner' && c.billing?.tenantId === W_ORG).length, 1, '学びの回で組織を 1 回呼ぶ');
    assert.equal(callsA.filter((c) => c.kind === 'sort' && c.billing?.tenantId === W_ORG).length, 0, '学びの回で断られた払い先は、同じ晩の振り分けで呼ばない');
    assert.equal(callsA.filter((c) => c.kind === 'sort' && c.billing?.tenantId === null).length, 1, '個人の振り分けは進む');
    assert.equal(run.sorted, 1);
    assert.notEqual((await learner.sortStatus()).status, 'done', '組織の未振り分け記憶が残っているので done にしない');
    assert.equal((await learner.status()).billingSkipped?.org, 1);
  });

  // (b) 学びの回に発言が無く、振り分けだけで見つかった断りも billingSkipped に出し、直って振り分けが通れば消える
  const callsB = [];
  let orgFails = true;
  await withLearner(orgAndPersonalRows(), {
    internalCall: refusingCall(callsB, (billing) => orgFails && billing?.tenantId === W_ORG,
      () => Object.assign(new Error('Bearer sk-sort-SECRET 組織の記憶本文'), { plusStop: true, status: 429, code: 'Bearer sk-sort-SECRET' })),
  }, async ({ learner, memory }) => {
    await memory.store.add({ layer: OWL, text: '組織の記憶秘密本文', by: { kind: 'human' } });
    await pause(5);
    await memory.store.add({ layer: FOX, text: '個人の記憶', by: { kind: 'human' } });

    await learner.runNow();
    const status1 = await learner.status();
    assert.ok(status1.billingSkipped, '振り分けで見つかった断りも billingSkipped に出す');
    assert.deepEqual([status1.billingSkipped.count, status1.billingSkipped.personal, status1.billingSkipped.org, status1.billingSkipped.codes],
      [1, 0, 1, ['http_429']]);
    const shown = JSON.stringify(status1);
    for (const secret of [W_ORG, OWL, '組織の記憶秘密本文', 'sk-sort-SECRET', 'Bearer']) {
      assert.ok(!shown.includes(secret), `status() に ${secret === W_ORG ? 'ワークスペース ID' : secret} を載せない`);
    }

    orgFails = false;
    await learner.runNow();
    assert.equal((await learner.status()).billingSkipped, null, '振り分けが通れば billingSkipped を消す');
    assert.ok((await memory.list({ layer: OWL })).every((entry) => entry.tier), '直った後は組織の記憶も振り分けられる');
  });
  t.ok('学びの回と振り分けで断られた払い先を分け合い、振り分けの断りも billingSkipped に出す', true);
}

/**
 * 項目 4: 断られ続けている払い先の発言が 14 日を過ぎて読めなくなった瞬間に「飛ばしています」の案内が消えない。
 * 実際に問い合わせて通ったときだけ外す
 */
async function billingSkippedStaysAfterLookbackExpires(t) {
  const baseNow = Date.now();
  let offset = 0;
  let orgFails = true;
  const calls = [];
  await withLearner(orgAndPersonalRows(), {
    now: () => baseNow + offset,
    internalCall: refusingCall(calls, (billing) => orgFails && billing?.tenantId === W_ORG,
      () => new PlusError({ status: 429, code: 'insufficient_balance' })),
  }, async ({ learner, channels, memory }) => {
    const rooms = await postBoth(channels);
    await learner.runNow();
    const first = (await learner.status()).billingSkipped;
    assert.ok(first, '最初は断られて billingSkipped が付く');
    assert.equal(first.nearLookback, false);

    // 15 日後: 残っていた組織の発言が 14 日を過ぎて読めなくなり、束が空になる
    offset = 15 * DAY;
    await learner.runNow();
    const afterExpire = (await learner.status()).billingSkipped;
    assert.ok(afterExpire, '発言が 14 日を過ぎて読めなくなっても billingSkipped を消さない');
    assert.equal(afterExpire.since, first.since, '飛ばし始めた時刻は最初のまま');
    assert.equal(afterExpire.nearLookback, true, '14 日を過ぎたので古い発言の注意を出したままにする');

    // 16 日後に新しい発言が来ても、断られ続けていれば since は最初のまま。直って整理できれば消える
    offset = 16 * DAY;
    await channels.post({ channelId: rooms.org.id, text: '覚えて: 組織の新しい投稿も一行ずつ伝えてください。', mentions: [OWL] }, { kind: 'human' });
    await learner.runNow();
    const stillRefused = (await learner.status()).billingSkipped;
    assert.equal(stillRefused?.since, first.since, '再び断られても since は最初のまま');
    assert.equal(stillRefused?.nearLookback, true);

    orgFails = false;
    await learner.runNow();
    assert.equal((await learner.status()).billingSkipped, null, '直って実際に問い合わせて整理できたら billingSkipped を消す');
    assert.ok((await memory.list({ layer: OWL })).some((entry) => entry.text.includes('組織の新しい投稿')), '直った後の発言は整理される');
  });
  t.ok('発言が 14 日を過ぎて読めなくなった瞬間も billingSkipped と注意を残し、実際に通ったときにだけ外す', true);
}

/**
 * 振り分けの bot ごと実行: 先頭の bot が Plus（pleiad-agent）、個人の bot が Claude Code（claude）や既定（''→claude）のとき、
 * 個人の記憶の振り分けは Claude Code で呼ばれ Plus には呼ばれない。同じ払い先でも接続先が違えば別の束に分ける
 */
async function sortUsesEachBotBackendAndSplitsByBackend(t) {
  const plusBackend = { ...fake, id: 'pleiad-agent' };
  const claudeBackend = { ...fake, id: 'claude' };
  const rows = [
    { id: OWL, name: 'owl', plain: false, workspaceId: W_ORG, memory: memoryOf({ backend: 'pleiad-agent' }) },
    { id: OWL2, name: 'owl2', plain: false, workspaceId: W_ORG, memory: memoryOf({ backend: 'claude' }) },
    { id: FOX, name: 'fox', plain: false, memory: memoryOf({ backend: 'claude' }) },
    { id: BEAR, name: 'bear', plain: false, memory: memoryOf({ backend: '' }) },
  ];
  await withLearner(rows, { defaultBackend: 'claude', backends: [plusBackend, claudeBackend] }, async ({ calls, learner, memory }) => {
    await memory.store.add({ layer: OWL, text: '組織の Plus 向け記憶', by: { kind: 'human' } });
    await pause(5);
    await memory.store.add({ layer: OWL2, text: '組織の Claude 向け記憶', by: { kind: 'human' } });
    await pause(5);
    await memory.store.add({ layer: FOX, text: '個人の Claude 明示記憶', by: { kind: 'human' } });
    await pause(5);
    await memory.store.add({ layer: BEAR, text: '個人の既定接続先記憶', by: { kind: 'human' } });

    const run = await learner.runNow();
    assert.equal(run.sorted, 4, '4 件すべて振り分けられる');
    const sortCalls = calls.filter((c) => c.kind === 'sort');
    assert.equal(sortCalls.length, 4, '組織×Plus・組織×Claude・個人の bot ごとの Claude の 4 束に分かれる');

    const plusSorts = sortCalls.filter((c) => c.backend?.id === 'pleiad-agent');
    const claudeSorts = sortCalls.filter((c) => c.backend?.id === 'claude');
    assert.equal(plusSorts.length, 1, 'Plus で呼ばれるのは組織の Plus bot の束だけ');
    assert.equal(plusSorts[0].billing?.tenantId, W_ORG, 'Plus の呼び出しは組織の払い先だけ');
    const plusBodies = sortItemsOf(plusSorts[0].prompt).map((i) => i.body).join('\n');
    assert.ok(plusBodies.includes('組織の Plus 向け記憶'), 'Plus の束に OWL の記憶が入る');
    assert.ok(!plusBodies.includes('個人の') && !plusBodies.includes('組織の Claude'), 'Plus の束に他接続先の記憶を混ぜない');

    assert.equal(claudeSorts.length, 3, 'Claude 側は組織の束と個人の bot ごとの束の 3 回');
    const orgClaude = claudeSorts.find((c) => c.billing?.tenantId === W_ORG);
    const personalClaude = claudeSorts.filter((c) => c.billing && c.billing.tenantId === null);
    assert.ok(orgClaude, '組織の Claude bot は Claude で呼ばれる');
    assert.ok(sortItemsOf(orgClaude.prompt).every((i) => i.body.includes('組織の Claude')));
    assert.equal(personalClaude.length, 2, '個人の 2 つの bot は、同じ払い先と接続先でも持ち主ごとに分ける');
    const personalBodies = personalClaude.map((c) => sortItemsOf(c.prompt).map((i) => i.body).join('\n'));
    assert.ok(personalBodies.some((body) => body.includes('個人の Claude 明示記憶')) && personalBodies.some((body) => body.includes('個人の既定接続先記憶')),
      '個人の明示と既定はどちらも Claude で呼ばれる');
    assert.ok(personalBodies.every((body) => !(body.includes('個人の Claude 明示記憶') && body.includes('個人の既定接続先記憶'))),
      '別の bot の記憶を同じ束へ混ぜない');
  });
  t.ok('振り分けは記憶を持つ bot の接続先で呼び、払い先と接続先ごとに分ける', true);
}

/**
 * 振り分けの対象は学びが動いている bot の記憶だけ:
 * 学びを切った bot・止めた bot・削除済み bot・bot 層でない記憶は振り分けで呼ばず、消さず、段も変えない
 */
async function sortSkipsDisabledPausedAndNonBotMemories(t) {
  const rows = [
    { id: OWL, name: 'owl', plain: false, workspaceId: W_ORG, memory: memoryOf() },
    { id: FOX, name: 'fox', plain: false, workspaceId: W_ORG2, memory: memoryOf({ autoLearn: false }) },
    { id: BAT, name: 'bat', plain: false, workspaceId: W_ORG3, memory: memoryOf({ paused: true }) },
  ];
  await withLearner(rows, {}, async ({ calls, learner, memory }) => {
    await memory.store.add({ layer: OWL, text: '動いている bot の未振り分け記憶', by: { kind: 'human' } });
    await memory.store.add({ layer: FOX, text: '学びを切った bot の未振り分け記憶', by: { kind: 'human' } });
    await memory.store.add({ layer: BAT, text: '止めた bot の未振り分け記憶', by: { kind: 'human' } });
    await memory.store.add({ layer: BEAR, text: '消した bot の未振り分け記憶', by: { kind: 'human' } });
    // bot の層でない記憶が混ざっていた場合も振り分け対象から外す
    const originalList = memory.list.bind(memory);
    memory.list = async (...args) => [
      ...await originalList(...args),
      { id: 'm_nonbot123456', layer: 'shared', text: 'bot の層でない記憶', at: 1, updatedAt: 1, by: { kind: 'human' }, sources: [] },
    ];

    const run = await learner.runNow();
    assert.equal(run.sorted, 1, '動いている bot の 1 件だけを振り分ける');
    const sortCalls = calls.filter((c) => c.kind === 'sort');
    assert.equal(sortCalls.length, 1, '振り分けの呼び出しは動いている bot の 1 回だけ');
    assert.equal(sortCalls[0].billing?.tenantId, W_ORG);
    const items = sortItemsOf(sortCalls[0].prompt);
    assert.equal(items.length, 1);
    assert.ok(items[0].body.includes('動いている bot'));

    for (const [layer, label] of [[FOX, '学びを切った bot'], [BAT, '止めた bot'], [BEAR, '消した bot']]) {
      const list = await originalList({ layer });
      assert.equal(list.length, 1, `${label} の記憶は消さない`);
      assert.equal(list[0].tier, undefined, `${label} の記憶の段は変えない`);
    }
    assert.equal((await learner.sortStatus()).status, 'done', '動いている bot の記憶を決めきれば done');
  });
  t.ok('学びを切った・止めた・消した bot と bot 層でない記憶は振り分けずそのまま残す', true);
}

/**
 * 断りの鍵に払い先と接続先の両方を持つ:
 * - Plus で断られた払い先でも、同じ晩の Claude Code の bot の振り分けは呼ばれる
 * - Claude Code の振り分けが通っても、Plus の「飛ばしています」記録は消さない
 * - Plus 側が通ったときにだけ記録を消す
 */
async function refusalKeyDistinguishesBackends(t) {
  const plusBackend = { ...fake, id: 'pleiad-agent' };
  const claudeBackend = { ...fake, id: 'claude' };
  const baseNow = Date.now();
  let offset = 0;
  let plusFails = true;
  const calls = [];
  const rows = [
    { id: OWL, name: 'owl', plain: false, workspaceId: W_ORG, memory: memoryOf({ backend: 'pleiad-agent' }) },
    { id: OWL2, name: 'owl2', plain: false, workspaceId: W_ORG, memory: memoryOf({ backend: 'claude' }) },
  ];
  await withLearner(rows, {
    now: () => baseNow + offset,
    defaultBackend: 'claude',
    backends: [plusBackend, claudeBackend],
    internalCall: async (req) => {
      calls.push(req);
      if (plusFails && req.backend?.id === 'pleiad-agent' && req.billing?.tenantId === W_ORG) {
        throw new PlusError({ status: 429, code: 'insufficient_balance', message: 'insufficient balance' });
      }
      const out = await fake.internalTurn({ prompt: req.prompt, kind: req.kind });
      return { ...out, callId: `call-${calls.length}` };
    },
  }, async ({ learner, channels, memory }) => {
    const room = await channels.create({ name: 'org-dual', members: [OWL, OWL2], workspaceId: W_ORG }, { kind: 'human' });
    await channels.post({ channelId: room.id, text: '覚えて: Plus 担当の組織ルールは簡潔に書いてください。', mentions: [OWL] }, { kind: 'human' });
    const owlMem = (await memory.store.add({ layer: OWL, text: 'Plus 担当の未振り分け記憶', by: { kind: 'human' } })).entry;
    await memory.store.add({ layer: OWL2, text: 'Claude 担当の未振り分け記憶 1', by: { kind: 'human' } });

    // 1 晩目: Plus の学びが断られても、同じ払い先の Claude の振り分けは同じ晩に呼ばれる
    const run1 = await learner.runNow();
    assert.equal(calls.filter((c) => c.kind === 'learner' && c.backend?.id === 'pleiad-agent').length, 1, 'Plus の学びを 1 回呼ぶ');
    assert.equal(calls.filter((c) => c.kind === 'sort' && c.backend?.id === 'pleiad-agent').length, 0, '断られた Plus の振り分けは同じ晩に呼ばない');
    assert.equal(calls.filter((c) => c.kind === 'sort' && c.backend?.id === 'claude').length, 1, '同じ払い先でも Claude の振り分けは同じ晩に呼ばれる');
    assert.equal(run1.sorted, 1);
    assert.ok((await memory.list({ layer: OWL2 })).every((e) => e.tier), 'Claude 担当の記憶に段が付く');
    assert.ok((await memory.list({ layer: OWL })).every((e) => !e.tier), 'Plus 担当の記憶は段なしのまま');
    const skip1 = (await learner.status()).billingSkipped;
    assert.deepEqual([skip1?.count, skip1?.personal, skip1?.org, skip1?.codes], [1, 0, 1, ['insufficient_balance']]);

    // 2 晩目: Plus 側の発言は 14 日を過ぎて呼ばれず（未振り分けも人が段を付けた）、Claude 側の振り分けだけが通る
    // Claude が通っても Plus の「飛ばしています」記録と since は消えない
    await memory.place({ id: owlMem.id, tier: 'always', reason: 'manual' });
    offset = 15 * DAY;
    await memory.store.add({ layer: OWL2, text: 'Claude 担当の未振り分け記憶 2', by: { kind: 'human' } });
    await learner.runNow();
    assert.equal(calls.filter((c) => c.kind === 'sort' && c.backend?.id === 'claude').length, 2, '2 晩目も Claude の振り分けが通る');
    const skip2 = (await learner.status()).billingSkipped;
    assert.ok(skip2, 'Plus 以外の接続先が通っても Plus の billingSkipped は消さない');
    assert.equal(skip2.since, skip1.since, '飛ばし始めた時刻は最初のまま');
    assert.equal(skip2.nearLookback, true);

    // 3 晩目: Plus が直って Plus 側が通れば消える
    plusFails = false;
    offset = 16 * DAY;
    await memory.store.add({ layer: OWL, text: 'Plus 担当の回復後の記憶', by: { kind: 'human' } });
    const plusSortsBefore = calls.filter((c) => c.kind === 'sort' && c.backend?.id === 'pleiad-agent').length;
    await learner.runNow();
    assert.equal(calls.filter((c) => c.kind === 'sort' && c.backend?.id === 'pleiad-agent').length, plusSortsBefore + 1, '回復後は Plus の振り分けが通る');
    assert.equal((await learner.status()).billingSkipped, null, 'Plus 側が通ったら billingSkipped を消す');
  });
  t.ok('断りの鍵は払い先と接続先を区別し、別接続先の振り分けを止めず Plus の飛ばし記録も消さない', true);
}

/**
 * M7: 学びの対象でなくなった払い先の断りは billingSkipped に入れない（nextBillingSkips の対象外ガードを守る）
 */
async function refusalOfInactivePayerNotRecorded(t) {
  const rows = orgAndPersonalRows();
  const calls = [];
  await withLearner(rows, {
    internalCall: async (req) => {
      calls.push(req);
      if (req.billing?.tenantId === W_ORG) {
        // 呼び出しの途中で組織の bot の整理が止まり、断りが返る場面
        rows[0].memory.paused = true;
        throw new PlusError({ status: 429, code: 'insufficient_balance', message: 'insufficient balance' });
      }
      const out = await fake.internalTurn({ prompt: req.prompt, kind: req.kind });
      return { ...out, callId: `call-${calls.length}` };
    },
  }, async ({ learner, channels }) => {
    await postBoth(channels);
    await learner.runNow();
    assert.equal((await learner.status()).billingSkipped, null, '学びの対象でなくなった払い先の断りは billingSkipped に入れない');
  });
  t.ok('学びの対象でない払い先の断りは billingSkipped に入れない', true);
}

/**
 * M8: 1 晩目に done まで振り分けた後、2 晩目に新しい記憶の払い先が断られたら sortStatus().status が going に戻る
 */
async function sortStatusReturnsToGoingWhenNewPayerRefusedAfterDone(t) {
  let orgFails = false;
  const calls = [];
  await withLearner(orgAndPersonalRows(), {
    internalCall: refusingCall(calls, (billing) => orgFails && billing?.tenantId === W_ORG,
      () => new PlusError({ status: 429, code: 'insufficient_balance', message: 'insufficient balance' })),
  }, async ({ learner, channels, memory }) => {
    // 1 晩目: 個人の記憶を振り分けきって done にする
    await memory.store.add({ layer: FOX, text: '1 晩目の個人の記憶', by: { kind: 'human' } });
    await learner.runNow();
    assert.equal((await learner.sortStatus()).status, 'done', '1 晩目は done まで振り分ける');

    // 2 晩目: 組織の払い先が学びの回で断られ、同じ組織に新しい未振り分け記憶がある（振り分けは 1 束も送らず終わる）
    orgFails = true;
    await postBoth(channels, { org: true, personal: false });
    await memory.store.add({ layer: OWL, text: '2 晩目の組織の未振り分け記憶', by: { kind: 'human' } });
    const sortBefore = calls.filter((c) => c.kind === 'sort').length;
    await learner.runNow();
    assert.equal(calls.filter((c) => c.kind === 'sort').length, sortBefore, '断られた組織は 2 晩目の振り分けで呼ばない');
    assert.equal((await learner.sortStatus()).status, 'going', '2 晩目に新しい記憶の払い先が断られたら sortStatus().status を going に戻す');
  });
  t.ok('1 晩目に done になった後、2 晩目に新しい記憶の払い先が断られたら sortStatus().status が going になる', true);
}

/**
 * S1: 個人の bot が 2 つ（FOX は Plus、BEAR は既定 '' または claude 明示）。
 * (a) 学びの呼び出しは 2 回で、Plus には FOX 宛てだけ、Claude Code には BEAR 宛てだけが入る。
 * (b) Plus が断っても BEAR の記憶は書かれ、Plus への呼び出しは 1 晩に 1 回、BEAR 宛ての発言は次の晩に Plus へ送られない。
 * (c) 次の晩、断られた FOX の組だけ読み直される（BEAR の組は再送しない）
 */
async function learnSplitsPersonalBotsByBackend(t) {
  const plusBackend = { ...fake, id: 'pleiad-agent' };
  const claudeBackend = { ...fake, id: 'claude' };

  for (const bearBackend of ['', 'claude']) {
    const label = bearBackend === '' ? '既定(\'\')' : 'claude明示';
    const makeRows = () => [
      { id: FOX, name: 'fox', plain: false, memory: memoryOf({ backend: 'pleiad-agent' }) },
      { id: BEAR, name: 'bear', plain: false, memory: memoryOf({ backend: bearBackend }) },
    ];

    // (a) 両方通る場合: 学びの呼び出しは 2 回で、それぞれ自分の bot 宛ての分だけが入る
    await withLearner(makeRows(), { defaultBackend: 'claude', backends: [plusBackend, claudeBackend] }, async ({ calls, learner, channels, memory }) => {
      const foxRoom = await channels.create({ name: 'fox-room', members: [FOX] }, { kind: 'human' });
      const bearRoom = await channels.create({ name: 'bear-room', members: [BEAR] }, { kind: 'human' });
      const bothRoom = await channels.create({ name: 'both-room', members: [FOX, BEAR] }, { kind: 'human' });
      await channels.post({ channelId: foxRoom.id, text: '覚えて: FOX の返事は箇条書きにしてください。', mentions: [FOX] }, { kind: 'human' });
      await channels.post({ channelId: bearRoom.id, text: '覚えて: BEAR の返事は結論を先にしてください。', mentions: [BEAR] }, { kind: 'human' });
      await channels.post({ channelId: bothRoom.id, text: '覚えて: 共有チャンネルの挨拶は短くしてください。', mentions: [FOX, BEAR] }, { kind: 'human' });

      await learner.runNow();
      const learnerCalls = calls.filter((c) => c.kind === 'learner');
      assert.equal(learnerCalls.length, 2, `${label}: 学びの呼び出しは Plus と Claude の 2 回`);
      const plusCall = learnerCalls.find((c) => c.backend?.id === 'pleiad-agent');
      const claudeCall = learnerCalls.find((c) => c.backend?.id === 'claude');
      assert.ok(plusCall && claudeCall, `${label}: Plus と Claude のそれぞれで 1 回ずつ呼ばれる`);
      assert.equal(plusCall.billing?.tenantId, null);
      assert.equal(claudeCall.billing?.tenantId, null);

      const plusItems = statementsOf(plusCall.prompt);
      const claudeItems = statementsOf(claudeCall.prompt);
      const plusTexts = plusItems.map((i) => i.text).join('\n');
      const claudeTexts = claudeItems.map((i) => i.text).join('\n');
      assert.ok(plusTexts.includes('FOX の返事') && plusTexts.includes('共有チャンネル') && !plusTexts.includes('BEAR の返事'),
        `${label}: Plus には FOX 宛てだけが入る`);
      assert.ok(claudeTexts.includes('BEAR の返事') && claudeTexts.includes('共有チャンネル') && !claudeTexts.includes('FOX の返事'),
        `${label}: Claude には BEAR 宛てだけが入る`);
      assert.ok(plusItems.every((i) => !i.botIds?.includes(BEAR) && i.botId !== BEAR), `${label}: Plus に渡す発言へ BEAR の宛先を写さない`);
      assert.ok(claudeItems.every((i) => !i.botIds?.includes(FOX) && i.botId !== FOX), `${label}: Claude に渡す発言へ FOX の宛先を写さない`);
      assert.equal((await memory.list({ layer: FOX })).length, 2, `${label}: FOX の記憶が書かれる`);
      assert.equal((await memory.list({ layer: BEAR })).length, 2, `${label}: BEAR の記憶が書かれる`);

      // 次の晩は二重に呼ばない
      await learner.runNow();
      assert.equal(calls.filter((c) => c.kind === 'learner').length, 2, `${label}: 次の晩に同じ発言を再送しない`);
    });

    // (b)(c) Plus が断る場合: BEAR の記憶は書かれ、Plus は 1 晩 1 回、次の晩は断られた FOX の組だけ読み直される
    let plusFails = true;
    const calls = [];
    await withLearner(makeRows(), {
      defaultBackend: 'claude',
      backends: [plusBackend, claudeBackend],
      internalCall: async (req) => {
        calls.push(req);
        if (plusFails && req.backend?.id === 'pleiad-agent') {
          throw new PlusError({ status: 429, code: 'insufficient_balance', message: 'insufficient balance' });
        }
        const out = await fake.internalTurn({ prompt: req.prompt, kind: req.kind });
        return { ...out, callId: `call-${calls.length}` };
      },
    }, async ({ learner, channels, memory }) => {
      const room = await channels.create({ name: 'personal-mixed', members: [FOX, BEAR] }, { kind: 'human' });
      await channels.post({ channelId: room.id, text: '覚えて: FOX の報告は 3 行までにしてください。', mentions: [FOX] }, { kind: 'human' });
      await channels.post({ channelId: room.id, text: '覚えて: BEAR の報告は表で出してください。', mentions: [BEAR] }, { kind: 'human' });
      await channels.post({ channelId: room.id, text: '覚えて: 共通の連絡は丁寧語にしてください。', mentions: [FOX, BEAR] }, { kind: 'human' });

      const plusLearner = () => calls.filter((c) => c.kind === 'learner' && c.backend?.id === 'pleiad-agent');
      const claudeLearner = () => calls.filter((c) => c.kind === 'learner' && c.backend?.id === 'claude');

      // 1 晩目: Plus が断っても BEAR は進み、Plus 呼び出しは 1 回
      await learner.runNow();
      assert.equal(learner.isHalted(), false, `${label}: Plus の断りで halted にしない`);
      assert.equal(plusLearner().length, 1, `${label}: 1 晩目の Plus 呼び出しは 1 回`);
      assert.equal(claudeLearner().length, 1, `${label}: 1 晩目に Claude は 1 回呼ばれる`);
      assert.ok(!statementsOf(plusLearner()[0].prompt).some((i) => i.text.includes('BEAR の報告')), `${label}: 1 晩目の Plus に BEAR 宛てを混ぜない`);
      assert.equal((await memory.list({ layer: BEAR })).length, 2, `${label}: Plus が断っても BEAR の記憶が書かれる`);
      assert.equal((await memory.list({ layer: FOX })).length, 0, `${label}: 断られた FOX の記憶はまだ 0`);
      const skipped = (await learner.status()).billingSkipped;
      assert.deepEqual([skipped?.count, skipped?.personal, skipped?.org], [1, 1, 0]);

      // 2 晩目（まだ Plus が断る）: 断られた FOX の組だけ読み直され、BEAR 宛ては Plus にも Claude にも送られない
      await learner.runNow();
      assert.equal(plusLearner().length, 2, `${label}: 2 晩目も Plus 呼び出しは 1 回だけ増える`);
      assert.equal(claudeLearner().length, 1, `${label}: 2 晩目に済んだ BEAR の組は読み直さない`);
      const secondPlusText = statementsOf(plusLearner()[1].prompt).map((i) => i.text).join('\n');
      assert.ok(secondPlusText.includes('FOX の報告') && !secondPlusText.includes('BEAR の報告'), `${label}: 2 晩目の Plus にも BEAR 宛てを送らない`);

      // 3 晩目（Plus が回復）: FOX の組だけ完了し、BEAR はもう呼ばれない
      plusFails = false;
      await learner.runNow();
      assert.equal(plusLearner().length, 3, `${label}: 回復後の 3 晩目に FOX の組だけ Plus を呼ぶ`);
      assert.equal(claudeLearner().length, 1, `${label}: 回復後も BEAR の組は読み直さない`);
      assert.equal((await memory.list({ layer: FOX })).length, 2, `${label}: 回復後に FOX の記憶が書かれる`);
      assert.equal((await learner.status()).billingSkipped, null, `${label}: 回復後は billingSkipped が消える`);
    });
  }
  t.ok('個人の Plus bot と Claude Code bot（既定・明示）は学びの回で別々に呼ばれ、カーソルも独立する', true);
}

/**
 * 組織のワークスペースでも同じ形: 組織の Plus bot（OWL）と Claude Code bot（OWL2）が別々に呼ばれ、
 * Plus が断っても Claude Code bot の記憶は進み、次の晩は断られた Plus の組だけ読み直される
 */
async function learnSplitsOrgBotsByBackend(t) {
  const plusBackend = { ...fake, id: 'pleiad-agent' };
  const claudeBackend = { ...fake, id: 'claude' };
  let plusFails = true;
  const calls = [];
  const rows = [
    { id: OWL, name: 'owl', plain: false, workspaceId: W_ORG, memory: memoryOf({ backend: 'pleiad-agent' }) },
    { id: OWL2, name: 'owl2', plain: false, workspaceId: W_ORG, memory: memoryOf({ backend: 'claude' }) },
  ];
  await withLearner(rows, {
    defaultBackend: 'claude',
    backends: [plusBackend, claudeBackend],
    internalCall: async (req) => {
      calls.push(req);
      if (plusFails && req.backend?.id === 'pleiad-agent' && req.billing?.tenantId === W_ORG) {
        throw new PlusError({ status: 429, code: 'insufficient_balance', message: 'insufficient balance' });
      }
      const out = await fake.internalTurn({ prompt: req.prompt, kind: req.kind });
      return { ...out, callId: `call-${calls.length}` };
    },
  }, async ({ learner, channels, memory }) => {
    const room = await channels.create({ name: 'org-mixed', members: [OWL, OWL2], workspaceId: W_ORG }, { kind: 'human' });
    await channels.post({ channelId: room.id, text: '覚えて: OWL の組織メモは箇条書きにしてください。', mentions: [OWL] }, { kind: 'human' });
    await channels.post({ channelId: room.id, text: '覚えて: OWL2 の組織メモは結論から書いてください。', mentions: [OWL2] }, { kind: 'human' });
    await channels.post({ channelId: room.id, text: '覚えて: 組織の共有連絡は日付を付けてください。', mentions: [OWL, OWL2] }, { kind: 'human' });

    const plusLearner = () => calls.filter((c) => c.kind === 'learner' && c.backend?.id === 'pleiad-agent');
    const claudeLearner = () => calls.filter((c) => c.kind === 'learner' && c.backend?.id === 'claude');

    // 1 晩目: 組織の Plus が断っても、同じ組織の Claude bot は進み、それぞれ組織の払い先が付く
    await learner.runNow();
    assert.equal(plusLearner().length, 1, '組織の Plus 呼び出しは 1 回');
    assert.equal(claudeLearner().length, 1, '組織の Claude 呼び出しは 1 回');
    assert.equal(plusLearner()[0].billing?.tenantId, W_ORG);
    assert.equal(claudeLearner()[0].billing?.tenantId, W_ORG);
    const plusItems = statementsOf(plusLearner()[0].prompt);
    const claudeItems = statementsOf(claudeLearner()[0].prompt);
    assert.ok(plusItems.some((i) => i.text.includes('OWL の組織メモ')) && !plusItems.some((i) => i.text.includes('OWL2 の組織メモ')),
      '組織の Plus には OWL 宛てだけが入る');
    assert.ok(claudeItems.some((i) => i.text.includes('OWL2 の組織メモ')) && !claudeItems.some((i) => i.text.includes('OWL の組織メモ')),
      '組織の Claude には OWL2 宛てだけが入る');
    assert.ok(plusItems.every((i) => !i.botIds?.includes(OWL2)));
    assert.ok(claudeItems.every((i) => !i.botIds?.includes(OWL)));
    assert.equal((await memory.list({ layer: OWL2 })).length, 2, '組織の Claude bot の記憶は書かれる');
    assert.equal((await memory.list({ layer: OWL })).length, 0, '断られた組織の Plus bot の記憶はまだ 0');
    assert.deepEqual((await learner.status()).billingSkipped?.org, 1);

    // 2 晩目: Plus 回復後、断られた OWL の組だけ読み直され、OWL2 は再送しない
    plusFails = false;
    await learner.runNow();
    assert.equal(plusLearner().length, 2, '回復後に OWL の組だけ Plus を呼ぶ');
    assert.equal(claudeLearner().length, 1, '済んだ OWL2 の組は 2 晩目に呼ばない');
    assert.equal((await memory.list({ layer: OWL })).length, 2, '回復後に OWL の記憶が書かれる');
    assert.equal((await learner.status()).billingSkipped, null);
  });
  t.ok('組織のワークスペースでも Plus bot と Claude Code bot は別々に呼ばれ、カーソルも独立する', true);
}

/**
 * 旧版の payerCursors（払い先だけの鍵）・cursor と、旧版の billingSkips（接続先なしの `<払い先>`）を読めること。
 * - 旧版のカーソル位置を、その払い先のすべての接続先の組の始まりとして引き継ぎ、過去の投稿・会話を再送しない
 * - 旧版の billingSkips `<払い先>` は `<払い先>\0pleiad-agent` と同じものとして読み、別接続先が通っても消さず since も引き継ぐ
 */
async function legacyPayerCursorsAndBillingSkips(t) {
  const plusBackend = { ...fake, id: 'pleiad-agent' };
  const claudeBackend = { ...fake, id: 'claude' };

  // (a) 旧版の payerCursors（払い先だけの鍵 W_ORG）と旧版の個人 cursor からの引き継ぎ
  const rowsA = [
    { id: OWL, name: 'owl', plain: false, workspaceId: W_ORG, memory: memoryOf({ backend: 'pleiad-agent' }) },
    { id: OWL2, name: 'owl2', plain: false, workspaceId: W_ORG, memory: memoryOf({ backend: 'claude' }) },
    { id: FOX, name: 'fox', plain: false, memory: memoryOf({ backend: 'pleiad-agent' }) },
    { id: BEAR, name: 'bear', plain: false, memory: memoryOf({ backend: '' }) },
  ];
  await withLearner(rowsA, { defaultBackend: 'claude', backends: [plusBackend, claudeBackend] }, async ({ dir, calls, learner, channels, memory, side, bots, host }) => {
    const orgRoom = await channels.create({ name: 'org-legacy', members: [OWL, OWL2], workspaceId: W_ORG }, { kind: 'human' });
    const mineRoom = await channels.create({ name: 'mine-legacy', members: [FOX, BEAR] }, { kind: 'human' });
    const oldOrg = await channels.post({ channelId: orgRoom.id, text: '覚えて: 古い組織ルールは再送しないでください。', mentions: [OWL, OWL2] }, { kind: 'human' });
    const oldMine = await channels.post({ channelId: mineRoom.id, text: '覚えて: 古い個人ルールは再送しないでください。', mentions: [FOX, BEAR] }, { kind: 'human' });
    const orgOffset = (await fs.stat(path.join(channels.dir, `${orgRoom.id}.jsonl`))).size;
    const mineOffset = (await fs.stat(path.join(channels.dir, `${mineRoom.id}.jsonl`))).size;

    const chatOwl = `fake-${crypto.randomUUID()}`;
    const chatFox = `fake-${crypto.randomUUID()}`;
    for (const [chatId, botId, text] of [
      [chatOwl, OWL, '覚えて: 古い組織 DM も再送しないでください。'],
      [chatFox, FOX, '覚えて: 古い個人 DM も再送しないでください。'],
    ]) {
      for (const prompt of ['はじめまして。', text]) {
        await fake.runTurn({ sessionId: chatId, prompt, cwd: dir, mode: 'default', model: '',
          emit: () => {}, onPromptDelivered: () => {}, askPermission: async () => ({ allow: true }) });
      }
      side.set(chatId, { backend: 'fake', lastModified: Date.now(), bot: { botId, kind: 'dm' } });
    }

    // 旧版の DB 状態（個人は cursor.*、組織は payer.<W_ORG>.*）を直接書いてから起動する
    const handle = openData(dir);
    try {
      memoryStateTable(handle.db).save([
        ['meta', 'lastRunAt', Date.now() - DAY],
        ['cursor.sessions', chatFox, 4],
        ['cursor.posts', mineRoom.id, oldMine.id],
        ['cursor.postOffsets', mineRoom.id, mineOffset],
        ['payer.init', W_ORG, true],
        [`payer.${W_ORG}.sessions`, chatOwl, 4],
        [`payer.${W_ORG}.posts`, orgRoom.id, oldOrg.id],
        [`payer.${W_ORG}.postOffsets`, orgRoom.id, orgOffset],
      ]);
    } finally {
      handle.release();
    }

    // 新しい投稿を 4 つの組それぞれに 1 件ずつ足す
    await channels.post({ channelId: orgRoom.id, text: '覚えて: 新しい OWL の約束事です。', mentions: [OWL] }, { kind: 'human' });
    await channels.post({ channelId: orgRoom.id, text: '覚えて: 新しい OWL2 の約束事です。', mentions: [OWL2] }, { kind: 'human' });
    await channels.post({ channelId: mineRoom.id, text: '覚えて: 新しい FOX の約束事です。', mentions: [FOX] }, { kind: 'human' });
    await channels.post({ channelId: mineRoom.id, text: '覚えて: 新しい BEAR の約束事です。', mentions: [BEAR] }, { kind: 'human' });

    await learner.start();
    await learner.runNow();
    const learnerCalls = calls.filter((c) => c.kind === 'learner');
    assert.equal(learnerCalls.length, 4, '組織×2・個人×2 の 4 組で 1 回ずつ呼ばれる');
    for (const call of learnerCalls) {
      const joined = statementsOf(call.prompt).map((i) => i.text).join('\n');
      assert.ok(!joined.includes('古い組織ルール') && !joined.includes('古い個人ルール') && !joined.includes('古い組織 DM') && !joined.includes('古い個人 DM'),
        '旧版のカーソルより前の投稿・DM を再送しない');
    }
    const orgPlus = learnerCalls.find((c) => c.billing?.tenantId === W_ORG && c.backend?.id === 'pleiad-agent');
    const orgClaude = learnerCalls.find((c) => c.billing?.tenantId === W_ORG && c.backend?.id === 'claude');
    const minePlus = learnerCalls.find((c) => c.billing?.tenantId === null && c.backend?.id === 'pleiad-agent');
    const mineClaude = learnerCalls.find((c) => c.billing?.tenantId === null && c.backend?.id === 'claude');
    assert.ok(statementsOf(orgPlus.prompt).every((i) => i.text.includes('新しい OWL の')));
    assert.ok(statementsOf(orgClaude.prompt).every((i) => i.text.includes('新しい OWL2 の')));
    assert.ok(statementsOf(minePlus.prompt).every((i) => i.text.includes('新しい FOX の')));
    assert.ok(statementsOf(mineClaude.prompt).every((i) => i.text.includes('新しい BEAR の')));

    // 再起動しても払い先×接続先ごとのカーソルが復元され、二重に呼ばれない
    learner.close();
    const restarted = createMemoryLearner({ dataDir: dir, channels, bots, memory, host, clock,
      readMessages: async (id) => fake.getMessages(id), listSessions: async () => [...side].map(([id, meta]) => ({ id, ...meta })) });
    await restarted.start();
    await restarted.runNow();
    assert.equal(calls.filter((c) => c.kind === 'learner').length, 4, '再起動後も済んだ発言をもう一度呼ばない');
    restarted.close();
  });

  // (b) 旧版の billingSkips（接続先なしの `<払い先>`）は `<払い先>\0pleiad-agent` と同じものとして読む
  const baseNow = Date.now();
  const oldSince = baseNow - 5 * DAY;
  let offset = 0;
  let plusFails = true;
  const callsB = [];
  const rowsB = [
    { id: OWL, name: 'owl', plain: false, workspaceId: W_ORG, memory: memoryOf({ backend: 'pleiad-agent' }) },
    { id: OWL2, name: 'owl2', plain: false, workspaceId: W_ORG, memory: memoryOf({ backend: 'claude' }) },
    { id: OWL3, name: 'owl3', plain: false, workspaceId: W_ORG2, memory: memoryOf({ backend: 'claude' }) },
  ];
  await withLearner(rowsB, {
    now: () => baseNow + offset,
    defaultBackend: 'claude',
    backends: [plusBackend, claudeBackend],
    internalCall: async (req) => {
      callsB.push(req);
      if (plusFails && req.backend?.id === 'pleiad-agent' && req.billing?.tenantId === W_ORG) {
        throw new PlusError({ status: 429, code: 'monthly_limit', message: 'monthly limit' });
      }
      const out = await fake.internalTurn({ prompt: req.prompt, kind: req.kind });
      return { ...out, callId: `call-${callsB.length}` };
    },
  }, async ({ dir, learner, channels, memory }) => {
    const handle = openData(dir);
    try {
      memoryStateTable(handle.db).save([
        ['meta', 'lastRunAt', baseNow - DAY],
        ['meta', 'status', {
          lastResult: null, skip: null, failure: null, halted: null,
          billingSkips: {
            [W_ORG]: { kind: 'org', code: 'insufficient_balance', since: oldSince },
            [W_ORG2]: { kind: 'org', code: 'not_plus', since: oldSince },
          },
        }],
      ]);
    } finally {
      handle.release();
    }

    await learner.start();
    // 1 晩目: W_ORG では Plus を呼ばず Claude（OWL2）の振り分けだけ通る。W_ORG2 は Plus の bot が無いので対象外で外れる
    await memory.store.add({ layer: OWL2, text: 'Claude 担当の未振り分け記憶', by: { kind: 'human' } });
    await learner.runNow();
    assert.equal(callsB.filter((c) => c.kind === 'sort' && c.backend?.id === 'claude').length, 1, 'Claude の振り分けが通る');
    const afterClaude = (await learner.status()).billingSkipped;
    assert.ok(afterClaude, '旧版の `<払い先>` は Plus の記録として読み、同じ払い先の Claude が通っても消さない');
    assert.deepEqual([afterClaude.count, afterClaude.personal, afterClaude.org, afterClaude.codes, afterClaude.since],
      [1, 0, 1, ['insufficient_balance'], oldSince], 'W_ORG2 は Plus bot が無いので外れ、W_ORG の since はそのまま残る');

    // 2 晩目: W_ORG の Plus が再び断られるとコードだけ更新し since を引き継ぐ
    offset = DAY;
    const room = await channels.create({ name: 'org-legacy-skip', members: [OWL], workspaceId: W_ORG }, { kind: 'human' });
    await channels.post({ channelId: room.id, text: '覚えて: Plus 担当の新しいルールです。', mentions: [OWL] }, { kind: 'human' });
    await learner.runNow();
    const afterRefusal = (await learner.status()).billingSkipped;
    assert.deepEqual([afterRefusal?.codes, afterRefusal?.since], [['monthly_limit'], oldSince], '再び断られても旧版からの since を引き継ぐ');

    // 3 晩目: Plus が回復して通れば消える
    plusFails = false;
    offset = 2 * DAY;
    await learner.runNow();
    assert.equal((await learner.status()).billingSkipped, null, 'Plus が通ったら旧版から引き継いだ billingSkipped を消す');
  });
  t.ok('旧版の payerCursors と billingSkips を引き継ぎ、他接続先の成功で消さず過去の発言も再送しない', true);
}

/** この Node が、NUL（\0）を含む kind・id を memory_state から読み戻せるか（Node 22.16 の node:sqlite は最初の NUL で切る。Node 24 は切らない） */
async function nulRoundTrips() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-learn-billing-nul-'));
  const handle = openData(dir);
  try {
    const table = memoryStateTable(handle.db);
    table.save([['k\0a', 'i\0b', 1]]);
    return Object.keys(table.loadAll()).includes('k\0a');
  } finally {
    handle.release();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  }
}

/**
 * 払い先×接続先のカーソルは、鍵の区切りの NUL を含まない kind・id で memory_state に書き、再起動で全部戻す。
 * NUL のまま書くと、Node 22.16 の node:sqlite は読み戻すとき最初の NUL で切るので、再起動のたびにカーソルが消え、
 * 済んだ発言をもう一度モデルへ送って二重に払う（PR #488 の CI の Node 22.16 で落ちた）。
 * - 書いた行に NUL のバイトが無いこと（Node の版によらず確かめられる）
 * - 再起動してもモデルを呼び直さないこと（落ちるのは Node 22.16 だけ）
 * - NUL を生のまま書いた途中の版の行は（読める Node で）復元し、次の保存で NUL の無い行に書き直して消すこと
 */
async function groupCursorsAreStoredWithoutNul(t) {
  const plusBackend = { ...fake, id: 'pleiad-agent' };
  const claudeBackend = { ...fake, id: 'claude' };
  const rows = [
    { id: OWL, name: 'owl', plain: false, workspaceId: W_ORG, memory: memoryOf({ backend: 'pleiad-agent' }) },
    { id: FOX, name: 'fox', plain: false, memory: memoryOf({ backend: 'pleiad-agent' }) },
    { id: BEAR, name: 'bear', plain: false, memory: memoryOf({ backend: 'claude' }) },
  ];
  const queryRows = (dir, sql) => {
    const handle = openData(dir);
    try { return handle.db.prepare(sql).all(); } finally { handle.release(); }
  };
  const nulRows = (dir) => queryRows(dir, "SELECT kind, id FROM memory_state WHERE instr(CAST(kind AS BLOB), x'00') > 0 OR instr(CAST(id AS BLOB), x'00') > 0");
  const cursorRows = (dir) => queryRows(dir, "SELECT kind, id FROM memory_state WHERE kind LIKE 'bot.%' OR kind LIKE 'cursor.%'");

  await withLearner(rows, { defaultBackend: 'claude', backends: [plusBackend, claudeBackend] }, async ({ dir, calls, learner, channels, memory, side, bots, host }) => {
    const orgRoom = await channels.create({ name: 'org-nul', members: [OWL], workspaceId: W_ORG }, { kind: 'human' });
    const mineRoom = await channels.create({ name: 'mine-nul', members: [FOX, BEAR] }, { kind: 'human' });
    const orgPost = await channels.post({ channelId: orgRoom.id, text: '覚えて: 組織の NUL の約束事です。', mentions: [OWL] }, { kind: 'human' });
    await channels.post({ channelId: mineRoom.id, text: '覚えて: FOX の NUL の約束事です。', mentions: [FOX] }, { kind: 'human' });
    const bearPost = await channels.post({ channelId: mineRoom.id, text: '覚えて: BEAR の NUL の約束事です。', mentions: [BEAR] }, { kind: 'human' });
    const orgOffset = (await fs.stat(path.join(channels.dir, `${orgRoom.id}.jsonl`))).size;
    const mineOffset = (await fs.stat(path.join(channels.dir, `${mineRoom.id}.jsonl`))).size;
    const chat = `fake-${crypto.randomUUID()}`;
    for (const prompt of ['はじめまして。', '覚えて: FOX の DM の NUL の約束事です。']) {
      await fake.runTurn({ sessionId: chat, prompt, cwd: dir, mode: 'default', model: '',
        emit: () => {}, onPromptDelivered: () => {}, askPermission: async () => ({ allow: true }) });
    }
    const chatModified = Date.now();
    side.set(chat, { backend: 'fake', lastModified: chatModified, bot: { botId: FOX, kind: 'dm' } });
    const learnerCalls = () => calls.filter((c) => c.kind === 'learner');
    const reopen = () => createMemoryLearner({ dataDir: dir, channels, bots, memory, host, clock,
      readMessages: async (id) => fake.getMessages(id), listSessions: async () => [...side].map(([id, meta]) => ({ id, ...meta })) });

    await learner.start();
    await learner.runNow();
    assert.equal(learnerCalls().length, 3, '組織の Plus・個人の Plus・個人の Claude の 3 組が 1 回ずつ呼ばれる');
    assert.ok(cursorRows(dir).length > 0, 'カーソルの行が書かれる（この検査が空振りにならない）');
    assert.deepEqual(nulRows(dir), [], 'カーソルの行の kind・id に NUL のバイトを書かない');

    // 再起動: 3 組のカーソルがすべて戻り、済んだ発言をもう一度モデルへ送らない
    learner.close();
    const restarted = reopen();
    await restarted.start();
    await restarted.runNow();
    assert.equal(learnerCalls().length, 3, '再起動後も済んだ発言をもう一度モデルへ送らない（二重に払わない）');
    restarted.close();
    assert.deepEqual(nulRows(dir), [], '再起動して書き直しても NUL のバイトを書かない');

    // NUL を生のまま書いた途中の版の行（NUL を読み戻せる Node でだけ読める）からも戻し、次の保存で NUL の無い行へ書き直す
    if (await nulRoundTrips()) {
      const handle = openData(dir);
      try {
        const table = memoryStateTable(handle.db);
        const existing = handle.db.prepare("SELECT kind, id FROM memory_state WHERE kind LIKE 'bot.%' OR kind LIKE 'cursor.%' OR kind LIKE 'payer.%'").all();
        const orgKey = `${W_ORG}\0pleiad-agent`;
        const foxKey = 'personal\0pleiad-agent';
        const bearKey = 'personal\0claude';
        table.save([
          ...existing.map((row) => [row.kind, row.id, undefined]),
          ['payer.init', orgKey, true],
          [`payer.${orgKey}.posts`, orgRoom.id, orgPost.id],
          [`payer.${orgKey}.postOffsets`, orgRoom.id, orgOffset],
          ['payer.init', foxKey, true],
          [`payer.${foxKey}.sessions`, chat, 4],
          [`payer.${foxKey}.seen`, chat, chatModified],
          [`payer.${foxKey}.posts`, mineRoom.id, bearPost.id],
          [`payer.${foxKey}.postOffsets`, mineRoom.id, mineOffset],
          ['payer.init', bearKey, true],
          [`payer.${bearKey}.posts`, mineRoom.id, bearPost.id],
          [`payer.${bearKey}.postOffsets`, mineRoom.id, mineOffset],
        ]);
      } finally {
        handle.release();
      }
      assert.ok(nulRows(dir).length > 0, '途中の版の形（NUL を生のまま書いた行）を用意できた');
      const migrated = reopen();
      await migrated.start();
      await migrated.runNow();
      assert.equal(learnerCalls().length, 3, 'NUL を生のまま書いた行からも 3 組のカーソルを戻し、再送しない');
      migrated.close();
      assert.deepEqual(nulRows(dir), [], '次の保存で NUL を生のまま書いた行を消す');
      assert.ok(cursorRows(dir).length > 0, '消したあともカーソルは NUL の無い行で残る');
      const again = reopen();
      await again.start();
      await again.runNow();
      assert.equal(learnerCalls().length, 3, '書き直した行からも再送しない');
      again.close();
    }
  });
  t.ok('払い先×接続先のカーソルは NUL の無い行で書き、再起動しても二重に呼ばない', true);
}

/**
 * 後でよいもの 1: sortStatus の untiered と nights は、sortNight と同じ条件（学びが動いている bot の記憶だけ）で数える
 */
async function sortStatusCountsOnlyActiveLearnBots(t) {
  const rows = [
    { id: OWL, name: 'owl', plain: false, workspaceId: W_ORG, memory: memoryOf() },
    { id: FOX, name: 'fox', plain: false, workspaceId: W_ORG2, memory: memoryOf({ autoLearn: false }) },
    { id: BAT, name: 'bat', plain: false, workspaceId: W_ORG3, memory: memoryOf({ paused: true }) },
  ];
  await withLearner(rows, {}, async ({ learner, memory }) => {
    await memory.store.add({ layer: OWL, text: '動いている bot の未振り分け記憶', by: { kind: 'human' } });
    await memory.store.add({ layer: FOX, text: '学びを切った bot の未振り分け記憶', by: { kind: 'human' } });
    await memory.store.add({ layer: BAT, text: '止めた bot の未振り分け記憶', by: { kind: 'human' } });
    await memory.store.add({ layer: BEAR, text: '消した bot の未振り分け記憶', by: { kind: 'human' } });
    const originalList = memory.list.bind(memory);
    memory.list = async (...args) => [
      ...await originalList(...args),
      { id: 'm_nonbot223456', layer: 'shared', text: 'bot の層でない記憶', at: 1, updatedAt: 1, by: { kind: 'human' }, sources: [] },
    ];

    const before = await learner.sortStatus();
    assert.equal(before.untiered, 1, '振り分け前も動いている bot の 1 件だけを数える');
    assert.equal(before.nights, 1, 'あと何晩も動いている bot の件数から数える');

    await learner.runNow();
    const after = await learner.sortStatus();
    assert.equal(after.status, 'done');
    assert.equal(after.untiered, 0, '動いている bot の記憶を決めきったら untiered は 0');
    assert.equal(after.nights, 0, '動いている bot の記憶を決めきったら nights も 0');
  });
  t.ok('sortStatus の決まっていない件数とあと何晩は、学びが動いている bot の記憶だけを数える', true);
}

/**
 * 後でよいもの 2（N7）: 会話の要約（summarizeEpisode）を、全体の設定ではなくその bot の接続先で呼ぶ
 */
async function episodeSummaryUsesEachBotBackend(t) {
  const plusBackend = { ...fake, id: 'pleiad-agent' };
  const claudeBackend = { ...fake, id: 'claude' };
  const rows = [
    { id: OWL, name: 'owl', plain: false, workspaceId: W_ORG, memory: memoryOf({ backend: 'pleiad-agent' }) },
    { id: FOX, name: 'fox', plain: false, memory: memoryOf({ backend: 'pleiad-agent' }) },
    { id: BEAR, name: 'bear', plain: false, memory: memoryOf({ backend: 'claude' }) },
    { id: BAT, name: 'bat', plain: false, memory: memoryOf({ backend: '' }) },
  ];
  await withLearner(rows, { defaultBackend: 'claude', backends: [plusBackend, claudeBackend] }, async ({ calls, learner, channels }) => {
    const room = await channels.create({ name: 'ep-room', members: [FOX, BEAR, BAT] }, { kind: 'human' });
    const posts = (id, text) => [{ id, author: { kind: 'human' }, text, at: Date.now() }];

    await learner.summarizeEpisode({ botId: FOX, channelId: room.id, threadId: 't-fox', posts: posts('p-fox', '覚えて: FOX の要約は簡潔にしてください。') });
    await learner.summarizeEpisode({ botId: BEAR, channelId: room.id, threadId: 't-bear', posts: posts('p-bear', '覚えて: BEAR の要約は箇条書きにしてください。') });
    await learner.summarizeEpisode({ botId: BAT, channelId: room.id, threadId: 't-bat', posts: posts('p-bat', '覚えて: BAT の要約は結論を先にしてください。') });

    const epCalls = calls.filter((c) => c.kind === 'episode');
    assert.equal(epCalls.length, 3, '3 つの bot それぞれで要約を呼ぶ');
    assert.equal(epCalls[0].backend?.id, 'pleiad-agent', 'Plus 設定の FOX の要約は pleiad-agent で呼ぶ');
    assert.equal(epCalls[1].backend?.id, 'claude', 'Claude 設定の BEAR の要約は claude で呼ぶ');
    assert.equal(epCalls[2].backend?.id, 'claude', '既定(\'\')の BAT の要約は会話の既定（claude）で呼び、先頭 bot の Plus に引きずられない');
  });
  t.ok('会話の要約（summarizeEpisode）は各 bot の接続先で呼ぶ', true);
}

/**
 * 後でよいもの 2（N13）: 振り分けの前に設定を読み直す。学びの回の途中で止めた bot の記憶を、その晩の振り分けで呼ばない
 */
async function sortReloadsPrefsBeforeSorting(t) {
  const plusBackend = { ...fake, id: 'pleiad-agent' };
  const claudeBackend = { ...fake, id: 'claude' };
  const rows = [
    { id: OWL, name: 'owl', plain: false, workspaceId: W_ORG, memory: memoryOf({ backend: 'pleiad-agent', since: 1000 }) },
    { id: FOX, name: 'fox', plain: false, memory: memoryOf({ backend: 'claude', since: 1000 }) },
  ];
  const calls = [];
  await withLearner(rows, {
    defaultBackend: 'claude',
    backends: [plusBackend, claudeBackend],
    internalCall: async (req) => {
      calls.push(req);
      if (req.kind === 'learner' && req.billing?.tenantId === W_ORG) {
        // 学びの回の途中で組織の bot を止める（世代 since は変わらない）
        rows[0].memory.paused = true;
      }
      const out = await fake.internalTurn({ prompt: req.prompt, kind: req.kind });
      return { ...out, callId: `call-${calls.length}` };
    },
  }, async ({ learner, channels, memory }) => {
    const room = await channels.create({ name: 'org-pause-mid', members: [OWL], workspaceId: W_ORG }, { kind: 'human' });
    await channels.post({ channelId: room.id, text: '覚えて: 組織の進捗は箇条書きで共有してください。', mentions: [OWL] }, { kind: 'human' });
    const owlMem = (await memory.store.add({ layer: OWL, text: '途中で止めた組織 bot の未振り分け記憶', by: { kind: 'human' } })).entry;
    await memory.store.add({ layer: FOX, text: '動いている個人 bot の未振り分け記憶', by: { kind: 'human' } });

    await learner.runNow();
    const sortCalls = calls.filter((c) => c.kind === 'sort');
    assert.equal(sortCalls.length, 1, '振り分けは動いている個人 bot の 1 回だけ');
    assert.equal(sortCalls[0].billing?.tenantId, null, '途中で止めた組織 bot の記憶は振り分けで呼ばない');
    assert.equal(sortCalls[0].backend?.id, 'claude');
    assert.equal((await memory.list({ layer: OWL })).find((e) => e.id === owlMem.id)?.tier, undefined, '途中で止めた bot の記憶の段は変えない');
    assert.ok((await memory.list({ layer: FOX })).every((e) => Boolean(e.tier)), '動いている bot の記憶には段が付く');
  });
  t.ok('振り分けの前に設定を読み直し、学びの回の途中で止めた bot の記憶を振り分けない', true);
}

/** 作業場所（一時フォルダー）つきで learnerOf を 1 つ動かし、終わったら片付ける */
async function withLearner(rows, options, body) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-learn-billing-'));
  const keepAlive = setInterval(() => {}, 1000);
  let made = null;
  const stopKeepAlive = () => {
    clearInterval(keepAlive);
    made?.learner.stop();
  };
  activeCaseCleanups.add(stopKeepAlive);
  try {
    made = await learnerOf(dir, rows, options);
    await body({ ...made, dir });
  } finally {
    activeCaseCleanups.delete(stopKeepAlive);
    clearInterval(keepAlive);
    made?.learner.close();
    made?.memory.stop();
    await made?.channels.close().catch(() => {});
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  }
}

/** テスト用の DM 会話を作る / 追記する */
async function createBotDm(dir, side, botId, texts, backend = 'claude') {
  const chat = `fake-${crypto.randomUUID()}`;
  for (const prompt of ['はじめまして。', ...texts]) {
    await fake.runTurn({ sessionId: chat, prompt, cwd: dir, mode: 'default', model: '',
      emit: () => {}, onPromptDelivered: () => {}, askPermission: async () => ({ allow: true }) });
  }
  side.set(chat, { backend, lastModified: Date.now(), bot: { botId, kind: 'dm' } });
  return chat;
}

async function appendBotDm(dir, side, chat, texts) {
  for (const prompt of texts) {
    await fake.runTurn({ sessionId: chat, prompt, cwd: dir, mode: 'default', model: '',
      emit: () => {}, onPromptDelivered: () => {}, askPermission: async () => ({ allow: true }) });
  }
  const prev = side.get(chat);
  side.set(chat, { ...prev, lastModified: Math.max(Date.now(), (prev?.lastModified ?? 0) + 1) });
}

const multiBackends = () => ['claude', 'pleiad-agent', 'codex'].map((id) => ({ ...fake, id }));

/**
 * 場面 A: bot の学びの接続先を claude → codex に変える（新しい組）。
 * 新しい発言を足さずに次の晩を走らせても、済んだ会話・投稿を送り直さない
 */
async function botBackendSwitchedToNewGroup(t) {
  const rows = [{ id: FOX, name: 'fox', plain: false, memory: memoryOf({ backend: 'claude' }) }];
  await withLearner(rows, { defaultBackend: 'claude', backends: multiBackends() }, async ({ dir, calls, learner, channels, side }) => {
    const learnerCalls = () => calls.filter((c) => c.kind === 'learner');
    const chat = await createBotDm(dir, side, FOX, ['覚えて: DM1 は箇条書きにしてください。']);
    const room = await channels.create({ name: 'fox-a', members: [FOX] }, { kind: 'human' });
    await channels.post({ channelId: room.id, text: '覚えて: POST1 は短く書いてください。', mentions: [FOX] }, { kind: 'human' });

    await learner.runNow();
    assert.equal(learnerCalls().length, 1, '1 晩目に claude で 1 回呼ぶ');
    assert.equal(learnerCalls()[0].backend?.id, 'claude');

    await appendBotDm(dir, side, chat, ['覚えて: DM2 は丁寧語にしてください。']);
    await learner.runNow();
    assert.equal(learnerCalls().length, 2, '2 晩目に DM2 だけを claude で呼ぶ');

    // FOX の学びの接続先を codex へ変更（新しい発言なし）
    rows[0].memory.backend = 'codex';
    await learner.runNow();
    assert.equal(learnerCalls().length, 2, '接続先を新しい組（codex）へ替えても済んだ発言を送り直さない');
    await learner.runNow();
    assert.equal(learnerCalls().length, 2, '次の晩も送り直さない');

    // 新しい発言は codex へだけ 1 回送る
    await channels.post({ channelId: room.id, text: '覚えて: POST2 は結論を先にしてください。', mentions: [FOX] }, { kind: 'human' });
    await learner.runNow();
    assert.equal(learnerCalls().length, 3, '新しい発言だけは codex へ 1 回送る');
    assert.equal(learnerCalls()[2].backend?.id, 'codex');
    const texts = statementsOf(learnerCalls()[2].prompt).map((i) => i.text).join('\n');
    assert.ok(texts.includes('POST2') && !texts.includes('POST1') && !texts.includes('DM1') && !texts.includes('DM2'));
  });
  t.ok('場面 A: bot の学びの接続先を新しい組（claude → codex）へ替えても送り直さない', true);
}

/**
 * 場面 B: bot が、別の bot がすでにいる既存の組（pleiad-agent）へ移る。
 * 移った先で済んだ会話・投稿を送り直さない
 */
async function botMovedToExistingGroup(t) {
  const rows = [
    { id: FOX, name: 'fox', plain: false, memory: memoryOf({ backend: 'claude' }) },
    { id: BEAR, name: 'bear', plain: false, memory: memoryOf({ backend: 'pleiad-agent' }) },
  ];
  await withLearner(rows, { defaultBackend: 'claude', backends: multiBackends() }, async ({ dir, calls, learner, channels, side }) => {
    const learnerCalls = () => calls.filter((c) => c.kind === 'learner');
    const foxChat = await createBotDm(dir, side, FOX, ['覚えて: DM1 は箇条書きにしてください。', '覚えて: DM2 は丁寧語にしてください。']);
    await createBotDm(dir, side, BEAR, ['覚えて: BEAR-DM は表で出してください。']);
    const room = await channels.create({ name: 'fox-b', members: [FOX] }, { kind: 'human' });
    await channels.post({ channelId: room.id, text: '覚えて: POST1 は短く書いてください。', mentions: [FOX] }, { kind: 'human' });

    await learner.runNow();
    assert.equal(learnerCalls().length, 2, '1 晩目に claude と pleiad-agent を 1 回ずつ呼ぶ');
    await learner.runNow();
    assert.equal(learnerCalls().length, 2, '2 晩目は新しい発言がないので呼ばない');

    // FOX を BEAR のいる既存の組（pleiad-agent）へ移す（新しい発言なし）
    rows[0].memory.backend = 'pleiad-agent';
    await learner.runNow();
    assert.equal(learnerCalls().length, 2, '既存の組（pleiad-agent）へ移しても済んだ会話・投稿を送り直さない');
    await learner.runNow();
    assert.equal(learnerCalls().length, 2, '次の晩も送り直さない');

    // 正の対照: 移った先の組に新しい発言を足すと、その発言だけを pleiad-agent で 1 回送る
    await appendBotDm(dir, side, foxChat, ['覚えて: DM3 は結論を先にしてください。']);
    await learner.runNow();
    assert.equal(learnerCalls().length, 3, '移った先の既存の組で新しい発言を 1 回だけ送る');
    assert.equal(learnerCalls()[2].backend?.id, 'pleiad-agent', '新しい発言は移った先の接続先で送る');
    const movedItems = statementsOf(learnerCalls()[2].prompt);
    const movedTexts = movedItems.map((i) => i.text).join('\n');
    assert.equal(movedItems.filter((i) => i.text.includes('DM3')).length, 1, '新しい発言は 1 回だけ入れる');
    assert.ok(movedTexts.includes('DM3') && !movedTexts.includes('DM1') && !movedTexts.includes('DM2') && !movedTexts.includes('POST1') && !movedTexts.includes('BEAR-DM'),
      '前の DM・投稿（BEAR の分も）を送り直さない');
  });
  t.ok('場面 B: 別の bot がいる既存の組（pleiad-agent）へ移しても送り直さない', true);
}

/**
 * 場面 C: 全体の既定の接続先を claude → pleiad-agent に変える（memory.backend が空の bot）。
 * 済んだ会話・投稿を Plus へ送り直さない
 */
async function defaultBackendChanged(t) {
  const rows = [{ id: FOX, name: 'fox', plain: false, memory: memoryOf({ backend: '' }) }];
  await withLearner(rows, { defaultBackend: 'claude', backends: multiBackends() }, async ({ dir, calls, learner, channels, side, prefs }) => {
    const learnerCalls = () => calls.filter((c) => c.kind === 'learner');
    const chat = await createBotDm(dir, side, FOX, ['覚えて: DM1 は箇条書きにしてください。']);
    const room = await channels.create({ name: 'fox-c', members: [FOX] }, { kind: 'human' });
    await channels.post({ channelId: room.id, text: '覚えて: POST1 は短く書いてください。', mentions: [FOX] }, { kind: 'human' });

    await learner.runNow();
    assert.equal(learnerCalls().length, 1, '1 晩目は既定の claude で 1 回呼ぶ');
    assert.equal(learnerCalls()[0].backend?.id, 'claude');

    // 全体の既定を pleiad-agent へ変更（新しい発言なし）
    prefs.backend = 'pleiad-agent';
    await learner.runNow();
    assert.equal(learnerCalls().length, 1, '全体の既定を替えても済んだ会話・投稿を Plus へ送り直さない');
    await learner.runNow();
    assert.equal(learnerCalls().length, 1, '次の晩も送り直さない');

    // 正の対照: 既定を替えた後に新しい発言を足すと、その発言だけを pleiad-agent で 1 回送る
    await appendBotDm(dir, side, chat, ['覚えて: DM2 は丁寧語にしてください。']);
    await learner.runNow();
    assert.equal(learnerCalls().length, 2, '既定を替えた後も新しい発言は 1 回だけ送る');
    assert.equal(learnerCalls()[1].backend?.id, 'pleiad-agent', '新しい発言は替えた先の既定の接続先で送る');
    const changedItems = statementsOf(learnerCalls()[1].prompt);
    const changedTexts = changedItems.map((i) => i.text).join('\n');
    assert.equal(changedItems.filter((i) => i.text.includes('DM2')).length, 1, '新しい発言は 1 回だけ入れる');
    assert.ok(changedTexts.includes('DM2') && !changedTexts.includes('DM1') && !changedTexts.includes('POST1'), '前の DM・投稿を送り直さない');
  });
  t.ok('場面 C: 全体の既定（claude → pleiad-agent）を替えても送り直さない', true);
}

/**
 * 場面 D: claude → pleiad-agent → claude と切り替えて戻す。
 * 切り替えたときも戻したときも、済んだ会話・投稿を送り直さない
 */
async function botBackendSwitchedAndReturned(t) {
  const rows = [{ id: FOX, name: 'fox', plain: false, memory: memoryOf({ backend: 'claude' }) }];
  await withLearner(rows, { defaultBackend: 'claude', backends: multiBackends() }, async ({ dir, calls, learner, channels, side }) => {
    const learnerCalls = () => calls.filter((c) => c.kind === 'learner');
    const chat = await createBotDm(dir, side, FOX, ['覚えて: DM1 は箇条書きにしてください。']);
    const room = await channels.create({ name: 'fox-d', members: [FOX] }, { kind: 'human' });
    await channels.post({ channelId: room.id, text: '覚えて: POST1 は短く書いてください。', mentions: [FOX] }, { kind: 'human' });

    await learner.runNow();
    assert.equal(learnerCalls().length, 1, '1 晩目は claude で DM1・POST1 を呼ぶ');

    rows[0].memory.backend = 'pleiad-agent';
    await learner.runNow();
    assert.equal(learnerCalls().length, 1, 'pleiad-agent へ替えても DM1・POST1 を送り直さない');

    await appendBotDm(dir, side, chat, ['覚えて: DM2 は丁寧語にしてください。']);
    await channels.post({ channelId: room.id, text: '覚えて: POST2 は絵文字なしで書いてください。', mentions: [FOX] }, { kind: 'human' });
    await learner.runNow();
    assert.equal(learnerCalls().length, 2, '3 晩目に DM2・POST2 だけを pleiad-agent で呼ぶ');
    assert.equal(learnerCalls()[1].backend?.id, 'pleiad-agent');
    const thirdTexts = statementsOf(learnerCalls()[1].prompt).map((i) => i.text).join('\n');
    assert.ok(thirdTexts.includes('DM2') && thirdTexts.includes('POST2') && !thirdTexts.includes('DM1') && !thirdTexts.includes('POST1'));

    // claude へ戻す（新しい発言なし）
    rows[0].memory.backend = 'claude';
    await learner.runNow();
    assert.equal(learnerCalls().length, 2, 'claude へ戻しても DM2・POST2 を送り直さない');

    // 正の対照: 戻した後に新しい発言を足すと、その発言だけを claude で 1 回送る
    await appendBotDm(dir, side, chat, ['覚えて: DM3 は絵文字なしで書いてください。']);
    await learner.runNow();
    assert.equal(learnerCalls().length, 3, '戻した先の claude で新しい発言を 1 回だけ送る');
    assert.equal(learnerCalls()[2].backend?.id, 'claude', '新しい発言は戻した先の接続先で送る');
    const returnedItems = statementsOf(learnerCalls()[2].prompt);
    const returnedTexts = returnedItems.map((i) => i.text).join('\n');
    assert.equal(returnedItems.filter((i) => i.text.includes('DM3')).length, 1, '新しい発言は 1 回だけ入れる');
    assert.ok(returnedTexts.includes('DM3') && !returnedTexts.includes('DM1') && !returnedTexts.includes('DM2') && !returnedTexts.includes('POST1') && !returnedTexts.includes('POST2'),
      '前の DM・投稿を送り直さない');
  });
  t.ok('場面 D: claude → pleiad-agent → claude と切り替えて戻しても送り直さない', true);
}

/**
 * 場面 E: Plus に断られている bot（FOX）を、先に進んでいる claude の組（BEAR）へ移す。
 * 断られていた間の FOX の投稿・会話が移った先の組で必ず 1 回だけ送られ、BEAR の済んだ発言は送り直さない
 */
async function refusedBotMovedToAdvancedGroup(t) {
  const rows = [
    { id: FOX, name: 'fox', plain: false, memory: memoryOf({ backend: 'pleiad-agent' }) },
    { id: BEAR, name: 'bear', plain: false, memory: memoryOf({ backend: 'claude' }) },
  ];
  const calls = [];
  await withLearner(rows, {
    defaultBackend: 'claude',
    backends: multiBackends(),
    internalCall: async (req) => {
      calls.push(req);
      if (req.backend?.id === 'pleiad-agent') {
        throw new PlusError({ status: 429, code: 'insufficient_balance', message: 'insufficient balance' });
      }
      const out = await fake.internalTurn({ prompt: req.prompt, kind: req.kind });
      return { ...out, callId: `call-${calls.length}` };
    },
  }, async ({ dir, learner, channels, memory, side }) => {
    const learnerCalls = () => calls.filter((c) => c.kind === 'learner');
    await createBotDm(dir, side, FOX, ['覚えて: FOX-DM は箇条書きにしてください。']);
    await createBotDm(dir, side, BEAR, ['覚えて: BEAR-DM は表で出してください。']);
    const room = await channels.create({ name: 'shared-e', members: [FOX, BEAR] }, { kind: 'human' });
    await channels.post({ channelId: room.id, text: '覚えて: FOX-POST は短く書いてください。', mentions: [FOX] }, { kind: 'human' });
    await channels.post({ channelId: room.id, text: '覚えて: BEAR-POST は結論を先にしてください。', mentions: [BEAR] }, { kind: 'human' });
    await channels.post({ channelId: room.id, text: '覚えて: BOTH-POST は丁寧語にしてください。', mentions: [FOX, BEAR] }, { kind: 'human' });

    // 1 晩目: Plus は断られ、claude は BEAR の分だけ進む
    await learner.runNow();
    assert.equal(learnerCalls().length, 2, '1 晩目は Plus（断られる）と claude（BEAR）の 2 回');
    assert.equal((await memory.list({ layer: BEAR })).length, 3, 'BEAR の 3 件の記憶が書かれる');
    assert.equal((await memory.list({ layer: FOX })).length, 0, '断られた FOX の記憶はまだ 0 件');

    // FOX を先に進んでいる claude の組へ移す（新しい発言なし）
    rows[0].memory.backend = 'claude';
    await learner.runNow();
    const afterMove = learnerCalls().slice(2);
    assert.equal(afterMove.length, 1, '移った次の晩に断られていた FOX の分が 1 回だけ送られる');
    assert.equal(afterMove[0].backend?.id, 'claude');
    const sentItems = statementsOf(afterMove[0].prompt);
    const sentTexts = sentItems.map((i) => i.text).join('\n');
    assert.ok(sentTexts.includes('FOX-DM') && sentTexts.includes('FOX-POST') && sentTexts.includes('BOTH-POST'),
      '断られていた間の FOX の DM・投稿・共有投稿を取りこぼさず送る');
    assert.ok(!sentTexts.includes('BEAR-DM') && !sentTexts.includes('BEAR-POST'),
      '先に進んでいた BEAR の済んだ DM・投稿を送り直さない');
    assert.ok(sentItems.every((i) => i.botId !== BEAR && !i.botIds?.includes(BEAR)),
      '共有投稿の宛先にも済んだ BEAR を入れない');
    assert.equal((await memory.list({ layer: FOX })).length, 3, 'FOX の 3 件の記憶が書かれる');
    assert.equal((await memory.list({ layer: BEAR })).length, 3, 'BEAR の記憶は増えない');

    // 3 晩目: 新しい発言がないので何も送らない
    await learner.runNow();
    assert.equal(learnerCalls().length, 3, '3 晩目は送り直し 0 件');
  });
  t.ok('場面 E: Plus に断られている bot を先に進んでいる claude の組へ移すと、断られていた分だけ 1 回送る', true);
}

/**
 * ワークスペース移動: 個人 → 組織へ bot を移しても、済んだ会話・投稿を組織の払い先へ送り直さない
 */
async function botMovedAcrossWorkspaces(t) {
  const rows = [
    { id: FOX, name: 'fox', plain: false, workspaceId: null, memory: memoryOf({ backend: 'claude' }) },
    { id: OWL, name: 'owl', plain: false, workspaceId: W_ORG, memory: memoryOf({ backend: 'claude' }) },
  ];
  await withLearner(rows, { defaultBackend: 'claude', backends: multiBackends() }, async ({ dir, calls, learner, channels, side }) => {
    const learnerCalls = () => calls.filter((c) => c.kind === 'learner');
    const chat = await createBotDm(dir, side, FOX, ['覚えて: 個人時代の DM は短く書いてください。']);
    const room = await channels.create({ name: 'ws-move', members: [FOX, OWL] }, { kind: 'human' });
    await channels.post({ channelId: room.id, text: '覚えて: 個人時代の投稿は箇条書きにしてください。', mentions: [FOX] }, { kind: 'human' });
    await channels.post({ channelId: room.id, text: '覚えて: 組織の OWL の投稿は表で出してください。', mentions: [OWL] }, { kind: 'human' });

    await learner.runNow();
    assert.equal(learnerCalls().length, 2, '1 晩目は個人（FOX）と組織（OWL）で 1 回ずつ呼ぶ');

    // FOX を個人から組織 W_ORG へ移す（新しい発言なし）
    rows[0].workspaceId = W_ORG;
    await learner.runNow();
    assert.equal(learnerCalls().length, 2, '個人 → 組織へ移しても済んだ会話・投稿を送り直さない');

    // 移動後の新しい発言は組織の払い先で 1 回だけ送る
    await appendBotDm(dir, side, chat, ['覚えて: 組織移行後の DM は丁寧語にしてください。']);
    await channels.post({ channelId: room.id, text: '覚えて: 組織移行後の投稿は結論を先にしてください。', mentions: [FOX] }, { kind: 'human' });
    await learner.runNow();
    assert.equal(learnerCalls().length, 3, '移行後の新しい発言だけは 1 回送る');
    assert.equal(learnerCalls()[2].billing?.tenantId, W_ORG, '移行後の新しい発言は組織の払い先で呼ぶ');
    const texts = statementsOf(learnerCalls()[2].prompt).map((i) => i.text).join('\n');
    assert.ok(texts.includes('組織移行後の DM') && texts.includes('組織移行後の投稿'));
    assert.ok(!texts.includes('個人時代の DM') && !texts.includes('個人時代の投稿'));
  });
  t.ok('bot をほかのワークスペース（個人 → 組織）へ移しても送り直さない', true);
}

/**
 * 場面 U1: bot の払い先の控えが読めない晩（unavailable）の呼び出しが通るとき。
 * 1 晩目に読んだ会話・チャンネルの発言を、控えが戻って個人になった 2 晩目に送り直さない
 */
async function unavailablePayerSuccessThenPersonal(t) {
  const rows = [{ id: OWL, name: 'owl', plain: false, workspaceUnavailable: true, memory: memoryOf() }];
  await withLearner(rows, {}, async ({ dir, calls, learner, channels, side }) => {
    const learnerCalls = () => calls.filter((call) => call.kind === 'learner');
    const chat = await createBotDm(dir, side, OWL, ['覚えて: U1 の DM1 は短く書いてください。'], 'fake');
    const room = await channels.create({ name: 'u1-room', members: [OWL] }, { kind: 'human' });
    await channels.post({ channelId: room.id, text: '覚えて: U1 の POST1 は表で出してください。', mentions: [OWL] }, { kind: 'human' });

    await learner.runNow();
    assert.equal(learnerCalls().length, 1, '1 晩目は unavailable の群を 1 回呼ぶ');
    assert.equal(learnerCalls()[0].billing?.unavailable, true, '1 晩目は unavailable の払い先で呼ぶ');

    // 2 晩目: 控えが戻り、bot は個人。新しい発言を 1 つ足す
    rows[0].workspaceUnavailable = false;
    rows[0].workspaceId = null;
    await appendBotDm(dir, side, chat, ['覚えて: U1 の DM2 は結論を先に書いてください。']);
    await learner.runNow();

    const night2 = learnerCalls().slice(1);
    assert.equal(night2.length, 1, '2 晩目は新しい発言の分だけ 1 回呼ぶ');
    assert.equal(night2[0].billing?.tenantId, null, '2 晩目は個人の払い先で呼ぶ');
    assert.notEqual(night2[0].billing?.unavailable, true, '2 晩目は unavailable の払い先にしない');
    const night2Texts = statementsOf(night2[0].prompt).map((item) => item.text).join('\n');
    assert.ok(night2Texts.includes('U1 の DM2'), '2 晩目は新しい発言を送る');
    assert.ok(!night2Texts.includes('U1 の DM1') && !night2Texts.includes('U1 の POST1'), '1 晩目に読んだ発言を送り直さない');

    const all = learnerItems(calls);
    for (const text of ['U1 の DM1', 'U1 の POST1', 'U1 の DM2']) {
      assert.equal(countText(all, text), 1, `${text} は 2 晩を通して AI へ 1 回だけ`);
    }
  });
  t.ok('場面 U1: 払い先の控えが読めない晩の呼び出しが通れば、控えが戻っても送り直さない', true);
}

/**
 * 場面 U2: unavailable の払い先が Plus に断られる（isBillingStop に当たる断り）。
 * 1 晩目は位置を進めず、2 晩目に控えが戻って個人になったら、その発言を個人の払い先で 1 回だけ送る
 */
async function unavailablePayerRefusedThenPersonal(t) {
  const rows = [
    { id: OWL, name: 'owl', plain: false, workspaceUnavailable: true, memory: memoryOf() },
    { id: FOX, name: 'fox', plain: false, memory: memoryOf() },
  ];
  const attempts = [];
  const sent = [];
  await withLearner(rows, {
    internalCall: async (req) => {
      attempts.push(req);
      if (req.billing?.unavailable === true) throw new PlusModelError('workspace_unavailable', 'workspace unavailable');
      sent.push(req);
      const out = await fake.internalTurn({ prompt: req.prompt, kind: req.kind });
      return { ...out, callId: `call-${attempts.length}` };
    },
  }, async ({ dir, learner, channels, side }) => {
    await createBotDm(dir, side, OWL, ['覚えて: U2 の DM1 は箇条書きにしてください。'], 'fake');
    const room = await channels.create({ name: 'u2-room', members: [OWL] }, { kind: 'human' });
    await channels.post({ channelId: room.id, text: '覚えて: U2 の POST1 は丁寧語にしてください。', mentions: [OWL] }, { kind: 'human' });
    await createBotDm(dir, side, FOX, ['覚えて: U2 の個人の DM は結論を先に書いてください。'], 'fake');

    // 1 晩目: unavailable の群は断られる。個人の群は通るので、夜の整理は落ちない
    await learner.runNow();
    assert.equal(attempts.filter((call) => call.kind === 'learner' && call.billing?.unavailable === true).length, 1,
      '1 晩目に unavailable の群を 1 回試す');
    assert.equal(sent.filter((call) => call.kind === 'learner' && call.billing?.unavailable === true).length, 0,
      '1 晩目の unavailable の呼び出しは断られる');

    // 2 晩目: 控えが戻り個人
    rows[0].workspaceUnavailable = false;
    rows[0].workspaceId = null;
    await learner.runNow();

    const learned = sent.filter((call) => call.kind === 'learner');
    const items = learned.flatMap((call) => statementsOf(call.prompt));
    for (const text of ['U2 の DM1', 'U2 の POST1']) {
      assert.equal(countText(items, text), 1, `${text} は通った呼び出しで 1 回だけ（2 回にしない）`);
    }
    const personalTexts = learned
      .filter((call) => call.billing && call.billing.tenantId === null && call.billing.unavailable !== true)
      .flatMap((call) => statementsOf(call.prompt)).map((item) => item.text).join('\n');
    assert.ok(personalTexts.includes('U2 の DM1') && personalTexts.includes('U2 の POST1'),
      '1 晩目に断られた発言は 2 晩目に個人の払い先で送る');
  });
  t.ok('場面 U2: unavailable の払い先が断られても位置を進めず、控えが戻った次の晩に個人で 1 回だけ送る', true);
}

/**
 * 場面 U3（逆向き）: 個人 → 控えが読めない → 個人、の 3 晩。
 * 読めない晩に足した発言も含め、どの発言も通して 1 回ずつしか AI へ送らない
 */
async function personalUnavailablePersonalSendsEachOnce(t) {
  const rows = [{ id: OWL, name: 'owl', plain: false, memory: memoryOf() }];
  await withLearner(rows, {}, async ({ dir, calls, learner, channels, side }) => {
    const chat = await createBotDm(dir, side, OWL, ['覚えて: U3 の DM1 は短く書いてください。'], 'fake');
    const room = await channels.create({ name: 'u3-room', members: [OWL] }, { kind: 'human' });
    await channels.post({ channelId: room.id, text: '覚えて: U3 の POST1 は表で出してください。', mentions: [OWL] }, { kind: 'human' });
    await learner.runNow();

    // 2 晩目: 控えが読めない間に新しい発言を足す（unavailable の呼び出しは通る）
    rows[0].workspaceUnavailable = true;
    await appendBotDm(dir, side, chat, ['覚えて: U3 の DM2 は結論を先に書いてください。']);
    await channels.post({ channelId: room.id, text: '覚えて: U3 の POST2 は丁寧語にしてください。', mentions: [OWL] }, { kind: 'human' });
    await learner.runNow();

    // 3 晩目: 控えが戻り個人
    rows[0].workspaceUnavailable = false;
    await learner.runNow();

    const learnerCalls = calls.filter((call) => call.kind === 'learner');
    assert.equal(learnerCalls.length, 2, '3 晩目は新しい発言がないので呼ばない');
    assert.equal(learnerCalls[0].billing?.tenantId, null, '1 晩目は個人の払い先');
    assert.equal(learnerCalls[1].billing?.unavailable, true, '2 晩目だけ unavailable の払い先');
    const items = learnerItems(calls);
    for (const text of ['U3 の DM1', 'U3 の POST1', 'U3 の DM2', 'U3 の POST2']) {
      assert.equal(countText(items, text), 1, `${text} は 3 晩を通して AI へ 1 回だけ`);
    }
  });
  t.ok('場面 U3: 個人 → 控えが読めない → 個人と戻っても、発言は通して 1 回ずつ', true);
}

/**
 * PR #488 の組ごとのカーソル（payer.<payer>%00<backend>.*）から新しい形へ引き継ぐとき:
 * - 同じ組のまま上げれば、それぞれの組の位置を引き継いで二重送りも取りこぼしも出さない
 * - 組が変わっていたり複数組に同じ会話がある場合は、遅い方（小さい方）の位置を使い、取りこぼしを出さない
 */
async function legacyPr488GroupCursorsMigration(t) {
  // (a) 同じ組のまま上げる: Plus（遅れている）と claude（先に進んでいる）の位置をそれぞれの bot が引き継ぐ
  const rowsA = [
    { id: FOX, name: 'fox', plain: false, memory: memoryOf({ backend: 'pleiad-agent' }) },
    { id: BEAR, name: 'bear', plain: false, memory: memoryOf({ backend: 'claude' }) },
  ];
  await withLearner(rowsA, { defaultBackend: 'claude', backends: multiBackends() }, async ({ dir, calls, learner, channels }) => {
    const room = await channels.create({ name: 'pr488-a', members: [FOX, BEAR] }, { kind: 'human' });
    const p1 = await channels.post({ channelId: room.id, text: '覚えて: P1 はもう済んでいます。', mentions: [FOX, BEAR] }, { kind: 'human' });
    const off1 = (await fs.stat(path.join(channels.dir, `${room.id}.jsonl`))).size;
    const p2 = await channels.post({ channelId: room.id, text: '覚えて: P2 は Plus だけ未読です。', mentions: [FOX, BEAR] }, { kind: 'human' });
    const off2 = (await fs.stat(path.join(channels.dir, `${room.id}.jsonl`))).size;

    const handle = openData(dir);
    try {
      memoryStateTable(handle.db).save([
        ['meta', 'lastRunAt', Date.now() - DAY],
        ['payer.init', 'personal%00pleiad-agent', true],
        ['payer.personal%00pleiad-agent.posts', room.id, p1.id],
        ['payer.personal%00pleiad-agent.postOffsets', room.id, off1],
        ['payer.init', 'personal%00claude', true],
        ['payer.personal%00claude.posts', room.id, p2.id],
        ['payer.personal%00claude.postOffsets', room.id, off2],
      ]);
    } finally {
      handle.release();
    }

    await learner.start();
    await learner.runNow();
    const learnerCalls = calls.filter((c) => c.kind === 'learner');
    assert.equal(learnerCalls.length, 1, '遅れていた FOX の組だけ 1 回呼ぶ（BEAR は再送しない）');
    assert.equal(learnerCalls[0].backend?.id, 'pleiad-agent');
    const texts = statementsOf(learnerCalls[0].prompt).map((i) => i.text).join('\n');
    assert.ok(texts.includes('P2') && !texts.includes('P1'), 'FOX は P2 だけを読み、P1 は再送しない');
  });

  // (b) 移行時点で組が変わっていた（codex）＋同じ会話が複数組に食い違って残っている場合: 遅い方（小さい方）を使って取りこぼさない
  const rowsB = [
    { id: FOX, name: 'fox', plain: false, memory: memoryOf({ backend: 'codex' }) },
  ];
  await withLearner(rowsB, { defaultBackend: 'claude', backends: multiBackends() }, async ({ dir, calls, learner, channels, side }) => {
    const room = await channels.create({ name: 'pr488-b', members: [FOX] }, { kind: 'human' });
    const p1 = await channels.post({ channelId: room.id, text: '覚えて: 移行前 P1 は両方済んでいます。', mentions: [FOX] }, { kind: 'human' });
    const off1 = (await fs.stat(path.join(channels.dir, `${room.id}.jsonl`))).size;
    const p2 = await channels.post({ channelId: room.id, text: '覚えて: 移行前 P2 は遅い組が未読です。', mentions: [FOX] }, { kind: 'human' });
    const off2 = (await fs.stat(path.join(channels.dir, `${room.id}.jsonl`))).size;
    const chat = await createBotDm(dir, side, FOX, ['覚えて: 移行前 DM1 は済み。', '覚えて: 移行前 DM2 は遅い組が未読。']);
    const chatModified = side.get(chat).lastModified;

    const handle = openData(dir);
    try {
      memoryStateTable(handle.db).save([
        ['meta', 'lastRunAt', Date.now() - DAY],
        ['payer.init', 'personal%00pleiad-agent', true],
        ['payer.personal%00pleiad-agent.sessions', chat, 4],
        ['payer.personal%00pleiad-agent.posts', room.id, p1.id],
        ['payer.personal%00pleiad-agent.postOffsets', room.id, off1],
        ['payer.init', 'personal%00claude', true],
        ['payer.personal%00claude.sessions', chat, 6],
        ['payer.personal%00claude.seen', chat, chatModified],
        ['payer.personal%00claude.posts', room.id, p2.id],
        ['payer.personal%00claude.postOffsets', room.id, off2],
      ]);
    } finally {
      handle.release();
    }

    await learner.start();
    await learner.runNow();
    const learnerCalls = calls.filter((c) => c.kind === 'learner');
    assert.equal(learnerCalls.length, 1, '遅い方の位置から未読分だけ 1 回送る');
    assert.equal(learnerCalls[0].backend?.id, 'codex');
    const texts = statementsOf(learnerCalls[0].prompt).map((i) => i.text).join('\n');
    assert.ok(texts.includes('移行前 P2') && texts.includes('移行前 DM2'), '遅い方の組が未読だった投稿・DM を取りこぼさない');
    assert.ok(!texts.includes('移行前 P1') && !texts.includes('移行前 DM1'), '両方済んでいた投稿・DM は再送しない');
  });
  t.ok('PR #488 の組ごとのカーソルから新しい形へ移すとき、遅い方の位置を使い取りこぼしも二重送りも出さない', true);
}

/**
 * 止めていた bot を再開したとき: 止める前の済んだ発言は送り直さず、止めていた間の発言だけを読む
 */
async function pausedBotResumedKeepsItsCursor(t) {
  const rows = [
    { id: FOX, name: 'fox', plain: false, memory: memoryOf({ backend: 'claude' }) },
    { id: BAT, name: 'bat', plain: false, memory: memoryOf({ backend: 'claude' }) },
  ];
  await withLearner(rows, { defaultBackend: 'claude', backends: multiBackends() }, async ({ dir, calls, learner, channels, side }) => {
    const learnerCalls = () => calls.filter((c) => c.kind === 'learner');
    const batChat = await createBotDm(dir, side, BAT, ['覚えて: BAT-DM1 は止める前。']);
    const room = await channels.create({ name: 'pause-room', members: [FOX, BAT] }, { kind: 'human' });
    await channels.post({ channelId: room.id, text: '覚えて: BOTH1 は止める前。', mentions: [FOX, BAT] }, { kind: 'human' });

    await learner.runNow();
    assert.equal(learnerCalls().length, 1, '1 晩目は FOX と BAT の分を 1 回で学ぶ');

    // BAT を止めて、その間に FOX と BAT 宛ての発言を足す
    rows[1].memory.paused = true;
    await appendBotDm(dir, side, batChat, ['覚えて: BAT-DM2 は止めていた間。']);
    await channels.post({ channelId: room.id, text: '覚えて: BOTH2 は止めていた間。', mentions: [FOX, BAT] }, { kind: 'human' });
    await learner.runNow();
    assert.equal(learnerCalls().length, 2, '2 晩目は FOX の分だけ進む');
    const night2Texts = statementsOf(learnerCalls()[1].prompt).map((i) => i.text).join('\n');
    assert.ok(night2Texts.includes('BOTH2') && !night2Texts.includes('BAT-DM2'));

    // BAT を再開する（新しい発言なし）
    rows[1].memory.paused = false;
    await learner.runNow();
    assert.equal(learnerCalls().length, 3, '3 晩目に BAT の止めていた間の分だけ 1 回送る');
    const night3Items = statementsOf(learnerCalls()[2].prompt);
    const night3Texts = night3Items.map((i) => i.text).join('\n');
    assert.ok(night3Texts.includes('BAT-DM2') && night3Texts.includes('BOTH2'), '止めていた間の BAT の DM・投稿を取りこぼさない');
    assert.ok(!night3Texts.includes('BAT-DM1') && !night3Texts.includes('BOTH1'), '止める前の済んだ発言は送り直さない');
    assert.ok(night3Items.every((i) => i.botId !== FOX && !i.botIds?.includes(FOX)), '済んだ FOX に送り直さない');
  });
  t.ok('止めていた bot を再開しても、止める前の発言は送り直さず休んでいた間だけを読む', true);
}

/** 組織の bot 宛ての投稿と、個人の bot 宛ての投稿を 1 件ずつ置く */
async function postBoth(channels, { org = true, personal = true } = {}) {
  const made = {};
  if (org) {
    made.org = await channels.create({ name: 'org-room', members: [OWL], workspaceId: W_ORG }, { kind: 'human' });
    await channels.post({ channelId: made.org.id, text: '覚えて: 組織の進捗は一行ずつ伝えてください。', mentions: [OWL] }, { kind: 'human' });
  }
  if (personal) {
    made.mine = await channels.create({ name: 'my-room', members: [FOX] }, { kind: 'human' });
    await channels.post({ channelId: made.mine.id, text: '覚えて: 個人の返事は結論を最初に書いてください。', mentions: [FOX] }, { kind: 'human' });
  }
  return made;
}

const orgAndPersonalRows = () => [
  { id: OWL, name: 'owl', plain: false, workspaceId: W_ORG, memory: memoryOf() },
  { id: FOX, name: 'fox', plain: false, memory: memoryOf() },
];

/**
 * PR #500 の後の指摘 2: 前の晩に断られた払い先が、今夜は問い合わせて通った後で片方の bot だけ止まった。
 * 問い合わせは通っているので、断りの記録は消す
 */
async function partialStopCountsAsAsked(t) {
  const rows = [
    { id: FOX, name: 'fox', plain: false, memory: memoryOf({ backend: 'claude' }) },
    { id: BEAR, name: 'bear', plain: false, memory: memoryOf({ backend: 'claude' }) },
  ];
  let refuse = true;
  await withLearner(rows, {
    defaultBackend: 'claude', backends: multiBackends(),
    internalCall: async (req) => {
      if (refuse) throw new PlusError({ status: 429, code: 'insufficient_balance' });
      if (req.kind === 'learner') rows[1].memory.paused = true;
      const out = await fake.internalTurn({ prompt: req.prompt, kind: req.kind });
      return { ...out, callId: 'call-partial' };
    },
  }, async ({ dir, learner, side }) => {
    await createBotDm(dir, side, FOX, ['覚えて: FOX-ASKED は短く。']);
    await pause(20);
    await createBotDm(dir, side, BEAR, ['覚えて: BEAR-ASKED は丁寧に。']);
    await learner.runNow();
    assert.ok((await learner.status()).billingSkipped, '断られた晩は billingSkipped が付く');
    refuse = false;
    await learner.runNow();
    assert.equal((await learner.status()).billingSkipped, null, '問い合わせて通ったら、途中で止めた束でも断りの記録を消す');
  });
  t.ok('途中で打ち切った束でも、問い合わせて通った払い先は断りの記録から外れる', true);
}

/**
 * PR #500 の後の指摘 3: 止めた bot の書き込みを飛ばした直後に再開する（その間に同じ組の別の bot が止まる）と、
 * 位置を進めてしまい学びを失う。飛ばした bot の位置は進めず、翌晩にもう一度送る
 */
async function resumedBotAfterSkipKeepsCursor(t) {
  const rows = [
    { id: FOX, name: 'fox', plain: false, memory: memoryOf({ backend: 'claude' }) },
    { id: BEAR, name: 'bear', plain: false, memory: memoryOf({ backend: 'claude' }) },
  ];
  const calls = [];
  let pauseOnCall = true;
  await withLearner(rows, {
    defaultBackend: 'claude', backends: multiBackends(),
    internalCall: async (req) => {
      calls.push(req);
      if (req.kind === 'learner' && pauseOnCall) { pauseOnCall = false; rows[1].memory.paused = true; }
      const out = await fake.internalTurn({ prompt: req.prompt, kind: req.kind });
      if (req.kind !== 'learner') return { ...out, callId: 'call-' + calls.length };
      const body = JSON.parse(out.text);
      body.memories = [
        { action: 'add', layer: BEAR, text: 'BEAR-SKIPPED は書かない。', sourceIndexes: [1] },
        { action: 'add', layer: FOX, text: 'FOX-RESUME は書く。', sourceIndexes: [0] },
      ];
      return { text: JSON.stringify(body), callId: 'call-' + calls.length };
    },
  }, async ({ dir, learner, side, memory }) => {
    const learnerCalls = () => calls.filter((call) => call.kind === 'learner');
    await createBotDm(dir, side, FOX, ['覚えて: FOX-AGAIN は短く。']);
    await pause(20);
    await createBotDm(dir, side, BEAR, ['覚えて: BEAR-AGAIN は丁寧に。']);
    const originalWrite = memory.write.bind(memory);
    memory.write = async (...args) => {
      const result = await originalWrite(...args);
      // 飛ばされた bot が再開し、代わりに書いていた bot が止まる
      if (args[0]?.layer === FOX) { rows[1].memory.paused = false; rows[0].memory.paused = true; }
      return result;
    };

    await learner.runNow();
    assert.equal(rows[1].memory.paused, false, '書き込みの途中で再開している');
    rows[0].memory.paused = false;
    await learner.runNow();
    assert.equal(learnerCalls().length, 2, '飛ばした bot の発言は翌晩にもう一度送る');
    assert.ok(statementsOf(learnerCalls()[1].prompt).some((item) => item.text.includes('BEAR-AGAIN')), '翌晩は飛ばした bot の発言を含む');
  });
  t.ok('書き込みを飛ばした bot が直後に再開しても、その位置は進めない', true);
}

/**
 * PR #480 の後の指摘 3: 分け直しだけが断られても「古い発言は整理されないことがあります」は出さない。
 * 整理（学び）でも断られたら、そこから数えて出す
 */
async function sortOnlyRefusalDoesNotWarnOldStatements(t) {
  const baseNow = Date.now();
  let offset = 0;
  await withLearner(orgAndPersonalRows(), {
    now: () => baseNow + offset,
    internalCall: refusingCall([], (billing) => billing?.tenantId === W_ORG,
      () => new PlusError({ status: 429, code: 'insufficient_balance' })),
  }, async ({ learner, channels, memory }) => {
    await memory.store.add({ layer: OWL, text: '組織の未振り分けの記憶', by: { kind: 'human' } });
    await learner.runNow();
    assert.equal((await learner.status()).billingSkipped?.org, 1, '分け直しの断りも「飛ばしています」には出す');
    offset = 15 * DAY;
    await learner.runNow();
    assert.equal((await learner.status()).billingSkipped?.nearLookback, false, '分け直しだけの断りでは古い発言の注意を出さない');

    await postBoth(channels, { personal: false });
    await learner.runNow();
    assert.equal((await learner.status()).billingSkipped?.nearLookback, false, '整理を飛ばし始めたばかりは出さない');
    offset = 28 * DAY;
    assert.equal((await learner.status()).billingSkipped?.nearLookback, true, '整理を飛ばし始めてから 14 日に迫ったら出す');
  });
  t.ok('古い発言の注意は、整理を飛ばしているときだけ出す', true);
}

/** 払い先ごとの呼び出し。断る払い先（isRefused）には refuse() が作る失敗を投げ、それ以外は fake に答えさせる */
function refusingCall(calls, isRefused, refuse) {
  return async (req) => {
    calls.push(req);
    if (isRefused(req.billing)) throw refuse();
    const out = await fake.internalTurn({ prompt: req.prompt, kind: req.kind });
    return { ...out, callId: `call-${calls.length}` };
  };
}

/**
 * 後でよい 1: 同じ組に、遅れた bot（止めていた）と先に進んだ bot がいる。
 * 遅れた bot の未読だけで 1 束が埋まっても、先の bot の位置を reached まで戻さない
 * （戻すと、先の bot 宛ての投稿を翌晩にもう一度送り、同じ払い先が 2 回払う）
 */
async function laggingBotDoesNotRewindAdvancedBot(t) {
  const rows = [
    { id: FOX, name: 'fox', plain: false, memory: memoryOf({ backend: 'claude' }) },
    { id: BEAR, name: 'bear', plain: false, memory: memoryOf({ backend: 'claude' }) },
  ];
  await withLearner(rows, { defaultBackend: 'claude', backends: multiBackends() }, async ({ calls, learner, channels }) => {
    const room = await channels.create({ name: 'lag-room', members: [FOX, BEAR] }, { kind: 'human' });
    await channels.post({ channelId: room.id, text: '覚えて: BEAR-POST0 は最初の投稿。', mentions: [BEAR] }, { kind: 'human' });
    await learner.runNow();

    // FOX を止め、その間に FOX 宛ての未読を 41 件と、先に進んでいる BEAR 宛ての投稿を 1 件置く
    rows[0].memory.paused = true;
    for (let i = 1; i <= 41; i++) {
      await channels.post({ channelId: room.id, text: `覚えて: FOX-POST${i} は箇条書きにしてください。`, mentions: [FOX] }, { kind: 'human' });
    }
    await channels.post({ channelId: room.id, text: '覚えて: BEAR-POST1 は結論を先に。', mentions: [BEAR] }, { kind: 'human' });
    await learner.runNow();   // BEAR だけが全部読み進む

    rows[0].memory.paused = false;
    await learner.runNow();   // FOX は 40 件で 1 束が埋まる（BEAR の位置より手前）
    await learner.runNow();   // 翌晩

    const bearSent = learnerItems(calls).filter((item) => item.text.includes('BEAR-POST1'));
    assert.equal(bearSent.length, 1, '先の bot 宛ての投稿は 1 回だけ送る（位置を戻すと 2 回になる）');
    const foxSent = learnerItems(calls).filter((item) => /FOX-POST\d+ は/.test(item.text));
    assert.equal(foxSent.length, 41, '遅れた bot の発言は 41 件とも 1 回ずつ送る');
  });
  t.ok('遅れた bot の束が埋まっても、先に進んだ bot の位置を戻さず同じ投稿を送り直さない', true);
}

/**
 * 後でよい 2（呼ぶ前）: 束の memory.list の後、ask の直前に OFF にされた。
 * 位置を進めず、翌晩に同じ束を扱う
 */
async function stoppedBeforeCallKeepsCursor(t) {
  const rows = [{ id: FOX, name: 'fox', plain: false, memory: memoryOf({ backend: 'claude' }) }];
  await withLearner(rows, { defaultBackend: 'claude', backends: multiBackends() }, async ({ dir, calls, learner, memory, side }) => {
    const learnerCalls = () => calls.filter((call) => call.kind === 'learner');
    await createBotDm(dir, side, FOX, ['覚えて: STOP-BEFORE は一度だけ。']);
    const originalList = memory.list.bind(memory);
    let armed = true;
    memory.list = async (...args) => {
      const result = await originalList(...args);
      if (armed) { armed = false; rows[0].memory.paused = true; }
      return result;
    };

    await learner.runNow();
    assert.equal(learnerCalls().length, 0, '呼ぶ前に止まったら AI を呼ばない');

    rows[0].memory.paused = false;
    await learner.runNow();
    assert.equal(learnerCalls().length, 1, '翌晩に同じ束を扱う');
    assert.ok(statementsOf(learnerCalls()[0].prompt).some((item) => item.text.includes('STOP-BEFORE')));
  });
  t.ok('呼ぶ前に止まった束は位置を進めず、翌晩に扱う', true);
}

/**
 * 後でよい 2（呼んだ後）: 1 回払った後・書く前に OFF にされた。
 * OFF の後は書かないので、位置も進めず翌晩に払い直す（払った結果は捨てる）
 */
async function stoppedAfterCallKeepsCursor(t) {
  const rows = [{ id: FOX, name: 'fox', plain: false, memory: memoryOf({ backend: 'claude' }) }];
  const calls = [];
  let pauseOnCall = true;
  await withLearner(rows, {
    defaultBackend: 'claude',
    backends: multiBackends(),
    internalCall: async (req) => {
      calls.push(req);
      if (req.kind === 'learner' && pauseOnCall) { pauseOnCall = false; rows[0].memory.paused = true; }
      const out = await fake.internalTurn({ prompt: req.prompt, kind: req.kind });
      return { ...out, callId: `call-${calls.length}` };
    },
  }, async ({ dir, learner, side }) => {
    const learnerCalls = () => calls.filter((call) => call.kind === 'learner');
    await createBotDm(dir, side, FOX, ['覚えて: STOP-AFTER は一度だけ。']);
    await learner.runNow();
    assert.equal(learnerCalls().length, 1, '1 晩目は 1 回払う');

    rows[0].memory.paused = false;
    await learner.runNow();
    assert.equal(learnerCalls().length, 2, '翌晩に同じ束をもう一度払う');
    assert.ok(statementsOf(learnerCalls()[1].prompt).some((item) => item.text.includes('STOP-AFTER')));
  });
  t.ok('呼んだ後に止まった束は位置を進めず、翌晩に払い直して扱う', true);
}

/**
 * PR #500 のレビュー 1（AI の呼び出し中）: 同じ since の bot が 2 つ。片方を呼び出し中に止めても世代は変わらない。
 * 止めた bot の層へは書かず、束の位置も進めない（翌晩に止めた bot の発言をもう一度だけ送る）
 */
async function pausedSameSinceBotDuringCallKeepsCursor(t) {
  const rows = [
    { id: FOX, name: 'fox', plain: false, memory: memoryOf({ backend: 'claude' }) },
    { id: BEAR, name: 'bear', plain: false, memory: memoryOf({ backend: 'claude' }) },
  ];
  const calls = [];
  let pauseOnCall = true;
  await withLearner(rows, {
    defaultBackend: 'claude',
    backends: multiBackends(),
    internalCall: async (req) => {
      calls.push(req);
      if (req.kind === 'learner' && pauseOnCall) { pauseOnCall = false; rows[1].memory.paused = true; }
      const out = await fake.internalTurn({ prompt: req.prompt, kind: req.kind });
      return { ...out, callId: `call-${calls.length}` };
    },
  }, async ({ dir, learner, side, memory }) => {
    const learnerCalls = () => calls.filter((call) => call.kind === 'learner');
    await createBotDm(dir, side, FOX, ['覚えて: FOX-CALL は短く書いてください。']);
    await pause(20);
    await createBotDm(dir, side, BEAR, ['覚えて: BEAR-CALL は丁寧に書いてください。']);

    await learner.runNow();
    assert.equal(learnerCalls().length, 1, '1 晩目は 1 回呼ぶ');
    assert.ok((await memory.list({ layer: FOX })).some((entry) => entry.text.includes('FOX-CALL')), '動いている bot の層には書く');
    assert.ok(!(await memory.list({ layer: BEAR })).some((entry) => entry.text.includes('BEAR-CALL')), '止めた bot の層には書かない');

    rows[1].memory.paused = false;
    await learner.runNow();
    assert.equal(learnerCalls().length, 2, '止めた bot の発言は翌晩にもう一度送る（束の位置を進めない）');
    assert.ok(statementsOf(learnerCalls()[1].prompt).some((item) => item.text.includes('BEAR-CALL')), '翌晩は止めた bot の発言を含む');
    assert.ok(!statementsOf(learnerCalls()[1].prompt).some((item) => item.text.includes('FOX-CALL')), '翌晩は動いていた bot の発言を送り直さない');
  });
  t.ok('同じ since の bot を呼び出し中に止めると、その層へ書かず束の位置も進めない', true);
}

async function pausedSameSinceBotDuringCallWritesLiveCandidates(t) {
  const rows = [
    { id: FOX, name: 'fox', plain: false, memory: memoryOf({ backend: 'claude' }) },
    { id: BEAR, name: 'bear', plain: false, memory: memoryOf({ backend: 'claude' }) },
  ];
  const calls = [];
  let pauseOnCall = true;
  await withLearner(rows, {
    defaultBackend: 'claude', backends: multiBackends(),
    internalCall: async (req) => {
      calls.push(req);
      if (req.kind === 'learner' && pauseOnCall) { pauseOnCall = false; rows[1].memory.paused = true; }
      const out = await fake.internalTurn({ prompt: req.prompt, kind: req.kind });
      if (req.kind !== 'learner') return { ...out, callId: 'call-' + calls.length };
      const body = JSON.parse(out.text);
      body.memories = [
        { action: 'add', layer: BEAR, text: 'BEAR-STOPPED は書かない。', sourceIndexes: [1] },
        { action: 'add', layer: FOX, text: 'FOX-AFTER-STOP は書く。', sourceIndexes: [0] },
      ];
      return { text: JSON.stringify(body), callId: 'call-' + calls.length };
    },
  }, async ({ dir, learner, side, memory }) => {
    await createBotDm(dir, side, FOX, ['覚えて: FOX-CANDIDATE は短く。']);
    await pause(20);
    await createBotDm(dir, side, BEAR, ['覚えて: BEAR-CANDIDATE は丁寧に。']);
    await learner.runNow();
    assert.ok(!(await memory.list({ layer: BEAR })).some((entry) => entry.text.includes('BEAR-STOPPED')), '止めた bot の候補は書かない');
    assert.ok((await memory.list({ layer: FOX })).some((entry) => entry.text.includes('FOX-AFTER-STOP')), '後ろの動いている bot の候補まで書く');
  });
  t.ok('候補の途中で片方の bot を止めても、動いている bot の候補は最後まで書く', true);
}

/**
 * PR #500 のレビュー 1（書き込み中）: 同じ since の 2 つの bot。片方の層へ書いた直後に片方を止めると、
 * 止めた bot の残りへは書かず、束の位置も進めない
 */
async function pausedSameSinceBotDuringWriteKeepsCursor(t) {
  const rows = [
    { id: FOX, name: 'fox', plain: false, memory: memoryOf({ backend: 'claude' }) },
    { id: BEAR, name: 'bear', plain: false, memory: memoryOf({ backend: 'claude' }) },
  ];
  await withLearner(rows, { defaultBackend: 'claude', backends: multiBackends() }, async ({ dir, calls, learner, side, memory }) => {
    const learnerCalls = () => calls.filter((call) => call.kind === 'learner');
    await createBotDm(dir, side, FOX, ['覚えて: FOX-WRITE は短く書いてください。']);
    await pause(20);
    await createBotDm(dir, side, BEAR, ['覚えて: BEAR-WRITE は丁寧に書いてください。']);
    const originalWrite = memory.write.bind(memory);
    let armed = true;
    memory.write = async (...args) => {
      const result = await originalWrite(...args);
      if (armed && args[0]?.layer === FOX) { armed = false; rows[1].memory.paused = true; }
      return result;
    };

    await learner.runNow();
    assert.equal(learnerCalls().length, 1, '1 晩目は 1 回呼ぶ');
    assert.ok((await memory.list({ layer: FOX })).some((entry) => entry.text.includes('FOX-WRITE')), '先の bot の層には書く');
    assert.ok(!(await memory.list({ layer: BEAR })).some((entry) => entry.text.includes('BEAR-WRITE')), '止めた bot の層には書かない');

    rows[1].memory.paused = false;
    await learner.runNow();
    assert.equal(learnerCalls().length, 2, '翌晩にもう一度送る（束の位置を進めない）');
  });
  t.ok('同じ since の bot を書き込み中に止めても、その層へ書き続けず束の位置も進めない', true);
}

/**
 * PR #500 のレビュー 2（気がかりの途中）: 1 つ目の気がかりを適用した後に止めると、
 * 残りを取りこぼさず、束の位置を進めない
 */
async function stoppedDuringConcernKeepsCursor(t) {
  const rows = [{ id: FOX, name: 'fox', plain: false, memory: memoryOf({ backend: 'claude' }) }];
  const applied = [];
  const brain = {
    loops: (botId) => botId === FOX ? [
      { id: 'c1', text: '気がかり 1', taint: null },
      { id: 'c2', text: '気がかり 2', taint: null },
    ] : [],
    applyLoops: (botId, ops) => {
      applied.push(...ops.map((op) => op.id));
      if (applied.length === 1) rows[0].memory.paused = true;
      return { applied: ops };
    },
  };
  const calls = [];
  await withLearner(rows, {
    defaultBackend: 'claude', backends: multiBackends(), brain,
    internalCall: async (req) => {
      calls.push(req);
      const out = await fake.internalTurn({ prompt: req.prompt, kind: req.kind });
      if (req.kind !== 'learner') return { ...out, callId: `call-${calls.length}` };
      const body = JSON.parse(out.text);
      body.concerns = [
        { botId: FOX, id: 'c1', status: 'resolved', sourceIndexes: [0] },
        { botId: FOX, id: 'c2', status: 'resolved', sourceIndexes: [0] },
      ];
      return { text: JSON.stringify(body), callId: `call-${calls.length}` };
    },
  }, async ({ dir, learner, side }) => {
    await createBotDm(dir, side, FOX, ['覚えて: CONCERN は一度だけ。']);
    await learner.runNow();
    assert.deepEqual(applied, ['c1'], '1 晩目は 1 つ目の気がかりまで');

    rows[0].memory.paused = false;
    await learner.runNow();
    assert.deepEqual(applied, ['c1', 'c1', 'c2'], '翌晩に残りの気がかりを適用する');
  });
  t.ok('気がかりの途中で止まった束は位置を進めず、翌晩に残りを適用する', true);
}

async function pausedSameSinceBotDuringCallSkipsOnlyItsConcern(t) {
  const rows = [
    { id: FOX, name: 'fox', plain: false, memory: memoryOf({ backend: 'claude' }) },
    { id: BEAR, name: 'bear', plain: false, memory: memoryOf({ backend: 'claude' }) },
  ];
  const applied = [];
  const brain = {
    loops: (botId) => botId === FOX ? [{ id: 'cf', text: 'FOX の気がかり', taint: null }]
      : botId === BEAR ? [{ id: 'cb', text: 'BEAR の気がかり', taint: null }] : [],
    applyLoops: (botId, ops) => { applied.push(...ops.map((op) => op.id)); return { applied: ops }; },
  };
  const calls = [];
  let pauseOnCall = true;
  await withLearner(rows, {
    defaultBackend: 'claude', backends: multiBackends(), brain,
    internalCall: async (req) => {
      calls.push(req);
      if (req.kind === 'learner' && pauseOnCall) { pauseOnCall = false; rows[1].memory.paused = true; }
      const out = await fake.internalTurn({ prompt: req.prompt, kind: req.kind });
      if (req.kind !== 'learner') return { ...out, callId: 'call-' + calls.length };
      const body = JSON.parse(out.text);
      body.memories = [];
      body.concerns = [
        { botId: FOX, id: 'cf', status: 'resolved', sourceIndexes: [0] },
        { botId: BEAR, id: 'cb', status: 'resolved', sourceIndexes: [1] },
      ];
      return { text: JSON.stringify(body), callId: 'call-' + calls.length };
    },
  }, async ({ dir, learner, side }) => {
    await createBotDm(dir, side, FOX, ['覚えて: FOX-CONCERN は一度。']);
    await pause(20);
    await createBotDm(dir, side, BEAR, ['覚えて: BEAR-CONCERN は一度。']);
    await learner.runNow();
    assert.deepEqual(applied, ['cf'], '動いている bot の concern だけ適用する');
  });
  t.ok('同じ since の片方の bot を止めると、その bot の concern は適用しない', true);
}

/**
 * PR #500 のレビュー 2（段の付け直しの途中）: 1 件目の段を付けた後に止めると、
 * 残りを取りこぼさず、束の位置を進めない
 */
async function stoppedDuringTierKeepsCursor(t) {
  const rows = [{ id: FOX, name: 'fox', plain: false, memory: memoryOf({ backend: 'claude' }) }];
  const calls = [];
  let firstId = '';
  let secondId = '';
  await withLearner(rows, {
    defaultBackend: 'claude', backends: multiBackends(),
    internalCall: async (req) => {
      calls.push(req);
      const out = await fake.internalTurn({ prompt: req.prompt, kind: req.kind });
      if (req.kind !== 'learner') return { ...out, callId: `call-${calls.length}` };
      const body = JSON.parse(out.text);
      body.tiers = [
        { id: firstId, tier: 'archive', reason: '古い' },
        { id: secondId, tier: 'archive', reason: '古い' },
      ];
      return { text: JSON.stringify(body), callId: `call-${calls.length}` };
    },
  }, async ({ dir, learner, side, memory }) => {
    await createBotDm(dir, side, FOX, ['覚えて: TIER は一度だけ。']);
    firstId = (await memory.store.add({ layer: FOX, text: '段の無い AI の記憶 1', by: { kind: 'bot', botId: 'b_learner' } })).entry.id;
    secondId = (await memory.store.add({ layer: FOX, text: '段の無い AI の記憶 2', by: { kind: 'bot', botId: 'b_learner' } })).entry.id;
    const originalPlace = memory.place.bind(memory);
    let armed = true;
    memory.place = async (...args) => {
      const result = await originalPlace(...args);
      if (armed) { armed = false; rows[0].memory.paused = true; }
      return result;
    };

    await learner.runNow();
    const firstNight = await memory.list({ layer: FOX });
    assert.equal(firstNight.find((entry) => entry.id === firstId)?.tier, 'archive', '1 件目は付け直す');
    assert.equal(firstNight.find((entry) => entry.id === secondId)?.tier, undefined, '止めた後の 2 件目は付け直さない');

    rows[0].memory.paused = false;
    await learner.runNow();
    const secondNight = await memory.list({ layer: FOX });
    assert.equal(secondNight.find((entry) => entry.id === secondId)?.tier, 'archive', '翌晩に残りを付け直す');
  });
  t.ok('段の付け直しの途中で止まった束は位置を進めず、翌晩に残りを付ける', true);
}

async function pausedSameSinceBotDuringCallSkipsOnlyItsTier(t) {
  const rows = [
    { id: FOX, name: 'fox', plain: false, memory: memoryOf({ backend: 'claude' }) },
    { id: BEAR, name: 'bear', plain: false, memory: memoryOf({ backend: 'claude' }) },
  ];
  const calls = [];
  let pauseOnCall = true;
  let foxId = '';
  let bearId = '';
  await withLearner(rows, {
    defaultBackend: 'claude', backends: multiBackends(),
    internalCall: async (req) => {
      calls.push(req);
      if (req.kind === 'learner' && pauseOnCall) { pauseOnCall = false; rows[1].memory.paused = true; }
      const out = await fake.internalTurn({ prompt: req.prompt, kind: req.kind });
      if (req.kind !== 'learner') return { ...out, callId: 'call-' + calls.length };
      const body = JSON.parse(out.text);
      body.memories = [];
      body.tiers = [
        { id: bearId, tier: 'archive', reason: '古い' },
        { id: foxId, tier: 'archive', reason: '古い' },
      ];
      return { text: JSON.stringify(body), callId: 'call-' + calls.length };
    },
  }, async ({ dir, learner, side, memory }) => {
    await createBotDm(dir, side, FOX, ['覚えて: FOX-TIER は一度。']);
    await pause(20);
    await createBotDm(dir, side, BEAR, ['覚えて: BEAR-TIER は一度。']);
    foxId = (await memory.store.add({ layer: FOX, text: 'FOX の段なし記憶', by: { kind: 'bot', botId: 'b_learner' } })).entry.id;
    bearId = (await memory.store.add({ layer: BEAR, text: 'BEAR の段なし記憶', by: { kind: 'bot', botId: 'b_learner' } })).entry.id;
    await learner.runNow();
    const fox = (await memory.list({ layer: FOX })).find((entry) => entry.id === foxId);
    const bear = (await memory.list({ layer: BEAR })).find((entry) => entry.id === bearId);
    assert.equal(fox?.tier, 'archive', '動いている bot の段は付け直す');
    assert.equal(bear?.tier, undefined, '止めた bot の段は付け直さない');
  });
  t.ok('同じ since の片方の bot を止めると、その bot の段は付け直さない', true);
}

/**
 * PR #500 のレビュー 3: 旧経路（learnBots の無い readPrefs）でも、途中で止まったらカーソルを進めない
 */
async function legacyPathStopKeepsCursor(t) {
  const rows = [{ id: FOX, name: 'fox', plain: false, memory: memoryOf({ backend: 'claude' }) }];
  const prefs = { backend: 'fake', memoryAutoLearn: true, memoryEpisodeSummary: true, memoryLearnFrom: 1000 };
  const calls = [];
  await withLearner(rows, {
    readPrefs: async () => ({ ...prefs }),
    internalCall: async (req) => {
      calls.push(req);
      if (req.kind === 'learner') prefs.memoryAutoLearn = false;
      const out = await fake.internalTurn({ prompt: req.prompt, kind: req.kind });
      return { ...out, callId: `call-${calls.length}` };
    },
  }, async ({ dir, learner, side, memory }) => {
    const learnerCalls = () => calls.filter((call) => call.kind === 'learner');
    await createBotDm(dir, side, FOX, ['覚えて: LEGACY-STOP は一度だけ。']);

    await learner.runNow();
    assert.equal(learnerCalls().length, 1, '1 晩目は 1 回呼ぶ');
    assert.ok(!(await memory.list({ layer: FOX })).some((entry) => entry.text.includes('LEGACY-STOP')), 'OFF の後は書かない');

    prefs.memoryAutoLearn = true;
    await learner.runNow();
    assert.equal(learnerCalls().length, 2, '翌晩に同じ発言をもう一度送る（カーソルを進めない）');
  });
  t.ok('旧経路でも途中で止まった束はカーソルを進めず、翌晩に扱う', true);
}