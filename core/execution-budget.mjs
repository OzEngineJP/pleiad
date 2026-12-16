// 実行の予算（Issue #583）。走らせるたびに 1 つ、ターンの始めの 1 行で本人（エージェント）に伝える。
//
//   中身 … 開始時刻 / 本当の期限（無ければ「期限なし」）/ 速さ（早く終える・資源を使ってよい）/ 本人を縛る上限（圧縮の位置・承認待ち）。
//   上限の値は core/execution-limits.mjs の台帳から読む。台帳で shown: true のものは、ここで文に出す（tests/unit/execution-budget.mjs が確かめる）。
//   偽のカウントダウンは出さない: 期限は本当にあるときだけ。無いなら「期限なし」と書く。
//   ターンごとに変わる値なので、system prompt には入れない。ターンの始めのユーザー側の文（notes）に入れる（bot の会話は、末尾の時刻の行と 1 つにする）。
//   道具の結果の末尾には、経過の 1 行（elapsedLine）を添える。
import { LEDGER, APPROVAL_TIMEOUT_DEFAULT_MIN, INTERNAL_TIMEOUT_MS, COMPACTION_MIN_TOKENS, BOT_COMPACT_MARGIN, DELEGATED_HEADROOM } from './execution-limits.mjs';
import { agentT } from './i18n.mjs';
import { formatNow } from './memory/tail.mjs';

/** 走らせ方の種類。普通の会話・委譲の子・ルーティン・bot・内部呼び出し */
export const BUDGET_KINDS = Object.freeze(['conversation', 'child', 'routine', 'bot', 'internal']);
/** 速さ。fast = 早く終える、free = 資源を使ってよい（既定。誰かが指定したときだけ fast） */
export const PACES = Object.freeze(['fast', 'free']);

export const formatTokens = (n) => `${Math.round(n / 1000)}k`;

/** 期間（ms）を、会話の言語の「1 時間 20 分」「5 分」「40 秒」にする。分に切り上げず、1 分未満は秒 */
export function formatSpan(ms, locale) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  if (h > 0) return agentT(locale, 'budget.span.hm', { h, m });
  if (m > 0) return agentT(locale, 'budget.span.m', { m });
  return agentT(locale, 'budget.span.s', { s: total });
}

/**
 * 台帳の shown: true の項目を、どの種類の予算にどう出すか。
 *   kinds … その項目を文に出す種類。format … 値を文に書く形（試験が、台帳の値の書き方が文にあることを確かめる）
 * 台帳に shown: true を足したら、ここにも足す（足さないと試験が落ちる）。
 */
export const SHOWN_LIMITS = Object.freeze({
  APPROVAL_TIMEOUT_DEFAULT_MIN: { kinds: ['routine'], format: (v) => String(v) },
  INTERNAL_TIMEOUT_MS: { kinds: ['internal'], format: (v, locale) => formatSpan(v, locale) },
  COMPACTION_MIN_TOKENS: { kinds: ['bot', 'routine'], format: formatTokens },
  BOT_COMPACT_MARGIN: { kinds: ['bot', 'routine'], format: formatTokens },
  DELEGATED_HEADROOM: { kinds: ['child'], format: formatTokens },
});

/**
 * 予算の 1 つ分（素のデータ）。値の無いものは台帳の既定で埋める。
 *   kind, startedAtMs
 *   deadlineAtMs … 本当の期限（ms）。無ければ null
 *   pace … 'fast' | 'free'（既定 free）
 *   compactAt … 圧縮の位置（トークン）。分かっているときだけ
 *   approvalMin … ルーティンの承認待ち（分）。無ければ台帳の既定
 */
export function executionBudget({ kind, startedAtMs, deadlineAtMs = null, pace = 'free', compactAt = null, approvalMin = null } = {}) {
  if (!BUDGET_KINDS.includes(kind)) throw new Error(`Invalid budget kind: ${kind}`);
  if (!Number.isFinite(startedAtMs)) throw new Error('Invalid budget start');
  return {
    kind, startedAtMs,
    deadlineAtMs: Number.isFinite(deadlineAtMs) ? deadlineAtMs : null,
    pace: pace === 'fast' ? 'fast' : 'free',
    compactAt: Number.isFinite(compactAt) && compactAt > 0 ? compactAt : null,
    approvalMin: Number.isInteger(approvalMin) && approvalMin > 0 ? approvalMin : null,
  };
}

/** 内部呼び出しの予算。期限は呼び出しの上限（timeoutMs。無ければ台帳の INTERNAL_TIMEOUT_MS）で、本当に止まる時刻 */
export function internalBudget({ startedAtMs, timeoutMs = null } = {}) {
  return executionBudget({ kind: 'internal', startedAtMs, deadlineAtMs: startedAtMs + (timeoutMs ?? INTERNAL_TIMEOUT_MS) });
}

/** 予算の本文（見出しなしの「 / 」区切り）。本人を縛る上限は、台帳の値を SHOWN_LIMITS の項目ごとに書く */
export function budgetParts(budget, locale) {
  const parts = [agentT(locale, 'budget.start', { time: formatNow(budget.startedAtMs, locale) })];
  parts.push(budget.deadlineAtMs == null
    ? agentT(locale, 'budget.noDeadline')
    : agentT(locale, 'budget.deadline', { time: formatNow(budget.deadlineAtMs, locale), span: formatSpan(budget.deadlineAtMs - budget.startedAtMs, locale) }));
  parts.push(budget.pace === 'fast' ? agentT(locale, 'budget.paceFast') : agentT(locale, 'budget.paceFree'));
  const compact = compactionPart(budget, locale);
  if (compact) parts.push(compact);
  if (budget.kind === 'routine') {
    parts.push(agentT(locale, 'budget.approval', { minutes: budget.approvalMin ?? APPROVAL_TIMEOUT_DEFAULT_MIN }));
  }
  return parts;
}

/** 圧縮の位置の文。bot・ルーティンは「組み立て直しの位置 + 安全網」、委譲の子は「固定の部分 + 空き」。普通の会話は CLI の既定のままなので出さない */
function compactionPart({ kind, compactAt }, locale) {
  if (kind === 'bot' || kind === 'routine') {
    const at = compactAt ?? COMPACTION_MIN_TOKENS + BOT_COMPACT_MARGIN;
    return agentT(locale, 'budget.compactBot', { at: formatTokens(at), min: formatTokens(COMPACTION_MIN_TOKENS), margin: formatTokens(BOT_COMPACT_MARGIN) });
  }
  if (kind === 'child') {
    return compactAt
      ? agentT(locale, 'budget.compactChild', { at: formatTokens(compactAt), headroom: formatTokens(DELEGATED_HEADROOM) })
      : agentT(locale, 'budget.compactChildUnknown', { headroom: formatTokens(DELEGATED_HEADROOM) });
  }
  return null;
}

/** ターンの始めの 1 行 */
export function budgetLine(budget, locale) {
  return agentT(locale, 'budget.line', { parts: budgetParts(budget, locale).join(' / ') });
}

/**
 * 道具の結果の末尾に添える経過の 1 行。期限が本当にあるときだけ「期限まで」を付ける（無いときは経過だけで、残りは書かない）。
 * 期限を過ぎていれば「期限を過ぎています」。
 */
export function elapsedLine(budget, locale, at = Date.now()) {
  if (!budget) return null;
  const elapsed = formatSpan(at - budget.startedAtMs, locale);
  if (budget.deadlineAtMs == null) return agentT(locale, 'budget.elapsed', { elapsed });
  return at >= budget.deadlineAtMs
    ? agentT(locale, 'budget.elapsedOver', { elapsed })
    : agentT(locale, 'budget.elapsedLeft', { elapsed, left: formatSpan(budget.deadlineAtMs - at, locale) });
}

/** MCP の結果（{ content: [...] }）の末尾に、経過の 1 行を別の text として足す。line が無ければそのまま */
export function withElapsed(result, line) {
  if (!line || !Array.isArray(result?.content)) return result;
  return { ...result, content: [...result.content, { type: 'text', text: line }] };
}

/** 台帳の shown: true の名前（試験が SHOWN_LIMITS と突き合わせる） */
export const shownLedgerNames = () => Object.keys(LEDGER).filter((name) => LEDGER[name].shown);
