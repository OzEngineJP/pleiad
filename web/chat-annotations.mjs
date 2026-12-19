// 会話の中のパスの無い絵（画像・Mermaid の図）に付いたコメントと書き込みを、印を描き込んだ PNG にする。
// 送る発言に添付して、AI が文（「14:05 の回答の画像 1・添付の画像 2」）と絵を結び付けられるようにする（web/composer/chat-delivery.mjs が送るときに使う）。
//
// 絵は会話の DOM（web/chat-ref.mjs の findChatItem）から探す。大きさはプレビューの doc と同じ決め方
// （画像は naturalWidth・naturalHeight、Mermaid は img の width・height の属性）。描き方もプレビューの書き出し
// （web/ui/preview/snapshot.ts）と同じで、書き込みは doc の px、コメントの印は中身の割合（x・y・w・h）を掛けて置く。
// 作れないとき（絵が会話に無い・読み込めない・外の origin で canvas が汚れる）は、
// その絵を入れずに返す（送る側は文だけを送る）。可視化は iframe の中なので絵として扱わない（PNG にしない）。
//
// 読み込み時にブラウザーのグローバル（document・OffscreenCanvas など）を触らない（Node の試験から import される）。
import { findChatItem } from './chat-ref.mjs';
import { ATTACH_MAX_BYTES } from './attach-upload.mjs';
import { filePlans, filePictureName, inkEntries } from './preview-ink.mjs';

/** パスの無い絵として PNG にする種類（doc・code・html は絵として見えない・可視化は iframe の中なので対象外） */
const PICTURE_WHAT = new Set(['image', 'mermaid']);
/** 書き出す画像の長い辺の上限（web/ui/preview/snapshot.ts の LONG_SIDE と同じ。大きすぎる絵は縮める） */
const LONG_SIDE = 2400;
/** 上限に収めるためにこれより小さくするなら諦める（画素） */
const MIN_SIDE = 32;
const CHAT_ID = /^chat:(.+):([a-z]+):(\d+)$/;
const fileKey = id => String(id).replace(/[\\]/g, '/');

/** chat:<発言の時刻>:<種類>:<番号> を分ける。合わなければ null */
export function parseChatId(id) {
  const m = CHAT_ID.exec(String(id ?? ''));
  return m ? { at: m[1], what: m[2], n: Number(m[3]) } : null;
}

/**
 * 添付ける絵の一覧を、コメント（送るコメントの列。番号は 1 から）と書き込みの写し（inkSnapshot の Map）から作る。
 * パスのあるコメント・行のコメント（ソースを見るもの）・絵でないものは入れない。書き込みだけの絵も入れる（印は無く書き込みだけ）。
 * @returns {{ id: string, what: string, ref: { time: string, what: string, n: number } | null, n: number,
 *   marks: { id: string, n: number, kind: 'point' | 'area', x: number, y: number, w: number, h: number }[],
 *   ink: object[] }[]}
 */
export function picturePlan(notes = [], ink = null, scope = '') {
  const pictures = new Map();
  const entry = (id, ref) => {
    let p = pictures.get(id);
    if (!p) {
      const parsed = parseChatId(id);
      const what = ref?.what ?? parsed?.what ?? '';
      p = { id, what, ref: ref ?? null, n: ref?.n ?? parsed?.n ?? 1, marks: [], ink: [] };
      pictures.set(id, p);
    } else if (!p.ref && ref) {
      p.ref = ref;
      p.n = ref.n;
    }
    return p;
  };
  for (const [index, c] of (notes ?? []).entries()) {
    if (c?.path || !c?.ref || !PICTURE_WHAT.has(c.ref.what)) continue;
    if (c.kind === 'lines' || c.view === 'source') continue;
    entry(fileKey(c.file), c.ref).marks.push({ id: c.id, n: index + 1, kind: c.kind === 'area' ? 'area' : 'point', x: c.x, y: c.y, w: c.w ?? 0, h: c.h ?? 0 });
  }
  const entries = ink instanceof Map ? ink : ink && typeof ink === 'object' ? Object.entries(ink) : [];
  const prefix = scope ? `${scope}|` : '';
  for (const [key, items] of entries) {
    if (!prefix || typeof key !== 'string' || !key.startsWith(prefix) || !Array.isArray(items) || !items.length) continue;
    // 鍵は `${scope}|${fileKey(id)}|${view}`（web/ui/preview/ink.ts の keyOf）
    const rest = key.slice(prefix.length);
    const cut = rest.lastIndexOf('|');
    if (cut < 0) continue;
    const id = rest.slice(0, cut), view = rest.slice(cut + 1);
    const parsed = parseChatId(id);
    if (!parsed || !PICTURE_WHAT.has(parsed.what) || view === 'source') continue;
    entry(fileKey(id), null).ink.push(...items);
  }
  return [...pictures.values()];
}

/** 会話内の図と、開いているプレビューに画像を頼めるファイル。 */
export function attachmentPlans({ scope, sent }, notes, entries, capture) {
  const plans = picturePlan(notes, sent.ink, scope);
  if (typeof capture === 'function') plans.push(...filePlans(notes, entries));
  return plans;
}

/** 画像にする予定だった書き込みのうち、添付できなかった分を送信後の消去対象から外す。 */
export function keepUnattachedInk({ scope, sent }, plans) {
  if (!sent.ink?.size) return false;
  const planned = new Map(plans.map(plan => [plan.id, plan.view]));
  const delivered = new Map(sent.ink);
  for (const key of sent.ink.keys()) {
    const cut = key.lastIndexOf('|');
    const file = key.slice(scope.length + 1, cut);
    if (!planned.has(file)) continue;
    const view = key.slice(cut + 1);
    const capturedView = planned.get(file);
    const included = capturedView ? view === capturedView : view !== 'source';
    if (!included || !sent.pictures?.has(file)) delivered.delete(key);
  }
  if (delivered.size === sent.ink.size) return false;
  sent.ink = delivered;
  return true;
}

/** var(--tag-red) のような色を、el から見た実際の色へ（snapshot.ts と同じ） */
function resolve(css, value) {
  const name = /^var\((--[\w-]+)\)$/.exec(value)?.[1];
  return name ? css?.getPropertyValue?.(name)?.trim() || '#000' : value;
}

const inkVar = c => (c === 'ink' ? 'var(--ink)' : `var(--tag-${c})`);

/** 書き込み（doc の px）を描く（snapshot.ts の drawInk と同じ） */
function drawInk(ctx, items, k, css, width) {
  const stroke = Math.max(3, width / 400);
  const halo = resolve(css, 'var(--surface-qr)');
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const path = (item) => {
    ctx.beginPath();
    if (item.t === 'rect') {
      ctx.roundRect(item.x * k, item.y * k, item.w * k, item.h * k, 3);
      return;
    }
    item.pts.forEach(([x, y], index) => {
      if (index) ctx.lineTo(x * k, y * k); else ctx.moveTo(x * k, y * k);
    });
  };
  for (const item of items) {
    path(item);
    ctx.strokeStyle = halo;
    ctx.lineWidth = stroke + 4;
    ctx.stroke();
    ctx.strokeStyle = resolve(css, inkVar(item.c));
    ctx.lineWidth = stroke;
    ctx.stroke();
  }
}

/** コメントの印（番号の札と範囲。doc の px）を描く（snapshot.ts の drawMarks と同じ） */
function drawMarks(ctx, marks, k, css, width) {
  const unit = Math.max(1, width / 800);
  const halo = resolve(css, 'var(--surface-qr)');
  ctx.lineJoin = 'round';
  for (const mark of marks.filter(value => value.kind === 'area')) {
    ctx.beginPath();
    ctx.roundRect(mark.x * k, mark.y * k, mark.w * k, mark.h * k, 6 * unit);
    ctx.strokeStyle = halo;
    ctx.lineWidth = 4 * unit;
    ctx.stroke();
    ctx.strokeStyle = resolve(css, 'var(--line-blue)');
    ctx.lineWidth = 2 * unit;
    ctx.stroke();
  }
  const r = 11 * unit;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `700 ${12 * unit}px ${css?.getPropertyValue?.('--font')?.trim() || 'sans-serif'}`;
  for (const mark of marks) {
    const x = mark.x * k, y = mark.y * k;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = resolve(css, 'var(--surface-console)');
    ctx.fill();
    ctx.strokeStyle = halo;
    ctx.lineWidth = 2 * unit;
    ctx.stroke();
    ctx.fillStyle = resolve(css, 'var(--ink-console)');
    ctx.fillText(String(mark.n), x, y);
  }
}

/**
 * 1 枚の絵に書き込みと印を重ねた PNG を作る。大きい絵は LONG_SIDE に収め、それでも上限（maxBytes）を超えるときは
 * もう半分に縮める。縮め切れない・描けない（汚れた canvas など）ときは null
 * @returns {Promise<{ blob: Blob, width: number, height: number } | null>}
 */
export async function renderPicture({ source, dw, dh, ink = [], marks = [], element, maxBytes = ATTACH_MAX_BYTES }) {
  if (!(dw > 0 && dh > 0)) return null;
  let k = Math.min(1, LONG_SIDE / Math.max(dw, dh, 1));
  for (;;) {
    const width = Math.max(1, Math.round(dw * k)), height = Math.max(1, Math.round(dh * k));
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(source, 0, 0, width, height);
    const css = getComputedStyle(element);
    if (ink.length) drawInk(ctx, ink, k, css, width);
    if (marks.length) drawMarks(ctx, marks, k, css, width);
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    if (!blob) return null;
    if (blob.size <= maxBytes) return { blob, width, height };
    if (Math.min(width, height) <= MIN_SIDE) return null;
    k *= 0.5;
  }
}

/** 要素の中の最初の img（子をたどる。web 全体の DOM 操作の基準を増やさないよう querySelector は使わない） */
function imgInside(node) {
  for (const child of node?.children ?? []) {
    if (child.tagName === 'IMG') return child;
    const found = imgInside(child);
    if (found) return found;
  }
  return null;
}

/** 会話の DOM の要素から、描く絵と大きさ（doc の px）を取り出す。描けない種類は null */
function pictureOf(item, what) {
  if (!item) return null;
  if (what === 'image') {
    const img = item.tagName === 'IMG' ? item : imgInside(item);
    if (!img || !(img.naturalWidth > 0) || !(img.naturalHeight > 0)) return null;
    return { source: img, element: img, dw: img.naturalWidth, dh: img.naturalHeight };
  }
  if (what === 'mermaid') {
    // 会話の Mermaid は md-mermaid の中の img.md-mermaid-image（web/ui/history/MermaidDiagram.tsx）
    const img = imgInside(item);
    if (!img) return null;
    // 会話の Mermaid は img の width・height の属性が doc の大きさ（web/ui/history/MermaidDiagram.tsx の mermaidImage）
    const w = Number(img.getAttribute?.('width')) || img.width || img.naturalWidth;
    const h = Number(img.getAttribute?.('height')) || img.height || img.naturalHeight;
    if (!(w > 0 && h > 0)) return null;
    if (typeof img.naturalWidth === 'number' && !(img.naturalWidth > 0)) return null;
    return { source: img, element: img, dw: w, dh: h };
  }
  return null;
}

/** 添付の名前。パスの無い絵を指す言葉（回答の画像 1・回答の図 1）に -コメント を付ける（モックの attName） */
export function pictureName(plan, locale) {
  const what = plan.ref?.what ?? plan.what;
  const n = plan.ref?.n ?? plan.n ?? 1;
  if (locale === 'en') return `${what === 'image' ? `reply-image-${n}` : `reply-diagram-${n}`}-comment.png`;
  return `${what === 'image' ? `回答の画像${n}` : `回答の図${n}`}-コメント.png`; // i18n-ignore: 添付のファイル名（パスの無い絵を指す言葉。モックの attName と同じ）
}

const uniqueName = (name, used) => {
  let candidate = name, i = 1;
  while (used.has(candidate)) { i++; candidate = name.replace(/\.png$/i, `-${i}.png`); }
  used.add(candidate);
  return candidate;
};

/**
 * 送るコメントと書き込みのうち、絵にするものを PNG にする（1 ファイル・1 枚）。
 * パスの無い絵（画像・Mermaid の図）は会話の DOM から描き、パスのあるファイル（書き込みかコメントの札があるもの）は
 * 開いているプレビューに頼んで、書き込みと札を重ねた表示の絵を作ってもらう（capture）。
 * 作れた絵だけを返す（作れない絵は入れない）。commentIds はその絵の印として描いたコメントの id。
 * @param {object} o
 * @param {string} o.scope 会話の id（書き込みの鍵の頭）
 * @param {object[]} [o.notes] 送るコメント（web/ui/preview/comments.ts の PvComment）
 * @param {Map<string, object[]>|null} [o.ink] 書き込みの写し（inkSnapshot の Map）
 * @param {Map<string, object>|null} [o.inkMeta] 書き込みのファイルの情報の写し（inkMetaSnapshot の Map）
 * @param {string} [o.locale] 会話の言語（'en' なら英語の名前）
 * @param {Document|object|null} [o.root] 絵を探す会話の DOM（既定は document）
 * @param {Function} [o.findItem] 絵を探す関数（試験で差し替える。既定は findChatItem）
 * @param {Function} [o.capture] パスのあるファイルの PNG を作る（{ scope, id, view, items } → { blob, width, height } | null）
 * @returns {Promise<{ id: string, name: string, blob: Blob, width: number, height: number, commentIds: string[] }[]>}
 */
export async function annotatePictures({
  scope, notes = [], ink = null, inkMeta = null, locale = 'ja', root = typeof document !== 'undefined' ? document : null,
  findItem = findChatItem, capture = null,
} = {}) {
  const out = [];
  const used = new Set();
  const plans = picturePlan(notes, ink, scope);
  if (root && plans.length) {
    for (const plan of plans) {
      try {
        const item = findItem(plan.id, root);
        const pic = pictureOf(item, plan.ref?.what ?? plan.what);
        if (!pic) continue;
        // コメントの印は中身の割合 → doc の px（web/ui/preview/CommentLayer.tsx の commentBox と同じ）
        const marks = plan.marks.map(m => ({ n: m.n, kind: m.kind, x: m.x * pic.dw, y: m.y * pic.dh, w: m.w * pic.dw, h: m.h * pic.dh }));
        const shot = await renderPicture({ source: pic.source, dw: pic.dw, dh: pic.dh, ink: plan.ink, marks, element: pic.element });
        if (!shot?.blob) continue;
        out.push({
          id: plan.id, name: uniqueName(pictureName(plan, locale), used), blob: shot.blob, width: shot.width, height: shot.height,
          commentIds: plan.marks.map(m => m.id),
        });
      } catch {
        // 作れない絵（読み込めない・外の origin で canvas が汚れる）は入れない。送る側は文だけを送る
      }
    }
  }
  // パスのあるファイル（書き込み・コメントの札）。開いているプレビューが作れなければ入れない
  if (typeof capture === 'function') {
    const entries = inkEntries(scope, ink, inkMeta);
    for (const plan of filePlans(notes, entries)) {
      try {
        const items = entries.find(entry => entry.file === plan.id && entry.view === plan.view)?.items ?? [];
        const shot = await capture({ scope, id: plan.id, view: plan.view, items });
        if (!shot?.blob) continue;
        out.push({
          id: plan.id, name: uniqueName(filePictureName(plan, locale), used), blob: shot.blob,
          width: shot.width ?? 0, height: shot.height ?? 0, commentIds: plan.commentIds ?? [],
        });
      } catch {
        // 作れないファイルは入れない。送る側は文だけを送る
      }
    }
  }
  return out;
}
