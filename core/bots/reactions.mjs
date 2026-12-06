// bot の投稿に付いたリアクションの読み方（S4）。dispatch.onReacted が使う。SDK も DOM も import しない純粋な部品。
//
//   answerOf(emoji)   … 問いへの答えに当たるリアクションか: 'yes'（👍 ✅ 👌 など）・'no'（👎 ❌ 🙅 など）・null（それ以外。🎉 😂 👀 など）。
//                        肌の色・異体字の印・性別の ZWJ は外してから比べる（👍🏻 も 👍）
//   asksQuestion(text) … bot の投稿が問いかけか。コード・引用・URL を除いた本文に「?」「？」があるか、行が「〜ですか」「〜てよいか」などで終わるか、答えの絵文字を目的語にしたリアクション依頼（「👍 をください」「React with 👍」）がある
//   excerpt(text, max) … 包みに入れる投稿の書き出し（1 行に畳んで max 文字まで）

const YES = new Set(['👍', '👌', '🆗', '✅', '✔', '☑', '⭕', '🙆', '💯']);
const NO = new Set(['👎', '❌', '❎', '✖', '🙅', '🚫', '⛔']);
// 肌の色（U+1F3FB〜1F3FF）・異体字の印（U+FE0F）・性別の ZWJ（‍♀ ‍♂）
const DECOR = /[\u{1F3FB}-\u{1F3FF}️]|‍[♀♂]/gu;

/** 問いへの答えに当たるリアクションなら 'yes' / 'no'。それ以外は null */
export function answerOf(emoji) {
  const base = String(emoji ?? '').replace(DECOR, '');
  return YES.has(base) ? 'yes' : NO.has(base) ? 'no' : null;
}

// 問いかけの印にしない部分: コードのかたまり・インラインのコード・引用の行・URL
const strip = (text) => String(text ?? '')
  .replace(/```[\s\S]*?(?:```|$)/g, ' ')
  .replace(/`[^`\n]*`/g, ' ')
  .replace(/^\s*>.*$/gm, ' ')
  .replace(/\bhttps?:\/\/\S+/g, ' ');
// 「?」のない日本語の問い（行末）
const ASK_END = /(?:ですか|ますか|でしょうか|ませんか|ましょうか|てよいか|ていいか|てもよいか|てもいいか|どうか|よろしいか)[。．.!！]*\s*$/m;
const ANSWER_RE = new RegExp(`[${[...YES, ...NO].join('')}]`, 'u');
// 答えの絵文字（YES / NO）そのものがリアクション依頼の目的語になっている形だけを問いかけとみなす。
// 「✅ 確認をお願いします」のような、行頭の絵文字の後に普通の文が続くだけの完了の一覧は起こさない。
const EMOJI = ANSWER_RE.source;
// 日本語: 絵文字の直後に「を」「で」が続き、文の区切りを挟まない短い距離に依頼の言い回しがある（「👍 を付けると進めます」「👍 を押せば進めます」も）
const JA_ASK = '(?:ください|下さい|お願い|(?<![一-龥])(?:付け|つけ)(?:て|る|れば|ると)|押(?:して|せば|すと)|(?<![一-龥り])返して|教えて|知らせて|リアクション|いただけ(?:れ|る|ます|たら)|もらえ(?:れ|る|ます|たら))';   // i18n-ignore: 問いかけの言い回しを見分ける語彙（表示しない）
const MAX_ASK_GAP = 15;
const JA_REACTION_ASK = new RegExp(`${EMOJI}\\s*[をで][^\\n。．.!！?？]{0,${MAX_ASK_GAP}}?${JA_ASK}`, 'u');   // i18n-ignore: 助詞と文の区切りの判定（表示しない）
// 英語: react / respond with 絵文字、絵文字 to approve など、絵文字や thumbs が目的語の形
const EN_REACTION_ASK = new RegExp([
  `\\b(?:react|click|tap|hit|add|leave|drop|give)\\s+(?:a\\s+)?${EMOJI}`,
  `\\b(?:react|respond|reply|confirm|approve)\\s+with\\s+(?:a\\s+)?${EMOJI}`,
  `${EMOJI}(?:\\s*(?:or|/|,)?\\s*${EMOJI})*\\s+to\\s+(?:approve|confirm|proceed|merge|continue|go|ship|deploy)\\b`,
  '\\b(?:give|send|leave|drop|add)\\s+(?:me\\s+)?(?:a\\s+)?thumbs\\s+(?:up|down)\\b',
  '\\bthumbs\\s+(?:up|down)\\s+(?:if|to|on|below|this)\\b',
].join('|'), 'iu');
const asksReactionLine = (line) => {
  const base = line.replace(DECOR, '');
  return JA_REACTION_ASK.test(base) || EN_REACTION_ASK.test(base);
};

/** bot の投稿が問いかけか（保守的: 疑問符か、問いの言い回しで終わる行、または答えの絵文字を目的語にしたリアクション依頼が行にあるとき） */
export function asksQuestion(text) {
  const body = strip(text);
  return /[?？]/.test(body) || ASK_END.test(body) || body.split(/\r?\n/).some(asksReactionLine);
}

/** 投稿の書き出し（改行を空白に畳む）。長ければ max 文字で切って … */
export function excerpt(text, max = 200) {
  const chars = [...String(text ?? '').replace(/\s+/g, ' ').trim()];
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('');
}
