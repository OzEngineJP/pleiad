// @vitest-environment jsdom
import { t } from '../../web/i18n.mjs';
import { fireEvent } from '@testing-library/react';
import { botConsent } from './remote-bot-enablement';
import { creationCloud } from '../lib/creation-cloud.mjs';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { MemoryOrganizer } from '../../web/ui/channels/MemoryOrganizer';
import { createBotPage } from '../../web/ui/channels/BotPage';
import { createDeleteConfirmation } from '../../web/ui/channels/BotDeleteDialog';
import { createChannelPosts } from '../../web/ui/channels/ChannelPosts';
import { createRoutineSheet } from '../../web/channels/routine-sheet.mjs';
import { createStoppedCloudAccess } from '../../web/stopped-cloud-read.mjs';
import { createSidebar } from '../../web/channels/sidebar.mjs';
import { createFeed } from '../../web/channels/feed.mjs';
import { openRoutineDialog } from '../../web/ui/channels/RoutineDialog';
import { watchCurrentWorkspace } from '../../web/current-workspace.mjs';
import { workspaceHostsFromPlus } from '../../web/workspace-hosts.mjs';
import { createHostMemoryPageOperations } from '../../web/ui/data/memory-page-settings.mjs';
import { createBotEnablement } from '../../web/bot-enablement.mjs';
import { ownHostIdOrNull, setOwnHostSource } from '../../web/host-ref.mjs';
import { createHostAgents } from '../../web/host-agents.mjs';

vi.mock('../../web/plus-host-transport.mjs', () => ({ createPlusHostTransport: () => ({}) }));

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function showModal() { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function close() { this.removeAttribute('open'); };
  }
});

// 個別の bot ページ（U-3-3）。公開・記憶の自動整理は bot ごとの設定として、このページが持つ。
// 画面全体の打鍵は tests/browser/bot-model-pick.mjs（実ブラウザー）。ここは取り付けと保存の入口だけ見る
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;

type Loose = Record<string, any>;
const bot = (extra: Loose = {}): Loose => ({
  id: 'b1', name: 'Manager', backend: 'fake', mode: 'default', folders: [{ path: '/work', access: 'rw' }],
  memory: { autoLearn: false }, published: false, ...extra,
});

// 自分のホストは実 id で扱う（'local' は id ではない）
const STUDIO = 'studio'.padEnd(26, 'z');
const PRIVATE_PC = 'private'.padEnd(26, 'z');
const CLOUD = 'cloud'.padEnd(26, 'z');
const OWN = 'hostownzzzzzzzzzzzzl56od73';
const previousOwn = ownHostIdOrNull();
let view: HTMLElement;
let body: HTMLElement;
beforeEach(() => {
  setOwnHostSource(() => OWN);
  view = document.createElement('div');
  view.id = 'channelsView';
  const top = document.createElement('div');
  top.className = 'top';
  body = document.createElement('div');
  body.id = 'channelsBody';
  view.append(top, body);
  document.body.append(view);
});
afterEach(() => { view.remove(); vi.restoreAllMocks(); setOwnHostSource(() => previousOwn ?? ''); });

function fakeHost(current: Loose) {
  const calls: Array<[string, Loose]> = [];
  const invoke = vi.fn(async (op: string, args: Loose = {}) => {
    calls.push([op, args]);
    if (op === 'bots.get') return current;
    if (op === 'bots.update') return { ...current, ...args, memory: { ...current.memory, ...args.memory } };
    if (op === 'bots.routing') {
      if (current.routing) return current.routing;
      const empty = { levels: {}, tiers: {}, efforts: {}, table: {}, avoidPercent: 90 };
      return { settings: empty, defaults: { ...empty, table: {} }, candidates: [], accounts: [], endpoints: [], conversationEfforts: {}, placeholder: '' };
    }
    if (op === 'channels.list' || op === 'bots.list') return [];
    return {};
  });
  const host: Loose = {
    invoke, state: { backends: [{ id: 'fake', label: 'Fake' }], sessions: [] }, navigate: vi.fn(),
    listFolders: vi.fn(async () => ({ entries: [] })), loadModes: vi.fn(async () => ({ default: { label: 'Default', scope: 'folders' }, bypass: { label: 'Bypass', scope: 'full' } })), loadModels: vi.fn(async () => ({})),
    routing: { loadEfforts: vi.fn(async () => ({})) }, conn: { load: vi.fn(async () => {}), accounts: () => [], endpointView: () => null },
    botEnablement: null, background: null, todo: null, showMenu: vi.fn(), openRoutine: vi.fn(), openSession: vi.fn(),
    memoryOps: {
      readEnabled: vi.fn(async () => true),
      readStatus: vi.fn(async () => current.memoryStatus ?? { enabled: false }),
      readChanges: vi.fn(async () => []),
      retry: vi.fn(async () => {}),
      undo: vi.fn(async () => ({})),
      subscribe: vi.fn(() => () => {}),
    },
  };
  return { host, calls };
}

test('停止中の bot 設定は接続が必要な詳細を要求せず停止を示す', async () => {
  const { host, calls } = fakeHost(bot());
  host.items = { current: () => true, workspaceId: () => null, list: () => [bot()] };
  host.hostStateOf = () => 'cloud-stopped';
  const page = createBotPage(createRoot, host, {
    body, getTop: () => view.querySelector<HTMLElement>('.top'), getChannelsView: () => view,
  });
  try {
    page.show({ kind: 'bot', id: 'b1' });
    await vi.waitFor(() => expect(body.querySelector('.bp-gone')?.textContent).toBe(t('composer.place.cloudWake')));
    expect(calls.some(([op]) => op === 'bots.get')).toBe(false);
  } finally { page.dispose(); }
});

async function opened(current: Loose) {
  const { host, calls } = fakeHost(current);
  const page = createBotPage(createRoot, host, {
    body,
    getTop: () => view.querySelector<HTMLElement>('.top'),
    getChannelsView: () => view,
  });
  page.show({ kind: 'bot', id: current.id });
  await vi.waitFor(() => expect(view.querySelector<HTMLInputElement>('#botName')?.value).toBe(current.name));
  return { page, host, calls };
}

function submitNewBot(method: string) {
  const next = () => body.querySelector<HTMLButtonElement>('.bp-ob-actions .btn-primary')!;
  const name = body.querySelector<HTMLInputElement>('#botObName')!;
  fireEvent.change(name, { target: { value: 'Owl' } });
  if (method === 'Enter') fireEvent.keyDown(name, { key: 'Enter' });
  else fireEvent.click(next());
  expect(body.querySelector('.bp-ob-step .bp-swatches')).not.toBeNull();

  fireEvent.click(next());
  const persona = '落ち着いた口調で、結論から短く。';
  fireEvent.change(body.querySelector('#botObPersona')!, { target: { value: persona } });
  fireEvent.click(body.querySelector('.bp-create')!);
  return { name: 'Owl', persona };
}

test.each(['personal', 'organization'])('bot creation waits for the stopped %s cloud once', async kind => {
  const cloud = creationCloud(kind);
  const { host } = fakeHost(bot());
  Object.assign(host, cloud.host);
  const page = createBotPage(createRoot, host, { body, getTop: () => view.querySelector<HTMLElement>('.top'), getChannelsView: () => view });
  try {
    page.show({ kind: 'bot', id: 'new' });
    await vi.waitFor(() => expect(body.querySelector('#botObName')).not.toBeNull());
    expect(cloud.events).toEqual([]);
    submitNewBot('click');
    await vi.waitFor(() => expect(cloud.events).toEqual(['wake']));
    cloud.ready();
    await vi.waitFor(() => expect(cloud.events).toEqual(['wake', 'ready', 'bots.enabled', 'bots.create']));
  } finally {
    page.dispose();
    cloud.dispose();
  }
});

test.each(['click', 'Enter'])('bot creation advances with %s and saves the entered persona', async method => {
  const { host } = fakeHost(bot());
  const page = createBotPage(createRoot, host, {
    body, getTop: () => view.querySelector<HTMLElement>('.top'), getChannelsView: () => view,
  });
  try {
    page.show({ kind: 'bot', id: 'new' });
    await vi.waitFor(() => expect(body.querySelector('#botObName')).not.toBeNull());
    const input = submitNewBot(method);
    await vi.waitFor(() => expect(host.invoke).toHaveBeenCalledWith('bots.create', expect.objectContaining(input)));
  } finally {
    page.dispose();
  }
});

// 辞書は vitest の中では読まれないので、画面の文言は鍵のまま出る。鍵と構造で見る
function routingFixture() {
  const models = ['fake:a', 'fake:b'];
  const settings = { levels: [{ id: 't1', name: 'Main' }], tiers: { t1: models }, efforts: {}, table: {} };
  const routing = {
    version: '1', settings, defaults: settings, accounts: {}, endpoints: {}, conversationEfforts: {},
    candidates: models.map(candidate => ({ candidate, backend: 'fake', model: candidate.slice(5), usable: true })),
  };
  return { routing, settings };
}

test.each([false, true])('名前の保存中にモデルを変える（別画面の変更あり=%s）', async changed => {
  const { routing, settings } = routingFixture();
  const current = bot({ routing });
  const { page, host } = await opened(current);
  try {
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    const invoke = host.invoke.getMockImplementation();
    const saved = vi.fn();
    host.notify = vi.fn();
    host.invoke.mockImplementation(async (op: string, args: Loose) => {
      if (op === 'bots.update') {
        await waiting;
        current.routing = { ...routing, version: '2', settings: structuredClone(settings) };
        if (changed) current.routing.settings.efforts = { t1: { 'fake:b': 'high' } };
        return bot({ name: 'Owl', updatedAt: 2 });
      }
      if (op === 'bots.setRouting') {
        if (args.version !== current.routing.version) throw Object.assign(new Error('stale'), { code: 'STALE_SETTINGS' });
        current.routing = { ...current.routing, version: '3', settings: args.settings };
        saved(args.settings.tiers.t1);
        return { ...current, routingVersion: '3' };
      }
      return invoke(op, args);
    });
    const name = view.querySelector('#botName')!;
    fireEvent.change(name, { target: { value: 'Owl' } });
    fireEvent.blur(name);
    await vi.waitFor(() => expect(host.invoke).toHaveBeenCalledWith('bots.update', expect.anything()));
    fireEvent.click(body.querySelector('.rt-cand-actions .rt-move')!);
    release();
    await vi.waitFor(() => expect(saved.mock.calls.length + host.notify.mock.calls.length).toBe(1));
    if (changed) expect(host.notify).toHaveBeenCalledWith('stale');
    else expect(saved).toHaveBeenCalledWith(['fake:b']);
  } finally { page.dispose(); }
});

test('saving the bot name advances the version used by the next routing change', async () => {
  const { routing, settings } = routingFixture();
  const current = bot({ routing });
  const { page, host } = await opened(current);
  try {
    const name = view.querySelector('#botName')!;
    const efforts = { t1: { 'fake:b': 'high' } };
    current.routing = { ...routing, version: '2', settings: { ...settings, efforts } };
    host.invoke.mockResolvedValueOnce(bot({ name: 'Owl', updatedAt: 2 }));
    fireEvent.change(name, { target: { value: 'Owl' } });
    fireEvent.blur(name);
    await vi.waitFor(() => expect(host.invoke).toHaveBeenCalledWith('bots.update', expect.objectContaining({ name: 'Owl' })));
    fireEvent.click(body.querySelector('.rt-cand-actions .rt-move')!);
    await vi.waitFor(() => expect(host.invoke).toHaveBeenCalledWith('bots.setRouting', expect.objectContaining({ version: '2', settings: expect.objectContaining({ efforts }) })));
  } finally { page.dispose(); }
});

test('the bot page mounts into the body and hides again', async () => {
  const { page } = await opened(bot());
  expect(body.querySelector('#botView')).not.toBeNull();
  page.hide();
  page.dispose();
});

test('a failed PC-wide organization shows its line and the retry button under the memory list', async () => {
  const { host, page } = await opened(bot({ memoryStatus: { enabled: true, failure: 'organizer' } }));
  await vi.waitFor(() => expect(body.querySelector('.mem-status')?.textContent).toContain('settings.memory.status.organizeFailed'));
  const retry = Array.from(body.querySelectorAll<HTMLButtonElement>('.mem-actions button')).find(button => button.textContent === 'settings.memory.act.retry');
  expect(retry).toBeDefined();
  retry!.click();
  await vi.waitFor(() => expect((host.memoryOps as Loose).retry).toHaveBeenCalledTimes(1));
  page.dispose();
});

test('only a memory learned on another host names that host on its origin line', async () => {
  const { host } = fakeHost(bot());
  host.ownHostId = () => OWN;
  host.remoteHosts = () => ({ [STUDIO]: { name: 'Windows PC', online: true } });
  const base = host.invoke;
  const entry = (id: string, extra: Loose = {}) => ({ id, layer: 'b1', text: id, sources: [], at: 1, updatedAt: 1, by: { kind: 'bot', botId: 'b1' }, use: 'rule', ...extra });
  host.invoke = vi.fn(async (op: string, args: Loose) => (op === 'memory.list'
    ? [entry('here'), entry('there', { otherHost: { id: STUDIO, name: 'Windows PC' } })]
    : base(op, args)));
  const page = createBotPage(createRoot, host, {
    body, getTop: () => view.querySelector<HTMLElement>('.top'), getChannelsView: () => view,
  });
  page.show({ kind: 'bot', id: 'b1' });
  await vi.waitFor(() => expect(body.querySelectorAll('.mem-origin')).toHaveLength(2));
  const origins = Array.from(body.querySelectorAll('.mem-origin'), node => node.textContent);
  const source = t('channels:memory.source.none');
  expect(origins).toEqual([source, `${t('channels:memory.learnedOn', { name: 'Windows PC' })} · ${source}`]);
  page.dispose();
});

// ほかのホストの口の身代わり。画面は本物の createHostMemoryPageOperations を通して、この口へ送る
function studioLink({ waiting = false, state = 'ready', missing = [] as string[] } = {}) {
  const sent: Array<[string, Loose]> = [];
  const listeners = new Set<() => void>();
  const link = {
    state,
    reason: undefined as string | undefined,
    request: vi.fn(async (op: string, args: Loose = {}) => {
      if (link.state !== 'ready') throw Object.assign(new Error(link.state), { state: link.state });
      sent.push([op, args]);
      if (missing.includes(op)) throw Object.assign(new Error('unknown op'), { state: 'error', code: 'NOT_FOUND' });
      if (op === 'bots.enabled') return { value: true };
      if (op === 'memory.learnStatus') return { enabled: true, running: false,
        failure: waiting ? null : { count: 1 }, limitWait: waiting ? { count: 1, retryAt: Date.now() } : null };
      if (op === 'memory.lastChanges') return [{ id: 'm1', rev: 2, runId: 'r1', type: 'tier', canUndo: true, reason: 'organizer',
        before: { text: 'before' }, after: { text: 'after' } }];
      if (op === 'memory.sortUndo') return { restored: 1 };
      return {};
    }),
    command: vi.fn(async () => ({})),
    subscribe: () => () => {},
    onState: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); },
    change(next: string) { link.state = next; for (const listener of listeners) listener(); },
    sent,
    ops: () => sent.map(([op]) => op),
  };
  return link;
}

async function openedOnStudio(link: ReturnType<typeof studioLink>) {
  const { host } = fakeHost(bot({ id: 'b_remote', name: 'Fox' }));
  const operations = createHostMemoryPageOperations(() => link as any, createBotEnablement, () => link.reason);
  host.memoryOpsFor = vi.fn(() => operations);
  host.openMemory = vi.fn();
  host.loginMemory = vi.fn();
  host.state.auth = new Map([['fake', { supported: true, installed: true, loggedIn: false }]]);
  const page = createBotPage(createRoot, host, {
    body,
    getTop: () => view.querySelector<HTMLElement>('.top'),
    getChannelsView: () => view,
  });
  page.show({ kind: 'bot', id: 'b_remote', hostId: STUDIO });
  await vi.waitFor(() => expect(view.querySelector<HTMLInputElement>('#botName')?.value).toBe('Fox'));
  return { host, page };
}

const memoryButton = (key: string) => Array.from(body.querySelectorAll<HTMLButtonElement>('.bp-memory button'))
  .find(button => button.textContent === key);
const openChanges = () => {
  const details = body.querySelector<HTMLDetailsElement>('.bp-memory details')!;
  details.open = true;
  details.dispatchEvent(new Event('toggle'));
};
const expectLocalUntouched = (host: Loose) => {
  for (const name of ['readEnabled', 'readStatus', 'readChanges', 'retry', 'undo'])
    expect(host.memoryOps[name]).not.toHaveBeenCalled();
  expect(host.invoke.mock.calls.filter(([op]: [string]) => op.startsWith('memory.learn') || op === 'memory.sortUndo')).toEqual([]);
};

test('the displayed retry time updates once after each deadline', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 0, 1, 12));
  const root = createRoot(body);
  const link = studioLink();
  const operations = createHostMemoryPageOperations(() => link as any, createBotEnablement);
  const times = [1, 2, 2].map(minutes => Date.now() + minutes * 60_000);
  const readStatus = vi.fn(async () => ({ enabled: true, limitWait: { count: 1, retryAt: times.shift() } }));
  try {
    root.render(<MemoryOrganizer host={{}} operations={{ ...operations, readStatus }} remote
      t={(key, params) => String(params?.at ?? key)} />);
    await vi.waitFor(() => expect(body.textContent).toContain('12:01'));
    await vi.advanceTimersByTimeAsync(59_000);
    expect(readStatus).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.waitFor(() => expect(body.textContent).toContain('12:02'));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(readStatus).toHaveBeenCalledTimes(3);
  } finally {
    root.unmount();
    vi.useRealTimers();
  }
});

test('partial usage limits show the wait and allow retry', async () => {
  const link = studioLink({ waiting: true });
  const { page } = await openedOnStudio(link);
  await vi.waitFor(() => expect(body.querySelector('.bp-memory .mem-status:not([hidden])')?.textContent)
    .toContain('settings.memory.status.limitWait'));
  const retry = memoryButton('settings.memory.act.retry')!;
  expect(retry.closest('.mem-actions')?.hasAttribute('hidden')).toBe(false);
  retry.click();
  await vi.waitFor(() => expect(link.ops()).toContain('memory.learnNow'));
  page.dispose();
});

test('a remote bot page reads, retries and undoes on that host, never on this one', async () => {
  const link = studioLink();
  const { host, page } = await openedOnStudio(link);
  await vi.waitFor(() => expect(memoryButton('settings.memory.act.retry')?.disabled).toBe(false));
  expect(host.memoryOpsFor).toHaveBeenCalledWith(STUDIO);
  // 手元を開く入口は出さない
  expect(memoryButton('settings.memory.act.login')).toBeUndefined();
  memoryButton('settings.memory.act.retry')!.click();
  await vi.waitFor(() => expect(link.ops()).toContain('memory.learnNow'));
  openChanges();
  await vi.waitFor(() => expect(memoryButton('settings.memory.changes.undo')?.disabled).toBe(false));
  expect(body.querySelector('.bp-memory')?.textContent).toContain('settings.memory.changes.scopeRemote');
  memoryButton('settings.memory.changes.undo')!.click();
  await vi.waitFor(() => expect(link.sent).toContainEqual(['memory.sortUndo', { change: { id: 'm1', rev: 2, runId: 'r1', type: 'tier' } }]));
  expect(link.ops()).toContain('bots.enabled');
  expectLocalUntouched(host);
  page.dispose();
});

test('an offline host keeps the retry and undo buttons, disabled, and reads again when it is back', async () => {
  const link = studioLink();
  const { host, page } = await openedOnStudio(link);
  await vi.waitFor(() => expect(memoryButton('settings.memory.act.retry')?.disabled).toBe(false));
  openChanges();
  await vi.waitFor(() => expect(memoryButton('settings.memory.changes.undo')).toBeDefined());
  link.change('offline');
  await vi.waitFor(() => expect(memoryButton('settings.memory.act.retry')?.disabled).toBe(true));
  expect(memoryButton('settings.memory.changes.undo')?.disabled).toBe(true);
  expect(body.querySelector('.mem-actions .mem-blocked')?.getAttribute('aria-label')).toBe('composer.place.status.offline');
  link.reason = 'limit';
  link.change('offline');
  await vi.waitFor(() => expect(memoryButton('settings.memory.act.retry')?.title).toBe('app.remoteStop.limit.title'));
  expect(memoryButton('settings.memory.changes.undo')?.title).toBe('app.remoteStop.limit.title');
  expect(body.querySelector('.mem-actions .mem-blocked')?.getAttribute('aria-label')).toBe('app.remoteStop.limit.title');
  link.reason = undefined;
  link.change('ready');
  await vi.waitFor(() => expect(memoryButton('settings.memory.act.retry')?.disabled).toBe(false));
  await vi.waitFor(() => expect(memoryButton('settings.memory.changes.undo')?.disabled).toBe(false));
  expect(body.querySelector('.mem-blocked')).toBeNull();
  expectLocalUntouched(host);
  page.dispose();
});

test('a connecting host shows the spinning arc and disabled buttons without a waiting text', async () => {
  const link = studioLink({ state: 'connecting' });
  const { page } = await openedOnStudio(link);
  await vi.waitFor(() => expect(body.querySelector('.mem-actions .run')).not.toBeNull());
  expect(memoryButton('settings.memory.act.retry')?.disabled).toBe(true);
  expect(memoryButton('settings.memory.changes.undo')?.disabled).toBe(true);
  expect(body.querySelector('.bp-memory')?.textContent).not.toContain('composer.place.status');
  expect(link.sent).toEqual([]);
  page.dispose();
});

test('a host too old to have the operations keeps the buttons, disabled, with the update mark', async () => {
  const link = studioLink({ missing: ['memory.learnStatus', 'memory.lastChanges'] });
  const { host, page } = await openedOnStudio(link);
  await vi.waitFor(() => expect(body.querySelector('.mem-actions .mem-blocked')?.getAttribute('aria-label')).toBe('composer.place.status.updateRequired'));
  expect(memoryButton('settings.memory.act.retry')?.disabled).toBe(true);
  expect(memoryButton('settings.memory.changes.undo')?.disabled).toBe(true);
  expect(body.querySelector('.bp-memory .mem-status')?.textContent).toBe('');
  expectLocalUntouched(host);
  page.dispose();
});

test('a host that has the retry but not the change list disables only the undo', async () => {
  const link = studioLink({ missing: ['memory.lastChanges'] });
  const { page } = await openedOnStudio(link);
  await vi.waitFor(() => expect(memoryButton('settings.memory.act.retry')?.disabled).toBe(false));
  openChanges();
  await vi.waitFor(() => expect(memoryButton('settings.memory.changes.undo')?.disabled).toBe(true));
  expect(memoryButton('settings.memory.act.retry')?.disabled).toBe(false);
  expect(body.querySelector('.bp-memory')?.textContent).not.toContain('settings.memory.changes.empty');
  page.dispose();
});

test('the login button in the memory organizer starts the login for its backend', async () => {
  const { host } = fakeHost(bot({ memoryStatus: { enabled: true, failure: 'organizer' } }));
  host.state.auth = new Map([['fake', { supported: true, installed: true, loggedIn: false }]]);
  host.loginMemory = vi.fn();
  const page = createBotPage(createRoot, host, {
    body,
    getTop: () => view.querySelector<HTMLElement>('.top'),
    getChannelsView: () => view,
  });
  page.show({ kind: 'bot', id: 'b1' });
  await vi.waitFor(() => expect(body.querySelector('.mem-actions')).not.toBeNull());
  const login = Array.from(body.querySelectorAll<HTMLButtonElement>('.mem-actions button')).find(button => button.textContent === 'settings.memory.act.login');
  expect(login).toBeDefined();
  login!.click();
  expect(host.loginMemory).toHaveBeenCalledWith(expect.objectContaining({ id: 'fake' }));
  page.dispose();
});

test('the memory auto-learn switch is saved on the bot, not in the global settings', async () => {
  const { calls, page } = await opened(bot());
  const toggle = body.querySelector<HTMLElement>('#botLearnSwitch');
  expect(toggle).not.toBeNull();
  toggle!.click();
  await vi.waitFor(() => expect(calls.some(([op, args]) => op === 'bots.update' && args.memory && 'autoLearn' in args.memory)).toBe(true));
  expect(calls.some(([op]) => op === 'settings.set')).toBe(false);
  page.dispose();
});

test('the memory auto-learn rows are hidden while bots are turned off, and come back when turned on', async () => {
  const { host } = fakeHost(bot());
  const ops = host.memoryOps as Loose;
  let on = false;
  const refreshers: Array<() => void> = [];
  ops.readEnabled = vi.fn(async () => on);
  ops.subscribe = vi.fn((callback: () => void) => { refreshers.push(callback); return () => {}; });
  const page = createBotPage(createRoot, host, {
    body,
    getTop: () => view.querySelector<HTMLElement>('.top'),
    getChannelsView: () => view,
  });
  page.show({ kind: 'bot', id: 'b1' });
  await vi.waitFor(() => expect(view.querySelector<HTMLInputElement>('#botName')?.value).toBe('Manager'));
  await vi.waitFor(() => expect(body.querySelector('#botLearnSwitch')).toBeNull());
  expect(body.querySelector('#botLearnAt')).toBeNull();
  expect(body.querySelector('#botLearnBackend')).toBeNull();
  on = true;
  refreshers.forEach(refresh => refresh());
  await vi.waitFor(() => expect(body.querySelector('#botLearnSwitch')).not.toBeNull());
  expect(body.querySelector('#botLearnAt')).not.toBeNull();
  page.dispose();
});

test('a bot in a full-scope mode shows all folders and disables the folder controls', async () => {
  const { page } = await opened(bot({ mode: 'bypass', folders: [{ path: '/work', access: 'rw' }] }));
  await vi.waitFor(() => expect(body.querySelector('.bp-folders.all')).not.toBeNull());
  expect(body.textContent).toContain('bot.folders.unlimited');
  page.dispose();
});

test('delete confirmation routes by row hostId even when host.invoke targets another host', async () => {
  const calls: Array<{ op: string; args: Loose }> = [];
  let viewHostId: string | null = STUDIO;
  const invokeBase = vi.fn(async (op: string, args: Loose = {}) => {
    calls.push({ op, args });
    if (op === 'bots.get') return { id: args.botId, name: args.botId, deletion: { conversations: 0, routines: 0 } };
    return {};
  });
  const delHost: Loose = {
    t: (k: string) => k,
    invokeBase,
    invokeOn: (hostId: string | undefined, op: string, args: Loose = {}) => (
      hostId && hostId !== OWN ? invokeBase(op, { ...args, hostId }) : invokeBase(op, args)
    ),
    invoke: (op: string, args: Loose = {}) => (
      viewHostId && viewHostId !== OWN ? invokeBase(op, { ...args, hostId: viewHostId }) : invokeBase(op, args)
    ),
  };
  const delCtrl = createDeleteConfirmation(createRoot, delHost);

  // ほかのホスト（studio）を表示中でも、手元の bot・チャンネル削除は手元（hostId なし）へ送る
  delHost.deleteBot({ id: 'b_local', name: 'Owl', hostId: OWN });
  await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('.bot-delete-confirm button[type="submit"]')?.disabled).toBe(false));
  document.querySelector<HTMLButtonElement>('.bot-delete-confirm button[type="submit"]')!.click();
  await vi.waitFor(() => expect(document.querySelector('.bot-delete-confirm')).toBeNull());
  expect(calls).toEqual([
    { op: 'bots.get', args: { botId: 'b_local' } },
    { op: 'bots.delete', args: { botId: 'b_local' } },
  ]);

  calls.length = 0;
  delHost.deleteChannel({ id: 'c_local', name: 'dev', archivedAt: 1, hostId: OWN });
  await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('.bot-delete-confirm button[type="submit"]')).not.toBeNull());
  document.querySelector<HTMLButtonElement>('.bot-delete-confirm button[type="submit"]')!.click();
  await vi.waitFor(() => expect(document.querySelector('.bot-delete-confirm')).toBeNull());
  expect(calls).toEqual([
    { op: 'channels.deleteChannel', args: { channelId: 'c_local' } },
  ]);

  // 逆に手元を表示中でも、studio の bot・チャンネル削除は studio へ送る
  viewHostId = null;
  calls.length = 0;
  delHost.deleteBot({ id: 'b_remote', name: 'Fox', hostId: STUDIO });
  await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('.bot-delete-confirm button[type="submit"]')?.disabled).toBe(false));
  document.querySelector<HTMLButtonElement>('.bot-delete-confirm button[type="submit"]')!.click();
  await vi.waitFor(() => expect(document.querySelector('.bot-delete-confirm')).toBeNull());
  expect(calls).toEqual([
    { op: 'bots.get', args: { botId: 'b_remote', hostId: STUDIO } },
    { op: 'bots.delete', args: { botId: 'b_remote', hostId: STUDIO } },
  ]);

  calls.length = 0;
  delHost.deleteChannel({ id: 'c_remote', name: 'design', archivedAt: 1, hostId: STUDIO });
  await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('.bot-delete-confirm button[type="submit"]')).not.toBeNull());
  document.querySelector<HTMLButtonElement>('.bot-delete-confirm button[type="submit"]')!.click();
  await vi.waitFor(() => expect(document.querySelector('.bot-delete-confirm')).toBeNull());
  expect(calls).toEqual([
    { op: 'channels.deleteChannel', args: { channelId: 'c_remote', hostId: STUDIO } },
  ]);
  delCtrl.dispose();
});

test('remote bot page passes its hostId when invoking deleteBot', async () => {
  const { host } = fakeHost(bot({ id: 'b_remote', name: 'Fox' }));
  const deleted: Loose[] = [];
  host.deleteBot = vi.fn((record: Loose) => deleted.push(record));
  const page = createBotPage(createRoot, host, {
    body,
    getTop: () => view.querySelector<HTMLElement>('.top'),
    getChannelsView: () => view,
  });
  page.show({ kind: 'bot', id: 'b_remote', hostId: STUDIO });
  await vi.waitFor(() => expect(view.querySelector<HTMLInputElement>('#botName')?.value).toBe('Fox'));
  view.querySelector<HTMLButtonElement>('.bp-more')!.click();
  const menuItems = host.showMenu.mock.calls.at(-1)?.[2] as Loose[];
  menuItems[0].onClick();
  expect(deleted[0]?.hostId).toBe(STUDIO);
  page.dispose();
});

test('remote and local bot pages both show the routine block and publish row', async () => {
  const { host } = fakeHost(bot({ id: 'b1', name: 'Owl' }));
  host.invokeBase = host.invoke;
  const page = createBotPage(createRoot, host, {
    body,
    getTop: () => view.querySelector<HTMLElement>('.top'),
    getChannelsView: () => view,
  });
  const routines = createRoutineSheet(host, { onClose: vi.fn() });

  page.show({ kind: 'bot', id: 'b1' });
  routines.show({ kind: 'bot', id: 'b1' });
  await vi.waitFor(() => expect(view.querySelector<HTMLInputElement>('#botName')?.value).toBe('Owl'));
  await vi.waitFor(() => expect(view.querySelector<HTMLElement>('#botRoutines')?.hidden).toBe(false));
  expect(view.querySelector('.bp-publish')).not.toBeNull();

  page.show({ kind: 'bot', id: 'b_remote', hostId: STUDIO });
  routines.show({ kind: 'bot', id: 'b_remote', hostId: STUDIO });
  await vi.waitFor(() => expect(view.querySelector('.bp-publish')).not.toBeNull());
  await vi.waitFor(() => expect(view.querySelector<HTMLElement>('#botRoutines')?.hidden).toBe(false));

  page.show({ kind: 'bot', id: 'b1' });
  routines.show({ kind: 'bot', id: 'b1' });
  await vi.waitFor(() => expect(view.querySelector('.bp-publish')).not.toBeNull());
  expect(view.querySelector<HTMLElement>('#botRoutines')?.hidden).toBe(false);

  routines.hide();
  page.dispose();
});

// 流れの入力欄（createThreadComposer）の代わり。見出しの試験なので、使われる所だけ形を合わせて残りは何もしない
function stubComposer() {
  const form = document.createElement('form');
  const cbox = document.createElement('div');
  cbox.className = 'cbox';
  form.append(cbox);
  const base: Loose = {
    el: form,
    input: document.createElement('textarea'),
    composer: { els: { cbox } },
    input: document.createElement('textarea'),
    work: { usageChip: document.createElement('span'), wrap: document.createElement('div') },
    nextActions: { load: () => {}, refresh: () => {} },
  };
  return new Proxy(base, { get: (o, k) => (k in o ? o[k as string] : () => {}) });
}

test('停止中の Channels タブで bot の既存の投稿を起動なしで表示する', async () => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  });
  const cloud = creationCloud('organization');
  view.querySelector('.top')!.append(Object.assign(document.createElement('span'), { id: 'channelsPageTitle' }));
  view.append(Object.assign(document.createElement('div'), { id: 'channelsSide' }));
  const access = createStoppedCloudAccess({ read: async (_id: string, kind: string, args: Loose) => {
    if (kind === 'lists') return { state: 'ready', sessions: [], bots: [bot()],
      channels: [{ id: 'dm', kind: 'dm', botId: 'b1' }] };
    if (kind !== 'channel' || args.channelId !== 'dm') throw new Error('unexpected history');
    return { state: 'ready', total: 1, posts: [{ id: 'p1', channelId: 'dm', threadId: null,
      author: { kind: 'bot', botId: 'b1' }, at: 1000, text: 'Existing bot message' }] };
  } });
  const host: Loose = {
    ...cloud.host, state: { sessions: [], backends: [] }, loadModes: async () => ({}),
    renderAssistantMarkdown: (text: string) => text, projectTool: { attachmentControl() {} },
    side: { setDirectory() {}, refreshChannelExtras() {} },
    invokeOn: (id: string, op: string, args: Loose) => access.request(id, op, args),
    invoke: (op: string, args: Loose) => access.request(cloud.host.ownHostId(), op, args),
    createThreadComposer: () => stubComposer(),
    createChannelPosts: (el: HTMLElement, fill: any) => createChannelPosts(createRoot, el, fill),
    navigate: vi.fn(), openRoutine: vi.fn(), showChannelMenu: vi.fn(),
  };
  const sidebar = createSidebar(host, () => ({ tab: 'channels', setDot() {} }));
  const feed = createFeed(host);
  try {
    await sidebar.loadFresh();
    const first = await sidebar.defaultView();
    expect(first).toMatchObject({ kind: 'channel', id: 'dm' });
    await feed.show(first);
    await vi.waitFor(() => expect(body.textContent).toContain('Existing bot message'));
    expect(cloud.events).toEqual([]);
  } finally { feed.hide(); sidebar.dispose(); cloud.dispose(); }
});

test('remote and local channel feeds both show the routines heading button', async () => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  });
  const title = document.createElement('span');
  title.id = 'channelsPageTitle';
  view.querySelector('.top')!.append(title);

  const invokeBase = vi.fn(async (op: string, args: Loose = {}) => {
    if (op === 'channels.get') return { id: args.channelId, kind: 'channel', name: args.channelId === 'c2' ? 'design' : 'dev', members: [] };
    if (op === 'bots.list') return { bots: [] };
    if (op === 'channels.read') return { posts: [], summaries: {}, threads: [], nextBefore: null };
    if (op === 'routines.list') return { routines: [] };
    return {};
  });
  let viewHostId: string | null = null;
  const host: Loose = {
    invokeBase,
    viewHostId: () => viewHostId,
    invoke: (op: string, args: Loose = {}) => invokeBase(op, viewHostId ? { ...args, hostId: viewHostId } : args),
    invokeOn: (hostId: string, op: string, args: Loose = {}) => invokeBase(op, { ...args, hostId }),
    state: { backends: [], sessions: [] },
    createThreadComposer: () => stubComposer(),
    createChannelPosts: (el: HTMLElement, fill: any) => createChannelPosts(createRoot, el, fill),
    navigate: vi.fn(),
    openRoutine: vi.fn(),
    showChannelMenu: vi.fn(),
  };
  const feed = createFeed(host);

  viewHostId = null;
  await feed.show({ kind: 'channel', id: 'c1' });
  await vi.waitFor(() => expect(view.querySelector('.top .ch-routines')).not.toBeNull());

  viewHostId = STUDIO;
  await feed.show({ kind: 'channel', id: 'c2', hostId: STUDIO });
  await vi.waitFor(() => expect(title.textContent).toContain('design'));
  expect(view.querySelector('.top .ch-routines')).not.toBeNull();

  viewHostId = null;
  await feed.show({ kind: 'channel', id: 'c1', hostId: OWN });
  await vi.waitFor(() => expect(view.querySelector('.top .ch-routines')).not.toBeNull());

  feed.hide();
});

// 見出しは bot のページと同じ場所。裏に回った流れへ知らせが届いても、DM の顔やルーティンを描かない
test('a hidden DM feed does not paint its heading over the bot page', async () => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  });
  const title = Object.assign(document.createElement('span'), { id: 'channelsPageTitle' });
  const top = view.querySelector<HTMLElement>('.top')!;
  top.append(title);
  const dm = { id: 'dm', kind: 'dm', botId: 'b1', name: 'Manager', members: [] };
  let release: (value: Loose) => void = () => {};
  let held: Promise<Loose> | null = null;
  const invoke = async (op: string) => {
    if (op === 'channels.get') return held ?? dm;
    if (op === 'bots.list') return { bots: [bot()] };
    if (op === 'channels.read') return { posts: [], summaries: {}, threads: [], nextBefore: null };
    if (op === 'routines.list') return { routines: [] };
    return {};
  };
  const host: Loose = {
    invoke, invokeOn: (_id: string, op: string) => invoke(op), viewHostId: () => null,
    state: { backends: [], sessions: [] }, createThreadComposer: () => stubComposer(),
    createChannelPosts: (el: HTMLElement, fill: any) => createChannelPosts(createRoot, el, fill),
    navigate: vi.fn(), openRoutine: vi.fn(), showChannelMenu: vi.fn(),
  };
  const feed = createFeed(host);
  const botHeading = () => [top.classList.contains('ch-top'), top.querySelectorAll('.ch-head-x').length];
  await feed.show({ kind: 'channel', id: 'dm' });
  await vi.waitFor(() => expect(top.querySelector('.ch-routines')).not.toBeNull());
  feed.hide();
  feed.onEvent({ type: 'botsChanged', bot: bot({ name: 'Renamed' }) });
  expect(botHeading()).toEqual([false, 0]);
  feed.onEvent({ type: 'channelsChanged', channel: { ...dm, name: 'Renamed' } });
  expect(botHeading()).toEqual([false, 0]);
  // 本文を読み終える前に bot のページへ移った
  held = new Promise(resolve => { release = resolve; });
  const loading = feed.show({ kind: 'channel', id: 'dm2' });
  feed.hide();
  release({ ...dm, id: 'dm2' });
  await loading;
  expect(botHeading()).toEqual([false, 0]);
  held = null;
  await feed.show({ kind: 'channel', id: 'dm2' });
  await vi.waitFor(() => expect(top.querySelector('.ch-routines')).not.toBeNull());
  feed.hide();
});

test('routine sheet operations for a remote routine reach that host', async () => {
  const routine = {
    id: 'r_remote', name: 'Studio daily', botId: 'b1', channelId: 'c_remote', prompt: 'summarize',
    trigger: { kind: 'daily', at: '09:00', weekdaysOnly: false }, mode: 'default', approvalTimeoutMin: 30, paused: false, nextAt: 1,
  };
  const calls: Array<{ at: string; op: string; args: Loose }> = [];
  const answer = (op: string, args: Loose = {}) => {
    if (op === 'bots.list') return { bots: [bot()] };
    if (op === 'channels.list') return { channels: [{ id: 'c_remote', kind: 'channel', name: 'design', members: [] }] };
    if (op === 'routines.list') return { routines: [{ ...routine }] };
    if (op === 'routines.get') return { ...routine };
    if (op === 'routines.create') return { ...routine, ...args, id: 'r_new', paused: args.paused === true };
    if (op === 'routines.update') return { ...routine, ...args };
    if (op === 'routines.pause') return { ...routine, paused: true };
    if (op === 'routines.resume') return { ...routine, paused: false };
    if (op === 'routines.run') return { state: 'done', summary: 'ok' };
    if (op === 'routines.delete') return { ok: true };
    return {};
  };
  const invokeBase = vi.fn(async (op: string, args: Loose = {}) => { calls.push({ at: OWN, op, args }); return answer(op, args); });
  const host: Loose = {
    invokeBase,
    invokeOn: vi.fn((at: string, op: string, args: Loose = {}) => { calls.push({ at, op, args }); return Promise.resolve(answer(op, args)); }),
    invoke: invokeBase,
    viewHostId: () => null,
    hostStateOf: () => 'ready',
    state: { backends: [], sessions: [] },
    openRoutineDialog: (...args: Parameters<typeof openRoutineDialog> extends [any, ...infer R] ? R : never) => (openRoutineDialog as any)(createRoot, ...args),
    loadModes: vi.fn(async () => ({ default: { label: 'Default', scope: 'folders' } })),
    loadModels: vi.fn(async () => ({})),
    ...botConsent(),
    navigate: vi.fn(),
  };
  const routines = createRoutineSheet(host, { onClose: vi.fn() });

  await routines.open({ channelId: 'c_remote', hostId: STUDIO });
  await vi.waitFor(() => expect(document.querySelector<HTMLInputElement>('#rsName')).not.toBeNull());
  document.querySelector<HTMLInputElement>('#rsName')!.value = 'Remote routine';
  document.querySelector<HTMLTextAreaElement>('#rsPrompt')!.value = 'work on the remote host';
  document.querySelector<HTMLButtonElement>('#rsSave')!.click();
  await vi.waitFor(() => expect(calls.some(c => c.op === 'routines.create')).toBe(true));
  const create = calls.find(c => c.op === 'routines.create')!;
  expect(create.at).toBe(STUDIO);
  expect([...host.enabled]).toEqual([STUDIO]);
  expect(create.args.channelId).toBe('c_remote');
  expect(calls.filter(c => c.op === 'routines.create')).toHaveLength(1);

  calls.length = 0;
  await routines.open({ routineId: 'r_remote', hostId: STUDIO });
  await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('[data-state="off"]')).not.toBeNull());
  expect(calls.some(c => c.op === 'routines.get' && c.at === STUDIO)).toBe(true);

  document.querySelector<HTMLButtonElement>('[data-state="off"]')!.click();
  await vi.waitFor(() => expect(calls.some(c => c.op === 'routines.pause')).toBe(true));
  document.querySelector<HTMLButtonElement>('[data-state="on"]')!.click();
  await vi.waitFor(() => expect(calls.some(c => c.op === 'routines.resume')).toBe(true));
  document.querySelector<HTMLButtonElement>('#rsTryBtn')!.click();
  await vi.waitFor(() => expect(calls.some(c => c.op === 'routines.run')).toBe(true));
  document.querySelector<HTMLInputElement>('#rsName')!.value = 'Renamed remotely';
  document.querySelector<HTMLButtonElement>('#rsSave')!.click();
  await vi.waitFor(() => expect(calls.some(c => c.op === 'routines.update')).toBe(true));

  for (const op of ['routines.pause', 'routines.resume', 'routines.run', 'routines.update']) {
    const matches = calls.filter(c => c.op === op);
    expect(matches.length).toBe(1);
    expect(matches[0].at).toBe(STUDIO);
    expect(calls.filter(c => c.op === op && c.at === OWN)).toHaveLength(0);
  }
  expect(calls.find(c => c.op === 'routines.run')!.args.dryRun).toBe(true);
  expect(calls.find(c => c.op === 'routines.update')!.args.name).toBe('Renamed remotely');
  await vi.waitFor(() => expect(document.querySelector('#rsName')).toBeNull());   // 保存したシートが閉じるのを待つ

  calls.length = 0;
  await routines.open({ routineId: 'r_remote', hostId: STUDIO });
  await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('#rsDelete')).not.toBeNull());
  const del = document.querySelector<HTMLButtonElement>('#rsDelete')!;
  del.click();
  del.click();
  await vi.waitFor(() => expect(calls.some(c => c.op === 'routines.delete')).toBe(true));
  const deletion = calls.find(c => c.op === 'routines.delete')!;
  expect(deletion.at).toBe(STUDIO);
  expect(deletion.args.routineId).toBe('r_remote');
  routines.hide();
});

test('offline remote routine entries stay visible but disabled with a hover reason', async () => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  });
  const title = document.createElement('span');
  title.id = 'channelsPageTitle';
  view.querySelector('.top')!.append(title);
  const invokeBase = vi.fn(async (op: string, args: Loose = {}) => {
    if (op === 'channels.get') return { id: args.channelId, kind: 'channel', name: 'design', members: [] };
    if (op === 'bots.list') return { bots: [] };
    if (op === 'channels.read') return { posts: [], summaries: {}, threads: [], nextBefore: null };
    if (op === 'routines.list') return { routines: [] };
    return {};
  });
  const host: Loose = {
    invokeBase,
    viewHostId: () => STUDIO,
    invoke: (op: string, args: Loose = {}) => invokeBase(op, { ...args, hostId: STUDIO }),
    invokeOn: (hostId: string, op: string, args: Loose = {}) => invokeBase(op, { ...args, hostId }),
    hostStateOf: () => 'offline',
    state: { backends: [], sessions: [] },
    createThreadComposer: () => stubComposer(),
    createChannelPosts: (el: HTMLElement, fill: any) => createChannelPosts(createRoot, el, fill),
    navigate: vi.fn(),
    openRoutine: vi.fn(),
    showChannelMenu: vi.fn(),
  };
  const feed = createFeed(host);
  await feed.show({ kind: 'channel', id: 'c2', hostId: STUDIO });
  await vi.waitFor(() => expect(view.querySelector<HTMLButtonElement>('.top .ch-routines')).not.toBeNull());
  const heading = view.querySelector<HTMLButtonElement>('.top .ch-routines')!;
  expect(heading.disabled).toBe(true);
  expect(heading.title).toBeTruthy();
  feed.hide();

  const botHost = fakeHost(bot({ id: 'b_remote', name: 'Fox' })).host;
  botHost.invokeBase = botHost.invoke;
  botHost.hostStateOf = () => 'offline';
  const page = createBotPage(createRoot, botHost, {
    body,
    getTop: () => view.querySelector<HTMLElement>('.top'),
    getChannelsView: () => view,
  });
  const routines = createRoutineSheet(botHost, { onClose: vi.fn() });
  page.show({ kind: 'bot', id: 'b_remote', hostId: STUDIO });
  routines.show({ kind: 'bot', id: 'b_remote', hostId: STUDIO });
  await vi.waitFor(() => expect(view.querySelector<HTMLInputElement>('#botName')?.value).toBe('Fox'));
  const publish = view.querySelector<HTMLButtonElement>('.bp-publish-btn');
  expect(publish).not.toBeNull();
  expect(publish!.disabled).toBe(true);
  expect(publish!.title).toBeTruthy();
  expect(view.querySelector<HTMLElement>('#botRoutines')?.hidden).toBe(false);
  routines.hide();
  page.dispose();
});

// bot 作成のホスト選択も、local は固定の「この PC」でなく一覧のホスト名で出す
test('the create-bot host picker shows the local host by name, falling back to thisPc only when nameless', async () => {
  const mount = async (localName?: string) => {
    const { host } = fakeHost(bot());
    host.ownHostId = () => OWN;
    host.localHost = () => ({ id: OWN, name: localName ?? '' });
    host.remoteHosts = () => ({ [STUDIO]: { name: 'Studio', online: true } });
    const page = createBotPage(createRoot, host, {
      body,
      getTop: () => view.querySelector<HTMLElement>('.top'),
      getChannelsView: () => view,
    });
    page.show({ kind: 'bot', id: 'new' });
    await vi.waitFor(() => expect(body.querySelector<HTMLElement>('.bp-ob-host-name')).not.toBeNull());
    return page;
  };

  const named = await mount('Cloud box');
  expect(body.querySelector<HTMLElement>('.bp-ob-host-name')!.textContent).toBe('Cloud box');
  named.dispose();

  const nameless = await mount(undefined);
  expect(body.querySelector<HTMLElement>('.bp-ob-host-name')!.textContent).toBe('sidebar.filter.thisPc');
  nameless.dispose();
});

test('organization channel creation keeps the name and shows the host refusal', async () => {
  const { createSidebar } = await import('../../web/channels/sidebar.mjs');
  const { host } = fakeHost(bot());
  const rows = [{ id: CLOUD, kind: 'cloud', name: 'Agent', status: 'ready', workspaces: [{ tenantId: 'org' }] }];
  host.defaultHost = () => CLOUD;
  host.workspace = () => workspaceHostsFromPlus({ workspaceId: 'org', hosts: rows, localId: PRIVATE_PC });
  const request = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  host.botEnablementOn = vi.fn(() => ({ request }));
  host.invokeOn = vi.fn(async () => { throw new Error('Membership could not be verified'); });
  const off = watchCurrentWorkspace({ getState: () => ({ current: 'org', status: 'ready' }) });
  const panel = document.createElement('div');
  panel.id = 'channelsSide';
  const form = document.createElement('div') as HTMLDivElement & { startCreate: (anchor: HTMLElement, reveal: () => void) => Promise<void> };
  form.className = 'cs-sec';
  form.dataset.sec = 'channels';
  panel.append(form);
  document.body.append(panel);
  const sidebar = createSidebar(host, () => null);
  try {
    await form.startCreate(form, vi.fn());
    const field = form.querySelector('input')!;
    field.value = 'team';
    field.dispatchEvent(new Event('input'));
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await vi.waitFor(() => expect(request).toHaveBeenCalledWith(field, { throwOnError: true }));
    await request.mock.results[0].value; // 最初の確認を取り消してから、もう一度確定する
    expect(host.botEnablementOn).toHaveBeenCalledWith(CLOUD);
    expect(host.invokeOn).not.toHaveBeenCalledWith(CLOUD, 'channels.create', expect.anything(), {});
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await vi.waitFor(() => expect(form.querySelector('[role=alert]')?.textContent).toContain('Membership could not be verified'));
    expect(form.querySelector('input')?.value).toBe('team');
    expect(host.invokeOn).toHaveBeenCalledWith(CLOUD, 'channels.create', { name: 'team' }, {});
    const unavailable = createBotEnablement(async () => { throw new Error('Cannot read bot setting'); });
    host.botEnablementOn = () => unavailable;
    form.querySelector('input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await vi.waitFor(() => expect(form.querySelector('[role=alert]')?.textContent).toContain('Cannot read bot setting'));
    host.invokeOn = vi.fn(async (_at, op) => {
      if (op === 'bots.list') throw Object.assign(new Error(), { code: 'SESSION_NOT_FOUND' });
      if (op === 'channels.list') return { channels: [{ kind: 'dm', id: 'dm2', botId: 'b2', name: 'New bot' }] };
      return {};
    });
    expect(await sidebar.defaultView({ refresh: true })).toEqual({ kind: 'channel', id: 'dm2', hostId: CLOUD });
  } finally {
    sidebar.dispose?.();
    panel.remove();
    off();
    watchCurrentWorkspace(null)();
  }
});

test.each([PRIVATE_PC, CLOUD])('bot creation shows the only organization cloud on %s', async own => {
  const { host } = fakeHost(bot());
  const rows = [{ id: CLOUD, kind: 'cloud', name: 'Agent', status: 'ready', workspaces: [{ tenantId: 'org' }] }];
  host.ownHostId = () => own;
  setOwnHostSource(() => own);
  host.defaultHost = () => CLOUD;
  host.workspace = () => workspaceHostsFromPlus({ workspaceId: 'org', hosts: rows, localId: own });
  host.localHost = () => ({ id: own, name: 'Base' });
  host.remoteHosts = () => ({ [PRIVATE_PC]: { name: 'Private' } });
  const member = own === CLOUD;
  host.conversationOnly = () => member;
  const consent = botConsent();
  Object.assign(host, consent);
  host.side = { filter: { cwd: '/work' } };
  host.invoke = vi.fn(async () => ({ id: 'b2', dmChannelId: 'dm2' }));
  host.invokeOn = vi.fn(async (_at, op) => {
    if (op === 'bots.list' && member) throw Object.assign(new Error(), { code: 'SESSION_NOT_FOUND' });
    return { id: 'b2', dmChannelId: 'dm2' };
  });
  const off = watchCurrentWorkspace({ getState: () => ({ current: 'org', status: 'ready' }) });
  const page = createBotPage(createRoot, host, { body, getTop: () => view.querySelector<HTMLElement>('.top'), getChannelsView: () => view });
  try {
    page.show({ kind: 'bot', id: 'new' });
    await vi.waitFor(() => expect(body.querySelector('.bp-ob-host-name')?.textContent).toBe('Agent'));
    expect(host.invokeOn).toHaveBeenCalledWith(host.defaultHost(), 'bots.list', {});
    expect(Boolean(body.querySelector('.bp-ob-folders'))).toBe(!member);
    submitNewBot('click');
    await vi.waitFor(() => expect(host.navigate).toHaveBeenCalledWith({ kind: 'channel', id: 'dm2', ...(!member ? { hostId: CLOUD } : {}) }));
    expect([...consent.enabled]).toEqual([host.defaultHost()]);
    if (member) expect(host.invoke).not.toHaveBeenCalledWith('bots.update', expect.anything());
  } finally {
    page.dispose();
    off();
    watchCurrentWorkspace(null)();
  }
});

// ホストごとの動かし方（PC 2 台）。手元がメインで、Studio は「メインのホストと同じ」から始まる
async function openedOnTwoHosts({ studioOwn = false, studioUsable = true, studioMain = false, mode = 'default', setup = (_host: Loose) => {} } = {}) {
  const settings = { levels: [{ id: 'l1', name: 'main' }], tiers: { l1: ['fake:one'] }, efforts: {} };
  const routing = (usable: boolean) => ({ settings, defaults: { levels: [], tiers: {}, efforts: {} }, accounts: {}, endpoints: {}, conversationEfforts: {},
    candidates: [{ candidate: 'fake:one', backend: 'fake', model: 'one', usable, ...(usable ? {} : { reason: 'unavailable', detail: 'not_installed' }) }] });
  const mainId = studioMain ? STUDIO : OWN;
  const current = bot({ mode, usualHostId: mainId, onMainHost: !studioMain, ownRun: false, hosts: [{ hostId: mainId, main: true, own: false }], routing: routing(true) });
  let own = studioOwn;
  const sent: Array<[string, string, Loose]> = [];
  const { host, calls } = fakeHost(current);
  host.ownHostId = () => OWN;
  host.localHost = () => ({ id: OWN, name: 'Desk' });
  host.remoteHosts = () => ({ [STUDIO]: { name: 'Studio', online: true } });
  const onStudio = () => bot({ mode, usualHostId: mainId, onMainHost: studioMain, ownRun: own, folders: [{ path: '/studio', access: 'ro' }] });
  host.invokeOn = vi.fn(async (at: string, op: string, args: Loose = {}) => {
    sent.push([at, op, args]);
    if (op === 'bots.routing') return routing(studioUsable);
    if (op === 'bots.setHost') { own = args.own ?? own; return onStudio(); }
    if (op === 'bots.update') return { ...onStudio(), ...args };
    return onStudio();
  });
  host.forHost = () => ({ loadModes: host.loadModes, loadModels: host.loadModels, routing: host.routing, listDirs: vi.fn(async () => ({ entries: [] })) });
  setup(host);
  const page = createBotPage(createRoot, host, { body, getTop: () => view.querySelector<HTMLElement>('.top'), getChannelsView: () => view });
  page.show({ kind: 'bot', id: 'b1' });
  await vi.waitFor(() => expect(body.querySelectorAll('.bp-hosts [role="tab"]')).toHaveLength(2));
  const tab = (name: string) => [...body.querySelectorAll<HTMLButtonElement>('.bp-hosts [role="tab"]')].find(node => node.title === name)!;
  const run = () => body.querySelector<HTMLElement>('#botRun')!;
  const folderPaths = () => [...run().querySelectorAll('.bp-fold .p')].map(node => node.textContent);
  return { page, host, calls, sent, tab, run, folderPaths };
}

test('work updates do not reload unchanged hosts but a disconnected host is reflected', async () => {
  const { page, host, sent } = await openedOnTwoHosts();
  await vi.waitFor(() => expect(sent.some(([, op]) => op === 'bots.routing')).toBe(true));
  sent.length = 0;
  page.hostsChanged?.();
  page.hostsChanged?.();
  expect(sent).toEqual([]);
  host.remoteHosts = () => ({});
  page.hostsChanged?.();
  await vi.waitFor(() => expect(body.querySelector('.bp-hosts')).toBeNull());
  page.dispose();
});

test('one PC shows no host controls and asks no other host', async () => {
  const { host, page } = await opened(bot({ usualHostId: OWN, onMainHost: true, ownRun: false }));
  host.invokeOn = vi.fn();
  host.hostAgents = { listOn: vi.fn(), reloadList: vi.fn() };
  await vi.waitFor(() => expect(body.querySelector('#botRun .rt-tier')).not.toBeNull());
  expect(body.querySelector('.bp-hosts')).toBeNull();
  expect(body.querySelector('.bp-follow')).toBeNull();
  expect(host.invokeOn).not.toHaveBeenCalled();
  expect(host.hostAgents.listOn).not.toHaveBeenCalled();
  page.dispose();
});

test('a second host follows the main host read-only, keeps its own folders, and can switch to its own settings', async () => {
  const { page, sent, tab, run, folderPaths } = await openedOnTwoHosts();
  // メインのタブが先頭で、選ばれている
  expect([...body.querySelectorAll<HTMLElement>('.bp-hosts [role="tab"]')].map(node => node.title)).toEqual(['Desk', 'Studio']);
  expect(tab('Desk').getAttribute('aria-selected')).toBe('true');
  expect(run().querySelector('.bp-follow')).toBeNull();

  fireEvent.click(tab('Studio'));
  await vi.waitFor(() => expect(folderPaths()).toEqual(['/studio']));
  const select = () => run().querySelector<HTMLSelectElement>('.bp-follow select')!;
  expect(select().value).toBe('same');
  await vi.waitFor(() => expect(run().querySelector('.rt-picker-chip')?.getAttribute('aria-disabled')).toBe('true'));
  expect(run().querySelector('#botModeChip')?.getAttribute('aria-disabled')).toBe('true');
  expect(run().querySelector('.rt-add')).toBeNull();

  // フォルダーは「同じ」でも、そのホストの分を変える
  fireEvent.click(run().querySelector('.bp-fold-acc')!);
  await vi.waitFor(() => expect(sent).toContainEqual([STUDIO, 'bots.update', { botId: 'b1', folders: [{ path: '/studio', access: 'rw' }] }]));

  fireEvent.change(select(), { target: { value: 'own' } });
  await vi.waitFor(() => expect(sent).toContainEqual([STUDIO, 'bots.setHost', { botId: 'b1', own: true }]));
  await vi.waitFor(() => expect(run().querySelector('.rt-add')).not.toBeNull());
  expect(run().querySelector('.rt-picker-chip')?.getAttribute('aria-disabled')).toBeNull();

  fireEvent.click(run().querySelector('.bp-tomain')!);
  await vi.waitFor(() => expect(sent).toContainEqual([STUDIO, 'bots.setHost', { botId: 'b1', main: true }]));
  page.dispose();
});

test('a host with no usable candidate says so and offers to choose for that host only', async () => {
  const { page, sent, tab, run } = await openedOnTwoHosts({ studioUsable: false });
  await vi.waitFor(() => expect(tab('Studio').querySelector('svg')).not.toBeNull());
  expect(tab('Desk').querySelector('svg')).toBeNull();
  fireEvent.click(tab('Studio'));
  await vi.waitFor(() => expect(run().querySelector('.bp-host-warn')?.textContent).toContain('bot.hosts.dead'));
  fireEvent.click(run().querySelector('.bp-host-warn button')!);
  await vi.waitFor(() => expect(sent).toContainEqual([STUDIO, 'bots.setHost', { botId: 'b1', own: true }]));
  page.dispose();
});

test('a refused save stays next to the candidates until the host tab changes', async () => {
  const { page, host, tab, run } = await openedOnTwoHosts({ studioOwn: true });
  try {
    const { routing } = routingFixture();
    const invokeOn = host.invokeOn;
    let reread = 0;
    host.invokeOn = vi.fn(async (at: string, op: string, args: Loose = {}) => {
      if (op === 'bots.setRouting') throw new Error('refused');
      if (op === 'bots.routing') { reread++; return routing; }
      return invokeOn(at, op, args);
    });
    fireEvent.click(tab('Studio'));
    await vi.waitFor(() => expect(run().querySelectorAll('.rt-cand-actions .rt-move')).toHaveLength(2));
    reread = 0;
    fireEvent.click(run().querySelector('.rt-cand-actions .rt-move')!);
    await vi.waitFor(() => expect(reread).toBeGreaterThan(0));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(run().querySelector('.bp-host-warn[role="alert"]')?.textContent).toContain('bot.saveFailed');
    fireEvent.click(tab('Desk'));
    await vi.waitFor(() => expect(run().querySelector('.bp-host-warn[role="alert"]')).toBeNull());
  } finally { page.dispose(); }
});

// background を付けない bots.routing は、止まったクラウドを起こす（web/stopped-treatment.mjs）
const wakingReads = (host: Loose) => vi.mocked(host.invokeOn).mock.calls
  .filter(([at, op, , , options]: any[]) => at === STUDIO && op === 'bots.routing' && !options?.background).length;
const routingReads = (host: Loose) => vi.mocked(host.invokeOn).mock.calls
  .filter(([at, op]: any[]) => at === STUDIO && op === 'bots.routing').length;
const settled = () => new Promise(resolve => setTimeout(resolve, 30));

test('an unattended cloud tab sends no read that wakes the cloud; pressing the tab sends one', async () => {
  const { page, host, tab, run } = await openedOnTwoHosts({ studioOwn: true });
  try {
    await vi.waitFor(() => expect(routingReads(host)).toBeGreaterThan(0));
    await settled();
    expect(wakingReads(host)).toBe(0);

    vi.mocked(host.invokeOn).mockClear();
    fireEvent.click(tab('Studio'));
    await vi.waitFor(() => expect(run().querySelector('.rt-tier')).not.toBeNull());
    await settled();
    expect(wakingReads(host)).toBe(1);

    // クラウドが止まった後の自動の読み直し: 起こさず、今の中身を残し、失敗の文を出さない
    const invokeOn = host.invokeOn;
    host.invokeOn = vi.fn(async (at: string, op: string, args: Loose = {}, extra?: Loose, options?: Loose) => {
      if (op === 'bots.routing' && options?.background) throw Object.assign(new Error('cloud stopped'), { code: 'stopped-unavailable' });
      return invokeOn(at, op, args, extra, options);
    });
    const unchanged = async () => {
      await vi.waitFor(() => expect(routingReads(host)).toBeGreaterThan(0));
      await settled();
      expect(wakingReads(host)).toBe(0);
      expect(run().querySelector('.rt-tier')).not.toBeNull();
      expect(run().textContent).not.toContain('routing.settings.loadFailed');
      vi.mocked(host.invokeOn).mockClear();
    };
    page.connChanged();
    await unchanged();
    page.onEvent({ type: 'botsChanged', bot: { id: 'b1' }, hostId: OWN });
    await unchanged();
    // 接続が切れて「接続中」になった時の一覧の知らせ。接続中の送りは、止まったと分かると起こす
    host.hostStateOf = (id: string) => (id === STUDIO ? 'connecting' : 'ready');
    page.hostsChanged?.();
    await settled();
    expect(wakingReads(host)).toBe(0);
  } finally { page.dispose(); }
});

test('a cloud tab restored as the main host reads without waking the cloud', async () => {
  const { page, host, tab, run } = await openedOnTwoHosts({ studioMain: true });
  try {
    await vi.waitFor(() => expect(run().querySelector('.rt-tier')).not.toBeNull());
    await settled();
    expect(tab('Studio').getAttribute('aria-selected')).toBe('true');
    expect(wakingReads(host)).toBe(0);
  } finally { page.dispose(); }
});

test('a failed background read does not drop the reply to the tab press still in flight', async () => {
  const { page, host, tab, run } = await openedOnTwoHosts({ studioOwn: true });
  try {
    await settled();
    const invokeOn = host.invokeOn;
    let reply = () => {};
    host.invokeOn = vi.fn(async (at: string, op: string, args: Loose = {}, extra?: Loose, options?: Loose) => {
      if (at !== STUDIO || op !== 'bots.routing') return invokeOn(at, op, args, extra, options);
      if (options?.background) throw Object.assign(new Error('cloud stopped'), { code: 'stopped-unavailable' });
      const latest = await invokeOn(at, op, args, extra, options);
      return new Promise(resolve => { reply = () => resolve(latest); });
    });
    fireEvent.click(tab('Studio'));
    await settled();
    page.connChanged();
    await settled();
    reply();
    await vi.waitFor(() => expect(run().querySelector('.rt-tier')).not.toBeNull());
  } finally { page.dispose(); }
});

test('the memory column is read without waking a stopped cloud', async () => {
  const { page, host } = await opened(bot());
  try {
    const reads = () => vi.mocked(host.invoke).mock.calls.filter(([op]: any[]) => op === 'memory.list') as any[];
    await vi.waitFor(() => expect(reads().length).toBeGreaterThan(0));
    page.onEvent({ type: 'memoryChanged', layer: 'b1' });
    await vi.waitFor(() => expect(reads().length).toBeGreaterThan(1));
    expect(reads().every(([, , , options]) => options?.background)).toBe(true);
  } finally { page.dispose(); }
});

test('choosing an unrestricted mode on the main host names the hosts that follow it', async () => {
  const { page, run } = await openedOnTwoHosts();
  await vi.waitFor(() => expect(run().querySelector('#botModeChip')?.textContent).toContain('Default'));
  fireEvent.click(run().querySelector('#botModeChip')!);
  await vi.waitFor(() => expect(document.querySelector('#botModePop .bp-also')?.textContent).toContain('bot.hosts.also'));
  expect(document.querySelectorAll('#botModePop .bp-also')).toHaveLength(1);
  page.dispose();
});

// ホストごとのエージェント。手元は Alpha と Shared、Studio は Beta と Shared、Annex は Gamma。
// Gone は候補に入っているが、どのホストにも入っていない
const ANNEX = 'annex'.padEnd(26, 'z');
async function openedWithHostAgents(answer: (hostId: string) => Promise<Loose[]>) {
  const settings = { levels: [{ id: 'l1', name: 'main' }], tiers: { l1: ['gone:one', 'shared:shared-m'] }, efforts: {} };
  const routing = { settings, defaults: { levels: [], tiers: {}, efforts: {} }, accounts: {}, endpoints: {}, conversationEfforts: {}, usageRead: true, candidates: [
    { candidate: 'gone:one', backend: 'gone', model: 'one', account: null, usable: false, reason: 'unavailable', detail: 'not_installed' },
    { candidate: 'shared:shared-m', backend: 'shared', model: 'shared-m', account: null, usable: true }] };
  const own = (extra: Loose) => bot({ backend: 'shared', usualHostId: OWN, ownRun: true, folders: [{ path: '/work', access: 'rw' }], ...extra });
  const { host, calls } = fakeHost(own({ onMainHost: true, ownRun: false, routing }));
  host.state.backends = [{ id: 'alpha', label: 'Alpha' }, { id: 'shared', label: 'Shared here' }];
  host.loadModels = vi.fn(async ({ backend }: Loose) => ({ [`${backend}-m`]: { label: `${backend} model` } }));
  host.ownHostId = () => OWN;
  host.localHost = () => ({ id: OWN, name: 'Desk' });
  host.remoteHosts = () => ({ [STUDIO]: { name: 'Studio', online: true }, [ANNEX]: { name: 'Annex', online: true } });
  const sent: Array<[string, string, Loose]> = [];
  host.invokeOn = vi.fn(async (at: string, op: string, args: Loose = {}) => {
    sent.push([at, op, args]);
    return op === 'bots.routing' ? routing : own({ onMainHost: false });
  });
  host.forHost = () => ({ loadModes: host.loadModes, loadModels: host.loadModels, routing: host.routing, listDirs: vi.fn(async () => ({ entries: [] })) });
  const asked: string[] = [];
  let page: ReturnType<typeof createBotPage>;
  host.hostAgents = createHostAgents({
    onChange: () => page.hostAgentsChanged?.(),
    request: async (command: string, { hostId }: Loose) => {
      if (command === 'backends') { asked.push(hostId); return answer(hostId); }
      return command === 'prefs' ? {} : { supported: false };
    },
  });
  page = createBotPage(createRoot, host, { body, getTop: () => view.querySelector<HTMLElement>('.top'), getChannelsView: () => view });
  page.show({ kind: 'bot', id: 'b1' });
  await vi.waitFor(() => expect(body.querySelectorAll('.bp-hosts [role="tab"]')).toHaveLength(3));
  const run = () => body.querySelector<HTMLElement>('#botRun')!;
  const picker = () => document.body.querySelector<HTMLElement>('.rt-picker');
  const item = (key: string) => picker()?.querySelector<HTMLButtonElement>(`[data-key="${key}"]`) ?? null;
  return {
    page, host, calls, sent, asked, run, picker, item,
    pickTab: (name: string) => fireEvent.click([...body.querySelectorAll<HTMLButtonElement>('.bp-hosts [role="tab"]')].find(node => node.title === name)!),
    /** 候補の追加を開いて、エージェントの一覧まで進む */
    async openAgents() {
      await vi.waitFor(() => expect(run().querySelector('.rt-add')).not.toBeNull());
      fireEvent.click(run().querySelector('.rt-add')!);
      await vi.waitFor(() => expect(item('nav:agent')).not.toBeNull());
      fireEvent.click(item('nav:agent')!);
    },
    listed: () => [...picker()!.querySelectorAll<HTMLElement>('[data-key^="backend:"]')].map(node => node.dataset.key!.slice('backend:'.length)).sort(),
  };
}
const agentsOfHost: Record<string, Loose[]> = {
  [STUDIO]: [{ id: 'beta', label: 'Beta' }, { id: 'shared', label: 'Shared there' }],
  [ANNEX]: [{ id: 'gamma', label: 'Gamma' }],
};

test('another host offers its own agents: one that only it has can be added, one that only this PC has is not listed', async () => {
  const h = await openedWithHostAgents(async hostId => agentsOfHost[hostId]);
  try {
    h.pickTab('Studio');
    await vi.waitFor(() => expect(h.run().textContent).toContain('Shared there'));
    expect(h.run().textContent).not.toContain('Shared here');
    await h.openAgents();
    await vi.waitFor(() => expect(h.item('backend:beta')?.disabled).toBe(false));
    // Alpha は手元にだけある。Gone は候補に入っているので、選べない行として残る
    expect(h.listed()).toEqual(['beta', 'gone', 'shared']);
    expect(h.item('backend:beta')!.textContent).toContain('Beta');
    expect(h.item('backend:gone')!.disabled).toBe(true);
    expect(h.item('backend:gone')!.textContent).toContain('not_installed');
    expect(h.run().querySelector('[data-candidate="gone:one"]')?.classList.contains('off')).toBe(true);

    // モデルを選ばずに足す（そのエージェントの既定のモデル）
    fireEvent.click(h.item('backend:beta')!);
    await vi.waitFor(() => expect(h.item('confirm')?.disabled).toBe(false));
    fireEvent.click(h.item('confirm')!);
    await vi.waitFor(() => expect(h.sent.some(([at, op, args]) => at === STUDIO && op === 'bots.setRouting'
      && args.settings.tiers.l1.includes('beta:'))).toBe(true));
    expect(h.calls.some(([op]) => op === 'bots.setRouting')).toBe(false);
  } finally { h.page.dispose(); }
});

test.each(['waiting', 'failed'])('while the agents of another host are %s, the agents of this PC do not stand in', async kind => {
  const h = await openedWithHostAgents(() => (kind === 'waiting' ? new Promise<Loose[]>(() => {}) : Promise.reject(new Error('offline'))));
  try {
    h.pickTab('Studio');
    await vi.waitFor(() => expect(h.asked).toContain(STUDIO));
    await h.openAgents();
    if (kind === 'failed') await vi.waitFor(() => expect(h.asked.filter(id => id === STUDIO).length).toBeGreaterThan(1));
    // 出るのは、既に候補に入っている物だけ
    expect(h.listed()).toEqual(['gone', 'shared']);
    expect(h.run().textContent).not.toContain('Shared here');
    expect(h.picker()!.textContent).not.toContain('Shared here');
  } finally { h.page.dispose(); }
});

test('switching tabs quickly never leaves the agents of the previous host', async () => {
  let answerStudio = (_list: Loose[]) => {};
  const h = await openedWithHostAgents(hostId => (hostId === STUDIO ? new Promise(resolve => { answerStudio = resolve; }) : Promise.resolve(agentsOfHost[hostId])));
  try {
    h.pickTab('Studio');
    await vi.waitFor(() => expect(h.asked).toContain(STUDIO));
    h.pickTab('Annex');
    // 前のホストの答えが、後から届く
    answerStudio(agentsOfHost[STUDIO]);
    await h.openAgents();
    await vi.waitFor(() => expect(h.item('backend:gamma')?.disabled).toBe(false));
    expect(h.listed()).toEqual(['gamma', 'gone', 'shared']);
    expect(h.item('backend:shared')!.disabled).toBe(true);
    expect(h.run().textContent).not.toContain('Shared there');

    // 手元へ戻れば、手元の一覧
    h.pickTab('Desk');
    await vi.waitFor(() => expect(h.run().textContent).toContain('Shared here'));
    await h.openAgents();
    await vi.waitFor(() => expect(h.item('backend:alpha')?.disabled).toBe(false));
    expect(h.listed()).toEqual(['alpha', 'gone', 'shared']);
  } finally { h.page.dispose(); }
});

test('a bot opened on another host picks its memory agent from that host', async () => {
  const h = await openedWithHostAgents(async hostId => agentsOfHost[hostId]);
  try {
    h.page.show({ kind: 'bot', id: 'b1', hostId: STUDIO });
    const options = () => [...body.querySelectorAll<HTMLOptionElement>('#botLearnBackend option')].map(node => node.value);
    await vi.waitFor(() => expect(options()).toEqual(['', 'beta', 'shared']));
  } finally { h.page.dispose(); }
});

// Studio が止まっているクラウドの形。裏の印の無い読み取りだけがクラウドを起こし、試験が起動の成否を決める
async function openedWithStoppedCloud({ studioMain = false, unopened = false } = {}) {
  const cloud = { state: 'cloud-stopped', reason: null as string | null, wakes: [] as Array<{ ready: () => void; fail: (reason: string) => void }> };
  const opened = await openedOnTwoHosts({ studioMain, setup: host => {
    const answer = host.invokeOn;
    // クラウドは、この bot の記録があるホスト（止まっていてもタブが出る）
    const read = host.invoke;
    host.invoke = vi.fn(async (op: string, args: Loose = {}) => {
      const reply = await read(op, args);
      return op === 'bots.get' && !studioMain
        ? { ...reply, hosts: [{ hostId: OWN, main: true, own: false }, { hostId: STUDIO, main: false, own: false }] } : reply;
    });
    host.remoteHosts =() => ({ [STUDIO]: { name: 'Studio', online: false, cloud: true } });
    // unopened: 接続をまだ開いていないクラウドは状態が無く、一覧は PC の電源が切れた時と同じ offline にする
    host.hostStateOf = (id: string) => (id !== STUDIO ? 'ready' : unopened && cloud.state === 'cloud-stopped' ? undefined : cloud.state);
    host.hostConnections = { hostConnection: () => ({ wakeReason: cloud.reason }) };
    host.invokeOn = vi.fn((at: string, op: string, args: Loose, extra?: unknown, options?: Loose) => {
      if (cloud.state === 'ready') return answer(at, op, args);
      if (op === 'bots.routing' && !options?.background) {
        return new Promise((resolve, reject) => cloud.wakes.push({
          ready: () => { cloud.state = 'ready'; resolve(answer(at, op, args)); },
          fail: reason => { cloud.reason = reason; reject(Object.assign(new Error('stopped'), { state: 'cloud-stopped' })); },
        }));
      }
      return Promise.reject(Object.assign(new Error('stopped'), { code: 'stopped-unavailable' }));
    });
  } });
  const warn = () => opened.run().querySelector<HTMLElement>('.bp-host-warn');
  const select = () => opened.run().querySelector<HTMLSelectElement>('.bp-follow select')!;
  return { ...opened, cloud, warn, select };
}
const starting = () => t('composer.place.startingCloud');

test('pressing a stopped cloud tab wakes it once, shows that it is starting, and then lets the person change it', async () => {
  const { page, host, cloud, sent, tab, run, warn, select, folderPaths } = await openedWithStoppedCloud();
  try {
    expect(wakingReads(host)).toBe(0);
    fireEvent.click(tab('Studio'));
    await vi.waitFor(() => expect(warn()?.textContent).toContain(starting()));
    expect(warn()!.querySelector('.run')).not.toBeNull();
    expect(run().textContent).not.toContain(t('channels:bot.hosts.offlineWarn', { name: 'Studio' }));
    expect(select().disabled).toBe(true);

    // 起動の途中で押し直しても、知らせが来ても、読み取りは足さない
    fireEvent.click(tab('Studio'));
    page.hostsChanged?.();
    await settled();
    expect(wakingReads(host)).toBe(1);

    cloud.wakes[0].ready();
    await vi.waitFor(() => expect(select().disabled).toBe(false));
    await vi.waitFor(() => expect(folderPaths()).toEqual(['/studio']));
    expect(warn()).toBeNull();
    expect(tab('Studio').getAttribute('aria-selected')).toBe('true');
    expect(wakingReads(host)).toBe(1);

    fireEvent.change(select(), { target: { value: 'own' } });
    await vi.waitFor(() => expect(sent).toContainEqual([STUDIO, 'bots.setHost', { botId: 'b1', own: true }]));
  } finally { page.dispose(); }
});

test('a cloud that stops again after being woken stays stopped under an open tab', async () => {
  const { page, host, cloud, tab, warn, select } = await openedWithStoppedCloud();
  try {
    fireEvent.click(tab('Studio'));
    await vi.waitFor(() => expect(cloud.wakes).toHaveLength(1));
    cloud.wakes[0].ready();
    await vi.waitFor(() => expect(select().disabled).toBe(false));
    await settled();
    vi.mocked(host.invokeOn).mockClear();
    cloud.state = 'cloud-stopped';
    page.hostsChanged?.();
    page.connChanged?.();
    await vi.waitFor(() => expect(warn()?.textContent).toContain(t('channels:bot.hosts.stopped', { name: 'Studio' })));
    page.hostsChanged?.();
    page.connChanged?.();
    await settled();
    expect(wakingReads(host)).toBe(0);
    expect(cloud.wakes).toHaveLength(1);
  } finally { page.dispose(); }
});

test('a restored cloud tab does not wake by opening; pressing it again or the start button does', async () => {
  for (const press of ['tab', 'button']) {
    const { page, host, cloud, tab, warn, select } = await openedWithStoppedCloud({ studioMain: true });
    try {
      await vi.waitFor(() => expect(warn()?.textContent).toContain(t('channels:bot.hosts.stopped', { name: 'Studio' })));
      expect(tab('Studio').getAttribute('aria-selected')).toBe('true');
      page.hostsChanged?.();
      page.connChanged?.();
      await settled();
      expect(wakingReads(host)).toBe(0);
      const button = warn()!.querySelector('button')!;
      expect(button.textContent).toBe(t('channels:bot.hosts.start'));
      fireEvent.click(press === 'tab' ? tab('Studio') : button);
      await vi.waitFor(() => expect(warn()?.textContent).toContain(starting()));
      expect(wakingReads(host)).toBe(1);
      cloud.wakes[0].ready();
      await vi.waitFor(() => expect(warn()).toBeNull());
      expect(select()).toBeNull();
    } finally { page.dispose(); body.replaceChildren(); }
  }
});

test('a stopped cloud that was never connected is not taken for an offline PC', async () => {
  const { page, host, cloud, tab, warn } = await openedWithStoppedCloud({ studioMain: true, unopened: true });
  try {
    await vi.waitFor(() => expect(warn()?.textContent).toContain(t('channels:bot.hosts.stopped', { name: 'Studio' })));
    expect(wakingReads(host)).toBe(0);
    fireEvent.click(tab('Studio'));
    await vi.waitFor(() => expect(cloud.wakes).toHaveLength(1));
  } finally { page.dispose(); }
});

test('a cloud that only lost an open connection is offline, not stopped, until it says it has stopped', async () => {
  const { page, host, cloud, tab, warn } = await openedWithStoppedCloud({ studioMain: true });
  const change = (state: string) => { cloud.state = state; page.hostsChanged?.(); };
  try {
    await vi.waitFor(() => expect(warn()?.textContent).toContain(t('channels:bot.hosts.stopped', { name: 'Studio' })));
    change('offline');
    await vi.waitFor(() => expect(warn()?.textContent).toBe(t('channels:bot.hosts.offlineWarn', { name: 'Studio' })));
    expect(warn()!.querySelector('button')).toBeNull();
    fireEvent.click(tab('Studio'));
    await settled();
    expect(wakingReads(host)).toBe(0);
    change('cloud-stopped');
    await vi.waitFor(() => expect(warn()?.querySelector('button')?.textContent).toBe(t('channels:bot.hosts.start')));
    change('offline');
    await vi.waitFor(() => expect(warn()?.querySelector('button')).toBeNull());
    change('ready');
    await vi.waitFor(() => expect(warn()).toBeNull());
    expect(wakingReads(host)).toBe(0);
  } finally { page.dispose(); }
});

test('a cloud that could not start shows why and can be started again', async () => {
  const { page, host, cloud, tab, warn, select } = await openedWithStoppedCloud();
  try {
    fireEvent.click(tab('Studio'));
    await vi.waitFor(() => expect(cloud.wakes).toHaveLength(1));
    cloud.wakes[0].fail('capacity');
    await vi.waitFor(() => expect(warn()?.textContent).toContain(t('app.hostNotice.capacity.body')));
    const again = warn()!.querySelector('button')!;
    expect(again.textContent).toBe(t('app.hostNotice.capacity.action'));
    page.hostsChanged?.();
    await settled();
    expect(wakingReads(host)).toBe(1);

    fireEvent.click(again);
    await vi.waitFor(() => expect(warn()?.textContent).toContain(starting()));
    expect(wakingReads(host)).toBe(2);
    cloud.wakes[1].ready();
    await vi.waitFor(() => expect(select().disabled).toBe(false));
    expect(warn()).toBeNull();
  } finally { page.dispose(); }
});

test('an answer to a wake that arrives after moving to another tab or bot is not applied there', async () => {
  const { page, host, cloud, tab, run, warn, folderPaths } = await openedWithStoppedCloud();
  try {
    fireEvent.click(tab('Studio'));
    await vi.waitFor(() => expect(cloud.wakes).toHaveLength(1));
    fireEvent.click(tab('Desk'));
    await settled();
    expect(warn()).toBeNull();

    const invoke = host.invoke;
    host.invoke = vi.fn(async (op: string, args: Loose = {}) => {
      const reply = await invoke(op, args);
      return op === 'bots.get' ? { ...reply, id: args.botId } : reply;
    });
    page.show({ kind: 'bot', id: 'b2' });
    await vi.waitFor(() => expect(tab('Studio')).toBeDefined());
    fireEvent.click(tab('Studio'));
    await vi.waitFor(() => expect(cloud.wakes).toHaveLength(2));

    cloud.wakes[0].fail('capacity');
    await settled();
    expect(warn()?.textContent).toContain(starting());
    expect(run().textContent).not.toContain(t('app.hostNotice.capacity.body'));

    fireEvent.click(tab('Desk'));
    cloud.wakes[1].ready();
    await settled();
    expect(tab('Desk').getAttribute('aria-selected')).toBe('true');
    expect(folderPaths()).not.toContain('/studio');
  } finally { page.dispose(); }
});

test('on opening, every candidate shows the name of its model', async () => {
  const settings = { levels: [{ id: 'l1', name: 'main' }], tiers: { l1: ['fake:one', 'other:two'] }, efforts: {} };
  const candidate = (backend: string, model: string) => ({ candidate: `${backend}:${model}`, backend, model, account: null, usable: true });
  const { host } = fakeHost(bot({ usualHostId: OWN, onMainHost: true, ownRun: false, folders: [{ path: '/work', access: 'rw' }],
    routing: { settings, defaults: { levels: [], tiers: {}, efforts: {} }, accounts: {}, endpoints: {}, conversationEfforts: {}, candidates: [candidate('fake', 'one'), candidate('other', 'two')] } }));
  host.state.backends.push({ id: 'other', label: 'Other' });
  host.loadModels = vi.fn(async ({ backend }: Loose) => (backend === 'other' ? { two: { label: 'Two name' } } : { one: { label: 'One name' } }));
  const page = createBotPage(createRoot, host, { body, getTop: () => view.querySelector<HTMLElement>('.top'), getChannelsView: () => view });
  page.show({ kind: 'bot', id: 'b1' });
  await vi.waitFor(() => expect(body.querySelector('#botRun .rt-tier')?.textContent).toContain('Two name'));
  page.dispose();
});
