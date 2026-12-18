// 文字の種類（Markdown・コード・表など）の表示を、見えている範囲だけ 1 枚の絵にする（書き込みを重ねる下地）。
// 中身の DOM を写し、同じ文書の CSS を付けて SVG の foreignObject に置き、画像にする。
// 読み込み時にブラウザーのグローバルを触らない（Node の試験から import される）。

/** 書き出す絵の長い辺の上限（snapshot.ts の LONG_SIDE と同じ） */
const LONG_SIDE = 2400;
/** 拡大して描く上限（画面の細かい字も読めるように） */
const MAX_SCALE = 2;

/** 同じ文書の CSS を集める（外の origin のものは読めないので飛ばす） */
function stylesOf(doc) {
  let css = '';
  for (const sheet of Array.from(doc.styleSheets)) {
    try {
      for (const rule of Array.from(sheet.cssRules)) css += rule.cssText + '\n';
    } catch { /* 外の origin の CSS */ }
  }
  return css;
}

/** 下の要素をたどる（querySelector を使わない） */
function each(node, visit) {
  for (const child of Array.from(node.children ?? [])) { visit(child); each(child, visit); }
}
const imagesIn = root => {
  const out = [];
  if (root.tagName === 'IMG') out.push(root);
  each(root, node => { if (node.tagName === 'IMG') out.push(node); });
  return out;
};

/** 写しの中の img を data: に直す（SVG の絵の中では外の URL を読まないため） */
async function inlineImages(origin, clone) {
  const from = imagesIn(origin);
  const to = imagesIn(clone);
  for (let i = 0; i < from.length && i < to.length; i++) {
    const src = from[i].currentSrc || from[i].src;
    if (!src || src.startsWith('data:')) continue;
    try {
      const response = await fetch(src, { credentials: 'same-origin' });
      const blob = await response.blob();
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('read'));
        reader.readAsDataURL(blob);
      });
      to[i].setAttribute('src', data);
    } catch { /* 読めない画像は抜く */ }
  }
}

/** doc の crop（doc の px）を、絵の下地にする。失敗したら undefined */
export async function domShot(element, crop) {
  try {
    const doc = element.ownerDocument;
    const clone = element.cloneNode(true);
    // 書き込みの層とコメントの印は下地に描かない（snapshot が書き直す）
    const remove = [];
    each(clone, node => { if (node.classList?.contains('pv-ink') || node.classList?.contains('pv-marks')) remove.push(node); });
    for (const node of remove) node.remove();
    await inlineImages(element, clone);
    const dw = Math.max(1, element.scrollWidth || element.offsetWidth || crop.x + crop.w);
    const dh = Math.max(1, element.scrollHeight || element.offsetHeight || crop.y + crop.h);
    const w = Math.max(1, Math.round(crop.w)), h = Math.max(1, Math.round(crop.h));
    const scale = Math.min(MAX_SCALE, LONG_SIDE / Math.max(w, h, 1));
    const background = getComputedStyle(element).backgroundColor;
    const paper = background && background !== 'rgba(0, 0, 0, 0)' && background !== 'transparent' ? background : '#fff';
    const markup = new XMLSerializer().serializeToString(clone);
    const html = `<div xmlns="http://www.w3.org/1999/xhtml" style="width:${dw}px;height:${dh}px;overflow:hidden;position:relative;background:${paper}">`
      + `<style>${stylesOf(doc)}</style>`
      + `<div style="position:absolute;left:${-crop.x}px;top:${-crop.y}px;width:${dw}px">${markup}</div></div>`;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`
      + `<foreignObject x="0" y="0" width="${w}" height="${h}">${html}</foreignObject></svg>`;
    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('image'));
      image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    });
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)));
    const context = canvas.getContext('2d');
    if (!context) return undefined;
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return { source: canvas, crop };
  } catch {
    return undefined;
  }
}
