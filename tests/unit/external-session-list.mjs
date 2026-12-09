// 外で作った会話を、画面の一覧へ出す（core/session-list.mjs）。見本の会話はすべて作り物。
// 件数は Pleiad の会話の 100 件とは別にエージェントごとに数え、足りなければ古い方を読み足し、読み切れば止まること。
// 自動で走った会話は数えず出さないこと。浅い読み直しが読み足した分を捨てないこと。Pleiad で続けた会話が外の印を保つこと。
import assert from 'node:assert/strict';
import { createSessionList } from '../../core/session-list.mjs';

export const name = 'external-session-list';
export const title = '外で作った会話の一覧: 件数は別に数える・古い方を読み足す・自動で走った会話は出さない・Pleiad で続けても印が残る';

const TOTAL = 650;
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

async function build(backend, { managed = [], side = {} } = {}) {
  const backends = new Map([[backend.id, backend]]);
  let changed = 0;
  let notify;
  const view = createSessionList({
    backends: [...backends.values()],
    backendOf: id => backends.get(id),
    compose: (b, info = {}, meta, id) => ({ id, backend: b.id, title: info.title ?? null, lastModified: info.lastModified ?? null, origin: info.origin, place: null }),
    isInternal: () => false,
    checkPlace: async () => true,
    onExternalChange: () => { changed++; },
    onPlaceChange: () => {},
  });
  await view.initialize(side, async (callback) => { notify = callback; });
  for (const [id, record] of managed) notify(id, record, undefined);
  await view.reconcile();
  return { view, changes: () => changed, notify };
}

export default async function (t) {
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
}
