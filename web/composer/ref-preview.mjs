// 入力欄に貼った発言へのリンクのプレビュー（札）。リンクを貼った行のすぐ下に出す。
// 決まりは送った後の引用カードと同じ（web/md-render.mjs の refAnchor）: 3 つまで・同じリンクは最初の 1 つ・
// <URL> の書き方（[名前](<URL>) も）は出さない・場所だけのリンクは出さない・コードの中は見ない。
// 札は文書の外の飾り: 行（.md-b）の間に置く contenteditable=false の要素（data-md-aside。web/md-editor.mjs は行として読まない）。
// 札の中身は React の部品（<msg-ref-preview>。web/ui/history/MessageRefs.tsx）。ここは置く場所と ✕ の動きだけ持つ。
// 中身はサーバーから引く（引いた分は送った後のカードと使い回す）。引くまでは流れる棒（字では知らせない）。
// 引けなかった（つなぎ直しの途中など）ら、送った後のカードと同じく開けば移れる札（far）を出したまま、
// RETRY_MS の後に自分で引き直す（打ち直さなくても中身が出る）。出せる札も無いまま失敗したら札を下ろし、RETRY_MS の後に置き直す。
// ✕ はプレビューだけを外す: 貼った字を <URL> の書き方に変える（リンクの字は残り、送った後もカードにならない）。元に戻すで戻る。
import { findUrls } from '../url-detect.mjs';
import { MAX_CARDS, parseMessageLink } from '../message-refs.mjs';
import { lookupKey } from '../message-link.mjs';
import { reducedMotion } from '../motion.mjs';

function previewLink(href) {
  const ref = parseMessageLink(href);
  return ref?.card ? { href: ref.href, key: lookupKey(ref) } : null;
}

/** 引けなかったリンク（通信の失敗）を引き直すまでの間（打つたびに引き直さない。過ぎたら打たなくても引き直す） */
const RETRY_MS = 30_000;
/** 出ていく動きの長さ（web/style.css の .md-b.md-att.leave と同じ） */
const LEAVE_MS = 160;
/** 札の中を読まない所: コード・リンクの印（別に読む）・bot と人の宛先の塊 */
const SKIP = 'code, a, .mb, .mp';
const TAG = 'msg-ref-preview';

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
      if (n.matches('.md-ref-link')) {
        flushSeg();
        const url = n.dataset.url ?? '';
        if (url) out.push({ href: url, nocard: isAngle(n.dataset.mdText ?? ''), mute: () => { n.dataset.mdText = `<${url}>`; } });
        continue;
      }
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

  function* rows() {
    for (const line of input.editor.markdownRows()) {
      const kind = line.row.dataset.k;
      if (kind !== 'code' && kind !== 'att') yield line;
    }
  }

  // 行ごとに Markdown と解析結果だけを覚える。✕ の編集位置はその場で今の DOM から取る。
  const parsed = new WeakMap();
  function rowRefs(row, raw) {
    const cached = parsed.get(row);
    if (cached && cached.raw === raw) return cached.refs;
    const refs = rowLinks(row).filter(link => !link.nocard).map(link => previewLink(link.href)).filter(Boolean);
    parsed.set(row, { raw, refs });
    return refs;
  }

  /** 札を出すリンク: [{ row, refs }]（文書の順。数え方は送った後のカードと同じ） */
  function plan() {
    const seen = new Set();
    const out = [];
    if (off()) return out;
    for (const { row, raw } of rows()) {
      const refs = [];
      for (const ref of rowRefs(row, raw)) {
        if (seen.size >= MAX_CARDS) break;
        if (seen.has(ref.key)) continue;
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
    if (reducedMotion()) { card.remove(); return; }
    setTimeout(() => card.remove(), LEAVE_MS);
  }

  /** 札の要素（部品の登録がまだなら null。登録されたら置き直す） */
  function makeCard(ref, animate) {
    const Card = customElements.get(TAG);
    if (!Card) {
      customElements.whenDefined(TAG).then(schedule);
      return null;
    }
    const card = new Card();
    card.className = `md-ref-pv${animate ? ' enter' : ''}`;
    card.dataset.mdAside = '';
    card.dataset.key = ref.key;
    card.contentEditable = 'false';
    card.href = ref.href;
    card.onRemove = () => unref(ref.key);
    card.onFail = (keep) => {
      if (keep) {
        // 引くのに失敗した札（開けば移れる far）: 出したまま、間を置いて引き直す（届いたら中身に入れ替わる）
        setTimeout(() => { if (live.get(ref.key) === card && card.isConnected) card.reload(); }, RETRY_MS);
        return;
      }
      failed.set(ref.key, Date.now());
      // 間を置いて引き直す（打たずに待っていても、通信が戻れば出る）
      setTimeout(schedule, RETRY_MS + 50);
      if (live.get(ref.key) !== card) return;
      live.delete(ref.key);
      leave(card);
    };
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
        if (!card) {
          card = makeCard(ref, !first);
          if (!card) continue;
          live.set(ref.key, card);
        }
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
    for (const { row } of rows()) {
      for (const link of rowLinks(row)) if (!link.nocard && previewLink(link.href)?.key === key) hits.push(link);
    }
    if (!hits.length) return;
    for (const hit of hits.reverse()) hit.mute();
    input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText' }));
  }

  // 変換中は置き直さない（変換中の字の隣に要素を足すと、変換が切れる）。ただし compositionend を取りこぼすと二度と出なくなるので、
  // 変換ではない input・貼り付け・欄を離れたときにも「変換中」を下ろす
  const settle = () => { composing = false; schedule(); };
  input.addEventListener('compositionstart', () => { composing = true; });
  input.addEventListener('compositionend', settle);
  input.addEventListener('input', (e) => { if (e.isTrusted && !e.isComposing) composing = false; schedule(); });
  input.addEventListener('paste', settle);
  input.addEventListener('blur', settle);
  // 下書きを入れた・送って空にしたとき（input を出さずに行を描き直す）も合わせる
  new MutationObserver(schedule).observe(input, { childList: true });
  // 札を押してもキャレットを動かさない（✕ は札の部品が click で受ける）
  input.addEventListener('mousedown', (e) => { if (e.target.closest?.('.md-ref-pv')) e.preventDefault(); });
  schedule();
  return { sync };
}
