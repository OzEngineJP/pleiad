// 「コンテキスト」（自動圧縮の線）の行へ渡す形を作る。会話・bot・委譲の候補で同じ形にそろえる（core/compaction-settings.mjs と同じ定数）。
//
// 行の目盛りと範囲は composer-controls.mjs の contextRow が決める。ここは「何を既定とするか・線を受け取れるか・モデルの長さ」だけを決める。
//   kind: 'conversation'（既定はモデルの長さ）・'bot'（既定は 500k）・'delegation'（既定は「自動」。点を打たない）
import { t } from "./i18n.mjs";

export const CONTEXT_MIN = 70_000;
export const CONTEXT_TICKS = [100_000, 200_000, 400_000];
/** モデルの長さが分からないときの上限（実行時に丸める） */
export const CONTEXT_UNKNOWN_CAP = 400_000;
/** bot の線の既定。core の BOT_CONTEXT_LIMIT_DEFAULT（組み立て直し 45 万 + 安全網 5 万）と同じ（tests/unit/context-limit.mjs が突き合わせる） */
export const BOT_CONTEXT_DEFAULT = 500_000;

/** モデルの一覧の長さ。Claude は contextTokens（1M など）、Grok は contextWindowTokens（_meta.totalContextTokens）で返す。既定の行（''）は、解決先のモデルの値を使う */
export const listedTokens = (entry) => entry?.contextTokens ?? entry?.contextWindowTokens;
export function modelContextTokens(models, model) {
  const entry = models?.[model ?? ""];
  const n = listedTokens(entry) ?? listedTokens(models?.[entry?.resolvesTo]);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * @param {{ kind?: 'conversation'|'bot'|'delegation', key?: string, agent?: { id?: string, label?: string, capabilities?: object }|null,
 *   models?: object, model?: string, measured?: number|null, known?: number|null, value?: number|null, loading?: boolean }} o
 *   key: どの会話・どの候補の行か（丸めた一言を別の行に出さないための印）
 *   measured: 前のターンで測った窓（一覧に長さが無いモデル。Codex は最初のターンの後に分かる）
 *   known: 分かっているモデルの長さ（互換の接続先の options.contextTokens）。一覧・測った窓より先に使う
 * @returns {{ kind: string, managed: string|null, loading: boolean, modelTokens: number|null, value: number|null, defaultValue: number|null }}
 */
export function contextTarget({ kind = "conversation", key = "", agent = null, models, model, measured = null, known = null, value = null, loading = false }) {
  const caps = agent?.capabilities;
  // 能力の印があって、線を受け取れないエージェント（Antigravity・OpenCode・Devin・Pleiad Agent）は、選べない行にする
  const managed = caps && !caps.autoCompactWindow ? agent?.label ?? agent?.id ?? "" : null;
  const listed = (Number.isInteger(known) && known > 0 ? known : null) ?? modelContextTokens(models, model);
  const modelTokens = listed ?? (Number.isInteger(measured) && measured > 0 ? measured : null);
  const defaultValue = kind === "bot" ? BOT_CONTEXT_DEFAULT : kind === "conversation" ? modelTokens : null;
  return { kind, key, managed, loading, modelTokens, value: Number.isInteger(value) && value > 0 ? value : null, defaultValue };
}

/**
 * 候補ごとの線（contexts[レベル][候補] = トークン数）に、1 つの候補の値を入れた新しい形。value が null・undefined なら外す。
 * 空になった行（レベル）は残さない（サーバーも同じに丸める）
 */
export function withContext(contexts, tier, candidate, value) {
  const next = { ...contexts };
  const row = { ...next[tier] };
  if (value == null) delete row[candidate]; else row[candidate] = value;
  if (Object.keys(row).length) next[tier] = row; else delete next[tier];
  return next;
}

/**
 * メーターの分母 = 自動圧縮が始まる線（サーバーの effectiveContextLimit と同じ決め方）。
 * 選んだ線 → 無ければ bot は 500k・ほかはモデルの長さ。モデルの長さ（windowTokens）が分かれば、それを超えない。
 */
export function meterLine({ limit = null, windowTokens = null, bot = false } = {}) {
  const win = Number.isFinite(windowTokens) && windowTokens > 0 ? windowTokens : null;
  const chosen = Number.isInteger(limit) && limit > 0 ? limit : null;
  const line = chosen ?? (bot ? BOT_CONTEXT_DEFAULT : win);
  if (line == null) return win;
  return win ? Math.min(line, win) : line;
}

/** 行の範囲。モデルの長さが分からなければ 400k まで（既定の字を出し、実行時に丸める） */
export function contextRange(c) {
  const max = Math.max(CONTEXT_MIN + 1000, c.modelTokens ?? CONTEXT_UNKNOWN_CAP);
  return { min: CONTEXT_MIN, max, ticks: CONTEXT_TICKS };
}

/** 一言の文面（行・メーターで使う）: 選んだ線がモデルの長さより長いとき、実際に動く長さ */
export const runningNote = (c, format) => (c.value && c.modelTokens && c.value > c.modelTokens
  ? t("composer.context.running", { value: format(c.modelTokens) }) : "");
