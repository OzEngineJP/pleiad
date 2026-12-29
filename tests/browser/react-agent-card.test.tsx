// @vitest-environment jsdom
import { cleanup, fireEvent } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { createRoot } from 'react-dom/client';
import { mountAgentCard } from '../../web/ui/composer/AgentCard';

vi.mock('../../web/i18n.mjs', () => ({
  t: (key: string, values: Record<string, string> = {}) => ({
    'composer.autoPick.label': 'エージェントとモデルを自動で選ぶ',
    'composer.autoPick.value': '自動で選択',
    'composer.autoPick.chip': '自動',
    'composer.agent': 'エージェント',
    'composer.endpoint.title': '接続先',
    'composer.model.title': 'モデル',
    'composer.effort.label': 'エフォート',
    'chat.composer.mode': '承認モード',
    'chat.model.default': '既定',
    'chat.next.useDefault': '既定に従う',
    'composer.model.search': 'モデルを検索',
    'composer.model.searchLabel': 'モデルを検索',
    'composer.model.loading': '読み込んでいます…',
    'composer.model.other': 'ほかのモデル',
    'composer.model.notListed': '一覧にありません',
    'composer.model.candidates': 'モデルの候補',
    'composer.model.noList': '一覧がありません',
    'composer.model.cloudStopped': 'クラウドが止まっています · 送ると起動します。起動したあとで、エージェントとモデルを選べます',
    'composer.model.cloudStoppedChip': 'クラウド停止',
    'channels:bot.hosts.start': '起動する',
    'composer.model.cliUpdate.title': '{{agent}} の更新があります',
    'composer.model.cliUpdate.note': '更新すると、最新のモデルが選べます',
    'composer.model.cliUpdate.noteOn': '{{host}} で更新すると、最新のモデルが選べます',
    'composer.model.cliUpdate.elsewhere': '{{host}} の Pleiad で {{agent}} を更新すると、最新のモデルが選べます。',
    'composer.usage': '使用量',
    'composer.endpoint.manage': '接続先を管理…',
    'settings.agents.claudeSdk.terms': '利用規約',
  }[key]?.replace(/\{\{(\w+)\}\}/g, (_, name) => values[name] ?? '') ?? key),
}));

type Loose = Record<string, any>;
const modes = Object.fromEntries(['default', 'plan', 'acceptEdits', 'bypass', 'readOnly'].map(id => [id, { label: id, note: `${id} note` }]));

function target(overrides: Loose = {}): Loose {
  return {
    backend: 'claude', backendSwitchable: true,
    backends: [{ id: 'claude', label: 'Claude' }],
    models: { '': { label: '既定に従う', resolvesTo: 'sonnet' }, sonnet: { label: 'Sonnet 5' }, opus: { label: 'Opus 5.5' } },
    model: 'sonnet',
    efforts: { '': { resolvesTo: 'medium' }, low: {}, medium: { isDefault: true }, high: {} }, effort: 'medium',
    modes, mode: 'bypass', autoPick: null,
    destination: { backendLabel: () => 'Claude' },
    ...overrides,
  };
}

function mountCard(initial = target(), on: Loose = {}) {
  const chip = document.createElement('button');
  const pop = document.createElement('div');
  document.body.append(chip, pop);
  const card = mountAgentCard(createRoot, chip, pop, { target: initial, on, hide: vi.fn() });
  return { chip, pop, card };
}

const mounted: Array<{ dispose: () => void }> = [];
function mount(initial = target(), on: Loose = {}) {
  const view = mountCard(initial, on);
  mounted.push(view.card);
  return view;
}

afterEach(() => {
  while (mounted.length) mounted.pop()!.dispose();
  cleanup();
  document.body.replaceChildren();
});

test('automatic selection makes the four selection rows read-only and manual values return when switched off', () => {
  const draft = document.createElement('textarea');
  draft.value = 'keep this draft';
  document.body.append(draft);
  let current = target();
  let cardApi: ReturnType<typeof mountAgentCard>;
  const on = {
    autoPick: vi.fn((value: boolean) => {
      current = { ...current, autoPick: value ? { on: true } : null };
      cardApi.paint(current);
    }),
    mode: vi.fn(),
  };
  const { chip, pop, card } = mount(current, on);
  cardApi = card;
  expect(pop.querySelector<HTMLElement>('[data-key="nav:model"]')?.tagName).toBe('BUTTON');
  expect(pop.textContent).toContain('Sonnet 5');
  expect(chip.textContent).toContain('Sonnet 5 · medium');
  expect(chip.textContent).not.toContain('· ·');

  fireEvent.click(document.querySelector('[role="switch"]')!);
  expect(on.autoPick).toHaveBeenCalledWith(true);
  for (const key of ['nav:agent', 'nav:model']) {
    const row = pop.querySelector<HTMLElement>(`[data-key="${key}"]`)!;
    expect(row.tagName).toBe('DIV');
    expect(row.getAttribute('aria-disabled')).toBe('true');
  }
  expect(pop.querySelector<HTMLElement>('[data-key="nav:effort"]')?.textContent).toContain('自動で選択');
  expect(pop.querySelector<HTMLElement>('[data-key="nav:mode"]')?.tagName).toBe('BUTTON');
  expect(draft.value).toBe('keep this draft');

  fireEvent.click(document.querySelector('[role="switch"]')!);
  expect(on.autoPick).toHaveBeenLastCalledWith(false);
  expect(pop.querySelector<HTMLElement>('[data-key="nav:model"]')?.tagName).toBe('BUTTON');
  expect(pop.textContent).toContain('Sonnet 5');
  expect(draft.value).toBe('keep this draft');
});

test('all five approval modes offered by the backend can be chosen', () => {
  const chosen: string[] = [];
  let current = target();
  let cardApi: ReturnType<typeof mountAgentCard>;
  const { pop, card } = mount(current, { autoPick: vi.fn(), mode: vi.fn((id: string) => {
    chosen.push(id); current = { ...current, mode: id }; cardApi.paint(current);
  }) });
  cardApi = card;
  for (const id of Object.keys(modes)) {
    fireEvent.click(pop.querySelector<HTMLElement>('[data-key="nav:mode"]')!);
    const rows = [...pop.querySelectorAll<HTMLElement>('[data-key^="mode:"]')];
    expect(rows).toHaveLength(5);
    fireEvent.click(rows.find(row => row.dataset.key === `mode:${id}`)!);
  }
  expect(chosen).toEqual(Object.keys(modes));
});

test('a stopped cloud shows how to start it instead of the loading marks, and the normal rows return once it is ready', () => {
  const stopped = { backend: '', backends: [], models: {}, efforts: {}, modes: {}, backendSwitchable: false,
    destination: { backendLabel: (id: string) => id }, cloudStopped: true, startCloud: vi.fn() };
  const { chip, pop, card } = mount(stopped, {});
  expect(chip.textContent).toContain('クラウド停止');
  expect(chip.textContent).not.toContain('◇');
  expect(chip.textContent).not.toContain('…');
  expect(chip.querySelector('.row-be')).toBeNull();
  expect(pop.textContent).toContain('送ると起動します');
  expect(pop.textContent).not.toContain('読み込んでいます');
  expect(pop.querySelector('.rm-skel')).toBeNull();
  expect(pop.querySelector('[data-key="nav:model"]')).toBeNull();
  expect(stopped.startCloud).not.toHaveBeenCalled();
  expect(pop.querySelector('[data-key="start-cloud"]')).not.toBeNull();
  card.paint({ ...target(), startCloud: stopped.startCloud });
  expect(chip.textContent).toContain('Sonnet 5');
  expect(pop.querySelector('[data-key="nav:model"]')).not.toBeNull();
  expect(pop.querySelector('[data-key="start-cloud"]')?.textContent).toContain('起動する');
  expect(stopped.startCloud).not.toHaveBeenCalled();
  fireEvent.click(pop.querySelector('[data-key="start-cloud"]')!);
  expect(stopped.startCloud).toHaveBeenCalledTimes(1);

  card.paint(target());
  expect(chip.textContent).toContain('Sonnet 5');
  expect(chip.textContent).not.toContain('クラウド停止');
  expect(pop.textContent).not.toContain('送ると起動します');
  expect(pop.querySelector('[data-key="start-cloud"]')).toBeNull();
  expect(pop.querySelector('[data-key="nav:model"]')).not.toBeNull();
});

test('bot and delegated composers do not show the automatic-selection switch', () => {
  const { pop } = mount(target({ destination: { bot: { name: 'Bot', avatar: 'B' }, backendLabel: () => 'Claude' } }), {});
  expect(pop.querySelector('[role="switch"]')).toBeNull();
  expect(pop.querySelector('[data-key="auto-pick"]')).toBeNull();
});

test('the card can be mounted before the composer has any values and shows them after the first paint', () => {
  const { chip, pop, card } = mount({}, {});
  expect(pop.querySelector('[role="switch"]')).toBeNull();
  card.paint(target());
  expect(chip.textContent).toContain('Sonnet 5');
  expect(pop.querySelector('[data-key="nav:model"]')).not.toBeNull();
});

test('uninstalled or unusable agents cannot be picked and show their status and action', () => {
  const onBackend = vi.fn();
  const onInstall = vi.fn();
  const openUsage = vi.fn();
  const hide = vi.fn();
  const chip = document.createElement('button');
  const pop = document.createElement('div');
  document.body.append(chip, pop);
  const initial = target({
    backends: [
      { id: 'claude', label: 'Claude Code' },
      { id: 'codex', label: 'Codex' },
      { id: 'antigravity', label: 'Antigravity' },
    ],
    agentView: (id: string) => {
      if (id === 'claude') return { usable: true };
      if (id === 'codex') return {
        usable: false,
        status: '未インストール',
        state: { kind: 'out', text: '未インストール', wait: false },
        op: { label: 'インストール', className: 'btn btn-quiet', act: 'install', run: onInstall },
        terms: false,
      };
      return {
        usable: false,
        status: 'ログインを待っています',
        state: { kind: 'wait', text: 'ログインを待っています', wait: true },
        op: null,
        terms: false,
      };
    },
    destination: { backendLabel: (id: string) => id, openUsage },
  });
  const card = mountAgentCard(createRoot, chip, pop, { target: initial, on: { backend: onBackend }, hide });
  mounted.push(card);

  fireEvent.click(pop.querySelector<HTMLElement>('[data-key="nav:agent"]')!);
  const claudeRow = pop.querySelector<HTMLElement>('[data-key="backend:claude"]')!;
  const codexRow = pop.querySelector<HTMLElement>('[data-key="backend:codex"]')!;
  const agyRow = pop.querySelector<HTMLElement>('[data-key="backend:antigravity"]')!;

  expect(claudeRow.tagName).toBe('BUTTON');
  expect(claudeRow.getAttribute('aria-disabled')).toBeNull();
  expect(codexRow.tagName).toBe('DIV');
  expect(codexRow.classList.contains('agent-off')).toBe(true);
  expect(codexRow.getAttribute('aria-disabled')).toBe('true');
  expect(codexRow.getAttribute('aria-selected')).toBe('false');
  expect(codexRow.textContent).toContain('未インストール');
  expect(agyRow.classList.contains('agent-off')).toBe(true);
  expect(agyRow.querySelector('.run')).not.toBeNull();

  // 使えない行をクリックしても backend は切り替わらない
  fireEvent.click(codexRow);
  fireEvent.click(codexRow.querySelector('.val')!);
  expect(onBackend).not.toHaveBeenCalled();

  // 行の操作ボタン（インストール）は押せる
  fireEvent.click(codexRow.querySelector<HTMLElement>('[data-act="install"]')!);
  expect(onInstall).toHaveBeenCalledOnce();
  expect(onBackend).not.toHaveBeenCalled();

  // 一覧の下の操作の行（使用量）が出る
  const usageLink = pop.querySelector<HTMLElement>('[data-key="agent:usage"]')!;
  expect(usageLink.textContent).toContain('使用量');
  fireEvent.click(usageLink);
  expect(hide).toHaveBeenCalledWith(false);
  expect(openUsage).toHaveBeenCalledOnce();
});

test('agentHint makes the agent row openable and runs its cloud action', () => {
  const run = vi.fn();
  const hide = vi.fn();
  const chip = document.createElement('button');
  const pop = document.createElement('div');
  document.body.append(chip, pop);
  const card = mountAgentCard(createRoot, chip, pop, {
    target: target({
      backendSwitchable: false,
      agentHint: { id: 'pleiad-agent', label: 'Pleiad Agent', status: 'クラウドで使えます', action: { label: 'クラウドで開く', run } },
    }),
    on: {},
    hide,
  });
  mounted.push(card);
  expect(pop.querySelector<HTMLElement>('[data-key="nav:agent"]')?.tagName).toBe('BUTTON');
  fireEvent.click(pop.querySelector<HTMLElement>('[data-key="nav:agent"]')!);
  const hintRow = pop.querySelector<HTMLElement>('[data-key="backend:pleiad-agent"]')!;
  expect(hintRow.classList.contains('agent-off')).toBe(true);
  expect(hintRow.textContent).toContain('クラウドで使えます');
  fireEvent.click(pop.querySelector<HTMLElement>('[data-key="agent:hint"]')!);
  expect(hide).toHaveBeenCalledWith(false);
  expect(run).toHaveBeenCalledOnce();
});

test('an outdated CLI adds one row after the model list, which search does not hide', () => {
  const open = vi.fn();
  const { pop, card } = mount(target({ cliUpdate: { host: '', open } }));
  card.render();
  fireEvent.click(pop.querySelector('[data-key="nav:model"]')!);
  const row = () => pop.querySelector('[data-key="cli-update"]') as HTMLElement;
  expect(row().querySelector('.nm')?.textContent).toBe('Claude の更新があります');
  expect(row().querySelector('.nt')?.textContent).toBe('更新すると、最新のモデルが選べます');
  expect(row().closest('[role="listbox"]')).toBeNull();
  fireEvent.input(pop.querySelector('[data-key="model-q"]')!, { target: { value: 'no such model' } });
  expect(pop.querySelector('[data-key="model:opus"]')).toBeNull();
  expect(row()).toBeTruthy();
  fireEvent.click(row());
  expect(open).toHaveBeenCalledOnce();
});

test('the outdated CLI row names the connected PC, cannot be pressed for a conversation on another host, and is absent when current', () => {
  const { pop, card } = mount(target({ cliUpdate: { host: 'Study PC', open: vi.fn() } }));
  card.render();
  fireEvent.click(pop.querySelector('[data-key="nav:model"]')!);
  expect(pop.querySelector('[data-key="cli-update"] .nt')?.textContent).toBe('Study PC で更新すると、最新のモデルが選べます');
  card.paint(target({ cliUpdate: { host: 'Study PC', open: null } }));
  card.render();
  expect(pop.querySelector('[data-key="cli-update"]')).toBeNull();
  expect(pop.textContent).toContain('Study PC の Pleiad で Claude を更新すると、最新のモデルが選べます。');
  card.paint(target({ cliUpdate: null }));
  card.render();
  expect(pop.textContent).not.toContain('最新のモデル');
});
