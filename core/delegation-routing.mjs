// 委譲先の自動選択（docs/specs/host.md。決定は ）。
//
// ここはプロセスも HTTP も起こさない純粋な関数だけを置く。難しさを自動で決めるモデル（HTTP）は core/delegation-judges.mjs、
// 使用量の取り置き（定期的な取得）は core/delegation-usage.mjs。「古い」の閾値（STALE_MS）はそちらの定数を使う。
//
//   種類（kind）   … 親のエージェントが pleiad_delegate で申告する
//   難しさ          … 自動選択のモデルの 6 つの手がかり（SIGNALS）から規則（difficultyOf）で数える
//   段（tier）      … 種類 × 難しさの表（table）
//   委譲先          … 段の候補を左から、使用量の枠で飛ばしながら選ぶ（route）。無ければ 1 つ上の段へ

import { STALE_MS } from './delegation-usage.mjs';
import { validContextLimit } from './compaction-settings.mjs';
import { FOLDER, ownFields, ownMarks, scoped, viewAt, withoutScopedValue } from './settings-scope.mjs';
// 思考の強さの語彙と合わせ方は画面と同じもの（web/delegation-effort.mjs）
import { EFFORT_LEVELS, fitEffort } from '../web/delegation-effort.mjs';

export { EFFORT_LEVELS, fitEffort };

// 既定の作業の種類の id（エージェントが pleiad_delegate の kind に書く値）。利用者は設定 › 委譲で種類を足したり変えたりできるので、
// 有効な種類の一覧はここではなく設定の kinds を見る（normalizeSettings の out.kinds）
export const KINDS = Object.freeze(['trivial', 'mechanical', 'investigate', 'implement', 'review', 'design', 'ux_change', 'ux_new', 'visual']);
export const DIFFICULTIES = Object.freeze(['low', 'mid', 'high']);
/** 既定のレベル（旧「段」の t1〜t4。上が強い順。name '' は画面が「レベル <順>」に直す。クリエイティブの段 tv は廃止（候補は最後のレベルへ）） */
export const DEFAULT_LEVELS = Object.freeze(['t1', 't2', 't3', 't4'].map(id => Object.freeze({ id, name: '' })));
/** 既定の作業の種類（name '' は辞書の表示名・desc '' は辞書の説明） */
export const DEFAULT_KINDS = Object.freeze(KINDS.map(id => Object.freeze({ id, name: '', desc: '' })));
/** 難しさを判定する既定のモデル（OpenRouter の decisions。core/delegation-judges.mjs） */
export const DEFAULT_JUDGE = 'perplexity/pplx-decider-v1.2';
/** 作業の種類の id（エージェントが kind に書く値。小文字で始まる） */
export const KIND_ID = /^[a-z][a-z0-9_]{0,39}$/;
/** レベルの id */
export const LEVEL_ID = /^[A-Za-z0-9_-]{1,40}$/;
/** 判定に使うモデルの id の形（OpenRouter の「製作者/名前」） */
const JUDGE_ID = /^[A-Za-z0-9][A-Za-z0-9_.\/-]{0,199}$/;

// 難しさの手がかり（v3）。手がかりごとの問い（英語）は辞書の agent:prompts.judge.question.*。閾値は「はい」の確率を真偽に分ける線
export const SIGNALS = Object.freeze(['diagnose', 'choose', 'long_procedure', 'many_parts', 'writes_shared', 'security_gate']);
/** 「はい」の確率を真偽に分ける線（どの手がかりも同じ値。前の版の手がかりごとの線は、迷った確率を別のモデルに聞き直すしくみと一緒に廃止） */
export const DECISION_THRESHOLD = 0.5;
const LOW_BAND_THRESHOLD = 0.3;
const PRIMARY_SIGNALS = ['diagnose', 'choose', 'long_procedure', 'many_parts'];

export const DEFAULTS = Object.freeze({
  enabled: true,
  judge: DEFAULT_JUDGE,
  levels: DEFAULT_LEVELS,
  kinds: DEFAULT_KINDS,
  avoidPercent: 80,
  paceLimit: 1.2,
  // レベルごとの候補（レベルの id → backend:model・backend@account:model の並び）。モデル名は持たず、エージェントの既定のモデルに任せる
  tiers: Object.freeze({
    t1: Object.freeze(['antigravity:', 'claude:']),
    t2: Object.freeze(['antigravity:', 'codex:', 'claude:']),
    t3: Object.freeze(['codex:', 'claude:']),
    t4: Object.freeze(['claude:', 'codex:']),
  }),
  // 作業の種類の id → [低, 中, 高] のレベルの id
  table: Object.freeze({
    trivial: Object.freeze(['t1', 't1', 't2']), mechanical: Object.freeze(['t1', 't2', 't3']),
    investigate: Object.freeze(['t2', 't3', 't4']), implement: Object.freeze(['t2', 't3', 't4']), review: Object.freeze(['t2', 't3', 't4']),
    design: Object.freeze(['t3', 't4', 't4']), ux_change: Object.freeze(['t4', 't4', 't4']),
    ux_new: Object.freeze(['t4', 't4', 't4']), visual: Object.freeze(['t4', 't4', 't4']),
  }),
  // レベルごとの子の思考の強さ。'*' はレベルの既定、候補の id（backend:model）はその候補だけの上書き。'' は会話の既定に従う
  efforts: Object.freeze({
    t1: Object.freeze({ '*': 'low' }), t2: Object.freeze({ '*': 'medium' }), t3: Object.freeze({ '*': 'medium' }),
    t4: Object.freeze({ '*': 'high' }),
  }),
});
/** 週次の枠のペース（使用率 ÷ 経過率）を見始める経過率（%） */
export const PACE_MIN_ELAPSED = 20;
const WEEK_MINUTES = 10080;

/** 登録したアカウントの id の形（Claude の acct-…・Codex / OpenCode の acct-…。core/claude-accounts.mjs と同じ） */
const ACCOUNT_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * 候補の id。`backend:model` と `backend@<アカウント id>:model`。最初の `:` で分け、前半に `@` があればその後ろがアカウント。
 * model に `:`・`@` が入ってもそのまま。account は `@` が無ければ null（アカウントを持てるエージェントではログイン中のアカウント）
 */
export function parseCandidate(id, { allowDefault = false } = {}) {
  const s = typeof id === 'string' ? id : '';
  const at = s.indexOf(':');
  if (at <= 0 || (!allowDefault && at === s.length - 1) || s.length > 240 || /[\x00-\x1f\x7f\s]/.test(s)) return null;
  const head = s.slice(0, at), model = s.slice(at + 1) || null;
  const mark = head.indexOf('@');
  if (mark < 0) return { backend: head, model, account: null };
  const account = head.slice(mark + 1);
  if (mark === 0 || !ACCOUNT_ID.test(account)) return null;
  // 互換の接続先。`@` の後ろが ep- で始まれば接続先の id（アカウントの id は acct-…）。
  // 古い版はこれを登録の無いアカウントとして no_account で飛ばす（レベルを既定に戻さない）
  if (isEndpointRef(account)) return { backend: head.slice(0, mark), model, account: null, endpoint: account };
  return { backend: head.slice(0, mark), model, account };
}

/** 互換の接続先の id か（core/compat-endpoints.mjs の ep-<16 進>） */
export const isEndpointRef = s => typeof s === 'string' && s.startsWith('ep-');

/**
 * 候補の id を組む。account が ''・null（ログイン中・アカウントを持たない）なら `backend:model`。
 * endpoint（互換の接続先の id）を渡せば `backend@<接続先>:model`（account は見ない）
 */
export function candidateId(backend, model, account = null, endpoint = null) {
  const scope = endpoint || account;
  return scope ? `${backend}@${scope}:${model ?? ''}` : `${backend}:${model ?? ''}`;
}
/** 振り分けの target（{ backend, model, account, endpoint? }）の候補の id */
export const targetCandidate = target => candidateId(target.backend, target.model, target.account || null, target.endpoint || null);

/** 設定の levels の順（弱い → 強い）。読み替えに使う */
export const levelOrder = settings => (settings?.levels ?? DEFAULTS.levels).map(l => l.id);
/** 設定の kinds の id の配列（表の行の順） */
export const kindOrder = settings => (settings?.kinds ?? DEFAULTS.kinds).map(k => k.id);
/** 作業の種類の設定行。無ければ null */
export const kindAt = (settings, id) => (settings?.kinds ?? []).find(k => k.id === id) ?? null;

/** レベルに入っているアカウント（backend ごとの Set。ログイン中は ''）。アカウントを持てるエージェントの、自動の選択の対象 */
export function tierAccounts(settings, backend) {
  const out = new Set();
  for (const list of Object.values(settings?.tiers ?? {})) for (const c of list) {
    const parsed = parseCandidate(c, { allowDefault: true });
    if (parsed?.backend === backend && !parsed.endpoint) out.add(parsed.account ?? '');
  }
  return out;
}

/** レベルに入っている互換の接続先の id（Set） */
export function tierEndpoints(settings, backend = null) {
  const out = new Set();
  for (const list of Object.values(settings?.tiers ?? {})) for (const c of list) {
    const parsed = parseCandidate(c, { allowDefault: true });
    if (parsed?.endpoint && (backend == null || parsed.backend === backend)) out.add(parsed.endpoint);
  }
  return out;
}

/** そのホストで動かせる候補だけを残す。全部落ちた段は、そのホストの既定の候補にする（委譲の設定と bot のホスト専用の動かし方で同じ決まり） */
export function filterRoutingCandidates(settings, allowedBackend, fallbackCandidates, { keepEmpty = false } = {}) {
  const fallback = [...fallbackCandidates];
  return { ...settings, tiers: Object.fromEntries(Object.entries(settings.tiers ?? {}).map(([tier, candidates]) => {
    if (keepEmpty && !(candidates ?? []).length) return [tier, []];
    const allowed = (candidates ?? []).filter(candidate => allowedBackend(parseCandidate(candidate, { allowDefault: true })?.backend));
    return [tier, allowed.length ? allowed : [...fallback]];
  })) };
}

/** 設定の検証で断る理由。code は辞書のキー（server の routing.settings.<code>）、detail は差し込む値 */
export class RoutingSettingsError extends Error {
  constructor(code, detail = {}) { super(code); this.code = code; this.detail = detail; }
}

/** 設定から外した項目。前の版で保存した prefs に残っていても、保存（strict）で断らずに読み捨てる */
export const RETIRED_KEYS = Object.freeze(['staleMinutes', 'judgeByKind', 'escalateToQwen', 'escalateToCerebras']);

/** フォルダーの範囲に置けない項目。自動選択・レベル・作業の種類はこの PC・フォルダー、判定と使用量の方針はこの PC だけ（アカウントの範囲は無い） */
const HOST_ONLY_KEYS = Object.freeze(['avoidPercent', 'paceLimit', 'judge']);

/** その範囲へ書けない項目の名前（無ければ null）。scope は host・folder */
export function routingScopeErrorKey(patch, scope) {
  const keys = Object.keys(patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {});
  if (scope === 'folder') return keys.find(key => HOST_ONLY_KEYS.includes(key)) ?? null;
  return null;
}

const isPlain = v => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/**
 * 前の版の設定を今の形へ直す。changed は直したか。
 *   judgeByKind・escalateToQwen・escalateToCerebras … 種類ごとの判定モデルと「迷ったら Qwen」。判定は 1 つのモデル（既定 pplx）に
 *     まとまったので、判定を使う種類が 1 つでもあれば judge を既定に、全部「しない」なら 'none' にする（古い Cerebras の名もここで畳む）
 *   tiers.tv・table の tv・efforts.tv … クリエイティブの段。候補は最後のレベル（t4）の末尾へ、表の tv は t4 へ
 *   なお、固定の段・種類（KINDS・TIERS）への保存値が無いときの補いは normalizeSettings がやる（levels・kinds が無ければ既定）
 */
export function migrateLegacySettings(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { raw, changed: false };
  const out = { ...raw };
  let changed = false;
  if (Object.hasOwn(out, 'judgeByKind') || Object.hasOwn(out, 'escalateToQwen') || Object.hasOwn(out, 'escalateToCerebras')) {
    if (out.judge === undefined) {
      const judges = isPlain(out.judgeByKind) ? Object.values(out.judgeByKind) : [];
      out.judge = judges.some(v => typeof v === 'string' && v !== 'none') ? DEFAULTS.judge : 'none';
    }
    delete out.judgeByKind; delete out.escalateToQwen; delete out.escalateToCerebras;
    changed = true;
  }
  const tiers = out.tiers;
  if (isPlain(tiers) && Object.hasOwn(tiers, 'tv')) {
    out.tiers = { ...tiers, t4: [...new Set([...(Array.isArray(tiers.t4) ? tiers.t4 : []), ...(Array.isArray(tiers.tv) ? tiers.tv : [])])] };
    delete out.tiers.tv;
    changed = true;
  }
  if (isPlain(out.table) && Object.values(out.table).some(row => Array.isArray(row) && row.includes('tv'))) {
    out.table = Object.fromEntries(Object.entries(out.table).map(([kind, row]) => [kind, Array.isArray(row) ? row.map(tier => tier === 'tv' ? 't4' : tier) : row]));
    changed = true;
  }
  if (isPlain(out.efforts) && Object.hasOwn(out.efforts, 'tv')) {
    out.efforts = { ...out.efforts };
    delete out.efforts.tv;
    changed = true;
  }
  return { raw: out, changed };
}

/**
 * prefs.json の delegationRouting を、既定値で補った完全な形にする。
 * strict なら不正な値を RoutingSettingsError で断る（画面からの保存）。そうでなければ不正な項目だけ既定に戻す（読むとき）
 */
/** levels・kinds の 1 項目。形が合わなければ null（strict ではなく読むときは飛ばす） */
const levelOf = v => isPlain(v) && typeof v.id === 'string' && LEVEL_ID.test(v.id) && typeof v.name === 'string' && v.name.length <= 80 ? { id: v.id, name: v.name } : null;
const kindOf = v => isPlain(v) && typeof v.id === 'string' && KIND_ID.test(v.id) && typeof v.name === 'string' && v.name.length <= 80
  && typeof v.desc === 'string' && v.desc.length <= 300 ? { id: v.id, name: v.name, desc: v.desc } : null;

/** 作業の種類 × 難しさの既定の行（設定にその種類の行が無いときの補い。追加した種類は 中1つ上・高2つ上） */
function defaultTableRow(kind, levels) {
  const ids = new Set(levels.map(l => l.id));
  const row = DEFAULTS.table[kind];
  if (row && row.every(tier => ids.has(tier))) return [...row];
  const at = i => levels[Math.min(i, levels.length - 1)].id;
  return [at(1), at(2), at(3)];
}

export function normalizeSettings(raw, { strict = false } = {}) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? migrateLegacySettings(raw).raw : {};
  const fail = (code, detail) => { if (strict) throw new RoutingSettingsError(code, detail); };
  const out = { enabled: DEFAULTS.enabled, judge: DEFAULTS.judge,
    levels: DEFAULTS.levels.map(l => ({ ...l })), kinds: DEFAULTS.kinds.map(k => ({ ...k })),
    avoidPercent: DEFAULTS.avoidPercent, paceLimit: DEFAULTS.paceLimit, tiers: {}, table: {}, efforts: {}, contexts: {} };
  for (const key of Object.keys(src)) if (!Object.hasOwn(out, key) && !RETIRED_KEYS.includes(key)) fail('unknownKey', { key });
  if (src.enabled !== undefined) {
    if (typeof src.enabled === 'boolean') out.enabled = src.enabled; else fail('notBoolean', { key: 'enabled' });
  }
  if (src.judge !== undefined) {
    if (src.judge === 'none' || (typeof src.judge === 'string' && JUDGE_ID.test(src.judge))) out.judge = src.judge;
    else fail('badJudge', { judge: String(src.judge).slice(0, 60) });
  }
  const numbers = { avoidPercent: [1, 100], paceLimit: [0.1, 10] };
  for (const [key, [min, max]] of Object.entries(numbers)) {
    if (src[key] === undefined) continue;
    const v = src[key];
    if (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max) out[key] = v; else fail('outOfRange', { key, min, max });
  }
  // レベル（旧「段」）と作業の種類は利用者が並べる。配列の順が強さ・表の行の順。形の違う項目は読むとき飛ばす
  if (src.levels !== undefined) {
    if (!Array.isArray(src.levels) || !src.levels.length || src.levels.length > 10) fail('badLevels');
    else {
      const seen = new Set(), levels = [];
      for (const item of src.levels) {
        const level = levelOf(item);
        if (!level || seen.has(level.id)) { fail('badLevels'); continue; }
        seen.add(level.id); levels.push(level);
      }
      if (levels.length) out.levels = levels;
    }
  }
  if (src.kinds !== undefined) {
    if (!Array.isArray(src.kinds) || !src.kinds.length || src.kinds.length > 30) fail('badKinds');
    else {
      const seen = new Set(), kinds = [];
      for (const item of src.kinds) {
        const kind = kindOf(item);
        if (!kind || seen.has(kind.id)) { fail('badKinds'); continue; }
        seen.add(kind.id); kinds.push(kind);
      }
      if (kinds.length) out.kinds = kinds;
    }
  }
  const levelIds = new Set(levelOrder(out)), kindIds = new Set(kindOrder(out));
  if (src.tiers !== undefined) {
    if (!isPlain(src.tiers)) fail('notObject', { key: 'tiers' });
    else for (const [level, list] of Object.entries(src.tiers)) {
      if (!levelIds.has(level)) { fail('unknownLevel', { level }); continue; }
      if (!Array.isArray(list) || list.length > 20 || list.some(c => !parseCandidate(c, { allowDefault: true })) || new Set(list).size !== list.length) { fail('badCandidates', { level }); continue; }
      out.tiers[level] = [...list];
    }
  }
  if (src.table !== undefined) {
    if (!isPlain(src.table)) fail('notObject', { key: 'table' });
    else for (const [kind, row] of Object.entries(src.table)) {
      if (!kindIds.has(kind)) { fail('unknownKind', { key: 'table', kind }); continue; }
      if (!Array.isArray(row) || row.length !== 3 || row.some(level => !levelIds.has(level))) { fail('badRow', { kind }); continue; }
      out.table[kind] = [...row];
    }
  }
  if (src.efforts !== undefined) {
    if (!isPlain(src.efforts)) fail('notObject', { key: 'efforts' });
    else for (const [level, row] of Object.entries(src.efforts)) {
      if (!levelIds.has(level)) { fail('unknownLevel', { level }); continue; }
      if (!isPlain(row) || Object.keys(row).length > 40) { fail('badEfforts', { level }); continue; }
      // 行に無い項目（'*' を含む）はそのレベルの組み込みの既定から補う。利用者のレベルに既定は無い（空）
      const next = { ...(DEFAULTS.efforts[level] ?? {}) };
      for (const [key, value] of Object.entries(row)) {
        // 保存では形だけを見る。そのモデルが持つ強さかは、子を作るときに合わせる（モデルの一覧は場所・ログインで変わる）
        if (key !== '*' && !parseCandidate(key, { allowDefault: true })) { fail('badEffortKey', { level, key: key.slice(0, 80) }); continue; }
        if (value !== '' && !EFFORT_LEVELS.includes(value)) { fail('badEffort', { level, value: String(value).slice(0, 40) }); continue; }
        next[key] = value;
      }
      out.efforts[level] = next;
    }
  }
  // 候補ごとの自動圧縮の線（contexts[レベル][候補] = トークン数）。選んだ候補だけが入る（'*' も既定も無い。無ければ「自動」）
  if (src.contexts !== undefined) {
    if (!isPlain(src.contexts)) fail('notObject', { key: 'contexts' });
    else for (const [level, row] of Object.entries(src.contexts)) {
      if (!levelIds.has(level)) { fail('unknownLevel', { level }); continue; }
      if (!isPlain(row) || Object.keys(row).length > 40) { fail('badContexts', { level }); continue; }
      const next = {};
      for (const [key, value] of Object.entries(row)) {
        if (!parseCandidate(key, { allowDefault: true })) { fail('badEffortKey', { level, key: key.slice(0, 80) }); continue; }
        if (!validContextLimit(value)) { fail('badContext', { level, value: String(value).slice(0, 40) }); continue; }
        next[key] = value;
      }
      out.contexts[level] = next;
    }
  }
  // 設定に無いレベル・種類は既定で補う（レベルの候補は空、種類の行は 中1つ上・高2つ上）
  for (const level of out.levels) {
    if (!Array.isArray(out.tiers[level.id])) out.tiers[level.id] = [...(DEFAULTS.tiers[level.id] ?? [])];
    if (!isPlain(out.efforts[level.id])) out.efforts[level.id] = { ...(DEFAULTS.efforts[level.id] ?? {}) };
    if (!isPlain(out.contexts[level.id])) out.contexts[level.id] = {};
  }
  for (const level of out.levels) for (const key of Object.keys(out.contexts[level.id])) if (!out.tiers[level.id].includes(key)) delete out.contexts[level.id][key];
  for (const kind of out.kinds) if (!Array.isArray(out.table[kind.id])) out.table[kind.id] = defaultTableRow(kind.id, out.levels);
  // レベルから外した候補の上書きは持ち越さない（外して入れ直した候補に前の上書きが付かない）
  for (const level of out.levels) for (const key of Object.keys(out.efforts[level.id])) if (key !== '*' && !out.tiers[level.id].includes(key)) delete out.efforts[level.id][key];
  return out;
}

/**
 * 保存する delegationRouting の efforts から、レベルに無い候補の上書きと、既定と同じレベルの行を落とす。
 * 保存の形（raw）は利用者が変えた項目だけなので、外した候補の上書きを残さない。空になれば undefined
 */
export function pruneEfforts(rawEfforts, settings) {
  if (!isPlain(rawEfforts)) return undefined;
  const out = {};
  for (const level of settings.levels) {
    const row = rawEfforts[level.id];
    if (!isPlain(row)) continue;
    const kept = Object.fromEntries(Object.entries(row).filter(([key]) => key === '*' || (settings.tiers[level.id] ?? []).includes(key)));
    const base = DEFAULTS.efforts[level.id] ?? {};
    const merged = { ...base, ...kept };
    const sameAsDefault = Object.keys(merged).length === Object.keys(base).length && Object.entries(base).every(([k, v]) => merged[k] === v);
    if (!sameAsDefault) out[level.id] = kept;
  }
  return Object.keys(out).length ? out : undefined;
}

/** 保存する delegationRouting の contexts から、レベルに無い候補と空の行を落とす。空になれば undefined */
export function pruneContexts(rawContexts, settings) {
  if (!isPlain(rawContexts)) return undefined;
  const out = {};
  for (const level of settings.levels) {
    const row = rawContexts[level.id];
    if (!isPlain(row)) continue;
    const kept = Object.fromEntries(Object.entries(row).filter(([key, value]) => (settings.tiers[level.id] ?? []).includes(key) && validContextLimit(value)));
    if (Object.keys(kept).length) out[level.id] = kept;
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * 範囲（layer: { scope, folder }）の層へ patch（null の項目はその層から外す）を重ねた結果。prefs は読んだ設定（層つき）。
 * 層には「その層で変えた項目だけ」を置く（広い層・この PC から継いだ値は写さない）。効く値（広い層の値に重ねたもの）で全体を検証する。
 * 返すのは { own, settings }: own はその層へ保存する項目（無ければ空のオブジェクト。保存側は空なら層のキーごと外す）、settings は検証した効く値。
 * この PC の層に墓標（値が null の項目。アカウントの層があった前の版が「アカウントの項目をこの PC では外す」印として書いた分）があれば、own に null のまま残す（効く値からは外す）。
 * 項目を変えるとその項目の墓標は外れ、null の項目（その項目の ↺）は項目も墓標も外す（既定へ戻る。アカウントの層は無い）。
 * 不正なら RoutingSettingsError。check(changes, settings) は検証の後・manage(settings) は管理された構成で候補を絞る口（絞った段を層へも写す）
 */
export function layerRouting(prefs, patch, layer, { check, manage } = {}) {
  const own = { ...migrateLegacySettings(ownFields(prefs, 'delegationRouting', layer)).raw };
  const marks = new Set(ownMarks(prefs, 'delegationRouting', layer));
  const inherited = scoped(prefs) ? viewAt(withoutScopedValue(prefs, ['delegationRouting'], undefined, layer), layer.scope, layer.folder).delegationRouting : undefined;
  const changes = migrateLegacySettings(patch).raw;
  for (const [key, value] of Object.entries(changes)) {
    marks.delete(key);
    if (value === null) delete own[key]; else own[key] = structuredClone(value);
  }
  for (const key of RETIRED_KEYS) delete own[key];
  const raw = { ...migrateLegacySettings(inherited ?? {}).raw, ...own };
  for (const key of [...RETIRED_KEYS, ...marks]) delete raw[key];
  let settings = normalizeSettings(raw, { strict: true });
  check?.(changes, settings);
  if (manage) {
    settings = manage(settings);
    if (own.tiers) own.tiers = settings.tiers;
  }
  // 段から外した候補の上書きは保存しない（外して入れ直したときに前の上書きが付かない）
  const efforts = pruneEfforts(own.efforts, settings);
  if (efforts) own.efforts = efforts; else delete own.efforts;
  const contexts = pruneContexts(own.contexts, settings);
  if (contexts) own.contexts = contexts; else delete own.contexts;
  for (const key of marks) if (!Object.hasOwn(own, key)) own[key] = null;
  return { own, settings };
}

/**
 * 会話の作業フォルダー（本体のリポジトリへまとめたキー）で効く委譲の設定: この PC で効く値（この PC → 既定。アカウントの層は持たない）に、
 * フォルダーの層の項目を重ねたもの（viewAt と同じ重ね方）。フォルダーの層に項目が無ければ undefined（呼ぶ側はこの PC で効く値をそのまま使う）。
 * manage は管理された構成で候補を絞る口
 */
export function routingAtFolder(prefs, folder, { manage } = {}) {
  if (!folder || !scoped(prefs) || !Object.keys(ownFields(prefs, 'delegationRouting', { scope: FOLDER, folder })).length) return undefined;
  const settings = normalizeSettings(viewAt(prefs, FOLDER, folder).delegationRouting);
  return manage ? manage(settings) : settings;
}

/**
 * 難しさの規則（v3・規則 A）。security_gate → high。それ以外は diagnose / choose / long_procedure / many_parts の
 * はいの数で 0 → low、1〜2 → mid、3〜4 → high。low でも共有先への書き込みか主要 4 問の迷いがあれば mid。
 */
export function difficultyOf(signals, probabilities) {
  return difficultyDecision(signals, probabilities).difficulty;
}
function difficultyDecision(signals, probabilities) {
  if (!validSignals(signals)) throw new Error('invalid signals');
  const count = PRIMARY_SIGNALS.filter(k => signals[k]).length;
  if (signals.security_gate || count >= 3) return { difficulty: 'high' };
  if (count >= 1 || signals.writes_shared) return { difficulty: 'mid' };
  if (PRIMARY_SIGNALS.some(k => probabilities?.[k] >= LOW_BAND_THRESHOLD)) {
    return { difficulty: 'mid', difficultyRaisedBy: 'low_band' };
  }
  return { difficulty: 'low' };
}
export function validSignals(signals) {
  return Boolean(signals) && typeof signals === 'object' && !Array.isArray(signals)
    && Object.keys(signals).length === SIGNALS.length && SIGNALS.every(k => typeof signals[k] === 'boolean');
}

// ---- 使用量 ------------------------------------------------------------------

/** 枠の今の使用率。リセット時刻を過ぎた枠は使い直しが始まっているので 0 とみなす。分からなければ null */
function usedNow(w, now) {
  if (w.resetsAt != null && Number.isFinite(new Date(w.resetsAt).getTime()) && new Date(w.resetsAt).getTime() <= now) return w.resetRequiresRefresh ? null : 0;
  return typeof w.usedPercent === 'number' && Number.isFinite(w.usedPercent) ? w.usedPercent : null;
}
/** 枠の経過率（%）。期間とリセット時刻から出す。出せない・範囲外なら null */
export function elapsedPercent(w, now) {
  const reset = w.resetsAt == null ? NaN : new Date(w.resetsAt).getTime();
  if (!Number.isFinite(reset) || !(w.minutes > 0)) return null;
  const span = w.minutes * 60_000;
  const elapsed = (now - (reset - span)) / span * 100;
  return elapsed >= 0 && elapsed <= 100 ? elapsed : null;
}

const words = s => String(s ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const squash = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const claudeFamily = s => {
  const f = /(mythos|fable|opus|sonnet|haiku)/i.exec(String(s ?? ''))?.[1].toLowerCase();
  return f === 'mythos' ? 'fable' : f ?? null;
};
/** agy の使用枠のグループ名で、モデルの系統を指す語 */
const AGY_FAMILIES = ['gemini', 'claude', 'gpt'];
/** agy のグループ名にある、モデルを指さない汎用の語（'Claude and GPT models' の 'and'・'models' など） */
const AGY_GROUP_GENERIC = new Set(['model', 'models', 'and', 'the']);

/**
 * その候補に効く枠。
 *   claude      … 全体の枠（5 時間・週次）と、そのモデルの系統の週次（seven_day_opus / model_scoped。mythos は fable の枠）
 *   codex       … 主の枠（limitId が codex か無し）と、名前がそのモデルに当たる追加の枠
 *   antigravity … モデル名の語をいちばん多く含むグループの枠（gemini-* → Gemini …、claude-* / gpt-* → Claude and GPT …）。
 *     専用の枠（'Gemini 4 Argon' など）は、系統・汎用の語を除いた名前の語が全部モデルの id に入るときだけ当たる
 *   接続先ごとの枠（provider を持つ枠。OpenCode のつないだ接続先）… モデルの id の接続先（「接続先/モデル」の前半）の枠だけ
 */
const WINDOW_MATCHERS = {
  claude(model, list) {
    const family = claudeFamily(model);
    return list.filter(w => !w.model || (family && claudeFamily(w.model) === family));
  },
  codex(model, list) {
    const matches = name => Boolean(model && name) && (squash(model).includes(name) || name.includes(squash(model)));
    // 主の枠の limitId（core/usage.mjs の CODEX_PRIMARY_LIMIT_ID。Codex のプロトコルの値）
    const primary = w => !w.limitId || w.limitId === 'codex'; // backend-allow: Codex の主の枠の limitId の値で、エージェントの分岐ではない
    return list.filter(w => primary(w) || matches(squash(w.limitName || w.limitId)));
  },
  antigravity(model, list) {
    if (!model) return list; // 既定の系統が分からない間は全グループを確認する
    const modelWords = new Set(words(model));
    const family = AGY_FAMILIES.find(f => modelWords.has(f));
    if (!family) return [];
    // 一部の語しか当たらない専用の枠（'Gemini 4 Argon'）を汎用の枠（'Gemini Models'）と同点で並べて混ぜないよう、
    // 系統・汎用の語を除いた名前の語（'4'・'argon'）が全部モデルの id に入るグループだけを候補にする
    const scored = [...new Set(list.map(w => w.group).filter(Boolean))]
      .map(g => [g, words(g)])
      .filter(([, gwords]) => gwords.includes(family)
        && gwords.every(x => AGY_FAMILIES.includes(x) || AGY_GROUP_GENERIC.has(x) || modelWords.has(x)))
      .map(([g, gwords]) => [g, gwords.filter(x => modelWords.has(x)).length]);
    if (!scored.length) return [];
    const best = Math.max(...scored.map(([, s]) => s));
    const groups = new Set(scored.filter(([, s]) => s === best).map(([g]) => g));
    return list.filter(w => groups.has(w.group));
  },
};

/**
 * そのモデルが使用枠を使わないか。usage の freeModels（一覧の行の free: true。core/delegation-usage.mjs）にあるものだけ。
 * 費用が分からない（読めなかった・一覧に印が無い）モデルは、使うものとして枠で見る。使わないモデルには、アカウントの枠も古さも当てない
 */
const isFree = (entry, model) => entry?.freeModels?.[model ?? ''] === true;
/** 候補が既定のモデル（model が null）なら、使用量の取り置きが一覧から覚えたそのアカウントの既定の id */
const usageModel = (entry, parsed) => parsed.model ?? entry?.defaultModels?.[parsed.account ?? ''] ?? null;

export function windowsFor(backend, model, windows = []) {
  const list = Array.isArray(windows) ? windows : [];
  if (list.some(w => w.provider)) {
    const provider = String(model ?? '').split('/')[0];
    return list.filter(w => !w.provider || w.provider === provider);
  }
  return Object.hasOwn(WINDOW_MATCHERS, backend) ? WINDOW_MATCHERS[backend](model, list) : list;
}

/**
 * 枠の集まりで使えるか。{ ok, reason?, window? }。
 *   5 時間以外が後回しの線以上 → quota_high（後回し。100% でも使えない扱いにはしない）
 *   週次の枠のペースが上限を超える（経過率 20% 未満は見ない）→ pace_high
 *   経過率が出せない週次の枠は、使用率が 20% × 上限以下ならペースで後回しにならず、超えれば pace_unknown
 *   5 時間以外の使用率が分からない・枠が 1 つも無い → usage_unknown
 */
export function judgeWindows(windows, { now, avoidPercent, paceLimit }) {
  if (!windows.length) return { ok: false, reason: 'usage_unknown' };
  const rows = windows.map(w => ({ w, used: usedNow(w, now) }));
  const priorityRows = rows.filter(r => r.w.minutes !== 300);
  const unknown = priorityRows.find(r => r.used == null);
  if (unknown) return { ok: false, reason: 'usage_unknown', window: brief(unknown.w, null) };
  const high = priorityRows.filter(r => r.used >= avoidPercent).sort((a, b) => b.used - a.used)[0];
  if (high) return { ok: false, reason: 'quota_high', window: brief(high.w, high.used) };
  for (const { w, used } of rows) {
    if (w.minutes !== WEEK_MINUTES) continue;
    const elapsed = elapsedPercent(w, now);
    if (elapsed == null) {
      if (used > PACE_MIN_ELAPSED * paceLimit) return { ok: false, reason: 'pace_unknown', window: brief(w, used) };
      continue;
    }
    if (elapsed < PACE_MIN_ELAPSED) continue;
    const pace = used / elapsed;
    if (pace > paceLimit) return { ok: false, reason: 'pace_high', window: { ...brief(w, used), pace: round(pace, 2), elapsedPercent: round(elapsed, 1) } };
  }
  return { ok: true };
}
const round = (v, d) => Math.round(v * 10 ** d) / 10 ** d;
const brief = (w, used) => ({ label: w.label ?? null, minutes: w.minutes ?? null, usedPercent: used == null ? null : round(used, 1) });

/** 週次のペース（アカウントの選び分け用）。分からなければ Infinity（後ろに回す） */
function weeklyPace(windows, now) {
  const weekly = windows.filter(w => w.minutes === WEEK_MINUTES && !w.model && !w.limitName);
  const paces = weekly.map(w => { const used = usedNow(w, now), elapsed = elapsedPercent(w, now); return used == null ? Infinity : elapsed ? used / elapsed : used / 100; });
  return paces.length ? Math.max(...paces) : Infinity;
}
function fiveHour(windows, now) {
  const used = windows.filter(w => w.minutes === 300).map(w => usedNow(w, now)).filter(v => v != null);
  return used.length ? Math.max(...used) : Infinity;
}

const SOFT_REASONS = new Set(['quota_high', 'pace_high', 'pace_unknown', 'usage_unknown', 'usage_stale']);
/** 上限で断られた枠の記録（後回しにだけ使う）。ログイン切れ・モデルの断りなどほかの理由は候補から外す */
const LIMIT_HELD = new Set(['recently_limited', 'retry_waiting']);
const selectable = verdict => SOFT_REASONS.has(verdict.reason)
  ? { ...verdict, ok: true, deferred: true } : verdict;
const maxUsage = (windows, now) => Math.max(...(windows ?? []).filter(w => w.minutes !== 300).map(w => usedNow(w, now)).filter(v => v != null), 0);
const pressure = (a, b, now) =>
  Number(['usage_unknown', 'usage_stale'].includes(a.reason)) - Number(['usage_unknown', 'usage_stale'].includes(b.reason))
  || (a.maxUsed ?? maxUsage(a.windows, now)) - (b.maxUsed ?? maxUsage(b.windows, now))
  || (a.weeklyRate ?? weeklyPace(a.windows ?? [], now)) - (b.weeklyRate ?? weeklyPace(b.windows ?? [], now))
  || fiveHour(a.windows ?? [], now) - fiveHour(b.windows ?? [], now);

/**
 * 2 つのアカウントが同じ人か（組織 organizationUuid とメールの両方が分かって一致する）。ログイン中のアカウントの中身が
 * 登録したアカウントと同じ人なら、設定画面は「ログイン中のアカウント（personal）」と添える。
 * どちらかが分からなければ同じとみなさない（docs/specs/host.md）
 */
export function sameIdentity(a, b) {
  return Boolean(a?.org && b?.org && a?.email && b?.email && a.org === b.org && a.email.toLowerCase() === b.email.toLowerCase());
}

/**
 * 1 つの候補を見る。{ ok, reason?, detail?, account?, accountLabel?, window?, windows?, checkedAt }
 * detail は unavailable の中身（画面が「使えない（入っていない）」と添える）: disabled（エージェントが有効でない）・
 * not_installed（CLI が入っていない）・no_token（登録したアカウントにトークンが無い）・no_account（候補のアカウントが登録に無い）
 * モデルが一覧にあるかは見ない（一覧は CLI が使えるモデルの正本ではない。使えるかは CLI/API が決め、断られたら次の候補へ）。
 * usage は core/delegation-usage.mjs の snapshot()：
 *   { [backend]: { available, checkedAt, windows, accounts?: [{ account, label, windows, identity, runnable }], models: { [model]: bool } } }
 * 候補はアカウント 1 つの単位。アカウントを登録したエージェントでは、候補のアカウント（`@` が無ければログイン中）の行だけを見て、
 * 使えなくてもほかのアカウントへは落とさない（route が次の候補へ進む）
 * blocked(backend, model, account) は、上限で再試行を待っている・上限で止まったばかりの枠。
 *   { reason: 'retry_waiting' | 'recently_limited', until? }（until は戻る見込みの時刻 ms）を返せば、その枠は後回し（ok: true, deferred: true, held: true）。
 *   候補からは外さない（記録の無い候補を先に試し、全部に記録があれば最初の候補へ送る）
 */
export function checkCandidate(candidate, { usage, settings, now, blocked = () => null, endpoints = [], limitsOnly = false, allowedBackend = null }) {
  const parsed = parseCandidate(candidate, { allowDefault: true });
  const entry = parsed ? usage?.[parsed.backend] : null;
  if (parsed && allowedBackend && !allowedBackend(parsed.backend)) return { ok: false, reason: 'unavailable', detail: 'host_policy', ...(parsed.account ? { account: parsed.account } : {}), ...(parsed.endpoint ? endpointOf(parsed, endpoints) : {}) };
  // 使用率の窓だけ既定のモデル名を解決する。上限の記録・解除は実行時の指定（既定なら空）で行う。
  const modelForUsage = parsed ? usageModel(entry, parsed) : null;
  if (limitsOnly && parsed && !parsed.endpoint) {
    // 使用量のメーターでは候補を外さない（100% でも送って、実際に断られたら失敗にする）
    const account = parsed.account ?? (entry?.accountable || Array.isArray(entry?.accounts) ? '' : null);
    const row = Array.isArray(entry?.accounts) ? entry.accounts.find(a => a.account === account) : entry;
    const checkedAt = row && Object.hasOwn(row, 'checkedAt') ? row.checkedAt : entry?.checkedAt;
    const accountLabel = row?.label ?? null;
    // ログインが切れた印の付いたアカウントは、ログインし直すまで選ばない（上限で断られた記録とは違い、後回しにもせず候補から外す）
    if (row?.loginExpired) return { ok: false, reason: 'login_expired', account, accountLabel, checkedAt };
    const windows = isFree(entry, parsed.model) ? [] : windowsFor(parsed.backend, modelForUsage, row ? row.windows : entry?.windows);
    const briefWindows = windows.map(w => brief(w, usedNow(w, now)));
    if (entry?.available === false || (parsed.account && Array.isArray(entry?.accounts) && !row) || row?.runnable === false)
      return { ok: false, reason: 'unavailable', detail: entry?.available === false ? 'not_installed' : row ? 'no_token' : 'no_account', account, accountLabel, checkedAt };
    const held = blocked(parsed.backend, parsed.model, account);
    if (held && LIMIT_HELD.has(held.reason) && !held.exclude) return { ok: true, deferred: true, held: true, reason: held.reason, ...(held.until ? { until: held.until } : {}), account, accountLabel, checkedAt, windows: briefWindows };
    if (held) return { ok: false, reason: held.reason, ...(held.until ? { until: held.until } : {}), account, accountLabel, checkedAt };
    return { ok: true, account, accountLabel, checkedAt, windows: briefWindows };
  }
  // 互換の接続先の候補は公式の使用量を使わない。使用量をまだ一度も取っていない（取り置きが空）ときも接続先の状態で決める。
  // 止めるのは、エージェントが入っていない・無効と分かっているときだけ
  if (parsed?.endpoint && (entry?.available || (!entry && !Object.keys(usage ?? {}).length))) return checkEndpoint(parsed, { endpoints, blocked });
  // 使用量をまだ一度も取っていない（取り置きが空）ときは、有効かどうかも分からないので中身を付けない
  if (!parsed || !entry?.available) return { ok: false, reason: 'unavailable', ...(!parsed ? {} : entry ? { detail: 'not_installed' } : Object.keys(usage ?? {}).length ? { detail: 'disabled' } : {}),
    ...(parsed?.account ? { account: parsed.account } : {}), ...(parsed?.endpoint ? endpointOf(parsed, endpoints) : {}) };
  const checkedAt = entry.checkedAt ?? null;
  const policy = { now, avoidPercent: settings.avoidPercent, paceLimit: settings.paceLimit };
  // アカウントを登録したエージェント: 候補のアカウントの行だけ
  if (Array.isArray(entry.accounts)) {
    const row = entry.accounts.find(a => a.account === (parsed.account ?? ''));
    if (!row) return { ok: false, reason: 'unavailable', detail: 'no_account', account: parsed.account ?? '', accountLabel: null, checkedAt };
    const labelled = { account: row.account, accountLabel: row.label ?? null };
    return { ...labelled, ...assessRow(parsed.backend, parsed.model, row, { modelForUsage, checkedAt, policy, settings, now, blocked, free: isFree(entry, parsed.model) }) };
  }
  // 登録が無い（または持てない）エージェントに、アカウントを書いた候補
  if (parsed.account) return { ok: false, reason: 'unavailable', detail: 'no_account', account: parsed.account, accountLabel: null, checkedAt };
  const staleReason = checkedAt == null ? 'usage_unknown' : now - checkedAt > STALE_MS ? 'usage_stale' : null;
  const free = isFree(entry, parsed.model);
  const windows = free ? [] : windowsFor(parsed.backend, modelForUsage, entry.windows);
  const briefWindows = windows.map(w => brief(w, usedNow(w, now)));
  const held = blocked(parsed.backend, parsed.model, entry.accountable ? '' : null);
  if (held && LIMIT_HELD.has(held.reason) && !held.exclude) return { ok: true, deferred: true, held: true, reason: held.reason, ...(held.until ? { until: held.until } : {}), account: entry.accountable ? '' : null, checkedAt, ...(free ? { free: true } : {}), windows: briefWindows };
  if (held) return { ok: false, reason: held.reason, ...(held.until ? { until: held.until } : {}), account: entry.accountable ? '' : null, checkedAt };
  const check = free ? { ok: true } : selectable(staleReason ? { ok: false, reason: staleReason } : judgeWindows(windows, policy));
  // アカウントを持てるエージェントは、登録が無ければログイン中のアカウント（''）。持てないエージェントは null
  return { ...check, account: entry.accountable ? '' : null, checkedAt, ...(free ? { free: true } : {}),
    ...(check.deferred ? { avoidPercent: settings.avoidPercent, maxUsed: maxUsage(windows, now), weeklyRate: weeklyPace(windows, now) } : {}),
    ...(check.ok ? { windows: briefWindows } : {}) };
}

/**
 * 互換の接続先の状態（checkCandidate の endpoints）。{ id, agent, name, state: 'ready' | 'check_failed' | 'key_unreadable' }。
 * 返すのは { account: null, endpoint, endpointLabel }（登録に無い・別のエージェントの接続先なら endpointLabel は null）
 */
const endpointRow = (parsed, endpoints) => (endpoints ?? []).find(e => e.id === parsed.endpoint && e.agent === parsed.backend) ?? null;
function endpointOf(parsed, endpoints) {
  return { account: null, endpoint: parsed.endpoint, endpointLabel: endpointRow(parsed, endpoints)?.name ?? null };
}
/**
 * 互換の接続先の候補。使用量は読めないので、使用量では後回しにしない（使える）。
 * 外すのは、登録に無い・別のエージェントの接続先（no_endpoint）、確認に失敗した（check_failed）、キーを読めない（key_unreadable）ときだけ。
 * 直近に 429 を返した（blocked の枠のアカウントは endpoint:<id>）ときは後回し（deferred・held）で、候補からは外さない
 */
function checkEndpoint(parsed, { endpoints, blocked }) {
  const base = { ...endpointOf(parsed, endpoints), checkedAt: null };
  const row = endpointRow(parsed, endpoints);
  if (!row) return { ok: false, reason: 'unavailable', detail: 'no_endpoint', ...base };
  if (row.state === 'check_failed' || row.state === 'key_unreadable') return { ok: false, reason: 'unavailable', detail: row.state, ...base };
  const held = blocked(parsed.backend, parsed.model, endpointSlot(parsed.endpoint));
  if (held && LIMIT_HELD.has(held.reason) && !held.exclude) return { ok: true, deferred: true, held: true, reason: held.reason, ...(held.until ? { until: held.until } : {}), ...base };
  if (held) return { ok: false, reason: held.reason, ...(held.until ? { until: held.until } : {}), ...base };
  return { ok: true, ...base };
}
/** 互換の接続先の枠のアカウント（core/slot-limits.mjs の鍵。公式のアカウントの id と重ならない） */
export const endpointSlot = id => `endpoint:${id}`;

/** 登録したアカウントの 1 行を見る（checkCandidate・pickAccount）。行ごとの取得時刻が古ければ、枠より先にそれで後回しにする */
function assessRow(backend, model, row, { modelForUsage, checkedAt, policy, settings, now, blocked, free = false }) {
  // ログインが切れた印の付いたアカウントは、ログインし直すまで選ばない
  if (row.loginExpired) return { ok: false, reason: 'login_expired', checkedAt };
  if (!row.runnable) return { ok: false, reason: 'unavailable', detail: 'no_token', checkedAt };
  const rowAt = Object.hasOwn(row, 'checkedAt') ? row.checkedAt : checkedAt;
  const windows = free ? [] : windowsFor(backend, modelForUsage, row.windows);
  const held = blocked(backend, model, row.account);
  if (held && LIMIT_HELD.has(held.reason) && !held.exclude) return { ok: true, deferred: true, held: true, reason: held.reason, ...(held.until ? { until: held.until } : {}), checkedAt: rowAt,
    ...(free ? { free: true } : {}), maxUsed: free ? 0 : maxUsage(windows, now), weeklyRate: free ? 0 : weeklyPace(windows, now),
    windows: windows.map(w => brief(w, usedNow(w, now))) };
  if (held) return { ok: false, reason: held.reason, ...(held.until ? { until: held.until } : {}), checkedAt: rowAt };
  if (free) return { ok: true, free: true, checkedAt: rowAt, maxUsed: 0, weeklyRate: 0, windows: [] };
  const verdict = judgeWindows(windows, policy);
  const rowStale = rowAt == null ? 'usage_unknown' : now - rowAt > STALE_MS ? 'usage_stale' : null;
  const check = selectable(rowStale ? { ok: false, reason: rowStale } : verdict);
  // 比べる値（pressure）は元の枠から出しておく（返す windows はリセット時刻を落とした短い形）
  return { ...check, checkedAt: rowAt, maxUsed: maxUsage(windows, now), weeklyRate: weeklyPace(windows, now),
    ...(check.deferred ? { avoidPercent: settings.avoidPercent } : {}),
    windows: windows.map(w => brief(w, usedNow(w, now))) };
}

/**
 * アカウントを書かない固定の委譲で使うアカウント。accounts（段に入っているアカウント。ログイン中は ''）の中から、
 * 余裕のあるもの → 余裕の少ないもの の順に、使用量の少ないものを選ぶ。モデルの一覧は見ない（固定の委譲はモデルを書かないことがある）。
 * 使えるものが無ければ accounts の先頭。accounts が空なら null
 */
export function pickAccount({ backend, model = null, accounts, usage, settings, now, blocked = () => null }) {
  const list = [...accounts];
  if (!list.length) return null;
  const entry = usage?.[backend];
  if (!entry?.available || !Array.isArray(entry.accounts)) return list[0];
  const policy = { now, avoidPercent: settings.avoidPercent, paceLimit: settings.paceLimit };
  // ログインが切れた印の付いたアカウントは、ログインし直すまで選ばない（どれも使えなくても、そちらへは落とさない）
  const expired = account => Boolean(entry.accounts.find(a => a.account === account)?.loginExpired);
  const rows = list.map((account, i) => {
    const row = entry.accounts.find(a => a.account === account);
    const rowModel = model ?? entry.defaultModels?.[account] ?? null;
    return { account, i, check: row ? assessRow(backend, model, row, { modelForUsage: rowModel, checkedAt: entry.checkedAt ?? null, policy, settings, now, blocked, free: isFree(entry, model) }) : { ok: false } };
  }).filter(r => r.check.ok);
  rows.sort((a, b) => {
    const held = Number(Boolean(a.check.held)) - Number(Boolean(b.check.held));
    if (held) return held;
    if (a.check.held) return a.i - b.i;   // 全部に記録があれば元の順の先頭
    return Number(Boolean(a.check.deferred)) - Number(Boolean(b.check.deferred)) || pressure(a.check, b.check, now) || a.i - b.i;
  });
  return rows[0]?.account ?? list.find(account => !expired(account)) ?? null;
}

/** 振り分けの記録（pleiad_delegate の返り値の routing。タスクと子会話のメタデータにも同じ形で残す） */
export function pinnedRouting({ kind, backend, model = null, account = null, accountLabel = null, endpoint = null, endpointLabel = null }) {
  return { mode: 'pinned', kind, judge: null, signals: null, probabilities: null, difficulty: null, tier: null,
    target: { backend, model: model ?? null, account: account ?? null, ...(accountLabel ? { accountLabel } : {}), ...endpointFields({ endpoint, endpointLabel }) },
    skipped: [], usageAt: null, fallback: null };
}
/** target・飛ばした行の接続先の欄（互換の接続先のときだけ） */
const endpointFields = c => c?.endpoint ? { endpoint: c.endpoint, ...(c.endpointLabel ? { endpointLabel: c.endpointLabel } : {}) } : {};

// ---- 子の思考の強さ -----------------------------------------------------

/**
 * 子の思考の強さの決め方。上書き（efforts[段][候補]）→ 段の既定（efforts[段]['*']）→ そのモデルに合わせる。
 * capability は、そのモデルが持つ強さ { levels, fixed }。levels が空で fixed も無ければ持たない（Haiku など）。
 * fixed は強さがモデル名に入るもの（Antigravity の -high）で、選べず、送らない。
 * 振り分けでは断らない（持たない強さは合わせ、合わせたことを asked に残す）。
 * 返り値: { send, effort, source, tier?, asked? }
 *   send    … 子へ渡す値。'' は渡さない、undefined は会話の既定（prefs の強さ）にそのまま従う
 *   effort  … 記録する強さ（会話の既定に従うときは null。走らせてから実際の値を書く）
 *   source  … override（この候補の上書き）・tier（段の既定）・conversation（会話の既定）・model（モデル名で決まる）・none（持たない）
 */
export function decideEffort({ settings, tier, candidate, capability }) {
  const fixed = capability?.fixed ?? null;
  const levels = capability?.levels ?? [];
  if (fixed) return { send: '', effort: fixed, source: 'model' };
  if (!levels.length) return { send: '', effort: null, source: 'none' };
  const row = tier ? settings?.efforts?.[tier] : null;
  const own = row && Object.hasOwn(row, candidate) ? row[candidate] : undefined;
  const wanted = own !== undefined ? own : row ? row['*'] ?? DEFAULTS.efforts[tier]?.['*'] ?? '' : '';
  if (wanted === '') return { send: undefined, effort: null, source: 'conversation' };
  const effort = fitEffort(levels, wanted);
  if (!effort) return { send: '', effort: null, source: 'none' };   // 語彙の外の強さしか持たないモデルは、何も送らない
  return { send: effort, effort, source: own !== undefined ? 'override' : 'tier', tier, ...(effort !== wanted ? { asked: wanted } : {}) };
}

/** 子へ渡す自動圧縮の線（トークン数）。選んでいなければ null（子の線は今までどおり自動で決める） */
export function contextLimitFor({ settings, tier, candidate }) {
  const v = tier ? settings?.contexts?.[tier]?.[candidate] : null;
  return validContextLimit(v) ? v : null;
}

/** 強さを引くレベル。やり直し（人が選んだ候補）は元のレベルにその候補があればそれ、無ければ候補が入っている最初のレベル、どこにも無ければ null */
export function effortTierFor({ settings, candidate, preferred = null }) {
  if (preferred && (settings.tiers[preferred] ?? []).includes(candidate)) return preferred;
  return levelOrder(settings).find(level => (settings.tiers[level] ?? []).includes(candidate)) ?? null;
}

/**
 * 人が委譲カードの「別の候補でやり直す」で選んだ委譲先の記録。元のタスク（retry.of）と、元の委譲先（retry.from）に結び付ける。
 * 判定はしていないので judge などは null。check は checkCandidate の結果（使える候補だけを渡す）
 */
export function manualRouting({ kind, candidate, check, of, from, effortTier = null }) {
  const { backend, model } = parseCandidate(candidate, { allowDefault: true });
  return { mode: 'manual', kind, judge: null, signals: null, probabilities: null, difficulty: null, tier: null,
    target: { backend, model, account: check.account ?? null, ...(check.accountLabel ? { accountLabel: check.accountLabel } : {}), ...endpointFields(check) }, skipped: [],
    usageAt: check.checkedAt == null ? null : new Date(check.checkedAt).toISOString(), fallback: null,
    ...(check.windows ? { targetWindows: check.windows } : {}),
    ...(effortTier ? { effortTier } : {}),
    ...(check.deferred ? { selectedWithLowHeadroom: { reason: check.reason, ...(check.window ? { window: check.window } : {}), avoidPercent: check.avoidPercent } } : {}),
    retry: { of, from: from ? { backend: from.backend ?? null, model: from.model ?? null, account: from.account ?? null, ...(from.endpoint ? { endpoint: from.endpoint } : {}) } : null, by: 'user' } };
}

/**
 * レベル・候補を選ぶ。judged は判定の結果 { judge, signals, probabilities, fallback }（signals が null なら難しさは mid）。
 * rejected は、選んだ後の確かめで落ちた候補と理由（{ 'devin:xxx': 'model_unknown' }。server が走らせられない版を確かめ、
 * だめなら足して選び直す。子が最初のターンでモデルを断った候補は 'model_rejected'）。
 * レベルは設定の levels の順（弱い → 強い）。表のレベルから上へ順に試し、全部だめなら下のレベルも強い順に戻る。
 * 選べれば { ok: true, routing }、全部だめなら { ok: false, routing }（target は null）。
 * usageAt は選んだ候補の使用量の取得時刻（選べなければ見た中で最も古いもの）
 */
export function route({ kind, judged = {}, difficulty, settings, usage, now = Date.now(), rejected = {}, blocked, endpoints = [] }) {
  // 依頼元が難しさを渡したら、それを使う（判定役は呼ばれていない。記録の judge は 'parent'）
  if (difficulty !== undefined) {
    if (!DIFFICULTIES.includes(difficulty)) throw new Error('invalid difficulty');
    judged = { judge: 'parent', signals: null, probabilities: null, fallback: null };
  }
  const decision = difficulty !== undefined ? { difficulty }
    : judged.signals ? difficultyDecision(judged.signals, judged.probabilities) : { difficulty: 'mid' };
  const order = levelOrder(settings);
  const base = settings.table[kind]?.[DIFFICULTIES.indexOf(decision.difficulty)] ?? order.at(-1);
  return routeFromLevel({ kind, judged, ...decision, base, settings, usage, now, rejected, blocked, endpoints });
}

export function routeFromLevel({ kind = null, judged = {}, difficulty = null, difficultyRaisedBy, base, settings, usage, now = Date.now(),
  rejected = {}, blocked, endpoints = [], limitsOnly = false }) {
  const order = levelOrder(settings);
  const kindName = kindAt(settings, kind)?.name || null;
  const levels = new Map((settings?.levels ?? []).map((l, i) => [l.id, { name: l.name, index: i }]));
  const info = level => levels.get(level) ?? null;
  const index = Math.max(0, order.indexOf(base));
  const skipped = [];
  const seen = [];
  const iso = v => v == null ? null : new Date(v).toISOString();
  const routing = target => {
    const times = seen.filter(v => v != null);
    const baseInfo = info(base), targetInfo = target ? info(target.tier) : null;
    return { mode: 'auto', kind, ...(kindName ? { kindName } : {}), judge: judged.judge ?? 'none', signals: judged.signals ?? null, probabilities: judged.probabilities ?? null,
      difficulty, ...(difficultyRaisedBy ? { difficultyRaisedBy } : {}),
      baseTier: base, ...(baseInfo ? { baseTierName: baseInfo.name, baseTierIndex: baseInfo.index } : {}),
      tier: target?.tier ?? null, ...(targetInfo ? { tierName: targetInfo.name, tierIndex: targetInfo.index } : {}),
      target: target ? { backend: target.backend, model: target.model, account: target.account,
        ...(target.accountLabel ? { accountLabel: target.accountLabel } : {}), ...endpointFields(target) } : null,
      // 選んだ候補に効いた枠の今の使用率（委譲カードの内訳に出す。飛ばした候補は skipped[].window）
      ...(target?.windows ? { targetWindows: target.windows } : {}),
      ...(target?.deferred ? { selectedWithLowHeadroom: { reason: target.reason,
        ...(target.window ? { window: target.window } : {}), avoidPercent: settings.avoidPercent } } : {}),
      skipped, usageAt: target ? iso(target.checkedAt) : times.length ? iso(Math.min(...times)) : null, fallback: judged.fallback ?? null };
  };
  const soft = [];
  // アカウントを持つ候補（アカウントを書いた候補・登録のあるエージェントの候補）は、飛ばした行にアカウントを添える
  // 互換の接続先の候補は、アカウントの代わりに接続先を添える
  const scopedOf = parsed => Boolean(parsed) && !parsed.endpoint && (parsed.account != null || Array.isArray(usage?.[parsed.backend]?.accounts));
  const inspect = (tier, chooseSoft) => {
    const localSoft = [];
    for (const candidate of settings.tiers[tier] ?? []) {
      const parsed = parseCandidate(candidate, { allowDefault: true });
      const assessed = checkCandidate(candidate, { usage, settings, now, blocked, endpoints, limitsOnly });
      const check = Object.hasOwn(rejected, candidate) ? { ok: false, reason: rejected[candidate], checkedAt: assessed.checkedAt,
        account: assessed.account, accountLabel: assessed.accountLabel ?? null, ...endpointFields(assessed),
        ...(assessed.until ? { until: assessed.until } : {}) } : assessed;
      if (check.checkedAt != null) seen.push(check.checkedAt);
      if (check.ok && !check.deferred) return { tier, backend: parsed.backend, model: parsed.model, ...check };
      if (check.deferred) localSoft.push({ tier, candidate, check });
      const scoped = scopedOf(parsed);
      const level = info(tier);
      skipped.push({ candidate, tier, ...(level ? { tierName: level.name, tierIndex: level.index } : {}),
        ...(scoped ? { account: check.account ?? parsed.account ?? '', accountLabel: check.accountLabel ?? null } : {}),
        ...(parsed?.endpoint ? { endpoint: parsed.endpoint, endpointLabel: check.endpointLabel ?? null } : {}),
        reason: check.reason, ...(check.detail ? { detail: check.detail } : {}), ...(check.until ? { until: iso(check.until) } : {}), ...(check.window ? { window: check.window } : {}),
        ...(scoped && check.windows?.length ? { windows: check.windows } : {}),
        ...(check.checkedAt != null ? { checkedAt: iso(check.checkedAt) } : {}) });
    }
    if (chooseSoft && localSoft.length) return pickSoft(localSoft);
    soft.push(...localSoft);
    return null;
  };
  const pickSoft = rows => {
    // 断られた枠の記録がある候補（held）は後回し。記録の無い候補を先に試し、全部に記録があれば渡された順（段の順の先頭）に送る
    const open = rows.filter(r => !r.check.held);
    const pool = open.length ? open : rows;
    if (open.length) pool.sort((a, b) => pressure(a.check, b.check, now));
    const { tier, candidate, check } = pool[0];
    const at = skipped.findIndex(s => s.tier === tier && s.candidate === candidate);
    if (at >= 0) skipped.splice(at, 1);
    const { backend, model } = parseCandidate(candidate, { allowDefault: true });
    return { tier, backend, model, ...check };
  };
  const pickOpenSoft = () => {
    const open = soft.filter(s => !s.check.held);
    if (!open.length) return null;
    return pickSoft(open.filter(s => s.tier === open[0].tier));
  };
  for (const tier of order.slice(index)) {
    const target = inspect(tier, false);
    if (target) return { ok: true, routing: routing(target) };
  }
  const openSoft = pickOpenSoft();
  if (openSoft) return { ok: true, routing: routing(openSoft) };
  // 上の段に断られた記録のある候補しか無い: 下の段に記録の無い候補があれば先に試す。
  // 下の段の後回しの候補（quota_high など）は、今までどおりその段で選ぶ（さらに下の段へは降りない）
  for (const tier of order.slice(0, index).reverse()) {
    const before = soft.length;
    const target = inspect(tier, false);
    if (target) return { ok: true, routing: routing(target) };
    if (soft.slice(before).some(s => !s.check.held)) return { ok: true, routing: routing(pickOpenSoft()) };
  }
  if (soft.length) return { ok: true, routing: routing(pickSoft(soft.filter(s => s.tier === soft[0].tier))) };
  return { ok: false, routing: routing(null) };
}

const modelKnownInUsage = (entry, parsed) => {
  if (!entry || !parsed || parsed.model == null) return true;
  const acctMap = entry.accountModels?.[parsed.account ?? ''];
  if (acctMap) return acctMap[parsed.model] === true;
  return entry.models?.[parsed.model] === true;
};

/**
 * 候補ごとの今の状態（設定画面の段ごとの候補と、各候補の使用量）。settings の全段の候補を重複なく。
 * アカウントを持つ候補（scoped: アカウントを書いた候補・アカウントを登録したエージェントの候補）は、そのアカウントの行の使用量だけ
 * （account・accountLabel。ログイン中は ''）
 */
export function candidateStates({ settings, usage, now = Date.now(), blocked, endpoints = [], limitsOnly = false, allowedBackend = null }) {
  const order = levelOrder(settings);
  const ids = [...new Set(order.flatMap(level => settings.tiers[level] ?? []))];
  return ids.map(candidate => {
    const parsed = parseCandidate(candidate, { allowDefault: true });
    const check = checkCandidate(candidate, { usage, settings, now, blocked, endpoints, limitsOnly, allowedBackend });
    // 互換の接続先の候補: 使用量は読めない（windows は空）。画面は「使用量は読めない」と出す
    if (parsed?.endpoint) {
      return { candidate, backend: parsed.backend, model: parsed.model, account: null, endpoint: parsed.endpoint, endpointLabel: check.endpointLabel ?? null,
        tiers: order.filter(level => (settings.tiers[level] ?? []).includes(candidate)),
        usable: check.ok, deferred: Boolean(check.deferred), reason: check.reason ?? null, ...(check.detail ? { detail: check.detail } : {}),
        ...(check.until ? { until: new Date(check.until).toISOString() } : {}), checkedAt: null, windows: [] };
    }
    const entry = parsed ? usage?.[parsed.backend] : null;
    const scoped = Boolean(parsed) && (parsed.account != null || Array.isArray(entry?.accounts));
    const row = scoped ? entry?.accounts?.find(a => a.account === (parsed.account ?? '')) ?? null : null;
    const at = row && Object.hasOwn(row, 'checkedAt') ? row.checkedAt : entry?.checkedAt;
    return { candidate, backend: parsed?.backend ?? null, model: parsed?.model ?? null,
      ...(scoped ? { scoped: true, account: parsed.account ?? '', accountLabel: row?.label ?? null } : { account: check.ok ? check.account ?? null : null }),
      tiers: order.filter(level => (settings.tiers[level] ?? []).includes(candidate)),
      usable: check.ok, deferred: Boolean(check.deferred), reason: check.reason ?? null, ...(check.detail ? { detail: check.detail } : {}),
      // 一覧に見当たらない（注意だけ。使えるかは CLI が決めるので usable は変えない）
      ...(parsed?.model && entry?.available && !modelKnownInUsage(entry, parsed) ? { modelNotListed: true } : {}),
      ...(check.until ? { until: new Date(check.until).toISOString() } : {}),
      ...(check.window ? { window: check.window } : {}),
      ...(parsed && isFree(entry, parsed.model) ? { free: true } : {}),
      checkedAt: at ? new Date(at).toISOString() : null,
      windows: parsed && !isFree(entry, parsed.model) && (!scoped || row) ? windowsFor(parsed.backend, usageModel(entry, parsed), row ? row.windows : entry?.windows).map(w => brief(w, usedNow(w, now))) : [] };
  });
}

/** エージェント向けエラーの言語によらない行。画面もこの形を読む。 */
export function formatSkippedCandidates(skipped) {
  // until は上限で止まった枠の戻る見込み（ISO。Issue #111）。依頼元が「いつ頼み直せるか」を読めるように残す
  const reasonLine = s => `${s.reason}${s.detail ? ` (${s.detail})` : ''}${s.window?.usedPercent != null ? ` ${s.window.label ?? ''} ${s.window.usedPercent}%` : ''}${s.window?.pace != null ? ` pace ${s.window.pace}` : ''}${s.until ? ` until ${s.until}` : ''}`;
  return skipped.map(s => {
    const label = s.endpoint ? ` [${String(s.endpointLabel || s.endpoint).replace(/[\]\r\n]/g, ' ')}]`
      : s.account === undefined ? '' : ` [${String(s.accountLabel || (s.account === '' ? 'login' : 'account')).replace(/[\]\r\n]/g, ' ')}]`;
    return `- ${s.candidate}${label} (${s.tier}): ${reasonLine(s)}`;
  }).join('\n');
}

/**
 * 設定の検証で知らせること（今のモデル一覧に見当たらない候補・使えないバックエンド・登録に無いアカウント）。黙って消さない。
 * 一覧に無いことは注意で、振り分けは飛ばさない（使えるかは CLI が決める）。
 * 取り置きの usage[backend].models / accountModels は、一覧の id のほか行の resolvedModel に正確に一致する名前（claude-fable-5-2 など）も「ある」と数える
 */
export function settingsWarnings({ settings, usage }) {
  const out = [];
  for (const candidate of [...new Set(Object.values(settings.tiers ?? {}).flat())]) {
    const parsed = parseCandidate(candidate, { allowDefault: true });
    const entry = usage?.[parsed.backend];
    // 互換の接続先の候補は、エージェントが使えるかだけ（接続先の状態は候補の行に出す。モデルは接続先が決める）
    if (parsed.endpoint) { if (!entry?.available) out.push({ candidate, reason: 'unavailable' }); continue; }
    const missingAccount = Array.isArray(entry?.accounts) ? !entry.accounts.some(a => a.account === (parsed.account ?? '')) : Boolean(parsed.account);
    if (!entry?.available) out.push({ candidate, reason: 'unavailable' });
    else if (missingAccount) out.push({ candidate, reason: 'no_account' });
    else if (!modelKnownInUsage(entry, parsed)) out.push({ candidate, reason: 'model_unknown' });
  }
  return out;
}
