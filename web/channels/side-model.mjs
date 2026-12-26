// 脇の Channels 側（web/channels/sidebar.mjs）の、DOM に触らない決まりごと。
// 並べ方・bot の状態・タブの点・検索の行の形。テストは tests/unit/channels-side-ui.mjs。
import { fold } from '../session-find.mjs';
import { hasNoOwnHost, hostOrOwnOrNull, isOwnHost } from '../host-ref.mjs';
import { rowUnread } from './feed-others.mjs';

/** チャンネル・bot の行を持っているホスト（web/host-scoped-merge.mjs の hosts。まとめる前の行は hostId の 1 台） */
export const hostsOf = (row) => row.hosts ?? [row.hostId];
/** そのホストが持っている行か */
export const onHost = (row, hostId) => hostsOf(row).some((h) => hostOrOwnOrNull(h) === hostOrOwnOrNull(hostId));
/** 開いている面の行として選んで見せるか。自分のホストが無い画面で、どのホストの面でもない時（PC が全部止まっている）は id だけで合わせる */
export const showsRow = (row, hostId) => (!hostId && hasNoOwnHost()) || onHost(row, hostId);

/**
 * 今は答えの無いホストの未読を、一覧の行から数えて足す。未読は未読のスレッドの数、@ は読んでいない @ のあるスレッドの数。
 * @param {object[]} channels web/host-scoped-merge.mjs の行
 * @param {object[]} rows 答えの無いホストのスレッドの行（web/rows/other-rows.mjs の channel）
 */
export function withRowCounts(channels, rows) {
  const counts = new Map();
  for (const row of rows) {
    if (!rowUnread(row)) continue;
    const count = counts.get(row.channelId) ?? { unread: new Set(), mentions: new Set() };
    count.unread.add(row.id);
    if (row.mentionAt > (row.readAt ?? 0)) count.mentions.add(row.id);
    counts.set(row.channelId, count);
  }
  return channels.map((c) => {
    const count = counts.get(c.id);
    return count ? { ...c, unread: (c.unread ?? 0) + count.unread.size, mentions: (c.mentions ?? 0) + count.mentions.size } : c;
  });
}

/** 脇に出すチャンネル（DM は bot の行が受け持つので出さない）。アーカイブしたものは後ろに弱く。中は名前順 */
export function sideChannels(channels) {
  const byName = (a, b) => String(a.name ?? '').localeCompare(String(b.name ?? ''), undefined, { numeric: true, sensitivity: 'base' });
  return (channels ?? []).filter((c) => c && c.kind === 'channel' && !c.home)   // 一時チャットは脇の先頭の節（web/side.mjs）
    .sort((a, b) => (Boolean(a.archivedAt) - Boolean(b.archivedAt)) || byName(a, b));
}

/**
 * 脇の Bots の行（と左のアイコン列の点）に出す bot の状態の決め方の正本。画面の botState と、サーバーの bots.list の rowState
 * （core/bots/service.mjs）が同じ決め方を使う。
 * あなた待ちは、行を押すと開く DM のスレッドの待ちだけ。チャンネルのスレッド・ルーティンの会話の待ちは、
 * そのチャンネル・スレッドの行が ◆ を出すので、bot の行に重ねない（開いても答えるものが無い行に ◆ を出さない）。DM の無い bot は待ちを出さない。
 * 作業中は、渡した会話のどれかが走っていれば。
 * @param {{ dmChannelId?: string|null }} bot
 * @param {{ id: string, bot?: { channelId?: string|null } }[]} sessions その bot の会話
 * @param {{ isRunning: (id: string) => boolean, isWaiting: (id: string) => boolean }} marks
 * @returns {'idle'|'working'|'waiting'}
 */
export function botRowState(bot, sessions, { isRunning, isWaiting }) {
  const dm = bot?.dmChannelId;
  if (dm && sessions.some((s) => s?.bot?.channelId === dm && isWaiting(s.id))) return 'waiting';
  return sessions.some((s) => isRunning(s.id)) ? 'working' : 'idle';
}

/**
 * bot の行の今の状態。一覧の会話（state.sessions の `bot.botId`）と、走っている・あなたを待っている会話の印から botRowState で決める
 * （bots.list の値は読んだ時点の写しで、ターンの始まり・終わりでは botsChanged が来ないため）。
 * その bot の会話が一覧に 1 つも無ければ（ほかのホストの bot も）、bots.list の rowState（無い古いホストは state）を使う。
 * 何台ものホストで動く bot は、ほかのホストでの状態（elsewhere）も合わせて、あなた待ち・作業中の順に強い方。
 * @returns {'idle'|'working'|'waiting'}
 */
export function botState(bot, { sessions = [], runningIds = new Set(), waitingIds = new Set(), homeChannels = new Set() } = {}) {
  const all = sessions.filter((s) => s?.bot?.botId === bot.id);
  const mine = all.filter(s => !homeChannels.has(s.bot.channelId));
  const here = !all.length ? (bot.rowState ?? bot.state ?? 'idle')
    : botRowState(bot, mine, { isRunning: (id) => runningIds.has(id), isWaiting: (id) => waitingIds.has(id) });
  return bot.elsewhere ? ['waiting', 'working'].find((state) => state === here || bot.elsewhere.includes(state)) ?? 'idle' : here;
}

/**
 * 脇の面の切り替え（チャット / bot）の印。あなたを待っているもの（承認待ちの会話・あなたを待っている bot・あなた宛ての投稿）が
 * あれば 'mark'、無ければ未読のある側に 'unread' を出す。選択中の面でも表示する。
 */
export function tabDots({ channels = [], botStates = [], chats = {}, channelThreadsUnread = false }) {
  const live = channels.filter((c) => !c.archivedAt);
  const channelsDot = chats.channelThreadsWaiting || botStates.includes('waiting') || live.some((c) => (c.mentions ?? 0) > 0) ? 'mark'
    : channelThreadsUnread || live.some((c) => !c.home && (c.unread ?? 0) > 0) ? 'unread' : null;
  const chatsDot = chats.waiting ? 'mark' : chats.unread ? 'unread' : null;
  return { chats: chatsDot, channels: channelsDot };
}

/** 検索語（web/session-find.mjs の parseTerms の形）がすべて名前に当たるか */
const nameHit = (name, terms) => {
  const original = String(name ?? '');
  const folded = fold(original);
  return terms.length > 0 && terms.every((t) => (t.exact ? original.includes(t.needle) : folded.includes(t.needle)));
};

/** 検索の結果の行（名前の一致）。web/side.mjs の connectChannels の行の形 */
export function channelNameRows(channels, terms) {
  return sideChannels(channels).filter((c) => nameHit(c.name, terms)).map((c) => ({
    id: `channel:${c.id}`, channelId: c.id, channelName: c.name, title: c.name, lastModified: c.lastPostAt ?? c.createdAt ?? 0,
  }));
}

/**
 * 検索の結果の行（投稿の本文。channels.search の hits）。誰の発言かは bot の名前・「あなた」など（who(author) が決める）
 * @param {{ channelId: string, channelName: string, postId: string, threadId: string|null, author: object, at: number, snippet: string }[]} hits
 */
export function postRows(hits, who = () => '') {
  return (hits ?? []).map((h) => ({
    id: `post:${h.channelId}:${h.postId}`, channelId: h.channelId, channelName: h.channelName, postId: h.postId,
    threadId: h.threadId ?? null, title: '', who: who(h.author) || '', snippet: String(h.snippet ?? ''), lastModified: h.at ?? 0,
  }));
}

/** 結果の行から開く先（channels:show の detail）。スレッドの中の投稿ならそのスレッドも開き、投稿の行なら着いたその投稿へ送って輪を付ける */
export function showDetail(row) {
  return { kind: 'channel', id: row.channelId, ...(row.threadId ? { threadId: row.threadId } : {}), ...(row.postId ? { postId: row.postId } : {}) };
}

/** 今開いている面（show の view）から、脇で選ばれて見える行。DM は bot の行が受け持つ。
 *  ほかのホストの面（view.hostId）は、同じ id の別の行を選ばないよう hostId を添える（今のホストは付けない） */
export function selectedRow(view, bots = []) {
  if (!view?.id) return null;
  const hostId = view.hostId && !isOwnHost(view.hostId) ? view.hostId : null;
  const at = hostId ? { hostId } : {};
  if (view.kind === 'bot') return view.id === 'new' ? null : { kind: 'bot', id: view.id, ...at };
  if (view.kind === 'channel') {
    const owner = bots.find((b) => showsRow(b, hostId) && b.dmChannelId === view.id);
    return owner ? { kind: 'bot', id: owner.id, ...at } : { kind: 'channel', id: view.id, ...at };
  }
  return { kind: view.kind, id: view.id, ...at };
}
