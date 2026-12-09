// 会話の中身の正を Pleiad の記録にする（3）: 元の記録（Claude の transcript）が消える前の掃き出し。
// 掃き出しの順（消える時刻の早い順・失敗の印は先に）・1 件ずつ・走っているターンがあれば待つ・止めて再開しても重ならない、
// 数百 MB の transcript を chunk で読んでも通常の読みと同じ履歴になりキャッシュを増やさないこと、cleanupPeriodDays の読み方
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getSessionMessages } from '@anthropic-ai/claude-agent-sdk';
import { createTranscriptReader, feedBufferLines, feedFileLines } from '../../core/backends/claude-transcript.mjs';
import { DEFAULT_CLEANUP_DAYS, NEAR_EXPIRY_MS, createHistoryBackfill, expiryOf, freeBytesOf, freeSpaceNeeded, pickNext, readCleanupDays, retryDelayMs } from '../../core/history-backfill.mjs';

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
    const pick = (extra = {}) => pickNext({ conversations: convs, meta: id => metas[id] ?? null, transcripts, days: 30, now, horizonMs: Infinity, backend: 'claude', ...extra });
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

    // ---- 消える間際だけ写す（既定: 消えるまで残り 2 日以内）。失敗の印が付いた会話は残りに関係なく読み直す
    {
      assert.equal(NEAR_EXPIRY_MS, 2 * DAY);
      const cs = ['soon', 'edge', 'far', 'fresh', 'gone-already'].map(id => ({ id, backend: 'claude', nativeId: `n-${id}` }));
      const trs = new Map([['n-soon', { mtimeMs: now - 29 * DAY }], ['n-edge', { mtimeMs: now - 28 * DAY }], ['n-far', { mtimeMs: now - 27 * DAY }],
        ['n-fresh', { mtimeMs: now - 60_000 }], ['n-gone-already', { mtimeMs: now - 40 * DAY }]]);
      const ms = {};
      const near = (extra = {}) => pickNext({ conversations: cs, meta: id => ms[id] ?? null, transcripts: trs, days: 30, now, backend: 'claude', ...extra });
      assert.equal(near().id, 'gone-already', '消える見込みを過ぎたものが最優先（消える時刻の早い順）');
      ms['gone-already'] = { historyBackfill: { nativeId: 'n-gone-already' } };
      assert.equal(near().id, 'soon');
      ms.soon = { historyBackfill: { nativeId: 'n-soon' } };
      assert.equal(near().id, 'edge', '残りがちょうど 2 日のものは入る');
      ms.edge = { historyBackfill: { nativeId: 'n-edge' } };
      assert.equal(near(), null, '残りが 2 日を超える会話（far・fresh）は写さない（起動で全部を写しにいかない）');
      ms.far = { historyImport: { since: now - DAY, at: now - 3 * 60 * 60_000, reason: 'open', attempts: 1 } };
      assert.deepEqual(near(), { id: 'far', nativeId: 'n-far', kind: 'retry' }, '失敗の印が付いた会話は、消えるまで遠くても読み直す');
      delete ms.far;
      ms.fresh = { historyImport: { since: now, at: now - 3 * 60 * 60_000, nativeId: 'older-segment', reason: 'open' } };
      assert.equal(near(), null, '印が前の区切りのものでも、今の区切りが遠ければ写さない');
      // 保持日数 1 日の人は、書いた直後から入る（即時）。長い人ほど写さない
      for (const id of Object.keys(ms)) delete ms[id];
      for (const { id } of cs) {
        const others = new Set(cs.map(c => c.id).filter(o => o !== id));
        assert.equal(near({ days: 1, skip: others })?.id, id, `保持日数が 1 日なら、書いたばかりの会話を含めどれも対象（${id}）`);
      }
      assert.equal(near({ days: 365 }), null, '保持日数が長い人は、30 日前の会話でもまだ写さない');
      assert.equal(near({ days: 365, horizonMs: Infinity }).id, 'gone-already', 'horizonMs を無限にすれば従来どおり全部');
    }
    t.ok('消える間際だけ写す: 残り 2 日以内・保持日数 1 日は即時・失敗の印は残りに関係なく読み直す', true);

    // ---- 実行係: 1 件ずつ・走っているターンがあれば待つ・止めて再開しても重ならない
    const state = { idle: false, done: new Map(), order: [], failing: new Set(), lists: 0 };
    const world = { conv: ['a', 'b', 'c'].map(id => ({ id, backend: 'claude', nativeId: `n-${id}` })),
      tr: new Map([['n-a', { mtimeMs: 3 * DAY, size: 1 }], ['n-b', { mtimeMs: 1 * DAY, size: 1 }], ['n-c', { mtimeMs: 2 * DAY, size: 1 }]]), meta: {} };
    const timers = [];
    const sched = createHistoryBackfill({
      backend: () => 'claude', conversations: async () => world.conv, meta: id => world.meta[id] ?? null, transcripts: async () => { state.lists++; return world.tr; },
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

    // 空きの守り: 記録の置き場の空きが「書く量の 2 倍」と 10GB の大きい方を下回るなら写さずに止め、ログと state() に残す。空けば続ける
    const GB = 1024 ** 3;
    assert.equal(freeSpaceNeeded(1 * GB), 10 * GB, '小さい会話は 10GB が下限');
    assert.equal(freeSpaceNeeded(8 * GB), 16 * GB, '大きい会話は書く量の 2 倍');
    assert.equal(freeSpaceNeeded(undefined), 10 * GB);
    {
      const logs = [];
      const wd = { conv: [{ id: 'x', backend: 'claude', nativeId: 'n-x' }, { id: 'y', backend: 'claude', nativeId: 'n-y' }],
        tr: new Map([['n-x', { mtimeMs: 1 * DAY, size: 6 * GB }], ['n-y', { mtimeMs: 2 * DAY, size: 1 }]]), meta: {} };
      const probe = { free: 11 * GB, written: [], timers: [] };
      const disk = createHistoryBackfill({
        backend: () => 'claude', conversations: async () => wd.conv, meta: id => wd.meta[id] ?? null, transcripts: async () => wd.tr,
        cleanupDays: async () => ({ days: 30 }), idle: () => true, freeBytes: async () => probe.free,
        ingest: async id => { probe.written.push(id); },
        done: async (id, info) => { wd.meta[id] = { historyBackfill: info }; }, gone: async () => {}, fail: async () => {}, log: m => logs.push(m),
      }, { setTimer: (fn, ms) => { const h = { fn, ms, unref() {} }; probe.timers.push(h); return h; }, clearTimer: () => {}, now: () => Date.now() });
      disk.start();
      await disk.step();
      assert.deepEqual(probe.written, [], '空き 11GB は、書く量 6GB の 2 倍（12GB）に足りないので写さない');
      assert.equal(disk.state().paused?.reason, 'disk');
      assert.equal(disk.state().paused.freeBytes, 11 * GB);
      assert.equal(disk.state().paused.needBytes, 12 * GB);
      assert.equal(probe.timers.at(-1).ms, 10 * 60_000, '止めている間は長い間隔で見直す（叩き続けない）');
      assert.equal(logs.length, 1, '止めたことをログに 1 回残す');
      await disk.step(); await disk.step();
      assert.equal(logs.length, 1, '止めている間、同じログを繰り返さない');
      assert.deepEqual(disk.stats(), { retried: 0, backfilled: 0, failed: 0, gone: 0 }, '止めたことは失敗の印・数に入れない');
      probe.free = 13 * GB;
      await disk.step();
      assert.deepEqual(probe.written, ['x'], '空きが戻れば続きから写す');
      assert.equal(disk.state().paused, null);
      assert.equal(logs.length, 2, '再開もログに残す');
      probe.free = 9 * GB;
      await disk.step();
      assert.deepEqual(probe.written, ['x'], '小さい会話でも、空きが 10GB を下回れば止める');
      assert.equal(disk.state().paused?.needBytes, 10 * GB);
      probe.free = null;
      await disk.step();
      assert.deepEqual(probe.written, ['x', 'y'], '空きを調べられないとき（null）は止めない');
      await disk.step();
      assert.equal(disk.state().paused, null, '写すものが無くなれば止めている状態は消える');
      disk.stop();
      // 実物の関数: 置き場の空きを数で返す（読めなければ null）
      const real = await freeBytesOf(dir);
      assert.ok(real == null || (Number.isFinite(real) && real > 0), 'freeBytesOf は数か null');
      assert.equal(await freeBytesOf(path.join(dir, 'no-such-dir')), null);
      assert.equal(await freeBytesOf(dir, { io: { statfs: async () => ({ bavail: 5n, bsize: 4096n }) } }), 5 * 4096, 'bigint でも数にする');
      // 一覧を出すエージェントが無い（backend が null）なら、何も選ばない（id の既定を持たない）
      assert.equal(pickNext({ conversations: [{ id: 'x', backend: 'claude', nativeId: 'n-x' }], meta: () => null, transcripts: new Map([['n-x', { mtimeMs: 0, size: 1 }]]), days: 30, now: Date.now() }), null);
      // 消える間際でない会話は、実行係も写さない
      const far = createHistoryBackfill({
        backend: () => 'claude', conversations: async () => [{ id: 'f', backend: 'claude', nativeId: 'n-f' }], meta: () => null,
        transcripts: async () => new Map([['n-f', { mtimeMs: Date.now(), size: 1 }]]),
        cleanupDays: async () => ({ days: 30 }), idle: () => true, freeBytes: async () => 100 * GB,
        ingest: async () => { probe.written.push('f'); }, done: async () => {}, gone: async () => {}, fail: async () => {},
      }, { setTimer: () => ({ unref() {} }), clearTimer: () => {} });
      far.start();
      await far.step();
      assert.equal(probe.written.includes('f'), false, '書いたばかり（保持 30 日・残り約 30 日）の会話は、起動しても写さない');
    }
    t.ok('空きの守り: 書く量の 2 倍・10GB の大きい方を下回れば写さず止める（ログ 1 回・state()・再開）。遠い会話は写さない', true);
    t.ok('実行係: 起動直後は待つ・ターンが走る間は写さない・1 件ずつ間を空ける・失敗は印に残して次へ・止めて再開しても重ならない', true);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
