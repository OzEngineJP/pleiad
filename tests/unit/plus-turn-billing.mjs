// ターンの料金の宛て先（core/plus/turn-billing.mjs・料金 v2）: 払うワークスペースは会話の記録の値だけ、出どころの優先、使った人は文字列だけ。
import assert from 'node:assert/strict';
import { turnBilling } from '../../core/plus/turn-billing.mjs';
import { RUN_ARG_PLUMBING } from '../../core/backends/contract.mjs';

export const name = 'plus-turn-billing';
export const title = 'ターンの料金の宛て先: 払うワークスペース・出どころ・使った人の組み立てと、バックエンドの契約への登録';

export default async function (t) {
  const W = '33333333-3333-4333-8333-333333333333';
  assert.deepEqual(turnBilling(), { tenantId: null, purpose: 'conversation', source: 'conversation' });
  assert.deepEqual(turnBilling({ workspaceId: W }), { tenantId: W, purpose: 'conversation', source: 'conversation' });
  t.ok('ワークスペースが無い会話は tenantId null（個人）、あれば会話のワークスペースを写す', true);

  for (const bad of [undefined, null, '', 5, {}, ['x']]) assert.equal(turnBilling({ workspaceId: bad }).tenantId, null);
  t.ok('ワークスペースは文字列のときだけ使う', true);

  assert.equal(turnBilling({ bot: true }).source, 'bot');
  assert.equal(turnBilling({ bot: true, routine: true }).source, 'routine');
  assert.equal(turnBilling({ bot: true, routine: true, internal: true }).source, 'internal');
  assert.equal(turnBilling({ internal: true, purpose: 'title' }).purpose, 'title');
  t.ok('出どころは 内部 > ルーティン > bot > 会話', true);

  assert.equal(turnBilling({ workspaceId: W, actorUid: 'u1' }).actorUid, 'u1');
  for (const bad of [undefined, null, '', 5, {}]) assert.ok(!('actorUid' in turnBilling({ workspaceId: W, actorUid: bad })));
  t.ok('使った人は文字列のときだけ載せる（持ち主が自分の PC で使うときは載せない）', true);

  // 要求の本文・AI の出力・ツールの引数が宛て先に入る口は無い（引数は上の 6 つだけ）。余計な欄は読まない
  const forged = turnBilling({ workspaceId: W, tenantId: 'other', billing: { tenantId: 'other' }, actor: 'x' });
  assert.deepEqual(Object.keys(forged).sort(), ['purpose', 'source', 'tenantId']);
  assert.equal(forged.tenantId, W);
  t.ok('宛て先は決まった引数だけから作り、余計な欄（tenantId・actor など）は読まない', true);

  assert.ok(RUN_ARG_PLUMBING.has?.('billing') ?? RUN_ARG_PLUMBING.includes?.('billing'));
  t.ok('billing はバックエンドの契約の配管の引数に登録されている', true);
}
