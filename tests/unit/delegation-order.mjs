import assert from 'node:assert/strict';
import { moveItem } from '../../web/reorder.mjs';
import { applyPatch, diffFromDefaults } from '../../web/routing-patch.mjs';
import { normalizeSettings } from '../../core/delegation-routing.mjs';

export const name = 'delegation-order';
export const title = '委譲候補の並べ替え: 移動の規則と、既定に戻るときは既定値を凍らせない差分';

export default async function (t) {
  const original = ['fake:a', 'fake:b', 'fake:c'];
  assert.deepEqual(moveItem(original, 'fake:c', 0), ['fake:c', 'fake:a', 'fake:b']);
  assert.deepEqual(moveItem(original, 'fake:a', 2), ['fake:b', 'fake:c', 'fake:a']);
  t.ok('選んだ候補だけを動かす', true);
  t.ok('範囲外や消えた候補の順序は保存しない', moveItem(original, 'x', 0) === null && moveItem(original, 'fake:a', -1) === null
    && moveItem(original, 'fake:a', 3) === null && moveItem(original, 'fake:a', NaN) === null && original.join() === 'fake:a,fake:b,fake:c');
  const defaults = normalizeSettings({ tiers: { t1: original } });
  const same = diffFromDefaults(defaults.tiers, defaults.tiers);
  const changed = diffFromDefaults({ ...defaults.tiers, t1: ['fake:c', 'fake:a', 'fake:b'] }, defaults.tiers);
  t.ok('既定の順序へ戻したときは null、変えた段だけを送る', same === null && Object.keys(changed).join() === 't1');
  const settings = applyPatch(defaults, { tiers: changed }, defaults);
  t.ok('段のパッチはほかの段を保って重なる', settings.tiers.t1.join() === 'fake:c,fake:a,fake:b' && settings.tiers.t2.join() === defaults.tiers.t2.join());
  // フォルダーの範囲で項目を外す（null）と、既定ではなく親（この PC で効く値）を受け継ぐ（α8: レベル 1 が既定の一部だけになった）
  const parent = { ...defaults, tiers: { ...defaults.tiers, t1: ['fake:b'] } };
  const inherited = applyPatch(settings, { tiers: null }, defaults, parent);
  const fallback = applyPatch(settings, { tiers: null }, defaults);
  t.ok('null の項目は、親があれば親の値、無ければ既定の値になる', inherited.tiers.t1.join() === 'fake:b' && fallback.tiers.t1.join() === original.join());
  inherited.tiers.t1.push('fake:x');
  t.ok('受け継いだ値は親の写しで、親を書き換えない', parent.tiers.t1.join() === 'fake:b');
}
