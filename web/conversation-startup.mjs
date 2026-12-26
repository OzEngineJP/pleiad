import { personStorage } from './person-storage.mjs';
import { remoteBridge } from './shell-bridge.mjs';
import { remoteInfo } from './remote-shell.mjs';
import { childRoute, restoredSession } from './child-route.mjs';
import { channelNoticeAddress } from './view-address.mjs';
import { isOwnHost } from './host-ref.mjs';

/** Restore the requested conversation without waiting for the sidebar when its root is known. */
export function restoreConversationAtStartup({
  wanted, initialRoute, initialAddress, firstSend = false, currentId, currentHostId, sessions, listReady, openGate, isDelegated,
  onFirstList, refreshList, loadThreadIndex, mobile, lazyNew = () => false, chatsVisible, newest, select, startNew,
  openHostSession = null, openNotification, historyFailed, disconnected, startFrame,
}) {
  const current = currentId();
  // クラウドを起こした初回送信中は、一覧がまだなくても新しい会話の欄。作成の返事でその会話を開く。
  const startup = !current && !firstSend && !listReady();
  const channels = startup && initialRoute?.area === 'channels';
  // 住所が会話・チャンネル以外の画面（Pages・設定・拡張）を指すときは、前回の会話の復元で上書きしない
  const explicitScreen = startup && Boolean(initialRoute) && initialRoute.area !== 'chats' && initialRoute.area !== 'channels';
  if (!wanted && (channels || explicitScreen)) startFrame();
  const address = startup && !channels && !explicitScreen ? initialAddress : null;
  const restore = current ?? address?.sessionId;
  const restoreHost = current ? currentHostId() : address?.hostId;
  const remote = restoreHost && !isOwnHost(restoreHost);
  const restored = restore && (remote ? restore : restoredSession(restore, sessions()));
  const notification = openGate.checkpoint();
  const wantedRemote = typeof wanted === 'object' && wanted !== null && Boolean(wanted.hostId && !isOwnHost(wanted.hostId));
  const channelNotice = typeof wanted === 'string' && channelNoticeAddress(wanted);
  async function openWanted() {
    if (!wantedRemote && !channelNotice && !listReady()) {
      // Known roots can open immediately. Children need the sidebar to find their parents.
      const wantedId = typeof wanted === 'string' ? wanted : wanted?.sessionId;
      const delegated = wantedId ? isDelegated(wantedId).catch(() => undefined) : Promise.resolve(false);
      const listed = Promise.resolve().then(() => listing);
      if (await Promise.race([delegated, listed]) !== false) {
        await listed;
        if (!listReady()) throw Error(disconnected());
      }
      if (notification.stale()) return;
    }
    await openNotification(wanted, { keepDrawer: true });
  }

  const open = remote && startup ? openHostSession ?? select : select;
  let opened = wanted ? openWanted()
    : restored ? open(restored, { hostId: restoreHost, reload: restored === current, keepDrawer: true, restoreAccess: true }) : null;
  opened?.catch(() => {});
  const bootSelection = currentId();
  const ticket = channelNotice ? null : openGate.checkpoint();
  onFirstList(startup && !explicitScreen && !opened && !wanted && chatsVisible() && mobile() ? listed => {
    if (ticket?.stale() || currentId()) return;
    const recent = newest(listed);
    if (!recent) return;
    opened = select(recent.id, { keepDrawer: true });
    opened.catch(() => {});
  } : null);
  loadThreadIndex();
  const listing = refreshList();

  async function openFallback() {
    const recent = mobile() ? newest() : null;
    if (recent) await select(recent.id, { keepDrawer: true });
    // ブラウザー版と、デスクトップ版の組織のワークスペース（lazyNew）は、開くだけでは「未送信」の会話をサーバーに作らない。
    // 新しい会話の欄を整えるだけで、最初の送信で作る。デスクトップ版の個人は今まで通り作る
    else {
      const lazy = await lazyNew();
      // ワークスペースを待つ間に開いた会話を、新しい欄で上書きしない。
      if (ticket?.stale() || currentId() !== bootSelection) return;
      await startNew({ keepDrawer: true, lazy });
    }
  }

  return listing.then(async () => {
    if (opened) {
      // The first list can reveal the parent of the conversation we just restored.
      const mayReroute = () => ticket && !ticket.stale() && currentId() === bootSelection;
      const child = !wanted && !remote && mayReroute() && childRoute(restore, sessions());
      if (child && bootSelection !== child.root) {
        await select(child.root, { keepDrawer: true });
      } else {
        await opened;
        if (!remote && mayReroute() && !wanted && historyFailed() && !sessions().some(row => row.id === restored)) {
          await openFallback();
        }
      }
    } else if (startup && !explicitScreen && !wanted && chatsVisible() && !ticket?.stale() && !currentId()) {
      await openFallback();
    }
    startFrame({ nativeAlreadyRestored: true });
  });
}

export function createConversationBootTitle(ports) {
  const {
    initialNativeRoute, initialNativeAddress,
  } = ports;

  // 前に開いていた会話の題を覚えておき、殻（スマホのアプリ）では接続を待つ間も、その題と骨組みを出す（「新しいセッション」を見せない）。
  const BOOT_TITLE_KEY = "pleiad-current-title";
  /** モバイル版の殻の中か（デスクトップ版のリモートの窓も plyRemote を持つので、殻の印まで見る） */
  const inMobileShell = () => remoteInfo(remoteBridge(window))?.shell === "mobile";
  function rememberTitle(id, title) {
    const value = JSON.stringify({ id, title });
    if (value === ports.rememberedTitle) return;
    ports.rememberedTitle = value;
    try { personStorage().setItem(BOOT_TITLE_KEY, value); } catch {}
  }
  function readBootTitle() {
    try {
      const saved = initialNativeRoute?.area === 'chats' ? initialNativeAddress?.sessionId : null;
      const rec = JSON.parse(personStorage().getItem(BOOT_TITLE_KEY) ?? "null");
      return saved && rec?.id === saved && typeof rec.title === "string" && rec.title ? { id: saved, title: rec.title } : null;
    } catch { return null; }
  }

  return {
    inMobileShell, rememberTitle, readBootTitle,
  };
}
