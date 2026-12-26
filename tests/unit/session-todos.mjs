// 会話の ToDo: 足す・変える・消す・並べ替え・ref で枝分かれを 1 回で作る・輪を断る・ifRev の競合・待ち・リンクの整え方と有無の確かめ・
// 変更の知らせ（onChange）・再び開いても残る・会話を消すと消える・操作（todos.*）の AI と画面の扱い・形式 3 → 4 の移行（写し・失敗で番号を変えない・旧版の拒否）。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTodos, normalizeLink, newCycleIn, waitingOf, TodoError } from '../../core/todos.mjs';
import { dbPath, openRaw, sessionTable, todoTable } from '../../core/db.mjs';
import { openData, ensureDataSchemaSync, DATA_SCHEMA } from '../../core/data-schema.mjs';
import { registry } from '../../core/ops/index.mjs';

export const name = 'session-todos';
export const title = '会話の ToDo: 足す・変える・消す・並べ替え・ref・輪の拒否・ifRev・待ち・リンク・知らせ・会話の削除で消える・todos.* の操作・形式 3 → 4 の移行';

const throwsCode = (fn, code) => { try { fn(); return false; } catch (e) { return e instanceof TodoError && e.code === code; } };

export default async function (t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'session-todos-'));
  const dir = path.join(root, 'data');
  await fs.mkdir(dir);
  let clock = 1_800_000_000_000;
  const events = [];
  const store = createTodos({ dataDir: dir, now: () => clock++, onChange: e => events.push(e) });
  const s1 = { kind: 'session', id: 's1' };
  const user = { kind: 'user' };
  const claude = { kind: 'agent', backend: 'claude' };
  try {
    // ---- 空・足す
    t.ok('空の会話は rev 0・項目なし', JSON.stringify(store.list(s1)) === JSON.stringify({ rev: 0, items: [] }));
    const a = store.add(s1, { entries: [{ text: '  調べる  ' }, { text: '直す', status: 'doing' }], by: user });
    const [i1, i2] = a.items;
    t.ok('足すと rev 1・並び 1, 2・本文の空白を詰める・既定は未着手', a.rev === 1 && i1.order === 1 && i2.order === 2 && i1.text === '調べる' && i1.status === 'todo' && i2.status === 'doing' && /^todo_[0-9a-z]{15}$/.test(i1.id));
    t.ok('足した人が by・updatedBy に残る', i1.by?.kind === 'user' && i1.updatedBy?.kind === 'user' && typeof i1.createdAt === 'number');
    t.ok('知らせは scope・rev・items（全部）・changed（added）・by', events.length === 1 && events[0].scope.id === 's1' && events[0].rev === 1 && events[0].items.length === 2
      && events[0].changed.map(c => c.action).join() === 'added,added' && events[0].by === user);

    // ---- ref で枝分かれ・合流を 1 回で
    const b = store.add(s1, { entries: [{ text: '画面', ref: 'ui', after: [i1.id] }, { text: '保存', ref: 'db', after: [i1.id] }, { text: '試験', after: ['ui', 'db'] }], by: claude });
    const [ui, db, test] = b.items.slice(2);
    t.ok('ref は同じ呼び出しの after から指せる（保存は本当の id）', JSON.stringify(test.after) === JSON.stringify([ui.id, db.id]) && ui.after[0] === i1.id);
    t.ok('先の項目が終わっていない未着手は waiting', ui.waiting && db.waiting && test.waiting && !i1.waiting);
    t.ok('知らないid・ref は NOT_FOUND', throwsCode(() => store.add(s1, { entries: [{ text: 'x', after: ['nope'] }], by: user }), 'NOT_FOUND'));
    t.ok('ref の重複は INVALID', throwsCode(() => store.add(s1, { entries: [{ text: 'x', ref: 'r' }, { text: 'y', ref: 'r' }], by: user }), 'INVALID'));
    t.ok('空の本文・決まりの外の状態は INVALID', throwsCode(() => store.add(s1, { entries: [{ text: '   ' }], by: user }), 'INVALID')
      && throwsCode(() => store.add(s1, { entries: [{ text: 'x', status: 'later' }], by: user }), 'INVALID'));
    t.ok('断ったときは rev を上げない', store.list(s1).rev === 2);

    // ---- 変える・待ちが解ける
    const c = store.update(s1, { changes: [{ id: i1.id, status: 'done' }], by: claude });
    t.ok('先の項目を完了にすると後の項目の waiting が解ける', c.items.filter(x => x.after.includes(i1.id)).every(x => !x.waiting) && c.items.find(x => x.id === test.id).waiting);
    t.ok('完了の知らせは action done・by は AI', events.at(-1).changed[0].action === 'done' && events.at(-1).by.backend === 'claude' && c.items[0].updatedBy.backend === 'claude');
    store.update(s1, { changes: [{ id: i1.id, status: 'todo' }], by: user });
    t.ok('戻すと reopened、進行中は started、本文だけは updated', events.at(-1).changed[0].action === 'reopened'
      && store.update(s1, { changes: [{ id: i1.id, status: 'doing' }], by: user }) && events.at(-1).changed[0].action === 'started'
      && store.update(s1, { changes: [{ id: i1.id, text: '調べ直す' }], by: user }) && events.at(-1).changed[0].action === 'updated');

    // ---- 並べ替え
    const moved = store.update(s1, { changes: [{ id: test.id, before: i1.id }], by: user });
    t.ok('before で前へ動かす（moved）。並びは 1..n に振り直す', moved.items[0].id === test.id && moved.items.map(x => x.order).join() === '1,2,3,4,5' && events.at(-1).changed[0].action === 'moved');
    const back = store.update(s1, { changes: [{ id: test.id, before: null }], by: user });
    t.ok('before: null で末尾へ', back.items.at(-1).id === test.id);

    // ---- 輪・自分の後
    t.ok('輪になる after は CYCLE で断る', throwsCode(() => store.update(s1, { changes: [{ id: i1.id, after: [test.id] }], by: user }), 'CYCLE'));
    t.ok('自分の後は INVALID', throwsCode(() => store.update(s1, { changes: [{ id: i1.id, after: [i1.id] }], by: user }), 'INVALID'));
    const ring = (...pairs) => pairs.map(([id, ...after]) => ({ id, after }));
    t.ok('newCycleIn は、足した after を通る輪の上の id を返す・輪が無ければ null', newCycleIn(ring(['a'], ['b', 'a']), ring(['a', 'b'], ['b', 'a'])) === 'a'
      && newCycleIn([], ring(['a', 'c'], ['b', 'a'], ['c', 'b'])) !== null && newCycleIn([], ring(['a'], ['b', 'a'])) === null);
    t.ok('newCycleIn は、元からある輪を数えず、そこへつながるだけの after も通す', newCycleIn(ring(['a', 'b'], ['b', 'a'], ['c']), ring(['a', 'b'], ['b', 'a'], ['c', 'a'])) === null
      && newCycleIn(ring(['a', 'b'], ['b', 'a'], ['c', 'a']), ring(['a', 'b'], ['b', 'a', 'c'], ['c', 'a'])) === 'b');
    {
      const s = { kind: 'session', id: 'ring' }, handle = openData(dir);
      const [p, q, r] = store.add(s, { entries: [{ text: 'p' }, { text: 'q' }, { text: 'r' }], by: user }).items.map(x => x.id);
      const table = todoTable(handle.db), after = { [p]: [q], [q]: [p], [r]: [] };
      table.replace('session', s.id, table.list('session', s.id).map(x => ({ ...x, after: after[x.id] })));
      handle.release();
      const done = store.update(s, { changes: [{ id: p, status: 'done' }], by: user });
      t.ok('会話の ToDo でも、元からある輪では断らず、完了にすると次の項目を始められる', !done.items.find(x => x.id === q).waiting && store.add(s, { entries: [{ text: 'x' }], by: user }).items.length === 4);
      t.ok('会話の ToDo でも、輪が残っている間の新しい輪は断る', throwsCode(() => store.update(s, { changes: [{ id: r, after: [q] }, { id: q, after: [p, r] }], by: user }), 'CYCLE'));
      t.ok('会話の ToDo でも、輪をほどける', store.update(s, { changes: [{ id: p, after: [] }], by: user }).items.find(x => x.id === p).after.length === 0);
    }
    t.ok('waitingOf: 進行中は待ちにしない', !waitingOf({ status: 'doing', after: ['x'] }, new Map([['x', { status: 'todo' }]])));

    // ---- ifRev
    const rev = store.list(s1).rev;
    t.ok('ifRev が今の版と違えば CONFLICT（detail に今の rev）', (() => { try { store.update(s1, { changes: [{ id: i1.id, text: 'z' }], ifRev: rev - 1, by: user }); return false; } catch (e) { return e.code === 'CONFLICT' && e.detail.rev === rev; } })());
    t.ok('ifRev が合えば通る', store.update(s1, { changes: [{ id: i1.id, text: '調べる' }], ifRev: rev, by: user }).rev === rev + 1);

    // ---- リンク
    t.ok('normalizeLink: http は url・末尾 / は dir・ほかは file・id を振る', normalizeLink({ url: 'https://example.com/a' }).kind === 'url' && normalizeLink({ path: 'D:/x/' }).kind === 'dir'
      && normalizeLink({ path: 'D:/x/a.md' }).kind === 'file' && /^l_[0-9a-z]{8}$/.test(normalizeLink({ path: 'D:/x/a.md' }).id));
    t.ok('url でない url・path の無い file は INVALID', throwsCode(() => normalizeLink({ url: 'javascript:alert(1)' }), 'INVALID') && throwsCode(() => normalizeLink({ kind: 'file' }), 'INVALID'));
    const file = path.join(root, 'report.md');
    await fs.writeFile(file, 'x');
    const missingPath = path.join(root, 'gone.md');
    const linked = store.update(s1, { changes: [{ id: i2.id, addLinks: [{ path: file }, { path: root + path.sep }, { path: missingPath }, { url: 'https://example.com/pr/1', title: 'PR' }] }], by: claude });
    const links = linked.items.find(x => x.id === i2.id).links;
    t.ok('addLinks で足す（種類と title が残る）', links.length === 4 && links.map(l => l.kind).join() === 'file,dir,file,url' && links[3].title === 'PR');
    const check = store.checkLinks(s1, { id: i2.id }).links;
    t.ok('checkLinks: あるファイル・フォルダーは true、無いものは false、url は true', check.map(l => l.exists).join() === 'true,true,false,true');
    const removedLink = store.update(s1, { changes: [{ id: i2.id, removeLinks: [missingPath, links[3].id] }], by: user });
    t.ok('removeLinks はパス・リンクの id で外せる', removedLink.items.find(x => x.id === i2.id).links.length === 2);

    // ---- 消す
    const r = store.remove(s1, { ids: [db.id], by: user });
    t.ok('消すと、ほかの項目の after からも外す', !r.items.some(x => x.id === db.id) && JSON.stringify(r.items.find(x => x.id === test.id).after) === JSON.stringify([ui.id]) && events.at(-1).changed[0].action === 'removed');
    t.ok('無い id を消すのは NOT_FOUND', throwsCode(() => store.remove(s1, { ids: ['todo_none'], by: user }), 'NOT_FOUND'));
    // 消すのとつなぎ直しは同じ版の 1 回の書き込み（つなぎ直しだけ済んで消せない、を作らない）
    const beforeRemove = store.list(s1), eventsBefore = events.length;
    t.ok('つなぎ直しが消す項目を指すと NOT_FOUND で、何も変えない', throwsCode(() => store.remove(s1, { ids: [ui.id], changes: [{ id: ui.id, after: [] }], by: user }), 'NOT_FOUND')
      && JSON.stringify(store.list(s1)) === JSON.stringify(beforeRemove) && events.length === eventsBefore);
    t.ok('古い ifRev の削除は CONFLICT で、つなぎ直しも当てない', throwsCode(() => store.remove(s1, { ids: [ui.id], changes: [{ id: test.id, after: [i1.id] }], ifRev: beforeRemove.rev - 1, by: user }), 'CONFLICT')
      && JSON.stringify(store.list(s1)) === JSON.stringify(beforeRemove));
    const rewired = store.remove(s1, { ids: [ui.id], changes: [{ id: test.id, after: [i1.id] }], ifRev: beforeRemove.rev, by: user });
    t.ok('changes を渡すと、消すのと残りのつなぎ直しを 1 回で書く（rev は 1 つだけ上がる・知らせも 1 回）', rewired.rev === beforeRemove.rev + 1 && events.length === eventsBefore + 1
      && !rewired.items.some(x => x.id === ui.id) && JSON.stringify(rewired.items.find(x => x.id === test.id).after) === JSON.stringify([i1.id])
      && events.at(-1).changed.map(c => c.action).join() === 'removed,updated');

    // ---- 会話ごとに分かれる・開き直しても残る
    store.add({ kind: 'session', id: 's2' }, { entries: [{ text: '別の会話' }], by: user });
    const kept = store.list(s1);
    store.close();
    const again = createTodos({ dataDir: dir });
    t.ok('開き直しても並び・状態・リンク・rev が残る', JSON.stringify(again.list(s1)) === JSON.stringify(kept));
    t.ok('会話ごとに分かれる', again.list({ kind: 'session', id: 's2' }).items.length === 1 && again.list(s1).items.length === 3);
    again.close();

    // ---- 会話を消すと ToDo も消える
    const handle = openData(dir);
    try {
      const sessions = sessionTable(handle.db);
      sessions.writeAll('s1', { title: 'x' });
      sessions.remove('s1');
      const todos = todoTable(handle.db);
      t.ok('会話を消すと、その会話の ToDo と rev も消える（ほかの会話は残る）', todos.list('session', 's1').length === 0 && todos.rev('session', 's1') === 0 && todos.list('session', 's2').length === 1);
    } finally { handle.release(); }

    // ---- 操作（todos.*）
    let task;
    const ops = createTodos({ dataDir: dir, taskOf: () => task });
    const sessionsDep = { get: async id => (['me', 'other', 'big'].includes(id) ? { row: { id, backend: 'codex' }, children: [], history: [] } : null) };
    const deps = { locale: 'ja', sessions: sessionsDep, todos: ops, modeOf: async () => ({ scope: 'workspace', autonomy: 'ask' }), audit: () => {} };
    const agent = sessionId => ({ by: 'agent', via: 'mcp', sessionId });
    const human = { by: 'human', via: 'ui', local: true };
    const added = await registry.invoke(agent('me'), 'todos.add', { items: [{ text: 'A', ref: 'a' }, { text: 'B', after: ['a'] }] }, deps);
    t.ok('AI は sessionId を省けば自分の会話に足す・by は自分の会話のエージェント', added.ok && added.result.sessionId === 'me' && added.result.items.length === 2 && added.result.items[0].by.backend === 'codex', JSON.stringify(added).slice(0, 300));
    const humanList = await registry.invoke(human, 'todos.list', {}, deps);
    t.ok('画面は sessionId を省けない（INVALID）', !humanList.ok && humanList.code === 'INVALID');
    const noSession = await registry.invoke(agent('me'), 'todos.add', { sessionId: 'ghost', items: [{ text: 'x' }] }, deps);
    t.ok('無い会話には書けない（SESSION_NOT_FOUND）', !noSession.ok && noSession.code === 'SESSION_NOT_FOUND');
    const stale = await registry.invoke(agent('me'), 'todos.update', { items: [{ id: added.result.items[0].id, status: 'done' }], ifRev: 0 }, deps);
    t.ok('古い ifRev は TODO_CONFLICT（文に今の rev）', !stale.ok && stale.code === 'TODO_CONFLICT' && stale.error.includes(String(added.result.rev)), stale.error);
    const loop = await registry.invoke(agent('me'), 'todos.update', { items: [{ id: added.result.items[0].id, after: [added.result.items[1].id] }] }, deps);
    t.ok('輪は TODO_CYCLE', !loop.ok && loop.code === 'TODO_CYCLE');
    const unknown = await registry.invoke(agent('me'), 'todos.remove', { ids: ['todo_x'] }, deps);
    t.ok('無い項目は TODO_NOT_FOUND', !unknown.ok && unknown.code === 'TODO_NOT_FOUND');
    {
      // 2 つの窓: 窓 1 が読んだ版で「C を消して D を A につなぎ直す」を送る前に、窓 2 が書く → 窓 1 は TODO_CONFLICT で、消しもつなぎ直しもしない
      const extra = await registry.invoke(human, 'todos.add', { sessionId: 'other', items: [{ text: 'A', ref: 'a' }, { text: 'C', ref: 'c', after: ['a'] }, { text: 'D', after: ['c'] }] }, deps);
      const [ea, ec, ed] = extra.result.items;
      const win2 = await registry.invoke(human, 'todos.update', { sessionId: 'other', items: [{ id: ea.id, text: 'A2' }], ifRev: extra.result.rev }, deps);
      const win1 = await registry.invoke(human, 'todos.remove', { sessionId: 'other', ids: [ec.id], items: [{ id: ed.id, after: [ea.id] }], ifRev: extra.result.rev }, deps);
      const mid = ops.list({ id: 'other' });
      t.ok('2 つの窓: 古い版の削除＋つなぎ直しは TODO_CONFLICT で、どちらも当てない', win2.ok && !win1.ok && win1.code === 'TODO_CONFLICT'
        && mid.items.length === 3 && JSON.stringify(mid.items.find(x => x.id === ed.id).after) === JSON.stringify([ec.id]), JSON.stringify(win1).slice(0, 200));
      const again1 = await registry.invoke(human, 'todos.remove', { sessionId: 'other', ids: [ec.id], items: [{ id: ed.id, after: [ea.id] }], ifRev: mid.rev }, deps);
      t.ok('todos.remove の items で、消すのとつなぎ直しを 1 回で行う（ほかの会話には触れない）', again1.ok && again1.result.sessionId === 'other' && again1.result.rev === mid.rev + 1
        && JSON.stringify(again1.result.items.find(x => x.id === ed.id).after) === JSON.stringify([ea.id]) && ops.list({ id: 'me' }).items.length === 2);
    }
    const done = await registry.invoke(human, 'todos.update', { sessionId: 'me', items: [{ id: added.result.items[0].id, status: 'done' }] }, deps);
    t.ok('人の書き込みは by が user', done.ok && done.result.items[0].updatedBy.kind === 'user' && !done.result.items[1].waiting);
    const read = await registry.invoke(human, 'todos.list', { sessionId: 'me' }, deps);
    t.ok('画面は sessionId を渡して読む（waiting 付き）', read.ok && read.result.items.length === 2 && typeof read.result.items[0].waiting === 'boolean');
    const ro = await registry.invoke(agent('me'), 'todos.add', { items: [{ text: 'x' }] }, { ...deps, modeOf: async () => ({ scope: 'readonly', autonomy: 'ask' }) });
    t.ok('読むだけの AI は書けない', !ro.ok);
    {
      const botDeps = { ...deps, bots: { get: async ({ botId }) => botId === 'me' ? { id: botId } : null } };
      const scope = { botId: 'me' };
      const botList = (op, args) => registry.invoke(human, `todos.${op}`, { ...scope, ...args }, botDeps);
      const created = await botList('add', { items: [{ text: 'bot の ToDo' }] });
      const { id } = created.result.items[0];
      const listed = await botList('list', {});
      t.ok('同じ ID でも bot と会話の ToDo は別々に読む', listed.result.scopeKind === 'bot' && listed.result.items.length === 1
        && listed.result.items[0].id === id && ops.list({ kind: 'session', id: 'me' }).items.length === 2);
      const updated = await botList('update', { items: [{ id, status: 'done' }], ifRev: listed.result.rev });
      const conflict = await botList('remove', { ids: [id], ifRev: listed.result.rev });
      const removed = await botList('remove', { ids: [id], ifRev: updated.result.rev });
      t.ok('bot の更新・削除でも会話と同じように版を確かめる', conflict.code === 'TODO_CONFLICT' && removed.result.items.length === 0);
      const missingBot = await botList('add', { botId: 'ghost', items: [{ text: 'x' }] });
      const twoScopes = await botList('list', { sessionId: 'me' });
      const readOnly = await registry.invoke(agent('me'), 'todos.add', { ...scope, items: [{ text: 'x' }] },
        { ...botDeps, modeOf: async () => ({ scope: 'readonly', autonomy: 'ask' }) });
      t.ok('無い bot・会話との同時指定・読み取りモードの書き込みは断る',
        missingBot.code === 'BOT_NOT_FOUND' && twoScopes.code === 'INVALID' && !readOnly.ok);
    }
    t.ok('checkLinks は画面だけ（AI の目録に載らない）', registry.get('todos.checkLinks').surfaces.mcp === false && registry.get('todos.add').surfaces.mcp === 'catalog');
    {
      // ---- 項目の数に上限は無い（終わった項目を残す長い会話で 200 件を超えても足せる）。AI への書く操作の返り値は変わった項目だけ
      const big = { sessionId: 'big' };
      const bulk = await registry.invoke(human, 'todos.add', { ...big, items: Array.from({ length: 250 }, (_, i) => ({ text: `終えた手順 ${i}`, status: 'done' })) }, deps);
      t.ok('1 回で 250 件足せる（画面は全件を受け取る）', bulk.ok && bulk.result.items.length === 250 && bulk.result.returned === 'all' && bulk.result.counts.total === 250, JSON.stringify(bulk).slice(0, 200));
      const more = await registry.invoke(agent('big'), 'todos.add', { items: [{ text: '次の手順 A', ref: 'a' }, { text: '次の手順 B', after: ['a'] }] }, deps);
      t.ok('200 件を超えた会話にも AI が足せる。返り値は足した 2 件・rev・数だけ', more.ok && more.result.returned === 'changed' && more.result.items.length === 2 && more.result.items[1].waiting
        && more.result.counts.total === 252 && more.result.counts.done === 250 && more.result.counts.waiting === 1 && JSON.stringify(more.result.removed) === '[]', JSON.stringify(more).slice(0, 300));
      const [na, nb] = more.result.items;
      const fullSize = JSON.stringify((await registry.invoke(agent('big'), 'todos.list', {}, deps)).result).length;
      const step = await registry.invoke(agent('big'), 'todos.update', { items: [{ id: na.id, status: 'done' }] }, deps);
      t.ok('AI が 1 件を完了にすると、返り値はその項目と待ちが解けた項目だけ', step.ok && step.result.items.map(x => x.id).join() === `${na.id},${nb.id}` && !step.result.items[1].waiting && step.result.counts.waiting === 0);
      const stepSize = JSON.stringify(step.result).length;
      t.ok('AI への返り値の大きさは件数に比例しない（252 件の一覧の 1/50 未満・2,000 字未満）', stepSize < 2000 && stepSize * 50 < fullSize, `${stepSize} / ${fullSize}`);
      const all = await registry.invoke(agent('big'), 'todos.update', { items: [{ id: nb.id, status: 'doing' }], result: 'all' }, deps);
      t.ok("result: 'all' なら AI も全件を受け取れる", all.ok && all.result.returned === 'all' && all.result.items.length === 252);
      const same = await registry.invoke(agent('big'), 'todos.update', { items: [{ id: nb.id, status: 'doing' }] }, deps);
      t.ok('何も変わらない書き込みは項目を返さず、rev は上がらない', same.ok && same.result.items.length === 0 && same.result.rev === all.result.rev);
      const gone = await registry.invoke(agent('big'), 'todos.remove', { ids: [na.id] }, deps);
      t.ok('消すと removed に id、after から外れた項目だけを返す', gone.ok && JSON.stringify(gone.result.removed) === JSON.stringify([na.id])
        && gone.result.items.map(x => x.id).join() === nb.id && gone.result.items[0].after.length === 0 && gone.result.counts.total === 251);
      const humanStep = await registry.invoke(human, 'todos.update', { ...big, items: [{ id: nb.id, text: '次の手順 B2' }] }, deps);
      t.ok('画面（人）の書き込みは今までどおり全件を返す', humanStep.ok && humanStep.result.items.length === 251);

      // ---- todos.list の絞り込み（既定は今までどおり全件で、counts も付けない）
      const plain = await registry.invoke(agent('big'), 'todos.list', {}, deps);
      t.ok('list の既定は全件（counts は付けない）', plain.ok && plain.result.items.length === 251 && !('counts' in plain.result));
      const open = await registry.invoke(agent('big'), 'todos.list', { includeDone: false }, deps);
      t.ok('includeDone: false で完了を省く（counts は全体の数）', open.ok && open.result.items.map(x => x.id).join() === nb.id && open.result.matched === 1
        && JSON.stringify(open.result.counts) === JSON.stringify({ total: 251, todo: 0, doing: 1, done: 250, waiting: 0 }));
      const counts = await registry.invoke(agent('big'), 'todos.list', { countsOnly: true }, deps);
      t.ok('countsOnly で数だけ', counts.ok && counts.result.items.length === 0 && counts.result.counts.total === 251 && counts.result.matched === 251 && typeof counts.result.rev === 'number');
      const page1 = await registry.invoke(agent('big'), 'todos.list', { limit: 100 }, deps);
      const page3 = await registry.invoke(agent('big'), 'todos.list', { offset: 200, limit: 100 }, deps);
      t.ok('offset・limit でページに分ける（残りがあれば nextOffset）', page1.ok && page1.result.items.length === 100 && page1.result.nextOffset === 100
        && page3.ok && page3.result.items.length === 51 && !('nextOffset' in page3.result) && page3.result.items.at(-1).id === nb.id);
      const human1 = await registry.invoke(human, 'todos.list', { ...big, includeDone: false }, deps);
      t.ok('画面からも同じ絞り込みで読める', human1.ok && human1.result.items.length === 1);
    }
    const taskId = 'ply-task-00000000-0000-4000-8000-000000000000';
    const long = '検証項目'.repeat(50);
    const longer = await registry.invoke(agent('me'), 'todos.add', { items: [{ text: long + '超' }] }, deps);
    t.ok('本文の字数に上限は無い（201字の新規項目も足せる）', longer.ok && longer.result.items.at(-1).text.length === 201 && ops.list({ id: 'me' }).items.length === 3);
    task = { parentSessionId: 'me', status: 'queued', humanWaiting: false };
    const linkedTask = await registry.invoke(agent('me'), 'todos.add', {
      items: [{ text: long, taskId, assignee: 'Codex', humanWaiting: true }],
    }, deps);
    const linkedItem = linkedTask.result.items.at(-1);
    const readLinked = () => ops.list({ id: 'me' }).items.find(item => item.id === linkedItem.id);
    t.ok('長文・担当・人の返事待ち・委譲を足して保存できる', linkedItem.text === long && linkedItem.assignee === 'Codex' && linkedItem.humanWaiting && linkedItem.taskId === taskId);
    await registry.invoke(human, 'todos.update', {
      sessionId: 'me', items: [{ id: linkedItem.id, assignee: '山田', humanWaiting: false }],
    }, deps);
    t.ok('担当と手動の返事待ちは個別に更新できる', readLinked().assignee === '山田' && !readLinked().humanWaiting);
    task.status = 'running';
    task.humanWaiting = true;
    ops.syncTasks();
    t.ok('子の開始と承認待ちを反映する', readLinked().status === 'doing' && readLinked().humanWaiting);
    task.status = 'interrupted';
    task.humanWaiting = false;
    ops.syncTasks();
    t.ok('中断した委譲は進行中のまま印を出す', readLinked().status === 'doing' && readLinked().taskIssue === 'interrupted');
    await registry.invoke(human, 'todos.update', {
      sessionId: 'me', items: [{ id: linkedItem.id, status: 'done' }],
    }, deps);
    task.status = 'failed';
    task.humanWaiting = false;
    ops.syncTasks();
    t.ok('委譲が失敗しても手動の完了を戻さない', readLinked().status === 'done' && readLinked().taskIssue === 'failed' && !readLinked().humanWaiting);
    await registry.invoke(human, 'todos.update', {
      sessionId: 'me', items: [{ id: linkedItem.id, status: 'doing' }],
    }, deps);
    task.status = 'completed';
    ops.syncTasks();
    t.ok('委譲が完了すると項目も完了にする', readLinked().status === 'done' && readLinked().taskIssue === null);
    {
      // 決まり: 同じ会話から出した委譲だけを ToDo に結ぶ（別の会話の委譲は保存のときに断る）
      const foreignId = 'ply-task-11111111-1111-4111-8111-111111111111';
      const plain = await registry.invoke(agent('me'), 'todos.add', { items: [{ text: '委譲を結ぶ項目' }] }, deps);
      const plainId = plain.result.items[0].id;
      const snapshot = () => JSON.stringify(ops.list({ id: 'me' }));
      const before = snapshot();
      task = { parentSessionId: 'other', status: 'running', humanWaiting: false };
      const addForeign = await registry.invoke(agent('me'), 'todos.add', { items: [{ text: '別の会話の委譲', taskId: foreignId }] }, deps);
      t.ok('別の会話の taskId を付けた todos.add は TODO_TASK_OWNER で断られ、一覧は変わらない（文にこの会話の ID）',
        !addForeign.ok && addForeign.code === 'TODO_TASK_OWNER' && addForeign.error.includes('me') && addForeign.error.includes(foreignId) && snapshot() === before, JSON.stringify(addForeign).slice(0, 300));
      const updateForeign = await registry.invoke(agent('me'), 'todos.update', { items: [{ id: plainId, text: '書き換えない', taskId: foreignId }] }, deps);
      t.ok('別の会話の taskId を付けた todos.update は TODO_TASK_OWNER で断られ、項目は変わらない',
        !updateForeign.ok && updateForeign.code === 'TODO_TASK_OWNER' && snapshot() === before, JSON.stringify(updateForeign).slice(0, 300));
      task = { parentSessionId: 'me', status: 'running', humanWaiting: false };
      const linkOwn = await registry.invoke(agent('me'), 'todos.update', { items: [{ id: plainId, taskId }] }, deps);
      t.ok('同じ会話の taskId は今までどおり結べる', linkOwn.ok && ops.list({ id: 'me' }).items.find(x => x.id === plainId).taskId === taskId, JSON.stringify(linkOwn).slice(0, 300));
      const newId = taskId.replace('ply-task-', 'pleiad-task-');
      const relink = await registry.invoke(agent('me'), 'todos.update', { items: [{ id: plainId, taskId: newId }] }, deps);
      t.ok('末尾が同じ新旧の委譲番号を別々の ToDo に保持する', relink.ok && readLinked().taskId === taskId
        && ops.list({ id: 'me' }).items.find(x => x.id === plainId).taskId === newId);
      task = { parentSessionId: 'other', status: 'running', humanWaiting: false };
      const unlink = await registry.invoke(agent('me'), 'todos.update', { items: [{ id: plainId, taskId: null }] }, deps);
      t.ok('null での解除は今までどおり通る', unlink.ok && ops.list({ id: 'me' }).items.find(x => x.id === plainId).taskId === null, JSON.stringify(unlink).slice(0, 300));
    }
    ops.close();
    t.ok('再び開いても 500 字を超える文と担当が残る', readLinked().text === long && readLinked().assignee === '山田');
    ops.close();

    // ---- 始まらなかったスレッド（黙って終えた心拍）の ToDo を bot の ToDo へ移す
    {
      const dirR = path.join(root, 'release');
      await fs.mkdir(dirR);
      const r = createTodos({ dataDir: dirR });
      const thread = { kind: 'thread', id: 'b_1:p_1' }, common = { kind: 'bot', id: 'b_1' };
      r.add(common, { entries: [{ text: '前からの作業' }], by: { kind: 'user' } });
      r.add(thread, { entries: [{ text: '終えた作業', status: 'done' }, { text: '残す作業', status: 'doing' }], by: { kind: 'user' } });
      // bot の一覧へ足す所で失敗させる: スレッドから外した分も取り消される
      const raw = openRaw(dbPath(dirR));
      raw.exec("CREATE TRIGGER no_bot_todos BEFORE INSERT ON todos WHEN NEW.scope_kind = 'bot' AND NEW.text = '残す作業' BEGIN SELECT RAISE(ABORT, 'full'); END");
      let refused = false;
      try { r.releaseThread(thread.id); } catch { refused = true; }
      t.ok('releaseThread: 途中で失敗したら、ToDo は元のスレッドに全部残る', refused && r.list(thread).items.length === 2 && r.list(common).items.length === 1);
      raw.exec('DROP TRIGGER no_bot_todos');
      raw.close();
      r.releaseThread(thread.id);
      t.ok('releaseThread: 終わっていない項目だけが、状態を保って bot の ToDo の後ろへ移る', JSON.stringify(r.list(common).items.map(i => [i.text, i.status])) === JSON.stringify([['前からの作業', 'todo'], ['残す作業', 'doing']])
        && r.list(thread).items.every(i => i.status === 'done'), JSON.stringify([r.list(common).items, r.list(thread).items]));
      r.releaseThread('b_1:p_none');
      t.ok('releaseThread: ToDo の無いスレッドでは何も変えない', r.list(common).items.length === 2);
      r.close();
    }

    // ---- 未対応の新しい形式
    const ok = path.join(root, 'mismatch');
    await fs.mkdir(ok);
    ensureDataSchemaSync(ok);
    const schema = async d => JSON.parse(await fs.readFile(path.join(d, 'data-schema.json'), 'utf8')).schema;

    // 現行版を「1 つ前の版」として、未対応の形式を開くと書き込む前に拒否する。
    await fs.writeFile(path.join(ok, 'data-schema.json'), JSON.stringify({ schema: DATA_SCHEMA + 1 }));
    let mismatchError;
    try { ensureDataSchemaSync(ok); } catch (e) { mismatchError = e; }
    t.ok('新しい形式を拒否し、番号を変更しない', /別の形式|different format/.test(mismatchError?.message) && await schema(ok) === DATA_SCHEMA + 1);
  } finally {
    try { store.close(); } catch { /* 既に閉じた */ }
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  }
}
