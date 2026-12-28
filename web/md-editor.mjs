// 入力欄の編集欄。contenteditable の 1 要素を、Markdown をその場で整える編集欄にする（外部のライブラリは使わない）。
//
// - 正本は Markdown の文字列。ソースの 1 行 = 1 つのブロック（div.md-b）。行の種類（見出し・箇条書き・引用・コード・添付）と
//   インラインの強調は DOM に描く。往復では文字が変わらない（web/md-doc.mjs）。
// - 文字を打つ・IME・選択・行の中の削除は、ブラウザーの編集にそのまま任せ、そのあとで DOM から文書を読み直す（DOM が正）。
//   行の分け・つなぎ・複数行の削除・貼り付け・元に戻す・添付の出し入れは、beforeinput で止めて文書モデルの操作にする。
// - 変換中（compositionstart〜end）は整形も構造の操作もしない（変換が終わってから読み直す）。
// - 元に戻す・やり直しは自前の履歴（記号のままの状態と整えた後を別々に積む）。ブラウザーの履歴は使わない。
// - textarea と同じ窓口（value・selectionStart / End・setSelectionRange・setRangeText・placeholder・disabled・readOnly・focus・input イベント）を
//   要素に生やす。呼び出し側（web/client.mjs・slash-skills.mjs・shell-composer.mjs・composer-wait.mjs）はほとんど変えずに済む。
import { el, icon } from './dom.mjs';
import { t } from './i18n.mjs';
import { formatBytes } from './folder-upload.mjs';
import { attachmentHtml } from './user-message.mjs';
import { setHostHtml } from './md-decorations.mjs';
import { richFromClipboard } from './html-paste.mjs';
import { baseName } from './file-reference.mjs';
import { createMarkdownToolbar, mountMarkdownAttachment } from './generated/react.mjs';
import { findUrls } from './url-detect.mjs';
import { parseMessageLink, knownPlace, resolvePlace, shortAddress } from './message-refs.mjs';
import { LINK_PATH } from './icons.mjs';
import {
  markdownToDoc, docToMarkdown, layoutMarkdown, snapshotEditing, restoreEditing, replaceKeepingPending, mergeRuns, runsText, runsLength, newMark, normalizeRows, ensureShape, emptyBlock,
  caret, isCollapsed, orderSel, deleteSelection, insertText, enter, backspaceAtStart, deleteAtEnd, insertAtom, removeAtoms, newAtom,
  atomKey, atomKeys, normalizeAttachmentPath, pasteText, applyTriggers, toggleMark, marksInRange, selectionMarkdown, createHistory,
  posToOffset, offsetToPos, insertPlain, docLayout, pasteRich, removeAtomsTidy, indentList, rowTree,
  createSpeech, textSignature, insertAtomBeside,
} from './md-doc.mjs';
import { lineIndent, indentCss, itemMarker, itemBullet } from './md-structure.mjs';

/** 札の操作のアイコン（外す・キャンセルの ×、再試行の ↻） */
const X = 'M6 6l12 12M18 6L6 18';
const RETRY = 'M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4.2h-4.2';
const KINDS = new Set(['p', 'h', 'ul', 'ol', 'quote', 'cont', 'code', 'att']);
const LINK_CHIP = '.md-ref-link';

function messageLinkHits(text) {
  const out = [];
  for (const hit of findUrls(text)) {
    if (!parseMessageLink(hit.url)) continue;
    const angled = text[hit.start - 1] === '<' && text[hit.end] === '>';
    out.push({ start: angled ? hit.start - 1 : hit.start, end: angled ? hit.end + 1 : hit.end, url: hit.url });
  }
  return out;
}

const HTML_BLOCK = /^(?:ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|DD|DIV|DL|DT|FIELDSET|FIGCAPTION|FIGURE|FOOTER|FORM|H[1-6]|HEADER|HR|LI|MAIN|NAV|OL|P|PRE|SECTION|TABLE|TR|UL)$/;

/**
 * HTML を字にする（HTML だけのクリップボード）。要素は入れず、ブロックの区切りと <br> を改行にする。script・style は読まない。
 * DOMParser は文書を作るだけで、スクリプトも外の画像も読み込まない
 */
export function htmlToText(html) {
  const doc = new DOMParser().parseFromString(String(html), 'text/html');
  let out = '';
  const newline = () => { if (out && !out.endsWith('\n')) out += '\n'; };
  const walk = (node, pre) => {
    if (node.nodeType === 3) {
      const text = pre ? node.nodeValue : node.nodeValue.replace(/[ \t\r\n\f]+/g, ' ');
      out += !pre && (!out || out.endsWith('\n')) ? text.replace(/^ /, '') : text;
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = node.tagName;
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'TEMPLATE' || tag === 'HEAD' || tag === 'TITLE') return;
    if (tag === 'BR') { out += '\n'; return; }
    const block = HTML_BLOCK.test(tag);
    if (block) newline();
    for (const child of node.childNodes) walk(child, pre || tag === 'PRE');
    if (block) newline();
    else if (tag === 'TD' || tag === 'TH') out += '\t';
  };
  walk(doc.body, false);
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n+$/, '');
}

/**
 * @param {HTMLElement} root 編集欄にする要素（#prompt）
 * @param {object} o
 * @param {(path:string) => object|null} o.resolve 添付のパス → { path, name, kind, dataUri, from }（無ければ null）
 * @param {(pid:string) => object|null} [o.pending] 送っている途中の添付の仮の ID → { name, state: 'sending'|'failed'|'importing', percent, error, host }
 * @param {(images:{src:string, alt:string, kind:'data'|'https'}[]) => (string|null)[]} [o.importImages] 貼り付けた HTML の画像を取り込み始める（画像ごとの仮の ID。null は札にしない）。取れなければ forgetPending で札を外す
 * @param {() => string} [o.locale] 添付の印の言語（'ja' | 'en'）
 * @param {() => boolean} [o.isPlain] 整形も添付もしない平文の間か（シェルの形）
 * @param {(change:{added:Set<string>, removed:Set<string>}) => void} [o.onAtoms] 利用者の操作で添付の出入りがあった（キーは p:パス / i:仮の ID）
 * @param {(info:object, anchor:HTMLElement) => void} [o.onZoom] 画像の縮小を押した
 * @param {(info:object, anchor:HTMLElement) => void} [o.onOpenFile] ファイルの札を押した
 * @param {(action:string, key:string) => void} [o.onAtomAction] 送信中・失敗の札のボタン（cancel / retry / remove）
 * @param {() => { hostId?: string|null, sessionId?: string|null }} [o.mediaScope] 札の画像を読むホスト（web/host-media.mjs。省けば今開いている会話のホスト）
 */
export function createMarkdownEditor(root, o) {
  const opts = { pending: () => null, importImages: () => [], locale: () => 'ja', isPlain: () => false, onAtoms: () => {}, onZoom: () => {}, onOpenFile: () => {}, onAtomAction: () => {}, mediaScope: () => ({}), ...o };
  const mediaScope = () => opts.mediaScope() ?? {};
  const resolve = (path) => opts.resolve(path);
  const plain = () => Boolean(opts.isPlain());
  let history = createHistory();
  const resolvedPids = new Map();
  let composing = false, synthetic = false, known = new Set(), lastSel = null, selAtom = null, bar = null;
  let speech = null;   // 音声入力で話している間の書き込み先（beginDictation）
  // 強調・コード・リンクを整えた直後の位置。打つ字はその外へ入れる（ブラウザーは要素の中の末尾へ入れてしまう）
  let outside = null, zwsp = null;

  // ------------------------------------------------------------ 属性
  root.setAttribute('contenteditable', 'true');
  root.setAttribute('role', 'textbox');
  root.setAttribute('aria-multiline', 'true');
  root.setAttribute('spellcheck', 'true');
  root.setAttribute('enterkeyhint', 'enter');
  root.classList.add('md-editor');

  // ------------------------------------------------------------ DOM を読む
  const nodeText = (n) => n.nodeValue.replace(/ /g, ' ');

  function markFor(n, type) {
    let id = Number(n.dataset.mid);
    if (!id) { const m = newMark(type); id = m.id; n.dataset.mid = String(id); }
    const d = n.dataset.d;
    return { id, t: type, ...(type === 'link' ? { url: n.dataset.url ?? n.getAttribute('href') ?? '' } : d ? { d } : {}) };
  }

  function walk(node, marks, out) {
    for (const n of node.childNodes) {
      if (n.nodeType === 3) { const text = nodeText(n); if (text) out.push({ text, marks }); continue; }
      if (n.nodeType !== 1 || n.tagName === 'BR') continue;
      if (n.dataset.mdText !== undefined) { out.push({ text: n.dataset.mdText, marks }); continue; }
      const tag = n.tagName;
      const m = tag === 'STRONG' || tag === 'B' ? markFor(n, 'strong') : tag === 'EM' || tag === 'I' ? markFor(n, 'em')
        : tag === 'CODE' ? markFor(n, 'code') : tag === 'A' ? markFor(n, 'link') : null;
      walk(n, m ? [...marks, m] : marks, out);
    }
  }

  function readBlock(div) {
    const kind = KINDS.has(div.dataset.k) ? div.dataset.k : 'p';
    if (kind === 'att') {
      return { kind, marker: '', runs: [], ...(div.dataset.src ? { src: JSON.parse(div.dataset.src) } : {}), raw: div.dataset.raw ?? '', ...(div.dataset.path ? { path: div.dataset.path } : {}), ...(div.dataset.pid ? { pid: div.dataset.pid } : {}) };
    }
    const runs = [];
    walk(div, [], runs);
    let merged = mergeRuns(runs);
    if (kind === 'code') merged = mergeRuns(merged.map(r => ({ text: r.text, marks: [] })));
    const b = { kind, marker: div.dataset.m ?? '', runs: merged };
    if (div.dataset.src) b.src = JSON.parse(div.dataset.src);
    if (div.dataset.pad !== undefined && !runsLength(merged)) b.pad = true;
    return b;
  }

  // 行の要素の並び。root の直下の増減（childList）があるまで使い回す。読む前に必ず DOM の変化を取り込む（flush）
  let divsCache = null;
  const touched = new Set();   // 中身が変わった行（sanitize が、空になった行を直す）
  const flush = () => invalidate(observer.takeRecords());
  const blockDivs = () => { flush(); return divsCache ??= [...root.children].filter(n => n.classList?.contains('md-b')); };
  // 行と行の間に置く飾り（contenteditable=false の data-md-aside。貼ったリンクのプレビュー: web/composer/ref-preview.mjs）。文書の外なので、行として読まず、直さない
  const isAside = (n) => n.nodeType === 1 && n.hasAttribute('data-md-aside');

  // DOM を読んだ結果は、DOM が変わるまで使い回す（長い下書きで、1 打鍵ごとに全行を読み直さない）。
  //   - 行ごと: divCache（div → 読んだブロック）。変わった行だけ読み直す
  //   - 文書ごと: docBlocks・docLayoutCache・docMd・docAtoms。DOM が 1 つでも変わったら捨てる
  // DOM の変化は MutationObserver で知る。records は takeRecords() で同期に取れるので、読む直前に取り込めば、input の直後でも古い写しを返さない。
  // 返すブロックは共有なので、読み取り専用として扱う（書き換える操作は必ず写しを取ってから: md-doc.mjs の各操作）
  let divCache = new WeakMap(), docBlocks = null, docLayoutCache = null, docMd = null, docAtoms = null, cachedPlain = false;
  const layoutMemo = new WeakMap(), keyMemo = new WeakMap();
  const observer = new MutationObserver((records) => invalidate(records));
  function invalidate(records) {
    if (!records.length) return;
    docBlocks = docLayoutCache = docMd = docAtoms = null;
    for (const r of records) {
      // 静的な訳（applyDom）が属性だけを差し替えても、aria-placeholder を合わせる
      if (r.target === root && r.attributeName === 'placeholder' && root.getAttribute('aria-placeholder') !== root.getAttribute('placeholder')) root.setAttribute('aria-placeholder', root.getAttribute('placeholder') ?? '');
      if (r.type === 'childList' && r.target === root) divsCache = null;
      const d = blockOf(r.target);
      if (d) { divCache.delete(d); touched.add(d); }
    }
  }
  observer.observe(root, { subtree: true, childList: true, characterData: true, attributes: true });

  /** いまの文書（行ごとのブロックの並び）。共有の配列なので書き換えない（getState は写しを返す） */
  function readDoc() {
    flush();
    const plainNow = plain();
    if (plainNow !== cachedPlain) { cachedPlain = plainNow; divCache = new WeakMap(); docBlocks = docLayoutCache = docMd = docAtoms = null; }
    if (docBlocks) return docBlocks;
    docBlocks = blockDivs().map((div) => {
      let b = divCache.get(div);
      if (!b) { b = readBlock(div); divCache.set(div, b); }
      return b;
    });
    observer.takeRecords();   // 読むときに付けた印（data-mid）の分は捨てる
    return docBlocks;
  }
  const layout = () => docLayoutCache ??= docLayout(readDoc(), layoutMemo, { plain: cachedPlain });
  const markdownNow = () => docMd ??= layoutMarkdown(layout());
  const atomsNow = () => { const blocks = readDoc(); return docAtoms ??= atomKeys(blocks); };

  /** ブラウザーの編集で block の外に出た字・空の欄を直す */
  function sanitize() {
    // ふつうの打鍵は、行の中身が変わっただけ（root の直下は行と行の間の飾りだけ）。全部を見るのは、行の外の字・<br>・空の欄があるときだけ
    const rows = blockDivs().length;
    if (root.childNodes.length !== rows + [...root.children].filter(isAside).length || !rows) {
      let stray = null;
      for (const n of [...root.childNodes]) {
        if (n.nodeType === 1 && (n.classList.contains('md-b') || isAside(n))) { stray = null; continue; }
        if (n.nodeType === 1 && n.tagName === 'BR') { n.remove(); continue; }
        if (!stray) { stray = renderBlock(emptyBlock(), 0, []); stray.replaceChildren(); root.insertBefore(stray, n); }
        stray.append(n);
      }
      if (!blockDivs().length) root.append(renderBlock(emptyBlock(), 0, []));
      for (const div of blockDivs()) if (div.dataset.k !== 'att' && !div.firstChild) div.append(document.createElement('br'));
    } else {
      for (const div of touched) if (div.parentNode === root && div.classList.contains('md-b') && div.dataset.k !== 'att' && !div.firstChild) div.append(document.createElement('br'));
    }
    touched.clear();
  }

  // ------------------------------------------------------------ 選択の対応
  const blockOf = (node) => { let n = node; while (n && n.parentNode !== root) n = n.parentNode; return n && n.parentNode === root ? n : null; };

  // 行の中の札（発言リンク）。見えている字ではなく、元の URL の字数で数える
  function* chipsIn(div) {
    const walker = document.createTreeWalker(div, NodeFilter.SHOW_ELEMENT, { acceptNode: (n) => n.matches(LINK_CHIP) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP });
    for (let chip; (chip = walker.nextNode());) yield chip;
  }
  // 範囲（行の頭から）の字数。Range の字に、範囲に丸ごと入る札の「元の字数 - 見えている字数」を足す
  const rangeLen = (div, r) => {
    let len = r.toString().length;
    for (const chip of chipsIn(div)) if (r.comparePoint(chip, chip.childElementCount) === 0) len += (chip.dataset.mdText ?? '').length - chip.textContent.length;
    return len;
  };
  const textLen = (div) => { const r = document.createRange(); r.selectNodeContents(div); return rangeLen(div, r); };

  function measureDomPosition(div, node, off) {
    const r = document.createRange();
    r.setStart(div, 0);
    const chip = (node.nodeType === 1 ? node : node.parentElement)?.closest(LINK_CHIP);
    if (chip && div.contains(chip)) r.setEndAfter(chip); else r.setEnd(node, off);
    return rangeLen(div, r);
  }

  function domToPos(node, off) {
    const divs = blockDivs();
    if (!divs.length) return null;
    if (node === root) {
      const at = [...root.childNodes].slice(0, off).filter(n => n.classList?.contains('md-b')).length;   // 行の間の飾りは数えない
      if (at >= divs.length) return { b: divs.length - 1, v: divs.at(-1).dataset.k === 'att' ? 0 : textLen(divs.at(-1)) };
      return { b: at, v: 0 };
    }
    const div = blockOf(node);
    const b = divs.indexOf(div);
    if (b < 0) return null;
    if (div.dataset.k === 'att') return { b, v: 0 };
    return { b, v: measureDomPosition(div, node, off) };
  }

  function posToDom(pos, after = false) {
    const divs = blockDivs();
    const div = divs[Math.max(0, Math.min(pos.b, divs.length - 1))];
    if (!div) return [root, 0];
    if (div.dataset.k === 'att') { const next = divs[divs.indexOf(div) + 1]; return next ? [next, 0] : [div, 0]; }
    const walker = document.createTreeWalker(div, NodeFilter.SHOW_TEXT);
    let acc = 0, n, lastEnd = null;
    while ((n = walker.nextNode())) {
      // 書けない塊（入力欄の bot の宛先。web/channels/mention-blocks.mjs）の中には置かない: 塊の頭なら手前、中・尻なら後ろへ
      const isl = n.parentElement?.closest('[contenteditable="false"]');
      if (isl && isl !== div && div.contains(isl)) {
        const len = isl.dataset.mdText !== undefined ? isl.dataset.mdText.length : isl.textContent.length;
        if (pos.v <= acc) return [isl.parentNode, [...isl.parentNode.childNodes].indexOf(isl)];
        if (pos.v <= acc + len) {
          const next = isl.nextSibling;
          if (next?.nodeType === 3) return [next, 0];
          const empty = document.createTextNode('');
          isl.after(empty);
          return [empty, 0];
        }
        acc += len;
        let last = isl;
        while (last.lastChild) last = last.lastChild;
        walker.currentNode = last;
        lastEnd = null;
        continue;
      }
      const len = n.nodeValue.length;
      if (pos.v < acc + len || (!after && pos.v === acc + len)) return [n, pos.v - acc];
      if (pos.v === acc + len) lastEnd = n;
      acc += len;
    }
    if (lastEnd) {
      // 強調の直後に置きたい（打った字は強調の外へ入る）。次の字の node が無ければ空の node を足す
      let top = lastEnd;
      while (top.parentNode !== div) top = top.parentNode;
      if (top !== lastEnd) { const empty = document.createTextNode(''); top.after(empty); return [empty, 0]; }
      return [lastEnd, lastEnd.nodeValue.length];
    }
    return [div, div.querySelector('br') ? 0 : div.childNodes.length];
  }

  function getSel() {
    const s = getSelection();
    if (!s?.rangeCount || !root.contains(s.anchorNode)) return null;
    const a = domToPos(s.anchorNode, s.anchorOffset), f = domToPos(s.focusNode, s.focusOffset);
    return a && f ? orderSel(a, f) : null;
  }

  const hasFocus = () => document.activeElement === root;

  function setDomSel(sel, after) {
    const [sn, so] = posToDom(sel.s, false);
    const [en, eo] = isCollapsed(sel) ? [sn, so] : posToDom(sel.e, false);
    if (isCollapsed(sel) && after) { const [an, ao] = posToDom(sel.s, true); getSelection().setBaseAndExtent(an, ao, an, ao); return; }
    getSelection().setBaseAndExtent(sn, so, en, eo);
  }

  const endSel = (blocks) => { const b = blocks.length - 1; return caret(b, blocks[b].kind === 'att' ? 0 : runsLength(blocks[b].runs)); };

  const getState = () => {
    const blocks = readDoc().slice();   // 共有の配列は書き換えない（normalizeRows などが要素を差し替える）
    const sel = getSel() ?? (lastSel && lastSel.s.b < blocks.length ? lastSel : endSel(blocks));
    return { blocks, sel };
  };

  // ------------------------------------------------------------ DOM に描く
  // 発言への札の部品は、ここの 2 つ（span・glyph）から作る（web/dom.mjs の el・icon を呼ぶのはここだけ）。添付の札の操作と進み具合は React（mountMarkdownAttachment）
  const span = (cls, text) => el('span', cls, text);
  const glyph = (d) => { const svg = icon(d); svg.setAttribute('aria-hidden', 'true'); return svg; };

  function finishRefChip(chip, place) {
    const name = chip.lastElementChild;
    if (!name) return;
    name.classList.remove('ld');
    name.removeAttribute('aria-hidden');
    name.textContent = place;
    chip.setAttribute('aria-label', t('chat.refs.link', { place }));
  }

  function fillRefChip(chip, url) {
    const ref = parseMessageLink(url);
    const fallback = ref ? shortAddress(ref) : url;
    chip.setAttribute('aria-label', t('chat.refs.link', { place: fallback }));
    const settle = (place) => {
      if (chip.dataset.url !== url) return;
      finishRefChip(chip, place || fallback);
    };
    if (!ref || !ref.here || ref.elsewhere) { settle(null); return; }
    const known = knownPlace(ref);
    if (known) { settle(known); return; }
    try {
      const entry = resolvePlace(ref);
      if (entry.value !== undefined) { settle(entry.value); return; }
      entry.promise.then((place) => { if (chip.isConnected) settle(place); }, () => { if (chip.isConnected) settle(null); });
    } catch { settle(null); }
  }

  function createRefChip(source, url) {
    const chip = span('md-ref-link msg-link');
    chip.contentEditable = 'false';
    chip.dataset.mdText = source;
    chip.dataset.url = url;
    chip.title = url;
    chip.setAttribute('role', 'link');
    const name = span('msg-link-name ld', '');
    name.setAttribute('aria-hidden', 'true');
    chip.append(glyph(LINK_PATH), name);
    fillRefChip(chip, url);
    return chip;
  }

  /** text を、字と札の並び（文字列と札の要素）に分ける。append・replaceWith へそのまま渡せる */
  function linkParts(text, hits = messageLinkHits(text)) {
    if (!hits.length) return [text];
    const parts = [];
    let at = 0;
    for (const hit of hits) {
      if (hit.start > at) parts.push(text.slice(at, hit.start));
      parts.push(createRefChip(text.slice(hit.start, hit.end), hit.url));
      at = hit.end;
    }
    if (at < text.length) parts.push(text.slice(at));
    return parts;
  }

  function appendRuns(div, runs, { links = true } = {}) {
    let stack = [];   // { mark, node }
    let parent = div;
    for (const r of runs) {
      let p = 0;
      while (p < stack.length && p < r.marks.length && stack[p].mark.id === r.marks[p].id) p++;
      stack = stack.slice(0, p);
      parent = p ? stack[p - 1].node : div;
      for (let k = p; k < r.marks.length; k++) {
        const m = r.marks[k];
        const node = document.createElement(m.t === 'strong' ? 'strong' : m.t === 'em' ? 'em' : m.t === 'code' ? 'code' : 'a');
        node.dataset.mid = String(m.id);
        if (m.d) node.dataset.d = m.d;
        if (m.t === 'link') { node.dataset.url = m.url ?? ''; node.className = 'md-link'; node.title = m.url ?? ''; }
        parent.append(node);
        stack.push({ mark: m, node });
        parent = node;
      }
      parent.append(...(links && !r.marks.some((m) => m.t === 'code' || m.t === 'link') ? linkParts(r.text) : [r.text]));
    }
  }

  function atomInfo(b) {
    if (b.path) {
      const info = resolve(b.path);
      return info ?? { path: b.path, name: baseName(b.path), kind: 'file' };
    }
    const p = resolvedPids.get(b.pid);
    if (p) { const info = resolve(p); if (info) return info; }
    return null;
  }

  // 札ごとの React の箱は、札の div が入力欄の直下から外れたら外す（描き直し・置き換え・利用者の削除・元に戻す）。
  // 外れたかは root の直下の出入りで知り、同じ処理の中のまとめた出入りは 1 回の点検にまとめる。入力欄を閉じるとき（destroy）は全部外す
  const atoms = new Set();
  function dropAtom(div) { atoms.delete(div); div._atom?.unmount(); div._atom = null; }
  let sweepQueued = false;
  function queueSweep() {
    if (sweepQueued) return;
    sweepQueued = true;
    queueMicrotask(() => { sweepQueued = false; for (const div of atoms) if (div.parentNode !== root) dropAtom(div); });
  }
  const atomWatch = new MutationObserver(queueSweep);
  atomWatch.observe(root, { childList: true });

  /**
   * 添付の札を描く。共有の添付の表示（attachmentHtml）の上に、外す × とフォルダーの手がかりを React で足す。
   * 送っている途中・取り込み中・失敗の札は React の箱（div._atom で描き直すと、進み具合だけが変わる）
   */
  function fillAtom(div, b) {
    if (div._atom) dropAtom(div);
    div.replaceChildren();
    div.dataset.state = 'ok';
    const info = atomInfo(b);
    const atom = div._atom = mountMarkdownAttachment();
    const draw = atom.render;
    atoms.add(div);
    queueSweep();
    if (info) {
      // ほかのホストの会話の入力欄では、パスの画像をその会話のホストから読む（web/host-media.mjs。手元はこれまでどおり innerHTML）
      setHostHtml(div, attachmentHtml({ kind: info.kind === 'image' ? 'image' : 'file', path: info.path, dataUri: info.path ? undefined : info.dataUri, captionParams: { name: info.name } }), mediaScope());
      div.querySelector('img')?.setAttribute('draggable', 'false');
      const body = div.querySelector('.msg-att');
      body?.classList.add('md-att-body');
      // 出どころは札に触れたときの説明に。同じ名前の札にだけ、見分けの付くフォルダーを添える（web/composer-layout.mjs の attachFolderHints）
      if (body && (info.from === 'host' || info.from === 'device')) body.title = info.from === 'host' ? t('chat.attach.fromHost', { path: info.path }) : t('chat.attach.fromDevice', { name: info.name });
      // 外す × は札の右上。ポインターを置いたとき・札にフォーカスがあるときだけ出す（触る端末では常に。style.css）
      draw({ div, placed: { caption: info.hint ? div.querySelector('figcaption, a') : null, hint: info.hint, frame: div.querySelector('figure') ?? div,
        actions: [{ act: 'remove', label: t('chat.attach.remove'), path: X }] } });
      return;
    }
    const pend = opts.pending(b.pid) ?? { name: '', state: 'failed', error: t('chat.composerAtt.cancelled') };
    div.dataset.state = pend.state === 'sending' || pend.state === 'importing' ? pend.state : 'failed';
    draw({ div, upload: uploadView(pend) });
  }

  /** 送っている途中・取り込み中・失敗の札の中身 */
  function uploadView(pend) {
    const cancel = { act: 'cancel', label: t('chat.attach.cancel'), path: X };
    // ホストが取りに行っている画像（貼り付けの HTML）。進み具合は分からないので細い棒の中を光が往復する
    if (pend.state === 'importing') return { state: 'importing', title: t('chat.paste.importingTitle', { name: pend.name, host: pend.host ?? '' }),
      name: pend.name, host: pend.host, status: t('chat.paste.importing'), actions: [cancel] };
    if (pend.state === 'sending') return { state: 'sending', title: t('chat.attach.sendingTitle', { name: pend.name, size: formatBytes(pend.size ?? 0) }),
      name: pend.name, status: t('chat.attach.sending', { percent: pend.percent ?? 0 }), percent: pend.percent ?? 0, actions: [cancel] };
    // 理由は 1 行で切れることがある。全文は札の説明（title）に
    const failed = t('chat.composerAtt.failed', { error: pend.error ?? '' });
    return { state: 'failed', title: `${pend.name}\n${failed}`, name: pend.name, status: failed,
      actions: [{ act: 'retry', label: t('chat.composerAtt.retry'), path: RETRY }, { act: 'remove', label: t('chat.attach.remove'), path: X }] };
  }

  /** 仮の ID の添付の札（段落と同じく root の直下にある） */
  const attDiv = (pid) => [...root.children].find((n) => n.classList.contains('md-att') && n.dataset.pid === String(pid));

  function renderBlock(b) {
    const div = document.createElement('div');
    div.className = `md-b md-${b.kind}`;
    div.dataset.k = b.kind;
    if (b.marker) div.dataset.m = b.marker;
    if (b.pad) div.dataset.pad = '';
    setSrc(div, b);
    if (b.kind === 'att') {
      div.contentEditable = 'false';
      div.dataset.raw = b.raw ?? '';
      if (b.path) div.dataset.path = b.path;
      if (b.pid) div.dataset.pid = b.pid;
      fillAtom(div, b);
      return div;
    }
    if (b.kind === 'h') div.dataset.l = String(Math.min(4, /#+/.exec(b.marker)?.[0].length ?? 1));
    if (b.kind === 'code') div.spellcheck = false;
    if (b.runs.length) appendRuns(div, b.runs, { links: b.kind !== 'code' && !plain() }); else div.append(document.createElement('br'));
    return div;
  }

  // 行の描き方が同じかどうかの鍵。読み込んだままの字で送るための付属（src）は描き方に出ないので入れない（setSrc が属性だけを書き替える）
  const keyOf = (b) => {
    if (b.kind === 'att') return `att|${b.raw}|${b.path ?? ''}|${b.pid ?? ''}|${b.path ? '' : opts.pending(b.pid)?.state ?? (resolvedPids.has(b.pid) ? 'r' : 'x')}`;
    const body = () => { let k = keyMemo.get(b); if (k === undefined) { k = `|${JSON.stringify(b.runs.map(r => [r.text, r.marks.map(m => [m.id, m.t, m.d, m.url])]))}`; keyMemo.set(b, k); } return k; };
    return `${b.kind}|${b.marker}|${b.pad ? 1 : 0}|${plain() ? 1 : 0}${body()}`;
  };
  function setSrc(div, b) {
    const src = b.src ? JSON.stringify(b.src) : undefined;
    if (div.dataset.src !== src) setData(div, 'src', src);
  }

  // ---- 行の飾り（字下げ・項目の記号・引用の線・コードの角）。どれも前後の行で決まる（親の項目・番号・引用の深さ）ので、
  // 行の中身とは別に、行の記号を上から読んだ入れ物（md-doc.mjs の rowTree。遅延の続きは使わない）から毎回つける。
  // 字下げ・記号の決まりは履歴と同じ（md-structure.mjs の lineIndent・itemMarker）。
  // 中身（子の要素）には触らず属性だけを替えるので、キャレット・選択・IME の途中の字は動かない
  const decoKey = new WeakMap();
  const CODE_ROLES = new Set(['fence-open', 'code', 'fence-close', 'icode']);
  const BAR = 'linear-gradient(var(--line-strong),var(--line-strong))';
  function decoOf(b, li, prevCode, code, nextCode) {
    if (!li) return { key: '' };
    const at = lineIndent(li.node);
    const d = { ind: indentCss(at), mkAt: '', mk: '', bt: '', bars: '', barPos: '', q: at.bars.length, pos: '', fence: false };
    // 行で始まる項目のうち、一番内側のものの記号を、その項目の中身の手前に置く（"- - a" は内側の記号だけ）
    const item = li.marks.findLast((m) => m.node.t === 'item' && m.opened && m.end <= b.marker.length)?.node;
    if (item) { d.mk = itemMarker(item); d.bt = itemBullet(item); d.mkAt = indentCss(lineIndent(item)); }
    if (at.bars.length) { d.bars = at.bars.map(() => BAR).join(','); d.barPos = at.bars.map((x) => `${indentCss(x)} 0`).join(','); }
    if (code) {
      const top = prevCode !== code, bottom = nextCode !== code;
      d.pos = top && bottom ? 'topbottom' : top ? 'top' : bottom ? 'bottom' : 'mid';
      d.fence = li.role === 'fence-open' || li.role === 'fence-close';
    }
    d.key = JSON.stringify(d);
    return d;
  }
  const setVar = (div, name, v) => { if (v) div.style.setProperty(name, v); else div.style.removeProperty(name); };
  const setData = (div, name, v) => { if (v) div.dataset[name] = v; else delete div.dataset[name]; };
  function decorate(blocks = readDoc()) {
    const divs = blockDivs();
    const S = rowTree(blocks, layoutMemo);
    const codeOf = (i) => { const li = S.info[i]; return li && CODE_ROLES.has(li.role) ? li.node : null; };
    divs.forEach((div, i) => {
      const d = decoOf(blocks[i], S.info[i], codeOf(i - 1), codeOf(i), codeOf(i + 1));
      if (decoKey.get(div) === d.key) return;
      decoKey.set(div, d.key);
      setVar(div, '--md-ind', d.ind);
      setVar(div, '--md-mk-at', d.mkAt);
      setVar(div, '--md-bar-img', d.bars);
      setVar(div, '--md-bar-pos', d.barPos);
      setData(div, 'mk', d.mk);
      setData(div, 'bt', d.bt);
      setData(div, 'q', d.q ? String(d.q) : '');
      setData(div, 'pos', d.pos);
      setData(div, 'fence', d.fence ? '1' : '');
    });
    observer.takeRecords();   // 飾りの属性は中身ではないので、読み直さない
  }

  /**
   * 文書に合わせて DOM を作り直す。頭と尻で同じ行はそのまま残す（添付の画像を読み直さない）。
   * 同じかどうかは、いまの DOM を読んだ中身で比べる（打った字は DOM にだけあるので、描いたときの印は当てにならない）
   */
  function paint(blocks, { force = false } = {}) {
    const keys = blocks.map(keyOf);
    const old = blockDivs();
    const oldBlocks = readDoc();
    const oldKeys = force ? [] : oldBlocks.map(keyOf);
    let head = 0;
    while (head < old.length && head < blocks.length && oldKeys[head] === keys[head]) head++;
    let tail = 0;
    while (tail < old.length - head && tail < blocks.length - head && oldKeys.at(-1 - tail) === keys.at(-1 - tail)) tail++;
    const fresh = [];
    for (let i = head; i < blocks.length - tail; i++) fresh.push(renderBlock(blocks[i]));
    const after = tail ? old.at(-tail) : null;
    for (let i = head; i < old.length - tail; i++) old[i].remove();
    for (const d of fresh) root.insertBefore(d, after);
    // 残した行の src は、この下の decorate が行を読むときに observer の記録から取り込まれる
    for (let i = 0; i < head; i++) setSrc(old[i], blocks[i]);
    for (let i = 1; i <= tail; i++) setSrc(old.at(-i), blocks.at(-i));
    decorate(blocks);
    markGalleries();
    syncEmpty();
  }

  /** 隣り合う画像の札（と取り込み中の札）が 3 つ以上続くところだけ、小さなタイルにして横へ並べる（data-gal。見た目だけで、1 行 = 1 つの札は変わらない）。1・2 枚は今の大きさ */
  function markGalleries() {
    let run = [];
    const settle = () => {
      for (const d of run) { if (run.length >= 3) { if (d.dataset.gal === undefined) d.dataset.gal = ''; } else if (d.dataset.gal !== undefined) delete d.dataset.gal; }
      run = [];
    };
    for (const d of root.children) {
      if (!d.classList?.contains('md-b')) continue;
      if (d.dataset.k === 'att' && (d.querySelector('.msg-att-img') || d.dataset.state === 'importing')) run.push(d);
      else { settle(); if (d.dataset.gal !== undefined) delete d.dataset.gal; }
    }
    settle();
  }

  function syncEmpty() {
    const divs = blockDivs();
    const empty = divs.length === 1 && divs[0].dataset.k === 'p' && !textLen(divs[0]);
    root.dataset.empty = String(empty);
  }

  function decorateLinks({ force = false } = {}) {
    if (plain() || composing || endTimer !== null || root.getAttribute('contenteditable') !== 'true') return;
    const sel = getSel();
    const hadSel = Boolean(sel);
    // 入力欄にいるのに今のカーソルが文書の中に読めないときは、どこで打っているか分からないので、離れるまで札にしない
    if (!force && !hadSel && hasFocus()) return;
    const start = hadSel ? root.selectionStart : 0, end = hadSel ? root.selectionEnd : 0;
    const caretAt = !force && hadSel && start === end ? sel?.s ?? null : null;
    let changed = false;
    const rows = blockDivs();
    for (const row of rows) {
      if (row.dataset.k === 'code' || row.dataset.k === 'att') continue;
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      const nodes = [];
      let n;
      while ((n = walker.nextNode())) if (!n.parentElement?.closest('code, a, .mb, .mp, .md-ref-link')) nodes.push(n);
      for (const node of nodes) {
        let hits = messageLinkHits(node.nodeValue);
        // カーソルが URL の中・すぐ後ろにある間は、まだ打っている途中として字のまま置く（文書の位置で見る。DOM のノードは描き直しで替わる）
        if (caretAt && hits.length && rows[caretAt.b] === row) {
          const base = measureDomPosition(row, node, 0);
          // URL の尻の記号（? や . など）は URL に数えない読み方なので、空白までを「打っている途中」に含める
          const text = node.nodeValue;
          hits = hits.filter((hit) => {
            let tail = hit.end;
            while (tail < text.length && !/\s/.test(text[tail])) tail++;
            return !(base + hit.start <= caretAt.v && caretAt.v <= base + tail);
          });
        }
        if (!hits.length) continue;
        node.replaceWith(...linkParts(node.nodeValue, hits));
        changed = true;
      }
    }
    if (!changed) return;
    flush();
    if (hadSel) root.setSelectionRange(start, end);
  }

  function refChipRange(chip) {
    const parent = chip?.parentNode;
    if (!parent) return null;
    const start = domToPos(parent, [...parent.childNodes].indexOf(chip));
    if (!start) return null;
    const len = (chip.dataset.mdText ?? '').length;
    return { s: start, e: { b: start.b, v: start.v + len } };
  }

  function refChipAtCaret(direction) {
    const sel = getSel();
    if (!sel || !isCollapsed(sel)) return null;
    const row = blockDivs()[sel.s.b];
    if (!row) return null;
    for (const chip of chipsIn(row)) {
      const range = refChipRange(chip);
      if (!range) continue;
      if (direction < 0 && range.e.b === sel.s.b && range.e.v === sel.s.v) return { chip, range };
      if (direction > 0 && range.s.b === sel.s.b && range.s.v === sel.s.v) return { chip, range };
    }
    return null;
  }

  // ------------------------------------------------------------ 状態の反映
  function report() {
    const next = atomsNow();
    const added = new Set([...next].filter(k => !known.has(k))), removed = new Set([...known].filter(k => !next.has(k)));
    known = next;
    if (added.size || removed.size) opts.onAtoms({ added, removed });
  }

  function fire() {
    synthetic = true;
    try { root.dispatchEvent(new Event('input', { bubbles: true })); } finally { synthetic = false; }
  }

  function clearAtomSel() {
    if (selAtom === null) return;
    selAtom = null;
    for (const n of root.querySelectorAll('.md-att.sel')) n.classList.remove('sel');
    root.classList.remove('md-atom-sel');
  }

  /** 文書を反映して、置いた選択位置を返す。reason は履歴の分け方（'type' 以外はまとめない）。native: false なら input イベントを自分で出す */
  function apply(next, reason = 'edit', { silent = false, preview = false } = {}) {
    clearAtomSel();
    next = settled(next);
    paint(next.blocks);
    if (hasFocus()) { setDomSel(next.sel, next.sel.after); reveal(next.sel); } else lastSel = next.sel;
    // 録音中の添付の出し入れは、話している途中の文を入れずに記録する（元に戻すの順は、整えた文 → 元の文字 → 話す前のまま）
    if (!preview) history.push(reason !== 'speech' && speech?.expected() === textSignature(next.blocks)
      ? settled(speech.compose(next, null)) : next, reason);
    report();
    if (!silent) fire();
    return next.sel;
  }

  /** 操作の結果を構造に合わせて読み直した写し（親の項目を消した子・字下げを変えた行の種類）。キャレットも同じ字の上に置き直す */
  function settled(state) {
    const next = { ...state, blocks: state.blocks.slice(), sel: { ...state.sel, s: { ...state.sel.s }, e: { ...state.sel.e } } };
    normalizeRows(next.blocks, { resolve, plain: plain(), sel: next.sel });
    fixPids(next.blocks);
    return next;
  }

  /** 欄の中でキャレットの行が見えるところまでスクロールする（プログラムから動かしたキャレットはブラウザーが追わない） */
  function reveal(sel) {
    blockDivs()[Math.min(sel.s.b, root.children.length - 1)]?.scrollIntoView?.({ block: 'nearest' });
  }

  function fixPids(blocks) {
    blocks.forEach((b, i) => {
      if (b.kind !== 'att' || b.path || !resolvedPids.has(b.pid)) return;
      const path = resolvedPids.get(b.pid);
      const { pid, ...rest } = b;
      blocks[i] = { ...rest, path, raw: newAtom({ path, locale: opts.locale() }).raw };
    });
  }

  // ------------------------------------------------------------ ブラウザーの編集のあと
  function syncFromDom(ch, reason = 'type') {
    sanitize();
    let st = getState();
    if (ch && !plain()) {
      const trig = applyTriggers(st, ch);
      if (trig) {
        history.push(st, 'type');
        st = trig.state;
        normalizeRows(st.blocks, { resolve, sel: st.sel });
        fixPids(st.blocks);
        paint(st.blocks);
        setDomSel(st.sel, st.sel.after);
        outside = st.sel.after ? { b: st.sel.s.b, v: st.sel.s.v } : null;
        history.push(st, 'format');
        report();
        syncEmpty();
        decorateLinks();
        return;
      }
    }
    outside = null;
    if (normalizeRows(st.blocks, { resolve, plain: plain(), sel: st.sel })) { paint(st.blocks); if (hasFocus()) setDomSel(st.sel); }
    else decorate(st.blocks);
    history.push(st, reason);
    syncEmpty();
    report();
    decorateLinks();
  }

  // ------------------------------------------------------------ イベント
  const isOutside = (sel) => outside && sel && isCollapsed(sel) && sel.s.b === outside.b && sel.s.v === outside.v;
  // 変換が終わった（compositionend）が、まだ DOM を読み直していない間の印。次の tick か、その前に来た構造の操作が読み直す（finishComposition）
  let endTimer = null;
  // 変換中に来た「欄を描き直す」仕事（添付の情報の変化・届いた添付）は、変換が終わってから走らせる（変換中の字を消さないため）
  let afterComposition = [];
  const whenIdle = (fn) => { if (composing) { afterComposition.push(fn); return true; } return false; };

  function dropZwsp() {
    if (!zwsp) return;
    const s = getSelection();
    const at = s.anchorNode === zwsp ? s.anchorOffset : null;
    const removed = zwsp.nodeValue.slice(0, at ?? undefined).split('\u200b').length - 1;
    zwsp.nodeValue = zwsp.nodeValue.replace(/\u200b/g, '');
    if (at !== null) s.setBaseAndExtent(zwsp, Math.max(0, at - removed), zwsp, Math.max(0, at - removed));
    zwsp = null;
  }

  /** 変換の後始末（見えない字を取り除き、DOM から文書を読み直す）。次の tick で走るが、その前に来た Enter などがあれば先に走らせる */
  function finishComposition() {
    if (endTimer === null) return;
    clearTimeout(endTimer);
    endTimer = null;
    dropZwsp();
    syncFromDom(null);
    const later = afterComposition;
    afterComposition = [];
    for (const fn of later) fn();
  }

  /**
   * 利用者の編集の直前に、録音中の音声入力へ伝える（そこで待ちを打ち切る。web/voice/dictation.mjs）。
   * kind は 'add'（打つ・改行・貼る・落とす）| 'change'（消す・戻す・書式）| 'compose'（変換の開始）| 'attach'（添付を足す）。
   * false なら、その操作は捨てる（送った直後の欄には、消す・戻すを効かせない）
   */
  const userEdit = (kind) => speech?.edit?.(kind) !== false;

  root.addEventListener('compositionstart', () => {
    userEdit('compose');   // 欄は描き直さないので、変換はそのまま続く
    // 続けて次の変換が始まった（単語ごとに変換を作るキーボード）: 前の後始末は、この変換が終わってからまとめて
    if (endTimer !== null) { clearTimeout(endTimer); endTimer = null; dropZwsp(); }
    // 整えた直後の位置で変換を始めるときは、要素の外に立たせるために、見えない字（変換の後で取り除く）を置いて始める
    if (isOutside(getSel())) {
      const s = getSelection(), node = s.anchorNode, block = blockOf(node);
      let top = node;
      while (top && top.parentNode !== block) top = top.parentNode;
      if (top) {
        if (top.nodeType === 3 && !top.nodeValue) { top.nodeValue = '\u200b'; zwsp = top; }
        else { zwsp = document.createTextNode('\u200b'); top.after(zwsp); }
        s.setBaseAndExtent(zwsp, 1, zwsp, 1);
      }
    }
    outside = null;
    composing = true;
  });
  root.addEventListener('compositionend', () => {
    // composing はここですぐ戻す（Android などで確定の直後に来る Enter を、ブラウザーの行の分割に任せない）。
    // Safari は compositionend のあとに最後の input が来るので、DOM の読み直しは次の tick（それまでの input は読み直さない）
    composing = false;
    if (endTimer !== null) clearTimeout(endTimer);
    endTimer = setTimeout(finishComposition, 0);
  });

  const singleBlockRange = (sel) => sel.s.b === sel.e.b && blockDivs()[sel.s.b]?.dataset.k !== 'att';

  /** beforeinput の対象の範囲（スペルチェックの置き換えは、選択ではなく語が対象）。無ければ null */
  function targetSel(e) {
    const r = e.getTargetRanges?.()[0];
    const a = r && domToPos(r.startContainer, r.startOffset), b = r && domToPos(r.endContainer, r.endOffset);
    return a && b ? orderSel(a, b) : null;
  }
  /**
   * クリップボードに構造のある HTML（見出し・リスト・引用・コード・太字・リンク・画像・表など）があれば、text/plain があっても HTML を優先し、
   * 入力欄の形にして入れる（書式は Markdown に、画像は文中の札に）。入れたら true。
   * 構造の無い HTML（色付きの span だけの VS Code・ターミナルなど）・シェルの形・コードの中は対象外で、text/plain を使う。
   * HTML は DOM に入れない（DOMParser で読むだけ。外の画像は読み込まれない）。Ctrl+Shift+V は text/plain だけが届くので平文になる
   */
  function pasteRichFrom(dt) {
    if (plain()) return false;
    const rich = richFromClipboard(dt);
    if (!rich) return false;
    if (endTimer !== null) finishComposition();
    const before = getState();
    if (before.blocks[before.sel.s.b]?.kind === 'code' || editor.inCode()) return false;
    const images = rich.lines.filter(l => l.image).map(l => l.image);
    // 送信待ちならここで欄が空になる。貼り付け位置はその後で読む。
    userEdit(images.length && !rich.lines.some(l => l.md?.trim()) ? 'attach' : 'add');
    const s = getState();
    const pids = images.length ? opts.importImages(images) : [];
    let k = 0;
    const parts = [];
    for (const l of rich.lines) {
      if (l.md !== undefined) { parts.push({ md: l.md }); continue; }
      const pid = pids[k++];
      if (pid) parts.push({ atom: newAtom({ pid, locale: opts.locale() }) });
    }
    if (parts.length) apply(pasteRich(s, parts, { resolve }), 'paste');
    return true;
  }

  /** クリップボード・ドロップの中身を字にする。text/plain があればそれ、無ければ text/html の字（ブロックごとに改行。HTML は入れない） */
  function clipboardText(dt) {
    const plainText = dt?.getData('text/plain');
    if (plainText) return plainText;
    const html = dt?.getData('text/html');
    return html ? htmlToText(html) : '';
  }

  root.addEventListener('beforeinput', (e) => {
    if (composing || e.isComposing) return;
    const type = e.inputType;
    if (root.getAttribute('contenteditable') !== 'true') return;
    // 変換が終わった直後（まだ読み直していない）に来た操作は、読み直してから
    if (endTimer !== null && !/Composition/.test(type)) finishComposition();
    if (type === 'insertFromPaste' && e.data == null && pasteRichFrom(e.dataTransfer)) { e.preventDefault(); return; }
    // 送る・欄を空にするのは、下で欄を読む前に済む
    if (!type.startsWith('format') && !userEdit(/^(delete|history)/.test(type) ? 'change' : 'add')) { e.preventDefault(); return; }
    const st = () => getState();
    const done = (next, reason) => { e.preventDefault(); apply(next, reason); };
    if (type === 'insertParagraph' || type === 'insertLineBreak') return done(enter(st(), { plain: plain(), soft: type === 'insertLineBreak' }), 'enter');
    if (type === 'historyUndo') { e.preventDefault(); undo(); return; }
    if (type === 'historyRedo') { e.preventDefault(); redo(); return; }
    if (type.startsWith('format')) { e.preventDefault(); return; }
    // 貼り付け（クリップボードの中身は paste が字にして入れる。ここに来るのは paste で止めなかった経路）。HTML はそのまま入れない
    if (type === 'insertFromPaste' || type === 'insertFromPasteAsQuotation' || (type === 'insertReplacementText' && e.dataTransfer)) {
      e.preventDefault();
      const text = e.data ?? clipboardText(e.dataTransfer);
      if (!text) return;
      const s0 = st();
      const target = type === 'insertReplacementText' ? targetSel(e) : null;   // スペルチェックの置き換えは対象の語を差し替える
      const s = target ? { blocks: s0.blocks, sel: target } : s0;
      done(text.includes('\n') ? pasteText(s, text, { plain: plain(), resolve }) : insertText(s, text), target ? 'type' : 'paste');
      return;
    }
    if (type === 'insertText' || type === 'insertReplacementText') {
      const data = e.data ?? '';
      // 1 字の打鍵（ふつうの経路）は選択だけを見る。文書は構造の操作に入るときだけ読む
      const sel = data.includes('\n') ? null : getSel();
      if (sel && !(outside && data)) {
        if (isCollapsed(sel) && /^[A-Za-z0-9]$/.test(data) && refChipAtCaret(-1)) return done(insertText(st(), ` ${data}`), 'type');
        if (isCollapsed(sel) || singleBlockRange(sel)) return;   // 打った字はブラウザーに任せる（input で読み直し、整形を見る）
      }
      const s = st();
      if (data.includes('\n')) return done(pasteText(s, data, { plain: plain(), resolve }), 'paste');
      if (isOutside(s.sel) && data) { outside = null; return done(insertPlain(s, data), 'type'); }
      if (!isCollapsed(s.sel) && !singleBlockRange(s.sel)) return done(insertText(s, data), 'type');
      return;
    }
    if (type === 'insertFromDrop' || type === 'insertFromYank' || type === 'insertLink') {
      e.preventDefault();
      const text = e.dataTransfer?.getData('text/plain');
      if (type === 'insertFromDrop' && text) {
        let s = st();
        const r = e.getTargetRanges?.()[0];
        if (r) { const p = domToPos(r.startContainer, r.startOffset); if (p) s = { blocks: s.blocks, sel: caret(p.b, p.v) }; }
        apply(pasteText(s, text, { plain: plain(), resolve }), 'paste');
      }
      return;
    }
    if (type.startsWith('deleteContent') || type.startsWith('deleteWord') || type.startsWith('deleteSoft') || type.startsWith('deleteHard') || type === 'deleteByDrag' || type === 'deleteByCut') {
      const s = st();
      if (!isCollapsed(s.sel)) { if (!singleBlockRange(s.sel)) done(deleteSelection(s), 'delete'); return; }
      const backward = /Backward$/.test(type);
      const forward = /Forward$/.test(type);
      const blk = s.blocks[s.sel.s.b];
      if (backward && s.sel.s.v === 0) return done(backspaceAtStart(s), 'delete');
      if (forward && s.sel.s.v >= (blk.kind === 'att' ? 0 : runsLength(blk.runs))) return done(deleteAtEnd(s), 'delete');
    }
  });

  root.addEventListener('input', (e) => {
    if (synthetic) return;
    // 変換の最中と、確定の直後に来る変換の input（読み直しは finishComposition が）
    if (composing || e.isComposing || (endTimer !== null && /Composition/.test(e.inputType))) { syncEmpty(); return; }
    const ch = e.inputType === 'insertText' && typeof e.data === 'string' && e.data.length === 1 ? e.data : null;
    syncFromDom(ch, e.inputType?.startsWith('delete') ? 'delete' : 'type');
  });

  const undo = () => { const s = history.undo(); if (s) restore(s); };
  const redo = () => { const s = history.redo(); if (s) restore(s); };
  function restore(s) {
    clearAtomSel();
    fixPids(s.blocks);
    paint(s.blocks);
    if (hasFocus()) { setDomSel(s.sel); reveal(s.sel); } else lastSel = s.sel;
    history.touch(s.sel);
    report();
    fire();
  }

  root.addEventListener('keydown', (e) => {
    if (composing || e.isComposing || e.keyCode === 229) return;
    if (endTimer !== null) finishComposition();
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey && e.key.toLowerCase() === 'z') { e.preventDefault(); if (userEdit('change')) (e.shiftKey ? redo : undo)(); return; }
    if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'y') { e.preventDefault(); if (userEdit('change')) redo(); return; }
    if (mod || e.altKey) return;
    if (selAtom !== null) { atomKeydown(e); return; }
    if (e.key === 'Backspace' || e.key === 'Delete') {
      const hit = refChipAtCaret(e.key === 'Backspace' ? -1 : 1);
      if (hit) {
        e.preventDefault();
        if (!userEdit('change')) return;
        const cur = getState();
        apply(deleteSelection({ blocks: cur.blocks, sel: hit.range }), 'delete');
      }
      return;
    }
    // 箇条書き・番号の行の Tab / Shift+Tab は字下げ。字下げできない場所では止めず、フォーカスは今までどおり動く
    if (e.key === 'Tab') {
      const next = plain() ? null : indentList(getState(), e.shiftKey ? -1 : 1);
      if (next) { e.preventDefault(); if (userEdit('change')) apply(next, 'indent'); }
      return;
    }
    // 添付のすぐ隣で矢印を押したら、添付を選ぶ（文字は入れられないので、先に外す・間に行を足す）
    if (e.shiftKey || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    const sel = getSel();
    if (!sel || !isCollapsed(sel)) return;
    const divs = blockDivs();
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const hit = refChipAtCaret(e.key === 'ArrowLeft' ? -1 : 1);
      if (hit) {
        e.preventDefault();
        const at = e.key === 'ArrowLeft' ? hit.range.s : hit.range.e;
        setDomSel(caret(at.b, at.v));
        return;
      }
    }
    const cur = divs[sel.s.b];
    if (!cur || cur.dataset.k === 'att') return;
    const len = textLen(cur);
    const back = e.key === 'ArrowUp' || (e.key === 'ArrowLeft' && sel.s.v === 0);
    const fwd = e.key === 'ArrowDown' || (e.key === 'ArrowRight' && sel.s.v >= len);
    if ((e.key === 'ArrowUp' || e.key === 'ArrowLeft') && back && sel.s.v === 0 && divs[sel.s.b - 1]?.dataset.k === 'att') { e.preventDefault(); selectAtom(sel.s.b - 1); }
    else if ((e.key === 'ArrowDown' || e.key === 'ArrowRight') && fwd && sel.s.v >= len && divs[sel.s.b + 1]?.dataset.k === 'att') { e.preventDefault(); selectAtom(sel.s.b + 1); }
  });

  // ------------------------------------------------------------ 添付を選んでいる間のキー
  function selectAtom(i) {
    clearAtomSel();
    const div = blockDivs()[i];
    if (!div) return;
    selAtom = i;
    div.classList.add('sel');
    root.classList.add('md-atom-sel');
    div.scrollIntoView?.({ block: 'nearest' });
  }

  function atomKeydown(e) {
    const s = getState();
    const i = selAtom;
    const divs = blockDivs();
    const key = atomKey(s.blocks[i]);
    const caretAt = (b, v) => { clearAtomSel(); setDomSel(caret(b, v)); };
    if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); if (userEdit('change')) apply(removeAtoms({ ...s, sel: caret(i, 0) }, (b) => atomKey(b) === key), 'delete'); return; }
    if (e.key === 'Enter') {
      e.preventDefault();
      userEdit('add');
      if (selAtom === null) return;   // 送って欄が空になった
      const next = { blocks: s.blocks.slice(), sel: caret(i + 1, 0) };
      next.blocks.splice(i + 1, 0, emptyBlock());
      apply(next, 'enter');
      return;
    }
    if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
      e.preventDefault();
      if (divs[i - 1]?.dataset.k === 'att') selectAtom(i - 1);
      else if (i > 0) caretAt(i - 1, textLen(divs[i - 1]));
      else caretAt(Math.min(1, divs.length - 1), 0);
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
      e.preventDefault();
      if (divs[i + 1]?.dataset.k === 'att') selectAtom(i + 1); else caretAt(Math.min(i + 1, divs.length - 1), 0);
      return;
    }
    if (e.key === 'Escape') { e.preventDefault(); caretAt(Math.min(i + 1, divs.length - 1), 0); return; }
    if (e.key === 'Tab' || e.key.length !== 1) { clearAtomSel(); return; }
    // 文字を打った: 添付の次に行を足して入れる
    e.preventDefault();
    userEdit('add');
    if (selAtom === null) { apply(insertText(getState(), e.key), 'type'); return; }   // 送って欄が空になった
    const next = { blocks: s.blocks.slice(), sel: caret(i + 1, 0) };
    next.blocks.splice(i + 1, 0, emptyBlock());
    apply(insertText(next, e.key), 'type');
  }

  root.addEventListener('pointerdown', (e) => {
    const link = e.target.closest?.(LINK_CHIP);
    if (link) {
      e.preventDefault();
      root.focus();
      const range = refChipRange(link);
      if (range) setDomSel(caret(range.e.b, range.e.v));
      clearAtomSel();
      return;
    }
    const att = e.target.closest?.('.md-att');
    if (att && !e.target.closest('button, a')) { e.preventDefault(); root.focus(); selectAtom(blockDivs().indexOf(att)); return; }
    clearAtomSel();
  });
  root.addEventListener('blur', () => { decorateLinks({ force: true }); clearAtomSel(); if (!bar?.editingLink()) hideBar(); });

  // ------------------------------------------------------------ コピー・切り取り・貼り付け
  root.addEventListener('copy', (e) => {
    const s = getState();
    if (isCollapsed(s.sel)) return;
    e.preventDefault();
    e.clipboardData.setData('text/plain', selectionMarkdown(s));
  });
  root.addEventListener('cut', (e) => {
    const s = getState();
    if (isCollapsed(s.sel)) return;
    e.preventDefault();
    e.clipboardData.setData('text/plain', selectionMarkdown(s));
    if (userEdit('change')) apply(deleteSelection(s), 'delete');
  });
  root.addEventListener('paste', (e) => {
    // ファイル（画像）は client.mjs の paste が添付にする
    if (e.clipboardData?.files?.length) return;
    // 構造のある HTML は書式・画像ごと入れる（pasteRichFrom）。そうでなければ字にして入れる（HTML だけのクリップボードも）。
    // どちらも HTML そのものは入れない（外の画像を読みに行かせない）
    e.preventDefault();
    if (pasteRichFrom(e.clipboardData)) return;
    const text = clipboardText(e.clipboardData);
    if (!text) return;
    userEdit('add');
    if (endTimer !== null) finishComposition();
    apply(pasteText(getState(), text, { plain: plain(), resolve }), 'paste');
  });

  // ------------------------------------------------------------ 添付のボタン
  root.addEventListener('click', (e) => {
    const div = e.target.closest?.('.md-att');
    if (!div) return;
    const act = e.target.closest('[data-act]');
    const key = div.dataset.path ? `p:${normalizeAttachmentPath(div.dataset.path)}` : `i:${div.dataset.pid}`;
    if (act) { e.preventDefault(); opts.onAtomAction(act.dataset.act, key, div); return; }
    const info = div.dataset.path ? (resolve(div.dataset.path) ?? { path: div.dataset.path, name: baseName(div.dataset.path), kind: 'file' }) : null;
    if (!info) return;
    const zoom = e.target.closest('.msg-att-zoom');
    if (zoom) { e.preventDefault(); e.stopPropagation(); opts.onZoom(info, zoom); return; }
    if (e.target.closest('a')) { e.preventDefault(); e.stopPropagation(); opts.onOpenFile(info, e.target.closest('a')); }
  });

  // ------------------------------------------------------------ 選択の追跡と書式バー
  const onSelectionChange = () => {
    const s = getSelection();
    if (!s?.rangeCount || !root.contains(s.anchorNode)) { hideBar(); return; }
    const sel = getSel();
    if (sel) lastSel = sel;
    if (selAtom !== null && !root.classList.contains('md-atom-sel')) clearAtomSel();
    decorateLinks();
    requestAnimationFrame(updateBar);
  };
  document.addEventListener('selectionchange', onSelectionChange);

  function hideBar() { bar?.hide(); }

  function ensureBar() {
    if (bar) return bar;
    // i18n-dynamic: chat.composerFormat.
    const actions = [['strong', 'B', 'b'], ['em', 'I', 'i'], ['code', '</>', 'c'], ['link', t('chat.composerFormat.link'), 'l']]
      .map(([type, text, cls]) => ({ type, text, className: `md-bar-btn md-bar-${cls}`, label: t(`chat.composerFormat.${type}`) }));
    bar = createMarkdownToolbar(root.parentElement ?? root.ownerDocument.body, {
      label: t('chat.composerFormat.label'), actions,
      applyMark: type => userEdit('change') && (type === 'link' ? askLink() : apply(toggleMark(getState(), type), 'format')),
    });
    return bar;
  }

  function askLink() {
    const s = getState();
    if (marksInRange(s).has('link')) { apply(toggleMark(s, 'link'), 'format'); return; }
    ensureBar().openLink({
      label: t('chat.composerFormat.url'),
      finish(url) {
        root.focus();
        if (url) apply(toggleMark({ ...getState(), sel: s.sel }, 'link', { url }), 'format');
      },
    });
  }

  function updateBar() {
    if (bar?.editingLink()) return;
    if (plain() || composing || !hasFocus()) { hideBar(); return; }
    const sel = getSel();
    const divs = blockDivs();
    const ok = sel && !isCollapsed(sel) && sel.s.b === sel.e.b && !['att', 'code'].includes(divs[sel.s.b]?.dataset.k);
    if (!ok) { hideBar(); return; }
    const range = getSelection().getRangeAt(0).getBoundingClientRect();
    if (!range.width && !range.height) { hideBar(); return; }
    const state = { blocks: readDoc(), sel };   // 読み取りだけ
    ensureBar().show(marksInRange(state), range);
  }

  // ------------------------------------------------------------ textarea と同じ窓口
  function setValue(md, editing) {
    speech = null;
    const blocks = restoreEditing(String(md ?? ''), editing, { resolve, plain: plain() });
    // 丸ごとの入れ替えは全部描き直す。札の画像を読むホスト（mediaScope）と名前（atomInfo）は行の鍵に出ないので、
    // 会話を切り替えても同じ行が残ると、前のホストの画像が残る
    paint(blocks, { force: true });
    const sel = endSel(blocks);
    lastSel = sel;
    if (hasFocus()) setDomSel(sel);
    history.reset({ blocks, sel });
    known = atomKeys(blocks);
    clearAtomSel();
    syncEmpty();
  }

  function offsets() {
    const blocks = readDoc();
    const sel = getSel() ?? lastSel ?? endSel(blocks);
    const lay = layout();
    return { start: posToOffset(blocks, sel.s, lay), end: posToOffset(blocks, sel.e, lay) };
  }

  function setRange(a, b) {
    const blocks = readDoc(), lay = layout();
    const sel = orderSel(offsetToPos(blocks, a, lay), offsetToPos(blocks, b, lay));
    lastSel = sel;
    if (hasFocus()) setDomSel(sel);
  }

  Object.defineProperties(root, {
    value: { configurable: true, get: markdownNow, set: setValue },
    selectionStart: { configurable: true, get: () => offsets().start, set: (n) => setRange(n, Math.max(n, offsets().end)) },
    selectionEnd: { configurable: true, get: () => offsets().end, set: (n) => setRange(Math.min(n, offsets().start), n) },
    placeholder: {
      configurable: true, get: () => root.getAttribute('placeholder') ?? '',
      // 読み上げの名前は固定にし、placeholder（中断中は「指示を変えて続ける…」などに変わる）は aria-placeholder に入れる
      set: (v) => { root.setAttribute('placeholder', v); root.setAttribute('aria-placeholder', v); },
    },
    readOnly: {
      configurable: true, get: () => root.getAttribute('aria-readonly') === 'true',
      set: (v) => { if (v) root.setAttribute('aria-readonly', 'true'); else root.removeAttribute('aria-readonly'); syncEditable(); },
    },
    disabled: {
      configurable: true, get: () => root.getAttribute('aria-disabled') === 'true',
      set: (v) => { if (v) root.setAttribute('aria-disabled', 'true'); else root.removeAttribute('aria-disabled'); syncEditable(); },
    },
  });
  function syncEditable() {
    root.setAttribute('contenteditable', root.readOnly || root.disabled ? 'false' : 'true');
    root.tabIndex = root.disabled ? -1 : 0;
  }
  root.setSelectionRange = (a, b) => setRange(a, b);
  root.setRangeText = (text, start = offsets().start, end = offsets().end) => {
    const s = getState();
    const next = replaceKeepingPending(s, String(text), start, end, { resolve, plain: plain() });
    apply(next, 'edit', { silent: true });
  };
  root.setAttribute('placeholder', root.getAttribute('placeholder') ?? '');
  root.setAttribute('aria-placeholder', root.getAttribute('placeholder'));

  // ------------------------------------------------------------ 外から使う窓口
  const editor = {
    getState,
    whenIdle,
    // 途中の読みは同じ位置で差し替え、最後に一度だけ元に戻せるようにする。
    // 書くのは話した文だけで、添付はそのときの文書のものを残す（createSpeech）。字が変わっていたら書かない（添付の出し入れでは変わらない）
    userEdit,
    /** onEdit(kind) は、利用者の編集の直前に呼ぶ（userEdit） */
    beginDictation(onEdit) {
      finishComposition();
      const before = getState();
      const pos = hasFocus() ? before.sel.s : endSel(before.blocks).s;
      // 届いて仮の ID がパスに替わった添付も、同じ添付と見る
      const keyOf = (b) => b.pid ?? [...resolvedPids].find(([, path]) => path === b.path)?.[0] ?? b.path;
      const spoken = createSpeech(before, pos, { resolve, plain: plain() }, keyOf);
      let placed = hasFocus() ? before.sel : caret(pos.b, pos.v);
      // 添付の上・添付の余白の行で話し始めた: 話す行を先に開く（録音中に貼った添付は、その後ろに入る）
      if (spoken.alone) placed = apply(spoken.compose(before, ''), 'speech', { preview: true });
      const textNow = () => textSignature(readDoc());
      let expected = textNow();
      const own = speech = { compose: spoken.compose, expected: () => expected, edit: onEdit };
      const write = (fixed, partial, done = false) => {
        CSS.highlights?.delete('dictation');
        if (composing || expected !== textNow()) return false;
        const value = fixed + partial;
        placed = apply(spoken.compose(getState(), value || (done ? null : '')), 'speech', { preview: !done || !value });
        expected = textNow();
        if (partial && CSS.highlights) CSS.highlights.set('dictation', new Highlight(...ranges([[fixed.length, value.length]])));
        return true;
      };
      /** 書き込んだ文の中の位置の組 [from, to] の Range（整えて変わった字に色を付ける） */
      const ranges = (spans) => {
        const at = spoken.locate(readDoc(), layout());
        return spans.map(([from, to]) => {
          const range = document.createRange();
          range.setStart(...posToDom(at(from), false));
          range.setEnd(...posToDom(at(to), false));
          return range;
        });
      };
      write.ranges = ranges;
      /** 話した所の、いまの Markdown の中の位置 [from, to)。字が書いたままで、中に添付が無いときだけ（違えば null） */
      write.span = () => (expected === textNow() ? spoken.span(readDoc()) : null);
      // 欄を描き直さず、戻す記録にだけ values を順に積む（変換を始めて止めたとき。描き直すと変換が切れる）
      write.remember = (values) => {
        if (expected !== textNow()) return false;
        const now = getState();
        for (const value of [null, ...values]) history.push(settled(spoken.compose(now, value)), 'edit');
        return true;
      };
      // 書いた文の直後（何も書かなければ話し始める前）にキャレットを置く。focus() は先頭に置くので、焦点を当てた後に呼ぶ
      write.place = () => {
        lastSel = placed;
        if (hasFocus()) { setDomSel(placed, placed.after); reveal(placed); }
      };
      // 録音が終わった。この後の write は、添付を普通に足す欄へ話した文を書くだけ
      write.end = () => { if (speech === own) speech = null; };
      return write;
    },
    /** 行の要素と送信する Markdown。表示名が同じでも、リンク先やコードの印が違えば別の字になる。 */
    *markdownRows() {
      const divs = blockDivs();
      for (const { b, raw } of layout().lines) yield { row: divs[b], raw };
    },
    snapshotEditing() { return snapshotEditing(readDoc()); },
    /** Markdown の [start, end) を text に置き換える。戻せる 1 回の操作で、input イベントを出す */
    replaceRange(text, start, end) {
      apply(replaceKeepingPending(getState(), text, start, end, { resolve, plain: plain() }), 'edit');
    },
    /** いま戻す記録の先頭にある状態。控えた値と同じなら、次の「元に戻す」はその時点の 1 手を戻す */
    historyTop() { return history.top; },
    restoreDraft(text, editing) { setValue(text, editing); },
    /**
     * 中身を預かって欄を空にする（送る分を欄から取る）。restore() は、空のままなら文書・キャレット・戻す記録を預かる前のとおりに戻す。
     * 打ち足し・貼り足しがあれば、預かった分を 1 行空けて先頭に足す（元に戻すの 1 手で預かった分だけになり、その先は預かる前の記録）。
     * 添付の実体は呼ぶ側が先に戻す
     */
    holdDraft() {
      finishComposition();
      const held = getState(), steps = history;
      const filled = (blocks) => atomKeys(blocks).size > 0 || markdownNow() !== '';
      const some = filled(held.blocks);
      history = createHistory();
      setValue('');
      const restore = () => {
        if (!some || whenIdle(restore)) return;   // 変換中に描き直すと、変換中の字が二重になる
        const now = getState(), added = filled(now.blocks);
        history = steps;
        if (!added) {
          paint(held.blocks, { force: true });
          lastSel = held.sel;
          if (hasFocus()) setDomSel(held.sel);
          known = atomKeys(held.blocks);
          syncEmpty();
          return;
        }
        const down = (p) => ({ ...p, b: p.b + held.blocks.length + 1 });
        apply({ blocks: [...held.blocks, emptyBlock(), ...now.blocks], sel: { ...now.sel, s: down(now.sel.s), e: down(now.sel.e) } }, 'edit', { silent: true });
      };
      return { restore };
    },
    /** 打ち込み中の位置が、コードブロック・インラインコードの中か（スキル候補を出さない） */
    inCode() {
      const sel = getSel();
      if (!sel) return false;
      const div = blockDivs()[sel.s.b];
      if (div?.dataset.k === 'code') return true;
      const s = getSelection();
      const n = s?.anchorNode?.nodeType === 1 ? s.anchorNode : s?.anchorNode?.parentElement;
      return Boolean(n?.closest?.('code'));
    },
    /** 添付の位置の記憶（クリップを開く前の位置） */
    rememberCaret() { return lastSel ? structuredClone(lastSel) : null; },
    /** 座標から位置（ドロップ） */
    posFromPoint(x, y) {
      const r = document.caretRangeFromPoint?.(x, y);
      const cp = !r && document.caretPositionFromPoint ? document.caretPositionFromPoint(x, y) : null;
      const node = r?.startContainer ?? cp?.offsetNode, off = r?.startOffset ?? cp?.offset;
      if (!node || !root.contains(node)) return null;
      const p = domToPos(node, off);
      return p ? caret(p.b, p.v) : null;
    },
    /** 添付を入れる。'inserted' | 'duplicate' | 'unavailable'（平文の間・書けない間） */
    insertAttachment({ path, pid }, { at = null } = {}) {
      if (plain() || root.disabled || root.readOnly) return 'unavailable';
      if (whenIdle(() => editor.insertAttachment({ path, pid }, { at }))) return 'inserted';
      const s = getState();
      if (path && atomKeys(s.blocks).has(`p:${normalizeAttachmentPath(path)}`)) return 'duplicate';
      const sel = at && at.s.b < s.blocks.length ? at : (hasFocus() ? s.sel : lastSel && lastSel.s.b < s.blocks.length ? lastSel : endSel(s.blocks));
      const start = { blocks: s.blocks, sel: caret(sel.s.b, Math.min(sel.s.v, s.blocks[sel.s.b].kind === 'att' ? 0 : runsLength(s.blocks[sel.s.b].runs))) };
      // 録音中は、話している行を割ったり置き換えたりしない
      apply((speech ? insertAtomBeside : insertAtom)(start, newAtom({ path, pid, locale: opts.locale() })), 'attach');
      return 'inserted';
    },
    /** 送っている途中の添付が届いた。仮の ID をパスに替える（履歴には積まない） */
    resolvePending(pid, path) {
      resolvedPids.set(pid, path);
      if (whenIdle(() => editor.resolvePending(pid, path))) return true;
      const blocks = readDoc().slice();
      if (!blocks.some(b => b.pid === pid)) return false;
      fixPids(blocks);
      paint(blocks);
      if (!speech) history.touch(getSel() ?? lastSel ?? endSel(blocks));   // 録音中の記録は話した文の無い形で、キャレットの添字が合わない
      known = atomKeys(blocks);
      fire();
      return true;
    },
    /** 送っている途中の添付の進み具合・失敗を描き直す */
    updatePending(pid) {
      const div = attDiv(pid);
      if (!div) return;
      const p = opts.pending(pid);
      const same = div.dataset.state === (p?.state === 'sending' || p?.state === 'importing' ? p.state : 'failed');
      if (same && p?.state === 'sending' && div._atom) {
        div._atom.render({ div, upload: uploadView(p) });
        return;
      }
      const blocks = readDoc();
      const i = blockDivs().indexOf(div);
      if (i < 0) return;
      div.replaceWith(renderBlock(blocks[i], i, []));
      markGalleries();
    },
    /**
     * 取れなかった取り込みの札を、何も残さずに外す（失敗の札・知らせは出さない）。札は 160ms で薄れて外れる（動きを減らす設定なら即座）。
     * 戻す・やり直しの記録からも消す（札の無い貼り付けとして残る）。外れたら解決する
     */
    forgetPending(pid) {
      const pred = (b) => b.pid === pid && !b.path;
      const key = `i:${pid}`;
      return new Promise((done) => {
        const finish = () => {
          if (whenIdle(finish)) return;   // 変換中なら、終わってから
          const s = getState();
          if (atomKeys(s.blocks).has(key)) {
            const next = removeAtomsTidy(s, pred);
            clearAtomSel();
            paint(next.blocks);
            if (hasFocus()) setDomSel(next.sel); else lastSel = next.sel;
            history.rewrite((state) => removeAtomsTidy(state, pred));
            if (!speech) history.touch(next.sel);
            report();
            fire();
          } else history.rewrite((state) => removeAtomsTidy(state, pred));
          done();
        };
        const div = attDiv(pid);
        if (!div || globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) { finish(); return; }
        div.classList.add('leave');
        setTimeout(finish, 170);
      });
    },
    /** 添付を外す（キーは p:パス / i:仮の ID）。外したら true */
    removeAttachment(key) {
      const s = getState();
      if (!atomKeys(s.blocks).has(key)) return false;
      apply(removeAtoms(s, (b) => atomKey(b) === key), 'delete');
      return true;
    },
    hasAttachment(key) { return atomsNow().has(key); },
    attachmentKeys() { return new Set(atomsNow()); },
    /**
     * 文の中に札の無い添付を、末尾に札として置く（下書き・履歴から戻した添付で、文に印が無いもの。添付の一覧の面は無い）。
     * 戻す・やり直しの起点にする（置いたことは戻す対象にしない）。置いた数を返す
     */
    placeAtEnd(paths) {
      if (plain()) return 0;
      if (whenIdle(() => editor.placeAtEnd(paths))) return 0;
      let st = getState(), n = 0;
      for (const path of paths) {
        if (atomKeys(st.blocks).has(`p:${normalizeAttachmentPath(path)}`)) continue;
        st = insertAtom({ blocks: st.blocks, sel: endSel(st.blocks) }, newAtom({ path, locale: opts.locale() }));
        n++;
      }
      if (!n) return 0;
      clearAtomSel();
      paint(st.blocks);
      lastSel = st.sel;
      if (hasFocus()) setDomSel(st.sel);
      history.reset(st);
      known = atomKeys(st.blocks);
      syncEmpty();
      return n;
    },
    /** 末尾に Markdown の文字を足す（入力欄へ写す。記法は整える）。input イベントは出さない（呼び出し側が出す） */
    append(text) {
      if (whenIdle(() => editor.append(text))) return;
      const s = getState();
      apply(pasteText({ blocks: s.blocks, sel: endSel(s.blocks) }, text, { plain: plain(), resolve }), 'paste', { silent: true });
    },
    /** 整形の内部の文字列（テスト・診断用）: いまの文書の Markdown */
    markdown: markdownNow,
    undo, redo,
    /** 平文の形が変わった（シェルの形に入った・出た）。書式は読み直さず、次の入力から効く */
    modeChanged() { hideBar(); syncEmpty(); },
    /** 添付の印の言語が変わった・添付の情報が変わった。札を描き直す */
    refresh() {
      if (whenIdle(() => editor.refresh())) return;
      // 描き直すのは添付の札だけ（字の行は触らない。キャレットも変換中の字もそのまま）
      const blocks = readDoc();
      blockDivs().forEach((div, i) => { if (div.dataset.k === 'att') div.replaceWith(renderBlock(blocks[i], i, [])); });
      markGalleries();
    },
    /** 入力欄を外すとき。文書全体に付けた見張りを外す */
    destroy() {
      document.removeEventListener('selectionchange', onSelectionChange);
      bar?.destroy();
      atomWatch.disconnect();
      for (const div of [...atoms]) dropAtom(div);
    },
  };
  root.editor = editor;

  // ------------------------------------------------------------ 初期化
  sanitize();
  root.replaceChildren();
  paint([emptyBlock()]);
  history.reset(getState());
  syncEmpty();
  return editor;
}

export { markdownToDoc, docToMarkdown, ensureShape };
