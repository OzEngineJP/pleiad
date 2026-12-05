// 承認モードの軸（core/modes.mjs）の解決規則を表で固定する。
// ここが崩れると、委譲した子が親より強い権限で黙って動く。
import assert from 'node:assert/strict';
import { canDelegate, modePosition, narrowestMode, resolveDelegatedMode, knownMode, startingMode } from '../../core/modes.mjs';
import { defaultModeOf, pickMode } from '../../web/mode-defaults.mjs';
import { backend as pleiadAgent } from '../../core/backends/pleiad-agent.mjs';
import { backend as claude } from '../../core/backends/claude.mjs';
import { backend as codex } from '../../core/backends/codex.mjs';
import { backend as antigravity } from '../../core/backends/antigravity.mjs';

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
  t.ok('Claude の会話から委譲した Pleiad Agent の子は、親の強さを超えない',
    resolveDelegatedMode({ parentMode: 'default', parentModes: claude.modes(), childModes: agentModes }).mode === 'default'
      && resolveDelegatedMode({ parentMode: 'bypass', parentModes: claude.modes(), childModes: agentModes }).mode === 'bypass');
}
