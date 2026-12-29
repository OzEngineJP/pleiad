// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { _resetLockTipForTest } from '../../web/lock-tip.mjs';
import { formatSettingResetLabel, parentScopeOf, scopedReset, SettingRow } from '../../web/ui/patterns/SettingRow';
import { SettingSection } from '../../web/ui/patterns/SettingSection';

vi.mock('../../web/i18n.mjs', () => ({
  t: (key: string, values: Record<string, string> = {}) => ({
    'pattern.help.aria': '{{name}}の説明',
    'pattern.settingRow.resetToDefault': '既定値に戻す',
    'pattern.settingRow.resetToDefaultWithValue': '既定値に戻す（{{value}}）',
    'pattern.settingRow.resetToScope': '{{scope}}の値に戻す',
    'pattern.settingRow.resetToScopeWithValue': '{{scope}}の値に戻す（{{value}}）',
    'pattern.settingRow.resetNamed': '{{name}}を{{action}}',
    'pattern.scope.account': 'アカウント',
    'pattern.scope.host': 'この PC',
  }[key]?.replace(/\{\{(\w+)\}\}/g, (_, name) => values[name] ?? '') ?? key),
}));

afterEach(() => { cleanup(); _resetLockTipForTest(); });

test('help sits next to the name: named for screen readers, opened by touch, closed by Escape, and never toggles the row', () => {
  const onChange = vi.fn();
  render(<SettingRow label="この PC" help="1 文目。2 文目。" description="下の説明" toggle={{ checked: true, onChange }} />);
  const help = screen.getByRole('button', { name: 'この PC の説明' });
  expect(help.previousElementSibling!.textContent).toBe('この PC');
  expect(document.getElementById(help.getAttribute('aria-describedby')!)!.textContent).toBe('1 文目。2 文目。');
  help.getBoundingClientRect = () => ({ left: 100, right: 124, top: 200, bottom: 224, width: 24, height: 24 }) as DOMRect;
  fireEvent.pointerDown(help, { pointerType: 'touch' });
  fireEvent.click(help);
  const tip = document.querySelector('.cx-tip')!;
  expect(tip.className).toContain('on');
  expect(tip.className).toContain('help');
  expect(tip.textContent).toBe('1 文目。2 文目。');
  fireEvent.keyDown(document.body, { key: 'Escape' });
  expect(tip.className).not.toContain('on');
  expect(onChange).not.toHaveBeenCalled();
});

test('a tip inside a shadow root opens on hover and touch, also when the pointer was already inside, and closes when its row is redrawn', async () => {
  vi.useFakeTimers();
  try {
    render(<SettingRow label="この PC" help="外側の説明。" />);
    const host = document.body.appendChild(document.createElement('div'));
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<div class="row"><a href="https://example.invalid/">名前</a><button data-tip="中の説明。" data-tip-help>?</button></div>';
    const link = root.querySelector('a')!, help = root.querySelector('button')!;
    help.getBoundingClientRect = () => ({ left: 100, right: 124, top: 200, bottom: 224, width: 24, height: 24 }) as DOMRect;
    const over = (target: Element, from: Element) => target.dispatchEvent(new MouseEvent('pointerover', { bubbles: true, composed: true, relatedTarget: from }));
    const out = (target: Element, to: Element) => target.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, composed: true, relatedTarget: to }));
    const tip = () => document.querySelector('body > .cx-tip');
    over(link, document.body);
    vi.advanceTimersByTime(300);
    expect(tip()?.className ?? '').not.toContain('on');
    // Shadow DOM の中どうしの移りは、外側（文書）へは伝わらない
    over(help, link);
    vi.advanceTimersByTime(300);
    expect(tip()!.className).toContain('on');
    expect(tip()!.className).toContain('help');
    expect(tip()!.textContent).toBe('中の説明。');
    out(help, link);
    expect(tip()!.className).not.toContain('on');
    fireEvent.pointerDown(help, { pointerType: 'touch', composed: true });
    fireEvent.click(help, { composed: true });
    expect(tip()!.className).toContain('on');
    root.querySelector('.row')!.remove();
    await Promise.resolve();
    expect(tip()!.className).not.toContain('on');
    host.remove();
  } finally { vi.useRealTimers(); }
});

test('the row marks a strong description, a wide control and a hanging row, and keeps ↺ to the left of the control', () => {
  const { container } = render(<SettingRow label="モデル" description="上限に達しました" strong wide sub reset={{ onReset() {} }}>
    <span id="control">Opus 5.5</span>
  </SettingRow>);
  const row = container.firstElementChild!;
  expect(row.className).toContain('setting-row-wide');
  expect(row.className).toContain('setting-row-sub');
  expect(screen.getByText('上限に達しました').className).toContain('setting-row-strong');
  expect(screen.getByRole('button', { name: '既定値に戻す' }).nextElementSibling!.id).toBe('control');
  expect(row.getAttribute('data-setting-label')).toBe('モデル');
});

test('a section puts its heading, help and actions on one line above the rows', () => {
  render(<SettingSection title="この PC" help="この PC だけの設定です。" actions={<button>追加</button>}><p>行</p></SettingSection>);
  const head = screen.getByRole('heading', { name: 'この PC' }).parentElement!;
  expect(head.contains(screen.getByRole('button', { name: 'この PC の説明' }))).toBe(true);
  expect(head.contains(screen.getByRole('button', { name: '追加' }))).toBe(true);
  expect(head.nextElementSibling!.textContent).toBe('行');
});

test('formats reset labels', () => {
  expect(formatSettingResetLabel({ targetScope: 'アカウント', targetValue: 'Opus 5.5' })).toBe('アカウントの値に戻す（Opus 5.5）');
  expect(formatSettingResetLabel({ targetValue: '80%' })).toBe('既定値に戻す（80%）');
});

test('the reset button is icon-only, named and does not toggle the row', () => {
  const onReset = vi.fn();
  const onChange = vi.fn();
  render(<SettingRow label="モデル"
    reset={{ onReset, targetScope: 'アカウント', targetValue: 'Opus 5.5' }}
    toggle={{ checked: true, onChange }} />);
  const reset = screen.getByRole('button', { name: 'アカウントの値に戻す（Opus 5.5）' });
  expect(reset.textContent).toBe('');
  expect(reset.getAttribute('title')).toBe('アカウントの値に戻す（Opus 5.5）');
  expect(reset.querySelector('svg')).not.toBeNull();
  fireEvent.click(reset);
  expect(onReset).toHaveBeenCalledTimes(1);
  expect(onChange).not.toHaveBeenCalled();
});

// 委譲・プラグインが共有する ↺ の決まり: 変えていなければ出さない、下の範囲は親の値に戻す、一番上だけ既定値に戻す
test('scopedReset: no mark when unchanged, "back to the parent" below the top, "back to default" only at the top scope', () => {
  const scopes = ['account', 'host', 'folder'] as const;
  expect(parentScopeOf('account', scopes)).toBeNull();
  expect(parentScopeOf('host', scopes)).toBe('account');
  expect(parentScopeOf('folder', scopes)).toBe('host');
  const onReset = vi.fn();
  expect(scopedReset({ changed: false, scope: 'folder', scopes, onReset })).toBeUndefined();
  expect(formatSettingResetLabel(scopedReset({ changed: true, scope: 'account', scopes, onReset })!)).toBe('既定値に戻す');
  expect(formatSettingResetLabel(scopedReset({ changed: true, scope: 'host', scopes, onReset })!)).toBe('アカウントの値に戻す');
  expect(formatSettingResetLabel(scopedReset({ changed: true, scope: 'folder', scopes, onReset })!)).toBe('この PC の値に戻す');
  // 親の名前を画面が持っていればそれを使い、行の名前があれば読み上げに付ける
  expect(formatSettingResetLabel(scopedReset({ changed: true, scope: 'folder', scopes, onReset, parentName: 'work' })!)).toBe('work の値に戻す');
  expect(formatSettingResetLabel(scopedReset({ changed: true, scope: 'host', scopes, onReset, name: 'lint' })!)).toBe('lint をアカウントの値に戻す');
  expect(formatSettingResetLabel(scopedReset({ changed: true, scope: 'host', scopes, onReset, name: '日報' })!)).toBe('日報をアカウントの値に戻す');
  // 委譲の範囲（この PC が一番上）では、この PC が既定値に戻す・フォルダーがこの PC の値に戻す
  expect(formatSettingResetLabel(scopedReset({ changed: true, scope: 'host', scopes: ['host', 'folder'], onReset })!)).toBe('既定値に戻す');
  expect(formatSettingResetLabel(scopedReset({ changed: true, scope: 'folder', scopes: ['host', 'folder'], onReset })!)).toBe('この PC の値に戻す');
});

test('a toggle row switches from the row and from the switch, but not while disabled', () => {
  const onChange = vi.fn();
  const { rerender } = render(<SettingRow label="通知" toggle={{ checked: false, onChange }} />);
  const control = screen.getByRole('switch', { name: '通知' });
  expect(control.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(screen.getByText('通知'));
  expect(onChange).toHaveBeenCalledTimes(1);
  fireEvent.click(control);
  expect(onChange).toHaveBeenCalledTimes(2);

  onChange.mockClear();
  rerender(<SettingRow label="通知" toggle={{ checked: false, onChange, disabled: true }} />);
  fireEvent.click(screen.getByText('通知'));
  fireEvent.click(screen.getByRole('switch', { name: '通知' }));
  expect(onChange).not.toHaveBeenCalled();
});

test('locked rows expose their state and do not activate the control', () => {
  const onChange = vi.fn();
  const { container } = render(<SettingRow label="使用量の方針" locked toggle={{ checked: true, onChange }} />);
  expect(container.firstElementChild!.getAttribute('data-locked')).toBe('true');
  fireEvent.click(screen.getByText('使用量の方針'));
  expect(onChange).not.toHaveBeenCalled();
});
