// @vitest-environment jsdom
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createBotPage } from '../../web/ui/channels/BotPage';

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

test('the memory auto-learn switch is saved on the bot, not in the global settings', async () => {
  const { calls, page } = await opened(bot());
  const toggle = body.querySelector<HTMLElement>('#botLearnSwitch');
  expect(toggle).not.toBeNull();
  toggle!.click();
  await vi.waitFor(() => expect(calls.some(([op, args]) => op === 'bots.update' && args.memory && 'autoLearn' in args.memory)).toBe(true));
  expect(calls.some(([op]) => op === 'settings.set')).toBe(false);
  page.dispose();
});

test('a bot in a full-scope mode shows all folders and disables the folder controls', async () => {
  const { page } = await opened(bot({ mode: 'bypass', folders: [{ path: '/work', access: 'rw' }] }));
  await vi.waitFor(() => expect(body.querySelector('.bp-folders.all')).not.toBeNull());
  expect(body.textContent).toContain('bot.folders.unlimited');
  page.dispose();
});
