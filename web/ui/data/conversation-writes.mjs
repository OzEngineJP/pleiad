import { createSaveOperation } from './save-operation.mjs';

const timeout = { timeoutMs: 15_000 };

/**
 * @param {{ request: (name: string, args: object, options?: object) => Promise<any> }} transport
 */
export function createConversationWrites(transport) {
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
    accept: request => transport.request('sendMessage', request, timeout),
    watchEmpty: sessionId => transport.request('watchSession', { sessionId, checkEmpty: true }),
  };
}
