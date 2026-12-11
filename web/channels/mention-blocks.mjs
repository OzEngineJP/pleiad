// 入力欄の bot の宛先の塊。本文の `@名前` のうち、今の bot の名前に当たるものを、顔＋名前の 1 つの塊（span.mb）に見せる。
// 人の宛先（第 2 段 A4。people を渡したときだけ）は、顔も × も無い青い字の塊（span.mp）。消し方は bot の塊と同じ。
// 文書（Markdown）は `@名前` のまま変えない。塊は contenteditable=false の span で、中の字（隠した `@` と名前）は
// web/md-editor.mjs の読みではただの字として数える（span・button は書式の印ではないので透ける。walk・Range.toString）。
// 塊の中にキャレットは置かない（md-editor の posToDom が手前か後ろへ寄せる）。
// 消し方: 塊の隣での Backspace / Delete（塊の直後の空白 1 つを挟んでもよい）と、塊の ×（「宛先から外す」）。どちらも塊ごと消える。
// 打っている途中（キャレットが名前の直後）と、変換の途中は塊にしない。コードの行・コード・リンクの中も塊にしない。
import { el, icon } from '../dom.mjs';
import { botIcon, botColorVar } from './bot-icon.mjs';
import { isComposingKey } from '../keyboard.mjs';
import { t } from '../i18n.mjs';

const fold = (s) => String(s ?? '').normalize('NFKC').toLowerCase();
// `@` の直前に来てよい字（行頭・空白・日本語・開き括弧・読点。web/ui/channels/mention-model.mjs の mentionToken と同じ）
const BEFORE = /[\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}（(「『、。，,]/u;
// 名前の直後に来てよい字（core/channels/mentions.mjs と同じ。`_` と `-` は名前の続き）
const isBoundaryAfter = (ch) => ch === undefined || (!/[_-]/.test(ch) && /[\s\p{P}\p{S}]/u.test(ch));
const SPACE = /^[  ]/;

/**
 * 字の中の `@名前`（bot の名前・人の表示名に当たるもの）の位置。長い名前を先に見る（同じ長さなら bot が先。core/channels/mentions.mjs と同じ）。
 * @param {string} text
 * @param {{ id: string, name: string }[]} bots
 * @param {{ caret?: number|null, people?: { uid: string, name: string }[] }} [o] caret … この位置で終わる名前は塊にしない（打っている途中）。
 *   people … 人（第 2 段 A4）。当たれば { person } を返す（bot と同じ名前の人は bot を先に見る）
 * @returns {({ start: number, end: number, bot: object } | { start: number, end: number, person: object })[]}
 */
export function findMentionBlocks(text, bots, { caret = null, people = [] } = {}) {
  const s = String(text ?? '');
  const named = (x) => String(x?.name ?? '').trim();
  const list = [
    ...(bots ?? []).filter((b) => b?.id && named(b)).map((bot) => ({ name: bot.name, hit: { bot } })),
    ...(people ?? []).filter((p) => p?.uid && named(p)).map((person) => ({ name: person.name, hit: { person } })),
  ].sort((a, b) => b.name.length - a.name.length);
  const out = [];
  if (!list.length) return out;
  for (let i = s.indexOf('@'); i >= 0; i = s.indexOf('@', i + 1)) {
    if (i > 0 && !BEFORE.test(s[i - 1])) continue;
    for (const { name, hit } of list) {
      const end = i + 1 + name.length;
      if (end > s.length || fold(s.slice(i + 1, end)) !== fold(name)) continue;
      if (!isBoundaryAfter(s[end]) || end === caret) continue;
      out.push({ start: i, end, ...hit });
      i = end - 1;
      break;
    }
  }
  return out;
}

/** 人の宛先（第 2 段 A4）。顔も × も付けない青い字（送った投稿の .mention と同じ色）。塊ごと消える（Backspace / Delete） */
export function personBlock(person, text) {
  const b = el('span', 'mp', text);
  b.contentEditable = 'false';
  b.dataset.person = person.uid;
  b.dataset.name = person.name;
  return b;
}

const X_PATH = 'M7 7l10 10M17 7L7 17';

/** 塊の要素。text は文書の字（`@名前`）。そのまま中に持つ */
export function mentionBlock(bot, text) {
  const b = el('span', 'mb');
  b.contentEditable = 'false';
  b.dataset.bot = bot.id;
  b.dataset.name = bot.name;
  b.style.setProperty('--bot-color', botColorVar(bot));
  const face = botIcon(bot, 'mention-av mb-face');
  face.setAttribute('aria-hidden', 'true');
  const x = el('button', 'mx');
  x.type = 'button';
  x.tabIndex = -1;
  x.dataset.act = 'unmention';
  x.setAttribute('aria-label', t('channels:feed.mention.remove'));
  x.append(icon(X_PATH));
  b.append(face, el('span', 'mb-at', text.slice(0, 1)), el('span', 'mb-nm', text.slice(1)), x);
  return b;
}

/**
 * @param {object} o
 * @param {HTMLElement} o.input 編集欄（web/md-editor.mjs。value・selectionStart / End・setSelectionRange を持つ）
 * @param {() => { id: string, name: string, color?: number }[]} o.bots 塊にする bot（毎回呼ぶ）
 * @param {() => { uid: string, name: string }[]} [o.people] 青い字にする人（第 2 段 A4。毎回呼ぶ。無ければ人の @ は字のまま）
 * @returns {{ decorate: () => void, keydown: (e: KeyboardEvent) => boolean }}
 */
export function setupMentionBlocks({ input, bots, people = () => [] }) {
  let composing = false;
  const focused = () => document.activeElement === input;

  /** 名前が変わった・消えた bot・人の塊を字に戻す */
  function unwrapStale(list, folks) {
    for (const mb of input.querySelectorAll('.mb')) {
      const bot = list.find((b) => b.id === mb.dataset.bot);
      const text = mb.textContent;
      if (bot && fold(text.slice(1)) === fold(bot.name)) continue;
      mb.replaceWith(document.createTextNode(text));
    }
    for (const mp of input.querySelectorAll('.mp')) {
      const person = folks.find((p) => p.uid === mp.dataset.person);
      const text = mp.textContent;
      if (person && fold(text.slice(1)) === fold(person.name)) continue;
      mp.replaceWith(document.createTextNode(text));
    }
  }

  function decorate() {
    if (composing) return;
    const list = (bots() ?? []).filter((b) => b?.id && b?.name);
    const folks = (people() ?? []).filter((p) => p?.uid && p?.name);
    unwrapStale(list, folks);
    if (!list.length && !folks.length) return;
    const sel = getSelection();
    let saved = null;
    for (const row of input.querySelectorAll(':scope > .md-b')) {
      if (row.dataset.k === 'code' || row.dataset.k === 'att') continue;
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      const nodes = [];
      while (walker.nextNode()) nodes.push(walker.currentNode);
      for (const n of nodes) {
        if (!n.nodeValue.includes('@') || n.parentElement?.closest('code, a, .mb, .mp')) continue;
        const caret = sel?.isCollapsed && sel.anchorNode === n ? sel.anchorOffset : null;
        const found = findMentionBlocks(n.nodeValue, list, { caret, people: folks });
        if (!found.length) continue;
        // 文書は変わらないので、Markdown の位置で選択を覚えておき、描き直した後に戻す
        saved ??= focused() ? [input.selectionStart, input.selectionEnd] : null;
        for (const m of found.reverse()) {
          n.splitText(m.end);
          const mid = n.splitText(m.start);
          mid.replaceWith(m.bot ? mentionBlock(m.bot, mid.nodeValue) : personBlock(m.person, mid.nodeValue));
        }
      }
    }
    if (saved) input.setSelectionRange(saved[0], saved[1]);
  }

  /** 塊を消す（直後の空白 1 つも）。md-editor は DOM を読み直して履歴に積む（input） */
  function remove(mb) {
    const parent = mb.parentNode;
    if (!parent) return;
    const next = mb.nextSibling;
    if (next?.nodeType === 3 && SPACE.test(next.nodeValue)) next.nodeValue = next.nodeValue.slice(1);
    const at = [...parent.childNodes].indexOf(mb);
    mb.remove();
    input.focus();
    getSelection().setBaseAndExtent(parent, at, parent, at);
    input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
  }

  const isBlock = (n) => n?.nodeType === 1 && (n.classList.contains('mb') || n.classList.contains('mp'));

  /** キャレットの隣の塊（dir: -1 は手前、1 は後ろ）。手前は、間に空白 1 つを挟んでもよい（`@名前 ` の直後の Backspace） */
  function adjacent(node, off, dir) {
    const inside = (node.nodeType === 1 ? node : node.parentElement)?.closest('.mb, .mp');
    if (inside && input.contains(inside)) return inside;
    if (node.nodeType === 3) {
      const v = node.nodeValue;
      if (dir < 0) {
        if (off === 0 || (off === 1 && SPACE.test(v))) return isBlock(node.previousSibling) ? node.previousSibling : null;
        return null;
      }
      return off >= v.length && isBlock(node.nextSibling) ? node.nextSibling : null;
    }
    const n = dir < 0 ? node.childNodes[off - 1] : node.childNodes[off];
    return isBlock(n) ? n : null;
  }

  /** Backspace / Delete で塊ごと消す。取ったら true */
  function keydown(e) {
    if (isComposingKey(e) || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
    if (e.key !== 'Backspace' && e.key !== 'Delete') return false;
    const s = getSelection();
    if (!s?.rangeCount || !s.isCollapsed || !input.contains(s.anchorNode)) return false;
    const mb = adjacent(s.anchorNode, s.anchorOffset, e.key === 'Backspace' ? -1 : 1);
    if (!mb) return false;
    e.preventDefault();
    remove(mb);
    return true;
  }

  input.addEventListener('compositionstart', () => { composing = true; });
  // md-editor は変換の後の読み直しを次の tick で行う。その後で塊にする
  input.addEventListener('compositionend', () => { composing = false; setTimeout(decorate, 0); });
  input.addEventListener('input', decorate);
  // × は押してもキャレットを動かさない（mousedown を止める）。click で外す
  input.addEventListener('mousedown', (e) => { if (e.target.closest?.('.mb .mx')) e.preventDefault(); });
  input.addEventListener('click', (e) => {
    const x = e.target.closest?.('.mb .mx');
    if (!x || !input.contains(x)) return;
    e.preventDefault();
    remove(x.closest('.mb'));
  });

  return { decorate, keydown };
}
