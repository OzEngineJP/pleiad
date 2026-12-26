import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createTodos } from '../../core/todos.mjs';
import { createBotTodos, readOld } from '../../core/place/kinds/todo.mjs';
import { createBrainStore } from '../../core/brain/store.mjs';
import { createPulse } from '../../core/brain/pulse.mjs';
import { BOTS_VERSION, createBotStore } from '../../core/bots/store.mjs';
import { createChannelService } from '../../core/channels/service.mjs';
import { SAMPLES } from '../../relay/items/conformance.mjs';
import { memoryStore } from '../lib/places.mjs';
import { testPlaces } from '../lib/test-places.mjs';

export const name = 'place-todos';

async function twoHosts(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-pulse-hosts-'));
  const store = memoryStore();
  const now = () => 1800000000000;
  const setup = async (hostId, onMainHost, folder = hostId) => {
    const dataDir = path.join(dir, folder);
    const places = await testPlaces({ store });
    const bot = { ...SAMPLES.bot, id: 'b1', backend: 'fake', onMainHost, pulse: { on: true, everyMin: 10 } };
    const bots = { list: async () => [bot], get: async () => bot };
    const channels = createChannelService({ dir: path.join(dataDir, 'channels'), places, now, listBots: bots.list });
    await channels.start();
    const todos = createTodos({ dataDir, botTodos: createBotTodos(places, { hostId }) });
    const brain = createBrainStore({ dataDir, todos, now });
    const prompts = [];
    const pulse = createPulse({ dataDir, brain, bots, channels, now, host: { store: { getPrefs: async () => ({}) } }, dispatch: {},
      ask: async prompt => { prompts.push(prompt); return { text: '{"do":"none"}' }; } });
    return { brain, pulse, places, prompts, todos, channels, async close() {
      pulse.stop();
      brain.close();
      todos.close();
      await channels.close();
      places.of(null).close();
    } };
  };
  const main = await setup('main', true);
  await main.places.put('bot', 'b1', SAMPLES.bot);
  await main.channels.create({ name: 'home', members: ['b1'] }, { kind: 'human' });
  let other = await setup('other', false);
  try {
    const add = (host, id) => host.brain.applyLoops('b1', [{ op: 'add', id, text: id, wakeOn: { thread: id, at: now() } }]);
    add(other, 'otherThread');
    await other.places.of(null).write(() => []);
    const [loop] = other.brain.loops('b1');
    const data = other.places.of(null).get('todo', loop.todoId).data;
    const { threadHostId, ...old } = data.external.followUp;
    assert.equal(threadHostId, 'other');
    assert.equal(data.h, 'other');
    await other.places.put('todo', 'old', { ...data, text: 'oldThread', external: { followUp: { ...old, id: 'oldThread', wakeOn: { thread: 'oldThread', at: now() } } } });
    await main.places.of(null).connect(store);
    const scope = { kind: 'bot', id: 'b1' };
    const edited = await main.todos.update(scope, { changes: [{ id: loop.todoId, title: 'edited' }] });
    t.ok('別のホストで編集しても作成元の印を保ち、編集結果と一覧には出さない',
      main.places.of(null).get('todo', loop.todoId).data.h === 'other'
      && !JSON.stringify([edited, main.todos.list(scope)]).includes('"h":'));
    await other.places.of(null).connect(store);
    t.ok('両方に同じ気がかりが見え、別のホストで編集しても担当は変わらない',
      [main, other].every(h => h.brain.loops('b1').length === 2 && h.brain.loops('b1').some(l => l.threadHostId === 'other')));
    for (const h of [main, other]) {
      const result = await h.pulse.beat('b1');
      assert.equal(result.reason, 'loop', JSON.stringify(result));
    }
    const fired = h => Object.keys(h.brain.state('b1').timeFired);
    assert.deepEqual(fired(main), ['oldThread']);
    assert.deepEqual(fired(other), ['otherThread']);
    t.ok('同じ時刻でも担当だけが起き、担当のない共有項目はメインだけが見る',
      main.prompts[0].includes('oldThread') && !main.prompts[0].includes('otherThread') && other.prompts[0].includes('otherThread') && !other.prompts[0].includes('oldThread'));
    main.pulse.stop();
    await main.places.cut();
    add(other, 'aloneThread');
    await other.places.of(null).write(() => []);
    await other.pulse.beat('b1');
    t.ok('メインの停止中も自分のスレッドの時刻で起きる', fired(other).includes('aloneThread') && other.prompts.at(-1).includes('aloneThread'));

    add(other, 'afterRename');
    await other.places.of(null).write(() => []);
    await other.close();
    other = await setup('newId', false, 'other');
    const dataDir = path.join(dir, 'other');
    await fs.writeFile(path.join(dataDir, 'bots.host.json'), JSON.stringify({ version: BOTS_VERSION, hostId: 'other', bots: {} }));
    const bots = createBotStore({ dataDir, places: other.places, hostId: 'newId' });
    const separate = memoryStore();
    const account = await testPlaces({ store: separate });
    try {
      await account.put('bot', 'b1', SAMPLES.bot);
      await account.put('todo', loop.todoId, data);
      await bots.load();
      await bots.rehost();
      t.ok('ホストの変更で作成元の印も引き継ぐ',
        other.places.of(null).get('todo', loop.todoId).data.h === 'newId'
        && other.places.of(null).get('todo', 'old').data.h === 'newId');
      await other.pulse.beat('b1');
      t.ok('ホストの id 変更後も自分のスレッドの気がかりで起きる',
        fired(other).includes('afterRename') && other.prompts.at(-1).includes('afterRename'));
      await account.of(null).connect(separate);
      t.ok('別のアカウントの保存先にある同じ id の項目は付け替えない',
        account.of(null).get('todo', loop.todoId).data.external.followUp.threadHostId === 'other');
    } finally {
      account.of(null).close();
      separate.close();
    }
  } finally {
    await main.close();
    await other.close();
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
}
export const title = 'bot 全体の ToDo の移行、2 台での編集と削除、スレッドからの移動と気がかり';

export default async function (t) {
  await twoHosts(t);
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-place-todos-'));
  const store = memoryStore();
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
    local.add({ kind: 'bot', id: 'b2' }, { entries: [{ text: 'thread', followUp: {
      type: 'concern', botId: 'b2', id: 'before', sources: [{ threadId: 'before' }],
    } }], by });
    const migrated = await readOld(dataDir, { workspaceId: 'team', hostId: 'other' });
    t.ok('移行した通常の項目と気がかりには元のホストの印が付く', migrated.length === 2 && migrated.every(row => row.data.h === 'other'));
    t.ok('移行時に元のホストが分かれば、投稿元だけにスレッドがある項目もそのホストへ割り当てる',
      migrated.some(row => row.data.external?.followUp?.threadHostId === 'other'));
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
