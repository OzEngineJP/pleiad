// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useStore } from 'zustand';
import { applyBlockEdit, blocksOf, createPageDocument, insertBlock } from '../../core/workspace-data/document.mjs';
import { PageEditor } from '../../web/ui/workspace-pages/editor/PageEditor';
import type { Block, PageDocument } from '../../web/ui/workspace-pages/model';
import { createPagesStore, type PagesStore } from '../../web/ui/workspace-pages/pages-store';
import type { WorkspaceClient } from '../../web/ui/workspace-pages/workspace-client';

// The dictionaries are read from disk by the browser build; here the key stands for its text
vi.mock('../../web/i18n.mjs', () => ({ t: (key: string) => key }));
// The editor pulls in the Markdown renderer, which watches the colour scheme as soon as it is loaded
vi.hoisted(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
});

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  // jsdom has no layout: the selection toolbar asks the selection's range where it is
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

// block ids are UUIDs: 'a' is the id that ends in 61
const uid = (name: string) => '00000000-0000-4000-8000-' + name.charCodeAt(0).toString(16).padStart(12, '0');
const paragraph = (blockId: string, value: string, marks?: { type: string }[]): Block =>
  ({ type: 'paragraph', attrs: { blockId: uid(blockId) }, content: [{ type: 'text', text: value, ...(marks && { marks }) }] });
const page = { id: 'p1', parentId: null, position: 0, title: 'Page', kind: 'page', inline: false, generation: 1,
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' };

/** The page's own editing logic behind the editor (the real Yjs document applies the edits), recording each edit the screen sends */
function mount(blocks: Block[], notify?: (text: string) => void) {
  const ydoc = createPageDocument();
  blocks.forEach(block => insertBlock(ydoc, block));
  let revision = 1;
  const edits: Record<string, unknown>[] = [];
  const current = () => ({ ...page, revision, blocks: blocksOf(ydoc) }) as unknown as PageDocument;
  const request = vi.fn(async (operation: string, input: Record<string, unknown> = {}) => {
    if (operation === 'capabilities') return {};
    if (operation === 'getPage') return current();
    if (operation === 'listPages') return [{ ...page, revision }];
    if (operation === 'listComments') return [];
    if (operation === 'editBlocks') {
      for (const edit of input.edits as Record<string, unknown>[]) {
        edits.push(edit);
        applyBlockEdit(ydoc, edit);
      }
      revision++;
      return { page: current(), results: [] };
    }
    throw new Error('unexpected ' + operation);
  });
  const store = createPagesStore({ readOnly: false, request } as unknown as WorkspaceClient);
  function Page({ store: pages }: { store: PagesStore }) {
    const doc = useStore(pages, state => state.docs.p1);
    return doc ? <PageEditor store={pages} doc={doc} options={{ notify }} open={vi.fn()} renderRowPage={() => null} /> : null;
  }
  const view = render(<Page store={store} />);
  const texts = () => blocksOf(ydoc).map(block => (block.content ?? []).map(part => part.text ?? '').join(''));
  return { store, edits, texts, blocks: () => blocksOf(ydoc) as Block[], ...view };
}

const fieldOf = (container: HTMLElement, blockId: string) => container.querySelector<HTMLElement>(`[data-wp-block="${uid(blockId)}"] [data-wp-leaf]`)!;
/** What typing does: the field's text becomes `value` with the caret at its end, then the input event */
function type(field: HTMLElement, value: string) {
  field.focus();
  field.textContent = value;
  const range = document.createRange();
  range.selectNodeContents(field);
  range.collapse(false);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  fireEvent.input(field);
}
const undo = (field: HTMLElement) => fireEvent.keyDown(field, { key: 'z', ctrlKey: true });
const redo = (field: HTMLElement) => fireEvent.keyDown(field, { key: 'Z', ctrlKey: true, shiftKey: true });
/** Selects characters `from`..`to` of the field's text, wherever its marks split it into nodes */
function select(field: HTMLElement, from: number, to: number) {
  const place = (offset: number): [Node, number] => {
    const walker = document.createTreeWalker(field, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const length = node.textContent!.length;
      if (offset <= length) return [node, offset];
      offset -= length;
    }
    return [field, field.childNodes.length];
  };
  const range = document.createRange();
  range.setStart(...place(from));
  range.setEnd(...place(to));
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
}

test('Ctrl+Z takes typing back, word by word, and Ctrl+Shift+Z / Ctrl+Y do it again; the saved page follows each', async () => {
  const { container, store, texts } = mount([paragraph('a', 'Hello')]);
  await store.openPage('p1');
  const field = await waitFor(() => fieldOf(container, 'a'));
  for (const value of ['Hello ', 'Hello w', 'Hello wo', 'Hello wor', 'Hello worl', 'Hello world']) type(field, value);
  await waitFor(() => expect(texts()).toEqual(['Hello world']));
  undo(field);
  await waitFor(() => expect(texts()).toEqual(['Hello ']));
  expect(fieldOf(container, 'a').textContent).toBe('Hello ');
  undo(field);
  await waitFor(() => expect(texts()).toEqual(['Hello']));
  redo(field);
  await waitFor(() => expect(texts()).toEqual(['Hello ']));
  fireEvent.keyDown(field, { key: 'y', ctrlKey: true });
  await waitFor(() => expect(texts()).toEqual(['Hello world']));
  // nothing left to do again: nothing happens
  fireEvent.keyDown(field, { key: 'y', ctrlKey: true });
  expect(texts()).toEqual(['Hello world']);
});

test('after Ctrl+Z the caret is where the text was put back', async () => {
  const { container, store, texts } = mount([paragraph('a', 'abc')]);
  await store.openPage('p1');
  const field = await waitFor(() => fieldOf(container, 'a'));
  type(field, 'abcXYZ');
  await waitFor(() => expect(texts()).toEqual(['abcXYZ']));
  undo(field);
  await waitFor(() => expect(texts()).toEqual(['abc']));
  const selection = window.getSelection()!;
  expect(selection.isCollapsed).toBe(true);
  expect(selection.anchorNode && field.contains(selection.anchorNode)).toBe(true);
  expect(selection.anchorOffset).toBe(3);
});

test('Ctrl+Z while composing (IME) does not undo', async () => {
  const { container, store, texts } = mount([paragraph('a', 'abc')]);
  await store.openPage('p1');
  const field = await waitFor(() => fieldOf(container, 'a'));
  type(field, 'abcd');
  await waitFor(() => expect(texts()).toEqual(['abcd']));
  fireEvent.keyDown(field, { key: 'z', ctrlKey: true, isComposing: true });
  fireEvent.keyDown(field, { key: 'Process', keyCode: 229, ctrlKey: true });
  expect(texts()).toEqual(['abcd']);
  expect(field.textContent).toBe('abcd');
});

test('Ctrl+L outside the page body copies nothing (another field, a table cell); with the focus nowhere it copies; once the page is gone it does not', async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  const { container, store, unmount } = mount([paragraph('a', 'abc')]);
  await store.openPage('p1');
  await waitFor(() => fieldOf(container, 'a'));
  const outside = (parent: HTMLElement) => parent.appendChild(document.createElement('input'));
  // The channel composer and the right pane's comment field sit outside the page body
  const composer = outside(document.body);
  const pane = document.body.appendChild(document.createElement('aside'));
  pane.className = 'wp-right-pane';
  const comment = outside(pane);
  // A database table's cell, also one embedded in the page body
  const table = container.querySelector('.wp-editor')!.appendChild(document.createElement('div'));
  table.className = 'workspace-db';
  const cell = outside(table);
  for (const field of [composer, comment, cell]) {
    field.focus();
    fireEvent.keyDown(field, { key: 'l', ctrlKey: true });
  }
  await act(async () => {});
  expect(writeText).not.toHaveBeenCalled();
  // Nothing focused: the key lands on document.body
  (document.activeElement as HTMLElement).blur();
  fireEvent.keyDown(document.body, { key: 'l', ctrlKey: true });
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
  // The page screen is left (the chat opens): the editor is gone and its key goes with it
  unmount();
  fireEvent.keyDown(document.body, { key: 'l', ctrlKey: true });
  await act(async () => {});
  expect(writeText).toHaveBeenCalledTimes(1);
  composer.remove();
  pane.remove();
});

test('Ctrl+L in the page body copies the open page link with the same notice as the menu; not while composing', async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  const notify = vi.fn();
  const { container, store } = mount([paragraph('a', 'abc')], notify);
  await store.openPage('p1');
  const field = await waitFor(() => fieldOf(container, 'a'));
  // In the body text
  field.focus();
  fireEvent.keyDown(field, { key: 'l', ctrlKey: true });
  await waitFor(() => expect(notify).toHaveBeenCalledWith('chat.message.linkCopied'));
  expect(writeText).toHaveBeenCalledTimes(1);
  expect(String(writeText.mock.calls[0][0])).toMatch(/#pleiad\/pages\/p1$/);
  // Caps Lock / another layout still send the same key
  fireEvent.keyDown(field, { key: 'L', code: 'KeyL', ctrlKey: true });
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
  // In the title
  const title = within(container).getByLabelText('workspacePages.editor.pageTitle');
  fireEvent.keyDown(title, { key: 'l', ctrlKey: true });
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(3));
  // Composing (IME), another modifier, or no Ctrl: nothing is copied
  fireEvent.keyDown(field, { key: 'l', ctrlKey: true, isComposing: true });
  fireEvent.keyDown(field, { key: 'l', ctrlKey: true, shiftKey: true });
  fireEvent.keyDown(field, { key: 'l' });
  await act(async () => {});
  expect(writeText).toHaveBeenCalledTimes(3);
});

test('Ctrl+B / I / U / E put the mark on the selected text, as the toolbar does, and are not passed on to the app', async () => {
  const { container, store, edits } = mount([paragraph('a', 'Hello world')]);
  await store.openPage('p1');
  const field = await waitFor(() => fieldOf(container, 'a'));
  const app = vi.fn();
  document.addEventListener('keydown', app);
  try {
    for (const [key, mark] of [['b', 'bold'], ['i', 'italic'], ['u', 'underline'], ['e', 'code']]) {
      field.focus();
      select(fieldOf(container, 'a'), 0, 5);
      fireEvent.keyDown(fieldOf(container, 'a'), { key, ctrlKey: true });
      await waitFor(() => expect(edits.at(-1)).toMatchObject({ type: 'format', blockId: uid('a'), at: 0, length: 5, mark, attrs: {} }));
    }
    expect(app).not.toHaveBeenCalled();
    // other keys are still the app's
    fireEvent.keyDown(fieldOf(container, 'a'), { key: 'f', ctrlKey: true, shiftKey: true });
    expect(app).toHaveBeenCalledTimes(1);
  } finally {
    document.removeEventListener('keydown', app);
  }
});

test('Ctrl+B again, inside the bold text, takes the mark off; Ctrl+Z puts it back', async () => {
  const { container, store, edits, blocks } = mount([paragraph('a', 'Hello world')]);
  await store.openPage('p1');
  let field = await waitFor(() => fieldOf(container, 'a'));
  select(field, 0, 5);
  fireEvent.keyDown(field, { key: 'b', ctrlKey: true });
  await waitFor(() => expect(container.querySelector(`[data-wp-block="${uid('a')}"] strong`)?.textContent).toBe('Hello'));
  const bold = () => JSON.stringify(blocks()[0].content).includes('bold') || JSON.stringify(blocks()[0].content).includes('strong');
  expect(bold()).toBe(true);
  // the selection inside the bold part
  field = fieldOf(container, 'a');
  const strong = field.querySelector('strong')!.firstChild!;
  const range = document.createRange();
  range.setStart(strong, 1);
  range.setEnd(strong, 4);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  fireEvent.keyDown(field, { key: 'b', ctrlKey: true });
  await waitFor(() => expect(edits.at(-1)).toMatchObject({ type: 'format', at: 1, length: 3, mark: 'bold', attrs: null }));
  // the newest step (the mark taken off the three letters) is taken back
  undo(fieldOf(container, 'a'));
  await waitFor(() => expect(edits.at(-1)).toMatchObject({ type: 'format', at: 1, length: 3, mark: 'bold', attrs: {} }));
  expect(bold()).toBe(true);
});

test('without a selection Ctrl+B does nothing to the page and still does not reach the app', async () => {
  const { container, store, edits } = mount([paragraph('a', 'Hello')]);
  await store.openPage('p1');
  const field = await waitFor(() => fieldOf(container, 'a'));
  const app = vi.fn();
  document.addEventListener('keydown', app);
  try {
    field.focus();
    window.getSelection()!.removeAllRanges();
    fireEvent.keyDown(field, { key: 'b', ctrlKey: true });
    expect(edits).toEqual([]);
    expect(app).not.toHaveBeenCalled();
  } finally {
    document.removeEventListener('keydown', app);
  }
});

test('deleting a block from its menu is taken back by Ctrl+Z, and done again by Ctrl+Shift+Z', async () => {
  const { container, store, texts } = mount([paragraph('a', 'one'), paragraph('b', 'two'), paragraph('c', 'three')]);
  await store.openPage('p1');
  await waitFor(() => fieldOf(container, 'b'));
  fireEvent.click(container.querySelector<HTMLElement>(`[data-wp-block="${uid('b')}"] .wp-block-handle`)!);
  fireEvent.click(await within(document.body).findByText('workspacePages.actions.delete'));
  await waitFor(() => expect(texts()).toEqual(['one', 'three']));
  const field = fieldOf(container, 'a');
  field.focus();
  undo(field);
  await waitFor(() => expect(texts()).toEqual(['one', 'two', 'three']));
  redo(fieldOf(container, 'a'));
  await waitFor(() => expect(texts()).toEqual(['one', 'three']));
});

test('moving a block (Alt+↓) is taken back by Ctrl+Z', async () => {
  const { container, store, texts } = mount([paragraph('a', 'one'), paragraph('b', 'two')]);
  await store.openPage('p1');
  const field = await waitFor(() => fieldOf(container, 'a'));
  field.focus();
  fireEvent.keyDown(field, { key: 'ArrowDown', altKey: true });
  await waitFor(() => expect(texts()).toEqual(['two', 'one']));
  undo(fieldOf(container, 'a'));
  await waitFor(() => expect(texts()).toEqual(['one', 'two']));
});

test('Enter splits a block; one Ctrl+Z joins it back, text and block together', async () => {
  const { container, store, texts } = mount([paragraph('a', 'abcdef')]);
  await store.openPage('p1');
  const field = await waitFor(() => fieldOf(container, 'a'));
  field.focus();
  select(field, 3, 3);
  fireEvent.keyDown(field, { key: 'Enter' });
  await waitFor(() => expect(texts()).toEqual(['abc', 'def']));
  undo(fieldOf(container, 'a'));
  await waitFor(() => expect(texts()).toEqual(['abcdef']));
  await act(async () => {});
  expect(fieldOf(container, 'a').textContent).toBe('abcdef');
});

test('Ctrl+Z in a read-only page does nothing', async () => {
  const { container, store, texts } = mount([paragraph('a', 'abc')]);
  await store.openPage('p1');
  const field = await waitFor(() => fieldOf(container, 'a'));
  type(field, 'abcd');
  await waitFor(() => expect(texts()).toEqual(['abcd']));
  // a page that has become read-only
  await act(async () => { store.setState({ live: { p1: 'read' } }); });
  undo(fieldOf(container, 'a'));
  await act(async () => {});
  expect(texts()).toEqual(['abcd']);
});
