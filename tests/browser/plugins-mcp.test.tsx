// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { McpSettings } from '../../web/ui/frame/settings/plugins/McpSettings';
import { MASK, buildValue, draftFrom, joinCommand, newDraft, splitCommand } from '../../web/ui/frame/settings/plugins/mcpValue';
import type { PluginsSource } from '../../web/ui/frame/settings/plugins/shared';

// この環境では辞書ファイルを読めず、文は訳のキーのまま出る
const band = vi.hoisted(() => ({ current: null as null | { scope: 'host' | 'folder'; folder?: string } }));
vi.mock('../../web/ui/frame/settings-scope', () => ({ useSettingScope: () => band.current }));

const HOST = { scope: 'host' as const };
const FOLDER = { scope: 'folder' as const, folder: 'D:/work/app' };

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); band.current = null; });

type Handler = (args: any) => unknown;
function makeSource(handlers: Record<string, Handler>, extra: Partial<PluginsSource> = {}) {
  const request = vi.fn(async (command: string, args?: any) => {
    const handler = handlers[command];
    if (!handler) throw new Error(`unexpected command: ${command}`);
    return handler(args ?? {});
  });
  const source: PluginsSource = { request, ...extra };
  const calls = (command: string) => request.mock.calls.filter(c => c[0] === command).map(c => c[1]);
  return { source, request, calls };
}

const cell = (state: 'on' | 'off', mode = 'toggle') => ({ mode, state });
const plyRow = (name: string, extra: Record<string, unknown> = {}) => ({
  key: name, name, kind: 'ply', group: 'ply', transport: 'http', on: true, rowSwitchOn: true, rowChangeableOn: true,
  cells: { claude: cell('on') }, ...extra,
});
const ownRow = (name: string, extra: Record<string, unknown> = {}) => ({
  key: name, name, kind: 'config', group: 'agent', transport: 'http', on: true, rowChangeableOn: true,
  origins: ['claude'], cells: { claude: cell('on'), codex: cell('off') }, ...extra,
});
const matrixOf = (rows: unknown[], extra: Record<string, unknown> = {}) => ({ agents: ['claude', 'codex'], rows, ...extra });
const reg = (name: string, extra: Record<string, unknown> = {}) => ({ name, transport: 'http', url: 'https://x.example/mcp', auth: 'none', ...extra });
const registryOf = (...servers: unknown[]) => ({ servers, revision: 'rev1', storage: { encrypted: true } });

// ---------------------------------------------------------------- エージェント自身の MCP（読み込み元の選択が見えて戻せる）
test('エージェント自身の MCP: 触っていなければ畳んだまま、止めた・広げたものがあれば開いておく', async () => {
  band.current = HOST;
  const quiet = makeSource({ mcpMatrix: () => matrixOf([ownRow('plain')]), listPlyMcp: () => registryOf() });
  const first = render(<McpSettings source={quiet.source} />);
  await waitFor(() => expect(first.container.querySelector('.cx-agent-own')).not.toBeNull());
  expect((first.container.querySelector('.cx-agent-own') as HTMLDetailsElement).open).toBe(false);
  first.unmount();

  // 持っている名前を止めた（rules.off）
  const off = makeSource({
    mcpMatrix: () => matrixOf([ownRow('stopped', { on: false, rowChangeableOn: false, rowRestore: 'was', cells: { claude: cell('off'), codex: cell('off') } })]),
    listPlyMcp: () => registryOf(),
  });
  const second = render(<McpSettings source={off.source} />);
  await waitFor(() => expect(second.container.querySelector('.cx-agent-own')).not.toBeNull());
  expect((second.container.querySelector('.cx-agent-own') as HTMLDetailsElement).open).toBe(true);
  second.unmount();

  // 持たないエージェントへ広げた（rules.spread）
  const spread = makeSource({
    mcpMatrix: () => matrixOf([ownRow('wide', { cells: { claude: cell('on'), codex: cell('on') } })]),
    listPlyMcp: () => registryOf(),
  });
  const third = render(<McpSettings source={spread.source} />);
  await waitFor(() => expect(third.container.querySelector('.cx-agent-own')).not.toBeNull());
  expect((third.container.querySelector('.cx-agent-own') as HTMLDetailsElement).open).toBe(true);
});

test('止めた行は行のスイッチで元に戻せ、広げたエージェントはチップで外せる（確認なし）', async () => {
  band.current = HOST;
  const stopped = ownRow('stopped', { on: false, rowChangeableOn: false, rowRestore: 'was', cells: { claude: cell('off'), codex: cell('off') } });
  const wide = ownRow('wide', { cells: { claude: cell('on'), codex: cell('on') } });
  const { source, calls } = makeSource({
    mcpMatrix: () => matrixOf([stopped, wide]), listPlyMcp: () => registryOf(), setMcpRow: () => ({}), setMcpAgent: () => ({}),
  });
  const { container } = render(<McpSettings source={source} />);
  await waitFor(() => expect(container.querySelector('[data-key="stopped"]')).not.toBeNull());
  fireEvent.click(container.querySelector('[data-key="stopped"] .cx-sw') as HTMLElement);
  await waitFor(() => expect(calls('setMcpRow')).toEqual([{ name: 'stopped', on: true, place: null }]));
  fireEvent.click(container.querySelector('[data-key="wide"] [data-agent="codex"]') as HTMLElement);
  await waitFor(() => expect(calls('setMcpAgent')).toEqual([{ name: 'wide', agent: 'codex', on: false, place: null }]));
  expect(container.querySelector('.cx-ask')).toBeNull();
});

test('他のエージェントの設定の MCP を持たないエージェントへ広げるときは、名前ごとに 1 回だけ確かめる', async () => {
  band.current = HOST;
  const { source, calls } = makeSource({
    mcpMatrix: () => matrixOf([ownRow('github')]), listPlyMcp: () => registryOf(), setMcpAgent: () => ({}),
  });
  const { container } = render(<McpSettings source={source} />);
  await waitFor(() => expect(container.querySelector('[data-key="github"]')).not.toBeNull());
  const codex = () => container.querySelector('[data-key="github"] [data-agent="codex"]') as HTMLElement;
  fireEvent.click(codex());
  const ask = await waitFor(() => { const a = container.querySelector('.cx-ask'); expect(a).not.toBeNull(); return a as HTMLElement; });
  expect(calls('setMcpAgent')).toHaveLength(0);
  // × で閉じても書かない
  fireEvent.click(ask.querySelector('.tbtn') as HTMLElement);
  expect(container.querySelector('.cx-ask')).toBeNull();
  expect(calls('setMcpAgent')).toHaveLength(0);
  fireEvent.click(codex());
  fireEvent.click((await waitFor(() => { const a = container.querySelector('.cx-ask .btn-primary'); expect(a).not.toBeNull(); return a as HTMLElement; })));
  await waitFor(() => expect(calls('setMcpAgent')).toEqual([{ name: 'github', agent: 'codex', on: true, place: null }]));
  expect(container.querySelector('.cx-ask')).toBeNull();
});

test('列が 1 つの表（クラウドの Pleiad Agent）: 1 列の幅にし、出どころが列に無い名前を行のスイッチでつなぐときは 1 回確かめる', async () => {
  band.current = HOST;
  const other = ownRow('shared', { on: false, rowSwitchOn: false, rowChangeableOn: false, rowRestore: 'default', origins: ['claude'], cells: { 'pleiad-agent': cell('off') } });
  const { source, calls } = makeSource({
    mcpMatrix: () => ({ agents: ['pleiad-agent'], rows: [other] }), listPlyMcp: () => registryOf(), setMcpRow: () => ({}), setMcpAgent: () => ({}),
  });
  const { container } = render(<McpSettings source={source} />);
  await waitFor(() => expect(container.querySelector('[data-key="shared"]')).not.toBeNull());
  expect(container.querySelector('[data-key="shared"] .cx-ags.one.solo')).not.toBeNull();
  fireEvent.click(container.querySelector('[data-key="shared"] .cx-sw') as HTMLElement);
  const ok = await waitFor(() => { const a = container.querySelector('.cx-ask .btn-primary'); expect(a).not.toBeNull(); return a as HTMLElement; });
  expect(calls('setMcpRow')).toHaveLength(0);
  expect(calls('setMcpAgent')).toHaveLength(0);
  fireEvent.click(ok);
  await waitFor(() => expect(calls('setMcpAgent')).toEqual([{ name: 'shared', agent: 'pleiad-agent', on: true, place: null }]));
});

test('行の保存に失敗したら理由を出す（読み直しはしない）', async () => {
  band.current = HOST;
  const { source, calls } = makeSource({
    mcpMatrix: () => matrixOf([plyRow('one')]), listPlyMcp: () => registryOf(reg('one')), setMcpRow: () => { throw new Error('busy'); },
  });
  const { container } = render(<McpSettings source={source} />);
  await screen.findByText('one');
  fireEvent.click(container.querySelector('[data-key="one"] .cx-sw') as HTMLElement);
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('context.saveFailed');
  expect(calls('mcpMatrix')).toHaveLength(1);
});

// ---------------------------------------------------------------- 追加・編集・名前の変更・削除
function addable() {
  const saved: any[] = [];
  const made = makeSource({
    mcpMatrix: () => matrixOf(saved.map(s => plyRow(s.name))),
    listPlyMcp: () => registryOf(...saved.map(s => reg(s.name, { auth: 'oauth' }))),
    savePlyMcp: args => { saved.push(args); return {}; },
    mcpReconnect: () => ({ status: 'connected', tools: 3 }),
    mcpAuthStart: () => ({ url: 'https://auth.example/start' }),
  });
  return { ...made, saved };
}

const field = (container: HTMLElement, placeholder: string) => container.querySelector(`input[placeholder="${placeholder}"]`) as HTMLInputElement;

test('追加（URL）: 名前と URL を入れて保存し、ログインを始める（OAuth が初めの選び方）', async () => {
  band.current = HOST;
  const { source, calls, saved } = addable();
  const { container } = render(<McpSettings source={source} />);
  await waitFor(() => expect(container.querySelector('.cx-add')).not.toBeNull());
  fireEvent.click(container.querySelector('.cx-add') as HTMLElement);
  const form = container.querySelector('form.mcp-form') as HTMLFormElement;
  expect(form.getAttribute('aria-label')).toBe('mcp.add');
  expect(form.querySelector('.cx-chip[aria-pressed="true"]')?.textContent).toBe('mcp.auth.oauth');
  fireEvent.change(field(container, 'github'), { target: { value: 'github' } });
  fireEvent.change(field(container, 'https://api.example.com/mcp'), { target: { value: 'https://api.example.com/mcp' } });
  fireEvent.submit(form);
  await waitFor(() => expect(calls('mcpAuthStart')).toEqual([{ name: 'github' }]));
  expect(saved[0]).toEqual({ name: 'github', mode: 'add', revision: 'rev1', value: { transport: 'http', url: 'https://api.example.com/mcp', auth: 'oauth', oauth: {} } });
  expect(calls('mcpReconnect')).toHaveLength(0);
  await waitFor(() => expect(container.querySelector('form.mcp-form')).toBeNull());
  expect(container.querySelector('a.cx-link')?.getAttribute('href')).toBe('https://auth.example/start');
});

test('追加（コマンド）: 保存したあと、つながるかを確かめる。トークンの種類ならトークンが無いと保存しない', async () => {
  band.current = HOST;
  const { source, calls, saved } = addable();
  const { container } = render(<McpSettings source={source} />);
  await waitFor(() => expect(container.querySelector('.cx-add')).not.toBeNull());
  fireEvent.click(container.querySelector('.cx-add') as HTMLElement);
  // URL でトークンを選んで空のまま保存 → 理由を出して保存しない
  fireEvent.change(field(container, 'github'), { target: { value: 'tok' } });
  fireEvent.change(field(container, 'https://api.example.com/mcp'), { target: { value: 'https://t.example/mcp' } });
  fireEvent.click(screen.getByText('mcp.auth.token', { selector: '.cx-chip' }));
  fireEvent.submit(container.querySelector('form.mcp-form') as HTMLFormElement);
  expect((await screen.findByRole('alert')).textContent).toBe('mcp.error.token');
  expect(saved).toHaveLength(0);
  // コマンドへ切り替えて保存
  fireEvent.click(container.querySelectorAll('.cx-seg button')[1]);
  fireEvent.change(field(container, 'github'), { target: { value: 'local' } });
  fireEvent.change(field(container, 'npx -y @modelcontextprotocol/server-github'), { target: { value: 'npx -y "@scope/some server"' } });
  fireEvent.submit(container.querySelector('form.mcp-form') as HTMLFormElement);
  await waitFor(() => expect(calls('mcpReconnect')).toEqual([{ name: 'local' }]));
  expect(saved[0].value).toEqual({ transport: 'stdio', command: 'npx', args: ['-y', '@scope/some server'], auth: 'none' });
  expect(calls('mcpAuthStart')).toHaveLength(0);
});

test('追加で URL もコマンドも空なら、理由を出して何も保存しない。保存の失敗も理由を出してフォームを残す', async () => {
  band.current = HOST;
  const { source, calls } = makeSource({
    mcpMatrix: () => matrixOf([]), listPlyMcp: () => registryOf(),
    savePlyMcp: () => { throw new Error('exists'); },
  });
  const { container } = render(<McpSettings source={source} />);
  await waitFor(() => expect(container.querySelector('.cx-add')).not.toBeNull());
  fireEvent.click(container.querySelector('.cx-add') as HTMLElement);
  fireEvent.submit(container.querySelector('form.mcp-form') as HTMLFormElement);
  expect((await screen.findByRole('alert')).textContent).toBe('mcp.error.url');
  expect(calls('savePlyMcp')).toHaveLength(0);
  fireEvent.change(field(container, 'github'), { target: { value: 'dup' } });
  fireEvent.change(field(container, 'https://api.example.com/mcp'), { target: { value: 'https://t.example/mcp' } });
  fireEvent.click(screen.getByText('mcp.auth.none', { selector: '.cx-chip' }));
  fireEvent.submit(container.querySelector('form.mcp-form') as HTMLFormElement);
  await waitFor(() => expect(container.querySelector('.mcp-error')?.textContent).toBe('exists'));
  expect(container.querySelector('form.mcp-form')).not.toBeNull();
});

test('登録した MCP の中身: 伏せる値は伏せ字のまま出し、本物の値は画面に出さない', async () => {
  band.current = HOST;
  const server = reg('local', { transport: 'stdio', url: undefined, envKeys: ['API_TOKEN'], headerNames: [] });
  const { source } = makeSource({ mcpMatrix: () => matrixOf([plyRow('local', { transport: 'stdio' })]), listPlyMcp: () => registryOf(server) });
  const { container } = render(<McpSettings source={source} />);
  await screen.findByText('local');
  fireEvent.click(container.querySelector('.cx-tog.nm') as HTMLElement);
  const peek = await waitFor(() => { const p = container.querySelector('.cx-peek'); expect(p).not.toBeNull(); return p as HTMLElement; });
  expect(peek.textContent).toContain(`API_TOKEN=${MASK}`);
});

test('編集: 伏せた値は空の入力欄（そのまま残す）で出し、保存では伏せ字のまま送る', async () => {
  band.current = HOST;
  const stored = { transport: 'stdio', command: 'npx', args: ['-y', 'srv'], auth: 'none', env: { API_TOKEN: MASK, EMPTY: null } };
  const made = makeSource({
    mcpMatrix: () => matrixOf([plyRow('local', { transport: 'stdio' })]),
    listPlyMcp: () => registryOf(reg('local', { transport: 'stdio', envKeys: ['API_TOKEN'] })),
    readPlyMcp: () => ({ name: 'local', value: stored }),
    savePlyMcp: () => ({}),
  });
  const { container } = render(<McpSettings source={made.source} />);
  await screen.findByText('local');
  fireEvent.click(container.querySelector('.cx-tog.nm') as HTMLElement);
  fireEvent.click(await screen.findByText('mcp.edit'));
  const form = await waitFor(() => { const f = container.querySelector('form.mcp-form'); expect(f).not.toBeNull(); return f as HTMLFormElement; });
  expect(made.calls('readPlyMcp')).toEqual([{ name: 'local' }]);
  expect(form.querySelector('input[readonly]')).not.toBeNull();
  const secret = form.querySelectorAll('input[type="password"]');
  expect(secret).toHaveLength(2);
  expect((secret[0] as HTMLInputElement).value).toBe('');
  expect(secret[0].getAttribute('placeholder')).toBe('mcp.sheet.keep');
  expect(secret[1].getAttribute('placeholder')).toBe('mcp.sheet.missing');
  fireEvent.submit(form);
  await waitFor(() => expect(made.calls('savePlyMcp')).toHaveLength(1));
  expect(made.calls('savePlyMcp')[0]).toEqual({
    name: 'local', mode: 'edit', revision: 'rev1',
    value: { transport: 'stdio', command: 'npx', args: ['-y', 'srv'], auth: 'none', env: { API_TOKEN: MASK, EMPTY: null } },
  });
  // 入れ直した値は、そのまま送る
  expect(JSON.stringify(made.calls('savePlyMcp'))).not.toContain('secret-value');
});

test('mcpValue: 伏せ字の引き継ぎ・コマンドの分け方・入力の不足', () => {
  expect(splitCommand('npx -y "a b" \'c d\'')).toEqual({ command: 'npx', args: ['-y', 'a b', 'c d'] });
  expect(joinCommand('npx', ['-y', 'a b'])).toBe('npx -y "a b"');
  const bearer = draftFrom('x', { transport: 'http', url: 'https://x/mcp', auth: 'bearer', bearerToken: MASK });
  expect(buildValue(bearer, k => k)).toEqual({ transport: 'http', url: 'https://x/mcp', auth: 'bearer', bearerToken: MASK });
  expect(buildValue({ ...bearer, token: 'new' }, k => k).bearerToken).toBe('new');
  expect(() => buildValue(newDraft(), k => k)).toThrow('mcp.error.url');
  expect(() => buildValue({ ...newDraft(), kind: 'cmd' }, k => k)).toThrow('mcp.error.command');
  const sse = buildValue({ ...newDraft(), url: 'https://x/sse', auth: 'none' }, k => k);
  expect(sse.transport).toBe('sse');
});

test('名前の変更: 新しい名前で renamePlyMcp。同じ名前や空なら何も送らない', async () => {
  band.current = HOST;
  const made = makeSource({
    mcpMatrix: () => matrixOf([plyRow('one')]), listPlyMcp: () => registryOf(reg('one')), renamePlyMcp: () => ({}),
  });
  const { container } = render(<McpSettings source={made.source} />);
  await screen.findByText('one');
  fireEvent.click(container.querySelector('.cx-tog.nm') as HTMLElement);
  fireEvent.click(await screen.findByText('mcp.rename'));
  const input = container.querySelector('.cx-inline input') as HTMLInputElement;
  expect(input.value).toBe('one');
  fireEvent.click(screen.getByText('mcp.change'));
  expect(made.calls('renamePlyMcp')).toHaveLength(0);
  fireEvent.click(screen.getByText('mcp.rename'));
  fireEvent.change(container.querySelector('.cx-inline input') as HTMLInputElement, { target: { value: ' two ' } });
  fireEvent.click(screen.getByText('mcp.change'));
  await waitFor(() => expect(made.calls('renamePlyMcp')).toEqual([{ name: 'one', to: 'two' }]));
});

test('削除: 1 回目は確かめる文に変わるだけで、2 回目で deletePlyMcp', async () => {
  band.current = HOST;
  const made = makeSource({
    mcpMatrix: () => matrixOf([plyRow('one')]), listPlyMcp: () => registryOf(reg('one')), deletePlyMcp: () => ({}),
  });
  const { container } = render(<McpSettings source={made.source} />);
  await screen.findByText('one');
  fireEvent.click(container.querySelector('.cx-tog.nm') as HTMLElement);
  fireEvent.click(await screen.findByText('mcp.delete'));
  expect(made.calls('deletePlyMcp')).toHaveLength(0);
  fireEvent.click(screen.getByText('mcp.deleteConfirm'));
  await waitFor(() => expect(made.calls('deletePlyMcp')).toEqual([{ name: 'one' }]));
});

test('ログイン・ログアウト・つながるかの確認は、それぞれの命令を呼んで結果を行に出す', async () => {
  band.current = HOST;
  const server = reg('svc', { auth: 'oauth', authStatus: { state: 'signed-in' } });
  const made = makeSource({
    mcpMatrix: () => matrixOf([plyRow('svc')]), listPlyMcp: () => registryOf(server),
    mcpAuthStart: () => ({ url: 'javascript:alert(1)' }), mcpAuthLogout: () => ({ revoked: true }),
    mcpReconnect: () => ({ status: 'needs-auth', reason: 'expired' }),
  });
  const { container } = render(<McpSettings source={made.source} />);
  await screen.findByText('svc');
  fireEvent.click(container.querySelector('.cx-tog.nm') as HTMLElement);
  fireEvent.click(await screen.findByText('mcp.check'));
  await waitFor(() => expect(made.calls('mcpReconnect')).toEqual([{ name: 'svc' }]));
  await waitFor(() => expect(container.querySelector('[data-key="svc"] .p')?.textContent).toContain('mcp.checkResult.needsLoginWith'));
  fireEvent.click(screen.getByText('mcp.loginAgain'));
  await waitFor(() => expect(made.calls('mcpAuthStart')).toEqual([{ name: 'svc' }]));
  // http(s) 以外の戻り先はリンクにしない
  expect(container.querySelector('a.cx-link')).toBeNull();
  fireEvent.click(screen.getByText('mcp.logout'));
  await waitFor(() => expect(made.calls('mcpAuthLogout')).toEqual([{ name: 'svc' }]));
  await waitFor(() => expect(container.querySelector('[data-key="svc"] .p')?.textContent).toContain('mcp.loggedOutRevoked'));
});

test('ログインが要る行は、開かなくても行のボタンから始められる。フォルダーの範囲では、開いた中のボタンを使う', async () => {
  const handlers = {
    mcpMatrix: () => matrixOf([plyRow('svc')]), contextSettings: () => ({ places: [] }), mcpAuthStart: () => ({ url: 'https://auth.example/start' }),
    listPlyMcp: () => registryOf({ name: 'svc', transport: 'http', url: 'https://x', auth: 'oauth', authStatus: { state: 'expired' } }),
  };
  band.current = HOST;
  const made = makeSource(handlers);
  const host = render(<McpSettings source={made.source} />);
  await screen.findByText('svc');
  expect(host.container.querySelector('[data-key="svc"] .p')?.className).toContain('cx-strong');
  fireEvent.click(host.container.querySelector('[data-key="svc"]')!.querySelector('.plg-login') as HTMLElement);
  await waitFor(() => expect(made.calls('mcpAuthStart')).toEqual([{ name: 'svc' }]));
  // 同じボタンを、開いた中に重ねない
  fireEvent.click(host.container.querySelector('.cx-tog.nm') as HTMLElement);
  expect(screen.getAllByText('mcp.loginAgain')).toHaveLength(1);
  host.unmount();

  band.current = FOLDER;
  const folder = render(<McpSettings source={makeSource(handlers).source} />);
  await screen.findByText('svc');
  expect(folder.container.querySelector('.plg-login')).toBeNull();
  fireEvent.click(folder.container.querySelector('.cx-tog.nm') as HTMLElement);
  expect(await screen.findByText('mcp.login')).toBeDefined();
});

test('ログインの詳細設定: 入れてあれば開いておき、保存は setPlyMcpSettings。フォルダーの範囲には出さない', async () => {
  band.current = HOST;
  const made = makeSource({
    mcpMatrix: () => matrixOf([]), listPlyMcp: () => ({ ...registryOf(), settings: { clientMetadataUrl: 'https://a.example/client.json' } }),
    contextSettings: () => ({ places: [] }), setPlyMcpSettings: () => ({}),
  });
  const view = render(<McpSettings source={made.source} />);
  const field = await waitFor(() => { const i = view.container.querySelector('.plg-inline input'); expect(i).not.toBeNull(); return i as HTMLInputElement; });
  expect(field.closest('details')!.open).toBe(true);
  expect(field.value).toBe('https://a.example/client.json');
  fireEvent.change(field, { target: { value: '  ' } });
  fireEvent.submit(field.closest('form') as HTMLFormElement);
  await waitFor(() => expect(made.calls('setPlyMcpSettings')).toEqual([{ clientMetadataUrl: null }]));
  expect((await screen.findByRole('status')).textContent).toContain('context.saved');
  view.unmount();

  band.current = FOLDER;
  const folder = render(<McpSettings source={made.source} />);
  await screen.findByText('settings.plugins.mcpPcWide');
  expect(folder.container.querySelector('.plg-inline')).toBeNull();
});

test('再接続: 外のウィンドウ（リモート）ではログインを始めず、ホストで行う案内を出す', async () => {
  band.current = HOST;
  vi.stubGlobal('window', Object.assign(globalThis.window, { plyRemote: {} }));
  try {
    const server = reg('svc', { auth: 'oauth', authStatus: { state: 'signed-out' } });
    const made = makeSource({ mcpMatrix: () => matrixOf([plyRow('svc')]), listPlyMcp: () => registryOf(server) });
    const { container } = render(<McpSettings source={made.source} />);
    await screen.findByText('svc');
    fireEvent.click(container.querySelector('.cx-tog.nm') as HTMLElement);
    await waitFor(() => expect(container.querySelector('.cx-peek')).not.toBeNull());
    expect(screen.queryByText('mcp.login')).toBeNull();
    expect(container.querySelector('.remote-login-note')).not.toBeNull();
    expect(made.calls('mcpAuthStart')).toHaveLength(0);
  } finally { delete (globalThis.window as any).plyRemote; }
});

// ---------------------------------------------------------------- claude.ai のコネクター（アカウントごと）
const account = (extra: Record<string, unknown> = {}) => ({ id: 'a1', name: 'main', usageLogin: 'me@example.com', status: 'ok', enabled: false, connectors: ['Slack', 'Notion'], needsAuth: ['Notion'], ...extra });

test('コネクターのアカウント: 切り替えは確認なしで accounts.setConnectors を呼び、押した直後の見た目を先に変える', async () => {
  band.current = HOST;
  let enabled = false;
  const made = makeSource({
    mcpMatrix: () => matrixOf([], { connectorAccounts: [account({ enabled })] }), listPlyMcp: () => registryOf(),
    invoke: args => { enabled = args.args.enabled; return {}; },
  });
  const { container } = render(<McpSettings source={made.source} />);
  await waitFor(() => expect(container.querySelector('[data-acct="a1"]')).not.toBeNull());
  const sw = () => container.querySelector('[data-acct="a1"] .cx-acct-toggle') as HTMLElement;
  expect(sw().getAttribute('role')).toBe('switch');
  expect(sw().getAttribute('aria-checked')).toBe('false');
  fireEvent.click(sw());
  expect(sw().getAttribute('aria-checked')).toBe('true');
  await waitFor(() => expect(made.calls('invoke')).toEqual([{ op: 'accounts.setConnectors', args: { id: 'a1', enabled: true } }]));
  await waitFor(() => expect(sw().getAttribute('aria-busy')).toBeNull());
  expect(sw().getAttribute('aria-checked')).toBe('true');
  expect(container.querySelector('.cx-ask')).toBeNull();
});

test('コネクターのアカウント: 失敗したら理由を出し、読み直して元の見た目に戻す', async () => {
  band.current = HOST;
  const made = makeSource({
    mcpMatrix: () => matrixOf([], { connectorAccounts: [account()] }), listPlyMcp: () => registryOf(),
    invoke: () => { throw new Error('denied'); },
  });
  const { container } = render(<McpSettings source={made.source} />);
  await waitFor(() => expect(container.querySelector('[data-acct="a1"]')).not.toBeNull());
  const sw = () => container.querySelector('[data-acct="a1"] .cx-acct-toggle') as HTMLElement;
  fireEvent.click(sw());
  expect((await screen.findByRole('alert')).textContent).toContain('context.saveFailed');
  await waitFor(() => expect(sw().getAttribute('aria-checked')).toBe('false'));
});

test('コネクターのアカウント: ログインが無い・条件に合わないものはオンにする向きを鍵で止める。オンのまま止まっているときはオフにできる', async () => {
  band.current = HOST;
  const openAccount = vi.fn();
  const made = makeSource({
    mcpMatrix: () => matrixOf([], {
      connectorAccounts: [
        account({ id: 'n1', name: 'nologin', usageLogin: null }),
        account({ id: 'b1', name: 'blocked', status: 'blocked', blockKind: 'login', enabled: false }),
        account({ id: 's1', name: 'stopped', status: 'blocked', blockKind: 'login', enabled: true }),
      ],
    }),
    listPlyMcp: () => registryOf(), invoke: () => ({}),
  }, { openAccount });
  const { container } = render(<McpSettings source={made.source} />);
  await waitFor(() => expect(container.querySelector('[data-acct="n1"]')).not.toBeNull());
  for (const id of ['n1', 'b1']) {
    const sw = container.querySelector(`[data-acct="${id}"] .cx-acct-toggle`) as HTMLElement;
    expect(sw.getAttribute('aria-disabled')).toBe('true');
    expect(sw.getAttribute('data-tip')).toBeTruthy();
    fireEvent.click(sw);
  }
  expect(made.calls('invoke')).toHaveLength(0);
  // ログインの案内はアカウントの画面へ
  fireEvent.click(container.querySelector('[data-acct="n1"] .cx-act') as HTMLElement);
  expect(openAccount).toHaveBeenCalledWith({ usageLogin: 'n1' });
  // オンのまま止まっている行は、オフにする向きは押せる
  const stopped = container.querySelector('[data-acct="s1"] .cx-acct-toggle') as HTMLElement;
  expect(stopped.getAttribute('aria-disabled')).toBeNull();
  fireEvent.click(stopped);
  await waitFor(() => expect(made.calls('invoke')).toEqual([{ op: 'accounts.setConnectors', args: { id: 's1', enabled: false } }]));
});

test('コネクターのアカウント: オンの行には「読み直す」が出て accounts.refreshConnectors を呼び、中身は畳める', async () => {
  band.current = HOST;
  const made = makeSource({
    mcpMatrix: () => matrixOf([], { connectorAccounts: [account({ enabled: true })] }), listPlyMcp: () => registryOf(), invoke: () => ({}),
  });
  const { container } = render(<McpSettings source={made.source} />);
  await waitFor(() => expect(container.querySelector('[data-acct="a1"]')).not.toBeNull());
  fireEvent.click(container.querySelector('[data-acct="a1"] .cx-act') as HTMLElement);
  await waitFor(() => expect(made.calls('invoke')).toEqual([{ op: 'accounts.refreshConnectors', args: { id: 'a1' } }]));
  const open = container.querySelector('[data-acct="a1"] .cx-tog') as HTMLElement;
  expect(open.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(open);
  await waitFor(() => expect(container.querySelectorAll('.cx-acct-peek .cx-peek-item')).toHaveLength(2));
  expect(container.querySelector('.cx-acct-peek .cx-peek-item.off')?.textContent).toContain('Notion');
});

test('フォルダーの範囲: 登録・編集・名前の変更・削除は出さず、アカウントの切り替えにはフォルダーを渡す', async () => {
  band.current = { scope: 'folder', folder: 'D:/demo/app' };
  const made = makeSource({
    mcpMatrix: () => matrixOf([plyRow('one')], { connectorAccounts: [account({ enabled: false })] }),
    listPlyMcp: () => registryOf(reg('one')), contextSettings: () => ({ places: [] }), invoke: () => ({}),
  });
  const { container } = render(<McpSettings source={made.source} />);
  await screen.findByText('one');
  expect(container.querySelector('.cx-add')).toBeNull();
  fireEvent.click(container.querySelector('.cx-tog.nm') as HTMLElement);
  await waitFor(() => expect(container.querySelector('.cx-peek')).not.toBeNull());
  expect(screen.queryByText('mcp.edit')).toBeNull();
  expect(screen.queryByText('mcp.rename')).toBeNull();
  expect(screen.queryByText('mcp.delete')).toBeNull();
  expect(screen.getByText('mcp.check')).toBeDefined();
  fireEvent.click(container.querySelector('[data-acct="a1"] .cx-acct-toggle') as HTMLElement);
  await waitFor(() => expect(made.calls('invoke')).toEqual([{ op: 'accounts.setConnectors', args: { id: 'a1', enabled: true, cwd: 'D:/demo/app' } }]));
});
