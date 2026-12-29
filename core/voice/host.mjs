// 通話モードのホスト側の口（core/server.mjs が 1 つ作る）。docs/specs/web.md。
//
//   upgrade(req, socket, head)  /voice-ws への接続（トークンは呼び出し側が確かめ済み）。?mode=notes はノートテイカー（notes-session.mjs。払う先は個人）。
//                               ?mode=call はチャンネルの通話の声（call-voice.mjs。書き起こしと bot の声）。音声はバイナリ、制御は JSON。/ws とは別の口（音声の高頻度のバイナリを、
//                               大きなイベントの JSON と同じ口に混ぜない）。受ける接続は呼び出し側（core/server.mjs の voiceAllowed）が決める
//   onEvent(event)              server.mjs の emitGlobal から全部の出来事を受け、通話が見ている会話（chat = 会話の id、チャンネルの通話 = その書き起こしのスレッドの bot の会話）の
//                               text.delta・text.end・tool.start・userMessage・turnEnd だけを通話へ渡す（tool.start は名前だけ。引数・コマンド・ファイル名は通話へ渡さない。待ちの実況の種類を決めるため）。まだ見ていない会話の直近 3 秒は覚えておき、見始めたら渡す
//                               （新しい会話は最初のターンで id が決まるため、見る先の更新が数 ms 遅れても最初の文を落とさない）
//   status()  設定 › 通話の状態
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { CLOUD_MODEL_DIR } from './cloud-models.mjs';
import { CLOUD_TTS_MODEL, createCloudTts } from './cloud-tts.mjs';
import { createCloudVoice, createVoiceSlot } from './cloud.mjs';
import { createVoiceSession } from './session.mjs';
import { createNotesSession } from './notes-session.mjs';
import { createDictateSession } from './dictate-session.mjs';
import { createCallVoice } from './call-voice.mjs';
import { createVoiceprint } from './voiceprint.mjs';
import { createLocalStt } from './stt-local.mjs';
import { createSpeechStt } from './stt-speech.mjs';
import { createSttRouter } from './stt-router.mjs';
import { createGpuProbe } from './speech-gpu.mjs';
import { STT_MODEL } from './stt-model.mjs';
import { createVoicesStore, voicesRefsIn } from './notes-voices.mjs';
import { createVoiceUsage } from './usage.mjs';
import { createQwenTts } from './tts-qwen.mjs';
import { DEFAULTS, LOCAL_QWEN, LOCAL_STT_2B, LOCAL_STT_NANO, normalizeVoiceSettings } from './settings.mjs';
import { ACK_COUNT, TOOL_KINDS } from './wait-voice.mjs';
import { createLocalTts } from './tts.mjs';
import { pathToFileURL } from 'node:url';

import { VOICE_PATH } from './path.mjs';
export { VOICE_PATH };
const AGENT_EVENTS = new Set(['text.delta', 'text.end', 'tool.start', 'userMessage', 'turnEnd']);
const RECENT_MS = 3000;
const RECENT_SESSIONS = 8;
const RECENT_EVENTS = 400;
const THREAD_CACHE = 256;
const SWEEP_FIRST_MS = 5 * 60_000;
const SWEEP_EVERY_MS = 24 * 60 * 60_000;

/**
 * @param {object} d
 * @param {string} d.dataDir
 * @param {() => Promise<object>} d.getPrefs
 * @param {() => string} d.uiLang
 * @param {(key: string, params?: object) => string} d.t
 * @param {(sessionId: string) => Promise<{ channelId: string, threadId: string }|null>} d.resolveThread  bot の会話が属するスレッド（チャンネルの通話の書き起こしのスレッドの bot の声）
 * @param {object} [d.callTranscript]  v2 の createCallTranscript。指定時は認証済みの接続情報を upgrade に渡す。
 * @param {(line: string, fields?: object) => void} [d.log]
 * @param {() => Promise<((item: { ref: string, owner: object|null }) => Promise<boolean|null>|boolean|null)|null>} [d.voicesReferenced]
 *   整理の前に 1 回呼ぶ。声の特徴のファイルがまだブロックに指されているかを答える関数を返す（true・false・分からなければ null）
 */
export function createVoiceHost({ dataDir, cloud = null, summaryHost, getPrefs, uiLang, t, resolveThread, callTranscript = null, log = () => {}, fetch: fetchImpl, now = Date.now, env = process.env, voicesReferenced = null, clients = {} }) {
  const usage = createVoiceUsage({ file: path.join(dataDir, 'voice-usage.json'), now });
  const sessions = new Set();
  const sockets = new Map();  // 通話・ノートテイカー・チャンネルの通話の声 -> その接続（終了時に閉じる）
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
  // ノートテイカーは要約の材料（文字起こしの全文。3 時間で数百 KB）を 1 通で送るので、上限を大きくした別の口
  const notesWss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });
  // ノートテイカーの話者を分ける部品（声の特徴を PC の中で取る）と、特徴の置き場所。接続どうしで分け合う。
  // PLEIAD_VOICE_MODEL=off はモデルを取りに行かない（テスト。分ける部品は使えない扱いになる）
  const voiceprint = env.PLEIAD_VOICE_MODEL === 'off' ? null : createVoiceprint({ dir: path.join(dataDir, 'voice-models'), log, now });
  // 聞き取りは PC の中の 1 つの Nano を分け合う。通話・チャンネルの通話・ノートテイカーの 2 本が重なっても、推論はこの中で直列
  // PLEIAD_STT_RUNNER は試験用: モデルを取らず、決まった文字を返す子（tests/lib/fake-stt-runner.mjs）で読む
  // GPU のある PC では、Cohere Transcribe 2.0（2B）を既定で使い、設定で標準の Nano を選び切れる（speech.cpp の worker。stt-speech.mjs）。
  // 2B を使うと決まっていて読めるときだけ 2B、それ以外（標準を選んだ・取得中・失敗・GPU 無し）は標準の Nano で読む（stt-router.mjs）。
  // クラウドの通話・試験の差し替えは Nano だけ。
  const speechExecutable = path.resolve(import.meta.dirname, process.platform === 'darwin' ? '../../../../Helpers/speech' : '../../bin/speech.exe');
  const gpuProbe = cloud ? null : createGpuProbe({ executable: speechExecutable, log });
  const nanoStt = clients.stt ?? createLocalStt({ dir: cloud ? CLOUD_MODEL_DIR : path.join(dataDir, 'voice-models'), download: !cloud, fetch: fetchImpl, log, now,
    ...(!cloud && env.PLEIAD_STT_RUNNER ? { runner: env.PLEIAD_STT_RUNNER, model: { ...STT_MODEL, files: [] } } : {}) });
  const speech = clients.speechStt ?? (cloud || clients.stt || env.PLEIAD_STT_RUNNER ? null
    : createSpeechStt({ dataDir: path.resolve(dataDir), executable: speechExecutable, gpu: gpuProbe, fetch: fetchImpl, log }));
  let sttSupported = null;   // GPU を確かめた結果（対応する GPU があるか。未確認と、確かめられなかった回は null のまま）
  // 既定（おまかせ）は対応する GPU が無いと分かっていなければ 2B を使う。標準を選び切ったら使わない。2B を選んだら GPU が無くても選択は残す
  const stt2BSelected = () => settings.sttModel === LOCAL_STT_2B
    || (settings.sttModel !== LOCAL_STT_NANO && sttSupported !== false);
  const localStt = speech ? createSttRouter({ nano: nanoStt, speech, selected: stt2BSelected, log, now }) : nanoStt;
  const generate = cloud ? null : env.PLEIAD_TTS_RUNNER
    ? async (...args) => (await import(pathToFileURL(env.PLEIAD_TTS_RUNNER).href)).generate(...args)
    : createLocalTts({ dir: path.join(dataDir, 'voice-models'), fetch: fetchImpl, log });
  const qwen = clients.qwen ?? (cloud || clients.tts || env.PLEIAD_TTS_RUNNER ? null : createQwenTts({
    dataDir: path.resolve(dataDir), fetch: fetchImpl, gpuProbe,
    executable: speechExecutable,
  }));
  let settings = DEFAULTS, revision = 0, closed = false, fallback, pending, stopping, preparing;
  const duringInstall = {
    status: () => fallback ?? qwen.status(),
    async warmup() {
      const at = revision;
      await preparing;
      if (at === revision && !closed && !fallback && qwen.status().gpu?.supported && qwen.status().phase !== 'failed') await qwen.warmup();
    },
  };
  const voiceClients = {
    generate, ...clients, stt: localStt,
    get supertonicVoice() { return settings.supertonicVoice; },
    get qwen() {
      if (closed || settings.ttsModel !== LOCAL_QWEN || qwen?.status().gpu?.supported === false) return null;
      return fallback ? duringInstall : qwen;
    },
  };
  // クラウドの声は、文ごとに保存してある値を読む（クラウドは聞き取り・読み上げの部品を持たず、下の settings は追わない）
  const cloudVoice = async () => normalizeVoiceSettings((await getPrefs())?.voice).cloudVoice;
  const chatClients = cloud
    ? actor => ({ ...voiceClients, ttsModel: CLOUD_TTS_MODEL, generate: createCloudTts({ connection: cloud, actor, voice: cloudVoice, fetch: fetchImpl }) })
    : () => voiceClients;

  // 設定保存と通話開始が重なっても、代読用を先に用意する。
  async function install(at) {
    fallback = { phase: 'fallback', preparing: true };
    try {
      await stopping;
      if (at !== revision) return;
      const gpu = await qwen.probe({ refresh: true });
      if (!gpu.supported || at !== revision) return;
      await voiceClients.generate?.prepare?.(event => {
        if (at === revision) fallback = { phase: 'fallback', preparing: true, percent: event.percent };
      });
      if (at !== revision) return;
      fallback = null;
      void qwen.install().catch(() => {});
    } catch {
      if (at === revision && fallback) fallback = { phase: 'failed', preparing: false, reason: 'fallback' };
    } finally {
      if (at === revision && fallback?.preparing) fallback = null;
    }
  }
  // 聞き取りの 2B: 既定または選ばれたら GPU を確かめ、取得・読み込みを始める。標準を選び切ったら worker を止めて GPU を放す。
  // 起動時は GPU の確認だけ（取得は通話の始まりか、設定の保存から）。標準の Nano はいつも別に使える
  async function probeStt(refresh = false) {
    if (!speech) return undefined;
    const found = await speech.probe({ refresh });
    if (found && found.reason !== 'probe') sttSupported = !!found.supported;
    return found;
  }
  function syncStt(startup) {
    if (!stt2BSelected()) {
      if (!startup) void speech.stop();
    } else if (startup) void probeStt();
    else void speech.start({ refresh: true }).catch(() => {});
  }
  function syncSettings(retry = false, startup = false) {
    if ((!qwen && !speech) || closed) return;
    const read = Promise.resolve().then(getPrefs).then(prefs => {
      if (closed || read !== pending) return;
      const previous = settings;
      settings = normalizeVoiceSettings(prefs.voice);
      if (speech && (retry || startup || previous.sttModel !== settings.sttModel)) syncStt(startup);
      if (!qwen || (!retry && previous.ttsModel === settings.ttsModel)) return;
      revision++;
      fallback = null;
      if (settings.ttsModel === LOCAL_QWEN && startup) void qwen.probe();
      else if (settings.ttsModel === LOCAL_QWEN) preparing = install(revision);
      else stopping = qwen.stop();
    }).catch(() => {});
    pending = read;
    return read;
  }
  void syncSettings(false, true);
  const voices = createVoicesStore({ dir: path.join(dataDir, 'notetaker-voices'), log, now });
  // 特徴のファイルの整理（どのブロックにも指されていないものを消す。notes-voices.mjs）。起動の少し後と、その後は毎日。
  // voicesReferenced が無ければ整理しない（どれが指されているか分からないまま消さない）
  let sweepTimer = null;
  const sweep = async () => {
    if (!voicesReferenced) return;
    let check;
    try { check = await voicesReferenced(); } catch (e) { log('notes.voices_sweep_failed', { error: String(e?.message ?? e).slice(0, 120) }); return; }
    if (check) await voices.sweep({ isReferenced: check }).catch(e => log('notes.voices_sweep_failed', { error: String(e?.message ?? e).slice(0, 120) }));
  };
  const scheduleSweep = (ms) => {
    if (!voicesReferenced) return;
    sweepTimer = setTimeout(() => { sweep().finally(() => { if (sweepTimer) scheduleSweep(SWEEP_EVERY_MS); }); }, ms);
    sweepTimer.unref?.();
  };
  scheduleSweep(SWEEP_FIRST_MS);

  // チャンネルの通話の声（core/voice/call-voice.mjs）。部屋ごとに書き起こしのスレッドと bot の声を持つ
  const reserve = createVoiceSlot();
  const callVoice = createCallVoice({
    reserve, cloudClients: cloud ? chatClients : null,
    transcript: callTranscript,
    getPrefs, uiLang, usage, sockets, log, now, clients: voiceClients,
    phrases: (lng) => ({
      code: t('voice.skip.code', { lng }), table: t('voice.skip.table', { lng }), log: t('voice.skip.log', { lng }),
    }),
  });

  // ---- 出来事の振り分け
  const threadOf = new Map();    // sessionId -> { channelId, threadId } | null
  const resolving = new Map();   // sessionId -> 出来事の列（解決を待っている間の分）
  const recent = new Map();      // sessionId -> { at, events }（どの通話も見ていない会話の直近）

  const deliver = (session, ev) => { try { session.onAgentEvent(ev); } catch (e) { log('voice.event_failed', { error: String(e?.message ?? e).slice(0, 200) }); } };
  // 見る先: chat はその会話。thread はチャンネルの通話の書き起こしのスレッド（その bot の会話の出来事）
  const watches = (session, sessionId) => {
    const target = session.target;
    if (!target) return false;
    if (target.kind === 'chat') return target.sessionId === sessionId;
    if (target.kind !== 'thread') return false;
    const home = threadOf.get(sessionId);
    return Boolean(home) && home.channelId === target.channelId && home.threadId === target.threadId;
  };
  const listeners = () => [...sessions];

  function dispatch(ev) {
    let seen = false;
    for (const s of listeners()) if (watches(s, ev.sessionId)) { deliver(s, ev); seen = true; }
    return seen;
  }

  function remember(ev) {
    const t0 = now();
    let row = recent.get(ev.sessionId);
    if (!row || t0 - row.at > RECENT_MS) { row = { at: t0, events: [] }; recent.set(ev.sessionId, row); }
    row.events.push(ev);
    if (row.events.length > RECENT_EVENTS) row.events.shift();
    row.at = t0;
    if (recent.size > RECENT_SESSIONS) recent.delete(recent.keys().next().value);
  }

  /** 見る先が加わったとき、直近の出来事を渡す */
  function replayFor(session) {
    const target = session.target;
    if (target?.kind !== 'chat' || !target.sessionId) return;
    const row = recent.get(target.sessionId);
    if (!row || now() - row.at > RECENT_MS) return;
    recent.delete(target.sessionId);
    for (const ev of row.events) deliver(session, ev);
  }

  async function settleThread(sessionId, events) {
    let home = null;
    try { home = await resolveThread(sessionId); } catch { /* 引けなければ、どのスレッドの会話でもない */ }
    threadOf.set(sessionId, home ?? null);
    if (threadOf.size > THREAD_CACHE) threadOf.delete(threadOf.keys().next().value);
    resolving.delete(sessionId);
    for (const ev of events) if (!dispatch(ev)) remember(ev);
  }

  function onEvent(ev) {
    if (ev?.type === 'settingsChanged' && ev.keys?.includes('voice')) void syncSettings();
    if (!ev?.sessionId || !AGENT_EVENTS.has(ev.type)) return;
    const all = listeners();
    if (!all.length) return;
    if (ev.type === 'tool.start') ev = { type: ev.type, sessionId: ev.sessionId, name: String(ev.name ?? '').slice(0, 80) };
    const waiting = resolving.get(ev.sessionId);
    if (waiting) { waiting.push(ev); return; }
    if (!threadOf.has(ev.sessionId) && all.some((s) => s.target?.kind === 'thread')) {
      const events = [ev];
      resolving.set(ev.sessionId, events);
      settleThread(ev.sessionId, events);
      return;
    }
    if (!dispatch(ev)) remember(ev);
  }

  // ---- ノートテイカーの接続（core/voice/notes-session.mjs）。払う先はいつも個人（この PC のページだけで使う。会話も作業場所も無い）
  function connectNotes(ws) {
    const session = createNotesSession({
      summaryHost,
      send: (o) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(o)); },
      close: () => { try { ws.close(1000); } catch { /* 閉じていた */ } },
      log,
      now,
      clients: voiceClients,
      voiceprint,
      voices,
      hello: async () => {
        const settings = normalizeVoiceSettings((await getPrefs()).voice);
        return {
          settings,
          uiLang: uiLang(), usage, todayNotesSeconds: (await usage.today()).notesSeconds,
        };
      },
    });
    sockets.set(session, ws);
    ws.on('message', (data, isBinary) => { session.onMessage(isBinary ? data : data.toString(), isBinary).catch(() => {}); });
    ws.on('close', () => { session.close(); sockets.delete(session); });
    ws.on('error', () => {});
  }

  // ---- 音声入力（ディクテーション）の接続（core/voice/dictate-session.mjs）。通話の許可（voiceAllowed）を通った接続。
  // 声は入力欄へ入れるためだけに使い、音は残さない。払い先は通話と同じ規則（この PC の画面・ペアリング済み端末・ブラウザー範囲 remote）
  // 確定した文字は、支払い先があれば LLM で整えて返す（polish。core/voice/dictate-polish.mjs）。場所と払い先は接続の人の権限で server が作る
  function connectDictate(ws, screen, polish) {
    const disconnect = () => ws.close();
    if (screen && !screen.live()) return disconnect();
    screen?.signal.addEventListener('abort', disconnect, { once: true });
    ws.once('close', () => screen?.signal.removeEventListener('abort', disconnect));
    const session = createDictateSession({
      send: (o) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(o)); },
      close: () => { try { ws.close(1000); } catch { /* 閉じていた */ } },
      log,
      now,
      clients: voiceClients,
      polish,
      hello: async () => {
        const settings = normalizeVoiceSettings((await getPrefs()).voice);
        return { settings, uiLang: uiLang() };
      },
    });
    sockets.set(session, ws);
    ws.on('message', (data, isBinary) => { session.onMessage(isBinary ? data : data.toString(), isBinary).catch(() => {}); });
    ws.on('close', () => { session.close(); sockets.delete(session); });
    ws.on('error', () => {});
  }

  // ---- 接続
  const connectCloud = createCloudVoice({ reserve });
  function connect(ws, connection) {
    const send = (o) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(o)); };
    const start = connection?.screen ? connectCloud : createVoiceSession;
    const session = start({
      send,
      sendBinary: (b) => { if (ws.readyState === ws.OPEN) ws.send(b, { binary: true }); },
      close: () => { try { ws.close(1000); } catch { /* 閉じていた */ } },
      log,
      now,
      clients: chatClients(connection?.actor),
      onTarget: () => replayFor(session),
      hello: async () => {
        const settings = normalizeVoiceSettings((await getPrefs()).voice);
        const lang = uiLang();
        return {
          settings, uiLang: lang, usage,
          phrases: {
            code: t('voice.skip.code', { lng: lang }), table: t('voice.skip.table', { lng: lang }), log: t('voice.skip.log', { lng: lang }),
            // 受け取りの一言・待ちの実況の決まった文（core/voice/wait-voice.mjs）
            wait: {
              // i18n-dynamic: voice.wait.ack.
              ack: Array.from({ length: ACK_COUNT }, (_, i) => t(`voice.wait.ack.${i + 1}`, { lng: lang })),
              // i18n-dynamic: voice.wait.tool.
              tool: Object.fromEntries([...TOOL_KINDS, 'still'].map((k) => [k, t(`voice.wait.tool.${k}`, { lng: lang })])),
            },
          },
          todayCallSeconds: (await usage.today()).callSeconds,
        };
      },
    }, connection);
    sessions.add(session);
    sockets.set(session, ws);
    ws.on('message', (data, isBinary) => { session.onMessage(isBinary ? data : data.toString(), isBinary).catch(() => {}); });
    ws.on('close', () => { session.close(); sessions.delete(session); sockets.delete(session); });
    ws.on('error', () => {});
  }

  return {
    /** server.on('upgrade') から。トークンと「この接続に通話を許すか」（この PC の画面・ペアリング済み端末・ブラウザー範囲 remote）は呼び出し側が確かめ済み */
    upgrade(req, socket, head, connection) {
      if (connection?.notes) notesWss.handleUpgrade(req, socket, head, (ws) => connectNotes(ws));
      else if (connection?.dictate) wss.handleUpgrade(req, socket, head, (ws) => connectDictate(ws, connection.screen, connection.polish));
      else if (connection?.call) wss.handleUpgrade(req, socket, head, (ws) => callVoice.connect(ws, connection));
      else wss.handleUpgrade(req, socket, head, (ws) => connect(ws, connection));
    },
    onEvent,
    /** 設定 › 通話に出す状態。 */
    retry: () => syncSettings(true),
    async status(refresh = false) {
      await pending;
      const [gpu, sttGpu] = await Promise.all([qwen?.probe({ refresh }), probeStt(refresh)]);
      const model = qwen?.status();
      const sttModel = speech?.status();
      const state = fallback ?? model;
      const supported = !!gpu?.supported;
      const activeModel = supported && settings.ttsModel === LOCAL_QWEN && state?.phase === 'ready' ? LOCAL_QWEN : DEFAULTS.ttsModel;
      const today = await usage.today();
      return {
        today: { callSeconds: Math.round(today.callSeconds) },
        active: sessions.size,
        tts: {
          supported, activeModel, phase: state?.phase ?? 'idle', preparing: !!state?.preparing,
          percent: state?.percent, reason: gpu?.reason ?? state?.reason,
          downloadBytes: model?.downloadBytes ?? 0,
          fallbackBytes: supported ? voiceClients.generate?.downloadBytes?.() ?? 0 : 0,
          // クラウドのホストの通話は声の候補と保存先が違う（画面の「声」が分ける）
          ...(cloud ? { cloud: true } : {}),
        },
        // 聞き取りの 2B（GPU のある PC だけ）。読めないあいだは標準の Nano で聞き取る（activeModel は今実際に読んでいる方）
        stt: {
          supported: !!sttGpu?.supported,
          activeModel: speech?.ready && stt2BSelected() ? LOCAL_STT_2B : DEFAULTS.sttModel,
          phase: sttModel?.phase ?? 'idle', preparing: !!sttModel?.preparing,
          percent: sttModel?.percent, reason: sttGpu?.supported === false ? sttGpu.reason : sttModel?.reason,
          downloadBytes: sttModel?.downloadBytes ?? 0,
        },
      };
    },
    async close() {
      closed = true;
      revision++;
      clearTimeout(sweepTimer);
      sweepTimer = null;
      for (const s of sockets.keys()) s.close();
      for (const s of sessions) s.close();
      callVoice.close();
      voiceprint?.close();
      await qwen?.stop();
      await localStt.close?.().catch(() => {});
      await usage.flush().catch(() => {});
      wss.close();
      notesWss.close();
    },
    /** 特徴のファイルを今すぐ整理する（テスト用） */
    sweepVoices: sweep,
    /**
     * Plus へ書く値（ブロック・ページの中身）に出てくる ref のうち、この PC にあるファイルをずっと残す（notes-voices.mjs の pin）。
     * 書く前に呼ぶ。pin できなければ投げる（書かせない: 書いた後で整理が消すと、Plus のブロックが指す特徴が無くなる）
     */
    pinVoicesIn(value) {
      let pinned = 0;
      for (const ref of voicesRefsIn(value)) if (voices.has(ref) && voices.pin(ref)) pinned++;
      return pinned;
    },
    /** テスト用 */
    get sessionCount() { return sessions.size; },
    callVoice,
  };
}
