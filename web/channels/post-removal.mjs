// 投稿の削除と「元に戻す」（承認済み 2026-12-11。モック message-edit-delete の案 A）。
// 押した瞬間に画面から消し（流れ・スレッドのどちらの列からも）、6 秒の知らせの［元に戻す］で戻す。
// ホストへ channels.delete を送るのは、知らせがボタンを押されずに閉じたとき（時間切れ・✕・次の知らせ）。データの形は変えない。
// 送る前にページを離れたら、その時に送る（pagehide）。
//
// 列の側（web/channels/feed.mjs・thread.mjs）は watchRemovals で { hide(entry), restore(entry) } を登録する。
// 消した投稿は列のデータ（S.posts）から外さず deletedAt を付け、描くときに shownRows で「末尾の消えた投稿」を畳む。
// 行を残すのは、後ろに消えていない投稿があるか、返信がある（keep）とき。元に戻すと、畳んだ行もそのまま戻る。
import { notify } from '../file-actions.mjs';
import { t } from '../i18n.mjs';

/** 知らせを出しておく時間（ゴミ箱の「元に戻す」と同じ） */
export const UNDO_MS = 6000;

/** 消して、まだホストへ送っていない投稿（postId → { channelId, post, at, commit }） */
const pending = new Map();
const views = new Set();

/** 列を登録する。戻り値で外す */
export function watchRemovals(view) {
  views.add(view);
  return () => views.delete(view);
}

/** 消して送る前の投稿か */
export const pendingRemoval = (id) => pending.has(id);

/** 読み直した投稿のうち、消して送る前のものに deletedAt を付ける（6 秒の間に列を読み直したとき。読んだ写しを書き換える） */
export function maskPending(posts) {
  for (const p of posts ?? []) {
    const entry = pending.get(p?.id);
    if (entry && !p.deletedAt) p.deletedAt = entry.at;
  }
  return posts;
}

/**
 * 描く行: 末尾に続く消えた投稿（keep が偽のもの）を畳む。途中の消えた投稿は「削除された投稿」の行で残す（会話の形を保つ）。
 * 列は書き換えない（同じなら同じ配列を返す）
 * @template {{ deletedAt?: number }} P
 * @param {P[]} posts
 * @param {(post: P) => boolean} [keep] 消えていても行を残すもの（スレッドの根・返信のある流れの投稿）
 * @returns {P[]}
 */
export function shownRows(posts, keep = () => false) {
  let end = posts.length;
  while (end > 0 && posts[end - 1]?.deletedAt && !keep(posts[end - 1])) end--;
  return end === posts.length ? posts : posts.slice(0, end);
}

const each = (fn) => {
  for (const view of [...views]) {
    try { fn(view); } catch (e) { console.error('post-removal view failed', e); }
  }
};

/** 送る前のものを送る（知らせが閉じた・ページを離れる） */
async function commit(id) {
  const entry = pending.get(id);
  if (!entry) return;
  pending.delete(id);
  try {
    await entry.invoke('channels.delete', { channelId: entry.channelId, postId: id });
  } catch (err) {
    // 消せなかった: 列に戻して、理由を知らせる
    each((view) => view.restore?.(entry, { failed: true }));
    notify(t('channels:feed.deleteFailed', { error: err?.message ?? String(err) }));
  }
}

/** ［元に戻す］: 送らずに列へ戻す */
function undo(id) {
  const entry = pending.get(id);
  if (!entry) return;
  pending.delete(id);
  each((view) => view.restore?.(entry, { failed: false }));
}

/**
 * 投稿を消す（確かめは出さない。6 秒の間は［元に戻す］で戻せる）
 * @param {{ invoke: (op: string, args: object) => Promise<unknown>, channelId: string, post: { id: string } }} options
 *   invoke は押した時の送り先（別のホストのチャンネルなら、そのホストへ送る口）
 */
export function removePost({ invoke, channelId, post }) {
  if (!post?.id || pending.has(post.id)) return;
  const entry = { channelId, post: { ...post }, at: Date.now(), invoke };
  pending.set(post.id, entry);
  each((view) => view.hide?.(entry));
  notify(t('channels:feed.deletedToast'), { label: t('channels:feed.undo'), onClick: () => undo(post.id) }, { ms: UNDO_MS, onClose: () => { void commit(post.id); } });
}

/** 試験用: 送る前のものをすべて送る・忘れる */
export function flushRemovals() {
  return Promise.all([...pending.keys()].map((id) => commit(id)));
}

if (typeof addEventListener === 'function') {
  addEventListener('pagehide', (event) => { if (!event.persisted) void flushRemovals(); });
}
