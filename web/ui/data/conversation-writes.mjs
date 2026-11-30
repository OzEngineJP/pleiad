import { createSaveOperation } from './save-operation.mjs';

const timeout = { timeoutMs: 15_000 };

/**
 * @param {{ request: (name: string, args: object, options?: object) => Promise<any> }} transport
 * @param {{ outboxes: Map<string, any[]>, onAccepted: (sessionId: string, messages: any[]) => void }} [outbox]
 */
export function createConversationWrites(transport, outbox) {
  const saving = createSaveOperation(null, (_value, patch) => patch);
  const send = createSaveOperation(null, (_value, patch) => patch);

  return {
    async create(request) {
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
    async accept(request) {
      const { sessionId } = request;
      const before = outbox?.outboxes.get(sessionId);
      const item = await transport.request('sendMessage', request, timeout);
      // A notification or targeted read may already have supplied a newer list.
      if (outbox && outbox.outboxes.get(sessionId) === before && !before?.some(message => message.id === item.id)) {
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
