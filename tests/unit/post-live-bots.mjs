import { withPage } from '../lib/channels-page.mjs';
// 流れの要約の「作業中の bot」の選び方（web/channels/post.mjs）の、画面を持たない判定。
// 描画は tests/browser/channels.cjs で確かめる。
import { liveBotIds, renderSummary } from '../../web/channels/post.mjs';

export const name = 'post-live-bots';
export const title = '要約の作業中の bot の選び方（working だけ・waiting は別・印が無ければ空）';


export default async function (t) {
  // ---- 要約: 作業中の bot は ThreadState.live から選ぶ
  const live = { b_mike: 'working', b_hana: 'waiting', b_taro: 'working' };
  t.ok('作業中の要約は、working の bot だけ（waiting の bot は含めない）。印の並び', liveBotIds({ state: 'working', live }).join() === 'b_mike,b_taro');
  t.ok('あなた待ちの要約は、waiting の bot', liveBotIds({ state: 'waiting', live }).join() === 'b_hana');
  t.ok('印が無い・空なら空（返信した最後の bot や最初の会話の bot を名前にしない）', liveBotIds({ state: 'working' }).length === 0 && liveBotIds({ state: 'working', live: {} }).length === 0 && liveBotIds(null).length === 0);
  await withPage(() => {
    const bots = new Map(['mike', 'hana', 'taro'].map(name => ['b_' + name, { name }]));
    for (const marks of [live, {}]) {
      const foot = renderSummary({ id: 'P' }, {
        bots, actions: {}, summaryOf: () => ({ authors: ['b_hana'], count: 1 }),
        threadOf: () => ({ state: 'working', sessions: { b_hana: 's' }, live: marks }),
      });
      const status = foot.querySelector('.ts-status.working')?.textContent;
      t.ok('待機中や状態不明の bot を作業中と表示しない', status && !status.includes('hana')
        && status.includes('mike') === (marks === live) && status.includes('taro') === (marks === live), status);
      t.ok('どの bot が動いているか引けないあいだは、名前を出さず「作業中」だけにする（「不明な bot」と出さない）', marks === live || !status.includes('不明'), status);
    }
  });
}
