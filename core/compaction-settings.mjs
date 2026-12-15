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
// 環境変数 CLAUDE_CODE_AUTO_COMPACT_WINDOW（10 万〜100 万）を窓に使うと、閾値は W − 33000 になる（実測。docs/design.md）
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

/** bot の安全網の余白。ターン頭の組み立て直し（minTokens）を超えたまま 1 ターンの途中で伸びたときだけ、minTokens + これで CLI が圧縮する（既定で 15 万 + 5 万 = 20 万） */
export const BOT_COMPACT_MARGIN = 50_000;

// ---- 会話・候補ごとに選べる自動圧縮の線（コンテキスト） -------------------------------------
// 選ぶのは 1 トークン刻みの整数 1 つ（選んでいなければ持たない = 今までの値）。範囲は 70k 〜 モデルの長さ。

/** 選べる線の下限（トークン）。CLI の窓の下限 10 万 − 余白 3.3 万を切り上げた DELEGATED_TOKENS_MIN と同じ */
export const CONTEXT_LIMIT_MIN = DELEGATED_TOKENS_MIN;
/** bot の線の既定（トークン）。組み立て直しの線（15 万）+ BOT_COMPACT_MARGIN と同じ */
export const BOT_CONTEXT_LIMIT_DEFAULT = COMPACTION_MIN_TOKENS + BOT_COMPACT_MARGIN;
/** モデルの長さが分からないとき（Codex の最初のターンの前など）の、選べる線の上限と、走らせるときに丸める上限 */
export const CONTEXT_LIMIT_UNKNOWN_CAP = 400_000;
/** 保存してよい線の上限（互換の接続先のコンテキスト長の上限と同じ） */
export const CONTEXT_LIMIT_MAX = 10_000_000;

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
export async function turnCompactLimit(backend, line, { meta, endpointRow, readListed }, env = process.env) {
  const form = backend?.capabilities?.autoCompactWindow;
  if (form === 'percent') return line;
  const declared = meta?.compatEndpoint ? (await endpointRow(meta.compatEndpoint).catch(() => null))?.options?.contextTokens : null;
  const measured = meta?.contextWindow?.windowTokens;
  if (form === 'token') {
    const tokens = knownModelTokens(declared) ? declared : knownModelTokens(measured) ? measured : CONTEXT_LIMIT_UNKNOWN_CAP;
    return line < tokens ? line : null;
  }
  const tokens = knownModelTokens(declared) ? declared : await readListed();
  return contextLimitWindow(line, knownModelTokens(tokens) ? tokens : measured, env);
}

/** bot の線（選んでいなければ既定の 20 万） */
export const botContextLimit = (line) => (validContextLimit(line) ? line : BOT_CONTEXT_LIMIT_DEFAULT);

/** bot の組み立て直しの線。選んだ線 − 5 万（下限 7 万）。選んでいなければ設定の値（既定の 20 万なら 15 万で同じ） */
export function botRebuildTokens(settings, line) {
  if (!validContextLimit(line)) return settings.minTokens;
  return Math.max(line - BOT_COMPACT_MARGIN, CONTEXT_LIMIT_MIN);
}

/**
 * bot のターンの自動圧縮の設定。付けないときは null。
 * 閾値は固定の部分に依らず minTokens + BOT_COMPACT_MARGIN。自動圧縮が全体でオフ（enabled: false）なら付けない。
 * 組み立て直しの設定に依らず効く（OFF の人の bot も、ターンの途中で育ちすぎたら圧縮する）。
 * 線を選んでいる bot はこの式を使わない。CLI の線は選んだ線そのもの（contextLimitWindow）で、「選んだ線 − 5 万」にするのは組み立て直しの線（botRebuildTokens）だけ
 * （7 万の床で組み立て直しの線を持ち上げると、70k・100k を選んだときの CLI の線が 103k・133k でなく 153k になる）
 */
export function botCompactPlan(settings, env = process.env, backend) {
  if (!settings?.enabled || !Number.isInteger(settings.minTokens)) return null;
  return compactPlan(settings.minTokens + BOT_COMPACT_MARGIN, env, backend);
}

/** 固定の部分として使ってよい値（最初のリクエストの文脈のトークン数） */
export const validContextBase = (tokens) => Number.isInteger(tokens) && tokens > 0 && tokens < AUTO_COMPACT_WINDOW_MAX;

/**
 * 委譲の子のこのターンの自動圧縮。閾値 = 固定の部分 + 空き（delegatedHeadroom）。
 * base は { tokens, source }。source は own（その子自身の値）・same（同じ作業場所・同じモデルの直近）・recent（直近）・default（測った値が無い）。
 * 空きが 0（オフ）か、Claude で利用者の環境変数があれば null。threshold は CLI に渡す閾値。
 */
export function delegatedCompactPlan(settings, base, env = process.env, backend) {
  const headroom = settings?.delegatedHeadroom;
  if (!Number.isInteger(headroom) || headroom <= 0) return null;
  const known = validContextBase(base?.tokens);
  const tokens = known ? base.tokens : DEFAULT_CONTEXT_BASE;
  const plan = compactPlan(tokens + headroom, env, backend);
  return plan && { ...plan, base: tokens, source: known ? base.source ?? 'recent' : 'default', headroom };
}
