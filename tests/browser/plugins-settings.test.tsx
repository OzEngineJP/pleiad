// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { desktopSettingsEntries } from '../../web/ui/frame/desktopSettings';
import { InstructionsSettings } from '../../web/ui/frame/settings/plugins/InstructionsSettings';
import { SkillsSettings } from '../../web/ui/frame/settings/plugins/SkillsSettings';
import { McpSettings } from '../../web/ui/frame/settings/plugins/McpSettings';
import { HooksSettings } from '../../web/ui/frame/settings/plugins/HooksSettings';
import { ExternalCli } from '../../web/ui/frame/settings/plugins/ServicesSettings';
import { buildValue, joinCommand, splitCommand } from '../../web/ui/frame/settings/plugins/mcpValue';
import type { PluginsSource } from '../../web/ui/frame/settings/plugins/shared';

// この環境では辞書ファイルを読めず、文は訳のキーのまま出る（ほかの画面の試験と同じ）。文面そのものは辞書のファイルで確かめる
// 帯が渡す範囲。テストごとに差し替える
const band = vi.hoisted(() => ({ current: null as null | { scope: 'account' | 'host' | 'folder'; folder?: string } }));
vi.mock('../../web/ui/frame/settings-scope', () => ({ useSettingScope: () => band.current }));

const FOLDER = 'D:/demo/app';
const HOST = { scope: 'host' as const };
const ACCOUNT = { scope: 'account' as const };
const IN_FOLDER = { scope: 'folder' as const, folder: FOLDER };
const NO_FOLDER = { scope: 'folder' as const };

beforeEach(() => {
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function showModal() { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function close() { this.removeAttribute('open'); };
  }
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); band.current = null; });

type Handler = (args: any) => unknown;
function makeSource(handlers: Record<string, Handler>) {
  const request = vi.fn(async (command: string, args?: any) => {
    const handler = handlers[command];
    if (!handler && command === 'invoke') return { skills: [] };
    if (!handler) throw new Error(`unexpected command: ${command}`);
    return handler(args ?? {});
  });
  const source: PluginsSource = { request };
  return { source, request, commands: () => request.mock.calls.map(c => c[0] as string) };
}

const docRow = (key: string, extra: Record<string, unknown> = {}) => ({
  key, name: key, cells: { claude: { on: true } }, anyOn: true, rowSwitchOn: true, rowChangeableOn: true, rowNextOn: false, from: null, ...extra,
});
const docGrid = (rows: unknown[]) => ({ agents: ['claude'], rows });
const plyState = { items: [{ id: 'a', name: '共通の決まり', body: '本文', target: 'all', on: true, tag: 'custom', agents: ['claude'] }], agents: [{ id: 'claude', label: 'Claude' }], routing: true, total: 10 };

test('desktopSettingsEntries: プラグインは 1 つのページで、アカウント・この PC・フォルダーの範囲を持つ', () => {
  const { source } = makeSource({});
  const entries = desktopSettingsEntries({ context: source }, key => key);
  expect(entries.map(e => e.id)).toEqual(['plugins']);
  expect(entries[0].scopes).toEqual(['account', 'host', 'folder']);
  expect(desktopSettingsEntries({}, key => key).some(e => e.id === 'plugins')).toBe(false);
});

test('Skills: Pleiad に登録する欄に「Skill を追加」を出し、エージェントの Skill が無い案内も出す', async () => {
  band.current = HOST;
  const { source, request } = makeSource({ docMatrix: () => docGrid([]) });
  const { container } = render(<SkillsSettings source={source} />);
  expect(await screen.findByText('settings.plugins.skillsEmpty')).toBeDefined();
  const add = container.querySelector('.cx-add');
  expect(add?.textContent).toBe('settings.plugins.skillAdd');
  expect(add?.querySelector('svg path')?.getAttribute('d')).toBe('M12 5v14M5 12h14');
  expect(request).toHaveBeenCalledWith('docMatrix', { kind: 'skill', place: 'default' });
});

test('Skills: 追加の流れはインラインのカードで、選んだ範囲を savePleiadSkill の scope に入れる', async () => {
  band.current = ACCOUNT;
  const { source, request } = makeSource({ docMatrix: () => docGrid([]) });
  const { container } = render(<SkillsSettings source={source} />);
  await screen.findByText('settings.plugins.pleiadSkillsEmpty');
  // ファイルの Skill の決まりにはアカウントの層が無いので、一覧も読みも無い
  expect(screen.queryByText('settings.plugins.skillFilesTitle')).toBeNull();
  expect(request.mock.calls.some(c => c[0] === 'docMatrix')).toBe(false);
  fireEvent.click(container.querySelector('.cx-add') as HTMLElement);
  const form = await waitFor(() => container.querySelector('form.mcp-form') as HTMLFormElement);
  expect(form.querySelector('.cx-khead .tbtn')).not.toBeNull();
  const inputs = [...form.querySelectorAll('input')] as HTMLInputElement[];
  fireEvent.change(inputs[0], { target: { value: 'daily-report' } });
  fireEvent.change(inputs[1], { target: { value: '日報を作る' } });
  fireEvent.change(form.querySelector('textarea') as HTMLTextAreaElement, { target: { value: '手順' } });
  fireEvent.submit(form);
  await waitFor(() => expect(request.mock.calls.some(c => c[0] === 'invoke' && c[1]?.op === 'context.savePleiadSkill')).toBe(true));
  const call = request.mock.calls.find(c => c[0] === 'invoke' && c[1]?.op === 'context.savePleiadSkill');
  expect(call?.[1]?.args).toMatchObject({ name: 'daily-report', description: '日報を作る', body: '手順', scope: 'account', on: true });
});

test('Skills: アカウントの範囲ではアカウントの Skill だけを出し、切り替えは account の層へ書く', async () => {
  band.current = ACCOUNT;
  const rows = [
    { name: 'acct', description: 'account', source: 'account', on: true, places: 'all' },
    { name: 'host-only', description: 'host', source: 'host', on: true, places: 'all' },
  ];
  const { source, request } = makeSource({
    docMatrix: () => docGrid([]),
    invoke: ({ op }: any) => (op === 'context.pleiadSkills' ? { skills: rows } : 'acct'),
  });
  const { container } = render(<SkillsSettings source={source} />);
  await screen.findByText('acct');
  expect(container.querySelector('.cx-pleiad-skills')?.textContent).toContain('acct');
  expect(container.querySelector('.cx-pleiad-skills')?.textContent).not.toContain('host-only');
  fireEvent.click(container.querySelector('.cx-pleiad-skills [data-key="acct"] .cx-sw') as HTMLElement);
  await waitFor(() => expect(request.mock.calls.some(c => c[0] === 'invoke' && c[1]?.op === 'context.setPleiadSkill')).toBe(true));
  const call = request.mock.calls.find(c => c[0] === 'invoke' && c[1]?.op === 'context.setPleiadSkill');
  expect(call?.[1]?.args).toEqual({ name: 'acct', scope: 'account', on: false });
});

test('Skills: 切った Skill の編集で on を送らない（編集で勝手に入にならない）', async () => {
  band.current = HOST;
  const rows = [{ name: 'mine', description: '説明', source: 'host', on: false, places: 'all' }];
  const { source, request } = makeSource({
    docMatrix: () => docGrid([]),
    invoke: ({ op }: any) => (op === 'context.pleiadSkills' ? { skills: rows, name: 'mine', description: '説明', body: '手順', source: 'host' } : 'mine'),
  });
  const { container } = render(<SkillsSettings source={source} />);
  await screen.findByText('mine');
  fireEvent.click(container.querySelector('.cx-pleiad-skills [data-key="mine"] .cx-tog') as HTMLElement);
  const editButton = await waitFor(() => screen.getByText('settings.plugins.skillEdit'));
  fireEvent.click(editButton);
  await waitFor(() => expect(container.querySelector('form.mcp-form')).not.toBeNull());
  const form = container.querySelector('form.mcp-form') as HTMLFormElement;
  fireEvent.change(form.querySelector('textarea') as HTMLTextAreaElement, { target: { value: '手順を直した' } });
  fireEvent.submit(form);
  await waitFor(() => expect(request.mock.calls.some(c => c[1]?.op === 'context.savePleiadSkill')).toBe(true));
  const args = request.mock.calls.find(c => c[1]?.op === 'context.savePleiadSkill')?.[1]?.args;
  expect(args).toMatchObject({ name: 'mine', body: '手順を直した', scope: 'host' });
  expect('on' in args).toBe(false);
});

test('Skills: アカウントの範囲では、この PC の上書きを除いたアカウントの層の値でスイッチを出し、上書きを注記する', async () => {
  band.current = ACCOUNT;
  // アカウントの層は入、この PC は切に上書き（重ねた値は切）
  const rows = [{ name: 'acct', description: 'account', source: 'account', on: false, places: 'all', layers: { account: { on: true }, host: { on: false } } }];
  const { source, request } = makeSource({
    docMatrix: () => docGrid([]),
    invoke: ({ op }: any) => (op === 'context.pleiadSkills' ? { skills: rows } : 'acct'),
  });
  const { container } = render(<SkillsSettings source={source} />);
  await screen.findByText('acct');
  const row = container.querySelector('.cx-pleiad-skills [data-key="acct"]') as HTMLElement;
  expect(row.className).not.toContain('off');
  expect(row.textContent).toContain('settings.plugins.hostOverrideOff');
  fireEvent.click(row.querySelector('.cx-sw') as HTMLElement);
  await waitFor(() => expect(request.mock.calls.some(c => c[1]?.op === 'context.setPleiadSkill')).toBe(true));
  expect(request.mock.calls.find(c => c[1]?.op === 'context.setPleiadSkill')?.[1]?.args).toEqual({ name: 'acct', scope: 'account', on: false });
});

test('Skills: この PC の同名の Skill が覆っていても、アカウントの範囲ではアカウントの Skill の行を出して注記する', async () => {
  band.current = ACCOUNT;
  const rows = [{ name: 'same', description: 'host', source: 'host', shadows: true, on: true, places: 'all', layers: { account: null, host: { on: true } } }];
  const { source } = makeSource({
    docMatrix: () => docGrid([]),
    invoke: ({ op }: any) => (op === 'context.pleiadSkills' ? { skills: rows } : 'same'),
  });
  const { container } = render(<SkillsSettings source={source} />);
  await screen.findByText('same');
  const row = container.querySelector('.cx-pleiad-skills [data-key="same"]') as HTMLElement;
  expect(row.textContent).toContain('settings.plugins.skillShadowed');
  expect(row.querySelector('.cx-sw')).toBeNull();
});

test('指示: アカウントの範囲では、この PC の上書きを除いた値でスイッチを出し、利用者が追加した指示に既定値へのリセットは出さない', async () => {
  band.current = ACCOUNT;
  const base = plyState.items[0];
  const state = { ...plyState, items: [
    // この PC で切に上書き（アカウントの層は入）
    { ...base, id: 'o', name: '上書きされた決まり', on: false, layer: { account: true, host: true, accountOn: true, from: { on: 'host' }, changed: { account: false, host: true } } },
    // アカウントも切で、この PC も切（アカウントの層の値は切。重ねた値の逆ではない）
    { ...base, id: 'p', name: '両方切の決まり', on: false, layer: { account: true, host: true, accountOn: false, from: { on: 'host' }, changed: { account: false, host: false } } },
    { ...base, id: 'u', name: 'アカウントの指示', on: true, layer: { account: true, host: false, accountOn: true, from: { on: 'account', body: 'account' }, changed: { account: false, host: false } } },
  ] };
  const { source, request } = makeSource({ plyInstructions: () => state, docMatrix: () => docGrid([]), setPlyInstructions: () => state });
  const { container } = render(<InstructionsSettings source={source} />);
  await screen.findByText('上書きされた決まり');
  const over = container.querySelector('[data-id="o"]') as HTMLElement;
  expect(over.className).not.toContain('off');
  expect(over.textContent).toContain('settings.plugins.hostOverrideOff');
  fireEvent.click(over.querySelector('.cx-sw') as HTMLElement);
  await waitFor(() => expect(request).toHaveBeenCalledWith('setPlyInstructions', { action: 'toggle', id: 'o', on: false, scope: 'account' }));
  const both = container.querySelector('[data-id="p"]') as HTMLElement;
  expect(both.className).toContain('off');
  fireEvent.click(both.querySelector('.cx-sw') as HTMLElement);
  await waitFor(() => expect(request).toHaveBeenCalledWith('setPlyInstructions', { action: 'toggle', id: 'p', on: true, scope: 'account' }));
  expect(container.querySelector('.setting-row-reset')).toBeNull();
  fireEvent.click(container.querySelector('[data-id="u"] .cx-open') as HTMLElement);
  const row = container.querySelector('[data-id="u"]') as HTMLElement;
  const peek = row.parentElement!.querySelector('.cx-peek') as HTMLElement;
  expect(peek.textContent).toContain('context.ply.delete');
  expect(peek.textContent).not.toContain('context.ply.reset');
  expect(row.textContent).not.toContain('context.ply.badge.default');
  expect(row.textContent).not.toContain('context.ply.badge.modified');
});

test('指示: この PC の範囲では、この PC で変えた行だけに「アカウントの値に戻す」を出し、action revert・scope host で書く', async () => {
  band.current = HOST;
  const base = plyState.items[0];
  const state = { ...plyState, items: [
    { ...base, id: 'o', name: '上書きされた決まり', on: false, layer: { account: true, host: true, accountOn: true, from: { on: 'host' }, changed: { account: false, host: true } } },
    { ...base, id: 'u', name: 'アカウントの指示', on: true, layer: { account: true, host: false, accountOn: true, from: { on: 'account', body: 'account' }, changed: { account: false, host: false } } },
  ] };
  const { source, request } = makeSource({ plyInstructions: () => state, docMatrix: () => docGrid([]), setPlyInstructions: () => state });
  const { container } = render(<InstructionsSettings source={source} />);
  await screen.findByText('上書きされた決まり');
  expect(container.querySelector('[data-id="u"] .setting-row-reset')).toBeNull();
  const reset = container.querySelector('[data-id="o"] .setting-row-reset') as HTMLElement;
  expect(reset.getAttribute('title')).toBe('pattern.settingRow.resetNamed');
  fireEvent.click(reset);
  await waitFor(() => expect(request).toHaveBeenCalledWith('setPlyInstructions', { action: 'revert', id: 'o', scope: 'host' }));
  expect((await screen.findByRole('status')).textContent).toContain('context.scope.reverted');
});

test('指示: 本文に強調語や旧い名前があると入力欄の下に知らせを出し、普通の文では出さない（保存は止めない）', async () => {
  band.current = ACCOUNT;
  const { source } = makeSource({ plyInstructions: () => plyState, docMatrix: () => docGrid([]), setPlyInstructions: () => plyState });
  const { container } = render(<InstructionsSettings source={source} />);
  await screen.findByText(plyState.items[0].name);
  fireEvent.click(container.querySelector('.cx-add') as HTMLElement);
  const form = await waitFor(() => container.querySelector('form.ply-form') as HTMLFormElement);
  const body = form.querySelector('textarea') as HTMLTextAreaElement;
  fireEvent.change(body, { target: { value: '普通に短く書く' } });
  expect(container.textContent).not.toContain('context.ply.sheet.lint');
  fireEvent.change(body, { target: { value: 'IMPORTANT: 必ず確認する' } });
  expect(container.textContent).toContain('context.ply.sheet.lint');
});

test('指示: アカウントの範囲では書き込みに scope account を付け、この PC だけの custom は畳みの中へ分ける（スイッチを持たない）', async () => {
  band.current = ACCOUNT;
  const state = { ...plyState, items: [
    { ...plyState.items[0], id: 'a', name: 'アカウントの決まり', layer: { account: true, host: false } },
    { ...plyState.items[0], id: 'h', name: 'この PC だけの決まり', layer: { account: false, host: true } },
  ] };
  const { source, request } = makeSource({ plyInstructions: () => state, docMatrix: () => docGrid([]), setPlyInstructions: () => state });
  const { container } = render(<InstructionsSettings source={source} />);
  await screen.findByText('アカウントの決まり');
  // アカウントの行は主の一覧、この PC だけの行は閉じた畳みの中（主の一覧の並べ替えにも入らない）
  const fold = container.querySelector('details.cx-fold.cx-host-only') as HTMLDetailsElement;
  expect(fold.open).toBe(false);
  expect(fold.querySelector('summary')?.textContent).toBe('settings.plugins.hostOnlyFold');
  const hostRow = fold.querySelector('[data-id="h"]') as HTMLElement;
  expect(hostRow.textContent).toContain('この PC だけの決まり');
  expect(container.querySelectorAll('.cx-list > .cx-item [data-id="h"]')).toHaveLength(0);
  expect(hostRow.querySelector('.cx-sw')).toBeNull();
  expect(hostRow.querySelector('.tmove')).toBeNull();
  // アカウントの範囲ではアカウントの印を重ねない
  expect(container.querySelector('[data-id="a"]')?.textContent).not.toContain('pattern.scope.account');
  expect(container.querySelector('[data-id="a"] .tmove .tbtn')).not.toBeNull();
  fireEvent.click(container.querySelector('[data-id="a"] .cx-sw') as HTMLElement);
  await waitFor(() => expect(request).toHaveBeenCalledWith('setPlyInstructions', { action: 'toggle', id: 'a', on: false, scope: 'account' }));
  expect(request.mock.calls.some(c => c[0] === 'setPlyInstructions' && c[1]?.id === 'h')).toBe(false);
});

test('指示: アカウントの範囲で、この PC だけの指示が無ければ畳みを出さない', async () => {
  band.current = ACCOUNT;
  const state = { ...plyState, items: [{ ...plyState.items[0], layer: { account: true, host: false } }] };
  const { source } = makeSource({ plyInstructions: () => state, docMatrix: () => docGrid([]) });
  const { container } = render(<InstructionsSettings source={source} />);
  await screen.findByText('共通の決まり');
  expect(container.querySelector('.cx-host-only')).toBeNull();
});

test('指示: 「アカウントに移す」は action move・to account で書き、移しているあいだは押し直せず、文言は変えない', async () => {
  band.current = ACCOUNT;
  const before = { ...plyState, items: [
    { ...plyState.items[0], id: 'a', name: 'アカウントの決まり', layer: { account: true, host: false } },
    { ...plyState.items[0], id: 'h', name: 'この PC だけの決まり', layer: { account: false, host: true } },
    { ...plyState.items[0], id: 'k', name: 'もう一つの決まり', layer: { account: false, host: true } },
  ] };
  const after = { ...before, items: before.items.map(i => (i.id === 'h' ? { ...i, layer: { account: true, host: false } } : i)) };
  let release: (v: unknown) => void = () => {};
  const pending = new Promise(resolve => { release = resolve; });
  const { source, request } = makeSource({
    plyInstructions: () => before, docMatrix: () => docGrid([]),
    setPlyInstructions: () => pending,
  });
  const { container } = render(<InstructionsSettings source={source} />);
  await screen.findByText('アカウントの決まり');
  const fold = container.querySelector('details.cx-host-only') as HTMLDetailsElement;
  fold.open = true;
  const buttons = () => [...fold.querySelectorAll('button')].filter(b => b.textContent === 'settings.plugins.moveToAccount') as HTMLButtonElement[];
  expect(buttons()).toHaveLength(2);
  expect(buttons()[0].getAttribute('aria-label')).toBe('settings.plugins.moveToAccountAria');
  fireEvent.click(buttons()[0]);
  await waitFor(() => expect(request).toHaveBeenCalledWith('setPlyInstructions', { action: 'move', id: 'h', to: 'account', scope: 'account' }));
  // 待っているあいだ: 押した要素の中で回る印だけが増え、文言は同じ。どの移すボタンも押し直せない
  await waitFor(() => expect(buttons()[0].getAttribute('aria-busy')).toBe('true'));
  expect(buttons()[0].querySelector('.run')).not.toBeNull();
  expect(buttons()[0].textContent).toBe('settings.plugins.moveToAccount');
  expect(buttons().every(b => b.disabled)).toBe(true);
  fireEvent.click(buttons()[0]);
  fireEvent.click(buttons()[1]);
  expect(request.mock.calls.filter(c => c[0] === 'setPlyInstructions')).toHaveLength(1);
  release(after);
  // 移し終えたら畳みの外（アカウントの一覧）へ出て、着いた印（sk-arrive）が付く
  await waitFor(() => expect(container.querySelector('.cx-host-only [data-id="h"]')).toBeNull());
  expect(container.querySelector('.cx-list > .cx-item.sk-arrive [data-id="h"]')).not.toBeNull();
});

test('指示: 畳みを開いたかどうかは、移したあいだも画面を開いているあいだ覚えている', async () => {
  band.current = ACCOUNT;
  const state = { ...plyState, items: [
    { ...plyState.items[0], id: 'a', layer: { account: true, host: false } },
    { ...plyState.items[0], id: 'h', name: 'この PC だけの決まり', layer: { account: false, host: true } },
    { ...plyState.items[0], id: 'k', name: 'もう一つの決まり', layer: { account: false, host: true } },
  ] };
  const after = { ...state, items: state.items.map(i => (i.id === 'h' ? { ...i, layer: { account: true, host: false } } : i)) };
  const { source } = makeSource({ plyInstructions: () => state, docMatrix: () => docGrid([]), setPlyInstructions: () => after });
  const { container } = render(<InstructionsSettings source={source} />);
  await screen.findByText('この PC だけの決まり', { selector: '.nm' }).catch(() => null);
  const fold = () => container.querySelector('details.cx-host-only') as HTMLDetailsElement;
  await waitFor(() => expect(fold()).not.toBeNull());
  expect(fold().open).toBe(false);
  fold().open = true;
  fireEvent(fold(), new Event('toggle'));
  const first = [...fold().querySelectorAll('button')].find(b => b.textContent === 'settings.plugins.moveToAccount') as HTMLElement;
  fireEvent.click(first);
  await waitFor(() => expect(container.querySelector('.cx-host-only [data-id="h"]')).toBeNull());
  expect(fold().open).toBe(true);
  expect(fold().querySelector('summary')?.textContent).toBe('settings.plugins.hostOnlyFold');
});

test('指示: 「この PC だけにする」は確認の窓を出し、確かめたら leaveAccount を付けて書く（取り消しでは書かない）', async () => {
  band.current = ACCOUNT;
  const before = { ...plyState, items: [{ ...plyState.items[0], id: 'u-1', name: 'アカウントの決まり', tag: 'custom' as const, layer: { account: true, host: false } }] };
  const after = { ...before, items: [{ ...before.items[0], layer: { account: false, host: true } }] };
  const { source, request } = makeSource({ plyInstructions: () => before, docMatrix: () => docGrid([]), setPlyInstructions: () => after });
  const { container } = render(<InstructionsSettings source={source} />);
  await screen.findByText('アカウントの決まり');
  fireEvent.click(container.querySelector('[data-id="u-1"] .cx-open') as HTMLElement);
  const leave = await waitFor(() => screen.getByLabelText('settings.plugins.moveToHostAria'));
  fireEvent.click(leave);
  // 窓が出るだけで、まだ書かない
  const dialog = await waitFor(() => document.querySelector('.confirm-dialog') as HTMLElement);
  expect(dialog.textContent).toContain('secrets.leave.title');
  expect(request.mock.calls.some(c => c[0] === 'setPlyInstructions')).toBe(false);
  fireEvent.click(dialog.querySelector('button[type="submit"]') as HTMLElement);
  await waitFor(() => expect(request).toHaveBeenCalledWith('setPlyInstructions', { action: 'move', id: 'u-1', to: 'host', leaveAccount: true, scope: 'account' }));
  await waitFor(() => expect(document.querySelector('.confirm-dialog')).toBeNull());
});

test('指示: この PC の範囲の custom は「アカウントに移す」を出し、フォルダーの範囲には移す操作が無い', async () => {
  const state = { ...plyState, items: [
    { ...plyState.items[0], id: 'u-h', name: 'この PC の決まり', tag: 'custom' as const, layer: { account: false, host: true } },
    { ...plyState.items[0], id: 'u-a', name: 'アカウントの決まり', tag: 'custom' as const, layer: { account: true, host: false } },
  ] };
  band.current = HOST;
  const host = makeSource({ plyInstructions: () => state, docMatrix: () => docGrid([]), setPlyInstructions: () => state });
  const hostView = render(<InstructionsSettings source={host.source} />);
  await screen.findByText('この PC の決まり');
  expect(hostView.container.querySelector('.cx-host-only')).toBeNull();
  // アカウントの層にもある行には、この PC の範囲でも移す操作を出さない
  fireEvent.click(hostView.container.querySelector('[data-id="u-a"] .cx-open') as HTMLElement);
  expect(hostView.container.querySelectorAll('[aria-label="settings.plugins.moveToAccountAria"]')).toHaveLength(0);
  fireEvent.click(hostView.container.querySelector('[data-id="u-h"] .cx-open') as HTMLElement);
  const peek = (hostView.container.querySelector('[data-id="u-h"]') as HTMLElement).parentElement!.querySelector('.cx-peek') as HTMLElement;
  expect([...peek.querySelectorAll('.btn')].map(b => b.textContent)).toEqual(['context.ply.edit', 'settings.plugins.moveToAccount', 'context.ply.delete']);
  fireEvent.click(peek.querySelector('[aria-label="settings.plugins.moveToAccountAria"]') as HTMLElement);
  await waitFor(() => expect(host.request).toHaveBeenCalledWith('setPlyInstructions', { action: 'move', id: 'u-h', to: 'account', scope: 'host' }));
  hostView.unmount();

  band.current = IN_FOLDER;
  const folder = makeSource({ plyInstructions: () => state, docMatrix: () => docGrid([]) });
  const folderView = render(<InstructionsSettings source={folder.source} />);
  await screen.findByText('この PC の決まり');
  expect(folderView.container.querySelector('.cx-host-only')).toBeNull();
  fireEvent.click(folderView.container.querySelector('[data-id="u-h"] .cx-open') as HTMLElement);
  expect(folderView.container.textContent).not.toContain('settings.plugins.moveToAccount');
  expect(folderView.container.textContent).not.toContain('secrets.leave.confirm');
});

test('指示: この PC だけの custom は、この PC の範囲ではそのまま切り替えられる', async () => {
  band.current = HOST;
  const custom = { ...plyState.items[0], id: 'h', name: 'この PC だけの決まり', tag: 'custom' as const, layer: { account: false, host: true } };
  const state = { ...plyState, items: [custom] };
  const { source, request } = makeSource({ plyInstructions: () => state, docMatrix: () => docGrid([]), setPlyInstructions: () => state });
  const { container } = render(<InstructionsSettings source={source} />);
  await screen.findByText('この PC だけの決まり');
  const hostSwitch = container.querySelector('[data-id="h"] .cx-sw') as HTMLElement;
  expect(hostSwitch.getAttribute('aria-disabled')).toBeNull();
  fireEvent.click(hostSwitch);
  await waitFor(() => expect(request).toHaveBeenCalledWith('setPlyInstructions', { action: 'toggle', id: 'h', on: false, scope: 'host' }));
});

test('指示: custom の切り替えはアカウントでは account の層、この PC では host の層へ書く。フォルダーでは切り替えない', async () => {
  const custom = { ...plyState.items[0], id: 'u-custom1', tag: 'custom' as const, layer: { account: true, host: false } };
  for (const [scope, expected, write] of [[ACCOUNT, 'account', true], [HOST, 'host', true], [IN_FOLDER, null, false]] as const) {
    band.current = scope;
    const state = { ...plyState, items: [custom] };
    const { source, request } = makeSource({ plyInstructions: () => state, docMatrix: () => docGrid([]), setPlyInstructions: () => state });
    const { container, unmount } = render(<InstructionsSettings source={source} />);
    await screen.findByText('共通の決まり');
    fireEvent.click(container.querySelector('[data-id="u-custom1"] .cx-sw') as HTMLElement);
    if (write) await waitFor(() => expect(request).toHaveBeenCalledWith('setPlyInstructions', { action: 'toggle', id: 'u-custom1', on: false, scope: expected }));
    else {
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(request.mock.calls.some(c => c[0] === 'setPlyInstructions')).toBe(false);
    }
    unmount();
  }
});

test('帯の範囲が書き込み先の層と一致する: この PC は place=default・cwd なし、フォルダーは絶対パス', async () => {
  const host = makeSource({ docMatrix: () => docGrid([docRow('review')]) });
  band.current = HOST;
  const first = render(<SkillsSettings source={host.source} />);
  await screen.findByText('review');
  expect(host.request).toHaveBeenCalledWith('docMatrix', { kind: 'skill', place: 'default' });
  fireEvent.click(first.container.querySelector('.cx-sw') as HTMLElement);
  await waitFor(() => expect(host.commands()).toContain('setDocRow'));
  expect(host.request).toHaveBeenCalledWith('setDocRow', { kind: 'skill', key: 'review', on: false, place: 'default' });
  first.unmount();

  const inFolder = makeSource({ docMatrix: () => docGrid([docRow('review')]) });
  band.current = IN_FOLDER;
  const second = render(<SkillsSettings source={inFolder.source} />);
  await screen.findByText('review');
  expect(inFolder.request).toHaveBeenCalledWith('docMatrix', { kind: 'skill', cwd: FOLDER, place: FOLDER });
  fireEvent.click(second.container.querySelector('.cx-sw') as HTMLElement);
  await waitFor(() => expect(inFolder.commands()).toContain('setDocRow'));
  expect(inFolder.request).toHaveBeenCalledWith('setDocRow', { kind: 'skill', key: 'review', on: false, place: FOLDER, cwd: FOLDER });
});

test('受け継ぎの表示: 変えた行だけに「変更」の印と戻すがある。変えていない行は、親のフォルダーから受け継いだときだけ元の名前を出す', async () => {
  band.current = IN_FOLDER;
  const rows = [docRow('inherited'), docRow('fromParent', { ruleFrom: 'D:/work' }), docRow('edited', { changedHere: true, from: null })];
  const { source, request } = makeSource({ docMatrix: () => docGrid(rows), revertDocRows: () => ({}) });
  const { container } = render(<SkillsSettings source={source} />);
  await screen.findByText('edited');
  const inherited = container.querySelector('[data-key="inherited"]') as HTMLElement;
  const edited = container.querySelector('[data-key="edited"]') as HTMLElement;
  expect(inherited.textContent).not.toContain('settings.plugins.fromHost');
  expect(container.querySelector('[data-key="fromParent"]')?.textContent).toContain('context.scope.fromParent');
  expect(inherited.querySelector('.cbadge.changed')).toBeNull();
  expect(inherited.querySelector('.setting-row-reset')).toBeNull();
  expect(edited.querySelector('.cbadge.changed')).not.toBeNull();
  // 戻すは設定の行と同じ ↺（SettingResetButton）。前の文字の ↺ は使わない
  expect(edited.querySelector('.rv')).toBeNull();
  fireEvent.click(edited.querySelector('.setting-row-reset') as HTMLElement);
  await waitFor(() => expect(request).toHaveBeenCalledWith('revertDocRows', { kind: 'skill', keys: ['edited'], place: FOLDER }));
  expect(request.mock.calls.filter(c => c[0] === 'revertDocRows')).toHaveLength(1);
});

test('この PC の範囲（ファイルの指示・Skill の一番上の段）では、変えた行だけに ↺ を出し、既定の段（place default）を戻す', async () => {
  band.current = HOST;
  const { source, request } = makeSource({ docMatrix: () => docGrid([docRow('a', { changedHere: true }), docRow('b')]), revertDocRows: () => ({}) });
  const view = render(<SkillsSettings source={source} />);
  await screen.findByText('a');
  expect(view.container.querySelector('[data-key="b"] .setting-row-reset')).toBeNull();
  expect(view.container.querySelector('[data-key="b"] .cbadge.changed')).toBeNull();
  fireEvent.click(view.container.querySelector('[data-key="a"] .setting-row-reset') as HTMLElement);
  await waitFor(() => expect(request).toHaveBeenCalledWith('revertDocRows', { kind: 'skill', keys: ['a'], place: 'default' }));
});

test('Skills: この PC の範囲で、アカウントの Skill をこの PC で変えた行だけに「アカウントの値に戻す」を出し、この PC の層の上書きを外す', async () => {
  band.current = HOST;
  const rows = [
    { name: 'over', description: 'd', source: 'account', on: false, places: 'all', from: { on: 'host', places: 'account' }, layers: { account: { on: true }, host: { on: false } } },
    { name: 'wide', description: 'd', source: 'account', on: true, places: { folders: ['D:/a'] }, from: { on: 'host', places: 'host' }, layers: { account: { on: true }, host: { on: true } } },
    { name: 'plain', description: 'd', source: 'account', on: true, places: 'all', from: { on: 'account', places: 'default' }, layers: { account: { on: true }, host: null } },
    { name: 'mine', description: 'd', source: 'host', on: true, places: 'all', from: { on: 'host', places: 'default' }, layers: { account: null, host: { on: true } } },
  ];
  const { source, request } = makeSource({
    docMatrix: () => docGrid([]),
    invoke: ({ op }: any) => (op === 'context.pleiadSkills' ? { skills: rows } : 'ok'),
  });
  const { container } = render(<SkillsSettings source={source} />);
  await screen.findByText('over');
  const resetOf = (name: string) => container.querySelector(`.cx-pleiad-skills [data-key="${name}"] .setting-row-reset`) as HTMLElement | null;
  expect(resetOf('plain')).toBeNull();
  expect(resetOf('mine')).toBeNull();
  fireEvent.click(resetOf('over') as HTMLElement);
  await waitFor(() => expect(request.mock.calls.some(c => c[1]?.op === 'context.setPleiadSkill')).toBe(true));
  expect(request.mock.calls.find(c => c[1]?.op === 'context.setPleiadSkill')?.[1]?.args).toEqual({ name: 'over', scope: 'host', on: null });
  fireEvent.click(resetOf('wide') as HTMLElement);
  await waitFor(() => expect(request.mock.calls.filter(c => c[1]?.op === 'context.setPleiadSkill')).toHaveLength(2));
  expect(request.mock.calls.filter(c => c[1]?.op === 'context.setPleiadSkill')[1][1].args).toEqual({ name: 'wide', scope: 'host', on: null, places: null });
});

test('フォルダーが 0 件でも落ちず、どの画面も読み書きしない', async () => {
  band.current = NO_FOLDER;
  const { source, request } = makeSource({});
  for (const Screen of [InstructionsSettings, SkillsSettings, McpSettings, HooksSettings]) {
    const view = render(<Screen source={source} />);
    expect(await screen.findByText('settings.plugins.noFolder')).toBeDefined();
    view.unmount();
  }
  expect(request).not.toHaveBeenCalled();
});

test('外部 MCP: 追加は PC 全体の範囲だけ。フォルダーでは変えた行だけ戻せて、その行だけを戻す', async () => {
  const matrix = {
    agents: ['claude'],
    rows: [
      { key: 'one', name: 'one', kind: 'ply', group: 'ply', transport: 'http', on: true, rowSwitchOn: true, rowChangeableOn: true, cells: { claude: { mode: 'toggle', state: 'on' } } },
      { key: 'two', name: 'two', kind: 'ply', group: 'ply', transport: 'http', on: true, rowSwitchOn: true, rowChangeableOn: true, cells: { claude: { mode: 'toggle', state: 'on' } } },
      { key: 'own', name: 'own', kind: 'agent', group: 'agent', transport: 'http', on: true, cells: { claude: { mode: 'toggle', state: 'on' } } },
    ],
  };
  const view = { places: [{ current: true, kinds: { mcp: { rows: { one: FOLDER, two: null } } } }] };
  const handlers = {
    mcpMatrix: () => matrix, listPlyMcp: () => ({ servers: [] }), contextSettings: () => view, setContextSettings: () => ({}),
  };

  band.current = HOST;
  const host = makeSource(handlers);
  const first = render(<McpSettings source={host.source} />);
  await screen.findByText('one');
  expect(host.request).toHaveBeenCalledWith('mcpMatrix', { place: null, refresh: false });
  expect(host.commands()).not.toContain('contextSettings');
  // エージェント自身の MCP は「エージェント自身の設定」の畳みの中に出る（登録した MCP の一覧には混ざらない）
  expect(first.container.querySelector('.cx-agent-own')?.textContent).toContain('own');
  expect(first.container.querySelector('.cx-list')?.textContent).not.toContain('own');
  expect(first.container.querySelector('.cx-add')).not.toBeNull();
  first.unmount();

  band.current = IN_FOLDER;
  const inFolder = makeSource(handlers);
  const second = render(<McpSettings source={inFolder.source} />);
  await screen.findByText('one');
  expect(inFolder.request).toHaveBeenCalledWith('mcpMatrix', { cwd: FOLDER, place: FOLDER, refresh: false });
  expect(second.container.querySelector('.cx-add')).toBeNull();
  const rows = second.container.querySelector('.cx-list')!.querySelectorAll('.cx-row');
  expect(rows).toHaveLength(2);
  expect(rows[0].querySelector('.setting-row-reset')).not.toBeNull();
  expect(rows[1].querySelector('.setting-row-reset')).toBeNull();
  expect(rows[1].textContent).not.toContain('settings.plugins.fromHost');
  fireEvent.click(rows[0].querySelector('.setting-row-reset') as HTMLElement);
  await waitFor(() => expect(inFolder.request).toHaveBeenCalledWith('setContextSettings', { place: FOLDER, cwd: FOLDER, kind: 'mcp', revertRows: ['one'] }));
});

test('外部 MCP: 登録が無いときの案内は短く、外の定義を読む案内を出さない', async () => {
  band.current = HOST;
  const { source } = makeSource({ mcpMatrix: () => ({ agents: ['claude'], rows: [] }), listPlyMcp: () => ({ servers: [] }) });
  const { container } = render(<McpSettings source={source} />);
  expect(await screen.findByText('settings.plugins.mcpEmpty')).toBeDefined();
  expect(container.querySelector('.cx-empty')?.textContent).toBe('settings.plugins.mcpEmpty');
  expect(container.querySelector('.cx-agent-own')).toBeNull();
  // 押せるのは、節の説明・追加・ログインの詳細設定（説明と保存）だけ
  expect([...container.querySelectorAll('button')].map(b => b.className)).toEqual(['help-tip', 'btn cx-add', 'help-tip', 'btn btn-quiet']);
});

test('Hooks: 追加は PC 全体の範囲だけ。フォルダーで変えた行を戻すときは、その行だけ revertHookRow を呼ぶ', async () => {
  const grid = {
    agents: ['claude'], revision: 'r1',
    rows: [
      { key: 'h1', group: 'ply', name: 'h1', event: 'PreToolUse', on: true, switchable: true, rowChangeableOn: true, overridden: true, from: null, cells: { claude: { mode: 'toggle', state: 'on' } } },
      { key: 'h2', group: 'ply', name: 'h2', event: 'PreToolUse', on: true, switchable: true, rowChangeableOn: true, overridden: false, from: null, cells: { claude: { mode: 'toggle', state: 'on' } } },
      { key: 'h3', group: 'agent', name: 'own', event: 'Stop', on: true, cells: { claude: { mode: 'toggle', state: 'on' } } },
    ],
  };
  const handlers = { hooksMatrix: () => grid, plyHooks: () => ({ hooks: [] }), revertHookRow: () => ({}) };

  band.current = HOST;
  const host = makeSource(handlers);
  const first = render(<HooksSettings source={host.source} />);
  await screen.findByText('h1');
  expect(host.request).toHaveBeenCalledWith('hooksMatrix', { trust: false });
  expect(first.container.querySelector('.cx-add')).not.toBeNull();
  first.unmount();

  band.current = IN_FOLDER;
  const inFolder = makeSource(handlers);
  const second = render(<HooksSettings source={inFolder.source} />);
  await screen.findByText('h1');
  expect(inFolder.request).toHaveBeenCalledWith('hooksMatrix', { cwd: FOLDER, trust: false });
  expect(second.container.querySelector('.cx-add')).toBeNull();
  const rows = second.container.querySelector('.cx-list')!.querySelectorAll('.cx-row');
  expect(rows).toHaveLength(2);
  expect(rows[1].querySelector('.setting-row-reset')).toBeNull();
  fireEvent.click(rows[0].querySelector('.setting-row-reset') as HTMLElement);
  await waitFor(() => expect(inFolder.request).toHaveBeenCalledWith('revertHookRow', { cwd: FOLDER, key: 'h1', revision: 'r1' }));
});

test('Hooks: 行が 1 つも無いときは、未保存の選択の案内を出さない', async () => {
  band.current = HOST;
  const empty = makeSource({ hooksMatrix: () => ({ agents: ['claude'], rows: [{ key: 'place', group: 'place', name: 'place', event: 'Stop', on: true, cells: {} }], adopted: false }), plyHooks: () => ({ hooks: [] }) });
  const first = render(<HooksSettings source={empty.source} />);
  await screen.findByText('hooks.matrix.regEmpty');
  expect(first.container.textContent).not.toContain('hooks.matrix.adopted');
  first.unmount();

  const one = { key: 'h1', group: 'ply', name: 'h1', event: 'PreToolUse', on: true, cells: {} };
  const present = makeSource({ hooksMatrix: () => ({ agents: ['claude'], rows: [one], adopted: false }), plyHooks: () => ({ hooks: [] }) });
  render(<HooksSettings source={present.source} />);
  await screen.findByText('h1');
  expect(document.body.textContent).toContain('hooks.matrix.adopted');
});

test('指示: PC 全体の指示はフォルダーの範囲では読み取りだけ（追加も入れ替えもない）で、並べ替えはボタンで保存する', async () => {
  const handlers = { plyInstructions: () => plyState, docMatrix: () => docGrid([]), setPlyInstructions: () => plyState };
  band.current = IN_FOLDER;
  const inFolder = makeSource(handlers);
  const folderView = render(<InstructionsSettings source={inFolder.source} />);
  await screen.findByText('共通の決まり');
  expect(folderView.container.querySelector('.cx-add')).toBeNull();
  expect(folderView.container.querySelector('.tmove')).toBeNull();
  expect(folderView.container.textContent).toContain('settings.plugins.pcWide');
  expect(inFolder.commands()).not.toContain('setPlyInstructions');
  folderView.unmount();

  band.current = HOST;
  const two = { ...plyState, items: [...plyState.items, { ...plyState.items[0], id: 'b', name: '二つめの決まり' }] };
  const host = makeSource({ ...handlers, plyInstructions: () => two });
  const hostView = render(<InstructionsSettings source={host.source} />);
  await screen.findByText('二つめの決まり');
  expect(hostView.container.querySelector('.cx-add')).not.toBeNull();
  const down = hostView.container.querySelectorAll('.tmove')[0].querySelectorAll('button')[1] as HTMLElement;
  fireEvent.click(down);
  await waitFor(() => expect(host.request).toHaveBeenCalledWith('setPlyInstructions', { action: 'order', ids: ['b', 'a'], scope: 'host' }));
  expect(host.request).toHaveBeenCalledWith('docMatrix', { kind: 'instruction', place: 'default' });
});

test('外部 MCP: ログインの詳細設定は今までの保存先（setPlyMcpSettings）へ書く', async () => {
  band.current = HOST;
  const { source, request } = makeSource({
    mcpMatrix: () => ({ agents: ['claude'], rows: [] }),
    listPlyMcp: () => ({ servers: [], settings: { clientMetadataUrl: null } }),
    setPlyMcpSettings: () => ({}),
  });
  const { container } = render(<McpSettings source={source} />);
  await waitFor(() => expect(container.querySelector('.plg-inline input')).not.toBeNull());
  const input = container.querySelector('.plg-inline input') as HTMLInputElement;
  fireEvent.change(input, { target: { value: 'https://example.invalid/meta.json' } });
  fireEvent.submit(input.closest('form') as HTMLFormElement);
  await waitFor(() => expect(request).toHaveBeenCalledWith('setPlyMcpSettings', { clientMetadataUrl: 'https://example.invalid/meta.json' }));
});

test('ゲートは変わらない: 画面が使うのは今までの命令だけで、人の画面に承認の札は出さない', async () => {
  const allowed = new Set([
    'docMatrix', 'setDocAgent', 'setDocRow', 'revertDocRows', 'repairDocAgents', 'plyInstructions', 'setPlyInstructions',
    'listPlyMcp', 'mcpMatrix', 'setMcpAgent', 'setMcpRow', 'readPlyMcp', 'savePlyMcp', 'deletePlyMcp', 'renamePlyMcp', 'setPlyMcpSettings',
    'mcpReconnect', 'mcpAuthStart', 'mcpAuthLogout', 'contextSettings', 'setContextSettings',
    'hooksMatrix', 'plyHooks', 'setHookAgent', 'setHookRow', 'setHookPlace', 'revertHookRow', 'repairPlyHooks', 'plyHookPreview',
    'savePlyHook', 'readPlyHook', 'removePlyHook', 'invoke',
    // エージェント自身の設定（今までの画面にあったものを戻した分）と、帯の範囲・場所の状態
    'scanHooks', 'saveHooks', 'contextScopes', 'removeContextPlace',
  ]);
  band.current = HOST;
  const used = new Set<string>();
  const request = vi.fn(async (command: string) => {
    used.add(command);
    if (command === 'docMatrix') return docGrid([docRow('s')]);
    if (command === 'plyInstructions') return plyState;
    if (command === 'mcpMatrix') return { agents: ['claude'], rows: [] };
    if (command === 'hooksMatrix') return { agents: ['claude'], rows: [], revision: 'r' };
    if (command === 'listPlyMcp') return { servers: [], settings: {} };
    if (command === 'plyHooks') return { hooks: [] };
    if (command === 'invoke') return { json: '{}', claude: 'x' };
    return {};
  });
  const source: PluginsSource = { request };
  const { container } = render(<><InstructionsSettings source={source} /><SkillsSettings source={source} /><McpSettings source={source} /><HooksSettings source={source} /><ExternalCli source={source} /></>);
  await waitFor(() => expect(used.has('hooksMatrix') && used.has('mcpMatrix') && used.has('plyInstructions') && used.has('docMatrix')).toBe(true));
  for (const command of used) expect(allowed.has(command), command).toBe(true);
  expect(container.querySelector('[data-approval], .approval-card')).toBeNull();
  });

test('splitCommand / joinCommand / buildValue: 引用符の中の空白を区切らず、足りない入力は理由で止める', () => {
  expect(splitCommand('npx -y "a b" \'c d\' e')).toEqual({ command: 'npx', args: ['-y', 'a b', 'c d', 'e'] });
  expect(splitCommand('')).toEqual({ command: '', args: [] });
  expect(joinCommand('npx', ['-y', 'a b'])).toBe('npx -y "a b"');
  const base = { existing: false, name: 'x', kind: 'cmd' as const, auth: 'none' as const, commandLine: 'node "my server.js"', url: '', env: [], headers: [], clientId: '', clientSecret: '', token: '', base: {} };
  expect(buildValue(base, key => key)).toEqual({ transport: 'stdio', command: 'node', args: ['my server.js'], auth: 'none' });
  expect(() => buildValue({ ...base, commandLine: '' }, key => key)).toThrow('mcp.error.command');
  expect(() => buildValue({ ...base, kind: 'url', url: '' }, key => key)).toThrow('mcp.error.url');
  expect(buildValue({ ...base, kind: 'url', auth: 'oauth', url: 'https://example.invalid/mcp' }, key => key)).toMatchObject({ transport: 'http', auth: 'oauth' });
});

test('文面: 辞書の日本語・英語に「外の定義を読み込む」と誤解させる文が無く、Skills の空の案内は短い', () => {
  for (const lang of ['ja', 'en']) {
    const ui = JSON.parse(readFileSync(resolve(process.cwd(), `web/locales/${lang}/ui.json`), 'utf8'));
    const block = ui.settings.plugins as Record<string, unknown>;
    expect(Object.keys(block).length).toBeGreaterThan(0);
    // 入れ子の塊のうち pinned は、前から固定されている読み込み元を外す画面の文で、「読み込み元」と書くのが目的（ほかの文には書かない）
    for (const [key, text] of Object.entries(block)) {
      if (typeof text !== 'string') continue;
      expect(text, `${lang}:${key}`).not.toMatch(/外の定義|読み込|スキャン|見つかった|scan|outside|import|found/i);
    }
    expect((block.skillsEmpty as string).length).toBeLessThanOrEqual(40);
    expect((block.mcpEmpty as string).length).toBeLessThanOrEqual(40);
  }
  const ja = JSON.parse(readFileSync(resolve(process.cwd(), 'web/locales/ja/ui.json'), 'utf8'));
  expect(ja.settings.plugins.skillsEmpty).toBe('渡している Skill はありません');
  expect(ja.settings.tab).toMatchObject({ instructions: '指示', skills: 'Skills', mcp: '外部 MCP', hooks: 'Hooks', outside: '外の AI から使う' });
});
