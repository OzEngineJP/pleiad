// チャンネルの通話の中身（web/call/engine.mjs）。偽の RTCPeerConnection・偽のホストの口で、つなぎ方・席・カメラ・共有・切れたときを見る
import { createCallEngine, parseIce, CAMERA, TALK_LEVEL, SLOTS } from '../../web/call/engine.mjs';

import { t as translate } from '../../web/i18n.mjs';
import { createCallController } from '../../web/ui/call/controller.mjs';
import { createCallFakes, fixtures } from '../lib/call-contract.mjs';
import { setOwnHostSource } from '../../web/host-ref.mjs';

export const name = 'channel-call-engine';
export const title = 'チャンネルの通話は後から入った側が全員へ出し、カメラは 360p・0.5 Mbps まで、切れたら restartIce を 1 回・TURN があれば relay、TURN の鍵はホストの合図で受けて取り替え、共有は 1 人ずつ';

const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

function fakeTrack(kind) {
  return { kind, enabled: true, stopped: false, onended: null, contentHint: '', stop() { this.stopped = true; } };
}

class FakeStream {
  constructor(tracks = []) { this.tracks = tracks; }
  getAudioTracks() { return this.tracks.filter((t) => t.kind === 'audio'); }
  getVideoTracks() { return this.tracks.filter((t) => t.kind === 'video'); }
}

function world({ turn = false } = {}) {
  const pcs = [];
  class FakePC {
    constructor(config) {
      this.config = config;
      this.transceivers = [];
      this.signalingState = 'stable';
      this.connectionState = 'new';
      this.localDescription = null;
      this.remoteDescription = null;
      this.candidates = [];
      this.restarts = 0;
      this.configs = [];
      this.closed = false;
      pcs.push(this);
    }
    makeTransceiver(kind, direction) {
      const params = { encodings: [{}] };
      const tr = {
        kind, direction,
        sender: {
          track: null,
          replaceTrack: async (t) => { tr.sender.track = t; },
          getParameters: () => structuredClone(params),
          setParameters: async (p) => { params.encodings = p.encodings; tr.sender.params = p; },
          params: null,
        },
        receiver: { level: 0, getSynchronizationSources: () => [{ audioLevel: tr.receiver.level }] },
      };
      this.transceivers.push(tr);
      return tr;
    }
    addTransceiver(kind, { direction }) {
      const tr = this.makeTransceiver(kind, direction);
      if (!this.queued) { this.queued = true; queueMicrotask(() => this.onnegotiationneeded?.()); }
      return tr;
    }
    getTransceivers() { return this.transceivers; }
    async createOffer() { return { type: 'offer', sdp: `offer-${pcs.indexOf(this)}` }; }
    async createAnswer() { return { type: 'answer', sdp: `answer-${pcs.indexOf(this)}` }; }
    async setLocalDescription(d) {
      this.localDescription = d;
      this.signalingState = d.type === 'offer' ? 'have-local-offer' : 'stable';
    }
    async setRemoteDescription(d) {
      this.remoteDescription = d;
      if (d.type === 'offer') {
        if (!this.transceivers.length) for (const kind of ['audio', 'video', 'video']) this.makeTransceiver(kind, 'recvonly');
        this.signalingState = 'have-remote-offer';
      } else this.signalingState = 'stable';
    }
    async addIceCandidate(c) { this.candidates.push(c); }
    restartIce() { this.restarts++; }
    setConfiguration(c) { this.configs.push(c); }
    close() { this.closed = true; }
    fail(state = 'failed') { this.connectionState = state; this.onconnectionstatechange?.(); }
  }

  const sent = [];
  const handlers = new Map();
  const link = {
    async request(op, args) {
      sent.push({ op, args });
      const h = handlers.get(op);
      if (h) return h(args);
      return {};
    },
    subscriptions: 0,
    subscribe(fn) { link.subscriptions++; link.listener = fn; return () => { link.listener = null; }; },
    listener: null,
  };
  const gum = [];
  const display = [];
  const timers = [];
  const made = [];     // getUserMedia が作った track
  const levels = [];   // 声の大きさを測り始めた track（selfLevel）
  const hold = world.holdMic;   // マイクを開き終えるのを待たせる（{ promise }）
  let clock = 1_000;
  const media = {
    link, channelId: 'c1', RTCPeerConnection: FakePC, MediaStream: FakeStream,
    getUserMedia: async (c) => {
      gum.push(c);
      if (world.denyMic && c.audio) throw new Error('denied');
      if (hold && c.audio) await hold.promise;
      const track = fakeTrack(c.audio ? 'audio' : 'video');
      made.push(track);
      return new FakeStream([track]);
    },
    selfLevel: (track) => { levels.push(track); return () => 0; },
    getDisplayMedia: async (c) => { display.push(c); return new FakeStream([fakeTrack('video')]); },
    iceServers: turn ? [{ urls: 'turn:turn.example:3478', username: 'u', credential: 'p' }] : [],
    now: () => clock,
    setInterval: (fn, ms) => { const t = { fn, ms, on: true }; timers.push(t); return t; },
    clearInterval: (t) => { t.on = false; },
  };
  const engine = createCallEngine(media);
  const frame = (event) => link.listener?.({ kind: 'event', event: { type: 'call', channelId: 'c1', ...event } });
  const tick = async (ms) => { for (const t of timers) if (t.on && t.ms === ms) t.fn(); await flush(); };
  return { engine, media, pcs, sent, handlers, link, gum, display, timers, made, levels, frame, tick, setClock: (v) => { clock = v; } };
}

const welcome = (peers = []) => ({ channelId: 'c1', self: 'me', peers, sharing: null, max: 6, seatMs: 5000, renewMs: 2000 });
const signals = (sent, kind) => sent.filter((s) => s.op === 'call.signal' && s.args.kind === kind);

async function controllerTests(t) {
  const { responses, view } = fixtures;
  const { room, callId, hostInstance, renewMs } = responses['call.join'];
  const { ringId } = responses['call.pending'].rings[0];
  const hostId = 'hostselfzzzzzzzzzzzzzzzzzz';
  setOwnHostSource(() => hostId);
  const local = world(), other = world();
  for (const w of [local, other]) {
    for (const [op, reply] of Object.entries(responses)) w.handlers.set(op, () => reply);
  }
  const voices = [], players = [], notices = [];
  /** 見ている人（deps.self）。null ならホストのオーナー（既定の uid null） */
  let viewer = null;
  local.link.onState = fn => { local.state = fn; return () => { local.state = null; }; };
  local.media.RTCPeerConnection.prototype.createOffer = async () => ({
    type: 'offer', sdp: fixtures.requests['call.signal'].sdp,
  });
  const c = createCallController({
    hostConnections: { hostConnection: id => id === hostId ? local.link : other.link },
    voice: { callLink: () => ({ token: 'fake' }) },
  }, {
    media: local.media,
    notify: message => notices.push(message),
    self: () => viewer,
    startCallUplink(options) {
      const voice = { options, sync() {}, stop() { this.stopped = true; } };
      voices.push(voice);
      return voice;
    },
    playAudio(stream) {
      const player = { stream };
      players.push(player);
      return () => { player.stopped = true; };
    },
  });
  const ui = createCallFakes({ dispatch: c.dispatch });
  let latest;
  ui.subscribe(v => { latest = v; });
  const off = c.subscribe(ui.emitView);
  let n = 0;
  const act = (action, value = null) => ui.dispatch({ action, value, requestId: 'ui-' + ++n });
  const event = (w, data) => w.link.listener({ kind: 'event', event: {
    type: 'call', sessionId: null, version: 6, room, callId, hostInstance, ...data,
  } });
  await c.refresh('otherzzzzzzzzzzzzzzzzzzzzz');
  const accepted = await act('accept', { hostId, ringId });
  await c.refresh(hostId);
  t.ok('通知のホスト ID と手元の接続で購読を共有する', local.link.subscriptions === 1);
  t.ok('通知からの応答でも手元の callLink のトークンで音声を 1 本送る',
    voices.length === 1 && voices[0].options.token === 'fake');
  const join = local.sent.find(s => s.op === 'call.join')?.args;
  t.ok('着信を照合してから応答し、同じ席のマイクだけを送る', accepted.ok && join?.intent === 'accept'
    && join.ringId === ringId && join.callId === callId && voices.length === 1
    && voices[0].options.target.peer === view.self && voices[0].options.track === local.made[0]);
  await flush();
  t.ok('直接接続の合図にも部屋と通話回を付ける', local.sent.some(({ op, args }) =>
    op === 'call.signal' && args.kind === 'offer' && args.callId === callId && args.room.kind === room.kind));
  const pc = local.pcs[0];
  pc.ontrack({ transceiver: pc.transceivers[0], track: fakeTrack('audio') });
  const row = view.rows[0];
  const signal = { signal: 'transcript', seq: 2, row };
  event(other, signal);
  event(local, { ...signal, hostInstance: 'previous' });
  event(local, { ...signal, callId: 'previous' });
  event(local, { ...signal, room: { ...room, kind: 'thread', threadId: 'thread' } });
  t.ok('同名の別ホスト・再起動前・前の回・別スレッドの字幕を無視', latest.rows.length === 0);
  const partial = { ...row, phase: 'partial', text: '', rev: 0 };
  event(local, { ...signal, row: partial });
  t.ok('話し始めの空行', latest.rows.length === 1 && latest.rows[0].text === '');
  event(local, { ...signal, seq: 3, row: { ...partial, rev: 1, text: 'H' } });
  event(local, { ...signal, seq: 4, row: partial });
  t.ok('古い途中行で戻らない', latest.rows[0].text === 'H');
  event(local, { ...signal, seq: 5 });
  event(local, { ...signal, seq: 6, row: { ...partial, rev: 3 } });
  t.ok('確定行は変更しない', latest.rows.length === 1 && latest.rows[0].text === row.text);
  local.handlers.set('call.snapshot', () => ({ ...responses['call.snapshot'], seq: 8, bots: responses['call.bot.add'].bots }));
  event(local, { signal: 'botState', seq: 8, bots: [] });
  await flush();
  t.ok('連番の欠落時は現在の状態を取り直す', latest.bots.length === 1);
  const next = { ...partial, id: 'next', rev: 1 };
  const cancel = { ...next, phase: 'final' };
  event(local, { ...signal, seq: 9, row: next });
  event(local, { ...signal, seq: 10, row: cancel });
  t.ok('同じ版の空の確定行では話し始めの印を消さない', latest.rows[1]?.id === next.id);
  event(local, { ...signal, seq: 11, row: { ...cancel, rev: 2 } });
  event(local, { ...signal, seq: 12, row: next });
  t.ok('新しい空の確定行で対象だけを消し、遅れた途中行は戻さない',
    latest.rows.length === 1 && latest.rows[0].id === row.id);
  const bot = { ...row, id: 'reply', speaker: { ...row.speaker, kind: 'bot' }, text: 'こんにちは' };
  const { onCaption } = voices[0].options;
  onCaption({ ...bot, text: '' }, { pending: true });
  event(local, { ...signal, seq: 13, row: { ...bot, phase: 'partial' } });
  t.ok('別の席が読み終えても手元で鳴る前は出さない', latest.rows.length === 1);
  onCaption({ ...bot, text: 'こん' }, { pending: true });
  t.ok('字幕とパネルに手元の途中行だけを渡す', latest.rows.length === 2 && latest.rows[1].text === 'こん');
  onCaption({ ...bot, text: 'こん' }, { cancelled: true });
  event(local, { ...signal, seq: 14, row: { ...bot, rev: 5 } });
  t.ok('割り込み後の確定で先の文字を出さない', latest.rows[1].text === 'こん' && latest.rows[1].interrupted);
  event(local, { ...signal, seq: 15, row: { ...bot, id: 'silent' } });
  t.ok('手元に音のない発言はホストの行を使う', latest.rows[2].text === bot.text);
  const finished = { ...bot, id: 'finished' };
  onCaption(finished, { pending: false });
  event(local, { ...signal, seq: 16, row: { ...finished, phase: 'partial', text: 'こん' } });
  t.ok('読み切った後に短い途中行が届いても戻らない', latest.rows[3].text === bot.text);
  event(local, { ...signal, seq: 17, row: finished });
  t.ok('通常の確定は同じ行を置き換える', latest.rows.length === 4 && latest.rows[3].phase === 'final');
  await ui.dispatch(fixtures.action);
  await act('mic', true);
  await ui.dispatch(fixtures.action);
  t.ok('再送でマイクが戻らず再生も増えない', latest.tiles[0].media.audio && players.length === 1
    && local.sent.filter(s => s.op === 'call.state').length === 2);
  const seats = responses['call.join'].peers.map(peer => [peer.id, peer.uid]);
  const tileUids = () => JSON.stringify(latest.tiles.map(({ id, uid }) => [id, uid]));
  t.ok('オーナーとして見ると、自分の枠は null で、相手の枠は席の uid のまま', tileUids() === JSON.stringify([[view.self, null], ...seats]));
  viewer = { uid: 'person-9', name: 'Kai', avatarVersion: 2 };
  await act('tab', 'people');
  t.ok('メンバーとして見ると、自分の枠はその uid', tileUids() === JSON.stringify([[view.self, viewer.uid], ...seats]));
  viewer = null;
  await act('tab', 'transcript');
  await act('retry', 'person-2');
  await act('cancel', { hostId, ringId });
  t.ok('再呼出と取消は今の回だけ', local.sent.some(s => s.op === 'call.invite' && s.args.callId === callId)
    && local.sent.some(s => s.op === 'call.cancel' && s.args.ringId === ringId));
  local.handlers.set('call.state', () => { throw Object.assign(new Error(), { code: 'CALL_NOT_JOINED' }); });
  await local.tick(renewMs);
  await flush();
  const resume = local.sent.filter(s => s.op === 'call.join').at(-1).args;
  t.ok('席切れで同じ回にだけ戻り、マイクを開き直さず以前の再生・送信を止める',
    resume.intent === 'resume' && resume.callId === callId && !resume.ringId && local.gum.length === 1
    && voices.length === 2 && voices[0].stopped && players[0].stopped);
  off();
  await act('leave');
  t.ok('退出で機器・席・延長を解放', local.made[0].stopped && local.timers.every(timer => !timer.on)
    && voices[1].stopped && local.sent.at(-1).args.callId === callId && local.sent.at(-1).op === 'call.leave');
  await act('decline', { hostId, ringId });
  t.ok('拒否はマイクを開かない', local.sent.at(-1).op === 'call.decline' && local.gum.length === 1);

  const started = Promise.withResolvers(), delayed = Promise.withResolvers();
  other.handlers.set('call.join', () => { started.resolve(); return delayed.promise; });
  const joining = act('join', { hostId: 'otherzzzzzzzzzzzzzzzzzzzzz', room, callId });
  await started.promise;
  await act('leave');
  delayed.resolve(responses['call.join']);
  const late = await joining;
  t.ok('遅れた入室はそのホストで退出し手元の音声を送らない', !late.ok && other.sent.at(-1).op === 'call.leave'
    && local.made.at(-1).stopped && !c.media() && voices.length === 2);
  other.handlers.set('call.rooms', () => ({ version: 2, rooms: [] }));
  const old = await c.refresh('otherzzzzzzzzzzzzzzzzzzzzz');
  const rejected = await act('start', { hostId: 'otherzzzzzzzzzzzzzzzzzzzzz', room });
  t.ok('旧版は更新案内だけで入室しない', !old.available && old.message && !old.rooms.length
    && rejected.errorCode === 'CALL_UPDATE_REQUIRED' && other.sent.at(-1).op === 'call.rooms' && local.gum.length === 2);
  const dm = { kind: 'channel', channelId: 'dm-1' };
  local.handlers.set('call.join', () => ({ ...responses['call.join'], room: dm,
    chat: { ...responses['call.join'].chat, channelId: dm.channelId }, peers: [] }));
  const startedDm = await act('start', { hostId, room: dm });
  const dmArgs = local.sent.filter(s => s.op === 'call.join').at(-1).args;
  t.ok('ダイレクトメッセージの開始には通話回を指定しない',
    startedDm.ok && dmArgs.room.channelId === dm.channelId && dmArgs.intent === 'start' && !('callId' in dmArgs));
  const previousWindow = globalThis.window;
  const remote = { hostId, shell: 'mobile', call: 1 };
  try {
    globalThis.window = { plyRemote: remote };
    const before = local.gum.length;
    await act('camera', true);
    t.ok('古いアプリではカメラを求めず、更新を案内する', local.gum.length === before
      && notices.length === 1 && notices[0] === translate('channels:call.notice.cameraUpdate'));
    remote.call = 2;
    await act('camera', true);
    t.ok('対応版では映像を求める', local.gum.length === before + 1 && local.gum.at(-1).video);
    remote.call = 1;
    await act('camera', false);
    t.ok('古いアプリでもカメラを切れる', local.made.at(-1).stopped && notices.length === 1);
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
  local.state('offline');
  local.state('ready');
  await flush();
  await flush();
  t.ok('接続復帰では開始を再送しない', local.sent.filter(s => s.op === 'call.join').at(-1).args.intent === 'resume');
  await act('leave');

  const { room: _, chat, ...seat } = responses['call.join'];
  const { room: ignored, ...invite } = responses['call.pending'].rings[0];
  const guestRef = 'guest-1';
  local.handlers.set('call.pending', () => ({ serverNow: invite.serverNow, rings: [{ ...invite, guestRef, label: '' }] }));
  local.handlers.set('call.join', () => ({ ...seat, guestRef, peers: [] }));
  const guest = await act('accept', { hostId, ringId });
  c.subscribe(ui.emitView);
  const denied = await act('tab', 'chat');
  const guestArgs = local.sent.filter(s => s.op === 'call.join').at(-1).args;
  t.ok('外部着信では部屋の情報を送らずチャットを開けない', guest.ok && guestArgs.guestRef === guestRef
    && !('channelId' in guestArgs) && !('room' in voices.at(-1).options.target)
    && !latest.permissions.chat && latest.chatRows.length === 0 && denied.errorCode === 'CALL_NOT_MEMBER');
  await c.dispose();
  t.ok('破棄で両ホストの購読解除', !local.link.listener && !other.link.listener);
}

export default async function (t) {
  await controllerTests(t);
  // ---- 入る: 今いる全員へ出す
  {
    const w = world();
    w.handlers.set('call.join', () => welcome([{ id: 'a', uid: 'ua', media: { audio: true } }, { id: 'b', uid: 'ub', media: { audio: false } }]));
    const ok = await w.engine.join({ audio: true });
    await flush();
    const join = w.sent.find((s) => s.op === 'call.join');
    t.ok('入る: call.join に声あり・カメラなしで入る（チャンネルの id 付き）', ok && join?.args.channelId === 'c1' && join.args.media.audio === true && join.args.media.camera === false);
    t.ok('入る: マイクは反響・雑音を抑える指定で開く', w.gum[0]?.audio?.echoCancellation === true && w.gum[0]?.audio?.noiseSuppression === true);
    t.ok('入る: 入るときは声だけで、カメラは求めない（押したときだけ。OS のカメラの許可も入るときには出ない）', w.gum.length === 1 && !w.gum[0].video);
    t.ok('mesh: 今いる 2 人それぞれに接続を作り、声・カメラ・共有の 3 本の m 行を持つ', w.pcs.length === 2 && w.pcs.every((pc) => pc.transceivers.length === SLOTS.length));
    t.ok('mesh: ホストが鍵を配らなければ ICE のサーバーは空（直につなぐだけ。STUN も足さない）', w.pcs.every((pc) => Array.isArray(pc.config.iceServers) && pc.config.iceServers.length === 0));
    const offers = signals(w.sent, 'offer');
    t.ok('mesh: 後から入った側が全員へ offer を出す', offers.length === 2 && new Set(offers.map((o) => o.args.to)).size === 2);
    t.ok('mesh: 自分の声は 1 本目の m 行に載る', w.pcs.every((pc) => pc.transceivers[0].sender.track?.kind === 'audio'));
    const snap = w.engine.snapshot();
    t.ok('状態: live・相手 2 人・始まった時刻がある', snap.state === 'live' && snap.peers.length === 2 && snap.startedAt > 0);
    t.ok('席: 延長と話している印の 2 つのタイマーを持つ', w.timers.filter((x) => x.on).length === 2 && w.timers.some((x) => x.ms === 2000));

    // 答えを受けて、候補を足す
    await w.engine.onFrame({ kind: 'event', event: { type: 'call', channelId: 'c1', signal: 'answer', from: 'a', sdp: 'ans' } });
    await flush();
    t.ok('mesh: 答えを受けたら相手の記述にする', w.pcs[0].remoteDescription?.sdp === 'ans' && w.pcs[0].signalingState === 'stable');
    w.frame({ signal: 'ice', from: 'a', candidate: { candidate: 'candidate:1', sdpMid: '0', sdpMLineIndex: 0 } });
    await flush();
    t.ok('mesh: 候補はその相手の接続に足す', w.pcs[0].candidates.length === 1);
    w.frame({ signal: 'offer', from: 'a', sdp: 'x', channelId: 'otherzzzzzzzzzzzzzzzzzzzzz' });
    await flush();
    t.ok('合図: ほかのチャンネルの合図は見ない', w.pcs.length === 2);

    // 相手が出た
    w.frame({ signal: 'left', from: 'b', reason: 'leave', sharing: null });
    t.ok('出た: 出た相手の接続を閉じて外す', w.pcs[1].closed && w.engine.snapshot().peers.length === 1);

    // 話している印
    w.pcs[0].transceivers[0].receiver.level = TALK_LEVEL * 3;
    await w.tick(250);
    t.ok('話している: 相手の音の大きさが閾値を超えたら talking', w.engine.snapshot().peers[0].talking === true);

    // 出る
    const mic = w.pcs[0].transceivers[0].sender.track;
    await w.engine.leave();
    t.ok('出る: call.leave を送り、接続を閉じ、マイクを止め、タイマーを止める',
      w.sent.at(-1).op === 'call.leave' && w.pcs[0].closed && mic.stopped && w.timers.every((x) => !x.on) && w.engine.state === 'ended');
  }

  // ---- 受ける側: 後から入った人の offer に答える。届く前の候補は取っておく
  {
    const w = world();
    w.handlers.set('call.join', () => welcome([]));
    await w.engine.join({ audio: true });
    w.frame({ signal: 'joined', peer: { id: 'n', uid: 'un', media: { audio: true } } });
    t.ok('受ける側: joined では接続を作らない（入った側が出す）', w.pcs.length === 0 && w.engine.snapshot().peers.length === 1);
    w.frame({ signal: 'ice', from: 'n', candidate: { candidate: 'candidate:early', sdpMid: '0', sdpMLineIndex: 0 } });
    w.frame({ signal: 'offer', from: 'n', sdp: 'offer-n' });
    await flush();
    const pc = w.pcs[0];
    const answers = signals(w.sent, 'answer');
    t.ok('受ける側: offer に答える（自分からは出さない）', answers.length === 1 && answers[0].args.to === 'n' && signals(w.sent, 'offer').length === 0);
    t.ok('受ける側: 3 本とも送受の向きにして、自分の声を載せる', pc.transceivers.every((tr) => tr.direction === 'sendrecv') && pc.transceivers[0].sender.track?.kind === 'audio');
    t.ok('受ける側: 先に届いた候補は記述の後に足す', pc.candidates.length === 1 && pc.candidates[0].candidate === 'candidate:early');

    // カメラ
    await w.engine.setCamera(true);
    const cam = w.gum.find((c) => c.video);
    t.ok('カメラ: 640×360・24fps までで開く', cam?.video.width.ideal === CAMERA.width && cam.video.height.ideal === CAMERA.height && cam.video.frameRate.max === CAMERA.frameRate);
    t.ok('カメラ: スマホは内側のカメラ（facingMode は ideal なので、向きの無い PC のカメラでも開ける）', cam?.video.facingMode?.ideal === 'user' && !cam.audio);
    t.ok('カメラ: 2 本目の m 行に載せ（出し直しの交渉なし）、送る速さは 0.5 Mbps まで',
      pc.transceivers[1].sender.track?.kind === 'video' && pc.transceivers[1].sender.params?.encodings[0].maxBitrate === 500_000);
    t.ok('カメラ: call.state で camera: true を知らせる', w.sent.at(-1).op === 'call.state' && w.sent.at(-1).args.media.camera === true);
    const camTrack = pc.transceivers[1].sender.track;
    await w.engine.setCamera(false);
    t.ok('カメラ: 消すと映像を止めて外す', camTrack.stopped && pc.transceivers[1].sender.track === null && w.engine.snapshot().media.camera === false);

    // マイク
    await w.engine.setAudio(false);
    t.ok('マイク: 切ると track を無効にして call.state で audio: false', w.engine.snapshot().local.audio.enabled === false && w.sent.at(-1).args.media.audio === false);
  }

  // ---- 切れたとき
  {
    const w = world();
    w.handlers.set('call.join', () => welcome([{ id: 'a', media: {} }]));
    await w.engine.join({ audio: true });
    await flush();
    const pc = w.pcs[0];
    pc.fail();
    t.ok('切れた: 出す側が restartIce で 1 回やり直す', pc.restarts === 1 && w.engine.snapshot().peers[0].conn === 'connecting');
    pc.fail();
    t.ok('切れた: TURN が無ければ 2 回目で「つながらない」', pc.restarts === 1 && pc.configs.length === 0 && w.engine.snapshot().peers[0].conn === 'lost');
    pc.fail('connected');
    t.ok('切れた: 戻れば connected', w.engine.snapshot().peers[0].conn === 'connected');
  }
  {
    const w = world({ turn: true });
    w.handlers.set('call.join', () => welcome([{ id: 'a', media: {} }]));
    await w.engine.join({ audio: true });
    await flush();
    const pc = w.pcs[0];
    pc.fail();
    pc.fail();
    t.ok('切れた: TURN があれば 2 回目は relay だけにしてもう 1 回', pc.restarts === 2 && pc.configs[0]?.iceTransportPolicy === 'relay');
    pc.fail();
    t.ok('切れた: relay でもだめなら「つながらない」', w.engine.snapshot().peers[0].conn === 'lost');
  }

  // ---- TURN の鍵（ホストが call.join・call.state の返りの ice で配る）
  {
    const ice1 = { expiresAt: '2026-12-11T01:00:00.000Z', servers: [{ urls: ['turn:turn.example:3478?transport=udp', 'turns:turn.example:5349'], username: '1:t:h', credential: 'k1' }] };
    const ice2 = { expiresAt: '2026-12-11T02:00:00.000Z', servers: [{ urls: ['turn:turn.example:3478?transport=udp'], username: '2:t:h', credential: 'k2' }] };
    const w = world();
    w.handlers.set('call.join', () => ({ ...welcome([{ id: 'a', media: {} }]), ice: ice1 }));
    const states = [];
    w.handlers.set('call.state', (args) => { states.push(args); return states.length === 2 ? { sharing: null, ice: ice2 } : { sharing: null }; });
    await w.engine.join({ audio: true });
    await flush();
    const pc = w.pcs[0];
    const first = pc.config.iceServers?.[0];
    t.ok('TURN: call.join の ice の鍵（username・credential）で接続を作る',
      first?.username === '1:t:h' && first.credential === 'k1' && first.urls.length === 2 && pc.configs.length === 0);
    await w.tick(2000);
    t.ok('TURN: 席の延長に持っている鍵の期限（iceExpiresAt）を付ける', states[0]?.iceExpiresAt === ice1.expiresAt);
    await w.tick(2000);
    const swapped = pc.configs.at(-1);
    t.ok('TURN: 違う鍵が返ったら、今の接続にも setConfiguration で入れる（relay にはしない）',
      swapped?.iceServers?.[0]?.credential === 'k2' && swapped.iceTransportPolicy === 'all');
    await w.tick(2000);
    t.ok('TURN: 取り替えた後は新しい期限を渡す', states[2]?.iceExpiresAt === ice2.expiresAt);
    pc.fail();
    pc.fail();
    t.ok('TURN: 配られた鍵があれば、2 回目の切れで relay だけにしてもう 1 回', pc.restarts === 2 && pc.configs.at(-1)?.iceTransportPolicy === 'relay' && pc.configs.at(-1)?.iceServers?.[0]?.credential === 'k2');
    w.handlers.set('call.state', () => ({ sharing: null, ice: { expiresAt: 'x', servers: [{ urls: ['turn:evil.example'] }] } }));
    const before = pc.configs.length;
    await w.tick(2000);
    t.ok('TURN: 形の悪い ice（鍵の無い turn）は使わず、今の鍵のまま', pc.configs.length === before);
  }
  // ---- 鍵の取り替え（1 時間で切れる）: TURN を通る接続と「つながらない」相手を、新しい鍵でやり直す
  {
    const ice1 = { expiresAt: '2026-12-11T01:00:00.000Z', servers: [{ urls: ['turn:turn.example:3478'], username: '1:t:h', credential: 'k1' }] };
    const ice2 = { expiresAt: '2026-12-11T02:00:00.000Z', servers: [{ urls: ['turn:turn.example:3478'], username: '2:t:h', credential: 'k2' }] };
    const w = world();
    w.handlers.set('call.join', () => ({ ...welcome([{ id: 'a', media: {} }, { id: 'b', media: {} }, { id: 'c', media: {} }]), ice: ice1 }));
    let give = null;
    w.handlers.set('call.state', () => (give ? { sharing: null, ice: give } : { sharing: null }));
    await w.engine.join({ audio: true });
    await flush();
    const [pa, pb, pc] = w.pcs;
    // a: relay でつながり直した後、また切れる
    pa.fail(); pa.fail();
    pa.fail('connected');
    pa.fail();
    t.ok('切れた: つながり直したら restarted・relayed を戻し、次の切れも restartIce からやり直す',
      pa.restarts === 3 && w.engine.snapshot().peers.find((p) => p.id === 'a').conn === 'connecting');
    pa.fail('connected');
    // b: relay でもだめで「つながらない」
    pb.fail(); pb.fail(); pb.fail();
    // c: 直につながっている（TURN を通らない）
    pc.fail('connected');
    const before = { a: pa.restarts, b: pb.restarts, c: pc.restarts };
    give = ice2;
    await w.tick(2000);
    await flush();
    t.ok('鍵: 新しい鍵が届いてすぐにはやり直さない（ほかの人に鍵が届くのを待つ）',
      pa.restarts === before.a && pb.restarts === before.b && pa.configs.at(-1)?.iceServers?.[0]?.credential === 'k2' && pa.configs.at(-1).iceTransportPolicy === 'relay');
    give = null;
    w.setClock(1_000 + 4_000);
    await w.tick(2000);
    await flush(); await flush();
    const snap = w.engine.snapshot();
    t.ok('鍵: 席の延長 2 回分の後、relay の接続は新しい鍵で restartIce（割り当てを取り直す）', pa.restarts === before.a + 1);
    t.ok('鍵: 「つながらない」相手も、新しい鍵の relay でもう 1 回つなぎ直す',
      pb.restarts === before.b + 1 && pb.configs.at(-1)?.iceTransportPolicy === 'relay' && pb.configs.at(-1)?.iceServers?.[0]?.credential === 'k2'
      && snap.peers.find((p) => p.id === 'b').conn === 'connecting');
    t.ok('鍵: TURN を通らない接続はやり直さない', pc.restarts === before.c);
    await w.tick(2000);
    await flush(); await flush();
    t.ok('鍵: やり直しは鍵 1 つにつき 1 回', pa.restarts === before.a + 1 && pb.restarts === before.b + 1);
  }

  t.ok('TURN: 画面でも形を見る（http・鍵の無い turn・多すぎる並びは断る）',
    parseIce({ expiresAt: 'e', servers: [{ urls: ['http://x'] }] }) === null
    && parseIce({ expiresAt: 'e', servers: [{ urls: ['turn:x'], username: 'u' }] }) === null
    && parseIce({ expiresAt: 'e', servers: Array.from({ length: 5 }, () => ({ urls: ['stun:x'] })) }) === null
    && parseIce({ expiresAt: 'e', servers: [{ urls: ['stun:x'] }] })?.iceServers[0].urls[0] === 'stun:x');

  // ---- 席
  {
    const w = world();
    let joins = 0;
    w.handlers.set('call.join', () => { joins++; return welcome(joins === 1 ? [] : [{ id: 'z', media: {} }]); });
    await w.engine.join({ audio: true });
    w.handlers.set('call.state', () => { throw Object.assign(new Error('gone'), { code: 'CALL_NOT_JOINED' }); });
    await w.tick(2000);
    await flush();
    t.ok('席: 延ばせなかった（CALL_NOT_JOINED）なら入り直し、今いる人とつなぎ直す', joins === 2 && w.pcs.length === 1 && w.engine.state === 'live');
    w.handlers.delete('call.state');
    w.frame({ signal: 'left', from: 'me', reason: 'removed' });
    t.ok('席: チャンネルから外された（removed）なら終える', w.engine.state === 'ended' && w.engine.snapshot().error === 'CALL_NOT_MEMBER');
  }
  {
    const w = world();
    w.handlers.set('call.join', () => { throw Object.assign(new Error('full'), { code: 'CALL_FULL' }); });
    const ok = await w.engine.join({ audio: true });
    const snap = w.engine.snapshot();
    t.ok('7 人目: CALL_FULL で入れず、理由を残し、マイクを止める', !ok && snap.state === 'ended' && snap.error === 'CALL_FULL' && snap.local.audio === null);
  }
  {
    const w = world();
    world.denyMic = true;
    w.handlers.set('call.join', () => welcome([]));
    const ok = await w.engine.join({ audio: true });
    world.denyMic = false;
    const join = w.sent.find((s) => s.op === 'call.join');
    t.ok('マイクが無い: 聞くだけで入り（audio: false）、知らせる', ok && join.args.media.audio === false && w.engine.snapshot().notice === 'mic');
  }

  // ---- マイクを開いている間に出た（許可の確認で待つ間など）
  {
    const gate = Promise.withResolvers();
    world.holdMic = gate;
    const w = world();
    world.holdMic = null;
    w.handlers.set('call.join', () => welcome([]));
    const joining = w.engine.join({ audio: true });
    await flush();
    await w.engine.leave();
    gate.resolve();
    const ok = await joining;
    await flush();
    const track = w.made.at(-1);
    t.ok('入る途中で出た: 後から開いたマイクはすぐ止め、声の大きさも測らず、席も取らない',
      !ok && track?.stopped === true && w.levels.length === 0 && w.engine.snapshot().local.audio === null && !w.sent.some((s) => s.op === 'call.join'));
  }
  {
    const gate = Promise.withResolvers();
    world.holdMic = gate;
    const w = world();
    world.holdMic = null;
    w.handlers.set('call.join', () => welcome([]));
    await w.engine.join({ audio: false });
    const turning = w.engine.setAudio(true);
    await flush();
    await w.engine.leave();
    gate.resolve();
    await turning;
    await flush();
    const track = w.made.at(-1);
    t.ok('マイクを入れる途中で出た: 後から開いたマイクはすぐ止め、声の大きさも測らない',
      track?.stopped === true && w.levels.length === 0 && w.engine.snapshot().local.audio === null && w.engine.state === 'ended');
  }

  // ---- 画面共有
  {
    const w = world();
    w.handlers.set('call.join', () => ({ ...welcome([{ id: 'a', media: {} }]), sharing: 'a' }));
    await w.engine.join({ audio: true });
    const before = w.sent.length;
    const ok = await w.engine.startShare();
    t.ok('共有: ほかの人が共有中なら席を取りに行かず「共有中」と知らせる', !ok && w.sent.length === before && w.engine.snapshot().notice === 'shareBusy');
  }
  {
    const w = world();
    w.handlers.set('call.join', () => welcome([{ id: 'a', media: {} }]));
    await w.engine.join({ audio: true });
    await flush();
    const order = [];
    w.handlers.set('call.state', (args) => { order.push(`state:${args.media.screen}`); return { sharing: args.media.screen ? 'me' : null }; });
    const ok = await w.engine.startShare(async () => { order.push('prepare'); return true; });
    t.ok('共有: 席（call.state screen: true）→ 選んだ画面を構える → getDisplayMedia の順', ok && order[0] === 'state:true' && order[1] === 'prepare' && w.display.length === 1);
    t.ok('共有: 共有の音は求めない', w.display[0].audio === false && w.display[0].video === true);
    const track = w.pcs[0].transceivers[2].sender.track;
    t.ok('共有: 3 本目の m 行に載せ、文字の読みやすさを優先する', track?.kind === 'video' && track.contentHint === 'detail' && w.engine.snapshot().sharing === 'me');
    track.onended();
    await flush();
    t.ok('共有: OS 側で止めたら外して call.state で screen: false', track.stopped && w.pcs[0].transceivers[2].sender.track === null && order.at(-1) === 'state:false');
  }
  {
    const w = world();
    w.handlers.set('call.join', () => welcome([]));
    await w.engine.join({ audio: true });
    w.handlers.set('call.state', (args) => { if (args.media.screen) throw Object.assign(new Error('busy'), { code: 'CALL_SHARE_BUSY' }); return {}; });
    const ok = await w.engine.startShare(async () => true);
    t.ok('共有: 先に取られていた（CALL_SHARE_BUSY）なら画面を開かない', !ok && w.display.length === 0 && w.engine.snapshot().notice === 'shareBusy' && w.engine.snapshot().media.screen === false);
  }
  {
    const w = world();
    w.handlers.set('call.join', () => welcome([]));
    await w.engine.join({ audio: true });
    const ok = await w.engine.startShare(async () => false);
    t.ok('共有: 選ぶのをやめたら席を返す（screen: false）', !ok && w.display.length === 0 && w.sent.at(-1).args.media.screen === false);
  }
}
