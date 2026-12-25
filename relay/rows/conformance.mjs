// 置き場の共通の試験。どの置き場も、同じ試験に通す。
// 試験の枠に依存しない（t は { ok(説明, 条件) } だけ）ので、このパッケージを取り込んだ先からも流せる。
//
//   checkReading(t, open)  読む・既読・変化を追う。すべての置き場
//   checkWriting(t, open)  ホストから受け取る（check・put・remove・上限・保存・復元）。写しを持つ置き場
//
// open({ capBytes }) は空の置き場を作り、次を Promise で返す。
//   place      Place
//   scopes     同じ人のホストの Scope。checkWriting では 2 つ以上
//   viewer     scopes の行を全部読める人（Viewer）
//   outside    { scope, viewer }。scopes とは別の区切りと、その行だけを読める人。置き場が持ち主を区別するなら、別の持ち主の同じ hostId にする
//   show(rows)、hide(ids)  checkReading だけ。scopes[0] の行を出す・消す（写しを持つ置き場は put・remove、PC の中は元の表へ書く）
//   reopen()   checkWriting だけ。閉じて同じ保存先を開き直し、新しい place を返す
//   rollback(write)  checkWriting だけ。バックアップを取り、write(place) を行ってから、その置き場の手順でバックアップへ戻し、新しい place を返す
//   close()
import { fitRow, isUnread, LIMITS, parseRow, rowBytes, RowError } from './contract.mjs';

const T0 = 1_800_000_000_000;

/** @returns {import('./contract.mjs').HostRow} */
export function sampleRow(id, over = {}) {
  return parseRow({
    id, hash: `h-${id}`, kind: 'chat', channelId: null, workspaceId: null, agent: over.kind === 'thread' ? null : 'claude', title: `題 ${id}`, folder: 'app', worktree: false,
    status: null, state: null, createdAt: T0, activityAt: T0, newsAt: null, replyCount: 0, botIds: [], mentionAt: null, readAt: 0, ...over,
  });
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const ids = rows => rows.map(r => r.id);
const sorted = values => [...values].sort();

async function all(place, viewer, limit = LIMITS.listDefault) {
  const rows = [];
  let cursor = null, page, first;
  do {
    page = await place.list(viewer, { cursor, limit });
    first ??= page;
    rows.push(...page.rows);
    cursor = page.next;
  } while (cursor);
  return { epoch: first.epoch, seq: first.seq, rows, olderThan: page.olderThan };
}

/** 端末と同じ追い方。sync() のたびに、最初の一覧か前の続きから今の一覧にする */
function follower(place, viewer) {
  let mark = null;
  let held = new Map();
  const key = r => `${r.hostId}\n${r.id}`;
  return {
    async sync() {
      const change = mark && await place.changes(viewer, { epoch: mark.epoch, since: mark.seq });
      if (!change || change.reset) {
        const list = await all(place, viewer);
        held = new Map(list.rows.map(r => [key(r), r]));
        mark = list;
        return { reset: true, rows: [], removed: [] };
      }
      for (const row of change.rows) held.set(key(row), row);
      for (const gone of change.removed) held.delete(key(gone));
      mark = change;
      return change;
    },
    /** 追ってきた一覧が、今の一覧と同じか */
    async matches() {
      const { rows } = await all(place, viewer);
      return same(sorted([...held.values()].map(r => JSON.stringify(r))), sorted(rows.map(r => JSON.stringify(r))));
    },
  };
}

/** 合図が来ない置き場で、試験を止めたままにしない期限 */
const NUDGE_TIMEOUT_MS = 5000;

/** 次の合図を待つ。合図は書き込みの返りより後に届いてよい */
async function nextNudge(place, viewer, write) {
  let stop, timer;
  const nudged = new Promise(resolve => {
    timer = setTimeout(resolve, NUDGE_TIMEOUT_MS, false);
    stop = place.watch(viewer, () => resolve(true));
  });
  try {
    await stop;
    await write();
    return await nudged;
  } finally {
    clearTimeout(timer);
    await (await stop)();
  }
}

async function using(open, options, fn) {
  const ctx = await open(options);
  try { await fn(ctx); } finally { await ctx.close(); }
}

export async function checkReading(t, open) {
  await using(open, {}, async ({ place, scopes: [{ hostId }], viewer, outside, show, hide }) => {
    const chat = sampleRow('chat', { folder: 'repo', worktree: true, status: '確認中', state: 'waiting', createdAt: T0 - 5, activityAt: T0 + 3, newsAt: T0 + 2, readAt: T0 + 1 });
    const thread = sampleRow('thread', { kind: 'thread', channelId: 'c1', state: 'working', activityAt: T0 + 2, newsAt: T0 + 2, replyCount: 4,
      botIds: ['b1', 'b2'], mentionAt: T0 + 1, readAt: T0 + 2 });
    await show([chat, thread, ...[1, 2, 3, 4].map(n => sampleRow(`old${n}`, { activityAt: T0 - n }))]);

    const first = await all(place, viewer);
    t.ok('最後の動きの新しい順に出る', same(ids(first.rows), ['chat', 'thread', 'old1', 'old2', 'old3', 'old4']));
    for (const { hash: _, ...fields } of [chat, thread]) {
      const got = first.rows.find(r => r.id === fields.id);
      t.ok(`送った欄がそのまま返る（${fields.kind}）`, Object.entries(fields).every(([name, value]) => same(got[name], value)) && got.hostId === hostId && !('hash' in got));
    }
    t.ok('未読は、最後の返信か完了と既読の時刻で決まる', isUnread(first.rows[0]) && !isUnread(first.rows[1]));

    const page = await place.list(viewer, { cursor: null, limit: 2 });
    await show([sampleRow('old3', { hash: 'moved', activityAt: T0 + 9 })]);
    const rest = [];
    for (let cursor = page.next; cursor;) {
      const next = await place.list(viewer, { cursor, limit: 2 });
      rest.push(...next.rows);
      cursor = next.next;
    }
    t.ok('続きを読む間に行が先頭へ動いても、重ならず、ほかの行が抜けない', same([...ids(page.rows), ...ids(rest)], ['chat', 'thread', 'old1', 'old2', 'old4']));
    const during = await place.changes(viewer, { epoch: page.epoch, since: page.seq });
    t.ok('読む間に動いた行は、最初のページの連番からの変化で届く', same(ids(during.rows), ['old3']));

    const mine = follower(place, viewer), theirs = follower(place, outside.viewer);
    await mine.sync();
    await theirs.sync();
    t.ok('変わっていなければ、何も返らない', same(await mine.sync().then(c => [c.rows, c.removed]), [[], []]));

    let stopped = 0, leaked = 0;
    const stop = await place.watch(viewer, () => { stopped++; });
    await stop();
    const stopOutside = await place.watch(outside.viewer, () => { leaked++; });
    t.ok('変わると合図が来る', await nextNudge(place, viewer, () => place.read(viewer, [{ hostId, id: 'chat', readAt: T0 + 2 }])));
    await place.read(viewer, [{ hostId, id: 'chat', readAt: T0 + 1 }]);
    await place.read(outside.viewer, [{ hostId, id: 'chat', readAt: T0 + 8 }]);
    await place.read(viewer, [{ hostId, id: 'missing', readAt: T0 }]);
    const read = (await mine.sync()).rows;
    t.ok('既読は大きい方の時刻だけが残り、読めない人の既読は入らない', same(ids(read), ['chat']) && read[0].readAt === T0 + 2 && !isUnread(read[0]));

    await show([sampleRow('chat', { hash: 'renamed', title: '新しい題', activityAt: T0 + 20 })]);
    t.ok('行が消えた時も合図が来る', await nextNudge(place, viewer, () => hide(['old4'])));
    const change = await mine.sync();
    t.ok('変わった行だけが、既読を保って届く', change.rows.length === 1 && change.rows[0].title === '新しい題' && change.rows[0].readAt === T0 + 2);
    t.ok('消えた行が届く', same(change.removed, [{ hostId, id: 'old4' }]));
    t.ok('変化を重ねた一覧は、読み直した一覧と同じになる', await mine.matches());

    const hidden = await theirs.sync();
    t.ok('読めない人には、一覧・変化・合図のどれも届かない', !(await all(place, outside.viewer)).rows.length && !hidden.rows.length && !hidden.removed.length && leaked === 0);
    t.ok('ほかのワークスペースとして読むと、1 行も出ない', !(await all(place, { ...viewer, workspaceId: 'other-org' })).rows.length);
    t.ok('版（epoch）が違えば、読み直しになる', (await place.changes(viewer, { epoch: 'other', since: 0 })).reset === true);
    const now = await place.list(viewer, { cursor: null, limit: 1 });
    t.ok('置き場より進んだ連番は、読み直しになる', (await place.changes(viewer, { epoch: now.epoch, since: now.seq + 1 })).reset === true);
    await stopOutside();
    t.ok('やめた後は合図が来ない', stopped === 0);
  });
}

export async function checkWriting(t, open) {
  const entry = ({ id, hash, state, activityAt, readAt }) => ({ id, hash, state, activityAt, readAt });

  await using(open, {}, async (ctx) => {
    const { scopes: [a, b], viewer, outside } = ctx;
    let { place } = ctx;
    const rows = ['1', '2', '3'].map((id, n) => sampleRow(id, { activityAt: T0 + n, newsAt: T0, readAt: T0 }));
    const empty = await place.check(a, rows.map(entry));
    t.ok('空の置き場は、全部の行を求める', same(sorted(empty.need), ['1', '2', '3']) && !empty.reads.length);
    await place.put(a, rows);
    await place.put(b, [sampleRow('1', { title: '別のホスト', activityAt: T0 - 1 })]);
    await place.put(outside.scope, [sampleRow('1', { title: '区切りの外' }), sampleRow('8', { title: '区切りの外' })]);
    t.ok('揃っていれば、何も求めない', !(await place.check(a, rows.map(entry))).need.length);

    const mine = follower(place, viewer), theirs = follower(place, outside.viewer);
    await mine.sync();
    await theirs.sync();
    await place.read(viewer, [{ hostId: a.hostId, id: '1', readAt: T0 + 50 }]);
    const again = await place.check(a, [entry(rows[0]), { ...entry(rows[1]), hash: 'changed', readAt: T0 + 60 }]);
    t.ok('違う行だけを求める', same(again.need, ['2']));
    t.ok('置き場の方が新しい既読を、ホストへ返す', same(again.reads, [{ id: '1', readAt: T0 + 50 }]));
    const after = (await all(place, viewer)).rows;
    t.ok('並びに無い行だけが消え、ほかのホストの行は残る', same(after.map(r => [r.hostId, r.id]), [[a.hostId, '2'], [a.hostId, '1'], [b.hostId, '1']]));
    t.ok('ホストの方が新しい既読は、行を求めなくても入る', after[0].readAt === T0 + 60);
    t.ok('照合で消えた行も、端末に届く', same((await mine.sync()).removed, [{ hostId: a.hostId, id: '3' }]) && await mine.matches());

    await place.put(b, [sampleRow('2', { hash: 'x', title: '別のホスト' })]);
    await place.remove(b, ['1']);
    await place.remove(a, ['8']);
    const kept = (await all(place, viewer)).rows.filter(r => r.hostId === a.hostId);
    t.ok('同じ id でも、別のホストの行は書けず、消せない', same(kept.map(r => [r.id, r.title]), [['2', '題 2'], ['1', '題 1']]));

    place = await ctx.reopen();
    t.ok('開き直しても、行と既読がそのまま出る', same((await all(place, viewer)).rows.filter(r => r.hostId === a.hostId), kept));
    await place.remove(a, ['1']);
    await place.put(a, [sampleRow('1', { hash: 'new' })]);
    t.ok('消した行の既読は残らない', (await all(place, viewer)).rows.find(r => r.hostId === a.hostId && r.id === '1').readAt === 0);
    await place.check(a, []);
    t.ok('空の照合で、そのホストの写しが全部消える', !(await all(place, viewer)).rows.some(r => r.hostId === a.hostId));
    t.ok('照合と削除は、区切りの外の行に届かない', same(sorted((await all(place, outside.viewer)).rows.map(r => r.title)), ['区切りの外', '区切りの外']));
  });

  await using(open, {}, async (ctx) => {
    const { scopes: [a], viewer } = ctx;
    await ctx.place.put(a, [sampleRow('1')]);
    let lost;
    const place = await ctx.rollback(async (before) => {
      await before.put(a, [sampleRow('1', { hash: 'lost', title: '失われる題' }), sampleRow('2')]);
      lost = await before.list(viewer, { cursor: null, limit: 10 });
    });
    for (let n = 0; n < 5; n++) await place.put(a, [sampleRow('3', { hash: `after-${n}` })]);
    t.ok('バックアップから戻した後は、前に読んだ端末が読み直しになる', (await place.changes(viewer, { epoch: lost.epoch, since: lost.seq })).reset === true);
  });

  const size = rowBytes(sampleRow('00'));
  await using(open, { capBytes: size * 10 }, async ({ place, scopes: [a, b], viewer }) => {
    const id = n => String(n).padStart(2, '0');
    const keepers = [
      sampleRow('working', { activityAt: T0 + 1, state: 'working' }),
      sampleRow('waiting', { activityAt: T0 + 2, state: 'waiting' }),
    ];
    await place.put(a, [...keepers, sampleRow('unread', { activityAt: T0 + 3, newsAt: T0 + 3 })]);
    await place.put(b, Array.from({ length: 5 }, (_, n) => sampleRow(id(n), { activityAt: T0 + 10 + n })));
    const before = await all(place, viewer);
    t.ok('上限までは、何も消えない', before.olderThan === null && before.rows.length === 8);
    const mine = follower(place, viewer);
    await mine.sync();
    await place.put(a, Array.from({ length: 5 }, (_, n) => sampleRow(id(n), { activityAt: T0 + 20 + n })));
    const { rows, olderThan } = await all(place, viewer);
    t.ok('上限を超えたら古い行から消え、動作中と返事待ちだけは残る', keepers.every(k => rows.some(r => r.id === k.id)) && !rows.some(r => r.id === 'unread'));
    t.ok('新しい行は残る', rows.filter(r => r.activityAt >= T0 + 20).length === 5 && !rows.some(r => r.hostId === b.hostId && r.id === '00'));
    t.ok('消した境の時刻が分かる', olderThan >= T0 + 10 && rows.every(r => r.activityAt > olderThan || r.state));
    await mine.sync();
    t.ok('上限で消えた行も、端末から消える', await mine.matches());

    const gone = sampleRow('00', { activityAt: T0 + 10 });
    const held = rows.filter(r => r.hostId === b.hostId).map(r => ({ id: r.id, hash: `h-${r.id}`, state: r.state, activityAt: r.activityAt, readAt: 0 }));
    t.ok('境より古い行は、つなぎ直しても求めない', !(await place.check(b, [...held, entry(gone)])).need.length);
    t.ok('境より古くても、切れている間に動き始めた行は、つなぎ直した時に求める', same((await place.check(b, [...held, { ...entry(gone), state: 'working' }])).need, ['00']));
    t.ok('境より古い行は、送られても受け取らない', same((await place.put(b, [gone])).skipped, ['00']));
    t.ok('境より古くても、動き始めた行は受け取る', !(await place.put(b, [sampleRow('00', { activityAt: T0 + 10, state: 'working' })])).skipped.length);
  });
}

/** 口の決まりそのもの（検証と 1 行の上限）。置き場には依らない */
export function checkContract(t) {
  const row = sampleRow('r');
  const refused = (over, code = 'INVALID') => {
    try { parseRow({ ...row, ...over }); } catch (error) { return error instanceof RowError && error.code === code; }
    return false;
  };
  t.ok('チームの行は断る', refused({ workspaceId: 'org' }, 'NO_TEAM'));
  t.ok('フォルダーのパスは断る', ['/home/me/app', 'C:\\work\\app'].every(folder => refused({ folder })));
  t.ok('形の違う行は断る', refused({ title: 'x'.repeat(LIMITS.title + 1) }) && refused({ kind: 'thread' }) && refused({ activityAt: -1 }) && refused({ agent: null }) && refused({ agent: 'x'.repeat(LIMITS.agent + 1) }) && refused({ state: 'idle' }));
  t.ok('知らない欄は捨てる', !('later' in parseRow({ ...row, later: 1 })));

  const big = { ...row, botIds: Array.from({ length: 200 }, (_, n) => `bot-${n}-${'x'.repeat(40)}`) };
  const fitted = fitRow(big);
  t.ok('大きすぎる行は断られ、bot を古い方から削れば通る', refused(big) && rowBytes(fitted) <= LIMITS.rowBytes && same(parseRow(fitted), fitted) && fitted.botIds.at(-1) === big.botIds.at(-1));
}
