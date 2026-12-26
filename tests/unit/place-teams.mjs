// チームの物を、この PC の中から Plus の組織へ移す（core/place/team.mjs）。
// 組織の置き場は、SQLite の実装の手前で、人と役割ごとに読める物・書ける物を絞る（Plus と同じ決まり）。つながらない・返事だけを失う・途中で落ちるのは、その手前で起こす。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SAMPLES } from '../../relay/items/conformance.mjs';
import { botHostId, canReadItem, canWriteItems, CLOSED, isTeamHost, ItemError } from '../../relay/items/contract.mjs';
import { openItemStore } from '../../relay/items/sqlite.mjs';
import { hashOf, readAll } from '../../core/place/copy.mjs';
import { NONE, openPlaces, PC, scopeOf, viewer } from '../../core/place/index.mjs';
import { createLedger } from '../../core/place/ledger.mjs';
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
  item('channel', `${mark}-other`, { name: `${mark}の別室`, people: people('z'), createdBy: 'z' }), item('routine', `${mark}-r2`, { botId: `${mark}-bot`, channelId: `${mark}-other` }),
  item('channel', `${mark}-dm`, { kind: 'dm', name: bot, botId: `${mark}-bot`, members: [`${mark}-bot`], people: people(owner), createdBy: owner }),
  item('heading', '進行中', { order: 1 }),
  item('bot', `${mark}-bot`, { name: bot }), item('bot_host', botHostId(`${mark}-bot`, mark), { botId: `${mark}-bot`, hostId: mark }),
  item('memory', `${mark}-m`, { botId: `${mark}-bot` }), item('memory_log', `${mark}-l`, { botId: `${mark}-bot`, id: `${mark}-m` }), item('memory_use', `${mark}-m`, { botId: `${mark}-bot` }),
  item('todo', `${mark}-t`, { botId: `${mark}-bot` }), item('routine', `${mark}-r`, { botId: `${mark}-bot`, channelId: `${mark}-room` }),
];
const hashes = items => Object.fromEntries(items.filter(({ kind }) => kind !== CLOSED).map(({ kind, id, data }) => [`${kind}/${id}`, hashOf(data)]).sort());
/** 移した後の形。持ち主の行は、持ち主が自分で足した物になる */
const moved = (items, owner = 'a') => items.map(one => (one.data.people ? { ...one, data: { ...one.data, people: one.data.people.map(p => (p.uid === owner ? { ...p, addedBy: owner } : p)) } } : one));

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
  const as = (uid, shared) => {
    const who = () => { const role = roles[uid]; if (!role) throw new ItemError('FORBIDDEN'); return { uid, role, host: isTeamHost({ shared: shared(), role }) }; };
    const all = async scope => new Map((await itemsIn(store, scope.workspaceId)).map(one => [`${one.kind}/${one.id}`, one.data]));
    return {
      async read(scope, _viewer, query) {
        if (scope.workspaceId === null) return store.read(scope, viewer, query);
        const person = who(), now = await all(scope), page = await store.read(scope, viewer, query);
        return { ...page, items: page.items.filter(one => canReadItem(person, one, id => now.get(`channel/${id}`))) };
      },
      async write(scope, _viewer, items) {
        if (scope.workspaceId === null) return store.write(scope, viewer, items);
        const person = who(), now = await all(scope), dataOf = (kind, id) => now.get(`${kind}/${id}`);
        const hidden = items.some(({ kind, id }) => dataOf(kind, id) && !canReadItem(person, { kind, id, data: dataOf(kind, id) }, channel => dataOf('channel', channel)));
        if (hidden || !canWriteItems(person, items, dataOf, uid => uid === 'z' || uid in roles)) throw new ItemError('FORBIDDEN');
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
  const state = { uid, shared, noticed, down: false, known: true, calls: 0, writes: 0, fault: null, beforeWrite: null, moved: [], errors: [] };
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
    const place = org.as(state.uid, () => state.shared), online = fn => async (...args) => { if (state.down) throw new TypeError('fetch failed'); return fn(...args); };
    places.provide(`plus:${state.uid}`, { read: online(place.read), write: online(place.write), watch: place.watch });
  };
  link();
  const pages = { count: async () => 0 };
  const data = createDataPlace({
    dataDir: dir, hostId: () => id, openStore: file => openItemStore({ file }), now: () => T0,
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
    await checkWhole(t, { filled });
    await checkCrashes(t, { filled, hostIn });
    await checkTwoHosts(t, { filled, org });
    await checkMember(t, { filled, org });
    await checkPeople(t, { filled, hostIn, org });
    await checkUnknownOwner(t, { filled });
  } finally {
    for (const one of opened.reverse()) await Promise.resolve(one.close()).catch(() => {});
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

const why = host => `${host.target} ${host.state.errors.map(error => error.stack.split('\n').slice(0, 3).join(' ')).join(' / ')}`;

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
  {
    const both = org(), shared = item('bot', 'both-bot', { name: '共通' });
    const one = await filled({ org: both, mark: 'x', items: [...dataset('x', { bot: '助手' }), shared] }), two = await filled({ org: both, mark: 'y', items: [...dataset('y', { bot: '助手' }), shared] });
    // 2 台目が読んで決めた後、書く直前に、1 台目が全部を終える
    two.state.beforeWrite = async (hold) => { if (hold === PC) return; two.state.beforeWrite = null; await one.data.catchUp(); };
    await two.data.catchUp();
    await two.data.catchUp();
    const all = await itemsIn(both.store), bots = all.filter(({ kind }) => kind === 'bot'), names = Object.fromEntries(bots.map(({ id, data }) => [id, data.name]).sort());
    t.ok('2 台が同時に送っても、同じ id は 1 つで、どちらの物も全部ある', [one, two].every(host => host.target === 'plus:a') && bots.length === 3 && all.length === 2 * dataset('x').length - 1 + 1, `${all.length} ${why(two)}`);
    t.ok('同じ名前の bot には、後の方に番号が付き、DM の名前も合う', same(names, { 'both-bot': '共通', 'x-bot': '助手', 'y-bot': '助手-2' }) && all.find(({ id }) => id === 'y-dm').data.name === '助手-2', JSON.stringify(names));
  }
  {
    // 名前が同じで id の違う bot は、書いた時にぶつからない。書いた後に見つけて直す
    const both = org(), one = await filled({ org: both, mark: 'x', items: [item('bot', 'x-bot', { name: '助手' })] }), two = await filled({ org: both, mark: 'y', items: [item('bot', 'y-bot', { name: '助手' })] });
    let waiting = 0, open;
    const met = new Promise((resolve) => { open = resolve; });
    for (const host of [one, two]) host.state.beforeWrite = async (hold) => { if (hold === PC) return; host.state.beforeWrite = null; if (++waiting === 2) open(); await met; };
    await Promise.all([one, two].map(host => host.data.catchUp()));
    const names = (await itemsIn(both.store)).filter(({ kind }) => kind === 'bot').map(({ data }) => data.name).sort();
    t.ok('同時に書いた同じ名前の bot も、片方だけに番号が付く', same(names, ['助手', '助手-2']), `${names} ${why(one)} ${why(two)}`);
  }
  {
    // 同じ bot と自分の DM が、もう組織にある
    const both = org(), one = await filled({ org: both, mark: 'x' });
    await one.data.catchUp();
    const items = dataset('x').map(({ kind, id, data }) => (id === 'x-dm' ? item(kind, 'y-dm', data) : item(kind, id, data)));
    const two = await filled({ org: both, mark: 'y', items });
    await two.data.catchUp();
    t.ok('自分の DM は 1 つに寄せ、スレッドの付け替えを頼む', same(await held(both.store), hashes(moved(dataset('x')))) && same(two.state.moved, [{ 'y-dm': 'x-dm' }]), JSON.stringify(two.state.moved));
    const theirs = dataset('x').map(({ kind, id, data }) => (id === 'x-dm' ? item(kind, 'z-dm', { ...data, people: people('b'), createdBy: 'b' }) : item(kind, id, data)));
    const three = await filled({ org: both, mark: 'z', items: theirs });
    await three.data.catchUp();
    t.ok('ほかの人の DM とは混ぜない', (await itemsIn(both.store)).filter(({ data }) => data.kind === 'dm').length === 2 && !three.state.moved.length);
  }
}

async function checkMember(t, { filled, org }) {
  const both = org({ a: 'member' }), host = await filled({ org: both }), before = await held(host.main);
  await host.data.catchUp();
  const sent = Object.keys(await held(both.store)), { moved: there, left } = await host.team();
  t.ok('普通のメンバーのホストは、本人として書ける物だけを足す', host.target === 'plus:a' && there && same(sent, ['bot/x-bot', 'channel/x-dm', 'channel/x-room']), `${sent} ${why(host)}`);
  t.ok('受け取られない物は PC に残り、種類ごとの件数が状態に出る', same(await held(host.main), before)
    && same(left, { channel: 1, routine: 2, heading: 1, bot_host: 1, memory: 1, memory_log: 1, memory_use: 1, todo: 1 }), JSON.stringify(left));
  const { writes } = host.state;
  await host.data.catchUp();
  t.ok('受け取られない物を、何度も送らない', host.state.writes === writes);
  both.roles.a = 'admin';
  await host.data.refresh();
  t.ok('役割が上がると、残りも全部入る', same(await held(both.store), hashes(moved(dataset('x')))) && same((await host.team()).left, {}), why(host));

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

async function checkPeople(t, { filled, hostIn, org }) {
  const both = org(), host = await filled({ org: both });
  await host.data.catchUp();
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
