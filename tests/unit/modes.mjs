// 承認モードの軸（core/modes.mjs）の解決規則を表で固定する。
// ここが崩れると、委譲した子が親より強い権限で黙って動く。
import assert from 'node:assert/strict';
import { canDelegate, modePosition, narrowestMode, resolveDelegatedMode, knownMode, startingMode, carryMode, carryModeCautious, cautiousMode, modeFor, scopeRank, autonomyRank } from '../../core/modes.mjs';
import { resolveBotRoutingMode } from '../../core/bots/routing.mjs';
import { defaultModeOf, pickMode } from '../../web/mode-defaults.mjs';
import { backend as pleiadAgent } from '../../core/backends/pleiad-agent.mjs';
import { backend as claude } from '../../core/backends/claude.mjs';
import { backend as codex } from '../../core/backends/codex.mjs';
import { backend as antigravity } from '../../core/backends/antigravity.mjs';
import { backend as devin } from '../../core/backends/devin.mjs';
import { backend as copilot } from '../../core/backends/copilot.mjs';
import { backend as grok } from '../../core/backends/grok.mjs';
import { backend as opencode } from '../../core/backends/opencode.mjs';

export const name = 'modes';
export const title = '承認モードの2軸と、委譲したときの強さの引き継ぎ';

const BACKENDS = { claude, codex, antigravity };
const resolve = (parent, parentMode, childId) => resolveDelegatedMode({
  parentMode, parentModes: BACKENDS[parent].modes(), childModes: BACKENDS[childId].modes(),
});

// [親, 親のモード, 子, 期待する子のモード, escalation]
const TABLE = [
  ['codex',  'full',    'claude',      'auto',      false],   // never は claude に無いので judge まで
  ['claude', 'auto',    'codex',       'auto',      false],
  ['claude', 'default', 'codex',       'ask',       false],
  ['codex',  'ask',     'antigravity', 'plan',      false],   // agy も ACP の承認モードを持つので、親の強さに収まり、聞かない
  ['codex',  'yolo',    'antigravity', 'yolo',      false],   // 親が無制限なら超えない
  ['claude', 'default', 'claude',      'default',   false],
];

export default async function (t) {
  for (const [parent, parentMode, childId, mode, escalation] of TABLE) {
    const got = resolve(parent, parentMode, childId);
    t.ok(`${parent}/${parentMode} → ${childId} は ${mode}${escalation ? '（1回聞く）' : ''}`,
      got.mode === mode && got.escalation === escalation, `${got.mode} / escalation=${got.escalation} / ${got.reason}`);
  }

  const readonlyParents = [['claude', 'plan'], ['codex', 'readonly']];
  for (const [id, mode] of readonlyParents)
    t.ok(`${id}/${mode} からは委譲させない`, !canDelegate(BACKENDS[id].modes()[mode]));
  t.ok('触れる範囲を持つ親からは委譲できる', canDelegate(claude.modes().default) && canDelegate(codex.modes().yolo));

  // 知らないモード名・軸の宣言が無いモードでも落ちない。既定は弱い側（workspace / ask）。
  assert.deepEqual(modePosition(undefined), { scope: 'workspace', autonomy: 'ask', enforced: false });
  assert.deepEqual(modePosition({ label: 'x', scope: 'galaxy', autonomy: 'whenever' }), { scope: 'workspace', autonomy: 'ask', enforced: false });
  const unknownParent = resolveDelegatedMode({ parentMode: 'まだ無いモード', parentModes: claude.modes(), childModes: codex.modes() });
  t.ok('知らない親のモードは弱い側として扱う', unknownParent.mode === 'ask' && unknownParent.escalation === false, unknownParent.mode);
  const bare = resolveDelegatedMode({ parentMode: 'a', parentModes: { a: { label: '軸なし' } }, childModes: { x: { label: '軸なし' }, y: { label: '軸なし' } } });
  t.ok('軸の宣言が無い同士でも決まる', bare.mode === 'x' && bare.escalation === false, bare.mode);
  const empty = resolveDelegatedMode({ parentMode: 'default', parentModes: claude.modes(), childModes: {} });
  t.ok('モードを持たない相手でも落ちない', empty.mode === null && empty.escalation === false);
  t.ok('引数が欠けても落ちない', resolveDelegatedMode({}).mode === null);

  // 隠れた会話（心拍・夜の整理）のモード: readonly 以下でいちばん狭いもの。Claude は読むだけのモードを持たないので plan（none）
  t.ok('隠れた会話のモード: Claude は plan（none）・Codex は readonly・Antigravity は plan',
    narrowestMode(claude.modes()) === 'plan' && narrowestMode(codex.modes()) === 'readonly' && narrowestMode(antigravity.modes()) === 'plan',
    JSON.stringify([narrowestMode(claude.modes()), narrowestMode(codex.modes()), narrowestMode(antigravity.modes())]));
  t.ok('隠れた会話のモード: none と readonly があれば none、同じ範囲なら自律の弱いほう。モードが無くても落ちない',
    narrowestMode({ r: { scope: 'readonly', autonomy: 'judge' }, n: { scope: 'none', autonomy: 'judge' } }) === 'n'
      && narrowestMode({ j: { scope: 'readonly', autonomy: 'judge' }, a: { scope: 'readonly', autonomy: 'ask' } }) === 'a'
      && narrowestMode({ w: { label: '軸なし' } }) === null && narrowestMode(undefined) === null);

  // Pleiad Agent の選べるモードは 3 つ。外したモードの会話は近いものへ寄せ、知らない値は強い始まりのモードへ落とさない
  const agentModes = pleiadAgent.modes();
  t.ok('Pleiad Agent のモードは毎回確認・読むだけ・全部許可の 3 つ', Object.keys(agentModes).join() === 'default,plan,bypass', Object.keys(agentModes).join());
  t.ok('Pleiad Agent のモードの名前は訳した文言（英語の固定の文字を出さない）',
    Object.values(agentModes).every(m => m.label && !['auto', 'Read-only', 'Bypass'].includes(m.label) && m.note && m.short),
    JSON.stringify(Object.values(agentModes).map(m => m.label)));
  const remap = [['auto', 'default'], ['acceptEdits', 'default'], ['readonly', 'plan'], ['default', 'default'], ['plan', 'plan'], ['bypass', 'bypass']];
  for (const [old, now] of remap) t.ok(`Pleiad Agent の ${old} の会話は ${now}`, knownMode(agentModes, old) === now, String(knownMode(agentModes, old)));
  t.ok('知らないモード名・原型のキーは寄せ先が無い', knownMode(agentModes, 'yolo') === null && knownMode(agentModes, 'constructor') === null && knownMode(agentModes, undefined) === null);
  // 何も選んでいない会話は Bypass（範囲が全部・聞かない）から始まる。保存したモードは server の resolveMode が先に使う
  t.ok('Pleiad Agent は全部許可から始まる（ほかのエージェントと同じ）', startingMode(agentModes) === 'bypass' && defaultModeOf(agentModes) === 'bypass');
  t.ok('Claude・Codex・Antigravity も Bypass から始まる',
    startingMode(claude.modes()) === 'bypass' && startingMode(codex.modes()) === 'yolo' && startingMode(antigravity.modes()) === 'yolo',
    JSON.stringify([startingMode(claude.modes()), startingMode(codex.modes()), startingMode(antigravity.modes())]));
  const cloudModes = { default: { scope: 'workspace', autonomy: 'ask' }, plan: { scope: 'readonly', autonomy: 'ask', aliases: ['readonly'] }, bypass: { scope: 'full', autonomy: 'never' } };
  t.ok('画面: 何も選んでいなければ Bypass', pickMode(cloudModes, undefined) === 'bypass' && pickMode(cloudModes, '') === 'bypass');
  t.ok('画面: 選んだもの・外したモードはそのまま寄せ、知らない値は default へ落とす（全部許可へ広げない）',
    pickMode(cloudModes, 'plan') === 'plan' && pickMode(cloudModes, 'readonly') === 'plan' && pickMode(cloudModes, 'yolo') === 'default');
  const marked = { default: { scope: 'workspace', autonomy: 'ask', isDefault: true }, bypass: { scope: 'full', autonomy: 'never' } };
  t.ok('isDefault の印があればそれが先（試験のエージェントは聞く側から始める）', startingMode(marked) === 'default');
  t.ok('Bypass が無ければ default、それも無ければ先頭',
    startingMode({ plan: { scope: 'readonly' }, default: { scope: 'workspace' } }) === 'default' && startingMode({ ask: {}, plan: { scope: 'readonly' } }) === 'ask');
  // 自動選択で agent が替わるときのモード（carryMode）: 前の強さを超えない。語彙に無い保存値は弱い側。
  const rank = (modes, id) => { const p = modePosition(modes[id]); return [scopeRank(p.scope), autonomyRank(p.autonomy)]; };
  const over = [];
  for (const [fromId, from] of Object.entries(BACKENDS)) for (const [toId, to] of Object.entries(BACKENDS)) for (const fromMode of Object.keys(from.modes())) {
    const got = carryMode({ fromModes: from.modes(), fromMode, toModes: to.modes() });
    const decided = resolveDelegatedMode({ parentMode: fromMode, parentModes: from.modes(), childModes: to.modes() });
    const [fs, fa] = rank(from.modes(), fromMode); const [ts, ta] = got ? rank(to.modes(), got) : [-1, -1];
    // 前の強さに収まる相手のモードがあるなら、それを超えない。収まるものが 1 つも無いとき（Claude の plan → Codex など）は相手のいちばん弱いもの
    if (got !== decided.mode || (decided.reason !== 'over-limit' && (ts > fs || ta > fa))) over.push(`${fromId}/${fromMode} → ${toId}/${got}`);
  }
  t.ok('自動選択で agent が替わっても、前のモードより強いモードにならない（全部の組み合わせ。収まるものが無いときだけ相手のいちばん弱いもの）', over.length === 0, over.join(' | '));
  t.ok('Claude の bypass → Codex は同じ強さの yolo（強くはならない）・Claude の default → Codex は ask',
    carryMode({ fromModes: claude.modes(), fromMode: 'bypass', toModes: codex.modes() }) === 'yolo'
      && carryMode({ fromModes: claude.modes(), fromMode: 'default', toModes: codex.modes() }) === 'ask');
  t.ok('保存値が前の語彙に無いときは弱い側（作業場所・毎回聞く）に落ちる。保存値が無ければ null（始まりのモードに任せる）',
    carryMode({ fromModes: claude.modes(), fromMode: 'まだ無いモード', toModes: codex.modes() }) === 'ask'
      && carryMode({ fromModes: claude.modes(), fromMode: '', toModes: codex.modes() }) === null
      && carryMode({ fromModes: claude.modes(), fromMode: undefined, toModes: codex.modes() }) === null);
  t.ok('別名の保存値（Pleiad Agent の auto → default）は別名を解いてから比べる',
    carryMode({ fromModes: agentModes, fromMode: 'auto', toModes: codex.modes() }) === 'ask');
  // 自動選択を切って控えた agent へ戻すときも carryMode: 本物の modes で、どの組み合わせでも Bypass・yolo のような始まりのモードへ広がらない
  const widened = [];
  for (const [fromId, from] of Object.entries(BACKENDS)) for (const [toId, to] of Object.entries(BACKENDS)) {
    if (fromId === toId) continue;
    for (const fromMode of Object.keys(from.modes())) {
      const got = carryMode({ fromModes: from.modes(), fromMode, toModes: to.modes() });
      const start = startingMode(to.modes());
      const [fs, fa] = rank(from.modes(), fromMode); const [ss, sa] = rank(to.modes(), start);
      // 始まりのモードが前より強いのに、それになる組み合わせがあってはならない
      if ((ss > fs || sa > fa) && got === start) widened.push(`${fromId}/${fromMode} → ${toId}/${got}`);
    }
  }
  t.ok('agent が替わるとき、前より強い始まりのモード（Bypass・yolo）にはならない（本物の modes の全組み合わせ）', widened.length === 0, widened.join(' | '));
  t.ok('Claude の plan → Codex は、始まりの yolo ではなく readonly。Codex の readonly → Claude は plan',
    carryMode({ fromModes: claude.modes(), fromMode: 'plan', toModes: codex.modes() }) === 'readonly'
      && carryMode({ fromModes: codex.modes(), fromMode: 'readonly', toModes: claude.modes() }) === 'plan',
    JSON.stringify([carryMode({ fromModes: claude.modes(), fromMode: 'plan', toModes: codex.modes() }), carryMode({ fromModes: codex.modes(), fromMode: 'readonly', toModes: claude.modes() })]));
  // bot の保存したモードを読む経路は modeFor 1 つ: '' は始まりのモード（Bypass）・語彙に無い値は控えめなもの・保存値はそのまま
  t.ok('modeFor: 保存が無ければ Bypass・外したモードは控えめなもの・保存値はそのまま',
    modeFor(claude.modes(), '') === 'bypass' && modeFor(claude.modes(), 'yolo') === 'default' && modeFor(claude.modes(), 'plan') === 'plan' && modeFor(codex.modes(), '') === 'yolo');
  const sameBackend = (id) => ({ id, modes: () => BACKENDS[id].modes() });
  t.ok('resolveBotRoutingMode: 保存が空の bot も modeFor と同じ（Claude の Bypass → Codex の yolo）。語彙に無い値は控えめなもの（強くならない）',
    resolveBotRoutingMode('', sameBackend('claude'), sameBackend('claude')) === 'bypass'
      && resolveBotRoutingMode('', sameBackend('claude'), sameBackend('codex')) === 'yolo'
      && resolveBotRoutingMode('yolo', sameBackend('claude'), sameBackend('codex')) === 'ask');
  t.ok('Claude の会話から委譲した Pleiad Agent の子は、親の強さを超えない',
    resolveDelegatedMode({ parentMode: 'default', parentModes: claude.modes(), childModes: agentModes }).mode === 'default'
      && resolveDelegatedMode({ parentMode: 'bypass', parentModes: claude.modes(), childModes: agentModes }).mode === 'bypass');

  // bot・ルーティンのモードの写し（carryModeCautious）。実際のエージェントの表どうしを全部回す。
  const all = { claude, codex, antigravity, devin, copilot, grok, opencode, 'pleiad-agent': pleiadAgent };
  const stronger = (after, before) => {
    const a = modePosition(after), b = modePosition(before);
    return scopeRank(a.scope) > scopeRank(b.scope) || autonomyRank(a.autonomy) > autonomyRank(b.autonomy);
  };
  const problems = [];
  for (const [fromId, from] of Object.entries(all)) for (const [toId, to] of Object.entries(all)) for (const id of Object.keys(from.modes())) {
    const got = carryModeCautious({ fromModes: from.modes(), fromMode: id, toModes: to.modes() });
    const label = `${fromId}/${id} → ${toId}/${got.mode}`;
    const before = from.modes()[id];
    if (!got.mode || !got.entry) { problems.push(`${label}: モードが決まらない`); continue; }
    const bp = modePosition(before), gp = modePosition(got.entry);
    if (bp.scope === 'full' && bp.autonomy === 'never' && !(gp.scope === 'full' && gp.autonomy === 'never')) problems.push(`${label}: 確認なしが確認なしでない`);
    if (canDelegate(before) && !canDelegate(got.entry) && got.mode !== cautiousMode(to.modes())) problems.push(`${label}: 書けるモードが書けないモードになった`);
    // 書ける元では、強くなるのは控えめなモードに寄せたときだけで、その自律は ask。
    // 読むだけ・計画のみの元では、読める範囲の違いは残ることがあるが、書けるモードへは広がらない。
    if (canDelegate(before) && stronger(got.entry, before) && !(got.cautious && gp.autonomy === 'ask')) problems.push(`${label}: 控えめなモード以外で強くなった`);
    if (!canDelegate(before) && canDelegate(got.entry)) problems.push(`${label}: 読むだけから書けるモードになった`);
  }
  t.ok('bot・ルーティンのモード写し: 実際のエージェントの全組み合わせで、確認なしは保ち・書けるものは書けるか控えめ・読むだけは書けない', problems.length === 0, problems.join(' | '));

  const examples = [
    ['default', 'codex', 'ask'], ['default', 'antigravity', 'default'], ['default', 'devin', 'ask'],
    ['auto', 'codex', 'auto'], ['auto', 'antigravity', 'default'], ['auto', 'grok', 'ask'], ['auto', 'copilot', 'ask'],
    ['bypass', 'codex', 'yolo'], ['bypass', 'antigravity', 'yolo'], ['bypass', 'devin', 'bypass'], ['bypass', 'grok', 'bypass'], ['bypass', 'copilot', 'bypass'],
  ];
  for (const [fromMode, toId, want] of examples) {
    const got = carryModeCautious({ fromModes: claude.modes(), fromMode, toModes: all[toId].modes() });
    t.ok(`Claude の ${fromMode} → ${toId} は ${want}`, got.mode === want, `${got.mode} / cautious=${got.cautious}`);
  }
  t.ok('同じ名前が同じ強さなら写し先でも同じ名前を残す（Claude の acceptEdits → Claude）',
    carryModeCautious({ fromModes: claude.modes(), fromMode: 'acceptEdits', toModes: claude.modes() }).mode === 'acceptEdits');
  t.ok('写した結果と同じ位置の同名なら残す（Claude の plan は none だが、Devin の plan は ask と同じ readonly）',
    carryModeCautious({ fromModes: claude.modes(), fromMode: 'plan', toModes: devin.modes() }).mode === 'plan');
  const renamed = { auto: { scope: 'workspace', autonomy: 'ask' }, judge: { scope: 'workspace', autonomy: 'judge' } };
  t.ok('同名でも強さが違えば名前を優先しない（Codex の auto と同じ強さのモードを選ぶ）',
    carryModeCautious({ fromModes: codex.modes(), fromMode: 'auto', toModes: renamed }).mode === 'judge');
  t.ok('保存が空なら null（呼び出し側が今までどおり既定のモードにする）',
    carryModeCautious({ fromModes: claude.modes(), fromMode: '', toModes: codex.modes() }).mode === null);
}
