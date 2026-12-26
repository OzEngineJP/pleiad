// つながっていない間（と、同時）に 2 台が同じ物を変えた時の合わせ方（relay/items/merge.mjs と mirror.mjs）。
// 変えた欄だけが当たり、同じ欄を両方が変えていれば保存先にある方が残る。同じ場面を「ためて送る」と「同時に書く」の両方で試し、同じ結果になることを見る。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBotTodos } from '../../core/place/kinds/todo.mjs';
import { createMemoryStore, fingerprintOf } from '../../core/memory/store.mjs';
import { foldDelta } from '../../core/memory/tail.mjs';
import { openPlaces } from '../../core/place/index.mjs';
import { createTodos } from '../../core/todos.mjs';
import { SAMPLES } from '../../relay/items/conformance.mjs';
import { CLOSED, LIMITS } from '../../relay/items/contract.mjs';
import { createMirror } from '../../relay/items/mirror.mjs';
import { openItemStore } from '../../relay/items/sqlite.mjs';

export const name = 'place-merge';
export const title = '正本の写し: つながっていない間の変更は、変えた欄だけを当てて、ほかの端末の後の変更を戻さない';

const scope = { workspaceId: null, ownerUid: 'owner' }, viewer = { uid: 'owner' };
const HUMAN = { kind: 'human' }, AGENT = { kind: 'agent', backend: 'claude' };

/** 切れる置き場。fail: 'before' は届かない、'after' は届いたが返事を失う。cutRead は、その回数だけ読んだ後の読み込みを落とす */
function flaky(store) {
  const line = { fail: null, beforeWrite: null, cutRead: null, reads: [] };
  line.place = {
    async read(...args) {
      if (line.fail || line.cutRead === 0) throw new Error('cut');
      if (line.cutRead) line.cutRead--;
      const page = await store.read(...args);
      line.reads.push({ since: args[2].since, more: page.more });
      return page;
    },
    async write(...args) {
      if (line.fail === 'before') throw new Error('cut');
      const hook = line.beforeWrite;
      line.beforeWrite = null;
      await hook?.();
      const result = await store.write(...args);
      if (line.fail === 'after') throw new Error('cut');
      return result;
    },
    watch: (...args) => store.watch(...args),
  };
  return line;
}

function memoryDisk() {
  let state = null;
  return {
    get queue() { return state.queue; },
    load: () => structuredClone(state),
    save({ key, queue, copy }) { state = structuredClone({ key, queue, copy: copy?.() ?? state?.copy ?? null }); },
  };
}

async function until(check) {
  for (const end = Date.now() + 5000; !check();) {
    if (Date.now() > end) return false;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  return true;
}

let serial = 0;
const memory = over => ({ ...SAMPLES.memory, text: '元の本文', sources: [], by: HUMAN, ...over });
const todo = over => ({ ...SAMPLES.todo, ...over });
const link = (name, over) => ({ id: `l_${name}000`, kind: 'url', url: `https://example.com/${name}`, ...over });
const source = name => ({ kind: 'message', sessionId: 's1', messageId: name, quote: name, at: 1 });
/** 並びの欄に足す・並びの欄から外す（今の中身から作るので、食い違ってやり直す時は、ほかの端末の分も入る） */
const push = (kind, id, field, ...added) => m => [set(m, kind, id, { [field]: [...m.get(kind, id).data[field], ...added] })];
const pull = (kind, id, field, gone) => m => [set(m, kind, id, { [field]: m.get(kind, id).data[field].filter(item => (item.url ?? item) !== gone) })];
/** 1 件の欄を変える（消した欄は undefined） */
const set = (mirror, kind, id, over) => mirror.change(kind, id, { ...mirror.get(kind, id).data, ...over });
const log = (mirror, op, id, over) => mirror.change('memory_log', `log-${++serial}`, { ...SAMPLES.memory_log, op, id, ...over });
/** 記憶を直す。履歴も同じ回に書く */
const edit = (id, over, record = {}) => m => [set(m, 'memory', id, over), log(m, 'edit', id, { text: over.text ?? m.get('memory', id).data.text, ...record })];
const forget = id => m => [
  m.change('memory', id, null), ...(m.get('memory_use', id) ? [m.change('memory_use', id, null)] : []),
  log(m, 'forget', id, { text: m.get('memory', id).data.text, fp: 'fp', entry: m.get('memory', id).data }),
];

export default async function (t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-place-merge-'));
  const stores = [], mirrors = [];
  const newStore = () => {
    const store = openItemStore({ file: path.join(dir, `place-${stores.length}.db`) });
    stores.push(store);
    return store;
  };
  const newMirror = async (place, disk = null, key = 'a') => {
    const mirror = createMirror({ key, scope, viewer, disk });
    mirrors.push(mirror);
    if (place) await mirror.connect(place);
    return mirror;
  };

  /** 2 台で同じ物を変える。mine はこのホストの変更、theirs はその後（同時なら直前）に入ったほかの端末の変更 */
  async function apart(together, { mine, theirs }) {
    const store = newStore(), line = flaky(store), disk = memoryDisk();
    const other = await newMirror(store);
    await other.write(m => [
      m.change('bot', 'b1', SAMPLES.bot),
      m.change('memory', 'm1', memory()), m.change('memory_use', 'm1', { botId: 'b1', at: 5 }),
      m.change('todo', 't1', todo({ title: '一', order: 1 })), m.change('todo', 't2', todo({ title: '二', order: 2, after: ['t1'] })),
      m.change('todo', 't3', todo({ title: '三', order: 3, after: ['t1', 't2'], links: [link('a'), link('b')] })),
    ]);
    const mirror = await newMirror(line.place, disk);
    if (together) {
      line.beforeWrite = async () => { for (const step of [theirs].flat()) await other.write(step); };
      for (const step of [mine].flat()) await mirror.write(step);
    } else {
      line.fail = 'before';
      for (const step of [mine].flat()) await mirror.write(step);
      for (const step of [theirs].flat()) await other.write(step);
      line.fail = null;
      await mirror.connect(line.place);
    }
    const last = mirror.list('memory_log').reduce((max, item) => Math.max(max, item.rev), 0);
    await until(() => !last || other.list('memory_log').some(item => item.rev >= last));
    await until(() => JSON.stringify(other.list('todo')) === JSON.stringify(mirror.list('todo')));
    const data = (kind, id) => other.get(kind, id)?.data;
    return {
      data, disk, store,
      same: ['memory', 'todo', 'memory_use', 'memory_log'].every(kind => JSON.stringify(other.list(kind).map(i => [i.id, i.rev]).sort()) === JSON.stringify(mirror.list(kind).map(i => [i.id, i.rev]).sort())),
      logs: other.list('memory_log').map(item => item.data),
    };
  }

  try {
    for (const together of [false, true]) {
      const how = together ? '同時に書いた時' : 'ためた分';
      const run = steps => apart(together, steps);
      {
        const { data, logs, same } = await run({ mine: edit('m1', { tier: 'always' }, { place: { from: {}, to: { tier: 'always' } } }), theirs: edit('m1', { text: '後で直した', why: '理由' }) });
        const { text, why, tier } = data('memory', 'm1');
        t.ok(`${how}: 層だけを変えても、ほかの端末が直した本文は戻らない`, text === '後で直した' && why === '理由' && tier === 'always' && same, JSON.stringify(data('memory', 'm1')));
        t.ok(`${how}: 履歴の本文も、残った方になる`, logs.length === 2 && logs.every(record => record.op === 'edit' && record.text === '後で直した' && !record.unapplied) && logs.some(record => record.place), JSON.stringify(logs));
      }
      {
        const { data, logs } = await run({ mine: edit('m1', { text: 'こちらの本文', by: AGENT, origBy: HUMAN, kind: 'fact' }, { fp: 'fp' }), theirs: edit('m1', { text: '後で直した' }) });
        const { text, by, origBy, kind } = data('memory', 'm1');
        t.ok(`${how}: 同じ本文を両方が直したら、保存先の方が書き手ごと残り、ほかの欄は当たる`, text === '後で直した' && by.kind === 'human' && !origBy && kind === 'fact', JSON.stringify(data('memory', 'm1')));
        const record = logs.find(item => item.unapplied);
        t.ok(`${how}: 当てなかった本文は、履歴から読める`, logs.length === 2 && record?.op === 'edit' && record.text === '後で直した' && record.unapplied.text === 'こちらの本文' && !record.fp, JSON.stringify(logs));
      }
      {
        const { data, logs } = await run({ mine: edit('m1', { tier: 'archive' }, { place: { from: {}, to: { tier: 'archive' } }, after: {}, before: {} }), theirs: edit('m1', { tier: 'workspace', workspace: '/work' }) });
        const { tier, workspace } = data('memory', 'm1');
        const record = logs.find(item => item.op !== 'edit');
        t.ok(`${how}: 段と作業場所は組で残し、何も当たらなければ直した記録にしない`, tier === 'workspace' && workspace === '/work' && record?.op === 'kept' && !record.place && !record.after && !record.before, JSON.stringify(logs));
      }
      {
        const { data, logs } = await run({ mine: forget('m1'), theirs: edit('m1', { text: '後で直した' }) });
        const record = logs.find(item => item.op !== 'edit');
        t.ok(`${how}: 本文が変わっていれば、忘れるのを取りやめる`, data('memory', 'm1')?.text === '後で直した' && data('memory_use', 'm1')?.at === 5);
        t.ok(`${how}: 取りやめたことが履歴に残り、忘れた記録にはならない`, logs.length === 2 && record?.op === 'kept' && record.text === '後で直した' && record.unapplied?.op === 'forget' && record.unapplied.text === '元の本文' && !record.fp && !record.entry, JSON.stringify(logs));
      }
      {
        const { data, logs } = await run({ mine: forget('m1'), theirs: m => [m.change('memory_use', 'm1', { botId: 'b1', at: 9 }), set(m, 'memory', 'm1', { tier: 'always' })] });
        t.ok(`${how}: 使った時刻や段だけの違いなら、忘れる`, !data('memory', 'm1') && !data('memory_use', 'm1') && logs.length === 1 && logs[0].op === 'forget', JSON.stringify(logs));
      }
      {
        const { data } = await run({
          mine: m => [set(m, 'todo', 't2', { order: 1, updatedAt: 10, updatedBy: AGENT }), set(m, 'todo', 't1', { order: 2 })],
          theirs: m => [set(m, 'todo', 't1', { status: 'done', updatedAt: 20, updatedBy: HUMAN }), set(m, 'todo', 't2', { status: 'doing', updatedAt: 20, updatedBy: HUMAN })],
        });
        const one = data('todo', 't1'), two = data('todo', 't2');
        t.ok(`${how}: ToDo を並べ替えても、ほかの端末の完了・着手は戻らない`, one.status === 'done' && one.order === 2 && two.status === 'doing' && two.order === 1, JSON.stringify([one, two]));
        t.ok(`${how}: 最後に直した時刻と人は、後の方になる`, two.updatedAt === 20 && two.updatedBy.kind === 'human', JSON.stringify(two));
      }
      {
        const { data } = await run({ mine: m => [set(m, 'todo', 't1', { status: 'doing', title: 'こちらの題' })], theirs: m => [set(m, 'todo', 't1', { status: 'done' })] });
        t.ok(`${how}: ToDo の同じ欄は保存先の方が残り、ほかの欄は当たる`, data('todo', 't1').status === 'done' && data('todo', 't1').title === 'こちらの題', JSON.stringify(data('todo', 't1')));
      }
      const drop = m => [m.change('todo', 't1', null), set(m, 'todo', 't2', { after: [], order: 1, updatedAt: 10 })];
      {
        const { data } = await run({ mine: drop, theirs: m => [set(m, 'todo', 't1', { title: '後で直した題' })] });
        t.ok(`${how}: 題が変わった ToDo は消さず、待つ順も外さない`, data('todo', 't1')?.title === '後で直した題' && data('todo', 't2').after.join() === 't1', JSON.stringify(data('todo', 't2')));
      }
      {
        const { data } = await run({ mine: drop, theirs: m => [set(m, 'todo', 't1', { order: 3, status: 'doing' })] });
        t.ok(`${how}: 並び順や状態だけの違いなら、ToDo を消す`, !data('todo', 't1') && !data('todo', 't2').after.length);
      }
      {
        const { data } = await run({ mine: drop, theirs: m => [set(m, 'todo', 't1', { title: '後で直した題' }), set(m, 'todo', 't2', { after: ['t1', 't3'] })] });
        t.ok(`${how}: 消すのを取りやめた時、ほかの端末が足した待つ順も残る`, data('todo', 't2').after.join() === 't1,t3', data('todo', 't2').after.join());
      }
      const urls = data => data('todo', 't3').links.map(item => item.url.at(-1)).join();
      {
        const { data, same } = await run({ mine: push('todo', 't3', 'links', link('c')), theirs: push('todo', 't3', 'links', link('d')) });
        t.ok(`${how}: リンクを両方が足したら、置き場の並びの後ろに足して両方残る`, urls(data) === 'a,b,d,c' && same, urls(data));
      }
      {
        const { data } = await run({ mine: push('todo', 't3', 'links', link('c', { id: 'l_mine' })), theirs: push('todo', 't3', 'links', link('c')) });
        t.ok(`${how}: 同じリンクを両方が足しても 1 つ`, urls(data) === 'a,b,c', urls(data));
      }
      {
        const { data } = await run({ mine: push('todo', 't3', 'links', link('c')), theirs: pull('todo', 't3', 'links', link('a').url) });
        t.ok(`${how}: こちらが足し、ほかの端末が外したリンクは戻らない`, urls(data) === 'b,c', urls(data));
      }
      {
        const { data } = await run({ mine: pull('todo', 't3', 'links', link('a').url), theirs: push('todo', 't3', 'links', link('c')) });
        t.ok(`${how}: こちらが外し、ほかの端末が足したリンクは残る`, urls(data) === 'b,c', urls(data));
      }
      {
        const { data } = await run({ mine: m => [set(m, 'todo', 't3', { links: [link('a', { title: '題' }), link('b')] })], theirs: push('todo', 't3', 'links', link('c')) });
        t.ok(`${how}: リンクの題だけを直した分も当たる`, urls(data) === 'a,b,c' && data('todo', 't3').links[0].title === '題', JSON.stringify(data('todo', 't3').links));
      }
      {
        const { data } = await run({ mine: push('todo', 't3', 'after', 't4'), theirs: push('todo', 't3', 'after', 't5') });
        t.ok(`${how}: 待つ順を両方が足したら、両方残る`, data('todo', 't3').after.join() === 't1,t2,t5,t4', data('todo', 't3').after.join());
      }
      {
        const { data } = await run({ mine: pull('todo', 't3', 'after', 't1'), theirs: push('todo', 't3', 'after', 't4') });
        t.ok(`${how}: 待つ順を外した分と足した分の、両方が当たる`, data('todo', 't3').after.join() === 't2,t4', data('todo', 't3').after.join());
      }
      {
        const { data } = await run({ mine: push('memory', 'm1', 'sources', source('c'), source('d')), theirs: push('memory', 'm1', 'sources', source('e'), { ...source('c'), at: 2 }) });
        const added = data('memory', 'm1').sources.map(item => item.quote).join();
        t.ok(`${how}: 記憶の出どころも両方残り、同じ発言は 1 つ`, added === 'e,c,d', added);
      }
    }

    // ── 続けてためた分 ──
    {
      const { data, logs, disk } = await apart(false, {
        mine: [edit('m1', { text: 'こちらの本文' }), edit('m1', { tier: 'always' }), edit('m1', { text: 'こちらの本文 2' })],
        theirs: edit('m1', { text: '後で直した' }),
      });
      const { text, tier } = data('memory', 'm1');
      const lost = logs.flatMap(record => record.unapplied?.text ?? []).join('、');
      t.ok('同じ記憶への続けてためた分も、保存先の本文を戻さない', text === '後で直した' && tier === 'always' && !disk.queue.length, `${text} ${tier}`);
      t.ok('当てなかった本文は、1 回ずつ全部が履歴に残る', logs.length === 4 && lost === 'こちらの本文、こちらの本文 2', JSON.stringify(logs));
    }

    // ── 返事だけを失った後に、ほかの端末が変えた ──
    {
      const store = newStore(), line = flaky(store), disk = memoryDisk();
      const other = await newMirror(store);
      await other.write(m => [m.change('bot', 'b1', SAMPLES.bot), m.change('todo', 't1', todo())]);
      const mirror = await newMirror(line.place, disk);
      line.fail = 'after';
      await mirror.write(m => [set(m, 'todo', 't1', { status: 'doing' })]);
      await until(() => other.get('todo', 't1').data.status === 'doing');
      await other.write(m => [set(m, 'todo', 't1', { status: 'done' })]);
      line.fail = null;
      await mirror.connect(line.place);
      t.ok('届いていた直しを、ほかの端末の後の変更の上に重ねない', mirror.get('todo', 't1').data.status === 'done' && other.get('todo', 't1').data.status === 'done' && !disk.queue.length);
    }

    // ── つなぎ先を移した時 ──
    {
      const from = newStore(), to = newStore();
      const old = await newMirror(from), target = await newMirror(to, null, 'b');
      const seed = m => [m.change('bot', 'b1', SAMPLES.bot), m.change('memory', 'm1', memory()), m.change('memory', 'm2', memory())];
      await old.write(seed);
      await old.write(m => [m.change(CLOSED, CLOSED, SAMPLES[CLOSED])]);
      const mirror = await newMirror(from, memoryDisk());
      await mirror.write(edit('m1', { tier: 'always' }));
      await mirror.write(forget('m2'));
      await target.write(seed);
      await target.write(m => [set(m, 'memory', 'm1', { text: '移した先で直した' }), set(m, 'memory', 'm2', { text: '移した先で直した' })]);
      await mirror.switchTo('b', to);
      await until(() => target.list('memory_log').length === 2);
      const { text, tier } = target.get('memory', 'm1').data;
      t.ok('移した先でも、変えた欄だけが当たり、変わった記憶は忘れない', text === '移した先で直した' && tier === 'always' && target.get('memory', 'm2')?.data.text === '移した先で直した', `${text} ${tier}`);
    }

    // ── 記憶と ToDo の本体を通して ──
    {
      const store = newStore(), line = flaky(store), dataDir = path.join(dir, 'data');
      fs.mkdirSync(dataDir);
      const other = await newMirror(store);
      await other.write(m => [m.change('bot', 'b1', SAMPLES.bot)]);
      const places = await openPlaces({ dataDir, onError: () => {} });
      places.provide('server', line.place);
      await places.switchTo(null, 'server');
      await until(() => places.of(null).online);
      const memories = createMemoryStore({ dataDir, places });
      const todos = createTodos({ dataDir, botTodos: createBotTodos(places) });
      const bot = { kind: 'bot', id: 'b1' };
      const add = async text => (await memories.add({ layer: 'b1', text, by: HUMAN })).entry.id;
      const [placed, reworded, gone] = [await add('段を変える記憶'), await add('両方が直す記憶'), await add('忘れる記憶')];
      const { items } = await todos.add(bot, { entries: [{ title: '一' }, { title: '二' }, { title: '三' }], by: HUMAN });
      await until(() => other.list('todo').length === 3 && other.list('memory').length === 3);
      const seen = memories.rev('b1');

      line.fail = 'before';
      await memories.edit({ id: placed, tier: 'always', by: HUMAN });
      await memories.edit({ id: reworded, text: 'こちらの本文', by: AGENT });
      await memories.forget({ id: gone, by: HUMAN });
      await todos.update(bot, { changes: [{ id: items[2].id, before: items[0].id }], by: HUMAN });
      t.ok('切れている間は、自分の変更が見える', memories.get(placed).tier === 'always' && !memories.get(gone) && todos.list(bot).items[0].title === '三');
      for (const id of [placed, reworded, gone]) await other.write(edit(id, { text: 'ほかで直した' }));
      await other.write(m => [set(m, 'todo', items[0].id, { status: 'done' })]);
      line.fail = null;
      places.provide('server', line.place);
      await until(() => places.of(null).online);

      t.ok('つながった後: 段だけが当たり、本文はほかの端末の直しのまま', memories.get(placed).tier === 'always' && [placed, reworded, gone].every(id => memories.get(id)?.text === 'ほかで直した' && other.get('memory', id)?.data.text === 'ほかで直した'));
      t.ok('つながった後: ToDo は並び替わり、完了は残る', todos.list(bot).items.map(item => `${item.title}${item.status}`).join() === '三todo,一done,二todo', todos.list(bot).items.map(item => `${item.title}${item.status}`).join());
      t.ok('取りやめた記憶は、忘れた物・墓石にならない', !memories.forgottenEntry(gone) && !memories.isTombstoned(fingerprintOf('忘れる記憶')));
      const records = memories.recordsSince(seen, 'b1');
      t.ok('当てなかった本文は、記憶の履歴から読める', records.some(r => r.id === reworded && r.unapplied?.text === 'こちらの本文') && records.some(r => r.id === gone && r.unapplied?.op === 'forget' && r.unapplied.text === '忘れる記憶'));
      t.ok('会話へは、残った本文だけを渡す', foldDelta(records, {}).items.every(item => item.kind === 'edit' && item.text === 'ほかで直した'));

      line.beforeWrite = () => other.write(edit(placed, { text: '同時に直した' }));
      const edited = await memories.edit({ id: placed, text: '負ける本文', by: HUMAN });
      t.ok('同時に直して負けた時は、残った本文を返す', edited.entry.text === '同時に直した' && memories.get(placed).text === '同時に直した', edited.entry.text);
      line.beforeWrite = () => other.write(edit(gone, { text: '同時に直した' }));
      t.ok('同時に直されて忘れなかった時は、忘れたと返さない', await memories.forget({ id: gone, by: HUMAN }) === null && memories.get(gone)?.text === '同時に直した');
      const task = items[1].id, urls = () => todos.list(bot).items.find(item => item.id === task).links.map(item => item.url.at(-1)).join();
      line.beforeWrite = () => other.write(push('todo', task, 'links', link('a')));
      await todos.update(bot, { changes: [{ id: task, addLinks: [{ url: link('b').url }] }], by: AGENT });
      t.ok('同時にリンクを足して成功が返ったら、両方が残っている', urls() === 'a,b' && other.get('todo', task).data.links.length === 2, urls());

      // 2 台が別々の項目の待つ順を足して、輪になった
      const [one, two] = items.map(item => item.id), at = id => todos.list(bot).items.find(item => item.id === id);
      await todos.update(bot, { changes: [one, two].map(id => ({ id, status: 'todo' })), by: HUMAN });
      line.fail = 'before';
      await todos.update(bot, { changes: [{ id: one, after: [two] }], by: HUMAN });
      await other.write(m => [set(m, 'todo', two, { after: [one] })]);
      line.fail = null;
      places.provide('server', line.place);
      await until(() => places.of(null).online);
      t.ok('合わせる時に、輪のどちらかを勝手に捨てない', at(one).after.join() === two && at(two).after.join() === one && at(one).waiting && at(two).waiting);
      const tried = async run => { try { return await run() && 'ok'; } catch (error) { return error.code; } };
      const change = (id, over) => tried(() => todos.update(bot, { changes: [{ id, ...over }], by: HUMAN }));
      t.ok('輪が残っていても、項目を足せる', await tried(() => todos.add(bot, { entries: [{ title: '四', after: [one] }, { title: '五' }], by: HUMAN })) === 'ok');
      const [four, five] = todos.list(bot).items.slice(-2).map(item => item.id);
      t.ok('輪が残っていても、題・リンク・ほかの待つ順を変えられる', await change(one, { title: '直した題', addLinks: [{ url: link('c').url }] }) === 'ok' && await change(one, { after: [two, five] }) === 'ok');
      t.ok('輪が残っていても、別の新しい輪は断る', await change(five, { after: [four] }) === 'CYCLE' && !at(five).after.length);
      t.ok('輪が残っていても、項目を消せる', await tried(() => todos.remove(bot, { ids: [five], by: HUMAN })) === 'ok' && at(one).after.join() === two);
      t.ok('輪の中の項目も完了にでき、待っていた項目を始められるようになる', await change(one, { status: 'done' }) === 'ok' && !at(two).waiting && !at(four).waiting);
      t.ok('輪をほどけて、ほどいた後に同じ輪は作れない', await change(one, { after: [] }) === 'ok' && await change(one, { after: [two] }) === 'CYCLE');
      memories.close();
      todos.close();
      places.close();
    }

    // ── 大きなデータの最初の読み込み ──
    {
      const store = newStore(), line = flaky(store);
      const writer = await newMirror(store);
      const size = 200 * 1024, count = 50;
      await writer.write(m => [m.change('bot', 'b1', SAMPLES.bot), ...Array.from({ length: count }, (_, n) => m.change('memory', `m${n}`, memory({ text: 'x'.repeat(size) })))]);
      const ids = mirror => mirror.list('memory').length;

      line.cutRead = 1;
      const mirror = await newMirror(line.place, memoryDisk());
      t.ok('読み終えるまでは、途中までの分を全部として見せない', !mirror.online && !ids(mirror) && line.reads.length === 1);
      line.cutRead = null;
      await mirror.connect(line.place);
      t.ok('途中で切れても、読めた所の続きから読む', mirror.online && ids(mirror) === count && line.reads.filter(read => read.since === 0).length === 1, JSON.stringify(line.reads));
      t.ok('1 回の返事は 4 MB までに区切られる', line.reads.length >= Math.ceil(size * count / LIMITS.readBytes), String(line.reads.length));

      const small = newStore();
      const moving = await newMirror(small);
      line.reads.length = 0;
      line.cutRead = 1;
      await moving.switchTo('b', line.place).catch(() => {});
      line.cutRead = null;
      await moving.switchTo('b', line.place);
      t.ok('つなぎ先を替える時の読み込みも、続きから読む', ids(moving) === count && line.reads.filter(read => read.since === 0).length === 1, JSON.stringify(line.reads));

      // 途中まで読んだ置き場の版が替わったら、読めた分を捨てて最初から読む
      const file = path.join(dir, `place-${stores.indexOf(store)}.db`);
      line.reads.length = 0;
      line.cutRead = 1;
      const late = await newMirror(line.place, memoryDisk());
      writer.close(); mirror.close(); moving.close();
      store.close();
      const restored = openItemStore({ file });
      stores[stores.indexOf(store)] = restored;
      await late.connect(restored);
      t.ok('版が替わったら、途中まで読めた分は使わない', late.online && ids(late) === count);
    }
  } finally {
    for (const mirror of mirrors) try { mirror.close(); } catch { /* 閉じてある */ }
    for (const store of stores) try { store.close(); } catch { /* 閉じてある */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
