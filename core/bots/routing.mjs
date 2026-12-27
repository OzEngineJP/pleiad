import { candidateId, EFFORT_LEVELS, LEVEL_ID, parseCandidate, filterRoutingCandidates } from '../delegation-routing.mjs';
import { validContextLimit } from '../compaction-settings.mjs';
import { defaultMode, modeFor, modePosition, resolveDelegatedMode } from '../modes.mjs';

/** bot の保存したモードを、別の候補（child）のモードへ写す。保存値は modeFor で今の語彙に直してから比べる（'' は既定、語彙に無い値は控えめなもの） */
export function resolveBotRoutingMode(stored, parent, child) {
  const parentModes = parent?.modes();
  const childModes = child?.modes();
  if (!parentModes || !childModes) return null;
  const mode = modeFor(parentModes, stored);
  if (!parentModes[mode]) return null;
  if (parent.id === child.id) return mode;
  const decision = resolveDelegatedMode({ parentMode: mode, parentModes, childModes });
  if (!decision.mode || decision.escalation) return null;
  if (modePosition(parentModes[mode]).enforced && !modePosition(childModes[decision.mode]).enforced) return null;
  return decision.mode;
}

export function botRoutingDefaults(bot) {
  const id = 'level_1';
  const candidate = candidateId(bot.backend, bot.model || null, bot.account, bot.endpoint);
  return {
    levels: [{ id, name: '' }], tiers: { [id]: [candidate] },
    efforts: { [id]: bot.effort ? { [candidate]: bot.effort } : {} },
  };
}

export const botRoutingSettings = bot => bot.routing ?? botRoutingDefaults(bot);

/**
 * 作ったときに入る仮の候補（エージェントの既定のモデル・ログイン中のアカウント）の id。人が選んだものではない。
 * 候補を一度でも保存した・作るときにモデル・アカウント・接続先を決めた bot は null
 */
export const botRoutingPlaceholder = bot => bot.routing || bot.model || bot.account || bot.endpoint ? null : candidateId(bot.backend, null);
export const botCandidates = settings => settings.levels.flatMap(({ id }) => settings.tiers[id] ?? []);

/** ホスト専用の動かし方を、そのホストで動かせる候補に合わせる。backend・model・アカウント・接続先・強さは、選び直した先頭の候補と揃える */
export function fitBotRunToHost(run, { allowedBackend, fallbackCandidates, backendOf }) {
  const modeOf = (from, to, stored) => {
    if (from === to) return stored;
    const child = backendOf(to);
    const childModes = child?.modes();
    if (stored && childModes?.[stored]) return stored;
    return resolveBotRoutingMode(stored, backendOf(from), child) ?? (child ? defaultMode(childModes) : stored);
  };
  const applyCandidate = (base, settings) => {
    const candidate = botCandidates(settings)[0];
    const first = candidate ? parseCandidate(candidate, { allowDefault: true }) : null;
    if (!first) return base;
    const level = settings.levels.find(({ id }) => (settings.tiers[id] ?? []).length)?.id;
    return { ...base, routing: settings, backend: first.backend, model: first.model ?? '', account: first.account ?? '', endpoint: first.endpoint ?? '',
      effort: settings.efforts[level]?.[candidate] ?? settings.efforts[level]?.['*'] ?? '', mode: modeOf(base.backend, first.backend, base.mode) };
  };
  if (run.routing) {
    const settings = filterRoutingCandidates(run.routing, allowedBackend, fallbackCandidates, { keepEmpty: true });
    const changed = Object.entries(run.routing.tiers ?? {}).some(([tier, candidates]) => JSON.stringify(candidates ?? []) !== JSON.stringify(settings.tiers[tier] ?? []));
    return changed ? applyCandidate(run, settings) : run;
  }
  if (allowedBackend(run.backend)) return run;
  const fallback = fallbackCandidates.map(id => parseCandidate(id, { allowDefault: true })).find(Boolean);
  return fallback ? { ...run, backend: fallback.backend, model: fallback.model ?? '', account: fallback.account ?? '', endpoint: fallback.endpoint ?? '', effort: '', mode: modeOf(run.backend, fallback.backend, run.mode) } : run;
}

export function updateBotRouting(bot, patch) {
  const next = { ...bot, ...patch };
  if (!bot.routing || !['backend', 'model', 'effort', 'account', 'endpoint'].some(key => next[key] !== bot[key])) return next;
  const routing = structuredClone(bot.routing);
  const level = routing.levels.find(({ id }) => routing.tiers[id].length).id;
  const previous = routing.tiers[level][0];
  const replacement = candidateId(next.backend, next.model || null, next.account, next.endpoint);
  const alternatives = routing.tiers[level].slice(1).filter(id => id !== replacement);
  routing.tiers[level] = [replacement, ...alternatives];
  delete routing.efforts[level][previous];
  routing.efforts[level][replacement] = next.effort || '';
  // 候補ごとの線も、先頭の候補の入れ替えに付いていく（入れ替えた先に前の線を引き継ぐ）
  if (routing.contexts?.[level] && Object.hasOwn(routing.contexts[level], previous)) {
    const value = routing.contexts[level][previous];
    delete routing.contexts[level][previous];
    if (!Object.hasOwn(routing.contexts[level], replacement)) routing.contexts[level][replacement] = value;
  }
  return { ...next, routing };
}

/** bot の候補（level の順で最初に見つかったもの）に選んである自動圧縮の線。選んでいなければ null（bot の既定の線に従う） */
export function botCandidateContext(settings, candidate) {
  for (const { id } of settings?.levels ?? []) {
    const v = settings.contexts?.[id]?.[candidate];
    if (validContextLimit(v)) return v;
  }
  return null;
}

export function validateBotRouting(input) {
  if (!Array.isArray(input?.levels) || !input.levels.length || input.levels.length > 10) return null;
  const levels = [], tiers = {}, efforts = {}, contexts = {};
  const seen = new Set();
  for (const level of input.levels) {
    const id = level?.id;
    if (typeof id !== 'string' || !LEVEL_ID.test(id) || Object.hasOwn(Object.prototype, id) || seen.has(id)
      || typeof level.name !== 'string' || level.name.length > 80) return null;
    const candidates = input.tiers?.[id] ?? [];
    if (!Array.isArray(candidates) || candidates.length > 20 || new Set(candidates).size !== candidates.length
      || candidates.some(c => !parseCandidate(c, { allowDefault: true }))) return null;
    const strength = Object.entries(input.efforts?.[id] ?? {}).filter(([key]) => key === '*' || candidates.includes(key));
    if (strength.some(([, value]) => value !== '' && !EFFORT_LEVELS.includes(value))) return null;
    const limits = Object.entries(input.contexts?.[id] ?? {}).filter(([key]) => candidates.includes(key));
    if (limits.some(([, value]) => !validContextLimit(value))) return null;
    levels.push({ id, name: level.name });
    seen.add(id);
    tiers[id] = [...candidates];
    efforts[id] = Object.fromEntries(strength);
    if (limits.length) contexts[id] = Object.fromEntries(limits);
  }
  return Object.values(tiers).some(list => list.length) ? { levels, tiers, efforts, ...(Object.keys(contexts).length ? { contexts } : {}) } : null;
}
