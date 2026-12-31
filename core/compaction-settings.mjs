import { idleCompactionDefaults } from './backends/agents.mjs';
import { endpointContextTokens } from './endpoint-context.mjs';
import {
  COMPACTION_MIN_TOKENS, BOT_REBUILD_TOKENS, DELEGATED_HEADROOM, AUTO_COMPACT_WINDOW_MARGIN, AUTO_COMPACT_WINDOW_MIN, AUTO_COMPACT_WINDOW_MAX,
  DELEGATED_TOKENS_MIN, DEFAULT_CONTEXT_BASE, BOT_COMPACT_MARGIN, CONTEXT_LIMIT_UNKNOWN_CAP, CONTEXT_LIMIT_MAX, COMPACT_IDLE_INTERVAL_MS,
} from './execution-limits.mjs';

// 圧縮の位置を決める数（離れた後の圧縮の 15 万・bot の組み立て直しの 45 万・委譲の 10 万・窓の余白と範囲・70k の下限・既定の固定の部分・bot の余白・未知のモデルの上限・保存の上限・空回りの間隔）は
// core/execution-limits.mjs の台帳。ここからも読めるように出し直す
export {
  COMPACTION_MIN_TOKENS, BOT_REBUILD_TOKENS, DELEGATED_HEADROOM, AUTO_COMPACT_WINDOW_MARGIN, AUTO_COMPACT_WINDOW_MIN, AUTO_COMPACT_WINDOW_MAX,
  DELEGATED_TOKENS_MIN, DEFAULT_CONTEXT_BASE, BOT_COMPACT_MARGIN, CONTEXT_LIMIT_UNKNOWN_CAP, CONTEXT_LIMIT_MAX, COMPACT_IDLE_INTERVAL_MS,
};

/** 会話を離れた後の自動の圧縮の行を持つエージェント（エージェントの記述の idleCompaction） */
export const IDLE_COMPACTION_AGENTS = Object.freeze(Object.keys(idleCompactionDefaults()));

// 変えられるのは「自動の圧縮を使うか」（全体とエージェントごと）だけ。数（離れた後の 15 万・委譲の 10 万・待ち分）は定数で、
// minTokens は離れた後の圧縮の線（普通の会話）。bot の組み立て直しの位置は BOT_REBUILD_TOKENS で、この設定を読まない
// エージェントごとの待ち分はエージェントの記述（core/backends/agents.mjs の idleCompaction。Claude Code 50 分・ほか 25 分）
export const DEFAULT_COMPACTION_SETTINGS = Object.freeze({
  enabled: true,
  minTokens: COMPACTION_MIN_TOKENS,
  delegatedHeadroom: DELEGATED_HEADROOM,
  ...idleCompactionDefaults(),
});

// Claude Code の自動圧縮の閾値は min(floor(有効窓 × pct/100), 有効窓 − 13000)、有効窓 = 窓 − min(最大出力, 20000)。
// 環境変数 CLAUDE_CODE_AUTO_COMPACT_WINDOW（10 万〜100 万）を窓に使うと、閾値は W − 33000 になる（実測）
export const AUTO_COMPACT_WINDOW_ENV = 'CLAUDE_CODE_AUTO_COMPACT_WINDOW';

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
 * 閾値 threshold の委譲の子の Claude の CLI に渡す CLAUDE_CODE_AUTO_COMPACT_WINDOW の値（トークン数の整数）。付けないときは null。
 * Claude の環境変数に入れるときに文字列にする。
 * 閾値が無い（0 以下）、または利用者が process.env に同名を置いている（そちらを優先）なら付けない。
 * 閾値は 70000 以上に上げ、窓は 10 万〜100 万に丸める
 */
export function delegatedCompactWindow(threshold, env = process.env) {
  if (!Number.isInteger(threshold) || threshold <= 0) return null;
  if (env?.[AUTO_COMPACT_WINDOW_ENV] != null && String(env[AUTO_COMPACT_WINDOW_ENV]).trim() !== '') return null;
  const tokens = Math.max(threshold, DELEGATED_TOKENS_MIN);
  return Math.min(Math.max(tokens + AUTO_COMPACT_WINDOW_MARGIN, AUTO_COMPACT_WINDOW_MIN), AUTO_COMPACT_WINDOW_MAX);
}

/** トークン数の閾値を受け取るエージェントか（能力の印 autoCompactWindow の token / percent）。 */
export const usesTokenThreshold = backend => ['token', 'percent'].includes(backend?.capabilities?.autoCompactWindow);

function compactPlan(threshold, env, backend) {
  if (usesTokenThreshold(backend)) return { threshold: Math.max(threshold, DELEGATED_TOKENS_MIN) };
  const window = delegatedCompactWindow(threshold, env);
  return window ? { threshold: window - AUTO_COMPACT_WINDOW_MARGIN, window } : null;
}

// ---- 会話・候補ごとに選べる自動圧縮の線（コンテキスト） -------------------------------------
// 選ぶのは 1 トークン刻みの整数 1 つ（選んでいなければ持たない = 今までの値）。範囲は 70k 〜 モデルの長さ。

/** 選べる線の下限（トークン）。CLI の窓の下限 10 万 − 余白 3.3 万を切り上げた DELEGATED_TOKENS_MIN と同じ */
export const CONTEXT_LIMIT_MIN = DELEGATED_TOKENS_MIN;
/** bot の線の既定（トークン）。組み立て直しの線（45 万）+ BOT_COMPACT_MARGIN と同じ */
export const BOT_CONTEXT_LIMIT_DEFAULT = BOT_REBUILD_TOKENS + BOT_COMPACT_MARGIN;

/** 保存・受け取りしてよい線か（1 トークン刻みの整数） */
export const validContextLimit = (tokens) => Number.isInteger(tokens) && tokens >= CONTEXT_LIMIT_MIN && tokens <= CONTEXT_LIMIT_MAX;

/** モデルの長さとして使える値（トークン数の正の整数）か */
const knownModelTokens = (tokens) => Number.isInteger(tokens) && tokens > 0;

/**
 * 選んだ線（line）の、いま走らせるときの値。選んでいない・壊れている → null（今までの値のまま）。
 * モデルの長さ以上（その長さまで圧縮しない）は、その長さに丸める。長さが分からないときは 40 万に丸める
 */
export function effectiveContextLimit(line, modelTokens = null) {
  if (!validContextLimit(line)) return null;
  return Math.min(line, knownModelTokens(modelTokens) ? modelTokens : CONTEXT_LIMIT_UNKNOWN_CAP);
}

/**
 * 空回りで広げた線（固定の部分 + 空き × 2）。続けて空回りするたびに空きを 2 倍にし、cap（モデルの長さと保存の上限の小さいほう）で丸める。
 * 倍にした値をそのまま effectiveContextLimit に渡すと、保存の上限を超えたとき null になり、線が消えてしまうので、ここで先に丸める。
 * line が cap 未満・base が固定の部分・headroom が最小の空き（今の線が空きより狭いときの下限）
 */
export function widenedContextLimit({ line, base, headroom, cap }) {
  return Math.min(base + Math.max(line - base, headroom || 0) * 2, cap);
}

/**
 * 選んだ線を、Claude の CLI に渡す CLAUDE_CODE_AUTO_COMPACT_WINDOW の値（トークン数の整数）にする。付けないときは null。
 * 線 + 33000 を窓にする（CLI の閾値は窓 − 33000）。選んでいない・利用者が process.env に同名を置いている・
 * 線がモデルの長さ以上（CLI の既定のままで足りる）なら付けない。窓は CLI の範囲（10 万〜100 万）に丸める
 */
export function contextLimitWindow(line, modelTokens = null, env = process.env) {
  const limit = effectiveContextLimit(line, modelTokens);
  if (limit == null) return null;
  if (knownModelTokens(modelTokens) && limit >= modelTokens) return null;
  return delegatedCompactWindow(limit, env);
}

// Claude の一覧は passive で手元の値だけを返す。トークン数の閾値を受け取るエージェントの一覧はここで取得しない。
export async function turnCompactLimit(backend, line, { meta, model, endpointRow, readListed }, env = process.env) {
  const form = backend?.capabilities?.autoCompactWindow;
  if (form === 'percent') return line;
  const endpoint = meta?.compatEndpoint ? await endpointRow(meta.compatEndpoint).catch(() => null) : null;
  const measured = meta?.contextWindow?.windowTokens;
  if (form === 'token') {
    const length = endpoint ? endpointContextTokens(endpoint, model || meta.model) : null;
    const tokens = length ?? (knownModelTokens(measured) ? measured : CONTEXT_LIMIT_UNKNOWN_CAP);
    return line < tokens ? line : null;
  }
  // 窓を受け取るエージェントへは、一覧の長さを CLI に渡していない（CLAUDE_CODE_MAX_CONTEXT_TOKENS は人の宣言だけ）。
  // 一覧の長さで「線は窓以上」と見て窓を付けないと、CLI の既定の窓のまま走るので、ここは宣言だけを見る
  const declared = endpoint?.options?.contextTokens;
  const tokens = knownModelTokens(declared) ? declared : await readListed();
  return contextLimitWindow(line, knownModelTokens(tokens) ? tokens : measured, env);
}

/**
 * bot の線。選んでいなければ既定の 50 万（BOT_CONTEXT_LIMIT_DEFAULT）。選んだ線と同じく、モデルの長さ（modelTokens）で丸める
 * （effectiveContextLimit。長さが分からなければ 40 万まで）。CLI へ渡す窓も同じ線から決まる（turnCompactLimit / contextLimitWindow）
 */
export const botContextLimit = (line, modelTokens = null) => effectiveContextLimit(validContextLimit(line) ? line : BOT_CONTEXT_LIMIT_DEFAULT, modelTokens);

/**
 * bot の組み立て直しの線。モデルの長さで丸めた線 − 5 万（下限 7 万）。選んだ線にも既定の線にも同じ式
 * （既定の線 50 万・1M のモデルなら 45 万。200k のモデルなら 15 万）。自動圧縮の設定（minTokens）は読まない
 */
export function botRebuildTokens(line, modelTokens = null) {
  return Math.max(botContextLimit(line, modelTokens) - BOT_COMPACT_MARGIN, CONTEXT_LIMIT_MIN);
}

/** 固定の部分として使ってよい値（最初のリクエストの文脈のトークン数） */
export const validContextBase = (tokens) => Number.isInteger(tokens) && tokens > 0 && tokens < AUTO_COMPACT_WINDOW_MAX;

/**
 * 委譲の子のこのターンの自動圧縮。閾値 = 固定の部分 + 空き（delegatedHeadroom）。
 * base は { tokens, source }。source は own（その子自身の値）・same（同じ作業場所・同じモデルの直近）・default（測った値が無い）。
 * 空きが 0（オフ）か、Claude で利用者の環境変数があれば null。threshold は CLI に渡す閾値。
 */
export function delegatedCompactPlan(settings, base, env = process.env, backend) {
  const headroom = settings?.delegatedHeadroom;
  if (!Number.isInteger(headroom) || headroom <= 0) return null;
  const known = validContextBase(base?.tokens);
  const tokens = known ? base.tokens : DEFAULT_CONTEXT_BASE;
  const plan = compactPlan(tokens + headroom, env, backend);
  return plan && { ...plan, base: tokens, source: known ? base.source ?? 'same' : 'default', headroom };
}
