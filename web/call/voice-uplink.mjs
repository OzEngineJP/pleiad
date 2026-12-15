// チャンネルの通話（C4）の声の口。入っている間、自分のマイクの track を送信ゲート（話している間だけ）に通して
// ホストの /voice-ws?mode=call へ送り（書き起こし。core/voice/call-voice.mjs）、呼ばれた bot の声（部屋の全員へ流れる）を鳴らす。
//   つなぐ先      手元のホスト（このページを出しているホスト）の通話だけ。ほかのホストの面から入った通話は、声を送らない（書き起こされない）
//   上り          16kHz s16le。送信ゲート（web/voice/send-gate.mjs）が閉じている間は送らない。マイクを切ったら mute を送る（話している分を確定させる）
//   知らせ        上限と読み上げの準備。始められないときは、その旨を 1 回（通話の声はそのまま）
//   bot の声      seg・バイナリ・seg.end を再生のキューへ。鳴っている間は speaking（通話のオーロラを強める）
import { createLink } from '../voice/link.mjs';
import { createCapture } from '../voice/capture.mjs';
import { createSendGate, VAD_THRESHOLD } from '../voice/send-gate.mjs';
import { createPlayer } from '../voice/player.mjs';
import { readingProgress } from '../voice/reading-mark.mjs';
import { t } from '../i18n.mjs';
import { advanceBarge, bufferBargeFrame, BARGE_MS, BARGE_THRESHOLD, ECHO_TAIL_MS } from '../voice/engine.mjs';

/** bot の声（ホストの TTS）の標本化レート */
const DOWNLINK_RATE = 24000;

/** 受けられないときの知らせ（ホストの error の code → 文） */
/**
 * @param {{ token?: string, channelId?: string, peer?: string, target?: import('./contract').VoiceHello['target'],
 *   track: MediaStreamTrack | null, muted?: boolean,
 *   notify: (text: string) => void, onChange?: () => void, onCaption?: Function,
 *   AudioContextImpl?: typeof AudioContext, deps?: { now?: () => number, createLink?: Function, createCapture?: Function, createPlayer?: Function, createSendGate?: Function } }} o
 *   deps は試験用の差し替え
 */
export function startCallUplink({ token, channelId, peer, target, track, muted = false, notify, onChange = () => {}, onCaption, AudioContextImpl = globalThis.AudioContext, deps = {} }) {
  const makeLink = deps.createLink ?? createLink;
  const makeCapture = deps.createCapture ?? createCapture;
  const makePlayer = deps.createPlayer ?? createPlayer;
  const gate = (deps.createSendGate ?? createSendGate)();
  let context = null, capture = null, player = null, link = null;
  let closed = false, ready = false, speaking = false, warned = false;
  let voiced = 0, hearing = false, paused = false;
  let bargeRing = [];
  let mic = track, micMuted = muted;

  // 合成は並行でも、再生は文の順。音が届いただけでは文字を進めない。
  const pending = new Map();
  let frame = null, caption, spoken = '', current = '';
  const join = text => spoken + (text && /[.!?]$/.test(spoken) ? ' ' : '') + text;
  function show(cancelled = false) {
    onCaption({ ...caption, text: join(current) }, { pending: pending.size > 0, cancelled });
  }
  function tick() {
    frame = requestAnimationFrame(tick);
    const pos = player.position();
    const part = pos && pending.get(pos.id);
    if (part) {
      const count = Math.max(1, Math.floor(readingProgress(pos, part.chars.length) * part.chars.length));
      if (count > part.shown) {
        part.shown = count;
        current = part.chars.slice(0, count).join('');
        show();
      }
    }
  }

  function playback(ev) {
    if (!pending.size) return;
    const part = pending.get(ev.id);
    if (ev.type === 'segstart' && part && frame === null) tick();
    if (ev.type === 'cancel') pending.clear();
    else if (ev.type === 'segend' && part) {
      pending.delete(ev.id);
      spoken = join(part.chars.join(''));
      current = '';
    } else if (ev.type === 'segfail') pending.delete(ev.id);
    else return;
    if (!pending.size && frame !== null) {
      cancelAnimationFrame(frame);
      frame = null;
    }
    show(ev.type === 'cancel');
  }

  const setSpeaking = (on) => { if (speaking === on) return; speaking = on; onChange(); };
  const warn = (text) => { if (warned) return; warned = true; notify(text); };

  function pause() {
    paused = true;
    player?.pause();
    setSpeaking(false);
  }

  async function openCapture() {
    if (!mic || closed || capture) return;
    let echoUntil = 0;
    bargeRing = [];
    const mine = makeCapture({
      context, track: mic,
      onFrame: frame => {
        if (micMuted || capture !== mine) return;
        const now = deps.now?.() ?? performance.now();
        const playing = speaking; // pause で speaking が下がる前の状態で送る音を決める
        if (playing) {
          if (!bargeRing.length) { voiced = 0; hearing = false; gate.reset(); }
          bufferBargeFrame(bargeRing, frame);
          echoUntil = now + ECHO_TAIL_MS;
        } else {
          if (bargeRing.length) { bargeRing = []; voiced = 0; }
          if (!paused && now < echoUntil) return;
        }
        voiced = Math.min(BARGE_MS, advanceBarge(voiced, frame, playing ? BARGE_THRESHOLD : VAD_THRESHOLD));
        if (playing && voiced < BARGE_MS) return;
        if (!voiced) hearing = false;
        if (voiced >= BARGE_MS && !hearing) {
          hearing = true;
          link?.send({ t: 'speech' });
          if (player?.busy?.() || playing) {
            pause();
            echoUntil = 0;
          }
        }
        // 割り込みの判定に使った最後のフレームも含め、頭から一度だけ送る。
        for (const f of playing ? bargeRing : [frame]) {
          for (const buf of gate.push(f)) link?.sendAudio(buf);
        }
        if (playing) bargeRing = [];
      },
    });
    capture = mine;
    try { await mine.start(); }
    catch { if (capture === mine) capture = null; }
  }

  function onJson(msg) {
    if (closed) return;
    switch (msg?.t) {
      case 'ready':
        ready = true;
        // i18n-dynamic: channels:call.voice.limit.
        if (msg.limited) notify(t(`channels:call.voice.limit.${msg.limited === 'daily' ? 'daily' : 'call'}`));
        void openCapture();
        break;
      case 'error':
        if (msg.code === 'cloud-voice-credit') notify(t('voice.note.cloudVoiceCredit'));
        if (msg.fatal) { warn(t('channels:call.voice.failed')); stop(); }
        break;
      // i18n-dynamic: channels:call.voice.limit.
      case 'limit': notify(t(`channels:call.voice.limit.${msg.reason === 'daily' ? 'daily' : 'call'}`)); break;
      case 'end': stop(); break;
      case 'seg':
        if (onCaption && msg.caption) {
          if (caption?.id !== msg.caption.id) {
            caption = msg.caption;
            spoken = current = '';
          }
          pending.set(msg.id, { chars: Array.from(msg.text), shown: 0 });
          show();
        }
        player?.seg(msg.id, { text: msg.text });
        break;
      case 'seg.end': player?.end(msg.id); break;
      case 'seg.fail': player?.fail(msg.id); break;
      case 'pause': pause(); break;
      case 'resume':
        paused = false;
        player?.resume();
        setSpeaking(!!player?.position());
        break;
      case 'cancel': paused = false; player?.cancel(); break;
      default: break;   // partial・final・turn.end は画面に出さない（書き起こしはスレッドの投稿で見える）
    }
  }

  function stop() {
    if (closed) return;
    closed = true;
    void capture?.stop();
    capture = null;
    try { player?.close(); } catch { /* 閉じていた */ }
    player = null;
    link?.close();
    link = null;
    context?.close?.().catch?.(() => {});
    context = null;
    gate.reset();
    setSpeaking(false);
  }

  async function begin() {
    if (typeof AudioContextImpl !== 'function') return;
    try {
      context = new AudioContextImpl();
      player = makePlayer({
        context, sampleRate: DOWNLINK_RATE,
        onEvent: (ev) => {
          playback(ev);
          if (ev.type === 'segstart' || ev.type === 'segend') link?.send({ t: ev.type, id: ev.id });
          if (ev.type === 'segstart') setSpeaking(true); else if (ev.type === 'idle' || ev.type === 'cancel') setSpeaking(false);
        },
      });
      link = makeLink({ token, mode: 'call', onJson, onAudio: (id, bytes) => player?.chunk(id, bytes), onClose: () => stop() });
      await link.connect();
      if (closed) return;
      link.send({ t: 'hello', target: target ?? { kind: 'call', channelId, peer } });
      if (micMuted) link.send({ t: 'mute', on: true });
    } catch {
      if (!closed) { warn(t('channels:call.voice.failed')); stop(); }
    }
  }

  void begin();

  return {
    /** マイクのオン・オフと track の差し替え（engine の snapshot が動くたびに呼ぶ。変わったときだけ動く） */
    sync({ track: next = mic, muted: nextMuted = micMuted } = {}) {
      if (closed) return;
      if (nextMuted !== micMuted) {
        micMuted = nextMuted;
        voiced = 0; hearing = false; bargeRing = [];
        gate.reset();
        link?.send({ t: 'mute', on: micMuted });
      }
      if (next !== mic) {
        mic = next;
        void capture?.stop();
        capture = null;
        if (ready) void openCapture();
      }
    },
    stop,
    /** bot の声が鳴っている */
    get speaking() { return speaking; },
    get ready() { return ready; },
  };
}
