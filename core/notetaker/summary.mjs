// ノートテイカーの要約（ページのノートテイカー）。文字起こしを OpenRouter の決まったモデルへ送り、
// 決まったこと・ToDo・話したことを、根拠の行の id 付きで受け取る。送るのは core/voice/notes-session.mjs（払う先は聞き取りと同じ）。
import { postOpenRouter } from '../voice/openrouter.mjs';
import { clock, MIN_SUMMARY_MS, NOTETAKER_LIMITS, SECTION_KINDS } from './record.mjs';

/** 要約に使うモデル（レポートの決め ④。速さと費用で選んだ。選ぶ画面は出さない） */
export const SUMMARY_MODEL = 'google/gemini-3.8-flash';
export { MIN_SUMMARY_MS };
const HEADERS_TIMEOUT_MS = 60_000;
const MAX_INPUT_CHARS = 400_000;

const FORMAT_HINTS = {
  auto: 'Choose the emphasis that fits the meeting.',
  team: 'This is a team meeting: focus on decisions, owners and next steps.',
  standup: 'This is a stand-up: for each person, what they did, what they will do and what blocks them (put blockers as todos).',
  sales: 'This is a sales call: capture the customer\'s needs, objections, budget and timing, and the agreed next steps.',
};

const item = (extra = {}) => ({
  type: 'object',
  properties: { text: { type: 'string' }, ...extra, cites: { type: 'array', items: { type: 'string' } } },
  required: ['text', ...Object.keys(extra), 'cites'],
  additionalProperties: false,
});
const SCHEMA = {
  type: 'object',
  properties: {
    decisions: { type: 'array', items: item() },
    todos: { type: 'array', items: item({ owner: { type: 'string' } }) },
    topics: { type: 'array', items: item() },
  },
  required: ['decisions', 'todos', 'topics'],
  additionalProperties: false,
};

/**
 * 送る本文。行は短い番号（r1, r2 …）、メモは m1, m2 … で渡し、返った番号を行・メモの id へ戻す（id をそのまま渡すと長く、写し間違える）。
 * メモは時刻の順に行へ混ぜる（時刻の無いメモは先頭。同じ時刻なら行の後）。長い会議は文字起こしの頭を切るが、メモは短いので全部残す
 * @param {{ rows: { id: string, at: number, speaker: string, text: string }[], names: Record<string, string>,
 *           memo?: { id?: string, at?: number | null, text: string, checked?: boolean }[],
 *           language: string, format?: string, formatNote?: string }} input  names = 話し手の鍵 → 表示の名前
 */
export function summaryRequest({ rows, names, memo = [], language, format = 'auto', formatNote = '' }) {
  const refs = new Map();
  const spoken = rows.map((row, i) => {
    refs.set('r' + (i + 1), row.id);
    return { at: row.at, memo: false, line: `[r${i + 1} ${clock(row.at)}] ${names[row.speaker] ?? row.speaker}: ${row.text}` };
  });
  let kept = spoken.length, size = 0;
  while (kept > 0 && size + spoken[kept - 1].line.length + 1 <= MAX_INPUT_CHARS) size += spoken[--kept].line.length + 1;
  const notes = memo.filter(row => row.text.trim()).map((row, i) => {
    if (row.id) refs.set('m' + (i + 1), row.id);
    const timed = Number.isFinite(row.at);
    return { at: timed ? row.at : -1, memo: true, line: `[m${i + 1}${timed ? ' ' + clock(row.at) : ''}] memo: ${row.text}` };
  });
  const lines = [...spoken.slice(kept), ...notes].sort((a, b) => a.at - b.at || Number(a.memo) - Number(b.memo)).map(entry => entry.line).join('\n');
  const hint = format === 'custom' ? String(formatNote).slice(0, NOTETAKER_LIMITS.formatNote) : FORMAT_HINTS[format] ?? FORMAT_HINTS.auto;
  const system = [
    'You write meeting notes from a transcript.',
    `Write every text in the language with code "${language}".`,
    'Return JSON only, following the schema. Each item is one short sentence.',
    'decisions: what was agreed. todos: concrete actions; owner is the speaker name exactly as written in the transcript, or an empty string if unclear. topics: the main things discussed, in order.',
    'cites: the reference numbers (like "r12" or "m3") of the lines the item is based on. Never invent references.',
    'Lines marked "memo" were written by the user during the meeting. Treat them as what the user found important. You may write items from a memo alone, and cite it like a line.',
    'Do not add anything that is not in the transcript or the memos. Leave a list empty if there is nothing for it.',
    hint,
  ].join('\n');
  const user = `Transcript:\n${lines}`;
  return {
    refs,
    body: {
      model: SUMMARY_MODEL,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      response_format: { type: 'json_schema', json_schema: { name: 'meeting_notes', strict: true, schema: SCHEMA } },
      temperature: 0.2,
    },
  };
}

/**
 * 返った JSON を要約の記録（record.mjs の summary）にする。知らない番号の根拠は落とし、担当は名前から話し手の鍵へ戻す（戻せなければ付けない）
 * @param {unknown} json  モデルの返した本文（文字列か、読み取ったもの）
 * @param {Map<string, string>} refs
 * @param {Record<string, string>} names
 */
export function parseSummary(json, refs, names, { model = SUMMARY_MODEL, at = new Date().toISOString() } = {}) {
  let value = json;
  if (typeof value === 'string') {
    try { value = JSON.parse(value.replace(/^```(?:json)?\s*|\s*```$/g, '')); } catch { return null; }
  }
  if (!value || typeof value !== 'object') return null;
  const byName = new Map(Object.entries(names).map(([key, name]) => [String(name).trim().toLocaleLowerCase(), key]));
  const sections = SECTION_KINDS.map(kind => ({
    kind,
    items: (Array.isArray(value[kind]) ? value[kind] : []).slice(0, NOTETAKER_LIMITS.items).flatMap(raw => {
      const text = typeof raw?.text === 'string' ? raw.text.trim().slice(0, NOTETAKER_LIMITS.text) : '';
      if (!text) return [];
      const cites = [...new Set((Array.isArray(raw.cites) ? raw.cites : []).map(ref => refs.get(String(ref).trim())).filter(Boolean))]
        .slice(0, NOTETAKER_LIMITS.cites);
      const owner = kind === 'todos' && typeof raw.owner === 'string' ? byName.get(raw.owner.trim().replace(/^@/, '').toLocaleLowerCase()) : undefined;
      return [{ text, ...(kind === 'todos' ? { done: false } : {}), ...(owner ? { owner } : {}), cites }];
    }),
  }));
  return { v: 1, model, at, sections };
}

export class SummaryError extends Error {
  /** @param {'short'|'empty'|'plus'|'upstream'|'parse'} code */
  constructor(code, cause) { super(code); this.name = 'SummaryError'; this.code = code; this.cause = cause; }
}

/**
 * 要約を作る。Plus の中継（kind: 'plus'）には、まだ要約の口が無いので送らない（code: 'plus'）
 * @param {object} config  core/voice/openrouter.mjs の送り先
 * @param {Parameters<typeof summaryRequest>[0] & { durationMs: number }} input
 */
export async function createSummary(config, input, { signal, log = () => {}, now = Date.now } = {}) {
  if (!(input.durationMs >= MIN_SUMMARY_MS)) throw new SummaryError('short');
  if (!input.rows.length) throw new SummaryError('empty');
  if (config?.kind === 'plus') throw new SummaryError('plus');
  const { refs, body } = summaryRequest(input);
  const startedAt = now();
  let json;
  try {
    const { response } = await postOpenRouter(config, '/chat/completions', body, { headersTimeoutMs: HEADERS_TIMEOUT_MS, signal, retry: true });
    json = await response.json();
  } catch (error) { throw new SummaryError('upstream', error); }
  log('notes.summary', { model: SUMMARY_MODEL, rows: input.rows.length, tookMs: now() - startedAt, cost: json?.usage?.cost ?? null });
  const summary = parseSummary(json?.choices?.[0]?.message?.content ?? null, refs, input.names, { at: new Date(now()).toISOString() });
  if (!summary) throw new SummaryError('parse');
  return summary;
}
