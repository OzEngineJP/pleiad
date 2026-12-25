// 正本の置き場の共通の試験。どの置き場も、同じ試験に通す。
// 試験の枠に依存しない（t は { ok(説明, 条件) } だけ）ので、このパッケージを取り込んだ先からも流せる。
//
//   checkContract(t)     口の決まりそのもの（検証と、チームで見える範囲）。置き場には依らない
//   checkPlace(t, open)  読む・書く・食い違い・送り直し・bot の削除・移行・上限・復元。すべての置き場
//
// open({ capBytes }) は空の置き場を作り、次を Promise で返す。
//   place      Place
//   scope、viewer      持ち主の区切りと、その全部を読み書きできる人
//   outside    { scope, viewer }。別の区切り（置き場が持ち主を区別するなら別の持ち主、しないなら別のワークスペース）
//   reopen()   閉じて同じ保存先を開き直し、新しい place を返す
//   rollback(write)  バックアップを取り、write(place) を行ってから、その置き場の手順でバックアップへ戻し、新しい place を返す
//   close()
import { botHostId, canReadItem, CLOSED, ItemError, LIMITS, parseRead, parseWrite } from './contract.mjs';

const T0 = 1_800_000_000_000;
const RUN = { backend: 'claude', model: '', effort: '', mode: '' };

/** 種類ごとの、いちばん小さい中身 */
export const SAMPLES = Object.freeze({
  channel: { kind: 'channel', name: '部屋', purpose: '', memo: '', members: [], people: [{ uid: 'u1', addedBy: null, addedAt: T0 }], statuses: null, createdAt: T0 },
  heading: { icon: '', order: 1 },
  bot: { name: '助手', icon: '', color: 1, persona: '', run: RUN, usualHostId: null, sendToOthers: true, pulse: {}, memory: {}, createdAt: T0, updatedAt: T0 },
  bot_host: { botId: 'b1', hostId: 'h1', own: false, run: null, account: '', endpoint: '', folders: [{ path: '/work', access: 'rw' }] },
  memory: { botId: 'b1', text: '覚えたこと', at: T0, updatedAt: T0 },
  memory_log: { botId: 'b1', op: 'add', id: 'm1', at: T0 },
  memory_use: { botId: 'b1', at: T0 },
  todo: { botId: 'b1', title: 'やること', text: '', status: 'todo', order: 1, after: [], links: [] },
  routine: { name: '毎朝', botId: 'b1', channelId: 'c1', hostId: 'h1', prompt: '', trigger: {}, mode: '', approvalTimeoutMin: 5, notify: 'all', paused: false, createdBy: { kind: 'human' }, createdAt: T0 },
  [CLOSED]: { at: T0, by: 'h1', to: null },
});
const idOf = (kind, id) => (kind === CLOSED ? CLOSED : kind === 'bot_host' ? botHostId('b1', 'h1') : id);

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const keys = marks => marks.map(m => `${m.kind}/${m.id}`).sort();

/** 書く 1 件。over は中身の一部か、null（消す） */
export const change = (kind, id, base, over = {}) => ({ kind, id, base, data: over && { ...SAMPLES[kind], ...over } });

/** 端末やホストと同じ追い方。sync() のたびに、続きを最後まで読んで写しを今にする */
function follower({ place, scope, viewer }, query = {}) {
  let held = new Map(), epoch = null, seq = 0;
  const read = parsed => place.read(scope, viewer, parseRead({ ...query, ...parsed }));
  return {
    async sync() {
      const got = [];
      let page;
      do {
        page = await read(epoch ? { epoch, since: seq } : {});
        if (page.reset) {
          held = new Map(); epoch = null; seq = 0;
          got.push('reset');
          continue;
        }
        for (const { kind, id, rev, data } of page.items) held.set(`${kind}/${id}`, { rev, data });
        for (const gone of page.removed) held.delete(`${gone.kind}/${gone.id}`);
        got.push(...keys([...page.items, ...page.removed]));
        ({ epoch, seq } = page);
      } while (page.reset || page.more);
      return got;
    },
    keys: () => [...held.keys()].sort(),
    data: (kind, id) => held.get(`${kind}/${id}`)?.data,
    rev: (kind, id) => held.get(`${kind}/${id}`)?.rev ?? 0,
    mark: () => ({ epoch, seq }),
  };
}

/** 合図が来ない置き場で、試験を止めたままにしない期限 */
const NUDGE_TIMEOUT_MS = 5000;

async function nudges({ place, scope, viewer }, write) {
  let stop, timer;
  const nudged = new Promise((resolve) => {
    timer = setTimeout(resolve, NUDGE_TIMEOUT_MS, false);
    stop = place.watch(scope, viewer, () => resolve(true));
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
  try { await fn(ctx, (...items) => ctx.place.write(ctx.scope, ctx.viewer, parseWrite({ items }, ctx.scope))); } finally { await ctx.close(); }
}

const codeOf = async (fn) => {
  try { await fn(); } catch (error) { return error instanceof ItemError ? error.code : error; }
  return null;
};

export async function checkPlace(t, open) {
  await using(open, {}, async (ctx, write) => {
    const { place, scope, viewer, outside } = ctx;
    const mine = follower(ctx);
    await mine.sync();
    t.ok('空の置き場は、空の一覧を返す', !mine.keys().length);

    const all = ['bot', ...Object.keys(SAMPLES).filter(kind => kind !== 'bot' && kind !== CLOSED)].map(kind => change(kind, idOf(kind, kind === 'bot' ? 'b1' : `${kind}1`), 0));
    all[0].data.later = { deep: [1, '欄'] };
    const first = await write(...all);
    t.ok('全部の種類を 1 回で書け、版が 1 件ずつ増える', first.revs?.length === all.length && first.revs.every((rev, n) => n === 0 || rev > first.revs[n - 1]) && first.seq === first.revs.at(-1));
    await mine.sync();
    t.ok('書いた中身と版が、知らない欄も含めてそのまま返る', all.every((item, n) => same(mine.data(item.kind, item.id), item.data) && mine.rev(item.kind, item.id) === first.revs[n]));
    t.ok('変わっていなければ、何も返らない', !(await mine.sync()).length);

    const few = follower(ctx, { limit: 2 }), bots = follower(ctx, { kinds: ['bot', 'heading', 'unknown'] });
    await few.sync();
    await bots.sync();
    t.ok('少しずつ読んでも、同じ全部になる', same(few.keys(), mine.keys()));
    t.ok('種類を絞って読める。知らない種類は断られない', same(bots.keys(), ['bot/b1', 'heading/heading1']));

    const page = await place.read(scope, viewer, parseRead({ limit: 1 }));
    await write(change('heading', 'heading1', mine.rev('heading', 'heading1'), { order: 2 }), change('channel', 'channel1', mine.rev('channel', 'channel1'), null));
    const seen = [];
    for (let at = page; ;) {
      seen.push(...at.items.filter(i => i.kind === 'heading').map(i => i.data.order), ...at.removed.map(i => i.id));
      if (!at.more) break;
      at = await place.read(scope, viewer, parseRead({ epoch: at.epoch, since: at.seq, limit: 1 }));
    }
    t.ok('読む間に変わった物と消えた物も、続きで 1 回ずつ届く', same(seen, [2, 'channel1']));
    t.ok('変わった物だけが届き、消えた物は写しから消える', same((await mine.sync()).sort(), ['channel/channel1', 'heading/heading1']) && !mine.data('channel', 'channel1'));

    const at = mine.rev('memory', 'memory1');
    await write(change('memory', 'memory1', at, { text: '先の直し' }));
    const late = await write(change('memory', 'memory1', at, { text: '遅れた直し' }), change('memory', 'm2', 0));
    await mine.sync();
    t.ok('読んだ後に変わった物へは書けず、同じ回のほかの物も書かれない', same(keys(late.conflicts ?? []), ['memory/memory1']) && late.conflicts[0].rev === mine.rev('memory', 'memory1')
      && mine.data('memory', 'memory1').text === '先の直し' && !mine.data('memory', 'm2'));
    const again = await write(change('memory', 'memory1', at, { text: '先の直し' }));
    t.ok('返事を受け取れずに同じ物を送り直しても、二重に変わらず、済んだことになる', same(again.revs, [mine.rev('memory', 'memory1')]) && !(await mine.sync()).length);

    const dropped = mine.rev('memory', 'memory1');
    const gone = await write(change('memory', 'memory1', dropped, null));
    t.ok('消した物を古い版で書いても、戻らない', keys((await write(change('memory', 'memory1', dropped, { text: '戻る' }))).conflicts ?? []).length === 1);
    t.ok('一度あった物を、無かったことにしては作れない', (await write(change('memory', 'memory1', 0, { text: '戻る' }))).conflicts?.[0].rev === gone.revs[0]);
    t.ok('消すのを送り直しても、済んだことになる', same((await write(change('memory', 'memory1', dropped, null))).revs, gone.revs));
    t.ok('今の版を知っていれば、消した物を戻せる', (await write(change('memory', 'memory1', gone.revs[0], { text: '戻した' }))).revs?.[0] > gone.revs[0]);

    const race = await Promise.all([1, 2].map(n => write(change('heading', '同時', 0, { order: n }))));
    t.ok('同時に作っても、1 つだけが通る', race.filter(r => r.revs).length === 1 && race.filter(r => r.conflicts).length === 1);

    await mine.sync();
    t.ok('変わると合図が来る', await nudges(ctx, () => write(change('heading', '合図', 0))));
    let after = 0, leaked = 0;
    const stop = await place.watch(scope, viewer, () => { after++; });
    await stop();
    const stopOutside = await place.watch(outside.scope, outside.viewer, () => { leaked++; });
    const theirs = follower({ place, ...outside });
    await theirs.sync();
    t.ok('別の区切りからは、何も読めない', !theirs.keys().length);
    await place.write(outside.scope, outside.viewer, parseWrite({ items: [change('bot', 'b1', 0, { name: '外' })] }, outside.scope));
    leaked = 0;
    await write(change('bot', 'b1', mine.rev('bot', 'b1'), { name: '新しい名前' }));
    await mine.sync();
    await theirs.sync();
    t.ok('同じ id でも、別の区切りの物は混ざらず、合図も届かない', mine.data('bot', 'b1').name === '新しい名前' && theirs.data('bot', 'b1').name === '外' && leaked === 0);
    await stopOutside();
    t.ok('やめた後は合図が来ない', after === 0);

    const { epoch, seq } = mine.mark();
    t.ok('epoch が違うか、置き場より進んだ番号なら、読み直しになる', (await place.read(scope, viewer, parseRead({ epoch: 'other', since: 0 }))).reset === true
      && (await place.read(scope, viewer, parseRead({ epoch, since: seq + 1 }))).reset === true);
    const held = mine.keys(), revs = held.map(key => mine.rev(...key.split('/')));
    ctx.place = await ctx.reopen();
    const back = follower(ctx);
    await back.sync();
    t.ok('開き直しても、中身と版が変わらない', same(back.keys(), held) && same(held.map(key => back.rev(...key.split('/'))), revs));
  });

  await using(open, {}, async (ctx, write) => {
    const mine = follower(ctx);
    t.ok('無い bot の記憶は書けない', same(keys((await write(change('memory', 'm1', 0))).conflicts ?? []), ['bot/b1']));
    await write(change('bot', 'b1', 0), change('bot', 'b2', 0));
    await write(change('bot_host', 'b1:h1', 0), ...['m1', 'm2'].map(id => change('memory', id, 0)), change('memory', 'other', 0, { botId: 'b2' }),
      change('memory_log', 'l1', 0), change('memory_use', 'm1', 0), change('todo', 't1', 0), change('routine', 'r1', 0));
    await mine.sync();
    t.ok('bot を消すのと、その bot の記憶を足すのは、一緒にできない', Boolean((await write(change('bot', 'b1', mine.rev('bot', 'b1'), null), change('memory', 'm3', 0))).conflicts));
    await write(change('bot', 'b1', mine.rev('bot', 'b1'), null));
    const got = await mine.sync();
    t.ok('bot を消すと、記憶・履歴・ToDo・ホストごとの設定も一緒に消え、ほかの bot の物とルーティンは残る', same(mine.keys(), ['bot/b2', 'memory/other', 'routine/r1']) && got.length === 7);
    t.ok('消えた bot へ、切れていたホストが記憶を足しても入らない', same(keys((await write(change('memory', 'late', 0))).conflicts ?? []), ['bot/b1']));
  });

  await using(open, {}, async (ctx, write) => {
    await write(change('heading', '前', 0));
    const starts = await Promise.all(['h1', 'h2'].map(by => write(change(CLOSED, CLOSED, 0, { by }))));
    t.ok('移行は、先に始めた 1 つだけが通る', starts.filter(r => r.revs).length === 1);
    const closed = starts.find(r => r.revs).revs[0];
    t.ok('移行を始めた後は、ほかの物を書けない', same((await write(change('heading', '後', 0))).conflicts, [{ kind: CLOSED, id: CLOSED, rev: closed }]));
    const mine = follower(ctx);
    await mine.sync();
    t.ok('移行の間も、全部を読める', same(mine.keys(), [`${CLOSED}/${CLOSED}`, 'heading/前']));
    const moved = await write(change(CLOSED, CLOSED, closed, { to: 'plus' }));
    t.ok('移り先を書ける', Boolean(moved.revs));
    await write(change(CLOSED, CLOSED, moved.revs[0], null));
    t.ok('印を消せば、また書ける', Boolean((await write(change('heading', '後', 0))).revs));
  });

  const size = 10_000;
  const big = (id, base = 0, over = {}) => change('memory', id, base, { text: 'x'.repeat(size), ...over });
  await using(open, { capBytes: size * 3 }, async (ctx, write) => {
    await write(change('bot', 'b1', 0), big('1'), big('2'));
    t.ok('上限を超える分は断られ、何も書かれない', await codeOf(() => write(change('heading', '一緒', 0), big('3'))) === 'FULL');
    const mine = follower(ctx);
    await mine.sync();
    t.ok('断られた後も、前の中身のまま読める', same(mine.keys(), ['bot/b1', 'memory/1', 'memory/2']));
    t.ok('消せば、また書ける', Boolean((await write(change('memory', '1', mine.rev('memory', '1'), null), big('3'))).revs));
  });

  await using(open, {}, async (ctx, write) => {
    const kept = await write(change('heading', '残る', 0), change('heading', '直す', 0));
    let lost, reader;
    ctx.place = await ctx.rollback(async (place) => {
      ctx.place = place;
      reader = follower(ctx);
      lost = await write(change('heading', '失われる', 0), change('heading', '直す', kept.revs[1], { order: 9 }));
      await reader.sync();
    });
    const got = await write(change('heading', '直す', lost.revs[1], { order: 10 }));
    t.ok('バックアップから戻した後、失われた版をもとにした書き込みは断られる', got.conflicts?.[0].rev === kept.revs[1]);
    t.ok('戻した後の番号は、失われた番号と重ならない', (await write(change('heading', '新しい', 0))).revs[0] > lost.revs[1]);
    const { epoch, seq } = reader.mark();
    t.ok('戻した後は、前に読んだ端末が読み直しになる', (await ctx.place.read(ctx.scope, ctx.viewer, parseRead({ epoch, since: seq }))).reset === true);
  });
}

export function checkContract(t) {
  const mine = { workspaceId: null, ownerUid: 'u1' }, team = { workspaceId: 'org', ownerUid: 'u1' };
  const refused = (item, scope = mine) => {
    try { parseWrite({ items: [item].flat() }, scope); } catch (error) { return error instanceof ItemError && error.code === 'INVALID'; }
    return false;
  };
  t.ok('どの種類も、見本の中身が通る', Object.keys(SAMPLES).every(kind => !refused(change(kind, idOf(kind, 'x'), 0))));
  t.ok('知らない種類と、形の違う中身は断る', refused({ kind: 'later', id: 'x', base: 0, data: {} }) && refused({ kind: 'bot', id: 'x', base: 0 }) && refused(change('bot', 'x', 0, { name: 1 }))
    && refused(change('bot', '', 0)) && refused(change('bot', 'x', -1)) && refused(change('bot_host', 'x', 0)) && refused(change(CLOSED, 'x', 0)));
  t.ok('1 件の大きさの上限を超えたら断る', refused(change('bot', 'x', 0, { persona: 'x'.repeat(LIMITS.itemBytes) })));
  t.ok('1 回に同じ物を 2 つは書けない', refused([change('heading', 'x', 0), change('heading', 'x', 0)]));
  t.ok('断りの文に、中身と id を入れない', (() => {
    try { parseWrite({ items: [change('heading', '題', 0, { order: '題' })] }, mine); } catch (error) { return !error.message.includes('題'); }
    return false;
  })());
  t.ok('チームのチャンネルには、見える人の並びが要る', refused(change('channel', 'c', 0, { people: undefined }), team) && refused(change('channel', 'c', 0, { home: true }), team)
    && !refused(change('channel', 'c', 0, { people: undefined })));

  const person = uid => ({ uid, addedBy: null, addedAt: T0 });
  const channels = { open: { ...SAMPLES.channel, people: [person('a'), person('b')] }, dm: { ...SAMPLES.channel, kind: 'direct', people: [person('a'), person('b')] } };
  const sees = (viewer, kind, data) => canReadItem(viewer, { kind, id: 'x', data }, id => channels[id]);
  const [a, admin, host] = [{ uid: 'a', role: 'member' }, { uid: 'z', role: 'admin' }, { uid: 'z', role: 'member', host: true }];
  t.ok('チームのチャンネルと、人どうしの DM は、並びに居る人だけが読める', Object.values(channels).every(c => sees(a, 'channel', c) && !sees(admin, 'channel', c) && sees(host, 'channel', c)));
  t.ok('ルーティンは、投稿先のチャンネルを読める人だけが読める', ['open', 'dm'].every(channelId => sees(a, 'routine', { channelId }) && !sees(admin, 'routine', { channelId })) && !sees(a, 'routine', { channelId: '無い' }));
  t.ok('bot は全員、その記憶とホストごとの設定は管理する人だけが読める', sees(a, 'bot', SAMPLES.bot) && ['memory', 'memory_log', 'bot_host', 'todo'].every(kind => !sees(a, kind, SAMPLES[kind]) && sees(admin, kind, SAMPLES[kind])));
}
