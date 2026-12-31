import { t } from '../../i18n.mjs';
import { bindGitPanelShortcut, focusWorkPanelOpener, setupFilePreview } from '../../file-preview.mjs';
import { configureHostIsolatedOrigins, configureIsolatedOrigin } from '../../visualize-frame.mjs';
import { chromeControlStore as controlStore, createTabHolderStore } from '../../chrome-control.mjs';
import { setupLinkMenu } from '../../link-menu.mjs';
import { configurePreviewConfirmation, refreshPreviewConfirmation } from '../../preview-confirm.mjs';
import { createWindowTable } from '../../browser-windows.mjs';
import { createSideToolOperations, createPageRequestHandler, startConversationWorktree } from '../data/side-tools.mjs';
import { createFilePreviewPane, createFileTreePresentation, mountFilePreviewState, mountPreviewConfirmationNotice, mountVisualizationFrame } from './filePresentation';
import { createBrowserDestinationMemory } from './browser-destination-memory.mjs';
import { hostOfSessionOrNull, pageCapsForHost, panelHostKey } from './panel-host.mjs';
import { noHost, isOtherHost, ownHostId, ownHostIdOrNull, parsePlaceKey } from '../../host-ref.mjs';
import { renderMermaidSource } from '../../md-mermaid-browser.mjs';
import { desktopBridge } from '../../shell-bridge.mjs';
import { createPreviewSessionRelay } from '../../panel-windows.mjs';
import { connectHostWindows, createHostPageChannels, createHostPages } from '../../host-page-frame.mjs';

/**
 * Own the right panel shared by the main conversation and the work dialog.
 * Call sessionChanged after the conversation owner establishes its watch.
 * The work dialog supplies its session and calls the returned dispose on close.
 */
export function mountConversationSideTools({
  createRoot, mountLinkStatus, request, currentSession, visibleSession = currentSession, workingDirectory, getContext, useFile, useText,
  jump, showMenu, notify, getCapabilities, onLayout, onMotion, osActions, canUse, fetchForSession, hostOfSession = () => ownHostIdOrNull(),
  worktrees, browserOptions = {}, gitOptions, contextOptions, previewConfirmation, onBrowserState = () => {}, onPanelChange = () => {},
  onBrowserDestination = () => {}, commentScopes = null, capabilitiesForHost = () => null,
}) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const windows = createWindowTable();
  const holderStore = createTabHolderStore();
  const deviceOperating = new Set();
  const operations = createSideToolOperations({ request, deviceOperating });
  const worktreeActions = {
    ...operations.worktrees,
    restore: (_row, ref, id) => operations.worktrees.restore(id, ref).then(() => true, () => false),
    ...worktrees,
  };
  let revision = 0;
  let sessionId = currentSession();
  // プレビューの窓のタブのページにも、今開いている会話とコメントの束を届ける（窓の iframe は別のレンダラーなので）。
  // commentScopes: 束が見えている会話 → その束の scope（メインの会話・作業のダイアログの子・開いているスレッド。web/ui/side-tools/conversation-panels.mjs）
  const previewSession = createPreviewSessionRelay({ session: currentSession, scopes: commentScopes });
  const commentScope = commentScopes ? id => { const scopes = commentScopes(); return id && Object.hasOwn(scopes, id) ? scopes[id] : null; } : undefined;
  let child = null;
  let mountedChild = null;
  let browserLoad, gitLoad, contextLoad, browser, git, contextPanel;
  let parentBrowser = null;
  let browserRouteNoise = 0;
  let connected = true;
  let environment;
  const early = new Map();
  // 読み直し時、別窓の宣言への返事は中継の準備より先に届く。同じ会話番号のほかのホストも送信元ごと残す。
  let restoringWindows = null;
  const PANEL_MEMORY_SESSIONS = 8;   // 右パネルをメモリに持つ直近の会話の数（読み直しはまたがない）
  const panelMemory = new Map();     // placeKey(hostId, sessionId) -> 開いていたパネルの印
  const panelKey = id => id ? panelHostKey(hostOfSession(id), id) : null;
  const browserDestinationMemory = createBrowserDestinationMemory(panelKey(visibleSession()));
  let memoryQuiet = 0;               // 会話の切り替えで閉じる間は、閉じたことを記憶へ書かない
  const rememberPanelState = state => {
    if (memoryQuiet) return;
    const id = state?.sessionId ?? sessionId;
    const key = panelKey(id);
    if (!key) return;
    if (!state) panelMemory.delete(key);
    else { panelMemory.delete(key); panelMemory.set(key, state); }
    while (panelMemory.size > PANEL_MEMORY_SESSIONS) panelMemory.delete(panelMemory.keys().next().value);
  };
  const createTreeViews = () => createFileTreePresentation(createRoot);
  // OS の操作（エクスプローラーで表示・既定のアプリで開く）は、その会話のホストの PC の画面だけ。ほかのホストは断るので項目を出さない
  const osActionsFor = id => osActions?.() === true && !isOtherHost(hostOfSessionOrNull(hostOfSession, id));
  const previewOptions = {
    getContext, useFile: (file, element, origin) => useFile(file, origin?.sessionId, element, origin),
    canUse, onLayout, onMotion, showMenu, fileOperations: operations.files, osActions: osActionsFor, fetchForSession,
    createPane: (actions, translate) => createFilePreviewPane(createRoot, actions, translate),
    createFileTreePresentation: createTreeViews,
    mountPreviewState: (element, props) => mountFilePreviewState(createRoot, element, props),
    mountVisualization: (element, props) => mountVisualizationFrame(createRoot, element, props),
    // 作業のダイアログの右の欄は、埋め込めないホストの子でも使う（窓で開く・簡易表示。ダイアログは閉じない）
    canMountChild: () => Boolean(child && getCapabilities(child.sessionId)?.browserUnify),
    ensureBrowser: asyncBrowserFor,
    loadContentViews: () => import('./fileContentViews').then(({ createFileContentViews }) => createFileContentViews(createRoot)),
    onPanelState: rememberPanelState,
  };
  const preview = setupFilePreview(previewOptions);
  const removeLinkMenu = setupLinkMenu({ showMenu, mountStatus: mountLinkStatus });
  bindGitPanelShortcut(() => {
    if (git?.isOpen()) preview.close(true);
    else void openGit(currentSession()).catch(fail);
  }, () => Boolean(currentSession()) && (gitOptions?.canOpen?.() ?? true), signal);
  const resetPreviewConfirmation = previewConfirmation && configurePreviewConfirmation({
    ...previewConfirmation,
    mountNotice: (element, props) => mountPreviewConfirmationNotice(createRoot, element, props),
  });
  const dispatchPageRequest = createPageRequestHandler({
    operations, currentSession: () => child?.sessionId ?? currentSession(), currentRevision: () => revision,
    hostOfSession, useFile, useText, jump, worktrees: worktreeActions,
    fileMenu: preview.menu, prepareFileMenu: preview.prepareMenu, openVisualization, mermaid: renderMermaidSource,
  });
  const handlePageRequest = (message, scope) => signal.aborted ? false : dispatchPageRequest(message, scope);
  const fail = error => notify(error?.message || t('tabs:address.failed'));
  // 別ホストのページは、main がそのホストの行き先を返せる画面（PC 版）でだけ右パネルに出せる。出せない会話はパネル内のプレビューへ落とす
  const otherHostOf = id => { const host = hostOfSessionOrNull(hostOfSession, id); return host ? (isOtherHost(host) ? host : null) : undefined; };
  const hostPages = createHostPages({ hostOf: otherHostOf });
  // 別ホストのページ（右パネル・窓）と、この画面のコメント・書き込みの写し合い
  const hostChannels = createHostPageChannels({ hostOf: otherHostOf });
  const offHostWindows = connectHostWindows(desktopBridge(globalThis)?.previewWindows, hostChannels);
  signal.addEventListener('abort', () => { offHostWindows(); hostChannels.dispose(); }, { once: true });
  const browserCapsFor = id => pageCapsForHost(getCapabilities(id)?.browserUnify, hostOfSession(id), hostPages.available);
  const pagesFor = id => hostPages.available || !isOtherHost(hostOfSession(id));
  const active = id => !signal.aborted && (child?.sessionId ?? currentSession()) === id;
  const browserActive = id => !signal.aborted && (child?.sessionId ?? visibleSession()) === id;

  function asyncBrowserFor(element) {
    const sessionId = getContext(element)?.sessionId;
    if (!getCapabilities(sessionId)?.browserUnify) return null;
    const generation = revision;
    return loadBrowserUnify().then(loaded => {
      if (!loaded || generation !== revision) return null;
      mountFor(sessionId, element);
      return loaded;
    });
  }

  function mountFor(sessionId, anchor) {
    if (child && sessionId === child.sessionId) {
      if (anchor && child.dialog.contains(anchor)) child.opener = anchor;
      if (mountedChild === child) return;
      const owner = visibleSession();
      if (browser?.chrome.isOpen() && browser.chrome.sessionId === owner) parentBrowser = owner;
      mountedChild = child;
      preview.mount(child.dialog, child.slot);
    } else if (mountedChild) {
      mountedChild = null;
      preview.unmount();
    }
  }

  async function loadBrowserUnify() {
    if (signal.aborted) return null;
    browserLoad ??= Promise.all([
      import('../../browser-unify.mjs'), import('../../chrome-panel.mjs'),
      import('./browserPresentation'), import('../../chrome-profile-pill.mjs'), import('../../chrome-control.mjs'), import('../../chrome-window-relay.mjs'),
    ]).then(async ([{ createBrowserUnify }, { setupChromePanel }, { createBrowserViews }, { setupChromeProfilePill }, { createChromeControlView }, { guardChromeOperations }]) => {
      if (signal.aborted) return null;
      // 主の画面が読み直された後: 窓に残っている AI のブラウザーのタブの会話は、新しい中継が先に持っておく（中継の記録は主の画面にしか無い）。
      // 持つ前に右パネルがその会話を開き直すと、右パネルの startScreencast と窓のタブの start が入れ替わり、映像の行き先が移ってしまう
      const heldSessions = await Promise.resolve(desktopBridge(globalThis)?.previewWindows?.chromeHeld?.() ?? []).catch(() => []);
      if (signal.aborted) return null;
      const views = createBrowserViews(createRoot);
      let unify = null;
      const chrome = setupChromePanel({
        ...browserOptions.chrome, hostOfSession, session: visibleSession, preview, windows, notify,
        // 映像を窓のタブへ移した会話（web/chrome-window-relay.mjs）: 右パネルが映し直したら窓から戻し、止める頼みは送らない
        operations: guardChromeOperations(operations.browser, host => unify?.chromeRelay?.forHost(isOtherHost(host) ? host : null)),
        mountSurface: views.mountChromeSurface, mountPhoneInputSheet: views.mountPhoneInputSheet,
        operateHere: id => takeOverOnDevice(id, { fromPc: true }),
      });
      unify = createBrowserUnify({
        // 別窓での映像操作は、同じ番号の別ホストの会話を開いていても元の PC に送る。
        relayOperations: hostId => createSideToolOperations({
          request: async (command, args) => request(command, { ...args, hostId: hostId ?? ownHostId() }),
        }).browser,
        ...browserOptions.unify, operations: operations.browser, preview, currentSession: visibleSession, heldChrome: heldSessions, commentScope,
        workingDirectory, showMenu, notify, osActions: osActionsFor, chrome: () => chrome,
        windows, controlStore, holderStore, deviceOperating: id => deviceOperating.has(id),
        pagesFor,
        // 会話が別ホストのものなら、そのホスト（自分のホストの会話は null）と、そのページの行き先
        otherHostOf, hostPages, hostChannels,
        ownIsolatedPort: () => ownCapabilities()?.browserUnify?.isolated ?? null,
        onPageRequest: handlePageRequest, sessionWatchOwnedByConversation: true,
        canReissueSession: id => id === visibleSession() || id === child?.sessionId,
        createBrowserTabPresentation: views.createBrowserTabPresentation, createFileTreePresentation: createTreeViews,
        mountBrowserTreeFrame: views.mountBrowserTreeFrame,
        mountAddressSuggestions: views.mountAddressSuggestions,
        mountAddressLocation: views.mountAddressLocation,
        mountAddressToolbar: views.mountAddressToolbar,
        mountBrowserPageStatus: views.mountBrowserPageStatus,
        mountBrowserOverview: views.mountBrowserOverview, mountBrowserControlBadge: views.mountBrowserControlBadge,
        mountDownloadRows: views.mountDownloadRows,
      });
      const target = () => chrome.sessionId ?? visibleSession();
      const control = createChromeControlView({
        mountBanner: views.mountChromeControlBanner, mountRings: views.mountChromeTapRings,
        getName: () => browserOptions.unify?.agentName?.(target()) ?? '',
        resume: () => operations.browser.resume({ sessionId: target() }), onError: fail,
      });
      chrome.mountOverlay(control.overlay);
      browserOptions.banner?.append(control.banner);
      const profile = browserOptions.profile && setupChromeProfilePill({
        ...browserOptions.profile, slot: chrome.profileSlot,
        mount: views.mountChromeProfilePill,
        operations: operations.browser, getSessionId: target,
        getHostCaps: getCapabilities, showMenu: browserOptions.profile.showMenu ?? showMenu,
      });
      const paintControl = () => {
        const id = target();
        const row = controlStore?.get(id);
        control.apply(row && (row.state === 'paused' || windows.has(id)) ? row : null, { banner: id === currentSession() });
      };
      const unsubscribe = [
        controlStore.onChange(id => {
          if (id === target() || id === chrome.sessionId) {
            paintControl();
            chrome.refresh();
            profile?.onStateChange();
          }
        }),
        controlStore.onTap(tap => {
          if (chrome.isOpen() && tap.sessionId === target()) control.ring(tap.x, tap.y, chrome.frameSize());
        }),
        chrome.onOpenChange(open => {
          if (!browserRouteNoise) browserDestinationMemory.noteOpen(open);
          onPanelChange(open);
          if (open) profile?.refresh();
          else if (mountedChild && (document.activeElement === document.body || document.activeElement?.closest('#filePreview'))) {
            focusWorkPanelOpener(mountedChild.dialog, mountedChild.opener);
          }
        }),
        chrome.onTargetChange(() => { paintControl(); profile?.refresh(); }),
      ];
      browser = { chrome, unify, profile, paintControl, dispose() {
        for (const off of unsubscribe) off?.();
        unify.dispose();
        chrome.dispose();
        profile?.dispose();
        control.dispose();
      } };
      paintControl();
      unify.capsChanged(getCapabilities(currentSession()));
      if (environment) unify.envChanged(environment);
      for (const [event, source] of restoringWindows ?? []) windowBrowserEvent(event, source);
      restoringWindows = null;
      for (const event of early.values()) deliver(event);
      early.clear();
      preview.configureBrowserUnify({
        pageOpen: operations.browser.openPage, resolvePath: operations.files.resolve,
        caps: browserCapsFor, connected: () => connected && !signal.aborted,
        tabs: unify.tabsOf, openTab: openPage, openWindow: openPageWindow,
        focusTab: (tab, id) => { mountFor(id); return unify.focusTab(tab, id); },
        flashTab: unify.flashTab, markViz: unify.markViz, mountPane: mountFor,
      });
      return browser;
    }).catch(error => { browserLoad = null; throw error; });
    return browserLoad;
  }

  async function openPage(input) {
    const generation = revision;
    const loaded = await loadBrowserUnify();
    if (!loaded || generation !== revision) return null;
    mountFor(input.sessionId);
    return loaded.unify.openTab(input, () => generation === revision);
  }

  /** 右パネルを開かず、プレビューの窓（PC 版）でページを開く。開けなければ false（呼び手が今までの開き方へ戻す） */
  async function openPageWindow(input, options) {
    const generation = revision;
    const loaded = await loadBrowserUnify();
    if (!loaded || generation !== revision) return false;
    return loaded.unify.openWindow(input, options);
  }

  async function openVisualization(detail, mode) {
    const generation = revision;
    if (getCapabilities(detail.sessionId)?.browserUnify) await loadBrowserUnify();
    if (signal.aborted || generation !== revision) return false;
    mountFor(detail.sessionId);
    return preview.openVisualization(detail, mode);
  }

  async function openBrowser(sessionId, anchor) {
    const generation = revision;
    const loaded = await loadBrowserUnify();
    if (!loaded || generation !== revision || !browserActive(sessionId)) return;
    mountFor(sessionId, anchor);
    // openTab はページを開けないと Chrome に新規タブを頼む。ほかの PC では空でも案内を出す入口を通す。
    if (!pagesFor(sessionId) || windows.has(sessionId) || loaded.unify.tabsOf(sessionId).length) {
      await loaded.unify.openEntry(sessionId, anchor, () => generation === revision);
    } else {
      await loaded.unify.openTab({ sessionId }, () => generation === revision, anchor);
    }
  }

  async function toggleBrowser(sessionId, anchor) {
    if (browser?.chrome.isOpen() && browser.chrome.sessionId === sessionId) {
      browser.chrome.close();
      return;
    }
    const generation = revision;
    const loaded = await loadBrowserUnify();
    if (!loaded || generation !== revision || !sessionId) return;
    mountFor(sessionId, anchor);
    loaded.chrome.open(anchor, { target: sessionId });
  }

  async function openBrowserScreen(sessionId, { follow = false, anchor, tabId = null, hostId = hostOfSession(sessionId) } = {}) {
    const generation = revision;
    const loaded = await loadBrowserUnify();
    if (!loaded || generation !== revision || !sessionId) return;
    if (!hostId || hostOfSession(sessionId) !== hostId) throw noHost('chrome');
    mountFor(sessionId, anchor);
    if (follow) loaded.chrome.openAiTab(sessionId, { tabId });
    else loaded.chrome.open(anchor, { target: sessionId });
  }

  async function takeOverOnDevice(sessionId, { fromPc = false, tabId = null, hostId = hostOfSession(sessionId) } = {}) {
    const generation = revision;
    const loaded = await loadBrowserUnify();
    if (!loaded || generation !== revision) return false;
    if (!hostId || hostOfSession(sessionId) !== hostId) throw noHost('chrome');
    mountFor(sessionId);
    const size = await loaded.chrome.measure(null, { target: sessionId, tabId });
    if (generation !== revision) return false;
    if (loaded.chrome.hostId !== hostId || loaded.chrome.sessionId !== sessionId) return false;
    if (!size) throw new Error(t('chromeControl.failed'));
    return operations.browser.takeOver({ sessionId, hostId, by: 'device', ...size, ...(fromPc ? { fromPc } : {}) });
  }

  function deliver(event) {
    if (event.type === 'chromeWindow') {
      if (browser.chrome.windowEvent(event)) browser.unify.conversationsChanged();
      browser.paintControl();
    }
    else if (event.type === 'chromeProfile') browser.profile?.onProfileEvent(event);
    else browser.unify.onEvent(event);
  }

  /** 自分のホストの宣言。今の会話がほかのホストのものでも、手元の記録・窓の枠には手元の隔離の origin を使う */
  function ownCapabilities() {
    return isOtherHost(hostOfSessionOrNull(hostOfSession, currentSession())) ? capabilitiesForHost(ownHostIdOrNull()) : getCapabilities(currentSession());
  }
  function isolatedOriginOf(caps, hostId = ownHostIdOrNull()) {
    return caps?.browserUnify?.isolated && ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)
      ? { port: caps.browserUnify.isolated, mintOnce: origins => operations.visualizationToken(origins, hostId) } : null;
  }
  configureHostIsolatedOrigins(hostId => isolatedOriginOf(capabilitiesForHost(hostId), hostId));

  const childTabs = new Map();
  // タブ・操作状態は会話番号で引く。番号を別のホストで使う前に、前の表示を捨てる。
  const browserHosts = new Map();
  function clearPreviousBrowser(id, host) {
    if (!browserHosts.has(id) || browserHosts.get(id) === host) return;
    browserHosts.delete(id);
    onEvent({ type: 'tab:info', sessionId: id, reset: true, tabs: [] });
    onEvent({ type: 'chromeControl', sessionId: id, state: 'idle' });
    windows.apply({ sessionId: id, windows: 0 });
  }
  const windowRelay = host => browser?.unify.chromeRelay?.forHost(isOtherHost(host) ? host : null);
  function windowBrowserEvent(event, sourceHost) {
    if (!sourceHost || signal.aborted) return;
    if (event.type === 'chromeWindow') windowRelay(sourceHost)?.windowEvent(event);
    else if (['tab:info', 'tab:holder', 'chromeControl'].includes(event.type)) {
      if (!browser) restoringWindows?.push([event, sourceHost]);
      else windowRelay(sourceHost)?.update(event);
    }
  }
  function onEvent(event, sourceHost) {
    if (signal.aborted) return;
    if (event.kind === 'screencast') {
      if (!browser || !sourceHost || event.source !== 'chrome') return;
      if (windowRelay(sourceHost)?.onMessage(event)) return;
      if (sourceHost === browser.chrome.hostId && hostOfSession(event.sessionId) === sourceHost) browser.chrome.onMessage(event);
      return;
    }
    if (sourceHost && event.sessionId && (event.type.startsWith('chrome') || ['tab:info', 'tab:holder', 'tab:downloads'].includes(event.type))) {
      windowBrowserEvent(event, sourceHost);
      const host = hostOfSessionOrNull(hostOfSession, event.sessionId);
      if (host !== sourceHost) return;
      clearPreviousBrowser(event.sessionId, host);
      browserHosts.set(event.sessionId, host);
    }
    if (event.type === 'tab:info' && event.reset && Array.isArray(event.children)) {
      const next = new Map(event.children.map(row => [row.sessionId, row.tabs]));
      for (const id of childTabs.get(event.sessionId) ?? []) {
        if (!next.has(id)) onEvent({ type: 'tab:info', sessionId: id, reset: true, tabs: [] }, sourceHost);
      }
      childTabs.set(event.sessionId, new Set(next.keys()));
      for (const [sessionId, tabs] of next) onEvent({ type: 'tab:info', sessionId, reset: true, tabs }, sourceHost);
    }
    if (event.type === 'chromeControl' || event.type === 'chromeTap') {
      controlStore.event(event);
      if (event.type === 'chromeControl' && (event.state !== 'paused' || event.by !== 'device')) deviceOperating.delete(event.sessionId);
    } else if (event.type === 'chromeWindow' && !browser) {
      windows.apply(event);
    } else if (!browser && ['tab:info', 'tab:holder'].includes(event.type)) {
      holderStore.event(event);
    } else if (event.type === 'page:moved') {
      const port = event.ports?.isolated;
      if (Number.isInteger(port) && ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)) {
        configureIsolatedOrigin({ port, mintOnce: operations.visualizationToken });
      }
    }
    if (browser) deliver(event);
    else if (event.type === 'tab:info' || event.type === 'tab:holder' || event.type === 'tab:downloads') {
      if (event.type === 'tab:info' && event.reset) {
        for (const [key, prior] of early) if (prior.sessionId === event.sessionId) early.delete(key);
      }
      const key = JSON.stringify([event.type, event.sessionId, event.reset ? null : event.targetId]);
      early.delete(key);
      early.set(key, event);
    } else if (event.type === 'tab:page-request') {
      void loadBrowserUnify().then(loaded => loaded?.unify.onEvent(event)).catch(fail);
    }
    onBrowserState(event);
  }

  async function openGit(sessionId, anchor) {
    const generation = revision;
    gitLoad ??= Promise.all([import('../../git-panel.mjs'), import('./gitPresentation')]).then(([{ setupGitPanel }, { createGitPanelViews }]) => {
      if (signal.aborted) return null;
      git = setupGitPanel({
        ...gitOptions, read: operations.git, presentation: { views: createGitPanelViews(createRoot), signal, shortcutOwnedByCaller: true },
        preview, session: () => ({ id: currentSession(), cwd: workingDirectory(currentSession()) }), sessionHost: hostOfSession,
        jump: event => jump(event, child?.sessionId ?? currentSession()),
        use: text => useText(text, child?.sessionId ?? currentSession()),
        worktrees: worktreeActions,
      });
      return git;
    }).catch(error => { gitLoad = null; throw error; });
    const panel = await gitLoad;
    if (!panel || generation !== revision || !active(sessionId)) return;
    mountFor(sessionId, anchor);
    panel.open(anchor, { sessionId });
  }

  function mountChild({ sessionId, dialog, slot, opener }) {
    child?.dispose(false);
    const mount = {
      sessionId, dialog, slot, opener,
      dispose(restore = true) {
        if (child !== mount) return;
        revision++;
        child = null;
        if (mountedChild === mount) {
          mountedChild = null;
          preview.unmount();
          if (restore && opener?.isConnected) opener.focus({ preventScroll: true });
        }
        previewSession.sessionChanged();
        if (restore) restoreParentBrowser();
      },
    };
    child = mount;
    revision++;
    previewSession.sessionChanged();
    void browser?.unify.reissueSession(sessionId);
    return mount.dispose;
  }

  function restoreParentBrowser() {
    const owner = parentBrowser;
    parentBrowser = null;
    if (owner && browserActive(owner)) void openBrowser(owner).catch(fail);
  }

  async function openContextPanel(anchor) {
    if (!contextOptions || signal.aborted) return;
    const generation = revision;
    contextLoad ??= import('../../session-context.mjs').then(({ setupSessionContext }) => {
      if (signal.aborted) return null;
      contextPanel = setupSessionContext({ ...contextOptions, operations: operations.context, preview, signal });
      return contextPanel;
    }).catch(error => { contextLoad = null; throw error; });
    const panel = await contextLoad;
    if (generation === revision && !signal.aborted) panel?.open(anchor);
  }

  /** 会話へ戻ったとき、離れたとき開いていたパネルを同じ会話のものとして開き直す */
  async function restorePanel(id) {
    const key = panelKey(id);
    const saved = key ? panelMemory.get(key) : null;
    if (!id || signal.aborted) return;
    if (!saved) return;
    panelMemory.delete(key); panelMemory.set(key, saved);
    const generation = revision;
    if (saved.kind === 'custom') {
      if (saved.key === 'git') await openGit(id).catch(fail);
      else if (saved.key === 'session-context') await openContextPanel(null).catch(fail);
      else if (saved.key === 'chrome-window') {
        const loaded = await loadBrowserUnify().catch(fail);
        if (loaded && generation === revision && active(id)) loaded.chrome.open(null, { target: id });
      }
    } else if (saved.kind === 'file') {
      if (generation !== revision || !active(id)) return;
      preview.open(saved.ref, null, { panel: true });
    }
  }

  /** メイン画面の行き先が決まった。ブラウザーのパネルは画面ごとの開閉を保ち、開いている画面では映す会話をその場で替える */
  function browserDestinationChanged(id) {
    if (id) clearPreviousBrowser(id, hostOfSession(id));
    const plan = browserDestinationMemory.change(panelKey(id), browser?.chrome.isOpen() === true);
    if (!plan.changed) return;
    revision++;
    if (!browser) {
      onBrowserDestination(id);
      return;
    }
    const target = parsePlaceKey(plan.target)?.id ?? null;
    browserRouteNoise++;
    try {
      if (!plan.open || !target) browser.chrome.close();
      else {
        browser.unify.sessionChanged(target);
        browser.chrome.open(null, { target });
      }
    } finally {
      queueMicrotask(() => { browserRouteNoise = Math.max(0, browserRouteNoise - 1); });
    }
    browser.paintControl();
    onBrowserDestination(id);
  }

  // 主の画面が読み直された: 窓に残っている AI のブラウザーのタブ（kind: 'chrome'）の会話を、新しい中継が持ち直す。
  // 中継が作られないままだと、窓のタブは最後の 1 枚のまま止まり（終わりのカーテンも出ない）、右パネルを開き直すと映像の行き先が入れ替わる
  {
    const bridge = desktopBridge(globalThis)?.previewWindows;
    if (typeof bridge?.chromeHeld === 'function') {
      restoringWindows = [];
      void Promise.resolve(bridge.chromeHeld()).then(ids => {
        if (!signal.aborted && Array.isArray(ids) && ids.length) return loadBrowserUnify();
        return null;
      }).finally(() => { restoringWindows = null; }).catch(fail);
    }
  }

  return {
    operations, onEvent, windowBrowserEvent, mountChild, openBrowser, toggleBrowser, openGit, openPage, handlePageRequest,
    takeOverOnDevice, openBrowserScreen, browserDestinationChanged,
    closeBrowser: () => browser?.chrome.close(),
    isGitOpen: () => Boolean(git?.isOpen()),
    resetGit: () => git?.reset(),
    openContext: openContextPanel,
    refreshContext: () => contextPanel?.refresh(),
    isContextOpen: () => Boolean(contextPanel?.isOpen()),
    startWorktree: input => startConversationWorktree({ ...input, currentSession, split: operations.worktrees.split }),
    // options.sessionId: リンクの要素が無い呼び出し（ToDo の成果物）が、開く会話を自分で渡す。無ければ要素の会話（会話の中のリンクと同じ）
    openFile: async (ref, anchor, options) => {
      const generation = revision;
      const sessionId = options?.sessionId ?? getContext(anchor)?.sessionId;
      if (getCapabilities(sessionId)?.browserUnify) await loadBrowserUnify();
      if (signal.aborted || generation !== revision) return;
      mountFor(sessionId, anchor);
      return preview.open(ref, anchor, options);
    },
    openPanel: (sessionId, spec) => {
      if (!active(sessionId)) return;
      mountFor(sessionId, spec.element);
      return preview.openPanel(spec);
    },
    panelOpen: (sessionId, key) => (mountedChild?.sessionId ?? currentSession()) === sessionId && preview.panelOpen(key),
    fileMenu: preview.menu, openVisualization, defaultAppAllowed: preview.defaultAppAllowed,
    reveal: preview.reveal, openDefault: preview.openDefault,
    tabsOf: id => browser?.unify.tabsOf(id) ?? tabsBeforeOpen(id),
    browserStatus: id => ({ window: windows.has(id), operating: windows.operating(id), control: controlStore.get(id), hasHumanTab: holderStore.anyHuman(id) }),
    isBrowserOpen: id => Boolean(browser?.chrome.isOpen() && (!id || browser.chrome.sessionId === id)),
    browserWindowIds: windows.ids,
    refreshBrowserProfile: () => browser?.profile?.refresh(),
    close: (...args) => preview.close(...args),
    layout: preview.layout, osChanged: preview.osChanged, gitChanged: () => git?.changed(),
    capabilitiesChanged() {
      const caps = getCapabilities(currentSession());
      configureIsolatedOrigin(isolatedOriginOf(ownCapabilities()));
      browser?.unify.capsChanged(caps);
    },
    conversationsChanged: () => browser?.unify.conversationsChanged(),
    browserReconnected(hostId) { windowRelay(hostId)?.reconnected(); },
    browserDisconnected(hostId) {
      windowRelay(hostId)?.disconnected();
      if (browser?.chrome.hostId === hostId) browser.chrome.close();
      for (const [id, host] of browserHosts) if (host === hostId) clearPreviousBrowser(id, null);
    },
    reconnected() { connected = true; browser?.chrome.reconnected(); browser?.unify.chromeRelay?.reconnected(); },
    refreshPreviewConfirmation: () => refreshPreviewConfirmation(),
    environmentChanged(env) { environment = env; browser?.unify.envChanged(env); },
    disconnected() {
      connected = false;
      browser?.unify.chromeRelay?.disconnected();
      revision++;
      early.clear();
      deviceOperating.clear();
      windows.clear();
      controlStore.clear();
      holderStore.clear();
    },
    sessionChanged(id) {
      if (sessionId === id) return;
      sessionId = id;
      previewSession.sessionChanged();
      revision++;
      if (parentBrowser !== id) parentBrowser = null;
      memoryQuiet++;
      try {
        preview.sessionChanged(id);
        git?.reset();
        browser?.chrome.reset();
      } finally { memoryQuiet--; }
      browser?.unify.sessionChanged(id);
      void restorePanel(id).catch(fail);
    },
    dispose() {
      if (signal.aborted) return;
      lifetime.abort();
      previewSession.dispose();
      early.clear();
      child?.dispose(false);
      browser?.dispose();
      preview.dispose();
      removeLinkMenu();
      resetPreviewConfirmation?.();
    },
  };

  function tabsBeforeOpen(id) {
    const tabs = new Map();
    for (const event of early.values()) {
      if (event.type !== 'tab:info' || event.sessionId !== id) continue;
      if (event.reset) for (const tab of event.tabs ?? []) tabs.set(tab.targetId, tab);
      else if (event.removed) tabs.delete(event.targetId);
      else tabs.set(event.targetId, event);
    }
    if (tabs.size === 0 && windows.has(id)) return [{ targetId: 'window' }];
    return [...tabs.values()];
  }
}
