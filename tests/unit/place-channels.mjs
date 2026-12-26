// チャンネルの定義の正本: 前の形から移す（core/place/kinds/channel.mjs の readOld・adoptHome）と、2 つのホストで同じ定義を見ること。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createChannelService } from '../../core/channels/service.mjs';
import { adoptHome, readOld, upgradeOld } from '../../core/place/kinds/channel.mjs';
import { parseWrite } from '../../relay/items/contract.mjs';
import { memoryPlaces, memoryStore, putChannel } from '../lib/places.mjs';

export const name = 'place-channels';
export const title = 'チャンネルの定義の正本: 前の形から移す・2 つのホストで改名と削除が伝わる・作業フォルダーはホストごと・保存先を替えても手元の投稿は残る・一時チャットは 1 つ';

const HUMAN = { kind: 'human' };
const TEAM = 'w_team';
const until = async (check) => {
  for (let i = 0; i < 200; i++) { if (await check()) return true; await new Promise((r) => setTimeout(r, 10)); }
  return false;
};
const exists = (file) => fs.stat(file).then(() => true, () => false);

export default async function (t) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'place-channels-'));
  const open = [];
  try {
    // ================================================================ readOld
    const old = path.join(tmp, 'old');
    await fs.mkdir(path.join(old, 'channels'), { recursive: true });
    const base = { purpose: '', members: [], memo: '', createdAt: 100, lastPostAt: 900 };
    const channels = [
      { ...base, id: 'c_room', kind: 'channel', name: 'room', cwd: '/work', budget: 3, notify: false, later: 'x' },
      { ...base, id: 'c_home', kind: 'channel', name: 'home', home: true },
      { ...base, id: 'c_dm', kind: 'dm', name: 'Owl', botId: 'b_owl', members: ['b_owl'] },
      { ...base, id: 'c_team', kind: 'channel', name: 'team', workspaceId: TEAM, createdBy: 'u_member', people: [{ uid: 'u_member', addedBy: null, addedAt: 120 }] },
      { ...base, id: 'c_teamdm', kind: 'dm', name: 'Fox', botId: 'b_fox', members: ['b_fox'], createdBy: 'u_member' },
      { ...base, id: 'c_direct', kind: 'direct', name: 'DM', workspaceId: TEAM, people: [{ uid: 'u_member', addedBy: null, addedAt: 1 }, { uid: 'u_other', addedBy: null, addedAt: 1 }] },
    ];
    const set = [{ id: 's1', name: 'レビュー' }];
    await fs.writeFile(path.join(old, 'channels', 'index.json'), JSON.stringify({ version: 1, channels, reads: { c_room: { readAt: 800, mentionAt: 0 } } }));
    await fs.writeFile(path.join(old, 'channels', 'thread-statuses.json'), JSON.stringify({ version: 1, threadStatusVersion: 1, threadStatuses: { c_room: set } }));
    await fs.writeFile(path.join(old, 'bots.json'), JSON.stringify({ bots: [{ id: 'b_owl' }, { id: 'b_fox', workspaceId: TEAM }] }));
    const mine = await readOld(old, {});
    const team = await readOld(old, { workspaceId: TEAM, ownerUid: 'u_owner' });
    const dataOf = (writes, id) => writes.find((w) => w.id === id)?.data;
    t.ok('readOld: ワークスペースごとに分かれる。DM は、欄が無ければ bot の持ち主に従う',
      mine.map((w) => w.id).join() === 'c_room,c_home,c_dm' && team.map((w) => w.id).join() === 'c_team,c_teamdm,c_direct', JSON.stringify([mine, team]));
    const room = dataOf(mine, 'c_room');
    t.ok('readOld: 作業フォルダー・時刻・使っていない欄を落とし、状態の組と知らない欄を持っていく',
      !['cwd', 'budget', 'lastPostAt', 'workspaceId', 'id'].some((key) => key in room) && room.later === 'x' && room.notify === false && JSON.stringify(room.statuses) === JSON.stringify(set)
      && dataOf(mine, 'c_home').statuses === null && dataOf(mine, 'c_home').home === true);
    const uids = (id) => dataOf(team, id).people.map((p) => p.uid).join();
    t.ok('readOld: 組織の分は、オーナーも含めて見える人を全員書く。人どうしの DM は 2 人だけ',
      uids('c_team') === 'u_owner,u_member' && uids('c_teamdm') === 'u_owner,u_member' && uids('c_direct') === 'u_member,u_other');
    let refused = null;
    try { parseWrite({ items: mine }, { workspaceId: null, ownerUid: 'u_owner' }); parseWrite({ items: team }, { workspaceId: TEAM, ownerUid: 'u_owner' }); } catch (e) { refused = e; }
    t.ok('readOld の返りは、置き場がそのまま受け取れる', refused === null, String(refused?.message));
    t.ok('readOld: 組織の分は、オーナーが分からなければ投げる', await readOld(old, { workspaceId: TEAM }).then(() => false, () => true));
    t.ok('readOld: チャンネルの無い置き場は空', (await readOld(path.join(tmp, 'none'), {})).length === 0);

    // 前の版のフォルダーが残っている置き場から、移した後に開く
    const moved = path.join(tmp, 'moved');
    await fs.mkdir(path.join(moved, 'channels'), { recursive: true });
    await fs.writeFile(path.join(moved, 'channels', 'index.json'), JSON.stringify({ version: 1, channels: [
      { ...base, id: 'c_0000000fixed0', kind: 'channel', name: 'fixed', cwd: '/work/fixed', threadFolders: [{ id: 'f1', name: 'あとで', threadIds: [] }] },
      { ...base, id: 'c_00000000free0', kind: 'channel', name: 'free', cwd: null },
    ], reads: {} }));
    await upgradeOld(moved);
    const movedPlaces = memoryPlaces();
    const writes = await readOld(moved, {});
    await movedPlaces.of(null).write(() => writes);
    const cwds = async () => {
      const service = createChannelService({ dir: path.join(moved, 'channels'), places: movedPlaces, listBots: async () => [] });
      try {
        await service.start();
        const seen = (await service.list()).map((c) => c.cwd);
        await service.post({ channelId: 'c_00000000free0', text: 'host.json を書かせる' }, HUMAN);
        return JSON.stringify(seen);
      } finally { await service.close(); }
    };
    const firstOpen = await cwds();
    const secondOpen = await cwds();
    t.ok('移した後も、前の形の作業フォルダーがそのまま残る（開き直しても）', firstOpen === JSON.stringify(['/work/fixed', null]) && secondOpen === firstOpen, firstOpen + secondOpen);
    t.ok('作業フォルダーのパスは、正本へ書かない', !JSON.stringify(movedPlaces.all('channel')).includes('/work/fixed'));

    // ================================================================ 2 つのホスト
    const store = memoryStore();
    const host = async (label, places = memoryPlaces(store)) => {
      const events = [];
      const dir = path.join(tmp, label);
      const service = createChannelService({ dir: path.join(dir, 'channels'), places, emit: (e) => events.push(e), listBots: async () => [] });
      open.push(service);
      await service.start();
      return { service, events, dir, places };
    };
    const a = await host('a'), b = await host('b');
    const made = await a.service.create({ name: 'dev' }, HUMAN);
    const nameOnB = async () => (await b.service.list()).find((c) => c.id === made.id)?.name;
    t.ok('片方で作ったチャンネルが、もう片方の一覧に出る', await until(async () => await nameOnB() === 'dev'));
    b.events.length = 0;
    await a.service.update({ channelId: made.id, name: 'renamed' }, HUMAN);
    t.ok('片方の改名が、もう片方の channels.list に出る', await until(async () => await nameOnB() === 'renamed'));
    t.ok('もう片方の画面へも知らせる', await until(() => b.events.some((e) => e.type === 'channelsChanged' && e.channel?.name === 'renamed')));
    await b.service.organizeThreads({ channelId: made.id, action: 'createStatus', name: 'レビュー' });
    t.ok('状態の組も同じ物を見る', await until(async () => (await a.service.get({ channelId: made.id })).threadStatuses[0]?.name === 'レビュー'));

    // 作業フォルダーは、ホストごとの設定
    const cwdOf = async (h) => (await h.service.get({ channelId: made.id })).cwd;
    const savedCwd = async (h, id) => JSON.parse(await fs.readFile(path.join(h.dir, 'channels', 'host.json'), 'utf8')).cwd[id];
    b.events.length = 0;
    const changed = await a.service.update({ channelId: made.id, cwd: '/work/a' }, HUMAN);
    t.ok('片方で作業フォルダーを決めても、もう片方の値と画面は変わらない', changed.cwd === '/work/a' && await cwdOf(a) === '/work/a' && await cwdOf(b) === null
      && a.events.at(-1).channel?.cwd === '/work/a' && !b.events.length);
    await b.service.update({ channelId: made.id, cwd: '/work/b', purpose: 'b から' }, HUMAN);
    await until(async () => (await a.service.get({ channelId: made.id })).purpose === 'b から');
    t.ok('2 台で別々の作業フォルダーを持てる', await cwdOf(a) === '/work/a' && await cwdOf(b) === '/work/b' && (await a.service.list()).find((c) => c.id === made.id).cwd === '/work/a');
    t.ok('どちらのパスも、正本には無い', !JSON.stringify(a.places.all('channel')).includes('/work/'));
    const refusedUpdate = await a.service.update({ channelId: made.id, cwd: '/work/c', name: '' }, HUMAN).then(() => false, () => true);
    t.ok('断られた変更では、作業フォルダーも変わらない', refusedUpdate && await cwdOf(a) === '/work/a');
    const brief = await a.service.create({ name: 'brief', cwd: '/work/brief' }, HUMAN);
    await a.service.update({ channelId: brief.id, cwd: null }, HUMAN);
    t.ok('作る時に決められ、null で外せる', brief.cwd === '/work/brief' && (await a.service.get({ channelId: brief.id })).cwd === null && await savedCwd(a, brief.id) === undefined);

    // 同じ時に別の欄を直しても、どちらも残る
    await Promise.all([a.service.update({ channelId: made.id, purpose: 'A の目的' }, HUMAN), b.service.update({ channelId: made.id, memo: 'B の決まり' }, HUMAN)]);
    t.ok('2 つのホストが同時に別の欄を直しても、どちらも残る', await until(async () => {
      const [x, y] = await Promise.all([a, b].map((h) => h.service.get({ channelId: made.id })));
      return [x, y].every((c) => c.purpose === 'A の目的' && c.memo === 'B の決まり');
    }));

    const posted = await b.service.post({ channelId: made.id, text: 'B の投稿' }, HUMAN);
    const log = path.join(b.dir, 'channels', `${made.id}.jsonl`);
    t.ok('投稿と最後の投稿の時刻は、書いたホストにだけある', await exists(log) && !await exists(path.join(a.dir, 'channels', `${made.id}.jsonl`))
      && (await b.service.get({ channelId: made.id })).lastPostAt === posted.at && (await a.service.get({ channelId: made.id })).lastPostAt === made.createdAt);
    await a.service.archive({ channelId: made.id, on: true }, HUMAN);
    await a.service.deleteChannel({ channelId: made.id }, HUMAN);
    t.ok('片方で消すと、もう片方の一覧からも消え、投稿の記録も片付く', await until(async () => await nameOnB() === undefined && !await exists(log)));
    t.ok('消したホストでも、もう片方でも、作業フォルダーの値が消える', await until(async () => await savedCwd(a, made.id) === undefined && await savedCwd(b, made.id) === undefined));

    const shared = await a.service.create({ name: 'team', workspaceId: TEAM }, { kind: 'human', uid: 'u_owner' });
    b.places.of(TEAM);
    await until(async () => (await b.service.list()).some((c) => c.id === shared.id));
    await b.service.update({ channelId: shared.id, cwd: '/work/team' }, HUMAN);
    await b.service.post({ channelId: shared.id, text: '組織の投稿' }, { kind: 'human', uid: 'u_owner' });
    await a.service.archive({ channelId: shared.id, on: true }, HUMAN);
    await a.service.deleteChannel({ channelId: shared.id }, HUMAN);
    await until(async () => !(await b.service.list()).some((c) => c.id === shared.id));
    await b.service.close();
    t.ok('組織のチャンネルが一覧から消えても、手元の投稿の記録は残す。作業フォルダーの値は消す', await exists(path.join(b.dir, 'channels', `${shared.id}.jsonl`)) && await savedCwd(b, shared.id) === undefined);
    Object.assign(b, await host('b', b.places));

    const [homeA, homeB] = await Promise.all([a.service.ensureHome(), b.service.ensureHome()]);
    t.ok('一時チャットは、2 つのホストが同時に作っても 1 つ', homeA.id === homeB.id && await until(async () => (await Promise.all([a, b].map((h) => h.service.home()))).every((c) => c.id === homeA.id)), JSON.stringify([homeA, homeB]));

    const bot = { id: 'b_owl', name: 'Owl' };
    const dms = await Promise.all([a.service.createDm({ bot }), b.service.createDm({ bot })]);
    t.ok('bot との DM も、同時に作って 1 つ', dms[0].id === dms[1].id, JSON.stringify(dms));

    // ================================================================ 保存先を替える
    const hostJson = async (dir) => JSON.parse(await fs.readFile(path.join(dir, 'channels', 'host.json'), 'utf8'));
    const logOf = (h, id) => path.join(h.dir, 'channels', `${id}.jsonl`);
    const emptyStore = () => memoryStore();
    const otherStore = async () => { const place = memoryStore(); await putChannel(memoryPlaces(place), { id: 'c_00000000other', kind: 'channel', name: 'other', createdAt: 1 }); return place; };
    /** 同じ id の物が、昔消されている置き場 */
    const deletedStore = async (id) => {
      const place = memoryStore(), old = memoryPlaces(place);
      await putChannel(old, { id, kind: 'channel', name: 'old', createdAt: 1 });
      await old.of(null).write((mirror) => [mirror.change('channel', id, null)]);
      return place;
    };
    for (const [label, storeOf] of [['ほかの人の保存先', otherStore], ['誰のデータも開いていない状態（ログアウト）', emptyStore], ['同じ物が昔消されている保存先', deletedStore]]) {
      const home = memoryStore();
      const h = await host(`switch-${storeOf.name}`, memoryPlaces(home));
      const kept = await h.service.create({ name: 'kept', cwd: '/work/kept' }, HUMAN);
      const post = await h.service.post({ channelId: kept.id, text: '残る投稿' }, HUMAN);
      await h.service.threads.update(kept.id, post.id, { title: '残る題' });
      const next = await storeOf(kept.id);
      h.events.length = 0;
      // host.json への書き込みを並べて、直した合図の処理を、保存先が替わった後まで待たせる
      const busy = Array.from({ length: 8 }, (_, i) => h.service.markRead({ channelId: kept.id, at: i + 1 }));
      await new Promise((r) => setImmediate(r));
      const mirror = h.places.of(null);
      await mirror.write((m) => [m.change('channel', kept.id, { ...m.get('channel', kept.id).data, purpose: '直した' })]);
      const late = !h.events.length;
      await mirror.switchTo('next', next);
      await Promise.allSettled(busy);
      await h.service.close();
      const saved = await hostJson(h.dir);
      t.ok(`直した直後に${label}へ替えても、投稿と作業フォルダーが残る`, late && await exists(logOf(h, kept.id)) && saved.cwd[kept.id] === '/work/kept' && !saved.gone.length, JSON.stringify([late, saved]));
      t.ok(`${label}へ替えた時、消えたとは知らせない`, h.events.some((e) => e.type === 'channelsChanged') && !h.events.some((e) => e.removed), JSON.stringify(h.events));
      await mirror.switchTo('home', home);
      const back = await host(`switch-${storeOf.name}`, h.places);
      const read = await back.service.read({ channelId: kept.id, threadId: post.id });
      t.ok(`${label}から戻ると、投稿・スレッドの題・作業フォルダーがそのまま見える`, read.posts[0]?.text === '残る投稿' && read.threads[0]?.title === '残る題' && (await back.service.get({ channelId: kept.id })).cwd === '/work/kept');
    }
    {
      const h = await host('logout');
      const kept = await h.service.create({ name: 'logout', cwd: '/work/logout' }, HUMAN);
      await h.service.post({ channelId: kept.id, text: '残る投稿' }, HUMAN);
      const busy = h.service.update({ channelId: kept.id, purpose: '直した' }, HUMAN);
      await h.places.of(null).connect(null);
      await busy.catch(() => {});
      await h.service.close();
      t.ok('つながりだけが切れても残る', await exists(logOf(h, kept.id)) && (await hostJson(h.dir)).cwd[kept.id] === '/work/logout');
    }

    // 片付けの途中で落ちた後
    {
      const home = memoryStore();
      const places = memoryPlaces(home);
      const dir = path.join(tmp, 'crashed');
      let crash = true;
      const cleaned = [];
      const start = async () => {
        const service = createChannelService({ dir: path.join(dir, 'channels'), places, listBots: async () => [], hooks: { deletingChannel: async (id) => { cleaned.push(id); if (crash) throw new Error('落ちた'); } } });
        await service.start();
        return service;
      };
      let service = await start();
      const gone = await service.create({ name: 'gone', cwd: '/work/gone' }, HUMAN);
      await service.post({ channelId: gone.id, text: '投稿' }, HUMAN);
      const other = memoryPlaces(home);
      await until(() => other.of(null).get('channel', gone.id));
      await other.of(null).write((m) => [m.change('channel', gone.id, null)]);
      await until(() => cleaned.length === 1);
      await service.close();
      const log = path.join(dir, 'channels', `${gone.id}.jsonl`);
      t.ok('片付けの途中で失敗すると、印が残る', (await hostJson(dir)).gone.join() === gone.id && await exists(log));

      crash = false;
      await places.of(null).switchTo('empty', memoryStore());
      service = await start();
      await service.close();
      t.ok('その物が無いだけの保存先で起動しても、片付けない', cleaned.length === 1 && await exists(log) && (await hostJson(dir)).gone.join() === gone.id);

      const alive = memoryStore();
      await putChannel(memoryPlaces(alive), { id: gone.id, kind: 'channel', name: 'alive', createdAt: 1 });
      await places.of(null).switchTo('alive', alive);
      service = await start();
      const seen = await service.read({ channelId: gone.id });
      await service.close();
      t.ok('その物がある保存先で起動すると、片付けずに印を外す', cleaned.length === 1 && seen.posts.length === 1 && !(await hostJson(dir)).gone.length && (await hostJson(dir)).cwd[gone.id] === '/work/gone');

      const file = path.join(dir, 'channels', 'host.json');
      await fs.writeFile(file, JSON.stringify({ ...await hostJson(dir), gone: [gone.id] }));
      await places.of(null).switchTo('home', home);
      service = await start();
      await service.close();
      t.ok('消された印のある保存先で起動すると、続きを片付ける', cleaned.length === 2 && !await exists(log) && !(await hostJson(dir)).gone.length && !(gone.id in (await hostJson(dir)).cwd));

      // 片付けている間に、保存先が替わる
      const mid = await (service = await start()).create({ name: 'mid' }, HUMAN);
      await service.post({ channelId: mid.id, text: '投稿' }, HUMAN);
      await service.close();
      const slow = createChannelService({ dir: path.join(dir, 'channels'), places, listBots: async () => [], hooks: { deletingChannel: async () => { await places.of(null).switchTo('empty', memoryStore()); cleaned.push('mid'); } } });
      await slow.start();
      await until(() => other.of(null).get('channel', mid.id));
      await other.of(null).write((m) => [m.change('channel', mid.id, null)]);
      await until(() => cleaned.includes('mid'));
      await slow.close();
      t.ok('片付けている間に保存先が替わったら、そこで止める', await exists(path.join(dir, 'channels', `${mid.id}.jsonl`)));
    }

    // この PC で人が消す途中で、保存先が替わる・つながらなくなる
    {
      const home = memoryStore();
      const places = memoryPlaces(home);
      const dir = path.join(tmp, 'delete');
      let before = async () => {}, during = async () => {};
      const service = createChannelService({ dir: path.join(dir, 'channels'), places, listBots: async () => [], hooks: { refuseChannelDelete: () => before(), deletingChannel: () => during() } });
      await service.start();
      const doomed = async (name) => {
        const { id } = await service.create({ name }, HUMAN);
        await service.post({ channelId: id, text: '投稿' }, HUMAN);
        await service.archive({ channelId: id, on: true }, HUMAN);
        await places.of(null).write((m) => [m.change('routine', `r_${name}`, { name, botId: 'b_1', channelId: id, hostId: 'h1', prompt: 'x', trigger: {}, mode: '', approvalTimeoutMin: 5, notify: 'all', paused: false, createdBy: HUMAN, createdAt: 1 })]);
        return id;
      };
      const routine = (name) => places.of(null).get('routine', `r_${name}`);
      const remove = (channelId) => service.deleteChannel({ channelId }, HUMAN).then(() => null, (e) => e.code);
      const log = (id) => exists(path.join(dir, 'channels', `${id}.jsonl`));
      const goHome = () => places.of(null).switchTo('home', home);

      const offline = await doomed('offline');
      await places.of(null).connect(null);
      t.ok('つながらない間に消そうとすると、投稿に触らずに断る', await remove(offline) === 'OFFLINE' && await log(offline) && !(await hostJson(dir)).gone.length);
      await places.of(null).connect(home);

      const started = await doomed('started');
      before = () => places.of(null).switchTo('empty', memoryStore());
      const refused = await remove(started);
      before = async () => {};
      await goHome();
      t.ok('消し始めた直後に保存先が替わったら、何も消さずに断る', refused === 'CHANNEL_NOT_FOUND' && await log(started) && !(await hostJson(dir)).gone.length && (await service.get({ channelId: started }))?.id === started && Boolean(routine('started')), refused);

      const halfway = await doomed('halfway');
      const copy = memoryStore();
      await putChannel(memoryPlaces(copy), { id: halfway, kind: 'channel', name: 'halfway', createdAt: 1 });
      await memoryPlaces(copy).of(null).write((m) => [m.change('routine', 'r_halfway', routine('halfway').data)]);
      during = () => places.of(null).switchTo('copy', copy);
      await remove(halfway);
      during = async () => {};
      t.ok('片付けている間に、同じチャンネルのある保存先へ替わったら、そこの物も投稿も消さない', Boolean(routine('halfway')) && Boolean(await service.get({ channelId: halfway })) && await log(halfway));
      await goHome();
      t.ok('消した時の保存先では、チャンネルとルーティンが 1 回で消えている', !routine('halfway') && !places.of(null).get('channel', halfway));
      t.ok('途中で替わらなければ、投稿まで消える', await remove(started) === null && !await log(started) && !routine('started') && !(await hostJson(dir)).gone.includes(started));
      await service.close();
    }

    // ================================================================ 後から足したホストの一時チャットの付け替え
    const own = path.join(tmp, 'late');
    const latePlaces = memoryPlaces();
    await putChannel(latePlaces, { id: 'c_0000000oldhome', kind: 'channel', home: true, name: 'home', createdAt: 1 });
    const late = createChannelService({ dir: path.join(own, 'channels'), places: latePlaces, listBots: async () => [] });
    await late.start();
    const lateHome = await late.ensureHome();
    const root = await late.post({ channelId: lateHome.id, text: '後から足したホストの話' }, HUMAN);
    await late.post({ channelId: lateHome.id, threadId: root.id, text: '続き' }, HUMAN);
    await late.threads.update(lateHome.id, root.id, { title: '題' });
    const { readAt } = await late.markRead({ channelId: lateHome.id, at: root.at });
    await late.close();
    adoptHome(own, { from: lateHome.id, to: homeA.id });
    adoptHome(own, { from: lateHome.id, to: homeA.id });   // やり直しても同じ
    const joined = createChannelService({ dir: path.join(own, 'channels'), places: memoryPlaces(store), listBots: async () => [] });
    open.push(joined);
    await joined.start();
    await until(async () => await joined.home());
    const { posts } = await joined.read({ channelId: homeA.id, threadId: root.id });
    const { threads } = await joined.threadIndex({ channelId: homeA.id, perChannel: 50 });
    t.ok('足したホストのスレッド・投稿・既読が、置き場の一時チャットの物になる', posts.length === 2 && threads.some((th) => th.threadId === root.id && th.title === '題')
      && (await joined.readPosition({ channelId: homeA.id })) === readAt && !await exists(path.join(own, 'channels', `${lateHome.id}.jsonl`)), JSON.stringify([posts, threads, readAt, await joined.readPosition({ channelId: homeA.id })]));

    // 動いている間の付け替え。このホストには、寄せる先のスレッドがもうある
    const [here, there] = [memoryPlaces(), memoryPlaces()], oldId = 'c_0000000busyhome', newId = homeA.id;
    await putChannel(here, { id: oldId, kind: 'channel', home: true, name: 'home', createdAt: 1 });
    await putChannel(there, { id: newId, kind: 'channel', home: true, name: 'home', createdAt: 1 });
    let now = here;
    const busyPlaces = Object.fromEntries(Object.keys(here).map((op) => [op, (...args) => now[op](...args)]));
    const busyDir = path.join(tmp, 'busy'), busy = createChannelService({ dir: path.join(busyDir, 'channels'), places: busyPlaces, listBots: async () => [] });
    open.push(busy);
    await busy.start();
    const first = await busy.post({ channelId: oldId, text: '元の話' }, HUMAN);
    await busy.threads.update(oldId, first.id, { title: '元の題' });
    await fs.writeFile(path.join(busyDir, 'channels', `${newId}.jsonl`), `${JSON.stringify({ op: 'post', post: { ...first, id: 'p_before', channelId: newId, text: '前からの話' } })}`);
    now = there;
    const queued = [];
    await busy.adopt(oldId, newId, async () => {
      queued.push(busy.post({ channelId: oldId, threadId: first.id, text: '付け替えの間の返信' }, HUMAN).catch((e) => e));
      await new Promise((resolve) => setTimeout(resolve, 20));
      adoptHome(busyDir, { from: oldId, to: newId });
    });
    const late1 = await queued[0], late2 = await busy.post({ channelId: oldId, threadId: first.id, text: '付け替えた後の返信' }, HUMAN);
    const after = async (service) => (await service.read({ channelId: newId, threadId: first.id })).posts.map((p) => p.text).join();
    const want = '元の話,付け替えの間の返信,付け替えた後の返信';
    t.ok('動いている間に付け替えても、前からのスレッドが残り、元の id で書きに来た投稿も今のチャンネルに入る', await after(busy) === want
      && (await busy.read({ channelId: newId, threadId: 'p_before' })).posts[0]?.text === '前からの話' && busy.threads.peek(oldId, first.id)?.title === '元の題', `${await after(busy)} ${late1?.message ?? ''} ${late2?.id}`);
    await busy.close();
    const again = createChannelService({ dir: path.join(busyDir, 'channels'), places: busyPlaces, listBots: async () => [] });
    open.push(again);
    await again.start();
    t.ok('起動し直しても同じ', await after(again) === want && (await again.threads.get(newId, first.id))?.title === '元の題' && !await exists(path.join(busyDir, 'channels', `${oldId}.jsonl`)), await after(again));
  } finally {
    for (const service of open) await service.close();
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}
