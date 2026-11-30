import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { N } from '../lib/dom-stub.mjs';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { createSessionSettings } from '../../web/ui/data/session-settings.mjs';
import { createClientRuntime } from '../../web/client-runtime.mjs';
import { endpointOf } from '../../web/agent-connections.mjs';

export const name = 'agent-accounts-ui';
export const title = 'Account UI keeps login attempts, views and cache generations separate across delayed responses';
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
  const { setupAgentAccounts, createAccountRequestCache, composerAccount } = await import('../../web/agent-accounts.mjs');
  const { paintAuthFailure } = await import('../../web/auth-expired.mjs');
  const { vocabKey, vocabReady, defaultModelOf, createEffortsLoader, createEffortsView } = await import('../../web/composer-vocab.mjs');
  const { createSessionStore } = await import('../../web/session-store.mjs');
  const { t: tr } = i18n;
  const $ = id => nodes.get(id);
  const account = (id, name = id) => ({ id, name, hasCredential: false });
  const calls = [];
  let autoLists = true, rows = new Map(), currentUi = null;
  const changes = [];
  const cmd = (name, { op, args }) => {
    assert.equal(name, 'invoke');
    const response = deferred(), verb = op.slice('accounts.'.length);
    calls.push({ verb, args, ...response });
    if (verb === 'list' && autoLists) response.resolve({ accounts: rows.get(args.backend) ?? [] });
    return response.promise;
  };
  const fresh = () => {
    nodes.clear(); popups.length = 0; calls.length = 0; changes.length = 0;
    const controls = new Node('div'); controls.id = 'agentControls';
    autoLists = true; rows = new Map([['codex', [account('A'), account('B'), account('C')]], ['opencode', [account('O')]]]);
    currentUi = setupAgentAccounts({ cmd, openSettings() {}, labelOf: id => id, onChange: id => changes.push(id) });
    return currentUi;
  };
  const requests = verb => calls.filter(c => c.verb === verb);
  const login = id => {
    const card = $('aaList').children.find(n => n.querySelector('strong')?.textContent === id);
    assert.ok(card, `account ${id} exists`);
    return card.querySelectorAll('button')[0].onclick();
  };
  const cancel = () => $('aaFlowBody').querySelectorAll('button').find(b => b.textContent === tr('agentAccounts.cancel')).onclick();
  const beginForm = value => { currentUi.add(); $('aaName').value = value; };
  const submit = () => $('aaForm').onsubmit({ preventDefault() {} });
  const check = label => t.ok(label, true);

  try {
    {
      const ui = fresh(); await ui.open('codex'); await login('A');
      const old = requests('login')[0], oldPopup = popups[0];
      ui.authEvent({ backend: 'codex', accountId: 'A', loginId: old.args.attempt, phase: 'url', url: 'https://auth.example.invalid/old' });
      assert.ok(oldPopup.location.href.endsWith('/old'));
      const cancelling = cancel(); await tick();
      const retry = login('A'); await tick();
      assert.equal(requests('login').length, 1, 'same-ID retry waits for cancellation acknowledgment');
      requests('cancel')[0].resolve({ cancelled: true }); await cancelling; await retry;
      const current = requests('login')[1], currentPopup = popups[1];
      assert.notEqual(old.args.attempt, current.args.attempt);
      assert.equal(requests('cancel')[0].args.attempt, old.args.attempt);
      old.reject(new Error('old login failed')); await tick();
      ui.authEvent({ backend: 'codex', accountId: 'A', phase: 'url', url: 'https://auth.example.invalid/missing-nonce' });
      ui.authEvent({ backend: 'codex', accountId: 'A', loginId: old.args.attempt, phase: 'url', url: 'https://auth.example.invalid/stale' });
      assert.equal(currentPopup.location.href, ''); assert.equal(currentPopup.closed, 0);
      assert.ok($('aaFlowBody').textContent.includes(tr('agentAccounts.flow.starting')));
      ui.authEvent({ backend: 'codex', accountId: 'A', loginId: current.args.attempt, phase: 'url', url: 'https://auth.example.invalid/current' });
      assert.ok(currentPopup.location.href.endsWith('/current'));
      current.resolve({ label: 'new identity' }); await tick();
      // 済んだ流れは「ログインしました」の一言だけ。ログインした名前（メール）はカードの状態の行に出る（ADR 0359）
      assert.ok($('aaFlowBody').textContent.includes(tr('conn.loggedInNote')));
      check('cancel and same-ID retry serialize; old results and missing/wrong nonce events cannot repaint or close the new popup');
    }
    {
      const ui = fresh(); await ui.open('codex'); await login('A');
      const old = requests('login')[0];
      const b = login('B'); await tick(); const c = login('C'); await tick();
      assert.equal(requests('login').length, 1);
      await ui.open('codex');
      requests('cancel')[0].resolve({ cancelled: false }); await b; await c;
      assert.deepEqual(requests('login').map(r => r.args.id), ['A', 'C']);
      assert.ok(popups[1].closed > 0); assert.equal(popups[2].closed, 0);
      old.resolve({ label: 'old success' }); await tick();
      assert.ok($('aaFlowTitle').textContent.includes('C')); assert.equal(popups[2].closed, 0);
      requests('login')[1].resolve({ label: 'C done' }); await tick();
      check('overlapping A-to-B-to-C cancellation starts only C; an already committed old login updates only its backend cache');
    }
    {
      const ui = fresh(); await ui.open('codex'); await login('A');
      const old = requests('login')[0];
      await ui.open('opencode'); const next = login('O'); await tick();
      assert.equal(requests('login').length, 1);
      requests('cancel')[0].resolve({ cancelled: true }); await next;
      old.resolve({ label: 'old backend identity' }); await tick();
      assert.equal(ui.openAgent, 'opencode'); assert.ok($('aaFlowTitle').textContent.includes('O'));
      assert.equal(popups[1].closed, 0); assert.equal(requests('list').at(-1).args.backend, 'codex');
      const current = requests('login')[1];
      ui.authEvent({ backend: 'codex', accountId: 'O', loginId: current.args.attempt, phase: 'url', url: 'https://auth.example.invalid/wrong-backend' });
      assert.equal(popups[1].location.href, '');
      current.resolve({ label: 'O' }); await tick();
      check('backend changes cancel before dispatch, and old backend login completion cannot repaint the new flow');
    }
    {
      const ui = fresh(); await ui.open('codex'); await login('A');
      const stopping = cancel(); await tick(); requests('cancel')[0].reject(new Error('cancel failed')); await stopping;
      const retry = login('A'); await tick();
      assert.equal(requests('login').length, 1); assert.equal(requests('cancel').length, 2);
      requests('cancel')[1].resolve({ cancelled: true }); await retry;
      requests('login')[0].reject(new Error('cancelled old attempt')); requests('login')[1].resolve({ label: 'A' }); await tick();
      check('a failed cancellation retains attempt ownership and must be retried before another login can start');
    }
    {
      const ui = fresh(); autoLists = false;
      const openingA = ui.open('codex'); await tick();
      const openingB = ui.open('opencode'); await tick();
      requests('list')[1].resolve({ accounts: [account('O')] }); await openingB;
      beginForm('keep B form');
      requests('list')[0].resolve({ accounts: [account('A')] }); await openingA;
      assert.equal(ui.openAgent, 'opencode');
      assert.equal($('aaName').value, 'keep B form'); assert.equal($('aaForm').hidden, false);
      assert.equal($('aaList').querySelector('strong').textContent, 'O');
      check('older panel-open response cannot repaint or reset another backend view');
    }
    for (const action of ['create', 'rename', 'remove']) {
      const ui = fresh(); await ui.open('codex');
      let pending;
      if (action === 'remove') {
        $('aaList').children[0].querySelectorAll('button')[2].onclick();
        pending = $('aaList').children[0].querySelectorAll('button').at(-1).onclick();
      } else {
        if (action === 'rename') $('aaList').children[0].querySelectorAll('button')[1].onclick();
        else beginForm('new A');
        $('aaName').value = 'changed A'; pending = submit();
      }
      await tick();
      await ui.open('opencode'); beginForm('keep O');
      requests(action)[0].resolve({ id: 'new-A', name: 'changed A' }); await pending; await tick();
      assert.equal($('aaName').value, 'keep O'); assert.equal($('aaForm').hidden, false);
      assert.equal(requests('login').length, 0);
      assert.equal(requests('list').at(-1).args.backend, 'codex');
      assert.deepEqual(changes, ['codex']);
      check(`delayed ${action} refreshes its original backend and preserves the new view's form without starting a hidden login`);
    }
    {
      const ui = fresh(); await ui.open('codex'); await login('A');
      const card = $('aaList').children[0]; card.querySelectorAll('button')[2].onclick();
      $('aaList').children[0].querySelectorAll('button').at(-1).onclick();
      requests('remove')[0].reject(new Error('account busy')); await tick();
      assert.equal($('aaFlow').hidden, false); assert.ok($('aaFlowTitle').textContent.includes('A'));
      assert.ok($('aaState').textContent.includes('account busy'));
      requests('login')[0].resolve({ label: 'A' }); await tick();
      check('refused deletion preserves visible login status and exposes the deletion error');
    }
    {
      const ui = fresh(); autoLists = false;
      const old = ui.load('codex', true); await tick();
      const newer = ui.load('codex', true); await tick();
      requests('list')[1].resolve({ accounts: [{ ...account('A'), hasCredential: true }] }); await newer;
      requests('list')[0].resolve({ accounts: [account('deleted')] }); await old;
      assert.deepEqual(ui.list('codex').map(a => a.id), ['A']); assert.equal(ui.list('codex')[0].hasCredential, true);
      const pending = ui.load('codex', true); await tick(); ui.invalidate();
      requests('list')[2].resolve({ accounts: [account('invalidated')] }); await pending;
      assert.deepEqual(ui.list('codex'), []);
      check('old and invalidated list responses cannot restore deleted accounts or stale credential flags');
    }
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
      // Execute the actual client functions with transport/DOM boundaries only;
      // importing the whole client would start its application lifecycle.
      const source = await readFile(new URL('../../web/client.mjs', import.meta.url), 'utf8');
      const functionSource = name => {
        const match = new RegExp(`(?:async )?function ${name}\\(`).exec(source);
        assert.ok(match, name);
        return source.slice(match.index, source.indexOf('\n}', match.index) + 2);
      };
      const accountReads = [], vocabReads = [], effortReads = [], headers = [];
      const state = { sessions: [], current: null, prefs: { backends: { codex: { account: 'default-A' } } }, draft: { changes: [] }, backendId: 'codex' };
      // syncTopbar は語彙の鍵（vocabKey・vocabReady・defaultModelOf）とエフォートの取得（adoptEfforts → effortsView）を使う。
      // どちらも本物の web/composer-vocab.mjs と client.mjs の関数を渡し、エフォートの取得は cmd の境界だけを差し替える
      const effortCmd = async (op, args) => { assert.equal(op, 'efforts'); effortReads.push(args); return { '': {} }; };
      const effortsLoader = createEffortsLoader({ cmd: effortCmd });
      const effortsView = createEffortsView({ loader: effortsLoader });
      const sessionStore = createSessionStore({ cmd: effortCmd });
      const runtime = createClientRuntime({ isConnected: () => true });
      const sandbox = vm.createContext({ state, runtime, composerAccount, endpointOf, sessionStore, browserEmbedded: false, bootHold: null, document: globalThis.document,
        vocabKey, vocabReady, defaultModelOf, effortsLoader, effortsView, noEfforts: () => ({ '': {} }),
        justCreated: () => false, activeBackendId: () => 'codex', turnSettings: createSessionSettings({}),
        capsOf: () => ({ accounts: 'agent', compatEndpoints: false }),
        $: id => { if (!nodes.has(id)) { const node = new Node('div'); node.id = id; } return $(id); },
        t: tr, setRemoteOrigin() {}, rememberTitle() {}, syncTitleControls() {}, controls: { paint() {} },
        headerUsage: { show: info => headers.push(info) }, refreshGit: async () => {}, refreshWorktree: async () => {},
        paintSettingsNotice() {}, syncResume() {}, paintContextStrip() {}, renderSessions() {}, selectedMode: () => 'default',
        loadVocab: async (backend, account) => { vocabReads.push({ backend, account }); return { modes: { default: {} }, models: { '': {} } }; },
        cmd: effortCmd,
        loadAccounts: backend => { const response = deferred(); accountReads.push({ backend, ...response }); return response.promise; },
        compatEndpoints: { load: async () => [] }, connWarnings: { account: '', endpoint: '' }, connWarning: '',
      });
      vm.runInContext(['draftView', 'pendingChoice', 'composerSelection', 'paintConnWarning', 'syncEndpoint', 'syncAccount', 'vocabCwd', 'effortSelection', 'adoptEfforts', 'syncTopbar', 'paintComposerHeader'].map(functionSource).join('\n'), sandbox);
      const old = sandbox.syncTopbar(); await tick();
      assert.equal(accountReads.length, 1);
      state.prefs.backends.codex.account = 'default-B';
      const current = sandbox.syncTopbar(); await tick();
      accountReads[1].resolve([{ id: 'default-B', name: 'B', ready: true }]); await current;
      accountReads[0].resolve([{ id: 'default-A', name: 'A', ready: true }]); await old;
      assert.equal(state.account, 'default-B');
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
      const browse = store.listFolders(directory.path);
      const verify = store.listFolders(directory.path);
      assert.equal(asks.length, 4);
      assert.deepEqual(asks[3].args, { path: directory.path });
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
      const store = createSessionStore({ browserEmbedded: true, cmd: async (command) => { asks.push(command); return {}; } });
      await Promise.all([
        store.worktree({ sessionId: 'example' }), store.taskTree('example'), store.tasks(['task-example']), store.lineage('example'),
        store.connections.claude.get('claude'), store.connections.accounts.get('codex'), store.connections.endpoints.get('all'),
        store.usage.load('claude'), store.loadHistory({ sessionId: 'example' }, null, { window: true }),
      ]);
      assert.equal(await store.isDelegated('example'), false);
      assert.deepEqual(asks, ['loadSession']);
      check('Pleiad Plus loads conversation history within its permitted commands');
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
    }
    {
      // 追加の前の注意のモーダル（エージェントの記述の accountAddNotice）。鍵が無いエージェントは今までどおり名前の欄が先に開く
      const notice = 'agentAccounts.addNotice.antigravity';
      const dialogOf = ui => ui.panel.children.find(n => n.tagName === 'DIALOG');
      const press = (dialog, act) => dialog.querySelectorAll('button').find(b => b.dataset.act === act).onclick();
      const ui = fresh(); await ui.open('codex');
      const plain = ui.add(); assert.equal($('aaForm').hidden, false, 'no notice: the name form opens at once'); assert.equal(dialogOf(ui), undefined); await plain;
      $('aaForm').hidden = true;

      let adding = ui.add({ notice }); await tick();
      let dialog = dialogOf(ui);
      assert.ok(dialog, 'the notice modal is shown');
      assert.equal($('aaForm').hidden, true, 'the name form waits for the confirmation');
      assert.ok(dialog.textContent.includes(tr(`${notice}.title`)) && dialog.textContent.includes(tr(`${notice}.body`)));
      assert.deepEqual(dialog.querySelectorAll('button').map(b => b.textContent), [tr('agentAccounts.cancel'), tr(`${notice}.ok`)]);
      press(dialog, 'notice-cancel');
      assert.equal(await adding, false); assert.equal(dialogOf(ui), undefined, 'cancel removes the modal');
      assert.equal($('aaForm').hidden, true, 'cancel never opens the name form');
      assert.equal(calls.filter(c => c.verb === 'create').length, 0);

      adding = ui.add({ notice }); await tick(); dialog = dialogOf(ui);
      dialog.dispatchEvent({ type: 'cancel' });
      assert.equal(await adding, false); assert.equal($('aaForm').hidden, true, 'Esc is the same as cancel');

      adding = ui.add({ notice }); await tick();
      press(dialogOf(ui), 'notice-ok');
      assert.equal(await adding, true); assert.equal(dialogOf(ui), undefined);
      assert.equal($('aaForm').hidden, false, 'confirming opens the name form');
      check('the add notice modal shows before the name form, cancel/Esc stop there, confirm opens the form; no notice key keeps the old flow');
    }
    {
      // メッセージだけの段（URL もコマンドも無い auth イベント）。どのエージェントにも効く
      const ui = fresh(); await ui.open('codex'); await login('A');
      const current = requests('login')[0];
      ui.authEvent({ backend: 'codex', accountId: 'A', loginId: current.args.attempt, phase: 'url', message: 'Sign in to Google in your browser' });
      const text = $('aaFlowBody').textContent;
      assert.ok(text.includes('Sign in to Google in your browser'), text);
      assert.ok(!$('aaFlowBody').querySelectorAll('code').length, 'no empty command line');
      assert.ok(!$('aaFlowBody').querySelectorAll('a').length, 'no link without a URL');
      assert.ok($('aaFlowBody').querySelectorAll('button').some(b => b.textContent === tr('agentAccounts.cancel')), 'the cancel button stays');
      ui.authEvent({ backend: 'codex', accountId: 'A', loginId: current.args.attempt, phase: 'url', url: 'https://accounts.example.invalid/x', message: 'Sign in' });
      assert.ok($('aaFlowBody').querySelectorAll('a').length === 1, 'a later https URL upgrades the step to a link');
      current.resolve({ label: 'A' }); await tick();
      check('a message-only login step shows the message and cancel (no link, no empty command), and a later URL still becomes a link');
    }
    {
      // 3 つの止め方（server.json の文面）が ja・en の両方にあり、ログインが要るときは［ログインする］の道が出る
      for (const lang of ['ja', 'en']) {
        const dict = JSON.parse(await readFile(new URL(`../../web/locales/${lang}/server.json`, import.meta.url), 'utf8'));
        const a = dict.antigravity.accounts;
        assert.ok(a.fileStorageUnsupported && a.appDataUnreachable && a.loginTokenMissing, `${lang}: Antigravity account stop messages`);
        assert.ok(/\{\{agent\}\}/.test(dict.accounts.backend.notLoggedIn), `${lang}: notLoggedIn names the agent`);
      }
      const ui = fresh(); rows.set('antigravity', [{ ...account('G') }, { ...account('H'), hasCredential: true }]);
      await ui.open('antigravity');
      const labels = id => $('aaList').children.find(n => n.querySelector('strong')?.textContent === id).querySelectorAll('button').map(b => b.textContent);
      assert.ok(labels('G').includes(tr('conn.login')), 'a logged-out Antigravity account offers the login button');
      assert.ok(!labels('H').includes(tr('conn.login')), 'a logged-in one does not');
      check('Antigravity stop messages exist in ja/en and a logged-out account keeps the same login button as the other agents');
    }
  } finally {
    await i18n.setLanguage(originalLanguage);
    if (globals.document === undefined) delete globalThis.document; else globalThis.document = globals.document;
    if (globals.window === undefined) delete globalThis.window; else globalThis.window = globals.window;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await test({ ok: (label, value) => { assert.ok(value, label); console.log(`ok ${label}`); } });
}
