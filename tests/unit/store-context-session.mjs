// コンテキストの記録（contextSession）は大きいので、起動の全件読みでメモリに載せず、使うときにその会話の分だけ DB から読む。
// 記録が失われないこと（ほかの項目の書き込み・読み直し・分岐への引き継ぎ・消去・掃除・書けないとき）と、返す値が元の形であることを確かめる。
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { ROOT } from '../lib/server.mjs';

export const name = 'store-context-session';
export const title = 'コンテキストの記録: DB から使うときに読む（起動で読まない）。元の形・引き継ぎ・掃除・消去・失敗は前のまま';

const url = file => pathToFileURL(path.join(ROOT, file)).href;
const SCRIPT = `
  const store = await import(process.env.STORE_URL);
  const { createContextSession } = await import(process.env.SESSION_URL);
  const { openRaw, openReadOnly, dbPath } = await import(process.env.DB_URL);
  const dir = process.env.PLEIAD_DATA;
  await store.setMeta('a', { title: 't' });   // DB ができてから、別の接続で中を見る
  const reader = openReadOnly(dir);
  const count = (sql, ...args) => reader.prepare(sql).get(...args).n;
  const refs = id => count('SELECT COUNT(*) n FROM context_entry_refs WHERE session_id = ?', id);
  const bodies = () => count('SELECT COUNT(*) n FROM context_entries');
  const version = () => reader.prepare('PRAGMA data_version').get().data_version;
  const has = async id => ['contextSession' in await store.get(id), 'contextSession' in ((await store.getAll())[id] ?? {}), 'contextSession' in (store.peek(id) ?? {})];
  const read = id => store.getContextSession(id);
  const write = value => store.setSessionData('a', 'contextSession', value);
  const entry = id => ({ id, kind: 'instruction', name: id, hash: 'hash-' + id });
  const record = (ids, extra = {}) => ({ policy: { removedMcp: [] }, pin: { files: [] }, report: { status: 'managed', entries: ids.map(entry) }, delivered: { seen: ids }, ...extra });
  const out = {};

  out.empty = [await read('a'), await read('nobody'), await read(undefined), await read(null)].map(v => v === undefined);

  const first = record(['i1', 'i2']);
  const returned = await write(first);
  out.write = { returned, read: await read('a'), has: await has('a'), title: (await store.get('a')).title, refs: refs('a'), bodies: bodies() };

  // 返した値を書き換えても、記録は変わらない（そのつど DB から読み直す）
  const handed = await read('a');
  handed.report.entries.push(entry('junk'));
  handed.delivered = null;
  out.isolated = await read('a');

  // 同じ値は書き直さない（値が undefined のキーがあっても同じ値）
  const before = version();
  await write(record(['i1', 'i2']));
  await write(record(['i1', 'i2'], { added: undefined }));
  out.same = version() === before;

  // 書いた直後に読むと新しい値
  await write({ ...(await read('a')), delivered: null });
  out.updated = await read('a');

  // ほかの項目・メタの書き込みは、contextSession と参照に触れない
  await store.setMeta('a', { title: 'u' });
  await store.setSessionData('a', 'outbox', [{ id: 'm1' }]);
  await store.setMode('a', 'plan');
  await store.setModel('a', 'm');
  await store.setParent('a', 'p');
  await store.recordChange('a', { by: 'human', field: 'status', to: 'done' });
  out.others = { read: await read('a'), refs: refs('a'), has: await has('a') };

  // 分岐への引き継ぎ: 起動し直した後（引き継ぎ元はメモリに記録を持たない）でも写る
  store.closeStore();
  await store.inheritSettings('a', 'child');
  out.inherit = { read: await read('child'), source: await read('a'), has: await has('child'), refs: refs('child') };
  await store.setMeta('plain', { title: 'p' });
  await store.inheritSettings('plain', 'child-plain');
  await store.inheritSettings('nobody', 'child-nobody');
  out.inheritNone = [await read('child-plain'), await read('child-nobody')];

  // 置き換えで参照の無くなった本文は、起動の掃除で消える。使っている本文（引き継ぎ元・先の両方）は残る
  await write(record(['i3']));
  const beforeSweep = bodies();
  await store.removeSession('child');
  store.closeStore();
  await store.get('a');
  out.sweep = { beforeSweep, after: bodies(), read: await read('a') };
  await store.inheritSettings('a', 'keeper');
  await store.removeSession('a');
  store.closeStore();
  await store.get('keeper');
  out.survive = { read: await read('keeper'), bodies: bodies(), removed: [await read('a') === undefined, refs('a')] };
  await store.setMeta('a', { title: 'again' });
  out.recreated = await read('a') === undefined;

  // 会話が無いうちに書くと会話ができる
  await store.setSessionData('fresh', 'contextSession', record(['f1']));
  out.fresh = { read: await read('fresh'), has: await has('fresh'), history: (await store.get('fresh')).history };

  // 起動の読み込みは contextSession の値を読まない（壊しておいても起動し、ほかの項目が読める）
  await write(record(['i9']));
  store.closeStore();
  const raw = openRaw(dbPath(dir));
  const good = raw.prepare('SELECT value FROM session_fields WHERE session_id = ? AND field = ?').get('a', 'contextSession').value;
  const put = value => raw.prepare('UPDATE session_fields SET value = ? WHERE session_id = ? AND field = ?').run(value, 'a', 'contextSession');
  put('{broken');
  out.unread = { title: (await store.get('a')).title, has: await has('a'), use: await read('a').then(() => 'read', () => 'threw') };
  put(good);

  // 書けないとき（別の接続が書き込みのロックを持つ）: 例外で、前のまま。同じ値なら書かないので通る
  raw.exec('BEGIN IMMEDIATE');
  const fails = p => p.then(() => false, () => true);
  out.locked = {
    write: await fails(write(record(['i10']))), fresh: await fails(store.setSessionData('another', 'contextSession', record(['x']))),
    inherit: await fails(store.inheritSettings('a', 'locked-child')), same: await write(record(['i9'])).then(() => true, () => false),
  };
  out.locked.read = await read('a');
  out.locked.created = [store.peek('another') !== null, store.peek('locked-child') !== null, await read('another') !== undefined];
  raw.exec('ROLLBACK');
  raw.close();
  await write(record(['i10']));
  out.retry = await read('a');

  // 「この会話では外す」: 走っていない会話でも DB に残る
  const session = createContextSession({ store, snapshots: null });
  const mcp = { id: 'mcp:s', kind: 'mcp', name: 'srv', status: 'pending' };
  await write({ policy: { removedMcp: [] }, report: { entries: [mcp] } });
  await session.setMcp('a', 'srv', true);
  store.closeStore();
  const kept = await read('a');
  out.mcp = [kept.policy.removedMcp, kept.report.entries.map(e => e.status)];

  // 重なった操作: 会話ごとの「読む → 変える → 書く」は順に流れ、先の除外が消えない
  const kinds = { instruction: null, skill: null, mcp: null };
  const base = () => ({ policy: { version: 2, cwd: dir, owners: { instruction: 'native', skill: 'native', mcp: 'native' }, removedMcp: [],
    plan: { user: { roots: [], kinds }, directory: { roots: [], kinds }, mcp: { disabled: [], prefer: {} }, skill: { prefer: {} } } }, pin: 'old', report: { status: 'managed', entries: [] } });
  const removedNow = async () => (await read('a')).policy.removedMcp;
  // 読み込み直しを、読んだ後・書く前（探索の途中）で止めておく
  const paused = (extra = {}) => {
    let reached, release;
    const started = new Promise(r => { reached = r; }), gate = new Promise(r => { release = r; });
    const made = createContextSession({ store, snapshots: dir + '/snapshots', scanOptions: { home: dir }, plyServers: async () => { reached(); await gate; return null; }, ...extra });
    return { session: made, started, release };
  };
  const wait = ms => new Promise(r => setTimeout(r, ms));

  await write(base());
  await Promise.all([session.setMcp('a', 'one', true), session.setMcp('a', 'two', true)]);
  out.parallel = await removedNow();

  await write(base());
  const slow = paused();
  const reloading = slow.session.refresh('a');
  await slow.started;
  const removing = slow.session.setMcp('a', 'mid', true);
  await wait(50);
  slow.release();
  await Promise.all([reloading, removing]);
  out.during = { removed: await removedNow(), refreshed: Boolean((await read('a')).policy.refreshedAt) };

  await write(base());
  const broken = createContextSession({ store, snapshots: null, plyServers: async () => { throw new Error('boom'); } });
  const settled = await Promise.allSettled([broken.refresh('a'), broken.setMcp('a', 'after', true)]);
  out.failed = [settled.map(s => s.status), await removedNow()];

  // 走っているターンの記録は列を待たない。列で待っていた操作も、ターンが走り始めていればその記録を直す
  await write(base());
  let live = null;
  const turning = paused({ liveRecord: () => live });
  const stale = turning.session.refresh('a');
  await turning.started;
  const queued = turning.session.setMcp('a', 'queued', true);
  await wait(10);
  live = base();
  const direct = await Promise.race([turning.session.setMcp('a', 'now', true).then(() => true), wait(5000).then(() => false)]);
  turning.release();
  await Promise.all([stale, queued]);
  out.live = { direct, record: live.policy.removedMcp, saved: await removedNow() };

  // null は null、undefined は消す。どちらも参照を残さない
  await write(null);
  out.nulled = { read: await read('a'), refs: refs('a') };
  await write(record(['n1']));
  await write(undefined);
  out.cleared = { gone: await read('a') === undefined, refs: refs('a'), title: (await store.get('a')).title };
  console.log(JSON.stringify(out));
`;

export default async function (t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-store-context-'));
  try {
    const result = await new Promise((resolve, reject) => execFile(process.execPath, ['--input-type=module', '-e', SCRIPT], {
      env: { ...process.env, PLEIAD_DATA: dir, STORE_URL: url('core/store.mjs'), DB_URL: url('core/db.mjs'), SESSION_URL: url('core/context-session.mjs') }, maxBuffer: 16 * 1024 * 1024,
    }, (error, stdout, stderr) => error ? reject(new Error(`${error.message}\n${stderr}`)) : resolve(JSON.parse(stdout.trim().split(/\r?\n/).pop()))));
    const entry = id => ({ id, kind: 'instruction', name: id, hash: `hash-${id}` });
    const record = (ids, extra = {}) => ({ policy: { removedMcp: [] }, pin: { files: [] }, report: { status: 'managed', entries: ids.map(entry) }, delivered: { seen: ids }, ...extra });
    const same = isDeepStrictEqual;
    const show = value => JSON.stringify(value);
    const none = [false, false, false];
    const current = record(['i1', 'i2'], { delivered: null });

    t.ok('記録が無い会話・無い会話 ID・ID なしは undefined', same(result.empty, [true, true, true, true]), show(result.empty));
    t.ok('書くと、書いた値を返し、読むと同じ値が返る（entries は参照に分けて持つ）', same(result.write.returned, record(['i1', 'i2'])) && same(result.write.read, record(['i1', 'i2']))
      && result.write.refs === 2 && result.write.bodies === 2, show(result.write));
    t.ok('メモリの記録（get・getAll・peek）には載らない。ほかの項目は残る', same(result.write.has, none) && result.write.title === 't', show(result.write));
    t.ok('返した値を書き換えても、記録は変わらない', same(result.isolated, record(['i1', 'i2'])), show(result.isolated));
    t.ok('同じ値は DB を書き直さない（値が undefined のキーがあっても）', result.same === true);
    t.ok('書いた直後に読むと新しい値', same(result.updated, current), show(result.updated));
    t.ok('ほかの項目・メタの書き込みは contextSession と参照に触れない', same(result.others.read, current) && result.others.refs === 2 && same(result.others.has, none), show(result.others));
    t.ok('起動し直した後でも、分岐先に引き継ぐ（元も残る。分岐先のメモリには載らない）', same(result.inherit.read, current) && same(result.inherit.source, current)
      && same(result.inherit.has, none) && result.inherit.refs === 2, show(result.inherit));
    t.ok('記録の無い会話・無い会話からの引き継ぎは null', same(result.inheritNone, [null, null]), show(result.inheritNone));
    t.ok('起動の掃除は参照の無い本文だけを消す', result.sweep.beforeSweep === 3 && result.sweep.after === 1 && same(result.sweep.read, record(['i3'])), show(result.sweep));
    t.ok('引き継ぎ元を消しても、引き継ぎ先の本文は掃除で消えない', same(result.survive.read, record(['i3'])) && result.survive.bodies === 1 && same(result.survive.removed, [true, 0]), show(result.survive));
    t.ok('会話を消して作り直すと、前の記録は残らない', result.recreated === true);
    t.ok('会話が無いうちに書くと会話ができる（記録は読めて、メモリには載らない）', same(result.fresh.read, record(['f1'])) && same(result.fresh.has, none) && same(result.fresh.history, []), show(result.fresh));
    t.ok('起動の読み込みは contextSession の値を読まない（読むのは使う所だけ）', result.unread.title === 'again' && same(result.unread.has, none) && result.unread.use === 'threw', show(result.unread));
    t.ok('書けないとき（ロック）は例外で、前のまま。新しい会話も分岐先も作らない', result.locked.write && result.locked.fresh && result.locked.inherit
      && same(result.locked.read, record(['i9'])) && same(result.locked.created, [false, false, false]), show(result.locked));
    t.ok('同じ値は書かないので、ロック中でも通る', result.locked.same === true, show(result.locked));
    t.ok('ロックを手放せば書ける', same(result.retry, record(['i10'])), show(result.retry));
    t.ok('走っていない会話の「この会話では外す」が、起動し直しても残る', same(result.mcp, [['srv'], ['removed']]), show(result.mcp));
    t.ok('同時の「この会話では外す」2 つは両方残る', same(result.parallel, ['one', 'two']), show(result.parallel));
    t.ok('読み込み直しの探索の途中の「外す」は、読み込み直した記録にも残る', same(result.during, { removed: ['mid'], refreshed: true }), show(result.during));
    t.ok('前の操作が失敗しても、次の操作は動く', same(result.failed, [['rejected', 'fulfilled'], ['after']]), show(result.failed));
    t.ok('走っているターンの記録は列を待たずに直し、待っていた操作もその記録を直す', result.live.direct && same(result.live.record, ['now', 'queued']) && same(result.live.saved, ['now', 'queued']), show(result.live));
    t.ok('null は null で持ち、参照を残さない', result.nulled.read === null && result.nulled.refs === 0, show(result.nulled));
    t.ok('undefined で消せる。参照も消え、ほかの項目は残る', result.cleared.gone && result.cleared.refs === 0 && result.cleared.title === 'again', show(result.cleared));
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
