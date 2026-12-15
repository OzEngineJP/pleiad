// @vitest-environment jsdom
// U-5-2 ワークスペース › ホストと連携: Pleiad 枠（AppFrame・PlusSettingsEntry・契約）と接続通知（ConnectionNotice）の結合試験。
// 管理者・メンバー（足せる OFF/ON）・個人・一度きりの確認（askOwner）・共有ホストが外されたときの停止通知を確かめる。
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AppFrame, type AppFrameProps, type FrameOutlets } from '../../web/ui/frame/AppFrame';
import { plusSettingsEntries, type PlusSettingsHandlers } from '../../web/ui/frame/PlusSettingsEntry';
import { loadPlusSettingsContract } from '../../web/plus-settings-contract.mjs';
import { ConnectionNotice } from '../../web/ui/conversation-support/ConnectionNotice';
import { createConnectionStatus } from '../../web/connection-status.mjs';
import { createPlusHostLink } from '../../web/plus-host-link.mjs';
import { createUiStore } from '../../web/ui/data/ui-store.mjs';
import jaUi from '../../web/locales/ja/ui.json';

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const ORIGIN = 'https://app.pleiad.dev';
const RELEASE = 'b2'.repeat(32);

interface HostRow {
  id: string;
  name: string;
  kind: 'pc' | 'cloud';
  status: 'ready' | 'offline' | 'stopped' | 'starting';
  mine: boolean;
  shared?: boolean;
  removable?: boolean;
  askOwner?: boolean;
  owner?: { uid: string; name: string };
}

interface HostsPayload {
  kind: 'personal' | 'organization';
  role: 'owner' | 'admin' | 'member';
  pcAllowed: boolean;
  membersAddHosts: boolean;
  canAdd: boolean;
  askOwner?: boolean;
  hosts: HostRow[];
  candidates: Array<{ id: string; name: string; kind: 'pc'; status: 'ready' | 'offline' }>;
}

/** Plus が配るワークスペース設定バンドル（categories 契約）の動作を再現するテスト用モジュール。 */
function createWorkspaceHostsBundle(state: {
  getHosts: () => HostsPayload;
  onAdd: (hostId: string) => HostsPayload;
  onRemove: (hostId: string) => HostsPayload;
  onDismiss: (hostId: string) => HostsPayload;
  onPolicy: (membersAddHosts: boolean) => HostsPayload;
}) {
  return {
    settingsEntries({ session, tenant, categories }: { session: { email?: string; tenants?: any[] }; tenant?: any; categories?: string[] }) {
      expect(categories).toContain('workspace');
      const open = tenant ?? session?.tenants?.[0];
      const sections = open?.kind === 'personal'
        ? [{ id: 'overview', label: '基本情報' }, { id: 'hosts', label: 'ホストと連携' }]
        : open?.role === 'member'
          ? [{ id: 'overview', label: '基本情報' }, { id: 'hosts', label: 'ホストと連携' }]
          : [{ id: 'overview', label: '基本情報' }, { id: 'members', label: 'メンバー' }, { id: 'hosts', label: 'ホストと連携' }];
      return [
        { id: 'plus-account', group: 'plus', category: 'account', label: 'アカウント', sub: session?.email },
        { id: 'plus-workspace', group: 'plus', category: 'workspace', label: 'ワークスペース', sub: open?.name, tenantId: open?.id, sections },
      ];
    },
    mountSettingsEntry(id: string, root: HTMLElement, ctx: { session: any; tenantId?: string; changed: () => void }) {
      if (id !== 'plus-workspace') return () => {};
      const tenant = (ctx.session?.tenants ?? []).find((item: any) => item.id === ctx.tenantId) ?? { id: ctx.tenantId, name: 'Workspace', kind: 'organization', role: 'owner' };
      const wrap = document.createElement('div');
      wrap.className = 'ps-workspace';
      const sec = document.createElement('section');
      sec.dataset.section = 'hosts';
      const heading = document.createElement('h2');
      heading.textContent = 'ホストと連携';
      const body = document.createElement('div');
      const overlay = document.createElement('div');
      sec.append(heading, body);
      wrap.append(sec, overlay);
      root.append(wrap);

      const asked = new Set<string>();
      const organization = tenant.kind === 'organization';
      const manages = organization && (tenant.role === 'owner' || tenant.role === 'admin');

      function openDialog(opts: { title: string; body: string; submit: string; secondary?: string; onSubmit: () => void; onSecondary?: () => void }) {
        overlay.replaceChildren();
        const dlg = document.createElement('div');
        dlg.setAttribute('role', 'dialog');
        dlg.setAttribute('aria-modal', 'true');
        dlg.setAttribute('aria-label', opts.title);
        const h3 = document.createElement('h3');
        h3.textContent = opts.title;
        const p = document.createElement('p');
        p.textContent = opts.body;
        const close = document.createElement('button');
        close.type = 'button';
        close.setAttribute('aria-label', '閉じる');
        close.onclick = () => overlay.replaceChildren();
        const actions = document.createElement('div');
        if (opts.secondary) {
          const secBtn = document.createElement('button');
          secBtn.type = 'button';
          secBtn.textContent = opts.secondary;
          secBtn.onclick = () => {
            overlay.replaceChildren();
            opts.onSecondary?.();
          };
          actions.append(secBtn);
        }
        const ok = document.createElement('button');
        ok.type = 'button';
        ok.textContent = opts.submit;
        ok.onclick = () => {
          overlay.replaceChildren();
          opts.onSubmit();
        };
        actions.append(ok);
        dlg.append(h3, close, p, actions);
        overlay.append(dlg);
      }

      function paint(data: HostsPayload) {
        body.replaceChildren();
        heading.replaceChildren(document.createTextNode('ホストと連携'));
        if (organization && data.canAdd) {
          const addBtn = document.createElement('button');
          addBtn.type = 'button';
          addBtn.textContent = 'ホストを追加';
          addBtn.disabled = data.candidates.length === 0;
          if (addBtn.disabled) addBtn.title = '自分のホストはすべて足してあります';
          const menu = document.createElement('div');
          menu.setAttribute('role', 'menu');
          menu.hidden = true;
          for (const candidate of data.candidates) {
            const item = document.createElement('button');
            item.type = 'button';
            item.setAttribute('role', 'menuitem');
            item.textContent = candidate.name;
            item.onclick = () => {
              menu.hidden = true;
              openDialog({
                title: `${candidate.name} を ${tenant.name} に追加`,
                body: `このワークスペースのメンバー全員が、${candidate.name} で AI を動かせるようになります`,
                submit: '追加',
                onSubmit: () => {
                  const next = state.onAdd(candidate.id);
                  ctx.changed();
                  paint(next);
                },
              });
            };
            menu.append(item);
          }
          addBtn.onclick = () => { menu.hidden = !menu.hidden; };
          heading.append(addBtn, menu);
        }
        if (!organization) {
          const note = document.createElement('p');
          note.textContent = 'アカウントのホストが常に入ります';
          body.append(note);
        }
        const rows = [...data.hosts.filter(h => h.kind !== 'cloud'), ...data.hosts.filter(h => h.kind === 'cloud')];
        for (const host of rows) {
          const row = document.createElement('div');
          row.dataset.hostId = host.id;
          const label = host.kind === 'cloud' ? 'クラウドホスト' : host.name;
          const parts = [host.status === 'ready' ? 'オンライン' : host.kind === 'cloud' ? '停止中' : 'オフライン'];
          if (!host.mine && host.owner?.name) parts.push(host.owner.name);
          if (host.kind === 'cloud' && organization) parts.push('ワークスペースの契約');
          row.textContent = `${label} ${parts.join(' · ')}`;
          if (organization && host.removable) {
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.textContent = '外す';
            remove.onclick = () => openDialog({
              title: `${label} を ${tenant.name} から外す`,
              body: `このワークスペースでは、持ち主以外は ${label} で AI を動かせなくなります。動いている作業は止まります`,
              submit: '外す',
              onSubmit: () => {
                const next = state.onRemove(host.id);
                ctx.changed();
                paint(next);
              },
            });
            row.append(remove);
          }
          body.append(row);
        }
        if (manages) {
          const sw = document.createElement('button');
          sw.type = 'button';
          sw.setAttribute('role', 'switch');
          sw.setAttribute('aria-label', 'メンバーもホストを足せる');
          sw.setAttribute('aria-checked', String(data.membersAddHosts));
          sw.onclick = () => {
            const next = state.onPolicy(!data.membersAddHosts);
            ctx.changed();
            paint(next);
          };
          body.append(sw);
        }
        if (organization) {
          const target = data.hosts.find(item => item.askOwner && !asked.has(item.id));
          if (target) {
            asked.add(target.id);
            openDialog({
              title: `ホストを ${tenant.name} に足しますか？`,
              body: `${target.name} はこのワークスペースに登録されています。メンバー全員が使えるように足しますか？`,
              submit: '追加',
              secondary: '足さない',
              onSubmit: () => {
                const next = state.onAdd(target.id);
                ctx.changed();
                paint(next);
              },
              onSecondary: () => {
                const next = state.onDismiss(target.id);
                ctx.changed();
                paint(next);
              },
            });
          }
        }
      }

      paint(state.getHosts());
      return () => { wrap.remove(); };
    },
  };
}

async function mountWorkspaceHostsFrame(tenant: any, payload: HostsPayload) {
  let current = structuredClone(payload);
  const ops: string[] = [];
  const changed = vi.fn();
  const bundle = createWorkspaceHostsBundle({
    getHosts: () => current,
    onAdd: hostId => {
      ops.push(`PUT ${hostId}`);
      const candidate = current.candidates.find(c => c.id === hostId);
      current = {
        ...current,
        hosts: candidate
          ? [...current.hosts, { id: candidate.id, name: candidate.name, kind: 'pc', status: candidate.status, mine: true, shared: true, removable: true }]
          : current.hosts.map(h => (h.id === hostId ? { ...h, shared: true, askOwner: false } : h)),
        candidates: current.candidates.filter(c => c.id !== hostId),
      };
      return current;
    },
    onRemove: hostId => {
      ops.push(`DELETE ${hostId}`);
      current = { ...current, hosts: current.hosts.filter(h => h.id !== hostId) };
      return current;
    },
    onDismiss: hostId => {
      ops.push(`POST ${hostId}/dismiss`);
      current = { ...current, hosts: current.hosts.map(h => (h.id === hostId ? { ...h, askOwner: false } : h)) };
      return current;
    },
    onPolicy: membersAddHosts => {
      ops.push(`PATCH membersAddHosts=${membersAddHosts}`);
      current = { ...current, membersAddHosts };
      return current;
    },
  });
  const account = { email: 'sato@example.test', appApi: { settings: 1 }, tenants: [tenant] };
  const contract = await loadPlusSettingsContract(
    { manifest: { release: RELEASE, api: { settings: 1 }, settings: { contract: 1, body: 'plus-settings/app-settings.mjs' } }, account, tenant },
    { origin: ORIGIN, locale: 'ja', importModule: async () => bundle },
  );
  expect(contract).not.toBeNull();
  const handlers: PlusSettingsHandlers = {
    session: account, tenantId: tenant.id, theme: () => 'light',
    close: vi.fn(), openExternal: vi.fn(), signOut: vi.fn(), changed,
  };
  const settings = plusSettingsEntries(contract!, handlers, key => key);
  const outlets = Object.fromEntries(['rail', 'header', 'list', 'body', 'settingsNav', 'settingsHeader', 'settingsBody']
    .map(name => [name, document.body.appendChild(document.createElement('div'))])) as FrameOutlets;
  const props: AppFrameProps = {
    outlets, route: { area: 'settings', path: ['plus-workspace', 'hosts'] }, areas: [], settings,
    plus: { available: true, connected: true, email: account.email, operator: false },
    pagesReady: true, listOpen: true, narrow: false,
    translate: key => key, onNavigate: vi.fn(), onExternal: vi.fn(), onListChange: vi.fn(),
  };
  const view = render(<AppFrame {...props} />);
  await waitFor(() => expect(outlets.settingsBody.querySelector('[data-section="hosts"]')).not.toBeNull());
  return { view, outlets, ops, changed };
}

test('admin manages workspace hosts (add, remove, policy switch, workspace contract cloud) inside AppFrame', async () => {
  const acme = { id: 'acme', kind: 'organization', name: 'Acme', role: 'owner' };
  const { outlets, ops, changed } = await mountWorkspaceHostsFrame(acme, {
    kind: 'organization', role: 'owner', pcAllowed: true, membersAddHosts: false, canAdd: true,
    hosts: [
      { id: 'h-cloud', name: 'cloud', kind: 'cloud', status: 'stopped', mine: true, removable: false },
      { id: 'h-1', name: 'この PC', kind: 'pc', status: 'ready', mine: true, shared: true, removable: true },
      { id: 'h-2', name: 'Mac mini', kind: 'pc', status: 'ready', mine: false, shared: true, removable: true, owner: { uid: 'u-2', name: '田中' } },
    ],
    candidates: [{ id: 'h-3', name: 'MacBook', kind: 'pc', status: 'offline' }],
  });
  const section = outlets.settingsBody.querySelector<HTMLElement>('[data-section="hosts"]')!;
  expect(section.textContent).toContain('クラウドホスト 停止中 · ワークスペースの契約');
  expect(section.textContent).toContain('Mac mini オンライン · 田中');

  const sw = within(section).getByRole('switch', { name: 'メンバーもホストを足せる' });
  expect(sw.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(sw);
  expect(within(section).getByRole('switch', { name: 'メンバーもホストを足せる' }).getAttribute('aria-checked')).toBe('true');

  fireEvent.click(within(section).getByRole('button', { name: 'ホストを追加' }));
  fireEvent.click(within(section).getByRole('menuitem', { name: 'MacBook' }));
  const addDialog = screen.getByRole('dialog', { name: 'MacBook を Acme に追加' });
  expect(addDialog.textContent).toContain('メンバー全員が、MacBook で AI を動かせるようになります');
  fireEvent.click(within(addDialog).getByRole('button', { name: '追加' }));
  expect(section.textContent).toContain('MacBook');
  expect(within(section).getByRole('button', { name: 'ホストを追加' }).hasAttribute('disabled')).toBe(true);

  const tanakaRow = section.querySelector<HTMLElement>('[data-host-id="h-2"]')!;
  fireEvent.click(within(tanakaRow).getByRole('button', { name: '外す' }));
  const removeDialog = screen.getByRole('dialog', { name: 'Mac mini を Acme から外す' });
  expect(removeDialog.textContent).toContain('動いている作業は止まります');
  fireEvent.click(within(removeDialog).getByRole('button', { name: '外す' }));
  expect(section.querySelector('[data-host-id="h-2"]')).toBeNull();

  expect(ops).toEqual(['PATCH membersAddHosts=true', 'PUT h-3', 'DELETE h-2']);
  expect(changed).toHaveBeenCalledTimes(3);
});

test('member sees add control only when members-add policy is on, never sees admin switch, and personal workspace is read-only', async () => {
  const memberAcme = { id: 'acme', kind: 'organization', name: 'Acme', role: 'member' };
  const off = await mountWorkspaceHostsFrame(memberAcme, {
    kind: 'organization', role: 'member', pcAllowed: true, membersAddHosts: false, canAdd: false,
    hosts: [
      { id: 'h-own', name: 'My PC', kind: 'pc', status: 'ready', mine: true, shared: true, removable: true },
      { id: 'h-other', name: 'Team PC', kind: 'pc', status: 'ready', mine: false, shared: true, removable: false, owner: { uid: 'u-1', name: '佐藤' } },
    ],
    candidates: [],
  });
  const offSec = off.outlets.settingsBody.querySelector<HTMLElement>('[data-section="hosts"]')!;
  expect(within(offSec).queryByRole('button', { name: 'ホストを追加' })).toBeNull();
  expect(within(offSec).queryByRole('switch')).toBeNull();
  expect(within(offSec).getAllByRole('button', { name: '外す' })).toHaveLength(1);
  off.view.unmount();

  const on = await mountWorkspaceHostsFrame(memberAcme, {
    kind: 'organization', role: 'member', pcAllowed: true, membersAddHosts: true, canAdd: true,
    hosts: [{ id: 'h-other', name: 'Team PC', kind: 'pc', status: 'ready', mine: false, shared: true, removable: false, owner: { uid: 'u-1', name: '佐藤' } }],
    candidates: [{ id: 'h-mine', name: 'My Laptop', kind: 'pc', status: 'ready' }],
  });
  const onSec = on.outlets.settingsBody.querySelector<HTMLElement>('[data-section="hosts"]')!;
  expect(within(onSec).queryByRole('switch')).toBeNull();
  fireEvent.click(within(onSec).getByRole('button', { name: 'ホストを追加' }));
  fireEvent.click(within(onSec).getByRole('menuitem', { name: 'My Laptop' }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '追加' }));
  expect(on.ops).toEqual(['PUT h-mine']);
  on.view.unmount();

  const personal = { id: 'me', kind: 'personal', own: true, name: "佐藤's workspace", role: 'owner' };
  const ro = await mountWorkspaceHostsFrame(personal, {
    kind: 'personal', role: 'owner', pcAllowed: true, membersAddHosts: false, canAdd: false,
    hosts: [
      { id: 'h-1', name: 'この PC', kind: 'pc', status: 'ready', mine: true, removable: false },
      { id: 'h-cloud', name: 'cloud', kind: 'cloud', status: 'stopped', mine: true, removable: false },
    ],
    candidates: [],
  });
  const roSec = ro.outlets.settingsBody.querySelector<HTMLElement>('[data-section="hosts"]')!;
  expect(roSec.textContent).toContain('アカウントのホストが常に入ります');
  expect(roSec.textContent).not.toContain('ワークスペースの契約');
  expect(within(roSec).queryByRole('button', { name: 'ホストを追加' })).toBeNull();
  expect(within(roSec).queryByRole('button', { name: '外す' })).toBeNull();
  expect(within(roSec).queryByRole('switch')).toBeNull();
});

test('one-time owner ask dialog records dismiss or accept on pre-existing workspace hosts', async () => {
  const acme = { id: 'acme', kind: 'organization', name: 'Acme', role: 'owner' };
  const dismissed = await mountWorkspaceHostsFrame(acme, {
    kind: 'organization', role: 'owner', pcAllowed: true, membersAddHosts: false, canAdd: true, askOwner: true,
    hosts: [{ id: 'h-old', name: 'DESKTOP-SATO', kind: 'pc', status: 'ready', mine: true, shared: false, askOwner: true, removable: true }],
    candidates: [],
  });
  const dialog = screen.getByRole('dialog', { name: 'ホストを Acme に足しますか？' });
  expect(dialog.textContent).toContain('DESKTOP-SATO はこのワークスペースに登録されています');
  fireEvent.click(within(dialog).getByRole('button', { name: '足さない' }));
  expect(dismissed.ops).toEqual(['POST h-old/dismiss']);
  expect(screen.queryByRole('dialog')).toBeNull();
  dismissed.view.unmount();

  const accepted = await mountWorkspaceHostsFrame(acme, {
    kind: 'organization', role: 'owner', pcAllowed: true, membersAddHosts: false, canAdd: true, askOwner: true,
    hosts: [{ id: 'h-old', name: 'DESKTOP-SATO', kind: 'pc', status: 'ready', mine: true, shared: false, askOwner: true, removable: true }],
    candidates: [],
  });
  fireEvent.click(within(screen.getByRole('dialog', { name: 'ホストを Acme に足しますか？' })).getByRole('button', { name: '追加' }));
  expect(accepted.ops).toEqual(['PUT h-old']);
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('ConnectionNotice renders the host-removed notice without a retry action and blocks sending', () => {
  const lookup = (key: string) => key.split('.').reduce<any>((obj, part) => obj?.[part], jaUi) ?? key;
  const store = createUiStore();
  const noteHost = document.body.appendChild(document.createElement('div'));
  const sideHost = document.body.appendChild(document.createElement('div'));
  const liveHost = document.body.appendChild(document.createElement('div'));
  const connStatus = createConnectionStatus({
    present: connectionNotice => store.setState({ connectionNotice }),
    announce: connectionAnnouncement => store.setState({ connectionAnnouncement }),
    t: lookup,
    time: () => '12:00',
    check: async () => 'unreachable',
    reconnect: vi.fn(),
  });
  const listeners = new Set<(status: any) => void>();
  const plusHost = {
    status: { state: 'ready', cloudEnabled: true },
    subscribeStatus(fn: (status: any) => void) { listeners.add(fn); return () => listeners.delete(fn); },
    connect: vi.fn(), retry: vi.fn(), wakeCloud: vi.fn(), close: vi.fn(),
  };
  const link = createPlusHostLink({
    plusHost, connStatus, offline: vi.fn(), online: vi.fn(), versionMismatch: vi.fn(),
  });
  render(<ConnectionNotice store={store} noteHost={noteHost} sideHost={sideHost} liveHost={liveHost}
    recheck={connStatus.recheck} leave={connStatus.leave} act={connStatus.hostAction} />);

  act(() => {
    for (const fn of listeners) fn({ state: 'access-denied', reason: 'host_removed', cloudEnabled: true });
  });

  const note = noteHost.querySelector<HTMLElement>('#connNote')!;
  expect(note.hidden).toBe(false);
  expect(note.dataset.kind).toBe('host');
  expect(note.dataset.notice).toBe('hostRemoved');
  expect(note.textContent).toContain('このホストはワークスペースから外されました');
  expect(note.textContent).toContain('実行中の作業は止まりました');
  expect(note.querySelector('button')).toBeNull();
  expect(connStatus.blocksSend()).toBe(true);
  link.dispose();
});
