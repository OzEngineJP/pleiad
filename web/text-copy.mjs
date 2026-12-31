// 「テキストを選択」のシート（web/ui/components/TextSheet.tsx）に出す、発言の本文の写し。
// 発言の上の長押しはメニューなので、字は写しの方で選ぶ。写しは開いた時の本文のままで、返信が届いても、返答が流れていても変わらない。

/**
 * 発言（投稿）の本文と、押した所（どの本文の、上からの割合か。シートを開いたときに見える位置）。
 * メニューを開いたときに呼ぶ（シートに隠れる発言は、その後で上へ送られる）
 * @param {Iterable<HTMLElement>} roots 発言。返答は続きの発言も
 * @param {string} selector 発言の中の本文
 * @param {number} [y] 押した位置。⋯・キーボードから開いたときは無い
 * @returns {{ bodies: HTMLElement[], at: { index: number, ratio: number } | null } | null} 選べる字が無ければ null
 */
export function selectableText(roots, selector, y) {
  const bodies = [...roots].flatMap(root => [...root.querySelectorAll(selector)]).filter(body => !body.hidden && body.textContent.trim());
  if (!bodies.length) return null;
  if (!y) return { bodies, at: null };
  const boxes = bodies.map(body => body.getBoundingClientRect());
  const index = Math.max(0, boxes.findLastIndex(box => box.top <= y));
  // 写しは全部を出すので、畳み・先見せで切れている分も足した高さで測る
  const cut = bodies[index].querySelector('.fold-rest') ?? bodies[index];
  const height = boxes[index].height + cut.scrollHeight - cut.clientHeight;
  return { bodies, at: { index, ratio: Math.min(1, Math.max(0, (y - boxes[index].top) / (height || 1))) } };
}

/**
 * シートの外を、操作と選択の外に置く。OS の「すべて選択」はページ全体を選ぶので、外の字まで写らないようにする
 * @param {HTMLElement} panel
 * @returns {() => void} 元に戻す
 */
export function coverOutside(panel) {
  const covered = [];
  for (let node = panel; node.parentElement && node.localName !== 'body'; node = node.parentElement) {
    for (const other of node.parentElement.children) if (other !== node && !other.inert) covered.push(other);
  }
  for (const node of covered) node.inert = true;
  return () => { for (const node of covered) node.inert = false; };
}

// 本文の字でないもの: 操作・添付・引用カード・「編集済み」の印
const DROP = 'button, input, select, textarea, script, style, template, iframe, video, audio, canvas, img, [hidden]:not(pre), '
  + '.code-actions, .fold-controls, .msg-atts, .msg-refs, .post-edited, .visually-hidden';
const KEEP_ATTRIBUTES = new Set(['class', 'style', 'colspan', 'rowspan', 'start', 'value', 'dir', 'lang']);

/** 要素を、クラスと中身だけの span・div に替える */
function plain(node, tag, children = node.childNodes) {
  const box = node.ownerDocument.createElement(tag);
  box.className = node.className;
  box.append(...children);
  node.replaceWith(box);
  return box;
}

/**
 * 字だけの写し。見た目と折り返しは同じで、リンク・操作・id・data 属性は持たない（画面のほかの処理が拾わない）。
 * 窓の無い文書で整えるので、独自の要素（コードのコピー・図）は動き出さない
 * @param {HTMLElement} body
 * @returns {HTMLElement}
 */
export function textCopy(body) {
  const copy = document.implementation.createHTMLDocument('').importNode(body, true);
  const all = (selector) => [...copy.querySelectorAll(selector)];
  // 図は、元の字（図の間は隠してある pre）にする
  for (const figure of all('md-mermaid')) plain(figure, 'div', figure.querySelectorAll('pre')).className = 'code-block';
  for (const node of all(DROP)) node.remove();
  for (const node of all('.fold-rest')) node.replaceWith(...node.childNodes);
  // リンクと独自の要素は、ただの字にする（内側から）
  for (const node of all('*').reverse()) if (node.localName === 'a' || node.localName.includes('-')) plain(node, 'span');
  for (const node of all('*')) {
    const drawing = node.namespaceURI === 'http://www.w3.org/2000/svg';
    for (const { name } of [...node.attributes]) {
      if (drawing ? name === 'id' || name.startsWith('data-') : !KEEP_ATTRIBUTES.has(name)) node.removeAttribute(name);
    }
  }
  const { fontSize, lineHeight, whiteSpace } = getComputedStyle(body);
  const box = document.createElement('div');
  box.className = 'md-content';
  Object.assign(box.style, { fontSize, lineHeight, whiteSpace });
  box.append(...copy.childNodes);
  return box;
}
