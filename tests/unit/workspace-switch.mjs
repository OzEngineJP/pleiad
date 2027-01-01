import { createTransport } from '../../web/transport.mjs';
import { channelOwnerForEvent, workspaceEvents } from '../../core/workspace-events.mjs';
import { announceWorkspaceSwitch, wireWorkspaceReconnect, reopenAfterWorkspaceSwitch, workspaceSwitchDetail } from '../../web/workspace-switch.mjs';

export const name = 'workspace-switch';
export const title = 'ワークスペースの切り替え: 前に開いていた会話を開き直すか、空の状態へ倒すか';

export default async function (t) {
  const bulk = Promise.withResolvers();
  const transport = createTransport({ message: key => key, canSend: () => true, fetchBulk: () => bulk.promise });
  const frames = [];
  transport.subscribe(frame => frames.push(frame.event?.type));
  let closed = 0;
  const socket = { readyState: WebSocket.OPEN, send() {}, close() {
    closed++;
    receive({ kind: 'event', event: { type: 'channelPost' } });
  } };
  const receive = frame => socket.onmessage({ data: JSON.stringify(frame) });
  transport.attach(socket, { open() {}, close() {} });
  const history = transport.request('loadSession').catch(error => error.disconnected);
  const post = transport.request('invoke', { op: 'channels.list' }).catch(error => error.disconnected);
  receive({ kind: 'response', id: '1', ok: true, bulk: '/bulk/old' });
  const doc = new EventTarget();
  const switches = [];
  let peers = 0, holds = 0;
  const connected = wireWorkspaceReconnect({
    doc, hold() { holds++; return () => { holds--; }; },
    reconnectPeers() { peers++; },
    reconnect() {
      transport.retire();
      transport.attach({ ...socket }, { open() {}, close() {} });
    },
  });
  doc.addEventListener('pleiad:workspace-switched', event => switches.push(event.detail.workspaceId));
  const organization = { workspaceId: 'acme', switchId: 1 };
  const first = announceWorkspaceSwitch(organization, doc);
  const duplicate = announceWorkspaceSwitch(organization, doc);
  t.ok('選択の応答と全画面への通知で接続は一度だけ張り直す', first === duplicate && closed === 1 && peers === 1 && transport.generation === 2);
  socket.onclose();
  for (const type of ['sessionsChanged', 'channelsChanged', 'notificationsChanged']) receive({ kind: 'event', event: { type } });
  receive({ kind: 'response', id: '2', ok: true, result: 'old' });
  bulk.resolve('old');
  t.ok('切断を頼んだ直後から、古い会話・投稿・通知と取得中の履歴を捨てる',
    await history === true && await post === true && frames.length === 0);

  const second = announceWorkspaceSwitch({ workspaceId: 'personal', switchId: 2 }, doc);
  await first;
  t.ok('接続中の再選択では古い一覧を取りに行かない', switches.length === 0 && peers === 2 && holds === 1);
  t.ok('接続完了後に最後の選択だけを一度開く', connected() && !connected() && switches.join() === 'personal');
  await second;
  await announceWorkspaceSwitch(organization, doc);
  t.ok('遅れた選択の答えは無視する', holds === 0 && peers === 2);
  const third = announceWorkspaceSwitch({ workspaceId: 'acme', switchId: 3 }, doc);
  connected({ workspaceId: 'other', switchId: 4 });
  await third;
  t.ok('つなぎ直す間の別の窓の選択を反映する', switches.join() === 'personal,other' && holds === 0);

  let lookups = 0;
  const channels = { async workspaceOf() { lookups++; return 'acme'; } };
  const windows = ['acme', 'acme'].map(workspaceId => workspaceEvents({
    workspaceId, current: () => true, sessionWorkspace: () => null,
  }));
  let deliveries = 0;
  const postToBoth = () => {
    const event = { type: 'channelPost', channelId: 'dm' };
    const owner = channelOwnerForEvent(channels, event.channelId);
    return Promise.all(windows.map(deliver => deliver(event, () => deliveries++, owner)));
  };
  await postToBoth();
  t.ok('同じ DM 投稿を2窓へ配る所属照会は1回', lookups === 1 && deliveries === 2, String(lookups));
  await postToBoth();
  t.ok('次の投稿は所属を再確認する', lookups === 2 && deliveries === 4, String(lookups));

  const received = [];
  let active = true;
  const lookup = Promise.withResolvers();
  const feed = workspaceEvents({
    workspaceId: 'acme', current: () => active, sessionWorkspace: id => id === 'mine' ? 'acme' : null,
  });
  for (const sessionId of ['mine', 'outside']) feed({ type: 'completionReady', sessionId }, () => received.push(sessionId));
  for (const channelId of ['acme', 'other', 'home']) {
    const owner = channelOwnerForEvent({
      workspaceOf: async id => id === 'home' ? null : id, home: async () => ({ id: 'home' }),
    }, channelId);
    await feed({ type: 'channelPost', channelId }, () => received.push(channelId), owner);
  }
  const late = feed({ type: 'channelPost', channelId: 'slow' }, () => received.push('late'), () => lookup.promise);
  await Promise.resolve();
  active = false;
  lookup.resolve({ workspaceId: 'acme' });
  await late;
  t.ok('新しい接続の会話と投稿を絞り、一時チャットは残し、確認中の再切替後には配らない',
    received.join() === 'mine,acme,home');

  const sessions = [{ id: 'conv-a' }, { id: 'conv-b' }];
  t.ok('一覧にまだある会話は開き直す', reopenAfterWorkspaceSwitch(sessions, 'conv-b') === 'conv-b');
  t.ok('無い・消えている会話は開かない（空の状態へ）', reopenAfterWorkspaceSwitch(sessions, 'gone') === null);
  t.ok('前の会話を知らない（null・空・文字列でない）ときも開かない',
    [null, undefined, '', 42, {}].every(value => reopenAfterWorkspaceSwitch(sessions, value) === null));
  t.ok('一覧がまだ無いときも開かない', reopenAfterWorkspaceSwitch(undefined, 'conv-a') === null);
  t.ok('id の無い行が混ざっていても落ちない', reopenAfterWorkspaceSwitch([null, {}, { id: 'conv-a' }], 'conv-a') === 'conv-a');
  // サーバーが全員へ送る「切り替えによる一覧の知らせ」を、切り替えた窓と同じ知らせの形に直す
  t.ok('切り替えの印は workspaceId と lastSessionId・switchId の知らせになる（無い値は null・省く）',
    JSON.stringify(workspaceSwitchDetail({ workspaceId: 'acme', lastSessionId: 'conv-a', switchId: 3 })) === '{"workspaceId":"acme","lastSessionId":"conv-a","switchId":3}'
    && JSON.stringify(workspaceSwitchDetail({ workspaceId: 'acme' })) === '{"workspaceId":"acme","lastSessionId":null}'
    && JSON.stringify(workspaceSwitchDetail({ workspaceId: 'acme', lastSessionId: '', switchId: 'x' })) === '{"workspaceId":"acme","lastSessionId":null}');
  t.ok('workspaceId の無い印は知らせにしない', [null, undefined, {}, { workspaceId: '' }, { workspaceId: 7 }].every(value => workspaceSwitchDetail(value) === null));
}

