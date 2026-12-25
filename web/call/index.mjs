import { desktopBridge } from '../shell-bridge.mjs';
import { notify } from '../file-actions.mjs';
import { hostOrOwn } from '../host-ref.mjs';
import { createDesktopWindow } from './desktop-window.mjs';

export function createChannelCall(host, ui, createConversationCalls, sidebar) {
  const { page: container, cards, picker } = host.callOptions;
  const display = ui.displays(container, cards, picker);
  let previous;
  const options = host.callOptions;
  const uids = new Map();
  const self = at => ({ name: ui.getSelfPerson().name || host.t('channels:feed.you'), avatarVersion: null, uid: uids.get(at) ?? null });
  const failed = (code, max) => notify(code === 'CALL_FULL' ? host.t('channels:call.error.full', { max })
    : code === 'CALL_NOT_MEMBER' ? host.t('channels:call.error.removed') : host.t('channels:call.error.failed'));
  const share = desktopBridge(globalThis)?.callShare;
  let cancel, android, view, closed = false, page = true;
  async function prepareShare() {
    cancel?.();
    if (!view) return false;
    const target = page || closed ? display : desktop;
    const requestId = ui.requestId();
    const { promise, resolve } = Promise.withResolvers();
    const onCancel = cancel = () => {
      if (cancel !== onCancel) return;
      cancel = null;
      target.pick(null);
      resolve(null);
    };
    const onPick = source => resolve(source);
    target.pick({ requestId, sources: null, onPick, onCancel });
    share.sources().then(sources => {
      if (cancel === onCancel) target.pick({ requestId, sources, onPick, onCancel });
    }, onCancel);
    const pick = await promise;
    if (cancel !== onCancel) return false;
    cancel = null;
    target.pick(null);
    return pick ? share.arm(pick.id) : false;
  }

  const calls = createConversationCalls(host, {
    openReplySettings: host.openReplySettings,
    self, notify, prepareShare: share ? prepareShare : undefined,
    cancelShare: () => cancel?.(),
    onRooms(at, info) {
      uids.set(at, info.selfUid);
      options.refreshVoice?.();
      if (info.available) android ??= ui.bindAndroidCalls({
        hostConnection: id => host.hostConnections.hostConnection(id), dispatch: controller.dispatch, onError: failed,
      });
    },
    onRing: (...args) => attention.onRing(...args),
    onPending: (...args) => attention.onPending(...args),
    onClose: close,
    onMode(at, callId, mode) {
      if (closed) open(at, callId, mode);
    },
    onEnd() {
      host.voice?.dictation?.channelCall(false);
      view = null;
      cancel?.();
      desktop?.end('leave');
      pip?.onEnd();
      paint();
    },
    label: async (at, room) => {
      const channel = await sidebar.callChannel(at, room.channelId);
      const name = sidebar.dmBot(at, room.channelId)?.name || channel?.name || '';
      return name && channel?.kind === 'channel' ? '# ' + name : name;
    },
    async readChat(at, { channelId, threadId }) {
      const { posts } = await host.invokeOn(at, 'channels.read', { channelId, ...(threadId && { threadId }) });
      return posts.filter(p => p.text && !p.deletedAt && p.author.kind !== 'system').map(p => ({
        id: p.id, at: p.at, text: p.text,
        author: { uid: p.author.uid ?? null, name: p.author.name ?? '', avatarVersion: null },
      }));
    },
  }, { ...ui, failed });
  const { controller } = calls;
  const { dispatch } = controller;
  const offVoice = host.voice?.onStart?.(() => {
    if (view) void dispatch({ action: 'leave', requestId: ui.requestId(), value: null });
  });
  const attention = options.createAttention({ dispatch, self, renderCards: display.renderCards, quiet: options.quiet });
  const streams = new WeakMap();
  function stream(key, kind) {
    const snap = controller.media();
    if (snap?.self !== key) return snap?.peers.find(p => p.id === key)?.streams[kind];
    const track = snap.local[kind];
    if (!track) return null;
    if (!streams.has(track)) streams.set(track, new MediaStream([track]));
    return streams.get(track);
  }
  const desktop = desktopBridge(globalThis)?.callWindow && createDesktopWindow(controller, {
    getPerson: ui.getSelfPerson, onClosed: close,
  });
  const pip = desktop ? null : options.createPip({
    controller, stream, renderMini: display.renderMini,
    onMode(mode) {
      page = mode === 'page';
      calls.setHidden(closed || mode === 'card');
      paint();
    },
  });
  function paint() {
    const props = view && page && !closed ? { view, dispatch, stream, hostId: controller.hostId } : null;
    display.render(props);
    const mode = props?.view.mode ?? '';
    const changed = mode !== (container.dataset.mode ?? '');
    if (mode && !container.dataset.mode) previous = document.activeElement;
    container.dataset.mode = mode;
    if (changed) requestAnimationFrame(() => {
      if (mode !== container.dataset.mode) return;
      if (mode) container.focus();
      else if (previous?.isConnected) previous.focus();
      else host.side?.callCardHost()?.focus();
    });
  }
  function close() {
    cancel?.();
    closed = true;
    calls.setHidden(true);
    paint();
  }
  function open(hostId, callId, mode) {
    closed = false;
    page = !desktop;
    if (desktop) void desktop.open({ hostId, callId, mode }).then(ok => {
      if (!ok && view?.callId === callId) { page = true; paint(); }
    });
  }
  const unsubscribe = controller.subscribe(next => {
    if (!view) host.voice?.dictation?.channelCall(true);
    if (view?.callId !== next.callId) open(controller.hostId, next.callId, next.mode);
    view = next;
    paint();
  });
  function teardown(event) {
    if (event?.persisted) return;
    window.removeEventListener('pagehide', teardown);
    unsubscribe();
    offVoice?.();
    cancel?.();
    android?.();
    attention.dispose();
    pip?.dispose();
    desktop?.dispose();
    display.dispose();
    return calls.dispose();
  }
  window.addEventListener('pagehide', teardown);
  return {
    ...calls, dispose: teardown,
    onEvent(ev) {
      calls.onEvent(ev);
      if (ev.type === 'channelPost') controller.refreshChat(hostOrOwn(ev.hostId), ev.channelId);
    },
  };
}
