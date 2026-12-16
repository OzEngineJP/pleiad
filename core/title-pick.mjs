// 題を作るモデルの返事から、題の 1 行を取り出す。純粋な関数。
// 題の内部呼出し（core/server.mjs の suggestWritableTitleOf）は、構造化出力（Claude）なら TITLE_SCHEMA の JSON、
// それ以外は文で返る。文には、頼む文をなぞった前置きの行（「作業ログのタイトル:」「次の 1 行を返します」）が先に付き、
// 本当の題が 2 行目以降に来ることがある。「題の行」を選ぶ規則はここに 1 つだけ置く。

/** 題の返りの形（Claude の構造化出力に渡す） */
export const TITLE_SCHEMA = Object.freeze({
  type: 'object',
  properties: { title: { type: 'string' } },
  required: ['title'],
  additionalProperties: false,
});

const TITLE_MAX = 60;
const NAMES_TITLE = /タイトル|題|作業ログ|ログ|title/i;
// 文の終わり（です・ます・ですが…）。題は名詞句なので、これで終わる行は説明の文
const SENTENCE_END = /(です|ます|ません|ました|でした|ください|ですが|ので|ば|ている|ていて)[。.!！]?$/;
// 末尾がコロン・読点の行は、続きがある前置き（題は名詞句で、これでは終わらない）
const COLON_END = /[:：、,]$/;
// 「作業ログのタイトル: 本文」「タイトル：本文」の見出し。見出しの前は短い語だけ（コロンをまたがない）
const HEADING = /^[^:：]{0,40}?(?:タイトル|題|title)[^:：]{0,20}[:：]\s*(\S.*)$/i;
const EN_LEAD = /^(?:here(?:'s|’s| is)|sure|okay|ok|certainly)\b/i;
// 末尾の注釈: （※…）・(…タイトル) など
const NOTE = /\s*[(（](?:※[^)）]*|[^)）]*(?:タイトル|題|title|文字以内)[^)）]*)[)）]\s*$/i;

const plain = (line) => line.trim()
  .replace(/^(?:#{1,6}|[-*+>・]|\d{1,3}[.)])\s+/, '')
  .replace(/^\*\*(.+)\*\*$/, '$1')
  .trim();

/**
 * 行の種類。hard=末尾がコロン等で、題にならない行。soft=頼む文をなぞった文の形の前置き（後ろに候補の行があるときだけ飛ばす。
 * 「問題を直します」のように、題の語を含むだけの本物の題と見分けがつかないため）。それ以外は ok
 */
function kindOf(line) {
  if (COLON_END.test(line)) return 'hard';
  if (EN_LEAD.test(line) && /title/i.test(line)) return 'soft';
  if (NAMES_TITLE.test(line) && SENTENCE_END.test(line)) return 'soft';
  return 'ok';
}

/**
 * 返事の文から題を選ぶ（TITLE_MAX 字まで）。見出し（「タイトル: …」）は外し、前置きの行・末尾の注釈は使わず、
 * 残った最初の行を題にする。文の形の前置きは、後ろに候補の行があるときだけ飛ばし、最後の候補ならそのまま題にする。
 * 前後の鉤括弧・引用符も落とす。選べなければ ''
 */
export function pickTitleLine(text) {
  const items = [];
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = plain(raw);
    if (!line) continue;
    const heading = HEADING.exec(line);
    items.push(heading ? { line: heading[1].trim(), kind: 'ok' } : { line, kind: kindOf(line) });
  }
  for (let i = 0; i < items.length; i++) {
    const { line: body, kind } = items[i];
    if (kind === 'hard') continue;
    if (kind === 'soft' && items.slice(i + 1).some((x) => x.kind !== 'hard')) continue;
    const line = body.replace(NOTE, '').trim()
      .replace(/^["'「『“]+|["'」』”。]+$/g, '').trim();
    if (!line) continue;
    return [...line].slice(0, TITLE_MAX).join('');
  }
  return '';
}

/**
 * 内部呼出しの返りの文字列から題を読む。JSON（TITLE_SCHEMA）で届けば title を、そうでなければ文として pickTitleLine。
 * JSON の title も同じ整形を通す（モデルが title に前置きや注釈を入れても防ぐ）
 */
export function parseTitleReply(text) {
  const s = String(text ?? '').trim();
  if (s.startsWith('{')) {
    try {
      const obj = JSON.parse(s);
      if (obj && typeof obj === 'object' && typeof obj.title === 'string') return pickTitleLine(obj.title);
    } catch { /* JSON でなければ文として読む */ }
  }
  return pickTitleLine(s);
}
