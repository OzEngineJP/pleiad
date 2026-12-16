// 会話の中のパスの無いもの（画像・図・コード・文書）の指し方。
// モーダルのプレビューのコメントは、パスの代わりに「14:05 の回答の画像 1」のように、どの発言の何番目かで指す
// （AI への文は web/comment-text.mjs の refLabel）。ここは、押された要素から発言の時刻と同じ種類の中の番号を数える。
import { hhmm } from './client-format.mjs';

/**
 * 種類ごとの、発言の中の要素の探し方: sel（探す CSS）・keep（拾った中から外すもの）・own（押された要素が属する要素）。
 * 画像はパスを持たない絵（data: の画像・会話に埋め込んだ画像）だけ。パスのある画像は、パスで指すのでここに入れない。
 * 提示のカードは PresentCard が data-chat-what を付ける
 */
const FINDERS = {
  image: { sel: 'img.md-img, .present-body > img, .tc-preview > img, .msg-att-zoom img', keep: img => !img.dataset.filePath, own: 'img' },
  mermaid: { sel: 'md-mermaid', own: 'md-mermaid' },
  // 本文のコードの塊（.code-block）と、コードの提示カード（data-chat-what="code"。💬 はこのカードの道具の中にある）を同じ列で数える。
  // 提示カードの中の .code-block はカードと二重に数えない
  code: {
    sel: '.code-block, [data-chat-what="code"]',
    keep: block => block.matches('[data-chat-what]') || (!block.closest('md-mermaid') && !block.closest('[data-chat-what="code"]')),
    own: element => element.closest('[data-chat-what="code"]') ?? element.closest('.code-block'),
  },
  doc: { sel: '[data-chat-what="doc"]', own: '[data-chat-what]' },
  html: { sel: '[data-chat-what="html"]', own: '[data-chat-what]' },
  visual: { sel: '[data-chat-what="visual"]', own: '[data-chat-what]' },
};

/**
 * root の子孫のうち selector に合う要素を、文書の順に返す（limit 件で止める）。
 * 会話の DOM を読むだけの歩きで、DOM を作り替えない。web の DOM 操作の検査（tests/unit/react-ui-lint.mjs）は
 * querySelector 系の増加を許さないので、その API は使わず TreeWalker で歩く
 */
function descendants(root, selector, limit = Infinity) {
  const found = [];
  const walker = (root.ownerDocument ?? root).createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  for (let node = walker.nextNode(); node && found.length < limit; node = walker.nextNode()) {
    if (node.matches(selector)) found.push(node);
  }
  return found;
}
const itemsOf = (root, what) => {
  const { sel, keep } = FINDERS[what];
  return descendants(root, sel).filter(keep ?? (() => true));
};

/** 提示のカードの中の画像（💬 を押されたカードの絵を、画像のモーダルで開くため） */
export function imageOf(origin) {
  const card = origin?.closest?.('.present');
  return (card ? descendants(card, '.present-body img', 1)[0] : null) ?? (origin?.tagName === 'IMG' ? origin : null);
}

/**
 * 返事の中の要素か（コメントの道具を出してよいか）。入力欄の添付・自分の発言・会話の外の画像には、
 * 「14:05 の回答の…」と指せる返事が無いので出さない。生成中でまだ時刻（data-at）の無い返事も出さない
 */
export function inReplyOf(origin) {
  if (!origin?.closest?.('#log') || origin.closest('.m.user')) return false;
  const message = origin.closest('.m');
  return !message || message.hasAttribute('data-at');
}

/** 元の要素の中の 💬（コードの塊・図・提示のカード）。無ければ null */
export const commentEntryOf = item => (item ? descendants(item, '.present-comment, .code-comment, .md-mermaid-comment', 1)[0] : null) ?? null;

/** 要素が属する発言（.m）。提示のカードのように発言の外に並ぶものは、DOM の順で直前の発言 */
export function messageOf(element) {
  const own = element.closest?.('.m[data-at]');
  if (own) return own;
  // 生成中でまだ時刻の無い返事の要素は、直前の発言にしない（別の発言にコメントが付く）
  if (element.closest?.('.m')) return null;
  const log = element.closest?.('#log');
  if (!log) return null;
  let found = null;
  for (const message of descendants(log, '.m[data-at]')) {
    if (message.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING) found = message;
    else break;
  }
  return found;
}

/**
 * コメントの id（chatRefOf が作る chat:<発言の時刻>:<種類>:<番号>）が指す要素を、会話（#log）の中から探す。
 * コメントの束から開き直すときに使う。見つからなければ null（発言が会話に出ていないとき）
 */
export function findChatItem(id, root = document) {
  const found = /^chat:(.+):([a-z]+):(\d+)$/.exec(String(id));
  if (!found || !FINDERS[found[2]]) return null;
  const message = descendants(root, '#log .m[data-at]').find(m => m.dataset.at === found[1]);
  if (!message) return null;
  const scope = message.closest('#log') ?? message;
  return itemsOf(scope, found[2]).filter(item => messageOf(item) === message)[Number(found[3]) - 1] ?? null;
}

/**
 * origin（押された要素・その中の要素）が指す、パスの無いものの指し方と、書き込み・コメントの鍵になる id。
 * ref は { time, what, n }（time は発言の時刻 HH:MM、n は同じ発言の中の同じ種類の何番目か。1 から）。
 * id は表に出ない: 時刻（ミリ秒まで）と種類と番号で、読み直しても同じになる
 */
export function chatRefOf(origin, what) {
  const own = FINDERS[what].own;
  const element = origin ? (typeof own === 'function' ? own(origin) : origin.closest?.(own)) ?? null : null;
  const message = element ? messageOf(element) : null;
  const at = message?.dataset.at ?? '';
  const time = hhmm(at) || hhmm(Date.now());
  let n = 1;
  if (element && message) {
    const scope = message.closest('#log') ?? message;
    const items = itemsOf(scope, what).filter(item => messageOf(item) === message);
    n = Math.max(1, items.indexOf(element) + 1);
  }
  return { ref: { time, what, n }, id: `chat:${at || time}:${what}:${n}` };
}
