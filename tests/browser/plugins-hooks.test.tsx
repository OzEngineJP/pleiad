// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { HooksSettings } from '../../web/ui/frame/settings/plugins/HooksSettings';
import type { PluginsSource } from '../../web/ui/frame/settings/plugins/shared';

// この環境では辞書ファイルを読めず、文は訳のキーのまま出る
const band = vi.hoisted(() => ({ current: null as null | { scope: 'host' | 'folder'; folder?: string } }));
vi.mock('../../web/ui/frame/settings-scope', () => ({ useSettingScope: () => band.current }));
// 書く前の差分の部品は別の束で読む（ここでは中身を問わない）
vi.mock('../../web/react-entry.mjs', () => ({ loadReactEntry: async () => ({ mountLineDifference: () => ({ dispose() {} }) }) }));

const HOST = { scope: 'host' as const };
const FOLDER = { scope: 'folder' as const, folder: 'D:/work/app' };

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
  // jsdom の dialog は開け閉めを持たない
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute('open'); this.dispatchEvent(new Event('close')); };
});
afterEach(() => {
  cleanup(); vi.unstubAllGlobals(); band.current = null; document.querySelectorAll('dialog').forEach(d => d.remove());
});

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

const tog = (state: 'on' | 'off', extra: Record<string, unknown> = {}) => ({ mode: 'toggle', state, ...extra });
const lock = (state: 'on' | 'off', extra: Record<string, unknown> = {}) => ({ mode: 'locked', state, reason: 'relay', detail: 'grokOwn', ...extra });
const plyRow = (key: string, extra: Record<string, unknown> = {}) => ({
  key, name: key, group: 'ply', event: 'PreToolUse', matcher: 'Bash', on: true, rowChangeableOn: true, rowNextOn: false, switchable: true,
  cells: { claude: tog('on'), codex: tog('off') }, ...extra,
});
const ownRow = (key: string, extra: Record<string, unknown> = {}) => ({
  key, command: `run-${key}`, group: 'own', event: 'PreToolUse', agent: 'claude', on: true, rowChangeableOn: true, rowNextOn: false, switchable: true,
  scanIds: [`e-${key}`], cells: { claude: tog('on') }, ...extra,
});
const gridOf = (rows: unknown[], extra: Record<string, unknown> = {}) => ({ agents: ['claude', 'codex'], rows, revision: 'rev1', adopted: true, ...extra });
const scanOf = (extra: Record<string, unknown> = {}) => ({
  unifyTargets: [{ id: 'claude', label: 'Claude Code' }, { id: 'codex', label: 'Codex' }],
  entries: [], files: [], order: ['PreToolUse', 'PostToolUse'], events: { claude: ['PreToolUse', 'PostToolUse'], codex: ['PreToolUse'] }, ...extra,
});
const entry = (id: string, extra: Record<string, unknown> = {}) => ({
  id, agent: 'claude', scope: 'user', path: 'C:/Users/me/.claude/settings.json', event: 'PreToolUse', matcher: 'Bash', type: 'command',
  editable: true, definition: { command: 'x' }, enabled: true, ...extra,
});

async function open(source: PluginsSource, key: string) {
  const view = render(<HooksSettings source={source} />);
  await waitFor(() => expect(view.container.querySelector(`[data-key="${key}"]`)).not.toBeNull());
  return view;
}

// ---------------------------------------------------------------- 行・確認・保存の失敗
test('行のスイッチは setHookRow を、エージェントのチップは setHookAgent を呼び、保存の知らせを出す', async () => {
  band.current = HOST;
  const { source, calls } = makeSource({
    hooksMatrix: () => gridOf([plyRow('audit')]), plyHooks: () => ({ hooks: [] }), scanHooks: () => scanOf(),
    setHookRow: () => ({}), setHookAgent: () => ({}),
  });
  const { container } = await open(source, 'audit');
  fireEvent.click(container.querySelector('[data-key="audit"] .cx-sw') as HTMLElement);
  await waitFor(() => expect(calls('setHookRow')).toHaveLength(1));
  expect(calls('setHookRow')[0]).toMatchObject({ key: 'audit', on: false, revision: 'rev1' });
  fireEvent.click(container.querySelector('[data-key="audit"] [data-agent="codex"]') as HTMLElement);
  await waitFor(() => expect(calls('setHookAgent')).toEqual([{ key: 'audit', agent: 'codex', on: true, revision: 'rev1' }]));
  expect((await screen.findByRole('status')).textContent).toContain('context.saved');
});

test('確認が要るチップ・行は、確かめるまで書かず、× で閉じても書かない', async () => {
  band.current = HOST;
  const warn = { code: 'someWarn' };
  const row = plyRow('audit', {
    cells: { claude: tog('on'), codex: tog('off', { needsConfirm: true, warnings: [warn] }) },
    switchConfirm: { warnings: [warn] },
  });
  const { source, calls } = makeSource({
    hooksMatrix: () => gridOf([row]), plyHooks: () => ({ hooks: [] }), scanHooks: () => scanOf(), setHookAgent: () => ({}), setHookRow: () => ({}),
  });
  const { container } = await open(source, 'audit');
  fireEvent.click(container.querySelector('[data-key="audit"] [data-agent="codex"]') as HTMLElement);
  const ask = await waitFor(() => { const a = container.querySelector('.cx-ask'); expect(a).not.toBeNull(); return a as HTMLElement; });
  expect(ask.querySelector('.hk-warns li')).not.toBeNull();
  expect(calls('setHookAgent')).toHaveLength(0);
  fireEvent.click(ask.querySelector('.tbtn') as HTMLElement);
  expect(container.querySelector('.cx-ask')).toBeNull();
  expect(calls('setHookAgent')).toHaveLength(0);
  fireEvent.click(container.querySelector('[data-key="audit"] [data-agent="codex"]') as HTMLElement);
  fireEvent.click(await waitFor(() => { const b = container.querySelector('.cx-ask .btn-primary'); expect(b).not.toBeNull(); return b as HTMLElement; }));
  await waitFor(() => expect(calls('setHookAgent')).toHaveLength(1));
  expect(calls('setHookAgent')[0]).toMatchObject({ key: 'audit', agent: 'codex', on: true });

  // 行のスイッチ（switchConfirm）も同じ
  fireEvent.click(container.querySelector('[data-key="audit"] .cx-sw') as HTMLElement);
  expect(await waitFor(() => { const a = container.querySelector('.cx-ask'); expect(a).not.toBeNull(); return a as HTMLElement; })).toBeTruthy();
  expect(calls('setHookRow')).toHaveLength(0);
  fireEvent.click(container.querySelector('.cx-ask .btn-primary') as HTMLElement);
  await waitFor(() => expect(calls('setHookRow')).toHaveLength(1));
});

test('列が 1 つの表（クラウドの Pleiad Agent）: マスとスイッチが食い違う行だけ、狭い画面でもマスを出す', async () => {
  band.current = HOST;
  const cells = (state: 'on' | 'off') => ({ claude: tog('on'), codex: tog('off'), 'pleiad-agent': tog(state) });
  const { source, calls } = makeSource({
    hooksMatrix: () => gridOf([plyRow('elsewhere', { rowMixed: true, cells: cells('off') }), plyRow('here', { cells: cells('on') })], { agents: ['pleiad-agent'] }),
    plyHooks: () => ({ hooks: [] }), scanHooks: () => scanOf(), setHookAgent: () => ({}),
  });
  const { container } = render(<HooksSettings source={source} />);
  await waitFor(() => expect(container.querySelector('[data-key="here"]')).not.toBeNull());
  expect(container.querySelector('[data-key="here"] .cx-ags.one.solo')).not.toBeNull();
  expect(container.querySelector('[data-key="elsewhere"] .cx-ags.one:not(.solo)')).not.toBeNull();
  fireEvent.click(container.querySelector('[data-key="elsewhere"] [data-agent="pleiad-agent"]') as HTMLElement);
  await waitFor(() => expect(calls('setHookAgent')).toHaveLength(1));
  expect(calls('setHookAgent')[0]).toMatchObject({ key: 'elsewhere', agent: 'pleiad-agent', on: true });
});

test('保存に失敗したら理由を出す', async () => {
  band.current = HOST;
  const { source } = makeSource({
    hooksMatrix: () => gridOf([plyRow('audit')]), plyHooks: () => ({ hooks: [] }), scanHooks: () => scanOf(),
    setHookRow: () => { throw new Error('busy'); },
  });
  const { container } = await open(source, 'audit');
  fireEvent.click(container.querySelector('[data-key="audit"] .cx-sw') as HTMLElement);
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('context.saveFailed');
});

// ---------------------------------------------------------------- 鍵つき
test('鍵つきのチップ・押せない行のスイッチは読むだけで、押しても何も送らない', async () => {
  band.current = HOST;
  const row = plyRow('audit', {
    cells: { claude: tog('on'), codex: lock('on') }, switchable: false, switchLock: { reason: 'relay', detail: 'grokOwn', agent: 'codex' },
  });
  const { source, request } = makeSource({
    hooksMatrix: () => gridOf([row]), plyHooks: () => ({ hooks: [] }), scanHooks: () => scanOf(), setHookRow: () => ({}), setHookAgent: () => ({}),
  });
  const { container } = await open(source, 'audit');
  const chip = container.querySelector('[data-key="audit"] [data-agent="codex"]') as HTMLElement;
  expect(chip.getAttribute('aria-disabled')).toBe('true');
  expect(chip.getAttribute('data-tip')).toBeTruthy();
  expect(chip.getAttribute('aria-label')).toBeTruthy();
  const sw = container.querySelector('[data-key="audit"] .cx-sw') as HTMLElement;
  expect(sw.getAttribute('aria-disabled')).toBe('true');
  expect(sw.getAttribute('data-tip')).toBeTruthy();
  const before = request.mock.calls.length;
  fireEvent.click(chip);
  fireEvent.click(sw);
  await new Promise(r => setTimeout(r, 20));
  expect(request.mock.calls.length).toBe(before);
  expect(container.querySelector('.cx-ask')).toBeNull();
});

// ---------------------------------------------------------------- 壊れたファイルの直し・注記
test('読めない登録ファイルは直すを出し、直したら読み直して知らせる', async () => {
  band.current = HOST;
  let broken = true;
  const { source, calls } = makeSource({
    hooksMatrix: () => {
      if (broken) { const e = new Error('broken') as Error & { code: string }; e.code = 'HOOKS_BROKEN'; throw e; }
      return gridOf([plyRow('audit')]);
    },
    plyHooks: () => ({ hooks: [] }), scanHooks: () => scanOf(),
    repairPlyHooks: () => { broken = false; return { backup: 'C:/data/hooks.json.bak' }; },
  });
  const { container } = render(<HooksSettings source={source} />);
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('broken');
  fireEvent.click(alert.querySelector('.btn') as HTMLElement);
  await waitFor(() => expect(calls('repairPlyHooks')).toHaveLength(1));
  await waitFor(() => expect(container.querySelector('[data-key="audit"]')).not.toBeNull());
  expect((await screen.findByRole('status')).textContent).toContain('context.repairedDocAgents');
});

test('grid.unreadable でも直すを出す（行は出さない）', async () => {
  band.current = HOST;
  const { source } = makeSource({
    hooksMatrix: () => ({ agents: ['claude'], rows: [], unreadable: true, error: 'unreadable file' }), plyHooks: () => ({ hooks: [] }), scanHooks: () => scanOf(),
    repairPlyHooks: () => ({}),
  });
  const { container } = render(<HooksSettings source={source} />);
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('unreadable file');
  expect(container.querySelector('.cx-row')).toBeNull();
});

test('外れた登録・読めなかったファイル・全部オフを一覧の上に出す', async () => {
  band.current = HOST;
  const { source } = makeSource({
    hooksMatrix: () => gridOf([ownRow('a')], { adopted: false, orphans: [{}, {}] }), plyHooks: () => ({ hooks: [] }),
    scanHooks: () => scanOf({
      entries: [entry('e-a')],
      files: [
        { path: 'C:/Users/me/.claude/settings.json', agent: 'claude', status: 'error', error: 'bad json' },
        { path: 'C:/Users/me/.codex/hooks.json', agent: 'codex', partial: true, error: 'half' },
        { path: 'C:/Users/me/.claude/local.json', agent: 'claude', allOff: true },
      ],
    }),
  });
  const { container } = await open(source, 'a');
  const notes = Array.from(container.querySelectorAll('.cx-note')).map(n => n.textContent ?? '');
  expect(notes.some(n => n.includes('hooks.matrix.adopted'))).toBe(true);
  expect(notes.some(n => n.includes('hooks.matrix.orphans'))).toBe(true);
  expect(notes.some(n => n.includes('hooks.file.error') && n.includes('bad json') && n.includes('~/.claude/settings.json'))).toBe(true);
  expect(notes.some(n => n.includes('hooks.file.partial'))).toBe(true);
  expect(notes.some(n => n.includes('hooks.file.allOffClaude'))).toBe(true);
});

// ---------------------------------------------------------------- Pleiad の登録: 追加・編集・削除
test('Hook の追加: 名前・コマンド・渡す先の検査 → 渡し方の確認 → 確かめて保存 → 読み直して知らせる', async () => {
  band.current = HOST;
  const { source, calls } = makeSource({
    hooksMatrix: () => gridOf([]), plyHooks: () => ({ hooks: [] }), scanHooks: () => scanOf(),
    plyHookPreview: () => ({ targets: { claude: { status: 'ok', event: 'PreToolUse', matcher: 'Bash' } } }),
    savePlyHook: () => ({}),
  });
  const { container } = render(<HooksSettings source={source} />);
  const add = await waitFor(() => { const b = container.querySelector('.cx-add'); expect(b).not.toBeNull(); return b as HTMLElement; });
  fireEvent.click(add);
  const dialog = await waitFor(() => { const d = document.querySelector('dialog.hk-ply-sheet'); expect(d).not.toBeNull(); return d as HTMLDialogElement; });
  await waitFor(() => expect(dialog.querySelector('input.hk-input')).not.toBeNull());
  const form = dialog.querySelector('form') as HTMLFormElement;
  // 名前が空
  fireEvent.submit(form);
  await waitFor(() => expect(dialog.querySelector('.mcp-error')?.textContent).toBe('hooks.unify.errorName'));
  const inputs = () => Array.from(dialog.querySelectorAll('input.hk-input')) as HTMLInputElement[];
  fireEvent.change(inputs()[0], { target: { value: 'audit' } });
  fireEvent.submit(form);
  await waitFor(() => expect(dialog.querySelector('.mcp-error')?.textContent).toBe('hooks.error.command'));
  fireEvent.change(inputs().find(i => i.placeholder === 'node ~/hooks/audit.mjs')!, { target: { value: 'node a.mjs' } });
  fireEvent.submit(form);
  // 渡し方の確認。確かめるまで保存できない
  const save = await waitFor(() => { const b = dialog.querySelector('.hk-confirm .btn-primary'); expect(b).not.toBeNull(); return b as HTMLButtonElement; });
  expect(save.disabled).toBe(true);
  expect(calls('plyHookPreview').pop().value).toMatchObject({ name: 'audit', command: 'node a.mjs', targets: ['claude'] });
  fireEvent.click(dialog.querySelector('.hk-confirm input[type=checkbox]') as HTMLElement);
  expect(save.disabled).toBe(false);
  fireEvent.click(save);
  await waitFor(() => expect(calls('savePlyHook')).toHaveLength(1));
  expect(calls('savePlyHook')[0].value).toMatchObject({ name: 'audit', command: 'node a.mjs', agent: 'claude' });
  await waitFor(() => expect(calls('hooksMatrix').length).toBeGreaterThan(1));
  expect((await screen.findByRole('status')).textContent).toContain('hooks.saved');
});

test('Hook の追加の保存に失敗したらシートの中に理由を出し、閉じない', async () => {
  band.current = HOST;
  const { source, calls } = makeSource({
    hooksMatrix: () => gridOf([]), plyHooks: () => ({ hooks: [] }), scanHooks: () => scanOf(),
    plyHookPreview: () => ({ targets: { claude: { status: 'ok' } } }), savePlyHook: () => { throw new Error('disk full'); },
  });
  const { container } = render(<HooksSettings source={source} />);
  fireEvent.click(await waitFor(() => { const b = container.querySelector('.cx-add'); expect(b).not.toBeNull(); return b as HTMLElement; }));
  const dialog = await waitFor(() => { const d = document.querySelector('dialog.hk-ply-sheet'); expect(d).not.toBeNull(); return d as HTMLDialogElement; });
  await waitFor(() => expect(dialog.querySelector('input.hk-input')).not.toBeNull());
  const inputs = Array.from(dialog.querySelectorAll('input.hk-input')) as HTMLInputElement[];
  fireEvent.change(inputs[0], { target: { value: 'audit' } });
  fireEvent.change(inputs.find(i => i.placeholder === 'node ~/hooks/audit.mjs')!, { target: { value: 'node a.mjs' } });
  fireEvent.submit(dialog.querySelector('form') as HTMLFormElement);
  const save = await waitFor(() => { const b = dialog.querySelector('.hk-confirm .btn-primary'); expect(b).not.toBeNull(); return b as HTMLButtonElement; });
  fireEvent.click(dialog.querySelector('.hk-confirm input[type=checkbox]') as HTMLElement);
  fireEvent.click(save);
  await waitFor(() => expect(dialog.querySelector('.hk-confirm [role=alert]')?.textContent).toBe('disk full'));
  expect(dialog.hasAttribute('open')).toBe(true);
  expect(calls('savePlyHook')).toHaveLength(1);
});

test('登録の編集は readPlyHook で読み直した値から始め、削除は 2 度確かめてから removePlyHook を呼ぶ', async () => {
  band.current = HOST;
  const hook = { id: 'audit', name: 'audit', agent: 'claude', event: 'PreToolUse', matcher: 'Bash', command: 'node a.mjs', targets: ['claude'], enabled: true };
  const { source, calls } = makeSource({
    hooksMatrix: () => gridOf([plyRow('audit')]), plyHooks: () => ({ hooks: [hook] }), scanHooks: () => scanOf(),
    plyHookPreview: () => ({ targets: { claude: { status: 'ok' } } }), readPlyHook: () => ({ ...hook, command: 'node fresh.mjs' }), removePlyHook: () => ({}),
  });
  const { container } = await open(source, 'audit');
  fireEvent.click(container.querySelector('[data-key="audit"] .cx-tog') as HTMLElement);
  // 編集: 保存済みの最新を読んでからシートに入れる
  const edit = await waitFor(() => { const b = container.querySelector('.hk-peek .acts .btn'); expect(b).not.toBeNull(); return b as HTMLElement; });
  fireEvent.click(edit);
  const dialog = await waitFor(() => { const d = document.querySelector('dialog.hk-ply-sheet'); expect(d).not.toBeNull(); return d as HTMLDialogElement; });
  await waitFor(() => expect(Array.from(dialog.querySelectorAll('input.hk-input')).some(i => (i as HTMLInputElement).value === 'node fresh.mjs')).toBe(true));
  expect(calls('readPlyHook')).toEqual([{ id: 'audit' }]);
  fireEvent.click(dialog.querySelector('.dialog-close') as HTMLElement);
  expect(document.querySelector('dialog.hk-ply-sheet')).toBeNull();
  // 削除: 1 度目は確かめの行を出すだけ
  fireEvent.click(container.querySelectorAll('.hk-peek .acts .btn')[1] as HTMLElement);
  const sure = await waitFor(() => { const b = container.querySelector('.hk-ask .btn-primary'); expect(b).not.toBeNull(); return b as HTMLElement; });
  expect(calls('removePlyHook')).toHaveLength(0);
  fireEvent.click(sure);
  await waitFor(() => expect(calls('removePlyHook')).toEqual([{ id: 'audit' }]));
  await waitFor(() => expect(calls('hooksMatrix').length).toBeGreaterThan(1));
  expect((await screen.findByRole('status')).textContent).toContain('hooks.saved');
});

test('削除に失敗したら理由を出す', async () => {
  band.current = HOST;
  const hook = { id: 'audit', name: 'audit', agent: 'claude', event: 'PreToolUse', command: 'node a.mjs', targets: ['claude'] };
  const { source } = makeSource({
    hooksMatrix: () => gridOf([plyRow('audit')]), plyHooks: () => ({ hooks: [hook] }), scanHooks: () => scanOf(),
    plyHookPreview: () => ({ targets: {} }), removePlyHook: () => { throw new Error('locked file'); },
  });
  const { container } = await open(source, 'audit');
  fireEvent.click(container.querySelector('[data-key="audit"] .cx-tog') as HTMLElement);
  fireEvent.click(await waitFor(() => { const b = container.querySelectorAll('.hk-peek .acts .btn')[1]; expect(b).toBeTruthy(); return b as HTMLElement; }));
  fireEvent.click(await waitFor(() => { const b = container.querySelector('.hk-ask .btn-primary'); expect(b).not.toBeNull(); return b as HTMLElement; }));
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('context.saveFailed');
});

// ---------------------------------------------------------------- エージェント自身の Hook
test('エージェント自身の Hook は畳んだまま。止めた・広げた行があれば開き、戻せる', async () => {
  band.current = HOST;
  const quiet = makeSource({ hooksMatrix: () => gridOf([ownRow('a')]), plyHooks: () => ({ hooks: [] }), scanHooks: () => scanOf({ entries: [entry('e-a')] }) });
  const first = await open(quiet.source, 'a');
  expect((first.container.querySelector('.cx-agent-own') as HTMLDetailsElement).open).toBe(false);
  first.unmount();

  const stopped = ownRow('b', { on: false, rowChangeableOn: false, rowRestore: 'was', cells: { claude: tog('off') } });
  const off = makeSource({
    hooksMatrix: () => gridOf([stopped]), plyHooks: () => ({ hooks: [] }), scanHooks: () => scanOf({ entries: [entry('e-b')] }), setHookRow: () => ({}),
  });
  const second = await open(off.source, 'b');
  expect((second.container.querySelector('.cx-agent-own') as HTMLDetailsElement).open).toBe(true);
  fireEvent.click(second.container.querySelector('[data-key="b"] .cx-sw') as HTMLElement);
  await waitFor(() => expect(off.calls('setHookRow')).toHaveLength(1));
  expect(off.calls('setHookRow')[0]).toMatchObject({ key: 'b', on: false });
});

test('エージェント自身の Hook の編集・削除は書く前に差分を確かめ、確かめてから書く', async () => {
  band.current = HOST;
  const e = entry('e-a', { revision: 'r0', event: 'PreToolUse', group: 0, handler: 0 });
  const dry = (r: any) => ({ results: [{ ok: true, path: e.path, format: 'json', before: '{}', after: '{"a":1}', revision: 'r1', ...r }] });
  const { source, calls } = makeSource({
    hooksMatrix: () => gridOf([ownRow('a')]), plyHooks: () => ({ hooks: [] }), scanHooks: () => scanOf({ entries: [e] }),
    readHook: () => ({ revision: 'r0', command: 'run-a', matcher: 'Bash', keys: ['type', 'command'] }),
    saveHooks: (a: any) => (a.dryRun ? dry({}) : { results: [{ ok: true }] }),
  });
  const { container } = await open(source, 'a');
  fireEvent.click(container.querySelector('[data-key="a"] .cx-tog') as HTMLElement);
  // 削除
  const del = await waitFor(() => { const b = container.querySelectorAll('.hk-peek .acts .btn')[1]; expect(b).toBeTruthy(); return b as HTMLElement; });
  fireEvent.click(del);
  const dialog = await waitFor(() => { const d = document.querySelector('dialog.hk-sheet'); expect(d).not.toBeNull(); return d as HTMLDialogElement; });
  const go = await waitFor(() => { const b = dialog.querySelector('.hk-confirm .btn-primary'); expect(b).not.toBeNull(); return b as HTMLButtonElement; });
  expect(calls('saveHooks')[0]).toMatchObject({ dryRun: true, items: [{ op: 'delete', file: e.path, revision: 'r0' }] });
  expect(go.disabled).toBe(true);
  fireEvent.click(dialog.querySelector('.hk-confirm input[type=checkbox]') as HTMLElement);
  fireEvent.click(go);
  await waitFor(() => expect(calls('saveHooks')).toHaveLength(2));
  expect(calls('saveHooks')[1].items[0]).toMatchObject({ op: 'delete', revision: 'r1' });
  await waitFor(() => expect(document.querySelector('dialog.hk-sheet')).toBeNull());
  expect((await screen.findByRole('status')).textContent).toContain('hooks.saved');
});

test('エージェント自身の Hook の編集は readHook で読み直し、読めなければ理由を出す', async () => {
  band.current = HOST;
  const e = entry('e-a', { revision: 'r0', group: 0, handler: 0 });
  const { source, calls } = makeSource({
    hooksMatrix: () => gridOf([ownRow('a')]), plyHooks: () => ({ hooks: [] }), scanHooks: () => scanOf({ entries: [e] }),
    readHook: () => { throw new Error('file moved'); },
  });
  const { container } = await open(source, 'a');
  fireEvent.click(container.querySelector('[data-key="a"] .cx-tog') as HTMLElement);
  fireEvent.click(await waitFor(() => { const b = container.querySelector('.hk-peek .acts .btn'); expect(b).not.toBeNull(); return b as HTMLElement; }));
  const dialog = await waitFor(() => { const d = document.querySelector('dialog.hk-sheet'); expect(d).not.toBeNull(); return d as HTMLDialogElement; });
  await waitFor(() => expect(dialog.querySelector('[role=alert]')?.textContent).toBe('file moved'));
  expect(calls('readHook')[0]).toMatchObject({ agent: 'claude', file: e.path });
});

test('Antigravity の有効のスイッチは saveHooks の enable を呼び、失敗したら理由を出す', async () => {
  band.current = HOST;
  const e = entry('e-g', { agent: 'antigravity', name: 'guard', editable: false, enabled: true, revision: 'r0', base: undefined });
  let ok = true;
  const { source, calls } = makeSource({
    hooksMatrix: () => gridOf([ownRow('g', { agent: 'antigravity', name: 'guard', scanIds: ['e-g'], cells: { claude: tog('on') } })]),
    plyHooks: () => ({ hooks: [] }),
    // 読み直すたびに新しい値が届く（同じ値のままだと詳細は作り直されない）
    scanHooks: () => scanOf({ entries: [{ ...e }], files: [{ path: e.path, agent: 'antigravity', revision: 'frev' }] }),
    saveHooks: () => (ok ? { results: [{ ok: true }] } : { results: [{ ok: false, error: 'stale' }] }),
  });
  const { container } = await open(source, 'g');
  fireEvent.click(container.querySelector('[data-key="g"] .cx-tog') as HTMLElement);
  const sw = await waitFor(() => { const s = container.querySelector('.hk-toggle .cx-sw'); expect(s).not.toBeNull(); return s as HTMLElement; });
  fireEvent.click(sw);
  await waitFor(() => expect(calls('saveHooks')).toHaveLength(1));
  expect(calls('saveHooks')[0].items[0]).toMatchObject({ op: 'enable', agent: 'antigravity', file: e.path, revision: 'frev', loc: { name: 'guard' }, enabled: false });
  expect((await screen.findByRole('status')).textContent).toContain('hooks.saved');
  ok = false;
  fireEvent.click(await waitFor(() => { const s = container.querySelector('.hk-toggle .cx-sw:not([disabled])'); expect(s).not.toBeNull(); return s as HTMLElement; }));
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('context.saveFailed');
});

// ---------------------------------------------------------------- フォルダーの範囲
test('フォルダーの範囲では足すボタンが無く、この場所で変えた行は戻せる', async () => {
  band.current = FOLDER;
  const row = plyRow('audit', { overridden: true, from: 'D:/work', cells: { claude: tog('on') } });
  const { source, calls, request } = makeSource({
    hooksMatrix: () => gridOf([row]), plyHooks: () => ({ hooks: [] }), scanHooks: () => scanOf(), revertHookRow: () => ({}),
  });
  const { container } = await open(source, 'audit');
  expect(container.querySelector('.cx-add')).toBeNull();
  expect(request.mock.calls.find(c => c[0] === 'hooksMatrix')?.[1]).toMatchObject({ cwd: 'D:/work/app' });
  fireEvent.click(container.querySelector('[data-key="audit"] .setting-row-reset') as HTMLElement);
  await waitFor(() => expect(calls('revertHookRow')).toEqual([{ cwd: 'D:/work/app', key: 'audit', revision: 'rev1' }]));
  expect((await screen.findByRole('status')).textContent).toContain('context.scope.reverted');
});

test('フォルダーが 0 のときは読み書きせずに案内だけを出す', async () => {
  band.current = { scope: 'folder' };
  const { source, request } = makeSource({});
  const { container } = render(<HooksSettings source={source} />);
  await waitFor(() => expect(container.textContent).toContain('settings.plugins.noFolder'));
  expect(request).not.toHaveBeenCalled();
});
