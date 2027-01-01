// チャンネルの保存と操作（S1）。core/ops/channels.mjs の handler は `ctx.channels` としてこれを呼ぶ。
// 形の正本は core/channels/types.mjs。保存は store.mjs（定義は正本の写し。既読と <channelId>.jsonl はこのホスト）と threads.mjs（SQLite の channel_threads）。
//
// createChannelService({ dir, places, emit, hooks, now, listBots }) → ChannelService
//   dir      … <data>/channels
//   places   … 正本の写し（core/place/index.mjs）。channelsChanged は、ここで変えた物もほかのホストが変えた物も、写しの変化から出す
//   emit     … (event) => void。channelsChanged・channelPost・channelReaction・channelThread・channelRead を出す（core/protocol.mjs の EVENTS。sessionId は付けなくてよい）
//   hooks    … 他のモジュールへの逆向きの口。host が bots-host.mjs で配線する（呼ぶだけ。無ければ何もしない）
//     posted(post, channel, extra) … 投稿を保存した後（待たない）。誰を起こすかは S4（dispatch.onPosted）が決める。extra は post の hold・origin
//                                    （hold があれば「承認の要る宛先を ops が決め済み」＝ checked。hold に入れた bot は起こさない）。
//                                    botPost が返したターンの投稿に返事を入れたときも呼ぶ（extra.filled: true）
//     removed(post, channel)    … 投稿の削除後。エピソード要約を更新する（bot は起こさない）
//     reacted(post, channel, { emoji, on, by }) … リアクションを付けた・外した後（待たない）。bot の投稿なら、その bot へ渡すか・起こすかを S4（dispatch.onReacted）が決める
//     stopThread(args, author)    … [止める]（待つ。投げたら stopThread も投げる）。走っているターンを止めるのは S4（dispatch.stopThread）
//     botPost({ channelId, threadId, botId, sessionId }) → { postId } | undefined
//                                 … bot の post の前（同期）。postId があればその投稿（ターンの投稿）の本文に入れ、null なら新しい投稿。undefined なら下の既定（S4 の dispatch.claimPost）
//     requireThreadHost(workspaceId, channel) … 新しいスレッドを書く前（待つ）。このホストで始めてはいけなければ投げる（個人は null）
//   now      … テストで時計を差し替える
//   listBots … async () => Bot[]。@ の解析（mentions.mjs）が名前を突き合わせるのに使う。無ければ bot の @ は解かない（'you' だけ）
//   ownerUid … () => string|null。ホストのオーナーの Plus の uid（Plus でなければ null）。人の投稿の author.uid と、作ったチャンネルの createdBy に入れる（第 2 段 A3）
//   listPeople … async (channel) => { uid, name }[]。人の表示名（そのチャンネルの組織の名簿。第 2 段 A4）。@<表示名> をチャンネルの人の uid に解くのに使う。
//                無い・空なら人の @ は解かない（今までどおり `@あなた` だけ。同意の無い PC ではホストが空を返す）。オーナーのほかに人がいないチャンネルでは呼ばない
//
// 人ごとの形（第 2 段 A3。同意の無い PC はオーナー 1 人で、今の動きは変えない）:
//   投稿の author: { kind: 'human', uid? }。uid の無い人の投稿は ownerUid() があれば入れて保存する（メンバーは ops が入れて渡す）
//   組織のチャンネルの people には、ホストのオーナーも含めて全員を書く（置き場はホストのオーナーを知らない）。update は people を受ける（ops の channels.update が uid の並びから組み、権限を確かめて渡す。第 2 段 A5）
//   既読: オーナーは host.json の reads と channel_threads.read_at。ほかの人（readPosition・markRead の uid）は
//         SQLite の後から足す表 channel_reads_by・channel_thread_reads_by（reads-by.mjs）。招かれた時より前は既読として読む
//
// ChannelService（author は types.mjs の Author。操作の主体から ops が決めて渡す）:
//   start(): Promise<void>・stop(): void・close(): Promise<void>（stop と、スレッドの状態の DB の接続の解放）
//   list({ uid? }?): Promise<(Channel & { unread: number, mentions: number, threadsWorking: number })[]>   … archived も含む（archivedAt で見分ける）。
//        unread = 既読の後の、自分以外の発言者の投稿（オーナー 1 人の間は人以外の投稿と同じ）。mentions = そのうち自分への @ を含むもの
//        （オーナーは 'you'、ほかの人は personMention(uid)。everyone・here は投稿の時点で人の印に解いて mentions に入っている）。
//        uid（オーナー以外の人。第 2 段 A4）を渡すと、その人の既読（reads-by.mjs。行が無ければ招かれた時から）と @ で数える。threadsWorking = state が working のスレッドの数
//        チャンネル（bot との DM も。一時チャット・人どうしの DM を除く）には、そのチャンネルのスレッドの状態の組（threadStatuses）を添える（get・channelsChanged も同じ）
//   get({ channelId }): Promise<Channel>
//   getPost({ channelId, postId }): Promise<Post|null>
//   read({ channelId, threadId?, before?, limit }): Promise<{ posts: Post[], threads: ThreadState[], summaries, nextBefore: string|null }>
//        … 新しい方から limit 件（時間順に並べて返す）。before = その投稿より前。nextBefore = まだ前があるとき、返した先頭の投稿の id。
//          threadId があれば、その根の投稿（最初のページ = before なしのとき先頭に付く）と返信。threads はそのスレッド 1 件（状態が無ければ空の状態）。
//          無ければチャンネルの流れ（threadId が null の投稿）。threads はその根のうち状態を持つもの、summaries は返信のある根ごとの { count, lastAt, authors, last? }（last は最後の返事の書き出し）
//        削除した投稿は deletedAt 付きの空の本文で残る（スレッドの形を保つため）
//   search({ query, channelId?, limit }): Promise<{ hits: { channelId, channelName, postId, threadId, author, at, snippet }[] }>
//   create({ name, purpose?, cwd?, members? }, author): Promise<Channel>          … cwd はこのホストでの作業フォルダー（ほかのホストの値は変わらない）
//   createDm({ bot }): Promise<Channel>                         … bot を作ったとき（S2 の bots.create が呼ぶ）。同じ bot の DM があればそれを返す
//   update({ channelId, name?, purpose?, cwd?, members?, memo?, notify?, people? }, author): Promise<Channel>   … people は ChannelPerson[]（types.mjs の normalizePeople で整える）
//   archive({ channelId, on }, author): Promise<Channel>
//   deleteChannel({ channelId }, author): Promise<{ channelId, deleted: true }>  … アーカイブ済みの通常チャンネルとその記録を消す
//   post({ channelId, threadId?, text, new?, state?, presents?, attachments?, turn?, taint?, routine?, mentions?, hold?, origin?, bySession? }, author): Promise<Post>
//        … attachments: 人（と AI）が付けたファイル { path, name?, kind?, mime?, size?, origin? }[]（上限 LIMITS.attachments）。実物の確かめは ops（core/ops/channels.mjs）が済ませる。
//          本文の `[添付] パス` の行と対で、起こした投稿の分はターンの attachments としても渡る。印だけの本文でも投稿できる
//        … hold: 起こさない bot の id の配列（ops の channels.post が、動くモードが投稿の主体より強い宛先を入れる。空でも渡せば「確認済み」）。
//          origin: { channelId, threadId }（bot が自分のスレッドからチャンネルの流れへ書いた投稿。起こして新しくできるスレッドの ThreadState.origin になる）。どちらも保存せず、posted の extra へ渡すだけ
//          bySession: 操作を呼んだ会話の id（ops が渡す。保存しない）。hooks.botPost と posted の extra へ渡す（別のスレッドへ書いた自分への @ の判断）
//        … mentions を渡さなければ text から解く。author が bot なら、hooks.botPost が返す投稿（その会話のターンの投稿。ターンで最初の 1 件だけ）の本文に入れる。
//          hooks.botPost が決めない（undefined）ときは、new が無く、同じスレッド・会話（bySession があれば一致）にその bot の作業中の投稿があれば置き換える。人の投稿は、そのスレッドの stopped を外す
//   edit({ channelId, postId, text?, state?, presents?, mentions? }, author): Promise<Post>      … 自分の投稿だけ（検査は ops）。text を変えたら mentions も解き直す
//   remove({ channelId, postId }, author): Promise<void>
//   react({ channelId, postId, emoji, on }, author): Promise<{ reactions: Post['reactions'] }>   … bot の投稿なら hooks.reacted へ渡す
//   markRead({ channelId, threadId?, at, uid? }): Promise<{ readAt: number }> … 指定したスレッド、または投稿一覧の既読を進める。
//        uid（オーナー以外の人）は、その人の既読の表へ書く（channelRead は出さない: 今の画面と通知の既読はオーナーのもの）。
//        代わりに hooks.personRead({ uid, channelId, threadId, readAt }) を呼ぶ（その人宛ての通知の行を既読にする。第 2 段 A4）
//   markAllRead({ at, uid?, visible? }): Promise<{ marked: number }> … 見えるチャンネル（visible。省けば全部）の投稿一覧とスレッドのうち、
//        list・threadIndex が未読と数える所だけを markRead で at まで進める（通知の「すべて既読」。core/read-marks.mjs が呼ぶ）
//   readPosition({ channelId, threadId?, uid? }): Promise<number>   … 既読の位置。uid はオーナー以外の人（無ければ招かれた時から）
//   stopThread({ channelId, threadId, turns? }, author): Promise<ThreadState>
//        … stopped: { by, at } を残して channelThread を出し、hooks.stopThread へ渡す（ターンを止める・システムの投稿は S4）。
//          turns（botId → 開始時刻 ms。確かめを開いた時に走っていたターン）を添えると、先に hooks.stopTargets で止めるものがまだあるかを確かめ、
//          無ければ（終わった・別の応答に替わった）何も残さず今の ThreadState を返す
//   mentionsOf(text, author?): Promise<string[]>                          … text の @ を解いた bot の id（'you'・人の印も入る）。post の mentions と同じ解き方
//   peopleWhoWrote({ channelId, since }): Promise<(string|null)[]>       … since 以後にそのチャンネル（流れ・スレッド）へ書いた人の uid（null = オーナー）。here の人（group-mentions.mjs）
//   threads: { get(channelId, threadId): Promise<ThreadState|null>, list(channelId?): Promise<ThreadState[]>, withChatStatus(): Promise<ThreadState[]>（一時チャット・人どうしの DM のスレッド）, update(channelId, threadId, patch | fn): Promise<ThreadState> }
//        … update は threads.mjs と同じ。channelThread を出す
//
// 失敗は ChannelError（code と params）。ops が OpError に直す（辞書 agent:ops.errors.<code>）。
import crypto from 'node:crypto';
import path from 'node:path';
import { isUnreadCompletion } from '../../web/unread.mjs';
import { beforeCut } from '../../web/before-cut.mjs';
import { EMOJI_RE } from '../../web/emoji.mjs';
import { firstLineExcerpt, hasText, isTurnFailure, replyExcerpt } from '../../web/channels/reply-excerpt.mjs';
import { promptTitle } from '../prompt-title.mjs';
import { ARCHIVE_STATUS, isReservedStatusName, restoreTargetOf, sameStatusName, statusIdOf } from '../../web/channels/thread-statuses.mjs';
import { applyStatusAction } from './thread-statuses.mjs';
import { authorKey, channelPeople, humanUid, isAuthor, newId, normalizePeople, personReadFloor, POST_STATES } from './types.mjs';
import { createChannelStore, usesStatusSet } from './store.mjs';
import { Notice } from '../call/contract.mjs';
import { createThreadStore, emptyThread, threadKey, threadTitle } from './threads.mjs';
import { createPersonReads } from './reads-by.mjs';
import { isBotMention, parseMentions, personMention, YOU } from './mentions.mjs';
import { inWorkspace, storedWorkspace } from '../../web/workspace-key.mjs';

// Rows are chronological. Cursors are exclusive, around includes the target.
function postWindow(rows, max, { before, after, around }) {
  const id = around ?? after ?? before;
  const at = id == null ? rows.length : rows.findIndex(p => p.id === id);
  if (at < 0) throw new ChannelError('POST_NOT_FOUND', { id });
  const start = after ? at + 1 : Math.max(0, around
    ? Math.min(at - Math.floor(max / 2), rows.length - max) : at - max);
  const page = rows.slice(start, before ? at : start + max);
  return { page, nextBefore: start ? page[0]?.id ?? null : null,
    nextAfter: start + page.length < rows.length ? page.at(-1)?.id ?? null : null };
}

export const LIMITS = Object.freeze({ name: 60, purpose: 300, memo: 4000, cwd: 1000, text: 20000, attachments: 50, members: 50, reactionKinds: 30, readDefault: 50, readMax: 100, searchDefault: 20, searchMax: 50 });
/** 失敗した返事の理由（Post.failure）の長さの上限。返事の場所に 1 行で出す */
const FAILURE_MAX = 300;
/** 上限で別の候補へ替わった知らせ（Post.notice）の形を整える。形が合わなければ付けない（text だけの知らせになる） */
const NOTICE_KINDS = ['limitSwitched', 'limitStopped'];
const runOfNotice = (run) => (typeof run?.backend === 'string' && run.backend
  ? { backend: run.backend, ...(typeof run.model === 'string' && run.model ? { model: run.model } : {}), ...(typeof run.account === 'string' && run.account ? { account: run.account } : {}),
      ...(run.account && typeof run.accountLabel === 'string' && run.accountLabel ? { accountLabel: run.accountLabel } : {}) }
  : null);
/** ログイン切れの接続先（機械が読める記録）。{ backend, account（id。'' はログイン中のアカウント）, name（表示名） } */
const loginExpiredOf = (v) => (typeof v?.backend === 'string' && v.backend
  ? { backend: v.backend, ...(typeof v.account === 'string' ? { account: v.account } : {}), ...(typeof v.name === 'string' && v.name ? { name: v.name } : {}) }
  : null);
/** 通話が終わった知らせ（core/call/records.mjs）。通話の id・始まりと終わり（ms）・ページに残すか（keep。組織が止めると false） */
const callEndedOf = (n) => (typeof n.call === 'string' && n.call && n.call.length <= 120
  && Number.isFinite(n.startedAt) && Number.isFinite(n.endedAt) && n.endedAt >= n.startedAt && typeof n.keep === 'boolean'
  ? { kind: 'callEnded', call: n.call, startedAt: n.startedAt, endedAt: n.endedAt, keep: n.keep } : null);
function noticeOf(notice) {
  if (notice?.kind === 'callStarted' || notice?.startId) return Notice.safeParse(notice).data ?? null;
  if (notice?.kind === 'noCandidate' && typeof notice.botId === 'string' && notice.botId) return { kind: 'noCandidate', botId: notice.botId };
  if (notice?.kind === 'initialCwd') return { kind: 'initialCwd' };
  if (notice?.kind === 'callEnded') return callEndedOf(notice);
  // ログイン切れで失敗した知らせ（bot の失敗の投稿）。切れた接続先の id と表示名を持つ
  if (notice?.kind === 'loginExpired') {
    const expired = loginExpiredOf(notice.loginExpired);
    return expired ? { kind: 'loginExpired', ...(typeof notice.botId === 'string' && notice.botId ? { botId: notice.botId } : {}), loginExpired: expired } : null;
  }
  const from = runOfNotice(notice?.from), to = runOfNotice(notice?.to);
  const expired = notice?.reason === 'login_expired' ? loginExpiredOf(notice.loginExpired) : null;
  return NOTICE_KINDS.includes(notice?.kind) && from && to
    ? { kind: notice.kind, ...(typeof notice.botId === 'string' && notice.botId ? { botId: notice.botId } : {}), from, to,
        ...(expired ? { reason: 'login_expired', loginExpired: expired } : {}) } : null;
}
/** 作業中の投稿の更新を全接続へ配る間隔（ms。リモートの端末の通信量のため） */
export const WORKING_EDIT_INTERVAL_MS = 1000;
/** スレッドの索引（threads）の、チャンネルごとの既定の件数と上限（脇の「最近のスレッド」） */
export const THREADS_PER_CHANNEL = 5;
/** 一時チャットの、op での呼び名（channelId: 'home'）と保存の名前 */
export const HOME_ALIAS = 'home';
const HOME_NAME = 'home';
export const THREADS_PER_CHANNEL_MAX = 50;

export class ChannelError extends Error {
  constructor(code, params = {}, message) {
    super(message ?? `${code} ${JSON.stringify(params)}`);
    this.name = 'ChannelError';
    this.code = code;
    this.params = params;
  }
}
const invalid = (detail) => new ChannelError('INVALID', { detail }, `INVALID ${detail}`);

export function checkChannelCapacity(people, members, ownerUid) {
  const guests = (people ?? []).filter(p => p?.uid && p.uid !== ownerUid).length;
  if (guests + new Set(members).size > LIMITS.members) throw invalid(`people and bots together must be at most ${LIMITS.members}`);
}

/** 読み込んだ範囲の外の投稿を引用するときに必要な情報 */
function quoteInfoOf(answerTo, target) {
  if (!target || target.deletedAt || target.withdrawnAt) return { id: answerTo, deleted: true };
  return { id: target.id, author: clone(target.author), ...replyExcerpt(target) };
}

const foldName = (s) => String(s ?? '').normalize('NFKC').toLowerCase();
const clone = (v) => (v === undefined ? v : structuredClone(v));

/** 要約の行に出す最後の返事の字数。流れの 1 行（約 680px）が英字でも埋まる長さ。残りは画面が幅で切る */
const LAST_REPLY_MAX = 120;

/**
 * 最後の返事として要約の行に出す { author, text, kind? }。数えないものは null: 消した返事・書きかけ・Pleiad の知らせの行（替わったこと等）・本文の無い失敗。
 * text は文のある最初の 1 行（Markdown の記号は外す）。文が無ければ kind（'image' | 'code' | 'diagram'）か、ファイルの名前
 */
function lastReplyOf(post) {
  if (post.deletedAt || post.author?.kind === 'system' || ['working', 'waiting', 'checking'].includes(post.state) || isTurnFailure(post)) return null;
  const body = hasText(post) ? post.text : '';
  const presents = post.presents ?? [];
  const files = [...(post.attachments ?? []), ...presents.filter((p) => p.kind !== 'visualization' && p.path)
    .map((p) => ({ kind: p.kind, name: String(p.path).split(/[\\/]/).pop() }))];
  const { text, image } = firstLineExcerpt({ text: promptTitle(body, { firstLine: true, limit: LAST_REPLY_MAX + 1 }), attachments: files }, LAST_REPLY_MAX);
  const said = promptTitle(body, { firstLine: true, limit: 1 });
  const fence = said ? null : /^ {0,3}(?:`{3,}|~{3,})[ \t]*(\S*)/m.exec(body);
  const kind = said ? null : fence ? (/^mermaid$/i.test(fence[1]) ? 'diagram' : 'code') : presents.some((p) => p.kind === 'visualization') ? 'diagram'
    : image || (!text && /!\[[^\]]*\]\(/.test(body)) ? 'image' : null;
  return kind || text ? { author: clone(post.author), text: kind ? '' : text, ...(kind ? { kind } : {}) } : null;
}

export const summariesOf = (all, rootIds) => {
  const wanted = new Set(rootIds);
  const out = {};
  for (const p of all) {
    if (!p.threadId || !wanted.has(p.threadId) || p.deletedAt) continue;
    const s = (out[p.threadId] ??= { count: 0, lastAt: 0, authors: [] });
    s.count++;
    s.lastAt = Math.max(s.lastAt, p.at);
    const key = authorKey(p.author);
    if (key && s.authors.length < 5 && !s.authors.some((a) => authorKey(a) === key)) s.authors.push(clone(p.author));
  }
  for (let i = all.length - 1; i >= 0; i--) {
    const s = out[all[i].threadId];
    const last = s && !s.last && lastReplyOf(all[i]);
    if (last) s.last = last;
  }
  return out;
};

/** チャンネルの名前の整え方: 前後の空白と先頭の # を除く。空・改行入り・長すぎるものは断る */
export function normalizeChannelName(name) {
  const n = String(name ?? '').trim().replace(/^#+\s*/, '').trim();
  if (!n) throw invalid('name is empty');
  if (/[\r\n]/.test(n)) throw invalid('name must be a single line');
  if (Array.from(n).length > LIMITS.name) throw invalid(`name is longer than ${LIMITS.name} characters`);
  return n;
}

/** 絵文字 1 つ（web/emoji.mjs の EMOJI_RE と同じ規則）か。前後の空白は許さない */
export function isSingleEmoji(value) {
  if (typeof value !== 'string' || !value) return false;
  const found = value.match(new RegExp(EMOJI_RE.source, EMOJI_RE.flags.includes('g') ? EMOJI_RE.flags : `${EMOJI_RE.flags}g`));
  return found?.length === 1 && found[0] === value;
}

/** 添付の記録の形にそろえる（知らない欄は持たない）。パスの無いものは断る */
export function normalizeAttachments(list) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) throw invalid('attachments must be an array');
  if (list.length > LIMITS.attachments) throw invalid(`attachments has more than ${LIMITS.attachments} files`);
  return list.map((a) => {
    const file = typeof a?.path === 'string' ? a.path : '';
    if (!file) throw invalid('an attachment needs a path');
    return {
      path: file,
      name: typeof a.name === 'string' && a.name ? a.name : file.split(/[\\/]/).pop(),
      kind: a.kind === 'image' ? 'image' : 'file',
      mime: typeof a.mime === 'string' ? a.mime : '',
      size: Number.isFinite(a.size) ? a.size : null,
      origin: a.origin === 'device' ? 'device' : 'host',
    };
  });
}

function checkText(text, { allowEmpty = false } = {}) {
  if (typeof text !== 'string') throw invalid('text must be a string');
  if (!allowEmpty && !text.trim()) throw invalid('text is empty');
  if (text.length > LIMITS.text) throw invalid(`text is longer than ${LIMITS.text} characters`);
  return text;
}

/** 置き場に 1 つしか無いチャンネル（一時チャット・bot との DM・人どうしの DM）の id。決まった値にして、2 つのホストが同時に作っても 1 つにする */
const singleId = (...of) => `c_${crypto.createHash('sha256').update(JSON.stringify(of)).digest('hex').slice(0, 24)}`;

export function createChannelService({ dir, places, chats, emit = () => {}, hooks = {}, now = Date.now, listBots = null, listPeople = null, wrapThreadStoreForTest = null, ownerUid = () => null, readOnly = false, db = null, readFile = null } = {}) {
  const adopted = new Map();   // 付け替えたチャンネル（元 → 今）。走っているターンは元の id を持ったまま書きに来る
  const idNow = (id) => { while (adopted.has(id)) id = adopted.get(id); return id; };
  const store = createChannelStore({ dir, places, chats, readOnly, readFile, idNow });
  const deleting = new Set();
  // wrapThreadStoreForTest: 試験がスレッドの保存の失敗を混ぜる差し替え口（受け取った store を返す）
  const threadStore = (wrapThreadStoreForTest ?? ((s) => s))(createThreadStore({ dir, now, chats, canSee: store.canSee, beforeWrite: requireWritableChannel, readOnly, db, idNow }));
  const personReads = createPersonReads({ dataDir: path.dirname(dir), readOnly, db });
  const refuseWrite = () => { if (readOnly) throw new Error('channel service is read-only'); };
  const hostUid = () => { try { const uid = ownerUid?.(); return typeof uid === 'string' && uid ? uid : null; } catch { return null; } };
  /** オーナー以外の人の uid か（無い・オーナーの uid は null = オーナーの既読の所を使う） */
  const otherPerson = (uid) => (typeof uid === 'string' && uid && uid !== hostUid() ? uid : null);
  /** 人の発言者に、書いた人の uid を入れる（無ければオーナーの uid。Plus でなければそのまま） */
  const stampAuthor = (author) => {
    if (author?.kind !== 'human' || humanUid(author)) return author;
    const uid = hostUid();
    return uid ? { ...author, uid } : author;
  };
  /**
   * 「自分」の見方（第 2 段 A4）。person = オーナー以外の人の uid（null = オーナー）。
   * mentionKey: 自分への @ の印。self(post): 自分の投稿か（オーナーは uid の無い人の投稿と自分の uid の投稿）
   */
  // オーナーから見て「ほかの人」の投稿は、チャンネルの people に居るオーナー以外の uid の投稿だけ（Plus から抜けた・アカウントを替えた
  // オーナーの前の uid の投稿を、ほかの人の投稿として未読にしない。people が無い間は人の投稿は全部オーナーのもの = 今までと同じ）
  /** 人の既読を進めた後（hooks.personRead へ。失敗しても既読は戻さない） */
  const personMarked = (read) => {
    try { hooks.personRead?.({ ...read }); } catch (e) { console.error('  channels: personRead の後処理に失敗:', String(e?.message ?? e)); }
    return { readAt: read.readAt };
  };
  /**
   * スレッドの既読を at まで進める（markRead・markAllRead）。person（オーナー以外の人）の既読は、その人の表だけ進める。
   * channelRead は出さない（今の画面と通知の既読はオーナーのもの）。その人宛ての通知の行は hooks.personRead で既読にする（第 2 段 A4）
   */
  const markThreadRead = async (channel, threadId, at, person) => {
    if (person) return personMarked({ uid: person, channelId: channel.id, threadId, readAt: Math.max(personReadFloor(channel, person), personReads.markThread(person, channel.id, threadKey(channel.id, threadId), at)) });
    const thread = await threadStore.update(channel.id, threadId, { readAt: at });
    emit({ type: 'channelRead', channelId: channel.id, threadId, readAt: thread.readAt });
    return { readAt: thread.readAt };
  };
  const viewerOf = (uid) => {
    const person = otherPerson(uid);
    const owner = hostUid();
    return {
      person,
      mentionKey: person ? personMention(person) : YOU,
      self: (post, channel) => {
        if (post?.author?.kind !== 'human') return false;
        const by = humanUid(post.author);
        if (person) return by === person;
        return !by || by === owner || !(channel?.people ?? []).some((p) => p?.uid === by);
      },
    };
  };
  /** @ の解析に渡すチャンネルの人の名前（listPeople の名簿のうち、そのチャンネルの人。名簿が無ければ空） */
  const peopleNamesOf = async (channel) => {
    if (!listPeople || !channel || channel.kind !== 'channel') return [];
    const inChannel = new Set(channelPeople(channel, hostUid()).map((p) => p.uid).filter(Boolean));
    // オーナーのほかに人がいなければ名簿は読まない（@あなた は名簿なしで解ける。同意の無い PC では Plus を呼ばない）
    if (![...inChannel].some((uid) => uid !== hostUid())) return [];
    let directory = [];
    try { directory = (await listPeople(channel)) ?? []; } catch { return []; }
    return directory.filter((p) => typeof p?.uid === 'string' && inChannel.has(p.uid) && typeof p.name === 'string' && p.name.trim());
  };
  const timers = new Set();

  const bots = async () => { try { return (await listBots?.()) ?? []; } catch { return []; } };
  const autoTitle = (root, titleBots) => threadTitle(root.text, { bots: titleBots, attachments: root.attachments });
  /** そのチャンネルの持ち主のワークスペースにいる bot（@ の解き方・メンバーの検査の範囲。plain は含めない: listBots が返さない） */
  // 一時チャット（home）は個人のものだが、チームのワークスペースの画面の一時チャットにもチームの bot が居る。そこは書く側（actorWorkspaceId）の範囲で解く
  // （書く側が分からない呼び出し = 画面・bot の中の処理は、今までどおり全部）
  const botsOf = async (channel, actorWorkspaceId) => {
    const all = await bots();
    if (channel.home) return actorWorkspaceId === undefined ? all : all.filter((b) => inWorkspace(b, actorWorkspaceId));
    return all.filter((b) => inWorkspace(b, channel.workspaceId));
  };

  /**
   * 分岐の行（web/branch-view.mjs の makeBranchRow）の材料。スレッドの読みが all を持っている間に組む。
   * 開くたびにチャンネルの 100 件・兄弟のスレッドを 100 件ずつ読み直さないため、件数はここで数えて返す。
   * origin: 分岐元のスレッドの id。points: この画面に出す分岐点ごとに、[分岐元, 枝…] の id と、分岐点より後ろの投稿の数。
   * from: 枝の画面の頭に出す「分岐元」の題（枝でなければ null）
   */
  async function branchSummaryOf({ channelId, all, root, titleBots }) {
    const origin = root.branchOf?.threadId ?? root.id;
    const roots = all.filter((p) => p.threadId === null && p.branchOf?.threadId === origin && !p.deletedAt);
    const points = [];
    for (const postId of new Set(roots.map((r) => r.branchOf.postId))) {
      // 枝の画面は、その枝を分けた 1 点だけ。元の画面は、いま載っている分岐点を描き分けで選ぶ
      if (root.branchOf && postId !== root.branchOf.postId) continue;
      const ids = [origin, ...roots.filter((r) => r.branchOf.postId === postId).map((r) => r.id).sort((a, b) => (a < b ? -1 : 1))];
      points.push({ postId, siblings: ids.map((id) => ({ id, n: countAfter(all, origin, id, postId) })) });
    }
    let from = null;
    if (root.branchOf) {
      const originRoot = all.find((p) => p.id === origin && p.threadId === null);
      const thread = await threadStore.get(channelId, origin).catch(() => null);
      const title = thread?.title || (originRoot ? autoTitle(originRoot, titleBots) : '');
      from = { title: title || null };
    }
    return { origin, from, points };
  }
  /** そのスレッドで分岐点より後ろの投稿の数（分岐元は id で、枝は写した投稿の copyOf で分岐点を探す） */
  function countAfter(all, origin, threadId, postId) {
    const threadRoot = all.find((p) => p.id === threadId && p.threadId === null);
    const seq = [ ...(threadRoot ? [threadRoot] : []), ...all.filter((p) => p.threadId === threadId) ];
    const i = seq.findIndex((p) => (threadId === origin ? p.id === postId : p.copyOf === postId));
    return i >= 0 ? seq.length - i - 1 : 0;
  }
  // bot の投稿は、bot を呼ぶのが行頭の半角の @ だけ（strict）。人は全角の ＠ も文中も数える。チャンネルの持ち主のワークスペースの bot だけを解く
  // 人の @（第 2 段 A4）は、そのチャンネルの人の表示名だけを解く（オーナーの名前は 'you'）
  const resolveMentions = async (text, author, channel, actorWorkspaceId) => channel?.kind === 'direct' ? [] : parseMentions(text, channel ? await botsOf(channel, actorWorkspaceId) : await bots(),
    { strict: author?.kind === 'bot', people: await peopleNamesOf(channel), ownerUid: hostUid() }).mentions;

  async function need(channelId) {
    const channel = typeof channelId === 'string' ? await store.channel(channelId) : null;
    if (!channel) throw new ChannelError('CHANNEL_NOT_FOUND', { id: String(channelId) });
    return channel;
  }
  function refuseDeleting(channelId) {
    if (deleting.has(channelId)) throw new ChannelError('CHANNEL_NOT_FOUND', { id: channelId });
  }
  async function requireWritableChannel(channelId) {
    await need(channelId);
    refuseDeleting(channelId);
  }
  async function needPost(channelId, postId) {
    await need(channelId);
    const post = (await store.snapshot(channelId)).find((p) => p.id === postId);
    if (!post) throw new ChannelError('POST_NOT_FOUND', { id: String(postId) });
    return post;
  }
  const emitThread = (thread) => emit({ type: 'channelThread', channelId: thread.channelId, threadId: thread.threadId, thread });

  function checkCwd(cwd) {
    if (cwd === null || cwd === undefined || cwd === '') return null;
    if (typeof cwd !== 'string' || cwd.length > LIMITS.cwd) throw invalid('cwd must be a path string');
    if (!path.isAbsolute(cwd) && !path.win32.isAbsolute(cwd) && !path.posix.isAbsolute(cwd)) throw invalid('cwd must be an absolute path');
    return cwd;
  }
  function validateMembers(members) {
    if (!Array.isArray(members)) throw invalid('members must be an array');
    const ids = [...new Set(members.map(String))];
    if (ids.length > LIMITS.members) throw invalid(`members has more than ${LIMITS.members} bots`);
    return ids;
  }
  /** メンバーは同じ PC の bot で、チャンネルと同じワークスペースのものだけ（ほかのワークスペースの bot は無い bot と同じ断り方） */
  async function checkMembers(ids, workspaceId = null) {
    if (!ids.length || !listBots) return;
    const known = new Set((await bots()).filter((b) => inWorkspace(b, workspaceId)).map((b) => b.id));
    const unknown = ids.filter((id) => !known.has(id));
    if (unknown.length) throw invalid(`unknown bot: ${unknown.join(', ')}`);
  }
  async function checkNameFree(name, exceptId) {
    // 一時チャット（home: true）の保存の名前 home は、人の作るチャンネルの名前とぶつからない（画面では「一時チャット」）
    const taken = (await store.channels()).some((c) => c.kind === 'channel' && !c.home && !c.archivedAt && c.id !== exceptId && foldName(c.name) === foldName(name));
    if (taken) throw new ChannelError('CHANNEL_NAME_TAKEN', { name });
  }

  // ---- 定義の変化の知らせ。ここで書いた物も、ほかのホストが書いた物も、写しの変化から出す
  let announcing = Promise.resolve();
  let cleaning = Promise.resolve();
  function announce(workspaceId, marks) {
    // 消されたかは、合図が来たこの時に見る。順番を待つ間に保存先が替わると、替えた先に無いだけの物と区別できない
    const isRemoved = (id) => places.isRemoved(workspaceId, 'channel', id);
    const removed = new Set((marks ?? []).filter(({ kind, id }) => kind === 'channel' && isRemoved(id)).map(({ id }) => id));
    announcing = announcing.then(async () => {
      if (!marks) return emit({ type: 'channelsChanged' });
      for (const { kind, id } of marks) {
        if (kind !== 'channel') continue;
        const channel = await store.channel(id);
        emit({ type: 'channelsChanged', ...(channel ? { channel } : removed.has(id) ? { removed: id } : {}) });
        if (channel || deleting.has(id) || !removed.has(id)) continue;
        // 組織の物は、手元の投稿を残す
        if (workspaceId === null) cleanUpGone(id); else if (isRemoved(id)) await store.setCwd(id, null);
      }
    }).catch((e) => console.error('  channels: 変化の知らせに失敗:', String(e?.message ?? e)));
  }
  const unwatch = readOnly ? () => {} : places.onChange(announce);
  /** このホストに残っている、消されたチャンネルの会話・スレッド・投稿・既読を消す。isRemoved が偽になったら、そこで止める */
  async function cleanUp(channelId, isRemoved) {
    const steps = [() => hooks.deletingChannel?.(channelId, isRemoved), () => threadStore.removeChannel(channelId), () => personReads.removeChannel(channelId), () => store.forget(channelId)];
    for (const step of steps) {
      if (!isRemoved()) return;
      await step();
    }
  }
  /** ほかで消された、個人のチャンネルの片付け。今の保存先に消された印がある間だけ進める。途中で失敗したら（会話が動いている・終了した）、次の起動でやり直す */
  function cleanUpGone(channelId) {
    const isRemoved = () => places.isRemoved(null, 'channel', channelId);
    cleaning = cleaning.then(async () => {
      if (!isRemoved()) return;
      await store.markGone(channelId);
      await cleanUp(channelId, isRemoved);
    })
      .catch((e) => console.error('  channels: 消されたチャンネルの片付けに失敗:', channelId, String(e?.message ?? e)));
  }

  /** 定義を書く。make は store.put と同じ。知らせを出し終えてから返す */
  async function putChannel(workspaceId, make) {
    const saved = await store.put(workspaceId, make);
    await announcing;
    return saved;
  }
  async function patchChannel(channelId, fn) {
    const { workspaceId = null } = await need(channelId);
    return putChannel(workspaceId, (channels) => {
      refuseDeleting(channelId);
      const channel = channels.find((c) => c.id === channelId);
      if (!channel) throw new ChannelError('CHANNEL_NOT_FOUND', { id: String(channelId) });
      return fn(channel);
    });
  }
  /** このホストでの作業フォルダーを変える。正本は変わらないので、知らせはここで出す */
  async function changeCwd(channelId, cwd) {
    refuseDeleting(channelId);
    await store.setCwd(channelId, cwd);
    const channel = await need(channelId);
    emit({ type: 'channelsChanged', channel });
    return channel;
  }
  /** 組織の物に書く people。ホストのオーナーも省かない（置き場はホストのオーナーを知らない） */
  const teamPeople = (uid, at) => [...new Set([hostUid(), uid])].filter(Boolean).map((who) => ({ uid: who, addedBy: uid, addedAt: at }));

  /** アーカイブにあるスレッド（根の投稿の id）。流れと検索から外す */
  const archivedIds = async (channel) => new Set((await threadStore.list(channel.id)).filter((th) => th.statusId === ARCHIVE_STATUS).map((th) => th.threadId));

  // ---- 作業中の投稿の更新は 1 秒に 1 回まで配る（先頭は即、続きは最後の 1 件）。確定した（working でない）更新は待たずに配る
  const edits = new Map(); // postId → { last: number, timer, event }
  function emitEdit(channelId, post, extra = {}) {
    const slot = edits.get(post.id);
    const event = { type: 'channelPost', channelId, op: 'edit', post, ...extra };
    if (post.state !== 'working') {
      if (slot?.timer) { clearTimeout(slot.timer); timers.delete(slot.timer); }
      edits.delete(post.id);
      emit(event);
      return;
    }
    const t = now();
    if (!slot || t - slot.last >= WORKING_EDIT_INTERVAL_MS) {
      if (slot?.timer) { clearTimeout(slot.timer); timers.delete(slot.timer); }
      edits.set(post.id, { last: t, timer: null, event });
      emit(event);
      return;
    }
    slot.event = event;
    if (slot.timer) return;
    slot.timer = setTimeout(() => {
      timers.delete(slot.timer);
      slot.timer = null;
      slot.last = now();
      emit(slot.event);
    }, Math.max(0, WORKING_EDIT_INTERVAL_MS - (t - slot.last)));
    slot.timer.unref?.();
    timers.add(slot.timer);
  }
  /**
   * 返信の出来事に添える、そのスレッドの今の「最後の返事」（{ last }。無ければ null）。流れの要約の行は、これだけで替わる。
   * 書きかけは最後の返事に数えないので、作業中の更新には添えない（画面も描き直さない）
   */
  async function lastOf(channelId, post) {
    if (!post?.threadId || post.state === 'working') return {};
    return { last: summariesOf(await store.snapshot(channelId), [post.threadId])[post.threadId]?.last ?? null };
  }
  // 消した・取り下げた投稿の、間引いて待っている作業中の更新を捨てる（後から配られて画面に作業中の投稿が戻らないように）
  function dropEdit(postId) {
    const slot = edits.get(postId);
    if (slot?.timer) { clearTimeout(slot.timer); timers.delete(slot.timer); }
    edits.delete(postId);
  }

  // ---- 一時チャット: 今の Chats の会話の置き場。会話（session）はここに記録を持たず、bot に話しかけた投稿だけがここの投稿になる。
  // 実体は home: true の普通のチャンネル（kind は channel）。最初に bot へ話しかけたとき（投稿のとき）に作る。op の channelId 'home' はこれの id へ解く
  const findHome = async () => (await store.channels()).find((c) => c.home) ?? null;
  const ensureHome = () => putChannel(null, (channels) => {
    const t = now();
    return channels.find((c) => c.home)
      ?? { id: singleId('home'), kind: 'channel', home: true, name: HOME_NAME, purpose: '', members: [], memo: '', createdAt: t };
  });

  async function listedChannels(channelId) {
    if (!channelId) return store.channels();
    const channel = await store.channel(channelId);
    return channel ? [channel] : [];
  }

  async function channelReads(viewer, channelId) {
    const [channels, ownerReads, threads] = await Promise.all([
      listedChannels(channelId),
      channelId ? store.readState(channelId).then(state => ({ [channelId]: state })) : store.allReadStates(),
      threadStore.list(channelId),
    ]);
    // 既読: オーナーは host.json の reads と channel_threads.read_at、ほかの人はその人の表（行が無ければ招かれた時から）
    const personal = viewer.person ? personReads.allOf(viewer.person) : null;
    const threadReads = personal
      ? new Map(Object.entries(personal.threads ?? {}))
      : new Map(threads.map((th) => [threadKey(th.channelId, th.threadId), th.readAt ?? 0]));
    function unreadOf(channel) {
      let read;
      if (personal) {
        const floor = personReadFloor(channel, viewer.person);
        const own = personal.channels?.[channel.id];
        read = { readAt: Math.max(floor, own?.readAt ?? 0), mentionAt: Math.max(floor, own?.mentionAt ?? 0), legacyThreadReadAt: floor };
      } else read = { readAt: 0, mentionAt: 0, ...ownerReads[channel.id] };
      return (post) => {
        // 最初の投稿は投稿一覧でもスレッドでも読める。返信には一覧の既読を引き継いだ時点だけを使う。
        const threadAt = threadReads.get(threadKey(channel.id, post.threadId ?? post.id)) ?? 0;
        const seen = Math.max(threadAt, post.threadId ? read.legacyThreadReadAt ?? read.readAt : read.readAt);
        const mentionAt = post.threadId ? seen : Math.max(threadAt, read.mentionAt);
        return {
          unread: post.at > seen || isUnreadCompletion(post.completedAt, seen),
          mention: post.at > mentionAt && post.mentions?.includes(viewer.mentionKey),
        };
      };
    }
    return { channels, threads, unreadOf };
  }

  /**
   * 投稿の並びをスレッドにまとめる。返信か状態を持つ根と、進行中の通話の開始の投稿だけ。返信も状態も無い根は、alsoRoot が真の物も入れる。
   * newsAt は最後の返信か完了（既読がこれより前なら未読。返信が無ければ 0）
   */
  function threadsIn(posts, stateOf, alsoRoot = () => false) {
    const repliesOf = new Map();
    for (const p of posts) {
      if (p.deletedAt || !p.threadId) continue;
      const list = repliesOf.get(p.threadId);
      if (list) list.push(p); else repliesOf.set(p.threadId, [p]);
    }
    const out = [];
    for (const root of posts) {
      if (root.threadId !== null || root.deletedAt || root.withdrawnAt) continue;
      const th = stateOf(root.id) ?? null;
      const replies = repliesOf.get(root.id) ?? [];
      // 進行中のチャンネルの通話の開始の投稿（終了の知らせが付くまで）は、返信が無くても通話のスレッドとして出す
      const liveCall = root.author?.kind === 'system' && root.notice?.kind === 'callStarted' && root.notice.room?.kind === 'channel' && !root.callEnd;
      if (!replies.length && !th && !liveCall && !alsoRoot(root)) continue;
      let repliedAt = 0, completedAt = 0;
      for (const p of replies) {
        repliedAt = Math.max(repliedAt, p.at);
        completedAt = Math.max(completedAt, p.completedAt ?? 0);
      }
      out.push({ root, th, replies, count: replies.length, lastAt: Math.max(root.at, repliedAt), completedAt, newsAt: Math.max(repliedAt, completedAt) });
    }
    return out;
  }

  const service = {
    directPeople: store.directPeople,
    // 移行の件数は今の一覧に出ていない組についても調べる。本文は返さない。
    async localRoots(channels, owns) {
      const counts = new Map();
      for (const channel of channels) {
        if (channel.archivedAt) continue;
        const posts = await store.snapshot(channel.id, owns);
        const states = new Map((await threadStore.list(channel.id, owns)).map(t => [t.threadId, t]));
        const viewer = viewerOf();
        const count = threadsIn(posts, id => states.get(id), post => !viewer.self(post, channel)).length;
        if (count) counts.set(channel.id, count);
      }
      return counts;
    },
    idNow,
    /** このホストのスレッドを、チャンネル from から to へ付け替える。rewrite が、投稿と表の保存を書き換える */
    adopt: (from, to, rewrite) => store.rewrite([from, to], () => threadStore.rewrite(async () => {
      await rewrite();
      adopted.delete(to);   // 前に逆へ付け替えていても、今の行き先は to
      adopted.set(from, to);
    })),
    async openDirect({ workspaceId, people }) {
      if (!workspaceId || people?.length !== 2 || !people.every(p => p.uid) || people[0].uid === people[1].uid) throw invalid('invalid pair');
      return putChannel(workspaceId, (channels) => {
        const t = now();
        return channels.find((c) => c.kind === 'direct' && people.every(({ uid }) => c.people.some((p) => p.uid === uid)))
          ?? { id: singleId('direct', ...people.map(({ uid }) => uid).sort()), kind: 'direct', name: 'DM', purpose: '', members: [], memo: '',
            people: people.map(({ uid, name }) => ({ uid, name, addedAt: t, addedBy: people[0].uid })), createdAt: t };
      });
    },
    dir, emit, hooks, now,
    /** 一時チャットのチャンネル（無ければ作る） */
    ensureHome,
    /** 一時チャットのチャンネル（無ければ null） */
    home: findHome,
    async start() {
      await store.channels(); await threadStore.load();
      if (readOnly) return;
      // 片付けの途中で終わった続き。保存先が替わっていて、そこに今ある物なら、片付けない
      for (const id of await store.gone()) if (await store.channel(id)) await store.markGone(id, false); else cleanUpGone(id);
    },
    stop() { unwatch(); for (const timer of timers) clearTimeout(timer); timers.clear(); edits.clear(); },
    /** stop に加えて、スレッドの状態の DB の接続を離す（データ置き場を消す前。テストの後片付け用） */
    async close() { this.stop(); await announcing; await cleaning; await threadStore.close(); personReads.close(); },

    async list({ uid, channelId, metadataOnly } = {}) {
      const viewer = viewerOf(uid);
      if (metadataOnly) return listedChannels(channelId);
      const { channels, threads, unreadOf } = await channelReads(viewer, channelId);
      return Promise.all(channels.map(async (channel) => {
        const check = unreadOf(channel);
        const unreadThreads = new Set();
        const unreadRoots = new Set();
        let unreadPosts = 0, directUnread = 0, mentions = 0;
        for (const p of await store.snapshot(channel.id)) {
          if (p.deletedAt || viewer.self(p, channel)) continue;
          const state = check(p);
          if (state.unread) {
            if (channel.home) unreadPosts++;
            else unreadRoots.add(p.threadId ?? p.id);
            if (!p.threadId) directUnread++;
            else unreadThreads.add(p.threadId);
          }
          if (state.mention) mentions++;
        }
        const homeUnread = new Map();
        if (channel.home) {
          const statuses = new Map(threads.filter(t => t.channelId === channel.id).map(t => [t.threadId, t.status]));
          for (const id of unreadThreads) {
            const status = statuses.get(id) ?? '';
            homeUnread.set(status, (homeUnread.get(status) ?? 0) + 1);
          }
        }
        return { ...channel, unread: channel.home ? unreadPosts : unreadRoots.size, directUnread,
          unreadThreads: unreadThreads.size, ...(channel.home && { homeUnread: [...homeUnread] }), mentions, threadsWorking: threads.filter((t) => t.channelId === channel.id && t.state === 'working').length };
      }));
    },
    async hasBotHistory(builtInIds) {
      const channels = await store.channels();
      if (channels.some(channel => channel.kind === 'channel' && !channel.home)) return true;
      const builtIn = new Set(builtInIds);
      const isUserBot = (id) => id && !builtIn.has(id) && isBotMention(id);
      for (const channel of channels.filter(channel => channel.home)) {
        const posts = await store.snapshot(channel.id);
        if (posts.some(post => isUserBot(post.turn?.botId) || isUserBot(post.author?.botId) ||
          isUserBot(post.to) || post.mentions?.some(isUserBot))) return true;
      }
      return false;
    },
    get: ({ channelId }) => need(channelId),
    /** チャンネルの持ち主のワークスペース（個人は null。無いチャンネルは undefined）。関所が「ほかのワークスペースのチャンネル」を断るのに使う */
    async workspaceOf(channelId) {
      const channel = typeof channelId === 'string' ? await store.channel(channelId) : null;
      return channel ? storedWorkspace(channel.workspaceId) : undefined;
    },
    async saveDraft(channelId, save) {
      const channel = await store.channel(channelId);
      return channel && !deleting.has(channelId) ? save() : null;
    },
    // 通話ホスト専用。中断後も開始投稿と返信を照合し、足りない書き込みだけを行う。
    lastBot: store.lastBot,
    callHistory: channelId => store.snapshot(channelId),
    async writeCallNotice({ channelId, threadId, text, notice }) {
      Notice.parse(notice);
      const all = await store.snapshot(channelId);
      const existing = all.find(p => p.author.kind === 'system' && p.notice?.call === notice.call && p.notice.kind === notice.kind);
      const root = notice.kind === 'callEnded' && all.find(p => p.id === notice.startId && p.notice?.call === notice.call);
      if (root?.notice?.room?.kind === 'channel' && !root.callEnd && !root.deletedAt) {
        const saved = await store.append(channelId, { op: 'edit', id: root.id, at: now(), callEnd: notice });
        if (saved) emitEdit(channelId, saved);
      }
      return existing ?? service.post({ channelId, threadId, text, notice }, { kind: 'system' });
    },

    async getPost({ channelId, postId }) {
      await need(channelId);
      return clone((await store.snapshot(channelId)).find((p) => p.id === postId) ?? null);
    },

    async nextActionContext({ channelId, threadId }) {
      const channel = await need(channelId);
      if (channel.archivedAt || !threadId) return null;
      const all = await store.snapshot(channelId);
      if (!all.some((p) => p.id === threadId && !p.threadId && !p.deletedAt && !p.withdrawnAt)) return null;
      const posts = all.filter((p) => p.id === threadId || p.threadId === threadId);
      return { posts, latestHuman: posts.findLast((p) => p.author?.kind === 'human') };
    },

    async read({ channelId, threadId, before, after, around, uid, limit = LIMITS.readDefault, channelFeed = false, feedThrough }) {
      const channel = await need(channelId);
      const max = Math.min(Math.max(1, Math.floor(limit) || LIMITS.readDefault), LIMITS.readMax);
      const all = await store.snapshot(channelId);
      // 返信の id で場所を指されたら、その投稿があるスレッドを返す（前の版の DM の投稿へのリンク・知らせは、集めた先のスレッドを知らない）
      const rootIdOf = (id) => all.find((p) => p.id === id)?.threadId ?? id;
      if (threadId) {
        const asked = threadId;
        threadId = rootIdOf(asked);
        if (threadId !== asked && !before && !after) around ??= asked;
        const root = all.find((p) => p.id === threadId && p.threadId === null);
        if (!root) throw new ChannelError('POST_NOT_FOUND', { id: String(threadId) });
        const replies = all.filter((p) => p.threadId === threadId);
        const { page, nextBefore, nextAfter } = postWindow(replies, max,
          { before, after, around: around === threadId ? replies[0]?.id : around });
        // 返信（answerTo）の引用の材料: 元の投稿が読み込んだ範囲より前にあっても、投稿者・書き出し・消えたかを描けるように返す。
        // キーは元の投稿の id（同じ投稿を指す返信が何件あっても 1 つ）
        const targets = new Set(page.map((p) => p.answerTo).filter(Boolean));
        const originals = new Map([root, ...replies].filter((p) => targets.has(p.id)).map((p) => [p.id, p]));
        const quotes = Object.fromEntries([...targets].map((id) => [id, quoteInfoOf(id, originals.get(id))]));
        // 続きのページでは、初回に渡した親・状態・分岐を送り直さない。
        if (before || after) return { posts: clone(page), threads: [], summaries: {}, nextBefore, nextAfter, quotes };
        const thread = (await threadStore.get(channelId, threadId)) ?? emptyThread(channelId, threadId, now());
        const titleBots = await bots();
        const shownThread = { ...thread, autoTitle: autoTitle(root, titleBots) };
        // 中断の確認に必要な派生先だけを返す。ほかのスレッドの題や状態は不要。
        const derived = [];
        {
          const children = new Map();
          for (const th of await threadStore.list(channelId)) {
            if (th.origin?.channelId !== channelId) continue;
            const parent = th.origin.threadId;
            if (!children.has(parent)) children.set(parent, []);
            children.get(parent).push(th);
          }
          const seen = new Set([threadId]);
          for (const parent of seen) for (const th of children.get(parent) ?? []) {
            if (seen.has(th.threadId)) continue;
            seen.add(th.threadId);
            derived.push({ channelId, threadId: th.threadId, origin: { channelId, threadId: parent }, sessions: clone(th.sessions ?? {}) });
          }
        }
        const branches = await branchSummaryOf({ channelId, all, root, titleBots });
        return { posts: clone([root, ...page]), threads: [shownThread], summaries: {}, nextBefore, nextAfter, derived, quotes, branches };
      }
      if (around) around = rootIdOf(around);
      const feed = all.filter((p) => p.threadId === null);
      const end = before === undefined ? feed.length : feed.findIndex((p) => p.id === before);
      if (before !== undefined && end < 0) throw new ChannelError('POST_NOT_FOUND', { id: String(before) });
      const archive = channelFeed && usesStatusSet(channel) ? await archivedIds(channel) : new Set();
      const visible = (post) => !archive.has(post.id);
      // Resolve cursors in the complete timeline so an archived boundary still works.
      const through = channelFeed && before === undefined && typeof feedThrough === 'string' ? feed.findIndex((p) => p.id === feedThrough) : -1;
      const inRange = feed.slice(Math.max(0, through), end).filter(visible);
      const refresh = channelFeed && before === undefined && (feedThrough === null || through >= 0);
      const archivedTarget = around && archive.has(around);
      const window = !archivedTarget && (after || around) ? postWindow(feed.filter(visible), max, { after, around }) : null;
      const page = window?.page ?? inRange.slice(-max);
      const nextBefore = window ? window.nextBefore : refresh && inRange.length <= max
        ? (through > 0 && feed.slice(0, through).some(visible) ? feed[through].id : null)
        : (inRange.length > max ? page[0].id : null);
      const ids = new Set(page.map((p) => p.id));
      const threads = (await threadStore.list(channelId)).filter((th) => ids.has(th.threadId) || (archivedTarget && th.threadId === around));
      const rows = channelFeed && ids.size
        ? (await service.threadIndex({ channelId, rootIds: [...ids], everyRoot: true, uid })).threads : [];
      return { posts: clone(page), threads, summaries: summariesOf(all, ids), nextBefore, nextAfter: window?.nextAfter ?? null, rows };
    },

    async resolvedThreadTitle(root) {
      const thread = await threadStore.get(root.channelId, root.id);
      return thread?.title || autoTitle(root, await bots());
    },

    /**
     * スレッドの索引（脇の 2 つの並べ方の材料）。チャンネル（DM も。アーカイブを除く。channelId を渡せばそのチャンネルだけ）ごとに、
     * 返信があるか状態を持つ根を、最後の動きの新しい順に perChannel 件。total はそのチャンネルのスレッドの数
     */
    // visible: 持ち主のワークスペースを欄にしたチャンネルを受け、見せてよいかを返す（呼び出し側のワークスペースへ狭める）。省けば全部
    // everyRoot: 返信も状態も無い根の投稿も載せる（ボードは流れの投稿をすべてカードにする。channelId と使う）
    // includeArchived: false でアーカイブ（statusId 'archive'）のスレッドを件数で切る前に除く。totals も除いた後の数。省けば従来どおり含める
    // statusId: その状態（'' = 状態なし・'archive' = アーカイブ）だけを返す。ページと totals は絞った後の数。statusTotals はページで切る前の状態ごとの数
    // uid: オーナー以外の人（第 2 段 A4）。行の unread をその人の既読で決める（無ければオーナーの既読）
    async threadIndex({ channelId, perChannel = THREADS_PER_CHANNEL, offset = 0, rootIds, homeOnly, everyRoot = false, includeArchived = true, statusId, uid } = {}, { visible } = {}) {
      if (channelId) await need(channelId);
      const selected = rootIds && new Set(rootIds.slice(0, LIMITS.readMax));
      const person = otherPerson(uid);
      const personal = person ? personReads.allOf(person) : null;
      const [reads, states, titleBots] = await Promise.all([store.allReadStates(), threadStore.list(), bots()]);
      const channels = (await store.channels())
        .filter(c => !homeOnly || c.home)
        .filter((c) => (channelId ? c.id === channelId : !c.archivedAt))
        .filter((c) => !visible || visible(c));
      const byKey = new Map(states.map((th) => [threadKey(th.channelId, th.threadId), th]));
      const per = Math.min(Math.max(1, Math.floor(perChannel) || THREADS_PER_CHANNEL), THREADS_PER_CHANNEL_MAX);
      const threads = [], totals = {}, statusTotals = {};
      // システムの知らせ（Pleiad の投稿）はスレッドにしない
      const alsoRoot = root => everyRoot && Boolean(channelId) && root.author?.kind !== 'system';
      for (const channel of channels) {
        const all_ = await store.snapshot(channel.id);
        const statusful = usesStatusSet(channel);
        const set = channel.threadStatuses ?? [];
        const channelRead = personal ? personReadFloor(channel, person) : reads[channel.id]?.legacyThreadReadAt ?? reads[channel.id]?.readAt ?? 0;
        const threadReadOf = (th, rootId) => (personal ? personal.threads?.[threadKey(channel.id, rootId)] ?? 0 : th?.readAt ?? 0);
        const rows = [];
        for (const { root, th, count, lastAt, completedAt, newsAt } of threadsIn(all_, id => byKey.get(threadKey(channel.id, id)), alsoRoot)) {
          if (selected && !selected.has(root.id)) continue;
          const readAt = Math.max(channelRead, threadReadOf(th, root.id));
          // autoTitle: 根の投稿の 1 行目から作る題。流れの投稿の下は、題がこれと違うときだけ題を出す（web/channels/foot-title.mjs）
          const auto = autoTitle(root, titleBots);
          rows.push({
            channelId: channel.id, threadId: root.id, title: th?.title || auto, autoTitle: auto, rootAt: root.at, lastAt, count,
            unread: newsAt > readAt, state: th?.state ?? 'idle', ...(th?.live ? { live: clone(th.live) } : {}),
            // 一時チャットのスレッドはチャットと同じ状態の名前（status）、チャンネルのスレッドはそのチャンネルの状態の組の id（statusId。'' = 状態なし）
            ...(statusful
              ? { statusId: statusIdOf(th, set), ...(th?.statusId === ARCHIVE_STATUS ? { restoreTo: restoreTargetOf(th, set) } : {}) }
              : (th?.status ? { status: th.status } : {})),
            // ボードの並び（最後の動き = 返信・完了・状態を変えた時刻の新しい方）・最初の作業場所
            activeAt: Math.max(lastAt, completedAt, th?.statusAt ?? 0),
            ...(typeof th?.initialCwd === 'string' && th.initialCwd ? { cwd: th.initialCwd } : {}),
            bots: Object.keys(th?.sessions ?? {}), ...(th?.origin ? { origin: clone(th.origin) } : {}),
            ...(th?.stopped ? { stopped: true } : {}),
            // 分けたスレッド（枝）の元・bot ごとの会話（脇の行の「枝」の札・作業フォルダーのコピー）
            ...(root.branchOf ? { branchOf: clone(root.branchOf) } : {}), sessions: clone(th?.sessions ?? {}),
            ...(th?.sessionPredecessors ? { sessionPredecessors: clone(th.sessionPredecessors) } : {}),
          });
        }
        rows.sort((a, b) => b.activeAt - a.activeAt);
        const counts = {};
        for (const row of rows) {
          const id = row.statusId ?? '';
          counts[id] = (counts[id] ?? 0) + 1;
        }
        statusTotals[channel.id] = counts;
        const included = includeArchived ? rows : rows.filter((row) => row.statusId !== ARCHIVE_STATUS);
        const filtered = statusId === undefined ? included : included.filter((row) => (row.statusId ?? '') === statusId);
        totals[channel.id] = filtered.length;
        threads.push(...(selected ? filtered : filtered.slice(offset, offset + per)));
      }
      const nextOffset = !selected && Object.values(totals).some(n => n > offset + per) ? offset + per : null;
      return { threads, totals, statusTotals, nextOffset };
    },

    /**
     * 一覧の行（core/rows/place.mjs）の元。見えるチャンネル（visible は threadIndex と同じ形を受ける。省けば個人の物）のスレッドを、
     * チャンネルの id ごとに全部返す。channelIds を渡せばそのチャンネルだけ。uid を渡せばその人の既読と @ で返す。アーカイブしたチャンネルは返さない。
     * 自分以外が書いた根の投稿（Pleiad の知らせも）は、返信も状態も無くても返す。返信の無い間は、その投稿が新しい動き（newsAt）で、既読は投稿一覧の未読（list）と同じ位置
     */
    async threadRows(channelIds = null, { visible = channel => !channel.workspaceId, uid } = {}) {
      const [reads, states, titleBots, all] = await Promise.all([store.allReadStates(), threadStore.list(), bots(), store.channels()]);
      const byKey = new Map(states.map((th) => [threadKey(th.channelId, th.threadId), th]));
      const viewer = viewerOf(uid);
      const personal = viewer.person ? personReads.allOf(viewer.person) : null;
      const out = new Map();
      for (const channel of all) {
        if (channel.archivedAt || (channelIds && !channelIds.has(channel.id)) || !visible(channel)) continue;
        const set = channel.threadStatuses ?? null;
        const channelRead = personal ? personReadFloor(channel, viewer.person) : reads[channel.id]?.legacyThreadReadAt ?? reads[channel.id]?.readAt ?? 0;
        const feedRead = personal ? Math.max(channelRead, personal.channels?.[channel.id]?.readAt ?? 0) : reads[channel.id]?.readAt ?? 0;
        const fromOther = post => !viewer.self(post, channel);
        out.set(channel.id, threadsIn(await store.snapshot(channel.id), id => byKey.get(threadKey(channel.id, id)), fromOther).map(({ root, th, replies, count, lastAt, newsAt }) => {
          const statusId = set ? statusIdOf(th, set) : '';
          const botIds = new Set(Object.keys(th?.sessions ?? {}));
          const openCalls = new Set();
          let mentionAt = 0;
          for (const p of [root, ...replies]) {
            if (p.author?.kind === 'bot') { botIds.delete(p.author.botId); botIds.add(p.author.botId); }
            if (p.mentions?.includes(viewer.mentionKey) && !viewer.self(p, channel)) mentionAt = Math.max(mentionAt, p.at);
            if (p.notice?.kind === 'callStarted' && !p.callEnd) openCalls.add(p.notice.call);
            if (p.notice?.kind === 'callEnded') openCalls.delete(p.notice.call);
          }
          return {
            channelId: channel.id, threadId: root.id, title: th?.title || autoTitle(root, titleBots),
            status: (set ? statusId === ARCHIVE_STATUS ? ARCHIVE_STATUS : set.find((s) => s.id === statusId)?.name : th?.status) || null,
            createdAt: root.at, activityAt: lastAt, newsAt: (count || !fromOther(root) ? newsAt : Math.max(root.at, root.completedAt ?? 0)) || null, count, botIds: [...botIds], mentionAt: mentionAt || null,
            readAt: Math.max(count ? channelRead : feedRead, (personal ? personal.threads?.[threadKey(channel.id, root.id)] : th?.readAt) ?? 0), cwd: th?.initialCwd || null,
            state: th?.state, live: th?.live, sessions: th?.sessions, failed: Boolean(th?.stopped) || th?.state === 'failed', calling: openCalls.size > 0,
            ...(th?.sessionPredecessors ? { sessionPredecessors: th.sessionPredecessors } : {}),
          };
        }));
      }
      return out;
    },

    /** スレッドの題を付ける・外す（空にすると根の投稿の最初の行に戻る）。根の投稿は変えない */
    async setThreadTitle({ channelId, threadId, title }, _author) {
      const root = await needPost(channelId, threadId);
      if (root.threadId !== null) throw new ChannelError('POST_NOT_FOUND', { id: String(threadId) });
      const thread = await threadStore.update(channelId, threadId, { title: title ? String(title) : null });
      emitThread(thread);
      return { channelId, threadId, title: thread.title || autoTitle(root, await bots()) };
    },

    /**
     * スレッドの状態を付ける・外す。一時チャットのスレッドはチャットと同じ状態の名前（status。空で外す）。
     * チャンネルのスレッドはそのチャンネルの状態の組: statusId（組の id・'archive'・'' = 状態なし）か、status（名前。組に無ければ作る。
     * 「アーカイブ」「状態なし」の名前は固定の 2 つ）。アーカイブへ移すと前の状態を覚え（prevStatusId）、状態を変えた時刻（statusAt）を残す
     */
    async setThreadStatus({ channelId, threadId, status, statusId }, _author) {
      const channel = await need(channelId);
      const root = await needPost(channelId, threadId);
      if (root.threadId !== null) throw new ChannelError('POST_NOT_FOUND', { id: String(threadId) });
      if (!usesStatusSet(channel)) {
        const thread = await threadStore.update(channelId, threadId, { status: status ? String(status) : null });
        emitThread(thread);
        return { channelId, threadId, status: thread.status ?? '' };
      }
      if (channel.archivedAt) throw new ChannelError('CHANNEL_ARCHIVED', { id: channel.id });
      let set = channel.threadStatuses;
      let target;
      if (statusId !== undefined && statusId !== null) {
        target = statusId === 'none' ? '' : String(statusId);
        if (target && target !== ARCHIVE_STATUS && !set.some((s) => s.id === target)) throw invalid('status not found');
      } else {
        const name = String(status ?? '').replace(/\s+/g, ' ').trim();
        if (!name) target = '';
        else if (['アーカイブ', 'archive', 'archived'].some((n) => sameStatusName(n, name))) target = ARCHIVE_STATUS; // i18n-ignore: 名前の突き合わせ
        else if (isReservedStatusName(name)) target = '';
        else {
          target = set.find((s) => sameStatusName(s.name, name))?.id;
          if (!target) {
            const made = await this.organizeThreads({ channelId, action: 'createStatus', name });
            set = made.threadStatuses;
            target = made.changed.status.id;
          }
        }
      }
      const thread = await threadStore.update(channelId, threadId, (cur) => {
        const current = statusIdOf(cur, set);
        if (current === target) return {};
        // 前の版の状態の名前（status）は読み替えた後は読まないので外す
        return { statusId: target || null, prevStatusId: target === ARCHIVE_STATUS ? current || null : null, statusAt: now(), status: null };
      });
      emitThread(thread);
      const id = statusIdOf(thread, set);
      return { channelId, threadId, statusId: id, status: id === ARCHIVE_STATUS ? ARCHIVE_STATUS : set.find((s) => s.id === id)?.name ?? '' };
    },

    /**
     * スレッドの状態の組（チャンネルに 1 組。ほかのチャンネルの組は変えない）と、スレッドの状態を変える。返り: そのチャンネル（threadStatuses 付き）と changed: { status?, removed? }。
     *   createStatus { name, icon?, beforeId? }・renameStatus { statusId, name }・setStatusIcon { statusId, icon }・moveStatus { statusId, beforeId }
     *   deleteStatus { statusId } … その状態のスレッドは状態なしへ。changed.removed: { status, index, threads }（restoreStatus へそのまま渡すと戻る）
     *   restoreStatus { status, index, threads } … 消した状態を同じ id・位置へ戻し、まだ状態なしのままのスレッドを戻す
     *   moveThread { threadId, statusId }（'' = 状態なし・'archive'）・restoreThread { threadId } … アーカイブから前の状態へ
     * 前の版の名前（createFolder・renameFolder・moveFolder と folderId。'root' = 状態なし）も同じ意味で受ける
     */
    async organizeThreads({ channelId, action, folderId, statusId, name, icon, threadId, beforeId, status, index, threads }) {
      const channel = await need(channelId);
      if (!usesStatusSet(channel) || channel.archivedAt) throw invalid('channel cannot be organized');
      const id = statusId ?? folderId;
      const act = { createFolder: 'createStatus', renameFolder: 'renameStatus', moveFolder: 'moveStatus' }[action] ?? action;
      if (act === 'moveThread' || act === 'restoreThread') {
        let target = id === 'root' || id == null ? '' : id;
        if (act === 'restoreThread') {
          const th = await threadStore.get(channelId, threadId);
          if (th?.statusId !== ARCHIVE_STATUS) return { ...channel, changed: {} };
          target = restoreTargetOf(th, channel.threadStatuses);
        }
        await this.setThreadStatus({ channelId, threadId, statusId: target });
        return { ...await need(channelId), changed: {} };
      }
      let outcome;
      let saved;
      try {
        saved = await patchChannel(channelId, (c) => {
          outcome = applyStatusAction(c.threadStatuses, act, { statusId: id, name, icon, beforeId, status, index });
          return { ...c, threadStatuses: outcome.set };
        });
      } catch (e) {
        if (e?.invalidDetail) throw invalid(e.invalidDetail);
        throw e;
      }
      const changed = outcome.status ? { status: outcome.status } : {};
      if (act === 'deleteStatus') {
        // 消した状態のこのチャンネルのスレッドは状態なしへ（元に戻すときに戻せるよう、どのスレッドかを返す）
        const moved = [];
        for (const th of await threadStore.list(channel.id)) {
          if (th.statusId !== outcome.removed.status.id) continue;
          emitThread(await threadStore.update(channel.id, th.threadId, { statusId: null }));
          moved.push({ channelId: channel.id, threadId: th.threadId });
        }
        changed.removed = { ...outcome.removed, threads: moved };
      } else if (act === 'restoreStatus' && Array.isArray(threads)) {
        for (const t of threads) {
          if (t?.channelId !== channel.id || typeof t.threadId !== 'string') continue;
          const th = await threadStore.get(channel.id, t.threadId);
          if (!th || th.statusId) continue;
          emitThread(await threadStore.update(channel.id, t.threadId, { statusId: outcome.status.id }));
        }
      }
      return { ...saved, changed };
    },

    async search({ query, channelId, limit = LIMITS.searchDefault }, { visible, masker = null } = {}) {
      const q = foldName(query).trim();
      if (!q) return { hits: [] };
      const max = Math.min(Math.max(1, Math.floor(limit) || LIMITS.searchDefault), LIMITS.searchMax);
      if (channelId) await need(channelId);
      const channels = (await store.channels()).filter((c) => (!channelId || c.id === channelId) && (!visible || visible(c)));
      const hits = [];
      for (const channel of channels) {
        const archive = usesStatusSet(channel) ? await archivedIds(channel) : new Set();
        for (const p of await store.snapshot(channel.id)) {
          if (p.deletedAt || !p.text) continue;
          // 抜粋は切る前に秘密の値を伏せる（切れ目にまたがる値の前半を残さない）
          const text = masker ? masker.json(p.text) : beforeCut(p.text);
          const at = foldName(text).indexOf(q);
          if (at < 0) continue;
          const from = Math.max(0, at - 40);
          const snippet = `${from > 0 ? '…' : ''}${text.slice(from, at + q.length + 80)}${at + q.length + 80 < text.length ? '…' : ''}`;
          hits.push({ channelId: channel.id, channelName: channel.name, postId: p.id, threadId: p.threadId ?? (archive.has(p.id) ? p.id : null), author: clone(p.author), at: p.at, snippet });
        }
      }
      return { hits: hits.sort((a, b) => b.at - a.at).slice(0, max) };
    },

    // workspaceId: 作るチャンネルの持ち主のワークスペース（個人・省略は欄なし）。メンバーはそのワークスペースの bot だけ
    async create({ name, purpose = '', cwd = null, members = [], workspaceId = null }, author) {
      await hooks.requireEnabled?.();
      const n = normalizeChannelName(name);
      if (typeof purpose !== 'string' || purpose.length > LIMITS.purpose) throw invalid(`purpose is longer than ${LIMITS.purpose} characters`);
      const folder = checkCwd(cwd);
      const ids = validateMembers(members);
      await checkMembers(ids, workspaceId);
      await checkNameFree(n);
      await hooks.requireEnabled?.();
      const t = now();
      // 作った人（人が作ったときだけ。uid が分からなければ書かない = オーナー）
      const createdBy = humanUid(stampAuthor(author)) ?? (workspaceId ? hostUid() : null);
      const channel = { id: newId('channel', t), kind: 'channel', name: n, purpose, members: ids, memo: '', ...(createdBy ? { createdBy } : {}),
        ...(workspaceId ? { people: teamPeople(createdBy, t) } : {}), threadStatuses: [], createdAt: t };
      const made = await putChannel(workspaceId, () => channel);
      return folder ? changeCwd(made.id, folder) : made;
    },
    async createDm({ bot }) {
      if (!bot?.id) throw invalid('bot is required');
      return putChannel(storedWorkspace(bot.workspaceId), (channels) => {
        const existing = channels.find((c) => c.kind === 'dm' && c.botId === bot.id);
        if (existing) return existing.name === bot.name ? existing : { ...existing, name: bot.name };
        const t = now();
        const createdBy = bot.workspaceId ? bot.dmCreatorUid ?? hostUid() : null;
        return { id: singleId('dm', bot.id), kind: 'dm', name: bot.name, purpose: '', members: [bot.id], memo: '', botId: bot.id,
          ...(createdBy ? { createdBy, people: teamPeople(createdBy, t) } : {}), threadStatuses: [], createdAt: t };
      });
    },
    async update({ channelId, name, purpose, cwd, members, memo, notify, people }, author) {
      const channel = await need(channelId);
      if (channel.kind === 'direct') throw invalid('fixed participants');
      if (channel.home && name !== undefined) throw invalid('the Quick chats channel cannot be renamed');
      // DM にはメモ・通知の設定が無い（読む側は types.mjs の channelMemoOf・channelMuted で常に無いものとして扱う）。書いても効かないので断る
      if (channel.kind === 'dm' && (memo !== undefined || notify !== undefined)) throw invalid('a DM has no memo or notify setting');
      const patch = {};
      if (name !== undefined) {
        patch.name = channel.kind === 'dm' ? String(name).trim() : normalizeChannelName(name);
        if (!patch.name) throw invalid('name is empty');
        if (channel.kind === 'channel' && foldName(patch.name) !== foldName(channel.name)) await checkNameFree(patch.name, channel.id);
      }
      if (purpose !== undefined) { if (typeof purpose !== 'string' || purpose.length > LIMITS.purpose) throw invalid(`purpose is longer than ${LIMITS.purpose} characters`); patch.purpose = purpose; }
      if (memo !== undefined) { if (typeof memo !== 'string' || memo.length > LIMITS.memo) throw invalid(`memo is longer than ${LIMITS.memo} characters`); patch.memo = memo; }
      if (notify !== undefined) { if (typeof notify !== 'boolean') throw invalid('notify must be a boolean'); patch.notify = notify; }
      const folder = cwd === undefined ? channel.cwd : checkCwd(cwd);
      if (members !== undefined) { patch.members = validateMembers(members); await checkMembers(patch.members, channel.workspaceId); }
      if (people !== undefined) {
        if (channel.kind !== 'channel' || channel.home) throw invalid('people can be set only on a channel');
      }
      // 作業フォルダーだけなら、正本には書かない
      const saved = !Object.keys(patch).length && people === undefined ? channel : await patchChannel(channelId, (c) => {
        const next = { ...c, ...patch };
        if (people !== undefined) {
          // 同時に招かれた人も残す。normalizePeople は同じ uid の先頭の欄を残す。
          const rows = author?.kind === 'human' ? people : [...(c.people ?? []), ...people];
          try { next.people = normalizePeople(rows, { max: LIMITS.members + 1 }); } catch (e) { throw invalid(e.message); }
        }
        if (people !== undefined || members !== undefined) checkChannelCapacity(next.people, next.members, hostUid());
        return next;
      });
      return folder === channel.cwd ? saved : changeCwd(channelId, folder);
    },
    async archive({ channelId, on }, _author) {
      const channel = await need(channelId);
      if (channel.kind === 'direct') throw invalid('fixed participants');
      if (channel.home) throw invalid('the Quick chats channel cannot be archived');
      if (!on && channel.kind === 'channel') await checkNameFree(channel.name, channel.id);
      return patchChannel(channelId, (c) => {
        const next = { ...c };
        if (on) next.archivedAt = c.archivedAt ?? now(); else delete next.archivedAt;
        return next;
      });
    },

    async deleteChannel({ channelId }, author) {
      if (!isAuthor(author)) throw invalid('author is invalid');
      refuseDeleting(channelId);
      deleting.add(channelId);
      try {
        const { workspaceId = null, ...channel } = await need(channelId);
        if (channel.kind !== 'channel' || channel.home || !channel.archivedAt) {
          throw new ChannelError('CHANNEL_DELETE_REQUIRES_ARCHIVE', { id: channelId });
        }
        await hooks.refuseChannelDelete?.(channelId);
        // 正本から消せたのを見てから、このホストの物を片付ける（先に片付けると、つながらない・保存先が替わった時に、中身だけが失われる）
        await store.markGone(channelId);
        try { if (!await store.remove(channelId)) throw new ChannelError('CHANNEL_NOT_FOUND', { id: channelId }); } catch (e) { await store.markGone(channelId, false); throw e; }
        await announcing;
        await cleanUp(channelId, () => places.isRemoved(workspaceId, 'channel', channelId))
          .catch((e) => console.error('  channels: 消したチャンネルの片付けに失敗（次の起動でやり直す）:', channelId, String(e?.message ?? e)));
        return { channelId, deleted: true };
      } finally {
        deleting.delete(channelId);
      }
    },

    async post({ channelId, threadId = null, text, new: forceNew = false, state, presents, attachments, turn, taint, routine, mentions, hold, origin, bySession, to, clientId, waitId, failure, notice, answerTo, actorWorkspaceId, status, actorProofRef }, author) {
      await hooks.requirePost?.({ turn }, author);
      if (!isAuthor(author)) throw invalid('author is invalid');
      author = stampAuthor(author);
      const channel = await need(channelId);
      if (channel.archivedAt) throw new ChannelError('CHANNEL_ARCHIVED', { id: channel.id });
      const files = normalizeAttachments(attachments);
      checkText(text, { allowEmpty: (Array.isArray(presents) && presents.length > 0) || files.length > 0 });
      if (state !== undefined && !POST_STATES.includes(state)) throw invalid(`state must be one of ${POST_STATES.join(' / ')}`);
      // 宛先（入力欄の宛先のチップで選んだ bot。人の投稿だけ）。本文の @ が先に効き、@ が無いときの宛先になる
      if (to !== undefined && to !== null && !(author.kind === 'human' && typeof to === 'string' && to)) throw invalid('to must be a bot id on a human post');
      // bot との DM は、@ が無くてもその bot に届く（宛先のチップで選んだのと同じ。DM の宛先の決まりはここだけ）
      if (channel.kind === 'dm' && author.kind === 'human') to ??= channel.botId;
      if (answerTo !== undefined && !(author.kind === 'human' && typeof answerTo === 'string' && answerTo)) throw invalid('answerTo must be a post id on a human post');
      if (status !== undefined && !(author.kind === 'human' && threadId === null && typeof status === 'string' && status)) throw invalid('status must be a status name on a human post that starts a thread');
      const all = await store.snapshot(channelId);
      // 同じ clientId（入力欄が送るたびに作る id。応答が届かず送り直した・予定が送った）の人の投稿はもうある: 二重に投稿しない
      if (clientId !== undefined) {
        if (!(author.kind === 'human' && typeof clientId === 'string' && /^[a-zA-Z0-9:_-]{8,100}$/.test(clientId))) throw invalid('clientId must be 8-100 id characters on a human post');
        const known = [...all].reverse().find((p) => p.clientId === clientId);
        if (known) return clone(known);
      }
      // 会話が先にできていて、まだ始まっていないスレッド（心拍から bot が話しかける。core/bots/dispatch.mjs の handoff）: 最初の投稿が、その id で始まりになる
      const opens = threadId !== null && !all.some((p) => p.id === threadId) && Boolean((await threadStore.get(channelId, threadId))?.unopened);
      if (threadId !== null && !opens) {
        const root = all.find((p) => p.id === threadId);
        if (!root) throw new ChannelError('POST_NOT_FOUND', { id: String(threadId) });
        if (root.taint) taint = root.taint;
        if (root.threadId !== null) throw invalid('threadId must be the id of a post in the channel flow (a thread root)');
      }
      const targetPost = answerTo ? all.find((p) => p.id === answerTo && !p.deletedAt && !p.withdrawnAt) : null;
      if (answerTo) {
        if (!threadId || !targetPost || (targetPost.id !== threadId && targetPost.threadId !== threadId)) {
          throw invalid('answerTo must be a post in this thread');
        }
      }
      const direct = channel.kind === 'direct';
      const callNotice = direct && author.kind === 'system' && Notice.safeParse(notice).success;
      if (direct && !callNotice && (author.kind !== 'human' || to || !channel.people.some(p => p.uid === author.uid))) throw invalid('invalid direct message author or target');
      const peer = direct && channel.people.find(p => p.uid !== author.uid);
      const resolved = callNotice ? [] : direct ? [peer.uid === hostUid() ? YOU : personMention(peer.uid)] : mentions ?? await resolveMentions(text, author, channel, actorWorkspaceId);
      await hooks.requirePost?.({ turn }, author);

      // bot がターンの中で書く: 返事をターンの投稿に入れるかは、その会話のターンを持つ dispatch が決める（最初の 1 件だけ）。
      // hook が決めないときも、投稿元の会話が分かれば別の会話の作業中の投稿には触れない
      if (author.kind === 'bot' && !turn) {
        const claim = hooks.botPost?.({ channelId, threadId, botId: author.botId, sessionId: bySession ?? null });
        const fill = claim !== undefined ? claim.postId
          : forceNew ? null : [...all].reverse().find((p) => p.threadId === threadId && p.state === 'working' && p.turn?.botId === author.botId && (!bySession || p.turn.sessionId === bySession) && !p.deletedAt)?.id;
        if (fill) {
          const saved = await service.edit({ channelId, postId: fill, text, taint, ...(state !== undefined ? { state } : {}), ...(presents !== undefined ? { presents } : {}), ...(attachments !== undefined ? { attachments: files } : {}), mentions: resolved }, author);
          // ターンの投稿に入った返事も、新しい投稿と同じく posted へ渡す（@ をここで解く。extra.filled）。決めたのが dispatch でない置き換え（進捗）は渡さない
          if (claim !== undefined) {
            const extra = { filled: true, ...(Array.isArray(hold) ? { hold: [...hold], checked: true } : {}), ...(origin ? { origin: clone(origin) } : {}), ...(bySession ? { bySession } : {}) };
            await Promise.resolve().then(() => hooks.posted?.(clone(saved), clone(channel), extra)).catch((e) => console.error('  channels: posted の後処理に失敗:', String(e?.message ?? e)));
          }
          return saved;
        }
      }

      // 新しいスレッドは、このホストで始めてよいワークスペースだけ（Pleiad の知らせは始めた人が居ないので見ない）
      if ((threadId === null || opens) && author.kind !== 'system') await hooks.requireThreadHost?.(await service.workspaceOf(channelId), channel);
      const at = now();
      // 一時チャットで宛先に選んだ bot は、メンバーに足す（@ の候補・流れの頭の並びに出る）
      if (channel.home && to && !(channel.members ?? []).includes(to)) {
        if (!(await botsOf(channel, actorWorkspaceId)).some((b) => b.id === to)) throw invalid('to must be a bot id');
        await hooks.requirePost?.({ turn }, author);
        // 置き場につながらないなどで足せなくても、投稿は通す
        await patchChannel(channelId, (c) => (c.members.includes(to) ? c : { ...c, members: [...c.members, to] }))
          .catch((e) => console.error('  channels: 一時チャットのメンバーに足せない:', String(e?.code ?? e?.name)));
      }
      const post = {
        id: newId('post', at), channelId, threadId, author: clone(author), text, mentions: resolved, at,
        ...(state !== undefined ? { state } : {}), ...(turn ? { turn: clone(turn) } : {}), ...(turn && typeof failure === 'string' ? { failure: failure.slice(0, FAILURE_MAX) } : {}),
        // 上限で別の候補へ替わった知らせの、ロゴ・モデル名を付けて描くための写し（Pleiad の投稿だけ。外から来る channels.post の入力には無い）
        ...(author.kind === 'system' && noticeOf(notice) ? { notice: noticeOf(notice) } : {}), ...(presents ? { presents: clone(presents) } : {}),
        ...(files.length ? { attachments: files } : {}), reactions: {}, ...(taint ? { taint } : {}), ...(routine ? { routine: clone(routine) } : {}), proxy: null,
        ...(to ? { to } : {}), ...(clientId ? { clientId } : {}), ...(answerTo ? { answerTo } : {}),
      };
      await hooks.requirePost?.({ turn }, author);
      // 始まりになるかは、追記の順番が来てから決める（同時に届いた 2 件目は返信。始まりの保存に失敗していれば、次の投稿が始まりになる）
      const saved = await store.append(channelId, opens
        ? (posts) => ({ op: 'post', post: posts.has(threadId) ? post : { ...post, id: threadId, threadId: null } })
        : { op: 'post', post });
      if (opens && saved.id === threadId) await threadStore.update(channelId, threadId, { unopened: false });
      await store.posted(channelId, at);
      const updated = await store.channel(channelId) ?? channel;
      // 返信（answerTo）の引用の材料を出来事に乗せる: 受け取った画面は、元の投稿を読み込んでいなくても引用を描ける
      emit({ type: 'channelPost', channelId, op: 'add', post: saved, ...await lastOf(channelId, saved), ...(waitId ? { waitId } : {}), ...(targetPost ? { quote: quoteInfoOf(answerTo, targetPost) } : {}) });
      // 新しいスレッドの状態（脇の状態の絞り込みを引き継ぐ）。根の投稿ができた直後に付ける
      // チャンネル（一時チャットを除く）は、そのチャンネルの状態の組に同じ名前があるときだけ付ける（チャットの状態の名前から状態を作らない）
      if (status && !usesStatusSet(channel)) emitThread(await threadStore.update(channelId, saved.id, { status: String(status) }));
      else if (status && channel.threadStatuses.some((s) => sameStatusName(s.name, status))) {
        await service.setThreadStatus({ channelId, threadId: saved.id, status: String(status) }, author).catch(() => {});
      }
      // 人が書いたら、止めていたスレッドをまた起こせるようにする
      if (author.kind === 'human' && threadId) {
        const th = await threadStore.get(channelId, threadId);
        if (th?.stopped) emitThread(await threadStore.update(channelId, threadId, { stopped: null }));
      }
      // 書いた人の証の札（人の投稿だけ。投稿には残さず、起きる bot のターンの払い手に結び付ける）
      const extra = { ...(Array.isArray(hold) ? { hold: [...hold], checked: true } : {}), ...(origin ? { origin: clone(origin) } : {}), ...(bySession ? { bySession } : {}),
        ...(author.kind === 'human' && typeof actorProofRef === 'string' && actorProofRef ? { actorProofRef } : {}) };
      if (!direct) await Promise.resolve().then(() => hooks.posted?.(clone(saved), clone(updated), extra)).catch((e) => console.error('  channels: posted の後処理に失敗:', String(e?.message ?? e)));
      return saved;
    },

    async threadHistory(channelId, threadId) {
      const th = await threadStore.get(channelId, threadId);
      const posts = (await store.snapshot(channelId)).filter(p => (p.id === threadId || p.threadId === threadId) && !p.deletedAt && !p.notice);
      if (posts[0]?.id !== threadId || posts[0].threadId || !Object.keys(th?.sessions ?? {}).length) throw invalid('missing thread');
      const messages = posts.map(p => ({
        role: p.author.kind === 'bot' ? 'assistant' : 'user', text: p.text ?? '', at: p.at, postId: p.id,
        ...(p.author.uid ? { uid: p.author.uid } : {}), ...(p.taint ? { taint: p.taint } : {}),
        ...(p.author.kind === 'bot' ? { botId: p.author.botId } : {}),
      }));
      return { title: th.title ?? '', botIds: Object.keys(th.sessions), messages };
    },

    // まとめて追記し、全件が読めるようになってから根を知らせる。写した @ で bot を起こさない。
    async publishHistory(channelId, posts) {
      await store.append(channelId, posts.map(post => ({ op: 'post', post })));
      emit({ type: 'channelPost', channelId, op: 'add', post: posts[0], ...await lastOf(channelId, posts.at(-1)) });
    },

    /**
     * スレッドを、ある投稿（atPostId）のところで分ける（channels.branchThread）。根から atPostId までの投稿を新しい id で黙って写す
     * （hooks.posted を呼ばない＝写した @ で bot を起こさない）。author・at・text・添付・提示・mentions・ターンは残し、ターンの会話は sessions で付け替える。
     * 新しい根に branchOf、写した投稿に copyOf（元の投稿の id）。作業中だった投稿は stopped で写す。返り: { root, idMap }
     */
    async branchCopy({ channelId, threadId, atPostId, sessions = {} }) {
      const channel = await need(channelId);
      if (channel.kind === 'direct') throw invalid('a direct message thread cannot be branched');
      const all = (await store.snapshot(channelId)).filter((p) => p.id === threadId || p.threadId === threadId);
      if (!all.length || all[0].id !== threadId) throw new ChannelError('POST_NOT_FOUND', { id: String(threadId) });
      const at = all.findIndex((p) => p.id === atPostId);
      if (at < 0) throw new ChannelError('POST_NOT_FOUND', { id: String(atPostId) });
      await hooks.requireThreadHost?.(await service.workspaceOf(channelId), channel);
      const idMap = new Map();
      let root = null;
      for (const p of all.slice(0, at + 1)) {
        if (p.deletedAt && p.id !== threadId) continue;
        const id = newId('post', now());
        idMap.set(p.id, id);
        const state = p.state === undefined ? undefined : ['working', 'waiting', 'checking'].includes(p.state) ? 'stopped' : p.state;
        const copy = {
          id, channelId, threadId: root ? root.id : null, author: clone(p.author), text: p.text, mentions: clone(p.mentions ?? []), at: p.at,
          reactions: {}, proxy: null, copyOf: p.id,
          ...(state !== undefined ? { state } : {}),
          ...(p.attachments ? { attachments: clone(p.attachments) } : {}), ...(p.presents ? { presents: clone(p.presents) } : {}),
          ...(p.turn ? { turn: { ...clone(p.turn), ...(sessions[p.turn.sessionId] ? { sessionId: sessions[p.turn.sessionId] } : {}) } } : {}),
          ...(p.taint ? { taint: p.taint } : {}), ...(p.routine ? { routine: clone(p.routine) } : {}), ...(p.to ? { to: p.to } : {}),
          ...(p.answerTo && idMap.has(p.answerTo) ? { answerTo: idMap.get(p.answerTo) } : {}),
          ...(!root && p.carriedBy ? { carriedBy: p.carriedBy } : {}),
          ...(root ? {} : { branchOf: { channelId, threadId, postId: atPostId } }),
        };
        const saved = await store.append(channelId, { op: 'post', post: copy });
        if (!root) root = saved;
        emit({ type: 'channelPost', channelId, op: 'add', post: saved, ...await lastOf(channelId, saved) });
      }
      return { root: clone(root), idMap };
    },

    async edit({ channelId, postId, text, state, presents, attachments, mentions, taint, failedWithBody, failure, notice, actorWorkspaceId }, _author) {
      const post = await needPost(channelId, postId);
      if (post.deletedAt) throw new ChannelError('POST_NOT_FOUND', { id: String(postId) });
      const op = { op: 'edit', id: postId, at: now() };
      if (taint === 'webhook') op.taint = taint;
      if (text !== undefined) {
        checkText(text, { allowEmpty: Boolean(presents?.length || post.presents?.length || attachments?.length || post.attachments?.length) });
        op.text = text;
        const channel = await need(channelId);
        op.mentions = channel.kind === 'direct' ? post.mentions : mentions ?? await resolveMentions(text, post.author, channel, actorWorkspaceId);
      } else if (mentions !== undefined) op.mentions = mentions;
      if (state !== undefined) {
        if (!POST_STATES.includes(state)) throw invalid(`state must be one of ${POST_STATES.join(' / ')}`);
        op.state = state;
      }
      if (presents !== undefined) op.presents = clone(presents);
      if (attachments !== undefined) op.attachments = normalizeAttachments(attachments);
      if (failedWithBody === true && post.turn) op.failedWithBody = true;
      if (typeof failure === 'string' && post.turn) op.failure = failure.slice(0, FAILURE_MAX);
      // ログイン切れの失敗の記録（機械が読める種類と切れた接続先）。形が合わなければ付けない
      if (notice !== undefined) { const n = noticeOf(notice); if (n) op.notice = n; }
      const saved = await store.append(channelId, op);
      emitEdit(channelId, saved, saved.threadId === null ? { autoTitle: autoTitle(saved, await bots()) } : await lastOf(channelId, saved));
      return saved;
    },
    /** 投稿を取り下げる（送り直し。channels.resend）。出来事は op 'withdraw'（画面は消す） */
    async withdraw({ channelId, postIds }) {
      await need(channelId);
      for (const id of postIds) {
        const saved = await store.append(channelId, { op: 'withdraw', id, at: now() });
        dropEdit(id);
        if (saved) emit({ type: 'channelPost', channelId, op: 'withdraw', post: { ...clone(saved), withdrawnAt: saved.withdrawnAt }, ...await lastOf(channelId, saved) });
      }
    },

    async remove({ channelId, postId }, _author) {
      const post = await needPost(channelId, postId);
      if (post.deletedAt) return;
      const saved = await store.append(channelId, { op: 'delete', id: postId, at: now() });
      dropEdit(postId);
      emit({ type: 'channelPost', channelId, op: 'delete', post: saved, ...await lastOf(channelId, saved) });
      Promise.resolve().then(async () => hooks.removed?.(clone(saved), clone(await need(channelId)))).catch((e) => console.error('  channels: removed の後処理に失敗:', String(e?.message ?? e)));
    },

    async react({ channelId, postId, emoji, on, actorProofRef }, author) {
      if (!isAuthor(author)) throw invalid('author is invalid');
      if (!isSingleEmoji(emoji)) throw invalid('emoji must be exactly one emoji');
      const post = await needPost(channelId, postId);
      if (post.deletedAt) throw new ChannelError('POST_NOT_FOUND', { id: String(postId) });
      if (on && !post.reactions[emoji] && Object.keys(post.reactions).length >= LIMITS.reactionKinds) throw invalid(`a post can have at most ${LIMITS.reactionKinds} kinds of reactions`);
      await hooks.requireEnabled?.();
      const saved = await store.append(channelId, { op: 'react', id: postId, emoji, by: clone(author), on: Boolean(on), at: now() });
      emit({ type: 'channelReaction', channelId, postId, reactions: saved.reactions });
      if (saved.author?.kind === 'bot') {
        const change = { emoji, on: Boolean(on), by: clone(author), ...(author.kind === 'human' && typeof actorProofRef === 'string' && actorProofRef ? { proofRef: actorProofRef } : {}) };
        if (!store.directPeople(channelId)) Promise.resolve().then(async () => hooks.reacted?.(clone(saved), clone(await need(channelId)), change)).catch((e) => console.error('  channels: reacted の後処理に失敗:', String(e?.message ?? e)));
      }
      return { reactions: saved.reactions };
    },

    async completePost({ channelId, postId, sessionId, completedAt }) {
      const post = await needPost(channelId, postId);
      if (post.deletedAt || post.turn?.sessionId !== sessionId) return null;
      const saved = await store.append(channelId, { op: 'edit', id: postId, completedAt, at: completedAt });
      if (saved) emit({ type: 'channelPost', op: 'edit', channelId, post: saved });
      return saved;
    },

    async peopleWhoWrote({ channelId, since }) {
      const channel = await need(channelId);
      const out = new Set();
      for (const p of await store.snapshot(channel.id)) {
        if (p.deletedAt || p.author?.kind !== 'human' || !(p.at >= since)) continue;
        const by = humanUid(p.author);
        out.add(by && by !== hostUid() ? by : null);
      }
      return [...out];
    },

    async readPosition({ channelId, threadId, uid }) {
      const person = otherPerson(uid);
      if (person) {
        // オーナー以外の人: その人の表。行が無ければ招かれた時から（それより前の投稿を未読にしない）
        const floor = personReadFloor(await need(channelId), person);
        const own = threadId ? personReads.threadRead(person, threadKey(channelId, threadId)) : personReads.channelRead(person, channelId)?.readAt;
        return Math.max(floor, own ?? 0);
      }
      const read = await store.readState(channelId);
      if (!threadId) return read.readAt;
      const thread = await threadStore.get(channelId, threadId);
      return Math.max(read.legacyThreadReadAt ?? read.readAt, thread?.readAt ?? 0);
    },

    async markRead({ channelId, threadId, at, uid }) {
      const channel = await need(channelId);
      if (!Number.isFinite(at)) throw invalid('at must be a number');
      const person = otherPerson(uid);
      if (threadId) {
        const root = await needPost(channelId, threadId);
        if (root.threadId !== null || root.deletedAt) throw new ChannelError('POST_NOT_FOUND', { id: String(threadId) });
        return markThreadRead(channel, threadId, at, person);
      }
      if (person) return personMarked({ uid: person, channelId, threadId: null, readAt: Math.max(personReadFloor(channel, person), personReads.markChannel(person, channelId, at, at).readAt) });
      const state = await store.setReadState(channelId, { readAt: at, mentionAt: at });
      emit({ type: 'channelRead', channelId, readAt: state.readAt });
      return { readAt: state.readAt };
    },

    /**
     * 通知の「すべて既読」の、チャンネルの側（core/read-marks.mjs）。見えるチャンネル（visible は threadIndex と同じ形を受ける）ごとに、
     * 投稿一覧に未読（list の unread・mentions の決まり）があれば投稿一覧を、返信に未読（threadIndex の unread の決まり）があればそのスレッドを、
     * markRead と同じ書き方で at まで進める（オーナーは channelRead、ほかの人は personRead が出て、通知の行もそこで揃う）。
     * 投稿一覧の既読は前の版のスレッドの既読の位置（legacyThreadReadAt）を固めるので、スレッドは 1 つずつ進める
     */
    async markAllRead({ at, uid, visible } = {}) {
      if (!Number.isFinite(at)) throw invalid('at must be a number');
      const viewer = viewerOf(uid);
      let marked = 0;
      const { channels, unreadOf } = await channelReads(viewer);
      for (const channel of channels) {
        if (visible && !visible(channel)) continue;
        const check = unreadOf(channel);
        let feedUnread = false;
        const threadIds = new Set();
        for (const p of await store.snapshot(channel.id)) {
          if (p.deletedAt) continue;
          const state = check(p);
          if (p.threadId) {
            if (state.unread) threadIds.add(p.threadId);
          } else if (!viewer.self(p, channel) && (state.unread || state.mention)) feedUnread = true;
        }
        if (feedUnread) { await service.markRead({ channelId: channel.id, at, uid }); marked++; }
        for (const threadId of threadIds) {
          // 根を消したスレッドの返信も一覧の unread に数えるので、根の有無を問わず進める（markRead は消えた根を断る）
          await markThreadRead(channel, threadId, at, viewer.person);
          marked++;
        }
      }
      return { marked };
    },

    async stopThread({ channelId, threadId, turns }, author) {
      if (!isAuthor(author)) throw invalid('author is invalid');
      await need(channelId);
      const root = (await store.snapshot(channelId)).find((p) => p.id === threadId && p.threadId === null);
      if (!root) throw new ChannelError('POST_NOT_FOUND', { id: String(threadId) });
      // turns（確かめを開いた時に走っていたターン）を添えた呼び出しは、確かめている間に止めるものが無くなった・別の応答に替わったなら
      // 何もしない（stopped も「中断しました」も残さず、bot も止めたままにしない）。添えない呼び出しは今までどおり止める。
      // 何も止めなかったことは stale: true で返す（呼んだ画面が「黙って閉じる」のでなく、応答が替わった・終わったことを知らせられる）
      if (turns && hooks.stopTargets && !(await hooks.stopTargets({ channelId, threadId, turns: clone(turns) }))) {
        return { ...((await threadStore.get(channelId, threadId)) ?? emptyThread(channelId, threadId, now())), stale: true };
      }
      emitThread(await threadStore.update(channelId, threadId, { stopped: { by: clone(author), at: now() } }));
      await hooks.stopThread?.({ channelId, threadId }, clone(author));
      return (await threadStore.get(channelId, threadId));
    },

    // channelId を渡すと、そのチャンネルの持ち主のワークスペースの bot だけを解く（一時チャットは actorWorkspaceId の範囲）
    async mentionsOf(text, author, { channelId, actorWorkspaceId } = {}) {
      const channel = typeof channelId === 'string' ? await store.channel(channelId) : null;
      return resolveMentions(String(text ?? ''), author, channel ?? undefined, actorWorkspaceId);
    },

    threads: {
      get: (channelId, threadId) => threadStore.get(channelId, threadId),
      peek: (channelId, threadId) => threadStore.peek(channelId, threadId),
      currentSession: threadStore.currentSession,
      originOf: threadStore.originOf,
      list: (channelId) => threadStore.list(channelId),
      /** 会話と同じ状態のグループ（status の名前）を使うスレッド。チャンネルのスレッドはチャンネルの状態の組を使うので含めない */
      async withChatStatus() {
        const plain = new Set((await store.channels()).filter((c) => !usesStatusSet(c)).map((c) => c.id));
        return (await threadStore.list()).filter((th) => plain.has(th.channelId));
      },
      async update(channelId, threadId, patch) {
        const thread = await threadStore.update(channelId, threadId, patch);
        emitThread(thread);
        return thread;
      },
    },
  };
  const post = service.post;
  service.post = (args, author) => hooks.withPost ? hooks.withPost(args, author, () => post(args, author)) : post(args, author);
  const edit = service.edit;
  service.edit = async (args, author) => {
    if (hooks.withPost && (args.text !== undefined || args.attachments !== undefined)) {
      const row = await service.getPost({ channelId: args.channelId, postId: args.postId });
      return hooks.withPost({ ...args, threadId: row.threadId ?? row.id }, author, () => edit(args, author));
    }
    return edit(args, author);
  };
  if (readOnly) {
    const writeMethods = ['openDirect', 'create', 'createDm', 'update', 'archive', 'deleteChannel', 'post', 'branchCopy',
      'edit', 'withdraw', 'remove', 'react', 'completePost', 'markRead', 'markAllRead', 'stopThread', 'setThreadTitle',
      'setThreadStatus', 'organizeThreads', 'writeCallNotice', 'saveDraft'];
    for (const name of writeMethods) {
      service[name] = async () => { refuseWrite(); };
    }
    service.threads.update = async () => { refuseWrite(); };
  }
  return service;
}
