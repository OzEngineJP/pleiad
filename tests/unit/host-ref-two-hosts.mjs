// 宛先を型で持ち、手元への既定をなくす（workspace-architecture §5.2）の確かめ。
//   #798 の監査（C1〜C31 会話の送信・設定・題・下書き・承認、H1〜H19 チャンネルの操作）の根は、宛先が分からないとき手元へ倒れること。
//   ここでは「2 つのホストが同じ 4 桁の会話 id を持つ」状態を作り、操作が正しいホストへだけ届き、
//   宛先が決まらないときは黙ってどこへも送らず NO_HOST（か ambiguous-id）で失敗することを確かめる。
//   - 自分のホストの ID は接続の hello（ready フレームの hostId）で知る。ホストごとに違い、'local' ではない
//   - hostOfSession・hostForRequest は、知らない宛先を推測しない
//   - 保管の鍵は placeKey(hostId, id) の 1 つの形。古い形の鍵は読まない
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../lib/server.mjs';
import { open as openWs } from '../lib/ws-client.mjs';
import { createHostRouter } from '../../web/host-router.mjs';
import { createChannelActions } from '../../web/ui/data/channel-actions.mjs';
import { createSideToolOperations } from '../../web/ui/data/side-tools.mjs';
import { createConversationRequests } from '../../web/ui/data/conversation-writes.mjs';
import { setOwnHostSource, ownHostIdOrNull, ownHostId, hostOrOwn, isOwnHost, isNoHost, hostIdOf, placeKey, parsePlaceKey, conversationRef, channelRef } from '../../web/host-ref.mjs';

export const name = 'host-ref-two-hosts';
export const title = '同じ 4 桁の会話 id を 2 つのホストが持っても、操作は正しいホストへ届く・宛先が無ければ NO_HOST（hello の hostId・placeKey）';

const OWN = 'ownhostownhostownhoqgp5zic';
const OTHER = 'otherhostotherhostotherhoz';
const SAME = 'ab12'; // 2 つのホストが持つ同じ 4 桁の会話 id

const failure = async (run) => { try { await run(); return null; } catch (error) { return error; } };

/** 手元（OWN）と OTHER の 2 つの口。送られた命令を口ごとに控える。どちらも SAME の会話を持つ */
function twoHosts() {
  const own = [];
  const other = [];
  const otherConn = {
    hostId: OTHER, kind: 'desktop', state: 'ready', generation: 1,
    command: async (command, args) => { other.push({ command, args }); return { from: OTHER, sessionId: 'new-on-other' }; },
  };
  const router = createHostRouter({
    localHostId: () => OWN,
    ownHasSession: (id) => id === SAME,
    localRequestHost: async (command, args) => { own.push({ command, args }); return { from: OWN, sessionId: 'new-on-own' }; },
    hostConnections: { hostConnection: (id) => (id === OTHER ? otherConn : { hostId: id, kind: 'none', state: 'error', generation: 0 }) },
  });
  router.noteSessionHost(SAME, OTHER);
  return { router, own, other };
}

export default async function (t) {
  // ---------------------------------------------------------------- hello: 画面は自分のホストの ID を接続から知る
  {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'host-ref-'));
    const servers = [], clients = [];
    try {
      for (const id of ['a', 'b']) {
        const server = await startServer({ dataDir: path.join(root, id), env: { PLEIAD_BACKENDS: 'fake' } });
        servers.push(server);
        clients.push(await openWs({ port: server.port, token: server.token }));
      }
      const [a, b] = clients.map((c) => c.ready?.hostId);
      t.ok('hello（ready フレーム）が、そのホスト自身の ID を持つ', typeof a === 'string' && /^[a-z2-7]{26}$/.test(a) && typeof b === 'string' && /^[a-z2-7]{26}$/.test(b), JSON.stringify({ a, b }));
      t.ok('ホストごとに違う ID で、別名（local）ではない', a !== b && a !== 'local' && b !== 'local');
    } finally {
      for (const c of clients) { try { c.close(); } catch { /* 閉じ済み */ } }
      for (const s of servers) { try { await s.stop(); } catch { /* 止め済み */ } }
      await fs.rm(root, { recursive: true, force: true }).catch(() => {});
    }
  }

  // ---------------------------------------------------------------- 自分のホストの ID: 分かる前は推測しない
  {
    setOwnHostSource(null);
    t.ok('hello の前は自分の ID が無い（null）', ownHostIdOrNull() === null);
    t.ok('hello の前の ownHostId() は NO_HOST で失敗する', isNoHost(await failure(() => ownHostId())));
    t.ok('hello の前に、ホストの印の無い行を自分のものにしない（hostOrOwn は NO_HOST）', isNoHost(await failure(() => hostOrOwn(null))));
    t.ok('hello の前は、どの ID も「自分のホスト」ではない', isOwnHost(OWN) === false && isOwnHost('local') === false);
    setOwnHostSource(() => OWN);
    t.ok('hello の後は自分の ID になり、印の無い行は自分のホストの行', ownHostIdOrNull() === OWN && hostOrOwn(null) === OWN && hostOrOwn(OTHER) === OTHER);
    t.ok("'local' は自分のホストではない", isOwnHost('local') === false);
    t.ok('空の宛先は HostId にならない', isNoHost(await failure(() => hostIdOf(''))) && isNoHost(await failure(() => conversationRef('', 's')))
      && isNoHost(await failure(() => channelRef(null, 'c'))));
    const ref = conversationRef(OTHER, SAME);
    t.ok('会話の宛先は (hostId, sessionId) の組', ref.hostId === OTHER && ref.sessionId === SAME);
  }

  // ---------------------------------------------------------------- 同じ 4 桁の id: 開いている会話のホストへ届く
  {
    const { router, own, other } = twoHosts();
    router.setCurrent(OTHER, SAME);
    const support = createSideToolOperations({ request: router.requestHost });
    await support.worktrees.discard({ id: 'wt-1' }, SAME);
    t.ok('C1: 別のホストで開いた SAME への操作は、そのホストへだけ届く', other.length === 1 && own.length === 0, JSON.stringify({ own, other }));
    router.setCurrent(OWN, SAME);
    await support.worktrees.discard({ id: 'wt-2' }, SAME);
    t.ok('C1: 自分のホストで開いた SAME への操作は、自分のホストへだけ届く', other.length === 1 && own.length === 1, JSON.stringify({ own, other }));
  }

  // ---------------------------------------------------------------- 同じ 4 桁の id: どちらのホストか決まらなければ送らない
  {
    const { router, own, other } = twoHosts();
    router.setCurrent(OWN, null);
    const holders = await failure(() => router.hostOfSession(SAME));
    t.ok('2 ホストが同じ id を持ち、開いていなければ ambiguous-id（どちらへも倒さない）', holders?.code === 'ambiguous-id' && holders.hosts.length === 2, String(holders));
    const sent = await failure(() => router.requestHost('sendMessage', { sessionId: SAME, text: 'hi' }));
    t.ok('C2: 宛先を決められない送信は、どこへも送らず失敗する', sent?.code === 'ambiguous-id' && own.length === 0 && other.length === 0, JSON.stringify({ sent: sent?.code, own, other }));
    const explicit = await router.requestHost('sendMessage', { sessionId: SAME, text: 'hi', hostId: OTHER });
    t.ok('C2: 宛先（hostId）を渡せばそのホストへ送る', explicit.from === OTHER && other.length === 1 && own.length === 0, JSON.stringify({ own, other }));
  }

  // ---------------------------------------------------------------- 知らない宛先は推測せず NO_HOST
  {
    const { router, own, other } = twoHosts();
    router.setCurrent(OWN, null);
    const unknown = await failure(() => router.hostOfSession('zz99'));
    t.ok('hostOfSession: 知らない会話は NO_HOST（手元へ倒さない）', isNoHost(unknown), String(unknown));
    const noTarget = await failure(() => router.requestHost('worktreeDiscard', { id: 'wt' }));
    t.ok('hostForRequest: ホストのものを書く操作に宛先が無ければ NO_HOST で、どこへも送らない', isNoHost(noTarget) && own.length === 0 && other.length === 0, String(noTarget));
    router.setCurrent(OTHER, null);
    const approvalAway = await failure(() => router.requestHost('resolvePermission', { id: 'perm-1', allow: true }));
    t.ok('C24: ほかのホストを開いているとき、持ち主の分からない承認の回答はどこへも送らない（手元の承認として送らない）',
      approvalAway?.code === 'unknown-id' && other.length === 0 && own.length === 0, JSON.stringify({ own, other, code: approvalAway?.code }));
    setOwnHostSource(null);
    const early = await failure(() => createHostRouter({ localRequestHost: async () => ({}), hostConnections: { hostConnection: () => null } }).requestHost('chats.list', {}));
    t.ok('hello の前に宛先の無い操作を送ろうとしたら NO_HOST（手元の既定へ倒れない）', isNoHost(early), String(early));
    setOwnHostSource(() => OWN);
  }

  // ---------------------------------------------------------------- チャンネルの操作（H1〜H19）: 見ている面のホストへ
  {
    const rows = [{ id: SAME, cwd: '/project' }];
    const actions = createChannelActions(async (command, args) => {
      t.ok('「最近」は相手の一覧の先頭ページだけを頼む',
        command === 'listSessions' && args.hostId === OTHER && args.delta && args.paged
        && args.window === 16 && !('since' in args), JSON.stringify(args));
      return { full: true, rows };
    }, { pageSize: () => 16 }).forHost(OTHER);
    t.ok('「最近」は一覧の返事から行を取り出す', await actions.listSessions() === rows);
    const legacy = createChannelActions(async () => rows, { pageSize: () => 16 }).forHost(OTHER);
    t.ok('範囲の引数を無視する古いホストの配列もそのまま読める', await legacy.listSessions() === rows);
  }
  {
    const { router, own, other } = twoHosts();
    router.setCurrent(OTHER, null);
    const onOther = createChannelActions(router.requestHost, { hostId: OTHER });
    await onOther.suggestTitle(SAME);
    await onOther.runShell({ sessionId: SAME, command: 'ls' });
    t.ok('H: 面のホスト（OTHER）に束縛した口の操作は OTHER へ届き、手元へは行かない',
      other.map(c => c.command).join() === 'suggestTitle,runShell' && own.length === 0, JSON.stringify({ own, other }));
    const onOwn = createChannelActions(router.requestHost, { hostId: OWN });
    await onOwn.suggestTitle('zz99');
    await onOwn.requestAttachment('attachStart', { sessionId: SAME });
    await onOwn.invokeOn(OWN, 'brain.wakeCancel', { botId: 'b', id: 'w' });
    t.ok('H: 自分のホストの題・添付・予約の取り消しは、ほかのホストを開いていても手元だけに届く',
      own.map(c => c.command).join() === 'suggestTitle,attachStart,invoke' && own[2].args.op === 'brain.wakeCancel'
      && own.every(c => !('hostId' in c.args)) && other.length === 2, JSON.stringify({ own, other }));
    // 宛先を決められない口（SAME は両方が持つ）から出した操作は、どちらへも送らない
    router.setCurrent(OWN, null);
    const loose = createChannelActions(router.requestHost);
    const ambiguous = await failure(() => loose.suggestTitle(SAME));
    t.ok('H: 宛先の無い口から同じ id の会話へ出した操作は、どちらへも送らず失敗する',
      ambiguous?.code === 'ambiguous-id' && other.length === 2, String(ambiguous));
  }

  // ---------------------------------------------------------------- 保管の鍵: placeKey 1 つの形
  {
    const a = placeKey(OWN, SAME), b = placeKey(OTHER, SAME);
    t.ok('placeKey: 同じ id でもホストが違えば別の鍵', a !== b);
    const back = parsePlaceKey(b);
    t.ok('placeKey は parsePlaceKey で読み戻せる', back?.hostId === OTHER && back.id === SAME, JSON.stringify(back));
    t.ok('古い形の鍵（ホストの無い id・別名の付いた鍵）は読まない', parsePlaceKey(SAME) === null && parsePlaceKey(`:${SAME}`) === null && parsePlaceKey(null) === null);
    t.ok('ホストが空なら鍵を作らない（NO_HOST）', isNoHost(await failure(() => placeKey('', SAME))));
    void createConversationRequests;
  }
  setOwnHostSource(null);
}
