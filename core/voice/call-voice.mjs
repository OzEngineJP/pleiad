import { EventEmitter, once } from 'node:events';
import { START_MS, RECHECK_MS } from './cloud.mjs';
import { CALL_CUT, createTranscriber } from './stt.mjs';
import { CALL_VERSION, VoiceHello } from '../call/contract.mjs';
import { createReplyReader } from './reply-reader.mjs';
import { createSpeaker } from './speaker.mjs';
import { createTtsClient, TTS_SAMPLE_RATE } from './tts.mjs';
import { BINARY_AUDIO } from './session.mjs';
import { CALL_LIMIT_MINUTES, DAILY_LIMIT_MINUTES, languageOf, normalizeVoiceSettings } from './settings.mjs';

const IDLE_END_MS = 10 * 60_000;
const MAX_JSON_BYTES = 64 * 1024;

/**
 * @param {object} d
 * @param {object} d.transcript 通話の席と書き起こしの接続を照合する
 * @param {() => Promise<object>} d.getPrefs
 * @param {() => string} d.uiLang
 * @param {(lng: string) => { code: string, table: string, log: string, shareOn: string, shareOff: string }} d.phrases
 * @param {object} d.usage  core/voice/usage.mjs
 * @param {Map<object, object>} d.sockets  host.mjs の接続の表（member を入れる）
 */
export function createCallVoice({ transcript = null, getPrefs, uiLang, phrases, usage, sockets, log = () => {}, now = Date.now, clients = {}, cloudClients, reserve }) {
  /** callId → 部屋の声 */
  const voices = new Map();
  let speech;

  const sendJson = (ws, o) => {
    if (ws.readyState !== ws.OPEN) return false;
    ws.send(JSON.stringify(o));
    return true;
  };
  const close = (ws) => { try { ws.close(1000); } catch { /* 閉じていた */ } };

  function voiceOf(callId) {
    let v = voices.get(callId);
    if (v) return v;
    v = {
      callId, connections: new EventEmitter(), members: new Set(), limitNotices: new Map(), env: null,
      speaker: null, reader: null, rate: TTS_SAMPLE_RATE, botMs: 0, todaySeconds: 0, bytes: new Map(),
      // 声の持ち主ごとの合成（クラウドは bot を入れた人、手元は LOCAL）と、今読んでいる持ち主。
      engines: new Map(), tts: null, owner: null,
      // クラウドの通話ごとの計量と枠（席は共有）。callMs は席が入れ替わっても通話を通じて積む。
      cloud: null, callMs: 0, opened: false,
    };
    voices.set(callId, v);
    return v;
  }

  function deliver(v, send, id = null, control = false) {
    for (const m of v.members) {
      if ((!control && m.spkMuted) || m.ws.readyState !== m.ws.OPEN || (m.receiving && !m.receiving())) continue;
      if (id !== null && m.segments && !m.segments.has(id)) continue;
      try { send(m); } catch { /* ひとつの切断でほかの席を止めない */ }
    }
  }
  // 消音した席も、解除したときに停止状態がずれないようにする。
  function playbackControl(v, t) {
    v.paused = t === 'pause';
    deliver(v, m => sendJson(m.ws, { t }), null, true);
  }

  function segmentDone(v, id, o, failed) {
    deliver(v, m => sendJson(m.ws, o), id);
    for (const m of v.members) m.segments?.delete(id);
    v.playback?.finish(id, failed || !!limit(v));
  }

  const LOCAL = Symbol('local');
  const seatOf = (v, uid) => [...v.members].find(m => m.cloud && m.uid === uid);

  /** 声の持ち主（クラウドは bot を入れた人の券、手元は 1 つ）ごとの合成。warmup は作ったときに 1 回 */
  function engineOf(v, key, configOf) {
    let e = v.engines.get(key);
    if (e) return e;
    const config = configOf();
    const { settings, lng } = v.env;
    const tts = config.tts ?? createTtsClient({ config, language: languageOf(settings, lng),
      model: config.ttsModel ?? settings.ttsModel, voice: settings.ttsVoice, now, log });
    e = { tts, ready: tts.warmup?.(), noCredit: false };
    v.engines.set(key, e);
    return e;
  }

  /** 部屋に 1 つの読み上げ。合成は今の持ち主の engine に回す（文の番号は部屋で 1 つに保つ） */
  function ensureSpeaker(v) {
    if (v.speaker || !v.env) return v.speaker;
    const { lng } = v.env;
    v.speaker = createSpeaker({
      tts: { synthesize: (...args) => v.tts.synthesize(...args) }, log,
      send: {
        seg: (id, text, { sourceEnd, ...meta }) => {
          v.playback?.track(id, text, sourceEnd);
          deliver(v, m => {
            if (!sendJson(m.ws, { t: 'seg', id, text, ...meta, caption: v.playback?.caption })) return;
            m.segments.add(id);
            v.playback?.receive(id, m);
          });
        },
        chunk: (id, bytes) => {
          v.cloud?.activity();
          v.bytes.set(id, (v.bytes.get(id) ?? 0) + bytes.length);
          const frame = Buffer.allocUnsafe(5 + bytes.length);
          frame[0] = BINARY_AUDIO;
          frame.writeUInt32LE(id, 1);
          frame.set(bytes, 5);
          deliver(v, m => m.ws.send(frame, { binary: true }), id);
        },
        end: (id, info) => { spoke(v, id); segmentDone(v, id, { t: 'seg.end', id, ...info }, info.partial); },
        fail: (id, reason, { code }) => {
          v.bytes.delete(id);
          if (!v.cloud || code !== 'credit_exhausted') return segmentDone(v, id, { t: 'seg.fail', id, reason }, true);
          // 残高不足は、その人の声だけを通話が終わるまで停止する。
          const e = v.engines.get(v.owner);
          if (e) e.noCredit = true;
          v.cancel?.();
          notifyCredit(v, v.owner);
        },
      },
    });
    v.reader = createReplyReader({ say: (text, info) => say(v, text, info), phrases: phrases(lng) });
    return v.speaker;
  }

  // 当日分は発言ごとに台帳から読み直し、合成中は文ごとに加算する。
  function limit(v) {
    if (v.botMs >= CALL_LIMIT_MINUTES * 60_000) return 'call';
    return v.todaySeconds >= DAILY_LIMIT_MINUTES * 60 ? 'daily' : null;
  }

  /** bot が話した音の長さ（流したバイトから。途中で切れた文も流した分だけ）を、使った時間と上限に足す */
  function spoke(v, id) {
    const ms = ((v.bytes.get(id) ?? 0) / 2 / v.rate) * 1000;
    v.bytes.delete(id);
    if (!ms || v.cloud) return; // クラウドは通話の経過時間で計上する。
    v.botMs += ms;
    v.todaySeconds += ms / 1000;
    usage.add({ callSeconds: ms / 1000 }).catch(() => {});
    const reason = limit(v);
    if (reason) {
      v.cancel?.();
      notifyLimit(v);
      log('voice.call_limit', { reason });
    }
  }

  function say(v, text, info) {
    if (limit(v) || !v.speaker) return;
    v.speaker.speak(text, info);
  }

  // ---- クラウドの通話ごとの計量。席が何人いても枠は 1 つ、経過時間は 1 通話ぶんだけ積む。
  function account(v, m) {
    const time = now();
    const delta = Math.max(0, time - m.lastTick);
    m.lastTick = time;
    v.callMs += delta;
    return usage.add({ callSeconds: delta / 1000 }).catch(() => {});
  }

  function openCloud(v, actor) {
    const slot = reserve(cloudClients(actor.actor));
    if (!slot) return null;
    const m = v.cloud = { slot, seats: new Set(), lastTick: now(), lastActivity: now(),
      activity() { m.lastActivity = now(); } };
    m.poll = setInterval(() => void tick(v, m), RECHECK_MS);
    return m;
  }

  async function tick(v, m) {
    await account(v, m);
    const today = await usage.today().then(r => r.callSeconds, () => 0);
    if (v.cloud !== m) return;
    const reason = v.callMs >= CALL_LIMIT_MINUTES * 60_000 ? 'call'
      : today >= DAILY_LIMIT_MINUTES * 60 ? 'daily'
      : m.lastTick - m.lastActivity >= IDLE_END_MS ? 'idle' : null;
    for (const seat of [...m.seats]) {
      if (!reason) void seat.recheck();
      else {
        sendJson(seat.ws, { t: 'limit', reason });
        seat.close();
      }
    }
  }

  // 最後の席が抜けたら、読み上げと枠を手放す。
  function endCloud(v) {
    const m = v.cloud;
    v.cloud = null;
    clearInterval(m.poll);
    account(v, m).then(() => usage.flush?.()).catch(() => {});
    v.cancel?.();
    v.detachPlayback?.();
    v.speaker?.close();
    v.cancel = v.detachPlayback = v.speaker = null;
    v.engines.clear();
    m.slot.release();
    // 参加に失敗しただけの空の通話は残さない。
    // 拒まれた接続だけで作られた空の記録は消す。bot の準備が席を待っているなら残す。
    if (!v.opened && !v.env && !v.members.size && !v.connections.listenerCount('connected')) voices.delete(v.callId);
  }

  function connectTranscript(ws, actor) {
    let input, hello = false, muted = false, closed = false, joined = false;
    // 組織クラウドの画面につながった席。声の課金・上限は通話ごと（v.cloud）に持ち、席は共有する。
    const cloud = !!actor.screen;
    let v, deadline, checking;
    const disconnect = () => session.close();
    function detach() {
      v?.playback?.detach(session);
      v?.members.delete(session);
      sockets.delete(session);
      if (!cloud) return;
      clearTimeout(deadline);
      actor.screen.signal.removeEventListener('abort', disconnect);
      if (v?.members && !seatOf(v, session.uid)) {
        v.engines.delete(session.uid);
        if (v.members.size && v.owner === session.uid) v.playback?.ownerLeft();
      }
      if (v?.cloud?.seats.delete(session) && !v.cloud.seats.size) endCloud(v);
    }
    // 許可を待つ間は枠を取らない。席の画面が生きていて、今もこの部屋に書けるかを見る。
    async function allowed() {
      return !closed && actor.screen.live() && await actor.check();
    }
    async function recheck() {
      if (checking) return checking;
      checking = allowed().catch(() => false).then(ok => {
        checking = null;
        if (!closed && (!ok || (input && !input.receiving()))) reject('voice-target');
        return !closed;
      });
      return checking;
    }
    const session = {
      ws, uid: actor.uid, cloud, actor: actor.actor, recheck, segments: new Set(), receiving: () => !closed && input.receiving(),
      close() {
        if (closed) return;
        closed = true;
        detach();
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
        const client = (v?.cloud?.slot.clients ?? clients).stt;
        if (!client.begin) emit({ type: 'status', status: 'ready' });
        return createTranscriber({ client, language, cut: CALL_CUT, now, emit: event => {
          if (cloud && event.type === 'final') v.cloud?.activity();
          emit(event);
        } });
      };
    }
    async function setup(target) {
      if (cloud) {
        deadline = setTimeout(() => reject('timeout'), START_MS);
        actor.screen.signal.addEventListener('abort', disconnect, { once: true });
        if (!actor.screen.live() || !await actor.check()) return reject('voice-target');
        const today = (await usage.today()).callSeconds;
        if (closed) return;
        if (today >= DAILY_LIMIT_MINUTES * 60) return reject('daily-limit');
        v = voiceOf(target.callId);
        if (v.callMs >= CALL_LIMIT_MINUTES * 60_000) return reject('call-limit');
        // 枠は通話に 1 つ。同じ通話の席は共有し、別の通話や AI チャットとは分ける。
        if (!v.cloud && !openCloud(v, actor)) return reject('voice-capacity');
        v.cloud.seats.add(session);
      }
      const connection = { ...actor, connected: () => !closed && actor.connected?.() !== false };
      input = await transcript.open(connection, target, prepare, () => {
        sendJson(ws, { t: 'end' });
        session.close();
      });
      if (closed) return input?.abort();
      if (!input) return reject('CALL_NOT_JOINED');
      if (cloud && !await recheck()) return session.close();
      clearTimeout(deadline);
      v ??= voiceOf(target.callId);
      joined = v.opened = true;
      v.members.add(session);
      v.connections.emit('connected');
      sendJson(ws, { t: 'ready', rate: TTS_SAMPLE_RATE, streamId: input.streamId });
      if (v.paused) sendJson(ws, { t: 'pause' });
    }
    sockets.set(session, ws);
    const receive = (data, binary) => {
      if (closed) return;
      if (binary) {
        if (!hello) return reject('INVALID');
        if (!muted && (!cloud || joined)) input?.push(new Uint8Array(data.buffer, data.byteOffset, data.length));
        return;
      }
      if (data.length > MAX_JSON_BYTES) return reject('INVALID');
      let msg;
      try { msg = JSON.parse(data.toString()); } catch { return reject('INVALID'); }
      if (!hello) {
        const parsed = VoiceHello.safeParse(msg);
        if (!parsed.success) return reject(msg?.t === 'hello' && msg.target?.version !== CALL_VERSION ? 'CALL_UPDATE_REQUIRED' : 'INVALID');
        hello = true;
        setup(parsed.data.target).catch(() => reject('INVALID'));
      } else if (msg?.t === 'speech' && !muted && joined && session.receiving()) {
        speech?.(v.callId);
      } else if ((msg?.t === 'segstart' || msg?.t === 'segend') && joined && session.receiving()) {
        v.playback?.ack(msg.id, session, msg.t);
      } else if (msg?.t === 'spk') {
        session.spkMuted = msg.on === true;
        if (session.spkMuted) { session.segments.clear(); v?.playback?.detach(session); }
      } else if (msg?.t === 'mute') {
        muted = msg.on === true;
        if (muted) input?.mute();
      }
    };
    ws.on('message', receive);
    ws.on('close', code => {
      if (closed) return;
      closed = true;
      detach();
      if (cloud) return input?.abort();
      if (code === 1000) input?.finish();
      else input?.abort();
    });
    ws.on('error', () => session.close());
    return receive;
  }

  // 部屋・ホストに共通の理由だけを返す（bot ごとの理由ではない）。bot は音声接続より先に参加する。
  async function botReason() {
    if (cloudClients) {
      const today = await usage.today().then(r => r.callSeconds, () => null);
      if (today === null) return 'usage';
      return today >= DAILY_LIMIT_MINUTES * 60 ? 'daily' : undefined;
    }
    return !clients.tts && !clients.generate ? 'tts' : undefined;
  }

  // 日次・通話の上限は全員に知らせる。日次だけは台帳の日付が変われば、同じ通話でも再び知らせる。
  function notifyLimit(v) {
    const reason = limit(v);
    const notice = reason === 'daily' ? usage.todayKey() : reason;
    for (const m of v.members) {
      if (v.limitNotices.get(m.uid) === notice) continue;
      if (sendJson(m.ws, { t: 'limit', reason })) v.limitNotices.set(m.uid, notice);
    }
  }

  // 残高不足は、その声の持ち主（bot を入れた人）にだけ知らせる。
  function notifyCredit(v, uid) {
    for (const m of v.members) {
      if (!m.cloud || m.uid !== uid || v.limitNotices.get(m.uid) === 'credit') continue;
      if (sendJson(m.ws, { t: 'error', code: 'cloud-voice-credit' })) v.limitNotices.set(m.uid, 'credit');
    }
  }

  // 手元のモデルは並行して開く。クラウドは持ち主（bot を入れた人）の認可済みの接続を待つ。
  async function prepareBot(callId, ownerUid, signal) {
    const v = voiceOf(callId);
    const key = cloudClients ? ownerUid : LOCAL;
    const seated = () => cloudClients ? !!seatOf(v, ownerUid) : v.members.size > 0;
    const arrived = async () => {
      const stop = AbortSignal.any([signal, AbortSignal.timeout(START_MS)]);
      while (!seated()) await once(v.connections, 'connected', { signal: stop });
    };
    if (cloudClients) await arrived();
    const [{ callSeconds: today }, prefs] = await Promise.all([usage.today(), v.env ? null : getPrefs()]);
    signal.throwIfAborted();
    if (voices.get(callId) !== v) throw new Error('tts');
    v.todaySeconds = today;
    if (limit(v) || v.engines.get(key)?.noCredit) {
      await arrived();
      if (v.engines.get(key)?.noCredit) notifyCredit(v, ownerUid);
      return;
    }
    v.env ??= { settings: normalizeVoiceSettings(prefs.voice), lng: uiLang() };
    ensureSpeaker(v);
    const seat = seatOf(v, ownerUid);
    if (cloudClients && !seat) throw new Error('tts');
    const engine = engineOf(v, key, () => cloudClients ? v.cloud.slot.wrap(cloudClients(seat.actor)) : clients);
    if ((await engine.ready) === false) {
      v.engines.delete(key);
      throw new Error('tts');
    }
    await arrived();
  }

  // 1 回の合成を全席で共有。文の番号と時間の上限は通話を通じて保つ。
  // ownerUid: bot を入れた人。クラウドは、その人が通話にいる間だけ、その人の残高で読む。
  async function speakBot({ callId, caption, ownerUid = null, text, stream, signal, started, played, onStopped }) {
    const v = voices.get(callId);
    if (signal.aborted) return;
    if (!v?.members.size) return 'textOnly';
    const key = cloudClients ? ownerUid : LOCAL;
    if (cloudClients && !seatOf(v, ownerUid)) return 'ownerAway';
    if (v.engines.get(key)?.noCredit) return 'textOnly';
    try {
      if (cloudClients && !await seatOf(v, ownerUid).recheck()) return 'textOnly';
      if (!v.engines.get(key)) await prepareBot(callId, ownerUid, signal);
      else v.todaySeconds = (await usage.today()).callSeconds;
    } catch {
      return 'textOnly';
    }
    if (signal.aborted) return;
    if (voices.get(callId) !== v || !v.members.size) return 'textOnly';
    if (cloudClients && !seatOf(v, ownerUid)) return 'ownerAway';
    if (limit(v)) {
      notifyLimit(v);
      return 'textOnly';
    }
    const engine = v.engines.get(key);
    if (!engine || engine.noCredit || !v.speaker) return 'textOnly';
    v.tts = engine.tts;
    v.rate = engine.tts.sampleRate ?? TTS_SAMPLE_RATE;
    v.owner = key;
    const done = Promise.withResolvers();
    // 合成と再生は別々に終わる。文を受け取った席の再生通知だけを数える。
    const segments = new Map();
    let ended = false, error = false, speaking = false, recorded = false;
    let recordedEnd = 0;
    function record(sentence, sourceEnd = content.length) {
      recorded = true;
      recordedEnd = Math.max(recordedEnd, sourceEnd);
      played?.(sentence);
    }
    function complete() {
      // track は文番号順。並行合成で後の文が先に終わっても、先頭から確定する。
      for (const [id, part] of segments) {
        if (!part.ready || (part.received && !part.heard && part.seats.size)) break;
        if (!part.recorded && (!part.received || part.heard)) {
          record(part.sentence, part.sourceEnd);
          part.recorded = true;
        }
        if (!part.seats.size) segments.delete(id);
      }
      if (ended && !segments.size) done.resolve();
    }
    const playback = {
      caption,
      cancel,
      ownerLeft() {
        ownerAway = true;
        cancel();
      },
      track(id, sentence, sourceEnd) {
        segments.set(id, { sentence, sourceEnd, seats: new Set() });
      },
      receive(id, member) {
        const part = segments.get(id);
        part.received = true;
        part.seats.add(member);
      },
      finish(id, failed) {
        const part = segments.get(id);
        error ||= failed;
        if (failed || !played || !part) segments.delete(id);
        else part.ready = true;
        complete();
      },
      ack(id, member, type) {
        const part = segments.get(id);
        if (!part?.seats.has(member)) return;
        if (type === 'segstart') {
          if (!speaking) started?.();
          speaking = true;
        } else if (part.ready) {
          part.heard = true;
          part.seats.delete(member);
          complete();
        }
      },
      detach(member) {
        for (const part of segments.values()) part.seats.delete(member);
        complete();
      },
    };
    v.playback = playback;
    let cancelled = false, ownerAway = false, timedOut = false;
    let content = text ?? '';
    function cancel() {
      if (cancelled) return;
      cancelled = true;
      // 割り込みでは先の文を待っていた再生済みの文だけ、時間切れでは残りも文字で残す。
      if (timedOut && !recorded && content) record(content);
      else {
        for (const part of segments.values()) {
          if (!part.recorded && (timedOut || part.heard)) record(part.sentence, part.sourceEnd);
        }
      }
      segments.clear();
      // DM の最後の音声接続は、通話の abort より先に切れることがある。
      if (!ownerAway) onStopped?.();
      v.speaker.cancel();
      v.bytes.clear();
      for (const m of v.members) m.segments.clear();
      playbackControl(v, 'cancel');
      done.resolve();
    }
    // 合成が終わっても端末には未再生の音がある。次の応答に移るまで解除で止められるようにする。
    v.detachPlayback?.();
    v.cancel = cancel;
    signal.addEventListener('abort', cancel, { once: true });
    v.detachPlayback = () => signal.removeEventListener('abort', cancel);
    let timer;
    try {
      v.reader.reset();
      if (stream) {
        for await (const delta of stream) {
          if (signal.aborted) return;
          content += delta;
          if (cancelled) {
            if (ownerAway) continue;
            if (speaking || recorded) return;
            continue;
          }
          v.reader.push(delta);
        }
      } else v.reader.push(text);
      if (signal.aborted) return;
      if (!cancelled) v.reader.end();
      ended = true;
      complete();
      // wait: 端末の再生完了が届かなくても次の発言を無期限に待たせない。
      timer = setTimeout(() => {
        timedOut = true;
        cancel();
      }, 90_000);
      await done.promise;
      if (ownerAway) {
        const remaining = content.slice(recordedEnd).trimStart();
        if (remaining && !signal.aborted) record(remaining);
        return 'ownerLeft';
      }
      // 一度も声が出なかった場合だけ、途中まで届いた返事を含め全文を文字で返す。
      if ((error || engine.noCredit || limit(v)) && !signal.aborted && !speaking && !recorded && content) {
        record(content);
        return;
      }
      if (error) throw new Error('tts');
    } catch (err) {
      cancel();
      throw err;
    } finally {
      clearTimeout(timer);
      v.playback = null;
    }
  }

  function forget(v) {
    v.cancel?.();
    v.detachPlayback?.();
    v.speaker?.close();
    voices.delete(v.callId);
  }

  return {
    pause(callId) {
      const v = voices.get(callId);
      if (!v) return;
      playbackControl(v, 'pause');
    },
    resume(callId) {
      const v = voices.get(callId);
      if (!v) return;
      playbackControl(v, 'resume');
    },
    cancelPaused(callId) {
      const v = voices.get(callId);
      if (!v?.paused) return;
      // 発言開始後に参加した bot の挨拶など、abort されなかった再生の待ちも終える。
      v.playback?.cancel();
      if (v.paused) playbackControl(v, 'cancel');
    },
    onSpeech(listener) { speech = listener; },
    botReason,
    prepareBot,
    botReady: () => clients.generate?.ready?.() === true,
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
