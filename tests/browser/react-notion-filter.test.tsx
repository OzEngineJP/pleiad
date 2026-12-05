// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { NotionFilter, type NotionFilterCondition, type NotionFilterKind } from '../../web/ui/patterns/NotionFilter';

vi.mock('../../web/i18n.mjs', () => ({
  t: (key: string, values: Record<string, string | number> = {}) => ({
    'pattern.filter.triggerAria': '絞り込み',
    'pattern.filter.add': 'フィルター',
    'pattern.filter.addAria': 'フィルターを追加',
    'pattern.filter.search': '絞り込む',
    'pattern.filter.searchAria': 'フィルターの種類を絞り込む',
    'pattern.filter.searchValuesAria': '{{kind}} の値を絞り込む',
    'pattern.filter.kindsAria': 'フィルターの種類',
    'pattern.filter.valuesAria': '{{kind}} の値',
    'pattern.filter.noMatches': '一致する候補がありません',
    'pattern.filter.deleteAria': '{{kind}} のフィルターを削除',
    'pattern.filter.chipAria': '{{kind}} のフィルター',
    'pattern.filter.chipWithValueAria': '{{kind}} のフィルター: {{value}}',
  }[key]?.replace(/\{\{(\w+)\}\}/g, (_, name) => String(values[name] ?? '')) ?? key),
}));

afterEach(cleanup);

const folders = ['web', 'api', 'docs', 'mobile', 'infra', 'design-system', 'scripts', 'notes', 'dotfiles', 'blog', 'sandbox', 'data-pipeline']
  .map((name, index) => ({ value: name, label: name, hint: String(24 - index) }));

const kinds: NotionFilterKind[] = [
  {
    id: 'host', label: 'ホスト', multi: true, selectAllLabel: 'すべてのホスト', options: [
      { value: 'local', label: 'この PC', hint: '8' },
      { value: 'mac', label: 'MacBook', hint: '5' },
      { value: 'cloud', label: 'クラウド', hint: '2' },
    ],
  },
  {
    id: 'agent', label: 'エージェント', multi: true, options: [
      { value: 'fake', label: 'Fake (test)', hint: '9' },
      { value: 'claude', label: 'Claude', hint: '4' },
    ],
  },
  { id: 'folder', label: 'フォルダー', options: folders },
  {
    id: 'status', label: '状態', options: [
      { value: 'running', label: '進行中' },
      { value: 'waiting', label: '待ち' },
    ],
  },
  {
    id: 'speaker', label: '発言者', requiresQuery: true, options: [
      { value: 'user', label: '自分' },
      { value: 'assistant', label: 'AI' },
    ],
  },
];

function filter(extra = {}) {
  return <NotionFilter kinds={kinds} {...extra} />;
}

function openKinds() {
  const trigger = screen.getByRole('button', { name: '絞り込み' });
  fireEvent.click(trigger);
  return trigger;
}

test('漏斗から種類の一覧が開き、検索欄に焦点が移り、検索語が要る種類は語が無い間は出ない', () => {
  const { rerender } = render(filter());
  const trigger = openKinds();
  expect(trigger.getAttribute('aria-expanded')).toBe('true');
  const dialog = screen.getByRole('dialog', { name: '絞り込み' });
  expect(document.activeElement).toBe(within(dialog).getByRole('textbox', { name: 'フィルターの種類を絞り込む' }));
  expect(within(dialog).getByRole('option', { name: /ホスト/ })).toBeTruthy();
  expect(within(dialog).queryByRole('option', { name: /発言者/ })).toBeNull();

  rerender(filter({ query: 'エラー' }));
  expect(within(dialog).getByRole('option', { name: /発言者/ })).toBeTruthy();
});

test('種類を選ぶと値の一覧に替わり、複数選択がチップに出て全選択は部分選択を示す', () => {
  render(filter());
  openKinds();
  fireEvent.click(screen.getByRole('option', { name: /ホスト/ }));
  const dialog = screen.getByRole('dialog', { name: 'ホスト' });
  expect(screen.getByRole('button', { name: 'ホスト のフィルター' })).toBeTruthy();
  expect(within(dialog).queryByRole('textbox')).toBeNull();

  fireEvent.click(within(dialog).getByRole('checkbox', { name: 'この PC' }));
  expect(screen.getByRole('button', { name: 'ホスト のフィルター: この PC' })).toBeTruthy();
  const all = within(dialog).getByRole('checkbox', { name: 'すべてのホスト' }) as HTMLInputElement;
  expect(all.checked).toBe(false);
  expect(all.indeterminate).toBe(true);

  fireEvent.click(within(dialog).getByRole('checkbox', { name: 'MacBook' }));
  expect(screen.getByRole('button', { name: 'ホスト のフィルター: この PC・MacBook' })).toBeTruthy();
  fireEvent.click(all);
  expect(screen.getByRole('button', { name: 'ホスト のフィルター: この PC・MacBook・クラウド' })).toBeTruthy();
});

test('単一選択の種類は選ぶと閉じ、チップへ焦点が戻る', () => {
  render(filter());
  openKinds();
  fireEvent.click(screen.getByRole('option', { name: /状態/ }));
  fireEvent.click(screen.getByRole('option', { name: '進行中' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  const chip = screen.getByRole('button', { name: '状態 のフィルター: 進行中' });
  expect(document.activeElement).toBe(chip);
});

test('候補の多い単一選択は値を絞り込み、検索欄の Enter で先頭を選ぶ', () => {
  render(filter());
  openKinds();
  fireEvent.click(screen.getByRole('option', { name: /フォルダー/ }));
  const dialog = screen.getByRole('dialog', { name: 'フォルダー' });
  const search = within(dialog).getByRole('textbox', { name: 'フォルダー の値を絞り込む' });
  expect(document.activeElement).toBe(search);
  fireEvent.change(search, { target: { value: 'pipe' } });
  expect(within(dialog).queryByRole('option', { name: /web/ })).toBeNull();
  fireEvent.keyDown(search, { key: 'Enter' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByRole('button', { name: 'フォルダー のフィルター: data-pipeline' })).toBeTruthy();
});

test('Esc で閉じて開いたボタンへ焦点が戻り、外側のクリックでも閉じる', () => {
  render(filter());
  const trigger = openKinds();
  const search = screen.getByRole('textbox', { name: 'フィルターの種類を絞り込む' });
  fireEvent.keyDown(search, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(trigger);

  fireEvent.click(trigger);
  expect(screen.getByRole('dialog')).toBeTruthy();
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('上下・Home・End が検索欄と候補の間を巡回し、Space と Enter で候補を切り替える', () => {
  render(filter());
  openKinds();
  const search = screen.getByRole('textbox', { name: 'フィルターの種類を絞り込む' });
  fireEvent.keyDown(search, { key: 'ArrowDown' });
  expect(document.activeElement).toBe(screen.getByRole('option', { name: /ホスト/ }));
  fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'End' });
  expect(document.activeElement).toBe(screen.getByRole('option', { name: /状態/ }));
  fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'ArrowDown' });
  expect(document.activeElement).toBe(search);

  fireEvent.click(screen.getByRole('option', { name: /ホスト/ }));
  const first = screen.getByRole('checkbox', { name: 'すべてのホスト' });
  fireEvent.keyDown(first, { key: 'ArrowDown' });
  expect(document.activeElement).toBe(screen.getByRole('checkbox', { name: 'この PC' }));
  fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Enter' });
  expect((screen.getByRole('checkbox', { name: 'この PC' }) as HTMLInputElement).checked).toBe(true);
});

test('開いているチップを押し直すと閉じ、別のチップではその値の一覧へ切り替わる', () => {
  render(filter({
    defaultValue: [
      { kind: 'host', values: ['local'] },
      { kind: 'status', values: ['running'] },
    ],
  }));
  const hostChip = screen.getByRole('button', { name: 'ホスト のフィルター: この PC' });
  fireEvent.click(hostChip);
  expect(screen.getByRole('dialog', { name: 'ホスト' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '状態 のフィルター: 進行中' }));
  expect(screen.getByRole('dialog', { name: '状態' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '状態 のフィルター: 進行中' }));
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('値を全部外すとチップは消え、開いている間だけ空のチップが残る', () => {
  render(filter({ defaultValue: [{ kind: 'host', values: ['local'] }] }));
  fireEvent.click(screen.getByRole('button', { name: 'ホスト のフィルター: この PC' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'この PC' }));
  expect(screen.getByRole('button', { name: 'ホスト のフィルター' })).toBeTruthy();
  fireEvent.keyDown(screen.getByRole('checkbox', { name: 'この PC' }), { key: 'Escape' });
  expect(screen.queryByRole('button', { name: /ホスト のフィルター/ })).toBeNull();
});

test('ごみ箱はその条件だけを消し、チップに × を付けず「閉じる」「キャンセル」の文字ボタンも出さない', () => {
  render(filter({
    defaultValue: [
      { kind: 'host', values: ['local'] },
      { kind: 'status', values: ['running'] },
    ],
  }));
  fireEvent.click(screen.getByRole('button', { name: 'ホスト のフィルター: この PC' }));
  const dialog = screen.getByRole('dialog', { name: 'ホスト' });
  expect(within(dialog).queryByRole('button', { name: '閉じる' })).toBeNull();
  expect(within(dialog).queryByRole('button', { name: 'キャンセル' })).toBeNull();
  fireEvent.click(within(dialog).getByRole('button', { name: 'ホスト のフィルターを削除' }));
  expect(screen.queryByRole('button', { name: /ホスト のフィルター/ })).toBeNull();
  expect(screen.getByRole('button', { name: '状態 のフィルター: 進行中' })).toBeTruthy();
  for (const button of screen.getAllByRole('button')) expect(button.textContent).not.toContain('×');
});

test('制御モードでは確定した条件だけが onChange に出て、ワークスペース切り替え後の空の値でチップが消える', () => {
  const onChange = vi.fn();
  const value: NotionFilterCondition[] = [{ kind: 'host', values: ['local'] }];
  const { rerender } = render(<NotionFilter kinds={kinds} value={value} onChange={onChange} />);
  fireEvent.click(screen.getByRole('button', { name: 'ホスト のフィルター: この PC' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'MacBook' }));
  expect(onChange).toHaveBeenLastCalledWith([{ kind: 'host', values: ['local', 'mac'] }]);
  for (const conditions of onChange.mock.calls.map(call => call[0]) as NotionFilterCondition[][]) {
    expect(conditions.every(condition => condition.values.length > 0)).toBe(true);
  }

  rerender(<NotionFilter kinds={kinds} value={[]} onChange={onChange} />);
  expect(screen.queryByRole('button', { name: /ホスト のフィルター/ })).toBeNull();
});

test('検索語が消えると語が要る条件は外れ、以外の条件は残る', () => {
  const onChange = vi.fn();
  const value: NotionFilterCondition[] = [
    { kind: 'host', values: ['local'] },
    { kind: 'speaker', values: ['user'] },
  ];
  const { rerender } = render(<NotionFilter kinds={kinds} query="エラー" value={value} onChange={onChange} />);
  expect(screen.getByRole('button', { name: '発言者 のフィルター: 自分' })).toBeTruthy();
  rerender(<NotionFilter kinds={kinds} query="" value={value} onChange={onChange} />);
  expect(onChange).toHaveBeenCalledWith([{ kind: 'host', values: ['local'] }]);
});

test('「＋ フィルター」から種類を足せて、ARIA の開閉状態が追従する', () => {
  render(filter({ defaultValue: [{ kind: 'host', values: ['local'] }] }));
  const add = screen.getByRole('button', { name: 'フィルターを追加' });
  expect(add.textContent).toContain('フィルター');
  expect(add.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(add);
  expect(add.getAttribute('aria-expanded')).toBe('true');
  fireEvent.click(screen.getByRole('option', { name: /状態/ }));
  expect(screen.getByRole('dialog', { name: '状態' })).toBeTruthy();
  expect(screen.getByRole('button', { name: '状態 のフィルター' })).toBeTruthy();
});

test('単一選択の「すべて」の行は、種類が allLabel を持つときだけ出る', () => {
  const withAll = kinds.map(kind => kind.id === 'status' ? { ...kind, allLabel: 'すべての状態' } : kind);
  render(<NotionFilter kinds={kinds} />);
  openKinds();
  fireEvent.click(screen.getByRole('option', { name: /状態/ }));
  expect(within(screen.getByRole('dialog', { name: '状態' })).queryByRole('option', { name: 'すべての状態' })).toBeNull();
  expect(within(screen.getByRole('dialog', { name: '状態' })).queryByRole('option', { name: 'すべて' })).toBeNull();

  cleanup();
  render(<NotionFilter kinds={withAll} />);
  openKinds();
  fireEvent.click(screen.getByRole('option', { name: /状態/ }));
  expect(within(screen.getByRole('dialog', { name: '状態' })).getByRole('option', { name: 'すべての状態' })).toBeTruthy();
});
