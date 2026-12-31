// Antigravity の使用量の上限のエラーを見分ける。agy は上限を普通の失敗（`result.status` が SUCCESS 以外・`result.error` に英語の文）で返す。
// 例（2026-10-04 の実物）: "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 4h14m6s."
// これを Claude・Codex と同じ turnResult の limited（解除の時刻つき）にそろえる（core/backends/antigravity-acp.mjs の decorateError と antigravity.mjs のターンの終わり）。
// 本文の 1 行で断って end_turn で締めることもある（2026-11-29 の実物: "\n⚠ Third-party quota reached. Please switch to Gemini models … Resets in 4h53m58s.\n"）。
//
//   antigravityLimit(text, now) → { resetsAt: number|null } | null   … 上限の文でなければ null。解除の時刻は「Resets in 4h14m6s」から（無ければ null）
//   mayBeRefusal(text) → boolean                                   … 流れている本文が、まだ上限の 1 行になりうるか（なりうる間は text.delta を保留する）
//   antigravityRefusal(text, now) → { message, resetsAt } | { message, verification: true } | null
//                                                                  … 本文が ⚠ で始まる断りの 1 行だけのとき（子の返事がその語に触れただけの文とは分ける）
//
// アカウントの確認を求める断りも同じ形で届く（2027-01-01 の実物: "\n⚠ Verification Required\n"）。時間がたっても戻らないので上限とは分ける。

// 行の全体がこの文のときだけ（前後に語のある行は返事として扱う）
const VERIFICATION_RX = /^verification required\.?$/i;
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

// 流れてくる本文が、まだ断りの 1 行（antigravityRefusal の形）になりうるか。空白だけ・⚠ で始まる改行の無い短い 1 行の間は true。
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
  const message = line.replace(/^⚠️?\s*/, '');
  if (VERIFICATION_RX.test(message)) return { message, verification: true };
  const limit = antigravityLimit(line, now);
  return limit && { message, resetsAt: limit.resetsAt };
}

// 上限の 1 行を流したあと、agy が session/prompt の応答を返さないことがある（2026-12-05 の実物。道具を呼んだ後に上限が来た回）。
// 応答は期限なしで待つので、そのままではターンが終わらず、limited にも入らない。上限の 1 行が届いて本文が完成したら、
// この猶予だけ応答を待ち、返らなければ呼び出し側が session/cancel を送って limited で締める。
// 普通は上限の 1 行の直後（数百 ms 以内）に end_turn が返るので、それを待つのに十分で、止まった回を長く占有しない長さにする
export const REFUSAL_GRACE_MS = 15_000;
const refusalGraceMs = () => {
  const ms = Number(process.env.PLEIAD_AGY_REFUSAL_GRACE_MS ?? REFUSAL_GRACE_MS);
  return Number.isFinite(ms) && ms >= 0 ? ms : REFUSAL_GRACE_MS;
};

/**
 * 上限の 1 行の後の応答待ちの見張り。check(text) は本文が増えるたびに呼ぶ: 本文が上限の 1 行（antigravityRefusal）なら猶予のタイマーを（再）始動し、
 * 違えば止める。猶予が過ぎたら onStuck(refusal) を 1 回呼ぶ。clear() は応答が返ったとき・畳むときに呼ぶ
 */
export function createRefusalWatch(onStuck, { graceMs = refusalGraceMs() } = {}) {
  let timer = null;
  const clear = () => { clearTimeout(timer); timer = null; };
  return {
    clear,
    check(text) {
      clear();
      const refusal = antigravityRefusal(text);
      if (!refusal) return null;
      timer = setTimeout(() => { timer = null; onStuck(refusal); }, graceMs);
      timer.unref?.();
      return refusal;
    },
  };
}
