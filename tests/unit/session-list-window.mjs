// 会話の一覧を、画面が一覧を開いていない間だけ小さく頼む（core/session-list-window.mjs・web/session-list-sync.mjs の window）。
// 返す行の決まり（先頭・未読・keep とその親子）と、画面側の頼み方（見えている間は全部・つなぎ直したら小さく戻る・古いホストの全部の返事も同じに受ける）。見本の行はすべて作り物。
import { windowRows, WINDOW_MAX } from '../../core/session-list-window.mjs';
import { createListRowsEnsure, createSessionListSync, LIST_WINDOW, localListKeep } from '../../web/session-list-sync.mjs';
import { createHostRouter } from '../../web/host-router.mjs';
import { setOwnHostSource } from '../../web/host-ref.mjs';

export const name = 'session-list-window';
export const title = '会話の一覧の window: 先頭・未読・今の会話とその親子だけ返す・見えている間は全部頼む・つなぎ直したら小さく戻る';

const make = (count, extra = {}) => Array.from({ length: count }, (_, i) => ({ id: `s${i}`, title: `t${i}`, ...(extra[`s${i}`] ?? {}) }));

export default async function (t) {
  setOwnHostSource(() => 'pcownzzzzzzzzzzzzzzbtakwzl');
  t.after?.(() => setOwnHostSource(null));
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
    s9: { parent: { sessionId: 's90' } },
    s90: { parent: { sessionId: 's180' } },
  });
  const small3 = windowRows(tree, { size: 11 });
  t.ok('先頭に入った枝（s9）には、親 s90 と、その親 s180 が付く（親が無い行は一覧で根に見えてしまう）', ['s9', 's90', 's180'].every(id => ids(small3).includes(id)), ids(small3).join());
  t.ok('先頭に入っても、親が一覧にある委譲された子（s10）は入れない', !ids(small3).includes('s10'), ids(small3).join());
  const keepChild = ids(windowRows(tree, { size: 3, keep: ['s11'] }));
  t.ok('keep が子なら、親の鎖と、根の下の子すべて（きょうだい・孫）が入る',
    ['s11', 's10', 's90', 's180', 's12'].every(id => keepChild.includes(id)), keepChild.join());
  const cyclic = make(10, { s5: { delegation: { parentSessionId: 's6' } }, s6: { delegation: { parentSessionId: 's5' } } });
  t.ok('親が輪になっていても止まる', Array.isArray(windowRows(cyclic, { size: 2, keep: ['s5'] })));
  t.ok('元の行を書き換えない', windowRows(all, { size: 3 })[0] === all[0]);

  // ---- listed（一覧を開いている・広い画面）: 脇に出る行は全部、脇に出ない子は keep の家族だけ
  const family = make(200, {
    s3: { delegation: { parentSessionId: 's50' }, completedAt: 10 },
    s4: { delegation: { parentSessionId: 's3' } },
    s5: { delegation: { parentSessionId: 'gone' } },
    s6: { delegation: { parentSessionId: 's50', remote: { deviceName: 'phone' } } },
    s7: { delegation: { parentSessionId: 's60' }, interrupted: true },
    s8: { parent: { sessionId: 's3' } },
  });
  const listedIds = ids(windowRows(family, { listed: true }));
  t.ok('listed: 親が一覧にある委譲された子（孫も・未読・中断でも）を外し、ほかは全部・元の並びで返す',
    JSON.stringify(listedIds) === JSON.stringify(ids(family).filter(id => !['s4', 's7'].includes(id))), listedIds.join());
  t.ok('listed: 脇に出る枝（s8）の親の鎖は、委譲された子（s3）でも付ける', listedIds.includes('s8') && listedIds.includes('s3'), listedIds.join());
  t.ok('listed: 親が無い子・端末の AI から任された子は外さない', ['s5', 's6'].every(id => listedIds.includes(id)));
  const keptFamily = ids(windowRows(family, { listed: true, keep: ['s50'] }));
  t.ok('listed: keep の会話の木の子・孫は返す（ほかの親の子は外したまま）', ['s3', 's4'].every(id => keptFamily.includes(id)) && !keptFamily.includes('s7'), keptFamily.join());
  const noKids = make(50);
  t.ok('listed: 外す行が無ければ、そのまま返す', windowRows(noKids, { listed: true }) === noKids);
  t.ok('listed が true でなければ全部返す', windowRows(family, { listed: 'yes' }) === family);

  // ---- 画面側の頼み方
  let hidden = true;
  const sync = createSessionListSync({ window: { active: () => hidden, keep: () => ['s9'] } });
  const first = sync.args();
  t.ok('初回の返事が来る前に開いても一覧を広げられる', sync.partial() === true);
  t.ok('見えていない間は window と keep を付けて頼む', first.window === LIST_WINDOW && JSON.stringify(first.keep) === '["s9"]' && first.delta === true, JSON.stringify(first));
  sync.apply({ seq: 'a.1', full: true, rows: [{ id: 's9' }] });
  t.ok('小さい一覧の返事のあいだは partial', sync.partial() === true);
  sync.apply({ seq: 'a.2', full: false, rows: [{ id: 's9', title: 'x' }], removed: [] });
  t.ok('差分の返事でも partial のまま', sync.partial() === true);
  hidden = false;
  const open = sync.args();
  t.ok('一覧が見えたら window を付けずに、脇に出る行（listed）と keep を頼む（差分の since は続ける）',
    !('window' in open) && open.listed === true && JSON.stringify(open.keep) === '["s9"]' && open.since === 'a.2', JSON.stringify(open));
  t.ok('頼んだ時点で partial は外れる（全部の返事が来るまで骨組みを出し続けるのは画面側の widen の仕事）', sync.partial() === false);
  sync.apply({ seq: 'a.3', full: false, rows: [], removed: [] });
  t.ok('listed の返事は partial ではないが、外した行がある（trimmed）', sync.partial() === false && sync.trimmed() === true);
  hidden = true;
  t.ok('一度全部を頼んだら、見えなくなっても小さくは戻さない', !('window' in sync.args()));
  sync.reconnected();
  t.ok('つなぎ直したら、見えていなければ小さく頼み直す', sync.args().window === LIST_WINDOW);
  sync.apply([{ id: 'old-host' }]);
  t.ok('古いホストの全部の返事（配列）は partial でも trimmed でもない', sync.partial() === false && sync.trimmed() === false);

  const widen = createSessionListSync({ window: { active: () => true, keep: () => [] } });
  widen.args();
  widen.apply({ seq: 'b.1', full: true, rows: [{ id: 'a' }] });
  widen.widen();
  t.ok('widen すると、見えていなくても全部を頼む（ワークスペースの切り替え）', !('window' in widen.args()) && widen.partial() === false);
  t.ok('window を渡さない一覧は window を付けない', !('window' in createSessionListSync().args()) && !('listed' in createSessionListSync().args()));
  const other = createSessionListSync({ listed: true }).args();
  t.ok('ほかのホストの一覧は、脇に出る行（listed）を keep なしで頼む', other.listed === true && !('keep' in other) && !('window' in other), JSON.stringify(other));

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

  const gate = Promise.withResolvers();
  let requests = 0, opened = false;
  const loadOrigin = createListRowsEnsure({
    remember() {}, partial: () => true, has: () => false,
    refresh: () => { requests++; return gate.promise; },
  });
  const label = loadOrigin(['origin']);
  const click = loadOrigin(['origin']).then(() => { opened = true; });
  await Promise.resolve();
  t.ok('ToDo の作成元の名前を読み込み中に押したら、同じ読み込みを待つ', !opened && requests === 1);
  gate.resolve();
  await Promise.all([label, click]);
  t.ok('行が届いたら再取得せずに移動できる', opened && requests === 1);

  // ---- 手元の一覧に添える keep（localListKeep。web/client-wire/lists.mjs）: ほかのホストの会話の id は手元へ送らない
  const router = createHostRouter({ localHostId: () => 'pcownzzzzzzzzzzzzzzbtakwzl', localRequestHost: async () => ({}), hostConnections: {} });
  router.setCurrent('pcotherzzzzzzzzzzzz4kwj5hs', 'remote-current');
  const notified = [];
  const ensureNotice = createListRowsEnsure({
    remember: (id, hostId) => notified.push({ id, hostId }), partial: () => true, has: () => false,
    refresh: async () => {},
  });
  await ensureNotice(['unknown-child'], 'pcownzzzzzzzzzzzzzzbtakwzl');
  t.ok('通知から補う手元の子はルーターの登録前でも指定できる', localListKeep(notified, router).join() === 'unknown-child');
  router.noteSessionHost('remote-row', 'pcotherzzzzzzzzzzzz4kwj5hs');
  router.noteSessionHost('own-row', 'pcownzzzzzzzzzzzzzzbtakwzl');
  router.noteSessionHost('twice', 'pcownzzzzzzzzzzzzzzbtakwzl');
  router.noteSessionHost('twice', 'pcotherzzzzzzzzzzzz4kwj5hs');
  const remoteOpen = localListKeep([
    'remote-current', { id: 'boot-remote', hostId: 'pcotherzzzzzzzzzzzz4kwj5hs' }, { id: 'boot-own', hostId: 'pcownzzzzzzzzzzzzzzbtakwzl' },
    'remote-row', 'own-row', 'unknown-row', { id: 'notified', hostId: 'pcownzzzzzzzzzzzzzzbtakwzl' }, 'twice', 'own-row', '', null, { id: undefined },
  ], router);
  t.ok('ほかのホストの会話を開いている間は、その会話・ほかのホストの行・宛先がほかのホストの行き先・ホストが分からない行を keep に入れない', remoteOpen.join() === 'boot-own,own-row,notified', remoteOpen.join());
  router.setCurrent('pcownzzzzzzzzzzzzzzbtakwzl', 'local-current');
  const localOpen = localListKeep(['local-current', { id: 'boot-remote', hostId: 'pcotherzzzzzzzzzzzz4kwj5hs' }, 'remote-row'], router);
  t.ok('手元の会話を開いている間は、その会話を keep に入れる（ほかのホストの行は入れない）', localOpen.join() === 'local-current', localOpen.join());
}
