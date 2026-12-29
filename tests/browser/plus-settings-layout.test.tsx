// @vitest-environment jsdom
// Plus の設定の契約の layout: 2（1 節 = 1 ページ）: 左の列・見出し・タブ・見出しの右の操作は Pleiad が描き、Plus の本文は開いた節・タブの中身だけを描く
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AppFrame, type AppFrameProps, type FrameOutlets } from '../../web/ui/frame/AppFrame';
import { plusSettingsEntries, type PlusSettingsContext, type PlusSettingsContract, type PlusSettingsHandlers } from '../../web/ui/frame/PlusSettingsEntry';
import { validSettingsEntries } from '../../web/plus-settings-contract.mjs';

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.body.replaceChildren(); });

const answer = [
  { id: 'plus-account', group: 'plus', category: 'account', label: 'Account', layout: 2,
    sections: [{ id: 'profile', label: 'Profile' }, { id: 'links', label: 'Connections' }] },
  { id: 'plus-workspace', group: 'plus', category: 'workspace', label: 'Workspace', sub: 'Acme', tenantId: 'tenant-org', layout: 2,
    sections: [
      { id: 'overview', label: 'General' },
      { id: 'members', label: 'Members' },
      { id: 'billing', label: 'Usage and payment', tabs: [{ id: 'usage', label: 'Usage' }, { id: 'pay', label: 'Payment' }, { id: 'storage', label: 'Storage' }] },
    ],
    fields: [{ label: 'Monthly limit', section: 'billing', tab: 'pay', words: 'budget cap' }, { label: 'Lost', section: 'none' }] },
];

function renderContract(openSettings?: PlusSettingsHandlers['openSettings']) {
  const outlets = Object.fromEntries(['rail', 'header', 'list', 'body', 'settingsNav', 'settingsHeader', 'settingsBody']
    .map(name => [name, document.body.appendChild(document.createElement('div'))])) as FrameOutlets;
  const contexts: PlusSettingsContext[] = [];
  const disposed: string[] = [];
  const contract: PlusSettingsContract = {
    entries: validSettingsEntries(answer),
    mount: vi.fn((id: string, root: HTMLElement, context: PlusSettingsContext) => {
      contexts.push(context);
      const place = [id, context.section, context.tab].filter(Boolean).join('/');
      const row = document.createElement('div');
      row.dataset.settingLabel = 'Monthly limit';
      row.textContent = place;
      root.attachShadow({ mode: 'open' }).append(row);
      return () => { disposed.push(place); };
    }),
  };
  const handlers: PlusSettingsHandlers = { session: {}, tenantId: 'tenant-1', theme: () => 'light',
    close: vi.fn(), openExternal: vi.fn(), signOut: vi.fn(), changed: vi.fn(), openSettings };
  const settings = plusSettingsEntries(contract, handlers, key => key);
  const props: AppFrameProps = {
    outlets, route: { area: 'settings', path: ['plus-workspace', 'overview'] }, areas: [], settings,
    plus: { available: true, connected: true, email: 'test@example.invalid', operator: false }, listOpen: true, narrow: false,
    translate: key => key, onNavigate: vi.fn(), onExternal: vi.fn(), onListChange: vi.fn(),
  };
  const view = render(<AppFrame {...props} />);
  return { props, contract, contexts, disposed, body: within(outlets.settingsBody), menu: screen.getByRole('navigation', { name: 'app.settings' }),
    go: (...path: string[]) => view.rerender(<AppFrame {...props} route={{ area: 'settings', path }} />) };
}

test('each section is one row and one page: the body gets only the open section and tab, and is remade when either changes', async () => {
  const { props, contract, contexts, disposed, body, menu, go } = renderContract();
  const rows = (group: string) => [...menu.querySelectorAll(`[data-settings-group="${group}"] .settings-link`)].filter(row => !(row as HTMLElement).hidden).map(row => row.textContent);
  expect(rows('account')).toEqual(['settings.nav.remote', 'settings.nav.data', 'Profile', 'Connections']);
  expect(rows('workspace')).toEqual(['General', 'Members', 'Usage and payment']);
  await waitFor(() => expect(contexts).toHaveLength(1));
  // 見出しは節の名前。1 種類だけの節にタブの列は出ない
  expect(body.getByRole('heading', { level: 3 }).textContent).toBe('General');
  expect(body.queryByRole('tab')).toBeNull();
  expect(contexts[0]).toMatchObject({ layout: 2, section: 'overview', tenantId: 'tenant-org' });
  expect(contexts[0].tab).toBeUndefined();

  // タブの名指しが無ければ先頭のタブ。タブの列は Pleiad が描き、押すと道筋が変わる
  fireEvent.click(within(menu).getByRole('button', { name: 'Usage and payment' }));
  expect(props.onNavigate).toHaveBeenLastCalledWith({ area: 'settings', path: ['plus-workspace', 'billing'] });
  go('plus-workspace', 'billing');
  await waitFor(() => expect(contexts).toHaveLength(2));
  expect(contexts[1]).toMatchObject({ section: 'billing', tab: 'usage' });
  expect(contexts[0].signal.aborted).toBe(true);
  expect(disposed).toEqual(['plus-workspace/overview']);
  expect(body.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Usage', 'Payment', 'Storage']);
  fireEvent.click(body.getByRole('tab', { name: 'Payment' }));
  expect(props.onNavigate).toHaveBeenLastCalledWith({ area: 'settings', path: ['plus-workspace', 'billing', 'pay'] });
  go('plus-workspace', 'billing', 'pay');
  await waitFor(() => expect(contexts).toHaveLength(3));
  expect(contexts[2]).toMatchObject({ section: 'billing', tab: 'pay' });
  expect(body.getByRole('tab', { selected: true }).textContent).toBe('Payment');
  expect(within(menu).getByRole('button', { current: 'page' }).textContent).toBe('Usage and payment');

  // 今の Plus の節を指していた住所（使用量・ストレージ・管理）は、同じ中身のある所を開く
  go('plus-workspace', 'storage');
  await waitFor(() => expect(contexts).toHaveLength(4));
  expect(contexts[3]).toMatchObject({ section: 'billing', tab: 'storage' });
  go('plus-workspace', 'admin');
  await waitFor(() => expect(contexts).toHaveLength(5));
  expect(contexts[4].section).toBe('overview');
  expect(contract.mount).toHaveBeenCalledTimes(5);
});

test('the body can put one action beside the title, which goes away with the page, and can open another page', async () => {
  const openSettings = vi.fn((path: string) => path === 'plus-workspace/billing/pay');
  const { contexts, body, go } = renderContract(openSettings);
  await waitFor(() => expect(contexts).toHaveLength(1));
  const onPress = vi.fn();
  act(() => contexts[0].setAction!({ label: 'Invite', onPress, primary: true, expanded: false }));
  const action = body.getByRole('button', { name: 'Invite' });
  expect(action.closest('.settings-page-title')).not.toBeNull();
  expect(action.className).toContain('btn-primary');
  expect(action.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(action);
  expect(onPress).toHaveBeenCalledOnce();
  act(() => contexts[0].setAction!({ label: 'Invite', onPress, disabled: true }));
  expect((body.getByRole('button', { name: 'Invite' }) as HTMLButtonElement).disabled).toBe(true);
  act(() => contexts[0].setAction!(null));
  expect(body.queryByRole('button', { name: 'Invite' })).toBeNull();
  // 操作を出したままページを離れても、次のページには残らない。離れた後に届いたものも出さない
  act(() => contexts[0].setAction!({ label: 'Invite', onPress }));
  go('plus-workspace', 'members');
  await waitFor(() => expect(contexts).toHaveLength(2));
  expect(body.queryByRole('button', { name: 'Invite' })).toBeNull();
  act(() => contexts[0].setAction!({ label: 'Late', onPress }));
  expect(body.queryByRole('button', { name: 'Late' })).toBeNull();

  expect(contexts[1].open!('plus-workspace/billing/pay')).toBe(true);
  expect(contexts[1].open!('remote/share')).toBe(false);
  expect(contexts[1].open!(null as unknown as string)).toBe(false);
  expect(openSettings.mock.calls).toEqual([['plus-workspace/billing/pay'], ['remote/share']]);
});

test('the search finds Plus fields by name and other words, opens their tab and scrolls to the row inside the Shadow DOM', async () => {
  const { props, contexts, menu, go } = renderContract();
  await waitFor(() => expect(contexts).toHaveLength(1));
  const search = (value: string) => fireEvent.change(within(menu).getByRole('searchbox'), { target: { value } });
  search('budget');
  const hits = [...menu.querySelectorAll('.settings-hit')];
  expect(hits.map(hit => [hit.querySelector('span')!.textContent, hit.querySelector('small')!.textContent])).toEqual([['Monthly limit', 'Usage and payment › Payment']]);
  search('lost');
  expect(menu.querySelector('.settings-hit')).toBeNull();
  search('monthly');
  const scrolled = vi.fn();
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scrolled });
  fireEvent.click(menu.querySelector('.settings-hit')!);
  expect(props.onNavigate).toHaveBeenLastCalledWith({ area: 'settings', path: ['plus-workspace', 'billing', 'pay'] });
  go('plus-workspace', 'billing', 'pay');
  await waitFor(() => expect(scrolled).toHaveBeenCalledOnce());
  expect(scrolled.mock.contexts[0].textContent).toBe('plus-workspace/billing/pay');
});
