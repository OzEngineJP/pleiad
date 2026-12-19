// プレビューのコメント（モック 03）。下書き: 会話（scope）ごとに手元にだけ持ち、送る文に [コメント N 件] として足して消す。
// 番号は下書き全体の並び順（1 から、消すと詰める）。位置は中身の割合（PDF はページの中）か行で持つので、倍率や窓の大きさが変わっても同じ所を指す。
// 右パネルのページ（iframe）と本体の画面（モーダル・入力欄の上）は別の文書なので、ink.ts と同じく BroadcastChannel で写し合う。
import type { PvKind } from './kinds';

/** 会話の中のパスの無いものの指し方。time はその発言の時刻（HH:MM）、n は同じ種類の中の何番目か（1 から） */
export type ChatRef = { time: string; what: 'image' | 'mermaid' | 'visual' | 'doc' | 'code' | 'html'; n: number };
export type CommentKind = 'point' | 'area' | 'lines';
export type PvComment = {
  id: string;
  /** Preview の file.id（ふつうはパス） */
  file: string;
  path: string;
  /** パスの無いもの（会話の中の画像・図）の指し方: どの発言（時刻）の何番目か。AI への文はパスの代わりに「14:05 の回答の画像 1（data:）」と書く */
  ref?: ChatRef;
  name: string;
  fileKind: PvKind;
  view: string;
  kind: CommentKind;
  /** 中身の割合（0..1）。点は w・h が 0。行は y・h が行の位置 */
  x: number;
  y: number;
  w: number;
  h: number;
  l1?: number;
  l2?: number;
  /** 行のコメントの最初の行の文字（AI への文に添える。送る側はファイルを読み直さない） */
  clip?: string;
  /** 行の数（入力欄の上の縮み絵で、行の位置を割合にする） */
  lines?: number;
  page?: number;
  /** 動画の時刻（秒） */
  t?: number;
  text: string;
  /** 縮み絵（data: の PNG）。絵になる種類だけ */
  thumb?: string;
};

/** 1 通に載せられる数と、ひとことの長さ */
export const COMMENT_MAX = 20;
export const COMMENT_TEXT_MAX = 200;

const store = new Map<string, PvComment[]>();
/** 入力欄の行を押したとき、開いたプレビューで選ぶコメント（開き終える前に届くので、読むまで持つ） */
const focus = new Map<string, string>();
const listeners = new Set<() => void>();
type Message =
  | { type: 'set'; scope: string; list: PvComment[] }
  | { type: 'sent'; scope: string; versions: string[] }
  | { type: 'focus'; scope: string; id: string }
  | { type: 'hello' };
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('pleiad-preview-comments') : null;
const notify = () => { for (const listener of listeners) listener(); };
function put(scope: string, list: PvComment[]) { if (list.length) store.set(scope, list); else store.delete(scope); }
channel?.addEventListener('message', ({ data }: MessageEvent<Message>) => {
  if (data?.type === 'set' && typeof data.scope === 'string' && Array.isArray(data.list)) put(data.scope, data.list);
  else if (data?.type === 'sent' && typeof data.scope === 'string' && Array.isArray(data.versions)) return removeSent(data.scope, new Set(data.versions));
  else if (data?.type === 'focus' && typeof data.scope === 'string' && typeof data.id === 'string') focus.set(data.scope, data.id);
  else if (data?.type === 'hello') {
    for (const [scope, list] of store) channel.postMessage({ type:'set', scope, list });
    for (const [scope, id] of focus) channel.postMessage({ type:'focus', scope, id });
    return;
  } else return;
  notify();
});
channel?.postMessage({ type:'hello' });

const NONE: PvComment[] = [];
export function commentsGet(scope: string) { return store.get(scope) ?? NONE; }
export function commentsSet(scope: string, list: PvComment[]) {
  put(scope, list);
  channel?.postMessage({ type:'set', scope, list });
  notify();
}
export function commentsWatch(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
/** 足す。上限に達していたら false */
export function commentAdd(scope: string, comment: PvComment) {
  const list = commentsGet(scope);
  if (list.length >= COMMENT_MAX) return false;
  commentsSet(scope, [...list, comment]);
  return true;
}
export function commentUpdate(scope: string, id: string, patch: Partial<PvComment>) {
  commentsSet(scope, commentsGet(scope).map(comment => comment.id === id ? { ...comment, ...patch } : comment));
}
export function commentRemove(scope: string, id: string) {
  commentsSet(scope, commentsGet(scope).filter(comment => comment.id !== id));
}
/** そのファイルのコメントを全部外す（入力欄の上のファイルの ×） */
export function commentsRemoveFile(scope: string, file: string) {
  commentsSet(scope, commentsGet(scope).filter(comment => comment.file !== file));
}
/** 送ったら呼ぶ */
export function commentsClear(scope: string) { commentsSet(scope, []); focus.delete(scope); }
/** 縮み絵は表示用で、送信中に届くことがある。コメントの編集には数えない。 */
function commentVersion({ thumb: _thumb, ...content }: PvComment) {
  return JSON.stringify(content);
}
/** 別の窓から届く同じ版も判別できるよう、識別子を含む中身を控える。 */
export function commentsSnapshot(scope: string) {
  return new Set(commentsGet(scope).map(commentVersion));
}
/** 送信中に追加・編集したコメントは残す。 */
export function commentsRemoveSent(scope: string, sent: ReadonlySet<string>) {
  if (!sent.size) return;
  // 別の窓での編集がまだ届いていないことがある。送った版だけを通知し、各窓の一覧と照合する。
  channel?.postMessage({ type: 'sent', scope, versions: [...sent] });
  removeSent(scope, sent);
}
function removeSent(scope: string, sent: ReadonlySet<string>) {
  const list = commentsGet(scope);
  const next = list.filter(comment => !sent.has(commentVersion(comment)));
  if (next.length === list.length) return;
  const focused = focus.get(scope);
  if (focused && !next.some(comment => comment.id === focused)) focus.delete(scope);
  put(scope, next);
  notify();
}
export function commentFocus(scope: string, id: string) {
  focus.set(scope, id);
  channel?.postMessage({ type:'focus', scope, id });
  notify();
}
/** プレビューが選ぶ（そのファイルのコメントのときだけ取り出す） */
export function commentFocusTake(scope: string, file: string) {
  const id = focus.get(scope);
  const comment = id ? commentsGet(scope).find(value => value.id === id) : undefined;
  if (!comment || comment.file !== file) return undefined;
  focus.delete(scope);
  return comment;
}
