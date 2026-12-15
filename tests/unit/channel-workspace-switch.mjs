import { watchCurrentWorkspace } from '../../web/current-workspace.mjs';
import { setupChannels } from '../../web/channels/index.mjs';
import { ownHostIdOrNull } from '../../web/host-ref.mjs';
import { withPage } from '../lib/channels-page.mjs';

export const name = 'channel-workspace-switch';
export const title = 'ワークスペースを切り替えたときのチャンネルとスレッド';

export default async function (t) {
  await withPage(async (react) => {
    let current = 'personal', update, destination;
    const stop = watchCurrentWorkspace({
      getState: () => ({ status: 'ready', current, items: [{ id: 'personal', kind: 'personal' }, { id: 'team', kind: 'organization' }] }),
      subscribe(fn) { update = fn; },
    });
    const channel = id => ({ id, name: id, kind: 'channel', members: [] });
    let personal = ['first', 'second'], hasThread = true;
    const ui = setupChannels({
      createChannelPosts: react.createChannelPosts, createThreadComposer: react.createThreadComposer,
      createComposerNotices: react.createComposerNotices, createTocRowsPresentation: react.createTocRowsPresentation,
      ownHostId: ownHostIdOrNull, defaultHost: ownHostIdOrNull,
      workspace: () => current === 'team' ? { localShared: true, hosts: [] } : null,
      createDeleteConfirmation: () => ({}), createBotPage: () => ({}),
      state: { sessions: [], backends: [] },
      renderAssistantMarkdown: text => text, watchSession: async () => ({}),
      navigate(view) { destination = view; },
      async invoke(op, args) {
        if (op === 'channels.list') return { channels: (current === 'personal' ? personal : ['other']).map(channel) };
        if (op === 'channels.get') return channel(args.channelId);
        if (op === 'channels.read') return { posts: args.threadId && hasThread ? [{ id: 'root', at: 1, text: 'Reply' }] : [] };
        return { bots: [] };
      },
    }, { legacyEvents: false });
    async function select(id) {
      destination = null;
      current = id;
      update();
      document.dispatchEvent(new CustomEvent('pleiad:workspace-switched', { detail: { workspaceId: id } }));
      ui.onEvent({ type: 'botsChanged' });
      await new Promise(resolve => setImmediate(resolve));
      return destination;
    }
    try {
      const title = document.getElementById('channelsPageTitle');
      await ui.show({ kind: 'channel', id: 'second', threadId: 'root' });
      t.ok('切替前に選んだチャンネルを表示', title.dataset.channel === 'second');
      const team = await select('team');
      t.ok('切替中のスレッドに前の投稿を残さない', !document.getElementById('chThread').textContent.includes('Reply'));
      t.ok('切替後の bot 更新で前の見出しが戻らない', !title.dataset.channel, title.textContent);
      t.ok('初回は切替先の先頭を開く', team?.id === 'other', JSON.stringify(team));
      await ui.show(team);
      const back = await select('personal');
      t.ok('戻ると選んでいたチャンネルとスレッドを開く', back?.id === 'second' && back.threadId === 'root', JSON.stringify(back));
      await ui.show(await select('team'));
      hasThread = false;
      t.ok('スレッドが無ければ先頭を開く', (await select('personal'))?.id === 'first');
      await ui.show(await select('team'));
      personal = ['first'];
      t.ok('前のチャンネルが一覧に無ければ先頭を開く', (await select('personal'))?.id === 'first');
    } finally {
      ui.dispose();
      stop();
      await new Promise(resolve => setImmediate(resolve));
    }
  });
}
