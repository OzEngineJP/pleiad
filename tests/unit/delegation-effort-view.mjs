// 設定 › 委譲の思考の強さ（web/delegation-effort.mjs・web/ui/channels/RoutingLevels.tsx）と、委譲カードの内訳の一言（effortLine）。
// 決め方は core の decideEffort と同じ答えになること（画面が見せる強さ = 子が走る強さ）。DOM は最小のスタブ（開く・選ぶ・保存の送信まで）
import assert from 'node:assert/strict';
import { EFFORT_LEVELS, fitEffort, candidateEffort, tierEffort, withEffort } from '../../web/delegation-effort.mjs';
import { decideEffort, normalizeSettings } from '../../core/delegation-routing.mjs';
import { effortLine, routingDetail, pinnedDetail } from '../../web/delegation-routing-view.mjs';
import { diffFromDefaults } from '../../web/routing-patch.mjs';

export const name = 'delegation-effort-view';
export const title = '委譲の思考の強さの画面: 選択肢・由来の文・保存する差分・選べない候補・内訳の一言。決め方は core と同じ答え';

const CLAUDE = { levels: ['low', 'medium', 'high', 'xhigh', 'max'], fixed: null };
const CODEX = { levels: ['low', 'medium', 'high', 'xhigh'], fixed: null };
const SONNET = { levels: ['low', 'medium', 'high', 'max'], fixed: null };
const NONE = { levels: [], fixed: null };
const FIXED = { levels: [], fixed: 'high' };
const FIXED_XHIGH = { levels: [], fixed: 'xhigh' };

export default async function (t) {
  // ---- 決め方（画面と core が同じ答えを出す）
  const settings = normalizeSettings({ tiers: { t3: ['claude:sonnet', 'codex:gpt-6-sol', 'claude:opus'] }, efforts: { t3: { '*': 'max', 'claude:opus': 'low', 'claude:sonnet': '' } } });
  let same = true;
  for (const [candidate, capability, conversation] of [['claude:sonnet', SONNET, 'high'], ['codex:gpt-6-sol', CODEX, ''], ['claude:opus', CLAUDE, 'high'], ['claude:sonnet', NONE, 'high']]) {
    const ui = candidateEffort({ settings, tier: 't3', candidate, capability, conversation });
    const core = decideEffort({ settings, tier: 't3', candidate, capability });
    const coreValue = core.send === undefined ? (conversation && fitEffort(capability.levels, conversation)) || null : core.effort;
    if (ui.kind === 'none' ? core.source !== 'none' : (ui.value ?? null) !== coreValue || ui.source !== core.source) same = false;
  }
  t.ok('画面が見せる強さは、子を作るときに決まる強さ（decideEffort）と同じ答え', same);
  t.ok('語彙は core と同じ', EFFORT_LEVELS.join() === 'low,medium,high,xhigh,max');
  const base = normalizeSettings({});
  const sonnet = candidateEffort({ settings: base, tier: 't2', candidate: 'claude:sonnet', capability: SONNET, conversation: 'high' });
  t.ok('レベルの既定のとき: 値・由来 tier・選べる強さはそのモデルが持つものだけ（Sonnet に xhigh は無い）', sonnet.kind === 'level' && sonnet.value === 'medium' && sonnet.source === 'tier'
    && sonnet.options.join() === 'low,medium,high,max' && sonnet.changed === false && sonnet.own === undefined && !('asked' in sonnet));
  const asked = candidateEffort({ settings: normalizeSettings({ efforts: { t3: { '*': 'xhigh' } } }), tier: 't3', candidate: 'claude:sonnet', capability: SONNET, conversation: 'high' });
  t.ok('持たない強さに合わせたら、元の強さ（asked）を持つ（xhigh → high）', asked.value === 'high' && asked.asked === 'xhigh' && asked.source === 'tier');
  const over = candidateEffort({ settings: normalizeSettings({ tiers: { t2: ['claude:sonnet'] }, efforts: { t2: { 'claude:sonnet': 'high' } } }), tier: 't2', candidate: 'claude:sonnet', capability: SONNET });
  t.ok('レベルの既定と違う上書きは changed（青い字）。レベルの既定と同じ値の上書きは changed にしない', over.changed === true && over.source === 'override'
    && candidateEffort({ settings: normalizeSettings({ tiers: { t2: ['claude:sonnet'] }, efforts: { t2: { 'claude:sonnet': 'medium' } } }), tier: 't2', candidate: 'claude:sonnet', capability: SONNET }).changed === false);
  const conv = candidateEffort({ settings: normalizeSettings({ tiers: { t2: ['claude:sonnet'] }, efforts: { t2: { 'claude:sonnet': '' } } }), tier: 't2', candidate: 'claude:sonnet', capability: SONNET, conversation: 'high' });
  t.ok('会話の既定に従うとき: 今の会話の既定の値（そのモデルに合わせた値）を出す', conv.source === 'conversation' && conv.value === 'high' && conv.conversationValue === 'high' && conv.changed === true);
  t.ok('会話の既定が未設定なら値は null', candidateEffort({ settings: normalizeSettings({ tiers: { t4: ['codex:gpt-6.3-astra'] }, efforts: { t4: { 'codex:gpt-6.3-astra': '' } } }), tier: 't4', candidate: 'codex:gpt-6.3-astra', capability: CODEX, conversation: '' }).value === null);
  t.ok('強さを持たない候補は none・モデル名に入る候補は fixed（選ばせない）', candidateEffort({ settings: base, tier: 't1', candidate: 'claude:haiku', capability: NONE }).kind === 'none'
    && candidateEffort({ settings: base, tier: 't1', candidate: 'antigravity:gemini-3.8-flash-high', capability: FIXED }).kind === 'fixed'
    && candidateEffort({ settings: base, tier: 't1', candidate: 'antigravity:gemini-3.8-flash-high', capability: FIXED }).value === 'high');
  const hx = candidateEffort({ settings: base, tier: 't1', candidate: 'antigravity:gemini-4-hydrogen-xhigh', capability: FIXED_XHIGH });
  t.ok('Hydrogen の xhigh の id は固定の強さ xhigh として出す（選ばせない。core の decideEffort と同じ）', hx.kind === 'fixed' && hx.value === 'xhigh'
    && decideEffort({ settings: base, tier: 't1', candidate: 'antigravity:gemini-4-hydrogen-xhigh', capability: FIXED_XHIGH }).effort === 'xhigh');
  t.ok('持ち方が分からない候補（使えないエージェント）は語彙全部を選べる', candidateEffort({ settings: base, tier: 't1', candidate: 'claude:x', capability: undefined }).options.join() === EFFORT_LEVELS.join());
  t.ok('レベルの既定の表示: 値と、既定から外れているか', tierEffort({ settings: normalizeSettings({ efforts: { t3: { '*': 'high' } } }), defaults: base, tier: 't3' }).changed === true
    && tierEffort({ settings: base, defaults: base, tier: 't3' }).changed === false
    && tierEffort({ settings: normalizeSettings({ levels: [{ id: 'extra', name: '' }] }), defaults: base, tier: 'extra' }).value === '');
  const next = withEffort(base.efforts, 't3', 'claude:sonnet', 'low');
  t.ok('上書きを足す・外す（undefined）・会話の既定に従う（空）。元は変えない', next.t3['claude:sonnet'] === 'low' && base.efforts.t3['claude:sonnet'] === undefined
    && !('claude:sonnet' in withEffort(next, 't3', 'claude:sonnet', undefined).t3) && withEffort(base.efforts, 't3', 'claude:sonnet', '').t3['claude:sonnet'] === '');
  t.ok('既定と同じ行は送らず、全部既定なら null（既定値を凍らせない）', diffFromDefaults(base.efforts, base.efforts) === null
    && JSON.stringify(diffFromDefaults({ ...base.efforts, t3: { '*': 'high' } }, base.efforts)) === '{"t3":{"*":"high"}}');

  // ---- 内訳の一言
  const routing = { mode: 'auto', kind: 'implement', difficulty: 'mid', baseTier: 't3', tier: 't3', target: { backend: 'claude', model: 'sonnet', account: '', effort: 'medium' },
    effortSource: 'tier', effortTier: 't3', skipped: [], signals: null };
  t.ok('由来がレベルの既定: 「medium · レベル 3 の既定」', effortLine(routing) === 'medium · レベル 3 の既定', effortLine(routing));
  t.ok('上書き・会話の既定・モデル名・調整なし・依頼元が変更', effortLine({ ...routing, effortSource: 'override' }) === 'medium · この候補の設定'
    && effortLine({ ...routing, effortSource: 'conversation', target: { ...routing.target, effort: 'high' } }) === 'high · 会話の既定'
    && effortLine({ ...routing, effortSource: 'conversation', target: { ...routing.target, effort: null } }) === '会話の既定（強さは指定なし）'
    && effortLine({ ...routing, effortSource: 'model', target: { ...routing.target, effort: 'high' } }) === 'high · モデル名で決まる'
    && effortLine({ ...routing, effortSource: 'none', target: { ...routing.target, effort: null } }) === '調整なし'
    && effortLine({ ...routing, effortSource: 'parent', target: { ...routing.target, effort: 'low' } }) === 'low · 依頼元が変更');
  t.ok('合わせたときはその旨を添える（high がこのモデルに無いので medium に合わせた）', effortLine({ ...routing, effortAsked: 'high' }) === 'medium · レベル 3 の既定 · high がこのモデルに無いので medium に合わせた');
  t.ok('振り分けが強さを決める前の記録は、強さが分かればその値だけ、無ければ何も出さない', effortLine({ target: { effort: 'high' } }) === 'high' && effortLine({ target: { backend: 'claude', model: 'opus' } }) === '' && effortLine(null) === '');
  let displayedCandidates;
  const showCandidates = (_host, rows) => { displayedCandidates = rows; };
  const detail = routingDetail(routing, { showCandidates });
  const facts = detail.querySelectorAll('dt').map(x => x.textContent);
  t.ok('内訳の格子と React に渡す候補の両方に思考の強さを出す', facts.includes('思考の強さ') && detail.textContent.includes('medium · レベル 3 の既定') && displayedCandidates[0].state === 'medium · 使った');
  const oldDetail = routingDetail({ ...routing, effortSource: undefined, target: { ...routing.target, effort: undefined } }, { showCandidates });
  t.ok('強さの記録が無い古いタスクの内訳には出さない', !oldDetail.querySelectorAll('dt').map(x => x.textContent).includes('思考の強さ')
    && displayedCandidates[0].state === '使った');
  const manual = pinnedDetail({ mode: 'manual', kind: 'implement', target: { backend: 'claude', model: 'sonnet', effort: 'medium' }, effortSource: 'tier', effortTier: 't3' }, {});
  t.ok('人が選び直した・固定の内訳にも強さを出す', manual.textContent.includes('medium · レベル 3 の既定')
    && pinnedDetail({ mode: 'pinned', kind: 'implement', target: { backend: 'claude', model: 'opus', effort: 'low' } }, {}).textContent.includes('low'));

}
