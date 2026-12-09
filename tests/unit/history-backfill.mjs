// 会話の中身の正を Pleiad の記録にする（3）: 元の記録（Claude の transcript）が消える前の掃き出し。
// 掃き出しの順（消える時刻の早い順・失敗の印は先に）・1 件ずつ・走っているターンがあれば待つ・止めて再開しても重ならない、
// 数百 MB の transcript を chunk で読んでも通常の読みと同じ履歴になりキャッシュを増やさないこと、cleanupPeriodDays の読み方
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getSessionMessages } from '@anthropic-ai/claude-agent-sdk';
import { createTranscriptReader, feedBufferLines, feedFileLines } from '../../core/backends/claude-transcript.mjs';
import { DEFAULT_CLEANUP_DAYS, createHistoryBackfill, expiryOf, pickNext, readCleanupDays, retryDelayMs } from '../../core/history-backfill.mjs';

export const name = 'history-backfill';
export const title = '履歴の掃き出し: 消える時刻の早い順・失敗の印の読み直し・走っている間は待つ・chunk の読みが通常の読みと同じ・cleanupPeriodDays の読み方';

const DAY = 24 * 60 * 60_000;
const ID = '00000000-2222-4222-8222-000000000001';
const user = (uuid, parentUuid, content) => ({ type: 'user', uuid, parentUuid, timestamp: '2026-10-01T00:00:00Z', message: { role: 'user', content } });
const assistant = (uuid, parentUuid, content) => ({ type: 'assistant', uuid, parentUuid, timestamp: '2026-10-01T00:00:01Z', message: { role: 'assistant', content } });
const jsonl = rows => rows.map(row => JSON.stringify(row)).join('\n') + '\n';

/** feed / feedTail の呼ばれ方をそのまま記録する parser */
function recorder() {
  const calls = [];
  return { calls, feed: (...a) => calls.push(['feed', ...a]), feedTail: (...a) => calls.push(['tail', ...a]) };
}

export default async function (t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-backfill-'));
  try {
    // ---- chunk の行読みは、Buffer 全体の行読みと同じ呼び方になる（chunk の境目・多バイト文字・末尾の改行の有無）
    const texts = [
      jsonl([{ a: 'あいう' }, { b: '😀 emoji' }, { c: 'x'.repeat(50) }]),
      jsonl([{ a: 1 }]) + '{"half":',            // 書きかけの末尾（改行なし）
      '\n\n{"a":1}\n\n',                             // 空行
      '',
    ];
    for (const [i, text] of texts.entries()) {
      const file = path.join(dir, `lines-${i}.jsonl`);
      await fs.writeFile(file, text);
      for (const chunkBytes of [1, 2, 3, 7, 64, 4096]) {
        for (const offsets of [true, false]) {
          const want = recorder(), got = recorder();
          await feedBufferLines(want, Buffer.from(text), { offsets, sliceMs: 1e9 });
          await feedFileLines(got, fs, file, { offsets, chunkBytes, sliceMs: 1e9 });
          assert.deepEqual(got.calls, want.calls, `chunk=${chunkBytes} offsets=${offsets} text#${i}`);
        }
      }
    }
    t.ok('chunk で読む行は、Buffer 全体を切る行と同じ内容・同じバイト位置で渡る（1 バイトの chunk・多バイト文字・書きかけの末尾・空行も）', true);

    // ---- 掃き出しの読み（bulk）は、通常の読みと同じ履歴を返し、キャッシュしない
    const projects = path.join(dir, 'projects');
    await fs.mkdir(path.join(projects, 'p'), { recursive: true });
    const rows = [
      user('u1', null, '質問'),
      assistant('a1', 'u1', [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'a.txt' } }]),
      user('r1', 'a1', [{ type: 'tool_result', tool_use_id: 't1', content: 'result' }]),
      assistant('a2', 'r1', [{ type: 'text', text: '答え' }]),
      { type: 'progress', uuid: 'pad', data: 'x'.repeat(2 * 1024 * 1024) },
    ];
    await fs.writeFile(path.join(projects, 'p', `${ID}.jsonl`), jsonl(rows));
    let reads = 0, opens = 0;
    const io = { ...fs, readFile: async (...a) => { reads++; return fs.readFile(...a); }, open: async (...a) => { opens++; return fs.open(...a); } };
    const selectMessages = async (id, entries) => getSessionMessages(id, { sessionStore: { load: async () => entries, append: async () => { throw Error('read only'); } } });
    const make = options => createTranscriptReader({ projects: () => projects, io, selectMessages, ...options });
    const normal = await make()(ID);
    const readsNormal = reads;
    const bulk = make({ bulk: true });
    const first = await bulk(ID);
    assert.deepEqual(first.entries, normal.entries, '掃き出しの読みは通常の読みと同じ履歴');
    assert.equal(reads, readsNormal, '掃き出しの読みはファイル全体を readFile で 1 つにしない');
    assert.ok(opens >= 1, 'ファイルを開いて chunk で読む');
    const again = await bulk(ID);
    assert.notEqual(again, first, '掃き出しの読みは結果を保持しない（同じ版を読み直す）');
    assert.equal(again.entries.length, first.entries.length);
    t.ok('掃き出しの読み（bulk）は通常の読みと同じ履歴を返し、ファイル全体を 1 つの Buffer にせず、結果を保持しない（開く・検索の読みのキャッシュを押し出さない）', true);

    // ---- cleanupPeriodDays の読み方（読むだけ。無い・読めない・1 未満は既定の 30 日）
    const cfg = async (content) => {
      const d = await fs.mkdtemp(path.join(dir, 'cfg-'));
      if (content !== null) await fs.writeFile(path.join(d, 'settings.json'), content);
      return readCleanupDays({ configDir: d });
    };
    assert.deepEqual(await cfg(null), { days: DEFAULT_CLEANUP_DAYS, source: 'default' });
    assert.deepEqual(await cfg('{'), { days: DEFAULT_CLEANUP_DAYS, source: 'default' });
    assert.deepEqual(await cfg('{"cleanupPeriodDays":"7"}'), { days: DEFAULT_CLEANUP_DAYS, source: 'default' });
    assert.deepEqual(await cfg('{"cleanupPeriodDays":0}'), { days: DEFAULT_CLEANUP_DAYS, source: 'default' });
    assert.deepEqual(await cfg('{"cleanupPeriodDays":1}'), { days: 1, source: 'settings' });
    assert.deepEqual(await cfg('{"cleanupPeriodDays":3650}'), { days: 3650, source: 'settings' });
    assert.equal((await cfg('{"cleanupPeriodDays":2.9}')).days, 2);
    t.ok('cleanupPeriodDays: settings.json の値（1 以上）を使い、無い・読めない・数でない・0 は既定の 30 日（読むだけで書かない）', true);

    // ---- 次に写す会話の選び方
    const now = 100 * DAY;
    const convs = ['old', 'mid', 'new', 'marked', 'done', 'nohave', 'other'].map(id => ({ id, backend: id === 'other' ? 'codex' : 'claude', nativeId: `n-${id}` }));
    const transcripts = new Map([
      ['n-old', { mtimeMs: now - 20 * DAY }], ['n-mid', { mtimeMs: now - 10 * DAY }], ['n-new', { mtimeMs: now - 1 * DAY }],
      ['n-marked', { mtimeMs: now - 2 * DAY }], ['n-done', { mtimeMs: now - 25 * DAY }], ['n-other', { mtimeMs: now - 30 * DAY }],
    ]);
    const metas = { marked: { historyImport: { since: now - DAY, at: now - 3 * 60 * 60_000, reason: 'open', attempts: 1 } }, done: { historyBackfill: { nativeId: 'n-done' } } };
    const pick = (extra = {}) => pickNext({ conversations: convs, meta: id => metas[id] ?? null, transcripts, days: 30, now, ...extra });
    assert.equal(pick().id, 'marked', '失敗の印が付いた会話が先');
    assert.equal(pick().kind, 'retry');
    delete metas.marked;
    assert.deepEqual(pick(), { id: 'old', nativeId: 'n-old', kind: 'backfill' }, '消える時刻の早い順（最後に書かれた時刻が古い順）。写し終えた会話・別の backend・transcript の無い会話は対象外');
    metas.old = { historyBackfill: { nativeId: 'n-old' } };
    assert.equal(pick().id, 'mid');
    assert.equal(pick({ skip: new Set(['mid']) }).id, 'marked', 'この起動で諦めた会話は飛ばす');
    metas.old = { historyBackfill: { nativeId: 'older-segment' } };
    assert.equal(pick().id, 'old', '写し終えた印が別の nativeId のものなら、今の区切りは写し直す（やり直せる）');
    metas.old = { historyImport: { since: now - DAY, at: now - 10_000, reason: 'open', error: 'x', attempts: 3 } };
    assert.equal(pick().id, 'mid', '失敗した直後（間隔が過ぎていない）の会話は印の間隔が過ぎるまで待つ');
    metas.old = { historyImport: { since: now - DAY, at: now - 30 * 60_000, reason: 'open', error: 'x', attempts: 3 } };
    assert.equal(pick().id, 'old');
    transcripts.delete('n-old');
    assert.deepEqual(pick(), { id: 'old', nativeId: 'n-old', kind: 'retry', gone: true }, '印が付いたまま transcript が消えた会話は、読み直せないものとして返す');
    assert.ok(retryDelayMs(0) < retryDelayMs(3) && retryDelayMs(50) <= 6 * 60 * 60_000, '失敗が重なるほど間隔が空き、上限がある');
    assert.equal(expiryOf(1000, 2), 1000 + 2 * DAY);
    t.ok('次に写す会話: 失敗の印が先・消える時刻の早い順・写し終えたもの/別 backend/transcript 無しは対象外・諦めた会話は飛ばす・失敗直後は間隔を空ける', true);

    // ---- 実行係: 1 件ずつ・走っているターンがあれば待つ・止めて再開しても重ならない
    const state = { idle: false, done: new Map(), order: [], failing: new Set(), lists: 0 };
    const world = { conv: ['a', 'b', 'c'].map(id => ({ id, backend: 'claude', nativeId: `n-${id}` })),
      tr: new Map([['n-a', { mtimeMs: 3 * DAY, size: 1 }], ['n-b', { mtimeMs: 1 * DAY, size: 1 }], ['n-c', { mtimeMs: 2 * DAY, size: 1 }]]), meta: {} };
    const timers = [];
    const sched = createHistoryBackfill({
      conversations: async () => world.conv, meta: id => world.meta[id] ?? null, transcripts: async () => { state.lists++; return world.tr; },
      cleanupDays: async () => ({ days: 30 }), idle: () => state.idle,
      ingest: async id => { state.order.push(id); if (state.failing.has(id)) throw new Error('boom'); },
      done: async (id, info) => { world.meta[id] = { historyBackfill: info }; state.done.set(id, info); },
      gone: async () => {},
      fail: async (id, error, nativeId) => { world.meta[id] = { historyImport: { since: 0, at: Date.now(), reason: 'retry', error: error.message, nativeId, attempts: 1 } }; },
    }, { setTimer: (fn, ms) => { const h = { fn, ms, unref() {} }; timers.push(h); return h; }, clearTimer: () => {}, now: () => Date.now() });
    await sched.step();
    assert.equal(state.order.length, 0, 'start 前は動かない');
    sched.start();
    assert.equal(timers.at(-1).ms, 60_000, '起動してすぐは動かず、混雑が落ち着いてから始める');
    await sched.step();
    assert.deepEqual(state.order, [], 'ターンが走っている間は写さない');
    assert.equal(timers.at(-1).ms, 15_000, '走っている間は短い間隔で待ち直す');
    state.idle = true;
    await sched.step();
    assert.deepEqual(state.order, ['b'], '1 回に 1 件。いちばん早く消える会話から');
    assert.equal(timers.at(-1).ms, 2_000, '次の 1 件までは間を空ける（バーストにしない）');
    state.failing.add('c');
    await sched.step();
    assert.deepEqual(state.order, ['b', 'c']);
    assert.equal(world.meta.c.historyImport.error, 'boom', '失敗は印に残す');
    await sched.step();
    assert.deepEqual(state.order, ['b', 'c', 'a'], '失敗した会話の直後の読み直しは待ち、次の会話へ');
    await sched.step();
    assert.equal(state.lists, 1, '3 件写す間、transcript の一覧（全部の stat）は 1 回だけ読む（1 件ごとに読み直さない）');
    await sched.step();
    assert.equal(state.order.length, 3, '写すものが無ければ何もしない');
    assert.equal(timers.at(-1).ms, 10 * 60_000, '写すものが無いときは長い間隔で見直す');
    sched.stop();
    sched.start();
    await sched.step();
    assert.equal(state.order.length, 3, '止めて再開しても、写し終えた会話は重ねて写さない（失敗の会話は間隔が過ぎるまで待つ）');
    assert.deepEqual(sched.stats(), { retried: 0, backfilled: 2, failed: 1, gone: 0 });
    // 一覧の使い回しは、選んだ会話の transcript が一覧に無いとき（消えた）だけ読み直す
    world.conv.push({ id: 'd', backend: 'claude', nativeId: 'n-d' });
    world.tr = new Map([...world.tr, ['n-d', { mtimeMs: 4 * DAY, size: 1 }]]);
    const before = state.lists;
    await sched.step();
    assert.deepEqual(state.order.at(-1), 'd');
    assert.equal(state.lists, before + 1, '一覧が空になった後の最初の 1 件は一覧を読み直す');
    world.meta.a = { historyImport: { since: 0, at: 0, reason: 'retry', nativeId: 'n-a', attempts: 1 } };
    world.tr.delete('n-a');
    await sched.step();
    assert.equal(state.lists, before + 2, '選んだ会話の transcript が一覧に無い（消えた）ときだけ読み直す');
    assert.equal(sched.stats().gone, 1);
    sched.stop();
    t.ok('実行係: 起動直後は待つ・ターンが走る間は写さない・1 件ずつ間を空ける・失敗は印に残して次へ・止めて再開しても重ならない', true);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
