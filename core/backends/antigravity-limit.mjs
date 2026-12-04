// Antigravity の使用量の上限のエラーを見分ける。agy は上限を普通の失敗（`result.status` が SUCCESS 以外・`result.error` に英語の文）で返す。
// 例（2026-10-04 の実物）: "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 4h14m6s."
// これを Claude・Codex と同じ turnResult の limited（解除の時刻つき）にそろえる（core/backends/antigravity-acp.mjs の decorateError と antigravity.mjs のターンの終わり）。
// 本文の 1 行で断って end_turn で締めることもある（2026-11-29 の実物: "\n⚠ Third-party quota reached. Please switch to Gemini models … Resets in 4h53m58s.\n"）。
//
//   antigravityLimit(text, now) → { resetsAt: number|null } | null   … 上限の文でなければ null。解除の時刻は「Resets in 4h14m6s」から（無ければ null）
//   mayBeRefusal(text) → boolean                                   … 流れている本文が、まだ上限の 1 行になりうるか（なりうる間は text.delta を保留する）
//   antigravityRefusal(text, now) → { message, resetsAt } | null    … 本文が ⚠ で始まる上限の文 1 行だけのとき（子の返事が上限に触れただけの文とは分ける）

const LIMIT_RX = /\bquota (?:reached|exceeded|exhausted)\b|\bresource[_ ]exhausted\b|\brate limit(?:ed| reached| exceeded)?\b|\busage limit\b/i;
const RESETS_RX = /\bresets? in\s+((?:\d+\s*[dhms]\s*)+)/i;
const UNIT_MS = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000 };

export function antigravityLimit(text, now = Date.now()) {
  const s = String(text ?? '');
  if (!LIMIT_RX.test(s)) return null;
  const span = s.match(RESETS_RX)?.[1];
  if (!span) return { resetsAt: null };
  let ms = 0;
  for (const [, n, unit] of span.matchAll(/(\d+)\s*([dhms])/gi)) ms += Number(n) * UNIT_MS[unit.toLowerCase()];
  return { resetsAt: ms > 0 ? now + ms : null };
}

// 流れてくる本文が、まだ上限の 1 行（antigravityRefusal の形）になりうるか。空白だけ・⚠ で始まる改行の無い短い 1 行の間は true。
// true の間は text.delta を流さずに保留し、false になった（⚠ 以外で始まる・改行が入る・長すぎる）か、ターンの終わりで上限でなければ、保留分を流す。
export const REFUSAL_MAX_CHARS = 600;
export function mayBeRefusal(text) {
  const s = String(text ?? '').trim();
  if (s === '') return true;
  return s.startsWith('⚠') && !s.includes('\n') && s.length <= REFUSAL_MAX_CHARS;
}

export function antigravityRefusal(text, now = Date.now()) {
  const line = String(text ?? '').trim();
  if (!line.startsWith('⚠') || line.includes('\n') || line.length > REFUSAL_MAX_CHARS) return null;
  const limit = antigravityLimit(line, now);
  return limit && { message: line.replace(/^⚠️?\s*/, ''), resetsAt: limit.resetsAt };
}
