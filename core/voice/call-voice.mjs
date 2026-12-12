// チャンネルの通話（C4）の声。参加者の端末ごとに /voice-ws?mode=call を 1 本ずつ受け、話した人の名前でチャンネルのスレッドへ書き、
// 呼ばれた bot の返事を 1 回だけ合成して、その部屋の全員の接続へ流す。docs/specs/host.md「チャンネルの通話」。
//
// 上り（端末 → ホスト）
//   { t: 'hello', target: { kind: 'call', channelId, peer } }  peer は call.join が返した自分の id。部屋にその id があり、同じ人（uid）のときだけ受ける
//   バイナリ        16kHz s16le モノラル（端末の送信ゲートを通った、話している間だけの音）
//   { t: 'mute', on } / { t: 'spk', on }   マイク（話している分は確定させる）・スピーカー（bot の声をこの接続へ流さない）
// 下り（ホスト → 端末）
//   ready { rate } / error { code, fatal? } / limit { reason }（bot の声の上限。書き起こしは続ける）/ end（部屋を出た）
//   partial { utt, text } / final { utt, text }（話した本人の接続へだけ）
//   seg { id, text, first, skip? } / seg.end { id, audioMs } / seg.fail { id } / cancel / turn.end（bot の声。部屋の全員へ）
//   バイナリ  [BINARY_AUDIO][文の id(uint32 LE)][PCM 24kHz s16le]（session.mjs と同じ形）
//
// 書き起こし: 接続ごとに聞き取り（PC の中のモデル。ノートテイカーと同じ切り方 NOTES_CUT。#810）、確定 1 つを 1 投稿にする。
//   通話の最初の投稿でチャンネルに新しいスレッドを作り（流れへ書く）、部屋が終わるまでそのスレッドへ書く。次の通話は新しいスレッド。
//   投稿は話した人の身分で channels.post を呼ぶ（invoke。人の投稿なので、本文の @bot が普通の道で bot を起こす）。
//   話した文にチャンネルのメンバーの bot の名前があれば、最初に出た所へ @ を付ける（声では @ を言えない）。
//   bot の名前はホストの bot の一覧（listBots。オーナーの権限で読む）から引き、話した人の身分では読まない
//   （メンバーの身分では bots.list が断られ、名前が付かずに bot が起きない）。チャンネルの members は話した人の身分で読む。
// bot の声: そのスレッドの bot の会話の出来事（host.mjs が resolveThread で振り分ける）を、部屋に 1 つの reader・speaker で合成する。
//   上限（1 回 30 分・1 日 120 分）と使った時間（voice-usage.json の callSeconds）は、bot が話した音の長さだけで数える。
// 画面共有の始まり・終わりは、共有した人の身分で印の投稿にする（スレッドがあるときだけ。録画はしない）。
// 部屋が終わると、スレッドがあれば onEnded（core/call/records.mjs）で終わりの行と控えを残す（入った人の PC のページの元）。
import { createTranscriber } from './stt.mjs';
import { VoiceHello } from '../call/contract.mjs';
import { createReplyReader } from './reply-reader.mjs';
import { createSpeaker } from './speaker.mjs';
import { createTtsClient, TTS_SAMPLE_RATE } from './tts.mjs';
import { NOTES_CUT } from './notes-session.mjs';
import { BINARY_AUDIO } from './session.mjs';
import { CALL_LIMIT_MINUTES, DAILY_LIMIT_MINUTES, languageOf, normalizeVoiceSettings } from './settings.mjs';

const MAX_JSON_BYTES = 64 * 1024;
const MAX_POST_CHARS = 4000;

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
 * @param {(target: object, workspace?: () => Promise<string|null>) => Promise<object|null>} d.getEndpoint
 * @param {(ep: object|null) => string|null} d.identityOf
 * @param {(ep: object|null) => object|null} d.configOf
 * @param {() => Promise<object>} d.getPrefs
 * @param {() => string} d.uiLang
 * @param {(lng: string) => { code: string, table: string, log: string, shareOn: string, shareOff: string }} d.phrases
 * @param {object} d.usage  core/voice/usage.mjs
 * @param {Map<object, object>} d.sockets  host.mjs の接続の表（キーの変更で切るため。member を入れる）
 * @param {() => Promise<{ id: string, name: string }[]>} d.listBots  ホストの bot の一覧（オーナーの権限。話した人の身分を通さない）
 */
export function createCallVoice({ transcript = null, rooms, getEndpoint, identityOf, configOf, getPrefs, uiLang, phrases, usage, sockets, listBots, onEnded = null, log = () => {}, now = Date.now, clients = {} }) {
  /** channelId → 部屋の声 */
  const voices = new Map();

  const sendJson = (ws, o) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(o)); };
  const close = (ws) => { try { ws.close(1000); } catch { /* 閉じていた */ } };

  function voiceOf(channelId) {
    let v = voices.get(channelId);
    if (v) return v;
    v = {
      channelId, members: new Set(), threadId: null, chain: Promise.resolve(), env: null, markers: [],
      speaker: null, reader: null, rate: TTS_SAMPLE_RATE, botMs: 0, todayAtStart: 0, limited: null, bytes: new Map(),
      /** host.mjs の振り分けが見る先（このスレッドの bot の会話の出来事を受ける） */
      get target() { return this.threadId ? { kind: 'thread', channelId, threadId: this.threadId } : null; },
      onAgentEvent: (ev) => agentEvent(v, ev),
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

  /** 部屋に 1 つの読み上げ。最初の bot の返事で作る（送り先は最初に入った人の hello で引いたもの。払う先はどれもチャンネルの作業場所） */
  function ensureSpeaker(v) {
    if (v.speaker || !v.env) return v.speaker;
    const { settings, config, lng } = v.env;
    const tts = v.synthesis ?? clients.tts ?? createTtsClient({ config, model: settings.ttsModel, voice: settings.ttsVoice, now, log });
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
      onMetric: (m) => { usage.add({ ttsChars: m.chars }).catch(() => {}); },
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

  function agentEvent(v, ev) {
    if (!v.members.size || v.limited || !ensureSpeaker(v)) return;
    switch (ev.type) {
      case 'userMessage': v.reader.reset(); v.speaker.cancel(); v.bytes.clear(); everyone(v, { t: 'cancel' }); break;
      case 'text.delta': v.reader.push(ev.text); break;
      case 'text.end': v.reader.end(); break;
      case 'turnEnd': v.reader.end(); everyone(v, { t: 'turn.end' }); break;
    }
  }

  /** スレッドへ書く（部屋の中で 1 本ずつ。最初の投稿がスレッドを作る） */
  function post(v, member, text, { marker = false } = {}) {
    v.chain = v.chain.then(async () => {
      if (!member.invoke) return;
      const body = String(text).trim().slice(0, MAX_POST_CHARS);
      if (!body) return;
      const input = v.threadId ? { channelId: v.channelId, threadId: v.threadId, text: body } : { channelId: v.channelId, text: body };
      const saved = await member.invoke('channels.post', input);
      if (!v.threadId && typeof saved?.id === 'string') v.threadId = saved.id;
      // 共有の印は、ページへ写すときに飛ばす（話した文ではない）
      if (marker && typeof saved?.id === 'string') v.markers.push(saved.id);
    }).catch((e) => log('voice.call_post_failed', { code: e?.code ?? null, error: String(e?.message ?? e).slice(0, 120) }));
    return v.chain;
  }

  /** このチャンネルのメンバーの bot の名前。読めなければ [] にして、ログに残す（書き起こしは名前なしで続ける） */
  async function botNames(member, channelId) {
    try {
      const channel = await member.invoke('channels.get', { channelId });
      const members = new Set(channel?.members ?? []);
      if (!members.size) return [];
      const bots = await listBots() ?? [];
      return bots.filter((b) => members.has(b.id) && typeof b.name === 'string').map((b) => b.name);
    } catch (e) {
      log('voice.call_bots_failed', { code: e?.code ?? null, error: String(e?.message ?? e).slice(0, 120) });
      return [];
    }
  }

  async function onFinal(member, text) {
    const v = voices.get(member.channelId);
    if (!v || !text.trim()) return;
    const names = await botNames(member, member.channelId);
    await post(v, member, names.length ? tagBotNames(text, names) : text);
  }

  function onStt(member) {
    return (ev) => {
      if (member.closed) return;
      switch (ev.type) {
        case 'partial': sendJson(member.ws, { t: 'partial', utt: ev.utt, text: ev.text }); break;
        case 'status': sendJson(member.ws, { t: 'stt-status', status: ev.status, ...(ev.reason ? { reason: ev.reason } : {}), ...(Number.isFinite(ev.percent) ? { percent: ev.percent } : {}) }); break;
        case 'final':
          sendJson(member.ws, { t: 'final', utt: ev.utt, text: ev.text });
          void onFinal(member, ev.text);
          break;
        case 'error':
          sendJson(member.ws, { t: 'error', code: 'stt', utt: ev.utt });
          break;
      }
    };
  }

  // v2 のホストでは最初の hello から別経路。鍵の選択・投稿・読み上げに入らない。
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

  async function setup(member, target) {
    const channelId = typeof target?.channelId === 'string' ? target.channelId : '';
    const peer = typeof target?.peer === 'string' ? target.peer : '';
    const room = channelId && peer ? rooms.get(channelId) : null;
    const seat = room?.peers.find((p) => p.id === peer);
    // 部屋にいない・別の人の席を名乗る接続は受けない（uid はホストが接続から決めたもの）
    if (!seat || (seat.uid ?? null) !== (member.uid ?? null)) { sendJson(member.ws, { t: 'error', code: 'call-not-joined', fatal: true }); close(member.ws); return; }
    member.target = { kind: 'call', channelId };
    const settings = normalizeVoiceSettings((await getPrefs()).voice);
    const ep = await getEndpoint(member.target, member.workspace);
    if (member.closed) return;
    member.endpointIdentity = identityOf(ep);
    const exhausted = ep?.kind === 'plus' && ep.creditBlocked?.();
    if (exhausted) { sendJson(member.ws, { t: 'error', code: 'credit_exhausted', resetAt: ep.credit?.().resetAt ?? null, fatal: true }); close(member.ws); return; }
    const config = configOf(ep);
    if (!config && !clients.tts) { sendJson(member.ws, { t: 'error', code: 'no-key', fatal: true }); close(member.ws); return; }
    if (!clients.stt) { sendJson(member.ws, { t: 'error', code: 'start', fatal: true }); close(member.ws); return; }
    const lng = uiLang();
    const language = languageOf(settings, lng);
    const client = clients.stt;
    member.stt = createTranscriber({ client, language, cut: NOTES_CUT, now, log, emit: onStt(member) });
    member.channelId = channelId;
    member.peer = peer;
    const v = voiceOf(channelId);
    if (!v.env) {
      v.env = { settings, config, lng };
      v.todayAtStart = (await usage.today()).callSeconds;
      if (v.todayAtStart >= DAILY_LIMIT_MINUTES * 60) v.limited = 'daily';
    }
    v.members.add(member);
    member.started = true;
    sendJson(member.ws, { t: 'ready', rate: v.rate, limits: { callMinutes: CALL_LIMIT_MINUTES, dailyMinutes: DAILY_LIMIT_MINUTES }, ...(v.limited ? { limited: v.limited } : {}) });
    log('voice.call_start', { members: v.members.size });
  }

  async function botEndpoint(channelId) {
    const ep = await getEndpoint({ kind: 'call', channelId });
    if (ep?.unavailable || (!clients.tts && !ep?.key && !ep?.authorization)) return { reason: 'no-key' };
    if (ep?.kind === 'plus' && ep.creditBlocked?.()) return { reason: 'credit_exhausted' };
    const today = (await usage.today()).callSeconds;
    if (today >= DAILY_LIMIT_MINUTES * 60) return { reason: 'daily' };
    return { ep, today };
  }

  // 1 回の合成を全席で共有。文の番号と時間の上限は通話を通じて保つ。
  async function speakBot({ callId, channelId, text, signal }) {
    const v = voices.get(callId);
    if (!v?.members.size || signal.aborted) return;
    const [{ ep, today, reason }, prefs] = await Promise.all([botEndpoint(channelId), getPrefs()]);
    if (signal.aborted || voices.get(callId) !== v) return;
    if (reason || v.limited) throw new Error('tts');
    const settings = normalizeVoiceSettings(prefs.voice);
    const config = configOf(ep);
    const client = clients.tts ?? createTtsClient({ config, model: settings.ttsModel, voice: settings.ttsVoice, now });
    v.client = client;
    if (!v.speaker) {
      v.todayAtStart = today;
      v.env = { settings, lng: uiLang() };
      v.synthesis = { synthesize: (...args) => v.client.synthesize(...args) };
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
      v.finished = v.client = null;
    }
  }

  function forget(v) {
    v.detachPlayback?.();
    v.speaker?.close();
    voices.delete(v.channelId);
  }

  return {
    botReason: async (channelId, callId) => voices.get(callId)?.limited ?? (await botEndpoint(channelId)).reason,
    speakBot,
    endBots(callId) {
      const v = voices.get(callId);
      if (v) forget(v);
    },
    /** host.mjs の振り分けが見る、部屋の声（スレッドが決まったものだけ） */
    *watchers() { for (const v of voices.values()) if (v.threadId && v.members.size) yield v; },

    /** /voice-ws?mode=call の接続。uid はホストが接続から決めた人、invoke はその人の身分で操作を呼ぶ口 */
    connect(ws, connection = {}) {
      // 移行中のホストは、最初の hello で旧画面と新画面を振り分ける。
      if (transcript && connection.allowLegacy && !connection.legacy) {
        ws.once('message', (data, binary) => {
          let legacy = false;
          if (!binary && data.length <= MAX_JSON_BYTES) {
            try { legacy = JSON.parse(data.toString())?.target?.version === undefined; } catch {}
          }
          const receive = legacy ? this.connect(ws, { ...connection, legacy: true }) : connectTranscript(ws, connection);
          receive(data, binary);
        });
        ws.on('error', () => {});
        return;
      }
      if (transcript && !connection.legacy) return connectTranscript(ws, connection);
      const { uid = null, invoke = null, workspace } = connection;
      const member = {
        ws, uid, invoke, workspace, target: null, channelId: null, peer: null, stt: null,
        started: false, closed: false, muted: false, spkMuted: false, endpointIdentity: null,
        get active() { return this.started && !this.closed; },
        get connectionWorkspace() { return workspace; },
        close() {
          if (member.closed) return;
          member.closed = true;
          member.stt?.close();
          const v = member.channelId ? voices.get(member.channelId) : null;
          if (!v) return;
          v.members.delete(member);
          if (!v.members.size && !rooms.get(v.channelId)) forget(v);
        },
      };
      sockets.set(member, ws);
      const receive = (data, isBinary) => {
        if (member.closed) return;
        if (isBinary) {
          if (!member.started || member.muted) return;
          member.stt.push(new Uint8Array(data.buffer, data.byteOffset, data.length));
          return;
        }
        if (data.length > MAX_JSON_BYTES) return;
        let msg;
        try { msg = JSON.parse(data.toString()); } catch { return; }
        switch (msg?.t) {
          case 'hello':
            if (member.target) return;
            member.target = { kind: 'call', channelId: null };
            setup(member, msg.target).catch((e) => { log('voice.start_failed', { error: String(e?.message ?? e).slice(0, 200) }); sendJson(ws, { t: 'error', code: 'start', fatal: true }); close(ws); });
            break;
          case 'mute': if (member.started) { member.muted = msg.on === true; if (member.muted) member.stt.finish(); } break;
          case 'spk': member.spkMuted = msg.on === true; break;
        }
      };
      ws.on('message', receive);
      ws.on('close', () => { member.close(); sockets.delete(member); });
      ws.on('error', () => {});
      return receive;
    },

    /** 部屋の出来事（core/call/room.mjs の onChange）。出た人の声の接続を閉じ、部屋が終われば次の通話は新しいスレッド。共有は印の投稿 */
    onRoomChange(change) {
      const v = voices.get(change?.channelId);
      if (!v) return;
      if (change.type === 'leave') {
        for (const m of [...v.members]) if (m.peer === change.connId) { sendJson(m.ws, { t: 'end' }); m.close(); close(m.ws); }
      } else if (change.type === 'end') {
        for (const m of [...v.members]) { sendJson(m.ws, { t: 'end' }); m.close(); close(m.ws); }
        forget(v);
        // 書き起こしのスレッドがあれば、書きかけの投稿の後に終わりの行と控え（core/call/records.mjs）。スレッドが無い（誰も話さなかった）通話は残さない
        if (onEnded) {
          v.chain = v.chain.then(() => (v.threadId
            ? onEnded({ channelId: v.channelId, threadId: v.threadId, callId: change.callId, startedAt: change.startedAt, endedAt: change.endedAt,
              people: change.people ?? [], markers: [...v.markers], lng: v.env?.lng ?? uiLang() })
            : null)).catch((e) => log('voice.call_end_failed', { error: String(e?.message ?? e).slice(0, 120) }));
        }
      } else if (change.type === 'share') {
        const who = [...v.members].find((m) => m.peer === change.connId);
        const p = phrases(v.env?.lng ?? uiLang());
        if (who && v.threadId) void post(v, who, change.on ? p.shareOn : p.shareOff, { marker: true });
      }
    },

    /** テスト用 */
    threadOf: (channelId) => voices.get(channelId)?.threadId ?? null,
    idle: (channelId) => voices.get(channelId)?.chain ?? Promise.resolve(),
    close() {
      for (const v of [...voices.values()]) { for (const m of [...v.members]) m.close(); forget(v); }
    },
  };
}
