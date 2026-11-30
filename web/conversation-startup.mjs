import { childRoute, restoredSession } from './child-route.mjs';
import { channelNoticeAddress } from './view-address.mjs';

/** Restore the requested conversation without waiting for the sidebar when its root is known. */
export function restoreConversationAtStartup({
  wanted, initialRoute, initialAddress, currentId, sessions, listReady, openGate, isDelegated,
  onFirstList, refreshList, loadThreadIndex, mobile, chatsVisible, newest, select, startNew,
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
    else await startNew({ keepDrawer: true });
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
    } else if (!wanted && chatsVisible() && !ticket?.stale() && !currentId()) {
      await openFallback();
    }
    startFrame({ nativeAlreadyRestored: true });
  });
}
