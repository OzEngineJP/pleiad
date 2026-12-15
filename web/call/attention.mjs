import { desktopBridge, remoteBridge } from '../shell-bridge.mjs';
// 制御部の onRing / onPending を受け、現在のチャンネルに依存せず IncomingCards に渡す。

const RING_MS = 30_000;
const keyOf = (hostId, ringId) => JSON.stringify(['call', hostId, ringId]);
const HANDOFF_MS = 150; // 同時に受け取った前面タブに先に譲ってから OS に通知する

// タブが消えれば Web Locks が次の待ち手に移る。名前や会話の内容はタブ間で送らない。
function claim(host, key, front, change, onClosed) {
  const locks = host.navigator?.locks;
  if (!locks || !host.BroadcastChannel) {
    return null;
  }
  const channel = new host.BroadcastChannel(key);
  const abort = new AbortController();
  let release;
  function update() {
    if (front()) channel.postMessage('front');
    else if (release) channel.postMessage('probe');
  }
  function queue() {
    locks.request(key, { signal: abort.signal }, async () => {
      if (abort.signal.aborted) return;
      const held = new Promise(resolve => { release = resolve; });
      change(true);
      update();
      await held;
      release = null;
      if (!abort.signal.aborted) {
        change(false);
        queue();
      }
    }).catch(() => { if (!abort.signal.aborted) change(true); });
  }
  channel.onmessage = ({ data }) => {
    if (abort.signal.aborted) return;
    if (data === 'closed') return onClosed();
    if (data === 'front' && !front()) release?.();
    if (data === 'probe' && front()) update();
  };
  queue();
  update();
  return {
    update,
    dispose(ended) {
      if (ended) channel.postMessage('closed');
      abort.abort();
      release?.();
      channel.close();
    },
  };
}

export function createCallAttention({
  host = window, renderCards, dispatch, quiet = () => false, self, notifyDesktop,
  web = !desktopBridge(host) && !remoteBridge(host), now = Date.now, sound, notify, front,
}) {
  const doc = host.document;
  const desktop = !web && desktopBridge(host)?.callNotification;
  const active = new Map();
  const closed = new Map();
  let stop, disposed = false;

  function hide(entry) {
    host.clearTimeout(entry.timer);
    entry.timer = null;
    entry.notice?.close();
    entry.notice = null;
  }

  function remove(key, ended = false) {
    const entry = active.get(key);
    if (!entry) return;
    active.delete(key);
    hide(entry);
    entry.claim?.dispose(ended);
    host.clearTimeout(entry.expiry);
  }

  function close(key, broadcast = true) {
    remove(key, broadcast);
    // 遅れて届く pending や再送で、応答済みのカードを復活させない。
    if (!closed.has(key)) closed.set(key, host.setTimeout(() => closed.delete(key), RING_MS));
  }

  function draw() {
    if (disposed) return;
    const items = [];
    for (const [key, entry] of active) {
      if (entry.until <= now() || entry.uid !== self?.(entry.hostId)?.uid) { close(key); continue; }
      if (!entry.owner) { hide(entry); continue; }
      const { hostId, ring } = entry;
      if (front() || (web && host.Notification?.permission !== 'granted')) {
        hide(entry);
        items.push({ hostId, ring });
      } else if ((!web && !desktop) || quiet()) {
        hide(entry);
      } else if (desktop) {
        entry.notice ??= notifyDesktop(desktop, hostId, ring, entry.until, entry.uid);
      } else if (!entry.notice && entry.timer == null) {
        entry.timer = host.setTimeout(() => {
          entry.timer = null;
          if (entry.until <= now() || front() || quiet()) return draw();
          entry.notice = notify(host, ring, key);
        }, HANDOFF_MS);
      }
    }
    if (items.length && front() && !quiet()) stop ??= sound(host);
    else { stop?.(); stop = null; }
    renderCards({ items, dispatch: respond });
  }

  async function respond(action) {
    const key = keyOf(action.value.hostId, action.value.ringId);
    const entry = active.get(key);
    if (!entry?.owner || entry.until <= now() || entry.answering) return;
    if (entry.uid !== self?.(entry.hostId)?.uid) return draw();
    entry.answering = true;
    try {
      const result = await dispatch(action);
      if (!disposed && (result.ok || ['CALL_RING_CLOSED', 'CALL_RING_EXPIRED', 'CALL_ENDED'].includes(result.errorCode))) {
        close(key);
        draw();
      }
      return result;
    } finally { entry.answering = false; }
  }

  function add(hostId, ring, serverNow) {
    const key = keyOf(hostId, ring.ringId);
    if (closed.has(key)) return;
    const previous = active.get(key);
    const until = now() + (ring.expiresAt - serverNow);
    if (until <= now()) return close(key);
    if (previous && previous.until <= until) return;
    if (previous) hide(previous);
    const entry = previous ?? { hostId, ring, uid: self?.(hostId)?.uid };
    entry.until = until;
    active.set(key, entry);
    host.clearTimeout(entry.expiry);
    entry.expiry = host.setTimeout(draw, until - now());
    if (!previous) {
      entry.claim = claim(host, key, front, owner => {
        entry.owner = owner;
        draw();
      }, () => {
        close(key, false);
        draw();
      });
      entry.owner = !entry.claim;
    }
  }

  function refresh() {
    for (const entry of active.values()) entry.claim?.update();
    draw();
  }
  doc.addEventListener('visibilitychange', refresh);
  host.addEventListener?.('plyremote:stop', refresh);
  host.addEventListener?.('plyremote:start', refresh);
  const off = desktopBridge(host)?.windowFront?.onChange?.(refresh);
  // カードと同じく、制御部が本人の call.pending を取り直してから参加・拒否する。
  const offAction = desktop && desktop.onAction(({ hostId, ringId, action }, uid) => {
    if ((active.get(keyOf(hostId, ringId))?.uid ?? null) !== uid) return;
    return respond({ requestId: crypto.randomUUID(), action, value: { hostId, ringId } });
  });
  return {
    refresh,
    onRing(hostId, event) {
      if (disposed) return;
      const { signal, type, sessionId, version, hostInstance, ...ring } = event;
      if (signal === 'ringClosed') close(keyOf(hostId, ring.ringId));
      if (signal === 'ring') add(hostId, ring, ring.serverNow);
      draw();
    },
    onPending(hostId, { serverNow, rings }) {
      if (disposed) return;
      const ids = new Set(rings.map(r => r.ringId));
      for (const [key, entry] of active) {
        if (entry.hostId === hostId && entry.ring.createdAt <= serverNow && !ids.has(entry.ring.ringId)) close(key);
      }
      for (const ring of rings) add(hostId, ring, serverNow);
      draw();
    },
    dispose() {
      disposed = true;
      doc.removeEventListener('visibilitychange', refresh);
      host.removeEventListener?.('plyremote:stop', refresh);
      host.removeEventListener?.('plyremote:start', refresh);
      off?.();
      if (offAction) offAction();
      for (const key of active.keys()) remove(key);
      for (const timer of closed.values()) host.clearTimeout(timer);
      closed.clear();
      stop?.();
      renderCards({ items: [], dispatch: respond });
    },
  };
}
