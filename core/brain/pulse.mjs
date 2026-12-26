// i18n-dynamic: agent:brain.loop.
// i18n-dynamic: agent:brain.reason.
// 心拍。bot ごとのタイマーで小さく起き、毎回、安いモデルに今の事実を渡して「何かするか」を決めさせる。大事なときだけ賢いモデルへ引き継ぐ。
// ① 事実を集める（新しい投稿・条件や時刻の来た気がかり・自分の番の気がかり・待ちの気がかり・時刻と曜日・自分の最後の投稿と返事）
// → ② 安いモデル（内部呼出し・道具なし）→ ③ 賢いモデル（bot の会話で投稿・作業）。
// 「何も無いので安いモデルを呼ばない」とはコードで決めない。何もしないかは ② が決める（docs/decisions/bot-pulse-always-asks.md）。
//
// 守っていること（安全の制限。型は決めない: 何を考えるか・いつ話すかは bot が決める）:
//   - 心拍は bot ごとの設定（Bot.pulse.on。既定 ON）。② を呼ばないのは、眠らせた（paused）・心拍 OFF・bot の無効・家のチャンネル無しの 4 つだけ
//   - 間隔は既定 10 分、bot が決めても 5〜60 分（floorMs 未満にはしない）。PC が止まっていた間の取りこぼしは最新の 1 回だけ
//   - 気がかりの時刻（wakeOn.at・due）が次の心拍より前なら、次の心拍をその時刻へ前倒しする（下限は守る）。安いモデルの理由の無い自己予約（wakeInMin・wakeAt）は無い
//   - 安いモデルは道具なし（読み取りのモード・投稿の種類に入れない・channels.* の書き込みは ops が断る）。投稿は賢いモデルへの引き継ぎ経由だけ
//   - 安いモデルを呼ぶ枠は、会話のターンと同じ bot の候補の順・同じ上限の記録で選ぶ（host.botSlots）。断られた枠の記録は後回しにだけ使い、候補から外さない
//     （記録の無い候補を先に試し、全部に記録があれば段の順の先頭へ送る）。呼んで上限が返ったらその枠を記録して同じ心拍のうちに次の候補へ進む。
//     全部が上限なら、失敗の待ちにせず解除の時刻が分かっていればその時刻まで休む（理由 limited）。スレッドには何も出さない。
//     呼ぶ枠を設定で決めている（Bot.pulse.backend・夜の整理の backend）ときは、切り替えずにその枠だけを呼ぶ
//   - 引き継ぎの歯止め: 返事を書いている途中のスレッドは除く・同じ気がかりは同じ場所で投稿や委譲が動くまで引き継ぎ直さない・
//     自分から始めた引き継ぎ（条件や時刻の来た気がかりでも、自分の番の気がかりでも、関係する新しい投稿でもないもの）は、前の自分から始めた引き継ぎから
//     SELF_HANDOFF_GAP_MS 空ける・古くなった引き継ぎは賢いモデルを起こす直前に捨てる（core/bots/dispatch.mjs）
//   - 外から来た文（taint）は思考の行・気がかりに引き継ぐ。それだけを理由にした引き継ぎは「確かめる」まで（投稿するかは賢いモデルが通常の規則で決める）
//   - 独り言を意味記憶には書かない（記憶の出どころ検査は緩めない。ここから memory.* は呼ばない）
//
//   createPulse({ dataDir, brain, channels, bots, host, dispatch, memory, clock, ask, floorMs, tickMs }) → Pulse
//     host … store.getPrefs・getBackend・listBackends・resolveModel・resolveEffort・internalCall・currentLocale（learn.mjs と同じ）
//            と botSlots { next(bot, { rejected }) → { target: { candidate, backend, model, account, endpoint } } | { target: null, until? },
//            limited(slot + { resetsAt, window }) → until | null, passed(slot) }（無ければ bot の枠だけを呼ぶ）
//     dispatch … { handoff, threadBusy }（賢いモデルへの引き継ぎと、稼働中の会話の確認）
//     ask(prompt, { bot, prefs }) → string | { text, callId?, usage? }   … 安いモデルの身代わり（テスト用）。無ければ内部呼出しで聞く
//     floorMs・tickMs・everyMs … 間隔の下限・タイマーの確かめる間隔・既定の間隔の上書き（テストと開発中の確かめ用。bots-host が環境変数から渡す）
//   Pulse:
//     start()・stop()・close()   … タイマー（tickMs ごとに、時刻の来た bot の心拍を 1 本ずつ流す）
//     beat(botId, { force }): Promise<Result>   … 1 回の心拍。Result = { botId, ran, reason?, did?, error?, skipped? }。force は人の［今すぐ］（止めた bot は越えない）
//       reason … 'noHome' | 'paused'（② を呼ばない）／ 'forced' | 'loop'（条件・時刻・期限の来た気がかり）| 'human'（新しい投稿。人・他の bot）| 'review'（自分の番の気がかり）| 'beat'（いつもの心拍）
//     onPosted(post, channel): void   … 投稿の後。気がかりの「起こしてほしい条件」に当たれば、次の心拍を早める（間隔の下限は守る）
//     status(botId): Promise<{ on, paused, running, nextAt, lastBeatAt, home }>
//     pause(botId, paused): State   … ［眠らせる］・起こす
import os from 'node:os';
import { agentT } from '../i18n.mjs';
import { narrowestMode } from '../modes.mjs';
import { capabilityValue } from '../backends/capability-marks.mjs';
import { INTERNAL_UNAVAILABLE } from '../internal-call.mjs';
import { limitOf } from '../backends/limit-error.mjs';
import { botInternalBilling } from '../plus/turn-billing.mjs';
import { beatPrompt, handoffText, WORK_NOTES_VERSION, workNotesContext } from './inner.mjs';
import { BEAT_SCHEMA, parseBeat } from './answer.mjs';

/** 心拍の間隔の下限・上限（ms）。気がかりの条件・時刻で早めるときは下限を守り、sleep や失敗の繰り越しは上限に収める */
export const PULSE_FLOOR_MS = 5 * 60_000;
export const PULSE_CEIL_MS = 60 * 60_000;
/**
 * 自分から始めた引き継ぎ（条件・時刻の来た気がかりでも、自分の番の気がかりでも、関係する新しい投稿でもないもの）どうしの最短の間隔。
 * 固い下限はこれ 1 つ。12/3 の暴走（約 15 時間で引き継ぎ 142 回・投稿 11 回）を、② の判断がどう転んでも 1 時間に 1 回までに抑える。値は間隔の上限と同じ
 */
export const SELF_HANDOFF_GAP_MS = PULSE_CEIL_MS;
export const PULSE_TICK_MS = 15_000;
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
/** 書き上がった自分の投稿（消した・取り下げた・書き途中・失敗・承認待ちは除く） */
const isOwnDone = (post, botId) => post.author?.kind === 'bot' && post.author.botId === botId && !post.deletedAt && !post.withdrawnAt
  && !['working', 'waiting', 'failed'].includes(post.state) && Boolean(post.text?.trim());
/** 人・他の bot の、書き上がった投稿（返事・新しい出来事として数える） */
const fromOthers = (post, botId) => !post.deletedAt && !post.withdrawnAt && !['working', 'failed', 'waiting'].includes(post.state)
  && (post.author?.kind === 'human' || post.author?.kind === 'bot' && post.author.botId !== botId);
const concernThread = (loop) => loop.wakeOn?.thread ?? loop.sources?.find((source) => source.threadId)?.threadId ?? null;
const concernChannel = (loop, threadId) => loop.sources?.find((source) => source.threadId === threadId)?.channelId;
/** 自分の番の気がかり（人の返事待ち・子の作業待ち・時刻待ちでないもの） */
const isOwnTurn = (loop) => (loop.turn ?? 'own') === 'own';

const fold = (s) => String(s ?? '').normalize('NFKC').toLowerCase();
/** 気がかりの「起こしてほしい条件」が、この出来事に当たるか。at（時刻）は出来事ではなく時計なので、ここでは見ない（wakeDue） */
export function wakeMatches(wakeOn, event) {
  if (!wakeOn || !event) return false;
  if (wakeOn.thread && event.threadId === wakeOn.thread) return true;
  if (wakeOn.word && fold(event.text).includes(fold(wakeOn.word))) return true;
  return false;
}
/** 時刻の条件が来ているか */
export const wakeDue = (wakeOn, now) => Number.isFinite(wakeOn?.at) && wakeOn.at <= now;
/** 期限が来ているか */
export const duePassed = (loop, now) => Number.isFinite(loop?.due) && loop.due <= now;
/** 気がかりの、まだ数えていない時刻（wakeOn.at・due）のうち一番早いもの。fired は心拍の状態の timeFired（{ [loopId]: { wakeOn?, due? } }）。無ければ null */
export function nextLoopTime(loops, fired = {}) {
  let soonest = null;
  for (const loop of loops) {
    for (const [key, value] of [['wakeOn', loop.wakeOn?.at], ['due', loop.due]]) {
      if (Number.isFinite(value) && fired?.[loop.id]?.[key] !== value && (soonest === null || value < soonest)) soonest = value;
    }
  }
  return soonest;
}

/** 心拍の「家」のチャンネル: Bot.pulse.channelId（有効なチャンネルなら）、無ければ入っている最初のチャンネル。list は channels.list() の返り。予約（wakes.mjs）も使う */
export function pickHome(bot, list) {
  const usable = (c) => c.kind === 'channel' && !c.archivedAt && !c.home;
  const chosen = bot.pulse?.channelId ? list.find((c) => c.id === bot.pulse.channelId && usable(c)) : null;
  return chosen ?? list.filter((c) => usable(c) && c.members?.includes(bot.id)).sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))[0] ?? null;
}

export function createPulse({ dataDir, brain, channels, bots, host, dispatch, memory = null, clock, now = () => clock.now(), ask = null, floorMs = PULSE_FLOOR_MS, tickMs = PULSE_TICK_MS, everyMs = null } = {}) {
  const enablement = host.botEnablement;
  let timer = null;
  let closed = true;
  let chain = Promise.resolve();
  const running = new Set();
  const locale = () => host?.currentLocale?.() ?? 'ja';
  /** 既定の間隔（ms）。Bot.pulse.everyMin（5〜60 分）。everyMs は開発中の確かめ用の上書き（PLEIAD_PULSE_EVERY_MS） */
  const everyOf = (bot) => everyMs ?? (bot.pulse?.everyMin ?? 10) * 60_000;
  // スレッドの気がかりは、そのスレッドのあるホストが見る。スレッドの無いもの（bot 全体の ToDo）は、メインのホストだけが見る
  const openLoops = (bot) => workNotesContext({ loops: brain.loops(bot.id, 'open') }).loops.filter((loop) => {
    const threadId = concernThread(loop), channelId = threadId && concernChannel(loop, threadId);
    return threadId ? !channelId || !channels.threads.peek || Boolean(channels.threads.peek(channelId, threadId)) : bot.onMainHost !== false;
  });

  // ------------------------------------------------------------ 材料

  /** 心拍の「家」のチャンネル（pickHome） */
  const homeOf = async (bot) => pickHome(bot, await channels.list());

  /**
   * 前回の心拍から後の出来事（所属チャンネルの投稿だけ。Chats の会話・他の bot の DM は読まない）。system・消した投稿・書き途中の投稿は除く。
   * 自分の投稿は authorKind 'self' で入れる（新しい投稿には数えない）。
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
    const channelNames = new Map();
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
      channelNames.set(channel.id, channel.name);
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
    return { events: openEvents.slice(-EVENTS_MAX), cursorTo, busyThreads, threadChannels, channelNames };
  }

  // ------------------------------------------------------------ 安いモデル（隠れた会話。夜の整理 core/memory/learn.mjs の askBackend と同じ手順）

  /** 心拍の安いモデルを呼ぶ backend の id（internalStop の印と、能力の前検で使う） */
  const pulseBackendId = (bot, prefs) =>
    bot.pulse?.backend || bot.memory?.backend || bot.backend || prefs.backend || host.listBackends()[0]?.id;

  /**
   * 心拍の安いモデルを、bot の候補の順に 1 つずつ試す。会話のターンと同じ段・同じ上限の記録（host.botSlots）で、記録の無い候補を先に選ぶ
   * （全部に記録があれば段の順の先頭へ送る）。呼んだ枠が上限を返したら（backendLimit）その枠を記録して、同じ心拍のうちに次の候補へ進む。
   * 全部が上限なら { deferred: { until } }（until は一番早い解除の時刻 ms）。解除の時刻が分からなければ失敗にする。
   * 呼ぶ枠を設定で決めている（Bot.pulse.backend・夜の整理の backend）とき、host.botSlots が無いときは、切り替えずにその枠だけを呼ぶ
   */
  async function askBackend(bot, prompt, prefs) {
    const slots = host.botSlots;
    if (!slots || bot.pulse?.backend || bot.memory?.backend) return askSlot(bot, prompt, prefs, null);
    const rejected = Object.create(null);
    const holds = [];
    for (;;) {
      const next = await slots.next(bot, { rejected });
      if (!next.target) {
        const until = Math.min(...holds, ...(Number.isFinite(next.until) ? [next.until] : []));
        if (Number.isFinite(until)) return { deferred: { until } };
        throw new Error('pulse: no usable candidate');
      }
      const answer = await askSlot(bot, prompt, prefs, next.target);
      if (!answer.limited) return answer;
      rejected[next.target.candidate] = 'recently_limited';
      if (Number.isFinite(answer.limited.until)) holds.push(answer.limited.until);
    }
  }

  /** target（botSlots.next の候補）の枠で安いモデルを 1 回呼ぶ。null なら設定・bot の枠。上限なら { limited: { until } }（記録済み） */
  async function askSlot(bot, prompt, prefs, target) {
    const backendId = target?.backend ?? pulseBackendId(bot, prefs);
    const base = host.getBackend(backendId);
    if (!base) throw new Error(`pulse backend unavailable: ${backendId}`);
    const cwd = os.homedir();
    const own = target ? true : backendId === bot.backend;
    // 互換の接続先を選んだ bot は、心拍も同じ接続先で動く（アカウントは使わない）。引けない（消した・確認に失敗した等）ときは投げて止める（公式へ落とさない）
    const endpointId = own && base.capabilities?.compatEndpoints ? (target ? target.endpoint : bot.endpoint) ?? '' : '';
    const endpoint = endpointId && typeof host.endpointResolve === 'function' ? await host.endpointResolve(endpointId, backendId) : null;
    if (endpointId && !endpoint) throw new Error(`pulse endpoint unavailable: ${endpointId}`);
    const row = endpointId && typeof host.endpointRow === 'function' ? await host.endpointRow(endpointId) : null;
    const accountId = !endpointId && own && base.capabilities?.accounts ? (target ? target.account : bot.account) ?? '' : '';
    // アカウントを引けない（消した等）ときは、ログイン中の一覧へ落とさず、使えないバックエンドを受ける（下の resolveModel が断る。心拍は走らせない）
    const backend = accountId && typeof host.accountBackend === 'function'
      ? await host.accountBackend(base, accountId)
      : base;
    // 接続先では公式の既定（prefs）のモデル・段を持ち込まない
    // 候補の切り替えに乗るときは、Bot.pulse.model は bot 自身の backend の候補にだけ使い、ほかは候補のモデルから選ぶ
    const askedModel = (target && backendId !== bot.backend ? '' : bot.pulse?.model) || (endpointId ? '' : prefs.backends?.[backendId]?.model)
      || (!bot.pulse?.backend && !bot.memory?.backend && own ? (target ? target.model : bot.model) : undefined) || undefined;
    const model = await host.resolveModel(null, askedModel, backend, cwd, endpointId);
    const effort = await host.resolveEffort(null, (endpointId ? '' : prefs.backends?.[backendId]?.effort) || undefined, backend, model, cwd, row);
    const mode = narrowestMode(backend.modes());
    if (!mode) throw new Error(`pulse backend has no read-only mode: ${backendId}`);
    // 分離して呼べない backend では第2段を起動しない（恒常的なので、再試行しても同じ。journal 行も作らないで止める）
    if (typeof backend.internalTurn !== 'function' || !capabilityValue(backend.capabilities?.internalCall))
      throw Object.assign(new Error(`pulse backend cannot run isolated internal calls: ${backendId}`), { code: INTERNAL_UNAVAILABLE });
    // 実際に呼ぶ枠（安いモデル）。会話のターンと同じ記録（limitedSlots）に載せる
    const slot = { backend: backendId, model, account: accountId, endpoint: endpointId };
    // 断られた記録があっても枠を外さずに送る（記録の無い候補は botSlots.next が先に選ぶ。全部に記録があれば先頭へ送る）
    // 内部呼出し（Issue #180。会話も接続先の履歴も作らない）。
    // 心拍も bot のアカウントの枠で動く。bot 自身の backend（アカウントを選べるもの）で走るときだけ
    let out;
    try {
      out = await host.internalCall({ kind: 'pulse', backend: base, prompt, model, effort, mode, cwd, locale: locale(), botId: bot.id, accountId, ...(endpoint ? { endpoint } : {}),
        billing: botInternalBilling(bot), schema: BEAT_SCHEMA });
    } catch (e) {
      // 上限の印（backendLimit）は枠に記録して、次の候補へ進ませる（記録できない（解除時刻がもう過ぎている）ときは、ふつうの失敗）
      const limit = limitOf(e);
      const until = target && limit ? host.botSlots.limited({ ...slot, resetsAt: limit.resetsAt, window: limit.window }) : null;
      if (until != null) return { limited: { until } };
      e.internalCallAttempted = true;
      throw e;
    }
    if (out?.aborted) return { text: '', usage: out.usage ?? null, backend: backend.id, model, callId: out.callId, aborted: true, reason: out.reason };
    if (!out?.text) throw Object.assign(new Error('pulse: no answer'), { internalCallAttempted: true, usage: out?.usage ?? null });
    if (target) host.botSlots.passed(slot);
    return { text: out.text, usage: out.usage ?? null, backend: backend.id, model, callId: out.callId };
  }

  /** 対象スレッドに関係する、最近の自分の返事と賢いモデルの結果（束は小さく保つ）。DM への引き継ぎの結果も入れる */
  async function threadEvidence(bot, loops, seen, readThread) {
    const places = new Map();
    const add = (threadId, channelId) => { if (threadId && !places.has(threadId)) places.set(threadId, { threadId, channelId: channelId ?? null }); };
    for (const loop of loops) {
      const threadId = concernThread(loop);
      add(threadId, concernChannel(loop, threadId));
    }
    for (const e of seen) add(e.threadId, e.channelId);
    const ownPosts = [];
    for (const place of [...places.values()].slice(0, 5)) {
      const posts = (await readThread(place.threadId, place.channelId)).filter((p) => isOwnDone(p, bot.id))
        .sort((a, b) => b.at - a.at).slice(0, 2).reverse();
      for (const p of posts) ownPosts.push({ at: p.at, threadId: place.threadId, postId: p.id, authorKind: 'self', author: 'you', taint: p.taint, text: p.text });
    }
    const threadIds = new Set(places.keys());
    const inDm = (row) => Boolean(bot.dmChannelId) && row.meta?.channelId === bot.dmChannelId;
    const results = brain.tail(bot.id, 40).filter((row) => row.kind === 'result' && (threadIds.has(row.meta?.threadId) || inDm(row))).slice(-8);
    const tasks = threadIds.size ? host.threadTasks?.(bot.id, threadIds) ?? [] : [];
    tasks.sort((a, b) => a.updatedAt - b.updatedAt);
    return { tasks, ownPosts: ownPosts.sort((a, b) => a.at - b.at).slice(-8), results };
  }

  /**
   * 自分の最後の投稿（所属チャンネルと DM）と、その後に人・他の bot の返事があったか。
   * 場所は心拍の状態（lastPost）に持つので、前回より前のスレッドの投稿でも返事を確かめられる。返りの mark は次に覚える場所（消えていれば null）
   */
  async function lastPostOf(bot, { seen, state, readThread, channelNames }) {
    const found = [];
    if (state.lastPost?.postId) found.push(state.lastPost);
    for (const e of seen) if (e.authorKind === 'self' && !e.failed) found.push({ at: e.at, channelId: e.channelId, rootId: e.threadId, postId: e.postId });
    const dm = bot.dmChannelId ? await readThread(null, bot.dmChannelId) : [];
    for (const p of dm) if (isOwnDone(p, bot.id)) found.push({ at: p.at, channelId: bot.dmChannelId, rootId: p.threadId ?? p.id, postId: p.id });
    const mark = found.sort((a, b) => b.at - a.at)[0];
    if (!mark) return { lastPost: null, mark: null };
    const inDm = mark.channelId === bot.dmChannelId;
    const posts = inDm ? dm : await readThread(mark.rootId, mark.channelId);
    const post = posts.find((p) => p.id === mark.postId);
    if (!post || !isOwnDone(post, bot.id)) return { lastPost: null, mark: null };
    const rootId = post.threadId ?? post.id;
    // DM のほかのスレッドへの投稿は、この投稿への返事に数えない
    const reply = posts.filter((p) => (p.threadId ?? p.id) === rootId && p.at > post.at && fromOthers(p, bot.id)).sort((a, b) => a.at - b.at)[0];
    const name = inDm ? 'DM' : `#${channelNames.get(mark.channelId) ?? mark.channelId}`;
    return {
      lastPost: { at: post.at, where: rootId !== post.id ? `${name} > ${rootId}` : name, text: post.text, repliedAt: reply?.at ?? null, taint: post.taint ?? null },
      mark: { at: post.at, channelId: mark.channelId, rootId, postId: post.id },
    };
  }

  /** 前の自分から始めた引き継ぎと、その結果の行（賢いモデルが話した・黙った・失敗した） */
  function lastSelfOf(bot, state) {
    const self = state.selfHandoff;
    if (!Number.isFinite(self?.at)) return null;
    const result = brain.tail(bot.id, 60).findLast((row) => row.kind === 'result' && row.refs?.includes(String(self.actSeq))) ?? null;
    return { at: self.at, why: self.why ?? '', result, taint: self.taint ?? result?.taint ?? null };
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
      return { botId, ran: true, did: 'quiet', reason: 'noHome' };
    }
    const since = Math.max(state.cursorAt ?? at - every, enablement?.since() ?? 0);
    // 人が眠らせた bot: ［今すぐ］でも安いモデルを呼ばない。未読のカーソルは進めず残す（起こしたら読む）
    if (state.paused) {
      brain.append(bot.id, { kind: 'quiet', meta: { reason: 'paused' } });
      brain.setState(bot.id, { ...stamp, cursorAt: state.cursorAt ?? since, nextAt: at + every });
      return { botId, ran: true, did: 'quiet', reason: 'paused' };
    }
    const { events: seen, cursorTo, busyThreads, threadChannels, channelNames } = await collect(bot, since);
    // 新しい投稿・外から来た文の判定は、自分以外の出来事だけ（自分の投稿は束で「答え済みか」を見るための材料）
    const events = seen.filter((e) => e.authorKind !== 'self');
    const allLoops = openLoops(bot);
    const pages = new Map();
    // スレッドの投稿（根と返信）。threadId が無ければ、そのチャンネルの全部の投稿（DM への引き継ぎの場所・DM の最近の投稿）
    const readThread = async (threadId, channelId) => {
      if (!threadId) {
        if (!channelId) return [];
        const key = `channel:${channelId}`;
        if (!pages.has(key)) pages.set(key, await channels.callHistory(channelId).catch(() => []));
        return pages.get(key);
      }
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
    // 条件・時刻・期限の来た気がかり。時刻・期限は過ぎて最初の 1 回だけ数える（印は心拍の状態に持ち、気がかりを書き換えない。閉じた気がかりの印は捨てる）
    const timeFired = Object.fromEntries(Object.entries(state.timeFired ?? {}).filter(([id]) => allLoops.some((loop) => loop.id === id)));
    const woken = [];
    for (const loop of loops) {
      const fired = { ...(timeFired[loop.id] ?? {}) };
      const why = [];
      if (events.some((e) => wakeMatches(loop.wakeOn, e))) why.push('post');
      if (wakeDue(loop.wakeOn, at) && fired.wakeOn !== loop.wakeOn.at) { why.push('time'); fired.wakeOn = loop.wakeOn.at; }
      if (duePassed(loop, at) && fired.due !== loop.due) { why.push('due'); fired.due = loop.due; }
      if (!why.length) continue;
      woken.push({ id: loop.id, why });
      timeFired[loop.id] = fired;
    }
    // メインでないホストは、このホストのスレッドに見る物がある時だけ動く（何も無い時の心拍は、メインのホストの 1 台だけ）
    if (bot.onMainHost === false && !force && !events.length && !loops.length) {
      brain.setState(bot.id, { ...stamp, timeFired, cursorAt: cursorTo, nextAt: at + every });
      return { botId, ran: false, skipped: 'notMain' };
    }
    // 新しい投稿（人・他の bot。自分宛てでないもの。自分宛てはふつうの道で賢いモデルが起きる）。reason の名前 'human' は、人の投稿だけを数えていた頃のまま
    const newPosts = events.filter((e) => (e.authorKind === 'human' || e.authorKind === 'bot') && !e.toMe);
    const reason = force ? 'forced' : woken.length ? 'loop' : newPosts.length ? 'human' : loops.some(isOwnTurn) ? 'review' : 'beat';
    const meta = { reason, ...(woken.length ? { loop: woken[0].id } : {}), unread: events.length };

    // ② 安いモデル。何も無くても毎回呼ぶ（何もしないかは安いモデルが決める）
    const evidence = await threadEvidence(bot, loops, seen, readThread);
    const { lastPost, mark } = await lastPostOf(bot, { seen, state, readThread, channelNames });
    const lastSelf = lastSelfOf(bot, state);
    const common = { ...stamp, timeFired, lastPost: mark };
    const taint = [...seen, ...loops, ...evidence.ownPosts, ...evidence.results, lastPost, lastSelf].find((row) => row?.taint)?.taint ?? null;
    // 起きた理由が、外から来た文だけか（きっかけの投稿・条件に当たった気がかりのどちらも、外から来た文でない場合だけ「確かめる」を越えてよい）。
    // 投稿は人・他の bot のどちらでもよい（bot が外から来た文を読んで書いた投稿には、その taint が載る）
    const cleanTrigger = events.some((e) => !e.taint && (e.authorKind === 'human' || e.authorKind === 'bot'))
      || woken.some((w) => !loops.find((l) => l.id === w.id)?.taint);
    const latest = new Map();
    for (const task of evidence.tasks) latest.set(task.threadId, task.updatedAt);
    for (const row of seen) {
      const thread = row.threadId;
      if (thread) latest.set(thread, Math.max(latest.get(thread) ?? 0, row.at));
    }
    const shownTasks = new Set();
    const shownAt = Object.fromEntries(allLoops.map(l => [l.id, state.shownAt?.[l.id] ?? 0]));
    const prompt = beatPrompt({ bot, locale: locale(), now: at, manual: force, events: seen, loops, woken,
      ownPosts: evidence.ownPosts, results: evidence.results, tasks: evidence.tasks, shownTasks, shownAt, lastPost, lastSelf });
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
    if (!current()) return skipped;
    // どの候補も上限で止まっている: 失敗の指数の待ちにせず、一番早い解除の時刻まで心拍を休ませる（上限が解けるまで呼んでも同じ）
    if (answered.deferred) return limited(bot, { state, at, common, meta, cursor: state.cursorAt ?? since, until: answered.deferred.until });
    // 中止は失敗として間隔を伸ばす。結果は採用しない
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
      const posts = [...seen, ...evidence.ownPosts];
      const loopOps = [];
      for (const op of parsed.loops) {
        const task = op.taskId && evidence.tasks.find(t => t.taskId === op.taskId && shownTasks.has(t.taskId));
        if (op.taskId && !task) continue;
        const event = op.sourcePostId && posts.find(e => e.postId === op.sourcePostId);
        const threadId = event?.threadId ?? task?.threadId ?? op.wakeOn?.thread;
        // 心拍の「返事待ち」は自由文。明示的な質問が裏付けになる場合だけ拾う。
        if (['add', 'update'].includes(op.op) && /(?:返事|回答|返信|返答)(?:を待|待ち)|waiting for (?:a |the )?(?:reply|response|answer)/iu.test(op.text ?? '')) {
          const source = event || posts.findLast(e => e.threadId === threadId && e.authorKind === 'self');
          if (!/[?？]/u.test(source?.text ?? '')) continue;
        }
        const source = event ? { kind: 'post', channelId: event.channelId, threadId, postId: event.postId }
          : task ? { kind: 'task', threadId } : null;
        loopOps.push(source ? { ...op, sources: [source] } : op);
      }
      const activity = loop => Math.max(latest.get(concernThread(loop)) ?? 0, woken.some(w => w.id === loop.id) ? at : 0,
        ...evidence.results.filter(row => row.meta?.threadId === concernThread(loop)).map(row => row.at));
      ({ applied } = brain.applyLoops(bot.id, loopOps, { taint, activity, locale: locale(), workNotesVersion: WORK_NOTES_VERSION }));
    }
    const nextAt = parsed.do === 'sleep' ? at + Math.min(PULSE_CEIL_MS, Math.max(every * 3, 30 * 60_000)) : at + every;
    brain.setState(bot.id, { ...common, shownAt, cursorAt: cursorTo, nextAt, failures: 0 });

    // ⑧ 賢いモデルへの引き継ぎ（確かめる・話す）。この回に足した気がかりも、次回以降の引き継ぎ直しを抑える対象にする
    if (parsed.do === 'act' && parsed.handoff) {
      const currentLoops = openLoops(bot);
      pages.clear(); // モデルを待つ間にスレッドの状態が変わる
      await handOff(bot, parsed, { taint, taintOnly: Boolean(taint) && !cleanTrigger, at, force,
        loops: currentLoops, latest, woken, applied, events, readThread, isBusy });
    }
    return { botId, ran: true, reason, did: parsed.do, seq };
  }

  /** 失敗（安いモデルの失敗・読めない返事）。カーソルは進めず、間隔を伸ばして次へ（毎回の失敗でモデルを呼び続けない） */
  function failed(bot, { state, at, every, cursor, common, meta, message, tokens = null }) {
    const failures = (state.failures ?? 0) + 1;
    brain.append(bot.id, { kind: 'quiet', tokens, meta: { ...meta, reason: 'error', error: clip(message, 160) } });
    brain.setState(bot.id, { ...common, cursorAt: cursor, nextAt: at + Math.min(PULSE_CEIL_MS, every * 2 ** Math.min(failures, FAIL_BACKOFF_MAX)), failures });
    return { botId: bot.id, ran: true, reason: meta.reason, did: 'error', error: message };
  }

  /**
   * 全部の候補が使用量の上限で止まっている。カーソルは進めず、次の心拍を一番早い解除の時刻（until）にする（失敗の回数は増やさない）。
   * 理由 'limited' と解除の時刻を brain の流れに残す
   */
  function limited(bot, { state, at, common, meta, cursor, until }) {
    brain.append(bot.id, { kind: 'quiet', meta: { ...meta, reason: 'limited', until } });
    brain.setState(bot.id, { ...common, cursorAt: cursor, nextAt: Math.max(until, at), failures: state.failures ?? 0 });
    return { botId: bot.id, ran: true, reason: meta.reason, did: 'limited', until };
  }

  /** 恒常的な理由（内部呼出しに対応できない backend 等。Issue #180）。再試行しても同じなので、理由を brain の流れに残して心拍を止める（再試行しない） */
  function stopped(bot, { state, common, meta, cursor, message }) {
    brain.append(bot.id, { kind: 'quiet', meta: { ...meta, reason: 'internalUnavailable', error: clip(message, 160) } });
    // paused で止める（［起こす］で人がやり直せる。眠らせると同じ停止の形なので、状態の表示・再開の口は既存のまま）
    brain.setState(bot.id, { ...common, cursorAt: cursor, paused: true, failures: state.failures ?? 0 });
    return { botId: bot.id, ran: true, reason: 'internalUnavailable', did: 'stopped', error: message };
  }

  async function handOff(bot, parsed, { taint, taintOnly, at, force, loops, latest, woken, applied, events, readThread, isBusy }) {
    const l = locale();
    const requestedThread = parsed.handoff.where ?? null;
    const referenced = new Set([...parsed.refs, ...applied.map((item) => item.id)]);
    const wokenIds = new Set(woken.map((w) => w.id));
    const triggering = loops.filter((loop) => referenced.has(loop.id) || referenced.has(loop.todoId)
      || (requestedThread ? concernThread(loop) === requestedThread : loop.id === woken[0]?.id));
    const where = requestedThread ?? (triggering.length === 1 ? concernThread(triggering[0]) : null);
    const state = brain.state(bot.id);
    const previous = state.loopHandoffs ?? {};
    const skip = (reason, loop) => brain.append(bot.id, { kind: 'quiet', taint,
      meta: { reason, ...(loop ? { loop: loop.id } : {}), ...(where ? { where } : {}), workNotesVersion: WORK_NOTES_VERSION } });
    // 同じ気がかりは、同じ場所（スレッド。DM への引き継ぎなら DM の全体）で投稿や委譲が動くまで引き継ぎ直さない
    for (const loop of triggering) {
      const last = Object.hasOwn(previous, loop.id) ? previous[loop.id] : null;
      const threadId = concernThread(loop) ?? last?.threadId ?? where;
      const channelId = concernChannel(loop, threadId) ?? last?.channelId;
      if (await isBusy(threadId, channelId)) { skip('handoffBusy', loop); return; }
      const lastActivity = Math.max(latest.get(threadId) ?? 0, ...(await readThread(threadId, channelId))
        .filter(post => fromOthers(post, bot.id) || isOwnDone(post, bot.id)).map(post => post.at));
      if (last && lastActivity <= last.at) {
        skip('handoffSuppressed', loop);
        return;
      }
    }
    // 自分から始めた引き継ぎ（人の［今すぐ］でも、条件・時刻の来た気がかりでも、自分の番の気がかりでも、この件に関係する新しい投稿でもない）は、
    // 前の自分から始めた引き継ぎから SELF_HANDOFF_GAP_MS 空ける。返事の無い呼びかけの繰り返しを、② の判断に関わらず抑える固い下限（これ 1 つだけ）
    // 自分宛ての投稿はふつうの返事の道で答えるので、関係する新しい投稿に数えない
    const related = (e) => (e.authorKind === 'human' || e.authorKind === 'bot') && !e.toMe
      && ((where && e.threadId === where) || triggering.some((loop) => e.threadId === concernThread(loop) || wakeMatches(loop.wakeOn, e)));
    const selfStarted = !force && !triggering.some((loop) => wokenIds.has(loop.id) || isOwnTurn(loop)) && !events.some(related);
    if (selfStarted && Number.isFinite(state.selfHandoff?.at) && now() - state.selfHandoff.at < SELF_HANDOFF_GAP_MS) {
      skip('selfHandoffGap');
      return;
    }
    if (await isBusy(where) || !where && dispatch.threadBusy?.({ botId: bot.id, channelId: bot.dmChannelId })) {
      skip('handoffBusy');
      return;
    }
    const act = brain.append(bot.id, { kind: 'act', refs: parsed.refs, taint, meta: { workNotesVersion: WORK_NOTES_VERSION, where, ...(taintOnly ? { taintOnly: true } : {}), ...(selfStarted ? { selfStarted: true } : {}) } });
    const handoffShown = Object.fromEntries(loops.map(loop => [loop.id, state.handoffShown?.[loop.id] ?? 0]));
    const text = handoffText({ shownAt: handoffShown, locale: l, now: at, why: parsed.handoff.why, loops: triggering, taintOnly });
    const result = await dispatch.handoff({ botId: bot.id, why: parsed.handoff.why, where, text, actSeq: act.seq, taint, createdAt: act.at })
      .catch((e) => ({ ok: false, reason: errText(e) }));
    if (!result?.ok) {
      brain.append(bot.id, { kind: 'result', text: agentT(l, 'brain.line.handoffFailed', { reason: result?.reason ?? '' }), refs: [String(act.seq)], taint });
      return;
    }
    const patch = { handoffShown };
    if (triggering.length) {
      const next = Object.fromEntries(loops.filter((loop) => Object.hasOwn(previous, loop.id)).map((loop) => [loop.id, previous[loop.id]]));
      for (const loop of triggering) next[loop.id] = { at: act.at, threadId: concernThread(loop) ?? result.threadId ?? where, channelId: result.channelId };
      patch.loopHandoffs = next;
    }
    if (selfStarted) patch.selfHandoff = { at: act.at, actSeq: act.seq, why: clip(parsed.handoff.why, 160), ...(taint ? { taint } : {}) };
    if (Object.keys(patch).length) brain.setState(bot.id, patch);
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
      // 気がかりの時刻（wakeOn.at・due）が次の心拍より前なら、そこへ前倒しする（前の心拍から下限の後より早くはしない）
      let nextAt = state.nextAt;
      const loopAt = nextLoopTime(openLoops(bot), state.timeFired);
      if (loopAt !== null) {
        const soonest = Math.max(loopAt, (state.lastBeatAt ?? 0) + floorMs);
        if (soonest < nextAt) { nextAt = soonest; brain.setState(bot.id, { nextAt }); }
      }
      // PC が止まっていた間に溜まった心拍は、最新の 1 回だけ（nextAt を 1 回進めるだけで、溜まった分は走らない）
      if (nextAt <= at && !running.has(bot.id)) await enqueue(() => beat(bot.id));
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
        if (!openLoops(bot).some((l) => wakeMatches(l.wakeOn, event))) continue;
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
