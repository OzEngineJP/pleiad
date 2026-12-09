// 入力欄に貼った発言へのリンクのプレビュー（札）。リンクを貼った行のすぐ下に出す。
// 決まりは送った後の引用カードと同じ（web/message-refs.mjs の paintMessageRefs）: 3 つまで・同じリンクは最初の 1 つ・
// <URL> の書き方（[名前](<URL>) も）は出さない・場所だけのリンクは出さない・コードの中は見ない。
// 札は文書の外の飾り: 行（.md-b）の間に置く contenteditable=false の要素（data-md-aside。web/md-editor.mjs は行として読まない）。
// 中身はサーバーから引く（引いた分は送った後のカードと使い回す）。引くまでは流れる棒（字では知らせない）。
// ✕ はプレビューだけを外す: 貼った字を <URL> の書き方に変える（リンクの字は残り、送った後もカードにならない）。元に戻すで戻る。
import { el, icon } from '../dom.mjs';
import { t } from '../i18n.mjs';
import { findUrls } from '../url-detect.mjs';
import { MAX_CARDS, messageRefMini, messageRefMiniLoading, parseMessageLink, resolveMessageRef } from '../message-refs.mjs';

const X_PATH = 'M6 6l12 12M18 6L6 18';
/** 引けなかったリンク（通信の失敗）を引き直すまでの間（打つたびに引き直さない） */
const RETRY_MS = 30_000;
/** 出ていく動きの長さ（web/style.css の .md-b.md-att.leave と同じ） */
const LEAVE_MS = 160;
/** 札の中を読まない所: コード・リンクの印（別に読む）・bot の宛先の塊 */
const SKIP = 'code, a, .mb';

const isAngle = (url) => url.startsWith('<') && url.endsWith('>');

/**
 * 1 行の中のリンク（文書の順）。text は地の文の URL（mute で <URL> にする）、link はリンクの印（[名前](URL)）。
 * @returns {{ href: string, nocard: boolean, mute: () => void }[]}
 */
function rowLinks(row) {
  const out = [];
  let seg = [];
  const flushSeg = () => {
    if (!seg.length) return;
    const parts = seg;
    seg = [];
    const text = parts.map((p) => p.node.nodeValue).join('');
    const at = (off, preferNext) => {
      let acc = 0;
      for (const p of parts) {
        const len = p.node.nodeValue.length;
        if (off < acc + len || (off === acc + len && !preferNext)) return [p.node, off - acc];
        acc += len;
      }
      const last = parts.at(-1).node;
      return [last, last.nodeValue.length];
    };
    for (const hit of findUrls(text)) {
      const nocard = text[hit.start - 1] === '<' && text[hit.end] === '>';
      out.push({
        href: hit.url, nocard,
        mute: () => {
          const [endNode, endOff] = at(hit.end, false);
          const [startNode, startOff] = at(hit.start, true);
          endNode.insertData(endOff, '>');
          startNode.insertData(startOff, '<');
        },
      });
    }
  };
  const walk = (node) => {
    for (const n of [...node.childNodes]) {
      if (n.nodeType === 3) { seg.push({ node: n }); continue; }
      if (n.nodeType !== 1) continue;
      if (n.tagName === 'BR') { flushSeg(); continue; }
      if (n.matches(SKIP)) {
        flushSeg();
        const url = n.tagName === 'A' ? (n.dataset.url ?? '') : '';
        if (url) out.push({ href: url, nocard: isAngle(url), mute: () => { n.dataset.url = `<${url}>`; } });
        continue;
      }
      walk(n);
    }
  };
  walk(row);
  flushSeg();
  return out;
}

/**
 * 入力欄（web/md-editor.mjs の編集欄）に、貼った発言へのリンクのプレビューを付ける。
 * @param {HTMLElement} input
 * @param {{ off?: () => boolean }} [o] off … 出さない間（平文の形 = シェルの形。送った字は Markdown として描かない）
 */
export function setupRefPreview(input, { off = () => false } = {}) {
  /** @type {Map<string, HTMLElement>} key → 札 */
  const live = new Map();
  /** @type {Map<string, number>} key → 引けなかった時刻 */
  const failed = new Map();
  let composing = false, frame = 0, first = true;

  const rows = () => [...input.querySelectorAll(':scope > .md-b')].filter((r) => r.dataset.k !== 'code' && r.dataset.k !== 'att');

  /** 札を出すリンク: [{ row, refs }]（文書の順。数え方は送った後のカードと同じ） */
  function plan() {
    const seen = new Set();
    const out = [];
    if (off()) return out;
    for (const row of rows()) {
      const refs = [];
      for (const link of rowLinks(row)) {
        if (seen.size >= MAX_CARDS) break;
        if (link.nocard) continue;
        const ref = parseMessageLink(link.href);
        if (!ref?.card || seen.has(ref.key)) continue;
        seen.add(ref.key);
        if ((failed.get(ref.key) ?? 0) > Date.now() - RETRY_MS) continue;
        refs.push(ref);
      }
      if (refs.length) out.push({ row, refs });
      if (seen.size >= MAX_CARDS) break;
    }
    return out;
  }

  function leave(card) {
    card.classList.remove('enter');
    card.classList.add('leave');
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { card.remove(); return; }
    setTimeout(() => card.remove(), LEAVE_MS);
  }

  function makeCard(ref, animate) {
    const card = el('div', `md-ref-pv${animate ? ' enter' : ''}`);
    card.dataset.mdAside = '';
    card.dataset.key = ref.key;
    card.contentEditable = 'false';
    const up = el('div', 'md-att-up');
    const x = el('button', 'btn btn-icon md-att-act');
    x.type = 'button';
    x.tabIndex = -1;
    x.dataset.act = 'unref';
    x.title = t('chat.refs.removePreview');
    x.setAttribute('aria-label', t('chat.refs.removePreview'));
    x.append(icon(X_PATH));
    const acts = el('span', 'md-att-acts');
    acts.append(x);
    const entry = resolveMessageRef(ref);
    if (entry.value) {
      card.dataset.state = 'ok';
      up.append(messageRefMini(ref, entry.value), acts);
    } else {
      card.dataset.state = 'loading';
      up.append(messageRefMiniLoading(ref), acts);
      entry.promise.then((value) => {
        if (live.get(ref.key) !== card) return;
        const mini = messageRefMini(ref, value);
        mini.classList.add('arrive');
        up.firstElementChild.replaceWith(mini);
        card.dataset.state = 'ok';
      }, () => {
        failed.set(ref.key, Date.now());
        if (live.get(ref.key) !== card) return;
        live.delete(ref.key);
        leave(card);
      });
    }
    card.append(up);
    if (animate) card.addEventListener('animationend', (e) => { if (e.target === card) card.classList.remove('enter'); });
    return card;
  }

  /** 札を、リンクのある行のすぐ下へ置く（行が分かれた・つながった・消えたら付いて動く）。何度呼んでも同じ形になる */
  function sync() {
    frame = 0;
    if (composing || !input.isConnected) return;
    const want = plan();
    const keys = new Set(want.flatMap((p) => p.refs.map((r) => r.key)));
    for (const [key, card] of live) if (!keys.has(key) || !card.isConnected) { live.delete(key); if (card.isConnected) leave(card); }
    for (const { row, refs } of want) {
      let at = row;
      for (const ref of refs) {
        let card = live.get(ref.key);
        if (!card) { card = makeCard(ref, !first); live.set(ref.key, card); }
        if (at.nextSibling !== card) at.after(card);
        at = card;
      }
    }
    first = false;
  }
  const schedule = () => { if (!frame) frame = requestAnimationFrame(sync); };

  /** ✕: そのリンク（同じ発言を指すものすべて）を <URL> の書き方にする。編集欄は DOM を読み直して履歴に積む（input） */
  function unref(key) {
    const hits = [];
    for (const row of rows()) {
      for (const link of rowLinks(row)) if (!link.nocard && parseMessageLink(link.href)?.key === key) hits.push(link);
    }
    if (!hits.length) return;
    for (const hit of hits.reverse()) hit.mute();
    input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText' }));
  }

  input.addEventListener('compositionstart', () => { composing = true; });
  input.addEventListener('compositionend', () => { composing = false; schedule(); });
  input.addEventListener('input', schedule);
  // 下書きを入れた・送って空にしたとき（input を出さずに行を描き直す）も合わせる
  new MutationObserver(schedule).observe(input, { childList: true });
  // 札を押してもキャレットを動かさない。✕ は click で外す
  input.addEventListener('mousedown', (e) => { if (e.target.closest?.('.md-ref-pv')) e.preventDefault(); });
  input.addEventListener('click', (e) => {
    const card = e.target.closest?.('.md-ref-pv');
    if (!card || card.parentNode !== input) return;
    e.preventDefault();
    if (e.target.closest('[data-act="unref"]')) unref(card.dataset.key);
  });
  schedule();
  return { sync };
}
