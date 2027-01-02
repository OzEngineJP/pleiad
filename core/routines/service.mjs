// ルーティン（P2 の R1）。core/ops/routines.mjs の handler は `ctx.routines` としてこれを呼ぶ。
// 形の正本は core/channels/types.mjs の Routine。式・次の発火・イベントの選び方・1 回の実行は core/routines/{cron,schedule,events,runner}.mjs、保存は store.mjs（定義は正本の置き場、このホストだけの物は <data>/routines.host.json）。
//
// createRoutineService({ dataDir, places, hostId, isThisHost, channels, bots, dispatch, host, emit, now, clock }) → RoutineService
//   emit  … routinesChanged（{ routine? , removed? }）を出す
//   clock … { now, setTimer, clearTimer }（既定は core/routines/clock.mjs。テストは tests/lib/routines-clock-loader.mjs で差し替える）。now を渡すと時刻だけ差し替わる
//
// RoutineService（author は types.mjs の Author）:
//   start(): Promise<void>                … 保存を読み、Pleiad が止まって終わりを記録できなかった実行を stopped にし、有効なルーティンを予約する。
//                                           止まっていた間に過ぎた予定は、最新の 1 回だけ走らせる（根の投稿に routine.missed）
//   stop(): void
//   placeChanged(marks|null): void        … 正本が変わった（自分の書き込みでも、ほかのホストの書き込みでも）。予約し直し、routinesChanged を出す
//   list(): Promise<(Routine & { nextAt: number|null })[]>・get({ routineId }): Promise<(Routine & { nextAt })|null>
//   workspaceOf(routine): Promise<string|null>   … ルーティンのワークスペース（動かす bot の持ち主。plain なら投稿先のチャンネルの持ち主。個人は null）。関所と、イベントのトリガが使う
//   create(input, author) / update({ routineId, ...patch }, author) / pause / resume / remove({ routineId }, author)
//   planUpdate(input): Promise<{ routine, next, loosens, reasons, rows }>   … update の検査と、承認カードに出す前後。riskOf・confirm・update が同じ結果を使う
//   planCreate(input): Promise<{ mode, label, loosens }>                    … create が作るルーティンのモードと、弱くないか（承認カードに出す）
//   run({ routineId, dryRun? }, author): Promise<{ postId: string|null, runId: string, ... }>   … 一時停止中でも手では走らせられる。dryRun は使い捨ての会話を計画のモードで走らせ、走り終えるまで待って
//                                         { postId: null, runId, sessionId, mode, state, summary?, dryRun: true } を返す（投稿しない）
//   fire(routineId, { source, note? }): Promise<...>                         … 外から起こす入口（webhook が使う）
//   rotateSecret({ routineId }): Promise<{ secret }>                         … 秘密を作り直して一度だけ返す（人の画面だけ）
//   onPermission(card, phase) / onSessionDone(sessionId, outcome) / onTurnEnd(turn, end)   … bots-host のつなぎ目から
//   noticeQuiet({ channelId, threadId, kind, routineId? }): Promise<boolean>   … 実行のスレッドの知らせを、ルーティンの notify で止めるか（core/routines/notice.mjs）。
//                                         routineId を省くと根の投稿の routine から引く。ルーティンのスレッドでない・読めなければ false（知らせを止めない）
//
// 動かすのは、定義の hostId がこのホストのルーティンだけ（予約・取りこぼし・イベント・webhook・手での実行のどれも）。
// 定義（hostId も）はどのホストからでも直せる。hostId を替えた時刻（movedAt）より前の予定は、新しいホストも数えない。
// 予約: ルーティンごとにタイマー 1 本。発火の時刻は baselineOf（作った・再開した・トリガを変えた・ホストを替えた・前に動いた時刻のうち、いちばん後ろ）から nextFireAt で決める。
// 発火のたびに armedAt を今にして次を予約してから走らせる（走るのが遅くても次の予約が遅れない）。
// 予約は、起動・正本の変化・ホストの id の変化から重なって来る。予定の分を動かすのは fireDue だけで、store.claim を取れた 1 回だけが走らせる。
import path from 'node:path';
import crypto from 'node:crypto';
import { createSecretStore, defaultCipher } from '../secret-store.mjs';
import { agentT } from '../i18n.mjs';
import { newId } from '../channels/types.mjs';
import { strongerMode, looserThanDefault } from '../bots/approval.mjs';
import { carryModeCautious, knownMode } from '../modes.mjs';
import { clock as defaultClock } from './clock.mjs';
import { createRoutineStore, RoutineStoreError, nameProblem, promptProblem, timeoutProblem, APPROVAL_TIMEOUT_DEFAULT_MIN, ROUTINE_NOTIFY, ROUTINE_NOTIFY_DEFAULT } from './store.mjs';
import { routineNoticeQuiet } from './notice.mjs';
import { validateTrigger, TriggerError, isTimed, nextFireAt, firesPerWeek, zoneOf, withZone } from '../../web/channels/routine-schedule.mjs';
import { eventOfOutcome, fromBotSide, matchingRoutines } from './events.mjs';
import { createRunner, RunnerError } from './runner.mjs';
import { routineWorkspaceId } from './workspace.mjs';

import { MAX_TIMER_MS } from '../timer-limit.mjs';

// i18n-dynamic: agent:routine.event.
const log = (...a) => console.error('  routines:', ...a);
const errText = (e) => String(e?.message ?? e);

/** code: INVALID（params.detail に理由）・ROUTINE_NOT_FOUND・ROUTINE_OTHER_HOST・BOT_NOT_FOUND・CHANNEL_NOT_FOUND・CHANNEL_ARCHIVED。ops が OpError にする（辞書 agent:ops.errors.<code>） */
export class RoutineError extends Error {
  constructor(code, params = {}, message) {
    super(message ?? `${code} ${JSON.stringify(params)}`);
    this.name = 'RoutineError';
    this.code = code;
    this.params = params;
  }
}
const invalid = (detail) => new RoutineError('INVALID', { detail }, `INVALID ${detail}`);

/** トリガの 1 行の言い方（承認カード・記録用。言語を持たない短い印） */
export function describeTrigger(trigger) {
  const zone = trigger?.timeZone ? ` (${trigger.timeZone})` : '';
  switch (trigger?.kind) {
    case 'daily': return `daily ${trigger.at}${trigger.weekdaysOnly ? ' weekdays' : ''}${zone}`;
    case 'weekly': return `weekly ${trigger.days.join(',')} ${trigger.at}${zone}`;
    case 'interval': return `every ${trigger.minutes} min${trigger.window ? ` ${trigger.window.from}-${trigger.window.to}${zone}` : ''}`;
    case 'cron': return `cron ${trigger.expr}${zone}`;
    case 'event': return `on ${trigger.on} (${trigger.scope === 'all' ? 'all conversations' : `${trigger.scope.sessionIds.length} conversation(s)`})`;
    case 'webhook': return 'webhook';
    default: return String(trigger?.kind ?? '');
  }
}

const clip = (s, n = 80) => { const a = [...String(s ?? '').replace(/\s+/g, ' ').trim()]; return a.length > n ? `${a.slice(0, n - 1).join('')}…` : a.join(''); };

export function createRoutineService({ dataDir = '', places, hostId, isThisHost, channels, bots, dispatch, host, emit = () => {}, now, clock }) {
  const clk = clock ?? (now ? { ...defaultClock, now } : defaultClock);
  const store = createRoutineStore({ dataDir, places, hostId, isThisHost });
  const secrets = createSecretStore({ file: path.join(dataDir, 'webhook-secrets.json'), cipher: defaultCipher() });
  const timers = new Map();       // routineId → { handle, at }
  let closed = true;
  let startedAt = 0;              // これより前の予定は、Pleiad が止まっていた間の分
  let retryStart;
  const locale = () => host?.currentLocale?.() ?? 'ja';

  const gate = host?.botEnablement;
  const enabled = () => gate?.enabled() ?? true;
  // movedAt も見る: 前に動かしていたホストへ戻すと、そこに残る古い armedAt から、替えていた間の分を数えてしまう
  const baselineOf = (r) => Math.max(r.armedAt ?? r.createdAt ?? 0, r.last?.at ?? 0, r.movedAt ?? 0, gate?.since() ?? 0);
  // timeZone: トリガの時刻を読む時刻帯（持たない昔のルーティンはこのホストの OS の時刻帯）。画面が「次は …」を同じ時刻帯で数えるために返す
  const withNext = (r) => ({
    ...r,
    // ほかのホストが最後に動かした時刻は分からないので、今から数える
    nextAt: !enabled() || r.paused || !isTimed(r.trigger) ? null : nextFireAt(r.trigger, store.isOwn(r) ? baselineOf(r) : clk.now()),
    timeZone: isTimed(r.trigger) ? zoneOf(r.trigger) : null,
    runsHere: store.isOwn(r),
  });
  const send = (event) => { try { emit(event); } catch (e) { log('emit failed:', errText(e)); } };
  const changed = (r) => send({ type: 'routinesChanged', routine: withNext(r) });

  /** ストアの失敗を ops が扱える RoutineError にする */
  const wrap = async (fn) => {
    try { return await fn(); }
    catch (e) {
      if (e instanceof RoutineStoreError && e.code === 'ROUTINE_NOT_FOUND') throw new RoutineError('ROUTINE_NOT_FOUND', { id: e.id ?? '' });
      throw e;
    }
  };
  const need = (routineId) => {
    const r = typeof routineId === 'string' ? store.get(routineId) : null;
    if (!r) throw new RoutineError('ROUTINE_NOT_FOUND', { id: String(routineId) });
    return r;
  };
  /** 動かす・webhook の秘密を作るのは、定義の hostId のホストだけ */
  const needOwn = (routineId) => {
    const r = need(routineId);
    if (!store.isOwn(r)) throw new RoutineError('ROUTINE_OTHER_HOST', { id: r.id });
    return r;
  };
  const ownRoutines = () => store.list().filter(store.isOwn);

  /** runsHere: このホストで動かすルーティンの bot か。ほかのホストで動かす物を、このホストで使えないエージェントを理由に断らない */
  async function needBot(botId, runsHere = true) {
    const bot = typeof botId === 'string' && botId ? await bots.get({ botId }).catch(() => null) : null;
    if (!bot || bot.deletionPending) throw new RoutineError('BOT_NOT_FOUND', { id: String(botId) });
    if (runsHere) host.assertBackendAllowed?.(bot.backend);
    return bot;
  }
  async function needChannel(channelId) {
    const channel = typeof channelId === 'string' && channelId ? await channels.get({ channelId }).catch(() => null) : null;
    if (!channel) throw new RoutineError('CHANNEL_NOT_FOUND', { id: String(channelId) });
    if (channel.archivedAt) throw new RoutineError('CHANNEL_ARCHIVED', { id: channel.id });
    if (channel.kind !== 'channel') throw invalid('channelId: a routine posts to a channel, not to a DM');
    return channel;
  }
  /** bot の先頭の候補の backend が持つ承認モードの表（modes() の宣言）。引けなければ null */
  const modesOf = async (bot) => (await host.modeSource(bot.backend))?.modes() ?? null;

  async function resolveMode(bot, mode) {
    const modes = await modesOf(bot);
    if (mode === undefined || mode === null || mode === '') {
      const approval = await bots.approvalOf?.({ botId: bot.id });
      return approval?.mode ?? bot.mode ?? '';
    }
    if (modes && !modes[mode]) throw invalid(`mode: unknown for ${bot.backend}: ${mode}`);
    return String(mode);
  }

  // ------------------------------------------------------------ 実行

  /** Routine.last への書き込み（runner が呼ぶ） */
  async function record(routineId, patch) {
    try {
      if (!store.get(routineId)) return;
      const updated = await store.setLast(routineId, (last) => {
        if (patch.at !== undefined) return { at: patch.at, runId: patch.runId, state: patch.state, ...(patch.postId ? { postId: patch.postId } : {}) };
        return last?.runId === patch.runId ? { ...last, state: patch.state } : null;
      });
      if (updated) changed(updated);
    } catch (e) { log('could not record a run:', errText(e)); }
  }

  const runner = createRunner({ channels, bots, dispatch, host, clock: clk, record, agentT });

  const eventNote = (on, title) => agentT(locale(), `routine.event.${on}`, { title: clip(title || '', 60) || agentT(locale(), 'routine.event.untitled') });

  // ------------------------------------------------------------ 予約

  function disarm(routineId) {
    const slot = timers.get(routineId);
    if (slot) { clk.clearTimer(slot.handle); timers.delete(routineId); }
  }

  function arm(routineId) {
    disarm(routineId);
    if (closed || !enabled()) return;
    const r = store.get(routineId);
    if (!r || !store.isOwn(r) || r.paused || !isTimed(r.trigger)) return;
    const at = nextFireAt(r.trigger, baselineOf(r));
    if (at === null) return;
    const delay = at - clk.now();
    if (delay <= 0) { fireDue(routineId, at); return; }
    const handle = clk.setTimer(() => {
      timers.delete(routineId);
      if (clk.now() < at) arm(routineId);    // 長い待ちの途中・時計のずれ。もう一度予約する
      else fireDue(routineId, at);
    }, Math.min(delay, MAX_TIMER_MS));
    timers.set(routineId, { handle, at });
  }

  /** 時刻が来た at の分を動かす。ほかがもう取っていれば何もしない（次の予約も、取った側がする） */
  function fireDue(routineId, at) {
    if (closed || !enabled() || at < (gate?.since() ?? 0)) return;
    const r = store.get(routineId);
    if (!r || !store.isOwn(r) || r.paused || !isTimed(r.trigger)) return;
    store.claim(routineId, at, clk.now())
      .then((cur) => {
        if (!cur) return;
        arm(routineId);
        changed(cur);
        if (at >= (gate?.since() ?? 0)) return runner.run(cur, at <= startedAt ? { source: 'missed', missed: true } : { source: 'schedule' });
      })
      .catch((e) => log(`could not run ${r.name}:`, errText(e)));
  }

  // ------------------------------------------------------------ 正本の変化

  const applying = new Map();   // routineId → 反映の約束（操作は、反映まで終えてから返す）
  function apply(routineId) {
    const task = (async () => {
      const r = store.get(routineId);
      if (!r) {
        disarm(routineId);
        await store.forget(routineId);
        send({ type: 'routinesChanged', removed: routineId });
        return;
      }
      if (store.isOwn(r)) await store.adopt(routineId, clk.now());
      arm(routineId);
      changed(store.get(routineId) ?? r);
    })().catch((e) => log('could not apply a change:', errText(e))).finally(() => { if (applying.get(routineId) === task) applying.delete(routineId); });
    applying.set(routineId, task);
  }
  const applied = async (routineId) => { await applying.get(routineId); return withNext(need(routineId)); };

  // ------------------------------------------------------------ 検査

  function checkTrigger(trigger) {
    try { return validateTrigger(trigger); }
    catch (e) { if (e instanceof TriggerError) throw invalid(`trigger: ${e.detail}`); throw e; }
  }

  /** 頻度を上げる・対象を広げる向きか。from → to のトリガ */
  function triggerLoosens(from, to) {
    const reasons = [];
    const before = isTimed(from) ? firesPerWeek(from) : Infinity;   // 出来事・webhook は回数に上限が無い
    const after = isTimed(to) ? firesPerWeek(to) : Infinity;
    if (after > before) reasons.push('frequency');
    if (from.kind === 'event' && to.kind === 'event') {
      const fromAll = from.scope === 'all', toAll = to.scope === 'all';
      if (!fromAll && (toAll || to.scope.sessionIds.some((id) => !from.scope.sessionIds.includes(id)))) reasons.push('scope');
    }
    return reasons;
  }

  async function planCreate(input = {}) {
    await gate?.requireEnabled();
    const bot = await needBot(input.botId);
    const mode = await resolveMode(bot, input.mode);
    const entry = (await modesOf(bot))?.[mode];
    return { mode, label: entry?.label ?? mode, loosens: entry ? looserThanDefault(entry) : false };
  }

  async function planUpdate(input) {
    const cur = need(input?.routineId);
    const next = { ...cur };
    const rows = [];
    const reasons = [];
    const change = (path_, before, after) => rows.push({ path: path_, before, after });
    if (input.name !== undefined && input.name.trim() !== cur.name) {
      const p = nameProblem(input.name); if (p) throw invalid(p);
      next.name = input.name.trim(); change('name', cur.name, next.name);
    }
    // このホストの id は 1 つに揃えて残す（画面が使う id は、リモートを切ると変わる）
    const target = input.hostId === undefined || (store.isOwn(cur) && store.isOwn(input)) ? cur.hostId : store.isOwn(input) ? hostId() : input.hostId;
    if (target !== cur.hostId) {
      next.hostId = target; next.movedAt = clk.now(); change('host', cur.hostId, next.hostId);
    }
    let bot = await bots.get({ botId: cur.botId }).catch(() => null);   // 消えた bot のルーティンも、名前などは直せる
    if (input.botId !== undefined && input.botId !== cur.botId) {
      bot = await needBot(input.botId, store.isOwn(next));
      next.botId = bot.id; change('bot', cur.botId, bot.id);
    } else if (bot && next.hostId !== cur.hostId && store.isOwn(next)) host.assertBackendAllowed?.(bot.backend);
    if (input.channelId !== undefined && input.channelId !== cur.channelId) {
      const channel = await needChannel(input.channelId);
      next.channelId = channel.id; change('channel', cur.channelId, channel.id);
    }
    if (input.prompt !== undefined && input.prompt !== cur.prompt) {
      const p = promptProblem(input.prompt); if (p) throw invalid(p);
      next.prompt = input.prompt; change('prompt', clip(cur.prompt), clip(input.prompt));
    }
    if (input.trigger !== undefined) {
      const trigger = checkTrigger(input.trigger?.kind === 'webhook' ? { kind: 'webhook', hookId: cur.trigger.kind === 'webhook' ? cur.trigger.hookId : newId('hook', clk.now()) } : input.trigger);
      // 時刻帯を言わない直しは、今の時刻帯のまま（言わなかったからといって、ホストの OS の時刻帯へ戻さない）
      if (isTimed(trigger) && !trigger.timeZone && cur.trigger.timeZone) trigger.timeZone = cur.trigger.timeZone;
      // 比べるのは時刻帯を明示した形どうし（時刻帯を持たない昔のルーティンは、ホストの時刻帯で動いているので、同じ内容なら変更ではない）
      if (describeTrigger(withZone(trigger)) !== describeTrigger(withZone(cur.trigger))) {
        next.trigger = trigger; change('trigger', describeTrigger(cur.trigger), describeTrigger(trigger));
        reasons.push(...triggerLoosens(cur.trigger, trigger));
      }
    }
    if (input.approvalTimeoutMin !== undefined && input.approvalTimeoutMin !== cur.approvalTimeoutMin) {
      const p = timeoutProblem(input.approvalTimeoutMin); if (p) throw invalid(p);
      next.approvalTimeoutMin = input.approvalTimeoutMin; change('approvalTimeoutMin', String(cur.approvalTimeoutMin), String(input.approvalTimeoutMin));
    }
    if (input.notify !== undefined && input.notify !== cur.notify) {
      if (!ROUTINE_NOTIFY.includes(input.notify)) throw invalid(`notify: one of ${ROUTINE_NOTIFY.join(', ')}`);
      next.notify = input.notify; change('notify', cur.notify, input.notify);
    }
    // モード: 担当 bot を替えたときは、保存した強さを新しいエージェントの語彙で写す。明示した mode はそのまま確かめる
    if (bot) {
      const modes = await modesOf(bot);
      const switched = input.botId !== undefined && input.botId !== cur.botId;
      const curBot = switched ? await bots.get({ botId: cur.botId }).catch(() => null) : bot;
      const fromModes = curBot ? await modesOf(curBot) : null;
      let mode = next.mode;
      const sourceMode = fromModes ? knownMode(fromModes, cur.mode) ?? cur.mode : null;
      let was = sourceMode ? fromModes?.[sourceMode] : null;
      if (input.mode !== undefined && input.mode !== '') mode = await resolveMode(bot, input.mode);
      else if (switched && modes) {
        if (!fromModes) {
          // 元の bot ・エージェントを引けないときは強さが分からないので、付け替え先の bot のモードにそろえる
          mode = await resolveMode(bot, '');
          was = null;
        } else {
          const carried = carryModeCautious({ fromModes, fromMode: cur.mode, toModes: modes });
          mode = carried.mode ?? await resolveMode(bot, '');
          was = carried.fromEntry ?? was;
        }
      } else if (modes && !modes[mode]) mode = await resolveMode(bot, '');
      const now_ = modes?.[mode];
      const stronger = now_ && (!was || strongerMode(now_, was));
      next.mode = mode;
      if (mode !== cur.mode || stronger) change('mode', was?.label ?? cur.mode, now_?.label ?? mode);
      if (stronger) reasons.push('mode');
    }
    return { routine: cur, next, loosens: reasons.length > 0, reasons, rows };
  }

  // ------------------------------------------------------------ イベント

  async function fireEvent(on, sessionId) {
    if (closed || !sessionId || !await (gate?.allowed() ?? true)) return;
    const generation = gate?.generation();
    const meta = await host?.store?.get?.(sessionId).catch(() => null);
    if (!meta || meta.delegation || fromBotSide(meta.bot) || generation !== gate?.generation()) return;
    // ルーティンと同じワークスペースの会話だけを対象にする（scope: 'all' でも、ほかのワークスペースの会話の完了では動かない）
    const candidates = matchingRoutines(ownRoutines(), { on, sessionId });
    if (!candidates.length) return;
    const sessionWorkspace = (await Promise.resolve(host?.sessionWorkspaceId?.(sessionId)).catch(() => null)) ?? null;
    const owners = new Map();
    for (const r of candidates) owners.set(r.id, await workspaceOf(r));
    const targets = matchingRoutines(candidates, { on, sessionId, sessionWorkspace, routineWorkspace: (r) => owners.get(r.id) ?? null });
    for (const r of targets) {
      runner.run(r, { source: 'event', note: eventNote(on, meta.title) }).catch((e) => log(`could not run ${r.name}:`, errText(e)));
    }
  }

  /** ルーティンのワークスペース（動かす bot の持ち主。plain なら投稿先のチャンネルの持ち主。個人は null。core/routines/workspace.mjs） */
  const workspaceOf = (routine) => routineWorkspaceId(routine, {
    bot: (id) => bots.get({ botId: id }),
    channelWorkspace: (id) => channels.workspaceOf?.(id),
  });

  // ------------------------------------------------------------ サービス

  let recovery;
  const service = {
    dataDir, channels, bots, dispatch, host, emit, runner,

    recover() {
      return recovery ??= (async () => {
        try { await store.load(); }
        catch (e) { log('routines.host.json could not be loaded; routines are off until it is fixed:', errText(e)); return false; }
        for (const r of store.list()) {
          if (store.isOwn(r)) await store.adopt(r.id).catch((e) => log('could not read the schedule again:', errText(e)));
          // 走らせた後で、動かすホストを替えられた物も、このホストの実行は終わらせる
          await runner.restoreRun(r).catch((e) => log('could not recover a run:', errText(e)));
          await runner.settleLost(r).catch((e) => log('could not settle a run that was cut off:', errText(e)));
        }
        return true;
      })();
    },

    async start() {
      closed = false;
      startedAt = clk.now();
      runner.open();
      if (!await service.recover()) return;
      try { await gate?.load(); }
      catch {
        if (!closed) retryStart = clk.setTimer(() => {
          retryStart = null;
          if (!closed) void service.start();
        }, 5000);
        return;
      }
      if (closed || !enabled()) return;
      for (const r of ownRoutines()) if (!timers.has(r.id)) arm(r.id);
    },

    rearm() {
      for (const r of store.list()) { arm(r.id); changed(r); }
    },

    stop() {
      closed = true;
      if (retryStart != null) clk.clearTimer(retryStart);
      retryStart = null;
      for (const id of [...timers.keys()]) disarm(id);
      runner.stop();
    },

    placeChanged(marks) {
      if (marks) {
        for (const { kind, id } of marks) if (kind === 'routine') apply(id);
        return;
      }
      // つなぎ先が替わった。前のつなぎ先のルーティンは消えたのではないので、最後に動いた時刻は捨てない
      for (const id of [...timers.keys()]) if (!store.get(id)) disarm(id);
      for (const r of store.list()) apply(r.id);
    },

    workspaceOf,
    loadSnapshot: store.loadSnapshot,

    async list() { return store.list().map(withNext); },
    async get({ routineId }) { const r = store.get(routineId); return r ? withNext(r) : null; },

    planCreate,
    planUpdate,

    async create(input, author) {
      await gate?.requireEnabled();
      const name = String(input?.name ?? '');
      const problem = nameProblem(name) ?? promptProblem(input?.prompt) ?? (input?.approvalTimeoutMin === undefined ? null : timeoutProblem(input.approvalTimeoutMin))
        ?? (input?.notify === undefined || ROUTINE_NOTIFY.includes(input.notify) ? null : `notify: one of ${ROUTINE_NOTIFY.join(', ')}`);
      if (problem) throw invalid(problem);
      const trigger = checkTrigger(input?.trigger?.kind === 'webhook' ? { kind: 'webhook', hookId: newId('hook', clk.now()) } : input?.trigger);
      const bot = await needBot(input?.botId);
      const channel = await needChannel(input?.channelId);
      const mode = await resolveMode(bot, input?.mode);
      const t = clk.now();
      await gate?.requireEnabled();
      const id = newId('routine', t);
      await store.put({
        id, name: name.trim(), botId: bot.id, channelId: channel.id, prompt: input.prompt, trigger, mode,
        approvalTimeoutMin: input.approvalTimeoutMin ?? APPROVAL_TIMEOUT_DEFAULT_MIN, notify: input.notify ?? ROUTINE_NOTIFY_DEFAULT, paused: input.paused === true,
        createdBy: author ?? { kind: 'human' }, createdAt: t,
      }, await workspaceOf({ botId: bot.id, channelId: channel.id }));
      return applied(id);
    },

    async update(input, _author) {
      const plan = await planUpdate(input);
      if (!plan.rows.length) return withNext(plan.routine);
      await wrap(() => store.update(plan.routine.id, (r) => ({
        ...r, name: plan.next.name, botId: plan.next.botId, channelId: plan.next.channelId, prompt: plan.next.prompt,
        trigger: plan.next.trigger, mode: plan.next.mode, approvalTimeoutMin: plan.next.approvalTimeoutMin, notify: plan.next.notify,
        hostId: plan.next.hostId, movedAt: plan.next.movedAt,
      })));
      return applied(plan.routine.id);
    },

    async pause({ routineId }) {
      need(routineId);
      await wrap(() => store.update(routineId, (r) => (r.paused ? null : { ...r, paused: true })));
      return applied(routineId);
    },

    async resume({ routineId }) {
      const cur = need(routineId);
      await needBot(cur.botId, store.isOwn(cur));
      // 止めていた間の予定は数えない（adopt が、再開した時刻から数え直す）
      await wrap(() => store.update(routineId, (r) => (r.paused ? { ...r, paused: false } : null)));
      return applied(routineId);
    },

    async remove({ routineId }) {
      need(routineId);
      await store.remove(routineId);
      await applying.get(routineId);
    },

    async run({ routineId, dryRun = false }, _author) {
      await gate?.requireEnabled();
      const r = needOwn(routineId);
      if (dryRun) {
        try { return { postId: null, ...(await runner.dryRun(r)), dryRun: true }; }
        catch (e) {
          if (e instanceof RunnerError) throw e.code === 'BOT_NOT_FOUND' ? new RoutineError('BOT_NOT_FOUND', { id: r.botId }) : invalid(e.detail);
          throw e;
        }
      }
      const started = await runner.run(r, { source: 'manual' });
      return { postId: started.postId, runId: started.runId, state: started.state, ...(started.reason ? { reason: started.reason } : {}) };
    },

    /** 外から起こす入口（webhook など）。一時停止中は走らせない */
    async fire(routineId, { source = 'webhook', note = '' } = {}) {
      const r = needOwn(routineId);
      if (r.paused) return { postId: null, runId: null, state: 'skipped', reason: 'paused' };
      return runner.run(r, { source, note });
    },

    async rotateSecret({ routineId }) {
      const r = needOwn(routineId);
      if (r.trigger.kind !== 'webhook') throw invalid('trigger must be webhook');
      const secret = crypto.randomBytes(32).toString('hex');
      await secrets.set(r.trigger.hookId, secret);
      return { secret };
    },

    onPermission(card, phase, options = null) {
      runner.onPermission(card, phase);
      if (phase === 'open' && !options?.silent && card?.sessionId) fireEvent('waiting', card.sessionId).catch((e) => log('event trigger failed:', errText(e)));
    },
    onSessionDone(sessionId, outcome) {
      const on = eventOfOutcome(outcome);
      if (on) fireEvent(on, sessionId).catch((e) => log('event trigger failed:', errText(e)));
    },
    async onTurnEnd(turn, end) { await runner.onTurnEnd(turn, end); },

    async noticeQuiet({ channelId, threadId, kind, routineId = null }) {
      if (!channelId || !threadId) return false;
      try {
        let id = routineId;
        if (!id) {
          const root = await channels.getPost({ channelId, postId: threadId });
          id = root?.routine?.routineId ?? (root?.author?.kind === 'routine' ? root.author.routineId : null);
        }
        const level = id ? store.get(id)?.notify : null;
        if (!level || !routineNoticeQuiet(level, kind)) return false;
        const { posts } = await channels.read({ channelId, threadId, limit: 100 });
        const live = posts.filter((p) => !p.deletedAt);
        return routineNoticeQuiet(level, kind, {
          checking: live.some((p) => p.id !== threadId && p.state === 'checking'),
          humanJoined: live.some((p) => p.author?.kind === 'human'),
        });
      } catch (e) { log('notice check failed:', errText(e)); return false; }
    },

    /** 画面・診断用: 今走っているか */
    isRunning: (routineId) => runner.isRunning(routineId),
    /** 走っている実行の会話なら、その実行の記録（runner.runOf） */
    runOf: (sessionId) => runner.runOf(sessionId),
  };
  if (bots.withActivity) {
    for (const name of ['create', 'update', 'resume']) {
      const operation = service[name];
      service[name] = async (input, ...args) => {
        const oldId = input.routineId ? need(input.routineId).botId : null;
        const oldExists = oldId && await bots.get({ botId: oldId });
        const ids = new Set([input.botId, oldExists || name === 'resume' ? oldId : null].filter(Boolean));
        const enter = (list) => list.length ? bots.withActivity(list[0], () => enter(list.slice(1))) : operation(input, ...args);
        return enter([...ids]);
      };
    }
  }
  return service;
}
