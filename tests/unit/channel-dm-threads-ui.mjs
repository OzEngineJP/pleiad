// bot との DM の画面: 流れ・スレッドの部品をチャンネルと同じに使い、違うのは見出しと、`@` 無しで bot が答えることだけ。
import { withChannel } from '../lib/channels-page.mjs';

export const name = 'channel-dm-threads-ui';
export const title = 'bot との DM の画面: 投稿 1 つが 1 本のスレッド、送るとそのスレッドが開く、返信の投稿へのリンクはスレッドを開く、前の版のホストでは開かない';

const DM = { kind: 'dm', botId: 'owl', name: 'Owl', members: ['owl'], threadStatuses: [{ id: 'todo', name: 'あとで' }] };
const HUMAN = { kind: 'human' };
const posts = [
  { id: 'P', channelId: 'c1', threadId: null, at: 100, author: HUMAN, text: '先月との差額を出して', to: 'owl' },
  { id: 'R', channelId: 'c1', threadId: 'P', at: 110, author: { kind: 'bot', botId: 'owl' }, text: '12,000 円少ないです' },
];
const summaries = { P: { count: 1, lastAt: 110, authors: [{ kind: 'bot', botId: 'owl' }] } };

export default async function (t) {
  const opened = [];
  await withChannel(async ({ feed, host, composers, calls }) => {
    host.openThread = (channelId, threadId) => opened.push([channelId, threadId]);
    const rows = [...document.querySelectorAll('#chFeed .post')];
    t.ok('流れに並ぶのは根の投稿だけで、返信はスレッドの札に数える', rows.length === 1 && rows[0].dataset.postId === 'P'
      && /1 件/.test(rows[0].querySelector('.thread-summary')?.textContent ?? ''), document.querySelector('#chFeed .ch-log')?.textContent);
    t.ok('見出しは # の無い bot の名前。ToDo の入口・ボードの切り替えは無い', !document.querySelector('#channelsPageTitle')?.textContent.includes('#')
      && !document.querySelector('.top .ch-todo') && !document.querySelector('.top [data-view-switch], .top .ch-viewswitch'));
    t.ok('スレッドの頭も # を付けない', document.querySelector('#chThread .th-chan')?.textContent === 'Owl', document.querySelector('#chThread .th-chan')?.textContent);

    const composer = composers.find(({ options }) => options.prefix === 'chFeed').options;
    const base = host.invoke;
    let made = { id: 'N', channelId: 'c1', threadId: null, at: 200, author: HUMAN, text: '次', mentions: [], to: 'owl' };
    host.invoke = async (op, args) => (op === 'channels.post' ? made : base(op, args));
    await composer.onSend({ text: '次', clientId: 'x1' });
    t.ok('@ の無い投稿でも、送ったらそのスレッドを開く', opened.at(-1)?.join() === 'c1,N', JSON.stringify(opened));

    made = { id: 'O', channelId: 'c1', threadId: null, at: 210, author: HUMAN, text: '前の版', mentions: [] };
    await composer.onSend({ text: '前の版', clientId: 'x2' });
    t.ok('前の版のホスト（宛先 to を付けない）では、返事が流れに並ぶのでスレッドを開かない', opened.length === 1, JSON.stringify(opened));

    host.invoke = async (op, args) => (op === 'channels.read' && args.threadId === 'R' ? { posts } : base(op, args));
    t.ok('流れの投稿へのリンクは、その投稿へ送るだけ', await feed.revealPost('P', () => true) === null);
    t.ok('スレッドの中の投稿へのリンクは、そのスレッドの id を返す', await feed.revealPost('R', () => true) === 'P');
    t.ok('どこにも無い投稿は何も開かない', await feed.revealPost('gone', () => true) === null);
    t.ok('待つ間に別の場所へ移ったら開かない', await feed.revealPost('R', () => false) === null);
    t.ok('使用量・次の操作の読み込みを、流れからは行わない', !calls.some(({ op, args }) => op === 'channels.nextActions' && !args.threadId));
  }, { channel: DM, posts, summaries, thread: { sessions: { owl: 's1' } } });

  // 根でない投稿の id で開いたスレッドは、サーバーが返した根のスレッドへ移る
  await withChannel(async ({ host, pane }) => {
    let went = null;
    host.navigate = (address) => { went = address; };
    const base = host.invoke;
    host.invoke = async (op, args) => (op === 'channels.read' && args.threadId === 'R' ? { posts, threads: [] } : base(op, args));
    await pane.openThread('c1', 'R');
    t.ok('集めた投稿をスレッドとして指すリンクは、集めた先のスレッドのその投稿へ移る', went?.threadId === 'P' && went.postId === 'R', JSON.stringify(went));
    await pane.openThread('c1', 'P');
  }, { channel: DM, posts, summaries });
}
