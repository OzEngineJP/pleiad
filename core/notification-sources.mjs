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
//     permissionOpened({ id, sessionId, kind, via?, chrome?, recipientUid? }) … あなた待ちの成立。via は承認のカードが出ている会話（委譲の子の承認は依頼元）。chrome は Chrome の操作待ち。
//                                                                recipientUid は承認を呼んだ人（メンバー。無ければオーナー）
//     permissionSettled({ id, answer, kind, answeredBy? })     … 決着。answeredBy は答えた人の uid
//     commandStuck({ sessionId, id })・commandSettled({ sessionId, id }) … 会話が読めないまま戻らないコマンド。あなた待ちとして載せ、終わったら決着させる
//     observe(event)                                           … channelPost（人以外・ほかの人の @あなた。ほかの人へは people[].notify の 3 段で 1 人 1 行）・channelRead・channelsChanged（アーカイブ）
//     personRead({ uid, channelId, threadId?, readAt })        … オーナー以外の人の既読。その人宛ての行だけ既読にする（第 2 段 A4）
//     callStarted({ channelId, uid, at })                       … チャンネルの通話が始まった（C6）。始めた人を除くチャンネルの people に 1 人 1 行（kind 'call'）。
//                                                                people[].notify の 3 段のうち off は載せない（通話は @here と同じく、mentions でも知らせる）。
//                                                                行は投稿一覧（threadId 無し）を指し、投稿一覧の既読（core/read-marks.mjs）で既読になる
//   ownerUid(): ホストのオーナーの uid（Plus でなければ null）。人ごとの行の受け手からオーナーを外す
//     todoWaits(waits)                                         … ToDo の人の返事待ち（core/todos.mjs の humanWaits の形）に、あなた待ちの行をそろえる。
//                                                                起動時と ToDo の変更のたびに呼ぶ。呼び出しは順に 1 つずつ流す
//     adoptTodoWaits(adopt)                                    … 前の版が起動時に古い返事待ちへ載せた行を消す（最初の todoWaits の前に 1 回。同期）
//     sessionRemoved(sessionId)
import { completionKind, permissionOutcome } from './notifications.mjs';
import { channelPeople, humanUid, personNotify } from './channels/types.mjs';
import { personMention } from './channels/mentions.mjs';
import { TODO_WAIT_PREFIX } from './db.mjs';
import { channelNoticeId } from '../web/view-address.mjs';
import { todoTitle } from '../web/todo-title.mjs';

const firstLine = (s) => String(s ?? '').split('\n').map((l) => l.trim()).find(Boolean) ?? '';

export function createNotificationSources({ inbox, store, viewing = () => false, titleOf = async () => '', channels: getChannels = () => null, bots: getBots = () => null, hiddenKinds = new Set(), mentionQuiet = async () => false, ownerUid = () => null, log = () => {} }) {
  const guard = (what, fn) => async (...args) => {
    try { return await fn(...args); } catch (e) { log(`notification inbox: ${what} failed: ${String(e?.message ?? e)}`); return null; }
  };

  const botActor = async (botId) => {
    const bot = botId ? await getBots()?.get({ botId }).catch(() => null) : null;
    return bot ? { kind: 'bot', name: bot.name ?? '', ...(bot.icon ? { icon: bot.icon } : {}) } : null;
  };
  /** チャンネル・スレッドの名前（スレッドの題は根の投稿の最初の行） */
  const placeOf = async (channelId, threadId) => {
    if (!channelId) return {};
    const channels = getChannels();
    const channel = await channels?.get({ channelId }).catch(() => null);
    const root = threadId ? await channels?.getPost({ channelId, postId: threadId }).catch(() => null) : null;
    // 一時チャット（home: true）は名前でなく印を持たせる（画面が「一時チャット › 題」と書く）
    const named = channel?.kind === 'channel' && channel.name ? (channel.home ? { home: true } : { channelName: channel.name }) : {};
    return { ...named, ...(root ? { threadTitle: firstLine(root.text) } : {}) };
  };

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
    return { sb, meta, actor, channelId, threadId, title: await titleOf(sessionId), ...(await placeOf(channelId, threadId)) };
  }

  /**
   * ToDo の返事待ちの行をそろえる。1 項目に 1 行（dedupeKey は `todo:<持ち主の種類>:<持ち主の id>:<項目の id>:<載せた時刻>`。
   * 時刻を除いた頭で項目を突き合わせる。項目の id に ':' は入らない）。
   * 返事待ちが外れた・終わった・消えた項目の行は 'answered' で決着させ、題が変われば行の題を直す。
   * 載せる会話は sessionIds の最初（thread はどの会話を開いても同じ一覧）。会話の無い項目（list・足した会話の無い bot）と、隠れた bot の会話は載せない
   */
  async function syncTodoWaits(waits) {
    const baseOf = (key) => key.slice(0, key.lastIndexOf(':'));
    const open = new Map(inbox.openWaits(TODO_WAIT_PREFIX).map((row) => [baseOf(row.dedupeKey), row]));
    const want = new Map();
    for (const w of Array.isArray(waits) ? waits : []) {
      const sessionId = w?.sessionIds?.[0];
      if (!sessionId || !w.scope?.kind || !w.scope?.id || !w.id) continue;
      want.set(`${TODO_WAIT_PREFIX}${w.scope.kind}:${w.scope.id}:${w.id}`, { ...w, sessionId });
    }
    for (const [base, row] of open) if (!want.has(base)) inbox.settle(row.dedupeKey, 'answered');
    for (const [base, w] of want) {
      const title = todoTitle(w);
      const row = open.get(base);
      if (row) { inbox.updateData(row.dedupeKey, { ...row.data, todoTitle: title }); continue; }
      const place = await sessionPlace(w.sessionId);
      if (place.sb && hiddenKinds.has(place.sb.kind)) continue;
      inbox.add({
        kind: 'wait', dedupeKey: `${base}:${waitStamp()}`, sessionId: w.sessionId, channelId: place.channelId, viewing: viewing(w.sessionId),
        data: { ask: 'todo', todo: w.id, todoScope: { kind: w.scope.kind, id: w.scope.id }, todoTitle: title,
          threadId: place.threadId, actor: place.actor, title: place.title, channelName: place.channelName, home: place.home, threadTitle: place.threadTitle },
      });
    }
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

  return {
    completion: guard('completion', async ({ sessionId, outcome, completedAt, uuid = null, channelPost = null }) => {
      const meta = await store.get(sessionId).catch(() => null);
      const kind = completionKind({ outcome, bot: meta?.bot ?? null, delegation: meta?.delegation ?? null, hiddenKinds, channelPost });
      if (!kind || !Number.isFinite(completedAt)) return null;
      const place = await sessionPlace(sessionId);
      // 失敗は、bot の会話（中の会話は人に見せない）でなく、失敗した返事のあるスレッド・DM を開く（postId で返事の位置へ）
      const channelId = channelPost?.channelId ?? place.channelId;
      const threadId = channelPost?.threadId ?? place.threadId;
      const scope = channelPost ? channelNoticeId({ channelId, threadId }) : sessionId;
      const postId = channelPost?.postId ?? (kind === 'failed' && place.channelId ? await failedPostOf(place.channelId, place.threadId, sessionId).catch(() => null) : null);
      const readAt = channelPost ? await getChannels()?.readPosition({ channelId, threadId }) : null;
      // 会話の通知は at = completedAt（会話の既読 readAt と同じ時刻で突き合わせる）
      return inbox.add({
        kind, dedupeKey: `${kind === 'failed' ? 'failed' : 'done'}:${scope}:${completedAt}`, at: completedAt, sessionId, channelId,
        viewing: viewing(scope) || (readAt != null && readAt >= completedAt),
        data: { uuid: channelId ? null : uuid, threadId, ...(postId ? { postId } : {}), actor: place.actor,
          title: channelPost?.title ?? place.title, channelName: place.channelName, home: place.home, threadTitle: channelPost?.title ?? place.threadTitle },
      });
    }),

    // recipientUid: 承認を呼んだ人（メンバーが始めたターン）。無ければホストのオーナー宛て。answeredBy: 答えた人の uid（第 2 段 A3）
    permissionOpened: guard('permission opened', async ({ id, sessionId, kind = 'tool', via = null, chrome = false, recipientUid = null }) => {
      const target = via || sessionId;
      if (!target || !id) return null;
      const place = await sessionPlace(target);
      if (place.sb && hiddenKinds.has(place.sb.kind)) return null;
      return inbox.add({
        kind: 'wait', dedupeKey: `wait:${id}`, sessionId: target, channelId: place.channelId, viewing: viewing(target),
        data: { ask: chrome ? 'chrome' : kind === 'question' ? 'question' : 'approval', threadId: place.threadId, actor: place.actor, title: place.title, channelName: place.channelName, home: place.home, threadTitle: place.threadTitle,
          ...(recipientUid ? { recipientUid } : {}) },
      });
    }),
    permissionSettled: guard('permission settled', async ({ id, answer, kind = 'tool', answeredBy = null }) => inbox.settle(`wait:${id}`, permissionOutcome(answer, { kind }), { answeredBy })),

    commandStuck: guard('command stuck', async ({ sessionId, id }) => {
      if (!sessionId || !id) return null;
      const place = await sessionPlace(sessionId);
      if (place.sb && hiddenKinds.has(place.sb.kind)) return null;
      return inbox.add({
        kind: 'wait', dedupeKey: `command:${sessionId}:${id}`, sessionId, channelId: place.channelId, viewing: viewing(sessionId),
        data: { ask: 'command', threadId: place.threadId, actor: place.actor, title: place.title, channelName: place.channelName, home: place.home, threadTitle: place.threadTitle },
      });
    }),
    commandSettled: guard('command settled', async ({ sessionId, id }) => inbox.settle(`command:${sessionId}:${id}`, 'cancelled')),

    observe: guard('event', async (event) => {
      if (event?.type === 'channelPost' && (event.op === 'add' || event.op === 'edit')) {
        const post = event.post;
        if (!post || post.deletedAt) return null;
        const threadId = post.threadId ?? post.id;
        // ほかの人（チャンネルの people のオーナー以外）へは、その人の 3 段の設定（people[].notify）に従って 1 人 1 行
        // チャンネルが引けなくても、bot の投稿の @あなた は今までどおり載せる（ほかの人の行と、人の投稿からの @あなた だけが people を見る）
        const channel = post.channelId ? await getChannels()?.get({ channelId: post.channelId }).catch(() => null) : null;
        const others = await personRows(post, threadId, event.op, channel);
        if (!post.mentions?.includes('you') || !fromOtherThanOwner(post, channel)) return others[0] ?? null;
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

    // オーナー以外の人の既読（channels の hooks.personRead）。その人宛ての行だけ既読にする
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

    personRead: guard('person read', async ({ uid, channelId, threadId = null, readAt }) => (uid ? inbox.markChannel(channelId, readAt, threadId ?? undefined, uid) : 0)),

    sessionRemoved: guard('session removed', async (sessionId) => inbox.removeSession(sessionId)),
  };
}
