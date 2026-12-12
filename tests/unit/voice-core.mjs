// 通話モードの中核（core/voice/）の純粋な部分: PCM の道具・ローカル聞き取りの読み直し・設定の検査・使用量の台帳。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createEvenChunker, createLeadingSilenceTrimmer, durationMsOfS16, rmsOfS16, wavFromS16 } from '../../core/voice/pcm.mjs';
import { createTranscriber, meaningful } from '../../core/voice/stt.mjs';
import { DEFAULTS, languageOf, normalizeVoiceSettings, VoiceSettingsError } from '../../core/voice/settings.mjs';
import { createVoiceUsage, KEEP_DAYS } from '../../core/voice/usage.mjs';
import { toneFrame } from '../lib/fake-openrouter.mjs';

export const name = 'voice-core';
export const title = '通話モードの中核: PCM・WAV・ローカル聞き取りの読み直しと確定・設定の検査・使用量の台帳';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(fn, ms = 3000) { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(5); } return fn(); }
const feed = (stt, voiced, count) => { for (let i = 0; i < count; i++) stt.push(toneFrame(voiced)); };

export default async function (t) {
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
  }

  // ---- 読み直しと確定
  {
    const events = [];
    const reads = [];
    const client = {
      model: 'fake-local',
      async transcribe(pcm, kind) {
        reads.push({ kind, bytes: pcm.length });
        // 読み直しのたびに少し伸びる文。2 回連続で同じ頭が来た所だけが確定の途中の文字になる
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
    t.ok('設定の既定: 残るのは読み上げ・声・言語・通話の記録だけ（聞き取りのモデル・予備は持たない）',
      clean.ttsModel === DEFAULTS.ttsModel && clean.ttsVoice === DEFAULTS.ttsVoice && clean.language === 'auto' && clean.callPages === true
      && !('sttModel' in clean) && !('sttFallbackModel' in clean));
    const old = normalizeVoiceSettings({ sttModel: 'old/model', sttFallbackModel: 'old/fallback', language: 'en' });
    t.ok('設定の読み込み: 廃止した聞き取りの欄は読まずに無視し、残った言語は使う', old.language === 'en' && !('sttModel' in old) && !('sttFallbackModel' in old));
    let rejected = null;
    try { normalizeVoiceSettings({ sttModel: 'old/model' }, { strict: true }); } catch (error) { rejected = error; }
    t.ok('設定の書き込み: 廃止した欄・知らない欄は断る', rejected instanceof VoiceSettingsError && rejected.code === 'invalid');
    t.ok('言語: auto は画面の言語、指定は地域を外した符号', languageOf({ language: 'auto' }, 'en') === 'en' && languageOf({ language: 'auto' }, 'ja') === 'ja' && languageOf({ language: 'en-US' }, 'ja') === 'en');
  }

  // ---- 使用量の台帳
  {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-voice-core-'));
    try {
      const file = path.join(root, 'usage.json');
      const at = Date.UTC(2026, 0, 3, 12);
      const usage = createVoiceUsage({ file, now: () => at, delayMs: 10_000 });
      await usage.add({ callSeconds: 61, ttsChars: 120, notesSeconds: 30, summaries: 1 });
      await usage.add({ callSeconds: 59, ttsChars: 80, sttSeconds: 30, bogus: 7 });
      const today = await usage.today();
      t.ok('台帳: 通話の長さ・読み上げの字数・ノートの長さ・要約の回数を足す（聞き取りの秒数・未知の欄は無視）',
        today.callSeconds === 120 && today.ttsChars === 200 && today.notesSeconds === 30 && today.summaries === 1 && !('sttSeconds' in today), JSON.stringify(today));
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
    } finally { await fs.rm(root, { recursive: true, force: true }).catch(() => {}); }
  }
}
