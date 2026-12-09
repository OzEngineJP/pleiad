// Pleiad の指示（設定 › コンテキストの「指示」のカード。docs/specs/host.md「Pleiad の指示」）。
// 指示ファイル・Skills・外部 MCP の担当によらず、能力の印 plyInstructions を持つ会話へ毎ターン入れる。
// 入れる経路は のまま: core/server.mjs の runTurn が pleiad_agents の instructions の後ろに足す（印 plyAgents）、
// 橋を持たないバックエンドには addedInstructions で渡す。Claude は append、Codex は developerInstructions、
// ACP の系統（Devin・Grok）と agy は発言の前に足す形で受け取る。保存は prefs.json の plyInstructions（すべての場所に共通。場所ごとには持たない）。
//
// 項目は 3 種類:
//   - 既定（todos: 会話の ToDo）。Pleiad が最初から入れている。編集でき、編集していなければ
//     文面は辞書（agent:guide.*）から会話の言語で引く（Pleiad の更新で新しい文面になる）。編集したら保存した文のまま（「既定に戻す」で戻る）。
//     依頼元に委譲を勧める既定（前の版の delegate: 委譲の進め方）は持たない。委譲するかは利用者が自分で足した指示で決める。
//   - 委譲と連動（route: 委譲先の自動選択の使い方）。pleiad_delegate の約束なので編集・スイッチは無く、委譲先の自動選択が有効なときだけ入る。
//     並びはいつも最後。保存もしない。
//   - 自分で足したもの（u-…）。名前・本文・入れる会話（すべて／依頼元だけ／委譲された会話だけ）・エージェント（Claude Code・Codex）。
//
// 保存の形 { items: [{ id, on, name?, body?, target?, agents? }] }（並びが入る順）。既定の項目は編集したときだけ name などを持つ。
// 前の版の既定（child・codexPolicy・ask）は廃止した。保存に残っていても読まず、更新の移行で消す。
// 保存に残った delegate は、本文を編集していなければ捨て、編集していれば自分で足した指示（u-delegate）に変えて残す。
import crypto from 'node:crypto';
import { z } from 'zod';
import { agentT, t } from './i18n.mjs';
import { estimateTokens } from '../web/token-estimate.mjs';
import { DEFAULT_AGENT_IDS, agentOf } from './backends/agents.mjs';
import { placesMatch } from './pleiad-account.mjs';
import { normalizeScope } from './secrets.mjs';

export const TARGETS = ['all', 'parent', 'child'];
/** 2026-10-19 より前の対象エージェントの選択肢（当時の全部）。この 2 つだけの保存は「当時の全部」とみなす */
// backend-allow: 前の版の選択肢（2026-10-19 より前の当時の全部）を判別するための固定の組。エージェントの分岐ではない
export const LEGACY_AGENTS = ['claude', 'codex'];
// 項目で選べるエージェント = 本番のエージェント全部（既定の有効一覧。試験用の fake は入らない）。
// 保存済みの項目の agents は広げない: 前の版の ['claude','codex'] は「当時の全部」か「その 2 つだけ」か判別できないので、そのまま残す
export const AGENTS = [...DEFAULT_AGENT_IDS];
// agents を持たない既定の項目はどちらのエージェントにも入る
const BUILTIN = { todos: { target: 'all' } };
const builtinAgents = id => [...(BUILTIN[id].agents ?? AGENTS)];
const LINKED = 'route';
const MAX_ITEMS = 50, MAX_BODY = 32 * 1024, MAX_NAME = 80;

// i18n-dynamic: agent:guide.names.
const builtinName = (locale, id) => agentT(locale, `guide.names.${id}`);
function builtinBody(locale, id) {
  if (id === 'todos') return agentT(locale, 'guide.todos');
  return `- ${agentT(locale, 'guide.route')}`;
}
const isBuiltin = id => Object.hasOwn(BUILTIN, id);
const edited = item => ['name', 'body', 'target', 'agents'].some(k => item[k] !== undefined);
/** 本文の編集を戻す・既定と同じに戻すときも残すもの（渡す場所と、この PC が選んだ印） */
const keptMarks = item => ({ ...(item.places !== undefined ? { places: item.places } : {}), ...(item.pin ? { pin: true } : {}) });

const agentsSchema = z.array(z.enum(AGENTS)).min(1).max(AGENTS.length);
// 渡す場所: 'all'（全部のフォルダー）か { folders: [...] }（そのフォルダーの中の会話だけ。core/secrets.mjs の scope と同じ形）
const placesSchema = z.custom(v => v === 'all' || (v !== null && typeof v === 'object' && normalizeScope(v) !== null));
const storedSchema = z.object({
  id: z.string().regex(/^(?:todos|u-[a-z0-9]{4,32})$/),
  on: z.boolean().optional(),
  name: z.string().trim().min(1).max(MAX_NAME).optional(),
  body: z.string().min(1).max(MAX_BODY).optional(),
  target: z.enum(TARGETS).optional(),
  agents: agentsSchema.optional(),
  places: placesSchema.optional(),
  // この PC が「入れる・切る」を自分で選んだ印（アカウントの層に同じ項目があるとき、アカウントの値を継がない）。前の版は読み捨てる
  pin: z.boolean().optional(),
});
const CONTENT_FIELDS = ['name', 'body', 'target', 'agents'];
/**
 * 自分で足した項目の、アカウントの層の項目に重ねる札。欄がそろっていない（変えた欄だけを持つ）もの。
 * 「入れる・切る」と渡す場所だけの札と、この PC で本文などを 1 つ変えた札がある。前の版の読み込みでは落ちる
 */
const isStub = item => !isBuiltin(item.id) && !CONTENT_FIELDS.every(k => item[k] !== undefined);
const cleanStored = ({ pin, places, ...rest }) => ({ ...rest, ...(places !== undefined ? { places: normalizeScope(places) } : {}), ...(pin ? { pin: true } : {}) });

/** 既定の並び */
const defaults = () => [{ id: 'todos', on: true }];
/** 製品から外した前の版の既定。保存に残っていても読まず、更新の移行で消す */
export const RETIRED_DEFAULT_INSTRUCTION_IDS = Object.freeze(['child', 'codexPolicy', 'ask']);
// 前の版の既定の項目。本文を編集していたら、この id の自分で足した指示に変える
const FORMER_DELEGATE = 'u-delegate';
const formerDelegateSchema = storedSchema.extend({ id: z.literal('delegate') });

/** 前の版の delegate（委譲の進め方）。本文を編集していなければ null（捨てる）。名前を編集していなければ前の版の名前（locale の言語） */
function fromFormerDelegate(value, locale) {
  const parsed = formerDelegateSchema.safeParse(value);
  if (!parsed.success || !parsed.data.body) return null;
  const v = parsed.data;
  return { id: FORMER_DELEGATE, on: v.on !== false, name: v.name ?? agentT(locale, 'guide.formerDelegateName'), body: v.body,
    // 前の版にエージェントの選択が無かった=当時の全部（claude・codex）。今の全エージェントへは広げない
    target: v.target ?? 'parent', agents: v.agents ? AGENTS.filter(x => v.agents.includes(x))
      // backend-allow: 前の版の既定の項目が効いていた範囲（当時の全エージェント）を保つための移行だけの値
      : ['claude', 'codex'] };
}

/**
 * 保存された値（prefs.json の plyInstructions）を読む。壊れた項目は落とし、既定の項目が欠けていれば足す。
 * legacy は前の版の addedContext。plyInstructions が無いときだけ使う。locale は前の版の delegate を変えるときの名前の言語
 * keepStubs は、アカウントの層の自分で足した項目に「入れる・切る」だけを重ねる札（isStub）を残す（層を重ねる側だけが true。
 * 既定は落とす = 今までの読み方）
 */
export function normalizePlyInstructions(raw, legacy = null, locale = 'ja', { keepStubs = false } = {}) {
  if (!raw || !Array.isArray(raw.items)) return defaults();
  const out = [], seen = new Set();
  for (const stored of raw.items.slice(0, MAX_ITEMS)) {
    const value = stored?.id === 'delegate' ? fromFormerDelegate(stored, locale) : stored;
    if (!value) continue;
    const parsed = storedSchema.safeParse(value);
    if (!parsed.success || seen.has(parsed.data.id)) continue;
    const v = parsed.data;
    // 自分で足したものは全部の項目がそろっていること（札だけは、重ねる側が読むときに限って残す）
    if (!isBuiltin(v.id) && (!v.name || !v.body || !v.target || !v.agents) && !(keepStubs && isStub(v))) continue;
    seen.add(v.id);
    out.push({ ...cleanStored(v), on: v.on !== false });
  }
  for (const [i, item] of defaults().entries()) if (!seen.has(item.id)) out.splice(Math.min(i, out.length), 0, item);
  return out;
}

/** 画面と実行時に使う形。既定の項目は編集していなければ辞書の文（locale の言語）。委譲と連動の項目を最後に足す */
export function resolvePlyInstructions(list, locale) {
  // 札（層を重ねる前の、本文を持たない項目）は、重ねてから渡す。重ねずに来たものは項目にしない
  const items = list.filter(item => isBuiltin(item.id) || !isStub(item)).map(item => {
    // places は渡す場所（無ければ全部）、layer は層を重ねたときの出どころ（画面の表示用。無ければ付けない）
    const extra = { places: item.places ?? 'all', ...(item.layer ? { layer: item.layer } : {}) };
    if (!isBuiltin(item.id)) return { id: item.id, tag: 'custom', modified: false, name: item.name, body: item.body, target: item.target, agents: [...item.agents], on: item.on, ...extra };
    return { id: item.id, tag: 'default', modified: edited(item), name: item.name ?? builtinName(locale, item.id), body: item.body ?? builtinBody(locale, item.id),
      target: item.target ?? BUILTIN[item.id].target, agents: item.agents ? [...item.agents] : builtinAgents(item.id), on: item.on, ...extra };
  });
  items.push({ id: LINKED, tag: 'linked', modified: false, name: builtinName(locale, LINKED), body: builtinBody(locale, LINKED), target: 'parent', agents: [...AGENTS], on: true, places: 'all' });
  return items;
}

/**
 * 前の版の「Claude・Codex だけ」を今の全部へ広げる（2026-10-24）。
 * 当時は選択肢が 2 つしか無かったので、この組は「当時の全部」と読める。1 つだけ・3 つ以上の絞り込みと既定の項目は触らない
 */
export function widenLegacyAgents(list) {
  return list.map(item => !isBuiltin(item.id) && Array.isArray(item.agents)
    && item.agents.length === LEGACY_AGENTS.length && LEGACY_AGENTS.every(a => item.agents.includes(a))
    ? { ...item, agents: [...AGENTS] } : item);
}

/** 入れる文。見出し（名前）と本文 */
export const itemText = (locale, item) => `${agentT(locale, 'guide.heading', { name: item.name })}\n${item.body}`;

/**
 * このターンに入れる Pleiad の指示。
 * 項目ごとに { id, name, target, inserted, text? , reason? }。入れない理由:
 *   off（スイッチで切った）/ target（入れる会話が違う）/ agent（このエージェントは選んでいない）/
 *   readOnly（読み取り・計画モードの依頼元。pleiad_delegate を受け付けないので委譲の項目は入れない）/ routingOff（委譲先の自動選択が無効）/
 *   place（渡す場所を絞った項目で、この会話の作業場所 cwd がその外。cwd を渡さない呼び出しでは見ない）
 * agent は backend の種類。選べるエージェント（AGENTS）でなければ、全部のエージェントに入れる項目だけを入れる
 * （Codex だけの方針などは入れない。項目のエージェントを選べないエージェントには、絞った項目が当てはまらない）
 */
// bridge … 委譲の橋（pleiad_agents）を受け取るか。汎用の指示は届いても、橋が無いエージェントに委譲の振り分けの項目は入れない（plyInstructions=true / plyAgents=false の組合せを許す契約のため）
export function turnInstructions({ list, locale, child, routing, supported, canDelegate, bridge, agent = null, cwd }) {
  if (!supported) return null;
  return resolvePlyInstructions(list, locale).map(item => {
    // agents は画面が「このエージェントには入れない設定（… だけ）」と出すのに使う（2026-10-24）
    const base = { id: item.id, name: item.name, target: item.target, agents: [...item.agents] };
    const skip = reason => ({ ...base, inserted: false, reason });
    if (item.id === LINKED && !routing) return skip('routingOff');
    if (!item.on) return skip('off');
    if ((item.target === 'parent' && child) || (item.target === 'child' && !child)) return skip('target');
    if (agent && (AGENTS.includes(agent) ? !item.agents.includes(agent) : !AGENTS.every(a => item.agents.includes(a)))) return skip('agent');
    if (cwd !== undefined && !placesMatch(item.places, cwd)) return skip('place');
    if (item.id === LINKED && !bridge) return skip('noBridge');
    if (!child && !canDelegate && item.id === LINKED) return skip('readOnly');
    return { ...base, inserted: true, text: itemText(locale, item) };
  });
}

/** pleiad_agents の instructions の後ろに足す。入れないときは元のまま（同じバイト列にしてプロンプトのキャッシュを外さない） */
export function withAdded(instructions, items) {
  const texts = (items ?? []).map(i => i?.text).filter(Boolean);
  return texts.length ? [instructions, ...texts].filter(Boolean).join('\n\n') : instructions;
}

/** 見出しの型。名前の位置に NAME_SLOT を置く（画面のシートが、打っている名前で同じ数え方をするため） */
export const NAME_SLOT = '\u0001';
/**
 * 設定の画面に返す形（文は画面の言語）。tokens は項目ごと（見出しを含む。実際に入る文の長さ）、total は今入りうるもの
 * （スイッチが入っているもの。連動は振り分けが有効なとき）の合計。heading は見出しの型
 */
export function screenState(list, locale, { routing = true } = {}) {
  const items = resolvePlyInstructions(list, locale).map(item => ({ ...item, tokens: estimateTokens(itemText(locale, item)) }));
  const total = items.filter(i => i.on && (i.id !== LINKED || routing)).reduce((n, i) => n + i.tokens, 0);
  // agents は画面の選ぶ一覧（エージェントの記述の短い名前。製品名なので訳さない）
  return { items, total, routing, heading: agentT(locale, 'guide.heading', { name: NAME_SLOT }),
    agents: AGENTS.map(id => ({ id, label: agentOf(id)?.shortLabel ?? id })) };
}

const saveSchema = z.object({
  action: z.literal('save'), id: z.string().optional(),
  name: z.string().trim().min(1).max(MAX_NAME), body: z.string().trim().min(1).max(MAX_BODY),
  target: z.enum(TARGETS), agents: agentsSchema, places: placesSchema.optional(),
}).strict();
const actionSchema = z.discriminatedUnion('action', [
  saveSchema,
  // places: null は渡す場所を外す（上の層・既定を継ぐ）、'all' は全部の場所
  z.object({ action: z.literal('places'), id: z.string(), places: placesSchema.nullable() }).strict(),
  z.object({ action: z.literal('toggle'), id: z.string(), on: z.boolean() }).strict(),
  z.object({ action: z.literal('toggleAgent'), id: z.string(), agent: z.enum(AGENTS), on: z.boolean() }).strict(),
  z.object({ action: z.literal('delete'), id: z.string() }).strict(),
  z.object({ action: z.literal('reset'), id: z.string() }).strict(),
  // revert は、その層の上書きを外して上の層（この PC ならアカウント、アカウントなら既定）を受け継ぐ
  z.object({ action: z.literal('revert'), id: z.string() }).strict(),
  z.object({ action: z.literal('order'), ids: z.array(z.string()).max(MAX_ITEMS) }).strict(),
]);

/** 1 つのエージェントの入れる・切るを、今の（入れているか・エージェントの組）に当てた結果 */
function toggledAgents(curOn, curAgents, agent, on) {
  let nextOn = curOn, nextAgents = curAgents;
  if (on) {
    nextAgents = !curOn ? [agent] : AGENTS.filter(x => x === agent || curAgents.includes(x));
    nextOn = true;
  } else if (curOn) {
    const rem = AGENTS.filter(x => curAgents.includes(x) && x !== agent);
    if (rem.length === 0) { nextOn = false; nextAgents = [agent]; }
    else nextAgents = rem;
  }
  return { on: nextOn, agents: nextAgents };
}

/**
 * 1 つ変えた新しい並びを返す（元の list は変えない）。locale は既定の項目の編集を「既定と同じか」で比べる言語（画面の言語）。
 *   save        { id?, name, body, target, agents }  id が無ければ足す（連動の項目の前 = 最後）。既定の項目は既定と同じ値なら編集扱いにしない
 *   toggle      { id, on } / toggleAgent { id, agent, on } / delete { id }（自分で足したものだけ）/ reset { id }（既定の項目だけ）/ order { ids }（保存した項目の並べ替え）
 */
export function changePlyInstructions(list, args, locale) {
  const parsed = actionSchema.safeParse(args ?? {});
  if (!parsed.success) throw new Error(t('plyInstructions.invalid'));
  const a = parsed.data, next = list.map(item => ({ ...item }));
  const at = id => { const i = next.findIndex(item => item.id === id); if (i < 0) throw new Error(t('plyInstructions.notFound')); return i; };
  const applySave = (i, value, onOverride) => {
    const item = next[i];
    const on = onOverride ?? item.on;
    if (!isBuiltin(item.id)) next[i] = { ...item, ...value, on };
    else {
      const plain = { id: item.id, on, ...keptMarks(item) };
      const same = value.name === builtinName(locale, item.id) && value.body === builtinBody(locale, item.id).trim()
        && value.target === BUILTIN[item.id].target && value.agents.join() === builtinAgents(item.id).join();
      next[i] = same ? { ...plain, ...(value.places !== undefined ? { places: value.places } : {}) } : { ...plain, ...value };
    }
  };
  if (a.action === 'save') {
    const value = { name: a.name, body: a.body, target: a.target, agents: AGENTS.filter(x => a.agents.includes(x)) };
    if (a.places !== undefined) value.places = normalizeScope(a.places);
    if (!a.id) {
      if (next.length >= MAX_ITEMS) throw new Error(t('plyInstructions.tooMany', { count: MAX_ITEMS }));
      next.push({ id: `u-${crypto.randomBytes(6).toString('hex')}`, on: true, ...value });
    } else {
      applySave(at(a.id), value);
    }
  } else if (a.action === 'toggle') next[at(a.id)].on = a.on;
  else if (a.action === 'places') {
    const item = next[at(a.id)];
    if (a.places === null) delete item.places; else item.places = normalizeScope(a.places);
  }
  else if (a.action === 'toggleAgent') {
    const i = at(a.id), item = next[i];
    const { on: nextOn, agents: nextAgents } = toggledAgents(item.on, item.agents ?? builtinAgents(item.id), a.agent, a.on);
    const base = isBuiltin(item.id)
      ? {
          name: item.name ?? builtinName(locale, item.id),
          body: item.body ?? builtinBody(locale, item.id).trim(),
          target: item.target ?? BUILTIN[item.id].target,
        }
      : { name: item.name, body: item.body, target: item.target };
    applySave(i, { ...base, agents: AGENTS.filter(x => nextAgents.includes(x)) }, nextOn);
  }
  else if (a.action === 'delete') {
    if (isBuiltin(a.id)) throw new Error(t('plyInstructions.builtinDelete'));
    next.splice(at(a.id), 1);
  } else if (a.action === 'reset') {
    if (!isBuiltin(a.id)) throw new Error(t('plyInstructions.notFound'));
    const i = at(a.id);
    next[i] = { id: next[i].id, on: next[i].on, ...keptMarks(next[i]) };
  } else if (a.action === 'revert') {
    // 1 つの層だけの並びでは、上は既定。内容・入り切り・渡す場所をすべて既定に戻す
    if (!isBuiltin(a.id)) throw new Error(t('plyInstructions.notFound'));
    next[at(a.id)] = { id: a.id, on: true };
  } else {
    const ids = a.ids.filter(id => id !== LINKED);
    if (ids.length !== next.length || new Set(ids).size !== ids.length || ids.some(id => !next.some(item => item.id === id))) throw new Error(t('plyInstructions.invalid'));
    return ids.map(id => next.find(item => item.id === id));
  }
  return next;
}

// ---- アカウントの層 → この PC の層（docs/specs/host.md「Pleiad の指示と Skills の範囲」）
//
// 保存は 2 つ。この PC の層は今までどおり prefs.plyInstructions（前の版の値は、そのままこの PC の層）。アカウントの層は
// <data>/skills/.account/instructions.json（core/pleiad-account.mjs。Plus の同期がほかの PC へ運ぶ）で、変えた項目だけを持つ:
//   既定の項目 … 変えた欄だけ（{ id, on?, name?, body?, target?, agents?, places? }）。自分で足した項目 … 全部の欄（on は無ければ入る）
// 重ね方は項目ごと・欄ごと。どの欄も、この PC の層が持っていればそれ、無ければアカウントの層、無ければ既定:
//   - 既定の項目の「入れる・切る」は、この PC が選んだときだけこの PC の値（切ってある・pin（選んだ印）がある）。何も選んでいない
//     この PC の `{ id, on: true }` はアカウントの値を継ぐ（保存した値の全体を 1 つの値として扱うと、アカウントで変えた欄が全部この PC の値で
//     隠れて、継ぐ道が切れる）。アカウントの層が空なら、結果はこの PC の層そのまま（前の版の値は並びも含めて変わらない）
//   - アカウントの層の自分で足した項目は、この PC に札（{ id, on, places? } だけ。isStub）を置くと、この PC だけ入れる・切る・場所を変えられる
// 並びは、この PC の層の並びに、アカウントの層の自分で足した項目を「最後の既定の項目の後ろ」に入れる（アカウントの層の並びのまま）。

/** アカウントの層の保存（instructions.json）を読む。変えた項目だけ。形の違う項目は落とす。既定の項目は足さない */
export function normalizeAccountInstructions(raw) {
  if (!Array.isArray(raw?.items)) return [];
  const out = [], seen = new Set();
  for (const stored of raw.items.slice(0, MAX_ITEMS)) {
    const parsed = storedSchema.safeParse(stored);
    if (!parsed.success || seen.has(parsed.data.id)) continue;
    const v = parsed.data;
    if (!isBuiltin(v.id) && (!v.name || !v.body || !v.target || !v.agents)) continue;
    seen.add(v.id);
    const { pin: _pin, ...rest } = cleanStored(v);
    out.push(rest);
  }
  return out;
}

const hasOwnValue = item => CONTENT_FIELDS.some(f => item[f] !== undefined) || item.places !== undefined;
/** アカウントの層が既定の項目を既定から変えているか（自分で足した項目は項目そのものなので変えたことにしない） */
const accountChanged = a => Boolean(a) && isBuiltin(a.id) && (hasOwnValue(a) || a.on === false);
/**
 * この PC の層が、上の値（アカウントの層、無ければ既定）から変えているか。この PC だけの自分で足した項目は項目そのものなので変えたことにしない。
 * 既定の項目の入り切りは、選んだ印（pin）があるか、上と違う切のとき。アカウントの項目の札は、欄を持つか入り切りが違うとき
 */
const hostChanged = (h, a) => {
  if (!h) return false;
  if (isBuiltin(h.id)) return hasOwnValue(h) || h.pin === true || (h.on === false && (a?.on ?? true) !== false);
  if (!a) return false;
  return hasOwnValue(h) || (h.on ?? true) !== (a.on ?? true);
};

/** 層を重ねた今の項目の並び（保存と同じ形に layer を足す）。host は keepStubs で読んだこの PC の層、account は normalizeAccountInstructions の結果 */
export function layerInstructions(host, account) {
  const acc = new Map(account.map(i => [i.id, i]));
  const hostById = new Map(host.map(i => [i.id, i]));
  const compose = (h, a) => {
    const item = { id: (h ?? a).id }, from = {};
    for (const f of [...CONTENT_FIELDS, 'places']) {
      if (h?.[f] !== undefined) { item[f] = h[f]; from[f] = 'host'; }
      else if (a?.[f] !== undefined) { item[f] = a[f]; from[f] = 'account'; }
      else from[f] = 'default';
    }
    if (h && (!a || h.on === false || h.pin === true || !isBuiltin(h.id))) { item.on = h.on; from.on = 'host'; }
    else { item.on = a?.on ?? h?.on ?? true; from.on = a?.on !== undefined ? 'account' : 'default'; }
    // accountOn は、この PC の上書きを除いたアカウントの層の入り切り（画面のアカウントの範囲のスイッチ用）。アカウントの層に行が無ければ null
    // changed は、その層で上の値（アカウント・既定）から変えているか（画面の ↺ を出すか。アカウントは「既定に戻す」、この PC は「アカウントの値に戻す」）
    item.layer = { account: Boolean(a), host: Boolean(h), accountOn: a ? (a.on ?? true) : null, from, changed: { account: accountChanged(a), host: hostChanged(h, a) } };
    return item;
  };
  const accountUser = account.filter(i => !isBuiltin(i.id));
  const lastBuiltin = host.reduce((n, item, i) => (isBuiltin(item.id) ? i : n), -1);
  const out = [], pushAccountUser = () => { for (const a of accountUser) out.push(compose(hostById.get(a.id), a)); };
  if (lastBuiltin < 0) pushAccountUser();
  host.forEach((h, i) => {
    // 札はアカウントの層の項目と一緒に出す（アカウントに無くなった札は項目にしない）
    if (!isBuiltin(h.id) && (acc.has(h.id) || isStub(h))) { /* 出さない */ } else out.push(compose(h, acc.get(h.id)));
    if (i === lastBuiltin) pushAccountUser();
  });
  return out;
}

/** 渡す場所の変更のあとの片付け。'all' は、上の層に絞りが無ければ「欄なし」と同じなので持たない */
const tidyPlaces = (item, upper) => { if (item.places === 'all' && upper?.places === undefined) delete item.places; };

/** 層を重ねる前（アカウントの層、無ければ既定）の欄の値。自分で足した項目でアカウントの層に無ければ undefined */
const upperField = (id, field, accItem, locale) => {
  if (accItem?.[field] !== undefined) return accItem[field];
  if (!isBuiltin(id)) return undefined;
  return field === 'name' ? builtinName(locale, id) : field === 'body' ? builtinBody(locale, id) : field === 'target' ? BUILTIN[id].target : builtinAgents(id);
};
const sameField = (field, x, y) => (field === 'body' ? String(x).trim() === String(y).trim() : JSON.stringify(x) === JSON.stringify(y));

/**
 * save・toggleAgent を、この PC の層には「重ねた今の値と違う欄」だけを書いて当てる。
 *   - 重ねた値と同じ欄は、この PC の層の今のまま（持っていなければ持たない）。画面が重ねた値を全部の欄で送ってきても、変わった欄だけが残る
 *   - 変えた値が上の層（アカウント・既定）の値に戻るなら、その欄をこの PC の層から外す（また継ぐ）
 *   - 名前は辞書の訳で固定しない（変えたときだけ持つ）。「入れる・切る」が変わるときだけ on を書き、アカウントの層に同じ既定の項目があれば pin を付ける
 */
function overrideFields(list, account, args, locale, accItem) {
  const parsed = actionSchema.safeParse(args);
  if (!parsed.success) throw new Error(t('plyInstructions.invalid'));
  const a = parsed.data, at = list.findIndex(i => i.id === a.id);
  if (at < 0) throw new Error(t('plyInstructions.notFound'));
  const eff = layerInstructions(list, account).find(i => i.id === a.id);
  if (!eff) throw new Error(t('plyInstructions.notFound'));
  const h = { ...list[at] };
  const effField = f => eff[f] ?? upperField(a.id, f, accItem, locale);
  let value, nextOn = eff.on;
  if (a.action === 'save') {
    value = { name: a.name, body: a.body, target: a.target, agents: AGENTS.filter(x => a.agents.includes(x)) };
    if (a.places !== undefined) { h.places = normalizeScope(a.places); tidyPlaces(h, accItem); }
  } else {
    const r = toggledAgents(eff.on, effField('agents'), a.agent, a.on);
    value = { agents: AGENTS.filter(x => r.agents.includes(x)) };
    nextOn = r.on;
  }
  for (const [f, v] of Object.entries(value)) {
    if (sameField(f, v, effField(f))) continue;
    const upper = upperField(a.id, f, accItem, locale);
    if (upper !== undefined && sameField(f, v, upper)) delete h[f]; else h[f] = v;
  }
  if (nextOn !== eff.on) { h.on = nextOn; if (isBuiltin(a.id) && accItem) h.pin = true; }
  const next = list.map(item => ({ ...item }));
  next[at] = h;
  return next;
}

/**
 * この PC の層の 1 つの変更（changePlyInstructions と同じ action に places を足したもの）。account はアカウントの層（変えた項目）。
 *   - アカウントの層の自分で足した項目には札を置いて重ねる（削除はアカウントの層で）。toggleAgent は今の（重ねた）値から絞る
 *   - 既定の項目で「入れる・切る」を変えたとき、アカウントの層に同じ項目があれば pin（選んだ印）を付ける
 * @returns この PC の層の新しい並び（札を含む。保存する形）
 */
export function changeHostInstructions(host, account, args, locale) {
  const acc = new Map(account.map(i => [i.id, i]));
  const list = host.map(item => ({ ...item }));
  const id = typeof args?.id === 'string' ? args.id : null, accItem = id ? acc.get(id) : undefined;
  let a = args;
  if (id && accItem && !isBuiltin(id) && !list.some(i => i.id === id)) {
    if (args.action === 'delete') throw new Error(t('plyInstructions.accountItem'));
    list.push({ id, on: accItem.on !== false });
  }
  // 内容を変える（save・toggleAgent）は、重ねた値と違う欄だけをこの PC の層に書く（全部の欄を写すと、アカウントで後から変えた値がこの PC に付いてこない）
  if (id && (isBuiltin(id) || accItem) && (args.action === 'save' || args.action === 'toggleAgent')) {
    return overrideFields(list, account, args, locale, accItem);
  }
  if (args?.action === 'reset' && id && !isBuiltin(id)) {
    // 札だけの項目は、戻すとは札を外すこと
    const at = list.findIndex(i => i.id === id);
    if (at >= 0 && isStub(list[at])) { list.splice(at, 1); return list; }
  }
  if (args?.action === 'revert') {
    // この PC の上書きを外して、アカウントの層（無ければ既定）を受け継ぐ。既定の項目は何も選んでいない形に、アカウントの項目は札を外す
    if (!actionSchema.safeParse(args).success) throw new Error(t('plyInstructions.invalid'));
    const at = list.findIndex(i => i.id === id);
    if (isBuiltin(id)) { if (at >= 0) list[at] = { id, on: true }; return list; }
    if (!accItem) throw new Error(t('plyInstructions.notFound'));
    if (at >= 0) list.splice(at, 1);
    return list;
  }
  if (args?.action === 'order') {
    const ids = (Array.isArray(args.ids) ? args.ids : []).filter(x => list.some(i => i.id === x));
    a = { ...args, ids: [...new Set([...ids, ...list.map(i => i.id)])] };
  }
  const next = changePlyInstructions(list, a, locale);
  const item = id ? next.find(i => i.id === id) : null;
  if (item) {
    if (a.action === 'toggle' && accItem && isBuiltin(id)) item.pin = true;
    if (a.action === 'places') tidyPlaces(item, accItem);
  }
  return next;
}

/** アカウントの層の 1 つの変更。変えた項目だけを持つ（既定の項目で何も変わらないものは落とす）。reset は項目ごと外す（既定を継ぐ） */
export function changeAccountInstructions(account, args, locale) {
  const prev = new Set(account.map(i => i.id));
  const list = account.map(item => ({ ...item, on: item.on !== false }));
  for (const item of defaults()) if (!list.some(i => i.id === item.id)) list.push({ ...item });
  const id = typeof args?.id === 'string' ? args.id : null;
  // アカウントの層の上は既定。revert も reset と同じく項目ごと外す
  if ((args?.action === 'reset' || args?.action === 'revert') && id && isBuiltin(id)) return account.filter(i => i.id !== id);
  let a = args;
  if (args?.action === 'order') {
    const ids = (Array.isArray(args.ids) ? args.ids : []).filter(x => list.some(i => i.id === x));
    a = { ...args, ids: [...new Set([...ids, ...list.map(i => i.id)])] };
  }
  const next = changePlyInstructions(list, a, locale);
  const item = id ? next.find(i => i.id === id) : null;
  if (item && a.action === 'places') tidyPlaces(item, undefined);
  return next.filter(i => !(isBuiltin(i.id) && !prev.has(i.id) && i.on === true && Object.keys(i).length === 2));
}

/**
 * 自分で足した指示を、層のあいだで移す（秘密情報の層の移動と同じ決まり）。既定の項目は移せない。
 *   to: 'account' … この PC の層の項目を、アカウントの層へ（全部の欄を持って上がる。ほかの PC にも渡る）
 *   to: 'host'    … アカウントの層の項目を、この PC の層へ（重ねた今の値を全部の欄で持つ札なしの項目になる）。ほかの PC からは消えるので、
 *                    leaveAccount: true が無ければ LEAVES_ACCOUNT で断る（何も変えない）
 * 同じ id のまま移る。移した先に同じ id が先にあれば（札など）置き換える。
 * @returns { host, account } 変えたあとの 2 つの層（保存する形）
 */
export function moveInstruction(host, account, { id, to, leaveAccount } = {}) {
  if (typeof id !== 'string' || (to !== 'account' && to !== 'host')) throw new Error(t('plyInstructions.invalid'));
  if (isBuiltin(id)) throw new Error(t('plyInstructions.builtinMove'));
  const eff = layerInstructions(host, account).find(i => i.id === id);
  if (!eff) throw new Error(t('plyInstructions.notFound'));
  const { layer, ...value } = eff;
  const full = {};
  for (const f of [...CONTENT_FIELDS, 'on', 'places']) if (value[f] !== undefined) full[f] = value[f];
  const item = { id, ...full };
  if (to === 'account') {
    const own = host.find(i => i.id === id);
    if (layer.account || !own || isStub(own)) throw new Error(t('plyInstructions.notMovable'));
    if (account.length >= MAX_ITEMS) throw new Error(t('plyInstructions.tooMany', { count: MAX_ITEMS }));
    return { host: host.filter(i => i.id !== id), account: [...account, { ...item, on: own.on !== false, ...(own.places !== undefined ? { places: own.places } : {}) }] };
  }
  if (!layer.account) throw new Error(t('plyInstructions.notMovable'));
  if (leaveAccount !== true) throw Object.assign(new Error(t('plyInstructions.leavesAccount')), { code: 'LEAVES_ACCOUNT' });
  const at = host.findIndex(i => i.id === id);
  const nextHost = host.map(i => ({ ...i }));
  if (at >= 0) nextHost[at] = item; else nextHost.push(item);
  return { host: nextHost, account: account.filter(i => i.id !== id) };
}

/**
 * アカウントの層の状態ファイル（instructions.json）から、廃止した既定の指示を 1 回だけ外す。
 * ファイルが無ければ undefined（update に書かせない）。済んだ印は同じファイルの migrations に残し、ほかの欄は残す。
 */
export function migrateRetiredDefaultInstructionsFile(value, migration = 'retired-default-instructions') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const done = Array.isArray(value.migrations) ? value.migrations : [];
  if (done.includes(migration)) return undefined;
  const items = Array.isArray(value.items) ? value.items : [];
  const kept = items.filter(item => !RETIRED_DEFAULT_INSTRUCTION_IDS.includes(item?.id));
  return { value: { ...value, items: kept, migrations: [...done, migration] }, count: items.length - kept.length };
}
