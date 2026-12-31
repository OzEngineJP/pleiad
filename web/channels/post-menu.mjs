// 投稿のメニュー（Chats の発言のメニューと同じ並び。web/message-actions.mjs の messageMenuPlan）。
// 頭に絵文字の列（よく使う 5 つ ＋ ほかの絵文字）、続いて 返信・リンクをコピー・コピー（bot の返事は返答をコピー）・（ここから分岐）・｜・
// 編集・編集して再送信・再送信・（エージェントに渡した原文を見る）／bot の返事は報告、最後に削除（赤）。タッチと狭い画面は下からのシート（menuAsSheet）。
// ここから分岐はスレッドの中だけ（channels.branchThread）。編集して再送信・再送信はスレッドのあなたの返信だけ（channels.resend）。
// 編集（channels.edit）・削除（channels.delete）はあなたの投稿と個人のチャンネルの bot の投稿（bot の投稿は削除だけ）。組織のチャンネルは書いた本人の投稿だけ。
// bot の会話はスレッドそのものなので「会話を開く」は置かない（会話は脇・目次・原文から辿る）。
// 右クリック・長押し・Shift+F10・メニューキーは setupMessageMenu（Chats と同じ口）で受ける。
import { messageMenuPlan, copyToClipboard, setupMessageMenu, reportAiContent, reactionTools, messageMenuTitle, menuAsSheet } from '../message-actions.mjs';
import { messageLink, copyMessageLink } from '../message-refs.mjs';
import { rememberEmoji } from '../emoji-picker.mjs';
import { selectableText } from '../text-copy.mjs';
import { whoIs } from './channel-people.mjs';

/**
 * 投稿のメニューの項目（host.showMenu に渡す形）と、ホバーの無い端末で先頭に置く時刻の行
 * @param {object} o
 * @param {object} o.post 投稿
 * @param {(key: string, params?: object) => string} o.t
 * @param {string} o.name 書いた人の名前
 * @param {string} o.time 投稿の時刻の字（13:17）
 * @param {HTMLElement|null} [o.copyButton] 投稿の道具のコピー（✓ を出す）
 * @param {() => void} o.react リアクションの面を開く（絵文字の列の「ほかの絵文字」）
 * @param {((emoji: string) => void)|null} [o.pick] 絵文字の列の 1 つを付ける
 * @param {string|null} [o.channelId] 投稿の場所（リンクをコピー。投稿に channelId が無いとき）
 * @param {(() => void)|null} [o.reply] 「スレッドで返信」（流れ）・「この投稿に返信」（スレッドの中）
 * @param {string} [o.replyLabel] 返信の項目の字（既定は「スレッドで返信」。スレッドの中は「この投稿に返信」）
 * @param {(() => void)|null} [o.source] エージェントに渡した原文を見る（bot が受けた人の投稿だけ）
 * @param {(() => void)|null} [o.fork] ここから分岐（スレッドの中だけ）
 * @param {(() => void)|null} [o.edit] 編集して再送信（スレッドのあなたの返信だけ）
 * @param {(() => void)|null} [o.resend] 再送信（同じ）
 * @param {(() => void)|null} [o.editPost] 編集（その場で本文を直す。あなたの投稿だけ）
 * @param {(() => void)|null} [o.remove] 削除（あなたの投稿と、個人のチャンネルの bot の投稿。最後に赤で置く）
 * @param {ReturnType<typeof selectableText>} [o.text] 「テキストを選択」に出す本文（シートのときだけ置く）
 * @param {{ head?: object[], tail?: object[] }|null} [o.thread] スレッドの根の項目（head は絵文字の後、tail はコピーの後）
 * @returns {{ items: object[], title: string|undefined, opts: { sheet: boolean, className: string } }}
 */
export function postMenu({ post, t, name, time, copyButton = null, react, pick = null, channelId = null, reply = null, replyLabel = null, source = null, fork = null, edit = null, resend = null, editPost = null, remove = null, text = null, thread = null }) {
  const kind = post.author?.kind === 'human' ? 'user' : post.author?.kind === 'bot' ? 'ai' : 'cmd';
  const target = { channelId: post.channelId ?? channelId, threadId: post.threadId ?? null, postId: post.id };
  const link = target.channelId ? messageLink(target) : null;
  const sheet = menuAsSheet();
  const plan = messageMenuPlan({ kind, select: sheet && Boolean(text), canFork: Boolean(fork), editable: Boolean(edit && resend), source: kind === 'user' && Boolean(source),
    link: true, reply: reply ? replyLabel ?? t('channels:feed.reply') : '', inline: kind === 'user' && Boolean(editPost), remove: kind !== 'cmd' && Boolean(remove) });
  const run = { reply: () => reply?.(), linkCopy: () => copyMessageLink(target), copy: () => copyToClipboard(post.text ?? '', copyButton),
    source: () => source?.(), fork: () => fork?.(), edit: () => edit?.(), resend: () => resend?.(), report: reportAiContent,
    editPost: () => editPost?.(), delete: () => remove?.() };
  const items = [
    // 頭の絵文字の列（よく使う 5 つ ＋ ほかの絵文字）。付けたものは「最近」の先頭へ。付ける先が無い投稿には置かない
    ...(pick ? [reactionTools({ pick: (emoji) => { rememberEmoji(emoji); pick(emoji); }, more: react })] : []),
    // スレッドの根: 状態・アーカイブ・タイトル（web/channels/thread-menu.mjs）を絵文字の後へ、区切ってから投稿の項目
    ...(thread?.head?.length ? [...thread.head, { sep: true }] : []),
    ...plan.flatMap((p) => {
      if (p.sep) return [{ sep: true }];
      const row = { label: p.label, icon: p.icon, onClick: run[p.key], ...(p.confirm ? { confirm: true } : {}), ...(p.danger ? { danger: true } : {}) };
      if (p.key === 'reply' && replyLabel) row.key = 'thread-reply';
      // ほかの PC・中継の先の投稿はリンクにできない。隠さずに無効にする
      if (p.key === 'linkCopy' && !link) Object.assign(row, { disabled: true, title: t('chat.message.linkUnavailable') });
      if (p.key === 'selectText') row.text = () => text;
      // スレッドの根: 作業ディレクトリ・セッション ID のコピーは、コピー（とテキストを選択）の後へ
      return p.key === (sheet && text ? 'selectText' : 'copy') && thread?.tail?.length ? [row, ...thread.tail] : [row];
    }),
  ];
  // シート・タッチは「時刻 · 送った人」（時刻を出す手段が押すことしか無いので）。マウスの浮きメニューは送った人
  const title = messageMenuTitle({ time, name, pointer: name });
  return { items, title, opts: { sheet, className: 'msg-menu' } };
}

/**
 * 編集・削除を置くか（承認済み 2026-12-11）。個人のチャンネルは、あなたの投稿は両方、bot の投稿は削除だけ（直せない）。
 * 組織のチャンネル（workspaceId）は、書いた本人の投稿だけ両方（author.uid が無い・自分の uid。第 2 段 A3 で投稿に「誰が」が載った）。
 * ほかの人の投稿・bot の投稿には置かない（サーバーも本人以外を断る。core/ops/channels.mjs の ownPost）。
 * 消えた投稿・読み取り専用・アーカイブ済みも置かない
 * @param {{ post?: object|null, channel?: { workspaceId?: string|null, archivedAt?: number|null }|null, readOnly?: boolean, selfUid?: string|null, ownerUid?: string|null }} o
 *   selfUid・ownerUid: 画面の人とホストのオーナー（channel-people.mjs の viewSides）。uid の無い投稿はオーナーのもの
 * @returns {{ edit: boolean, remove: boolean }}
 */
export function postFixes({ post, channel, readOnly = false, selfUid = null, ownerUid = null }) {
  const none = { edit: false, remove: false };
  if (!post || post.deletedAt || readOnly || channel?.archivedAt) return none;
  const kind = post.author?.kind;
  if (channel?.workspaceId) {
    if (kind !== 'human') return none;
    return whoIs(post.author.uid, { selfUid, ownerUid }).you ? { edit: true, remove: true } : none;
  }
  if (kind === 'human') return { edit: true, remove: true };
  if (kind === 'bot') return { edit: false, remove: true };
  return none;
}

/**
 * 投稿の列（log）の右クリック・長押し・Shift+F10・メニューキーを受ける。open(post node, at) が開く。
 * at は { x, y } か、キーボードなら key: true（⋯ の下に出す）
 */
export function setupPostMenu(log, open) {
  setupMessageMenu(log, {
    resolve: (target) => {
      const node = target?.closest?.('.post');
      // 提示（.present）は自分のメニューを持つ。投稿の道具にフォーカスがあるときの Shift+F10 は投稿のメニュー
      if (!node || target.closest('.present')) return null;
      return { m: node };
    },
    open: ({ m }, at) => open(m, at),
  });
}

/** 投稿の本文（書きかけの続きも）。「テキストを選択」のシートに出す。y は押した位置 */
export const postText = (node, y) => selectableText(node ? [node] : [], '.post-main > :is(.post-body, .post-tail)', y);

/** メニューを出す位置: 押した位置。キーボード・位置の無いときは ⋯ の下（右を揃える） */
export function menuPoint(node, at = {}) {
  if (at.key || (!at.x && !at.y)) {
    const more = node.querySelector('.post-tool.more');
    const r = (more ?? node).getBoundingClientRect();
    return { x: more ? r.right : r.left + 8, y: r.bottom + 4, alignRight: Boolean(more) };
  }
  return { x: at.x, y: at.y, alignRight: false };
}
