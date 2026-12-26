import { withChannel } from '../lib/channels-page.mjs';
// スレッドの入力欄の「子にも許可」（web/channels/child-hosts.mjs）: 描画から取得を始めない・強制の取り直しが失敗したら前の一覧でなく「読めませんでした」を出す。
// 実ブラウザーでの開閉・保存は tests/browser/bot-thread-cwd.mjs（U-3-3b B）。
import { createChildHostsCache, childHostsView } from '../../web/channels/child-hosts.mjs';
import { t as tr } from '../../web/i18n.mjs';

export const name = 'thread-child-hosts';
export const title = 'スレッドの「子にも許可」: 描画で取得しない・取り直しの失敗は前の一覧を出さない・古い返事は捨てる';

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

export default async function (t) {
  const hosts = [{ id: 'hostownzzzzzzzzzzzzl56od73' }, { id: 'h2' }, { id: 'h3' }];
  const session = { sessionId: 's1' };
  const make = (handler) => {
    const calls = [];
    const changed = [];
    const cache = createChildHostsCache({
      invoke: (op, args) => { calls.push({ op, ...args }); return handler(args, calls.length); },
      onChange: (sid) => changed.push(sid),
    });
    const view = () => childHostsView({ cache, session, hosts, hasThread: true, savedHosts: undefined });
    return { cache, calls, changed, view };
  };
  const loadingText = tr('ui:composer.place.childLoadingSummary');
  const failedText = tr('ui:composer.place.childLoadFailed');
  const failedSummary = tr('ui:composer.place.childLoadFailedSummary');

  // ---- 描画は読むだけ: まだ読んでいない会話でも、何度組み立てても取得は始まらない（読み込み中の表示のまま）
  {
    const w = make(async () => ({ hosts: ['h2'] }));
    const first = w.view();
    for (let i = 0; i < 5; i++) w.view();
    await tick();
    t.ok('読んでいない会話の画面の組み立てでは、取得を始めない（何度組み立てても 0 回）', w.calls.length === 0, JSON.stringify(w.calls));
    t.ok('読む前は「読み込み中」で触れない（childDisabled: true・チェックなし）',
      first.childDisabled === true && first.childHostIds.length === 0 && first.summaryNote === loadingText && first.explanation === tr('ui:composer.place.childLoading'),
      JSON.stringify(first));
  }

  // ---- 開いたとき・読み終えたとき・知らせを受けたときに呼ぶ ensure が取りに行く。済みの会話は何もしない
  {
    const w = make(async () => ({ hosts: ['h2'] }));
    w.cache.ensure('s1');
    w.cache.ensure('s1');   // 取得中は重ねない
    await tick();
    t.ok('ensure は 1 回だけ取りに行き、返ったら onChange で描き直しを頼む', w.calls.length === 1 && w.calls[0].op === 'sessions.childHosts' && w.calls[0].sessionId === 's1' && w.changed.join() === 's1', JSON.stringify({ calls: w.calls, changed: w.changed }));
    t.ok('読めたら一覧が出て、メイン以外のチェックが付き、触れる', JSON.stringify(w.view().childHostIds) === '["h2"]' && w.view().childDisabled === false, JSON.stringify(w.view()));
    w.cache.ensure('s1');
    await tick();
    t.ok('読み込み済みの会話は、強制でなければ取り直さない', w.calls.length === 1, JSON.stringify(w.calls));
  }

  // ---- 強制の取り直しが失敗したら、前の一覧を出さず「読めませんでした」
  {
    let fail = false;
    const w = make(async () => { if (fail) throw new Error('offline'); return { hosts: ['h2'] }; });
    w.cache.ensure('s1');
    await tick();
    t.ok('（前提）最初は読めて一覧が出る', JSON.stringify(w.view().childHostIds) === '["h2"]');
    fail = true;
    w.cache.ensure('s1', { force: true });
    const during = w.view();
    t.ok('強制の取り直しの間（読み込み中）は、前の一覧を出したまま', during.childHostIds.join() === 'h2' && during.childDisabled === false, JSON.stringify(during));
    await tick();
    const after = w.view();
    t.ok('強制の取り直しが失敗したら、前の一覧を出さず「読めませんでした」を出し、触れなくする',
      after.childHostIds.length === 0 && after.childDisabled === true && after.explanation === failedText && after.summaryNote === failedSummary,
      JSON.stringify(after));
    t.ok('失敗した会話の入れ物は前の一覧を持たない', w.cache.get('s1').status === 'error' && w.cache.get('s1').hosts === undefined, JSON.stringify(w.cache.get('s1')));
    t.ok('失敗でも onChange で描き直しを頼む（「読めませんでした」へ変わる）', w.changed.filter((s) => s === 's1').length === 2, JSON.stringify(w.changed));
    // 失敗のままでも、画面の組み立てが勝手に取り直さない。取り直すのは ensure（開き直し）
    const callsBefore = w.calls.length;
    for (let i = 0; i < 3; i++) w.view();
    await tick();
    t.ok('失敗のまま画面を組み立てても、取り直さない', w.calls.length === callsBefore, JSON.stringify(w.calls));
    fail = false;
    w.cache.ensure('s1');   // 強制でなくても、失敗した会話は取り直す（開き直して試せる）
    await tick();
    t.ok('失敗した会話は、開き直し（ensure）で取り直せて、読めたら一覧に戻る', w.calls.length === callsBefore + 1 && w.view().childHostIds.join() === 'h2' && w.view().childDisabled === false, JSON.stringify({ view: w.view() }));
  }

  // ---- 取り直しが続けて走ったとき、古い返事は捨てる（後から出した方が勝つ）
  {
    const pending = [];
    const w = make(() => new Promise((resolve) => pending.push(resolve)));
    w.cache.ensure('s1', { force: true });
    w.cache.ensure('s1', { force: true });
    pending[1]({ hosts: ['h3'] });
    await tick();
    pending[0]({ hosts: ['h2'] });   // 先に出した古い返事があとから届く
    await tick();
    t.ok('古い返事があとから届いても、新しい返事を上書きしない', JSON.stringify(w.view().childHostIds) === '["h3"]' && w.changed.length === 1, JSON.stringify({ view: w.view(), changed: w.changed }));
  }

  // ---- 一覧未設定（null）は「子への制限なし」。保存の結果（store）は取り直さずにそのまま入る。会話の無い新しいスレッドは []
  {
    const w = make(async () => ({ hosts: null }));
    w.cache.ensure('s1');
    await tick();
    const unrestricted = w.view();
    t.ok('一覧未設定（null）は「子への制限なし」を出し、チェックは付けない（全ホストに展開しない）',
      unrestricted.childHostIds.length === 0 && unrestricted.summaryNote === tr('ui:composer.place.childUnrestricted'), JSON.stringify(unrestricted));
    w.cache.store('s1', ['h3']);
    t.ok('保存した結果はそのまま入れ物に入る（取得は増えない）', JSON.stringify(w.view().childHostIds) === '["h3"]' && w.calls.length === 1, JSON.stringify({ view: w.view(), calls: w.calls.length }));
    const fresh = childHostsView({ cache: w.cache, session: {}, hosts, hasThread: true, savedHosts: undefined });
    const saved = childHostsView({ cache: w.cache, session: {}, hosts, hasThread: true, savedHosts: ['h2', 'hostownzzzzzzzzzzzzl56od73'] });
    t.ok('会話が無い新しいスレッドは、未選択なら []（0 台）。選んでいれば保存した一覧（メインを除く）', fresh.childHostIds.length === 0 && saved.childHostIds.join() === 'h2', JSON.stringify({ fresh, saved }));
    t.ok('ホストが 1 台だけなら触れない', childHostsView({ cache: w.cache, session, hosts: [hosts[0]], hasThread: true }).childDisabled === true);
  }

  await withChannel(async ({ calls, composers, pane, host }) => {
    const { options, view } = composers[1];
    const reads = () => calls.filter(c => c.op === 'sessions.childHosts').map(c => c.args.sessionId);
    t.ok('開いた時に受信先の会話を読む', reads().join() === 's1');
    for (let i = 0; i < 3; i++) { options.placeState(); view.refresh(); }
    t.ok('描き直しでは読み直さない', reads().length === 1);
    const changed = placeChoice => pane.onEvent({ type: 'channelThread', channelId: 'c1', threadId: 'P',
      thread: { threadId: 'P', sessions: { owl: 's1' }, placeChoice } });
    const invoke = host.invoke;
    host.invoke = async (op, args) => {
      const result = await invoke(op, args);
      return op === 'sessions.childHosts' ? { hosts: ['h2'] } : result;
    };
    changed(null);
    changed({ owl: { cwd: 'D:/other' } });
    await tick();
    t.ok('同じ会話は場所が変わった時だけ再取得する', reads().join() === 's1,s1');
    t.ok('開き直す前に「子にも許可」に新しい一覧が反映される', options.placeState().place.childHostIds.join() === 'h2');
    options.place.onOpen();
    t.ok('場所の選択を開くと取り直す', reads().join() === 's1,s1,s1');
  }, { services: { ownHostId: () => 'hostownzzzzzzzzzzzzl56od73', remoteHosts: () => ({ far: { name: 'Far' } }), plusHosts: () => [], workspace: () => null } });

  await withChannel(async ({ composers }) => {
    const { options, view } = composers[1];
    const single = options.placeState();
    t.ok('手元 1 台でも場所の状態は残し、札に使う判定だけを渡す', single?.place?.singleLocal === true && single.place.mainHostId === single.place.localHostId, JSON.stringify(single?.place));
    view.refresh();
    t.ok('手元 1 台と確定したら場所の札はフォルダーだけにする', view.el.querySelector('#thCwdChip')?.hidden === false && !view.el.querySelector('#thCwdChip')?.textContent?.includes('この PC'), JSON.stringify({ hidden: view.el.querySelector('#thCwdChip')?.hidden, text: view.el.querySelector('#thCwdChip')?.textContent }));
  }, { thread: { sessions: { owl: null } }, services: { ownHostId: () => 'hostownzzzzzzzzzzzzl56od73', remoteHosts: () => ({}), plusHosts: () => [], workspace: () => null } });

  // 1 台なら「子にも許可」の読み込み中・制限なし・取得失敗の案内があっても、札はフォルダーだけ
  const singleCases = [
    ['制限なし', async () => ({ hosts: null }), tr('ui:composer.place.childUnrestricted'), tr('ui:composer.place.childUnrestrictedNote')],
    ['取得失敗', async () => { throw new Error('offline'); }, failedSummary, failedText],
  ];
  for (const [label, answer, summaryNote, explanation] of singleCases) {
    await withChannel(async ({ composers, host }) => {
      const { options, view } = composers[1];
      const invoke = host.invoke;
      host.invoke = async (op, args) => op === 'sessions.childHosts' ? answer() : invoke(op, args);
      options.place.onOpen();
      await tick();
      view.refresh();
      const after = options.placeState().place;
      const folder = view.el.querySelector('#thCwdChip .v')?.textContent;
      t.ok(`手元 1 台は${label}の案内があっても札がフォルダーだけ`,
        after.summaryNote === summaryNote && after.explanation === explanation && folder === 'notes', JSON.stringify({ folder, after }));
    }, { thread: { placeChoice: { owl: { cwd: 'D:/work/notes' } } }, services: { ownHostId: () => 'hostownzzzzzzzzzzzzl56od73', remoteHosts: () => ({}), plusHosts: () => [], workspace: () => null } });
  }

  // ほかのホストのスレッドの返信欄は、この画面のホストではなく、そのスレッドのホストを出す
  const FAR = 'pcbzzzzzzzzzzzzzzzzq4kuqxt';
  await withChannel(async ({ composers }) => {
    const { options, view } = composers[1];
    const state = options.placeState();
    view.refresh();
    const chip = view.el.querySelector('#thCwdChip');
    t.ok('ほかのホストのスレッドは、返信欄のメインと札がそのホストになる', state?.hostName === 'Far' && state.place.mainHostId === FAR
      && chip?.textContent.includes('Far') && !chip.textContent.includes('この PC'), JSON.stringify({ state: state?.place, chip: chip?.textContent }));
  }, { thread: { sessions: { owl: null } }, services: { ownHostId: () => 'hostownzzzzzzzzzzzzl56od73', viewHostId: () => FAR, remoteHosts: () => ({ [FAR]: { name: 'Far' } }), plusHosts: () => [], workspace: () => null } });

  // 一覧が届いていない・取得に失敗した間は今の表示のまま。running の知らせ（hostsChanged）は判定が変わった時だけ描き直す
  let plus = null;
  await withChannel(async ({ composers, pane }) => {
    const { view } = composers[1];
    view.refresh();
    const chip = view.el.querySelector('#thCwdChip');
    t.ok('一覧が届いていない・取得に失敗した間は、札にホスト名を残す', chip.textContent.includes('この PC'), chip.textContent);
    chip.dataset.value = 'untouched';
    for (let i = 0; i < 3; i++) pane.hostsChanged();
    t.ok('判定が変わらなければ描き直さない', chip.dataset.value === 'untouched', chip.dataset.value);
    plus = [];
    pane.hostsChanged();
    t.ok('一覧が届いて 1 台と確定したら描き直してフォルダーだけにする', chip.dataset.value !== 'untouched' && !chip.textContent.includes('この PC'), chip.textContent);
    chip.dataset.value = 'untouched';
    pane.hostsChanged();
    t.ok('確定した後も、同じ判定では描き直さない', chip.dataset.value === 'untouched', chip.dataset.value);
    plus = [{ id: 'shared', name: '共有先' }];
    pane.hostsChanged();
    t.ok('後から共有先が増えたら描き直してホスト名を戻す', chip.textContent.includes('この PC'), chip.textContent);
  }, { thread: { sessions: { owl: null } }, services: { ownHostId: () => 'hostownzzzzzzzzzzzzl56od73', remoteHosts: () => ({}), plusHosts: () => plus, workspace: () => null } });
}
