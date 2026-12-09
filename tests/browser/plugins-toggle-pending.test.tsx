// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { SkillsSettings } from '../../web/ui/frame/settings/plugins/SkillsSettings';
import { InstructionsSettings } from '../../web/ui/frame/settings/plugins/InstructionsSettings';
import type { PluginsSource } from '../../web/ui/frame/settings/plugins/shared';

// プラグインの画面のトグルの待ち表示（usePendingToggle）。共通の WholeSwitch・AgentChip を通る全部の画面が同じに動く
const band = vi.hoisted(() => ({ current: null as null | { scope: 'host' | 'folder'; folder?: string } }));
vi.mock('../../web/ui/frame/settings-scope', () => ({ useSettingScope: () => band.current }));

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
  localStorage.clear();
  band.current = { scope: 'host' };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); band.current = null; });

type Handler = (args: any) => unknown;
type Listener = (event: any) => void;
function makeSource(handlers: Record<string, Handler>) {
  const listeners = new Set<Listener>();
  const request = vi.fn(async (command: string, args?: any) => {
    const handler = handlers[command];
    if (!handler && command === 'invoke') return { skills: [] };
    if (!handler) throw new Error(`unexpected command: ${command}`);
    return handler(args ?? {});
  });
  const source: PluginsSource = { request, subscribe: (listener: Listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; } } as PluginsSource;
  const calls = (command: string) => request.mock.calls.filter(c => c[0] === command).map(c => c[1]);
  const emit = (event: unknown) => { for (const l of [...listeners]) l(event); };
  return { source, request, calls, emit };
}

function deferred<T = void>() {
  let resolve!: (value: T) => void; let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const docRow = (on: boolean) => ({
  key: 'review', name: 'review', cells: { claude: { on } }, anyOn: on, rowSwitchOn: on, rowChangeableOn: on, rowNextOn: !on, from: null,
});
const grid = (on: boolean) => ({ agents: ['claude'], rows: [docRow(on)] });
// 2 つのエージェントのうち claude だけを切り替える（行は入のまま残り、アイコンも消えない）
const agentGrid = (on: boolean) => ({
  agents: ['claude', 'codex'],
  rows: [{ ...docRow(true), cells: { claude: { on }, codex: { on: true } } }],
});

const rowSwitch = (container: HTMLElement) => container.querySelector('.cx-row .cx-sw') as HTMLElement;
const chip = (container: HTMLElement) => container.querySelector('.cx-row [data-agent="claude"]') as HTMLElement;
const mark = (el: HTMLElement) => el.querySelector('.run');

test('行のスイッチ: 押すとすぐ切り替わって回る印が出て、押せず、読み直しが終わると戻る', async () => {
  let on = true;
  const write = deferred();
  const { source, calls } = makeSource({
    docMatrix: () => grid(on),
    setDocRow: async () => { await write.promise; on = false; return {}; },
  });
  const { container } = render(<SkillsSettings source={source} />);
  await screen.findByText('review');
  const sw = rowSwitch(container);
  expect(sw.getAttribute('aria-pressed')).toBe('true');
  expect(mark(sw)).toBeNull();

  fireEvent.click(sw);
  // 保存がまだ終わっていなくても、押した側へ切り替わり、回る印が出る
  expect(sw.getAttribute('aria-pressed')).toBe('false');
  expect(sw.getAttribute('aria-busy')).toBe('true');
  expect(mark(sw)).not.toBeNull();
  // 待っている間は押しても何も送らない
  fireEvent.click(sw);
  fireEvent.click(sw);
  await act(async () => { await Promise.resolve(); });
  expect(calls('setDocRow')).toHaveLength(1);
  // 待ちの文字は出さない（印だけ）
  expect(sw.textContent).toBe('');

  write.resolve();
  await waitFor(() => expect(sw.getAttribute('aria-busy')).toBeNull());
  expect(mark(sw)).toBeNull();
  expect(sw.getAttribute('aria-pressed')).toBe('false');
  // 終わったらまた押せる
  fireEvent.click(sw);
  await waitFor(() => expect(calls('setDocRow')).toHaveLength(2));
});

test('行のスイッチ: 保存に失敗したら元の位置に戻り、失敗の知らせを出す', async () => {
  const write = deferred();
  const { source } = makeSource({
    docMatrix: () => grid(true),
    setDocRow: async () => { await write.promise; return {}; },
  });
  const { container } = render(<SkillsSettings source={source} />);
  await screen.findByText('review');
  const sw = rowSwitch(container);
  fireEvent.click(sw);
  expect(sw.getAttribute('aria-pressed')).toBe('false');
  expect(sw.getAttribute('aria-busy')).toBe('true');

  write.reject(new Error('disk full'));
  await waitFor(() => expect(sw.getAttribute('aria-busy')).toBeNull());
  expect(sw.getAttribute('aria-pressed')).toBe('true');
  expect(mark(sw)).toBeNull();
  const alert = await screen.findByRole('alert');
  expect(alert.className).toContain('bad');
  // 戻ったら押し直せる
  fireEvent.click(sw);
  expect(sw.getAttribute('aria-busy')).toBe('true');
});

test('エージェントのアイコン: 押すとすぐ切り替わって回る印が出て、押せず、終わると戻る。失敗したら元に戻る', async () => {
  let on = true;
  const write = deferred();
  let fail = false;
  const { source, calls } = makeSource({
    docMatrix: () => agentGrid(on),
    setDocAgent: async () => { await write.promise; if (fail) throw new Error('nope'); on = false; return {}; },
  });
  const { container } = render(<SkillsSettings source={source} />);
  await screen.findByText('review');
  const icon = chip(container);
  expect(icon.getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(icon);
  expect(icon.getAttribute('aria-pressed')).toBe('false');
  expect(icon.getAttribute('aria-busy')).toBe('true');
  expect(mark(icon)).not.toBeNull();
  fireEvent.click(icon);
  expect(calls('setDocAgent')).toHaveLength(1);
  write.resolve();
  await waitFor(() => expect(icon.getAttribute('aria-busy')).toBeNull());
  expect(mark(icon)).toBeNull();
  expect(icon.getAttribute('aria-pressed')).toBe('false');
});

test('エージェントのアイコン: 保存に失敗したら元の位置に戻る', async () => {
  const write = deferred();
  const { source } = makeSource({
    docMatrix: () => agentGrid(true),
    setDocAgent: async () => { await write.promise; throw new Error('nope'); },
  });
  const { container } = render(<SkillsSettings source={source} />);
  await screen.findByText('review');
  const icon = chip(container);
  fireEvent.click(icon);
  expect(icon.getAttribute('aria-pressed')).toBe('false');
  write.resolve();
  await waitFor(() => expect(icon.getAttribute('aria-busy')).toBeNull());
  expect(icon.getAttribute('aria-pressed')).toBe('true');
  expect((await screen.findByRole('alert')).className).toContain('bad');
});

test('保存のあとの読み直しは 1 回: 保存の知らせと保存した側の読み直しが重なっても、一覧は 1 回しか読まない', async () => {
  let on = true;
  const ctx = makeSource({
    docMatrix: () => grid(on),
    setDocRow: async () => { on = false; return {}; },
  });
  // 保存が済むと、サーバーは設定の変更を知らせる（保存の返事より先に届く）
  const request = ctx.request.getMockImplementation()!;
  ctx.request.mockImplementation(async (command: string, args?: any) => {
    const result = await request(command, args);
    if (command === 'setDocRow') ctx.emit({ type: 'settingsChanged', keys: ['context'] });
    return result;
  });
  const { container } = render(<SkillsSettings source={ctx.source} />);
  await screen.findByText('review');
  const before = ctx.calls('docMatrix').length;
  const sw = rowSwitch(container);
  fireEvent.click(sw);
  await waitFor(() => expect(sw.getAttribute('aria-busy')).toBeNull());
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
  expect(sw.getAttribute('aria-pressed')).toBe('false');
  expect(ctx.calls('docMatrix').length - before).toBe(1);
});

test('指示のスイッチ: 待っている間は回る印を出して押せず、失敗したら元の位置に戻る', async () => {
  const write = deferred();
  const item = { id: 'a', name: 'A', body: '', target: 'all', agents: ['claude'], on: true, tag: 'custom' };
  const state = { items: [item], agents: [{ id: 'claude', label: 'Claude' }], routing: true, total: 1 };
  const { source, calls } = makeSource({
    docMatrix: () => ({ agents: ['claude'], rows: [] }),
    plyInstructions: () => state,
    setPlyInstructions: async () => { await write.promise; throw new Error('readonly'); },
  });
  const { container } = render(<InstructionsSettings source={source} />);
  await screen.findByText('A');
  const sw = container.querySelector('.cx-ply .cx-row .cx-sw') as HTMLElement;
  expect(sw.getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(sw);
  expect(sw.getAttribute('aria-pressed')).toBe('false');
  expect(sw.getAttribute('aria-busy')).toBe('true');
  expect(mark(sw)).not.toBeNull();
  fireEvent.click(sw);
  expect(calls('setPlyInstructions')).toHaveLength(1);
  write.resolve();
  await waitFor(() => expect(sw.getAttribute('aria-busy')).toBeNull());
  expect(sw.getAttribute('aria-pressed')).toBe('true');
  expect(mark(sw)).toBeNull();
});
