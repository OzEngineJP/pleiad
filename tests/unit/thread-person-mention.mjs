import { withChannel } from '../lib/channels-page.mjs';
// 組織のクラウドのチャンネルのスレッドで、人へのメンション（mentions: ['person:<uid>']）が塊（.mention.mtp）で出るか。
// 名簿（channels.people）はスレッドを描いた後に届く（スレッドは人を描いた後に読む）。届いたとき、描いてある根の投稿・返信を描き直す。
// （流れは名簿を読んでから描くので最初から塊になる。スレッドだけ、描き直しが投稿の同一性で止まって文字のまま残っていた）

export const name = 'thread-person-mention';
export const title = 'スレッド: 名簿が後から届いても、人のメンションが塊になる（根の投稿・返信とも。bot の塊は変えない）';

const HOST = 'org-host';
const PEOPLE = {
  enabled: true, canRemove: false, ownerUid: 'owner', viewerUid: 'owner', candidates: [],
  people: [{ uid: 'owner', name: '持ち主' }, { uid: 'eda', name: 'Hanako Test' }],
};
const BOT = { id: 'owl', name: 'Owl', backend: 'claude', plain: false };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const post = (id, text, mentions, extra = {}) => ({
  id, channelId: 'c1', author: { kind: 'human', uid: 'owner' }, text, at: Date.now(), mentions, reactions: {}, ...extra,
});

export default async function (t) {
  const posts = [
    post('P', '@Hanako Test 見てください', ['person:eda']),
    post('R1', '@Hanako Test 返信です @Owl もどうぞ', ['person:eda', 'owl'], { threadId: 'P', at: Date.now() + 1 }),
  ];
  const seen = {};
  await withChannel(async () => {
    // 名簿が届くまでの間にスレッドは描き終えている。届いてから見る
    await wait(50);
    const thread = document.querySelector('.ch-thread');
    const pills = (selector) => [...thread.querySelectorAll(`${selector} .mention`)];
    seen.root = pills('.th-root').filter((n) => n.classList.contains('mtp')).map((n) => n.textContent);
    seen.reply = pills('.th-replies').filter((n) => n.classList.contains('mtp')).map((n) => n.textContent);
    seen.bots = pills('.th-replies').filter((n) => !n.classList.contains('mtp')).length;
  }, {
    posts,
    bots: [BOT],
    channel: { workspaceId: 'w1', hostId: HOST, members: ['owl'] },
    services: {
      async invoke(op, args) { return this.invokeOn(HOST, op, args); },
      async invokeOn(_hostId, op, args) {
        if (op === 'channels.get') return { id: args.channelId, kind: 'channel', name: 'テスト', workspaceId: 'w1', hostId: HOST, members: ['owl'] };
        if (op === 'bots.list') return { bots: [BOT] };
        if (op === 'channels.read') return {
          posts: args.threadId ? posts : posts,
          summaries: {}, threads: [{ threadId: 'P', sessions: { owl: 's1' } }],
        };
        // 実際の読み（Plus のホストへの通信）に近づけ、描いた後に届かせる
        if (op === 'channels.people') { await wait(10); return PEOPLE; }
        return {};
      },
    },
  });
  t.ok('根の投稿の人のメンションが塊になる', seen.root.length === 1 && seen.root[0].includes('Hanako Test'), JSON.stringify(seen));
  t.ok('返信の人のメンションが塊になる', seen.reply.length === 1 && seen.reply[0].includes('Hanako Test'), JSON.stringify(seen));
  t.ok('bot のメンションは今までの塊のまま', seen.bots === 1, JSON.stringify(seen));
}
