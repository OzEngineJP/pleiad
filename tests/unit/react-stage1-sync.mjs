import { commandResponse, eventFrame } from '../../core/protocol.mjs';
import { createTransport } from '../../web/transport.mjs';
import { createSaveOperation } from '../../web/ui/data/save-operation.mjs';
import { createConversationTitleSaves } from '../../web/ui/data/conversation-title.mjs';
import { createSessionListSync } from '../../web/session-list-sync.mjs';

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

  const responses = [];
  const titles = createConversationTitleSaves({
    changed() {},
    write: (id, title, reason) => new Promise((resolve, reject) => responses.push({ id, title, reason, resolve, reject })),
  });
  const change = name => titles.save('id', name, 'original', 'manual').catch(error => error);
  const value = () => titles.view('id', 'original');
  const firstTitle = change('first');
  const secondTitle = change('second');
  t.ok('タイトルは押した時点で最新の差分を表示する', value().title === 'second' && value().titleStatus === 'saving');
  await Promise.resolve();
  titles.receive('id', 'first');
  responses.shift().resolve('first');
  await firstTitle;
  responses.shift().reject(Object.assign(new Error('rejected'), { commandRejected: true }));
  await secondTitle;
  t.ok('タイトルの明示的な拒否で直前の確定値に戻る', value().title === 'first' && value().titleStatus === null);
  const oldSnapshot = titles.beforeSnapshot();
  const thirdTitle = change('third');
  await Promise.resolve();
  responses.shift().reject(Object.assign(new Error('lost'), { disconnected: true }));
  await thirdTitle;
  titles.receiveSnapshot([{ id: 'id', title: 'first' }], oldSnapshot);
  t.ok('切断したタイトルには不明を表示し、古い一覧は無視する', value().title === 'third' && value().titleStatus === 'unknown');
  titles.receiveSnapshot([{ id: 'id', title: 'third' }], titles.beforeSnapshot());
  t.ok('再接続後の一覧で保存結果が分かる', titles.view('id', 'third').titleStatus === null && titles.view('id', 'third').title === 'third');
  const lostTitle = change('lost');
  await Promise.resolve();
  responses.shift().reject(new Error('disconnected'));
  await lostTitle;
  const delayedSnapshot = titles.beforeSnapshot();
  const nextTitle = change('next');
  await Promise.resolve();
  responses.shift().resolve('next');
  await nextTitle;
  titles.receiveSnapshot([{ id: 'id', title: 'third' }], delayedSnapshot);
  t.ok('後続の保存に成功したら古い不明の差分を外し、古い一覧で上書きしない', value().title === 'next' && value().titleStatus === null);

  const pendingTitle = change('same title');
  const duplicateTitle = change('same title');
  const otherTitle = titles.save('other-id', 'same title', 'original', 'manual');
  await Promise.resolve();
  const sentIds = new Set(responses.map(({ id }) => id));
  t.ok('保存中に同じ会話の同じタイトルを押しても、会話ごとに一度だけ送信する',
    responses.length === 2 && sentIds.has('id') && sentIds.has('other-id') &&
    responses.every(({ title, reason }) => title === 'same title' && reason === 'manual'));
  for (const response of responses) response.resolve(response.title);
  await Promise.all([pendingTitle, duplicateTitle, otherTitle]);

  const list = createSessionListSync();
  const original = [{ id: 'one', status: 'old', cwd: '/old' }, { id: 'two', status: 'same' }];
  const shown = list.apply({ full: true, seq: 'host.1', rows: original });
  const snapshot = list.beginSnapshot();
  const changed = list.patch({ rows: [{ id: 'one', status: 'first' }] }, shown);
  list.patch({ rows: [{ id: 'one', status: 'other device' }, { id: 'new', status: 'fresh' }] }, changed);
  const delayed = list.apply({ full: false, base: 'host.1', seq: 'host.2', rows: [{ ...original[0], cwd: '/new' }] });
  const merged = snapshot.finish(delayed);
  t.ok('変更行だけの参照を変える', changed[1] === shown[1]);
  t.ok('遅れた一覧へ受信順の差分を重ね、一覧由来の別項目を保つ',
    merged[0].status === 'other device' && merged[0].cwd === '/new' && merged.at(-1).id === 'new');
  t.ok('通知でホストの一覧版を進めない', list.args().since === 'host.2');
}
