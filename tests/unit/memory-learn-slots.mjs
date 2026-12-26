// 夜の整理（learn）の AI 呼び出しは、心拍の安いモデルと同じ候補の順・同じ上限の記録（host.botSlots）で枠を選ぶ。
//   - 先頭の候補が INTERNAL_UNAVAILABLE（分離して呼べない）でも、次の候補で走り切る（halted にしない）
//   - 上限で止まっている候補は飛ばす。呼んで上限が返った候補は枠に記録して次へ進む。全部上限なら一時エラー（halted にしない）
//   - 全部使えなければ halted にして、通知を 1 回だけ置く（同じ止まりでは出し直さない。解けたら消す）
//   - bot の memory.backend を決めていれば、その 1 枠だけ（切り替えない）。OFF・停止による中止は失敗に数えない
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { backend as fake } from '../../core/backends/fake.mjs';
import { createChannelService } from '../../core/channels/service.mjs';
import { memoryPlaces as channelPlaces } from '../lib/places.mjs';
import { openData } from '../../core/data-schema.mjs';
import { memoryStateTable } from '../../core/db.mjs';
import { createMemoryService } from '../../core/memory/service.mjs';
import { createMemoryLearner } from '../../core/memory/learn.mjs';
import { createSlotLimits } from '../../core/slot-limits.mjs';
import { memoryPlaces } from '../lib/memory-places.mjs';

export const name = 'memory-learn-slots';
export const title = '夜の整理の AI は bot の候補の順で切り替える: 使えない候補・上限の候補は飛ばす・全部だめなら halted と通知 1 回・memory.backend は 1 枠だけ';

const OWL = 'b_owl12345';
const HOUR = 3_600_000;
const CODEX_LIMIT_TEXT = 'You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro) or try again at 4:39 PM.';

export default async function (t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-learn-slots-'));
  const keepAlive = setInterval(() => {}, 1000);
  try {
    let at = new Date(2026, 11, 10, 3, 0).getTime();
    const memoryOf = (extra = {}) => ({ autoLearn: true, paused: false, at: '02:00', backend: '', since: 1000, ...extra });
    const rows = [{ id: OWL, name: OWL, plain: false, memory: memoryOf() }];
    const bots = { get: async ({ botId }) => rows.find((b) => b.id === botId) ?? null, list: async () => rows.map((b) => structuredClone(b)) };
    const clock = { now: () => at, setTimer: (fn) => fn, clearTimer: () => {} };
    const side = new Map();
    const channels = createChannelService({ places: channelPlaces(), dir: path.join(dir, 'channels') });
    await channels.start();
    const memory = createMemoryService({ dataDir: dir, places: await memoryPlaces([OWL]), channels });
    await memory.start();

    // 候補: agy（1 番目）・codex（2 番目）。記録は本物の createSlotLimits
    const limits = createSlotLimits({ now: () => at });
    const candidates = [
      { candidate: 'agy:x', backend: 'agy', model: 'x', account: '', endpoint: '' },
      { candidate: 'codex:y', backend: 'codex', model: 'y', account: '', endpoint: '' },
    ];
    const heldOf = (slot) => limits.get(slot.backend, slot.model || null, slot.account);
    let nextCalls = 0;
    const botSlots = {
      next: async (_bot, { rejected = {} } = {}) => {
        nextCalls++;
        const target = candidates.find((c) => !rejected[c.candidate] && !heldOf(c));
        if (target) return { target };
        const untils = candidates.map((c) => heldOf(c)?.until).filter(Number.isFinite);
        return { target: null, until: untils.length ? Math.min(...untils) : null };
      },
      held: (slot) => { const held = heldOf(slot); return held ? { until: held.until } : null; },
      limited: ({ resetsAt, window, ...slot }) => limits.record({ ...slot, resetsAt, window })?.until ?? null,
      passed: (slot) => limits.clear(slot.backend, slot.model || null, slot.account),
    };
    const backendOf = (id, extra = {}) => ({ id, capabilities: { internalCall: 'ephemeral', accounts: false }, internalTurn: async () => ({}),
      modes: () => ({ read: { scope: 'readonly', autonomy: 'ask' } }), ...extra });
    const backendsById = { agy: backendOf('agy'), codex: backendOf('codex') };
    // 呼びの結果を backend ごとに決める: 'ok' | 'unavailable' | 'limited' | 'aborted'
    const behave = { agy: 'ok', codex: 'ok' };
    const called = [];
    const statementsOf = (prompt) => JSON.parse(prompt.split('\n').find((part) => part.startsWith('Human statements: ')).slice('Human statements: '.length));
    const host = {
      currentLocale: () => 'ja',
      store: { getAll: async () => Object.fromEntries(side), get: async (id) => side.get(id) ?? {}, getPrefs: async () => ({ backend: 'codex' }) },
      getBackend: (id) => backendsById[id] ?? null, listBackends: () => Object.values(backendsById),
      resolveModel: async (_cwd, asked) => asked || 'light', resolveEffort: async () => '',
      botSlots,
      internalCall: async ({ backend, prompt }) => {
        called.push(backend.id);
        const how = behave[backend.id];
        if (how === 'unavailable') throw Object.assign(new Error('Antigravity cannot run internal calls separately from conversations'), { code: 'INTERNAL_UNAVAILABLE' });
        if (how === 'limited') throw Object.assign(new Error('Individual quota reached'), { backendLimit: { resetsAt: at + 3 * HOUR } });
        // Codex の上限（印つき。実機 0.49.1-beta.5 で止まった文）と、印の無い生の文（前の版の askFixed が素通しして停止に残った形）
        if (how === 'codexLimit') throw Object.assign(new Error(CODEX_LIMIT_TEXT), { backendLimit: { resetsAt: at + 3 * HOUR, window: null } });
        if (how === 'codexRaw') throw new Error(CODEX_LIMIT_TEXT);
        if (how === 'broken') throw new Error('backend crashed: unexpected EOF');
        if (how === 'aborted') return { aborted: true, reason: 'stopped', callId: 'c' };
        if (prompt.startsWith('<pleiad-memory-review>')) {
          const line = prompt.split('\n').find((part) => part.startsWith('Memories: '));
          const items = JSON.parse(line.slice('Memories: '.length));
          return { text: JSON.stringify({ items: items.map((item) => ({ id: item.id, use: 'rule', org: 'human', reason: '振り分け' })) }), callId: `call-${backend.id}` };
        }
        const statements = statementsOf(prompt);
        return { text: JSON.stringify({ memories: statements.map((item) => ({ action: 'add', layer: OWL, text: `覚えた: ${item.text}`.slice(0, 80), kind: 'pref', weight: 3, sourceIndexes: [item.index] })) }),
          callId: `call-${backend.id}` };
      },
    };
    const notices = [];
    const learner = createMemoryLearner({ dataDir: dir, channels, bots, memory, host, clock, now: () => at, notify: (row) => notices.push(row),
      readMessages: async (id) => fake.getMessages(id), listSessions: async () => [...side].map(([id, meta]) => ({ id, ...meta })) });

    // 人の発言のある bot の会話を 1 つ置く（最初の発言は初期指示なので読まない。2 つ目から読む）
    const chat = `fake-${crypto.randomUUID()}`;
    for (const prompt of ['はじめまして。', '覚えて: 今後、返事は短く、結論を最初に書いてください。']) {
      await fake.runTurn({ sessionId: chat, prompt, cwd: dir, mode: 'default', model: '',
        emit: () => {}, onPromptDelivered: () => {}, askPermission: async () => ({ allow: true }) });
    }
    side.set(chat, { backend: 'fake', lastModified: Date.now(), bot: { botId: OWL, kind: 'dm' } });
    const reset = () => { called.length = 0; nextCalls = 0; notices.length = 0; for (const c of candidates) limits.clear(c.backend, c.model, c.account); behave.agy = 'ok'; behave.codex = 'ok'; };
    const posted = () => notices.filter(Boolean);

    // ---- 1. 先頭の候補が INTERNAL_UNAVAILABLE でも、次の候補で走り切る
    reset();
    behave.agy = 'unavailable';
    const done = await learner.runNow();
    let status = await learner.status();
    t.ok('1: 先頭が INTERNAL_UNAVAILABLE なら、次の候補（codex）で走り切る', called.join(',') === 'agy,codex,agy,codex' && done.changed >= 1 && done.sorted >= 1, JSON.stringify({ called, done }));
    t.ok('1: 止まらない（halted・failure なし）・通知も置かない', !status.halted && !status.failure && posted().length === 0, JSON.stringify({ status, notices }));
    t.ok('1: 使えない候補は上限の記録には載せない', !heldOf(candidates[0]) && !heldOf(candidates[1]));
    t.ok('1: 記憶は書けている', (await memory.list({ layer: OWL })).length >= 1);

    // ---- 2. 上限で止まっている候補は飛ばす・呼んで上限が返った候補は記録して次へ進む
    reset();
    limits.record({ backend: 'agy', model: 'x', account: '', resetsAt: at + 5 * HOUR });
    await fake.runTurn({ sessionId: chat, prompt: '覚えて: 日付は必ず絶対日付で書いてください。', cwd: dir, mode: 'default', model: '',
      emit: () => {}, onPromptDelivered: () => {}, askPermission: async () => ({ allow: true }) });
    side.set(chat, { backend: 'fake', lastModified: Date.now(), bot: { botId: OWL, kind: 'dm' } });
    const skipped = await learner.runNow();
    t.ok('2: 上限で止まっている候補は呼ばずに飛ばす（codex だけ呼ぶ）', called.join(',') === 'codex,codex' && skipped.read >= 1, JSON.stringify({ called, skipped }));

    reset();
    behave.agy = 'limited';
    await fake.runTurn({ sessionId: chat, prompt: '覚えて: コミットメッセージは日本語で書いてください。', cwd: dir, mode: 'default', model: '',
      emit: () => {}, onPromptDelivered: () => {}, askPermission: async () => ({ allow: true }) });
    side.set(chat, { backend: 'fake', lastModified: Date.now() + 1, bot: { botId: OWL, kind: 'dm' } });
    const switched = await learner.runNow();
    t.ok('2: 呼んで上限が返ったら、その枠を記録して同じ実行のうちに次の候補へ進む', called.join(',') === 'agy,codex,codex' && switched.read >= 1
      && heldOf(candidates[0])?.until === at + 3 * HOUR, JSON.stringify({ called, switched, held: heldOf(candidates[0]) }));
    t.ok('2: 上限は失敗に数えない', !(await learner.status()).failure && !(await learner.status()).halted);

    // ---- 3. 全部上限なら、halted にせず一時エラー（有限再試行）
    reset();
    limits.record({ backend: 'agy', model: 'x', account: '', resetsAt: at + 5 * HOUR });
    limits.record({ backend: 'codex', model: 'y', account: '', resetsAt: at + 2 * HOUR });
    await fake.runTurn({ sessionId: chat, prompt: '覚えて: レビューは先に結論を書いてください。', cwd: dir, mode: 'default', model: '',
      emit: () => {}, onPromptDelivered: () => {}, askPermission: async () => ({ allow: true }) });
    side.set(chat, { backend: 'fake', lastModified: Date.now() + 2, bot: { botId: OWL, kind: 'dm' } });
    let allLimitedError = null;
    await learner.runNow().catch((e) => { allLimitedError = e; });
    status = await learner.status();
    t.ok('3: 全部上限なら呼ばず、learner turn: limited の一時エラー（failure で再試行）。halted にも通知にもしない',
      allLimitedError?.message === 'learner turn: limited' && called.length === 0 && status.failure?.count === 1 && !status.halted && posted().length === 0,
      JSON.stringify({ message: allLimitedError?.message, called, status }));

    // ---- 4. 全部使えなければ halted にして、通知が 1 回だけ出る
    reset();
    await learner.learnNow().catch(() => {});   // 前の failure を解く（走らせた結果は問わない）
    reset();
    behave.agy = 'unavailable';
    behave.codex = 'unavailable';
    await fake.runTurn({ sessionId: chat, prompt: '覚えて: 質問は 1 つずつ聞いてください。', cwd: dir, mode: 'default', model: '',
      emit: () => {}, onPromptDelivered: () => {}, askPermission: async () => ({ allow: true }) });
    side.set(chat, { backend: 'fake', lastModified: Date.now() + 3, bot: { botId: OWL, kind: 'dm' } });
    let haltError = null;
    await learner.runNow().catch((e) => { haltError = e; });
    status = await learner.status();
    t.ok('4: 全部使えなければ halted（理由に候補ごとの不可が入る）',
      /^learner: no usable candidate \(agy: INTERNAL_UNAVAILABLE; codex: INTERNAL_UNAVAILABLE\)$/.test(haltError?.message ?? '') && status.halted?.message === haltError.message && called.join(',') === 'agy,codex',
      JSON.stringify({ message: haltError?.message, status, called }));
    t.ok('4: 通知は 1 回だけ（ask=memoryHalt・理由・開く先は記憶の設定）',
      posted().length === 1 && posted()[0].data.ask === 'memoryHalt' && posted()[0].data.settings === 'memory' && posted()[0].data.title === haltError.message
      && posted()[0].version === status.halted.at, JSON.stringify(notices));
    const afterHalt = posted().length;
    const again = await learner.runNow();
    t.ok('4: 止まっている間の再実行は AI を呼ばず、通知も増やさない', again.skipped === 'halted' && called.length === 2 && posted().length === afterHalt, JSON.stringify({ again, called, notices }));
    t.ok('4: 許可リスト外の失敗なので、再試行の待ち（failure）は残さず、すぐ halted', status.failure === null);

    // ---- 5. 解く（もう一度）と通知は消え、また止まれば新しい 1 回が出る
    behave.codex = 'ok';
    called.length = 0;
    const retried = await learner.learnNow();
    t.ok('5: 「もう一度」で止まりが解け、通知を消して、使える候補で走る',
      notices.at(-1) === null && retried.read >= 1 && called.join(',') === 'agy,codex,agy,codex' && !(await learner.status()).halted, JSON.stringify({ retried, called, notices }));

    // ---- 6. 枠を設定で決めている bot（memory.backend）は、切り替えない 1 枠だけ
    reset();
    rows[0] = { ...rows[0], memory: memoryOf({ backend: 'agy' }) };
    behave.agy = 'unavailable';
    await fake.runTurn({ sessionId: chat, prompt: '覚えて: 設定は小さく保ってください。', cwd: dir, mode: 'default', model: '',
      emit: () => {}, onPromptDelivered: () => {}, askPermission: async () => ({ allow: true }) });
    side.set(chat, { backend: 'fake', lastModified: Date.now() + 4, bot: { botId: OWL, kind: 'dm' } });
    let fixedError = null;
    await learner.runNow().catch((e) => { fixedError = e; });
    status = await learner.status();
    t.ok('6: memory.backend があれば、その枠だけを呼ぶ（候補の切り替えを使わない）。使えなければ従来どおり halted',
      called.join(',') === 'agy' && nextCalls === 0 && /INTERNAL_UNAVAILABLE|isolated|separately/.test(fixedError?.message ?? '') && status.halted !== null && posted().length === 1,
      JSON.stringify({ called, nextCalls, message: fixedError?.message, status, notices }));

    // ---- 7. OFF・停止による中止（aborted）は失敗に数えない
    reset();
    rows[0] = { ...rows[0], memory: memoryOf() };
    await learner.learnNow().catch(() => {});   // 6 の停止を解く（走らせた結果は問わない）
    reset();
    behave.agy = 'aborted';
    await fake.runTurn({ sessionId: chat, prompt: '覚えて: 中止は失敗にしないでください。', cwd: dir, mode: 'default', model: '',
      emit: () => {}, onPromptDelivered: () => {}, askPermission: async () => ({ allow: true }) });
    side.set(chat, { backend: 'fake', lastModified: Date.now() + 5, bot: { botId: OWL, kind: 'dm' } });
    const abortedRun = await learner.runNow().catch((e) => ({ error: e.message }));
    status = await learner.status();
    t.ok('7: 中止（aborted）は失敗にも halted にも数えず、通知も置かない', !abortedRun.error && !status.failure && !status.halted && posted().length === 0,
      JSON.stringify({ abortedRun, status, notices }));

    // ---- 8. 1 枠だけの呼び出し（askFixed。memory.backend を決めた bot）でも、上限は上限の一時エラー（halted にも通知にもしない）
    //         以前は backend の生の文のまま投げ、許可リストに当たらず 1 回で halted になり、上限が戻っても走らなかった
    const say = async (text, bump) => {
      await fake.runTurn({ sessionId: chat, prompt: text, cwd: dir, mode: 'default', model: '',
        emit: () => {}, onPromptDelivered: () => {}, askPermission: async () => ({ allow: true }) });
      side.set(chat, { backend: 'fake', lastModified: Date.now() + bump, bot: { botId: OWL, kind: 'dm' } });
    };
    reset();
    await learner.learnNow().catch(() => {});
    reset();
    rows[0] = { ...rows[0], memory: memoryOf({ backend: 'codex' }) };
    behave.codex = 'codexLimit';
    await say('覚えて: 上限で止めないでください。', 6);
    let fixedLimit = null;
    await learner.runNow().catch((e) => { fixedLimit = e; });
    status = await learner.status();
    t.ok('8: askFixed の上限は learner turn: limited（halted・通知なし。解除の時刻の後に試し直す）',
      fixedLimit?.message === 'learner turn: limited' && called.join(',') === 'codex' && nextCalls === 0
      && !status.halted && status.failure?.count === 1 && status.failure.retryAt === at + 3 * HOUR && posted().length === 0,
      JSON.stringify({ message: fixedLimit?.message, called, status, notices }));

    // ---- 9. 前の版が上限の生の文で立てた停止は、普段の処理（runIfDue）で解け、間を空けて次の晩に走る
    reset();
    await learner.learnNow().catch(() => {});
    reset();
    behave.codex = 'codexRaw';
    await say('覚えて: 止まったままにしないでください。', 7);
    await learner.runNow().catch(() => {});
    status = await learner.status();
    const haltedAt = status.halted?.at;
    t.ok('9: 印の無い上限の生の文は、前の版と同じく停止として残る（再現）', status.halted?.message === CODEX_LIMIT_TEXT && posted().length === 1, JSON.stringify({ status, notices }));
    behave.codex = 'ok';
    called.length = 0;
    at += HOUR;
    await learner.runIfDue();
    t.ok('現行版が立てた停止は同じ文面でも解除しない', learner.isHalted() && notices.at(-1) !== null);
    learner.close();
    await learner.start();
    await learner.runIfDue();
    t.ok('再起動しても現行版の停止は解除しない', learner.isHalted());
    learner.close();
    const saveLegacy = (message, gen) => {
      const handle = openData(dir);
      try {
        const table = memoryStateTable(handle.db);
        gen ??= table.loadAll().meta.status.halted.gen;
        table.save([['meta', 'status', { halted: { at: haltedAt, gen, message } }]]);
        return gen;
      } finally {
        handle.release();
      }
    };
    const gen = saveLegacy('Claude usage limit reached');
    await learner.start();
    await learner.runIfDue();
    t.ok('旧版の Claude の上限停止も自動で解除する', !learner.isHalted());
    learner.close();
    saveLegacy(CODEX_LIMIT_TEXT, gen);
    await learner.start();
    const sameNight = await learner.runIfDue();
    status = await learner.status();
    t.ok('9: runIfDue が上限の停止を解き、通知を消す。止まった時刻から間を空けるので、すぐには呼ばない',
      !status.halted && status.failure?.message === 'learner turn: limited' && status.failure.retryAt === haltedAt + 6 * HOUR
      && ['failed', 'notDue'].includes(sameNight.skipped) && called.length === 0 && notices.at(-1) === null,
      JSON.stringify({ sameNight, status, called, notices }));
    at += 24 * HOUR;
    const nextNight = await learner.runIfDue();
    status = await learner.status();
    t.ok('9: 次の晩は人が触らなくても走り、記憶を書く', nextNight.read >= 1 && called.includes('codex') && !status.halted && !status.failure,
      JSON.stringify({ nextNight, called, status }));

    // ---- 10. 分類できない失敗は今までどおり 1 回で halted・通知 1 回・次の晩も解けない
    reset();
    behave.codex = 'broken';
    await say('覚えて: 壊れたら止めてください。', 8);
    let brokenError = null;
    await learner.runNow().catch((e) => { brokenError = e; });
    status = await learner.status();
    t.ok('10: 分類できない失敗は 1 回で halted と通知', status.halted?.message === brokenError?.message && !status.failure && posted().length === 1,
      JSON.stringify({ message: brokenError?.message, status, notices }));
    called.length = 0;
    at += 24 * HOUR;
    const latched = await learner.runIfDue();
    t.ok('10: 分類できない停止は次の晩も解けない（ラッチ。解除は もう一度・再有効化）', latched.skipped === 'halted' && called.length === 0,
      JSON.stringify({ latched, called }));
  } finally {
    clearInterval(keepAlive);
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
