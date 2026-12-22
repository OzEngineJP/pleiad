// @vitest-environment jsdom
// 設定 › 委譲の画面（React の本文）の網羅。範囲の帯・思考の強さ・並べ替え・候補と警告・判断モデル・読み込み・キーの選択・つなぎ込み。
// 共有の DOM 部品（候補の一覧・並べ替え・思考の強さの選択）も、画面に載せた形のまま確かめる。
// 辞書は読み込まれない試験の環境なので、文言はキーのまま出る。
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useMemo } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ScopedSection } from '../../web/ui/frame/settings-scope';
import { desktopSettingsEntries } from '../../web/ui/frame/desktopSettings';
import { createDelegationPageOperations } from '../../web/ui/data/delegation-page-settings.mjs';
import { createUiStore } from '../../web/ui/data/ui-store.mjs';
import { mountAppFrame, registerDesktopSettings, setSettingsHost } from '../../web/ui/entry';
import { scopeLabel } from '../../web/ui/patterns/scope-label';
import { SettingsNavigation } from '../../web/ui/frame/SettingsNavigation';
import { applyPatch } from '../../web/routing-patch.mjs';
import { createCandidateUsage } from '../lib/routing-candidate-usage-stub.mjs';

// 入口（entry）が引く通信の層は、ブラウザーでだけ解ける絶対パスの取り込みを持つので、試験では空に差し替える
vi.mock('../../web/plus-host-transport.mjs', () => ({ createPlusHostTransport: () => ({}) }));

beforeEach(() => {
  // jsdom には CSS.escape が無い（キーの行へ焦点を戻すときに使う）
  if (!(globalThis as any).CSS?.escape) vi.stubGlobal('CSS', { escape: (value: string) => String(value).replace(/["\\]/g, '\\$&') });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.body.replaceChildren(); });

type Json = Record<string, any>;
const t = (key: string) => key;
const section = { active: true, path: [], navigate: vi.fn(), closeList: vi.fn() };
const clone = <T,>(value: T): T => structuredClone(value);
const tick = (ms = 20) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });

const DEFAULTS = {
  enabled: true, judge: 'judge-a', avoidPercent: 80, paceLimit: 1.2,
  levels: [{ id: 't1', name: '' }, { id: 't2', name: '' }],
  kinds: [{ id: 'trivial', name: '', desc: '' }],
  table: { trivial: ['t1', 't1', 't2'] },
  tiers: { t1: ['claude:sonnet', 'codex:gpt-6', 'claude:haiku'], t2: ['claude:opus'] },
  efforts: { t1: { '*': 'low' }, t2: { '*': 'medium' } },
};
const PLUS = { available: true, state: 'on', signedIn: true, status: 'plus', email: 'user@example.com', reachable: true, limitReached: false };
const KEY_LIST = { keys: [], uses: {}, migration: { state: 'done' }, storage: { encrypted: true }, virtual: [], guide: null };

function candidateState(candidate: string, extra: Json = {}) {
  const [head, model] = candidate.split(':');
  const [backend, account] = head.split('@');
  return { candidate, backend, model, ...(account ? { account } : {}), usable: true, windows: [], ...extra };
}

/** ホストの代わり。保存は既定との差を重ねて覚え、失敗・保留・読み込みの失敗を起こせる */
function createServer(options: { settings?: Json; key?: Json; candidates?: Json[]; accounts?: Json; keyList?: Json } = {}) {
  const defaults = clone(DEFAULTS) as Json;
  const server = {
    defaults,
    stored: { ...clone(defaults), ...clone(options.settings ?? {}) } as Json,
    key: (options.key ?? { hasKey: true, via: 'key', keyRef: 'key-x', plus: null }) as Json,
    accounts: (options.accounts ?? {}) as Json,
    candidates: options.candidates ?? Object.values((options.settings?.tiers ?? defaults.tiers) as Json).flat().map(id => candidateState(id as string)),
    keyList: options.keyList ?? KEY_LIST,
    sent: [] as Json[],
    keyUses: [] as Json[],
    failSave: false,
    failRead: 0,
    heldSave: null as Promise<void> | null,
    heldRead: null as Promise<void> | null,
    snapshot() {
      return clone({ settings: server.stored, defaults, candidates: server.candidates, accounts: server.accounts,
        conversationEfforts: { claude: 'high', codex: '' }, key: server.key, storage: { encrypted: true } });
    },
    request: vi.fn(async (command: string, args: any) => {
      if (command === 'delegationRouting') {
        if (server.failRead > 0) { server.failRead--; throw new Error('load unavailable'); }
        if (server.heldRead) await server.heldRead;
        return server.snapshot();
      }
      if (command === 'invoke' && args.op === 'apiKeys.list') return clone(server.keyList);
      if (command === 'setDelegationRouting') {
        server.sent.push(clone(args.settings));
        if (server.heldSave) await server.heldSave;
        if (server.failSave) throw new Error('save unavailable');
        server.stored = applyPatch(server.stored, args.settings, defaults);
        return server.snapshot();
      }
      if (command === 'setApiKeyUse') {
        server.keyUses.push(clone(args));
        server.key = { ...server.key, via: args.id === 'plus' ? 'plus' : args.id ? 'key' : null, hasKey: Boolean(args.id) };
        return { use: args.use, id: args.id };
      }
      throw new Error(`unexpected command ${command}`);
    }),
  };
  return server;
}
type Server = ReturnType<typeof createServer>;

/** 範囲ごとの層（settings.get / settings.set の代わり）。source は層ごとの「どこから来た値か」 */
function createLayers(defaults: Json, sources: Record<string, string> = {}, items: Record<string, Record<string, string>> = {}) {
  const layers: Record<string, Json> = { account: clone(defaults), host: clone(defaults), folder: clone(defaults) };
  const invoke = vi.fn(async (op: string, args: Record<string, any> = {}) => {
    if (op === 'settings.get' && args.key === 'delegationRouting') {
      return { value: clone(layers[args.scope]), default: defaults, source: sources[args.scope] ?? 'default',
        ...(items[args.scope] ? { items: clone(items[args.scope]) } : {}) };
    }
    if (op === 'settings.get') return { value: {} };
    if (op === 'settings.set') {
      // フォルダーの層で外した（null の）項目は、この PC の層の値を受け継ぐ（ホストの層の重ね方と同じ）
      layers[args.scope] = applyPatch(layers[args.scope], args.value, defaults, args.scope === 'folder' ? layers.host : null);
      return { value: clone(layers[args.scope]), source: args.scope };
    }
    return { ok: true };
  });
  return { layers, invoke };
}

const MODELS: Record<string, Json> = {
  claude: {
    sonnet: { label: 'Sonnet', efforts: ['low', 'medium', 'high', 'max'], defaultEffort: 'medium' },
    haiku: { label: 'Haiku', efforts: [] },
    opus: { label: 'Opus', efforts: ['low', 'medium', 'high', 'max'], defaultEffort: 'medium' },
  },
  codex: { 'gpt-6': { label: 'GPT-6', efforts: ['low', 'medium', 'high', 'xhigh'] } },
};

function ScopedDelegation({ Body, invoke, folderList = [{ id: 'D:/work/a', path: 'D:/work/a', name: 'a' }] }: {
  Body: React.ComponentType<typeof section>;
  invoke: (op: string, args?: Record<string, unknown>) => Promise<any>;
  folderList?: { id: string; path: string; name: string }[];
}) {
  const source = useMemo(() => ({ invoke }), [invoke]);
  const folders = { folders: folderList, suggestions: [], add: vi.fn() };
  // 範囲の選択肢は、実際の項目が持つもの（この PC・フォルダー。アカウントは無い）
  const scopes = desktopSettingsEntries({ delegation: {} as any, scope: { invoke } }, t).find(item => item.id === 'delegation')!.scopes!;
  return <ScopedSection scopes={scopes} source={source} folders={folders} title="delegation" icon={null} heading={null}>
    <Body {...section} />
  </ScopedSection>;
}

async function mount(server: Server, options: { scope?: ReturnType<typeof createLayers>['invoke']; waitLoaded?: boolean; models?: Record<string, Json> } = {}) {
  const unsubscribe = vi.fn();
  const showMenu = vi.fn((..._args: unknown[]) => () => {});
  const loadEfforts = vi.fn(async (args: Json) => args.model === 'haiku' ? {}
    : { '': { resolvesTo: 'low' }, low: {}, medium: {}, high: {}, max: {} });
  const modelsOf = vi.fn(async (backend: string) => clone((options.models ?? MODELS)[backend] ?? {}));
  const openAccount = vi.fn();
  const source = {
    operations: createDelegationPageOperations({ request: server.request, subscribe: () => unsubscribe }),
    labelOf: (id: string) => id, modelName: (_backend: string, model: string) => model, modelsOf, agents: () => ['claude', 'codex'],
    openPage: vi.fn(), showMenu, openConns: vi.fn(), openAccount, recheckEndpoint: vi.fn(), loadEfforts, createCandidateUsage,
    workingDirectory: () => 'D:/workspace',
  };
  const entry = desktopSettingsEntries({ delegation: source as any }, t).find(item => item.id === 'delegation');
  const Body = await entry!.loadBody!();
  const view = options.scope
    ? render(<ScopedDelegation Body={Body as any} invoke={options.scope} />)
    : render(<Body {...section} />);
  if (options.waitLoaded !== false) await screen.findByRole('switch', { name: 'routing.settings.enable' });
  return { ...view, source, showMenu, loadEfforts, modelsOf, openAccount, unsubscribe };
}

const seg = () => [...document.querySelectorAll<HTMLButtonElement>('.scope-header-bar-seg button')];
const order = () => [...document.querySelectorAll<HTMLElement>('.rt-cand-row')].map(row => row.dataset.candidate);
const grip = (candidate: string) => document.querySelector<HTMLButtonElement>(`.rt-grip[data-fk="order|t1|${candidate}"]`)!;
const chipAt = (index: number) => document.querySelector<HTMLButtonElement>(`.rt-picker-chip[data-fk="picker|t1|${index}"]`)!;
const levelEffort = () => document.querySelector<HTMLButtonElement>('.rt-tier-head .ef-wrap .ef-btn')!;
const judgeButton = () => document.querySelector<HTMLButtonElement>('.rt-judges .ef-btn')!;
const menuItems = (showMenu: ReturnType<typeof vi.fn>, call = -1) => (showMenu.mock.calls.at(call)![2] as Json[]);
const switchOf = () => screen.getByRole('switch', { name: 'routing.settings.enable' });

function pickLevelEffort(label: string) {
  fireEvent.click(levelEffort());
  const option = [...document.querySelectorAll<HTMLElement>('.ef-pop .li')].find(item => item.querySelector('.lbl')?.textContent === label);
  expect(option, `option ${label}`).toBeTruthy();
  fireEvent.click(option!);
}

// ---- 範囲の帯

test('the band offers this PC and folders only; the folder layer is written with its own scope and folder, never through the PC-wide command', async () => {
  const server = createServer();
  const { layers, invoke } = createLayers(server.defaults);
  await mount(server, { scope: invoke });
  const written = () => invoke.mock.calls.filter(([op]) => op === 'settings.set').map(([, args]) => args);
  // アカウントの範囲は無い。最初はこの PC
  expect(seg()).toHaveLength(2);
  expect(seg().map(button => button.getAttribute('aria-pressed'))).toEqual(['true', 'false']);
  fireEvent.click(seg()[1]);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.get', expect.objectContaining({ key: 'delegationRouting', scope: 'folder', folder: 'D:/work/a' })));
  fireEvent.click(await screen.findByRole('switch', { name: 'routing.settings.enable' }));
  await waitFor(() => expect(written()).toHaveLength(1));
  expect(written()[0]).toEqual({ key: 'delegationRouting', value: { enabled: false }, scope: 'folder', folder: 'D:/work/a' });
  expect(layers.folder.enabled).toBe(false);
  expect(layers.host.enabled).toBe(true);
  // アカウントの層は、読みも書きもしない
  expect(invoke.mock.calls.some(([, args]) => (args as any)?.scope === 'account')).toBe(false);
  expect(server.sent).toEqual([]);
});

test('the key section is chosen per PC: a folder shows nothing (no missing-key warning outside this PC)', async () => {
  const server = createServer({ key: { hasKey: false, via: null, keyRef: null, plus: null } });
  const { invoke } = createLayers(server.defaults);
  await mount(server, { scope: invoke });
  await screen.findByText(/routing\.settings\.effective\.noKey/);
  expect(document.querySelector('.rt-judges')).not.toBeNull();
  expect(document.querySelector('.rt-keys')).not.toBeNull();
  fireEvent.click(seg()[1]);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.get', expect.objectContaining({ scope: 'folder' })));
  await screen.findByRole('switch', { name: 'routing.settings.enable' });
  expect(document.querySelector('.rt-judges')).toBeNull();
  expect(document.querySelector('.rt-keys')).toBeNull();
  expect(screen.queryByText(/routing\.settings\.effective\.noKey/)).toBeNull();
  // 候補の一覧はフォルダーでも出る（フォルダーの優先順位は変えられる）
  expect(order()).toEqual(DEFAULTS.tiers.t1);
});

test('the note on the switch row says where the value comes from: default, or inherited from above', async () => {
  const server = createServer();
  const { invoke } = createLayers(server.defaults, { host: 'default', folder: 'host' });
  await mount(server, { scope: invoke });
  const note = () => document.querySelector('.nf-row')!.textContent ?? '';
  await waitFor(() => expect(note()).toContain('pattern.settingRow.default'));
  fireEvent.click(seg()[1]);
  await waitFor(() => expect(note()).toContain('pattern.settingRow.inheritedFrom'));
  expect(note()).not.toContain('pattern.settingRow.setIn');
});

// ---- 戻すマーク（↺）。設定の行と同じ部品で、今の範囲の層が持つ項目にだけ出る

const resetButton = (within: Element | Document = document) => within.querySelector<HTMLButtonElement>('.setting-row-reset');

test('the switch row shows the shared reset mark only when this scope holds its own value, and the mark drops that one item', async () => {
  const server = createServer();
  const { layers, invoke } = createLayers(server.defaults, { host: 'host', folder: 'host' }, {
    host: { enabled: 'host', tiers: 'default' }, folder: { enabled: 'host', tiers: 'default' },
  });
  layers.host.enabled = false;
  await mount(server, { scope: invoke, waitLoaded: false });
  const row = () => document.querySelector('.nf-row')!;
  await waitFor(() => expect(resetButton(row())).not.toBeNull());
  expect(resetButton(row())!.getAttribute('aria-label')).toBe('pattern.settingRow.resetToDefault');
  fireEvent.click(resetButton(row())!);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.set', { key: 'delegationRouting', value: { enabled: null }, scope: 'host', version: undefined }));
  // フォルダーは、上（この PC）から継いでいる間は戻すものが無い
  fireEvent.click(seg()[1]);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.get', expect.objectContaining({ scope: 'folder' })));
  await waitFor(() => expect(row().textContent).toContain('pattern.settingRow.inheritedFrom'));
  expect(resetButton(row())).toBeNull();
});

test('a level whose candidates were changed shows the same reset mark in its head, and the mark sends only that level back to the default', async () => {
  const server = createServer();
  const { layers, invoke } = createLayers(server.defaults, { host: 'host' }, { host: { enabled: 'default', tiers: 'host' } });
  layers.host.tiers = { ...layers.host.tiers, t1: ['claude:sonnet'] };
  await mount(server, { scope: invoke });
  const head = () => document.querySelector('.rt-tier-head')!;
  await waitFor(() => expect(resetButton(head())).not.toBeNull());
  fireEvent.click(resetButton(head())!);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.set', expect.objectContaining({ value: { tiers: null, efforts: null }, scope: 'host' })));
});

// α8 の報告: フォルダーでレベルの ↺ を押すと、この PC の候補ではなく既定の一部だけが残った。
// フォルダーの ↺ は「この PC の値に戻す」で、親と同じになった項目は null（フォルダーの層から外して受け継ぐ）で送る
test('in a folder, a level reset goes back to this PC (not the defaults) and drops the folder override once nothing else differs', async () => {
  const hostTiers = { t1: ['codex:gpt-6', 'claude:opus'], t2: ['claude:opus'] };
  const server = createServer({ settings: { tiers: hostTiers } });
  const { layers, invoke } = createLayers(server.defaults, { host: 'host', folder: 'folder' }, {
    host: { enabled: 'default', tiers: 'host' }, folder: { enabled: 'default', tiers: 'folder' },
  });
  layers.host.tiers = clone(hostTiers);
  layers.folder.tiers = { ...clone(hostTiers), t1: ['claude:haiku'] };
  await mount(server, { scope: invoke });
  fireEvent.click(seg()[1]);
  await waitFor(() => expect(order()).toEqual(['claude:haiku']));
  const head = () => document.querySelector('.rt-tier-head')!;
  await waitFor(() => expect(resetButton(head())).not.toBeNull());
  // 一番上ではないので「既定値に戻す」ではなく「この PC の値に戻す」
  expect(resetButton(head())!.getAttribute('aria-label')).toBe('pattern.settingRow.resetToScope');
  fireEvent.click(resetButton(head())!);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.set', expect.objectContaining({
    key: 'delegationRouting', value: { tiers: null, efforts: null }, scope: 'folder', folder: 'D:/work/a',
  })));
  // 画面の先回りの値も、既定ではなくこの PC の候補になる
  await waitFor(() => expect(order()).toEqual(hostTiers.t1));
  expect(order()).not.toEqual(DEFAULTS.tiers.t1);
  expect(invoke.mock.calls.some(([op, args]) => op === 'settings.set' && (args as any).scope === 'host')).toBe(false);
});

test('in a folder, a level reset keeps the other level the folder still overrides', async () => {
  const hostTiers = { t1: ['codex:gpt-6'], t2: ['claude:opus'] };
  const server = createServer({ settings: { tiers: hostTiers } });
  const { layers, invoke } = createLayers(server.defaults, { host: 'host', folder: 'folder' }, {
    host: { enabled: 'default', tiers: 'host' }, folder: { enabled: 'default', tiers: 'folder' },
  });
  layers.host.tiers = clone(hostTiers);
  layers.folder.tiers = { t1: ['claude:haiku'], t2: ['claude:sonnet'] };
  await mount(server, { scope: invoke });
  fireEvent.click(seg()[1]);
  await waitFor(() => expect(order()).toEqual(['claude:haiku']));
  fireEvent.click(resetButton(document.querySelector('.rt-tier-head')!)!);
  // t2 はまだフォルダーの値なので、tiers はフォルダーに丸ごと残す（t1 だけこの PC の値）
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.set', expect.objectContaining({
    value: { tiers: { t1: ['codex:gpt-6'], t2: ['claude:sonnet'] }, efforts: null }, scope: 'folder',
  })));
});

test('a level that still matches the default shows no reset mark', async () => {
  const server = createServer();
  const { invoke } = createLayers(server.defaults, { host: 'host' }, { host: { enabled: 'default', tiers: 'host' } });
  await mount(server, { scope: invoke });
  expect(resetButton(document.querySelector('.rt-tier-head')!)).toBeNull();
});

// ---- 思考の強さ

test('the level default pill sends only the picked level, turns blue off the recommended value, and returns to null at the recommended one', async () => {
  const server = createServer();
  await mount(server);
  expect(levelEffort().classList.contains('changed')).toBe(false);
  expect(levelEffort().getAttribute('aria-haspopup')).toBe('listbox');
  fireEvent.click(levelEffort());
  const labels = [...document.querySelectorAll('.ef-pop .li .lbl')].map(node => node.textContent);
  expect(labels).toEqual(['routing.effort.followConversation', 'low', 'medium', 'high', 'xhigh', 'max']);
  expect(document.querySelectorAll('.ef-pop .li')[1].getAttribute('aria-selected')).toBe('true');
  fireEvent.click(levelEffort());
  pickLevelEffort('high');
  await waitFor(() => expect(server.sent).toEqual([{ efforts: { t1: { '*': 'high' } } }]));
  await waitFor(() => expect(levelEffort().classList.contains('changed')).toBe(true));
  // 候補の行の強さも新しい値になる
  expect(chipAt(0).textContent).toContain('high');
  pickLevelEffort('low');
  await waitFor(() => expect(server.sent.at(-1)).toEqual({ efforts: null }));
  await waitFor(() => expect(levelEffort().classList.contains('changed')).toBe(false));
  expect(server.stored.efforts).toEqual(DEFAULTS.efforts);
});

test('following the conversation is saved as the empty effort, not as a missing one', async () => {
  const server = createServer();
  await mount(server);
  pickLevelEffort('routing.effort.followConversation');
  await waitFor(() => expect(server.sent).toEqual([{ efforts: { t1: { '*': '' } } }]));
  await waitFor(() => expect(levelEffort().classList.contains('changed')).toBe(true));
});

test('a candidate slider reads the model levels with the working folder, saves an override, and the tier-default stop clears it', async () => {
  const server = createServer();
  const { loadEfforts } = await mount(server);
  fireEvent.click(chipAt(0));
  const slider = () => document.querySelector<HTMLElement>('.rt-picker .eslider');
  await waitFor(() => expect(slider()).not.toBeNull());
  expect(loadEfforts).toHaveBeenCalledWith(expect.objectContaining({ backend: 'claude', model: 'sonnet', cwd: 'D:/workspace' }));
  expect(slider()!.children).toHaveLength(4);
  expect(slider()!.children[0].classList.contains('def')).toBe(true);
  expect(slider()!.getAttribute('role')).toBe('slider');
  fireEvent.keyDown(slider()!, { key: 'End' });
  await waitFor(() => expect(server.stored.efforts.t1['claude:sonnet']).toBe('max'));
  expect(server.sent.at(-1).efforts.t1['claude:sonnet']).toBe('max');
  await waitFor(() => expect(chipAt(0).textContent).toContain('max'));
  fireEvent.keyDown(slider()!, { key: 'Home' });
  await waitFor(() => expect(server.sent.at(-1)).toEqual({ efforts: null }));
  expect(server.stored.efforts).toEqual(DEFAULTS.efforts);
});

test('a saved candidate keeps four usable effort levels when reopened', async () => {
  const { loadEfforts } = await mount(createServer());
  const slider = () => document.querySelector<HTMLElement>('.rt-picker .eslider');
  fireEvent.click(chipAt(0));
  await waitFor(() => expect(slider()?.children).toHaveLength(4));
  fireEvent.keyDown(slider()!, { key: 'Escape' });
  expect(slider()).toBeNull();

  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  loadEfforts.mockImplementationOnce(async () => { await pending; return {}; });
  fireEvent.click(chipAt(0));
  const cached = slider();
  expect(cached?.children).toHaveLength(4);
  // jsdom には PointerEvent とレイアウトがないので、各段に幅を与えて中央を押す。
  vi.stubGlobal('PointerEvent', MouseEvent);
  const barWidth = 20;
  cached!.getBoundingClientRect = () => new DOMRect(0, 0, 4 * barWidth, 10);
  const pick = async (index: number, value: string) => {
    expect(slider()).toBe(cached);
    expect(slider()!.children).toHaveLength(4);
    fireEvent.pointerDown(slider()!.children[index], { clientX: (index + 0.5) * barWidth });
    await waitFor(() => expect(slider()?.getAttribute('aria-valuetext')).toBe(value));
  };
  // 開き直したときのモデル一覧の反映まで進め、エフォートの応答はまだ返さない。
  await act(async () => {});
  expect(slider()?.getAttribute('aria-valuetext')).toBe('low');
  await pick(2, 'high');
  await act(async () => { release(); });
  expect(slider()?.getAttribute('aria-valuetext')).toBe('high');
  await pick(1, 'medium');
});

test('levels that arrive strongest-first (Grok) still draw bars that rise to the right: the rightmost bar is the strongest level', async () => {
  const server = createServer();
  const models = { ...MODELS, claude: { ...MODELS.claude, sonnet: { label: 'Sonnet', efforts: ['xhigh', 'high', 'medium', 'low'], defaultEffort: 'high' } } };
  await mount(server, { models });
  fireEvent.click(chipAt(0));
  const slider = () => document.querySelector<HTMLElement>('.rt-picker .eslider');
  await waitFor(() => expect(slider()).not.toBeNull());
  const bars = [...slider()!.children] as HTMLElement[];
  expect(bars).toHaveLength(4);
  const heights = bars.map(bar => Number.parseInt(bar.style.getPropertyValue('--h'), 10));
  expect(heights).toEqual([...heights].sort((a, b) => a - b));
  // 今の段（この難しさの既定の low）は左端。左端だけ塗り、既定の点もそこに付く（強い順のまま描くと 4 本とも塗られて、点は右端に付いていた）
  expect(bars.map(bar => bar.classList.contains('on'))).toEqual([true, false, false, false]);
  expect(bars.map(bar => bar.classList.contains('def'))).toEqual([true, false, false, false]);
  expect(slider()!.getAttribute('aria-valuetext')).toBe('low');
  fireEvent.keyDown(slider()!, { key: 'End' });
  await waitFor(() => expect(server.stored.efforts.t1['claude:sonnet']).toBe('xhigh'));
});

test('a model without adjustable levels offers no slider', async () => {
  const server = createServer();
  await mount(server);
  fireEvent.click(chipAt(2));
  await waitFor(() => expect(document.querySelector('.rt-picker')?.textContent).toContain('composer.effort.none'));
  expect(document.querySelector('.rt-picker .eslider')).toBeNull();
});

// ---- 並べ替え

test('the handle names its menu, stays disabled for a single candidate, and is enabled for several', async () => {
  const server = createServer({ settings: { tiers: { t1: ['claude:sonnet'], t2: ['claude:opus'] } } });
  await mount(server);
  expect(grip('claude:sonnet').disabled).toBe(true);
  cleanup();
  const several = createServer();
  await mount(several);
  const handle = grip('claude:sonnet');
  expect(handle.disabled).toBe(false);
  expect(handle.getAttribute('aria-haspopup')).toBe('menu');
  expect(handle.getAttribute('aria-label')).toBe('common.reorder.label');
  expect(handle.getAttribute('aria-description')).toBe('common.reorder.help');
});

test('keys move one candidate, skip the edges, keep focus on the moved handle, and send null when the default order returns', async () => {
  const server = createServer();
  await mount(server);
  fireEvent.keyDown(grip('claude:sonnet'), { key: 'ArrowUp' });
  fireEvent.keyDown(grip('claude:sonnet'), { key: 'Home' });
  fireEvent.keyDown(grip('claude:haiku'), { key: 'ArrowDown' });
  fireEvent.keyDown(grip('claude:haiku'), { key: 'End' });
  fireEvent.keyDown(grip('claude:haiku'), { key: 'Home', ctrlKey: true });
  await tick();
  expect(server.sent).toEqual([]);
  fireEvent.keyDown(grip('claude:haiku'), { key: 'Home' });
  await waitFor(() => expect(server.sent).toEqual([{ tiers: { t1: ['claude:haiku', 'claude:sonnet', 'codex:gpt-6'] } }]));
  await waitFor(() => expect(order()).toEqual(['claude:haiku', 'claude:sonnet', 'codex:gpt-6']));
  await waitFor(() => expect(document.activeElement).toBe(grip('claude:haiku')));
  fireEvent.keyDown(grip('claude:haiku'), { key: 'End' });
  await waitFor(() => expect(server.sent.at(-1)).toEqual({ tiers: null }));
  await waitFor(() => expect(order()).toEqual(DEFAULTS.tiers.t1));
  expect(document.querySelector('.visually-hidden[role="status"]')).not.toBeNull();
});

test('the move menu offers first, up, down and last, disables what the position cannot do, and moves by click', async () => {
  const server = createServer();
  const { showMenu } = await mount(server);
  fireEvent.click(grip('claude:sonnet'));
  expect(menuItems(showMenu).map(item => item.disabled)).toEqual([true, true, false, false]);
  fireEvent.click(grip('claude:haiku'));
  expect(menuItems(showMenu).map(item => item.disabled)).toEqual([false, false, true, true]);
  fireEvent.click(grip('codex:gpt-6'));
  const items = menuItems(showMenu);
  expect(items.map(item => item.label)).toEqual(['common.reorder.first', 'common.reorder.up', 'common.reorder.down', 'common.reorder.last']);
  expect(items.map(item => item.disabled)).toEqual([false, false, false, false]);
  act(() => items[3].onClick());
  await waitFor(() => expect(order()).toEqual(['claude:sonnet', 'claude:haiku', 'codex:gpt-6']));
  expect(server.sent).toEqual([{ tiers: { t1: ['claude:sonnet', 'claude:haiku', 'codex:gpt-6'] } }]);
});

test('the new order shows while the save is in flight, and a following move is not lost when the first reply arrives', async () => {
  const server = createServer();
  let release!: () => void;
  server.heldSave = new Promise<void>(resolve => { release = resolve; });
  await mount(server);
  fireEvent.keyDown(grip('claude:haiku'), { key: 'Home' });
  await waitFor(() => expect(order()).toEqual(['claude:haiku', 'claude:sonnet', 'codex:gpt-6']));
  fireEvent.keyDown(grip('codex:gpt-6'), { key: 'Home' });
  await waitFor(() => expect(order()).toEqual(['codex:gpt-6', 'claude:haiku', 'claude:sonnet']));
  expect(server.stored.tiers.t1).toEqual(DEFAULTS.tiers.t1);
  server.heldSave = null;
  release();
  await waitFor(() => expect(server.stored.tiers.t1).toEqual(['codex:gpt-6', 'claude:haiku', 'claude:sonnet']));
  await tick();
  expect(order()).toEqual(['codex:gpt-6', 'claude:haiku', 'claude:sonnet']);
});

test('a failed reorder goes back to the saved order and shows the failure', async () => {
  const server = createServer();
  server.failSave = true;
  await mount(server);
  fireEvent.keyDown(grip('claude:haiku'), { key: 'Home' });
  await screen.findByText('routing.settings.saveFailed');
  await waitFor(() => expect(order()).toEqual(DEFAULTS.tiers.t1));
  expect(server.stored.tiers).toEqual(DEFAULTS.tiers);
  // 失敗は読み直して食い違いを確かめる（拒まれたのではなく届かなかったかもしれない）
  expect(server.request.mock.calls.filter(([command]) => command === 'delegationRouting').length).toBeGreaterThan(1);
});

test('removing a candidate sends the shortened level', async () => {
  const server = createServer();
  await mount(server);
  const row = document.querySelector('.rt-cand-row[data-candidate="codex:gpt-6"]')!;
  fireEvent.click(row.querySelector('.rt-move')!);
  await waitFor(() => expect(server.sent).toEqual([{ tiers: { t1: ['claude:sonnet', 'claude:haiku'] } }]));
  await waitFor(() => expect(order()).toEqual(['claude:sonnet', 'claude:haiku']));
});

// ---- アカウントの候補と警告

test('an account candidate shows its account, and a missing token offers re-login for that account', async () => {
  const server = createServer({
    settings: { tiers: { t1: ['claude@work:sonnet'], t2: ['claude:opus'] } },
    accounts: { claude: [{ account: '', ready: true }, { account: 'work', name: 'Work', ready: false }] },
    candidates: [
      candidateState('claude@work:sonnet', { usable: false, reason: 'unavailable', detail: 'no_token' }),
      candidateState('claude:opus'),
    ],
  });
  const { openAccount } = await mount(server);
  expect(chipAt(0).querySelector('.mn')!.textContent).toContain('Work');
  expect(document.querySelector('.rt-cand-row')!.classList.contains('off')).toBe(true);
  const relogin = document.querySelector<HTMLButtonElement>('.rt-relogin')!;
  expect(relogin.getAttribute('aria-label')).toBe('routing.settings.reloginLabel');
  fireEvent.click(relogin);
  expect(openAccount).toHaveBeenCalledWith('claude', 'work');
});

test('the screen warns when delegation is on without a key, and without a usable candidate; off hides both', async () => {
  const server = createServer({
    key: { hasKey: false, via: null, keyRef: null, plus: null },
    candidates: Object.values(DEFAULTS.tiers).flat().map(id => candidateState(id, { usable: false, reason: 'unavailable' })),
  });
  await mount(server);
  expect(screen.getByText(/routing\.settings\.effective\.noKey/)).toBeTruthy();
  expect(screen.getByText(/routing\.settings\.effective\.noCandidates/)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'apiKeys.delegation.selectKey', description: '' } as any)).toBeTruthy();
  fireEvent.click(switchOf());
  await waitFor(() => expect(switchOf().getAttribute('aria-checked')).toBe('false'));
  expect(screen.queryByText(/routing\.settings\.effective\.noKey/)).toBeNull();
  expect(screen.queryByText(/routing\.settings\.effective\.noCandidates/)).toBeNull();
});

test('a usable candidate and a key leave the screen without warnings', async () => {
  await mount(createServer());
  expect(document.querySelector('.rt-eff')).toBeNull();
});

// ---- 判断モデル

test('picking another judge model shows it at once, sends null for the default, and sends none for none', async () => {
  const server = createServer({ settings: { judge: 'judge-b' } });
  let release!: () => void;
  server.heldSave = new Promise<void>(resolve => { release = resolve; });
  const { showMenu } = await mount(server);
  expect(judgeButton().textContent).toBe('judge-b');
  fireEvent.click(judgeButton());
  expect(judgeButton().getAttribute('aria-expanded')).toBe('true');
  const items = menuItems(showMenu);
  expect(items.filter(item => item.label).map(item => [item.label, Boolean(item.checked)])).toEqual([
    ['judge-a', false], ['judge-b', true], ['routing.settings.judgeNone', false],
  ]);
  act(() => items[0].onClick());
  await waitFor(() => expect(judgeButton().textContent).toBe('judge-a'));
  expect(server.stored.judge).toBe('judge-b');
  server.heldSave = null;
  release();
  await waitFor(() => expect(server.stored.judge).toBe('judge-a'));
  expect(server.sent).toEqual([{ judge: null }]);
  fireEvent.click(judgeButton());
  act(() => menuItems(showMenu).find(item => item.label === 'routing.settings.judgeNone')!.onClick());
  await waitFor(() => expect(server.sent.at(-1)).toEqual({ judge: 'none' }));
  await waitFor(() => expect(judgeButton().textContent).toBe('routing.settings.judgeNone'));
});

test('a failed judge change goes back to the previous model and shows the failure', async () => {
  const server = createServer({ settings: { judge: 'judge-b' } });
  server.failSave = true;
  const { showMenu } = await mount(server);
  fireEvent.click(judgeButton());
  act(() => menuItems(showMenu)[0].onClick());
  await screen.findByText('routing.settings.saveFailed');
  expect(judgeButton().textContent).toBe('judge-b');
});

// ---- 読み込みの状態

test('before the first read the screen holds the place and shows no false OFF switch', async () => {
  const server = createServer();
  let release!: () => void;
  server.heldRead = new Promise<void>(resolve => { release = resolve; });
  await mount(server, { waitLoaded: false });
  expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
  expect(screen.queryByRole('switch')).toBeNull();
  expect(document.querySelector('.rt-advanced')).toBeNull();
  server.heldRead = null;
  release();
  const loaded = await screen.findByRole('switch', { name: 'routing.settings.enable' });
  expect(loaded.getAttribute('aria-checked')).toBe('true');
  expect(document.querySelector('[aria-busy="true"]')).toBeNull();
});

test('a failed first read shows the reason and a retry that loads the screen', async () => {
  const server = createServer();
  server.failRead = 1;
  await mount(server, { waitLoaded: false });
  await screen.findByText(/routing\.settings\.loadFailed/);
  expect(screen.queryByRole('switch')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'routing.settings.retry' }));
  expect((await screen.findByRole('switch', { name: 'routing.settings.enable' })).getAttribute('aria-checked')).toBe('true');
  expect(screen.queryByText(/routing\.settings\.loadFailed/)).toBeNull();
});

test('a refresh after the first read keeps the shown value while it waits', async () => {
  const server = createServer();
  const view = await mount(server);
  let release!: () => void;
  server.heldRead = new Promise<void>(resolve => { release = resolve; });
  const refresh = document.querySelector<HTMLButtonElement>('.rt-refresh')!;
  fireEvent.click(refresh);
  await waitFor(() => expect(document.querySelector<HTMLButtonElement>('.rt-refresh')!.querySelector('svg.rm-spin')).not.toBeNull());
  expect(document.querySelector<HTMLButtonElement>('.rt-refresh')!.textContent).toBe('');
  expect(document.querySelector<HTMLButtonElement>('.rt-refresh')!.getAttribute('aria-label')).toBe('routing.settings.refresh');
  expect(switchOf().getAttribute('aria-checked')).toBe('true');
  expect(view.container.firstElementChild!.getAttribute('aria-busy')).toBe('false');
  expect(document.querySelector<HTMLButtonElement>('.rt-refresh')!.getAttribute('aria-busy')).toBe('true');
  server.heldRead = null;
  release();
  await waitFor(() => expect(document.querySelector<HTMLButtonElement>('.rt-refresh')!.textContent).toBe('routing.settings.refresh'));
  view.unmount();
  expect(view.unsubscribe).toHaveBeenCalledOnce();
});

// ---- キーの選択

test('choosing Pleiad Plus while the registration form is open closes the form and moves the mark', async () => {
  const server = createServer({ key: { hasKey: false, via: null, keyRef: null, plus: PLUS } });
  await mount(server);
  const plusRow = () => document.querySelector<HTMLElement>('.rm-opt[data-fk="plus"]')!;
  await waitFor(() => expect(document.querySelector('.ak-selbtn')).not.toBeNull());
  fireEvent.click(document.querySelector('.ak-selbtn')!);
  const register = [...document.querySelectorAll<HTMLElement>('.ak-pop .li')].at(-1)!;
  expect(register.textContent).toContain('apiKeys.select.register');
  fireEvent.click(register);
  const form = await waitFor(() => {
    const found = document.querySelector('.rt-key-form');
    expect(found).not.toBeNull();
    return found!;
  });
  form.querySelector('input')!.focus();
  expect(plusRow().getAttribute('aria-checked')).toBe('false');
  fireEvent.click(plusRow());
  await waitFor(() => expect(server.keyUses).toEqual([{ use: 'judge:routing', id: 'plus' }]));
  await waitFor(() => expect(document.querySelector('.rt-key-form')).toBeNull());
  await waitFor(() => expect(plusRow().getAttribute('aria-checked')).toBe('true'));
});

// ---- つなぎ込み

function mountFrame() {
  const outlets = Object.fromEntries(['rail', 'header', 'list', 'body', 'settingsNav', 'settingsHeader', 'settingsBody']
    .map(name => [name, document.body.appendChild(document.createElement('div'))]));
  const store = createUiStore();
  mountAppFrame(document.body.appendChild(document.createElement('div')), store, {
    outlets, translate: t, onNavigate: vi.fn(), onListChange: vi.fn(), onExternal: vi.fn(), subscribeLanguage: () => () => {},
  } as any);
  return store;
}

test('registering the desktop settings hands the scope source to the frame, so the band reads and writes through it', async () => {
  const store = mountFrame();
  const scope = { invoke: vi.fn(async () => ({ value: {} })) };
  const server = createServer();
  const delegation = { operations: createDelegationPageOperations({ request: server.request, subscribe: () => () => {} }) };
  registerDesktopSettings({ delegation: delegation as any, scope } as any);
  expect(store.getState().frame.settingsScope).toBe(scope);
  expect(store.getState().frame.settings.map(item => item.id)).toContain('delegation');
});

test('registering without a scope source leaves the frame without one', async () => {
  const store = mountFrame();
  const server = createServer();
  const delegation = { operations: createDelegationPageOperations({ request: server.request, subscribe: () => () => {} }) };
  registerDesktopSettings({ delegation: delegation as any } as any);
  expect(store.getState().frame.settingsScope).toBeUndefined();
});

test('another host registers only its own settings, hides the rest, and names the host scope after it (WSL)', async () => {
  const store = mountFrame();
  const server = createServer();
  const delegation = { operations: createDelegationPageOperations({ request: server.request, subscribe: () => () => {} }) };
  const scope = { invoke: vi.fn(async () => ({ value: {} })) };
  const remove = registerDesktopSettings({ delegation: delegation as any, scope } as any, { only: true });
  const settings = store.getState().frame.settings;
  expect(settings.find(item => item.id === 'delegation')?.visible).not.toBe(false);
  // 口の無い固定の行（見た目・通知・ホストと端末…）は隠した項目として登録される
  for (const id of ['appearance', 'notify', 'remote', 'updates', 'setup']) expect(settings.find(item => item.id === id)?.visible).toBe(false);
  remove();
  expect(store.getState().frame.settings).toEqual([]);
  expect(store.getState().frame.settingsScope).toBeUndefined();

  const choose = vi.fn();
  setSettingsHost({ hosts: [{ id: '', name: 'This PC' }, { id: 'wsl', name: 'Ubuntu' }], current: 'wsl', choose });
  expect(scopeLabel('host')).toBe('Ubuntu');
  const view = render(<SettingsNavigation route={{ area: 'settings', path: ['delegation'] }} settings={[]} plus={{ available: false, connected: false, email: '', operator: false }}
    settingsHost={store.getState().frame.settingsHost} translate={t as any} onNavigate={vi.fn()} />);
  const nav = within(view.container);
  expect(nav.getByRole('button', { name: 'Ubuntu' }).getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(nav.getByRole('button', { name: 'This PC' }));
  expect(choose).toHaveBeenCalledWith('');
  setSettingsHost(undefined);
  expect(scopeLabel('host')).not.toBe('Ubuntu');
});
