// @vitest-environment jsdom
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { createBotPage } from '../../web/ui/channels/BotPage';
import { createDeleteConfirmation } from '../../web/ui/channels/BotDeleteDialog';
import { createChannelComposer } from '../../web/ui/channels/ChannelComposer';
import { createChannelPosts } from '../../web/ui/channels/ChannelPosts';
import { createRoutineSheet } from '../../web/channels/routine-sheet.mjs';
import { createFeed } from '../../web/channels/feed.mjs';

vi.mock('../../web/plus-host-transport.mjs', () => ({ createPlusHostTransport: () => ({}) }));

beforeAll(() => {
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

let view: HTMLElement;
let body: HTMLElement;
beforeEach(() => {
  view = document.createElement('div');
  view.id = 'channelsView';
  const top = document.createElement('div');
  top.className = 'top';
  body = document.createElement('div');
  body.id = 'channelsBody';
  view.append(top, body);
  document.body.append(view);
});
afterEach(() => { view.remove(); vi.restoreAllMocks(); });

function fakeHost(current: Loose) {
  const calls: Array<[string, Loose]> = [];
  const invoke = vi.fn(async (op: string, args: Loose = {}) => {
    calls.push([op, args]);
    if (op === 'bots.get') return current;
    if (op === 'bots.update') return { ...current, ...args, memory: { ...current.memory, ...args.memory } };
    if (op === 'bots.routing') {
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

// 辞書は vitest の中では読まれないので、画面の文言は鍵のまま出る。鍵と構造で見る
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

test('a remote bot page does not mount the PC-wide memory organizer or call the local one', async () => {
  const { host } = fakeHost(bot({ id: 'b_remote', name: 'Fox', memoryStatus: { enabled: true, failure: 'organizer' } }));
  const page = createBotPage(createRoot, host, {
    body,
    getTop: () => view.querySelector<HTMLElement>('.top'),
    getChannelsView: () => view,
  });
  page.show({ kind: 'bot', id: 'b_remote', hostId: 'studio' });
  await vi.waitFor(() => expect(view.querySelector<HTMLInputElement>('#botName')?.value).toBe('Fox'));
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(body.querySelector('.mem-status')).toBeNull();
  expect(body.querySelector('.mem-actions')).toBeNull();
  const ops = host.memoryOps as Loose;
  expect(ops.readEnabled).not.toHaveBeenCalled();
  expect(ops.readStatus).not.toHaveBeenCalled();
  expect(ops.retry).not.toHaveBeenCalled();
  expect(ops.undo).not.toHaveBeenCalled();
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
  let viewHostId: string | null = 'studio';
  const invokeBase = vi.fn(async (op: string, args: Loose = {}) => {
    calls.push({ op, args });
    if (op === 'bots.get') return { id: args.botId, name: args.botId, deletion: { conversations: 0, routines: 0 } };
    return {};
  });
  const delHost: Loose = {
    t: (k: string) => k,
    invokeBase,
    invokeOn: (hostId: string | undefined, op: string, args: Loose = {}) => (
      hostId && hostId !== 'local' ? invokeBase(op, { ...args, hostId }) : invokeBase(op, args)
    ),
    invoke: (op: string, args: Loose = {}) => (
      viewHostId && viewHostId !== 'local' ? invokeBase(op, { ...args, hostId: viewHostId }) : invokeBase(op, args)
    ),
  };
  const delCtrl = createDeleteConfirmation(createRoot, delHost);

  // ほかのホスト（studio）を表示中でも、手元の bot・チャンネル削除は手元（hostId なし）へ送る
  delHost.deleteBot({ id: 'b_local', name: 'Owl', hostId: 'local' });
  await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('.bot-delete-confirm button[type="submit"]')?.disabled).toBe(false));
  document.querySelector<HTMLButtonElement>('.bot-delete-confirm button[type="submit"]')!.click();
  await vi.waitFor(() => expect(document.querySelector('.bot-delete-confirm')).toBeNull());
  expect(calls).toEqual([
    { op: 'bots.get', args: { botId: 'b_local' } },
    { op: 'bots.delete', args: { botId: 'b_local' } },
  ]);

  calls.length = 0;
  delHost.deleteChannel({ id: 'c_local', name: 'dev', archivedAt: 1, hostId: 'local' });
  await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('.bot-delete-confirm button[type="submit"]')).not.toBeNull());
  document.querySelector<HTMLButtonElement>('.bot-delete-confirm button[type="submit"]')!.click();
  await vi.waitFor(() => expect(document.querySelector('.bot-delete-confirm')).toBeNull());
  expect(calls).toEqual([
    { op: 'channels.deleteChannel', args: { channelId: 'c_local' } },
  ]);

  // 逆に手元を表示中でも、studio の bot・チャンネル削除は studio へ送る
  viewHostId = null;
  calls.length = 0;
  delHost.deleteBot({ id: 'b_remote', name: 'Fox', hostId: 'studio' });
  await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('.bot-delete-confirm button[type="submit"]')?.disabled).toBe(false));
  document.querySelector<HTMLButtonElement>('.bot-delete-confirm button[type="submit"]')!.click();
  await vi.waitFor(() => expect(document.querySelector('.bot-delete-confirm')).toBeNull());
  expect(calls).toEqual([
    { op: 'bots.get', args: { botId: 'b_remote', hostId: 'studio' } },
    { op: 'bots.delete', args: { botId: 'b_remote', hostId: 'studio' } },
  ]);

  calls.length = 0;
  delHost.deleteChannel({ id: 'c_remote', name: 'design', archivedAt: 1, hostId: 'studio' });
  await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('.bot-delete-confirm button[type="submit"]')).not.toBeNull());
  document.querySelector<HTMLButtonElement>('.bot-delete-confirm button[type="submit"]')!.click();
  await vi.waitFor(() => expect(document.querySelector('.bot-delete-confirm')).toBeNull());
  expect(calls).toEqual([
    { op: 'channels.deleteChannel', args: { channelId: 'c_remote', hostId: 'studio' } },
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
  page.show({ kind: 'bot', id: 'b_remote', hostId: 'studio' });
  await vi.waitFor(() => expect(view.querySelector<HTMLInputElement>('#botName')?.value).toBe('Fox'));
  view.querySelector<HTMLButtonElement>('.bp-more')!.click();
  const menuItems = host.showMenu.mock.calls.at(-1)?.[2] as Loose[];
  menuItems[0].onClick();
  expect(deleted[0]?.hostId).toBe('studio');
  page.dispose();
});

test('remote bot page hides routine block and publish row while local bot page shows them', async () => {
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

  page.show({ kind: 'bot', id: 'b_remote', hostId: 'studio' });
  routines.show({ kind: 'bot', id: 'b_remote', hostId: 'studio' });
  await vi.waitFor(() => expect(view.querySelector('.bp-publish')).toBeNull());
  expect(view.querySelector<HTMLElement>('#botRoutines')?.hidden).toBe(true);

  page.show({ kind: 'bot', id: 'b1' });
  routines.show({ kind: 'bot', id: 'b1' });
  await vi.waitFor(() => expect(view.querySelector('.bp-publish')).not.toBeNull());
  expect(view.querySelector<HTMLElement>('#botRoutines')?.hidden).toBe(false);

  routines.hide();
  page.dispose();
});

test('remote channel feed omits routines heading button while local channel shows it', async () => {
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
    invoke: (op: string, args: Loose = {}) => invokeBase(op, viewHostId ? { ...args, hostId: viewHostId } : args),
    state: { backends: [], sessions: [] },
    createChannelComposer: (id: string, skills: boolean, tr: any, actions: any) => createChannelComposer(createRoot, id, skills, tr, actions),
    createChannelPosts: (el: HTMLElement, fill: any) => createChannelPosts(createRoot, el, fill),
    navigate: vi.fn(),
    openRoutine: vi.fn(),
    showChannelMenu: vi.fn(),
  };
  const feed = createFeed(host);

  viewHostId = null;
  await feed.show({ kind: 'channel', id: 'c1' });
  await vi.waitFor(() => expect(view.querySelector('.top .ch-routines')).not.toBeNull());

  viewHostId = 'studio';
  await feed.show({ kind: 'channel', id: 'c2', hostId: 'studio' });
  await vi.waitFor(() => expect(title.textContent).toContain('design'));
  expect(view.querySelector('.top .ch-routines')).toBeNull();

  viewHostId = null;
  await feed.show({ kind: 'channel', id: 'c1', hostId: 'local' });
  await vi.waitFor(() => expect(view.querySelector('.top .ch-routines')).not.toBeNull());

  feed.hide();
});

// bot 作成のホスト選択も、local は固定の「この PC」でなく一覧のホスト名で出す（sidebar.mjs の createHostLabel と同じ）
test('the create-bot host picker shows the local host by name, falling back to thisPc only when nameless', async () => {
  const mount = async (localName?: string) => {
    const { host } = fakeHost(bot());
    host.localHost = () => ({ id: 'local', name: localName ?? '' });
    host.remoteHosts = () => ({ studio: { name: 'Studio', online: true } });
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
