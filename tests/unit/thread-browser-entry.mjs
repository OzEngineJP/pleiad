import { isOwnHost } from '../../web/host-ref.mjs';
import { withChannel } from '../lib/channels-page.mjs';
// スレッドの頭のブラウザーの入口（#thBrowserEntry）の出し分け。チャットと同じ決まり: 会話を開いていれば出す（部品の読み込みを待たない）。
// 実ブラウザーの配線は tests/browser/channels-todo.cjs（頭の並び）。ここは画面を持たない判定（実の web/channels/thread.mjs・jsdom）。

export const name = 'thread-browser-entry';
export const title = 'スレッドの頭のブラウザーの入口: ホストが右の欄を返していれば、部品（body の browser-unify）が未読み込みでも出す';

const entry = () => document.getElementById('thBrowserEntry');
const shown = () => Boolean(entry()) && !entry().hidden && entry().getAttribute('aria-hidden') !== 'true' && entry().style.display !== 'none';

export default async function (t) {
  // 起動してチャットで右の欄を開かずにスレッドへ来た形: body に browser-unify が無く、ホストの caps だけが browserUnify を返している
  await withChannel(async () => {
    t.ok('前提: 部品がまだ読まれていない（body に browser-unify が無い）', !document.body.classList.contains('browser-unify'));
    t.ok('ホストが右の欄を返していれば、部品の読み込み前でもスレッドの頭に出る', shown(), entry()?.outerHTML);
  }, { services: { browserAvailable: isOwnHost } });

  // ホストが右の欄を返さない（古い本体・ほかのホスト）なら、押しても何も開かないので出さない
  await withChannel(async () => {
    t.ok('ホストが右の欄を返さず、部品も無ければ出さない', !shown(), entry()?.outerHTML);
  }, { services: { browserAvailable: () => false } });

  // 部品が読み込まれて body に browser-unify が付いていれば、ホストの答えによらず出す（今までの動き）
  await withChannel(async ({ pane }) => {
    t.ok('前提: caps の答えは出さない', !shown());
    document.body.classList.add('browser-unify');
    await new Promise((resolve) => setImmediate(resolve));   // body の class の変化は MutationObserver で届く
    t.ok('部品が読まれ body に browser-unify が付けば出る', shown(), entry()?.outerHTML);
    document.body.classList.remove('browser-unify');
    pane.show(null);
  }, { services: { browserAvailable: () => false } });

  // caps が遅れて届いたとき: 届いた知らせ（pleiad-browser-availability）で塗り直す
  let ready = false;
  await withChannel(async () => {
    t.ok('前提: caps がまだ無い間は出さない', !shown());
    ready = true;
    document.dispatchEvent(new CustomEvent('pleiad-browser-availability'));
    await new Promise((resolve) => setImmediate(resolve));   // 頭は store の変化を次のコマで描く
    t.ok('caps が届いて知らせが来れば出る', shown(), entry()?.outerHTML);
  }, { services: { browserAvailable: () => ready } });
}
