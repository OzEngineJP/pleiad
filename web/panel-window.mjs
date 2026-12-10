// 右パネルの別ウィンドウ（docs/specs/web.md「右パネルの別ウィンドウ」）。同じ index.html を ?panelWindow=<pairId> で開き、
// 右パネル（mountConversationSideTools）だけを窓いっぱいに出す。会話の履歴・入力欄・在席・通知・既読・画面の保存（pleiad-view）は動かさない。
// 会話の選択・ファイルを開く頼みはメインの画面から届き、「会話で使う」・git の「会話へ」はメインへ返す（web/panel-window-link.mjs）。
//
// client.mjs の最初の import で読み込む。?panelWindow のときはここで別ウィンドウを立ち上げ、client.mjs の本体へは進ませない
// （終わらない await で止める。client.mjs を関数で包むと web/client.mjs の配線の試験が読めなくなるため）。
import { createClientTransport } from './transport.mjs';
import { createHostSocket } from './remote/browser-view.mjs';
import { createClientOverlays } from './client-overlays.mjs';
import { notify } from './file-actions.mjs';
import { t } from './i18n.mjs';
import { mountConversationSideTools, createRoot, mountLinkStatus } from './generated/react.mjs';
import { routeBrowserEvent } from './ui/side-tools/browser-windows.mjs';
import { PANEL_WINDOW_PARAM, isPairId, createPanelWindowGuest } from './panel-window-link.mjs';

// 画面とサーバーの約束の版。メインの画面（client.mjs）も同じ値で確かめる
export const PROTOCOL = 4;
// 接続が切れたら、少し置いてつなぎ直す（メインの画面は接続の状態の表示が受け持つ。別ウィンドウは表示を持たない）
const RECONNECT_MS = 1500; // wait: サーバーの再起動・無停止の更新の切り替えが終わるまで

const params = new URLSearchParams(location.search);
const pairId = params.get(PANEL_WINDOW_PARAM);
if (pairId !== null) {
  if (isPairId(pairId)) startPanelWindow(pairId, params.get('token') ?? '');
  await new Promise(() => {});
}

function startPanelWindow(pairId, token) {
  document.title = t('filePreview.panel');
  let sessionId = null;
  let cwd = null;
  let capabilities = null;
  let pending = null;
  let restored = false;
  let closing = false;
  let selecting = 0;
  const { transport, requestHost } = createClientTransport({ message: key => t(`app.${key}`), protocolVersion: PROTOCOL, canSend: () => true });
  const { showMenu } = createClientOverlays({ closeSidebarPops: () => {} });
  const fail = error => notify(error?.message || t('tabs:address.failed'));

  const guest = createPanelWindowGuest({
    pairId,
    onSelect(message) {
      const changed = message.sessionId !== sessionId;
      sessionId = message.sessionId ?? null;
      cwd = message.cwd ?? null;
      if (!changed && (restored || !message.snapshot)) return;
      // 会話を替える間にパネルが閉じても、窓は閉じない（替えた先で開き直す）
      selecting++;
      if (changed) {
        panels.sessionChanged(sessionId);
        panels.browserDestinationChanged(sessionId);
        watch();
      }
      const snapshot = !restored ? message.snapshot : null;
      restored ||= Boolean(snapshot);
      void whenReady().then(async () => {
        if (snapshot && await panels.restore(snapshot, sessionId)) return;
        if (sessionId && !panels.snapshot().panel) await panels.openBrowser(sessionId);
      }).catch(fail).finally(() => { selecting--; });
    },
    onOpen(message) {
      void whenReady().then(() => openHere(message)).catch(fail);
    },
    onFocus: () => globalThis.focus(),
  });

  const panels = mountConversationSideTools({
    createRoot, mountLinkStatus, request: requestHost,
    currentSession: () => sessionId, workingDirectory: () => cwd,
    // 発言の時刻（at）はメインが解いて送ってくる。開いている間だけ使う
    getContext: () => ({ sessionId: pending?.sessionId ?? sessionId, ...(pending?.at ? { at: pending.at } : {}) }),
    knownSession: () => true,
    useFile: (file, id) => { guest.useFile(file, id); return true; },
    useText: (text, id) => guest.useText(text, id),
    jump: (event, id) => { guest.jump(event, id); return true; },
    showMenu, notify,
    getCapabilities: () => capabilities,
    onLayout: () => {}, onMotion: () => {},
    osActions: () => capabilities?.osActions === true,
    gitOptions: { canOpen: () => Boolean(sessionId) },
    windowButton: () => 'dock',
    onWindowButton: kind => { if (kind === 'dock') leave('dock'); },
    // 窓の中でパネルを閉じた（タブの列の ✕）。窓ごと閉じ、メインはパネルを開き直さない（タブは持ち帰る）
    onPanelClosed: () => { if (!closing && !selecting) queueMicrotask(() => { if (!selecting && !panels.snapshot().panel) leave('closed', { panel: null }); }); },
  });

  /** 窓を閉じる。メインへ持ち物を渡してから（OS の ✕ は pagehide が渡す） */
  function leave(type, override = {}) {
    if (closing) return;
    closing = true;
    const snapshot = { ...panels.snapshot(), ...override };
    if (type === 'dock') guest.dock(snapshot);
    else guest.closed(snapshot);
    globalThis.close();
  }
  addEventListener('pagehide', event => {
    if (event.persisted || closing) return;
    closing = true;
    guest.closed(panels.snapshot());
  });

  async function openHere(message) {
    if (message.sessionId && message.sessionId !== sessionId) return;
    if (message.kind === 'file' && message.ref) {
      pending = { sessionId: message.sessionId ?? sessionId, at: message.at };
      try { await panels.openFile(message.ref, null, { sessionId: pending.sessionId, ...(message.base ? { base: message.base } : {}) }); }
      finally { pending = null; }
    } else if (message.kind === 'git') await panels.openGit(sessionId);
    else if (message.kind === 'browserScreen') await panels.openBrowserScreen(sessionId, { follow: message.follow === true, tabId: message.tabId ?? null });
    else if (message.kind === 'browser' && !panels.isBrowserOpen(sessionId)) await panels.openBrowser(sessionId);
  }

  // ---- 接続（メインの画面と同じ口。会話の見張りは右パネルの分だけ）
  let ready = null;
  let markReady;
  const resetReady = () => { ready = new Promise(resolve => { markReady = resolve; }); };
  const whenReady = () => ready;
  resetReady();
  function watch() {
    if (transport.connected && sessionId) void requestHost('watchSession', { sessionId }).catch(() => {});
  }
  transport.subscribe(message => {
    if (message.kind === 'ready') {
      if (message.protocolVersion !== PROTOCOL) { transport.close(); return; }
      void requestHost('hostCapabilities').then(caps => {
        capabilities = caps ?? null;
        panels.capabilitiesChanged();
        panels.osChanged();
        panels.reconnected();
        watch();
        markReady();
      }, fail);
      return;
    }
    if (message.kind === 'screencast') { if (message.source === 'chrome') panels.onEvent(message); return; }
    if (message.kind !== 'event' || !message.event) return;
    const event = message.event;
    if (routeBrowserEvent(event, item => panels.onEvent(item))) return;
    if (event.type === 'worktreesChanged' || (event.type === 'turnEnd' && event.sessionId === sessionId)) panels.gitChanged();
  });
  function connect() {
    transport.attach(createHostSocket(`ws://${location.host}/ws?token=${encodeURIComponent(token)}`), {
      // 開いたことは本体の hello（上の subscribe）で知るので、ここでは何もしない
      open() {},
      close() {
        panels.disconnected();
        resetReady();
        if (!closing) setTimeout(connect, RECONNECT_MS);
      },
    });
  }
  connect();
}
