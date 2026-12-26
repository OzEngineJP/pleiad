// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { PageTree } from '../../web/ui/workspace-pages/tree/PageTree';
import { SearchPalette } from '../../web/ui/workspace-pages/SearchPalette';
import { pageLink } from '../../web/ui/workspace-pages/page-link';
import type { Page } from '../../web/ui/workspace-pages/model';
import { createPagesStore } from '../../web/ui/workspace-pages/pages-store';
import type { WorkspaceClient } from '../../web/ui/workspace-pages/workspace-client';

vi.mock('../../web/i18n.mjs', async importOriginal => {
  // 画面に出る既定の題（ツリー・検索結果）は訳した文字で照らし合わせる
  const shown: Record<string, string> = {
    'workspacePages.database.newDatabase': '新規データベース',
    'workspacePages.pages.newPage': '新規ページ',
    'workspacePages.actions.untitled': '無題',
  };
  return {
    ...await importOriginal<Record<string, unknown>>(),
    t: (key: string, params?: Record<string, unknown>) => params ? `${key}:${JSON.stringify(params)}` : (shown[key] ?? key),
  };
});

beforeAll(() => {
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function showModal() { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function close() { this.removeAttribute('open'); };
  }
});
afterEach(cleanup);

const page = (id: string, title: string, parentId: string | null = null, position = 0): Page => ({
  id, parentId, title, kind: 'page', inline: false, position, generation: 0, revision: 0, createdAt: '', updatedAt: '',
});

function host() {
  const pages = [page('a', '企画', null, 0), page('b', '議事録', 'a', 0)];
  const trash = [{ deletionId: 'del-1', pageId: 'z', title: '古いメモ', kind: 'page', parentId: null, position: 0, pageIds: ['z'], deletedAt: '2026-01-01' }];
  const request = vi.fn(async (operation: string, input: Record<string, unknown> = {}) => {
    if (operation === 'capabilities') return {};
    if (operation === 'listPages') return pages;
    if (operation === 'search') return [{ pageId: 'b', blockId: null, title: '議事録', text: '議事録', source: 'title' }];
    if (operation === 'listTrash') return trash;
    if (operation === 'restorePage') return { pageIds: ['z'], page: page('z', '古いメモ') };
    if (operation === 'updatePage') return { ...pages[0], ...input };
    throw new Error(`unexpected ${operation}`);
  });
  const store = createPagesStore({ request } as unknown as WorkspaceClient);
  return { request, store };
}

test('the page search window finds a page by typing, moves with the arrow keys and opens with Enter', async () => {
  const { store, request } = host();
  await store.loadTree();
  const open = vi.fn();
  const onClose = vi.fn();
  render(<SearchPalette store={store} open={open} onClose={onClose} />);
  const input = screen.getByRole('searchbox');
  fireEvent.change(input, { target: { value: '議' } });
  await waitFor(() => expect(request).toHaveBeenCalledWith('search', { text: '議' }, expect.anything()));
  const hit = await screen.findByRole('option', { name: /議事録/ });
  expect(hit.getAttribute('aria-selected')).toBe('true');
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(open).toHaveBeenCalledWith(['b']);
  expect(store.getState().focusTitle).toBe('b');
  expect(onClose).toHaveBeenCalled();
});

test('the tree has one search entry that asks the palette to open, and no inline search field', async () => {
  const { store } = host();
  const onOpenSearch = vi.fn();
  render(<PageTree store={store} path={[]} open={() => {}} onOpenSearch={onOpenSearch} />);
  await act(async () => { await store.loadTree(); });
  expect(screen.queryByRole('searchbox')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /workspacePages.pages.search/ }));
  expect(onOpenSearch).toHaveBeenCalledTimes(1);
});

test('F2 renames a row in place and hides its menu and add buttons while naming', async () => {
  const { store, request } = host();
  render(<PageTree store={store} path={[]} open={() => {}} onDelete={() => {}} />);
  await act(async () => { await store.loadTree(); });
  const row = screen.getByRole('treeitem', { name: '企画' });
  expect(within(row).getAllByRole('button', { name: /workspacePages.pages.pageMore/ }).length).toBeGreaterThan(0);
  fireEvent.keyDown(row, { key: 'F2' });
  const field = await within(row).findByRole('textbox', { name: 'workspacePages.actions.rename' });
  expect((field as HTMLInputElement).value).toBe('企画');
  // 名前を変えている行には、その行の「…」と「＋」を出さない（子の行には出る）
  const own = row.querySelector(':scope > .wp-tree-row')!;
  expect(own.querySelector('.wp-tree-more')).toBeNull();
  expect(own.querySelector('.wp-tree-add')).toBeNull();
  fireEvent.change(field, { target: { value: '新しい企画' } });
  fireEvent.keyDown(field, { key: 'Enter' });
  await waitFor(() => expect(request).toHaveBeenCalledWith('updatePage', expect.objectContaining({ title: '新しい企画' })));
});

test('the row "…" menu has an icon on every item, weak key hints (F2, Ctrl+L) and a separator before moving to the trash', async () => {
  const { store } = host();
  render(<PageTree store={store} path={[]} open={() => {}} onDelete={() => {}} />);
  await act(async () => { await store.loadTree(); });
  const row = screen.getByRole('treeitem', { name: '企画' });
  fireEvent.click(within(row).getAllByRole('button', { name: /workspacePages.pages.pageMore/ })[0]);
  const items = screen.getAllByRole('menuitem');
  expect(items.length).toBeGreaterThan(2);
  for (const item of items) expect(item.querySelector('svg'), item.textContent ?? '').not.toBeNull();
  const named = (label: string) => items.find(item => item.textContent?.includes(label))!;
  expect(named('workspacePages.actions.rename').querySelector('.hint')?.textContent).toBe('F2');
  expect(named('workspacePages.sharing.copyLink').querySelector('.hint')?.textContent).toBe('Ctrl+L');
  const trash = items.at(-1)!;
  expect(trash.textContent).toContain('workspacePages.actions.moveToTrash');
  expect(trash.previousElementSibling?.getAttribute('role')).toBe('separator');
});

test('Esc while renaming leaves the title as it was', async () => {
  const { store, request } = host();
  render(<PageTree store={store} path={[]} open={() => {}} onDelete={() => {}} />);
  await act(async () => { await store.loadTree(); });
  const row = screen.getByRole('treeitem', { name: '企画' });
  fireEvent.keyDown(row, { key: 'F2' });
  const field = await within(row).findByRole('textbox', { name: 'workspacePages.actions.rename' });
  fireEvent.change(field, { target: { value: '消える' } });
  fireEvent.keyDown(field, { key: 'Escape' });
  expect(within(row).queryByRole('textbox')).toBeNull();
  expect(request).not.toHaveBeenCalledWith('updatePage', expect.anything());
});

test.each(['personal', 'organization'])('trash locations in %s', async group => {
  const state = { current: 'w', items: [{ id: 'w', group, name: '制作チーム' }] };
  const rows = [page('x', 'メモ'), page('y', '会議', 'a'), page('z', '資料')];
  const store = createPagesStore({
    workspaces: { subscribe: () => () => {}, getState: () => state },
    request: async (op: string) => op === 'listPages' ? [page('a', '企画')] : rows.map(row => ({
      ...row, deletionId: row.id, pageIds: row.id === 'z' ? ['z', 'child'] : [row.id],
    })),
  } as unknown as WorkspaceClient);
  await store.loadTree();
  render(<PageTree store={store} path={[]} open={() => {}} onDelete={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'workspacePages.trash.title' }));
  const dialog = await screen.findByRole('dialog');
  await within(dialog).findByText('メモ');
  const places = [...dialog.querySelectorAll('.wp-trash-item')].map(row => row.querySelector('small')?.textContent);
  const root = group === 'personal' ? undefined : 'workspacePages.pages.workspace';
  expect(places).toEqual([root, '企画', (root ? root + ' · ' : '') + 'workspacePages.trash.withChildren:{"count":1}']);
});

test('the trash list reads the deleted pages and restores one from its row', async () => {
  const { store, request } = host();
  render(<PageTree store={store} path={[]} open={() => {}} onDelete={() => {}} />);
  await act(async () => { await store.loadTree(); });
  fireEvent.click(screen.getByRole('button', { name: 'workspacePages.trash.title' }));
  const entry = (await screen.findByText('古いメモ')).closest('.wp-trash-item') as HTMLElement;
  expect(request).toHaveBeenCalledWith('listTrash', {});
  // 一覧は小窓（Popover）で、行の右に「元に戻す」「完全に削除」のアイコンボタン（名前つき）が並ぶ
  expect(screen.getByRole('dialog', { name: 'workspacePages.trash.title' })).toBeTruthy();
  expect(within(entry).getByRole('button', { name: /^workspacePages.trash.purgeNamed/ }).getAttribute('title')).toBe('workspacePages.actions.deletePermanently');
  fireEvent.click(within(entry).getByRole('button', { name: /^workspacePages.trash.restoreNamed/ }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('restorePage', { deletionId: 'del-1' }));
  await waitFor(() => expect(screen.queryByText('古いメモ')).toBeNull());
  // 空のときは中央に 1 行
  expect(screen.getByText('workspacePages.trash.empty').className).toContain('wp-trash-empty');
});

test('the trash popover confirms a permanent delete inside itself (no dialog), and Esc closes it and gives focus back to the trash row', async () => {
  const { store, request } = host();
  render(<PageTree store={store} path={[]} open={() => {}} onDelete={() => {}} />);
  await act(async () => { await store.loadTree(); });
  const opener = screen.getByRole('button', { name: 'workspacePages.trash.title' });
  fireEvent.click(opener);
  const entry = (await screen.findByText('古いメモ')).closest('.wp-trash-item') as HTMLElement;
  fireEvent.click(within(entry).getByRole('button', { name: /^workspacePages.trash.purgeNamed/ }));
  const pop = screen.getByRole('dialog', { name: 'workspacePages.trash.title' });
  // 確認は同じ小窓の中。別のダイアログは開かない
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  expect(within(pop).getByText(/^workspacePages.trash.confirmPurge/)).toBeTruthy();
  fireEvent.click(within(pop).getByRole('button', { name: 'workspacePages.trash.cancelPurge' }));
  expect(within(pop).queryByText(/^workspacePages.trash.confirmPurge/)).toBeNull();
  expect(request).not.toHaveBeenCalledWith('purgeTrash', expect.anything());
  fireEvent.keyDown(pop, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'workspacePages.trash.title' })).toBeNull());
  expect(document.activeElement).toBe(opener);
});

test.each([
  ['Plus refuses a parent whose earlier-trashed children are still in the trash: the sentence says why and what to do next',
    Object.assign(new Error('page_has_children'), { code: 'CONFLICT', status: 409 }), 'workspacePages.pages.purgeHasChildren'],
  ['any other refusal keeps the general sentence',
    Object.assign(new Error('other_reason'), { code: 'CONFLICT', status: 409 }), 'workspacePages.actions.failed'],
])('permanent delete from the trash list: %s', async (_name, refusal, text) => {
  const { store, request } = host();
  const notify = vi.fn();
  const answer = request.getMockImplementation()!;
  request.mockImplementation(async (operation: string, input: Record<string, unknown> = {}) => {
    if (operation === 'purgeTrash') throw refusal;
    return answer(operation, input);
  });
  render(<PageTree store={store} path={[]} open={() => {}} onDelete={() => {}} notify={notify} />);
  await act(async () => { await store.loadTree(); });
  fireEvent.click(screen.getByRole('button', { name: 'workspacePages.trash.title' }));
  const entry = (await screen.findByText('古いメモ')).closest('.wp-trash-item') as HTMLElement;
  fireEvent.click(within(entry).getByRole('button', { name: /^workspacePages.trash.purgeNamed/ }));
  const confirm = screen.getByRole('dialog', { name: 'workspacePages.trash.title' });
  fireEvent.click(within(confirm).getByRole('button', { name: 'workspacePages.actions.deletePermanently' }));
  await waitFor(() => expect(notify).toHaveBeenCalledWith(text));
  expect(screen.getByText('古いメモ')).toBeTruthy();
});

test('trash reads only the current location', async () => {
  const { request } = host();
  const store = createPagesStore({ request, places: true } as unknown as WorkspaceClient, async () => ({ current: { kind: 'this-pc' } }));
  request.mockImplementation(async (operation: string, input: Record<string, unknown> = {}) => {
    if (operation === 'capabilities') return {};
    if (operation === 'listPages') return [page('a', '企画')];
    if (operation === 'listTrash') {
      if (input.place === 'plus') throw new Error('unsupported');
      return [{ deletionId: 'del-pc', pageId: 'z', title: '古いメモ', kind: 'page', parentId: null, position: 0, pageIds: ['z'], deletedAt: '2026-01-01' }];
    }
    throw new Error(`unexpected ${operation}`);
  });
  render(<PageTree store={store} path={[]} open={() => {}} onDelete={() => {}} />);
  await act(async () => { await store.loadTree(); });
  fireEvent.click(screen.getByRole('button', { name: 'workspacePages.trash.title' }));
  expect(await screen.findByText('古いメモ')).toBeTruthy();
  expect(request.mock.calls.filter(([op]) => op === 'listTrash').map(([, input]) => (input as { place?: string }).place)).toEqual(['pc']);
});

test('choosing a hit inside the body goes to that paragraph and leaves the title alone; a title hit focuses the title', async () => {
  const { store, request } = host();
  await store.loadTree();
  const open = vi.fn();
  request.mockImplementation(async (operation: string) => operation === 'search'
    ? [{ pageId: 'b', blockId: 'blk-1', title: '議事録', text: '段落の文', source: 'body' }] : []);
  render(<SearchPalette store={store} open={open} onClose={() => {}} />);
  const input = screen.getByRole('searchbox');
  fireEvent.change(input, { target: { value: '段' } });
  await screen.findByRole('option');
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(open).toHaveBeenCalledWith(['b', 'blk-1']);
  expect(store.getState().focusTitle).toBeUndefined();
});

test('a search candidate shows the title with its location beside it in small text; the second line is only the matched body line', async () => {
  const { store, request } = host();
  await store.loadTree();
  request.mockImplementation(async (operation: string, input: Record<string, unknown> = {}) => operation === 'search'
    ? [{ pageId: 'b', blockId: 'blk-1', title: '議事録', text: '段落の文', source: 'body' },
      { pageId: 'a', title: '企画', text: '企画', source: 'title' }] : []);
  render(<SearchPalette store={store} open={() => {}} onClose={() => {}} />);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '段' } });
  const options = await screen.findAllByRole('option');
  expect(options).toHaveLength(2);
  const [body, title] = options;
  expect(body.querySelector('.wp-search-hit-title strong')?.textContent).toBe('議事録');
  expect(body.querySelector('.wp-search-hit-line')?.textContent).toBe('段落の文');
  expect(title.querySelector('.wp-search-hit-title strong')?.textContent).toBe('企画');
  expect(title.querySelector('.wp-search-hit-line')).toBeNull();
});

test('the matched words in the body line are bold, found the way the search finds them (letter case ignored, width kept), and a far match stays in view', async () => {
  const { store, request } = host();
  await store.loadTree();
  const line = (text: string) => [{ pageId: 'b', blockId: 'blk-1', title: '議事録', text, source: 'body' }];
  const marks = async (query: string, text: string) => {
    request.mockImplementation(async (operation: string) => operation === 'search' ? line(text) : []);
    render(<SearchPalette store={store} open={() => {}} onClose={() => {}} />);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: query } });
    const hit = (await screen.findByRole('option')).querySelector('.wp-search-hit-line')!;
    const found = { text: hit.textContent, marked: [...hit.querySelectorAll('mark')].map(mark => mark.textContent) };
    cleanup();
    return found;
  };
  expect(await marks('公開', '公開に向けて、やることをまとめる。')).toEqual({ text: '公開に向けて、やることをまとめる。', marked: ['公開'] });
  expect(await marks('abc', 'the ABC plan')).toEqual({ text: 'the ABC plan', marked: ['ABC'] });          // 大文字小文字は区別しない
  expect(await marks('ａｂｃ', 'the abc plan')).toEqual({ text: 'the abc plan', marked: [] });            // 全角半角は今の検索と同じく区別する
  expect(await marks('a.c', 'abc a.c')).toEqual({ text: 'abc a.c', marked: ['a.c'] });                   // 記号は文字のまま比べる
  const far = await marks('決定', '0123456789012345678901234567890 の議題で決定した');
  expect(far.marked).toEqual(['決定']);
  expect(far.text?.startsWith('…')).toBe(true);
});

test('a database shown under its default name in the tree is found by part of that name, and its hit looks like the others with the table icon', async () => {
  const { store, request } = host();
  const database = { ...page('db', '', 'a', 0), kind: 'database' as const };
  request.mockImplementation(async (operation: string) => {
    if (operation === 'capabilities') return {};
    if (operation === 'listPages') return [page('a', '企画', null, 0), database];
    // 題が空のままなので、置き場所の検索の答えには入らない（PC・Plus とも）
    if (operation === 'search') return [];
    throw new Error(`unexpected ${operation}`);
  });
  await store.loadTree();
  const open = vi.fn();
  render(<SearchPalette store={store} open={open} onClose={() => {}} />);
  const input = screen.getByRole('searchbox');
  fireEvent.change(input, { target: { value: 'データ' } });
  const option = await screen.findByRole('option', { name: /新規データベース/ });
  expect(option.className).toContain('wp-search-hit');
  expect(option.querySelector('.wp-search-hit-title strong')?.textContent).toBe('新規データベース');
  expect(option.querySelector('.wp-search-hit-title small')?.textContent).toBe('企画');
  expect(option.querySelector('.wp-search-hit-line')).toBeNull();
  expect(option.querySelector('.wp-icon path')?.getAttribute('d')).toMatch(/^M3 5h18v14H3z/);
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(open).toHaveBeenCalledWith(['db']);
  expect(store.getState().focusTitle).toBe('db');
});

test('a row page is found by its title even where the place search leaves rows out, and its hit shows the path to its database', async () => {
  const { store, request } = host();
  const database = { ...page('db', '見積', 'a', 0), kind: 'database' as const };
  const row = { ...page('r', '見積A', 'db', 0), kind: 'row' as const };
  request.mockImplementation(async (operation: string) => {
    if (operation === 'capabilities') return {};
    if (operation === 'listPages') return [page('a', '企画', null, 0), database, row];
    if (operation === 'search') return [];
    throw new Error(`unexpected ${operation}`);
  });
  await store.loadTree();
  const open = vi.fn();
  render(<SearchPalette store={store} open={open} onClose={() => {}} />);
  const input = screen.getByRole('searchbox');
  fireEvent.change(input, { target: { value: '見積A' } });
  const option = await screen.findByRole('option', { name: /見積A/ });
  expect(option.querySelector('.wp-search-hit-title strong')?.textContent).toBe('見積A');
  expect(option.querySelector('.wp-search-hit-title small')?.textContent).toBe('企画 / 見積');
  expect(option.querySelector('.wp-search-hit-line')).toBeNull();
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(open).toHaveBeenCalledWith(['r']);
});

test('a hit that the place search already returns is not listed twice when its name also matches', async () => {
  const { store } = host();
  await store.loadTree();
  render(<SearchPalette store={store} open={() => {}} onClose={() => {}} />);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '議事録' } });
  const options = await screen.findAllByRole('option');
  expect(options).toHaveLength(1);
  expect(options[0].querySelector('.wp-search-hit-title strong')?.textContent).toBe('議事録');
});

test('search reads only the current location', async () => {
  const { request } = host();
  const store = createPagesStore({ request, places: true } as unknown as WorkspaceClient, async () => ({ current: { kind: 'plus' } }));
  await store.loadTree();
  request.mockImplementation(async (operation: string, input: Record<string, unknown> = {}) => operation === 'search'
    ? (input.place === 'plus' ? [{ pageId: 'b', blockId: 'blk-1', title: '議事録', text: '段落の文', source: 'body' }] : []) : []);
  render(<SearchPalette store={store} open={() => {}} onClose={() => {}} />);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '段落' } });
  await screen.findByRole('option');
  expect(screen.getAllByRole('option')).toHaveLength(1);
  expect(request.mock.calls.filter(call => call[0] === 'search').map(call => (call[1] as { place?: string }).place).sort()).toEqual(['plus']);
});

test('a page link is the Plus app address with the workspace for a Plus page, and this window address for a page on this PC', () => {
  const here = { origin: 'http://127.0.0.1:4000', pathname: '/' };
  expect(pageLink({ id: 'p1', place: 'pc' }, 'ws-1', here)).toBe('http://127.0.0.1:4000/#pleiad/pages/p1');
  expect(pageLink({ id: 'p1', place: 'plus' }, 'ws-1', here)).toMatch(/\?workspace=ws-1#pleiad\/pages\/p1$/);
  expect(pageLink({ id: 'p1', place: 'pc' }, 'ws-1', here)).not.toMatch(/token|reason/);
});
