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
import { createMemoryService } from '../../core/memory/service.mjs';
import { createMemoryLearner } from '../../core/memory/learn.mjs';
import { PlusError } from '../../core/plus/client.mjs';
import { PlusModelError } from '../../core/plus/model-connection.mjs';
import { clock } from '../../core/routines/clock.mjs';
import { startPleiadAgentFixture } from '../lib/pleiad-agent-fixture.mjs';

export const name = 'memory-learn-billing';
export const title = '記憶の整理の払い先: 整理する bot のワークスペース。混在は分け、個人は tenantId null のまま';

const OWL = 'b_owl12345';
const FOX = 'b_fox12345';
const BEAR = 'b_bear1234';
const BAT = 'b_bat12345';
const W_ORG = '33333333-3333-4333-8333-333333333333';
const memoryOf = (extra = {}) => ({ autoLearn: true, paused: false, at: '02:00', backend: '', since: 1000, ...extra });
const statementsOf = (prompt) => JSON.parse(prompt.split('\n').find((line) => line.startsWith('Human statements: ')).slice('Human statements: '.length));
const sortItemsOf = (prompt) => JSON.parse(prompt.split('\n').find((line) => line.startsWith('Memories: ')).slice('Memories: '.length));

export default async function (t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-learn-billing-'));
  const keepAlive = setInterval(() => {}, 1000);
  try {
    const rows = [
      { id: OWL, name: 'owl', plain: false, workspaceId: W_ORG, memory: memoryOf() },
      { id: FOX, name: 'fox', plain: false, memory: memoryOf() },
    ];
    const bots = { get: async ({ botId }) => rows.find((b) => b.id === botId) ?? null, list: async () => rows.map((b) => structuredClone(b)) };
    const channels = createChannelService({ dir: path.join(dir, 'channels') });
    await channels.start();
    const memory = createMemoryService({ dataDir: dir, channels });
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
    // 夜の整理が write した記憶には既定の段が付くので、段なしの行は正本へ直接足す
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
    clearInterval(keepAlive);
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  }

  await payerLocks(t);
  await twoPersonalBots(t);
  await pausedBotLeftOut(t);
  await billingGroupFailure(t);
  await orgCreditExhaustionDoesNotStarvePersonal(t);
  await sameChannelDoubleBilling(t);
  await pleiadAgentManagedFailures(t);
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
    assert.equal(learner.state().status.billingSkipped, 1, '飛ばした払い先の数だけを状態に残す');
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
    const channels = createChannelService({ dir: path.join(dir, 'channels') });
    await channels.start();
    const memory = createMemoryService({ dataDir: dir, channels });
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

async function learnerOf(dir, rows, { brain = null, internalCall = null } = {}) {
  const bots = {
    get: async ({ botId }) => rows.find((b) => b.id === botId) ?? null,
    list: async () => rows.map((b) => structuredClone(b)),
  };
  const channels = createChannelService({ dir: path.join(dir, 'channels') });
  await channels.start();
  const memory = createMemoryService({ dataDir: dir, channels });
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
    dataDir: dir, channels, bots, memory, brain, host, clock,
    readMessages: async (id) => fake.getMessages(id),
    listSessions: async () => [...side].map(([id, meta]) => ({ id, ...meta })),
  });
  return { calls, learner, channels, memory, side, host, bots };
}
