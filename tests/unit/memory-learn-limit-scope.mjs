import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { backend as fake } from '../../core/backends/fake.mjs';
import { createChannelService } from '../../core/channels/service.mjs';
import { memoryPlaces as channelPlaces } from '../lib/places.mjs';
import { createMemoryService } from '../../core/memory/service.mjs';
import { createMemoryLearner } from '../../core/memory/learn.mjs';
import { createSlotLimits } from '../../core/slot-limits.mjs';
import { memoryPlaces } from '../lib/memory-places.mjs';

export const name = 'memory-learn-limit-scope';
export const title = '夜の整理・要約・振り分けの上限待ちを組ごとに扱う';

const FOX = 'b_fox12345';
const BEAR = 'b_bear1234';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const LIMITED = 'learner turn: limited';
const memoryOf = (extra = {}) => ({ autoLearn: true, paused: false, at: '02:00', backend: '', since: 1000, ...extra });
/** 個人の bot を、それぞれ決まった接続先（memory.backend）で整理する。接続先の違いが組（払い先×接続先）の違いになる */
async function withEnv(rows, body, { slots = false, defaultBackend = 'claude' } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-learn-limit-scope-'));
  const keepAlive = setInterval(() => {}, 1000);
  const env = { dir, at: new Date().setHours(3, 0, 0, 0), behave: { claude: 'ok', codex: 'ok' }, resetAt: {}, calls: [], bump: 0 };
  const side = new Map();
  const chats = new Map();
  const learners = [];
  let channels = null;
  let memory = null;
  try {
    const bots = { get: async ({ botId }) => rows.find((b) => b.id === botId) ?? null, list: async () => rows.map((b) => structuredClone(b)) };
    channels = createChannelService({ places: channelPlaces(), dir: path.join(dir, 'channels') });
    await channels.start();
    memory = createMemoryService({ dataDir: dir, places: await memoryPlaces(rows.map((bot) => bot.id)), channels });
    await memory.start();
    const backendList = ['claude', 'codex'].map((id) => ({ ...fake, id }));
    const host = {
      store: {
        getAll: async () => Object.fromEntries(side), get: async (id) => side.get(id) ?? {},
        getPrefs: async () => ({ backend: defaultBackend, memoryEpisodeSummary: true }),
        setMeta: async () => {}, setMode: async () => {}, setModel: async () => {}, setSessionData: async () => {},
      },
      getBackend: (id) => backendList.find((b) => b.id === id) ?? null, listBackends: () => backendList,
      resolveModel: async () => '', resolveEffort: async () => '',
      internalCall: async (req) => {
        env.calls.push({ backend: req.backend.id, kind: req.kind });
        if (req.kind === 'sort') env.onSort?.(req.backend.id);
        const how = env.behave[req.backend.id];
        if (how === 'limit') throw Object.assign(new Error('limit'), { backendLimit: { resetsAt: env.resetAt[req.backend.id], window: null } });
        const out = await fake.internalTurn({ prompt: req.prompt, kind: req.kind });
        return { ...out, callId: `call-${env.calls.length}` };
      },
    };
    // 候補を自動で切り替える bot の枠（host.botSlots。本物の createSlotLimits）。候補は codex → claude の順
    if (slots) {
      const limits = createSlotLimits({ now: () => env.at });
      const candidates = ['codex', 'claude'].map((id) => ({ candidate: id, backend: id, model: '', account: '', endpoint: '' }));
      const heldOf = (slot) => limits.get(slot.backend, slot.model || null, slot.account);
      host.botSlots = {
        next: async (bot, { rejected = {} } = {}) => {
          if (env.heldBot === bot.id) return { target: null, until: env.at + HOUR };
          const target = candidates.find((c) => !rejected[c.candidate] && !heldOf(c));
          if (target) return { target };
          const untils = candidates.map((c) => heldOf(c)?.until).filter(Number.isFinite);
          return { target: null, until: untils.length ? Math.min(...untils) : null };
        },
        held: (slot) => { const held = heldOf(slot); return held ? { until: held.until } : null; },
        limited: ({ resetsAt, window, ...slot }) => limits.record({ ...slot, resetsAt, window })?.until ?? null,
        passed: (slot) => limits.clear(slot.backend, slot.model || null, slot.account),
      };
    }
    const clock = { now: () => env.at, setTimer: (fn) => fn, clearTimer: () => {} };
    env.makeLearner = () => {
      const learner = createMemoryLearner({ dataDir: dir, channels, bots, memory, host, clock, now: () => env.at,
        readMessages: async (id) => fake.getMessages(id), listSessions: async () => [...side].map(([id, meta]) => ({ id, ...meta })) });
      learners.push(learner);
      return learner;
    };
    env.say = async (botId, text) => {
      let chat = chats.get(botId);
      const prompts = chat ? [text] : ['はじめまして。', text];
      chat ??= `fake-${crypto.randomUUID()}`;
      chats.set(botId, chat);
      for (const prompt of prompts) {
        await fake.runTurn({ sessionId: chat, prompt, cwd: dir, mode: 'default', model: '',
          emit: () => {}, onPromptDelivered: () => {}, askPermission: async () => ({ allow: true }) });
      }
      side.set(chat, { backend: 'fake', lastModified: env.at + ++env.bump, bot: { botId, kind: 'dm' } });
    };
    env.learnerCalls = (id) => env.calls.filter((c) => c.kind === 'learner' && c.backend === id).length;
    env.channels = channels;
    env.memory = memory;
    await body(env);
  } finally {
    clearInterval(keepAlive);
    for (const learner of learners) learner.close();
    memory?.stop();
    await channels?.close().catch(() => {});
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  }
}

const twoBots = () => [
  { id: FOX, name: 'fox', plain: false, memory: memoryOf({ backend: 'codex' }) },
  { id: BEAR, name: 'bear', plain: false, memory: memoryOf({ backend: 'claude' }) },
];
const oneBot = () => [{ id: FOX, name: 'fox', plain: false, memory: memoryOf({ backend: 'codex' }) }];

export default async function (t) {
  // 同じログを読む 3 体のうち、候補がすべて上限の bot だけ未読を残す
  const members = [FOX, BEAR, 'b_owl12345'];
  await withEnv(members.map(id => ({ id, name: id, plain: false, memory: memoryOf() })), async (env) => {
    const learner = env.makeLearner();
    const human = { kind: 'human' };
    const channel = await env.channels.create({ name: 'shared', members }, human);
    await env.channels.post({ channelId: channel.id, text: '宛先なしの投稿' }, human);
    await env.channels.post({ channelId: channel.id, text: '覚えて: 返事は短く。', mentions: members }, human);
    const tail = await env.channels.post({ channelId: channel.id, text: '最後の宛先なしの投稿' }, human);
    const file = path.join(env.channels.dir, channel.id + '.jsonl');
    const size = (await fs.stat(file)).size;
    env.heldBot = FOX;
    let reads = 0;
    const open = fs.open;
    fs.open = async (name, ...args) => {
      if (name === file && args[0] === 'r') reads++;
      return open(name, ...args);
    };
    try { await learner.runNow(); } finally { fs.open = open; }
    t.ok('自動切り替えの 3 体で投稿ログを 1 回だけ読む', reads === 1, String(reads));
    const offsets = () => members.map(id => learner.state().botCursors[id]?.postOffsets[channel.id] ?? 0);
    t.ok('上限の bot の位置は進まず、ほかの 2 体は最後まで読む',
      offsets().join() === [0, size, size].join() && env.learnerCalls('codex') === 2, JSON.stringify(offsets()));
    t.ok('宛先のない末尾の投稿まで既読にする', members.slice(1).every(id => learner.state().botCursors[id].posts[channel.id] === tail.id));
    env.heldBot = null;
    env.at += HOUR;
    await learner.runIfDue();
    t.ok('解除後は未読の 1 体だけ処理する', offsets().every(offset => offset === size) && env.learnerCalls('codex') === 3);
  }, { slots: true });

  await withEnv(twoBots(), async (env) => {
    const learner = env.makeLearner();
    for (const layer of [FOX, BEAR]) await env.memory.store.add({ layer, text: layer + ' の古い記憶', by: { kind: 'human' } });
    env.resetAt.codex = env.at + HOUR;
    env.behave.codex = 'limit';
    await learner.summarizeEpisode({ botId: FOX, channelId: 'c', threadId: 'th',
      posts: [{ id: 'p', author: { kind: 'human' }, text: '話します', at: env.at }] })
      .catch(e => { if (e.message !== LIMITED) throw e; });
    env.onSort = backend => {
      if (backend === 'claude') {
        env.at = env.resetAt.codex + 1;
        env.behave.codex = 'ok';
      }
    };
    await learner.runNow();
    const sorted = env.calls.filter(c => c.kind === 'sort').map(c => c.backend);
    t.ok('ほかの組の振り分け中に待ちが解けたら同じ晩に振り分ける', sorted.join() === 'claude,codex', sorted.join());
  });

  // 要約の待ちが先に解ける。夜の整理で後から当たった上限で再試行を遅らせない
  await withEnv(twoBots(), async (env) => {
    const learner = env.makeLearner();
    await env.say(FOX, '覚えて: 結論を先に書いてください。');
    await env.say(BEAR, '覚えて: 箇条書きで書いてください。');
    env.resetAt.codex = env.at + DAY;
    env.resetAt.claude = env.at + 5 * DAY;
    env.behave.codex = env.behave.claude = 'limit';
    const episode = () => learner.summarizeEpisode({ botId: FOX, channelId: 'c', threadId: 'th',
      posts: [{ id: 'p-1', author: { kind: 'human' }, text: '話します', at: env.at }], previous: '' });
    t.ok('要約の上限はその組だけを待たせる', await episode().catch(e => e.message) === LIMITED && !(await learner.status()).failure);
    t.ok('同じ組の要約は呼び直さない', await episode().catch(e => e.message) === null);
    await learner.runIfDue().catch(e => { if (e.message !== LIMITED) throw e; });
    const status = await learner.status();
    t.ok('全組が待つ場合は要約を含めて一番早い解除時刻を使う',
      status.limitWait?.count === 2 && status.failure?.retryAt === env.resetAt.codex && env.learnerCalls('codex') === 0 && env.learnerCalls('claude') === 1);
    env.at = env.resetAt.codex;
    env.behave.codex = 'ok';
    await learner.runIfDue().catch(e => { if (e.message !== LIMITED) throw e; });
    t.ok('翌日は要約で待っていた組だけが走る', env.learnerCalls('codex') === 1 && env.learnerCalls('claude') === 1);
  });

  // 全部の組が上限だった回の後に、接続先を替えたら、失敗の再試行の時刻を待たずに新しい組が走る
  {
    const rows = oneBot();
    await withEnv(rows, async (env) => {
      const learner = env.makeLearner();
      await env.say(FOX, '覚えて: FOX には結論を最初に書いてください。');
      const start = env.at;
      env.resetAt.codex = start + 5 * DAY;
      env.behave.codex = 'limit';
      const run = await learner.runNow().catch((e) => ({ error: e.message }));
      let status = await learner.status();
      t.ok('全部の組が上限の回は、失敗（retryAt は解除の時刻）に加えて、組ごとの待ちも残す',
        run.error === LIMITED && status.failure?.retryAt === start + 5 * DAY && status.limitWait?.count === 1 && status.limitWait.retryAt === start + 5 * DAY,
        JSON.stringify({ run, status }));
      env.at = start + HOUR;
      t.ok('設定が同じなら、解除の前は呼ばない', (await learner.runIfDue()).skipped === 'notDue' && env.learnerCalls('codex') === 1);
      rows[0].memory = memoryOf({ backend: 'claude' });   // 人が使える接続先へ替える
      const after = await learner.runIfDue();
      status = await learner.status();
      t.ok('接続先を替えたら、解除の時刻を待たずに新しい組が走り、上限だった接続先は呼び直さない',
        !after.skipped && after.read >= 1 && env.learnerCalls('claude') === 1 && env.learnerCalls('codex') === 1 && !status.failure && !status.limitWait,
        JSON.stringify({ after, status, calls: env.calls }));
    });
  }

  // 接続先を固定した bot の上限は、同じ接続先を既定にして候補を自動で切り替える bot を止めない（夜の整理も要約も）
  await withEnv([
    { id: FOX, name: 'fox', plain: false, memory: memoryOf({ backend: 'codex' }) },
    { id: BEAR, name: 'bear', plain: false, memory: memoryOf() },
  ], async (env) => {
    const learner = env.makeLearner();
    await env.say(FOX, '覚えて: FOX には結論を最初に書いてください。');
    await env.say(BEAR, '覚えて: BEAR には箇条書きで書いてください。');
    const start = env.at;
    env.resetAt.codex = start + 5 * DAY;
    env.behave.codex = 'limit';
    await env.memory.store.add({ layer: FOX, text: '固定した組の古い記憶', by: { kind: 'human' } });
    const night1 = await learner.runNow().catch((e) => ({ error: e.message }));
    const status = await learner.status();
    t.ok('固定した bot の上限で、切り替える bot は止まらず、候補の次（claude）で走り切る',
      !night1.error && env.learnerCalls('claude') === 1 && (await env.memory.list({ layer: BEAR })).length >= 1,
      JSON.stringify({ night1, calls: env.calls }));
    t.ok('振り分けは上限で待つ固定の組を飛ばし、自動切り替えの組だけに送る',
      env.calls.filter(c => c.kind === 'sort').map(c => c.backend).join(',') === 'claude');
    t.ok('待ちを持つのは固定した組だけ（切り替える組の上限は slot が持つ）。全体の failure は無し',
      !status.failure && !status.halted && status.limitWait?.count === 1, JSON.stringify(status));

    env.at = start + DAY;
    await env.say(BEAR, '覚えて: BEAR にはコミットを日本語で書いてください。');
    const night2 = await learner.runIfDue();
    // codex の呼びは前の晩の 2 回（固定した bot の 1 回と、切り替える bot が最初に当たった 1 回）のまま増えない（上限の候補は slot が飛ばす）
    t.ok('次の晩も、固定した組は呼ばず、切り替える bot は上限の候補を飛ばして claude で走る',
      !night2.skipped && env.learnerCalls('codex') === 2 && env.learnerCalls('claude') === 2, JSON.stringify({ night2, calls: env.calls }));

    const post = (id) => ({ id, author: { kind: 'human' }, text: '話します', at: env.at });
    await learner.summarizeEpisode({ botId: BEAR, channelId: 'c', threadId: 'th1', posts: [post('p-1')], previous: '' }).catch(() => null);
    await learner.summarizeEpisode({ botId: FOX, channelId: 'c', threadId: 'th2', posts: [post('p-2')], previous: '' }).catch(() => null);
    const episodes = env.calls.filter((c) => c.kind === 'episode');
    t.ok('要約も、切り替える bot は呼び（claude）、待っている固定した bot は呼ばない',
      episodes.length === 1 && episodes[0].backend === 'claude', JSON.stringify(env.calls));
  }, { slots: true, defaultBackend: 'codex' });

  // 振り分けも、上限で待っている組を呼び直さない（連続失敗の打ち切りで、ほかの組の振り分けを止めない）
  await withEnv(twoBots(), async (env) => {
    const learner = env.makeLearner();
    const human = { kind: 'human' };
    for (let i = 0; i < 120; i++) await env.memory.store.add({ layer: FOX, text: `FOX の古い記憶 ${i}`, by: human });
    for (let i = 0; i < 3; i++) await env.memory.store.add({ layer: BEAR, text: `BEAR の古い記憶 ${i}`, by: human });
    const start = env.at;
    env.resetAt.codex = start + 5 * DAY;
    env.behave.codex = 'limit';
    const sortCalls = (id) => env.calls.filter((c) => c.kind === 'sort' && c.backend === id).length;
    await learner.runNow();
    const status = await learner.status();
    t.ok('上限の組へは、1 晩に 1 回だけ振り分けを送る（束ごとに呼び直さない）', sortCalls('codex') === 1, JSON.stringify(env.calls.filter((c) => c.kind === 'sort')));
    t.ok('上限の組があっても、ほかの組の振り分けは続く', sortCalls('claude') >= 1, JSON.stringify(env.calls.filter((c) => c.kind === 'sort')));
    t.ok('振り分けの上限は失敗に数えない', (await learner.sortStatus()).failures === 0);
    t.ok('振り分けで上限に当たった組も待ちに入る', status.limitWait?.count === 1 && status.limitWait.retryAt === start + 5 * DAY, JSON.stringify(status));
    env.at = start + DAY;
    await learner.runIfDue();
    t.ok('次の晩（解除の前）は、待っている組へ振り分けを送らない', sortCalls('codex') === 1, JSON.stringify(env.calls.filter((c) => c.kind === 'sort')));
  });
}
