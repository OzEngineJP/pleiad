// 夜の整理の使用量の上限は、上限に当たった組（払い先×接続先）だけを待たせる。止まりは上限と課金の失敗を取り違えない。
//   - 上限の待ちは組ごと（status.limitWaits）。1 つの接続先が何日も先まで上限でも、ほかの接続先の組は毎晩続ける
//   - 全部の組が上限のときだけ全体の失敗（failure.retryAt は一番早い解除の時刻）。「もう一度」は組の待ちも解く
//   - 今の版は、印の無い上限の生の文も LIMITED にそろえて記録する（上限で停止を作らない）。課金の失敗（insufficient_quota）は今までどおり停止
//   - 全部の組が上限の回でも、組ごとの待ちは残す。接続先を替えて新しい組が増えたら、解除の時刻を待たずに走る
//   - 待ちを持つのは接続先を固定した組だけ。候補を自動で切り替える bot の上限は slot が持つので、固定した bot の上限で止めない（要約も同じ）
//   - 記憶の振り分けは、待っている組へ呼び直さない（上限に当たった組は 1 晩 1 回で待ちに入り、失敗の連続にも数えない）
//   - runIfDue が解くのは前の版の上限の停止だけ（LIMITED と上限の生の文）。課金の停止・分類できない停止は解かない
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { backend as fake } from '../../core/backends/fake.mjs';
import { createChannelService } from '../../core/channels/service.mjs';
import { createMemoryService } from '../../core/memory/service.mjs';
import { createMemoryLearner } from '../../core/memory/learn.mjs';
import { createSlotLimits } from '../../core/slot-limits.mjs';
import { openData } from '../../core/data-schema.mjs';
import { memoryStateTable } from '../../core/db.mjs';

export const name = 'memory-learn-limit-scope';
export const title = '夜の整理の上限の待ちは上限に当たった組だけ・上限は停止にしない・課金の停止は解かない・前の版の上限の停止だけ解く';

const FOX = 'b_fox12345';
const BEAR = 'b_bear1234';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const LIMITED = 'learner turn: limited';
const CODEX_LIMIT_TEXT = 'You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro) or try again at 4:39 PM.';
const QUOTA_TEXT = 'You exceeded your current quota, please check your plan and billing details.';
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const memoryOf = (extra = {}) => ({ autoLearn: true, paused: false, at: '02:00', backend: '', since: 1000, ...extra });

async function until(fn, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await pause(10);
  }
  return false;
}

/** 個人の bot を、それぞれ決まった接続先（memory.backend）で整理する。接続先の違いが組（払い先×接続先）の違いになる */
async function withEnv(rows, body, { slots = false, defaultBackend = 'claude' } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-learn-limit-scope-'));
  const keepAlive = setInterval(() => {}, 1000);
  const env = { dir, at: new Date(2026, 11, 10, 3, 0).getTime(), behave: { claude: 'ok', codex: 'ok' }, resetAt: {}, calls: [], notices: [], bump: 0 };
  const side = new Map();
  const chats = new Map();
  const learners = [];
  let channels = null;
  let memory = null;
  try {
    const bots = { get: async ({ botId }) => rows.find((b) => b.id === botId) ?? null, list: async () => rows.map((b) => structuredClone(b)) };
    channels = createChannelService({ dir: path.join(dir, 'channels') });
    await channels.start();
    memory = createMemoryService({ dataDir: dir, channels });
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
        const how = env.behave[req.backend.id];
        if (how === 'limit') throw Object.assign(new Error(CODEX_LIMIT_TEXT), { backendLimit: { resetsAt: env.resetAt[req.backend.id], window: null } });
        if (how === 'raw') throw new Error(CODEX_LIMIT_TEXT);
        if (how === 'quota') throw Object.assign(new Error(QUOTA_TEXT), { code: 'insufficient_quota' });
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
        next: async (_bot, { rejected = {} } = {}) => {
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
      const learner = createMemoryLearner({ dataDir: dir, channels, bots, memory, host, clock, now: () => env.at, notify: (row) => env.notices.push(row),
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
      side.set(chat, { backend: 'fake', lastModified: Date.now() + ++env.bump, bot: { botId, kind: 'dm' } });
    };
    env.learnerCalls = (id) => env.calls.filter((c) => c.kind === 'learner' && c.backend === id).length;
    env.posted = () => env.notices.filter(Boolean);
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

/** 前の版が上限の生の文・LIMITED で立てた停止を、DB に直接書く（今の版は上限で停止を作らないので、実行では作れない） */
async function seedOldHalt(env, message) {
  const first = env.makeLearner();
  env.behave.codex = 'quota';
  await first.runNow().catch(() => {});
  const halt = first.state().status.halted;
  first.close();
  const handle = openData(env.dir);
  try {
    const table = memoryStateTable(handle.db);
    const status = table.loadAll().meta.status;
    table.save([['meta', 'status', { ...status, halted: { ...status.halted, message } }]]);
  } finally {
    handle.release();
  }
  env.behave.codex = 'ok';
  env.calls.length = 0;
  env.notices.length = 0;
  return halt;
}

export default async function (t) {
  // ---- 1. 1 つの接続先（codex）の上限が何日も先でも、ほかの接続先（claude）の組は毎晩続く
  await withEnv(twoBots(), async (env) => {
    const learner = env.makeLearner();
    await env.say(FOX, '覚えて: FOX には結論を最初に書いてください。');
    await env.say(BEAR, '覚えて: BEAR には箇条書きで書いてください。');
    const start = env.at;
    env.resetAt.codex = start + 5 * DAY;
    env.behave.codex = 'limit';
    const night1 = await learner.runNow().catch((e) => ({ error: e.message }));
    let status = await learner.status();
    t.ok('1: 一方の接続先が上限でも、その晩の整理は止まらず、もう一方の組は走る',
      !night1.error && env.learnerCalls('claude') === 1 && env.learnerCalls('codex') === 1 && (await env.memory.list({ layer: BEAR })).length >= 1,
      JSON.stringify({ night1, calls: env.calls }));
    t.ok('1: 上限の待ちは上限に当たった組だけに持つ（全体の failure・halted は無し。解除の時刻まで 1 組）',
      !status.failure && !status.halted && status.limitedWait?.count === 1 && status.limitedWait.until === start + 5 * DAY && env.posted().length === 0,
      JSON.stringify(status));

    // 次の晩（解除の前）: 上限の組は呼ばず、ほかの組は呼ぶ
    env.at = start + DAY;
    await env.say(FOX, '覚えて: FOX には日付を絶対日付で書いてください。');
    await env.say(BEAR, '覚えて: BEAR にはコミットを日本語で書いてください。');
    const night2 = await learner.runIfDue();
    t.ok('2: 解除の前の晩も、上限の組は呼ばずに飛ばし、ほかの組だけ走る',
      !night2.skipped && env.learnerCalls('claude') === 2 && env.learnerCalls('codex') === 1, JSON.stringify({ night2, calls: env.calls }));

    // 解除の後: 上限だった組が走り、待ちが消える
    env.at = start + 5 * DAY + HOUR;
    env.behave.codex = 'ok';
    await env.say(FOX, '覚えて: FOX には質問を 1 つずつ聞いてください。');
    const night3 = await learner.runIfDue();
    status = await learner.status();
    t.ok('2: 解除の時刻の後は、上限だった組も走り、待ちが消える',
      !night3.skipped && env.learnerCalls('codex') === 2 && !status.limitedWait && !status.failure, JSON.stringify({ night3, status, calls: env.calls }));
  });

  // ---- 3. 全部の組が上限のときだけ全体の失敗（解除の時刻が一番早い組の後に試し直す）
  await withEnv(twoBots(), async (env) => {
    const learner = env.makeLearner();
    await env.say(FOX, '覚えて: FOX には結論を最初に書いてください。');
    await env.say(BEAR, '覚えて: BEAR には箇条書きで書いてください。');
    const start = env.at;
    env.resetAt.codex = start + 5 * DAY;
    env.resetAt.claude = start + 2 * DAY;
    env.behave.codex = 'limit';
    env.behave.claude = 'limit';
    const run = await learner.runNow().catch((e) => ({ error: e.message }));
    const status = await learner.status();
    t.ok('3: 全部の組が上限なら、learner turn: limited の一時エラー。再試行は一番早い解除の時刻（halted にも通知にもしない）',
      run.error === LIMITED && status.failure?.count === 1 && status.failure.retryAt === start + 2 * DAY && !status.halted && env.posted().length === 0,
      JSON.stringify({ run, status }));
    const callsBefore = env.calls.length;
    env.at = start + DAY;
    const wait = await learner.runIfDue();
    t.ok('3: 解除の前の晩は、どの組も呼ばない', wait.skipped === 'failed' && env.calls.length === callsBefore, JSON.stringify({ wait, calls: env.calls }));
  });

  // ---- 4. 「もう一度」は組の待ちも解く
  await withEnv(twoBots(), async (env) => {
    const learner = env.makeLearner();
    await env.say(FOX, '覚えて: FOX には結論を最初に書いてください。');
    await env.say(BEAR, '覚えて: BEAR には箇条書きで書いてください。');
    env.resetAt.codex = env.at + 5 * DAY;
    env.behave.codex = 'limit';
    await learner.runNow().catch(() => {});
    t.ok('4: 上限の組は待ちに入る', (await learner.status()).limitedWait?.count === 1);
    await learner.learnNow().catch(() => {});
    t.ok('4: 「もう一度」は上限の組の待ちを解き、その組も呼び直す', env.learnerCalls('codex') === 2, JSON.stringify(env.calls));
  });

  // ---- 4b. 静かなスレッドの要約（episode）が上限に当たっても、その bot の組だけを待たせる（ほかの接続先の夜の整理は走る）
  await withEnv(twoBots(), async (env) => {
    const learner = env.makeLearner();
    await env.say(FOX, '覚えて: FOX には結論を最初に書いてください。');
    await env.say(BEAR, '覚えて: BEAR には箇条書きで書いてください。');
    env.resetAt.codex = env.at + 5 * DAY;
    env.behave.codex = 'limit';
    const episode = await learner.summarizeEpisode({ botId: FOX, channelId: 'c', threadId: 'th',
      posts: [{ id: 'p-1', author: { kind: 'human' }, text: '話します', at: env.at }], previous: '' }).catch((e) => ({ error: e.message }));
    let status = await learner.status();
    t.ok('4b: 要約が上限なら、全体の failure でなく、その bot の組の待ちに入る',
      episode.error === LIMITED && !status.failure && !status.halted && status.limitedWait?.count === 1, JSON.stringify({ episode, status }));
    const again = await learner.summarizeEpisode({ botId: FOX, channelId: 'c', threadId: 'th2',
      posts: [{ id: 'p-2', author: { kind: 'human' }, text: '話します', at: env.at }], previous: '' });
    t.ok('4b: 待っている間は、その組の要約を呼ばない', again === null && env.calls.filter((c) => c.kind === 'episode').length === 1, JSON.stringify(env.calls));
    const night = await learner.runIfDue();
    t.ok('4b: 夜の整理は、待っていないほかの接続先の組を走らせ、待っている組は呼ばない',
      !night.skipped && env.learnerCalls('claude') === 1 && env.learnerCalls('codex') === 0, JSON.stringify({ night, calls: env.calls }));
  });

  // ---- 5. 1 枠だけの bot（待つ組が 1 つ）は、今までどおり解除の時刻の後に試し直す
  await withEnv(oneBot(), async (env) => {
    const learner = env.makeLearner();
    await env.say(FOX, '覚えて: FOX には結論を最初に書いてください。');
    const start = env.at;
    env.resetAt.codex = start + 3 * HOUR;
    env.behave.codex = 'limit';
    const run = await learner.runNow().catch((e) => ({ error: e.message }));
    let status = await learner.status();
    t.ok('5: 1 組だけが上限なら、全体の failure にして、解除の時刻の後に試す',
      run.error === LIMITED && status.failure?.retryAt === start + 3 * HOUR && !status.halted, JSON.stringify({ run, status }));
    env.at = start + HOUR;
    t.ok('5: 解除の前は呼ばない', (await learner.runIfDue()).skipped === 'failed' && env.learnerCalls('codex') === 1);
    env.at = start + 3 * HOUR + 1;
    env.behave.codex = 'ok';
    const after = await learner.runIfDue();
    status = await learner.status();
    t.ok('5: 解除の時刻の後は走り、失敗が消える', after.read >= 1 && !status.failure && !status.halted, JSON.stringify({ after, status }));
  });

  // ---- 6. 今の版は、印の無い上限の生の文を LIMITED にそろえる（停止を作らない）
  await withEnv(oneBot(), async (env) => {
    const learner = env.makeLearner();
    await env.say(FOX, '覚えて: FOX には結論を最初に書いてください。');
    env.behave.codex = 'raw';
    const run = await learner.runNow().catch((e) => ({ error: e.message }));
    const status = await learner.status();
    t.ok('6: 印の無い上限の生の文でも、停止（halted）にも通知にもしない。LIMITED の一時エラーとして残る',
      run.error === LIMITED && !status.halted && status.failure?.message === LIMITED && env.posted().length === 0, JSON.stringify({ run, status, notices: env.notices }));
    env.at += HOUR;
    env.behave.codex = 'ok';
    const after = await learner.runIfDue();
    t.ok('6: 上限が戻れば、人が触らなくても走る', after.read >= 1 && !(await learner.status()).failure, JSON.stringify({ after, status: await learner.status() }));
  });

  // ---- 7. 課金の失敗（insufficient_quota）は上限ではない: 今までどおり 1 回で停止し、runIfDue は解かない
  await withEnv(oneBot(), async (env) => {
    const learner = env.makeLearner();
    await env.say(FOX, '覚えて: FOX には結論を最初に書いてください。');
    env.behave.codex = 'quota';
    const run = await learner.runNow().catch((e) => ({ error: e.message }));
    let status = await learner.status();
    t.ok('7: 課金の失敗は 1 回で停止し、通知を 1 回置く', run.error === QUOTA_TEXT && status.halted?.message === QUOTA_TEXT && env.posted().length === 1, JSON.stringify({ run, status, notices: env.notices }));
    env.behave.codex = 'ok';
    for (const step of [7 * HOUR, DAY, DAY]) {
      env.at += step;
      await learner.runIfDue();
    }
    status = await learner.status();
    t.ok('7: 何晩たっても runIfDue は課金の停止を解かず、AI も呼び直さず、通知も出し直さない',
      status.halted?.message === QUOTA_TEXT && env.learnerCalls('codex') === 1 && env.posted().length === 1, JSON.stringify({ status, calls: env.calls, notices: env.notices }));
  });

  // ---- 8. 前の版の上限の停止（LIMITED・上限の生の文）だけ、runIfDue が解く
  for (const [label, message] of [['上限の生の文', CODEX_LIMIT_TEXT], ['LIMITED', LIMITED]]) {
    await withEnv(oneBot(), async (env) => {
      await env.say(FOX, '覚えて: FOX には結論を最初に書いてください。');
      const halt = await seedOldHalt(env, message);
      env.at = halt.at + HOUR;
      const learner = env.makeLearner();
      await learner.start();
      const released = await until(() => !learner.state().status.halted);
      const status = await learner.status();
      t.ok(`8: 前の版の上限の停止（${label}）は解け、通知が消え、止まった時刻から間を空けて試す（すぐには呼ばない）`,
        released && status.failure?.message === LIMITED && status.failure.retryAt === halt.at + 6 * HOUR && env.learnerCalls('codex') === 0 && env.notices.at(-1) === null,
        JSON.stringify({ released, status, calls: env.calls, notices: env.notices }));
      env.at += DAY;
      const next = await learner.runIfDue();
      t.ok(`8: 次の晩は人が触らなくても走る（${label}）`, next.read >= 1 && env.learnerCalls('codex') === 1 && !(await learner.status()).failure, JSON.stringify({ next, calls: env.calls }));
    });
  }

  // ---- 9. 前の版の課金の停止（上限の文でないもの）は、起動しても解かない
  await withEnv(oneBot(), async (env) => {
    await env.say(FOX, '覚えて: FOX には結論を最初に書いてください。');
    const halt = await seedOldHalt(env, `429 insufficient_quota: ${QUOTA_TEXT}`);
    env.at = halt.at + HOUR;
    const learner = env.makeLearner();
    await learner.start();
    await pause(150);
    t.ok('9: 課金の停止は起動しても解けず、AI も呼ばない', learner.state().status.halted?.message.includes('insufficient_quota') && env.calls.length === 0, JSON.stringify({ status: learner.state().status, calls: env.calls }));
  });

  // ---- 10. 全部の組が上限だった回の後に、接続先を替えたら、失敗の再試行の時刻を待たずに新しい組が走る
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
      t.ok('10: 全部の組が上限の回は、失敗（retryAt は解除の時刻）に加えて、組ごとの待ちも残す',
        run.error === LIMITED && status.failure?.retryAt === start + 5 * DAY && status.limitedWait?.count === 1 && status.limitedWait.until === start + 5 * DAY,
        JSON.stringify({ run, status }));
      env.at = start + HOUR;
      t.ok('10: 設定が同じなら、解除の前は呼ばない', (await learner.runIfDue()).skipped === 'failed' && env.learnerCalls('codex') === 1);
      rows[0].memory = memoryOf({ backend: 'claude' });   // 人が使える接続先へ替える
      const after = await learner.runIfDue();
      status = await learner.status();
      t.ok('10: 接続先を替えたら、解除の時刻を待たずに新しい組が走り、上限だった接続先は呼び直さない',
        !after.skipped && after.read >= 1 && env.learnerCalls('claude') === 1 && env.learnerCalls('codex') === 1 && !status.failure && !status.limitedWait,
        JSON.stringify({ after, status, calls: env.calls }));
    });
  }

  // ---- 11. 接続先を固定した bot の上限は、同じ接続先を既定にして候補を自動で切り替える bot を止めない（夜の整理も要約も）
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
    const night1 = await learner.runNow().catch((e) => ({ error: e.message }));
    let status = await learner.status();
    t.ok('11: 固定した bot の上限で、切り替える bot は止まらず、候補の次（claude）で走り切る',
      !night1.error && env.learnerCalls('claude') === 1 && (await env.memory.list({ layer: BEAR })).length >= 1,
      JSON.stringify({ night1, calls: env.calls }));
    t.ok('11: 待ちを持つのは固定した組だけ（切り替える組の上限は slot が持つ）。全体の failure は無し',
      !status.failure && !status.halted && status.limitedWait?.count === 1, JSON.stringify(status));

    env.at = start + DAY;
    await env.say(BEAR, '覚えて: BEAR にはコミットを日本語で書いてください。');
    const night2 = await learner.runIfDue();
    // codex の呼びは前の晩の 2 回（固定した bot の 1 回と、切り替える bot が最初に当たった 1 回）のまま増えない（上限の候補は slot が飛ばす）
    t.ok('11: 次の晩も、固定した組は呼ばず、切り替える bot は上限の候補を飛ばして claude で走る',
      !night2.skipped && env.learnerCalls('codex') === 2 && env.learnerCalls('claude') === 2, JSON.stringify({ night2, calls: env.calls }));

    const post = (id) => ({ id, author: { kind: 'human' }, text: '話します', at: env.at });
    await learner.summarizeEpisode({ botId: BEAR, channelId: 'c', threadId: 'th1', posts: [post('p-1')], previous: '' }).catch(() => null);
    await learner.summarizeEpisode({ botId: FOX, channelId: 'c', threadId: 'th2', posts: [post('p-2')], previous: '' }).catch(() => null);
    const episodes = env.calls.filter((c) => c.kind === 'episode');
    t.ok('11: 要約も、切り替える bot は呼び（claude）、待っている固定した bot は呼ばない',
      episodes.length === 1 && episodes[0].backend === 'claude', JSON.stringify(env.calls));
  }, { slots: true, defaultBackend: 'codex' });

  // ---- 12. 振り分けも、上限で待っている組を呼び直さない（連続失敗の打ち切りで、ほかの組の振り分けを止めない）
  await withEnv(twoBots(), async (env) => {
    const learner = env.makeLearner();
    const human = { kind: 'human' };
    for (let i = 0; i < 120; i++) await env.memory.store.add({ layer: FOX, text: `FOX の古い記憶 ${i}`, by: human });
    for (let i = 0; i < 3; i++) await env.memory.store.add({ layer: BEAR, text: `BEAR の古い記憶 ${i}`, by: human });
    const start = env.at;
    env.resetAt.codex = start + 5 * DAY;
    env.behave.codex = 'limit';
    const sortCalls = (id) => env.calls.filter((c) => c.kind === 'sort' && c.backend === id).length;
    await learner.runNow().catch(() => {});
    const status = await learner.status();
    t.ok('12: 上限の組へは、1 晩に 1 回だけ振り分けを送る（束ごとに呼び直さない）', sortCalls('codex') === 1, JSON.stringify(env.calls.filter((c) => c.kind === 'sort')));
    t.ok('12: 上限の組があっても、ほかの組の振り分けは続く', sortCalls('claude') >= 1, JSON.stringify(env.calls.filter((c) => c.kind === 'sort')));
    t.ok('12: 振り分けで上限に当たった組も待ちに入る', status.limitedWait?.count === 1 && status.limitedWait.until === start + 5 * DAY, JSON.stringify(status));
    env.at = start + DAY;
    await learner.runIfDue();
    t.ok('12: 次の晩（解除の前）は、待っている組へ振り分けを送らない', sortCalls('codex') === 1, JSON.stringify(env.calls.filter((c) => c.kind === 'sort')));
  });
}
