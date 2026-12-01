// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { knownBlockTypes as sharedKnownBlockTypes } from '../../core/workspace-data/document.mjs';
import { PageEditor } from '../../web/ui/workspace-pages/editor/PageEditor';
import { isKnownBlock, knownBlockTypes, type Block, type PageDocument } from '../../web/ui/workspace-pages/model';
import { createPagesStore } from '../../web/ui/workspace-pages/pages-store';
import type { WorkspaceClient } from '../../web/ui/workspace-pages/workspace-client';

// The dictionaries are read from disk by the browser build; here the key stands for its text
vi.mock('../../web/i18n.mjs', () => ({ t: (key: string) => key }));
// The editor pulls in the Markdown renderer, which watches the colour scheme as soon as it is loaded
vi.hoisted(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
});

beforeEach(() => { vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const text = (value: string) => ({ type: 'text', text: value });
const paragraph = (blockId: string, value: string): Block => ({ type: 'paragraph', attrs: { blockId }, content: [text(value)] });
// A block this version has never heard of (Plus can hold newer ones), with an attribute and a nested element like a real one would have
const chart = (blockId: string): Block => ({ type: 'fancyChart', attrs: { blockId, title: 'Sales' },
  content: [{ type: 'fancyLegend', content: [text('legend')] }] });

const page = { id: 'p1', parentId: null, position: 0, title: 'Page', kind: 'page', inline: false, generation: 1, revision: 1,
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' };

/** A host that serves one page with the given body, and records what the screen asks it to write. */
function mount(blocks: Block[], { readOnly = false }: { readOnly?: boolean } = {}) {
  const doc = { ...page, blocks } as unknown as PageDocument;
  const writes: Record<string, unknown>[][] = [];
  const request = vi.fn(async (operation: string, input: Record<string, unknown> = {}) => {
    if (operation === 'capabilities') return {};
    if (operation === 'getPage') return doc;
    if (operation === 'listPages') return [page];
    if (operation === 'listComments') return [];
    if (operation === 'editBlocks') {
      writes.push(input.edits as Record<string, unknown>[]);
      return { page, results: [] };
    }
    throw new Error('unexpected ' + operation);
  });
  const client = { readOnly, request } as unknown as WorkspaceClient;
  const store = createPagesStore(client);
  const view = render(<PageEditor store={store} doc={doc} options={{}} open={() => undefined} renderRowPage={() => null} />);
  return { store, writes, request, ...view };
}

const placeholder = 'workspacePages.editor.unknownBlock';
const handles = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('.wp-block-handle')];

test('a block from a newer version is shown as a short placeholder, in its place, and nothing of it is editable', async () => {
  const { container } = mount([paragraph('a', 'first'), chart('c'), paragraph('b', 'second')]);
  const blocks = [...container.querySelectorAll<HTMLElement>('.wp-block')];
  expect(blocks.map(block => block.dataset.wpBlock)).toEqual(['a', 'c', 'b']);
  const unknown = within(blocks[1]).getByText(placeholder);
  expect(unknown.dataset.blockType).toBe('fancyChart');
  // the block's own content is not drawn, and no text field / actions entry is offered for it
  expect(blocks[1].textContent).toBe(placeholder);
  expect(blocks[1].querySelector('[contenteditable], [data-wp-leaf], input, textarea')).toBeNull();
  expect(handles(blocks[1])).toHaveLength(0);
  // the blocks around it keep theirs
  expect(handles(blocks[0])).toHaveLength(1);
  expect(handles(blocks[2])).toHaveLength(1);
  expect(container.querySelectorAll('.wp-block [contenteditable]').length).toBe(2);
});

test('an unknown block the host numbered (legacy-N, no blockId of its own) is shown the same way', () => {
  const { container } = mount([paragraph('a', 'first'), { type: 'fancyNote', attrs: { blockId: 'legacy-1', tone: 'warm' }, content: [] }]);
  const unknown = container.querySelector<HTMLElement>('[data-wp-block="legacy-1"]');
  expect(unknown?.textContent).toBe(placeholder);
  expect(handles(unknown!)).toHaveLength(0);
});

test('an unknown block inside a known container is a placeholder there, and the container keeps its other children', () => {
  const quote: Block = { type: 'blockquote', attrs: { blockId: 'q' }, content: [paragraph('x', 'inside'), chart('nested')] };
  const { container } = mount([quote]);
  const block = container.querySelector<HTMLElement>('[data-wp-block="q"]')!;
  expect(within(block).getByText('inside')).toBeTruthy();
  expect(within(block.querySelector('blockquote')!).getByText(placeholder).dataset.blockType).toBe('fancyChart');
  expect(handles(block)).toHaveLength(1);
});

test('a read-only page shows the placeholder too (the page does not lose a block it cannot draw)', () => {
  const { container } = mount([paragraph('a', 'first'), chart('c')], { readOnly: true });
  expect(within(container.querySelector<HTMLElement>('[data-wp-block="c"]')!).getByText(placeholder)).toBeTruthy();
  expect(handles(container)).toHaveLength(0);
});

test('editing the blocks around an unknown block never names it, and it is still there after the page is read again', async () => {
  const { container, store, writes, request } = mount([paragraph('a', 'first'), chart('c'), paragraph('b', 'second')]);
  await store.openPage('p1');
  // typing in a block next to it
  await store.writeText('p1', { blockId: 'a', path: [], segment: 0, leaf: 0 } as never, 'first!');
  // the actions menu of a known block: duplicate and delete
  fireEvent.click(handles(container.querySelector<HTMLElement>('[data-wp-block="b"]')!)[0]);
  fireEvent.click(await within(document.body).findByText('workspacePages.actions.duplicate'));
  await waitFor(() => expect(writes.length).toBeGreaterThanOrEqual(2));
  const edits = writes.flat();
  expect(edits.map(edit => edit.type)).toEqual(['text', 'duplicate']);
  expect(edits.every(edit => edit.blockId === 'a' || edit.blockId === 'b')).toBe(true);
  expect(JSON.stringify(edits)).not.toContain('"c"');
  expect(request).toHaveBeenCalledWith('getPage', expect.objectContaining({ id: 'p1' }));
  expect(within(container.querySelector<HTMLElement>('[data-wp-block="c"]')!).getByText(placeholder)).toBeTruthy();
});

test('the screen and the relay agree on which block types are known (a type known to only one of them would be dropped or unreadable)', () => {
  expect([...knownBlockTypes].sort()).toEqual([...sharedKnownBlockTypes].sort());
  expect(isKnownBlock('paragraph')).toBe(true);
  expect(isKnownBlock('fancyChart')).toBe(false);
  expect(isKnownBlock('')).toBe(false);
});

// Plus refuses an edit that adds a link (page / file / database view) it cannot find or the writer cannot read, with `invalid_reference`;
// the screen says the link target is missing, and keeps the plain "could not save" for every other refusal
test('a refusal for a link that cannot be read is told apart from other refusals on the screen', async () => {
  const refusal = (message: string) => Object.assign(new Error(message), { code: 'INVALID' });
  const failures: Error[] = [refusal('invalid_reference'), refusal('invalid_attr')];
  const results: (string | undefined)[] = [];
  for (const failure of failures) {
    const doc = { ...page, blocks: [paragraph('a', 'first')] } as unknown as PageDocument;
    const request = vi.fn(async (operation: string) => {
      if (operation === 'capabilities') return {};
      if (operation === 'getPage') return doc;
      if (operation === 'listComments') return [];
      if (operation === 'editBlocks') throw failure;
      throw new Error('unexpected ' + operation);
    });
    const store = createPagesStore({ readOnly: false, request } as unknown as WorkspaceClient);
    await store.openPage('p1');
    // a refused write stays queued (it is retried), so its promise does not settle; the screen reads the error the store keeps
    void store.writeText('p1', { blockId: 'a', path: [], segment: 0, leaf: 0 } as never, 'first!');
    await waitFor(() => expect(store.getState().errors.p1).toBeTruthy());
    results.push(store.getState().errors.p1);
  }
  expect(results).toEqual(['workspacePages.pages.referenceUnavailable', 'workspacePages.pages.saveFailed']);
});
