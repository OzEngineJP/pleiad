// 指示文の書き方の規則（純粋な関数）。
// 2 か所で同じ規則を使う: 本体の指示文の検査（tests/lint-instruction-text.mjs。増やさない基準つき）と、
// 設定 › 指示 で利用者が書く文への知らせ（ブロックはしない）。
//
// 見るもの（種類ごとに数える）:
//   emphasis  強調語（IMPORTANT・MUST・CRITICAL・NEVER・ALWAYS・大文字の ONE / ALL・「必ず」「決して」「絶対」。「絶対パス」は除く）
//   scaffold  考え方の指定（think step by step・<thinking>・「理由を先に書いて」）
//   ritual    見直しの儀式（double-check・「見直してから」）。全エージェントに同じ文で届く共通の文にだけ当てる（shared: true）
//   retired   もう無い名前（旧 MCP の ply_*・旧の保存名）。呼び出し側が retired に足す名前も数える

/** 強調語。大文字の英単語は大文字小文字を区別する（must・always の普通の文は数えない） */
const EMPHASIS_WORDS = ['IMPORTANT', 'MUST', 'CRITICAL', 'NEVER', 'ALWAYS', 'ONE', 'ALL'];
const EMPHASIS = new RegExp(String.raw`(?<![\w$])(${EMPHASIS_WORDS.join('|')})(?![\w$])|(必ず|決して|絶対(?!パス))`, 'g');
const SCAFFOLD = /(think\s+step[\s-]+by[\s-]+step)|(<\/?thinking>)|(理由を先に(?:書いて|述べて|説明して))/gi;
const RITUAL = /(double[\s-]?check)|(見直してから)/gi;
/** 旧 MCP 名（mcp__ply_*・mcp_ply_*・ply_delegate など）と旧の保存名 */
const RETIRED = /\b(?:mcp__ply_[a-z]+(?:__[A-Za-z0-9_]+)?|mcp_ply_[a-z]+_[A-Za-z0-9_]+|ply_(?:computer|browser|control|shell|agents|context|delegate|task_[a-z]+|usage)\b|agent_host_token|agent-host-[a-z0-9-]+)/g;

const RETIRED_ONE = new RegExp(RETIRED.source);

export const KINDS =['emphasis', 'scaffold', 'ritual', 'retired'];

const slug = (text) => text.toLowerCase().replace(/\s+/g, ' ').replace(/[\s-]+/g, '-');

function collect(text, pattern, kind, hits) {
  for (const m of text.matchAll(pattern)) hits.push({ kind, word: kind === 'emphasis' ? m[0] : slug(m[0]), index: m.index });
}

/**
 * 1 つの文を見る。
 * shared: 全エージェントに同じ文で届く共通の文か（ritual はここにだけ当てる）
 * retired: 数える旧名の一覧（文字列。正規表現の旧名のほかに足す）
 * 返り: { hits: [{ kind, word, index }], counts: { '<kind>:<word>': 件数 }, kinds: { <kind>: 件数 } }
 */
export function lintInstruction(text, { shared = false, retired = [] } = {}) {
  const body = String(text ?? '');
  const hits = [];
  collect(body, EMPHASIS, 'emphasis', hits);
  collect(body, SCAFFOLD, 'scaffold', hits);
  if (shared) collect(body, RITUAL, 'ritual', hits);
  collect(body, RETIRED, 'retired', hits);
  for (const name of retired) {
    if (!name || RETIRED_ONE.test(name)) continue; // 正規表現で数えた名前は二重に数えない
    let from = 0;
    for (;;) {
      const at = body.indexOf(name, from);
      if (at < 0) break;
      hits.push({ kind: 'retired', word: name, index: at });
      from = at + name.length;
    }
  }
  hits.sort((a, b) => a.index - b.index);
  const counts = {}, kinds = {};
  for (const hit of hits) {
    counts[`${hit.kind}:${hit.word}`] = (counts[`${hit.kind}:${hit.word}`] ?? 0) + 1;
    kinds[hit.kind] = (kinds[hit.kind] ?? 0) + 1;
  }
  return { hits, counts, kinds };
}

/** 利用者の指示への知らせに出す語（重複なし・最大 limit 個）。知らせるものが無ければ空 */
export function noticeWords(text, limit = 5) {
  const { hits } = lintInstruction(text, { shared: false });
  return [...new Set(hits.map((hit) => hit.word))].slice(0, limit);
}

/** 自己診断。失敗の理由の配列（空なら合格） */
export function selftest() {
  const fails = [];
  const count = (text, opts) => lintInstruction(text, opts).hits.length;
  const check = (label, actual, want) => { if (JSON.stringify(actual) !== JSON.stringify(want)) fails.push(`${label}: ${JSON.stringify(actual)} / ${JSON.stringify(want)}`); };
  check('強調語', count('IMPORTANT: you MUST do it. NEVER skip. ALWAYS ask. This is CRITICAL.'), 5);
  check('大文字の ONE・ALL', count('Run ONE command for ALL files.'), 2);
  check('小文字の普通の文は数えない', count('you must do it. never skip. all of one.'), 0);
  check('名前の一部は数えない', count('ALL_CAPS MUST_NOT ONEOF'), 0);
  check('必ず・決して', count('必ず確認する。決して消さない。'), 2);
  check('絶対パスは数えない', count('絶対パスで書く。絶対に消さない。'), 1);
  check('考え方の指定', count('Think step by step. <thinking>x</thinking> 理由を先に書いて。'), 4);
  check('見直しは共通の文だけ', [count('double-check it. 見直してから出す。'), count('double-check it. 見直してから出す。', { shared: true })], [0, 2]);
  check('旧 MCP 名', count('mcp__ply_shell__run と ply_delegate と ply_agents'), 3);
  check('新しい名前は数えない', count('mcp__pleiad_shell__run と pleiad_delegate'), 0);
  check('足した旧名', count('use legacyThing and legacyThing', { retired: ['legacyThing'] }), 2);
  check('件数の鍵', lintInstruction('MUST MUST 必ず').counts, { 'emphasis:MUST': 2, 'emphasis:必ず': 1 });
  check('知らせの語は重複しない', noticeWords('MUST MUST 必ず'), ['MUST', '必ず']);
  check('空', lintInstruction('').hits.length, 0);
  return fails;
}
