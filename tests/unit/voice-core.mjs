// 通話モードの中核（core/voice/）の純粋な部分: PCM の道具・ローカル聞き取りの読み直し・設定の検査・使用量の台帳。
import { browserAccess, browserChatVisible, browserCommandTarget, forwardBrowserScope, takeBrowserScope } from '../../core/remote/browser-workspace.mjs';
import { cloudChatAllowed, notesAllowed, voiceAllowed } from '../../core/voice/access.mjs';
import { CLOUD_MODELS, CLOUD_VOICE_MARKER, CLOUD_VOICE_VERSION, cloudVoiceReady } from '../../core/voice/cloud-models.mjs';
import { ensureModelFiles } from '../../core/voice/model-download.mjs';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEvenChunker, createLeadingSilenceTrimmer, durationMsOfS16, rmsOfS16, wavFromS16 } from '../../core/voice/pcm.mjs';
import { CALL_CUT, createTranscriber, meaningful } from '../../core/voice/stt.mjs';
import { DEFAULTS, languageOf, normalizeVoiceSettings, VoiceSettingsError } from '../../core/voice/settings.mjs';
import { createVoiceUsage, KEEP_DAYS } from '../../core/voice/usage.mjs';
import { toneFrame } from '../lib/fake-openrouter.mjs';

export const name = 'voice-core';
export const title = '通話モードの中核: PCM・WAV・ローカル聞き取りの読み直しと確定・設定の検査・使用量の台帳';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(fn, ms = 3000) { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(5); } return fn(); }
const feed = (stt, voiced, count) => { for (let i = 0; i < count; i++) stt.push(toneFrame(voiced)); };

export default async function (t) {
  const runtime = { uid: 'self', tenantId: 'org', generation: 2 };
  const scope = { deviceKind: 'browser', workspaceKind: 'organization', workspaceRole: 'admin',
    tenantId: 'org', uid: 'self', hostKind: 'cloud', cloudGeneration: 2 };
  const ready = () => true;
  t.ok('組織のチャット通話は未準備・審査中・PC では無効', !cloudChatAllowed(scope, runtime, false) &&
    !cloudChatAllowed(scope, runtime, true, ready) && !cloudChatAllowed(scope, null, false, ready));
  for (const diff of [{ owner: false }, { uid: 'other' }, { tenantId: 'other' }, { hostKind: 'pc' },
    { cloudGeneration: 1 }, { workspaceRole: undefined }, { workspaceKind: 'personal' }]) {
    t.ok('署名情報の対象外を拒否 ' + Object.keys(diff)[0], !cloudChatAllowed({ ...scope, ...diff }, runtime, false, ready));
  }
  for (const workspaceRole of ['owner', 'admin', 'member']) {
    const who = { ...scope, workspaceRole };
    const browserLevel = browserAccess(who, { cloudTenantId: 'org' });
    t.ok(workspaceRole + ' のチャットだけを追加し、通話とノートテイカーの許可を維持',
      cloudChatAllowed(who, runtime, false, ready) && !notesAllowed({ browserLevel }) &&
      voiceAllowed({ browserLevel }) === (workspaceRole !== 'member') &&
      (workspaceRole !== 'member' || browserCommandTarget('invoke', { op: 'settings.set' }, browserLevel) === undefined));
  }
  const first = forwardBrowserScope(scope, '/ws'), second = forwardBrowserScope(scope, '/voice-ws');
  t.ok('画面の識別子を音声には転用できず、使用済みも拒否', !takeBrowserScope(first.handle, '/voice-ws') &&
    !takeBrowserScope(first.handle, '/ws') && takeBrowserScope(second.handle, '/voice-ws') === scope &&
    !takeBrowserScope(second.handle, '/voice-ws'));
  const meta = { bot: { channelId: 'ch', threadId: 'root' } };
  for (const kind of ['channel', 'direct']) {
    const channel = { kind, people: [{ uid: 'self' }] };
    const channels = { get: async () => channel, workspaceOf: async () => 'org', getPost: async () => ({}) };
    const visible = () => browserChatVisible(scope, meta, channels, kind === 'direct' ? 'self' : 'other');
    t.ok(kind + ' の参加中は許可', await visible());
    channel.people = [];
    t.ok(kind + ' から退出した人には見せない', !await visible());
    channel.people.push({ uid: 'self' });
    channels.getPost = async () => ({ deletedAt: 1 });
    t.ok(kind + ' の削除済みスレッドは拒否', !await visible());
  }
  // ---- PCM
  {
    const loud = toneFrame(true), quiet = toneFrame(false);
    t.ok('RMS: 声は閾値（0.012）を超え、無音は 0', rmsOfS16(loud) > 0.12 && rmsOfS16(quiet) === 0);
    t.ok('長さ: 1365 サンプル @16kHz は約 85.3ms', Math.abs(durationMsOfS16(loud, 16000) - 85.3125) < 0.01);
    const wav = wavFromS16(new Uint8Array(3200), 16000);
    const dv = new DataView(wav.buffer);
    t.ok('WAV: RIFF/WAVE ヘッダ・16kHz・モノラル・16bit・データ長', String.fromCharCode(...wav.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...wav.subarray(8, 12)) === 'WAVE'
      && dv.getUint32(24, true) === 16000 && dv.getUint16(22, true) === 1 && dv.getUint16(34, true) === 16 && dv.getUint32(40, true) === 3200 && wav.length === 3244);
    t.ok('WAV: 奇数バイトのデータは偶数に切る', wavFromS16(new Uint8Array(7), 16000).length === 44 + 6);
    const even = createEvenChunker();
    const a = even(Uint8Array.of(1, 2, 3)), b = even(Uint8Array.of(4, 5));
    t.ok('奇数バイトの持ち越し: 境でサンプルを割らず、次のチャンクの頭へ回す', a.length === 2 && b.length === 2 && b[0] === 3 && b[1] === 4);
    const rate = 24000, sil = (ms) => new Uint8Array(Math.floor(rate * ms / 1000) * 2);
    const voice = new Uint8Array(rate * 2 / 10);
    for (let i = 0; i < voice.length; i += 2) new DataView(voice.buffer).setInt16(i, 8000, true);
    const trim = createLeadingSilenceTrimmer(rate);
    const flushed = [trim.push(sil(200)), trim.push(voice)];
    t.ok('先頭の無音: 200ms の無音を詰め、声の 80ms 前から流す', flushed[0].length === 0 && flushed[1].length === (rate * 0.08 + rate * 0.1) * 2 && Math.abs(trim.trimmedMs() - 120) <= 1, `${flushed[1].length} ${trim.trimmedMs()}`);
    const hush = createLeadingSilenceTrimmer(rate);
    hush.push(sil(100));
    t.ok('先頭の無音: 声が一度も来なかった応答は finish でそのまま流す（失敗に変えない）', hush.finish().length > 0);
    const long = createLeadingSilenceTrimmer(rate);
    const out = long.push(sil(700));
    t.ok('先頭の無音: 600ms を超える無音は詰め物ではなく意図した間なのでそのまま流す', out.length === sil(700).length);
  }

  // ---- 読み直しと確定
  for (const [first, revised] of [['会議', '講義'], ['かいぎ', '会議'], ['それではお客様', 'お客様'], ['お客様', 'それではお客様']]) {
    const events = [];
    const readings = [`${first}。`, `${first}にお伝えする予定です。`, `${revised}にお伝えする予定ですが`, `${revised}にお伝えする予定ですが、明日`];
    const expected = [...readings];
    let release;
    const client = {
      async transcribe() {
        const text = readings.shift() ?? await new Promise(resolve => { release = resolve; });
        return { text, tookMs: 1 };
      },
    };
    const stt = createTranscriber({ client, emit: e => events.push(e), cut: { stepMs: 20 } });
    feed(stt, true, 8);
    t.ok('読み直し: 次の読みが始まる', Boolean(await waitFor(() => release)));
    const partials = () => events.filter(e => e.type === 'partial').map(e => e.text);
    t.ok(`途中の文字: 「${first}」から「${revised}」に変わっても最新の全文を出す`, JSON.stringify(partials()) === JSON.stringify(expected));
    stt.finish();
    release?.(`${revised}にお伝えする予定ですが、明日からです`);
    await stt.drain();
    t.ok('直前の読みを再利用して確定した後に途中の文字を出さない', events.some(e => e.type === 'final' && e.text === expected.at(-1)) && partials().length === 4);
    stt.close();
  }
  for (const [voice, silence] of [[9960, 80], [7300, 160], [1000, 520]]) {
    const finals = [];
    const stt = createTranscriber({ cut: CALL_CUT,
      client: { async transcribe() { return { text: '確認' }; } },
      emit: e => { if (e.type === 'final') finals.push(e); },
    });
    for (const [on, ms] of [[true, voice], [false, silence], [true, 100]]) {
      for (let i = 0; i < ms; i += 20) stt.push(toneFrame(on, 320));
    }
    stt.finish();
    await stt.drain();
    t.ok(`通話の ${voice}ms の声と ${silence}ms の間の後の短い語尾を残す`, finals.length === 2);
    stt.close();
  }
  for (const pause of [true, false]) {
    const finals = [], frames = [];
    const stt = createTranscriber({
      client: { async transcribe() { return { text: '確認します' }; } },
      keepPcm: true, emit: e => { if (e.type === 'final') finals.push(e); },
    });
    function push(voiced, count) {
      for (let i = 0; i < count; i++) {
        const frame = toneFrame(voiced, 320);
        frames.push(frame);
        stt.push(frame);
      }
    }
    push(false, 5);
    push(true, 100);
    push(false, 8);
    push(true, pause ? 247 : 387);
    if (pause) push(false, 8);
    push(true, pause ? 25 : 5); // 上限の直後に残った 100ms の語尾も読む
    stt.finish();
    await stt.drain();
    const boundary = pause ? 7360 : 10000;
    t.ok(`長い発話: ${boundary}ms で区切り、次の発話の開始時刻を引き継ぐ`,
      finals.length === 2 && finals[0].reason === (pause ? 'silence' : 'max')
      && finals[0].endMs === boundary && finals[1].startMs === boundary);
    t.ok('区切りの前後で音が欠けたり重なったりしない', Buffer.concat(finals.map(e => e.pcm)).equals(Buffer.concat(frames)));
    stt.close();
  }
  {
    const events = [];
    const stt = createTranscriber({
      client: { async transcribe(pcm) { return { text: pcm.length === 32000 ? 'お客様にお伝えします' : 'お客様にお伝え' }; } },
      cut: { maxUtteranceMs: 1000 }, emit: e => events.push(e),
    });
    stt.push(toneFrame(true, 14400));
    await waitFor(() => events.some(e => e.type === 'partial'));
    stt.push(toneFrame(true, 1600));
    await stt.drain();
    t.ok('上限の直前に読んだ途中の文で確定せず、最後の声まで読む',
      events.some(e => e.type === 'partial' && e.text === 'お客様にお伝え')
      && events.some(e => e.type === 'final' && e.text === 'お客様にお伝えします'));
    stt.close();
  }
  {
    const events = [];
    const reads = [];
    const client = {
      model: 'fake-local',
      async transcribe(pcm, kind) {
        reads.push({ kind, bytes: pcm.length });
        // 読み直しのたびに少し伸びる文
        const text = reads.length === 1 ? 'こんにちは' : reads.length === 2 ? 'こんにちは、皆' : 'こんにちは、皆さん';
        return { text, model: 'fake-local', tookMs: 1 };
      },
    };
    const stt = createTranscriber({ client, emit: (e) => events.push(e), cut: { endSilenceMs: 600, maxUtteranceMs: 30_000, stepMs: 20 } });
    feed(stt, true, 8);
    t.ok('読み直し: 話し始めたら busy と speaking が立つ', await waitFor(() => events.some((e) => e.type === 'busy' && e.on) && events.some((e) => e.type === 'speaking' && e.on)));
    t.ok('読み直し: 読み直した全文を partial として出す', await waitFor(() => events.some((e) => e.type === 'partial' && e.text.includes('こんにちは'))));
    feed(stt, false, 8);
    t.ok('確定: 無音で区切り、発話の文を final で返す（終わりまで届いた読みは再利用する）', await waitFor(() => events.some((e) => e.type === 'final' && e.text.startsWith('こんにちは'))));
    const final = events.find((e) => e.type === 'final');
    t.ok('確定: 発話の時刻・理由・モデル・遅延を付ける', final.utt === 1 && final.reason === 'silence' && final.model === 'fake-local' && final.endMs > final.startMs && final.speechEndToFinalMs >= 0);
    t.ok('確定: 区切ったあとは busy が閉じる', events.at(-1).type === 'busy' && events.at(-1).on === false);
    t.ok('読み直し: 読む音は 16kHz s16le のまま（偶数バイト）', reads.length > 0 && reads.every((r) => r.bytes % 2 === 0) && reads.some((r) => r.kind === 'stream'));
    const directEvents = [], directReads = [];
    const direct = createTranscriber({ client: { async transcribe(pcm, kind) { directReads.push(kind); return { text: '確定の文', tookMs: 1 }; } }, emit: (e) => directEvents.push(e), cut: { endSilenceMs: 600, stepMs: 1000 } });
    feed(direct, true, 8); feed(direct, false, 8);
    t.ok('確定: 終わりまで届いた読みが無ければ、区切りで全文を 1 回読む', await waitFor(() => directEvents.some((e) => e.type === 'final' && e.text === '確定の文')) && directReads.includes('final'));
    direct.close();
    // 声の終わり → 確定は、最後に声のあったフレームを受けた時刻から数える（区切るまでの 600ms の無音の待ちも入る）。仮の時計で固める
    for (const mode of ['final', 'reuse']) {
      const clock = { at: 50_000 }, clockEvents = [];
      const timed = createTranscriber({
        client: { async transcribe(pcm, kind) { if (mode === 'final' && kind === 'final') clock.at += 150; return { text: '時計の確定', tookMs: 150 }; } },   // 'reuse' は最後の読みを再利用するので、確定の読みの時間は載らない
        emit: (e) => clockEvents.push(e), now: () => clock.at, cut: { endSilenceMs: 600, stepMs: mode === 'final' ? 100_000 : 20 },
      });
      for (let i = 0; i < 8; i++) { clock.at += 85; timed.push(toneFrame(true)); }
      if (mode === 'reuse') await waitFor(() => clockEvents.some((e) => e.type === 'partial'));   // 声の間に読まれた全文を持たせる
      const lastVoiceAt = clock.at;
      for (let i = 0; i < 8; i++) { clock.at += 85; timed.push(toneFrame(false)); }
      await waitFor(() => clockEvents.some((e) => e.type === 'final'));
      const timedFinal = clockEvents.find((e) => e.type === 'final');
      t.ok(`確定の遅れ（${mode === 'final' ? '区切りで全文を読む' : '読みを再利用する'}）: 最後の声のフレームから数え、無音の待ち 600ms も入る`,
        timedFinal && timedFinal.speechEndToFinalMs >= 600 && timedFinal.speechEndToFinalMs === clock.at - lastVoiceAt, JSON.stringify(timedFinal?.speechEndToFinalMs));
      timed.close();
    }
    stt.close();

    // drain を別プロセスで確かめる。直前の版では close の後に drain がイベントループを塞ぎ、
    // 親の試験まで固まるので、時間切れと小さいヒープを付けた子プロセスで落とす。
    {
      const worker = fileURLToPath(new URL('../lib/stt-drain-close-worker.mjs', import.meta.url));
      for (const [mode, label] of [
        ['core', '確定待ちに閉じても読みが中断され、drain と別のタイマーが進む'],
        ['dictate', '音声入力の停止中に切断しても送信せず、別のタイマーが進む'],
        ['notes', 'ノートテイカーの停止中に切断しても送信や使用量の追加をしない'],
      ]) {
        const failure = await new Promise((resolve) => {
          execFile(process.execPath, ['--max-old-space-size=256', worker, mode], { timeout: 5000, windowsHide: true },
            (error, _stdout, stderr) => resolve(error ? (stderr || error.message).slice(-1200) : null));
        });
        t.ok(label, failure === null, failure);
      }
    }

    // discard・確定の失敗・閉じない普通の停止でも drain が終わる
    {
      const events = [];
      let release = null;
      const pending = createTranscriber({
        client: { transcribe: (_pcm, _kind, { signal }) => new Promise((resolve, reject) => {
          release = () => (signal.aborted ? reject(Object.assign(new Error('aborted'), { name: 'AbortError' })) : resolve({ text: '捨てる文', tookMs: 1 }));
        }) },
        emit: (e) => events.push(e), cut: { stepMs: 20 },
      });
      feed(pending, true, 8);
      t.ok('drain: discard の前に読みが始まる', await waitFor(() => Boolean(release)));
      pending.finish();
      const draining = pending.drain();
      pending.discard();
      release?.();
      await draining;
      t.ok('drain: discard の後、中断された読みが終われば drain も終わる', !events.some((e) => e.type === 'final'));
      pending.close();
    }
    {
      const events = [];
      const failing = createTranscriber({
        client: { async transcribe(_pcm, kind) {
          if (kind === 'final') throw Object.assign(new Error('読めない'), { code: 'infer' });
          return { text: '', tookMs: 1 };
        } },
        emit: (e) => events.push(e), cut: { stepMs: 100_000 },
      });
      feed(failing, true, 8);
      failing.finish();
      await failing.drain();
      t.ok('drain: 確定の読みが失敗しても error で閉じ、drain が終わる', events.some((e) => e.type === 'error' && e.utt === 1));
      failing.close();

      const normalEvents = [];
      const normal = createTranscriber({
        client: { async transcribe() { return { text: '普通の確定', tookMs: 1 }; } },
        emit: (e) => normalEvents.push(e), cut: { stepMs: 100_000 },
      });
      feed(normal, true, 8);
      normal.finish();
      await normal.drain();
      t.ok('drain: 閉じない普通の停止では確定の後に終わる', normalEvents.some((e) => e.type === 'final' && e.text === '普通の確定'));
      normal.close();
    }

    const dropped = [];
    const quiet = createTranscriber({ client, emit: (e) => dropped.push(e), cut: { endSilenceMs: 600, stepMs: 20 } });
    feed(quiet, true, 2); feed(quiet, false, 8);
    t.ok('短い声: 200ms に届かない音（咳・物音）は drop で閉じる', await waitFor(() => dropped.some((e) => e.type === 'drop')));
    quiet.close();

    // 読めなかった → 読めた: 「使えません」の知らせのあと、読めたら ready で消す（子が生きたまま 1 回だけ失敗したとき、一行が残り続けない）
    const flaky = [], tries = [];
    const recover = createTranscriber({ client: { model: 'fake-local', async transcribe() { tries.push(1); if (tries.length === 1) throw Object.assign(new Error('x'), { code: 'infer' }); return { text: 'こんにちは', tookMs: 1 }; } }, emit: (e) => flaky.push(e), cut: { endSilenceMs: 600, stepMs: 20 } });
    feed(recover, true, 8);
    await waitFor(() => flaky.some((e) => e.type === 'status' && e.status === 'unavailable'));   // 話している途中の読みが 1 回失敗する
    feed(recover, true, 8); feed(recover, false, 8);
    t.ok('読めなかったあとに読めたら、使えない知らせを ready で消す', await waitFor(() => flaky.some((e) => e.type === 'status' && e.status === 'unavailable') && flaky.some((e) => e.type === 'status' && e.status === 'ready')), JSON.stringify(flaky.filter((e) => e.type === 'status')));
    recover.close();

    t.ok('文字の判定: 句読点・空白だけは雑音、文字か数があれば確定にする', !meaningful('。 、') && meaningful('あ') && meaningful('1'));
  }

  // ---- 設定
  {
    const clean = normalizeVoiceSettings({});
    t.ok('設定の既定: 読み上げ・聞き取りのモデル（標準の Nano）・声・言語・通話の記録（聞き取りの予備は持たない）',
      clean.ttsModel === DEFAULTS.ttsModel && clean.ttsVoice === DEFAULTS.ttsVoice && clean.language === 'auto' && clean.callPages === true
      && clean.sttModel === 'cohere/transcribe-2-nano' && !('sttFallbackModel' in clean));
    const old = normalizeVoiceSettings({ sttModel: 'old/model', sttFallbackModel: 'old/fallback', language: 'en' });
    t.ok('設定の読み込み: 前の版の聞き取りのモデル・廃止した予備の欄は標準に戻して無視し、残った言語は使う', old.language === 'en' && old.sttModel === 'cohere/transcribe-2-nano' && !('sttFallbackModel' in old));
    let rejected = null;
    try { normalizeVoiceSettings({ sttFallbackModel: 'old/fallback' }, { strict: true }); } catch (error) { rejected = error; }
    t.ok('設定の書き込み: 廃止した欄・知らない欄は断る', rejected instanceof VoiceSettingsError && rejected.code === 'invalid');
    t.ok('設定: 既定は全部の欄がそろい、読み直しても変わらない', JSON.stringify(normalizeVoiceSettings(undefined)) === JSON.stringify(DEFAULTS) && JSON.stringify(normalizeVoiceSettings(DEFAULTS)) === JSON.stringify(DEFAULTS) && DEFAULTS.ttsModel === 'supertone/supertonic-3' && DEFAULTS.ttsVoice === 'M2');
    t.ok('設定: 読むときは不正な欄を既定に戻し、正しい欄は残す。前の版の廃止した欄は読み捨てる', (() => {
      const s = normalizeVoiceSettings({ ttsModel: 'bad model', ttsVoice: 'F1', language: 'Japanese', maxCallMinutes: -3, turnHold: 'long', bargeIn: false, echoCancellation: false, ackPhrase: false, narration: false, sounds: 'all' });
      return s.ttsModel === DEFAULTS.ttsModel && s.ttsVoice === 'F1' && s.language === DEFAULTS.language && !('maxCallMinutes' in s) && !('turnHold' in s) && !('bargeIn' in s) && !('echoCancellation' in s) && !('ackPhrase' in s) && !('narration' in s) && !('sounds' in s);
    })());
    t.ok('設定: 保存された grok-voice-tts-1.0・gemini-3.8-flash-tts（ZDR で使えない）は、読むときも書くときも既定のモデルと声へ移す', ['qwen/qwen3-tts-1.7b:ono_anna', 'x-ai/grok-voice-tts-1.0:eve', 'google/gemini-3.8-flash-tts:Kore'].every((mv) => {
      const [ttsModel, ttsVoice] = [mv.slice(0, mv.lastIndexOf(':')), mv.slice(mv.lastIndexOf(':') + 1)];
      const saved = { ...DEFAULTS, ttsModel, ttsVoice };
      const r = normalizeVoiceSettings(saved), w = normalizeVoiceSettings({ ...saved, language: 'en' }, { strict: true });
      return r.ttsModel === 'supertone/supertonic-3' && r.ttsVoice === 'M2' && w.ttsModel === r.ttsModel && w.ttsVoice === 'M2' && w.language === 'en';
    }));
    t.ok('設定: 声の名前が決まったモデルは、合わない声を既定の声にし、大文字小文字は直す。知らないモデルも既定へ戻す', normalizeVoiceSettings({ ttsVoice: 'ara' }).ttsVoice === 'M2'
      && normalizeVoiceSettings({ ttsVoice: 'f1' }).ttsVoice === 'F1' && normalizeVoiceSettings({ ttsModel: 'other/tts', ttsVoice: 'ara' }).ttsVoice === 'M2');
    const bad = (value) => { try { normalizeVoiceSettings(value, { strict: true }); return null; } catch (e) { return e instanceof VoiceSettingsError ? e.message : String(e); } };
    t.ok('設定: 書くときは不正な欄・知らない欄・廃止した欄を断る', bad({ ttsModel: 'x' }) && bad({ maxCallMinutes: 30 }) && bad({ dailyLimitMinutes: 120 }) && bad({ surprise: 1 }) && bad({ language: 'Japanese' }) && bad({ echoCancellation: true }) && bad({ turnHold: 'standard' }) && bad({ bargeIn: true }) && bad({ sounds: 'off' }), `${bad({ maxCallMinutes: 30 })}`);
    {
      // 通話の設定の文言を直したときに、関係のない鍵（会話の中の目次・検索の題名）を書き換えていない
      const ui = async (lang) => JSON.parse(await fs.readFile(path.join(process.cwd(), 'web/locales', lang, 'ui.json'), 'utf8'));
      const [ja, en] = [await ui('ja'), await ui('en')];
      t.ok('文言: 会話の中の目次・検索の題名（nav.toc.title）は「目次」「Contents」のまま。利用制限は日英とも Attachment A を示す',
        ja.nav.toc.title === '目次' && en.nav.toc.title === 'Contents' && [ja, en].every(dict => dict.voice.settings.models.restrictions.includes('Attachment A')));
    }
    t.ok('言語: auto は画面の言語、指定はその言語（地域は落とす）', languageOf({ language: 'auto' }, 'en') === 'en' && languageOf({ language: 'auto' }, 'ja') === 'ja' && languageOf({ language: 'ja' }, 'en') === 'ja' && languageOf({ language: 'en-US' }, 'ja') === 'en');
    t.ok('設定: キーの欄は無い（秘密の置き場だけ）', !Object.keys(DEFAULTS).some((k) => /key|secret|token/i.test(k)));
  }

  // ---- 使用量の台帳
  {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-voice-core-'));
    try {
      const [model] = CLOUD_MODELS;
      const dir = path.join(root, model.dirName);
      const ready = () => cloudVoiceReady(root, () => {});
      await fs.mkdir(dir);
      t.ok('クラウドには聞き取りだけを同梱する', CLOUD_MODELS.length === 1 && model.dirName === 'cohere-transcribe-2-nano-int4-v2');
      const marker = path.join(root, CLOUD_VOICE_MARKER);
      await fs.writeFile(marker, CLOUD_VOICE_VERSION);
      t.ok('有効化の印だけでは使えない', !ready());
      for (const { file, bytes } of model.files) {
        const name = path.join(dir, file);
        await fs.writeFile(name, '');
        await fs.truncate(name, bytes);
      }
      t.ok('全ファイルとライブラリが必要', ready() && !cloudVoiceReady(root, () => { throw new Error(); }));
      await fs.writeFile(marker, 'old');
      t.ok('違う版では無効', !ready());
      await fs.unlink(marker);
      t.ok('印のないイメージでは無効', !ready());
      const broken = path.join(dir, model.files[0].file);
      await fs.writeFile(broken, 'broken');
      let downloads = 0;
      const failed = await ensureModelFiles({ dir, files: model.files, download: false, fetch: () => { downloads++; } }).catch(() => true);
      t.ok('破損しても取り直さず、削除もしない', failed === true && !downloads && await fs.readFile(broken, 'utf8') === 'broken');

      const file = path.join(root, 'usage.json');
      const at = Date.UTC(2026, 0, 3, 12);
      const usage = createVoiceUsage({ file, now: () => at, delayMs: 10_000 });
      await usage.add({ callSeconds: 61, ttsChars: 120, notesSeconds: 30, summaries: 1 });
      await usage.add({ callSeconds: 59, ttsChars: 80, sttSeconds: 30, bogus: 7 });
      const today = await usage.today();
      t.ok('台帳: 通話の長さ・ノートの長さ・要約の回数を足す（聞き取りの秒数・未知の欄は無視）',
        today.callSeconds === 120 && !('ttsChars' in today) && today.notesSeconds === 30 && today.summaries === 1 && !('sttSeconds' in today), JSON.stringify(today));
      await usage.flush();
      const reopened = createVoiceUsage({ file, now: () => at });
      t.ok('台帳: 書いた分は開き直しても残る', (await reopened.today()).callSeconds === 120);
      const old = { version: 1, days: {} };
      for (let i = 0; i < KEEP_DAYS + 3; i++) old.days[`2026-02-${String(i + 1).padStart(2, '0')}`] = { callSeconds: i };
      await fs.writeFile(file, JSON.stringify(old));
      const pruning = createVoiceUsage({ file, now: () => Date.UTC(2026, 2, 2) });
      await pruning.add({ callSeconds: 1 }); await pruning.flush();
      const saved = JSON.parse(await fs.readFile(file, 'utf8'));
      t.ok('台帳: 直近 31 日だけを持つ（それより古い日は捨てる）', Object.keys(saved.days).length <= KEEP_DAYS);
      // 日付ごとの書き出し・日替わり・保持日数・壊れたファイル
      const dayFile = path.join(root, 'voice-usage.json');
      let day = new Date(2026, 9, 6, 12, 0, 0).getTime();
      const ledger = createVoiceUsage({ file: dayFile, now: () => day, delayMs: 10_000 });
      await ledger.add({ callSeconds: 61, ttsChars: 120 });
      await ledger.add({ callSeconds: 59, ttsChars: 80, notesSeconds: -5, bogus: 7 });
      const sum = await ledger.today();
      t.ok('台帳: 負の値・未知の欄は無視して足す', sum.callSeconds === 120 && !('ttsChars' in sum) && sum.notesSeconds === 0 && !('bogus' in sum), JSON.stringify(sum));
      await ledger.flush();
      const written = JSON.parse(await fs.readFile(dayFile, 'utf8'));
      t.ok('台帳: 書き出しは日付ごと・形式番号つき', written.version === 1 && written.days['2026-10-06']?.callSeconds === 120);
      day += 24 * 3600_000;
      t.ok('台帳: 日が替わると、今日の分は 0 から', (await ledger.today()).callSeconds === 0);
      for (let d = 0; d < KEEP_DAYS + 9; d++) { day += 24 * 3600_000; await ledger.add({ callSeconds: 1 }); }
      await ledger.flush();
      t.ok(`台帳: 直近 ${KEEP_DAYS} 日だけを持つ（大きさは固定の小ささ）`, Object.keys(JSON.parse(await fs.readFile(dayFile, 'utf8')).days).length === KEEP_DAYS);
      t.ok('台帳: 開き直しても今日の分を読み戻す', (await createVoiceUsage({ file: dayFile, now: () => day }).today()).callSeconds === 1);
      await fs.writeFile(dayFile, '{broken');
      t.ok('台帳: 壊れたファイルは空から始める（通話を止めない）', (await createVoiceUsage({ file: dayFile, now: () => day }).today()).callSeconds === 0);
    } finally { await fs.rm(root, { recursive: true, force: true }).catch(() => {}); }
  }
}
