import { assignHits, listRows, countMatches, scopeTallies, toolTarget } from './conversation-nav.mjs';

export const panes = new WeakMap();
// 狭い画面では折り返しが増えるため、最初の見積もりを小さくする。
export function screenCount(height) {
  const estimate = globalThis.innerWidth < 600 ? 220 : 150;
  return Math.max(1, Math.min(64, Math.ceil((height || 1) / estimate)));
}

function output(value) {
  if (Array.isArray(value)) return value.map(output).join(' ');
  return typeof value === 'string' ? value : value?.text ?? (value?.content ? output(value.content) : '');
}

export function tocPage(messages, { scope = 'user', query = '', newestFirst, cursor, count, hit }) {
  const entries = [];
  let turn = -1;
  for (const [index, m] of messages.entries()) {
    const add = (kind, text, call) => {
      const hits = query ? countMatches(text, query) : 0;
      if (query && !hits) return;
      const start = hits ? Math.max(0, text.toLowerCase().indexOf(query.toLowerCase()) - 14) : 0;
      entries.push({ kind, uuid: m.uuid, index, at: m.at, turn, hits,
        text: text.slice(start, start + 200), ...(call ? { toolId: call.id, label: call.name } : {}) });
    };
    if (m.role === 'user') { turn++; add('user', m.text ?? ''); }
    if (m.role !== 'assistant') continue;
    for (const c of m.toolCalls ?? []) add('tool', query ? output(c.result) : toolTarget(JSON.stringify(c.input)), c);
    if (m.text) add('answer', m.text);
  }
  const total = assignHits(entries, scope);
  const rows = listRows(entries, { scope, searching: Boolean(query), newestFirst });
  if (Number.isInteger(hit)) return { match: rows.find(e => e.hitStart <= hit && hit < e.hitStart + e.hits) };
  const from = Number.isSafeInteger(cursor) && cursor > 0 ? cursor : 0;
  const page = rows.slice(from, from + Math.min(64, Number.isInteger(count) && count > 0 ? count : 1));
  const next = from + page.length;
  return { rows: page, total, tallies: scopeTallies(entries, Boolean(query)), cursor: next < rows.length ? next : null };
}

export function locate(messages, anchor) {
  const found = anchor.uuid ? messages.findIndex(m => m.uuid === anchor.uuid) : -1;
  if (found >= 0) return found;
  const at = Date.parse(anchor.at);
  if (Number.isFinite(at)) {
    let nearest = -1, distance = Infinity;
    messages.forEach((m, i) => {
      const delta = Math.abs(Date.parse(m.at) - at);
      if (delta < distance) { nearest = i; distance = delta; }
    });
    if (nearest >= 0) return nearest;
  }
  return Number.isInteger(anchor.index) && anchor.index < messages.length ? anchor.index : -1;
}
