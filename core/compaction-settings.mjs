import { idleCompactionDefaults } from './backends/agents.mjs';

/** 会話を離れた後の自動の圧縮の行を持つエージェント（エージェントの記述の idleCompaction） */
export const IDLE_COMPACTION_AGENTS = Object.freeze(Object.keys(idleCompactionDefaults()));

/** 自動の圧縮を始める文脈の大きさ（トークン）。設定では変えない固定の値 */
export const COMPACTION_MIN_TOKENS = 150_000;
/** 委譲の子の自動圧縮の空き（トークン）。設定では変えない固定の値 */
export const DELEGATED_HEADROOM = 100_000;

// 変えられるのは「自動の圧縮を使うか」（全体とエージェントごと）だけ。数（15 万・10 万・待ち分）は定数で、
// エージェントごとの待ち分はエージェントの記述（core/backends/agents.mjs の idleCompaction。Claude Code 50 分・ほか 25 分）
export const DEFAULT_COMPACTION_SETTINGS = Object.freeze({
  enabled: true,
  minTokens: COMPACTION_MIN_TOKENS,
  delegatedHeadroom: DELEGATED_HEADROOM,
  ...idleCompactionDefaults(),
});

// Claude Code の自動圧縮の閾値は min(floor(有効窓 × pct/100), 有効窓 − 13000)、有効窓 = 窓 − min(最大出力, 20000)。
// 環境変数 CLAUDE_CODE_AUTO_COMPACT_WINDOW（10 万〜100 万）を窓に使うと、閾値は W − 33000 になる（実測。docs/design.md「自動圧縮」）
export const AUTO_COMPACT_WINDOW_ENV = 'CLAUDE_CODE_AUTO_COMPACT_WINDOW';
export const AUTO_COMPACT_WINDOW_MARGIN = 33_000;
export const AUTO_COMPACT_WINDOW_MIN = 100_000;
export const AUTO_COMPACT_WINDOW_MAX = 1_000_000;
/** 委譲の子の閾値の下限。窓の下限 10 万 − 余白 3.3 万 = 6.7 万を切り上げた値（これ未満だと窓が 10 万に丸まり、閾値が 6.7 万より下がらない） */
export const DELEGATED_TOKENS_MIN = 70_000;
/** 固定の部分（最初のリクエストの文脈）をまだ 1 度も測っていないときの見積もり（実測 2026-10-08: 7.1 万〜7.2 万） */
export const DEFAULT_CONTEXT_BASE = 70_000;

// 読むのは enabled（全体とエージェントごと）だけ。minTokens・delegatedHeadroom・delayMinutes・前の版の delegatedTokens が
// prefs に残っていても（壊れた値でも）読まずに捨て、固定の値で動く。捨てるだけで消さない（保存は compactionForSave が残して書く）
export function normalizeCompactionSettings(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid auto compaction settings');
  const defaults = DEFAULT_COMPACTION_SETTINGS;
  const result = { enabled: input.enabled ?? defaults.enabled, minTokens: COMPACTION_MIN_TOKENS, delegatedHeadroom: DELEGATED_HEADROOM };
  if (typeof result.enabled !== 'boolean') throw new Error('Invalid auto compaction settings');
  for (const id of IDLE_COMPACTION_AGENTS) {
    const row = input[id] && typeof input[id] === 'object' ? input[id] : {};
    result[id] = { enabled: row.enabled ?? defaults[id].enabled, delayMinutes: defaults[id].delayMinutes };
    if (typeof result[id].enabled !== 'boolean') throw new Error('Invalid auto compaction settings');
  }
  return result;
}

/** 前の版が書いた隠れた数（minTokens・delegatedHeadroom・delegatedTokens・待ち分）が、保存してある値にあるか */
export function hasHiddenCompaction(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  if (['minTokens', 'delegatedHeadroom', 'delegatedTokens'].some(key => Object.hasOwn(raw, key))) return true;
  return IDLE_COMPACTION_AGENTS.some(id => raw[id] && typeof raw[id] === 'object' && Object.hasOwn(raw[id], 'delayMinutes'));
}

/**
 * 保存する形。今保存してある値（raw）の上に、変えられる項目（enabled）だけを重ねる。
 * 前の版が書いた minTokens・delegatedHeadroom・delayMinutes は消さず、そのまま残す（前の版へ戻しても、その値で動く）
 */
export function compactionForSave(raw, settings) {
  const base = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = { ...base, enabled: settings.enabled };
  for (const id of IDLE_COMPACTION_AGENTS) {
    out[id] = { ...(base[id] && typeof base[id] === 'object' && !Array.isArray(base[id]) ? base[id] : { delayMinutes: settings[id].delayMinutes }), enabled: settings[id].enabled };
  }
  if (!Object.hasOwn(base, 'minTokens')) out.minTokens = settings.minTokens;
  if (!Object.hasOwn(base, 'delegatedHeadroom')) out.delegatedHeadroom = settings.delegatedHeadroom;
  return out;
}

/**
 * 閾値 threshold の委譲の子の Claude の CLI に渡す CLAUDE_CODE_AUTO_COMPACT_WINDOW の値（文字列）。付けないときは null。
 * 閾値が無い（0 以下）、または利用者が process.env に同名を置いている（そちらを優先）なら付けない。
 * 閾値は 70000 以上に上げ、窓は 10 万〜100 万に丸める
 */
export function delegatedCompactWindow(threshold, env = process.env) {
  if (!Number.isInteger(threshold) || threshold <= 0) return null;
  if (env?.[AUTO_COMPACT_WINDOW_ENV] != null && String(env[AUTO_COMPACT_WINDOW_ENV]).trim() !== '') return null;
  const tokens = Math.max(threshold, DELEGATED_TOKENS_MIN);
  return String(Math.min(Math.max(tokens + AUTO_COMPACT_WINDOW_MARGIN, AUTO_COMPACT_WINDOW_MIN), AUTO_COMPACT_WINDOW_MAX));
}

/** runArgs.autoCompactWindow（Claude の窓 W）から、閾値を直接受ける CLI（Codex の model_auto_compact_token_limit）に渡すトークン数を戻す */
export function delegatedCompactThreshold(window) {
  const n = Number(window);
  return Number.isInteger(n) && n >= AUTO_COMPACT_WINDOW_MIN && n <= AUTO_COMPACT_WINDOW_MAX
    ? n - AUTO_COMPACT_WINDOW_MARGIN
    : null;
}

/** bot の安全網の余白。ターン頭の組み立て直し（minTokens）を超えたまま 1 ターンの途中で伸びたときだけ、minTokens + これで CLI が圧縮する（既定で 15 万 + 5 万 = 20 万） */
export const BOT_COMPACT_MARGIN = 50_000;

/**
 * bot の Claude のこのターンの自動圧縮の窓（CLAUDE_CODE_AUTO_COMPACT_WINDOW の値）。付けないときは null。
 * 閾値は固定の部分に依らず minTokens + BOT_COMPACT_MARGIN。自動圧縮が全体でオフ（enabled: false）なら付けない。
 * 組み立て直しの設定に依らず効く（OFF の人の bot も、ターンの途中で育ちすぎたら圧縮する）
 */
export function botCompactPlan(settings, env = process.env) {
  if (!settings?.enabled || !Number.isInteger(settings.minTokens)) return null;
  const threshold = Math.max(settings.minTokens + BOT_COMPACT_MARGIN, DELEGATED_TOKENS_MIN);
  const window = delegatedCompactWindow(threshold, env);
  return window ? { threshold: Number(window) - AUTO_COMPACT_WINDOW_MARGIN, window } : null;
}

/** 固定の部分として使ってよい値（最初のリクエストの文脈のトークン数） */
export const validContextBase = (tokens) => Number.isInteger(tokens) && tokens > 0 && tokens < AUTO_COMPACT_WINDOW_MAX;

/**
 * 委譲の子のこのターンの自動圧縮。閾値 = 固定の部分 + 空き（delegatedHeadroom）。
 * base は { tokens, source }。source は own（その子自身の値）・same（同じ作業場所・同じモデルの直近）・recent（直近）・default（測った値が無い）。
 * 空きが 0（オフ）か、利用者の環境変数があれば null。threshold は CLI が実際に使う値（窓 − 33000。下限・上限で丸めた後）
 */
export function delegatedCompactPlan(settings, base, env = process.env) {
  const headroom = settings?.delegatedHeadroom;
  if (!Number.isInteger(headroom) || headroom <= 0) return null;
  const known = validContextBase(base?.tokens);
  const tokens = known ? base.tokens : DEFAULT_CONTEXT_BASE;
  const window = delegatedCompactWindow(tokens + headroom, env);
  if (!window) return null;
  return { threshold: Number(window) - AUTO_COMPACT_WINDOW_MARGIN, base: tokens, source: known ? base.source ?? 'recent' : 'default', headroom, window };
}
