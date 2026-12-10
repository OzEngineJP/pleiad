// 会話の一覧を、画面が一覧を開いていない間だけ小さく頼む（core/session-list-window.mjs・web/session-list-sync.mjs の window）。
// 返す行の決まり（先頭・未読・keep とその親子）と、画面側の頼み方（見えている間は全部・つなぎ直したら小さく戻る・古いホストの全部の返事も同じに受ける）。見本の行はすべて作り物。
import { windowRows, WINDOW_MAX } from '../../core/session-list-window.mjs';
import { createListRowsEnsure, createSessionListSync, LIST_WINDOW } from '../../web/session-list-sync.mjs';

export const name = 'session-list-window';
export const title = '会話の一覧の window: 先頭・未読・今の会話とその親子だけ返す・見えている間は全部頼む・つなぎ直したら小さく戻る';

const make = (count, extra = {}) => Array.from({ length: count }, (_, i) => ({ id: `s${i}`, title: `t${i}`, ...(extra[`s${i}`] ?? {}) }));

export default async function (t) {
  const ids = rows => rows.map(row => row.id);

  // ---- 返す行
  const small = make(5);
  t.ok('size が無い・行が少ないときは、そのまま返す', windowRows(small, {}) === small && windowRows(small, { size: 10 }) === small);
  const all = make(200);
  t.ok('先頭から size 件だけ返す（並びは元のまま）', JSON.stringify(ids(windowRows(all, { size: 3 }))) === JSON.stringify(['s0', 's1', 's2']));
  t.ok('size が不正（0・小数・文字）なら全部返す', [0, -1, 1.5, '3'].every(size => windowRows(all, { size }) === all));
  t.ok('size は上限を超えない', windowRows(make(WINDOW_MAX + 100), { size: WINDOW_MAX + 50 }).length === WINDOW_MAX);

  const attention = make(200, {
    s150: { completedAt: 10 },
    s151: { completedAt: 10, readAt: 10 },
    s152: { interrupted: true },
    s153: { completedAt: 10, readAt: 5 },
  });
  const got = ids(windowRows(attention, { size: 3 }));
  t.ok('未読の完了・中断した会話は、先頭の外でも入る（読んだものは入らない）',
    JSON.stringify(got) === JSON.stringify(['s0', 's1', 's2', 's150', 's152', 's153']), got.join());

  // 親が一覧にある委譲された子は脇の一覧に出ない（web/sidebar-rows.mjs の listed）ので、未読・中断でも入れない。
  // 実データ（9,202 件）では未読 7,610 のうち 7,213 がこの子で、入れると小さい一覧が 7,975 件になっていた
  const hiddenKids = make(200, {
    s140: { completedAt: 10 },
    s150: { completedAt: 10, delegation: { parentSessionId: 's140' } },
    s151: { interrupted: true, delegation: { parentSessionId: 's140' } },
    s152: { completedAt: 10, delegation: { parentSessionId: 'gone', remote: false } },
    s153: { completedAt: 10, delegation: { parentSessionId: 's140', remote: true } },
  });
  const gotKids = ids(windowRows(hiddenKids, { size: 3 }));
  t.ok('親が一覧にある委譲された子は、未読・中断でも入れない（親が無い子・端末の AI から任された子は入る）',
    JSON.stringify(gotKids) === JSON.stringify(['s0', 's1', 's2', 's140', 's152', 's153']), gotKids.join());

  const kept = ids(windowRows(all, { size: 3, keep: ['s100', 'nope', 7] }));
  t.ok('keep の会話は先頭の外でも入る・無い id と文字でないものは無視する', JSON.stringify(kept) === JSON.stringify(['s0', 's1', 's2', 's100']), kept.join());

  // ---- 親子
  const tree = make(200, {
    s10: { delegation: { parentSessionId: 's90' } },
    s11: { delegation: { parentSessionId: 's10' } },
    s12: { delegation: { parentSessionId: 's90' } },
    s90: { parent: { sessionId: 's180' } },
  });
  const small3 = windowRows(tree, { size: 11 });
  t.ok('先頭に入った子（s10）には、親 s90 と、その親 s180 が付く（親が無い子は一覧で根に見えてしまう）', ['s10', 's90', 's180'].every(id => ids(small3).includes(id)), ids(small3).join());
  const keepChild = ids(windowRows(tree, { size: 3, keep: ['s11'] }));
  t.ok('keep が子なら、親の鎖と、根の下の子すべて（きょうだい・孫）が入る',
    ['s11', 's10', 's90', 's180', 's12'].every(id => keepChild.includes(id)), keepChild.join());
  const cyclic = make(10, { s5: { delegation: { parentSessionId: 's6' } }, s6: { delegation: { parentSessionId: 's5' } } });
  t.ok('親が輪になっていても止まる', Array.isArray(windowRows(cyclic, { size: 2, keep: ['s5'] })));
  t.ok('元の行を書き換えない', windowRows(all, { size: 3 })[0] === all[0]);

  // ---- 画面側の頼み方
  let hidden = true;
  const sync = createSessionListSync({ window: { active: () => hidden, keep: () => ['s9'] } });
  const first = sync.args();
  t.ok('見えていない間は window と keep を付けて頼む', first.window === LIST_WINDOW && JSON.stringify(first.keep) === '["s9"]' && first.delta === true, JSON.stringify(first));
  sync.apply({ seq: 'a.1', full: true, rows: [{ id: 's9' }] });
  t.ok('小さい一覧の返事のあいだは partial', sync.partial() === true);
  sync.apply({ seq: 'a.2', full: false, rows: [{ id: 's9', title: 'x' }], removed: [] });
  t.ok('差分の返事でも partial のまま', sync.partial() === true);
  hidden = false;
  const open = sync.args();
  t.ok('一覧が見えたら window を付けずに全部を頼む（差分の since は続ける）', !('window' in open) && !('keep' in open) && open.since === 'a.2', JSON.stringify(open));
  t.ok('頼んだ時点で partial は外れる（全部の返事が来るまで骨組みを出し続けるのは画面側の widen の仕事）', sync.partial() === false);
  hidden = true;
  t.ok('一度全部を頼んだら、見えなくなっても小さくは戻さない', !('window' in sync.args()));
  sync.reconnected();
  t.ok('つなぎ直したら、見えていなければ小さく頼み直す', sync.args().window === LIST_WINDOW);
  sync.apply([{ id: 'old-host' }]);
  t.ok('古いホストの全部の返事（配列）は partial ではない', sync.partial() === false);

  const widen = createSessionListSync({ window: { active: () => true, keep: () => [] } });
  widen.args();
  widen.apply({ seq: 'b.1', full: true, rows: [{ id: 'a' }] });
  widen.widen();
  t.ok('widen すると、見えていなくても全部を頼む（ワークスペースの切り替え）', !('window' in widen.args()) && widen.partial() === false);
  t.ok('window を渡さない一覧（ほかのホスト）は常に全部を頼む', !('window' in createSessionListSync().args()));

  // ---- 画面に出ている会話の行を足す（createListRowsEnsure）: 一覧を広げず、keep に足して 1 回だけ読み直す
  const kept2 = [], rows = new Set(['s0']);
  let partial = true, refreshes = 0;
  const ensure = createListRowsEnsure({
    remember: id => kept2.push(id), partial: () => partial, has: id => rows.has(id),
    refresh: async () => { refreshes++; rows.add('old'); },
  });
  t.ok('行がそろっていれば読み直さない（keep には足す）', await ensure(['s0']) === false && refreshes === 0 && kept2.join() === 's0');
  t.ok('一部だけ読んでいる間に無い行は、keep に足して読み直し、true を返す', await ensure(['old', 'old', '', null]) === true && refreshes === 1 && kept2.join() === 's0,old');
  rows.delete('old');
  t.ok('同じ会話は 2 度頼まない（消えた会話で読み直しを繰り返さない）', await ensure(['old']) === false && refreshes === 1);
  partial = false;
  t.ok('全部を読んでいるときは読み直さない', await ensure(['other']) === false && refreshes === 1);
  const failing = createListRowsEnsure({ remember() {}, partial: () => true, has: () => false, refresh: async () => { throw new Error('offline'); } });
  t.ok('読み直しに失敗しても false で戻る（開く・通知は先へ進む）', await failing(['x']) === false);
}
