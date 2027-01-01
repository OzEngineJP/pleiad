import { carryItems } from './carry.mjs';
// スレッド（W3）。
// 実体は bot の作業の会話なので、Chats の会話と同じ画面の形にする: 見出し（入口は目次・git・内蔵ブラウザー）・投稿の列・入力欄。
//   根の投稿 → 返信。bot の返事は進捗のチェックリストを同じ投稿の編集で更新（S4 が畳んだターンの投稿）、道具は「道具 n 件」の折りたたみ
//   （Chats と同じ Bundle）、可視化は投稿の中にインライン、ファイルのリンク・HTML・ブラウザーは右パネル（host.filePreview）。
//   作業中は返事の場所に「考えている · 12 秒」の 1 行、止めるのは入力欄の送信の横の ■（channels.stopThread。Chats と同じ形）。承認待ちはスレッドの中に承認のカード（Chats と同じ部品。どちらで押しても同じ resolvePermission）。
// 板の並べ方・滑らせ方は deck.mjs（流れとの 2 枚）。この部品は #chThread の中身だけを持つ。
// 部品の口（web/channels/index.mjs）: openThread(channelId, threadId)・show(view)・hide()・onEvent(ev)・contextForPanel(anchor)。
import { threadMarkState } from '../sidebar-rows.mjs';
import { threadTodoSession, threadWorkIds, workOwner } from '../work-status.mjs';
import { paintMarks, threadMarkNodes } from '../side.mjs';
import { el } from '../dom.mjs';
import { botIcon } from './bot-icon.mjs';
import { t, onLanguageChange } from '../i18n.mjs';
import { savedEvent } from '../saved-text.mjs';
import { setHostHtml } from '../md-decorations.mjs';
import { fillPost, describeCall, authorInfo, selfFace, wireAttachmentZoom, whenText, vanishedTurnPost, paintActivity } from './post.mjs';
import { createThreadComposer as defaultCreateThreadComposer, withReaction, getSelfPerson, answerTodoWait, showSendingRow } from '../generated/react.mjs';
import { buildComposer, composerEls, createComposer } from '../composer/composer.mjs';
import { draftStore, persistDrafts, watchDrafts } from './ch-drafts.mjs';
import { channelHosts, singleLocalHost } from '../workspace-hosts.mjs';
import { shownBot } from './plain-bot.mjs';
import { createWorkPlaces } from './work-places.mjs';
import { failedLoad } from './retry-load.mjs';
import { channelSchedules, hostBlocked, unshared } from './start-host.mjs';
import { createFeedSkills } from './feed-skills.mjs';
import { notify } from '../file-actions.mjs';
import { threadMenuItems, threadWrites, threadActs } from './thread-menu.mjs';
import { threadDraftKey } from './ch-attach-model.mjs';
import { ARCHIVE_STATUS } from './thread-statuses.mjs';
import { openEmojiPicker } from '../emoji-picker.mjs';
import { postMenu, postFixes, postText, setupPostMenu, menuPoint } from './post-menu.mjs';
import { PEOPLE_OFF, loadChannelPeople, peopleKey, personLookup, blockPeopleOf, mentionCandidates, viewSides } from './channel-people.mjs';
import { announce } from '../message-actions.mjs';
import { replyExcerpt } from './reply-excerpt.mjs';
import { makeBranchRow } from '../branch-view.mjs';
import { penGlyph, saveTail } from '../resend-band.mjs';
import { removePost, watchRemovals, maskPending, shownRows } from './post-removal.mjs';
import { show as showRow, hide as hideRow, swap as swapRow } from '../motion.mjs';
import { createDeck } from './deck.mjs';
import { createChildHostsCache, childHostsView as buildChildHostsView } from './child-hosts.mjs';
import { conversationRoom } from '../call/conversations.mjs';
import { mountThreadHeader as defaultMountThreadHeader, mountContextUsage } from '../generated/react.mjs';
import { adoptOpenSidebar } from '../open-sidebar-mark.mjs';
import { conversationMenuItems, contextInfoOf, contextMetrics, createConversationSheet, menuMeter } from '../conversation-usage.mjs';
import { compactTime } from '../context-strip.mjs';
import { isComposingKey, isMac, shortcutAria, shortcutLabel } from '../keyboard.mjs';
import { createConversationNav } from '../conversation-nav-view.mjs';
import { watchComposerOverlay } from '../composer/overlay.mjs';
import { createConversationRail } from '../conversation-rail.mjs';
import { createRailTipPresentation } from '../generated/react.mjs';
import { createConversationToc } from '../conversation-toc.mjs';
import { createBackgroundChip } from '../background-chip.mjs';
import { liveDelegatedCount } from '../background-model.mjs';
import { derivedSessionIds } from './stop-scope.mjs';
import { readRemoteStop, staleNoticeKey } from './stop-read.mjs';
import { createToolSource, turnWindows, logInWindow, signatureOf, toolNodes } from './thread-tools.mjs';
import { resultText } from '../render.mjs';
import { retrySource, retryFailed } from './retry.mjs';
import { createLoginExpired } from './login-expired.mjs';
import { createThreadStream } from './thread-stream.mjs';
import { shownReadPosition } from './read-position.mjs';
import { findPost, flashPost, pageSize, scrollPageSize } from './post-navigation.mjs';
import { liveRun, usageArg, runVocab, backendLabelOf, paintRunChip, openBotRun, postNoticeParts, viewRows } from './agent-run.mjs';
import { pickThreadContextTarget, createThreadContextStore } from './thread-context.mjs';
import { agentLogo } from '../side.mjs';
import { startHistoryOpen } from '../history-open.mjs';
import { createScrollFollow } from '../scroll-follow.mjs';
import { createHeightSettler } from '../history-heights.mjs';
import { hostOrOwnOrNull, ownHostIdOrNull } from '../host-ref.mjs';


const NEAR_BOTTOM = 80;
// 末尾へ送ったあとの合わせ直し: 高さが 30 コマ（約 0.5 秒）変わらなければ落ち着いたとみなす。続けるのは最長 300 コマ（約 5 秒）
const SETTLE_CALM_FRAMES = 30;
const SETTLE_MAX_FRAMES = 300;
// 投稿へ送る滑らかなスクロールが済んだとみなす: scrollTop が 6 コマ（約 0.1 秒）動かない。待つのは最長 120 コマ（約 2 秒）
const JUMP_CALM_FRAMES = 6;
const JUMP_MAX_FRAMES = 120;
const LIVE = new Set(['working', 'waiting']);
/** 書きかけの流しに使う出来事。replay のときは使わない */
const STREAM_TYPES = new Set(['text.delta', 'text.end', 'tool.start', 'turnEnd']);

export function createThread(host) {
  const body = document.getElementById('channelsBody');
  const view = document.getElementById('channelsView');
  const feedRoot = document.getElementById('chFeed');
  const top = view?.querySelector(':scope > .top') ?? feedRoot?.querySelector(':scope > .top');
  if (!body || !view || !feedRoot || !top) return {};
  const pageBody = document.body;

  const S = {
    hostId: null, channelId: null, threadId: null, channel: null, posts: [], index: new Map(), thread: null, bots: new Map(),
    nextBefore: null, ready: false, seq: 0, queue: [], loadingOlder: null,
    pending: [],   // bot へ届く前のあなたの投稿（channels.pending。送信待ちの行）
    quotes: new Map(),   // 返信の引用の材料（元の投稿の id → 写し。読み込んだ範囲の外の元も描ける。channels.read の quotes・channelPost 出来事の quote）
    branches: null,      // 分岐の行の材料（channels.read が一緒に返す。開くたびにチャンネルや兄弟のスレッドを読まない）
    people: PEOPLE_OFF,  // チャンネルの人（channels.people。組織のチャンネルで、同意した PC・クラウドのときだけ。web/channels/channel-people.mjs）
    personOf: null,
  };
  // 返信先に選んでいる投稿（answerTo）と、選ぶときに押した道具（Esc でフォーカスを戻す先。承認済み 2026-12-04）
  let answerTarget = null, answerOpener = null;
  // 入力欄に最後に渡した「手元 1 台だけか」の判定（true/false/null。undefined はまだ画面へ渡していない）。
  // running の知らせでは、この判定が変わったときだけ入力欄を描き直す
  let paintedSingleLocal;
  let paintedHeld = null;
  const toolCache = new Map();  // postId -> { sig, wrap, bundles }（道具の行。同じなら作り直さず、開いた状態を保つ）
  const cards = new Map();      // 承認の id -> .mw
  let windows = new Map();
  const tools = createToolSource({ loadToolSession: host.loadToolSession });
  // bot が実際に動く場所（会話の行が手元に無いときの返信先の作業場所。core の pickCwd と同じ判定）。ホームは、このスレッドが動くホストの物
  const places = createWorkPlaces({ host, onReady: () => composer?.refresh(), home: () => host.homeDirOf?.(S.hostId) ?? '' });

  // ---------------------------------------------------------------- DOM
  const root = el('section', 'ch-thread');
  root.id = 'chThread';
  root.setAttribute('aria-labelledby', 'thTitleEdit');
  const log = el('div', 'th-log');
  log.setAttribute('role', 'log');
  log.setAttribute('aria-label', t('channels:thread.log'));
  log.tabIndex = 0;
  const older = el('div', 'ch-older', t('channels:feed.older'));
  older.hidden = true;
  // 投稿の列は Chats と同じ列の入れ物（.col-lane。style.css の「列」）で真ん中に置く（可視化の［広げる］の基準もこの箱）
  const originLine = (text) => el('p', 'th-branch-from', text);
  const carried = originLine('');
  const rootSlot = el('div', 'th-root col-lane');
  const rdiv = el('div', 'th-rdiv col-lane');
  const replies = el('div', 'th-replies col-lane');
  const activity = el('div', 'col-lane');
  const perms = el('div', 'th-perms bg-thread col-lane');   // 承認のカード（Chats の .mw.card をそのまま入れる。--gut は CSS で投稿の本文の位置に合わせる）
  log.append(older, rootSlot, rdiv, replies, activity, perms);
  // 会話の移動（最新へ・地図・目次と検索・Alt+↑↓・End）の部品が重なる、投稿の列の入れ物（Chats の #logFrame と同じ役）
  const frame = el('div', 'log-frame th-frame');
  frame.append(log);
  // サブエージェントの入口（入力欄のすぐ上の右端。Chats の「バックグラウンド」と同じチップ。bot が委譲した子がいなければ出さない）。
  // 押すと bot ごとに子を並べる一覧が開く（Chats と同じ部品）
  /** このスレッドのコメントの束の scope（メインの会話・ほかのスレッドと混ざらない） */
  const commentScope = () => (S.channelId && S.threadId ? `thread:${S.channelId}/${S.threadId}` : null);
  // 入力欄は Chats の会話と同じ部品（web/ui/channels/ChannelComposer.tsx）。宛先は本文の @ だけ
  // 「/」のスキル候補: 本文で @ した bot（居なければ受ける bot）の動く場所のスキル。場所は会話を持つ bot なら会話の作業場所（web/channels/feed-skills.mjs）
  const threadSkills = createFeedSkills({
    host,
    places,
    allBots: () => mentionableBots(),
    fallback: () => [receiver()].filter(Boolean),
    channelCwd: () => S.channel?.cwd ?? null,
    placeOf: (bot) => threadPlaceOf(bot),
  });
  const composer = (host.createThreadComposer ?? defaultCreateThreadComposer)({
    host,
    // md-editor.mjs 経由で generated/react.mjs を読む部品は、束ねる側から読めないのでここで渡す
    kit: { buildComposer, composerEls, createComposer, draftStore, persistDrafts, watchDrafts },
    place: {
      onOpen: () => {
        const sid = receiverSession()?.sessionId;
        if (sid) ensureChildHosts(sid, { force: true });
      },
      onCwd: (path) => savePlace({ cwd: path }),
      onChildHost: (hostId, allowed) => {
        const bot = receiver();
        const session = bot ? receiverSession() : null;
        if (!bot || !session || bot.plain) return;
        const view = childHostsView(bot, session, placeHosts());
        if (view.childDisabled) return;
        const next = new Set(view.childHostIds);
        if (allowed) next.add(hostId); else next.delete(hostId);
        savePlace({ childHosts: [...next] });
      },
    },
    placeState: () => placeState(),
    blocked: () => hostBlocked(host, S.hostId),
    // 本文を読んだ後に止まったときは、理由を返信欄の上に出す（読めなかったときは本文に出ているので、重ねない）
    hostNotice: () => {
      const why = S.ready ? hostBlocked(host, S.hostId) : null;
      return why ? { title: why } : undefined;
    },
    // 入力欄の上の「あなた待ち」の、この入力欄の場所（サーバーの待ちの place.id と同じ形）
    waitPlace: () => (S.channelId && S.threadId ? `c/${S.channelId}/${S.threadId}` : null),
    bucket: () => S.channelId,
    nextActionScope: () => S.ready && S.threadId && watching() && !S.channel?.archivedAt
      ? { channelId: S.channelId, threadId: S.threadId, toBot: S.channel?.kind === 'dm' ? S.channel.botId : null } : null,
    botOf: (id) => S.bots.get(id),
    candidates: () => candidates(),
    blockBots: () => mentionableBots(),
    blockPeople: () => blockPeopleOf(S.people, getSelfPerson().uid ?? null, t('channels:feed.you')),
    suggest: () => suggestion(),
    wakePreview: (text) => host.invoke('channels.wakePreview', { channelId: S.channelId, threadId: S.threadId, text }),
    backendLabel: (id) => host.state?.backends?.find((b) => b.id === id)?.label ?? id,
    replyTo: () => answerTarget,
    commentScope,
    onSend: (draft) => send(draft),
    onStop: (mark) => stopThread(mark),
    // 確かめを開いた時に走っていた応答の印（開始時刻。ThreadState.liveSince）。止めるときにサーバーへ付け、替わっていたら止めない
    stopMark: () => ({ ...(S.thread?.liveSince ?? {}) }),
    // ほかのホストのスレッドは、そのホストの知らせが画面に届かず印が古くなる。確かめを開いた時にそのホストから読み直す（手元のスレッドは null = 読み直さない）
    readStopMark: () => readStopMark(),
    // 「中断」の確かめに出す、一緒に止まる動いている委譲の子の数（止める範囲 = このスレッドと派生のスレッドの bot の会話から委譲した子）。開いている間は最新の数に描き直す。
    // ほかのホストのスレッドで、そのホストの索引が読めていなければ数えられないので 0（一文を出さない）
    liveChildren: () => (viewsRemoteHost() && !remoteRows() ? 0 : liveDelegatedCount(S.threadId && host.background ? host.background.items(stopScope) : [])),
    watchChildren: (changed) => {
      syncSubs();   // 派生のスレッドの会話の子も見張りに入れる（取れたら下の合図で数え直す）
      return host.background?.subscribe(changed) ?? (() => {});
    },
    receiver: () => receiver(),
    session: () => receiverSession(),
    sessionOf: (bot) => sessionOf(bot),
    skills: threadSkills,
    schedules: () => channelSchedules(host, S.channelId, S.threadId),
    pending: () => S.pending.map((x) => ({ id: x.postId, text: S.index.get(x.postId)?.text ?? '' })).filter((x) => x.text),
    withdrawPending: (postId) => host.invoke('channels.withdrawPending', { channelId: S.channelId, postId }).then(() => refreshPending()),
    // 編集して再送信・再送信と、その場で直す「編集」（tail.save。was は下書きから戻すときの保存した形か、今の見立て）が同じ帯を使う
    edit: { target: (id, was) => (was?.save ? saveTarget(id) : resendTarget(id)), send: (ctx) => (ctx.tail?.save ? savePost(ctx) : resendSend(ctx)),
      branch: (ctx) => resendBranch(ctx), decorate: (id, on, tail) => resendDecorate(id, on, tail), locate: (id) => resendLocate(id) },
    compact: (sessionId) => host.invoke('sessions.compact', { sessionId }),
    // ↑ で呼び出す、自分がこのスレッドに送った投稿（新しい順。チャットの入力欄と同じ決まり）
    recall: () => S.posts.filter((p) => p.author?.kind === 'human' && !p.deletedAt).reverse(),
  });

  /**
   * 会話ごとの「子にも許可」の読み込み結果（web/channels/child-hosts.mjs）。取りに行くのは描画の外だけ:
   * スレッドを読み終えたとき（load）・ポップを開いたとき（place.onOpen。強制）・知らせを受けたとき（channelThread）。childHostsView は読むだけ
   */
  const childHosts = createChildHostsCache({
    invoke: (op, args) => host.invoke(op, args),
    onChange: () => { if (S.ready && S.threadId) composer.refresh(); },
  });
  function ensureChildHosts(sessionId, opts) {
    if (typeof host.invoke === 'function') childHosts.ensure(sessionId, opts);
  }

  /**
   * 入力欄の作業場所ボタン（承認済み 2026-12-06）。メインは「この PC」に固定（data-locked）、出すのは受ける bot が触れてよいフォルダーだけ。
   * 承認モードが Bypass（範囲を限れない）なら「すべてのフォルダー」を選んだ形にして、登録済みの行は薄字で残す
   */
  function placeState() {
    const bot = receiver();
    const session = bot ? receiverSession() : null;
    if (!bot || !session || bot.plain) return null;
    places.warm([bot]);   // 会話があると receiverSession は取りに行かない。Bypass かどうかはモードの一覧が要る（取れたら onReady で描き直す）
    const hosts = placeHosts();
    const choice = S.thread?.placeChoice?.[bot.id];
    const child = childHostsView(bot, session, hosts);
    const { localId, singleLocal } = placeHostJudgement(hosts);
    paintedSingleLocal = singleLocal;
    return {
      hostName: hosts[0]?.name ?? '',
      cwd: choice?.cwd ?? session.cwd,   // 選んだフォルダーは次のターンから使われる（保存は channels.setThreadPlace）
      allowedFolders: (bot.folders ?? []).map((f) => ({ path: f.path, accessLabel: f.access === 'rw' ? t('channels:bot.folders.rw') : t('channels:bot.folders.ro') })),
      unlimitedFolders: places.isUnlimited(bot),
      place: {
        hosts,
        mainHostId: hosts[0]?.id ?? localId,
        localHostId: localId,
        singleLocal,
        childHostIds: child.childHostIds,
        mainLocked: true,
        childDisabled: child.childDisabled,
        ...(child.summaryNote ? { summaryNote: child.summaryNote } : {}),
        ...(child.explanation ? { explanation: child.explanation } : {}),
      },
    };
  }

  /** 入力欄のホストの一覧。このスレッドが動くホスト（メイン）を先頭にする。個人の一覧は手元が先頭なので並べ直す */
  function placeHosts() {
    const rows = channelHosts(host, 'place');
    const main = S.hostId;
    return main ? [...rows].sort((a, b) => Number(b.id === main) - Number(a.id === main)) : rows;
  }
  /** ホストが止まった・戻った: 送れるかを描き直す */
  function paintHeld() {
    const held = hostBlocked(host, S.hostId);
    if (held === paintedHeld) return;
    paintedHeld = held;
    composer.refresh();
  }

  /** この画面のホストと、「手元の PC 1 台だけか」の判定（true/false/null） */
  function placeHostJudgement(hosts) {
    const ownHostId = host.ownHostId?.() ?? ownHostIdOrNull() ?? '';
    const localId = ownHostId || (hosts[0]?.id ?? null);
    return {
      localId,
      singleLocal: singleLocalHost({
        local: { id: localId, cloud: Boolean(host.plusHost) },
        remoteHosts: host.remoteHosts?.(), plusHosts: host.plusHosts?.(), workspace: host.workspace?.() ?? null,
        ownHostId,
      }),
    };
  }

  /** 「子にも許可」の画面の状態（読むだけ。描画から取得は始めない）。組み立ては web/channels/child-hosts.mjs */
  const childHostsView = (bot, session, hosts) => buildChildHostsView({
    cache: childHosts, session, hosts, hasThread: Boolean(S.threadId), savedHosts: S.thread?.placeChoice?.[bot.id]?.childHosts,
  });

  /** 入力欄の作業場所の選びを保存する（フォルダー・子にも許可）。断られたら入力欄の下に出し、画面は保存済みの形へ戻す */
  function savePlace(choice) {
    const bot = receiver();
    if (!bot || !S.threadId) return Promise.resolve();
    return host.invoke('channels.setThreadPlace', { channelId: S.channelId, threadId: S.threadId, botId: bot.id, ...choice })
      .then((res) => {
        if (choice.childHosts !== undefined && res?.sessionId) {
          childHosts.store(res.sessionId, res.childHosts);
        }
      })
      .catch((err) => composer.say(t('channels:thread.place.saveFailed', { error: err?.message ?? String(err) }), true))
      .finally(() => composer.refresh());
  }

  // ---------------------------------------------------------------- 返信先（answerTo。承認済み 2026-12-04）
  // 入力欄のすぐ上の札: 吹き出し・投稿者名 · 元の投稿の書き出し（1 行）・✕。選ぶと入力欄へフォーカス、別の投稿を選ぶと入れ替わる。
  // ✕ は入力欄に留まり、Esc は押した吹き出しへフォーカスを戻す。どちらでも本文は残る。送ると外れる
  const quoteText = ({ text, image }) => image ? t('channels:thread.quote.image') : text;
  const postTool = (node, name) => node?.querySelector(`.post-tool.${name}`);
  function paintAnswerTarget() {
    const p = answerTarget ? S.index.get(answerTarget) : null;
    if (answerTarget && !p) answerTarget = null;
    composer.showReplyTarget(p ? {
      label: `${authorInfo(p.author, ctx).name} · ${quoteText(replyExcerpt(p))}`,
      clearLabel: t('channels:thread.replyTarget.clear'),
      clear: () => clearAnswerTarget(),
    } : undefined);
  }
  /** 投稿を返信先に選ぶ（道具の吹き出し・「⋯」の「この投稿に返信」）。選び直すと返信先だけ入れ替わる */
  function selectAnswerTarget(p, opener) {
    if (!p || p.deletedAt || threadReadOnly() || S.channel?.archivedAt) return;
    if (composer.edit.active) composer.edit.end({ restore: true });   // 編集して再送信の最中は、新しい返信に移る（編集は下書きへ戻る）
    if (answerTarget !== p.id) composer.dismissWake();
    answerTarget = p.id;
    answerOpener = opener?.classList.contains('reply') ? 'reply' : 'more';
    paintAnswerTarget();
    composer.focus();
    announce(t('channels:thread.replyTarget.set', { name: authorInfo(p.author, ctx).name, excerpt: quoteText(replyExcerpt(p)) }));
  }
  /** 返信先を外す。restore: Esc（押した吹き出しへ戻る）。focus: false のときはフォーカスを動かさない（元の投稿が消えたとき） */
  function clearAnswerTarget({ restore = false, focus = true } = {}) {
    if (!answerTarget) return;
    const opener = restore && postTool(postElement(answerTarget), answerOpener);
    answerTarget = null;
    composer.dismissWake();
    paintAnswerTarget();
    announce(t('channels:thread.replyTarget.cleared'));
    if (opener) opener.focus({ preventScroll: true });
    else if (focus) composer.focus();
    answerOpener = null;
  }
  // Esc: 返信先を外して、押した吹き出しへフォーカスを戻す。候補（@・スキル）が開いているときは、候補を閉じる方を先に
  composer.el.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || !answerTarget) return;
    if (composer.hasOpenSuggestions()) return;
    e.preventDefault();
    clearAnswerTarget({ restore: true });
  });

  // 題の行はチャットと同じ部品（web/ui/channels/ThreadHeader.tsx）。題・✦・ToDo・目次・ブラウザー・⋮ の状態は、この頭の store に置く。
  // 前に「≡ # チャンネル ›」、後ろに「✕」。目次・ToDo の開け閉めは押した時にここから呼ぶ（部品の側はボタンを持たない）
  // スレッドの中から移る先（閉じた先のチャンネル・作ったスレッド・分かれ道）は、開いているスレッドと同じホストのもの。
  // ほかのホストの面なら hostId を添える（添えないと URL の経路を通って手元の PC で開き、手元に無いチャンネルとして失敗する）
  const navigateHere = (address) => {
    const at = host.viewHostId?.();
    return host.navigate(at ? { ...address, hostId: at } : address);
  };
  const closeThread = () => navigateHere({ kind: 'channel', id: S.channelId });
  const threadTitle = () => S.thread?.title || S.thread?.autoTitle || '';
  const toggleBrowser = (from) => from.dispatchEvent(new CustomEvent('pleiad-browser-toggle', { bubbles: true, detail: { sessionId: activeSession() } }));
  const head = (host.mountThreadHeader ?? defaultMountThreadHeader)({
    subscribe: onLanguageChange,
    placeholder: () => t('channels:thread.untitled'),
    titleLabel: () => t('channels:thread.rename'),
    suggestLabel: () => t('session.titleWand'),
    todoLabel: () => t('todo.entry'),
    tocLabel: () => t('nav.toc.entry', { key: shortcutLabel('F') }),
    moreLabel: () => t('session.more'),
    changedLabel: () => t('todo.unseen'),
    forkLabel: () => t('pending.creatingBranch'),
    sideTitle: () => t('app.openSidebarTitle', { key: shortcutLabel('B') }),
    sideLabel: () => t('app.openSidebar'),
    sideShortcut: () => shortcutAria('B'),
    backLabel: (name) => t('channels:thread.back', { name }),
    closeLabel: () => t('channels:thread.close'),
  }, {
    // 題を変える（根の投稿は変えない。空にすると根の投稿の最初の行に戻る）
    save: (id, title) => {
      if (id !== S.threadId || title === threadTitle()) return;
      host.invoke('channels.setThreadTitle', { channelId: S.channelId, threadId: id, title }).catch((err) => {
        composer.say(t('channels:thread.renameFailed', { error: err?.message ?? String(err) }), true);
        paintHead();
      });
    },
    // ✦ 題の候補: このスレッドで最後に動いた bot の会話から（Chats の suggestTitle と同じ。bot の会話がまだ無い間は ✦ を押せない）
    suggest: async () => {
      const sessionId = activeSession();
      if (!sessionId) { composer.say(t('channels:thread.titleNoSession')); return undefined; }
      setEntry('header', { busy: true });
      try { return (await host.suggestTitle(sessionId))?.title || undefined; }
      catch (err) { composer.say(t('session.titleSuggestFailed', { error: err?.message ?? String(err) }), true); return undefined; }
      finally { setEntry('header', { busy: false }); }
    },
    todo: () => todo?.toggle(),
    toc: (button) => toc.toggle(button),
    browser: (button) => toggleBrowser(button),
    more: (button) => openThreadMenu(button),
    openSidebar: () => host.openSidebar?.(),
    back: closeThread,
    close: closeThread,
  });
  adoptOpenSidebar(head.side);
  /** 頭の store の 1 つの欄を、変わった所だけ書き換える */
  function setEntry(key, patch) {
    const now = head.store.getState()[key];
    if (Object.keys(patch).every((k) => Object.is(now[k], patch[k]))) return;
    head.store.setState((s) => ({ [key]: { ...s[key], ...patch } }));
  }
  const { strip: subs, entry: subsButton, wrap: subsWrap, usageChip, runChip } = composer.work;
  const subsChip = createBackgroundChip(subsButton);
  subsWrap.hidden = true;
  const contextStore = createThreadContextStore();
  const syncComposerStrip = () => composer.syncStripVisible();
  const usage = host.composerUsage?.({ chip: usageChip, column: root, onVisibility: syncComposerStrip });
  let usageRunShown = false;   // 使用量の札が引く bot の実行先があるか（スマホの ⋮ の「使用量」を出すか）
  root.append(head.el, frame, composer.el);
  composer.bindDropZone(root);
  wireAttachmentZoom(log, host);
  const deck = createDeck({ view, body, feed: feedRoot, thread: root, top, resizeLabel: () => t('channels:thread.width'), subscribe: onLanguageChange });
  // 一覧に戻るときは見出しを再利用する。ページ自体を破棄するときだけ購読を外す。
  addEventListener('pagehide', event => {
    if (event.persisted) return;
    deck.dispose();
    head.unmount();
  });
  const calls = host.conversationCalls;
  const callRoom = () => conversationRoom(S.channel, S.threadId, S.posts[0]);
  calls?.subscribe(() => { if (S.ready && S.threadId && !root.hidden) { paintHead(); paintAll(); } });

  const nearBottom = () => !S.nextAfter && log.scrollHeight - log.scrollTop - log.clientHeight < NEAR_BOTTOM;
  // 末尾へ送るのは、Chats と共通の追従部品（web/scroll-follow.mjs）。投稿は仮の高さ（content-visibility）で並び、
  // 描かれると実寸に伸び、ツールのカードも後から足されるので、1 回送るだけでは最新の投稿が画面の下に取り残される（#530）。
  // 利用者がスクロールし始めたら止まる。遡りで古い行を足す間・投稿へ送る間も止める（末尾へ引き戻さない）
  // 行が実寸に伸びるのは末尾へ送った数コマあと（実測で約 50ms）なので、Chats（3 コマ）より長く落ち着くのを待つ
  const scrollFollow = createScrollFollow(log, { atBottom: () => nearBottom(), bottomPx: NEAR_BOTTOM, calmFrames: SETTLE_CALM_FRAMES, maxFrames: SETTLE_MAX_FRAMES });
  const toBottom = () => { scrollFollow.scrollToEnd(); markRead(); };

  // 画面外の投稿の実寸の確定も Chats と同じ部品（web/history-heights.mjs）。末尾の近くを先に実寸にしてから末尾へ送る
  const heights = createHeightSettler({
    log, thread: replies, atBottom: nearBottom, rowSelector: '.post', allSelector: '.post',
    anchorRow: (rows) => {
      const box = log.getBoundingClientRect();
      const line = box.top + Math.min(NEAR_BOTTOM, box.height / 3);
      let lo = 0, hi = rows.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (rows[mid].getBoundingClientRect().bottom > line) hi = mid; else lo = mid + 1; }
      return rows[lo] ?? null;
    },
  });

  // ---------------------------------------------------------------- 会話の移動（Chats と同じ部品）
  // 発言の並びは、投稿の列のあなたの投稿（根と返信）。吹き出しは .post-body（あなたの投稿は dataset.raw に原文）
  const narrow = matchMedia('(max-width: 700px)');
  const coarse = matchMedia('(pointer:coarse)');
  // スレッドを開いたときは入力欄へ入る。スマホ（タッチ・幅 700 以下）では入らず、丸は畳んだ形で出す
  // （開くたびにキーボードが出て画面が半分隠れるため）。返信先を選んだときなど、人が入力へ向かう操作では入る
  const focusOnOpen = () => { if (!(narrow.matches && coarse.matches)) composer.focus(); };
  const pendingIds = new Set();
  const nav = createConversationNav({
    pendingCount: () => S.nextAfter ? pendingIds.size : null,
    frame, log, thread: log, narrow, scrollToEnd: () => S.nextAfter ? void load() : toBottom(), isRunning: () => liveBots().length > 0,
    rows: {
      users: (box) => [...box.querySelectorAll('.post[data-author="human"]:not(.deleted)')],
      rowOf: (user) => user,
      bodyOf: (user) => user.querySelector('.post-body'),
      whenOf: (user) => user.querySelector('.post-when')?.textContent ?? '',
      subtree: true,
    },
  });
  createConversationRail({ frame, log, thread: log, nav, narrow, createTip: createRailTipPresentation });
  // 入力欄は履歴の下端に重ねる。高さを --composer-h に入れて、末尾の余白・最新へ・末尾の判定をチャットと同じ規則で上げる
  watchComposerOverlay({
    frame, composer: composer.el, pill: composer.composer.els.cbox, log, atBottom: nearBottom,
    onHeight: (px) => nav.setBottomInset(px),
  });
  narrow.addEventListener('change', () => paintPlaceholder());
  const toc = createConversationToc({
    thread: log, log, nav, preview: host.filePreview, narrow, button: head.tocButton, presentEntry: (view) => setEntry('toc', view),
    openSheet: host.openTocSheet, createRows: host.createTocRowsPresentation,
    // 項目: あなたの投稿 = 発言、bot・AI の投稿 = 返答、投稿の中のツールのカード = ツール
    entriesOf: ({ turns, kinds, turnInfo }) => {
      const turnOf = new Map(turns.map((x, i) => [x.row, i]));
      const out = [];
      let turn = -1;
      for (const node of log.querySelectorAll('.post:not(.deleted)')) {
        const body = node.querySelector('.post-body');
        const at = node.querySelector('.post-when')?.textContent ?? '';
        if (turnOf.has(node)) {
          turn = turnOf.get(node);
          out.push({ kind: 'user', turn, row: node, el: node, bodies: [body].filter(Boolean), at: turnInfo(turns[turn]).at, pending: kinds[turn] === 'pending' });
          continue;
        }
        if (body?.textContent.trim()) out.push({ kind: 'answer', turn, row: node, el: node, bodies: [body], at });
        // 閉じた作業ログのカードはまだ DOM に無い。件数・検索の対象は入力と結果の文から先に項目へ載せ、
        // 実際に印す・飛ぶときに paintDeferredBody が作業ログを組み立てて本物のカードへ差し替える（項目の el は目次が差し替える）
        for (const item of node.querySelectorAll('.tc, .th-worklog')) {
          if (item.matches('.tc')) { if (!item.parentElement.closest('.tc')) out.push({ kind: 'tool', turn, row: node, el: item, at }); continue; }
          for (const meta of item.toolEntries ?? []) {
            if (meta.card?.isConnected) continue;
            // DOM の要素ではなく、目次が読む分だけを持つ仮の項目（まだ描いていないカードの代わり）
            const shell = {
              toolResultText: meta.output, toolInput: meta.input, toolLabel: meta.name,
              querySelector: () => null, querySelectorAll: () => [],
              paintDeferredBody: () => {
                item.buildWorklog?.();
                meta.card?.paintDeferredBody?.();
                return meta.card;
              },
            };
            out.push({ kind: 'tool', turn, row: node, el: shell, at });
          }
        }
      }
      return out;
    },
  });
  // ToDo: Chats と同じ部品（web/session-todo.mjs）。スレッドの bot の会話（activeSession）のものを出す。client.mjs が host.todo で組み立てる。
  // 狭い画面は頭に ToDo の入口を置かず、⋮ のメニューに「ToDo · n/m 完了」を出す（未確認の変更は ⋮ の点で知らせる）
  const todo = host.todo?.({
    host: root, header: head.top, entry: head.todoButton, narrow, moreButton: head.moreButton,
    presentEntry: (view) => setEntry('todo', view), onChange: () => paintMore(),
    openTask: (taskId) => { todo.close(); host.background?.open(scope, `t:${taskId}`); },
    botForSession: (sessionId) => botOfSession(sessionId),
    // 「会話で答える」: 項目に開いた文字の質問（あなた待ち）があれば、質問した発言のリンクをその場所の入力欄へ入れる（web/ui/composer/waits-hub.mjs）。
    // 無ければ ToDo を閉じて、このスレッドの入力欄へ
    answer: (item) => { if (!(item?.id && answerTodoWait(item.id))) composer.focus(); },
    // bot の行の「スレッド名 ↗」: このスレッドのほかの bot が作った項目も、今のスレッドなので出さない
    // ほかのホストの面は手元の一覧に行が無いので、このスレッドの bot の会話（スレッドの記録）で見る
    isHere: (sessionId) => {
      if (host.viewHostId?.()) return Object.values(S.thread?.sessions ?? {}).includes(sessionId);
      const bot = viewRows(host).find((s) => s.id === sessionId)?.bot;
      return Boolean(bot && bot.channelId === S.channelId && (bot.threadId ?? null) === (S.threadId ?? null));
    },
  });
  const syncTodo = () => todo?.load(S.threadId && S.ready ? threadTodoSession(S.thread, lastTurn()) : null);

  // 狭い画面だけの ⋮（広い画面は CSS が隠す）。頭に「# チャンネル」と題（押すと変えられる・✦）、
  // 項目は検索・ブラウザー（使えるとき）・ToDo。700px 以下は頭の行にこれらの入口が無い（スレッドに通話は無い）
  function paintMore() { setEntry('more', { hidden: false, changed: Boolean(todo?.hasUnseen()) }); }
  paintMore();
  const paneWrites = threadWrites({ invoke: (op, args) => host.invoke(op, args), channelId: () => S.channelId, t, notify,
    statusOf: (id) => (id === S.threadId ? S.thread?.statusId ?? '' : '') });
  function openThreadMenu(button) {
    const browser = head.store.getState().browser;
    // 項目の並びと絵は Chats の狭い画面の「⋮」と同じ部品（web/conversation-usage.mjs の conversationMenuItems）。
    // 使用量・コンテキストは、スマホで入力欄の上の帯に出さない分（web/style.css）をここで見せる
    const percent = usage?.currentPercent();
    const info = contextInfo();
    const items = conversationMenuItems({
      phone: true,
      search: { label: t('nav.toc.search'), onClick: () => toc.open(button) },
      browser: !browser.hidden && { label: browser.label, onClick: () => toggleBrowser(button) },
      todo: Boolean(todo?.sessionId()) && { label: todo.label(), hint: todo.hasUnseen() ? () => el('span', 'hint todo-menu-dot') : null, onClick: () => todo.open() },
      usage: usageRunShown && { label: t('usage.header.title'), hint: percent == null ? null : () => menuMeter(percent), onClick: () => usage.open(button) },
      compact: Boolean(info) && { label: t('compaction.short'), hint: contextMetrics(info).percent == null ? null : () => menuMeter(contextMetrics(info).percent), onClick: () => openContextSheet(button) },
    });
    // スレッドの状態・アーカイブ・題・作業ディレクトリ・セッション ID（流れの根の投稿の ⋯ と同じ項目。web/channels/thread-menu.mjs）
    if (S.threadId && Array.isArray(S.channel?.threadStatuses)) {
      const id = S.threadId;
      const row = { threadId: id, statusId: S.thread?.statusId ?? '', title: threadTitle(), cwd: S.thread?.initialCwd ?? null, sessions: S.thread?.sessions ?? {} };
      if (row.statusId && row.statusId !== ARCHIVE_STATUS && !S.channel.threadStatuses.some((s) => s.id === row.statusId)) row.statusId = '';
      const { head: top, tail } = threadMenuItems({ t, row, carry: carryItems(host, { ...row, hostId: S.hostId }, S.channel),
        statuses: S.channel.threadStatuses, writable: !S.channel.archivedAt,
        act: threadActs(paneWrites, id, { notify, botName: (botId) => S.bots.get(botId)?.name ?? botId }) });
      items.push({ sep: true }, ...top, { sep: true }, ...tail);
    }
    const channel = S.channel?.home ? t('channels:side.home') : `${S.channel?.kind === 'channel' ? '# ' : ''}${S.channel?.name ?? ''}`;
    const r = button.getBoundingClientRect();
    host.showMenu(r.right, r.bottom + 4, items, narrow.matches ? head.menuTitle(channel, () => host.closeMenu?.()) : null, { alignRight: true });
  }

  // Ctrl+F（macOS は ⌘F）: スレッドを見ている間は、虫眼鏡と同じ面（目次と検索）を開いて検索欄へ。Chats の会話の Ctrl+F より先に受ける
  document.addEventListener('keydown', (event) => {
    const mac = isMac();
    if (event.defaultPrevented || isComposingKey(event) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'f'
      || (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey)) return;
    if (!watching() || !S.threadId || !S.ready || pageBody.classList.contains('settings') || document.querySelector('dialog[open]')) return;
    const field = event.target;
    // 入力欄（このスレッドの返信欄）と目次の検索欄では奪う。ほかの入力要素の中では奪わない
    if ((field.matches?.('input,textarea') || field.isContentEditable) && !(root.contains(field) && !field.closest?.('.title-field')) && !field.closest?.('.toc')) return;
    event.preventDefault();
    toc.focusSearch();
  }, true);

  // スレッドを見ていて末尾にいる間は、そのスレッドの既読を返信まで進める。
  let readTimer = null, readSent = 0;
  const watching = () => pageBody.classList.contains('channels') && deck.state !== 'feed'
    && (host.isForeground?.() ?? document.visibilityState !== 'hidden');
  // 見ていない間に接続が戻ったとき、ToDo の読み直しを見えるようになるまで先送りした印
  let staleTodo = false;
  function flushStaleTodo() {
    if (!staleTodo) return;
    staleTodo = false;
    todo?.reconnected();
  }
  function markRead() {
    if (S.nextAfter) return;
    host.completionPresenceChanged?.();
    clearTimeout(readTimer);
    readTimer = setTimeout(() => {
      if (!S.threadId || !S.ready || !watching() || !nearBottom()) return;
      const at = shownReadPosition(S.posts.slice(1));
      if (at <= readSent) return;
      const { channelId, threadId, seq } = S;
      readSent = at;
      const hostId = host.viewHostId?.();
      if (hostId && host.readOffline?.(hostId, [[threadId, at]])) return;
      host.invoke('channels.markRead', { channelId, threadId, at }).catch(() => {
        if (S.seq === seq && readSent === at) readSent = 0;
      });
    }, 300);
  }
  document.addEventListener('visibilitychange', () => { syncWatch(); if (watching()) markRead(); });

  // ---------------------------------------------------------------- 書きかけの流し
  // 開いているスレッドの bot の返事の書きかけを、保存より先に流してもらう。サーバーの接続の「スレッド」の枠（watchSession の slot: 'thread'）。
  // 見ている間だけ宣言し、閉じた・別のスレッドを開いた・Chats へ移った・隠れたら外す。宣言の返事に、いま書いている途中の分の写しが入っている
  let watched = '';     // 宣言しているスレッド（`channelId\nthreadId`）。空は宣言なし
  let watchSeq = 0;
  function syncWatch({ force = false } = {}) {
    const want = S.channelId && S.threadId && watching() ? `${S.channelId}\n${S.threadId}` : '';
    if (!force && want === watched) return;
    const seq = ++watchSeq;
    watched = want;
    streams.clear();
    if (!want) { host.watchSession({ sessionId: '' }).catch(() => {}); return; }
    host.watchSession({ channelId: S.channelId, threadId: S.threadId })
      .then((got) => { if (seq === watchSeq && watched === want) streams.snapshot(got?.threadStream); })
      .catch(() => { /* 流れが無くても、投稿は保存のたびに更新される */ });
  }
  /** 書きかけの流しの相手: その会話の最後の投稿（作業中のもの）と、その前に確定した同じ会話の投稿の本文（古い順） */
  function streamChain(sessionId) {
    let at = -1;
    for (let i = S.posts.length - 1; i >= 0; i--) {
      const p = S.posts[i];
      if (p.turn?.sessionId === sessionId && !p.deletedAt) { at = i; break; }
    }
    const post = S.posts[at];
    if (!post || !LIVE.has(post.state)) return null;
    const before = [];
    for (let i = at - 1; i >= 0 && before.length < 6; i--) {
      const p = S.posts[i];
      if (p.turn?.sessionId === sessionId && !p.deletedAt) before.unshift(p.text ?? '');
    }
    return { post, before };
  }
  const streams = createThreadStream({
    chainFor: (sessionId) => (S.ready ? streamChain(sessionId) : null),
    repaint: (id) => repaint(id),
    nearBottom: () => nearBottom(),
    follow: () => { log.scrollTop = log.scrollHeight; },
  });

  // ログイン切れで止まった返事の行（［ログインし直す］・ログイン後の送り直し）
  const loginExpired = createLoginExpired({
    host,
    // 同じ投稿の参照のまま描き直すので、React の show でなく 1 件ずつの repaint を使う（web/channels/post.mjs の fillPost が行を描き直す）
    onChange: () => { if (S.ready && S.threadId) for (const p of S.posts) repaint(p.id); },
    retry: async (id) => { const p = S.index.get(id); return p ? retryTurn(p) : false; },
  });

  // ---------------------------------------------------------------- 発言者・bot
  const ctx = {
    loginExpired,
    liveSince: (post) => S.thread?.liveSince?.[post.turn?.botId],
    host,
    get bots() { return S.bots; },
    // ほかの人の名前（組織の名簿。同意の無い PC では引けず「メンバー」）
    person: (uid) => S.personOf?.(uid) ?? null,
    // チャンネルの人（bot の投稿の「〇〇さんの依頼」を出すか。post.mjs の requesterLabel）
    people: () => S.people ?? null,
    summaryOf: () => null,
    threadOf: () => null,
    // 一覧を閉じて一部だけ読んでいる間は行が無いことがある: 足してもらい、届いたら名前を描き直す
    sessionTitle: (id) => {
      const title = viewRows(host).find((s) => s.id === id)?.title ?? null;
      if (title == null && id) void host.ensureListRows?.([id]).then((added) => { if (added && S.ready) paintAll(); });
      return title;
    },
    streaming: (p) => streams.streaming(p),   // 書きかけが出ている投稿（状態の行を「書いている」にする。web/channels/post.mjs）
    actions: {
      react: (p, emoji, on, had) => react(p, emoji, on, had),
      quick: (p, emoji) => react(p, emoji, true, false),
      // スレッドの中の吹き出しは「この投稿に返信」: その投稿を返信先に選ぶ（流れの「スレッドで返信」と同じアイコン。承認済み 2026-12-04）
      openThread: (p, opener) => selectAnswerTarget(p, opener),
      replyLabel: () => t('channels:thread.replyToPost'),
      menu: (p, x, y, anchor) => openMenu(p, x, y, anchor),
      // 失敗した返事の［やり直す］（最後の投稿のときだけ。web/channels/retry.mjs）
      canRetry: (p) => !threadReadOnly() && Boolean(retrySource(S.posts, p)),
      retry: (p) => retryTurn(p),
    },
  };

  async function loadBots() {
    try {
      const got = await host.invoke('bots.list');
      S.bots = new Map((got?.bots ?? []).map((b) => [b.id, shownBot(b, t)]));
    } catch { /* 定義が引けなくても投稿は出る */ }
  }
  const youInitial = () => [...t('channels:feed.you')][0] ?? '?';
  const memberBots = () => (S.channel?.members ?? []).map((id) => S.bots.get(id)).filter(Boolean);
  /** いま作業中（作業中・あなた待ち）の bot。ターンの投稿の状態から引く（同じ bot は 1 つ） */
  const liveBots = () => {
    const ids = [];
    for (const p of S.posts) if (p.turn?.botId && LIVE.has(p.state) && !p.deletedAt && !ids.includes(p.turn.botId)) ids.push(p.turn.botId);
    return ids.map((id) => S.bots.get(id) ?? { id, name: t('channels:feed.unknownBot'), icon: '' });
  };
  function threadReadOnly() {
    return Boolean(S.thread?.deletedBot && !Object.keys(S.thread.sessions ?? {}).some(id => S.bots.has(id)));
  }
  /** 入力欄の `@名前` を顔＋名前の塊にする bot（今ある bot の全員。メンバーでない bot も、書けば投稿のときメンバーに足される） */
  const allBots = () => [...S.bots.values()].filter((b) => !b.plain);
  /** @ で呼べる bot。人どうしの DM では呼べない */
  const mentionableBots = () => (S.channel && S.channel.kind !== 'direct' ? allBots() : []);
  /** @ の一覧に出す bot: チャンネルのメンバー。メンバーがまだいないチャンネルは、いる bot の全員（選べば投稿のときメンバーに足される） */
  const callableBots = () => (memberBots().length ? memberBots() : mentionableBots());
  // 人がいれば「メンバー」の見出しで人が先・bot が後（web/channels/channel-people.mjs）。いなければ今の並び
  function candidates() {
    const live = new Set(liveBots().map((b) => b.id));
    return mentionCandidates({
      people: S.people, selfUid: getSelfPerson().uid ?? null, memberBots: memberBots(), bots: callableBots(), t,
      botRow: (b) => ({ id: b.id, name: b.name, icon: b.icon, iconImage: b.iconImage, color: b.color, backend: b.backend ?? null,
        // i18n-dynamic: channels:feed.botState.
        hint: live.has(b.id) ? t(`channels:feed.botState.${S.posts.findLast((p) => p.turn?.botId === b.id && LIVE.has(p.state))?.state ?? 'working'}`) : '' }),
      you: () => ({ id: 'you', name: t('channels:feed.you'), icon: youInitial(), you: true, hint: '' }),
    });
  }
  /** チャンネルの人を読み直す（読み込み・顔ぶれが変わったとき）。人の名前が替われば投稿を描き直す */
  async function loadPeople(channel, seq = S.seq) {
    const got = await loadChannelPeople(host, channel);
    if (seq !== S.seq) return;
    const before = JSON.stringify(S.people);
    S.people = got;
    S.personOf = personLookup(got);
    // paintAll は同じ投稿の行を描き直さない（web/ui/channels/ChannelPosts.tsx は投稿の同一性が変わったときだけ描く）ので、
    // 名簿が後から届いたときは、並んでいる行を 1 つずつ描き直して、人のメンションを塊にする（流れの repaintAll と同じ）
    if (S.ready && JSON.stringify(got) !== before) { for (const p of S.posts) repaint(p.id); paintAll(); }
  }
  /** 誰も @ していない文に勧める bot。作業中の bot が 1 体ならその bot に届くので勧めない。それ以外はこのスレッドで最後に返事をした bot */
  function suggestion() {
    if (liveBots().length === 1) return null;
    const last = S.posts.findLast((p) => p.author?.kind === 'bot' && S.bots.has(p.author.botId));
    return (last && S.bots.get(last.author.botId)) || callableBots()[0] || null;
  }
  function paintPlaceholder() {
    const to = receiver();
    syncUsage(to);
    // 狭い画面は短く「スレッドに返信」だけ
    if (window.matchMedia?.('(max-width: 700px)').matches) { composer.setPlaceholder(t('channels:thread.composer.placeholder')); composer.refresh(); return; }
    const live = liveBots();
    // 送信の近道は、指で使う画面には出さない（Chats の入力欄と同じ）
    const keys = window.matchMedia?.('(pointer:coarse)').matches ? '' : ` · ${t('channels:feed.composer.sendKeys')}`;
    // 受ける bot に追従する: その bot が作業中なら「作業中でも届きます」、そうでなければ「〜に届きます」
    const text = to && live.some((b) => b.id === to.id) ? t('channels:thread.composer.working', { name: to.name })
      : to ? t('channels:thread.composer.to', { name: to.name })
        : live.length === 1 ? t('channels:thread.composer.working', { name: live[0].name }) : t('channels:thread.composer.placeholder');
    composer.setPlaceholder(text + keys);
    composer.refresh();
  }

  /**
   * その bot が、このスレッドでいま実際に動いている先。使用量の札と入力欄の「ロゴ + モデル」の札はこれを読む
   * （チャットと同じく、会話の行 → 最後の返答の記録 → bot の定義。bot の定義は会話がまだ無いときの頼り。web/channels/agent-run.mjs）
   */
  function runOf(bot) {
    const sessionId = bot ? S.thread?.sessions?.[bot.id] : null;
    const row = sessionId ? viewRows(host).find((x) => x.id === sessionId) ?? null : null;
    return liveRun({ bot, row, posts: S.posts });
  }
  // 実際に動いているエージェントのモデルの一覧が届いたら、札・使用量・返答の頭を描き直す
  const vocab = runVocab(host);
  vocab.onChange(() => {
    if (!S.ready || !S.threadId) return;
    syncUsage();
    if (S.posts.some((p) => p.notice)) paintAll(); else repaintTurns();
  });
  runChip.addEventListener('click', () => { const bot = receiver(); if (bot) openBotRun(host, bot.id); });
  const threadShown = () => Boolean(S.ready && S.threadId && pageBody.classList.contains('channels') && deck.state !== 'feed');
  function syncUsage(bot = receiver()) {
    const shown = threadShown();
    // 札・文脈の目盛りが引く bot の会話の行（一覧を閉じて一部だけ読んでいる間は無いことがある。届くと sessionsRefreshed が描き直す）
    if (shown) void host.ensureListRows?.(Object.values(S.thread?.sessions ?? {}));
    const run = shown ? runOf(bot) : null;
    usageRunShown = Boolean(run);
    if (run) vocab.want(run);
    const models = run ? vocab.models(run) : null;
    usage?.show(usageArg(run, models));
    paintRunChip(runChip, { bot, run, models, backendLabel: run ? backendLabelOf(host, run.backend) : '' });
  }
  // ⋮ の「コンテキスト」の面が読む、いま入力欄の上の帯（スマホでは出さない）が引いている bot の会話の文脈。複数の bot がいても、帯と同じ 1 体
  let contextNow = null;
  let contextSheetPaint = null;
  function setContextNow(next) {
    contextNow = next;
    composer.setContext(next);
    contextSheetPaint?.();
  }
  function syncContext() {
    if (!threadShown()) { setContextNow(null); return; }
    const target = pickThreadContextTarget({ thread: S.thread, posts: S.posts, bots: S.bots });
    if (!target) { setContextNow(null); return; }
    void host.ensureListRows?.([target.sessionId]);   // 行が届くと sessionsRefreshed がここを呼び直す
    const context = contextStore.read(target.sessionId, viewRows(host));
    setContextNow({ target, context });
  }
  /** 使用量の面（ContextUsage）へ渡す形。Chats と同じ組み立て（conversationMenuItems の「コンテキスト」の項目と面）。出す値が無ければ null */
  function contextInfo() {
    const context = contextNow?.context;
    if (!context || !(context.usage || context.compactionAt)) return null;
    const sessionId = contextNow.target.sessionId;
    const row = viewRows(host).find((s) => s.id === sessionId);
    const backendId = row?.backend || contextNow.target.bot?.backend || '';
    // ほかのホストの面は、エージェントと自動圧縮の設定もそのホストのもの（手元の設定を混ぜない）
    const at = host.viewHostId?.();
    const backend = (at ? host.hostAgents?.listOn(at) : host.state?.backends)?.find((b) => b.id === backendId);
    return contextInfoOf({
      usage: context.usage, auto: (at ? host.hostAgents?.prefsOn(at) : host.state?.prefs)?.autoCompaction, backend,
      session: { autoCompactionOff: row?.autoCompactionOff, contextLimit: context.limit, bot: context.bot },
      compact: Boolean(backend?.capabilities?.compact), agent: backend?.label ?? backendId,
      scheduled: context.compactionAt ? compactTime(context.compactionAt) : null,
    });
  }
  /** ⋮ の「コンテキスト」: Chats と同じシート（createConversationSheet）に、読むだけの文脈の使用量。bot が複数のときは、帯と同じ bot の名前を題に添える */
  function openContextSheet(button) {
    const opened = contextNow?.target;
    const subject = opened?.multiBot ? opened.bot?.name : '';
    const sheet = createConversationSheet([subject, t('compaction.short')].filter(Boolean).join(' · '), button);
    const usageView = mountContextUsage(sheet.body);
    const paint = () => {
      const info = contextInfo();
      if (!info || contextNow.target.sessionId !== opened?.sessionId) { sheet.dismiss(); return; }
      usageView.paint(info);
    };
    contextSheetPaint = paint;
    sheet.dialog.addEventListener('close', () => {
      if (contextSheetPaint === paint) contextSheetPaint = null;
      usageView.dispose();
    }, { once: true });
    paint(); sheet.open();
  }

  /**
   * @ の無い返信を受ける bot（サーバーの宛先の決まりと同じ）。DM はその bot、スレッドは作業中の 1 体 →
   * 最後に答えた bot → 会話を持つ bot。いなければ null（チャンネルでまだ bot が答えていないスレッドは、誰も起きない）
   */
  function receiver() {
    if (S.channel?.kind === 'dm') return S.bots.get(S.channel.botId) ?? memberBots()[0] ?? null;
    const live = liveBots().filter((b) => S.bots.has(b.id));
    if (live.length === 1) return S.bots.get(live[0].id);
    const lastSpoke = S.posts.findLast((p) => p.author?.kind === 'bot' && S.bots.has(p.author.botId))?.author.botId;
    const id = lastSpoke ?? Object.keys(S.thread?.sessions ?? {}).find((b) => S.bots.has(b));
    return id ? S.bots.get(id) : null;
  }
  /**
   * 受ける bot の、このスレッドの会話（「/」の候補・`!`・/compact）。会話がまだ無ければ作業場所だけ。
   * 会話がまだ無いときの作業場所は、サーバーが会話を作るときの決め方（pickCwd）と同じ判定で推す: チャンネルの cwd は bot のフォルダーの中のときだけ使う
   */
  function receiverSession() {
    return sessionOf(receiver());
  }
  /** このスレッドでその bot が持つ会話の作業場所（会話があり cwd が決まっているときだけ。無ければ null で feed-skills 側の places.ensure / of に任せる） */
  function threadPlaceOf(bot) {
    const sessionId = bot ? S.thread?.sessions?.[bot.id] ?? null : null;
    const row = sessionId ? viewRows(host).find((x) => x.id === sessionId) : null;
    return row?.cwd ? { cwd: row.cwd, backend: row.backend || bot.backend || '' } : null;
  }
  /** 本文で @ した bot にも同じ形で引く（会話がまだ無い bot は、作業場所を receiver と同じ判定で推す。流れの欄と同じ考え方） */
  function sessionOf(bot) {
    if (!bot) return null;
    const sessionId = S.thread?.sessions?.[bot.id] ?? null;
    const row = sessionId ? viewRows(host).find((x) => x.id === sessionId) : null;
    if (!row?.cwd) places.warm([bot]);
    // 行が無い会話（まだ読めていない）の cwd は推した値。表示には使うが、`!` の実行には渡さない（guessed）
    return { sessionId, cwd: row?.cwd || places.of(bot, S.channel?.cwd).cwd, backend: row?.backend || bot.backend || '', guessed: !row?.cwd };
  }

  function lastTurn() {
    return S.posts.findLast((p) => p.turn?.sessionId && !p.deletedAt)?.turn;
  }
  /** そのスレッドの bot の会話（右パネルの作業場所の基準・git・ブラウザー）。最後に動いた bot の会話 */
  function activeSession() {
    return lastTurn()?.sessionId ?? Object.values(S.thread?.sessions ?? {}).at(-1) ?? null;
  }
  const sessionIds = () => threadWorkIds(S.thread, S.posts);
  // 右パネルのファイルは会話の持ち主のホストから読む。知らせがまだ届いていない会話も、スレッドを読んだホストで覚える
  function noteSessions() {
    const at = hostOrOwnOrNull(S.hostId);
    if (at) for (const sessionId of sessionIds()) host.noteSessionHost?.(sessionId, at);
  }
  // 返信欄が替わった・使えなくなった: 右パネルの「会話で使う」の出し入れを合わせる（閉じる途中で呼ぶので、後で知らせる）
  const announceInput = () => queueMicrotask(() => {
    if (typeof CustomEvent === 'function') globalThis.document?.dispatchEvent?.(new CustomEvent('pleiad-thread-input'));
  });

  // ---------------------------------------------------------------- サブエージェント（bot が委譲した子）
  /** この会話を持つ bot（スレッドの bot の会話 → bot。一覧は bot ごとに分ける） */
  function botOfSession(sessionId) {
    for (const [botId, sid] of Object.entries(S.thread?.sessions ?? {})) if (sid === sessionId) return S.bots.get(botId) ?? { id: botId };
    const p = S.posts.find((x) => x.turn?.sessionId === sessionId && x.turn.botId);
    return p ? (S.bots.get(p.turn.botId) ?? { id: p.turn.botId }) : null;
  }
  /** client.mjs の一覧・カードに渡す範囲: このスレッドの bot の会話から委譲した子 */
  const scope = {
    get hostId() { return hostOrOwnOrNull(host.viewHostId?.()); },
    sessions: () => sessionIds(),
    group: (sessionId) => {
      const bot = botOfSession(sessionId);
      return { name: bot?.name ?? t('channels:feed.unknownBot'), icon: () => botIcon(bot, 'th-band-icon') };
    },
  };
  /**
   * 中断の確かめが数える範囲: このスレッドと、派生のスレッド（origin で辿れるもの。channels.read の derived から。
   * core/bots/dispatch.mjs の derivedThreads と同じ辿り方。web/channels/stop-scope.mjs）の bot の会話（channels.stopThread が止める範囲）
   */
  // ほかのホストのスレッドを見ているとき、派生のスレッドは手元の索引ではなくそのホストの索引（channels.threads）から辿る（手元の索引にそのスレッドは無い）。
  // { hostId, channelId, threads }。確かめを開いた時に読み直す（readStopMark）。読めていなければ null
  let remoteIndex = null;
  const viewsRemoteHost = () => Boolean(host.viewHostId?.());
  const remoteRows = () => {
    const hostId = host.viewHostId?.();
    return hostId && remoteIndex?.hostId === hostId && remoteIndex.channelId === S.channelId ? remoteIndex.threads : null;
  };
  const stopScope = {
    sessions: () => new Set([...sessionIds(), ...derivedSessionIds(viewsRemoteHost() ? remoteRows() ?? [] : S.derived ?? [], S.channelId, S.threadId)]),
    group: scope.group,
  };
  host.background?.mount(log, scope);
  subsButton.onclick = () => host.background?.open(scope);
  let lastMark;
  function paintThreadMark() {
    if (!head.marks) return;
    const mark = S.threadId && S.thread && threadMarkState(S.thread, host.activityForHost?.() ?? host.state);
    const key = JSON.stringify(mark);
    if (key === lastMark) return;
    lastMark = key;
    const nodes = mark ? threadMarkNodes(mark, { unread: false }) : [];
    paintMarks(head.marks, nodes);
  }
  function paintSubs() {
    paintThreadMark();
    const items = S.threadId && host.background ? host.background.items(scope) : [];
    subsChip.update(items, S.threadId);
    subsWrap.hidden = !items.length;
    syncComposerStrip();
  }
  host.background?.subscribe(paintSubs);
  /** このスレッドの bot の会話が変わった（委譲の子の行を読む範囲）。変わっていなければ何もしない */
  const syncSubs = () => { host.background?.watch(S.threadId && S.ready ? [...stopScope.sessions()] : [], scope.hostId); paintSubs(); };
  /** 作業ログの委譲カードを、Chats と同じ形（状態の印・経過・子の会話への矢印）に仕上げさせる。カードが DOM に入ってから 1 回にまとめる */
  let delegatesQueued = false;
  function paintDelegates() {
    if (delegatesQueued || !host.background) return;
    delegatesQueued = true;
    requestAnimationFrame(() => { delegatesQueued = false; host.background.paint(); });
  }

  // ---------------------------------------------------------------- 見出し・帯
  function paintHead() {
    // # を付けるのはチャンネルの名前だけ（一時チャットは置き場の名前、DM は相手の名前）
    const home = Boolean(S.channel?.home);
    head.setCrumb({ call: calls?.threadEntry(host.viewHostId?.(), S.channel, S.threadId, S.posts[0]), channel: home ? t('channels:side.home') : S.channel?.name ?? '', hash: !home && S.channel?.kind === 'channel' });
    // 人が付けた題があればそれを、無ければサーバーが作った自動の題を出す（どちらも無ければ欄に「無題」が薄く出る）
    const current = S.ready && S.threadId ? S.threadId : null;
    if (head.store.getState().current !== current) head.store.setState({ current });
    setEntry('header', { id: S.threadId, title: threadTitle(), locked: false });
    paintSession();
    syncTodo();
  }
  /** ✦ と右の欄（ブラウザー）が指す bot の会話（activeSession）が変わったときに塗り直す */
  function paintSession() {
    setEntry('header', { unsent: !activeSession() });
    paintBrowser();
  }
  // ブラウザーの入口: チャットと同じ決まり（会話を開いていれば出す）。ホストが右の欄（browserUnify）を返していれば出す。
  // body の browser-unify は部品（web/browser-unify.mjs）が遅れて読み込まれてから付くので、それだけを待つと、
  // 起動してチャットで欄を開かずにスレッドへ来たとき一度も出ない（host.browserAvailable がホストの caps を直接見る）。
  // 押されている印は右の欄の開け閉めに合わせる
  function paintBrowser() {
    const open = Boolean(document.querySelector('#filePreview[data-panel=chrome-window]:not([hidden])'));
    const label = t(open ? 'tabs:address.closePanel' : 'tabs:address.openPanel');
    const available = pageBody.classList.contains('browser-unify') || Boolean(host.browserAvailable?.(hostOrOwnOrNull(host.viewHostId?.())));
    setEntry('browser', { hidden: !S.threadId || !available, expanded: open, label, title: label });
  }
  document.addEventListener('pleiad-browser-availability', paintBrowser);
  new MutationObserver(paintBrowser).observe(pageBody, { attributes: true, attributeFilter: ['class'] });

  // 送信の横の ■: bot が作業中（承認待ちを含む）の間だけ出す。押すとこのスレッドの bot の会話をすべて止める（channels.stopThread）
  let stopBusy = false;
  function isWorking() {
    const th = S.thread;
    const sessions = sessionIds();
    const activity = host.activityForHost?.() ?? host.state;
    const waiting = Array.from(activity?.waitingCards?.values() ?? []).some(card => card.blocking && sessions.has(card.sessionId));
    return waiting || th?.state === 'working'
      || [...sessions].some(id => activity?.runningIds?.has(id))
      || S.posts.some(post => post.turn?.botId && post.state === 'working' && !post.deletedAt);
  }
  function paintStop() {
    composer.setStop({ show: isWorking() || stopBusy, disabled: stopBusy });
  }
  /** ほかのホストの今の状態を読む待ちの上限（ms）。過ぎたら読めなかった扱いにして、止めずにもう一度押すように出す */
  const STOP_READ_MS = 3000;
  /**
   * 確かめを開いた時に、ほかのホストのスレッドの今の状態（走っている応答の印・派生のスレッドの索引）をそのホストから読み直す。
   * ほかのホストのスレッドは知らせが画面に届かず、開いたときの印のまま古くなる（古い印を付けて止めると、サーバーは「応答が替わった」と見て何も止めない）。
   * 手元のスレッドは知らせで常に新しいので読み直さない（null）。読めなければ reject（呼び手は止めずに、もう一度押すように出す）。
   * 更新するのは印（liveSince）だけ。状態（working）まで入れ替えると、確かめを開いている間に ■ が消えて確かめが黙って閉じる
   */
  function readStopMark() {
    const hostId = host.viewHostId?.();
    if (!hostId || !S.threadId || !S.thread) return null;
    const { channelId, threadId } = S;
    return readRemoteStop({ invokeOn: host.invokeOn, hostId, channelId, threadId, timeoutMs: STOP_READ_MS }).then(({ liveSince, index }) => {
      if (S.channelId !== channelId || S.threadId !== threadId || host.viewHostId?.() !== hostId || !S.thread) throw new Error('view changed');
      remoteIndex = index ? { hostId, channelId, threads: index } : null;
      S.thread.liveSince = liveSince;
      syncSubs();            // 派生のスレッドの会話の子も見張りに入れる
      return { ...liveSince };
    });
  }
  /**
   * mark = 確かめを開いた時に走っていた応答の印（開始時刻）。付けて送ると、確かめている間に応答が替わっていたら、
   * サーバーは新しい応答を止めない（止めるものが無ければ何も残さず、成功で返す）。無ければ（確かめを通らない呼び出し）今のものを止める
   */
  async function stopThread(mark = null) {
    if (stopBusy || !S.threadId) return;
    stopBusy = true;
    paintStop();
    try {
      const out = await host.invoke('channels.stopThread', { channelId: S.channelId, threadId: S.threadId, ...(mark ? { turns: mark } : {}) });
      // 何も止めなかった（確かめている間に応答が替わった・終わった）は、黙って閉じずに知らせる。返ったスレッドの今の状態で、替わったのか終わったのかを分ける
      if (out?.stale) composer.say(t(staleNoticeKey(out, isWorking())));
    } catch (err) {
      composer.say(t('channels:thread.stopFailed', { error: err?.message ?? String(err) }));
    } finally {
      stopBusy = false;
      paintStop();
    }
  }

  // ---------------------------------------------------------------- 投稿 1 件
  /**
   * ターンの投稿の作業ログ: 返事の下に畳んで残す、独り言・終わりの報告の文と道具の行。会話の履歴から（まだ読んでいなければ無し）。
   * 開いている・閉じているは、作り直しても同じ要素を使って保つ
   */
  function logSlot(p) {
    const w = windows.get(p.id);
    const messages = w ? tools.messagesOf(w.sessionId) : null;
    if (!messages) return toolCache.get(p.id)?.wrap ?? null;
    const items = logInWindow(messages, w, p.text);
    if (!items.length) return null;
    const running = p.state === 'working';   // 承認待ちの呼び出しは走っていない（弧を出さない）
    const lastCalls = items.findLast((i) => i.kind === 'calls');
    const count = items.reduce((n, i) => n + (i.kind === 'calls' ? i.calls.length : 0), 0);
    const sig = `${items.map((i) => (i.kind === 'text' ? `t${i.text.length}` : signatureOf(i.calls))).join('/')}${running ? '+' : ''}`;
    let c = toolCache.get(p.id);
    if (!c || c.sig !== sig) {
      const prior = c;
      const wrap = prior?.wrap ?? el('details', 'th-worklog');
      if (!wrap.worklogLazyToggle) {
        wrap.worklogLazyToggle = true;
        wrap.addEventListener('toggle', () => { if (wrap.open) toolCache.get(p.id)?.build?.(); });
      }
      const head = el('summary', 'th-worklog-head', count ? t('channels:thread.workLogTools', { count }) : t('channels:thread.workLog'));
      const box = el('div', 'th-worklog-body');
      // 閉じた作業ログは見出し（件数）だけを作る。検索の項目にはカードを作らずに済む材料（入力・結果の文）を持たせ、
      // 開いたとき・検索から指されたときに初めてカードを組み立てる（#531）
      const toolEntries = [];
      for (const item of items) {
        if (item.kind !== 'calls') continue;
        for (const call of item.calls) toolEntries.push({
          index: toolEntries.length, name: call.name, input: call.input, output: resultText(call.result), card: null,
        });
      }
      const build = () => {
        const current = toolCache.get(p.id);
        if (!current || current.built || current.sig !== sig) return;
        const bundles = [];
        const cards = [];
        for (const item of items) {
          if (item.kind === 'text') {
            const text = el('div', 'th-log-text');
            // ほかのホストの面の Markdown の画像は、そのホストの口から読む（web/host-media.mjs。手元はこれまでどおり）
            setHostHtml(text, host.renderAssistantMarkdown(item.text), { hostId: hostOrOwnOrNull(host.viewHostId?.()) });
            box.append(text);
            continue;
          }
          const backend = S.bots.get(p.turn?.botId)?.backend ?? null;
          const built = toolNodes(item.calls, { hostId: hostOrOwnOrNull(host.viewHostId?.()), running: running && item === lastCalls,
            projectTool: host.projectTool,
            subagentTools: host.state?.backends?.find((b) => b.id === backend)?.subagentTools,
            // hostId: 見ているチャンネルのホスト（カードのやり直しをそのホストへ送る。web/history/delegate-cards.mjs）
            link: (card, c) => host.background?.link(card, c.input, c.result, { scope, sessionId: w.sessionId, backend, hostId: hostOrOwnOrNull(host.viewHostId?.()) }) });
          const group = el('div', 'th-tools');
          group.append(...built.nodes);
          box.append(group);
          bundles.push(...built.bundles);
          cards.push(...built.cards);
        }
        // 開いていた行・まとまりは、作り直しても同じ範囲を開けておく
        bundles.forEach((b, i) => { const old = prior?.bundles[i]; if (old) b.restoreView(old.viewState()); });
        cards.forEach((card, i) => { if (toolEntries[i]) toolEntries[i].card = card; });
        current.bundles = bundles;
        current.built = true;
        if (cards.some((card) => card.classList.contains('tc-delegate'))) paintDelegates();
      };
      wrap.toolEntries = toolEntries;
      wrap.buildWorklog = build;
      wrap.replaceChildren(head, box);
      c = { sig, wrap, bundles: [], built: false, build };
      toolCache.set(p.id, c);
      if (wrap.open) build();
    }
    if (c.wrap.open) c.build?.();
    return c.wrap;
  }

  // ---------------------------------------------------------------- 返信の引用（answerTo。承認済み 2026-12-04）
  // 本文の上の 1 行: 細い縦線と「投稿者名・元の投稿の書き出し」。押す・Enter で元の投稿へ移り、.post.flash と同じ 1.2 秒の強調。
  // 元が消えていれば「元の投稿は削除されました」（押せない）。画像だけの投稿は画像のアイコンと「画像」
  /** 読み込み・出来事に載った引用の写し、または読み込み済みの元の投稿 */
  function quoteInfoFor(id) {
    const cached = S.quotes.get(id);
    if (cached) return cached;
    const live = S.index.get(id);
    if (live) {
      return live.deletedAt || live.withdrawnAt ? { id, deleted: true }
        : { id, author: live.author, ...replyExcerpt(live) };
    }
    return null;
  }
  function describeQuote(id) {
    const info = quoteInfoFor(id);
    if (!info || info.deleted) return { deleted: t('channels:thread.quote.deleted') };
    const name = authorInfo(info.author, ctx).name;
    const excerpt = quoteText(info);
    return { name, excerpt, image: info.image, jumpLabel: t('channels:thread.quote.jump', { name, excerpt }), jump: () => void jumpToPost(id) };
  }

  /** fillPost の後に足すもの: 提示（可視化はインライン）と、その下に畳んだ作業ログ。会話そのものを開く入口は投稿の ⋯（openMenu） */
  function decorate(node, p, kept = null) {
    const main = node.querySelector(':scope > .post-main');
    if (!main || p.deletedAt) return;
    const bodyEl = main.querySelector('.post-body');
    let below = bodyEl;
    // bot へ届く前のあなたの投稿: 本文の下の 1 行（送信中 ＋［編集］［取り消す］。Chats の送信待ちの吹き出しと同じ。入力欄の上のカードは無い）
    const held = S.pending.find((x) => x.postId === p.id);
    if (held) {
      const line = el('div', 'outbox-status');
      host.projectTool.unsentMessage(line, { kind: 'queued', act: { edit: () => composer.pendingAction(p.id, 'edit'), cancel: () => composer.pendingAction(p.id, 'cancel') } });
      bodyEl.after(line);
      below = line;
    }
    if (kept) below = kept.box;
    else if (p.presents?.length) {
      const box = el('div', 'post-presents');
      for (const ev of p.presents) {
        try { box.append(host.renderPresent(savedEvent(ev), p.turn?.sessionId, hostOrOwnOrNull(host.viewHostId?.()))); } catch { /* 描けない提示は飛ばす */ }
      }
      if (box.childElementCount) { box.dataset.presentsKey = presentsKey(p); bodyEl.after(box); below = box; }
    }
    // 確定前の書きかけは本文のすぐ下（提示・作業ログより上。本文の続きとして読める位置）
    if (p.turn?.sessionId) streams.attach(bodyEl, p);
    if (p.turn?.sessionId) {
      const slot = logSlot(p);
      if (slot) below.after(slot);
    }
    if (p.answerTo) return { before: bodyEl, quote: describeQuote(p.answerTo) };
  }

  // システムの行。使用量の上限の知らせ（Post.notice）は、値（エージェント・モデル）をロゴつきの太字にする。
  // 切り替えた知らせはチャットの設定の跡と同じ形（小さい字・時刻は右端）。止めた知らせは今までどおりの行
  const describeSystem = (p) => {
    const call = describeCall(calls, host.viewHostId?.(), p, ctx);
    if (call) return call;
    if (p.author?.kind !== 'system' || p.notice?.kind === 'noCandidate') return undefined;
    const row = { text: p.text ?? '', time: p.state === 'stopped' ? whenText(p.at) : undefined };
    if (p.notice?.kind === 'initialCwd') return { ...row, trace: true, time: whenText(p.at) };
    // 通話の終わり: 自分の PC に写したページがあれば、その下に「開く」の行（自分の画面だけ。web/call/pages.mjs）
    if (p.notice?.kind === 'callEnded') {
      const page = !calls && p.notice.keep !== false && p.notice.call ? host.callPages?.saved(p.notice.call) : null;
      return page ? { ...row, saved: { title: page.title, where: t('channels:call.saved.where'), openLabel: t('channels:call.saved.open'), open: page.open } } : row;
    }
    const notice = postNoticeParts(p, ctx);
    if (!notice) return row;
    const trace = notice.kind === 'limitSwitched';
    return { ...row, parts: notice.parts, logo: agentLogo, trace, time: trace ? whenText(p.at) : row.time };
  };
  // 提示の中身（可視化の iframe）。同じ提示のまま投稿が描き直されるとき（返事・作業の更新のたび）は、描いた枠を DOM の中で動かさず残す
  // （動かすと iframe が読み直され、可視化の中のスクロール・［広げる］が失われる）。中身（どの提示か）が変わったときだけ作り直す
  const presentsKey = (p) => JSON.stringify([p.turn?.sessionId ?? null, p.presents ?? []],
    (_, v) => typeof v === 'string' && v.length > 256 ? `${v.length}:${v.slice(0, 64)}:${v.slice(-64)}` : v);
  function keptPresents(node, p) {
    if (p.deletedAt || !p.presents?.length) return null;
    const main = [...node.children].find((c) => c.classList.contains('post-main'));
    const box = main && [...main.children].find((c) => c.classList.contains('post-presents'));
    if (!box || box.dataset.presentsKey !== presentsKey(p)) return null;
    return { main, box };
  }
  const paintPost = (node, p) => {
    const flashing = node.classList.contains('flash');
    const kept = keptPresents(node, p);
    fillPost(node, p, ctx, kept);
    const quote = decorate(node, p, kept);
    if (flashing) node.classList.add('flash');
    return quote;
  };
  const firstPost = host.createChannelPosts(rootSlot, paintPost, describeSystem);
  const replyPosts = host.createChannelPosts(replies, paintPost, describeSystem);
  // 通話のページを写した・消された: 開いているスレッドに通話の終わりの行があれば、「開く」の行を描き直す
  host.callPages?.subscribe(() => { if (S.ready && S.threadId && S.posts.some((p) => p.notice?.kind === 'callEnded')) paintAll(); });
  const postElement = (id) => firstPost.nodes.get(id) ?? replyPosts.nodes.get(id);
  const postRows = (id) => firstPost.nodes.has(id) ? firstPost : replyPosts;
  function repaint(id) {
    const p = S.index.get(id);
    const old = postElement(id);
    if (!p || !old) return;
    if (p.author?.kind === 'system') { paintAll(); return; }
    // 通知の一覧・目次から着いた直後の強調（flash）は、bot の返事の更新で描き直されても消さない（クラスが書き換わっても同じ動きが続く）
    postRows(id).repaint(p);
    paintDelegates();
  }
  const repaintTurns = (sessionId) => { for (const p of S.posts) if (p.turn && (!sessionId || p.turn.sessionId === sessionId)) repaint(p.id); };

  /** 並べる返信（末尾に続く消えた返信は畳む。web/channels/post-removal.mjs） */
  const shownReplies = () => shownRows(S.posts.slice(1));

  function paintRdiv() {
    const n = shownReplies().length;
    const running = paintActivity(activity, S.thread, S.posts.slice(1), ctx);
    rdiv.hidden = !n && running;
    rdiv.textContent = n ? t('channels:thread.replies', { count: n }) : running ? '' : t('channels:thread.noReplies');
  }

  function paintReplies() {
    const replies = shownReplies();
    replyPosts.show({ posts: calls?.personal(host.viewHostId?.(), callRoom(), replies, S.threadId) ?? replies });
  }

  function paintAll() {
    const first = S.posts[0];
    const uid = first?.carriedBy;
    if (uid) {
      const self = getSelfPerson();
      const name = S.personOf?.(uid)?.name || (uid === self.uid && self.name) || t('channels:feed.unknownPerson');
      carried.textContent = t('channels:thread.carriedBy', { name });
      if (!carried.parentNode) rootSlot.before(carried);
    } else carried.remove();
    firstPost.show({ posts: first ? [first] : [] });
    paintReplies();
    older.hidden = !S.nextBefore;
    paintRdiv();
    paintDelegates();
  }

  function addPost(p) {
    S.posts.push(p);
    S.index.set(p.id, p);
    paintReplies();
    postElement(p.id)?.classList.add('enter');
    paintRdiv();
    paintDelegates();
  }

  // ---------------------------------------------------------------- 読み込み
  function reset() {
    scrollFollow.stop();
    endJump?.();
    heights.cancel();
    Object.assign(S, { channel: null, posts: [], index: new Map(), thread: null, nextBefore: null, ready: false, queue: [], loadingOlder: null, pending: [], quotes: new Map(), branches: null });
    paintedSingleLocal = undefined;
    answerTarget = null; answerOpener = null; paintAnswerTarget();
    told = { id: null, names: '' }; toldSeq++; fading.clear();
    toolCache.clear(); cards.clear(); tools.forget(); streams.forget(); childHosts.clear();
    perms.replaceChildren();
    syncShellRows();
    carried.remove();
    firstPost.show(); replyPosts.show();
    for (const row of replies.querySelectorAll('.th-branch')) row.remove();
    activity.replaceChildren(); rdiv.textContent = '';
    stopBusy = false; remoteIndex = null; composer.setStop();
    pendingIds.clear();
    nav.reset(); toc.reset();
    todo?.load(null);
    readSent = 0;
    usage?.show({});
    usageRunShown = false;
    setContextNow(null);
    host.background?.watch([]);
    paintSubs();
  }

  let retryLoad = null;   // 読めなかった時の読み直し。ホストがつながったら呼ぶ（hostReady）
  async function load(around) {
    const seq = ++S.seq;
    retryLoad = null;
    const { channelId, threadId } = S;
    // 押してから最新が見えるまでの印（会話の history-open と同じ形。web/history-open.mjs）
    const probe = startHistoryOpen({
      record: host.recordHistoryOpen?.(), pane: 'thread', sessionId: threadId, channelId,
      log, alive: () => seq === S.seq && S.threadId === threadId,
    });
    S.ready = false;
    S.queue = [];
    firstPost.show({ loading: t('channels:thread.loading'), loadingKind: 'thread' });
    try {
      const removed = unshared(host, S.hostId);
      if (removed) throw new Error(removed);
      const [page, channel] = await Promise.all([
        host.invoke('channels.read', { channelId, threadId, around, limit: pageSize(log, true, Boolean(around)) }),
        host.invoke('channels.get', { channelId }).catch(() => null),
        loadBots(),
      ]);
      if (seq !== S.seq) return;
      // 別のチャンネルのスレッドへ移ったら、前のチャンネルの人は使わない。人は描いた後に読み、届いたら描き直す
      if (S.channel?.id !== channel?.id) { S.people = PEOPLE_OFF; S.personOf = null; }
      S.channel = channel;
      if (channel?.kind === 'direct') {
        await loadPeople(channel, seq);
        if (seq !== S.seq) return;
      } else void loadPeople(channel, seq);
      // 黙って終えたターンの消えた投稿は並べない（「削除された投稿」の行を残さない。post.mjs の vanishedTurnPost）
      // 消して 6 秒の［元に戻す］を待っている投稿は、読み直しても消えたまま（maskPending）
      S.posts = maskPending((page.posts ?? []).filter((p) => p.id === threadId || !vanishedTurnPost(p)));
      // 根でない投稿の id で開いた（前の版の DM のスレッドを指すリンクなど）: その投稿があるスレッドへ移る
      const first = page.posts?.[0]?.id;
      if (first && first !== threadId) { navigateHere({ kind: 'channel', id: channelId, threadId: first, postId: threadId }); return; }
      S.index = new Map(S.posts.map((p) => [p.id, p]));
      S.thread = (page.threads ?? []).find((th) => th.threadId === threadId) ?? null;
      pendingIds.clear();
      S.nextAfter = page.nextAfter ?? null;
      S.nextBefore = page.nextBefore ?? null;
      S.derived = page.derived ?? [];
      S.branches = page.branches ?? null;
      for (const q of Object.values(page.quotes ?? {})) S.quotes.set(q.id, q);
      noteSessions();
      S.ready = true;
      void composer.nextActions.load();
      windows = turnWindows(S.posts);
      paintHead();
      paintAll();
      void loginExpired.warm(S.posts);
      probe.paint(S.posts.length);
      paintStop();
      paintPlaceholder();
      syncContext();
      syncSubs();
      ensureChildHosts(receiverSession()?.sessionId);   // 開く前に読んでおく（描画の外。入力欄の描き直しは onChange）
      for (const ev of S.queue.splice(0)) events[ev.type]?.(ev);
      paintPendingPerms();
      refreshPending();
      if (!around) scrollFollow.scrollToEnd();
      heights.prepare();
      markRead();
      probe.shown();
      for (const sid of new Set([...windows.values()].map((w) => w.sessionId))) tools.refresh(sid, { force: true });
      composer.setDisabled(Boolean((threadReadOnly() && !receiver()) || S.channel?.archivedAt), threadReadOnly() ? t('ui:deletedBotReadOnly') : t('channels:feed.archived'));
      announceInput();
      composer.refresh();
      composer.syncEdit();
      markSelected();
      if (seq === S.seq) focusOnOpen();
      requestAnimationFrame(flushReveal);
      paintBranches();
      requestAnimationFrame(() => { if (!around && seq === S.seq) fillFirstScreen(); });
    } catch (err) {
      probe.cancel();
      if (seq !== S.seq) return;
      // 止まっているホストのスレッド: 題は行の口にある物を出す（変えられない）
      const unavailable = () => unshared(host, S.hostId) ?? host.offlineText?.(err);
      const row = unavailable() ? host.otherRows?.()?.channel(S.channelId).flatMap((h) => h.rows).find((r) => r.id === S.threadId) : null;
      if (row) {
        head.store.setState((s) => ({ current: S.threadId, header: { ...s.header, id: S.threadId, title: row.title, locked: true } }));
        composer.setPlaceholder(t('channels:thread.composer.placeholder'));
      }
      retryLoad = failedLoad({ host, state: S, error: err, pane: firstPost, read: () => load(around),
        loading: { loading: t('channels:thread.loading'), loadingKind: 'thread' },
        message: () => unavailable() ?? t('channels:thread.loadFailed', { error: err?.message ?? String(err) }) });
    }
  }

  // 最初に読んだ分が画面に収まって巻けないときは、手前を足す（巻けないと scroll の出来事が来ず、手前を読む入口が無くなる）
  function fillFirstScreen() {
    if (!S.ready || !S.nextBefore || S.loadingOlder || !watching()) return;
    if (log.scrollHeight > log.clientHeight || !log.clientHeight) return;
    const cursor = S.nextBefore;
    const loading = loadOlder(false, Math.min(100, Math.ceil((log.clientHeight - log.scrollHeight) / 84) + 2));
    // 読めなかったとき（カーソルが動かない）は繰り返さない
    if (loading) void loading.then(() => { if (S.nextBefore !== cursor) requestAnimationFrame(fillFirstScreen); });
  }

  function loadOlder(newer = false, limit = scrollPageSize(log, true)) {
    if (S.loadingOlder) return S.loadingOlder;
    if (!(newer ? S.nextAfter : S.nextBefore) || !S.ready) return;
    const loading = readOlder(newer, limit);
    S.loadingOlder = loading;
    void loading.then(() => { if (S.loadingOlder === loading) S.loadingOlder = null; });
    return loading;
  }

  async function readOlder(newer, limit) {
    const seq = S.seq;
    // 手前を読んで足した分を描くまでの印（開くときと同じ形。paint で足した行数）
    const probe = startHistoryOpen({
      record: host.recordHistoryOpen?.(), pane: 'thread', sessionId: S.threadId, channelId: S.channelId,
      phase: 'older', alive: () => seq === S.seq,
    });
    try {
      const page = await host.invoke('channels.read', { channelId: S.channelId, threadId: S.threadId, ...(newer ? { after: S.nextAfter } : { before: S.nextBefore }), limit });
      if (seq !== S.seq) { probe.cancel(); return; }
      const olderPosts = maskPending((page.posts ?? []).filter((p) => !S.index.has(p.id) && !vanishedTurnPost(p)));
      scrollFollow.stop();   // 開いた直後の合わせ直しが残っていても、古い行を足す間は末尾へ引き戻さない（#471）
      const before = log.scrollHeight - log.scrollTop;
      S.posts = newer ? [...S.posts, ...olderPosts] : [S.posts[0], ...olderPosts, ...S.posts.slice(1)];
      for (const p of olderPosts) S.index.set(p.id, p);
      if (newer) {
        S.nextAfter = page.nextAfter ?? null;
        for (const p of olderPosts) pendingIds.delete(p.id);
        if (!S.nextAfter && pendingIds.size) S.nextAfter = S.posts.at(-1)?.id;
        nav.refresh();
      }
      else S.nextBefore = page.nextBefore ?? null;
      if (page.branches) S.branches = page.branches;
      for (const q of Object.values(page.quotes ?? {})) if (!S.quotes.has(q.id)) S.quotes.set(q.id, q);
      windows = turnWindows(S.posts);
      // 足した行だけを描く（show はまだ描いていない行だけを paint する。既にある行はそのまま残す）
      paintAll();
      paintBranches();
      if (!newer) log.scrollTop = log.scrollHeight - before;
      probe.paint(olderPosts.length);
      probe.shown();
    } catch (error) {
      probe.cancel();
      // 次のスクロールで取り直す。握りつぶさず、落ちた理由は残す（描画の例外で一覧が空になった件は、ここで気づけなかった）
      console.error('thread older page failed', error);
    }
  }

  // 送信中の行（showSendingRow）は、常駐の入力欄の直前に挿さる。入力欄はスレッドを替えても同じ物なので、
  // 別のスレッドへ移ったら前のスレッドへ送った分を外す。送れた・失敗した・同じ投稿（clientId）が届いたときも外す
  const sendingRows = new Set();
  const sendingByClient = new Map();
  function clearSendingRows() { for (const stop of [...sendingRows]) stop(); }

  // ---------------------------------------------------------------- 操作
  async function send({ text, attachments, confirmedWake, clientId, at, answerTo }) {
    if (threadReadOnly()) { composer.edit.end({ restore: true }); throw new Error(t('ui:deletedBotReadOnly')); }
    // 送り先は押した時のスレッド。途中の待ち（会話を作る・投稿の応答）の間に別のスレッドへ移っても、送り先と載せる先は変えない
    const { hostId, channelId, threadId } = S;
    const here = () => S.hostId === hostId && S.channelId === channelId && S.threadId === threadId;
    // 返信先（answerTo）: 選んでいる投稿が消えていなければ乗せる。送れたら返信先は外れる（下書きと同じく入力欄の持ち物）
    const clearAnswer = () => { if (here() && answerTo && answerTarget === answerTo) clearAnswerTarget({ focus: false }); };
    // 日時を指定した返信は予定として置く（時刻が来たら人の投稿として投稿される。channels.schedulePost）
    if (at) {
      await host.invoke('channels.schedulePost', { channelId, threadId, text, at, clientId, ...(attachments?.length ? { attachments } : {}), ...(answerTo ? { answerTo } : {}) });
      clearAnswer();
      return;
    }
    // 止まっているクラウドは起こしてから届く。その待ちの間、送った本文と「送信中」を入力欄の上に出す（届いた・失敗したら外す）
    const hideSending = showSendingRow({ anchor: composer.el, text });
    const stopSending = () => {
      sendingRows.delete(stopSending);
      if (clientId && sendingByClient.get(clientId) === stopSending) sendingByClient.delete(clientId);
      hideSending();
    };
    sendingRows.add(stopSending);
    if (clientId) sendingByClient.set(clientId, stopSending);
    let made;
    try { made = await host.invoke('channels.post', { channelId, threadId, text, ...(attachments?.length ? { attachments } : {}), ...(confirmedWake ? { confirmedWake } : {}), ...(clientId ? { clientId } : {}), ...(answerTo ? { answerTo } : {}) }); }
    finally { stopSending(); }
    clearAnswer();
    // @ で選んだ bot がメンバーでなかったので足した（サーバーが投稿の前に足す）。足したことを知らせ、候補にも反映する
    if (S.hostId === hostId && made?.addedMembers?.length) {
      const names = made.addedMembers.map((id) => S.bots.get(id)?.name).filter(Boolean);
      if (names.length) notify(t('channels:feed.mention.added', { names: names.join('、') }));
      if (S.channel?.id === channelId) S.channel.members = [...new Set([...(S.channel.members ?? []), ...made.addedMembers])];
    }
    if (!here()) return;
    if (made?.id && !S.index.has(made.id) && made.threadId === threadId) { addPost(made); afterPosts(); }
    toBottom();
  }

  /** 失敗した返事のやり直し。元の投稿をもう一度 bot に届ける（返信は送り直し、根は同じ本文を書き足す） */
  async function retryTurn(p) {
    const source = retrySource(S.posts, p);
    if (!source || threadReadOnly()) return false;
    try { await retryFailed({ host, channelId: S.channelId, failed: p }); return true; }
    catch (err) { composer.say(t('channels:thread.resend.failed', { error: err?.message ?? String(err) }), true); return false; }
  }
  /** ［やり直す］は最後の投稿のときだけ。後ろに投稿が増えたら外す */
  function syncRetry() {
    for (const b of log.querySelectorAll('.post-retry-row')) {
      const id = b.closest('.post')?.dataset.postId;
      const p = id ? S.index.get(id) : null;
      if (!p || !retrySource(S.posts, p)) b.remove();
    }
  }

  async function react(p, emoji, on, had) {
    if (on && had) return;
    const prev = p.reactions;
    p.reactions = withReaction(prev, emoji, on);
    repaint(p.id);
    try {
      const got = await host.invoke('channels.react', { channelId: S.channelId, postId: p.id, emoji, on });
      if (got?.reactions) { p.reactions = got.reactions; repaint(p.id); }
    } catch (err) {
      p.reactions = prev;
      repaint(p.id);
      composer.say(t('channels:feed.reactFailed', { error: err?.message ?? String(err) }));
    }
  }

  /** エージェントに渡した原文（channels.deliveries）。bot ごとに切り替えて見る（聞こえた投稿はその印つき） */
  async function showSource(p, opener) {
    try {
      const got = await host.invoke('channels.deliveries', { channelId: S.channelId, postId: p.id });
      const list = got?.deliveries ?? [];
      if (!list.length) { composer.say(t('channels:thread.noSource')); return; }
      host.showMessageSource({ opener, variants: list.map((d) => ({
        label: `${S.bots.get(d.botId)?.name ?? t('channels:feed.unknownBot')}${d.heard ? ` · ${t('channels:thread.heardMark')}` : ''}`,
        text: d.text, at: d.at ? whenText(Date.parse(d.at)) : '' })) });
    } catch (err) { composer.say(t('channels:thread.sourceFailed', { error: err?.message ?? String(err) }), true); }
  }
  function openMenu(p, x, y, anchor, alignRight = false) {
    const node = postElement(p.id);
    const more = postTool(node, 'more') ?? null;
    // 原文は、このスレッドで bot が受けた人の投稿だけ
    const received = p.author?.kind === 'human' && Object.keys(S.thread?.sessions ?? {}).length > 0;
    const had = (emoji) => (p.reactions?.[emoji] ?? []).some((a) => a.kind === 'human');
    // 編集（その場で直す）・削除（承認済み 2026-12-11。組織のチャンネルには置かない）
    const fix = postFixes({ post: p, channel: S.channel, readOnly: threadReadOnly(), ...viewSides(S.people, getSelfPerson().uid) });
    const { items, title, opts } = postMenu({
      post: p, t, name: authorInfo(p.author, ctx).name, time: node?.querySelector('.post-when')?.textContent ?? '',
      copyButton: postTool(node, 'copy') ?? null, channelId: S.channelId, text: postText(node, alignRight ? 0 : y),
      ...(fix.edit ? { editPost: () => beginEdit(p) } : {}),
      ...(fix.remove ? { remove: () => removePost({ invoke: (op, args) => host.invoke(op, args), channelId: S.channelId, post: p }) } : {}),
      pick: (emoji) => react(p, emoji, true, had(emoji)),
      // 「この投稿に返信」: タッチは道具の列が ⋯ だけなので、ここが入口（広い画面でも同じ項目を置く）
      reply: threadReadOnly() || S.channel?.archivedAt ? null : () => selectAnswerTarget(p, more ?? anchor),
      replyLabel: t('channels:thread.replyToPost'),
      react: () => {
        const at = postTool(node, 'add') ?? anchor;
        openEmojiPicker({ anchor: at, title: t('channels:feed.reactPicker'), onPick: (emoji) => react(p, emoji, true, had(emoji)) });
      },
      source: received ? () => showSource(p, more ?? anchor) : null,
      // ここから分岐: 根からこの投稿までを写した新しいスレッド（bot の会話もこの手前で分ける）
      fork: threadReadOnly() || S.channel?.kind === 'direct' || p.state === 'working' ? null : () => branchFrom(p),
      // 編集して再送信・再送信: あなたの返信だけ（根は分岐して送る）
      ...(!threadReadOnly() && p.author?.kind === 'human' && p.threadId && S.channel?.kind !== 'direct' ? { edit: () => beginResend(p, true), resend: () => beginResend(p, false) } : {}),
    });
    more?.setAttribute('aria-expanded', 'true');
    node?.classList.add('menu-open');
    host.showChannelMenu({ x, y, alignRight }, items, title, more ?? anchor, () => {
      more?.setAttribute('aria-expanded', 'false');
      node?.classList.remove('menu-open');
    }, { ...opts, reveal: node });
  }
  // ---------------------------------------------------------------- 送り直し（Chats と同じ「編集中」の入力欄。web/composer/edit-mode.mjs）
  const resendId = () => `rs-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  /** 元の返信と、送り直すと消えるものの見立て。根（先頭）と、無い投稿は null */
  function resendTarget(id) {
    const idx = S.posts.findIndex((x) => x.id === id && !x.deletedAt);
    if (idx <= 0) return null;
    const after = S.posts.slice(idx + 1).filter((x) => !x.deletedAt);
    const running = liveBots().length > 0;
    // bot のターン（作業）が後ろにあれば、ファイルの変更は戻らないことを帯の 2 行目に書く（中身までは見ない）
    const tail = { saved: after.length, users: after.filter((x) => x.author?.kind === 'human').length, files: after.some((x) => x.turn), running, forkOnly: false, any: after.length > 0 || running };
    return { time: postElement(id)?.querySelector('.post-when')?.textContent ?? '', tail };
  }
  /** 元の返信に「編集中」の札を付け、消える範囲の投稿を薄くする */
  function resendDecorate(id, on, tail) {
    for (const n of log.querySelectorAll('.post.doomed')) n.classList.remove('doomed');
    for (const n of log.querySelectorAll('.editing-tag')) n.remove();
    for (const n of log.querySelectorAll('.post.edit-src')) n.classList.remove('edit-src');
    const node = postElement(id);
    if (!on || !node) return;
    node.classList.add('edit-src');
    const tag = el('span', 'editing-tag');
    // その場で直す（tail.save）ときは、メニューの「編集」と同じ字の行の印。送り直すときは鉛筆
    tag.append(penGlyph(Boolean(tail?.save)), t('chat.resend.tag'));
    node.querySelector('.post-head .post-name')?.after(tag);
    if (!tail?.any) return;
    const idx = S.posts.findIndex((x) => x.id === id);
    for (const x of S.posts.slice(idx + 1)) postElement(x.id)?.classList.add('doomed');
  }
  function resendLocate(id) {
    flashPost(postElement(id));
  }
  /** 編集して再送信（edit）・再送信。後ろに消えるもの（投稿・作業中の返事）があれば入力欄の上の帯に出す。押した時点では何も消さない */
  function beginResend(p, edit) {
    if (threadReadOnly()) return;
    const found = resendTarget(p.id);
    if (!found) return;
    const { tail } = found;
    if (!edit && !tail.any) { void doResend(p, { text: p.text ?? '', attachments: (p.attachments ?? []).map(attachmentOf) }, false); return; }
    composer.edit.begin({ id: p.id, time: found.time, tail }, { text: p.text ?? '', attached: (p.attachments ?? []).map((a) => ({ ...a })) }, { focus: edit ? 'text' : 'send' });
  }
  const attachmentOf = (a) => ({ path: a.path, name: a.name, mime: a.mime ?? '' });
  async function doResend(p, body, stopRunning) {
    if (threadReadOnly()) return false;
    try {
      await host.invoke('channels.resend', { channelId: S.channelId, postId: p.id, text: body.text, stopRunning, clientId: resendId(), ...(body.attachments?.length ? { attachments: body.attachments } : {}) });
      return true;
    } catch (err) { composer.say(t('channels:thread.resend.failed', { error: err?.message ?? String(err) }), true); return false; }
  }
  async function resendSend({ id, text, tail }) {
    if (threadReadOnly()) return false;
    const p = S.index.get(id);
    if (!p) { composer.edit.targetLost(); return false; }
    return doResend(p, composer.attach.compose(text), tail.running);
  }
  /** 分岐して送る: H の直前で分けた新しいスレッドに、新しい本文（と添付）を書く。移る前に入力欄を編集前の書きかけへ戻す（元のスレッドの下書きになる） */
  async function resendBranch({ id, text }) {
    if (threadReadOnly()) return false;
    const idx = S.posts.findIndex((x) => x.id === id);
    if (idx <= 0) { composer.edit.targetLost(); return false; }
    const body = composer.attach.compose(text);
    const viewAtSend = host.currentView?.() ?? null;
    try {
      const made = await host.invoke('channels.branchThread', { channelId: S.channelId, threadId: S.threadId, atPostId: S.posts[idx - 1].id });
      await host.invoke('channels.post', { channelId: made.channelId, threadId: made.threadId, text: body.text, clientId: resendId(), ...(body.attachments.length ? { attachments: body.attachments } : {}) });
      composer.edit.end({ restore: true });
      composer.saveDraft();
      // 待つ間に利用者が別の場所へ移っていたら、その画面を動かさない
      if (!viewAtSend || host.isCurrentView?.(viewAtSend) === true) navigateHere({ kind: 'channel', id: made.channelId, threadId: made.threadId });
      return true;
    } catch (err) { composer.say(t('channels:thread.branch.failed', { error: err?.message ?? String(err) }), true); return false; }
  }
  // ---------------------------------------------------------------- 編集（その場で本文を直す。承認済み 2026-12-11）
  // 帯は送り直しと同じ（tail.save）。bot は起こさず、次に届けるときに直したことを伝える。帯の 2 行目は、この投稿を読んだ bot の名前
  let told = { id: null, names: '' };
  let toldSeq = 0;
  function readTold(id) {
    const seq = ++toldSeq;
    const channelId = S.channelId;
    told = { id, names: '' };
    host.invoke('channels.deliveries', { channelId, postId: id }).then((got) => {
      if (seq !== toldSeq || S.channelId !== channelId) return;
      const names = [...new Set((got?.deliveries ?? []).map((d) => S.bots.get(d.botId)?.name).filter(Boolean))].join('、');
      told = { id, names };
      if (names && composer.edit.id === id && composer.edit.tail?.save) composer.edit.setTail(saveTail(names));
    }).catch(() => { /* 読めなければ 2 行目を出さない */ });
  }
  /** その場で直す投稿の見立て。直せない（消えた・組織のチャンネル・読み取り専用）なら null */
  function saveTarget(id) {
    const p = S.index.get(id);
    if (!postFixes({ post: p, channel: S.channel, readOnly: threadReadOnly(), ...viewSides(S.people, getSelfPerson().uid) }).edit) return null;
    if (told.id !== id) readTold(id);
    return { time: whenText(p.at), tail: saveTail(told.names) };
  }
  function beginEdit(p) {
    told = { id: null, names: '' };   // 開くたびに読み直す（その後に読んだ bot がいるかもしれない）
    const found = saveTarget(p.id);
    if (!found) return;
    composer.edit.begin({ id: p.id, time: found.time, tail: found.tail }, { text: p.text ?? '', attached: (p.attachments ?? []).map((a) => ({ ...a })) }, { focus: 'text' });
  }
  /** ［保存］。添付は外したものも伝わるよう、いつも残すものすべてを渡す。失敗したら帯を残して理由を出す */
  async function savePost({ id, text }) {
    const p = S.index.get(id);
    if (!saveTarget(id)) { composer.edit.targetLost(); return false; }
    const body = composer.attach.compose(text);
    try {
      const saved = await host.invoke('channels.edit', { channelId: S.channelId, postId: id, text: body.text, attachments: body.attachments });
      announce(t('chat.resend.saved'));
      // 知らせ（channelPost）より先に応答が届いたときも、直した本文をすぐ出す
      if (saved?.id === id && S.index.get(id) === p) {
        const { wake: _wake, addedMembers: _added, ...post } = saved;
        Object.assign(p, post);
        repaint(id);
      }
      return true;
    } catch (err) { composer.say(t('chat.resend.saveFailed', { error: err?.message ?? String(err) }), true); return false; }
  }

  // ---------------------------------------------------------------- 削除（6 秒の［元に戻す］。web/channels/post-removal.mjs）
  // 消した投稿は列に残して deletedAt を付け、描くときに末尾の消えた返信を畳む。消える行は薄くしてから外し、残る行（後ろに投稿がある・根）は
  // 「削除された投稿」に入れ替える。元に戻すと、畳んだ行も戻して 1 回光らせる
  const fading = new Set();
  async function dropRow(cur, mark) {
    const before = new Set(shownReplies().map((x) => x.id));
    mark();
    if (answerTarget === cur.id) clearAnswerTarget({ focus: false });
    const after = new Set(shownReplies().map((x) => x.id));
    const gone = [...before].filter((id) => !after.has(id));
    if (gone.length) {
      for (const id of gone) fading.add(id);
      await Promise.all(gone.map((id) => hideRow(postElement(id))));
      for (const id of gone) fading.delete(id);
      paintAll();
    } else {
      await swapRow(postElement(cur.id), () => repaint(cur.id));
      paintRdiv();
    }
    afterPosts();
  }
  function bringBack(cur) {
    const before = new Set(shownReplies().map((x) => x.id));
    const kept = postElement(cur.id);
    const wasFading = fading.has(cur.id);
    delete cur.deletedAt;
    paintAll();
    const node = postElement(cur.id);
    if (!node) return;
    // 畳んだ行（消えかけの行を含む）は現れる。残っていた行は「削除された投稿」から元の本文へ入れ替える
    for (const x of shownReplies()) if (!before.has(x.id) && x.id !== cur.id) void showRow(postElement(x.id));
    if (node === kept && !wasFading && !node.hidden) void swapRow(node, () => repaint(cur.id));
    else { if (node === kept) repaint(cur.id); void showRow(node); }
    flashPost(node);
    afterPosts();
  }
  const unwatchRemovals = watchRemovals({
    hide(entry) {
      if (entry.channelId !== S.channelId || !S.ready) return;
      const cur = S.index.get(entry.post.id);
      if (!cur || cur.deletedAt) return;
      void dropRow(cur, () => { cur.deletedAt = entry.at; });
    },
    restore(entry) {
      if (entry.channelId !== S.channelId || !S.ready) return;
      const cur = S.index.get(entry.post.id);
      // 消したのがこの画面の印（entry.at）のときだけ戻す（ほかの窓で本当に消えたものは戻さない）
      if (!cur || cur.deletedAt !== entry.at) return;
      bringBack(cur);
    },
  });
  // ---------------------------------------------------------------- 送信待ち
  let pendingTimer = 0;
  async function refreshPending() {
    clearTimeout(pendingTimer);
    if (!S.threadId) return;
    const key = `${S.channelId}/${S.threadId}`;
    const before = S.pending.map((x) => x.postId);
    try {
      const got = await host.invoke('channels.pending', { channelId: S.channelId, threadId: S.threadId });
      if (`${S.channelId}/${S.threadId}` !== key) return;
      S.pending = got?.items ?? [];
    } catch { S.pending = []; }
    // 届く前の投稿の下の 1 行を、増えた・減ったものだけ描き直す
    const now = new Set(S.pending.map((x) => x.postId));
    for (const id of new Set([...before, ...now])) if (now.has(id) !== before.includes(id)) repaint(id);
    composer.paintSchedules();
  }
  const refreshPendingSoon = () => { clearTimeout(pendingTimer); pendingTimer = setTimeout(refreshPending, 250); };

  // ---------------------------------------------------------------- `!` の行（宛先の bot の会話のシェル。Chats と同じ行の部品）
  const shells = el('div', 'th-shells col-lane');
  perms.after(shells);   // 投稿の列の末尾の目印（会話の移動の部品）より前に置く
  // shellHistory が出力・終了を受け取れるよう、別のスレッドの結果も文書につなぎ、枠から外して列の直下に保管する。
  const shellRows = new Map();
  let currentShellRows = [];
  function syncShellRows() {
    for (const { wrap, node } of currentShellRows) wrap.replaceWith(node);
    currentShellRows = shellRows.get(threadDraftKey(S.channelId, S.threadId, host.viewHostId?.() ?? null)) ?? [];
    for (const { wrap, node } of currentShellRows) {
      wrap.append(node);
      shells.append(wrap);
    }
  }
  function onShellStart(ev) {
    if (!S.threadId || !Object.values(S.thread?.sessions ?? {}).includes(ev.sessionId) || !host.shellRow) return;
    const bot = S.bots.get(Object.entries(S.thread.sessions).find(([, sid]) => sid === ev.sessionId)?.[0]);
    const node = host.shellRow({ role: 'user', kind: 'shell', text: `! ${ev.command}`, command: ev.command, stdout: '', stderr: '', at: ev.at, backend: ev.backend,
      runId: ev.runId, pending: true, running: true, live: true });
    if (!node) return;
    const wrap = el('div', 'th-shell');
    currentShellRows.push({ wrap, node });
    shellRows.set(threadDraftKey(S.channelId, S.threadId, host.viewHostId?.() ?? null), currentShellRows);
    if (bot) wrap.append(el('p', 'th-shell-where', t('channels:thread.shellWhere', { name: bot.name })));
    wrap.append(node);
    shells.append(wrap);
    if (nearBottom()) toBottom();
  }

  /** 取り下げた投稿（送り直し）を、列から消す */
  function withdrawPost(id) {
    const i = S.posts.findIndex((p) => p.id === id);
    if (i >= 0) S.posts.splice(i, 1);
    S.index.delete(id);
    paintAll();
    afterPosts();
  }

  // ---------------------------------------------------------------- 分岐
  async function branchFrom(p) {
    if (threadReadOnly()) return;
    const viewAtSend = host.currentView?.() ?? null;
    try {
      const made = await host.invoke('channels.branchThread', { channelId: S.channelId, threadId: S.threadId, atPostId: p.id });
      // 待つ間に利用者が別の場所へ移っていたら、その画面を動かさない
      if (!viewAtSend || host.isCurrentView?.(viewAtSend) === true) navigateHere({ kind: 'channel', id: made.channelId, threadId: made.threadId });
    } catch (err) { composer.say(t('channels:thread.branch.failed', { error: err?.message ?? String(err) }), true); }
  }
  /**
   * 分けた投稿の直後に「オリジナル / 枝 N」の行（Chats の分岐の行と同じ部品。web/branch-view.mjs）。兄弟は同じ branchOf を持つスレッド。
   * 枝の中では、頭に「分岐元」の一行と、写した分けた投稿の直後に同じ行。押すとそのスレッドへ。
   * 材料はスレッドの読み（channels.read）が返す S.branches（core 側が all を持っている間に組む）。ここでは読まない
   */
  function paintBranches() {
    const rootPost = S.posts[0];
    const summary = S.branches;
    if (!S.threadId || !rootPost || !summary) { for (const n of log.querySelectorAll('.th-branch')) n.remove(); return; }
    const here = rootPost.branchOf
      ? [{ postId: rootPost.branchOf.postId, anchor: S.posts.find((p) => p.copyOf === rootPost.branchOf.postId) }]
      : summary.points.map((point) => ({ postId: point.postId, anchor: S.index.get(point.postId) }));
    const rows = [];
    for (const { postId, anchor } of here) {
      const point = summary.points.find((pt) => pt.postId === postId);
      if (!anchor || !point) continue;
      const entries = point.siblings.map((s, i) => ({ id: s.id, name: i === 0 ? t('channels:thread.branch.original') : t('channels:thread.branch.nth', { n: i }), n: s.n }));
      rows.push({ anchor, entries });
    }
    for (const n of log.querySelectorAll('.th-branch')) n.remove();
    if (rootPost.branchOf) {
      const line = originLine(t('channels:thread.branch.from', { title: summary.from?.title ?? t('channels:thread.untitled') }));
      line.classList.add('th-branch');
      rootSlot.before(line);
    }
    for (const { anchor, entries } of rows) {
      const node = postElement(anchor.id);
      if (!node) continue;
      const row = makeBranchRow(`b:${anchor.id}`, entries, S.threadId, (threadId) => navigateHere({ kind: 'channel', id: S.channelId, threadId }), undefined, host.projectTool.branchRow);
      row.classList.add('th-branch');
      node.after(row);
      row.layout();
    }
  }
  /** 別の画面で、このスレッドから新しい枝ができた: 要約を読み直してから行を描き直す（開くときの読みには含まれない分だけ。limit 1 の小さい読み） */
  let branchSeq = 0;
  async function refreshBranches() {
    const seq = ++branchSeq;
    const threadId = S.threadId, channelId = S.channelId;
    if (!threadId) return;
    try {
      const page = await host.invoke('channels.read', { channelId, threadId, limit: 1 });
      if (seq !== branchSeq || S.threadId !== threadId) return;
      S.branches = page.branches ?? S.branches;
      paintBranches();
    } catch { /* 行は次に開いたときに揃う */ }
  }

  // 右クリック・長押し・Shift+F10・メニューキー（Chats の発言と同じ口。web/message-actions.mjs の setupMessageMenu）
  setupPostMenu(log, (node, at) => {
    const p = S.index.get(node.dataset.postId);
    if (!p || p.deletedAt) return;
    const pt = menuPoint(node, at);
    openMenu(p, pt.x, pt.y, node, pt.alignRight);
  });
  log.addEventListener('scroll', () => {
    host.completionPresenceChanged?.();
    if (nearBottom()) markRead();
    // 投稿へ送る間は遡らない（足した分の位置合わせで scrollTop を書くと、送る途中のスクロールが止まる）
    if (!log.clientHeight || !S.ready) return;
    if (S.nextAfter && log.scrollHeight - log.clientHeight - log.scrollTop < 60 && !endJump) loadOlder(true);
    else if (log.scrollTop < 60 && !endJump) loadOlder();
  });

  /**
   * 目次・通知の一覧・発言のリンクから: 投稿へ送って、一瞬（1.2 秒）だけ強調する。動きを減らす設定では滑らせず、明滅もしない（CSS の .flash）。
   * 送り先の近くの高さを先に決め、遠ければ 1 画面手前まで一息に移ってから、残りを滑らせる（仮の高さの行を何百も滑ると着く所がずれる）。
   * 送り終わるまで、高さの確定と遡りは scrollTop を書かない（書くと滑らかなスクロールが止まり、末尾にいたら末尾へ引き戻される）
   */
  let endJump = null;
  function goTo(p) {
    scrollFollow.stop();
    const node = postElement(p.id);
    if (!node) return false;
    endJump?.();
    const release = heights.hold(node);
    const box = log.getBoundingClientRect(), r = node.getBoundingClientRect();
    const off = (r.top + r.bottom - box.top - box.bottom) / 2;
    if (Math.abs(off) > box.height) log.scrollTop += off - Math.sign(off) * box.height;
    flashPost(node);
    let last = log.scrollTop, calm = 0, frames = 0, raf = 0;
    const finish = () => {
      if (endJump !== finish) return;
      endJump = null;
      cancelAnimationFrame(raf);
      release();
    };
    const watch = () => {
      frames++;
      if (log.scrollTop === last) calm++; else { calm = 0; last = log.scrollTop; }
      if (calm >= JUMP_CALM_FRAMES || frames >= JUMP_MAX_FRAMES) finish();
      else raf = requestAnimationFrame(watch);
    };
    endJump = finish;
    raf = requestAnimationFrame(watch);
    return true;
  }
  async function jumpToPost(id, current = () => true) {
    let seq = S.seq;
    const here = () => seq === S.seq && current();
    const post = await findPost({ current, find: () => S.index.get(id), loadAround: async () => {
      if (!here()) return;
      const loading = load(id);
      seq = S.seq;
      await loading;
    } });
    if (!here()) return;
    // 遡りきっても無い・消して畳んだ（消された・黙って終えたターンの投稿）。リンクを押しても何も起きないように見えないよう、知らせる
    if (!post || !goTo(post)) notify(t('channels:thread.postNotFound'));
  }
  /** 通知の一覧から開いたとき、着いたら送って輪を付ける投稿。読み込みが済んでから flushReveal が使う */
  let pendingReveal = null;
  async function flushReveal() {
    if (!pendingReveal || !S.ready) return;
    scrollFollow.stop();
    const { id, current } = pendingReveal;
    pendingReveal = null;
    await jumpToPost(id, () => current() && !pendingReveal);
  }

  // ---------------------------------------------------------------- 承認のカード
  function showCard(ev) {
    if (!ev?.id || cards.has(ev.id)) return;
    if (ev.thread ? ev.thread.channelId !== S.channelId || ev.thread.threadId !== S.threadId : !sessionIds().has(workOwner(ev))) return;
    if (perms.querySelector(`[data-key="perm:${CSS.escape(ev.id)}"]`)) return;
    const stick = nearBottom();
    const m = host.permissionCard(ev, perms);
    const wrap = m?.closest?.('.mw') ?? perms.querySelector(`[data-key="perm:${CSS.escape(ev.id)}"]`);
    if (!wrap) return;
    cards.set(ev.id, wrap);
    host.traceWaitingDraw?.(ev, wrap);
    if (stick) toBottom(); else nav.replyArrived();
  }
  function paintPendingPerms() {
    for (const ev of host.state?.waitingCards?.values?.() ?? []) showCard(ev);
  }
  /** 別の画面での回答やホストの入れ替わりで外したカードを、描画済みの名簿からも外す。 */
  function pruneCards() {
    for (const [id, wrap] of cards) {
      if (!wrap.isConnected) cards.delete(id);
    }
  }

  // ---------------------------------------------------------------- 出来事
  /** 投稿が増えた・変わった後に揃えるもの */
  function afterPosts() {
    windows = turnWindows(S.posts);
    void loginExpired.warm(S.posts);
    syncRetry();
    paintStop();
    paintPlaceholder();
    syncContext();
    composer.refresh();
    composer.syncEdit();
    toc.refresh(); nav.refresh(); nav.syncRunning();
    paintSession();
    syncTodo();
    syncSubs();
  }

  function onReply(op, p) {
    const stick = nearBottom();
    if (op === 'add') {
      if (S.index.has(p.id)) { Object.assign(S.index.get(p.id), p); repaint(p.id); } else addPost(p);
    } else {
      const cur = S.index.get(p.id);
      if (!cur) return;
      const was = cur.state;
      if (op === 'delete') {
        // ほかの窓・bot が消した: 末尾なら行を薄くして畳み、途中なら「削除された投稿」へ入れ替える（この窓で消した分は印が付いている）
        const mark = () => Object.assign(cur, p, { deletedAt: p.deletedAt ?? Date.now() });
        if (cur.deletedAt) { mark(); if (!fading.has(p.id)) repaint(p.id); } else void dropRow(cur, mark);
      } else {
        Object.assign(cur, p);
        repaint(p.id);   // 保存された本文が伸びた分は、ここで本文に吸収され、書きかけの残りが縮む
      }
      if (p.turn?.sessionId && was !== p.state && !LIVE.has(p.state)) { tools.refresh(p.turn.sessionId, { force: true }); streams.settled(p.turn.sessionId); }
    }
    paintRdiv();
    afterPosts();
    // 走っている間の道具の行は、投稿の更新（1 秒に 1 回まで）に合わせて取り直す（間隔は thread-tools の REFRESH_MS）
    if (p.turn?.sessionId && (LIVE.has(p.state) || op === 'add')) tools.refresh(p.turn.sessionId, { force: op === 'add' });
    if (stick || p.author?.kind === 'human') toBottom(); else nav.replyArrived();
  }

  function onRoot(op, p) {
    const cur = S.index.get(p.id);
    if (!cur) return;
    // 根は消えても「削除された投稿」の行で残す（返信はそのまま）。入れ替えは dropRow が受け持つ
    if (op === 'delete' && !cur.deletedAt) void dropRow(cur, () => Object.assign(cur, p, { deletedAt: p.deletedAt ?? Date.now() }));
    else {
      Object.assign(cur, p, op === 'delete' ? { deletedAt: p.deletedAt ?? Date.now() } : {});
      repaint(p.id);
    }
    paintHead();
    toc.refresh(); nav.refresh(); nav.syncRunning();
  }

  tools.onLoaded((sessionId) => {
    if (!S.ready) return;
    const stick = nearBottom();
    repaintTurns(sessionId);
    if (stick) toBottom();
  });

  const events = {
    botNextActionsChanged: (ev) => void composer.nextActions.load(ev),
    prefs: () => queueMicrotask(() => void composer.nextActions.load()),
    'shell.start': (ev) => { if (S.ready) onShellStart(ev); },
    channelPost(ev) {
      if (ev.channelId !== S.channelId || !S.threadId) return;
      // 送信中の行は、その投稿（clientId）が届いた知らせで外す（応答より先に知らせが来ることがある）
      if (ev.op === 'add' && ev.post?.clientId) sendingByClient.get(ev.post.clientId)?.();
      if (!S.ready) { S.queue.push(ev); return; }
      const p = ev.post;
      if (!p) return;
      if (S.nextAfter && p.threadId === S.threadId && !S.index.has(p.id)) {
        if (ev.op === 'add') pendingIds.add(p.id);
        if (ev.op === 'withdraw' || ev.op === 'delete') pendingIds.delete(p.id);
        nav.refresh();
        return;
      }
      if (p.id === S.threadId || p.threadId === S.threadId) {
        if (ev.quote && !S.quotes.has(ev.quote.id)) S.quotes.set(ev.quote.id, ev.quote);
        const gone = ev.op === 'delete' || ev.op === 'withdraw' || p.deletedAt || p.withdrawnAt;
        if (S.quotes.has(p.id) || S.posts.some((reply) => reply.answerTo === p.id)) {
          S.quotes.set(p.id, gone ? { id: p.id, deleted: true } : { id: p.id, author: p.author, ...replyExcerpt(p) });
          for (const reply of S.posts) if (reply.answerTo === p.id) repaint(reply.id);
        }
        if (answerTarget === p.id && gone) clearAnswerTarget({ focus: false });
      }
      if (ev.op === 'withdraw') { if (p.threadId === S.threadId) { withdrawPost(p.id); refreshPendingSoon(); } return; }
      // 黙って終えたターンが消した投稿は、取り下げと同じく列から消す（「削除された投稿」の行を残さない）
      if (ev.op === 'delete' && p.threadId === S.threadId && vanishedTurnPost(p)) { withdrawPost(p.id); refreshPendingSoon(); return; }
      if (p.threadId === S.threadId) refreshPendingSoon();
      if (p.threadId === S.threadId) onReply(ev.op, p);
      else if (!p.threadId && p.id === S.threadId) {
        if (ev.autoTitle && S.thread) S.thread.autoTitle = ev.autoTitle;
        onRoot(ev.op, p);
      }
      // このスレッド（の元）から新しい枝ができた: 要約を読み直して、分岐の行を描き直す
      else if (!p.threadId && p.branchOf && ev.op === 'add') void refreshBranches();
    },
    channelReaction(ev) {
      if (ev.channelId !== S.channelId || !S.threadId) return;
      if (!S.ready) { S.queue.push(ev); return; }
      const p = S.index.get(ev.postId);
      if (p) { p.reactions = ev.reactions ?? {}; repaint(p.id); }
    },
    channelThread(ev) {
      if (ev.channelId !== S.channelId || ev.threadId !== S.threadId || !ev.thread) return;
      if (!S.ready) { S.queue.push(ev); return; }
      const idle = S.thread?.state !== 'idle' && ev.thread.state === 'idle';
      const retitled = (S.thread?.title ?? '') !== (ev.thread.title ?? '');
      const placeChanged = JSON.stringify(S.thread?.placeChoice ?? null) !== JSON.stringify(ev.thread.placeChoice ?? null);
      S.thread = { autoTitle: S.thread?.autoTitle, ...ev.thread };
      noteSessions();
      // 選びが変わったら取り直す。会話が新しくなった（スレッドの sessions が動いた）ときは、まだ読んでいない会話だけ読む（描画の中では取らない）
      ensureChildHosts(receiverSession()?.sessionId, { force: placeChanged });
      paintRdiv();
      if (threadReadOnly()) composer.edit.end({ restore: true });
      composer.setDisabled(Boolean((threadReadOnly() && !receiver()) || S.channel?.archivedAt), threadReadOnly() ? t('ui:deletedBotReadOnly') : t('channels:feed.archived'));
      announceInput();
      if (retitled) paintHead();
      paintStop();
      paintPlaceholder();
      syncContext();
      syncTodo();
      syncSubs();
      paintPendingPerms();
    },
    // 会話の行（エージェント・モデル・次のターンの予約・文脈の使用量）が動いた: 札・使用量・文脈メーターを読み直す。行の更新はこの後なので 1 拍置く
    sessionsChanged: () => queueMicrotask(() => { if (S.ready && S.threadId) { syncUsage(); syncContext(); } }),
    nextSettings: () => queueMicrotask(() => { if (S.ready && S.threadId) syncUsage(); }),
    contextWindow: (ev) => { if (contextStore.onEvent(ev, viewRows(host)) && S.ready && S.threadId && sessionIds().has(ev.sessionId)) syncContext(); },
    compaction: (ev) => { if (contextStore.onEvent(ev, viewRows(host)) && S.ready && S.threadId && sessionIds().has(ev.sessionId)) syncContext(); },
    compactionSchedule: (ev) => { if (contextStore.onEvent(ev, viewRows(host)) && S.ready && S.threadId && sessionIds().has(ev.sessionId)) syncContext(); },
    contextRebuild: (ev) => { if (contextStore.onEvent(ev, viewRows(host)) && S.ready && S.threadId && sessionIds().has(ev.sessionId)) syncContext(); },
    todosChanged: (ev) => todo?.onEvent(ev),
    brainChanged: (ev) => todo?.onEvent(ev),
    todoListChanged: (ev) => todo?.onEvent(ev),
    plusStatus: (ev) => todo?.onEvent(ev),
    channelsChanged(ev) {
      if (!S.channelId) return;
      if (ev.removed === S.channelId) { close(); return; }
      // 人が足された・外れた: 名前と @ の候補を読み直す
      if (ev.channel?.kind === 'direct') return;
      if (ev.channel?.id === S.channelId && S.ready && peopleKey(ev.channel) !== peopleKey(S.channel)) void loadPeople(ev.channel);
      if (ev.channel?.id === S.channelId) { S.channel = ev.channel; paintHead(); paintStop(); composer.setDisabled(Boolean((threadReadOnly() && !receiver()) || ev.channel.archivedAt), threadReadOnly() ? t('ui:deletedBotReadOnly') : t('channels:feed.archived')); announceInput(); }
    },
    botsChanged(ev) {
      if (ev.removed) S.bots.delete(ev.removed);
      if (ev.bot) S.bots.set(ev.bot.id, shownBot(ev.bot, t));
      if (!S.threadId || !S.ready) return;
      // 休みが解けた・入ったかもしれないので、送信待ちの行も読み直す
      refreshPendingSoon();
      for (const p of S.posts) repaint(p.id);
      paintStop();
      paintPlaceholder();
      syncContext();
      composer.refresh();
      void composer.nextActions.load();
      paintSubs();
    },
    waitingCards() {
      if (!S.ready || !S.threadId) return;
      pruneCards();
      paintPendingPerms();
      paintStop();
    },
    // 書きかけの流し。スレッドの枠を宣言している間だけサーバーから届く。replay（会話を読み直した流し直し）は使わない（宣言の返事の写しがある）
    'text.delta': (ev) => streams.event(ev),
    'text.end': (ev) => streams.event(ev),
    'tool.start': (ev) => streams.event(ev),
    turnEnd: (ev) => streams.event(ev),
  };

  // ---------------------------------------------------------------- 開く・閉じる
  /** 流れの側で選んでいるスレッドの根の投稿に印（左の線と背景）を付ける。流れが描き直されても付け直す */
  function markSelected() {
    for (const n of feedRoot.querySelectorAll('.post[data-open]')) delete n.dataset.open;
    if (S.threadId) { const n = feedRoot.querySelector(`.post[data-post-id="${CSS.escape(S.threadId)}"]`); if (n) n.dataset.open = ''; }
  }
  const feedLog = feedRoot.querySelector('.ch-log');
  if (feedLog) new MutationObserver(() => { if (S.threadId) markSelected(); }).observe(feedLog, { childList: true });

  function open(channelId, threadId, postId) {
    if (!channelId || !threadId) return;
    pendingReveal = null;
    const hostId = host.viewHostId?.() ?? null;
    const same = S.hostId === hostId && S.channelId === channelId && S.threadId === threadId;
    S.hostId = hostId;
    S.channelId = channelId;
    S.threadId = threadId;
    deck.setThread(true);
    if (same) {
      if (!postId && S.nextAfter) return load();
      markSelected();
      syncUsage();
      syncContext();
      focusOnOpen();
      flushReveal();
      syncWatch();
      return;
    }
    S.seq++;
    clearSendingRows();   // 前のスレッドへ送信中だった行は、入力欄が同じなのでこの画面に残ってしまう
    reset();
    syncWatch();   // 別のスレッドを開いたら、前のスレッドの枠は外れて、このスレッドの枠へ替わる
    composer.setDraftKey(threadDraftKey(channelId, threadId, hostId));   // 書きかけはスレッドごと（ほかのスレッドへ移っても残る）
    announceInput();
    composer.refresh();
    toc.close();
    head.setCrumb({ channel: document.getElementById('channelsPageTitle')?.title ?? '', hash: true });
    head.store.setState((s) => ({ current: null, header: { ...s.header, busy: false, locked: false } }));
    markSelected();
    return load(postId ?? undefined);
  }

  function close() {
    scrollFollow.stop();
    endJump?.();
    heights.cancel();
    if (!S.threadId) return;
    clearSendingRows();
    composer.setDraftKey(null);   // 書きかけは持ち主の下書きへ残して、入力欄を空に戻す
    announceInput();
    toc.close();
    todo?.load(null);
    S.seq++;
    S.threadId = null;
    usage?.show({});
    usageRunShown = false;
    setContextNow(null);
    composer.nextActions.refresh();
    syncWatch();   // 閉じたら書きかけの流しを外す
    streams.forget();
    host.background?.watch([]);
    paintSubs();
    markSelected();
    deck.setThread(false);
    feedRoot.querySelector('#chFeedPrompt')?.focus({ preventScroll: true });
  }

  return {
    unwatchRemovals,
    workChanged() {
      if (!S.ready || !S.threadId) return;
      paintSubs();
      paintStop();
      todo?.paintMark?.();
      paintHeld();
    },
    /** ホストの一覧が確定・増減した: 手元 1 台だけかの判定が変わったときだけ、入力欄の省き方を描き直す */
    hostsChanged() {
      retryLoad?.hostsChanged();
      if (S.threadId) paintHeld();
      if (!S.ready || !S.threadId) return;
      const { singleLocal } = placeHostJudgement(placeHosts());
      if (paintedSingleLocal === undefined) { paintedSingleLocal = singleLocal; return; }
      if (singleLocal === paintedSingleLocal) return;
      paintedSingleLocal = singleLocal;
      composer.refresh();
    },
    foregroundChanged() { syncWatch(); if (watching()) { flushStaleTodo(); markRead(); void composer.nextActions.load(); } },
    completionScope() {
      return S.ready && S.threadId && watching() && nearBottom()
        ? { channelId: S.channelId, threadId: S.threadId, shownAt: shownReadPosition(S.posts) } : null;
    },
    openThread: open,
    forgetWorkspace() {
      if (!S.channelId) return;
      close();
      S.channelId = null;
      reset();
      head.setCrumb({ channel: '', hash: true });
      head.store.setState(s => ({ current: null, header: { ...s.header, busy: false } }));
    },
    revealPost(id, current) { pendingReveal = { id, current }; void flushReveal(); },
    show(view) {
      if (view?.kind !== 'channel') { if (S.threadId) close(); return; }
      if (S.threadId && (view.id !== S.channelId || !view.threadId)) close();
      S.channelId = view.id;
      if (view.threadId) calls?.placeStrip(head.el);
      if (watching()) flushStaleTodo();
      void composer.nextActions.load();
    },
    hide() { usage?.show({}); usageRunShown = false; setContextNow(null); composer.nextActions.refresh(); }, // スレッドは開いたまま
    /** ほかのホストの会話の行が読めた: 札と文脈の目盛りを描き直す */
    sessionRowsLoaded() { if (S.ready && S.threadId) { syncUsage(); syncContext(); } },
    sessionsRefreshed() {
      contextStore.onSessionsRefreshed(viewRows(host));
      if (S.ready && S.threadId) { syncUsage(); syncContext(); }
    },
    onEvent(ev, replay = false) {
      // 会話を読み直したときの流し直し（replay）の書きかけは使わない。スレッドの枠の返事の写しが、同じ分を重ならずに渡す
      if (replay && STREAM_TYPES.has(ev?.type)) return;
      events[ev?.type]?.(ev);
    },
    /** 予定（schedule.json）が動いた: このスレッドへの返信の予定の行を描き直す */
    schedulesChanged() { composer.paintSchedules(); },
    /** 接続先の登録が変わった（ログインが済んだ・切れた）: 切れているかの印と、待っている行の送り直し */
    connChanged() { void loginExpired.connChanged(S.posts); },
    hostOffline() { retryLoad?.paint(); if (S.threadId) paintHeld(); },
    hostReady() { retryLoad?.ready(); },
    /** 接続が戻った: ToDo を読み直す（その間の変更を取りこぼさないように） */
    reconnected() {
      // 見ていないスレッドの ToDo は読まない。見えるようになったとき（flushStaleTodo）に読み直す
      if (watching()) todo?.reconnected(); else staleTodo = true;
      syncWatch({ force: true });
      void composer.nextActions.load();
    },
    contextForPanel(anchor) {
      if (!anchor?.closest?.('#chThread')) return null;
      return { sessionId: activeSession(), at: undefined, commentScope: commentScope() };
    },
    // 右パネルのファイルを返信欄へ。開いているのが、そのファイルを開いたスレッドのときだけ返す（ページのタブはコメントの束を持たないので会話で見る）
    inputFor(origin) {
      if (!S.threadId || composer.input?.disabled) return null;
      const mine = origin?.commentScope ? origin.commentScope === commentScope() : sessionIds().has(origin?.sessionId);
      if (!mine) return null;
      return (files) => {
        const added = composer.attach.attachHost(files);
        if (added) composer.focus();
        return added;
      };
    },
    panelSession: () => activeSession(),
    sideTabChanged() { syncUsage(); syncContext(); syncWatch(); if (watching()) flushStaleTodo(); void composer.nextActions.load(); announceInput(); },
    /** テスト・ほかの部品が見る */
    get state() { return { deck: deck.state, threadId: S.threadId, channelId: S.channelId }; },
  };
}
