/**
 * Persistent per-item × per-agent matrix rules for external instructions and skills.
 * Stored in <dataDir>/context-agents.json (version 1), separate from context-scans.json, so the strict
 * validation of context-scans.json in beta.31 does not fail after a downgrade. beta.31 ignores this file,
 * so the table settings do not apply after a downgrade (the legacy settings do).
 * Legacy settings govern any (place, kind) until that depth is first touched.
 * A broken file, an unknown version, or an unknown key is unreadable: conversations are refused (like a broken
 * context-scans.json) until the user repairs it with context.repairDocAgents, which moves the file aside to
 * context-agents.broken-<time>.json (never deletes it) and returns to the behaviour before the table was touched.
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { acceptOwnerValueS1, isPleiadValue } from './legacy-names.mjs';
import { writeAtomic } from './atomic-file.mjs';
import { t } from './i18n.mjs';
import {
  DEFAULT_SOURCES,
  applyKindDiff,
  containsPath,
  pathKey,
} from './context-settings.mjs';
import {
  DOC_AGENT_IDS,
  DOC_AGENT_TRAITS,
  canRelayDocToAgent,
  docCellLock,
  entryOrigins,
  isEntryNativeTo,
  normalizeSlashPath,
} from './backends/context-capabilities.mjs';

export const DOC_KINDS = ['instruction', 'skill'];
export const DOC_AGENTS_FILE = 'context-agents.json';
export const DOC_AGENTS_VERSION = 1;
export const WORKSPACE_SUMMARY_KEY = '__workspace__';
// 上限の理由は （会話ごとに全部を読むので、ファイルを小さく保つ）
export const MAX_PLACES = 100;
export const MAX_AGENT_KEYS = 2000;
// 退避した読めないファイル（context-agents.broken-<時刻>.json）を残す数。超えたら古い物から消す（今退避した物は必ず残る）
export const MAX_BROKEN_BACKUPS = 5;
export const DOC_AGENTS_UNREADABLE = 'DOC_AGENTS_UNREADABLE';
export const DOC_AGENTS_WRITE_FAILED = 'DOC_AGENTS_WRITE_FAILED';
// 書き込みの失敗を、生の Node の誤り（EISDIR: illegal operation …）でなく利用者の言葉で返す（レビュー S4）
const WRITE_REASONS = { EISDIR: 'isDir', EACCES: 'denied', EPERM: 'denied', EBUSY: 'denied', EROFS: 'denied', ENOSPC: 'full' };
// i18n-dynamic: server:context.settings.docAgentsWrite.isDir
// i18n-dynamic: server:context.settings.docAgentsWrite.denied
// i18n-dynamic: server:context.settings.docAgentsWrite.full
const writeFailed = (cause) => Object.assign(new Error(t('context.settings.docAgentsWrite.failed', {
  reason: WRITE_REASONS[cause?.code] ? t(`context.settings.docAgentsWrite.${WRITE_REASONS[cause.code]}`) : t('context.settings.docAgentsWrite.other', { code: cause?.code ?? 'unknown' }),
})), { code: DOC_AGENTS_WRITE_FAILED, cause });
export const DOC_AGENTS_LIMIT = 'DOC_AGENTS_LIMIT';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const AGENT_IDX = new Map(DOC_AGENT_IDS.map((id, i) => [id, i]));
const sortAgents = (ids) => [...new Set(ids)].filter((id) => AGENT_IDX.has(id)).sort((a, b) => AGENT_IDX.get(a) - AGENT_IDX.get(b));

const agentRuleSchema = z.object({
  off: z.array(z.string()).optional(),
  spread: z.array(z.string()).optional(),
}).strict();

// was: 行のスイッチでオフにする前の規則。行のスイッチでオンに戻すときに使う（マスを押すと消える）
const agentEntrySchema = agentRuleSchema.extend({
  was: agentRuleSchema.optional(),
}).strict();

// legacyOwner: この段を初めて触ったときの旧い担当（context-scans.json の owner）。旧い「Pleiad がそろえる」の場所は、触った後も
// エージェントが自分で読む物をまとめて止め（Claude の自動メモリ・表に無い入れ子の CLAUDE.md も含む）、オンの物を Pleiad が渡す
const kindOverrideSchema = z.object({
  agents: z.record(z.string(), agentEntrySchema),
  legacyOwner: z.preprocess(acceptOwnerValueS1, z.enum(['native', 'ply'])).optional(),
}).strict();

const placeOverrideSchema = z.object({
  instruction: kindOverrideSchema.optional(),
  skill: kindOverrideSchema.optional(),
}).strict();

const fileSchema = z.object({
  version: z.literal(DOC_AGENTS_VERSION),
  defaults: placeOverrideSchema.default({}),
  places: z.record(z.string(), placeOverrideSchema).default({}),
}).strict();

/** Stable per-item identity key shared by storage, UI matrix rows, and runtime resolution. */
export function docItemKey(entry) {
  if (!entry || entry === WORKSPACE_SUMMARY_KEY) return WORKSPACE_SUMMARY_KEY;
  if (entry.kind === 'skill') return `skill:${entry.name}`;
  return `file:${normalizeSlashPath(pathKey(entry.realPath ?? entry.path))}`;
}

function normalizeAgentValue(value) {
  return {
    off: sortAgents(Array.isArray(value?.off) ? value.off : []),
    spread: sortAgents(Array.isArray(value?.spread) ? value.spread : []),
  };
}

function normalizeKindOverride(raw) {
  if (!isObj(raw) || !isObj(raw.agents)) return undefined;
  const agents = {};
  for (const [k, v] of Object.entries(raw.agents)) {
    if (!k) continue;
    agents[k] = normalizeAgentValue(v);
    if (isObj(v?.was)) agents[k].was = normalizeAgentValue(v.was);
  }
  const legacyOwner = isPleiadValue(raw.legacyOwner) ? 'ply' : raw.legacyOwner === 'native' ? 'native' : undefined;
  return { agents, ...(legacyOwner ? { legacyOwner } : {}) };
}

function normalizePlaceOverride(raw) {
  if (!isObj(raw)) return {};
  const out = {};
  for (const kind of DOC_KINDS) {
    const k = normalizeKindOverride(raw[kind]);
    if (k) out[kind] = k;
  }
  return out;
}

export const emptyDocAgentsConfig = () => ({ version: DOC_AGENTS_VERSION, defaults: {}, places: {} });

/** Count stored item keys across defaults and all places to enforce bounded storage. */
export function countAgentKeys(config) {
  let total = 0;
  for (const kind of DOC_KINDS) {
    total += Object.keys(config.defaults?.[kind]?.agents ?? {}).length;
  }
  for (const place of Object.values(config.places ?? {})) {
    for (const kind of DOC_KINDS) {
      total += Object.keys(place?.[kind]?.agents ?? {}).length;
    }
  }
  return total;
}

/** 上限を超えたときの誤り（code: DOC_AGENTS_LIMIT）。次に何をすればよいかを利用者の言葉で言う */
function limitError(which) {
  // i18n-dynamic: server:context.settings.docAgentsPlacesLimit
  // i18n-dynamic: server:context.settings.docAgentsKeysLimit
  const key = which === 'places' ? 'docAgentsPlacesLimit' : 'docAgentsKeysLimit';
  return Object.assign(new Error(t(`context.settings.${key}`, { max: which === 'places' ? MAX_PLACES : MAX_AGENT_KEYS })), { code: DOC_AGENTS_LIMIT });
}

/** 上限を超えた物の種類（'places' / 'keys'）。超えていなければ null */
export function docAgentsOverLimit(config) {
  if (Object.keys(config.places ?? {}).length > MAX_PLACES) return 'places';
  if (countAgentKeys(config) > MAX_AGENT_KEYS) return 'keys';
  return null;
}

/** Validate and normalize parsed JSON from context-agents.json. Throws if malformed or over limits. */
export function normalizeDocAgentsConfig(raw, { limits = true } = {}) {
  if (raw == null) return emptyDocAgentsConfig();
  const parsed = fileSchema.parse(raw);
  const defaults = normalizePlaceOverride(parsed.defaults);
  const places = {};
  for (const [k, v] of Object.entries(parsed.places ?? {})) {
    const normKey = pathKey(k);
    const val = normalizePlaceOverride(v);
    if (Object.keys(val).length) places[normKey] = val;
  }
  const normalized = { version: DOC_AGENTS_VERSION, defaults, places };
  const over = limits ? docAgentsOverLimit(normalized) : null;
  if (over) throw limitError(over);
  return normalized;
}

const placeDepth = (k) => (k ? 1 + pathKey(k).length : 0);

function ancestorKeys(placesObj, cwdKey) {
  if (!cwdKey || !isObj(placesObj)) return [];
  return Object.keys(placesObj)
    .filter((p) => containsPath(p, cwdKey))
    .sort((a, b) => placeDepth(a) - placeDepth(b));
}

/**
 * Resolve whether Stage 2 rules or legacy context-scans rules govern `(cwd, kind)`.
 * Legacy stays active until a matching (or deeper) place/default exists in context-agents.json.
 */
export function resolveEffectiveDocSource(legacyConfig, docAgentsConfig, cwd, kind) {
  const cwdKey = cwd ? pathKey(cwd) : null;
  const defaultRule = legacyConfig?.defaults?.kinds?.[kind] ?? legacyConfig?.defaults?.[kind] ?? null;
  const legacyChain = [{ depth: 0, place: null, rule: defaultRule }];
  // 形式 4（context-scans.json）の場所は差分だけを持つ。浅い場所から重ね、差分を持つ場所ではそこで効く値を規則にする。
  // 形式 3 までの場所（丸ごとの写し）は、そのまま規則（テストと移行前の読み取り）
  const diffs = legacyConfig?.version >= 4;
  let rule = defaultRule;
  for (const p of ancestorKeys(legacyConfig?.places, cwdKey)) {
    const own = legacyConfig.places[p]?.kinds?.[kind];
    if (!own) continue;
    rule = diffs && rule ? applyKindDiff(rule, own) : own;
    legacyChain.push({ depth: placeDepth(p), place: p, rule });
  }

  const agentsChain = [];
  if (docAgentsConfig?.defaults?.[kind]) {
    agentsChain.push({ depth: 0, place: null, agents: docAgentsConfig.defaults[kind].agents, legacyOwner: docAgentsConfig.defaults[kind].legacyOwner ?? null });
  }
  for (const p of ancestorKeys(docAgentsConfig?.places, cwdKey)) {
    const ov = docAgentsConfig.places[p]?.[kind];
    if (ov) agentsChain.push({ depth: placeDepth(p), place: p, agents: ov.agents, legacyOwner: ov.legacyOwner ?? null });
  }

  const deepestLegacy = legacyChain.at(-1);
  const deepestAgents = agentsChain.at(-1) ?? null;
  const touched = Boolean(deepestAgents && deepestAgents.depth >= deepestLegacy.depth);
  // 触った後の旧い担当は、触ったときに写した値（無ければ今の旧い保存）。触った後に旧い保存が変わっても、表の意味は変えない
  const liveOwner = deepestLegacy.rule?.owner === 'ply' ? 'ply' : 'native';
  return {
    touched,
    legacyOwner: touched ? (deepestAgents.legacyOwner ?? liveOwner) : liveOwner,
    legacyRule: deepestLegacy.rule,
    legacyPlace: deepestLegacy.place,
    legacyDepth: deepestLegacy.depth,
    agentsChain,
    agentsPlace: deepestAgents?.place ?? null,
    agentsDepth: deepestAgents?.depth ?? -1,
  };
}

/** Whether any level in `agentsChain` stores an explicit per-item rule for `key`. */
export const hasExplicitRule = (agentsChain, key) => agentsChain.some((level) => Object.hasOwn(level.agents ?? {}, key));

/** Resolve the effective `{ off, spread }` rule for `key` from `agentsChain`. */
export function resolveRuleForItem(agentsChain, key, scope) {
  for (let i = agentsChain.length - 1; i >= 0; i--) {
    const hit = agentsChain[i].agents?.[key];
    if (hit) return hit;
  }
  if ((scope === 'directory' || scope === 'workspace' || scope === 'local') && key !== WORKSPACE_SUMMARY_KEY) {
    for (let i = agentsChain.length - 1; i >= 0; i--) {
      const wsRule = agentsChain[i].agents?.[WORKSPACE_SUMMARY_KEY];
      if (wsRule) return wsRule;
    }
  }
  return { off: [], spread: [] };
}

const exclusionReal = new Map();
/** 旧い除外のパスと、その実体（シンボリックリンク・ジャンクションの先）。実体は覚えておく（表を作るたびに同期で引かない） */
function legacyExclusions(list) {
  const out = [];
  for (const p of list ?? []) {
    out.push(p);
    if (!exclusionReal.has(p)) {
      let real = null;
      try { real = fsSync.realpathSync.native(p); } catch {}
      exclusionReal.set(p, real);
    }
    const real = exclusionReal.get(p);
    if (real && real !== p) out.push(real);
  }
  return out;
}

/**
 * Determine whether `entryOrSummary` was active under legacy `legacyRule`.
 * When `legacyRule.owner === 'native'`, Pleiad did zero filtering at runtime so all existing entries are native-active.
 */
export function legacyEntryIncluded(kind, entryOrSummary, legacyRule, { home = os.homedir(), cwd = null } = {}) {
  if (!legacyRule || legacyRule.owner !== 'ply') return true;
  if (entryOrSummary === WORKSPACE_SUMMARY_KEY) {
    return (legacyRule.directory?.sources?.length ?? 0) > 0;
  }
  const origins = entryOrigins(entryOrSummary);
  for (const o of origins) {
    const scopeRule = o.scope === 'user' ? legacyRule.user : legacyRule.directory;
    const allowed = scopeRule?.sources ?? DEFAULT_SOURCES;
    const sourceOk = o.source === 'custom' || allowed.includes(o.source);
    if (!sourceOk) continue;
    // 旧い除外は絶対パス（保存のときに解決済み）で、その物かその下を外す。main の探し方（context-scan.mjs の exclusions）と同じく、除外のパスとその実体の両方で比べる
    const excluded = legacyExclusions(scopeRule?.excludePaths).some((x) => [o.path, entryOrSummary.path, entryOrSummary.realPath].some((f) => f && containsPath(x, f)));
    if (!excluded) return true;
  }
  return false;
}

/** Convert legacy `(owner, sources, excludePaths)` state for an item/summary into Stage 2 `{ off, spread }`. */
export function docAgentsFromLegacy(kind, entryOrSummary, legacyRule, opts = {}) {
  const included = typeof opts.included === 'boolean' ? opts.included : legacyEntryIncluded(kind, entryOrSummary, legacyRule, opts);
  const off = [];
  const spread = [];
  const isManaged = legacyRule?.owner === 'ply';
  const ctx = { legacyOwner: legacyRule?.owner ?? 'native' };
  for (const agent of DOC_AGENT_IDS) {
    if (docCellLock(agent, kind, entryOrSummary, ctx)) {
      // 鍵のマスは表では変わらない。旧い「Pleiad がそろえる」で外していた物だけ off に覚え、触った後も Pleiad が渡さない（main と同じ）
      if (isManaged && !included && canRelayDocToAgent(agent)) off.push(agent);
      continue;
    }
    if (!included) {
      // 旧い「Pleiad がそろえる」でも、自分で読む物を止めていなかったエージェント（Devin）は、外していた物もそのまま読んでいた
      if (isManaged && DOC_AGENT_TRAITS[agent]?.legacyPlyKeepsNative && isEntryNativeTo(agent, kind, entryOrSummary)) continue;
      off.push(agent);
      continue;
    }
    if (isManaged && !isEntryNativeTo(agent, kind, entryOrSummary) && canRelayDocToAgent(agent)) {
      spread.push(agent);
    }
  }
  return { off: sortAgents(off), spread: sortAgents(spread) };
}

/**
 * Evaluate exact display & runtime cell states for all 6 agents from a stored `{ off, spread }` rule.
 * Locks always take precedence so immutable CLI behaviors remain honest.
 */
export function evaluateDocCells(kind, entryOrSummary, storedRule, ctx = null) {
  const rule = storedRule ?? { off: [], spread: [] };
  const offSet = new Set(rule.off ?? []);
  const spreadSet = new Set(rule.spread ?? []);
  const cells = {};
  for (const agent of DOC_AGENT_IDS) {
    const isNat = isEntryNativeTo(agent, kind, entryOrSummary);
    const lock = docCellLock(agent, kind, entryOrSummary, ctx);
    if (lock) {
      const on = Boolean(lock.lockedOn);
      cells[agent] = {
        on,
        mode: on ? (isNat ? 'native' : 'spread') : 'off',
        locked: true,
        reason: lock.reason,
        native: isNat,
      };
      continue;
    }
    if (offSet.has(agent)) {
      cells[agent] = { on: false, mode: 'off', locked: false, native: isNat };
    } else if (isNat) {
      cells[agent] = { on: true, mode: 'native', locked: false, native: true };
    } else if (spreadSet.has(agent) && canRelayDocToAgent(agent)) {
      cells[agent] = { on: true, mode: 'spread', locked: false, native: false };
    } else {
      cells[agent] = { on: false, mode: 'off', locked: false, native: isNat };
    }
  }
  return cells;
}

/** Toggle a single agent cell on `(kind, entryOrSummary)`. Locked cells remain unchanged. */
export function toggleDocAgentRule(kind, entryOrSummary, currentRule, agent, on, ctx = null) {
  if (!AGENT_IDX.has(agent) || docCellLock(agent, kind, entryOrSummary, ctx)) {
    return normalizeAgentValue(currentRule);
  }
  const off = new Set(currentRule?.off ?? []);
  const spread = new Set(currentRule?.spread ?? []);
  const isNat = isEntryNativeTo(agent, kind, entryOrSummary);
  if (on) {
    off.delete(agent);
    if (!isNat && canRelayDocToAgent(agent)) spread.add(agent);
  } else {
    spread.delete(agent);
    off.add(agent);
  }
  return { off: sortAgents(off), spread: sortAgents(spread) };
}

/** 規則で、鍵の無いマスのうちオンになるエージェント */
export function unlockedOnAgents(kind, entryOrSummary, rule, ctx = null) {
  if (!rule) return [];
  const cells = evaluateDocCells(kind, entryOrSummary, rule, ctx);
  return DOC_AGENT_IDS.filter((a) => !cells[a].locked && cells[a].on);
}

/**
 * 出どころのエージェント（自分で読むエージェント）だけをオンにした規則。ほかのエージェントへの広げ（spread）は外す。鍵のマスの覚えはそのまま。
 * 自分で読むエージェントが 1 つも無い物（「探す場所」に足したフォルダーの物）は、Pleiad が出どころなので、渡せる全エージェントをオンにする
 */
export function nativeOnlyDocRule(kind, entryOrSummary, currentRule, ctx = null) {
  const cur = normalizeAgentValue(currentRule);
  const unlocked = DOC_AGENT_IDS.filter((a) => !docCellLock(a, kind, entryOrSummary, ctx));
  const natives = unlocked.filter((a) => isEntryNativeTo(a, kind, entryOrSummary));
  if (!natives.length && !DOC_AGENT_IDS.some((a) => isEntryNativeTo(a, kind, entryOrSummary))) {
    let next = cur;
    for (const a of unlocked) next = toggleDocAgentRule(kind, entryOrSummary, next, a, true, ctx);
    return next;
  }
  const off = new Set(cur.off);
  const spread = new Set(cur.spread);
  for (const a of unlocked) {
    if (natives.includes(a)) off.delete(a);
    else { spread.delete(a); off.add(a); }
  }
  return { off: sortAgents(off), spread: sortAgents(spread) };
}

/**
 * 行のスイッチ（設定の行・右パネルの「この場所で使う」・まとまり）。
 * - オフ: 鍵の無いマスを全部オフにし、オフにする前の規則を was に覚える（すでにオフなら前の was を保つ）
 * - オン: was があり、戻すと鍵の無いマスのどれかがオンになるなら、それに戻す。無ければ出どころのエージェントだけオン（nativeOnlyDocRule）。
 *   ほかのエージェントへ広げるのは、マスを押して確認を通ったときだけ
 */
export function setDocRowRule(kind, entryOrSummary, currentRule, on, ctx = null) {
  const cur = normalizeAgentValue(currentRule);
  const was = isObj(currentRule?.was) ? normalizeAgentValue(currentRule.was) : null;
  if (!on) {
    let next = cur;
    for (const agent of DOC_AGENT_IDS) {
      if (docCellLock(agent, kind, entryOrSummary, ctx)) continue;
      next = toggleDocAgentRule(kind, entryOrSummary, next, agent, false, ctx);
    }
    const keep = unlockedOnAgents(kind, entryOrSummary, cur, ctx).length ? cur : was;
    return keep ? { ...next, was: { off: keep.off, spread: keep.spread } } : next;
  }
  // すでにどれかの押せるマスがオンの行は変えない（まとまりのスイッチを「一部」からオンにしたとき、オンの行の広げを消したり広げたりしない）
  if (unlockedOnAgents(kind, entryOrSummary, cur, ctx).length) return cur;
  if (was && unlockedOnAgents(kind, entryOrSummary, was, ctx).length) return was;
  return nativeOnlyDocRule(kind, entryOrSummary, cur, ctx);
}

/**
 * 行のスイッチでオンに戻すときの戻し先。鍵つきのオンのマスは数えない（鍵は触らない）。
 * - { source: 'was', rule }: オフにする前の規則（was）に戻すと鍵の無いマスのどれかがオンになる。鍵つきのオンが残っていても戻せる
 * - { source: 'default', rule }: 記録が無いとき、出どころのエージェントだけをオンにする（nativeOnlyDocRule）。
 *   鍵つきのオンが 1 つでもある行では使わない（初めから鍵だけの行は、止めたい意図と逆になるので、ほかのエージェントへ配らない）
 * - null: 戻す先が無い（押しても変わらない）
 */
export function docRestoreRule(kind, entryOrSummary, currentRule, ctx = null) {
  const was = isObj(currentRule?.was) ? normalizeAgentValue(currentRule.was) : null;
  if (was && unlockedOnAgents(kind, entryOrSummary, was, ctx).length) return { source: 'was', rule: was };
  const cells = evaluateDocCells(kind, entryOrSummary, currentRule, ctx);
  if (DOC_AGENT_IDS.some((a) => cells[a].locked && cells[a].on)) return null;
  const native = nativeOnlyDocRule(kind, entryOrSummary, currentRule, ctx);
  return unlockedOnAgents(kind, entryOrSummary, native, ctx).length ? { source: 'default', rule: native } : null;
}

/**
 * 行のスイッチを押したときの 1 行分の計画。on はスイッチの押したい向き（画面は「鍵の無いマスにオンが 1 つも無い」ときだけ true を送る）。
 * - オフ（on: false）: 鍵の無いオンのマスをまとめてオフにし、その前の規則を was に覚える。鍵つきのオンは残る。鍵の無いオンが無い行は変えない
 * - オン（on: true）: 鍵の無いオンのマスがある行は変えない。無い行は、戻し先（docRestoreRule）に戻す。
 *   allowDefault が false なら、記録の無い行は出どころの初期値へ広げず変えない（まとまりで、外す前に記録のあった子だけを戻す。もともとオフだった子をオンにしない）
 * 返り値: 変えない行は null、変える行は { rule, source }
 */
export function planDocRowPress(kind, entryOrSummary, currentRule, on, ctx = null, { allowDefault = true, inherited = null } = {}) {
  const unlockedOn = unlockedOnAgents(kind, entryOrSummary, currentRule, ctx);
  if (!on) {
    if (!unlockedOn.length) return null;
    return { rule: setDocRowRule(kind, entryOrSummary, currentRule, false, ctx), source: 'off' };
  }
  if (unlockedOn.length) return null;
  const restore = docRestoreRule(kind, entryOrSummary, currentRule, ctx);
  if (restore?.source === 'was') return { rule: restore.rule, source: 'was' };
  // この場所の上書きを作る前の動き（全体の表・旧い保存）。記録（was）が無いときの戻し先なので、記録のある子だけを戻す場面（allowDefault が false）では使わない
  // （使うと、まとまりを戻したときに、今回は外していない・もともとオフだった子までオンになる）
  if (allowDefault && inherited && unlockedOnAgents(kind, entryOrSummary, inherited, ctx).length) {
    return { rule: { off: [...(inherited.off ?? [])], spread: [...(inherited.spread ?? [])] }, source: 'inherited' };
  }
  if (restore && allowDefault) return { rule: restore.rule, source: 'default' };
  return null;
}

/**
 * POSIX（macOS・Linux）で、外付け・ネットワークの物がつながる先のフォルダー（マウント先）。該当しなければ null。
 * /Volumes/<名前>・/mnt/<名前>・/media/<利用者>/<名前>・/run/media/<利用者>/<名前> の下のパスは、その <名前> までを返す。
 * 根 / はいつも在るので、Windows の「ドライブの根」と同じ考えで、このフォルダーが無いときは「もう無い」と言わないために使う
 */
export function posixMountPointOf(p) {
  const m = /^\/(?:Volumes|mnt|media\/[^/]+|run\/media\/[^/]+)\/[^/]+(?=\/|$)/.exec(String(p));
  return m ? m[0] : null;
}

/**
 * パスがもう無いか。無いと言えるのは ENOENT で、しかもドライブ（根）・マウント先はあるときだけ。
 * 外したドライブ・つながっていない共有フォルダー・マウントされていない外付けの物は「ある」として残す（つなぎ直したら設定が戻る）。
 * マウント先が在っても空なら、つながっていない（Linux は解除後も空のフォルダーが残る）ので「ある」として残す
 */
export async function pathIsGone(p, io = fs) {
  try { await io.stat(p); return false; } catch (e) {
    if (e?.code !== 'ENOENT') return false;
    const mount = posixMountPointOf(p);
    if (mount) {
      try { return (await io.readdir(mount)).length > 0; } catch { return false; }
    }
    try { await io.stat(path.parse(path.resolve(p)).root); return true; } catch { return false; }
  }
}

/**
 * 書く前の掃除（レビュー M7・S5、2 回目のレビュー B1）。上限（場所 MAX_PLACES・キー MAX_AGENT_KEYS）を超える書き込みのときだけ、超える分を外す。
 * - フォルダーが無いだけでは外さない。ブランチ替え・worktree の付け直し・名前替えの間に別の場所を押しても、
 *   フォルダーが戻ったときに設定が残る（止めていた指示・Skills が黙って渡り始めない）
 * - 超えるときは、まずもう無いフォルダーの場所を、ファイルの並び順（その場所が最初に表に入った順）に 1 つずつ、上限に収まるまで外す。
 *   超えたのがキーだけのときは、キーを持たない場所は外さない（外しても超過は減らない）。つながっていない外付け・ネットワークの場所（ドライブの根・マウント先が無い）は「もう無い」に数えない
 * - それでも超えるときは、もう無いファイルの指示の設定（file: のキー。名前を変えた・消したファイルの覚え）を、収まるまで外す
 * Skills の名前（skill: のキー）は、ある・無いを名前から確かめられないので外さない。外しても超えるなら、書かずに断る（limitError）。
 * 外した数を cfg を変えて返す（保存の知らせで利用者に言う。黙って外さない）
 */
function placeKeyCount(level) {
  let n = 0;
  for (const kind of DOC_KINDS) n += Object.keys(level?.[kind]?.agents ?? {}).length;
  return n;
}

async function pruneGone(cfg) {
  const pruned = { places: 0, keys: 0 };
  if (!docAgentsOverLimit(cfg)) return pruned;
  for (const key of Object.keys(cfg.places ?? {})) {
    const over = docAgentsOverLimit(cfg);
    if (!over) return pruned;
    // 超過がキーだけのときは、キーを 1 つも持たない場所を外しても超過は減らない。外さない（レビュー S-1）
    if (over === 'keys' && !placeKeyCount(cfg.places[key])) continue;
    if (await pathIsGone(key)) { delete cfg.places[key]; pruned.places++; }
  }
  const checked = new Map();
  for (const level of [cfg.defaults, ...Object.values(cfg.places)]) {
    for (const kind of DOC_KINDS) {
      const agents = level?.[kind]?.agents;
      if (!agents) continue;
      for (const key of Object.keys(agents)) {
        if (docAgentsOverLimit(cfg) !== 'keys') return pruned;
        if (!key.startsWith('file:')) continue;
        if (!checked.has(key)) checked.set(key, await pathIsGone(key.slice('file:'.length)));
        if (checked.get(key)) { delete agents[key]; pruned.keys++; }
      }
    }
  }
  return pruned;
}

/** Create an atomic serialized reader/writer store for `<dataDir>/context-agents.json`. */
export function createContextAgents(dataDir, { now = () => new Date() } = {}) {
  const file = path.join(dataDir, DOC_AGENTS_FILE);
  let queue = Promise.resolve();

  // 読めない（壊れた JSON・知らない版・知らない項目・上限を超えた中身・読み取りの失敗）ときの誤り。会話はこれで断る（context-scans.json と同じ）
  const unreadable = (cause) => Object.assign(new Error(t('context.settings.docAgentsUnreadable'), { cause }), { code: DOC_AGENTS_UNREADABLE });

  const read = async () => {
    let text;
    try {
      text = await fs.readFile(file, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') return emptyDocAgentsConfig();
      throw unreadable(err);
    }
    try {
      return normalizeDocAgentsConfig(JSON.parse(text));
    } catch (err) {
      throw unreadable(err);
    }
  };

  const serial = (fn) => {
    const run = queue.then(fn);
    queue = run.catch(() => {});
    return run;
  };

  // 読めないファイルの上には書かない（read が断る）。上限は掃除の後に確かめる。
  // withPruned: true なら { config, pruned: { places, keys } }（上限に届いて外した、もう無い場所・ファイルの設定の数）を返す
  const mutate = (fn, { withPruned = false } = {}) => serial(async () => {
    const current = await read();
    const nextRaw = normalizeDocAgentsConfig(await fn(structuredClone(current)), { limits: false });
    const pruned = await pruneGone(nextRaw);
    const next = normalizeDocAgentsConfig(nextRaw);
    try {
      await fs.mkdir(dataDir, { recursive: true });
      await writeAtomic(file, `${JSON.stringify(next, null, 2)}\n`);
    } catch (err) {
      throw writeFailed(err);
    }
    return withPruned ? { config: next, pruned } : next;
  });

  /**
   * 読めないファイルを context-agents.broken-<時刻>.json へ移す（消さない）。移した先の名前を返す。
   * 前に退避した物が MAX_BROKEN_BACKUPS を超えたら、古い物から消す（置き場を際限なく増やさない）
   */
  const moveAside = async () => {
    const stamp = now().toISOString().replace(/[:.]/g, '-');
    let name = null;
    for (let i = 0; !name; i++) {
      const candidate = `context-agents.broken-${stamp}${i ? `-${i}` : ''}.json`;
      if (await fs.stat(path.join(dataDir, candidate)).then(() => true, () => false)) continue;
      await fs.rename(file, path.join(dataDir, candidate));
      name = candidate;
    }
    const backups = [];
    for (const f of await fs.readdir(dataDir).catch(() => [])) {
      if (f === name || !/^context-agents\.broken-.+\.json$/.test(f)) continue;
      const st = await fs.stat(path.join(dataDir, f)).catch(() => null);
      if (st?.isFile()) backups.push({ f, at: st.mtimeMs });
    }
    backups.sort((a, b) => b.at - a.at || b.f.localeCompare(a.f));
    for (const { f } of backups.slice(MAX_BROKEN_BACKUPS - 1)) await fs.rm(path.join(dataDir, f), { force: true }).catch(() => {});
    return name;
  };

  /**
   * 壊れたファイルを退避して直す（操作 context.repairDocAgents）。読めるなら何もしない（null）。
   * 退避した後はファイルが無いので、表を触る前の動き（旧い設定）に戻る
   */
  const repair = () => serial(async () => {
    try { await read(); return null; } catch (e) { if (e?.code !== DOC_AGENTS_UNREADABLE) throw e; }
    return { backup: await moveAside() };
  });

  const removePlace = (place, kind = null) => mutate((cfg) => {
    const key = pathKey(place);
    if (!cfg.places[key]) return cfg;
    if (kind && DOC_KINDS.includes(kind)) {
      delete cfg.places[key][kind];
      if (!Object.keys(cfg.places[key]).length) delete cfg.places[key];
    } else {
      delete cfg.places[key];
    }
    return cfg;
  });

  const prunePlaces = (keepKeys) => mutate((cfg) => {
    const keep = new Set([...keepKeys].map((k) => pathKey(k)));
    for (const k of Object.keys(cfg.places)) {
      if (!keep.has(k)) delete cfg.places[k];
    }
    return cfg;
  });

  return { file, read, mutate, removePlace, prunePlaces, repair };
}
