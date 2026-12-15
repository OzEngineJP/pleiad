// 見出しの題（web/history/title.mjs の syncTitle）: ほかのホスト（止まったクラウドを含む）の会話は、手元の一覧に無い。
// 脇の一覧が持つ行の題を読み、無ければ空のまま（「新しいセッション」の仮の文言）。読めないからといって起こしには行かない。
import { createHistoryTitle } from '../../web/history/title.mjs';

export const name = 'header-title-remote';
export const title = '見出しの題: 手元の一覧に無い会話（止まったクラウド）は、脇の一覧の行の題を使う。手元の行があればそちらが先';

export default async function (t) {
  const calls = [];
  const make = ({ sessions = [], current = null, remoteTitle } = {}) => {
    const state = { sessions, current, prefs: {}, backends: [] };
    const store = { header: null, setState(patch) { Object.assign(this, patch); } };
    const history = createHistoryTitle({
      activeBackendId: () => 'claude', capsOf: () => ({}), state, uiStore: store,
      transport: { request: async (...args) => { calls.push(args); return {}; } },
      remoteTitle,
      sessionTodo: { load() {} }, paintHeaderEntries() {},
    });
    return { state, store, history };
  };

  // 手元の一覧に無い会話: 脇の一覧の行の題
  {
    const asked = [];
    const { store, history } = make({ current: 'c1', remoteTitle: id => { asked.push(id); return '1+1 は？数字だけ答えてください'; } });
    history.syncTitle();
    t.ok('手元の一覧に無い会話は脇の一覧の題が見出しに出る', store.header.title === '1+1 は？数字だけ答えてください' && store.header.id === 'c1');
    t.ok('題を探す相手は開いている会話の ID', asked.join() === 'c1');
  }

  // 脇の一覧にも無い（まだ届いていない）: 空のまま
  {
    const { store, history } = make({ current: 'c1', remoteTitle: () => null });
    history.syncTitle();
    t.ok('どこにも題が無ければ空（仮の文言を出す側に任せる）', store.header.title === '');
  }

  // 後から一覧が届いたら、同じ呼び出しで題が入る
  {
    let row = null;
    const { store, history } = make({ current: 'c1', remoteTitle: () => row });
    history.syncTitle();
    t.ok('一覧が届く前は空', store.header.title === '');
    row = '届いた題';
    history.syncTitle();
    t.ok('一覧が届いた後の同期で題が入る', store.header.title === '届いた題');
  }

  // 手元の行があればそちらが先。脇の一覧は引かない
  {
    const asked = [];
    const { store, history } = make({ current: 'c1', sessions: [{ id: 'c1', title: '手元の題' }], remoteTitle: id => { asked.push(id); return '脇の題'; } });
    history.syncTitle();
    t.ok('手元の行があれば手元の題', store.header.title === '手元の題');
    t.ok('手元の行があれば脇の一覧を引かない', asked.length === 0);
  }

  // 会話が開いていない（新しい会話）: 引かない
  {
    const asked = [];
    const { store, history } = make({ current: null, remoteTitle: id => { asked.push(id); return 'x'; } });
    history.syncTitle();
    t.ok('会話が無いときは題を引かず空', store.header.title === '' && asked.length === 0);
  }

  // remoteTitle を渡さない既存の呼び出し元は今まで通り
  {
    const { store, history } = make({ current: 'c1' });
    history.syncTitle();
    t.ok('remoteTitle が無くても空で動く', store.header.title === '');
  }

  // 題を読むだけで、ホストへは何も送らない（起こさない）
  t.ok('見出しの同期はホストへ要求を出さない', calls.length === 0);
}
