// 正本の置き場の共通の試験。どの置き場も、同じ試験に通す。
// 試験の枠に依存しない（t は { ok(説明, 条件) } だけ）ので、このパッケージを取り込んだ先からも流せる。
//
//   checkContract(t)     口の決まりそのもの（検証と、チームで見える範囲・書ける範囲）。置き場には依らない
//   checkPlace(t, open)  読む・書く・食い違い・送り直し・bot の削除・移行・上限・復元。すべての置き場
//   checkTeamPlace(t, open)  共有ホストの印・消えた物を知らせる範囲・役割と共有が変わった時。チームの物を受け取る置き場だけ
//
// open({ capBytes }) は空の置き場を作り、次を Promise で返す。
//   place      Place
//   scope、viewer      持ち主の区切りと、その全部を読み書きできる人
//   outside    { scope, viewer }。別の区切り（置き場が持ち主を区別するなら別の持ち主、しないなら別のワークスペース）
//   reopen()   閉じて同じ保存先を開き直し、新しい place を返す
//   rollback(write)  バックアップを取り、write(place) を行ってから、その置き場の手順でバックアップへ戻し、新しい place を返す
//   settled()  （任意）ここまでの書き込みの合図が届き終わるのを待つ。合図が write の返事より遅れて届きうる置き場だけが持つ
//   close()
//
// checkTeamPlace の open() は、空のチームに、管理者のホスト admin と、普通のメンバーのホスト one・two（どれも共有している）を用意し、次を Promise で返す。
//   place、scope、settled、close  上と同じ
//   as(who)    その資格の、今の Viewer。要求のたびに呼ぶ
//   change(who, { role?, shared? })  持ち主の役割か、共有を変える
import { botHostId, canReadItem, canWriteItems, childOfBot, CLOSED, hostMarkOf, isTeamHost, itemBytes, ItemError, LIMITS, parseRead, parseWrite, viewerOf } from './contract.mjs';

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
function follower({ place, scope, viewer, as = () => viewer }, query = {}) {
  let held = new Map(), epoch = null, seq = 0;
  const read = async parsed => place.read(scope, await as(), parseRead({ ...query, ...parsed }));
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
    await ctx.settled?.();
    t.ok('変わると合図が来る', await nudges(ctx, () => write(change('heading', '合図', 0))));
    let after = 0, leaked = 0;
    const stop = await place.watch(scope, viewer, () => { after++; });
    await stop();
    const stopOutside = await place.watch(outside.scope, outside.viewer, () => { leaked++; });
    const theirs = follower({ place, ...outside });
    await theirs.sync();
    t.ok('別の区切りからは、何も読めない', !theirs.keys().length);
    await place.write(outside.scope, outside.viewer, parseWrite({ items: [change('bot', 'b1', 0, { name: '外' })] }, outside.scope));
    await ctx.settled?.();
    leaked = 0;
    await write(change('bot', 'b1', mine.rev('bot', 'b1'), { name: '新しい名前' }));
    await mine.sync();
    await theirs.sync();
    await ctx.settled?.();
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
    const many = Array.from({ length: 20 }, (_, n) => change('memory', `big${n}`, 0, { text: 'x'.repeat(LIMITS.itemBytes - 1024) }));
    await write(change('bot', 'b1', 0), ...many);
    const first = await ctx.place.read(ctx.scope, ctx.viewer, parseRead({}));
    const size = first.items.reduce((sum, { data }) => sum + itemBytes(JSON.stringify(data)), 0);
    const all = follower(ctx);
    await all.sync();
    t.ok('大きい中身は 1 回の返事を大きさで区切り、続きで全部を読める', first.more && size <= LIMITS.readBytes && all.keys().length === many.length + 1, `${size} ${all.keys().length}`);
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
    // 番号は時刻から付ける（contract.mjs の Place）。本物の復元は失われた番号の時刻を過ぎて終わるが、ここでは同じミリ秒のうちに終わることがある
    while (Date.now() <= lost.revs[1]) await new Promise(resolve => setTimeout(resolve, 1));
    const got = await write(change('heading', '直す', lost.revs[1], { order: 10 }));
    t.ok('バックアップから戻した後、失われた版をもとにした書き込みは断られる', got.conflicts?.[0].rev === kept.revs[1]);
    t.ok('戻した後の番号は、失われた番号と重ならない', (await write(change('heading', '新しい', 0))).revs[0] > lost.revs[1]);
    const { epoch, seq } = reader.mark();
    t.ok('戻した後は、前に読んだ端末が読み直しになる', (await ctx.place.read(ctx.scope, ctx.viewer, parseRead({ epoch, since: seq }))).reset === true);
  });
}

export async function checkTeamPlace(t, open) {
  const ctx = await open();
  try {
    const { place, scope, as, change: alter } = ctx;
    const write = async (who, ...items) => place.write(scope, await as(who), parseWrite({ items }, scope));
    const refused = async (who, ...items) => await codeOf(() => write(who, ...items)) === 'FORBIDDEN';
    const [one, two] = [await as('one'), await as('two')];
    const person = viewer => ({ uid: viewer.uid, addedBy: null, addedAt: T0 });
    const revs = {};
    /** 書いて、番号を覚える */
    const put = async (who, ...items) => {
      const result = await write(who, ...items);
      items.forEach((item, n) => { revs[`${item.kind}/${item.id}`] = result.revs[n]; });
    };
    const now = (kind, id, over) => change(kind, id, revs[`${kind}/${id}`] ?? 0, over);
    await put('admin', change('bot', 'b1', 0), change('bot', 'b2', 0), change('channel', 'both', 0, { people: [person(one), person(two)] }), change('channel', 'theirs', 0, { people: [person(two)] }),
      change('heading', '見出し', 0), change('memory', 'plain', 0));
    const stamped = ({ hostId }, name) => [change('bot_host', botHostId('b1', hostId), 0, { hostId }), change('memory', name, 0, { h: hostId }), change('memory_log', name, 0, { id: name, h: hostId }),
      change('memory_use', name, 0, { h: hostId }), change('todo', name, 0, { h: hostId }), change('routine', name, 0, { hostId, channelId: 'both' })];
    const [mine, theirs] = [stamped(one, 'm1'), stamped(two, 'm2')];
    await put('one', ...mine);
    await put('two', ...theirs);
    const [first, second] = ['one', 'two'].map(who => follower({ place, scope, as: () => as(who) }));
    const both = async () => { const got = [await first.sync(), await second.sync()]; await ctx.settled?.(); return got; };
    const ofBots = seen => seen.keys().filter(key => childOfBot(key.split('/')[0]));
    const bots = items => keys(items.filter(({ kind }) => childOfBot(kind)));
    await both();
    t.ok('普通のメンバーのホストは、自分の印の物を書いて読め、ほかのホストの物と印の無い物は読めない', same(ofBots(first), bots(mine)) && same(ofBots(second), bots(theirs)));
    await put('one', now('todo', 'm1', { h: one.hostId, status: 'done' }));
    await first.sync();
    t.ok('自分の印の物を直せる', first.data('todo', 'm1').status === 'done');
    t.ok('ほかのホストの印を付けて足せない。印の無い物も足せない', await refused('one', change('memory', 'x', 0, { h: two.hostId })) && await refused('one', change('memory', 'x', 0))
      && await refused('one', change('routine', 'x', 0, { hostId: two.hostId, channelId: 'both' })) && await refused('one', change('bot_host', botHostId('b2', two.hostId), 0, { botId: 'b2', hostId: two.hostId })));
    t.ok('印は付け替えられず、ほかのホストの物は直せも消せもしない', await refused('one', now('memory', 'm1', { h: two.hostId })) && await refused('one', now('memory', 'm1')) && await refused('one', now('memory', 'plain', { h: one.hostId }))
      && await refused('one', now('memory', 'm2', { h: one.hostId })) && await refused('one', now('routine', 'm2', { hostId: one.hostId, channelId: 'both' })) && await refused('one', now('routine', 'm2', null)));
    t.ok('ルーティンの投稿先は、持ち主が読めるチャンネルだけ', await refused('one', change('routine', 'x', 0, { hostId: one.hostId, channelId: 'theirs' })) && await refused('one', now('routine', 'm1', { hostId: one.hostId, channelId: 'theirs' })));
    t.ok('履歴は足すだけで、自分の印の記憶の分だけ', await refused('one', now('memory_log', 'm1', { id: 'm1', h: one.hostId, op: 'edit' })) && await refused('one', now('memory_log', 'm1', null))
      && await refused('one', change('memory_log', 'x', 0, { id: 'm2', h: one.hostId })) && await refused('one', change('memory_log', 'x', 0, { id: 'plain', h: one.hostId })));
    await put('one', now('heading', '見出し', { icon: '★' }));
    await second.sync();
    t.ok('見出しは、どの共有ホストからも直せる', second.data('heading', '見出し').icon === '★');

    await both();
    let toFirst = 0, toSecond = 0;
    const stops = [await place.watch(scope, await as('one'), () => { toFirst++; }), await place.watch(scope, await as('two'), () => { toSecond++; })];
    await put('one', now('memory', 'm1', null), now('memory_use', 'm1', null), change('memory_log', 'gone', 0, { op: 'forget', id: 'm1', h: one.hostId }));
    const [gone, unseen] = await both();
    t.ok('消えた物は、その印のホストにだけ届き、ほかのホストには、消えたことも合図も届かない', same(gone.sort(), ['memory/m1', 'memory_log/gone', 'memory_use/m1']) && !unseen.length && toFirst > 0 && toSecond === 0);
    for (const stop of stops) await stop();
    t.ok('消した物の印も残る。ほかのホストは、同じ id で作れず、番号も分からない', await refused('two', change('memory', 'm1', 0, { h: two.hostId })) && await refused('two', now('memory', 'm1', { h: two.hostId })));
    await put('one', now('memory', 'm1', { h: one.hostId }), change('memory_log', 'back', 0, { op: 'unforget', id: 'm1', h: one.hostId }));
    await both();
    t.ok('自分の印の、消した物は戻せる', Boolean(first.data('memory', 'm1')) && !second.data('memory', 'm1'));

    await put('one', change('memory', 'b2-memory', 0, { botId: 'b2', h: one.hostId }));
    await both();
    await put('admin', now('bot', 'b2', null));
    const [lost, only] = await both();
    t.ok('bot と一緒に消えた物も、その印のホストにだけ届く', same(lost.sort(), ['bot/b2', 'memory/b2-memory']) && same(only, ['bot/b2']));

    const marked = { undefined: one.hostId, h: one.hostId, hostId: one.hostId };
    await put('admin', change('channel', 'marked', 0, { ...marked, people: [person(one), person(two)] }));
    await put('admin', now('channel', 'marked', { ...marked, people: [person(two)] }));
    await both();
    t.ok('チャンネルにホストの id を書いておいても、外された後は読めない', !first.data('channel', 'marked') && Boolean(second.data('channel', 'marked')));

    await put('admin', ...['left', 'dead'].map(id => change('channel', id, 0, { people: [person(one)] })));
    await put('one', ...['left', 'dead'].map(id => change('routine', id, 0, { hostId: one.hostId, channelId: id })));
    await put('admin', now('channel', 'left', { people: [person(two)] }), now('channel', 'dead', null), change('routine', 'others', 0, { hostId: two.hostId, channelId: 'left' }));
    const deadFor = async who => (await place.read(scope, await as(who), parseRead({ kinds: ['channel'] }))).removed.some(({ id }) => id === 'dead');
    t.ok('消えたチャンネルは、最後の並びに居た人にだけ届く', await deadFor('one') && !await deadFor('two'));
    const kept = [];
    for (const id of ['left', 'dead']) {
      const over = { hostId: one.hostId, channelId: id };
      kept.push(await refused('one', now('routine', id, { ...over, name: '新' })), await refused('one', now('routine', id, { ...over, paused: true })), await refused('one', now('routine', id, { ...over, channelId: 'both' })));
    }
    t.ok('投稿先を読めなくなったルーティンは、直せず、止められず、投稿先も替えられない', kept.every(Boolean));
    t.ok('ほかのホストの印のルーティンは、消せもしない', await refused('one', now('routine', 'others', null)));
    await put('one', ...['left', 'dead'].map(id => now('routine', id, null)));
    await both();
    t.ok('自分の印のルーティンは、投稿先を読めなくなっても消せる。消した後は戻せない', !first.data('routine', 'left') && !first.data('routine', 'dead')
      && await refused('one', now('routine', 'left', { hostId: one.hostId, channelId: 'left' })));

    await put('admin', now('memory', 'm1', { h: two.hostId }));
    const [left, came] = await both();
    t.ok('管理者が印を替えると、前のホストからは消え、新しいホストに現れる', same(left, ['memory/m1']) && !first.data('memory', 'm1') && same(came, ['memory/m1']) && Boolean(second.data('memory', 'm1')));

    await alter('one', { shared: false });
    const [closed] = await both();
    t.ok('共有を外すと、印が自分でも読めず、書けない', closed.includes('reset') && !ofBots(first).length && await refused('one', now('todo', 'm1', { h: one.hostId, title: '外した後' })) && await refused('one', now('heading', '見出し', { icon: '外' })));
    await alter('one', { shared: true });
    await both();
    t.ok('共有し直すと、また読み書きできる', first.data('todo', 'm1')?.status === 'done' && Boolean((await write('one', change('todo', 'again', 0, { h: one.hostId }))).revs));
    await alter('one', { role: 'admin' });
    await both();
    t.ok('持ち主が管理者になると、全部を読める', Boolean(first.data('memory', 'plain') && first.data('todo', 'm2') && first.data('channel', 'theirs')));
    await alter('one', { role: 'member' });
    await both();
    t.ok('普通のメンバーに戻ると、次の読み込みから自分の印の物だけになる', ofBots(first).every(key => hostMarkOf({ kind: key.split('/')[0], data: first.data(...key.split('/')) }) === one.hostId)
      && Boolean(first.data('todo', 'm1')) && !first.data('channel', 'theirs') && await refused('one', now('todo', 'm2', { h: two.hostId, title: '戻った後' })));
  } finally { await ctx.close(); }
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
  const withOwner = owner => [change('bot', 'x', 0, { run: { ...RUN, accounts: { 'acct-1': owner } } }), change('bot_host', idOf('bot_host'), 0, { run: { ...RUN, accounts: { 'acct-1': owner } } })];
  t.ok('アカウントの持ち主は、要約値の目印でだけ書ける。メールと組織の名前は断る', withOwner('0a'.repeat(32)).every(item => !refused(item))
    && ['user@example.com', 'Example Inc.', '', null].every(owner => withOwner(owner).every(item => refused(item))));
  t.ok('壊れた文字の id は断り、絵文字の id は通す', refused(change('heading', '\ud800', 0)) && refused(change('heading', 'a\udc00b', 0)) && !refused(change('heading', '🎉', 0)));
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
  const [a, admin, host] = [{ uid: 'a', role: 'member' }, { uid: 'z', role: 'admin' }, { uid: 'z', role: 'admin', host: true }];
  t.ok('チームのチャンネルと、人どうしの DM は、並びに居る人だけが読める', Object.values(channels).every(c => sees(a, 'channel', c) && !sees(admin, 'channel', c) && sees(host, 'channel', c)));
  t.ok('ルーティンは、投稿先のチャンネルを読める人だけが読める', ['open', 'dm'].every(channelId => sees(a, 'routine', { channelId }) && !sees(admin, 'routine', { channelId })) && !sees(a, 'routine', { channelId: '無い' }));
  t.ok('bot は全員、その記憶とホストごとの設定は管理する人だけが読める', sees(a, 'bot', SAMPLES.bot) && ['memory', 'memory_log', 'bot_host', 'todo'].every(kind => !sees(a, kind, SAMPLES[kind]) && sees(admin, kind, SAMPLES[kind])));
  const hostOf = (role, shared = true) => isTeamHost({ shared, role });
  t.ok('全部を読み書きするのは、持ち主が owner・admin の共有ホストだけ', hostOf('owner') && hostOf('admin')
    && ['member', 'guest', null, undefined].every(role => !hostOf(role)) && !hostOf('owner', false));
  const memberHost = { uid: 'c', role: 'member', host: hostOf('member') };
  t.ok('普通のメンバーが共有した PC・クラウドは、持ち主の入っていないチャンネル・ほかの人どうしの DM・bot の記憶を読めない',
    Object.values(channels).every(c => !sees(memberHost, 'channel', c)) && !sees(memberHost, 'routine', { channelId: 'open' })
    && ['memory', 'memory_log', 'bot_host', 'todo'].every(kind => !sees(memberHost, kind, SAMPLES[kind])));
  const host1 = viewerOf({ uid: 'c', role: 'member', hostId: 'h1', shared: true });
  t.ok('ホストの id は、共有していて、持ち主が組織で働いている時だけ付く', host1.hostId === 'h1' && !host1.host && viewerOf({ uid: 'z', role: 'admin', hostId: 'h1', shared: true }).host
    && [{ shared: false }, { role: 'guest' }, { role: null }, { hostId: undefined }].every(over => !('hostId' in viewerOf({ uid: 'c', role: 'member', hostId: 'h1', shared: true, ...over }))));
  t.ok('印を持たない種類と、知らない種類からは、印を読まない', ['channel', 'bot', 'heading', CLOSED, 'constructor', 'toString', '__proto__', undefined].every((kind) => {
    const data = { ...channels.open, h: 'h1', hostId: 'h1', undefined: 'h1', [String({}[kind])]: 'h1' };
    return hostMarkOf({ kind, data }) === undefined && (kind !== 'channel' || !sees(host1, kind, data));
  }));
  t.ok('消えたチャンネルは、最後の人の並びで決まる', Object.values(channels).every(({ people }) => sees(a, 'channel', { people }) && !sees(host1, 'channel', { people }) && sees(host, 'channel', { people })));
  t.ok('印が自分のホストの物は、どの種類も読める。消えた物は、残した印で決まる', ['memory', 'memory_log', 'memory_use', 'todo', 'bot_host', 'routine'].every((kind) => {
    const data = { ...SAMPLES[kind], [kind === 'bot_host' || kind === 'routine' ? 'hostId' : 'h']: 'h1' }, dead = kind === 'routine' ? { channelId: 'dm' } : null;
    return hostMarkOf({ kind, data }) === 'h1' && sees(host1, kind, data) && !sees({ ...host1, hostId: 'h2' }, kind, data) && !sees(memberHost, kind, data)
      && canReadItem(host1, { kind, data: dead, hostId: 'h1' }, id => channels[id]) && !canReadItem(host1, { kind, data: dead, hostId: 'h2' }, id => channels[id]);
  }));
  t.ok('普通のメンバーが共有した PC・クラウドは、持ち主本人として、入っているチャンネルを読み書きする', Object.values(channels).every(c => sees({ ...memberHost, uid: 'a' }, 'channel', c))
    && [['a', true], ['c', false]].every(([uid, ok]) => canWriteItems({ ...memberHost, uid }, [{ kind: 'channel', id: 'open', base: 1, data: { ...channels.open, name: '新' } }], (_kind, id) => channels[id], () => true) === ok)
    && !canWriteItems({ ...memberHost, uid: 'a' }, [change('heading', '新', 0)], () => undefined, () => true));
  checkTeamWrites(t);
}

/** チームで書ける範囲。a と b は普通のメンバー、z は管理者、gone は組織に居ない人 */
function checkTeamWrites(t) {
  const by = (uid, addedBy, over) => ({ uid, addedBy, addedAt: T0, ...over });
  const [a, b, c, z] = [{ uid: 'a', role: 'member' }, { uid: 'b', role: 'member' }, { uid: 'c', role: 'member' }, { uid: 'z', role: 'admin' }];
  const host = { ...z, host: true };
  const people = [by('a', 'a'), by('b', 'a', { notify: 'off' })];
  const shared = { ...SAMPLES.channel, createdBy: 'a', people };
  const held = {
    channel: {
      room: shared, managed: { ...shared, people: [...people, by('z', 'a')] }, archived: { ...shared, archivedAt: T0 },
      pair: { ...SAMPLES.channel, kind: 'direct', people }, dm: { ...shared, kind: 'dm', botId: 'b1', people: [by('a', 'a')] },
    },
    ...Object.fromEntries(['bot', 'bot_host', 'memory', 'memory_log', 'memory_use', 'todo'].map(kind => [kind, { [kind === 'bot' ? 'b1' : idOf(kind, 'x')]: SAMPLES[kind] }])),
  };
  const writes = (viewer, ...items) => canWriteItems(viewer, items, (kind, id) => held[kind]?.[id], uid => ['a', 'b', 'c', 'z'].includes(uid));
  /** 今ある物の一部を変える。over が null なら消す */
  const edit = (viewer, kind, id, over) => writes(viewer, { kind, id, base: 1, data: over && { ...held[kind][id], ...over } });
  const make = (viewer, over, ...more) => writes(viewer, change('channel', 'new', 0, { createdBy: viewer.uid, people: [by(viewer.uid, viewer.uid)], ...over }), ...more);
  const room = (viewer, over) => edit(viewer, 'channel', 'room', over);

  t.ok('チームのチャンネルは、並びに居る人なら直せ、居ない人は管理者でも直せない', [{ name: '新' }, { memo: '新' }, { members: ['b1'] }, { statuses: [] }, { archivedAt: T0 }]
    .every(over => room(a, over) && room(b, over) && !room(z, over) && !room(c, over)));
  t.ok('並びに自分を足して、チャンネルや DM に入ることはできない', ['room', 'pair', 'dm'].every(id => [z, c].every(viewer => [[...held.channel[id].people, by(viewer.uid, viewer.uid)], [people[0], by(viewer.uid, viewer.uid)], [by(viewer.uid, 'a')]]
    .every(next => !edit(viewer, 'channel', id, { people: next })))));
  t.ok('並びに居る人は、組織に居る人を、自分の名前で足せる', room(b, { people: [...people, by('c', 'b')] }) && !room(b, { people: [...people, by('gone', 'b')] })
    && !room(b, { people: [...people, by('c', 'a')] }) && !room(b, { people: [...people, by('c', 'b', { notify: 'off' })] }));
  t.ok('人を外せるのは作った人と管理者だけ。自分が抜けるのは誰でもできる', room(a, { people: [people[0]] }) && room(b, { people: [people[0]] }) && !room(b, { people: [people[1]] })
    && edit(z, 'channel', 'managed', { people: [by('z', 'a')] }));
  t.ok('いま居る人の欄と、作った人・種類・作った時刻は書き換えられない', !room(a, { people: [people[0], by('b', 'a')] }) && !room(b, { people: [by('a', 'b'), people[1]] })
    && !room(b, { createdBy: 'b' }) && !room(b, { createdBy: 'b', people: [people[1]] }) && !room(a, { createdAt: T0 + 1 }) && !room(a, { kind: 'direct' }) && !room(a, { kind: 'dm', botId: 'b1' }));
  t.ok('欄の並び順が違うだけなら、同じ人とみなす', room(b, { name: '新', people: people.map(p => Object.fromEntries(Object.entries(p).reverse())) }));
  t.ok('チャンネルを消せるのは、アーカイブした後の、作った人と管理者だけ', edit(a, 'channel', 'archived', null) && !edit(b, 'channel', 'archived', null) && !edit(z, 'channel', 'archived', null)
    && edit({ ...b, role: 'owner' }, 'channel', 'archived', null) && !room(a, null));
  t.ok('人どうしの DM は、当事者でも、作った後は変えられない', [a, b, z].every(viewer => [{ name: '新' }, { archivedAt: T0 }, { people: [people[0], by('c', 'a')] }, null].every(over => !edit(viewer, 'channel', 'pair', over))));
  t.ok('bot の DM は、本人がアーカイブできるが、人は足せない', edit(a, 'channel', 'dm', { archivedAt: T0 }) && !edit(a, 'channel', 'dm', { people: [by('a', 'a'), by('b', 'a')] }) && !edit(z, 'channel', 'dm', { archivedAt: T0 }));

  t.ok('チャンネルは、メンバーなら自分の名前で作れる', make(a) && make(a, { people }) === false && make(a, { people: [by('a', 'a'), by('b', 'a')] }) && !make(a, { createdBy: 'b' }) && !make(a, { createdBy: undefined })
    && !make(a, { people: [by('b', 'a')] }) && !make(a, { people: [by('a', 'a'), by('gone', 'a')] }));
  const direct = { kind: 'direct', createdBy: undefined };
  t.ok('人どうしの DM は、当事者だけが開ける', make(a, { ...direct, people: [by('a', 'a'), by('b', 'a')] }) && !make(a, { ...direct, people: [by('b', 'a'), by('c', 'a')] })
    && !make(a, { ...direct, people: [by('a', 'a'), by('gone', 'a')] }) && !make(a, { ...direct, people: [by('a', 'b'), by('b', 'b')] }));
  const dm = { kind: 'dm', botId: 'b2' }, bot = change('bot', 'b2', 0);
  t.ok('bot の DM は、bot と一緒に、自分だけのものとして作る', make(a, dm, bot) && !make(a, dm) && !make(a, { ...dm, botId: 'b1' }) && !make(a, { ...dm, people: [by('a', 'a'), by('b', 'a')] }, bot));
  t.ok('消した物を同じ id で戻すのは、作るのとは違う', [a, z].every(viewer => !writes(viewer, change('channel', 'gone', 5, { createdBy: viewer.uid, people: [by(viewer.uid, viewer.uid)] })) && !writes(viewer, change('bot', 'gone', 5))));

  t.ok('bot は、メンバーなら作れ、直す・消すのは管理する人だけ', writes(a, bot) && !writes(a, change('bot', 'b2', 0, { run: { ...RUN, routing: {} } })) && !writes(a, change('bot', 'b2', 0, { pulse: { channelId: 'pair' } }))
    && !edit(a, 'bot', 'b1', { persona: '新' }) && !edit(a, 'bot', 'b1', null) && edit(z, 'bot', 'b1', { persona: '新' }) && edit(z, 'bot', 'b1', null));
  t.ok('記憶・ToDo・ホストごとの設定は、読める人だけが書ける。履歴は足すだけ', ['bot_host', 'memory', 'memory_log', 'memory_use', 'todo'].every((kind) => {
    const id = idOf(kind, 'x');
    return !writes(a, change(kind, 'new', 0)) && !writes(a, bot, change(kind, 'new', 0, { botId: 'b2' })) && writes(z, change(kind, 'new', 0))
      && !edit(a, kind, id, { later: 1 }) && edit(z, kind, id, { later: 1 }) === (kind !== 'memory_log');
  }));
  t.ok('見出し・ルーティン・移行の印は、人としては書けない', ['heading', 'routine', CLOSED].every((kind) => {
    const item = change(kind, idOf(kind, 'new'), 0);
    return !writes(a, item) && !writes({ ...z, role: 'owner' }, item) && writes(host, item);
  }));
  t.ok('書く中身に役割を書いても、組織での役割は変わらない', !edit(a, 'bot', 'b1', { role: 'owner' }) && !edit(b, 'channel', 'room', { people: [{ ...people[1], role: 'owner' }] }));
  t.ok('組織での役割が無い人は、何も書けない', [undefined, null, 'later'].every(role => !edit({ uid: 'a', role }, 'channel', 'room', { name: '新' }) && !make({ uid: 'a', role }) && !writes({ uid: 'a', role }, bot)));
  t.ok('1 件でも書けなければ、その回の全部が書けない', !writes(a, bot, change('heading', '新', 0)));
}
