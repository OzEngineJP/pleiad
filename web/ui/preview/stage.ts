// プレビューの表示面の幾何（モック pages/02/viewer.js と同じ決め方）。
// 中身（doc）は world の中で左上を原点に置き、world を translate(px, py) scale(z) で動かす。

import { ZSTEPS } from './Head';

export type View = { z: number; px: number; py: number; fit: boolean };
export type Geometry = View & { W: number; H: number; dw: number; dh: number };

/** 面の余白（上・左右）と下の余白（動画は操作の帯の分だけ広い） */
export const PAD = 24;
export const padBottom = (video: boolean) => video ? 64 : PAD;
export const Z_MIN = .1;
export const Z_MAX = 8;
/**
 * 「全体を表示」の倍率。絵は面に収める（画像は 100% より大きくしない）、PDF は幅を合わせて 100% まで。
 * 文書（テキスト）は 100% で開く（長い行は縮めず、横に動かして読む）
 */
export function fitZ(g: Pick<Geometry, 'W' | 'H' | 'dw' | 'dh'>, picture: boolean, pdf: boolean, image: boolean, video: boolean, inset = 0) {
  if (!g.dw || !g.dh) return 1;
  if (picture) return Math.max(.05, Math.min((g.W - PAD * 2) / g.dw, (g.H - inset - PAD - padBottom(video)) / g.dh, image ? 1 : 4));
  if (pdf) return Math.max(.05, Math.min(1, (g.W - PAD * 2) / g.dw));
  return 1;
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** 中身が面より小さければ真ん中（文書の縦は上）、大きければ余白を残して端で止める。inset は面の下を覆う物の高さ */
export function clampPan(g: Geometry, picture: boolean, video: boolean, inset = 0): Geometry {
  const cw = g.dw * g.z, ch = g.dh * g.z, pb = padBottom(video), avail = g.H - inset;
  const px = cw <= g.W - PAD * 2 ? (g.W - cw) / 2 : clamp(g.px, g.W - cw - PAD, PAD);
  const py = ch <= avail - PAD - pb ? picture ? PAD + (avail - PAD - pb - ch) / 2 : PAD : clamp(g.py, avail - pb - ch, PAD);
  return { ...g, px, py };
}

/** 面の点（sx, sy）を動かさずに倍率を変える */
export function zoomAt(g: Geometry, nz: number, sx: number, sy: number): Geometry {
  const z = clamp(nz, Z_MIN, Z_MAX);
  const cx = (sx - g.px) / g.z, cy = (sy - g.py) / g.z;
  return { ...g, z, px: sx - cx * z, py: sy - cy * z, fit: false };
}

/** ＋・− の次の段 */
export function stepZ(z: number, dir: 1 | -1) {
  if (dir > 0) return ZSTEPS.find(value => value > z * 1.01) ?? Z_MAX;
  return [...ZSTEPS].reverse().find(value => value < z * .99) ?? Z_MIN;
}

/** 全体を表示: 倍率を合わせ、まず左上に寄せてから端で止める（大きな文書は左上から始まる） */
export function fitted(g: Geometry, picture: boolean, pdf: boolean, image: boolean, video: boolean, inset = 0): Geometry {
  return clampPan({ ...g, z: fitZ(g, picture, pdf, image, video, inset), px: 1e6, py: 1e6, fit: true }, picture, video, inset);
}
