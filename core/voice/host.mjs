// 通話モードのホスト側の口（core/server.mjs が 1 つ作る）。docs/specs/web.md「構成」。
//
//   upgrade(req, socket, head)  /voice-ws への接続（トークンは呼び出し側が確かめ済み）。?mode=notes はノートテイカー（notes-session.mjs。払う先は個人）。
//                               ?mode=call はチャンネルの通話の声（call-voice.mjs。書き起こしと bot の声。払う先はチャンネルの作業場所）。音声はバイナリ、制御は JSON。/ws とは別の口（音声の高頻度のバイナリを、
//                               大きなイベントの JSON と同じ口に混ぜない）。受ける接続は呼び出し側（core/server.mjs の voiceAllowed）が決める。鍵はこのホストが持ったまま
//   onEvent(event)              server.mjs の emitGlobal から全部の出来事を受け、通話が見ている会話（chat = 会話の id、チャンネルの通話 = その書き起こしのスレッドの bot の会話）の
//                               text.delta・text.end・tool.start・userMessage・turnEnd だけを通話へ渡す（tool.start は名前だけ。引数・コマンド・ファイル名は通話へ渡さない。待ちの実況の種類を決めるため）。まだ見ていない会話の直近 3 秒は覚えておき、見始めたら渡す
//                               （新しい会話は最初のターンで id が決まるため、見る先の更新が数 ms 遅れても最初の文を落とさない）
//   status() / checkKey / keysChanged   設定 › 通話。使う送り先は設定 › API キー（core/api-keys.mjs）で選んだもの（endpoint が返す { kind, baseUrl, authorization }。仮想のキー plus は送るたびに ID トークンを取る）で、画面へも返さない
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { createVoiceSession } from './session.mjs';
import { createNotesSession } from './notes-session.mjs';
import { createCallVoice } from './call-voice.mjs';
import { createVoiceprint } from './voiceprint.mjs';
import { createLocalStt } from './stt-local.mjs';
import { STT_MODEL } from './stt-model.mjs';
import { createVoicesStore, voicesRefsIn } from './notes-voices.mjs';
import { createVoiceUsage } from './usage.mjs';
import { normalizeVoiceSettings } from './settings.mjs';
import { ACK_COUNT, TOOL_KINDS } from './wait-voice.mjs';
import { redactKey, voiceBaseUrl } from './openrouter.mjs';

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
 * @param {(target?: object|null, workspace?: () => Promise<string|null>) => Promise<object|null>} d.endpoint  通話に使う送り先（設定 › API キーで選んだもの。
 *   「使わない」・条件を満たさなければ null で、何も送らない）。target は見ている先、workspace は接続の作業場所（core/voice/billing.mjs）
 * @param {() => Promise<object|null>} [d.keyStorage]  キーの置き場の暗号化の状態（画面の注意の材料）
 * @param {() => Promise<object>} d.getPrefs
 * @param {() => string} d.uiLang
 * @param {(key: string, params?: object) => string} d.t
 * @param {(sessionId: string) => Promise<{ channelId: string, threadId: string }|null>} d.resolveThread  bot の会話が属するスレッド（チャンネルの通話の書き起こしのスレッドの bot の声）
 * @param {{ get: (channelId: string) => object|null }} [d.callRooms]  チャンネルの通話の部屋（core/call/room.mjs。?mode=call の接続が席を確かめる）
 * @param {() => Promise<{ id: string, name: string }[]>} [d.listBots]  ホストの bot の一覧（オーナーの権限）。チャンネルの通話で、話した文の bot の名前に @ を付ける
 * @param {(line: string, fields?: object) => void} [d.log]
 * @param {() => Promise<((item: { ref: string, owner: object|null }) => Promise<boolean|null>|boolean|null)|null>} [d.voicesReferenced]
 *   整理の前に 1 回呼ぶ。声の特徴のファイルがまだブロックに指されているかを答える関数を返す（true・false・分からなければ null）
 */
export function createVoiceHost({ dataDir, endpoint, keyStorage = async () => null, getPrefs, uiLang, t, resolveThread, callRooms = { get: () => null }, listBots = async () => [], onCallEnded = null, log = () => {}, fetch: fetchImpl, now = Date.now, env = process.env, voicesReferenced = null, clients = {} }) {
  const usage = createVoiceUsage({ file: path.join(dataDir, 'voice-usage.json'), now });
  const sessions = new Set();
  const sockets = new Map();  // 通話・ノートテイカー・チャンネルの通話の声 -> その接続（キーが変わったとき、通話の後始末だけでなく接続も閉じるため）
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
  // ノートテイカーは要約の材料（文字起こしの全文。3 時間で数百 KB）を 1 通で送るので、上限を大きくした別の口
  const notesWss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });
  // ノートテイカーの話者を分ける部品（声の特徴を PC の中で取る）と、特徴の置き場所。接続どうしで分け合う。
  // PLEIAD_VOICE_MODEL=off はモデルを取りに行かない（テスト。分ける部品は使えない扱いになる）
  const voiceprint = env.PLEIAD_VOICE_MODEL === 'off' ? null : createVoiceprint({ dir: path.join(dataDir, 'voice-models'), log, now });
  // 聞き取りは PC の中の 1 つの Nano を分け合う。通話・チャンネルの通話・ノートテイカーの 2 本が重なっても、推論はこの中で直列
  // PLEIAD_STT_RUNNER は試験用: モデルを取らず、決まった文字を返す子（tests/lib/fake-stt-runner.mjs）で読む
  const localStt = clients.stt ?? createLocalStt({ dir: path.join(dataDir, 'voice-models'), fetch: fetchImpl, log, now,
    ...(env.PLEIAD_STT_RUNNER ? { runner: env.PLEIAD_STT_RUNNER, model: { ...STT_MODEL, files: [] } } : {}) });
  const voiceClients = { ...clients, stt: clients.stt ?? localStt };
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

  // 送り先は呼ぶたびに引き直す（覚えると、読めなかった一回や会話の移った先が残る）。呼ぶのは通話の開始・見る先の変更・キーの変更・設定の状態だけ。
  // workspace は、その接続で新しい会話を作ると入る作業場所（会話がまだ無い通話の払い先）
  const getEndpoint = async (target = null, workspace = undefined) => await endpoint(target, workspace).catch(() => null) ?? null;
  // 比べる印: OpenRouter はキーの値、plus は kind・uid・ワークスペース（ID トークンや券の更新では切らない）
  const identityOf = (ep) => !ep ? null : ep.kind === 'plus' ? `plus:${ep.uid ?? ''}:${ep.unavailable ? 'unavailable' : `tenant=${ep.tenantId ?? ''}`}` : `openrouter:${ep.key ?? ''}`;
  const configOf = (ep) => ep ? { baseUrl: ep.baseUrl, kind: ep.kind ?? 'openrouter', authorization: ep.authorization, apiKey: ep.key ?? null,
    headers: ep.headers, creditBlocked: ep.creditBlocked, credit: ep.credit, noteCredit: ep.noteCredit, refreshAccount: ep.refreshAccount, fetch: fetchImpl } : null;

  // チャンネルの通話の声（core/voice/call-voice.mjs）。部屋ごとに書き起こしのスレッドと bot の声を持つ
  const callVoice = createCallVoice({
    rooms: callRooms, getEndpoint, identityOf, configOf, getPrefs, uiLang, usage, sockets, listBots, log, now, clients: voiceClients, onEnded: onCallEnded,
    phrases: (lng) => ({
      code: t('voice.skip.code', { lng }), table: t('voice.skip.table', { lng }), log: t('voice.skip.log', { lng }),
      shareOn: t('voice.call.shareOn', { lng }), shareOff: t('voice.call.shareOff', { lng }),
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
  const listeners = () => [...sessions, ...callVoice.watchers()];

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
      send: (o) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(o)); },
      close: () => { try { ws.close(1000); } catch { /* 閉じていた */ } },
      log,
      now,
      clients: voiceClients,
      voiceprint,
      voices,
      hello: async () => {
        const settings = normalizeVoiceSettings((await getPrefs()).voice);
        const ep = await getEndpoint(null, undefined);
        session.endpointIdentity = identityOf(ep);
        const exhausted = ep?.kind === 'plus' && ep.creditBlocked?.();
        return {
          settings, config: exhausted ? null : configOf(ep),
          ...(exhausted ? { startError: { code: 'credit_exhausted', resetAt: ep.credit?.().resetAt ?? null } } : {}),
          uiLang: uiLang(), usage, todayNotesSeconds: (await usage.today()).notesSeconds,
        };
      },
    });
    sockets.set(session, ws);
    ws.on('message', (data, isBinary) => { session.onMessage(isBinary ? data : data.toString(), isBinary).catch(() => {}); });
    ws.on('close', () => { session.close(); sockets.delete(session); });
    ws.on('error', () => {});
  }

  // ---- 接続
  function connect(ws, { workspace } = {}) {
    const send = (o) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(o)); };
    const session = createVoiceSession({
      send,
      sendBinary: (b) => { if (ws.readyState === ws.OPEN) ws.send(b, { binary: true }); },
      close: () => { try { ws.close(1000); } catch { /* 閉じていた */ } },
      log,
      now,
      clients: voiceClients,
      onTarget: (target) => {
        replayFor(session);
        // 見ている先が変わって払うワークスペースが変わるときは、古い口で送り続けずに通話を終える
        void getEndpoint(target, workspace).then((ep) => {
          if (!session.active || identityOf(ep) === session.endpointIdentity) return;
          const code = ep ? 'key-changed' : 'no-key';
          try { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ t: 'error', code, fatal: true })); ws.close(1000); } catch { /* 閉じていた */ }
          session.close();
        });
      },
      hello: async (target) => {
        const settings = normalizeVoiceSettings((await getPrefs()).voice);
        const ep = await getEndpoint(target, workspace);
        session.endpointIdentity = identityOf(ep);
        const lang = uiLang();
        // 中継の credit_exhausted を覚えている間は始めない（上流へ送らずに断る）
        const exhausted = ep?.kind === 'plus' && ep.creditBlocked?.();
        return {
          settings, config: exhausted ? null : configOf(ep),
          ...(exhausted ? { startError: { code: 'credit_exhausted', resetAt: ep.credit?.().resetAt ?? null } } : {}),
          uiLang: lang, usage,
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
    });
    session.connectionWorkspace = workspace;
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
      else if (connection?.call) wss.handleUpgrade(req, socket, head, (ws) => callVoice.connect(ws, connection));
      else wss.handleUpgrade(req, socket, head, (ws) => connect(ws, connection));
    },
    onEvent,
    /** チャンネルの通話の部屋の出来事（core/call/room.mjs の onChange）。出た人の声の接続を閉じ、部屋の終わりでスレッドを区切る */
    onCallRoomChange: (change) => callVoice.onRoomChange(change),
    /** 設定 › 通話に出す状態。キーそのものは返さない */
    async status() {
      const [hasKey, storage, today] = await Promise.all([getEndpoint().then(Boolean), keyStorage().catch(() => null), usage.today()]);
      return {
        hasKey,
        storage: storage ? { encrypted: storage.encrypted, backend: storage.backend, ...(storage.reason ? { reason: storage.reason } : {}) } : null,
        today: { callSeconds: Math.round(today.callSeconds), ttsChars: today.ttsChars },
        active: sessions.size,
      };
    },
    /**
     * 使うキーが変わった（差し替え・選び直し・削除）。覚えたキーを捨て、通話中のキーと違えば通話を切る
     * （切らないと、消した・差し替える前のキーで送り続ける。次の通話は新しいキーで始まる）
     */
    async keysChanged() {
      for (const [s, ws] of [...sockets]) {
        if (!s.active) continue;
        const next = identityOf(await getEndpoint(s.target, s.connectionWorkspace));
        if (next === s.endpointIdentity) continue;
        // 通話の後始末（session.close）だけでは接続が残るので、画面へ終わりの理由（fatal）を送って接続も閉じる
        // hello 前の接続はまだキーを選んでいないので切らない
        const code = next ? 'key-changed' : 'no-key';
        try { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ t: 'error', code, fatal: true })); ws.close(1000); } catch { /* 閉じていた */ }
        s.close();
      }
    },
    /** キーが通るか（OpenRouter の GET /key）。'ok' | 'invalid' | 'unreachable' | 'nokey'。本文・キーは返さない。plus では呼ばず、セッションの状態から答える */
    async checkKey() {
      const ep = await getEndpoint();
      if (!ep) return 'nokey';
      if (ep.kind === 'plus') return 'ok';
      const apiKey = ep.key;
      try {
        const res = await (fetchImpl ?? fetch)(`${voiceBaseUrl(env)}/key`, { headers: { Authorization: `Bearer ${apiKey}`, 'X-Title': 'Pleiad' }, signal: AbortSignal.timeout(5000) });
        await res.body?.cancel().catch(() => {});
        return res.ok ? 'ok' : res.status === 401 || res.status === 403 ? 'invalid' : 'unreachable';
      } catch (e) { log('voice.check_failed', { error: redactKey(String(e?.message ?? e), apiKey).slice(0, 120) }); return 'unreachable'; }
    },
    usage,
    async close() {
      clearTimeout(sweepTimer);
      sweepTimer = null;
      for (const s of sockets.keys()) s.close();
      for (const s of sessions) s.close();
      callVoice.close();
      voiceprint?.close();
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
