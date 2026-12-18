import { withPage } from '../lib/channels-page.mjs';
import { createFeed } from '../../web/channels/feed.mjs';
import { CHANNEL_VIEW_KEY } from '../../web/channels/channel-view-prefs.mjs';

export const name = 'feed-board-rows';
export const title = '狭い画面でスレッドを開いた状態からボードへ戻ると、スレッドの目次を読んでカードを出す（接続の回復でも読み直す）';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export default async function (t) {
  await withPage(async (ui) => {
    window.matchMedia = (query) => ({
      media: query,
      matches: query === '(max-width: 700px)',
      addEventListener() {},
      removeEventListener() {},
    });
    localStorage.setItem(CHANNEL_VIEW_KEY, JSON.stringify({ view: 'board' }));
    const calls = [];
    const host = {
      state: { sessions: [], backends: [] },
      watchSession: async () => ({}), loadModes: async () => ({}), loadSkills: async () => [],
      createChannelPosts: ui.createChannelPosts, createComposerNotices: ui.createComposerNotices,
      renderAssistantMarkdown: text => text, createTocRowsPresentation: ui.createTocRowsPresentation,
      createThreadComposer: ui.createThreadComposer,
      async invoke(op, args) {
        calls.push({ op, args });
        if (op === 'channels.get') return { id: 'c1', kind: 'channel', name: 'daily', members: ['owl'], threadStatuses: [{ id: 's1', name: '進行中' }] };
        if (op === 'bots.list') return { bots: [{ id: 'owl', name: 'Owl', backend: 'claude' }] };
        if (op === 'channels.threads') return { threads: [
          { channelId: 'c1', threadId: 'P', title: 'ボードの行', statusId: 's1', count: 0, activeAt: 200 },
        ], nextOffset: null };
        return {};
      },
    };
    const feed = createFeed(host);
    document.body.classList.add('channels');

    await feed.show({ kind: 'channel', id: 'c1', threadId: 'P' });
    await wait(0);
    const reads = () => calls.filter((c) => c.op === 'channels.threads' && c.args?.channelId === 'c1');
    t.ok('狭い画面でスレッドを開いたまま読み込んだときは、隠れているボードの目次を読まない', reads().length === 0, JSON.stringify(reads()));

    await feed.show({ kind: 'channel', id: 'c1' });
    await wait(0);
    t.ok('スレッドを閉じて同じチャンネルのボードへ戻ると目次を読む', reads().length === 1, JSON.stringify(reads()));
    t.ok('読んだ行をボードに出す', document.querySelector('.bd-host [data-thread="P"] .bd-t')?.textContent === 'ボードの行',
      document.querySelector('.bd-host')?.textContent ?? '');

    await feed.show({ kind: 'channel', id: 'c1' });
    await wait(0);
    t.ok('すでに読んでいれば、同じチャンネルへ戻るだけでは読み直さない', reads().length === 1, JSON.stringify(reads()));
    feed.reconnected();
    await wait(0);
    t.ok('接続が戻るとボードの目次を読み直す', reads().length === 2, JSON.stringify(reads()));
  });
}
