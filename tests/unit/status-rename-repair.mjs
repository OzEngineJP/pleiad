// 改名の時に届かなかったホストの旧名を、各ホストの改名の記録から後で揃える純粋な関数（web/status-rename-repair.mjs）
import { planStatusRepair } from '../../web/status-rename-repair.mjs';
import { ownHostIdOrNull, setOwnHostSource } from '../../web/host-ref.mjs';

// 自分のホストの実 ID（hello で分かる。別名 'local' は無い）
const OWN = 'ownhostownhostownhoqgp5zic';

export const name = 'status-rename-repair';
export const title = '改名の補正: 旧名が残るホストだけ・新しい記録が勝つ・削除も直す・作り直した名前は直さない・届かないホストは直さない';

export default async function (t) {
  const previousOwn = ownHostIdOrNull();
  setOwnHostSource(() => OWN);
  try {
    await body(t);
  } finally {
    setOwnHostSource(() => previousOwn ?? '');
  }
}

async function body(t) {
  const T = (d) => `2026-03-${String(d).padStart(2, '0')}T00:00:00Z`;
  const rec = (from, to, day, by = 'human') => ({ from, to, at: T(day), by });
  const key = (a) => a.map((x) => `${x.hostId}:${x.from}>${x.to}`).join('|');

  // A は改名した（旧→新）。B は届かず旧名のまま。C は新しい名前だけ
  const plan = planStatusRepair([
    { hostId: 'A', statuses: ['新'], renames: [rec('旧', '新', 5)] },
    { hostId: 'B', statuses: ['旧', '別'], renames: [] },
    { hostId: 'C', statuses: ['新'], renames: [] },
  ]);
  t.ok('旧名がまだあるホストだけを直す', key(plan.actions) === 'B:旧>新', key(plan.actions));

  t.ok('旧名も新名も無いホストには何もしない', planStatusRepair([
    { hostId: 'A', statuses: [], renames: [rec('旧', '新', 5)] }, { hostId: 'B', statuses: ['別'], renames: [] }]).actions.length === 0);

  const chain = planStatusRepair([
    { hostId: 'A', statuses: ['C'], renames: [rec('A', 'B', 5), rec('B', 'C', 6)] },
    { hostId: 'B', statuses: ['A'], renames: [] },
    { hostId: 'C', statuses: ['B'], renames: [] },
  ]);
  t.ok('A→B の後に B→C があれば、A も B も C まで進める', key(chain.actions) === 'B:A>C|C:B>C', key(chain.actions));

  const rival = planStatusRepair([
    { hostId: 'A', statuses: ['X'], renames: [rec('旧', 'X', 5)] },
    { hostId: 'B', statuses: ['Y'], renames: [rec('旧', 'Y', 7)] },
    { hostId: 'C', statuses: ['旧'], renames: [] },
  ]);
  t.ok('同じ旧名への記録が複数なら、新しい方が勝つ', key(rival.actions) === 'C:旧>Y', key(rival.actions));

  const removed = planStatusRepair([
    { hostId: 'A', statuses: [], renames: [rec('消す', null, 5)] },
    { hostId: 'B', statuses: ['消す'], renames: [] },
  ]);
  t.ok('削除（to が null）も直す', key(removed.actions) === 'B:消す>null', key(removed.actions));

  const recreated = planStatusRepair([
    { hostId: 'A', statuses: [], renames: [rec('消す', null, 5)] },
    { hostId: 'B', statuses: [{ status: '消す', currentCount: 1, firstUsedAt: T(2), lastUsedAt: T(9), activeAt: T(9), kept: false }], renames: [] },
    { hostId: 'C', statuses: [{ status: '消す', currentCount: 1, firstUsedAt: T(2), lastUsedAt: T(2), activeAt: T(2), kept: false }], renames: [] },
    { hostId: 'D', statuses: [{ status: '消す', currentCount: 0, firstUsedAt: T(2), lastUsedAt: T(2), activeAt: T(9), kept: true }], renames: [] },
  ]);
  t.ok('記録の後に付け直した・作り直した同名は firstUsedAt が古くても直さない（前から有るものだけ直す）',
    key(recreated.actions) === 'C:消す>null', key(recreated.actions));

  const historyOnly = planStatusRepair([
    { hostId: 'A', statuses: [{ status: '旧', count: 5, currentCount: 0, kept: false, firstUsedAt: T(2), lastUsedAt: T(2), activeAt: null }], renames: [rec('旧', '新', 5)] },
    { hostId: 'B', statuses: [{ status: '旧', count: 5, currentCount: 0, kept: false, firstUsedAt: T(2), lastUsedAt: T(2), activeAt: null }], renames: [] },
    { hostId: 'C', statuses: [{ status: '旧', count: 0, currentCount: 0, kept: true, firstUsedAt: T(2), activeAt: T(2) }], renames: [] },
    { hostId: 'D', statuses: [{ status: '旧', count: 5, currentCount: 2, kept: false, firstUsedAt: T(2), activeAt: T(2) }], renames: [] },
  ]);
  t.ok('履歴だけの行（currentCount 0 かつ kept false）は直さず、今ある行（currentCount > 0 か kept）だけ直す',
    key(historyOnly.actions) === 'C:旧>新|D:旧>新', key(historyOnly.actions));

  const skipSelfAndLocal = planStatusRepair([
    { hostId: OWN, statuses: [{ status: '旧', currentCount: 1, activeAt: T(2) }], renames: [] },
    { hostId: 'A', statuses: [{ status: '旧', currentCount: 1, activeAt: T(2) }], renames: [rec('旧', '新', 5)] },
    { hostId: 'B', statuses: [{ status: '旧', currentCount: 1, activeAt: T(2) }], renames: [{ from: '旧', to: '新', at: '2026-03-05T00:00:05Z', by: 'human' }] },
    { hostId: 'C', statuses: [{ status: '旧', currentCount: 1, activeAt: T(2) }], renames: [] },
  ]);
  t.ok('手元の PC（自分のホスト）と、その記録を持つホスト自身（fanout 先を含む）には送らない',
    key(skipSelfAndLocal.actions) === 'C:旧>新', key(skipSelfAndLocal.actions));

  const targeted = planStatusRepair([
    { hostId: 'A', statuses: ['新'], renames: [rec('旧', '新', 5)] },
    { hostId: 'B', statuses: ['旧'], renames: [] },
    { hostId: 'C', statuses: ['旧'], renames: [] },
  ], { targets: new Set(['C']) });
  t.ok('targets を渡すと、届かない→届くに変わったホストだけを対象にする',
    key(targeted.actions) === 'C:旧>新', key(targeted.actions));

  const loop = planStatusRepair([
    { hostId: 'A', statuses: ['x'], renames: [rec('a', 'b', 5), rec('b', 'a', 6)] },
    { hostId: 'B', statuses: ['a'], renames: [] },
  ]);
  t.ok('輪になる記録でも止まる', loop.actions.length <= 1);

  const ai = planStatusRepair([
    { hostId: 'A', statuses: ['新'], renames: [rec('旧', '新', 5, 'agent')] },
    { hostId: 'B', statuses: ['旧'], renames: [] },
  ]);
  t.ok('AI の操作の記録は使わない', ai.actions.length === 0);

  const skip = planStatusRepair([
    { hostId: 'A', statuses: ['新'], renames: [rec('旧', '新', 5)] },
    { hostId: 'B', unreached: { state: 'offline' } },
    { hostId: 'C', unreached: { state: 'update-required' } },
  ]);
  t.ok('届かない・更新が必要なホストは直さず、理由を返す',
    skip.actions.length === 0 && skip.skipped.map((s) => `${s.hostId}:${s.state}`).join() === 'B:offline,C:update-required', JSON.stringify(skip));

  const dedup = planStatusRepair([
    { hostId: 'A', statuses: ['新'], renames: [rec('旧', '新', 5)] },
    { hostId: 'B', statuses: ['新'], renames: [rec('旧', '新', 5)] },
    { hostId: 'C', statuses: ['旧'], renames: [] },
  ]);
  t.ok('同じ記録を複数のホストが持っていても、行動は 1 つ', key(dedup.actions) === 'C:旧>新', key(dedup.actions));

  const rows = planStatusRepair([
    { hostId: 'A', statuses: [{ status: '新', count: 1, currentCount: 1 }], renames: [rec('旧', '新', 5)] },
    { hostId: 'B', statuses: [{ status: '旧', count: 4, currentCount: 1 }], renames: [] },
  ]);
  t.ok('statuses.list の行（{ status, currentCount }）でも名前の配列でも読める', key(rows.actions) === 'B:旧>新');
  t.ok('入力が無くても空で返る', planStatusRepair(undefined).actions.length === 0);
}
