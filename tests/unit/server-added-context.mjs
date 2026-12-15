// Pleiad の指示（core/pleiad-instructions.mjs）の保存とターンへの反映を確かめる。LLM は呼ばない。
import { agentT } from '../../core/i18n.mjs';
import { AGENTS, normalizePlyInstructions, resolvePlyInstructions, itemText, turnInstructions, changePlyInstructions } from '../../core/pleiad-instructions.mjs';

export const name = 'server-added-context';
export const title = 'Pleiad の指示: 利用者が足した指示だけを読み、届ける';

const custom = (over = {}) => ({ id: 'u-test01', name: '自分の指示', body: '本文', target: 'all', agents: [...AGENTS], on: true, ...over });

export default async function (t) {
  t.ok('既定の指示は持たない', normalizePlyInstructions(undefined).length === 0);
  t.ok('壊れた項目と廃止した既定（todos・child・codexPolicy・ask）は黙って落とす',
    normalizePlyInstructions({ items: [{ id: 'todos', on: true }, { id: 'child', on: false }, { id: 'codexPolicy' }, { id: 'ask' }, { id: 'u-bad01', name: 'x' }] }).length === 0);
  const former = normalizePlyInstructions({ items: [{ id: 'delegate', on: false, body: '- 3 ファイルまでは自分でやる。' }] }, 'en');
  t.ok('前の版の delegate の本文を編集していたら、自分で足した指示として残す', former.length === 1 && former[0].id === 'u-delegate' && former[0].on === false
    && former[0].name === agentT('en', 'guide.formerDelegateName') && former[0].target === 'parent' && former[0].agents.join() === 'claude,codex');
  const list = normalizePlyInstructions({ items: [custom()] });
  const resolved = resolvePlyInstructions(list, 'ja');
  t.ok('利用者が足した指示は custom としてそのまま読む', resolved.length === 1 && resolved[0].tag === 'custom' && resolved[0].modified === false);
  const text = itemText('ja', resolved[0]);
  t.ok('入れる文は見出しと本文', text === `${agentT('ja', 'guide.heading', { name: '自分の指示' })}\n本文`);
  for (const child of [false, true]) {
    const rows = turnInstructions({ list, locale: 'ja', agent: 'claude', child, supported: true, canDelegate: true, bridge: true });
    t.ok(`all の指示は${child ? '子' : '依頼元'}にも入る`, rows[0].inserted === true && rows[0].text === text);
  }
  const childOnly = normalizePlyInstructions({ items: [custom({ id: 'u-child1', target: 'child' })] });
  t.ok('子だけの指示は依頼元で理由 target', turnInstructions({ list: childOnly, locale: 'ja', agent: 'claude', child: false, supported: true })[0].reason === 'target');
  const off = changePlyInstructions(list, { action: 'toggle', id: 'u-test01', on: false }, 'ja');
  t.ok('切った指示は理由 off', turnInstructions({ list: off, locale: 'ja', agent: 'claude', child: false, supported: true })[0].reason === 'off');
  t.ok('能力の印が無いエージェントには渡さない', turnInstructions({ list, locale: 'ja', child: false, supported: false }) === null);
}
