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
  image: { sel: 'img.md-img, .present-media > img, .tc-preview > img, .msg-att-zoom img', keep: img => !img.dataset.filePath, own: 'img' },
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
 * 会話の DOM を読む口はここだけ（root の子孫のうち selector に合う要素を文書の順に）。
 * #log の本文は文字列の HTML で描かれ React が持っていないので、「どの発言の何番目か」を数えるには DOM を読むしかない
 */
const select = (root, selector) => [...root.querySelectorAll(selector)];
const itemsOf = (root, what) => {
  const { sel, keep } = FINDERS[what];
  return select(root, sel).filter(keep ?? (() => true));
};

/**
 * 返事の中の要素か（コメントの道具を出してよいか）。入力欄の添付・自分の発言・会話の外の画像には、
 * 「14:05 の回答の…」と指せる返事が無いので出さない。生成中でまだ時刻（data-at）の無い返事も出さない
 */
export function inReplyOf(origin) {
  if (!origin?.closest?.('#log') || origin.closest('.m.user')) return false;
  const message = origin.closest('.m');
  return !message || message.hasAttribute('data-at');
}

/**
 * 元の要素（提示のカード・コードの塊・図）の 💬 を押したのと同じ頼みを出す口。それを出している部品が、載っている間だけ持つ。
 * コメントの束から開き直すとき、DOM から 💬 を探して押さずに、ここから呼ぶ
 */
const commentEntries = new WeakMap();
export function setCommentEntry(item, open) {
  commentEntries.set(item, open);
  return () => { if (commentEntries.get(item) === open) commentEntries.delete(item); };
}
export const commentEntryOf = item => (item ? commentEntries.get(item) : null) ?? null;

/** 要素が属する発言（.m）。提示のカードのように発言の外に並ぶものは、DOM の順で直前の発言 */
export function messageOf(element) {
  const own = element.closest?.('.m[data-at]');
  if (own) return own;
  // 生成中でまだ時刻の無い返事の要素は、直前の発言にしない（別の発言にコメントが付く）
  if (element.closest?.('.m')) return null;
  const log = element.closest?.('#log');
  if (!log) return null;
  let found = null;
  for (const message of select(log, '.m[data-at]')) {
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
  const message = select(root, '#log .m[data-at]').find(m => m.dataset.at === found[1]);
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
