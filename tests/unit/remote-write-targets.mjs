// ほかのホストの会話で押した操作が、今触っている PC（手元）のデータを書き換えない契約の試験。
//   画面の書く口に宛先（会話の sessionId か hostId）を付け、ルーター（web/host-router.mjs）がその会話のホストへ送る。
//   - P1: 右パネル「残っている worktree」の残す・退避・捨てる（手元に同じ id があっても、手元を消さない） / P3: 下書きの worktree を分ける
//   - C36・C37: 作業の面の子の取り消し・止め・裏の処理の止め / C19: 任せた仕事のやり直し / S2: 既読 / C44: bot の起こしの取り消し
//   - P4: 見直しの依頼の新しい会話 / H1: チャンネルの添付 / H2: 「bot を使う」の確認（botEnabled）
//   - P2・S1: コンテキストの面の保存・設定の窓は宛先を通さず、ほかの PC の会話では閉じて 設定 › リモートへ案内する
//   - 宛先が無い: ホストのものを書く操作に宛先が無ければ、手元へも今のホストへも倒さず NO_HOST で失敗する
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../lib/server.mjs';
import { open as openWs } from '../lib/ws-client.mjs';
import { createChannelActions } from '../../web/ui/data/channel-actions.mjs';
import { invokeRoutineHost } from '../../web/channels/routine-store.mjs';
import { createHostRouter } from '../../web/host-router.mjs';
import { setOwnHostSource } from '../../web/host-ref.mjs';
import { createSideToolOperations, createPageRequestHandler, startConversationWorktree } from '../../web/ui/data/side-tools.mjs';
import { createConversationSupportOperations } from '../../web/ui/data/conversation-support.mjs';
import { createConversationRequests, createMainConversationSelection } from '../../web/ui/data/conversation-writes.mjs';
import { sendAttachment } from '../../web/attach-upload.mjs';
import { createPasteImages } from '../../web/paste-images.mjs';
import { createBotEnablement, createHostBotEnablements } from '../../web/bot-enablement.mjs';
import { setupSessionContext } from '../../web/session-context.mjs';
import { N } from '../lib/dom-stub.mjs';


export const name = 'remote-write-targets';
export const title = 'ほかのホストの会話の操作を、そのホストへ送る（手元のデータを書き換えない）';

// 自分のホストの実 ID（hello の hostId の形）。手元を表す別名は持たない
const OWN = 'ownhostownhostownhoqgp5zic';

/** 添付の送り（attachStart → attachChunk → attachFinish）に、どちらの口でも答える */
function attachReply(command, args) {
  if (command === 'attachStart') return { uploadId: 'up-1', chunkBytes: 512 * 1024, received: 0 };
  if (command === 'attachChunk') return { received: args.offset + Buffer.from(args.data ?? '', 'base64').length };
  if (command === 'attachFinish') return { path: 'uploads/x', bytes: 4, kind: 'file' };
  if (command === 'newSession') return { sessionId: 'review-sid' };
  if (command === 'worktreeSplit') return { cwd: `${args.cwd}.wt` };
  return { ok: true };
}

/** 手元と host-b の 2 つの口を持つルーター。送られた命令を口ごとに控える */
function twoHosts() {
  const local = [];
  const remote = [];
  const remoteConn = {
    hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt', kind: 'desktop', state: 'ready', generation: 1,
    command: async (command, args) => { remote.push({ command, args }); return { from: 'hostbzzzzzzzzzzzzzzq4kuqxt', ...attachReply(command, args) }; },
  };
  const router = createHostRouter({
    localHostId: () => OWN,
    localRequestHost: async (command, args) => { local.push({ command, args }); return { from: 'local', ...attachReply(command, args) }; },
    hostConnections: { hostConnection: id => (id === 'hostbzzzzzzzzzzzzzzq4kuqxt' ? remoteConn : { hostId: id, kind: 'none', state: 'error', generation: 0 }) },
  });
  return { router, local, remote };
}

const commandsOf = calls => calls.map(c => c.command);

export default async function (t) {
  setOwnHostSource(() => OWN);
  // ---------------------------------------------------------------- P1: worktree の残す・退避・捨てる
  {
    const { router, local, remote } = twoHosts();
    router.setCurrent('hostbzzzzzzzzzzzzzzq4kuqxt', 'remote-sid');
    const { worktrees } = createSideToolOperations({ request: router.requestHost });
    await worktrees.discard({ id: 'ab12' }, 'remote-sid');
    await worktrees.archive({ id: 'ab12' }, 'remote-sid');
    await worktrees.keep('ab12', true, 'remote-sid');
    t.ok('P1: ほかのホストの会話で worktree を捨てる・退避・残すは、手元へ送らない', local.length === 0, JSON.stringify(local));
    t.ok('P1: そのホストへ同じ id で送る', JSON.stringify(commandsOf(remote)) === JSON.stringify(['worktreeDiscard', 'worktreeArchive', 'worktreeKeep'])
      && remote.every(c => c.args.id === 'ab12'), JSON.stringify(remote));
  }
  {
    // 右パネルのページ（git の面・ブラウザーの面）からの頼み。頼んだ会話（scope.sessionId）のホストへ送る
    const { router, local, remote } = twoHosts();
    router.setCurrent('hostbzzzzzzzzzzzzzzq4kuqxt', 'remote-sid');
    const operations = createSideToolOperations({ request: router.requestHost });
    const handle = createPageRequestHandler({
      operations, currentSession: () => 'remote-sid', knownSession: () => true, worktrees: operations.worktrees,
      fileMenu: async () => {}, openVisualization: async () => true, useFile: () => true, useText: () => {}, jump: () => true,
    });
    await handle({ type: 'worktree', action: 'discard', row: { id: 'cd34' } }, { sessionId: 'remote-sid' });
    await handle({ type: 'worktree', action: 'archive', row: { id: 'cd34' } }, { sessionId: 'remote-sid' });
    await handle({ type: 'worktree', action: 'keep', id: 'cd34', kept: false }, { sessionId: 'remote-sid' });
    t.ok('P1: ページからの捨てる・退避・残すも、手元へ送らない', local.length === 0, JSON.stringify(local));
    t.ok('P1: ページからの頼みは、頼んだ会話のホストへ送る', remote.length === 3, JSON.stringify(remote));
  }
  {
    // 手元の会話は今までどおり手元へ
    const { router, local, remote } = twoHosts();
    router.setCurrent(OWN, 'local-sid');
    const { worktrees } = createSideToolOperations({ request: router.requestHost });
    await worktrees.discard({ id: 'ab12' }, 'local-sid');
    await worktrees.keep('ab12', true, 'local-sid');
    t.ok('P1: 手元の会話の worktree の操作は、今までどおり手元へ送る', remote.length === 0
      && JSON.stringify(commandsOf(local)) === JSON.stringify(['worktreeDiscard', 'worktreeKeep']), JSON.stringify({ local, remote }));
  }

  // ---------------------------------------------------------------- P3: 下書きの worktree を分ける
  {
    // 新しい会話の下書き。作業場所はほかのホストのフォルダー（draft.cwdHost）
    const { router, local, remote } = twoHosts();
    router.setCurrent(OWN, null);
    const { worktrees } = createSideToolOperations({ request: router.requestHost });
    const draft = { cwd: 'D:/dev/repo', cwdHost: 'hostbzzzzzzzzzzzzzzq4kuqxt' };
    const applied = [];
    const ok = await startConversationWorktree({
      split: worktrees.split, sessionId: null, cwd: draft.cwd, hostId: draft.cwdHost, draft,
      currentSession: () => null, currentDraft: () => draft, reserve: async () => {}, applyDirectory: async cwd => { applied.push(cwd); },
      setError: () => {}, refresh: () => {},
    });
    t.ok('P3: ほかのホストのフォルダーの下書きで worktree を分けても、手元に作らない', ok && local.length === 0, JSON.stringify(local));
    t.ok('P3: そのフォルダーのホストで分け、分けた先を下書きの作業場所にする', remote.length === 1 && remote[0].command === 'worktreeSplit'
      && remote[0].args.cwd === 'D:/dev/repo' && !('hostId' in remote[0].args) && applied[0] === 'D:/dev/repo.wt', JSON.stringify(remote));
  }
  {
    // 手元のフォルダーの下書き・会話は今までどおり（会話があれば会話のホスト）
    const { router, local, remote } = twoHosts();
    router.setCurrent(OWN, null);
    const { worktrees } = createSideToolOperations({ request: router.requestHost });
    const draft = { cwd: 'D:/dev/repo', cwdHost: OWN };
    await startConversationWorktree({
      split: worktrees.split, sessionId: null, cwd: draft.cwd, hostId: OWN, draft,
      currentSession: () => null, currentDraft: () => draft, reserve: async () => {}, applyDirectory: async () => {}, setError: () => {}, refresh: () => {},
    });
    t.ok('P3: 手元のフォルダーの下書きは、今までどおり手元で分ける', remote.length === 0 && local.length === 1
      && JSON.stringify(local[0].args) === JSON.stringify({ cwd: 'D:/dev/repo' }), JSON.stringify({ local, remote }));
  }

  // ---------------------------------------------------------------- C36・C37・C19・S2・C44: 作業の面の子・既読・やり直し・起こしの取り消し
  const supportOn = (router, readOffline) => createConversationSupportOperations(router.requestHost, {
    knownHostOf: sid => router.knownHostOfSession(sid),
    currentHostId: () => router.currentHostId, readOffline,
  });
  {
    // ほかのホストの会話を開いている。作業の面の子（child-1）はまだルーターが知らない
    const { router, local, remote } = twoHosts();
    router.setCurrent('hostbzzzzzzzzzzzzzzq4kuqxt', 'remote-sid');
    const support = supportOn(router);
    await support.cancelTask('task-1', 'child-1');
    await support.abort('child-1');
    await support.stopBackground('child-1', 'bg-1');
    t.ok('C36・C37: ほかのホストの会話の子の取り消し・止め・裏の処理の止めは、手元へ送らない', local.length === 0, JSON.stringify(local));
    t.ok('C36・C37: その会話のホストへ送り、宛先の印（hostId）は口へ渡さない',
      JSON.stringify(commandsOf(remote)) === JSON.stringify(['cancelAgentTask', 'abort', 'stopBackground'])
      && remote.every(c => !('hostId' in c.args)) && remote[0].args.taskId === 'task-1', JSON.stringify(remote));
  }
  {
    const { router, local, remote } = twoHosts();
    router.setCurrent('hostbzzzzzzzzzzzzzzq4kuqxt', 'remote-sid');
    const support = supportOn(router);
    await support.retryTask('task-1', { backend: 'codex' }, {});
    t.ok('C19: ほかのホストの会話のカードのやり直しは、そのホストへ送る', local.length === 0
      && remote.length === 1 && remote[0].command === 'retryAgentTask' && remote[0].args.backend === 'codex', JSON.stringify({ local, remote }));
  }
  {
    // 手元の会話を開いたまま、ほかのホストのチャンネルのスレッドのカードをやり直す（カードが持つ hostId のホストへ）
    const { router, local, remote } = twoHosts();
    router.setCurrent(OWN, 'local-sid');
    const support = supportOn(router);
    await support.retryTask('task-2', {}, { sessionId: 'thread-sid', hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt' });
    t.ok('C19: ほかのホストのチャンネルのカードのやり直しは、チャンネルのホストへ送る', local.length === 0 && remote.length === 1, JSON.stringify({ local, remote }));
  }
  {
    const { router, local, remote } = twoHosts();
    router.setCurrent('hostbzzzzzzzzzzzzzzq4kuqxt', 'remote-sid');
    const support = supportOn(router);
    await support.markCompletionsRead([['remote-sid', 5], ['local-row', 3]]);
    t.ok('S2: 既読は会話のホストごとに分けて送る（ほかのホストの会話の既読を手元へ送らない）',
      remote.length === 1 && JSON.stringify(remote[0].args.reads) === JSON.stringify([['remote-sid', 5]])
      && local.length === 1 && JSON.stringify(local[0].args.reads) === JSON.stringify([['local-row', 3]]), JSON.stringify({ local, remote }));
    const stored = [];
    await supportOn(router, (hostId, reads) => hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt' && Boolean(stored.push(...reads))).markCompletionsRead([['remote-sid', 9], ['local-row', 8]]);
    t.ok('止まっている PC の会話の既読は、ホストへ送らず保存先へ書く', JSON.stringify(stored) === JSON.stringify([['remote-sid', 9]]) && remote.length === 1 && local.length === 2, JSON.stringify({ stored, local, remote }));
  }
  {
    const { router, local, remote } = twoHosts();
    router.setCurrent('hostbzzzzzzzzzzzzzzq4kuqxt', 'remote-sid');
    const support = supportOn(router);
    await support.invokeFor('remote-sid', 'brain.wakeCancel', { botId: 'bot-1', id: 'wake-1' });
    t.ok('C44: ほかのホストの会話のボードから bot の起こしを取り消すと、その会話のホストへ送る（手元の bot の起こしを消さない）',
      local.length === 0 && remote.length === 1 && remote[0].args.op === 'brain.wakeCancel' && remote[0].args.args.id === 'wake-1',
      JSON.stringify({ local, remote }));
  }
  {
    // 手元の会話では今までどおり、全部手元へ
    const { router, local, remote } = twoHosts();
    router.setCurrent(OWN, 'local-sid');
    const support = supportOn(router);
    await support.cancelTask('task-1', 'child-1');
    await support.abort('child-1', 'turn-1');
    await support.stopBackground('child-1', 'bg-1');
    await support.retryTask('task-1', {}, {});
    await support.markCompletionsRead([['local-sid', 2]]);
    await support.invokeFor('local-sid', 'brain.wakeCancel', { botId: 'bot-1', id: 'wake-1' });
    t.ok('手元の会話の子の止め・やり直し・既読・起こしの取り消しは、今までどおり手元へ送る',
      remote.length === 0 && local.length === 6 && local.every(c => !('hostId' in c.args)), JSON.stringify({ local, remote }));
  }

  // ---------------------------------------------------------------- P4: 見直しの依頼の新しい会話
  {
    const { router, local, remote } = twoHosts();
    router.setCurrent('hostbzzzzzzzzzzzzzzq4kuqxt', 'remote-sid');
    const state = { current: 'remote-sid', sessions: [], busy: false, loadingSession: null, cwd: 'D:/repo' };
    const selection = createMainConversationSelection({
      state, runtime: { homeDir: 'C:/home' }, html: { t: key => key }, sys: () => ({}),
      saveDraft: async () => {}, refresh: async () => {}, settingsWrites: new Map(), modeWrites: new Map(),
      conversationRequests: createConversationRequests(router.requestHost),
      currentHostId: () => router.currentHostId,
      hostOfSession: id => router.hostOfSession(id),
      // 開く先は試験では見ない（開く前に止める）
      resolveConversationTarget: () => ({ kind: 'unavailable', state: 'connecting' }), hostStatusMessage: s => s,
      $: () => ({ open: false, close() {}, focus() {}, setSelectionRange() {} }),
    });
    // 作った後に開く所は試験の外（開く先の口を揃えていないので、手元で開こうとすると途中で落ちる）。作った宛先だけを見る
    await selection.draftReview({ cwd: 'D:/repo', text: '見直して' }).catch(() => {});
    const made = remote.find(c => c.command === 'newSession');
    t.ok('P4: ほかのホストの会話から頼んだ見直しの会話は、手元に作らない', !local.some(c => c.command === 'newSession'), JSON.stringify(local));
    t.ok('P4: 元の会話のホストに作り、元の会話の設定を引き継ぐ', Boolean(made) && made.args.sourceSessionId === 'remote-sid'
      && made.args.draft === '見直して' && !('hostId' in made.args), JSON.stringify(remote));
  }

  {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'write-targets-'));
    const servers = [], clients = [];
    try {
      for (const id of ['local', 'hostbzzzzzzzzzzzzzzq4kuqxt']) {
        const server = await startServer({ dataDir: path.join(root, id), env: { PLEIAD_BACKENDS: 'fake' } });
        servers.push(server);
        const client = await openWs({ port: server.port, token: server.token });
        clients.push(client);
      }
      const [local, remote] = clients;
      const router = createHostRouter({
        localHostId: () => OWN, localRequestHost: local.cmd,
        hostConnections: { hostConnection: id => id === 'hostbzzzzzzzzzzzzzzq4kuqxt'
          ? { hostId: id, kind: 'desktop', state: 'ready', generation: 1, command: remote.cmd } : null },
      });
      const session = client => client.cmd('newSession', { backend: 'fake', cwd: root });
      const home = await session(local), away = await session(remote);
      router.setCurrent(OWN, home.sessionId);
      router.noteSessionHost(away.sessionId, 'hostbzzzzzzzzzzzzzzq4kuqxt');
      const actions = createChannelActions(router.requestHost);
      const here = createBotEnablement((op, args) => local.cmd('invoke', { op, args }));
      const on = createHostBotEnablements(here, actions.invokeOn, { ownHostId: () => OWN });
      t.ok('H2: 自分のホストの実 ID は手元の確認を使う', on(OWN) === here);
      t.ok('H2: 宛先が空なら、手元へ倒さず NO_HOST で失敗する', [null, ''].every((id) => { try { on(id); return false; } catch (error) { return error?.code === 'NO_HOST'; } }));
      const there = on('hostbzzzzzzzzzzzzzzq4kuqxt');
      t.ok('H2: ほかのホストの確認はホストごとに保つ', there !== here && on('hostbzzzzzzzzzzzzzzq4kuqxt') === there);
      t.ok('H2: 手元に確認がなければ作らない', createHostBotEnablements(null, actions.invokeOn)('hostbzzzzzzzzzzzzzzq4kuqxt') === null);
      await there.write(true);
      t.ok('H2: 作成先だけで bot が有効になり、手元はオフのまま',
        await there.read() === true && await here.read() === false &&
        (await remote.cmd('invoke', { op: 'bots.enabled', args: {} })).value === true);
      const bot = await actions.invokeOn('hostbzzzzzzzzzzzzzzq4kuqxt', 'bots.create', { name: 'helper', backend: 'fake' });
      const channel = await actions.invokeOn('hostbzzzzzzzzzzzzzzq4kuqxt', 'channels.create', { name: 'ops' });
      const routine = await invokeRoutineHost(actions, 'hostbzzzzzzzzzzzzzzq4kuqxt', 'routines.create', {
        name: 'daily', botId: bot.id, channelId: channel.id, prompt: 'echo:hello',
        trigger: { kind: 'daily', at: '03:00', weekdaysOnly: false },
      });
      const run = await invokeRoutineHost(actions, 'hostbzzzzzzzzzzzzzzq4kuqxt', 'routines.run', { routineId: routine.id });
      await supportOn(router).invokeFor(away.sessionId, 'todos.add', { sessionId: away.sessionId, items: [{ title: 'remote task' }] });
      for (const client of clients) {
        const read = (op, args = {}) => client.cmd('invoke', { op, args });
        const { bots } = await read('bots.list');
        const { routines } = await read('routines.list');
        const { items } = await read('todos.list', { sessionId: client === local ? home.sessionId : away.sessionId });
        if (client === local) {
          t.ok('手元にはボット・ルーティン・会話の作業を追加しない', !bots.length && !routines.length && !items.length);
        } else {
          t.ok('指定したホストにボットとルーティンを保存する',
            bots.some(b => b.id === bot.id) && routines.some(r => r.id === routine.id));
          const { posts } = await read('channels.read', { channelId: channel.id });
          t.ok('ルーティンの実行先に投稿が残る', posts.some(p => p.id === run.postId));
          t.ok('指定したホストの会話に作業を保存する', items.some(item => item.title === 'remote task'));
        }
      }
    } finally {
      for (const client of clients) client.close();
      await Promise.all(servers.map(server => server.stop()));
      await fs.rm(root, { recursive: true, force: true });
    }
  }

  // ---------------------------------------------------------------- H1: ほかのホストのチャンネルの添付
  {
    const { router, local, remote } = twoHosts();
    router.setCurrent(OWN, 'local-sid');
    const file = new Blob([Buffer.alloc(4, 1)]);
    // Node には FileReader が無い。readChunk（web/folder-upload.mjs）が使う readAsDataURL だけを Blob から作る
    const hadReader = Boolean(globalThis.FileReader);
    if (!hadReader) {
      globalThis.FileReader = class {
        readAsDataURL(blob) {
          blob.arrayBuffer().then((ab) => { this.result = `data:application/octet-stream;base64,${Buffer.from(ab).toString('base64')}`; this.onload?.(); },
            (e) => { this.error = e; this.onerror?.(); });
        }
      };
    }
    // チャンネルの置き場（sessionId はチャンネルの id で、ルーターは会話として知らない）。見ている面のホストを宛先にする
    const done = await sendAttachment({ cmd: router.requestHost, file, sessionId: 'channel-1', hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt' });
    const ownRemote = remote.length;
    const localBeforeOwn = local.length;
    // 自分のホストのチャンネル（面のホストは自分の実 ID）は、手元へ置く
    const ownDone = await sendAttachment({ cmd: router.requestHost, file, sessionId: 'channel-2', hostId: OWN }).catch(e => e);
    if (!hadReader) delete globalThis.FileReader;
    t.ok('H1: ほかのホストのチャンネルの添付は、手元の uploads に置かない', localBeforeOwn === 0, JSON.stringify(local));
    t.ok('H1: 始め・断片・終わりをそのチャンネルのホストへ送る', done?.path === 'uploads/x'
      && JSON.stringify(commandsOf(remote)) === JSON.stringify(['attachStart', 'attachChunk', 'attachFinish'])
      && remote[0].args.sessionId === 'channel-1' && !('hostId' in remote[0].args), JSON.stringify(remote));
    t.ok('H1: 自分のホストのチャンネルの添付は、自分の実 ID を宛先にして手元へ置く（NO_HOST にしない）', ownDone?.path === 'uploads/x'
      && remote.length === ownRemote && JSON.stringify(commandsOf(local)) === JSON.stringify(['attachStart', 'attachChunk', 'attachFinish'])
      && local.every(c => !('hostId' in c.args)), ownDone?.message ?? JSON.stringify(local));
  }
  {
    // 貼った画像の取り込み（attachImport）。チャンネルの 1 件は、送り始めたときの面のホスト（u.hostId）を持つ
    const { router, local, remote } = twoHosts();
    router.setCurrent(OWN, 'local-sid');
    const hadDocument = Object.hasOwn(globalThis, 'document'), previousDocument = globalThis.document;
    globalThis.document = { createElement: () => ({ setAttribute() {}, className: '', textContent: '' }), body: { append() {} } };
    try {
      const pasted = createPasteImages({
        cmd: router.requestHost,
        editor: () => ({ forgetPending: async () => {} }),
        entry: base => ({ sent: 0, bucket: 'channel-1', hostId: base.name === 'remote' ? 'hostbzzzzzzzzzzzzzzq4kuqxt' : OWN, cancelled: false, failed: null, placed: true, ...base }),
        bucketOf: u => u.bucket,
        hostOf: u => u.hostId ?? null,
        uploadFile: async () => true, finished: async () => {}, dropped: () => {},
      });
      pasted.start([{ src: 'https://cdn.example.com/r.png', alt: 'remote', kind: 'https' }, { src: 'https://cdn.example.com/l.png', alt: 'here', kind: 'https' }]);
      await new Promise(r => setTimeout(r, 30));
    } finally {
      if (hadDocument) globalThis.document = previousDocument; else delete globalThis.document;
    }
    const imports = calls => calls.filter(c => c.command === 'attachImport').map(c => c.args.name);
    t.ok('H1: ほかのホストのチャンネルに貼った画像はそのホストで取り込み、手元のチャンネルは今までどおり手元',
      imports(remote).join() === 'remote' && imports(local).join() === 'here', JSON.stringify({ local, remote }));
  }

  // ---------------------------------------------------------------- P2・S1: コンテキストの面の保存と、設定の窓
  // 保存（スキルの選び方・フック）・MCP のログイン・設定の窓は、宛先の無い手元の口。ほかの PC の会話では閉じて、その PC の画面へ案内する
  {
    const { lang: originalLanguage, setLanguage } = await import('../../web/i18n.mjs');
    const saved = { document: globalThis.document, window: globalThis.window, raf: globalThis.requestAnimationFrame, css: globalThis.CSS };
    globalThis.CSS = { escape: s => String(s) };
    globalThis.document = {
      createElement: tag => new N(tag), createElementNS: (_ns, tag) => new N(tag),
      createTextNode: text => { const node = new N('span'); node.textContent = text; return node; }, querySelector: () => null,
    };
    globalThis.window = { addEventListener() {} };
    globalThis.requestAnimationFrame = fn => fn();
    try {
      await setLanguage('ja');
      const remoteOn = await contextPanelFor('PC-B');
      const localOn = await contextPanelFor(null);

      t.ok('P2: ほかの PC の会話では、面の上に「PC-B の会話です」と案内を出す',
        nodes(remoteOn.body).some(n => has(n, 'scx-remote')) && remoteOn.body.textContent.includes('PC-B の会話です'), remoteOn.body.textContent.slice(0, 200));
      const go = nodes(remoteOn.body).find(n => n.tagName === 'BUTTON' &&String(n.textContent).includes('設定 › リモート接続で PC-B を開く'));
      go?.onclick?.();
      t.ok('P2: 案内のボタンは 設定 › リモート接続（その PC の「開く」）を開く', Boolean(go) && remoteOn.remoteOpened === 1, remoteOn.remoteOpened);

      const remoteChoice = remoteOn.skillChoice();
      await remoteChoice?.options.find(o => !o.selected)?.select();
      t.ok('P2: ほかの PC の会話では、スキルの選び直しを押せず、手元の作業場所の設定（setContextSettings）を書かない',
        Boolean(remoteChoice) && remoteChoice.options.every(o => o.disabled) && !remoteOn.commands.includes('setContextSettings'), JSON.stringify(remoteOn.commands));
      const remoteHooks = remoteOn.hookSection();
      t.ok('P2: ほかの PC の会話では、フックの追加・編集（手元の設定ファイルを書く）を出さない',
        Boolean(remoteHooks) && !remoteHooks.add && remoteHooks.followingGroups.flatMap(g => g.rows).every(r => !r.edit), JSON.stringify(remoteHooks?.add));
      t.ok('P2: ほかの PC の会話では、MCP のログイン（手元の mcpAuthStart）を出さない', !remoteOn.mcpRow().action, JSON.stringify(remoteOn.mcpRow()));
      remoteOn.placeView.openSettings(remoteOn.placeView.cwd);
      t.ok('S1: 「この場所の設定を開く」は、向こうのフォルダーで手元の設定の窓を開かず、設定 › リモート接続へ案内する',
        remoteOn.opened.length === 0 && remoteOn.remoteOpened === 2, JSON.stringify({ opened: remoteOn.opened, remoteOpened: remoteOn.remoteOpened }));

      // 手元の会話は今までどおり
      t.ok('P2: 手元の会話では案内を出さない', !nodes(localOn.body).some(n => has(n, 'scx-remote')));
      const localChoice = localOn.skillChoice();
      await localChoice?.options.find(o => !o.selected)?.select();
      t.ok('P2: 手元の会話では、スキルの選び直しで作業場所の設定を保存する',
        Boolean(localChoice) && localChoice.options.every(o => !o.disabled) && localOn.commands.includes('setContextSettings'), JSON.stringify(localOn.commands));
      const localHooks = localOn.hookSection();
      t.ok('P2: 手元の会話では、フックの追加・編集を出す',
        Boolean(localHooks?.add) && localHooks.followingGroups.flatMap(g => g.rows).some(r => r.edit));
      t.ok('P2: 手元の会話では、MCP のログインを出す', Boolean(localOn.mcpRow().action?.run));
      localOn.placeView.openSettings(localOn.placeView.cwd);
      t.ok('S1: 手元の会話では、この場所の設定の窓をそのフォルダーで開く', localOn.opened.join() === SITE && localOn.remoteOpened === 0, JSON.stringify(localOn.opened));

      // 設定の窓を開く口（右の面の openContextPage）は、ほかの PC の会話なら 設定 › リモート へ向ける
    } finally {
      await setLanguage(originalLanguage);
      globalThis.document = saved.document; globalThis.window = saved.window; globalThis.requestAnimationFrame = saved.raf;
      if (saved.css === undefined) delete globalThis.CSS; else globalThis.CSS = saved.css;
    }
  }

  // ---------------------------------------------------------------- 振り分け器の確かめ（宛先が無ければ NO_HOST）
  {
    // ほかのホストを開いているのに、ホストのものを書く操作に宛先が無ければ、どちらへも送らず NO_HOST で失敗する
    const { router, local, remote } = twoHosts();
    router.setCurrent('hostbzzzzzzzzzzzzzzq4kuqxt', 'remote-sid');
    const { worktrees } = createSideToolOperations({ request: router.requestHost });
    const error = await worktrees.discard({ id: 'ab12' }).then(() => null, e => e);
    t.ok('宛先の無い worktree の捨てるは NO_HOST で失敗し、どちらへも送らない',
      error?.code === 'NO_HOST' && local.length === 0 && remote.length === 0, JSON.stringify({ error: error?.message, local, remote }));
    const keep = await worktrees.keep('ab12', true).then(() => null, e => e);
    t.ok('宛先の無い worktree の残すも NO_HOST で失敗する（今開いているホストへも手元へも倒さない）', keep?.code === 'NO_HOST' && local.length === 0 && remote.length === 0, keep?.message);
    const wake = await router.requestHost('invoke', { op: 'brain.wakeCancel', args: { botId: 'b', id: 'w' } }).then(() => null, e => e);
    t.ok('会話を持たない invoke（起こしの取り消し）も、宛先が無ければ NO_HOST で失敗する', wake?.code === 'NO_HOST' && local.length === 0 && remote.length === 0, wake?.message);
  }
  {
    // 手元を開いていても同じ（宛先が無いものを手元へ倒さない）
    const { router, local, remote } = twoHosts();
    router.setCurrent(OWN, 'local-sid');
    const { worktrees } = createSideToolOperations({ request: router.requestHost });
    const error = await worktrees.discard({ id: 'ab12' }).then(() => null, e => e);
    t.ok('手元を開いていても、宛先の無い worktree の捨てるは NO_HOST で失敗する', error?.code === 'NO_HOST' && local.length === 0 && remote.length === 0, error?.message);
  }
  {
    // 宛先がある・手元を開いている・ホストのものを書く操作ではないときは知らせない
    const { router, local, remote } = twoHosts();
    const { worktrees } = createSideToolOperations({ request: router.requestHost });
    router.setCurrent(OWN, 'local-sid');
    await worktrees.discard({ id: 'ab12' }, 'local-sid');
    router.setCurrent('hostbzzzzzzzzzzzzzzq4kuqxt', 'remote-sid');
    await worktrees.discard({ id: 'ab12' }, 'remote-sid');
    await router.requestHost('markRead', { reads: [], hostId: OWN });
    await router.requestHost('invoke', { op: 'settings.get', args: { key: 'k' } });
    await router.requestHost('contextSettings', { cwd: 'D:/dev/repo' });
    t.ok('手元を開いているとき・宛先があるとき・書く操作の表に無いときは、今までどおり送る',
      JSON.stringify(commandsOf(local)) === JSON.stringify(['worktreeDiscard', 'markRead', 'invoke', 'contextSettings'])
      && JSON.stringify(commandsOf(remote)) === JSON.stringify(['worktreeDiscard']), JSON.stringify({ local, remote }));
  }
}

const SITE = 'D:\\dev\\website';
const HOME_SKILL = 'C:\\Users\\me\\.claude\\skills\\notes\\SKILL.md';
const SITE_SKILL = 'D:\\dev\\website\\.claude\\skills\\notes\\SKILL.md';
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const nodes = (root) => [root, ...(root?.children ?? []).flatMap(nodes)];
const has = (n, cls) => String(n.className ?? '').split(/\s+/).includes(cls);

/** コンテキストの面を、手元（remoteName が null）か、ほかの PC の会話として開く。呼ばれた口と、面に渡した中身を返す */
async function contextPanelFor(remoteName) {
  const commands = [], opened = [], mounts = [];
  let body = null, placeView = null, remoteOpened = 0;
  const kinds = Object.fromEntries(['instruction', 'skill', 'mcp'].map(kind => [kind, { value: { owner: 'ply', user: null, directory: null } }]));
  const view = { defaults: { kinds }, places: [{ current: true, saved: true, overrides: 0, kinds, roots: {} }] };
  const context = {
    owners: { instruction: 'native', skill: 'ply', mcp: 'ply' },
    report: { status: 'ready', cwd: SITE, entries: [
      { kind: 'skill', id: 'notes-site', name: 'notes', status: 'loaded', path: SITE_SKILL, scope: 'project', choice: { others: 1, by: 'first' } },
      { kind: 'skill', id: 'notes-home', name: 'notes', status: 'shadowed', shadowedBy: 'choice', path: HOME_SKILL, scope: 'user' },
      { kind: 'mcp', status: 'needs-auth', name: 'example', auth: 'oauth', origins: [{ source: 'ply' }] },
    ] },
  };
  const hookReport = { files: [], order: ['Stop'], entries: [
    { event: 'Stop', matcher: null, agent: 'claude', scope: 'project', path: `${SITE}\\.claude\\settings.json`, editable: true, command: 'echo done' },
  ] };
  const request = async (command, args) => {
    commands.push(command);
    if (command === 'contextSettings' || command === 'setContextSettings') return view;
    if (command === 'contextScopes') return { places: [] };
    if (command === 'backends') return [{ id: 'claude', capabilities: { plyContext: 'turn' } }];
    if (command === 'nativeInstructions' || command === 'contextFindings') return { entries: [] };
    if (command === 'sessionHooks') return { agent: 'claude', cwd: args.cwd, owner: 'native', observable: false, report: hookReport };
    if (command === 'mcpAuthStart') return { url: 'https://login.example.invalid/' };
    return {};
  };
  const panel = setupSessionContext({
    operations: createSideToolOperations({ request }).context,
    preview: { panelOpen: () => Boolean(body), openPanel: opts => { body = opts.body; }, updatePanel: (_key, opts) => { body = opts.body; } },
    session: () => ({ id: 'sid-1', backend: 'claude', cwd: SITE }), labelOf: () => 'Claude',
    mountChanges: () => ({ update() {}, dispose() {} }), mountAmount: () => ({ update() {}, dispose() {} }),
    mountInstructions: (_host, props) => {
      const slot = { props };
      mounts.push(slot);
      return { update: next => { slot.props = next; }, dispose() {} };
    },
    mountPlace: (_host, props) => { placeView = props; return { update: next => { placeView = next; }, dispose() {} }; },
    info: () => context, refreshInfo() {}, openSettings: (place) => opened.push(place ?? null),
    remoteHost: () => remoteName, openRemote: () => { remoteOpened++; },
  });
  panel.open();
  await settle();
  panel.refresh();
  await settle();
  const sections = () => mounts.flatMap(m => m.props.sections);
  const section = (title) => sections().find(s => s.title === title);
  return {
    commands, opened,
    get body() { return body; }, get placeView() { return placeView; }, get remoteOpened() { return remoteOpened; },
    skillChoice: () => section('Skills')?.groups?.flatMap(g => g.rows).find(r => r.choice)?.choice ?? null,
    hookSection: () => section('Hooks') ?? null,
    mcpRow: () => section('MCP')?.groups?.[0]?.rows?.[0] ?? {},
  };
}
