// 脇の状態の操作と、状態フィルタ・畳みの保存のワークスペースごとの分かれ。
import { watchCurrentWorkspace, hostInWorkspace } from '../../web/current-workspace.mjs';
import { createSidebarActions } from '../../web/ui/data/sidebar-actions.mjs';
import { ownHostIdOrNull, setOwnHostSource } from '../../web/host-ref.mjs';
import { statusPrefsOf, withStatusPrefs, migrateStatusPrefs, SIDE_STORE_KEY } from '../../web/side-status-prefs.mjs';

// 自分のホストの実 ID（hello で分かる。別名 'local' は無い）
const OWN = 'ownhostownhostownhoqgp5zic';

export const name = 'sidebar-status-workspaces';
export const title = '脇の状態のワークスペース: 改名は一度だけ・絞り込みと畳みはワークスペースごと';

export default async function (t) {
  const state = { status: 'ready', current: 'tenant-a', items: [{ id: 'tenant-a', kind: 'organization' }, { id: 'personal', kind: 'personal' }] };
  const listeners = new Set();
  const previousOwn = ownHostIdOrNull();
  setOwnHostSource(() => OWN);
  const stop = watchCurrentWorkspace({
    getState: () => state,
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
  });
  try {
    t.ok('組織では同じ組織へ共有しているホストだけが対象',
      hostInWorkspace({ kind: 'pc', workspaces: [{ tenantId: 'tenant-a', shared: true }] }, 'tenant-a') === true &&
      hostInWorkspace({ kind: 'pc', workspaces: [{ tenantId: 'tenant-b', shared: true }] }, 'tenant-a') === false &&
      hostInWorkspace({}, 'tenant-a') === false);
    t.ok('同じ組織に載っていても共有していない PC は対象外。組織のクラウドは共有の印が無くても対象',
      hostInWorkspace({ kind: 'pc', workspaces: [{ tenantId: 'tenant-a', shared: false }] }, 'tenant-a') === false &&
      hostInWorkspace({ kind: 'pc', workspaces: [{ tenantId: 'tenant-a' }] }, 'tenant-a') === false &&
      hostInWorkspace({ kind: 'cloud', workspaces: [{ tenantId: 'tenant-a' }] }, 'tenant-a') === true &&
      hostInWorkspace({ kind: 'cloud', workspaces: [{ tenantId: 'tenant-b' }] }, 'tenant-a') === false);
    t.ok('個人ではホストの行を絞らない', hostInWorkspace({}, null) === true && hostInWorkspace({ workspaces: [] }, null) === true);

    const calls = [];
    const request = (command, args) => { calls.push({ command, args }); return Promise.resolve({}); };
    const actions = createSidebarActions(request, () => [
      { id: OWN },
      { id: 'same', kind: 'pc', workspaces: [{ tenantId: 'tenant-a', shared: true }] },
      { id: 'cloud', kind: 'cloud', workspaces: [{ tenantId: 'tenant-a' }] },
      { id: 'mine', kind: 'pc', workspaces: [{ tenantId: 'tenant-a', shared: false }] },
      { id: 'other', kind: 'pc', workspaces: [{ tenantId: 'tenant-b', shared: true }] },
      { id: 'unknown' },
      { id: 'closed', kind: 'pc', askable: false, workspaces: [{ tenantId: 'tenant-a', shared: true }] },
    ]);
    await actions.renameStatus('旧', '新');
    t.ok('改名は選んだ組織に一度だけ送る', calls.length === 1 && calls[0].args.workspaceId === 'tenant-a');

    // 状態名をキーにする絞り込み・畳みだけをワークスペースごとに保存する（個人は古い版と同じ最上段にも残す）
    let raw = withStatusPrefs({}, null, { status: '個人用', collapsed: ['個人用'] });
    raw = withStatusPrefs(raw, 'tenant-a', { status: 'A用', collapsed: ['A用'] });
    raw = withStatusPrefs(raw, 'tenant-b', { status: 'B用', collapsed: ['B用'] });
    t.ok('状態フィルタと畳みはワークスペースごとに読む',
      statusPrefsOf(raw, null).status === '個人用' && statusPrefsOf(raw, 'tenant-a').status === 'A用' && statusPrefsOf(raw, 'tenant-b').status === 'B用');
    t.ok('個人の分は古い版の読む最上段にも残る', raw.filter?.status === '個人用' && raw.collapsed?.includes('個人用'));

    const stored = JSON.stringify(raw);
    const storage = {
      value: stored,
      getItem(key) { return key === SIDE_STORE_KEY ? this.value : null; },
      setItem(key, value) { if (key === SIDE_STORE_KEY) this.value = value; },
    };
    t.ok('A での改名は A の絞り込みと畳みだけを移す', migrateStatusPrefs('A用', 'A新', 'tenant-a', storage) === true);
    const migrated = JSON.parse(storage.value);
    t.ok('B と個人のキーは残る',
      statusPrefsOf(migrated, 'tenant-a').status === 'A新' && statusPrefsOf(migrated, 'tenant-a').collapsed.includes('A新') &&
      statusPrefsOf(migrated, 'tenant-b').status === 'B用' && statusPrefsOf(migrated, null).status === '個人用', storage.value);
  } finally {
    // このモジュールは画面全体で 1 つの状態を持つ。ほかの suite を個人のワークスペースに戻しておく
    state.current = 'personal';
    for (const fn of [...listeners]) fn();
    stop();
    setOwnHostSource(() => previousOwn ?? '');
  }
}
