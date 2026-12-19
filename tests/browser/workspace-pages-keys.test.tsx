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
/** A paragraph of several lines (a hard break between them, as the editor keeps them) */
const multiline = (blockId: string, lines: string[]): Block => ({
  type: 'paragraph', attrs: { blockId: uid(blockId) },
  content: lines.flatMap((line, index) => [
    ...(index ? [{ type: 'hardBreak' as const }] : []),
    ...(line ? [{ type: 'text' as const, text: line }] : []),
  ]),
});
const page = { id: 'p1', parentId: null, position: 0, title: 'Page', kind: 'page', inline: false, generation: 1,
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' };

/** The page's own editing logic behind the editor (the real Yjs document applies the edits), recording each edit the screen sends */
function mount(blocks: Block[], notify?: (text: string) => void,
  options: { afterEditBlocks?: (doc: ReturnType<typeof createPageDocument>, edits: Record<string, unknown>[]) => void;
    conflictEditBlocks?: (doc: ReturnType<typeof createPageDocument>, edits: Record<string, unknown>[]) => boolean;
    failAfterEditBlocks?: (doc: ReturnType<typeof createPageDocument>, edits: Record<string, unknown>[]) => unknown;
    holdEditBlocks?: (doc: ReturnType<typeof createPageDocument>, edits: Record<string, unknown>[]) => Promise<void> | undefined } = {}) {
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
      if (options.conflictEditBlocks?.(ydoc, input.edits as Record<string, unknown>[])) {
        throw Object.assign(new Error('Page changed'), { code: 'CONFLICT' });
      }
      await options.holdEditBlocks?.(ydoc, input.edits as Record<string, unknown>[]);
      for (const edit of input.edits as Record<string, unknown>[]) {
        edits.push(edit);
        applyBlockEdit(ydoc, edit);
      }
      options.afterEditBlocks?.(ydoc, input.edits as Record<string, unknown>[]);
      revision++;
      const failure = options.failAfterEditBlocks?.(ydoc, input.edits as Record<string, unknown>[]);
      if (failure) throw failure;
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

/** Puts the caret at `offset` in the field's text (no selection) */
const caret = (field: HTMLElement, offset: number) => select(field, offset, offset);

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

test('Backspace on the empty line of a paragraph that has other lines keeps the paragraph', async () => {
  const { container, store, texts, edits } = mount([paragraph('z', 'anchor'), multiline('a', ['abc', ''])]);
  await store.openPage('p1');
  const leaves = () => container.querySelectorAll<HTMLElement>('[data-wp-block="' + uid('a') + '"] [data-wp-leaf]');
  await waitFor(() => expect(leaves()).toHaveLength(2));
  fireEvent.keyDown(leaves()[1], { key: 'Backspace' });
  await act(async () => {});
  expect(edits.filter(edit => edit.type === 'delete')).toEqual([]);
  expect(texts()).toEqual(['anchor', 'abc']);
});

test('a Markdown heading marker on one line of a multi-line paragraph keeps the other lines', async () => {
  const { container, store, texts, blocks } = mount([multiline('a', ['', 'kept'])]);
  await store.openPage('p1');
  const first = await waitFor(() => fieldOf(container, 'a'));
  type(first, '# ');
  await waitFor(() => expect(texts()).toEqual(['# kept']));
  expect(blocks()).toHaveLength(1);
  expect(blocks()[0].type).toBe('paragraph');
});

test('Ctrl+Z after another person deleted the typed x does not delete the x that was already there', async () => {
  const { container, store, texts } = mount([paragraph('a', 'keep x tail')]);
  await store.openPage('p1');
  const field = await waitFor(() => fieldOf(container, 'a'));
  type(field, 'xkeep x tail');
  await waitFor(() => expect(texts()).toEqual(['xkeep x tail']));
  // 共同編集者が、今打った x を消す（元からあった x は残る）
  await store.edit('p1', () => [{ type: 'text', blockId: uid('a'), path: [], segment: 0, at: 0, remove: 1, insert: '' }]);
  await waitFor(() => expect(fieldOf(container, 'a').textContent).toBe('keep x tail'));
  undo(fieldOf(container, 'a'));
  await act(async () => {});
  expect(texts()).toEqual(['keep x tail']);
});

test('Ctrl+Z after duplicating deletes the copy, not a block another screen added in the meantime', async () => {
  let added = false;
  const { container, store, texts, blocks } = mount([paragraph('a', 'one')], undefined, {
    // 複製の保存と本文の読み直しの間に、別の画面が先頭へブロックを足す
    afterEditBlocks: (doc, edits) => {
      if (added || !edits.some(edit => edit.type === 'duplicate')) return;
      added = true;
      insertBlock(doc, paragraph('z', 'from another screen'), 0);
    },
  });
  await store.openPage('p1');
  fireEvent.click(container.querySelector<HTMLElement>('.wp-block-handle')!);
  fireEvent.click(await within(document.body).findByText('workspacePages.actions.duplicate'));
  await waitFor(() => expect(texts()).toEqual(['from another screen', 'one', 'one']));
  await act(async () => {});
  undo(fieldOf(container, 'a'));
  await waitFor(() => expect(blocks().map(block => block.attrs?.blockId)).toEqual([uid('z'), uid('a')]));
});

test('Ctrl+Z after a delete that conflicted and was retried puts back the text that was deleted', async () => {
  let conflicted = false;
  const { container, store, texts } = mount([paragraph('a', 'first'), paragraph('b', 'second')], undefined, {
    conflictEditBlocks: (doc, edits) => {
      if (conflicted || !edits.some(edit => edit.type === 'delete')) return false;
      conflicted = true;
      // 別の画面が b を更新した後に、この保存が競合した
      applyBlockEdit(doc, { type: 'text', blockId: uid('b'), path: [], segment: 0, at: 0, remove: 6, insert: 'second, updated' });
      return true;
    },
  });
  await store.openPage('p1');
  fireEvent.click(container.querySelector<HTMLElement>('[data-wp-block="' + uid('b') + '"] .wp-block-handle')!);
  fireEvent.click(await within(document.body).findByText('workspacePages.actions.delete'));
  // 読み直した本文から削除を試し直す
  fireEvent.click(await within(container).findByText('workspacePages.actions.retry'));
  await waitFor(() => expect(texts()).toEqual(['first']));
  await act(async () => {});
  undo(fieldOf(container, 'a'));
  await waitFor(() => expect(texts()).toEqual(['first', 'second, updated']));
});

test('a duplicate whose answer was lost is not sent again once the page is read back with it, and Ctrl+Z deletes the copy', async () => {
  let lost = false;
  const { container, store, texts, blocks, edits } = mount([paragraph('a', 'one')], undefined, {
    // 複製は保存されたが、その応答が届かなかった: 読み直すと本文にはもう複製がある
    failAfterEditBlocks: (doc, sent) => {
      if (lost || !sent.some(edit => edit.type === 'duplicate')) return undefined;
      lost = true;
      return Object.assign(new Error('Page changed'), { code: 'CONFLICT' });
    },
  });
  await store.openPage('p1');
  fireEvent.click(container.querySelector<HTMLElement>('.wp-block-handle')!);
  fireEvent.click(await within(document.body).findByText('workspacePages.actions.duplicate'));
  fireEvent.click(await within(container).findByText('workspacePages.actions.retry'));
  await waitFor(() => expect(texts()).toEqual(['one', 'one']));
  await act(async () => {});
  // 送り直していない（2 回目は送られていない）
  expect(edits.filter(edit => edit.type === 'duplicate')).toHaveLength(1);
  undo(fieldOf(container, 'a'));
  await waitFor(() => expect(blocks().map(block => block.attrs?.blockId)).toEqual([uid('a')]));
});

test('Ctrl+Z after a retried language edit goes back to the start of the run, not to where the retry started', async () => {
  let conflicted = false;
  const code: Block = { type: 'codeBlock', attrs: { blockId: uid('c'), language: '' }, content: [{ type: 'text', text: 'code' }] };
  const { container, store, blocks } = mount([code], undefined, {
    conflictEditBlocks: (doc, edits) => {
      const language = edits.find(edit => edit.type === 'attributes')?.attributes as Record<string, unknown> | undefined;
      if (conflicted || language?.language !== 'jsx') return false;
      conflicted = true;
      return true;
    },
  });
  await store.openPage('p1');
  const language = () => blocks()[0].attrs?.language;
  const input = await waitFor(() => container.querySelector<HTMLInputElement>('input[aria-label="workspacePages.editor.codeLanguage"]')!);
  // 続けて打った 3 文字は 1 つの取り消しにまとまる（j と js は間を置かずに打つ）
  fireEvent.change(input, { target: { value: 'j' } });
  await waitFor(() => expect(language()).toBe('j'));
  fireEvent.change(input, { target: { value: 'js' } });
  await waitFor(() => expect(language()).toBe('js'));
  fireEvent.change(input, { target: { value: 'jsx' } });
  fireEvent.click(await within(container).findByText('workspacePages.actions.retry'));
  await waitFor(() => expect(language()).toBe('jsx'));
  // 言語の欄はブラウザー自身の取り消しを使うので、本文の欄から取り消す
  undo(fieldOf(container, 'c'));
  await waitFor(() => expect(language()).toBe(''));
});

test('Enter twice on an empty list item deletes it once (the page stays)', async () => {
  const list: Block = { type: 'bulletList', attrs: { blockId: uid('l') },
    content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [] }] }] };
  const { container, store, edits } = mount([paragraph('a', 'first'), list]);
  await store.openPage('p1');
  const field = await waitFor(() => fieldOf(container, 'l'));
  // 保存の応答を待たずに 2 回押す
  fireEvent.keyDown(field, { key: 'Enter' });
  fireEvent.keyDown(field, { key: 'Enter' });
  await waitFor(() => expect(edits.filter(edit => edit.type === 'delete')).toHaveLength(1));
  await act(async () => {});
  expect(store.getState().docs.p1).toBeTruthy();
});

test('Ctrl+Z of a divider keeps what another person wrote in the paragraph after it', async () => {
  const { container, store, texts, blocks } = mount([paragraph('a', 'start')]);
  await store.openPage('p1');
  const field = await waitFor(() => fieldOf(container, 'a'));
  type(field, '---');
  await waitFor(() => expect(texts()).toEqual(['', '']));
  const after = blocks()[1].attrs?.blockId as string;
  // 共同編集者が、区切り線の後ろに置かれた空の段落へ書き込む
  await store.edit('p1', () => [{ type: 'text', blockId: after, path: [], segment: 0, at: 0, remove: 0, insert: 'note' }]);
  await waitFor(() => expect(texts()).toEqual(['', 'note']));
  undo(container.querySelector<HTMLElement>('[data-wp-block="' + after + '"] [data-wp-leaf]')!);
  await waitFor(() => expect(texts()).toEqual(['---', 'note']));
});

test('typing outside the page picker search closes it instead of widening the search', async () => {
  const { container, store } = mount([paragraph('a', '予定 資料')]);
  await store.openPage('p1');
  const field = await waitFor(() => fieldOf(container, 'a'));
  const place = (offset: number) => {
    const range = document.createRange();
    range.setStart(field.firstChild!, offset);
    range.collapse(true);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
  };
  // 「資料」の直前で [[ を打つ
  field.focus();
  field.textContent = '予定 [[資料';
  place(5);
  fireEvent.input(field);
  await within(document.body).findByRole('listbox');
  // End で既存の「資料」の後ろへ移ってから A を打つ: 検索語は増やさず、候補を閉じる
  field.textContent = '予定 [[資料A';
  place(8);
  fireEvent.input(field);
  await waitFor(() => expect(within(document.body).queryByRole('listbox')).toBeNull());
});

test('a body draft ends when its own field is saved, even while another field is saving', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let once = false;
  const { container, store } = mount([paragraph('a', 'abcd'), paragraph('b', 'b')], undefined, {
    holdEditBlocks: (doc, edits) => edits.some(edit => edit.type === 'text' && edit.blockId === uid('b')) ? gate : undefined,
    afterEditBlocks: (doc, edits) => {
      if (once || !edits.some(edit => edit.type === 'text' && edit.blockId === uid('a'))) return;
      once = true;
      // 別のウィンドウが同じ欄へ続きを保存した
      applyBlockEdit(doc, { type: 'text', blockId: uid('a'), path: [], segment: 0, at: 5, remove: 0, insert: 'Y' });
    },
  });
  await store.openPage('p1');
  const field = await waitFor(() => fieldOf(container, 'a'));
  type(field, 'abcdX');
  // b の保存が返る前でも、a の欄は保存済みの本文を出す（下書きを保ち続けない）
  type(fieldOf(container, 'b'), 'bZ');
  await waitFor(() => expect(fieldOf(container, 'a').textContent).toBe('abcdXY'));
  release();
  await act(async () => {});
});

test('a save that failed keeps the typed text in its field (the page has not got it)', async () => {
  let failed = false;
  const { container, store } = mount([paragraph('a', 'one')], undefined, {
    failAfterEditBlocks: (doc, edits) => {
      if (failed || !edits.some(edit => edit.type === 'text')) return undefined;
      failed = true;
      return new Error('connection lost');
    },
  });
  await store.openPage('p1');
  const field = await waitFor(() => fieldOf(container, 'a'));
  type(field, 'onetwo');
  await waitFor(() => expect(container.querySelector('[role="alert"]')).toBeTruthy());
  expect(fieldOf(container, 'a').textContent).toBe('onetwo');
});

test('Enter works again on a list item after Ctrl+Z brought it back', async () => {
  const list: Block = { type: 'bulletList', attrs: { blockId: uid('l') },
    content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [] }] }] };
  const { container, store, edits } = mount([paragraph('a', 'first'), list]);
  await store.openPage('p1');
  const deletes = () => edits.filter(edit => edit.type === 'delete' && edit.blockId === uid('l'));
  fireEvent.keyDown(await waitFor(() => fieldOf(container, 'l')), { key: 'Enter' });
  await waitFor(() => expect(deletes()).toHaveLength(1));
  await act(async () => {});
  // Ctrl+Z がリストの項目を戻す
  undo(fieldOf(container, 'a'));
  await waitFor(() => expect(fieldOf(container, 'l')).toBeTruthy());
  await act(async () => {});
  // 同じ Enter が無視されない
  fireEvent.keyDown(fieldOf(container, 'l'), { key: 'Enter' });
  await waitFor(() => expect(deletes()).toHaveLength(2));
});

test('Backspace works again on an empty paragraph after Ctrl+Z brought it back', async () => {
  const { container, store, edits } = mount([paragraph('a', 'prev'), paragraph('b', '')]);
  await store.openPage('p1');
  const deletes = () => edits.filter(edit => edit.type === 'delete' && edit.blockId === uid('b'));
  fireEvent.keyDown(await waitFor(() => fieldOf(container, 'b')), { key: 'Backspace' });
  await waitFor(() => expect(deletes()).toHaveLength(1));
  await act(async () => {});
  undo(fieldOf(container, 'a'));
  await waitFor(() => expect(fieldOf(container, 'b')).toBeTruthy());
  await act(async () => {});
  fireEvent.keyDown(fieldOf(container, 'b'), { key: 'Backspace' });
  await waitFor(() => expect(deletes()).toHaveLength(2));
});

test('the page picker stays open when the typed letter is also the one after the caret', async () => {
  const { container, store } = mount([paragraph('a', 'aa')]);
  await store.openPage('p1');
  const field = await waitFor(() => fieldOf(container, 'a'));
  // カーソルの前に [[a を打つ（後ろには aa が残っている）
  field.focus();
  caret(field, 0);
  field.textContent = '[[aaa';
  caret(field, 3);
  fireEvent.input(field);
  await within(document.body).findByRole('listbox');
  // 検索語の末尾に a を足す: 直後の文字も a なので、全体の差分は挿入を後ろにずらす
  field.textContent = '[[aaaa';
  caret(field, 4);
  fireEvent.input(field);
  await waitFor(() => expect(within(document.body).queryByRole('listbox')).toBeTruthy());
});

test('the page picker opened from the link menu stays open when the typed letter repeats', async () => {
  const { container, store } = mount([paragraph('a', 'aa')]);
  await store.openPage('p1');
  const field = await waitFor(() => fieldOf(container, 'a'));
  field.focus();
  caret(field, 0);
  field.textContent = '/aa';
  caret(field, 1);
  fireEvent.input(field);
  fireEvent.click(await within(document.body).findByText('workspacePages.editor.pageLink'));
  await within(document.body).findByRole('listbox');
  // 検索語の末尾に a を足す（後ろには aa が残っている）
  field.textContent = 'aaa';
  caret(field, 1);
  fireEvent.input(field);
  await waitFor(() => expect(within(document.body).queryByRole('listbox')).toBeTruthy());
});

test('redo of a divider puts back its paragraph when it is gone', async () => {
  const { container, store, texts, blocks } = mount([paragraph('a', 'start')]);
  await store.openPage('p1');
  const field = await waitFor(() => fieldOf(container, 'a'));
  type(field, '---');
  await waitFor(() => expect(texts()).toEqual(['', '']));
  const after = blocks()[1].attrs?.blockId as string;
  const afterField = () => container.querySelector<HTMLElement>('[data-wp-block="' + after + '"] [data-wp-leaf]')!;
  // 共同編集者が、区切り線の後ろの段落へ書き込む
  await store.edit('p1', () => [{ type: 'text', blockId: after, path: [], segment: 0, at: 0, remove: 0, insert: 'note' }]);
  await waitFor(() => expect(texts()).toEqual(['', 'note']));
  undo(afterField());
  await waitFor(() => expect(texts()).toEqual(['---', 'note']));
  redo(afterField());
  await waitFor(() => expect(texts()).toEqual(['', 'note']));
  // 共同編集者が追記を空にする
  await store.edit('p1', () => [{ type: 'text', blockId: after, path: [], segment: 0, at: 0, remove: 4, insert: '' }]);
  await waitFor(() => expect(texts()).toEqual(['', '']));
  undo(afterField());
  await waitFor(() => expect(texts()).toEqual(['---']));
  // 段落が消えているので、やり直しでは区切り線と一緒に戻す
  redo(fieldOf(container, 'a'));
  await waitFor(() => expect(texts()).toEqual(['', '']));
});

test('Ctrl+Z after a co-editor typed next to my text leaves both texts in place', async () => {
  const { container, store, texts } = mount([paragraph('a', 'ab')]);
  await store.openPage('p1');
  const field = await waitFor(() => fieldOf(container, 'a'));
  type(field, 'aXb');
  await waitFor(() => expect(texts()).toEqual(['aXb']));
  // 共同編集者が、打った X の左隣へ Q を足す（X の位置はずれる）
  await store.edit('p1', () => [{ type: 'text', blockId: uid('a'), path: [], segment: 0, at: 1, remove: 0, insert: 'Q' }]);
  await waitFor(() => expect(fieldOf(container, 'a').textContent).toBe('aQXb'));
  undo(fieldOf(container, 'a'));
  await act(async () => {});
  // 前後の文字が合わないので取り消さない: 自分の X も相手の Q も消えない（正しい直しは #1507 の相対位置）
  expect(texts()).toEqual(['aQXb']);
});
test('Ctrl+Z after a co-editor typed at the start takes back the run I typed among the same letters', async () => {
  const { container, store, texts } = mount([paragraph('a', 'lab')]);
  await store.openPage('p1');
  const field = await waitFor(() => fieldOf(container, 'a'));
  // l の後ろに X と a を続けて打つ（同じ文字が続くので、全体の差分は挿入を後ろへずらす）
  type(field, 'lXab');
  await waitFor(() => expect(texts()).toEqual(['lXab']));
  type(field, 'lXaab');
  await waitFor(() => expect(texts()).toEqual(['lXaab']));
  // 共同編集者が行頭に Q を足す
  await store.edit('p1', () => [{ type: 'text', blockId: uid('a'), path: [], segment: 0, at: 0, remove: 0, insert: 'Q' }]);
  await waitFor(() => expect(fieldOf(container, 'a').textContent).toBe('QlXaab'));
  undo(fieldOf(container, 'a'));
  await waitFor(() => expect(texts()).toEqual(['Qlab']));
});

