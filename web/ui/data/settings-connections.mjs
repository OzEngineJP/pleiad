import { createConnectionChoices } from '../../agent-connections.mjs';
import { createConnectionController } from './connections/connection-controller.mjs';
import { createRowKit } from '../../agent-row-core.mjs';
import { createUsageSource } from '../../usage-source.mjs';
import { connectionRequests } from '../../account-utils.mjs';
import { openExternalLink } from '../../link-open.mjs';
import { remoteBridge } from '../../shell-bridge.mjs';
import { awayLogin } from './connections/away-login.mjs';
import { t } from '../../i18n.mjs';

// 一覧の編集状態・取得中の要求・使用量の期限は、この設定画面の宛先に閉じる。
export async function openConnections({ target, scope, request, operations, backends: listed, prefs, cliSelectionSettings }) {
  // スマホのアプリからはログインを始めない（web/agent-connections.mjs の authLogin と同じ）
  const backends = remoteBridge(globalThis.window) ? listed.map(b => ({ ...b, accountLoginAway: null })) : listed;
  const state = { backends, prefs, auth: new Map(), authNote: new Map(), authUrl: new Map(), logoutNote: new Map() };
  const listeners = new Set();
  const renderAuth = () => listeners.forEach(fn => fn());
  const focusTargets = {};
  const agent = id => backends.find(b => b.id === id);
  const capsOf = id => agent(id)?.capabilities ?? {};
  const labelOf = id => agent(id)?.label ?? id;
  const noop = () => {};
  const read = async (b, probe) => {
    const auth = await operations.authStatus(b.id, probe);
    state.auth.set(b.id, auth);
    renderAuth();
  };
  const refreshAuth = async ({ backend } = {}) => {
    if (backend) return checkAuthNow(agent(backend));
    await scope.stopped.refresh('setup');
    await Promise.all(backends.map(b => read(b, true)));
  };
  const checkAuthNow = b => read(b, true).catch(() => {});
  const conn = createConnectionController({
    state, capsOf, focusTargets, renderAuth, refreshAuth, t, settingsOperations: operations,
    readPanels: () => stores, accountList: id => choices.accountList(id), loadAccounts: id => choices.loadAccounts(id),
    forgetVocab: noop, login: noop, notify: noop,
  });
  const usageSource = createUsageSource(request);
  const connections = connectionRequests(request, () => false, () => target.hostId);
  const choices = createConnectionChoices({
    state, capsOf, labelOf, requestHost: awayLogin({ target, request }), loginHost: { away: true, openUrl: openExternalLink }, agentConnections: conn, renderAuth, usageSource,
    connIsDefault: conn.connIsDefault, setConnDefault: conn.setConnDefault, frame: { settingsPageOpen: () => true },
    sessionStore: { connections, invalidateHeader: noop }, forgetVocab: noop, effortsLoader: { invalidate: noop },
    syncTopbar: async () => {}, $: () => null,
  });
  const stores = { claudeAccounts: choices.claudeAccounts, agentAccounts: choices.agentAccounts, ...choices.startEndpoints() };
  const agentRows = createRowKit({ getAuth: id => state.auth.get(id), getEndpoints: () => new Set(stores.compatEndpoints.list().filter(e => e.verifiedAt).map(e => e.agent)),
    isRemote: () => true, actions: { check: checkAuthNow }, onChange: renderAuth });
  const cli = new Map();
  const off = scope.subscribe(ev => {
    if (ev.type === 'cliSelection') cli.get(ev.backend)?.event(ev);
    if (ev.type === 'prefs' && ev.prefs) state.prefs = ev.prefs;
    if (ev.type === 'compatEndpointsChanged') void stores.compatEndpoints.load(true).catch(noop);
    if (ev.type === 'agentAccountsChanged' || ev.type === 'claudeAccountsChanged') {
      // 覚えた一覧を捨ててから読み直し、読み終えてから描き直す（先に描くと、行の数が一瞬減る）
      if (ev.type === 'claudeAccountsChanged') stores.claudeAccounts.invalidate();
      else stores.agentAccounts.invalidate(ev.backend);
      void Promise.all(backends.filter(b => capsOf(b.id).accounts).map(b => choices.loadAccounts(b.id))).then(() => conn.repaintConn()).catch(noop);
      return;
    }
    // ログインの進み具合は、この宛先の保管だけへ渡す（手元の画面の保管には渡らない）
    if (ev.type === 'claudeLogin') return stores.claudeAccounts.loginEvent(ev);
    if (ev.type === 'auth' && ev.accountId) return stores.agentAccounts.authEvent(ev);
    if (ev.type === 'auth' && agent(ev.backend)) void checkAuthNow(agent(ev.backend));
    renderAuth();
  });
  // 宛先を替えた・ページを離れた: 進み具合を受け取れなくなるので、走っているログインはやめる
  const dispose = () => {
    off(); listeners.clear(); usageSource.dispose();
    stores.claudeAccounts.cancelFlow();
    void stores.agentAccounts.cancelFlow();
  };
  try {
    await Promise.all(backends.map(b => read(b, false)));
  } catch (error) { dispose(); throw error; }
  return { scope, dispose, setup: { recheck: refreshAuth, connections: {
    read: () => state, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    agentRows, rowAgent: b => b, isRemote: () => true, checkAuthNow, focusTargets, conn, stores,
    cliSelection: id => cliSelectionSettings(id, { cli, request, renderAuth, refreshAuth, name: scope.hostName }),
    plusSignedIn: () => false,
  } }, usage: { source: usageSource, backends, savedUsage: backend => request('providerUsage', { backend, hostId: target.hostId }),
    endpoints: async id => (await stores.compatEndpoints.load(true)).filter(e => e.agent === id) } };
}
