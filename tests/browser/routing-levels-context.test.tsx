// @vitest-environment jsdom
// 候補の選択パネルのコンテキスト（自動圧縮の線。web/ui/channels/RoutingLevels.tsx・main の #703 を React の画面へ移した分）。
//   - 委譲の候補: コンテキストの行と「コンテキストは自動で決める」の行が出る。選んでいなければ自動に ✓。棒を動かすと contexts の差分が保存される
//   - bot の候補: コンテキストの行は出るが「自動」の行は出ない（既定は 200k の点に戻すだけ）
//   - 線を受け取れないエージェント: 選べない行（○○ が自動で管理）にして、棒は出さない
//   - 保存済みの線は、候補のモデルを替えても付いていく
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { RoutingLevels } from '../../web/ui/channels/RoutingLevels';
import { t as tr } from '../../web/i18n.mjs';

vi.mock('../../web/i18n.mjs', async importOriginal => {
  const actual = await importOriginal<typeof import('../../web/i18n.mjs')>();
  const { default: dictionary } = await import('../../web/locales/ja/ui.json');
  const t = (key: string, values: Record<string, string | number> = {}) => {
    const text = key.split('.').reduce<any>((node, part) => node?.[part], dictionary);
    return typeof text === 'string' ? text.replace(/\{\{(\w+)\}\}/g, (_, name) => String(values[name] ?? '')) : key;
  };
  return { ...actual, t };
});

afterEach(cleanup);
if (!(globalThis as { CSS?: { escape?: unknown } }).CSS?.escape) {
  (globalThis as unknown as { CSS: { escape: (s: string) => string } }).CSS = { escape: (s: string) => s.replace(/[^\w-]/g, c => `\\${c}`) };
}

const defaults = {
  enabled: true, judge: 'x', avoidPercent: 80, paceLimit: 1.2,
  levels: [{ id: 't1', name: '' }], kinds: [{ id: 'trivial', name: '', desc: '' }],
  table: { trivial: ['t1', 't1', 't1'] }, tiers: { t1: [] as string[] }, efforts: {}, contexts: {},
};
const catalogs: Record<string, Record<string, { label: string; contextTokens?: number }>> = {
  claude: { sonnet: { label: 'Sonnet', contextTokens: 1_000_000 }, opus: { label: 'Opus', contextTokens: 200_000 } },
  managed: { m: { label: 'M' } },
};
const agents: Record<string, { id: string; capabilities: { autoCompactWindow: boolean } }> = {
  claude: { id: 'claude', capabilities: { autoCompactWindow: true } },
  managed: { id: 'managed', capabilities: { autoCompactWindow: false } },
};

function mount({ candidates, contexts = {}, allowDefault = false }: { candidates: string[]; contexts?: Record<string, Record<string, number>>; allowDefault?: boolean }) {
  const saves: Record<string, any>[] = [];
  const data = {
    settings: { ...structuredClone(defaults), tiers: { t1: candidates }, contexts },
    defaults, candidates: candidates.map(c => ({ candidate: c, backend: c.split(':')[0], model: c.split(':')[1], usable: true, effort: { levels: [], fixed: null } })),
    accounts: {}, endpoints: {}, conversationEfforts: {}, warnings: [], usageRead: true,
  };
  const view = render(<RoutingLevels
    data={data} save={patch => { saves.push(patch); }} showMenu={() => {}} allowDefault={allowDefault}
    labelOf={id => id} modelName={(b, m) => catalogs[b]?.[m]?.label ?? m}
    modelsOf={async b => structuredClone(catalogs[b] ?? {})}
    agents={() => Object.keys(agents)} agentOf={id => agents[id] ?? null}
    reloadAgents={async () => {}} loadEfforts={async () => ({})} />);
  const picker = () => document.body.querySelector<HTMLElement>('.rt-picker');
  const item = (key: string) => picker()?.querySelector<HTMLElement>(`[data-key="${key}"]`) ?? null;
  return {
    saves, view, picker, item,
    async open() {
      const chip = view.container.querySelector('.rt-picker-chip') as HTMLElement;
      fireEvent.click(chip);
      await waitFor(() => expect(picker()).not.toBeNull());
      for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
    },
  };
}

test('(premise) the context wording exists in the dictionary', () => {
  for (const key of ['composer.context.label', 'composer.context.autoRow', 'composer.context.managed']) expect(tr(key)).not.toBe(key);
});

test('a delegation candidate shows the context row and the automatic row, and moving the bar saves a contexts patch', async () => {
  const h = mount({ candidates: ['claude:sonnet'] });
  await h.open();
  expect(h.item('context')).not.toBeNull();
  const auto = h.item('context:auto')!;
  expect(auto.textContent).toContain(tr('composer.context.autoRow'));
  expect(auto.getAttribute('aria-selected')).toBe('true');
  fireEvent.keyDown(h.item('context')!, { key: 'ArrowRight' });
  await waitFor(() => expect(h.saves.length).toBe(1));
  const value = h.saves[0].contexts?.t1?.['claude:sonnet'];
  expect(Number.isInteger(value) && value > 0).toBe(true);
});

test('a delegation candidate with a chosen line leaves the automatic row unselected, and the automatic row clears the line', async () => {
  const h = mount({ candidates: ['claude:sonnet'], contexts: { t1: { 'claude:sonnet': 150_000 } } });
  await h.open();
  expect(h.item('context:auto')!.getAttribute('aria-selected')).toBe('false');
  fireEvent.click(h.item('context:auto')!);
  await waitFor(() => expect(h.saves.length).toBe(1));
  expect(h.saves[0].contexts).toBeNull(); // 既定（線なし）との差が無い = 既定に戻す
});

test('a bot candidate shows the context row but no automatic row', async () => {
  const h = mount({ candidates: ['claude:sonnet'], allowDefault: true });
  await h.open();
  expect(h.item('context')).not.toBeNull();
  expect(h.item('context:auto')).toBeNull();
});

test('an agent that cannot take a line shows an unselectable row saying who manages it, with no bar', async () => {
  const h = mount({ candidates: ['managed:m'] });
  await h.open();
  const row = h.picker()!.querySelector('[data-key="nav:context"]')!;
  expect(row.getAttribute('aria-disabled')).toBe('true');
  expect(row.textContent).toContain(tr('composer.context.managed', { agent: 'managed' }));
  expect(h.item('context')).toBeNull();
  expect(h.item('context:auto')).toBeNull();
});
