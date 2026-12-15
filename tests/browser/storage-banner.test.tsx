// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { PageEditor } from '../../web/ui/workspace-pages/editor/PageEditor';
import { createPagesStore } from '../../web/ui/workspace-pages/pages-store';
import type { PageDocument } from '../../web/ui/workspace-pages/model';
import type { WorkspaceClient } from '../../web/ui/workspace-pages/workspace-client';
import { bannerFor, readDismissed, rememberDismissed, settleDismissed, type StorageUsage } from '../../web/ui/storage/banner-model';
import { createStorageOpener } from '../../web/ui/storage/open-storage';
import { formatStorageSize } from '../../web/ui/storage/size';
import { setPersonalAccess } from '../../web/plus-personal-access.mjs';
import { PersonalBanner, StorageBanner, StorageFullAttachment } from '../../web/ui/storage/StorageBanner';
import { createStorageUsageStore } from '../../web/ui/storage/usage-store';

// 辞書はブラウザーの組み立てが読む。ここでは、キーと渡した値が文の代わり
vi.mock('../../web/i18n.mjs', () => ({
  fmt: { dateTime: () => 'Jan 11' },
  t: (key: string, params?: Record<string, unknown>) => params ? `${key}|${Object.entries(params).map(([name, value]) => `${name}=${value}`).join(',')}` : key,
}));
vi.hoisted(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
});

beforeEach(() => { vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

test('only the personal owner sees the deadline, with no export restriction during payment retry', () => {
  const tenant = { id: 'personal', kind: 'personal', own: true, role: 'owner' };
  const account = { personalAccess: { mode: 'read_only', reason: 'ended', readOnlyUntil: '2027-01-11' } };
  try {
    setPersonalAccess({ account, tenant });
    const view = render(<PersonalBanner />);
    expect(screen.getByRole('status').textContent).toContain('plusEntrance.grace|date=Jan 11');
    expect(screen.getByRole('button', { name: 'plusEntrance.export' })).toBeTruthy();
    account.personalAccess.reason = 'payment_failed';
    setPersonalAccess({ account, tenant });
    view.rerender(<PersonalBanner />);
    expect(screen.getByRole('status').hasAttribute('data-hot')).toBe(true);
    expect(screen.getByRole('button', { name: 'plusEntrance.updatePayment' })).toBeTruthy();
    account.personalAccess.mode = 'active';
    setPersonalAccess({ account, tenant });
    view.rerender(<PersonalBanner />);
    expect(screen.getByRole('status').textContent).toContain('plusEntrance.paymentWarning');
    expect(screen.queryByRole('button', { name: 'plusEntrance.export' })).toBeNull();
    setPersonalAccess({ account, tenant: { ...tenant, kind: 'organization', own: false } });
    view.rerender(<PersonalBanner />);
    expect(screen.queryByRole('status')).toBeNull();
  } finally {
    setPersonalAccess({ account: {}, tenant });
  }
});

const GB = 1e9;
/** Plus が答える使用量。used / limit から段（warningPercent）を決める */
function usage(used: number, limit = 10 * GB, extra: Partial<StorageUsage> = {}): StorageUsage {
  const percent = Math.floor(used / limit * 100);
  return {
    usedBytes: used, limitBytes: limit, remainingBytes: Math.max(0, limit - used), filesBytes: used, hostsBytes: null, hostsKnown: false,
    warningPercent: percent >= 100 ? 100 : percent >= 95 ? 95 : percent >= 80 ? 80 : 0, canAddCapacity: false, ...extra,
  };
}

/** 使用量だけを答える client。読んだ操作の名前を calls に残す（重い一覧を読まないことの確かめ） */
function clientOf(answer: () => StorageUsage | Promise<StorageUsage>, tenant = 'tenant-a') {
  const calls: string[] = [];
  const request = vi.fn(async (operation: string) => {
    calls.push(operation);
    if (operation === 'storageUsage') return answer();
    throw new Error('unexpected ' + operation);
  });
  const client = {
    request,
    workspaces: { getState: () => ({ current: tenant }), scope: { subscribe: () => () => {}, getSnapshot: () => 0 } },
    scope: { subscribe: () => () => {}, getSnapshot: () => 0 },
  } as unknown as WorkspaceClient;
  return { client, calls, request };
}

const memory = () => {
  const map = new Map<string, string>();
  return { map, getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => { map.set(key, value); }, removeItem: (key: string) => { map.delete(key); } };
};

test('sizes are decimal (1 GB = 1000 MB) and keep one digit only where it helps', () => {
  expect(formatStorageSize(1 * GB)).toBe('1 GB');
  expect(formatStorageSize(4.2 * GB)).toBe('4.2 GB');
  expect(formatStorageSize(12 * GB)).toBe('12 GB');
  expect(formatStorageSize(999.5e6)).toBe('1 GB');
  expect(formatStorageSize(512e6)).toBe('512 MB');
  expect(formatStorageSize(99.4e6)).toBe('99.4 MB');
  expect(formatStorageSize(0.5e6)).toBe('0.5 MB');
  expect(formatStorageSize(50e3)).toBe('50 KB');
  expect(formatStorageSize(0)).toBe('0 KB');
  expect(formatStorageSize(-5)).toBe('0 KB');
});

test('the banner shows only above 80%, steps 80 → 95 → 100 and cannot be dismissed at 100', () => {
  expect(bannerFor(undefined, 0)).toBeUndefined();
  expect(bannerFor(usage(7.9 * GB), 0)).toBeUndefined();
  expect(bannerFor(usage(8 * GB), 0)).toMatchObject({ level: 80, percent: 80, used: '8 GB', limit: '10 GB', dismissible: true });
  // N は切り捨て（94.9% は 94 でなく 80 の段の文、89.99% は 89）
  expect(bannerFor(usage(8.999 * GB), 0)).toMatchObject({ level: 80, percent: 89 });
  expect(bannerFor(usage(9.5 * GB), 0)).toMatchObject({ level: 95, remaining: '500 MB', dismissible: true });
  expect(bannerFor(usage(10 * GB), 0)).toMatchObject({ level: 100, dismissible: false });
  // 閉じた段までは出し直さない。段が上がったら出す。100% は閉じていても出す
  expect(bannerFor(usage(8 * GB), 80)).toBeUndefined();
  expect(bannerFor(usage(9.5 * GB), 80)).toMatchObject({ level: 95 });
  expect(bannerFor(usage(9.5 * GB), 95)).toBeUndefined();
  expect(bannerFor(usage(10 * GB), 95)).toMatchObject({ level: 100 });
  expect(bannerFor(usage(10 * GB), 100)).toMatchObject({ level: 100 });
});

test('"容量を追加" stays hidden by default, and shows only when the switch is on and Plus says the tenant can add capacity', () => {
  const can = usage(9.5 * GB, 10 * GB, { canAddCapacity: true });
  expect(bannerFor(can, 0)?.addCapacity).toBe(false);
  expect(bannerFor(can, 0, { showAddCapacity: true })?.addCapacity).toBe(true);
  expect(bannerFor(usage(9.5 * GB), 0, { showAddCapacity: true })?.addCapacity).toBe(false);
});

test('a dismissal is remembered per tenant, never for 100%, and forgotten when usage falls below 80%', () => {
  const store = memory();
  rememberDismissed('a', 80, store);
  expect(readDismissed('a', store)).toBe(80);
  expect(readDismissed('b', store)).toBe(0);
  rememberDismissed('a', 95, store);
  expect(readDismissed('a', store)).toBe(95);
  rememberDismissed('c', 100, store);
  expect(readDismissed('c', store)).toBe(0);
  settleDismissed('a', usage(9.5 * GB), store);
  expect(readDismissed('a', store)).toBe(95);
  settleDismissed('a', usage(7 * GB), store);
  expect(readDismissed('a', store)).toBe(0);
  // 入れ物が使えない端末でも落ちない
  const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); }, removeItem: () => { throw new Error('denied'); } };
  expect(() => rememberDismissed('a', 80, broken)).not.toThrow();
  expect(readDismissed('a', broken)).toBe(0);
});

test('the usage store reads only storageUsage, shares a read in flight, and shows nothing when the read fails', async () => {
  let answer: StorageUsage | Error = usage(8.5 * GB);
  const { client, calls } = clientOf(() => { if (answer instanceof Error) throw answer; return answer; });
  const store = createStorageUsageStore(client, memory());
  await Promise.all([store.refresh(), store.refresh()]);
  expect(calls).toEqual(['storageUsage']);
  expect(store.getSnapshot()).toMatchObject({ tenantId: 'tenant-a', dismissed: 0, usage: { warningPercent: 80 } });
  // 閉じる → 同じ段では出ない。段が上がれば出る。80% を下回れば覚えが消える
  store.dismiss(80);
  expect(bannerFor(store.getSnapshot().usage, store.getSnapshot().dismissed)).toBeUndefined();
  answer = usage(9.6 * GB);
  await store.refresh({ force: true });
  expect(bannerFor(store.getSnapshot().usage, store.getSnapshot().dismissed)).toMatchObject({ level: 95 });
  answer = usage(1 * GB);
  await store.refresh({ force: true });
  expect(store.getSnapshot().dismissed).toBe(0);
  // 100% は × で閉じられない
  answer = usage(10 * GB);
  await store.refresh({ force: true });
  store.dismiss(100);
  expect(bannerFor(store.getSnapshot().usage, store.getSnapshot().dismissed)).toMatchObject({ level: 100 });
  // 読めない（通信の失敗・ローカルの保存先など）ときは、前の値を残さず何も出さない
  answer = Object.assign(new Error('offline'), { code: 'NETWORK' });
  await store.refresh({ force: true });
  expect(store.getSnapshot().usage).toBeUndefined();
  expect(calls.every(call => call === 'storageUsage')).toBe(true);
});

test('the banner at 80% says the percentage and the sizes, opens the storage page of this tenant and is dismissed with ×', async () => {
  const { client } = clientOf(() => usage(8.5 * GB));
  const open = vi.fn();
  const view = render(<StorageBanner client={client} openStorage={open} />);
  const banner = await screen.findByRole('status');
  expect(banner.getAttribute('data-level')).toBe('80');
  expect(banner.textContent).toContain('storage.banner.percent|percent=85,limit=10 GB,used=8.5 GB');
  expect(banner.getAttribute('data-hot')).toBeNull();
  expect(screen.queryByText('storage.banner.addCapacity')).toBeNull();
  fireEvent.click(screen.getByText('storage.banner.manage'));
  expect(open).toHaveBeenCalledWith('tenant-a');
  fireEvent.click(screen.getByLabelText('storage.banner.dismiss'));
  expect(view.container.querySelector('.sb-banner')).toBeNull();
  // この端末に、テナントごとに覚える
  expect(localStorage.getItem('pleiad.storageBanner.dismissed.tenant-a')).toBe('80');
  view.unmount();
  const again = render(<StorageBanner client={clientOf(() => usage(8.6 * GB)).client} openStorage={open} />);
  await act(async () => { await Promise.resolve(); });
  await waitFor(() => expect(again.container.querySelector('.sb-banner')).toBeNull());
});

test('the banner at 95% says what is left and is hot; at 100% the manage button is the main one and there is no ×', async () => {
  const warn = render(<StorageBanner client={clientOf(() => usage(9.6 * GB), 'tenant-warn').client} openStorage={() => {}} />);
  const banner = await warn.findByRole('status');
  expect(banner.getAttribute('data-level')).toBe('95');
  expect(banner.getAttribute('data-hot')).toBe('true');
  expect(banner.textContent).toContain('storage.banner.almostFull|remaining=400 MB');
  expect(warn.queryByLabelText('storage.banner.dismiss')).not.toBeNull();
  warn.unmount();
  const full = render(<StorageBanner client={clientOf(() => usage(10 * GB, 10 * GB, { canAddCapacity: true }), 'tenant-full').client} openStorage={() => {}} />);
  const closed = await full.findByRole('status');
  expect(closed.getAttribute('data-level')).toBe('100');
  expect(closed.textContent).toContain('storage.banner.full');
  expect(full.queryByLabelText('storage.banner.dismiss')).toBeNull();
  expect(full.getByText('storage.banner.manage').getAttribute('data-primary')).toBe('true');
  // canAddCapacity でも、出す切り替えが既定の false なので「容量を追加」は出ない
  expect(full.queryByText('storage.banner.addCapacity')).toBeNull();
});

test('a failed read shows no banner and no error, and a disabled banner does not even read', async () => {
  const failing = clientOf(() => { throw new Error('offline'); });
  const view = render(<StorageBanner client={failing.client} openStorage={() => {}} />);
  await waitFor(() => expect(failing.request).toHaveBeenCalledTimes(1));
  await act(async () => { await Promise.resolve(); });
  expect(view.container.innerHTML).toBe('');
  const off = clientOf(() => usage(10 * GB), 'tenant-off');
  const hidden = render(<StorageBanner client={off.client} enabled={false} openStorage={() => {}} />);
  await act(async () => { await Promise.resolve(); });
  expect(off.request).not.toHaveBeenCalled();
  expect(hidden.container.innerHTML).toBe('');
});

test('the storage page opens through the Plus settings opener with the tenant, falls back to a link, and says so when it fails', async () => {
  const open = vi.fn(async () => {});
  const notify = vi.fn();
  createStorageOpener({ getState: () => ({ frame: { plusSections: open } }) }, notify)('tenant-a');
  expect(open).toHaveBeenCalledWith('storage', undefined, 'tenant-a');
  // テナントが分からない（空）ときは渡さない
  createStorageOpener({ getState: () => ({ frame: { plusSections: open } }) }, notify)('');
  expect(open).toHaveBeenLastCalledWith('storage', undefined, undefined);
  const failing = vi.fn(async () => { throw new Error('no'); });
  createStorageOpener({ getState: () => ({ frame: { plusSections: failing } }) }, notify)('tenant-a');
  await waitFor(() => expect(notify).toHaveBeenCalledWith('app.frame.plusSettingUnavailable'));
});

test('the attachment that Plus refused for storage names the file, the reason and the way to manage storage', () => {
  const open = vi.fn();
  render(<StorageFullAttachment name="design.pdf" openStorage={open} />);
  const row = screen.getByRole('alert');
  expect(row.textContent).toContain('design.pdf');
  expect(row.textContent).toContain('storage.attachFailed.full');
  fireEvent.click(screen.getByText('storage.attachFailed.manage'));
  expect(open).toHaveBeenCalledTimes(1);
});

// ---- ページの画面（PageEditor）の中 ----

const page = { id: 'p1', parentId: null, position: 0, title: 'Page', kind: 'page', inline: false, generation: 1, revision: 1,
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' };

function mountEditor({ attachment, level = usage(1 * GB), readOnly = false }: { attachment: () => Promise<unknown>; level?: StorageUsage; readOnly?: boolean }) {
  const doc = { ...page, blocks: [] } as unknown as PageDocument;
  const calls: string[] = [];
  const request = vi.fn(async (operation: string) => {
    calls.push(operation);
    if (operation === 'capabilities') return {};
    if (operation === 'getPage') return doc;
    if (operation === 'listPages') return [page];
    if (operation === 'listComments') return [];
    if (operation === 'editBlocks') return { page, results: [] };
    if (operation === 'addAttachment') return attachment();
    if (operation === 'storageUsage') return level;
    throw new Error('unexpected ' + operation);
  });
  const client = {
    readOnly, request,
    workspaces: { getState: () => ({ current: 'tenant-page' }), scope: { subscribe: () => () => {}, getSnapshot: () => 0 } },
    scope: { subscribe: () => () => {}, getSnapshot: () => 0 },
  } as unknown as WorkspaceClient;
  const store = createPagesStore(client);
  const open = vi.fn();
  const view = render(<PageEditor store={store} doc={doc} options={{ storage: { client, open } }} open={() => {}} renderRowPage={() => null} />);
  return { ...view, calls, open, request };
}

async function chooseFile(view: ReturnType<typeof mountEditor>, file: File) {
  fireEvent.click(view.getByLabelText('workspacePages.editor.addBlock'));
  fireEvent.click(await view.findByText('workspacePages.editor.file'));
  const input = view.container.querySelector<HTMLInputElement>('input[type="file"]')!;
  // jsdom の File には arrayBuffer() が無い（画面は送る前に読む）
  Object.defineProperty(file, 'arrayBuffer', { configurable: true, value: async () => new TextEncoder().encode('x').buffer });
  Object.defineProperty(input, 'files', { configurable: true, value: [file] });
  fireEvent.change(input);
}

test('the page screen shows the storage banner under the header, and reads usage when it opens', async () => {
  const view = mountEditor({ attachment: async () => ({ id: 'x' }), level: usage(9.6 * GB) });
  await waitFor(() => expect(view.container.querySelector('.sb-banner[data-level="95"]')).not.toBeNull());
  const editor = view.container.querySelector('.wp-editor')!;
  const children = [...editor.children].map(element => element.className);
  expect(children.indexOf('wp-top')).toBeLessThan(children.findIndex(name => name.includes('sb-wrap')));
  expect(children.findIndex(name => name.includes('sb-wrap'))).toBeLessThan(children.indexOf('wp-scroll'));
  expect(view.calls.filter(call => call === 'storageUsage')).toHaveLength(1);
});

test('an attachment Plus refuses for storage shows the file name, the reason and "ストレージを管理" in its place, not the generic failure', async () => {
  const full = Object.assign(new Error('workspace_storage_limit'), { code: 'QUOTA_EXCEEDED' });
  const view = mountEditor({ attachment: async () => { throw full; } });
  await chooseFile(view, new File(['x'], 'big-design.pdf', { type: 'application/pdf' }));
  const row = await view.findByText('storage.attachFailed.full', { exact: false });
  expect(row.closest('.sb-att')?.textContent).toContain('big-design.pdf');
  expect(view.container.querySelector('.wp-error')).toBeNull();
  fireEvent.click(view.getByText('storage.attachFailed.manage'));
  expect(view.open).toHaveBeenCalledWith('tenant-page');
  // 断られたあとも使用量を読み直す（帯の段が上がる）
  await waitFor(() => expect(view.calls.filter(call => call === 'storageUsage').length).toBeGreaterThanOrEqual(2));
});

// ---- 添付を消す・元に戻す ----

type Notified = { text: string; action?: { label: string; onClick: () => void }; options?: { ms?: number } };

/** 画像ブロックのあるページ。editBlocks の delete / insert を本物の動きで受け、getPage は今の本文を返す */
async function mountWithImage({ trash = true, deleteAnswer, restore, duplicate = false }: {
  trash?: boolean; deleteAnswer?: () => unknown; restore?: () => Promise<unknown>;
  /** b2 の複製（同じ添付を指す b4）を末尾に足す。数えるのは Plus なので、答えは deleteAnswer が決める */
  duplicate?: boolean;
}) {
  const blocks: Array<Record<string, any>> = [
    { type: 'paragraph', attrs: { blockId: 'b1' }, content: [{ type: 'text', text: 'before' }] },
    { type: 'image', attrs: { blockId: 'b2', attachmentId: 'att-1', name: 'a.png' }, content: [] },
    { type: 'paragraph', attrs: { blockId: 'b3' }, content: [{ type: 'text', text: 'after' }] },
    ...(duplicate ? [{ type: 'image', attrs: { blockId: 'b4', attachmentId: 'att-1', name: 'a.png' }, content: [] }] : []),
  ];
  const calls: Array<[string, any]> = [];
  const request = vi.fn(async (operation: string, input?: any) => {
    calls.push([operation, input]);
    if (operation === 'capabilities') return trash ? { attachmentTrash: true } : {};
    if (operation === 'getPage') return { ...page, blocks: blocks.map(block => ({ ...block })) };
    if (operation === 'listPages') return [page];
    if (operation === 'listComments') return [];
    if (operation === 'getAttachment') throw new Error('not here');
    if (operation === 'storageUsage') return usage(1 * GB);
    if (operation === 'deleteAttachment') return deleteAnswer ? deleteAnswer() : {};
    if (operation === 'restoreAttachment') return restore ? restore() : { restored: 1 };
    if (operation === 'editBlocks') {
      for (const edit of input.edits) {
        if (edit.type === 'delete') blocks.splice(blocks.findIndex(block => block.attrs.blockId === edit.blockId), 1);
        if (edit.type === 'insert') blocks.splice(edit.at, 0, edit.block);
      }
      return { page, results: [] };
    }
    throw new Error('unexpected ' + operation);
  });
  const client = {
    readOnly: false, request,
    workspaces: { getState: () => ({ current: 'tenant-page' }), scope: { subscribe: () => () => {}, getSnapshot: () => 0 } },
    scope: { subscribe: () => () => {}, getSnapshot: () => 0 },
  } as unknown as WorkspaceClient;
  const store = createPagesStore(client);
  await store.openPage('p1');
  const notified: Notified[] = [];
  const notify = (text: string, action?: Notified['action'], options?: Notified['options']) => { notified.push({ text, action, options }); };
  const Screen = () => {
    const doc = useSyncExternalStore(store.subscribe, () => store.getState().docs.p1);
    return <PageEditor store={store} doc={doc} options={{ storage: { client, open: () => {} }, notify }} open={() => {}} renderRowPage={() => null} />;
  };
  const view = render(<Screen />);
  const order = () => [...view.container.querySelectorAll('.wp-block')].map(node => node.getAttribute('data-wp-block'));
  return { ...view, blocks, calls, notified, order };
}

test('"ファイルを削除" is in the block menu only on an image / file block, only when Plus has a trash, and removes the block with no confirmation', async () => {
  const view = await mountWithImage({});
  await waitFor(() => expect(view.order()).toEqual(['b1', 'b2', 'b3']));
  fireEvent.click(view.container.querySelector<HTMLElement>('[data-wp-block="b1"] .wp-block-handle')!);
  await view.findByRole('dialog');
  expect(view.queryByText('storage.attachment.delete')).toBeNull();
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  fireEvent.click(view.container.querySelector<HTMLElement>('[data-wp-block="b2"] .wp-block-handle')!);
  const entry = await view.findByText('storage.attachment.delete');
  fireEvent.click(entry);
  await waitFor(() => expect(view.order()).toEqual(['b1', 'b3']));
  expect(view.calls.filter(([operation]) => operation === 'deleteAttachment')).toEqual([['deleteAttachment', { id: 'att-1', pageId: 'p1' }]]);
  await waitFor(() => expect(view.notified).toHaveLength(1));
  expect(view.notified[0].text).toBe('storage.attachment.trashed');
  expect(view.notified[0].action?.label).toBe('storage.attachment.undo');
  expect(view.notified[0].options?.ms).toBe(6000);
  // 消したあと・戻したあとに、使用量を読み直す
  await waitFor(() => expect(view.calls.filter(([operation]) => operation === 'storageUsage').length).toBeGreaterThanOrEqual(2));
});

test('the entry is not shown without the trash switch (local store / older Plus) nor on a read-only page', async () => {
  const view = await mountWithImage({ trash: false });
  await waitFor(() => expect(view.order()).toEqual(['b1', 'b2', 'b3']));
  fireEvent.click(view.container.querySelector<HTMLElement>('[data-wp-block="b2"] .wp-block-handle')!);
  await view.findByRole('dialog');
  expect(view.queryByText('storage.attachment.delete')).toBeNull();
  expect(view.queryByText('workspacePages.actions.delete')).not.toBeNull();
});

test('"元に戻す" restores the attachment first, then puts the block back in its original place and reads usage again', async () => {
  const view = await mountWithImage({});
  await waitFor(() => expect(view.order()).toEqual(['b1', 'b2', 'b3']));
  fireEvent.click(view.container.querySelector<HTMLElement>('[data-wp-block="b2"] .wp-block-handle')!);
  fireEvent.click(await view.findByText('storage.attachment.delete'));
  await waitFor(() => expect(view.notified).toHaveLength(1));
  const before = view.calls.filter(([operation]) => operation === 'storageUsage').length;
  view.notified[0].action!.onClick();
  await waitFor(() => expect(view.order()).toEqual(['b1', 'b2', 'b3']));
  const names = view.calls.map(([operation]) => operation);
  expect(view.calls.find(([operation]) => operation === 'restoreAttachment')![1]).toEqual({ ids: ['att-1'] });
  // 添付を戻してから、ブロックを戻す（ごみ箱の添付を指すブロックは Plus が受けない）
  const insertAt = names.map((name, index) => name === 'editBlocks' && view.calls[index][1].edits[0].type === 'insert' ? index : -1).filter(index => index >= 0).at(-1)!;
  expect(names.indexOf('restoreAttachment')).toBeLessThan(insertAt);
  expect(view.blocks[1].attrs.blockId).toBe('b2');
  await waitFor(() => expect(view.notified.at(-1)!.text).toBe('storage.attachment.restored'));
  expect(view.calls.filter(([operation]) => operation === 'storageUsage').length).toBeGreaterThan(before);
});

test('a restore Plus refuses for capacity (413) shows Plus\'s sentence and that the file is still in the trash, and does not bring the block back', async () => {
  const refused = Object.assign(new Error('workspace_storage_limit'), { code: 'QUOTA_EXCEEDED', status: 413, detail: 'Plus said: not enough space' });
  const view = await mountWithImage({ restore: async () => { throw refused; } });
  await waitFor(() => expect(view.order()).toEqual(['b1', 'b2', 'b3']));
  fireEvent.click(view.container.querySelector<HTMLElement>('[data-wp-block="b2"] .wp-block-handle')!);
  fireEvent.click(await view.findByText('storage.attachment.delete'));
  await waitFor(() => expect(view.notified).toHaveLength(1));
  view.notified[0].action!.onClick();
  await waitFor(() => expect(view.notified).toHaveLength(2));
  expect(view.notified[1].text).toBe('Plus said: not enough space storage.attachment.kept');
  expect(view.notified[1].options?.ms).toBe(6000);
  expect(view.notified[1].action?.label).toBe('storage.banner.manage');
  // ブロックは戻らない（ファイルはごみ箱に残る）
  expect(view.order()).toEqual(['b1', 'b3']);
  expect(view.calls.some(([operation, input]) => operation === 'editBlocks' && input.edits.some((edit: any) => edit.type === 'insert'))).toBe(false);
});

test('when Plus has no sentence for the 413, the notice falls back to the app\'s own "full" text', async () => {
  const refused = Object.assign(new Error('workspace_storage_limit'), { code: 'QUOTA_EXCEEDED', status: 413 });
  const view = await mountWithImage({ restore: async () => { throw refused; } });
  await waitFor(() => expect(view.order()).toEqual(['b1', 'b2', 'b3']));
  fireEvent.click(view.container.querySelector<HTMLElement>('[data-wp-block="b2"] .wp-block-handle')!);
  fireEvent.click(await view.findByText('storage.attachment.delete'));
  await waitFor(() => expect(view.notified).toHaveLength(1));
  view.notified[0].action!.onClick();
  await waitFor(() => expect(view.notified).toHaveLength(2));
  expect(view.notified[1].text).toBe('storage.attachment.full storage.attachment.kept');
});

test('a 200 answer with trashPurged adds how many old files were removed; 204 (no body), null and a broken body keep the plain sentence', async () => {
  const purged = await mountWithImage({ deleteAnswer: () => ({ trashPurged: { files: 3, bytes: 1234 } }) });
  await waitFor(() => expect(purged.order()).toEqual(['b1', 'b2', 'b3']));
  fireEvent.click(purged.container.querySelector<HTMLElement>('[data-wp-block="b2"] .wp-block-handle')!);
  fireEvent.click(await purged.findByText('storage.attachment.delete'));
  await waitFor(() => expect(purged.notified).toHaveLength(1));
  expect(purged.notified[0].text).toBe('storage.attachment.trashedPurged|files=3');
  cleanup();
  for (const answer of [null, undefined, {}, { trashPurged: { files: 0 } }, { trashPurged: { files: -1 } }, { trashPurged: { files: 'many' } }, 'text']) {
    const view = await mountWithImage({ deleteAnswer: () => answer });
    await waitFor(() => expect(view.order()).toEqual(['b1', 'b2', 'b3']));
    fireEvent.click(view.container.querySelector<HTMLElement>('[data-wp-block="b2"] .wp-block-handle')!);
    fireEvent.click(await view.findByText('storage.attachment.delete'));
    await waitFor(() => expect(view.notified).toHaveLength(1));
    expect(view.notified[0].text).toBe('storage.attachment.trashed');
    cleanup();
  }
});

test('when Plus refuses the delete, the block comes back where it was and the notice says the file was not moved', async () => {
  const view = await mountWithImage({ deleteAnswer: () => { throw Object.assign(new Error('forbidden'), { code: 'FORBIDDEN', status: 403 }); } });
  await waitFor(() => expect(view.order()).toEqual(['b1', 'b2', 'b3']));
  fireEvent.click(view.container.querySelector<HTMLElement>('[data-wp-block="b2"] .wp-block-handle')!);
  fireEvent.click(await view.findByText('storage.attachment.delete'));
  await waitFor(() => expect(view.notified).toHaveLength(1));
  expect(view.notified[0].text).toBe('storage.attachment.deleteFailed');
  expect(view.notified[0].action).toBeUndefined();
  await waitFor(() => expect(view.order()).toEqual(['b1', 'b2', 'b3']));
});

test('when Plus says another block still uses the file ({ trashed: false }), only the clicked block goes: the notice says the file stays, and "元に戻す" puts back that block alone', async () => {
  const view = await mountWithImage({ duplicate: true, deleteAnswer: () => ({ trashed: false }) });
  await waitFor(() => expect(view.order()).toEqual(['b1', 'b2', 'b3', 'b4']));
  fireEvent.click(view.container.querySelector<HTMLElement>('[data-wp-block="b2"] .wp-block-handle')!);
  fireEvent.click(await view.findByText('storage.attachment.delete'));
  await waitFor(() => expect(view.notified).toHaveLength(1));
  // 押したブロックだけが外れ、複製は残る（Plus へはそのブロックを外したことだけを伝える）
  expect(view.order()).toEqual(['b1', 'b3', 'b4']);
  expect(view.calls.filter(([operation]) => operation === 'deleteAttachment')).toEqual([['deleteAttachment', { id: 'att-1', pageId: 'p1' }]]);
  expect(view.notified[0].text).toBe('storage.attachment.blockRemovedKept');
  expect(view.notified[0].action?.label).toBe('storage.attachment.undo');
  expect(view.notified[0].options?.ms).toBe(6000);
  // 「元に戻す」は、そのブロックを元の位置へ戻すだけ（ファイルはごみ箱に入っていないので、戻す口は呼ばない）
  view.notified[0].action!.onClick();
  await waitFor(() => expect(view.order()).toEqual(['b1', 'b2', 'b3', 'b4']));
  await waitFor(() => expect(view.notified.at(-1)!.text).toBe('storage.attachment.blockRestored'));
  expect(view.calls.some(([operation]) => operation === 'restoreAttachment')).toBe(false);
  // ファイルは動かなかったので、使用量は読み直さない（最初の 1 回だけ）
  expect(view.calls.filter(([operation]) => operation === 'storageUsage')).toHaveLength(1);
});

test('the last block of a file that still has a copy elsewhere: the copy goes to the trash only with the last block, and its undo restores the file then the block', async () => {
  const answers = [{ trashed: false }, { trashed: true }];
  const view = await mountWithImage({ duplicate: true, deleteAnswer: () => answers.shift() });
  await waitFor(() => expect(view.order()).toEqual(['b1', 'b2', 'b3', 'b4']));
  fireEvent.click(view.container.querySelector<HTMLElement>('[data-wp-block="b2"] .wp-block-handle')!);
  fireEvent.click(await view.findByText('storage.attachment.delete'));
  await waitFor(() => expect(view.notified).toHaveLength(1));
  expect(view.notified[0].text).toBe('storage.attachment.blockRemovedKept');
  fireEvent.click(view.container.querySelector<HTMLElement>('[data-wp-block="b4"] .wp-block-handle')!);
  fireEvent.click(await view.findByText('storage.attachment.delete'));
  await waitFor(() => expect(view.notified).toHaveLength(2));
  expect(view.order()).toEqual(['b1', 'b3']);
  expect(view.notified[1].text).toBe('storage.attachment.trashed');
  view.notified[1].action!.onClick();
  await waitFor(() => expect(view.order()).toEqual(['b1', 'b3', 'b4']));
  expect(view.calls.find(([operation]) => operation === 'restoreAttachment')![1]).toEqual({ ids: ['att-1'] });
  await waitFor(() => expect(view.notified.at(-1)!.text).toBe('storage.attachment.restored'));
});

test('a file Plus does not know (404: already in the trash, or not readable): the block stays removed with a plain notice and no undo', async () => {
  const view = await mountWithImage({ deleteAnswer: () => { throw Object.assign(new Error('not found'), { code: 'NOT_FOUND', status: 404 }); } });
  await waitFor(() => expect(view.order()).toEqual(['b1', 'b2', 'b3']));
  fireEvent.click(view.container.querySelector<HTMLElement>('[data-wp-block="b2"] .wp-block-handle')!);
  fireEvent.click(await view.findByText('storage.attachment.delete'));
  await waitFor(() => expect(view.notified).toHaveLength(1));
  expect(view.notified[0].text).toBe('storage.attachment.blockRemoved');
  expect(view.notified[0].action).toBeUndefined();
  await waitFor(() => expect(view.order()).toEqual(['b1', 'b3']));
  expect(view.calls.some(([operation, input]) => operation === 'editBlocks' && input.edits.some((edit: any) => edit.type === 'insert'))).toBe(false);
});

test('any other attachment failure keeps the existing message and shows no storage row', async () => {
  const view = mountEditor({ attachment: async () => { throw Object.assign(new Error('offline'), { code: 'NETWORK' }); } });
  await chooseFile(view, new File(['x'], 'a.txt', { type: 'text/plain' }));
  await view.findByText('workspacePages.editor.fileSaveFailed', { exact: false });
  expect(view.calls).toContain('addAttachment');
  expect(view.container.querySelector('.sb-att')).toBeNull();
});
