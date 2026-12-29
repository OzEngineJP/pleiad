import { bootDesktop } from '../lib/desktop-boot.mjs';
import { settleReactViews } from '../lib/react-views.mjs';
import { parse } from 'yaml';
import { xml, plist } from '../lib/platform-xml.mjs';
import { VAD_THRESHOLD as hostThreshold } from '../../core/voice/pcm.mjs';
import { createClientRuntime } from '../../web/client-runtime.mjs';
import { startHostLoader } from '../../web/remote/browser-loader.mjs';
import { registerHooks } from 'node:module';
import { JSDOM } from 'jsdom';
import { keepProps } from '../lib/keep-props.mjs';
import { t as tr } from '../../web/i18n.mjs';
// 通話モードの画面側（web/voice/）の、DOM を持たない判定: 送信ゲート・PCM の変換・再生キュー（偽の AudioContext）・状態機械（偽の録音・接続・再生）・
// 読む場所の突き合わせの正規化・吹き出しの語の割り方・端末の権限。画面の打鍵は tests/browser/voice-call.mjs（実ブラウザー）。
import { readFileSync } from 'node:fs';
import { createSendGate, HANGOVER_MS, PREROLL_MS, VAD_THRESHOLD } from '../../web/voice/send-gate.mjs';
import { CALL_CUT, createTranscriber, DEFAULT_CUT } from '../../core/voice/stt.mjs';
import { NOTES_CUT } from '../../core/voice/notes-session.mjs';
import { downsample, floatTo16BitPcm, rms, s16leToFloat32 } from '../../web/voice/pcm.mjs';
import { createPlayer } from '../../web/voice/player.mjs';
import { createCallEngine } from '../../web/voice/engine.mjs';
import { captureErrorReason } from '../../web/voice/capture.mjs';
import { botCallEntry } from '../../web/call/conversations.mjs';
import { createChatVoiceSender } from '../../web/voice/chat-send.mjs';
import { normalizeSentence } from '../../web/voice/reading-mark.mjs';
import { tokensOf } from '../../web/voice/live-bubble.mjs';
import { createLink, BINARY_AUDIO } from '../../web/voice/link.mjs';
import { createNotices, sameConversation, STATUS_NOTES } from '../../web/voice/notices.mjs';

export const name = 'voice-ui';
export const title = '通話の画面側: 送信ゲート・PCM の変換・再生キュー・状態機械（偽の録音・接続・再生）・失敗の知らせの出し方と消える条件・読む場所の正規化・端末ごとの権限';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 2000) { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(5); } return fn(); }

// ---- 偽の AudioContext（予約された source の時刻を記録する）
class FakeContext {
  constructor() { this.currentTime = 0; this.state = 'running'; this.sampleRate = 48000; this.destination = {}; this.starts = []; this.closed = false; }
  async resume() { this.state = 'running'; }
  async close() { this.closed = true; }
  createGain() { return { gain: { value: 1, cancelScheduledValues() {}, setTargetAtTime() {}, setValueAtTime() {} }, connect() {}, disconnect() {} }; }
  createAnalyser() { return { fftSize: 0, connect() {}, disconnect() {}, getByteTimeDomainData(a) { a.fill(128); } }; }
  createBuffer(_c, n, rate) { return { n, rate, copyToChannel() {} }; }
  createBufferSource() {
    const ctx = this;
    const s = { buffer: null, onended: null, stopped: false, connect() {}, disconnect() {}, start(at, offset) { s.offset = offset; s.at = at; ctx.starts.push(s); }, stop() { s.stopped = true; } };
    return s;
  }
}
const pcm = (samples) => new Uint8Array(samples * 2);

export default async function (t) {
  {
    const sidebar = { dmBot: (at, id) => at === 'other' && id === 'dm-channel' ? {} : null };
    const bot = { botId: 'a', kind: 'thread', channelId: 'dm-channel', threadId: 'p1' };
    const calls = { entry: (at, room) => ({ at, room }) };
    const entry = botCallEntry(sidebar, calls, 'other', bot);
    t.ok('DM のスレッドの会話は、同じホストのそのスレッドの部屋を開く', entry.at === 'other' && entry.room.kind === 'thread'
      && entry.room.channelId === 'dm-channel' && entry.room.threadId === 'p1');
    t.ok('ほかの bot の会話からは始めず、bot でない会話は通常チャットの通話のまま',
      !botCallEntry(sidebar, calls, 'other', { ...bot, channelId: 'c1' }).room && !botCallEntry(sidebar, calls, 'hostownzzzzzzzzzzzzl56od73', bot).room
      && botCallEntry(sidebar, calls, 'other', undefined) === null);
    t.ok('bot の一覧が遅れても通常チャットの通話へ戻さない',
      Boolean(botCallEntry(sidebar, null, 'other', bot)));
  }
  {
    const row = { id: 'voice-chat', deletedBot: { id: 'gone', name: 'ソラ' } };
    const state = { current: row.id, sessions: [row], cwd: '', mode: 'default' };
    let sent = 0, placed = 0, claims = 0, onSettings = async () => {};
    let screen = new AbortController();
    const send = createChatVoiceSender({ state, signal: () => screen.signal, cmd: async () => { sent++; }, randomId: () => 'voice-message', freshId: () => 'fresh',
      ensureSession: async () => row.id, settingsSettled: () => onSettings(), place: () => { placed++; },
      delivery: { claim: () => { claims++; }, release() {} } });
    const denied = async (to) => { try { await send('続けて送る', to); return false; } catch { return true; } };
    t.ok('閲覧用会話へ音声を送らず、送信中の発言も描かない', await denied() && sent === 0 && claims === 0 && placed === 0);
    t.ok('通話終了後の宛先指定でも閲覧用会話には音声を送らない', await denied({ sessionId: row.id }) && sent === 0);
    delete row.deletedBot;
    onSettings = async () => { row.deletedBot = { id: 'gone', name: 'ソラ' }; };
    t.ok('音声送信の設定保存を待つ間に削除されたら送らない', await denied() && sent === 0 && claims === 0 && placed === 0);
    delete row.deletedBot;
    onSettings = async () => { screen.abort(); screen = new AbortController(); };
    t.ok('設定保存中に画面が再接続したら前の発言を送らない', await denied() && sent === 0 && claims === 0 && placed === 0);
    onSettings = async () => {};
    await send('生存会話への声');
    t.ok('生存会話の音声送信は維持する', sent === 1 && placed === 1 && claims === 1);
  }
  // ---- 送り先は発言を確定した時の会話。順番を待つ間に画面が移っても変わらず、1 回だけ送る
  {
    const a = { id: 'voice-a' }, b = { id: 'voice-b' };
    const state = { current: a.id, sessions: [a, b], busy: false, loadingSession: null };
    const calls = [], placed = [], waited = [];
    let release;
    const gate = new Promise((r) => { release = r; });
    const send = createChatVoiceSender({ state, randomId: (() => { let n = 0; return () => `m${++n}`; })(), freshId: () => null,
      cmd: async (command, args) => { calls.push({ command, args }); },
      ensureSession: async () => { throw new Error('作らない'); },
      settingsSettled: async (id) => { waited.push(id); await gate; },
      captureSettings: (id) => (state.current === id ? { backend: 'fake', worktreePending: false } : undefined),
      place: (sessionId, messageId) => { placed.push({ sessionId, messageId }); },
      delivery: { claim() {}, release() {} } });
    const sentNow = await send('A で話した', { sessionId: a.id });
    t.ok('開いている会話へは押した時の設定を添え、保存を待たない', calls.length === 1 && calls[0].args.sessionId === a.id && calls[0].args.settings?.backend === 'fake'
      && !waited.length && placed.length === 1 && sentNow.sessionId === a.id, JSON.stringify(calls));
    state.current = b.id;   // 順番を待つ間に B へ移った
    const pending = send('A で話した 2 通目', { sessionId: a.id });
    await Promise.resolve();
    release();
    await pending;
    t.ok('移った後も話していた会話（A）へ 1 回だけ送り、B の行・設定には触れない',
      calls.length === 2 && calls[1].args.sessionId === a.id && !('settings' in calls[1].args) && !('cwd' in calls[1].args)
      && waited.join() === a.id && placed.length === 1, JSON.stringify(calls[1]));
    let refused = false;
    try { await send('新しい欄で話した', { sessionId: null, fresh: true }); } catch { refused = true; }
    t.ok('新しい会話の欄で話した後に既存の会話へ移っていたら、その会話へは送らない', refused && calls.length === 2);
  }
  // ---- 送信ゲート
  {
    const gate = createSendGate();
    const f = (voiced, ms = 85) => ({ pcm: new ArrayBuffer(8), rms: voiced ? 0.2 : 0.001, ms });
    t.ok('ゲート: 静かな間は何も送らない', gate.push(f(false)).length === 0 && gate.push(f(false)).length === 0 && !gate.open());
    for (let i = 0; i < 6; i++) gate.push(f(false));
    const opened = gate.push(f(true));
    t.ok(`ゲート: 声で開き、直前の静かなフレーム（約 ${PREROLL_MS}ms）を頭に付けて送る（語頭を切らない）`, gate.open() && opened.length >= 3 && opened.length <= 5, String(opened.length));
    t.ok('ゲート: 開いている間は全部送る', gate.push(f(false)).length === 1 && gate.push(f(true)).length === 1);
    let sent = 0, frames = 0;
    while (gate.open() && frames < 100) { sent += gate.push(f(false)).length; frames++; }
    t.ok(`ゲート: 最後の声のあと ${HANGOVER_MS}ms 流してから閉じる。閉じるフレームも送る（ホストが区切りの無音を数えられる）`, !gate.open() && frames >= 10 && frames <= 12 && sent === frames, `frames=${frames} sent=${sent}`);
    gate.push(f(true)); gate.reset();
    t.ok('ゲート: reset で閉じる', !gate.open());
    t.ok(`ゲートの閾値はホストの区切りと同じ（${VAD_THRESHOLD}）`, VAD_THRESHOLD === 0.012 && hostThreshold === VAD_THRESHOLD);
    t.ok('ゲートを通る通話の区切りはハングオーバーより短く、会議メモの区切りは変えない',
      HANGOVER_MS > CALL_CUT.endSilenceMs && HANGOVER_MS > DEFAULT_CUT.endSilenceMs && NOTES_CUT.endSilenceMs === 900,
      `hangover=${HANGOVER_MS} call=${CALL_CUT.endSilenceMs} chat=${DEFAULT_CUT.endSilenceMs} notes=${NOTES_CUT.endSilenceMs}`);
  }

  {
    const events = [];
    const transcriber = createTranscriber({
      client: { model: 'fake-local', async transcribe() { return { text: '通話の確認', model: 'fake-local', tookMs: 1 }; } },
      language: 'ja', cut: CALL_CUT, emit: (e) => events.push(e),
    });
    const gate = createSendGate();
    const captureFrame = (voiced) => {
      const source = new Float32Array(4096);
      if (voiced) for (let i = 0; i < source.length; i++) source[i] = Math.sin((2 * Math.PI * 220 * i) / 48000) * 0.2;
      return { pcm: floatTo16BitPcm(downsample(source, 48000, 16000)), rms: rms(source), ms: (4096 / 48000) * 1000 };
    };
    const push = (voiced) => {
      for (const pcmBytes of gate.push(captureFrame(voiced))) transcriber.push(new Uint8Array(pcmBytes));
    };
    for (let i = 0; i < 8; i++) push(true);
    for (let i = 0; gate.open() && i < 20; i++) push(false);
    await waitFor(() => events.some((e) => e.type === 'final'));
    const final = events.find((e) => e.type === 'final');
    t.ok('ゲートを通った 48kHz・約85ms の声→無音は、通信途切れ（stall）ではなく無音で区切る',
      !gate.open() && final?.reason === 'silence', JSON.stringify(events.map((e) => `${e.type}:${e.reason ?? ''}`)));
    transcriber.close();
  }

  // ---- PCM
  {
    t.ok('RMS: 空は 0・振幅 0.5 の矩形波は 0.5', rms(new Float32Array(0)) === 0 && Math.abs(rms(new Float32Array([0.5, -0.5, 0.5, -0.5])) - 0.5) < 1e-6);
    const down = downsample(new Float32Array([1, 3, 5, 7, 9, 11]), 48000, 16000);
    t.ok('ダウンサンプル: 48k → 16k は 3 つずつの箱平均（間引きではない）', down.length === 2 && down[0] === 3 && down[1] === 9 && downsample(new Float32Array(3), 16000, 16000).length === 3);
    t.ok('ダウンサンプル: 上げる向きは誤り', (() => { try { downsample(new Float32Array(4), 16000, 48000); return false; } catch { return true; } })());
    const s16 = new Int16Array(floatTo16BitPcm(new Float32Array([0, 1, -1, 2, -2, 0.5])));
    t.ok('Float32 → s16: 範囲外は丸め、リトルエンディアン', s16[1] === 32767 && s16[2] === -32768 && s16[3] === 32767 && s16[4] === -32768 && Math.abs(s16[5] - 16383) <= 1);
    const bytes = new Uint8Array(new Int16Array([1000, -1000, 2000]).buffer);
    const a = s16leToFloat32(bytes.subarray(0, 3)), b = s16leToFloat32(bytes.subarray(3), a.carry);
    t.ok('s16 → Float32: チャンクの境で割れても、余りの 1 バイトを次へ持ち越して元に戻る', a.samples.length === 1 && a.carry !== null && b.samples.length === 2 && Math.abs(a.samples[0] - 1000 / 32768) < 1e-9 && Math.abs(b.samples[0] + 1000 / 32768) < 1e-9 && b.carry === null);
    t.ok('録音の失敗の分類: 権限・機器なし・使用中・不明（未知を権限ありにしない）', captureErrorReason({ name: 'NotAllowedError' }) === 'denied' && captureErrorReason({ name: 'NotFoundError' }) === 'no-device'
      && captureErrorReason({ name: 'NotReadableError' }) === 'busy' && captureErrorReason({ name: 'WeirdError' }) === 'unavailable' && captureErrorReason(null) === 'unavailable');
  }

  // ---- 再生キュー
  {
    const ctx = new FakeContext();
    const starts = [];
    const player = createPlayer({ context: ctx, onEvent: e => { if (e.type === 'segstart') starts.push(e.id); } });
    player.seg(1);
    player.chunk(1, pcm(2400));
    player.chunk(1, pcm(2400));
    ctx.currentTime = 0.06;
    player.pause();
    // wait: 元の開始予約（20ms）を過ぎても停止中の開始通知は出さない。
    await new Promise(resolve => setTimeout(resolve, 40));
    t.ok('一時停止で開始通知も待たせる', !starts.length);
    ctx.currentTime = 2.06;
    player.pause();
    player.chunk(1, pcm(2400));
    player.end(1);
    player.seg(2);
    player.chunk(2, pcm(1200));
    player.end(2);
    const near = (a, b) => Math.abs(a - b) < 1e-8;
    t.ok('停止中は位置を保ち、続きも次の文も予約しない',
      near(player.position().elapsed, 0.04) && player.busy() && ctx.starts.length === 2);
    player.resume();
    const [a, b, c, d] = ctx.starts.slice(2);
    t.ok('同じ音の途中から予約し直し、停止中に届いた音も文間を保って再生',
      a.buffer === ctx.starts[0].buffer && near(a.at, 2.06) && near(a.offset, 0.04)
      && near(b.at, 2.12) && b.offset === 0 && near(c.at, 2.22) && near(d.at, 2.44));
    ctx.currentTime = 2.09;
    t.ok('字幕の位置も再び進む', near(player.position().elapsed, 0.07));
    player.pause();
    player.cancel();
    player.resume();
    t.ok('停止中の取り消し後は音を戻さない', !player.busy() && ctx.starts.length === 6);
    player.close();
  }
  {
    const events = [];
    const player = createPlayer({ context: new FakeContext(), onEvent: e => events.push(e) });
    player.seg(1, { text: '…' });
    player.end(1);
    t.ok('音のない文も合成完了で一度だけ再生完了を通知する', events.filter(e => e.type === 'segend' && e.id === 1).length === 1);
  }
  {
    const ctx = new FakeContext();
    const events = [];
    const player = createPlayer({ context: ctx, onEvent: (e) => events.push(e) });
    player.seg(1, { text: '一文目' }); player.seg(2, { text: '二文目' });
    t.ok('再生: 文の受信だけでは再生位置はない', player.position() === null);
    player.chunk(2, pcm(2400));                       // 後の文の音が先に届く
    t.ok('再生: 前の文が終わるまで、後の文の音は予約しない', ctx.starts.length === 0);
    player.chunk(1, pcm(2400));
    t.ok('再生: 最初の音は currentTime + 20ms から予約する', ctx.starts.length === 1 && Math.abs(ctx.starts[0].at - 0.02) < 1e-9);
    player.chunk(1, new Uint8Array(4801).subarray(0, 4801));   // 奇数バイト（割れたサンプル）
    player.chunk(1, new Uint8Array(1));
    const firstEnd = ctx.starts[1].at;
    t.ok('再生: 同じ文の続きは背中合わせ（隙間なし）。奇数バイトは持ち越して割らない', Math.abs(firstEnd - (0.02 + 2400 / 24000)) < 1e-9);
    ctx.currentTime = 0.05;
    const pos = player.position();
    t.ok('位置: いま耳に届いている文と経過秒。音が出そろう（end）まで total は null', pos?.id === 1 && Math.abs(pos.elapsed - 0.03) < 1e-9 && pos.total === null && pos.complete === false);
    ctx.currentTime = 0;
    player.end(1);
    ctx.state = 'suspended';
    await new Promise(resolve => setTimeout(resolve, 260));
    const ended = () => events.filter(e => e.type === 'segend').length;
    t.ok('停止中は予定時刻を過ぎても再生済みにしない', !ended());
    ctx.state = 'running';
    ctx.starts[0].onended();
    ctx.starts[1].onended();
    t.ok('途中の音源では完了しない', !ended());
    ctx.starts.at(-2).onended();
    t.ok('最後の音源で一回だけ完了', ended() === 1);
    const s2 = ctx.starts.at(-1);
    const end1 = ctx.starts.slice(0, -1).reduce((m, s) => Math.max(m, s.at + s.buffer.n / 24000), 0);
    t.ok('再生: 文が終わると、待たせていた次の文を 120ms の間を置いて予約する', Math.abs(s2.at - (end1 + 0.12)) < 1e-6 && ctx.starts.filter((s) => s !== s2).every((s) => s.at < s2.at), `${s2.at} ${end1}`);
    await waitFor(() => events.some((e) => e.type === 'segstart' && e.id === 1));
    t.ok('再生: 文の音が鳴り始めたら segstart', events.some((e) => e.type === 'segstart' && e.id === 1));
    ctx.currentTime = 0.05;
    t.ok('位置: 出そろったあとは総時間が分かる（補間の分母）', player.position()?.id === 1 && player.position().complete === true && Math.abs(player.position().total - 4801 / 24000) < 1e-9);
    t.ok('再生: 鳴っている間・予約がある間は busy', player.busy() === true);
    player.end(2);
    player.cancel();
    s2.onended();
    t.ok('再生: 割り込んだ後に再生位置は残らない', player.position() === null);
    t.ok('取り消した文の ended は再生完了にしない', ended() === 1);
    await sleep(70);
    t.ok('止める: 予約済みの source を全部止め、位置も空にする（クリックを避けて音量を絞ってから）', s2.stopped && player.position() === null && events.some((e) => e.type === 'cancel'));
    t.ok('止めたあとに届いた古い文の音は捨てる', (() => { const n = ctx.starts.length; player.chunk(1, pcm(2400)); return ctx.starts.length === n; })());
    player.seg(3, {}); player.fail(3);
    t.ok('失敗した文は飛ばして次へ進む（segfail）', events.some((e) => e.type === 'segfail' && e.id === 3));
    player.close();
  }

  // ---- 状態機械（偽の録音・接続・再生）
  {
    let clock = 1000;
    const rig = { cap: null, link: null, player: null, capOpts: null, denied: null, ctxs: [] };
    const parts = {
      createCapture: (opts) => {
        rig.capOpts = opts;
        rig.cap = { onFrame: opts.onFrame, started: false, stopped: false, async start() { if (rig.denied) throw Object.assign(new Error('x'), { reason: rig.denied }); rig.cap.started = true; }, async stop() { rig.cap.stopped = true; } };
        return rig.cap;
      },
      createLink: (opts) => {
        rig.link = { sent: [], audio: [], closed: false, onJson: opts.onJson, onClose: opts.onClose, async connect() {}, send: (o) => rig.link.sent.push(o), sendAudio: (b) => rig.link.audio.push(b), close() { rig.link.closed = true; } };
        return rig.link;
      },
      createPlayer: (opts) => {
        const calls = [];
        rig.player = { calls, busyFlag: false, onEvent: opts.onEvent, seg: (id) => calls.push(['seg', id]), chunk() {}, end: (id) => calls.push(['end', id]), fail: (id) => calls.push(['fail', id]),
          cancel() { calls.push(['cancel']); rig.player.busyFlag = false; }, position: () => null, busy: () => rig.player.busyFlag, level: () => 0, close() { calls.push(['close']); } };
        return rig.player;
      },
    };
    class Ctx extends FakeContext { constructor() { super(); rig.ctxs.push(this); } }
    const engine = createCallEngine({ token: 'tok', now: () => clock, AudioContextImpl: Ctx, parts });
    const events = [];
    engine.subscribe((e) => events.push(e));
    const target = { kind: 'chat', sessionId: 's1' };
    const boot = async (opts) => {
      const started = engine.start(target, opts);
      await waitFor(() => rig.link?.sent.some((m) => m.t === 'hello'));
      rig.link.onJson({ t: 'ready', rate: 24000 });
      return started;
    };
    const frame = (voiced) => rig.cap.onFrame({ pcm: new ArrayBuffer(2730), rms: voiced ? 0.2 : 0.001, ms: 85 });
    const states = () => events.filter((e) => e.type === 'state').length;

    t.ok('状態: 始める前は off', engine.state === 'off' && engine.active === false);
    const p = engine.start(target);
    t.ok('状態: 始めると、準備ができるまで starting（まだ「聞いています」と偽らない）。AudioContext は開始の時点で作って resume 済み', engine.state === 'starting' && engine.active && rig.ctxs.length === 1 && rig.ctxs[0].state === 'running');
    await waitFor(() => rig.link?.sent.some((m) => m.t === 'hello'));
    t.ok('開始: マイクの許可の確認と接続を並行して進め、hello（見る先）を送る。録音にはエコー除去を渡さない（いつも入れる）', rig.link.sent[0].t === 'hello' && rig.link.sent[0].target.sessionId === 's1' && rig.capOpts.echoCancellation === undefined);
    t.ok('開始: ready が来るまで starting のまま・音声は送らない', engine.state === 'starting' && (frame(true), rig.link.audio.length === 0));
    rig.link.onJson({ t: 'ready', rate: 24000, bargeIn: false });
    t.ok('ready で始まる: listening・started イベント', (await p) === true && engine.state === 'listening' && events.some((e) => e.type === 'started') && engine.startedAt > 0);

    // 声
    for (let i = 0; i < 4; i++) frame(false);
    t.ok('声が無い間は音声を送らない（送信ゲート）', rig.link.audio.length === 0 && engine.state === 'listening');
    frame(true);
    t.ok('1 フレームの物音では聞き取り中にしない', engine.state === 'listening');
    frame(true);
    t.ok('声が 2 フレーム続いたら hearing。送るのはプリロールつき', engine.state === 'hearing' && rig.link.audio.length >= 4);
    t.ok('入力レベルは声で上がる（0 でない）', engine.levels().mic > 0.5);
    rig.link.onJson({ t: 'speaking', on: true });
    rig.link.onJson({ t: 'busy', on: true });
    clock += 600; frame(false);
    t.ok('声が止まって 350ms 経ち、ホストが文字を出している最中なら hold（まとめ待ち。「考え中」にはしない）', engine.state === 'hold');
    rig.link.onJson({ t: 'partial', utt: 1, text: '鍵は' });
    t.ok('途中の文字は partial として届き、組み立て中の文（hold の view）にも入る', events.some((e) => e.type === 'partial' && e.text === '鍵は') && events.filter((e) => e.type === 'hold').at(-1)?.view.partial === '鍵は');
    rig.link.onJson({ t: 'final', utt: 1, text: '鍵はどこ？', speechEndToFinalMs: 700 });
    rig.link.onJson({ t: 'busy', on: false });
    t.ok('確定: final イベント。確定が出そろっても、待ち時間（既定 1.2 秒）が過ぎるまで送らず hold のまま（末尾が「？」なので少し短い）', events.some((e) => e.type === 'final' && e.text === '鍵はどこ？') && engine.state === 'hold' && !events.some((e) => e.type === 'turn'));
    clock += 400; frame(false);
    t.ok('最後の声から待ち時間が過ぎたら、溜めた言葉を 1 通として turn で出す（hold の view は空になる）', events.filter((e) => e.type === 'turn').length === 1 && events.find((e) => e.type === 'turn').text === '鍵はどこ？' && events.filter((e) => e.type === 'hold').at(-1)?.view.text === '' && engine.state === 'listening');
    engine.noteSent(true);
    t.ok('送ったら、最初の音かターンの終わりまで thinking', engine.state === 'thinking');
    // 読み上げ
    rig.link.onJson({ t: 'seg', id: 1, text: '文です。', first: true });
    rig.player.busyFlag = true;
    rig.player.onEvent({ type: 'segstart', id: 1 });
    t.ok('最初の音が鳴ると speaking。確定 → 最初の音の時間をホストへ知らせる（遅延の計測）', engine.state === 'speaking' && rig.link.sent.some((m) => m.t === 'lat' && Number.isFinite(m.sinceFinalMs)) && events.some((e) => e.type === 'seg' && e.text === '文です。'));
    // 半二重
    const audioBefore = rig.link.audio.length;
    frame(true); frame(true);
    t.ok('半二重: 読み上げの間はマイクの音声を送らず、聞き取り中にもしない（スピーカーの音を自分の発言と取り違えない）', rig.link.audio.length === audioBefore && engine.state === 'speaking');
    rig.player.busyFlag = false;
    rig.player.onEvent({ type: 'idle' });
    clock += 150; frame(true); frame(true);
    t.ok('半二重: 鳴り終わったあとも 300ms は送らない（残響）', rig.link.audio.length === audioBefore && engine.state === 'listening');
    clock += 400; frame(true); frame(true);
    t.ok('半二重: 300ms が過ぎたらまた聞き取る', rig.link.audio.length > audioBefore && engine.state === 'hearing');

    // ミュート
    engine.setMuted(true);
    t.ok('マイクのミュート: ホストへ知らせ、音声フレームを送らない（接続・録音は止めない）', engine.muted && rig.link.sent.at(-1).t === 'mute' && rig.link.sent.at(-1).on === true && rig.cap.stopped === false);
    const a1 = rig.link.audio.length; frame(true); frame(true);
    t.ok('ミュート中は声が来ても聞き取り中にならない', rig.link.audio.length === a1 && engine.state === 'listening');
    engine.setMuted(false);
    t.ok('ミュート解除', !engine.muted && rig.link.sent.at(-1).on === false);
    // スピーカーのミュート・止める
    engine.setSpeakerMuted(true);
    t.ok('スピーカーのミュート: 再生を止め（cancel）、ホストへ知らせる', engine.speakerMuted && rig.player.calls.some((c) => c[0] === 'cancel') && rig.link.sent.at(-1).t === 'spk' && rig.link.sent.at(-1).on === true);
    engine.setSpeakerMuted(false);
    engine.halt();
    t.ok('止める: 再生を止め、ホストへ halt を送る（2 段目の割り込みも同じ口）', rig.link.sent.at(-1).t === 'halt' && rig.player.calls.filter((c) => c[0] === 'cancel').length === 2);
    // 通知・上限
    rig.link.onJson({ t: 'error', code: 'tts', fatal: false });
    t.ok('致命でないエラー（読み上げの失敗）は notice。通話は続く', events.some((e) => e.type === 'notice' && e.code === 'tts') && engine.active);
    rig.link.onJson({ t: 'turn.end', spoke: true });
    rig.link.onJson({ t: 'limit', reason: 'call' });
    t.ok('上限（limit）は notice と ended で通話を終える。録音・再生・接続を片付ける', events.some((e) => e.type === 'notice' && e.code === 'limit-call') && events.some((e) => e.type === 'ended' && e.reason === 'limit-call')
      && engine.state === 'off' && rig.cap.stopped && rig.link.closed && rig.player.calls.some((c) => c[0] === 'close') && rig.ctxs[0].closed);

    // 権限なし
    rig.denied = 'denied';
    events.length = 0;
    const denied = await engine.start(target);
    t.ok('マイクが許可されない: 始まらず（false）、denied の理由を持ち、hello は送らない。off に戻る', denied === false && engine.denied === 'denied' && engine.state === 'off' && !rig.link.sent.some((m) => m.t === 'hello'));
    rig.denied = null;
    const retry = boot();
    t.ok('もう一度試すと denied は消える（押し直せる）', engine.denied === null || (await retry) === true);
    await retry;
    // 致命のエラー（上限）
    engine.end('user');
    t.ok('終える: 録音・再生・接続を片付け、ended: user。何度呼んでも安全', engine.state === 'off' && events.some((e) => e.type === 'ended' && e.reason === 'user') && (engine.end('user'), true));
    const busy = engine.start(target);
    await waitFor(() => rig.link.sent.some(m => m.t === 'hello'));
    const from = events.length;
    rig.link.onJson({ t: 'error', fatal: true, code: 'voice-capacity' });
    rig.link.onClose({ clean: false });
    t.ok('上限の直後に切断されても理由を保ち、マイクを放す', !await busy && rig.cap.stopped && !engine.active &&
      events.slice(from).filter(e => e.type === 'notice').map(e => e.code).join() === 'voice-capacity');
    const lost = engine.start(target);
    const old = rig.link;
    old.onClose({ clean: false });
    t.ok('開始中の切断で録音と再生を止める', !await lost && rig.cap.stopped && rig.ctxs.at(-1).closed);
    const noKey = engine.start(target);
    t.ok('かけ直し中は前の通話の開始時刻を使わない', engine.startedAt === 0);
    old.onJson({ t: 'ready' });
    old.onClose({ clean: false });
    await waitFor(() => rig.link.sent.some((m) => m.t === 'hello'));
    rig.link.onJson({ t: 'error', code: 'daily-limit', fatal: true });
    t.ok('致命のエラー（上限）: 始まらず false。notice daily-limit', (await noKey) === false && events.some((e) => e.type === 'notice' && e.code === 'daily-limit') && engine.state === 'off');
    const cloud = createCallEngine({ openChatVoiceSocket: () => {}, AudioContextImpl: Ctx, parts });
    const notices = [];
    cloud.subscribe(e => { if (e.type === 'notice') notices.push(e.code); });
    const limited = cloud.start(target);
    await waitFor(() => rig.link.sent.some(m => m.t === 'hello'));
    rig.link.onJson({ t: 'error', code: 'daily-limit', fatal: true });
    t.ok('クラウドの開始時に 1 日の上限を準備失敗と区別する', !await limited && notices.join() === 'daily-limit');
    // つながりが切れた
    const again = boot();
    await again;
    rig.link.onClose({ clean: false });
    t.ok('つながりが切れたら通話を終える（自動では繋ぎ直さない）。notice link', engine.state === 'off' && events.some((e) => e.type === 'notice' && e.code === 'link'));
    // 別の会話へ移った → 始め直し
    await boot();
    const first = rig.ctxs.length;
    await boot();
    t.ok('通話中にもう一度始めると、前の通話を終えて始め直す', rig.ctxs.length === first + 1 && rig.ctxs[first - 1].closed === true);
    engine.end('user');
    t.ok('状態が変わるたびに state イベントを出す（変わらなければ出さない）', states() > 5);
  }

  // ---- 接続の下りバイナリ
  {
    const sent = [];
    const got = [];
    class FakeSocket { constructor(url) { this.url = url; this.readyState = 1; FakeSocket.last = this; } send(d) { sent.push(d); } close() { this.readyState = 3; } }
    const link = createLink({ token: 'a b', onJson: (m) => got.push(['json', m]), onAudio: (id, b) => got.push(['audio', id, b.length]), onClose: () => got.push(['close']) });
    const restore = keepProps(globalThis, ['location', 'WebSocket']);
    try {
      globalThis.location = new URL('https://host.example:8443/');
      globalThis.WebSocket = FakeSocket;
      const connecting = link.connect();
      FakeSocket.last.onopen();
      await connecting;
      t.ok('通話は同じホストの /voice-ws へ接続し、トークンを符号化', FakeSocket.last.url === 'wss://host.example:8443/voice-ws?token=a%20b');
    } finally { restore(); }
    const frame = new Uint8Array(5 + 4); frame[0] = BINARY_AUDIO; new DataView(frame.buffer).setUint32(1, 258, true);
    FakeSocket.last.onmessage({ data: frame.buffer });
    FakeSocket.last.onmessage({ data: JSON.stringify({ t: 'ready' }) });
    FakeSocket.last.onmessage({ data: '{broken' });
    FakeSocket.last.onmessage({ data: new Uint8Array([9, 0, 0, 0, 0, 1]).buffer });
    t.ok('下り: バイナリは [1][id uint32 LE][PCM]。JSON はそのまま。壊れた JSON・知らない種別は捨てる', JSON.stringify(got) === JSON.stringify([['audio', 258, 4], ['json', { t: 'ready' }]]));
    // 中継越しのブラウザー（Plus）の画面では、下りのバイナリは ArrayBuffer ではなく Uint8Array（大きな ArrayBuffer の途中を指していることがある）
    got.length = 0;
    const shared = new Uint8Array(16); shared.set([BINARY_AUDIO, 7, 0, 0, 0, 5, 6], 3);
    FakeSocket.last.onmessage({ data: shared.subarray(3, 10) });
    FakeSocket.last.onmessage({ data: JSON.stringify({ t: 'speaking', on: true }) });
    t.ok('下り: Uint8Array（中継のストリーム）も同じに読む。buffer の途中から始まっていても id と音を取り違えない', JSON.stringify(got) === JSON.stringify([['audio', 7, 2], ['json', { t: 'speaking', on: true }]]), JSON.stringify(got));
    link.send({ t: 'mute', on: true }); link.sendAudio(new ArrayBuffer(4));
    t.ok('上り: JSON の制御と音声のバイナリ', sent.length === 2 && typeof sent[0] === 'string' && sent[1] instanceof ArrayBuffer);
    FakeSocket.last.readyState = 3; link.sendAudio(new ArrayBuffer(4));
    t.ok('閉じた接続へは送らない', sent.length === 2);
  }

  // ---- 読む場所の突き合わせ・吹き出しの語
  {
    t.ok('読む場所: 句読点・空白・大小・全角半角の違いを吸収して突き合わせる', normalizeSentence('署名の鍵は、 SIGNING_KEY です。') === '署名の鍵はsigning_keyです' && normalizeSentence('ＡＢＣ　abc.') === 'abcabc');
    t.ok('吹き出し: 語に割る（日本語は語ごと・英語は空白も 1 語）。割れば連結で元に戻る', tokensOf('鍵はどこで更新する？').join('') === '鍵はどこで更新する？' && tokensOf('hello world').length >= 3 && tokensOf('').length === 0);
  }

  // ---- 失敗の知らせ（承認済み 2026-10-07）: 出し分けと消える条件。DOM は持たず、画面への口の呼ばれ方を見る
  {
    const rig = () => {
      const log = { listen: [], status: [], tts: [] };
      let bubble = false;
      const n = createNotices({
        listen: (v) => log.listen.push(v), status: (v) => log.status.push(v), ttsFail: (on) => log.tts.push(on), bubbleActive: () => bubble,
      });
      return { n, log, setBubble: (on) => { bubble = on; } };
    };
    // (a) 聞き取れなかった: 会話の末尾の行。次に話し始めたら畳み、通話を終えたら消える
    const a = rig();
    a.n.listenFailed();
    t.ok('聞き取れなかった: 1 回目は会話の末尾の行（where: row・回数 1）', a.log.listen.length === 1 && a.log.listen[0].where === 'row' && a.log.listen[0].count === 1 && a.n.listening !== null);
    a.n.speaking();
    t.ok('聞き取れなかった: 次に話し始めたら畳む（行は null で消え、続けて失敗した回数は残る）', a.log.listen.at(-1) === null && a.n.listening === null && a.n.misses === 1);
    a.n.speaking();
    t.ok('聞き取れなかった: 出ていないときに話し始めても何も呼ばない', a.log.listen.length === 2);
    a.n.listenFailed();
    t.ok('続けて 2 回目: 回数が 2 になる（畳んでいたので新しく出る）', a.log.listen.at(-1).count === 2 && a.n.misses === 2);
    a.n.listenFailed();
    t.ok('続けて 3 回目: 畳む前なら同じ行のまま回数だけが替わる（行を積まない。where=row の更新）', a.log.listen.at(-1).count === 3 && a.log.listen.at(-1).where === 'row');
    a.n.callEnded();
    t.ok('通話を終えたら、行は消え、回数は 0 に戻る（時間では消さない）', a.log.listen.at(-1) === null && a.n.listening === null && a.n.misses === 0);
    a.n.listenFailed();
    a.n.heard();
    a.n.speaking();
    a.n.listenFailed();
    t.ok('何か 1 つ聞き取れたら、続けて失敗した回数は 0 に戻る（次の失敗は 1 回目）', a.log.listen.at(-1).count === 1);
    a.n.callStarted();
    t.ok('次の通話を始めたら、聞き取れなかった行は消える', a.n.listening === null && a.n.misses === 0);

    // 別の発話の吹き出しが出ているあいだは、その吹き出しの中
    const b = rig();
    b.setBubble(true);
    b.n.listenFailed();
    t.ok('聞き取れなかった行に渡るのは場所と回数だけ（失敗の種類・本文は渡さない）',
      JSON.stringify(a.log.listen[0]) === JSON.stringify({ where: 'row', count: 1 })
      && JSON.stringify(b.log.listen[0]) === JSON.stringify({ where: 'bubble', count: 1 }));
    t.ok('吹き出しが出ているあいだに別の発話が聞き取れなかった: 吹き出しの中に出す（where: bubble。末尾に行を足さない）', b.log.listen[0].where === 'bubble');
    b.n.speaking();
    t.ok('吹き出しの中の 1 行も、次に話し始めたら消える', b.log.listen.at(-1) === null);

    // (a) 読み上げ
    const tts = rig();
    tts.n.ttsFail();
    tts.n.ttsFail();
    t.ok('読み上げられなかった: 返事の下の一行を出す（1 つの返事で何度失敗しても 1 回）', tts.log.tts.join() === 'true' && tts.n.ttsFailed);
    tts.n.turnSent();
    t.ok('読み上げの失敗: 次の発言を送ったら消える', tts.log.tts.join() === 'true,false' && !tts.n.ttsFailed);
    tts.n.ttsFail();
    tts.n.callEnded();
    t.ok('読み上げの失敗: 通話を終えても消える', tts.log.tts.join() === 'true,false,true,false');

    // (b) 通話の状態: 原因が解けたら・×・次の通話で消える。時間では消さない
    const stateCodes = ['cloud-voice-credit', 'daily-limit', 'limit-daily', 'denied', 'no-device', 'busy', 'start', 'start-timeout', 'app-update'];
    const endedCodes = ['limit-call', 'limit-idle', 'link'];
    t.ok('状態の表: 全部の code が辞書の語・設定を開く・種類・消える条件を持つ（文言は voice.note.*）', [...stateCodes, ...endedCodes].every((c) => STATUS_NOTES[c]?.key && typeof STATUS_NOTES[c].settings === 'boolean' && ['state', 'ended'].includes(STATUS_NOTES[c].tone) && Array.isArray(STATUS_NOTES[c].clears)));
    const clearedBy = (code, event) => { const x = rig(); x.n.showStatus(code, 'chat:s1'); return x.n.clear(event) && x.n.status === null; };
    t.ok('マイクが許可されていない: 許可が下りたら消える（機器の変化・設定の変化では消えない）', clearedBy('denied', 'fixed-permission') && !clearedBy('denied', 'fixed-device') && !clearedBy('denied', 'fixed-settings'));
    t.ok('マイクが見つからない: 機器の変化（devicechange）で消える', clearedBy('no-device', 'fixed-device') && !clearedBy('no-device', 'fixed-permission'));
    t.ok('1 日の上限: 設定が変わったら消える', ['daily-limit', 'limit-daily'].every((c) => clearedBy(c, 'fixed-settings')) && !clearedBy('daily-limit', 'fixed-permission') && !clearedBy('daily-limit', 'moved'));
    t.ok('マイクが使用中・始められない・スマホのアプリが古い: 解けたことは分からない（再試行・×で消える）。自動では消えない', ['busy', 'start', 'start-timeout', 'app-update'].every((c) => !clearedBy(c, 'fixed-settings') && !clearedBy(c, 'fixed-permission') && !clearedBy(c, 'fixed-device') && !clearedBy(c, 'moved')));
    t.ok('終わった理由（上限・声が聞こえず終了・つながり）: 別の会話へ移ったら消える。設定の変化・許可では消えない', endedCodes.every((c) => clearedBy(c, 'moved') && !clearedBy(c, 'fixed-settings') && !clearedBy(c, 'fixed-permission')));
    // 聞き取りのモデルの初回の取り込み（進み具合 %）。読み込みだけのときは出ない（ホストが送らない）
    const dl = rig();
    dl.n.showDownload(0); dl.n.showDownload(0); dl.n.showDownload(42);
    t.ok('取り込み: 進み具合（%）が変わるたびに同じ一行を更新する（同じ % の二重呼びは無視）', dl.log.status.length === 2 && dl.log.status[0].key === 'sttDownloading' && dl.log.status[0].params.percent === 0 && dl.log.status.at(-1).params.percent === 42 && dl.log.status.at(-1).tone === 'state');
    dl.n.clearIf(['stt-downloading', 'stt-unavailable']);
    t.ok('取り込み: 取り込みが終わったら（ready）一行が消える', dl.log.status.at(-1) === null && dl.n.status === null);
    dl.n.showDownload(25, 'tts-downloading');
    t.ok('読み上げの取り込みにも進み具合を出す', dl.n.status.key === 'ttsDownloading' && dl.n.status.params.percent === 25);
    dl.n.clearIf(['tts-downloading']);
    const closed = rig();
    closed.n.showDownload(10); closed.n.clear('close'); closed.n.showDownload(11); closed.n.showDownload(12);
    t.ok('取り込み: × で閉じたら、進み具合が進んでも出し直さない', closed.log.status.length === 2 && closed.log.status.at(-1) === null);
    closed.n.callStarted(); closed.n.showDownload(20);
    t.ok('取り込み: 次の通話を始めたら、また出る', closed.log.status.at(-1)?.params.percent === 20);
    t.ok('取り込み: 設定の変化・許可・会話の移動では消えない（取り込みの終わり・×・次の通話だけ）', ['fixed-settings', 'fixed-permission', 'fixed-device', 'moved'].every((e) => { const x = rig(); x.n.showDownload(5); return !x.n.clear(e) && x.n.status !== null; }));
    t.ok('どの知らせも ×（close）と次の通話（start）で消える', [...stateCodes, ...endedCodes].every((c) => clearedBy(c, 'close') && clearedBy(c, 'start')));
    const w = rig();
    w.n.showStatus('link', 'chat:s1');
    t.ok('終わった理由は、見ていた会話を基準に持つ（通話が終わったあとも見張る）。状態は基準を持たない', w.n.anchor === 'chat:s1' && (w.n.showStatus('daily-limit', 'chat:s1'), w.n.anchor === null));
    w.n.showStatus('link', 'chat:s1');
    t.ok('同じ会話を見ている間は消えない', w.n.watch('chat:s1') === false && w.n.status !== null);
    t.ok('別の会話へ移ったら消える', w.n.watch('chat:s2') === true && w.n.status === null && w.log.status.at(-1) === null && w.n.anchor === null);
    const fresh = rig();
    fresh.n.showStatus('limit-call', 'chat:');
    t.ok('新しい会話の id が決まっただけ（chat: → chat:<id>）は別の会話に移ったことにしない', fresh.n.watch('chat:abc') === false && sameConversation('chat:', 'chat:abc') && !sameConversation('chat:abc', 'chat:') && !sameConversation('chat:a', 'thread:c:t'));
    const th = rig();
    th.n.showStatus('link', 'thread:c1:t1');
    t.ok('スレッドから出た・別のスレッドへ移ったら消える（見ているスレッドが無い = 空の識別子も別）', th.n.watch('thread:c1:t1') === false && th.n.watch('') === true);
    t.ok('通話の状態の一行を出す・消すは、画面の口へ 1 回ずつ（同じ出来事で繰り返し呼ばない）', (() => { const x = rig(); x.n.showStatus('link', 'chat:1'); x.n.clear('close'); x.n.clear('close'); return x.log.status.length === 2 && x.log.status[0].key === 'link' && x.log.status[1] === null; })());
    t.ok('次の通話を始めたら、通話の状態の一行も消える', (() => { const x = rig(); x.n.showStatus('daily-limit'); x.n.callStarted(); return x.n.status === null; })());
    t.ok('通話を終えても、通話の状態の一行は残る（終わった理由を読めるように）', (() => { const x = rig(); x.n.showStatus('link', 'chat:1'); x.n.callEnded(); return x.n.status?.code === 'link'; })());
  }

  // 会話のボタン・スレッドでの非表示と実際の通話は tests/browser/voice-call.mjs と remote-voice.mjs。
  // クラウドの通話は画面の接続に従う（plus-browser-access）。
  const runtime = createClientRuntime({ isConnected: () => true });
  for (const voice of [1, 0, undefined]) {
    runtime.receiveVoice({ voice });
    t.ok('端末ではホストが対応するときだけ通話できる', runtime.voice === (voice === 1));
  }
  await testCallScreen(t);
  {
    const main = await bootDesktop();
    const ask = (mediaTypes, isMainFrame = true, requestingUrl = main.loads[0], permission = 'media') =>
      new Promise(resolve => main.requestPermission(main.window.webContents, permission, resolve, { mediaTypes, isMainFrame, requestingUrl }));
    for (const types of [['audio'], ['video'], ['audio', 'video']]) {
      t.ok('本体の入力を許可', await ask(types));
      t.ok('別フレーム・別サイトは拒否', !(await ask(types, false)) && !(await ask(types, true, 'https://other.example')));
    }
    t.ok('画面取得と無関係な権限を拒否', !(await ask([])) && !(await ask(['audio', 'screen'])) && !(await ask(['audio'], true, undefined, 'location')));
    const { mac } = parse(read('electron-builder.yml'));
    t.ok('macOS の録音設定', !!mac.extendInfo.NSMicrophoneUsageDescription && mac.entitlements === 'build/entitlements.mac.plist'
      && ['device.audio-input', 'cs.allow-jit'].every(key => plist(read(mac.entitlements), 'com.apple.security.' + key) === true));
    const manifest = xml(read('mobile/android/app/src/main/AndroidManifest.xml'));
    const permissions = [...manifest.querySelectorAll('uses-permission')].map(el => el.getAttribute('android:name'));
    for (const name of ['RECORD_AUDIO', 'CAMERA', 'MODIFY_AUDIO_SETTINGS']) {
      t.ok('Android の権限 ' + name, permissions.includes('android.permission.' + name));
    }
    // Electron のリモートの窓は desktop-remote のセッションで照合する。
    const kt = read('mobile/android/app/src/main/kotlin/dev/pleiad/app/HostActivity.kt');
    // スマホのアプリには手元の画面が無いので、チャンネルの通話のカメラもリモートの画面で許す（画面共有は出ない）
    t.ok('Android（スマホのアプリ）: WebView の要求は、自分のプロキシの origin の音声・映像の入力（RESOURCE_AUDIO_CAPTURE・RESOURCE_VIDEO_CAPTURE）だけに応え、先に RECORD_AUDIO・CAMERA のうち無いものを尋ねる',
      /override fun onPermissionRequest\(request: PermissionRequest\)/.test(kt)
      && /CAPTURE_RESOURCES = setOf\(PermissionRequest\.RESOURCE_AUDIO_CAPTURE, PermissionRequest\.RESOURCE_VIDEO_CAPTURE\)/.test(kt)
      && /request\.resources\.all \{ it in CAPTURE_RESOURCES \}/.test(kt) && /if \(!own \|\| !captureOnly\) return request\.deny\(\)/.test(kt)
      && /RESOURCE_VIDEO_CAPTURE\) Manifest\.permission\.CAMERA else Manifest\.permission\.RECORD_AUDIO/.test(kt)
      && /askMediaPermission\.launch\(missing\)/.test(kt) && /RequestMultiplePermissions\(\)/.test(kt)
      && /if \(missingMediaPermissions\(req\.resources\)\.isEmpty\(\)\) req\.grant\(req\.resources\) else req\.deny\(\)/.test(kt));
    // チャンネルの通話の相手の声は、参加のタップの後に届く MediaStream を <audio autoplay> で鳴らす。手の操作を求める設定では
    // Chromium が止めたままにする（2026-12 にエミュレーターで確かめた）
    t.ok('Android（スマホのアプリ）: 再生に手の操作を求めない（チャンネルの通話の相手の声が鳴る）',
      /mediaPlaybackRequiresUserGesture = false/.test(kt) && !/mediaPlaybackRequiresUserGesture = true/.test(kt));
    const swift = read('mobile/ios/App/App/HostViewController.swift');
    const plists = ['mobile/ios/App/App/Info.plist', 'mobile/ios/App/App/en.lproj/InfoPlist.strings', 'mobile/ios/App/App/ja.lproj/InfoPlist.strings'].map(read);
    t.ok('iOS（スマホのアプリ）: マイク・カメラを、メインフレームの自分のプロキシの origin だけに許可し、利用目的の文言（マイク・カメラ。英・日）を持つ',
      /requestMediaCapturePermissionFor origin: WKSecurityOrigin/.test(swift)
      && /captureTypes: \[WKMediaCaptureType\] = \[\.microphone, \.camera, \.cameraAndMicrophone\]/.test(swift)
      && /own && frame\.isMainFrame && Self\.captureTypes\.contains\(type\) \? \.grant : \.deny/.test(swift)
      && ['NSMicrophoneUsageDescription', 'NSCameraUsageDescription'].every(key => plist(plists[0], key) && plists.slice(1).every(p => p.includes(key)))
      && /channel call/.test(plists[0]) && /channel call/.test(plists[1]) && /チャンネルの通話/.test(plists[2]));
  }
}

async function testCallScreen(t) {
  const hooks = registerHooks({
    resolve(id, context, next) {
      if (id === '../generated/react.mjs' && context.parentURL === new URL('../../web/voice/index.mjs', import.meta.url).href) {
        return next(new URL('../lib/voice-controls.mjs', import.meta.url).href, context);
      }
      return next(id, context);
    },
  });
  const { setupVoice } = await import('../../web/voice/index.mjs').finally(() => hooks.deregister());
  const { window } = new JSDOM('<main><header></header><section></section><footer></footer><iframe></iframe></main>', { url: 'https://host.example/' });
  const { document, MutationObserver, location } = window;
  let reduced = false;
  const frames = [];
  const globals = {
    window, document, location, MutationObserver, AudioContext: class {}, AudioWorkletNode: class {},
    addEventListener: window.addEventListener.bind(window), removeEventListener: window.removeEventListener.bind(window),
    navigator: { userAgent: window.navigator.userAgent, mediaDevices: { getUserMedia() {} }, serviceWorker: new window.EventTarget() },
    requestAnimationFrame: fn => frames.push(fn), cancelAnimationFrame() {}, matchMedia: () => ({ matches: reduced }),
  };
  const restore = keepProps(globalThis, Object.keys(globals));
  let slot;
  try {
    for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true });
    window.parent = { postMessage() {} };
    const find = selector => document.querySelector(selector);
    const view = find('iframe');
    startHostLoader({ shellOrigin: 'https://shell.example', view });
    t.ok('Plus の内側の画面にマイクだけを委ねる', view.allow === 'microphone');

    const style = document.createElement('style');
    style.textContent = read('web/tokens.css') + read('web/voice.css');
    document.head.append(style);
    const css = selector => window.getComputedStyle(find(selector));
    const log = find('section'), row = find('footer');
    let emit;
    const engine = {
      subscribe(fn) { emit = fn; },
      levels: () => ({ mic: 0, out: 0 }),
      position: () => null,
      start() { this.active = true; this.state = 'starting'; this.startedAt = 0; emit({ type: 'state' }); return true; },
      end() { this.active = false; this.state = 'off'; emit({ type: 'ended' }); },
    };
    let supported = false;
    let sessionId = 'one';
    const sent = [];
    const send = (text, target, origin) => { sent.push([origin?.hostId, target.sessionId, text]); };
    const remote = { hostId: 'other', openChatVoiceSocket() {} };
    let source = { hostId: 'own' };
    const ui = setupVoice({ engine, now: () => 125000, passesVoice: () => supported, invoke: async () => ({}) });
    slot = ui.mount({
      id: 'chat', main: find('main'), header: find('header'), log, overlay: log,
      voice: () => source,
      composer: { root: row, row, before: null, below: row },
      send, sendTo: (target, text, origin) => send(text, target, origin),
      target: () => ({ kind: 'chat', sessionId }), replyScope: () => log, follow() {},
      tail: {
        rows: log, place: el => log.append(el), markHost: () => null,
        createRow() {
          const el = document.createElement('div'), body = document.createElement('div');
          el.append(body);
          return { el, body };
        },
      },
    });
    slot.menuItem().onClick();
    t.ok('古いアプリでは録音を始めずに更新を案内', !engine.active && find('.vc-note.show').textContent.includes(tr('voice.note.appUpdate')));
    supported = true;
    slot.menuItem().onClick();
    await Promise.resolve();
    t.ok('次の通話で案内を消す', !find('.vc-note.show'));
    t.ok('接続中は 0:00', slot.menuItem().label.endsWith('0:00'));
    engine.startedAt = 1000;
    emit({ type: 'started' });
    t.ok('接続後は開始時刻からの経過時間', slot.menuItem().label.endsWith('2:04'));
    const notice = code => emit({ type: 'notice', code });
    notice('daily-limit');
    const close = find('.vc-note.show .vc-nx');
    t.ok('閉じるボタンの名前とツールチップ', close.title === tr('voice.note.close') && close.getAttribute('aria-label') === close.title);
    t.ok('通知を開くときは 180ms で表示', css('.vc-notew').gridTemplateRows === '1fr' && css('.vc-note').transition.includes('opacity 180ms'));
    ui.refresh({ changed: true });
    t.ok('通話の設定変更で上限の案内を畳む', !find('.vc-note.show') && css('.vc-notew').gridTemplateRows === '0fr');
    const duration = css(':root').getPropertyValue('--dur').trim();
    const timing = value => value.replace('var(--dur)', duration);
    t.ok('通知は 240ms で畳む', timing(css('.vc-notew').transition).includes('grid-template-rows 240ms'));
    notice('stt');
    for (const draw of frames.splice(0)) draw(window.performance.now());
    t.ok('初回の聞き取り失敗は次の描画で文言を出す', find('.vc-ghost').textContent.includes(tr('voice.note.stt')));
    t.ok('聞き取り失敗の行は 240ms で現れる', timing(css('.vc-ghost').animation).includes('240ms'));
    engine.state = 'hearing';
    emit({ type: 'state' });
    t.ok('次の発話で 240ms かけて畳む', timing(css('.vc-ghost').transition).includes('height 240ms'));
    // jsdom はメディア特性を評価しないので、動きを減らす設定に該当する規則を適用する。
    reduced = true;
    const overrides = document.createElement('style');
    for (const rule of style.sheet.cssRules) {
      if (rule.media?.mediaText.replaceAll(' ', '') === '(prefers-reduced-motion:reduce)') {
        for (const child of rule.cssRules) overrides.textContent += child.cssText;
      }
    }
    document.head.append(overrides);
    emit({ type: 'final' });
    notice('stt');
    const failure = log.lastElementChild;
    notice('daily-limit');
    t.ok('動きを減らすと通知は瞬時に切り替わる', css('.vc-notew').transition === 'none' && css('.vc-note').transition === 'none'
      && css('.vc-ghost.out').transition === 'none' && !failure.classList.contains('in'));
    find('.vc-note.show .vc-nx').click();
    t.ok('閉じるボタンで通知を消す', !find('.vc-note.show'));
    engine.end();
    t.ok('動きを減らすと終了時に聞き取り失敗の行をすぐ外す', failure.classList.contains('vc-ghost') && !failure.isConnected);
    source = remote;
    const off = ui.onStart(() => { source = null; });
    slot.menuItem().onClick();
    await Promise.resolve();
    t.ok('開始直前に別の PC との接続が切れても手元で通話を始めない', !engine.active);
    off();
    source = remote;
    let socket;
    const start = engine.start.bind(engine);
    engine.start = (target, open) => { socket = open; return start(); };
    slot.menuItem().onClick();
    await Promise.resolve();
    t.ok('別の PC の会話ではその PC の音声接続で通話を始める', socket === remote.openChatVoiceSocket);
    engine.end();
    const own = { hostId: 'own' };
    engine.noteSent = engine.noteHanded = () => {};
    let held;
    engine.cancelTurn = () => { held = ''; };
    engine.end = () => {
      if (held) emit({ type: 'turn', text: held, ended: true });
      engine.active = false;
      emit({ type: 'ended' });
    };
    for (const [from, to] of [[own, remote], [remote, own], [own, own]]) {
      sent.length = 0;
      source = from;
      sessionId = 'one';
      slot.menuItem().onClick();
      await Promise.resolve();
      emit({ type: 'turn', text: 'queued' });
      held = 'held';
      source = to;
      sessionId = 'two';
      ui.sync();
      await new Promise(resolve => setImmediate(resolve));
      t.ok(from.hostId + ' → ' + to.hostId + ' で順番待ちとまとめ待ちが元の会話に一度ずつ届く',
        !engine.active && JSON.stringify(sent) === JSON.stringify(['queued', 'held'].map(text => [from.hostId, 'one', text])), JSON.stringify(sent));
    }
  } finally {
    slot?.destroy();
    await settleReactViews();
    window.close();
    restore();
  }
}
