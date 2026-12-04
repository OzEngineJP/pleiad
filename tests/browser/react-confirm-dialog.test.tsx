// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { ConfirmDialog } from '../../web/ui/patterns/ConfirmDialog';

vi.mock('../../web/i18n.mjs', () => ({
  t: (key: string) => ({ 'dialog.close': '閉じる', 'dialog.closeEsc': '閉じる（Esc）' }[key] ?? key),
}));

beforeAll(() => {
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function showModal() { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function close() { this.removeAttribute('open'); };
  }
});

afterEach(cleanup);

test('an input dialog focuses the input, requires a value and has no textual cancel button', () => {
  const onConfirm = vi.fn();
  function Example() {
    const [value, setValue] = useState('');
    return <ConfirmDialog title="ワークスペースを追加" input={{
      label: 'ワークスペース名', value, onChange: setValue, required: true,
    }} confirmLabel="作成" onConfirm={onConfirm} onClose={() => {}} />;
  }
  render(<Example />);
  const dialog = screen.getByRole('dialog', { name: 'ワークスペースを追加' });
  const input = screen.getByRole('textbox', { name: 'ワークスペース名' });
  expect(document.activeElement).toBe(input);
  const confirm = screen.getByRole('button', { name: '作成' });
  expect(confirm).toHaveProperty('disabled', true);
  expect(screen.queryByRole('button', { name: /キャンセル|やめる|戻る/ })).toBeNull();
  expect(dialog.querySelectorAll('button')).toHaveLength(2);

  fireEvent.change(input, { target: { value: 'seamth' } });
  expect(screen.getByRole('button', { name: '作成' })).toHaveProperty('disabled', false);
  fireEvent.click(screen.getByRole('button', { name: '作成' }));
  expect(onConfirm).toHaveBeenCalledTimes(1);
});

test('Escape closes a closable dialog through the shared close path', () => {
  const onClose = vi.fn();
  function Example() {
    const [open, setOpen] = useState(true);
    return open ? <ConfirmDialog title="消去しますか？" message="選んだ下書きは戻りません。"
      confirmLabel="消去する" danger onConfirm={() => {}} onClose={() => { onClose(); setOpen(false); }} /> : null;
  }
  render(<Example />);
  const confirm = screen.getByRole('button', { name: '消去する' });
  expect(confirm.className).toContain('danger');
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('a non-closable progress exception has neither close nor Escape dismissal', () => {
  render(<ConfirmDialog title="移動しています" confirmLabel="中止" onConfirm={() => {}} closable={false} />);
  expect(screen.queryByRole('button', { name: '閉じる' })).toBeNull();
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(screen.getByRole('dialog', { name: '移動しています' })).toBeTruthy();
});

function OpenerExample({ closable = true, onConfirm = () => {} }: { closable?: boolean; onConfirm?: () => void }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" onClick={() => setOpen(true)}>開く</button>
    {open && <ConfirmDialog title="消去しますか？" confirmLabel="消去する"
      onConfirm={() => { onConfirm(); setOpen(false); }}
      onClose={closable ? () => setOpen(false) : undefined} closable={closable} />}
  </>;
}

function openFromButton() {
  const opener = screen.getByRole('button', { name: '開く' });
  opener.focus();
  fireEvent.click(opener);
  expect(screen.getByRole('dialog', { name: '消去しますか？' })).toBeTruthy();
  expect(document.activeElement).not.toBe(opener);
  return opener;
}

test('focus returns to the opener after closing with the ✖', () => {
  render(<OpenerExample />);
  const opener = openFromButton();
  fireEvent.click(screen.getByRole('button', { name: '閉じる' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(opener);
});

test('focus returns to the opener after confirming', () => {
  const onConfirm = vi.fn();
  render(<OpenerExample onConfirm={onConfirm} />);
  const opener = openFromButton();
  fireEvent.click(screen.getByRole('button', { name: '消去する' }));
  expect(onConfirm).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(opener);
});

test('focus returns to the opener after Escape, by keydown and by the native cancel event', () => {
  render(<OpenerExample />);
  let opener = openFromButton();
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(opener);

  opener = openFromButton();
  const dialog = screen.getByRole('dialog', { name: '消去しますか？' });
  const cancel = new Event('cancel', { cancelable: true });
  fireEvent(dialog, cancel);
  expect(cancel.defaultPrevented).toBe(true);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(opener);
});

test('the native cancel event does not close a non-closable progress dialog', () => {
  render(<OpenerExample closable={false} />);
  openFromButton();
  const dialog = screen.getByRole('dialog', { name: '消去しますか？' });
  const cancel = new Event('cancel', { cancelable: true });
  fireEvent(dialog, cancel);
  expect(cancel.defaultPrevented).toBe(true);
  expect(screen.getByRole('dialog', { name: '消去しますか？' })).toBeTruthy();
});

test('shows validation copy in an alert region', () => {
  render(<ConfirmDialog title="ワークスペースを追加" input={{
    label: 'ワークスペース名', value: 'x', onChange: () => {},
  }} error="すでにあります" confirmLabel="作成" onConfirm={() => {}} onClose={() => {}} />);
  expect(screen.getByRole('alert').textContent).toBe('すでにあります');
});
