// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createUiStore } from '../../web/ui/data/ui-store.mjs';
import { setupFrame } from '../../web/frame-bridge.mjs';
import { mountAppFrame } from '../../web/generated/react.mjs';
import { frameHash } from '../../web/frame-routes.mjs';
import { settingsPages } from '../../web/frame-settings.mjs';
import { t } from '../../web/i18n.mjs';
import type { NavHistoryStore } from '../../web/ui/frame/nav-history-hub';
import { createDescribeRoute } from '../../web/frame-describe-route.mjs';

vi.hoisted(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true,
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
});
vi.mock('../../web/generated/react.mjs', () => ({ mountAppFrame: vi.fn() }));

const mounts = ['appFrameMount', 'appFrameRailMount', 'appFrameHeaderMount', 'appFrameListMount', 'appFrameBodyMount',
  'appFrameSettingsNavMount', 'appFrameSettingsHeaderMount', 'appFrameSettingsBodyMount'];
const others = ['sideFace', 'sideMark', 'faceChats', 'faceChannels', 'railSearch', 'railRoutines', 'settingsView',
  'remoteTab', 'remotePanel', 'memoryTab', 'memoryPanel'];

beforeEach(() => {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
  document.body.innerHTML = `<main><div class="top"></div><div id="logFrame"></div></main>`
    + [...mounts, ...others].map(id => `<div id="${id}"></div>`).join('');
  history.replaceState(null, '', '#pleiad/chats');
  localStorage.clear();
});
afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); document.documentElement.classList.remove('desktop'); });
test('desktop navigation buttons follow the hash history and stay usable with the keyboard', async () => {
  localStorage.clear();
  document.documentElement.classList.add('desktop');
  const store = createUiStore();
  store.setState(({ frame }) => ({ frame: { ...frame, areas: [{ id: 'pages', label: 'Pages', icon: null }] as never, pagesReady: true } }));
  const frame = setupFrame(store, {
    setSidebar: vi.fn(), getSettings: () => ({ isOpen: () => false, open: () => true, close() {} }),
    plusBrowser: null, loadPlusNavigation: vi.fn(async () => undefined),
    describeRoute: route => ({ kind: route.area === 'pages' ? 'page' : 'chat', title: route.area === 'pages' ? '公開準備' : '会話' }),
  } as never);
  frame.start({ nativeAlreadyRestored: true });
  await frame.navigate({ area: 'pages', path: ['p_public'] } as never);
  // ‹ › は画面枠（mountAppFrame）が記録の状態から描く。描き方は frame-nav-history-ui.test.tsx で確かめる
  const nav = (vi.mocked(mountAppFrame).mock.calls.at(-1)![2] as { navHistory: NavHistoryStore }).navHistory;
  expect(nav.getSnapshot()).toMatchObject({ desktop: true, canBack: true, canForward: false });
  history.back();
  await vi.waitFor(() => expect(location.hash).toBe('#pleiad/chats'));
  expect(nav.getSnapshot()).toMatchObject({ canBack: false, canForward: true });
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(location.hash).toBe('#pleiad/pages/p_public'));
  expect(document.title).toBe('公開準備 · Pleiad');
  document.documentElement.classList.remove('desktop');
});

test('a place whose title is drawn late gets its real title on leaving and on opening the list, never the previous place title', async () => {
  document.documentElement.classList.add('desktop');
  // 本文の枠とチャンネルの見出し。実物は AppFrame（描いた場所の住所 data-route）と channels/feed.mjs（描いたチャンネルの data-channel）が描く
  document.body.insertAdjacentHTML('beforeend', '<div id="appAreaBodies" data-route="#pleiad/chats"></div><h2 id="channelsPageTitle"></h2>');
  const body = document.getElementById('appAreaBodies')!;
  const head = document.getElementById('channelsPageTitle')!;
  const drawPage = (route: { area: string; path: string[] }, title: string) => {
    body.dataset.route = frameHash(route);
    body.innerHTML = `<header class="wp-top"><strong>${title}</strong></header>`;
  };
  // 描き終わった本文。読み込み中の見出しは無く、題は題の欄（入力）が持つ
  const drawEditor = (route: { area: string; path: string[] }, title: string) => {
    body.dataset.route = frameHash(route);
    body.innerHTML = `<header class="wp-top"></header><h1 class="wp-title-field"><input class="wp-title-input" value="${title}" /></h1>`;
  };
  const drawChannel = (id: string, name: string) => { head.dataset.channel = id; head.textContent = name; };
  const store = createUiStore();
  store.setState(({ frame }) => ({ frame: { ...frame, areas: [{ id: 'pages', label: 'Pages', icon: null }] as never, pagesReady: true } }));
  const frame = setupFrame(store, {
    setSidebar: vi.fn(), getSettings: () => ({ isOpen: () => false, open: () => true, close() {} }),
    getNativeNavigation: () => ({ applyRoute: async (next: unknown) => next, invalidate() {} }),
    plusBrowser: null, loadPlusNavigation: vi.fn(async () => undefined),
    // 題の決め方は配線と同じ関数（web/frame-describe-route.mjs）を使い、画面の要素は配線（web/client-wire/frame.mjs）と同じ所を渡す
    describeRoute: createDescribeRoute({ app: { state: { sessions: [] }, uiStore: store }, settingsPages, t, screen: {
      channelHeading: () => document.getElementById('channelsPageTitle'),
      pageBody: () => document.getElementById('appAreaBodies'),
      // 配線（web/client-wire/frame.mjs）と同じ: 読み込み中の見出し、描き終わった後の題の欄（入力）、読めないページの題の見出しの順
      pageTitle: body => {
        const loading = body.querySelector('.wp-top strong')?.textContent?.trim();
        if (loading) return loading;
        const field = body.querySelector('.wp-title-input');
        if (field) return ('value' in field ? String(field.value) : field.textContent ?? '').trim();
        return body.querySelector('.wp-title-field')?.textContent?.trim() ?? '';
      },
    } }),
  } as never);
  frame.start({ nativeAlreadyRestored: true });
  const nav = (vi.mocked(mountAppFrame).mock.calls.at(-1)![2] as { navHistory: NavHistoryStore }).navHistory;
  const painted = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const stored = () => Object.fromEntries((JSON.parse(localStorage.getItem('pleiad-nav-history-v1') ?? '[]') as { hash: string; title: string }[])
    .map(row => [row.hash, row.title]));
  const listed = () => {
    nav.openPop();
    const rows = Object.fromEntries(nav.getSnapshot().groups.flatMap(group => group.rows).map(row => [row.hash, `${row.title}/${row.kind}`]));
    nav.closePop();
    return rows;
  };
  const slow = { area: 'pages', path: ['p_slow'] };
  const next = { area: 'pages', path: ['p_next'] };

  // 開いた直後と描き終わるはずの 2 フレーム後も、まだ読み込み中（見出しが無い）。種類の名前で覚える
  await frame.navigate(slow as never);
  await painted();
  expect(stored()['#pleiad/pages/p_slow']).toBe(t('app.nav.kind.page'));
  // 遅れて題が出た後に離れると、離れる前に本当の題を拾う
  drawPage(slow, '遅いページ');
  await frame.navigate(next as never);
  expect(stored()['#pleiad/pages/p_slow']).toBe('遅いページ');
  // 次のページは、まだ前のページの見出しが残っている間に開いた。前のページの題を付けない
  await painted();
  expect(stored()['#pleiad/pages/p_next']).toBe(t('app.nav.kind.page'));
  expect(listed()).toMatchObject({ '#pleiad/pages/p_slow': '遅いページ/page', '#pleiad/pages/p_next': `${t('app.nav.kind.page')}/page` });
  // 次のページが遅れて描かれた後に一覧を開くと、今の場所の題を読み直す
  drawPage(next, '次のページ');
  expect(listed()['#pleiad/pages/p_next']).toBe('次のページ/page');
  // 描き終わって読み込み中の見出しが消えた後も、題の欄から本当の題を読み直す
  drawEditor(next, '書き終えた題');
  expect(listed()['#pleiad/pages/p_next']).toBe('書き終えた題/page');

  // チャンネルとスレッドも同じ。見出しが前のチャンネルのままの間は、その名前を付けない
  drawChannel('c_old', '前のチャンネル');
  await frame.navigate({ area: 'channels', path: ['channel', 'c_new'] } as never);
  await painted();
  expect(listed()['#pleiad/channels/channel/c_new']).toBe(`${t('app.nav.kind.channel')}/channel`);
  drawChannel('c_new', '新しいチャンネル');
  await frame.navigate({ area: 'channels', path: ['channel', 'c_new', 't_1'] } as never);
  await painted();
  expect(listed()).toMatchObject({
    '#pleiad/channels/channel/c_new': '新しいチャンネル/channel',
    // スレッドの見出しはチャンネルの見出しを使う（今までどおり、スレッドの題はチャンネルの名前と「スレッド」の種類）
    '#pleiad/channels/channel/c_new/t_1': '新しいチャンネル/thread',
  });
  document.documentElement.classList.remove('desktop');
});

test('a popstate entry from before this launch does not revive the old back stack', () => {
  document.documentElement.classList.add('desktop');
  const store = createUiStore();
  const frame = setupFrame(store, {
    setSidebar: vi.fn(), getSettings: () => ({ isOpen: () => false, open: () => true, close() {} }),
    plusBrowser: null, loadPlusNavigation: vi.fn(async () => undefined),
  } as never);
  frame.start({ nativeAlreadyRestored: true });
  expect(frame.canGoBack()).toBe(false);
  history.replaceState({ pleiadNavIndex: 7 }, '', '#pleiad/chats');
  window.dispatchEvent(new PopStateEvent('popstate'));
  expect(frame.canGoBack()).toBe(false);
  expect(frame.canGoForward()).toBe(false);
});

test('a message link to a channel keeps the row target instead of restoring the old scroll position', async () => {
  document.body.insertAdjacentHTML('beforeend', '<div id="chFeed"><div class="ch-log"></div></div>');
  const feed = document.querySelector<HTMLElement>('#chFeed .ch-log')!;
  const applyRoute = vi.fn(async (next: unknown) => {
    // 実画面では、リンクで開いた流れは対象の行を出すために内容を張り直す。古い位置の上書きだけが分かるよう 0 にする
    feed.scrollTop = 0;
    return next;
  });
  const store = createUiStore();
  const frame = setupFrame(store, {
    setSidebar: vi.fn(), getSettings: () => ({ isOpen: () => false, open: () => true, close() {} }),
    getNativeNavigation: () => ({ applyRoute, invalidate() {} }),
    plusBrowser: null, loadPlusNavigation: vi.fn(async () => undefined),
    scrollers: () => ({ feed }),
  } as never);
  frame.start({ nativeAlreadyRestored: true });
  const channel = { area: 'channels', path: ['channel', 'c_1'] } as never;
  await frame.navigate(channel);
  feed.scrollTop = 123;
  await frame.navigate({ area: 'chats', path: [] } as never);
  await frame.navigate(channel, { postId: 'p_1' } as never);
  expect(applyRoute).toHaveBeenLastCalledWith(channel, expect.objectContaining({ postId: 'p_1' }));
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  expect(feed.scrollTop).toBe(0);

  feed.scrollTop = 456;
  await frame.navigate({ area: 'chats', path: [] } as never);
  await frame.navigate(channel, { navHistory: true } as never);
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  expect(feed.scrollTop).toBe(456);
});
