// チームの物を、この PC の中から Plus の組織へ移す（core/place/team.mjs）。
// 組織の置き場は、SQLite の実装の手前で、人と役割ごとに読める物・書ける物を絞る（Plus と同じ決まり）。つながらない・返事だけを失う・途中で落ちるのは、その手前で起こす。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createChannelService } from '../../core/channels/service.mjs';
import { createRoutineService } from '../../core/routines/service.mjs';
import { createMemoryStore } from '../../core/memory/store.mjs';
import { registry } from '../../core/ops/index.mjs';
import { createBelongingsScope } from '../../core/ops/workspace-scope.mjs';
import { SAMPLES } from '../../relay/items/conformance.mjs';
import { botHostId, canReadItem, canWriteItems, CLOSED, hostMarkOf, ItemError, viewerOf } from '../../relay/items/contract.mjs';
import { openItemStore } from '../../relay/items/sqlite.mjs';
import { hashOf, readAll } from '../../core/place/copy.mjs';
import { NONE, openPlaces, PC, scopeOf, viewer } from '../../core/place/index.mjs';
import { createLedger } from '../../core/place/ledger.mjs';
import { openThisHost } from '../../core/place/this-host.mjs';
import { createDataPlace } from '../../core/place/move.mjs';

export const name = 'place-teams';
export const title = 'チームの物を Plus の組織へ移す: どこで落ちても失わず、2 台で二重にならず、入っていない組織・別の人の物を開かない';

const T0 = 1_800_000_000_000, W = 'w';
const item = (kind, id, over = {}) => ({ kind, id, base: 0, data: JSON.parse(JSON.stringify({ ...SAMPLES[kind], ...over })) });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const people = (...uids) => uids.map(uid => ({ uid, addedBy: null, addedAt: T0 }));

/** 1 台分のチームの物。mark は id に付ける */
const dataset = (mark, { owner = 'a', bot = `${mark}助手` } = {}) => [
  item('channel', `${mark}-room`, { name: `${mark}の部屋`, members: [`${mark}-bot`], people: people(owner), createdBy: owner }),
  // 持ち主が入っていないチャンネルと、そのルーティン
  item('channel', `${mark}-other`, { name: `${mark}の別室`, people: people('z'), createdBy: 'z' }), item('routine', `${mark}-r2`, { hostId: mark, botId: `${mark}-bot`, channelId: `${mark}-other` }),
  item('channel', `${mark}-dm`, { kind: 'dm', name: bot, botId: `${mark}-bot`, members: [`${mark}-bot`], people: people(owner), createdBy: owner }),
  item('heading', '進行中', { order: 1 }),
  item('bot', `${mark}-bot`, { name: bot }), item('bot_host', botHostId(`${mark}-bot`, mark), { botId: `${mark}-bot`, hostId: mark }),
  item('memory', `${mark}-m`, { botId: `${mark}-bot` }), item('memory_log', `${mark}-l`, { botId: `${mark}-bot`, id: `${mark}-m` }), item('memory_use', `${mark}-m`, { botId: `${mark}-bot` }),
  item('todo', `${mark}-t`, { botId: `${mark}-bot` }), item('routine', `${mark}-r`, { hostId: mark, botId: `${mark}-bot`, channelId: `${mark}-room` }),
];
const hashes = items => Object.fromEntries(items.filter(({ kind }) => kind !== CLOSED).map(({ kind, id, data }) => [`${kind}/${id}`, hashOf(data)]).sort());
/** 移した後の形。持ち主の行は、持ち主が自分で足した物になる */
const moved = (items, owner = 'a') => items.map(one => (['memory', 'memory_log', 'memory_use', 'todo'].includes(one.kind)
  ? { ...one, data: { ...one.data, h: one.data.h ?? 'x' } } : one.data.people ? { ...one, data: { ...one.data, people: one.data.people.map(p => (p.uid === owner ? { ...p, addedBy: owner } : p)) } } : one));

const itemsIn = async (place, workspaceId = W) => [...(await readAll({ place, scope: scopeOf(workspaceId), viewer })).items.values()];
const held = async (place, workspaceId) => hashes(await itemsIn(place, workspaceId));
const closedIn = async place => (await itemsIn(place)).find(({ kind }) => kind === CLOSED)?.data ?? null;
async function put(place, items) {
  const { revs } = await place.write(scopeOf(W), viewer, items);
  if (!revs) throw new Error('見本を書けない');
}

/** Plus の組織。roles は、人 → 役割 */
function organization(file, roles) {
  const store = openItemStore({ file });
  /** shared: そのホストを、組織に共有しているか */
  const as = (uid, shared, hostId) => {
    const who = () => { const role = roles[uid]; if (!role) throw new ItemError('FORBIDDEN'); return viewerOf({ uid, role, shared: shared(), hostId }); };
    const all = async scope => new Map((await itemsIn(store, scope.workspaceId)).map(one => [`${one.kind}/${one.id}`, one.data]));
    return {
      async read(scope, _viewer, query) {
        if (scope.workspaceId === null) return store.read(scope, viewer, query);
        const person = who(), now = await all(scope), page = await store.read(scope, viewer, { ...query, epoch: null });
        const visible = one => canReadItem(person, one, id => now.get(`channel/${id}`));
        const channels = [...now].filter(([key, data]) => key.startsWith('channel/') && visible({ kind: 'channel', data })).map(([key]) => key);
        const epoch = JSON.stringify([page.epoch, person, channels.sort()]);
        if (query.epoch !== null && query.epoch !== epoch) return { reset: true };
        return { ...page, epoch, items: page.items.filter(visible) };
      },
      async write(scope, _viewer, items) {
        if (scope.workspaceId === null) return store.write(scope, viewer, items);
        const person = who(), now = await all(scope), dataOf = (kind, id) => now.get(`${kind}/${id}`);
        const hidden = items.some(({ kind, id }) => dataOf(kind, id) && !canReadItem(person, { kind, id, data: dataOf(kind, id) }, channel => dataOf('channel', channel)));
        const markOf = (kind, id) => hostMarkOf({ kind, data: dataOf(kind, id) });
        if (hidden || !canWriteItems(person, items, dataOf, uid => uid === 'z' || uid in roles, markOf)) throw new ItemError('FORBIDDEN');
        return store.write(scope, viewer, items);
      },
      watch: async () => () => {},
    };
  };
  return { store, roles, as, close: () => store.close() };
}

/** fault は、移行が置き場を呼ぶたびに聞かれ、'before'・'after'（済んだが返事を失う）で落とす */
async function openHost({ dir, id = 'h', org, uid = 'a', shared = true, noticed = true, first = {} }) {
  fs.mkdirSync(dir, { recursive: true });
  createLedger(dir, first);
  const state = { uid, shared, noticed, id, down: false, known: true, calls: 0, writes: 0, fault: null, beforeWrite: null, moved: [], errors: [] };
  const step = async (what, fn) => {
    state.calls++;
    const where = state.fault?.(state.calls, what);
    if (where === 'before') throw new TypeError('fetch failed');
    const result = await fn();
    if (where === 'after') throw new TypeError('fetch failed');
    return result;
  };
  const places = await openPlaces({ dataDir: dir, onError() {} }), main = places.placeOf(PC);
  const guard = (hold, place) => place && {
    read: (...args) => step(`${hold} read`, () => place.read(...args)),
    write: async (...args) => { if (hold !== PC) state.writes++; await state.beforeWrite?.(hold, args[2]); return step(`${hold} write`, () => place.write(...args)); },
  };
  const link = () => {
    if (!state.uid) return;
    const place = org.as(state.uid, () => state.shared, id), online = fn => async (...args) => { if (state.down) throw new TypeError('fetch failed'); return fn(...args); };
    places.provide(`plus:${state.uid}`, { read: online(place.read), write: online(place.write), watch: place.watch });
  };
  link();
  const pages = { count: async () => 0 };
  const data = createDataPlace({
    dataDir: dir, hostId: () => state.id, openStore: file => openItemStore({ file }), now: () => T0,
    places: { ...places, placeOf: hold => guard(hold, hold === PC ? main : places.placeOf(hold)), switchTo: (...args) => step('switch', () => places.switchTo(...args)) },
    pagesOf: () => pages, countRows: async () => ({ sessions: 0, cloud: 0, otherHosts: 0 }), dropPages: async () => {},
    plus: () => state.uid && { uid: state.uid, plan: 'none' }, server: () => null, hostName: host => host,
    teams: () => (state.known ? (org.roles[state.uid] ? [{ workspaceId: W, shared: state.shared, role: org.roles[state.uid] }] : []) : null),
    noticed: () => state.noticed,
    onMoved: async (ids) => { await step('onMoved', async () => {}); state.moved.push(ids.channels); }, onChange() {}, onError: error => state.errors.push(error),
  });
  return {
    dir, org, state, places, main, data, link,
    get target() { return places.targetOf(W); },
    seen: kind => places.of(W).list(kind).map(one => one.id).sort(),
    async team() { return (await data.status()).teams[0]; },
    async login(next) { state.uid = next; link(); await data.refresh(); },
    async close() { await data.close(); places.close(); },
  };
}

export default async function run(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-place-teams-'));
  let n = 0;
  const opened = [], keep = (one) => { opened.push(one); return one; };
  const space = () => { const dir = path.join(root, String(++n)); fs.mkdirSync(dir); return dir; };
  const org = (roles = { a: 'owner', b: 'admin' }) => keep(organization(path.join(space(), 'org.db'), roles));
  const hostIn = async options => keep(await openHost({ dir: space(), ...options }));
  /** PC の中にチームの物がある、a の 1 台 */
  const filled = async ({ mark = 'x', items = dataset(mark), ...options } = {}) => {
    const host = await hostIn({ org: options.org ?? org(), id: mark, first: { user: 'a', teams: [W] }, ...options });
    await put(host.main, items);
    return host;
  };
  try {
    await checkThread(t, { filled, org });
    await checkWhole(t, { filled });
    await checkCrashes(t, { filled, hostIn });
    await checkTwoHosts(t, { filled, org });
    await checkMember(t, { filled, org });
    await checkLeft(t, { filled, hostIn, org });
    await checkRemove(t, { filled, hostIn, org });
    await checkLeftHost(t, { filled, hostIn, org });
    await checkPeople(t, { filled, hostIn, org });
    await checkUnknownOwner(t, { filled });
  } finally {
    for (const one of opened.reverse()) await Promise.resolve(one.close()).catch(() => {});
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

const why = host => host.state.errors.map(error => error.code ?? 'Error').join(' / ');

async function checkThread(t, { filled, org }) {
  const channelId = 'c_00000000room0', author = { kind: 'human', uid: 'z' };
  const host = await filled({ org: org({ a: 'member' }), noticed: false, items: [item('channel', channelId, { people: people('z'), createdBy: 'z' })] });
  await host.data.catchUp();
  await host.places.of(W).connect(host.main);
  const service = createChannelService({ dir: path.join(host.dir, 'channels'), places: host.places, listBots: async () => [] });
  try {
    await service.start();
    const root = await service.post({ channelId, text: '1' }, author);
    await service.post({ channelId, threadId: root.id, text: '2' }, author);
    const opens = async memberUid => {
      const scope = createBelongingsScope({ workspaceId: W, memberUid, enforce: true, belongings: {} });
      const room = (await service.list()).find(c => c.id === channelId);
      return scope.channelVisible(room) && (await service.read({ channelId, threadId: root.id })).posts.length === 2;
    };
    t.ok('移行前は参加者が既存のスレッドを開ける', await opens('z'));
    host.state.noticed = true;
    await host.data.refresh();
    t.ok('Plus へ切り替えても残ったチャンネルの既存スレッドを参加者だけが開ける', host.target === 'plus:a' && await opens('z') && !await opens('b'));
  } finally { await service.close(); }
}

async function checkWhole(t, { filled }) {
  const host = await filled({ noticed: false }), { org } = host, items = dataset('x');
  await host.data.catchUp();
  t.ok('お知らせを見せる前は送らず、PC の中の物を使い続ける', !Object.keys(await held(org.store)).length && host.target === PC && await closedIn(host.main) === null && same(await host.team(), { workspaceId: W, moved: false, left: {} }), why(host));
  await put(host.main, [item('heading', '見せる前に足した')]);
  host.state.noticed = true;
  await host.data.refresh();
  const all = hashes(moved([...items, item('heading', '見せる前に足した')]));
  t.ok('お知らせの後、聞かずに全部の件数と中身が Plus の組織に入る', same(await held(org.store), all), why(host));
  t.ok('つなぎ先が Plus に替わり、元はもう書けない', host.target === 'plus:a' && host.seen('bot').length === 1 && (await closedIn(host.main)).to === 'plus:a' && Boolean((await host.main.write(scopeOf(W), viewer, [item('heading', '新')])).conflicts));
  const { teams, current, move } = await host.data.status();
  t.ok('状態に、その組織が Plus にあることが出る。個人の保存先と移行の表示は変わらない', same(teams, [{ workspaceId: W, moved: true, left: {} }]) && current.kind === 'this-pc' && move === null);
  const { writes } = host.state;
  await host.data.catchUp();
  await host.data.refresh();
  t.ok('2 回目からは何も送らない', host.state.writes === writes && same(await held(org.store), all));
  t.ok('個人の区切りには何も入らない', !Object.keys(await held(org.store, null)).length);
}

async function checkCrashes(t, { filled, hostIn }) {
  // 何回呼ぶかを数えてから、1 つずつ落とす
  const smooth = await filled();
  await smooth.data.catchUp();
  const steps = smooth.state.calls, lost = [], blips = [];
  for (let at = 1; at <= steps; at++) for (const where of ['before', 'after']) {
    // プロセスごと落ち、次の起動までに中身が変わる
    const one = await filled(), { org } = one;
    let what = '';
    one.state.fault = (call, name) => { if (call === at) { what = name; return where; } return call > at ? 'before' : null; };
    await one.data.catchUp();
    await one.close();
    const two = await hostIn({ org, dir: one.dir, id: 'x' }), items = dataset('x');
    if (!(await closedIn(two.main))) {
      const renamed = item('channel', 'x-room', { ...items[0].data, name: '名前を替えた' }), rev = (await itemsIn(two.main)).find(({ id }) => id === 'x-room').rev;
      await put(two.main, [{ ...renamed, base: rev }]);
      items[0] = renamed;
    }
    await two.data.catchUp();
    if (two.target !== 'plus:a' || !same(await held(org.store), hashes(moved(items))) || (await closedIn(two.main))?.to !== 'plus:a') lost.push(`${at} ${where} ${what} ${why(two)}`);

    // 1 回だけ失敗する。失敗の後も、開いている物に書ける
    const blip = await filled();
    blip.state.fault = call => (call === at ? where : null);
    await blip.data.catchUp();
    blip.state.fault = null;
    // 決まった後なら、つなぎ先が替わるまで待つ
    const more = blip.target === PC && !(await closedIn(blip.main)) ? item('heading', '失敗の後') : null;
    if (more && !(await blip.places.of(W).write(() => [{ kind: more.kind, id: more.id, base: 0, data: more.data }]).then(() => true, () => false))) blips.push(`${at} ${where} 書けない`);
    await blip.data.catchUp();
    if (blip.target !== 'plus:a' || !same(await held(blip.org.store), hashes(moved([...dataset('x'), ...(more ? [more] : [])])))) blips.push(`${at} ${where} ${why(blip)}`);
  }
  t.ok('どこで落ちても、次の起動で、その時の中身が全部 Plus にある', steps > 8 && !lost.length, `${steps} か所 ${lost.slice(0, 3).join(' | ')}`);
  t.ok('どこで 1 回失敗しても、PC の中の物に書けて、次につながった時に全部移る', !blips.length, blips.slice(0, 3).join(' | '));

  const away = await filled();
  away.state.down = true;
  await away.data.catchUp();
  t.ok('つながらない間は、元に印を付けず、使い続ける', away.target === PC && await closedIn(away.main) === null);
  const short = await filled();
  const { store } = short.org, { read } = store;
  store.read = async (...args) => { const page = await read(...args); return { ...page, items: page.items.filter(({ id }) => id !== 'x-m') }; };
  await short.data.catchUp();
  t.ok('読み戻して 1 件でも足りなければ、つなぎ先を替えない', short.target === PC && await closedIn(short.main) === null && short.state.errors.some(({ code }) => code === 'MISMATCH'), why(short));
  store.read = read;
  await short.data.catchUp();
  t.ok('後で合えば替わる', short.target === 'plus:a' && same(await held(store), hashes(moved(dataset('x')))), why(short));
}

async function checkTwoHosts(t, { filled, org }) {
  const together = async (...hosts) => {
    const { promise, resolve } = Promise.withResolvers();
    let waiting = 0;
    for (const host of hosts) host.state.beforeWrite = async (hold) => {
      if (hold === PC) return;
      host.state.beforeWrite = null;
      if (++waiting === hosts.length) resolve();
      await promise;
    };
    await Promise.all(hosts.map(host => host.data.catchUp()));
  };
  {
    const both = org(), shared = item('bot', 'both-bot', { name: '共通' });
    const one = await filled({ org: both, mark: 'x', items: [...dataset('x', { bot: '助手' }), shared] }), two = await filled({ org: both, mark: 'y', items: [...dataset('y', { bot: '助手' }), shared] });
    // 2 台目が読んで決めた後、書く直前に、1 台目が全部を終える
    two.state.beforeWrite = async (hold) => { if (hold === PC) return; two.state.beforeWrite = null; await one.data.catchUp(); };
    await two.data.catchUp();
    await two.data.catchUp();
    const all = await itemsIn(both.store), bots = all.filter(({ kind }) => kind === 'bot'), names = Object.fromEntries(bots.map(({ id, data }) => [id, data.name]).sort());
    t.ok('2 台が同時に送っても、同じ id は 1 つで、どちらの物も全部ある', [one, two].every(host => host.target === 'plus:a') && bots.length === 3 && all.length === 2 * dataset('x').length - 1 + 1, `${all.length} ${why(two)}`);
    t.ok('同じ名前の bot には、後の方に番号が付き、DM の名前も合う', same(names, { 'both-bot': '共通', 'x-bot': '助手', 'y-bot': '助手-2' }) && all.find(({ id }) => id === 'y-dm').data.name === '助手-2');
  }
  {
    // 名前が同じで id の違う bot は、書いた時にぶつからない。書いた後に見つけて直す
    const both = org(), one = await filled({ org: both, mark: 'x', items: [item('bot', 'x-bot', { name: '助手' })] }), two = await filled({ org: both, mark: 'y', items: [item('bot', 'y-bot', { name: '助手' })] });
    await together(one, two);
    const names = (await itemsIn(both.store)).filter(({ kind }) => kind === 'bot').map(({ data }) => data.name).sort();
    t.ok('同時に書いた同じ名前の bot も、片方だけに番号が付く', same(names, ['助手', '助手-2']), `${why(one)} ${why(two)}`);
  }
  {
    const both = org({ a: 'member' });
    const one = await filled({ org: both }), two = await filled({ org: both, mark: 'y' });
    await together(one, two);
    await Promise.all([one, two].map(host => host.data.catchUp()));
    const all = await itemsIn(both.store);
    t.ok('メンバーの共有 PC 2 台が同時に移しても共通の見出しは 1 件で、両方の記憶が残る',
      [one, two].every(host => host.target === 'plus:a') && all.length === 2 * (dataset('x').length - 2) - 1
      && same(all.filter(one => one.kind === 'memory').map(hostMarkOf).sort(), ['x', 'y']) && all.filter(one => one.kind === 'heading').length === 1);
  }
  {
    // 同じ bot と自分の DM が、もう組織にある
    const both = org(), one = await filled({ org: both, mark: 'x' });
    await one.data.catchUp();
    const items = dataset('x').map(({ kind, id, data }) => (id === 'x-dm' ? item(kind, 'y-dm', data) : item(kind, id, data)));
    const two = await filled({ org: both, mark: 'y', items });
    await two.data.catchUp();
    t.ok('自分の DM は 1 つに寄せ、スレッドの付け替えを頼む', same(await held(both.store), hashes(moved(dataset('x')))) && same(two.state.moved, [{ 'y-dm': 'x-dm' }]));
    const theirs = dataset('x').map(({ kind, id, data }) => (id === 'x-dm' ? item(kind, 'z-dm', { ...data, people: people('b'), createdBy: 'b' }) : item(kind, id, data)));
    const three = await filled({ org: both, mark: 'z', items: theirs });
    await three.data.catchUp();
    t.ok('ほかの人の DM とは混ぜない', (await itemsIn(both.store)).filter(({ data }) => data.kind === 'dm').length === 2 && !three.state.moved.length);
  }
}

async function checkMember(t, { filled, org }) {
  const both = org({ a: 'member', b: 'member' });
  const items = [...dataset('x'), item('channel', 'pair', { kind: 'direct', people: people('z', 'b') })];
  const host = await filled({ org: both, items }), before = await held(host.main);
  await host.data.catchUp();
  const { moved: there, left } = await host.team();
  const sent = moved(items.filter(one => !['x-other', 'x-r2', 'pair'].includes(one.id)));
  t.ok('普通のメンバーの共有ホストは本人の物と自分の印の物を履歴・使用時刻まで移す', host.target === 'plus:a' && there && same(await held(both.store), hashes(sent)), why(host));
  t.ok('参加していないチャンネルとそのルーティン、人どうしの DM は PC に残り、種類ごとに数える', same(await held(host.main), before)
    && same(left, { channel: 2, routine: 1 }) && host.seen('channel').length === 4 && host.seen('routine').length === 2, JSON.stringify(left));
  const { writes } = host.state;
  await host.data.catchUp();
  t.ok('受け取られない物を、何度も送らない', host.state.writes === writes);
  both.roles.a = 'admin';
  await host.data.refresh();
  t.ok('役割が上がると、残りも全部入る', same(await held(both.store), hashes(moved(items))) && same((await host.team()).left, {}), why(host));

  const partial = org({ a: 'member' }), resume = await filled({ org: partial });
  await put(partial.store, moved(dataset('x')).filter(one => ['bot', 'memory'].includes(one.kind) || one.data.kind === 'dm'));
  await resume.data.catchUp();
  t.ok('Plus に先にある記憶の印で、残りの履歴と使用時刻を書ける', same(await held(partial.store), hashes(sent)), why(resume));

  // 途中で切れた後に中身が変わった物を、古いまま残さない
  const late = org({ a: 'member' }), cut = await filled({ org: late });
  cut.state.fault = (_call, what) => (what === 'plus:a write' && cut.state.writes === 2 ? 'before' : null);
  await cut.data.catchUp();
  cut.state.fault = null;
  const old = (await itemsIn(cut.main)).find(({ id }) => id === 'x-room');
  await put(cut.main, [{ kind: 'channel', id: 'x-room', base: old.rev, data: { ...old.data, name: '替えた名前' } }]);
  await cut.data.catchUp();
  t.ok('途中で切れた後に変わった物は、今の中身になる', cut.target === 'plus:a' && (await itemsIn(late.store)).find(({ id }) => id === 'x-room').data.name === '替えた名前', why(cut));
}

async function checkLeftHost(t, { filled, hostIn, org }) {
  const both = org({ a: 'member' });
  const host = await filled({ org: both, shared: false, items: [
    item('bot', 'b', { usualHostId: 'x', pulse: { channelId: 'c' } }),
    item('bot_host', botHostId('b', 'x'), { botId: 'b', hostId: 'x' }),
    item('channel', 'c', { people: people('z'), createdBy: 'z' }),
    item('routine', 'r', { botId: 'b', channelId: 'c', hostId: 'x' }),
  ] });
  const key = await openThisHost({ dataDir: host.dir, places: host.places, person: () => 'a', stableId: 'x', keyId: async () => host.state.id });
  const here = (pc, id) => {
    const place = pc.places.of(W);
    return place.get('bot', 'b')?.data.usualHostId === id && place.get('routine', 'r')?.data.hostId === id
      && place.get('bot_host', botHostId('b', id))?.data.hostId === id;
  };
  await key.follow();
  await host.data.catchUp();
  const before = here(host, 'x'), writes = host.state.writes;
  host.state.id = 'y';
  await key.follow();
  const changed = here(host, 'y') && host.state.writes === writes;
  await key.close();
  await host.close();
  const again = await hostIn({ dir: host.dir, org: both, shared: false, id: 'y' });
  await again.data.catchUp();
  const kept = here(again, 'y');
  both.roles.a = 'admin';
  again.state.shared = true;
  await again.data.refresh();
  t.ok('PC に残った bot・ホスト設定・ルーティンは同じ人の新しい鍵に替わり、再起動後もその印で移る',
    before && changed && kept && here(again, 'y') && same((await again.team()).left, {}),
    JSON.stringify({ before, changed, kept, left: (await again.team()).left }));
}

async function checkRemove(t, { filled, hostIn, org }) {
  const both = org({ a: 'member' }), routineId = 'x-r2';
  const items = dataset('x').map(one => one.id === routineId ? item('routine', routineId, {
    ...one.data, prompt: '1', trigger: { kind: 'daily', at: '09:00', weekdaysOnly: false },
  }) : one);
  const host = await filled({ org: both, items });
  await host.data.catchUp();
  const timers = new Set();
  const clock = { now: () => 1, setTimer(fn) { timers.add(fn); return fn; }, clearTimer(fn) { timers.delete(fn); } };
  const service = createRoutineService({ dataDir: host.dir, places: host.places, hostId: () => 'x', bots: { get: async () => null }, clock });
  const off = host.places.onChange((_workspace, marks) => service.placeChanged(marks));
  try {
    await service.start();
    t.ok('残ったルーティンはこの PC で予約される', timers.size === 1 && (await service.get({ routineId }))?.runsHere);
    const call = (op, args = {}) => registry.invoke({ by: 'human', via: 'ui', local: true }, op, { routineId, ...args },
      { locale: 'ja', routines: service, audit: async () => {} });
    const denied = reply => !reply.ok && reply.code === 'FORBIDDEN' && reply.error.includes('権限');
    t.ok('投稿先を読めないルーティンの一時停止は権限不足を返す', denied(await call('routines.pause')) && (await service.get({ routineId }))?.paused === false);
    t.ok('投稿先を読めないルーティンの変更も権限不足を返す', denied(await call('routines.update', { prompt: '2' })) && (await service.get({ routineId }))?.prompt === '1');
    let writes = 0;
    const plus = host.places.placeOf('plus:a'), write = plus.write;
    plus.write = (...args) => { writes++; return write(...args); };
    const removed = (await call('routines.delete')).ok;
    t.ok('PC に残ったルーティンは Plus に送らず削除し、予約・一覧・残件から外す', removed && !writes && !timers.size
      && !(await service.list()).some(one => one.id === routineId) && !(await host.team()).left.routine);
  } finally { off(); service.stop(); }
  await host.close();
  const again = await hostIn({ org: both, dir: host.dir, id: 'x' });
  await again.data.catchUp();
  t.ok('再起動しても消したルーティンは戻らない', !again.seen('routine').includes(routineId) && !(await again.team()).left.routine);
  both.roles.a = 'admin';
  await again.data.refresh();
  t.ok('管理者になっても消したルーティンは送らず、ほかの残りだけを移す', same(await held(both.store), hashes(moved(items.filter(one => one.id !== routineId)))));

  const local = await filled({ org: org({ a: 'member' }), shared: false, items: [
    item('bot', 'b', { pulse: { channelId: 'c' } }), item('channel', 'c', { people: people('z'), createdBy: 'z' }),
    item('todo', 't', { botId: 'b' }),
  ] });
  await local.data.catchUp();
  const kinds = ['bot', 'channel', 'todo'], mirror = local.places.of(W);
  const deletes = view => kinds.flatMap(kind => view.list(kind).map(({ id }) => view.change(kind, id, null)));
  const refused = await mirror.write(view => [...deletes(view), view.change('heading', 'h', SAMPLES.heading)]).catch(error => error.code);
  t.ok('同時に送る変更が断られたら PC の削除も取り消す', refused === 'FORBIDDEN' && deletes(mirror).length === kinds.length);
  const { revs } = await mirror.write(deletes);
  t.ok('bot・チャンネル・ToDo の削除も同じ道で残件から外す', same(revs, [0, 0, 0]) && !deletes(mirror).length && same((await local.team()).left, {}));

  const children = ['memory', 'memory_log', 'memory_use', 'todo', 'bot_host'];
  const pair = await filled({ org: org({ a: 'member' }), shared: false, items: ['x', 'y'].flatMap(mark => [
    item('bot', `${mark}-bot`, { pulse: { channelId: 'c' } }),
    ...dataset(mark).filter(({ kind }) => children.includes(kind)),
  ]) });
  await pair.data.catchUp();
  const pc = pair.places.of(W);
  const before = (await pair.team()).left;
  const deleted = await pc.write(view => [view.change('bot', 'x-bot', null)]);
  const after = (await pair.team()).left;
  t.ok('PC に残った bot だけを削除すると、その子も残件から外れ、別の bot と子は残る',
    same(deleted.revs, [0]) && !pc.get('bot', 'x-bot') && pc.get('bot', 'y-bot')
    && ['bot', ...children].every(kind => before[kind] === 2 && after[kind] === 1)
    && children.every(kind => pc.list(kind).length === 1 && pc.list(kind)[0].data.botId === 'y-bot'), JSON.stringify({ before, after }));

}

async function checkLeft(t, { filled, hostIn, org }) {
  const both = org({ a: 'member', b: 'member' });
  const first = await filled({ org: both });
  await first.data.catchUp();
  await first.close();
  const host = await hostIn({ org: both, dir: first.dir, id: 'x' });
  host.state.known = false;
  await host.data.catchUp();
  const room = () => host.places.of(W).get('channel', 'x-other');
  t.ok('再起動直後も同じ持ち主は PC に残った物を読める', room()?.data.createdBy === 'z');
  host.state.known = true;
  await host.login('b');
  t.ok('別の人には PC に残った物を見せない', !room() && !host.seen('channel').includes('x-other'));
  await host.login('a');
  t.ok('元の人に戻すと PC に残った物を読める', room()?.data.createdBy === 'z');
  await put(both.store, [item('channel', 'x-other', { people: people('a'), createdBy: 'a' })]);
  const sync = () => host.places.of(W).connect(host.places.placeOf('plus:a'));
  await sync();
  t.ok('同じ id が Plus に入れば新しい参加者を採り、二重に並べない', room()?.data.createdBy === 'a'
    && host.seen('channel').filter(id => id === 'x-other').length === 1 && !(await host.team()).left.channel);
  await put(both.store, [{ ...item('channel', 'x-other', { people: people('b'), createdBy: 'b' }), base: room().rev }]);
  await sync();
  t.ok('Plus で読めなくなった時に PC の古い参加者を復活させない', !room());

  const foreign = dataset('x').map(one => one.kind === 'memory' ? { ...one, data: { ...one.data, h: 'y' } } : one);
  const other = await filled({ org: org({ a: 'member' }), items: foreign });
  await other.data.catchUp();
  const memory = ['memory', 'memory_log', 'memory_use'];
  t.ok('別のホストの記憶にはその印を使い、履歴も使用時刻も送らない', memory.every(kind => other.places.of(W).list(kind)[0]?.data.h === 'y')
    && !(await itemsIn(other.org.store)).some(one => memory.includes(one.kind)));
  const memories = createMemoryStore({ dataDir: other.dir, places: other.places });
  const plus = other.places.placeOf('plus:a'), write = plus.write;
  let writes = 0;
  plus.write = (...args) => { writes++; return write(...args); };
  try {
    const done = await memories.forget({ id: 'x-m', by: { kind: 'human' } }).catch(() => null);
    t.ok('PC に残った記憶を忘れると内容も履歴も Plus に送らない', done && !memories.get('x-m') && !writes);
  } finally { memories.close(); }
  other.org.roles.a = 'admin';
  await other.data.refresh();
  t.ok('管理者になっても忘れた記憶・履歴・使用時刻を移さない', !(await itemsIn(other.org.store)).some(one => memory.includes(one.kind)) && other.target === 'plus:a');
  const privateHost = await filled({ org: org({ a: 'member' }), shared: false });
  await privateHost.data.catchUp();
  t.ok('共有していないホストは印による権限を持たない', (await itemsIn(privateHost.org.store)).every(one => !hostMarkOf(one)) && (await privateHost.team()).left.memory === 1);

  const retry = await filled({ org: org({ a: 'member' }) });
  retry.state.fault = (_n, what) => what === 'switch' ? 'before' : null;
  await retry.data.catchUp();
  await retry.close();
  retry.org.roles.a = 'admin';
  const admin = await hostIn({ org: retry.org, dir: retry.dir, id: 'x' });
  await admin.data.catchUp();
  t.ok('切り替え直前に落ち、管理者として再開しても先に送った物を失わない', admin.target === 'plus:a'
    && same(await held(retry.org.store), hashes(moved(dataset('x')))), why(admin));
}

async function checkPeople(t, { filled, hostIn, org }) {
  const both = org(), host = await filled({ org: both });
  await host.data.catchUp();
  t.ok('組織の保存先にも参加した時刻がある', host.data.chatJoinedAt(W) === T0);
  host.state.known = false;
  await host.data.refresh();
  t.ok('組織の一覧がまだ分からない間は、前に開いていた物のまま', host.target === 'plus:a' && host.seen('bot').length === 1);
  host.state.known = true;
  delete both.roles.a;
  await host.data.refresh();
  t.ok('組織から外れると、前の組織の物を開かない', host.target === NONE && !host.seen('bot').length && same((await host.data.status()).teams, []), why(host));
  both.roles.a = 'owner';
  await host.data.refresh();
  t.ok('戻ると、また Plus の物が開く', host.target === 'plus:a' && host.seen('bot').length === 1);
  await host.login(null);
  t.ok('ログアウトすると、チームの物を開かない', host.target === NONE && !host.seen('channel').length && same((await host.data.status()).teams, []));
  host.state.known = false;
  const dir = host.dir;
  await host.close();
  const again = await hostIn({ org: both, dir, uid: null });
  await again.data.catchUp();
  t.ok('起動し直しても開かない', again.target === NONE);

  // まだ移していない PC で、別の人がログインする
  const mine = org(), pc = await filled({ org: mine, noticed: false });
  await pc.data.catchUp();
  await pc.login('b');
  t.ok('別の人には、PC の中の物を見せない', pc.target === NONE && !pc.seen('bot').length && same((await pc.team()).left, {}), why(pc));
  pc.state.noticed = true;
  await pc.data.refresh();
  t.ok('お知らせの後も、前の人の物を送らず、組織の物だけを開く', pc.target === 'plus:b' && !Object.keys(await held(mine.store)).length && await closedIn(pc.main) === null, why(pc));
  await pc.login('a');
  t.ok('元の人が戻ると、その人として移る', pc.target === 'plus:a' && same(await held(mine.store), hashes(moved(dataset('x')))), why(pc));

  const fresh = await hostIn({ org: mine, first: { user: 'a' } });
  await fresh.data.catchUp();
  t.ok('チームの物が無い PC は、そのまま Plus の組織を開く', fresh.target === 'plus:a' && fresh.seen('bot').length === 1, why(fresh));
}

async function checkUnknownOwner(t, { filled }) {
  // ログアウト中に作り変えた物は、持ち主が仮の名前になっている
  const host = await filled({ items: dataset('x', { owner: 'owner' }), uid: null, first: { user: null, teams: [W] } });
  await host.data.catchUp();
  const closed = host.target;
  await host.login('a');
  t.ok('持ち主の分からない物は、最初にログインした人の物として移る', closed === NONE && same(await held(host.org.store), hashes(moved(dataset('x')))), `${closed} ${why(host)}`);
}
