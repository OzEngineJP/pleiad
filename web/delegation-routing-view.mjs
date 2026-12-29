// 委譲先の自動選択の記録（routing）の見せ方（docs/specs/host.md）。
//
// - 委譲カードの 1 行の理由（routingLine）と、開いたときの内訳（routingDetail）
// - 内訳の「別の候補でやり直す」の面（retryPanel）。候補は設定 › 委譲と同じ delegationRouting の candidates から
//
// 文を組み立てる関数は DOM を触らない（tests/unit/delegation-routing-view.mjs から直接呼ぶ）。
// モデル・エージェントの名前とロゴは client.mjs から names / logo で受け取る（語彙はそちらが持っている）。
import { el } from './dom.mjs';
import { t, fmt } from './i18n.mjs';

// i18n-dynamic: routing.kind.
// i18n-dynamic: routing.difficulty.
// i18n-dynamic: routing.tier.
// i18n-dynamic: routing.tierShort.
// i18n-dynamic: routing.judge.
// i18n-dynamic: routing.signal.
// i18n-dynamic: routing.fallback.
// i18n-dynamic: routing.skip.
const known = (prefix, value) => {
  const key = `${prefix}.${value}`;
  const text = t(key);
  return text === key ? String(value ?? '') : text;
};
// kind の見せ方は name（設定の作業の種類の名前。新しい記録に乗る routing.kindName）→ 辞書 → id
export const kindText = (kind, name = null) => name || known('routing.kind', kind);
export const difficultyText = d => known('routing.difficulty', d);
// レベル（旧「段」）の見せ方は name（設定のレベルの名前。新しい記録に乗る routing.tierName / baseTierName）→ 辞書 → id
export const tierText = (tier, name = null) => name || known('routing.tier', tier);
/** 記録のレベルの見せ方（routing.tierName は新しい記録、無い古い記録は辞書→id） */
export const recordTierText = (routing, key = 'tier') => tierText(routing?.[key], routing?.[`${key}Name`] ?? null);
export const judgeText = judge => known('routing.judge', judge);
export const signalText = signal => known('routing.signal', signal);
// i18n-dynamic: routing.unavailable.
/** 飛ばした理由。「使えない」は中身（detail: disabled・not_installed・no_token）が分かれば添える */
export const skipText = (reason, detail) => (reason === 'unavailable' && unavailableText(detail)
  ? t('routing.skipWithDetail', { reason: known('routing.skip', reason), detail: unavailableText(detail) })
  : known('routing.skip', reason));
/** 使えない理由の中身だけ（「認証情報なし」。知らない理由は空） */
export function unavailableText(detail) {
  const key = `routing.unavailable.${detail}`;
  return detail && t(key) !== key ? t(key) : '';
}
/** モデルを使えなかった理由（no_key・http_503 …） */
export function fallbackText(code) {
  const http = /^http_(\d+)$/.exec(String(code ?? ''));
  return http ? t('routing.fallback.http', { status: http[1] }) : known('routing.fallback', code);
}

/** 自動で選んだ記録か（固定・人が選び直したものは違う） */
export const isAutoRouting = routing => routing?.mode === 'auto';

/**
 * 候補の id（backend:model・backend@account:model）を分ける。model に : や @ が入っても最初の : で分ける。
 * account はアカウントを書いた候補だけ（書かない候補はログイン中のアカウントか、アカウントを持たないエージェント）。
 * @ の後が ep- で始まる候補は互換の接続先の候補で、account ではなく endpoint に入れる（backend@ep-…:model）
 */
export function splitCandidate(id) {
  const s = String(id ?? '');
  const at = s.indexOf(':');
  if (at <= 0) return { backend: s, model: '' };
  const head = s.slice(0, at), mark = head.indexOf('@');
  if (mark <= 0) return { backend: head, model: s.slice(at + 1) };
  const scope = head.slice(mark + 1);
  return scope.startsWith('ep-') ? { backend: head.slice(0, mark), model: s.slice(at + 1), endpoint: scope }
    : { backend: head.slice(0, mark), model: s.slice(at + 1), account: scope };
}

const percent = v => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null);

// 有効でないエージェント（語彙を読めない）の名前。固有名なので訳さない
const BACKEND_NAMES = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', opencode: 'OpenCode', devin: 'Devin CLI', copilot: 'Copilot CLI', grok: 'Grok Build' };
const CLAUDE_ALIASES = { opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku', fable: 'Fable' };
/** 名前が語彙から引けなかったときの補い（エージェントの id・Claude の系統名） */
export function fallbackName(kind, backend, text) {
  if (kind === 'backend') return !text || text === backend ? BACKEND_NAMES[backend] ?? text ?? '' : text;
  return backend === 'claude' && CLAUDE_ALIASES[text] ? CLAUDE_ALIASES[text] : text;
}
const defaultNames = { backend: id => id ?? '', model: (_backend, model) => model ?? '' };
/** 「Codex gpt-6-sol」。互換の接続先で走ったものは「Claude Code z-ai/glm-4.6 · OpenRouter」。names は { backend(id), model(backend, model) } */
export function targetText(target, names = defaultNames) {
  if (!target) return '';
  const model = target.endpoint ? target.model : names.model(target.backend, target.model, target.account ?? '');
  const base = [names.backend(target.backend), model].filter(Boolean).join(' ');
  const where = target.endpoint ? target.endpointLabel || target.endpoint : target.accountLabel;
  return where ? [base, where].join(t('routing.line.join')) : base;
}
const accountName = row => row.accountLabel || (row.account === '' ? t('routing.detail.loginAccount') : row.account ?? '');

/** 上限で止まって飛ばした候補の戻る見込み（Date）。無い・読めなければ null */
function untilOf(skipped) {
  const until = ['retry_waiting', 'recently_limited', 'model_rejected'].includes(skipped.reason) && skipped.until ? new Date(skipped.until) : null;
  return until && Number.isFinite(until.getTime()) ? until : null;
}

/** 飛ばした候補の一言（「Sonnet は週次 73% で飛ばした」） */
export function skippedPhrase(skipped, names = defaultNames) {
  const { backend, model, account, endpoint } = splitCandidate(skipped.candidate);
  // 互換の接続先の候補は「z-ai/glm-4.6 · OpenRouter」
  const where = endpoint || skipped.endpoint ? [skipped.endpointLabel || skipped.endpoint || endpoint] : skipped.account !== undefined ? [accountName(skipped)] : [];
  const name = [(endpoint ? model : names.model(backend, model, skipped.account ?? account ?? '')) || model, ...where].filter(Boolean).join(t('routing.line.join'));
  const w = skipped.window;
  if (skipped.reason === 'pace_high' && w?.pace != null) return t('routing.line.skippedPace', { name, window: w.label ?? '', pace: w.pace });
  if (['quota_high', 'pace_unknown'].includes(skipped.reason) && percent(w?.usedPercent) != null)
    return t('routing.line.skippedWindow', { name, window: w.label ?? '', percent: percent(w.usedPercent) });
  // 上限で止まった枠は、いつまで飛ばすかを添える（日次・週次が 0% でも止まっていることがある。Issue #111）
  const until = untilOf(skipped);
  if (until) return t('routing.line.skippedUntil', { name, reason: skipText(skipped.reason), time: fmt.time(until) });
  return t('routing.line.skippedReason', { name, reason: skipText(skipped.reason) });
}

/**
 * 委譲カードの 1 行の理由（「実装・中 → Codex gpt-6-sol · Sonnet は週次 73% で飛ばした」）。飛ばした候補は最初の 1 つだけ。
 * 自動でない委譲（依頼元が委譲先を書いた）は難しさを判定していないので「種類 → 委譲先」だけ（「実装 → Codex」）
 */
export function routingLine(routing, names = defaultNames) {
  if (!routing?.target) return '';
  // 依頼元が子の設定を替えた。行き先は新しい委譲先、元の委譲先を添える
  const changed = routing.changed?.from ? [t('routing.line.changedByParent', { from: targetText(routing.changed.from, names) })] : [];
  if (!isAutoRouting(routing)) {
    const head = t('routing.line.pinned', { kind: kindText(routing.kind, routing.kindName), target: targetText(routing.target, names) });
    return [head, ...(routing.selectedWithLowHeadroom ? [lowHeadroomText(routing.selectedWithLowHeadroom)] : []), ...changed].join(t('routing.line.join'));
  }
  const head = t(routing.fallback === 'same_level' ? 'routing.line.pinned' : 'routing.line.head', { kind: kindText(routing.kind, routing.kindName), difficulty: difficultyText(routing.difficulty), target: targetText(routing.target, names) });
  if (changed.length) return [head, ...changed].join(t('routing.line.join'));
  const notes = [];
  const low = routing.selectedWithLowHeadroom;
  if (low) notes.push(lowHeadroomText(low));
  if (routing.baseTier && routing.tier && tierBelow(routing.tier, routing.baseTier, routing.tierIndex, routing.baseTierIndex))
    notes.push(t('routing.line.selectedLower'));
  const first = Array.isArray(routing.skipped) ? routing.skipped[0] : null;
  if (first && !low && !notes.length) notes.push(skippedPhrase(first, names));
  return [head, ...notes].join(t('routing.line.join'));
}
function lowHeadroomText(low) {
  return low.reason === 'quota_high' && percent(low.window?.usedPercent) != null
    ? t('routing.line.selectedHigh', { window: low.window.label ?? '', percent: percent(low.window.usedPercent), avoidPercent: low.avoidPercent })
    : t('routing.line.selectedLow', { reason: skipText(low.reason) });
}

/** 難しさを決めたモデルの一行（どのモデルの答えを使ったか・使えなかった理由） */
export function judgeLine(routing) {
  if (!routing) return '';
  if (routing.judge === 'parent') return t('routing.detail.judgeParent');
  if (routing.fallback === 'same_level') return t('routing.detail.judgeSameLevel');
  if (!routing.judge || routing.judge === 'none') {
    return !routing.fallback || routing.fallback === 'judge_none' ? t('routing.detail.judgeNone')
      : t('routing.detail.judgeUnavailable', { reason: fallbackText(routing.fallback) });
  }
  if (routing.escalated) return t('routing.detail.judgeEscalated', { judge: judgeText(routing.judge) });
  // もう一方のモデルに落ちた（fallback は最初に選んだモデルの失敗の理由）
  if (routing.fallback) return t('routing.detail.judgeFailed', { judge: judgeText(routing.judge),
    first: judgeText(routing.judge === 'jev' ? 'qwen' : 'jev'), reason: fallbackText(routing.fallback) });
  return judgeText(routing.judge);
}

/** はいだった手がかりの名前 */
export function yesSignals(routing) {
  return Object.entries(routing?.signals ?? {}).filter(([, v]) => v === true).map(([k]) => signalText(k));
}

/** レベルの前後（弱い方が小さい index）。記録に index が無い古いものは、旧「段」の順で読み替える */
const LEGACY_TIER_ORDER = ['t1', 't2', 't3', 't4'];
const tierBelow = (tier, base, tierIndex, baseIndex) =>
  tierIndex != null && baseIndex != null ? tierIndex < baseIndex : LEGACY_TIER_ORDER.indexOf(tier) < LEGACY_TIER_ORDER.indexOf(base);

/** レベルの一言。表のレベルから上げたときはそれも */
// i18n-dynamic: routing.detail.tierRaised
// i18n-dynamic: routing.detail.tierLowered
export function tierLine(routing) {
  if (!routing?.tier) return '';
  if (routing.baseTier && routing.baseTier !== routing.tier) {
    const lower = tierBelow(routing.tier, routing.baseTier, routing.tierIndex, routing.baseTierIndex);
    return t(lower ? 'routing.detail.tierLowered' : 'routing.detail.tierRaised', { tier: recordTierText(routing), base: recordTierText(routing, 'baseTier') });
  }
  return recordTierText(routing);
}

/**
 * 子の思考の強さの一言（「medium · 段 3 の既定」。内訳の「思考の強さ」と、使った候補の行の右）。
 * 由来は routing.effortSource（tier・override・conversation・model・none・parent）。モデルが持たない強さに合わせたときは
 * その旨（effortAsked）を添える。振り分けが強さを決める前の記録（由来が無い）は、強さが分かればその値だけ、無ければ空
 */
// i18n-dynamic: routing.detail.effortLine.
export function effortLine(routing) {
  const effort = routing?.target?.effort ?? null;
  const key = routing?.effortSource;
  if (!key) return effort ?? '';
  const line = (name, vars = {}) => t(`routing.detail.effortLine.${name}`, { value: effort ?? '', ...vars });
  const main = key === 'tier' ? line('tier', { tier: tierText(routing.effortTier ?? routing.tier, routing.effortTierName ?? (routing.effortTier ? null : routing.tierName)) })
    : key === 'override' ? line('override')
    : key === 'conversation' ? (effort ? line('conversation') : line('conversationUnset'))
    : key === 'model' ? line('model')
    : key === 'none' ? line('none')
    : key === 'parent' ? (effort ? line('parent') : line('conversationUnset')) : '';
  return main && routing.effortAsked && effort ? [main, line('adjusted', { asked: routing.effortAsked })].join(t('routing.line.join')) : main;
}

/**
 * 子の自動圧縮の閾値の一言（「171k（固定 71k + 空き 100k） · 固定は直近の子の値」。内訳の「圧縮の閾値」）。
 * compaction はタスクの記録の { threshold, base, source, headroom }（最後に走った子のターンで使ったもの）。無ければ空
 */
// i18n-dynamic: routing.detail.compactionLine.
export function compactionLine(compaction) {
  if (!Number.isFinite(compaction?.threshold) || !Number.isFinite(compaction.base) || !Number.isFinite(compaction.headroom)) return '';
  const k = n => `${Math.round(n / 1000)}k`;
  const value = t('routing.detail.compactionLine.value', { threshold: k(compaction.threshold), base: k(compaction.base), headroom: k(compaction.headroom) });
  const source = ['own', 'same', 'default'].includes(compaction.source) ? t(`routing.detail.compactionLine.${compaction.source}`) : '';
  return source ? [value, source].join(t('routing.line.join')) : value;
}

/**
 * やり直しに出す候補。今使えるもので、元の委譲先（エージェント・モデル・アカウント）を除く。元の段から上へ、次に下の段の順（段の中は設定の順）。
 * candidates は delegationRouting の candidates（候補はアカウント 1 つの単位）、tiers は段の並び
 */
export function retryCandidates(candidates, routing, tiers = ['t1', 't2', 't3', 't4']) {
  const from = routing?.target ?? null;
  const at = Math.max(0, tiers.indexOf(routing?.tier ?? routing?.baseTier));
  const order = [...tiers.slice(at), ...tiers.slice(0, at).reverse()];
  const rank = c => Math.min(...(c.tiers ?? []).map(tier => order.indexOf(tier)).filter(i => i >= 0), order.length);
  const isFrom = c => Boolean(from) && c.backend === from.backend && c.model === from.model && (c.account ?? null) === (from.account ?? null)
    && (c.endpoint ?? null) === (from.endpoint ?? null);
  return (candidates ?? []).filter(c => c.usable && !isFrom(c))
    .map((c, i) => ({ c, i, r: rank(c) })).sort((a, b) => a.r - b.r || a.i - b.i).map(x => x.c);
}

/** 使用量の一行（「週次 11% · 5時間 45%」）。アカウントを持つ候補は、そのアカウントの枠だけが届く */
export function usageSummary(state) {
  return (state?.windows ?? []).filter(w => percent(w.usedPercent) != null).map(w => `${w.label ?? ''} ${percent(w.usedPercent)}%`).join(t('routing.line.join'));
}

// ---------------------------------------------------------------- 自動の振り分けの失敗

/**
 * 使える委譲先が無かった pleiad_delegate のエラー文（エージェント向け。core/server.mjs の routeDelegation）を読む。
 * 文は会話の言語だが、種類・難しさの値と候補の行（`- backend:model (t2): reason (detail) 週次 84% pace 1.4`）は言語によらない。
 * 当たらなければ null。{ kind, difficulty, skipped: [{ candidate, tier, reason, detail?, window?: { label, usedPercent, pace? } }] }
 */
export function parseRoutingFailure(text) {
  const s = String(text ?? '');
  const head = /(?:kind|種類) ([a-z_]+)[,、]\s*(?:difficulty|難しさ) (low|mid|high)/.exec(s);
  if (!head) return null;
  const skipped = [];
  for (const line of s.split(/\r?\n/)) {
    const account = /^  account (.*?): ([a-z_]+)(?: \(([a-z_]+)\))?(?: (.*?) (\d+(?:\.\d+)?)%)?(?: pace (\d+(?:\.\d+)?))?\s*$/.exec(line);
    if (account && skipped.length) {
      const [, label, reason, detail, windowLabel, used, pace] = account;
      const window = used != null || pace != null ? { label: windowLabel ?? '', ...(used != null ? { usedPercent: Number(used) } : {}), ...(pace != null ? { pace: Number(pace) } : {}) } : null;
      (skipped.at(-1).accounts ??= []).push({ label, reason, ...(detail ? { detail } : {}), ...(window ? { window } : {}) });
      continue;
    }
    const m = /^- ([a-z]+(?:@[A-Za-z0-9_-]+)?:\S+)(?: \[([^\]]+)\])? \(([^)]+)\): ([a-z_]+)(?: \(([a-z_]+)\))?(?: (.*?) (\d+(?:\.\d+)?)%)?(?: pace (\d+(?:\.\d+)?))?(?: until (\S+))?\s*$/.exec(line);
    if (!m) continue;
    const [, candidate, scopeLabel, tier, reason, detail, label, used, pace, until] = m;
    const window = used != null || pace != null ? { label: label ?? '', ...(used != null ? { usedPercent: Number(used) } : {}), ...(pace != null ? { pace: Number(pace) } : {}) } : null;
    // [ ] の中は、アカウントの候補ならアカウントの見出し、互換の接続先の候補なら接続先の名前
    const endpoint = splitCandidate(candidate).endpoint;
    skipped.push({ candidate, ...(scopeLabel ? endpoint ? { endpoint, endpointLabel: scopeLabel } : { accountLabel: scopeLabel } : {}), tier, reason, ...(detail ? { detail } : {}), ...(window ? { window } : {}), ...(until ? { until } : {}) });
  }
  return { kind: head[1], difficulty: head[2], skipped };
}

// 直せば通るもの（設定）を先に、待てば戻るもの（使用量）を後に
const FAILURE_ORDER = ['unavailable', 'model_unknown', 'model_rejected', 'quota_full', 'recently_limited', 'retry_waiting', 'quota_high', 'pace_high', 'pace_unknown', 'usage_stale', 'usage_unknown'];
/** 飛ばした候補を理由ごとにまとめる。[{ reason, items }]（理由の順は FAILURE_ORDER、知らない理由は後ろ） */
export function groupSkipped(skipped) {
  const groups = new Map();
  for (const s of skipped ?? []) groups.set(s.reason, [...(groups.get(s.reason) ?? []), s]);
  const rank = r => { const i = FAILURE_ORDER.indexOf(r); return i < 0 ? FAILURE_ORDER.length : i; };
  return [...groups].sort((a, b) => rank(a[0]) - rank(b[0])).map(([reason, items]) => ({ reason, items }));
}

/** まとめた行の中身。使えない・使用量が分からない等はエージェントごとの件数、使用量・ペースは候補ごとの値 */
export function groupText({ reason, items }, names = defaultNames) {
  const join = t('routing.line.join');
  if (['quota_full', 'quota_high', 'pace_high', 'pace_unknown'].includes(reason)) {
    return items.map(s => {
      const { backend, model, account, endpoint } = splitCandidate(s.candidate);
      const name = [(endpoint ? model : names.model(backend, model, s.account ?? account ?? '')) || model, s.endpointLabel ?? s.accountLabel].filter(Boolean).join(join);
      const w = s.window;
      if (reason === 'pace_high' && w?.pace != null) return t('routing.failure.pace', { name, window: w.label ?? '', pace: w.pace });
      if (percent(w?.usedPercent) != null) return t('routing.failure.percent', { name, window: w.label ?? '', percent: percent(w.usedPercent) });
      return name;
    }).join(join);
  }
  const byBackend = new Map();
  for (const s of items) {
    const { backend } = splitCandidate(s.candidate);
    const scope = s.endpointLabel ?? s.accountLabel;
    if (scope) {
      byBackend.set(`${backend}:${scope}`, { name: `${names.backend(backend)}${join}${scope}`, ids: new Set([s.candidate]), details: new Set(s.detail ? [s.detail] : []) });
      continue;
    }
    // 同じ候補が複数の段に並んでいても 1 つと数える
    const row = byBackend.get(backend) ?? { ids: new Set(), details: new Set() };
    row.ids.add(s.candidate);
    if (s.detail) row.details.add(s.detail);
    byBackend.set(backend, row);
  }
  return [...byBackend].map(([backend, { name: accountNameText, ids, details }]) => {
    const name = accountNameText ?? t('routing.failure.count', { name: names.backend(backend), n: ids.size });
    // 使えない理由がエージェントの中で 1 つに決まれば添える（「Codex 2（入っていない）」）
    const [only] = details;
    return details.size === 1 && reason === 'unavailable' ? t('routing.failure.withDetail', { text: name, detail: t(`routing.unavailable.${only}`) }) : name;
  }).join(join);
}

/**
 * 失敗した自動の委譲のカードに足す部品。開かなくても見える、理由ごとにまとめた行と、
 * 候補ごとの一覧の折りたたみ。open(reason) は直す場所を開く口を返す（{ label, run } か null）
 */
export function routingFailureView(failure, { names = defaultNames, open = () => null } = {}) {
  const groups = groupSkipped(failure.skipped).map(group => ({
    id: group.reason, title: skipText(group.reason), description: groupText(group, names), action: open(group.reason),
  }));
  const candidates = failure.skipped.map(s => {
    const { backend, model, account, endpoint } = splitCandidate(s.candidate);
    const w = s.window;
    const reason = skipText(s.reason, s.detail) + (w?.pace != null && s.reason === 'pace_high' ? `${t('routing.line.join')}${w.label ?? ''} ${t('routing.detail.pace', { pace: w.pace })}`
      : percent(w?.usedPercent) != null ? `${t('routing.line.join')}${w.label ?? ''} ${percent(w.usedPercent)}%` : '')
      + (untilOf(s) ? `${t('routing.line.join')}${t('routing.detail.until', { time: fmt.time(untilOf(s)) })}` : '');
    const name = [(endpoint ? model : names.model(backend, model, s.account ?? account ?? '')) || model,
      names.backend(backend), s.endpointLabel ?? s.accountLabel].filter(Boolean).join(t('routing.line.join'));
    const accounts = (s.accounts ?? []).map(a => {
      const name = a.label || a.account || t('routing.detail.loginAccount');
      const percentText = percent(a.window?.usedPercent);
      return `${t('routing.detail.account', { name })}${t('routing.line.join')}${skipText(a.reason, a.detail)}${percentText == null ? '' : ` ${a.window.label ?? ''} ${percentText}%`}`;
    });
    return { id: s.candidate, tier: tierText(s.tier), name, reason, accounts };
  });
  return { groups, candidates, title: t('routing.failure.tried', { count: candidates.length }),
    empty: candidates.length ? '' : t('routing.failure.noCandidates') };
}

// ---------------------------------------------------------------- DOM

/** 使用量の行（枠の名前・棒・率）。使用量の札の面と同じ部品（web/usage.css の .usage-rows） */
export function usageRows(windows, { avoidPercent = 80 } = {}) {
  const rows = el('div', 'usage-rows rt-usage');
  for (const w of windows ?? []) {
    const p = percent(w.usedPercent);
    const high = p != null && (p >= 100 || (w.minutes !== 300 && p >= avoidPercent)) ? ' high' : '';
    const label = el('span', 'wl', w.label ?? '');
    label.title = w.label ?? '';
    rows.append(label);
    const bar = el('span', 'usage-bar' + high);
    const fill = el('i');
    fill.style.width = `${Math.max(0, Math.min(100, p ?? 0))}%`;
    bar.append(fill);
    rows.append(bar, el('span', 'v' + high, p == null ? '—' : `${p}%`));
  }
  return rows;
}

function fact(label, value) {
  const row = el('div');
  row.append(el('dt', null, label), el('dd', null, value));
  return row;
}

/** 候補 1 つ（使った・飛ばした）。n は試した順 */
function candidateData({ n, backend, model, used, skipped, account, accountLabel, endpoint = null, endpointLabel = null, windows, usageAt, effort = null }, names) {
  const modelAccount = account ?? (skipped ? splitCandidate(skipped.candidate).account : undefined) ?? '';
  const where = endpoint ? [endpointLabel || endpoint] : account !== undefined ? [accountName({ account, accountLabel })] : [];
  const name = [(endpoint ? model : names.model(backend, model, modelAccount)) || model, ...where].filter(Boolean).join(t('routing.line.join'));
  const state = used ? (effort ? t('routing.detail.usedWith', { effort }) : t('routing.detail.used')) : t('routing.detail.skipped', { reason: skipText(skipped.reason, skipped.detail) });
  const notes = [];
  // 互換の接続先は使用量を読めない（使った候補にだけ添える。飛ばした候補は理由が先に立つ）
  if (endpoint && used) notes.push(t('routing.settings.endpointNoUsage'));
  if (skipped?.window?.pace != null) notes.push(t('routing.detail.pace', { pace: skipped.window.pace }));
  for (const a of skipped?.accounts ?? []) {
    const name = a.account === '' ? t('routing.detail.loginAccount') : a.label || a.account;
    const w = a.window && percent(a.window.usedPercent) != null ? ` ${a.window.label ?? ''} ${percent(a.window.usedPercent)}%` : '';
    notes.push(`${t('routing.detail.account', { name })} · ${skipText(a.reason, a.detail)}${w}`);
  }
  // 取得時刻は上の「使用量の取得」と違うときだけ（古くて飛ばした候補など）
  if (skipped?.checkedAt && skipped.checkedAt !== usageAt) notes.push(`${t('routing.detail.usageAt')} ${fmt.dateTime(skipped.checkedAt)}`);
  return { index: n, used, name, state, notes,
    backend, endpoint, windows };

}

/**
 * 委譲カードを開いたときの内訳。種類・難しさ・段・難しさを決めたモデル・はいだった手がかり・使用量の取得時刻と、試した候補を順に。
 * opts: { names, logo(backend), onRetry?(root), compaction? } onRetry が無ければ「別の候補でやり直す」を出さない。
 * compaction は子の自動圧縮の閾値と内訳（compactionLine）。無ければ出さない
 */
const routeFact = (label, value) => ({ label, value });

export function routingFacts(routing, { names = defaultNames, compaction = null } = {}) {
  const facts = [];
  const yes = yesSignals(routing);
  facts.push(routeFact(t('routing.detail.kind'), kindText(routing.kind, routing.kindName)));
  if (routing.fallback !== 'same_level') facts.push(routeFact(t('routing.detail.difficulty'), difficultyText(routing.difficulty)));
  facts.push(routeFact(t('routing.detail.tier'), tierLine(routing)), routeFact(t('routing.detail.judge'), judgeLine(routing)));
  if (routing.fallback !== 'same_level') facts.push(routeFact(t('routing.detail.signals'), yes.length ? fmt.list(yes) : t('routing.detail.noSignals')));
  const effort = effortLine(routing);
  if (effort) facts.push(routeFact(t('routing.detail.effort'), effort));
  const threshold = compactionLine(compaction);
  if (threshold) facts.push(routeFact(t('routing.detail.compaction'), threshold));
  if (routing.usageAt) facts.push(routeFact(t('routing.detail.usageAt'), fmt.dateTime(routing.usageAt)));
  const candidates = [];
  let n = 0;
  for (const s of Array.isArray(routing.skipped) ? routing.skipped : []) {
    const { backend, model, endpoint } = splitCandidate(s.candidate);
    candidates.push(candidateData({ n: ++n, backend, model, used: false, skipped: s, account: endpoint ? undefined : s.account, accountLabel: s.accountLabel,
      endpoint: endpoint ?? s.endpoint ?? null, endpointLabel: s.endpointLabel ?? null,
      usageAt: routing.usageAt, windows: s.windows ?? (s.window && percent(s.window.usedPercent) != null ? [s.window] : []) }, names));
  }
  const target = routing.target;
  if (target) candidates.push(candidateData({ n: ++n, backend: target.backend, model: target.model, used: true,
    account: !target.endpoint && (target.accountLabel || target.account) ? target.account : undefined, accountLabel: target.accountLabel,
    endpoint: target.endpoint ?? null, endpointLabel: target.endpointLabel ?? null,
    windows: routing.targetWindows ?? [], effort: target.effort ?? null }, names));
  return { facts, candidates };
}

export function routingDetail(routing, { names, logo = () => el('span'), onRetry, compaction, showCandidates } = {}) {
  const { facts, candidates } = routingFacts(routing, { names, compaction });
  const root = routeDetail(facts);
  const list = el('div', 'rt-cands');
  root.append(list);
  if (candidates.length) showCandidates?.(list, candidates.map(({ backend, endpoint, windows, ...item }) => ({
    ...item,
    icon: endpoint ? el('span', 'row-be compat-mark', '◇') : logo(backend),
    usage: windows?.length ? usageRows(windows) : undefined,
  })));
  appendRetry(root, onRetry);
  return root;
}

function routeDetail(rows) {
  const root = el('div', 'rt-detail');
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', t('routing.detail.label'));
  const facts = el('dl', 'rt-facts');
  facts.append(...rows.map(({ label, value }) => fact(label, value)));
  root.append(facts);
  return root;
}

function appendRetry(root, onRetry) {
  root.append(el('div', 'rt-retried'));
  if (onRetry) {
    const actions = el('div', 'rt-actions');
    root.append(actions);
    onRetry(actions);
  }
}

/**
 * 自動でない委譲を開いたときの内訳。種類・委譲先（依頼元が指定）・承認モード・作業場所の格子だけ。
 * 難しさを決めたモデル・候補は出さない。やり直しは自動と同じ操作。mode は表示名、cwd は子の作業場所（分からなければ出さない）、
 * compaction は子の自動圧縮の閾値と内訳（compactionLine。無ければ出さない）
 */
export function pinnedFacts(routing, { names = defaultNames, mode = '', cwd = '', compaction = null } = {}) {
  const facts = [];
  const target = targetText(routing?.target, names);
  facts.push(routeFact(t('routing.detail.kind'), kindText(routing?.kind)),
    routeFact(t('routing.detail.target'), routing?.changed ? t('routing.detail.targetChanged', { target }) : routing?.mode === 'pinned' ? t('routing.detail.targetPinned', { target }) : target));
  if (mode) facts.push(routeFact(t('routing.detail.mode'), mode));
  const effort = effortLine(routing);
  if (effort) facts.push(routeFact(t('routing.detail.effort'), effort));
  const threshold = compactionLine(compaction);
  if (threshold) facts.push(routeFact(t('routing.detail.compaction'), threshold));
  if (cwd) facts.push(routeFact(t('routing.detail.cwd'), cwd));
  return { facts, candidates: [] };
}

export function pinnedDetail(routing, { onRetry, ...options } = {}) {
  const root = routeDetail(pinnedFacts(routing, options).facts);
  appendRetry(root, onRetry);
  return root;
}

/** やり直しの候補の名前（「Sonnet · personal」）。アカウントは、アカウントを登録したエージェントの候補（scoped）だけ */
const candidateName = (c, names) => c.endpoint ? [c.model, c.endpointLabel || c.endpoint].filter(Boolean).join(t('routing.line.join'))
  : [names.model(c.backend, c.model, c.account ?? '') || c.model,
    ...(c.scoped ? [accountName({ account: c.account, accountLabel: c.accountLabel })] : [])].filter(Boolean).join(t('routing.line.join'));

/** 表示用の名前・補足と操作に使う候補 ID。 */
export function retryOptions(candidates, names = defaultNames, logo = () => el('span')) {
  return candidates.map(c => ({
    id: c.candidate,
    name: candidateName(c, names),
    icon: c.endpoint ? el('span', 'row-be compat-mark', '◇') : logo(c.backend),
    detail: [...(c.tiers ?? []).map(tierText), ...(c.endpoint ? [names.backend(c.backend), t('routing.settings.endpointNoUsage')] : []),
      ...(c.deferred ? [t('routing.retry.lowHeadroom', { reason: skipText(c.reason) })] : []), usageSummary(c)].filter(Boolean).join(t('routing.line.join')),
  }));
}
