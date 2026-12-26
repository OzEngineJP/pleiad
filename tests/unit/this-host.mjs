// このホストを指す id（core/place/this-host.mjs）: 動いている間の初めてのログイン・人の交代・元の人に戻る・この PC の登録し直し。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createBotStore } from '../../core/bots/store.mjs';
import { createBotTodos } from '../../core/place/kinds/todo.mjs';
import { openThisHost, THIS_HOST_FILE, thisHostIn } from '../../core/place/this-host.mjs';
import { createRoutineStore } from '../../core/routines/store.mjs';
import { botHostId } from '../../relay/items/contract.mjs';
import { SAMPLES } from '../../relay/items/conformance.mjs';
import { createMirror } from '../../relay/items/mirror.mjs';
import { memoryPlaces, memoryStore } from '../lib/places.mjs';
import { openTeamPlace } from '../lib/team-place.mjs';

export const name = 'this-host';
export const title = 'このホストの id: 初めてのログイン・人の交代・元の人に戻る・登録し直しで、誰の印を付け替えるか';

const ORG = 'org';
const SECRET = '秘密の名前';

export default async function (t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'this-host-'));
  const opened = [];
  let serial = 0;

  /** チームの置き場を、who の今の資格で見る */
  const seenBy = (team, who) => ({
    read: async (scope, _viewer, page) => team.place.read(scope, await team.as(who), page),
    write: async (scope, _viewer, items) => team.place.write(scope, await team.as(who), items),
    watch: async (scope, _viewer, onChange) => team.place.watch(scope, await team.as(who), onChange),
  });

  /** 1 台の PC。key.person・key.id を変えて follow すると、ログイン・鍵の作り直しになる。follow: false は、まだ鍵を読んでいない起動の途中 */
  async function openPc({ dir = path.join(root, String(++serial)), store = memoryStore(), team = null, who = null, person = null, id = null, ready, follow = true, retryMs } = {}) {
    await fs.mkdir(dir, { recursive: true });
    const personal = memoryPlaces(store), org = team && createMirror({ key: ORG, scope: team.scope, viewer: { uid: 'u' }, onError() {} });
    await personal.of(null).write(() => []);
    await org?.connect(seenBy(team, who));
    const places = {
      ...personal,
      of: workspaceId => (workspaceId === null ? personal.of(null) : org),
      all: kind => [...personal.all(kind), ...(org?.list(kind) ?? []).map(item => ({ workspaceId: ORG, ...item }))],
      workspaces: () => (org ? [null, ORG] : [null]),
    };
    const key = { person, id, error: null }, log = [];
    const thisHost = await openThisHost({ dataDir: dir, places, person: () => key.person, stableId: 'stable', ready, retryMs, log: line => log.push(line),
      keyId: async () => { if (key.error) throw key.error; return key.id; } });
    if (follow) await thisHost.follow();
    const marks = { hostId: thisHost.hostId, isThisHost: thisHost.isThisHost };
    const bots = createBotStore({ dataDir: dir, places, ...marks }), routines = createRoutineStore({ dataDir: dir, places, ...marks }), todos = createBotTodos(places, marks);
    await bots.load();
    await routines.load();
    const pc = {
      dir, store, places, key, log, thisHost, bots, routines, todos,
      /** bot・フォルダー・ルーティン・ToDo を 1 つずつ作る。どれも今の id が付く */
      async fill(mark, workspaceId = null) {
        await bots.put({ id: mark, name: `${SECRET} ${mark}`, backend: 'claude', mode: 'ask', folders: [{ path: `/${mark}`, access: 'rw' }], ...(workspaceId ? { workspaceId } : {}) });
        await routines.put({ ...SAMPLES.routine, id: `${mark}-r`, name: SECRET, botId: mark, prompt: 'x', trigger: { kind: 'daily', at: '09:00' } }, workspaceId);
        const followUp = { type: 'concern', botId: mark, id: mark, status: 'open', wakeOn: { thread: 'p1' } };
        await todos.write(mark, () => ({ removed: [], items: [{ id: `${mark}-t`, text: SECRET, status: 'todo', order: 1, external: { followUp } }] }));
      },
      /** 置き場に付いている印 */
      marks(mark, workspaceId = null) {
        const at = places.of(workspaceId), todo = at.get('todo', `${mark}-t`)?.data;
        return [at.get('bot', mark)?.data.usualHostId, at.list('bot_host').filter(row => row.data.botId === mark).map(row => row.data.hostId).join('+'),
          at.get('routine', `${mark}-r`)?.data.hostId, todo?.h, todo?.external.followUp.threadHostId].join();
      },
      /** このホストの物として動くか */
      runs(mark) {
        const bot = bots.get(mark), routine = routines.get(`${mark}-r`);
        return [bot?.onMainHost, bot?.folders[0]?.path === `/${mark}`, Boolean(routine) && routines.isOwn(routine)].join();
      },
      saved: async () => JSON.parse(await fs.readFile(path.join(dir, THIS_HOST_FILE), 'utf8')),
      async change(next) { Object.assign(key, next); await thisHost.follow(); },
      async close() { await thisHost.close(); for (const workspaceId of places.workspaces()) try { places.of(workspaceId).close(); } catch { /* もう閉じた */ } },
    };
    opened.push(pc);
    return pc;
  }
  const all = id => Array(5).fill(id).join();

  {
    const pc = await openPc({ id: 'key', follow: false, retryMs: 50 }), blocked = path.join(pc.dir, THIS_HOST_FILE);
    await fs.mkdir(blocked);
    await pc.thisHost.follow();
    const failed = pc.log.some(line => line.startsWith('could not save'));
    await fs.rmdir(blocked);
    let saved = null;
    for (const end = Date.now() + 5000; !saved && Date.now() < end; await new Promise(resolve => setTimeout(resolve, 20))) saved = await pc.saved().catch(() => null);
    t.ok('覚えるファイルを書けなければ、後で書き直す', failed && saved?.people[saved.now].id === 'key', JSON.stringify({ saved, log: pc.log }));
  }
  const OWN = 'true,true,true', NOT_OWN = 'false,false,false';

  try {
    // ---- 動いている間の、初めてのログイン
    {
      const pc = await openPc();
      await pc.fill('before');
      t.ok('鍵がまだ無ければ、PC の安定した id を付ける', pc.marks('before') === all('stable') && pc.runs('before') === OWN, pc.marks('before'));
      let told = 0;
      pc.thisHost.onChange(() => told++);
      await pc.change({ person: 'a', id: 'a1' });
      await pc.fill('after');
      t.ok('動いている間に初めてログインすると、再起動しなくても、前からの物も新しい物も今の id になる',
        pc.marks('before') === all('a1') && pc.marks('after') === all('a1') && pc.runs('before') === OWN && pc.thisHost.hostId() === 'a1' && told > 0, `${pc.marks('before')} / ${pc.marks('after')}`);
      t.ok('それまでの id は、初めてログインした人の物になる', JSON.stringify((await pc.saved()).people) === JSON.stringify({ a: { id: 'a1', was: [] } }));
    }
    {
      const pc = await openPc({ id: 'k1' });
      await pc.fill('one');
      await pc.change({ person: 'a' });
      const first = pc.marks('one');
      await pc.change({ person: 'b', id: 'b1' });
      t.ok('鍵を引き継いだ人の後にログインした人は、それを引き継がない', first === all('k1') && pc.marks('one') === all('k1') && pc.thisHost.hostId() === 'b1');
    }

    // ---- 人の交代と、元の人に戻る（どちらも書ける、同じ置き場で）
    {
      const pc = await openPc({ person: 'a', id: 'a1' });
      await pc.fill('of-a');
      await pc.change({ person: 'b', id: 'b1' });
      await pc.fill('of-b');
      t.ok('人が替わっても、前の人の印は付け替えない', pc.marks('of-a') === all('a1') && pc.runs('of-a') === NOT_OWN);
      t.ok('替わった後に書く物には、次の人の id が付く', pc.marks('of-b') === all('b1') && pc.runs('of-b') === OWN);
      await pc.change({ id: 'b2' });
      t.ok('次の人が登録し直しても、前の人の印は触らない', pc.marks('of-a') === all('a1') && pc.marks('of-b') === all('b2'));
      await pc.change({ person: 'a', id: 'a1' });
      t.ok('元の人に戻ると、元の id で続きから動き、次の人の印はそのまま',
        pc.runs('of-a') === OWN && pc.marks('of-a') === all('a1') && pc.runs('of-b') === NOT_OWN && pc.marks('of-b') === all('b2'));
      await pc.close();
      const again = await openPc({ dir: pc.dir, store: pc.store, person: 'b', id: 'b2' });
      await again.thisHost.follow();
      t.ok('止まっている間に人が替わっていても同じ', again.runs('of-b') === OWN && again.marks('of-a') === all('a1') && !again.log.length, again.log.join());
      const stopped = thisHostIn(await fs.readFile(path.join(pc.dir, THIS_HOST_FILE), 'utf8'));
      t.ok('止まっているホストのファイルからも、最後の人の id が読める', stopped.hostId() === 'b2' && stopped.isThisHost('b2') && !stopped.isThisHost('a1'));
      t.ok('ファイルが無い・壊れていれば、どの印もこのホストの物にしない', [null, '{'].every(text => thisHostIn(text).hostId() === null && !thisHostIn(text).isThisHost(null)));
    }

    // ---- 起動の途中: 鍵とログインは、まだ読めない
    {
      const pc = await openPc({ person: 'a', id: 'a1' });
      await pc.change({ person: 'b', id: 'b1' });
      await pc.fill('of-b');
      await pc.close();
      const before = await pc.saved(), again = await openPc({ dir: pc.dir, store: pc.store, id: 'x', follow: false });
      again.key.person = undefined;
      const early = again.runs('of-b');
      await again.fill('early');
      await again.thisHost.follow();
      t.ok('ログインを読む前は、最後に使っていた人の id で動き、ファイルも印も替えない', early === OWN && again.marks('early') === all('b1') && again.marks('of-b') === all('b1')
        && JSON.stringify(await again.saved()) === JSON.stringify(before), again.marks('early'));
      await again.change({ person: 'a', id: 'a1' });
      t.ok('読めたら別の人だった時も、前の人の印は付け替えない', again.thisHost.hostId() === 'a1' && again.marks('of-b') === all('b1') && JSON.stringify((await again.saved()).people) === JSON.stringify(before.people));
    }
    {
      const pc = await openPc({ id: 'k1', follow: false });
      pc.key.person = undefined;
      await pc.fill('old');
      const h = pc.thisHost.hostId(), memory = { ...SAMPLES.memory, botId: 'old', h };
      await pc.places.of(null).write(m => [m.change('memory', 'm1', memory), m.change('memory', 'm2', { ...memory, h: 'other' }), m.change('memory_use', 'm1', { botId: 'old', at: 1, h }),
        m.change('memory_log', 'l1', { ...SAMPLES.memory_log, botId: 'old', id: 'm1', h, before: memory, after: { ...memory, h: 'other' } })]);
      await pc.thisHost.follow();
      const untouched = await pc.saved().then(() => false, () => true);
      await pc.change({ person: null });
      const mark = (kind, id) => pc.places.of(null).get(kind, id).data;
      t.ok('覚えた id が無い最初の起動は PC の安定した id で始め、鍵を読めたら、記憶と履歴も含めて付け替える', untouched && h === 'stable' && pc.marks('old') === all('k1') && pc.runs('old') === OWN
        && [mark('memory', 'm1').h, mark('memory', 'm2').h, mark('memory_use', 'm1').h, mark('memory_log', 'l1').h, mark('memory_log', 'l1').before.h, mark('memory_log', 'l1').after.h].join() === 'k1,other,k1,k1,k1,other', pc.marks('old'));
    }
    {
      const pc = await openPc({ follow: false });
      const { thisHost } = pc;
      pc.key.id = new Promise(() => {});   // 答えない main
      void thisHost.follow();
      const ended = await Promise.race([thisHost.close().then(() => true), new Promise(resolve => setTimeout(resolve, 2000))]);
      t.ok('鍵の答えが来なくても、終われる', ended === true);
    }

    // ---- 登録し直し: 個人だけ
    {
      const pc = await openPc({ person: 'a', id: 'a1' });
      await pc.fill('mine');
      await pc.places.of(null).write(m => [m.change('bot_host', botHostId('mine', 'other'), { ...SAMPLES.bot_host, botId: 'mine', hostId: 'other' })]);
      await pc.change({ id: 'a2' });
      t.ok('登録し直すと、個人の物の印が今の id に替わり、ほかのホストの行は残る', pc.marks('mine') === ['a2', 'other+a2', 'a2', 'a2', 'a2'].join() && pc.runs('mine') === OWN, pc.marks('mine'));
      t.ok('付け替えが済めば、前の id はこのホストの物でなくなる', !pc.thisHost.isThisHost('a1') && !pc.log.length);
    }
    {
      const pc = await openPc({ person: 'a', id: 'a1' });
      await pc.fill('mine');
      const mirror = pc.places.of(null);
      await mirror.connect(null);
      await pc.change({ id: 'a2' });
      const cut = [pc.thisHost.hostId(), pc.runs('mine'), pc.marks('mine')].join(' ');
      await pc.change({ id: 'a3' });
      await pc.close();
      const again = await openPc({ dir: pc.dir, store: pc.store, person: 'a', id: 'a3', follow: false });
      const restarted = again.runs('mine');
      await again.thisHost.follow();
      t.ok('つながらない間に替わっても、id は先に進み、このホストの物として動き続ける', cut === `a2 ${OWN} ${all('a1')}` && restarted === OWN, cut);
      t.ok('つながった後（起動し直した後でも）に、残りを付け替える', again.marks('mine') === all('a3') && !again.thisHost.isThisHost('a1') && !again.thisHost.isThisHost('a2'), again.marks('mine'));
    }
    {
      const pc = await openPc({ person: 'a', id: 'a1' });
      await pc.fill('mine');
      await pc.change({ id: 'x', error: Object.assign(new Error(SECRET), { code: 'SECRET_LOCKED' }) });
      await pc.thisHost.follow();
      t.ok('鍵を読めない間は、覚えている id のまま。ログは 1 行', pc.thisHost.hostId() === 'a1' && pc.marks('mine') === all('a1') && pc.log.length === 1 && !pc.log[0].includes(SECRET), pc.log.join());
    }

    // ---- 登録し直し: チーム
    const inTeam = async (who, options = {}) => {
      const team = openTeamPlace(memoryStore()), uid = (await team.as(who)).uid;
      await seenBy(team, 'admin').write(team.scope, null, [{ kind: 'channel', id: 'c1', base: 0, data: { ...SAMPLES.channel, people: ['u-admin', 'u-one', 'u-two'].map(one => ({ uid: one, addedBy: null, addedAt: 1 })) } }]);
      const pc = await openPc({ team, who, person: uid, id: `host-${who}`, ...options });
      await pc.fill('mine');
      await pc.fill('ours', ORG);
      return { team, pc };
    };
    {
      const state = { registered: true };
      const { team, pc } = await inTeam('admin', { ready: () => state.registered });
      state.registered = false;
      await pc.change({ id: 'admin-2' });
      t.ok('管理者のホスト: 今の鍵の登録が済むまでは試さず、このホストの物として動き続ける', pc.runs('ours') === OWN && pc.marks('ours', ORG) === all('host-admin') && !pc.log.length, pc.marks('ours', ORG));
      await team.change('admin', { hostId: 'admin-2' });
      state.registered = true;
      await pc.thisHost.follow();
      t.ok('登録が済むと、個人の物もチームの物も付け替える', pc.marks('mine') === all('admin-2') && pc.marks('ours', ORG) === all('admin-2') && pc.runs('ours') === OWN && !pc.log.length, `${pc.marks('ours', ORG)} ${pc.log.join()}`);
    }
    {
      const { team, pc } = await inTeam('one');
      await team.change('one', { hostId: 'one-2' });
      await pc.change({ id: 'one-2' });
      t.ok('普通のメンバーのホスト: チームで断られても、個人の物は付け替わる', pc.marks('mine') === all('one-2') && pc.runs('mine') === OWN, pc.marks('mine'));
      t.ok('チームの古い印の物は、そのまま残る', pc.places.of(ORG).get('bot', 'ours').data.usualHostId === 'host-one' && pc.runs('ours').startsWith('false'));
      t.ok('断られたことは 1 行だけログに出し、題・名前・id を出さない', pc.log.length === 1 && pc.log[0].includes('FORBIDDEN') && ![SECRET, 'ours', 'host-one', 'one-2', ORG].some(word => pc.log[0].includes(word)), pc.log.join('\n'));
      await pc.fill('next', ORG);
      t.ok('覚える id は今の id に進み、以後のチームの物にも今の id が付く', pc.marks('next', ORG) === all('one-2') && JSON.stringify((await pc.saved()).people['u-one']) === JSON.stringify({ id: 'one-2', was: [] }), pc.marks('next', ORG));
      await pc.thisHost.follow();
      t.ok('断られた物を、試し続けない', pc.log.length === 1);
    }
  } finally {
    for (const pc of opened) await pc.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}
