// ターンの料金の宛て先（core/plus/turn-billing.mjs・料金 v2）: 払うワークスペースは会話の記録の値だけ、出どころの優先、使った人は文字列だけ。
import assert from 'node:assert/strict';
import { turnBilling, conversationBilling, requesterTurnBilling, botInternalBilling } from '../../core/plus/turn-billing.mjs';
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

  assert.deepEqual(botInternalBilling(null), { tenantId: null, purpose: 'conversation', source: 'internal', unavailable: true });
  assert.deepEqual(botInternalBilling({ workspaceId: W, workspaceUnavailable: true }), { tenantId: W, purpose: 'conversation', source: 'internal', unavailable: true });
  assert.equal(botInternalBilling({ workspaceUnavailable: true }).unavailable, true);
  assert.equal(botInternalBilling({ workspaceId: null, workspaceUnavailable: true }).unavailable, true);
  assert.deepEqual(botInternalBilling({}), { tenantId: null, purpose: 'conversation', source: 'internal' });
  assert.deepEqual(botInternalBilling({ workspaceId: W }), { tenantId: W, purpose: 'conversation', source: 'internal' });
  assert.deepEqual(botInternalBilling({ workspaceId: 'personal' }), { tenantId: 'personal', purpose: 'conversation', source: 'internal' });
  t.ok('bot の内部呼び出しは、行なしを不明、控え不明を unavailable、個人を null、組織をその tenantId に写す（古い personal の文字列は今までどおり正規化しない）', true);

  // 会話の記録から払い先を読む: 記録があって workspaceId が無いときだけ個人。読めない・記録が無いときは個人へ寄せず unavailable
  assert.equal(turnBilling({ unavailable: true }).unavailable, true);
  assert.ok(!('unavailable' in turnBilling()));
  const rows = { org: { found: true, workspaceId: W }, mine: { found: true, workspaceId: null }, none: { found: false, workspaceId: null } };
  const lookup = async id => { if (id === 'broken') throw new Error('unreadable'); return rows[id] ?? rows.none; };
  assert.deepEqual(await conversationBilling(lookup, 'org', { purpose: 'title', internal: true }),
    { tenantId: W, purpose: 'title', source: 'internal' });
  assert.deepEqual(await conversationBilling(lookup, 'mine'), { tenantId: null, purpose: 'conversation', source: 'conversation' });
  for (const id of ['none', 'broken']) {
    const b = await conversationBilling(lookup, id, { actorUid: 'u1', bot: true });
    assert.deepEqual(b, { tenantId: null, actorUid: 'u1', purpose: 'conversation', source: 'bot', unavailable: true });
  }
  assert.deepEqual(await conversationBilling(lookup, null), { tenantId: null, purpose: 'conversation', source: 'conversation' });
  assert.equal((await conversationBilling(lookup, 'org', { workspaceId: 'forged', unavailable: true })).tenantId, W, '呼び側の workspaceId・unavailable は読まない');
  assert.ok(!('unavailable' in await conversationBilling(lookup, 'org', { unavailable: true })));
  t.ok('会話の記録が読めない・無いときは個人へ寄せず unavailable。記録があって workspaceId が無い会話だけ個人', true);

  // ほかの端末の会話から任された分（ホストに依頼元の記録は無い）: 端末が載せた払う先から決める
  assert.equal(requesterTurnBilling(undefined, { purpose: 'judge' }), null, '載せない古い端末は null（呼ぶ側はこれまでどおり個人）');
  assert.equal(requesterTurnBilling(null), null);
  assert.deepEqual(requesterTurnBilling({ workspaceId: W }, { purpose: 'judge' }), { tenantId: W, purpose: 'judge', source: 'conversation' });
  assert.deepEqual(requesterTurnBilling({ workspaceId: null }, { purpose: 'judge' }), { tenantId: null, purpose: 'judge', source: 'conversation' });
  assert.deepEqual(requesterTurnBilling({ unavailable: true }, { purpose: 'judge' }), { tenantId: null, purpose: 'judge', source: 'conversation', unavailable: true });
  assert.equal(requesterTurnBilling({ workspaceId: W }, { workspaceId: 'forged', unavailable: true }).tenantId, W, '呼び側の workspaceId・unavailable は読まない');
  assert.ok(!('unavailable' in requesterTurnBilling({ workspaceId: W }, { unavailable: true })));
  t.ok('ほかの端末から任された分は、端末が載せた払う先（組織・個人）で払い、払えない印は止め、載せない古い端末は個人のまま', true);
}
