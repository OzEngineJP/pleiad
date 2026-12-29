import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { N } from '../lib/dom-stub.mjs';
import { readFile } from 'node:fs/promises';
import { createMainControls } from '../../web/composer/main-controls.mjs';
import { channelHosts } from '../../web/workspace-hosts.mjs';
import { setOwnHostSource } from '../../web/host-ref.mjs';
import { createSessionSettings } from '../../web/ui/data/session-settings.mjs';
import { createClientRuntime } from '../../web/client-runtime.mjs';
import { endpointOf } from '../../web/agent-connections.mjs';
import { watchCurrentWorkspace } from '../../web/current-workspace.mjs';
import { testRows } from '../lib/conversation-rows.mjs';

export const name = 'agent-accounts-ui';
export const title = 'Account request cache, composer account policy and client synchronization keep stale responses apart (the panel itself: tests/browser/react-agent-accounts.test.tsx)';
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const tick = () => new Promise(resolve => setImmediate(resolve));

export default async function test(t) {
  const i18n = await import('../../web/i18n.mjs');
  const originalLanguage = i18n.lang;
  await i18n.setLanguage('en');
  const globals = { document: globalThis.document, window: globalThis.window };
  const nodes = new Map(), popups = [];
  class Node extends N {
    set id(value) { super.id = value; nodes.set(value, this); }
    get id() { return super.id; }
    set innerHTML(value) {
      super.innerHTML = value;
      // Parse only the fixed panel's ID anchors. Dynamic account cards/actions
      // use real element trees, so assertions observe the production handlers.
      for (const match of value.matchAll(/<([a-z][a-z0-9]*)\b([^>]*\bid="([^"]+)"[^>]*)>/gi)) {
        const node = new Node(match[1]); node.id = match[3]; node.hidden = /\bhidden\b/.test(match[2]); node.value = ''; this.append(node);
      }
    }
    get isConnected() { return true; }
  }
  globalThis.document = {
    documentElement: { lang: 'en' }, createElement: tag => new Node(tag),
    getElementById: id => nodes.get(id),
    createTextNode: text => { const node = new Node('span'); node.textContent = text; return node; },
  };
  globalThis.window = { open: () => { const popup = { location: { href: '' }, closed: 0, close() { this.closed++; } }; popups.push(popup); return popup; } };
  const { createAccountRequestCache, composerAccount } = await import('../../web/account-utils.mjs');
  const { paintAuthFailure } = await import('../../web/auth-expired.mjs');
  const { vocabKey, vocabReady, defaultModelOf, createEffortsLoader, createEffortsView, createRoutingModelsOf } = await import('../../web/composer-vocab.mjs');
  const { createSessionStore } = await import('../../web/session-store.mjs');
  const { t: tr } = i18n;
  const $ = id => nodes.get(id);
  const check = label => t.ok(label, true);

  try {
    {
      const reads = [], cache = createAccountRequestCache({ read: key => { const value = deferred(); reads.push({ key, ...value }); return value.promise; } });
      const old = cache.get('codex:A'); await tick(); cache.invalidate();
      const current = cache.get('codex:A', { force: true }); await tick();
      reads[1].resolve({ models: ['current'] }); await current;
      reads[0].reject(new Error('stale model request')); await old;
      assert.deepEqual(cache.cache.get('codex:A'), { models: ['current'] });
      const one = cache.get('codex:A', { force: true }); await tick();
      const two = cache.get('codex:A', { force: true }); await tick();
      reads[2].reject(new Error('older failed')); await tick();
      const shared = cache.get('codex:A', { force: false });
      reads[3].resolve({ models: ['newer'] }); await Promise.all([one, two, shared]);
      assert.equal(reads.length, 4); assert.deepEqual(cache.cache.get('codex:A'), { models: ['newer'] });
      check('model-cache generations reject stale success/error writes and preserve newer in-flight requests');
    }
    {
      const prefs = { backends: { codex: { account: 'default-A' } }, claudeAccount: 'legacy-token' };
      const base = { backend: 'codex', kind: 'agent', prefs };
      assert.equal(composerAccount(base), 'default-A');
      assert.equal(composerAccount({ ...base, draft: { account: 'draft-A' } }), 'draft-A');
      assert.equal(composerAccount({ ...base, draft: { account: '' } }), '');
      assert.equal(composerAccount({ ...base, session: { backend: 'codex', claudeAccount: 'session-A', nextSettings: { account: 'next-A' } } }), 'next-A');
      assert.equal(composerAccount({ ...base, session: { backend: 'other', claudeAccount: 'foreign', nextSettings: { backend: 'codex' } } }), '');
      assert.equal(composerAccount({ ...base, session: { backend: 'codex', claudeAccount: 'session-A' }, draft: { backend: 'other' } }), '');
      assert.equal(composerAccount({ ...base, homeBot: { backend: 'codex' }, draft: { account: 'draft-A' } }), '');
      assert.equal(composerAccount({ ...base, backend: 'claude', kind: 'token' }), 'legacy-token');
      assert.equal(composerAccount({ ...base, kind: false }), '');
      check('composer account priority matches draft, reservation, session, default and home-bot login policy');
    }
    {
      const accountReads = [], vocabReads = [], effortReads = [], headers = [];
      const state = { sessions: [], current: null, prefs: { backends: { codex: { account: 'default-A' } } }, draft: { changes: [] }, backendId: 'codex' };
      // syncTopbar は語彙の鍵（vocabKey・vocabReady・defaultModelOf）とエフォートの取得（adoptEfforts → effortsView）を使う。
      // どちらも本物の web/composer-vocab.mjs と client.mjs の関数を渡し、エフォートの取得は cmd の境界だけを差し替える
      const effortCmd = async (op, args) => { assert.equal(op, 'efforts'); effortReads.push(args); return { '': {} }; };
      const effortsLoader = createEffortsLoader({ cmd: effortCmd });
      const effortsView = createEffortsView({ loader: effortsLoader });
      const sessionStore = createSessionStore({ cmd: effortCmd });
      const runtime = createClientRuntime({ isConnected: () => true });
      const ports = { ...state, runtime, sessionStore, draftView: () => ({}), endpointOf,
        get conversationRows() { return testRows(ports); },
        vocabKey, vocabReady, defaultModelOf, effortsLoader, effortsView, noEfforts: () => ({ '': {} }),
        justCreated: () => false, activeBackendId: () => 'codex', turnSettings: createSessionSettings({}),
        capsOf: () => ({ accounts: 'agent', compatEndpoints: false }),
        $: id => { if (!nodes.has(id)) { const node = new Node('div'); node.id = id; } return $(id); },
        t: tr, setRemoteOrigin() {}, rememberTitle() {}, syncTitleControls() {}, controls: { paint() {} },
        headerUsage: { show: info => headers.push(info) }, refreshGit: async () => {}, refreshWorktree: async () => {},
        paintSettingsNotice() {}, syncResume() {}, paintContextStrip() {}, renderSessions() {}, selectedMode: () => 'default',
        loadVocab: async (backend, account) => { vocabReads.push({ backend, account }); return { modes: { default: {} }, models: { '': {} } }; },
        chatComposer: { useControls: () => ({ paint() {} }), useSlash: () => {} },
        conversationRequests: {},
        loadAccounts: backend => { const response = deferred(); accountReads.push({ backend, ...response }); return response.promise; },
        compatEndpoints: { load: async () => [] },
      };
      // 組織のワークスペースを選んだまま（前の suite が残した状態と同じ）、transport の無い ports で作っても落ちない。
      // 入力欄のゲートが手元のサーバーへ問い合わせ、transport が無くても reject を外へ漏らさない（漏れると unhandled rejection で worker ごと落ちる）
      const workspaceState = { status: 'ready', current: 'org-1', items: [{ id: 'personal', kind: 'personal' }, { id: 'org-1', kind: 'organization' }] };
      const workspaceListeners = new Set();
      const unwatchWorkspace = watchCurrentWorkspace({ getState: () => workspaceState, subscribe: fn => { workspaceListeners.add(fn); return () => workspaceListeners.delete(fn); } });
      const leaked = [];
      const onRejection = error => leaked.push(String(error?.message ?? error));
      process.on('unhandledRejection', onRejection);
      let controls;
      try {
        controls = createMainControls(ports);
        await tick(); await tick();
        // Plus は一覧を先に通知し、その後の接続状態で土台が決まる。
        let listed, changed;
        const plusHost = { status: { state: 'loading-hosts' }, hosts: [],
          subscribeHosts(fn) { listed = fn; }, subscribeStatus(fn) { changed = fn; } };
        const browser = createMainControls({ ...ports, plusHost, runtime: { conversationOnly: true },
          hostConnections: { hostConnection: () => ({ state: 'ready' }) } });
        const cloud = { id: 'cloudzzzzzzzzzzzzzzsuqzjlw', kind: 'cloud', status: 'ready', workspaces: [{ tenantId: 'org-1', shared: false }] };
        plusHost.hosts = [cloud, { ...cloud, id: 'private', kind: 'pc' }];
        listed(plusHost.hosts);
        await browser.workspaceHostsSettled();
        assert.equal(browser.defaultHost(), null);
        plusHost.status = { state: 'ready', host: cloud, hosts: plusHost.hosts };
        changed?.(plusHost.status);
        await browser.workspaceHostsSettled();
        assert.equal(browser.defaultHost(), cloud.id);
        assert.equal(browser.blockedHost(cloud.id), false);
        const destinations = channelHosts({ workspace: browser.workspace, ownHostId: () => cloud.id }, 'create');
        assert.deepEqual(destinations.map(h => [h.id, h.askable]), [[cloud.id, true]]);
        plusHost.hosts = [];
        listed(plusHost.hosts);
        await browser.workspaceHostsSettled();
        assert.equal(browser.defaultHost(), null);
        check('会話だけのブラウザー接続でも組織のクラウドがチャンネルと bot の既定の作成先になる');
      } finally {
        process.off('unhandledRejection', onRejection);
        // ほかの suite と、この後の判定のために個人へ戻す（このモジュールは画面全体で 1 つの状態を持つ）
        workspaceState.current = 'personal';
        for (const fn of [...workspaceListeners]) fn();
        unwatchWorkspace();
      }
      assert.deepEqual(leaked, []);
      check('composer controls built while an organization workspace is selected and no transport exists do not leak a rejection');
      controls.mountControls();
      const old = controls.syncTopbar(); await tick();
      assert.equal(accountReads.length, 1);
      state.prefs.backends.codex.account = 'default-B';
      const current = controls.syncTopbar(); await tick();
      accountReads[1].resolve([{ id: 'default-B', name: 'B', ready: true }]); await current;
      accountReads[0].resolve([{ id: 'default-A', name: 'A', ready: true }]); await old;
      assert.equal(ports.account, 'default-B');
      assert.equal(vocabReads[0].account, 'default-A'); assert.equal(vocabReads[1].account, 'default-B');
      assert.equal(effortReads[1].account, 'default-B'); assert.equal(headers[1].account, 'default-B');
      check('real client synchronization uses the same effective account for header/models/efforts, discards stale account-list continuation');

      const modelReads = [];
      const { QueryClient } = await import('@tanstack/query-core');
      const store = createSessionStore({
        queryClient: new QueryClient(),
        cmd: async (operation, args) => {
          if (operation === 'modes') return { ask: {} };
          assert.equal(operation, 'models'); const response = deferred(); modelReads.push({ args, ...response }); return response.promise;
        },
      });
      const key = vocabKey({ backend: 'codex', account: 'A' });
      const older = store.vocab.get(key); await tick();
      const shared = store.refreshVocab('codex', 'A'); await tick();
      assert.equal(modelReads.length, 1);
      modelReads[0].resolve({ initial: {} });
      await Promise.all([older, shared]);
      const newer = store.refreshVocab('codex', 'A'); await tick();
      const sameRefresh = store.refreshVocab('codex', 'A'); await tick();
      assert.equal(modelReads.length, 2);
      assert.deepEqual(store.vocab.peek(key), { modes: { ask: {} }, models: { initial: {} } });
      assert.deepEqual(store.vocab.find('codex', 'missing', false), store.vocab.peek(key));
      assert.equal(store.vocab.find('codex', 'missing', true), null);
      modelReads[1].resolve({ latest: {} }); await tick();
      assert.deepEqual(Object.keys((await newer).models), ['latest']);
      assert.deepEqual(Object.keys((await sameRefresh).models), ['latest']);
      store.invalidateVocab('claude');
      assert.deepEqual(Object.keys((await store.vocab.get(key)).models), ['latest']);
      assert.equal(modelReads.length, 2);
      const empty = store.refreshVocab('codex', 'A'); await tick();
      modelReads[2].resolve({});
      assert.deepEqual((await empty).models, { latest: {} });
      const rejected = store.refreshVocab('codex', 'A'); await tick();
      modelReads[3].reject(new Error('model list is unavailable'));
      assert.deepEqual((await rejected).models, { latest: {} });
      assert.ok(modelReads.every(r => r.args.account === 'A'));
      check('model revalidation is scoped to the selected account and joins concurrent model requests');
    }
    {
      // 委譲の候補の選択パネルの modelsOf → session-store の配線。開き直し（refresh）は staleTime: Infinity のキャッシュを使わず、
      // 2 回目にもサーバーへ models を読む。refresh の無い読み取りは従来どおりキャッシュを使う（ほかの画面の動きを変えない）
      const modelReads = [];
      const store = createSessionStore({ cmd: async (operation, args) => {
        if (operation === 'modes') return { ask: {} };
        assert.equal(operation, 'models');
        modelReads.push(args);
        return { latest: {} };
      } });
      const modelsOf = createRoutingModelsOf({
        backends: () => ['codex'], cwd: () => '',
        loadVocab: (backend, account, cwd) => store.vocab.get(vocabKey({ backend, account, cwd })),
        refreshVocab: (backend, account, cwd) => store.refreshVocab(backend, account, cwd),
      });
      await modelsOf('codex', 'A', { refresh: true });
      await modelsOf('codex', 'A', { refresh: true });
      assert.equal(modelReads.length, 2);
      await modelsOf('codex', 'A');
      assert.equal(modelReads.length, 2);
      assert.ok(modelReads.every(args => args.backend === 'codex' && args.account === 'A'));
      check('routing picker reopening bypasses the vocab cache, while ordinary reads keep using it');
    }
    {
      const asks = [];
      const store = createSessionStore({ cmd: async (command, args) => { asks.push({ command, args }); return { git: true }; } });
      const first = { sessionId: 'first', cwd: 'D:/first', backend: 'codex', mode: 'default' };
      const second = { ...first, sessionId: 'second', cwd: 'D:/second' };
      await Promise.all([store.worktree(first), store.worktree(first), store.worktree(second)]);
      await store.worktree(first);
      assert.deepEqual(asks.map(({ args }) => args), [first, second]);
      store.invalidateWorktrees(args => args.cwd === first.cwd);
      await Promise.all([store.worktree(first), store.worktree(second)]);
      assert.deepEqual(asks.map(({ args }) => args), [first, second, first]);
      check('worktree checks share in-flight and completed replies and invalidate only the affected directory');
    }
    {
      const asks = [];
      const { QueryClient } = await import('@tanstack/query-core');
      const queryClient = new QueryClient();
      const store = createSessionStore({ queryClient, cmd: (command, args) => new Promise(resolve => asks.push({ command, args, resolve })) });
      const args = { sessionId: 'session' };
      const first = store.gitStatus(args, { cwd: 'D:/first' });
      const same = store.gitStatus(args, { cwd: 'D:/first' });
      const changed = store.gitStatus(args, { cwd: 'D:/second' });
      assert.deepEqual(asks.map(ask => ask.args), [{ ...args, fresh: false }, { ...args, fresh: false }]);
      asks[0].resolve({ git: { branch: 'one' } });
      asks[1].resolve({ git: { branch: 'two' } });
      assert.deepEqual((await Promise.all([first, same, changed])).map(row => row.git.branch), ['one', 'one', 'two']);
      const fresh = store.gitStatus(args, { cwd: 'D:/first', fresh: true });
      const sameFresh = store.gitStatus(args, { cwd: 'D:/first', fresh: true });
      assert.equal(asks.length, 3);
      assert.deepEqual(asks[2].args, { ...args, fresh: true });
      asks[2].resolve({ git: { branch: 'updated' } });
      await Promise.all([fresh, sameFresh]);
      const directory = { path: 'D:/first', dirs: [] };
      const hostId = 'a'.repeat(26);
      setOwnHostSource(() => hostId);
      const browse = store.listFolders(directory.path);
      const verify = store.listFolders(directory.path);
      assert.equal(asks.length, 4);
      assert.deepEqual(asks[3].args, { path: directory.path, hostId });
      asks[3].resolve(directory);
      assert.deepEqual(await Promise.all([browse, verify]), [directory, directory]);
      const next = store.listFolders(directory.path);
      assert.equal(asks.length, 5);
      asks[4].resolve({ ...directory, dirs: ['changed'] });
      assert.deepEqual((await next).dirs, ['changed']);
      queryClient.clear();
      check('git status shares by working directory and freshness, and folder reads only share pending replies');
    }
    {
      const asks = [];
      const store = createSessionStore({ cmd: (command, args) => new Promise(resolve => asks.push({ command, args, resolve })) });
      for (const [read, command, args, reply] of [
        [store.taskTree, 'agentTasks', { sessionId: 'parent', tree: true }, []],
        [store.lineage, 'lineage', { sessionId: 'parent' }, { ancestors: [] }],
      ]) {
        const count = asks.length;
        const pending = [read('parent'), read('parent')];
        await tick();
        assert.equal(asks.length, count + 1);
        assert.equal(asks[count].command, command);
        assert.deepEqual(asks[count].args, args);
        asks[count].resolve(reply);
        assert.deepEqual(await Promise.all(pending), [reply, reply]);
        assert.deepEqual(await read('parent'), reply);
        assert.equal(asks.length, count + 1);
        store.reconnect();
        const afterReconnect = read('parent');
        await tick();
        assert.equal(asks.length, count + 2);
        asks[count + 1].resolve(reply);
        await afterReconnect;
      }
      check('the task tree and lineage share pending and completed requests until reconnect');
    }
    {
      const hosts = [];
      const store = createSessionStore({ cmd: async (_, args) => {
        hosts.push(args.hostId);
        return [{ taskId: args.hostId ?? 'local' }];
      } });
      const read = () => Promise.all([store.taskTree('parent'), store.taskTree('parent', { hostId: 'remote' })]);
      const before = await read();
      store.reconnect();
      assert.deepEqual(await read(), before);
      assert.deepEqual(hosts, [undefined, 'remote', undefined]);
      check('reconnecting the default task reader keeps the other host cached');
    }
    {
      const asks = [];
      const store = createSessionStore({ cmd: async (command, args) => {
        asks.push(args.sessionId);
        return args.sessionId === 'parent' ? [{ taskId: 'first', sessionId: 'child' }] : [];
      } });
      await Promise.all([store.taskTree('parent'), store.taskTree('other')]);
      store.invalidateTaskTrees({ taskId: 'nested', parentSessionId: 'child' });
      await Promise.all([store.taskTree('parent'), store.taskTree('other')]);
      assert.deepEqual(asks, ['parent', 'other', 'parent']);
      check('a nested delegation invalidates the containing task tree only');
    }
    {
      const asks = [];
      const store = createSessionStore({ conversationOnly: true, cmd: async (command) => { asks.push(command); return {}; } });
      await Promise.all([
        store.worktree({ sessionId: 'example' }), store.taskTree('example'), store.tasks(['task-example']), store.lineage('example'),
        store.connections.claude.get('claude'), store.connections.accounts.get('codex'), store.connections.endpoints.get('all'),
        store.usage.load('claude'), store.loadHistory({ sessionId: 'example' }, null, { window: true }),
      ]);
      assert.equal(await store.isDelegated('example'), false);
      assert.deepEqual(asks, ['loadSession']);
      check('conversation-only browser connections load history within permitted commands');
    }
    {
      let opened = 0, signedIn = 0;
      const node = new Node('div');
      let props;
      paintAuthFailure(node, { auth: { mode: 'account', name: 'A' }, reissue: () => opened++, login: () => signedIn++, project: value => { props = value; } });
      assert.equal(props.auth.mode, 'account');
      props.reissue();
      assert.equal(opened, 1); assert.equal(signedIn, 0);
      check('account auth-expired action opens account settings without pretending to start a login or resend');
      let elsewhereProps;
      paintAuthFailure(new Node('div'), { auth: { mode: 'cli' }, elsewhere: true, login: () => signedIn++, project: value => { elsewhereProps = value; } });
      assert.equal(elsewhereProps.elsewhere, true);
      assert.equal(signedIn, 0);
      check('auth-expired row of another host conversation is projected as elsewhere (no login on this PC)');
      let localProps;
      paintAuthFailure(new Node('div'), { auth: { mode: 'cli' }, login: () => signedIn++, project: value => { localProps = value; } });
      assert.equal(localProps.elsewhere, false);
      check('auth-expired row of a local conversation is not elsewhere');
    }
  } finally {
    setOwnHostSource(null);
    await i18n.setLanguage(originalLanguage);
    if (globals.document === undefined) delete globalThis.document; else globalThis.document = globals.document;
    if (globals.window === undefined) delete globalThis.window; else globalThis.window = globals.window;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await test({ ok: (label, value) => { assert.ok(value, label); console.log(`ok ${label}`); } });
}
