// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { _resetLockTipForTest } from '../../web/lock-tip.mjs';
import { HostPickerList } from '../../web/ui/patterns/HostPickerList';

vi.mock('../../web/i18n.mjs', () => ({
  t: (key: string, values: Record<string, string | number> = {}) => ({
    'pattern.hostPicker.host': 'ホスト',
    'pattern.hostPicker.noAccess': '利用権なし',
    'pattern.hostPicker.childCount': '子にも {{count}} 台',
    'pattern.hostPicker.childCount_other': '子にも {{count}} 台',
    'pattern.hostPicker.backToSummaryAria': 'ホストの一覧を閉じる',
    'pattern.hostPicker.groupLabel': 'ホストの一覧',
    'pattern.hostPicker.mainHeading': 'メインのホスト',
    'pattern.hostPicker.childHeading': '子にも許可',
    'pattern.hostPicker.selectMainAria': '{{name}} をメインのホストにする',
    'pattern.hostPicker.allowChildAria': '{{name}} を子にも許可',
    'pattern.hostPicker.allowChildDisabledAria': '{{name}} は子に使えません',
  }[key]?.replace(/\{\{(\w+)\}\}/g, (_, name) => String(values[name] ?? '')) ?? key),
}));

afterEach(() => {
  cleanup();
  _resetLockTipForTest();
  vi.useRealTimers();
});

const hosts = [
  { id: 'hostownzzzzzzzzzzzzl56od73', name: 'この PC', status: 'オンライン' },
  { id: 'mac', name: 'MacBook', status: 'オンライン' },
  { id: 'cloud', name: 'クラウドホスト', status: '停止中', available: false },
];

function picker(extra = {}) {
  return <HostPickerList hosts={hosts} mainHostId="hostownzzzzzzzzzzzzl56od73" childHostIds={['mac']} {...extra} />;
}

test('the closed row summarizes the main host and allowed children, then opens with focus', () => {
  render(picker());
  const summary = screen.getByRole('button', { name: /ホスト.*この PC.*子にも 1 台/ });
  expect(summary.getAttribute('aria-expanded')).toBe('false');
  summary.focus();
  fireEvent.click(summary);
  expect(screen.getByText('メインのホスト')).toBeTruthy();
  expect(screen.getByText('子にも許可')).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'ホストの一覧を閉じる' }));
});

test('changing the main host also removes it from the child allowance', () => {
  const onSelectMain = vi.fn();
  const onToggleChildHost = vi.fn();
  render(picker({ defaultOpen: true, onSelectMain, onToggleChildHost }));
  fireEvent.click(screen.getByRole('radio', { name: 'MacBook をメインのホストにする' }));
  expect(onSelectMain).toHaveBeenCalledWith('mac');
  expect(onToggleChildHost).toHaveBeenCalledWith('mac', false);
});

test('the child checkbox is a named common checkbox and unavailable hosts cannot become main', () => {
  const onToggleChildHost = vi.fn();
  render(picker({ defaultOpen: true, onToggleChildHost }));
  const checkbox = screen.getByRole('checkbox', { name: 'MacBook を子にも許可' });
  expect((checkbox as HTMLInputElement).checked).toBe(true);
  fireEvent.click(checkbox);
  expect(onToggleChildHost).toHaveBeenCalledWith('mac', false);
  expect(screen.getByRole('radio', { name: 'クラウドホスト をメインのホストにする' })).toHaveProperty('disabled', true);
});

test('Escape closes the list and focus returns to the summary row', () => {
  render(picker());
  const summary = screen.getByRole('button', { name: /ホスト.*この PC/ });
  summary.focus();
  fireEvent.click(summary);
  const back = screen.getByRole('button', { name: 'ホストの一覧を閉じる' });
  expect(document.activeElement).toBe(back);
  fireEvent.keyDown(back, { key: 'Escape' });
  expect(screen.queryByRole('radio')).toBeNull();
  const restored = screen.getByRole('button', { name: /ホスト.*この PC/ });
  expect(restored.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(restored);
});

test('locked and permission states are exposed without a main radio when fixed', () => {
  render(picker({
    defaultOpen: true,
    mainLocked: true,
    hosts: [{ id: 'hostownzzzzzzzzzzzzl56od73', name: 'この PC', status: '利用権なし', permitted: false }],
    explanation: 'bot のメインはこの PC に固定されています',
  }));
  expect(screen.queryByRole('radio')).toBeNull();
  expect(screen.getByText('bot のメインはこの PC に固定されています')).toBeTruthy();
});

test('twelve hosts stay in one scrollable group with a child control for every non-main host', () => {
  const many = Array.from({ length: 12 }, (_, index) => ({ id: `h${index}`, name: `Host ${index + 1}`, status: 'オンライン' }));
  const { container } = render(<HostPickerList hosts={many} mainHostId="h0" childHostIds={[]} defaultOpen />);
  expect(screen.getAllByRole('radio')).toHaveLength(12);
  expect(screen.getAllByRole('checkbox')).toHaveLength(11);
  expect(container.querySelector('.host-picker-scroll')).not.toBeNull();
});

test('a disabled row with an owner name shows the reason after the name, with the tip', () => {
  render(picker({
    defaultOpen: true,
    hosts: [
      { id: 'cloud', name: '組織のクラウド', status: 'オンライン', ownerName: '山田 太郎' },
      { id: 'pc', name: '佐藤の PC', status: 'もう一度の許可が要ります', ownerName: 'tekalu', available: false, permitted: false,
        tip: 'もう一度の許可が要ります · 設定 › ほかの PC へ から許可を頼めます' },
    ],
    mainHostId: 'cloud',
    childHostIds: [],
  }));
  const sub = screen.getByText('tekalu · もう一度の許可が要ります');
  expect(sub.getAttribute('data-tip')).toContain('設定 › ほかの PC へ');
  expect(screen.getByText('山田 太郎').getAttribute('data-tip')).toBeNull();
});

test('a disabled row shows the tip when the pointer is over the radio input that covers the row', () => {
  vi.useFakeTimers();
  const rect = { top: 100, bottom: 120, left: 10, right: 210, width: 200, height: 20, x: 10, y: 100, toJSON: () => rect } as DOMRect;
  const original = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = () => rect;
  try {
    render(picker({
      defaultOpen: true,
      hosts: [
        { id: 'cloud', name: '組織のクラウド', status: 'オンライン', ownerName: '山田 太郎' },
        { id: 'pc', name: '佐藤の PC', status: 'もう一度の許可が要ります', ownerName: 'tekalu', available: false, permitted: false,
          tip: 'もう一度の許可が要ります · 設定 › ほかの PC へ から許可を頼めます' },
      ],
      mainHostId: 'cloud',
      childHostIds: [],
    }));
    const radio = screen.getByRole('radio', { name: '佐藤の PC をメインのホストにする' });
    // ポインターの target になる input から closest で行の data-tip に辿れる（選べる行の input は辿れない）
    expect(radio.closest('[data-tip]')?.getAttribute('data-tip')).toBe('もう一度の許可が要ります · 設定 › ほかの PC へ から許可を頼めます');
    expect(screen.getByRole('radio', { name: '組織のクラウド をメインのホストにする' }).closest('[data-tip]')).toBeNull();
    // 副題にフォーカスしたときの吹き出しのため、副題の data-tip も残っている
    expect(screen.getByText('tekalu · もう一度の許可が要ります').getAttribute('data-tip')).toContain('設定 › ほかの PC へ');

    act(() => { radio.dispatchEvent(new MouseEvent('pointerover', { bubbles: true, pointerType: 'mouse' } as MouseEventInit)); });
    act(() => { vi.advanceTimersByTime(200); });
    const tip = document.querySelector('.cx-tip');
    expect(tip?.textContent).toBe('もう一度の許可が要ります · 設定 › ほかの PC へ から許可を頼めます');
    expect(tip?.classList.contains('on')).toBe(true);
  } finally {
    HTMLElement.prototype.getBoundingClientRect = original;
  }
});

test('an organisation host shows its owner name in the sub-line', () => {
  render(picker({
    defaultOpen: true,
    hosts: [
      { id: 'cloud', name: '組織のクラウド', status: 'オンライン', ownerName: '山田 太郎' },
      { id: 'pc', name: '佐藤の PC', status: 'オンライン', ownerName: '佐藤 花子' },
    ],
    mainHostId: 'cloud',
    childHostIds: [],
  }));
  expect(screen.getByText('山田 太郎')).toBeTruthy();
  expect(screen.getByText('佐藤 花子')).toBeTruthy();
});

test('a host with a note shows it as a status under its name, and the radio still selects it', () => {
  const onSelectMain = vi.fn();
  render(picker({
    defaultOpen: true,
    onSelectMain,
    hosts: [
      { id: 'hostownzzzzzzzzzzzzl56od73', name: 'この PC', status: 'オンライン' },
      { id: 'mac', name: 'MacBook', status: 'オンライン', note: 'MacBook の許可を待っています（確認コード 4821）' },
    ],
    childHostIds: [],
  }));
  expect(screen.getAllByRole('status')).toHaveLength(1);
  expect(screen.getByRole('status').textContent).toBe('MacBook の許可を待っています（確認コード 4821）');
  fireEvent.click(screen.getByRole('radio', { name: 'MacBook をメインのホストにする' }));
  expect(onSelectMain).toHaveBeenCalledWith('mac');
});

test('a WSL distribution shows the terminal mark in its row and in the closed summary when it is the main host', () => {
  const wsl = [...hosts, { id: 'ubuntu', name: 'Ubuntu', status: 'WSL · 停止中 · 送ると起動します', kind: 'wsl' as const }];
  const { container, unmount } = render(<HostPickerList hosts={wsl} mainHostId="ubuntu" childHostIds={[]} />);
  expect(container.querySelector('.host-picker-summary .ic svg path')?.getAttribute('d')).toContain('M4.5 6.5');
  unmount();
  render(<HostPickerList hosts={wsl} mainHostId="ubuntu" childHostIds={[]} defaultOpen />);
  const marks = document.querySelectorAll('.host-picker-kind');
  expect(marks).toHaveLength(1);
  expect(marks[0].closest('label')?.textContent).toContain('Ubuntu');
  expect(screen.getByText('WSL · 停止中 · 送ると起動します')).toBeTruthy();
});
