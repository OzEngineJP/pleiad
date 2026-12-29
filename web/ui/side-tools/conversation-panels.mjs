import { remoteBridge } from '../../shell-bridge.mjs';
import { isManagedContext, setupBrowserEntry } from '../../header-entries.mjs';
import { setSettingsTraceLabels } from '../../settings-trace.mjs';
import { backendLogo } from '../../side.mjs';
import { mountConversationSideTools, createRoot, mountContextChanges, mountContextAmount, mountContextPlace, mountContextInstructions, createImageLightbox, mountCompactionControls, mountBrowserEntry, mountLinkStatus, mountPanelHandoff } from '../../generated/react.mjs';
import { notify } from '../../file-actions.mjs';
import { chatRefOf, commentEntryOf, findChatItem, inReplyOf } from '../../chat-ref.mjs';
import { t } from '../../i18n.mjs';
import { announce } from '../../message-actions.mjs';
import { fileDownloadUrl } from '../../file-reference.mjs';
import { hostMediaTarget, resolveHostMediaSrc } from '../../host-media.mjs';
import { askText } from '../../worktree-ui.mjs';
import { randomId, el } from '../../dom.mjs';
import { createConversationSheet, conversationMenuItems, menuMeter, contextMetrics } from '../../conversation-usage.mjs';
import { chromeAgentName as resolveChromeAgentName, routeBrowserEvent, visiblePanelSession } from './browser-windows.mjs';
import { createPanelFrame } from '../data/frame-presentation.mjs';
import { setShownOnChange } from '../shown-state.mjs';
import { hostIdOf, hostOrOwnOrNull, isOtherHost, isOwnHost, matchesPanelHost, ownHostIdOrNull } from '../../host-ref.mjs';
import { previewWindowAvailable } from '../../panel-windows.mjs';

export function createConversationPanels(dependencies) {
  const {
    sessionStore, refreshWorktree, state, loadTaskCards, labelOf, activeBackendId, requestHost, $,
    attachHostFiles, useGitText, jumpToConversation, showMenu, runtime, repository, draftReview,
    claudeAccounts, openConversation, handoffWaiting, refreshTaskChromeWindows, updateHeaderEntry,
    contextMenu, narrowView, reserveSettings, applyCwd, worktreeLineMode, thread,
    transport, hostStartup, syncAttachButton, renderAttached, conversationContext, canCompactHere,
    requestCompaction, cancelScheduledCompaction, historyActions, renderSessions,
    capsOf
  } = dependencies;
  let modalRightPane, showImageLightbox, contextInfoRequest,
    worktreeOps;
  const frame = createPanelFrame(document, thread);

  // 作業中に設定を変えた跡の行（web/settings-trace.mjs）の値の表示名。届くのは id なので、今の会話の一覧から引く（無ければ id のまま）
  setSettingsTraceLabels({
    backend: (id) => labelOf(id),
    model: (id) => state.models[id]?.label ?? id,
    mode: (id) => state.modes[id]?.label ?? id,
    logo: (id) => backendLogo(id, ''),
  });
  let modalEntry = null, browserEntry = null;
  const chromeLinks = new Map();
  const disconnected = new Set();
  const paintBrowserEntries = () => { browserEntry?.paint(); modalEntry?.paint(); };
  const visibleSession = () => visiblePanelSession(state, dependencies.channelsUi);
  // 会話を指定しないパネル操作は、いま見ている面の接続先で判定する。
  const hostOfSession = id => {
    const channels = dependencies.channelsUi;
    if (channels?.tab === 'channels' && (!id || id === channels.panelSession?.())) return channels.currentHostId();
    return (id ? dependencies.hostOfSession?.(id) : dependencies.currentHostId?.()) ?? null;
  };
  // 右パネルのファイルを「会話で使う」の入れ先。origin はファイルを開いた面の会話とコメントの束。
  // Channels では開いた時のスレッドの返信欄、Chats ではその会話を開いている間の入力欄。入れる所が無ければ null（操作を出さない）
  const inputFor = origin => {
    const channels = dependencies.channelsUi;
    if (channels?.tab === 'channels') return channels.threadInput?.(origin) ?? null;
    if ((origin?.sessionId ?? null) !== (state.current ?? null)) return null;
    return files => { if (!attachHostFiles(files)) return false; $('prompt').focus(); return true; };
  };
  const capabilitiesForHost = host => hostStartup?.capabilitiesFor?.(host) ?? (host && !isOwnHost(host) ? null : runtime.hostCaps);
  const chromeAvailable = id => {
    const host = hostOfSession(id);
    return Boolean(host && !disconnected.has(host) && capabilitiesForHost(host)?.chromeWindow);
  };
  const hasBrowser = id => chromeAvailable(id) && (chromeLinks.get(hostOfSession(id)) === 'connected' || chromeWindows.has(id) || handoffWaiting(id));
  const away = id => isOtherHost(hostOfSession(id)) || Boolean(remoteBridge(window));
  const panels = mountConversationSideTools({
    createRoot, mountLinkStatus, request: requestHost,
    currentSession: () => state.current,
    visibleSession,
    workingDirectory: id => (id && id !== state.current ? dependencies.conversationRows.find(id)?.cwd : null) ?? state.cwd,
    getContext: anchor => dependencies.channelsUi.contextForPanel(anchor) ?? workContext(anchor ?? (inWorkModal() ? $('workBody') : null))
      ?? { sessionId: state.current, at: anchor?.closest('.m')?.dataset.at },
    useFile: (file, id, element, origin = { sessionId: id }) => {
      if (inWorkModal(element) || dependencies.dialogPanelId === id) return dependencies.workComposer?.insert({ files: [file] });
      return inputFor(origin)?.([file]) ?? false;
    },
    useText: (text, id) => dependencies.dialogPanelId === id ? dependencies.workComposer?.insert({ text }) : useGitText(text),
    jump: jumpToConversation, showMenu, notify,
    hostOfSession,
    getCapabilities: id => {
      return capabilitiesForHost(hostOrOwnOrNull(hostOfSession(id)));
    },
    capabilitiesForHost,
    fetchForSession: dependencies.fetchForSession,
    onLayout: () => { requestAnimationFrame(dependencies.relayoutBranchesStill); paintBrowserEntries(); },
    onMotion: (progress, phase, pixels) => browserEntry?.motion?.(progress, phase, pixels),
    osActions: () => runtime.osActions === true,
    canUse: (element, origin) => {
      if (inWorkModal(element)) {
        const shown = workContext(element ?? $('workBody'))?.sessionId ?? state.current;
        return Boolean(dependencies.workComposer?.visible) && (origin?.sessionId ?? null) === (shown ?? null);
      }
      if (origin?.sessionId && dependencies.dialogPanelId === origin.sessionId) return undefined;
      return inputFor(origin) ? undefined : false;
    },
    worktrees: {
      ask: (row, at) => worktreeOps.ask(row, at), unask: sent => worktreeOps.unask(sent),
      restore: (row, ref, id) => worktreeOps.restore(row, ref, id),
    },
    gitOptions: {
      canOpen: () => Boolean(state.current && repository.git),
      onState: (git, { foreign }) => {
        if (!foreign) repository.receiveGit(git);
      },
    },
    contextOptions: {
      mountChanges: mountContextChanges, mountAmount: mountContextAmount, mountPlace: mountContextPlace, mountInstructions: mountContextInstructions,
      session: () => dependencies.conversationRows.current(),
      info: () => state.contextInfoId === state.current ? state.contextInfo : null,
      refreshInfo: force => refreshContextInfo({ force }), openSettings: openContextPage, labelOf,
      isRunning: () => Boolean(state.current && dependencies.isRunningHere()),
      askReview: draftReview, openAccount: options => claudeAccounts.open(options),
      remoteHost: remoteContextHost, openRemote: openRemoteSettings,
      host: () => hostOrOwnOrNull(dependencies.currentHostId?.()),
    },
    previewConfirmation: { getPrefs: () => state.prefs, openSettings: () => dependencies.settingsConnection.openPreviewSettings() },
    browserOptions: {
      banner: $('chromeBanner'),
      chrome: {
        canOperateHere: id => away(id) && panelControl(id).state === 'paused' && panelControl(id).by === 'pc',
        menuItems: id => away(id) && panelControl(id).state !== 'paused'
          ? [{ label: t('chromeControl.takeOverPc'), onClick: () => sideTools.browser.takeOver({ sessionId: id }).catch(reportPanelError) }] : [],
        openConversation: async id => { await openConversation(id); if (modalPaneTarget() === id) modalRightPane.open(); },
      },
      unify: {
        agentName: chromeAgentName, conversations: () => dependencies.chromeWindowRows, waiting: handoffWaiting,
        onTabsChange: paintBrowserEntries, focusEntry: () => $('browserEntry')?.focus({ preventScroll: true }),
      },
      profile: {
        getPrefs: () => state.prefs,
        showMenu: (x, y, items, title, options) => {
          const box = frame.browserMenuBounds();
          showMenu(box ? box.left : x, box ? box.bottom + 4 : y, items, title, options);
        },
        openSettings: () => dependencies.settingsConnection.openSettings('access', ['browser', 'profile'], { hostId: hostOfSession() }),
      },
    },
    onBrowserState: event => {
      paintBrowserEntries();
      if (['chromeControl', 'chromeWindow', 'chromeProfile'].includes(event.type)) refreshTaskChromeWindows();
    },
    onPanelChange: paintBrowserEntries,
    onBrowserDestination: () => { void refreshTaskChromeWindows(); },
    commentScopes,
  });
  const sideTools = panels.operations;
  const chromeWindows = {
    has: id => panels.browserStatus(id).window,
    operating: id => panels.browserStatus(id).operating,
  };
  const panelControl = id => panels.browserStatus(id).control;
  const reportPanelError = error => notify(error?.message || t('tabs:address.failed'));
  const filePreview = {
    open: panels.openFile, menu: panels.fileMenu, close: panels.close, layout: panels.layout,
    defaultAppAllowed: panels.defaultAppAllowed, reveal: panels.reveal, openDefault: panels.openDefault,
    mounted: () => inWorkModal() ? $('workDialog') : null,
    openPanel: spec => panels.openPanel(state.current, spec),
    panelOpen: key => panels.panelOpen(state.current, key),
  };
  function updatePanelEnvironment(theme) {
    const environment = { theme };
    panels.environmentChanged(environment);
    void sideTools.browser.environment(environment).catch(() => {});
  }
  function inWorkModal(element) {
    return element ? Boolean(element.closest?.('#workDialog')) : $('filePreview')?.parentElement?.id === 'workSplit';
  }
  function workContext(anchor) {
    const sessionId = anchor?.closest?.('#workBody')?.dataset.sessionId;
    return sessionId ? { sessionId, at: anchor.closest('.m')?.dataset.at, modal: modalPaneTarget() === sessionId } : null;
  }
  /**
   * コメントの束（CommentTray）が今見えている会話 → その束の scope（chatHost と同じ決まり）。
   * 右パネル・作業のダイアログの右の欄・プレビューの窓のページが、どの束へコメントを入れるかに使う。
   * メインの会話は会話の ID、作業のダイアログの子は子の会話の ID、開いているスレッドは bot の会話 → thread:<channelId>/<threadId>
   */
  function commentScopes() {
    const scopes = {};
    if (state.current) scopes[state.current] = state.current;
    const child = $('workDialog')?.open ? $('workBody')?.dataset.sessionId : null;
    if (child) scopes[child] = child;
    const channels = dependencies.channelsUi;
    const thread = channels?.tab === 'channels' && $('chThread') ? channels.contextForPanel?.($('chThread')) : null;
    if (thread?.sessionId && thread.commentScope) scopes[thread.sessionId] = thread.commentScope;
    return scopes;
  }
  const rightPane = {
    isOpen: () => panels.isBrowserOpen(), close: panels.closeBrowser,
    open(anchor) {
      refreshTaskChromeWindows({ opening: true });
      void panels.openBrowser(visibleSession(), anchor).catch(reportPanelError);
    },
  };
  let disposeDialogPanels;
  function syncDialogPanels(id) {
    if (dependencies.dialogPanelId === id) return;
    disposeDialogPanels?.(!id);
    dependencies.dialogPanelId = id;
    disposeDialogPanels = id ? panels.mountChild({ sessionId: id, dialog: $('workDialog'), slot: $('workSplit') }) : undefined;
  }
  function closeModalPane() { syncDialogPanels(null); }

  function modalPaneTarget() {
    const { paneKind, sessionId } = $('workBody')?.dataset ?? {};
    return $('workDialog')?.open && paneKind ? sessionId || null : null;
  }

  /**
   * 押された要素が出ている会話。コメントの束（CommentTray）はメインの会話・子の会話・チャンネルのスレッドの入力欄の上にある。
   * commentScope はその束の scope（束の無い所、たとえばフィードでは null）
   */
  function chatHost(origin) {
    const child = workContext(origin);
    const channel = dependencies.channelsUi.contextForPanel(origin);
    const sessionId = channel?.sessionId ?? child?.sessionId ?? state.current;
    const main = !child && !channel && sessionId === state.current;
    const commentScope = channel ? channel.commentScope ?? null : child ? child.sessionId : main ? state.current : null;
    return { child, channel, sessionId, commentScope, comments: Boolean(commentScope) };
  }

  /**
   * 会話の中の画像以外のもの（本文のコードの塊・Mermaid・提示の文書・HTML・可視化）を、画像と同じモーダルのプレビューで開く。
   * ホバーの 💬 などが 'pleiad-chat-preview' で頼む（web/ui/history/PresentCard.tsx・CodeCopy.tsx・MermaidDiagram.tsx）。
   * what は image・code・mermaid・doc・html・visual（web/chat-ref.mjs）、tool は開いたときに選ぶ道具（コメントの入口は 'comment'）
   */
  function openChatItem({ what, text = '', content, bundle, hostId, caption, tool, image }, origin) {
    if (what === 'image') {
      // 提示のカードの 💬 は画像の参照を載せる。画像そのものから頼まれたときは origin が画像
      const img = image ?? (origin?.tagName === 'IMG' ? origin : null);
      if (img) openLightbox(img.src, img.alt, img.dataset.filePath, img, null, { tool });
      return;
    }
    const host = chatHost(origin);
    const { ref, id } = chatRefOf(origin, what);
    const item = what === 'visual' ? { kind: 'visual', content, bundle, hostId }
      : { kind: { doc: 'md', code: 'code', mermaid: 'mermaid', html: 'html' }[what], text };
    showImageLightbox({
      caption, origin, scope: host.commentScope ?? '', comments: host.comments, id, chatRef: ref, item, initialTool: tool,
      openPreview: () => {}, defaultAppAllowed: () => Promise.resolve(false),
    });
  }

  /** scope: 呼び手が知っている画像のホスト（チャンネルの面など。web/channels/index.mjs の openImage）と comments・commentScope の上書き。comments: コメントの道具を出すか（束のある会話だけ） */
  function openLightbox(src, caption, path, origin, scope = null, { tool, commentScope } = {}) {
    const target = { path, element: origin ?? null };
    const { sessionId, channel, commentScope: hostScope } = chatHost(origin);
    const previewScope = scope?.commentScope ?? commentScope ?? hostScope;
    // パスの無い画像は「どの返事の何番目か」で指すので、会話の返事の中のものだけ（入力欄の添付・自分の発言の画像には出さない）
    const comments = scope?.comments !== false && Boolean(previewScope) && (!!path || inReplyOf(origin));
    // パスの無い画像は、どの発言の何番目かで指す（コメントの鍵と AI への文の言葉）
    const pathless = path ? null : chatRefOf(origin, 'image');
    // ほかのホストの会話の画像は、そのホストの口から読む・保存する（web/host-media.mjs）。
    // 描いた <img> が blob の URL を持つときは、元の URL（data-host-src）から読み直す
    const media = { hostId: origin?.dataset?.mediaHost ?? scope?.hostId ?? channel?.hostId ?? null, sessionId };
    const source = origin?.dataset?.hostSrc ?? src;
    // 書き込みが無いときの保存は元の画像のまま（download）。書き込みがあるときだけプレビューが PNG に描き直す。
    // scope は書き込みの下書きの置き場。ほかのホストの画像は、読み込んだ blob（shown）がそのまま元の画像になる
    const absolute = path && /^(?:[a-z]:[\\/]|\/)/i.test(path);
    const downloadOf = shown => {
      if (/^(?:blob:|data:image\/)/.test(shown)) return shown;
      return absolute && !hostMediaTarget(source, media) ? fileDownloadUrl(path, sessionId) : undefined;
    };
    // OS の操作は、画像のホストの PC の画面だけ（ほかのホストの会話では断られる）
    const osActions = path && runtime.osActions === true && !isOtherHost(media.hostId ?? hostOfSession(sessionId));
    const show = shown => showImageLightbox({
      src: shown, caption, path, origin, scope: previewScope ?? "", comments, download: downloadOf(shown),
      id: pathless?.id, chatRef: pathless?.ref, initialTool: tool,
      openPreview: () => panels.openFile({ path, line: null }, origin, { panel: true }),
      defaultAppAllowed: () => filePreview.defaultAppAllowed(target),
      reveal: osActions ? () => filePreview.reveal(target) : undefined,
      openDefault: osActions ? () => filePreview.openDefault(target) : undefined,
    });
    const present = () => {
      if (!hostMediaTarget(source, media)) return show(src);
      resolveHostMediaSrc(source, media).then(show, () => notify(t('chat.attach.imageFailed')));
    };
    // PC 版で窓を開けるときは、パスのある画像のクリックをプレビューの窓で開く（窓が断ったら今までのモーダルへ戻す）。
    // コメントの入口（tool: 'comment'）とパスの無い画像は、中身が会話の DOM にあるので今までどおりモーダル
    if (path && sessionId && !tool && scope?.comments !== false && previewWindowAvailable()) {
      void Promise.resolve(panels.openFile({ path, line: null }, origin, { windowOnly: true, sessionId, commentScope: previewScope ?? undefined }))
        .then(opened => { if (opened !== true) present(); }, present);
      return;
    }
    present();
  }

  // タイトル行の入口と、共通読み込みの会話に残る一行。
  // 出所はどちらも sessionContext の記録で、ターンの開始に届く contextUsage で更新する。

  /**
   * 設定のプラグインのページを開く。引数はフォルダー（文字列）か { page, folder }。
   * page は instructions（既定）・skills・mcp・hooks。folder があれば、そのフォルダーの範囲で開く（無ければ帯の初めの範囲＝この PC）。
   * 行き先の道筋は [folder, 絶対パスの符号化]（web/ui/frame/AppFrame.tsx が帯の範囲に読む）
   */
  function openContextPage(target) {
    // ほかの PC の会話: 設定の窓はこの PC の設定なので、向こうのフォルダーで開かない（この PC に知らないフォルダーの設定ができる）。
    // その PC の画面を開く口（設定 › リモート接続 › ほかの PC の「開く」）へ案内する
    if (remoteContextHost()) return openRemoteSettings();
    const { page = 'instructions', folder = null } = typeof target === 'string' || target === null || target === undefined ? { folder: target } : target;
    return dependencies.settingsConnection.openSettings('plugins', [page, ...(folder ? ['folder', encodeURIComponent(folder)] : [])]);
  }
  /** 開いている会話がほかの PC のものなら、その PC の名前（分からなければ「ほかの PC」）。手元の会話は null */
  function remoteContextHost() {
    const hostId = hostOrOwnOrNull(dependencies.currentHostId?.());
    if (!hostId || isOwnHost(hostId)) return null;
    return hostStartup?.capabilitiesFor?.(hostId)?.hostName || t('sessionContext.remote.otherPc');
  }
  function openRemoteSettings() { return dependencies.settingsConnection.openSettings('remote', ['hosts']); }

  /** 頭の行の右の欄のボタンと「…」の点を描き直す。会話が替わったとき・読み込み記録が届いたとき */
  function paintHeaderEntries() {
    panels.sessionChanged(state.current); paintBrowserEntries();   // 会話が替わった
    paintMoreEntry();
  }

  /** 「…」の右上の変更ありの点。700px 以下の「…」のメニューにあるプラグイン・git の状態を見る。 */
  function paintMoreEntry() {
    // ToDo の未確認の変更（AI が変えた項目）も、狭い画面では ⋮ の点で知らせる（web/session-todo.mjs）
    const changed = narrowView.matches && !!state.current && (!!state.contextInfo?.changed?.differs || (repository.git?.dirty ?? 0) > 0 || dependencies.sessionTodo.hasUnseen());
    // 「…」は一覧に載っている会話だけ（脇の行の「…」と同じメニュー）。700px 以下は新しい会話でも出す。通話の入口が ⋮ だけのため（2026-12-09）
    // ほかのホストの会話は、700px を超える幅では脇の同じ行のメニューを開く（web/history/title.mjs）ので、脇の行があるかで決める
    const host = dependencies.conversationRows.hostOf(state.current);
    const listed = Boolean(host ? dependencies.otherRows?.find(host, state.current) : dependencies.conversationRows.current());
    updateHeaderEntry('more', { hidden: !listed && !narrowView.matches, changed });
  }

  async function refreshContextInfo({ force = false } = {}) {
    const id = state.current;
    if (!id) {
      state.contextInfo = null;
      state.contextInfoId = null;
    } else if (!dependencies.runtime?.conversationOnly && (force || state.contextInfoId !== id)) {
      const request = ++contextInfoRequest;
      const pending = { ...(state.contextInfoId === id ? state.contextInfo : null), pending: true, error: false };
      state.contextInfo = pending;
      state.contextInfoId = id;
      paintHeaderEntries();
      panels.refreshContext();
      try {
        const info = await sideTools.context.load({ sessionId: id });
        if (state.current !== id || contextInfoRequest !== request) return state.contextInfo;
        // 取得中に届いたターンの報告は新しい。付随情報だけ応答から補う。
        const live = state.contextInfo;
        state.contextInfo = !live?.report || live.report === pending.report ? info ?? {} : { ...live, ...info, pending: false, error: false,
          report: live.report, owners: live.owners, pinned: live.pinned, changed: live.changed, plyParts: live.plyParts ?? info?.plyParts };
      } catch {
        if (state.current !== id || contextInfoRequest !== request) return state.contextInfo;
        state.contextInfo = { ...state.contextInfo, pending: false, error: true };
      }
    } else return state.contextInfo;
    paintHeaderEntries();
    panels.refreshContext();
    return state.contextInfo;
  }

  /** worktree を作り、次のターンの作業場所に予約する（下書きなら作業場所をそれにする） */
  function startWorktree() {
    return splitConversationWorktree({ state, panels, reserveSettings, applyCwd, refreshWorktree, $ });
  }

  /** 元の場所へ戻す（次のターンから）。origin を言わなければ、今の worktree の元 */
  async function backFromWorktree(origin = repository.worktree?.current?.origin) {
    if (!origin) return;
    try { await applyCwd(origin); $('settingsError').textContent = ''; }
    catch (e) { $('settingsError').textContent = e.message; }
    refreshWorktree().catch(() => {});
  }

  function paintWorktreeLines() {
    for (const row of frame.worktreeLines()) if (row.worktreeNote) row.projectWorktree?.(worktreeLineMode(row.worktreeNote));
  }

  function chromeAgentName(id) {
    // 一覧に無い会話（子・別の PC の子・件数の上限の外）の名前を、今の会話のエージェントで代用しない。分からなければ空（呼ぶ側が辞書の既定名にする）。
    // エージェントの一覧がまだ届いていなければ、id（claude など）を字にしない
    return resolveChromeAgentName(id, { currentId: state.current, sessions: state.sessions, backends: state.backends, activeBackendId });
  }

  function openCompactionSheet() {
    const sessionId = state.current;
    const sheet = createConversationSheet(t('compaction.short'), $('sessionMore'));
    const controls = mountCompactionControls(sheet.body);
    let saving = false, failure = '';
    const paint = () => {
      const info = conversationContext();
      if (state.current !== sessionId) { sheet.dismiss(); return; }
      controls.paint({
        info, available: canCompactHere(), phase: state.compactionPhase?.phase, saving, failure,
        compact: () => { sheet.dismiss(); requestCompaction(); },
        cancel: () => { sheet.dismiss(); cancelScheduledCompaction(); },
        setOff: async off => {
          if (saving) return;
          saving = true; failure = ''; paint();
          try {
            const saved = await historyActions.setAutoCompactionOff(sessionId, off);
            // 行がまだ読めていなくても、保存は済んでいる（失敗と言わない）
            if (info.session) info.session.autoCompactionOff = saved.off;
            renderSessions();
          } catch (e) { failure = t('compaction.settingFailed', { error: e.message }); }
          finally {
            saving = false;
            if (sheet.dialog.open) { paint(); frame.focusCompactionToggle(sheet.body); }
          }
        },
      });
    };
    document.addEventListener('pleiad-context-usage', paint);
    sheet.dialog.addEventListener('close', () => {
      document.removeEventListener('pleiad-context-usage', paint);
      controls.dispose();
    }, { once: true });
    paint(); sheet.open();
  }

  /** s が無い（一覧に載る前の新しい会話。700px 以下だけ開く）ときは、会話に依らない項目（通話・ブラウザー・使用量）だけ */
  function openConversationMenu(s, r) {
    const used = dependencies.headerUsage.currentPercent();
    const supported = Boolean(s && capsOf(s.backend).compact);
    // 700px 以下は頭の行に題・検索・右の欄の入口が無い。題（押すと変えられる。✦ も）をメニューの頭に、検索を先頭に置く
    const phone = dependencies.narrowView?.matches;
    // 通話: 700px 以下は頭の通話ボタンが隠れ、入力欄にも無い（2026-12-09）。ボタンが出るとき（web/voice の menuItem が返すとき）だけ、同じ名前と動きの項目にする
    const call = phone ? dependencies.callEntry?.() ?? null : null;
    const items = conversationMenuItems({
      phone: Boolean(phone),
      search: phone && Boolean(s) && { label: t('nav.toc.search'), onClick: () => dependencies.toc?.open($('sessionMore')) },
      todo: Boolean(state.current) && dependencies.sessionTodo.sessionId() === state.current && { label: dependencies.sessionTodo.label(), hint: dependencies.sessionTodo.hasUnseen() ? () => el('span', 'hint todo-menu-dot') : null, onClick: () => dependencies.sessionTodo.open() },
      call,
      plugins: Boolean(state.current) && { label: t('session.context.label'), onClick: () => panels.openContext($('sessionMore')).catch(reportPanelError) },
      git: Boolean(state.current && repository.git) && { label: repository.git.dirty > 0 ? t('git.entryChanged') : t('git.entry'), onClick: () => panels.openGit(state.current, $('sessionMore')).catch(reportPanelError) },
      browser: browserEntry?.available() && { label: hasBrowser(state.current) ? t('browser.unifiedEntryLabel') : (rightPane.isOpen() ? t('tabs:address.closePanel') : t('tabs:address.openPagePanel')), onClick: () => browserEntry.toggle($('sessionMore')) },
      // 使用量は手元の PC のもの。ほかのホストの会話では帯の札と同じく出さない（web/header-usage.mjs の hidden）
      usage: !dependencies.headerUsage.hidden?.() && { label: t('usage.header.title'), hint: used == null ? null : () => menuMeter(used), onClick: () => dependencies.headerUsage.open($('sessionMore')) },
      compact: Boolean(s) && { label: t('compaction.short'), disabled: !supported,
        note: supported ? '' : t('compaction.agentManaged', { agent: labelOf(s.backend) }),
        hint: contextMetrics(conversationContext()).percent == null ? null : () => menuMeter(contextMetrics(conversationContext()).percent), onClick: openCompactionSheet },
      // 作業場所の面にコピーが無いため、この入口を残す。
      copy: Boolean(s) && { label: t('session.menu.copyCwd'), onClick: () => dependencies.copy(s.cwd, t('session.menu.cwdCopied'), t('session.menu.cwdCopyFailed')) },
    });
    showMenu(r.right, r.bottom + 4, items, phone && s ? dependencies.menuTitle?.() ?? null : null, { alignRight: true });
  }

  function browserEvent(ev, hostId) {
    return routeBrowserEvent(ev, event => panels.onEvent(event, hostId));
  }

  function worktreeEvent(ev, sourceHost) {
    // worktree が増えた・消えた。開いている右パネルの「残っている worktree」を取り直す
    // 委譲の子の worktree が片付くと、カードの「未取り込み」の印が変わる（worktree.live）
    if (ev.type === 'worktreesChanged') {
      if (matchesPanelHost(sourceHost, hostOfSession())) panels.gitChanged();
      // 一覧・委譲カードのキャッシュは手元のもの。ほかのホストの合図では触らない。
      if (sourceHost && !isOwnHost(sourceHost)) return true;
      sessionStore.invalidateWorktrees();
      sessionStore.invalidateTaskTrees();
      refreshWorktree().catch(() => {});
      if (state.current) void loadTaskCards(state.current);
      return true;
    }
    return false;
  }

  function browserHostChanged(hostId, status, offline = false) {
    if (status) chromeLinks.set(hostId, status);
    else chromeLinks.delete(hostId);
    if (offline) {
      disconnected.add(hostId);
      panels.browserDisconnected(hostId);
    } else if (disconnected.delete(hostId)) panels.browserReconnected(hostId);
    paintBrowserEntries();
  }

  function chromeConnectionEvent(ev) {
    // エージェントのブラウザー（PC の Chrome）への接続の状態。ホストの画面だけに届く（設定 › ブラウザー）
    if (ev.type === 'chromeBrowser') { browserHostChanged(ownHostIdOrNull(), ev.state); return true; }
    return false;
  }

  function contextEvent(ev) {
    switch (ev.type) {
      // 開始時と指示・Skills が変わっていた、またはコンテキストの設定が変わったので、送信時に自動で読み込み直した（core/server.mjs の runTurn）
      case 'contextRefreshed': {
        // 会話には行を出さない（タイトル行のプラグインの「変更あり」の点が消える）。
        // 新しい記録はこの直後の contextUsage で届く。ここでは「変更あり」の印だけ先に消す
        if (state.contextInfo && state.contextInfoId === ev.sessionId) {
          state.contextInfo = { ...state.contextInfo, changed: { differs: false, paths: [], files: [] } };
          paintHeaderEntries();
          panels.refreshContext();
        }
        return;
      }

      // ターンの開始（と MCP の接続後）に届く、この会話が読み込んだものの記録
      case 'contextUsage': {
        // 開始時刻・外した MCP などは sessionContext の戻りにしか無いので、同じ会話なら前の値を引き継ぐ
        const id = state.current ?? state.contextInfoId;
        const prev = state.contextInfoId === id ? state.contextInfo : null;
        state.contextInfo = { ...prev, pending: false, error: false, report: ev.report, owners: ev.report?.owners, pinned: isManagedContext(ev.report), changed: { differs: false, paths: [], files: [] },
          plyParts: ev.plyParts ?? prev?.plyParts ?? null };
        state.contextInfoId = id;
        paintHeaderEntries();
        panels.refreshContext();
        return;
      }
    }
  }

  function bindBrowserEntries() {
    const phoneEntryView = matchMedia("(max-width:600px)");
    browserEntry = setupBrowserEntry({ button: $('browserEntry'),
      present: patch => updateHeaderEntry('browser', patch),
      mountHandoff: mountPanelHandoff,
      chrome: () => rightPane, windows: chromeWindows, pagesOnly: () => !hasBrowser(state.current), getSessionId: () => state.current ?? null, getAgentName: () => labelOf(activeBackendId()),
      getChromeState: id => panelControl(id).state,
      humanHeld: id => panels.browserStatus(id).hasHumanTab,
      waiting: handoffWaiting, announce,
      chromeAvailable,
      // スマホは窓のアイコンでなくタブの数の四角（承認済み 2026-11-08）。押すと人の操作中・最後に見たタブを全画面で開く（数が 0 でもファイル・フォルダー・git の入口として出す）
      mobile: () => phoneEntryView.matches,
      tabs: panels.tabsOf,
      openEntry: () => rightPane.open(),
      panelClose: frame.browserCloseButton,
      blocked: () => frame.browserShortcutBlocked() });
    phoneEntryView.addEventListener('change', () => { browserEntry?.paint(); modalEntry?.paint(); });
    // 作業のダイアログの見出しの「パネルを開く」（主の #browserEntry と同じ部品の 2 つ目。見る先は選んでいる子の会話）。
    // 子の会話（task）は子のタブ、サブエージェント（subagent）は親のタブ。委譲先ホストの子は欄を持たないので隠れる（sessionId が無い）
    modalRightPane = {
      isOpen: () => Boolean(dependencies.dialogPanelId) && panels.isBrowserOpen(dependencies.dialogPanelId),
      close: panels.closeBrowser,
      open: anchor => panels.openBrowser(dependencies.dialogPanelId, anchor).catch(reportPanelError).finally(paintBrowserEntries),
    };
    const workMore = $('workMore');
    {
      const button = $('workBrowserEntry');
      const entry = setupBrowserEntry({ button, present: mountBrowserEntry(button), bindClick: true,
        mountHandoff: mountPanelHandoff,
        chrome: () => modalRightPane, windows: chromeWindows, pagesOnly: () => !hasBrowser(modalPaneTarget()), getSessionId: modalPaneTarget,
        getChromeState: id => panelControl(id).state,
        humanHeld: id => panels.browserStatus(id).hasHumanTab,
        waiting: handoffWaiting,
        chromeAvailable,
        mobile: () => phoneEntryView.matches,
        tabs: panels.tabsOf,
        openEntry: () => modalRightPane.open(),
        panelClose: () => filePreview.mounted() === $('workDialog') ? frame.browserCloseButton() : null,
        // 近道（Ctrl+Shift+B）は最前面の面に効かせる: 作業のダイアログだけが開いている間はこちら、主の側は dialog[open] で止まる
        blocked: () => frame.browserShortcutBlocked($('workDialog')) });
      // 「…」は主と同じく 700px 以下で、隠れたパネルの入口を持つ
      modalEntry = entry && { ...entry, paint() {
        entry.paint();
        // paint は何度も呼ばれる。出入りが変わるときだけ動かす（出ているものを出し直して、毎回ちらつかせない）
        void setShownOnChange(workMore, Boolean(entry.available()), { kind: 'fast' });
      } };
      workMore.onclick = () => {
        if (contextMenu.isOpenFor(workMore)) return contextMenu.close(true);
        const id = modalPaneTarget(); if (!id) return;
        const r = workMore.getBoundingClientRect();
        showMenu(r.right, r.bottom + 4, [{
          label: hasBrowser(id) ? t('browser.unifiedEntryLabel') : (modalRightPane.isOpen() ? t('tabs:address.closePanel') : t('tabs:address.openPagePanel')),
          onClick: () => entry.toggle(workMore) }], null, { alignRight: true });
      };
      const watch = new MutationObserver(() => {
        syncDialogPanels(modalPaneTarget());
        modalEntry?.paint();
      });
      watch.observe($('workBody'), { attributes: true, attributeFilter: ['data-session-id', 'data-pane-kind'] });
      watch.observe($('workDialog'), { attributes: true, attributeFilter: ['open'] });
    }
    return { modalRightPane };
  }

  function bindImageLightbox() {
    /**
     * 画像を大きく見る。会話の present・生成画像・本文の画像も入力欄の添付も同じ。
     * 下端に所在（フルパスとコピー）と操作（右パネルで開く・エクスプローラーで表示・保存）を並べる。
     * パスが分からない画像（data URI だけ）は保存だけ。origin は会話の中の元の画像（発言の時刻で相対パスを解く）
     */
    showImageLightbox = createImageLightbox();
    document.addEventListener('pleiad-chat-preview', (event) => {
      if (event.detail && event.target instanceof Element) openChatItem(event.detail, event.target);
    });
    // コメントの束の行から、パスの無いものを開き直す: 元の要素（カード・コードの塊・図）が載せた入口（setCommentEntry）で開く。入口の無い画像は、画像そのものから、コメントの道具を選んで開く
    document.addEventListener('pleiad-chat-reopen', (event) => {
      const item = findChatItem(event.detail?.id);
      const open = commentEntryOf(item);
      if (open) open();
      else item?.dispatchEvent(new CustomEvent('pleiad-chat-preview', { bubbles: true, detail: { what: 'image', tool: 'comment' } }));
    });
  }

  function bindConversationContext() {
    /** 今のセッションの読み込み記録を取り直す。固定された会話ではサーバが今のファイルと突き合わせる */
    contextInfoRequest = 0;
    /** 右パネル「残っている worktree」の操作（web/worktree-ui.mjs の createLeftovers） */
    worktreeOps = {
      keep: sideTools.worktrees.keep,
      // 取り込みを頼む: 取り込む役（委譲の子なら依頼元、人が分けた会話ならその会話）へ依頼文を送る
      ask: async (row, at) => {
        if (!row.mergeSessionId) return null;
        const hostId = hostIdOf(at, 'worktree');
        const title = dependencies.conversationRows.find(row.mergeSessionId, hostId)?.title ?? '';
        const messageId = randomId();
        await sideTools.worktrees.ask(hostId, row.mergeSessionId, messageId, askText(row));
        return { title: title === '(no title)' ? '' : title, messageId, sessionId: row.mergeSessionId, hostId };
      },
      unask: (sent) => sideTools.worktrees.unask(sent.hostId, sent.sessionId, sent.messageId).then(() => true, () => false),
      archive: sideTools.worktrees.archive,
      restore: (row, ref, sessionId = state.current) => sideTools.worktrees.restore(sessionId, ref).then(() => true, () => false),
    };
  }

  function reconnectPanels() {
    // Chrome の窓の表はつなぎ直しで作り直す（サーバーは続けて今の分を送る）
    panels.disconnected();
    panels.reconnected();
    paintBrowserEntries();
    // OS の操作（エクスプローラー・ブラウザーで開く）を出してよいか。接続元を見てサーバーが答える（遠隔なら false）
    hostStartup.hostCapabilities((c) => {
      runtime.receiveCapabilities(c);
      dependencies.remoteSettings.setReviewMode(c?.reviewMode === true);
      dependencies.deviceSettings.receiveCapabilities(runtime.hostCaps);
      // エージェントのブラウザー（PC の Chrome）への接続の入口。使える環境なら今の状態を取る（設定 › ブラウザー）
      dependencies.browserSettings.receiveHost(c?.chromeBrowser ?? null, c?.platform);
      runtime.receiveHostScreen(c, remoteBridge(window));
      dependencies.remoteSettings.setHostScreen(runtime.osActions);
      // 可視化を隔離の originの localhost で描く。隔離のリスナーはループバックだけで待つので、LAN のブラウザーの画面では使わず srcdoc で描く
      // （端末のアプリは端末の中のプロキシの port が来る）
      panels.capabilitiesChanged();
      // ホストの caps が届いた（右の欄の部品はまだ読まれていないことがある）。スレッドの頭のブラウザーの入口が塗り直す
      document.dispatchEvent(new CustomEvent('pleiad-browser-availability'));
      panels.osChanged();
      syncAttachButton();
      renderAttached();
      paintBrowserEntries();
      panels.refreshBrowserProfile();
      if (c?.browserUnify) updatePanelEnvironment(document.documentElement.dataset.theme ?? 'auto');
      if (c?.browserUnify && runtime.osActions) sideTools.browser.status().then(status => {
        browserHostChanged(ownHostIdOrNull(), status?.state);
      }, () => {});
    }).catch(() => {});
  }

  function bindBrowserToggle() {
    document.addEventListener('pleiad-browser-toggle', event => {
      refreshTaskChromeWindows({ opening: true });
      void panels.toggleBrowser(event.detail?.sessionId, event.target).catch(reportPanelError);
    });
  }

  return {
    panels, reportPanelError, filePreview, rightPane, updatePanelEnvironment, syncDialogPanels,
    closeModalPane, modalPaneTarget, openLightbox, paintHeaderEntries, paintMoreEntry,
    refreshContextInfo, startWorktree, backFromWorktree, paintWorktreeLines, chromeAgentName,
    openConversationMenu, browserEntry: { toggle: anchor => browserEntry.toggle(anchor),
    paint: () => browserEntry?.paint() }, browserEvent, browserHostChanged, worktreeEvent, chromeConnectionEvent,
    contextEvent, bindBrowserEntries, bindImageLightbox, bindConversationContext, reconnectPanels,
    bindBrowserToggle
  };
}

export function splitConversationWorktree({ state, panels, reserveSettings, applyCwd, refreshWorktree, $ }) {
  // 下書き（会話がまだ無い）の作業場所がほかのホストのフォルダーなら、そのホストで分ける（chat-attachments の applyCwd が cwdHost を添える）。
  // 手元のフォルダーなら今までどおり手元（会話があれば、会話のホストへ送る）
  const draftHost = !state.current && state.draft?.cwd && state.draft.cwd === state.cwd ? state.draft.cwdHost ?? ownHostIdOrNull() : ownHostIdOrNull();
  return panels.startWorktree({
    sessionId: state.current, cwd: state.cwd, hostId: draftHost, draft: state.draft, currentDraft: () => state.draft,
    reserve: reserveSettings, applyDirectory: applyCwd, refresh: refreshWorktree,
    setError: error => { $('settingsError').textContent = error ? t('worktree.splitFailed', { error: error.message }) : ''; },
  });
}
