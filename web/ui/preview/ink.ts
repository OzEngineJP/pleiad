// プレビューの書き込み（えんぴつの線・四角）。座標は中身（doc）の座標で持ち、拡大しても形が崩れない。
// 書き込みは下書き: 会話（scope）ごと・ファイル・表示ごとに手元にだけ持ち、送る文に添えた絵（添付の PNG にしたもの）の分だけを送れた後に消す（inkClearSent）。
// 窓を移しても（右パネル ⇄ モーダル）同じ保管から読むので、描いたものは残る。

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
const listeners = new Set<() => void>();
const keyOf = (scope: string, id: string, view: string) => `${scope}|${id}|${view}`;
type InkMessage = { type: 'set'; key: string; items: InkItem[] } | { type: 'clear'; scope: string } | { type: 'hello' };
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('pleiad-preview-ink') : null;
const notify = () => { for (const listener of listeners) listener(); };
function put(key: string, items: InkItem[]) { if (items.length) store.set(key, items); else store.delete(key); }
function drop(scope: string) { for (const key of [...store.keys()]) if (key.startsWith(`${scope}|`)) store.delete(key); }
channel?.addEventListener('message', ({ data }: MessageEvent<InkMessage>) => {
  if (data?.type === 'set' && typeof data.key === 'string' && Array.isArray(data.items)) put(data.key, data.items);
  else if (data?.type === 'clear' && typeof data.scope === 'string') drop(data.scope);
  else if (data?.type === 'hello') { for (const [key, items] of store) channel.postMessage({ type:'set', key, items }); return; }
  else return;
  notify();
});
channel?.postMessage({ type:'hello' });

/** 無いときはいつも同じ空の配列（useSyncExternalStore が同じ値と見られるように） */
const NONE: InkItem[] = [];
export function inkGet(scope: string, id: string, view: string) { return store.get(keyOf(scope, id, view)) ?? NONE; }
export function inkSet(scope: string, id: string, view: string, items: InkItem[]) {
  const key = keyOf(scope, id, view);
  put(key, items);
  channel?.postMessage({ type:'set', key, items });
  notify();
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
 * 送った分の書き込みだけを消す。送る文に添えた絵（pictures: 添付の PNG にした絵のファイルの鍵）の書き込みだけを消し、
 * 送っていないファイル（パスのある画像など、書き込みを送る文にも添付にも入れないもの）の書き込みは下書きのまま残す。
 * 写しのときと同じ物（同じ参照）を消し、送っている間に描いた・動かした物は残す
 */
export function inkClearSent(scope: string, snapshot: InkSnapshot, pictures: Iterable<string> = []) {
  const sentFiles = new Set(pictures);
  if (!sentFiles.size) return;
  let changed = false;
  for (const [key, sent] of snapshot) {
    if (!sent.length || !key.startsWith(`${scope}|`)) continue;
    const rest = key.slice(scope.length + 1);
    const cut = rest.lastIndexOf('|');
    if (cut < 0 || !sentFiles.has(rest.slice(0, cut))) continue;
    const current = store.get(key);
    if (!current) continue;
    const keep = current.filter(item => !sent.includes(item));
    if (keep.length === current.length) continue;
    put(key, keep);
    channel?.postMessage({ type:'set', key, items:keep });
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
