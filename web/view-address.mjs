// いま見ている場所のアドレス（会話・チャンネル・スレッド・投稿・bot のページ・ルーティン）を 1 つの形にまとめる。
// 開く口（通知の一覧・脇の検索・脇の行・スレッドの開閉）はここの go() を通し、見ている場所は note() で控えて
// 再読み込みでも戻れるように URL へ残す。前の版で localStorage に保存した場所は起動時の候補にする。
// アドレス: { channelId: 'home' | チャンネルの id, sessionId?, uuid?, threadId?, postId?, botId?, routineId? }
//   会話（一時チャットのスレッド）は channelId 'home' と sessionId。発言へ送るなら uuid。
//   スレッドは channelId と threadId。投稿へ送るなら postId。bot のページは botId、ルーティンは routineId。
// web/view-state.mjs（バックグラウンドの詳細の開閉の引き継ぎ）とは別物。
import { isHostId, isOtherHost } from './host-ref.mjs';
import { frameHash, nativeViewForRoute, readFrameRoute, routeForNativeView } from './frame-routes.mjs';

export const HOME = 'home';
export const VIEW_KEY = 'pleiad-view';
const BOT_VIEW_KEY = 'pleiad-bot-view';
const LEGACY_SESSION_KEY = 'pleiad-current';

const str = (v) => (typeof v === 'string' && v ? v : null);

// Native notifications carry a single destination string. The same address
// without the post identifies the viewport for presence and deduplication.
export function channelNoticeId({ channelId, threadId, postId } = {}) {
  return channelId ? `channel:${channelId}:${threadId ?? ''}:${postId ?? ''}` : null;
}

export function channelNoticeAddress(id) {
  const match = /^channel:([^:]+):([^:]*):([^:]*)$/.exec(id);
  if (!match) return null;
  const [, channelId, threadId, postId] = match;
  return toAddress({ channelId, threadId, postId });
}

/**
 * いろいろな形の行き先を 1 つの形にする。受けるもの: アドレスそのもの・通知の一覧の target（{ sessionId, uuid } / { channelId, threadId, postId }）・
 * channels:show の detail（{ kind: 'channel'|'bot'|'routine', id, threadId?, postId? }）。わからなければ null
 */
export function toAddress(input) {
  const base = addressOf(input);
  // 複数のホストの画面では、どのホストの場所かを hostId で持つ（無ければ今のホスト。通知・検索の行き先が渡す）。URL の経路には載せない（読み直しには保存値を使う）
  // HostId の形でない印（前の版が手元の印として保存した 'local' など）は「印なし」＝今のホストの意味に落とす
  return base && isHostId(input?.hostId) ? { ...base, hostId: input.hostId } : base;
}

function addressOf(input) {
  if (!input || typeof input !== 'object') return null;
  if (input.kind === 'bot' && str(input.id)) return { botId: input.id };
  if (input.kind === 'routine' && str(input.id)) return { routineId: input.id };
  if (input.kind === 'channel' && str(input.id)) input = { channelId: input.id, threadId: input.threadId, postId: input.postId };
  if (str(input.botId)) return { botId: input.botId };
  if (str(input.routineId)) return { routineId: input.routineId };
  if (str(input.sessionId)) return { channelId: HOME, sessionId: input.sessionId, ...(str(input.uuid) ? { uuid: input.uuid } : {}) };
  const channelId = str(input.channelId);
  if (!channelId || channelId === HOME) return channelId ? { channelId: HOME } : null;
  return { channelId, ...(str(input.threadId) ? { threadId: input.threadId } : {}), ...(str(input.postId) ? { postId: input.postId } : {}) };
}

/** 会話（一時チャットのスレッド）のアドレスか */
export const isSession = (a) => Boolean(a?.sessionId);

/** チャンネルの面で開くアドレスを channels:show の detail にする（一時チャットの流れは id 'home'）。会話なら null */
export function toShowDetail(a) {
  if (!a) return null;
  if (a.botId) return { kind: 'bot', id: a.botId };
  if (a.routineId) return { kind: 'routine', id: a.routineId };
  if (isSession(a) || !a.channelId) return null;
  if (a.channelId === HOME) return { kind: 'channel', id: HOME };
  return { kind: 'channel', id: a.channelId, ...(a.threadId ? { threadId: a.threadId } : {}), ...(a.postId ? { postId: a.postId } : {}) };
}

/** 残す形（着いた後に送る先 uuid・postId は残さない: 再読み込みで同じ発言へ送り直さない） */
export function storedAddress(a) {
  if (!a) return null;
  const { uuid, postId, ...rest } = a;
  return rest;
}

/** 同じ場所か（送る先の uuid・postId は見ない） */
export function sameAddress(a, b) {
  return JSON.stringify(storedAddress(a)) === JSON.stringify(storedAddress(b));
}

/** 残したアドレスを読む。workspaceId を渡したときは、別のワークスペースで保存された印を返さない */
export function readAddress(storage, { workspaceId = null } = {}) {
  try {
    const raw = JSON.parse(storage.getItem(VIEW_KEY) ?? 'null');
    if (workspaceId && raw?.workspaceId && raw.workspaceId !== workspaceId) return null;
    const saved = toAddress(raw);
    if (saved) return saved;
  } catch { /* 壊れていたら前の版の印へ */ }
  if (workspaceId) return null;
  try {
    const id = storage.getItem(LEGACY_SESSION_KEY);
    return id ? { channelId: HOME, sessionId: id } : null;
  } catch { return null; }
}

/** いま見ている場所を保存する（再読み込み・再起動で戻す。ほかのホストの会話も含む） */
export function writeAddress(storage, address, { workspaceId = null } = {}) {
  const saved = storedAddress(toAddress(address));
  if (!storage || !saved || saved.botId === 'new') return;
  try {
    storage.setItem(VIEW_KEY, JSON.stringify(workspaceId ? { ...saved, workspaceId } : saved));
    if (saved.channelId || saved.sessionId || saved.botId || saved.routineId) {
      storage.setItem('pleiad-side-tab', saved.sessionId || saved.channelId === HOME ? 'chats' : 'channels');
    }
  } catch { /* 保存できなくても画面は動く */ }
}

/** Used by the frame only when its URL has no explicit route. */
export function readLegacyFrameRoute(storage, { workspaceId = null } = {}) {
  let tab = 'chats';
  try {
    if (storage.getItem('pleiad-side-tab') === 'channels') tab = 'channels';
  } catch { /* Storage may be unavailable. */ }
  const saved = readAddress(storage, { workspaceId });
  const channels = saved && !saved.sessionId && saved.channelId !== HOME ? saved : (workspaceId ? null : readLegacyBotView(storage));
  return routeForNativeView(tab === 'channels' ? channels : saved, tab);
}

export function readLegacyBotView(storage) {
  try {
    return toAddress(JSON.parse(storage.getItem(BOT_VIEW_KEY) ?? 'null'));
  } catch { return null; }
}

/** Translate navigation intentions and apply routes selected by the frame. */
export function createNativeNavigation({ navigate, setTab, openSession, openChannels, onDisplayed, openHostView, openHostSession }) {
  let revision = 0;
  let disposed = false;
  return {
    open(input) {
      if (disposed) return;
      const address = toAddress(input);
      if (!address) return;
      // ほかのホストの場所は URL の経路に載せない（読み直しには保存値を使う）。URL を通さず、ホストを添えて直接開く
      if (isOtherHost(address.hostId)) {
        const opened = openHostView?.(address);
        if (opened !== undefined) return opened;
        // ほかのホストの会話も URL を通さない（URL の経路はホストを持たず、手元の同じ id の会話を開いてしまう）
        if (address.sessionId && openHostSession) return openHostSession(address);
      }
      const tab = address.sessionId || address.channelId === HOME ? 'chats' : 'channels';
      const restorePosition = input?.restorePosition === true;
      return navigate(routeForNativeView(address, tab), { uuid: address.uuid, postId: address.postId, ...(restorePosition ? { restorePosition: true } : {}) });
    },
    async applyRoute(route, { uuid, postId, tabButton, hostId } = {}) {
      if (disposed || (route.area !== 'chats' && route.area !== 'channels')) return false;
      const address = toAddress(nativeViewForRoute(route));
      if (route.path.length && !address) return false;
      const attempt = ++revision;
      const current = () => attempt === revision && !disposed;
      setTab(route.area, { quiet: true, button: tabButton });
      const outcome = route.area === 'channels'
        ? await openChannels(toShowDetail(address), postId ?? null)
        : address && await openSession({ ...address, ...(uuid ? { uuid } : {}), ...(hostId ? { hostId } : {}) });
      if (!current() || outcome === false) return false;
      const displayed = toAddress(outcome) ?? address ?? (route.area === 'chats' ? { channelId: HOME } : null);
      const displayedRoute = routeForNativeView(displayed, route.area);
      onDisplayed?.(displayed, displayedRoute);
      return displayedRoute;
    },
    invalidate() { revision++; },
    dispose() { disposed = true; revision++; },
  };
}

export function createClientNativeRoutes(ports) {
  const { frame, state } = ports;
  const getStorage = () => {
    if (typeof ports.storage === 'function') return ports.storage();
    if (ports.storage) return ports.storage;
    try { return globalThis.localStorage ?? null; } catch { return null; }
  };
  const workspaceIdOf = () => {
    if (typeof ports.workspaceId === 'function') return ports.workspaceId();
    if (!ports.plusBrowser) return null;
    try {
      const q = new URLSearchParams(location.search ?? '');
      return str(q.get('workspace') ?? q.get('tenant'))?.toLowerCase() ?? null;
    } catch { return null; }
  };
  const explicitHostId = (() => {
    try {
      const q = new URLSearchParams(location.search ?? '');
      const id = str(q.get('host') ?? q.get('hostId'));
      return isHostId(id) ? id : null;
    } catch { return null; }
  })();
  const explicitFrameRoute = readFrameRoute(location.hash);
  const initialWorkspaceId = workspaceIdOf();
  const initialStorage = getStorage();
  const savedView = !explicitFrameRoute && !location.hash && initialStorage ? readAddress(initialStorage, { workspaceId: initialWorkspaceId }) : null;
  const initialNativeRoute = explicitFrameRoute ?? (location.hash || !initialStorage ? null : readLegacyFrameRoute(initialStorage, { workspaceId: initialWorkspaceId }));
  const routeAddress = initialNativeRoute && nativeViewForRoute(initialNativeRoute);
  const initialNativeAddress = routeAddress
    ? { ...routeAddress, ...((!routeAddress.hostId && (explicitHostId || savedView?.hostId)) ? { hostId: explicitHostId || savedView.hostId } : {}) }
    : (savedView?.hostId && savedView?.sessionId ? savedView : null);

  function reloadView() {
    const address = ports.nativeAddress;
    const area = readFrameRoute(location.hash)?.area;
    // 他のホストの会話では URL に前の場所が残る。読み直す直前にだけ外し、保存した会話から開く。
    if (state.current && address?.sessionId === state.current && isOtherHost(address.hostId) && (!location.hash || area === 'chats' || area === 'channels')) {
      const storage = getStorage();
      const options = { workspaceId: workspaceIdOf() };
      writeAddress(storage, address, options);
      if (location.hash && sameAddress(readAddress(storage, options), address)) {
        history.replaceState(history.state, '', location.pathname + location.search);
      }
    }
    location.reload();
  }

  function noteNativeAddress(view) {
    const address = toAddress(view);
    ports.nativeAddress = address;
    const remote = isOtherHost(address?.hostId);
    const storage = getStorage();
    const workspaceId = workspaceIdOf();
    if (address && storage) {
      if (remote || ports.plusBrowser || workspaceId || !isSession(address)) {
        writeAddress(storage, address, { workspaceId });
      } else {
        try {
          storage.removeItem?.(VIEW_KEY);
          storage.setItem(LEGACY_SESSION_KEY, address.sessionId);
          storage.setItem('pleiad-side-tab', 'chats');
        } catch { /* 保存できなくても画面は動く */ }
      }
    }
    // ほかのホストの画面は URL・戻るの履歴・lastChannelAddress に載せない（再読み込みや戻るでこの PC の別 id を開かない。U-4-3 修正 3）
    if (!remote) {
      const channel = toShowDetail(address);
      if (channel && channel.id !== 'home' && channel.id !== 'new') ports.lastChannelAddress = channel;
      frame.noteNative(address);
    }
    const visibleSession = address?.sessionId
      ?? (address?.channelId && address.channelId !== HOME ? ports.channelsUi?.panelSession?.() : null)
      ?? null;
    ports.panels?.browserDestinationChanged?.(visibleSession);
  }
  /**
   * ワークスペースを切り替えた。bot の面の最後の場所の記憶（lastChannelAddress・pleiad-bot-view と、bot・チャンネル・ルーティンを指す pleiad-view）を消す。
   * 会話を指す pleiad-view は、切り替えが開き直す会話で書き替わるので残す
   */
  function forgetChannelViews() {
    ports.lastChannelAddress = null;
    const storage = getStorage();
    if (!storage) return;
    try {
      storage.removeItem?.(BOT_VIEW_KEY);
      const saved = toAddress(JSON.parse(storage.getItem(VIEW_KEY) ?? 'null'));
      if (saved && !isSession(saved) && saved.channelId !== HOME) storage.removeItem?.(VIEW_KEY);
    } catch { /* 消せなくても、開く前に今のワークスペースのものか確かめる（web/channels/index.mjs） */ }
  }
  const nativeNavigation = createNativeNavigation({
    navigate: frame.navigate,
    setTab: (tab, options) => ports.channelsUi.setTab(tab, options),
    openSession: async ({ sessionId, uuid, hostId }) => {
      await ports.openFromSearch(sessionId, uuid ? { uuid, role: 'assistant', query: '', speaker: 'assistant' } : null, hostId ?? null);
      return state.current ? { sessionId: state.current, ...(hostId ? { hostId } : {}) } : false;
    },
    openChannels: (detail, postId) => ports.channelsUi.show(detail, postId),
    // ほかのホストのチャンネル・bot・ルーティン（U-4-3）。そのホストの口へ開く（web/channels/index.mjs の viewHostId）
    openHostView: (address) => {
      const detail = toShowDetail(address);
      if (!detail) return undefined;   // 会話は openHostSession が開く
      return ports.channelsUi?.show?.({ ...detail, hostId: address.hostId });
    },
    // ほかのホストの会話（bot のページの記憶・通知の発言など）。脇の一覧のほかのホストの行と同じ道（Chats の面へ移し、openFromSearch にホストを渡す）
    openHostSession: ({ sessionId, uuid, hostId }) => {
      ports.channelsUi?.setTab?.('chats');
      return ports.openFromSearch(sessionId, uuid ? { uuid, role: 'assistant', query: '', speaker: 'assistant' } : null, hostId);
    },
    onDisplayed: noteNativeAddress,
  });

  return { initialNativeRoute, initialNativeAddress, noteNativeAddress, reloadView, forgetChannelViews, nativeNavigation };
}

const FRAME_PREFIX = '#pleiad/';
const CHANNELS_ROOT = { area: 'channels' };

/** 共通画面枠から渡される、復号済みの Channels の経路。 */
export function channelAddressForPath([kind, id, threadId, ...extra]) {
  if (extra.length || [kind, id, threadId].includes('')) return null;
  if (!kind) return CHANNELS_ROOT;
  if (!id) return null;
  if (kind === 'channel') return toAddress({ channelId: id, threadId });
  if (!threadId && (kind === 'bot' || kind === 'routine')) return toAddress({ kind, id });
  return null;
}

function addressFromHash(hash) {
  if (!hash.startsWith(FRAME_PREFIX)) return null;
  const route = readFrameRoute(hash);
  if (!route) return null;
  if (route.area === 'channels' && !route.path.length) return CHANNELS_ROOT;
  if (route.area === 'chats' && !route.path.length) return { channelId: HOME };
  return toAddress(nativeViewForRoute(route));
}

function addressHash(address) {
  const tab = address.sessionId || address.channelId === HOME ? 'chats' : 'channels';
  return frameHash(routeForNativeView(address, tab));
}

export function createViewAddress({ storage, openSession, openChannels, location, history, onChange = () => {} }) {
  let current = null;
  let initialPending = true;
  const route = addressFromHash(location.hash);
  const savedAddress = readAddress(storage);
  const hasFrameUrl = location.hash.startsWith(FRAME_PREFIX);
  const initialAddress = route ?? (hasFrameUrl ? null : savedAddress);
  let initialTab = 'chats';
  if (route) initialTab = addressHash(route).startsWith(FRAME_PREFIX + 'chats') ? 'chats' : 'channels';
  else if (!hasFrameUrl) {
    try { if (storage.getItem('pleiad-side-tab') === 'channels') initialTab = 'channels'; }
    catch { /* 開いていた面を確認できなければチャットから始める。 */ }
  }
  const isBotView = (a) => Boolean(a?.botId && a.botId !== 'new' || a?.routineId || a?.channelId && a.channelId !== HOME);
  let lastBot = savedAddress;
  if (!isBotView(lastBot)) lastBot = null;
  try {
    const saved = toAddress(JSON.parse(storage.getItem(BOT_VIEW_KEY) ?? 'null'));
    if (isBotView(saved)) lastBot = saved;
  } catch { /* 保存先を読めなくても開ける */ }
  return {
    initialAddress,
    initialTab,
    get current() { return current; },
    get lastBot() { return toShowDetail(lastBot); },
    start(wanted) {
      if (!initialPending) return null;
      initialPending = false;
      const detail = toShowDetail(initialAddress);
      if (!wanted && (initialAddress === CHANNELS_ROOT || detail && detail.id !== HOME && initialTab !== 'chats')) void this.go(initialAddress);
      return initialAddress;
    },
    /** 行き先へ開く。開けないもの（形がわからない）は何もしない */
    go(input) {
      if (input === CHANNELS_ROOT) return openChannels(null, null);
      const a = toAddress(input);
      if (!a) return undefined;
      if (isSession(a)) return openSession(a);
      const detail = toShowDetail(storedAddress(a));
      return detail ? openChannels(detail, a.postId ?? null) : undefined;
    },
    restore() {
      const address = addressFromHash(location.hash);
      if (!address) return undefined;
      current = address;
      if (isBotView(address)) lastBot = address;
      return this.go(address);
    },
    /** 見ている場所が替わった（開いた側が知らせる）。残す */
    note(input) {
      const a = toAddress(input);
      if (!a || isOtherHost(a.hostId) || sameAddress(a, current)) return;
      current = storedAddress(a);
      const hash = addressHash(current);
      const previous = addressFromHash(location.hash);
      if (history && hash !== location.hash) {
        if (previous) history.pushState(history.state, '', hash);
        else if (!location.hash.startsWith(FRAME_PREFIX)) history.replaceState(history.state, '', hash);
      }
      if (isBotView(current)) lastBot = current;
      onChange(current);
    },
  };
}
