import { openConnections } from './settings-connections.mjs';
import { settingsHosts } from './settings-hosts.mjs';
import { createBotEnablement } from '../../bot-enablement.mjs';
import { readPlaceStatus } from '../data-location/status.mjs';
import { noticeOf } from '../../plus-host-link.mjs';
import { settleForSend } from '../../host-router.mjs';
import { ownHostIdOrNull } from '../../host-ref.mjs';
import { desktopBridge, remoteBridge } from '../../shell-bridge.mjs';
import { remoteHostDisplay } from '../../remote-shell.mjs';
import { setupOnboarding } from '../../onboarding.mjs';
import { folderBrowser } from '../../composer-controls.mjs';
import { t } from '../../i18n.mjs';
import { setupNoAgent } from '../../no-agent.mjs';
import { createNoAgentPresentation, createSettingsConnection, createDeviceSettings, createAutoCompactionSettings, createUpdateSettings, createUpdateNoticesPresentation, createBrowserSettings, createInputSettings, createNotificationSettings, createDelegationPageOperations, createRoutingCandidateUsage, createSecretStorageWatch, registerDesktopSettings } from '../../generated/react.mjs';
import { listKind } from '../../agent-usable.mjs';
import { createRecheck } from '../../agent-recheck.mjs';
import { setupHeaderUsage } from '../../header-usage.mjs';
import { createRemoteSettings } from '../../remote-settings-source.mjs';
import { createSharingSettings } from '../../sharing-settings-source.mjs';
import { createPlusSettings } from '../../plus-settings-source.mjs';
import { mountDataLocation } from '../../generated/react.mjs';
import { personalAccess, setPersonalAccess } from '../../plus-personal-access.mjs';
import { currentWorkspaceName, onCurrentWorkspace } from '../../current-workspace.mjs';
import { billingContracts, managementLink, plansLink } from '../../plus-billing.mjs';
import { mountHeaderUsage, mountOnboardingAgents, mountOnboardingAuth, mountOnboardingCwd, mountPlusApproval, mountRemoteApproval } from '../../generated/react.mjs';
import { openExternalLink, desktopHost } from '../../link-open.mjs';
import { notify } from '../../file-actions.mjs';
import { createRoutingModelsOf } from '../../composer-vocab.mjs';
import { workspaceHostsLink } from '../../plus-settings-contract.mjs';

// Vite が静的に拾って generated/ に写さないよう、URL の文字列は変数に置く。ui/data/ からも generated/assets/ からも ../../ が web/ の根を指す
const releaseInfoPath = '../../release-info.json';
const fullReleaseInfoPath = '../../release-info-full.json';

export function bindAuthenticationSettingsButton(element, closePops, openSettings) {
  element.onclick = event => {
    event.stopPropagation();
    closePops();
    openSettings();
  };
}

export function createComposerUsage({ $, source, getBackends, claudeAccounts, accountList, openSettings }) {
  // 使用量の認可が済んでいないアカウントは、アカウントの画面を開いて認可を始める
  function usageLogin(accountId) { claudeAccounts.open({ usageLogin: accountId }); }

  function usageAccountName(backend, id) {
    const accounts = accountList(backend);
    return id ? accounts.find(a => a.id === id)?.name : accounts.length ? t('conn.cliLogin') : '';
  }

  function setupComposerUsage(options) {
    return setupHeaderUsage({ $, source, getBackends, onUsageLogin: usageLogin, accountName: usageAccountName,
      openSettings, mount: mountHeaderUsage, ...options });
  }

  return { setupComposerUsage, usageLogin };
}

export function createClientSettings(dependencies) {
  const {
    prefsChanged, state, agentConnections, applyLocale, panels, chatSuggestion, voiceUi, compatEndpoints,
    claudeAccounts, connectorsLoginEvent, runtime, completionNotifications, sessionTodo, paintSideFoot,
    renderAuth, usageSource, usageLogin, setupComposerUsage, frame, $, requestHost, authCancelling, authLogin, agentRows, loadConfirmedEndpoints,
    settingsOperations, submitAuthCode, sessionStore, side, startNew, hasFailedOutbox, usableNow,
    refreshAuth, syncRunState, transport, savedTheme, applyTheme, botEnablement,
    setDrawer, controls, syncStripVisible, capsOf,
    agentAccounts, openAgentConns, cwdOptions, showMenu, subscribeBrands, channelActions, routingNames,
    loadVocab, forgetVocab, authListeners, rowAgent, checkAuthNow, focusTargets, openPlusPage,
    labelOf, plusBrowser, plusHosts, reloadBackends, openConversation
  } = dependencies;
  let settingsTransport, settingsConnection, deviceSettings, autoCompactionSettings, memorySettings,
    headerUsage, usageSettings, remoteSettings, plusSettings, dataLocation, browserSettings, inputSettings,
    notifySettings, apiKeysSettings, sharingSettings,
    contextSettings;
  // エージェントの実行ファイル。状態はサーバーが持ち、この画面は確かめる・選ぶ・今すぐ切り替えるだけを渡す（バックエンドごとに 1 つ）
  const cliSelectionSources = new Map();
  function cliSelectionSettings(backendId, selected) {
    const cache = selected?.cli ?? cliSelectionSources;
    const request = selected?.request ?? settingsConnection.requestFor('setup');
    if (!backendId) return undefined;
    let source = cache.get(backendId);
    if (source) return source;
    let status = null, error = '', inflight = null;
    // 入力欄のモデルの一覧の終わりの行（web/composer/main-controls.mjs の cliUpdateNotice）も同じ状態を読む
    const tell = selected?.renderAuth ?? (() => { for (const listener of authListeners) listener(); controls.paint(); });
    const exes = (s) => JSON.stringify([s?.effective, s?.runningExecutable].flat().map(exe => exe && [exe.path, exe.version]));
    const fail = err => { error = String(err?.message ?? err ?? ''); tell(); throw err; };
    source = {
      get status() { return status; },
      get error() { return error; },
      /** この画面が別の PC の Pleiad を見ているときの、その PC の名前。同じ PC なら '' */
      get hostName() { return selected ? selected.name : remoteBridge(window) || plusBrowser ? remoteHostDisplay(remoteBridge(window), runtime.hostName) : ''; },
      refresh() {
        if (inflight) return inflight;
        inflight = request('cliSelectionStatus', { backend: backendId }).then(result => { status = result; error = ''; }).catch(err => { error = String(err?.message ?? err ?? ''); }).finally(() => { inflight = null; tell(); });
        return inflight;
      },
      async select(path) {
        error = '';
        try { status = await request('cliSelectionSelect', { path, backend: backendId }); tell(); return status; } catch (err) { fail(err); }
      },
      async probe(path) { return request('cliSelectionProbe', { path, backend: backendId }); },
      async switchNow() {
        error = '';
        try { status = await request('cliSelectionSwitchNow', { backend: backendId }); tell(); return status; } catch (err) { fail(err); }
      },
      // 失敗の分類も途中の状態も status で届く。返事を受け取れなかったとき（接続が切れた）は、今の状態を読み直す
      async update() {
        try { status = await request('cliUpdate', { backend: backendId }); error = ''; tell(); } catch { await source.refresh(); }
      },
      event(ev) {
        if (!ev.status) return;
        // 使う実行ファイルが入れ替わった。選べるモデルは版で変わるので、覚えた一覧を捨てて引き直す
        const finished = status?.update?.state === 'running' && ev.status.update?.state !== 'running';
        const replaced = status && exes(status) !== exes(ev.status);
        status = ev.status; error = ''; tell();
        if (replaced && !selected) forgetVocab(backendId);
        if (finished) void (selected?.refreshAuth ?? refreshAuth)({ backend: backendId, probe: true });
      },
    };
    cache.set(backendId, source);
    return source;
  }

  // アカウントや端末の管理は、設定で選んだホストにかかわらず画面の接続先で行う。
  const requestOwn = (...args) => settingsConnection.settingsTarget(ownHostIdOrNull()).request(...args);
  const onboarding = setupOnboarding({ request: requestOwn,
    getAuth: () => new Map([...state.auth].map(([id, st]) => [id, authCancelling.has(id) ? { ...st, cancelling: true } : st])),
    kit: agentRows, capabilities: (id) => state.backends.find((b) => b.id === id)?.capabilities,
    loadEndpoints: () => loadConfirmedEndpoints(true), getEndpoints: () => dependencies.confirmedEndpoints,
    // 「使えるエージェントがありません」が自分で閉じたとき、使えるようになったものを会話の既定にする
    onGate: () => dependencies.noAgent?.sync(),
    onUsable: (id) => { if (id && state.backendId !== id) { state.backendId = id; state.prefs.backend = id; settingsOperations.setPreference('backend', id).catch(() => {}); } },
    getPending: (id) => state.authUrl.get(id), submitCode: submitAuthCode,
    mountCwd: mountOnboardingCwd, mountAgents: mountOnboardingAgents, mountAuth: mountOnboardingAuth,
    authNote: (id) => state.authNote.get(id) ?? '', folderBrowser, listFolders: sessionStore.listFolders,
    onClose: () => side.redraw(), onView: frame.settingsChanged,
    begin: async (settings, prompt) => {
      if (state.busy || dependencies.creatingSession) throw new Error(t("dialog.onboarding.busy"));
      const id = await startNew(settings);
      if (!id || state.current !== id) throw new Error(t("dialog.onboarding.openFailed"));
      $("prompt").value = prompt;
      $("prompt").dispatchEvent(new Event("input", { bubbles: true }));
    },
  });
  // 会話の途中で使えるエージェントが 0 件になったときの、空の会話の中央の一覧と、案内・設定の面が見えている間の裏の読み直し
  dependencies.noAgent = setupNoAgent({
    present: createNoAgentPresentation($('noAgent'), { agents: () => onboarding.agents(), kit: agentRows }),
    suppressed: () => Boolean(onboarding.gated()),
    wanted: () => !onboarding.gated() && !state.messages.length && !hasFailedOutbox() && listKind(usableNow()),
    recheck: () => refreshAuth({ probe: true }), onChange: () => syncRunState(),
  });
  createRecheck({
    // 見ているのは 4 つ: 初回・出し直しの窓、会話の中の一覧、設定の「エージェント設定」のページ（ほかの設定のページでは走らない）
    visible: () => $("onboardingDialog").open || dependencies.noAgent.visible() || $("authSec")?.getClientRects().length > 0,
    // 読み直しが 1 巡した回数の印（見た目には使わない。実画面の試験が、始まっていた確かめの終わりを待つ）
    check: () => refreshAuth({ unsettled: true }).finally(() => { const d = document.documentElement.dataset; d.agentRechecks = String((Number(d.agentRechecks) || 0) + 1); }),
  });
  // bot の入切（設定 › 一般。web/ui/frame/settings/MemorySettings.tsx）

  function openMemorySettings(hostId) {
    return settingsConnection.openSettings('general', [], { hostId });
  }

  // bot のページの記憶の整理の［ログイン］（元の MemorySettings と同じ動き: ログインを始め、設定の案内を開く）。
  // authLogin はスマホのアプリでは始めないガードを持つ（web/agent-connections.mjs）
  function loginMemory(backend) {
    if (!backend) return;
    authLogin(backend);
    onboarding.open('connections/agents');
  }

  // 狭い画面の引き出しから開いたなら閉じておく。
  // 設定の間は引き出しの見た目が効かないので、閉じないと「会話に戻る」で会話ではなく引き出しが出ていた
  function openSettings() { setDrawer(false); onboarding.open(); }

  function preferencesEvent(ev) {
    if (ev.type === "prefs") { state.prefs = ev.prefs ?? {}; prefsChanged(state.prefs); agentConnections.refreshDefaults(); applyLocale(ev.locale); panels.refreshPreviewConfirmation(); panels.refreshContext(); chatSuggestion.refresh(); return true; }
    if (ev.type === 'autoCompactionSettings') { state.prefs = { ...state.prefs, autoCompaction: ev.settings }; document.dispatchEvent(new Event('pleiad-context-usage')); return true; }
    return false;
  }

  function settingsChangeEvent(ev) {
    // どの口（画面・AI・CLI）から設定を変えても届く。prefs などの既存の配信が無い設定（コンテキストの既定）は、開いている設定の画面がここで取り直す
    if (ev.type === 'settingsChanged') { window.dispatchEvent(new CustomEvent('pleiad:settings-changed', { detail: ev })); if (ev.keys?.includes?.('voice')) voiceUi.refresh({ changed: true }); return true; }
    if (ev.type === 'placeChanged') { void dataLocation?.refresh(true); return true; }
    // API キーの登録・差し替え・削除・割り当て・確認の結果（設定 › API キー。core/api-keys.mjs）。キーを選ぶ 3 つの画面も取り直す
    if (ev.type === 'apiKeysChanged') { plusSettings.event(ev); compatEndpoints.keysChanged(); return true; }
    // エージェントの実行ファイルの選択（設定 › エージェント設定）。切り替え待ち・切り替え完了を開いているカードへ渡す
    if (ev.type === 'cliSelection') { cliSelectionSettings(ev.backend ?? null)?.event(ev); return true; }
    if (ev.type === 'secretsChanged') return true;
    return false;
  }

  function accountSettingsEvent(ev) {
    // Pleiad に登録した外部 MCP のログインの進み具合。会話には出さず、設定 › プラグインと会話の右パネル（web/ui/frame/settings/plugins/McpSettings.tsx・web/session-context.mjs）へ渡す
    if (ev.type === 'mcpAuth') { window.dispatchEvent(new CustomEvent('pleiad:mcp-auth', { detail: ev })); return true; }
    // Claude のアカウントの claude.ai のログイン（claude auth login）の進み具合。設定のアカウントの画面へ渡す
    if (ev.type === 'claudeLogin') { claudeAccounts.loginEvent(ev); connectorsLoginEvent(ev); return true; }
    // リモート（ホスト側）の状態とペアリング。承認のダイアログはどの画面にいても出す（RemoteApproval）
    if (ev.type === 'remoteStatus' || ev.type === 'remotePairing') {
      // 端末の追加の承認待ちは、ホストの画面だけが OS の通知でも知らせる（端末の画面では許可できない）
      if (ev.type === 'remotePairing' && ev.phase === 'request' && runtime.osActions === true) completionNotifications.deviceWaiting(ev.request);
      if (ev.type === 'remoteStatus') dependencies.updatesUi?.setRowsNotice(ev.status?.rowsNotice?.destinations ?? []);
      remoteSettings.event(ev); return true;
    }
    // Pleiad Plus のアカウントの状態（設定 › Pleiad Plus）
    // この PC を組織へ共有した・外した（core/server.mjs の pcWorkspaces）。入力欄のホストの一覧を読み直す（web/workspace-host-gate.mjs）
    if (ev.type === 'workspaceHostsChanged') { void dataLocation?.refreshPeers(); window.dispatchEvent(new CustomEvent('pleiad:workspace-hosts-changed')); return true; }
    if (ev.type === 'plusStatus') {
      sessionTodo.onEvent(ev);
      plusSettings.event(ev); remoteSettings.event(ev); paintSideFoot();
      if (state.backends.some(b => b.id === agentConnections.openAgent && b.defaultConnectionLabel)) renderAuth();
      return true;
    }
    if (ev.type === 'plusSyncStatus') { plusSettings.event(ev); paintSideFoot(); return true; }
    return false;
  }

  function usageEvent(ev) {
    // 委譲の振り分けの設定・キー・使用量が変わった。設定 › 委譲を開いていれば取り直す
    // 使用枠の正本に新しい値が届いた・無効化した（backend が無ければ全部）。購読している面へ結果を配る
    if (ev.type === 'usageChanged') { ev.backend ? usageSource.changed(ev.backend).catch(() => {}) : usageSource.reload(); return true; }
    return false;
  }

  function refreshRowsNotice() {
    void settingsOperations.remoteStatus().then(status => dependencies.updatesUi?.setRowsNotice(status?.rowsNotice?.destinations ?? [])).catch(() => {});
  }

  function reconnectSettings() {
    // 開く前から承認待ちがあれば、ここでダイアログに出す
    refreshRowsNotice();
    if (!plusBrowser) remoteSettings.refresh();
    if (!plusBrowser) void sharingSettings?.refresh();
    // Pleiad Plus の状態。WS が開くまでは取れないので、つなぐたびに取り直す（同期の状態は、データの保存先のページを開いているときだけ）
    void plusSettings.reconnected({ refreshSync: onboarding.isOpen() && frame.settingsPageOpen('data') }).then(status => {
      if (status) sessionTodo.onEvent({ type: 'plusStatus', status });
      paintSideFoot();
    });
    paintSideFoot();
  }

  function startSettings() {
    settingsConnection = createSettingsConnection({
      hostConnections: dependencies.hostConnections,
      ownHostId: ownHostIdOrNull,
      initial: id => id === ownHostIdOrNull() ? { prefs: state.prefs, backends: state.backends, locale: state.locale } : undefined,
      cloud: {
        reason: host => {
          const notice = noticeOf({ state: 'cloud-unavailable', reason: host.wakeReason });
          // i18n-dynamic: app.hostNotice.
          return notice ? t(`app.hostNotice.${notice.id}.title`) : t('app.hostNotice.capacity.title');
        },
        settle: host => settleForSend(host, { cause: 'settings' }),
        subscribe: listener => dependencies.plusHost?.subscribeStatus(listener),
      },
      transport: { request: requestHost, subscribe: transport.subscribe }, accounts: sessionStore.connections, navigate: frame.navigate,
    });
    settingsTransport = { request: settingsConnection.requestFor('voice'), subscribe: settingsConnection.subscribeFrames };
    // bot の電源も、止まっているクラウドでは保存値を読み、ほかの行と同じ待ちで保存する
    const { stopped } = settingsConnection;
    const power = (op, args, options) => settingsConnection.requestFor('general')('invoke', { op, args: { key: 'botEnabled', ...args } }, options).then(result => result.value);
    const enabled = createBotEnablement(settingsConnection.operations.invoke);
    const botPower = botEnablement ? {
      read: options => stopped.getSnapshot().stopped ? power('settings.get', {}, options) : enabled.read(options),
      write: value => power('settings.set', { value }),
    } : botEnablement;
    const initial = settingsConnection.target().initial;
    deviceSettings = createDeviceSettings({
      transport: settingsTransport, connection: settingsConnection,
      initialLocale: initial.locale, initialTheme: savedTheme(), initialPrefs: initial.prefs, applyTheme,
      loginItem: !remoteBridge(window) ? desktopBridge(window)?.loginItem : undefined,
      platform: desktopBridge(window)?.platform,
      botEnablement: botPower,
    });
    autoCompactionSettings = createAutoCompactionSettings(settingsTransport, initial);
    memorySettings = { power: deviceSettings.general };
    dependencies.updatesUi = createUpdateSettings({
      desktop: desktopBridge(window), remote: Boolean(remoteBridge(window)),
      releaseInfoUrl: new URL(releaseInfoPath, import.meta.url), fullReleaseInfoUrl: new URL(fullReleaseInfoPath, import.meta.url),
      open: () => {
        if ($('onboardingDialog').open) $('onboardingDialog').close();
        onboarding.open('about');
      },
      lock: onboarding.lock,
      hasUpdate(available) {
        $('settings').classList.toggle('has-update', available);
        $('settings').title = available ? t('updates.settingsHasUpdate') : t('app.settings');
      },
      focusSettings: () => $('settings').focus(),
      presentNotices: createUpdateNoticesPresentation($('updateNoticesHost'), $('rowsPrivacyHost')),
      rowsPrivacy: {
        openLink: url => openExternalLink(url),
        shown: destinations => settingsOperations.setPreference('rowsNoticeShown', destinations),
      },
      // 更新を止めている会話の題名を押したとき。設定を閉じてその会話を開く
      openConversation: sessionId => { onboarding.close(); void openConversation?.(sessionId); },
    });
    // 作る前に届いた running の分（同じ中身の放送は送り直されない。web/work-status.mjs の applyRunning が以後を置く）
    dependencies.updatesUi.setRunningTurns(state.work?.turns ?? []);
    refreshRowsNotice();
    return { settingsConnection, deviceSettings, autoCompactionSettings };
  }

  function startUsage() {
    usageSource.onResult(() => { if (controls.panels.model.open) controls.paint(); });
    headerUsage = setupComposerUsage({ onVisibility: syncStripVisible });
    return { headerUsage };
  }

  function startSettingsSources() {
    usageSettings = {
      source: usageSource,
      savedUsage: backend => settingsConnection.requestFor('')('providerUsage', { backend }),
      get backends() { return state.backends; },
      endpoints: async agent => (await compatEndpoints.load(true)).filter(e => e.agent === agent),
      onUsageLogin: usageLogin,
      onAccountLogin: (backend, account) => account && capsOf(backend).accounts === 'agent' ? agentAccounts.open(backend, { focus: account })
        : account && capsOf(backend).accounts === 'token' ? claudeAccounts.open({ focus: account }) : openAgentConns(backend),
      get current() { return { backend: state.shownBackend, model: state.model || state.models['']?.resolvesTo || '' }; },
    };
    remoteSettings = createRemoteSettings({
      request: requestOwn, open: onboarding.open, plusHosts, otherRows: dependencies.otherRows,
      // ワークスペースのホストは、新しい Plus は plus-workspace の hosts の節、古い Plus は plus-organization、デスクトップ版は workspace のページ
      workspaceHosts: workspaceHostsLink(frame, (page, path) => settingsConnection.openSettings(page, path)),
    });
    mountRemoteApproval(remoteSettings);
    // 設定 › Pleiad Plus
    plusSettings = createPlusSettings({
      request: requestOwn, getPrefs: () => state.prefs,
      confirmLogout: () => dataLocation?.location.confirmLogout(state.runningIds.size),
      refreshBilling(reconcile) {
        const command = 'plusBillingRefresh';
        const args = { reconcile };
        return requestOwn(command, args);
      },
    });
    mountPlusApproval(plusSettings);
    if (plusBrowser) {
      dataLocation = mountDataLocation($('dataLocationHost'), {
        sendNotice: dependencies.connStatus.setSendNotice,
        device: 'browser', team: currentWorkspaceName, plus: plusSettings, remote: remoteSettings,
        report: error => notify(error.message),
        openLink(link) {
          const access = personalAccess();
          if (!access) return;
          if (link === 'export') return location.assign(access.download);
          const path = link === 'billing' || access.unpaid ? '/billing/manage' : '/billing/plans';
          openExternalLink(new URL(path, access.accountUrl).href);
        },
        async openPc(hostId) {
          await frame.navigate({ area: 'chats', path: [] });
          await dependencies.startNew({ hostId, lazy: true, keepDrawer: true });
        },
      });
    } else {
      dataLocation = mountDataLocation($('dataLocationHost'), {
        sendNotice: dependencies.connStatus.setSendNotice,
        otherRows: dependencies.otherRows, invoke: settingsOperations.invoke, plus: plusSettings, remote: remoteSettings,
        peers: {
          list: () => requestOwn('workspaceHosts', {}),
          desktop: desktopBridge(window), here: ownHostIdOrNull,
          connect: id => dependencies.hostConnections.hasTransport(id) ? dependencies.hostConnections.hostConnection(id) : null,
        },
        device: remoteBridge(window) ? 'phone' : 'pc', team: currentWorkspaceName,
        hostId: () => dependencies.runtime.hostCaps?.hostId || remoteBridge(window)?.hostId,
        hostName: () => dependencies.runtime.hostName || remoteBridge(window)?.hostName,
        report: error => notify(error.message),
        openLink(link) {
          if (link === 'privacy') return openExternalLink(t('rowsPrivacy.url'));
          const status = plusSettings.status;
          if (link === 'billing') {
            const due = billingContracts(status?.account?.billing).find(contract => contract.state === 'past_due');
            const manage = due && managementLink(status, due);
            return manage ? plusSettings.openBilling(manage) : settingsConnection.openSettings('profile');
          }
          const url = status && (link === 'resume' || link === 'subscribe') && plansLink(status);
          if (url) return plusSettings.openBilling(url);
          if (link === 'support') return openExternalLink(t('rowsPrivacy.url') + '#:~:text=pleiad-info');
          settingsConnection.openSettings('workspace');
        },
      }, $('onboardingPlace'));
      onCurrentWorkspace(() => { void dataLocation.refreshPeers(); void dataLocation.refresh(); });
    }
    return { remoteSettings, plusSettings };
  }

  // ブラウザーからは許可済みの本人の PC だけを読む。共有や別の人に切り替わった接続は使わない。
  function browserLocation({ account, tenant }) {
    const { plusHost, hostConnections } = dependencies;
    const uid = account.uid ?? account.accountId;
    const status = { signedIn: true, uid, account: { status: 'plus', personalAccess: tenant?.own ? account.personalAccess : undefined } };
    dataLocation.browser(status, null, null);
    if (!tenant?.own || !plusHost) return;
    if (account.personalAccess?.mode === 'read_only') {
      let checking = false;
      async function checkRenewal() {
        if (checking) return;
        checking = true;
        try {
          if (!await plusBrowser.refreshPersonalAccess()) return;
          window.removeEventListener('focus', checkRenewal);
          setPersonalAccess({ account, tenant });
          status.account.personalAccess = account.personalAccess;
          dataLocation.browser(status, null, null);
          await plusHost.retry();
        } catch {
          // オフラインなら次に戻った時に再確認する。
        } finally { checking = false; }
      }
      window.addEventListener('focus', checkRenewal);
    }
    let detach, generation = 0;
    function check({ hosts, accountId, tenant: active }) {
      const ticket = ++generation;
      detach?.();
      detach = null;
      dataLocation.browser(status, null, null);
      if (!uid || uid !== accountId || active?.id !== tenant.id || account.personalAccess?.mode === 'read_only') return;
      const pc = hosts.find(h => h.kind === 'pc' && h.mine !== false && h.approved && h.status !== 'offline'
        && !h.workspaces?.some(w => w.shared));
      if (!pc) return;
      const connection = hostConnections.hostConnection(pc.id);
      let version = 0;
      async function read() {
        const epoch = ++version;
        const valid = () => ticket === generation && epoch === version;
        if (connection.state !== 'ready') return dataLocation.browser(status, null, null);
        try {
          const owner = await connection.request('plus.status');
          const place = valid() && owner.signedIn && owner.uid === uid ? await readPlaceStatus(page => connection.request('place.status', page)) : null;
          if (valid()) dataLocation.browser(status, pc, place?.current.kind === 'this-pc' ? place : null);
        } catch {
          if (valid()) dataLocation.browser(status, null, null);
        }
      }
      const off = connection.onState(read);
      const events = connection.subscribe(({ event }) => {
        if (event?.type === 'placeChanged' || event?.type === 'plusStatus') void read();
      });
      detach = () => { off(); events(); };
      void read();
    }
    plusHost.subscribeStatus(check);
    check(plusHost.status);
    void plusHost.personalHosts({ account, tenant }).then(info => {
      if (info && plusHost.status.state === 'idle') check(info);
    }).catch(() => { /* 一覧を確認できないときは PC の案内を出さない */ });
  }

  function startDesktopSources() {
    // 設定 › 全般 › 常駐（デスクトップ版だけ。状態は remoteStatus の resident）
    // 設定 › 通知。この PC の設定とスマホの一覧（スマホの種類・ロック画面の会話名はスマホのアプリで変える）
    browserSettings = createBrowserSettings({ ...settingsTransport, request: settingsConnection.requestFor('browser') }, { prefs: settingsConnection.target().initial.prefs, chromeCapability: null, chromeWaiting: [] });
    inputSettings = createInputSettings(settingsConnection, settingsConnection.target().initial);
    notifySettings = createNotificationSettings(settingsConnection, pc => { dependencies.notifyPc = pc; });
    // 設定 › 秘密情報と変数。使っている所のリンクは、接続先は設定 › 接続先のそのエージェント、ほかはそのページ・タブへ
    apiKeysSettings = { request: settingsConnection.requestFor('apiKeys'), subscribe: settingsConnection.subscribe,
      storage: createSecretStorageWatch({ request: settingsConnection.requestFor(''), subscribe: listener => {
        // 止まっているクラウドは ready を流さない。止まっていると分かったところで、起こさずに読む
        const { stopped } = settingsConnection;
        const off = stopped?.subscribe(() => { if (stopped.getSnapshot().stopped) listener({ kind: 'ready' }); });
        const detach = settingsConnection.subscribeFrames(listener);
        return () => { off?.(); detach(); };
      } }),
      openEndpoints: openAgentConns, openPage: (path) => settingsConnection.openSettings(path),
      recentFolders: () => cwdOptions().map((o) => o.value),
      // デスクトップ版のフォルダー選択。ブラウザー版には無く、パスを打つ（結果は文字列・{path}・[パス] のどれでも受ける）
      chooseFolder: desktopBridge(window)?.chooseFolder ? async () => {
        const picked = await desktopBridge(window).chooseFolder().catch(() => null);
        const chosen = typeof picked === 'string' ? picked : picked?.path ?? picked?.[0];
        return typeof chosen === 'string' && chosen ? chosen : null;
      } : undefined };
    // 設定 › リモート接続 › 組織と共有（PC だけ出る。組織のクラウドには出ない）。フォルダーの候補と選び方は秘密情報と変数の画面と同じ
    sharingSettings = createSharingSettings({ request: requestOwn,
      recentFolders: apiKeysSettings.recentFolders, chooseFolder: apiKeysSettings.chooseFolder });
    contextSettings = {
      request: settingsConnection.requestFor('instructions'), requestFor: settingsConnection.requestFor, subscribe: settingsConnection.subscribe,
      openDelegation: () => settingsConnection.openSettings('delegation'),
      // コネクターのアカウントの「ログイン」「ログインし直す」: Claude のアカウントの面を、そのアカウントの行から開く
      openAccount: (opts) => claudeAccounts.open(opts),
      subscribeBrands,
    };
    return { browserSettings, inputSettings, notifySettings };
  }

  function registerSettings() {
    const delegationSettings = {
      operations: createDelegationPageOperations({ ...settingsTransport, request: settingsConnection.requestFor('delegation') }),
      ...channelActions.routing, createCandidateUsage: createRoutingCandidateUsage, showMenu, labelOf: routingNames.backend,
      modelsOf: createRoutingModelsOf({ backends: () => state.backends.map((b) => b.id), cwd: () => state.cwd || '', loadVocab, refreshVocab: (...args) => sessionStore.refreshVocab(...args) }),
      modelName: (backend, model, account = '') => routingNames.model(backend, model, account),
      openPage: path => settingsConnection.openSettings(path),
      workingDirectory: () => state.cwd || '',
      // 使えないアカウントの候補の「ログインし直す」: エージェント設定のそのエージェントのアカウントを開き、その行へフォーカス
      openAccount: (backend, account) => capsOf(backend).accounts === 'token' ? claudeAccounts.open({ focus: account })
        : capsOf(backend).accounts ? agentAccounts.open(backend, { focus: account }) : null,
      // 候補に足せるのは有効なエージェント（試験用の fake は出さない）
      agents: () => state.backends.filter(b => b.id !== 'fake').map(b => b.id),
      // 線（自動圧縮）を受け取れないエージェントを、候補の「コンテキスト」の行で選べない行にするため
      agentOf: (id) => state.backends.find((b) => b.id === id) ?? null,
      // 候補の面を開くたびにエージェントの一覧を取り直す（最初の 1 回だけだと、後から入れたエージェントが出てこない）
      reloadAgents: () => reloadBackends?.() ?? null,
      // 保存を古い画面から断られたときの知らせ（ほかの窓・AI が先に変えていた）
      notify: text => notify(text),
      // 候補の面の「接続先を管理…」: エージェント設定のそのエージェントの接続先の一覧
      openConns: openAgentConns,
    };
    const setupSettings = {
      recheck: async () => {
        await settingsConnection.stopped?.refresh('setup');
        return refreshAuth({ probe: true });
      },
      shell: { agents: () => state.backends, subscribe: settingsConnection.subscribe,
        invoke: (op, args) => settingsConnection.requestFor('setup')('invoke', { op, args }) },
      connections: {
        read: () => state,
        subscribe(listener) {
          authListeners.add(listener);
          return () => authListeners.delete(listener);
        },
        agentRows, rowAgent, isRemote: () => Boolean(remoteBridge(window)),
        checkAuthNow: backend => {
          if (!settingsConnection.stopped?.waiting()) return checkAuthNow(backend);
          void settingsConnection.stopped.refresh('setup').then(() => checkAuthNow(backend), () => {});
        }, submitCode: submitAuthCode, focusTargets,
        // 接続先の一覧の状態と操作（web/ui/data/connections/connection-controller.mjs）と、管理の面の store
        conn: agentConnections, stores: { claudeAccounts, agentAccounts, compatEndpoints },
        cliSelection: (id) => cliSelectionSettings(id),
        plusSignedIn: () => plusSettings?.status?.signedIn, openPlusPage,
      },
    };
    // 設定 › エージェント › チャットの既定値（選んだ範囲の層を読み書きする本文。一覧と接続先の管理は会話の入力欄と同じものを使う）
    const chatDefaults = {
      agents: () => state.backends.filter((b) => b.id !== 'fake').map((b) => ({ id: b.id, label: b.label })),
      loadVocab: (id) => loadVocab(id, '', state.cwd || ''),
      loadEfforts: ({ backend, model }) => settingsConnection.requestFor('chatDefaults')('efforts', { backend, account: '', model, cwd: state.cwd || undefined }),
      subscribe: settingsConnection.subscribe, openConns: openAgentConns,
      // 接続先の候補は入力欄の選択と同じ一覧。この PC の既定は、接続先の［既定にする］と同じ口で読み書きする
      connections: {
        load: (id) => dependencies.connChoices.load(id),
        choices(id, account) {
          const { accounts, endpointView } = dependencies.connChoices;
          const [cli, ...endpoints] = endpointView(id, '')?.options ?? [];
          const [, ...registered] = accounts(id, account) ?? [];
          return [
            { kind: 'cli', id: '', label: cli?.label ?? state.backends.find((b) => b.id === id)?.defaultConnectionLabel ?? t('conn.cliLogin'), note: state.auth.get(id)?.account || undefined },
            ...registered.map((row) => ({ kind: 'account', id: row.value, label: row.label, note: row.gone ? row.hint : row.warn ? t('settings.agents.loggedOut') : undefined })),
            ...endpoints.map((row) => ({ kind: 'endpoint', id: row.value, label: row.label, note: row.sub })),
          ];
        },
        defaultOf: (id) => agentConnections.connDefaultOf(id),
        // 停止中のクラウドでは、ほかの行と同じ待ち（チャットのページの口）で保存する
        setDefault: (id, target) => agentConnections.setConnDefault(id, target, (agent, to) =>
          settingsConnection.requestFor('chatDefaults')('compatEndpointDefault', { agent, ...to })),
      },
    };
    registerDesktopSettings({
      chatDefaults,
      setup: setupSettings, device: deviceSettings, updates: dependencies.updatesUi,
      memory: memorySettings, autoCompaction: autoCompactionSettings, delegation: delegationSettings,
      input: inputSettings, notifications: notifySettings, usage: usageSettings,
      apiKeys: apiKeysSettings, context: contextSettings,
      // ブラウザー版（Plus が配る画面）には、この PC の Plus の設定（plusSettings）が無い。枠が組み立てるページを出す
      location: dataLocation?.location,
      plus: plusBrowser ? undefined : { source: plusSettings, openExternal: openExternalLink }, remote: plusBrowser ? undefined : remoteSettings,
      sharing: plusBrowser ? undefined : sharingSettings,
      browser: { available: desktopHost(), source: browserSettings, getAgentLabel: labelOf },
      // 範囲を切り替える帯: 範囲つきの読み書き（settings.get・settings.set・settings.reset）と、フォルダーの候補（最近の会話の場所）
      scope: {
        hosts: settingsHosts({ connection: settingsConnection, dependencies, own: ownHostIdOrNull, cloud: plusBrowser, admit: desktopBridge(window)?.hosts?.admit,
          createSecretStorageWatch, openConnections, cliSelectionSettings, createRemoteSettings, createBrowserSettings,
          createDeviceSettings, createNotificationSettings, createDelegationPageOperations, createAutoCompactionSettings,
          delegation: delegationSettings, chat: chatDefaults }),
        stopped: settingsConnection.stopped, invoke: settingsConnection.operations.invoke, subscribe: settingsConnection.subscribe, recentFolders: () => cwdOptions(),
        // デスクトップ版だけ、パス入力の面から OS のフォルダー選択ダイアログを開ける
        chooseFolder: desktopBridge(window)?.chooseFolder ? async () => {
          const picked = await desktopBridge(window).chooseFolder().catch(() => null);
          return typeof picked === 'string' ? picked : picked?.path ?? picked?.[0] ?? null;
        } : undefined,
      },
    });
  }

  return {
    onboarding, openMemorySettings, loginMemory, openSettings, preferencesEvent,
    settingsChangeEvent, accountSettingsEvent, usageEvent, reconnectSettings, startSettings, startUsage,
    startSettingsSources, startDesktopSources, browserLocation,
    registerSettings, cliSelectionSettings
  };
}
