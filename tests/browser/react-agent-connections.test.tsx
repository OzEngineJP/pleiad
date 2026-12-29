// @vitest-environment jsdom
// 設定 › エージェントの接続先の一覧（行・状態・操作・SDK・ログインの途中の案内・接続先の一覧の枠）。
// 行の段の決め方は本物の部品（web/agent-row-core.mjs の createRowKit）を使い、認証の状態と操作は小さな写しで差し替える
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { SetupSettings } from '../../web/ui/frame/settings/SetupSettings';
import type { AgentConnectionsSource } from '../../web/ui/frame/settings/AgentConnections';
import { createRowKit } from '../../web/agent-row-core.mjs';
import { t as appT } from '../../web/i18n.mjs';

afterEach(cleanup);
// jsdom には CSS.escape が無い（実ブラウザーにはある）
if (!(globalThis as { CSS?: { escape?: unknown } }).CSS?.escape) {
  (globalThis as unknown as { CSS: { escape: (s: string) => string } }).CSS = { escape: (s: string) => s.replace(/[^\w-]/g, c => `\\${c}`) };
}

const t = (key: string, values?: Record<string, string | number>) => values ? `${key} ${JSON.stringify(values)}` : key;
type Auth = Record<string, any>;
type Backend = { id: string; label: string; shortLabel?: string | null; capabilities?: Record<string, any> };

function fakeConnections(backends: Backend[], auth: Record<string, Auth>, extra: { source?: Partial<AgentConnectionsSource>; conn?: Record<string, any> } = {}) {
  const state = {
    backends, auth: new Map(Object.entries(auth)), authNote: new Map<string, string>(),
    logoutNote: new Map<string, string>(), authUrl: new Map<string, { url: string; message?: string }>(),
  };
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of [...listeners]) listener(); };
  const calls: string[] = [];
  const actions = { login: vi.fn(), cancel: vi.fn(), check: vi.fn(), sdk: vi.fn() };
  const kit = createRowKit({
    getAuth: (id: string) => state.auth.get(id), getEndpoints: () => new Set<string>(), isRemote: () => false,
    termsUrl: 'https://example.test/terms', actions, onChange: notify,
  });
  const rowAgent = (b: Backend) => ({ id: b.id, label: b.label, capabilities: b.capabilities, ...state.auth.get(b.id) && { installCommand: state.auth.get(b.id)!.installCommand, installUrl: state.auth.get(b.id)!.installUrl } });
  // 一覧の面（ConnectionPanels）の状態と操作は controller と 3 つの store が持つ。ここでは、描くのに要る分だけの写し
  const fakeStore = (more: Record<string, unknown> = {}) => ({ subscribe: () => () => {}, state: { version: 0 }, openAgent: '', ...more });
  const conn: Record<string, any> = {
    openAgent: '', addOpen: '', logoutAsking: '', loggingOut: new Set<string>(),
    connCounts: vi.fn(() => ({ n: 2, fix: 0 })), askConnLists: vi.fn(), askLogout: vi.fn(), toggleAgentConn: vi.fn(),
    revealAgentConns: vi.fn(), closeAgentConns: vi.fn(), connIsDefault: vi.fn(() => false),
    adding: vi.fn(() => false), login: vi.fn(), setConnDefault: vi.fn(), addEnding: vi.fn(),
    ...extra.conn,
  };
  const source: AgentConnectionsSource = {
    read: () => state,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    agentRows: kit as unknown as AgentConnectionsSource['agentRows'],
    rowAgent, isRemote: () => false, plusSignedIn: () => false, openPlusPage: vi.fn(),
    conn,
    stores: { claudeAccounts: fakeStore({ envApiKey: () => false }), agentAccounts: fakeStore(), compatEndpoints: fakeStore() } as unknown as AgentConnectionsSource['stores'],
    checkAuthNow: vi.fn(),
    submitCode: vi.fn(async () => true),
    focusTargets: { auth: null, logout: null },
    ...extra.source,
  };
  return { source, state, notify, actions, calls, listeners, conn };
}

function mount(source: AgentConnectionsSource, props: { agent?: string; toUpdate?: boolean } = {}) {
  return render(<SetupSettings options={{ connections: source, recheck: async () => {} }} agent={props.agent} toUpdate={props.toUpdate} t={t} />);
}

const row = (id: string) => document.querySelector(`#authSec .agent-card[data-agent="${id}"]`) as HTMLElement;
/** 行の下の段（状態・版・知らせ） */
const line = (card: HTMLElement) => card.querySelector('.agent-row-line')?.textContent;

test('a signed-in agent without a connection list offers sign-out and a status check, and opens to show where its CLI is', () => {
  const { source, conn, notify } = fakeConnections([{ id: 'opencode', label: 'OpenCode' }],
    { opencode: { installed: true, supported: true, loggedIn: true, account: 'me@example.test', cliPath: '/bin/opencode', cliVersion: '1.2' } });
  mount(source);
  const card = row('opencode');
  expect(within(card).getByText('settings.agents.stateOn')).toBeTruthy();
  fireEvent.click(within(card).getByRole('button', { name: 'settings.agents.signOut' }));
  expect(source.conn.askLogout).toHaveBeenCalledWith(expect.objectContaining({ id: 'opencode' }));
  fireEvent.click(within(card).getByRole('button', { name: /settings\.agents\.recheckOf/ }));
  expect(source.checkAuthNow).toHaveBeenCalledOnce();
  expect(line(card)).toBe('settings.agents.stateOn · me@example.test · 1.2');
  const body = card.querySelector('.agent-conn') as HTMLElement;
  expect(body.hidden).toBe(true);
  fireEvent.click(within(card).getByRole('button', { name: /cliSelection\.aria/ }));
  expect(conn.toggleAgentConn).toHaveBeenCalledWith(expect.objectContaining({ id: 'opencode' }));
  conn.openAgent = 'opencode';
  act(() => notify());
  expect(body.hidden).toBe(false);
  expect(body.querySelector('.conn-panel')).toBeNull();
  const path = body.querySelector('.agent-path')!;
  expect(path.textContent).toBe('/bin/opencode');
  expect(path.getAttribute('title')).toContain('settings.agents.cliVersion');
});

test('a logged-out agent shows the sign-in step through the shared row state and starts the login', () => {
  const { source, actions } = fakeConnections([{ id: 'codex', label: 'Codex' }],
    { codex: { installed: true, supported: true, loggedIn: false } });
  mount(source);
  const card = row('codex');
  expect(within(card).getByText('settings.agents.loggedOut')).toBeTruthy();
  fireEvent.click(within(card).getByRole('button', { name: appT('settings.agents.signIn') }));
  expect(actions.login).toHaveBeenCalledWith(expect.objectContaining({ id: 'codex' }));
});

test('an agent with connection lists shows a count, a status check and a toggle; the list body (CLI login card first) sits in the closed frame', () => {
  const { source } = fakeConnections([{ id: 'claude', label: 'Claude Code', capabilities: { accounts: 'token' } }],
    { claude: { installed: true, supported: true, loggedIn: true } });
  mount(source);
  const card = row('claude');
  expect(within(card).getByText('conn.count {"n":2}')).toBeTruthy();
  expect(within(card).queryByRole('button', { name: 'settings.agents.signOut' })).toBeNull();
  const host = card.querySelector('.agent-conn') as HTMLElement;
  expect(host.hidden).toBe(true);
  expect(host.querySelector('.conn-panel [data-conn="cli"]')).toBeTruthy();
  expect(source.conn.askConnLists).toHaveBeenCalled();
  const toggle = within(card).getByRole('button', { name: /conn\.toggle/ });
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(toggle);
  expect(source.conn.toggleAgentConn).toHaveBeenCalledWith(expect.objectContaining({ id: 'claude' }));
  fireEvent.click(within(card).getByRole('button', { name: /settings\.agents\.recheckOf/ }));
  expect(source.checkAuthNow).toHaveBeenCalledOnce();
});

test('a redraw keeps the rows and the list body (not rebuilt); the open state follows the controller', () => {
  const { source, state, notify, conn } = fakeConnections([{ id: 'claude', label: 'Claude Code', capabilities: { accounts: 'token' } }],
    { claude: { installed: true, supported: true, loggedIn: true } });
  mount(source);
  const card = row('claude');
  const host = card.querySelector('.agent-conn') as HTMLElement;
  const panel = host.querySelector('.conn-panel');
  expect(card.classList.contains('open')).toBe(false);
  conn.openAgent = 'claude';
  state.auth.set('claude', { installed: true, supported: true, loggedIn: true, accountReady: true });
  act(() => notify());
  expect(row('claude')).toBe(card);
  expect(card.querySelector('.agent-conn')).toBe(host);
  expect(host.querySelector('.conn-panel')).toBe(panel);
  expect(host.hidden).toBe(false);
  expect(card.classList.contains('open')).toBe(true);
  expect(card.querySelector('.connect')!.getAttribute('aria-expanded')).toBe('true');
});

test('a counted row says how many connections need attention', () => {
  const { source } = fakeConnections([{ id: 'antigravity', label: 'Antigravity', capabilities: { accounts: 'agent' } }],
    { antigravity: { installed: true, supported: true, loggedIn: true } },
    { conn: { connCounts: vi.fn(() => ({ n: 1, fix: 1 })) } });
  mount(source);
  const state = row('antigravity').querySelector('.agent-row-line.agent-strong')!;
  expect(state.textContent).toBe('conn.needFix {"n":1}');
  expect(state.querySelector('.setting-warn-mark')).toBeTruthy();
});

test('a login in progress shows the cancel step, the login links and a code box that only submits real input', async () => {
  const { source, state, actions } = fakeConnections([{ id: 'claude', label: 'Claude Code', capabilities: { submitCode: true } }],
    { claude: { installed: true, supported: true, loggedIn: false, pending: true } });
  state.authUrl.set('claude', { url: 'https://login.example.test/start', message: 'Paste the code' });
  mount(source);
  const card = row('claude');
  expect(line(card)).toBe('conn.pending');
  fireEvent.click(within(card).getByRole('button', { name: /settings\.agents\.cancelLogin/ }));
  expect(actions.cancel).toHaveBeenCalledOnce();
  expect(card.querySelector('.agent-row-actions a[data-act="open-login"]')?.getAttribute('href')).toBe('https://login.example.test/start');
  // 開く入口は行の右だけ。リンクのコピーは行の下
  expect(card.querySelector('.auth-links a')).toBeNull();
  expect(card.querySelector('.auth-links button')).toBeTruthy();
  // URL のときは案内の文を出さず、入口のボタンだけにする
  expect(card.querySelector('.auth-url')).toBeNull();
  const input = within(card).getByPlaceholderText('settings.agents.pasteCode') as HTMLInputElement;
  const send = within(card).getByRole('button', { name: 'settings.agents.submitCode' });
  fireEvent.click(send);
  expect(source.submitCode).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: '  fake-code  ' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(source.submitCode).toHaveBeenCalledWith(expect.objectContaining({ id: 'claude' }), 'fake-code'));
  expect((send as HTMLButtonElement).disabled).toBe(true);
});

test('a command to type in a terminal is shown with its note, and a failed code leaves the box usable', async () => {
  const submitCode = vi.fn(async () => false);
  const { source, state } = fakeConnections([{ id: 'agy', label: 'Antigravity', capabilities: { submitCode: true } }],
    { agy: { installed: true, supported: true, loggedIn: false, pending: true } }, { source: { submitCode } });
  state.authUrl.set('agy', { url: 'agy login --code', message: 'Run this in a terminal' });
  mount(source);
  const card = row('agy');
  expect(card.querySelector('.auth-url')?.textContent).toBe('Run this in a terminal');
  expect(card.querySelector('.auth-links code')?.textContent).toBe('agy login --code');
  const input = within(card).getByPlaceholderText('settings.agents.pasteCode');
  fireEvent.change(input, { target: { value: 'fake-code' } });
  const send = within(card).getByRole('button', { name: 'settings.agents.submitCode' }) as HTMLButtonElement;
  fireEvent.click(send);
  await waitFor(() => expect(submitCode).toHaveBeenCalled());
  await waitFor(() => expect(send.disabled).toBe(false));
});

test('the SDK row follows its own steps: fetch with the terms line, progress, failure, and folded when ready', () => {
  const { source, state, notify, actions } = fakeConnections([{ id: 'claude', label: 'Claude Code' }],
    { claude: { installed: true, supported: true, loggedIn: true, sdk: {} } });
  mount(source);
  const card = row('claude');
  expect(card.querySelector('[data-note="sdk"] small')?.textContent).toBe('settings.agents.row.sdkNone · settings.agents.claudeSdk.terms');
  expect(card.querySelector('a.lnk.q')?.getAttribute('href')).toBe('https://example.test/terms');
  fireEvent.click(within(card).getByRole('button', { name: 'settings.agents.claudeSdk.fetch' }));
  expect(actions.sdk).toHaveBeenCalledOnce();

  state.auth.set('claude', { installed: true, supported: true, loggedIn: true, sdk: { fetching: { received: 512, total: 1024 } } });
  act(() => notify());
  const bar = card.querySelector('[role="progressbar"]')!;
  expect(bar.getAttribute('aria-valuenow')).toBe('50');
  expect(card.querySelector('[data-note="sdk"]')?.textContent).toContain('settings.agents.claudeSdk.fetching');
  expect(card.querySelector('a.lnk.q')).toBeNull();

  state.auth.set('claude', { installed: true, supported: true, loggedIn: true, sdk: { error: { detail: 'offline' } } });
  act(() => notify());
  expect(card.querySelector('[data-note="sdk"] .agent-strong')?.textContent).toBe(appT('settings.agents.claudeSdk.failedWith', { error: 'offline' }));
  expect(within(card).getByRole('button', { name: 'settings.agents.claudeSdk.retry' })).toBeTruthy();

  state.auth.set('claude', { installed: true, supported: true, loggedIn: true, sdk: { ready: true } });
  act(() => notify());
  expect(card.querySelector('[data-note="sdk"]')).toBeNull();
});

test('a missing agent offers install; once opened it waits and offers to copy the command', async () => {
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  const { source, state, actions } = fakeConnections([{ id: 'opencode', label: 'OpenCode' }],
    { opencode: { installed: false, supported: true, installCommand: 'npm i -g opencode' } });
  mount(source);
  const card = row('opencode');
  expect(line(card)).toBe('settings.agents.row.missing');
  expect(actions.login).not.toHaveBeenCalled();
  state.auth.get('opencode')!.installUrl = '';
  act(() => { source.agentRows.on.install({ id: 'opencode' } as never); });
  expect(line(card)).toBe('settings.agents.row.waitingInstall');
  expect(card.querySelector('.agent-command code')?.textContent).toBe('npm i -g opencode');
  fireEvent.click(within(card).getByRole('button', { name: 'settings.agents.copyCommand' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('npm i -g opencode'));
  await waitFor(() => expect(within(card).getByRole('button', { name: 'settings.agents.commandCopied' })).toBeTruthy());
});

test('login and logout failures stay on the card they came from', () => {
  const { source, state } = fakeConnections([
    { id: 'codex', label: 'Codex' }, { id: 'claude', label: 'Claude Code', capabilities: { accounts: 'token' } },
  ], {
    codex: { installed: true, supported: true, loggedIn: true },
    claude: { installed: true, supported: true, loggedIn: false },
  });
  state.authNote.set('claude', 'Login timed out');
  state.logoutNote.set('codex', 'Sign-out failed');
  state.logoutNote.set('claude', 'not shown');
  mount(source);
  expect(row('claude').querySelector('.auth-note')?.textContent).toBe('Login timed out');
  expect(row('claude').querySelectorAll('.auth-note')).toHaveLength(1);
  expect(row('codex').querySelector('.auth-note[role="alert"]')?.textContent).toBe('Sign-out failed');
});

test('only a card whose state changed is announced, and not the first time', async () => {
  const { source, state, notify } = fakeConnections([{ id: 'codex', label: 'Codex' }, { id: 'claude', label: 'Claude Code' }],
    { codex: { installed: true, supported: true, loggedIn: false }, claude: { installed: true, supported: true, loggedIn: true } });
  mount(source);
  const live = document.getElementById('authLive')!;
  expect(live.textContent).toBe('');
  state.auth.set('codex', { installed: true, supported: true, loggedIn: true });
  act(() => notify());
  await waitFor(() => expect(live.textContent).toBe('Codex: settings.agents.stateOn'));
  act(() => notify());
  expect(live.textContent).toBe('Codex: settings.agents.stateOn');
});

test('the requested agent is opened after the first draw, and leaving closes every open list', () => {
  const { source } = fakeConnections([{ id: 'claude', label: 'Claude Code', capabilities: { accounts: 'token' } }],
    { claude: { installed: true, supported: true, loggedIn: true } });
  const view = mount(source, { agent: 'claude' });
  expect(source.conn.revealAgentConns).toHaveBeenCalledWith('claude');
  view.unmount();
  expect(source.conn.closeAgentConns).toHaveBeenCalled();
});

test('the row that was focused keeps focus when its buttons swap, and a lost focus goes to the swapped button', () => {
  const { source, state, notify } = fakeConnections([{ id: 'codex', label: 'Codex' }],
    { codex: { installed: true, supported: true, loggedIn: false } });
  mount(source);
  const login = within(row('codex')).getByRole('button', { name: appT('settings.agents.signIn') });
  login.focus();
  source.focusTargets.auth = { agent: 'codex', pending: true };
  state.auth.set('codex', { installed: true, supported: true, loggedIn: false, pending: true });
  act(() => notify());
  expect(document.activeElement?.getAttribute('data-act')).toBe('cancel');
  expect(source.focusTargets.auth).toBeNull();
});

test('with no agents the list is hidden, and the recheck button is still there', () => {
  const { source } = fakeConnections([], {});
  mount(source);
  expect((document.getElementById('authSec') as HTMLElement).hidden).toBe(true);
  expect(screen.getByRole('button', { name: 'settings.agents.recheck' })).toBeTruthy();
});

test('Claude and Codex share the executable picker with one common namespace, and each picks only its own', async () => {
  const status = (path: string, envName: string) => ({
    mode: 'auto', selected: null, envCommand: null, envName, missingSelected: false, unreadableSelected: false, newerVersion: null,
    automatic: { path, version: '2.1.328' }, effective: { path, version: '2.1.328' },
    candidates: [{ path, version: '2.1.328', source: 'path' }, { path: `${path}.2`, version: '2.1.300', source: 'local-bin' }],
    runningExecutable: null, executableUpdate: null, runningConversations: 0, pending: null, switching: false, selectable: true,
  });
  const make = (path: string, envName: string) => {
    const select = vi.fn(async () => status(path, envName));
    return {
      select,
      source: {
        status: status(path, envName), error: '',
        refresh: async () => status(path, envName), select,
        probe: async () => ({ path, exists: true, version: '2.1.328' }),
        switchNow: async () => status(path, envName), update: async () => {},
      },
    };
  };
  const claudeCli = make('/bin/claude', 'PLEIAD_CLAUDE_BIN');
  const codexCli = make('/bin/codex', 'PLEIAD_CODEX_BIN');
  const { source } = fakeConnections([
    { id: 'claude', label: 'Claude Code', shortLabel: 'Claude', capabilities: { cliSelection: true } },
    { id: 'codex', label: 'Codex', shortLabel: 'Codex', capabilities: { cliSelection: true } },
  ], {
    claude: { installed: true, supported: true, loggedIn: true },
    codex: { installed: true, supported: true, loggedIn: true },
  }, {
    source: { cliSelection: (id: string) => id === 'claude' ? claudeCli.source : id === 'codex' ? codexCli.source : undefined },
  });
  mount(source);
  expect(picker('codex').getAttribute('aria-label')).toContain('"agent":"Codex"');
  const items = openPicker('claude');
  expect(picker('claude').getAttribute('aria-label')).toContain('"agent":"Claude"');
  expect(items.map(item => item.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
  await act(async () => { fireEvent.click(items[2]); });
  expect(claudeCli.select).toHaveBeenCalledWith('/bin/claude.2');
  expect(codexCli.select).not.toHaveBeenCalled();
});

/** 実行ファイルの選択と、開いた候補（自動・見つけたもの） */
const picker = (id: string) => row(id).querySelector('.agent-exe .ak-selbtn') as HTMLButtonElement;
function openPicker(id: string) {
  fireEvent.click(picker(id));
  return screen.getAllByRole('menuitemradio');
}

function outdatedClaude(update: Record<string, unknown> | null, more: Record<string, unknown> = {}, cli: Record<string, unknown> = {}) {
  const path = '/bin/claude';
  const view = {
    status: {
      mode: 'auto', selected: null, envCommand: null, envName: 'PLEIAD_CLAUDE_BIN', newerVersion: '2.1.352',
      automatic: { path, version: '2.1.123' }, effective: { path, version: '2.1.123' }, candidates: [{ path, version: '2.1.123', source: 'path' }],
      runningExecutable: null, runningConversations: 0, pending: null, switching: false, selectable: true, update, ...more,
    },
    error: '', refresh: vi.fn(async () => {}), select: vi.fn(), probe: vi.fn(), switchNow: vi.fn(), update: vi.fn(async () => {}), ...cli,
  };
  const fake = fakeConnections([{ id: 'claude', label: 'Claude Code', shortLabel: 'Claude', capabilities: { cliSelection: true, accounts: true } }],
    { claude: { installed: true, supported: true, loggedIn: true } }, { source: { cliSelection: () => view as any } });
  return { ...fake, view };
}
test('an updated custom executable supplies both versions even when the running process has no version', async () => {
  const path = '/custom/codex';
  const effective = { path, version: '0.177.3' };
  const view = {
    status: { mode: 'custom', selected: path, effective, candidates: [], selectable: true },
    refresh: vi.fn(), probe: vi.fn(async () => effective), select: vi.fn(),
  };
  const { source, notify } = fakeConnections([{ id: 'codex', label: 'Codex', capabilities: { cliSelection: true } }],
    { codex: { installed: true, supported: true, loggedIn: true } }, { source: { cliSelection: () => view as any } });
  mount(source);
  const card = row('codex');
  const versions = () => [card.querySelector('[data-part="version"]')?.textContent, card.querySelector('.agent-exe-path small')?.textContent];
  openPicker('codex');
  fireEvent.click(screen.getByRole('menuitem', { name: /^cliSelection\.custom / }));
  // 選んであるパスを打ち直しても、確かめ直さずサーバーの状態を出す
  const input = within(card).getByLabelText(/^cliSelection\.pathAria/);
  fireEvent.change(input, { target: { value: '' } });
  fireEvent.change(input, { target: { value: path } });
  expect(versions()).toEqual(['0.177.3', '0.177.3']);
  await new Promise(resolve => setTimeout(resolve, 700));   // パスの入力が止まってから確かめる長さ（600 ミリ秒）より長く
  view.status = { ...view.status, effective: { path, version: '0.180.0' }, runningExecutable: { path } } as any;
  act(notify);
  expect(versions()).toEqual(['0.180.0', '0.180.0']);
  expect(view.probe).not.toHaveBeenCalled();
  expect(view.select).not.toHaveBeenCalled();
});

const updateButton = () => row('claude').querySelector('[data-act="update"]') as HTMLButtonElement | null;

test('an outdated CLI can be updated from the closed row; arriving from the model list focuses the button without opening the connections', () => {
  const { source, view, conn } = outdatedClaude({ state: 'ready', command: null });
  mount(source, { agent: 'claude', toUpdate: true });
  expect(document.activeElement).toBe(updateButton());
  expect(conn.revealAgentConns).not.toHaveBeenCalled();
  expect(row('claude').querySelector('.agent-command')).toBeNull();
  fireEvent.click(updateButton()!);
  expect(view.update).toHaveBeenCalledWith();
});

test('while updating, the line shows the running mark instead of the button and the other controls stay usable', () => {
  const { source, view, notify } = outdatedClaude({ state: 'running', command: null });
  mount(source);
  const card = row('claude');
  expect(card.querySelector('.agent-row-line [role="status"]')?.textContent).toBe('cliSelection.updating {"agent":"Claude","env":"PLEIAD_CLAUDE_BIN"}');
  expect(card.querySelector('.agent-row-line .run')).toBeTruthy();
  expect(card.textContent).not.toContain('cliSelection.newer');
  expect(updateButton()).toBeNull();
  expect(picker('claude').disabled).toBe(false);
  view.status = { ...view.status, newerVersion: null, update: null, effective: { path: '/bin/claude', version: '2.1.358' } } as any;
  act(notify);
  expect(card.querySelector('[data-part="version"]')?.textContent).toBe('2.1.358');
  expect(card.querySelector('.agent-row-line.flash')).toBeTruthy();
  expect(card.querySelector('.agent-row-line [role="status"]')).toBeNull();
});

test('a failed update keeps the button and offers a command to copy; the reason is only permission or not', async () => {
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  const { source, view, notify } = outdatedClaude({ state: 'failed', command: 'claude update' });
  mount(source);
  const card = row('claude');
  expect(within(card).getByRole('alert').textContent).toContain('cliSelection.updateFailed');
  expect(updateButton()).toBeTruthy();
  fireEvent.click(card.querySelector('[data-act="copy"]')!);
  await waitFor(() => expect(card.querySelector('[data-act="copy"]')?.textContent).toBe('settings.agents.commandCopied'));
  expect(writeText).toHaveBeenCalledWith('claude update');
  view.status = { ...view.status, update: { state: 'denied', command: null } } as any;
  act(notify);
  expect(within(card).getByRole('alert').textContent).toContain('cliSelection.updateDenied');
  expect(card.querySelector('.agent-command')).toBeNull();
});

test('an installation Pleiad cannot update shows only the command, and one without a known way shows neither', () => {
  const { source, view, notify } = outdatedClaude({ state: 'manual', command: 'brew upgrade claude-code' });
  mount(source);
  const card = row('claude');
  expect(updateButton()).toBeNull();
  expect(card.querySelector('.agent-command code')?.textContent).toBe('brew upgrade claude-code');
  expect(within(card).queryByRole('alert')).toBeNull();
  view.status = { ...view.status, update: null } as any;
  act(notify);
  expect(card.querySelector('.agent-command')).toBeNull();
  expect(card.textContent).toContain('cliSelection.newer');
});

test('the version line names the PC only when the screen looks at another PC', () => {
  const near = outdatedClaude({ state: 'ready', command: null });
  mount(near.source);
  expect(row('claude').querySelector('[data-part="host"]')).toBeNull();
  cleanup();
  const far = outdatedClaude({ state: 'ready', command: null }, {}, { hostName: 'Study PC' });
  mount(far.source);
  expect(row('claude').querySelector('[data-part="host"]')?.textContent).toBe('Study PC');
});

test('when the chosen executable is gone, the row still says what runs instead, where, and how the connections are', () => {
  const automatic = { path: '/bin/claude', version: '2.1.123' };
  const { source } = outdatedClaude(null, { mode: 'auto', selected: '/opt/gone/claude', missingSelected: true, newerVersion: null, automatic, effective: automatic },
    { hostName: 'Study PC' });
  mount(source);
  const part = (name: string) => row('claude').querySelector(`[data-part="${name}"]`)?.textContent;
  expect(part('missing')).toContain('cliSelection.missingRow');
  expect(part('state')).toBeTruthy();
  expect(part('host')).toBe('Study PC');
  expect(part('version')).toBe('2.1.123');
  const paths = [...row('claude').querySelectorAll('.agent-exe .agent-path')].map(node => node.textContent);
  expect(paths).toEqual(['/opt/gone/claude', '/bin/claude']);
  // 候補には、今使っているものの印と、自動が指す場所が付く
  const items = openPicker('claude');
  expect(items[0].textContent).toContain('/bin/claude');
  expect(items[1].textContent).toContain('cliSelection.inUse');
  cleanup();
  // 代わりに動くものも無ければ、見つからないことだけを出す
  mount(outdatedClaude(null, { selected: '/opt/gone/claude', missingSelected: true, newerVersion: null, automatic: null, effective: null, candidates: [] }).source);
  expect(line(row('claude'))).toContain('cliSelection.missingRow');
  expect(part('state') ?? part('version')).toBeUndefined();
});

test('after an in-place update that waits for running conversations, the new version is shown as waiting, not in use', () => {
  const path = '/bin/claude';
  const { source } = outdatedClaude(null, {
    newerVersion: null, automatic: { path, version: '2.1.358' }, effective: { path, version: '2.1.358' }, candidates: [{ path, version: '2.1.358', source: 'path' }],
    runningExecutable: { path, version: '2.1.123' }, runningConversations: 1, pending: { path: null, automatic: true },
  });
  mount(source);
  // 今動いているのは古い版。新しい版は、閉じたままの行の知らせにも、候補にも「待っている」と出る
  expect(row('claude').querySelector('[data-part="version"]')?.textContent).toBe('2.1.123');
  expect(row('claude').querySelector('[data-note="pending"]')?.textContent).toContain('2.1.358');
  expect(openPicker('claude')[1].textContent).toContain('cliSelection.pendingBadge');
});
