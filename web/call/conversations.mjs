// bot の会話では部屋の一覧が届くまで旧来の音声入力を起動しない。
import { hostOrOwn, isOwnHost, ownHostIdOrNull, placeKey } from '../host-ref.mjs';
export function botCallEntry(sidebar, calls, at, sessionId, bot) {
  const peer = sidebar.dmBot(at, null, sessionId) ?? sidebar.dmBot(at, bot?.channelId);
  if (!peer && !bot?.botId) return null;
  const channelId = peer?.dmChannelId ?? (bot?.kind === 'dm' && bot.channelId);
  if (!channelId) return {};
  return calls?.entry(at, { kind: 'dm', channelId }) ?? {};
}

export const callMinutes = (start, end) => Math.max(0, Math.floor((end - start) / 60000));

// 開始投稿への不在着信は終了後も元の部屋に紐づく。頭の参加先は threadEntry で通話ごとに選ぶ。
export function conversationRoom(channel, threadId, first) {
  if (!channel || channel.archivedAt || channel.home) return null;
  const channelId = channel.id;
  if (channel.kind === 'direct' || channel.kind === 'dm') return { kind: 'dm', channelId };
  if (channel.kind !== 'channel') return null;
  if (!threadId || first?.notice?.room?.kind === 'channel') return { kind: 'channel', channelId };
  return { kind: 'thread', channelId, threadId };
}

const same = (a, b) => a.kind === b.kind && a.channelId === b.channelId && a.threadId === b.threadId;
const key = (at, id) => placeKey(at, id);

export function createConversationCalls(host, options, ui) {
  const rooms = new Map();
  const missed = new Map();
  const reads = new Map();
  const listeners = new Set();
  // 通話の部屋の鍵のホスト。ホストを持たない行（自分のホスト自身の通知）は自分のホストの ID
  const canonical = id => hostOrOwn(id);
  let hidden = false;
  let view;
  let disposed = false;
  const strip = host.side?.callStripHost?.();
  const header = strip?.previousElementSibling;
  const card = ui.card(host.side?.callCardHost?.(), strip);
  // デッキが見出しを移すので、帯を表示するときに現在の位置に合わせる。
  let anchor = header;
  function positionStrip() {
    if (strip && anchor && strip.previousElementSibling !== anchor) anchor.after(strip);
  }
  function paintCard() {
    if (hidden && view) positionStrip();
    card(hidden ? view : null, controller.dispatch);
  }
  const controller = (options.createController ?? ui.createController)(host, {
    // 入室の返りにある投稿先を使う。画面で今開いている会話は別のホストかもしれない。
    openChat(at, { channelId, threadId }) {
      return host.navigate({ channelId, ...(threadId && { threadId }), ...(!isOwnHost(at) && { hostId: at }) });
    },
    chatSend(at, { channelId, threadId }, text, clientId) {
      return host.invokeOn(at, 'channels.post', { channelId, threadId, text, clientId });
    },
    ...options,
    onRooms(at, info) {
      rooms.set(at, info);
      changed(at);
      options.onRooms?.(at, info);
    },
    onClose(...args) { hidden = true; paintCard(); options.onClose?.(...args); },
    onMode(...args) { hidden = false; paintCard(); options.onMode?.(...args); },
    onEnd(...args) { hidden = false; view = null; paintCard(); options.onEnd?.(...args); },
  });
  const unsubscribe = controller.subscribe(next => { view = next; if (hidden) paintCard(); });

  function enter(at, room, live) {
    if (!rooms.get(at)?.available) return;
    const action = live?.joined ? 'restore' : live ? 'join' : 'start';
    const value = live?.joined ? null : { hostId: at, room, ...(live && { callId: live.callId }) };
    return controller.dispatch({ requestId: ui.requestId(), action, value }).then(result => {
      if (!result.ok) ui.failed(result.errorCode, rooms.get(at).max);
      return result;
    });
  }

  function entry(hostId, room) {
    const at = canonical(hostId);
    const info = rooms.get(at);
    if (!room || !info) return null;
    if (!info.available) return { update: true };
    const live = info.rooms.find(r => same(r.room, room));
    return { live, run: () => enter(at, room, live) };
  }

  function changed(at) {
    if (disposed) return;
    const marks = new Map();
    function group(id, channelId) {
      const k = key(id, channelId);
      if (!marks.has(k)) marks.set(k, { calls: [], missed: false });
      return marks.get(k);
    }
    for (const [id, info] of rooms) {
      for (const live of info.rooms) {
        group(id, live.room.channelId).calls.push({ ...live, run: () => enter(id, live.room, live) });
      }
    }
    for (const [id, items] of missed) {
      for (const n of items) if (n.unread) group(id, n.room.channelId).missed = true;
    }
    host.side?.setCalls(marks, ui.mark);
    for (const fn of listeners) fn(at);
  }

  async function notifications(at) {
    const token = {};
    reads.set(at, token);
    const items = [];
    let before;
    do {
      const page = await host.invokeOn(at, 'notifications.list', { filter: 'all', limit: 100, ...(before && { before }) });
      if (disposed || reads.get(at) !== token) return;
      items.push(...page.items.filter(n => n.kind === 'call' && n.event === 'missed' && n.room));
      const last = page.items.at(-1)?.seq;
      if (!page.hasMore || !last || last === before) break;
      before = last;
    } while (true);
    if (JSON.stringify(items) !== JSON.stringify(missed.get(at) ?? [])) {
      missed.set(at, items);
      changed(at);
    }
  }
  const reload = at => notifications(at).catch(() => {});
  function refresh(hostId) {
    const at = canonical(hostId);
    void controller.refresh(at).catch(() => {});
    void reload(at);
  }
  const reconnect = () => {
    for (const id of new Set([ownHostIdOrNull(), ...(host.hostConnections?.openHosts?.() ?? []).map(canonical)])) if (id) refresh(id);
  };
  reconnect();
  return {
    setHidden(value) { hidden = value; paintCard(); },
    controller, entry, contract: ui.contract,
    placeStrip(after = header) { anchor = after; positionStrip(); },
    threadEntry(hostId, channel, threadId, first) {
      const room = conversationRoom(channel, threadId, first);
      const current = entry(hostId, room);
      if (room?.kind !== 'channel' || !threadId || current?.update) return current;
      if (!first?.callEnd && current?.live && current.live.callId === first?.notice?.call) return current;
      return entry(hostId, { kind: 'thread', channelId: room.channelId, threadId });
    },
    selfName: at => options.self?.(at)?.name ?? '',
    show: address => { if (address?.kind === 'channel' && !rooms.has(canonical(address.hostId))) refresh(address.hostId); },
    reconnected: reconnect,
    foregroundChanged() { if (!globalThis.document?.hidden) changed(); },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    onEvent(ev) {
      if (ev.type === 'notificationsChanged') void reload(canonical(ev.hostId));
    },
    personal(hostId, room, posts, parentId) {
      if (!room || (room.kind === 'channel' && !parentId)) return posts;
      const at = canonical(hostId);
      const anchors = new Set(posts.map(p => p.id));
      if (parentId) anchors.add(parentId);
      const rows = (missed.get(at) ?? []).filter(n => same(room, n.room) && anchors.has(n.anchorId));
      if (!rows.length) return posts;
      return [...posts, ...rows.map(n => ({ id: 'missed:' + n.id, at: n.at, missed: n }))].sort((a, b) => a.at - b.at);
    },
    describe(hostId, post) {
      const at = canonical(hostId);
      const n = post.missed;
      if (n) {
        const action = entry(at, n.room);
        const read = () => {
          if (n.unread) void host.invokeOn(at, 'notifications.markRead', { ids: [n.id] }).then(() => reload(at)).catch(() => {});
        };
        return { text: '', call: { missed: { ...n, read }, run: action?.run && (async () => {
          read();
          const info = await controller.refresh(at).catch(() => null);
          if (info?.available) return entry(at, n.room)?.run();
        }) } };
      }
      if (post.deletedAt || post.author?.kind !== 'system') return;
      const notice = post.callEnd ?? post.notice;
      if (notice?.kind === 'callEnded' && notice.startId) {
        const page = notice.keep && host.callPages.saved(notice.call, at);
        return { text: '', call: { start: post.callEnd ? post.notice : undefined, end: notice, run: page?.open } };
      }
      if (notice?.kind !== 'callStarted') return;
      const action = entry(at, notice.room);
      return { text: '', call: { start: notice, ...(action?.live?.callId === notice.call && action) } };
    },
    dispose() { disposed = true; unsubscribe(); listeners.clear(); card(null); return controller.dispose?.(); },
  };
}
