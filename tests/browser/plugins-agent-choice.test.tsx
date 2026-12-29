// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { HooksSettings } from '../../web/ui/frame/settings/plugins/HooksSettings';
import { InstructionsSettings } from '../../web/ui/frame/settings/plugins/InstructionsSettings';
import { McpSettings } from '../../web/ui/frame/settings/plugins/McpSettings';
import { SkillsSettings } from '../../web/ui/frame/settings/plugins/SkillsSettings';
import type { PluginsSource } from '../../web/ui/frame/settings/plugins/shared';

// 「どのエージェントで使うか」を行ごとに 1 つずつ選べること。指示・Skills・外部 MCP・Hooks を同じ見方で確かめる
const band = vi.hoisted(() => ({ current: null as null | { scope: 'account' | 'host' | 'folder'; folder?: string } }));
vi.mock('../../web/ui/frame/settings-scope', () => ({ useSettingScope: () => band.current }));
vi.mock('../../web/react-entry.mjs', () => ({ loadReactEntry: async () => ({ mountLineDifference: () => ({ dispose() {} }) }) }));

const FOLDER = 'D:/demo/app';
const ALL = ['claude', 'codex', 'antigravity', 'opencode', 'devin', 'copilot', 'grok'];
// Hooks を渡せるのは 6 つ（copilot には渡す仕組みが無い）
const HOOKABLE = ALL.filter(a => a !== 'copilot');
// 交互に入・切にして、入 → 切と切 → 入の両方を押す
const isOn = (agent: string) => ALL.indexOf(agent) % 2 === 0;

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
  localStorage.clear();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); band.current = null; });

const cellsOf = (agents: string[], cell: (on: boolean) => unknown) => Object.fromEntries(agents.map(a => [a, cell(isOn(a))]));
const docCells = cellsOf(ALL, on => ({ on }));
const mcpCells = cellsOf(ALL, on => ({ mode: 'toggle', state: on ? 'on' : 'off' }));
const hookCells = cellsOf(HOOKABLE, on => ({ mode: 'toggle', state: on ? 'on' : 'off' }));
const row = { on: true, anyOn: true, rowSwitchOn: true, rowMixed: true, rowChangeableOn: true, rowNextOn: false, switchable: true, from: null };
const pair = (make: (key: string) => unknown) => [make('target'), make('other')];

const answers: Record<string, unknown> = {
  plyInstructions: {
    items: pair(id => ({ id, name: id, body: '本文', target: 'all', on: true, tag: 'custom', agents: ALL.filter(isOn), layer: { account: true, host: false, accountOn: true } })),
    agents: ALL.map(id => ({ id, label: id })), routing: true, total: 10,
  },
  docMatrix: { agents: ALL, rows: pair(key => ({ ...row, key: `doc-${key}`, name: `doc-${key}`, cells: docCells })) },
  listPlyMcp: { servers: [{ name: 'target', transport: 'http', url: 'https://x.example/mcp', auth: 'none' }], revision: 'r', storage: { encrypted: true } },
  mcpMatrix: { agents: ALL, rows: [
    ...pair(key => ({ ...row, key, name: key, kind: 'ply', group: 'ply', transport: 'http', cells: mcpCells })),
    ...pair(key => ({ ...row, key: `own-${key}`, name: `own-${key}`, kind: 'config', group: 'agent', transport: 'http', origins: ['claude'], cells: mcpCells })),
  ] },
  hooksMatrix: { agents: HOOKABLE, revision: 'r', adopted: true, rows: [
    ...pair(key => ({ ...row, key, name: key, group: 'ply', event: 'PreToolUse', cells: hookCells })),
    ...pair(key => ({ ...row, key: `own-${key}`, command: `run-${key}`, group: 'own', agent: 'claude', event: 'PreToolUse', scanIds: [], cells: hookCells })),
  ] },
  plyHooks: { hooks: [] },
  scanHooks: { unifyTargets: [], entries: [], files: [], order: ['PreToolUse'], events: {} },
  invoke: { skills: [] },
};
const WRITES = ['setPlyInstructions', 'setDocAgent', 'setDocRow', 'setMcpAgent', 'setMcpRow', 'setHookAgent', 'setHookRow'];

function open(Page: (props: { source: PluginsSource }) => unknown) {
  const request = vi.fn(async (command: string) => (command === 'setPlyInstructions' ? answers.plyInstructions : answers[command] ?? {}));
  const Body = Page as (props: { source: PluginsSource }) => JSX.Element;
  const { container } = render(<Body source={{ request } as PluginsSource} />);
  const writes = () => (request.mock.calls as unknown[][]).filter(c => WRITES.includes(c[0] as string));
  return { container, writes };
}

const HOST = { scope: 'host' as const };
const ACCOUNT = { scope: 'account' as const };
const IN_FOLDER = { scope: 'folder' as const, folder: FOLDER };
type Sent = (agent: string, on: boolean) => [string, Record<string, unknown>];
const inFolder = { place: FOLDER, cwd: FOLDER };
const doc = (kind: string, place: Record<string, unknown>): Sent => (agent, on) => ['setDocAgent', { kind, key: 'doc-target', agent, on, ...place }];
const mcp = (name: string, place: Record<string, unknown>): Sent => (agent, on) => ['setMcpAgent', { name, agent, on, ...place }];
const hook = (key: string, place: Record<string, unknown>): Sent => (agent, on) => ['setHookAgent', { key, agent, on, revision: 'r', ...place }];
const ply = (scope: string): Sent => (agent, on) => ['setPlyInstructions', { action: 'toggleAgent', id: 'target', agent, on, scope }];

const CASES: [string, typeof band.current, (props: { source: PluginsSource }) => unknown, string, string[], Sent, boolean?][] = [
  ['Pleiad の指示・アカウント', ACCOUNT, InstructionsSettings, '[data-id="target"]', ALL, ply('account')],
  ['Pleiad の指示・この PC', HOST, InstructionsSettings, '[data-id="target"]', ALL, ply('host')],
  ['ファイルの指示・この PC', HOST, InstructionsSettings, '[data-key="doc-target"]', ALL, doc('instruction', { place: 'default' })],
  ['ファイルの指示・フォルダー', IN_FOLDER, InstructionsSettings, '[data-key="doc-target"]', ALL, doc('instruction', inFolder)],
  ['Skills・この PC', HOST, SkillsSettings, '[data-key="doc-target"]', ALL, doc('skill', { place: 'default' })],
  ['Skills・フォルダー', IN_FOLDER, SkillsSettings, '[data-key="doc-target"]', ALL, doc('skill', inFolder)],
  ['登録した外部 MCP・この PC', HOST, McpSettings, '[data-key="target"]', ALL, mcp('target', { place: null })],
  ['登録した外部 MCP・フォルダー', IN_FOLDER, McpSettings, '[data-key="target"]', ALL, mcp('target', inFolder)],
  // ほかのエージェントの設定にある MCP は、持たないエージェントへ広げる前に 1 回だけ確かめる
  ['エージェント自身の外部 MCP・この PC', HOST, McpSettings, '[data-key="own-target"]', ALL, mcp('own-target', { place: null }), true],
  ['エージェント自身の外部 MCP・フォルダー', IN_FOLDER, McpSettings, '[data-key="own-target"]', ALL, mcp('own-target', inFolder), true],
  ['登録した Hook・この PC', HOST, HooksSettings, '[data-key="target"]', HOOKABLE, hook('target', {})],
  ['登録した Hook・フォルダー', IN_FOLDER, HooksSettings, '[data-key="target"]', HOOKABLE, hook('target', { cwd: FOLDER })],
  ['エージェント自身の Hook・この PC', HOST, HooksSettings, '[data-key="own-target"]', HOOKABLE, hook('own-target', {})],
  ['エージェント自身の Hook・フォルダー', IN_FOLDER, HooksSettings, '[data-key="own-target"]', HOOKABLE, hook('own-target', { cwd: FOLDER })],
];

test.each(CASES)('%s: エージェントを 1 つ押すと、その行のそのエージェントだけを 1 回で書く', async (_name, scope, Page, at, agents, sent, asks) => {
  band.current = scope;
  for (const agent of agents) {
    const { container, writes } = open(Page);
    const target = await waitFor(() => { const e = container.querySelector(at); expect(e).not.toBeNull(); return e as HTMLElement; });
    const chips = [...target.querySelectorAll('.cx-ag[data-agent]')] as HTMLElement[];
    expect(chips.map(c => c.dataset.agent)).toEqual(agents);
    expect(chips.map(c => c.getAttribute('aria-pressed'))).toEqual(agents.map(a => String(isOn(a))));
    expect(chips.some(c => c.getAttribute('aria-disabled') === 'true')).toBe(false);
    fireEvent.click(chips.find(c => c.dataset.agent === agent) as HTMLElement);
    if (asks && !isOn(agent)) {
      const ok = await waitFor(() => { const e = container.querySelector('.cx-ask .btn-primary'); expect(e).not.toBeNull(); return e as HTMLElement; });
      expect(writes()).toEqual([]);
      fireEvent.click(ok);
    }
    await waitFor(() => expect(writes()).toEqual([sent(agent, !isOn(agent))]));
    expect(container.querySelector('.cx-ask')).toBeNull();
    cleanup();
  }
});

test('Pleiad の指示・フォルダー: エージェントごとの入切を見せるだけで、押しても書かない', async () => {
  band.current = IN_FOLDER;
  const { container, writes } = open(InstructionsSettings);
  const target = await waitFor(() => { const e = container.querySelector('[data-id="target"]'); expect(e).not.toBeNull(); return e as HTMLElement; });
  const chips = [...target.querySelectorAll('.cx-ag[data-agent]')] as HTMLElement[];
  expect(chips.map(c => [c.dataset.agent, c.getAttribute('aria-pressed'), c.getAttribute('aria-disabled')]))
    .toEqual(ALL.map(a => [a, String(isOn(a)), 'true']));
  for (const chip of chips) fireEvent.click(chip);
  expect(writes()).toEqual([]);
});
