// 画像の書き出し（保存・コピー）。見えている絵（画像・動画のこま・PDF のページ）に書き込みを重ねて PNG にする。
// 書き込みは doc の座標で持っているので、書き出す範囲（crop）と倍率で絵の上へ写す。
import { inkVar, type Box, type InkItem } from './ink';

/** 書き出す画像の長い辺の上限（大きすぎる画像は縮める） */
const LONG_SIDE = 2400;

/** var(--tag-red) のような色を、el から見た実際の色へ */
function resolve(css: CSSStyleDeclaration, value: string) {
  const name = /^var\((--[\w-]+)\)$/.exec(value)?.[1];
  return name ? css.getPropertyValue(name).trim() || '#000' : value;
}

function drawInk(ctx: OffscreenCanvasRenderingContext2D, items: readonly InkItem[], crop: Box, k: number, css: CSSStyleDeclaration, width: number) {
  const stroke = Math.max(3, width / 400);
  const halo = resolve(css, 'var(--surface-qr)');
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const path = (item: InkItem) => {
    ctx.beginPath();
    if (item.t === 'rect') {
      ctx.roundRect((item.x - crop.x) * k, (item.y - crop.y) * k, item.w * k, item.h * k, 3);
      return;
    }
    item.pts.forEach(([x, y], index) => {
      const px = (x - crop.x) * k, py = (y - crop.y) * k;
      if (index) ctx.lineTo(px, py); else ctx.moveTo(px, py);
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

/**
 * source は crop の範囲をちょうど覆う絵（画像・動画・PDF のページのキャンバス）。
 * items が空なら絵だけ。upscale は小さい絵を大きく書き出す上限（PDF のページ）。
 */
export async function snapshot({ source, crop, items, element, upscale = 1, marks = [] }: {
  source: CanvasImageSource; crop: Box; items: readonly InkItem[]; element: Element; upscale?: number; marks?: readonly SnapMark[];
}) {
  const k = Math.min(upscale, LONG_SIDE / Math.max(crop.w, crop.h, 1));
  const width = Math.max(1, Math.round(crop.w * k)), height = Math.max(1, Math.round(crop.h * k));
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('unavailable');
  ctx.drawImage(source, 0, 0, width, height);
  const css = getComputedStyle(element);
  if (items.length) drawInk(ctx, items, crop, k, css, width);
  if (marks.length) drawMarks(ctx, marks, crop, k, css, width);
  return canvas.convertToBlob({ type:'image/png' });
}

/** コメントの札（番号）と範囲。doc の座標。書き出しにも見えているとおりに載せる */
export type SnapMark = { n: number; kind: 'point' | 'area'; x: number; y: number; w: number; h: number };

/** 書き出す範囲にかかる札だけ */
export const marksIn = (marks: readonly SnapMark[], crop: Box) => marks.filter(mark =>
  mark.x + mark.w >= crop.x && mark.x <= crop.x + crop.w && mark.y + mark.h >= crop.y && mark.y <= crop.y + crop.h);

function drawMarks(ctx: OffscreenCanvasRenderingContext2D, marks: readonly SnapMark[], crop: Box, k: number, css: CSSStyleDeclaration, width: number) {
  const unit = Math.max(1, width / 800);
  const halo = resolve(css, 'var(--surface-qr)');
  ctx.lineJoin = 'round';
  for (const mark of marks.filter(value => value.kind === 'area')) {
    ctx.beginPath();
    ctx.roundRect((mark.x - crop.x) * k, (mark.y - crop.y) * k, mark.w * k, mark.h * k, 6 * unit);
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
  ctx.font = `700 ${12 * unit}px ${css.getPropertyValue('--font').trim() || 'sans-serif'}`;
  for (const mark of marks) {
    const x = (mark.x - crop.x) * k, y = (mark.y - crop.y) * k;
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

/** 入力欄の束に載せる小さな絵（data: の URL）。札は束の側で重ねるので絵だけ */
const THUMB_W = 176, THUMB_H = 112;
export async function thumbnail(source: CanvasImageSource, crop: Box) {
  const k = Math.min(THUMB_W / Math.max(crop.w, 1), THUMB_H / Math.max(crop.h, 1), 1);
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(crop.w * k)), Math.max(1, Math.round(crop.h * k)));
  const ctx = canvas.getContext('2d');
  if (!ctx) return undefined;
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  const blob = await canvas.convertToBlob({ type:'image/webp', quality:.8 });
  return new Promise<string | undefined>(done => {
    const reader = new FileReader();
    reader.onload = () => done(typeof reader.result === 'string' ? reader.result : undefined);
    reader.onerror = () => done(undefined);
    reader.readAsDataURL(blob);
  });
}

/** 書き出す名前: 名前（拡張子なし）[-p ページ][-書き込み].png */
export function snapshotName(name: string, page: number | undefined, withInk: boolean, inkWord: string) {
  const base = name.replace(/\.[^.\\/]+$/, '') || 'image';
  return `${base}${page ? `-p${page}` : ''}${withInk ? `-${inkWord}` : ''}.png`;
}

/** svg の文字を絵として読み込む（mermaid・svg の「画像としてコピー」） */
export function svgImage(svg: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('unavailable'));
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });
}

export async function copyPng(blob: Promise<Blob>) {
  await navigator.clipboard.write([new ClipboardItem({ 'image/png':blob })]);
}
