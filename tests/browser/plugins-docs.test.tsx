// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { InstructionsSettings } from '../../web/ui/frame/settings/plugins/InstructionsSettings';
import { SkillsSettings } from '../../web/ui/frame/settings/plugins/SkillsSettings';
import { PinnedSources } from '../../web/ui/frame/settings/plugins/PinnedSources';
import { PlaceStatus } from '../../web/ui/frame/settings/plugins/PlaceStatus';
import { frontmatter } from '../../web/ui/frame/settings/plugins/DocPeek';
import { ChoiceButton, TriSwitch } from '../../web/ui/frame/settings/plugins/controls';
import type { PluginsSource } from '../../web/ui/frame/settings/plugins/shared';

// この環境では辞書ファイルを読めず、文は訳のキーのまま出る（plugins-settings.test.tsx と同じ）
const band = vi.hoisted(() => ({ current: null as null | { scope: 'account' | 'host' | 'folder'; folder?: string } }));
vi.mock('../../web/ui/frame/settings-scope', () => ({ useSettingScope: () => band.current }));

const FOLDER = 'D:/demo/app';
const HOST = { scope: 'host' as const };
const IN_FOLDER = { scope: 'folder' as const, folder: FOLDER };

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
  localStorage.clear();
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
  const calls = (command: string) => request.mock.calls.filter(c => c[0] === command).map(c => c[1]);
  return { source, request, calls, commands: () => request.mock.calls.map(c => c[0] as string) };
}

const docRow = (key: string, extra: Record<string, unknown> = {}) => ({
  key, name: key, cells: { claude: { on: true } }, anyOn: true, rowSwitchOn: true, rowChangeableOn: true, rowNextOn: false, from: null, ...extra,
});
const grid = (rows: unknown[], agents = ['claude']) => ({ agents, rows });

// ---------------------------------------------------------------- 共通でない部品の読み上げ（共通の部品には足さない）
test('TriSwitch: aria-pressed は true・mixed・false の 3 つを伝え、role や aria-checked は付けない', () => {
  const view = render(<>
    <TriSwitch state="true" aria-label="on" />
    <TriSwitch state="mixed" aria-label="mixed" />
    <TriSwitch state="false" aria-label="off" />
  </>);
  const get = (name: string) => view.getByLabelText(name);
  expect(get('on').getAttribute('aria-pressed')).toBe('true');
  expect(get('mixed').getAttribute('aria-pressed')).toBe('mixed');
  expect(get('off').getAttribute('aria-pressed')).toBe('false');
  for (const name of ['on', 'mixed', 'off']) {
    expect(get(name).getAttribute('role')).toBeNull();
    expect(get(name).getAttribute('aria-checked')).toBeNull();
    expect(get(name).className).toContain('cx-sw');
  }
});

test('ChoiceButton: 選んでいるかを aria-pressed の true・false で伝え、押すと onClick を呼ぶ', () => {
  const onClick = vi.fn();
  const view = render(<>
    <ChoiceButton checked aria-label="a" onClick={onClick} />
    <ChoiceButton checked={false} aria-label="b" onClick={onClick} />
  </>);
  expect(view.getByLabelText('a').getAttribute('aria-pressed')).toBe('true');
  expect(view.getByLabelText('b').getAttribute('aria-pressed')).toBe('false');
  expect(view.getByLabelText('a').getAttribute('role')).toBeNull();
  fireEvent.click(view.getByLabelText('b'));
  expect(onClick).toHaveBeenCalledTimes(1);
});

// ---------------------------------------------------------------- エージェントのチップ・確認・保存の失敗
test('エージェントのチップ: 押すとそのエージェントだけ書き、鍵つきは押しても何も送らない', async () => {
  band.current = HOST;
  const row = docRow('review', {
    cells: { claude: { on: true }, codex: { on: true, locked: true, tip: '固定' } },
  });
  const { source, request, calls } = makeSource({
    docMatrix: () => grid([row], ['claude', 'codex']), setDocAgent: () => ({}),
  });
  const { container } = render(<SkillsSettings source={source} />);
  await screen.findByText('review');
  const claude = container.querySelector('[data-agent="claude"]') as HTMLElement;
  const codex = container.querySelector('[data-agent="codex"]') as HTMLElement;
  expect(claude.getAttribute('aria-pressed')).toBe('true');
  expect(codex.getAttribute('aria-pressed')).toBe('true');
  expect(codex.getAttribute('aria-disabled')).toBe('true');
  expect(codex.getAttribute('data-tip')).toBeTruthy();
  fireEvent.click(codex);
  expect(calls('setDocAgent')).toHaveLength(0);
  fireEvent.click(claude);
  await waitFor(() => expect(request).toHaveBeenCalledWith('setDocAgent', { kind: 'skill', key: 'review', place: 'default', agent: 'claude', on: false }));
});

test('確認の質問: 別のエージェントの設定から広げるときは 1 回だけ確かめ、確かめるまで書かない', async () => {
  band.current = HOST;
  const row = docRow('shared', {
    cells: { claude: { on: false }, codex: { on: true } }, origins: [{ agent: 'codex' }],
  });
  const { source, calls } = makeSource({ docMatrix: () => grid([row], ['claude', 'codex']), setDocAgent: () => ({}) });
  const { container } = render(<SkillsSettings source={source} />);
  await screen.findByText('shared');
  const claude = () => container.querySelector('[data-agent="claude"]') as HTMLElement;
  fireEvent.click(claude());
  const ask = await waitFor(() => {
    const found = container.querySelector('.cx-ask');
    expect(found).not.toBeNull();
    return found as HTMLElement;
  });
  expect(ask.getAttribute('role')).toBe('group');
  expect(calls('setDocAgent')).toHaveLength(0);
  fireEvent.click(ask.querySelector('.btn-primary') as HTMLElement);
  await waitFor(() => expect(calls('setDocAgent')).toEqual([{ kind: 'skill', key: 'shared', place: 'default', agent: 'claude', on: true }]));
  expect(container.querySelector('.cx-ask')).toBeNull();
  // 同じ行は 2 回目から聞かない
  fireEvent.click(claude());
  await waitFor(() => expect(calls('setDocAgent')).toHaveLength(2));
  expect(container.querySelector('.cx-ask')).toBeNull();
});

test('確認の質問は × で閉じられ、閉じたときは何も書かない', async () => {
  band.current = HOST;
  const row = docRow('shared', { cells: { claude: { on: false }, codex: { on: true } }, origins: [{ agent: 'codex' }] });
  const { source, calls } = makeSource({ docMatrix: () => grid([row], ['claude', 'codex']), setDocAgent: () => ({}) });
  const { container } = render(<SkillsSettings source={source} />);
  await screen.findByText('shared');
  fireEvent.click(container.querySelector('[data-agent="claude"]') as HTMLElement);
  const ask = await waitFor(() => { const f = container.querySelector('.cx-ask'); expect(f).not.toBeNull(); return f as HTMLElement; });
  fireEvent.click(ask.querySelector('.tbtn') as HTMLElement);
  expect(container.querySelector('.cx-ask')).toBeNull();
  expect(calls('setDocAgent')).toHaveLength(0);
});

test('保存に失敗したら理由を出し、見た目は先に変えない（読み直しもしない）', async () => {
  band.current = HOST;
  const { source, calls } = makeSource({
    docMatrix: () => grid([docRow('review')]),
    setDocRow: () => { throw new Error('disk full'); },
  });
  const { container } = render(<SkillsSettings source={source} />);
  await screen.findByText('review');
  const sw = container.querySelector('.cx-sw') as HTMLElement;
  expect(sw.getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(sw);
  const alert = await screen.findByRole('alert');
  expect(alert.className).toContain('bad');
  expect(alert.textContent).toContain('context.saveFailed');
  expect(sw.getAttribute('aria-pressed')).toBe('true');
  expect(calls('docMatrix')).toHaveLength(1);
});

test('保存したら読み直し、押した直後の見た目は変えない', async () => {
  band.current = HOST;
  let on = true;
  const { source, calls } = makeSource({
    docMatrix: () => grid([docRow('review', { rowSwitchOn: on, rowChangeableOn: on, rowNextOn: !on })]),
    setDocRow: args => { on = args.on; return {}; },
  });
  const { container } = render(<SkillsSettings source={source} />);
  await screen.findByText('review');
  fireEvent.click(container.querySelector('.cx-sw') as HTMLElement);
  await waitFor(() => expect((container.querySelector('.cx-sw') as HTMLElement).getAttribute('aria-pressed')).toBe('false'));
  expect(calls('docMatrix').length).toBeGreaterThanOrEqual(2);
  expect(container.querySelector('.cx-status')?.textContent).toBe('context.saved');
});

test('一部だけオンの行は mixed で伝え、鍵つきのオンが残る行は鍵の印とスイッチを押せない理由を出す', async () => {
  band.current = HOST;
  const { source, calls } = makeSource({
    docMatrix: () => grid([
      docRow('partial', { rowMixed: true }),
      docRow('fixed', { rowLocked: true, rowChangeableOn: false, cells: { claude: { on: true, locked: true, reason: 'own' } } }),
    ]),
    setDocRow: () => ({}),
  });
  const { container } = render(<SkillsSettings source={source} />);
  await screen.findByText('partial');
  const partial = container.querySelector('[data-key="partial"] .cx-sw') as HTMLElement;
  expect(partial.getAttribute('aria-pressed')).toBe('mixed');
  const fixed = container.querySelector('[data-key="fixed"] .cx-sw') as HTMLElement;
  expect(fixed.getAttribute('aria-disabled')).toBe('true');
  expect(fixed.getAttribute('data-tip')).toBeTruthy();
  fireEvent.click(fixed);
  expect(calls('setDocRow')).toHaveLength(0);
});

// ---------------------------------------------------------------- 戻した操作: 中身の確認・同名 Skill の選択・検索・サイズ・修復
test('行を押すと中身（パスと frontmatter）が開き、もう一度押すと閉じる。frontmatter は key: value を切り出す', async () => {
  band.current = HOST;
  const content = '---\nname: review\ndescription: "コードを見る"\n---\n本文です';
  const { source } = makeSource({
    docMatrix: () => grid([docRow('review', { kind: 'skill', path: 'C:/Users/me/.claude/skills/review/SKILL.md', content })]),
  });
  const { container } = render(<SkillsSettings source={source} />);
  await screen.findByText('review');
  expect(container.querySelector('.cx-peek')).toBeNull();
  const open = container.querySelector('.cx-tog.nm') as HTMLElement;
  expect(open.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(open);
  await waitFor(() => expect(container.querySelector('.cx-peek')).not.toBeNull());
  expect(open.getAttribute('aria-expanded')).toBe('true');
  expect(container.querySelector('.cx-peek .cx-path')?.textContent).toBe('~/.claude/skills/review/SKILL.md');
  const meta = [...container.querySelectorAll('.cx-peek .fm .k')].map(n => n.textContent);
  expect(meta).toEqual(['name', 'description']);
  expect(container.querySelector('.cx-peek .fm')?.textContent).toContain('コードを見る');
  fireEvent.click(open);
  expect(container.querySelector('.cx-peek')).toBeNull();
  expect(frontmatter('本文だけ')).toEqual({ meta: [], body: '本文だけ' });
});

test('同じ名前の Skill が別の実体で複数あるときは、どれを使うかを選んで prefer に保存する', async () => {
  band.current = HOST;
  const first = 'C:/a/skills/lint/SKILL.md';
  const second = 'C:/b/skills/lint/SKILL.md';
  const row = docRow('lint', { kind: 'skill', path: first, duplicates: [{ path: first }, { path: second }] });
  const { source, calls } = makeSource({
    docMatrix: () => ({ ...grid([row]), prefer: {} }),
    contextSettings: () => ({ defaults: { kinds: { skill: { value: { owner: 'x', prefer: { other: 'C:/z' } } } } } }),
    setContextSettings: () => ({}),
  });
  const { container } = render(<SkillsSettings source={source} />);
  await waitFor(() => expect(container.querySelector('[data-key="lint"]')).not.toBeNull());
  const radios =container.querySelectorAll('.cx-choice input[type="radio"]');
  expect(radios).toHaveLength(2);
  expect((radios[0] as HTMLInputElement).checked).toBe(true);
  // まだ選んでいないので、使っている方は「先に見つかった方」
  expect([...container.querySelectorAll('.cx-choice label')].map(l => l.querySelector('.plg-by')?.textContent)).toEqual(['sessionContext.mcp.byFirst', undefined]);
  fireEvent.click(radios[1]);
  await waitFor(() => expect(calls('setContextSettings')).toHaveLength(1));
  expect(calls('setContextSettings')[0]).toEqual({
    place: null, kind: 'skill', value: { owner: 'x', prefer: { other: 'C:/z', lint: second } },
  });
});

test('同じ名前の Skill を設定で選んであるときは、使っている方に「設定で選んだもの」と出す', async () => {
  band.current = HOST;
  const first = 'C:/a/skills/lint/SKILL.md';
  const second = 'C:/b/skills/lint/SKILL.md';
  const row = docRow('lint', { kind: 'skill', path: second, duplicates: [{ path: first }, { path: second }] });
  const { source } = makeSource({ docMatrix: () => ({ ...grid([row]), prefer: { lint: second } }) });
  const { container } = render(<SkillsSettings source={source} />);
  await waitFor(() => expect(container.querySelector('.cx-choice')).not.toBeNull());
  expect([...container.querySelectorAll('.cx-choice label')].map(l => l.querySelector('.plg-by')?.textContent)).toEqual([undefined, 'sessionContext.mcp.byPrefer']);
});

test('ファイルの指示が 0 件の範囲から移って読めなかったときも、理由と「直す」を隠さない', async () => {
  band.current = HOST;
  const { source } = makeSource({
    plyInstructions: () => ({ items: [], agents: [], total: 0 }),
    docMatrix: ({ cwd }) => {
      if (cwd) throw Object.assign(new Error('unreadable'), { code: 'DOC_AGENTS_UNREADABLE' });
      return grid([]);
    },
    contextSettings: () => ({}),
  });
  const view = render(<InstructionsSettings source={source} />);
  await waitFor(() => expect(view.container.querySelector('.plg-none')).not.toBeNull());
  // アカウントの範囲には節が無い。そこを通ってフォルダーへ移る
  band.current = { scope: 'account' };
  view.rerender(<InstructionsSettings source={source} />);
  await waitFor(() => expect(view.container.querySelector('.plg-none')).toBeNull());
  band.current = IN_FOLDER;
  view.rerender(<InstructionsSettings source={source} />);
  const repair = await screen.findByText('context.repairDocAgents');
  await waitFor(() => expect(repair.closest('.plg-none')).toBeNull());
  expect(view.container.querySelector('[role="alert"]')?.textContent).toContain('context.loadFailed');
});

test('実体が同じ重複は選ばせない（選択肢は実体が 2 つ以上のときだけ）', async () => {
  band.current = HOST;
  const a = 'C:/a/skills/lint/SKILL.md';
  const row = docRow('lint', { kind: 'skill', path: a, duplicates: [{ path: a, realPath: 'C:/real' }, { path: 'C:/link/skills/lint/SKILL.md', realPath: 'C:/real' }] });
  const { source } = makeSource({ docMatrix: () => grid([row]) });
  const { container } = render(<SkillsSettings source={source} />);
  await waitFor(() => expect(container.querySelector('[data-key="lint"]')).not.toBeNull());
  expect(container.querySelector('.cx-choice')).toBeNull();
});

test('Skills の検索: 名前かパスで絞り込み、合うものが無いときはそう伝える（読み書きしない）', async () => {
  band.current = HOST;
  const { source, commands } = makeSource({
    docMatrix: () => grid([docRow('alpha', { path: 'C:/x/alpha/SKILL.md' }), docRow('beta', { path: 'C:/x/beta/SKILL.md' })]),
  });
  const { container } = render(<SkillsSettings source={source} />);
  await screen.findByText('alpha');
  const input = container.querySelector('.cx-find input') as HTMLInputElement;
  fireEvent.change(input, { target: { value: 'BET' } });
  expect([...container.querySelectorAll('.cx-row')].map(r => r.getAttribute('data-key'))).toEqual(['beta']);
  fireEvent.change(input, { target: { value: 'x/alpha' } });
  expect([...container.querySelectorAll('.cx-row')].map(r => r.getAttribute('data-key'))).toEqual(['alpha']);
  fireEvent.change(input, { target: { value: 'nothing' } });
  expect(container.querySelectorAll('.cx-row')).toHaveLength(0);
  expect(container.textContent).toContain('context.find.none');
  expect(commands().filter(c => !['docMatrix', 'invoke'].includes(c))).toEqual([]);
});

test('指示のファイルごとのサイズ（目安のトークン）を、指示の行にだけ出す', async () => {
  band.current = HOST;
  const handlers = {
    plyInstructions: () => ({ items: [], agents: [{ id: 'claude', label: 'Claude' }], routing: true, total: 0 }),
    docMatrix: (args: { kind: string }) => grid([docRow(args.kind === 'instruction' ? 'CLAUDE.md' : 'review', { tokens: 120 })]),
  };
  const ins = render(<InstructionsSettings source={makeSource(handlers).source} />);
  await screen.findByText('CLAUDE.md');
  expect(ins.container.querySelector('[data-key="CLAUDE.md"] ~ .cx-tok, .cx-row .cx-tok')).not.toBeNull();
  ins.unmount();
  const skills = render(<SkillsSettings source={makeSource(handlers).source} />);
  await screen.findByText('review');
  expect(skills.container.querySelector('.cx-tok')).toBeNull();
});

test('エージェントの設定の表が壊れて読めないとき、「直す」を出し、押すと修復して読み直す', async () => {
  band.current = HOST;
  let broken = true;
  const { source, calls } = makeSource({
    docMatrix: () => {
      if (broken) throw Object.assign(new Error('unreadable'), { code: 'DOC_AGENTS_UNREADABLE' });
      return grid([docRow('review')]);
    },
    repairDocAgents: () => { broken = false; return { backup: 'agents.bak' }; },
  });
  const { container } = render(<SkillsSettings source={source} />);
  const repair = await screen.findByText('context.repairDocAgents');
  fireEvent.click(repair);
  await screen.findByText('review');
  expect(calls('repairDocAgents')).toHaveLength(1);
  expect(container.textContent).toContain('context.repairedDocAgents');
});

test('読めない原因が別のときは「直す」を出さない', async () => {
  band.current = HOST;
  const { source } = makeSource({ docMatrix: () => { throw Object.assign(new Error('busy'), { code: 'OTHER' }); } });
  render(<SkillsSettings source={source} />);
  await waitFor(() => expect(screen.queryByText('context.repairDocAgents')).toBeNull());
});

// ---------------------------------------------------------------- 読み込み元（前から固定されていた人にだけ）
const pinnedView = (marker: boolean) => ({
  pluginSourcesPinned: marker,
  defaults: {
    kinds: {
      instruction: { value: { user: { sources: ['claude', 'common'] }, directory: { sources: ['claude'] }, owner: 'x' } },
      skill: { value: { user: { sources: ['claude'] } } },
      mcp: { value: { user: { sources: [] } } },
    },
  },
});

test('読み込み元の一覧: 印の無い人には何も出さず、読みにも行かない', async () => {
  const { source, commands } = makeSource({ contextSettings: () => pinnedView(false) });
  const { container } = render(<PinnedSources source={source} />);
  await waitFor(() => expect(commands()).toContain('contextSettings'));
  await Promise.resolve();
  expect(container.innerHTML).toBe('');
});

test('読み込み元の一覧: 印があっても固定の読み込み元が 1 つも無ければ何も出さない', async () => {
  const view = pinnedView(true);
  for (const kind of Object.values(view.defaults.kinds) as { value: { user?: { sources: string[] }; directory?: { sources: string[] } } }[]) {
    kind.value.user = { sources: [] }; kind.value.directory = { sources: [] };
  }
  const { source, commands } = makeSource({ contextSettings: () => view });
  const { container } = render(<PinnedSources source={source} />);
  await waitFor(() => expect(commands()).toContain('contextSettings'));
  await Promise.resolve();
  expect(container.innerHTML).toBe('');
});

test('読み込み元の一覧: 印のある人には、何を読んでいるかの一覧が出て、「外す」はその読み込み元だけを抜いて保存する', async () => {
  const view = pinnedView(true);
  const { source, calls } = makeSource({ contextSettings: () => view, setContextSettings: () => ({}) });
  const { container } = render(<PinnedSources source={source} />);
  await screen.findByText('settings.plugins.pinned.title');
  expect([...container.querySelectorAll('[data-source]')].map(n => n.getAttribute('data-source'))).toEqual(['claude', 'common']);
  expect([...container.querySelectorAll('[data-source] .p')].map(n => n.textContent)).toEqual([
    'settings.plugins.kind.instructionsettings.plugins.kind.joinsettings.plugins.kind.skill', 'settings.plugins.kind.instruction',
  ]);
  fireEvent.click(container.querySelector('[data-source="claude"] .btn') as HTMLElement);
  await waitFor(() => expect(calls('setContextSettings')).toHaveLength(2));
  const sent = calls('setContextSettings');
  expect(sent.map(c => c.kind)).toEqual(['instruction', 'skill']);
  expect(sent.every(c => c.place === null)).toBe(true);
  expect(sent[0].value).toEqual({ user: { sources: ['common'] }, directory: { sources: [] }, owner: 'x' });
  expect(sent[1].value).toEqual({ user: { sources: [] } });
  expect(container.textContent).toContain('settings.plugins.pinned.removed');
});


test('読み込み元を外す保存に失敗したら理由を出し、一覧はそのまま', async () => {
  const { source } = makeSource({ contextSettings: () => pinnedView(true), setContextSettings: () => { throw new Error('nope'); } });
  const { container } = render(<PinnedSources source={source} />);
  await screen.findByText('settings.plugins.pinned.title');
  fireEvent.click(container.querySelector('[data-source="claude"] .btn') as HTMLElement);
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('context.saveFailed');
  expect(container.querySelector('[data-source="claude"]')).not.toBeNull();
});

// ---------------------------------------------------------------- 帯の右の「フォルダーの範囲の状態」とまとめて戻す
const placeSource = (entry: Record<string, unknown> | null) => {
  let places = entry ? [entry] : [];
  const made = makeSource({
    contextScopes: () => ({ places }),
    removeContextPlace: () => { places = []; return {}; },
  });
  return made;
};

test('フォルダーの設定がこの PC の設定どおりなら、そう出して戻すボタンは出さない', async () => {
  const { source } = placeSource({ id: 'f', path: FOLDER, parent: null, changes: { total: 0, roots: 0 } });
  const { container } = render(<PlaceStatus source={source} folder={FOLDER} />);
  await screen.findByText('context.scope.same');
  expect(container.querySelector('button')).toBeNull();
});

test('ほかの走査と重なって断られても、待って読み直して件数を出す', async () => {
  let refused = 1;
  const { source } = makeSource({ contextScopes: () => {
    if (refused-- > 0) throw Object.assign(new Error('busy'), { code: 'SCAN_BUSY' });
    return { places: [{ id: 'f', path: FOLDER, parent: null, changes: { total: 2, roots: 0 } }] };
  } });
  render(<PlaceStatus source={source} folder={FOLDER} />);
  await screen.findByText('context.scope.changesFrom');
  expect(screen.getByText('context.scope.revertAll')).not.toBeNull();
});

test('変えたものがあるときは件数と「全部戻す」を出し、確かめてから removeContextPlace を呼ぶ', async () => {
  const made = placeSource({ id: 'f', path: FOLDER, parent: null, changes: { total: 3, roots: 1 } });
  const { container } = render(<PlaceStatus source={made.source} folder={FOLDER} />);
  await screen.findByText('context.scope.changesFrom');
  fireEvent.click(screen.getByText('context.scope.revertAll'));
  expect(container.querySelector('.cx-ask')).not.toBeNull();
  expect(made.calls('removeContextPlace')).toHaveLength(0);
  // やめると何も送らない
  fireEvent.click(container.querySelector('.cx-ask .tbtn') as HTMLElement);
  expect(container.querySelector('.cx-ask')).toBeNull();
  fireEvent.click(screen.getByText('context.scope.revertAll'));
  fireEvent.click(screen.getByText('context.scope.confirmRevert'));
  await waitFor(() => expect(made.calls('removeContextPlace')).toEqual([{ place: FOLDER }]));
  await screen.findByText('context.scope.same');
  expect(container.querySelector('[role="status"]')?.textContent).toContain('context.scope.reverted');
});

test('フォルダーが見つからないときは「設定を消す」を出す。失敗したら理由を出して確認のまま残る', async () => {
  const { source, request } = makeSource({
    contextScopes: () => ({ places: [{ id: 'f', path: FOLDER, missing: true, parent: null, changes: { total: 2, roots: 0 } }] }),
    removeContextPlace: () => { throw new Error('locked'); },
  });
  const { container } = render(<PlaceStatus source={source} folder={FOLDER} />);
  await screen.findByText('context.scope.missingChanges');
  fireEvent.click(screen.getByText('context.scope.removeAll'));
  fireEvent.click(screen.getByText('context.scope.confirmRemove'));
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('context.saveFailed');
  expect(container.querySelector('.cx-ask')).not.toBeNull();
  expect(request).toHaveBeenCalledWith('removeContextPlace', { place: FOLDER });
});

test('PlaceStatus は読めるまで何も出さない（別のフォルダーの結果は使わない）', async () => {
  const { source } = placeSource({ id: 'other', path: 'D:/other', parent: null, changes: { total: 5, roots: 0 } });
  const { container } = render(<PlaceStatus source={source} folder={FOLDER} />);
  await screen.findByText('context.scope.same');
  expect(container.textContent).not.toContain('context.scope.changesFrom');
});

// ---------------------------------------------------------------- 指示の並べ替え・削除（端・失敗・読み取り専用）
const insItem = (id: string, extra: Record<string, unknown> = {}) => ({
  id, name: id, body: `${id} の本文`, target: 'all', on: true, tag: 'custom', agents: ['claude'], ...extra,
});
const insState = (items: unknown[]) => ({ items, agents: [{ id: 'claude', label: 'Claude' }], routing: true, total: 10 });
const noDocs = { docMatrix: () => grid([]) };

test('指示の並べ替え: 先頭の ↑・末尾の ↓ は押せず、押した行は order の id の並びで保存する（追加した指示だけ）', async () => {
  band.current = HOST;
  const items = [insItem('a'), insItem('b'), insItem('c')];
  const { source, calls } = makeSource({
    ...noDocs, plyInstructions: () => insState(items),
    setPlyInstructions: (args: any) => insState(args.action === 'order' ? args.ids.map((id: string) => items.find(i => i.id === id)) : items),
  });
  const { container } = render(<InstructionsSettings source={source} />);
  await waitFor(() => expect(container.querySelector('[data-id="a"]')).not.toBeNull());
  const btn = (id: string, dir: 0 | 1) => container.querySelectorAll(`[data-id="${id}"] .tmove .tbtn`)[dir] as HTMLButtonElement;
  expect(btn('a', 0).disabled).toBe(true);
  expect(btn('a', 1).disabled).toBe(false);
  expect(btn('c', 1).disabled).toBe(true);
  expect([...container.querySelectorAll('[data-id]')].map(row => row.getAttribute('data-id'))).toEqual(['a', 'b', 'c']);
  // 端は押しても何も送らない
  fireEvent.click(btn('a', 0));
  fireEvent.click(btn('c', 1));
  expect(calls('setPlyInstructions')).toHaveLength(0);
  // a の下は b
  fireEvent.click(btn('a', 1));
  await waitFor(() => expect(calls('setPlyInstructions')).toEqual([{ action: 'order', ids: ['b', 'a', 'c'], scope: 'host' }]));
  expect((await screen.findByRole('status')).textContent).toContain('context.saved');
});

test('並べ替えに失敗したら理由を出し、並びは変えない', async () => {
  band.current = HOST;
  const items = [insItem('a'), insItem('b')];
  const { source } = makeSource({ ...noDocs, plyInstructions: () => insState(items), setPlyInstructions: () => { throw new Error('busy'); } });
  const { container } = render(<InstructionsSettings source={source} />);
  await waitFor(() => expect(container.querySelector('[data-id="a"]')).not.toBeNull());
  fireEvent.click(container.querySelectorAll('[data-id="a"] .tmove .tbtn')[1] as HTMLElement);
  expect((await screen.findByRole('alert')).textContent).toContain('context.saveFailed');
  expect(Array.from(container.querySelectorAll('.cx-ply .cx-row')).map(r => r.getAttribute('data-id'))).toEqual(['a', 'b']);
});

test('指示の削除は 2 度押して初めて書く。失敗したら理由を出す', async () => {
  band.current = HOST;
  let fail = true;
  const items = [insItem('a'), insItem('b')];
  const { source, calls } = makeSource({
    ...noDocs, plyInstructions: () => insState(items),
    setPlyInstructions: () => { if (fail) throw new Error('busy'); return insState([items[0]]); },
  });
  const { container } = render(<InstructionsSettings source={source} />);
  await waitFor(() => expect(container.querySelector('[data-id="b"]')).not.toBeNull());
  fireEvent.click(container.querySelector('[data-id="b"] .cx-open') as HTMLElement);
  const del = () => Array.from(container.querySelectorAll('.cx-peek .acts .btn')).find(b => /context\.ply\.delete/.test(b.textContent ?? '')) as HTMLElement;
  fireEvent.click(del());
  expect(calls('setPlyInstructions')).toHaveLength(0);
  expect(del().textContent).toBe('context.ply.deleteConfirm');
  fireEvent.click(del());
  expect((await screen.findByRole('alert')).textContent).toContain('context.saveFailed');
  fail = false;
  fireEvent.click(container.querySelector('[data-id="b"] .cx-open') as HTMLElement);
  fireEvent.click(del());
  fireEvent.click(del());
  await waitFor(() => expect(container.querySelector('[data-id="b"]')).toBeNull());
  expect(calls('setPlyInstructions').pop()).toEqual({ action: 'delete', id: 'b', scope: 'host' });
});

test('フォルダーの範囲の指示は読み取り専用: 並べ替え・足す・直す・消すを出さず、スイッチは鍵つきで押しても書かない', async () => {
  band.current = IN_FOLDER;
  const items = [insItem('a'), insItem('b')];
  const { source, calls } = makeSource({ ...noDocs, plyInstructions: () => insState(items), setPlyInstructions: () => insState(items) });
  const { container } = render(<InstructionsSettings source={source} />);
  await waitFor(() => expect(container.querySelector('[data-id="a"]')).not.toBeNull());
  expect(container.textContent).toContain('settings.plugins.pcWide');
  expect(container.querySelector('.cx-list.ro')).not.toBeNull();
  expect(container.querySelector('.tmove')).toBeNull();
  expect(container.querySelector('.cx-add')).toBeNull();
  const sw = container.querySelector('[data-id="a"] .cx-sw') as HTMLElement;
  expect(sw.getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(sw);
  fireEvent.click(container.querySelector('[data-id="a"] .cx-open') as HTMLElement);
  expect(container.querySelector('.cx-peek .acts .btn')).toBeNull();
  expect(calls('setPlyInstructions')).toHaveLength(0);
});
