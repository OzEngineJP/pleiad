// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { formatSettingResetLabel, formatSettingSourceNote, parentScopeOf, scopedReset, SettingRow } from '../../web/ui/patterns/SettingRow';

vi.mock('../../web/i18n.mjs', () => ({
  t: (key: string, values: Record<string, string> = {}) => ({
    'pattern.settingRow.default': '既定値',
    'pattern.settingRow.inheritedFrom': '{{scope}}から継承',
    'pattern.settingRow.setIn': '{{scope}}で設定',
    'pattern.settingRow.resetToDefault': '既定値に戻す',
    'pattern.settingRow.resetToDefaultWithValue': '既定値に戻す（{{value}}）',
    'pattern.settingRow.resetToScope': '{{scope}}の値に戻す',
    'pattern.settingRow.resetToScopeWithValue': '{{scope}}の値に戻す（{{value}}）',
    'pattern.settingRow.resetNamed': '{{name}}を{{action}}',
    'pattern.scope.account': 'アカウント',
    'pattern.scope.host': 'この PC',
  }[key]?.replace(/\{\{(\w+)\}\}/g, (_, name) => values[name] ?? '') ?? key),
}));

afterEach(cleanup);

test('shows the value source note and marks inherited values', () => {
  const { container } = render(<SettingRow label="モデル" source={{ kind: 'inherited', scopeName: 'アカウント' }}>
    <span>Opus 5.5</span>
  </SettingRow>);
  expect(screen.getByText('アカウントから継承')).toBeTruthy();
  const row = container.firstElementChild!;
  expect(row.className).toContain('setting-row-inherited');
  expect(row.getAttribute('data-inherited')).toBe('true');
});

test('formats source and reset labels, including ASCII scope spacing', () => {
  expect(formatSettingSourceNote({ kind: 'default' })).toBe('既定値');
  expect(formatSettingSourceNote({ kind: 'local', scopeName: 'この PC' })).toBe('この PC で設定');
  expect(formatSettingResetLabel({ targetScope: 'アカウント', targetValue: 'Opus 5.5' })).toBe('アカウントの値に戻す（Opus 5.5）');
  expect(formatSettingResetLabel({ targetValue: '80%' })).toBe('既定値に戻す（80%）');
});

test('the reset button is icon-only, named and does not toggle the row', () => {
  const onReset = vi.fn();
  const onChange = vi.fn();
  render(<SettingRow label="モデル" source={{ kind: 'local', scopeName: 'この PC' }}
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
