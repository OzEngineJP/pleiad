// ノートテイカーの録音: マイク（自分）と PC の音（相手）を別の 2 本のまま、16kHz s16le のフレームにする。
// 取り込みの作りは通話（web/voice/capture.mjs）に揃える（Worklet を Blob の文字列で登録・元レートで測ってから箱平均で 16kHz・出力を gain 0 で destination へ）。
// 違うのは入力が 2 つあること: 2 本を同じ刻みで送る（片方が黙っていれば無音で埋める）ので、サーバーの区切りが 2 本で揃う。
// PC の音は、デスクトップのこの PC の窓（plyDesktop.systemAudio。Windows と macOS）でだけ取る。ほか（Linux・ブラウザー・リモートの窓）はマイクだけ。
import { downsample, floatTo16BitPcm, rms } from '../../../voice/pcm.mjs';
import { CaptureError, captureErrorReason, UPLINK_RATE } from '../../../voice/capture.mjs';

const FRAME_SAMPLES = 4096;   // 48kHz で約 85ms（通話と同じ）
const RETRY_MS = 400;          // 使用中・不明のときに 1 回だけやり直すまで（通話と同じ）

const WORKLET_SOURCE = `
class PlyNotesCapture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.frameSamples = options.processorOptions.frameSamples;
    this.count = options.processorOptions.inputs;
    this.buffers = Array.from({ length: this.count }, () => new Float32Array(this.frameSamples));
    this.filled = 0;
  }
  process(inputs) {
    let length = 0;
    for (let c = 0; c < this.count; c++) length = Math.max(length, inputs[c] && inputs[c][0] ? inputs[c][0].length : 0);
    if (!length) return true;
    for (let i = 0; i < length; i++) {
      for (let c = 0; c < this.count; c++) {
        const channel = inputs[c] && inputs[c][0];
        this.buffers[c][this.filled] = channel ? channel[i] : 0;
      }
      if (++this.filled === this.frameSamples) {
        const frames = this.buffers.map(buffer => buffer.slice(0));
        this.port.postMessage(frames, frames.map(frame => frame.buffer));
        this.filled = 0;
      }
    }
    return true;
  }
}
registerProcessor('pleiad-notes-capture', PlyNotesCapture);
`;

/** PC の音を取れる窓か（デスクトップのこの PC の窓だけ。リモートの窓・ブラウザーは取らない） */
export function systemAudioAvailable() {
  const w = /** @type {any} */ (globalThis);
  return Boolean(w.plyDesktop?.systemAudio?.supported && !w.plyRemote);
}

/** PC の音を取れない理由（画面が伝える）。取れる窓なら null。remote = リモートの窓、linux = Linux のデスクトップ版（Issue #738）、browser = ブラウザー版（Issue #739） */
export function systemAudioReason() {
  const w = /** @type {any} */ (globalThis);
  if (systemAudioAvailable()) return null;
  if (w.plyRemote) return 'remote';
  return w.plyDesktop ? 'linux' : 'browser';
}

async function openMic() {
  if (!navigator.mediaDevices?.getUserMedia) throw new CaptureError('unavailable');
  const constraints = { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } };
  for (let attempt = 0; ; attempt++) {
    try { return await navigator.mediaDevices.getUserMedia(constraints); }
    catch (e) {
      const reason = captureErrorReason(e);
      if (attempt === 0 && (reason === 'busy' || reason === 'unavailable')) { await new Promise(r => setTimeout(r, RETRY_MS)); continue; }
      throw new CaptureError(reason, e);
    }
  }
}

/** PC の音のトラックだけを持つ流れ。取れなければ null（マイクだけで続ける） */
async function openSystem() {
  const w = /** @type {any} */ (globalThis);
  try {
    if (!(await w.plyDesktop.systemAudio.arm())) return null;
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: /** @type {any} */ ({ restrictOwnAudio: true }) });
    for (const track of stream.getVideoTracks()) { track.stop(); stream.removeTrack(track); }
    const audio = stream.getAudioTracks()[0];
    if (audio && audio.readyState === 'live') return stream;
    for (const track of stream.getTracks()) track.stop();
    return null;
  } catch { return null; }
}

/**
 * @param {{ onFrame: (channel: 'mic' | 'system', pcm: ArrayBuffer) => void, onLevel?: (level: number) => void, onSystemLost?: () => void }} o
 */
export function createRecorder({ onFrame, onLevel, onSystemLost }) {
  let context = null, mic = null, system = null, node = null, sink = null, moduleUrl = null, sources = [];

  async function stop() {
    if (node) { node.port.onmessage = null; node.disconnect(); node = null; }
    for (const source of sources) source.disconnect();
    sources = [];
    sink?.disconnect(); sink = null;
    for (const stream of [mic, system]) for (const track of stream?.getTracks() ?? []) { track.onended = null; track.stop(); }
    mic = null; system = null;
    if (moduleUrl) { URL.revokeObjectURL(moduleUrl); moduleUrl = null; }
    const closing = context; context = null;
    await closing?.close().catch(() => {});
  }

  return {
    /**
     * 録り始める（押した操作の中で呼ぶ。AudioContext とマイクの許可が要る）。
     * @param {{ system: boolean }} o  system = PC の音も取りにいく
     * @returns {Promise<{ system: 'on' | 'lost' | 'off' }>}  lost = 取りにいったが取れなかった（画面は「PC の音を拾えていません」）
     */
    async start({ system: wantSystem }) {
      context = new AudioContext();
      try {
        mic = await openMic();
        system = wantSystem ? await openSystem() : null;
        if (context.state === 'suspended') await context.resume();
        moduleUrl = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'text/javascript' }));
        await context.audioWorklet.addModule(moduleUrl);
        const inputs = system ? 2 : 1;
        node = new AudioWorkletNode(context, 'pleiad-notes-capture', { numberOfInputs: inputs, numberOfOutputs: 1, channelCount: 1, processorOptions: { frameSamples: FRAME_SAMPLES, inputs } });
        const rate = context.sampleRate;
        node.port.onmessage = event => {
          const [micFrame, systemFrame] = event.data;
          onLevel?.(Math.max(rms(micFrame), systemFrame ? rms(systemFrame) : 0));
          onFrame('mic', floatTo16BitPcm(downsample(micFrame, rate, UPLINK_RATE)));
          if (systemFrame) onFrame('system', floatTo16BitPcm(downsample(systemFrame, rate, UPLINK_RATE)));
        };
        sources = [mic, system].filter(Boolean).map((stream, index) => {
          const source = context.createMediaStreamSource(stream);
          source.connect(node, 0, index);
          return source;
        });
        // PC の音のトラックが途中で切れた（共有の停止・機器の変化）ら知らせる。マイクは続ける
        const systemTrack = system?.getAudioTracks()[0];
        if (systemTrack) systemTrack.onended = () => onSystemLost?.();
        sink = context.createGain();
        sink.gain.value = 0;
        node.connect(sink);
        sink.connect(context.destination);
        return { system: system ? 'on' : wantSystem ? 'lost' : 'off' };
      } catch (e) {
        await stop();
        throw e instanceof CaptureError ? e : new CaptureError('unavailable', e);
      }
    },
    /** 何度呼んでも安全 */
    stop,
  };
}
