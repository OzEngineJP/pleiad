// 会話の本文（messages・presents・nativeTail）を、使っていない会話から外す仕組み（core/conversation-bodies.mjs）の約束。
// 前半は仕組みだけ（ファイルの読み・保存は作り物）。後半は core/conversations.mjs を通して、外しても本文が消えない・古い中身で
// 上書きされないことを見る。本体は tests/lib/conversations-bodies-worker.mjs（データ置き場を作業用に向けるため、別のプロセスで走らせる）
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createConversationBodies } from '../../core/conversation-bodies.mjs';

export const name = 'conversations-bodies';
export const title = '使っていない会話の本文はメモリから外し、外しても本文は消えない・古い中身で上書きされない';

const tick = async () => { for (let i = 0; i < 3; i++) await new Promise(done => setImmediate(done)); };

/** 作り物の索引と置き場。flush は dirty な record を「書いた」ことにする */
function fixture({ limit = 100, size = 60, failFlush = false } = {}) {
  const records = {};
  const state = { reads: 0, flushes: 0, fail: failFlush };
  const bodies = createConversationBodies({
    limit,
    current: id => records[id],
    read: async id => { state.reads++; await tick(); return { chars: size, messages: [{ uuid: `${id}-1` }], presents: [], nativeTail: { id } }; },
    flush: async () => {
      state.flushes++;
      if (state.fail) throw new Error('disk full');
      for (const record of Object.values(records)) record._dirty = false;
      bodies.saved();
    },
  });
  const load = async (id, options) => {
    records[id] ??= { info: { id } };
    await bodies.load(id, records[id], options);
    return records[id];
  };
  return { records, state, bodies, load };
}

const has = record => Array.isArray(record.messages);

async function mechanism(t) {
  {
    const { load, state, records } = fixture({ limit: 100 });
    const a = await load('a');
    await load('a'); await tick();
    t.ok('直近に使った本文は残し、読み直さない', has(a) && state.reads === 1);
    await load('b'); await tick();
    t.ok('合計が上限を超えたら、古い方の本文（messages・presents・nativeTail）を外し、索引の行は残す',
      !has(a) && !('presents' in a) && !('nativeTail' in a) && a.info.id === 'a' && records.a === a && has(records.b));
    await load('a');
    t.ok('外した本文は、次に使うときに読み直す', has(a) && state.reads === 3);
  }
  {
    const { load, records } = fixture({ limit: 10, size: 60 });
    await load('a'); await tick();
    t.ok('1 件で上限を超える会話も、直近の 1 件は残す', has(records.a));
    await load('b'); await tick();
    t.ok('直近でなくなれば外す', !has(records.a) && has(records.b));
  }
  {
    const { load, records, state } = fixture();
    records.a = { info: {} };
    const [x, y] = await Promise.all([load('a').then(r => r.messages), load('a').then(r => r.messages)]);
    t.ok('同じ会話を同時に読みに来ても、ファイルを読むのは 1 回で、配列は 1 つ', x === y && state.reads === 1);
  }
  {
    const { load, records, bodies } = fixture();
    await load('a', { retain: false }); await tick();
    t.ok('残さない読み（検索の索引づくり）で載せた本文は、上限に収まっていても外す', !has(records.a));
    await load('b'); await load('b', { retain: false }); await tick();
    t.ok('残さない読みは、すでに残している本文を外さない', has(records.b));
    records.c = { info: {} };
    await Promise.all([load('c', { retain: false }), load('c')]); await tick();
    t.ok('残さない読みと同時の普通の読みは、本文を残す', has(records.c) && bodies.loadedIds().includes('c'));
  }
  {
    const { load, records, bodies } = fixture({ limit: 0 });
    const release = bodies.pin('a'), again = bodies.pin('a');
    await load('a'); await load('b'); await tick();
    t.ok('留めた会話の本文は外さない', has(records.a));
    release(); release(); await tick();
    t.ok('留めは数える（同じ留めを 2 回解いても、もう 1 つは残る）', has(records.a));
    again(); await tick();
    t.ok('全部解いたら外す', !has(records.a));
    await assertRejects(bodies.holding('b', async () => { throw new Error('boom'); }));
    await load('c'); await tick();
    t.ok('留めた処理が失敗しても解ける', !has(records.b));
  }
  {
    const { load, records, state } = fixture({ limit: 0 });
    await load('a');
    records.a._dirty = true;
    records.a.messages.push({ uuid: 'new' });
    state.fail = true;
    const errors = console.error;
    console.error = () => {};
    try {
      await load('b'); await tick();
      await load('c'); await tick();
    } finally { console.error = errors; }
    t.ok('まだ書いていない本文は、保存に失敗しても外さない', has(records.a) && records.a.messages.length === 2);
    t.ok('保存に失敗したら、次に保存できるまで自分からは繰り返さない', state.flushes === 1, state.flushes);
  }
  {
    const { load, records, state } = fixture({ limit: 0 });
    await load('a');
    records.a._dirty = true;
    await load('b'); await tick();
    t.ok('まだ書いていない本文は、先に保存してから外す', state.flushes === 1 && !has(records.a) && records.a._dirty === false);
  }
  {
    const { load, records } = fixture({ limit: 0 });
    const old = await load('a');
    records.a = { info: {}, messages: [{ uuid: 'replaced' }] };
    await load('b'); await tick();
    t.ok('索引から置き換わった・消えた record は触らない（持っている処理がそのまま使う）', has(old) && has(records.a));
  }
}

async function assertRejects(promise) {
  await promise.then(() => { throw new Error('expected a rejection'); }, () => {});
}

const CHECKS = [
  ['reload', '外した会話は読み直せて、開いたままの会話は読み直さない。検索の読み（retain: false）は本文を残さない'],
  ['body-less save', '本文を外した会話の行を保存しても、会話のファイルは空にならない（索引だけ書く）'],
  ['running turn', '実行中のターンの会話は外さず、ターンの終わりの取り込みがファイルに残る'],
  ['save in progress', '保存の途中に足した分は、次の保存が書く（書き終わりで印を消さない）'],
  ['save failure', '保存に失敗した会話は本文を持ち続け、書けるようになってから書いて外す'],
  ['concurrent reload', '同時に読み直した 2 か所は同じ配列を見る'],
  ['meta only', 'ネイティブの番号の照合など、本文の要らない読みは本文を載せない'],
  ['fork and rewind', '本文を外した会話も、分岐・巻き戻しができて発言が欠けない'],
];

export default async function (t) {
  await mechanism(t);
  const worker = fileURLToPath(new URL('../lib/conversations-bodies-worker.mjs', import.meta.url));
  const run = await promisify(execFile)(process.execPath, [worker], { timeout: 60_000 })
    .catch(error => ({ stdout: error.stdout ?? '', stderr: `${error.stderr ?? ''}\n${error.message}` }));
  for (const [key, label] of CHECKS) t.ok(label, run.stdout.includes(`${key} contracts passed`), `${run.stdout}\n${run.stderr ?? ''}`.slice(-3000));
}
