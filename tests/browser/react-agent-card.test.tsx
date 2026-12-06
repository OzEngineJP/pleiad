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
