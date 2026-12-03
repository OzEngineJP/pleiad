// 送った直後の添付画像（docs/design-system.md「送った直後の添付画像」）。
// 送った瞬間の吹き出しに、入力欄の添付を仮の添付（provisional）として渡し、本文の印の位置に画像の枠を置く。パスの字は一度も出さない。
// 枠の寸法は先に取る（入力欄で読めた縦横。分からなければ 240 × 144 = 5:3 で取り、読めたら実寸へ 240ms で動く）。
// 0〜150ms は無地の枠、150ms を越えたら光（1.6 秒で左から右へ）、読めたら 240ms のフェードで差し替える。
// 読めなかったら同じ枠の大きさのまま「読み込めませんでした」と「もう一度」。
import { t } from './i18n.mjs';
import { loadReactEntry } from './react-entry.mjs';

/** 縮小の最大（style.css の .msg-att-zoom img と同じ。700px 以下は 220px） */
const MAX_H = 144;
const maxWidth = () => (typeof matchMedia === 'function' && matchMedia('(max-width:700px)').matches ? 220 : 240);
export const SLOW_MS = 150;

/** 縦横から枠の大きさ。縮小の最大に収め、拡大はしない。分からなければ 5:3 の最大 */
export function frameSize(width, height, max = maxWidth()) {
  const w = Number(width), h = Number(height);
  if (!(w > 0 && h > 0)) return { width: max, height: Math.round(max * MAX_H / 240), known: false };
  const k = Math.min(1, max / w, MAX_H / h);
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)), known: true };
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** 仮の画像 1 件の HTML（枠と名前）。中身は hydrateFrames が読み込む */
export function pendingImageHtml({ name, src, path, width, height }) {
  const size = frameSize(width, height);
  const label = esc(t('chat.attach.imageLoading', { name }));
  return `<figure class="msg-att msg-att-img msg-att-pending"><span class="att-frame" role="img" aria-label="${label}" data-src="${esc(src)}"` +
    ` data-name="${esc(name)}" data-path="${esc(path)}" data-known="${size.known ? 1 : 0}" style="width:${size.width}px;height:${size.height}px">` +
    `<span class="att-glint" aria-hidden="true"></span></span><figcaption>${esc(name)}</figcaption></figure>`;
}

const mounted = new WeakMap();

/** Repainted message bodies release their previous image frames. */
export async function hydrateFrames(root) {
  const previous = mounted.get(root);
  const current = { views: [] };
  const frames = [...root.querySelectorAll('.att-frame[data-src]')];
  if (frames.length) mounted.set(root, current);
  else mounted.delete(root);
  if (previous) {
    await Promise.resolve();
    for (const view of previous.views) view.dispose();
  }
  if (!frames.length) return;
  const { mountPendingAttachment } = await loadReactEntry();
  if (mounted.get(root) !== current) return;
  for (const frame of frames) {
    if (root.contains(frame)) current.views.push(mountPendingAttachment(frame));
  }
}
