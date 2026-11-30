import { commandResponse, eventFrame } from '../../core/protocol.mjs';
import { createTransport } from '../../web/transport.mjs';
import { createSaveOperation } from '../../web/ui/data/save-operation.mjs';

export const name = 'react-stage1-sync';
export const title = '画面の通信世代と保存中の差分';

export default async function (t) {
  const socket = () => ({
    readyState: WebSocket.OPEN,
    sent: [],
    send(message) { this.sent.push(JSON.parse(message)); },
    emit(frame) { this.onmessage({ data: JSON.stringify(frame) }); },
    close() { this.onclose(); },
  });
  let releaseBulk;
  const wire = createTransport({
    message: key => key,
    canSend: () => true,
    fetchBulk: () => new Promise(resolve => { releaseBulk = resolve; }),
  });
  const first = socket(), second = socket();
  const lifecycle = { open() {}, close() {} };
  wire.attach(first, lifecycle);
  const lost = wire.request('loadSession', { sessionId: 'one' }, { bulk: true }).catch(error => error);
  const { id } = first.sent[0];
  first.emit(commandResponse(id, true, null, { bulk: '/bulk/example' }));
  const generations = [];
  const unsubscribe = wire.subscribe((_frame, generation) => generations.push(generation));
  wire.attach(second, lifecycle);
  releaseBulk({});
  const event = eventFrame({ type: 'compatEndpointsChanged', sessionId: null });
  first.emit(event);
  second.emit(event);
  unsubscribe();
  second.emit(event);
  t.ok('接続先の切り替えで前の大きい応答と出来事を捨てる', (await lost).disconnected && String(generations) === '2');
  const refused = wire.request('setStatus').catch(error => error);
  second.emit(commandResponse(second.sent[0].id, false, 'rejected'));
  t.ok('明示的な拒否を区別する', (await refused).commandRejected === true);
  second.close();

  const saves = createSaveOperation('confirmed', (_value, next) => next);
  let rejectFirst, settleLater;
  const writes = [];
  const a = saves.save('a', 'first', () => {
    writes.push('first');
    return new Promise((_resolve, reject) => { rejectFirst = reject; });
  }).catch(error => error);
  const b = saves.save('b', 'second', () => {
    writes.push('second');
    return new Promise(resolve => { settleLater = resolve; });
  });
  await Promise.resolve();
  saves.confirm('other device', 4);
  t.ok('同じ項目は直列で保存し、後続の差分をすぐ表示する', String(writes) === 'first' && saves.value() === 'second');
  rejectFirst(Object.assign(new Error('rejected'), { commandRejected: true }));
  await a;
  await Promise.resolve();
  t.ok('拒否された操作だけを除く', saves.store.getState().operations.map(item => item.id).join() === 'b');
  settleLater({ value: 'stale', version: 3 });
  await b;
  t.ok('後着の古い応答で別の端末の確定値を上書きしない', saves.value() === 'other device');
  await saves.save('c', 'third', async () => { throw Object.assign(new Error('lost'), { disconnected: true }); }).catch(() => {});
  t.ok('切断した書き込みを不明として保持する', saves.store.getState().operations[0]?.status === 'unknown' && saves.value() === 'third');
  saves.confirm('third', 5, 'c');
  saves.confirm('duplicate', 5);
  t.ok('照合で解決して同じ版の通知を重ねない', saves.value() === 'third' && !saves.store.getState().operations.length);
}
