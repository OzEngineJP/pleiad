import { carryItems } from './carry.mjs';
// チャンネルの流れ（W2、モック 02）。
// #channelsBody の中に section#chFeed.ch-feed を作る: 投稿の列（.ch-log）と入力欄（#chFeedComposer）。見出し（# 名前・目的・メンバー）は
// メインの頭（#channelsView > .top）に出す。読み書きはすべて channels.* の操作を invoke で呼ぶ（新しい WS コマンドは足さない）。
// 出来事 channelPost・channelReaction・channelThread・channelRead・channelsChanged・botsChanged で、その場で描き直す。
import { shownReadPosition } from './read-position.mjs';
//
// 部品の口（web/channels/index.mjs）: show({ kind: 'channel', id, threadId? })・hide()・onEvent(ev)。
// 合成の投稿には、会話に記録の無い操作（リアクション・編集・削除）を出さない。
// スレッドを開く空間（W3）はここに無い。要約の行・「スレッドで返信」は host.openThread(channelId, threadId) を呼ぶだけ。
// bot との DM も同じ流れ（投稿 1 つが 1 本のスレッド）。違うのは見出し（bot の顔と名前）と、@ 無しの投稿にその bot が答えることだけ。
import { el } from '../dom.mjs';
import { botIcon } from './bot-icon.mjs';
import { conversationRoom } from '../call/conversations.mjs';
import { conversationCallUI } from '../generated/react.mjs';
import { t } from '../i18n.mjs';
import { fillPost, describeCall, dayText, whenText, authorInfo, selfFace, wireAttachmentZoom, vanishedTurnPost } from './post.mjs';
import { createLoginExpired } from './login-expired.mjs';
import { createThreadComposer as defaultCreateThreadComposer, withReaction, createChannelBoard, createChannelViewSwitch, createBoardCompose, getSelfPerson, personFace, showSendingRow } from '../generated/react.mjs';
import { boardGroups, moveTarget } from './board-model.mjs';
import { threadMarkState } from '../sidebar-rows.mjs';
import { threadMarkNodes, groupMarkNodes } from '../side.mjs';
import { readChannelView, writeChannelView, layoutOf, nextFold } from './channel-view-prefs.mjs';
import { colsLayoutIcon, rowsLayoutIcon } from '../icons.mjs';
import { buildComposer, composerEls, createComposer } from '../composer/composer.mjs';
import { watchComposerOverlay } from '../composer/overlay.mjs';
import { draftStore, feedInputKey, persistDrafts, watchDrafts } from './ch-drafts.mjs';
import { createFeedSkills } from './feed-skills.mjs';
import { feedDraftKey } from './ch-attach-model.mjs';
import { openEmojiPicker } from '../emoji-picker.mjs';
import { headingButton } from './routine-entry.mjs';
import { botFromDm, shownBot } from './plain-bot.mjs';
import { notify } from '../file-actions.mjs';
import { writeClipboard } from '../clipboard.mjs';
import { creationDefaults } from '../new-item-defaults.mjs';
import { postMenu, postFixes, postText, setupPostMenu, menuPoint } from './post-menu.mjs';
import { PEOPLE_OFF, loadChannelPeople, peopleKey, personLookup, blockPeopleOf, mentionCandidates, viewSides } from './channel-people.mjs';
import { findPost, flashPost, pageSize, scrollPageSize } from './post-navigation.mjs';
import { announce } from '../message-actions.mjs';
import { penGlyph, saveTail } from '../resend-band.mjs';
import { removePost, watchRemovals, maskPending, shownRows } from './post-removal.mjs';
import { show as showRow, hide as hideRow, swap as swapRow } from '../motion.mjs';
import { runVocab, viewRows } from './agent-run.mjs';
import { ARCHIVE_STATUS } from './thread-statuses.mjs';
import { threadMenuItems, statusMenuItems, threadWrites, threadActs, UNDO_MS } from './thread-menu.mjs';
import { hostOrOwnOrNull, isOtherHost, ownHostIdOrNull } from '../host-ref.mjs';
import { signalComposerSurfacesChanged } from '../rows-privacy-placement.mjs';
import { hostAt } from './host-at.mjs';
import { createFeedOthers, rowUnread } from './feed-others.mjs';
import { failedLoad } from './retry-load.mjs';
import { channelSchedules, startHostOf, startTarget } from './start-host.mjs';
import { createWorkPlaces } from './work-places.mjs';


const NEAR_BOTTOM = 80;
/** 見出しの顔の列に並べるほかの人の数（これより多い分は「+N」） */
const MEMBER_FACE_MAX = 5;
const authorSame = (a, b) => JSON.stringify([a?.kind, a?.botId, a?.sessionId, a?.routineId]) === JSON.stringify([b?.kind, b?.botId, b?.sessionId, b?.routineId]);

export function createFeed(services) {
  const body = document.getElementById('channelsBody');
  const top = document.querySelector('#channelsView > .top');
  const title = document.getElementById('channelsPageTitle');
  if (!body || !top || !title) return {};

  const S = {
    id: null, hostId: null, channel: null, posts: [], index: new Map(), summaries: {}, threads: {}, nextBefore: null,
    bots: new Map(), loadingOlder: null, seq: 0, readSent: 0, ready: false,
    postsRead: false,   // 投稿の本文（channels.read）を読んだか。ボードを見ている間は読まない（カードは rows の要約から）
    boardRowsRead: false,
    rows: new Map(),   // スレッドの目次（channels.threads の行。本文は持たない）: 未読・状態・作業場所
    queue: [],   // 読み込んでいる間に届いた出来事。読み終えてから順に当てる（読んだ写しが古くても取りこぼさない）
    people: PEOPLE_OFF,   // チャンネルの人（channels.people。組織のチャンネルで、同意した PC・クラウドのときだけ。web/channels/channel-people.mjs）
  };
  // 流れの読み元のホスト（S.hostId）へ向けた束。横に別のホストのスレッドを開いていても、流れはそのまま
  const host = hostAt(services, () => S.hostId);
  const titleI18n = title.getAttribute('data-i18n');

  // ---------------------------------------------------------------- DOM
  const root = el('section', 'ch-feed');
  root.id = 'chFeed';
  root.hidden = true;
  const log = el('div', 'ch-log');
  log.setAttribute('role', 'log');
  log.setAttribute('aria-label', t('channels:feed.log'));
  log.tabIndex = 0;
  const jump = el('button', 'ch-jump', t('channels:feed.newer'));
  const pendingIds = new Set();
  function showJump(visible) {
    jump.hidden = !visible;
  }
  jump.type = 'button';
  showJump(false);
  // ---- 投稿を始めるホスト。入力欄の道具（添付・スキル・起こす前の確かめ）も、このホストへ向ける
  let chosenHost = null;   // 人が選んだホスト。書きかけと一緒に戻す
  const infoOn = new Map();   // ほかのホスト → そのホストでの bot とチャンネルの作業フォルダー（どちらもホストごとに違う）
  const startAt = hostAt(services, () => startTarget(start(), S.hostId));
  const startPlaces = createWorkPlaces({ host: startAt, onReady: () => composer.refresh() });
  /** 書いている文で最初に呼んでいる bot。DM はその bot */
  function calledBot() {
    if (S.channel?.kind === 'dm') return S.bots.get(S.channel.botId) ?? null;
    const text = composer.draftText;
    return mentionableBots().map((bot) => ({ bot, at: text.indexOf(`@${bot.name}`) })).filter((x) => x.at >= 0).sort((a, b) => a.at - b.at)[0]?.bot ?? null;
  }
  function start() {
    if (!S.channel) return null;
    return startHostOf(host, S.channel, { at: S.hostId ?? ownHostIdOrNull(), chosen: chosenHost, usual: calledBot()?.usualHostId ?? null });
  }
  /** そのホストでの bot（読めるまで空）と、チャンネルの作業フォルダー */
  function infoAt(hostId) {
    if (hostId === S.hostId) return { bots: S.bots, cwd: S.channel.cwd ?? null };
    if (!infoOn.has(hostId)) {
      const pending = { bots: new Map(), cwd: null };
      infoOn.set(hostId, pending);
      Promise.all([host.invokeOn(hostId, 'bots.list'), host.invokeOn(hostId, 'channels.get', { channelId: S.id })]).then(([got, channel]) => {
        if (infoOn.get(hostId) !== pending) return;
        infoOn.set(hostId, { bots: new Map((got?.bots ?? []).map((b) => [b.id, b])), cwd: channel?.cwd ?? null });
        composer.refresh();
      }, () => { if (infoOn.get(hostId) === pending) infoOn.delete(hostId); });
    }
    return infoOn.get(hostId);
  }
  function startPlace() {
    const at = start();
    if (!at?.hosts.length) return null;
    if (at.blocked && !at.hosts.some(row => row.id === at.id)) {
      return { hostName: at.name, cwd: '', place: { hosts: at.hosts, mainHostId: '', childHostIds: [], hostOnly: true } };
    }
    const { bots, cwd } = infoAt(startTarget(at));
    const bot = bots.get(calledBot()?.id);
    if (bot) startPlaces.warm([bot]);
    return { hostName: at.name, cwd: (bot ? startPlaces.of(bot, cwd).cwd : cwd) ?? '',
      place: { hosts: at.hosts, mainHostId: at.id ?? '', childHostIds: [], hostOnly: true } };
  }
  // 「/」のスキル候補: 宛先の bot（@ した bot。居なければメンバー。DM は DM の bot）が動く場所のスキル（web/channels/feed-skills.mjs）
  const feedSkills = createFeedSkills({
    host: startAt,
    places: startPlaces,
    allBots: () => mentionableBots(),
    fallback: () => callableBots(),
    channelCwd: () => S.channel?.cwd ?? null,
  });
  // 入力欄はスレッド・チャットと同じ部品（web/ui/channels/ChannelComposer.tsx。#chFeedComposer・#chFeedPrompt）。
  // 流れの違い: 会話を持たないので `!` と /compact は無い。予約送信（▾）と ↑ の呼び出しはスレッドと同じに使える
  const composer = (host.createThreadComposer ?? defaultCreateThreadComposer)({
    host: startAt,
    place: {
      chosenHost: () => chosenHost,
      onHost(hostId) {
        composer.saveDraft();
        composer.setDraftKey(feedInputKey(S.id, S.hostId, hostId));
        chosenHost = hostId;
        composer.saveDraft();
        composer.refresh();
      },
    },
    placeState: () => startPlace(),
    blocked: () => start()?.blocked ?? null,
    hostNotice: () => start()?.notice,
    openSharing: () => host.openSharing?.(),
    // md-editor.mjs 経由で generated/react.mjs を読む部品は、束ねる側から読めないのでここで渡す
    kit: { buildComposer, composerEls, createComposer, draftStore, persistDrafts,
      watchDrafts: listener => watchDrafts({
        occupied: listener.occupied,
        restore(key, draft) {
          if (S.id && !S.hostId && chosenHost && key === feedDraftKey(S.id, chosenHost)) {
            composer.saveDraft();
            composer.setDraftKey(feedInputKey(S.id, null, chosenHost));
          } else listener.restore(key, draft);
        },
      }),
    },
    prefix: 'chFeed',
    shell: false,
    // i18n-dynamic: channels:feed.composer.label
    // i18n-dynamic: channels:feed.composer.send
    labels: { input: 'channels:feed.composer.label', send: 'channels:feed.composer.send' },
    bucket: () => S.id,
    // 入力欄の上の「あなた待ち」の、この入力欄の場所（スレッドに入らない投稿。サーバーの待ちの place.id と同じ形）
    waitPlace: () => (S.id ? `c/${S.id}/` : null),
    botOf: (id) => S.bots.get(id),
    candidates: () => candidates(),
    blockBots: () => mentionableBots(),
    blockPeople: () => blockPeopleOf(S.people, getSelfPerson().uid ?? null, t('channels:feed.you')),
    suggest: () => suggestion(),
    skills: feedSkills,
    wakePreview: (text) => startAt.invoke('channels.wakePreview', { channelId: S.id, text }),
    backendLabel: (id) => host.state?.backends?.find((b) => b.id === id)?.label ?? id,
    onSend: (draft) => post(draft),
    onPutBack: paintDraft,
    // 流れへの投稿の予定（threadId が null の行。channels.schedulePost）。入力欄の上の「送信予定」に並ぶ
    schedules: () => channelSchedules(host, S.id),
    // ↑ で呼び出す、自分が流れに送った投稿（新しい順）
    recall: () => shownPosts().filter((p) => p.author?.kind === 'human' && !p.deletedAt).reverse(),
    // 「編集」（その場で直す）。流れには送り直し・分岐が無いので、帯は［保存］だけ（tail.save）
    edit: { target: (id) => saveTarget(id), send: (ctx) => savePost(ctx), branch: async () => false,
      decorate: (id, on) => editDecorate(id, on), locate: (id) => flashPost(postEls.get(id)) },
  });
  if (composer.work.wrap) composer.work.wrap.hidden = true;
  // 待ち一覧の初回描画後に作業ボタンを隠すので、空になった帯もここで閉じる。
  composer.syncStripVisible();
  // ボード。投稿の列・入力欄と同じ #chFeed の中に置き、root.dataset.view で入れ替える（CSS）
  const board = createChannelBoard();
  const viewSwitch = createChannelViewSwitch();
  let viewPref = readChannelView();
  let compose = null;   // ボードから書いている行き先 { group: 列・節の id（'' は状態なし）, seq: 送った数（次の置き場の鍵） }。閉じていれば null
  let pendingThreads = [];   // ボードから送って行がまだ届いていないスレッド { key, id, group, title }
  let destMenuOpen = false;   // 行き先の札のメニューが開いているか
  let focusNew = null, focusSeq = 0;   // 閉じたときにフォーカスを戻す ＋ { group, seq }（描くときだけ渡す）
  // ボードの下の入力欄の置き場（web/ui/entry.tsx の createBoardCompose）。頭の ＋ で高さ 0 から開く。
  // ボードを見ている間は入力欄（同じ #chFeedComposer）をこの中へ移す。行き先の段（状態の札・閉じる）は入力欄の箱の上に置き、ボードの外では CSS で隠す
  const boardCompose = createBoardCompose();
  composer.composer.els.cbox.before(boardCompose.dest);
  root.append(log, jump, composer.el, board.el, boardCompose.el);
  composer.bindDropZone(root);
  wireAttachmentZoom(log, host);
  body.append(root);
  const emptyNote = body.querySelector(':scope > .ch-empty');

  const calls = host.conversationCalls;
  const callHead = calls && conversationCallUI.head();
  function callRow(post) {
    const row = post.away ? null : describeCall(calls, post.hostId ?? S.hostId, post, ctxOf(post));
    if (row && post.notice?.room?.kind === 'channel') {
      row.call.reply = () => openThread(post);
      row.call.lastAt = summaryOf(post.id)?.lastAt;
      row.call.replies = summaryOf(post.id)?.count ?? 0;
    }
    return row;
  }
  const posts = host.createChannelPosts(log, (node, post) => fillPost(node, post, ctxOf(post)), callRow);
  const updateCall = () => callHead?.(calls.entry(S.hostId, conversationRoom(S.channel)));
  calls?.subscribe(() => { if (S.ready && !root.hidden) { updateCall(); paintAll(); } });
  if (calls) host.callPages.subscribe(() => { if (S.ready && !root.hidden) paintAll(); });
  const postEls = posts.nodes;
  // アーカイブしたスレッド（根の投稿の id）。流れには出さない。読み込んだ後のスレッドの知らせ（statusId）で増減する
  const archived = new Set();
  const isArchived = (id) => archived.has(id) || S.threads[id]?.statusId === ARCHIVE_STATUS;
  // ほかのホストの分。投稿は hostId を持つ（web/channels/feed-others.mjs）
  const others = createFeedOthers({
    rows: (channelId) => host.otherRows?.()?.channel(channelId) ?? [],
    invokeOn: (hostId, op, args) => host.invokeOn(hostId, op, args),
    limit: () => pageSize(log),
    keep: (list, summaries) => maskPending(list.filter((p) => shown(p, summaries))),
    onChange: othersChanged,
  });
  const hostCtx = new Map();   // ホスト → そのホストの投稿を描く道具
  const hostOf = (p) => {
    if (!p?.hostId) return host;
    return ctxOf(p).host;
  };
  function ctxOf(p) {
    if (!p.hostId) return ctx;
    if (!hostCtx.has(p.hostId)) hostCtx.set(p.hostId, Object.create(ctx, { host: { value: hostAt(services, () => p.hostId) } }));
    return hostCtx.get(p.hostId);
  }
  const postOf = (id) => S.index.get(id) ?? others.get(id);
  const summaryOf = (id) => S.summaries[id] ?? others.find(id)?.summary;
  const threadOf = (id) => S.threads[id] ?? others.find(id)?.thread;
  const rowOf = (id) => S.rows.get(id) ?? others.row(id);
  // スレッドの操作の宛先。ほかのホストのスレッドは、流れに投稿を読んでいなくても（ボードのカード）行の口からホストが分かる
  const hostOfThread = (id) => hostOf({ hostId: others.hostId(id) });
  let archiveRevision = 0;
  let archivePostChanges = null;
  const narrow = () => window.matchMedia?.('(max-width: 700px)').matches;

  // ログイン切れで止まった投稿の行（［ログインし直す］）。送り直すのはスレッドの中
  const loginExpired = createLoginExpired({
    host,
    onChange: () => { if (S.ready && !root.hidden) repaintAll(); },
    retry: async () => false,
  });

  // ---------------------------------------------------------------- 発言者・bot
  const ctx = {
    loginExpired,
    host,
    get bots() { return S.bots; },
    // ほかの人の名前（組織の名簿。同意の無い PC では引けず「メンバー」）
    person: (uid) => S.personOf?.(uid) ?? null,
    // チャンネルの人（bot の投稿の「〇〇さんの依頼」を出すか。post.mjs の requesterLabel）
    people: () => S.people ?? null,
    summaryOf, threadOf,
    // 要約の行の最後に出すホスト名（一覧の行と同じ条件。1 台だけ・1 台に絞っている間は null）
    hostNameOf: (p) => host.side?.rowHost?.(p.hostId ?? S.hostId) ?? null,
    // 根の投稿は約 3 行で溶かす
    preview: () => true,
    rowOf: (id) => rowOf(id) ?? null,
    chipOf: (id) => chipOf(id),
    marksOf: (id) => threadMarks('post', id),
    // 一覧を閉じて一部だけ読んでいる間は行が無いことがある: 足してもらい、届いたら名前を描き直す
    sessionTitle: (id) => {
      const title = viewRows(host).find((s) => s.id === id)?.title ?? null;
      if (title == null && id) void host.ensureListRows?.([id]).then((added) => { if (added && S.ready && !root.hidden) repaintAll(); });
      return title;
    },
    actions: {
      react: (p, emoji, on, had) => react(p, emoji, on, had),
      quick: (p, emoji) => react(p, emoji, true, false),
      openThread: (p) => openThread(p),
      menu: (p, x, y, anchor) => openMenu(p, x, y, anchor),
      chip: (p, button) => openChipMenu(p, button),
    },
  };

  async function loadBots() {
    try {
      const got = await host.invoke('bots.list');
      S.bots = new Map((got?.bots ?? []).map((b) => [b.id, shownBot(b, t)]));
      feedSkills.warm();
    } catch { /* bot の操作がまだ無い・失敗しても投稿は読める。発言者は名前を持たない扱い */ }
  }

  const youInitial = () => [...t('channels:feed.you')][0] ?? '?';
  const memberBots = () => (S.channel?.kind === 'dm' ? [S.bots.get(S.channel.botId)] : (S.channel?.members ?? []).map((id) => S.bots.get(id))).filter(Boolean);

  // i18n-dynamic: channels:feed.botState.
  const stateHint = (bot) => (bot.state === 'working' || bot.state === 'waiting' ? t(`channels:feed.botState.${bot.state}`) : '');
  /** 入力欄の `@名前` を顔＋名前の塊にする bot（今ある bot の全員。メンバーでない bot も、書けば投稿のときメンバーに足される） */
  const allBots = () => [...S.bots.values()].filter((b) => !b.plain);
  /** @ で呼べる bot。人どうしの DM では呼べない */
  const mentionableBots = () => (S.channel && S.channel.kind !== 'direct' ? allBots() : []);
  /** @ の一覧に出す bot: チャンネルのメンバー。メンバーがまだいないチャンネルは、いる bot の全員（選べば投稿のときメンバーに足される） */
  const callableBots = () => (memberBots().length ? memberBots() : mentionableBots());
  // 人がいれば「メンバー」の見出しで人が先・bot が後（web/channels/channel-people.mjs）。いなければ今の並び
  function candidates() {
    if (!S.channel || S.channel.kind === 'direct') return [];
    return mentionCandidates({
      people: S.people, selfUid: getSelfPerson().uid ?? null, memberBots: memberBots(), bots: callableBots(), t,
      botRow: (b) => ({ id: b.id, name: b.name, icon: b.icon, iconImage: b.iconImage, color: b.color, backend: b.backend ?? null, hint: stateHint(b) }),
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
    if (S.ready && JSON.stringify(got) !== before) { repaintAll(); paintHead(); }   // 見出しの顔の列も人の顔ぶれで描き直す
  }
  /** 誰も呼ばれていない文に勧める bot。この流れで最後に返事をした bot、無ければ先頭のメンバー（メンバーがいなければ先頭の bot） */
  function suggestion() {
    if (!S.channel || S.channel.kind !== 'channel') return null;
    const members = callableBots();
    const last = [...S.posts].reverse().find((p) => p.author?.kind === 'bot' && members.some((b) => b.id === p.author.botId));
    return (last && S.bots.get(last.author.botId)) || members[0] || null;
  }

  // ---------------------------------------------------------------- 見出し
  function paintPlaceholder() {
    const ch = S.channel;
    if (!ch) return;
    // 送信の近道は、指で使う画面には出さない（Chats の入力欄の案内と同じ決まり）
    const keys = window.matchMedia?.('(pointer:coarse)').matches ? '' : ` · ${t('channels:feed.composer.sendKeys')}`;
    if (ch.kind === 'direct') composer.setPlaceholder(t('channels:feed.directMessage', { name: ch.name }) + keys);
    else if (ch.kind === 'dm') composer.setPlaceholder(t('channels:feed.composer.dm', { name: ch.name }) + keys);
    else if (narrow()) composer.setPlaceholder(t('channels:feed.composer.shortPlaceholder', { name: ch.name }));
    else composer.setPlaceholder(t('channels:feed.composer.placeholder', { name: ch.name }) + keys);
  }
  window.matchMedia?.('(max-width: 700px)').addEventListener?.('change', paintPlaceholder);

  // エージェントのロゴ・モデルの名前の表が届いたら、出している投稿を描き直す
  const vocab = runVocab(host);
  vocab.onChange(() => {
    if (!S.ready || root.hidden) return;
    for (const p of S.posts) {
      if (p.author?.kind === 'bot' || (p.notice?.from?.backend && p.notice?.to?.backend)) repaint(p.id);
    }
  });

  function paintHead() {
    if (root.hidden) return;   // 見出しは bot のページなどと共有する。開き直すときは show() が描く
    const ch = S.channel;
    top.classList.toggle('ch-top', Boolean(ch));
    for (const n of top.querySelectorAll('.ch-head-x')) n.remove();
    if (!ch) { paintView(); return; }
    title.removeAttribute('data-i18n');
    // 見出しがどのチャンネルの名前かの印（戻る・進むの履歴が、移った直後に前のチャンネルの名前を読まないため）
    title.dataset.channel = S.id;
    const dmBot = ch.kind === 'dm' ? S.bots.get(ch.botId) : null;
    if (dmBot || ch.kind === 'direct') {
      const canOpenBot = dmBot && !dmBot.dmOnly;
      const nm = el(canOpenBot ? 'button' : 'span', 'ch-nm');
      const face = dmBot ? botIcon(dmBot, 'ch-hash') : personFace({ uid: ch.peerUid, name: ch.name, className: 'ch-av you' });
      nm.append(face, document.createTextNode(ch.name));
      if (canOpenBot) {
        nm.type = 'button';
        nm.title = t('channels:side.openBot');
        nm.onclick = () => (host.navigateHere ?? host.navigate)({ kind: 'bot', id: dmBot.id });
        title.removeAttribute('title');
      } else title.title = ch.name;
      title.replaceChildren(nm);
    } else {
      title.replaceChildren(el('span', 'ch-hash', '#'), document.createTextNode(ch.name));
      title.title = ch.name;
    }
    const x = (node) => { node.classList.add('ch-head-x'); top.append(node); return node; };
    // ［投稿｜ボード］は題の後、並べ方は右端（メンバーの前）。状態の組を持つチャンネルだけ
    const boards = boardable();
    if (boards) x(viewSwitch.view);
    x(el('span', 'ch-purpose', ch.kind === 'dm' ? '' : ch.purpose ?? ''));
    if (boards) x(viewSwitch.layout);
    paintView();
    const members = el('span', 'ch-members');
    // 並びは 自分 → ほかの人（channels.people。人を読まないチャンネル・読めないときは空）→ bot。人は多いと見出しからはみ出すので数個まで、残りは「+N」
    const folks = blockPeopleOf(S.people, viewSides(S.people, getSelfPerson().uid ?? null).selfUid);
    const who = [t('channels:feed.you'), ...folks.map((p) => p.name), ...memberBots().map((b) => b.name)];
    members.title = t('channels:feed.members', { names: who.join(t('channels:feed.reactionSep')) });
    members.setAttribute('role', 'img');
    members.setAttribute('aria-label', members.title);
    members.append(selfFace('ch-av you'), ...folks.slice(0, MEMBER_FACE_MAX).map((p) => personFace({ uid: p.uid, name: p.name, avatarVersion: p.avatarVersion ?? undefined, className: 'ch-av you' })));
    // 「+N」は要素を足さず、data-more を CSS の ::before で出す（自分と人の顔の後・bot の前に並ぶ。web/channels-feed.css）
    if (folks.length > MEMBER_FACE_MAX) members.dataset.more = `+${folks.length - MEMBER_FACE_MAX}`;
    members.append(...memberBots().map((b) => botIcon(b, 'ch-av')));
    if (ch.kind !== 'direct') x(members);
    // チャンネルとダイレクトメッセージの通話
    if (calls) x(updateCall());
    const at = hostOrOwnOrNull(S.hostId);   // 自分のホストが無い画面で PC が全部止まっていれば、ルーティンを聞く相手が無い
    if (at && !host.blockedHost?.(at) && ch.kind !== 'direct' && !ch.archivedAt) x(headingButton(host, ch, at));   // ［ルーティン n］（W5）
    paintPlaceholder();
    composer.setDisabled(Boolean(ch.archivedAt), t('channels:feed.archived'));
  }

  function clearHead() {
    top.classList.remove('ch-top');
    for (const n of top.querySelectorAll('.ch-head-x')) n.remove();
    delete title.dataset.channel;
    if (titleI18n) { title.setAttribute('data-i18n', titleI18n); title.textContent = t(titleI18n); title.removeAttribute('title'); }
  }

  // ---------------------------------------------------------------- 投稿の列
  let lastTop = 0;
  const nearBottom = () => !S.nextAfter && log.scrollHeight - log.scrollTop - log.clientHeight < NEAR_BOTTOM;
  const toBottom = () => { log.scrollTop = log.scrollHeight; showJump(false); };
  // 入力欄は流れの下端に重ねる。高さを --composer-h に入れて、末尾の余白と「新しい投稿」をチャット・スレッドと同じ規則で上げる
  watchComposerOverlay({ frame: root, composer: composer.el, pill: composer.composer.els.cbox, log, atBottom: nearBottom });

  /** 並べる投稿（末尾に続く消えた投稿は畳む。返信のある根は残す。web/channels/post-removal.mjs） */
  const keepRow = (p) => (summaryOf(p.id)?.count ?? 0) > 0;
  const shownPosts = () => shownRows(others.merge(S.posts, { older: Boolean(S.nextBefore), newer: Boolean(S.nextAfter) }), keepRow);

  function paintAll() {
    const rows = calls?.personal(S.hostId, conversationRoom(S.channel), shownPosts()) ?? shownPosts();
    // 保存先の定義だけで開いた面は投稿を読めていないので、「まだ無い」とは言わない
    const empty = !rows.length && (S.stored ? t('channels:feed.emptyStored') : S.channel?.kind === 'direct'
      ? t('channels:feed.directMessage', { name: S.channel.name }) : S.channel?.kind === 'dm'
        ? t('channels:feed.emptyDm', { name: S.channel.name }) : t('channels:feed.emptyChannel'));
    // 出すものが無く PC の許可が足りないときは、「投稿がありません」で許可の案内を消さない
    if (!rows.length && retryLoad?.approving?.()) return;
    posts.show({ posts: rows, dayLabel: dayText, empty,
      older: S.nextBefore || others.more() ? t('channels:feed.older') : undefined });
  }
  /** ほかのホストの分が動いた（文が届いた・つながった・切れた）。読んでいる所を動かさずに描き直す */
  function othersChanged(ids) {
    if (!S.ready) return;
    if (boardOn()) { paintBoard(); return; }
    if (!S.postsRead) return;
    const stick = nearBottom(), last = shownPosts().at(-1)?.id;
    const logTop = log.getBoundingClientRect().top;
    const anchor = [...postEls].find(([, node]) => node.getBoundingClientRect().bottom > logTop);
    const top = anchor?.[1].getBoundingClientRect().top;
    paintAll();
    for (const id of ids) repaint(id);
    const latest = shownPosts().at(-1);
    if (stick) { toBottom(); markRead(); }
    else {
      const node = anchor && postEls.get(anchor[0]);
      if (node) log.scrollTop += node.getBoundingClientRect().top - top;
      if (latest && latest.id !== last && ids.has(latest.id) && !latest.away) showJump(true);
    }
  }

  function repaint(id) {
    const p = postOf(id);
    const node = postEls.get(id);
    if (p && node && callRow(p)) return paintAll();
    if (p && node) fillPost(node, p, ctxOf(p));
  }
  function repaintAll() {
    let redraw = false;
    for (const [id, node] of postEls) {
      const post = postOf(id);
      if (!post) continue;
      if (callRow(post)) redraw = true;
      else fillPost(node, post, ctxOf(post));
    }
    if (redraw) paintAll();
  }

  function addPost(p) {
    S.posts.push(p);
    S.index.set(p.id, p);
    paintAll();
    postEls.get(p.id)?.classList.add('enter');
  }

  // ---------------------------------------------------------------- 読み込み
  const isHere = (channelId) => channelId === S.id;
  // 黙って終えたターンの消えた投稿は並べない。返信のスレッドを持つものは残す
  const shown = (p, summaries) => !vanishedTurnPost(p) || Boolean(summaries?.[p.id]?.count);

  async function load(id, around) {
    const seq = ++S.seq;
    retryLoad = null;
    archiveRevision += 1;
    archivePostChanges = null;
    boardTotals = null;
    boardPages.clear();
    archived.clear();
    S.loadingOlder = null;
    S.ready = false;
    S.postsRead = false;
    S.boardRowsRead = false;
    S.queue = [];
    S.people = PEOPLE_OFF;
    S.personOf = null;
    posts.show({ loading: t('channels:feed.loading') });
    // 読み元のホストから読めない時は、定義を保存先から読み（web/items/screen.mjs の storedRead）、そのホストのスレッドも行から並べる
    try {
      // 定義を読んでいる途中で接続が落ち着くことがある。最初から停止中で定義しかなかった場合と区別する。
      const connecting = S.hostId && host.hostStateOf?.(S.hostId) === 'connecting';
      const [channel] = await Promise.all([host.invoke('channels.get', { channelId: id }), loadBots()]);
      if (seq !== S.seq) return;
      // ホストも保存先も知らないチャンネル
      if (!channel) throw Object.assign(new Error('CHANNEL_NOT_FOUND'), { code: 'CHANNEL_NOT_FOUND' });
      const stored = channel.fromPlace || host.readsStored?.(S.hostId);
      others.open(id, stored ? null : S.hostId);
      if (around) viewPref = { ...viewPref, view: 'posts' };
      // ボードを見ているなら投稿の本文は読まない。カードは目次（channels.threads）の要約から描き、投稿へ戻したときに読む
      const board = !around && channel?.kind === 'channel' && Array.isArray(channel.threadStatuses) && viewPref.view === 'board';
      // チャンネルの人（名前・@ の候補）は投稿と並べて読む。人を読まないチャンネルはすぐ PEOPLE_OFF
      const [page] = await Promise.all([
        board || (S.viewThread && narrow()) ? null : stored ? { posts: [] }
          : host.invoke('channels.read', { channelId: id, around, limit: pageSize(log, false, Boolean(around)), channelFeed: true }),
        loadPeople(channel, seq),
        board || (S.viewThread && narrow()) ? null : others.read(),
      ]);
      if (seq !== S.seq) return;
      if (around && page?.posts?.length) await others.readTo(page.posts[0].at);
      if (seq !== S.seq) return;
      S.channel = channel;
      S.stored = Boolean(stored);
      if (channel.kind === 'dm' && channel.botId && !S.bots.has(channel.botId)) S.bots.set(channel.botId, botFromDm(channel));
      if (page) takeFeed(page);
      else { S.posts = []; S.index = new Map(); S.summaries = {}; S.threads = {}; S.nextBefore = null; S.nextAfter = null; S.feedThrough = null; }
      S.ready = true;
      if (!page) S.rows = new Map();
      paintHead();
      paintAll();
      void loginExpired.warm(S.posts);
      if (board && !(S.viewThread && narrow())) void loadRows();
      for (const ev of S.queue.splice(0)) events[ev.type]?.(ev);
      composer.syncEdit();   // 直しかけの下書き（その場の編集）を、投稿が並んでから戻す
      if (!around) toBottom();
      fillLog(seq);
      markRead();
      if (stored) {
        retryLoad = { ready: () => load(id, around) };
        // 保存先の定義だけで開くと投稿は読みに行かない。出すものが無ければ、PC の許可が足りないかを見る
        if (!shownPosts().length) {
          retryLoad = failedLoad({ host, state: S, error: { hostId: S.hostId, connecting }, pane: posts, read: () => load(id, around),
            loading: { loading: t('channels:feed.loading') }, onlyApproval: true });
        }
      }
    } catch (err) {
      if (seq !== S.seq) return;
      showLoadError(err, () => load(id));
    }
  }
  let retryLoad = null;   // 読めなかった時の読み直し。ホストがつながったら呼ぶ（hostReady）
  /** 見つからない時の文。保存先を読めていなければ、無いとは言わない */
  const missingText = () => (host.items?.pending?.() === 'down' || host.items?.settled?.() === false
    ? t('ui:settings.plus.loadFailed') : t('channels:feed.composer.channelMissing'));
  function showLoadError(err, retry) {
    retryLoad = failedLoad({ host, state: S, error: err, pane: posts, read: retry,
      loading: { loading: t('channels:feed.loading') },
      message: () => host.offlineText?.(err) ?? (err?.code === 'CHANNEL_NOT_FOUND' ? missingText()
        : t('channels:feed.loadFailed', { error: err?.message ?? String(err) })) });
  }
  const olderMark = () => `${S.nextBefore}\n${others.mark()}`;
  /** 低い投稿ばかりだとスクロールできず前の投稿に届かないので、画面が埋まるまで続きを読む（読めなければ止める） */
  const fillLog = (seq) => requestAnimationFrame(async () => {
    if (seq !== S.seq || boardOn() || !log.clientHeight || log.scrollHeight > log.clientHeight) return;
    const from = olderMark();
    await loadOlder(false, 2);
    if (olderMark() !== from) fillLog(seq);
  });
  /** 読んだ最初の頁を流れに入れる */
  function takeFeed(page) {
    S.rows = new Map((page.rows ?? []).map(r => [r.threadId, r]));
    // 消して 6 秒の［元に戻す］を待っている投稿は、読み直しても消えたまま（maskPending）
    S.posts = maskPending((page.posts ?? []).filter((p) => shown(p, page.summaries)));
    S.index = new Map(S.posts.map((p) => [p.id, p]));
    S.summaries = page.summaries ?? {};
    S.threads = Object.fromEntries((page.threads ?? []).map((th) => [th.threadId, th]));
    S.nextAfter = page.nextAfter ?? null;
    pendingIds.clear();
    if (S.nextAfter) showJump(true);
    S.nextBefore = page.nextBefore ?? null;
    S.feedThrough = S.nextBefore;
    S.postsRead = true;
  }
  /** ボードを見ている間に開いたチャンネルを、投稿へ戻したときに読む（出来事は読み終えるまで溜めて、後から当てる） */
  async function readFeed() {
    retryLoad = null;
    if (S.postsRead || !S.ready) return;
    const seq = S.seq, id = S.id;
    S.ready = false;
    posts.show({ loading: t('channels:feed.loading') });
    try {
      const [page] = await Promise.all([host.invoke('channels.read', { channelId: id, limit: pageSize(log), channelFeed: true }), others.read()]);
      if (seq !== S.seq) return;
      takeFeed(page);
      S.ready = true;
      paintAll();
      void loginExpired.warm(S.posts);
      for (const ev of S.queue.splice(0)) events[ev.type]?.(ev);
      composer.syncEdit();
      toBottom();
      fillLog(seq);
      markRead();
    } catch (err) {
      if (seq !== S.seq) return;
      S.ready = true;
      showLoadError(err, () => void readFeed());
    }
  }

  function loadOlder(newer = false, limit = scrollPageSize(log, false)) {
    if (S.loadingOlder) return S.loadingOlder;
    if (archivePostChanges || !(newer ? S.nextAfter : S.nextBefore || others.more()) || !S.ready) return;
    const loading = readOlder(newer, limit);
    S.loadingOlder = loading;
    void loading.then(() => { if (S.loadingOlder === loading) S.loadingOlder = null; });
    return loading;
  }

  async function readOlder(newer, limit) {
    const seq = S.seq;
    const revision = archiveRevision;
    try {
      // ほかのホストの方が新しい所までしか読めていなければ、そちらの続きだけを読む
      const floor = others.floor(), own = S.nextBefore ? S.posts[0]?.at ?? Infinity : -Infinity;
      if (!newer && floor > own) { await others.readBefore(floor); return; }
      const page = await host.invoke('channels.read', { channelId: S.id, ...(newer ? { after: S.nextAfter } : { before: S.nextBefore }), limit, channelFeed: true });
      if (seq !== S.seq || revision !== archiveRevision) return;
      const older = maskPending((page.posts ?? []).filter((p) => !S.index.has(p.id) && shown(p, page.summaries)));
      const before = log.scrollHeight - log.scrollTop;
      S.posts = newer ? [...S.posts, ...older] : [...older, ...S.posts];
      for (const p of older) S.index.set(p.id, p);
      Object.assign(S.summaries, page.summaries ?? {});
      for (const th of page.threads ?? []) S.threads[th.threadId] = th;
      for (const row of page.rows ?? []) S.rows.set(row.threadId, row);
      if (newer) {
        S.nextAfter = page.nextAfter ?? null;
        for (const p of older) pendingIds.delete(p.id);
        if (!S.nextAfter && pendingIds.size) S.nextAfter = S.posts.at(-1)?.id;
        // 最後のページを読み込んでも、末尾までスクロールするまではボタンを残す。
        if (S.nextAfter) showJump(true);
      }
      else S.nextBefore = page.nextBefore ?? null;
      if (!newer) S.feedThrough = S.nextBefore;
      paintAll();
      repaintAll();
      if (!newer) log.scrollTop = log.scrollHeight - before;
    } catch { /* 次のスクロールで取り直す */ }
  }

  // ---------------------------------------------------------------- 既読
  let readTimer = null;
  const active = () => !root.hidden && !root.inert && (root.closest('#chDeck')?.dataset.deck ?? 'feed') === 'feed'
    && document.body.classList.contains('channels') && (host.isForeground?.() ?? document.visibilityState !== 'hidden');
  function markRead() {
    if (S.nextAfter) return;
    host.completionPresenceChanged?.();
    clearTimeout(readTimer);
    readTimer = setTimeout(() => {
      const channelId = S.id;
      // ボードを見ているだけでは既読にしない（スレッドの既読は、開いたスレッドの面が付ける）
      if (!channelId || !S.ready || !S.postsRead || boardOn() || !active() || !nearBottom()) return;
      const at = shownReadPosition(S.posts);
      for (const part of others.shown()) sendOtherRead(part.hostId, shownReadPosition(part.posts));
      if (at <= S.readSent) return;
      const seq = S.seq;
      S.readSent = at;
      host.invoke('channels.markRead', { channelId, at }).catch(() => { if (S.seq === seq && S.readSent === at) S.readSent = 0; });
    }, 300);
  }
  const otherRead = new Map();   // ホスト → 送った既読の位置
  function sendOtherRead(hostId, at) {
    if (at <= (otherRead.get(hostId) ?? 0)) return;
    otherRead.set(hostId, at);
    host.invokeOn(hostId, 'channels.markRead', { channelId: S.id, at }).catch(() => { if (otherRead.get(hostId) === at) otherRead.delete(hostId); });
  }
  document.addEventListener('visibilitychange', () => { if (active()) markRead(); });

  // 送信中の行（showSendingRow）は、常駐の入力欄の直前に挿さる。入力欄はチャンネルを替えても同じ物なので、
  // 別のチャンネルへ移ったら前のチャンネルへ送った分を外す。送れた・失敗した・同じ投稿（clientId）が届いたときも外す
  const sendingRows = new Set();
  const sendingByClient = new Map();
  function clearSendingRows() { for (const stop of [...sendingRows]) stop(); }

  // ---------------------------------------------------------------- 操作
  async function post({ text, attachments, confirmedWake, clientId, at, target }) {
    // 送り先は押した時のチャンネル。応答を待つ間に別の場所へ移ったら、流れへの追加・スクロール・スレッドを開くのは移った先に持ち込まない
    const channelId = S.id;
    const startId = target ? (isOtherHost(target) ? target : null) : startTarget(start(), S.hostId);
    paintStart();
    const send = (op, args) => (startId === S.hostId ? host.invoke(op, args) : host.invokeOn(startId, op, args));
    // 日時を指定した投稿は予定として置く（時刻が来たら人の投稿として流れに載る。channels.schedulePost の threadId 無し）
    if (at) {
      if (compose) paintBoard();
      await send('channels.schedulePost', { channelId, text, at, clientId, ...(attachments?.length ? { attachments } : {}) });
      return;
    }
    const viewAtSend = host.currentView?.() ?? null;
    // ボードの ＋ から書いた: 行き先の状態のスレッドにし、行が届くまで置き場に回る印のカードを出す
    const fromBoard = compose && boardOn() ? sentFromBoard(clientId ?? `b-${Date.now().toString(36)}`, firstLineOf(text)) : null;
    // 脇を状態で絞っているなら、新しいスレッドにその状態を付ける（web/new-item-defaults.mjs）。チャットの状態を持つのは一時チャットのスレッドだけ
    // （チャンネル・DM のスレッドの状態は、その場所ごとの別の組）
    // （channels.post の status は状態の名前。ボードの列は id なので名前へ引く。状態なしの列は付けない）
    const { status } = fromBoard ? { status: destOf(fromBoard.group)?.name ?? '' } : !S.channel?.home ? {} : creationDefaults(host.side?.filter ?? {}, {}, 'thread');
    let made;
    // ボードの行はカードが「届くまで」を示す。それ以外は、止まっているクラウドを起こす待ちの間の「送信中」を入力欄の上に出す
    const hideSending = fromBoard ? () => {} : showSendingRow({ anchor: composer.el, text });
    const stopSending = () => {
      sendingRows.delete(stopSending);
      if (clientId && sendingByClient.get(clientId) === stopSending) sendingByClient.delete(clientId);
      hideSending();
    };
    sendingRows.add(stopSending);
    if (clientId) sendingByClient.set(clientId, stopSending);
    try {
      made = await send('channels.post', { channelId, text, ...(attachments?.length ? { attachments } : {}), ...(confirmedWake ? { confirmedWake } : {}), ...(clientId ? { clientId } : {}), ...(typeof status === 'string' && status ? { status } : {}) });
    } catch (err) {
      stopSending();
      if (fromBoard) settlePending(fromBoard, null);
      throw err;
    }
    stopSending();
    if (fromBoard) settlePending(fromBoard, made);
    // @ で選んだ bot がメンバーでなかったので足した（サーバーが投稿の前に足す）。足したことを知らせ、候補にも反映する
    if (made?.addedMembers?.length) {
      const names = made.addedMembers.map((id) => S.bots.get(id)?.name).filter(Boolean);
      if (names.length) notify(t('channels:feed.mention.added', { names: names.join('、') }));
      if (S.channel?.id === channelId) S.channel.members = [...new Set([...(S.channel.members ?? []), ...made.addedMembers])];
    }
    const unmoved = viewAtSend ? host.isCurrentView?.(viewAtSend) === true : S.id === channelId;
    if (!unmoved) return;   // 投稿は届いた知らせ（channels の更新）で、そのチャンネルを開いたときに載る
    if (made?.id && S.postsRead && !made.threadId) {
      if (startId !== S.hostId) others.add(startId, made);
      else if (!S.index.has(made.id)) addPost(made);
    }
    toBottom();
    // bot に届いた投稿（@ で呼んだ・bot との DM）は新しいスレッドの根になる。送ったときの場所にまだいるときだけ、返事が見えるようスレッドを開く。
    // ボードから続けて書いているときは開かない（カードを押せば開く）
    if (!fromBoard && made?.id && S.channel?.kind !== 'direct' && (made.to || (made.mentions ?? []).some((m) => m !== 'you'))) host.openThread?.(channelId, made.id, ...(startId !== S.hostId ? [{ hostId: startId }] : []));
  }

  async function react(p, emoji, on, had) {
    if (on && had) return;
    const prev = p.reactions;
    p.reactions = withReaction(prev, emoji, on);
    repaint(p.id);
    try {
      const got = await hostOf(p).invoke('channels.react', { channelId: p.channelId ?? S.id, postId: p.id, emoji, on });
      if (got?.reactions) { p.reactions = got.reactions; repaint(p.id); }
    } catch (err) {
      p.reactions = prev;
      repaint(p.id);
      composer.say(t('channels:feed.reactFailed', { error: err?.message ?? String(err) }));
    }
  }

  function openThread(p) {
    hostOf(p).openThread?.(p.channelId ?? S.id, p.threadId ?? p.id);
  }

  // ---------------------------------------------------------------- スレッドの目次・状態（web/channels/thread-menu.mjs）
  // 目次は本文を読まない（channels.threads の行だけ）。動いたら少し待って 1 回だけ読み直す
  let rowsSeq = 0;
  let rowsTimer = null;
  const statusIdOfRow = (id, row) => row?.statusId ?? threadOf(id)?.statusId ?? statusIdNamed(row?.statusName);
  /** 行の口の状態（名前）を、このチャンネルの状態の id にする */
  const statusIdNamed = (name) => (name === 'archive' ? ARCHIVE_STATUS : (name && statusSet().find((s) => s.name === name)?.id) || '');
  // 返信がない投稿の足元に出るのは状態の札だけ。目次の初回取得で同じ表示を描き直すと、
  // 本文の引用カードまで作り直され、画像の開閉やスクロール位置が戻ってしまう。
  const rowSig = (id, r) => {
    if (!S.summaries[id]?.count) return statusIdOfRow(id, r);
    return r ? [r.unread, r.statusId, r.title, r.autoTitle, r.cwd].join('\n') : '';
  };
  /**
   * 目次の行（channels.threads）の読みを、流れに読み込んだ根の返信の数・スレッドの状態へ当てる。
   * 要約の行（N 件の返信・作業中）は出来事（channelPost・channelThread）で動くので、取りこぼした・順が前後した分が残る。
   * 返信の数が 0 とそれ以外をまたいだら true（行ごと描き直す）
   */
  function adoptRow(id, r) {
    if (!S.index.has(id)) return false;
    const th = S.threads[id];
    // 動いていないスレッドの行は live を持たない。出来事の写しに前の live が残ると「作業中」が消えない（{ ...row, ...th } は欠けた欄を足さない）
    if (th && (th.state !== r.state || JSON.stringify(th.live ?? null) !== JSON.stringify(r.live ?? null))) {
      const next = { ...th, state: r.state };
      if (r.live) next.live = r.live; else { delete next.live; delete next.liveSince; }
      S.threads[id] = next;
    }
    if (!Number.isFinite(r.count)) return false;
    const s = S.summaries[id];
    const was = s?.count ?? 0;
    if (was === r.count) return false;
    if (r.count > 0) S.summaries[id] = { count: r.count, lastAt: Math.max(s?.lastAt ?? 0, r.lastAt ?? 0), authors: s?.authors ?? [], last: s?.last };
    else delete S.summaries[id];
    if (!was || !r.count) return true;
    repaint(id);
    return false;
  }
  let boardBusy = false;
  // ボードの状態ごとの本当の件数と、列ごとの続きの読み方。rows は読めた分だけを足していく（読み直しで巻き戻さない）
  let boardTotals = null;
  const boardPages = new Map();
  const boardPageSize = () => Math.min(50, Math.ceil((board.el.clientHeight || window.innerHeight) / 76) + 2);
  const boardStatusOf = (row) => {
    const id = row?.statusId ?? '';
    if (!id || id === ARCHIVE_STATUS) return id;
    return statusSet().some((s) => s.id === id) ? id : '';
  };
  const boardPageOf = (statusId) => {
    let page = boardPages.get(statusId);
    if (!page) {
      page = { loaded: false, busy: false, queued: false, nextOffset: null, farthest: 0, endTotal: null, request: 0, version: 0 };
      boardPages.set(statusId, page);
    }
    return page;
  };
  const boardLoadedCount = (statusId) => [...S.rows.values()].filter((r) => boardStatusOf(r) === statusId).length;
  function boardHasMore(statusId) {
    const total = boardTotals?.[statusId] ?? 0;
    if (!total) return false;
    const page = boardPages.get(statusId);
    if (!page?.loaded) return true;
    if (page.nextOffset !== null && boardLoadedCount(statusId) < total) return true;
    return page.endTotal !== null && total > page.endTotal;
  }
  function finishRows(prev) {
    pendingThreads = pendingThreads.filter((p) => !landed(p));
    // 目次は返信の数・状態・動いている bot の最新の読み。出来事を取りこぼした・順が前後した分は、ここで正す
    const crossed = new Set();
    for (const [id, r] of S.rows) {
      if (adoptRow(id, r)) crossed.add(id);
      if (rowSig(id, prev.get(id)) !== rowSig(id, r) && postEls.has(id)) repaint(id);
    }
    if (crossed.size) paintAll();
    workChanged();
    paintBoard();
  }
  /** ボードの 1 列を読む。refresh は件数と先頭の行を正すための読み直し（読めた後ろの行は残す） */
  async function loadBoardStatus(statusId, { refresh = false } = {}) {
    if (!boardOn()) return;
    const page = boardPageOf(statusId);
    if (page.busy) { if (refresh) page.queued = true; return; }
    if (!refresh && !boardHasMore(statusId)) return;
    const offset = refresh || !page.loaded ? 0 : (page.nextOffset ?? page.farthest);
    if (offset === null) return;
    page.busy = true;
    const mine = ++page.request;
    const seq = S.seq;
    try {
      const got = await host.invoke('channels.threads', { channelId: S.id, everyRoot: true, statusId, perChannel: boardPageSize(), offset });
      if (seq !== S.seq || mine !== page.request) return;
      if (statusId === '' && offset === 0) S.boardRowsRead = true;
      const totals = got?.statusTotals?.[S.id];
      if (totals) boardTotals = { ...(boardTotals ?? {}), ...totals };
      const rows = (got?.threads ?? []).filter((r) => r.channelId === S.id);
      const prev = new Map(S.rows);
      // 読み直しの頁に入るはずなのに返ってこなかった行は、ほかの所で状態が変わった・消えた行として外す。
      // 続きがあるときは、返ってきた一番古い行より後ろ（古い側）は読んだまま残す
      if (refresh) {
        const returned = new Set(rows.map((r) => r.threadId));
        const end = got?.nextOffset === null;
        const oldest = rows.length ? Math.min(...rows.map((r) => r.activeAt ?? r.lastAt ?? r.rootAt ?? 0)) : null;
        for (const [id, row] of S.rows) {
          if (returned.has(id) || boardStatusOf(row) !== statusId) continue;
          const at = row.activeAt ?? row.lastAt ?? row.rootAt ?? 0;
          if (end || (oldest !== null && at >= oldest)) S.rows.delete(id);
        }
      }
      for (const r of rows) S.rows.set(r.threadId, r);
      page.loaded = true;
      page.version += 1;
      page.farthest = Math.max(page.farthest, offset + rows.length);
      if (got?.nextOffset !== null && got?.nextOffset !== undefined) {
        page.nextOffset = Math.max(got.nextOffset, page.nextOffset ?? 0);
        page.endTotal = null;
      } else {
        page.nextOffset = null;
        page.endTotal = boardTotals?.[statusId] ?? page.endTotal;
      }
      finishRows(prev);
    } catch { /* 目次が読めなくてもボードは開ける。次に見えたときに取り直す */ }
    finally {
      if (mine === page.request) {
        page.busy = false;
        if (page.queued) {
          page.queued = false;
          void loadBoardStatus(statusId, { refresh: true });
        }
      }
    }
  }
  async function loadRows(_offset = 0, activeOnly = false) {
    clearTimeout(rowsTimer);
    rowsTimer = null;
    if (activeOnly && (!S.ready || boardOn() || root.hidden)) return;
    if (!S.channel) { S.rows = new Map(); return; }
    const seq = S.seq;
    if (boardOn()) {
      const loaded = [...boardPages.keys()].filter((id) => id !== '' && boardPages.get(id)?.loaded);
      await Promise.all([...new Set(['', ...loaded])].map((id) => loadBoardStatus(id, { refresh: true })));
      return;
    }
    let mine;
    try {
      const rootIds = S.posts.filter(p => {
        if (activeOnly && !S.threads[p.id]?.live) return false;
        const rect = postEls.get(p.id)?.getBoundingClientRect();
        return rect && rect.bottom >= -100 && rect.top <= window.innerHeight + 100;
      }).map(p => p.id).slice(0, 100);
      if (!rootIds.length) return;
      mine = ++rowsSeq;
      boardBusy = true;
      const got = await host.invoke('channels.threads', { channelId: S.id, everyRoot: true, rootIds });
      if (seq !== S.seq || mine !== rowsSeq) return;
      const prev = new Map(S.rows);
      for (const r of got?.threads ?? []) if (r.channelId === S.id) S.rows.set(r.threadId, r);
      finishRows(prev);
    } catch { /* 目次が読めなくても投稿は読める。札・未読の点を出さないだけ */ }
    finally { if (mine === rowsSeq) boardBusy = false; }
  }
  const reloadRows = () => { clearTimeout(rowsTimer); rowsTimer = setTimeout(() => void loadRows(), 400); };

  // ---------------------------------------------------------------- スレッドの実行の印（投稿の足元・ボード）
  // 脇のスレッドの行と同じ状態（web/sidebar-rows.mjs の threadMarkState）と同じ部品（web/side.mjs の threadMarkNodes）。
  // 走っている・待っているは表示中のホストの稼働状況と索引から読み、本文は読まない。
  // 同じ状態の間は同じ節を返す（描き直すたびに弧の動きを始め直さない）。投稿とボードは別の節を持つ（1 つの節は 1 か所にしか置けない）
  const markCache = { post: new Map(), board: new Map(), group: new Map() };
  const markSig = (m) => (m ? [m.kind, m.activityKind, m.waiting, m.answerWait, m.waitingCount, m.behind, m.stopped?.failed, m.stopped?.unread, m.unread].join('|') : '');
  function markStateOf(id) {
    const row = rowOf(id);
    const th = threadOf(id);
    if (!row && !th) return null;
    const at = S.rows.has(id) || S.threads[id] ? S.hostId : others.hostId(id) ?? S.hostId;
    // 動いていないスレッドの写しは live を持たない。出来事の写し（th）が新しいので、欠けた live は行の古い値で埋めない
    const live = th ? { live: th.live, liveSince: th.liveSince } : {};
    return threadMarkState({ ...row, ...th, ...live, unread: row?.unread ?? false }, host.activityForHost?.(at) ?? host.state ?? {}, { remote: Boolean(at) });
  }
  function cachedNodes(scope, id, state, make) {
    const sig = markSig(state);
    const hit = markCache[scope].get(id);
    if (hit?.sig === sig) return hit.nodes;
    const nodes = state?.kind ? make(state) : [];
    markCache[scope].set(id, { sig, nodes });
    return nodes;
  }
  /** 投稿の足元の印（未読の点は要約の頭に別に出す）。スレッドの無い投稿は null */
  function threadMarks(scope, id) {
    const state = markStateOf(id);
    if (!state) return null;
    return { state, nodes: cachedNodes(scope, id, state, (s) => threadMarkNodes(s, { unread: scope !== 'post' })) };
  }
  const clearMarks = () => { for (const m of Object.values(markCache)) m.clear(); lastBoardSig = null; };
  let lastBoardSig = null;
  // ほかのホストのカードも見る（印はそのホストの稼働状況から。題・状態・返信の数は行の口の印で）
  const boardSig = () => [...S.rows.keys(), ...others.rows().map((r) => r.id)].map((id) => `${id}:${markSig(markStateOf(id))}`).join('\n') + `\n${others.sig()}`;
  /** 始めるホストが替わった・止まった・戻った時だけ、入力欄を描き直す */
  function paintStart() {
    if (!S.channel || root.hidden) return;
    const sig = JSON.stringify(start());
    if (sig === startSig) return;
    startSig = sig;
    paintPlaceholder();
    composer.refresh();
  }
  composer.input.addEventListener('input', paintStart);
  /** 走っている・待っている会話の集合が動いた（web/session-list-sync.mjs の renderSessions）: 印の変わった投稿とボードだけ描き直す */
  let startSig = '';
  function workChanged() {
    others.sync();
    paintStart();
    if (!S.ready || root.hidden) return;
    for (const id of postEls.keys()) {
      const hit = markCache.post.get(id);
      if (hit && hit.sig !== markSig(markStateOf(id))) repaint(id);
    }
    if (boardOn() && boardSig() !== lastBoardSig) paintBoard();
  }

  const statusSet = () => S.channel?.threadStatuses ?? [];
  const statusIdOfRoot = (id) => statusIdOfRow(id, rowOf(id));
  function chipOf(id) {
    if (others.get(id)?.away) return null;   // 題・返信の数・日時だけ
    const sid = statusIdOfRoot(id);
    if (!sid || sid === ARCHIVE_STATUS) return null;
    const s = statusSet().find((x) => x.id === sid);
    return s ? { name: s.name, ...(s.icon ? { icon: s.icon } : {}) } : null;
  }
  /** 書けるか（読み取り専用・アーカイブ済みのチャンネル・古いホストは押せない） */
  const organizable = () => !S.channel?.archivedAt && Array.isArray(S.channel?.threadStatuses);
  /** 目次と描いた行を先に動かす（知らせ channelThread が後で正す） */
  function setLocalStatus(threadId, statusId) {
    if (others.hostId(threadId)) {
      others.setStatus(threadId, statusId, statusId === ARCHIVE_STATUS ? 'archive' : statusSet().find((s) => s.id === statusId)?.name ?? null);
      paintBoard();
      return;
    }
    const row = S.rows.get(threadId);
    const before = boardStatusOf(row ?? { statusId: S.threads[threadId]?.statusId ?? '' });
    if (boardTotals && before !== statusId) {
      boardTotals = { ...boardTotals,
        [before]: Math.max(0, (boardTotals[before] ?? 0) - 1),
        [statusId]: (boardTotals[statusId] ?? 0) + 1,
      };
    }
    if (row) {
      row.statusId = statusId;
      row.activeAt = Math.max(row.activeAt ?? 0, Date.now());
    }
    if (S.threads[threadId]) S.threads[threadId] = { ...S.threads[threadId], statusId };
    if (postEls.has(threadId)) repaint(threadId);
    paintBoard();
  }
  const writes = threadWrites({ invoke: (op, args, threadId = args.threadId) => hostOfThread(threadId).invoke(op, args), channelId: () => S.id, t, notify,
    statusOf: statusIdOfRoot, local: setLocalStatus,
    statuses: (channel) => { if (S.channel) S.channel.threadStatuses = channel.threadStatuses; } });
  /** 根の投稿のスレッドの項目（流れの ⋯）。状態の組を持たない人どうしの DM・返信・古いホストには置かない */
  function threadItemsOf(p) {
    if (p.threadId || !Array.isArray(S.channel?.threadStatuses)) return null;
    const id = p.id;
    const th = threadOf(id);
    // ほかのホストの行は状態を名前で持つので、id にしてから渡す（アーカイブ済みは［アーカイブから戻す］になる）
    const row = { ...(rowOf(id) ?? { threadId: id, title: th?.title ?? '', sessions: th?.sessions ?? {} }), statusId: statusIdOfRoot(id) };
    return threadMenuItems({ t, row, carry: carryItems(host, { ...row, hostId: others.hostId(id) ?? S.hostId, threadId: id }, S.channel),
      statuses: statusSet(), writable: organizable(), act: threadActs(writes, id, {
      notify, botName: (botId) => S.bots.get(botId)?.name ?? botId, renamed: reloadRows }) });
  }
  // ---------------------------------------------------------------- ボード（web/ui/channels/ChannelBoard.tsx）
  // 表示（投稿｜ボード）・並べ方（列｜縦）・畳んだ節は、この機械の localStorage に 1 つ（channel-view-prefs.mjs）。開くたびに読み直す
  const boardable = () => S.channel?.kind === 'channel' && Array.isArray(S.channel.threadStatuses);
  const boardOn = () => boardable() && viewPref.view === 'board';
  const layoutNow = () => layoutOf(viewPref, narrow());
  function paintView() {
    const on = boardOn();
    if (on) root.dataset.view = 'board';
    else delete root.dataset.view;
    if (!on) closeCompose({ refocus: false });
    placeComposer();
    if (boardable()) {
      viewSwitch.render({ view: viewPref.view, layout: layoutNow(), narrow: narrow(), onView: setView, onLayout: setLayout, onLayoutMenu: layoutMenu });
    }
    paintBoard();
  }
  /** ボードを描き直す。投稿を見ている間は描かない（目次が動くたびに組み直さない） */
  function paintBoard() {
    if (!boardOn()) return;
    lastBoardSig = boardSig();
    others.index();
    // ボードから送って行がまだ行き先の状態で届いていないスレッドは、行を隠して回る印のカードだけ出す
    const waiting = pendingThreads.filter((p) => !landed(p));
    const hide = new Set(waiting.map((p) => p.id).filter(Boolean));
    const ids = ['', ...statusSet().map((s) => s.id), ARCHIVE_STATUS];
    const paging = Object.fromEntries(ids.map((id) => [id, { hasMore: boardHasMore(id), page: boardPages.get(id)?.version ?? 0 }]));
    // ほかのホストのスレッドは、行の口が全部持っているので読み足さない
    const otherRows = others.rows();
    const away = otherRows.map((r) => ({ threadId: r.id, channelId: S.id, title: r.title, count: r.replyCount, unread: rowUnread(r),
      rootAt: r.createdAt, lastAt: r.activityAt, activeAt: r.activityAt, statusId: statusIdNamed(r.status) }));
    const totals = boardTotals && away.length ? { ...boardTotals } : boardTotals;
    if (totals !== boardTotals) for (const r of away) totals[r.statusId] = (totals[r.statusId] ?? 0) + 1;
    const rows = [...S.rows.values(), ...away];
    const groups = boardGroups({ rows: hide.size ? rows.filter((r) => !hide.has(r.threadId)) : rows,
      statuses: statusSet(), channelCwd: S.channel.cwd ?? null, markOf: (r) => markStateOf(r.threadId) ?? {}, totals, paging });
    for (const g of groups) {
      for (const c of g.cards) c.marks = cachedNodes('board', c.threadId, c.mark, threadMarkNodes);
      g.marks = cachedNodes('group', g.id, g.mark, groupMarkNodes);
    }
    board.render({
      groups,
      layout: layoutNow(), narrow: narrow(), selected: S.viewThread ?? null, fold: viewPref.fold, writable: organizable(),
      when: (at) => whenText(at),
      // アーカイブや古いスレッドは流れに本文が無い。カードを作った一覧の行からホストを取る。
      onOpen: (threadId) => hostOf(otherRows.find(row => row.id === threadId)).openThread(S.id, threadId),
      onCardMenu: cardMenu,
      onGroupMenu: groupMenu,
      onIcon: pickStatusIcon,
      onAdd: addStatusMenu,
      onNew: (group) => openCompose(group),
      onNeedMore: (group) => void loadBoardStatus(group.id),
      draft: compose ? { group: compose.group, text: firstLine(), seq: compose.seq } : null,
      pending: waiting,
      focusNew,
      onMove:(threadId, statusId) => void (others.offline(threadId) ? failedStatus(new Error(t('app.notConnected')))
        : statusId === ARCHIVE_STATUS ? writes.archive(threadId) : writes.move(threadId, statusId)),
      onFold: (name, folded) => {
        const names = ['', ...statusSet().map((s) => s.name)];
        const mine = new Set(viewPref.fold.filter((n) => names.includes(n)));
        if (folded) mine.add(name);
        else mine.delete(name);
        viewPref = writeChannelView({ fold: nextFold(viewPref.fold, names, [...mine]) });
        paintBoard();
      },
    }, `${hostOrOwnOrNull(S.hostId)}:${S.id}`);
  }
  function setView(view) {
    viewPref = writeChannelView({ view });
    paintView();
    if (view !== 'posts') { void loadRows(); return; }
    if (!S.postsRead) void readFeed().then(() => { if (!boardOn()) composer.focus(); });
    else { toBottom(); markRead(); composer.focus(); }
  }
  function setLayout(layout) {
    viewPref = writeChannelView({ layout });
    paintView();
  }
  /** メニューを押したボタンの下に出す（右寄せは ⋮） */
  function menuUnder(button, items, { alignRight = true, title } = {}) {
    const r = button.getBoundingClientRect();
    button.setAttribute('aria-expanded', 'true');
    host.showChannelMenu({ x: alignRight ? r.right : r.left, y: r.bottom + 4, alignRight }, items, title, button, () => button.setAttribute('aria-expanded', 'false'));
  }
  /** 狭い幅の頭の ⋮: 並べ方 */
  function layoutMenu(button) {
    const cur = layoutNow();
    menuUnder(button, [
      { label: t('channels:board.layout.cols'), icon: colsLayoutIcon, checked: cur === 'cols', onClick: () => setLayout('cols') },
      { label: t('channels:board.layout.list'), icon: rowsLayoutIcon, checked: cur === 'list', onClick: () => setLayout('list') },
    ], { title: t('channels:board.layout.label') });
  }
  /** カードの ⋮: 流れの根の投稿の ⋯ と同じスレッドの項目 */
  function cardMenu(threadId, button) {
    if (others.offline(threadId)) return menuUnder(button, awayItems(others.get(threadId)));
    const items = threadItemsOf({ id: threadId, threadId: null });
    if (!items) return;
    menuUnder(button, [...items.head, { sep: true }, ...items.tail]);
  }
  const failedStatus = (err) => notify(t('channels:feed.statusFailed', { error: err?.message ?? String(err) }));
  /** 状態の組を書き換え、返ったチャンネルの組で描き直す（知らせ channelsChanged が後で正す） */
  async function organizeStatus(args) {
    try {
      const got = await writes.organize(args);
      if (Array.isArray(got?.threadStatuses) && S.channel) { S.channel.threadStatuses = got.threadStatuses; repaintAll(); paintBoard(); }
      return got;
    } catch (err) { failedStatus(err); return null; }
  }
  /** 列（節）の ⋮: アイコン・名前・並べ替え・削除（12 秒の［元に戻す］） */
  function groupMenu(group, button) {
    const statuses = statusSet();
    const list = layoutNow() === 'list';
    const before = moveTarget(statuses, group.id, -1);
    const after = moveTarget(statuses, group.id, 1);
    const n = group.cards.length;
    menuUnder(button, [
      { label: t('session.menu.changeIcon'), hint: group.icon ?? '', onClick: () => pickStatusIcon(group, button) },
      { label: t('session.menu.renameStatus'), sub: () => [
        { input: { placeholder: t('session.menu.newName'), value: group.name, onCommit: (v) => {
          const name = String(v ?? '').trim();
          if (name && name !== group.name) void organizeStatus({ action: 'renameStatus', statusId: group.id, name });
        } } },
      ] },
      { label: list ? t('channels:board.moveUp') : t('channels:board.moveLeft'), disabled: before === undefined,
        onClick: () => void organizeStatus({ action: 'moveStatus', statusId: group.id, beforeId: before }) },
      { label: list ? t('channels:board.moveDown') : t('channels:board.moveRight'), disabled: after === undefined,
        onClick: () => void organizeStatus({ action: 'moveStatus', statusId: group.id, beforeId: after }) },
      { sep: true },
      { label: t('session.menu.deleteStatus'), danger: true, hint: n ? t('session.menu.deleteStatusHint', { count: n }) : t('session.menu.empty'),
        onClick: () => void deleteStatus(group) },
    ], { title: group.name });
  }
  /** アイコンの窓（⋮ の「アイコンを変える…」と列の頭のアイコン）。見出しはチャットの状態と同じ「「〈名前〉」のアイコン」。
   * 列の頭のアイコン（aria-haspopup=dialog）から開いたときは、開いている間それを押した形にする */
  function pickStatusIcon(group, anchor) {
    const opener = anchor.getAttribute('aria-haspopup') === 'dialog' ? anchor : null;
    opener?.setAttribute('aria-expanded', 'true');
    void openEmojiPicker({ anchor, title: t('sidebar.emoji.title', { status: group.name }), current: group.icon ?? '',
      onPick: (icon) => void organizeStatus({ action: 'setStatusIcon', statusId: group.id, icon }),
      onReset: () => void organizeStatus({ action: 'setStatusIcon', statusId: group.id, icon: '' }),
      onClose: () => opener?.setAttribute('aria-expanded', 'false') });
  }
  async function deleteStatus(group) {
    const got = await organizeStatus({ action: 'deleteStatus', statusId: group.id });
    const removed = got?.changed?.removed;
    if (!removed) return;
    for (const th of removed.threads ?? []) if (th.channelId === S.id) setLocalStatus(th.threadId, '');
    notify(t('channels:board.statusDeleted', { name: group.name }),
      { label: t('channels:feed.undo'), onClick: () => void organizeStatus({ action: 'restoreStatus', ...removed }).then(reloadRows) }, { ms: UNDO_MS });
  }
  /** ＋: 新しい状態を作る（名前の入力の段） */
  function addStatusMenu(button) {
    menuUnder(button, [
      { input: { placeholder: t('session.menu.statusName'), onCommit: (v) => {
        const name = String(v ?? '').trim();
        if (name) void organizeStatus({ action: 'createStatus', name });
      } } },
    ], { alignRight: false, title: t('channels:board.addStatus') });
  }
  window.matchMedia?.('(max-width: 700px)').addEventListener?.('change', () => { if (S.ready && !root.hidden) paintView(); });

  // ---- ボードから新しいスレッドを始める（頭の ＋）
  // 入力欄はいつもの部品（下書き・@・/・添付・送り方はそのまま）。行き先の列・節の先頭に置き場を開き、送るとその状態のスレッドになる。
  // 閉じても（× ・Esc）下書きは残る。別の ＋ を押すと、書きかけのまま行き先だけ移る
  const firstLineOf = (text) => String(text ?? '').split('\n').map((s) => s.trim()).find(Boolean) ?? '';
  const firstLine = () => firstLineOf(composer.draftText);
  const destOf = (id) => (id ? statusSet().find((s) => s.id === id) ?? null : null);
  /** 入力欄をボードの下（開いている間だけ見える）か、投稿の列の下へ置く */
  function placeComposer() {
    if (boardOn()) { if (composer.el.parentNode !== boardCompose.slot) boardCompose.slot.append(composer.el); }
    else if (composer.el.parentNode !== root) root.insertBefore(composer.el, board.el);
    signalComposerSurfacesChanged();
  }
  function paintDest() {
    const s = compose ? destOf(compose.group) : null;
    boardCompose.render({ open: !!compose, status: s ? { name: s.name, icon: s.icon } : null, menuOpen: destMenuOpen,
      onMenu: destMenu, onClose: () => closeCompose() });
  }
  function openCompose(group) {
    if (!organizable()) return;
    if (layoutNow() === 'list' && viewPref.fold.includes(group.name)) {
      viewPref = writeChannelView({ fold: viewPref.fold.filter((n) => n !== group.name) });
    }
    compose = { group: group.id, seq: compose?.seq ?? 0 };
    root.dataset.compose = 'open';
    paintDest();
    paintBoard();
    composer.focus();
    signalComposerSurfacesChanged();
  }
  /** 閉じる（下書きは残す）。押した ＋（いまの行き先の ＋）へフォーカスを戻す */
  function closeCompose({ refocus = true } = {}) {
    if (!compose) return;
    const group = compose.group;
    compose = null;
    delete root.dataset.compose;
    if (boardCompose.el.contains(document.activeElement)) document.activeElement.blur();
    paintDest();
    if (!refocus) paintBoard();
    else {
      focusNew = { group, seq: ++focusSeq };
      paintBoard();
      focusNew = null;
    }
    signalComposerSurfacesChanged();
  }
  /** 行き先の札: 状態の一覧（新しい状態を作る… を含む）。選ぶと行き先だけ移る */
  function destMenu(chip) {
    if (!compose) return;
    const to = (id) => { if (!compose) return; compose = { ...compose, group: id }; paintDest(); paintBoard(); composer.focus(); };
    const items = statusMenuItems({ t, statuses: statusSet(), current: compose.group, move: to,
      create: (name) => void organizeStatus({ action: 'createStatus', name }).then((got) => {
        const made = got?.threadStatuses?.findLast?.((s) => s.name === name);
        if (made) to(made.id);
      }) });
    const r = chip.getBoundingClientRect();
    destMenuOpen = true;
    paintDest();
    host.showChannelMenu({ x: r.left, y: r.bottom + 4, alignRight: false }, items, t('channels:board.destMenu'), chip,
      () => { destMenuOpen = false; paintDest(); });
  }
  paintDest();
  // Esc: 候補（@・/）が開いていれば候補を先に。メニューはメニューが先に受ける
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !compose || e.defaultPrevented || e.isComposing || composer.hasOpenSuggestions()) return;
    e.preventDefault();
    closeCompose();
  });
  // 送れずに戻したときは入力イベントが出ないので、送信先と置き場も戻す。
  function paintDraft() {
    paintStart();
    if (compose) paintBoard();
  }
  composer.el.addEventListener('input', () => { if (compose) paintBoard(); });
  /** 送った: 置き場はカードになる（行が届くまで回る印）。入力欄は空で開いたままにするが、空の置き場は出さない */
  function sentFromBoard(key, title) {
    if (!compose) return null;
    const item = { key, id: null, group: compose.group, title };
    pendingThreads = [...pendingThreads, item];
    compose = { ...compose, seq: compose.seq + 1 };
    paintBoard();
    return item;
  }
  /** 送ったスレッドの行が、行き先の状態で届いた（応答が来た後は、届いた行の状態をそのまま信じる）。届くまで行は隠し、回る印のカードを出す */
  function landed(p) {
    const row = p.id ? S.rows.get(p.id) : null;
    return !!row && (p.settled || (row.statusId ?? '') === p.group);
  }
  /** 根の投稿の知らせ（応答より先に来る）: 送った印（clientId）で行の id を覚える */
  function claimPending(post) {
    const item = post && !post.threadId && post.clientId ? pendingThreads.find((p) => !p.id && p.key === post.clientId) : null;
    if (item) item.id = post.id;
  }
  function settlePending(item, made) {
    if (made?.id) { item.id = made.id; item.settled = true; }
    if (!made?.id || landed(item)) pendingThreads = pendingThreads.filter((p) => p !== item);
    paintBoard();
    if (made?.id) void loadRows();
  }

  /** 状態の札を押した: 状態の一覧を札の下に出す */
  function openChipMenu(p, button) {
    if (!organizable() || p.away) return;
    const id = p.id;
    const items = statusMenuItems({ t, statuses: statusSet(), current: statusIdOfRoot(id), move: (sid) => void writes.move(id, sid), create: (name) => void writes.create(id, name) });
    const r = button.getBoundingClientRect();
    button.setAttribute('aria-expanded', 'true');
    host.showChannelMenu({ x: r.left, y: r.bottom + 4, alignRight: false }, items, undefined, button, () => button.setAttribute('aria-expanded', 'false'));
  }

  // ---------------------------------------------------------------- 編集（その場で本文を直す。承認済み 2026-12-11）
  // 帯は送り直しと同じ部品の［保存］だけ（tail.save）。bot は起こさず、次に届けるときに直したことを伝える。帯の 2 行目は、この投稿を読んだ bot の名前
  let told = { id: null, names: '' };
  let toldSeq = 0;
  function readTold(id) {
    const seq = ++toldSeq;
    const channelId = S.id;
    told = { id, names: '' };
    hostOf(postOf(id)).invoke('channels.deliveries', { channelId, postId: id }).then((got) => {
      if (seq !== toldSeq || S.id !== channelId) return;
      const names = [...new Set((got?.deliveries ?? []).map((d) => S.bots.get(d.botId)?.name).filter(Boolean))].join('、');
      told = { id, names };
      if (names && composer.edit.id === id && composer.edit.tail?.save) composer.edit.setTail(saveTail(names));
    }).catch(() => { /* 読めなければ 2 行目を出さない */ });
  }
  /** その場で直す投稿の見立て。直せない（消えた・組織のチャンネル・アーカイブ）なら null */
  function saveTarget(id) {
    const p = postOf(id);
    if (p?.away) return null;
    if (!postFixes({ post: p, channel: S.channel, ...viewSides(S.people, getSelfPerson().uid) }).edit) return null;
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
    const p = postOf(id);
    if (!saveTarget(id)) { composer.edit.targetLost(); return false; }
    const body = composer.attach.compose(text);
    const channelId = S.id;
    try {
      const saved = await hostOf(p).invoke('channels.edit', { channelId, postId: id, text: body.text, attachments: body.attachments });
      announce(t('chat.resend.saved'));
      // @ で選んだ bot がメンバーでなかったので足した（投稿と同じ知らせ）
      if (saved?.addedMembers?.length) {
        const names = saved.addedMembers.map((b) => S.bots.get(b)?.name).filter(Boolean);
        if (names.length) notify(t('channels:feed.mention.added', { names: names.join('、') }));
        if (S.channel?.id === channelId) S.channel.members = [...new Set([...(S.channel.members ?? []), ...saved.addedMembers])];
      }
      // 知らせ（channelPost）より先に応答が届いたときも、直した本文をすぐ出す
      if (saved?.id === id && postOf(id) === p) {
        const { wake: _wake, addedMembers: _added, ...post } = saved;
        Object.assign(p, post);
        repaint(id);
      }
      return true;
    } catch (err) { composer.say(t('chat.resend.saveFailed', { error: err?.message ?? String(err) }), true); return false; }
  }
  /** 直している投稿の名前の横に「編集中」の札（スレッドと同じ形）。付けた札と行は覚えておいて外す */
  let editMark = null;
  function editDecorate(id, on) {
    editMark?.tag.remove();
    editMark?.node.classList.remove('edit-src');
    editMark = null;
    const node = postEls.get(id);
    if (!on || !node) return;
    node.classList.add('edit-src');
    const tag = el('span', 'editing-tag');
    tag.append(penGlyph(true), t('chat.resend.tag'));
    node.querySelector('.post-head .post-name')?.after(tag);
    editMark = { node, tag };
  }

  // ---------------------------------------------------------------- 削除（6 秒の［元に戻す］。web/channels/post-removal.mjs）
  // 消した投稿は列に残して deletedAt を付け、描くときに末尾の消えた投稿を畳む。消える行は薄くしてから外し、
  // 残る行（後ろに投稿がある・返信がある）は「削除された投稿」に入れ替える。元に戻すと、畳んだ行も戻して 1 回光らせる
  const fading = new Set();
  async function dropRow(cur, mark) {
    const before = new Set(shownPosts().map((x) => x.id));
    mark();
    const after = new Set(shownPosts().map((x) => x.id));
    const gone = [...before].filter((id) => !after.has(id));
    if (gone.length) {
      for (const id of gone) fading.add(id);
      await Promise.all(gone.map((id) => hideRow(postEls.get(id))));
      for (const id of gone) fading.delete(id);
      paintAll();
    } else {
      await swapRow(postEls.get(cur.id), () => repaint(cur.id));
    }
    composer.syncEdit();
    composer.refresh();
  }
  function bringBack(cur) {
    const before = new Set(shownPosts().map((x) => x.id));
    const kept = postEls.get(cur.id);
    const wasFading = fading.has(cur.id);
    delete cur.deletedAt;
    paintAll();
    const node = postEls.get(cur.id);
    if (!node) return;
    for (const x of shownPosts()) if (!before.has(x.id) && x.id !== cur.id) void showRow(postEls.get(x.id));
    if (node === kept && !wasFading && !node.hidden) void swapRow(node, () => repaint(cur.id));
    else { repaint(cur.id); void showRow(node); }
    flashPost(node);
    composer.syncEdit();
    composer.refresh();
  }
  const unwatchRemovals = watchRemovals({
    hide(entry) {
      if (entry.channelId !== S.id || !S.ready) return;
      const cur = postOf(entry.post.id);
      if (!cur || cur.away || cur.deletedAt) return;
      void dropRow(cur, () => { cur.deletedAt = entry.at; });
    },
    restore(entry) {
      if (entry.channelId !== S.id || !S.ready) return;
      const cur = postOf(entry.post.id);
      // 消したのがこの画面の印（entry.at）のときだけ戻す（ほかの窓で本当に消えたものは戻さない）
      if (!cur || cur.deletedAt !== entry.at) return;
      bringBack(cur);
    },
  });

  const awayItems = (p) => [
    { label: t('session.menu.open'), onClick: () => openThread(p) },
    { label: t('session.menu.copyId'), onClick: async () => notify((await writeClipboard(p.id)) ? t('session.menu.idCopied') : t('session.menu.idCopyFailed')) },
  ];
  function openMenu(p, x, y, anchor, alignRight = false) {
    const node = postEls.get(p.id);
    function show(items, title, opts) {
      // 開いている間は押した投稿に色を残し、シートに隠れるなら上へ送る
      node?.classList.add('menu-open');
      host.showChannelMenu({ x, y, alignRight }, items, title, node?.querySelector('.post-tool.more') ?? anchor, () => node?.classList.remove('menu-open'), { ...opts, reveal: node });
    }
    // 止まっているホストのスレッドは、開くことと ID のコピーだけ。
    if (p.away) return show(awayItems(p), rowOf(p.id)?.title);
    const had = (emoji) => (p.reactions?.[emoji] ?? []).some((a) => a.kind === 'human');
    const fix = postFixes({ post: p, channel: S.channel, ...viewSides(S.people, getSelfPerson().uid) });
    const { items, title, opts } = postMenu({
      post: p, t, name: authorInfo(p.author, ctx).name, time: node?.querySelector('.post-when')?.textContent ?? '',
      copyButton: node?.querySelector('.post-tool.copy') ?? null, channelId: S.id, text: postText(node, alignRight ? 0 : y),
      ...(fix.edit ? { editPost: () => beginEdit(p) } : {}),
      ...(fix.remove ? { remove: () => removePost({ invoke: hostOf(p).invoke, channelId: S.id, post: p }) } : {}),
      reply: () => openThread(p),
      thread: threadItemsOf(p),
      pick: (emoji) => react(p, emoji, true, had(emoji)),
      react: () => {
        const at = node?.querySelector('.post-tool.add') ?? anchor;
        openEmojiPicker({ anchor: at, title: t('channels:feed.reactPicker'), onPick: (emoji) => react(p, emoji, true, had(emoji)) });
      },
    });
    show(items, title, opts);
  }

  // 右クリック・長押し（web/long-press.mjs が contextmenu を起こす）・Shift+F10・メニューキーで同じメニュー（Chats の発言と同じ口）
  setupPostMenu(log, (node, at) => {
    const p = postOf(node.dataset.postId);
    if (!p || p.deletedAt) return;
    const pt = menuPoint(node, at);
    openMenu(p, pt.x, pt.y, node, pt.alignRight);
  });
  jump.onclick = () => { if (S.nextAfter) return load(S.id); toBottom(); markRead(); };
  log.addEventListener('scroll', () => {
    host.completionPresenceChanged?.();
    if (S.nextAfter) showJump(true);
    else if (nearBottom()) { showJump(false); markRead(); }
    const down = log.scrollTop > lastTop;
    lastTop = log.scrollTop;
    if (!log.clientHeight || !S.ready) return;
    if (down && S.nextAfter && log.scrollHeight - log.clientHeight - log.scrollTop < 60) loadOlder(true);
    else if (!down && log.scrollTop < 60) loadOlder();
  });

  // ---------------------------------------------------------------- 出来事
  function onReply({ op, post: p, last }) {
    const s = (S.summaries[p.threadId] ??= { count: 0, lastAt: 0, authors: [] });
    // 最後の返事はサーバーが決めて添える（書きかけの更新と前の版のホストは添えない）。変わらない更新では行を描き直さない
    const changed = last !== undefined && JSON.stringify(last) !== JSON.stringify(s.last ?? null);
    if (changed) s.last = last;
    if (op === 'edit' && !changed) return;
    if (op === 'add') {
      if (s.count > 0 && p.at <= s.lastAt) return repaint(p.threadId);   // 読み込んだ写しがもう数えている（読み込み中に届いた分）
      s.count += 1;
      s.lastAt = Math.max(s.lastAt, p.at);
      if (s.authors.length < 5 && !s.authors.some((a) => authorSame(a, p.author))) s.authors.push(p.author);
    } else if (op === 'delete') {
      s.count = Math.max(0, s.count - 1);
      // 消えた根の最後の返信が消えたら、根の行も末尾なら畳む
      if (!s.count && S.index.get(p.threadId)?.deletedAt) { paintAll(); return; }
    }
    repaint(p.threadId);
  }

  /** 流れから投稿を外す（「削除された投稿」の行も残さない） */
  function dropPost(id) {
    const cur = S.index.get(id);
    if (!cur) return;
    S.posts.splice(S.posts.indexOf(cur), 1);
    S.index.delete(id);
    paintAll();
    composer.syncEdit();
  }

  function onPost(ev) {
    const { op, post: p } = ev;
    if (!p) return;
    if (!p.threadId && isArchived(p.id)) return;
    if (!p.threadId && S.nextAfter && !S.index.has(p.id)) {
      if (op === 'add') pendingIds.add(p.id);
      if (op === 'withdraw' || op === 'delete') pendingIds.delete(p.id);
      showJump(true);
      return;
    }
    if (!p.threadId && archivePostChanges) archivePostChanges.set(p.id, ev);
    // 取り下げた返信（スレッドの送り直し）は、要約の行の件数から外す（数え直しは次の読み込み）。
    // 流れに直接並ぶ投稿（bot が黙って終えたターンの「…」など）は列から外す
    if (op === 'withdraw') { if (p.threadId) onReply({ ...ev, op: 'delete' }); else dropPost(p.id); return; }
    if (p.threadId) return onReply(ev);
    if (op === 'add') {
      if (S.index.has(p.id)) { Object.assign(S.index.get(p.id), p); repaint(p.id); return; }
      const stick = nearBottom();
      addPost(p);
      if (stick || p.author?.kind === 'human') toBottom();
      else showJump(true);
      markRead();
      composer.refresh();
      return;
    }
    const cur = S.index.get(p.id);
    if (!cur) return;
    if (op === 'delete' && !shown(p, S.summaries)) { dropPost(p.id); composer.syncEdit(); return; }
    if (op === 'delete') {
      // ほかの窓・bot が消した: 末尾なら行を薄くして畳み、途中なら「削除された投稿」へ入れ替える（この窓で消した分は印が付いている）
      const mark = () => Object.assign(cur, p, { deletedAt: p.deletedAt ?? Date.now() });
      if (cur.deletedAt) { mark(); if (!fading.has(p.id)) repaint(p.id); } else void dropRow(cur, mark);
      return;
    }
    Object.assign(cur, p);
    repaint(p.id);
    composer.syncEdit();
    if (p.completedAt) markRead();
  }

  // Keep the loaded history boundary even if that boundary post is archived.
  async function refreshArchive() {
    const seq = S.seq;
    const revision = ++archiveRevision;
    const changes = archivePostChanges = new Map();
    try {
      const page = await host.invoke('channels.read', { channelId: S.id, channelFeed: true, limit: pageSize(log), feedThrough: S.feedThrough });
      if (seq !== S.seq || revision !== archiveRevision) return;
      const hidden = { has: (id) => isArchived(id) };
      const stick = nearBottom();
      const before = new Map([...postEls].map(([id, node]) => [id, node.getBoundingClientRect().top]));
      const logTop = log.getBoundingClientRect().top;
      const anchor = S.posts.find((p) => !hidden.has(p.id) && before.get(p.id) >= logTop);
      const scrollTop = log.scrollTop;
      const posts = [];
      for (const post of page.posts ?? []) {
        const ev = changes.get(post.id);
        if (hidden.has(post.id) || ev?.op === 'withdraw') continue;
        const p = ev?.post ?? post;
        if (shown(p, page.summaries)) posts.push(p);
      }
      maskPending(posts);
      const included = new Set(posts.map((p) => p.id));
      const concurrent = S.posts.filter((p) => !hidden.has(p.id) && !included.has(p.id));
      for (const p of posts) {
        if (S.index.has(p.id)) continue;
        if (page.summaries?.[p.id]) S.summaries[p.id] = page.summaries[p.id];
        else delete S.summaries[p.id];
        const thread = page.threads?.find((th) => th.threadId === p.id);
        if (thread) S.threads[p.id] = thread;
      }
      S.posts = [...posts.map((p) => S.index.get(p.id) ?? p), ...concurrent].sort((a, b) => a.at - b.at);
      S.index = new Map(S.posts.map((p) => [p.id, p]));
      if (!concurrent.length) S.nextBefore = page.nextBefore ?? null;
      paintAll();
      if (stick) toBottom();
      else if (anchor && postEls.has(anchor.id)) log.scrollTop += postEls.get(anchor.id).getBoundingClientRect().top - before.get(anchor.id);
      else log.scrollTop = scrollTop;
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      const options = { duration: 240, easing: 'cubic-bezier(.2,.7,.2,1)' };
      for (const [id, node] of postEls) {
        if (!before.has(id)) node.animate?.([{ opacity: 0 }, { opacity: 1 }], options);
        else {
          const dy = before.get(id) - node.getBoundingClientRect().top;
          if (dy) node.animate?.([{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }], options);
        }
      }
    } catch (err) {
      if (seq === S.seq && revision === archiveRevision) console.warn('Could not refresh archived channel posts', err);
    } finally {
      if (revision === archiveRevision) archivePostChanges = null;
    }
  }

  function hideFeed() {
    // 切り替え先に前の投稿を残さないよう、フェードの完了を待たずに隠す。
    root.hidden = true;
    clearHead();
    if (emptyNote) emptyNote.hidden = false;
  }

  function forgetChannel() {
    S.seq++;
    clearSendingRows();
    S.id = S.hostId = S.channel = S.viewThread = null;
    others.close();
    S.ready = false;
    S.boardRowsRead = false;
    S.queue = [];
    hideFeed();
    composer.setDraftKey(null);
  }

  function onChannelsChanged(ev) {
    if (ev.removed === S.id) return forgetChannel();
    if (ev.channel?.id !== S.id) return;
    if (!S.ready) { S.queue.push(ev); return; }
    const statusesBefore = JSON.stringify(S.channel?.threadStatuses ?? null);
    const peopleBefore = peopleKey(S.channel);
    if (ev.channel.kind === 'direct') return;
    S.channel = ev.channel;
    paintHead();
    // 人が足された・外れた: 名前と @ の候補を読み直す
    if (peopleKey(ev.channel) !== peopleBefore) void loadPeople(ev.channel);
    // 状態の名前・印が変わった・消えた: 札を描き直し、目次も読み直す（消した状態のスレッドは状態なしへ）
    if (JSON.stringify(ev.channel.threadStatuses ?? null) !== statusesBefore) { repaintAll(); reloadRows(); }
  }

  const events = {
    channelPost: (ev) => {
      if (!isHere(ev.channelId)) return;
      // 送信中の行は、その投稿（clientId）が届いた知らせで外す（応答より先に知らせが来ることがある）
      if (ev.op === 'add' && ev.post?.clientId) sendingByClient.get(ev.post.clientId)?.();
      if (!S.ready) { S.queue.push(ev); return; }
      if (ev.op === 'add' && pendingThreads.length) claimPending(ev.post);
      // 投稿を読んでいない（ボードで開いた）間は流れに足さない。目次だけ読み直し、投稿へ戻したときに読む
      if (!S.postsRead) { if (boardOn()) reloadRows(); return; }
      onPost(ev);
      if (!S.posts.length) paintAll();
      reloadRows();
    },
    channelReaction: (ev) => {
      if (!isHere(ev.channelId)) return;
      if (!S.ready) { S.queue.push(ev); return; }
      const p = S.index.get(ev.postId);
      if (p) { p.reactions = ev.reactions ?? {}; repaint(p.id); }
    },
    channelThread: (ev) => {
      if (!isHere(ev.channelId) || !ev.thread || ev.threadId == null) return;   // threadId が無いのは、前の版のホストの DM（流れに続ける会話）
      if (!S.ready) { S.queue.push(ev); return; }
      const wasArchived = isArchived(ev.threadId);
      S.threads[ev.threadId] = ev.thread;
      reloadRows();
      if (ev.thread.statusId === ARCHIVE_STATUS) archived.add(ev.threadId);
      else archived.delete(ev.threadId);
      // アーカイブへ移した・戻した: 流れから外す・流れへ戻す。
      // この窓でアーカイブすると S.threads の状態を先に書き換える（setLocalStatus）ので、移る前からアーカイブに見える。
      // アーカイブなのに流れに残っている根の投稿も外す
      const nowArchived = isArchived(ev.threadId);
      if (S.postsRead && (wasArchived !== nowArchived || (nowArchived && S.index.has(ev.threadId)))) void refreshArchive();
      repaint(ev.threadId);
    },
    channelRead(ev) {
      if (!isHere(ev.channelId)) return;
      if (!ev.threadId) {
        // 終了の知らせを取りこぼした場合に備え、画面内でまだ動いているスレッドの要約だけを確かめる。
        if (S.ready && !boardOn() && !boardBusy && !rowsTimer) rowsTimer = setTimeout(() => void loadRows(0, true), 400);
        return;
      }
      const row = S.rows.get(ev.threadId);
      if (!row?.unread || row.lastAt > ev.readAt) return;
      S.rows.set(ev.threadId, { ...row, unread: false });
      repaint(ev.threadId);
      if (boardOn()) paintBoard();
    },
    channelsChanged: (ev) => onChannelsChanged(ev),
    botsChanged: (ev) => {
      if (ev.removed) S.bots.delete(ev.removed);
      if (ev.bot) S.bots.set(ev.bot.id, shownBot(ev.bot, t));
      if (!S.id) return;
      paintHead();
      repaintAll();
      composer.refresh();
    },
  };

  /**
   * 流れの投稿へ送って、一瞬（1.2 秒）だけ強調する（通知の一覧から。動きを減らす設定では滑らせず、明滅もしない）。
   * 流れに無い投稿（返信・アーカイブしたスレッド・前の版の DM の投稿）なら、その投稿があるスレッド { threadId, hostId? } を返す（hostId はほかのホストの時だけ）
   */
  async function revealPost(postId, current) {
    const seq = S.seq;
    const here = () => current() && seq === S.seq && S.ready;
    const node = await findPost({ current: here, find: () => postEls.get(postId), loadAround: async () => {
      const page = await host.invoke('channels.read', { channelId: S.id, around: postId,
        limit: pageSize(log, false, true), channelFeed: true }).catch(() => null);
      if (!here() || !page) return;
      archiveRevision++;
      takeFeed(page);
      paintAll();
    } });
    if (!here()) return null;
    if (node) { flashPost(node); return null; }
    const page = await host.invoke('channels.read', { channelId: S.id, threadId: postId, limit: 1 }).catch(() => null);
    if (page?.posts?.[0]) return { threadId: page.posts[0].id };
    const found = await others.locate(postId);
    if (!here() || !found) return null;
    if (found.threadId) return found;
    await others.readTo(found.at);
    while (here() && S.nextBefore && S.posts[0]?.at > found.at) { const was = S.nextBefore; await loadOlder(); if (S.nextBefore === was) break; }
    if (here() && postEls.has(postId)) flashPost(postEls.get(postId));
    return null;
  }

  return {
    revealPost,
    unwatchRemovals,
    foregroundChanged() { if (active()) markRead(); },
    completionScope() {
      return S.ready && !S.nextAfter && S.postsRead && !boardOn() && S.id && active() && nearBottom() ? { channelId: S.id, shownAt: shownReadPosition(S.posts) } : null;
    },
    show(view) {
      if (view?.kind !== 'channel' || !view.id) { this.hide(); return; }
      const hostId = host.channelHost ? host.channelHost(view.id, view.hostId) : isOtherHost(view.hostId) ? view.hostId : null;
      const same = S.id === view.id && S.hostId === hostId && S.ready;
      S.id = view.id;
      S.hostId = hostId;
      S.viewThread = view.threadId ?? null;
      if (!S.viewThread) calls?.placeStrip(top);
      viewPref = readChannelView();   // ほかの窓で替えた表示は、次にチャンネルを開いたときに当てる
      const key = feedInputKey(view.id, S.hostId, same ? chosenHost : null);
      composer.setDraftKey(key);   // 書きかけはチャンネルごと（別のチャンネルへ移っても残り、戻ると出る）
      root.hidden = false;
      if (emptyNote) emptyNote.hidden = true;
      if (!same) {
        clearSendingRows();   // 前のチャンネルへ送信中だった行は、入力欄が同じなのでこの画面に残ってしまう
        closeCompose({ refocus: false });
        infoOn.clear();
        chosenHost = draftStore().get(key)?.chosenHost ?? null;
        pendingThreads = [];
        S.channel = null; S.posts = []; S.index = new Map(); S.threads = {}; S.summaries = {}; S.rows = new Map(); S.readSent = 0; S.boardRowsRead = false; otherRead.clear(); clearMarks(); paintHead();
      }
      else paintHead();   // 別の面（bot のページなど）へ移ると hide() が見出しを戻すので、同じチャンネルへ戻ったときも描き直す
      // ほかの窓でボードから投稿へ替えていたら、読んでいない投稿をここで読む
      const done = same && !(view.postId && !S.index.has(view.postId)) ? Promise.resolve().then(() => { if (!boardOn() && !S.postsRead && !(view.threadId && narrow())) return readFeed(); if (boardOn() && !S.boardRowsRead && !(view.threadId && narrow())) void loadRows(); if (!view.postId && !S.nextAfter) toBottom(); markRead(); }) : load(view.id, view.postId);
      return done.then(() => {
        if (S.id === view.id && !root.hidden && !view.threadId && !boardOn()) composer.focus();
      });
    },
    forgetChannel,
    /** 本文の空の表示の文（開けなかった理由を残すのは web/channels/index.mjs）。引数なしで元の文へ戻す */
    noteEmpty(key = 'channels:feed.empty') {
      if (!emptyNote) return;
      emptyNote.dataset.i18n = key;   // 言語を替えても同じ文のまま訳し直す
      emptyNote.textContent = t(key);
    },
    hide() {
      hideFeed();
      calls?.placeStrip();
    },
    onEvent(ev) {
      const from = isOtherHost(ev?.hostId) ? ev.hostId : null;
      if ((ev?.type === 'channelsChanged' || ev?.type === 'botsChanged') && infoOn.delete(from)) composer.refresh();
      if (from === S.hostId) events[ev?.type]?.(ev);
      else if (ev?.channelId && isHere(ev.channelId)) others.touched(from);
    },
    sideTabChanged(tab) { if (tab === 'channels' && S.ready) markRead(); },
    /** 走っている・待っている会話の集合が動いた: 投稿の足元とボードの印を描き直す（変わったものだけ） */
    workChanged,
    /** ホストの一覧が変わった: 始めるホストのチップと、送れるかを描き直す */
    hostsChanged() { retryLoad?.hostsChanged?.(); startSig = ''; paintStart(); },
    reconnected() { if (boardOn()) void loadRows(); },
    hostOffline() { retryLoad?.paint?.(); startSig = ''; paintStart(); },
    hostReady() { retryLoad?.ready(); },
    /** 予定（schedule.json）が動いた: 入力欄の上の「送信予定」（流れへの投稿の予定）を描き直す */
    schedulesChanged() { composer.paintSchedules(); },
    /** 接続先の登録が変わった（ログインが済んだ・切れた）: 切れているかの印と、待っている行の送り直し */
    connChanged() { void loginExpired.connChanged(S.posts); },
  };
}
