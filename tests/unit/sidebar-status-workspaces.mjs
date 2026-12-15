// 脇の状態の操作の fanout と、状態フィルタ・畳みの保存のワークスペースごとの分かれ。
import { watchCurrentWorkspace, hostInWorkspace } from '../../web/current-workspace.mjs';
import { createSidebarActions } from '../../web/ui/data/sidebar-actions.mjs';
import { planStatusRepair } from '../../web/status-rename-repair.mjs';
import { ownHostIdOrNull, setOwnHostSource } from '../../web/host-ref.mjs';
import { statusPrefsOf, withStatusPrefs, migrateStatusPrefs, SIDE_STORE_KEY } from '../../web/side-status-prefs.mjs';

// 自分のホストの実 ID（hello で分かる。別名 'local' は無い）
const OWN = 'ownhostownhostownhoqgp5zic';

export const name = 'sidebar-status-workspaces';
export const title = '脇の状態のワークスペース: fanout は同じ組織のホストだけ・絞り込みと畳みはワークスペースごと';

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
    const fanout = calls.filter((x) => x.args.hostId).map((x) => x.args.hostId);
    t.ok('改名の fanout は同じ組織の生きているホストだけ',
      fanout.length === 2 && fanout.includes('same') && fanout.includes('cloud') && !fanout.includes('mine') && calls.some((x) => x.command === 'renameStatus' && !x.args.hostId), JSON.stringify(calls));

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

    // 改名の修復はワークスペースごと。A の改名の記録は、個人や B の同じ名前を直さない
    const at = '2026-03-05T00:00:00Z';
    const hosts = [
      { hostId: 'A', statuses: ['新'], renames: [{ from: '旧', to: '新', at, by: 'human', workspaceId: 'tenant-a' }] },
      { hostId: 'B', statuses: ['旧'], renames: [] },
    ];
    const key = (plan) => plan.actions.map((x) => `${x.hostId}:${x.from}>${x.to}@${x.workspaceId}`).join('|');
    t.ok('A の改名の記録は A の修復だけに使う', key(planStatusRepair(hosts, { workspaceId: 'tenant-a' })) === 'B:旧>新@tenant-a', key(planStatusRepair(hosts, { workspaceId: 'tenant-a' })));
    t.ok('A の改名の記録で、個人・B の同じ名前は直さない',
      planStatusRepair(hosts, { workspaceId: null }).actions.length === 0 && planStatusRepair(hosts, { workspaceId: 'tenant-b' }).actions.length === 0);
    const legacy = [
      { hostId: 'A', statuses: ['新'], renames: [{ from: '旧', to: '新', at, by: 'human' }] },
      { hostId: 'B', statuses: ['旧'], renames: [] },
    ];
    t.ok('古い記録（workspaceId なし）は個人のものとして読む',
      key(planStatusRepair(legacy, { workspaceId: null })) === 'B:旧>新@null' && planStatusRepair(legacy, { workspaceId: 'tenant-a' }).actions.length === 0);
  } finally {
    // このモジュールは画面全体で 1 つの状態を持つ。ほかの suite を個人のワークスペースに戻しておく
    state.current = 'personal';
    for (const fn of [...listeners]) fn();
    stop();
    setOwnHostSource(() => previousOwn ?? '');
  }
}
