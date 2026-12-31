// 通知の一覧（core/notifications.mjs）へ、出来事から行を書く側。サーバーが出来事の起きる場所（ターンの完了・承認の成立と決着・チャンネルの出来事）で呼ぶ。
// 行に載せる「どこで・誰が」は、その時点の会話・チャンネル・スレッドの名前を控える（あとで名前が変わっても行は変わらない）。
// どの呼び出しも投げない（通知の一覧の失敗で、ターン・承認・投稿を止めない）。
//
//   createNotificationSources({ inbox, store, viewing, titleOf, channels, bots, hiddenKinds, mentionQuiet, log }) → Sources
//     viewing(sessionId): いま見ている会話か（core/notify/presence.mjs）
//     titleOf(sessionId): 会話の名前（空なら '')
//     mentionQuiet(channelId, threadId): Promise<boolean>  そのスレッドの @あなた を載せないか（チャンネルの notify: false・ルーティンの notify: off。core/routines/notice.mjs）
//     channels・bots: それぞれを返す関数（() => { get({ channelId }), getPost({ channelId, postId }) } | null・() => { get({ botId }) } | null。作る前に出来ていない物を、使うときに引く）
//   Sources:
//     completion({ sessionId, outcome, completedAt, uuid? })   … ターンの完了・失敗（completionKind の規則で、載せないものは載せない）
//     permissionOpened({ id, relayId?, sessionId, kind, via?, chrome?, recipientUid? }) … あなた待ちの成立。via は承認のカードが出ている会話（委譲の子の承認は依頼元）。chrome は Chrome の操作待ち。
//                                                                recipientUid は承認を呼んだ人（メンバー。無ければオーナー）
//     permissionSettled({ id, answer, kind, answeredBy? })     … 決着。answeredBy は答えた人の uid
//     commandStuck({ sessionId, id })・commandSettled({ sessionId, id }) … 会話が読めないまま戻らないコマンド。あなた待ちとして載せ、終わったら決着させる
//     observe(event)                                           … channelPost（人以外・ほかの人の @あなた。ほかの人へは people[].notify の 3 段で 1 人 1 行）・channelRead・channelsChanged（アーカイブ）
//     personRead({ uid, channelId, threadId?, readAt })        … オーナー以外の人の既読。その人宛ての行だけ既読にする（第 2 段 A4）
//     callMissed(notice)                                       … 時間切れになった呼び出しを受け手の通知一覧に残す
//     callStarted({ channelId, uid, at })                       … チャンネルの通話が始まった（C6）。始めた人を除くチャンネルの people に 1 人 1 行（kind 'call'）。
//                                                                people[].notify の 3 段のうち off は載せない（通話は @here と同じく、mentions でも知らせる）。
//                                                                行は投稿一覧（threadId 無し）を指し、投稿一覧の既読（core/read-marks.mjs）で既読になる
//   ownerUid(): ホストのオーナーの uid（Plus でなければ null）。人ごとの行の受け手からオーナーを外す
//     todoWaits(waits)                                         … ToDo の人の返事待ち（core/todos.mjs の humanWaits の形）に、あなた待ちの行をそろえる。
//                                                                起動時と ToDo の変更のたびに呼ぶ。呼び出しは順に 1 つずつ流す
//     adoptTodoWaits(adopt)                                    … 前の版が起動時に古い返事待ちへ載せた行を消す（最初の todoWaits の前に 1 回。同期）
//     humanSaid({ place, text, answeredIn, byUid })            … 人が会話へ送った（サーバーの sendMessage）・投稿した（observe の人の投稿）。同じ場所と、
//                                                                発言のリンクが指す（askedIn）文字の質問を 'answered' で決着させ、ToDo の返事待ちを外す。
//                                                                決着させるのは、発言した人（byUid。オーナーは null）が受け手の行だけ
//     dismiss(id)                                              … 「答えずに外す」（文字の質問だけ。'dismissed'）
//     releaseTodos(refs, outcome)                              … 後の項目（after にその項目を持つもの）が始まった。'cancelled' で決着させ、返事待ちを外す
//   文字の質問（ask 'todo'）の決まり: 会話が走っている間（isBusy(sessionId)）は載せない（AI が止まった時点で出す）。
//   askedIn は止まったターンの最後の AI の発言（lastUuid(sessionId)）か、bot の会話はその流れの最後の投稿。
//   clearTodoWaits(refs, by) は ToDo の項目の humanWaiting を false にする（サーバーが core/todos.mjs の update で書く。双方向の連動）
//     sessionRemoved(sessionId)
import { completionKind, notificationRecipient, permissionOutcome, waitPlaceId } from './notifications.mjs';
import { channelPeople, humanUid, personNotify } from './channels/types.mjs';
import { personMention } from './channels/mentions.mjs';
import { Missed } from './call/contract.mjs';
import { TODO_WAIT_PREFIX } from './db.mjs';
import { channelNoticeId } from '../web/view-address.mjs';
import { readMessageLink } from '../web/message-link.mjs';
import { todoTitle } from '../web/todo-title.mjs';

const firstLine = (s) => String(s ?? '').split('\n').map((l) => l.trim()).find(Boolean) ?? '';
/** ToDo の返事待ちの行の鍵から、載せた時刻を除いた頭（`todo:<持ち主の種類>:<持ち主の id>:<項目の id>`。項目の id に ':' は入らない） */
const todoBaseOf = (key) => key.slice(0, key.lastIndexOf(':'));

export function createNotificationSources({ inbox, store, viewing = () => false, titleOf = async () => '', channels: getChannels = () => null, bots: getBots = () => null, hiddenKinds = new Set(), mentionQuiet = async () => false, ownerUid = () => null, log = () => {},
  isBusy = () => false, lastUuid = () => null, clearTodoWaits = async () => {}, accountName = async () => '', onLoginExpired = () => {} }) {
  // 人が答えた・外した項目の頭 → そのときの返事待ちの時刻（syncTodoWaits が載せ直さない間）。waitingAtOf は最後の集め直しで見た時刻
  const answered = new Map();
  const waitingAtOf = new Map();
  // permissionOpened が sessionPlace を待つ間に permissionSettled が届いたら、行を足した直後に決着させる
  const openingPermissions = new Map();
  const guard = (what, fn) => async (...args) => {
    try { return await fn(...args); } catch (e) { log(`notification inbox: ${what} failed: ${String(e?.message ?? e)}`); return null; }
  };

  // ---------------------------------------------------------------- 接続先のログイン切れ（1 接続先に 1 行）
  // dedupeKey: `login:<backend>:<account>:<最初に切れた時刻>`。ログインし直すまで同じ行に足す（止まった返事の数・切り替えた先）。
  // ログインし直したら既読にして reloggedIn を立てる。次に切れたら新しい行（新しい時刻の鍵）を作る
  const loginPrefix = (le) => `login:${le.backend}:${le.account ?? ''}:`;
  const loginPosts = new Set();       // 数えた投稿（同じ投稿の編集で二重に数えない）
  const loginOsSent = new Set();      // OS の通知を出した行の dedupeKey（ログインし直すまで出し直さない）
  const loginOsTimers = new Map();    // 行の dedupeKey → まとめるためのタイマー（続けて止まった分を 1 回にまとめる）
  const LOGIN_OS_DELAY_MS = 600;
  const loginActiveRow = (le) => inbox.rowsByKeyPrefix(loginPrefix(le)).find((r) => !r.data?.login?.reloggedIn) ?? null;
  const loginRowData = (row, login) => ({ ...(row?.data ?? {}), title: login.name || row?.data?.title || '', settings: `conn:${login.backend}:${login.account ?? ''}`, login });
  function scheduleLoginNotice(dedupeKey, login) {
    if (!(login.stopped > 0) || loginOsSent.has(dedupeKey)) return;
    clearTimeout(loginOsTimers.get(dedupeKey));
    const timer = setTimeout(() => {
      loginOsTimers.delete(dedupeKey);
      if (loginOsSent.has(dedupeKey)) return;
      const cur = inbox.rowByKey(dedupeKey)?.data?.login;
      if (!cur || cur.reloggedIn || !(cur.stopped > 0)) return;
      loginOsSent.add(dedupeKey);
      try { onLoginExpired({ ...cur }); } catch { /* 知らせの失敗で受信箱を止めない */ }
    }, LOGIN_OS_DELAY_MS);
    timer.unref?.();
    loginOsTimers.set(dedupeKey, timer);
  }
  async function writeLogin(le, at, patch) {
    const row = loginActiveRow(le);
    const prev = row?.data?.login ?? {};
    const when = Number.isFinite(at) ? at : Date.now();
    const login = { backend: le.backend, account: le.account ?? '', name: le.name || prev.name || '', at: row?.at ?? when, ...prev, ...patch(prev), ...(le.verification ? { verification: true } : {}) };
    if (row) {
      inbox.updateData(row.dedupeKey, loginRowData(row, login));
      scheduleLoginNotice(row.dedupeKey, login);
      return row;
    }
    const key = `${loginPrefix(le)}${when}`;
    const added = inbox.add({ kind: 'failed', dedupeKey: key, at: when, data: loginRowData(null, login) });
    if (added) scheduleLoginNotice(key, login);
    return added;
  }
  /** 投稿の知らせ（Post.notice）から、接続先のログイン切れの行を書く。止まった返事は件数を足し、切り替えた回は切り替えた先を控える */
  async function noteLoginPost(post) {
    const notice = post?.notice;
    if (!notice || !notice.loginExpired?.backend) return;
    const at = Number.isFinite(post.at) ? post.at : Date.now();
    if (notice.kind === 'loginExpired') {
      const key = `stop:${post.id}`;
      if (loginPosts.has(key)) return;
      loginPosts.add(key);
      await writeLogin(notice.loginExpired, at, (prev) => ({ stopped: (prev.stopped ?? 0) + 1 }));
    } else if ((notice.kind === 'limitSwitched' || notice.kind === 'limitStopped') && notice.reason === 'login_expired') {
      const key = `switch:${post.id}`;
      if (loginPosts.has(key)) return;
      loginPosts.add(key);
      const to = notice.to ?? {};
      const toName = to.backend ? await accountName(to.backend, to.account ?? '').catch(() => '') : '';
      await writeLogin(notice.loginExpired, at, (prev) => ({ ...(prev.stopped ? { stopped: prev.stopped } : {}), ...(toName ? { switchedTo: toName } : {}) }));
    }
  }

  const botActor = async (botId) => {
    const bot = botId ? await getBots()?.get({ botId }).catch(() => null) : null;
    return bot ? { kind: 'bot', name: bot.name ?? '', ...(bot.icon ? { icon: bot.icon } : {}) } : null;
  };
  /** チャンネル・スレッドの名前（スレッドの題は根の投稿の最初の行）と、待ちの場所の種類（kind。DM・スレッド・投稿一覧） */
  const placeDetail = async (channelId, threadId) => {
    if (!channelId) return { named: {}, kind: 'chat' };
    const channels = getChannels();
    const channel = await channels?.get({ channelId }).catch(() => null);
    const root = threadId ? await channels?.getPost({ channelId, postId: threadId }).catch(() => null) : null;
    // 一時チャット（home: true）は名前でなく印を持たせる（画面が「一時チャット › 題」と書く）
    const named = channel?.kind === 'channel' && channel.name ? (channel.home ? { home: true } : { channelName: channel.name }) : {};
    return { named: { ...named, ...(root ? { threadTitle: firstLine(root.text) } : {}) }, kind: channel?.kind === 'dm' ? 'dm' : threadId ? 'thread' : 'channel' };
  };
  const placeOf = async (channelId, threadId) => (await placeDetail(channelId, threadId)).named;

  /** 失敗した返事の投稿（そのスレッド・DM の流れの中で、この会話の最後のターンの投稿）。通知を押したとき、その位置まで送って強調するため。引けなければ null */
  const failedPostOf = async (channelId, threadId, sessionId) => {
    const page = await getChannels()?.read({ channelId, ...(threadId ? { threadId } : {}), limit: 100 }).catch(() => null);
    const mine = (page?.posts ?? []).filter((p) => p.turn?.sessionId === sessionId && !p.deletedAt);
    return mine.at(-1)?.id ?? null;
  };

  /** 会話の通知の「どこで・誰が」。bot の会話はチャンネル・スレッドへ飛ぶ（会話そのものはサイドバーに出ない） */
  async function sessionPlace(sessionId) {
    const meta = await store.get(sessionId).catch(() => null);
    const sb = meta?.bot ?? null;
    const actor = sb?.botId ? await botActor(sb.botId) : null;
    const channelId = sb?.channelId ?? null;
    const threadId = sb?.threadId ?? null;
    const detail = await placeDetail(channelId, threadId);
    return { sb, meta, actor, channelId, threadId, title: await titleOf(sessionId), ...detail.named, placeKind: detail.kind };
  }
  /** あなた待ちの行に載せる場所（data に足す分） */
  const waitPlaceData = (place) => ({ threadId: place.threadId, actor: place.actor, title: place.title, channelName: place.channelName, home: place.home, threadTitle: place.threadTitle, placeKind: place.placeKind });

  /**
   * 文字の質問をした発言（askedIn。readMessageLink の key の形）。会話はそのターンの最後の AI の発言（lastUuid）、
   * スレッド・DM では会話が替わっても同じ bot の最後の投稿。引けなければ null（場所だけで答えを待つ）
   */
  const askedInOf = async (sessionId, place) => {
    if (place.channelId) {
      const botId = place.sb?.botId ?? (await store.get(sessionId).catch(() => null))?.bot?.botId;
      if (!botId) return null;
      const { channelId, threadId } = place;
      const page = await getChannels()?.read({ channelId, ...(threadId ? { threadId } : {}), limit: 100 }).catch(() => null);
      const postId = page?.posts?.findLast((p) => !p.deletedAt && (p.author?.botId === botId || p.turn?.botId === botId))?.id;
      return postId ? `c/${place.channelId}/${place.threadId ?? ''}/${postId}` : null;
    }
    const uuid = lastUuid(sessionId);
    return uuid ? `s/${sessionId}/${uuid}` : null;
  };

  /**
   * ToDo の返事待ちの行をそろえる。1 項目に 1 行（dedupeKey は `todo:<持ち主の種類>:<持ち主の id>:<項目の id>:<載せた時刻>`。
   * 時刻を除いた頭で項目を突き合わせる。項目の id に ':' は入らない）。
   * 返事待ちが外れた・終わった・消えた項目の行は 'answered' で決着させ、題が変われば行の題を直す。
   * 載せる会話は sessionIds の最初（thread はどの会話を開いても同じ一覧）。会話の無い項目（list・足した会話の無い bot）と、隠れた bot の会話は載せない
   */
  async function syncTodoWaits(waits) {
    const open = new Map(inbox.openWaits(TODO_WAIT_PREFIX).map((row) => [todoBaseOf(row.dedupeKey), row]));
    const want = new Map();
    for (const w of Array.isArray(waits) ? waits : []) {
      const sessionId = w?.sessionIds?.[0];
      if (!sessionId || !w.scope?.kind || !w.scope?.id || !w.id) continue;
      want.set(`${TODO_WAIT_PREFIX}${w.scope.kind}:${w.scope.id}:${w.id}`, { ...w, sessionId });
    }
    // 人が答えた・外した項目は、ToDo の返事待ちが外れる（または付け直されて時刻が変わる）までは載せ直さない
    for (const [base, at] of answered) if (!want.has(base) || (want.get(base).waitingAt ?? null) !== at) answered.delete(base);
    for (const [base, row] of open) if (!want.has(base)) inbox.settle(row.dedupeKey, 'answered');
    for (const [base, w] of want) {
      waitingAtOf.set(base, w.waitingAt ?? null);
      if (answered.has(base)) continue;
      const title = todoTitle(w);
      const row = open.get(base);
      // 文字の質問は AI が止まった時点で出す（走っている間に立てた返事待ちは、ターンが終わってから載せる）
      const busy = (w.sessionIds ?? []).some((id) => isBusy(id));
      if (row) {
        const askedIn = row.data.askedIn || busy ? row.data.askedIn : await askedInOf(row.sessionId, { channelId: row.channelId, threadId: row.data.threadId ?? null });
        inbox.updateData(row.dedupeKey, { ...row.data, todoTitle: title, ...(askedIn ? { askedIn } : {}) });
        continue;
      }
      if (busy) continue;
      const place = await sessionPlace(w.sessionId);
      if (place.sb && hiddenKinds.has(place.sb.kind)) continue;
      const askedIn = await askedInOf(w.sessionId, place);
      inbox.add({
        kind: 'wait', dedupeKey: `${base}:${waitStamp()}`, sessionId: w.sessionId, channelId: place.channelId, viewing: viewing(w.sessionId),
        data: { ask: 'todo', todo: w.id, todoScope: { kind: w.scope.kind, id: w.scope.id }, todoTitle: title, ...waitPlaceData(place), ...(askedIn ? { askedIn } : {}) },
      });
    }
  }

  /**
   * 文字の質問の行を決着させ、ToDo の返事待ちを外す（clearTodoWaits）。rows は openWaits の行。
   * 決着の後、ToDo の返事待ちが外れるまでの集め直しで載せ直さないよう、項目を answered に控える
   */
  async function releaseRows(rows, outcome, { answeredIn = null, by = null } = {}) {
    const refs = [];
    for (const row of rows) {
      const base = todoBaseOf(row.dedupeKey);
      answered.set(base, waitingAtOf.get(base) ?? null);
      inbox.settle(row.dedupeKey, outcome, { answeredIn });
      if (row.data?.todoScope && row.data?.todo) refs.push({ scope: row.data.todoScope, id: row.data.todo });
    }
    if (refs.length) await clearTodoWaits(refs, by);
    return rows.length;
  }

  /**
   * 人が発言した（会話へ送った・チャンネルに投稿した）。同じ場所の文字の質問と、発言の中のリンクが指す質問（askedIn）を 'answered' で決着させる。
   * place: waitPlaceId の形（'s/<会話>' か 'c/<チャンネル>/<スレッド>'）。answeredIn: 送った発言の鍵。承認・カードの質問は消さない（カードで答えたときだけ）
   * byUid: 発言した人の uid（オーナーは null。オーナーの uid も null と同じ）。受け手（data.recipientUid。無ければオーナー）が一致する行だけを決着させる
   * （組織のチャンネルでメンバーが投稿しても、オーナー宛ての質問は答えたことにしない。逆も同じ）
   */
  async function humanSaid({ place, waitId, text = '', answeredIn = null, byUid = null }) {
    const owner = ownerUid();
    const by = typeof byUid === 'string' && byUid && byUid !== owner ? byUid : null;
    // 「OK と返す」は同じ発言を指す質問も区別する。古い ID やリンク未確定でも通常送信の一括処理には戻さない。
    if (waitId !== undefined) {
      const target = inbox.openWaits(TODO_WAIT_PREFIX).find(row => row.id === waitId && notificationRecipient(row.data) === by
        && waitPlaceId({ sessionId: row.sessionId, channelId: row.channelId, threadId: row.data?.threadId ?? null }) === place);
      return target ? releaseRows([target], 'answered', { answeredIn, by: { kind: 'user' } }) : 0;
    }
    const linked = new Set();
    for (const href of String(text ?? '').match(/https?:\/\/[^\s<>()"'`]+/g) ?? []) {
      const ref = readMessageLink(href.replace(/[.,;:!?、。）」』]+$/u, ''));
      if (ref?.card) linked.add(ref.key.replace(/^[^|/]*\|/, ''));
    }
    const rows = inbox.openWaits(TODO_WAIT_PREFIX).filter((row) => notificationRecipient(row.data) === by && (
      (place && waitPlaceId({ sessionId: row.sessionId, channelId: row.channelId, threadId: row.data?.threadId ?? null }) === place)
      || (row.data?.askedIn && linked.has(row.data.askedIn))));
    return rows.length ? releaseRows(rows, 'answered', { answeredIn, by: { kind: 'user' } }) : 0;
  }
  /**
   * 前の版（0.49.1-alpha.7・8）が起動時に、いつのものか分からない古い返事待ちへ未読で載せた行を消す。起動して最初の集め直しの前に 1 回。何度呼んでも同じ。
   * adopt({ scope, id, at }) は core/todos.mjs の adoptWait（false なら古い項目へ載せた行。true なら残し、集め直しが今の決まりでそろえる）。消した件数を返す
   */
  function adoptTodoWaits(adopt) {
    const stale = inbox.openWaits(TODO_WAIT_PREFIX)
      .filter((row) => !adopt({ scope: row.data?.todoScope ?? null, id: row.data?.todo ?? null, at: row.at }))
      .map((row) => row.dedupeKey);
    return stale.length ? inbox.removeKeys(stale) : 0;
  }
  /**
   * オーナーへの @ を載せる投稿か。人以外（bot・エージェント）の投稿と、チャンネルの people に居るオーナー以外の人の投稿（第 2 段 A4）。
   * uid の無い人の投稿とオーナーの uid の投稿はオーナーのもの（今までどおり載せない）
   */
  const fromOtherThanOwner = (post, channel) => {
    if (post.author?.kind !== 'human') return true;
    const by = humanUid(post.author);
    return Boolean(by && by !== ownerUid() && (channel?.people ?? []).some((p) => p?.uid === by));
  };
  /**
   * ほかの人宛ての行（第 2 段 A4）。受け手 = チャンネルの people のうちオーナーと書いた人を除く人。dedupeKey は `mention:<投稿>:<uid>`、data.recipientUid に受け手。
   * 3 段（types.mjs の personNotify）: off は載せない・mentions はその人への @（everyone・here で解いた分を含む）だけ・all は人の投稿の足し（op 'add'）も載せる。
   * people の無いチャンネル（今のオーナー 1 人のチャンネル）は何もしない
   */
  async function personRows(post, threadId, op, channel) {
    if (!channel || !Array.isArray(channel.people) || !channel.people.length) return [];
    const owner = ownerUid();
    const by = humanUid(post.author);
    const rows = [];
    let shared = null;
    for (const { uid } of channelPeople(channel, owner)) {
      if (!uid || uid === owner || uid === by) continue;
      const level = personNotify(channel, uid, owner);
      const mentioned = Boolean(post.mentions?.includes(personMention(uid)));
      if (level === 'off' || !(mentioned || (level === 'all' && op === 'add'))) continue;
      shared ??= { actor: post.author?.kind === 'bot' ? await botActor(post.author.botId) : null, place: await placeOf(post.channelId, threadId) };
      const row = inbox.add({ kind: 'mention', dedupeKey: `mention:${post.id}:${uid}`, at: post.at, channelId: post.channelId,
        data: { threadId, postId: post.id, actor: shared.actor, ...shared.place, recipientUid: uid } });
      if (row) rows.push(row);
    }
    return rows;
  }
  // 載せた時刻（dedupeKey の末尾）。外れてすぐ同じ ms に返事待ちへ戻っても、前の行と同じ鍵にならないよう、前より必ず進める
  let lastWaitStamp = 0;
  const waitStamp = () => (lastWaitStamp = Math.max(Date.now(), lastWaitStamp + 1));
  let todoChain = Promise.resolve();
  const todoWaitsGuarded = guard('todo waits', syncTodoWaits);
  // 文字の質問の行を触る呼び出しは、集め直しと同じ列に並べる（集め直しの途中で決着させて、行を二重に載せない）
  const chained = (what, fn) => { const run = guard(what, fn); return (...args) => { const next = todoChain.then(() => run(...args)); todoChain = next; return next; }; };
  const humanSaidChained = chained('human said', humanSaid);

  return {
    completion: guard('completion', async ({ sessionId, outcome, completedAt, uuid = null, channelPost = null, loginExpired = null }) => {
      const meta = await store.get(sessionId).catch(() => null);
      const kind = completionKind({ outcome, bot: meta?.bot ?? null, delegation: meta?.delegation ?? null, hiddenKinds, channelPost });
      if (!kind || !Number.isFinite(completedAt)) return null;
      // ログイン切れで止まった bot の返事は、スレッドごとの「返事が失敗しました」を載せない（接続先ごとの 1 行にまとめる。observe が書く）
      if (kind === 'failed' && meta?.bot && loginExpired?.backend) return null;
      const place = await sessionPlace(sessionId);
      // 失敗は、bot の会話（中の会話は人に見せない）でなく、失敗した返事のあるスレッド・DM を開く（postId で返事の位置へ）
      const channelId = channelPost?.channelId ?? place.channelId;
      const threadId = channelPost?.threadId ?? place.threadId;
      const scope = channelPost ? channelNoticeId({ channelId, threadId }) : sessionId;
      const postId = channelPost?.postId ?? (kind === 'failed' && place.channelId ? await failedPostOf(place.channelId, place.threadId, sessionId).catch(() => null) : null);
      const readAt = channelPost ? await getChannels()?.readPosition?.({ channelId, threadId }) : null;
      const reply = outcome === 'ok' && channelPost && typeof channelPost.excerpt === 'string';
      // 会話の通知は at = completedAt（会話の既読 readAt と同じ時刻で突き合わせる）
      return inbox.add({
        kind, dedupeKey: `${kind === 'failed' ? 'failed' : 'done'}:${scope}:${completedAt}`, at: completedAt, sessionId, channelId,
        viewing: viewing(scope) || (readAt != null && readAt >= completedAt),
        data: { uuid: channelId ? null : uuid, threadId, ...(postId ? { postId } : {}), actor: channelPost?.actor ?? place.actor,
          title: channelPost?.title ?? place.title, channelName: place.channelName, home: place.home, threadTitle: channelPost?.title ?? place.threadTitle,
          ...(reply ? { reply: true, excerpt: channelPost.excerpt } : {}) },
      });
    }),

    // recipientUid: 承認を呼んだ人（メンバーが始めたターン）。無ければホストのオーナー宛て。answeredBy: 答えた人の uid（第 2 段 A3）
    permissionOpened: guard('permission opened', async ({ id, relayId, sessionId, kind = 'tool', via = null, chrome = false, recipientUid = null }) => {
      const target = via || sessionId;
      if (!target || !id) return null;
      const pending = { settled: null };
      openingPermissions.set(id, pending);
      try {
        const place = await sessionPlace(target);
        if (place.sb && hiddenKinds.has(place.sb.kind)) return null;
        const row = inbox.add({
          kind: 'wait', dedupeKey: `wait:${id}`, sessionId: target, channelId: place.channelId, viewing: viewing(target),
          data: { relayId, ask: chrome ? 'chrome' : kind === 'question' ? 'question' : 'approval', ...waitPlaceData(place),
            ...(recipientUid ? { recipientUid } : {}) },
        });
        if (pending.settled) {
          inbox.settle(`wait:${id}`, permissionOutcome(pending.settled.answer, { kind: pending.settled.kind ?? kind }), { answeredBy: pending.settled.answeredBy ?? null });
        }
        return row;
      } finally {
        if (openingPermissions.get(id) === pending) openingPermissions.delete(id);
      }
    }),
    permissionSettled: guard('permission settled', async ({ id, answer, kind = 'tool', answeredBy = null }) => {
      const pending = openingPermissions.get(id);
      if (pending) pending.settled = { answer, kind, answeredBy };
      return inbox.settle(`wait:${id}`, permissionOutcome(answer, { kind }), { answeredBy });
    }),

    commandStuck: guard('command stuck', async ({ sessionId, id }) => {
      if (!sessionId || !id) return null;
      const place = await sessionPlace(sessionId);
      if (place.sb && hiddenKinds.has(place.sb.kind)) return null;
      return inbox.add({
        kind: 'wait', dedupeKey: `command:${sessionId}:${id}`, sessionId, channelId: place.channelId, viewing: viewing(sessionId),
        data: { ask: 'command', ...waitPlaceData(place) },
      });
    }),
    commandSettled: guard('command settled', async ({ sessionId, id }) => inbox.settle(`command:${sessionId}:${id}`, 'cancelled')),

    observe: guard('event', async (event) => {
      if (event?.type === 'channelPost' && (event.op === 'add' || event.op === 'edit')) {
        const post = event.post;
        if (!post || post.deletedAt) return null;
        if (post.notice?.kind === 'callStarted' || post.notice?.kind === 'callEnded') return null;
        // ログイン切れで止まった返事・切り替えた 1 行は、接続先ごとの行にまとめる
        await noteLoginPost(post);
        // 人の投稿（足しただけ。直しは発言でない）は、同じ場所・リンクの指す文字の質問に答えたことにする
        if (event.op === 'add' && post.author?.kind === 'human' && post.channelId) {
          const at = { channelId: post.channelId, threadId: post.threadId ?? null };
          void humanSaidChained({ place: waitPlaceId(at), waitId: event.waitId, text: post.text, answeredIn: `c/${at.channelId}/${at.threadId ?? ''}/${post.id}`, byUid: humanUid(post.author) });
        }
        const threadId = post.threadId ?? post.id;
        // ほかの人（チャンネルの people のオーナー以外）へは、その人の 3 段の設定（people[].notify）に従って 1 人 1 行
        // チャンネルが引けなくても、bot の投稿の @あなた は今までどおり載せる（ほかの人の行と、人の投稿からの @あなた だけが people を見る）
        const channel = post.channelId ? await getChannels()?.get({ channelId: post.channelId }).catch(() => null) : null;
        const others = await personRows(post, threadId, event.op, channel);
        if (!post.mentions?.includes('you') || !fromOtherThanOwner(post, channel)) return others[0] ?? null;
        if (channel?.kind === 'direct' && personNotify(channel, ownerUid(), ownerUid()) === 'off') return others[0] ?? null;
        if (await mentionQuiet(post.channelId, threadId)) return others[0] ?? null;
        const [actor, place] = [post.author?.kind === 'bot' ? await botActor(post.author.botId) : null, await placeOf(post.channelId, threadId)];
        return inbox.add({ kind: 'mention', dedupeKey: `mention:${post.id}`, at: post.at, channelId: post.channelId, data: { threadId, postId: post.id, actor, ...place } });
      }
      // 消した投稿（人が消した bot の投稿など）の「@あなた」の知らせは、開いても行き先が無いので下げる（人ごとの行 `mention:<投稿>:<uid>` も）
      if (event?.type === 'channelPost' && event.op === 'delete' && event.post?.id) return inbox.removeKeys([`mention:${event.post.id}`]) + (inbox.removeKeyPrefix?.(`mention:${event.post.id}:`) ?? 0);
      if (event?.type === 'channelRead') return inbox.markChannel(event.channelId, event.readAt, event.threadId);
      if (event?.type === 'channelsChanged' && (event.removed || (event.channel?.archivedAt && event.channel.id))) return inbox.removeChannel(event.removed ?? event.channel.id);
      return null;
    }),

    // 前の呼び出しが終わってから流す（会話の名前を引く間に次の呼び出しが同じ項目の行を二重に載せない）
    todoWaits: (waits) => { todoChain = todoChain.then(() => todoWaitsGuarded(waits)); return todoChain; },
    // 同期で返す（最初の集め直しの前に済ませる）。投げる（呼び出し元が記録して集め直しへ進む）
    adoptTodoWaits,
    /** 人が会話へ送った・チャンネルに投稿した（humanSaid）。決着させた行の数 */
    humanSaid: humanSaidChained,
    /**
     * 詳細の「答えずに外す」。文字の質問（ToDo の返事待ち）の行だけ 'dismissed' で決着させ、返事待ちを外す。
     * 外せたら true。無い・決着済み・カードで答える待ちなら false
     */
    dismiss: chained('dismiss', async (id) => {
      const row = inbox.row(id);
      if (!row || row.kind !== 'wait' || row.resolvedAt != null || row.data?.ask !== 'todo') return false;
      return (await releaseRows([row], 'dismissed', { by: { kind: 'user' } })) > 0;
    }),
    /**
     * ToDo の項目（refs: [{ scope: { kind, id }, id }]）の文字の質問を outcome で決着させ、返事待ちを外す（後の項目が始まった: 'cancelled'）。
     * 行の無い項目（走っている間に立てて、まだ載せていない）も返事待ちを外す
     */
    releaseTodos: chained('release todos', async (refs, outcome = 'cancelled') => {
      const bases = new Set(refs.map((r) => `${TODO_WAIT_PREFIX}${r.scope.kind}:${r.scope.id}:${r.id}`));
      const rows = inbox.openWaits(TODO_WAIT_PREFIX).filter((row) => bases.has(todoBaseOf(row.dedupeKey)));
      await releaseRows(rows, outcome);
      const done = new Set(rows.map((row) => todoBaseOf(row.dedupeKey)));
      const rest = refs.filter((r) => !done.has(`${TODO_WAIT_PREFIX}${r.scope.kind}:${r.scope.id}:${r.id}`));
      if (rest.length) await clearTodoWaits(rest, null);
      return rows.length;
    }),

    // 不在の通知は呼び出しごとに本人へ 1 行だけ残す。外部の人には会話へのリンクを付けない。
    callMissed: guard('call missed', async (notice) => {
      const { kind, at, recipientUid, ...data } = Missed.parse(notice);
      const to = recipientUid === ownerUid() ? undefined : recipientUid;
      // 受信箱が扱えない長さの宛先を所有者に落とさない。
      if (to && to.length > 128) return null;
      return inbox.add({
        kind, at, channelId: data.room?.channelId,
        dedupeKey: 'missed:' + JSON.stringify([data.ringId, to ?? null]),
        data: { ...data, recipientUid: to, threadId: data.room?.threadId, postId: data.anchorId },
      });
    }),

    callStarted: guard('call started', async ({ channelId, uid = null, at = Date.now() }) => {
      if (!channelId || !Number.isFinite(at)) return [];
      const channel = await getChannels()?.get({ channelId }).catch(() => null);
      if (!channel || channel.archivedAt) return [];
      const owner = ownerUid();
      // 始めた人（席の uid。Plus でないホストは null = オーナー）を除く
      const by = uid ?? owner;
      const place = await placeOf(channelId, null);
      const rows = [];
      for (const { uid: to } of channelPeople(channel, owner)) {
        if (to === by || personNotify(channel, to, owner) === 'off') continue;
        const isOwner = !to || to === owner;
        // オーナーの行は受け手を持たない（オーナーの受信箱。今までの行と同じ）
        const row = inbox.add({ kind: 'call', dedupeKey: `call:${channelId}:${at}:${isOwner ? 'owner' : to}`, at, channelId,
          data: { ...place, ...(isOwner ? {} : { recipientUid: to }) } });
        if (row) rows.push(row);
      }
      return rows;
    }),

    // オーナー以外の人の既読（channels の hooks.personRead）。その人宛ての行だけ既読にする
    personRead: guard('person read', async ({ uid, channelId, threadId = null, readAt }) => (uid ? inbox.markChannel(channelId, readAt, threadId ?? undefined, uid) : 0)),

    sessionRemoved: guard('session removed', async (sessionId) => inbox.removeSession(sessionId)),

    /** 接続先のログインがし直された: その接続先の行を既読にして「ログインし直しました」に変える */
    loginRelogged: guard('login relogged', async ({ backend, account = '' } = {}) => {
      if (!backend) return 0;
      const rows = inbox.rowsByKeyPrefix(`login:${backend}:${account}:`).filter((r) => !r.data?.login?.reloggedIn);
      for (const row of rows) {
        clearTimeout(loginOsTimers.get(row.dedupeKey));
        loginOsTimers.delete(row.dedupeKey);
        const { switchedTo: _drop, ...rest } = row.data.login;
        inbox.updateData(row.dedupeKey, loginRowData(row, { ...rest, stopped: 0, reloggedIn: true }));
        inbox.markRead({ ids: [row.id] });
      }
      return rows.length;
    }),
  };
}
