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
export async function snapshot({ source, crop, items, element, upscale = 1 }: {
  source: CanvasImageSource; crop: Box; items: readonly InkItem[]; element: Element; upscale?: number;
}) {
  const k = Math.min(upscale, LONG_SIDE / Math.max(crop.w, crop.h, 1));
  const width = Math.max(1, Math.round(crop.w * k)), height = Math.max(1, Math.round(crop.h * k));
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('unavailable');
  ctx.drawImage(source, 0, 0, width, height);
  if (items.length) drawInk(ctx, items, crop, k, getComputedStyle(element), width);
  return canvas.convertToBlob({ type:'image/png' });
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
