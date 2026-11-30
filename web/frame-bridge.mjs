// Connect the React shell to the existing drawer, view address and settings controllers.
import { mountAppFrame } from './generated/react.mjs';
import { applyDom, onLanguageChange, t } from './i18n.mjs';
import { desktopHost, openExternalLink } from './link-open.mjs';
import { adoptOpenSidebar, paintOpenSidebar } from './open-sidebar-mark.mjs';
import { shortcutLabel } from './keyboard.mjs';
import { frameHash, nativeViewForRoute, readFrameRoute, routeForNativeView } from './frame-routes.mjs';
import { accountSettings, frameSettings, plusSettings, settingsPages } from './frame-settings.mjs';

const byId = id => document.getElementById(id);
const settingsArea = area => area === 'settings' || area === 'account';
const nativeArea = area => area === 'chats' || area === 'channels';
const emptyRoute = area => ({ area, path: [] });
const addressForTab = id => byId(id === 'chats' ? 'faceChats' : 'faceChannels');

export function setupFrame(store, { setSidebar, getSettings, getNativeView, openPlus }) {
  const root = document.documentElement;
  const body = document.body;
  const narrow = matchMedia('(max-width:700px)');
  const initial = readFrameRoute(location.hash);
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
  let selectedNative = emptyRoute(lastTab), settingsParent = selectedNative;
  let counts = {};
  // Plus の状態が最初に届くまでは「ログインしていない」と見分けがつかない。届いてからだけ、ページの画面を閉じる。
  // （ログアウト中は起動のときに状態の知らせが来ない。ログアウトの知らせを受けたあとから閉じられる。左の列は、知らせが来るまでは出さない）
  // 画面からページへ届く道（pagesReady）がまだ無い間は、ログインしていてもページを出さない。
  let plusKnown = false;
  const pagesClosed = () => !frame().pagesReady || (plusKnown && !frame().plus.connected);
  const nativeTab = () => byId('sideFace').dataset.on ?? 'chats';
  const visibleSettings = id => {
    const row = settingsPages.find(([key]) => key === id);
    const entry = frame().settings.find(item => item.id === id);
    if (plusSettings.has(id)) return frame().plus.connected && (id !== 'operator' || frame().plus.operator);
    if (entry?.requiresPlus && !frame().plus.connected) return false;
    return row ? !byId(row[1]).hidden : Boolean(entry);
  };

  function record(route, replace = false) {
    if (!started || (!replace && restoring) || (location.hash && !readFrameRoute(location.hash))) return;
    const hash = frameHash(route);
    if (location.hash !== hash) history[replace ? 'replaceState' : 'pushState'](history.state, '', hash);
  }

  function commit(route, { replace = false } = {}) {
    if (frameHash(route) !== frameHash(frame().route)) update({ route });
    paintOutlets();
    record(route, replace);
  }

  function paintOutlets() {
    const { route, areas, settings, nativeLists } = frame();
    const extension = areas.find(area => area.id === route.area);
    const settingsOpen = settingsArea(route.area);
    const custom = !settingsOpen && (!nativeArea(route.area) || Boolean(extension?.Body));
    body.classList.toggle('app-area-open', custom);
    body.classList.toggle('frame-custom-area', custom && !nativeArea(route.area));
    body.classList.toggle('frame-list-replaced', Boolean(extension?.List || nativeLists?.[route.area]));
    body.classList.toggle('frame-settings-replaced', settingsOpen && Boolean(settings.find(entry => entry.id === route.path[0])?.Body));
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

  function settingsChanged(id) {
    if (changing) return;
    const current = frame().route;
    if (!id) {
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
    const area = accountSettings.has(id) ? 'account' : 'settings';
    if (current.area !== area || current.path[0] !== id) commit({ area, path: [id] });
  }

  function showSettings(route) {
    const settings = getSettings();
    const id = route.path[0] ?? (route.area === 'account' ? 'local-account' : 'setup');
    if (!visibleSettings(id)) return false;
    const row = settingsPages.find(([key]) => key === id);
    if (!settingsArea(frame().route.area)) settingsParent = frame().route;
    const wasOpen = settings.isOpen();
    changing = true;
    try {
      if (!settings.open(row ? id : 'setup')) return false;
      if (!row) byId('settingsView').setAttribute('aria-labelledby', `frame-setting-${id}`);
      if (id === 'plus' && !wasOpen) openPlus();
      if (restoring && row && !frameSettings.includes(id)) byId(row[1]).click();
    } finally {
      changing = false;
    }
    if (narrow.matches) setSidebar(false);
    else if (!listOpen()) setSidebar(true);
    commit({ ...route, path: [id, ...route.path.slice(1)] });
    return true;
  }

  async function apply(route) {
    if (!route) return false;
    if (settingsArea(route.area)) return showSettings(route);
    if (!nativeArea(route.area)) {
      if (route.area !== 'pages' && !frame().areas.some(area => area.id === route.area)) return false;
      if (route.area === 'pages' && pagesClosed()) return false;
      if (!closeSettings()) return false;
      commit(route);
      return true;
    }
    const address = nativeViewForRoute(route);
    if ((route.path.length && !address) || !closeSettings()) return false;
    const native = getNativeView();
    changingNative = true;
    try { native.setTab(route.area); } finally { changingNative = false; }
    selectedNative = route;
    commit(route);
    if (address) void Promise.resolve(native.go(address)).catch(console.error);
    return true;
  }

  async function restore(route) {
    restoring = true;
    try {
      if (!await apply(route)) record(frame().route, true);
    } finally {
      restoring = false;
    }
  }

  function noteNative(address) {
    const tab = nativeTab();
    selectedNative = routeForNativeView(address, tab);
    if (!changingNative && !body.classList.contains('settings') && (nativeReady || nativeArea(frame().route.area))) {
      commit(selectedNative, { replace: !nativeReady });
    }
  }

  update({ narrow: narrow.matches, listOpen: listOpen() });
  mountAppFrame(byId('appFrameMount'), store, {
    outlets, translate: t, subscribeLanguage: onLanguageChange, legacyNativeTabs: true, onListChange: setSidebar,
    onNavigate(route) {
      if (!started) {
        started = true;
        if (!location.hash) record(frame().route, true);
      }
      void apply(route).catch(console.error);
    },
    onExternal(url) {
      if (desktopHost() || window.plyRemote?.shell === 'desktop' || window.top !== window) openExternalLink(url);
      else location.assign(url);
    },
  });
  applyDom(outlets.header);
  applyDom(outlets.settingsHeader);
  applyDom(outlets.settingsBody);
  const tablist = byId('sideFace');
  const mark = byId('sideMark');

  for (const area of ['chats', 'channels']) {
    addressForTab(area).addEventListener('click', event => {
      if (nativeTab() === area) {
        if (!closeSettings()) {
          event.stopImmediatePropagation();
          return;
        }
        noteNative(getNativeView().current());
      }
      if (!narrow.matches && !listOpen()) setSidebar(true);
    }, true);
  }
  byId('railSearch').addEventListener('click', () => {
    if (closeSettings()) noteNative(getNativeView().current());
  }, true);
  byId('railRoutines').addEventListener('click', () => {
    if (closeSettings()) noteNative(getNativeView().current());
  }, true);
  new MutationObserver(() => {
    if (lastTab === nativeTab()) { paintOutlets(); return; }
    lastTab = nativeTab();
    if ((nativeReady || nativeArea(frame().route.area)) && closeSettings()) noteNative(getNativeView().current());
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
  store.subscribe((next, previous) => {
    if (next.frame.areas !== previous.frame.areas || next.frame.settings !== previous.frame.settings || next.frame.nativeLists !== previous.frame.nativeLists) {
      if (!settingsArea(frame().route.area) && !nativeArea(frame().route.area) && frame().route.area !== 'pages' &&
          !next.frame.areas.some(area => area.id === frame().route.area)) commit(selectedNative, { replace: true });
      else paintOutlets();
    }
  });
  window.addEventListener('popstate', () => {
    if (started) void restore(readFrameRoute(location.hash)).catch(console.error);
  });

  return {
    settingsChanged, noteNative, listOpen,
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
    attention(next) { counts = next; },
    plus(status) {
      const available = Boolean(status && status.available !== false);
      const connected = available && Boolean(status.signedIn);
      const email = connected ? status.account?.email ?? status.email ?? '' : '';
      const operator = connected && (status.account?.operator === true || status.operator === true);
      const before = frame().plus;
      const same = available === before.available && connected === before.connected && email === before.email && operator === before.operator;
      const learned = status != null && !plusKnown;
      if (status != null) plusKnown = true;
      if (same && !learned) return;
      if (!same) update({ plus: { available, connected, email, operator } });
      const route = frame().route;
      // ログインしていないとき、ページは左の列から消す。開いていたページの画面からは、直前の会話・チャンネルへ戻す
      if (route.area === 'pages' && pagesClosed()) { commit(selectedNative, { replace: true }); return; }
      if (same) return;
      if (settingsArea(route.area) && !visibleSettings(route.path[0])) {
        showSettings({ area: 'account', path: ['local-account'] });
      }
    },
    startLocal() {
      if (!initial || nativeArea(initial.area)) return;
      if (settingsArea(initial.area)) {
        const id = initial.path[0] ?? (initial.area === 'account' ? 'local-account' : 'setup');
        if (!visibleSettings(id)) return;
      } else if (initial.area !== 'pages' && !frame().areas.some(area => area.id === initial.area)) return;
      started = true;
      void restore(initial).catch(console.error);
    },
    start({ nativeAlreadyRestored = false } = {}) {
      nativeReady = true;
      if (started) return;
      started = true;
      if (initial && !(nativeAlreadyRestored && nativeArea(initial.area))) void restore(initial).catch(console.error);
      else commit(selectedNative, { replace: true });
    },
  };
}
