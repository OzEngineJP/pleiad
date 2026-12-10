// bot のターンで、CLI に渡す system prompt の append とツールの一覧が前のターンから変わったかを見張る。
// 変わると、キャッシュの読みがツール定義の長さまで落ちて 20 万トークン前後を書き直すことがある（2026-12 の実測）。
// 後から原因の部分を特定できるよう、変わった部分の名前とハッシュだけを診断の記録（core/backend-shape-diagnostics.mjs）に 1 行残す。
// 値の中身・秘密・パスは持たない（ハッシュと部分の名前だけ）。前のターンの形はこのプロセスの中だけで覚える（再起動後の最初のターンは基準が無いので残さない）。
import crypto from 'node:crypto';

/** append を作る部分の名前（claude.mjs の append の並びと同じ。診断の記録に出る名前なので変えない） */
export const PROMPT_PART_NAMES = Object.freeze(['context', 'visualize', 'browser', 'agent', 'computer', 'control', 'shell', 'secrets', 'bot']);
/** ツールの一覧の部分の名前 */
export const TOOLS_PART = 'tools';

const LIMIT = 500;
const previous = new Map();

const hash = (text) => crypto.createHash('sha256').update(String(text)).digest('hex').slice(0, 12);

/**
 * 今のターンの形（部分の名前 → ハッシュ）。parts は { 名前: 文 }（無い部分は省く）、tools はツール名の並び（順序は無視する）
 * @returns {Record<string, string>}
 */
export function promptShape({ parts = {}, tools = [] }) {
  const shape = {};
  for (const name of PROMPT_PART_NAMES) if (typeof parts[name] === 'string' && parts[name]) shape[name] = hash(parts[name]);
  shape[TOOLS_PART] = hash([...new Set(tools.map(String))].sort().join('\n'));
  return shape;
}

/** 2 つの形で違う部分の名前（片方にだけある部分も違うとみなす） */
export function changedParts(before, after) {
  const names = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  return [...names].filter((name) => before?.[name] !== after?.[name]).sort();
}

/**
 * 会話の形を覚え、前のターンから変わっていれば診断の記録に残す。前のターンが無ければ覚えるだけ。
 * record は recordBackendShapeMismatch の引数を受ける関数。返り値は変わった部分の名前（無ければ空）
 */
export async function observePromptShape({ sessionId, shape, record }) {
  if (!sessionId) return [];
  const before = previous.get(sessionId);
  previous.delete(sessionId);
  previous.set(sessionId, shape);
  while (previous.size > LIMIT) previous.delete(previous.keys().next().value);
  if (!before) return [];
  const changed = changedParts(before, shape);
  if (!changed.length) return [];
  await record({
    kind: 'bot-prompt-shape',
    detail: {
      changed,
      now: Object.fromEntries(changed.filter((name) => name in shape).map((name) => [name, shape[name]])),
      was: Object.fromEntries(changed.filter((name) => name in before).map((name) => [name, before[name]])),
    },
  });
  return changed;
}

/** 試験用: 覚えた形を捨てる */
export function resetPromptShapes() { previous.clear(); }
