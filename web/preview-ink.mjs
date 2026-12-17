// プレビューの書き込み（線・四角）を、コメントと同じ形（ファイル・位置の割合・種類）に直して扱う。
// 入力欄の上の束（web/ui/preview/CommentTray.tsx）・送る文（web/comment-text.mjs）・PNG の添付（web/chat-annotations.mjs）が
// 同じ並び・同じ位置の言葉を使えるように、ここで 1 か所にまとめる。
// 読み込み時にブラウザーのグローバルを触らない（Node の試験から import される）。

/** 書き込みの箱（doc の px）。web/ui/preview/ink.ts の inkBox と同じ */
export function inkBox(item) {
  if (item.t === 'rect') return { x: item.x, y: item.y, w: item.w, h: item.h };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of item.pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

/** doc の px の箱を割合へ（web/ui/preview/CommentLayer.tsx の placeOf と同じ。PDF はページの中） */
export function inkPlace(meta, item) {
  const box = inkBox(item);
  const pdf = meta?.pdf;
  if (pdf) {
    const stride = pdf.pageH + pdf.gap;
    const index = clamp(Math.floor(box.y / stride), 0, pdf.count - 1);
    const inner = clamp(box.y - index * stride, 0, pdf.pageH);
    const left = clamp(box.x, 0, pdf.pageW);
    return { page: index + 1, x: left / pdf.pageW, y: inner / pdf.pageH,
      w: Math.min(box.w, pdf.pageW - left) / pdf.pageW, h: Math.min(box.h, pdf.pageH - inner) / pdf.pageH };
  }
  const dw = meta?.dw > 0 ? meta.dw : 1, dh = meta?.dh > 0 ? meta.dh : 1;
  const left = clamp(box.x, 0, dw), top = clamp(box.y, 0, dh);
  return { x: left / dw, y: top / dh, w: Math.min(box.w, dw - left) / dw, h: Math.min(box.h, dh - top) / dh };
}

/** 書き込み 1 つを、コメントと同じ形の値にする（whereShort・whereInk にそのまま渡せる） */
export function inkPseudo(entry, item, index) {
  const meta = entry.meta;
  return { id: `ink:${entry.file}:${entry.view}:${index}`, file: entry.file, path: meta.path ?? '', name: meta.name, fileKind: meta.fileKind,
    ...(meta.ref ? { ref: meta.ref } : {}), view: entry.view, ink: item.t, ...inkPlace(meta, item), text: '' };
}

/**
 * 送る直前の写し（inkSnapshot の Map）と書き込みのファイルの情報（inkMetaSnapshot の Map）から、
 * 書き込みのあるファイル・表示ごとの組を、Map の並びのまま作る。情報の無い書き込みは入れない
 */
export function inkEntries(scope, ink = null, meta = null) {
  const out = [];
  if (!(ink instanceof Map)) return out;
  const prefix = scope ? `${scope}|` : '';
  if (!prefix) return out;
  for (const [key, items] of ink) {
    if (typeof key !== 'string' || !key.startsWith(prefix) || !Array.isArray(items) || !items.length) continue;
    // 鍵は `${scope}|${fileKey(id)}|${view}`（web/ui/preview/ink.ts の keyOf）
    const rest = key.slice(prefix.length);
    const cut = rest.lastIndexOf('|');
    if (cut < 0) continue;
    const info = meta instanceof Map ? meta.get(key) : meta?.[key];
    if (!info || !(info.dw > 0) || !(info.dh > 0)) continue;
    out.push({ key, file: rest.slice(0, cut), view: rest.slice(cut + 1), items, meta: info });
  }
  return out;
}

/**
 * 入力欄の上の束の並び（ファイルごと）。ファイルはコメントの出てくる順、書き込みだけのファイルはその後ろ。
 * ファイルの中はコメント（会話全体の番号）→ 書き込み（束の並びの番号 n。送る文の「書き込み N」と同じ）
 */
export function trayGroups(comments = [], entries = []) {
  const groups = [];
  const byFile = new Map();
  const ensure = (file, info) => {
    let group = byFile.get(file);
    if (!group) {
      group = { file, name: info.name ?? '', path: info.path ?? '', fileKind: info.fileKind ?? 'image',
        ...(info.ref ? { ref: info.ref } : {}), comments: [], inks: [] };
      byFile.set(file, group);
      groups.push(group);
    }
    return group;
  };
  comments.forEach((c, index) => { ensure(c.file, c).comments.push({ c, n: index + 1 }); });
  let inkN = 0;
  for (const entry of entries) {
    const group = ensure(entry.file, entry.meta);
    entry.items.forEach((item, index) => {
      const pseudo = inkPseudo(entry, item, index);
      group.inks.push({ entry, item, index, key: entry.key, pseudo, n: ++inkN });
    });
  }
  return groups;
}

/** 送る文に並べる書き込み（束の並びと同じ順。番号は 1 から） */
export function sentInks(comments = [], entries = []) {
  return trayGroups(comments, entries).flatMap(group => group.inks.map(row => row.pseudo));
}

/**
 * PNG にするファイルの一覧（1 ファイル 1 枚）。パスのあるファイルで、コメントの札（行のコメントは除く）か書き込みがあるもの。
 * パスの無い絵（会話の中の画像・図）は web/chat-annotations.mjs の picturePlan が扱う
 */
export function filePlans(notes = [], entries = []) {
  const plans = new Map();
  const add = (file, info) => {
    let plan = plans.get(file);
    if (!plan) {
      plan = { id: file, path: info.path ?? '', name: info.name ?? '', fileKind: info.fileKind ?? 'image', views: new Set(), commentIds: [] };
      plans.set(file, plan);
    }
    return plan;
  };
  for (const c of notes ?? []) {
    if (!c?.path || c.kind === 'lines' || c.view === 'source') continue;
    const plan = add(c.file, c);
    if (c.id && !plan.commentIds.includes(c.id)) plan.commentIds.push(c.id);
    if (c.view) plan.views.add(c.view);
  }
  for (const entry of entries ?? []) {
    if (!entry.meta?.path || !entry.items?.length) continue;
    const plan = add(entry.file, entry.meta);
    plan.views.add(entry.view);
  }
  return [...plans.values()].map(({ views, ...plan }) => ({ ...plan, view: views.has('render') ? 'render' : [...views][0] ?? 'render' }));
}

/** 添付の名前: ファイル名（拡張子なし）に -コメント を付ける */
export function filePictureName(plan, locale) {
  const base = String(plan.name || plan.path || 'file').replace(/\.[^.\\/]+$/, '') || 'file';
  return locale === 'en' ? `${base}-comment.png` : `${base}-コメント.png`; // i18n-ignore: 添付のファイル名
}
