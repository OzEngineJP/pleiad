// bot・Channels・ルーティンを束ねて、core/server.mjs に「つなぎ目（seam）」を出す工場（docs/specs/host.md）。
// server.mjs が触るのはここの返り（BotHost）だけ。各パッケージは自分のモジュールを埋め、server.mjs・client.mjs には触らない。
//
//   createBotHost(deps) → BotHost
//   deps（server.mjs が渡す。足りない口が見つかったらここと docs/specs/host.md に足す）:
//     store, dataDir, places（正本の写し。core/place/index.mjs）, usageStore, sessionSearch, runtime（走っているターンの表）, outbox（人の送信待ち）,
//     createConversation, runTurn(args, onStarted, hooks), noticeTarget, noticeBlocked, abortSessions, emitGlobal,
//     updating()（更新のリース中か）・reserveBotStart()（配達開始からターン確保までリースの取得を防ぎ、解除関数を返す。リース中なら null）
//     sessionReplaced(oldSessionId, newSessionId)（bot の会話が新しい会話で置き換えられたとき。置き換えを待っている知らせの配り先を見直す合図。省略可）
//     getBackend(id), listBackends(), resolveModel, resolveEffort, agentLocaleFor(sessionId), agentT, currentLocale(),
//     hostId()・isThisHost(id)・onHostIdChange(listener)（正本の中で、このホストを指す id。動いている間に変わる。core/place/this-host.mjs）,
//     accountPeople(backendId)（このホストのアカウントと持ち主 [{ account, org?, email? }]。同期。別の PC で選んだアカウントを、同じ人のこの PC の登録に当てる）、
//     accountList(backendId)（そのエージェントに登録したアカウント [{ id, name, ready }]。bots.setAccount の検査が使う）、
//     endpointHas(backendId, id)（そのエージェントに登録した互換の接続先か。bots.setAccount の検査）・endpointRow(id)（一覧の行。キー無し。段の確かめ）・
//     endpointResolve(id, backendId)（キー付きで引く。引けなければ投げる。心拍の内部呼出しが使う）、
//     reserveAccount(sessionId, account)（送った会話のアカウントを次のターンの予約にする。Codex・OpenCode の bot の会話を揃えるのに使う）、
//     deleteHidden(sessionId)（隠れた会話をネイティブの会話ごと消す。消せなければ false。心拍・夜の整理の片付けが使う）、
//     botSlots { next, held, limited, passed }（bot の候補の順と上限で止まった枠の記録。心拍の安いモデルの枠選びが使う。core/brain/pulse.mjs の askBackend）,
//     origin()（今のサーバーの住所。bot の指示の、投稿へのリンクの案内に埋める。省く・取れなければ null で、その案内を出さない）
//   各モジュールには deps をまとめた HostTools（下の host）を渡す。emit(event) は sessionId: null で全接続へ、emitSession(sessionId, event) は会話の出来事
//
//   BotHost（server.mjs のつなぎ目。どれも例外を外へ出さない。bot の会話でなければ何もしない）:
//     currentSessionOf(sessionId): Promise<string>   … 置き換えられた会話（候補の切り替えで作り直された古い会話。#261）の、スレッドの今の会話。置き換えられていなければ自分。読めなければ自分（転送しない）
//     supersededThread(sessionId): Promise<{ channelId, threadId, current } | null>   … 置き換えられた会話なら、置き換えられたスレッドとスレッドの今の会話（#261。明示の channels.post がそのスレッドへの書き込みを断る）。読めなければ null（書き込みを止めない）
//     opsDeps(): { channels, bots, memory, memoryLearner, brain, pulse, wakes, routines, botOfSession, currentSessionOf, supersededThread, wake }   … opsDeps() に足す。ops の handler が ctx.channels などで呼ぶ。
//                       brain は bot の頭の中の保存（思考の流れ・気がかり。core/brain/store.mjs）、pulse は心拍（core/brain/pulse.mjs）、
//                       wakes は bot が自分で決めた時刻に起きる予約（core/brain/wakes.mjs）
//                       memoryLearner は夜の整理（core/memory/learn.mjs）。memory.learnStatus が status() を呼ぶ
//                       wake({ channelId, postId, botId }) は channels.wake の本体（dispatch.wakePost。起こせたかを { woken, reason? } で返す）
//     turnExtras(turn): Promise<{ botInstructions: string|null, notes: string[], folders: object|null }>   … runArgs に足す（notes は既存の notes の後ろ。
//                       folders は触れてよいフォルダーの渡し方 { all, additionalDirectories, writableRoots }。runArgs の botFolders になる）
//     onTurnEvent(turn, event): void                 … makeEmit の中。bot の会話の分
//     threadOfSession(sessionId): { channelId, threadId } | null     … 走っているスレッドの bot のターンの会話なら、その書いているスレッド（server.mjs の「スレッド」の枠の突き合わせ）
//     sessionsOfThread(channelId, threadId): string[]             … そのスレッドに書いている途中の bot の会話（スレッドを開いた接続への流し直し）
//     threadSessions(channelId, threadId): string[]                 … そのスレッドに属する bot の会話（保存済みの ThreadState.sessions と走っているターンの和。開いているスレッドからの pageOpen 等の許可範囲）
//     onTurnEnd(turn, { outcome, interrupted, requeued }): Promise<void>    … endTurn の最後（ターンを手放した後。最終の返答は lastReply、提示は onTurnEvent の present）
//                       dispatch がターンの投稿を確定した後に、ルーティンの実行なら routines.onTurnEnd が根の投稿の状態（終了・要確認・失敗・止めた）を決める
//     onPermission(card, phase): void                … askPermission（phase: 'open' | 'settled'）。dispatch（作業中の印）と routines（承認待ちの期限・イベントのトリガ「あなた待ち」）の両方へ
//     onSessionDone(sessionId, outcome): void        … 完了通知が落ち着いたとき（イベントのトリガ）
//     routineNoticeQuiet({ channelId, threadId, kind, routineId? }): Promise<boolean>   … ルーティンの実行のスレッドの知らせ（完了・失敗・@あなた）を、ルーティンの notify で止めるか。
//                       壊れても false（知らせを止めない。core/routines/notice.mjs）
//     onCompacted(sessionId): void                   … 圧縮の完了
//     onFree(sessionId?): void                       … 会話が空いた・送信待ちが落ち着いた・更新のリースが解けた（sessionId を省くと全体）。bot の配りが、始められない理由が解けるのを待つ（時間では配り直さない）
//     handleHttp(req, res): Promise<boolean>         … 認証の前。自分の要求（/hooks/）なら応答して true
//     start(): Promise<void>・stop(): void・close(): Promise<void>（stop と DB の接続の解放）
//
// 区画ごとの持ち主（区画の外は触らない）: channels = S1、bots = S2、memory = S3、dispatch = S4、routines = R1（P2）、webhook = H1（P3）。
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createChannelService } from './channels/service.mjs';
import { isBotMention } from './channels/mentions.mjs';
import { createBotService } from './bots/service.mjs';
import { createBotEnablement } from './bots/enablement.mjs';
import { createMemoryService } from './memory/service.mjs';
import { createMemoryLearner } from './memory/learn.mjs';
import { createDispatcher } from './bots/dispatch.mjs';
import { createCallBots } from './bots/call-turn.mjs';
import { createBotNextActions } from './bots/next-actions.mjs';
import { createRoutineService } from './routines/service.mjs';
import { clock as routinesClock } from './routines/clock.mjs';
import { createWebhookReceiver } from './routines/webhook.mjs';
import { createBrainStore } from './brain/store.mjs';
import { createPulse } from './brain/pulse.mjs';
import { createWakes } from './brain/wakes.mjs';
import { OpError } from './ops/registry.mjs';
import { agentT } from './i18n.mjs';

export function createBotHost(deps) {
  const { store, dataDir, emitGlobal, places, hostId, isThisHost } = deps;
  let nextActions;
  const emit = (event) => {
    nextActions?.observe(event);
    return emitGlobal({ ...event, sessionId: null });
  };
  const emitSession = (sessionId, event) => emitGlobal({ ...event, sessionId });
  async function recordStartFailure(sessionId, error, { notify = false } = {}) {
    if (notify) emitSession(sessionId, { type: 'turnResult', outcome: 'error', error });
    try {
      const previous = (await store.get(sessionId)).botStartFailures ?? [];
      const row = { uuid: randomUUID(), at: new Date().toISOString(), role: 'system', kind: 'turnFailure', text: '', error };
      await store.setSessionData(sessionId, 'botStartFailures', [...previous, row].slice(-16));
    } catch (err) {
      console.error('  could not record a bot start failure:', String(err?.message ?? err));
    }
  }
  const host = { ...deps, emit, emitSession, recordStartFailure };
  const lazy = (get) => (...args) => get()(...args);
  const enablement = createBotEnablement({
    read: () => store.getPrefs({ strict: true }),
    now: routinesClock.now,
    existing: async () => {
      if (!await bots.load()) throw new Error('Could not read bot definitions');
      const all = await bots.list();
      return all.some(bot => !bot.plain) || await channels.hasBotHistory(all.filter(bot => bot.plain).map(bot => bot.id));
    },
    locale: () => deps.currentLocale?.() ?? 'ja',
    changed: async (value, before) => {
      if (value === before) return;
      routines.rearm();
      emit({ type: 'botEnablementChanged' });
    },
  });
  host.botEnablement = enablement;
  host.runTurn = (args, onStarted, hooks) => deps.runTurn(args, onStarted, { ...hooks, botWork: true });
  if (deps.internalCall) host.internalCall = async (args) => {
    await enablement.requireEnabled();
    const background = enablement.backgroundSignal();
    return deps.internalCall({ ...args, signal: args.signal ? AbortSignal.any([args.signal, background]) : background });
  };

  if (deps.approveThreadCwd) host.approveThreadCwd = (args) => deps.approveThreadCwd({
    ...args, signal: AbortSignal.any([args.signal, enablement.backgroundSignal()]),
  });

  /** sidecar の `bot`（SessionBot）。bot の会話でなければ null */
  const botOfSession = async (sessionId) => {
    if (!sessionId) return null;
    return (await store.get(sessionId).catch(() => null))?.bot ?? null;
  };

  // ---- channels（S1）
  // 気がかりの「起こしてほしい条件」に当たる投稿は、心拍を早める（pulse は下で作る。投稿が来る頃には出来ている）
  const noteBrain = (post, channel) => { try { pulse?.onPosted(post, channel); } catch (e) { console.error('  pulse:', String(e?.message ?? e)); } };
  const readOnly = () => new OpError('READ_ONLY', agentT(deps.currentLocale?.() ?? 'ja', 'server:session.deletedBotReadOnly'));
  const withPost = async (args, author, fn) => {
    const channel = await channels.get({ channelId: args.channelId });
    if (channel.kind === 'direct') return fn();
    const thread = args.threadId ? await channels.threads.get(channel.id, args.threadId) : null;
    const liveIds = [];
    for (const id of Object.keys(thread?.sessions ?? {})) if (await bots.get({ botId: id })) liveIds.push(id);
    const ids = new Set(liveIds);
    if (channel.kind === 'dm' && channel.botId) ids.add(channel.botId);
    if (args.to) ids.add(args.to);
    for (const id of await channels.mentionsOf(args.text ?? '', author)) {
      if (id === 'here' || id === 'everyone') for (const bot of await bots.list()) { if (!bot.plain && (id === 'everyone' || channel.members?.includes(bot.id))) ids.add(bot.id); }
      else if (isBotMention(id)) ids.add(id);
    }
    if (thread?.deletedBot && !ids.size && author?.kind !== 'system') throw readOnly();
    const releases = [];
    try {
      for (const id of ids) releases.push(bots.acquire(id));
      return await fn();
    } finally { for (const release of releases) release(); }
  };
  const requirePost = (args, author) => {
    if (author?.kind === 'system' || enablement.finishing(args.turn?.sessionId)) return;
    return enablement.requireEnabled();
  };
  const channels = createChannelService({
    // 組み込みの bot（plain。チャンネルのスレッドの「bot なし」）は名前で呼べない（@ の候補・一時チャットの宛先に入れない）
    dir: path.join(dataDir, 'channels'), places, chats: deps.chats, emit, listBots: async () => (await bots.list()).filter((b) => !b.plain), ownerUid: deps.ownerUid,
    // 人の表示名（組織の名簿）。同意の無い PC ではホストが空を返す（人の @ は解かない）
    listPeople: deps.listPeople ?? null,
    hooks: { withPost, requireEnabled: enablement.requireEnabled, requirePost, requireThreadHost: deps.requireThreadHost, personRead: (read) => deps.personRead?.(read),
      posted: async (...args) => withPost(args[0], args[0].author, async () => {
        if (!await enablement.allowed()) return;
        noteBrain(args[0], args[1]); return dispatch.onPosted(...args);
      }),
      reacted: lazy(() => dispatch.onReacted), stopThread: lazy(() => dispatch.stopThread), stopTargets: lazy(() => dispatch.stopTargets), botPost: lazy(() => dispatch.claimPost),
      refuseChannelDelete: (channelId) => host.refuseChannelDelete(channelId),
      // 投稿先のルーティンは、チャンネルを消す書き込みに入っている（core/channels/store.mjs の remove）
      async deletingChannel(channelId, isRemoved) {
        await host.deleteChannelSessions(channelId);
        if (!isRemoved()) return;
        const items = await dispatch.inbox.list({ channelId });
        if (items.length) await dispatch.inbox.remove(items.map(item => item.id));
        await wakes.removeChannel(channelId);
      },
    },
  });
  // ---- 頭の中（思考の流れ・気がかり）
  const brain = createBrainStore({ dataDir, emit, todos: deps.todos });
  let pulse, wakes;
  // bot を消したら、その bot の思考の流れ・気がかり・予約も消す
  host.botRemoved = (botId) => { brain.purgeBot(botId); wakes?.clear(botId); };
  // 心拍から話しかける会話が黙って終えた: 会話とスレッドの状態を消す。待っている予約・動いている子・送信待ちがあれば消さずに false
  host.dropThread = async ({ botId, channelId, threadId }) => {
    if (wakes.list(botId, { status: 'pending' }).some((wake) => wake.threadId === threadId)) return false;
    try { await host.deleteChannelSessions(channelId, threadId); }
    catch (e) { if (e?.code === 'CANNOT_DELETE') return false; throw e; }
    await channels.threads.remove(channelId, threadId);
    return true;
  };
  // ---- bots（S2）
  const bots = createBotService({ dataDir, places, hostId, isThisHost, channels, host, emit });
  const suggestionsEnabled = async () => await enablement.allowed() && (await store.getPrefs()).composerSuggestions !== false;
  nextActions = createBotNextActions({
    snapshot: (scope) => channels.nextActionContext(scope).catch(() => null),
    generate: async (args) => await suggestionsEnabled() && await bots.get({ botId: args.reply.author.botId })
      ? deps.generateBotSuggestion?.(args) : null,
    changed: ({ channelId, threadId }) => emit({ type: 'botNextActionsChanged', channelId, threadId }),
  });
  host.onNextActionReply = (args) => nextActions.complete(args).catch((err) => console.error('  bot next action:', err?.name ?? 'Error'));
  // ---- memory（S3）
  const memory = createMemoryService({ dataDir, places, channels, emit, withLayer: (layer, fn) => bots.withActivity(layer, fn), localeOf: () => deps.currentLocale?.() ?? 'ja',
    hostId, hostNameOf: deps.hostNameOf ?? null });
  // ---- dispatch（S4）
  const dispatch = createDispatcher({ channels, bots, memory, brain, host, emit, now: routinesClock.now });
  host.refuseBotRemoval = async botId => {
    if (await dispatch.deletionBlocked(botId)) throw new OpError('CANNOT_DELETE', agentT(deps.currentLocale?.() ?? 'ja', 'server:session.deleteQueued'));
  };
  // ---- routines（R1）
  const routines = createRoutineService({ dataDir, places, hostId, isThisHost, channels, bots, dispatch, host, emit, clock: routinesClock });
  // ---- memory learner（L1。利用者のルーティン一覧には置かない）
  const learner = createMemoryLearner({ dataDir, channels, bots, memory, brain, host, clock: routinesClock });
  // ---- 心拍（bot ごとの設定で未設定なら ON。PLEIAD_PULSE_FLOOR_MS・PLEIAD_PULSE_TICK_MS・PLEIAD_PULSE_EVERY_MS は開発中の確かめ用で、間隔の下限・確かめる間隔・既定の間隔を縮める。docs/dev-verification.md）
  pulse = createPulse({ dataDir, brain, channels, bots, host, dispatch, memory, clock: routinesClock,
    ...(Number(process.env.PLEIAD_PULSE_FLOOR_MS) > 0 ? { floorMs: Number(process.env.PLEIAD_PULSE_FLOOR_MS) } : {}),
    ...(Number(process.env.PLEIAD_PULSE_TICK_MS) > 0 ? { tickMs: Number(process.env.PLEIAD_PULSE_TICK_MS) } : {}),
    ...(Number(process.env.PLEIAD_PULSE_EVERY_MS) > 0 ? { everyMs: Number(process.env.PLEIAD_PULSE_EVERY_MS) } : {}) });
  // ---- 予約（bot が自分で決めた時刻に、その会話で起きる。心拍の ON・OFF に依らない）
  wakes = createWakes({ dataDir, todos: deps.todos, channels, bots, dispatch, enablement, clock: routinesClock, emit,
    localeOf: () => deps.currentLocale?.() ?? 'ja', expireConcerns: brain.expireConcerns });
  // ---- webhook（H1）
  const webhook = createWebhookReceiver({ dataDir, routines, host });
  host.botRoutines = () => routines.list();
  // 消えた bot の、このホストに残る物の片付け（DM・チャンネルの参加・ルーティンの停止は、bot を消した書き込みに入っている）
  host.cleanupBot = async ({ id: botId, name }) => {
    for (const thread of await channels.threads.list()) if (thread.sessions?.[botId] || thread.digest?.[botId]) {
      await channels.threads.update(thread.channelId, thread.threadId, { deletedBot: { id: botId, name }, sessions: { [botId]: null }, digest: { [botId]: null } });
    }
    await dispatch.cleanupBot(botId);
    deps.todos?.removeBot(botId);
    await memory.purgeBot(botId);
    await host.botRemoved(botId);
  };
  places.onChange((workspaceId, marks) => { bots.placeChanged(workspaceId, marks); routines.placeChanged(marks); });
  // このホストを指す id が変わると、メインのホストか・動かすルーティンはどれかが、どの物でも変わりうる
  deps.onHostIdChange?.(() => { bots.placeChanged(null, null); routines.placeChanged(null); });

  const services = [channels, bots, memory, dispatch, routines, webhook, learner, pulse, wakes];
  // つなぎ目は、bot の側の失敗でターン・承認・起動を巻き込まない
  const guard = (name, fn, fallback) => (...args) => {
    const fail = (err) => { console.error(`  bot host: ${name} に失敗:`, String(err?.message ?? err)); return fallback; };
    try {
      const result = fn(...args);
      return result && typeof result.then === 'function' ? result.catch(fail) : result;
    } catch (err) { return fail(err); }
  };

  /** 置き換えられた会話の「今の会話」（#261）。読めなければ転送せず、宛先のまま（送信を止めない） */
  const currentSessionOf = async (sessionId) => {
    try { return await dispatch.currentSessionOf(sessionId); } catch { return sessionId; }
  };

  /** 置き換えられた会話の、置き換えられたスレッド（#261）。読めなければ null（書き込みを止めない） */
  const supersededThread = async (sessionId) => {
    try { return await dispatch.supersededThread(sessionId); } catch { return null; }
  };

  return {
    enablement,
    currentSessionOf,
    createCallBots: options => createCallBots({ ...options, host, channels, bots, memory }),
    async withPost(args, author, fn) {
      await requirePost(args, author);
      return withPost(args, author, async () => { await requirePost(args, author); return fn(); });
    },
    acquireBot: (botId) => bots.acquire(botId),
    /** このホストのスレッドを、チャンネル from から to へ付け替える。走っているターンは止めない。rewrite が、保存した物を書き換える（core/place/kinds/channel.mjs の adoptHome） */
    async adoptChannel(from, to, rewrite) {
      await channels.adopt(from, to, () => dispatch.adoptChannel(from, to, rewrite));
      emit({ type: 'channelsChanged' });
    },
    opsDeps: () => ({ channels, bots, memory, memoryLearner: learner, brain, pulse, wakes, routines, botOfSession, currentSessionOf, supersededThread, botEnablement: enablement,
      botNextActions: async (args) => await suggestionsEnabled()
        ? nextActions.read(args, args.consumeId) : { suggestions: [], consumed: false },
      wake: guard('wake', (args) => dispatch.wakePost(args), { woken: false, reason: 'failed' }),
      // 今のターンを呼んだ bot の id（同じスレッドへの返事の @ を returnReply に任せる判断）
      turnCallersOf: (sessionId, { channelId, threadId } = {}) => {
        const th = dispatch.threadOfSession(sessionId);
        if (!th || th.channelId !== channelId || (th.threadId ?? null) !== (threadId ?? null)) return [];
        return dispatch.callersFor(sessionId).map((c) => c.botId);
      },
      // スレッドを投稿のところで分ける（channels.branchThread）。失敗は呼び出し側へ返す（画面が一行で知らせる）
      branchThread: async (args) => {
        await enablement.requireEnabled();
        return withPost(args, { kind: 'human' }, () => dispatch.branchThread(args));
      },
      // スレッドの投稿を送り直す（channels.resend）
      resendThread: async (args) => {
        await enablement.requireEnabled();
        const post = await channels.getPost({ channelId: args.channelId, postId: args.postId });
        return withPost({ ...args, threadId: post?.threadId ?? post?.id }, { kind: 'human' }, () => dispatch.resendThread(args));
      },
      // 失敗した bot のターンのやり直し（channels.retry）。元の投稿と巻き戻しの可否はサーバー側で決める
      retryTurn: async (args) => {
        await enablement.requireEnabled();
        const post = await channels.getPost({ channelId: args.channelId, postId: args.postId });
        return withPost({ ...args, threadId: post?.threadId ?? post?.id }, { kind: 'human' }, () => dispatch.retryTurn(args));
      },
      // 送信待ちの投稿（channels.pending・channels.withdrawPending）
      pendingPosts: (args) => dispatch.pendingPosts(args),
      withdrawPending: (args) => dispatch.withdrawPending(args),
      // 入力欄で選んだ作業場所（フォルダーと「子にも許可」）の保存（channels.setThreadPlace）
      setThreadPlace: async (args) => {
        await enablement.requireEnabled();
        return dispatch.setThreadPlace(args);
      } }),
    // 予約された作業場所の確かめ直し。通れば検査に使った実パス、通らない・壊れたときは null（閉じる側）
    reservedCwdFor: guard('reservedCwdFor', (sessionId, reserved) => dispatch.reservedCwdFor(sessionId, reserved), null),
    // 人格とフォルダーは bots（S2）、末尾の notes は dispatch（S4。記憶の差分など）。bot の会話でなければどちらも空
    turnExtras: guard('turnExtras', async (turn) => {
      const setup = await bots.turnSetup(turn);
      const extra = await dispatch.turnExtras(turn);
      return { botInstructions: extra?.botInstructions ?? setup?.botInstructions ?? null, notes: extra?.notes ?? [], folders: setup?.folders ?? null, budgetIncluded: Boolean(extra?.budgetIncluded) };
    }, { botInstructions: null, notes: [], folders: null, budgetIncluded: false }),
    restoreTurn: guard('restoreTurn', (turn, card) => dispatch.restoreTurn(turn, card), false),
    loadBots: guard('loadBots', () => bots.load()),
    recoverRoutines: guard('recoverRoutines', () => routines.recover()),
    initialDeliveredFor: (sessionId) => dispatch.initialDeliveredFor(sessionId),
    liveSteersFor: (sessionId) => dispatch.liveSteersFor(sessionId),
    itemIdsFor: (sessionId) => dispatch.itemIdsFor(sessionId),
    callersFor: (sessionId) => dispatch.callersFor(sessionId),
    // スレッドの枠（開いているスレッドの画面にだけ書きかけを流す）。壊れても「配らない」だけにする
    threadOfSession: guard('threadOfSession', (sessionId) => dispatch.threadOfSession(sessionId), null),
    sessionsOfThread: guard('sessionsOfThread', (channelId, threadId) => dispatch.sessionsOfThread(channelId, threadId), []),
    // 開いているスレッドに属する bot の会話（保存済み ThreadState.sessions と走っているターンの和）。browserUnifyWs の許可範囲に使う
    threadSessions: guard('threadSessions', (channelId, threadId) => {
      const saved = Object.values(channels.threads.peek(channelId, threadId)?.sessions ?? {});
      const active = dispatch.sessionsOfThread(channelId, threadId);
      return [...new Set([...saved, ...active].filter((id) => typeof id === 'string' && id))];
    }, []),
    onTurnEvent: guard('onTurnEvent', (turn, event, options) => dispatch.onTurnEvent(turn, event, options)),
    onTurnReplayEnd: guard('onTurnReplayEnd', (turn) => dispatch.onTurnReplayEnd(turn)),
    // ターンの投稿を確定した後で、ルーティンの実行なら根の投稿の状態（終了・要確認・失敗・止めた）を決める
    onTurnEnd: guard('onTurnEnd', async (turn, end) => {
      try { await dispatch.onTurnEnd(turn, end); } finally { await routines.onTurnEnd(turn, end); }
    }),
    onPermission: guard('onPermission', (card, phase, options) => { dispatch.onPermission(card, phase); routines.onPermission(card, phase, options); }),
    onSessionDone: guard('onSessionDone', (sessionId, outcome) => routines.onSessionDone(sessionId, outcome)),
    routineNoticeQuiet: guard('routineNoticeQuiet', (args) => routines.noticeQuiet(args), false),
    onCompacted: guard('onCompacted', (sessionId) => dispatch.onCompacted(sessionId)),
    onFree: guard('onFree', (sessionId) => dispatch.onFree(sessionId)),
    handleHttp: guard('handleHttp', (req, res) => webhook.handle(req, res), false),
    async start() {
      await guard('enablement', () => enablement.load())();
      for (const s of services) await guard('start', () => s.start())();
      await guard('finishRemovals', () => bots.finishRemovals())();
    },
    stop() { for (const s of [...services].reverse()) guard('stop', () => s.stop())(); },
    /** stop に加えて、DB の接続を離す（スレッドの状態・夜の整理の進み。データ置き場を消す前。テストの後片付け用） */
    async close() { this.stop(); await guard('close', () => channels.close())(); learner.close(); brain.close(); wakes.close(); },
  };
}
