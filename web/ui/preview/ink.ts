// プレビューの書き込み（えんぴつの線・四角）。座標は中身（doc）の座標で持ち、拡大しても形が崩れない。
// 書き込みは下書き: 会話（scope）ごと・ファイル・表示ごとに手元にだけ持ち、送れた後に送った分だけを消す（inkClearSent）。
// ファイルの名前・種類・中身の大きさ（メタ）も同じ鍵で持ち、束・送る文・PNG の添付が位置の割合を出せるようにする。
// 窓を移しても（右パネル ⇄ モーダル）同じ保管から読むので、描いたものは残る。
import type { ChatRef } from './comments';
import { applyChanges, changes, windowId, type Changes } from './draft-sync';

/** 書き込みのファイルの情報（位置の割合と、送る文・束のファイル名に使う） */
export type InkMeta = {
  path?: string;
  name: string;
  fileKind: string;
  ref?: ChatRef;
  dw: number;
  dh: number;
  pdf?: { count: number; pageW: number; pageH: number; gap: number };
};

export const INK_COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'ink'] as const;
export type InkColor = typeof INK_COLORS[number];
export type InkLine = { t: 'line'; c: InkColor; pts: number[][] };
export type InkRect = { t: 'rect'; c: InkColor; x: number; y: number; w: number; h: number };
export type InkItem = InkLine | InkRect;
export type Box = { x: number; y: number; w: number; h: number };
export type Corner = 'nw' | 'ne' | 'sw' | 'se';

/** 色の変数（svg の fill・stroke にだけ使う。黒は文字の色） */
export const inkVar = (color: InkColor) => color === 'ink' ? 'var(--ink)' : `var(--tag-${color})`;

/** 四角が小さすぎて捨てる大きさ（doc の px）と、点のコメントと範囲のコメントを分ける大きさ */
export const RECT_MIN = 4;
export const AREA_MIN = 6;

export function rectOf(a: number[], b: number[]): Box {
  return { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(a[0] - b[0]), h: Math.abs(a[1] - b[1]) };
}

export function inkBox(item: InkItem): Box {
  if (item.t === 'rect') return { x: item.x, y: item.y, w: item.w, h: item.h };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of item.pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function inkMove(item: InkItem, dx: number, dy: number): InkItem {
  return item.t === 'rect' ? { ...item, x: item.x + dx, y: item.y + dy } : { ...item, pts: item.pts.map(([x, y]) => [x + dx, y + dy]) };
}

/** 四角の角（k）を doc の点（x, y）へ。反対の角は動かさない */
export function inkResize(item: InkRect, k: Corner, x: number, y: number): InkRect {
  const fx = k.includes('w') ? item.x + item.w : item.x;
  const fy = k.includes('n') ? item.y + item.h : item.y;
  return { ...item, ...rectOf([fx, fy], [x, y]) };
}

/** 線の d。2 点未満は描かない */
export function lineD(pts: number[][]) {
  return pts.map(([x, y], i) => `${i ? 'L' : 'M'}${round(x)} ${round(y)}`).join('');
}
const round = (n: number) => Math.round(n * 10) / 10;

// 保管: scope（会話）|ファイル|表示 → 書き込み。描き終えるたびに書く（窓を閉じても下書きとして残る）
// 右パネルのページ（iframe）とモーダル（本体の画面）は別の文書なので、同じ origin の BroadcastChannel で写し合う。
// 後から開いた文書は hello を送り、持っている側が全部を返す
const store = new Map<string, InkItem[]>();
/** 書き込みのファイルの情報（鍵は書き込みと同じ）。書き込みが無くなったら消す */
const metas = new Map<string, InkMeta>();
/** 束（CommentTray）が useSyncExternalStore で見る版。書き込み・メタが変わるたびに進む */
let revision = 0;
/** 入力欄の行を押したとき、開いたプレビューで選ぶ書き込み（commentFocus と同じく、開き終える前に届くので読むまで持つ） */
const focus = new Map<string, { file: string; view: string; key: string }>();
const listeners = new Set<() => void>();
const keyOf = (scope: string, id: string, view: string) => `${scope}|${id}|${view}`;
// 図形は編集のたびに新しいオブジェクトになる。同じ形の別の図形とは区別し、窓をまたぐときは印も渡す。
const keys = new WeakMap<InkItem, string>();
const sender = windowId();
let serial = 0;
export function inkKey(item: InkItem) {
  let key = keys.get(item);
  if (!key) { key = sender + ':' + ++serial; keys.set(item, key); }
  return key;
}
type InkMessage =
  | { type: 'set'; key: string; delta: Changes<InkItem>; to?: string; meta?: InkMeta }
  | { type: 'meta'; key: string; meta: InkMeta }
  | { type: 'focus'; scope: string; file: string; view: string; key: string }
  | { type: 'clear'; scope: string }
  | { type: 'hello'; sender: string };
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('pleiad-preview-ink') : null;
const notify = () => { revision++; for (const listener of listeners) listener(); };
function put(key: string, items: InkItem[]) {
  if (items.length) store.set(key, items);
  else { store.delete(key); metas.delete(key); }
}
function drop(scope: string) {
  for (const key of [...store.keys()]) if (key.startsWith(`${scope}|`)) { store.delete(key); metas.delete(key); }
  for (const key of [...metas.keys()]) if (key.startsWith(`${scope}|`)) metas.delete(key);
  focus.delete(scope);
}
const validMeta = (meta: unknown): meta is InkMeta => {
  const value = meta as InkMeta | null;
  return !!value && typeof value === 'object' && typeof value.name === 'string' && typeof value.fileKind === 'string'
    && typeof value.dw === 'number' && Number.isFinite(value.dw) && value.dw > 0
    && typeof value.dh === 'number' && Number.isFinite(value.dh) && value.dh > 0;
};
function putMeta(key: string, meta: InkMeta) {
  const had = metas.get(key);
  if (had && JSON.stringify(had) === JSON.stringify(meta)) return false;
  metas.set(key, meta);
  return true;
}
channel?.addEventListener('message', ({ data }: MessageEvent<InkMessage>) => {
  if (data?.type === 'set' && typeof data.key === 'string' && data.delta && (!data.to || data.to === sender)) {
    for (const row of data.delta.rows) keys.set(row.value, row.id);
    if (validMeta(data.meta) && !metas.has(data.key)) putMeta(data.key, data.meta);
    put(data.key, applyChanges(store.get(data.key) ?? [], data.delta, inkKey));
  }
  else if (data?.type === 'meta' && typeof data.key === 'string' && validMeta(data.meta)) putMeta(data.key, data.meta);
  else if (data?.type === 'focus' && typeof data.scope === 'string' && typeof data.file === 'string'
    && typeof data.view === 'string' && typeof data.key === 'string') focus.set(data.scope, { file:data.file, view:data.view, key:data.key });
  else if (data?.type === 'clear' && typeof data.scope === 'string') drop(data.scope);
  else if (data?.type === 'hello') {
    for (const [key, items] of store) channel.postMessage({ type:'set', key, delta:changes([], items, inkKey), to:data.sender });
    for (const [key, meta] of metas) channel.postMessage({ type:'meta', key, meta });
    for (const [scope, value] of focus) channel.postMessage({ type:'focus', scope, ...value });
    return;
  } else return;
  notify();
});
channel?.postMessage({ type:'hello', sender });

/** 無いときはいつも同じ空の配列（useSyncExternalStore が同じ値と見られるように） */
const NONE: InkItem[] = [];
export function inkGet(scope: string, id: string, view: string) { return store.get(keyOf(scope, id, view)) ?? NONE; }
export function inkSet(scope: string, id: string, view: string, items: InkItem[]) {
  publish(keyOf(scope, id, view), items);
  notify();
}
function publish(key: string, items: InkItem[]) {
  const delta = changes(store.get(key) ?? [], items, inkKey);
  put(key, items);
  channel?.postMessage({ type:'set', key, delta, meta:metas.get(key) });
}
/** 書き込みのファイルの情報を覚える（Preview が中身の大きさを測ったときに呼ぶ） */
export function inkMetaSet(scope: string, id: string, view: string, meta: InkMeta) {
  if (!validMeta(meta)) return;
  const key = keyOf(scope, id, view);
  if (!putMeta(key, meta)) return;
  channel?.postMessage({ type:'meta', key, meta });
  notify();
}
export function inkMetaGet(scope: string, id: string, view: string) { return metas.get(keyOf(scope, id, view)) ?? null; }
/** 送る直前のファイルの情報の写し（inkSnapshot と同じ鍵） */
export type InkMetaSnapshot = Map<string, InkMeta>;
export function inkMetaSnapshot(scope: string): InkMetaSnapshot {
  const out: InkMetaSnapshot = new Map();
  for (const [key, meta] of metas) if (key.startsWith(`${scope}|`)) out.set(key, meta);
  return out;
}
/** その会話の書き込み（ファイル・表示ごと、保管の並びのまま）。ファイルの情報の無いものは入れない */
export function inkEntries(scope: string) {
  const out: { key: string; file: string; view: string; items: InkItem[]; meta: InkMeta }[] = [];
  const prefix = `${scope}|`;
  for (const [key, items] of store) {
    if (!key.startsWith(prefix) || !items.length) continue;
    const rest = key.slice(prefix.length);
    const cut = rest.lastIndexOf('|');
    const meta = metas.get(key);
    if (cut < 0 || !meta) continue;
    out.push({ key, file:rest.slice(0, cut), view:rest.slice(cut + 1), items, meta });
  }
  return out;
}
export function inkRevision() { return revision; }
/** 束の行のごみ箱: その書き込み 1 つを外す */
export function inkRemoveItem(scope: string, id: string, view: string, item: InkItem) {
  const key = keyOf(scope, id, view);
  const current = store.get(key);
  if (!current) return;
  const next = current.filter(value => value !== item);
  if (next.length === current.length) return;
  inkSet(scope, id, view, next);
}
/** そのファイルの書き込みを全部外す（束のファイルの ×。表示が複数あっても全部） */
export function inkRemoveFile(scope: string, file: string) {
  const prefix = `${scope}|${file}|`;
  let changed = false;
  for (const key of [...store.keys()]) {
    if (!key.startsWith(prefix)) continue;
    publish(key, []);
    changed = true;
  }
  if (changed) notify();
}
export function inkFocus(scope: string, file: string, view: string, item: InkItem) {
  const value = { file, view, key:inkKey(item) };
  focus.set(scope, value);
  channel?.postMessage({ type:'focus', scope, ...value });
  notify();
}
/** プレビューが選ぶ（そのファイルのときだけ取り出す。表示が違えば view を合わせてからまた呼ぶ） */
export function inkFocusPeek(scope: string, file: string) {
  const value = focus.get(scope);
  return value && value.file === file ? value : undefined;
}
export function inkFocusTake(scope: string, file: string, view: string) {
  const value = focus.get(scope);
  if (!value || value.file !== file || value.view !== view) return undefined;
  focus.delete(scope);
  return value.key;
}
/** 送ったら呼ぶ（その会話の書き込みを全部消す。ほかの文書の写しも消える） */
export function inkClear(scope: string) {
  drop(scope);
  channel?.postMessage({ type:'clear', scope });
  notify();
}
/** 送る直前の書き込みの写し（送信が成功した後で、送った分だけを消すために使う） */
export type InkSnapshot = Map<string, InkItem[]>;
export function inkSnapshot(scope: string): InkSnapshot {
  const out: InkSnapshot = new Map();
  for (const [key, items] of store) if (key.startsWith(`${scope}|`)) out.set(key, [...items]);
  return out;
}
/**
 * 送った分の書き込みだけを消す。送る文にはすべての書き込みを入れるので、写しの分を全部消す。
 * 送っている間に描いた・動かした物は印が違うので残す。印のない複製だけは中身で照合する。
 * pictures は前の形との呼び出し合わせで残す（使わない）
 */
export function inkClearSent(scope: string, snapshot: InkSnapshot, _pictures: Iterable<string> = []) {
  let changed = false;
  for (const [key, sent] of snapshot) {
    if (!sent.length || !key.startsWith(`${scope}|`)) continue;
    const current = store.get(key);
    if (!current) continue;
    const sentKeys = sent.map(item => keys.get(item) ?? JSON.stringify(item));
    const keep: InkItem[] = [];
    for (const item of current) {
      let at = sentKeys.indexOf(inkKey(item));
      if (at < 0) at = sentKeys.indexOf(JSON.stringify(item));
      if (at >= 0) sentKeys.splice(at, 1); else keep.push(item);
    }
    if (keep.length === current.length) continue;
    publish(key, keep);
    changed = true;
  }
  if (changed) notify();
}
export function inkWatch(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
/** 会話に書き込みがあるか（送る側が書き込みを添えるかの判断に使う） */
export function inkCount(scope: string) {
  let n = 0;
  for (const [key, items] of store) if (key.startsWith(`${scope}|`)) n += items.length;
  return n;
}
