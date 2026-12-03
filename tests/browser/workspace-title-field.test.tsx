// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { PageTitleField } from '../../web/ui/workspace-pages/PageTitleField';

afterEach(cleanup);

const field = (label = 'ページのタイトル') => screen.getByRole('textbox', { name: label }) as HTMLInputElement;

test('commits on Enter and blur, but never while IME composition owns Enter', async () => {
  const commit = vi.fn();
  render(<PageTitleField value="旧題" label="ページのタイトル" onCommit={commit} />);
  const input = field();
  fireEvent.change(input, { target: { value: '新題' } });
  fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
  expect(commit).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(commit).toHaveBeenLastCalledWith('新題', 'enter');
  fireEvent.change(input, { target: { value: 'さらに直す' } });
  fireEvent.blur(input);
  expect(commit).toHaveBeenLastCalledWith('さらに直す', 'blur');
});

test('Escape restores the last saved value and does not commit', () => {
  const commit = vi.fn();
  const cancel = vi.fn();
  render(<PageTitleField value="旧題" label="ページのタイトル" onCommit={commit} onCancel={cancel} />);
  const input = field();
  fireEvent.change(input, { target: { value: '消す' } });
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(input.value).toBe('旧題');
  expect(commit).not.toHaveBeenCalled();
  expect(cancel).toHaveBeenCalledTimes(1);
});

test('keeps the typed text when saving fails, even if another read already arrived', async () => {
  const commit = vi.fn().mockRejectedValue(Object.assign(new Error('conflict'), { code: 'CONFLICT' }));
  const view = render(<PageTitleField value="旧題" label="ページのタイトル" onCommit={commit} />);
  const input = field();
  fireEvent.change(input, { target: { value: '自分の入力' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  view.rerender(<PageTitleField value="他人の新題" label="ページのタイトル" onCommit={commit} />);
  await vi.waitFor(() => expect(commit).toHaveBeenCalledTimes(1));
  expect(input.value).toBe('自分の入力');
});

test('read-only mode is plain heading text, not an input', () => {
  render(<PageTitleField readOnly value="旧題" label="ページのタイトル" />);
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.getByRole('heading', { name: '旧題' })).toBeTruthy();
});
