// 通知の画面側: この PC の通知（切った種類・見ている会話・失敗）、見ている会話の知らせ（presence）、
// 設定 › 通知の文言の部品、スマホのアプリの帯と通知から開く会話、デスクトップ版の OS 通知の失敗の種類。ブラウザーは使わない（DOM の身代わり）。
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { makeEnv } from '../lib/window-env.mjs';
import { loadReactView } from '../lib/load-react-view.mjs';
import { createCompletionNotifications, createClientCompletionNotifications, desktopFront } from '../../web/notifications.mjs';
import { createPresenceReporter, mountConversationPresence, REFRESH_MS } from '../../web/presence.mjs';
import { phoneState, lastSentText } from '../../web/notify-settings.mjs';
import { setupMobileNotify } from '../../web/mobile-notify.mjs';
import { createCallFakes, fixtures } from '../lib/call-contract.mjs';

const { createDesktopNotifications } = createRequire(import.meta.url)('../../desktop/notifications.cjs');

export const name = 'notify-web';
export const title = '通知の画面側: この PC の設定・見ている間は出さない・失敗・presence・設定 › 通知の部品・スマホの帯と通知から開く会話';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function fakeTab() {
  const document = Object.assign(new EventTarget(), {
    hidden: false, visibilityState: 'visible', styleSheets: [], documentElement: { getAttribute: () => null },
  });
  const timers = new Map(), notices = new Set();
  let clock = 8000;
  const host = {
    document, notices, now: () => clock,
    focus() { host.show(true); },
    show(visible) {
      document.hidden = !visible;
      document.visibilityState = visible ? 'visible' : 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
    },
    setTimeout(fn, ms) {
      const timer = { fn, at: clock + ms };
      timers.set(timer, timer);
      return timer;
    },
    clearTimeout(timer) { timers.delete(timer); },
    tick(ms) {
      clock += ms;
      for (const timer of timers.values()) {
        if (timer.at <= clock) { timers.delete(timer); timer.fn(); }
      }
    },
    Notification: class {
      static permission = 'granted';
      constructor(title, options) { Object.assign(this, { title, options }); notices.add(this); }
      close() { notices.delete(this); }
    },
  };
  return host;
}

function listen(host, controller = createCallFakes(), self) {
  const state = { sounds: 0, quiet: false };
  const notifications = createClientCompletionNotifications({ host, document: host.document });
  const attention = notifications.createAttention({
    now: host.now, dispatch: controller.dispatch, quiet: () => state.quiet, self,
    sound() { state.sounds++; return () => state.sounds--; },
    renderCards(props) { Object.assign(state, props); },
  });
  return Object.assign(state, attention);
}

async function incomingCalls(t) {
  const event = signal => fixtures.events.find(f => f.event.signal === signal).event;
  const pending = fixtures.responses['call.pending'];
  const ring = event('ring'), closed = event('ringClosed');
  {
    const pc = fakeTab(), updates = [];
    pc.plyDesktop = { callNotification: {
      update(hostId, data, labels, uid) { updates.push({ hostId, data, uid }); },
      onAction() { return () => {}; },
    } };
    const owner = listen(pc, undefined, id => ({ uid: id === 'local' ? null : 'member' }));
    pc.show(false);
    owner.onPending('local', pending);
    owner.onRing('other', ring);
    t.ok('背面の着信は自分のホストではオーナー、別のホストではその接続の本人へ渡す',
      updates.some(x => x.hostId === 'local' && x.uid === null && x.data.kind === 'callRing')
      && updates.some(x => x.hostId === 'other' && x.uid === 'member' && x.data.kind === 'callRing'));
    pc.show(true);
    t.ok('自分のホストのオーナーの着信も前面ではカードで表示', owner.items.some(i => i.hostId === 'local'));
    owner.dispose();
  }
  {
    const pc = fakeTab(), updates = [], controller = createCallFakes();
    let action, uid = 'one';
    pc.plyDesktop = { callNotification: {
      update(hostId, data, labels) { updates.push({ hostId, data, labels }); },
      onAction(fn) { action = fn; return () => { action = null; }; },
    } };
    const desktop = listen(pc, controller, () => ({ uid }));
    const answer = { hostId: 'local', ringId: ring.ringId, action: 'accept' };
    pc.show(false);
    desktop.onRing('local', { ...ring, label: '' });
    desktop.refresh();
    const [first] = updates;
    t.ok('デスクトップの背面は着信を一度だけ渡す。外部宛ては訳語', updates.length === 1 && !pc.notices.size
      && first.data.kind === 'callRing' && first.data.fromName === ring.from.name && first.data.label === ''
      && first.labels.body && first.labels.accept && first.labels.decline && first.labels.title.includes(ring.from.name));
    pc.show(true);
    t.ok('前面は通知を消してカードだけ', updates.at(-1).data.kind === 'callClose' && desktop.items.length === 1);
    pc.show(false);
    await action({ ...answer, hostId: 'other' }, uid);
    await action(answer, 'two');
    t.ok('別ホストと別人の操作は渡さない', !controller.calls.length);
    await Promise.all([action(answer, uid), action(answer, uid)]);
    t.ok('通知からも同じ制御部へ一度だけ渡す', controller.calls.length === 1
      && controller.calls[0].args.value.hostId === 'local' && updates.at(-1).data.kind === 'callClose');
    desktop.onRing('other', ring);
    desktop.onRing('other', closed);
    t.ok('別端末で応答したら消す', updates.at(-1).hostId === 'other' && updates.at(-1).data.kind === 'callClose');
    desktop.onRing('third', ring);
    uid = 'two';
    await action({ ...answer, hostId: 'third' }, 'one');
    t.ok('別の人への切替後は応答しない', controller.calls.length === 1 && updates.at(-1).data.kind === 'callClose');
    desktop.onPending('fourth', { ...pending, serverNow: ring.expiresAt - 1000 });
    pc.tick(1000);
    t.ok('残り時間で消す', updates.at(-1).hostId === 'fourth' && updates.at(-1).data.kind === 'callClose');
    desktop.dispose();
    t.ok('終了時に購読を外す', !action);
  }
  const host = fakeTab(), ctrl = createCallFakes(), a = listen(host, ctrl);
  a.onRing('local', ring);
  a.onPending('local', pending);
  a.onRing('other', ring);
  t.ok('再送は重ねず、別ホストの同じ番号は積み、音は一つ', a.items.length === 2 && a.sounds === 1);
  await a.dispatch({ requestId: 'accept-1', action: 'accept', value: { hostId: 'other', ringId: ring.ringId } });
  t.ok('参加を制御部へ渡し対象だけ消す', ctrl.calls[0].args.action === 'accept' && a.items.length === 1 && a.items[0].hostId === 'local');
  host.show(false);
  host.tick(500);
  t.ok('背面は通知だけ', !a.items.length && !a.sounds && host.notices.size === 1);
  [...host.notices][0].onclick();
  t.ok('通知を押すと元のタブのカードに戻る', !host.notices.size && a.items.length === 1 && a.sounds === 1);
  a.quiet = true;
  a.refresh();
  t.ok('応答不可では音を止める', !a.sounds);
  host.show(false);
  host.tick(500);
  t.ok('応答不可では通知を出さない', !host.notices.size);
  a.quiet = false;
  a.refresh();
  host.tick(500);
  a.onRing('local', closed);
  a.onPending('local', pending);
  host.show(true);
  t.ok('別端末で閉じた着信は通知も音も消え、古い一覧で戻らない', !host.notices.size && !a.sounds && !a.items.length);
  a.dispose();

  const b = listen(host);
  host.Notification.permission = 'default';
  host.show(false);
  b.onPending('local', { ...pending, serverNow: ring.expiresAt - 1000 });
  host.tick(500);
  t.ok('未許可の背面ではカードだけで音なし', b.items.length === 1 && !b.sounds && !host.notices.size);
  host.show(true);
  b.onRing('local', ring);
  host.tick(500);
  t.ok('時計が違っても再送と前面復帰で期限は延びない', !b.items.length && !b.sounds);
  b.dispose();

  host.Notification.permission = 'granted';
  const guest = listen(host);
  const { room, ...fields } = ring;
  host.show(false);
  guest.onRing('local', { ...fields, guestRef: 'guest', label: '', serverNow: ring.expiresAt - 1000 });
  host.tick(500);
  t.ok('外部招待では場所を含まない訳語を通知に使う', [...host.notices][0].options.body === '通話を始めました');
  host.tick(500);
  t.ok('背面でも期限で通知を閉じる', !host.notices.size);
  guest.dispose();
  host.show(true);
  host.plyRemote = {};
  const ios = listen(host);
  ios.onRing('local', ring);
  t.ok('iOS は前面でカードを表示', ios.items.length === 1);
  host.show(false);
  host.tick(500);
  t.ok('iOS の背面は通知も音も出さない', !ios.items.length && !ios.sounds && !host.notices.size);
  ios.dispose();

  // 同じオリジンのタブで一つのロックを共有。前面への引き渡しも試す。
  const tabs = [fakeTab(), fakeTab()];
  const channels = new Set();
  let tail = Promise.resolve();
  const locks = { request(key, opts, run) { return tail = tail.then(run); } };
  class Channel {
    constructor() { channels.add(this); }
    postMessage(data) {
      for (const ch of channels) if (ch !== this) queueMicrotask(() => ch.onmessage({ data }));
    }
    close() { channels.delete(this); }
  }
  const [first, second] = tabs.map(tab => {
    tab.navigator = { locks };
    tab.BroadcastChannel = Channel;
    const listener = listen(tab);
    listener.onRing('local', ring);
    return listener;
  });
  await new Promise(setImmediate);
  t.ok('同じホストのタブ二つでもカードと音は一つ', first.items.length + second.items.length === 1 && first.sounds + second.sounds === 1);
  tabs[0].show(false);
  await new Promise(setImmediate);
  tabs[0].tick(500);
  t.ok('前面の別タブに譲り通知を重ねない', second.sounds === 1 && !first.sounds && !tabs[0].notices.size);
  second.onRing('local', closed);
  await new Promise(setImmediate);
  tabs[0].tick(500);
  t.ok('閉じた後に待っていたタブで鳴り直さない', !tabs[0].notices.size && !second.sounds);
  for (const listener of [first, second]) listener.dispose();
}

async function miniWindow(t) {
  const host = fakeTab(), controller = createCallFakes();
  let mode, props, closed = 0;
  const notifications = createClientCompletionNotifications({ host, document: host.document });
  const pip = notifications.createPip({
    controller, onMode(next) { mode = next; }, renderMini(body, next) { props = next; },
  });
  host.show(false);
  t.ok('小窓非対応なら脇のカードへ', mode === 'card');
  host.show(true);
  host.documentPictureInPicture = { requestWindow: async () => { throw new Error(); } };
  host.show(false);
  await new Promise(setImmediate);
  t.ok('小窓を拒否されても脇のカードへ', mode === 'card');
  const win = Object.assign(new EventTarget(), { document: { body: {} }, close() { closed++; } });
  host.show(true);
  host.documentPictureInPicture.requestWindow = async () => win;
  host.show(false);
  await new Promise(setImmediate);
  controller.emitView({ ...fixtures.view, revision: 2 });
  t.ok('小窓で同じ通話の更新を受ける', mode === 'pip' && props.view.revision === 2);
  host.show(true);
  t.ok('復帰で小窓を外して通話は続く', mode === 'page' && !props && closed === 1 && !controller.calls.length);
  host.show(false);
  pip.onEnd();
  await new Promise(setImmediate);
  t.ok('退出後に開いた窓も閉じる', !props && closed === 2);
  pip.dispose();
}

export default async function (t) {
  await incomingCalls(t);
  await miniWindow(t);
  // ── この PC の通知 ──
  const shown = [];
  class Fake {
    static permission = 'granted';
    constructor(title, options) { this.title = title; this.options = options; shown.push(this); }
    close() {}
  }
  const host = { Notification: Fake, focus() {} };
  let pc = { done: true, reply: true, failed: true };
  let viewing = null;
  const alerts = createCompletionNotifications({ host, openSession: () => {}, settings: () => pc, isViewing: id => id === viewing });
  const ok = { type: 'completionReady', sessionId: 'a', completedAt: 10 };
  alerts.completed(ok, { title: '調査' });
  t.ok('完了は会話名つきで出る（既定）', shown.length === 1 && shown[0].title === '作業が完了しました' && shown[0].options.body === '調査');
  alerts.completed({ ...ok, completedAt: 20, outcome: 'error' }, { title: '調査' });
  t.ok('失敗は「作業が失敗しました」で出る', shown.length === 2 && shown[1].title === '作業が失敗しました' && shown[1].options.body === '調査');
  pc = { done: false, reply: true, failed: true };
  alerts.completed({ ...ok, completedAt: 30 }, { title: '調査' });
  t.ok('完了を切れば完了は出ない', shown.length === 2);
  alerts.completed({ ...ok, completedAt: 40, outcome: 'error' }, { title: '調査' });
  t.ok('完了を切っても失敗は出る', shown.length === 3);
  pc = { done: true, reply: false, failed: false };
  alerts.completed({ ...ok, completedAt: 50, outcome: 'error' });
  alerts.waiting({ type: 'permission', notifyReply: true, id: 'p1', sessionId: 'a', conversationTitle: '承認の会話' });
  t.ok('失敗と返事待ちを切れば出ない', shown.length === 3);
  pc = { done: true, reply: true, failed: true };
  alerts.waiting({ type: 'permission', notifyReply: true, id: 'p1', sessionId: 'a', conversationTitle: '承認の会話' });
  t.ok('切っている間に来た承認は、設定を戻しても後から出し直さない', shown.length === 3);
  viewing = 'a';
  alerts.completed({ ...ok, completedAt: 60 }, { title: '調査' });
  alerts.waiting({ type: 'permission', notifyReply: true, id: 'p2', sessionId: 'a' });
  alerts.completed({ ...ok, completedAt: 61, outcome: 'error' });
  t.ok('その会話を見ている間は、完了・返事待ち・失敗のどれも出ない', shown.length === 3);
  viewing = null;
  alerts.completed({ type: 'completionReady', sessionId: 'b', completedAt: 70 }, { title: '別の会話' });
  alerts.waiting({ type: 'permission', notifyReply: true, id: 'p3', sessionId: 'b', conversationTitle: '承認' });
  t.ok('別の会話の分は出る', shown.length === 5);
  // 夜の整理・心拍の隠れた会話は、完了も失敗も出さない（server が completionReady の bot に種類を載せる。一覧にまだ無い会話でも効く）
  alerts.completed({ type: 'completionReady', sessionId: 'learn-1', completedAt: 80, bot: 'learner' });
  alerts.completed({ type: 'completionReady', sessionId: 'learn-2', completedAt: 81, bot: 'learner', outcome: 'error' });
  alerts.completed({ type: 'completionReady', sessionId: 'pulse-1', completedAt: 82, bot: 'pulse', outcome: 'error' });
  t.ok('隠れた会話（learner・pulse）は完了も失敗も出ない', shown.length === 5);
  // スレッド・DM・ルーティンの bot の会話は、投稿の行き先（channelPost）が付かない完了は出さず（黙って終えた回）、失敗は出す
  alerts.completed({ type: 'completionReady', sessionId: 'th-1', completedAt: 90, bot: 'thread' });
  alerts.completed({ type: 'completionReady', sessionId: 'dm-1', completedAt: 91 }, { title: 'DM', bot: { botId: 'b_1', kind: 'dm' } });
  t.ok('bot の会話の完了は出ない（event の bot か、一覧の会話の bot で見分ける）', shown.length === 5);
  alerts.completed({ type: 'completionReady', sessionId: 'th-1', completedAt: 92, bot: 'thread', outcome: 'error' }, { title: '#dev のスレッド' });
  t.ok('bot の会話の失敗は出る', shown.length === 6 && shown[5].title === '作業が失敗しました');

  // デスクトップ版の OS 通知（失敗の種類）
  const native = [];
  class NativeNotice {
    static isSupported() { return true; }
    constructor(o) { this.o = o; native.push(o); }
    on() {} show() {}
  }
  const notify = createDesktopNotifications({ Notification: NativeNotice, getWindow: () => null, icon: '' });
  t.ok('OS 通知: 失敗は completedAt で重複を抑えて出る', notify({ sessionId: 'a', kind: 'failed', completedAt: 5, title: '作業が失敗しました', body: 'x' }) === true
    && notify({ sessionId: 'a', kind: 'failed', completedAt: 5, title: '作業が失敗しました', body: 'x' }) === false
    && native[0].title === '作業が失敗しました');
  t.ok('OS 通知: 知らない種類・completedAt の無い失敗は受けない', notify({ sessionId: 'a', kind: 'weird', completedAt: 6, body: 'x' }) === false
    && notify({ sessionId: 'a', kind: 'failed', body: 'x' }) === false);
  t.ok('OS 通知: 見出しが無ければ失敗の既定の文', notify({ sessionId: 'z', kind: 'failed', completedAt: 1, body: 'x' }) === true && native.at(-1).title.length > 0 && native.at(-1).title !== native[0].body);

  // ── 「見ている」の判定（OS の前面と、Chats・Channels の面が実際に出ているかを見る） ──
  {
    const mainSurface = { inert: false };
    const bodyClasses = new Set();
    const view = {
      visibilityState: 'visible', hasFocus: () => true,
      body: { classList: { contains: name => bodyClasses.has(name) } },
      querySelector: selector => selector === 'body > main' ? mainSurface : null,
    };
    let front = true, tab = 'chats', scope = null, modal = null, at = 0;
    const showNative = next => {
      tab = next;
      bodyClasses.delete('settings'); bodyClasses.delete('app-area-open');
      if (next === 'channels') bodyClasses.add('channels'); else bodyClasses.delete('channels');
    };
    const coverNative = kind => bodyClasses.add(kind);
    const make = plyDesktop => {
      const sink = [];
      const host = { plyDesktop, Notification: class { static permission = 'granted'; constructor(title) { sink.push(title); } close() {} }, focus() {} };
      const ports = { document: view, host, notifyPc: { done: true, reply: true, failed: true }, shellStopped: false,
        state: { current: 'chat-1' }, modalWatchId: () => modal, channelsUi: { get tab() { return tab; }, completionScope: () => scope },
        notificationNavigation: { open: () => {} }, openNotificationSettings: () => {} };
      const api = createClientCompletionNotifications(ports);
      /** 完了が来て、通知が出たか（出た = 見ていない） */
      const notified = event => { const before = sink.length; api.completionNotifications.completed({ type: 'completionReady', completedAt: ++at, ...event }, { title: 't' }); return sink.length > before; };
      return { api, ports, notified };
    };
    const d = make({ windowFront: { get: () => front } });
    front = false;
    t.ok('「見ている」: OS で前面でなければ、開いているチャットでも見ていない（通知が出る）', d.api.watchingNow() === false && d.notified({ sessionId: 'chat-1' }) === true);
    front = true; showNative('channels');
    t.ok('「見ている」: bot のタブを表示中は、最後に開いたチャットが終わっても見ていない（通知が出る）', d.api.viewingChat() === null && d.notified({ sessionId: 'chat-1' }) === true);
    showNative('chats');
    t.ok('「見ている」: 前面でチャットのタブにその会話を出していれば見ている（通知は出ない）', d.api.viewingChat() === 'chat-1' && d.notified({ sessionId: 'chat-1' }) === false);
    bodyClasses.add('frame-hosted-area');
    t.ok('「見ている」: 受信トレイの横にチャットの面が残っている間は見ている', d.api.viewingChat() === 'chat-1' && d.notified({ sessionId: 'chat-1' }) === false);
    bodyClasses.delete('frame-hosted-area');
    coverNative('settings');
    t.ok('「見ている」: 設定でチャットの面が覆われていれば見ていない', d.api.viewingChat() === null && d.notified({ sessionId: 'chat-1' }) === true);
    showNative('chats'); coverNative('app-area-open');
    t.ok('「見ている」: ページでチャットの面が覆われていれば見ていない', d.api.viewingChat() === null && d.notified({ sessionId: 'chat-1' }) === true);
    showNative('chats');
    mainSurface.inert = true;
    t.ok('「見ている」: 右パネルが main を覆って inert にしていれば見ていない', d.api.viewingChat() === null && d.notified({ sessionId: 'chat-1' }) === true);
    mainSurface.inert = false;
    t.ok('「見ている」: 広い画面で右パネルと並んでいる間はチャットを見ている', d.api.viewingChat() === 'chat-1' && d.notified({ sessionId: 'chat-1' }) === false);
    modal = 'child-1'; showNative('channels');
    t.ok('「見ている」: 前面でモーダルを開いている子の会話は、タブに関わらず見ている', d.notified({ sessionId: 'child-1' }) === false);
    front = false;
    t.ok('「見ている」: 前面でなければモーダルの子の会話も見ていない', d.notified({ sessionId: 'child-1' }) === true);
    modal = null; scope = { channelId: 'c1', threadId: 't1' };
    const thread = { sessionId: 'th-1', bot: 'thread', channelPost: { channelId: 'c1', threadId: 't1' } };
    front = true; showNative('channels');
    t.ok('「見ている」: 前面で bot のスレッドを見ていれば見ている（今の completionScope のまま）', d.notified(thread) === false);
    coverNative('settings');
    t.ok('「見ている」: 設定で bot の面が覆われていれば、開いているスレッドも見ていない', d.notified(thread) === true);
    showNative('channels');
    front = false;
    t.ok('「見ている」: 前面でなければ、スレッドを開いていても見ていない', d.notified(thread) === true);

    // ブラウザー・スマホのアプリ（windowFront が無い）も、可視な面がどれかはデスクトップ版と同じ
    const b = make(undefined);
    showNative('channels'); front = false;
    t.ok('「見ている」: ブラウザー版でも bot のタブを表示中はチャットを見ていない', b.api.watchingNow() === true && b.api.viewingChat() === null && b.notified({ sessionId: 'chat-1' }) === true);
    showNative('chats');
    t.ok('「見ている」: ブラウザー版でチャットの面にその会話を出していれば見ている', b.api.viewingChat() === 'chat-1' && b.notified({ sessionId: 'chat-1' }) === false);
    coverNative('app-area-open');
    t.ok('「見ている」: ブラウザー版でもページでチャットの面が覆われていれば見ていない', b.api.viewingChat() === null && b.notified({ sessionId: 'chat-1' }) === true);
    showNative('chats');
    view.visibilityState = 'hidden';
    t.ok('「見ている」: 画面が隠れていれば見ていない', b.api.watchingNow() === false);
    view.visibilityState = 'visible';
    b.ports.shellStopped = true;
    t.ok('「見ている」: スマホの殻が背面なら見ていない', b.api.watchingNow() === false);
    t.ok('desktopFront: windowFront が無ければ null・あれば真偽（読めなければ前面扱い）', desktopFront({}) === null && desktopFront({ plyDesktop: { windowFront: { get: () => false } } }) === false
      && desktopFront({ plyDesktop: { windowFront: { get: () => { throw new Error('x'); } } } }) === true);
  }

  // ── presence の知らせ ──
  let clock = 1000;
  const sent = [];
  let cur = null, vis = true;
  const rep = createPresenceReporter({ send: (v, s) => { sent.push([v, s]); }, current: () => cur, visible: () => vis, now: () => clock });
  t.ok('presence: 会話が無ければ見ていない（最初の 1 回だけ送る）', rep.report() === true && sent.at(-1)[0] === false && rep.report() === false);
  cur = 'pending-abc';
  t.ok('presence: 作成中の仮の id は会話として数えない', rep.report() === false);
  cur = 's1';
  t.ok('presence: 会話を開くと送る', rep.report() === true && sent.at(-1)[0] === true && sent.at(-1)[1] === 's1');
  t.ok('presence: 変わらなければ送らない', rep.report() === false);
  clock += REFRESH_MS - 1;
  t.ok('presence: 見ている間は 1 分たつまで送り直さない', rep.report() === false);
  clock += 2;
  t.ok('presence: 1 分たったら送り直す', rep.report() === true);
  vis = false;
  t.ok('presence: 画面が隠れたら見ていないと送る', rep.report() === true && sent.at(-1)[0] === false);
  clock += REFRESH_MS * 3;
  t.ok('presence: 見ていない間は更新を重ねない', rep.report() === false);
  vis = true; cur = 's2';
  rep.report();
  t.ok('presence: 別の会話に移れば送る', sent.at(-1)[1] === 's2');
  rep.report(true);
  t.ok('presence: つなぎ直したときは force で送り直す', sent.length >= 2 && sent.at(-1)[1] === 's2' && sent.at(-2)[1] === 's2');
  {
    // 描き終えた位置（shownAt）: 描き終えた会話だけに付け、変わったら送り直す（ホストは通知の一覧をここまでだけ既読にする）
    const got = [], shownMap = new Map();
    let c2 = 's1', v2 = true;
    const r2 = createPresenceReporter({ send: (v, s, at) => { got.push([v, s, at]); }, current: () => c2, visible: () => v2, shown: id => shownMap.get(id) ?? null, now: () => clock });
    r2.report();
    t.ok('presence: 読み込み中（描き終えていない）は shownAt を付けない', got.at(-1)[0] === true && got.at(-1)[2] === null);
    shownMap.set('s1', 500);
    t.ok('presence: 描き終えたら、その位置を付けて送り直す', r2.report() === true && got.at(-1)[2] === 500);
    c2 = 's2';
    t.ok('presence: 別の会話へ移れば、前の会話の位置を持ち越さない', r2.report() === true && got.at(-1)[1] === 's2' && got.at(-1)[2] === null);
    v2 = false;
    t.ok('presence: 見ていない間は位置を付けない', r2.report() === true && got.at(-1)[0] === false && got.at(-1)[2] === null);
  }
  {
    const env = makeEnv();
    const previousAdd = Object.getOwnPropertyDescriptor(globalThis, 'addEventListener');
    Object.defineProperty(globalThis, 'addEventListener', { value: env.window.addEventListener.bind(env.window), writable: true, configurable: true });
    let mounted = null;
    try {
      const channelSent = [];
      const rawScope = { channelId: 'c1', threadId: 't1', shownAt: 700 };
      let shownScope = null;
      mounted = mountConversationPresence({
        presentMobileNotify: () => {}, openNotificationTarget: () => {}, conversationSupport: { presence: () => {} },
        state: { current: null }, watchingNow: () => true, displayed: { shownUpTo: () => null },
        channelActions: { reportPresence: (...args) => { channelSent.push(args); } },
        channelsUi: { currentHostId: () => null, completionScope: () => rawScope, foregroundChanged() {} },
        modalPresence: { report() {}, start() {}, stop() {} },
        viewingChat: () => null, viewingChannelScope: () => shownScope,
      });
      mounted.channelPresence.report();
      t.ok('presence: Channels の面が隠れていれば、completionScope が残っていても見ていないと送る', channelSent.at(-1)?.[0] === false && channelSent.at(-1)?.[1] === null);
      shownScope = rawScope;
      mounted.channelPresence.report();
      t.ok('presence: Channels の面が出ていれば、範囲と描き終えた位置を送る', channelSent.at(-1)?.[0] === true && channelSent.at(-1)?.[1] === 'channel:c1:t1:' && channelSent.at(-1)?.[2] === 700);
    } finally {
      mounted?.presenceReporter.stop(); mounted?.channelPresence.stop();
      if (previousAdd) Object.defineProperty(globalThis, 'addEventListener', previousAdd); else delete globalThis.addEventListener;
      env.restore();
    }
  }
  const failing = createPresenceReporter({ send: () => Promise.reject(new Error('not connected')), current: () => 's1', visible: () => true, now: () => clock });
  failing.report();
  await sleep(5);
  t.ok('presence: 送れなかったら次の機会に送り直す', failing.report() === true);

  // ── 設定 › 通知の部品 ──
  const now = Date.parse('2026-10-03T12:50:00+09:00');
  const todayLocal = new Date(now);
  const sameDayIso = new Date(todayLocal.getFullYear(), todayLocal.getMonth(), todayLocal.getDate(), 1, 5).toISOString();
  t.ok('最後に送った時刻: 無ければ「まだ送っていません」', lastSentText(null, now) === 'まだ送っていません' && lastSentText('bad', now) === 'まだ送っていません');
  t.ok('最後に送った時刻: 今日なら時刻、前の日なら日付つき', /^最後に送った \d{1,2}:\d{2}$/.test(lastSentText(sameDayIso, now)) && /^最後に送った \d{1,2}\/\d{1,2}/.test(lastSentText('2026-10-01T03:00:00Z', now)));
  t.ok('スマホの状態: 登録済み・端末で入・止めていない → オン（切り替えられる）', JSON.stringify(phoneState({ notify: { registered: true, enabled: true, muted: false } })) === JSON.stringify({ on: true, switchable: true, hint: '' }));
  t.ok('スマホの状態: ホストで止めた → オフ（戻せる）', phoneState({ notify: { registered: true, enabled: true, muted: true } }).on === false && phoneState({ notify: { registered: true, enabled: true, muted: true } }).switchable === true);
  t.ok('スマホの状態: スマホ側でオフ → ここでは切り替えられず、理由を添える', (() => { const s = phoneState({ notify: { registered: true, enabled: false, muted: false } }); return !s.on && !s.switchable && s.hint === 'スマホ側でオフ'; })());
  t.ok('スマホの状態: 一度も登録していない → オフで理由なし', (() => { const s = phoneState({ notify: { registered: false } }); return !s.on && !s.switchable && s.hint === ''; })());

  // ── スマホのアプリの帯と通知から開く会話 ──
  const opened = [];
  const { createMobileNotifyBand } = await loadReactView(new URL('../../web/ui/conversation-support/MobileNotifyBand.tsx', import.meta.url));
  const env = makeEnv();
  try {
    const bandEl = env.side;
    bandEl.hidden = true;
    const listeners = {};
    let st = { enabled: false, dismissed: false };
    const events = { enabled: 0, dismissed: 0 };
    const shellHost = {
      plyRemote: { notify: { state: async () => st, enable: async () => { events.enabled++; st = { enabled: true }; }, dismiss: () => { events.dismissed++; } } },
      addEventListener: (type, fn) => { listeners[type] = fn; },
      location: { href: 'http://127.0.0.1:41000/?token=abc&open=sess-9' },
      history: { replaceState: (_s, _t, url) => { shellHost.location.href = 'http://127.0.0.1:41000' + url; } },
    };
    const mobile = setupMobileNotify({ host: shellHost, present: createMobileNotifyBand(bandEl, createRoot), openSession: id => opened.push(id) });
    await mobile.completed(true);
    t.ok('帯: 履歴の再生（リプレイ）の完了では出さない', bandEl.hidden === true);
    await mobile.completed(false);
    t.ok('帯: 最初の作業が終わったとき、通知がオフなら「離れていても知らせますか？」を出す', bandEl.hidden === false && bandEl.textContent.includes('離れていても知らせますか？') && bandEl.textContent.includes('オンにする'));
    const buttons = bandEl.querySelectorAll('button');
    t.ok('帯: 「あとで」には名前がある', buttons.length === 2 && buttons[1].getAttribute('aria-label') === 'あとで');
    flushSync(() => buttons[0].click());
    await Promise.resolve();
    t.ok('帯: 「オンにする」で殻に頼み、帯を閉じる', events.enabled === 1 && bandEl.hidden === true);
    await mobile.completed(false);
    t.ok('帯: すでにオンなら出さない', bandEl.hidden === true);
    st = { enabled: false, dismissed: false };
    await mobile.completed(false);
    flushSync(() => bandEl.querySelectorAll('button')[1].click());
    t.ok('帯: 「あとで」で殻に覚えさせて閉じる', events.dismissed === 1 && bandEl.hidden === true);
    st = { enabled: false, dismissed: true };
    await mobile.completed(false);
    t.ok('帯: 閉じたことがあれば二度と出さない', bandEl.hidden === true);
    t.ok('通知から開く: URL の ?open= を 1 回だけ取り出して URL から消す', mobile.takeOpenRequest() === 'sess-9' && shellHost.location.href === 'http://127.0.0.1:41000/?token=abc' && mobile.takeOpenRequest() === null);
    listeners['plyremote:open']({ detail: { sessionId: 'sess-3' } });
    listeners['plyremote:open']({ detail: {} });
    t.ok('通知から開く: 開いている間は plyremote:open でその会話を開く', opened.join() === 'sess-3');
    const plain = setupMobileNotify({ host: { addEventListener() {} }, present: () => {}, openSession: () => {} });
    await plain.completed(false);
    t.ok('スマホのアプリでなければ何もしない', plain.available === false && plain.takeOpenRequest() === null);
  } finally {
    await new Promise(resolve => setImmediate(resolve));
    env.restore();
  }
  void EventEmitter;
}
