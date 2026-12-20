// プレビューのコメントと書き込みを、エージェントへ送る文にする（モック 03）。添付の印（timeline.mjs の ATTACHMENT_MARKS）と同じく、
// 機械が読み戻す文なので辞書ではなくここで固定し、会話の言語（エージェントの言語）で選ぶ。
// 送る: 本文 + 空行 + 「[コメント N 件]」+ コメントごとの行（書き込みがあれば「書き込み M 件」と行も足す）。履歴では parseCommentBlock で読み戻して、本文の下にカードで出す。
//
// コメント（web/ui/preview/comments.ts の PvComment）: 位置は中身の割合 x・y・w・h、行は l1・l2、PDF は page、動画は t（秒）。
// 書き込み（web/preview-ink.mjs の inkPseudo）: 同じく割合 x・y・w・h、ink は 'line' | 'rect'、PDF は page。

const WORDS = {
  ja: {
    kind: { image: '画像', svg: '画像', video: '映像', html: '表示した画面', md: '表示した文書', mermaid: '図', pdf: 'ページ', code: 'コード' }, // i18n-ignore: エージェントへ送る文（会話の言語で選ぶ。読み戻しの正規表現と対）
    other: '中身', // i18n-ignore: エージェントへ送る文
    // 場所の言葉（人が読める形）。真ん中の列・行は「上の中ほど」のように言う。古い形（上・下・左・右）も読み戻せる
    pos: { tl: '左上', tc: '上の中ほど', tr: '右上', ml: '左の中ほど', c: '中央', mr: '右の中ほど', bl: '左下', bc: '下の中ほど', br: '右下' }, // i18n-ignore: エージェントへ送る文
    oldPos: { 上: 'tc', 下: 'bc', 左: 'ml', 右: 'mr' }, // i18n-ignore: 古い送る文の読み戻し
    inkKind: { line: '線', rect: '四角' }, // i18n-ignore: エージェントへ送る文
    area: '範囲', point: '点', // i18n-ignore: エージェントへ送る文
    onlyComments: '（コメントだけを送りました）', // i18n-ignore: エージェントへ送る文
    noText: '（ひとことなし。ここを見直してほしい）', // i18n-ignore: エージェントへ送る文
    head: (n, m) => (m ? (n ? `[コメント ${n} 件・書き込み ${m} 件]` : `[書き込み ${m} 件]`) : `[コメント ${n} 件]`), // i18n-ignore: エージェントへ送る文
    item: (n, where, text) => `- コメント ${n}（${where}）: ${text}`, // i18n-ignore: エージェントへ送る文
    inkItem: (n, where) => `- 書き込み ${n}（${where}）`, // i18n-ignore: エージェントへ送る文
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
    pos: { tl: 'top-left', tc: 'top-center', tr: 'top-right', ml: 'middle-left', c: 'center', mr: 'middle-right', bl: 'bottom-left', bc: 'bottom-center', br: 'bottom-right' },
    oldPos: { top: 'tc', bottom: 'bc', left: 'ml', right: 'mr' },
    inkKind: { line: 'line', rect: 'rectangle' },
    area: 'area', point: 'point',
    onlyComments: '(Sent comments only)',
    noText: '(no note; please review this spot)',
    head: (n, m) => (m ? (n ? `[Comments: ${n} · Markup: ${m}]` : `[Markup: ${m}]`) : `[Comments: ${n}]`),
    item: (n, where, text) => `- Comment ${n} (${where}): ${text}`,
    inkItem: (n, where) => `- Markup ${n} (${where})`,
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
/** 3×3 の位置の鍵（行・列の順） */
const GRID = [['tl', 'tc', 'tr'], ['ml', 'c', 'mr'], ['bl', 'bc', 'br']];

/** 古い送る文の場所の言葉（上・top など）を、今の言葉に直す */
function normalizePlace(word, en) {
  const w = words(en ? 'en' : 'ja');
  const key = w.oldPos[word];
  return key ? w.pos[key] : word;
}

/** 中身のどのあたりか（左上・上の中ほど・中央…）。中心で決める */
export function place(c, locale) {
  const w = words(locale);
  return w.pos[GRID[third(c.y + c.h / 2)][third(c.x + c.w / 2)]];
}

export function clip(text, locale, n = CLIP_MAX) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + words(locale).clip : s;
}

const isLineComment = c => c.kind === 'lines' && c.l1;

/**
 * 札だけでは分からない短い情報（コードの行・動画の時刻・PDF のページ）。人に見せる画面では場所の言葉を出さないので、ここだけを使う。
 * 当てはまらなければ空文字
 */
export function whereDetail(c, locale) {
  const w = words(locale);
  if (isLineComment(c)) return w.linesShort(c.l1, c.l2);
  if (c.fileKind === 'video' && Number.isFinite(c.t)) return clock(c.t);
  if (c.fileKind === 'pdf' && c.page) return w.page(c.page);
  return '';
}

/** 短い位置（場所の言葉つき）: 「3–5 行」「0:12・左上」「2 ページ・中央」 */
export function whereShort(c, locale) {
  const w = words(locale);
  if (isLineComment(c)) return w.linesShort(c.l1, c.l2);
  return [whereDetail(c, locale), place(c, locale)].filter(Boolean).join(w.sep);
}

// 場所の言葉（人に見せない画面で、読み戻した短い位置から外すため）
// i18n-ignore: 送る文の場所の言葉
const PLACE_WORD_RE = new RegExp(`(?:${[...Object.values(WORDS.ja.pos), ...Object.values(WORDS.en.pos)].join('|')})$`);
/** 読み戻した短い位置から場所の言葉と割合を外し、行・時刻・ページだけを残す（履歴のカード用） */
export function detailOfWhere(where) {
  let s = String(where ?? '').trim();
  s = s.replace(/\s*[（(][^（）()]*%[^（）()]*[）)]$/, '').trim();
  s = s.replace(PLACE_WORD_RE, '').trim();
  return s.replace(/(?:・|·)\s*$/, '').trim();
}

/** 長い位置（エージェントへ送る文）: パス・行と最初の行、またはパス・時刻かページ・種類の範囲か点・場所（割合） */
export function whereLong(c, locale, attachN) {
  const w = words(locale);
  // パスの無いもの（会話の中の画像・図）は、どの発言の何番目かの言葉（ref）で指す
  const path = c.path || (c.ref ? refLabel(c.ref, locale) : c.name);
  if (isLineComment(c)) return path + w.sep + (c.path ? w.lines(c.l1, c.l2) : w.source(w.lines(c.l1, c.l2))) + (c.clip ? (locale === 'en' ? ' ' : '') + w.quote(clip(c.clip, locale)) : '');
  // 印を描き込んだ PNG を添付したときは、発言の添付の何番目かを添える（AI が文と PNG を結び付けられるように）
  const attached = attachN ? w.sep + w.attach(attachN) : '';
  const at = c.fileKind === 'video' && Number.isFinite(c.t) ? w.time(clock(c.t), c.t) + w.sep
    : c.fileKind === 'pdf' && c.page ? w.page(c.page) + w.sep : '';
  const area = c.kind === 'area';
  const parts = [`${w.x} ${pct(c.x)}`, `${w.y} ${pct(c.y)}`, ...(area ? [`${w.w} ${pct(c.w)}`, `${w.h} ${pct(c.h)}`] : [])];
  const sep = locale === 'en' ? ' ' : '';
  return path + attached + w.sep + at + w.of(w.kind[c.fileKind] ?? w.other, area ? w.area : w.point) + w.sep + place(c, locale) + sep + w.box(parts);
}

/** 書き込み（線・四角）の長い位置: パス・添付の番号・種類・場所（割合）。c は web/preview-ink.mjs の inkPseudo */
export function whereInk(c, locale, attachN) {
  const w = words(locale);
  const path = c.path || (c.ref ? refLabel(c.ref, locale) : c.name);
  const attached = attachN ? w.sep + w.attach(attachN) : '';
  const at = c.fileKind === 'pdf' && c.page ? w.page(c.page) + w.sep : '';
  const parts = [`${w.x} ${pct(c.x)}`, `${w.y} ${pct(c.y)}`, `${w.w} ${pct(c.w)}`, `${w.h} ${pct(c.h)}`];
  const sep = locale === 'en' ? ' ' : '';
  return path + attached + w.sep + at + w.inkKind[c.ink] + w.sep + place(c, locale) + sep + w.box(parts);
}

/**
 * 送る文。本文が空ならコメントだけを送ったと書く。コメントも書き込みも無ければ本文のまま。
 * attached はコメントの id（または書き込みのファイルの 'file:<鍵>'）→ 添付の画像の番号（1 から）。
 * inks は書き込み（web/preview-ink.mjs の sentInks。コメントの後ろに、一覧と同じ並びで並べる）
 */
export function commentMessage(body, comments, locale, attached = null, inks = []) {
  if (!comments?.length && !inks?.length) return body;
  const w = words(locale);
  const text = String(body ?? '').trim() ? String(body).replace(/\s+$/, '') : w.onlyComments;
  const attachOf = (item, key) => {
    if (!attached) return undefined;
    const get = k => (attached instanceof Map ? attached.get(k) : attached[k]);
    return get(key) ?? get('file:' + item.file);
  };
  const lines = [
    ...(comments ?? []).map((c, i) => {
      // 送る文は 1 コメント 1 行。改行は空白にして、読み戻しの行の区切りと混ざらないようにする
      const note = String(c.text ?? '').trim().replace(/\r\n?|\n/g, ' ');
      return w.item(i + 1, whereLong(c, locale, attachOf(c, c.id)), note ? w.quote(note) : w.noText);
    }),
    ...(inks ?? []).map((k, i) => w.inkItem(i + 1, whereInk(k, locale, attachOf(k, k.id)))),
  ];
  return [text, '', w.head(comments?.length ?? 0, inks?.length ?? 0), ...lines].join('\n');
}

// ---- 読み戻し（履歴の自分の発言） ----
// i18n-ignore: 送る文の読み戻し（WORDS.head と対）
const HEAD = /^\[(?:コメント \d+ 件・書き込み \d+ 件|コメント \d+ 件|Comments: \d+ · Markup: \d+|Comments: \d+|書き込み \d+ 件|Markup: \d+)\]$/;
// 位置は欲張らずに読む（ひとことに「）: 」や「): 」が入っていても、そこで位置を切り上げない）
const ITEM = /^- (?:コメント (\d+)（(.*?)）|Comment (\d+) \((.*?)\)): (.*)$/; // i18n-ignore: 送る文の読み戻し（WORDS.item と対）
// 書き込みの行（ひとことは無い）
const INK_ITEM = /^- (?:書き込み (\d+)（(.*?)）|Markup (\d+) \((.*?)\))$/; // i18n-ignore: 送る文の読み戻し（WORDS.inkItem と対）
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
// 書き込みの長い位置（whereInk と対）
const JA_INK_LONG = /^(.*)・(?:(\d+) ページ・)?(線|四角)・(\S+?)（[^（]*）$/; // i18n-ignore: 送る文の読み戻し
const EN_INK_LONG = /^(.*) · (?:page (\d+) · )?(line|rectangle) · (\S+) \([^(]*\)$/; // i18n-ignore: 送る文の読み戻し

/** 長い位置から、パスと短い位置を取り出す（読めなければ全体を位置にする） */
function readWhere(long, en) {
  const w = words(en ? 'en' : 'ja');
  const lines = (en ? LONG_LINES_EN : LONG_LINES).exec(long);
  if (lines) return { path: lines[1], where: w.linesShort(Number(lines[2]), lines[3] ? Number(lines[3]) : undefined) };
  const at = (en ? LONG_AT_EN : LONG_AT).map(pattern => pattern.exec(long)).find(Boolean);
  if (at) return { path: at[1], where: (at[2] ? at[2] + w.sep : at[3] ? w.page(at[3]) + w.sep : '') + normalizePlace(at[4], en) };
  return { path: '', where: long };
}

/** 書き込みの長い位置から、パス・短い位置・種類（line | rect）を取り出す */
function readInkWhere(long, en) {
  const w = words(en ? 'en' : 'ja');
  const m = (en ? EN_INK_LONG : JA_INK_LONG).exec(long);
  if (!m) return { path: '', where: long, kind: 'line' };
  const kind = m[3] === WORDS.ja.inkKind.line || m[3] === WORDS.en.inkKind.line ? 'line' : 'rect';
  return { path: m[1], where: (m[2] ? w.page(m[2]) + w.sep : '') + normalizePlace(m[4], en), kind };
}

const unquote = s => {
  const m = /^「(.*)」$/.exec(s) ?? /^"(.*)"$/.exec(s);
  return m ? m[1] : NO_TEXT.has(s) ? '' : s;
};

/**
 * 送った文からコメントと書き込みの塊を外す。塊が無ければ comments・inks は空で、text は元のまま。
 * 古い形（場所が「上」「top」だけ、書き込みの無い「[コメント N 件]」）も読める。
 * @returns {{ text: string, comments: { n: number, path: string, where: string, text: string }[],
 *   inks: { n: number, path: string, where: string, kind: 'line' | 'rect' }[] }}
 */
export function parseCommentBlock(raw) {
  const lines = String(raw ?? '').replace(/\r\n?/g, '\n').split('\n');
  // 塊は送る文の末尾に付くので、本文の中の似た行より後ろの最後の見出しを読む
  const start = lines.findLastIndex(line => HEAD.test(line));
  if (start < 0) return { text: String(raw ?? ''), comments: [], inks: [] };
  const comments = [], inks = [];
  let end = start + 1;
  for (; end < lines.length; end++) {
    const m = ITEM.exec(lines[end]);
    if (m) {
      const en = m[3] !== undefined;
      comments.push({ n: Number(m[1] ?? m[3]), ...readWhere(m[2] ?? m[4], en), text: unquote(m[5]) });
      continue;
    }
    const k = INK_ITEM.exec(lines[end]);
    if (!k) break;
    const en = k[3] !== undefined;
    inks.push({ n: Number(k[1] ?? k[3]), ...readInkWhere(k[2] ?? k[4], en) });
  }
  if (!comments.length && !inks.length) return { text: String(raw ?? ''), comments: [], inks: [] };
  const before = lines.slice(0, start);
  while (before.length && !before.at(-1).trim()) before.pop();
  if (before.length === 1 && ONLY.has(before[0].trim())) before.pop();
  return { text: [...before, ...lines.slice(end)].join('\n'), comments, inks };
}
