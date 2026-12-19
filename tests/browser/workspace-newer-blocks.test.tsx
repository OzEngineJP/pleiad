// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { pagesCapabilities } from '../../core/plus/workspace-operations.mjs';
import { knownBlockTypes as sharedKnownBlockTypes } from '../../core/workspace-data/document.mjs';
import { restricted } from '../../web/ui/workspace-pages/database/capabilities';
import { PageEditor, type EditorOptions } from '../../web/ui/workspace-pages/editor/PageEditor';
import { staleChildPages, withText, hiddenReference, isKnownBlock, knownBlockTypes, type Block, type PageDocument, type References } from '../../web/ui/workspace-pages/model';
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
function mount(blocks: Block[], { readOnly = false, references, options = {}, capabilities = async () => ({}) }: {
  readOnly?: boolean; references?: References; options?: EditorOptions; capabilities?: () => Promise<unknown>;
} = {}) {
  const doc = { ...page, blocks, ...(references && { references }) } as unknown as PageDocument;
  const open = vi.fn();
  const writes: Record<string, unknown>[][] = [];
  const request = vi.fn(async (operation: string, input: Record<string, unknown> = {}) => {
    if (operation === 'capabilities') return capabilities();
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
  const view = render(<PageEditor store={store} doc={doc} options={options} open={open} renderRowPage={() => null} />);
  return { store, writes, request, open, ...view };
}

const placeholder = 'workspacePages.editor.unknownBlock';
const hiddenLabels = { page: 'workspacePages.editor.hiddenPage', database: 'workspacePages.editor.hiddenDatabase', file: 'workspacePages.editor.hiddenFile' };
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

test('the screen reads the list of known block types from the relay\'s module (one list, not two copies that could drift)', () => {
  expect(knownBlockTypes).toBe(sharedKnownBlockTypes);
  expect(['childPage', 'databaseView', 'image', 'file', 'markdownTable', 'mermaid'].every(isKnownBlock)).toBe(true);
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

// Blocks that point at something the reader cannot see (Plus marks it `null` in the page's references: unreadable, missing or in the trash)
// are drawn as a one-line hidden card. The block stays; the target's name and content are never drawn.
const childPage = (blockId: string, pageId: string): Block => ({ type: 'childPage', attrs: { blockId, pageId }, content: [] });
const databaseView = (blockId: string, databaseId: string): Block => ({ type: 'databaseView', attrs: { blockId, databaseId, viewId: 'v1', display: 'linked' }, content: [] });
const attachment = (type: 'image' | 'file', blockId: string, attachmentId: string): Block => ({ type, attrs: { blockId, attachmentId, name: 'secret-plan.png' }, content: [] });
const blockOf = (root: HTMLElement, id: string) => root.querySelector<HTMLElement>('[data-wp-block="' + id + '"]')!;

test('hiddenReference tells which blocks point at a target that references marks null, and leaves every other block alone', () => {
  const references: References = { pages: { gone: null, here: { title: 'Here' } }, databases: { locked: null }, attachments: { lost: null, kept: { name: 'a.png' } } };
  expect(hiddenReference(references, childPage('b', 'gone'))).toBe('page');
  expect(hiddenReference(references, childPage('b', 'here'))).toBeUndefined();
  expect(hiddenReference(references, childPage('b', 'unlisted'))).toBeUndefined();
  expect(hiddenReference(references, databaseView('b', 'locked'))).toBe('database');
  expect(hiddenReference(references, databaseView('b', 'unlisted'))).toBeUndefined();
  expect(hiddenReference(references, attachment('image', 'b', 'lost'))).toBe('file');
  expect(hiddenReference(references, attachment('file', 'b', 'lost'))).toBe('file');
  expect(hiddenReference(references, attachment('image', 'b', 'kept'))).toBeUndefined();
  // an image by web address has no attachment to look up; a plain paragraph points at nothing; a page the host sent no references for is drawn as usual
  expect(hiddenReference(references, { type: 'image', attrs: { blockId: 'b', url: 'https://example.test/a.png' } })).toBeUndefined();
  expect(hiddenReference(references, paragraph('b', 'text'))).toBeUndefined();
  expect(hiddenReference(undefined, childPage('b', 'gone'))).toBeUndefined();
  expect(hiddenReference({}, childPage('b', 'constructor'))).toBeUndefined();
});

test('a child page, a linked database view and a file that cannot be read are one-line cards with their own words and a lock; nothing of the target is drawn', () => {
  const DatabaseBlock = vi.fn(() => <p>database body</p>);
  const { container, request, open } = mount([
    childPage('c', 'gone'), databaseView('d', 'locked'), attachment('image', 'i', 'lost-image'), attachment('file', 'f', 'lost-file'),
  ], { references: { pages: { gone: null }, databases: { locked: null }, attachments: { 'lost-image': null, 'lost-file': null } }, options: { DatabaseBlock } });
  const cards = [...container.querySelectorAll<HTMLElement>('[data-hidden-reference]')];
  expect(cards.map(card => card.dataset.hiddenReference)).toEqual(['page', 'database', 'file', 'file']);
  expect(cards.map(card => card.textContent)).toEqual([hiddenLabels.page, hiddenLabels.database, hiddenLabels.file, hiddenLabels.file]);
  expect(cards.every(card => card.querySelector('svg.wp-icon'))).toBe(true);
  // a card is not a button or link: pressing it opens nothing, and the database and the file are never asked for
  for (const card of cards) { fireEvent.click(card); expect(card.closest('button, a')).toBeNull(); }
  expect(container.querySelector('.wp-block button.wp-page-link, .wp-block a, .wp-block img')).toBeNull();
  expect(open).not.toHaveBeenCalled();
  expect(DatabaseBlock).not.toHaveBeenCalled();
  expect(request.mock.calls.map(call => call[0])).not.toContain('getAttachment');
  expect(container.textContent).not.toContain('secret-plan');
  expect(container.textContent).not.toContain('database body');
});

test('a block whose target is readable, or has no entry in references, is drawn as usual (a card for hidden ones only)', async () => {
  const { container, request } = mount([childPage('c1', 'here'), childPage('c2', 'unlisted'), attachment('image', 'i1', 'kept'), databaseView('d1', 'listed')],
    { references: { pages: { here: { title: 'Here' } }, attachments: { kept: { name: 'a.png' } }, databases: { listed: { title: 'DB', views: { v1: 'Table' } } } } });
  expect(container.querySelector('[data-hidden-reference]')).toBeNull();
  expect(container.querySelectorAll('button.wp-page-link').length).toBe(3);
  await waitFor(() => expect(request.mock.calls.map(call => call[0])).toContain('getAttachment'));
});

test('a hidden block can still be selected, moved and deleted: the actions entry is there and deleting it names only that block', async () => {
  const { container, store, writes } = mount([paragraph('a', 'first'), childPage('c', 'gone'), paragraph('b', 'second')],
    { references: { pages: { gone: null } } });
  await store.openPage('p1');
  const block = blockOf(container, 'c');
  expect(block.querySelector('[data-hidden-reference="page"]')).not.toBeNull();
  expect(handles(block)).toHaveLength(1);
  expect(handles(block)[0].getAttribute('draggable')).toBe('true');
  fireEvent.click(handles(block)[0]);
  fireEvent.click(await within(document.body).findByText('workspacePages.actions.delete'));
  await waitFor(() => expect(writes.length).toBe(1));
  expect(writes[0]).toEqual([expect.objectContaining({ type: 'delete', blockId: 'c' })]);
});

test('a hidden card inside a container is drawn there, and a read-only page shows it too (without an actions entry)', () => {
  const quote: Block = { type: 'blockquote', attrs: { blockId: 'q' }, content: [paragraph('x', 'inside'), childPage('nested', 'gone')] };
  const references: References = { pages: { gone: null } };
  const editable = mount([quote], { references });
  const inner = within(blockOf(editable.container, 'q').querySelector('blockquote')!);
  expect(inner.getByText(hiddenLabels.page).dataset.hiddenReference).toBe('page');
  expect(inner.getByText('inside')).toBeTruthy();
  cleanup();
  const readOnly = mount([paragraph('a', 'first'), childPage('c', 'gone')], { readOnly: true, references });
  expect(within(blockOf(readOnly.container, 'c')).getByText(hiddenLabels.page)).toBeTruthy();
  expect(handles(readOnly.container)).toHaveLength(0);
});

// The notetaker entry of the "/" menu follows the host's capabilities.blocks like every other block
const notetakerLabel = 'workspacePages.notetaker.title';
async function openBlockMenu(view: ReturnType<typeof mount>) {
  // each block has a "+" of its own; the one at the end of the page opens the menu directly
  fireEvent.click(view.getAllByLabelText('workspacePages.editor.addBlock').at(-1)!);
  return within(await view.findByRole('listbox'));
}

test('a page of this PC (capabilities without blocks) offers the notetaker in the block menu', async () => {
  const menu = await openBlockMenu(mount([paragraph('a', 'first')]));
  expect(await menu.findByText(notetakerLabel)).toBeTruthy();
});

test('a Plus page offers the notetaker once the relay lists it in blocks (the answer the desktop relay and the browser give)', async () => {
  expect(pagesCapabilities.blocks).toContain('notetaker');
  const menu = await openBlockMenu(mount([paragraph('a', 'first')], { capabilities: async () => pagesCapabilities }));
  expect(await menu.findByText(notetakerLabel)).toBeTruthy();
});

test('a host whose blocks do not list the notetaker, and the restricted set shown before the host answers, leave it out', async () => {
  const older = { ...pagesCapabilities, blocks: pagesCapabilities.blocks.filter(block => block !== 'notetaker') };
  const view = mount([paragraph('a', 'first')], { capabilities: async () => older });
  const menu = await openBlockMenu(view);
  // image is in that answer but not in the restricted set, so seeing it means the host's answer is applied
  await menu.findByText('workspacePages.editor.image');
  expect(menu.queryByText(notetakerLabel)).toBeNull();
  cleanup();
  expect(restricted.blocks).not.toContain('notetaker');
  const waiting = await openBlockMenu(mount([paragraph('a', 'first')], { capabilities: () => new Promise(() => {}) }));
  await waiting.findByText('workspacePages.editor.heading1');
  expect(waiting.queryByText(notetakerLabel)).toBeNull();
});

test('a Markdown link to a sibling stays visible', () => {
  const link = { type: 'childPage', attrs: { blockId: 'b', pageId: 'sibling', title: 'B' } };
  expect(staleChildPages({ id: 'p1', blocks: [link] }, [{ ...page, id: 'sibling', kind: 'page' }], { ready: true, pc: true }).size).toBe(0);
});

test('an older tree cannot delete a child from a newly loaded body', async () => {
  const { store, writes, request } = mount([paragraph('a', 'first'), childPage('c', 'child')]);
  request.mockResolvedValueOnce([page, { ...page, id: 'child', parentId: 'old' }]);
  await store.loadTree();
  await store.openPage('p1');
  await store.edit('p1', () => [{ type: 'delete', blockId: 'a' }]);
  expect(writes[0]).toEqual([{ type: 'delete', blockId: 'a' }]);
});

test('the paragraph kept for undo retains the linked part of the command', () => {
  const linked = { ...text('デー'), marks: [{ type: 'link', attrs: { href: 'https://example.org' } }] };
  expect(withText({ type: 'paragraph', content: [text('/'), linked] }, '/データベース').content)
    .toEqual([text('/'), linked, text('タベース')]);
});
