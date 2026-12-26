import { withPage } from '../lib/channels-page.mjs';
import { createFeed } from '../../web/channels/feed.mjs';

export const name = 'feed-summary-events';
export const title = '流れの要約の行（件数・作業中の印）が、bot が終えたあとも・出来事が前後・欠けても、本当の件数と状態になる（手元・ほかのホスト）';

const BOT = { kind: 'bot', botId: 'owl' };
const root = { id: 'P', channelId: 'c1', at: 100, author: { kind: 'human' }, text: 'hello' };
const reply = (id, at) => ({ id, channelId: 'c1', threadId: 'P', at, author: BOT, text: id });
const post = (p, op = 'add') => ({ type: 'channelPost', op, channelId: 'c1', post: p });
// 動いていないスレッドは live を持たない（core/channels/threads.mjs は空の live を外す）
const idleThread = () => ({ type: 'channelThread', channelId: 'c1', threadId: 'P', thread: { threadId: 'P', channelId: 'c1', sessions: { owl: 's1' }, state: 'idle' } });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export default async function (t) {
  for (const hostId of [undefined, 'pcbzzzzzzzzzzzzzzzzc7vwhhi']) {
    const label = hostId ? 'ほかのホスト' : '手元';
    await withPage(async (ui) => {
      // 目次（channels.threads）の読み。最初は bot が動いていて返信 1 件、あとで終わって 6 件になる
      let row = { channelId: 'c1', threadId: 'P', sessions: { owl: 's1' }, state: 'working', live: { owl: 'working' }, count: 1, lastAt: 150 };
      const host = {
        state: { sessions: [], backends: [] },
        watchSession: async () => ({}), loadModes: async () => ({}), loadSkills: async () => [],
        createChannelPosts: ui.createChannelPosts, createComposerNotices: ui.createComposerNotices,
        renderAssistantMarkdown: text => text, createTocRowsPresentation: ui.createTocRowsPresentation,
        createThreadComposer: ui.createThreadComposer,
        invokeOn: (_hostId, op, args) => host.invoke(op, args),
        async invoke(op) {
          if (op === 'channels.get') return { id: 'c1', kind: 'channel', name: 'daily', members: ['owl'] };
          if (op === 'bots.list') return { bots: [{ id: 'owl', name: 'Owl', backend: 'claude' }] };
          if (op === 'channels.read') return { posts: [root], summaries: { P: { count: 1, lastAt: 150, authors: [BOT] } },
            threads: [{ threadId: 'P', sessions: { owl: 's1' }, state: 'working', live: { owl: 'working' } }] };
          if (op === 'channels.threads') return { threads: [row] };
          return {};
        },
      };
      const feed = createFeed(host);
      document.body.classList.add('channels');
      await feed.show({ kind: 'channel', id: 'c1', ...(hostId ? { hostId } : {}) });
      await wait(450);   // 最初の目次の読み込み
      const foot = () => document.querySelector('[data-post-id="P"]')?.textContent ?? '';
      const send = (ev) => feed.onEvent(hostId ? { ...ev, hostId } : ev);
      t.ok(`${label}: 読み込み直後は 1 件・作業中`, /1 件/.test(foot()) && /作業中/.test(foot()), foot());

      // bot が終えた: スレッドの知らせは live を持たない。目次の古い live が残って「作業中」が消えないことがあった
      send(idleThread());
      t.ok(`${label}: bot が終えたら、目次の読み直しを待たずに作業中を外す`, !/作業中/.test(foot()), foot());

      // 返信の出来事が届かない・前後した分があっても、目次の読み直しで本当の件数になる
      row = { ...row, state: 'idle', count: 6, lastAt: 300 };
      delete row.live;
      send(post(reply('r2', 160)));
      send(post(reply('r2-dup', 160)));   // 数えた返信より古い・同じ時刻の返信は数えない（落とした扱い）
      await wait(600);
      t.ok(`${label}: 目次の読み直しで件数が 6 件になる`, /6 件/.test(foot()), foot());
      t.ok(`${label}: 件数が合ったあとも作業中は出ない`, !/作業中/.test(foot()), foot());
    });

    // bot が終えた知らせ（channelThread）が届かなくても、次の出来事で目次を読み直したとき作業中を外す
    await withPage(async (ui) => {
      let row = { channelId: 'c1', threadId: 'P', sessions: { owl: 's1' }, state: 'working', live: { owl: 'working' }, count: 1, lastAt: 150 };
      const host = {
        state: { sessions: [], backends: [] },
        watchSession: async () => ({}), loadModes: async () => ({}), loadSkills: async () => [],
        createChannelPosts: ui.createChannelPosts, createComposerNotices: ui.createComposerNotices,
        renderAssistantMarkdown: text => text, createTocRowsPresentation: ui.createTocRowsPresentation,
        createThreadComposer: ui.createThreadComposer,
        invokeOn: (_hostId, op, args) => host.invoke(op, args),
        async invoke(op) {
          if (op === 'channels.get') return { id: 'c1', kind: 'channel', name: 'daily', members: ['owl'] };
          if (op === 'bots.list') return { bots: [{ id: 'owl', name: 'Owl', backend: 'claude' }] };
          if (op === 'channels.read') return { posts: [root], summaries: { P: { count: 1, lastAt: 150, authors: [BOT] } },
            threads: [{ threadId: 'P', sessions: { owl: 's1' }, state: 'working', live: { owl: 'working' } }] };
          if (op === 'channels.threads') return { threads: [row] };
          return {};
        },
      };
      const feed = createFeed(host);
      document.body.classList.add('channels');
      await feed.show({ kind: 'channel', id: 'c1', ...(hostId ? { hostId } : {}) });
      await wait(450);
      const foot = () => document.querySelector('[data-post-id="P"]')?.textContent ?? '';
      t.ok(`${label}: （知らせなし）最初は作業中`, /作業中/.test(foot()), foot());
      row = { channelId: 'c1', threadId: 'P', sessions: { owl: 's1' }, state: 'idle', count: 3, lastAt: 200 };
      feed.onEvent({ type: 'channelRead', channelId: 'c1', ...(hostId ? { hostId } : {}) });
      await wait(600);
      t.ok(`${label}: （知らせなし）目次を読み直すと作業中が消え、3 件になる`, !/作業中/.test(foot()) && /3 件/.test(foot()), foot());
    });
  }
}
