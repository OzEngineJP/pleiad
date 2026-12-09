import { remoteInfo } from './remote-badge.mjs';
import { childRoute, restoredSession } from './child-route.mjs';
import { channelNoticeAddress } from './view-address.mjs';

/**
 * Restore the requested conversation without waiting for the sidebar when its root is known.
 * initialRoute/initialAddress は最初の ready でだけ渡る（再接続では今見ている会話を起動時の会話へ戻さない）。
 * hasDraft は新しい会話の欄（startNew が作った予約。起動時の既定の予約は created を持たない）を開いているか。開いていれば再接続で別の会話へ移さない。
 */
export function restoreConversationAtStartup({
  wanted, initialRoute, initialAddress, currentId, sessions, listReady, openGate, isDelegated,
  onFirstList, refreshList, loadThreadIndex, mobile, lazyNew = () => false, hasDraft = () => false, chatsVisible, newest, select, startNew,
  openNotification, historyFailed, disconnected, startFrame,
}) {
  if (!wanted && initialRoute?.area === 'channels') startFrame();
  const restore = initialRoute?.area === 'channels' ? null : initialAddress?.sessionId ?? currentId();
  const restored = restore && restoredSession(restore, sessions());
  const notification = openGate.checkpoint();
  const channelNotice = wanted && channelNoticeAddress(wanted);
  async function openWanted() {
    if (!channelNotice && !listReady()) {
      // Known roots can open immediately. Children need the sidebar to find their parents.
      const delegated = isDelegated(wanted).catch(() => undefined);
      const listed = Promise.resolve().then(() => listing);
      if (await Promise.race([delegated, listed]) !== false) {
        await listed;
        if (!listReady()) throw Error(disconnected());
      }
      if (notification.stale()) return;
    }
    await openNotification(wanted, { keepDrawer: true });
  }

  let opened = wanted ? openWanted()
    : restored ? select(restored, { reload: restored === currentId(), keepDrawer: true, restoreAccess: true }) : null;
  opened?.catch(() => {});
  const bootSelection = currentId();
  const ticket = channelNotice ? null : openGate.checkpoint();
  onFirstList(!opened && !wanted && chatsVisible() && mobile() ? listed => {
    if (ticket?.stale() || currentId() || hasDraft()) return;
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
    // ブラウザー版（lazyNew）は、開くだけでは「未送信」の会話をサーバーに作らない。新しい会話の欄を整えるだけで、最初の送信で作る。デスクトップ版は今まで通り作る
    else await startNew({ keepDrawer: true, lazy: lazyNew() });
  }

  return listing.then(async () => {
    if (opened) {
      // The first list can reveal the parent of the conversation we just restored.
      const mayReroute = () => ticket && !ticket.stale() && currentId() === bootSelection;
      const child = !wanted && mayReroute() && childRoute(restore, sessions());
      if (child && bootSelection !== child.root) {
        await select(child.root, { keepDrawer: true });
      } else {
        await opened;
        if (mayReroute() && !wanted && historyFailed() && !sessions().some(row => row.id === restored)) {
          await openFallback();
        }
      }
    } else if (!wanted && chatsVisible() && !ticket?.stale() && !currentId() && !hasDraft()) {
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
  const inMobileShell = () => remoteInfo(window.plyRemote)?.shell === "mobile";
  function rememberTitle(id, title) {
    const value = JSON.stringify({ id, title });
    if (value === ports.rememberedTitle) return;
    ports.rememberedTitle = value;
    try { localStorage.setItem(BOOT_TITLE_KEY, value); } catch {}
  }
  function readBootTitle() {
    try {
      const saved = initialNativeRoute?.area === 'chats' ? initialNativeAddress?.sessionId : null;
      const rec = JSON.parse(localStorage.getItem(BOOT_TITLE_KEY) ?? "null");
      return saved && rec?.id === saved && typeof rec.title === "string" && rec.title ? { id: saved, title: rec.title } : null;
    } catch { return null; }
  }

  return {
    inMobileShell, rememberTitle, readBootTitle,
  };
}
