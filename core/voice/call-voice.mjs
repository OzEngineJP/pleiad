import { createTranscriber } from './stt.mjs';
import { VoiceHello } from '../call/contract.mjs';
import { createReplyReader } from './reply-reader.mjs';
import { createSpeaker } from './speaker.mjs';
import { createTtsClient, TTS_SAMPLE_RATE } from './tts.mjs';
import { NOTES_CUT } from './notes-session.mjs';
import { BINARY_AUDIO } from './session.mjs';
import { CALL_LIMIT_MINUTES, DAILY_LIMIT_MINUTES, languageOf, normalizeVoiceSettings } from './settings.mjs';

const MAX_JSON_BYTES = 64 * 1024;

const fold = (s) => String(s).normalize('NFKC').toLowerCase();

/**
 * 話した文の bot の名前の前に @ を付ける（最初に出た所だけ。もう @ が付いていれば付けない）。名前の直後が字のときは空白を挟む
 * （mentions.mjs は `@Owlやって` を数えない）。長い名前を先に見る（Owl-2 と Owl）
 */
export function tagBotNames(text, names, matched = null) {
  let out = String(text);
  const sorted = [...new Set(names.filter((n) => typeof n === 'string' && n.trim()))].sort((a, b) => fold(b).length - fold(a).length);
  for (const name of sorted) {
    const key = fold(name);
    const chars = Array.from(out);
    const parts = chars.map((c) => fold(c));
    let hit = null;
    for (let i = 0; i < chars.length && !hit; i++) {
      if (!parts[i] || !key.startsWith(parts[i])) continue;
      let acc = '', j = i;
      while (j < chars.length && acc.length < key.length) acc += parts[j++];
      if (acc !== key) continue;
      const prev = i > 0 ? parts[i - 1] : '';
      const next = j < chars.length ? parts[j] : '';
      // 英数字の語の中（bowl の owl）・長い名前の一部（Owl-2 の Owl）は名前ではない
      if (/[a-z0-9_]$/.test(prev) || /^[a-z0-9_-]/.test(next)) continue;
      hit = { i, j, tagged: prev === '@' };
    }
    if (hit) matched?.add(name);
    if (!hit || hit.tagged) continue;
    const after = hit.j < chars.length ? chars[hit.j] : '';
    const gap = after && /[\p{L}\p{N}_-]/u.test(after) ? ' ' : '';
    out = [...chars.slice(0, hit.i), '@', ...chars.slice(hit.i, hit.j), gap, ...chars.slice(hit.j)].join('');
  }
  return out;
}

/**
 * @param {object} d
 * @param {{ get: (channelId: string) => ({ peers: { id: string, uid: string|null }[] }|null) }} d.rooms  core/call/room.mjs の部屋
 * @param {() => Promise<object>} d.getPrefs
 * @param {() => string} d.uiLang
 * @param {(lng: string) => { code: string, table: string, log: string, shareOn: string, shareOff: string }} d.phrases
 * @param {object} d.usage  core/voice/usage.mjs
 * @param {Map<object, object>} d.sockets  host.mjs の接続の表（member を入れる）
 * @param {() => Promise<{ id: string, name: string }[]>} d.listBots  ホストの bot の一覧（オーナーの権限。話した人の身分を通さない）
 */
export function createCallVoice({ transcript = null, getPrefs, uiLang, phrases, usage, sockets, log = () => {}, now = Date.now, clients = {} }) {
  /** channelId → 部屋の声 */
  const voices = new Map();

  const sendJson = (ws, o) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(o)); };
  const close = (ws) => { try { ws.close(1000); } catch { /* 閉じていた */ } };

  function voiceOf(channelId) {
    let v = voices.get(channelId);
    if (v) return v;
    v = {
      channelId, members: new Set(), env: null,
      speaker: null, reader: null, rate: TTS_SAMPLE_RATE, botMs: 0, todayAtStart: 0, limited: null, bytes: new Map(),
    };
    voices.set(channelId, v);
    return v;
  }

  function deliver(v, send, id = null) {
    for (const m of v.members) {
      if (m.spkMuted || m.ws.readyState !== m.ws.OPEN || (m.receiving && !m.receiving())) continue;
      if (id !== null && m.segments && !m.segments.has(id)) continue;
      try { send(m); } catch { /* ひとつの切断でほかの席を止めない */ }
    }
  }
  const everyone = (v, o) => deliver(v, m => sendJson(m.ws, o));

  function segmentDone(v, id, o, failed) {
    deliver(v, m => sendJson(m.ws, o), id);
    for (const m of v.members) m.segments?.delete(id);
    v.finished?.(failed || !!v.limited);
  }

  /** 部屋に 1 つの読み上げ。参加時に準備する */
  function ensureSpeaker(v) {
    if (v.speaker || !v.env) return v.speaker;
    const { settings, lng } = v.env;
    const tts = clients.tts ?? createTtsClient({ config: clients, language: languageOf(settings, lng),
      onStatus: event => everyone(v, { t: 'tts-status', ...event }), model: settings.ttsModel, voice: settings.ttsVoice, now, log });
    tts.warmup?.();
    v.rate = tts.sampleRate ?? TTS_SAMPLE_RATE;
    v.speaker = createSpeaker({
      tts, log,
      send: {
        seg: (id, text, meta) => deliver(v, m => {
          sendJson(m.ws, { t: 'seg', id, text, ...meta });
          m.segments?.add(id);
        }),
        chunk: (id, bytes) => {
          v.bytes.set(id, (v.bytes.get(id) ?? 0) + bytes.length);
          const frame = Buffer.allocUnsafe(5 + bytes.length);
          frame[0] = BINARY_AUDIO;
          frame.writeUInt32LE(id, 1);
          frame.set(bytes, 5);
          deliver(v, m => m.ws.send(frame, { binary: true }), id);
        },
        end: (id, info) => { spoke(v, id); segmentDone(v, id, { t: 'seg.end', id, ...info }, info.partial); },
        fail: (id, reason) => { v.bytes.delete(id); segmentDone(v, id, { t: 'seg.fail', id, reason }, true); },
      },
    });
    v.reader = createReplyReader({ say: (text, info) => say(v, text, info), phrases: phrases(lng) });
    return v.speaker;
  }

  /** bot が話した音の長さ（流したバイトから。途中で切れた文も流した分だけ）を、使った時間と上限に足す */
  function spoke(v, id) {
    const ms = ((v.bytes.get(id) ?? 0) / 2 / v.rate) * 1000;
    v.bytes.delete(id);
    if (!ms) return;
    v.botMs += ms;
    usage.add({ callSeconds: ms / 1000 }).catch(() => {});
    const reason = v.botMs >= CALL_LIMIT_MINUTES * 60_000 ? 'call'
      : v.todayAtStart + v.botMs / 1000 >= DAILY_LIMIT_MINUTES * 60 ? 'daily' : null;
    if (reason && !v.limited) {
      v.limited = reason;
      v.speaker?.cancel();
      everyone(v, { t: 'cancel' });
      everyone(v, { t: 'limit', reason });
      log('voice.call_limit', { reason });
    }
  }

  function say(v, text, info) {
    if (v.limited || !v.speaker) return;
    v.speaker.speak(text, { first: info.first, ...(info.skip ? { skip: info.skip } : {}) });
  }

  function connectTranscript(ws, actor) {
    let input, hello = false, muted = false, closed = false;
    let v;
    const session = {
      ws, segments: new Set(), receiving: () => !closed && input.receiving(),
      close() {
        if (closed) return;
        closed = true;
        v?.members.delete(session);
        sockets.delete(session);
        input?.abort();
        close(ws);
      },
    };
    function reject(code) {
      sendJson(ws, { t: 'error', code, fatal: true });
      session.close();
    }
    async function prepare() {
      const prefs = await getPrefs();
      const language = languageOf(normalizeVoiceSettings(prefs.voice), uiLang());
      return emit => {
        const client = clients.stt;
        if (!client.begin) emit({ type: 'status', status: 'ready' });
        return createTranscriber({ client, language, cut: NOTES_CUT, now, emit });
      };
    }
    async function setup(target) {
      const connection = { ...actor, connected: () => !closed && actor.connected?.() !== false };
      input = await transcript.open(connection, target, prepare, () => {
        sendJson(ws, { t: 'end' });
        session.close();
      });
      if (closed) return input?.abort();
      if (!input) return reject('CALL_NOT_JOINED');
      v = voiceOf(target.callId);
      v.members.add(session);
      sendJson(ws, { t: 'ready', rate: TTS_SAMPLE_RATE, streamId: input.streamId });
    }
    sockets.set(session, ws);
    const receive = (data, binary) => {
      if (closed) return;
      if (binary) {
        if (!hello) return reject('INVALID');
        if (!muted) input?.push(new Uint8Array(data.buffer, data.byteOffset, data.length));
        return;
      }
      if (data.length > MAX_JSON_BYTES) return reject('INVALID');
      let msg;
      try { msg = JSON.parse(data.toString()); } catch { return reject('INVALID'); }
      if (!hello) {
        const parsed = VoiceHello.safeParse(msg);
        if (!parsed.success) return reject(msg?.t === 'hello' && msg.target?.version !== 2 ? 'CALL_UPDATE_REQUIRED' : 'INVALID');
        hello = true;
        setup(parsed.data.target).catch(() => reject('INVALID'));
      } else if (msg?.t === 'spk') {
        session.spkMuted = msg.on === true;
        if (session.spkMuted) session.segments.clear();
      } else if (msg?.t === 'mute') {
        muted = msg.on === true;
        if (muted) input?.mute();
      }
    };
    ws.on('message', receive);
    ws.on('close', code => {
      if (closed) return;
      closed = true;
      v?.members.delete(session);
      sockets.delete(session);
      if (code === 1000) input?.finish();
      else input?.abort();
    });
    ws.on('error', () => session.close());
    return receive;
  }

  async function botEndpoint() {
    if (!clients.tts && !clients.generate) return { reason: 'tts' };
    const today = (await usage.today()).callSeconds;
    return today >= DAILY_LIMIT_MINUTES * 60 ? { reason: 'daily' } : { today };
  }

  // 1 回の合成を全席で共有。文の番号と時間の上限は通話を通じて保つ。
  async function speakBot({ callId, text, signal }) {
    const v = voices.get(callId);
    if (!v?.members.size || signal.aborted) return;
    const [{ today, reason }, prefs] = await Promise.all([botEndpoint(), v.speaker ? null : getPrefs()]);
    if (signal.aborted || voices.get(callId) !== v) return;
    if (reason || v.limited) throw new Error('tts');
    if (!v.speaker) {
      v.todayAtStart = today;
      v.env = { settings: normalizeVoiceSettings(prefs.voice), lng: uiLang() };
      ensureSpeaker(v);
    }
    const done = Promise.withResolvers();
    let remaining = 0, error = false;
    v.finished = failed => {
      error ||= failed;
      if (--remaining === 0 || v.limited) done.resolve();
    };
    const cancel = () => {
      v.speaker.cancel();
      v.bytes.clear();
      for (const m of v.members) m.segments.clear();
      everyone(v, { t: 'cancel' });
      done.resolve();
    };
    // 合成が終わっても端末には未再生の音がある。次の応答に移るまで解除で止められるようにする。
    v.detachPlayback?.();
    signal.addEventListener('abort', cancel, { once: true });
    v.detachPlayback = () => signal.removeEventListener('abort', cancel);
    try {
      v.reader.reset();
      v.reader.push(text);
      v.reader.end();
      remaining = v.speaker.pending();
      if (remaining) await done.promise;
      if (error) throw new Error('tts');
    } finally {
      v.finished = null;
    }
  }

  function forget(v) {
    v.detachPlayback?.();
    v.speaker?.close();
    voices.delete(v.channelId);
  }

  return {
    botReason: async (_channelId, callId) => voices.get(callId)?.limited ?? (await botEndpoint()).reason,
    speakBot,
    endBots(callId) {
      const v = voices.get(callId);
      if (v) forget(v);
    },
    connect: connectTranscript,
    close() {
      for (const v of [...voices.values()]) { for (const m of [...v.members]) m.close(); forget(v); }
    },
  };
}
