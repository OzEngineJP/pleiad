// ほかの担当モジュールを読み込まず、引数と順序を記録する。
import { Action, Change, Delivery, Row, View, fixtures, POST_LIMIT, TEXT_LIMIT } from '../../core/call/contract.mjs';

export { fixtures };

// 大きい例は使うときだけ作る。最後だけ nextOffset が null。
export function transcriptPages() {
  const page = fixtures.requests['call.transcript'];
  const transcript = fixtures.responses['call.transcript'];
  const [post] = transcript.posts;
  const first = Array.from({ length: POST_LIMIT }, (_, i) => ({ ...post, id: String(i) }));
  first[0].text = 'x'.repeat(TEXT_LIMIT);
  return [
    { input: page, output: { ...transcript, posts: first, nextOffset: POST_LIMIT } },
    { input: { ...page, offset: POST_LIMIT }, output: transcript },
  ];
}

/** @typedef {import('../../web/call/contract').CallPorts} CallPorts */
/** @param {Partial<CallPorts>} [overrides] */
export function createCallFakes(overrides = {}) {
  const calls = [];
  const listeners = new Set();
  let view = structuredClone(fixtures.view);
  const record = (method, args) => { calls.push({ method, args: structuredClone(args) }); };

  /** @type {CallPorts} */
  const ports = {
    onChange(change) { record('onChange', Change.parse(change)); },
    async begin(args) {
      record('begin', args);
      const { room, callId } = args;
      const startId = 'start-' + callId;
      const threadId = room.kind === 'channel' ? startId : room.kind === 'thread' ? room.threadId : null;
      return { startId, chat: { channelId: room.channelId, threadId } };
    },
    ringForStart(args) { record('ringForStart', args); },
    cancelAll(callId) { record('cancelAll', callId); },
    async flush(callId) { record('flush', callId); },
    async finish(args) { record('finish', args); },
    publishRow(args) {
      Row.parse(args.row);
      record('publishRow', args);
    },
    async appendFinal(args) {
      if (Row.parse(args.row).phase !== 'final') throw new TypeError('Expected final row');
      record('appendFinal', args);
    },
    onHumanFinal(args) {
      const row = Row.parse(args.row);
      if (row.phase !== 'final' || row.speaker.kind !== 'person') throw new TypeError('Expected human final');
      record('onHumanFinal', args);
    },
    deliver(args) { record('deliver', Delivery.parse(args)); },
    subscribe(onView) {
      listeners.add(onView);
      onView(structuredClone(view));
      return () => { listeners.delete(onView); };
    },
    async dispatch(action) {
      record('dispatch', Action.parse(action));
      return { requestId: action.requestId, ok: true };
    },
    ...overrides,
  };
  return {
    ...ports, calls,
    emitView(next) {
      view = View.parse(next);
      for (const listener of listeners) listener(structuredClone(view));
    },
  };
}
