// 別の PC から、このホストの Pleiad を使うときの入力欄（web/host-agents.mjs・web/composer-vocab.mjs・web/session-store.mjs・
// web/composer/main-controls.mjs）。入力欄のエージェント・モデル・既定のエージェントは、操作している PC（手元）ではなく、
// 開いている会話のホスト・新しい会話の欄で選んだホストから取る。モデル・エフォート・モードの一覧と鍵はホストごとに分ける。
// 手元だけの使い方（ホスト 1 つ）の鍵・問い合わせは今までと同じ形のまま。
// 新しい会話の作成と最初の送信（そのホストのホーム・エージェントで作る、送る前にそのホストの一覧で確かめる）は tests/unit/composer-new-session.mjs の 7。
import { N } from '../lib/dom-stub.mjs';
import { QueryClient } from '@tanstack/query-core';
import { vocabKey, vocabReady, defaultModelOf, modelsRequest, effortRequest, effortsKeyOf, createEffortsLoader, createEffortsView } from '../../web/composer-vocab.mjs';
import { createSessionStore } from '../../web/session-store.mjs';
import { createHostAgents, fitChoiceToHost, fitChangesToHost, newConversationCwd, pickHostBackend } from '../../web/host-agents.mjs';
import { createClientRuntime } from '../../web/client-runtime.mjs';
import { createSessionSettings } from '../../web/ui/data/session-settings.mjs';
import { endpointOf } from '../../web/agent-connections.mjs';

export const name = 'remote-composer-host';
export const title = '別の PC から使うホストの入力欄: エージェント・モデル・既定・フォルダーを、手元ではなく会話のホストから取る';

const tick = () => new Promise((resolve) => setImmediate(resolve));
const settle = async () => { for (let i = 0; i < 8; i++) await tick(); };

export default async function (t) {
  // ---- 一覧の鍵と問い合わせ: ほかのホストはホストを足して分ける。手元は今までと同じ形 ----
  {
    const local = vocabKey({ backend: 'codex', account: '', cwd: '/w' });
    t.ok('手元の鍵は今までと同じ形（エージェント・アカウント・作業場所の 3 つ）', local === JSON.stringify(['codex', '', '/w'])
      && vocabKey({ backend: 'codex', cwd: '/w', hostId: 'local' }) === local && vocabKey({ backend: 'codex', cwd: '/w', hostId: '' }) === local);
    t.ok('ほかのホストの鍵は、同じエージェント・作業場所でも手元の鍵と違い、ホストごとにも違う',
      vocabKey({ backend: 'codex', cwd: '/w', hostId: 'host-b' }) !== local
      && vocabKey({ backend: 'codex', cwd: '/w', hostId: 'host-b' }) !== vocabKey({ backend: 'codex', cwd: '/w', hostId: 'host-c' }));
    t.ok('モデルの一覧の問い合わせは、ほかのホストならホストを付ける（手元は付けない）',
      modelsRequest({ backend: 'codex', hostId: 'host-b' }).hostId === 'host-b' && !('hostId' in modelsRequest({ backend: 'codex', hostId: 'local' })));
    t.ok('エフォートの問い合わせと段の鍵も、ほかのホストならホストを付けて分ける',
      effortRequest({ backend: 'codex', model: 'm', hostId: 'host-b' }).hostId === 'host-b' && !('hostId' in effortRequest({ backend: 'codex', model: 'm' }))
      && effortsKeyOf({ backend: 'codex', model: 'm', hostId: 'host-b' }) !== effortsKeyOf({ backend: 'codex', model: 'm' }));
  }

  // ---- 一覧の控え（session-store）: ほかのホストの一覧はそのホストへ問い合わせ、手元の一覧と混ぜない ----
  {
    const reads = [];
    const store = createSessionStore({ queryClient: new QueryClient(), cmd: async (command, args) => {
      reads.push({ command, args });
      if (command === 'modes') return { [args.hostId ? 'remote-mode' : 'local-mode']: {} };
      return { [args.hostId ? 'remote-model' : 'local-model']: {} };
    } });
    const remoteKey = vocabKey({ backend: 'codex', cwd: '/home/b', hostId: 'host-b' });
    const localKey = vocabKey({ backend: 'codex', cwd: 'C:/w' });
    const remote = await store.vocab.get(remoteKey);
    const local = await store.vocab.get(localKey);
    t.ok('ほかのホストのモデル・モードの一覧は、hostId を付けてそのホストへ問い合わせる',
      reads.some(r => r.command === 'models' && r.args.hostId === 'host-b' && r.args.cwd === '/home/b')
      && reads.some(r => r.command === 'modes' && r.args.hostId === 'host-b'), JSON.stringify(reads));
    t.ok('手元のモデル・モードの問い合わせには hostId を付けない（今までと同じ）',
      reads.filter(r => !r.args.hostId).length === 2 && reads.some(r => r.command === 'modes' && r.args.backend === 'codex' && Object.keys(r.args).length === 1));
    t.ok('ほかのホストの一覧と手元の一覧は別に持つ',
      'remote-model' in remote.models && 'remote-mode' in remote.modes && 'local-model' in local.models && 'local-mode' in local.modes);
    t.ok('手元の一覧を探すときに、ほかのホストの一覧を手元の代わりにしない',
      'local-model' in (store.vocab.find('codex', '', false)?.models ?? {}));
    await store.refreshVocab('codex', '', '/home/b', 'host-b');
    t.ok('読み直しもそのホストへ問い合わせる', reads.filter(r => r.command === 'models' && r.args.hostId === 'host-b').length === 2);
  }

  // ---- そのホストに合わせる（選んだエージェント・持ち越す変更・フォルダー） ----
  {
    const list = [{ id: 'codex' }, { id: 'devin', requiresPlusSignIn: true }];
    t.ok('既定は prefs のエージェント（使えるなら）、無ければ使える先頭',
      pickHostBackend(list, 'codex') === 'codex' && pickHostBackend(list, 'claude') === 'codex' && pickHostBackend(list, 'devin') === 'codex'
      && pickHostBackend([], 'codex') === null);
    const choice = { backend: 'claude', model: 'opus', effort: 'high', mode: 'plan', endpoint: '', account: 'a', cwd: '/x', status: null };
    t.ok('そのホストに無いエージェントを選んでいたら、エージェントとそれに付く値を外す（ほかの値は残す）',
      JSON.stringify(fitChoiceToHost(choice, list)) === JSON.stringify({ cwd: '/x', status: null }));
    t.ok('そのホストにあるエージェント・一覧が読めていない・手元（一覧が null）なら、そのまま',
      fitChoiceToHost({ ...choice, backend: 'codex' }, list).model === 'opus' && fitChoiceToHost(choice, null) === choice);
    const changes = [{ backend: 'claude', model: '' }, { model: 'gpt-5' }, { cwd: '/home/b/x' }];
    t.ok('持ち越す変更から、そのホストに無いエージェントの変更を外す（後で選んだモデル・フォルダーは残す）',
      JSON.stringify(fitChangesToHost(changes, list)) === JSON.stringify([{ model: 'gpt-5' }, { cwd: '/home/b/x' }]));
    t.ok('一覧が読めていなければ持ち越す変更はそのまま', fitChangesToHost(changes, null) === changes);

    t.ok('手元に作るときは今までどおり（入力欄のフォルダー → 手元のホーム）',
      newConversationCwd({ composerCwd: 'C:/w', localHome: 'C:/home' }) === 'C:/w' && newConversationCwd({ localHome: 'C:/home' }) === 'C:/home');
    t.ok('ほかのホストに作るとき、入力欄のフォルダーが手元のものなら、そのホストのホーム',
      newConversationCwd({ composerCwd: 'C:/w', cwdHost: 'local', host: 'host-b', hostHome: '/home/b', localHome: 'C:/home' }) === '/home/b');
    t.ok('そのホストで選んだフォルダーなら、それを使う',
      newConversationCwd({ composerCwd: '/home/b/repo', cwdHost: 'host-b', host: 'host-b', hostHome: '/home/b' }) === '/home/b/repo');
    t.ok('そのホストのホームが分からなければ空（サーバーがそのホストのホームにする）。手元のパスは送らない',
      newConversationCwd({ composerCwd: 'C:/w', cwdHost: 'local', host: 'host-b', localHome: 'C:/home' }) === '');
    t.ok('明示の cwd はどのホストでも優先', newConversationCwd({ cwd: '/given', composerCwd: 'C:/w', host: 'host-b', hostHome: '/home/b' }) === '/given');
  }

  // ---- ホストごとのエージェントの一覧・既定・ログインの状態（createHostAgents） ----
  {
    const asked = [];
    let clock = 0, failBackends = false, changes = 0;
    const agents = createHostAgents({
      now: () => clock,
      onChange: () => { changes++; },
      request: async (command, args) => {
        asked.push({ command, args });
        if (command === 'backends') {
          if (failBackends) throw new Error('offline');
          return [{ id: 'codex', label: 'Codex', capabilities: { accounts: false } }, { id: 'devin', label: 'Devin' }];
        }
        if (command === 'prefs') return { backend: 'devin', backends: { devin: { model: 'swe' } } };
        if (command === 'authStatus') return { supported: true, loggedIn: args.backend === 'devin' };
        throw new Error(command);
      },
    });
    t.ok('手元は扱わない（一覧は null で、呼ぶ側が手元の一覧を使う）',
      !agents.isRemote('local') && !agents.isRemote('') && agents.listOn('local') === null && agents.defaultOn('local') === null && agents.rowsOn('local') === null);
    t.ok('まだ読めていないホストは null（手元の一覧で代わりにしない）', agents.listOn('host-b') === null && agents.defaultOn('host-b') === null);
    const first = agents.load('host-b');
    t.ok('読んでいる間の呼び出しは同じ約束に相乗りする', agents.load('host-b') === first);
    await first;
    t.ok('そのホストへ hostId を付けて一覧・prefs・ログインの状態を問い合わせる',
      asked.filter(a => a.command === 'backends').length === 1 && asked.every(a => a.args.hostId === 'host-b')
      && asked.filter(a => a.command === 'authStatus').length === 2, JSON.stringify(asked));
    t.ok('そのホストの一覧・既定（そのホストの prefs）・prefs・能力を返す',
      agents.listOn('host-b').map(b => b.id).join() === 'codex,devin' && agents.defaultOn('host-b') === 'devin'
      && agents.prefsOn('host-b').backends.devin.model === 'swe' && agents.capsOn('host-b', 'codex').accounts === false);
    t.ok('ログインの状態はホストごと', agents.authOn('host-b', 'devin')?.loggedIn === true && agents.authOn('host-b', 'codex')?.loggedIn === false
      && agents.authOn('host-c', 'devin') === undefined);
    t.ok('読めたら描き直しを頼む', changes >= 2);
    t.ok('エージェントの行の部品はホストごとに 1 つ', agents.rowsOn('host-b') === agents.rowsOn('host-b') && agents.rowsOn('host-b') !== agents.rowsOn('host-c'));

    failBackends = true;
    asked.length = 0;
    await agents.load('host-c');
    t.ok('読めなかったホストは null のまま', agents.listOn('host-c') === null);
    const afterFail = asked.length;
    agents.listOn('host-c'); await settle();
    t.ok('読めなかったホストは、間を置くまで読み直さない（描き直しのたびに問い合わせを重ねない）', asked.length === afterFail);
    failBackends = false;
    clock += 60_000;
    agents.listOn('host-c'); await settle();
    t.ok('間を置いたら読み直す', agents.listOn('host-c')?.length === 2);

    agents.forget('host-b');
    asked.length = 0;
    agents.listOn('host-b'); await settle();
    t.ok('つなぎ直したホストは読み直す', asked.some(a => a.command === 'backends' && a.args.hostId === 'host-b'));
  }

  await mainControlsOnRemoteHost(t);
}

/**
 * 入力欄（main-controls）: 新しい会話の欄でほかのホストを選ぶと、そのホストのエージェント・既定・モデルの一覧を出す。
 * 手元で選んでいたエージェント（そのホストに無いもの）は出さない。手元に戻すと今までどおり
 */
async function mainControlsOnRemoteHost(t) {
  const globals = { document: globalThis.document, window: globalThis.window };
  const nodes = new Map();
  const $ = (id) => { if (!nodes.has(id)) { const node = new N('div'); node.id = id; nodes.set(id, node); } return nodes.get(id); };
  globalThis.document = { documentElement: { lang: 'en' }, createElement: tag => new N(tag), getElementById: $ };
  globalThis.window = {};
  try {
    const { createMainControls } = await import('../../web/composer/main-controls.mjs');
    const vocabReads = [], effortReads = [];
    const hostRequests = [];
    const hostAgents = createHostAgents({ request: async (command, args) => {
      hostRequests.push({ command, args });
      if (command === 'backends') return [{ id: 'codex', label: 'Codex (host-b)', capabilities: {} }];
      if (command === 'prefs') return { backend: 'codex', backends: { codex: { model: 'gpt-host' } } };
      return { supported: true, loggedIn: true };
    } });
    const ready = (id, homeDir) => ({ hostId: id, state: 'ready', generation: 1, ready: { homeDir }, capabilities: {}, onState() {} });
    const hostConnections = {
      hasTransport: () => true, hostStateIfOpen: () => 'ready',
      hostConnection: (id) => (id === 'host-b' ? ready('host-b', '/home/b') : ready('local', 'C:/home')),
    };
    const effortCmd = async (command, args) => { effortReads.push(args); return { '': {} }; };
    const effortsLoader = createEffortsLoader({ cmd: effortCmd });
    let paints = 0, mounted = null;
    const ports = {
      sessions: [], current: null, backendId: 'claude', listLoaded: { sessions: true },
      backends: [{ id: 'claude', label: 'Claude' }, { id: 'gemini', label: 'Gemini' }],
      prefs: { backends: { claude: { model: 'opus-local' } } },
      draft: { changes: [], cwd: 'C:/work', childHosts: null }, cwd: 'C:/work',
      runtime: createClientRuntime({ isConnected: () => true }), sessionStore: createSessionStore({ cmd: effortCmd }),
      draftView: (changes, base) => Object.assign({}, base, ...(changes ?? [])), endpointOf,
      vocabKey, vocabReady, defaultModelOf, effortsLoader, effortsView: createEffortsView({ loader: effortsLoader }), noEfforts: () => ({ '': {} }),
      justCreated: () => false, activeBackendId: () => 'claude', turnSettings: createSessionSettings({}),
      capsOf: () => ({ accounts: false, compatEndpoints: false }),
      $, t: k => k, setRemoteOrigin() {}, rememberTitle() {}, syncTitleControls() {},
      headerUsage: { show() {} }, refreshGit: async () => {}, refreshWorktree: async () => {},
      paintSettingsNotice() {}, syncResume() {}, paintContextStrip() {}, renderSessions() {}, selectedMode: () => 'default',
      loadVocab: async (backend, account, cwd, hostId = '') => { vocabReads.push({ backend, account, cwd, hostId }); return { modes: { default: {} }, models: { '': {}, m: {}, 'gpt-host': {}, 'opus-local': {} } }; },
      chatComposer: { useControls: (input) => { mounted = input; return { paint() { paints++; } }; }, useSlash: () => ({}) },
      conversationRequests: {}, loadAccounts: async () => [], compatEndpoints: { load: async () => [] },
      hostConnections, hostAgents, remoteHosts: [], cwdOptions: () => [], ownHostId: () => '',
      applyCwd: (path) => { ports.cwd = path; ports.draft.cwd = path; ports.draft.cwdHost = controls.mainHostId(); },
      usageSource: { get: () => null }, accountList: () => [], repository: {}, worktreeBusyPlan: () => null, worktreeCheckState: () => null,
      labelOf: id => id, switched: null, models: {}, modes: {},
    };
    const controls = createMainControls(ports);
    controls.mountControls();
    await settle();

    // 手元（ホスト 1 つ）の使い方は今までどおり
    let choice = controls.composerSelection();
    t.ok('手元では、手元の既定のエージェントを出し、ホストは付けない', choice.backend === 'claude' && !choice.hostId, JSON.stringify(choice));
    t.ok('手元では、手元のエージェントの一覧を出す', mounted.get().backends.map(b => b.id).join() === 'claude,gemini');

    // 新しい会話の欄で host-b を選ぶ（手元で claude / opus を選んでいた）
    ports.draft.changes = [{ backend: 'claude', model: 'opus' }];
    controls.presetDraftHost('host-b');
    choice = controls.composerSelection();
    t.ok('ほかのホストを選ぶと、ホストを付ける', choice.hostId === 'host-b');
    await settle();
    choice = controls.composerSelection();
    t.ok('そのホストに無いエージェント（手元で選んだ claude）ではなく、そのホストの既定（prefs）のエージェントを出す',
      choice.backend === 'codex' && choice.model === '', JSON.stringify(choice));
    const view = mounted.get();
    t.ok('エージェントの一覧は、そのホストの一覧（手元にだけあるエージェントを出さない）',
      view.backends.map(b => b.id).join() === 'codex' && view.backend === 'codex' && view.destination.backendLabel('codex') === 'Codex (host-b)', JSON.stringify(view.backends));
    t.ok('使用量・アカウントは手元のものなので、ほかのホストでは出さない', view.backendUsage('codex') === null && view.backendHasAccounts('codex') === false);

    vocabReads.length = 0; effortReads.length = 0;
    await controls.syncTopbar({ list: false });
    await settle();
    t.ok('モデル・モードの一覧は、そのホストのエージェントで、そのホストのホームを作業場所にしてそのホストへ問い合わせる',
      vocabReads.some(r => r.backend === 'codex' && r.hostId === 'host-b' && r.cwd === '/home/b') && !vocabReads.some(r => r.backend === 'claude'),
      JSON.stringify(vocabReads));
    t.ok('既定のモデルはそのホストの prefs（手元の prefs ではない）', ports.model === 'gpt-host', ports.model);
    t.ok('エフォートの問い合わせもそのホストへ', effortReads.length > 0 && effortReads.every(r => r.hostId === 'host-b'), JSON.stringify(effortReads));
    t.ok('入力欄のフォルダーは、手元のフォルダーではなくそのホストのホーム', ports.cwd === '/home/b', ports.cwd);

    // そのホストのエージェントを選んだ変更は残す
    ports.draft.changes = [{ backend: 'codex', model: 'm' }];
    choice = controls.composerSelection();
    t.ok('そのホストにあるエージェントを選んだら、そのまま', choice.backend === 'codex' && choice.model === 'm');

    // 手元に戻す
    ports.draft.changes = [{ backend: 'claude', model: 'opus' }];
    controls.presetDraftHost('local');
    choice = controls.composerSelection();
    t.ok('手元に戻すと、手元で選んだエージェントとモデルに戻る', choice.backend === 'claude' && choice.model === 'opus' && !choice.hostId, JSON.stringify(choice));
    t.ok('描き直しを頼んでいる', paints > 0);
    t.ok('手元に戻した後は、ほかのホストへ問い合わせを増やさない（一覧は読み終えている）',
      hostRequests.filter(r => r.command === 'backends').length === 1);
  } finally {
    globalThis.document = globals.document;
    globalThis.window = globals.window;
  }
}
