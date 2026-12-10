// チャンネルのボードの、画面を持たない判定: 列の並び・スレッドの振り分けと順・印・状態の並べ替えの行き先・表示の記憶。
// 描画・掴んで動かす・縦の一覧・記憶の読み直しは tests/browser/channels-board.mjs（実ブラウザー）。
import { boardGroups, rowMark, strongestMark, moveTarget } from '../../web/channels/board-model.mjs';
import { readChannelView, writeChannelView, layoutOf, nextFold, CHANNEL_VIEW_KEY } from '../../web/channels/channel-view-prefs.mjs';

export const name = 'channels-board-model';
export const title = 'チャンネルのボード: 列の並び・振り分け・印・状態の並べ替え・表示の記憶（その機械に 1 つ・狭い幅は縦の一覧・畳みは名前で）';

const memory = (init = {}) => {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), raw: m };
};

export default function (t) {
  const statuses = [{ id: 's1', name: '進行中', icon: '🔥' }, { id: 's2', name: '完了' }];
  const rows = [
    { threadId: 'a', title: 'A', statusId: 's1', activeAt: 10, count: 2, files: 1, unread: true, cwd: 'D:/x' },
    { threadId: 'b', title: 'B', statusId: 's1', activeAt: 30, state: 'working' },
    { threadId: 'c', title: 'C', statusId: '', activeAt: 5, live: { bot1: 'waiting' } },
    { threadId: 'd', title: 'D', statusId: 'gone', activeAt: 50 },
    { threadId: 'e', title: 'E', statusId: 'archive', activeAt: 1, unread: true, cwd: 'D:/ch' },
  ];
  const g = boardGroups({ rows, statuses, channelCwd: 'D:/ch' });
  t.ok('列は 状態なし → 組の順 → アーカイブ', g.map((x) => x.id).join() === ',s1,s2,archive' && g[0].kind === 'none' && g[3].kind === 'archive');
  t.ok('組に無い状態の id は状態なしへ。列の中は最後の動きの新しい順', g[0].cards.map((c) => c.threadId).join() === 'd,c' && g[1].cards.map((c) => c.threadId).join() === 'b,a');
  t.ok('作業場所はチャンネルと違うときだけ出す', g[1].cards[1].cwd === 'D:/x' && g[3].cards[0].cwd === '');
  t.ok('状態の絵文字を列に持つ', g[1].icon === '🔥' && !('icon' in g[2]));
  t.ok('印: あなた待ち > 作業中 > 未読（live の待ちも待ち）', rowMark(rows[2]) === 'waiting' && rowMark(rows[1]) === 'working' && rowMark(rows[0]) === 'unread' && rowMark(rows[3]) === '');
  t.ok('列の印は一番強いもの。アーカイブは出さない', g[0].mark === 'waiting' && g[1].mark === 'working' && g[2].mark === '' && g[3].mark === '');
  t.ok('strongestMark は空なら空', strongestMark([]) === '' && strongestMark(['unread', '']) === 'unread');

  const order = [{ id: 'x' }, { id: 'y' }, { id: 'z' }];
  t.ok('左へ: 1 つ前の状態の前に置く', moveTarget(order, 'y', -1) === 'x' && moveTarget(order, 'z', -1) === 'y');
  t.ok('右へ: 2 つ後の前（無ければ末尾 = null）', moveTarget(order, 'x', 1) === 'z' && moveTarget(order, 'y', 1) === null);
  t.ok('端からは動けない', moveTarget(order, 'x', -1) === undefined && moveTarget(order, 'z', 1) === undefined && moveTarget(order, 'q', 1) === undefined);

  const s = memory();
  const first = readChannelView(s);
  t.ok('覚えていなければ投稿・並べ方は幅で決める', first.view === 'posts' && first.layout === null && layoutOf(first, true) === 'list' && layoutOf(first, false) === 'cols');
  writeChannelView({ view: 'board' }, s);
  writeChannelView({ layout: 'cols' }, s);
  const again = readChannelView(s);
  t.ok('表示と並べ方を一部ずつ書いても両方残る。選んだ並べ方は幅より優先', again.view === 'board' && again.layout === 'cols' && layoutOf(again, true) === 'cols');
  t.ok('壊れた値は既定に戻す', readChannelView(memory({ [CHANNEL_VIEW_KEY]: '{bad' })).view === 'posts'
    && readChannelView(memory({ [CHANNEL_VIEW_KEY]: '{"view":"x","layout":"y","fold":[1,"a"]}' })).fold.join() === 'a');
  t.ok('書けない機械では覚えないだけ', (() => { try { writeChannelView({ view: 'board' }, { getItem: () => null, setItem: () => { throw new Error('quota'); } }); return true; } catch { return false; } })());
  t.ok('畳みは、この組の名前だけ書き換え、ほかのワークスペースの名前は残す', nextFold(['他', '進行中'], ['', '進行中', '完了'], ['完了']).join() === '他,完了');
}
