import { paintOpenSidebars } from './open-sidebar-mark.mjs';
import { t } from './i18n.mjs';
import { drawerBlockingOverlay, setupDrawerSwipe } from './drawer-swipe.mjs';
import { isComposingKey } from './keyboard.mjs';
import { motionDuration } from './branch-view.mjs';
import { isSearchShortcut } from './session-find.mjs';
import { setOpenSidebarsExpanded } from './open-sidebar-mark.mjs';

export function createSidebarDrawer({
  side, frame, t, getPlusStatus, openPlusSettings, openRoutines, toggleWorkList,
  syncStripVisible, paintMoreEntry, onLayout,
}) {
  const controller = new AbortController();
  const { signal } = controller;
  const $ = id => document.getElementById(id);
  // ---------------------------------------------------------------- 脇の開閉
  // 端末ごとの好みなのでブラウザ側に覚える。最初の描画での反映は index.html の先頭の script が済ませている。


  const SIDEBAR_STORE = "agent-host-sidebar";
  let sidebarMoving;
  // 狭い画面（style.css の「狭い画面・タッチ」と同じ 700px）では、脇は会話の上に重ねる引き出し（docs/remote.md §8.4）。
  // 開閉は side-open で持ち、覚えない（広い画面の好み side-closed はそのまま残す）。会話を選ぶ・幕を押す・Esc で閉じる
  const narrowView = matchMedia("(max-width:700px)");
  narrowView.addEventListener('change', syncStripVisible, { signal });

  const drawerOpen = () => document.documentElement.classList.contains("side-open");

  // タップの中では開閉の印（side-open・aria-expanded）だけを付け、動き（--dur）を次のフレームから始める。
  // 一覧の描き直し・背後の inert・フォーカスは、開き始めた後（settleDrawer）へ回す。長い会話では main への inert の付け外しと
  // たまった一覧の描き直しだけで 200ms 以上かかり、押してから動くまでが止まって見えた（docs/remote.md §8.4）
  let drawerSwipe = null;
  let drawerSettle = null;   // { frame, timer, safety, from, refocus }
  function setDrawer(open, { refocus = true } = {}) {
    drawerSwipe?.cancel();
    const root = document.documentElement;
    if (drawerOpen() === open) return;
    root.classList.toggle("side-open", open);
    setOpenSidebarsExpanded(open);
    // 押された時点の居場所（閉じるときの戻し先の判断に使う）。続けて何度か切り替わったら最初の分を持つ
    const from = drawerSettle?.from ?? document.activeElement;
    if (drawerSettle) { cancelAnimationFrame(drawerSettle.frame); clearTimeout(drawerSettle.timer); clearTimeout(drawerSettle.safety); }
    const pending = drawerSettle = { frame: 0, timer: 0, safety: 0, from, refocus: refocus && (drawerSettle?.refocus ?? true) };
    // 描いたコマの後ろで 1 回（rAF の後の timer）。コマが来ない（隠れたタブ）ときの保険の timer も付ける
    pending.frame = requestAnimationFrame(() => { pending.timer = setTimeout(settleDrawer, 0); });
    pending.safety = setTimeout(settleDrawer, 300);
  }
  /** 開閉の後始末。今の開閉の状態に合わせるだけなので、何度呼んでも同じ（待っていなければ何もしない） */
  function settleDrawer() {
    const pending = drawerSettle;
    if (!pending) return;
    drawerSettle = null;
    cancelAnimationFrame(pending.frame); clearTimeout(pending.timer); clearTimeout(pending.safety);
    const open = drawerOpen();
    frame.syncList();
    if (open) side.redraw();
    // 開いている間は背後を inert にする。Tab は脇の中だけを巡り、見えない会話を操作させない（設定で会話を覆うときと同じ手）
    for (const n of document.body.children) if (n.matches("main, .file-preview, .host-bar")) n.inert = open;
    const { from, refocus } = pending;
    // 検索欄には置かない（スマホでキーボードが出る）。閉じるボタンへ。閉じたら開いたボタンへ戻す。
    // 開くときは style.css が visibility をすぐ visible にするので、この場で置ける。置けなかったら（まだ隠れていた）次のフレームで置き直す
    if (open) {
      const close = $("closeSidebar");
      close.focus({ preventScroll: true });
      if (document.activeElement !== close) requestAnimationFrame(() => { if (!signal.aborted && drawerOpen() && !$("sidebar").contains(document.activeElement)) close.focus({ preventScroll: true }); });
    }
    else if (refocus && (!from || from === document.body || $("sidebar").contains(from))) visibleOpener().focus({ preventScroll: true });
  }
  /** 今見えている ≡（Chats・チャンネル・スレッドの頭のどれか）。Channels の面に覆われた Chats の頭（inert）は数えない。見えていなければ Chats の #openSidebar */
  const visibleOpener = () => [...document.querySelectorAll(".side-opener")].find(b => b.getClientRects().length && !b.closest("[inert]")) ?? $("openSidebar");

  // 脇の下端の一行: Pleiad Plus の丸と名（設定 › Pleiad Plus の status で塗る。web/plus-settings.mjs）。
  //   ログイン中は頭文字の丸とメール、ログアウト中は人の形の丸と「Pleiad Plus にログイン」、
  //   使えない（status.available === false）は左を出さず設定だけ。どれも押すと設定 › Pleiad Plus を開く
  function paintSideFoot() {
    const s = getPlusStatus();
    const off = !s || s.available === false;
    $("sidebar").classList.toggle("plus-off", off);
    const email = s?.account?.email ?? s?.email ?? "";
    const signedIn = Boolean(s?.signedIn && email);
    const face = signedIn ? document.createTextNode((email.trim()[0] ?? "?").toUpperCase())
      : (() => { const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        svg.setAttribute("class", "i"); svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("aria-hidden", "true");
        svg.innerHTML = '<circle cx="12" cy="8.5" r="3.5"/><path d="M5.5 19c1.2-3.2 3.6-4.8 6.5-4.8s5.3 1.6 6.5 4.8"/>';
        return svg; })();
    $("sidePlusAv").replaceChildren(face);
    frame.plus(s);
    $("sidePlusName").textContent = signedIn ? email : t("settings.remote.groups.plusLogin");
    $("sidePlus").setAttribute("aria-label", signedIn ? `Pleiad Plus（${email}）` : t("settings.remote.groups.plusLogin"));
  }
  /** 設定 › Pleiad Plus のページを開く（脇の下端の丸・名・レールの丸から）。引き出しは閉じておく */
  function openPlusPage() { setDrawer(false); openPlusSettings(); }

  // 「ログインが要る」の印は #authNeed の行と、下端・レールの設定の点の両方に出す
  function syncAuthDot() {
    const need = !$("authNeed").hidden;
    $("settingsAuthDot").hidden = !need;
  }

  function setSidebar(open) {
    const root = document.documentElement;
    if (narrowView.matches) return setDrawer(open);
    if (root.classList.contains("side-closed") !== open) return;
    document.body.classList.add("side-moving");
    root.classList.toggle("side-closed", !open);
    if (open) side.redraw();
    try { localStorage.setItem(SIDEBAR_STORE, open ? "open" : "closed"); } catch { /* 保存できなくても動く */ }
    frame.syncList();
    // 押したボタンは消える。居場所を body に落とさず、反対側のボタンへ移す（閉じると P の印、開くと閉じるボタン）
    const from = document.activeElement;
    if (!open && $("sidebar").contains(from) && !$("sideRail").contains(from)) $("sideMark").focus();
    else if (open && (from === $("sideMark") || from?.matches?.(".side-opener"))) $("closeSidebar").focus();
    // 動き終わったら動きを外し、会話の幅が変わった分だけプレビューの幅と枝のグラフを測り直す。--dur（240ms）より少し待つ
    clearTimeout(sidebarMoving);
    sidebarMoving = setTimeout(() => { document.body.classList.remove("side-moving"); onLayout(); }, motionDuration(240) + 40);
  }

  function initSidebar() {
    drawerSwipe = setupDrawerSwipe({ sidebar: $("sidebar"), veil: $("sideVeil"), narrowView, isOpen: drawerOpen, setDrawer });
    $("openSidebar").addEventListener("click", () => setSidebar(true), { signal });
    $("sideVeil").addEventListener("click", () => setDrawer(false), { signal });
    $("railSearch").addEventListener("click", () => { setSidebar(true); side.focusSearch(); }, { signal });
    $("railRoutines").addEventListener("click", () => { setSidebar(true); openRoutines(); side.focusKey("c:routines"); }, { signal });
    $("sidePlus").addEventListener("click", openPlusPage, { signal });
    // 引き出しは移動したときだけ閉じる。脇の中で済む操作（見出しの開閉・フィルター・「…」）では閉じない。
    // 押して閉じるのは会話の行（開いている会話の行は会話へ戻る）と設定。メニューから開く・新しく始めるときは select / startNew が、
    // チャンネルの面へ移るとき（チャンネルの名前・＋・スレッドの行・bot）は channels:show が閉じる
    $("sidebar").addEventListener("click", (e) => {
      if (!narrowView.matches || !drawerOpen()) return;
      if (e.target.closest(".row, #authNeed")) setDrawer(false);
    }, { signal });
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || !drawerOpen() || e.defaultPrevented || isComposingKey(e)) return;
      if (drawerBlockingOverlay(document)) return;
      setDrawer(false);
    }, { signal });
    // 広い画面へ戻ったら引き出しの印を外す（幕が残らないように）。P・レール・Plus の押し方も画面の幅に合わせる
    narrowView.addEventListener("change", () => { setDrawer(false, { refocus: false }); side.redraw(); paintMoreEntry(); frame.syncList(); }, { signal });
    // Ctrl+B（macOS は ⌘B）。入力欄でも太字などの既定の意味は無いので、どこからでも効かせる。
    // macOS の Ctrl+B は入力欄で「1 文字戻る」なので奪わない
    const mac = /Mac/.test(navigator.platform);
    document.addEventListener("keydown", (e) => {
      if (isComposingKey(e) || e.altKey || e.shiftKey || (mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "b") return;
      // 作業のダイアログが一番上に開いている間は、その一覧を開け閉めする（脇は動かさない）。ほかのダイアログが上なら何もしない
      const dialogs = [...document.querySelectorAll("dialog[open]")];
      if (dialogs.length) {
        if (dialogs.at(-1) === $("workDialog") && toggleWorkList()) e.preventDefault();
        return;
      }
      e.preventDefault();
      setSidebar(!frame.listOpen());
    }, { signal });
    // Ctrl+Shift+O（macOS は ⌘⇧O）で新しいチャット。一時チャットの見出しの ＋ と同じく絞り込みを引き継ぐ。脇を閉じていても効く
    document.addEventListener("keydown", (e) => {
      if (isComposingKey(e) || e.altKey || !e.shiftKey || (mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "o") return;
      if (document.querySelector("dialog[open]") || document.body.classList.contains("settings")) return;
      e.preventDefault();
      side.newChat();
    }, { signal });
    // P の印・レール・Plus の丸の押し方と名前（閉じている間だけボタンになる）
    frame.syncList();
  }

  // 脇の会話検索へ移る（Ctrl+Shift+F。macOS は ⌘⇧F）。Ctrl+F は会話の中の検索のまま。脇が閉じていれば開く（狭い画面は引き出し）
  document.addEventListener('keydown', event => {
    if (!isSearchShortcut(event)) return;
    if (document.body.classList.contains('settings') || document.querySelector('dialog[open]')) return;
    event.preventDefault();
    if (narrowView.matches) setDrawer(true);
    else if (document.documentElement.classList.contains('side-closed')) setSidebar(true);
    side.focusSearch();
  }, { signal });
  let started = false;
  return {
    setDrawer, settleDrawer, drawerOpen, setSidebar, paintSideFoot, openPlusPage, syncAuthDot, narrowView,
    start() {
      if (started || signal.aborted) return;
      started = true;
      initSidebar();
    },
    dispose() {
      controller.abort();
      drawerSwipe?.dispose();
      clearTimeout(sidebarMoving);
      document.body.classList.remove('side-moving');
      const pending = drawerSettle;
      drawerSettle = null;
      if (pending) {
        cancelAnimationFrame(pending.frame);
        clearTimeout(pending.timer);
        clearTimeout(pending.safety);
      }
      if (drawerOpen()) {
        document.documentElement.classList.remove('side-open');
        setOpenSidebarsExpanded(false);
        for (const node of document.body.children) if (node.matches('main, .file-preview, .host-bar')) node.inert = false;
      }
    },
  };
}

export function initializeSidebarButtons() {
  paintOpenSidebars({}, t);
  // 開閉の状態（aria-expanded）も始めから全部の ≡ に持たせる（引き出しは閉じて始まる。以後は setDrawer が写す）
  setOpenSidebarsExpanded(document.documentElement.classList.contains("side-open"));
}

export function mountClientSidebarDrawer(ports) {
  const {
    side, frame, workSide, syncStripVisible,
  } = ports;

  // ---------------------------------------------------------------- 脇の開閉
  // 端末ごとの好みなのでブラウザ側に覚える。最初の描画での反映は index.html の先頭の script が済ませている。
  // 設定を開くと脇は設定メニューに変わる。狭い画面では本文のボタンから設定メニューを開く。

  const sidebarDrawer = createSidebarDrawer({
    side, frame, t, getPlusStatus: () => ports.plusSettings.status,
    openPlusSettings: () => ports.settingsConnection.openSettings('plus'),
    openRoutines: () => ports.channelsUi.openRoutines?.(),
    toggleWorkList: () => workSide.set(!workSide.folded()),
    syncStripVisible, paintMoreEntry: ports.paintMoreEntry,
    onLayout: () => { ports.filePreview.layout(); ports.relayoutBranches(); },
  });
  const { setDrawer, settleDrawer, drawerOpen, setSidebar, paintSideFoot, openPlusPage, syncAuthDot, narrowView } = sidebarDrawer;

  return {
    sidebarDrawer, setDrawer, settleDrawer, drawerOpen, setSidebar,
    paintSideFoot, openPlusPage, syncAuthDot, narrowView,
  };
}
