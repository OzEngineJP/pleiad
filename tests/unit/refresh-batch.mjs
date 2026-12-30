import assert from 'node:assert/strict';
import { createSessionListRefresh } from '../../web/session-list-sync.mjs';
import { createSidebarActions } from '../../web/ui/data/sidebar-actions.mjs';

export const name = 'refresh-batch';
export const title = '会話一覧の取得・補助応答・差分の順序';

const tick = () => new Promise(resolve => setImmediate(resolve));

export default async function (t) {
  const calls = [], published = [], prefs = [];
  const sync = createSessionListRefresh({
    actions: createSidebarActions((command, args, options) =>
      new Promise((resolve, reject) => calls.push({ command, args, options, resolve, reject }))),
    publishRows: rows => published.push(rows),
    publishPrefs: value => prefs.push(value),
    publishStatuses() {}, publishBackends() {}, publishRunning() {},
    hasBackends: () => false,
    timeoutMs: 50,
  });
  const take = command => calls.splice(calls.findIndex(call => call.command === command), 1)[0];
  const first = sync.refresh();
  assert.equal(sync.refresh({ sharePending: true }), first);
  const listed = sync.refresh({ sharePending: true, listedOnly: true });
  const initial = take('listSessions');
  assert.deepEqual(initial.options, { timeoutMs: 50, bulk: true });
  assert.equal(calls.length, 4);
  const oldPrefs = take('prefs');
  sync.patch({ rows: [{ id: 'a', title: 'latest' }], existingOnly: true }, []);
  initial.resolve({ full: true, seq: 's1', rows: [{ id: 'a', title: 'old' }] });
  await listed;
  assert.deepEqual(published, [[{ id: 'a', title: 'latest' }]]);
  t.ok('補助情報を待たず、取得中の差分を保って最初の一覧を出す', true);

  const second = sync.refresh({ listedOnly: true });
  const delta = take('listSessions');
  assert.equal(delta.args.since, 's1');
  delta.resolve({ base: 'other', rows: [] });
  await tick();
  const full = take('listSessions');
  assert.deepEqual(full.args, { delta: true });
  full.reject(new Error('timeout'));
  await second;
  assert.equal(published.length, 1);
  const third = sync.refresh({ listedOnly: true });
  take('listSessions').resolve([{ id: 'b' }]);
  await third;
  assert.deepEqual(published.at(-1), [{ id: 'b' }]);
  t.ok('壊れた差分は全量を再取得し、時間切れの後も更新できる', true);

  calls.filter(call => call.command === 'prefs').at(-1).resolve({ backend: 'new' });
  oldPrefs.resolve({ backend: 'old' });
  await tick();
  assert.deepEqual(prefs, [{ backend: 'new' }]);
  const reading = sync.stoppedPrefs();
  calls.at(-1).reject(new Error('offline'));
  await reading;
  t.ok('同じホストの控えを読めなくても設定を消さない', prefs.length === 1 && prefs[0].backend === 'new');
  const stopped = sync.refresh({ sessionsOnly: true });
  const delayed = take('listSessions');
  const before = calls.length;
  sync.invalidate();
  const fresh = sync.refresh({ sessionsOnly: true });
  assert.equal(calls.length, before + 1);
  take('listSessions').resolve([{ id: 'new' }]);
  await fresh;
  delayed.resolve([{ id: 'old' }]);
  await stopped;
  assert.deepEqual(published.at(-1), [{ id: 'new' }]);
  t.ok('停止中は会話だけを読み、切り替え前の遅い応答では上書きしない', true);

  const disconnected = Object.assign(new Error('disconnected'), { disconnected: true });
  const retired = sync.refresh({ sessionsOnly: true });
  sync.invalidate();
  take('listSessions').reject(disconnected);
  await retired;
  assert.deepEqual(published.at(-1), [{ id: 'new' }]);
  const current = sync.refresh({ sessionsOnly: true });
  take('listSessions').reject(disconnected);
  await assert.rejects(current, disconnected);
  const failed = sync.refresh({ sessionsOnly: true });
  sync.invalidate();
  take('listSessions').reject(new Error('invalid reply'));
  await assert.rejects(failed, /invalid reply/);
  t.ok('切替で無効になった一覧の切断だけを取り消し扱いにし、現接続の失敗は返す', true);

  const queued = sync.scheduleRefresh();
  assert.equal(sync.scheduleRefresh(), queued);
  sync.dispose();
  for (const call of calls) call.resolve(null);
  await Promise.all([queued, first]);
  assert.deepEqual(prefs, [{ backend: 'new' }]);
  t.ok('再取得後の古い応答と解除後の反映を抑止し、連続更新をまとめる', true);
}
