// @vitest-environment jsdom
// 設定 › エージェント（チャットの既定値・自動圧縮）。帯で選んだ範囲の層だけを読み書きし、上の層の値を漏らさず、
// ↺ はその層のその項目だけを外す（墓標を残さない）。層の動きは core/settings-scope.mjs の規則を、小さな写しで再現する
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ScopedSection, useScopeFolders, type SettingsScopeSource } from '../../web/ui/frame/settings-scope';
import { ChatDefaultsSettings, type ChatDefaultsSource } from '../../web/ui/frame/settings/ChatDefaultsSettings';
import { AutoCompactionSettings } from '../../web/ui/frame/settings/AutoCompactionSettings';
import { ShellToolSettings } from '../../web/ui/frame/settings/ShellToolSettings';
import { createAutoCompactionSettings } from '../../web/ui/data/auto-compaction-settings.mjs';
import { createSettingsTargets } from '../../web/ui/data/settings-target.mjs';
import { desktopSettingsEntries } from '../../web/ui/frame/desktopSettings';
import { t as translate } from '../../web/i18n.mjs';

// 画面部品から直接引く ↺ の辞書も、試験では日本語に固定する。
vi.mock('../../web/i18n.mjs', async importOriginal => {
  const original = await importOriginal<typeof import('../../web/i18n.mjs')>();
  const { default: ja } = await import('../../web/locales/ja/ui.json');
  const i18n = (await import('i18next')).createInstance();
  await i18n.init({ lng: 'ja', resources: { ja: { translation: ja } } });
  return { ...original, t: i18n.t.bind(i18n) };
});

afterEach(cleanup);

type Layers = { account: Record<string, any>; host: Record<string, any>; folder: Record<string, Record<string, any>> };
const COMPACTION_DEFAULT = { enabled: true, claude: { enabled: true }, codex: { enabled: true } };

/** settings.get・settings.set・settings.reset の写し（範囲の層に、変えた項目だけを置く）。呼びの記録は calls に残る */
function fakeSettings(seed: Partial<Layers> = {}) {
  const layers: Layers = { account: {}, host: {}, folder: {}, ...seed };
  const calls: { op: string; args: Record<string, any> }[] = [];
  const order = (scope: string, folder?: string) => scope === 'folder'
    ? [['folder', layers.folder[folder ?? ''] ?? {}], ['host', layers.host], ['account', layers.account]] as const
    : scope === 'host' ? [['host', layers.host], ['account', layers.account]] as const : [['account', layers.account]] as const;
  const layerOf = (scope: string, folder?: string) => scope === 'folder' ? (layers.folder[folder ?? ''] ??= {}) : layers[scope as 'host' | 'account'];
  const defaults: Record<string, unknown> = { backend: 'claude', model: '', effort: '', mode: 'default', account: '' };
  const invoke = vi.fn(async (op: string, args: Record<string, any>) => {
    calls.push({ op, args });
    const { key, scope, folder } = args;
    if (key === 'compaction.auto') {
      const layersUp = order(scope, folder);
      const value: any = structuredClone(COMPACTION_DEFAULT);
      const items: Record<string, string> = { enabled: 'default', claude: 'default', codex: 'default' };
      if (op === 'settings.set') {
        const target = layerOf(scope, folder);
        target['compaction.auto'] = { ...(target['compaction.auto'] ?? {}) };
        for (const [field, v] of Object.entries(args.value as Record<string, any>)) target['compaction.auto'][field] = v;
        return {};
      }
      if (op === 'settings.reset') {
        const target = layerOf(scope, folder);
        if (args.item) { delete target['compaction.auto']?.[args.item]; if (!Object.keys(target['compaction.auto'] ?? {}).length) delete target['compaction.auto']; }
        else delete target['compaction.auto'];
        return {};
      }
      for (const [name, layer] of [...layersUp].reverse()) {
        for (const [field, v] of Object.entries(layer['compaction.auto'] ?? {}) as [string, any][]) {
          if (field === 'enabled') value.enabled = v; else value[field] = { ...value[field], ...v };
          items[field] = name;
        }
      }
      return { value, items, source: 'default', default: COMPACTION_DEFAULT };
    }
    if (key === 'contextRebuild') {
      if (op === 'settings.set') { layers.host.contextRebuild = args.value; return {}; }
      return { value: layers.host.contextRebuild === true, source: 'contextRebuild' in layers.host ? 'host' : 'default', default: false };
    }
    if (op === 'settings.set') { layerOf(scope, folder)[key] = args.value; return {}; }
    if (op === 'settings.reset') { delete layerOf(scope, folder)[key]; return {}; }
    const found = order(scope, folder).find(([, layer]) => key in layer);
    return { value: found ? found[1][key] : defaults[key], source: found ? found[0] : 'default', default: defaults[key] };
  });
  return { layers, calls, invoke };
}

function Page({ source, children, scopes }: { source: SettingsScopeSource; children: React.ReactNode; scopes: readonly ('account' | 'host' | 'folder')[] }) {
  const folders = useScopeFolders(source);
  return <ScopedSection scopes={scopes} source={source} folders={folders} title={<h3>title</h3>} icon={null} heading={<h3>head</h3>}>
    {children}
  </ScopedSection>;
}

const bandButtons = () => [...document.querySelectorAll<HTMLButtonElement>('.scope-header-bar-seg button')];
const pressedScope = () => ['account', 'host', 'folder'][bandButtons().findIndex(button => button.getAttribute('aria-pressed') === 'true')];
const rowOf = (element: HTMLElement) => element.closest<HTMLElement>('.setting-row')!;
const resetOf = (row: HTMLElement) => row.querySelector<HTMLButtonElement>('.setting-row-reset');
const t = (key: string, values?: Record<string, string>) => values?.agent ? `${key}:${values.agent}` : key;

/** 接続先は、CLI のログイン・登録したアカウント・互換の接続先。endpoint は、この PC の既定にした互換の接続先 */
const chatSource = (invoke?: (op: string, args: Record<string, any>) => Promise<any>) => {
  const state = { endpoint: '' };
  const setDefault = vi.fn(async (agent: string, target: { account?: string; id?: string }) => {
    state.endpoint = target.id ?? '';
    if (target.account !== undefined) await invoke?.('settings.set', { key: 'account', scope: 'host', backend: agent, value: target.account || null });
  });
  return {
    setDefault, state,
    source: {
      agents: () => [{ id: 'claude', label: 'Claude Code' }, { id: 'codex', label: 'Codex' }],
      loadVocab: async () => ({ models: { '': { label: 'default', resolvesTo: 'm1' }, opus: { label: 'Opus' } }, modes: { default: { label: 'Default' } } }),
      loadEfforts: async () => ({ '': { label: 'auto' }, low: { label: 'Low' }, high: { label: 'High' } }),
      openConns: vi.fn(),
      connections: {
        load: async () => {},
        choices: () => [{ kind: 'cli', id: '', label: 'CLI login' }, { kind: 'account', id: 'work', label: 'Work' }, { kind: 'endpoint', id: 'local', label: 'Local LLM' }],
        defaultOf: () => state.endpoint ? { kind: 'endpoint', id: state.endpoint } : { kind: 'cli', id: '' },
        setDefault,
      },
    } as ChatDefaultsSource,
  };
};

const effortButton = () => screen.getByRole('button', { name: /settings\.chatDefaults\.effort:/ });
async function pick(button: HTMLElement, label: string) {
  fireEvent.click(button);
  await act(async () => { fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitemradio', { name: new RegExp(`^${label}`) })); });
}

const writes = (calls: { op: string; args: any }[]) => calls.filter(call => call.op !== 'settings.get');

test('chat defaults: the host band shows the account value without ↺, writes only the host layer, and ↺ drops only that item', async () => {
  const fake = fakeSettings({ account: { model: 'opus', effort: 'high' } });
  const { source } = chatSource();
  render(<Page scopes={['account', 'host', 'folder']} source={{ invoke: fake.invoke }}><ChatDefaultsSettings source={source} t={t} /></Page>);
  await screen.findByRole('button', { name: /settings\.chatDefaults\.model: Opus/ });
  expect(pressedScope()).toBe('host');
  const modelRow = rowOf(screen.getByRole('button', { name: /settings\.chatDefaults\.model:/ }));
  expect(resetOf(modelRow)).toBeNull();

  // この PC でモデルだけ変える
  await pick(screen.getByRole('button', { name: /settings\.chatDefaults\.model:/ }), 'settings.chatDefaults.useDefault');
  await waitFor(() => expect(fake.layers.host.model).toBe(''));
  expect(writes(fake.calls).every(call => call.args.scope === pressedScope())).toBe(true);
  expect(fake.layers.account).toEqual({ model: 'opus', effort: 'high' });
  await waitFor(() => expect(resetOf(modelRow)?.title).toContain('Opus'));
  // 変えた項目だけが local になり ↺ が付く。ほかの項目（推論の深さ）は上の層のまま
  await waitFor(() => expect(resetOf(rowOf(screen.getByRole('button', { name: /settings\.chatDefaults\.model:/ })))).not.toBeNull());
  expect(resetOf(rowOf(effortButton()))).toBeNull();

  fireEvent.click(resetOf(rowOf(screen.getByRole('button', { name: /settings\.chatDefaults\.model:/ })))!);
  await waitFor(() => expect(fake.layers.host).toEqual({}));
  expect(fake.layers.account).toEqual({ model: 'opus', effort: 'high' });
  await screen.findByRole('button', { name: /settings\.chatDefaults\.model: Opus/ });
});

test('chat defaults: the account band writes the account layer, and a host value never leaks into it', async () => {
  const fake = fakeSettings({ host: { effort: 'low' } });
  const { source } = chatSource();
  render(<Page scopes={['account', 'host', 'folder']} source={{ invoke: fake.invoke }}><ChatDefaultsSettings source={source} t={t} /></Page>);
  await screen.findByRole('button', { name: 'settings.chatDefaults.effort: Low' });
  fireEvent.click(bandButtons()[0]);
  await waitFor(() => expect(pressedScope()).toBe('account'));
  // アカウントの層に効く値は、この PC で変えた値ではなく既定
  await screen.findByRole('button', { name: 'settings.chatDefaults.effort: settings.chatDefaults.useDefault' });
  await pick(effortButton(), 'High');
  await waitFor(() => expect(fake.layers.account.effort).toBe('high'));
  expect(fake.layers.host).toEqual({ effort: 'low' });
  expect(writes(fake.calls).every(call => call.args.scope === 'account')).toBe(true);
  // アカウントの帯には「上の範囲」が無いので、↺ の戻り先は製品の既定
  await waitFor(() => expect(resetOf(rowOf(effortButton()))).not.toBeNull());
});

test('chat defaults: the folder band with no folder to pick neither crashes nor writes', async () => {
  const fake = fakeSettings();
  const { source } = chatSource();
  render(<Page scopes={['account', 'host', 'folder']} source={{ invoke: fake.invoke }}><ChatDefaultsSettings source={source} t={t} /></Page>);
  await screen.findByRole('button', { name: /settings\.chatDefaults\.model:/ });
  fireEvent.click(bandButtons()[2]);
  await screen.findByText('settings.chatDefaults.pickFolder');
  expect(screen.queryByRole('button', { name: /settings\.chatDefaults\.model:/ })).toBeNull();
  expect(writes(fake.calls)).toEqual([]);
  expect(fake.calls.filter(call => call.args.scope === 'folder')).toEqual([]);
});

test('chat defaults: the folder band reads and writes with its folder, and ↺ returns to the host value', async () => {
  const fake = fakeSettings({ host: { model: 'opus' } });
  const { source } = chatSource();
  const folder = 'D:/work/app';
  render(<Page scopes={['account', 'host', 'folder']} source={{ invoke: fake.invoke, recentFolders: () => [{ value: folder }] }}>
    <ChatDefaultsSettings source={source} t={t} />
  </Page>);
  await screen.findByRole('button', { name: /settings\.chatDefaults\.model: Opus/ });
  fireEvent.click(bandButtons()[2]);
  await waitFor(() => expect(pressedScope()).toBe('folder'));
  await screen.findByRole('button', { name: /settings\.chatDefaults\.effort:/ });
  await pick(effortButton(), 'Low');
  await waitFor(() => expect(fake.layers.folder[folder]?.effort).toBe('low'));
  expect(writes(fake.calls).every(call => call.args.scope === 'folder' && call.args.folder === folder)).toBe(true);
  expect(fake.layers.host).toEqual({ model: 'opus' });
  await waitFor(() => expect(resetOf(rowOf(effortButton()))).not.toBeNull());
  fireEvent.click(resetOf(rowOf(effortButton()))!);
  await waitFor(() => expect(fake.layers.folder[folder]).toEqual({}));
  expect(fake.layers.host).toEqual({ model: 'opus' });
});

const connectionButton = () => screen.getByRole('button', { name: /settings\.chatDefaults\.connection:/ });

test('chat defaults: a connection is picked in place, and a compatible endpoint can be the default only for this PC', async () => {
  const fake = fakeSettings();
  const { source, setDefault, state } = chatSource(fake.invoke);
  render(<Page scopes={['account', 'host', 'folder']} source={{ invoke: fake.invoke, recentFolders: () => [{ value: 'D:/work/app' }] }}>
    <ChatDefaultsSettings source={source} t={t} />
  </Page>);
  await screen.findByRole('button', { name: 'settings.chatDefaults.connection: CLI login' });
  await pick(connectionButton(), 'Work');
  expect(setDefault).toHaveBeenLastCalledWith('claude', { account: 'work' });
  await screen.findByRole('button', { name: 'settings.chatDefaults.connection: Work' });
  await pick(connectionButton(), 'Local LLM');
  expect(setDefault).toHaveBeenLastCalledWith('claude', { id: 'local' });
  await screen.findByRole('button', { name: 'settings.chatDefaults.connection: Local LLM' });

  // ほかの範囲では互換の接続先を選べない。この PC の既定が先に使われることは書いておく
  fireEvent.click(bandButtons()[0]);
  await waitFor(() => expect(pressedScope()).toBe('account'));
  expect(rowOf(connectionButton()).textContent).toContain('settings.chatDefaults.hostEndpoint');
  fireEvent.click(connectionButton());
  expect(screen.queryByRole('menuitemradio', { name: /Local LLM/ })).toBeNull();
  fireEvent.click(screen.getByRole('menuitem', { name: 'composer.endpoint.manage' }));
  expect(source.openConns).toHaveBeenCalledWith('claude');
  await pick(connectionButton(), 'Work');
  await waitFor(() => expect(fake.layers.account.account).toBe('work'));

  // ↺ は、互換の既定と、この PC で選んだアカウントの両方を外す
  fireEvent.click(bandButtons()[1]);
  await screen.findByRole('button', { name: 'settings.chatDefaults.connection: Local LLM' });
  await act(async () => { fireEvent.click(resetOf(rowOf(connectionButton()))!); });
  expect(state.endpoint).toBe('');
  await waitFor(() => expect(fake.layers.host).toEqual({}));
});

const backends = [
  { id: 'claude', label: 'Claude Code', idleCompaction: 'claude', capabilities: { compact: true } },
  { id: 'codex', label: 'Codex', idleCompaction: 'codex', capabilities: { compact: true } },
];
const compactionSource = (contextRebuild = false, list = backends) => createAutoCompactionSettings(
  { request: vi.fn(async () => ({})), subscribe: () => () => {} } as any, { prefs: { contextRebuild } as any, backends: list as any });

/** 「圧縮するエージェント」のアイコン */
const chip = (agent: string) => within(screen.getByRole('group', { name: 'compaction.agents' })).getAllByRole('button').find(button => button.dataset.agent === agent)!;

test('auto compaction: switching hosts reads the reset value from the selected host', async () => {
  const pc = 'a'.repeat(26), cloud = 'b'.repeat(26);
  const hosts = { [pc]: { state: 'ready' }, [cloud]: { state: 'ready', cloud: true } };
  const send = vi.fn(async (_command, { hostId, args }) => {
    if (args.key !== 'compaction.auto') return {};
    return { value: { enabled: args.scope === 'account' && hostId === pc }, items: { enabled: 'host' } };
  });
  const pool = createSettingsTargets({ hostConnections: { hostConnection: (id: string) => hosts[id] },
    send, settle: vi.fn(), reason: () => 'offline' });
  const source = compactionSource();
  const page = (id: string) => {
    const target = pool.settingsTarget(id);
    return <Page scopes={['account', 'host']} source={{ invoke: target.invoke, stopped: target.pending }}>
      <AutoCompactionSettings source={source} t={translate} />
    </Page>;
  };
  const view = render(page(pc));
  try {
    const reset = () => resetOf(rowOf(screen.getByRole('switch', { name: '自動で圧縮する' })));
    await waitFor(() => expect(reset()?.title).toContain('（オン）'));
    send.mockClear();
    view.rerender(page(cloud));
    await waitFor(() => expect(reset()?.title).toContain('（オフ）'));
    expect(reset()?.getAttribute('aria-label')).toBe(reset()?.title);
    expect(send.mock.calls.every(([, request]) => request.hostId === cloud)).toBe(true);
    expect(send).toHaveBeenCalledWith('invoke', { hostId: cloud, op: 'settings.get',
      args: { key: 'compaction.auto', scope: 'account' } }, undefined);
  } finally { view.unmount(); pool.dispose(); }
});

test.each([true, false, undefined])('auto compaction: reset title and accessible name reflect the account value %s', async enabled => {
  const fake = fakeSettings({ host: { 'compaction.auto': { enabled: !enabled }, contextRebuild: false },
    account: { 'compaction.auto': { enabled } } });
  const invoke = async (op: string, args: Record<string, any> = {}) => {
    if (enabled === undefined && args.scope === 'account') throw new Error('unavailable');
    return fake.invoke(op, args);
  };
  render(<Page scopes={['account', 'host']} source={{ invoke }}>
    <AutoCompactionSettings source={compactionSource()} t={translate} />
  </Page>);
  const row = rowOf(screen.getByRole('switch', { name: '自動で圧縮する' }));
  const label = '自動で圧縮するをアカウントの値に戻す' + (enabled === undefined ? '' : enabled ? '（オン）' : '（オフ）');
  await waitFor(() => expect(resetOf(row)?.title).toBe(label));
  expect(resetOf(row)?.getAttribute('aria-label')).toBe(label);
  expect(resetOf(rowOf(screen.getByRole('switch', { name: translate('contextRebuild.name') })))?.title).toContain('（オフ）');
});

test('auto compaction: an agent changed in the host band is the only item in the host layer; ↺ removes just that item', async () => {
  const fake = fakeSettings({ account: { 'compaction.auto': { claude: { enabled: false } } } });
  render(<Page scopes={['account', 'host']} source={{ invoke: fake.invoke }}>
    <AutoCompactionSettings source={compactionSource()} t={t} />
  </Page>);
  await screen.findByRole('group', { name: 'compaction.agents' });
  await waitFor(() => expect(chip('claude').getAttribute('aria-pressed')).toBe('false'));
  expect(pressedScope()).toBe('host');
  // アカウントで切った項目は、この PC では上の層の値が出るだけで、↺ は無い
  expect(resetOf(rowOf(chip('codex')))).toBeNull();

  fireEvent.click(chip('codex'));
  await waitFor(() => expect(fake.layers.host['compaction.auto']).toEqual({ codex: { enabled: false } }));
  expect(fake.layers.account['compaction.auto']).toEqual({ claude: { enabled: false } });
  expect(writes(fake.calls).every(call => call.args.scope === pressedScope())).toBe(true);
  await waitFor(() => expect(resetOf(rowOf(chip('codex')))).not.toBeNull());
  // この PC で変えていない項目には ↺ が付かない
  expect(resetOf(rowOf(screen.getByRole('switch', { name: 'compaction.autoEnabled' })))).toBeNull();

  fireEvent.click(resetOf(rowOf(chip('codex')))!);
  await waitFor(() => expect(fake.layers.host).toEqual({}));
  const resets = fake.calls.filter(call => call.op === 'settings.reset');
  expect(resets.map(call => call.args)).toEqual([expect.objectContaining({ key: 'compaction.auto', scope: 'host', item: 'codex' })]);
  expect(fake.layers.account['compaction.auto']).toEqual({ claude: { enabled: false } });
});

test('auto compaction: the account band writes the account layer, and rebuilding from records is a host-only setting', async () => {
  const fake = fakeSettings();
  render(<Page scopes={['account', 'host']} source={{ invoke: fake.invoke }}>
    <AutoCompactionSettings source={compactionSource()} t={t} />
  </Page>);
  const main = await screen.findByRole('switch', { name: 'compaction.autoEnabled' });
  fireEvent.click(bandButtons()[0]);
  await waitFor(() => expect(pressedScope()).toBe('account'));
  // アカウントの帯では、記録からの組み立て直しは触れない（この PC だけの設定）
  expect((screen.getByRole('switch', { name: 'contextRebuild.name' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('switch', { name: 'compaction.autoEnabled' }));
  await waitFor(() => expect(fake.layers.account['compaction.auto']).toEqual({ enabled: false }));
  expect(fake.layers.host).toEqual({});
  expect(writes(fake.calls).every(call => call.args.scope === 'account')).toBe(true);
  expect(main).toBeTruthy();
  // この PC の帯へ戻ると、アカウントの切れた値が出る。この PC では変えていないので ↺ は無い
  fireEvent.click(bandButtons()[1]);
  await waitFor(() => expect(resetOf(rowOf(screen.getByRole('switch', { name: 'compaction.autoEnabled' })))).toBeNull());
  expect(screen.getByRole('switch', { name: 'compaction.autoEnabled' }).getAttribute('aria-checked')).toBe('false');
});

test('auto compaction: a single agent keeps its icon on a narrow screen (the row has no switch of its own)', async () => {
  const fake = fakeSettings();
  render(<Page scopes={['account', 'host']} source={{ invoke: fake.invoke }}>
    <AutoCompactionSettings source={compactionSource(false, backends.slice(0, 1))} t={t} />
  </Page>);
  const strip = await screen.findByRole('group', { name: 'compaction.agents' });
  expect(within(strip).getAllByRole('button')).toHaveLength(1);
  expect(strip.classList.contains('solo')).toBe(false);
});

test('auto compaction: rebuilding from records (this PC) holds the switch still and says why while it is on', async () => {
  const fake = fakeSettings({ host: { contextRebuild: true } });
  render(<Page scopes={['account', 'host']} source={{ invoke: fake.invoke }}>
    <AutoCompactionSettings source={compactionSource(true)} t={t} />
  </Page>);
  await waitFor(() => expect((screen.getByRole('switch', { name: 'compaction.autoEnabled' }) as HTMLButtonElement).disabled).toBe(true));
  expect(rowOf(screen.getByRole('switch', { name: 'compaction.autoEnabled' })).textContent).toContain('compaction.whileRebuild');
  expect(screen.queryByRole('group', { name: 'compaction.agents' })).toBeNull();
  const rebuild = screen.getByRole('switch', { name: 'contextRebuild.name' });
  expect((rebuild as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(rebuild);
  await waitFor(() => expect(fake.layers.host.contextRebuild).toBe(false));
  expect(await screen.findByRole('group', { name: 'compaction.agents' })).toBeTruthy();
});

test('the chat page has scopes only when a scope source exists', () => {
  const { source } = chatSource();
  const without = desktopSettingsEntries({ chatDefaults: source, autoCompaction: compactionSource() }, t);
  expect(without.map(entry => [entry.id, entry.scopes])).toEqual([['chat', undefined]]);
  const withScope = desktopSettingsEntries({ chatDefaults: source, autoCompaction: compactionSource(), scope: { invoke: vi.fn() } }, t);
  expect(withScope.map(entry => [entry.id, entry.scopes])).toEqual([['chat', ['account', 'host', 'folder']]]);
});

test('shell method: only agents that can turn their shell off are listed, and a change writes only the host layer', async () => {
  const stored: Record<string, string> = {};
  const invoke = vi.fn(async (op: string, args: Record<string, any>) => {
    if (op === 'settings.set') { Object.assign(stored, args.value); return {}; }
    return { value: { ...stored }, source: 'host' };
  });
  const agents = [
    { id: 'claude', label: 'Claude Code', shellDefault: 'native', capabilities: { nativeShellOff: true } },
    { id: 'opencode', label: 'OpenCode', shellDefault: 'ply', capabilities: { nativeShellOff: true } },
    { id: 'codex', label: 'Codex', capabilities: { nativeShellOff: false } },
  ];
  render(<ShellToolSettings source={{ agents: () => agents, invoke }} t={t} />);
  const claude = await screen.findByRole('switch', { name: 'settings.shell.plyOnly:Claude Code' });
  expect(screen.queryByRole('switch', { name: 'settings.shell.plyOnly:Codex' })).toBeNull();
  // 設定していないエージェントは、エージェントの記述の既定どおりに出す
  await waitFor(() => expect((claude as HTMLInputElement).getAttribute('aria-checked')).toBe('false'));
  expect(screen.getByRole('switch', { name: 'settings.shell.plyOnly:OpenCode' }).getAttribute('aria-checked')).toBe('true');
  fireEvent.click(claude);
  await waitFor(() => expect(stored).toEqual({ claude: 'ply' }));
  const written = invoke.mock.calls.filter(([op]) => op === 'settings.set');
  expect(written.every(([, args]) => args.scope === 'host' && args.key === 'shellTool')).toBe(true);
  await waitFor(() => expect(screen.getByRole('switch', { name: 'settings.shell.plyOnly:Claude Code' }).getAttribute('aria-checked')).toBe('true'));
});
