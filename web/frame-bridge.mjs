import { personStorage } from './person-storage.mjs';
// Connect the React shell to the existing drawer, view address and settings controllers.
import { remoteBridge } from './shell-bridge.mjs';
import { isOtherHost } from './host-ref.mjs';
import { mountAppFrame } from './generated/react.mjs';
import { applyDom, onLanguageChange, t } from './i18n.mjs';
import { desktopHost, openExternalLink } from './link-open.mjs';
import { adoptOpenSidebar, paintOpenSidebar } from './open-sidebar-mark.mjs';
import { shortcutLabel } from './keyboard.mjs';
import { currentFrameRoute, currentSettingsPath, frameHash, frameMessageTarget, nativeViewForRoute, readFrameRoute, routeForNativeView } from './frame-routes.mjs';
import { readLegacyFrameRoute } from './view-address.mjs';
import { enterWorkspace } from './current-workspace.mjs';
import { workspaceSwitchSnapshot } from './workspace-switch-gate.mjs';
import { plusSettingsDestination } from './plus-settings-destination.mjs';
import { externalUrl, plusEntryCategory, plusSectionEntryId } from './plus-settings-contract.mjs';
import { signOutPlus } from './plus-account.mjs';
import { avatarVersionOf, browserAvatarActions } from './plus-avatar.mjs';
import { validDisplayName } from './plus-profile.mjs';
import { DEFAULT_SETTINGS_PAGE } from './frame-settings.mjs';
import { nearbyPage, settingsPageList, settingsPlace } from './settings-pages.mjs';
import { pageShown, subscribeSettingContext } from './setting-shows.mjs';
import { createFirstScreen } from './plus-first-screen.mjs';
import { createFrameNavHistory } from './frame-nav-history.mjs';

const byId = id => document.getElementById(id);
const settingsArea = area => area === 'settings';
const nativeArea = area => area === 'chats' || area === 'channels';
const emptyRoute = area => ({ area, path: [] });
const addressForTab = id => byId(id === 'chats' ? 'faceChats' : 'faceChannels');
// 発言へのリンク（#…?msg=<id>）で開いたとき、その発言まで送って光らせる。会話は uuid、チャンネルは投稿の id で指す
const messageTarget = (route, hash) => {
  const id = route && nativeArea(route.area) ? frameMessageTarget(hash) : null;
  if (!id) return undefined;
  return route.area === 'chats' ? { uuid: id } : { postId: id };
};

export function setupFrame(store, { setSidebar, getSettings, getNativeView, getNativeNavigation, plusBrowser, enterHost, beforeSignOut, loadPlusNavigation, describeRoute = null, scrollers }) {
  const root = document.documentElement;
  const body = document.body;
  const narrow = matchMedia('(max-width:700px)');
  const query = new URLSearchParams(location.search);
  const page = query.get('page');
  const view = query.get('view');
  // Plus のブラウザーの最初の画面: クラウドのホストの会話。前回 Pages のまま閉じた人と ?page= の指定だけ Pages（web/plus-first-screen.mjs）
  const firstScreen = createFirstScreen();
  const browserRoute = firstScreen.route({ page, view });
  const fromHash = readFrameRoute(location.hash);
  let initial = plusBrowser && !fromHash ? browserRoute : fromHash;
  const outlets = {
    rail: byId('appFrameRailMount'), header: byId('appFrameHeaderMount'), list: byId('appFrameListMount'),
    body: byId('appFrameBodyMount'), settingsNav: byId('appFrameSettingsNavMount'),
    settingsHeader: byId('appFrameSettingsHeaderMount'), settingsBody: byId('appFrameSettingsBodyMount'),
  };
  const content = document.querySelector('body > main');
  const covered = [...content.children].filter(node => node.matches('.top, #logFrame, .composer, #channelsView'));
  const frame = () => store.getState().frame;
  const update = changes => store.setState(({ frame }) => ({ frame: { ...frame, ...changes } }));
  const listOpen = () => root.classList.contains(narrow.matches ? 'side-open' : 'side-closed') === narrow.matches;
  let lastTab = 'chats', started = false, nativeReady = false, restoring = false, changing = false, changingNative = false;
  // 起動の住所が設定の画面を指していて、Plus の状態が届く前でまだ出せなかったもの。出せるようになったら開く
  let pendingSettingsRoute = null;
  let selectedNative = emptyRoute(lastTab), settingsParent = plusBrowser ? browserRoute : selectedNative, keepSettingsParent = false;
  const nativeRoutes = { chats: selectedNative, channels: emptyRoute('channels') };
  let routeRevision = 0;
  let counts = {};
  // Plus の状態が最初に届くまでは「ログインしていない」と見分けがつかない。届いてからだけ、ページの画面を閉じる。
  // （ログアウト中は起動のときに状態の知らせが来ない。ログアウトの知らせを受けたあとから閉じられる。左の列は、知らせが来るまでは出さない）
  // 画面からページへ届く道（pagesReady）がまだ無い間は、ログインしていてもページを出さない。
  let plusKnown = false;
  // デスクトップ版は、ログインしていなくても、この PC のページを開ける。Plus のブラウザー版は、ログインしていなければ入口の画面なので閉じる
  const pagesClosed = () => !frame().pagesReady || (plusBrowser && plusKnown && !frame().plus.connected);
  let plusAccount = null;
  let pendingPlusNavigation = null;
  const nativeTab = () => byId('sideFace').dataset.on ?? 'chats';
  // Plus の設定の契約（web/plus-settings-contract.mjs）が登録した項目。ブラウザー版で契約があるときだけ空でない
  const contractEntries = () => plusBrowser ? frame().settings.filter(entry => entry.contract && entry.loadBody) : [];
  const contractIds = () => contractEntries().map(entry => entry.id);
  // 設定のページの一覧と、道筋が指す場所。左の列・本文と同じ判定（web/settings-pages.mjs）
  const settingsAt = (path, hostId = frame().route.hostId) => settingsPlace(path, settingsPageList({ settings: frame().settings, plus: frame().plus, t,
    hosts: frame().settingsScope?.hosts, hostId }, path[0]));
  // 固定のプロフィール・連携・ワークスペースの代わりに開く、契約の Plus の項目。プロフィールは、アカウントの項目が無ければ先頭の項目
  const contractPath = page => {
    const entries = contractEntries().filter(entry => entry.group === 'plus' && visibleSettings(entry.id));
    const of = category => entries.find(entry => plusEntryCategory(entry) === category);
    if (page === 'workspace') return of('workspace') && [of('workspace').id];
    const entry = of('account') ?? (page === 'profile' ? entries[0] : undefined);
    if (!entry) return undefined;
    return page === 'links' && entry.sections?.some(section => section.id === 'identity') ? [entry.id, 'identity'] : [entry.id];
  };
  /** 設定のページを今開けるか。path は ID だけでも、節・タブまででもよい */
  const visibleSettings = path => {
    const place = settingsAt(Array.isArray(path) ? path : [path]);
    return Boolean(place) && !place.page.hidden;
  };

  /**
   * 開く設定の道筋。前の名前・なくなった節やタブは今の場所へ、画面とホストの種類で出さないページは近いページへ読み替える。
   * まだ・もう開けないページは null
   */
  function resolveSettings(path, hostId = frame().route.hostId) {
    const asked = currentSettingsPath(path.length ? path : [DEFAULT_SETTINGS_PAGE]);
    const [id] = asked;
    // 契約があるとき、固定のプロフィール・連携・ワークスペースのページは無い
    const wanted = ['profile', 'links', 'workspace'].includes(id) && contractEntries().length ? contractPath(id) ?? asked : asked;
    const place = settingsAt(wanted, hostId);
    if (place && !place.page.hidden) return place.path;
    if (pageShown(id)) return null;
    const near = nearbyPage(id, settingsPageList({ settings: frame().settings, plus: frame().plus, t }));
    return near ? near.id.split('/') : null;
  }

  // 戻る・進む・履歴の記録。‹ › と履歴の一覧は画面枠（mountAppFrame）が React で描く。読み位置の動く部分は scrollers が渡す
  const navHistory = createFrameNavHistory({
    plusBrowser,
    describeRoute,
    navigate: (route, target) => navigate(route, target),
    desktop: root.classList.contains('desktop'),
    lang: () => root.lang,
    scrollers,
  });

  function record(route, replace = false) {
    if (!started || (!replace && restoring) || (location.hash && !readFrameRoute(location.hash))) return;
    navHistory.writeHash(frameHash(route), replace);
  }

  function commit(route, { replace = false, captureLeaving = true } = {}) {
    if (route.area === 'settings' && !route.hostId && !restoring) {
      const current = frame().route;
      const hostId = current.area === 'settings' ? current.hostId : nativeViewForRoute(selectedNative)?.hostId;
      if (hostId) route = { ...route, hostId };
    }
    if (plusBrowser) firstScreen.remember(route);
    const leaving = frame().route;
    if (frameHash(route) !== frameHash(leaving)) {
      // A field that saves on blur must finish in the editor that owns it, including on back/forward.
      const focused = document.activeElement;
      if (leaving.area === 'pages' && focused instanceof HTMLElement && (outlets.body.contains(focused) || outlets.list.contains(focused))) focused.blur();
      if (captureLeaving) navHistory.captureScroll(leaving);
      update({ route });
    }
    paintOutlets();
    record(route, replace);
    navHistory.noteRoute(route);
  }

  function paintOutlets() {
    const { route, areas, nativeLists } = frame();
    const extension = areas.find(area => area.id === route.area);
    const settingsOpen = settingsArea(route.area);
    // 通知（nativeBody）は、左が一覧で右は会話・チャンネルの本物の画面。右を覆わず、会話・チャンネルの面は今の面のまま見せる
    const custom = !settingsOpen && ((!nativeArea(route.area) && !extension?.nativeBody) || Boolean(extension?.Body));
    body.classList.toggle('app-area-open', custom);
    body.classList.toggle('frame-custom-area', custom && !nativeArea(route.area));
    body.classList.toggle('frame-hosted-area', Boolean(extension?.nativeBody) && !settingsOpen);
    body.classList.toggle('frame-list-replaced',Boolean(extension?.List || nativeLists?.[route.area]));
    for (const node of covered) {
      const isChannels = node.id === 'channelsView';
      node.inert = custom || settingsOpen || (nativeTab() === 'channels') !== isChannels;
    }
  }

  function closeSettings() {
    const settings = getSettings();
    if (!settings.isOpen()) return true;
    changing = true;
    try { settings.close(); } finally { changing = false; }
    return !settings.isOpen();
  }

  /** 設定の画面が開いた・ページが替わった・閉じた（web/onboarding.mjs）。target は 'ページ/タブ/残り'。閉じたときは null */
  function settingsChanged(target) {
    if (changing) return;
    routeRevision++;
    getNativeNavigation?.()?.invalidate();
    const current = frame().route;
    if (!target) {
      commit(nativeArea(settingsParent.area) ? selectedNative : settingsParent);
      if (narrow.matches && !listOpen()) {
        requestAnimationFrame(() => [...content.querySelectorAll('.side-opener')]
          .find(button => !button.closest('[inert]') && button.getClientRects().length)?.focus());
      }
      return;
    }
    if (!settingsArea(current.area)) {
      settingsParent = current;
      if (!narrow.matches && !listOpen()) setSidebar(true);
    }
    if (narrow.matches && listOpen()) setSidebar(false);
    const path = resolveSettings(target.split('/')) ?? [DEFAULT_SETTINGS_PAGE];
    // もうそのページにいて、ページだけを指されたなら、開いているタブのまま
    if (current.area !== 'settings' || path.some((part, index) => current.path[index] !== part)) commit({ area: 'settings', path });
  }

  function syncPlus(plus, learned = false) {
    const before = frame().plus;
    const same = plus.available === before.available && plus.connected === before.connected && plus.email === before.email &&
      plus.displayName === before.displayName && plus.operator === before.operator && plus.settings === before.settings &&
      plus.uid === before.uid && plus.avatarVersion === before.avatarVersion && plus.googlePhoto === before.googlePhoto;
    if (same && !learned) return;
    if (!same) update({ plus });
    const route = frame().route;
    // ログインしていないとき、ページは左の列から消す。開いていたページの画面からは、直前の会話・チャンネルへ戻す
    if (route.area === 'pages' && pagesClosed()) { commit(selectedNative, { replace: true }); return; }
    if (pendingSettingsRoute && !settingsArea(route.area) && resolveSettings(pendingSettingsRoute.path)) {
      const pending = pendingSettingsRoute;
      pendingSettingsRoute = null;
      void restore(pending, { replace: true, record: true }).catch(console.error);
      return;
    }
    if (same) return;
    if (settingsArea(route.area) && !visibleSettings(route.path)) {
      showSettings({ area: 'settings', path: resolveSettings(['profile']) ?? [DEFAULT_SETTINGS_PAGE] });
    }
  }

  function showSettings(route, { replace = false } = {}) {
    const settings = getSettings();
    const path = resolveSettings(route.path, route.hostId);
    if (!path) return false;
    // 起動の URL から設定へ直接入ったとき、「会話に戻る」の行き先は、設定の前の既定の画面（最初に開くはずだったもの）のまま
    if (keepSettingsParent) keepSettingsParent = false;
    else if (!settingsArea(frame().route.area) && !(plusBrowser && !started && nativeArea(frame().route.area))) settingsParent = frame().route;
    navHistory.captureScroll(frame().route);
    changing = true;
    try {
      if (!settings.open(path.join('/'))) return false;
    } finally {
      changing = false;
    }
    if (narrow.matches) setSidebar(false);
    else if (!listOpen()) setSidebar(true);
    // 出ないページから移ったときも、住所（#）に移り先を書く。URL から開き直す間は今の履歴を置き換える（戻ると出ないページへ行って移り直すのを避ける）
    commit({ ...route, path }, { replace: replace || (restoring && frameHash({ ...route, path }) !== frameHash(route)), captureLeaving: false });
    return true;
  }

  // 通知のように、会話・チャンネルの本物の画面を右に出す領域（nativeBody）。住所は #pleiad/<領域>/<chats|channels>/… で、
  // 2 つ目以降が右の画面の住所。右の画面が変わっても領域は離れない（左の列の一覧と印が動かない）
  const hostedArea = id => frame().areas.some(area => area.id === id && area.nativeBody);
  const hostRoute = (host, native) => ({ area: host, path: [native.area, ...native.path] });
  const embeddedRoute = route => nativeArea(route.path[0]) ? { area: route.path[0], path: route.path.slice(1) } : null;

  async function applyHosted(route, target, { replace = false, restorePosition = false } = {}, revision) {
    if (!closeSettings()) return false;
    const embedded = embeddedRoute(route);
    // 一覧だけ（右は今の画面のまま）
    if (!embedded) {
      commit({ area: route.area, path: [] }, { replace });
      if (!narrow.matches && !listOpen()) setSidebar(true);
      return true;
    }
    if (plusBrowser) enterHost?.();
    const navigation = getNativeNavigation?.();
    if (!navigation || (embedded.path.length && !nativeViewForRoute(embedded))) return false;
    selectedNative = nativeRoutes[embedded.area] = embedded;
    commit(route, { replace });
    const shown = await navigation.applyRoute(embedded, target);
    if (!shown || revision !== routeRevision) return false;
    if (frameHash(shown) !== frameHash(embedded)) {
      selectedNative = nativeRoutes[shown.area] = shown;
      commit(hostRoute(route.area, shown), { replace: true });
    }
    if (restorePosition) navHistory.restoreScroll(shown);
    return true;
  }

  async function apply(requested, target, { replace = false, restorePosition: askedRestore = false } = {}) {
    // 古い呼び出しが渡す account の住所は、設定のプロフィールのページへ読み替える
    let route = requested?.area === 'account' || requested?.area === 'settings' ? currentFrameRoute(requested) : requested;
    if (!route) return false;
    // 通知の画面の中で開いた会話・チャンネル（通知の行・探す・戻る）は、領域を離れず右の画面として出す。左の列の会話・チャンネルのタブを押したときだけ離れる
    const host = frame().route.area;
    if (nativeArea(route.area) && hostedArea(host) && !target?.tabButton) route = hostRoute(host, route);
    const revision = ++routeRevision;
    const navigation = getNativeNavigation?.();
    const restorePosition = askedRestore || target?.restorePosition === true || target?.navHistory === true || Boolean(target?.tabButton);
    if (hostedArea(route.area)) return applyHosted(route, target, { replace, restorePosition }, revision);
    if (!nativeArea(route.area)) navigation?.invalidate();
    if (settingsArea(route.area)) {
      const shown = showSettings(route);
      // 起動で設定の画面を開こうとしたが、Plus の状態が届く前でまだ出せないときは、届いてから開く
      if (!shown && restoring) pendingSettingsRoute = route;
      return shown;
    }
    if (!nativeArea(route.area)) {
      if (route.area !== 'pages' && !frame().areas.some(area => area.id === route.area)) return false;
      if (route.area === 'pages' && pagesClosed()) return false;
      if (!closeSettings()) return false;
      commit(route, { replace: replace || target?.replace === true });
      if (restorePosition) navHistory.restoreScroll(route);
      return true;
    }
    // Plus のブラウザーは、会話・Channels に入るときにホストへつなぐ（画面は同じ入口の中で出す）
    if (plusBrowser) enterHost?.();
    const address = nativeViewForRoute(route);
    if ((route.path.length && !address) || !closeSettings()) return false;
    if (navigation) {
      selectedNative = nativeRoutes[route.area] = route;
      commit(route, { replace });
      const shown = await navigation.applyRoute(route, restorePosition && navHistory.position(route) && !target?.uuid ? { ...target, anchor: navHistory.position(route) } : target);
      if (!shown || revision !== routeRevision) return false;
      if (frameHash(shown) !== frameHash(route)) {
        selectedNative = nativeRoutes[route.area] = shown;
        commit(shown, { replace: true });
      }
      if (restorePosition) navHistory.restoreScroll(shown);
      return true;
    }
    const native = getNativeView();
    changingNative = true;
    try { native.setTab(route.area); } finally { changingNative = false; }
    selectedNative = route;
    commit(route);
    if (address) void Promise.resolve(native.go(address)).catch(console.error);
    return true;
  }

  let restoreRevision = 0;
  async function restore(route, options, target) {
    const revision = ++restoreRevision;
    restoring = true;
    pendingSettingsRoute = null;
    try {
      const applied = await apply(route, target, { ...options, restorePosition: options?.restorePosition === true });
      // 設定の画面を開き直せたとき（record: true）だけ、適用できた後も住所を記録し直す
      if (revision === restoreRevision && (!applied || options?.record)) record(frame().route, true);
    } finally {
      if (revision === restoreRevision) restoring = false;
    }
    // ?msg= は一度だけ効かせる。開いた後は住所から外し、読み直しで同じ発言へ戻って光り直さないようにする
    if (target && revision === restoreRevision && location.hash.includes('?') && readFrameRoute(location.hash)) {
      history.replaceState(history.state, '', frameHash(frame().route));
    }
  }

  function navigate(route, target) {
    restoreRevision++;
    restoring = false;
    pendingSettingsRoute = null;
    if (!started) {
      started = true;
      if (!location.hash) record(frame().route, true);
    }
    return apply(route, target);
  }

  function noteNative(address) {
    // bot・ルーティンの経路にはホストの欄がないため、手元の同じ番号を履歴に残さない。
    if (isOtherHost(address?.hostId) && (address.botId || address.routineId)) {
      if (frame().route.area === 'chats') noteNative(null);
      return;
    }
    const tab = nativeTab();
    selectedNative = nativeRoutes[tab] = routeForNativeView(address, tab);
    const host = frame().route.area;
    // ワークスペース切り替えに伴う裏の会話の復元で、切り替え先のページ一覧から離れない。
    if (host === 'pages' && workspaceSwitchSnapshot().phase === 'loading') return;
    // 通知の画面にいるあいだは、右の画面が変わっても通知の領域の住所のまま（領域を離れない）
    if (hostedArea(host)) {
      if (!changingNative && !body.classList.contains('settings')) commit(hostRoute(host, selectedNative), { replace: !nativeReady });
      return;
    }
    if (!changingNative && !body.classList.contains('settings') && (nativeReady || nativeArea(frame().route.area))) {
      commit(selectedNative, { replace: !nativeReady });
    }
  }

  update({ narrow: narrow.matches, listOpen: listOpen() });
  // ブラウザー版のログアウト。ログインは入口の画面が受け持つので、ここには出さない（デスクトップ版は registerDesktopSettings が登録）
  // アカウントのメニューと、Plus の設定の契約の ctx.signOut が同じ口を使う（二重に送らない）
  let leaving = false;
  const signOut = () => {
    if (!plusBrowser || leaving) return;
    leaving = true;
    void signOutPlus(plusBrowser, { leave: url => location.assign(url), beforeLogout: beforeSignOut }).catch(error => {
      leaving = false;
      console.error(error);
    });
  };
  // プロフィール画像の変更・削除（web/plus-avatar.mjs）。保存できたら GET /session を読み直さず、表示の版だけ変える
  const avatarChanged = avatarVersion => {
    const plus = frame().plus;
    if (plus.connected && plus.avatarVersion !== undefined) syncPlus({ ...plus, avatarVersion });
  };
  if (plusBrowser) update({ accountActions: { signOut, avatar: browserAvatarActions(plusBrowser, { changed: avatarChanged }) } });
  // 本当に外へ出る行（運営者の画面・請求の戻り先・退会など）。デスクトップ版・埋め込みは既定のブラウザーへ、ブラウザー版はこの窓で移る
  const openLink = url => {
    if (desktopHost() || remoteBridge(window)?.shell === 'desktop' || window.top !== window) openExternalLink(url);
    else location.assign(url);
  };
  const unmount = mountAppFrame(byId('appFrameMount'), store, {
    outlets, translate: t, subscribeLanguage: onLanguageChange, nativeRailTabs: true, onListChange: setSidebar,
    onNavigate: (route, target) => { void navigate(route, target).catch(console.error); },
    onExternal: openLink, navHistory,
  });
  applyDom(outlets.header);
  applyDom(outlets.settingsHeader);
  applyDom(outlets.settingsBody);
  const tablist = byId('sideFace');
  const mark = byId('sideMark');

  for (const area of ['chats', 'channels']) {
    addressForTab(area).addEventListener('click', event => {
      if (getNativeNavigation?.()) {
        event.stopImmediatePropagation();
        if (frame().route.area !== area || area === 'channels') {
          void navigate(nativeRoutes[area], { tabButton: event.currentTarget }).catch(console.error);
        }
        if (!narrow.matches && !listOpen()) setSidebar(true);
        return;
      }
      if (nativeTab() === area) {
        if (!closeSettings()) {
          event.stopImmediatePropagation();
          return;
        }
        if (getNativeView) noteNative(getNativeView().current());
      }
      if (!narrow.matches && !listOpen()) setSidebar(true);
    }, true);
  }
  // ワークスペースを切り替えた: Channels の面で最後に開いた場所（前のワークスペースの bot・チャンネル・ルーティン）を忘れる。
  // 会話の面で切り替えてから Channels の面へ戻っても、前の bot を開き直さず、新しいワークスペースの一番上を開く
  // （web/channels/index.mjs の openWorkspaceTop。Channels の面にいれば、そこで開いた一番上がまた覚えられる）
  // 切り替えた窓には自分の答えとサーバーの知らせの両方が届く。2 回目で、切り替えの後に開いた場所（通知から開いた別の所のスレッド）を忘れないよう番号で捨てる
  let lastSwitchId = 0;
  document.addEventListener('pleiad:workspace-switched', (event) => {
    const switchId = event?.detail?.switchId;
    if (typeof switchId === 'number') {
      if (switchId <= lastSwitchId) return;
      lastSwitchId = switchId;
    }
    nativeRoutes.channels = emptyRoute('channels');
  });
  byId('railSearch').addEventListener('click', () => {
    if (closeSettings() && getNativeView) noteNative(getNativeView().current());
  }, true);
  byId('railRoutines').addEventListener('click', () => {
    if (closeSettings() && getNativeView) noteNative(getNativeView().current());
  }, true);
  new MutationObserver(() => {
    if (lastTab === nativeTab()) { paintOutlets(); return; }
    lastTab = nativeTab();
    if (getNativeView && (nativeReady || nativeArea(frame().route.area)) && closeSettings()) noteNative(getNativeView().current());
    else paintOutlets();
  }).observe(tablist, { attributes: true, attributeFilter: ['data-on'] });
  new MutationObserver(records => {
    for (const node of records.flatMap(record => Array.from(record.addedNodes))) {
      if (!(node instanceof Element)) continue;
      const button = node.matches('#appAreaOpener') ? node : node.querySelector('#appAreaOpener');
      if (!button) continue;
      if (button.hasAttribute('data-frame-adopted')) continue;
      button.dataset.frameAdopted = '';
      adoptOpenSidebar(button);
      applyDom(button);
    }
  }).observe(outlets.body, { childList: true, subtree: true });
  const unsubscribe = store.subscribe((next, previous) => {
    if (next.frame.areas !== previous.frame.areas || next.frame.settings !== previous.frame.settings || next.frame.nativeLists !== previous.frame.nativeLists) {
      if (!settingsArea(frame().route.area) && !nativeArea(frame().route.area) && frame().route.area !== 'pages' &&
          !next.frame.areas.some(area => area.id === frame().route.area)) commit(selectedNative, { replace: true });
      else paintOutlets();
    }
  });
  // ホストの種類は、つないだ後に分かる。開いているページ・タブが出ないホストになったら、近いページ・先頭のタブへ移る
  subscribeSettingContext(() => {
    const route = frame().route;
    if (!settingsArea(route.area)) return;
    const path = resolveSettings(route.path, route.hostId);
    if (path && path.join('/') !== route.path.join('/')) showSettings({ ...route, path }, { replace: true });
  });
  window.addEventListener('popstate', () => {
    if (!started) return;
    navHistory.notePopstate();
    const route = readFrameRoute(location.hash);
    const target = messageTarget(route, location.hash);
    void restore(route, { restorePosition: !target }, target).catch(console.error);
  });
  const goBack = () => { if (navHistory.canBack()) { history.back(); return true; } return false; };
  const goForward = () => { if (navHistory.canForward()) { history.forward(); return true; } return false; };
  // PC 版へ渡された組織のリンク（pleiad://open?workspace=…&hash=…）。組織へ切り替えてから、その画面を開く
  // PC 版は押されたリンクを window.__pleiadOpenLinks へ積み、イベントで知らせる（desktop/main.cjs の dispatchOpenLink）。
  // 画面の準備より先に届いたものも、ここを組んだ時に取り出す（待つ時間の見込みを置かない）
  const openQueuedLinks = () => {
    for (const { workspace, hash } of window.__pleiadOpenLinks?.splice(0) ?? []) {
      if (typeof hash !== 'string' || !readFrameRoute(hash)) continue;
      void (async () => {
        if (workspace) await enterWorkspace(workspace);
        await navigate(readFrameRoute(hash));
      })().catch(console.error);
    }
  };
  window.addEventListener('pleiad:open-link', openQueuedLinks);
  openQueuedLinks();
  window.addEventListener('pleiad:frame-nav', event => {
    if (event?.detail === 'back') goBack();
    else if (event?.detail === 'forward') goForward();
  });

  const frameApi = {
    dispose() { unsubscribe(); unmount(); },
    settingsChanged, noteNative, listOpen, navigate,
    canGoBack: () => navHistory.canBack(), goBack,
    canGoForward: () => navHistory.canForward(), goForward,
    async openPlusBrowserSettings(section, kind, tenantId, tab) {
      // 契約があり、その項目が開けるときは、別の画面へ移らず枠の中で開く。無い・開けないときは今までどおり。
      // 請求・組織の項目は、画面を読み込んだときに Plus が決めた組織に結び付き、ここから組織を替えられない。組織を名指しされたとき
      // （作ったばかりの組織の支払い）は枠の中で開かず、その組織を付けた行き先へ移る（別の組織の支払いの画面を出さない）。
      // ストレージの項目は今までどおり枠の中で開く（Plus の画面の中でワークスペースを選び直せる）
      const named = Boolean(tenantId) && section !== 'storage';
      const entry = named ? null : plusSectionEntryId(contractEntries(), section, kind, tab);
      if (entry && await navigate({ area: 'settings', path: entry.split('/') })) return;
      const [pageId, viewId] = settingsParent.area === 'pages' ? settingsParent.path : [];
      const url = await plusSettingsDestination(plusBrowser, section, {
        origin: location.origin, pageId, viewId, kind, tenantId, tab,
        theme: root.dataset.theme ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'),
      });
      location.assign(url);
    },
    // Plus の設定の契約の ctx（web/ui/frame/PlusSettingsEntry.tsx）に渡す口
    close() { byId('backToChat')?.click(); },
    /** http(s) だけを開く。ユーザー名・パスワード付きや別の形（javascript: など）は黙って捨てる */
    openExternal(url) {
      const href = externalUrl(url, location.href);
      if (href) openLink(href);
      else console.error('Refused to open a non-http(s) link from Plus settings');
    },
    signOut,
    /** 表示名を保存できた通知（ctx.profileChanged）。GET /session は読み直さず、アカウントの表示をすぐ変える。ログインしていなければ何もしない */
    profileChanged(displayName) {
      const name = validDisplayName(displayName);
      if (name && frame().plus.connected) syncPlus({ ...frame().plus, displayName: name });
    },
    /** 契約の項目のうち、枠に登録されているもの（読み込みのあと・開始の前に、起動の URL の解釈へ渡す） */
    settingsEntryIds: contractIds,
    settingsContractEntries: contractEntries,
    /** 設定のページを今開けるか（開くときの判定そのもの）。開けない行き先の行を出さない画面が使い、subscribe で追いつく */
    canOpenSettings: visibleSettings,
    /** Plus の設定の本文から、設定のほかのページを開く（ctx.open）。その節・タブが無い・今は開けないときは、何もせず false */
    openSettingsPath(target) {
      const path = target.split('/').filter(Boolean);
      const place = settingsAt(path);
      if (!place || place.page.hidden || !place.exact) return false;
      void navigate({ area: 'settings', path: place.path }).catch(console.error);
      return true;
    },
    /** 設定のそのページ（'ページ/タブ' と書けばそのタブ）を開いているか */
    settingsPageOpen(id) {
      const place = settingsArea(frame().route.area) ? settingsAt(frame().route.path) : undefined;
      return Boolean(place) && (place.page.id === id || `${place.page.id}/${place.tab}` === id);
    },
    subscribe: listener => store.subscribe(listener),
    /** 起動の URL が指す契約の項目を、最初の画面として開く（start の前だけ）。開けなければ false で、今までどおりの最初の画面 */
    startAtSettings(id) {
      const path = id.split('/');
      const place = contractIds().includes(path[0]) ? settingsAt(path) : undefined;
      if (started || !place || place.page.hidden || !place.exact) return false;
      initial = { area: 'settings', path };
      keepSettingsParent = true;
      return true;
    },
    syncList() {
      const open = listOpen();
      if (frame().listOpen !== open || frame().narrow !== narrow.matches) update({ listOpen: open, narrow: narrow.matches });
      if (!open && !narrow.matches) {
        mark.title = t('app.openSidebarTitle', { key: shortcutLabel('B') });
        paintOpenSidebar(mark, counts, t);
      } else {
        mark.setAttribute('aria-label', 'Pleiad');
        mark.removeAttribute('title');
        mark.querySelector('.side-mark')?.remove();
      }
    },
    attention(next) {
      counts = next;
      // 通知の画面の「すべて既読」は、一覧に出ない会話・チャンネルの未読の点だけが残るときも押せる
      const unread = (next?.unread ?? 0) > 0;
      if (Boolean(frame().attentionUnread) !== unread) update({ attentionUnread: unread });
    },
    plus(status, settings) {
      const available = Boolean(status && status.available !== false);
      const connected = available && Boolean(status.signedIn);
      const email = connected ? status.account?.email ?? status.email ?? '' : '';
      // 表示名（GET /session・GET /v1/account の displayName）。無い・不正な値（古い Plus の応答）は持たず、表示はメールの @ より前（personName）
      const displayName = connected ? validDisplayName(status.account?.displayName) : undefined;
      const operator = connected && (status.account?.operator === true || status.operator === true);
      const account = connected ? status.uid ?? email : null;
      // プロフィール画像の版（GET /v1/account・GET /session の avatarVersion）。返さない古い Plus では欄ごと持たない（画像の入口を出さない）
      const uid = connected && typeof status.uid === 'string' ? status.uid : undefined;
      const avatarVersion = uid ? avatarVersionOf(status.account?.avatarVersion) : undefined;
      const avatar = avatarVersion !== undefined ? { uid, avatarVersion, googlePhoto: status.account?.googlePhoto === true } : {};
      if (account !== plusAccount) pendingPlusNavigation = null;
      settings ??= account !== null && account === plusAccount ? frame().plus.settings : undefined;
      plusAccount = account;
      // 状態が最初に届いたときだけ、同じ値でも「ページを閉じるか」を見直す
      const learned = status != null && !plusKnown;
      if (status != null) plusKnown = true;
      syncPlus({ available, connected, email, ...(displayName && { displayName }), operator, settings, ...avatar }, learned);
      if (connected && loadPlusNavigation && !settings && !pendingPlusNavigation) {
        const pending = pendingPlusNavigation = loadPlusNavigation();
        void pending.then(settings => {
          if (pendingPlusNavigation === pending) syncPlus({ ...frame().plus, settings });
        }).catch(() => {}).finally(() => {
          if (pendingPlusNavigation === pending) pendingPlusNavigation = null;
        });
      }
    },
    /**
     * つないだホスト（PC）が報せる Plus の状態（sidebar-drawer の paintSideFoot）。デスクトップではそのまま plus() と同じ。
     * ブラウザー版のログインはこの端末のセッション（GET /session）が正本で、PC の状態（別のアカウント・未ログイン・取れない）は
     * 枠の状態にしない。入れると、会話・チャンネルでホストへつないだ瞬間にログインが外れ、左の列からページの入口が消える。
     */
    hostPlus(status) {
      if (!plusBrowser) frameApi.plus(status);
    },
    startLocal() {
      // 画面の下ごしらえの後に URL の # が変わっていることがある（ほかの入口から直接開いたとき）。
      // 最初に読んだ行き先ではなく、今の # を開く（でないと下の start が古い行き先で # を上書きする）。
      const route = readFrameRoute(location.hash) ?? initial;
      if (plusBrowser || !route || nativeArea(route.area)) return;
      if (settingsArea(route.area)) {
        if (!resolveSettings(route.path, route.hostId)) return;
      } else if (route.area !== 'pages' && !frame().areas.some(area => area.id === route.area)) return;
      started = true;
      void restore(route).catch(console.error);
    },
    start({ nativeAlreadyRestored = false } = {}) {
      nativeReady = true;
      if (started) return;
      started = true;
      // Pages・設定から始めても、土台のホストへはつなぐ（PC の窓を戻すには、接続の元のセッションが要る。Bot・Pages・設定もこのホストに働く）
      const route = readFrameRoute(location.hash) ?? initial;
      const target = messageTarget(readFrameRoute(location.hash), location.hash);
      if (plusBrowser && route && !nativeArea(route.area)) enterHost?.();
      if (getNativeNavigation?.()) {
        // 復元済みとして扱うのはチャットだけ。止まったまま読み込んだチャンネルは、まだ誰も開いていない（定義は保存先から読める）
        if (nativeAlreadyRestored && !target && (!route || route.area === 'chats')) {
          commit(selectedNative, { replace: true });
          return;
        }
        const next = route ?? (location.hash ? selectedNative : readLegacyFrameRoute(personStorage()));
        void restore(next, { replace: true }, target).catch(console.error);
        return;
      }
      if (route && !(nativeAlreadyRestored && nativeArea(route.area))) void restore(route).catch(console.error);
      else commit(selectedNative, { replace: true });
    },
  };
  return frameApi;
}

export function createFrameTheme({ onChange }) {
  const THEMES = ["auto", "light", "dark"];

  function applyTheme(mode) {
    const m = THEMES.includes(mode) ? mode : "auto";
    if (m === "auto") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = m;
    try { localStorage.setItem("pleiad-theme", m); } catch { /* 保存できなくても動く */ }
    paintShellTheme();
    // 会話の Chrome のファイルのページと右パネルの iframe も同じ配色にする（browserUnify を返す本体だけ）
    onChange(m);
  }

  /**
   * モバイル版の殻へ、今の配色が暗いかと、画面の上端・下端の地の色を知らせる。殻は状態バー・ナビゲーションバーの下に画面を描かず
   * （2026-09-24）、バーをこの色で塗り、記号の明暗を合わせる（mobile/android の HostActivity）。古い殻には口が無いので黙って何もしない
   */
  let shellThemeSent = "";
  function paintShellTheme() {
    const setTheme = remoteBridge(window)?.setTheme;
    if (typeof setTheme !== "function") return;
    const m = document.documentElement.dataset.theme;
    const dark = m === "dark" || (m !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
    const colors = { top: edgeColor(0), bottom: edgeColor(innerHeight - 1) };
    const key = JSON.stringify([dark, colors]);
    if (key === shellThemeSent) return;
    shellThemeSent = key;
    try { setTheme(dark, colors); } catch { /* 殻が受けなくても画面は動く */ }
  }

  /** 画面の横の中ほど、高さ y にある地の色（#rrggbb）。透ける面（幕など）は飛ばして下の面を見る */
  function edgeColor(y) {
    for (let node = document.elementFromPoint(innerWidth / 2, y); node; node = node.parentElement) {
      const c = getComputedStyle(node).backgroundColor.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/);
      if (c && (c[4] === undefined || Number(c[4]) >= 1)) return `#${c.slice(1, 4).map(n => Number(n).toString(16).padStart(2, "0")).join("")}`;
    }
    return "";
  }

  /** 地の色が変わりうるとき（脇・設定の開閉、幅の変化、動きの終わり）に、次の描画で送り直す。送るのは変わったときだけ */
  function watchShellTheme() {
    if (typeof remoteBridge(window)?.setTheme !== "function") return;
    let frame = 0;
    const soon = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; paintShellTheme(); }); };
    const watch = new MutationObserver(soon);
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme"] });
    watch.observe(document.body, { attributes: true, attributeFilter: ["class"] });
    addEventListener("resize", soon);
    document.addEventListener("transitionend", soon);
    soon();
  }

  function savedTheme() {
    try { return localStorage.getItem('pleiad-theme') ?? 'auto'; } catch { return 'auto'; }
  }

  function initTheme() {
    applyTheme(savedTheme());
    // 自動のときは OS の明暗が変わると面の色も変わる。窓のボタンの地も追いかける
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", paintShellTheme);
  }

  return { applyTheme, savedTheme, initTheme, watchShellTheme };
}
