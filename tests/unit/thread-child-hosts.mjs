// スレッドの入力欄の「子にも許可」（web/channels/child-hosts.mjs）: 描画から取得を始めない・強制の取り直しが失敗したら前の一覧でなく「読めませんでした」を出す。
// 実ブラウザーでの開閉・保存は tests/browser/bot-thread-cwd.mjs（U-3-3b B）。
import { readFileSync } from 'node:fs';
import { createChildHostsCache, childHostsView } from '../../web/channels/child-hosts.mjs';
import { t as tr } from '../../web/i18n.mjs';

export const name = 'thread-child-hosts';
export const title = 'スレッドの「子にも許可」: 描画で取得しない・取り直しの失敗は前の一覧を出さない・古い返事は捨てる';

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

export default async function (t) {
  const hosts = [{ id: 'local' }, { id: 'h2' }, { id: 'h3' }];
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
    const saved = childHostsView({ cache: w.cache, session: {}, hosts, hasThread: true, savedHosts: ['h2', 'local'] });
    t.ok('会話が無い新しいスレッドは、未選択なら []（0 台）。選んでいれば保存した一覧（メインを除く）', fresh.childHostIds.length === 0 && saved.childHostIds.join() === 'h2', JSON.stringify({ fresh, saved }));
    t.ok('ホストが 1 台だけなら触れない', childHostsView({ cache: w.cache, session, hosts: [hosts[0]], hasThread: true }).childDisabled === true);
  }

  // ---- 呼び出し側（thread.mjs）の配線: 描画の関数（childHostsView・placeState）から取得を始めない。取得は読み終え・開いたとき・知らせのときだけ
  {
    const source = readFileSync(new URL('../../web/channels/thread.mjs', import.meta.url), 'utf8');
    const between = (from, to) => { const a = source.indexOf(from); const b = source.indexOf(to, a); return a >= 0 && b > a ? source.slice(a, b) : ''; };
    const viewBody = between('const childHostsView = ', 'function savePlace');
    const placeBody = between('function placeState()', 'const placeHosts');
    t.ok('thread.mjs の childHostsView・placeState は ensureChildHosts を呼ばない（描画から取得を始めない）',
      viewBody.includes('buildChildHostsView') && placeBody.includes('childHostsView(') && !/ensureChildHosts|childHosts\.ensure/.test(viewBody + placeBody), JSON.stringify({ viewBody: viewBody.slice(0, 80), placeBody: placeBody.slice(0, 80) }));
    const onOpenBody = between('onOpen: () => {', 'onCwd:');
    const loadBody = between('async function load()', 'function loadOlder');
    const threadEventBody = between('channelThread(ev) {', 'sessionsChanged');
    t.ok('ポップを開いたときは強制で取り直す', /ensureChildHosts\(sid, \{ force: true \}\)/.test(onOpenBody), onOpenBody.slice(0, 120));
    t.ok('スレッドを読み終えたときに、受ける会話の分を読んでおく（描画の外）', /ensureChildHosts\(receiverSession\(\)\?\.sessionId\)/.test(loadBody));
    t.ok('知らせ（channelThread）を受けたときは、選びが変わったなら強制・そうでなければ未読の会話だけ読む', /ensureChildHosts\(receiverSession\(\)\?\.sessionId, \{ force: placeChanged \}\)/.test(threadEventBody));
  }
}
