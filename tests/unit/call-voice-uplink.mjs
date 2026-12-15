// チャンネルの通話の声の口（C4。web/call/voice-uplink.mjs）。つなぎ・送信ゲート・mute・知らせ・bot の声・止まり方を、
// link・capture・player を偽物に差し替えて確かめる（送信ゲートは本物）。ブラウザーもネットワークも使わない。
import { startCallUplink } from '../../web/call/voice-uplink.mjs';
import { fixtures } from '../lib/call-contract.mjs';
import { VAD_THRESHOLD } from '../../web/voice/send-gate.mjs';
import { t as tr } from '../../web/i18n.mjs';

export const name = 'call-voice-uplink';
export const title = '通話の声の口: hello の宛先・話している間だけ送る・mute・書き起こしの知らせ・上限・bot の声・終わり';

const FRAME_MS = 20;
const loud = () => ({ pcm: new ArrayBuffer(640), rms: VAD_THRESHOLD * 4, ms: FRAME_MS });
const quiet = () => ({ pcm: new ArrayBuffer(640), rms: 0, ms: FRAME_MS });

function rig({ muted = false, connectFails = false, target, onCaption } = {}) {
  const sent = [], audio = [], notices = [], playerCalls = [];
  const state = { link: null, capture: null, player: null, captures: 0, closed: false, contexts: 0 };
  let resolveConnected;
  const connected = new Promise((r) => { resolveConnected = r; });
  const deps = {
    now: () => state.time ?? 0,
    createLink: (o) => {
      state.link = {
        o,
        async connect() { if (connectFails) throw new Error('refused'); },
        send: (m) => { sent.push(m); if (m.t === 'hello') resolveConnected(); },
        sendAudio: (b) => audio.push(b),
        close: () => { state.closed = true; },
      };
      return state.link;
    },
    createCapture: (o) => { state.captures++; state.capture = { o, started: false, stopped: false, async start() { this.started = true; }, async stop() { this.stopped = true; } }; return state.capture; },
    createPlayer: (o) => {
      state.player = { o, seg: (...a) => playerCalls.push(['seg', ...a]), chunk: (...a) => playerCalls.push(['chunk', ...a]), end: (...a) => playerCalls.push(['end', ...a]), fail: (...a) => playerCalls.push(['fail', ...a]), close: () => playerCalls.push(['close']) };
      state.player.pause = () => playerCalls.push(['pause']);
      state.player.resume = () => playerCalls.push(['resume']);
      state.player.position = () => ({ id: 1 });
      state.player.cancel = () => { state.busy = false; playerCalls.push(['cancel']); o.onEvent({ type: 'cancel' }); };
      state.player.busy = () => state.busy;
      return state.player;
    },
  };
  class FakeContext { constructor() { state.contexts++; } async close() {} }
  const track = { id: 'mic-1' };
  let changes = 0;
  const up = startCallUplink({ token: 'tok', channelId: 'c_call', peer: 'p_a', target, track, muted, onCaption, notify: (s) => notices.push(s), onChange: () => { changes++; }, AudioContextImpl: FakeContext, deps });
  return { up, sent, audio, notices, playerCalls, state, connected, track, changes: () => changes };
}

const settle = () => new Promise((r) => setImmediate(r));   // wait: 約束の続き（connect・start）を 1 巡り流す

export default async function (t) {
  {
    let last, tick, pos = null;
    const { requestAnimationFrame, cancelAnimationFrame } = globalThis;
    globalThis.requestAnimationFrame = fn => { tick = fn; return 1; };
    globalThis.cancelAnimationFrame = () => { tick = null; };
    try {
      const r = rig({ onCaption: (row, state) => { last = { ...row, ...state }; } });
      await r.connected;
      r.state.player.position = () => pos;
      const { onEvent } = r.state.player.o;
      const caption = { id: 'reply' };
      const seg = (id, text) => r.state.link.o.onJson({ t: 'seg', id, text, caption });
      seg(1, 'あいうえおかきくけこ');
      seg(2, 'まだです');
      onEvent({ type: 'segstart', id: 1 });
      t.ok('予約だけで耳に届く前は出さない', last.text === '');
      pos = { id: 1, elapsed: 0, total: null };
      tick();
      t.ok('鳴り始めに最初の文字', last.text === 'あ');
      pos.elapsed = 0.5;
      tick();
      t.ok('音が出そろうまでは読み上げ速度で補間', last.text === 'あいう');
      pos.total = 4;
      tick();
      t.ok('総時間が判明しても戻らない', last.text === 'あいう');
      pos.elapsed = 2;
      tick();
      t.ok('半分鳴ったら半分', last.text === 'あいうえお');
      onEvent({ type: 'segend', id: 1 });
      t.ok('読み切った文だけ全文', last.text === 'あいうえおかきくけこ');
      pos = { id: 2, elapsed: 1, total: 2 };
      onEvent({ type: 'segstart', id: 2 });
      tick();
      onEvent({ type: 'cancel' });
      onEvent({ type: 'segend', id: 2 });
      t.ok('割り込みで更新を止め、続きは出さない', !tick && last.cancelled && last.text === 'あいうえおかきくけこまだ');
      r.up.stop();
    } finally {
      Object.assign(globalThis, { requestAnimationFrame, cancelAnimationFrame });
    }
  }
  {
    const r = rig();
    await r.connected;
    r.state.link.o.onJson({ t: 'ready' });
    for (let i = 0; i < 13; i++) r.state.capture.o.onFrame(loud());
    // ホストが発話開始を受け付けず、再開の通知も来ないまま挨拶が届く。
    r.state.link.o.onJson({ t: 'seg', id: 1, text: 'こんにちは' });
    r.state.link.o.onAudio(1, new Uint8Array(4));
    r.state.link.o.onJson({ t: 'seg.end', id: 1 });
    r.state.player.o.onEvent({ type: 'segstart', id: 1 });
    t.ok('鳴らすものがないときの発言では手元を止めず、次の挨拶を再生する',
      r.sent.some(m => m.t === 'speech') && r.playerCalls.map(a => a[0]).join() === 'seg,chunk,end' && r.up.speaking);
    r.up.stop();
  }
  {
    const r = rig();
    await r.connected;
    r.state.link.o.onJson({ t: 'ready' });
    r.state.busy = true;
    const { onFrame } = r.state.capture.o;
    const voice = () => ({ ...quiet(), rms: VAD_THRESHOLD * 2 });
    onFrame(voice());
    t.ok('再生待ちでは普通の声を最初から送る', r.audio.length === 1);
    for (let i = 0; i < 12; i++) onFrame(voice());
    t.ok('再生待ちでは普通の声で発話開始を知らせて読み上げを止める',
      r.audio.length === 13 && r.sent.filter(m => m.t === 'speech').length === 1 && r.playerCalls.at(-1)?.[0] === 'pause');
    r.up.stop();
  }
  {
    const r = rig();
    await r.connected;
    r.state.link.o.onJson({ t: 'ready' });
    const { onFrame } = r.state.capture.o;
    const echo = () => ({ ...quiet(), rms: VAD_THRESHOLD * 2 });
    r.state.busy = true;
    r.state.player.o.onEvent({ type: 'segstart', id: 1 });
    for (let i = 0; i < 50; i++) onFrame(echo());
    t.ok('再生中の回り込みは送らない', !r.audio.length && !r.sent.some(m => m.t === 'speech'), String(r.audio.length));
    r.state.busy = false;
    r.state.player.o.onEvent({ type: 'idle' });
    r.state.time = 299;
    onFrame(echo());
    t.ok('再生後の残響は送らない', !r.audio.length);
    r.state.time = 300;
    const voice = echo();
    onFrame(voice);
    t.ok('300ms 後は普通の声だけを送る', r.audio.length === 1 && r.audio[0] === voice.pcm);
    for (let i = 0; i < 12; i++) onFrame(echo());
    t.ok('普通の声でも発話開始を知らせる', r.sent.filter(m => m.t === 'speech').length === 1);
    r.state.player.o.onEvent({ type: 'segstart', id: 2 });
    onFrame(loud());
    r.up.sync({ muted: true });
    r.up.sync({ muted: false });
    for (let i = 0; i < 13; i++) onFrame(loud());
    t.ok('割り込みにミュート前の音は含めない', r.audio.length === 26 && r.sent.filter(m => m.t === 'speech').length === 2);
    r.up.stop();
  }
  {
    const { room, callId, self } = fixtures.responses['call.join'];
    const target = { kind: 'call', version: 6, room, callId, peer: self };
    const r = rig({ target });
    await r.connected;
    r.state.link.o.onJson({ t: 'ready' });
    r.state.link.o.onJson({ t: 'ready' });
    t.ok('新しい宛先を送り、ready が重なってもマイクを一本だけ使う', r.sent[0].target === target && r.state.captures === 1);
    r.state.player.o.onEvent({ type: 'segstart', id: 1 });
    const frames = [];
    const speak = (rms = 0.2) => {
      const frame = { ...loud(), rms };
      frames.push(frame.pcm);
      r.state.capture.o.onFrame(frame);
    };
    for (let i = 0; i < 25; i++) speak(VAD_THRESHOLD);
    for (let i = 0; i < 12; i++) speak();
    t.ok('短い音では止めず、音も送らない', !r.playerCalls.length && !r.audio.length);
    speak();
    const lead = frames.slice(-30);
    t.ok('割り込んだ瞬間に直近 600ms を順に一度だけ送る', r.audio.length === lead.length && lead.every((pcm, i) => r.audio[i] === pcm));
    speak();
    t.ok('割り込み直後の声も送る', r.audio.length === lead.length + 1 && r.audio.at(-1) === frames.at(-1));
    r.state.link.o.onJson({ t: 'seg', id: 2, text: '残り' });
    t.ok('声が250ms続いたら端末ですぐ止め、届いた続きも受け取る', !r.up.speaking
      && r.playerCalls.map(a => a[0]).join() === 'pause,seg' && r.sent.filter(m => m.t === 'speech').length === 1);
    r.state.link.o.onJson({ t: 'resume' });
    t.ok('再開したら再生中に戻る', r.up.speaking && r.playerCalls.at(-1)[0] === 'resume');
    r.state.link.o.onJson({ t: 'seg', id: 3, text: '次' });
    t.ok('次の返事は再生する', r.playerCalls.at(-1)[1] === 3);
    r.state.link.o.onJson({ t: 'error', code: 'cloud-voice-credit' });
    t.ok('残高不足は理由を出してマイクを残す', r.notices.includes(tr('voice.note.cloudVoiceCredit')) && !r.state.closed);
    r.up.stop();
  }
  // ---- つなぎ: mode=call の口へ、hello に通話の宛先（チャンネル・席）
  {
    const r = rig();
    await r.connected;
    t.ok('link は mode call でつなぐ', r.state.link.o.mode === 'call' && r.state.link.o.token === 'tok');
    t.ok('hello の宛先は kind call・チャンネル・席', JSON.stringify(r.sent[0]) === JSON.stringify({ t: 'hello', target: { kind: 'call', channelId: 'c_call', peer: 'p_a' } }), JSON.stringify(r.sent));
    t.ok('ready の前はマイクを開かない', r.state.captures === 0 && !r.up.ready);
    r.state.link.o.onJson({ t: 'ready', rate: 16000 });
    await settle();
    t.ok('ready では知らせを出さずにマイクを開く', r.notices.length === 0 && r.state.capture?.started && r.state.capture.o.track === r.track && r.up.ready);

    // 送信ゲート: 静かな間は送らない・話し始めたらプリロールと一緒に送る・話し終えて少しで止まる
    const onFrame = r.state.capture.o.onFrame;
    for (let i = 0; i < 50; i++) onFrame(quiet());
    t.ok('静かな間は 1 フレームも送らない', r.audio.length === 0);
    onFrame(loud());
    const opened = r.audio.length;
    t.ok('話し始めたら、その声と少し前（プリロール）の分を送る', opened > 1, `opened=${opened}`);
    for (let i = 0; i < 10; i++) onFrame(loud());
    t.ok('話している間は送り続ける', r.audio.length === opened + 10);
    for (let i = 0; i < 200; i++) onFrame(quiet());
    const afterTalk = r.audio.length;
    for (let i = 0; i < 50; i++) onFrame(quiet());
    t.ok('話し終えて少し（ハングオーバー）で送るのを止める', afterTalk > opened + 10 && r.audio.length === afterTalk, `afterTalk=${afterTalk}`);

    // mute: ホストへ mute を送り、切っている間はフレームを送らない
    r.up.sync({ muted: true });
    t.ok('マイクを切ると mute on を送る', r.sent.at(-1)?.t === 'mute' && r.sent.at(-1).on === true);
    const muted = r.audio.length;
    for (let i = 0; i < 10; i++) onFrame(loud());
    t.ok('切っている間は話しても送らない', r.audio.length === muted);
    r.up.sync({ muted: false });
    t.ok('マイクを戻すと mute off を送る', r.sent.at(-1)?.t === 'mute' && r.sent.at(-1).on === false);
    r.up.sync({ muted: false });
    t.ok('変わらない sync は何も送らない', r.sent.filter((m) => m.t === 'mute').length === 2);

    // track の差し替え: 前の capture を止めて新しい track で開き直す
    const first = r.state.capture;
    const next = { id: 'mic-2' };
    r.up.sync({ track: next });
    await settle();
    t.ok('track を替えると前の capture を止め、新しい track で開く', first.stopped && r.state.capture !== first && r.state.capture.o.track === next);

    // bot の声: 再生のキューへ・鳴っている間は speaking（オーロラ）
    r.state.link.o.onJson({ t: 'seg', id: 's1', text: 'はい' });
    r.state.link.o.onAudio('s1', new Uint8Array(4));
    r.state.link.o.onJson({ t: 'seg.end', id: 's1' });
    t.ok('bot の声の seg・バイナリ・seg.end を再生のキューへ渡す', JSON.stringify(r.playerCalls.map((c) => c[0])) === JSON.stringify(['seg', 'chunk', 'end']) && r.state.player.o.sampleRate === 24000);
    r.state.player.o.onEvent({ type: 'segstart' });
    t.ok('鳴り始めたら speaking', r.up.speaking && r.changes() === 1);
    r.state.player.o.onEvent({ type: 'idle' });
    t.ok('鳴り終えたら speaking を下ろす', !r.up.speaking && r.changes() === 2);
    t.ok('partial・final は画面に出さない（知らせを増やさない）', (r.state.link.o.onJson({ t: 'partial', text: 'x' }), r.state.link.o.onJson({ t: 'final', text: 'x' }), r.notices.length === 0));
    r.state.link.o.onJson({ t: 'tts-status', status: 'downloading', percent: 50 });
    t.ok('通話では読み上げの進捗を出さない', r.notices.length === 0);

    // 上限: bot の声の上限は知らせるだけ（書き起こしと通話はそのまま）
    r.state.link.o.onJson({ t: 'limit', reason: 'call' });
    t.ok('limit call は知らせるだけで止まらない', r.notices.at(-1) === tr('channels:call.voice.limit.call') && !r.state.closed);
    r.state.link.o.onJson({ t: 'limit', reason: 'daily' });
    t.ok('limit daily の知らせ', r.notices.at(-1) === tr('channels:call.voice.limit.daily'));

    // 終わり: end で閉じ、以後は何も送らない
    r.state.player.o.onEvent({ type: 'segstart' });
    r.state.link.o.onJson({ t: 'end' });
    t.ok('end で link・capture・player を閉じ、speaking を下ろす', r.state.closed && r.state.capture.stopped && r.playerCalls.at(-1)[0] === 'close' && !r.up.speaking);
    const n = r.sent.length;
    r.up.sync({ muted: true });
    t.ok('閉じた後の sync は何も送らない', r.sent.length === n);
  }

  // ---- 始めから切っている: hello の直後に mute on
  {
    const r = rig({ muted: true });
    await r.connected;
    await settle();
    t.ok('マイクを切って入ったら hello の直後に mute on', r.sent[0].t === 'hello' && r.sent[1]?.t === 'mute' && r.sent[1].on === true, JSON.stringify(r.sent));
  }

  // ---- 受けた時点で上限に達している
  {
    const r = rig();
    await r.connected;
    r.state.link.o.onJson({ t: 'ready', rate: 16000, limited: 'daily' });
    t.ok('ready の limited は上限だけを知らせる', r.notices.length === 1 && r.notices[0] === tr('channels:call.voice.limit.daily'));
    r.up.stop();
  }

  // ---- 止まる誤り: 1 回だけ知らせて止まる
  {
    const r = rig();
    await r.connected;
    r.state.link.o.onJson({ t: 'error', code: 'start', fatal: true });
    r.state.link.o.onJson({ t: 'error', code: 'start', fatal: true });
    t.ok('fatal の誤りは知らせを 1 回だけ出して止まる', r.notices.length === 1 && r.notices[0] === tr('channels:call.voice.failed') && r.state.closed);
  }
  {
    const r = rig();
    await r.connected;
    r.state.link.o.onJson({ t: 'error', code: 'stt', fatal: false });
    t.ok('fatal でない誤りでは止まらない', !r.state.closed && r.notices.length === 0);
    r.up.stop();
  }

  // ---- つなげない: 始められない旨を 1 回知らせる
  {
    const r = rig({ connectFails: true });
    await settle();
    await settle();
    t.ok('つなげなければ「始められない」を 1 回知らせて閉じる', r.notices.length === 1 && r.notices[0] === tr('channels:call.voice.failed') && r.state.closed && !r.sent.length);
  }
}
