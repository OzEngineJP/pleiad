// HTML の紙。共通のプレビューの中の HTML は、ページ全体を 1 枚の紙として描く（書き込み・コメントは紙の座標。PDF・画像と同じ）。
// 高さ: 枠の中の橋（web/visualize-document.mjs の PREVIEW_BRIDGE）が知らせる中身の高さまで枠を伸ばし、スクロールはプレビューの面が持つ。
//   枠を伸ばすと中身も伸びる作り（100vh・中でスクロールする作り）は伸ばし続けず、面の大きさの紙に落とす（枠の高さは preview.css の既定）。
//   橋の無い HTML（提示の HTML は sandbox="" でスクリプトが動かない）も、面の大きさの紙になる。
// ホイール・指: 枠の中の出来事はプレビューの面に届かない。中で動かせないホイールと 1 本指、二本指は橋が知らせるので、枠の要素から面へ流し直す。
// 書いたときの紙の大きさ: 書き込み・コメントがある間は、書いたときの紙の幅（と面の大きさの紙の高さ）で組む。狭い面では縮めて全体を表示する。
//   右パネルのページ（iframe）とモーダル（本体の画面）は別の文書なので、書き込み（ink.ts）と同じく BroadcastChannel で写し合う。

import { useEffect, type RefObject } from 'react';

/** 枠を伸ばす上限（px）。これより長いページは、上限の紙の中でスクロールする */
const PAPER_MAX = 200_000;
/** 伸ばした高さで測り直して、また違う高さを言うのがこの回数続いたら、窓に合わせて伸びる作りとみなす */
const RUNAWAY = 3;
/** 流し直すホイールの量の上限（px） */
const WHEEL_MAX = 10_000;
/** 橋から来る座標の上限（px。紙の上限まで届くようにする。量ではなく位置なので WHEEL_MAX で切らない） */
const COORD_MAX = PAPER_MAX;
/** 橋から来る指の番号の上限（余計な物を作らないよう整数に収める） */
const TOUCH_ID_MAX = 2_000_000_000;

export type PaperState = { applied: number; chain: number; screen: boolean };
export const PAPER_START: PaperState = { applied:0, chain:0, screen:false };

/**
 * 橋の高さの知らせ 1 つから、次の枠の高さを決める。current は今の枠の中の文書の窓の高さ（CSS の px）。
 * 返す height が無ければ枠を変えない。screen になったら面の大きさの紙（枠の高さは CSS の既定）
 */
export function paperStep(state: PaperState, report: { height: number; view: number }, current: number): { state: PaperState; height?: number } {
  if (state.screen) return { state };
  const height = Math.min(PAPER_MAX, Math.max(1, Math.ceil(report.height)));
  if (Math.abs(height - current) <= 1) return { state:{ ...state, chain:0 } };
  const chain = state.applied > 0 && Math.abs(report.view - state.applied) <= 1 ? state.chain + 1 : 0;
  if (chain >= RUNAWAY) return { state:{ applied:0, chain, screen:true } };
  return { state:{ applied:height, chain, screen:false }, height };
}

const bounded = (value: unknown, max: number) => typeof value === 'number' && Number.isFinite(value) ? Math.max(-max, Math.min(max, value)) : 0;
const wheelAmount = (value: unknown) => bounded(value, WHEEL_MAX);
const coordinate = (value: unknown) => bounded(value, COORD_MAX);

/** 橋が知らせたホイールを、枠の要素から面へ流し直す（面のホイールの処理がそのまま移動・拡大にする） */
function wheelInto(node: HTMLIFrameElement, data: Record<string, unknown>) {
  const rect = node.getBoundingClientRect();
  const scale = node.offsetWidth ? rect.width / node.offsetWidth : 1;
  node.dispatchEvent(new WheelEvent('wheel', { bubbles:true, cancelable:true,
    deltaX:wheelAmount(data.dx), deltaY:wheelAmount(data.dy), deltaMode:data.mode === 1 || data.mode === 2 ? data.mode : 0,
    clientX:rect.left + coordinate(data.x) * scale, clientY:rect.top + coordinate(data.y) * scale,
    ctrlKey:data.ctrl === true, shiftKey:data.shift === true }));
}

/** 橋が知らせた指の出来事を、枠の要素から面へ pointer として流し直す（面は 1 本指の移動と二本指の拡大に使う） */
function touchInto(node: HTMLIFrameElement, data: Record<string, unknown>) {
  const type = ({ down:'pointerdown', move:'pointermove', up:'pointerup', cancel:'pointercancel' } as Record<string, string>)[String(data.kind)];
  if (!type) return;
  const rect = node.getBoundingClientRect();
  const scale = node.offsetWidth ? rect.width / node.offsetWidth : 1;
  const raw = typeof data.id === 'number' && Number.isFinite(data.id) ? Math.trunc(data.id) : 2;
  node.dispatchEvent(new PointerEvent(type, { bubbles:true, cancelable:true, pointerType:'touch', isPrimary:data.primary === true,
    pointerId:Math.max(2, Math.min(TOUCH_ID_MAX, raw)), button:0, buttons:type === 'pointerup' || type === 'pointercancel' ? 0 : 1,
    clientX:rect.left + coordinate(data.x) * scale, clientY:rect.top + coordinate(data.y) * scale }));
}

/**
 * 枠（frame）の橋の知らせを受けて、紙の高さとホイールを扱う。source は枠の中身が替わったことの印（URL など）。
 * 替わったら（枠の中で読み直した・移ったときも）、窓に合わせて伸びる作りの見分けをやり直す
 */
export function useHtmlPaper(frame: RefObject<HTMLIFrameElement | null>, source: unknown) {
  useEffect(() => {
    let state = PAPER_START;
    const node = frame.current;
    const restart = () => { state = PAPER_START; };
    node?.addEventListener('load', restart);
    const receive = (event: MessageEvent) => {
      const target = frame.current;
      if (!target?.contentWindow || event.source !== target.contentWindow) return;
      const data = event.data as Record<string, unknown> | null;
      if (data?.type === 'pleiad-preview-size' && typeof data.height === 'number' && typeof data.view === 'number'
        && Number.isFinite(data.height) && Number.isFinite(data.view)) {
        // 高さは中の文書の窓（枠の線を除いた clientHeight）で比べ、枠の線の分を足して当てる
        const next = paperStep(state, { height:data.height, view:data.view }, target.clientHeight);
        state = next.state;
        if (state.screen) { target.style.removeProperty('height'); target.dataset.paper = 'screen'; }
        else if (next.height !== undefined) {
          target.style.height = `${next.height + target.offsetHeight - target.clientHeight}px`;
          target.dataset.paper = 'content';
        }
        return;
      }
      if (data?.type === 'pleiad-preview-wheel') wheelInto(target, data);
      else if (data?.type === 'pleiad-preview-touch') touchInto(target, data);
    };
    window.addEventListener('message', receive);
    return () => { window.removeEventListener('message', receive); node?.removeEventListener('load', restart); };
  }, [frame, source]);
}

// ---- 書いたときの紙の大きさ（scope|ファイル → 幅・高さ）。先に覚えた方を残す（後から開いた文書が自分の大きさで覚え直さない） ----
export type PaperSize = { w: number; h: number; at: number };
const store = new Map<string, PaperSize>();
const listeners = new Set<() => void>();
const keyOf = (scope: string, id: string) => `${scope}|${id}`;
type PaperMessage = { type: 'set'; key: string; size: PaperSize } | { type: 'hello' };
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('pleiad-preview-paper') : null;
const notify = () => { for (const listener of listeners) listener(); };
const sized = (size: unknown): size is PaperSize => {
  const value = size as PaperSize | null;
  return !!value && [value.w, value.h, value.at].every(n => typeof n === 'number' && Number.isFinite(n) && n > 0);
};
function put(key: string, size: PaperSize) {
  const had = store.get(key);
  if (had && had.at <= size.at) return false;
  store.set(key, size);
  return true;
}
channel?.addEventListener('message', ({ data }: MessageEvent<PaperMessage>) => {
  if (data?.type === 'set' && typeof data.key === 'string' && sized(data.size)) { if (put(data.key, data.size)) notify(); }
  else if (data?.type === 'hello') for (const [key, size] of store) channel.postMessage({ type:'set', key, size });
});
channel?.postMessage({ type:'hello' });

export function paperGet(scope: string, id: string) { return store.get(keyOf(scope, id)) ?? null; }
export function paperKeep(scope: string, id: string, w: number, h: number) {
  const key = keyOf(scope, id), size = { w:Math.round(w), h:Math.round(h), at:Date.now() };
  if (!sized(size) || !put(key, size)) return;
  channel?.postMessage({ type:'set', key, size });
  notify();
}
export function paperWatch(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
