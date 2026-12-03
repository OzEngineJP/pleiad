// i18n-dynamic: agent:brain.loop.
// i18n-dynamic: agent:brain.reason.
// 心拍（ADR 0126）。bot ごとのタイマーで小さく起き続け、ほとんどは「静か」の 1 行だけ残す。大事なときだけ安いモデルを呼び、賢いモデルへ引き継ぐ。
// ① コードのふるい → ② 安いモデル（内部呼出し・道具なし）→ ③ 賢いモデル（bot の会話で投稿・作業）。
//
// 守っていること（安全の制限。型は決めない: 何を考えるか・いつ話すかは bot が決める）:
//   - 心拍は bot ごとの設定（Bot.pulse.on。既定 OFF）。ON にした bot だけ動く。止めた bot（paused）は動かない
//   - 間隔は既定 10 分、bot が決めても 5〜60 分（floorMs 未満にはしない）。PC が止まっていた間の取りこぼしは最新の 1 回だけ
//   - 安いモデルは道具なし（読み取りのモード・投稿の種類に入れない・channels.* の書き込みは ops が断る）。投稿は賢いモデルへの引き継ぎ経由だけ
//   - 外から来た文（taint）は思考の行・気がかりに引き継ぐ。それだけを理由にした引き継ぎは「確かめる」まで（投稿するかは賢いモデルが通常の規則で決める）
//   - 独り言を意味記憶には書かない（記憶の出どころ検査は緩めない。ここから memory.* は呼ばない）
//
//   createPulse({ dataDir, brain, channels, bots, host, dispatch, memory, clock, ask, floorMs, tickMs }) → Pulse
//     host … store.getPrefs・getBackend・listBackends・resolveModel・resolveEffort・internalCall・currentLocale（learn.mjs と同じ）
//     dispatch … { handoff, threadBusy }（賢いモデルへの引き継ぎと、稼働中の会話の確認）
//     ask(prompt, { bot, prefs }) → string | { text, callId?, usage? }   … 安いモデルの身代わり（テスト用）。無ければ内部呼出しで聞く
//     floorMs・tickMs・everyMs … 間隔の下限・タイマーの確かめる間隔・既定の間隔の上書き（テストと開発中の確かめ用。bots-host が環境変数から渡す）
//   Pulse:
//     start()・stop()・close()   … タイマー（tickMs ごとに、時刻の来た bot の心拍を 1 本ずつ流す）
//     beat(botId, { force }): Promise<Result>   … 1 回の心拍。Result = { botId, ran, gate?, did?, error?, skipped? }。force は人の［今すぐ］（ふるいは通すが、止めた bot は越えない）
//     onPosted(post, channel): void   … 投稿の後。気がかりの「起こしてほしい条件」に当たれば、次の心拍を早める（間隔の下限は守る）
//     status(botId): Promise<{ on, paused, running, nextAt, lastBeatAt, home }>
//     pause(botId, paused): State   … ［眠らせる］・起こす
import os from 'node:os';
import { agentT } from '../i18n.mjs';
import { narrowestMode } from '../modes.mjs';
import { capabilityValue } from '../backends/capability-marks.mjs';
import { INTERNAL_UNAVAILABLE } from '../internal-call.mjs';
import { gate as runGate, wakeMatches } from './gate.mjs';
import { beatPrompt, handoffText, WORK_NOTES_VERSION, workNotesContext } from './inner.mjs';
import { parseBeat } from './answer.mjs';

/** 心拍の間隔の下限・上限（ms）。気がかりの条件で早めるときは下限を守り、sleep や失敗の繰り越しは上限に収める */
export const PULSE_FLOOR_MS = 5 * 60_000;
export const PULSE_CEIL_MS = 60 * 60_000;
export const TICK_MS = 15_000;
const SCAN_LIMIT = 100;
const THREAD_LIMIT = 30;
const EVENTS_MAX = 30;
/** 失敗が続いたときの間隔の伸ばし方（間隔 × 2^失敗、上限は 60 分） */
const FAIL_BACKOFF_MAX = 4;
const log = (...a) => console.error('  pulse:', ...a);
const errText = (e) => String(e?.message ?? e);
const clip = (s, n) => [...String(s ?? '').replace(/\s+/g, ' ').trim()].slice(0, n).join('');
const isWorking = (post, botId) => !post.deletedAt && post.author?.kind === 'bot'
  && post.author.botId === botId && post.state === 'working';
const concernThread = (loop) => loop.wakeOn?.thread ?? loop.sources?.find((source) => source.threadId)?.threadId ?? null;
const concernChannel = (loop, threadId) => loop.sources?.find((source) => source.threadId === threadId)?.channelId;

/** 心拍の「家」のチャンネル: Bot.pulse.channelId（有効なチャンネルなら）、無ければ入っている最初のチャンネル。list は channels.list() の返り。予約（wakes.mjs）も使う */
export function pickHome(bot, list) {
  const usable = (c) => c.kind === 'channel' && !c.archivedAt && !c.home;
  const chosen = bot.pulse?.channelId ? list.find((c) => c.id === bot.pulse.channelId && usable(c)) : null;
  return chosen ?? list.filter((c) => usable(c) && c.members?.includes(bot.id)).sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))[0] ?? null;
}

export function createPulse({ dataDir, brain, channels, bots, host, dispatch, memory = null, clock, now = () => clock.now(), ask = null, floorMs = PULSE_FLOOR_MS, tickMs = TICK_MS, everyMs = null } = {}) {
  const enablement = host.botEnablement;
  let timer = null;
  let closed = true;
  let chain = Promise.resolve();
  const running = new Set();
  const locale = () => host?.currentLocale?.() ?? 'ja';
  /** 既定の間隔（ms）。Bot.pulse.everyMin（5〜60 分）。everyMs は開発中の確かめ用の上書き（AGENT_HOST_PULSE_EVERY_MS） */
  const everyOf = (bot) => everyMs ?? (bot.pulse?.everyMin ?? 10) * 60_000;

  // ------------------------------------------------------------ 材料

  /** 心拍の「家」のチャンネル（pickHome） */
  const homeOf = async (bot) => pickHome(bot, await channels.list());

  /**
   * 前回の心拍から後の出来事（所属チャンネルの投稿だけ。Chats の会話・他の bot の DM は読まない）。system・消した投稿・書き途中の投稿は除く。
   * 自分の投稿は authorKind 'self' で入れる（ふるいには数えない）。
   * 人・他の bot の投稿の後に、同じスレッドで自分が失敗せずに投稿していれば answeredAt を付ける。
   * toMe は自分への @（人・他の bot のどちらからでも。system はここまでに除いている）
   * 返りの cursorTo は次のカーソル（書き途中の投稿があれば、その手前まで。後で書き上がった分を取りこぼさない）
   */
  async function collect(bot, since) {
    const names = new Map((await bots.list()).map((b) => [b.id, `${b.icon} ${b.name}`.trim()]));
    const at = now();
    let cursorTo = at;
    const events = [];
    const seen = new Set();
    const busyThreads = new Set();
    const threadChannels = new Map();
    const take = (channel, p) => {
      const kind = p.author?.kind;
      const self = kind === 'bot' && p.author.botId === bot.id;
      if (p.state === 'working') {
        if (isWorking(p, bot.id)) busyThreads.add(p.threadId ?? p.id);
        if (!seen.has(p.id) && p.at > since) cursorTo = Math.min(cursorTo, Math.max(since, p.at - 1));
        return;
      }
      if (seen.has(p.id) || p.at <= since || p.deletedAt) return;
      seen.add(p.id);
      if (kind === 'system' || !p.text?.trim()) return;
      events.push({
        at: p.at, channelId: channel.id, channelName: channel.name, threadId: p.threadId ?? p.id, postId: p.id,
        authorKind: self ? 'self' : kind === 'human' ? 'human' : kind === 'bot' ? 'bot' : 'other',
        author: self ? 'you' : kind === 'human' ? 'human' : kind === 'bot' ? names.get(p.author.botId) ?? p.author.botId : kind, toMe: !self && (p.mentions ?? []).includes(bot.id),
        taint: p.taint ?? null, text: p.text, ...(self && p.state === 'failed' ? { failed: true } : {}),
      });
    };
    const list = (await channels.list()).filter((c) => c.kind === 'channel' && !c.home && !c.archivedAt && c.members?.includes(bot.id));
    for (const channel of list) {
      const page = await channels.read({ channelId: channel.id, limit: SCAN_LIMIT }).catch(() => null);
      if (!page) continue;
      for (const post of page.posts) threadChannels.set(post.id, channel.id);
      for (const thread of page.threads ?? []) threadChannels.set(thread.threadId, channel.id);
      for (const threadId of Object.keys(page.summaries ?? {})) threadChannels.set(threadId, channel.id);
      for (const p of page.posts) take(channel, p);
      // 返信のあったスレッド: 投稿から数えた最後の返信の時刻（summaries.lastAt）で選ぶ。スレッドの状態（ThreadState.updatedAt）は bot のターンでしか動かず、
      // 人どうしの返信や、bot が答え直した返信を取りこぼした
      const touched = new Set((page.threads ?? []).filter((th) => (th.updatedAt ?? 0) > since).map((th) => th.threadId));
      for (const [rootId, s] of Object.entries(page.summaries ?? {})) if ((s?.lastAt ?? 0) > since) touched.add(rootId);
      for (const threadId of touched) {
        const replies = await channels.read({ channelId: channel.id, threadId, limit: THREAD_LIMIT }).catch(() => null);
        for (const p of replies?.posts ?? []) take(channel, p);
      }
    }
    events.sort((a, b) => a.at - b.at);
    for (const e of events) {
      if (e.authorKind === 'self' || e.authorKind === 'other') continue;
      const reply = events.find((r) => r.authorKind === 'self' && !r.failed && r.channelId === e.channelId && r.threadId === e.threadId && r.at > e.at);
      if (reply) e.answeredAt = reply.at;
    }
    // 返事を生成中のスレッドは、心拍の材料にしない（人の投稿だけが未返信に見える二重返信を防ぐ）
    const openEvents = events.filter((e) => {
      if (!busyThreads.has(e.threadId) && !dispatch.threadBusy?.({ botId: bot.id, channelId: e.channelId, threadId: e.threadId })) return true;
      busyThreads.add(e.threadId);
      cursorTo = Math.min(cursorTo, Math.max(since, e.at - 1));
      return false;
    });
    return { events: openEvents.slice(-EVENTS_MAX), cursorTo, busyThreads, threadChannels };
  }

  // ------------------------------------------------------------ 安いモデル（隠れた会話。夜の整理 core/memory/learn.mjs の askBackend と同じ手順）

  /** 心拍の安いモデルを呼ぶ backend の id（internalStop の印と、能力の前検で使う） */
  const pulseBackendId = (bot, prefs) =>
    bot.pulse?.backend || prefs.memoryLearnBackend || bot.backend || prefs.backend || host.listBackends()[0]?.id;

  async function askBackend(bot, prompt, prefs) {
    const backendId = pulseBackendId(bot, prefs);
    const base = host.getBackend(backendId);
    if (!base) throw new Error(`pulse backend unavailable: ${backendId}`);
    const cwd = os.homedir();
    const own = backendId === bot.backend;
    // 互換の接続先を選んだ bot は、心拍も同じ接続先で動く（ADR 0359。アカウントは使わない）。引けない（消した・確認に失敗した等）ときは投げて止める（公式へ落とさない）
    const endpointId = own && base.capabilities?.compatEndpoints ? bot.endpoint ?? '' : '';
    const endpoint = endpointId && typeof host.endpointResolve === 'function' ? await host.endpointResolve(endpointId, backendId) : null;
    if (endpointId && !endpoint) throw new Error(`pulse endpoint unavailable: ${endpointId}`);
    const row = endpointId && typeof host.endpointRow === 'function' ? await host.endpointRow(endpointId) : null;
    const accountId = !endpointId && own && base.capabilities?.accounts ? bot.account ?? '' : '';
    // アカウントを引けない（消した等）ときは、ログイン中の一覧へ落とさず、使えないバックエンドを受ける（下の resolveModel が断る。心拍は走らせない）
    const backend = accountId && typeof host.accountBackend === 'function'
      ? await host.accountBackend(base, accountId)
      : base;
    // 接続先では公式の既定（prefs）のモデル・段を持ち込まない
    const askedModel = bot.pulse?.model || (endpointId ? '' : prefs.backends?.[backendId]?.model) || (!bot.pulse?.backend && !prefs.memoryLearnBackend && own ? bot.model : undefined) || undefined;
    const model = await host.resolveModel(null, askedModel, backend, cwd, endpointId);
    const effort = await host.resolveEffort(null, (endpointId ? '' : prefs.backends?.[backendId]?.effort) || undefined, backend, model, cwd, row);
    const mode = narrowestMode(backend.modes());
    if (!mode) throw new Error(`pulse backend has no read-only mode: ${backendId}`);
    // 分離して呼べない backend では第2段を起動しない（恒常的なので、再試行しても同じ。journal 行も作らないで止める）
    if (typeof backend.internalTurn !== 'function' || !capabilityValue(backend.capabilities?.internalCall))
      throw Object.assign(new Error(`pulse backend cannot run isolated internal calls: ${backendId}`), { code: INTERNAL_UNAVAILABLE });
    // 内部呼出し（Issue #180。会話も接続先の履歴も作らない）。
    // 心拍も bot のアカウントの枠で動く（ADR 0224）。bot 自身の backend（アカウントを選べるもの）で走るときだけ
    let out;
    try {
      out = await host.internalCall({ kind: 'pulse', backend: base, prompt, model, effort, mode, cwd, locale: locale(), botId: bot.id, accountId, ...(endpoint ? { endpoint } : {}) });
    } catch (e) {
      e.internalCallAttempted = true;
      throw e;
    }
    if (out?.aborted) return { text: '', usage: out.usage ?? null, backend: backend.id, model, callId: out.callId, aborted: true, reason: out.reason };
    if (!out?.text) throw Object.assign(new Error('pulse: no answer'), { internalCallAttempted: true, usage: out?.usage ?? null });
    return { text: out.text, usage: out.usage ?? null, backend: backend.id, model, callId: out.callId };
  }

  /** 対象スレッドに関係する、最近の自分の返事と賢いモデルの結果（束は小さく保つ） */
  async function threadEvidence(bot, loops, seen, readThread) {
    const places = new Map();
    const add = (threadId, channelId) => { if (threadId && !places.has(threadId)) places.set(threadId, { threadId, channelId: channelId ?? null }); };
    for (const loop of loops) {
      const threadId = concernThread(loop);
      add(threadId, concernChannel(loop, threadId));
    }
    for (const e of seen) if (e.authorKind !== 'self') add(e.threadId, e.channelId);
    const ownPosts = [];
    for (const place of [...places.values()].slice(0, 5)) {
      const posts = (await readThread(place.threadId, place.channelId)).filter((p) => p.author?.kind === 'bot' && p.author.botId === bot.id
        && !p.deletedAt && !p.withdrawnAt && !['working', 'waiting', 'failed'].includes(p.state) && p.text?.trim())
        .sort((a, b) => b.at - a.at).slice(0, 2).reverse();
      for (const p of posts) ownPosts.push({ at: p.at, threadId: place.threadId, postId: p.id, authorKind: 'self', author: 'you', taint: p.taint, text: p.text });
    }
    const threadIds = new Set(places.keys());
    const results = brain.tail(bot.id, 40).filter((row) => row.kind === 'result' && threadIds.has(row.meta?.threadId)).slice(-8);
    return { ownPosts: ownPosts.sort((a, b) => a.at - b.at).slice(-8), results };
  }

  // ------------------------------------------------------------ 1 回の心拍

  async function beat(botId, { force = false } = {}) {
    if (running.has(botId)) return { botId, ran: false, skipped: 'running' };
    running.add(botId);
    try { return await (bots.withActivity ? bots.withActivity(botId, () => runBeat(botId, { force })) : runBeat(botId, { force })); }
    catch (e) { log(`beat of ${botId} failed:`, errText(e)); return { botId, ran: false, error: errText(e) }; }
    finally { running.delete(botId); }
  }

  async function runBeat(botId, { force }) {
    const skipped = { botId, ran: false, skipped: 'botDisabled' };
    if (enablement && !await enablement.allowed()) return skipped;
    const generation = enablement?.generation();
    const current = () => !enablement || (enablement.enabled() && enablement.generation() === generation);
    const bot = await bots.get({ botId });
    if (!bot) return { botId, ran: false, skipped: 'nobot' };
    if (!bot.pulse?.on && !force) return { botId, ran: false, skipped: 'off' };
    const at = now();
    const state = brain.state(bot.id);
    const every = everyOf(bot);
    const home = await homeOf(bot);
    if (!current()) return skipped;
    const stamp = { lastBeatAt: at };
    // 家のチャンネルが無い（入っているチャンネルが無い）: 自発はしない
    if (!home) {
      brain.append(bot.id, { kind: 'quiet', meta: { reason: 'noHome' } });
      brain.setState(bot.id, { ...stamp, nextAt: at + every });
      return { botId, ran: true, gate: { pass: false, reason: 'noHome' } };
    }
    const since = Math.max(state.cursorAt ?? at - every, enablement?.since() ?? 0);
    const { events: seen, cursorTo, busyThreads, threadChannels } = await collect(bot, since);
    // ふるい・外から来た文の判定は、自分以外の出来事だけ（自分の投稿は束で「答え済みか」を見るための材料）
    const events = seen.filter((e) => e.authorKind !== 'self');
    const allLoops = workNotesContext({ loops: brain.loops(bot.id, 'open') }).loops;
    const pages = new Map();
    const readThread = async (threadId, channelId) => {
      if (!threadId) return [];
      if (!pages.has(threadId)) {
        channelId ??= threadChannels.get(threadId);
        channelId ??= (await channels.threads.list().catch(() => [])).find((th) => th.threadId === threadId)?.channelId;
        pages.set(threadId, channelId ? (await channels.read({ channelId, threadId, limit: SCAN_LIMIT }).catch(() => null))?.posts ?? [] : []);
      }
      return pages.get(threadId);
    };
    const isBusy = async (threadId, channelId) => Boolean(threadId && (
      busyThreads.has(threadId) || dispatch.threadBusy?.({ botId: bot.id, channelId, threadId })
      || (await readThread(threadId, channelId)).some((post) => isWorking(post, bot.id))));
    const loops = [];
    for (const loop of allLoops) {
      const threadId = concernThread(loop);
      if (!await isBusy(threadId, concernChannel(loop, threadId))) loops.push(loop);
    }
    const prefs = await host.store.getPrefs().catch(() => ({}));
    if (!current()) return skipped;
    // 時刻・期限は過ぎて最初の 1 回だけ通す。印は心拍の状態に持ち、気がかりを書き換えない
    const firedBefore = state.timeFired ?? {};
    const gateLoops = loops.map((loop) => {
      const fired = firedBefore[loop.id] ?? {};
      const out = { ...loop };
      if (fired.wakeOn === loop.wakeOn?.at) out.wakeOn = { ...(out.wakeOn ?? {}), at: undefined };
      if (fired.due === loop.due) out.due = null;
      return out;
    });
    const verdict = runGate({ now: at, paused: state.paused, events, loops: gateLoops, force });
    const meta = { reason: verdict.reason, ...(verdict.loopId ? { loop: verdict.loopId } : {}), unread: events.length };
    let timeFired = null;
    if (verdict.pass && verdict.time) {
      const loop = loops.find((l) => l.id === verdict.loopId);
      const value = verdict.time === 'wakeOn' ? loop?.wakeOn?.at : loop?.due;
      if (Number.isFinite(value)) timeFired = { ...firedBefore, [verdict.loopId]: { ...(firedBefore[verdict.loopId] ?? {}), [verdict.time]: value } };
    }
    const common = { ...stamp, ...(timeFired ? { timeFired } : {}) };

    if (!verdict.pass) {
      brain.append(bot.id, { kind: 'quiet', meta });
      // 止めた bot では、未読のカーソルを進めず残す（起こしたら読む）
      brain.setState(bot.id, { ...common, cursorAt: verdict.reason === 'paused' ? state.cursorAt ?? since : cursorTo, nextAt: at + every });
      return { botId, ran: true, gate: verdict, did: 'quiet' };
    }

    // ② 安いモデル
    const evidence = await threadEvidence(bot, loops, seen, readThread);
    const taint = [...seen, ...loops, ...evidence.ownPosts, ...evidence.results].find((row) => row.taint)?.taint ?? null;
    // 起きた理由が、外から来た文だけか（きっかけの投稿・条件に当たった気がかりのどちらも、外から来た文でない場合だけ「確かめる」を越えてよい）。
    // 投稿は人・他の bot のどちらでもよい（bot が外から来た文を読んで書いた投稿には、その taint が載る）
    const cleanTrigger = events.some((e) => !e.taint && (e.authorKind === 'human' || e.authorKind === 'bot')) || Boolean(verdict.loopId && !loops.find((l) => l.id === verdict.loopId)?.taint);
    const prompt = beatPrompt({ bot, locale: locale(), now: at, gate: verdict, events: seen, loops, ownPosts: evidence.ownPosts, results: evidence.results });
    let answered;
    if (!current()) return skipped;
    try {
      const response = ask ? await ask(prompt, { bot, prefs }) : await askBackend(bot, prompt, prefs);
      answered = typeof response === 'string' ? { text: response } : response;
    } catch (e) {
      if (!current()) return skipped;
      // 恒常的な理由（内部呼出しに対応できない backend 等）は、指数再試行しても同じなので理由を残して心拍を止める。
      if (e?.code === INTERNAL_UNAVAILABLE) return stopped(bot, { state, at, common, meta, cursor: state.cursorAt ?? since, message: errText(e) });
      return failed(bot, { state, at, every, cursor: state.cursorAt ?? since, common, meta, message: errText(e) });
    }
    // 中止は失敗として間隔を伸ばす。結果は採用しない
    if (!current()) return skipped;
    if (answered.aborted) return failed(bot, { state, at, every, cursor: state.cursorAt ?? since, common, meta, message: `pulse: ${answered.reason ?? 'aborted'}` });
    const usage = answered.usage ?? null;
    const tokens = usage ? { input: usage.inputTokens ?? 0, output: usage.outputTokens ?? 0, cached: usage.cachedTokens ?? 0 } : null;
    let parsed;
    try { parsed = parseBeat(answered.text, { now: at }); }
    catch (e) { return failed(bot, { state, at, every, cursor: state.cursorAt ?? since, common, meta: { ...meta, ...(answered.callId ? { call: answered.callId } : {}) }, message: errText(e), tokens }); }
    const rowMeta = { ...meta, workNotesVersion: WORK_NOTES_VERSION, ...(answered.callId ? { call: answered.callId } : {}) };

    // ⑦ 返事を当てはめる: 流れ・気がかり・次に起きる時刻
    let seq = null;
    if (parsed.thought && !parsed.loops.length && !parsed.handoff) seq = brain.append(bot.id, { kind: 'think', text: parsed.thought, refs: parsed.refs, taint, tokens, meta: rowMeta }).seq;
    else seq = brain.append(bot.id, { kind: 'quiet', tokens, meta: { ...rowMeta, by: 'model' } }).seq;
    let applied = [];
    if (parsed.loops.length) {
      const loopOps = parsed.loops.map((op) => {
        const event = op.sourcePostId && seen.find((e) => e.postId === op.sourcePostId);
        return event ? { ...op, sources: [{ kind: 'post', channelId: event.channelId, threadId: event.threadId, postId: event.postId }] } : op;
      });
      ({ applied } = brain.applyLoops(bot.id, loopOps, { taint, workNotesVersion: WORK_NOTES_VERSION }));
    }
    const nextAt = parsed.do === 'sleep' ? at + Math.min(PULSE_CEIL_MS, Math.max(every * 3, 30 * 60_000)) : at + every;
    brain.setState(bot.id, { ...common, cursorAt: cursorTo, nextAt, failures: 0 });

    // ⑧ 賢いモデルへの引き継ぎ（確かめる・話す）。この回に足した気がかりも、次回以降の引き継ぎ直しを抑える対象にする
    if (parsed.do === 'act' && parsed.handoff) {
      const currentLoops = workNotesContext({ loops: brain.loops(bot.id, 'open') }).loops;
      pages.clear(); // モデルを待つ間にスレッドの状態が変わる
      await handOff(bot, parsed, { taint, taintOnly: Boolean(taint) && !cleanTrigger, at,
        loops: currentLoops, verdict, applied, events, readThread, isBusy });
    }
    return { botId, ran: true, gate: verdict, did: parsed.do, seq };
  }

  /** 失敗（安いモデルの失敗・読めない返事）。カーソルは進めず、間隔を伸ばして次へ（毎回の失敗でモデルを呼び続けない） */
  function failed(bot, { state, at, every, cursor, common, meta, message, tokens = null }) {
    const failures = (state.failures ?? 0) + 1;
    brain.append(bot.id, { kind: 'quiet', tokens, meta: { ...meta, reason: 'error', error: clip(message, 160) } });
    brain.setState(bot.id, { ...common, cursorAt: cursor, nextAt: at + Math.min(PULSE_CEIL_MS, every * 2 ** Math.min(failures, FAIL_BACKOFF_MAX)), failures });
    return { botId: bot.id, ran: true, did: 'error', error: message };
  }

  /** 恒常的な理由（内部呼出しに対応できない backend 等。Issue #180）。再試行しても同じなので、理由を brain の流れに残して心拍を止める（再試行しない） */
  function stopped(bot, { state, common, meta, cursor, message }) {
    brain.append(bot.id, { kind: 'quiet', meta: { ...meta, reason: 'internalUnavailable', error: clip(message, 160) } });
    // paused で止める（［起こす］で人がやり直せる。眠らせると同じ停止の形なので、状態の表示・再開の口は既存のまま）
    brain.setState(bot.id, { ...common, cursorAt: cursor, paused: true, failures: state.failures ?? 0 });
    return { botId: bot.id, ran: true, did: 'stopped', error: message };
  }

  async function handOff(bot, parsed, { taint, taintOnly, at, loops, verdict, applied, events, readThread, isBusy }) {
    const l = locale();
    const requestedThread = parsed.handoff.where ?? null;
    const referenced = new Set([...parsed.refs, ...applied.map((item) => item.id)]);
    const triggering = loops.filter((loop) => referenced.has(loop.id) || referenced.has(loop.todoId)
      || (requestedThread ? concernThread(loop) === requestedThread : loop.id === verdict.loopId));
    const where = requestedThread ?? (triggering.length === 1 ? concernThread(triggering[0]) : null);
    const previous = brain.state(bot.id).loopHandoffs ?? {};
    const skip = (reason, loop) => brain.append(bot.id, { kind: 'quiet', taint,
      meta: { reason, ...(loop ? { loop: loop.id } : {}), ...(where ? { where } : {}), workNotesVersion: WORK_NOTES_VERSION } });
    for (const loop of triggering) {
      const last = Object.hasOwn(previous, loop.id) ? previous[loop.id] : null;
      const threadId = concernThread(loop) ?? last?.threadId ?? where;
      const channelId = concernChannel(loop, threadId) ?? last?.channelId;
      if (await isBusy(threadId, channelId)) { skip('handoffBusy', loop); return; }
      if (last) {
        const posts = await readThread(threadId, channelId);
        const fresh = posts.some((post) => post.at > last.at && !post.deletedAt && !post.withdrawnAt
          && !['working', 'failed', 'waiting'].includes(post.state)
          && (post.author?.kind === 'human' || post.author?.kind === 'bot' && post.author.botId !== bot.id));
        if (!fresh) { skip('handoffSuppressed', loop); return; }
      }
      if (loop.turn !== 'own' && !(verdict.reason === 'loop' && loop.id === verdict.loopId)
        && !events.some((event) => wakeMatches(loop.wakeOn, event) || event.threadId === threadId)) {
        skip('handoffSuppressed', loop);
        return;
      }
    }
    if (await isBusy(where) || !where && dispatch.threadBusy?.({ botId: bot.id, channelId: bot.dmChannelId })) {
      skip('handoffBusy');
      return;
    }
    const act = brain.append(bot.id, { kind: 'act', refs: parsed.refs, taint, meta: { workNotesVersion: WORK_NOTES_VERSION, where, ...(taintOnly ? { taintOnly: true } : {}) } });
    const text = handoffText({ locale: l, now: at, why: parsed.handoff.why, loops: triggering, taintOnly });
    const result = await dispatch.handoff({ botId: bot.id, why: parsed.handoff.why, where, text, actSeq: act.seq, taint, createdAt: act.at })
      .catch((e) => ({ ok: false, reason: errText(e) }));
    if (!result?.ok) {
      brain.append(bot.id, { kind: 'result', text: agentT(l, 'brain.line.handoffFailed', { reason: result?.reason ?? '' }), refs: [String(act.seq)], taint });
      return;
    }
    if (triggering.length) {
      const next = Object.fromEntries(loops.filter((loop) => Object.hasOwn(previous, loop.id)).map((loop) => [loop.id, previous[loop.id]]));
      for (const loop of triggering) next[loop.id] = { at: act.at, threadId: concernThread(loop) ?? result.threadId ?? where, channelId: result.channelId };
      brain.setState(bot.id, { loopHandoffs: next });
    }
  }

  // ------------------------------------------------------------ タイマー・投稿の知らせ

  const enqueue = (fn) => { chain = chain.then(fn, fn).catch((e) => log('failed:', errText(e))); return chain; };

  async function tick() {
    if (closed || (enablement && !await enablement.allowed())) return;
    const at = now();
    for (const bot of await bots.list()) {
      if (closed || (enablement && !enablement.enabled())) return;
      if (!bot.pulse?.on || bot.deletionPending) continue;
      let release;
      try { release = bots.acquire?.(bot.id); } catch { continue; }
      try {
      const state = brain.state(bot.id);
      if (state.paused) continue;
      if (state.nextAt == null) { brain.setState(bot.id, { nextAt: at + everyOf(bot), cursorAt: at }); continue; }
      // PC が止まっていた間に溜まった心拍は、最新の 1 回だけ（nextAt を 1 回進めるだけで、溜まった分は走らない）
      if (state.nextAt <= at && !running.has(bot.id)) await enqueue(() => beat(bot.id));
      } finally { release?.(); }
    }
  }

  function arm() {
    if (closed) return;
    timer = clock.setTimer(async () => {
      timer = null;
      try { await tick(); } catch (e) { log('tick failed:', errText(e)); }
      arm();
    }, tickMs);
    timer?.unref?.();
  }

  function onPosted(post, channel) {
    if (closed || (enablement && !enablement.enabled()) || !post || post.deletedAt || channel?.kind !== 'channel' || post.author?.kind === 'system') return;
    const generation = enablement?.generation();
    (async () => {
      for (const bot of await bots.list()) {
        if (enablement && (!enablement.enabled() || enablement.generation() !== generation)) return;
        if (!bot.pulse?.on || bot.deletionPending || !channel.members?.includes(bot.id) || (post.author?.kind === 'bot' && post.author.botId === bot.id)) continue;
        let release;
        try { release = bots.acquire?.(bot.id); } catch { continue; }
        try {
        const state = brain.state(bot.id);
        if (state.paused) continue;
        const event = { threadId: post.threadId ?? post.id, text: post.text };
        if (!workNotesContext({ loops: brain.loops(bot.id, 'open') }).loops.some((l) => wakeMatches(l.wakeOn, event))) continue;
        // 起こしてほしい条件に当たった: 次の心拍を早める。間隔の下限は守る（前の心拍から floorMs 後より早くはしない）
        const soonest = Math.max(now(), (state.lastBeatAt ?? 0) + floorMs);
        if (state.nextAt == null || state.nextAt > soonest) brain.setState(bot.id, { nextAt: soonest });
        } finally { release?.(); }
      }
    })().catch((e) => log('could not check the wake conditions:', errText(e)));
  }

  async function status(botId) {
    const bot = await bots.get({ botId });
    if (!bot) return null;
    const state = brain.state(botId);
    const home = await homeOf(bot).catch(() => null);
    return { on: Boolean(bot.pulse?.on), paused: Boolean(state.paused), running: running.has(botId), nextAt: bot.pulse?.on && !state.paused ? state.nextAt : null,
      lastBeatAt: state.lastBeatAt, home: home ? { id: home.id, name: home.name } : null };
  }

  return {
    beat, status, onPosted, tick,
    pause: (botId, paused) => {
      const release = bots.acquire?.(botId);
      try { return brain.setState(botId, { paused: Boolean(paused), ...(paused ? {} : { nextAt: now() + 60_000 }) }); }
      finally { release?.(); }
    },
    isRunning: (botId) => running.has(botId),
    async start() { closed = false; arm(); },
    stop() { closed = true; if (timer) clock.clearTimer(timer); timer = null; },
    close() { this.stop(); },
  };
}
