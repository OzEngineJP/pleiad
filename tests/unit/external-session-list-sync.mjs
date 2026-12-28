// 画面側の「外で作った会話」の一覧の扱い（web/session-list-sync.mjs・web/row-origin.mjs）。見本の行はすべて作り物。
// 頼む件数を 1 ページずつ広げるだけで戻さない・続きがあるときだけ読み足す・二重には頼まない・失敗のまま連打しない・
// ほかのホストの一覧は頼まない・作成元の字が日本語と英語で同じ決まりで出ること。
import assert from 'node:assert/strict';
import { createSessionListSync, createSessionListRefresh, EXTERNAL_PAGE } from '../../web/session-list-sync.mjs';
import { createSidebarActions } from '../../web/ui/data/sidebar-actions.mjs';
import { externalPlace, placeLabel, placeTip, placeLine } from '../../web/row-origin.mjs';

export const name = 'external-session-list-sync';
export const title = '外で作った会話の一覧（画面側）: 頼む件数を広げる・続きがあるときだけ読み足す・二重に頼まない・作成元の字';

const tick = () => new Promise(resolve => setImmediate(resolve));

export default async function (t) {
  // ---- 頼む件数
  const sync = createSessionListSync({ externalPage: EXTERNAL_PAGE });
  t.ok('初めに 1 ページぶんを頼む', sync.args().externalLimit === EXTERNAL_PAGE && sync.args().delta === true, JSON.stringify(sync.args()));
  t.ok('ほかのホストの一覧（externalPage なし）は外の会話を頼まない', !('externalLimit' in createSessionListSync().args()));
  const other = createSessionListSync();
  other.widenExternal();
  t.ok('頼まない一覧は広げても頼まない', !('externalLimit' in other.args()));
  sync.widenExternal();
  t.ok('広げると 1 ページずつ増える', sync.args().externalLimit === EXTERNAL_PAGE * 2);
  sync.apply({ seq: 'a.1', full: true, rows: [{ id: 'x' }], externalMore: true });
  t.ok('返事の externalMore で続きがあると分かる', sync.externalMore() === true);
  t.ok('広げた件数は差分の頼み方になっても戻らない', sync.args().externalLimit === EXTERNAL_PAGE * 2 && sync.args().since === 'a.1', JSON.stringify(sync.args()));
  sync.apply({ seq: 'a.2', full: false, rows: [], removed: [], externalMore: false });
  t.ok('続きが無ければ false', sync.externalMore() === false);
  sync.apply({ seq: 'a.3', full: false, rows: [], removed: [], externalMore: true });
  sync.holdExternal();
  t.ok('失敗のあとは、次の返事まで続きを頼まない', sync.externalMore() === false);
  sync.apply([{ id: 'old-shape' }]);
  t.ok('古い形（配列）の返事に続きは無い', sync.externalMore() === false);

  // ---- 読み足し（一覧の終わりまで来たとき）
  const calls = [], loading = [];
  const refresh = createSessionListRefresh({
    list: createSessionListSync({ externalPage: EXTERNAL_PAGE }),
    actions: createSidebarActions((command, args, options) => new Promise((resolve, reject) => calls.push({ command, args, options, resolve, reject }))),
    publishRows() {}, publishPrefs() {}, publishStatuses() {}, publishBackends() {}, publishRunning() {},
    hasBackends: () => false,
    onExternalLoading: () => loading.push(refresh.externalState().loading),
    timeoutMs: 50,
  });
  const take = command => calls.splice(calls.findIndex(call => call.command === command), 1)[0];
  const first = refresh.refresh({ listedOnly: true });
  take('listSessions').resolve({ full: true, seq: 'b.1', rows: [{ id: 'r1' }], externalMore: true });
  await first;
  t.ok('初めの一覧が続きありと言えば、続きの状態になる', refresh.externalState().more === true && refresh.externalState().loading === false);

  const more = refresh.loadMoreExternal();
  assert.equal(refresh.externalState().loading, true);
  const second = refresh.loadMoreExternal();
  await tick();
  t.ok('読み込み中は二重に頼まない', calls.filter(call => call.command === 'listSessions').length === 1);
  const widened = take('listSessions');
  t.ok('1 ページ広げた件数で一覧を取り直す', widened.args.externalLimit === EXTERNAL_PAGE * 2 && widened.args.since === 'b.1', JSON.stringify(widened.args));
  widened.resolve({ seq: 'b.2', full: false, rows: [{ id: 'r2' }], removed: [], externalMore: false });
  await Promise.all([more, second]);
  t.ok('読み込みの前後で画面へ知らせる（loading が立って下りる）', loading.join() === 'true,false', loading.join());
  t.ok('読み切れば続きの状態が下りる', refresh.externalState().more === false && refresh.externalState().loading === false);
  await refresh.loadMoreExternal();
  t.ok('続きが無ければ一覧を頼み直さない', calls.filter(call => call.command === 'listSessions').length === 0, calls.map(call => call.command).join());

  // 失敗: 返事が来なければ続きの状態を下ろして、連打しない
  const failing = [];
  const retry = createSessionListRefresh({
    list: createSessionListSync({ externalPage: EXTERNAL_PAGE }),
    actions: createSidebarActions((command, args) => new Promise((resolve, reject) => failing.push({ command, args, resolve, reject }))),
    publishRows() {}, publishPrefs() {}, publishStatuses() {}, publishBackends() {}, publishRunning() {},
    hasBackends: () => false, timeoutMs: 50,
  });
  const start = retry.refresh({ listedOnly: true });
  failing.shift().resolve({ full: true, seq: 'c.1', rows: [{ id: 'r1' }], externalMore: true });
  await start;
  const attempt = retry.loadMoreExternal();
  await tick();
  failing.shift().reject(new Error('timeout'));
  await tick();
  while (failing.length) failing.shift().reject(new Error('timeout'));
  await attempt;
  t.ok('返事が来なかった読み足しは、続きの状態を下ろして連打しない', retry.externalState().more === false && retry.externalState().loading === false);
  const asked = () => failing.filter(call => call.command === 'listSessions').length;
  const count = asked();
  await retry.loadMoreExternal();
  t.ok('失敗のあとは次の返事まで頼まない', asked() === count, `${count} → ${asked()}`);

  // ---- 起動の返事より先に行だけの取り直しが始まっても、行以外の返事は捨てない
  const pending = [], got = [];
  const boot = createSessionListRefresh({
    list: createSessionListSync({ externalPage: EXTERNAL_PAGE }),
    actions: createSidebarActions((command, args) => new Promise(resolve => pending.push({ command, args, resolve }))),
    publishRows() {}, publishStatuses: () => got.push('statuses'), publishPrefs: () => got.push('prefs'),
    publishBackends: list => got.push(`backends:${list.length}`), publishRunning: () => got.push('running'),
    hasBackends: () => false,
  });
  const answer = (command, value) => pending.splice(pending.findIndex(call => call.command === command), 1)[0].resolve(value);
  const answerRest = async () => {
    answer('listStatuses', []); answer('prefs', {}); answer('backends', [{ id: 'a' }]); answer('running', {});
    await tick();
  };
  const booted = boot.refresh({ listedOnly: true });
  answer('listSessions', { full: true, seq: 'd.1', rows: [], externalMore: true });
  await booted;
  const rowsOnly = boot.loadMoreExternal();
  await answerRest();
  answer('listSessions', { full: false, seq: 'd.2', rows: [], removed: [], externalMore: false });
  await rowsOnly;
  t.ok('行だけの取り直しは、エージェント・状態・設定・実行中の返事を捨てない', got.sort().join() === 'backends:1,prefs,running,statuses', got.join());

  got.length = 0;
  const older = boot.refresh({ listedOnly: true });
  answer('listSessions', { full: true, seq: 'd.3', rows: [] });
  await older;
  const newer = boot.refresh({ listedOnly: true });
  await answerRest();
  t.ok('行以外も頼み直した取り直しは、前の返事を配らない', got.join() === '', got.join());
  answer('listSessions', { full: true, seq: 'd.4', rows: [] });
  await newer;
  boot.invalidate();
  await answerRest();
  t.ok('接続を切り替えた後は、前の接続の返事を配らない', got.join() === '', got.join());

  // ---- 行だけの取り直しが待っている・走っている時の全体の頼みは、行だけで終わらない
  const merging = () => {
    const calls = [];
    const list = createSessionListRefresh({
      actions: createSidebarActions((command, args) => new Promise(resolve => calls.push({ command, args, resolve }))),
      publishRows() {}, publishStatuses() {}, publishPrefs() {}, publishBackends() {}, publishRunning() {},
      hasBackends: () => false,
    });
    const rows = async () => {
      calls.splice(calls.findIndex(call => call.command === 'listSessions'), 1)[0].resolve([]);
      await tick();
    };
    const asked = () => calls.map(call => call.command).filter(command => command !== 'listSessions').sort().join();
    return { list, rows, asked, lists: () => calls.filter(call => call.command === 'listSessions').length };
  };
  const rest = 'backends,listStatuses,prefs,running';
  const only = { sessionsOnly: true, listedOnly: true };

  let m = merging();
  m.list.refresh(only);
  m.list.refresh(only);
  m.list.refresh({ listedOnly: true });
  m.list.refresh(only);
  await m.rows();
  t.ok('待っている行だけの取り直しは、全体の頼みで全体になる', m.lists() === 1 && m.asked() === rest, `${m.lists()} ${m.asked()}`);

  m = merging();
  m.list.refresh(only);
  m.list.refresh({ sharePending: true, listedOnly: true });
  await m.rows();
  t.ok('走っている行だけの取り直しには、全体の頼みは相乗りしない', m.lists() === 1 && m.asked() === rest, `${m.lists()} ${m.asked()}`);

  m = merging();
  m.list.refresh(only);
  m.list.refresh(only);
  m.list.refresh({ sharePending: true, listedOnly: true });
  await m.rows();
  t.ok('行だけの取り直しが走っていて待ってもいる時の全体の頼みも、全体になる', m.lists() === 1 && m.asked() === rest, `${m.lists()} ${m.asked()}`);

  m = merging();
  m.list.refresh({ listedOnly: true });
  m.list.refresh({ sharePending: true, listedOnly: true });
  m.list.refresh({ sharePending: true, ...only });
  t.ok('走っている全体の取り直しには相乗りする（頼みは増えない）', m.lists() === 1 && m.asked() === rest, `${m.lists()} ${m.asked()}`);
  await m.rows();
  t.ok('相乗りだけなら次の取り直しは走らない', m.lists() === 0, `${m.lists()}`);

  // ---- 作成元の字
  t.ok('外で作った会話の場所を返す', externalPlace({ origin: { by: 'external', place: 'vscode' } }) === 'vscode');
  t.ok('Pleiad の会話・自動で走った会話・印の無い行は null', externalPlace({ origin: { by: 'automated', place: 'terminal' } }) === null
    && externalPlace({ origin: { by: 'pleiad' } }) === null && externalPlace({}) === null && externalPlace(null) === null);
  t.ok('知らない場所は unknown に寄せる', externalPlace({ origin: { by: 'external', place: 'mars' } }) === 'unknown' && externalPlace({ origin: { by: 'external' } }) === 'unknown');
  const i18n = await import('../../web/i18n.mjs');
  const original = i18n.lang;
  try {
    await i18n.setLanguage('ja');
    t.ok('日本語: 場所だけを言う', ['terminal', 'app', 'vscode', 'unknown'].map(placeLabel).join('|') === 'ターミナル|アプリ|VS Code|Pleiad の外', ['terminal', 'app', 'vscode', 'unknown'].map(placeLabel).join('|'));
    t.ok('日本語: hover はエージェント名を添える', placeTip('Claude', 'terminal') === 'Pleiad の外で作った会話（Claude のターミナル）', placeTip('Claude', 'terminal'));
    t.ok('日本語: 会話の頭の行', placeLine('Codex', 'vscode') === 'Codex の VS Code で作った会話' && placeLine('Codex', 'unknown') === 'Pleiad の外で作った会話');
    await i18n.setLanguage('en');
    t.ok('英語も同じ 4 つの場所を持つ（キーが欠けない）', ['terminal', 'app', 'vscode', 'unknown'].every(place => placeLabel(place) && !placeLabel(place).startsWith('session.origin') && placeTip('Claude', place) && placeLine('Claude', place) && !placeLine('Claude', place).startsWith('session.origin')));
  } finally {
    await i18n.setLanguage(original);
  }
}
