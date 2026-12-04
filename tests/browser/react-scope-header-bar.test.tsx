// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { ScopeHeaderBar, type SettingScope } from '../../web/ui/patterns/ScopeHeaderBar';

vi.mock('../../web/i18n.mjs', () => ({
  t: (key: string, values: Record<string, string | number> = {}) => ({
    'pattern.scope.workspace': 'ワークスペース',
    'pattern.scope.account': 'アカウント',
    'pattern.scope.host': 'この PC',
    'pattern.scope.folder': 'フォルダー',
    'pattern.scope.recentFolders': '最近のフォルダー',
    'pattern.scope.folderButtonAria': 'フォルダー: {{name}}',
    'pattern.scope.pathRequired': 'フォルダーのパスを入れてください',
    'pattern.scope.browseFolder': 'フォルダーを選ぶ…',
    'context.scope.listAria': '設定する範囲',
    'context.scope.folders': 'フォルダー',
    'context.scope.pickAria': '別のフォルダーを選ぶ',
    'context.scope.pickPath': 'フォルダーのパス',
    'context.scope.pickOpen': '開く',
    'context.scope.pickUsed': '{{date}} の会話',
    'context.scope.pickNone': '候補はありません',
    'context.scope.pickSaveNote': '最初に変えたときに、このフォルダーの設定として保存します。',
    'context.scope.pickOther': '別のフォルダーを選ぶ…',
    'context.scope.used': '{{path}} · {{date}}',
    'context.scope.hint': '変更 {{n}}',
    'context.cancel': 'やめる',
  }[key]?.replace(/\{\{(\w+)\}\}/g, (_, name) => String(values[name] ?? '')) ?? key),
}));

afterEach(cleanup);

const folders = [
  { id: 'f1', name: 'pleiad', path: 'D:\\dev\\pleiad', lastUsed: '今日', changeCount: 2 },
  { id: 'f2', name: 'docs', path: 'D:\\docs', lastUsed: '先週' },
];

function Example({ initialScope = 'host' as SettingScope, onScopeChange = vi.fn(), onSelectFolder = vi.fn(), onAddFolderPath = vi.fn() }) {
  const [scope, setScope] = useState<SettingScope>(initialScope);
  const [selected, setSelected] = useState('f1');
  return <ScopeHeaderBar scopes={['account', 'host', 'folder']} scope={scope}
    onScopeChange={next => { onScopeChange(next); setScope(next); }}
    title="チャットの既定値" folders={folders} selectedFolderId={selected}
    onSelectFolder={id => { onSelectFolder(id); setSelected(id); }}
    onAddFolderPath={onAddFolderPath}
    recentSuggestions={[{ path: 'D:\\dev\\kabu-trader', lastUsed: '先週' }]} />;
}

test('switches scopes and opens the folder list for keyboard selection', () => {
  const onScopeChange = vi.fn();
  const onSelectFolder = vi.fn();
  render(<Example onScopeChange={onScopeChange} onSelectFolder={onSelectFolder} />);
  expect(screen.getByRole('button', { name: 'この PC' }).getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: 'フォルダー' }));
  expect(onScopeChange).toHaveBeenCalledWith('folder');

  const list = screen.getByRole('listbox', { name: 'フォルダー' });
  expect(document.activeElement).toBe(list);
  expect(screen.getByText('最近のフォルダー')).toBeTruthy();
  expect(screen.getByText('変更 2')).toBeTruthy();
  const first = screen.getByRole('option', { name: /pleiad/ });
  expect(first.getAttribute('aria-selected')).toBe('true');
  expect(list.getAttribute('aria-activedescendant')).toBe(first.id);

  fireEvent.keyDown(list, { key: 'ArrowDown' });
  const second = screen.getByRole('option', { name: /docs/ });
  expect(list.getAttribute('aria-activedescendant')).toBe(second.id);
  fireEvent.keyDown(list, { key: 'Enter' });
  expect(onSelectFolder).toHaveBeenCalledWith('f2');
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'フォルダー: docs' }));
});

test('Escape closes the folder list and restores focus to the folder button', () => {
  render(<Example initialScope="folder" />);
  const button = screen.getByRole('button', { name: 'フォルダー: pleiad' });
  fireEvent.click(button);
  expect(screen.getByRole('listbox')).toBeTruthy();
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(document.activeElement).toBe(button);
});

test('the other-folder entry moves focus to the path input and submits a typed path', () => {
  const onAddFolderPath = vi.fn();
  render(<Example initialScope="folder" onAddFolderPath={onAddFolderPath} />);
  fireEvent.click(screen.getByRole('button', { name: 'フォルダー: pleiad' }));
  const list = screen.getByRole('listbox');
  fireEvent.keyDown(list, { key: 'End' });
  fireEvent.keyDown(list, { key: 'Enter' });

  const input = screen.getByRole('textbox', { name: 'フォルダーのパス' });
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value: '  D:\\dev\\new-folder  ' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(onAddFolderPath).toHaveBeenCalledWith('D:\\dev\\new-folder');
  expect(screen.queryByRole('dialog')).toBeNull();
});

function openPathPicker() {
  const button = screen.getByRole('button', { name: 'フォルダー: pleiad' });
  fireEvent.click(button);
  fireEvent.click(screen.getByRole('option', { name: '別のフォルダーを選ぶ…' }));
  return { button, input: screen.getByRole('textbox', { name: 'フォルダーのパス' }) };
}

test('an empty path stays open with an alert, and the picker has no textual cancel button', () => {
  render(<Example initialScope="folder" />);
  const { input } = openPathPicker();
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(screen.getByRole('alert').textContent).toBe('フォルダーのパスを入れてください');
  expect(document.activeElement).toBe(input);
  expect(screen.queryByRole('button', { name: /やめる|キャンセル|閉じる/ })).toBeNull();
  expect(screen.getByRole('button', { name: '開く' })).toBeTruthy();
});

test('Escape closes the path picker and restores focus to the folder button', () => {
  render(<Example initialScope="folder" />);
  const { button } = openPathPicker();
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(button);
});

test('a press outside the popover closes the path picker and restores focus to the folder button', () => {
  render(<Example initialScope="folder" />);
  const { button } = openPathPicker();
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(button);
});
