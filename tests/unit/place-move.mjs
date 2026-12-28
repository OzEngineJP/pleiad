// 個人のデータの保存先を替える（core/place/move.mjs）と、前の版からの作り変え（core/place/first-run.mjs）。
// 置き場は SQLite の実装をそのまま使い、つながらない・返事だけを失う・途中で落ちるのを、その手前で 1 段ずつ起こす。
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SAMPLES } from '../../relay/items/conformance.mjs';
import { renamedStatus } from '../../relay/items/headings.mjs';
import { botHostId, CLOSED, ItemError } from '../../relay/items/contract.mjs';
import { openItemStore } from '../../relay/items/sqlite.mjs';
import { ensureDataSchema } from '../../core/data-schema.mjs';
import { createPageDocument, snapshotOf } from '../../core/workspace-data/document.mjs';
import { openWorkspaceStore } from '../../core/workspace-data/index.mjs';
import { toBase64 } from '../../core/workspace-data-core/validation.mjs';
import { additions, hashOf, putClosed, readAll } from '../../core/place/copy.mjs';
import { firstRun, PLACE_SCHEMA } from '../../core/place/first-run.mjs';
import { openPlaces, PC, scopeOf, viewer } from '../../core/place/index.mjs';
import { createLedger, OUTSIDE } from '../../core/place/ledger.mjs';
import { createDataPlace } from '../../core/place/move.mjs';
import { createTodos } from '../../core/todos.mjs';
import { bundleHash, importedId, plusPages, rootIdsOf, storePages } from '../../core/place/pages.mjs';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import { Worker } from 'node:worker_threads';
import { replaceFileSync } from '../../core/schema-migration.mjs';
import { registry } from '../../core/ops/index.mjs';
import { createWorkspaceOperations } from '../../core/plus/workspace.mjs';
import { makeWorkspaceDataHttp } from '../../core/workspace-data/http.mjs';
import { WorkspaceError } from '../../core/workspace-data-core/validation.mjs';
import { createPlusClient } from '../../core/plus/client.mjs';
import { createPlusWorkspacePages } from '../../core/plus/workspace-pages.mjs';
import { startFakePlus } from '../lib/fake-plus.mjs';
import { installFakePlusWorkspace } from '../lib/fake-plus-workspace.mjs';
import { oldHome } from '../lib/old-home.mjs';

export const name = 'place-move';
export const title = 'データの保存先の移行・追加・戻す・やめる・作り変え: どこで落ちても失わず、別の人のデータを見せない';

const T0 = 1_800_000_000_000;
const PERSONAL = scopeOf(null);
const openStore = file => openItemStore({ file });
const sideOf = place => ({ place, scope: PERSONAL, viewer });
const item = (kind, id, over = {}) => ({ kind, id, base: 0, data: { ...SAMPLES[kind], ...(kind === 'channel' && { people: undefined }), ...over } });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** 1 人分。mark は id と名前に付け、ほかの組と見分ける */
const dataset = mark => [
  item('channel', `${mark}-home`, { home: true, name: 'home' }), item('channel', `${mark}-room`, { name: `${mark}の部屋`, members: [`${mark}-bot`] }),
  item('channel', `${mark}-dm`, { kind: 'dm', botId: `${mark}-bot`, members: [`${mark}-bot`], name: '助手' }),
  item('heading', '進行中', { order: 1 }),
  item('bot', `${mark}-bot`, { pulse: { on: false, channelId: `${mark}-home` } }), item('bot_host', botHostId(`${mark}-bot`, 'h'), { botId: `${mark}-bot`, hostId: 'h' }),
  item('memory', `${mark}-m`, { botId: `${mark}-bot` }), item('memory_log', `${mark}-l`, { botId: `${mark}-bot`, id: `${mark}-m` }), item('memory_use', `${mark}-m`, { botId: `${mark}-bot` }),
  item('todo', `${mark}-t`, { botId: `${mark}-bot` }), item('routine', `${mark}-r`, { botId: `${mark}-bot`, channelId: `${mark}-home` }),
].map(entry => JSON.parse(JSON.stringify(entry)));

async function put(place, items) {
  const { revs } = await place.write(PERSONAL, viewer, items);
  if (!revs) throw new Error('見本を書けない');
}
/** 印を除いた全部: 鍵 → 要約値 */
async function held(place) {
  const { items } = await readAll(sideOf(place));
  return Object.fromEntries([...items.values()].filter(({ kind }) => kind !== CLOSED).map(({ kind, id, data }) => [`${kind}/${id}`, hashOf(data)]).sort());
}
const hashes = items => Object.fromEntries(items.map(({ kind, id, data }) => [`${kind}/${id}`, hashOf(data)]).sort());
const ledgerIn = host => JSON.parse(fs.readFileSync(path.join(host.dir, 'data-place.json'), 'utf8'));
const closedIn = async place => [...(await readAll(sideOf(place), [CLOSED])).items.values()][0]?.data ?? null;

const BLANK = toBase64(snapshotOf(createPageDocument()));
/** ページの代わり。題だけを持つ */
function fakePages() {
  const pages = new Map();
  const bundle = ids => ({ externalIds: [], attachments: [], databases: [], rows: [], comments: [],
    pages: ids.map(id => ({ id, parentId: null, title: pages.get(id), kind: 'page', inline: false, snapshot: BLANK })) });
  const drop = async (ids) => { for (const id of ids) pages.delete(id); };
  return {
    pages,
    port: {
      count: async () => pages.size, roots: async () => [...pages.keys()], export: async ids => bundle(ids ?? [...pages.keys()]),
      import: async (from, requestId) => Object.fromEntries(from.pages.map((page) => { const id = importedId(requestId, page.id); pages.set(id, page.title); return [page.id, id]; })),
      remove: drop, erase: drop,
    },
  };
}

/** ホストの外にある保存先。何台からも同じ物が見える。ホストが落ちても開いたままなので、ファイルには書かない */
function outside() {
  const stores = new Map(), pages = new Map();
  return {
    store(hold) {
      if (!stores.has(hold)) stores.set(hold, openStore(':memory:'));
      return stores.get(hold);
    },
    pages(hold) {
      if (!pages.has(hold)) pages.set(hold, fakePages());
      return pages.get(hold);
    },
    close() { for (const store of stores.values()) store.close(); },
  };
}

/**
 * 1 台のホスト。fault は外へ出る呼び出し 1 回ごとに聞かれ、'before'・'after'（済んだが返事を失う）で落とす。
 * dieAt 番目で落ちると、以後の全部が失敗する（プロセスが落ちたのと同じ）
 */
async function openHost({ dir, id = 'h', world, account = null, server = null, first = {}, fault = null, chats = [], down = [] }) {
  fs.mkdirSync(dir, { recursive: true });
  createLedger(dir, first);
  const state = { account, server, chats, usesServer: null, down: new Set(down), calls: 0, fault, moved: [], errors: [], beforeWrite: null };
  const guard = (hold, port) => Object.fromEntries(Object.entries(port).map(([op, fn]) => [op, typeof fn !== 'function' || op === 'watch' || op === 'close' ? fn : async (...args) => {
    if (state.down.has(hold)) throw new TypeError('fetch failed');
    const where = state.fault?.(++state.calls, `${hold} ${op}`);
    if (where === 'before') throw new TypeError('fetch failed');
    if (op === 'write') await state.beforeWrite?.(hold, args[2]);
    const result = await fn(...args);
    if (where === 'after') throw new TypeError('fetch failed');
    return result;
  }]));
  const places = await openPlaces({ dataDir: dir, onError() {} });
  const localPagesOf = world.pages;
  const main = places.placeOf(PC);
  // mirror は素の置き場を使い、移行だけが guard を通る
  const seen = { ...places, placeOf: hold => { const place = hold === PC ? main : places.placeOf(hold); return place && guard(hold, { read: place.read, write: place.write }); } };
  const link = () => {
    for (const hold of [state.account && `plus:${state.account.uid}`, state.server && `server:${state.server.id}`].filter(Boolean)) {
      if (!state.down.has(hold)) places.provide(hold, world.store(hold));
    }
  };
  link();
  const pageKey = hold => (hold.startsWith('pc') ? `${id}/${hold}` : hold);
  const data = createDataPlace({
    dataDir: dir, hostId: () => id, places: seen, openStore, now: () => state.time ?? T0,
    pagesOf: hold => guard(hold, localPagesOf(pageKey(hold)).port),
    countRows: async (_, owns) => ({ sessions: state.chats.filter(owns).length, cloud: 0, otherHosts: 0,
      ...(state.thread && owns(state.thread) && { sessions: 1, roots: new Map([['pc-room', 1]]) }) }),
    plus: () => state.account, server: () => (state.down.has(`server:${state.server?.id}`) ? null : state.server), usesServer: async server => server === (state.usesServer ?? state.server?.id), teams: () => [], noticed: () => true, hostName: host => `PC ${host}`,
    onMoved: async moved => { const where = state.fault?.(++state.calls, 'onMoved'); if (where) throw new Error('落ちた'); state.moved.push(moved); },
    dropPages: async hold => { world.pages(pageKey(hold)).pages.clear(); }, onChange() {}, onError: error => state.errors.push(error),
  });
  const host = {
    id, dir, state, data, places, main, link,
    pages: hold => world.pages(pageKey(hold)).pages,
    place: hold => places.placeOf(hold),
    /** 進んでいる移行が終わるまで待って、状態を返す */
    async done() {
      for (const end = Date.now() + 10_000; ;) {
        const now = await data.status();
        if (now.move?.status !== 'running' || now.move.startedOn) return now;
        if (Date.now() > end) throw new Error('移行が終わらない');
        await new Promise(resolve => setTimeout(resolve, 2));
      }
    },
    async move(request) { await data.start(request); return host.done(); },
    async login(uid, plan = 'active') { state.account = uid && { uid, plan }; link(); await data.refresh(); return data.status(); },
    async close() { await data.close(); places.close(); },
  };
  return host;
}

const TO_PLUS = { kind: 'move', from: 'current', to: 'plus' };
const A = { uid: 'a', plan: 'active' };

export default async function run(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-place-move-'));
  let n = 0;
  const space = () => { const dir = path.join(root, String(++n)); fs.mkdirSync(dir); return dir; };
  const opened = [];
  const world = () => { const made = outside(); opened.push(made); return made; };
  const hostIn = async (options) => { const host = await openHost({ dir: options.dir ?? space(), ...options }); opened.push(host); return host; };
  /** PC に見本 1 組とページ 1 つがある、ログイン中の 1 台 */
  const filled = async (options = {}) => {
    const all = options.world ?? world(), host = await hostIn({ world: all, account: A, first: { user: 'a' }, ...options });
    await put(host.main, dataset('pc'));
    host.pages(PC).set('page-1', '議事録');
    return host;
  };
  try {
    {
      // ほかのプログラムが少しの間だけ開いていて、置き換えられない（Windows）
      const file = path.join(space(), 'x.json');
      fs.writeFileSync(file, '1');
      const reader = new Worker(`const fs = require('node:fs'), { workerData, parentPort } = require('node:worker_threads');
        const fd = fs.openSync(workerData, 'r'); parentPort.postMessage(''); setTimeout(() => fs.closeSync(fd), 50);`, { eval: true, workerData: file });
      await once(reader, 'message');
      replaceFileSync(file, '2');
      t.ok('ほかのプログラムが少しの間だけ開いているファイルは、待って置き換える', fs.readFileSync(file, 'utf8') === '2');
    }
    const retried = await startRetries({ filled, hostIn, world });
    await checkUnasked(t, { hostIn, world });
    await checkWhole(t, { filled });
    await checkCrashes(t, { filled, hostIn, world, space });
    await checkBlips(t, { filled });
    await checkAdd(t, { filled, world });
    await checkPeople(t, { filled, hostIn, world, space });
    await checkTwoHosts(t, { filled, hostIn, world });
    await checkFollowedChats(t, { filled, hostIn, world, space });
    await checkOnboarding(t, { filled, hostIn, world });
    await checkServer(t, { filled, world });
    await checkFailures(t, { filled });
    await checkPages(t, space);
    await checkOldLinks(t, { space, filled, hostIn, world });
    await checkFirstRun(t, { space, hostIn, world });
    await retried(t);
  } finally {
    for (const item of opened.reverse()) await Promise.resolve(item.close()).catch(() => {});
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

// ── 後でやり直す ───────────────────────────────────────────────────

/** 1 回失敗させて、やり直しを待ち始める。待つ間にほかを試せるように、確かめる関数を返す */
async function startRetries({ filled, hostIn, world }) {
  const switching = await filled();
  switching.state.fault = (_, call) => {
    if (call !== 'pc read') return;
    switching.state.fault = null;
    return 'before';
  };
  switching.state.account = { uid: 'b', plan: 'none' };
  // 同じ人のままでも失敗した分はやり直し、ログインをまだ読めていない間は人を替えない
  const same = await hostIn({ world: world(), account: { uid: 'a', plan: 'none' }, first: { user: 'a' } }), early = await filled();
  await same.data.refresh();
  same.state.account = A;
  same.link();
  early.state.account = undefined;
  for (const [host, op] of [[same, 'refresh'], [early, 'catchUp']]) {
    host.state.fault = (_, call) => { if (call !== 'pc read') return null; host.state.fault = null; return 'before'; };
    await host.data[op]();
  }
  const failed = [same, early].every(host => host.state.errors.length === 1 && host.data.at === PC);
  await switching.data.refresh();
  const missed = switching.data.user === 'a' && switching.state.errors.length === 1;
  return async (t) => {
    t.ok('切り替え前の PC の読み取りが一度失敗した', missed);
    for (const end = Date.now() + 13000; switching.data.user !== 'b' && Date.now() < end;) await new Promise(resolve => setTimeout(resolve, 100));
    await new Promise(resolve => setTimeout(resolve, 500));
    t.ok('同じ人の契約が変わった時の失敗も、後でやり直す', failed && same.data.at === 'plus:a', `${failed} ${same.data.at}`);
    t.ok('ログインを読めないうちにやり直しても、ログアウトと扱わない', failed && early.data.user === 'a' && early.data.at === PC, `${early.data.user} ${early.data.at}`);
    t.ok('再ログインせずに新しい人の画面を開ける', switching.data.user === 'b' && switching.data.screenOwner === 'user:b');
  };
}

// ── 聞かずに開き替える ────────────────────────────────────────────────

async function checkUnasked(t, { hostIn, world }) {
  // 空と数えてから行き先を読み終えるまでの間に作った物を、画面から消さない。読めない間も、元の組のまま使える
  for (const [what, account] of [['Plus', A], ['自分のサーバー', null]]) {
    const all = world(), to = account ? 'plus:a' : 'server:s', store = all.store(to), changes = [];
    const late = await hostIn({ world: all, account: account && { ...account, plan: 'none' }, first: { user: account?.uid ?? null } });
    await late.data.refresh();
    if (account) late.state.account = account; else late.state.server = { id: 's', name: 'home' };
    late.places.provide(to, { ...store, read: async () => { throw new TypeError('fetch failed'); } });
    await late.data.refresh();
    const unread = [late.data.at, late.places.of(null).online];
    late.places.provide(to, { ...store, async read(...args) {
      const page = await store.read(...args);
      if (!changes.length) changes.push(await late.places.of(null).write(place => [place.change('bot', 'late', item('bot', 'late').data)]));
      return page;
    } });
    await late.data.refresh();
    const now = await late.data.status();
    t.ok(`${what}を読めない間は、この PC のまま使える`, same(unread, [PC, true]), JSON.stringify(unread));
    t.ok(`${what}を開く途中で作った bot は、見えたまま残り、移すかを聞く`, changes[0]?.revs?.length === 1 && now.current.kind === 'this-pc' && now.current.contents.bots === 1
      && !now.left.length && now.ask === (account ? 'plus' : 'server'), why(late, now));
  }
}

// ── 移行と、元に戻す ─────────────────────────────────────────────────

async function checkWhole(t, { filled }) {
  const host = await filled(), before = await held(host.main);
  const asked = await host.data.status();
  t.ok('ログインの直後、行き先が空なら移行を聞く。件数は正本とページから数える', asked.ask === 'plus' && asked.current.kind === 'this-pc' && same(asked.current.contents, { sessions: 0, channels: 1, bots: 1, pages: 1, memories: 1 }), JSON.stringify(asked.current));
  const after = await host.move(TO_PLUS), plus = host.place('plus:a');
  t.ok('移行すると、全部の件数と中身が行き先にある', after.move.status === 'done' && same(await held(plus), before) && same([...host.pages('plus:a').values()], ['議事録']), why(host, after));
  t.ok('今の保存先が替わり、元は以前の保存先になる。未移行のデータには出ない', after.current.kind === 'plus' && after.previous?.kind === 'this-pc' && after.previous.whole && !after.left.length && after.ask === null);
  t.ok('元の印に移り先が入り、元はもう書けない', (await closedIn(host.main)).to === 'plus:a' && Boolean((await host.main.write(PERSONAL, viewer, [item('heading', '新')])).conflicts));
  t.ok('写しも新しい保存先を見ている', host.places.targetOf(null) === 'plus:a' && host.places.of(null).list('memory').length === 1);

  await put(plus, [item('heading', '後から')]);
  const now = await held(plus), back = await host.move({ kind: 'move', from: 'current', to: 'this-pc' });
  t.ok('元に戻すと、後から足した物も入って、この PC が保存先になる', back.move.status === 'done' && back.current.kind === 'this-pc' && same(await held(host.place(host.data.at)), now) && host.data.at !== PC);
  t.ok('戻した後の以前の保存先は Plus で、移行済みの控えは未移行のデータにも追加にも出ない', back.previous?.kind === 'plus' && !back.left.length && back.ask === null);

  const again = await host.move(TO_PLUS);
  t.ok('控えがある所へもう一度移すと、控えは置き換わり、二重にならない', again.move.status === 'done' && same(await held(plus), now) && same([...host.pages('plus:a').values()], ['議事録']) && await closedIn(plus) === null);

  // 契約が終わった後の Plus は読むだけ。印は書けるが、中身は断られる
  const returned = await host.move({ kind: 'move', from: 'current', to: 'this-pc' }), copy = await held(plus), mark = await closedIn(plus);
  const refused = async () => {
    const code = await host.data.deletePrevious().then(() => 'deleted', error => error.code), { previous } = await host.data.status();
    return `${code} ${previous?.kind} ${previous?.contents.bots} ${same(await held(plus), copy) && same(await closedIn(plus), mark) && host.pages('plus:a').size === 1} ${ledgerIn(host).leftovers.length}`;
  };
  host.state.beforeWrite = (hold, items) => { if (hold === 'plus:a' && !items.every(({ kind }) => kind === CLOSED)) throw new ItemError('FORBIDDEN'); };
  const race = await refused();
  host.state.account = { uid: 'a', plan: 'grace' };
  await host.data.refresh();
  const grace = await refused();
  await host.data.catchUp();
  t.ok('読むだけの Plus の控えは削除を断り、印も中身も控えの行も元のまま', returned.previous?.kind === 'plus' && race === 'FORBIDDEN plus 1 true 0' && grace === race && (await host.data.status()).previous?.kind === 'plus', `${race} / ${grace}`);
  host.state.beforeWrite = null;
  await host.login('a');
  await host.move(TO_PLUS);

  const kept = host.data.at, cleared = await host.data.deletePrevious();
  t.ok('以前の保存先を削除すると、今の保存先だけが残る', cleared.previous === null && host.data.at === kept && same(await held(plus), now) && !Object.keys(await held(host.main)).length && !host.pages(PC).size && host.place(back.current.id) === undefined);
}

// ── どこで落ちても ──────────────────────────────────────────────────

async function checkCrashes(t, { filled, hostIn, world, space }) {
  const bad = { split: [], lost: [], stuck: [], rest: [], retry: [] };
  let cases = 0;
  const cloud = dataset('cloud');
  for (const scene of ['move', 'add', 'back', 'replace']) {
    for (const where of ['before', 'after']) {
      for (let at = 1; ; at++) {
        const all = world(), dir = space(), account = A;
        const host = await filled({ world: all, dir }), plus = all.store('plus:a');
        if (scene === 'add') await put(plus, cloud);
        if (scene === 'back' || scene === 'replace') await host.move(TO_PLUS);
        if (scene === 'replace') await host.move({ kind: 'move', from: 'current', to: 'this-pc' });
        await host.data.closeMove();
        const source = host.data.at, whole = await held(host.place(source)), pages = [...host.pages(source).values()];
        const destBefore = await held(plus);
        let dead = false;
        host.state.calls = 0;
        host.state.fault = (call) => { if (dead) return 'before'; if (call !== at) return null; dead = true; return where; };
        const request = scene === 'back' ? { kind: 'move', from: 'current', to: 'this-pc' } : TO_PLUS;
        await host.data.start(request).catch(() => {});
        await host.data.close();
        const finished = !dead;
        host.places.close();
        if (finished) break;
        cases++;

        const label = `${scene} ${where} ${at}`, next = await hostIn({ world: all, dir, account });
        await next.data.catchUp();
        const now = next.data.at, place = next.place(now), here = await held(place), done = now !== source;
        if (await closedIn(place) !== null) bad.stuck.push(label);
        if (next.places.targetOf(null) !== now) bad.split.push(label);
        // 元のままか、移り終えたかのどちらか。どちらでも、元にあった物は全部ある
        if (!Object.entries(whole).every(([key, hash]) => here[key] === hash || scene === 'add' && done) || Object.keys(whole).some(key => !here[key] && !(done && key === 'channel/pc-home'))
          || pages.some(title => ![...next.pages(now).values()].includes(title))) bad.lost.push(label);
        if (!done && scene !== 'back' && scene !== 'replace' && (!same(await held(plus), destBefore) || next.pages('plus:a').size)) bad.rest.push(label);
        if (!done && scene === 'replace' && await closedIn(plus) === null) bad.rest.push(label);

        const again = done ? await next.data.status() : await next.move(request), end = await held(next.place(next.data.at));
        const expected = scene === 'add' ? Object.keys(whole).length + cloud.length - 2 : Object.keys(whole).length;
        if (Object.keys(end).length !== expected || next.pages(next.data.at).size !== 1 || !done && again.move.status !== 'done') bad.retry.push(`${label} ${JSON.stringify(again.move)} ${Object.keys(end).length}/${expected} ${next.pages(next.data.at).size}`);
        await next.close();
      }
    }
  }
  t.ok('落とした場所の数（移行・追加・PC へ戻す・控えを置き換える × 届く前・返事だけを失う）', cases > 60, `${cases} か所`);
  t.ok('どこで落ちても、起動し直すと、今の保存先は 1 つで、書ける', !bad.stuck.length && !bad.split.length, [...bad.stuck, ...bad.split].join(' / '));
  t.ok('どこで落ちても、元にあった物とページが全部ある', !bad.lost.length, bad.lost.join(' / '));
  t.ok('移り切らなかった時は、行き先に書いた物が残らない', !bad.rest.length, bad.rest.join(' / '));
  t.ok('もう一度やると終わり、二重にならない', !bad.retry.length, bad.retry.slice(0, 5).join(' / '));
}

/** 失敗した時に、試験の結果へ添える */
const why = (host, state) => `${JSON.stringify(state)} ${host.state.errors.map(error => error.stack.split('\n').slice(0, 3).join(' ')).join(' / ')}`;

/** 落ちずに、通信が 1 回だけ切れた時 */
async function checkBlips(t, { filled }) {
  const bad = [];
  let cases = 0;
  for (const where of ['before', 'after']) {
    for (let at = 1; ; at++) {
      const host = await filled(), whole = await held(host.main);
      let hit = false;
      host.state.fault = (call) => { if (call !== at) return null; hit = true; return where; };
      const now = await host.move(TO_PLUS);
      if (!hit) break;
      cases++;
      const place = host.place(host.data.at), done = now.move.status === 'done';
      await host.data.catchUp();
      if (!same(await held(place), whole) || await closedIn(place) !== null || done !== (host.data.at === 'plus:a')
        || !done && (now.move.failure !== 'unreachable' || Object.keys(await held(host.place('plus:a'))).length)) bad.push(`${where} ${at} ${JSON.stringify(now.move)}`);
      await host.close();
    }
  }
  t.ok('通信が 1 回切れても、移り終えるか、元のまま使えて行き先に何も残らないかのどちらか', cases > 20 && !bad.length, `${cases} か所 ${bad.join(' / ')}`);
}

// ── 追加 ────────────────────────────────────────────────────────

async function checkAdd(t, { filled, world }) {
  const all = world(), host = await filled({ world: all }), plus = all.store('plus:a');
  const only = await filled();
  const remote = only.place('plus:a');
  await put(remote, dataset('remote'));
  only.places.provide('plus:a', null);
  t.ok('行き先を読めない間は移行も追加も聞かない', (await only.data.status()).ask === null);
  // 新規の書き込みには親 bot が必要。読み取り結果だけを記憶のみの組にする。
  only.places.provide('plus:a', { ...remote, async read(...args) {
    const page = await remote.read(...args);
    return { ...page, items: page.items.filter(row => row.kind === 'memory') };
  } });
  const again = await only.data.status();
  t.ok('読めた行き先に記憶だけがあれば追加を聞く', again.ask === 'plus' && again.left[0]?.contents.memories === 1);
  const cloud = dataset('cloud');
  await put(plus, [...cloud, item('memory', 'pc-m-other', { botId: 'cloud-bot' })]);
  const asked = await host.data.status();
  t.ok('行き先にもデータがあれば、その件数が未移行のデータに出る', asked.ask === 'plus' && asked.left.length === 1 && asked.left[0].kind === 'plus' && asked.left[0].contents.bots === 1);
  const now = await host.move({ ...TO_PLUS, kind: 'add' }), { items } = await readAll(sideOf(plus)), get = (kind, id) => items.get(`${kind}\n${id}`)?.data;
  t.ok('同じ名前の bot に番号が付き、DM の名前も揃う', get('bot', 'pc-bot').name === '助手-2' && get('bot', 'cloud-bot').name === '助手' && get('channel', 'pc-dm').name === '助手-2' && same(now.move.renamedBots, [{ from: '助手', to: '助手-2' }]), JSON.stringify(now.move));
  t.ok('一時チャットは行き先の 1 つに寄せ、それを指すルーティンと bot と、このホストのスレッドも付け替える', !get('channel', 'pc-home') && get('routine', 'pc-r').channelId === 'cloud-home' && get('bot', 'pc-bot').pulse.channelId === 'cloud-home' && same(host.state.moved.at(-1).channels, { 'pc-home': 'cloud-home' }));
  t.ok('行き先にあった物は変わらない', cloud.every(({ kind, id, data }) => hashOf(get(kind, id)) === hashOf(data)));
  t.ok('追加した分の控えは、元に戻せない', now.previous?.kind === 'this-pc' && now.previous.whole === false);

  // 同じ id が両方にある
  const source = new Map([['bot\nb', { ...item('bot', 'b', { name: '元' }), rev: 1 }], ['memory\nm1', { ...item('memory', 'm1', { botId: 'b', text: '元' }), rev: 2 }], ['memory\nm2', { ...item('memory', 'm2', { botId: 'b' }), rev: 3 }]]);
  const dest = new Map([['bot\nb', { ...item('bot', 'b', { name: '先' }), rev: 1 }], ['memory\nm1', { ...item('memory', 'm1', { botId: 'b', text: '先' }), rev: 2 }]]);
  const plan = additions({ items: source }, { items: dest });
  t.ok('同じ id は行き先の物を残し、無い物だけを足す', same(plan.items.map(({ id }) => id), ['m2']) && !plan.renamed.length);
  const many = additions({ items: new Map(['x', 'y'].map(id => [`bot\n${id}`, { ...item('bot', id, { name: 'あ'.repeat(32) }), rev: 1 }])) }, { items: new Map([['bot\nz', { ...item('bot', 'z', { name: 'あ'.repeat(32) }), rev: 1 }]]) });
  t.ok('長い名前にも、上限の中で違う番号を付ける', same(many.items.map(({ data }) => data.name), [`${'あ'.repeat(30)}-2`, `${'あ'.repeat(30)}-3`]));
}

// ── 別の人（決まり 7・8）────────────────────────────────────────────

const QUIET = state => state.move === null && !state.left.length && state.previous === null && state.ask === null && Object.values(state.current.contents).every(count => count === 0);

async function checkPeople(t, { filled, hostIn, world, space }) {
  // Pleiad の外で始めた会話
  const outside = async (host) => { const { current, left } = await host.data.status(); return `${host.data.ownsChats(OUTSIDE)} ${current.contents.sessions} ${left.length}`; };
  {
    const all = world(), host = await hostIn({ world: all, server: { id: 's', name: 'home' }, chats: [OUTSIDE] });
    const start = await outside(host);
    await host.move({ kind: 'move', from: 'current', to: 'server' });
    t.ok('誰もログインしたことが無ければ、外の会話はいつも出る', start === 'true 1 0' && await outside(host) === 'true 1 0', `${start} / ${await outside(host)}`);
    await host.login('a');
    const mine = [await outside(host)];
    await host.move(TO_PLUS);
    mine.push(await outside(host));
    await host.login('a', 'unknown');
    mine.push(await outside(host));
    await host.login('a', 'ended');
    mine.push(await outside(host));
    t.ok('この PC の持ち主には、どの保存先でも、期限切れ・契約の終わりでも出る', mine.every(now => now === 'true 1 0'), mine.join(' / '));
    await host.login(null);
    await host.data.startHere();
    t.ok('ログアウトして、この PC で始めた時も出る', await outside(host) === 'true 1 0', await outside(host));
    await host.login('b');
    t.ok('別の人には、件数にも出さない', await outside(host) === 'false 0 0', await outside(host));
    const id = host.dir;
    await host.close();
    const again = await hostIn({ world: all, dir: id, account: { uid: 'b', plan: 'active' }, chats: [OUTSIDE] });
    await again.data.refresh();
    t.ok('起動し直しても、別の人には出さない', await outside(again) === 'false 0 0', await outside(again));
    await again.login('a');
    t.ok('この PC の持ち主が戻ると、また出る', await outside(again) === 'true 1 0', await outside(again));
  }
  {
    // 何も無い PC で、契約のある人が最初にログインすると、聞かずに Plus が開く
    const host = await hostIn({ world: world() });
    await host.login('a');
    host.state.chats = [OUTSIDE];
    t.ok('最初の保存先が Plus でも、外の会話が同じ一覧に出る', host.data.at === 'plus:a' && await outside(host) === 'true 1 0', await outside(host));
    await host.login(null);
    await host.login('b');
    t.ok('そのあとの別の人には出さない', host.data.at === 'plus:b' && await outside(host) === 'false 0 0', await outside(host));
  }
  {
    // この PC の持ち主。外の会話と、印の無い画面の記録は、いつも同じ人に出す
    const answers = async (user, over) => {
      const dir = space(), all = world();
      createLedger(dir, { user });
      const file = path.join(dir, 'data-place.json'), saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      const people = Object.fromEntries((over.people ?? [user ?? '']).map(uid => [uid, { ...saved.people[user ?? ''], at: uid === user ? over.at ?? PC : PC }]));
      fs.writeFileSync(file, JSON.stringify({ ...saved, ...over.ledger, people, holds: { ...saved.holds, ...over.holds } }));
      const host = await hostIn({ world: all, dir, account: user && { uid: user, plan: 'active' } });
      return `${host.data.ownsChats(OUTSIDE)} ${host.data.screenOwner === ''}`;
    };
    const plusB = { at: 'plus:b', holds: { [PC]: { owner: 'a' }, 'plus:b': { owner: 'b' } } };
    const none = [await answers(null, {}), await answers('a', {}), await answers('a', { at: 'plus:a', holds: { [PC]: { owner: null }, 'plus:a': { owner: 'a' } } })];
    t.ok('持ち主の記録が無い台帳でも、誰もログインしていない PC と、最初からログイン中の人には出る', none.every(now => now === 'true true'), none.join(' / '));
    const old = await answers('b', plusB);
    t.ok('持ち主の記録が無くても、最初の組が別の人の物なら出さない', old === 'false false', old);
    const orders = [];
    for (const people of [['a', 'b'], ['b', 'a']]) {
      orders.push(await answers('b', { ...plusB, people, ledger: { firstOwner: 'a' } }), await answers('b', { ...plusB, people, ledger: { firstOwner: 'b' } }));
    }
    t.ok('台帳の人の並び順に左右されず、記録した持ち主に従う', orders.join() === 'false false,true true,false false,true true', orders.join());
  }
  const names = host => ['channel', 'bot', 'memory', 'heading'].flatMap(kind => host.places.of(null).list(kind));
  {
    const host = await filled();
    await host.data.decline();
    const mine = await held(host.main);
    t.ok('［この PC のまま使う］の後は、もう聞かない', (await host.data.status()).ask === null && (await host.login('a')).ask === null && host.data.at === PC);
    const out = await host.login(null);
    t.ok('元の PC の人には印の無い画面の記録を使う', host.data.screenOwner === '');
    t.ok('保存先がこの PC なら、ログアウトしても変わらない', out.current.kind === 'this-pc' && out.current.contents.bots === 1);
    const other = await host.login('b');
    const otherOwner = host.data.screenOwner;
    t.ok('別の人には画面の記録も分ける', Boolean(otherOwner));
    t.ok('別の人は印の無い会話も前の人の会話も開けない', !host.data.ownsChats() && !host.data.ownsChats(PC) && host.data.ownsChats('plus:b'));
    t.ok('別の人がログインすると、前の人のデータは件数も出ず、写しにも残らない', QUIET(other) && host.data.at === 'plus:b' && !names(host).length, JSON.stringify(other));
    await put(host.place('plus:b'), dataset('b'));
    const moved = await host.move({ kind: 'move', from: 'current', to: 'this-pc' });
    t.ok('別の人がこの PC に戻しても、前の人のデータと混ざらない', moved.move.status === 'done' && host.data.at !== PC && same(await held(host.place(host.data.at)), hashes(dataset('b'))) && same(await held(host.main), mine));
    const second = host.data.at;
    t.ok('保存先だけを替えても画面の持ち主は変わらない', host.data.screenOwner === otherOwner);
    t.ok('Plus から PC へ移した会話だけを開く', host.data.ownsChats('plus:b') && host.data.ownsChats(second) && !host.data.ownsChats());
    const back = await host.login('a');
    t.ok('最初の人が戻ると印の無い画面の記録を使う', host.data.screenOwner === '');
    t.ok('前の人には古い会話が戻る', host.data.ownsChats() && !host.data.ownsChats(second) && !host.data.ownsChats('plus:b'));
    t.ok('前の人がログインし直すと、そのまま戻る', host.data.at === PC && back.current.contents.bots === 1 && back.ask === null && !back.left.length && same(await held(host.main), mine) && names(host).every(({ id, data }) => id !== 'b-bot' && data.botId !== 'b-bot'));
  }
  {
    const host = await filled();
    await host.move(TO_PLUS);
    host.state.thread = 'plus:a';
    await host.login('a', 'ended');
    const started = await host.data.startHere();
    t.ok('本文のあるチャンネルだけを残す', started.current.contents.sessions === 1 && same(names(host).map(c => c.id), ['pc-room']));
    t.ok('契約終了後に PC で始めると本人の旧会話と Plus の会話が残る', host.data.at.startsWith('pc') && host.data.ownsChats() && host.data.ownsChats('plus:a'));
  }
  {
    const host = await filled();
    t.ok('参加時刻のない台帳は以前から参加していたものとする', host.data.chatJoinedAt(null, PC) === 0);
    await host.move(TO_PLUS);
    t.ok('移した先で古い会話を開ける', host.data.ownsChats());
    const applied = (origin, from, at) => renamedStatus([{ from, to: from === '完了' ? null : '確認', at }],
      from, T0 - 100, host.data.chatJoinedAt(null, origin));
    t.ok('移行前の改名・削除は古い会話にも当てない', !applied(PC, '調査', T0 - 1) && !applied(undefined, '完了', T0));
    t.ok('停止中の改名と削除は追いつく', applied(PC, '調査', T0 + 1)?.to === '確認' && applied(PC, '完了', T0 + 1)?.to === null);
    const out = await host.login(null);
    t.ok('ログインの画面では下書きを開かない', host.data.screenOwner === null);
    t.ok('ログアウトしても Plus の会話は PC に戻らない', !host.data.ownsChats() && !host.data.ownsChats('plus:a'));
    t.ok('保存先が Plus なら、ログアウトで、控えも件数も出さずにログインの画面になる', QUIET(out) && host.data.at === null && !names(host).length);
    const other = await host.login('b');
    t.ok('前の人の以前の保存先は、別の人に見せない', QUIET(other) && host.data.at === 'plus:b');
    await host.login(null);
    const started = await host.data.startHere();
    t.ok('［この PC に保存して始める］は空の 1 組から始まり、前の人の控えを開かない', started.current.kind === 'this-pc' && QUIET(started) && ![null, PC].includes(host.data.at));
    const loose = host.data.at;
    host.state.time = T0 + 20;
    t.ok('ログアウトして新しく始めた組に最初の人の下書きを出さない', Boolean(host.data.screenOwner));
    await put(host.place(loose), dataset('loose'));
    const asked = await host.login('a');
    t.ok('ログアウト中に作った分は、次にログインした人に追加を聞く', asked.ask === 'plus' && host.data.at === loose && asked.current.contents.bots === 1 && asked.left.some(({ kind }) => kind === 'plus'), JSON.stringify(asked));
    const later = await host.data.decline();
    t.ok('［あとで］なら Plus が開き、選んだ人の未移行のデータに残る', later.current.kind === 'plus' && same(later.left.map(({ id }) => id), [loose]) && later.left[0].stoppedBots === 1);
    const third = await host.login('b');
    t.ok('［あとで］を選んだ人の物になり、別の人には見せない', QUIET(third));
    await host.login('a');
    const added = await host.move({ kind: 'add', from: loose, to: 'plus' });
    t.ok('ログアウト中に作って追加した会話には追加前の操作を当てない',
      !applied(loose, '完了', T0 + 10) && applied(loose, '調査', T0 + 21)?.to === '確認');
    t.ok('復帰後も元からいた会話はログアウト中の操作に追いつく',
      applied(PC, '完了', T0 + 10)?.to === null && applied('plus:a', '調査', T0 + 10)?.to === '確認');
    t.ok('未移行のデータの行から追加できる', added.move.status === 'done' && !added.left.length && added.current.contents.bots === 2);
  }
  {
    // Pleiad の外で始めた会話は、開いている保存先と一緒に移る
    const all = world(), host = await filled({ world: all }), joined = () => host.data.chatJoinedAt(null, OUTSIDE);
    await host.move(TO_PLUS);
    await host.login(null);
    await host.data.startHere();
    const loose = host.data.at;
    await put(host.place(loose), dataset('loose'));
    host.state.server = { id: 's', name: 'home' };
    host.link();
    host.state.time = T0 + 20;
    await host.move({ kind: 'move', from: 'current', to: 'server' });
    const renames = at => renamedStatus([{ from: '調査', to: '確認', at }], '調査', T0 - 100, joined());
    t.ok('後から作った組と一緒に移った時も、行き先に加わる前の改名は、外の会話に当てない', loose.startsWith('pc:') && host.data.at === 'server:s' && !renames(T0 + 10) && renames(T0 + 21)?.to === '確認', `${host.data.at} ${joined() - T0}`);
  }
  {
    // 開いていない組の追加と、別の人の移行では、外の会話は動かない
    const all = world(), host = await filled({ world: all }), joined = () => host.data.chatJoinedAt(null, OUTSIDE);
    await put(all.store('plus:a'), [item('bot', 'there')]);
    await host.data.refresh();
    host.state.time = T0 + 10;
    await host.data.decline();
    host.state.time = T0 + 20;
    const added = await host.move({ kind: 'add', from: PC, to: 'plus' });
    const mine = joined();
    await host.login('b');
    await put(host.place('plus:b'), dataset('b'));
    const other = await host.move({ kind: 'move', from: 'current', to: 'this-pc' });
    t.ok('開いていない組を追加しても、別の人が移しても、外の会話の加わった時刻は変わらない', added.move.status === 'done' && other.move.status === 'done' && mine === T0 + 10 && joined() === mine, `${mine - T0} ${joined() - T0}`);
  }
  {
    const dir = space();
    createLedger(dir, { user: 'a' });
    const file = path.join(dir, 'data-place.json'), saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...saved, chatJoined: { [PC]: T0 } }));
    const host = await hostIn({ world: world(), dir, account: A });
    t.ok('外の会話の時刻が無い前の台帳では、最初の組が移った時刻を使う', host.data.chatJoinedAt(null, OUTSIDE) === T0 && host.data.chatJoinedAt(null, 'plus:a') === 0);
  }
  {
    const host = await hostIn({ world: world() });
    await put(host.main, dataset('pc'));
    const offline = await host.login('c', 'none');
    t.ok('個人の契約が無ければ、何も聞かずにこの PC のまま使い、使った人の物になる', offline.ask === null && offline.current.contents.bots === 1 && QUIET(await host.login('d', 'none')));
    const back = await host.login('c');
    t.ok('後から契約した人には、その時に聞く', back.ask === 'plus' && host.data.at === PC, why(host, back));
  }
  {
    const host = await filled();
    host.state.down.add('plus:a');
    host.places.provide('plus:a', null);
    const refused = await host.move({ kind: 'add', from: 'pc:other', to: 'this-pc' }).then(() => null, error => error.code);
    t.ok('知らない・別の人の id を渡しても、断るだけで何も言わない', refused === 'INVALID');
  }
}

// ── 2 台 ────────────────────────────────────────────────────────

async function checkTwoHosts(t, { filled, hostIn, world }) {
  const pair = async () => {
    const all = world(), server = { id: 's', name: 'home' };
    const one = await filled({ world: all, id: 'h1' });
    await one.move(TO_PLUS);
    const two = await hostIn({ world: all, id: 'h2', account: A, first: { user: 'a' } });
    await two.data.refresh();
    for (const host of [one, two]) { host.state.server = server; host.link(); await host.data.refresh(); }
    return { all, one, two, whole: await held(all.store('plus:a')) };
  };
  {
    const { all, one, two, whole } = await pair();
    t.ok('データの無い 2 台目は、何も聞かずに同じ保存先を開く', two.data.at === 'plus:a' && (await two.data.status()).current.contents.bots === 1);
    const request = { kind: 'move', from: 'current', to: 'server' };
    const results = await Promise.all([one, two].map(host => host.move(request)));
    const done = results.filter(({ move }) => move?.status === 'done'), behind = results.filter(({ move }) => move?.startedOn);
    await one.data.catchUp();
    await two.data.catchUp();
    t.ok('2 台が同時に始めても、進むのは 1 つだけ', done.length === 1 && same(await held(all.store('server:s')), whole) && all.pages('server:s').pages.size === 1, JSON.stringify(results.map(({ move }) => move)));
    t.ok('負けた方は「移行しています」か、終わった先を開いている', behind.length + results.filter(({ move }) => move === null).length === 1);
    t.ok('終わると、2 台とも同じ保存先を開く', one.data.at === 'server:s' && two.data.at === 'server:s');
  }
  {
    const { all, two } = await pair();
    await putClosed(sideOf(all.store('plus:a')), 0, { at: T0, by: 'h1', to: null, token: 'back', kind: 'move', toward: 'this-pc' });
    await two.data.refresh();
    const { move } = await two.data.status();
    t.ok('別の PC に戻す先は見ている PC ではなく始めた PC', move?.to.kind === 'pc' && move.to.name === 'PC h1', JSON.stringify(move));
  }
  {
    const { all, one, two, whole } = await pair(), plus = all.store('plus:a');
    let dead = false;
    one.state.fault = (_call, what) => { if (dead) return 'before'; if (what !== 'server:s write') return null; dead = true; return 'after'; };
    await one.data.start({ kind: 'move', from: 'current', to: 'server' });
    await one.close();
    const seen = async () => { for (let tries = 0; tries < 500; tries++) { const now = await two.data.status(); if (now.move) return now; await new Promise(resolve => setTimeout(resolve, 5)); } return two.data.status(); };
    const waiting = await seen();
    t.ok('始めたホストが戻らない間、ほかの端末には始めた PC の名前が出る', waiting.move?.status === 'running' && waiting.move.startedOn === 'PC h1' && waiting.move.to.kind === 'server');
    t.ok('始めた PC が選んだサーバーの名前を伝える', waiting.move?.to.name === 'home');
    const freed = await two.data.cancelMove();
    await put(plus, [item('heading', '続き')]);
    t.ok('「移行をやめる」で、また書ける', await closedIn(plus) === null && freed.current.kind === 'plus');
    const back = await hostIn({ world: all, dir: one.dir, id: 'h1', account: A, server: { id: 's', name: 'home' } });
    await back.data.catchUp();
    t.ok('戻ってきたホストは元の保存先のままで、行き先に書いた分を片付ける', back.data.at === 'plus:a' && !Object.keys(await held(all.store('server:s'))).length && Object.keys(await held(plus)).length === Object.keys(whole).length + 1);
  }
  {
    const { all, one, two } = await pair(), plus = all.store('plus:a');
    // 決まる直前に、ほかの端末が「移行をやめる」をした
    one.state.beforeWrite = async (hold, items) => { if (hold === 'plus:a' && items[0].data?.to) { one.state.beforeWrite = null; await two.data.cancelMove(); await put(plus, [item('heading', '割り込み')]); } };
    const failed = await one.move({ kind: 'move', from: 'current', to: 'server' });
    t.ok('やめた後では決まらず、やめた後の書き込みも残る', failed.move.status === 'failed' && one.data.at === 'plus:a' && await closedIn(plus) === null && Boolean((await held(plus))['heading/割り込み']) && !Object.keys(await held(all.store('server:s'))).length);
  }
  {
    const { all, one, two, whole } = await pair(), plus = all.store('plus:a');
    // 写している間に、ほかの端末が「移行をやめる」をして、別の移行を始めた
    one.state.beforeWrite = async (hold) => {
      if (hold !== 'server:s') return;
      one.state.beforeWrite = null;
      await two.data.cancelMove();
      await putClosed(sideOf(plus), 0, { at: T0, by: 'h2', to: null, token: 'other', kind: 'move', toward: 'this-pc' });
    };
    const failed = await one.move({ kind: 'move', from: 'current', to: 'server' }), mark = await closedIn(plus);
    t.ok('やめた後に始まった別の移行の印を、自分の物と取り違えない', failed.move.status === 'failed' && one.data.at === 'plus:a' && mark.by === 'h2' && mark.to === null
      && same(await held(plus), whole) && !Object.keys(await held(all.store('server:s'))).length, JSON.stringify(mark));
  }
  {
    const { all, one, two } = await pair();
    const home = await one.move({ kind: 'move', from: 'current', to: 'this-pc' });
    await two.data.catchUp();
    const other = await two.data.status();
    t.ok('1 台が自分の PC に戻すと、ほかの PC は空の自分の保存先になり、前の一覧を出し続けない', home.current.kind === 'this-pc' && other.current.kind === 'this-pc' && QUIET(other) && await closedIn(two.place(two.data.at)) === null && (await closedIn(all.store('plus:a'))).to === `${one.data.at}@h1`, why(two, other));
  }
}

// ── ほかの PC が移した時の、この PC のチャット ────────────────────────────────────

async function checkFollowedChats(t, { filled, hostIn, world, space }) {
  const S = { id: 's', name: 'home' };
  /** 2 台とも Plus を使っている。two のチャットは、最初の版の物と Plus で作った物 */
  const pair = async ({ dir = space() } = {}) => {
    const all = world(), one = await filled({ world: all, id: 'h1' });
    await one.move(TO_PLUS);
    const two = await hostIn({ world: all, dir, id: 'h2', account: A, first: { user: 'a' } });
    await two.data.refresh();
    two.state.chats = [PC, 'plus:a'];
    return { all, one, two };
  };
  const sees = async host => (await host.data.status()).current.contents.sessions;
  const connect = async (host) => { host.state.server = S; host.state.down.clear(); host.link(); await host.data.refresh(); };
  const toServer = async (one) => { await connect(one); return one.move({ kind: 'move', from: 'current', to: 'server' }); };
  const toPc = one => one.move({ kind: 'move', from: 'current', to: 'this-pc' });
  {
    const { one, two } = await pair();
    await toPc(one);
    await two.data.catchUp();
    const now = await two.data.status(), at = two.data.at;
    t.ok('ほかの PC が自分の PC に戻しても、この PC で作ったチャットは残って見える', now.current.kind === 'this-pc' && now.current.contents.sessions === 2 && now.current.contents.channels === 0, why(two, now));
    two.state.chats = [...two.state.chats, at];
    await connect(two);
    const asked = await two.data.status();
    t.ok('その後この PC で作ったチャットがあれば、動かさずに聞く', two.data.at === at && asked.ask === 'server' && asked.current.contents.sessions === 3, why(two, asked));
    await two.move({ kind: 'add', from: 'current', to: 'server' });
    t.ok('追加すると、3 つとも付いていく', two.data.at === 'server:s' && await sees(two) === 3);
  }
  {
    const { one, two } = await pair();
    await toServer(one);
    await two.data.catchUp();
    t.ok('この PC が使っていないサーバーへ移った時も、チャットは残って見える', (await two.data.status()).current.kind === 'this-pc' && await sees(two) === 2);
    await connect(two);
    t.ok('そのサーバーにつなぐと、聞かずに開き、チャットも付いていく', two.data.at === 'server:s' && await sees(two) === 2, why(two, await two.data.status()));
  }
  {
    // 自分の移行を済ませた PC（サーバーのことも、もう聞かない）。行き先の方に寄せた一時チャットは、開く前に付け替える
    const all = world(), one = await filled({ world: all, id: 'h1' });
    await one.move(TO_PLUS);
    const two = await hostIn({ world: all, id: 'h2', account: A, first: { user: 'a' } });
    await put(two.main, [item('bot', 'x')]);
    await two.data.refresh();
    await two.move({ kind: 'add', from: 'current', to: 'plus' });
    two.state.chats = ['plus:a'];
    await put(all.store('server:s'), [item('channel', 'server-home', { home: true, name: 'home' })]);
    await toServer(one);
    two.state.moved = [];
    await two.data.catchUp();
    t.ok('まだ開けなくても、寄せた先のチャンネルにスレッドを付け替える', two.data.at.startsWith('pc:') && two.state.moved.some(({ channels }) => channels['pc-home'] === 'server-home'), JSON.stringify(two.state.moved));
    await connect(two);
    t.ok('前に別の移行を済ませた PC でも、つなぐとサーバーを開き、チャットも付いていく', two.data.at === 'server:s' && await sees(two) === 1, why(two, await two.data.status()));

    // サーバーから 1 台の PC へ、そこから次のサーバーへ
    await toPc(one);
    await two.data.catchUp();
    await two.data.refresh();
    t.ok('中身の移ったサーバーは、つながっていても開き直さない', two.data.at.startsWith('pc:') && (await two.data.status()).ask === null, why(two, await two.data.status()));
    const next = { id: 'next', name: 'office' };
    for (const host of [one, two]) { host.state.server = next; host.link(); }
    await one.data.refresh();
    await one.move({ kind: 'move', from: 'current', to: 'server' });
    await two.data.refresh();
    t.ok('次のサーバーにつなぐと、それを開く', two.data.at === 'server:next' && await sees(two) === 1, why(two, await two.data.status()));
  }
  {
    // ログアウト中のサーバーから、Plus へ
    const all = world(), one = await filled({ world: all, id: 'h1', account: null, first: {}, server: S });
    await one.data.refresh();
    await one.move({ kind: 'move', from: 'current', to: 'server' });
    const two = await hostIn({ world: all, id: 'h2', server: S });
    await two.data.refresh();
    two.state.chats = [PC, 'server:s'];
    await one.login('a');
    await one.move(TO_PLUS);
    await two.data.catchUp();
    t.ok('ログインしていない PC では、移り先の Plus を開けないので、この PC に残る', (await two.data.status()).current.kind === 'this-pc' && await sees(two) === 2);
    await two.login('a');
    t.ok('ログインすると Plus が開き、チャットも付いていく', two.data.at === 'plus:a' && await sees(two) === 2, why(two, await two.data.status()));
  }

  // 行き先は分かっていて、まだ用意ができていない
  for (const [what, before] of [
    ['起動の途中（ログインを読む前）', () => {}],
    ['ログインの期限切れ', async (host) => { host.state.account = { uid: 'a', plan: 'unknown' }; await host.data.refresh(); }],
  ]) {
    const all = world(), dir = space(), one = await hostIn({ world: all, id: 'h1', account: { uid: 'a', plan: 'none' }, server: S, first: { user: 'a' } }), two = await hostIn({ world: all, dir, id: 'h2', account: A, server: S, first: { user: 'a' } });
    await put(two.main, [item('bot', 'x')]);
    await two.data.refresh();
    await two.move({ kind: 'move', from: 'current', to: 'server' });
    await two.close();
    await one.data.refresh();
    await one.login('a');
    await one.move(TO_PLUS);
    const back = await hostIn({ world: all, dir, id: 'h2', server: S, chats: ['server:s'], down: ['plus:a'] });
    await back.data.catchUp();
    await before(back);
    await back.data.catchUp();
    const waiting = await back.data.status(), saved = JSON.parse(fs.readFileSync(path.join(dir, 'data-place.json'), 'utf8'));
    t.ok(`${what}: 移り先を開けるようになるまで、替えずに待つ`, back.data.at === 'server:s' && waiting.current.contents.sessions === 1 && !Object.keys(saved.holds).some(hold => hold.startsWith('pc:')), why(back, waiting));
    back.state.account = A;
    back.state.down.clear();
    back.link();
    await back.data.refresh();
    t.ok(`${what}: 開けるようになると付いていき、チャットも見える`, back.data.at === 'plus:a' && await sees(back) === 1, why(back, await back.data.status()));
  }
  {
    const { one, two } = await pair();
    two.state.usesServer = 's';
    await toServer(one);
    await two.data.catchUp();
    t.ok('使っているサーバーにつながらない間は、替えずに待つ', two.data.at === 'plus:a' && await sees(two) === 2);
    await connect(two);
    t.ok('サーバーにつながると付いていき、チャットも見える', two.data.at === 'server:s' && await sees(two) === 2, why(two, await two.data.status()));
  }

  // 付いていく途中で落ちる
  const lost = [];
  let cases = 0;
  for (const to of [toPc, toServer]) for (const where of ['before', 'after']) for (let at = 1; ; at++) {
    const dir = space(), { all, one, two } = await pair({ dir });
    await to(one);
    let dead = false;
    two.state.calls = 0;
    two.state.fault = (call) => { if (dead) return 'before'; if (call !== at) return null; dead = true; return where; };
    if (to === toServer) await connect(two); else await two.data.catchUp();
    const { chats } = two.state;
    await two.close();
    if (!dead) break;
    cases++;
    const back = await hostIn({ world: all, dir, id: 'h2', account: A, server: to === toServer ? S : null, chats });
    if (await sees(back) !== 2) lost.push(`${to.name} ${where} ${at} 起動`);
    await back.data.catchUp();
    await back.data.refresh();
    if (await sees(back) !== 2 || await closedIn(back.place(back.data.at)) !== null) lost.push(`${to.name} ${where} ${at} 片付け`);
    await back.close();
    await one.close();
  }
  t.ok('付いていく途中のどこで落ちても、この PC のチャットはいつも今の保存先にある', cases > 4 && !lost.length, `${cases} か所 ${lost.join(' / ')}`);
}

// ── 直後に聞く窓 ───────────────────────────────────────────────────

async function checkOnboarding(t, { filled, hostIn, world }) {
  {
    const all = world(), host = await hostIn({ world: all, account: A, first: { user: 'a', split: 'check' } });
    await put(all.store('plus:a'), dataset('cloud'));
    await host.data.refresh();
    const now = await host.data.status();
    t.ok('Plus だけに物がある人は、聞かずに Plus を開く', host.data.at === 'plus:a' && now.current.kind === 'plus' && now.ask === null && now.split === null && now.current.contents.bots === 1, why(host, now));
  }
  {
    const all = world(), host = await filled({ world: all });
    await put(all.store('plus:a'), dataset('cloud'));
    const later = await host.data.decline();
    t.ok('2 台目の PC は、［あとで］でも Plus が開き、この PC の分は未移行のデータに残る', later.current.kind === 'plus' && later.ask === null && same(later.left.map(({ id }) => id), [PC]));
  }
  {
    const all = world(), host = await hostIn({ world: all, account: A, first: { user: 'a', split: 'plus' } });
    await put(host.main, dataset('pc'));
    await put(all.store('plus:a'), dataset('cloud'));
    const first = await host.data.status(), later = await host.data.decline();
    t.ok('前からの利用者には、1 つにまとめるかを聞く。［あとで］の間は、この PC が保存先のまま', first.ask === 'plus' && first.split === 'plus' && later.ask === null && later.split === 'plus' && later.current.kind === 'this-pc' && later.left[0].kind === 'plus');
    const merged = await host.move({ kind: 'merge', from: 'current', to: 'plus' });
    t.ok('まとめると、分かれている印も消える', merged.move.status === 'done' && merged.split === null && merged.current.kind === 'plus' && merged.current.contents.bots === 2 && !merged.left.length);
  }
}

// ── 自分のサーバー ──────────────────────────────────────────────────

async function checkServer(t, { filled, world }) {
  {
    const cloud = world(), local = await filled({ world: cloud, account: null, first: {}, server: { id: 's', name: 'home' } });
    await local.data.refresh();
    await local.move({ kind: 'move', from: 'current', to: 'server' });
    await local.data.closeMove();
    await put(cloud.store('plus:a'), dataset('other'));
    const question = await local.login('a');
    const kept = await local.data.decline();
    t.ok('自分のサーバーのまま使うと答えれば、追加先の Plus に替わらない',
      question.ask === 'plus' && question.left.some(row => row.kind === 'plus') && kept.current.id === 'server:s' && kept.ask === null);
  }
  const old = await filled({ account: null, first: { split: 'check' }, server: { id: 's', name: 'home' } });
  await old.data.refresh();
  const before = await old.data.status();
  t.ok('前からの利用者のサーバーは、端末の名簿と照らす', before.checkServer && before.serverId === 'server:s');
  await old.data.decline({ merge: true });
  t.ok('サーバーへまとめるのを後にしても PC を開く', old.data.at === PC && (await old.data.status()).split === 'server');
  const all = world(), host = await filled({ world: all, account: null, first: {}, server: { id: 'old', name: 'home' } });
  await host.data.refresh();
  const asked = await host.data.status();
  t.ok('サーバーへの接続の直後も、同じように聞く', asked.ask === 'server');
  const moved = await host.move({ kind: 'move', from: 'current', to: 'server' }), whole = await held(all.store('server:old'));
  t.ok('ログインしていなくても、サーバーへ移せる', moved.move.status === 'done' && moved.current.name === 'home');
  await host.places.of(null).write(mirror => [mirror.change('heading', '最後', SAMPLES.heading)]);
  host.places.provide('server:old', null);
  host.state.down.add('server:old');
  const down = await host.data.status();
  t.ok('サーバーにつながらない間も、写しから件数が出る', down.current.link === 'down' && down.current.contents.bots === 1 && down.restore === null);
  host.state.server = { id: 'new', name: 'home' };
  host.link();
  await host.data.refresh();
  const empty = await host.data.status();
  t.ok('空の新しいサーバーにつなぐと、自動では作らず、写しから戻せる件数を出す', empty.restore?.bots === 1 && empty.restore.pages === 0 && host.data.at === 'server:old' && !Object.keys(await held(all.store('server:new'))).length);
  const restored = await host.move({ kind: 'restore', from: 'current', to: 'server' });
  t.ok('写しから戻すと、ページ以外の全部が新しいサーバーに入る', restored.move.status === 'done' && host.data.at === 'server:new' && Object.keys(await held(all.store('server:new'))).length === Object.keys(whole).length + 1 && restored.restore === null, JSON.stringify(restored.move));
}

// ── 失敗 ────────────────────────────────────────────────────────

async function checkFailures(t, { filled }) {
  {
    const host = await filled(), whole = await held(host.main);
    host.state.down.add('plus:a');
    const failed = await host.move(TO_PLUS);
    t.ok('行き先につながらなければ、元に触らずに終わる', failed.move.status === 'failed' && failed.move.failure === 'unreachable' && failed.current.kind === 'this-pc' && await closedIn(host.main) === null && same(await held(host.main), whole));
    host.state.down.clear();
    await host.data.retry();
    t.ok('［もう一度］で終わる', (await host.done()).move.status === 'done' && host.data.at === 'plus:a');
    t.ok('結果の窓を閉じると、移行は出なくなる', (await host.data.closeMove()).move === null);
  }
  for (const [code, label, failure] of [['FULL', '行き先の上限を超える時', 'full'], ['NO_STORAGE', 'サーバーが古い時', 'other']]) {
    const host = await filled(), whole = await held(host.main);
    const real = host.places.placeOf('plus:a');
    host.places.provide('plus:a', { ...real, ...(code === 'FULL' ? {} : { read: async () => { throw new ItemError(code); } }), write: async () => { throw new ItemError(code); } });
    const failed = await host.move(TO_PLUS);
    t.ok(`${label}は、元のまま書ける`, failed.move.failure === failure && await closedIn(host.main) === null && same(await held(host.main), whole), failed.move.failure);
  }
  {
    // この PC には合計の上限が無い。1 回で送れる大きさ（64 MB）を超える量は、送らずに断る
    const host = await filled(), text = 'x'.repeat(200_000);
    const added = await put(host.main, Array.from({ length: 340 }, (_, n) => item('memory', `big-${n}`, { botId: 'pc-bot', text }))).then(() => 'ok', error => error.code);
    t.ok('この PC の保存には、合計の上限を掛けない', added === 'ok', added);
    let sent = 0;
    host.state.beforeWrite = (hold, items) => { if (hold === 'plus:a') sent += items.length; };
    const failed = await host.move(TO_PLUS);
    t.ok('行き先に入りきらない量は、行き先へ書かずに「入りきらない」で断り、この PC のまま使える', failed.move.failure === 'full' && sent === 0 && host.data.at === PC && await closedIn(host.main) === null, `${failed.move.failure} ${sent}`);
  }
  {
    // 行き先が、書いた物を 1 件だけ変えて返す・1 件だけ落とす
    for (const spoil of ['change', 'drop']) {
      const host = await filled(), whole = await held(host.main), real = host.places.placeOf('plus:a');
      const touched = page => ({ ...page, items: page.items?.flatMap(found => (found.id !== 'pc-m' || found.kind !== 'memory' ? [found] : spoil === 'drop' ? [] : [{ ...found, data: { ...found.data, text: '違う' } }])) });
      host.places.provide('plus:a', { ...real, read: async (...args) => touched(await real.read(...args)) });
      const failed = await host.move(TO_PLUS);
      t.ok(`読み戻した${spoil === 'drop' ? '件数' : '中身'}が合わなければ、元のままにする`, failed.move.status === 'failed' && host.data.at === PC && await closedIn(host.main) === null && same(await held(host.main), whole)
        && host.state.errors.some(error => error.message === 'MISMATCH: 1/11'), host.state.errors.map(error => error.message).join(' / '));
    }
  }
  {
    const host = await filled();
    host.state.beforeWrite = async (hold, items) => { if (hold === 'plus:a' && items.length > 1) { host.state.beforeWrite = null; host.pages(PC).set('page-2', '移行中に足した'); } };
    const pagesOf = host.pages(PC);
    let exports = 0;
    host.state.fault = (_call, what) => { if (what === 'pc export' && ++exports === 2) pagesOf.set('page-3', '写した後に足した'); return null; };
    const failed = await host.move(TO_PLUS);
    t.ok('写した後にページが変わったら、決めずに元のままにする', failed.move.status === 'failed' && host.data.at === PC && pagesOf.size === 3 && !host.pages('plus:a').size);
    host.state.fault = null;
    await host.data.retry();
    t.ok('もう一度やると、変わったページも入る', (await host.done()).move.status === 'done' && host.pages('plus:a').size === 3);
  }
  {
    const host = await filled(), all = host.state.errors;
    host.state.down.add('plus:a');
    await host.move(TO_PLUS);
    t.ok('失敗の文に、題・名前・中身が入らない', all.length > 0 && !all.some(error => /部屋|助手|覚えた|進行中|議事録/.test(`${error.message} ${JSON.stringify(error)}`)));
  }
}

// ── ページ（本物の置き場）──────────────────────────────────────────────

const base64 = text => Buffer.from(text).toString('base64');
const paragraph = (text, blockId) => ({ type: 'insert', block: { type: 'paragraph', ...(blockId && { attrs: { blockId } }), content: [{ type: 'text', text }] } });
const edit = (store, id, edits) => store.editBlocks({ id, ifRevision: store.getPage({ id }).revision, edits });

/** 親子・表・行・添付・コメント・互いを指す 2 つの表 */
function fillPages(store) {
  const text = randomUUID(), file = randomUUID(), forth = randomUUID(), back = randomUUID(), said = randomUUID();
  const top = store.createPage({ title: '親' }), child = store.createPage({ title: '子', parentId: top.id });
  edit(store, child.id, [paragraph('本文の文字', said)]);
  const one = store.addAttachment({ pageId: child.id, name: 'a.txt', mediaType: 'text/plain', bytes: base64('添付') });
  // 持ち主のページからは消えて、ほかの 2 つのページが指している添付
  const shared = store.addAttachment({ pageId: child.id, name: 'b.txt', mediaType: 'text/plain', bytes: base64('共有') });
  const show = ({ id, name }) => ({ type: 'insert', block: { type: 'file', attrs: { attachmentId: id, name } } });
  edit(store, child.id, [show(one)]);
  const other = store.createPage({ title: 'ほかのページ' });
  edit(store, top.id, [show(shared)]);
  edit(store, other.id, [show(shared)]);
  store.createDatabase({ title: '中の表', parentId: top.id, inline: true });
  const { database: a } = store.createDatabase({ title: '表 A', properties: [{ id: text, name: '欄', kind: 'text' }, { id: file, name: '添付', kind: 'file' }] });
  const { database: b } = store.createDatabase({ title: '表 B', properties: [{ id: back, name: 'A へ', kind: 'relation', databaseId: a.id, multiple: true }] });
  const now = store.getDatabase({ id: a.id });
  store.saveDatabase({ id: a.id, ifRevision: now.revision, views: now.views, properties: [...now.properties, { id: forth, name: 'B へ', kind: 'relation', databaseId: b.id, multiple: true }] });
  const inB = store.createRow({ databaseId: b.id, title: '行 B' }), inA = store.createRow({ databaseId: a.id, title: '行 A', cells: { [text]: '値', [forth]: [inB.id] } });
  const held = store.addAttachment({ pageId: inA.id, name: 'c.txt', mediaType: 'text/plain', bytes: base64('行の添付') });
  store.updateRow({ id: inA.id, cells: { [file]: [held.id] }, ifVersion: store.getRow({ id: inA.id }).version });
  store.updateRow({ id: inB.id, cells: { [back]: [inA.id] }, ifVersion: store.getRow({ id: inB.id }).version });
  const thread = store.addComment({ pageId: child.id, author: '自分', body: '文字へのコメント', range: { start: { blockId: said, leaf: 0, offset: 0 }, end: { blockId: said, leaf: 0, offset: 2 } } });
  store.addComment({ pageId: child.id, author: 'bot', body: '返事', threadId: thread.id });
  store.resolveComment({ pageId: child.id, id: thread.id, resolved: true });
  store.addComment({ pageId: inA.id, author: '自分', body: '行へのコメント' });
  return { child: child.id };
}

async function checkPages(t, space) {
  const dirs = [space(), space(), space()];
  for (const dir of dirs) await ensureDataSchema(dir);
  const stores = dirs.map(dir => openWorkspaceStore(dir)), [a, b, c] = stores;
  const pagesIn = store => storePages(async (operation, input) => store[operation](input));
  const cloud = await startFakePlus(), fake = installFakePlusWorkspace(cloud), pinned = fake.open();   // 開いたままにして、要求のたびに DB を開き直さない
  try {
    const { child } = fillPages(a), from = pagesIn(a), to = pagesIn(b), bundle = await from.export(), requestId = randomUUID();
    const pageIds = await to.import(bundle, requestId), rootIds = rootIdsOf(bundle.pages).map(id => pageIds[id]);
    const copied = bundleHash(await to.export(rootIds));
    t.ok('本物のページは、id が替わっても、件数と中身の要約値が合う', copied === bundleHash(bundle, pageIds) && await from.count() === 6 && await to.count() === 6, `${await from.count()} / ${await to.count()}`);
    t.ok('入れた先の id は、頼みと元の id から決まる', rootIds.length === 4 && rootIdsOf(bundle.pages).every(id => pageIds[id] === importedId(requestId, id)));
    await to.import(bundle, requestId);
    t.ok('同じ頼みでは 1 回だけ入る', (await to.roots()).length === 4);
    edit(b, pageIds[child], [paragraph('1 字')]);
    t.ok('本文が 1 か所違えば、要約値が違う', bundleHash(await to.export(rootIds)) !== copied);
    b.createPage({ title: '元からあったページ' });
    await to.remove(rootIds);
    await to.remove(rootIds);
    t.ok('入れた分だけを外せる。互いを指す表も一緒に外れ、ゴミ箱から戻せる', await to.count() === 1 && b.listTrash().length === 1);
    await from.erase(await from.roots());
    t.ok('消す方は、ゴミ箱にも残さない', await from.count() === 0 && !a.listTrash().length);

    // Plus。1 件ずつの操作で書く
    const calls = { n: 0, dieAt: Infinity };
    const relay = createPlusWorkspacePages({ session: { status: async () => ({ signedIn: true, uid: 'user-1', email: 'user@example.com' }), client: createPlusClient({ config: { apiBase: cloud.url }, getIdToken: async () => 'id-token' }) } });
    const plus = plusPages(async (operation, input) => {
      if (++calls.n >= calls.dieAt) throw new TypeError('fetch failed');
      const result = await relay.run(operation, input);
      // 済んだが、返事を失う
      if (calls.n + 1 === calls.dieAt && calls.lost) throw new TypeError('fetch failed');
      return result;
    });
    await relay.run('createPage', { title: '元からあったページ' });
    const [kept] = await plus.roots(), ids = await plus.import(bundle, requestId), there = await plus.export(rootIdsOf(bundle.pages).map(id => ids[id]));
    const total = calls.n;
    t.ok('Plus へ入れると、ページ・行・添付・コメントの件数が元と同じ', await plus.count() === 7 && ['pages', 'databases', 'rows', 'attachments', 'comments'].every(kind => there[kind].length === bundle[kind].length),
      ['pages', 'databases', 'rows', 'attachments', 'comments'].map(kind => `${there[kind].length}/${bundle[kind].length}`).join(' '));
    t.ok('コメントの返事・解決・指した文字も移る', there.comments.filter(({ threadId }) => threadId).length === 1 && there.comments.some(({ body, resolvedAt, range }) => body === '文字へのコメント' && resolvedAt && range));
    const home = pagesIn(c), again = await home.import(there, randomUUID());
    t.ok('Plus から戻しても、中身が合う', bundleHash(await home.export(), {}) === bundleHash(there, again) && c.listPages({ all: true }).some(({ title }) => title === '表 B'));
    await plus.erase(Object.values(rootIdsOf(bundle.pages).map(id => ids[id])));
    t.ok('Plus からも、入れた分だけを消せる', same(await plus.roots(), [kept]) && await plus.count() === 1);

    const bad = [];
    let cases = 0;
    for (const lost of [false, true]) {
      for (let dieAt = 2; dieAt < total; dieAt += 11) {
        const attempt = randomUUID();
        Object.assign(calls, { n: 0, dieAt, lost });
        const failed = await plus.import(bundle, attempt).then(() => false, () => true);
        Object.assign(calls, { dieAt: Infinity });
        await plus.remove(rootIdsOf(bundle.pages).map(id => importedId(attempt, id)));
        if (failed) cases++;
        if (!same(await plus.roots(), [kept])) bad.push(`${lost} ${dieAt}`);
        if (!failed) break;
      }
    }
    t.ok('Plus へ書く途中のどこで切れても、入れた分だけを名指しして外せる', cases > 10 && !bad.length, `${cases} か所 ${bad.join(' / ')}`);
  } finally {
    for (const store of [...stores, pinned]) store.close();
    fake.close();
    await cloud.close();
  }
}

// ── 移行の前のページのリンク ────────────────────────────────────────

/** ページを本物のストアで持つ保存先。pc:<id> は移行のたびに増えるので、作った器を写して足す */
async function realPages(space) {
  const template = space(), made = new Map();
  await ensureDataSchema(template);
  const of = (key) => {
    if (!made.has(key)) {
      const dir = space();
      fs.cpSync(template, dir, { recursive: true });
      made.set(key, openWorkspaceStore(dir));
    }
    return made.get(key);
  };
  return { of, port: key => storePages(async (operation, input) => of(key)[operation](input)), close() { for (const store of made.values()) store.close(); } };
}

/** 画面の POST /workspace-data/<operation> */
async function post(handle, operation, body) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]);
  req.method = 'POST';
  req.headers = { 'content-type': 'application/json' };
  let status, text = '';
  await handle(req, { writeHead(code) { status = code; }, end(value) { text = value ?? ''; }, setHeader() {} }, `/workspace-data/${operation}`);
  return { status, body: text ? JSON.parse(text) : null };
}

async function checkOldLinks(t, { space, filled, hostIn, world }) {
  const real = await realPages(space);
  const server = { id: 's', name: 'home' };
  const all = { ...world(), pages: key => ({ pages: new Map(), port: real.port(key) }) };
  try {
    const host = await filled({ world: all, server });
    await host.data.refresh();
    const mine = () => real.of(`h/${host.data.at}`);
    const top = mine().createPage({ title: '親' }), child = mine().createPage({ title: '子', parentId: top.id });
    const table = mine().createDatabase({ title: '表' }).database;
    let calls = 0, down = false;
    const serverClient = { run: async (operation, input) => {
      calls++;
      if (down) throw Object.assign(new WorkspaceError('UNAVAILABLE', 'offline'), { status: 503 });
      return real.of('server:s')[operation](input);
    } };
    const local = () => Object.create(mine(), { close: { value() {} } });
    const ownPages = () => (host.data.at === 'server:s' ? serverClient : null);
    const movedPageIds = id => host.data.movedPageIds(id);
    const http = makeWorkspaceDataHttp(host.dir, { authorize: () => true, local, ownPages, movedPageIds });
    const workspace = createWorkspaceOperations({ dataDir: host.dir, session: { status: async () => ({ signedIn: false }) },
      workspaceOf: async () => 'personal', local, ownPages, placeStatus: () => ({ current: host.data.current }), movedPageIds });
    const ai = async (op, input) => (await registry.invoke({ by: 'agent', via: 'mcp', sessionId: 'own' }, op, input, { workspace, modeOf: async () => ({ scope: 'workspace', autonomy: 'ask' }) })).result;
    const place = () => (host.data.at === 'server:s' ? 'server' : 'pc');
    const open = async (id) => { const { status, body } = await post(http, 'getPage', { id, place: place() }); return status === 200 ? body : status; };

    await host.move({ kind: 'move', from: 'current', to: 'server' });
    const mid = { top: (await open(top.id)).id, child: (await open(child.id)).id };
    t.ok('この PC から自分のサーバーへ移した後、前のリンクは今の id のページとして開く', mid.top !== undefined && mid.top !== top.id && (await open(top.id)).title === '親' && (await open(child.id)).parentId === mid.top, JSON.stringify(mid));

    await host.move({ kind: 'move', from: 'current', to: 'this-pc' });
    const now = await open(top.id), between = await open(mid.top);
    t.ok('2 回移した後、最初のリンクも途中のリンクも、同じ今のページを開く', now.title === '親' && between.id === now.id && now.id !== mid.top, JSON.stringify([now.id, between.id]));
    t.ok('下のページのリンクも、今の親の下のページを開く', (await open(child.id)).parentId === now.id && (await open(mid.child)).title === '子');
    const db = await open(table.id);
    t.ok('データベースのリンクも開く', db.kind === 'database' && db.title === '表' && db.id !== table.id);

    const got = await ai('workspace.get', { action: { operation: 'getPage', id: top.id } });
    const read = await ai('workspace.readPage', { pageId: mid.top });
    const rows = await ai('workspace.queryDatabase', { databaseId: table.id });
    t.ok('AI の道具（get・readPage・queryDatabase）も、前の id で今のページを読む', got.id === now.id && read.pageId === now.id && Array.isArray(rows.rows), JSON.stringify([got, read, rows]).slice(0, 300));

    // ほんとうに消したページ
    mine().deletePage({ id: now.id, ifRevision: mine().getPage({ id: now.id }).revision });
    t.ok('消したページのリンクは、前の id でも開かない', await open(top.id) === 404 && await open(mid.top) === 404);

    // 決まらなかった移行は覚えない
    const kept = mine().createPage({ title: '残る' });
    host.state.fault = (_call, what) => (what === 'server:s import' ? 'before' : null);
    const failed = await host.move({ kind: 'move', from: 'current', to: 'server' });
    host.state.fault = null;
    await host.data.catchUp();
    const moves = () => JSON.parse(fs.readFileSync(path.join(host.dir, 'data-place.json'), 'utf8')).moves;
    t.ok('やめた移行は覚えず、ページは前の id のまま開く', failed.move.status === 'failed' && moves().length === 2 && (await open(kept.id)).id === kept.id, JSON.stringify([failed.move, moves()]));

    // つながらない時は、ほかの id を探さない
    await host.move({ kind: 'move', from: 'current', to: 'server' });
    down = true;
    calls = 0;
    const offline = await open(top.id);
    t.ok('つながらない時は、そのまま断り、ほかの id を探さない', offline === 503 && calls === 1, `${offline} ${calls}`);
    down = false;
    calls = 0;
    await open((await open(kept.id)).id);
    t.ok('今の id はそのまま 1 回で読む', calls === 3, String(calls));

    // 別の人のログイン
    await host.login('b');
    t.ok('別の人がログインすると、前の人のリンクはたどらない', host.data.at !== 'server:s' && !host.data.movedPageIds(top.id).length, `${host.data.at} ${host.data.movedPageIds(top.id)}`);
  } finally {
    real.close();
  }

  // 共有の保存先をほかのホストが移す: 付いていく側も、移った先の id をたどれる
  {
    const shared = world();
    const one = await filled({ world: shared, id: 'h1' });
    await one.move(TO_PLUS);
    const [before] = one.pages('plus:a').keys();
    const two = await hostIn({ world: shared, id: 'h2', account: A, first: { user: 'a' } });
    await two.data.refresh();
    for (const host of [one, two]) { host.state.server = server; host.link(); await host.data.refresh(); }
    await one.move({ kind: 'move', from: 'current', to: 'server' });
    await two.data.catchUp();
    const found = two.data.movedPageIds(before);
    t.ok('1 台が移すと、付いていったホストも前の id から今の id を引ける', two.data.at === 'server:s' && found.length === 1 && shared.pages('server:s').pages.has(found[0]) && one.data.movedPageIds(before)[0] === found[0], `${two.data.at} ${found}`);
  }

  // Plus へ移す
  const cloud = await startFakePlus(), fake = installFakePlusWorkspace(cloud);
  try {
    const relay = createPlusWorkspacePages({ session: { status: async () => ({ signedIn: true, uid: 'user-1', email: 'user@example.com' }), client: createPlusClient({ config: { apiBase: cloud.url }, getIdToken: async () => 'id-token' }) } });
    const base = world(), mirrorPages = await realPages(space);
    const both = { ...base, pages: key => ({ pages: new Map(), port: key === 'plus:a' ? plusPages((operation, input) => relay.run(operation, input)) : mirrorPages.port(key) }) };
    try {
      const host = await filled({ world: both });
      const page = mirrorPages.of('h/pc').createPage({ title: 'Plus へ行くページ' });
      await host.move(TO_PLUS);
      const http = makeWorkspaceDataHttp(host.dir, { authorize: () => true, backend: relay, movedPageIds: id => host.data.movedPageIds(id) });
      const open = await post(http, 'getPage', { id: page.id, place: 'plus' });
      t.ok('Plus へ移した後も、前のリンクは今の id のページとして開く', open.status === 200 && open.body.title === 'Plus へ行くページ' && open.body.id !== page.id, JSON.stringify(open).slice(0, 300));
      let tries = 0;
      const teamRelay = { personal: async () => false, run: async () => { tries++; throw new WorkspaceError('NOT_FOUND', 'Page does not exist'); } };
      const team = makeWorkspaceDataHttp(host.dir, { authorize: () => true, backend: teamRelay, movedPageIds: id => host.data.movedPageIds(id) });
      const missing = await post(team, 'getPage', { id: page.id, place: 'plus' });
      t.ok('チームを開いている時は、個人の移行の記録でたどらない', missing.status === 404 && tries === 1, `${missing.status} ${tries}`);
    } finally {
      mirrorPages.close();
    }
  } finally {
    fake.close();
    await cloud.close();
  }
}

// ── 前の版からの作り変え ────────────────────────────────────────────────

/** ToDo と変更履歴の id は決められないので、bot の id で比べる */
const oldKeys = items => [...items.values()].map(({ kind, id, data }) => (kind === 'todo' || kind === 'memory_log' ? `${kind}/${data.botId}` : `${kind}/${id}`)).sort().join(' ');
const OLD_HOST = 'h'.repeat(26);
const OLD_PERSONAL = 'bot/b_owl00001 bot_host/b_owl00001:' + OLD_HOST + ' channel/c_dmowl001 channel/c_home0001 channel/c_room0001 heading/済み heading/進行中 memory/m_owl00001 memory_log/b_owl00001 memory_use/m_owl00001 routine/r_own00001 routine/r_plain001 todo/b_owl00001';
const OLD_TEAM = 'bot/b_fox00001 bot_host/b_fox00001:' + OLD_HOST + ' channel/c_team0001 channel/c_teamdm01 heading/組の見出し memory/m_fox00001 memory_log/b_fox00001 routine/r_team0001 routine/r_teampl01 todo/b_fox00001';

async function checkFirstRun(t, { space, hostIn, world }) {
  const schemaOf = dir => JSON.parse(fs.readFileSync(path.join(dir, 'data-schema.json'), 'utf8')).schema;
  const template = await oldHome(space());
  const old = () => { const dir = space(); fs.cpSync(template, dir, { recursive: true }); return dir; };
  const go = (dir, over = {}) => firstRun({ dataDir: dir, hostId: OLD_HOST, prefs: {}, ownerUid: 'a', openStore, ...over });
  const inside = async (dir) => {
    const store = openStore(path.join(dir, 'place.db'));
    try { return await Promise.all([null, 'w', 'v'].map(async id => (await readAll({ place: store, scope: scopeOf(id), viewer })).items)); } finally { store.close(); }
  };
  const stored = async dir => (await inside(dir)).map(items => hashes([...items.values()]));

  const dir = old(), before = fs.readFileSync(path.join(dir, 'bots.json'), 'utf8'), result = await go(dir), [own, team, headings] = await inside(dir);
  t.ok('前のファイルの全部が正本に入り、チームの物は、ルーティン・ToDo・DM・記憶まで分かれる。もう無い bot の分は入らない', oldKeys(own) === OLD_PERSONAL && oldKeys(team) === OLD_TEAM && oldKeys(headings) === 'heading/別の組'
    && result.written === own.size + team.size + headings.size, `${oldKeys(own)} | ${oldKeys(team)} | ${oldKeys(headings)}`);
  t.ok('スレッドの状態の組も入り、チームのチャンネルの見える人に、ホストの持ち主が入る', own.get('channel\nc_room0001')?.data.statuses?.[0]?.id === 's1' && team.get('channel\nc_team0001')?.data.people?.[0]?.uid === 'a');
  t.ok('形式番号が上がり、前の控えと元のファイルが残る', schemaOf(dir) === PLACE_SCHEMA && ['bots.json', 'pleiad.db', 'channels/index.json'].every(name => fs.existsSync(path.join(result.backup, name))) && fs.readFileSync(path.join(dir, 'bots.json'), 'utf8') === before);
  fs.writeFileSync(path.join(dir, 'bots.json'), '{ 壊れた');
  t.ok('2 回目の起動では、前のファイルを読まない', await go(dir) === null);

  // 作り変えた物を、そのまま Plus へ移し、PC へ戻す
  const [ownBefore, teamBefore] = await stored(dir), all = world(), host = await hostIn({ dir, id: OLD_HOST, world: all, account: A });
  const there = await host.move(TO_PLUS);
  t.ok('作り変えた物の全部が、同じ中身で Plus に移り、チームの物は渡らない', there.move.status === 'done' && same(await held(all.store('plus:a')), ownBefore), why(host, there));
  const back = await host.move({ kind: 'move', from: 'current', to: 'this-pc' }), after = await held(host.place(host.data.at));
  t.ok('PC へ戻しても、同じ物が全部ある', back.move.status === 'done' && same(after, ownBefore), why(host, back));
  await host.close();
  t.ok('個人の移行は、チームの物を変えない', same((await stored(dir))[1], teamBefore));

  // 作り変えの時は、誰がログインしているかをまだ読めない
  const waiting = old();
  await go(waiting, { ownerUid: null });
  t.ok('誰の物か分からない間も、チームの物を落とさず、起動を止めない', oldKeys((await inside(waiting))[1]) === OLD_TEAM);
  const ledgerOf = at => JSON.parse(fs.readFileSync(path.join(at, 'data-place.json'), 'utf8'));
  const signedIn = space(), signedOut = space();
  for (const copy of [signedIn, signedOut]) fs.cpSync(waiting, copy, { recursive: true });
  const early = await hostIn({ dir: signedIn, world: all, account: null });
  await early.data.catchUp();
  t.ok('ログインを読む前から、この PC の物とチームの物が開いている', early.places.targetOf(null) === PC && early.places.targetOf('w') === PC && ledgerOf(signedIn).unread === true);
  await early.login('a');
  await early.close();
  const [, teamOwned] = await stored(signedIn), owned = ledgerOf(signedIn);
  t.ok('ログインを読めたら、初めから分かっていた時と同じ形で、その人の物になる', same(teamOwned, teamBefore) && owned.user === 'a' && !owned.unread && Object.keys(owned.people).join() === 'a'
    && owned.people.a.at === PC && owned.people.a.asking === null && [owned.holds.pc, owned.teams.w].every(({ owner }) => owner === 'a'), JSON.stringify(owned));
  const nobody = await hostIn({ dir: signedOut, world: all, account: null }), out = await nobody.login(null);
  await nobody.close();
  t.ok('ログアウト中だったら、持ち主のいないまま、この PC の物を使える', out.current.id === PC && ledgerOf(signedOut).holds.pc.owner === null && !ledgerOf(signedOut).unread, JSON.stringify(out.current));

  // 1 段ずつ落とす
  const steps = [], damage = (name, text) => (at) => {
    const file = path.join(at, name), kept = fs.readFileSync(file);
    fs.writeFileSync(file, text);
    return () => fs.writeFileSync(file, kept);
  };
  for (const [label, over, hurt] of [
    ['チャンネルを読む間', {}, damage('channels/index.json', '{')],
    ['ルーティンを読む間', {}, damage('routines.json', '{')],
    ['bot の持ち主が分からない', {}, damage('bots.workspaces.json', '{')],
    ['書く前', { openStore: file => ({ ...openStore(file), write: async () => { throw new Error('落ちた'); } }) }],
    ['書いた後', { openStore: (file) => { const store = openStore(file); return { ...store, async write(...args) { await store.write(...args); throw new Error('落ちた'); } }; } }],
    ['中身が合わない', { openStore: (file) => { const store = openStore(file); return { ...store, async read(...args) { const page = await store.read(...args); return { ...page, items: page.items.slice(1) }; } }; } }],
    ['番号を上げる直前', { now: () => { throw new Error('落ちた'); } }],
  ]) {
    const at = old(), heal = hurt?.(at);
    const failed = await go(at, over).then(() => false, () => true), kept = schemaOf(at) === PLACE_SCHEMA - 1;
    heal?.();
    // 間に前の版で使って、中身が変わった
    fs.writeFileSync(path.join(at, 'statuses.json'), JSON.stringify({ 進行中: { icon: '' }, 新しい見出し: {} }));
    await go(at);
    const [now, group] = await inside(at);
    if (!failed || !kept || oldKeys(now) !== OLD_PERSONAL.replace('heading/済み heading/進行中', 'heading/新しい見出し heading/進行中') || oldKeys(group) !== OLD_TEAM) steps.push(`${label} ${failed} ${kept} ${oldKeys(now)}`);
  }
  t.ok('どの段で落ちても番号は上がらず、次の起動で、その時の中身で作り直す', !steps.length, steps.join(' / '));
  await checkLeftBehind(t, { old, go, inside, schemaOf });
}

/** 1 件の形・大きさが置き場に合わない物は、前のファイルに残して起動を続ける */
async function checkLeftBehind(t, { old, go, inside, schemaOf }) {
  const dir = old(), huge = 'x'.repeat(300_000), room = { kind: 'channel', name: '残る部屋', purpose: '', memo: '', members: [], createdAt: 100 };
  const edit = (name, change) => {
    const file = path.join(dir, name), data = JSON.parse(fs.readFileSync(file, 'utf8'));
    change(data);
    fs.writeFileSync(file, JSON.stringify(data));
  };
  edit('bots.json', data => data.bots.push(null, { ...data.bots[0], id: 'b_big00001', name: '大きい bot', persona: huge }));
  edit('channels/index.json', data => data.channels.push(null, data.channels.find(channel => channel.id === 'c_room0001'),
    { ...room, id: 'c_dmbig001', kind: 'dm', botId: 'b_big00001', members: ['b_big00001'] }, { ...room, id: 'c_odd00001', createdAt: 'x' }));
  edit('routines.json', data => data.routines.push({ ...data.routines[0], id: 'r_big00001', botId: 'b_big00001' }, { ...data.routines[0], id: 'r_odd00001', channelId: 'c_odd00001' }));
  fs.writeFileSync(path.join(dir, 'memory', 'bots', 'b_big00001.md'), '- 大きい bot の覚え\n');
  fs.appendFileSync(path.join(dir, 'memory', 'bots', 'b_owl00001.md'), `- ${huge}\n`);
  const todos = createTodos({ dataDir: dir });
  todos.add({ kind: 'bot', id: 'b_big00001' }, { entries: [{ title: '大きい bot の用事' }], by: { kind: 'human' } });
  todos.add({ kind: 'bot', id: 'b_owl00001' }, { entries: [{ text: huge }], by: { kind: 'human' } });
  todos.close?.();
  const files = () => ['bots.json', 'channels/index.json', 'routines.json', 'memory/bots/b_owl00001.md'].map(name => fs.readFileSync(path.join(dir, name), 'utf8')).join('\n');
  const before = files();

  const result = await go(dir).catch(error => error);
  if (result instanceof Error) return t.ok('大きすぎる物・形の合わない物があっても、作り変えが終わる', false, result.message);
  const [own, team] = await inside(dir);
  t.ok('大きすぎる物・形の合わない物と、それに付く物だけを残して、ほかは全部入る', schemaOf(dir) === PLACE_SCHEMA && oldKeys(own) === OLD_PERSONAL && oldKeys(team) === OLD_TEAM, `${oldKeys(own)} | ${oldKeys(team)}`);
  t.ok('残した物は、種類ごとの件数だけを返し、前のファイルはそのまま', same(Object.entries(result.left).sort(), Object.entries({ bot: 1, bot_host: 1, channel: 3, routine: 2, memory: 2, memory_log: 2, todo: 2 }).sort())
    && files() === before, JSON.stringify(result.left));
}
