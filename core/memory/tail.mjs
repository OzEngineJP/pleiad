// bot の会話へ渡す記憶の文。キャッシュの並び: ツール → 人格 → 核の写し（始まり・圧縮の後に 1 回）→ 履歴 → 今のターンの末尾 → 発言。
//   核の写し … <pleiad-memory-core>。会話の始まりと圧縮の完了後の最初のターンの notes に 1 回だけ（session.snapshotDue）
//   末尾    … <pleiad-turn-context>。毎ターンの notes に: 時刻（分まで）・前のターンからの記憶の差分（20 件まで）・
//            人の発言に関係する記憶（3 件まで。始めに渡したものと、この会話で渡し済みのものは繰り返さない）
// i18n-dynamic: agent:memory.turn.
// i18n-dynamic: agent:memory.kind.
// 文は辞書 agent:memory.*（会話の言語）。ここは文の組み立てだけで、ファイルも索引も触らない（service.mjs が材料を渡す）。
// 途中送信（control.steer）の道では末尾を付けない。差分は memRev を進めないので、次の新しいターンで渡る（dispatch の責務）。
import { agentT } from '../i18n.mjs';
import { memoryCoreEnvelope, turnContextEnvelope } from '../channels/types.mjs';
import { estimateTokens } from '../../web/token-estimate.mjs';
import { strengthOf, kindOrder, isFaded, FADED_BELOW } from './strength.mjs';

/** 末尾の差分に出す件数の上限。超えたら件数と memory.search で引けることだけ */
export const DELTA_MAX = 20;
/** 核の写しの 1 層あたりのトークンの目安（新しいものから入れ、残りは件数だけ）。段の無い既存の記憶に使う */
export const CORE_LAYER_TOKENS = 1200;
/** 段の付いた記憶の核の写しの目安。「いつも」と、今の作業場所の「この作業場所で」で分ける */
export const CORE_ALWAYS_TOKENS = 6000;
export const CORE_WORKSPACE_TOKENS = 3000;
/** memory.search の件数と合計の上限（各件は RESULT_TOKENS まで。service.mjs） */
export const SEARCH_MAX = 8;
export const SEARCH_TOTAL_TOKENS = 1200;
/** 人の発言ごとに渡す、関係する記憶の件数の上限 */
export const RELATED_MAX = 3;

const pad = (n) => String(n).padStart(2, '0');

/** 時刻（分まで。PC の現地時刻と UTC からのずれ）。2026-10-03 10:41 +09:00 (土) */
export function formatNow(ms, locale) {
  const d = new Date(ms);
  const offset = -d.getTimezoneOffset();
  const sign = offset < 0 ? '-' : '+';
  const abs = Math.abs(offset);
  let weekday = '';
  try { weekday = new Intl.DateTimeFormat(locale === 'ja' ? 'ja-JP' : 'en-US', { weekday: 'short' }).format(d); } catch { /* 曜日が無くてもよい */ }
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())} ${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}${weekday ? ` (${weekday})` : ''}`;
}

/**
 * 差分の記録を、見る側に意味のある変更にたたむ（同じ id の複数の変更は最後の 1 つ。見せる前に消えたもの・見ていないものは出さない）。
 * records は rev の昇順。skipVia は、この会話が自分で書いた記憶（履歴に tool の結果がある）。返りは { items, skipped }
 *   items: { kind: 'add'|'edit'|'forget', layer, id, text }[]（時系列）。skipped: 自分が書いた記憶の id（見せないが渡した扱いにする）
 */
export function foldDelta(records, { layers, skipVia = null } = {}) {
  const byId = new Map();
  for (const r of records) {
    if (layers && !layers.includes(r.layer)) continue;
    if (!['add', 'edit', 'forget', 'unforget'].includes(r.op)) continue;
    const prev = byId.get(r.id);
    const kind = r.op === 'unforget' ? 'add' : r.op;
    const first = prev?.first ?? kind;
    byId.set(r.id, { first, kind, layer: r.layer, id: r.id, text: r.text ?? '', via: r.via ?? null, rev: r.rev, firstVia: prev ? prev.firstVia : (r.via ?? null) });
  }
  const items = [];
  const skipped = [];
  for (const v of [...byId.values()].sort((a, b) => a.rev - b.rev)) {
    // 範囲の中で作られて消えたものは、見せる前に無くなったので出さない
    if (v.first === 'add' && v.kind === 'forget') continue;
    const kind = v.first === 'add' && v.kind === 'edit' ? 'add' : v.kind;
    if (skipVia && v.via === skipVia && kind !== 'forget') { skipped.push(v.id); continue; }
    items.push({ kind, layer: v.layer, id: v.id, text: v.text });
  }
  return { items, skipped };
}

/**
 * 核の写しに入れる記憶を選ぶ。層ごとの目安まで、強さ（strength.mjs: 重み × 新しさ）の強い順に入れる。同じ強さなら人が書いた・直した記憶
 * （by.kind === 'human'）を先に、それから新しい更新から。人の行は重み 3 で薄れないので、書き込みを重ねる bot が新しさだけで人の記憶を押し出せない。
 * 薄れた記憶（FADED_BELOW 未満）は入れず、消しもしない（memory.search では出る）。
 * 返りは { bot, omitted, faded, ids }。本文は種類の順（やめたこと → 約束 → …）、同じ種類の中は時系列。omitted は入れなかった数（faded を含む）
 */
export function pickCore(entries, { layerTokens = CORE_LAYER_TOKENS, now = Date.now() } = {}) {
  const humanFirst = (e) => (e.by?.kind === 'human' ? 0 : 1);
  const take = (list) => {
    const strength = new Map(list.map((e) => [e.id, strengthOf(e, now)]));
    const live = list.filter((e) => strength.get(e.id) >= FADED_BELOW);
    const picked = [];
    let used = 0;
    for (const e of [...live].sort((a, b) => (strength.get(b.id) - strength.get(a.id)) || (humanFirst(a) - humanFirst(b)) || (b.updatedAt - a.updatedAt) || (b.at - a.at))) {
      const cost = estimateTokens(e.text) + 3;
      if (used + cost > layerTokens && picked.length) break;
      picked.push(e); used += cost;
    }
    const keep = new Set(picked.map((e) => e.id));
    const shown = list.map((e, i) => [e, i]).filter(([e]) => keep.has(e.id)).sort(([a, i], [b, j]) => (kindOrder(a) - kindOrder(b)) || (i - j)).map(([e]) => e);
    return { picked: shown, omitted: list.length - picked.length, faded: list.length - live.length };
  };
  const b = take(entries);
  return { bot: b.picked, omitted: b.omitted, faded: b.faded, ids: b.picked.map((e) => e.id) };
}

const cleanWorkspace = (v) => String(v ?? '').replaceAll('\\', '/').replace(/\/+$/, '');
/** 2 つの作業場所が同じか（\ と末尾の / はそろえて比べる）。どちらかが無ければ同じではない（作業場所の無い会話は「この作業場所で」を受けない） */
export const sameWorkspace = (a, b) => Boolean(a) && Boolean(b) && cleanWorkspace(a) === cleanWorkspace(b);
/** 別のホストで覚えた記憶なら、その hostId（このホストの分・印の無い分は null）。判定は service の foreignHostOf を渡す（渡さなければ、どれもこのホスト） */
const noForeign = () => null;
/** 作業場所付きの記憶が、このホストのその作業場所のものか */
export const sameHostedWorkspace = (entry, workspace, foreignHostOf = noForeign) => sameWorkspace(entry?.workspace, workspace) && !foreignHostOf(entry);
const HOST_PATH = /(?<![A-Za-z])[A-Za-z]:[\\/]|~[\\/]|\\\\[\w?.]|(?<![\w./-])\/(?:Users|home|mnt|Volumes|var|opt|tmp|etc|usr|workspaces?|data)\//;
/** そのホストだけの事実になりうる記憶（事実と置き場所・作業場所に付くもの・パスを含むもの）。ほか（好み・決まり）はホストをまたいで 1 つにまとめてよい */
export const hostBound = (entry) => entry?.use === 'fact' || entry?.tier === 'workspace' || HOST_PATH.test(entry?.text ?? '');
/** 分かっているホストの名前（分からなければ null） */
export const hostNameFor = (hostNameOf, hostId) => { const name = hostNameOf?.(hostId); return name && name !== hostId ? name : null; };
export const shortHostId = (hostId) => hostId.slice(0, 4);
/** このホストと印の無いものを先に今までどおり並べ、別のホストの分は最初に出た順に、ホストの見出しの下へまとめる */
function linesByHost(entries, lineOf, { locale, foreignHostOf = noForeign, hostNameOf = null }) {
  const lines = [];
  const others = new Map();
  for (const entry of entries) {
    const hostId = foreignHostOf(entry);
    if (!hostId) lines.push(lineOf(entry));
    else if (others.has(hostId)) others.get(hostId).push(lineOf(entry));
    else others.set(hostId, [lineOf(entry)]);
  }
  for (const [hostId, rows] of others) {
    const name = hostNameFor(hostNameOf, hostId);
    const heading = name ? agentT(locale, 'memory.host.heading', { name }) : agentT(locale, 'memory.host.unknownHeading', { id: shortHostId(hostId) });
    if (lines.length) lines.push('');
    lines.push(heading, ...rows);
  }
  return lines;
}

/** 本文を tokens トークンに収まるまで切った行（収まっていればそのまま） */
export function clipEntry(entry, tokens) {
  if (estimateTokens(entry.text) <= tokens) return entry;
  let text = [...entry.text];
  while (text.length > 1 && estimateTokens(`${text.join('')}…`) > tokens) text = text.slice(0, Math.floor(text.length * 0.9));
  return { ...entry, text: `${text.join('')}…` };
}

/**
 * 順位の順の記憶を、件数（max）・1 件（perItem トークン）・合計（total トークン）の上限に収める。1 件は切り、合計を超える件から後は出さない。
 * memory.search・memory.related が結果の上限を揃えるのに使う
 */
export function fitEntries(entries, { max, perItem, total }) {
  const out = [];
  let used = 0;
  for (const entry of entries) {
    if (out.length >= max) break;
    const clipped = clipEntry(entry, perItem);
    const cost = estimateTokens(clipped.text);
    if (used + cost > total) break;
    out.push(clipped);
    used += cost;
  }
  return out;
}

/**
 * 段の付いた記憶の並び順（核の写しと夜の整理の候補の選び方が共有する。重み・薄れは使わない）:
 * 人が書いた・直したもの → やめたこと（kind = stop）→ 新しく更新した順 → 新しく書いた順 → id
 */
export const tieredOrder = (a, b) => {
  const human = (e) => (e.by?.kind === 'human' || e.origBy?.kind === 'human' ? 0 : 1);
  return (human(a) - human(b)) || (b.updatedAt - a.updatedAt) || (b.at - a.at) || (a.id < b.id ? -1 : 1);
};

/**
 * 重要な記憶を核の写しに入れる。上限を超えたときは人が書いた・直したものを先に、新しい更新を優先する。
 * 「保存だけ」は返さない。「この作業場所で」は workspace が今の作業場所と同じものだけ。合わないものは入りきらなかった数に入れない。
 * 返りは pickCore と同じ形に、omittedByTier・inactiveWorkspace を足したもの。
 */
export function pickTieredCore(entries, { workspace = null, locale = 'ja', now = Date.now(), usedAt = null, foreignHostOf = noForeign,
  alwaysTokens = CORE_ALWAYS_TOKENS, workspaceTokens = CORE_WORKSPACE_TOKENS } = {}) {
  // 薄れた記憶（使った時刻を起点にしても FADED_BELOW 未満）は、始めには渡さない（検索でだけ出す。消すのは夜の整理）
  const faded = entries.filter((e) => e.kind !== 'promise' && isFaded(e, now, { recalledAt: usedAt?.get(e.id) ?? 0 }));
  const fadedIds = new Set(faded.map((e) => e.id));
  const all = entries.filter((e) => e.kind !== 'promise' && !fadedIds.has(e.id));
  const take = (list, budget) => {
    const picked = [];
    let used = 0;
    for (const e of [...list].sort(tieredOrder)) {
      const cost = estimateTokens(coreLine(locale, e)) + 1;
      if (used + cost > budget) continue;
      picked.push(e);
      used += cost;
    }
    return { picked, omitted: list.length - picked.length };
  };
  const always = take(all.filter((e) => e.tier === 'always' && !e.workspace), alwaysTokens);
  const matching = all.filter((e) => e.tier === 'workspace' && sameHostedWorkspace(e, workspace, foreignHostOf));
  const inactiveWorkspace = all.filter((e) => e.tier === 'workspace' && !sameHostedWorkspace(e, workspace, foreignHostOf)).length;
  const local = take(matching, workspaceTokens);
  const keep = new Set([...always.picked, ...local.picked].map((e) => e.id));
  const bot = entries.filter((e) => keep.has(e.id));
  const omittedByTier = { untiered: 0, always: always.omitted, workspace: local.omitted };
  const omitted = always.omitted + local.omitted;
  return { bot, omitted, omittedByTier, inactiveWorkspace, faded: faded.filter((e) => e.tier === 'always' || e.tier === 'workspace').length, ids: bot.map((e) => e.id) };
}

/**
 * 会話の始まりに入りきらない記憶の件数（MCP・CLI 用。設定画面は出さない）。段ごとに { untiered, always, workspace }。
 * workspace を渡せばその作業場所で見たとき、省けば作業場所ごとに見て入りきらなかった数の合計。保存だけ（archive）は数えない。
 * 返りは { omitted: { untiered, always, workspace }, total, inactiveWorkspace }（inactiveWorkspace は今の作業場所に合わず、渡さない件。作業場所を省くと 0）
 */
export function coreFitCounts(entries, { workspace = null, now = Date.now(), usedAt = null, foreignHostOf = noForeign } = {}) {
  const base = pickTieredCore(entries, { workspace, now, usedAt, foreignHostOf });
  let local = base.omittedByTier.workspace;
  if (!workspace) {
    const places = new Map();
    for (const e of entries) if (e.tier === 'workspace' && e.workspace && !foreignHostOf(e)) places.set(cleanWorkspace(e.workspace), e.workspace);
    local = 0;
    for (const place of places.values()) local += pickTieredCore(entries, { workspace: place, now, usedAt, foreignHostOf }).omittedByTier.workspace;
  }
  const omitted = { untiered: base.omittedByTier.untiered, always: base.omittedByTier.always, workspace: local };
  return { omitted, total: omitted.untiered + omitted.always + omitted.workspace, inactiveWorkspace: workspace ? base.inactiveWorkspace : 0 };
}

/** 核の写しの 1 行。種類があれば見出しの代わりに頭に付ける（「[約束] …」。済んだ約束は「[約束・済み] …」） */
const coreLine = (locale, e) => {
  if (!e.kind) return `- ${e.text}`;
  const label = agentT(locale, `memory.kind.${e.kind}`);
  return `- [${e.kind === 'promise' && e.status === 'dropped' ? agentT(locale, 'memory.kind.stop')
    : e.kind === 'promise' && e.status === 'done' ? agentT(locale, 'memory.kind.promiseDone') : label}] ${e.text}`;
};

/** 核の写しの notes 1 件。記憶が 1 つも無いときは null（始まりに空の包みを足さない） */
export function coreSnapshot({ core, locale, foreignHostOf = noForeign, hostNameOf = null }) {
  if (!core.bot.length) return null;
  const lines = [agentT(locale, 'memory.core.intro'), '', agentT(locale, 'memory.core.bot'),
    ...linesByHost(core.bot, (e) => coreLine(locale, e), { locale, foreignHostOf, hostNameOf })];
  if (core.omitted) lines.push('', agentT(locale, 'memory.more', { n: core.omitted }));
  return memoryCoreEnvelope(lines.join('\n'));
}

/**
 * 毎ターンの末尾の notes 1 件。
 *   now … ms。delta … foldDelta の items
 *   budget … 実行の予算の 1 行（core/execution-budget.mjs。開始時刻を含む）。あれば、時刻の行の代わりに 1 行にまとめて入れる
 */
export function turnContext({ now, delta = [], related = [], locale, budget = null, foreignHostOf = noForeign, hostNameOf = null }) {
  const time = budget || agentT(locale, 'memory.turn.time', { time: formatNow(now, locale) });
  const host = { locale, foreignHostOf, hostNameOf };
  const changeLine = (d) => `- ${agentT(locale, `memory.turn.${d.kind}`, { text: d.text })}`;
  const build = (shown, withRelated = true) => {
    const lines = [time];
    if (delta.length) lines.push('', agentT(locale, 'memory.turn.changes'), ...linesByHost(shown, changeLine, host));
    if (delta.length > shown.length) lines.push(`- ${agentT(locale, 'memory.more', { n: delta.length - shown.length })}`);
    // この発言に関係する記憶（差分の上限とは別の枠。RELATED_MAX 件・1 件 RESULT_TOKENS まで）
    if (withRelated && related.length) lines.push('', agentT(locale, 'memory.turn.related'),
      ...linesByHost(related.slice(0, RELATED_MAX), (e) => `- ${e.text}`, host));
    return turnContextEnvelope(lines.join('\n'));
  };
  const shown = [];
  for (const d of delta.slice(-DELTA_MAX).reverse()) {
    if (estimateTokens(build([d, ...shown], false)) <= 300) shown.unshift(d);
  }
  return build(shown);
}
