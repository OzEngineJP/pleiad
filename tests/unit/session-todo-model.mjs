// 会話の ToDo の面の計算（web/session-todo-model.mjs）: リストとフローの切り替え・依存の正規化・輪の判定・
// todos.update の差分・リストとフローの配置（完了の束）・成果物のリンクの名前と場所（プルリクエストの見分け）・
// 通知から項目を見せる頼みの受け渡し（web/todo-reveal.mjs）
import assert from 'node:assert/strict';
import {
  afterMap, isFlowGraph, materialize, topoOrder, normalizeAfter, afterWithout, reaches, kindOf, leaves,
  changesFor, layoutList, layoutFlow, flowViewport, linkParts, linkInput, pullRequestNumber,
} from '../../web/session-todo-model.mjs';
import { requestTodoReveal, peekTodoReveal, takeTodoReveal, onTodoReveal } from '../../web/todo-reveal.mjs';

export const name = 'session-todo-model';
export const title = '会話の ToDo の面: リスト ⇄ フロー・依存の正規化・輪・更新の差分・配置・完了の束・リンクの名前';

const it = (id, after = [], status = 'todo', extra = {}) => ({ id, text: id, status, after, links: [], ...extra });
const K = { NW: 164, MAXW: 280, SW: 112, SH: 28, GX: 12, GY: 32 };

export default async function (t) {
  // リストとフロー
  assert.equal(isFlowGraph([]), false);
  assert.equal(isFlowGraph([it('a')]), false);
  assert.equal(isFlowGraph([it('a'), it('b'), it('c')]), false, '依存が無ければリスト');
  assert.equal(isFlowGraph([it('a'), it('b', ['a']), it('c', ['b'])]), false, '並びどおりの 1 本道はリスト');
  assert.equal(isFlowGraph([it('a'), it('b', ['a']), it('c', ['a'])]), true, '枝分かれはフロー');
  assert.equal(isFlowGraph([it('a'), it('b'), it('c', ['a', 'b'])]), true, '合流はフロー');
  assert.equal(isFlowGraph([it('a'), it('b', ['a']), it('c')]), false, '依存 1 本と単独の項目はリスト');
  assert.equal(isFlowGraph([it('a', [], 'done'), it('b', ['a']), it('c', ['a'])]), false, '完了を起点とする枝分かれはリスト');
  assert.equal(isFlowGraph([it('a', [], 'done'), it('b'), it('c', ['a', 'b'])]), false, '合流には未完了の依存元が 2 件必要');
  assert.equal(isFlowGraph([it('a'), it('b', ['a'], 'done'), it('c', ['a'])]), false, '枝分かれには未完了の行き先が 2 件必要');
  assert.equal(isFlowGraph([it('a', [], 'doing'), it('b', ['a']), it('c', ['a'])]), true, '進行中は未完了に含める');
  assert.equal(isFlowGraph([it('a'), it('b', ['x'])]), false, '無い項目への依存は数えない');
  t.ok('未完了の項目どうしの枝分かれ・合流だけフローを自動で開く', true);

  // 依存の表
  const am = afterMap([it('a', ['a', 'zz']), it('b', ['a', 'a'])]);
  assert.deepEqual(am.get('a'), []);
  assert.deepEqual(am.get('b'), ['a']);
  const chainMap = materialize([it('a'), it('b'), it('c')]);
  assert.deepEqual([...chainMap.values()], [[], ['a'], ['b']], 'リストは並びの 1 本道');
  assert.deepEqual([...materialize([it('a', [], 'done'), it('b', ['a']), it('c', ['a'])]).values()],
    [[], ['a'], ['a']], '完了を起点とする枝分かれも編集時は依存を保つ');
  t.ok('依存の表は今ある項目だけ・自分と重なりを外し、リストは並びの 1 本道として扱う', true);

  // 先に終える順
  const items = [it('c', ['b']), it('a'), it('b', ['a'])];
  assert.deepEqual(topoOrder(items, afterMap(items)).map(i => i.id), ['a', 'b', 'c']);
  const loop = [it('x', ['y']), it('y', ['x']), it('z')];
  assert.deepEqual(topoOrder(loop, afterMap(loop)).map(i => i.id), ['z', 'x', 'y'], '輪の残りは元の順で後ろへ');
  t.ok('先に終える項目から並べ直し、輪の残りは後ろへ', true);

  // 正規化
  const list3 = [it('a'), it('b'), it('c')];
  let n = normalizeAfter(list3, new Map([['a', []], ['b', ['a']], ['c', ['b']]]));
  assert.deepEqual(n.order, ['a', 'b', 'c']);
  assert.ok([...n.after.values()].every(d => d.length === 0), '1 本道になったら依存を全部外す');
  n = normalizeAfter(list3, new Map([['a', []], ['b', ['a']], ['c', ['a']]]));
  assert.deepEqual(n.after.get('c'), ['a'], '枝分かれは残す');
  n = normalizeAfter(list3, new Map([['a', ['c']], ['b', []], ['c', ['b']]]));
  assert.deepEqual(n.order, ['b', 'c', 'a'], '依存の順に並べ直す');
  t.ok('正規化: 先に終える順に並べ、1 本道ならリストへ戻す', true);

  // 輪の判定
  const deps = new Map([['a', []], ['b', ['a']], ['c', ['b']]]);
  assert.equal(reaches('c', 'a', deps), true);
  assert.equal(reaches('a', 'c', deps), false);
  t.ok('間を挟んだ依存をたどれる（輪になる依存を選べなくする）', true);

  // 2 台が別々に足した待つ順は、輪になって残ることがある
  const loopOf = (status, ...more) => [it('x', ['y'], status), it('y', ['x'], status), ...more];
  const ringed = loopOf('todo', it('z'));
  n = normalizeAfter(ringed, afterMap(ringed));
  assert.deepEqual([n.after.get('x'), n.after.get('y')], [['y'], ['x']], '輪と単独の項目を、1 本道と見なして外さない');
  const height0 = () => 34;
  for (const status of ['todo', 'done']) {
    const nine = Array.from({ length: 9 }, (_, i) => it(`n${i}`, i ? [`n${i - 1}`] : ['y'], status));
    const three = [it('p', ['r'], status), it('q', ['p'], status), it('r', ['q'], status)];
    for (const list of [loopOf(status), loopOf(status, ...nine), three, [...three, it('s', ['r'])]]) {
      const d = afterMap(list), drawn = layoutFlow(list, d, 344, K, height0);
      assert.ok(list.every(({ id }) => drawn.R.has(id)));
      assert.ok(drawn.E.every(e => e.a !== e.b && Number.isFinite(e.inlet) && drawn.R.has(e.a) && drawn.R.has(e.b)));
      assert.equal(Math.min(...[...drawn.R.values()].map(r => r.y)), 0);
      assert.equal(layoutList(list, 344, height0, 2, d, { fold: true }).R.size >= list.length, true);
    }
  }
  t.ok('輪があっても、全部の項目と線を配置できる（全部が完了でも終わる）', true);
  const chain3 = [it('p'), it('q', ['p']), it('r', ['q'])];
  assert.deepEqual([...afterWithout(chain3, afterMap(chain3), 'q')], [['p', []], ['r', ['p']]], '間の項目を消すと、前後をつなぐ');
  const loop3 = [it('p', ['r']), it('q', ['p']), it('r', ['q'])];
  assert.deepEqual([...afterWithout(loop3, afterMap(loop3), 'q')], [['p', ['r']], ['r', []]], '輪の項目を消したら、つなぎ直しで輪を作らない');
  t.ok('項目を消した後のつなぎ直しは、輪を作らない', true);

  // 印
  assert.equal(kindOf(it('a', [], 'done'), true), 'done');
  assert.equal(kindOf(it('a', [], 'doing'), false), 'doing');
  assert.equal(kindOf(it('a', [], 'todo', { waiting: true }), true), 'wait');
  assert.equal(kindOf(it('a', [], 'todo', { waiting: true }), false), 'todo', '待ちはフローのときだけ');
  assert.deepEqual(leaves([it('a'), it('b', ['a']), it('c', ['a'])]), ['b', 'c']);
  t.ok('待ちの印はフローのときだけ。末端は誰からも待たれていない項目', true);

  // todos.update の差分
  const base = [it('a'), it('b'), it('c')];
  assert.deepEqual(changesFor(base, ['a', 'b', 'c'], new Map([['a', []], ['b', []], ['c', []]])), [], '変わらなければ空');
  assert.deepEqual(changesFor(base, ['b', 'a', 'c'], new Map([['a', []], ['b', []], ['c', []]])),
    [{ id: 'b', before: null }, { id: 'a', before: null }, { id: 'c', before: null }], '並びが変われば新しい順に末尾へ送る');
  assert.deepEqual(changesFor(base, ['a', 'b', 'c'], new Map([['a', []], ['b', []], ['c', ['a', 'b']]])),
    [{ id: 'c', after: ['a', 'b'] }], 'after の変わった項目だけ');
  t.ok('並びと after の変更を todos.update の items に直す', true);

  // 配置
  const L = layoutList(base, 300, () => 34, 2);
  assert.equal(L.R.get('b').y, 36);
  assert.equal(L.H, 34 * 3 + 2 * 2);
  assert.equal(layoutList(base, 1000, () => 34, 2).R.get('a').w, 640, 'リストは 640px まで');
  const diamond = [it('a'), it('b', ['a']), it('c', ['a']), it('d', ['b', 'c'])];
  const height = ({ id }) => id === 'b' ? 61 : 37;
  const flow = (items, width = 344, expand = false) => layoutFlow(items, afterMap(items), width, K, height, expand);
  const grid = flow(base);
  assert.deepEqual([...grid.R.keys()], ['a', 'b', 'c']);
  assert.deepEqual([...grid.R.values()].map(r => r.y), [0, 0, 61 + K.GX]);
  assert.equal(grid.R.get('a').x, grid.R.get('c').x, '最後の行は左から詰める');
  assert.deepEqual(grid.E, []);
  const F = flow(diamond);
  assert.equal(F.R.get('a').y, 0);
  assert.equal(F.R.get('b').y, F.R.get('c').y, '同じ段');
  assert.equal(F.R.get('d').y, 37 + 61 + 2 * K.GY);
  assert.equal(F.R.get('c').h, 37);
  assert.equal(F.R.get('b').w, 166);
  assert.equal(flow(diamond, 300).R.get('b').w, K.NW);
  assert.equal(flow(diamond, 624).R.get('b').w, K.MAXW);
  assert.equal(F.E.length, 4);
  assert.equal(new Set(F.E.filter(edge => edge.b === 'd').map(edge => edge.inlet)).size, 2);
  const structured = layoutList(diamond, 340, () => 34, 2, afterMap(diamond));
  assert.deepEqual([...structured.R.values()].map(r => r.x), [0, 16, 16, 0]);
  assert.equal(structured.R.get('b').w, 324);
  t.ok('リストは分岐で字下げし、合流で元に戻す。フローは合流の入口を分ける', true);
  assert.ok(F.R.get('b').x < F.R.get('c').x, '段の中は並びの順');
  const singleItems = Array.from({ length: 12 }, (_, i) => it(`single-${i}`));
  const mixed = [singleItems[0], ...diamond, ...singleItems.slice(1)];
  for (const [width, columns] of [[344, 2], [624, 3], [850, 4], [1024, 5], [1570, 6]]) {
    const model = flow(mixed, width);
    const firstRowY = model.R.get(singleItems[0].id).y;
    assert.ok(firstRowY > model.R.get('d').y + model.R.get('d').h);
    assert.equal(model.CW, width);
    assert.deepEqual(model.E.map(e => e.key), F.E.map(e => e.key));
    const positions = singleItems.map(({ id }) => model.R.get(id));
    assert.equal(positions.filter(r => r.y === firstRowY).length, columns);
    for (const [i, r] of positions.entries()) {
      assert.equal(r.x, positions[i % columns].x);
      if (i >= columns) assert.ok(r.y > positions[i - columns].y);
    }
  }
  const siblings = singleItems.map(({ id }) => it(id, ['a']));
  const wideBranch = flow([it('a'), ...siblings, it('join', siblings.map(i => i.id)), it('alone')]);
  assert.equal(new Set(siblings.map(({ id }) => wideBranch.R.get(id).y)).size, 1, 'つながった同じ段の項目は折り返さない');
  assert.ok(wideBranch.CW > 344);
  assert.equal(wideBranch.E.length, siblings.length * 2);
  t.ok('単独の項目は幅に応じて折り返し、同じ段の枝は横一列に置く', true);
  const bounds = { x0: 20, x1: 1020, y0: 0, y1: 800 };
  assert.deepEqual(flowViewport(bounds, 344, 350, 0.25), { x: -348, y: 0, z: 1 });
  assert.deepEqual(flowViewport(bounds, 1024, 400, 0.25), { x: -8, y: 0, z: 1 });
  assert.deepEqual(flowViewport(bounds, 1024, 400, 0.25, true), { x: 252, y: 0, z: 0.5 });
  assert.equal(flowViewport(bounds, 200, 150, 0.25, true).z, 0.25);
  t.ok('フローは狭い面でも広い面でも等倍で開き、全体を表示するときだけ縮める', true);
  const skip = [it('a'), it('b', ['a']), it('c', ['b']), it('d', ['a', 'c'])];
  const S = flow(skip);
  assert.equal(S.E.find(e => e.key === 'a>d').via.length, 2, '段を跨ぐ線は見えない点を通る');
  const many = [...Array(10)].map((_, i) => it(`n${i}`, i ? [`n${i - 1}`] : [], i < 4 ? 'done' : 'todo'));
  many[2].after = ['n0'];
  many[3].after = ['n1', 'n2'];
  many[4].after = ['n1', 'n3'];
  many[9].after = ['n7']; many[8].after = ['n7'];
  const M = flow(many);
  assert.deepEqual([...M.stacks], [['#done', 4]]);
  assert.deepEqual(many.filter(({ id }) => M.R.get(id).o === 0).map(({ id }) => id), ['n0', 'n1', 'n2', 'n3']);
  assert.deepEqual(M.E.filter(e => e.a === '#done' || e.b === '#done').map(e => e.key), ['#done>n4']);
  assert.equal(M.R.get('#done').w, K.SW);
  assert.equal(M.R.get('#done').h, K.SH);
  assert.equal(M.R.get('n4').y, K.SH + K.GY);
  const expanded = flow(many, 344, true);
  assert.equal(expanded.stacks.size, 0);
  assert.equal(expanded.canFold, true);
  assert.ok(many.every(({ id }) => expanded.R.get(id).o === 1));
  t.ok('10 件の先頭にある分岐と合流をまとめ、外への線を 1 本にし、開くと全件を表示する', true);

  const independent = Array.from({ length: 10 }, (_, i) => it(`n${i}`, i === 9 ? ['n0', 'n5', 'n8'] : [], i < 6 ? 'done' : 'todo'));
  const I = flow(independent);
  assert.deepEqual([...I.stacks], [['#done', 6]]);
  assert.deepEqual(I.E.map(e => e.key), ['#done>n9', 'n8>n9']);
  const expandedIndependent = flow(independent, 344, true);
  assert.equal(expandedIndependent.R.get('n1').y, expandedIndependent.R.get('n2').y);
  assert.ok(expandedIndependent.R.get('n3').y > expandedIndependent.R.get('n2').y);
  assert.deepEqual(expandedIndependent.E.map(e => e.key), ['n0>n9', 'n5>n9', 'n8>n9']);
  assert.equal(flow(independent.slice(0, 8), 344, true).canFold, false);
  t.ok('10 件のうち依存の無い完了 6 件をまとめる。8 件では畳むボタンも出さない', true);

  const short = Array.from({ length: 8 }, (_, i) => it(`short${i}`, i ? [`short${i - 1}`] : [], i < 4 ? 'done' : 'todo'));
  assert.deepEqual([...flow(short).stacks], [['#done:short0', 4]]);
  const later = [...many.slice(0, 5), it('branch', ['n4']), it('other', ['n4']),
    it('later1', ['branch'], 'done'), it('later2', ['later1'], 'done'), it('later3', ['later2'], 'done'),
    it('join', ['other', 'later3'])];
  const foldedLater = flow(later);
  assert.deepEqual([...foldedLater.stacks], [['#done', 4], ['#done:later1', 3]]);
  assert.ok(foldedLater.E.some(e => e.key === 'branch>#done:later1'));
  assert.ok(foldedLater.E.some(e => e.key === '#done:later1>join'));
  assert.equal(new Set(foldedLater.E.filter(e => e.b === 'join').map(e => e.inlet)).size, 2);
  t.ok('8 件の一本道の完了 4 件と、先頭のまとまりとは別に分岐の後ろの完了 3 件を畳む', true);

  // リストも完了の続きを畳む。畳んだ項目は測らない（完了が数百件でも、測るのは見える行だけ）
  const pile = [...Array.from({ length: 500 }, (_, i) => it(`d${i}`, [], 'done')), it('open1'), it('x1', [], 'done'), it('x2', [], 'done'), it('open2'),
    ...Array.from({ length: 3 }, (_, i) => it(`y${i}`, [], 'done'))];
  const measured = [];
  const rowH = ({ id }) => { measured.push(id); return 34; };
  const LF = layoutList(pile, 400, rowH, 2, undefined, { fold: true, SW: K.SW, SH: K.SH });
  assert.deepEqual([...LF.stacks], [['#done:d0', 500], ['#done:y0', 3]], '3 件以上続いた完了だけを畳む（2 件の続きはそのまま）');
  assert.deepEqual(measured, ['open1', 'x1', 'x2', 'open2'], '畳んだ 503 件は測らない');
  assert.equal(LF.canFold, true);
  assert.deepEqual(LF.R.get('#done:d0'), { x: 0, y: 0, w: K.SW, h: K.SH, o: 1 });
  assert.equal(LF.R.get('open1').y, K.SH + 2);
  assert.equal(LF.R.get('d250').o, 0);
  assert.equal(LF.R.get('d250').y, 0, '畳んだ項目は束の位置に寄せる');
  assert.equal(LF.H, K.SH * 2 + 34 * 4 + 2 * 5);
  measured.length = 0;
  const LE = layoutList(pile, 400, rowH, 2, undefined, { fold: true, expand: true, SW: K.SW, SH: K.SH });
  assert.equal(LE.stacks.size, 0);
  assert.equal(LE.canFold, true, '開いた後も畳むボタンを出す');
  assert.equal(measured.length, pile.length);
  assert.equal(layoutList(pile, 400, () => 34, 2).stacks.size, 0, 'fold を渡さなければ畳まない（編集の間）');
  assert.equal(layoutList(pile.slice(0, 8), 400, () => 34, 2, undefined, { fold: true }).canFold, false, '8 件までは畳まない');
  t.ok('リストは 9 件以上で 3 件以上続いた完了を畳み、畳んだ項目は測らない。編集の間と 8 件までは畳まない', true);
  t.ok('リストは 640px まで・フローは最長路で段に分け、跨ぐ線は点を通し、完了が 3 件続くと束ねる', true);

  // 成果物のリンク
  assert.deepEqual(linkParts({ kind: 'file', path: 'D:/work/app/report.md' }), { name: 'report.md', where: 'D:/work/app' });
  assert.deepEqual(linkParts({ kind: 'dir', path: 'C:\\work\\out\\' }), { name: 'out', where: 'C:\\work' });
  assert.deepEqual(linkParts({ kind: 'url', url: 'https://example.com/a/b' }), { name: 'example.com/a/b', where: '' });
  assert.deepEqual(linkParts({ kind: 'url', url: 'https://example.com/a', title: 'PR' }), { name: 'PR', where: 'example.com' });
  assert.deepEqual(linkParts({ kind: 'url', url: 'https://github.com/example/app/pull/12?w=1#r' }), { kind: 'pr', name: '#12', where: 'github.com/example/app/pull/12' });
  assert.deepEqual(linkParts({ kind: 'url', url: 'https://github.com/example/app/pull/12/files', title: '直し' }), { kind: 'pr', name: '直し', where: 'github.com/example/app/pull/12/files' });
  assert.equal(pullRequestNumber('https://github.com/example/app/pulls'), '', 'PR の一覧は PR ではない');
  assert.equal(pullRequestNumber('https://gitlab.com/example/app/pull/3'), '', 'github.com だけを見分ける');
  assert.equal(pullRequestNumber('https://github.com/example/app/issues/3'), '');
  t.ok('GitHub のプルリクエストの URL は kind: pr、名前が無ければ「#番号」', true);
  assert.deepEqual(linkInput('  https://example.com '), { url: 'https://example.com' });
  assert.deepEqual(linkInput('D:/a.txt'), { path: 'D:/a.txt' });
  t.ok('リンクは名前と場所に分け、入力は URL かパスに振り分ける', true);

  // 通知の ToDo の行から、開いた先の ToDo へ項目を見せてもらう受け渡し（web/todo-reveal.mjs）
  let heard = 0;
  const off = onTodoReveal(() => { heard++; });
  requestTodoReveal({ itemId: '' });
  assert.equal(peekTodoReveal(), null, '項目の無い頼みは置かない');
  requestTodoReveal({ itemId: 'todo_a', scope: { kind: 'bot', id: 'b1' }, sessionId: 's1' });
  const asked = peekTodoReveal();
  assert.deepEqual({ itemId: asked.itemId, scope: asked.scope, sessionId: asked.sessionId }, { itemId: 'todo_a', scope: { kind: 'bot', id: 'b1' }, sessionId: 's1' });
  assert.equal(heard, 1, '頼みが来たら知らせる');
  takeTodoReveal({ ...asked });
  assert.equal(peekTodoReveal(), asked, '別の頼みを渡しても消さない');
  takeTodoReveal(asked);
  assert.equal(peekTodoReveal(), null, '拾った頼みは消える');
  requestTodoReveal({ itemId: 'todo_b' });
  peekTodoReveal().at -= 16_000;
  assert.equal(peekTodoReveal(), null, '拾われないまま古くなった頼みは捨てる');
  off();
  requestTodoReveal({ itemId: 'todo_c' });
  assert.equal(heard, 2, '外した後は知らせない');
  takeTodoReveal(peekTodoReveal());
  t.ok('通知から ToDo の項目を見せる頼み: 置く・知らせる・拾うと消える・古い頼みは捨てる', true);
}
