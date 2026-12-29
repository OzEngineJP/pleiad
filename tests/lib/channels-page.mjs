import { settleReactViews } from './react-views.mjs';
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';
import { rememberComposerTemplate } from '../../web/composer/composer.mjs';
import * as ui from '../../web/generated/react.mjs';
import { getRoutineStore } from '../../web/channels/routine-store.mjs';
import { createFeed } from '../../web/channels/feed.mjs';
import { createThread } from '../../web/channels/thread.mjs';
import { ownHostIdOrNull, setOwnHostSource } from '../../web/host-ref.mjs';

export async function withPage(run) {
  // 自分のホストの ID（hello で分かる）。'local' の別名は無い
  const previousOwn = ownHostIdOrNull();
  setOwnHostSource(() => 'hostownzzzzzzzzzzzzl56od73');
  const { window } = await JSDOM.fromFile(fileURLToPath(new URL('../../web/index.html', import.meta.url)),
    { url: 'https://example.test/', pretendToBeVisual: true });
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  window.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} };
  window.HTMLElement.prototype.scrollIntoView = () => {};
  window.HTMLElement.prototype.scrollTo = () => {};
  // document のない環境で読み込まれた React が入力欄に使う互換イベント。
  window.HTMLElement.prototype.attachEvent = () => {};
  window.HTMLElement.prototype.detachEvent = () => {};
  window.CSS = { escape: id => id };
  const keys = 'window document location localStorage sessionStorage HTMLElement Element Node Event CustomEvent MutationObserver ResizeObserver getComputedStyle requestAnimationFrame cancelAnimationFrame matchMedia CSS NodeFilter DocumentFragment innerWidth innerHeight getSelection addEventListener removeEventListener'.split(' ');
  window.IntersectionObserver = window.ResizeObserver;
  keys.push('IntersectionObserver', 'AbortController', 'AbortSignal', 'HTMLButtonElement', 'history');
  const previous = keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  try {
    for (const key of keys) {
      const value = /^[a-z]/.test(key) && typeof window[key] === 'function' ? window[key].bind(window) : window[key];
      Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    }
    rememberComposerTemplate(document.getElementById('composer'));
    await run(ui);
  } finally {
    window.dispatchEvent(new window.PageTransitionEvent('pagehide'));
    await settleReactViews();
    setOwnHostSource(() => previousOwn ?? '');
    window.close();
    for (const [key, desc] of previous) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    }
  }
}

export async function withChannel(run, { thread = {}, derived = [], channel = {}, bots = [{ id: 'owl', name: 'Owl', backend: 'claude' }], services = {}, posts = [], summaries = {}, composerOptions = {} } = {}) {
  await withPage(async () => {
    const calls = [], composers = [];
    const host = {
      state: { sessions: [], backends: [] },
      watchSession: async () => ({}),
      loadModes: async () => ({}),
      loadSkills: async () => [],
      createChannelPosts: ui.createChannelPosts,
      createComposerNotices: ui.createComposerNotices,
      renderAssistantMarkdown: text => text,
      createTocRowsPresentation: ui.createTocRowsPresentation,
      createThreadComposer(options) {
        const view = ui.createThreadComposer({ ...options, ...composerOptions });
        composers.push({ options, view });
        return view;
      },
      async invoke(op, args) {
        calls.push({ op, args });
        if (op === 'channels.get') return { id: args.channelId, kind: 'channel', name: 'daily', members: bots.map(b => b.id), ...channel };
        if (op === 'bots.list') return { bots };
        if (op === 'channels.read') return {
          posts: args.threadId ? posts.filter(p => p.id === args.threadId || p.threadId === args.threadId) : posts.filter(p => !p.threadId),
          summaries, derived, threads: [{ threadId: 'P', sessions: { owl: 's1' }, ...thread }],
        };
        return {};
      },
      invokeOn: (_hostId, op, args) => host.invoke(op, args),
      ...services,
    };
    const feed = createFeed(host);
    const pane = createThread(host);
    document.body.classList.add('channels');
    document.getElementById('chDeck').getBoundingClientRect = () => new window.DOMRect(0, 0, 1100, 800);
    try {
      await feed.show({ kind: 'channel', id: 'c1' });
      await pane.openThread('c1', 'P');
      const error = document.querySelector('#chDeck .ch-failed');
      if (error) throw new Error(error.textContent);
      await run({ host, calls, feed, pane, composers });
    } finally {
      pane.unwatchRemovals();
      feed.unwatchRemovals();
      pane.show(null);
      feed.hide();
      // 見出しを外した後の一覧更新で、ルーティンの時刻表示の購読を解除する。
      getRoutineStore(host).drop('removed');
      for (const { view } of composers) view.destroy();
    }
  });
}
