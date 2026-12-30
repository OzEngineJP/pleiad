// @vitest-environment jsdom
// 設定の項目の出し分け（web/setting-shows.mjs）。出る行は欄から導いたものと同じで、この PC のアプリから PC を見る画面は変わらない。
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setSettingContext, settingContext, showsRule, ITEM_SHOWS } from '../../web/setting-shows.mjs';
import { SETTING_SHOWS } from '../../web/setting-shows.generated.mjs';
import { settingsPages } from '../../web/frame-settings.mjs';
import { settingsPageList } from '../../web/settings-pages.mjs';
import { SettingsNavigation } from '../../web/ui/frame/SettingsNavigation';
import { SettingRow } from '../../web/ui/patterns/SettingRow';
import { SelectedHostKind, useShows } from '../../web/ui/patterns/useShows';
import { McpSettings } from '../../web/ui/frame/settings/plugins/McpSettings';
import { NotificationSettings } from '../../web/ui/frame/settings/NotificationSettings';
import type { PluginsSource } from '../../web/ui/frame/settings/plugins/shared';
import type { SettingsEntry } from '../../web/ui/frame/types';

// この環境では辞書ファイルを読めず、文は訳のキーのまま出る
vi.mock('../../web/ui/frame/settings-scope', () => ({ useSettingScope: () => ({ scope: 'host' }) }));

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); setSettingContext({ screen: 'desktop', host: 'pc' }); });

const COMBOS = [
  { screen: 'desktop', host: 'pc' }, { screen: 'desktop', host: 'cloud' },
  { screen: 'browser', host: 'pc' }, { screen: 'browser', host: 'cloud' },
] as const;
const derived = (rule: { screens: readonly string[]; hosts: readonly string[] }) =>
  rule.screens.includes(settingContext().screen) && rule.hosts.includes(settingContext().host);
const pageIds = () => settingsPages.filter(([, , , , rule]) => derived(rule)).map(([id]) => id);

/** 左の列に出ている固定のページの ID */
function shownPages() {
  return settingsPages.filter(([, button]) => {
    const node = document.getElementById(button);
    return node && !node.hidden;
  }).map(([id]) => id);
}

function renderNavigation() {
  // 操作の権限・連携は、中身の登録が無いと行を出さない
  const settings = ['access', 'links'].map(id => ({ id, label: id, group: 'application' })) as unknown as SettingsEntry[];
  const t = (key: string) => key;
  const Navigation = () => {
    useShows();
    return <SettingsNavigation pages={settingsPageList({ settings, plus: { available: true, connected: true, email: '', operator: false }, t })}
      current="connections" translate={t} onOpen={vi.fn()} />;
  };
  render(<Navigation />);
}
/** 出しているタブ（'ページ/タブ'） */
const shownTabs = () => settingsPageList({ settings: [], plus: { available: true, connected: true, email: '', operator: false }, t: key => key })
  .flatMap(page => page.tabs.map(tab => `${page.id}/${tab.id}`));

test('クラウドにつないだブラウザー版の左の列は、欄から導いたページと同じ', () => {
  setSettingContext({ screen: 'browser', host: 'cloud' });
  renderNavigation();
  expect(shownPages()).toEqual(pageIds());
  expect(shownPages()).not.toContain('remote');
  expect(shownTabs()).toContain('plugins/mcp');
  expect(shownTabs()).not.toContain('plugins/outside');
});

test('左の列は、ホストの種類が後から分かっても描き直す', async () => {
  setSettingContext({ screen: 'desktop', host: 'pc' });
  renderNavigation();
  await waitFor(() => expect(shownPages()).toContain('remote'));
  expect(shownTabs()).toContain('plugins/outside');
  act(() => setSettingContext({ screen: 'browser', host: 'cloud' }));
  await waitFor(() => expect(shownPages()).not.toContain('remote'));
  expect(shownTabs()).not.toContain('plugins/outside');
});

test('行は、指した名前の欄で出る・出ない（4 通り）。この PC のアプリで PC を見る画面では、クラウド向け以外の全部が出る', () => {
  const names = [...Object.keys(SETTING_SHOWS), ...Object.keys(ITEM_SHOWS)];
  for (const combo of COMBOS) {
    setSettingContext(combo);
    const { container, unmount } = render(<>{names.map(name => <SettingRow key={name} item={name} label={name} />)}</>);
    const shown = [...container.querySelectorAll('.setting-row-label')].map(node => node.textContent);
    expect(shown).toEqual(names.filter(name => derived(showsRule(name)!)));
    if (combo.screen === 'desktop' && combo.host === 'pc') expect(names.filter(name => !shown.includes(name))).toEqual(['voice.callSummary']);
    unmount();
  }
});

function mcpSource(): PluginsSource {
  const answers: Record<string, unknown> = {
    mcpMatrix: { agents: ['claude'], rows: [{ key: 'docs', name: 'docs', kind: 'ply', group: 'ply', transport: 'http', on: true, rowChangeableOn: true, cells: {} }] },
    listPlyMcp: { servers: [{ name: 'docs', transport: 'http', url: 'https://x.example/mcp', auth: 'oauth', authStatus: { state: 'signed-in' } }], revision: 'r', storage: { encrypted: false } },
    readPlyMcp: { name: 'docs', value: { transport: 'http', url: 'https://x.example/mcp', auth: 'oauth' } },
  };
  return { request: vi.fn(async (command: string) => answers[command]) };
}
const pressed = (name: string) => screen.queryByRole('button', { name })?.getAttribute('aria-pressed');

test.each([['cloud', false], ['pc', true]] as const)('外部 MCP（%s）: ブラウザでのログインを出すのは PC だけ。登録済みの行は残る', async (host, login) => {
  setSettingContext({ screen: 'browser', host });
  render(<McpSettings source={mcpSource()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'docs' }));
  expect(Boolean(screen.queryByRole('button', { name: 'mcp.loginAgain' }))).toBe(login);
  expect(Boolean(screen.queryByRole('button', { name: 'mcp.logout' }))).toBe(login);

  // 編集: ログインを出せない所では、トークンを選んだ形で開く
  fireEvent.click(screen.getByRole('button', { name: 'mcp.edit' }));
  await waitFor(() => expect(pressed('mcp.auth.token')).toBe(login ? 'false' : 'true'));
  expect(pressed('mcp.auth.oauth')).toBe(login ? 'true' : undefined);
  fireEvent.click(screen.getByRole('button', { name: 'settings.plugins.close' }));

  // 追加: 同じく、最初に選ばれるのはトークン
  fireEvent.click(screen.getByRole('button', { name: 'mcp.add' }));
  expect(pressed(login ? 'mcp.auth.oauth' : 'mcp.auth.token')).toBe('true');
});

function notifySource(devices: unknown[]) {
  const snapshot = { status: { pc: { done: true, reply: true, failed: true }, devices }, saving: false, error: '' };
  return { subscribe: () => () => {}, getSnapshot: () => snapshot, refresh: vi.fn(), changePc: vi.fn(), changeDevice: vi.fn() } as never;
}

test('通知の「スマホ」は、端末を足せない画面では端末がある時だけ出す', () => {
  const phones = () => Boolean(screen.queryByText('settings.notify.phone.title'));
  const device = { id: 'd1', name: 'phone', notify: {} };
  for (const combo of COMBOS) {
    setSettingContext(combo);
    const none = render(<NotificationSettings source={notifySource([])} t={key => key} />);
    expect(phones()).toBe(combo.screen === 'desktop' && combo.host === 'pc');
    none.unmount();
    const one = render(<NotificationSettings source={notifySource([device])} t={key => key} />);
    expect(phones()).toBe(true);
    one.unmount();
  }
});

test.each(['pc', 'cloud'] as const)('別ホストの音声とペアリングは選択先の種類で判定する (%s)', host => {
  setSettingContext(host === 'pc' ? { screen: 'browser', host: 'cloud' } : { screen: 'desktop', host: 'pc' });
  function Rows() {
    const show = useShows();
    return <>{show('voice.localModels') && 'PC'}{show('voice.callSummary') && 'Cloud'}{show('notify.addPhone') && 'Pair'}</>;
  }
  const { container } = render(<SelectedHostKind.Provider value={host}><Rows /></SelectedHostKind.Provider>);
  expect(container.textContent).toBe(host === 'pc' ? 'PC' : 'Cloud');
});
