import { setupChannels } from '../../web/channels/index.mjs';
import { ownHostIdOrNull } from '../../web/host-ref.mjs';
import { t as tr } from '../../web/i18n.mjs';
import { withPage } from '../lib/channels-page.mjs';

export const name = 'channels-unshared-screen';
export const title = 'ワークスペースに無い PC の場所を開いたときの理由の表示';

const AWAY = 'pcawayzzzzzzzzzzzzzzzzzzzz';
const tick = () => new Promise(resolve => setImmediate(resolve));

async function withUi(run, services = {}) {
  await withPage(async (react) => {
    const ui = setupChannels({
      createChannelPosts: react.createChannelPosts, createThreadComposer: react.createThreadComposer,
      createComposerNotices: react.createComposerNotices, createTocRowsPresentation: react.createTocRowsPresentation,
      ownHostId: ownHostIdOrNull, defaultHost: ownHostIdOrNull,
      workspace: () => ({ id: 'team', localShared: true, hosts: [] }),
      blockedHost: id => id === AWAY,
      createDeleteConfirmation: () => ({}), createBotPage: () => ({}),
      state: { sessions: [], backends: [] },
      renderAssistantMarkdown: text => text, watchSession: async () => ({}),
      initialTab: 'channels',
      navigate() {},
      async invoke(op, args) {
        if (op === 'channels.list') return { channels: [{ id: 'here', name: 'here', kind: 'channel', members: [] }] };
        if (op === 'channels.get') return { id: args.channelId, name: args.channelId, kind: 'channel', members: [] };
        if (op === 'channels.read') return { posts: [] };
        return { bots: [] };
      },
      ...services,
    }, { legacyEvents: false });
    const note = document.querySelector('#channelsBody > .ch-empty');
    const toast = () => document.querySelector('.file-toast-text')?.textContent ?? '';
    try { await run({ ui, note, toast }); }
    finally {
      ui.dispose();
      await tick();
    }
  });
}

export default async function (t) {
  const empty = () => tr('channels:feed.empty');
  const thread = { kind: 'channel', id: 'away', threadId: 'root', hostId: AWAY };

  await withUi(async ({ ui, note, toast }) => {
    const result = await ui.show(thread);
    t.ok('ワークスペースに無い PC のスレッドは開かない', result === false);
    t.ok('何も出していなければ理由を本文に残す',
      note.textContent === tr('session.menu.carryUnshared') && !note.hidden, note.textContent);
    t.ok('本文に出したときは同じ文の通知を重ねない', !toast(), toast());
    t.ok('言語を替えても理由のまま', note.dataset.i18n === 'session.menu.carryUnshared', note.dataset.i18n);

    await ui.show({ kind: 'bot', id: 'owl', hostId: AWAY });
    t.ok('スレッドでない場所は接続できない旨を本文に出す', note.textContent === tr('channels:bot.hostUnavailable'), note.textContent);

    ui.setTab('chats');
    t.ok('チャットを開くと元の文へ戻す', note.textContent === empty() && note.dataset.i18n === 'channels:feed.empty', note.textContent);

    ui.setTab('channels');
    await ui.show(thread);
    await ui.show({ kind: 'channel', id: 'here' });
    t.ok('次にチャンネルを開くと理由を残さない', note.textContent === empty() && note.hidden, note.textContent);

    await ui.show(thread);
    t.ok('前の画面があるときは通知だけ出し、画面を残す',
      toast() === tr('session.menu.carryUnshared') && note.textContent === empty() && note.hidden
      && document.getElementById('channelsPageTitle').dataset.channel === 'here',
      JSON.stringify({ toast: toast(), note: note.textContent, hidden: note.hidden }));
  });

  // 切り替えのボタンで開き、組織に使えるホストが 1 つも無いとき（checkAccess が何も開かずに戻る）
  let main = null;
  await withUi(async ({ ui, note }) => {
    ui.setTab('chats');
    ui.setTab('channels', { button: document.body });   // button は確かめの窓を寄せる先で、あれば確かめが走る
    await tick();
    t.ok('使えるホストが無ければ、ボタンで開いた空の画面にも理由を出す',
      note.textContent === tr('channels:feed.composer.noSharedHost'), note.textContent);
    main = ownHostIdOrNull();
    ui.hostsChanged();
    await tick();
    t.ok('使えるホストがつながると元の文へ戻す', note.textContent === empty(), note.textContent);
  }, {
    initialTab: 'chats',
    workspace: () => ({ id: 'team', localShared: false, hosts: [] }),
    defaultHost: () => main,
    botEnablement: { check: async () => true, read: async () => true },
  });
}
