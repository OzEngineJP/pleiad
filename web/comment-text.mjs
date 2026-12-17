// プレビューのコメントを、エージェントへ送る文にする（モック 03）。添付の印（timeline.mjs の ATTACHMENT_MARKS）と同じく、
// 機械が読み戻す文なので辞書ではなくここで固定し、会話の言語（エージェントの言語）で選ぶ。
// 送る: 本文 + 空行 + 「[コメント N 件]」+ コメントごとの行。履歴では parseCommentBlock で読み戻して、本文の下にカードで出す。
//
// コメント（web/ui/preview/comments.ts の PvComment）: 位置は中身の割合 x・y・w・h、行は l1・l2、PDF は page、動画は t（秒）。

const WORDS = {
  ja: {
    kind: { image: '画像', svg: '画像', video: '映像', html: '表示した画面', md: '表示した文書', mermaid: '図', pdf: 'ページ', code: 'コード' }, // i18n-ignore: エージェントへ送る文（会話の言語で選ぶ。読み戻しの正規表現と対）
    other: '中身', // i18n-ignore: エージェントへ送る文
    col: ['左', '', '右'], row: ['上', '', '下'], center: '中央', // i18n-ignore: エージェントへ送る文
    area: '範囲', point: '点', // i18n-ignore: エージェントへ送る文
    onlyComments: '（コメントだけを送りました）', // i18n-ignore: エージェントへ送る文
    noText: '（ひとことなし。ここを見直してほしい）', // i18n-ignore: エージェントへ送る文
    head: n => `[コメント ${n} 件]`, // i18n-ignore: エージェントへ送る文
    item: (n, where, text) => `- コメント ${n}（${where}）: ${text}`, // i18n-ignore: エージェントへ送る文
    quote: s => `「${s}」`, // i18n-ignore: エージェントへ送る文
    sep: '・', // i18n-ignore: エージェントへ送る文
    lines: (l1, l2) => (l2 && l2 !== l1 ? `${l1}〜${l2} 行目` : `${l1} 行目`), // i18n-ignore: エージェントへ送る文
    linesShort: (l1, l2) => (l2 && l2 !== l1 ? `${l1}–${l2} 行` : `${l1} 行`), // i18n-ignore: 入力欄の上と履歴の短い位置（送る文と同じ言い方）
    ref: (time, what, n) => `${time} の回答の${what === 'image' ? '画像' : what === 'mermaid' || what === 'visual' ? '図' : what === 'doc' ? '文書' : what === 'code' ? 'コード' : 'HTML'} ${n}${what === 'mermaid' ? '（Mermaid）' : what === 'visual' ? '（visualize）' : ''}`, // i18n-ignore: パスの無いものを指す言葉（どの発言の何番目か）
    attach: n => `添付の画像 ${n}`, // i18n-ignore: パスの無い絵に添付した PNG を指す言葉（発言の画像の添付の何番目か）
    source: lines => `ソースの ${lines}`, // i18n-ignore: パスの無い図の行（ファイルが無いので「ソースの」と添える）
    time: (clock, t) => `${clock}（${t.toFixed(1)} 秒）`, // i18n-ignore: エージェントへ送る文
    page: p => `${p} ページ`, // i18n-ignore: エージェントへ送る文
    of: (kind, what) => `${kind}の${what}`, // i18n-ignore: エージェントへ送る文
    box: parts => `（${parts.join('・')}）`, // i18n-ignore: エージェントへ送る文
    x: 'x', y: 'y', w: '幅', h: '高さ', // i18n-ignore: エージェントへ送る文
    clip: '（略）', // i18n-ignore: エージェントへ送る文
  },
  en: {
    kind: { image: 'image', svg: 'image', video: 'video', html: 'rendered page', md: 'rendered document', mermaid: 'diagram', pdf: 'page', code: 'code' },
    other: 'content',
    col: ['left', '', 'right'], row: ['top', '', 'bottom'], center: 'center',
    area: 'area', point: 'point',
    onlyComments: '(Sent comments only)',
    noText: '(no note; please review this spot)',
    head: n => `[Comments: ${n}]`,
    item: (n, where, text) => `- Comment ${n} (${where}): ${text}`,
    quote: s => `"${s}"`,
    sep: ' · ',
    lines: (l1, l2) => (l2 && l2 !== l1 ? `lines ${l1}–${l2}` : `line ${l1}`),
    linesShort: (l1, l2) => (l2 && l2 !== l1 ? `L${l1}–${l2}` : `L${l1}`),
    ref: (time, what, n) => `${what === 'image' ? 'image' : what === 'mermaid' || what === 'visual' ? 'diagram' : what === 'doc' ? 'document' : what === 'code' ? 'code block' : 'HTML'} ${n}${what === 'mermaid' ? ' (Mermaid)' : what === 'visual' ? ' (visualize)' : ''} in the ${time} reply`,
    attach: n => `attached image ${n}`,
    source: lines => `source ${lines}`,
    time: (clock, t) => `${clock} (${t.toFixed(1)} s)`,
    page: p => `page ${p}`,
    of: (kind, what) => `${what} on the ${kind}`,
    box: parts => `(${parts.join(', ')})`,
    x: 'x', y: 'y', w: 'w', h: 'h',
    clip: '…',
  },
};

/** パスの無いもの（会話の中の画像・図）を指す言葉。ref は { time: '14:05', what, n }（comments.ts の ChatRef） */
export const refLabel = (ref, locale) => words(locale).ref(ref.time, ref.what, ref.n);

/** 読み戻した path が、refLabel の指し方（ファイルのパスではない）か。送った発言のカードでファイルリンクにしないために使う */
export const isRefLabel = path => /^\d{1,2}:\d{2} の回答の\S+ \d+(?:（[^）]*）)?(?:・添付の画像 \d+)?$/.test(path) || /^.+ \d+(?: \([^)]*\))? in the \d{1,2}:\d{2} reply(?: · attached image \d+)?$/.test(path); // i18n-ignore: 送る文の読み戻し（WORDS.ref・WORDS.attach と対）

/** 位置の言葉の境目（割合）と、行のコメントに添える最初の行の長さ */
const EDGE_LOW = 0.36;
const EDGE_HIGH = 0.64;
const CLIP_MAX = 60;

const words = locale => WORDS[locale] ?? WORDS.ja;
const pct = v => `${Math.round(v * 100)}%`;
export const clock = t => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
const third = v => (v < EDGE_LOW ? 0 : v > EDGE_HIGH ? 2 : 1);

/** 中身のどのあたりか（左上・中央…）。中心で決める */
export function place(c, locale) {
  const w = words(locale);
  const col = w.col[third(c.x + c.w / 2)], row = w.row[third(c.y + c.h / 2)];
  if (!col && !row) return w.center;
  if (locale === 'en') return [row, col].filter(Boolean).join('-');
  return col + row;
}

export function clip(text, locale, n = CLIP_MAX) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + words(locale).clip : s;
}

const isLineComment = c => c.kind === 'lines' && c.l1;

/** 短い位置（入力欄の上・一覧・履歴のカード）: 「3–5 行」「0:12・左上」「2 ページ・中央」 */
export function whereShort(c, locale) {
  const w = words(locale);
  if (isLineComment(c)) return w.linesShort(c.l1, c.l2);
  const at = c.fileKind === 'video' && Number.isFinite(c.t) ? clock(c.t) + w.sep
    : c.fileKind === 'pdf' && c.page ? w.page(c.page) + w.sep : '';
  return at + place(c, locale);
}

/** 長い位置（エージェントへ送る文）: パス・行と最初の行、またはパス・時刻かページ・種類の範囲か点・場所（割合） */
export function whereLong(c, locale, attachN) {
  const w = words(locale);
  // パスの無いもの（会話の中の画像・図）は、どの発言の何番目かの言葉（ref）で指す
  const path = c.path || (c.ref ? refLabel(c.ref, locale) : c.name);
  if (isLineComment(c)) return path + w.sep + (c.path ? w.lines(c.l1, c.l2) : w.source(w.lines(c.l1, c.l2))) + (c.clip ? (locale === 'en' ? ' ' : '') + w.quote(clip(c.clip, locale)) : '');
  // パスの無い絵に印を描き込んだ PNG を添付したときは、発言の添付の何番目かを添える（AI が文と PNG を結び付けられるように）
  const attached = !c.path && attachN ? w.sep + w.attach(attachN) : '';
  const at = c.fileKind === 'video' && Number.isFinite(c.t) ? w.time(clock(c.t), c.t) + w.sep
    : c.fileKind === 'pdf' && c.page ? w.page(c.page) + w.sep : '';
  const area = c.kind === 'area';
  const parts = [`${w.x} ${pct(c.x)}`, `${w.y} ${pct(c.y)}`, ...(area ? [`${w.w} ${pct(c.w)}`, `${w.h} ${pct(c.h)}`] : [])];
  const sep = locale === 'en' ? ' ' : '';
  return path + attached + w.sep + at + w.of(w.kind[c.fileKind] ?? w.other, area ? w.area : w.point) + w.sep + place(c, locale) + sep + w.box(parts);
}

/**
 * 送る文。本文が空ならコメントだけを送ったと書く。コメントが無ければ本文のまま。
 * attached はコメントの id → 添付の画像の番号（1 から）。パスの無い絵に PNG を添付したコメントだけに入る
 */
export function commentMessage(body, comments, locale, attached = null) {
  if (!comments?.length) return body;
  const w = words(locale);
  const text = String(body ?? '').trim() ? String(body).replace(/\s+$/, '') : w.onlyComments;
  return [text, '', w.head(comments.length), ...comments.map((c, i) => {
    // 送る文は 1 コメント 1 行。改行は空白にして、読み戻しの行の区切りと混ざらないようにする
    const note = String(c.text ?? '').trim().replace(/\r\n?|\n/g, ' ');
    const attachN = attached ? (attached instanceof Map ? attached.get(c.id) : attached[c.id]) : undefined;
    return w.item(i + 1, whereLong(c, locale, attachN), note ? w.quote(note) : w.noText);
  })].join('\n');
}

// ---- 読み戻し（履歴の自分の発言） ----
const HEAD = /^\[(?:コメント (\d+) 件|Comments: (\d+))\]$/; // i18n-ignore: 送る文の読み戻し（WORDS.head と対）
// 位置は欲張らずに読む（ひとことに「）: 」や「): 」が入っていても、そこで位置を切り上げない）
const ITEM = /^- (?:コメント (\d+)（(.*?)）|Comment (\d+) \((.*?)\)): (.*)$/; // i18n-ignore: 送る文の読み戻し（WORDS.item と対）
const ONLY = new Set([WORDS.ja.onlyComments, WORDS.en.onlyComments]);
const NO_TEXT = new Set([WORDS.ja.noText, WORDS.en.noText]);
const KIND_WORDS = [...new Set([...Object.values(WORDS.ja.kind), WORDS.ja.other])].join('|');
const KIND_WORDS_EN = [...new Set([...Object.values(WORDS.en.kind), WORDS.en.other])].join('|');
const LONG_LINES = /^(.*)・(?:ソースの )?(\d+)(?:〜(\d+))? 行目(?:「.*」)?$/; // i18n-ignore: 送る文の読み戻し（WORDS.lines と対）
const LONG_LINES_EN = /^(.*) · (?:source )?lines? (\d+)(?:–(\d+))?(?: ".*")?$/;
// パスに・が入ることもあるので、時刻・ページの付いた形を先に試し、無い形はその後（任意の組にするとパスが時刻まで食べる）
const longAt = (at, kinds, point) => new RegExp(`^(.*)${at}${point(kinds)}$`);
// i18n-ignore: 送る文の読み戻し（whereLong と対）
const JA_POINT = kinds => `(?:${kinds})の(?:範囲|点)・(\\S+?)（[^（]*）`;
const EN_POINT = kinds => `(?:area|point) on the (?:${kinds}) · (\\S+) \\([^(]*\\)`;
// i18n-ignore: 送る文の読み戻し（whereLong と対）
const LONG_AT = [longAt('・(?:(\\d+:\\d\\d)（[\\d.]+ 秒）|(\\d+) ページ)・', KIND_WORDS, JA_POINT), longAt('・()()', KIND_WORDS, JA_POINT)];
const LONG_AT_EN = [longAt(' · (?:(\\d+:\\d\\d) \\([\\d.]+ s\\)|page (\\d+)) · ', KIND_WORDS_EN, EN_POINT), longAt(' · ()()', KIND_WORDS_EN, EN_POINT)];

/** 長い位置から、パスと短い位置を取り出す（読めなければ全体を位置にする） */
function readWhere(long, en) {
  const w = words(en ? 'en' : 'ja');
  const lines = (en ? LONG_LINES_EN : LONG_LINES).exec(long);
  if (lines) return { path: lines[1], where: w.linesShort(Number(lines[2]), lines[3] ? Number(lines[3]) : undefined) };
  const at = (en ? LONG_AT_EN : LONG_AT).map(pattern => pattern.exec(long)).find(Boolean);
  if (at) return { path: at[1], where: (at[2] ? at[2] + w.sep : at[3] ? w.page(at[3]) + w.sep : '') + at[4] };
  return { path: '', where: long };
}

const unquote = s => {
  const m = /^「(.*)」$/.exec(s) ?? /^"(.*)"$/.exec(s);
  return m ? m[1] : NO_TEXT.has(s) ? '' : s;
};

/**
 * 送った文からコメントの塊を外す。塊が無ければ comments は空で、text は元のまま。
 * @returns {{ text: string, comments: { n: number, path: string, where: string, text: string }[] }}
 */
export function parseCommentBlock(raw) {
  const lines = String(raw ?? '').replace(/\r\n?/g, '\n').split('\n');
  // 塊は送る文の末尾に付くので、本文の中の似た行より後ろの最後の見出しを読む
  const start = lines.findLastIndex(line => HEAD.test(line));
  if (start < 0) return { text: String(raw ?? ''), comments: [] };
  const comments = [];
  let end = start + 1;
  for (; end < lines.length; end++) {
    const m = ITEM.exec(lines[end]);
    if (!m) break;
    const en = m[3] !== undefined;
    comments.push({ n: Number(m[1] ?? m[3]), ...readWhere(m[2] ?? m[4], en), text: unquote(m[5]) });
  }
  if (!comments.length) return { text: String(raw ?? ''), comments: [] };
  const before = lines.slice(0, start);
  while (before.length && !before.at(-1).trim()) before.pop();
  if (before.length === 1 && ONLY.has(before[0].trim())) before.pop();
  return { text: [...before, ...lines.slice(end)].join('\n'), comments };
}
