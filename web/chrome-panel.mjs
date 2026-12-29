// 右の欄の Chrome の映像（docs/specs/web.md）。
// 会話の専用の Chrome の窓（エージェントが操作する、画面の外の見えない窓）の「今のタブ」の映像を、WS の screencast（source: 'chrome'）で受けて映す。
// タブの列・アドレスバーは web/browser-unify.mjs が mountBrowserChrome で映像の上に置き、映像からの入力は useInput（web/screencast-frame.mjs の createScreencastInput）で送る。
// 見る会話: パネルは開いた会話（owner）のもの。映すのはその会話か、窓のある直接の子の会話（sessionId）。子の Chrome を見ても会話は移らない（open(element, { target })）。
//   子の会話へ移るのは ⋮「会話を開く」だけ。状態の一行・引き継ぎは、映している会話に向く（呼ぶ側が target() で引く）
// ページの大きさは measure() が返す映像の箱の大きさ（「この端末で操作する」がサーバーへ渡す）
// 右パネルの枠は web/file-preview.mjs の openPanel（git パネルと同じ）。ここは中身だけを作る。
//     映像の上の層（押した位置の輪）は mountOverlay で映像の箱へ重ねる。輪の位置に要る映像の元の大きさは frameSize（フレームの metadata）
//   - 撮影を断っている間（state.suspended）は薄い幕。PC で操作している間のリモートの端末は、幕に「この端末で操作する」を出す（canOperateHere・operateHere）
//   - 見ているウィンドウが閉じたら、映像を薄くして約 1 秒おいてから、エージェントが操作するウィンドウへ戻る
//   - 映像の描画と ack は web/screencast-frame.mjs
import { el } from './dom.mjs';
import { lang, t } from './i18n.mjs';
import { notify } from './file-actions.mjs';
import { createFrameSink, createScreencastInput } from './screencast-frame.mjs';
import { containRect, pageMetadata } from './page-coords.mjs';
import { browserIcon } from './tab-strip.mjs';
import { createWindowTable } from './browser-windows.mjs';
import { setShownOnChange } from './ui/shown-state.mjs';

/** 右の欄の ⋮ の行のアイコン（web/browser-unify.mjs のメニューと同じ線の絵） */
const menuIcon = kind => { const svg = browserIcon(kind); svg.classList.add('i'); return svg; };

const KEY = 'chrome-window';
/** 表示の箱がこれ以上（CSS px）変わったら、映像の大きさを取り直す */
const RESIZE_STEP = 24;
/** 映すウィンドウ・会話が替わるときの溶かす長さ（--dur と同じ）と、見ているウィンドウが閉じたあと戻るまで */
const FADE_MS = 240;
const HOLD_MS = 1000;
/** タブを替えてから、最初の絵が届かないまま骨組みを出すまで */
const SKELETON_DELAY_MS = 150;
/** 骨組みを出し続ける上限（絵が届かなかったときに残さない）。右の欄の読み込み線の打ち切りと同じ 60 秒 */
const SKELETON_MAX_MS = 60000;

/** 会話の Chrome の窓の知らせ（サーバーの chromeWindow イベント）を会話ごとに覚える。入口の表示と弧が読む */
export { createWindowTable };

/**
 * @param operations ブラウザーの操作
 * @param preview   web/file-preview.mjs の返り値（openPanel・close・panelOpen）
 * @param session   今の会話の id
 * @param canOperateHere (会話の id) → PC で操作している間の幕に「この端末で操作する」を出すか（リモートの端末だけ）
 * @param operateHere    (会話の id) → 「この端末で操作する」を押した（PC の引き継ぎを端末へ移す）
 * @param menuItems (会話の id) → ⋮ の先頭に足す行（リモートの端末の「PC で操作する」など）
 * @param openConversation (会話の id) → ⋮「会話を開く」（子の会話を映しているとき）
 */
export function setupChromePanel({ operations, hostOfSession = () => null, mountSurface, mountPhoneInputSheet, preview, session = () => null, windows = createWindowTable(),
  canOperateHere = () => false, operateHere = null, menuItems = () => [], openConversation = null } = {}) {
  // 停止の時点では同じ番号の別ホストへ移っていることがある。開いた接続を最後まで使う。
  let hostId = null;
  const destination = () => hostId ? { hostId } : {};
  let unifiedHeader = null; const tabListeners = new Set();
  let unifiedInput = null, inputOptions = null;   // 映像からの入力（useInput。web/screencast-frame.mjs の createScreencastInput）
  let root = null, parts = null, sessionId = null, owner = null, state = null, frameMeta = null, video = { lag: false, stale: false }, ended = false, connecting = false, observer = null, lastBox = null, resizeTimer = 0;
  // 端末内のページを置いて、映像を止めている間（mountPage）
  let pagePaused = false;
  let watchGeneration = 0, pinGeneration = 0, stateVersion = 0;
  let pendingTab = null, pinRequest = null, targetListeners = new Set();   // 開始待ちのタブと、送信後の完了待ちを分ける
  const inFlightPins = new Set();
  let frameWait = null, skeletonTimer = 0, skeletonVisible = false;   // frameWait: タブを替えた後、そのタブの最初の絵を待っている（{ sessionId, tabId, follow, timer }）
  let surfaceState = null, surfaceLanguage = null;
  let opener = null, openListeners = new Set(), notifyOpenChange = open => { for (const fn of openListeners) { try { fn(open); } catch {} } }, hold = null, holdTimer = 0, fadeTimer = 0, fadePending = false, lastShown;   // hold: 閉じたウィンドウを薄くして残している間
  const profileSlot = el('div', 'cp-profile-slot');
  profileSlot.dataset.slot = 'chrome-profile';

  function build() {
    const node = el('div', 'cp');
    const rippleRef = { current: null };
    const surface = mountSurface(node, { translate: t, onOperate, rippleRef });
    const part = name => node.querySelector('.cp-' + name);
    const screen = part('screen'), img = part('frame');
    if (unifiedHeader) { node.classList.add('bu-panel'); node.prepend(unifiedHeader); }
    const sink = createFrameSink({ img,
      onAck: seq => { if (sessionId) operations.acknowledgeScreencast({ ...destination(), sessionId, source: 'chrome', seq }).catch(() => {}); },
      onMark: seq => { if (sessionId) operations.acknowledgeScreencast({ ...destination(), sessionId, source: 'chrome', seq, mark: true }).catch(() => {}); } });
    const fit = metadata => {
      // 映像の箱を窓の縦横比に合わせる（余白のない映像にする）。最初のフレームと、窓の形が変わったときだけ
      const w = Number(metadata?.deviceWidth), h = Number(metadata?.deviceHeight);
      if (w > 0 && h > 0) { const ratio = `${Math.round(w)} / ${Math.round(h)}`; if (screen.style.aspectRatio !== ratio) screen.style.aspectRatio = ratio; }
    };
    return { node, profileSlot, screen, img, sink, fit, ghost: part('ghost'), surface, rippleRef };
  }

  async function onOperate() {
    const id = sessionId;
    if (!id || !operateHere) return;
    try { await operateHere(id); }
    catch (error) { notify(error?.message || t('chromeControl.failed')); }
  }

  const isOpen = () => preview.panelOpen(KEY);
  /** 映像に触れる・打つと、映しているタブを人の操作にしてページへ送る（B2。PC もスマホも） */
  function ensureInput() {
    if (!inputOptions || unifiedInput || !parts) return;
    unifiedInput = createScreencastInput({ surface: parts.screen, img: parts.img, mountSheet: mountPhoneInputSheet, getFrame: () => parts.sink.frame, phone: inputOptions.phone(),
      showMenu: inputOptions.showMenu,
      onRipple: (x, y) => parts?.rippleRef.current?.(x, y),
      // AI のタブは引き継ぐまで見るだけ（web/browser-unify.mjs が決める）
      viewOnly: () => inputOptions.viewOnly?.() === true, onBlocked: () => inputOptions.onBlocked?.(),
      send: input => {
        const id = sessionId;
        if (!id || ended || pagePaused || globalThis.document?.hidden || hostId !== hostOfSession(id) || !parts.sink.frame) return Promise.reject(new Error(t('browser.chromeWindow.inputFailed')));
        // サーバーが「見るだけ」と断った（引き継ぎ・AI への返しが入れ違った）ときは、エラーにせず [引き継ぐ] を強調するだけ
        return operations.inputScreencast({ ...destination(), sessionId: id, source: 'chrome', tabId: state?.tabId ?? undefined, input })
          .catch(error => { if (error?.code === 'view-only') { if (inputOptions.onRefused) inputOptions.onRefused(state?.tabId ?? null); else inputOptions.onBlocked?.(); return null; } throw error; });
      },
      openLink: url => {
        const id = sessionId;
        if (id) return operations.navigate({ ...destination(), sessionId: id, targetId: state?.tabId ?? undefined, action: 'navigate', input: url }).catch(() => {});
        return Promise.resolve();
      },
      onError: error => notify(error?.message || t('browser.chromeWindow.inputFailed')) });
  }

  /** 人が固定しているウィンドウ（タブの列でタブを選ぶと固定される）。なければ null */
  function pinnedNow() {
    const pin = windows.pinned(sessionId);
    return pin != null && windows.ids(sessionId).includes(pin) ? pin : null;
  }
  /** 映像に映っているウィンドウ。閉じたウィンドウを薄くして残している間は、それ */
  function shownNow() {
    if (hold) return hold.windowId;
    return pinnedNow() ?? windows.current(sessionId) ?? windows.ids(sessionId)[0] ?? null;
  }

  /** 映す会話を替える（会話は移らない） */
  function retarget(id) {
    if (!parts || !isOpen() || !id || id === sessionId) return;
    watchGeneration++; pinGeneration++; pendingTab = null; pinRequest = null;
    const old = sessionId;
    if (old && !pagePaused) operations.stopScreencast({ ...destination(), sessionId: old, source: 'chrome' }).catch(() => {});
    pagePaused = false;   // 新しい会話の映像は受ける（端末内のページを置くなら browser-unify がまた mountPage する）
    const nextHost = hostOfSession(id);
    if (hostId === nextHost) startFade();
    else endFade();
    clearTimeout(holdTimer);
    hold = null; lastShown = undefined; endFrameWait();
    hostId = nextHost;
    sessionId = id; state = null; frameMeta = null; ended = false;
    parts.sink.reset(); unifiedInput?.reset();
    connecting = !pagePaused && windows.has(id);
    paint();
    notifyTarget();
    if (connecting) watch(id);
  }
  const notifyTarget = () => { for (const fn of [...targetListeners]) { try { fn(sessionId); } catch {} } };

  /** 前の絵を重ね、新しい絵が来たら溶かして消す（動きを減らす設定では CSS が出し入れだけにする） */
  function startFade() {
    if (!parts?.img.getAttribute?.('src')) return;
    parts.ghost.setAttribute('src', parts.img.getAttribute('src'));
    parts.ghost.classList.remove('out'); parts.ghost.dataset.on = '';
    fadePending = true;
    clearTimeout(fadeTimer);
    fadeTimer = setTimeout(endFade, 1500);
  }
  function fadeOutGhost() {
    if (!fadePending || !parts) return;
    fadePending = false;
    parts.ghost.classList.add('out');
    clearTimeout(fadeTimer);
    fadeTimer = setTimeout(endFade, FADE_MS + 40);
  }
  function endFade() {
    clearTimeout(fadeTimer); fadePending = false;
    if (!parts) return;
    parts.ghost.removeAttribute('src'); parts.ghost.classList.remove('out'); delete parts.ghost.dataset.on;
  }

  /** 見ているウィンドウが閉じた。映像を薄くして残し、約 1 秒おいてから戻る */
  function startHold(windowId, number, index) {
    clearTimeout(holdTimer);
    hold = { windowId, number, index };
    holdTimer = setTimeout(() => { hold = null; if (parts) paint(); }, HOLD_MS);
  }

  /** 骨組みを出し入れする。待ちが 150ms を超えたときだけ出す（すぐ絵が届けば出さない。溶かして入れるのは CSS の 240ms） */
  function setSkeleton(on) {
    if (!parts) return;
    if (!on) { clearTimeout(skeletonTimer); skeletonTimer = 0; skeletonVisible = false; return; }
    if (skeletonTimer || skeletonVisible) return;
    skeletonTimer = setTimeout(() => { skeletonTimer = 0; skeletonVisible = true; paintSurface(); }, SKELETON_DELAY_MS);
  }
  function endFrameWait() { if (frameWait) { clearTimeout(frameWait.timer); frameWait = null; } }
  const waitingFirstFrame = () => Boolean(sessionId) && !ended && !hold && !('localPage' in (parts?.screen.dataset ?? {})) && windows.has(sessionId) && !parts?.sink.frame;

  function paintSurface() {
    if (!parts) return;
    setSkeleton(isOpen() && !pagePaused && (frameWait !== null || waitingFirstFrame()));
    const next = {
      localPage: 'localPage' in parts.screen.dataset,
      noWindow: !windows.has(sessionId) && !connecting,
      ended: ended || hold !== null,
      suspended: Boolean(state?.suspended) && !ended,
      canOperateHere: Boolean(operateHere) && canOperateHere(sessionId) === true,
      lag: video.lag && !ended,
      stale: video.stale && !ended,
      pinned: pinnedNow() != null || state?.pinnedWindowId != null || state?.pinnedTabId != null || pendingTab != null || pinRequest != null,
      loading: skeletonVisible,
    };
    // Reuse the committed surface while receiving frames with the same presentation state.
    if (surfaceLanguage === lang && surfaceState && Object.keys(next).every(key => next[key] === surfaceState[key])) return;
    surfaceState = next;
    surfaceLanguage = lang;
    parts.surface.update({ translate: t, onOperate, rippleRef: parts.rippleRef, ...next });
  }

  function paint() {
    if (!parts) return;
    paintSurface();
    for (const listener of tabListeners) listener();
    // 映すウィンドウが替わる（エージェントが別のウィンドウへ移った）ときは前の絵を重ねて溶かす。最初の描画・閉じたウィンドウの保持中は溶かさない
    const shown = shownNow();
    if (lastShown !== undefined && shown !== lastShown && lastShown != null && shown != null && parts.sink.frame) startFade();
    lastShown = shown;
  }

  function visibilityChanged() {
    if (!isOpen() || !sessionId || pagePaused || ended) return;
    if (!globalThis.document?.hidden) {
      if (windows.has(sessionId)) watch(sessionId);
      return;
    }
    watchGeneration++;
    connecting = false;
    clearTimeout(resizeTimer);
    unifiedInput?.reset();
    // 同じ静止画をほかの端末も見ていると、再開しても次の絵が来ない。座標と絵を残す。
    operations.stopScreencast({ ...destination(), sessionId, source: 'chrome' }).catch(() => {});
  }
  globalThis.document?.addEventListener?.('visibilitychange', visibilityChanged);

  async function start() {
    if (!sessionId || pagePaused || globalThis.document?.hidden || hostId !== hostOfSession(sessionId)) return;
    const previousGeneration = watchGeneration;
    const id = sessionId, generation = ++watchGeneration, version = stateVersion;
    for (const pin of inFlightPins) if (pin.generation === previousGeneration && pin.sessionId === id) pin.generation = generation;
    if (pinRequest?.generation === previousGeneration && pinRequest.sessionId === id) pinRequest.generation = generation;
    const box = parts.screen.getBoundingClientRect();
    lastBox = { width: box.width, height: box.height };
    connecting = true;
    // 映像の高さは窓の形で決まる（箱は映像の縦横比に合わせる）ので、高さで縛らないよう、画面の高さまで許す
    let result;
    try { result = await operations.startScreencast({ ...destination(),
      sessionId:id, source: 'chrome',
      width: Math.round(box.width) || 480, height: Math.max(Math.round(box.height), Math.round(window.innerHeight * 0.9)) || 320,
      scale: window.devicePixelRatio || 1,
      ...(inputOptions ? { device: inputOptions.phone() ? 'phone' : 'pc' } : {}),
    }); } catch (error) {
      if (generation !== watchGeneration) return;
      throw error;
    }
    // 閉じる・再接続・端末内の表示へ移る前の応答は、今の選択に混ぜない。
    if (generation !== watchGeneration || sessionId !== id || pagePaused || !isOpen()) return;
    connecting = false; ended = false;
    if (Number.isSafeInteger(result?.state?.sequence) || version === stateVersion) acceptState(result?.state);
    // タブの列で選んだタブ（映していない間に選んだ）は、映し始めてから固定する
    const tab = pendingTab;
    pendingTab = null;
    // カードのタブ（orAi）は、映し始めるまでに閉じていたら固定せず、AI のタブを追う
    if (!pagePaused && tab?.sessionId === sessionId) sendTabPin(tab.orAi && tab.tabId != null && state?.list && !state.list.some(item => item.tabId === tab.tabId) ? { ...tab, tabId: null } : tab);
    else if (!pagePaused && !pinRequest && result?.state) for (const listener of tabListeners) listener({ type:'state' });
    paint();
  }
  function sendTabPin({ sessionId: id, windowId, tabId }) {
    const request = ++pinGeneration, generation = watchGeneration;
    const pin = { request, generation, sessionId:id, tabId };
    pinRequest = pin;
    inFlightPins.add(pin);
    return operations.pinWindow({ ...destination(), sessionId: id, windowId, tabId }).then(result => {
      if (!livePin(pin)) return;
      // 前の要求の応答も、より新しいサーバー状態なら保存する。表示の選択とは別に持つ。
      const changed = acceptState(result?.state);
      if (currentPin(pin)) {
        pinRequest = null;
        announceState();   // 別端末に上書きされ、対象が違っていても成功応答で要求は終わる。
      } else if (!pinRequest && changed) announceState();
      paint();
    }).catch(error => {
      if (!currentPin(pin)) return;
      pinRequest = null;
      endFrameWait();
      for (const listener of tabListeners) listener({ type:'pin-failed', sessionId:id, tabId });
      announceState();
      paint();
      notify(error?.message || t('browser.chromeWindow.pinFailed'));
    }).finally(() => inFlightPins.delete(pin));
  }
  function currentPin(pin) {
    return pinRequest === pin && pin.request === pinGeneration && livePin(pin);
  }
  function livePin(pin) {
    return pin.generation === watchGeneration && sessionId === pin.sessionId && !pagePaused && isOpen();
  }
  function announceState() {
    if (pendingTab || pinRequest || pagePaused || !state) return;
    for (const listener of tabListeners) listener({ type:'state' });
  }
  function acceptState(next) {
    if (!next) return false;
    if (Number.isSafeInteger(state?.sequence)
      && (!Number.isSafeInteger(next.sequence) || next.sequence <= state.sequence)) return false;
    if (unifiedInput && state?.tabId && next.tabId !== state.tabId) unifiedInput.reset();
    state = next;
    stateVersion++;
    return true;
  }

  function watchSize() {
    observer?.disconnect();
    if (typeof ResizeObserver === 'undefined') return;
    observer = new ResizeObserver(() => {
      if (!isOpen() || !sessionId || !lastBox) return;
      const box = parts.screen.getBoundingClientRect();
      if (Math.abs(box.width - lastBox.width) < RESIZE_STEP && Math.abs(box.height - lastBox.height) < RESIZE_STEP) return;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => { if (isOpen() && !ended && !pagePaused) start().catch(() => { connecting = false; }); }, 350);
    });
    observer.observe(parts.screen);
  }

  function stopWatching() {
    watchGeneration++; pinGeneration++;
    pinRequest = null;
    observer?.disconnect(); observer = null;
    clearTimeout(resizeTimer); clearTimeout(holdTimer);
    hold = null; lastShown = undefined;
    endFade(); endFrameWait(); setSkeleton(false);
    if (sessionId && !pagePaused) operations.stopScreencast({ ...destination(), sessionId, source: 'chrome' }).catch(() => {});
    hostId = null; sessionId = null; owner = null; state = null; frameMeta = null; ended = false; connecting = false; lastBox = null; pagePaused = false; pendingTab = null;
    // 映像の最後のコマは消さない（閉じる動きの間もパネルに残す。開くときは show が消す）
    unifiedInput?.reset();
  }

  /** パネルを開く。id は映す会話（今の会話か、その子の会話） */
  function show(id, element) {
    if (!parts) { parts = build(); root = parts.node; }
    if (sessionId && sessionId !== id) stopWatching();
    if (pendingTab?.sessionId !== id) pendingTab = null;   // 開く前にタブの列で選んだタブは残す（start が固定する）
    owner = session(); hostId = hostOfSession(id); sessionId = id; state = null; frameMeta = null; ended = false;
    hold = null; lastShown = undefined;
    clearTimeout(holdTimer); endFade();
    parts.sink.reset(); ensureInput(); unifiedInput?.reset();
    opener = element;
    const label = t('browser.chromeWindow.panel');
    preview.openPanel({ key: KEY, title: label, subtitle: '', label, element, body: root, wide: true,
      toolbar: [parts.profileSlot],
      onClose: () => { stopWatching(); opener?.setAttribute?.('aria-expanded', 'false'); notifyOpenChange(false); notifyTarget(); } });
    notifyOpenChange(true);
    notifyTarget();
  }

  /** target: 映す会話（子の会話の Chrome を、会話を移らずに見る）。省けば今の会話 */
  function open(element = null, { target = null } = {}) {
    const current = session();
    const id = target ?? current;
    if (!id || (!unifiedHeader && !windows.has(id))) return;
    if (isOpen() && hostId !== hostOfSession(sessionId)) stopWatching();
    if (isOpen() && owner === current && sessionId) {
      // 同じ会話のパネルが開いていて、別の会話を指したら映す会話だけ替える
      if (target != null && target !== sessionId) { retarget(target); return; }
      // 映像をもう見ているなら（選んでいるタブをもう一度押した）、映像を最初からにしない（子を映していればそのまま）
      if (pagePaused || (!ended && (connecting || parts?.sink.frame))) return;
    }
    show(id, element);
    connecting = !pagePaused && windows.has(id);   // 窓がまだ無いなら接続中にしない（窓ができたら windowEvent が見始める）
    paint();
    if (connecting) watch(id);
  }

  /** 映像を受け始める（パネルを開いた次の描画で、箱の大きさが決まってから） */
  function watch(id) {
    (root?.ownerDocument?.defaultView ?? globalThis).requestAnimationFrame(() => {
      if (!isOpen() || sessionId !== id) return;
      watchSize();
      start().catch(error => {
        connecting = false;
        if (error?.code === 'no-window') { paint(); return; }
        notify(error?.message || t('browser.chromeWindow.failed'));
        close();
      });
    });
  }

  function close() { if (isOpen()) preview.close(true); }
  function toggle(element) { if (isOpen()) close(); else open(element); }

  return {
    open, toggle, close, isOpen,
    get hostId() { return hostId; },
    dispose() {
      globalThis.document?.removeEventListener?.('visibilitychange', visibilityChanged);
      if (isOpen()) close();
      else stopWatching();
      unifiedInput?.destroy();
      parts?.sink.reset();
      parts?.surface.dispose();
      tabListeners.clear();
      targetListeners.clear();
      openListeners.clear();
    },
    /**
     * タブの列（web/browser-unify.mjs）で選んだタブを映すよう固定する。映していない間（パネルが閉じている・開いた直後・
     * 端末内のページで映像を止めている）は、映し始めてから固定する（映像を見ていない会話は固定できない）
     */
    pinTab(id, { windowId = null, tabId, orAi = false }) {
      pinGeneration++;
      pinRequest = null;
      const pin = { sessionId: id, windowId, tabId, ...(orAi ? { orAi } : {}) };
      if (isOpen() && sessionId === id && !pagePaused && !connecting && !ended && state) { pendingTab = null; return sendTabPin(pin); }
      pendingTab = pin;
      return Promise.resolve();
    },
    /** 端末内のタブを選び直したら、映像の開始待ちの選択を取り消す。 */
    cancelTabPin() { pendingTab = null; pinRequest = null; pinGeneration++; endFrameWait(); },
    /**
     * 映すタブを替えた（タブの列・「画面を開く」）。そのタブの最初の絵が届くまで、待ちが 150ms を超えたら骨組みを出す。
     * 映しているタブをもう一度選んだ（絵は来ない）ときは待たない。follow: AI のタブを追っている（AI が移れば待つタブも移る）。
     * 返り値: そのタブの絵をもう映していて、新しい絵が来ないときだけ false（右の欄の読み込み線も出さない。サーバーは同じタブへ付け直さない）
     */
    expectFrame({ tabId = null, follow = false } = {}) {
      endFrameWait();
      const showing = isOpen() && !!sessionId && !pagePaused && tabId != null && tabId === state?.tabId && !!parts?.sink.frame;
      if (!isOpen() || !sessionId || pagePaused || (tabId != null && tabId === state?.tabId)) { paint(); return !showing; }
      frameWait = { sessionId, tabId, follow, timer: setTimeout(() => { frameWait = null; paint(); }, SKELETON_MAX_MS) };
      paint(); return true;
    },
    /** 待ちをやめる（固定に失敗した） */
    cancelFrameWait() { endFrameWait(); paint(); },
    /**
     * その会話の AI のタブを映す（カードの「画面を開く」・「この端末で操作する」）。開いて、前に選んだタブの固定を外し、
     * 映像が替わって最初の絵が届くまで骨組みを出す（待ちが 150ms を超えたら）。もう AI のタブを映しているなら待たない
     */
    openAiTab(id, { tabId = null } = {}) {
      if (!isOpen() || (id && id !== sessionId)) open(null, { target: id });
      if (!isOpen() || !sessionId) return Promise.resolve();
      // カードが AI のタブの id を持っていれば、共有のピン・端末で最後に選んだタブより先に、そのタブを固定して映す。
      // タブが閉じていた（一覧に無い）・id が無いときは今までどおり、固定を外して AI のタブを追う
      const known = state?.list;
      const pinTo = tabId != null && (!known || known.some(item => item.tabId === tabId)) ? tabId : null;
      const pinned = this.pinTab(sessionId, { windowId: null, tabId: pinTo, ...(pinTo ? { orAi: true } : {}) });
      const shown = pinTo ?? state?.agentTabId ?? null;
      const moving = pinTo ? state?.pinnedTabId !== pinTo : state?.pinnedTabId != null || state?.pinnedWindowId != null;
      if (pendingTab || moving || state?.tabId !== shown) this.expectFrame({ tabId: shown, follow: pinTo == null });
      return pinned;
    },
    /** タブ列とアドレスバーを映像の上へ置き、状態表示の挿入口をバーへ移す。 */
    mountBrowserChrome(node) {
      if (!parts) { parts = build(); root = parts.node; }
      unifiedHeader = node;
      root.classList.add('bu-panel'); root.prepend(node);
    },
    browserMenuItems(anchor) {
      const items = [...(sessionId ? menuItems(sessionId) ?? [] : [])];
      const profile = parts?.profileSlot.querySelector('button');
      if (profile) items.push({ label:t('browser.chromeWindow.profileActions'), icon:menuIcon('profile'), onClick:() => profile.click() });
      if (sessionId && owner && sessionId !== owner && openConversation) {
        const id = sessionId; items.push({ label:t('browser.chromeWindow.openConversation'), icon:menuIcon('chat'), onClick:() => openConversation(id) });
      }
      return items;
    },
    get tabId() { return state?.tabId ?? null; },
    /** 映像の今の状態（タブの並び・エージェントの今のタブ agentTabId・映しているタブ tabId）。まだ無ければ null */
    get screencastState() { return state; },
    /** 見ているウィンドウが閉じて薄く残している間の情報（{ windowId, number, index }。上の列の幽霊チップ） */
    get hold() { return hold; },
    /** 引き継いだら映像へ入力を移す（Tab・キーがそのまま映像へ届く） */
    focusScreen() { parts?.screen.focus?.({ preventScroll: true }); },
    /** 映像からの入力を使う（{ phone: () => スマホか, showMenu, viewOnly: () => 見るだけか, onBlocked: () => 見るだけの映像に触れた, onRefused: tabId => サーバーが見るだけで断った }） */
    useInput(options) { if (inputOptions) return; inputOptions = options; ensureInput(); },
    /** 見るだけかが替わった: 確認・ファイル選び・選択の窓を出す／隠す（web/phone-input.mjs の refresh） */
    refreshInput() { unifiedInput?.refresh?.(); },
    onTabChange(fn) { tabListeners.add(fn); return () => tabListeners.delete(fn); },
    /** 映像の上に重ねる層（web/chrome-control.mjs の overlay）。映像の箱（position: relative）の中へ置く。null で外す */
    mountOverlay(node) {
      if (!parts) { parts = build(); root = parts.node; }
      parts.screen.querySelector('[data-slot="overlay"]')?.remove();
      if (node) { node.dataset.slot = 'overlay'; parts.screen.append(node); }
    },
    /**
     * 端末内に描く Pleiad のページ（web/browser-unify.mjs）。映像の箱いっぱいに重ね、置いている間は映像を絵として読ませない。null で外す。
     * 置いている間は下の映像（見えない）を止めて通信と電池を使わない。外したら映し直す
     */
    get workspace() { if (!parts) { parts = build(); root = parts.node; } return root; },
    // 窓から戻したページを裏で読み始める。パネルを開いたり、今の映像を止めたりしない。
    preparePage(node) {
      if (!parts) { parts = build(); root = parts.node; }
      preview.prepareBrowser(root);
      if (node.parentElement !== parts.screen) {
        node.dataset.slot = 'page';
        setShownOnChange(node, false, { kind: 'fast' });
        parts.screen.append(node);
      }
    },
    mountPage(node) {
      if (!parts) { parts = build(); root = parts.node; }
      const mounted = parts.screen.querySelector('[data-slot="page"]');
      // 描き直しのたびに呼ばれる。出す・隠すが変わるときだけ動かす
      if (mounted && !node) setShownOnChange(mounted, false, { kind: 'fast' });
      if (node) {
        node.dataset.slot = 'page'; setShownOnChange(node, true, { kind: 'fast' }); if (node.parentElement !== parts.screen) parts.screen.append(node); parts.screen.dataset.localPage = '';
        if (!pagePaused && isOpen() && sessionId) {
          watchGeneration++; connecting = false;
          pagePaused = true;
          clearTimeout(resizeTimer);
          operations.stopScreencast({ ...destination(), sessionId, source: 'chrome' }).catch(() => {});
        }
        paintSurface();
        return;
      }
      delete parts.screen.dataset.localPage;
      paintSurface();
      if (!pagePaused) return;
      pagePaused = false;
      if (isOpen() && sessionId && !ended) start().catch(() => { connecting = false; });
    },
    /** ページの CSS px の点を画面の点へ（ページから頼まれたメニューの位置）。映像がまだ無ければ映像の箱の中央 */
    toScreen(point) {
      if (!parts) return null;
      const meta = pageMetadata(frameMeta ?? {}), box = parts.screen.getBoundingClientRect(), width = Number(meta.deviceWidth), height = Number(meta.deviceHeight), top = meta.offsetTop;
      const rect = containRect(parts.img.getBoundingClientRect(), { width:parts.img.naturalWidth || width, height:parts.img.naturalHeight || height });
      if (!rect.width || !(width > 0) || !(height > 0) || !Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return { x:box.left + box.width / 2, y:box.top + box.height / 2 };
      return { x:rect.left + point.x / width * rect.width, y:rect.top + (point.y + top) / (height + top) * rect.height };
    },
    /** 映像の元のページの大きさ（レイアウトの CSS 画素。最後のフレームの metadata）。まだ無ければ null */
    frameSize() {
      const meta = pageMetadata(frameMeta ?? {}), width = Number(meta.deviceWidth), height = Number(meta.deviceHeight);
      return width > 0 && height > 0 ? { width, height } : null;
    },
    /** 第 10 段がプロフィール pill を差し込む口。⋮「Chrome のプロフィール」がその pill を押す */
    profileSlot,
    windows,
    /** サーバーの chromeWindow イベント。表示中の会話の窓が無くなったら閉じた表示にする */
    windowEvent(ev) {
      const watching = isOpen() && ev?.sessionId === sessionId && Boolean(parts);
      const before = watching ? { shown: shownNow(), ids: windows.ids(sessionId), number: windows.numberOf(sessionId, shownNow()) } : null;
      const changed = windows.apply(ev);
      if (watching && ev.windows > 0) {
        const ids = windows.ids(sessionId);
        // 見ていたウィンドウが閉じた: 映像を薄くして残し、約 1 秒おいて戻る
        if (!hold && before.shown != null && before.ids.includes(before.shown) && ids.length && !ids.includes(before.shown) && parts.sink.frame) {
          startHold(before.shown, before.number, before.ids.indexOf(before.shown));
        }
      }
      if (watching && changed) paint();
      if (changed && isOpen() && ev.sessionId === sessionId && !(ev.windows > 0)) {
        ended = true; paint();
      }
      else if (!pagePaused && isOpen() && ev.sessionId === sessionId && ev.windows > 0 && (ended || !parts?.sink.frame) && !connecting) {
        // 窓ができた（最初の窓・閉じた後の新しい窓）。残っている古いフレームを捨てて見直す
        ended = false; connecting = true; parts?.sink.reset(); frameMeta = null; paint(); watch(sessionId);
      }
      return changed;
    },
    /** WS の screencast メッセージ（source: 'chrome'）。ほかは無視 */
    onMessage(message) {
      if (message.source !== 'chrome' || globalThis.document?.hidden || pagePaused || !isOpen() || message.sessionId !== sessionId) return;
      if (message.type === 'frame' && typeof message.data === 'string' && hold) {
        // 閉じたウィンドウを薄く残している間は、新しい絵を映さない（届いたことだけ返して、次を止めない）
        operations.acknowledgeScreencast({ ...destination(), sessionId, source: 'chrome', seq: message.seq }).catch(() => {});
      }
      else if (message.type === 'frame' && typeof message.data === 'string') { if (frameWait && frameWait.sessionId === sessionId && (message.tabId == null || message.tabId === frameWait.tabId)) endFrameWait(); fadeOutGhost(); frameMeta = message.metadata ?? null; parts.fit(message.metadata); parts.sink.push(message); ended = false; connecting = false; paint(); for (const listener of tabListeners) listener({ type:'frame', tabId: message.tabId }); }
      else if (message.type === 'mark') parts.sink.push(message);
      else if (message.type === 'video') { video = { lag: message.lag === true, stale: message.stale === true }; paint(); }
      else if (message.type === 'interaction') {
        // 入力欄の位置・ダイアログのシート（B2）。映しているタブの分だけ
        const tabId = message.interaction?.tabId;
        if (unifiedInput && message.interaction && (!tabId || tabId === state?.tabId)) unifiedInput.receive(message.interaction);
      }
      else if (message.type === 'state') {
        if (!acceptState(message.state)) return;
        if (frameWait?.follow && message.state?.agentTabId != null) frameWait.tabId = message.state.agentTabId;   // 追っている途中で AI が別のタブへ移った
        announceState();
        paint();
      }
      else if (message.type === 'ended') { ended = true; paint(); }
    },
    /**
     * 「この端末で操作する」: パネルを開き（開けなければ null）、映像の箱の大きさ（CSS px と倍率）を返す。
     * ページの大きさはこの箱にする（高さは窓の形で箱が決まるので、画面の高さから取る）
     */
    async measure(element = null, { target = null, tabId = null } = {}) {
      if (target) this.openAiTab(target, { tabId });   // カードの「この端末で操作する」は AI のタブ（カードに id があればそのタブ）を映す
      else if (!isOpen()) open(element, { target });
      if (!isOpen() || !parts) return null;
      await new Promise(resolve => (root?.ownerDocument?.defaultView ?? globalThis).requestAnimationFrame(() => resolve()));
      const box = parts.screen.getBoundingClientRect();
      const width = Math.round(box.width) || 390;
      return { width, height: Math.max(240, Math.round(window.innerHeight * 0.7)), scale: window.devicePixelRatio || 1 };
    },
    /** 引き継ぎの状態など、外の状態が変わった。描き直す */
    refresh() { if (parts && isOpen()) paint(); },
    /** 接続し直したら見続ける（サーバーは接続が切れた端末を外している） */
    reconnected() {
      watchGeneration++; pinGeneration++;
      pendingTab = null; pinRequest = null;
      const paused = pagePaused;
      state = null;
      for (const listener of tabListeners) listener({ type:'reconnected' });
      // 端末内のページを外す処理が映像を再開する。映像を見ていた場合はここで再開する。
      if (isOpen() && sessionId && !paused) start().catch(() => { ended = true; paint(); });
    },
    /** 別の会話へ移った・会話を閉じた。開いているパネルは閉じる */
    reset() { if (isOpen() && session() !== owner) close(); },
    onOpenChange(fn) { openListeners.add(fn); return () => openListeners.delete(fn); },
    /** 映す会話が替わった（開いた・閉じた・子の会話を映した）。fn(映している会話の id か null) */
    onTargetChange(fn) { targetListeners.add(fn); return () => targetListeners.delete(fn); },
    /** 映している会話（開いていなければ null）。状態の一行・引き継ぎはこの会話に向く */
    get sessionId() { return sessionId; },
    /** パネルを開いた会話 */
    get owner() { return owner; },
  };
}
