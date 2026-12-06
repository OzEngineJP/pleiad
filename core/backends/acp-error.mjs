import { t } from '../i18n.mjs';
import { redactForPeer } from '../redact.mjs';

// 文言の保険。「quota exhausted」に加え、日次の実文言は quota と exhausted の間に "has been" が入る。
// 間は "has been" だけに限り、離れた語の組み合わせまでは広げない。
const USAGE_EXHAUSTED_TEXT = /\busage balance exhausted\b|\bcredit balance is too low\b|\binsufficient[ _](?:balance|funds|credits?|quota)\b|\b(?:usage limit|quota)(?: has been)? (?:reached|exceeded|exhausted)\b/i;

/** 種別の名前（acp.errors.<名前> の文言） */
const FAILURE_KINDS = new Set(['usageExhausted', 'paymentRequired', 'rateLimited']);

/** data の構造化種別から、種別の名前を引く。vendorKinds は { <data のキー>: { <値>: 'usageExhausted' | 'paymentRequired' | 'rateLimited' } } */
function vendorKindOf(data, vendorKinds) {
  if (!vendorKinds || !data || typeof data !== 'object') return null;
  for (const [key, values] of Object.entries(vendorKinds)) {
    const value = data[key];
    if (typeof value !== 'string' || !values || !Object.hasOwn(values, value)) continue;
    if (FAILURE_KINDS.has(values[value])) return values[value];
  }
  return null;
}

// 届いたエラーの文面を、会話に出す 1 行へ整える長さ（core/redact.mjs の redactForPeer の既定と同じ。形で伏せてから切る）
const DETAIL_MAX = 300;
// data から拾う追跡用の ID。キーは許可した名前だけ（区切り・大文字小文字は無視し、「vendor/」のような前置きは外して見る）。
// 値は短い英数字の ID の形だけ。data は丸ごと載せない
const TRACE_ID_KEYS = new Map([['requestid', 'request ID'], ['xrequestid', 'request ID'], ['traceid', 'trace ID']]);
const TRACE_ID_VALUE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/** 届いたエラーの文面を、伏せて 1 行・300 字までに整える。文字列でない・空なら null */
function wireDetail(message) {
  if (typeof message !== 'string') return null;
  const line = message.slice(0, 16_384).replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim();
  const out = redactForPeer(line, DETAIL_MAX);
  return out ? out : null;
}

/** data（と data.error）の許可したキーから、追跡用の ID を 1 つ拾う。秘密の形に当たる値は拾わない。無ければ null */
function wireTraceId(data) {
  for (const holder of [data, data?.error]) {
    if (!holder || typeof holder !== 'object' || Array.isArray(holder)) continue;
    for (const [key, value] of Object.entries(holder)) {
      const name = TRACE_ID_KEYS.get(key.split('/').pop().toLowerCase().replace(/[^a-z0-9]/g, ''));
      if (!name) continue;
      const id = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value;
      if (typeof id !== 'string' || !TRACE_ID_VALUE.test(id)) continue;
      // 伏せる規則に当たる値（秘密の形）は ID ではない。伏せた形でも載せない
      if (redactForPeer(id, 128) === id) return { name, id };
    }
  }
  return null;
}

/** 受け口で届いたエラーの文面を載せたエラーの印。文面を正規表現で見る側（Grok のログイン判定など）は、この印のエラーの文面を見ない（今までは固定の文だった） */
export const WIRE_DETAIL = Symbol('ACP error with provider detail');

/**
 * Classify known provider failures. 種類（上限・支払い・回数制限）に当たれば固定の文言だけ。
 * 当たらないときだけ、エラーの番号と、伏せて 300 字までに切った文面（と追跡用の ID）を付ける（文面が空・文字列でなければ fallback）。
 * data は丸ごとは載せない。
 * 文面（402・429・quota など）の判定はどのエージェントにも共通。プロバイダ固有の構造化種別（Devin の cognition.ai/errorKind など）は、
 * 呼び出し側が vendorKinds で渡す（core/backends/devin-acp.mjs の COGNITION_VENDOR_KINDS）
 */
export function acpRequestFailure(error, agent, fallback, { vendorKinds = null } = {}) {
  const data = error?.data;
  const text = [error?.message, data, data?.message, data?.details, data?.error, data?.error?.message]
    .filter(value => typeof value === 'string').map(value => value.slice(0, 16_384)).join('\n');
  const status = [error?.code, data?.status, data?.statusCode, data?.httpStatus];
  const kind = vendorKindOf(data, vendorKinds);
  let message = fallback;
  // 構造化種別を文面より先に見る（Cognition の resource_exhausted は、実文言の "quota" と "exhausted" が離れる）
  if (kind === 'usageExhausted' || USAGE_EXHAUSTED_TEXT.test(text)) {
    message = t('acp.errors.usageExhausted', { agent });
  } else if (kind === 'paymentRequired' || status.includes(402) || /\b(?:status(?: code)?\s*[:=]?\s*402|402 Payment Required)\b/i.test(text)) {
    message = t('acp.errors.paymentRequired', { agent });
  } else if (kind === 'rateLimited' || status.includes(429) || /\brate[ _-]?limit(?:ed|[ _-]exceeded)?\b|\btoo many requests\b|\bstatus(?: code)?\s*[:=]?\s*429\b/i.test(text)) {
    message = t('acp.errors.rateLimited', { agent });
  } else {
    const detail = wireDetail(error?.message);
    if (detail) {
      const trace = wireTraceId(data);
      const code = Number.isSafeInteger(error?.code) ? error.code : -32000;
      message = trace
        ? t('acp.errors.failedWithId', { agent, code, detail, idName: trace.name, id: trace.id })
        : t('acp.errors.failed', { agent, code, detail });
    }
  }
  return { message, code: Number.isSafeInteger(error?.code) ? error.code : -32000 };
}

// 解除の見込みの上限。free model の制限は数秒〜十数時間（実測 2026-10-21 に「10 hours 50 minutes」）。
// 桁あふれの値で枠を何日も外さないよう、1 日で切る。
const MAX_TURN_LIMIT_WINDOW_MS = 24 * 3600_000;
// 「0 seconds」や過ぎた時刻でも、過去の時刻にしない（過去の解除時刻は記録されず、枠が止まらない）
const MIN_TURN_LIMIT_WINDOW_MS = 1000;
// 併記の時刻（時:分）を相対の見込みより後として採る幅。分の切り上げ（10 秒後が「1 分後の時:分」）の分だけ。
// 離れすぎた時刻は日付か時計の食い違いとみなし、相対の見込みを使う
const ABSOLUTE_SLACK_MS = 2 * 60_000;
const UNIT_MS = { day: 86_400_000, hour: 3_600_000, hr: 3_600_000, minute: 60_000, min: 60_000, second: 1000, sec: 1000 };

/** 「reset in 10 hours 50 minutes」「reset in 1 minute」「reset in 8 seconds」の長さ（ms）。読めなければ null */
function relativeMs(message) {
  const head = /\breset(?:s)? in ((?:\d+\s*(?:days?|hours?|hrs?|minutes?|mins?|seconds?|secs?)\b[\s,]*(?:and\s+)?)+)/i.exec(message);
  if (!head) return null;
  let ms = 0;
  for (const [, n, unit] of head[1].matchAll(/(\d+)\s*(day|hour|hr|minute|min|second|sec)s?\b/gi)) ms += Number(n) * UNIT_MS[unit.toLowerCase()];
  return Number.isFinite(ms) ? ms : null;
}

/** 「(at 09:19 UTC)」の時刻。今より 1 分以上前なら翌日として読む（時:分だけで日付が無い）。読めなければ null */
function absoluteAt(message, now) {
  const m = /\bat (\d{1,2}):(\d{2})\s*UTC\b/i.exec(message);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  const d = new Date(now);
  let at = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), Number(m[1]), Number(m[2]));
  if (at < now - 60_000) at += 86_400_000;
  return Number.isFinite(at) ? at : null;
}

// Cognition が再試行可能と明示した上限を limited にする（Issue #111）。
// 上限は、文言の rate limit か、errorKind が resource_exhausted のとき。後者は rate limit と日次クォータ枯渇の
// 両方を含む種別で、日次の文言には "rate limit" が無い。種別の値は message に無く data にしか無いので、
// 文言へ resource_exhausted を足さず構造化フィールドを見る（別の errorKind を足すときもここを足す）。
// 解除の見込みは、相対（N seconds・N minute(s)・N hours N minutes）と併記の時刻（at HH:MM UTC）の遅い方。時刻だけでも読む。
// 見込みは下限で、次の試行では後ろへずれる（同じ枠の再発で保留を延ばすのは core/slot-limits.mjs）。
// どちらも読めない文面（日次クォータ枯渇は時刻を持たない）は、解除時刻の分からない limited（resetsAt: null）。
// 下流の slot-limits が 30 分保留とバックオフを置く。error にすると枠が止まらず、自動の振り分けが同じ枠を選び直す
export function acpTurnLimit(error, now = Date.now()) {
  if (error?.data?.['cognition.ai/retryable'] !== true) return null;
  const message = typeof error?.message === 'string' ? error.message.slice(0, 16_384) : '';
  const resourceExhausted = error?.data?.['cognition.ai/errorKind'] === 'resource_exhausted';
  if (!resourceExhausted && !/\brate[ _-]?limit(?:ed|[ _-]exceeded)?\b/i.test(message)) return null;
  if (!Number.isFinite(now) || !Number.isFinite(new Date(now + MAX_TURN_LIMIT_WINDOW_MS).getTime()) || !Number.isFinite(new Date(now).getTime())) return null;
  const rel = relativeMs(message);
  const abs = absoluteAt(message, now);
  let resetsAt = null;
  if (rel != null) {
    resetsAt = now + Math.min(rel, MAX_TURN_LIMIT_WINDOW_MS);
    if (abs != null && abs > resetsAt && abs - resetsAt <= ABSOLUTE_SLACK_MS) resetsAt = abs;
  } else if (abs != null) resetsAt = abs;
  if (resetsAt == null) return { resetsAt: null };
  resetsAt = Math.min(Math.max(resetsAt, now + MIN_TURN_LIMIT_WINDOW_MS), now + MAX_TURN_LIMIT_WINDOW_MS);
  return Number.isSafeInteger(resetsAt) ? { resetsAt } : { resetsAt: null };
}
