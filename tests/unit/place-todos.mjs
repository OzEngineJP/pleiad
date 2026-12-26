import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createTodos } from '../../core/todos.mjs';
import { createBotTodos, readOld } from '../../core/place/kinds/todo.mjs';
import { createBrainStore } from '../../core/brain/store.mjs';
import { SAMPLES } from '../../relay/items/conformance.mjs';
import { memoryPlace, testPlaces } from '../lib/test-places.mjs';

export const name = 'place-todos';
export const title = 'bot 全体の ToDo の移行、2 台での編集と削除、スレッドからの移動と気がかり';

export default async function (t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-place-todos-'));
  const store = memoryPlace();
  const a = await testPlaces({ store }), b = await testPlaces({ store });
  const bot = { kind: 'bot', id: 'b1' }, thread = { kind: 'thread', id: 'b1:th' };
  const by = { kind: 'user' };
  const local = createTodos({ dataDir });
  const events = [];
  const first = createTodos({ dataDir, botTodos: createBotTodos(a) });
  const second = createTodos({ dataDir, botTodos: createBotTodos(b), onChange: e => events.push(e) });
  const brain = createBrainStore({ dataDir, todos: first });
  try {
    await fs.writeFile(path.join(dataDir, 'bots.json'), JSON.stringify({ version: 1, bots: [
      { id: 'b1', name: 'one' }, { id: 'b2', name: 'two', workspaceId: 'team' }, { id: 'b3', name: 'three', plain: true },
    ] }));
    for (const id of ['b1', 'b2', 'b3']) local.add({ ...bot, id }, { entries: [{ title: id, humanWaiting: true }], by, origin: 's' });
    const old = await readOld(dataDir);
    assert.deepEqual(old, await readOld(dataDir));
    t.ok('組み込みの bot と別の組織の項目は混ぜない', old.length === 1 && old[0].base === 0 && old[0].data.botId === 'b1'
      && (await readOld(dataDir, { workspaceId: 'team' }))[0].data.botId === 'b2');
    await a.put('bot', 'b1', SAMPLES.bot);
    await a.of(null).write(() => old);
    const { rev, items: [item] } = first.list(bot);
    t.ok('題だけの項目・作った会話・人の返事待ちを引き継ぐ', item.text === '' && item.title === 'b1'
      && item.origin.sessionId === 's' && first.humanWaits().filter(w => w.scope.id === 'b1').length === 1);
    await first.update(bot, { changes: [{ id: item.id, status: 'done' }], ifRev: rev, by });
    await b.of(null).connect(store);
    t.ok('別のホストへ変更を通知し、古い表は書き換えない', events.at(-1)?.items[0].status === 'done'
      && second.list(bot).rev > rev && local.list(bot).items[0].status === 'todo');
    await assert.rejects(second.remove(bot, { ids: [item.id], ifRev: rev, by }), { code: 'CONFLICT' });
    const gone = await second.remove(bot, { ids: [item.id], by });
    await a.of(null).connect(store);
    t.ok('最後の 1 件を消しても両方が削除の版を返す', gone.rev === b.of(null).change('todo', item.id, null).base
      && first.list(bot).rev === gone.rev && !first.list(bot).items.length);
    const added = first.add(thread, { entries: [{ text: 'first', ref: 'a' }, { text: 'second', after: ['a'] }], by });
    await a.cut();
    await assert.rejects(first.releaseThread(thread.id), { code: 'OFFLINE' });
    t.ok('書けない時はスレッドの項目が残る', first.list(thread).items.length === 2);
    await a.of(null).connect(store);
    await first.releaseThread(thread.id);
    await first.releaseThread(thread.id);
    t.ok('再試行しても同じ項目と依存関係が 1 組だけ残る', first.list(bot).items.length === 2
      && first.list(bot).items[1].after[0] === added.items[0].id && !first.list(thread).items.length);
    brain.applyLoops('b1', [{ op: 'add', id: 'loop', text: 'check' }]);
    const flush = async () => { await a.of(null).write(() => []); await new Promise(resolve => setImmediate(resolve)); };
    await flush();
    const id = brain.loops('b1')[0].todoId;
    brain.applyLoops('b1', [{ op: 'resolve', id: 'loop' }], { runId: 'test' });
    t.ok('正本への保存前はホストに変更記録を付けない', !brain.runChanges('test').length);
    await flush();
    const [change] = brain.runChanges('test');
    t.ok('同じ項目を完了にしてから変更を記録する', change?.id === id && change.canUndo && a.of(null).get('todo', id).data.status === 'done');
    brain.undoRunChange('test', id, change.rev);
    await flush();
    t.ok('取り消しても同じ項目に戻る', brain.loops('b1')[0]?.todoId === id && !brain.runChanges('test')[0].canUndo);
  } finally {
    brain.close();
    for (const todos of [first, second, local]) todos.close();
    for (const places of [a, b]) places.of(null).close();
    store.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
}
