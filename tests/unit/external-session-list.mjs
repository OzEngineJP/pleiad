// 外で作った会話を、画面の一覧へ出す（core/session-list.mjs）。見本の会話はすべて作り物。
// 件数は Pleiad の会話の 100 件とは別にエージェントごとに数え、足りなければ古い方を読み足し、読み切れば止まること。
// 自動で走った会話は数えず出さないこと。浅い読み直しが読み足した分を捨てないこと。Pleiad で続けた会話が外の印を保つこと。
import assert from 'node:assert/strict';
import { OUTSIDE } from '../../core/place/ledger.mjs';
import { createSessionList, EXTERNAL_DEEPEN_GAP_MS, EXTERNAL_DEEPEN_RETRY_MS, searchWithExternal } from '../../core/session-list.mjs';

export const name = 'external-session-list';
export const title = '外で作った会話の一覧: 件数は別に数える・古い方を読み足す・自動で走った会話は出さない・Pleiad で続けても印が残る・数万件でも起動では読み足さず探すときだけ間を空けて読む';

const TOTAL = 650;
const MANY = 30_000;   // 外の会話が数万件ある PC
const at = i => 2_000_000 - i * 1000;   // 新しい順に i が増える

function fakeAgent(id, rows) {
  const asked = [];
  return {
    id, asked, listsExternal: true, nativeListReliable: true,
    rows,
    isDeletedNative: () => false,
    listNativeSessions: async (limit) => { asked.push(limit); return rows.slice(0, limit); },
  };
}

async function build(backend, { managed = [], side = {}, ownsChats, pause } = {}) {
  const backends = new Map([[backend.id, backend]]);
  let changed = 0;
  let notify;
  const view = createSessionList({
    ownsChats, backends: [...backends.values()],
    backendOf: id => backends.get(id),
    compose: (b, info = {}, meta, id) => ({ id, backend: b.id, title: info.title ?? null, lastModified: info.lastModified ?? null, origin: info.origin, place: null }),
    isInternal: () => false,
    checkPlace: async () => true,
    onExternalChange: () => { changed++; },
    onPlaceChange: () => {},
    ...(pause ? { pause } : {}),
  });
  await view.initialize(side, async (callback) => { notify = callback; });
  for (const [id, record] of managed) notify(id, record, undefined);
  await view.reconcile();
  return { view, changes: () => changed, notify };
}

export default async function (t) {
  {
    let at = 'plus:b';
    const { view } = await build(fakeAgent('x', []), {
      ownsChats: (origin = 'pc') => origin === at,
      managed: [
        ['old', { backend: 'x', info: {}, nativeId: 'native' }],
        ['now', { backend: 'x', hold: 'plus:b', info: {} }],
        ['team', { backend: 'x', info: { workspaceId: 'ws-team' } }],
      ],
    });
    assert.deepEqual(view.list().map(r => r.id).sort(), ['now', 'team']);
    assert.ok(!view.get('old') && !view.canSee('native') && !view.canSee('external'));
    at = 'pc';
    assert.ok(view.get('old') && view.canSee('native') && !view.get('now'));
  }
  {
    // 外の会話は、保存先を持たない。出すかどうかは、組ではなく 1 つの判定（OUTSIDE）で決まる
    const rows = Array.from({ length: 3 }, (_, i) => ({ sessionId: `o${i}`, title: `外 ${i}`, lastModified: at(i), origin: { by: 'external', place: 'terminal' } }));
    const outside = fakeAgent('x', Array.from({ length: 600 }, (_, i) => rows[i] ?? { ...rows[0], sessionId: `o${i}`, lastModified: at(i) }));
    let shows = true;
    const { view } = await build(outside, { ownsChats: origin => (origin === OUTSIDE ? shows : origin === 'plus:a'),
      managed: [['old', { backend: 'x', info: {}, nativeId: 'o1' }], ['now', { backend: 'x', hold: 'plus:a', info: {} }]], side: { o2: { hold: 'server:s', backend: 'x' } } });
    const ids = () => view.list({ externalLimit: 3 }).map(r => r.id).sort().join();
    t.ok('外の会話は、保存先がどこでも一覧に出る。Pleiad の記録がある物は、その保存先の時だけ', ids() === 'now,o0,o3,o4' && view.canSee('o0') && !view.canSee('o1') && !view.canSee('o2') && view.externalMore(3), ids());
    shows = false;
    const asked = outside.asked.length;
    await view.ensureExternal(700, { workspaceId: null });
    await view.ensureAll({ workspaceId: null });
    t.ok('出さない人には、一覧にも、開く時も、続きの知らせにも出さず、読み足しもしない', ids() === 'now' && !view.canSee('o0') && !view.get('o0') && !view.externalMore(3) && !view.externalUnread({ workspaceId: null })
      && !view.statusRows(outside).some(row => row.sessionId === 'o0') && outside.asked.length === asked, ids());
  }
  // 5 件ごとに Pleiad の会話（印なし）・7 件ごとに自動で走った会話・残りは人が外で作った会話
  const kind = i => (i % 5 === 0 ? 'pleiad' : i % 7 === 3 ? 'automated' : 'external');
  const rows = Array.from({ length: TOTAL }, (_, i) => ({
    sessionId: `s${i}`, title: `会話 ${i}`, lastModified: at(i),
    ...(kind(i) === 'pleiad' ? {} : { origin: { by: kind(i), place: 'terminal' } }),
  }));
  const agent = fakeAgent('claude', rows);
  const { view, changes } = await build(agent);
  const external = row => row.origin?.by === 'external';
  const within = (n, by) => rows.slice(0, n).filter(row => (by === 'pleiad' ? !row.origin : row.origin?.by === by)).length;

  // ---- 初めの読み（500 件）
  const plain = view.list();
  t.ok('外の印の無い行（Pleiad の会話）は 100 件まで出す', plain.length === 100 && plain.every(row => !row.origin), String(plain.length));
  t.ok('externalLimit が 0 なら外の会話は出さない', view.list({ externalLimit: 0 }).every(row => !row.origin));
  const some = view.list({ externalLimit: 30 });
  t.ok('外の会話を 30 件まで、新しい方から出す', some.filter(external).length === 30
    && some.filter(external).map(row => row.id).join() === rows.filter(row => row.origin?.by === 'external').slice(0, 30).map(row => row.sessionId).join());
  t.ok('Pleiad の会話の 100 件は外の会話に押し出されない', some.filter(row => !row.origin).length === 100);
  t.ok('並びは最後の更新の新しい順', some.every((row, i) => i === 0 || some[i - 1].lastModified >= row.lastModified));
  t.ok('自動で走った会話は数えず出さない', !view.list({ externalLimit: 1000 }).some(row => row.origin?.by === 'automated'));
  const withAuto = view.list({ externalLimit: 30, automated: true });
  t.ok('automated を付けると、自動で走った会話も数に入れて出す', withAuto.filter(row => row.origin).length === 30 && withAuto.some(row => row.origin?.by === 'automated'));
  t.ok('limit を NORMAL より大きくすると、読み込んだ全部', view.list({ limit: 1000, automated: true }).length === 500);

  // ---- 読み足し
  const loaded = view.list({ externalLimit: 10_000 }).filter(external).length;
  t.ok('初めに読んだ分の外の会話は 500 件のうち数えた分', loaded === within(500, 'external'), `${loaded}`);
  t.ok('読み切っていないので、続きがある', view.externalMore(10_000) === true);
  t.ok('出す分より読み込んだ分が多ければ、続きがある', view.externalMore(5) === true);
  const beforeOrg = agent.asked.length;
  await view.ensureExternal(loaded + 20, { workspaceId: 'ws-team' });
  t.ok('組織のワークスペースでは外の会話の読み足しを始めない', agent.asked.length === beforeOrg, agent.asked.join());
  t.ok('組織のワークスペースでは外の会話の続きは無い（一覧にも出ない）',
    view.externalMore(10_000, { workspaceId: 'ws-team' }) === false
    && view.list({ workspaceId: 'ws-team', externalLimit: 10_000 }).filter(external).length === 0);
  t.ok('個人のワークスペースでは今までどおり続きがある', view.externalMore(10_000, { workspaceId: null }) === true);
  await view.ensureExternal(loaded + 20);
  t.ok('足りなければ読む範囲を倍にして読み足す', agent.asked.at(-1) === 1000 && agent.asked.length === 2, agent.asked.join());
  t.ok('読み足した分が画面へ知らされる', changes() >= 1);
  const more = view.list({ externalLimit: loaded + 20 }).filter(external).length;
  t.ok('読み足した後、望んだ件数まで出る', more === loaded + 20, `${more}`);
  await view.ensureExternal(loaded + 20);
  t.ok('もう足りていれば読み直さない', agent.asked.length === 2, agent.asked.join());

  // 浅い読み直し（ふだんの 10 秒ごと）が、読み足した分を捨てない
  await view.reconcile();
  t.ok('浅い読み直しのあとも、読み足した分が残る', view.list({ externalLimit: loaded + 20 }).filter(external).length === loaded + 20);
  t.ok('浅い読みが届く新しい側は、浅い読みが正本', view.list({ externalLimit: 10_000 }).filter(external).slice(0, 5).map(row => row.id).join()
    === rows.filter(row => row.origin?.by === 'external').slice(0, 5).map(row => row.sessionId).join());

  // 読み切る: 1000 件の読みで 650 件しか返らない = これより古い会話は無い
  await view.ensureAll();
  t.ok('全部読み込む（650 件で読み切る）', view.list({ externalLimit: 10_000 }).filter(external).length === within(TOTAL, 'external'));
  t.ok('読み切れば続きは無い', view.externalMore(10_000) === false);
  const asked = agent.asked.length;
  await view.ensureAll();
  await view.ensureExternal(1_000_000);
  t.ok('読み切った後は読みに行かない', agent.asked.length === asked, agent.asked.join());
  t.ok('読み切っても、出す件数を超えて読み込んでいれば続きがある', view.externalMore(10) === true);

  // ---- 古い会話が動いたら、その会話は新しい側へ（ふだんの読み直しが正本）
  assert.equal(rows[601].origin?.by, 'external');
  rows[601] = { ...rows[601], lastModified: at(-1) };
  rows.sort((a, b) => b.lastModified - a.lastModified);
  await view.reconcile();
  t.ok('古い会話が更新されたら、先頭へ上がる', view.list({ externalLimit: 5 }).find(row => row.origin)?.id === 's601', view.list({ externalLimit: 5 }).find(row => row.origin)?.id);

  // ---- Pleiad で続けた会話は、元の外の印を保つ
  const ext = fakeAgent('claude', [
    { sessionId: 'x1', title: '外で始めた', lastModified: at(0), origin: { by: 'external', place: 'vscode' } },
    { sessionId: 'x2', title: 'もう一つ', lastModified: at(1), origin: { by: 'external', place: 'terminal' } },
  ]);
  const record = { backend: 'claude', nativeId: 'x1', info: { title: '外で始めた', lastModified: at(0) } };
  const held = await build(ext, { managed: [['m1', record]] });
  t.ok('続けた会話の行に、元の外の印が付く', held.view.get('m1')?.origin?.place === 'vscode', JSON.stringify(held.view.get('m1')?.origin));
  t.ok('続けた会話は Pleiad の一覧に常に出る（externalLimit 0 でも）', held.view.list({ externalLimit: 0 }).some(row => row.id === 'm1'));
  t.ok('続けた会話は外の会話として二重に数えない', held.view.list({ externalLimit: 10 }).filter(row => row.id === 'x1').length === 0);
  ext.rows.shift();   // 元の行が読み込みの外へ
  await held.view.reconcile();
  t.ok('元の行が読み込みの範囲から外れても、印は残る', held.view.get('m1')?.origin?.place === 'vscode', JSON.stringify(held.view.get('m1')?.origin));
  assert.ok(held.view.get('m1'));

  // ---- どのエージェントの会話かの覚え（side の backend。会話を開く・検索の索引が付ける）が付いても、外の会話は件数の指定に従う
  const stamped = fakeAgent('claude', [
    { sessionId: 'y1', title: '外 1', lastModified: at(0), origin: { by: 'external', place: 'terminal' } },
    { sessionId: 'y2', title: '外 2', lastModified: at(1), origin: { by: 'external', place: 'terminal' } },
    { sessionId: 'y3', title: '自動', lastModified: at(2), origin: { by: 'automated', place: 'terminal' } },
    { sessionId: 'y4', title: 'Pleiad の会話', lastModified: at(3) },
  ]);
  const remembered = await build(stamped, { side: Object.fromEntries(['y1', 'y2', 'y3', 'y4'].map(id => [id, { backend: 'claude' }])) });
  const shownIds = args => remembered.view.list(args).map(row => row.id).join();
  t.ok('覚えが付いた外の会話も、externalLimit まで（新しい方から）しか出ない', shownIds({ externalLimit: 1 }) === 'y1,y4', shownIds({ externalLimit: 1 }));
  t.ok('覚えが付いても、自動で走った会話は出さない', shownIds({ externalLimit: 10 }) === 'y1,y2,y4' && shownIds({ externalLimit: 10, automated: true }) === 'y1,y2,y3,y4');
  t.ok('externalLimit が 0 なら、覚えが付いた外の会話も出ない（Pleiad の会話は出る）', shownIds({ externalLimit: 0 }) === 'y4', shownIds({ externalLimit: 0 }));
  t.ok('覚えが付いた外の会話も数に入る（続きの有無・読み足しの数え方）', remembered.view.externalMore(1) === true && remembered.view.externalMore(2) === false);

  // ---- 外を持たないエージェントは読み足さない
  const plainAgent = { ...fakeAgent('fake', []), listsExternal: false };
  const flat = await build(plainAgent);
  await flat.view.ensureExternal(100);
  t.ok('外の会話を持たないエージェントは読み足さない・続きも無い', plainAgent.asked.length === 1 && flat.view.externalMore(0) === false, plainAgent.asked.join());

  // ---- 時刻の読めない行（agy の要約 DB で last_modified_time が読めない行は lastModified: null。源は新しい順の最後に並べる）
  // 前の版は、浅い読み直しで読み足した時刻の無い行を落とし、次の読み足しで戻していた（一覧で点滅する）
  const agyRows = Array.from({ length: 1000 }, (_, i) => ({
    sessionId: `n${i}`, title: `外 ${i}`, lastModified: i < 300 ? at(i) : null, origin: { by: 'external', place: 'terminal' },
  }));
  const agy = fakeAgent('antigravity', agyRows);
  const timeless = await build(agy);
  const timelessCount = () => timeless.view.list({ externalLimit: 10_000 }).filter(external).length;
  await timeless.view.ensureExternal(1000);
  t.ok('読み足しで、時刻の読めない古い行まで読む', timelessCount() === 1000 && agy.asked.join() === '500,1000', `${timelessCount()} ${agy.asked.join()}`);
  await timeless.view.reconcile();
  t.ok('浅い読み直しのあとも、読み足した時刻の読めない行を落とさない（一覧で点滅しない）', timelessCount() === 1000, String(timelessCount()));
  agyRows.splice(0, 300);   // 時刻の読める行が消え、浅い読みは時刻の読めない行だけで埋まる
  await timeless.view.reconcile();
  t.ok('浅い読みに時刻の読める行が無ければ、消えた時刻の読める行は残さない（古い行を全部残さない）',
    timelessCount() === 700 && !timeless.view.list({ externalLimit: 10_000 }).some(row => row.lastModified !== null), String(timelessCount()));

  // ---- 外の会話が数万件: 起動では読み足さない。人が探したとき（ensureAll）だけ、読む範囲を倍にして、回と回の間を空けて読む
  // 検索の索引の一覧（起動の 3 秒後。core/server.mjs の sessionSearch の listSessions）は list({ limit: 500 }) で、読み込み済みの分しか見ない。
  // 前の版は、この一覧が ensureAll を呼び、数万件を読み切るまで間を空けずに読み続けた（起動直後の主スレッドを、1 つの塊で握った）
  const manyRows = Array.from({ length: MANY }, (_, i) => ({
    sessionId: `m${i}`, title: `外 ${i}`, lastModified: at(i), origin: { by: 'external', place: 'terminal' },
  }));
  const pauses = [];
  const pauseCalls = ms => { pauses.push(ms); return Promise.resolve(); };
  const many = fakeAgent('antigravity', manyRows);
  const big = await build(many, { pause: pauseCalls });
  t.ok('起動の読みは 500 件だけ', many.asked.join() === '500' && big.view.list({ limit: 500 }).length === 500, many.asked.join());
  const listed = big.view.list({ limit: 500 });
  t.ok('起動の 3 秒後の検索の一覧は、読み込み済みの分だけで、読み足さない（外の会話が 3 万件あっても）',
    listed.length === 500 && many.asked.join() === '500' && pauses.length === 0, `${listed.length} ${many.asked.join()}`);
  t.ok('まだ読み切っていないので、続きがある', big.view.externalMore(10) === true);

  await big.view.ensureAll();
  t.ok('探したとき（ensureAll）は、読む範囲を倍にして読み切るまで読み足す（3 万件）',
    many.asked.join() === '500,1000,2000,4000,8000,16000,32000' && big.view.list({ limit: 100_000 }).length === MANY, many.asked.join());
  t.ok('読み直しの回と回の間（5 回）に、EXTERNAL_DEEPEN_GAP_MS を空けて主スレッドを譲る（最初の回の前は空けない）',
    pauses.length === 5 && pauses.every(ms => ms === EXTERNAL_DEEPEN_GAP_MS) && EXTERNAL_DEEPEN_GAP_MS > 0, pauses.join());
  t.ok('読み切れば続きは無い', big.view.externalMore(100_000) === false);

  // 同時に何度探しても、読み足しは 1 本にまとまる（読み直しの回を重ねない）
  const shared = fakeAgent('antigravity', manyRows);
  const sharedPauses = [];
  const crowd = await build(shared, { pause: ms => { sharedPauses.push(ms); return Promise.resolve(); } });
  await Promise.all([crowd.view.ensureAll(), crowd.view.ensureAll(), crowd.view.ensureAll()]);
  t.ok('同時に 3 回 ensureAll しても、読む回は 1 本分（500 → 32000 の 6 回）、間も 5 回だけ',
    shared.asked.join() === '500,1000,2000,4000,8000,16000,32000' && sharedPauses.length === 5, `${shared.asked.join()} / ${sharedPauses.length}`);
  await crowd.view.ensureAll();
  t.ok('読み切った後の ensureAll は読みに行かない・間も空けない', shared.asked.length === 7 && sharedPauses.length === 5, `${shared.asked.length} / ${sharedPauses.length}`);

  // 画面の読み足し（ensureExternal。人が一覧の続きを待っている）は、間を空けない
  const screen = fakeAgent('antigravity', manyRows);
  const screenPauses = [];
  const waiting = await build(screen, { pause: ms => { screenPauses.push(ms); return Promise.resolve(); } });
  await waiting.view.ensureExternal(3000);
  t.ok('画面の読み足し（3000 件まで）は間を空けずに読む', screen.asked.join() === '500,1000,2000,4000' && screenPauses.length === 0, `${screen.asked.join()} / ${screenPauses.length}`);

  // 間にほかの回が読み切ってしまったら、残りの間・読みは省く
  const raced = fakeAgent('antigravity', manyRows.slice(0, 700));
  const racedPauses = [];
  const racing = await build(raced, { pause: ms => { racedPauses.push(ms); return Promise.resolve(); } });
  await racing.view.ensureAll();
  t.ok('途中で読み切れば、そこで止まる（700 件: 500 → 1000 の 1 回で終わり、間は空けない）',
    raced.asked.join() === '500,1000' && racedPauses.length === 0 && racing.view.externalMore(100_000) === false, `${raced.asked.join()} / ${racedPauses.length}`);

  // ---- 古い方が読めない（深い読みが投げる）: 頼み直さない。前の版は読み切っていない扱いのまま externalMore が true で、
  // 画面が一覧の終わりで 4 秒ごとに続きを頼み、そのたびに同じ深い読みをやり直した
  const broken = fakeAgent('codex', manyRows);
  const shallow = broken.listNativeSessions;
  broken.listNativeSessions = async (limit) => {
    if (limit > 500) { broken.asked.push(limit); throw new Error('Incomplete thread list'); }
    return shallow(limit);
  };
  const failing = await build(broken);
  await failing.view.ensureExternal(1000);
  t.ok('深い読みが投げても、ensureExternal は投げずに終わる', broken.asked.join() === '500,1000', broken.asked.join());
  t.ok('読めない深さがあれば、続きは無いものとして画面に頼ませない', failing.view.externalMore(1000) === false);
  await failing.view.ensureExternal(1000);
  await failing.view.ensureAll();
  t.ok('読めなかった深さを頼み直さない（画面の読み足し・探すときの読み込みとも）', broken.asked.join() === '500,1000', broken.asked.join());
  await failing.view.reconcile();
  t.ok('ふだんの読み直し（500 件）は続け、読み込んだ行も残る', broken.asked.join() === '500,1000,500'
    && failing.view.list({ externalLimit: 10_000 }).filter(external).length === 500, broken.asked.join());
  // ふだんの読み直しは読み切ったかを読み直した深さで決め直す。読めなかった深さの覚えまで消すと、10 秒ごとに画面がまた頼み、同じ深い読みが投げ続ける
  await failing.view.ensureExternal(1000);
  t.ok('ふだんの読み直しの後も、読めなかった深さは頼み直さず、続きは無いものとして出す',
    failing.view.externalMore(1000) === false && broken.asked.join() === '500,1000,500', broken.asked.join());

  // ---- 一度だけ投げた（一時的な失敗）: 読み切りとは分ける。待ちの間は頼み直さず、検索は部分結果。待ちが明ければ読み足す
  // 前の版は、1 回の失敗で読み切ったものとして扱い、次に起動するまで古い方を読まず、検索も「全部探した」と返した
  let clock = 1_000_000;
  const flaky = fakeAgent('codex', manyRows);
  const healthy = flaky.listNativeSessions;
  let failOnce = true;
  flaky.listNativeSessions = async (limit) => {
    if (limit === 2000 && failOnce) { failOnce = false; flaky.asked.push(limit); throw new Error('Incomplete thread list'); }
    return healthy(limit);
  };
  const searched = [];
  const selected = fakeAgent('claude', manyRows.slice(0, 600).map(row => ({ ...row, sessionId: 'c' + row.sessionId })));
  const backendsOf = new Map([[flaky.id, flaky], [selected.id, selected]]);
  const once = createSessionList({
    backends: [...backendsOf.values()], backendOf: id => backendsOf.get(id),
    compose: (b, info = {}, meta, id) => ({ id, backend: b.id, title: info.title ?? null, lastModified: info.lastModified ?? null, origin: info.origin, place: null }),
    isInternal: () => false, checkPlace: async () => true, onExternalChange: () => {}, onPlaceChange: () => {},
    pause: () => Promise.resolve(), now: () => clock,
  });
  await once.initialize({}, async () => {});
  await once.reconcile();
  const search = (input = { query: '外' }, workspaceId) => searchWithExternal({
    view: once, search: async () => { searched.push(input); return { total: 0, partial: false, sessions: [] }; },
  }, input, workspaceId);
  const settle = () => new Promise(resolve => setImmediate(resolve));

  const claudeOnly = { query: '外', filters: { backends: ['claude'] } };
  const first = await search(claudeOnly);
  await settle();
  t.ok('両方に未読があるとき、Claude だけの検索は部分結果を返し Claude だけを読み足す',
    first.partial === true && selected.asked.join() === '500,1000' && flaky.asked.join() === '500');
  t.ok('Claude を読み切れば Codex の未読は部分結果にしない', (await search(claudeOnly)).partial === false);
  searched.length = 0;
  await once.ensureAll();
  t.ok('一度だけ投げた: 500 → 1000 → 2000（投げた）で止まる', flaky.asked.join() === '500,1000,2000', flaky.asked.join());
  t.ok('投げた源は、待ちの間は続きを画面に頼ませない（10 秒ごとの取り直しで頼み直さない）', once.externalMore(100_000) === false);
  t.ok('投げた源は読み切りではない（古い方の未読が残る）', once.externalUnread() === true);
  await once.reconcile();
  await once.ensureExternal(100_000);
  const heldSearch = await search();
  await settle();
  t.ok('待ちの間は、ふだんの読み直し（500）が通った後も、画面の読み足し・探すときの読み込みで深い読みを頼み直さない',
    flaky.asked.join() === '500,1000,2000,500' && once.externalMore(100_000) === false, flaky.asked.join());
  t.ok('待ちの間の会話の検索は部分結果（partial）', heldSearch.partial === true && searched.length === 1);
  t.ok('Pleiad の会話だけを探すときは、外の未読で部分結果にしない', (await search({ query: '外', filters: { origin: 'pleiad' } })).partial === false);
  t.ok('組織のワークスペースで探すときは、外の未読で部分結果にしない', (await search({ query: '外' }, 'ws-team')).partial === false);
  await settle();

  clock += EXTERNAL_DEEPEN_RETRY_MS;
  t.ok('待ちが明ければ、続きがあると画面に伝える', once.externalMore(100_000) === true);
  await search();
  await settle();
  await once.ensureAll();
  t.ok('待ちが明けた後は、探すときの読み込みが、投げた深さから読み切るまで読み足す',
    flaky.asked.join() === '500,1000,2000,500,2000,4000,8000,16000,32000' && once.list({ limit: 100_000 }).length === MANY + selected.rows.length, flaky.asked.join());
  t.ok('読み切れば、外の未読は無く、検索は部分結果にしない', once.externalUnread() === false && (await search()).partial === false
    && once.externalMore(100_000) === false);
}
