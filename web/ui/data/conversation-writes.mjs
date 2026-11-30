import { createSaveOperation } from './save-operation.mjs';
import { createSessionSettings, nextSettingsFields } from './session-settings.mjs';
import { createConversationDrafts } from './conversation-drafts.mjs';
import { createAttachmentOperations } from '../../attachment-operations.mjs';
import { requestConversationMessage } from '../../conversation-message-request.mjs';
import { createConversationSelection, createSessionStore } from '../../session-store.mjs';
import { createSender } from '../../composer/sender.mjs';
import { childRoute } from '../../child-route.mjs';
import { t } from '../../i18n.mjs';

const timeout = { timeoutMs: 15_000 };
const receiptStorageKey = 'ply-message-receipts';

// Changing the agent or endpoint invalidates choices made for the previous one.
function settingsChoice(patches) {
  const view = {};
  for (const patch of patches) {
    if ('backend' in patch) {
      delete view.effort;
      delete view.mode;
      delete view.endpoint;
      if (patch.backend !== view.backend) delete view.account;
    }
    if ('endpoint' in patch) {
      delete view.effort;
      view.model = '';
    }
    Object.assign(view, patch);
  }
  return view;
}

/**
 * @param {{ request: (name: string, args: object, options?: object) => Promise<any> }} transport
 * @param {{ outboxes: Map<string, any[]>, onAccepted: (sessionId: string, messages: any[]) => void }} [outbox]
 */
export function createConversationWrites(transport, outbox) {
  const saving = createSaveOperation(null, (_value, patch) => patch);
  const send = createSaveOperation(null, (_value, patch) => patch);
  const request = transport.request.bind(transport);

  return {
    async create(request) {
      if (!request.requestId) return transport.request('newSession', request, timeout);
      saving.settle(request.requestId);
      let result;
      await saving.save(request.requestId, request, async () => {
        result = await transport.request('newSession', request, timeout);
        saving.settle(request.requestId);
      }, { independent: true });
      return result;
    },
    async send(messageId, patch, write) {
      send.settle(messageId);
      // Each message is independent. A disconnected session must not hold
      // acceptance for a different conversation.
      let result;
      await send.save(messageId, patch, async () => {
        result = await write();
        send.settle(messageId);
      }, { independent: true });
      return result;
    },
    isSending: id => send.store.getState().operations.some(item => item.id === id && item.status === 'saving'),
    settleSend: send.settle,
    async accept(message) {
      const { sessionId } = message;
      const before = outbox?.outboxes.get(sessionId);
      const generation = transport.generation;
      const item = await requestConversationMessage(request, message, timeout);
      // A notification or targeted read may already have supplied a newer list.
      if (outbox && generation === transport.generation && outbox.outboxes.get(sessionId) === before &&
          !before?.some(message => message.id === item.id)) {
        const messages = [...(before ?? []), item];
        outbox.outboxes.set(sessionId, messages);
        outbox.onAccepted(sessionId, messages);
      }
      return item;
    },
    watchEmpty: sessionId => transport.request('watchSession', { sessionId, checkEmpty: true }),
    messageAction: (sessionId, messageId, action) => transport.request('messageAction', { sessionId, messageId, action }),
  };
}

/** Host requests shared by the conversation controller and its callers. */
export function createConversationRequests(request) {
  return {
    attachments: createAttachmentOperations(request),
    listMessages: sessionId => request('listMessages', { sessionId }),
    loadSession: sessionId => request('loadSession', { sessionId }),
    messageAction: (sessionId, messageId, action) => request('messageAction', { sessionId, messageId, action }),
    sentMessages: ({ sessionId, shell } = {}) => request('invoke', { op: 'sessions.sentMessages', args: {
      ...(sessionId ? { sessionId } : {}), ...(shell ? { shell: true } : {}),
    } }),
    sendMessage: (args, options) => request('sendMessage', args, options),
    accept: args => requestConversationMessage(request, args),
    saveDraft: args => request('saveDraft', args),
    applyTurnSettingsNow: args => request('applyTurnSettingsNow', args),
    runShell: args => request('runShell', args),
    backends: () => request('backends'),
    slashSkills: cwd => request('slashSkills', { cwd: cwd || undefined }),
    abort: sessionId => request('abort', { sessionId }),
    draftReview: args => request('newSession', args),
  };
}

/** Stores unconfirmed sends until history or the host outbox confirms them. */
export function createConversationDelivery({ storage, commands, generation, settleSend, alive = () => true, changed }) {
  const outboxes = new Map();
  const receipts = new Map();
  const sending = new Set();
  const local = new Map();
  try {
    for (const [id, value] of JSON.parse(storage?.getItem(receiptStorageKey) ?? '[]')) receipts.set(id, value);
  } catch { /* The host outbox remains available. */ }

  function saveReceipts() {
    try { storage?.setItem(receiptStorageKey, JSON.stringify([...receipts])); } catch { /* Keep the in-memory receipt. */ }
  }

  function settleReceipt(messageId) {
    if (!messageId) return;
    settleSend(messageId);
    local.delete(messageId);
    let removed = false;
    for (const [key, receipt] of receipts) {
      if (receipt.messageId === messageId) removed = receipts.delete(key);
    }
    if (removed) saveReceipts();
  }

  function publishOutbox(id, messages) {
    for (const message of messages) settleReceipt(message.id);
    if (alive()) changed(id, messages);
  }

  function receiveOutbox(id, messages) {
    outboxes.set(id, messages);
    publishOutbox(id, messages);
  }

  async function refreshOutbox(id) {
    const before = outboxes.get(id);
    const opened = generation();
    const messages = await commands.listMessages(id);
    if (!alive() || generation() !== opened || outboxes.get(id) !== before) return outboxes.get(id) ?? [];
    receiveOutbox(id, messages);
    return messages;
  }

  return {
    outboxes, receipts, sending, local, saveReceipts, settleReceipt, publishOutbox, receiveOutbox, refreshOutbox,
    getReceipt: id => receipts.get(id ?? '') ?? (id && receipts.get('')?.sessionId === id ? receipts.get('') : null),
    async cancelReceipt(receipt) {
      if (receipt.sessionId) await commands.messageAction(receipt.sessionId, receipt.messageId, 'cancel').catch(() => {});
      settleReceipt(receipt.messageId);
    },
  };
}

/** Owns scheduled messages and prevents in-flight reads from replacing newer events. */
export function createConversationSchedules({ invoke, generation, changed = () => {} }) {
  let entries = [];
  let revision = 0;
  let disposed = false;
  const armed = new Map();

  function publish(next) {
    entries = next ?? [];
    changed(entries);
  }

  return {
    async refresh() {
      const ticket = ++revision;
      const opened = generation();
      const next = await invoke('sessions.schedules');
      if (!disposed && ticket === revision && generation() === opened) publish(next);
      return entries;
    },
    receive(next) {
      if (disposed) return;
      revision++;
      publish(next);
    },
    forSession(id) {
      return entries.filter(item => item.kind === 'send' && item.sessionId === id).sort((a, b) => a.at - b.at);
    },
    sidebar() {
      const projected = new Map();
      for (const item of entries) {
        if (item.kind !== 'send') continue;
        const status = projected.get(item.sessionId) ?? { next: null, missed: false };
        if (item.held) status.missed = true;
        else status.next = Math.min(status.next ?? Infinity, item.at);
        projected.set(item.sessionId, status);
      }
      return projected;
    },
    arm: (id, at) => armed.set(id ?? '', at),
    armed: id => armed.get(id ?? ''),
    disarm: id => armed.delete(id ?? ''),
    sendNow: id => invoke('sessions.sendScheduledNow', { id }),
    cancel: id => invoke('sessions.cancelSchedule', { id }),
    dispose() { disposed = true; armed.clear(); },
  };
}

/**
 * Chats operations shared by the main input and the child input. The host
 * transport, history surface, and consumers of row changes are attached at startup.
 * @param {object} config
 * @param {{request: Function, generation?: number}} config.transport
 * @param {() => string} config.randomId
 * @param {Storage} [config.storage]
 * @param {object} [config.history]
 */
export function createConversationOperations({
  transport, randomId, storage, history = { paint() {} }, selected = () => {},
  draftChanged = () => {}, settingsChanged = () => {}, patchRow = () => {},
  sessionCreated = () => {}, adoptUploads = () => {}, outboxChanged = () => {}, schedulesChanged = () => {},
  compact, browserEmbedded = false, queryClient, notConnected = () => 'Not connected', sessionStore, route,
}) {
  const request = (name, args, options) => transport.request(name, args, options);
  const generation = () => transport.generation;
  const invoke = (op, args = {}) => request('invoke', { op, args });
  let disposed = false;
  const reads = sessionStore ?? createSessionStore({ cmd: request, browserEmbedded, queryClient });
  const commands = createConversationRequests(request);
  const drafts = createConversationDrafts({
    request: commands.saveDraft, storage, randomId,
    changed: (...args) => { if (!disposed) draftChanged(...args); }, generation, notConnected,
  });
  const settings = createSessionSettings({
    request: args => request('setTurnSettings', args),
    changed: (...args) => { if (!disposed) settingsChanged(...args); }, generation, notConnected,
  });
  const delivery = createConversationDelivery({
    storage, commands, generation, settleSend: id => writes.settleSend(id), alive: () => !disposed, changed: outboxChanged,
  });
  const { outboxes, receipts, sending, local, refreshOutbox, saveReceipts, settleReceipt } = delivery;
  const creating = new Map();
  const submitting = new Set();
  const schedules = createConversationSchedules({ invoke, generation, changed: schedulesChanged });
  const freshLoads = new Map();
  let selectionToken = 0;
  let blankRequestId = drafts.get('')?.creationRequest?.requestId;
  let reviewDrafting;
  let blankSettings = [];
  const writes = createConversationWrites(transport, { outboxes, onAccepted: delivery.publishOutbox });
  const selection = createConversationSelection({
    drafts, history, selected, connectionGeneration: generation,
    async read(id, { fresh, previous, current }) {
      if (fresh) {
        const watched = await writes.watchEmpty(id);
        if (!current()) return null;
        if (watched.empty === true) return { messages: [], presents: [], streamCursor: 0, draft: watched.draft };
      }
      return reads.loadHistory({ sessionId: id, live: true, watch: true }, previous, { window: true, bulk: true, current });
    },
  });

  function receiveEvent(event) {
    if (disposed) return false;
    if (event.type === 'outbox') {
      delivery.receiveOutbox(event.sessionId, event.messages);
    } else if (event.type === 'nextSettings' && event.sessionId && Object.hasOwn(event, 'nextSettings')) {
      patchRow(event.sessionId, previous => nextSettingsFields(event, previous?.nextSettings));
    } else if (event.type === 'schedules') {
      schedules.receive(event.entries);
    } else if (event.type === 'userMessage' || event.type === 'userMessage.delivered') {
      settleReceipt(event.messageId);
    }
    return selection.capture(event);
  }

  function create(args) {
    const id = args.requestId ?? randomId();
    const running = creating.get(id);
    if (running) return running;
    const opened = generation();
    const started = writes.create({ ...args, requestId: id }).then(result => {
      if (!disposed && opened === generation() && result?.session) sessionCreated(result.session);
      return result;
    }).finally(() => creating.delete(id));
    creating.set(id, started);
    return started;
  }

  async function createAndOpen(args) {
    if (disposed) return null;
    const id = blankRequestId = args.requestId ?? blankRequestId ?? randomId();
    const before = selection.currentId;
    if (before) drafts.save(before).catch(() => {});
    const ticket = ++selectionToken;
    const opened = generation();
    const blank = drafts.get('') ?? { text: '', attached: [] };
    if (blank.creationRequest?.requestId !== id) {
      drafts.edit('', { ...blank, creationRequest: { ...args, requestId: id } }, { debounce: false });
    }
    if (before) {
      selection.clear();
      route?.closeChild?.();
      selected(null, { before, creating: true });
    }
    const result = await create({ sourceSessionId: before, ...args, requestId: id, includeSession: true });
    if (disposed || opened !== generation() || !result?.sessionId) return result;
    const latest = drafts.get('');
    if (latest?.creationRequest?.requestId === id) {
      drafts.transfer(result.sessionId, latest)?.catch(() => {});
      adoptUploads(result.sessionId);
      for (const patch of blankSettings) settings.save(result.sessionId, patch);
      blankSettings = [];
    }
    if (blankRequestId === id) blankRequestId = undefined;
    if (ticket === selectionToken) await openConversation(result.sessionId, { fresh: true });
    return result;
  }

  async function openConversation(id, { jump = null, ...options } = {}) {
    if (disposed || !id) return false;
    const ticket = ++selectionToken;
    const opened = generation();
    const current = () => !disposed && ticket === selectionToken && opened === generation();
    const target = route && childRoute(id, route.sessions());
    if (!target || target.root !== selection.currentId) route?.closeChild?.();
    const root = target?.root ?? id;
    const reuse = root === selection.currentId && !selection.loadingId &&
      !options.quiet && !options.fresh && !options.reload && !options.retry && options.keepUpTo === undefined;
    if (!reuse) {
      const opening = selection.open(root, options);
      if (options.fresh) freshLoads.set(root, opening);
      try {
        if (!await opening) return false;
      } finally {
        if (freshLoads.get(root) === opening) freshLoads.delete(root);
      }
    }
    if (!current()) return false;
    if (target?.taskId) return Boolean(await route.openChild({ ...target, sessionId: id }, { jump, current })) && current();
    if (jump && !target) history.reveal?.(id, jump);
    return true;
  }

  async function settingsSettled(id) {
    await settings.writes.get(id);
    const failure = settings.failures.get(id);
    if (failure) throw new Error(failure.error);
  }

  function afterSettings(operation) {
    return async args => {
      const opened = generation();
      await settingsSettled(args.sessionId);
      if (disposed || opened !== generation()) throw Object.assign(new Error(notConnected()), { commandRejected: true });
      return operation(args);
    };
  }

  const acceptAfterSettings = afterSettings(writes.accept);
  const accept = async (args, { allowSavedSettings = false } = {}) => {
    const opened = generation();
    const loading = freshLoads.get(args.sessionId);
    if (loading) await loading;
    if (disposed || opened !== generation()) throw Object.assign(new Error(notConnected()), { commandRejected: true });
    // Captured settings travel with the message. Later choices belong to the next send.
    if (args.settings) return writes.accept(args);
    if (allowSavedSettings) {
      await settingsSettled(args.sessionId).catch(() => {});
      if (disposed || opened !== generation()) throw Object.assign(new Error(notConnected()), { commandRejected: true });
      return writes.accept(args);
    }
    return acceptAfterSettings(args);
  };
  const scheduleSend = afterSettings(args => invoke('sessions.scheduleSend', args));
  const { loadSession } = commands;
  const cancelSchedule = schedules.cancel;
  const sendPorts = { accept, scheduleSend, randomId, receipts, saveReceipts, refreshOutbox, sending, local, settle: settleReceipt };
  const rememberDraft = (id, value, options) => {
    const creationRequest = !id && drafts.get('')?.creationRequest;
    return drafts.edit(id, creationRequest ? { ...value, creationRequest } : value, options);
  };

  return {
    get currentId() { return selection.currentId; },
    get loadingId() { return selection.loadingId; },
    get freshId() { return freshLoads.has(selection.loadingId) ? selection.loadingId : null; },
    get creatingId() { return blankRequestId; },
    randomId, sending, local, submitting,
    createSender: options => createSender({ ...options, ...sendPorts }),
    openConversation, createAndOpen, create, receiveEvent,
    closeConversation() {
      selectionToken++;
      const id = selection.currentId;
      selection.clear();
      route?.closeChild?.();
      return drafts.save(id ?? '');
    },
    beforeRefresh: () => ({ generation: generation(), settings: settings.unknownSnapshot(), outboxes: new Map(outboxes) }),
    applyRefresh({ snapshot, outboxes: updates } = {}) {
      if (disposed) return;
      if (snapshot && snapshot.generation !== generation()) return;
      if (snapshot) settings.reconcile(snapshot.settings);
      for (const [id, messages] of updates ?? []) {
        if (snapshot && outboxes.get(id) !== snapshot.outboxes.get(id)) continue;
        delivery.receiveOutbox(id, messages);
      }
    },
    reconnect() { selectionToken++; selection.cancel(); reads.reconnect(); },
    getDraft: drafts.get,
    editDraft: rememberDraft,
    saveDraft: (id, draft) => rememberDraft(id, draft, { debounce: false }),
    adoptAttachment(id, item) {
      const draft = drafts.get(id) ?? { text: '' };
      const attached = draft.attached ?? [];
      if (attached.some(previous => previous.path === item.path)) return Promise.resolve();
      return rememberDraft(id, { ...draft, attached: [...attached, item] }, { debounce: false });
    },
    savePendingDraft: drafts.save,
    flushDraft: drafts.flush,
    async flushBeforeUpdate() {
      if (creating.size || selection.loadingId) throw new Error(t('app.update.loading'));
      const blank = drafts.get('');
      if (!selection.currentId && (blank?.text || blank?.attached?.length)) throw new Error(t('app.update.draftNoSession'));
      await Promise.allSettled(settings.writes.values());
      await drafts.flush();
    },
    reserveSettings(id, patch) {
      if (id) return settings.save(id, patch);
      blankSettings.push(patch);
      settingsChanged('');
      return Promise.resolve();
    },
    getBlankSettings: () => settingsChoice(blankSettings),
    settingsSettled,
    settingsOperations: settings.operations,
    pendingChoice(row) {
      if (!row) return null;
      const pending = settings.operations(row.id);
      if (!pending.length || pending.some(({ patch }) => patch.cancel)) return null;
      const view = settingsChoice(pending.map(({ patch }) => patch));
      const saved = row.nextSettings?.backend ?? row.backend;
      return view.backend !== undefined && view.backend !== saved ? { ...view, reset: true } : view;
    },
    settingsFailure: id => settings.failures.get(id),
    discardSettingsFailure: settings.discardFailure,
    applyTurnSettingsNow: sessionId => afterSettings(commands.applyTurnSettingsNow)({ sessionId }),
    accept,
    async resend(args, { beforeMessageId, stopRunning, rewindApplied } = {}) {
      if (!beforeMessageId) return accept(args);
      const rewind = { beforeMessageId, ...(stopRunning ? { stopRunning: true } : {}) };
      try { return await accept({ ...args, rewind }); }
      catch (error) {
        if (!rewindApplied || error.code === 'SESSION_RUNNING') throw error;
        const data = await loadSession(args.sessionId).catch(() => null);
        if (!data || !rewindApplied(data)) throw error;
        return accept(args);
      }
    },
    send: writes.send,
    isSending: writes.isSending,
    settleSend: writes.settleSend,
    getOutbox: id => outboxes.get(id) ?? [],
    refreshOutbox,
    messageAction: writes.messageAction,
    getReceipt: delivery.getReceipt,
    rememberReceipt(id, value) { receipts.set(id ?? '', value); saveReceipts(); },
    forgetReceipt(id) { receipts.delete(id ?? ''); saveReceipts(); },
    settleReceipt,
    cancelReceipt: delivery.cancelReceipt,
    editQueued: (id, messageId) => writes.messageAction(id, messageId, 'cancel'),
    refreshSchedules: schedules.refresh,
    getSchedules: schedules.forSession,
    scheduleSend,
    cancelSchedule,
    async takeScheduleForEdit(id) {
      const { entry } = await cancelSchedule(id);
      if (entry) schedules.arm(entry.sessionId, entry.at);
      return entry;
    },
    getArmedSchedule: schedules.armed,
    clearArmedSchedule: schedules.disarm,
    sendScheduledNow: schedules.sendNow,
    loadSession,
    draftReview({ cwd, text }) {
      if (reviewDrafting) return reviewDrafting;
      const sourceSessionId = selection.currentId;
      const ticket = selectionToken;
      const opened = generation();
      reviewDrafting = (async () => {
        await drafts.save(sourceSessionId ?? '').catch(() => {});
        await settingsSettled(sourceSessionId);
        if (disposed || opened !== generation()) return null;
        const { sessionId } = await create({ sourceSessionId, cwd, draft: text, includeSession: true });
        if (ticket === selectionToken && opened === generation()) await openConversation(sessionId);
        return sessionId;
      })().finally(() => { reviewDrafting = undefined; });
      return reviewDrafting;
    },
    sentMessages: commands.sentMessages,
    runShell: afterSettings(commands.runShell),
    fork: afterSettings(args => request('fork', args)),
    abort: commands.abort,
    compact,
    backends: commands.backends,
    listFolders: reads.listFolders,
    vocabulary: reads.vocab,
    efforts: reads.efforts,
    refreshVocabulary: reads.refreshVocab,
    invalidateVocabulary: reads.invalidateVocab,
    slashSkills: commands.slashSkills,
    async scheduleEnvironment(hostZone) {
      const status = await request('remoteStatus').catch(() => null);
      const resident = status?.resident;
      return { persistent: !resident?.available || Boolean(status?.enabled && resident.keepRunning), hostZone };
    },
    attachments: commands.attachments,
    dispose() {
      if (disposed) return;
      disposed = true;
      selection.clear();
      route?.closeChild?.();
      drafts.dispose();
      schedules.dispose();
    },
  };
}
