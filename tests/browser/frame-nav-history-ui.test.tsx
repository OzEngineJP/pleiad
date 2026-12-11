// @vitest-environment jsdom
// 画面の戻る・進む・履歴の部品（web/ui/frame/NavHistory.tsx）。記録（web/frame-nav-history.mjs）の状態から描き、
// 一覧は共通の Popover、狭い画面の ‹ の長押しで出るシートも同じ Popover に載る。キーで選べて、閉じたら開いたボタンへフォーカスが戻る。
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createFrameNavHistory } from '../../web/frame-nav-history.mjs';
import { MobileBack, NavHistoryOverlays } from '../../web/ui/frame/NavHistory';
import { provideNavHistory, type NavHistoryStore } from '../../web/ui/frame/nav-history-hub';

vi.mock('../../web/i18n.mjs', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  t: (key: string) => key,
}));

let nav: (NavHistoryStore & { dispose(): void; writeHash(hash: string): void; noteRoute(route: unknown): void }) | null = null;

type Describe = (route: { area: string; path: string[] }) => { kind: string; title?: string };

function start(desktop: boolean, describeRoute: Describe = route => ({ kind: 'chat', title: route.path[0] ?? 'home' })) {
  nav = createFrameNavHistory({ plusBrowser: null, desktop, navigate: vi.fn(async () => undefined), describeRoute }) as never;
  provideNavHistory(nav);
  for (const id of ['s1', 's2']) {
    act(() => {
      nav!.writeHash(`#pleiad/chats/${id}`);
      nav!.noteRoute({ area: 'chats', path: [id] });
    });
  }
}

beforeEach(() => { localStorage.clear(); history.replaceState(null, '', '#pleiad/chats'); });
afterEach(() => { cleanup(); provideNavHistory(null); nav?.dispose(); nav = null; });

test('the desktop strip follows the record and the history list is chosen with the keyboard', () => {
  start(true);
  render(<NavHistoryOverlays />);
  const back = screen.getByRole('button', { name: 'app.nav.back' });
  expect(back.getAttribute('aria-disabled')).toBe('false');
  expect(screen.getByRole('button', { name: 'app.nav.forward' }).getAttribute('aria-disabled')).toBe('true');
  const list = screen.getByRole('button', { name: 'app.nav.history' });
  list.focus();
  fireEvent.keyDown(list, { key: 'ArrowDown' });
  const menu = screen.getByRole('menu', { name: 'app.nav.history' });
  expect(menu.classList.contains('shared-popover')).toBe(true);
  expect(list.getAttribute('aria-expanded')).toBe('true');
  const rows = screen.getAllByRole('menuitem');
  expect(rows.map(row => row.dataset.hash)).toEqual(['#pleiad/chats/s2', '#pleiad/chats/s1']);
  expect(rows[0].getAttribute('aria-current')).toBe('page');
  // 開くと、今の場所の次（1 つ前の場所）の行にフォーカスが来る。上下で端から反対の端へ回る
  expect(document.activeElement).toBe(rows[1]);
  fireEvent.keyDown(rows[1], { key: 'ArrowDown' });
  expect(document.activeElement).toBe(rows[0]);
  fireEvent.keyDown(rows[0], { key: 'End' });
  expect(document.activeElement).toBe(rows[1]);
  fireEvent.keyDown(rows[1], { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();
  expect(document.activeElement).toBe(list);
  expect(list.getAttribute('aria-expanded')).toBe('false');
});

test('choosing a row moves there through the record and closes the list', () => {
  start(true);
  render(<NavHistoryOverlays />);
  fireEvent.click(screen.getByRole('button', { name: 'app.nav.history' }));
  fireEvent.click(screen.getAllByRole('menuitem')[1]);
  expect(screen.queryByRole('menu')).toBeNull();
});

test('the narrow back button opens the history sheet on a long press and takes the focus back on close', () => {
  start(false);
  render(<><NavHistoryOverlays /><header className="top"><MobileBack /></header></>);
  expect(screen.queryByRole('button', { name: 'app.nav.forward' })).toBeNull();
  const back = screen.getByRole('button', { name: 'app.nav.back' });
  expect(back.hidden).toBe(false);
  fireEvent.contextMenu(back);
  const sheet = screen.getByRole('menu', { name: 'app.nav.history' });
  expect(sheet.classList.contains('fnh-sheet')).toBe(true);
  expect(sheet.querySelector('.sheet-grab')).toBeTruthy();
  expect(document.activeElement).toBe(screen.getAllByRole('menuitem')[1]);
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();
  expect(document.activeElement).toBe(back);
});

test('the sheet reads the title of the current place again when it was drawn after the place opened', async () => {
  // 題は描き終わるまで読めない（ページの読み込みが遅い）
  const drawn = new Map<string, string>();
  start(false, route => ({ kind: 'page', title: drawn.get(route.path[0]) }));
  await act(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  render(<><NavHistoryOverlays /><header className="top"><MobileBack /></header></>);
  drawn.set('s2', '遅れて出た題');
  fireEvent.contextMenu(screen.getByRole('button', { name: 'app.nav.back' }));
  const titles = nav!.getSnapshot().groups.flatMap(group => group.rows).map(row => [row.hash, row.title]);
  // 今の場所（s2）は開いた時の読み直しで本当の題に、まだ描かれていない場所は種類の名前のまま
  expect(titles).toEqual([['#pleiad/chats/s2', '遅れて出た題'], ['#pleiad/chats/s1', 'app.nav.kind.page']]);
  expect(screen.getAllByRole('menuitem')[0].textContent).toContain('遅れて出た題');
});
