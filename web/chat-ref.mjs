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
  code: { sel: '.code-block', keep: block => !block.closest('md-mermaid'), own: '.code-block' },
  doc: { sel: '[data-chat-what="doc"]', own: '[data-chat-what]' },
  html: { sel: '[data-chat-what="html"]', own: '[data-chat-what]' },
  visual: { sel: '[data-chat-what="visual"]', own: '[data-chat-what]' },
};
const itemsOf = (root, what) => {
  const { sel, keep } = FINDERS[what];
  return [...root.querySelectorAll(sel)].filter(keep ?? (() => true));
};

/** 提示のカードの中の画像（💬 を押されたカードの絵を、画像のモーダルで開くため） */
export const imageOf = origin => origin?.closest?.('.present')?.querySelector('.present-body img') ?? null;

/** 元の要素の中の 💬（コードの塊・図・提示のカード）。無ければ null */
export const commentEntryOf = item => item?.querySelector?.('.present-comment, .code-comment, .md-mermaid-comment') ?? null;

/** 要素が属する発言（.m）。提示のカードのように発言の外に並ぶものは、DOM の順で直前の発言 */
export function messageOf(element) {
  const own = element.closest?.('.m[data-at]');
  if (own) return own;
  const log = element.closest?.('#log');
  if (!log) return null;
  let found = null;
  for (const message of log.querySelectorAll('.m[data-at]')) {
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
  const message = [...root.querySelectorAll('#log .m[data-at]')].find(m => m.dataset.at === found[1]);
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
  const element = origin ? origin.closest?.(FINDERS[what].own) ?? null : null;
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
