import { workspaceHosts, workspaceScope } from '../../workspace-hosts.mjs';
import { t } from '../../i18n.mjs';
import { connectionRequests, CLAUDE_ACCOUNTS_KEY, composerAccount } from '../../account-utils.mjs';
import { createSettingsOperations } from '../../settings-operations.mjs';
import { createRoutingModelsOf } from '../../composer-vocab.mjs';

// シェルは接続先と保存の節を共有するので、待ちの行名で戻り先を区別する。
const sections = [
  ['secrets', '', 'apiKeys'], ['plugins', 'outside', 'services'],
  ...['skills', 'mcp', 'hooks', 'instructions'].map(tab => ['plugins', tab, tab]),
  ['chat', '', 'chatDefaults'], ['chat', '', 'autoCompaction'],
  ['access', 'shell', 'setup', 'shellTool.'], ['access', '', 'browser'], ['connections', '', 'setup'],
];
export function saveSection(page, tab = '') {
  return sections.find(([id, name]) => id === page && (!name || tab === name))?.[2] ?? (page === 'plugins' ? 'instructions' : page);
}
export function savePath(section, row = '') {
  const match = sections.find(([, , id, prefix]) => id === section && (!prefix || row.startsWith(prefix)));
  return match ? match.slice(0, 2).filter(Boolean) : [section];
}

// ここにないページ・アカウントの範囲は、選択を覚えていても画面の既定の接続を使う。
const pages = new Map([
  ['plugins', 'scope'], ['secrets', 'scope'],
  ['connections', 'heading'], ['access', 'heading'], ['remote', 'heading'],
  ['general', 'section'], ['notify', 'section'], ['voice', 'heading'], ['chat', 'scope'], ['delegation', 'scope'],
]);
// いつも手元から見た一覧のタブ。PC を選ぶ欄ごと出さない。
const ownTabs = new Set(['remote/hosts']);
/**
 * 設定が扱う PC。見出しに出す PC・名前・本文が操作する PC は、どれもこの id から決める。
 * 選ぶ欄を出したまま、id だけを手元に替えない（見出しと違う PC が変わる）。
 * @param {string} [tab]
 */
export function settingsDestination(page, scope, selected, own, tab = undefined) {
  const position = ownTabs.has(page + '/' + tab) ? undefined
    : page === 'plugins' && tab === 'outside' && !scope ? 'heading' : pages.get(page);
  return { position, id: position && scope !== 'account' && selected ? selected : own };
}

export function settingsHosts({ connection, dependencies, own, cloud, admit, createDeviceSettings, createNotificationSettings,
  createSecretStorageWatch, openConnections, cliSelectionSettings, createRemoteSettings, createBrowserSettings,
  createDelegationPageOperations, createAutoCompactionSettings, delegation, chat }) {
  function list() {
    const { hostConnections, state, plusHost } = dependencies;
    const remoteHosts = state.work?.remoteHosts;
    const plusHosts = plusHost?.status?.hosts ?? dependencies.plusHosts?.();
    const local = { id: own(), name: cloud ? t('settingsHost.cloud') : t('pattern.scope.host'), cloud };
    const rows = workspaceHosts({ local, remoteHosts, plusHosts, workspace: workspaceScope(dependencies.workspace?.()),
      stateOf: id => hostConnections.hostStateIfOpen(id) });
    return rows.map(row => ({ ...row, status: row.cloudStopped || row.state === 'cloud-stopped' ? t('composer.place.status.cloudStopped') : row.status, cloud: row.id === local.id ? cloud :
      remoteHosts?.[row.id]?.cloud || plusHosts?.some(host => host.id === row.id && host.kind === 'cloud'),
      last: remoteHosts?.[row.id]?.lastSeenAt }));
  }

  // ページの寿命で読み手だけを外す。保存とその再試行は接続の寿命。
  async function open(target, page) {
    const { hostId, pending: stopped } = target;
    const section = saveSection(page);
    const request = stopped.forSection(section);
    const transport = { request, subscribe: target.subscribe };
    const subscribe = listener => target.subscribe(frame => { if (frame.kind === 'event') listener(frame.event); });
    const recentFolders = () => dependencies.cwdOptions(dependencies.hostRows?.rows(hostId) ?? []);
    const scope = { recentFolders, listFolders: path => request('listDirs', { path, hostId }), hostName: list().find(row => row.id === hostId)?.name, stopped, subscribe, invoke: target.invoke };
    const bound = { ...scope, operations: createSettingsOperations(request), openSettings: connection.openSettings };
    const openPage = (id, path = []) => connection.openSettings(id, path, { hostId });
    if (page === 'plugins') return { scope, context: {
      request, requestFor: stopped.forSection, subscribe, subscribeBrands: dependencies.subscribeBrands,
      openDelegation: () => openPage('delegation'),
    } };
    if (page === 'secrets') {
      const storage = createSecretStorageWatch(transport);
      return { scope, apiKeys: { storage, request, subscribe, openPage,
        openEndpoints: id => openPage('connections', ['agents', id]), recentFolders: () => recentFolders().map(item => item.value) },
        dispose: storage.dispose };
    }
    if (page === 'remote') {
      const remote = createRemoteSettings({ request, selected: true, onSelfRemoved: target.removed, revoked: () => target.revoked });
      const off = subscribe(remote.event);
      return { scope, remote, dispose() { off(); remote.dispose(); } };
    }
    if (page === 'notify') {
      const notifications = createNotificationSettings(bound);
      return { scope, notifications, dispose: notifications.dispose };
    }
    if (page === 'general' || page === 'voice') {
      const power = (op, args, options) => request('invoke', { hostId, op, args: { key: 'botEnabled', ...args } }, options).then(reply => reply.value);
      const device = createDeviceSettings({ transport, connection: bound, initialPrefs: target.initial.prefs ?? {},
        botEnablement: page === 'general' ? { read: options => power('settings.get', {}, options), write: value => power('settings.set', { value }) } : undefined });
      return { scope, device, memory: { power: device.general }, dispose: device.dispose };
    }
    const [backends, prefs] = await Promise.all([request('backends', { hostId }), request('prefs', { hostId })]);
    if (page === 'connections') return openConnections({ target, scope, request, operations: bound.operations, backends, prefs, cliSelectionSettings });
    if (page === 'access') {
      const caps = await target.capabilities();
      const device = createDeviceSettings({ transport, connection: bound, initialPrefs: prefs });
      device.receiveCapabilities(caps);
      const source = createBrowserSettings(transport, { prefs, chromeCapability: caps?.chromeBrowser ?? null, hostPlatform: caps?.platform, chromeWaiting: [] });
      const shell = { agents: () => backends, subscribe, invoke: (op, args) => stopped.forSection(saveSection(page, 'shell'))('invoke', { op, args, hostId }) };
      return { scope, device, browser: { source, available: target.kind === 'pc' }, setup: { shell },
        dispose() { source.dispose(); device.dispose(); } };
    }
    const agents = backends.filter(b => b.id !== 'fake');
    const agentOf = id => backends.find(b => b.id === id);
    const loadVocab = async (backend, account = '') => {
      const [models, modes] = await Promise.all([request('models', { backend, account, hostId }), request('modes', { backend, hostId })]);
      return { models, modes };
    };
    const loadEfforts = args => request('efforts', { ...args, hostId });
    if (page === 'delegation') return { scope, delegation: {
      ...delegation,
      openConns: id => connection.openSettings('connections', ['agents', id], { hostId }),
      openAccount: id => connection.openSettings('connections', ['agents', id], { hostId }),
      openPage: path => connection.openSettings(path, [], { hostId }),
      operations: createDelegationPageOperations(transport), loadEfforts,
      recheckEndpoint: id => request('compatEndpointRecheck', { id, hostId }),
      agents: () => agents.map(b => b.id), agentOf, workingDirectory: () => '', reloadAgents: () => null,
      labelOf: id => agentOf(id)?.label ?? id, modelName: (_, model) => model,
      modelsOf: createRoutingModelsOf({ backends: () => backends.map(b => b.id), cwd: () => '', loadVocab, refreshVocab: loadVocab }),
    } };
    const autoCompaction = createAutoCompactionSettings(transport, { prefs, backends });
    const accounts = connectionRequests(request, () => false, () => hostId);
    const choices = new Map();
    const defaults = new Map();
    const connections = {
      async load(id) {
        const kind = agentOf(id)?.capabilities?.accounts;
        const [registered, info] = await Promise.all([
          kind === 'token' ? accounts.claude.get(CLAUDE_ACCOUNTS_KEY, { refresh: true }).then(r => r.accounts) :
            kind ? accounts.accounts.get(id, { refresh: true }) : [],
          accounts.endpoints.get('endpoints', { refresh: true }),
        ]);
        choices.set(id, [
          { kind: 'cli', id: '', label: agentOf(id)?.defaultConnectionLabel ?? t('conn.cliLogin') },
          ...(registered ?? []).map(a => ({ kind: 'account', id: a.id, label: a.label || a.name || a.id })),
          ...(info.endpoints ?? []).filter(e => e.agent === id).map(e => ({ kind: 'endpoint', id: e.id, label: e.label || e.name || e.id })),
        ]);
        const endpoint = info.defaults?.[id];
        const account = composerAccount({ backend: id, prefs, kind });
        defaults.set(id, endpoint ? { kind: 'endpoint', id: endpoint } : { kind: account ? 'account' : 'cli', id: account });
      },
      choices: id => choices.get(id) ?? [],
      defaultOf: id => defaults.get(id),
      async setDefault(agent, to) {
        await request('compatEndpointDefault', { agent, ...to, hostId });
        defaults.set(agent, { kind: to.id ? 'endpoint' : to.account ? 'account' : 'cli', id: to.id || to.account || '' });
      },
    };
    return { scope, autoCompaction, chatDefaults: { ...chat, agents: () => agents, loadVocab, loadEfforts, subscribe, connections },
      dispose: autoCompaction.dispose };
  }
  function subscribe(listener) {
    const off = connection.subscribePending(listener);
    const offPlus = dependencies.plusHost?.subscribeStatus(listener);
    const offRunning = dependencies.transport.subscribe(frame => {
      if (frame.event?.type === 'running') listener();
    });
    window.addEventListener('pleiad:workspace-hosts-changed', listener);
    return () => {
      off();
      offPlus?.();
      offRunning();
      window.removeEventListener('pleiad:workspace-hosts-changed', listener);
    };
  }
  function watchList(listener) {
    dependencies.warmHosts?.();
    const { hostConnections } = dependencies;
    const off = list().filter(row => hostConnections.hostStateIfOpen(row.id))
      .map(row => hostConnections.hostConnection(row.id).onState(listener));
    listener();
    return () => off.forEach(stop => stop());
  }
  return { watchList, list, own, open, admit, target: connection.settingsTarget, subscribe, jobs: connection.pendingJobs, counts: connection.pendingCounts };
}
