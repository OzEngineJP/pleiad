// 本文に付けるメンションとチェックリスト。原文と表示先の状態を分けて渡す。
// ほかのホストの会話の画像の読み込み（loadHostMedia）もここで付ける。
// 文字の質問をした発言の名前の行の「あなた待ち」の印（paintAskMarks。どれに付けるかは web/ui/composer/ask-marks.mjs）もここで付ける。
import { createBotIcon, botColorVar } from './channels/bot-icon.mjs';
import { hostMediaHtml, loadHostImage } from './host-media.mjs';
import { t } from './i18n.mjs';

/**
 * 描いた本文（root）の中の、ほかのホストから読む画像（web/host-media.mjs の hostMediaHtml が data-host-src にしたもの）を、その会話のホストから読む。
 * 手元の画像は src のままなので、何もしない
 * @param {ParentNode} root @param {{ hostId?: string|null, sessionId?: string|null }} [scope]
 */
export function loadHostMedia(root, scope = {}) {
  for (const img of root.querySelectorAll('img[data-host-src]:not([src])')) loadHostImage(img, scope);
}

/**
 * ページのカードの本文の中の画像の置き場（img[data-ref-image]）に、読めた画像（data: の URL）を入れる。
 * 読めなかった（null）置き場は消す。まだ読んでいないもの（images に無い）は置き場のまま残す
 * @param {ParentNode} root @param {Record<string, string | null>} images 添付の id ごとの data: の URL
 */
export function paintPageImages(root, images) {
  for (const img of root.querySelectorAll('img[data-ref-image]')) {
    const id = img.dataset.refImage ?? '';
    if (!(id in images)) continue;
    const image = images[id];
    if (!image) { img.closest('.ref-inimg')?.remove(); continue; }
    if (img.getAttribute('src') !== image) img.setAttribute('src', image);
  }
}

const px = (value) => {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n : 0;
};

/** 画像 1 枚が開いたときに取る高さ。読めた画像は中の要素の高さ、まだの画像は置き場の大きさ（aspect-ratio: 8/5・最大 220px） */
function pageImageOpenHeight(slot) {
  const inner = slot.querySelector('.ref-inimg-in');
  const img = slot.querySelector('img');
  if (!inner || !img) return 0;
  if (img.getAttribute('src') && img.complete && img.naturalWidth > 0) return inner.scrollHeight;
  const style = getComputedStyle(img);
  const width = inner.clientWidth || slot.clientWidth;
  return Math.min(width * 5 / 8, 220) + px(style.marginTop) + px(style.marginBottom);
}

function foldLimit(rest) {
  const host = rest.parentElement;
  if (!host) return 0;
  const probe = document.createElement('span');
  probe.style.cssText = 'position:absolute;width:0;padding:0;border:0;visibility:hidden;pointer-events:none;height:var(--fold-peek,56px)';
  const peek = getComputedStyle(rest).getPropertyValue('--fold-peek');
  if (peek) probe.style.setProperty('--fold-peek', peek);
  host.append(probe);
  const limit = probe.getBoundingClientRect().height;
  probe.remove();
  return limit;
}

/**
 * 引用カードの畳みの測り。opened は本文の中の画像も開いたときの中身全体の高さ、limit は畳みの上限（--fold-peek）。
 * 画像の置き場は畳んだ間 0 に詰まり、開閉の途中は途中の高さを取るので、scrollHeight から今の高さを引き、開いた高さを足し直す。
 * こうすると畳んでいても開いていても同じ値になり、畳む ↔ 開くの往復を起こさない
 * @param {HTMLElement} rest 畳む側（.fold-rest）
 */
export function refFoldMeasure(rest) {
  let opened = rest.scrollHeight;
  let closed = rest.scrollHeight;
  for (const slot of rest.querySelectorAll('.ref-inimg')) {
    const now = slot.getBoundingClientRect().height;
    opened += pageImageOpenHeight(slot) - now;
    closed -= now;
  }
  return { opened, closed, limit: foldLimit(rest) };
}

/**
 * 畳みの測り直しで見る画像。画像そのものを ResizeObserver に入れるのは、畳んだ間は外側の置き場が 0 のままでも、
 * 読み終わった画像そのものの大きさは変わるため（これを見ないと、小さな画像を置き場の大きさで数えたまま残ることがある）
 * @param {ParentNode} root
 */
export function pageImageMeasureTargets(root) {
  return [...root.querySelectorAll('.ref-inimg img')];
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

/** 顔に出す名前の 1 字（web/ui/parts/PersonFace.tsx の accountInitial と同じ。空なら ?） */
const initialOf = (name) => Array.from(String(name ?? '').trim())[0]?.toUpperCase() || '?';

/**
 * 人の宛先の塊の顔の丸（入力欄の .mp・送った投稿の .mention.mtp。web/channels/mention-blocks.mjs も使う）。PersonFace と同じ見た目（画像が読めれば画像、無いときは名前の 1 字）。
 * 1 字は CSS（::before と data-initial）で描き、文書の字（Range.toString・textContent）に混ぜない。塊の中の字は `@名前` だけで、
 * コピーすると `@名前` になり、web/md-editor.mjs の選択位置の数えもずれない。大きさ・地の色・字は web/channels-feed.css の .pc-face が決める。
 * @param {Document} doc
 * @param {{ name?: string, src?: string }} who src … 画像の URL（無ければ 1 字のまま。読み込み中と読めなかったときも 1 字のまま）
 * @param {string} [cls] 足すクラス
 */
export function personChipFace(doc, { name, src } = {}, cls = '') {
  const face = doc.createElement('span');
  face.className = `mention-av pc-face${cls ? ` ${cls}` : ''}`;
  face.dataset.initial = initialOf(name);
  face.setAttribute('aria-hidden', 'true');
  if (src) {
    const img = doc.createElement('img');
    img.className = 'pc-face-img';
    img.dataset.pending = '';
    img.alt = '';
    img.draggable = false;
    img.decoding = 'async';
    img.addEventListener('load', () => img.removeAttribute('data-pending'));
    img.addEventListener('error', () => img.remove());
    img.src = src;
    face.append(img);
  }
  return face;
}

/** 送った投稿の人の宛先（自分あての「あなた」も）: 顔＋名前の塊（bot の .mt と同じ形。面は surface の族。web/channels-feed.css の .mtp） */
function personPill(doc, person, text) {
  const pill = doc.createElement('span');
  pill.className = 'mention mtp';
  pill.dataset.person = person.uid ?? '';
  const face = personChipFace(doc, { name: person.faceName ?? person.name, src: person.src }, 'mtp-face');
  const marker = doc.createElement('span');
  marker.className = 'mt-at';
  marker.textContent = text[0];
  const name = doc.createElement('span');
  name.className = 'mp-nm';
  name.textContent = text.slice(1);
  pill.append(face, marker, name);
  return pill;
}

/**
 * bot の名前を、@ の呼びかけとして色付けする。コード（code・pre）と、すでにリンクの中は触らない。
 * 発言へのリンクの部品（引用カード・行き先の名前。React の部品が描く）の中も触らない（カードの本文は字のまま）
 * bots（宛先になった bot の定義）に当たる名前は、顔＋名前の塊にする。people（宛先になった人。@あなた・人の @<表示名>。第 2 段 A4）に当たる名前も、
 * 顔＋名前の塊にする（承認 2026-12-14）。どちらにも当たらない名前（@here・@everyone など）は字の色だけ（.mention の青）
 * @param {Element} root @param {string[]} names
 * @param {{ id?: string, name?: string, color?: number }[]} [bots]
 * @param {{ uid?: string, name?: string, faceName?: string, src?: string }[]} [people] 顔の 1 字は faceName（無ければ name）、画像は src
 */
export function highlightMentions(root, names, bots = [], people = []) {
  const doc = root.ownerDocument;
  const byName = new Map((bots ?? []).filter((b) => b?.name).map((b) => [foldName(b.name), b]));
  const byPerson = new Map((people ?? []).filter((p) => p?.name).map((p) => [foldName(p.name), p]));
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
      const person = bot ? undefined : byPerson.get(foldName(m[1]));
      const mention = bot ? mentionPill(doc, bot, m[0]) : person ? personPill(doc, person, m[0]) : doc.createElement('span');
      if (!bot && !person) {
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

// ---------------------------------------------------------------- あなた待ちの印（承認済みのモック temporary/mockups/waiting-for-you の 02・03）
// 待ちが開いている間は発言者の名前の後ろに ◆、この画面で答えて決着したら「◇ 回答済み」。どれに付けるかは web/ui/composer/ask-marks.mjs

/** 属性の値に入れる文字の囲み（id は英数字と - だけだが、念のため " と \ を外す） */
const attrValue = (s) => String(s).replace(/["\\]/g, '\\$&');

/** 発言の鍵 → 名前の行（会話の発言は .m[data-uuid] > .who、チャンネルの投稿は .post[data-post-id] .post-head） */
function askHeadOf(root, key, targetOf) {
  const target = targetOf(key);
  if (target?.uuid) return root.querySelector(`.m[data-uuid="${attrValue(target.uuid)}"] > .who`);
  if (target?.postId) return root.querySelector(`.post[data-post-id="${attrValue(target.postId)}"] .post-head`);
  return null;
}

/** 印の要素（.ask-mark。data-ask-key に鍵、data-mark に種類 open / answered） */
function askMarkEl(doc, key, kind) {
  const span = doc.createElement('span');
  span.className = `ask-mark ${kind}`;
  span.dataset.askKey = key;
  span.dataset.mark = kind;
  if (kind === 'open') {
    span.textContent = '◆';
    const label = String(t('inbox.waits.askMark'));
    span.title = label;
    span.setAttribute('role', 'img');
    span.setAttribute('aria-label', label);
  } else {
    span.textContent = `◇ ${String(t('inbox.waits.outcome.answered'))}`;
  }
  return span;
}

/**
 * root の中の印を marks（発言の鍵 → 'open' | 'answered'）に合わせる。同じなら触らない。付いている印の数を返す
 * targetOf は発言の鍵 → { uuid } か { postId }（web/ui/composer/waits-hub.mjs の askedTarget）
 * @param {ParentNode & Node} root @param {Map<string, string>} marks @param {(key: string) => any} targetOf
 */
export function paintAskMarks(root, marks, targetOf) {
  for (const old of root.querySelectorAll('.ask-mark')) {
    const key = old.dataset.askKey ?? '';
    if (marks.get(key) !== old.dataset.mark || askHeadOf(root, key, targetOf) !== old.parentElement) old.remove();
  }
  for (const [key, kind] of marks) {
    const head = askHeadOf(root, key, targetOf);
    if (!head || head.querySelector(':scope > .ask-mark')) continue;
    // 名前（会話はロゴ .row-be の後の class の無い span、投稿は .post-name）の直後に置く
    const name = head.querySelector(':scope > .post-name') ?? head.querySelector(':scope > span:not([class])');
    const mark = askMarkEl(root.ownerDocument ?? root, key, kind);
    if (name) name.after(mark);
    else head.prepend(mark);
  }
  return root.querySelectorAll('.ask-mark').length;
}
