// 本文に付けるメンションとチェックリスト。原文と表示先の状態を分けて渡す。
// ほかのホストの会話の画像の読み込み（loadHostMedia）もここで付ける。
import { createBotIcon, botColorVar } from './channels/bot-icon.mjs';
import { hostMediaHtml, loadHostImage } from './host-media.mjs';

/**
 * 描いた本文（root）の中の、ほかのホストから読む画像（web/host-media.mjs の hostMediaHtml が data-host-src にしたもの）を、その会話のホストから読む。
 * 手元の画像は src のままなので、何もしない
 * @param {ParentNode} root @param {{ hostId?: string|null, sessionId?: string|null }} [scope]
 */
export function loadHostMedia(root, scope = {}) {
  for (const img of root.querySelectorAll('img[data-host-src]:not([src])')) loadHostImage(img, scope);
}

/**
 * node の中身を Markdown・添付の HTML にする。ほかのホストの会話の画像は、手元へ取りに行かせずに、そのホストから読む。
 * 手元（ホスト 1 つ・手元の会話）はこれまでどおり innerHTML に入れるだけ
 * @param {Element} node @param {string} html @param {{ hostId?: string|null, sessionId?: string|null }} [scope]
 */
export function setHostHtml(node, html, scope = {}) {
  const shaped = hostMediaHtml(html, scope);
  node.innerHTML = shaped;
  if (shaped !== html) loadHostMedia(node, scope);
}

const foldName = (s) => String(s ?? '').normalize('NFKC').toLowerCase();

/** 送った投稿の bot の宛先: 顔＋名前の塊（入力欄の塊と同じ見た目。mention-blocks.mjs）。`@` は見えない字で残す（コピーすると `@名前`） */
function mentionPill(doc, bot, text) {
  const pill = doc.createElement('span');
  pill.className = 'mention mt';
  pill.dataset.bot = bot.id ?? '';
  pill.style.setProperty('--bot-color', botColorVar(bot));
  const face = createBotIcon(doc, bot, 'mention-av mt-face');
  face.setAttribute('aria-hidden', 'true');
  const marker = doc.createElement('span');
  marker.className = 'mt-at';
  marker.textContent = text[0];
  pill.append(face, marker, text.slice(1));
  return pill;
}

/**
 * bot の名前を、@ の呼びかけとして色付けする。コード（code・pre）と、すでにリンクの中は触らない。
 * 発言へのリンクの部品（引用カード・行き先の名前。React の部品が描く）の中も触らない（カードの本文は字のまま）
 * bots（宛先になった bot の定義）に当たる名前は、顔＋名前の塊にする。それ以外（@あなた・人の @<表示名>。第 2 段 A4）は字の色だけ（.mention の青）
 */
export function highlightMentions(root, names, bots = []) {
  const doc = root.ownerDocument;
  const byName = new Map((bots ?? []).filter((b) => b?.name).map((b) => [foldName(b.name), b]));
  const list = [...new Set(names.filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!list.length) return;
  const escaped = list.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const re = new RegExp(`@(${escaped.join('|')})(?![\\p{L}\\p{N}_-])`, 'giu');
  const texts = [];
  const walk = (node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) texts.push(child);
      else if (child.nodeType === 1 && !/^(CODE|PRE|A|SCRIPT|STYLE|MSG-REF-CARD|MSG-REF-NAME)$/.test(child.tagName)) walk(child);
    }
  };
  walk(root);
  for (const node of texts) {
    const text = node.nodeValue;
    re.lastIndex = 0;
    if (!re.test(text)) continue;
    re.lastIndex = 0;
    const frag = doc.createDocumentFragment();
    let last = 0;
    for (const m of text.matchAll(re)) {
      // メールの形（直前が英数字・_）は呼びかけではない
      const before = m.index > 0 ? text[m.index - 1] : '';
      if (/[A-Za-z0-9_]/.test(before)) continue;
      const bot = byName.get(foldName(m[1]));
      const mention = bot ? mentionPill(doc, bot, m[0]) : doc.createElement('span');
      if (!bot) {
        mention.className = 'mention';
        mention.textContent = m[0];
      }
      frag.append(text.slice(last, m.index), mention);
      last = m.index + m[0].length;
    }
    frag.append(text.slice(last));
    node.replaceWith(frag);
  }
}

function checkMark(doc, done) {
  const namespace = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(namespace, 'svg');
  svg.setAttribute('viewBox', '0 0 14 14');
  svg.setAttribute('aria-hidden', 'true');
  const symbol = doc.createElementNS(namespace, done ? 'path' : 'circle');
  const attrs = done ? { d: 'M3.5 7.3 6 9.8l4.6-5.3' } : { cx: 7, cy: 7, r: 4.2 };
  for (const [name, value] of Object.entries(attrs)) symbol.setAttribute(name, value);
  svg.append(symbol);
  return svg;
}
const CHECK = /^\s*\[( |x|X)\]\s?/;

/**
 * 本文の「- [x] …」「- [ ] …」の並びを、進捗のチェックリストにする（済みは✓・いま走っているものは弧・これからは輪）。
 * 全部の行が [ ] か [x] で始まる一番外の箇条書きが対象。
 * @param {HTMLElement | DocumentFragment} body 本文
 * @param {() => Element} [workingMark] ターンの進捗を示す弧を作る関数（最初の未完了の行に使う）
 */
export function paintChecklist(body, workingMark) {
  const doc = body.ownerDocument;
  for (const ul of body.querySelectorAll('ul')) {
    if (ul.parentElement?.closest('li')) continue;
    const items = [...ul.children].filter((li) => li.tagName === 'LI');
    if (!items.length || !items.every((li) => CHECK.test(li.textContent))) continue;
    ul.classList.add('ck');
    const done = items.map((li) => CHECK.exec(li.textContent)?.[1].toLowerCase() === 'x');
    const current = workingMark ? done.findIndex((d) => !d) : -1;
    items.forEach((li, i) => {
      // 先頭の「[x] 」の印を外す（入れ子の <p> の中にあることもある）
      const first = doc.createTreeWalker(li, 4 /* SHOW_TEXT */).nextNode();
      if (first) first.nodeValue = first.nodeValue.replace(CHECK, '');
      const mark = doc.createElement('span');
      mark.className = 'mk';
      mark.append(i === current ? workingMark() : checkMark(doc, done[i]));
      const text = doc.createElement('span');
      text.className = 'ck-text';
      text.append(...li.childNodes);
      li.append(mark, text);
      li.classList.add(done[i] ? 'done' : i === current ? 'cur' : 'todo');
    });
  }
}
