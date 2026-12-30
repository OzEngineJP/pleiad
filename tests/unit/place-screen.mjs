// 画面の読み元（web/ui/data/screen-items.mjs・relay/items/client.mjs・desktop/row-stores.cjs の正本の口）。置き場は SQLite の実装をそのまま使い、
// HTTP の口だけを fetch の代わりで置く。ホストは 1 台も要らない（保存先だけで読めて、名前を変えられる）。
import { shellBridge, withoutNewerSignals } from '../lib/mobile-stores.mjs';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { change, SAMPLES } from '../../relay/items/conformance.mjs';
import { CLOSED, ERRORS, parseRead, parseWrite } from '../../relay/items/contract.mjs';
import { openItemStore } from '../../relay/items/sqlite.mjs';
import { storedRoutines, storedDirectory, storedHeadingActions, hostUnreadable, storedOperation, storedRead } from '../../web/items/screen.mjs';
import { channelSettingsArgs } from '../../web/channels/channel-settings-model.mjs';
import { createScreenItems, ITEMS_CACHE_KEY, storedPlaces } from '../../web/ui/data/screen-items.mjs';

const { createRowStores } = createRequire(import.meta.url)('../../desktop/row-stores.cjs');

export const name = 'place-screen';
export const title = '画面の読み元（保存先の写し）: ホスト無しで読めて名前を変えられる・保存先を指定・移った先と保存先の無い時は今までどおり・資格は画面へ出ない';

const personal = { workspaceId: null, ownerUid: 'owner' }, viewer = { uid: 'owner' };

async function until(check) {
  for (const end = Date.now() + 5000; !check();) {
    if (Date.now() > end) return false;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  return true;
}

const memoryStorage = () => {
  const map = new Map();
  return { map, getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, String(value)), removeItem: key => map.delete(key) };
};

/** 保存先の HTTP の口の代わり。down の間は届かず、absent は口の無い古い中継 */
function server(store, state = {}) {
  const listeners = new Set();
  const poke = () => { for (const listener of listeners) listener(); };
  return Object.assign(state, {
    requests: [], streams: () => listeners.size, poke,
    async send(route, init) {
      state.requests.push({ route, authorization: init.headers?.authorization });
      if (state.down) throw new TypeError('fetch failed');
      if (state.absent) return new Response('not found', { status: 404 });
      if (route.endsWith('/events')) {
        let push;
        const body = new ReadableStream({
          start(controller) {
            push = () => controller.enqueue(new TextEncoder().encode('data: {}\n\n'));
            listeners.add(push);
            init.signal.addEventListener('abort', () => { listeners.delete(push); try { controller.error(init.signal.reason); } catch { /* 閉じ済み */ } });
            push();
          },
          cancel() { listeners.delete(push); },
        });
        return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
      }
      const body = JSON.parse(init.body);
      if (body.workspaceId) {
        state.workspace = body.workspaceId;
        if (route.endsWith('/write')) return Response.json({ error: 'FORBIDDEN' }, { status: 403 });
        const id = body.workspaceId;
        const items = id === 'old' || id === 'hidden' ? [] : [
          { kind: 'channel', id: 'same', rev: 2, data: { name: id, kind: 'channel' } },
          { kind: 'bot', id: 'bot', rev: 3, data: { name: id } },
          { kind: 'routine', id: 'r1', rev: 4, data: { name: id, paused: true } },
          { kind: 'heading', id, rev: 4, data: { icon: '', order: 1 } },
        ];
        return Response.json({ epoch: id, seq: id === 'old' ? 0 : 4, items: items.filter(i => i.rev > body.since), removed: [], more: false });
      }
      try {
        const result = route.endsWith('/read')
          ? await store.read(personal, viewer, parseRead(body))
          : await store.write(personal, viewer, parseWrite(body, personal));
        if (route.endsWith('/write') && result.revs) poke();
        return Response.json(result);
      } catch (error) {
        return Response.json({ error: error.code }, { status: ERRORS[error.code] ?? 500 });
      }
    },
  });
}

/** ブラウザー版の Plus の口（web/plus-host-transport.mjs の rowStore）の代わり */
const browserPlus = (api, account = 'u1') => ({ rowStore: { key: `plus:${account}`, send: (route, init) => api.send(route, init) } });

export default async function (t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-place-screen-'));
  const stores = [], opened = [];
  const newStore = async (items = []) => {
    const store = openItemStore({ file: path.join(dir, `place-${stores.length}.db`) });
    stores.push(store);
    if (items.length) await store.write(personal, viewer, parseWrite({ items }, personal));
    return store;
  };
  const filled = () => [
    change('channel', 'c1', 0, { name: '相談' }),
    change('bot', 'b1', 0, { name: '助手' }),
    change('heading', '調査', 0, { icon: 'search', order: 2 }),
    change('heading', '実装', 0, { icon: '', order: 1 }),
    change('memory', 'm1', 0, {}),
  ];
  const screen = (options) => {
    const items = createScreenItems(options);
    opened.push(items);
    return items;
  };
  const names = (items, kind) => items.list(kind)?.map(x => x.name).sort().join() ?? null;
  const counted = [{ status: '実装', count: 3, currentCount: 2, kept: true, icon: 'old' }, { status: '雑談', count: 1, currentCount: 1, kept: true, icon: null }];

  try {
    await withoutNewerSignals(async () => {
      const first = await newStore(filled());
      const api = server(first), other = server(await newStore([change('channel', 'c2', 0, { name: '別室' })]));
      const mobile = shellBridge((route, init) => api.send(route, { ...init, headers: { authorization: 'Bearer device-test' } }));
      t.ok('一覧だけの旧アプリでは正本を使わない', !(await storedPlaces({ mobile })).length);
      mobile.rows.stores = async target => [{ key: 'a', items: true, via: 'plus', selected: target === 'plus:u1' }];
      const storage = memoryStorage();
      const app = screen({ places: target => storedPlaces({ mobile, target }), storage });
      const cachedA = () => Object.values(JSON.parse(storage.getItem(ITEMS_CACHE_KEY) ?? '{}')).find(v => v.source === 'a');
      await app.sync();
      t.ok('アプリで全台停止中もチャンネル・bot・見出しが出る', await until(() => names(app, 'channel') === '相談')
        && names(app, 'bot') === '助手' && app.list('heading').some(h => h.id === '調査'));
      await app.update('channel', 'c1', { name: '会議' });
      await app.update('bot', 'b1', { name: '書記' });
      await app.renameHeading('調査', '確認');
      const saved = (await first.read(personal, viewer, parseRead({}))).items;
      t.ok('端末からの改名は保存先に記録を残し、記録は見出しに出さない',
        saved.some(x => x.kind === 'heading' && x.data.renames?.some(r => r.from === '調査' && r.to === '確認'))
        && app.list('heading').every(h => !h.renames));
      t.ok('アプリで変えた 3 つの名前が正本に届く', saved.some(x => x.kind === 'channel' && x.data.name === '会議')
        && saved.some(x => x.kind === 'bot' && x.data.name === '書記') && saved.some(x => x.kind === 'heading' && x.id === '確認'));
      await first.write(personal, viewer, parseWrite({ items: [change('channel', 'c3', 0, { name: '追加' })] }, personal));
      api.poke();
      t.ok('一覧の合図で正本も読み直す', await until(() => app.list('channel')?.some(x => x.id === 'c3')));
      t.ok('殻の資格は保存先だけに届く', api.requests.every(r => r.authorization === 'Bearer device-test')
        && !JSON.stringify([mobile.passed, storage.getItem(ITEMS_CACHE_KEY)]).includes('device-test'));
      t.ok('切り替え前の控えが保存された', await until(() => cachedA()?.copy?.items?.length));
      app.close();
      let online = true;
      const options = { places: target => storedPlaces({ mobile, target }), storage, hostId: () => 'phone',
        status: async () => {
          if (!online) throw new Error('offline');
          return { current: { kind: 'plus', id: 'plus:u1' } };
        },
        mobile: true,
      };
      const live = screen(options);
      await live.sync();
      t.ok('ホストが指定した保存先をアプリから直接読む', await until(() => names(live, 'bot') === '書記'));
      live.close();
      online = false;
      const restarted = screen(options);
      await restarted.sync();
      t.ok('全台停止中も最後に選んだ保存先を直接読む', await until(() => names(restarted, 'bot') === '書記'));
      const next = shellBridge(other.send);
      next.rows.stores = async () => [{ key: 'b', items: true, via: 'plus' }];
      mobile.rows = next.rows;
      await restarted.sync();
      t.ok('別のアカウントでは前の一覧・控え・購読を残さない', await until(() => names(restarted, 'channel') === '別室')
        && !restarted.list('bot').length && !restarted.list('heading').length && !cachedA() && !api.streams());
      restarted.close();
    });

    // ── 保存先が無い時は今までどおり ──
    {
      const none = screen({ places: () => storedPlaces({}) });
      await none.sync();
      t.ok('保存先が無ければ list は null で、状態の一覧は渡したまま', none.list('channel') === null && none.withHeadings(counted) === counted);
      t.ok('保存先が無ければ、書き換えは頼まれない', await none.update('channel', 'c1', { name: 'x' }) === false && await none.renameHeading('a', 'b') === false);
      for (const current of [{ kind: 'server', id: 'server:http://127.0.0.1:1' }, { kind: 'plus', id: 'plus:u1' }]) {
        const plain = screen({ places: target => storedPlaces({ target }), hostId: () => 'pc', status: async () => ({ current }), storage: memoryStorage() });
        await plain.sync();
        t.ok(`保存先を直に読めない画面は、保存先が ${current.kind} でも、つないでいるホストだけに聞く`, plain.localOnly() && !plain.pending() && plain.list('channel') === null && plain.sourceKey() === null);
      }
    }
    // ── 保存先がまだ分からない時は、無い時と分ける（分けないと、ほかのホストの行の控えを消す） ──
    {
      const api = server(await newStore(filled()));
      let answer = null;
      const early = screen({ places: () => storedPlaces({ plusHost: browserPlus(api) }), hostId: () => 'pc', storage: memoryStorage(),
        status: async () => { if (!answer) throw new Error('offline'); return { current: answer }; } });
      const before = early.settled();
      await early.sync();
      t.ok('調べる前と、ホストが答えず覚えも無い間は、保存先が無いとは決めない', !before && !early.settled());
      answer = { kind: 'plus', id: 'plus:u1' };
      await early.sync();
      t.ok('ホストが答えたら決まる', early.settled() && await until(() => names(early, 'bot') === '助手'));
      const again = early.accountChanged(undefined);
      t.ok('サインインしていない知らせが繰り返し届いても、出ている一覧を消さない', early.settled() && names(early, 'bot') === '助手');
      await again;
      const other = early.accountChanged('u2');
      t.ok('人が替わったら、調べ直すまで決めない', !early.settled() && early.current() === null);
      await other;
      t.ok('替わった人の保存先も決まる', early.settled());
    }
    // 調べが追い越されても、先の調べを待つ側は後の調べの終わりまで待つ。知らせの中の呼び直しでも互いを待たない
    for (const reentrant of [false, true]) {
      const waiting = [];
      let user = 'u1';
      const raced = screen({ places: () => new Promise(resolve => waiting.push(resolve)), workspaceId: () => 'org', account: () => user });
      let first, finished = false;
      if (reentrant) {
        first = raced.sync();
        waiting[0]([]);
        await first;
        // 人が替わった調べは、始めに古い読み元を外して知らせる。その知らせの中でもう一度調べる
        const filling = raced.sync();
        waiting[1](await storedPlaces({ plusHost: browserPlus(server(await newStore())) }));
        await filling;
        const off = raced.onChange(() => { off(); void raced.sync(); });
        user = 'u2';
        waiting.length = 0;
      }
      const early = raced.sync().then(() => { finished = true; });
      if (!reentrant) void raced.sync();
      await until(() => waiting.length === 2);
      const [older, newer] = reentrant ? [waiting[1], waiting[0]] : waiting;
      older([]);
      await new Promise(resolve => setImmediate(resolve));
      const held = !finished && !raced.settled();
      newer([]);
      // early は待たない（互いを待つ不具合があると、ここで試験が止まる）
      const done = await until(() => finished);
      void early;
      t.ok(reentrant ? '知らせの中で呼び直しても、調べの待ちは終わる' : '追い越された調べを待つ側は、後の調べの終わりまで戻らない',
        done && raced.settled() && (reentrant || held), JSON.stringify({ held, finished }));
    }
    {
      const api = server(await newStore());
      const empty = screen({ places: () => storedPlaces({ plusHost: browserPlus(api) }) });
      await empty.sync();
      await until(() => api.requests.some(r => r.route.endsWith('/read')));
      t.ok('空の保存先でも古い一覧に戻らない', empty.list('bot').length === 0 && !empty.withHeadings(counted).some(h => h.kept));
    }
    {
      const api = server(await newStore(), { absent: true });
      const old = screen({ places: () => storedPlaces({ plusHost: browserPlus(api) }) });
      await old.sync();
      await until(() => api.requests.length > 0);
      await new Promise(resolve => setTimeout(resolve, 1300));
      t.ok('口の無い古い保存先は、聞き直し続けない', api.requests.length <= 3 && old.list('bot') === null && old.pending() === 'down', String(api.requests.length));
    }

    // ── ホストが 1 台も無くても読めて、名前を変えられる（ブラウザー版の Plus） ──
    const store = await newStore(filled());
    const api = server(store);
    const storage = memoryStorage();
    let workspace = null;
    const items = screen({ places: () => storedPlaces({ plusHost: browserPlus(api) }), storage, workspaceId: () => workspace });
    let changes = 0;
    items.onChange(() => changes++);
    await items.sync();
    t.ok('チャンネル・bot・見出しが出る', await until(() => names(items, 'channel') === '相談') && names(items, 'bot') === '助手' && items.list('heading').length === 2 && changes > 0);
    t.ok('記憶は読まない', items.current().list('memory').length === 0);
    t.ok('ブラウザー版はセッションの口（/v1/items/）へ送る', api.requests.some(r => r.route === '/v1/items/read'));

    const merged = items.withHeadings(counted);
    t.ok('見出しは保存先の順とアイコンで、件数はホストの物', merged.slice(0, 2).map(s => `${s.status}:${s.count}:${s.icon}:${s.kept}`).join() === '実装:3::true,調査:0:search:true'.replace('実装:3::', '実装:3:null:'), JSON.stringify(merged));
    t.ok('保存先に無い状態は、使っている間だけの見出し', merged[2].status === '雑談' && merged[2].kept === false);

    const hosts = () => [{ id: 'pc', state: 'offline' }];
    const invoke = (op, args) => storedOperation(items, hosts, 'pc', op, args);
    const directory = storedDirectory(items, { channels: [], bots: [] });
    const [room] = directory.channels;
    t.ok('全台停止中も脇の一覧と bot の編集画面で読める', room.name === '相談' && directory.bots[0].name === '助手'
      && (await invoke('bots.get', { botId: 'b1' })).name === '助手');
    {
      const empty = { channels: [], bots: [] };
      const bot = { id: 'helper', usualHostId: 'pc' };
      const source = { list: kind => kind === 'channel' ? [room] : [bot] };
      const org = { ...source, workspaceId: () => 'org' };
      const cloud = storedDirectory(org, empty, () => 'cloud');
      const none = storedDirectory(org, empty, () => null);
      t.ok('組織の保存先だけの行は既定のクラウド、無ければホスト無し',
        cloud.channels[0].hostId === 'cloud' && cloud.bots[0].hostId === 'cloud'
        && none.channels[0].hostId == null && none.bots[0].hostId == null);
      const shared = storedDirectory(org, { channels: [{ id: room.id, hostId: 'pc' }], bots: [{ id: bot.id, hostId: 'pc' }] }, () => 'cloud');
      const personal = storedDirectory(source, empty, () => 'own');
      t.ok('答えた共有 PC と、個人の手元・bot のいつもの PC を保つ',
        shared.channels[0].hostId === 'pc' && shared.bots[0].hostId === 'pc'
        && personal.channels[0].hostId === 'own' && personal.bots[0].hostId === 'pc');
    }
    const args = channelSettingsArgs(room, { name: '雑談部屋', purpose: room.purpose, memo: room.memo,
      members: room.members, cwd: '', notify: room.notify !== false });
    t.ok('PC に固有の設定は正本へ送らない', invoke('channels.update', { ...args, cwd: '/local' }) === null);
    t.ok('接続中はホストで保存する', storedOperation(items, () => [{ id: 'pc', state: 'ready' }], 'pc', 'channels.update', args) === null);
    const state = value => () => [{ id: 'pc', state: value }];
    t.ok('読めないのは、止まっている・つなぎ始めのホスト（止まったクラウドは起こさずに読める）',
      ['offline', 'connecting'].every(s => hostUnreadable(state(s), 'pc')) && ['ready', 'cloud-stopped'].every(s => !hostUnreadable(state(s), 'pc')));
    const held = await storedRead(items, hosts, 'pc', 'channels.get', { channelId: room.id });
    t.ok('全台停止中は、チャンネルの定義と bot の一覧を保存先から読む', held.name === '相談' && held.unread === 0
      && (await storedRead(items, hosts, 'pc', 'bots.list')).bots[0].name === '助手');
    t.ok('投稿は保存先に無いので答えない（戻った直後のホストの読みを 0 件にしない）',
      storedRead(items, hosts, 'pc', 'channels.read', { channelId: room.id }) === null);
    t.ok('つながっているホストには聞く', storedRead(items, state('ready'), 'pc', 'channels.get', { channelId: room.id }) === null);
    t.ok('チャンネルと bot の名前を変えられる', (await invoke('channels.update', args)).name === '雑談部屋'
      && (await invoke('bots.update', { botId: 'b1', name: '番頭' })).name === '番頭'
      && names(items, 'channel') === '雑談部屋' && names(items, 'bot') === '番頭');
    t.ok('保存先の正本が変わり、ほかの欄は残る', await (async () => {
      const page = await store.read(personal, viewer, parseRead({ kinds: ['bot'] }));
      return page.items[0].data.name === '番頭' && page.items[0].data.color === SAMPLES.bot.color && page.items[0].data.updatedAt !== SAMPLES.bot.updatedAt;
    })());
    t.ok('保存先に無い物の書き換えは false', await items.update('channel', 'nope', { name: 'x' }) === false);

    await storedHeadingActions({}, () => items, () => true).renameStatus('調査', '下調べ');
    await items.setHeadingIcon('下調べ', 'book');
    await items.setHeadingIcon('新しい', 'star');
    t.ok('見出しの改名・アイコン・追加', items.withHeadings([]).map(s => `${s.status}:${s.icon}`).join() === '実装:null,下調べ:book,新しい:star', JSON.stringify(items.withHeadings([])));
    await items.renameHeading('新しい', '実装');
    t.ok('行き先の見出しがある改名は、そちらに寄せる', items.withHeadings([]).map(s => s.status).join() === '実装,下調べ');

    // ほかで変わった分は合図で追いつく
    const [bot] = (await store.read(personal, viewer, parseRead({ kinds: ['bot'] }))).items;
    await store.write(personal, viewer, parseWrite({ items: [{ kind: 'bot', id: 'b1', base: bot.rev, data: { ...bot.data, name: '別の端末の名前' } }] }, personal));
    api.poke();
    t.ok('ほかで変わった名前が届く', await until(() => names(items, 'bot') === '別の端末の名前'));

    workspace = 'team-1';
    t.ok('組織に切り替えた瞬間から個人の写しを使わない', items.list('bot') === null && items.withHeadings(counted) === counted);
    workspace = null;

    // ── つながらない時は控え ──
    await until(() => JSON.parse(storage.getItem(ITEMS_CACHE_KEY) ?? '{}')[JSON.stringify(['plus:u1', null])]?.copy?.items?.length > 0);
    await new Promise(resolve => setTimeout(resolve, 1200));
    items.close();
    api.down = true;
    const offline = screen({ places: () => storedPlaces({ plusHost: browserPlus(api) }), storage });
    await offline.sync();
    t.ok('保存先につながらなくても、最後に読んだ一覧が出る', names(offline, 'channel') === '雑談部屋' && names(offline, 'bot') === '別の端末の名前');
    const refused = await offline.update('channel', 'c1', { name: 'x' }).catch(error => error.code);
    t.ok('つながらない間の書き換えは OFFLINE', refused === 'OFFLINE', String(refused));
    offline.close();
    const other = screen({ places: () => storedPlaces({ plusHost: browserPlus(api, 'u2') }), storage });
    await other.sync();
    t.ok('別のアカウントには前の人の控えを出さず、残しもしない', other.list('channel') === null && other.pending() && !storage.getItem(ITEMS_CACHE_KEY).includes('雑談部屋'), storage.getItem(ITEMS_CACHE_KEY));
    other.close();

    {
      const connection = browserPlus(server(await newStore(filled())));
      const account = () => connection.rowStore.key;
      const live = screen({ account, places: () => storedPlaces({ plusHost: connection }), storage: memoryStorage() });
      await live.sync();
      t.ok('ブラウザーは個人の Plus を読む', await until(() => live.list('channel')?.length > 0));
      connection.rowStore = browserPlus(server(await newStore()), 'u2').rowStore;
      t.ok('ログインが変わった瞬間に前の写しを使えなくする', !live.current());
      await live.sync();
      t.ok('同じ画面で空のアカウントに切り替えても前の人の物が出ない', await until(() => names(live, 'channel') === ''));
    }

    // ── 移った先がある保存先は使わない ──
    {
      const moved = server(await newStore([...filled(), change(CLOSED, CLOSED, 0, { to: 'plus' })]));
      const after = screen({ places: () => storedPlaces({ plusHost: browserPlus(moved) }) });
      await after.sync();
      await until(() => moved.requests.length > 1);
      await new Promise(resolve => setTimeout(resolve, 100));
      t.ok('移り先のある保存先は使わない', after.list('channel') === null);
    }

    // ── デスクトップ: 資格を持つ main が送る ──
    {
      const own = server(await newStore([change('channel', 'c1', 0, { name: '中継の部屋' }), change('bot', 'b1', 0, {})]));
      const plus = server(await newStore([change('channel', 'c2', 0, { name: 'Plus の部屋' })]));
      let signedIn = false;
      const rowStores = createRowStores({
        device: async () => ({ store: { hosts: async () => [{ hostId: 'a'.repeat(26), deviceId: 'd1', relayUrl: 'http://127.0.0.1:1', via: 'own' }],
          credentials: async () => ({ hostId: 'a'.repeat(26), deviceId: 'd1', relayUrl: 'http://127.0.0.1:1', token: 'SECRET-TOKEN' }) } }),
        usesPlus: () => signedIn,
        workerRequest: async () => ({ uid: 'u1', apiBase: 'http://plus.test', ok: true, idToken: 'SECRET-ID' }),
        fetch: (url, init) => {
          const at = new URL(url);
          return (at.hostname === '127.0.0.1' ? own : plus).send(at.pathname, init);
        },
      });
      const handlers = new Map(), sender = Object.assign(new EventEmitter(), { isDestroyed: () => false });
      const passed = [], listeners = new Set();
      sender.send = (_channel, key) => { passed.push(key); for (const listener of listeners) listener(key); };
      rowStores.attach({ ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) }, trust: { check() {} } });
      const invoke = async (channel, ...args) => {
        const value = structuredClone(await handlers.get(channel)({ sender }, ...args));
        passed.push(value);
        return value;
      };
      const bridge = { list: target => invoke('pleiad:row-stores', target), call: (...args) => invoke('pleiad:row-store-call', ...args),
        watch: (...args) => invoke('pleiad:row-store-watch', ...args), onChange: listener => { listeners.add(listener); return () => listeners.delete(listener); } };

      const relay = { kind: 'server', id: 'server:http://127.0.0.1:1' };
      let current = { kind: 'this-pc', id: 'pc' }, team = null;
      const status = async () => {
        if (!current) throw new Error('offline');
        return { current };
      };
      const desk = screen({ status, storage: memoryStorage(), workspaceId: () => team, places: target => storedPlaces({ desktop: { rowStores: bridge }, target }) });
      await desk.sync();
      t.ok('この PC の間はペアリング済みの中継に聞かない', desk.localOnly() && !own.requests.length);
      current = relay;
      await desk.sync();
      t.ok('中継の正本が読める', await until(() => names(desk, 'channel') === '中継の部屋'));
      t.ok('main が資格を付けて送り、画面へは出さない', own.requests.some(r => r.route === '/v1/items/read' && r.authorization === 'Bearer SECRET-TOKEN')
        && !JSON.stringify(passed).includes('SECRET'));
      t.ok('名前を変えられる', await desk.update('channel', 'c1', { name: '改名' }) && names(desk, 'channel') === '改名');

      signedIn = true;
      await desk.sync();
      t.ok('Plus に中身があっても指定した中継を使う', names(desk, 'channel') === '改名' && !plus.requests.length);
      current = { kind: 'this-pc', id: 'pc' };
      await desk.sync();
      t.ok('あとでを選ぶと手元だけに戻る', desk.localOnly() && !desk.current() && !plus.requests.length);
      team = 'A';
      await desk.sync();
      t.ok('個人はこの PC でも、共有ホストなしで組織の一覧が出る', await until(() => names(desk, 'channel') === 'A')
        && plus.workspace === 'A' && storedDirectory(desk, { channels: [], bots: [] }).bots[0]?.name === 'A'
        && desk.withHeadings([])[0]?.status === 'A');
      plus.workspace = null;
      t.ok('組織への書き込みの断りをそのまま返す', await desk.addHeading('new').catch(e => e.code) === 'FORBIDDEN' && plus.workspace === 'A');
      t.ok('組織の写しからルーティンを読む', storedRoutines(desk)[0]?.name === 'A');
      team = 'B';
      const switching = desk.sync();
      t.ok('次の組織が届く前に前の組織を隠す', !desk.current() && !desk.withHeadings([]).length);
      t.ok('切り替え中は前の組織のルーティンを出さない', storedRoutines(desk) === null);
      await switching;
      t.ok('同じ id でも次の組織だけを出す', await until(() => names(desk, 'channel') === 'B'));
      t.ok('同じ ID のルーティンも今の組織の写しだけを使う', storedRoutines(desk).map(r => r.name).join() === 'B');
      team = 'hidden';
      await desk.sync();
      t.ok('移行後に読める物が 0 件の組織でも元に戻らない', await until(() => names(desk, 'channel') === ''));
      team = 'old';
      await desk.sync();
      t.ok('未移行の組織はホストから読む', await until(() => plus.workspace === 'old') && !desk.current());
      team = null;
      plus.requests.length = 0;
      current = { kind: 'plus', id: 'plus:another' };
      await desk.sync();
      t.ok('別の人の Plus は読まない', desk.localOnly() && !plus.requests.length);
      current = { kind: 'server', id: 'server:another' };
      await desk.sync();
      t.ok('別の中継は読まない', desk.localOnly());
      current = { kind: 'plus', id: 'plus:u1' };
      await desk.sync();
      t.ok('保存先を切り替えると Plus に替わる', await until(() => names(desk, 'channel') === 'Plus の部屋'), String(names(desk, 'channel')));

      // 一覧の行と同じ線を分け合う。片方がやめても、もう片方には届き続ける
      current = null;
      await desk.sync();
      t.ok('ホストに届かなければ最後の保存先を使う', names(desk, 'channel') === 'Plus の部屋');
      current = relay;
      signedIn = false;
      await desk.sync();
      await until(() => names(desk, 'channel') === '改名');
      const [{ key }] = await bridge.list();
      let calls = 0;
      const off = bridge.onChange(changed => { if (changed === key) calls++; });
      await bridge.watch(key, true);
      t.ok('後から頼んだ方にも、つながった合図が出る', await until(() => calls > 0));
      t.ok('合図の線は 1 本', own.streams() === 1, String(own.streams()));
      await bridge.watch(key, false);
      const before = calls;
      own.poke();
      t.ok('片方がやめても、もう片方には届く', own.streams() === 1 && await until(() => calls > before));
      off();
      desk.close();
      t.ok('全部がやめると線を閉じる', await until(() => own.streams() === 0), String(own.streams()));
      t.ok('知らない呼び名は断る', (await bridge.call(key, 'constructor', {})).code === 'NOT_FOUND');
    }
  } finally {
    for (const items of opened) items.close();
    for (const store of stores) store.close?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
