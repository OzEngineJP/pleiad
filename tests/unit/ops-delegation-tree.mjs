// delegation.tasks の木（tree）の読み方。会話ごとの木は、記録（数千件）を全部読まずに索引から子孫だけをたどる。
// 返す行・並び順・項目は、全件を記録に入った順にならべて絞ったときと同じにする（Issue #466）。
import { registry } from '../../core/ops/index.mjs';
import { taskRow } from '../../core/ops/delegation.mjs';
import { createTaskIndex } from '../../core/agent-tasks-index.mjs';
import { narrowDelegation } from '../../core/ops/workspace-scope.mjs';

export const name = 'ops-delegation-tree';
export const title = 'delegation.tasks の tree: 全件を読まず索引で子孫だけを引く・返す行と順は今と同じ・親を複数まとめて指定できる';

const human = { by: 'human', via: 'ui', local: true };
const agent = { by: 'agent', via: 'mcp', sessionId: 'P' };

const record = (taskId, parentSessionId, sessionId, createdAt, over = {}) => ({
  taskId, parentSessionId, sessionId, status: 'completed', backend: 'fake', model: null, cwd: null, createdAt, updatedAt: createdAt,
  title: taskId, result: `result ${taskId}`, resultOffset: 0, resultLength: 3, nextOffset: null, rejections: [],
  instructions: [], queue: [], instructionRevision: 0, ...over,
});

// 記録に入った順。親より先に子が入る並び（tC は tB より前）を含む
const rows = [
  record('tA', 'P', 'S1', 10),
  record('tC', 'S1', 'S2', 20),
  record('tB', 'P', 'S3', 30),
  record('tD', 'S2', 'S4', 40),
  record('tX', 'other', 'S9', 50),
  record('tE', 'S9', null, 60),
  record('tF', 'P', null, 70),
  record('tG', 'S1', 'S5', 80, { status: 'running' }),
];

// 直す前の手順（全件を記録に入った順に、増えなくなるまでなめる）と同じ順。比べる基準
function referenceDescendants(ids) {
  const roots = new Set(ids.filter(Boolean)), seen = new Set(), out = [];
  for (let grew = true; grew;) {
    grew = false;
    for (const r of rows) {
      if (seen.has(r.taskId) || !roots.has(r.parentSessionId)) continue;
      seen.add(r.taskId); out.push(r); grew = true;
      if (r.sessionId) roots.add(r.sessionId);
    }
  }
  return out;
}

function fakeDelegation() {
  const calls = { all: 0, owners: [], descendants: 0 };
  return {
    calls,
    reset() { calls.all = 0; calls.owners.length = 0; calls.descendants = 0; },
    list(owner) {
      if (owner === undefined) { calls.all++; return rows; }
      calls.owners.push(owner);
      return rows.filter((r) => r.parentSessionId === owner);
    },
    descendants(ids) { calls.descendants++; return referenceDescendants(ids); },
    get: (id) => rows.find((r) => r.taskId === id) ?? null,
  };
}

const idsOf = (res) => res.result.tasks?.map((r) => r.taskId).join() ?? res.result.map?.((r) => r.taskId).join();
const run = (who, args, deps) => registry.invoke(who, 'delegation.tasks', args, { locale: 'ja', delegation: deps });

export default async function (t) {
  const d = fakeDelegation();
  const expected = referenceDescendants(['P']).map((r) => r.taskId).join();

  const screen = fakeDelegation();
  screen.screenParent = id => id === 'other' ? 'P' : id;
  const index = createTaskIndex({ get: screen.get, isHot: () => false });
  rows.forEach(index.add);
  screen.screenRoots = roots => index.parentGroups(roots, screen.screenParent);
  screen.byIds = index.byIds;
  const list = screen.list;
  screen.list = owner => Array.isArray(owner) ? index.childrenOfMany(owner) : list(owner);
  const merged = await run(human, { parentSessionIds: ['P', 'other'], tree: true }, screen);
  t.ok('画面は新旧の親から索引で子孫を引き、孫の親は変えない', screen.calls.descendants === 1
    && idsOf(merged) === rows.map(r => r.taskId).join() && merged.result.find(r => r.taskId === 'tX').parentSessionId === 'P'
    && merged.result.find(r => r.taskId === 'tE').parentSessionId === 'S9');
  const current = await run(human, { parentSessionId: 'P', tree: true }, screen);
  t.ok('今の親だけでも前の会話の子と孫が入る', idsOf(current) === idsOf(merged));
  const children = await run(human, { parentSessionId: 'P' }, screen);
  t.ok('画面の直接の子は新旧を合わせて記録順', idsOf(children) === 'tA,tB,tX,tF');
  const cards = await run(human, { taskIds: ['tX', 'tA', 'tX'] }, screen);
  t.ok('指定の行だけを重複なく記録順で引く', idsOf(cards) === 'tA,tX' && cards.result[1].parentSessionId === 'P');
  const scoped = narrowDelegation(screen, id => id === 'P', { workspaceId: 'W', agent: false });
  const allowed = await run(human, { taskIds: ['tX', 'tA'] }, scoped);
  t.ok('指定の行は表示の親に替える前に元の親で権限を絞る', idsOf(allowed) === 'tA');
  const page = await run(human, { parentSessionIds: ['P', 'other'], tree: true, outline: true, page: { size: 2 } }, screen);
  const [now, old] = page.result.groups;
  t.ok('前の親も指定したページで子孫を二重に数えない', now.live === 1 && now.ended === 7
    && old.live + old.ended === 0 && page.result.next === 2 && now.rows.map(r => r.taskId).join() === 'tF,tX');
  t.ok('画面の木・直接の子・指定の行で全記録を読まない', screen.calls.all === 0, JSON.stringify(screen.calls));
  t.ok('表示で記録の親は変わらない', rows.find(r => r.taskId === 'tX').parentSessionId === 'other');

  // ── 木は索引から引く（全件を読まない）──
  d.reset();
  const tree = await run(human, { parentSessionId: 'P', tree: true }, d);
  t.ok(`木は親の会話の子孫だけを、記録に入った順で返す（${expected.split(',').length} 件）`, idsOf(tree) === expected, `${idsOf(tree)} / ${expected}`);
  t.ok('木を読むときに記録を全部読まない（索引から子孫だけをたどる）', d.calls.all === 0 && d.calls.descendants === 1, JSON.stringify(d.calls));
  t.ok('別の会話の子・その孫は混ざらない', !tree.result.some((r) => ['tX', 'tE'].includes(r.taskId)));
  t.ok('孫の下（tD）も、会話の無い行（tF）も含む', ['tA', 'tC', 'tB', 'tD', 'tF', 'tG'].every((id) => tree.result.some((r) => r.taskId === id)));

  // ── 返す項目は今と同じ（画面は結果の本文などを落とし、AI は一覧の短い行）──
  d.reset();
  const same = await run(human, { parentSessionId: 'P', tree: true }, d);
  t.ok('画面に返す木の行は、結果の本文・拒否の記録・続きの位置を載せない', same.result.every((r) => !('result' in r) && !('rejections' in r) && !('resultOffset' in r) && !('nextOffset' in r)));
  d.reset();
  const withoutTree = await run(human, { parentSessionId: 'P' }, d);
  t.ok('tree を付けない（直接の子だけ）ときは、今までどおり結果の本文も返す', withoutTree.result.every((r) => 'result' in r) && withoutTree.result.length === 3);
  d.reset();
  const forAgent = await run(agent, { parentSessionId: 'P', tree: true }, d);
  t.ok('AI に返す木の行は、一覧の短い行（taskRow と同じ欄）', JSON.stringify(Object.keys(forAgent.result.tasks[0])) === JSON.stringify(Object.keys(taskRow(rows[0])))
    && forAgent.result.total === 6 && forAgent.result.tasks.every((r) => !('result' in r)));

  const args = { parentSessionId: 'P', tree: true, limit: 3 };
  const first = await run(agent, args, d);
  const last = await run(agent, { ...args, offset: first.result.nextOffset }, d);
  t.ok('続きから委譲の一覧を重複なく最後まで読める', first.result.nextOffset === 3 && last.result.nextOffset === null
    && JSON.stringify([...first.result.tasks, ...last.result.tasks]) === JSON.stringify(forAgent.result.tasks));

  // ── taskIds・status と重ねる ──
  d.reset();
  const picked = await run(human, { parentSessionId: 'P', tree: true, taskIds: ['tC', 'tB', 'tX'] }, d);
  t.ok('taskIds と重ねると、木の中のその行だけ（別の会話の tX は返らない）', idsOf(picked) === 'tC,tB', idsOf(picked));
  d.reset();
  const running = await run(human, { parentSessionId: 'P', tree: true, status: 'running' }, d);
  t.ok('status と重ねると、木の中のその状態だけ', idsOf(running) === 'tG', idsOf(running));
  t.ok('重ねても記録を全部読まない', d.calls.all === 0);

  // ── 親の会話をまとめて指定する（スレッドの画面が 1 回で読む）──
  d.reset();
  const many = await run(human, { parentSessionIds: ['P', 'other'], tree: true }, d);
  const union = referenceDescendants(['P', 'other']).map((r) => r.taskId).join();
  t.ok(`parentSessionIds でまとめても、全件をなめた順と同じ（${union.split(',').length} 件）`, idsOf(many) === union, `${idsOf(many)} / ${union}`);
  t.ok('まとめて指定しても記録を全部読まない', d.calls.all === 0);
  d.reset();
  const mixed = await run(human, { parentSessionIds: ['P'], parentSessionId: 'other', tree: true }, d);
  t.ok('parentSessionId と parentSessionIds を一緒に書いても和（重複した会話は 1 回）', idsOf(mixed) === union);
  d.reset();
  const direct = await run(human, { parentSessionIds: ['P', 'other'] }, d);
  t.ok('tree を付けないまとめは、それぞれの直接の子（指定した順）', idsOf(direct) === 'tA,tB,tF,tX', idsOf(direct));

  // ── 索引の無い依存（古い試験の偽物）でも、全件から同じ結果を返す ──
  const legacy = { list: (owner) => (owner ? rows.filter((r) => r.parentSessionId === owner) : rows), get: (id) => rows.find((r) => r.taskId === id) ?? null };
  const fallback = await run(human, { parentSessionId: 'P', tree: true }, legacy);
  t.ok('索引（descendants）が無いときは、全件から同じ行・同じ順で返す', idsOf(fallback) === expected, `${idsOf(fallback)} / ${expected}`);

  // ── 入力の形: まとめて指定できるのは 100 会話まで ──
  const shape = registry.get('delegation.tasks').input.shape;
  t.ok('parentSessionIds は任意で、100 会話まで', shape.parentSessionIds.safeParse(Array.from({ length: 100 }, (_, i) => `s${i}`)).success
    && !shape.parentSessionIds.safeParse(Array.from({ length: 101 }, (_, i) => `s${i}`)).success && shape.parentSessionIds.safeParse(undefined).success);
}
