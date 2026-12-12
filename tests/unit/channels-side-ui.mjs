// 脇の Channels 側（web/channels/side-model.mjs・sidebar.mjs、web/side.mjs の bot の会話の行と検索の横断）の、画面を持たない判定と配線。
// 描画・キー操作は tests/browser/session-list-keys.cjs（Chats の一覧）と目視（temporary/screenshots/bots-w1-side-*）。
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createBotService } from '../../core/bots/service.mjs';
import { build } from 'esbuild';
import { sideChannels, botState, tabDots, channelNameRows, postRows, showDetail, selectedRow } from '../../web/channels/side-model.mjs';
import { createSideTabs } from '../../web/channels/side-tabs.mjs';
import { createThreadIndex } from '../../web/channels/thread-index.mjs';
import { createHostRouter } from '../../web/host-router.mjs';
import { createNativeNavigation } from '../../web/view-address.mjs';
import { createChannelActions } from '../../web/ui/data/channel-actions.mjs';
import { setReducedMotion } from '../../web/motion.mjs';
import { parseTerms } from '../../web/session-find.mjs';
import { sidebarRows } from '../../web/sidebar-rows.mjs';
import { groupMarkState } from '../../web/sidebar-marks.mjs';
import { N, installDomStub } from '../lib/dom-stub.mjs';

export const name = 'channels-side-ui';
export const title = '脇の Channels: 並べ方・bot の状態・タブの点・検索の行・開く先・配線';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

export default async function (t) {
  const requests = [];
  const received = [];
  let ready = 0;
  const threadIndex = createThreadIndex({
    loadThreadIndex() {
      const request = Promise.withResolvers();
      requests.push(request);
      return request.promise;
    },
    onIndex: index => received.push(index),
    onReady: () => ready++,
  });
  const firstIndex = threadIndex.refresh();
  const againIndex = threadIndex.refresh();
  t.ok('読み込み中の再要求は、全件の要求を重ねない', requests.length === 1);
  const first = [{ id: 'first' }];
  requests[0].resolve(first);
  await new Promise(resolve => setImmediate(resolve));
  // bot の投稿のイベントが続いて再要求が重なっても、初回の結果で一度描く（脇のスケルトンを残さない）
  t.ok('再要求が重なっても、初回の結果で一覧を出す', threadIndex.loaded && received.length === 1 && received[0] === first && ready === 1);
  t.ok('終わったら最後に 1 回だけやり直す', requests.length === 2);
  const latest = [{ id: 'latest' }];
  requests[1].resolve(latest);
  t.ok('やり直しの結果を返す', await firstIndex === latest && await againIndex === latest);
  t.ok('新しい結果で上書きする', received.length === 2 && received[1] === latest && ready === 2 && requests.length === 2);
  const pendingIndex = threadIndex.refresh();
  threadIndex.onEvent({ type: 'channelPost' });
  threadIndex.dispose();
  requests[2].resolve([]);
  await pendingIndex;
  t.ok('索引の解除で取得済みの応答と次の取得を取り消す', received.length === 2 && await threadIndex.refresh() === undefined && requests.length === 3);

  // ---- 並べ方
  const channels = [
    { id: 'c_3', kind: 'channel', name: 'mobile-release', archivedAt: 5 },
    { id: 'c_1', kind: 'channel', name: 'daily', unread: 2 },
    { id: 'c_d', kind: 'dm', name: 'Owl', botId: 'b_owl', unread: 1, mentions: 1 },
    { id: 'c_2', kind: 'channel', name: 'Checkout-perf', unread: 1, mentions: 2 },
    { id: 'c_4', kind: 'channel', name: 'checkout10' },
    { id: 'c_5', kind: 'channel', name: 'checkout9' },
  ];
  const pair = { id: 'c_pair', kind: 'direct', name: 'Mika' };
  t.ok('人どうしの DM はチャンネル・bot の行と分ける', !sideChannels([pair]).length
    && selectedRow({ kind: 'channel', id: pair.id }, [{ id: 'b_owl', dmChannelId: 'c_d' }]).kind === 'channel');
  const names = sideChannels(channels).map((c) => c.name).join(',');
  t.ok('DM は出さない・名前順（大小を区別せず、数は数として）・アーカイブは後ろ', names === 'Checkout-perf,checkout9,checkout10,daily,mobile-release', names);
  t.ok('入力を変えない・空でも落ちない', channels[0].name === 'mobile-release' && sideChannels(undefined).length === 0);

  // ---- bot の状態（一覧の会話の印から。会話が無ければ bots.list の rowState）
  const owl = { id: 'b_owl', state: 'idle', dmChannelId: 'c_dm_owl' }, lynx = { id: 'b_lynx', state: 'waiting' }, kit = { id: 'b_kit', state: 'working' };
  const sessions = [{ id: 's1', bot: { botId: 'b_owl', channelId: 'c_1', threadId: 'p_1', kind: 'thread' } }, { id: 's2', bot: { botId: 'b_owl', channelId: 'c_dm_owl', kind: 'dm' } },
    { id: 's3', bot: { botId: 'b_lynx' } }, { id: 's4' }];
  t.ok('走っている会話があれば作業中', botState(owl, { sessions, runningIds: new Set(['s1']) }) === 'working');
  t.ok('DM の会話があなたを待っていれば、走っていてもあなた待ちが先', botState(owl, { sessions, runningIds: new Set(['s1']), waitingIds: new Set(['s2']) }) === 'waiting');
  t.ok('会話が一覧にあって動いていなければ待機（bots.list の古い state を使わない）', botState(lynx, { sessions }) === 'idle');
  t.ok('会話が一覧に 1 つも無ければ bots.list の rowState（無い古いホストは state）', botState(kit, { sessions }) === 'working' && botState({ id: 'b_x' }, {}) === 'idle'
    && botState({ ...kit, state: 'waiting', rowState: 'idle' }, { sessions }) === 'idle' && botState({ ...kit, state: 'waiting' }, { sessions }) === 'waiting');
  // あなた待ちの ◆ は、行を押すと開く DM に答えるものがあるときだけ。チャンネルのスレッド・ToDo の返事待ち（waitingIds に入る）は、そのスレッドの行が出す
  t.ok('チャンネルのスレッドの会話だけが待っていれば（DM は空）、bot の行はあなた待ちにしない', botState(owl, { sessions, waitingIds: new Set(['s1']) }) === 'idle'
    && botState(owl, { sessions, runningIds: new Set(['s1']), waitingIds: new Set(['s1']) }) === 'working');
  t.ok('DM の無い bot・スレッドの無いルーティンの会話の待ちも bot の行に出さない',
    botState({ id: 'b_owl' }, { sessions, waitingIds: new Set(['s2']) }) === 'idle'
    && botState(owl, { sessions: [{ id: 'r1', bot: { botId: 'b_owl', channelId: 'c_1', kind: 'routine' } }], waitingIds: new Set(['r1']) }) === 'idle');
  const emptyDmBots = [owl, { id: 'b_mgr', dmChannelId: 'c_dm_mgr' }];
  const threadWaits = [{ id: 'm1', bot: { botId: 'b_mgr', channelId: 'c_2', threadId: 'p_2', kind: 'thread' } }, ...sessions];
  t.ok('空の DM の bot が並んでも、ほかのスレッドの待ちで左のアイコン列の点を bot から立てない（スレッドの待ちは channelThreadsWaiting が立てる）',
    tabDots({ botStates: emptyDmBots.map((b) => botState(b, { sessions: threadWaits, waitingIds: new Set(['s1', 'm1']) })) }).channels === null);
  t.ok('使用量の上限で休んでいれば休憩中。作業中・あなた待ちが先、解除の時刻を過ぎたら待機', botState({ ...lynx, restingUntil: 2000 }, { sessions, now: 1000 }) === 'resting'
    && botState({ ...owl, restingUntil: 2000 }, { sessions, runningIds: new Set(['s1']), now: 1000 }) === 'working' && botState({ ...lynx, restingUntil: 2000 }, { sessions, now: 3000 }) === 'idle');

  const worktree = { origin: '/projects/repo' };
  const workSessions = [
    { id: 'w1', cwd: '/trees/work', worktree, lastModified: 10 },
    { id: 'w2', cwd: '/projects/other', lastModified: 20 },
    { id: 'w3', cwd: '/projects/pending', lastModified: 30, unsent: true },
  ];
  const workRow = (sessionIds, live) => sidebarRows({
    sessions: workSessions,
    runningIds: new Set(), waitingIds: new Set(), bgWaiting: new Map(),
    threadIndex: { threads: [{ channelId: 'c_1', threadId: 'p_0', sessions: sessionIds, live }] },
  }, [], () => false).threadRows[0];
  const workSessionIds = { b_owl: 'w1', b_lynx: 'w2', b_kit: 'w3' };
  t.ok('作業を始めていない bot のフォルダーは出さない', !workRow({ b_kit: 'w3' }).cwd);
  const activeWork = workRow(workSessionIds, { b_owl: 'working' });
  t.ok('最近終了した会話より稼働中のフォルダーを優先し、作業ツリーの元を渡す', activeWork.cwd === '/trees/work' && activeWork.worktree === worktree);
  t.ok('複数が稼働中なら各フォルダーを渡し、終了後は最後に使った作業場所を出す',
    workRow(workSessionIds, { b_owl: 'working', b_lynx: 'working' }).workFolders?.join(',') === '/trees/work,/projects/other'
    && workRow(workSessionIds).cwd === '/projects/other');

  // bot の DM の会話は索引に入らない。裏の作業が残っていれば、Bots の行がまとめる行（dmRows）に衛星として渡す。
  // 走りと承認待ちは botState が数えるので持たせない（二重にしない）
  const dmSessions = [
    { id: 'dm1', bot: { botId: 'b_owl', channelId: 'c_dm', kind: 'dm' }, lastModified: 5 },
    { id: 'dm2', bot: { botId: 'b_lynx', channelId: 'c_dm2', kind: 'dm' }, lastModified: 6 },
    { id: 'th1', bot: { botId: 'b_owl', channelId: 'c_1', threadId: 'p_0', kind: 'thread' }, lastModified: 7 },
  ];
  const dm = sidebarRows({
    sessions: dmSessions, runningIds: new Set(['dm2']), waitingIds: new Set(['dm2']),
    bgWaiting: new Map([['dm1', 2], ['th1', 1]]), threadIndex: { threads: [] },
  }, [], () => false);
  t.ok('DM の会話の裏の作業だけを、DM のチャンネルの行として渡す（スレッドの会話・裏の無い DM は渡さない）',
    dm.dmRows.length === 1 && dm.dmRows[0].thread.channelId === 'c_dm' && dm.bgWaiting.get(dm.dmRows[0].id) === 2
    && !dm.runningIds.has(dm.dmRows[0].id) && !dm.waitingIds.has(dm.dmRows[0].id));
  const dmMark = groupMarkState(dm.dmRows, { bgWaiting: dm.bgWaiting });
  t.ok('その行を groupMarkState に通すと衛星（数は 2）。あなた待ちは足さない', dmMark.kind === 'behind' && dmMark.behind === 2 && dmMark.waitingCount === 0);

  // ---- サーバーの bots.list の rowState（ほかのホストの bot の行・会話が一覧に無い bot の行の元）も、DM の承認待ちだけをあなた待ちにする
  {
    const scratch = mkdtempSync(path.join(os.tmpdir(), 'bot-row-state-'));
    try {
      const metas = {};
      const backend = { id: 'fake', modes: () => ({ default: { scope: 'workspace', autonomy: 'ask' } }) };
      const runtime = { turns: new Map(), waiting: new Map() };
      const host = {
        listBackends: () => [backend], getBackend: () => backend, currentLocale: () => 'ja', resolveModel: async () => '', resolveEffort: async () => '',
        createConversation: async () => 'unused', runtime,
        store: { getAll: async () => metas, get: async (id) => metas[id] ?? {}, setMeta: async () => {}, setMode: async () => {}, setModel: async () => {}, setSessionData: async () => {} },
      };
      const svc = createBotService({ dataDir: scratch, host, channels: { createDm: async ({ bot }) => ({ id: `dm_${bot.id}`, kind: 'dm' }) } });
      await svc.start();
      const made = await svc.create({ name: 'Manager', backend: 'fake' }, { kind: 'human' });
      metas.th = { bot: { botId: made.id, channelId: 'c_1', threadId: 'p_1', kind: 'thread' } };
      metas.dm = { bot: { botId: made.id, channelId: made.dmChannelId, kind: 'dm' } };
      const row = async () => (await svc.overview({}))[0];
      runtime.waiting.set('w1', { payload: { sessionId: 'th' } });
      const threadOnly = await row();
      t.ok('スレッドの承認待ちだけなら、bot 全体の state はあなた待ち・行の rowState は待機', threadOnly.state === 'waiting' && threadOnly.rowState === 'idle'
        && botState({ ...threadOnly }, {}) === 'idle', JSON.stringify([threadOnly.state, threadOnly.rowState]));
      runtime.turns.set('t1', { info: { sessionId: 'th' } });
      t.ok('スレッドが走っていれば行は作業中', (await row()).rowState === 'working');
      runtime.waiting.set('w2', { payload: { sessionId: 'dm' } });
      t.ok('DM の承認待ちがあれば行もあなた待ち', (await row()).rowState === 'waiting');
      svc.stop?.();
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  }

  // ---- タブの点（05-2: 作業中 ◌ は出さない。05-3: あなた待ちの点は見ている側でも片付くまで残す）
  const dots = (o) => tabDots({ channels: [], botStates: [], chats: {}, ...o });
  t.ok('Chats を見ていて bot があなた待ち → Channels に mark', dots({ tab: 'chats', botStates: ['idle', 'waiting'] }).channels === 'mark');
  t.ok('あなた宛ては未読より優先。未読だけなら選択中の面にも出す', dots({ channels: [{ mentions: 1, unread: 3 }] }).channels === 'mark'
    && dots({ botStates: ['working'] }).channels === null && dots({ tab: 'channels', channels: [{ unread: 3 }] }).channels === 'unread'
    && dots({ channelThreadsUnread: true }).channels === 'unread');
  t.ok('アーカイブしたチャンネルの未読は数えない', dots({ tab: 'chats', channels: [{ unread: 3, mentions: 1, archivedAt: 1 }] }).channels === null);
  t.ok('見ている側でもあなた待ちが残っている間は mark を残す', dots({ tab: 'channels', botStates: ['waiting'], chats: { waiting: true } }).channels === 'mark'
    && dots({ tab: 'channels', chats: { waiting: true } }).chats === 'mark');
  t.ok('チャット側でも未読を表示し、あなた待ちを優先する', dots({ chats: { waiting: true, unread: true } }).chats === 'mark'
    && dots({ chats: { running: true } }).chats === null && dots({ tab: 'chats', chats: { unread: true } }).chats === 'unread'
    && dots({}).chats === null);

  // ---- 検索の行
  const rows = channelNameRows(channels, parseTerms('check'));
  t.ok('名前の一致: 全角・大小を畳んで部分一致。DM は出さない', rows.map((r) => r.channelName).join(',') === 'Checkout-perf,checkout9,checkout10'
    && channelNameRows(channels, parseTerms('ＣＨＥＣＫ　perf')).length === 1 && channelNameRows(channels, parseTerms('owl')).length === 0);
  t.ok('名前の一致: 語が無ければ出さない・"…" は畳まない', channelNameRows(channels, []).length === 0 && channelNameRows(channels, parseTerms('"Check"')).length === 1);
  t.ok('名前の一致の行の形（id は投稿と重ならない）', rows[0].id === 'channel:c_2' && rows[0].channelId === 'c_2' && !rows[0].postId);
  const hits = [{ channelId: 'c_2', channelName: 'checkout-perf', postId: 'p_1', threadId: 'p_0', author: { kind: 'bot', botId: 'b_owl' }, at: 9, snippet: '…N+1 を直した' },
    { channelId: 'c_1', channelName: 'daily', postId: 'p_2', threadId: null, author: { kind: 'human' }, at: 7, snippet: 'おはよう' }];
  const posts = postRows(hits, (a) => (a.kind === 'bot' ? 'Owl' : 'あなた'));
  t.ok('投稿の行: 誰の発言か・抜粋・時刻・スレッド', posts[0].who === 'Owl' && posts[1].who === 'あなた' && posts[0].snippet === '…N+1 を直した'
    && posts[0].lastModified === 9 && posts[0].threadId === 'p_0' && posts[1].threadId === null && posts[0].id === 'post:c_2:p_1');
  t.ok('開く先: スレッドの中の投稿はスレッドも開き、投稿の行は着いたその投稿へ送る（channels:show の detail）',
    JSON.stringify(showDetail(posts[0])) === '{"kind":"channel","id":"c_2","threadId":"p_0","postId":"p_1"}'
    && JSON.stringify(showDetail(posts[1])) === '{"kind":"channel","id":"c_1","postId":"p_2"}' && JSON.stringify(showDetail(rows[0])) === '{"kind":"channel","id":"c_2"}');

  // ---- 脇で選ばれて見える行
  const bots = [{ id: 'b_owl', dmChannelId: 'c_d' }];
  t.ok('チャンネル → その行。DM → bot の行。bot のページ → bot の行。作る画面・無し → 無し',
    selectedRow({ kind: 'channel', id: 'c_1' }, bots)?.id === 'c_1' && JSON.stringify(selectedRow({ kind: 'channel', id: 'c_d' }, bots)) === '{"kind":"bot","id":"b_owl"}'
    && selectedRow({ kind: 'bot', id: 'b_owl' }, bots)?.kind === 'bot' && selectedRow({ kind: 'bot', id: 'new' }, bots) === null && selectedRow(null, bots) === null);

  // ---- 配線（setupChannels に偽の request とルーターを渡して動かして見る）
  const index = read('web/channels/index.mjs');
  t.ok('部品の一覧に脇が入っている（タブは関数で渡す。一覧の後で作られるため）', /const sidebar = createSidebar\(host, \(\) => tabs\);\s*parts\.push\(sidebar\)/.test(index) && /from '\.\/sidebar\.mjs'/.test(index));
  t.ok('チャンネルの設定とアーカイブは行の hostId で host.invokeOn へ送る',
    /host\.invokeOn\(channel\?\.hostId,\s*'bots\.list'/.test(index)
    && /host\.invokeOn\(channel\?\.hostId,\s*'channels\.archive'/.test(index));
  {
    // React の入口（generated/react.mjs）は組み立てずに stub へ差し替える。stub が出す名前は手で並べない。
    // 一度 react.mjs を外に置いたまま束ね、束ねた結果が react.mjs から読む名前を拾って、その名前だけを出す
    // （React へ移すたびに一覧を足し忘れて、この試験が組み立ての段階で落ちていた。#716・#717）。
    const reactEntry = 'pleiad-react-entry';
    const others = (b) => {
      b.onResolve({ filter: /i18n\.mjs$/ }, (args) => ({
        path: new URL(args.path, pathToFileURL(args.importer)).href,
        external: true,
      }));
      b.onResolve({ filter: /^\// }, (args) => (args.kind === 'entry-point' ? null : { path: args.path, external: true }));
    };
    const options = {
      entryPoints: [fileURLToPath(new URL('../../web/channels/index.mjs', import.meta.url))],
      bundle: true,
      platform: 'node',
      format: 'esm',
      write: false,
    };
    const probe = await build({ ...options, plugins: [{
      name: 'react-entry-external',
      setup(b) {
        b.onResolve({ filter: /generated\/react\.mjs$/ }, () => ({ path: reactEntry, external: true }));
        others(b);
      },
    }] });
    const probeText = probe.outputFiles[0].text;
    const quoted = `["']${reactEntry}["']`;
    const stubNames = [...new Set([...probeText.matchAll(new RegExp(`import\\s*\\{([^}]*)\\}\\s*from\\s*${quoted}`, 'g'))]
      .flatMap(m => m[1].split(',').map(part => part.trim().split(/\s+as\s+/)[0]).filter(Boolean)))];
    t.ok('React の入口から読む名前を、束ねた結果から名前つきの import として拾えた（* as や既定の import は名前を拾えないので使わない）',
      stubNames.length > 0 && !new RegExp(`import\\s+(\\*|\\w+)[^;]*from\\s*${quoted}`).test(probeText), stubNames.join(','));
    // 畳んだ行は呼ぶ側が el・body を使うので、器だけ同じ形で返す
    const stubCode = stubNames.filter(n => n !== 'foldRow').map(n => `export const ${n} = () => ({});`).join('\n')
      + '\nexport const foldRow = ({ id }) => { const el = document.createElement("details"); if (id) el.id = id; const body = document.createElement("div"); el.append(body); return { el, body, setValue: () => {} }; };';
    const bundled = await build({ ...options, plugins: [{
      name: 'stub-react-entry',
      setup(b) {
        b.onResolve({ filter: /generated\/react\.mjs$/ }, () => ({ path: 'react-stub', namespace: 'stub' }));
        others(b);
        b.onLoad({ filter: /react-stub/, namespace: 'stub' }, () => ({ contents: stubCode }));
      },
    }] });
    const { setupChannels } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`);
    const prevDoc = globalThis.document;
    const prevLoc = globalThis.location;
    const prevStorage = globalThis.localStorage;
    const prevCustomEvent = globalThis.CustomEvent;
    try {
      installDomStub();
      globalThis.localStorage = { getItem: () => null, setItem() {} };
      globalThis.CustomEvent = class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } };
      const mk = (tag, id, cls = '') => { const n = new N(tag); if (id) n.id = id; if (cls) n.className = cls; return n; };
      const bodyEl = mk('div', 'channelsBody');
      const faceGroup = mk('div', 'sideFace', 'side-face');
      const faceChats = mk('button', 'faceChats'); faceChats.dataset.face = 'chats';
      const chatWrap = mk('span', 'faceChatsWrap', 'side-face-ico-wrap');
      chatWrap.append(mk('svg', '', 'side-face-ico side-face-chat'));
      faceChats.append(chatWrap);
      const faceChannels = mk('button', 'faceChannels'); faceChannels.dataset.face = 'channels';
      const channelWrap = mk('span', 'faceChannelsWrap', 'side-face-ico-wrap');
      channelWrap.append(mk('svg', '', 'side-face-ico side-face-hash'));
      faceChannels.append(channelWrap);
      faceGroup.append(faceChats, faceChannels);
      faceGroup.querySelectorAll = (sel) => (sel === '[data-face]' ? [faceChats, faceChannels] : N.prototype.querySelectorAll.call(faceGroup, sel));
      const byId = new Map([
        ['channelsBody', bodyEl], ['sideFace', faceGroup],
        ['faceChats', faceChats], ['faceChatsWrap', chatWrap],
        ['faceChannels', faceChannels], ['faceChannelsWrap', channelWrap],
      ]);
      document.documentElement = mk('html');
      document.body = mk('body');
      document.querySelector = () => null;
      document.getElementById = (id) => byId.get(id) ?? null;

      const localCalls = [];
      const remoteCalls = [];
      const router = createHostRouter({
        localHostId: () => 'host-local',
        localRequestHost: async (command, args) => { localCalls.push({ command, args }); return { ok: true }; },
        hostConnections: {
          hostConnection: (id) => ({
            hostId: id, kind: 'desktop', state: 'ready', generation: 1,
            command: async (command, args) => { remoteCalls.push({ hostId: id, command, args }); return { ok: true }; },
          }),
        },
      });
      const actions = createChannelActions(router.requestHost);
      let channelsHost = null;
      const navigated = [];
      const sessionsOpened = [];
      const ui = setupChannels({
        ...actions,
        createDeleteConfirmation: (h) => { channelsHost = h; return {}; },
        createBotPage: () => ({}),
        noteView() {},
        onOpenView() {},
        openSidebar() {},
        navigate(address) { navigated.push(address); },
        openSession(id, opts) { sessionsOpened.push({ id, opts }); },
        side: {},
        state: { sessions: [], backends: [] },
      }, { legacyEvents: false });
      localCalls.length = 0;
      remoteCalls.length = 0;

      await ui.show({ kind: 'channel', id: 'c-b', hostId: 'host-b' });
      await channelsHost.invoke('channels.read', { channelId: 'c-b' });
      await channelsHost.invoke('delegation.hostView', { taskId: 'ply-1', hostId: 'host-local' });
      await ui.toggleArchiveChannel({ id: 'c-b', hostId: 'host-b', archivedAt: null });
      await ui.show({ kind: 'channel', id: 'c-local' });
      await channelsHost.invoke('channels.read', { channelId: 'c-local' });

      t.ok('setupChannels は viewHostId がほかのホストのとき host.invoke をルーター経由でそのホストへ送り、内側の args に外側の hostId を混ぜない',
        remoteCalls.length === 3
        && remoteCalls[0].hostId === 'host-b' && remoteCalls[0].args.op === 'channels.read' && !('hostId' in remoteCalls[0].args.args)
        && remoteCalls[1].hostId === 'host-b' && remoteCalls[1].args.op === 'delegation.hostView' && remoteCalls[1].args.args.hostId === 'host-local'
        && remoteCalls[2].hostId === 'host-b' && remoteCalls[2].args.op === 'channels.archive' && remoteCalls[2].args.args.on === true
        && localCalls.length === 1 && localCalls[0].args.op === 'channels.read' && localCalls[0].args.args.channelId === 'c-local',
        JSON.stringify({ localCalls, remoteCalls }));

      // channelActions の口（invoke ではない WS コマンド）も、見ている面のホストへ送る。
      // hostId を付けないと、ルーターが知らないスレッドの会話・チャンネル id を手元とみなし、手元で失敗するか手元の中身が出る
      await ui.show({ kind: 'channel', id: 'c-b', hostId: 'host-b' });
      localCalls.length = 0;
      remoteCalls.length = 0;
      await channelsHost.watchSession({ channelId: 'c-b', threadId: 't-b' });
      await channelsHost.loadToolSession('s-b');
      await channelsHost.suggestTitle('s-b');
      await channelsHost.runShell({ sessionId: 's-b', runId: 'r-b', command: 'pwd' });
      await channelsHost.loadModes('claude');
      await channelsHost.loadModels({ backend: 'claude' });
      await channelsHost.loadSkills('D:/work', 'claude');
      await channelsHost.routing.loadEfforts({ backend: 'claude' });
      await channelsHost.reportPresence(true, 's-b', 1);
      await channelsHost.scheduleEnvironment('UTC');
      await channelsHost.requestAttachment('attachStart', { sessionId: 'c-b', name: 'x.png', size: 1 });
      const routedCommands = ['watchSession', 'loadSession', 'suggestTitle', 'runShell', 'modes', 'models', 'slashSkills', 'efforts', 'presence', 'remoteStatus', 'attachStart'];
      t.ok('ほかのホストの面では channelActions の読み書き（watch・作業ログ・題・シェル・種類・スキル・在席・環境・添付の開始）をそのホストへ送り、hostId は送る内容に残さない',
        localCalls.length === 0
        && remoteCalls.length === routedCommands.length
        && remoteCalls.every((c, i) => c.hostId === 'host-b' && c.command === routedCommands[i] && !('hostId' in c.args)),
        JSON.stringify({ localCalls, remoteCalls }));
      await ui.show({ kind: 'channel', id: 'c-local' });
      localCalls.length = 0;
      remoteCalls.length = 0;
      await channelsHost.runShell({ sessionId: 's-local', runId: 'r-local', command: 'pwd' });
      await channelsHost.requestAttachment('attachStart', { sessionId: 'c-local', name: 'x.png', size: 1 });
      t.ok('手元の面では channelActions は今までどおり手元へ送る（hostId を付けない）',
        remoteCalls.length === 0 && localCalls.length === 2 && localCalls.every((c) => !('hostId' in c.args)),
        JSON.stringify({ localCalls, remoteCalls }));

      // ほかのホストのチャンネルの流れからスレッドを開く（要約の行・「スレッドで返信」は host.openThread を呼ぶ）。
      // 開く先に hostId が無いと、移動は URL の経路を通り、show が hostId 無しで呼ばれてスレッドの読み込みが手元の PC へ行く（手元に無いチャンネルで失敗する）
      navigated.length = 0;
      await ui.show({ kind: 'channel', id: 'c-b', hostId: 'host-b' });
      channelsHost.openThread('c-b', 't-b');
      await ui.show({ kind: 'channel', id: 'c-local' });
      channelsHost.openThread('c-local', 't-local');
      t.ok('ほかのホストのチャンネルから開くスレッドは、そのホストの hostId を添えて移る。手元のチャンネルからは今までどおり hostId を添えない',
        navigated.length === 2
        && navigated[0].channelId === 'c-b' && navigated[0].threadId === 't-b' && navigated[0].hostId === 'host-b'
        && navigated[1].channelId === 'c-local' && navigated[1].threadId === 't-local' && !('hostId' in navigated[1]),
        JSON.stringify(navigated));

      // 移った先: hostId のある行き先は URL の経路（hostId を持たず、show が手元の面として開く）を通らず、そのホストの面として開く
      const routes = [];
      const hostViews = [];
      const nav = createNativeNavigation({
        navigate: (route) => { routes.push(route); },
        setTab() {}, openSession: async () => false, openChannels: async () => false,
        openHostView: (address) => { hostViews.push(address); return true; },
      });
      nav.open(navigated[0]);
      t.ok('ほかのホストのスレッドへの移動は URL の経路を通らず、そのホストの面（hostId・threadId 付き）として開く',
        routes.length === 0 && hostViews.length === 1
        && hostViews[0].hostId === 'host-b' && hostViews[0].channelId === 'c-b' && hostViews[0].threadId === 't-b',
        JSON.stringify({ routes, hostViews }));
      // そのホストの面として開いた後のスレッドの読み込み（channels.read）は、手元ではなくそのホストへ行く
      await ui.show({ kind: 'channel', id: 'c-b', ...(hostViews[0]?.hostId ? { hostId: hostViews[0].hostId } : {}) });
      remoteCalls.length = 0;
      localCalls.length = 0;
      await channelsHost.invoke('channels.read', { channelId: 'c-b', threadId: 't-b' });
      t.ok('ほかのホストの面では、スレッドの読み込み（channels.read）は手元ではなくそのホストへ行く',
        remoteCalls.length === 1 && remoteCalls[0].hostId === 'host-b' && remoteCalls[0].args.op === 'channels.read' && localCalls.length === 0,
        JSON.stringify({ localCalls, remoteCalls }));
      // ほかのホストの bot のページの記憶から、記憶の元の会話を開く（BotPage の host.openSession(id)）。ホストを添えないと手元の同じ id の会話を開く
      sessionsOpened.length = 0;
      await ui.show({ kind: 'bot', id: 'b-b', hostId: 'host-b' });
      channelsHost.openSession('s-b');
      await ui.show({ kind: 'bot', id: 'b-local' });
      channelsHost.openSession('s-local');
      t.ok('ほかのホストの面から開く会話は、そのホストの hostId を添える。手元の面からは今までどおり添えない',
        sessionsOpened.length === 2
        && sessionsOpened[0].id === 's-b' && sessionsOpened[0].opts?.hostId === 'host-b'
        && sessionsOpened[1].id === 's-local' && !sessionsOpened[1].opts?.hostId,
        JSON.stringify(sessionsOpened));
      ui.dispose();
      const threadSrc = read('web/channels/thread.mjs');
      t.ok('スレッドの中から移る先（閉じる・作ったスレッド・分かれ道）は、今の面のホストを添える口（navigateHere）を通る',
        !/host\.navigate\(\{\s*kind:\s*'channel'/.test(threadSrc) && (threadSrc.match(/navigateHere\(\{\s*kind:\s*'channel'/g) ?? []).length === 4,
        threadSrc.match(/host\.navigate\([^)]*\)/g)?.join(' | '));

      let fallbackHost = null;
      const fallbackBase = [];
      const uiNoRemote = setupChannels({
        invoke: async (op, args) => { fallbackBase.push({ op, args }); return {}; },
        createDeleteConfirmation: (h) => { fallbackHost = h; return {}; },
        createBotPage: () => ({}),
        noteView() {},
        onOpenView() {},
        openSidebar() {},
        navigate() {},
        side: {},
        state: { sessions: [], backends: [] },
      }, { legacyEvents: false });
      fallbackBase.length = 0;
      const noRemoteErr = await Promise.resolve().then(() => fallbackHost.invokeOn('host-b', 'channels.archive', { channelId: 'c-b' })).then(() => null, (e) => e);
      uiNoRemote.dispose();
      t.ok('setupChannels に invokeOn も hostConnections も無いとき、ほかのホスト宛てを手元へ流さず throw する',
        noRemoteErr instanceof Error && fallbackBase.length === 0,
        JSON.stringify({ err: noRemoteErr?.message, fallbackBase }));

      // チャンネル・スレッド・bot の面から移る口（navigateHere）。ほかのホストの面なら行き先にそのホストを添える。
      // 添えないと移動は URL の経路を通り、移った先が手元の面として開き直されて、読み込みが手元の PC へ行く
      let hereHost = null;
      const hereNav = [];
      const uiHere = setupChannels({
        invoke: async () => ({}),
        createDeleteConfirmation: (h) => { hereHost = h; return {}; },
        createBotPage: () => ({}),
        noteView() {},
        onOpenView() {},
        openSidebar() {},
        navigate(address) { hereNav.push(address); },
        side: {},
        state: { sessions: [], backends: [] },
      }, { legacyEvents: false });
      const { openBotRun } = await import('../../web/channels/agent-run.mjs');
      await uiHere.show({ kind: 'channel', id: 'c-b', hostId: 'host-b' });
      hereHost.navigateHere?.({ kind: 'bot', id: 'b-dm' });          // DM の頭の bot 名
      openBotRun(hereHost, 'b-run');                                  // スレッドの入力欄の札 → bot の「動かし方」
      await uiHere.show({ kind: 'bot', id: 'b-dm', hostId: 'host-b' });
      hereHost.navigateHere?.({ kind: 'channel', id: 'dm-b' });      // bot のページの DM ボタン・記憶の出どころ
      hereHost.navigateHere?.({ kind: 'channel', id: 'c-x', hostId: 'host-c' });   // 行き先が自分のホストを持てばそれを使う
      await uiHere.show({ kind: 'channel', id: 'c-local' });
      hereHost.navigateHere?.({ kind: 'bot', id: 'b-local' });
      openBotRun(hereHost, 'b-local-run');
      uiHere.dispose();
      t.ok('ほかのホストの面から移る先（bot のページ・「動かし方」・DM）は、そのホストを添える。手元の面からは今までどおり添えない',
        hereNav.length === 6
        && hereNav[0].kind === 'bot' && hereNav[0].id === 'b-dm' && hereNav[0].hostId === 'host-b'
        && hereNav[1].kind === 'bot' && hereNav[1].id === 'b-run' && hereNav[1].hostId === 'host-b'
        && hereNav[2].kind === 'channel' && hereNav[2].id === 'dm-b' && hereNav[2].hostId === 'host-b'
        && hereNav[3].id === 'c-x' && hereNav[3].hostId === 'host-c'
        && hereNav[4].id === 'b-local' && !('hostId' in hereNav[4])
        && hereNav[5].id === 'b-local-run' && !('hostId' in hereNav[5]),
        JSON.stringify(hereNav));
      const feedSrc = read('web/channels/feed.mjs'), botPageSrc = read('web/ui/channels/BotPage.tsx');
      t.ok('DM の頭の bot 名・bot のページの DM ボタンと記憶の出どころは、今の面のホストを添える口（navigateHere）を通る',
        !/host\.navigate\(\{\s*kind:\s*'bot'/.test(feedSrc) && /navigateHere \?\? host\.navigate\)\(\{ kind: 'bot', id: dmBot\.id \}\)/.test(feedSrc)
        && !/host\.navigate\(\{\s*kind:\s*'channel'/.test(botPageSrc)
        && (botPageSrc.match(/navigateHere \?\? host\.navigate\)\(\{/g) ?? []).length === 2,
        [feedSrc.match(/host\.navigate[^;]*/g), botPageSrc.match(/host\.navigate[^;]*/g)].flat().join(' | '));

      // ToDo（スレッド・DM の頭、bot のページ）。ほかのホストの面なら、一覧・更新はそのホストへ送り、手元の一覧（行）を読み直さない。
      // 送り先を添えないと、手元の PC の同じ会話の id の ToDo（無いか別物）が出る
      let todoHost = null;
      const todoOpts = [];
      const todoLocal = [], todoRemote = [], todoEnsured = [];
      const uiTodo = setupChannels({
        invoke: async (op, args) => { todoLocal.push({ op, args }); return {}; },
        invokeOn: async (hostId, op, args) => { todoRemote.push({ hostId, op, args }); return {}; },
        ensureListRows: (ids) => { todoEnsured.push(ids); return Promise.resolve(true); },
        todo: (o) => { todoOpts.push(o); return { load() {}, onEvent() {} }; },
        createDeleteConfirmation: (h) => { todoHost = h; return {}; },
        createBotPage: () => ({}),
        noteView() {},
        onOpenView() {},
        openSidebar() {},
        navigate() {},
        side: {},
        state: { sessions: [], backends: [] },
      }, { legacyEvents: false });
      todoLocal.length = 0;
      todoHost.todo({ sessionId: () => 's-1' });
      const todoO = todoOpts[0];
      await uiTodo.show({ kind: 'channel', id: 'c-b', hostId: 'host-b' });
      const remoteAt = todoO?.hostId?.();
      if (remoteAt) await todoO.invokeOn(remoteAt, 'todos.list', { sessionId: 's-b' });
      const remoteEnsure = await todoHost.ensureListRows(['s-b']);
      await uiTodo.show({ kind: 'channel', id: 'c-local' });
      const localAt = todoO?.hostId?.();
      const localEnsure = await todoHost.ensureListRows(['s-local']);
      uiTodo.dispose();
      t.ok('ほかのホストの面の ToDo は、そのホストを知って読み書きをそのホストへ送り、手元の一覧を読み直さない。手元の面は今までどおり',
        remoteAt === 'host-b' && localAt === null
        && todoRemote.length === 1 && todoRemote[0].hostId === 'host-b' && todoRemote[0].op === 'todos.list'
        && !todoLocal.some((c) => c.op === 'todos.list')
        && remoteEnsure === false && localEnsure === true
        && todoEnsured.length === 1 && todoEnsured[0][0] === 's-local',
        JSON.stringify({ remoteAt, localAt, todoRemote, todoLocal, todoEnsured, remoteEnsure, localEnsure }));
      // ToDo の部品を作る所（mountClientChannels の todo）: ほかのホストの面なら invokeOn で送り、作った会話もそのホストの会話として開く。
      // 手元の一覧の名前・行は読まない
      const indexSrc = read('web/channels/index.mjs');
      const todoSvc = indexSrc.slice(indexSrc.indexOf('    todo: (o) => {'), indexSrc.indexOf('return inst;', indexSrc.indexOf('    todo: (o) => {')));
      t.ok('ToDo の部品は、ほかのホストの面では invokeOn でそのホストへ送り、作った会話をそのホストの会話として開き、手元の一覧の名前・行を読まない',
        /invoke: \(op, args\) => \{[^}]*o\.invokeOn\(at, op, args\)/.test(todoSvc)
        && /if \(at\) return nativeNavigation\.open\(\{ sessionId, hostId: at \}\)/.test(todoSvc)
        && /sessionTitle: \(sessionId\) => \(remoteHost\(\) \? '' :/.test(todoSvc)
        && /ensureRows: \(ids\) => \(remoteHost\(\) \? Promise\.resolve\(false\) :/.test(todoSvc)
        // invoke は ...o の後に置く（o の invoke で上書きされない）
        && todoSvc.indexOf('...o,') < todoSvc.indexOf('invoke: (op, args)'),
        todoSvc.slice(0, 400));
      const threadTodoSrc = read('web/channels/thread.mjs');
      t.ok('スレッドの頭の ToDo の「この会話か」は、ほかのホストの面では手元の一覧ではなくスレッドの記録の会話で見る',
        /isHere: \(sessionId\) => \{\s*(?:\/\/[^\n]*\n\s*)?if \(host\.viewHostId\?\.\(\)\) return Object\.values\(S\.thread\?\.sessions \?\? \{\}\)\.includes\(sessionId\)/.test(threadTodoSrc),
        threadTodoSrc.match(/isHere: [^\n]*\n[^\n]*\n[^\n]*/)?.[0]);
    } finally {
      globalThis.document = prevDoc;
      if (prevLoc === undefined) delete globalThis.location; else globalThis.location = prevLoc;
      if (prevStorage === undefined) delete globalThis.localStorage; else globalThis.localStorage = prevStorage;
      if (prevCustomEvent === undefined) delete globalThis.CustomEvent; else globalThis.CustomEvent = prevCustomEvent;
    }
  }
  const sidebar = read('web/channels/sidebar.mjs');
  t.ok('読むのは channels.list・bots.list・channels.search、作るのは channels.create（invoke だけ。新しい WS コマンドは足さない）',
    // ホストごとに読む（U-4-3）ので invokeAt(ホスト, …) / invokeBase(…) でもよい。どちらも invoke の道を通る
    ['channels.list', 'bots.list', 'channels.search', 'channels.create'].every((op) => new RegExp(`(?:invoke|invokeBase|invokeAt)\\([^)]*'${op.replace('.', '\\.')}'`).test(sidebar)) && !/host\.cmd\(/.test(sidebar));
  t.ok('受ける出来事', ['channelsChanged', 'channelPost', 'channelRead', 'channelThread', 'botsChanged'].every((e) => sidebar.includes(`'${e}'`)));
  t.ok('チャンネル・DM・bot の作成は Channels の移動口を使う', /host\.navigate\(detail\)/.test(sidebar) && /kind: 'bot', id: 'new'/.test(sidebar) && /b\.dmChannelId/.test(sidebar));
  t.ok('web/client.mjs・core/server.mjs には依存を足していない', !/client\.mjs|server\.mjs/.test(sidebar + read('web/channels/side-model.mjs')));
  t.ok('切り替えたら、面に関係なく前のワークスペースで開いたものを閉じ、最後の場所の記憶を消す（今の画面が無いチャットの面でも）',
    /'pleiad:workspace-switched'[\s\S]*?closeWorkspaceViews\(\);/.test(index)
    && /function closeWorkspaceViews\(\) \{[\s\S]*?lastView = null;[\s\S]*?host\.forgetViews\?\.\(\);[\s\S]*?routines\.dismiss\(\);[\s\S]*?each\('hide'\);/.test(index)
    && !/function closeWorkspaceViews\(\) \{[^}]*tabs\.set\(/.test(index));
  t.ok('bot の面の一番上は、読み込み中の古い一覧で決めず、新しい一覧を読み終えてから開く（読めなければ開かない）',
    /async function loadFresh\(\)[\s\S]*?await load\(\)[\s\S]*?S\.stale/.test(sidebar)
    && /if \(!await sidebar\.loadFresh\?\.\(\)\) return;\s*await sidebar\.openDefault\(\{ current \}\);/.test(index));
  t.ok('loadFresh は stale を自分で下ろさない（読み込み中に付いた stale を、新しい一覧の印として消さない）',
    !/async function loadFresh\(\)[\s\S]*?S\.stale = false[\s\S]*?\n  \}/.test(sidebar));
  t.ok('覚えていた場所は、今のワークスペースの一覧にあるかも見てから開き直す（bots.get・channels.get・routines.get は絞らない）',
    /return inCurrentWorkspace\(view\);/.test(sidebar) && /if \(view\?\.kind === 'routine'\) return Boolean\(getRoutineStore\(host, at\)\.get\(view\.id\)\);/.test(sidebar));
  const side = read('web/side.mjs');
  t.ok('脇は置き場所の木だけ。待ち専用の区画は作らない', /buildPlaces\(wanted\)/.test(side) && /buildHomeStatuses/.test(side) && !/bot-waits|last\.order/.test(side));
  t.ok('bot の会話の印: 一覧が無くても会話の題からチャンネル名を取り、id は出さない', /botTitleParts\(s\)\.channel/.test(side) && !/s\.bot\.channelId \?\? |#\$\{s\.bot\.channelId/.test(side));
  t.ok('bot の会話の行は状態へ落とせない・印（.row-ch）が付く（スレッドの行は状態を持つので落とせる）', /if \(!interactive \|\| \(s\.bot && !s\.thread\)\) return r;/.test(side) && /botChannelMark\(s\)/.test(side));
  t.ok('検索: チャンネルの当たりを混ぜ、出どころを添える', /connectChannels\(link\)/.test(side) && /channelsLink\.matchNames/.test(side) && /"row-src"/.test(side));

  // ---- 脇の切り替え（節 05・11: 板 1 枚・アイコン・傾き/弾む・reducedMotion・あなた待ちの点・新しいチャット）
  const html = read('web/index.html');
  const frame = read('web/ui/frame/AppFrame.tsx'), icons = read('web/ui/frame/icons.tsx'), sideCss = read('web/channels-side.css');
  const channelIcon = icons.match(/export function ChannelIcon\(\)[\s\S]*?<\/svg>/)?.[0] ?? '';
  t.ok('React のアイコン列に板 1 枚とチャット・チャンネル・ページがあり、チャンネルの札は ChannelIcon（#）を描き、新規チャットはこれまでの一覧にある',
    /<TabList[^>]*id="sideFace"/.test(frame) && frame.match(/className="side-face-plate"/g)?.length === 1
    && /id: 'faceChats'/.test(frame) && /id: 'faceChannels'/.test(frame) && /id: 'pages'/.test(frame)
    && /side-face-chat/.test(icons) && /id="newSession"/.test(html)
    && /id: 'channels'[^\n]*icon: <ChannelIcon \/>/.test(frame)
    && /className="[^"]*\bside-face-hash\b[^"]*"/.test(channelIcon)
    && /className="[^"]*\bsf-col\b[^"]*"/.test(channelIcon)
    && /className="[^"]*\bsf-col-2\b[^"]*"/.test(channelIcon)
    && /\.side-face-ico\.play \.sf-col[^{]*\{[^}]*animation:[^}]*side-face-tilt/.test(sideCss));
  const prevDoc = globalThis.document, prevLoc = globalThis.location, prevStorage = globalThis.localStorage;
  try {
    installDomStub();
    const store = new Map();
    globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
    const mk = (tag, id, cls = '') => { const n = new N(tag); if (id) n.id = id; if (cls) n.className = cls; return n; };
    document.documentElement = mk('html');
    document.body = mk('body');
    document.querySelector = () => null;
    const faceGroup = mk('div', 'sideFace', 'side-face');
    const faceChats = mk('button', 'faceChats'); faceChats.dataset.face = 'chats';
    const chatWrap = mk('span', 'faceChatsWrap', 'side-face-ico-wrap');
    const chatIco = mk('svg', '', 'side-face-ico side-face-chat');
    chatWrap.append(chatIco);
    faceChats.append(chatWrap);
    const faceChannels = mk('button', 'faceChannels'); faceChannels.dataset.face = 'channels';
    const channelWrap = mk('span', 'faceChannelsWrap', 'side-face-ico-wrap');
    const channelIco = mk('svg', '', 'side-face-ico side-face-hash');
    channelWrap.append(channelIco);
    faceChannels.append(channelWrap);
    faceGroup.append(faceChats, faceChannels);
    faceGroup.querySelectorAll = (sel) => (sel === '[data-face]' ? [faceChats, faceChannels] : N.prototype.querySelectorAll.call(faceGroup, sel));
    const byId = new Map([['sideFace', faceGroup], ['faceChatsWrap', chatWrap], ['faceChannelsWrap', channelWrap]]);
    document.getElementById = (id) => byId.get(id) ?? null;

    setReducedMotion(false);
    const tabs = createSideTabs();
    t.ok('初期表示では data-on が chats で、アイコンは動かない（play が付かない）',
      faceGroup.dataset.on === 'chats' && faceChats.getAttribute('aria-pressed') === 'true'
      && !chatIco.classList.contains('play') && !channelIco.classList.contains('play'));

    tabs.set('channels');
    t.ok('チャンネルへ切り替えると data-on が channels になり、チャンネル側だけに play が付く',
      faceGroup.dataset.on === 'channels' && faceChannels.getAttribute('aria-pressed') === 'true'
      && channelIco.classList.contains('play') && !chatIco.classList.contains('play'));

    tabs.set('chats');
    t.ok('チャットへ戻すと data-on が chats になり、チャット側だけに play が付く',
      faceGroup.dataset.on === 'chats' && chatIco.classList.contains('play') && !channelIco.classList.contains('play'));

    setReducedMotion(true);
    tabs.set('channels');
    t.ok('reducedMotion では切り替えても play が付かない',
      faceGroup.dataset.on === 'channels' && !channelIco.classList.contains('play') && !chatIco.classList.contains('play'));

    tabs.setDot('chats', 'mark');
    t.ok('あなた待ちはアイコン右上の点（has-wait）と読み上げ名・title を付ける',
      chatWrap.classList.contains('has-wait')
      && faceChats.getAttribute('aria-label') === 'チャット · あなたを待っている会話があります' && faceChats.attrs.title?.length > 0);
    tabs.set('chats');
    t.ok('今いる側へ切り替えても、あなた待ちが残っている間は点が消えない',
      chatWrap.classList.contains('has-wait') && faceChats.getAttribute('aria-label') === 'チャット · あなたを待っている会話があります');
    tabs.setDot('chats', 'working');
    t.ok('作業中（working）は点を出さず、ラベルも外す',
      !chatWrap.classList.contains('has-wait') && !faceChats.hasAttribute('aria-label') && !faceChats.hasAttribute('title'));
    tabs.setDot('channels', 'mark');
    t.ok('チャンネルの札の読み上げ名は「チャンネル」（bot ではない）',
      faceChannels.getAttribute('aria-label') === 'チャンネル · あなたを待っているものがあります', faceChannels.getAttribute('aria-label'));
    tabs.setDot('channels', 'unread');
    t.ok('チャンネルの未読の読み上げ名も「チャンネル」から始まる',
      /^チャンネル · /.test(faceChannels.getAttribute('aria-label') ?? ''), faceChannels.getAttribute('aria-label'));
    tabs.setDot('channels', null);
    t.ok('印が消えたら点と aria-label と title を外す',
      !channelWrap.classList.contains('has-wait') && !faceChannels.hasAttribute('aria-label') && !faceChannels.hasAttribute('title'));
  } finally {
    setReducedMotion(null);
    globalThis.document = prevDoc;
    globalThis.location = prevLoc;
    if (prevStorage === undefined) delete globalThis.localStorage; else globalThis.localStorage = prevStorage;
  }

  // ---- 本体の会話の配線（複数ホスト。client-wire は generated の入口を読むので、ここでは配線の結び方を確かめる）
  const sessionWire = read('web/client-wire/session.mjs');
  const listsWire = read('web/client-wire/lists.mjs');
  const panelsWire = read('web/client-wire/panels.mjs');
  const historyWire = read('web/client-wire/history.mjs');
  const conversationWire = read('web/client-wire/conversation.mjs');
  t.ok('本体の会話のうち会話を選んで送る口は、手元専用の transport ではなく hostTransport（宛先を振り分ける口）を渡す',
    /mountMainSessionSettings\(\{\s*transport: app\.hostTransport/.test(sessionWire)
    && /createMainConversationSelection\(\{[\s\S]*?transport: app\.hostTransport/.test(sessionWire)
    && /createHistoryTitle\(\{[\s\S]*?transport: app\.hostTransport/.test(listsWire)
    && /mountMainConversationDrafts\(\{[\s\S]*?transport: app\.hostTransport/.test(panelsWire)
    && /createApprovalPresentation\(\{[\s\S]*?transport: app\.hostTransport/.test(historyWire));
  t.ok('client-wire/conversation.mjs は hosts.mjs の readRunning（ホストごとに running を読む）を手元の running で上書きしない',
    !/app\.readRunning\s*=\s*async/.test(conversationWire));
  const presenceSrc = read('web/presence.mjs');
  t.ok('チャンネルの在席の報告は、見ている面のホストへ送る',
    /channelActions\.reportPresence\(visible, sessionId, shownAt, channelsUi\.viewHostId\?\.\(\) \?\? null\)/.test(presenceSrc));
}
