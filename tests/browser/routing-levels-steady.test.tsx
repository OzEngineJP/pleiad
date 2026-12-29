// @vitest-environment jsdom
// 設定 › 委譲の候補の見せ方（web/ui/channels/RoutingLevels.tsx。待ちの文言を出さない）。
// 読み込み・インストール確認・アカウント確認の揺れで、候補が消えたり「使えない」と出たりしないこと。
//   - まだ読んでいない間（usageRead: false）: 候補の行は全部出し、使えない・アカウントなしの判定は出さず、文字なしの骨組みにする
//   - 読めたあと: 使えない候補は消さずに薄く（off）理由を添える
//   - 候補の選択パネル: 開くたびにエージェントの一覧を読み直す。読み直しで消えても、前に見たエージェントは選べない行として残す。
//     モデルの一覧の読み直しが失敗しても、取れていた一覧を残す。読み込み中に待ちの文言を出さない
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { RoutingLevels } from '../../web/ui/channels/RoutingLevels';
import { t as tr } from '../../web/i18n.mjs';

// jsdom では辞書（web/locales）を読めないので、日本語の辞書（ui）をそのまま引く（理由の文言が辞書にあるかで出し分ける箇所があるため）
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
// jsdom には CSS.escape が無い（実ブラウザーにはある）
if (!(globalThis as { CSS?: { escape?: unknown } }).CSS?.escape) {
  (globalThis as unknown as { CSS: { escape: (s: string) => string } }).CSS = { escape: (s: string) => s.replace(/[^\w-]/g, c => `\\${c}`) };
}

const FAR_FUTURE = '2099-01-01T00:00:00.000Z';
// 画面が描くのに要る分だけの設定（core の normalizeSettings は jsdom から読めないので、写しを置く）
const defaults = {
  enabled: true, judge: 'x', avoidPercent: 80, paceLimit: 1.2,
  levels: [{ id: 't1', name: '' }], kinds: [{ id: 'trivial', name: '', desc: '' }],
  table: { trivial: ['t1', 't1', 't1'] }, tiers: { t1: [] as string[] }, efforts: {},
};
const settings = { ...defaults, tiers: { t1: ['claude:sonnet', 'codex:gpt-6-sol', 'fake:a'] } };
const catalogs: Record<string, Record<string, { label: string }>> = {
  claude: { sonnet: { label: 'Sonnet' }, opus: { label: 'Opus' } },
  codex: { 'gpt-6-sol': { label: 'gpt-6-sol' } },
  fake: { a: { label: 'A' } },
};
const usable = (candidate: string) => ({ candidate, backend: candidate.split(':')[0], model: candidate.split(':')[1], usable: true, effort: { levels: [], fixed: null } });
const unusable = (candidate: string, extra: Record<string, unknown> = {}) => ({ ...usable(candidate), usable: false, reason: 'unavailable', ...extra });
const ALL = ['claude:sonnet', 'codex:gpt-6-sol', 'fake:a'].map(usable);

const waiting = () => [tr('composer.model.loading'), tr('routing.settings.loading'), tr('composer.effort.loading')];
const notInstalled = () => tr('routing.unavailable.not_installed');
const noAccount = () => tr('routing.unavailable.no_account');

/** 画面 1 つ分。エージェントの一覧・モデルの一覧の読み直しは、ここの状態で揺らせる */
function mount() {
  const state = {
    installed: ['claude', 'codex', 'fake'], listCalls: 0, failModels: false, emptyModels: false,
    reloadMode: 'ok' as 'ok' | 'throw' | 'empty' | 'none', modelsHold: null as Promise<void> | null,
    modelCalls: [] as { backend: string; account: string; options?: { refresh?: boolean } }[],
  };
  const dataOf = (patch: Record<string, unknown>, candidates: unknown[]) => ({
    settings: structuredClone(settings), defaults, candidates, accounts: {}, endpoints: {}, conversationEfforts: {}, warnings: [], ...patch,
  });
  const element = (data: ReturnType<typeof dataOf>, asleep = false) => <RoutingLevels
    data={data} asleep={asleep} stacked={asleep} save={() => {}} showMenu={() => {}}
    labelOf={id => ({ claude: 'Claude', codex: 'Codex' })[id] ?? id}
    modelName={(b, m) => catalogs[b]?.[m]?.label ?? m}
    modelsOf={async (b, account = '', options) => {
      state.modelCalls.push({ backend: b, account, options });
      if (state.modelsHold) await state.modelsHold;
      if (state.failModels) throw new Error('models unavailable');
      if (state.emptyModels) return {};
      return structuredClone(catalogs[b] ?? {});
    }}
    agents={() => state.installed}
    reloadAgents={async () => {
      state.listCalls++;
      if (state.reloadMode === 'throw') throw new Error('backends unavailable');
      if (state.reloadMode === 'empty') state.installed = [];
      return state.reloadMode === 'none' ? null : undefined;
    }}
    loadEfforts={async () => ({})} />;
  const view = render(element(dataOf({}, [])));
  const body = view.container;
  const api = {
    state, view,
    show: (patch: Record<string, unknown>, candidates: unknown[], asleep = false) => view.rerender(element(dataOf(patch, candidates), asleep)),
    rows: () => Array.from(body.querySelectorAll<HTMLElement>('.rt-cand-row')),
    usageOf: (row: Element) => row.querySelector('.rt-cand-usage') as HTMLElement,
    chipOf: (row: Element) => row.querySelector('.rt-picker-chip') as HTMLElement,
    picker: () => document.body.querySelector<HTMLElement>('.rt-picker'),
    item: (key: string) => api.picker()?.querySelector<HTMLButtonElement>(`[data-key="${key}"]`) ?? null,
    toggle: (chip: Element) => { fireEvent.click(chip); },
    /** 開いて、エージェントの一覧・モデルの一覧の読み直しが終わるまで待つ */
    async open(chip: Element) {
      const before = state.listCalls;
      api.toggle(chip);
      await waitFor(() => expect(state.listCalls).toBe(before + 1));
      await flush();
    },
  };
  return api;
}

async function flush() { for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); }); }

test('(premise) the waiting and reason wording exists in the dictionary, so the absence checks below mean something', () => {
  for (const text of [...waiting(), notInstalled(), noAccount()]) expect(text).not.toMatch(/^(composer|routing)\./);
});

test('before usage is read, every saved candidate keeps its row with a skeleton and no verdict or waiting text', () => {
  const h = mount();
  h.show({ usageRead: false }, []);
  expect(h.rows().map(row => row.dataset.candidate)).toEqual(['claude:sonnet', 'codex:gpt-6-sol', 'fake:a']);
  for (const row of h.rows()) {
    expect(row.classList.contains('off')).toBe(false);
    expect(row.querySelector('.rt-pending > .rm-skel')).not.toBeNull();
    expect(h.usageOf(row).textContent).toBe('');
  }
  const text = h.view.container.textContent ?? '';
  expect(text).not.toContain(notInstalled());
  expect(text).not.toContain(noAccount());
  for (const word of waiting()) expect(text).not.toContain(word);
  // 読み上げの名前は残す（画面には文字を出さない）
  expect(h.rows()[0].querySelector('.rm-skel')!.getAttribute('aria-label')).toBe(tr('routing.settings.loading'));
});

test('while the host is stopped, unread candidates show their connection without a skeleton', () => {
  const h = mount();
  h.show({ usageRead: false }, [], true);
  expect(h.rows()).toHaveLength(3);
  expect(h.view.container.querySelector('.rm-skel')).toBeNull();
  for (const row of h.rows()) expect(h.usageOf(row).textContent).not.toBe('');
});

test('with automatic selection off, rows are not skeletons even when usage is unread', () => {
  const h = mount();
  h.show({ usageRead: false, settings: { ...settings, enabled: false } }, []);
  expect(h.rows()).toHaveLength(3);
  expect(h.view.container.querySelector('.rt-cand-usage .rm-skel')).toBeNull();
});

test('after reading, unusable candidates keep their row, fade with a mark, and state the reason', () => {
  const h = mount();
  h.show({ usageRead: true }, [usable('claude:sonnet'), unusable('codex:gpt-6-sol', { detail: 'not_installed' }), unusable('fake:a', { detail: 'no_account' })]);
  expect(h.rows()).toHaveLength(3);
  const [fine, missing, account] = h.rows();
  expect(fine.classList.contains('off')).toBe(false);
  expect(fine.querySelector('.rt-off')).toBeNull();
  expect(missing.classList.contains('off')).toBe(true);
  expect(missing.querySelector('.rt-off svg.rt-off-ic')).not.toBeNull();
  expect(h.usageOf(missing).textContent).toContain(notInstalled());
  expect(account.classList.contains('off')).toBe(true);
  expect(h.usageOf(account).textContent).toContain(noAccount());
  expect(h.view.container.querySelector('.rm-skel')).toBeNull();
});

test('a candidate held by a limit is kept and faded too', () => {
  const h = mount();
  h.show({ usageRead: true }, [{ ...usable('claude:sonnet'), usable: false, reason: 'quota_high', until: FAR_FUTURE }, usable('codex:gpt-6-sol'), usable('fake:a')]);
  expect(h.rows()).toHaveLength(3);
  expect(h.rows()[0].classList.contains('off')).toBe(true);
  expect(h.rows()[0].querySelector('.rt-off')).not.toBeNull();
});


test('reopening the picker asks for fresh models', async () => {
  const h = mount();
  h.show({ usageRead: true }, ALL);
  const chip = h.chipOf(h.rows()[1]);
  await h.open(chip);
  h.toggle(chip);
  const firstReads = h.state.modelCalls.length;
  await h.open(chip);
  expect(h.state.modelCalls.length).toBeGreaterThan(firstReads);
  expect(h.state.modelCalls.slice(firstReads).every(call => call.options?.refresh === true)).toBe(true);
});

test('each open of the picker re-reads the agent list once and shows no waiting text', async () => {
  const h = mount();
  h.show({ usageRead: true }, ALL);
  const chip = h.chipOf(h.rows()[1]);
  h.toggle(chip);
  for (const word of waiting()) expect(h.picker()!.textContent).not.toContain(word);
  await waitFor(() => expect(h.state.listCalls).toBe(1));
  await flush();
  fireEvent.click(h.item('nav:agent')!);
  for (const id of ['claude', 'codex', 'fake']) expect(h.item(`backend:${id}`)).not.toBeNull();
  h.toggle(chip);
  await h.open(chip);
  expect(h.state.listCalls).toBe(2);
});

test('an agent that vanishes from the list stays as a disabled row with the reason', async () => {
  const h = mount();
  h.show({ usageRead: true }, ALL);
  await h.open(h.chipOf(h.rows()[1]));
  h.toggle(h.chipOf(h.rows()[1]));
  // codex が一覧から消えた（定期の確認の揺れ）。codex を選んでいない行（fake）から開く
  h.state.installed = ['claude', 'fake'];
  const other = h.chipOf(h.rows()[2]);
  await h.open(other);
  fireEvent.click(h.item('nav:agent')!);
  const codex = h.item('backend:codex');
  expect(codex).not.toBeNull();
  expect(codex!.disabled).toBe(true);
  expect(codex!.textContent).toContain(notInstalled());
  expect(h.item('backend:claude')!.disabled).toBe(false);
});

test.each(['throw', 'empty', 'none'] as const)('when re-reading the agent list ends as "%s", the picker opens and no agent disappears', async mode => {
  const h = mount();
  h.show({ usageRead: true }, ALL);
  const chip = h.chipOf(h.rows()[1]);
  await h.open(chip);
  h.toggle(chip);
  h.state.reloadMode = mode;
  h.state.installed = ['claude', 'codex', 'fake'];
  await h.open(chip);
  fireEvent.click(h.item('nav:agent')!);
  expect(h.picker()).not.toBeNull();
  for (const id of ['claude', 'codex', 'fake']) expect(h.item(`backend:${id}`)).not.toBeNull();
});

test('a failed re-read of the model list keeps the models already read', async () => {
  const h = mount();
  h.show({ usageRead: true }, ALL);
  const chip = h.chipOf(h.rows()[1]);
  await h.open(chip);
  fireEvent.click(h.item('nav:model')!);
  expect(h.item('model:gpt-6-sol')).not.toBeNull();
  h.toggle(chip);
  h.state.failModels = true;
  await h.open(chip);
  fireEvent.click(h.item('nav:model')!);
  expect(h.item('model:gpt-6-sol')).not.toBeNull();
});

test('an empty re-read of the model list keeps the models already read', async () => {
  const h = mount();
  h.show({ usageRead: true }, ALL);
  const chip = h.chipOf(h.rows()[1]);
  await h.open(chip);
  fireEvent.click(h.item('nav:model')!);
  expect(h.item('model:gpt-6-sol')).not.toBeNull();
  h.toggle(chip);
  h.state.emptyModels = true;
  await h.open(chip);
  fireEvent.click(h.item('nav:model')!);
  expect(h.item('model:gpt-6-sol')).not.toBeNull();
});

test('the first open shows a skeleton instead of text while models load, then the models become selectable', async () => {
  const h = mount();
  h.show({ usageRead: true }, ALL);
  let release = () => {};
  h.state.modelsHold = new Promise<void>(resolve => { release = resolve; });
  const chip = h.chipOf(h.rows()[1]);
  h.toggle(chip);
  await waitFor(() => expect(h.state.listCalls).toBe(1));
  await flush();
  expect(h.picker()!.querySelector('.rm-skel')).not.toBeNull();
  for (const word of waiting()) expect(h.picker()!.textContent).not.toContain(word);
  release();
  h.state.modelsHold = null;
  await waitFor(() => expect(h.picker()!.querySelector('.rm-skel')).toBeNull());
  fireEvent.click(h.item('nav:model')!);
  expect(h.picker()!.querySelector('.rm-skel')).toBeNull();
  expect(h.item('model:gpt-6-sol')).not.toBeNull();
});

test('while models load, the model list view is a skeleton and nothing in it can be chosen', async () => {
  const h = mount();
  h.show({ usageRead: true }, ALL);
  h.state.modelsHold = new Promise<void>(() => {});
  h.toggle(h.chipOf(h.rows()[1]));
  await waitFor(() => expect(h.state.listCalls).toBe(1));
  await flush();
  fireEvent.click(h.item('nav:model')!);
  expect(h.picker()!.querySelector('.cskel .cskel-row')).not.toBeNull();
  expect(h.picker()!.querySelector('[data-key^="model:"]')).toBeNull();
  for (const word of waiting()) expect(h.picker()!.textContent).not.toContain(word);
});
