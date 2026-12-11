// ノートテイカーのサーバー側（core/voice/notes-session.mjs・access.mjs）: hello・チャンネルの振り分け・上限（1 回・1 日・同時に 2 本）・要約と回数の上限・入口の許可
import { createTranscriber } from '../../core/voice/stt.mjs';
import { CLOUD_HOLD_MS, createNotesSession, createVoiceTrack, NOTES_CUT, NOTES_DAILY_MINUTES, NOTES_SESSION_MINUTES, NOTES_SUMMARY_PER_CONNECTION, NOTES_SUMMARY_PER_DAY, VOICE_PROVEN_ROWS, VOICE_QUEUE_MAX_MS } from '../../core/voice/notes-session.mjs';
import { notesAllowed, voiceAllowed } from '../../core/voice/access.mjs';
import { toneFrame } from '../lib/fake-openrouter.mjs';
import { CLOUD_DIM, CLOUD_KEEP_MS, CLOUD_VOICE_MODEL, cloudChunks, linkSpeakers } from '../../core/voice/notes-cloud.mjs';
import { createVoicesStore, SWEEP_GRACE_MS, voicesReferenceCheck, voicesRefsIn, voicesRefsOfBlocks } from '../../core/voice/notes-voices.mjs';
import { createVoiceprint, ensureModel, VOICE_MODEL } from '../../core/voice/voiceprint.mjs';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const name = 'notes-session';
export const title = 'ノートテイカーのサーバー側: hello・チャンネルの振り分け・上限（1 回・1 日・同時の 2 本）・要約の回数の上限・この PC とペアリング済み端末だけが入れる';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(fn, ms = 3000) { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(5); } return fn(); }

/** 日ごとの台帳（core/voice/usage.mjs と同じ口）。足した分はすぐ today() に出る */
function fakeUsage(initial = {}) {
  const row = { callSeconds: 0, sttSeconds: 0, ttsChars: 0, notesSeconds: 0, summaries: 0, ...initial };
  return { row, today: async () => ({ ...row }), add: async (delta) => { for (const [key, value] of Object.entries(delta)) if (value > 0) row[key] += value; }, flush: async () => {} };
}

/** マイクと PC の音は振幅で見分ける（偽の聞き取りは、音の大きさで 'mic' / 'system' の文を返す） */
const loud = (amplitude, samples = 1365) => {
  const out = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) out.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 220 * i) / 16000) * amplitude * 32767), i * 2);
  return out;
};
const fakeStt = (calls = []) => ({
  transcribe: async (pcm) => {
    const bytes = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    let peak = 0;
    for (let i = 0; i + 1 < bytes.length; i += 2) peak = Math.max(peak, Math.abs(bytes.readInt16LE(i)));
    calls.push(peak);
    return { text: peak > 0.3 * 32767 ? 'PC の音の文です' : 'マイクの文です', model: 'fake', tookMs: 1, audioMs: 1, route: 'primary', fallback: false };
  },
});
const frame = (channel, pcm) => Buffer.concat([Buffer.from([channel]), pcm]);

/** 声の特徴の偽物: 音の大きさで 3 人を見分ける（0.2 = マイクの人・0.5 と 0.8 = PC の音の別の 2 人）。ready が false なら、この PC では動かせない */
const fakeVoiceprint = ({ ok = true, crash = false } = {}) => ({
  model: 'fake', dim: 4, calls: 0,
  ready: async () => ok,
  async embed(pcm) {
    this.calls++;
    if (crash) throw Object.assign(new Error('runner exited'), { code: 'crash' });   // 子プロセスが落ちたとき
    const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    let peak = 0;
    for (let i = 0; i + 1 < pcm.byteLength; i += 2) peak = Math.max(peak, Math.abs(view.getInt16(i, true)));
    const level = peak / 32767;
    return Float32Array.from(level > 0.65 ? [0, 1, 0, 0] : level > 0.3 ? [1, 0, 0, 0] : [0, 0, 1, 0]);
  },
});

function make({ usage = fakeUsage(), clients = { stt: fakeStt() }, clock = { at: 1_700_000_000_000 }, tickMs = 10, hello = {}, voiceprint = null, voices = null } = {}) {
  const sent = [];
  const logs = [];
  let closed = 0;
  const session = createNotesSession({
    send: (o) => sent.push(o), close: () => { closed++; }, now: () => clock.at, tickMs, clients, voiceprint, voices, log: (event, data) => logs.push({ event, ...data }),
    hello: async () => ({ settings: { language: 'auto', sttModel: 'fake', sttFallbackModel: '' }, config: { kind: 'key' }, uiLang: 'ja', usage, todayNotesSeconds: (await usage.today()).notesSeconds, ...hello }),
  });
  const say = (o) => session.onMessage(JSON.stringify(o), false);
  return { session, sent, say, usage, clock, logs, get closed() { return closed; } };
}

export default async function (t) {
  // ---- 入口の許可（core/server.mjs の upgrade が使う判定）
  t.ok('notesAllowed: この PC の画面とペアリング済みの端末は入れる',
    notesAllowed({ local: true }) && notesAllowed({ via: { id: 'd1' } }));
  t.ok('notesAllowed: ブラウザーの接続は範囲が remote でも断る（組織のクラウドの PC に owner・admin が入った場合も、払い先があいまいになるので）',
    !notesAllowed({ browserLevel: 'remote' }) && !notesAllowed({ browserLevel: 'conversation' }) && !notesAllowed({ local: true, browserLevel: 'remote' }) && !notesAllowed({ via: { id: 'd1' }, browserLevel: 'remote' }));
  t.ok('notesAllowed: 素性の分からない接続は断る', !notesAllowed({}) && !notesAllowed({ via: null, local: false }));
  t.ok('通話（voiceAllowed）は今までどおり、範囲 remote のブラウザーを受ける（ノートテイカーだけを絞った）', voiceAllowed({ browserLevel: 'remote' }) && !notesAllowed({ browserLevel: 'remote' }));

  // ---- hello
  {
    const a = make();
    await a.say({ t: 'hello', language: 'en', transcribe: true });
    const ready = a.sent.find(m => m.t === 'ready');
    t.ok('hello: ready に言語・上限・今日の使用を返す', ready?.language === 'en' && ready.transcribe === true
      && ready.limits.sessionMinutes === NOTES_SESSION_MINUTES && ready.limits.dailyMinutes === NOTES_DAILY_MINUTES && ready.limits.usedTodaySeconds === 0);
    t.ok('hello: 録っている状態になり、つなげ直しの hello は無視する', a.session.recording === true && (await a.say({ t: 'hello' }), a.sent.filter(m => m.t === 'ready').length === 1));
    a.session.close();

    const bad = make();
    await bad.say({ t: 'hello', language: 'xx-<script>', transcribe: true });
    t.ok('hello: 形の違う言語は使わず、設定の言語にする', bad.sent.find(m => m.t === 'ready')?.language === 'ja');
    bad.session.close();

    const noKey = make({ hello: { config: null }, clients: {} });
    await noKey.say({ t: 'hello', transcribe: true });
    t.ok('hello: 鍵が無ければ no-key（致命）で閉じる', noKey.sent[0]?.code === 'no-key' && noKey.sent[0].fatal === true && noKey.closed === 1 && !noKey.session.recording);

    const exhausted = make({ hello: { startError: { code: 'credit_exhausted', resetAt: 5 } } });
    await exhausted.say({ t: 'hello', transcribe: true });
    t.ok('hello: Plus の残高なしは、始めずに断る', exhausted.sent[0]?.code === 'credit_exhausted' && exhausted.closed === 1 && !exhausted.session.recording);

    const full = make({ usage: fakeUsage({ notesSeconds: NOTES_DAILY_MINUTES * 60 }) });
    await full.say({ t: 'hello', transcribe: true });
    t.ok('hello: 今日の上限まで録っていれば daily-limit で断る', full.sent[0]?.code === 'daily-limit' && full.sent[0].fatal === true && full.closed === 1);

    const only = make({ usage: fakeUsage({ notesSeconds: NOTES_DAILY_MINUTES * 60 }) });
    await only.say({ t: 'hello', transcribe: false });
    t.ok('hello: 要約だけの接続（transcribe:false）は、録る上限に当たっていても受ける。録りはしない', only.sent[0]?.t === 'ready' && only.sent[0].transcribe === false && !only.session.recording);
    only.session.close();

    const early = make();
    early.session.onMessage(Buffer.from([0, 1, 2, 3, 4]), true);
    await early.say({ t: 'summarize', id: 's1', input: {} });
    t.ok('hello の前の音・要約は無視する', early.sent.length === 0);
  }

  // ---- チャンネルの振り分け（先頭 1 バイト）と stop
  {
    const calls = [];
    const a = make({ clients: { stt: fakeStt(calls) } });
    await a.say({ t: 'hello', transcribe: true });
    const send = async (channel, amplitude) => {
      for (let i = 0; i < 22; i++) await a.session.onMessage(frame(channel, loud(amplitude)), true);
      for (let i = 0; i < 16; i++) await a.session.onMessage(frame(channel, Buffer.alloc(1365 * 2)), true);
    };
    await send(0, 0.2);
    await send(1, 0.5);
    await a.session.onMessage(frame(7, loud(0.5)), true);                       // 知らないチャンネルは捨てる
    await a.session.onMessage(Buffer.from([0]), true);                           // 短すぎる枠は捨てる
    await a.say({ t: 'stop' });
    const rows = a.sent.filter(m => m.t === 'row');
    t.ok('音: チャンネル 0 はマイク（mic）・1 は PC の音（system）の行になる', rows.some(r => r.source === 'mic' && r.text === 'マイクの文です') && rows.some(r => r.source === 'system' && r.text === 'PC の音の文です'), JSON.stringify(rows));
    t.ok('音: マイクの音が system の行にはならない（2 本は別々に区切る）', !rows.some(r => r.source === 'system' && r.text === 'マイクの文です') && !rows.some(r => r.source === 'mic' && r.text === 'PC の音の文です'));
    t.ok('行: 開始・終了の時刻（ms）が整数で届く', rows.every(r => Number.isInteger(r.startMs) && Number.isInteger(r.endMs) && r.endMs > r.startMs));
    t.ok('stop: 話した分が出そろってから stopped を返し、録るのをやめる（接続は要約のために残す）',
      a.sent.at(-1)?.t === 'stopped' && a.sent.lastIndexOf(a.sent.at(-1)) > a.sent.findLastIndex(m => m.t === 'row') && !a.session.recording && a.closed === 0);
    const before = a.sent.length;
    await a.session.onMessage(frame(0, loud(0.2)), true);
    t.ok('stop の後の音は受けない', a.sent.length === before);
    a.session.close();
  }

  // ---- 上限: 1 回
  {
    const clock = { at: 1_700_000_000_000 };
    const a = make({ clock });
    await a.say({ t: 'hello', transcribe: true });
    clock.at += NOTES_SESSION_MINUTES * 60_000 + 1000;
    await until(() => a.sent.some(m => m.t === 'limit'));
    t.ok('上限（1 回）: 180 分を超えたら limit(session) を送って止める', a.sent.find(m => m.t === 'limit')?.reason === 'session' && (await until(() => a.sent.some(m => m.t === 'stopped'))));
    a.session.close();
  }

  // ---- 上限: 1 日。同時に 2 本録っても、今録っている分も足して判定する
  {
    const usage = fakeUsage({ notesSeconds: (NOTES_DAILY_MINUTES - 1) * 60 });   // 残り 1 分
    const clock = { at: 1_700_000_000_000 };
    const a = make({ usage, clock }), b = make({ usage, clock });
    await a.say({ t: 'hello', transcribe: true });
    await b.say({ t: 'hello', transcribe: true });
    t.ok('1 日の上限: 残り 1 分でも、始めるときは 2 本とも受ける', a.session.recording && b.session.recording);
    clock.at += 40_000;   // 2 本が 40 秒ずつ録る = 合わせて 80 秒。1 本ずつ見れば 40 秒で、残り 60 秒には収まる
    const stopped = await until(() => a.sent.some(m => m.t === 'limit') && b.sent.some(m => m.t === 'limit'));
    t.ok('1 日の上限: 同時の 2 本の合計で判定し、どちらも limit(daily) で止まる', stopped && a.sent.find(m => m.t === 'limit').reason === 'daily' && b.sent.find(m => m.t === 'limit').reason === 'daily',
      JSON.stringify([a.sent.map(m => m.t), b.sent.map(m => m.t)]));
    a.session.close(); b.session.close();

    // 対照: 1 本だけなら 40 秒では止まらない
    const solo = make({ usage: fakeUsage({ notesSeconds: (NOTES_DAILY_MINUTES - 1) * 60 }), clock });
    await solo.say({ t: 'hello', transcribe: true });
    clock.at += 40_000;
    await sleep(80);
    t.ok('1 日の上限: 1 本だけなら、残りの範囲では止めない', !solo.sent.some(m => m.t === 'limit') && solo.session.recording);
    solo.session.close();
  }

  // ---- 途中の文字（片）: 話している間に partial を出し、確定の行（同じ source・utt）が来たら置き換える。確定は片が失敗しても落ちない
  {
    t.ok('NOTES_CUT: 片は通話より短い（0.7〜1.2 秒・頭の重ね 1 秒）。区切り（無音 900ms・投機なし）は今のまま',
      NOTES_CUT.pieces.minMs === 700 && NOTES_CUT.pieces.maxMs === 1200 && NOTES_CUT.pieces.contextMs === 1000 && NOTES_CUT.endSilenceMs === 900 && NOTES_CUT.speculativeSilenceMs === 0);
    // 片 n 回目は「ここまでの全部」（前の片と重なる頭を除く規則に合う）、確定は別の文字
    const words = ['あいう', 'えおか', 'きくけ', 'こさし'];
    const scripted = ({ failPieces = false } = {}) => {
      const seen = { piece: 0, final: 0 };
      return { seen, cooling: () => false, transcribe: async (pcm, kind) => {
        if (kind === 'piece') {
          if (failPieces) throw Object.assign(new Error('429'), { status: 429, kind: 'transient', rateLimited: true });
          return { text: words.slice(0, ++seen.piece).join(''), model: 'fake', tookMs: 1, audioMs: 1, route: 'primary', fallback: false };
        }
        seen.final++;
        return { text: '確定の文です', model: 'fake', tookMs: 1, audioMs: 1, route: 'primary', fallback: false };
      } };
    };
    const speak = async (a, channel, frames) => {
      for (let i = 0; i < frames; i++) await a.session.onMessage(frame(channel, loud(0.2)), true);
      for (let i = 0; i < 16; i++) await a.session.onMessage(frame(channel, Buffer.alloc(1365 * 2)), true);
    };

    const a = make({ clients: { stt: scripted() } });
    await a.say({ t: 'hello', transcribe: true });
    await speak(a, 0, 72);   // 約 6 秒、息継ぎなし → 2.5 秒ごとの片が 2 回
    await a.say({ t: 'stop' });
    const partials = a.sent.filter(m => m.t === 'partial'), row = a.sent.find(m => m.t === 'row');
    t.ok('片: 話している間に partial（source・utt・startMs・text）が増えながら届く',
      partials.length >= 2 && partials.every(m => m.source === 'mic' && Number.isInteger(m.utt) && Number.isInteger(m.startMs) && m.text) && partials.at(-1).text.length > partials[0].text.length, JSON.stringify(partials));
    t.ok('片: 確定の行は同じ source・utt で、partial より後に届く（画面が置き換える）',
      row?.text === '確定の文です' && row.utt === partials[0].utt && row.source === 'mic' && a.sent.indexOf(row) > a.sent.lastIndexOf(partials.at(-1)));
    t.ok('片: 確定の行の時刻は今までどおり（startMs・endMs は整数）', Number.isInteger(row.startMs) && row.endMs > row.startMs);
    a.session.close();

    // 上流が頭の重なりを字へ起こさない片が来ても、途中の文字をそこで止めない（確定は全文の認識で置き換わる）
    {
      let pieces = 0;
      const disjoint = make({ clients: { stt: { cooling: () => false, transcribe: async (pcm, kind) => ({ text: kind === 'piece' ? (++pieces === 1 ? '前の文です' : '重なりの無い文です') : '確定の文です', model: 'fake', tookMs: 1, audioMs: 1, route: 'primary', fallback: false }) } } });
      await disjoint.say({ t: 'hello', transcribe: true });
      await speak(disjoint, 0, 72);
      await disjoint.say({ t: 'stop' });
      const partials = disjoint.sent.filter(m => m.t === 'partial');
      t.ok('片: 頭の重なりが字に出なくても partial を続ける（取りこぼした片を捨てて以降全部を止めない）',
        partials.length >= 2 && partials.at(-1).text.includes('前の文です') && partials.at(-1).text.includes('重なりの無い文です') && disjoint.logs.some(l => l.event === 'voice.stt.pieces_overlap_missed') && !disjoint.logs.some(l => l.event === 'voice.stt.pieces_gave_up' && l.why === 'overlap'),
        JSON.stringify({ partials, logs: disjoint.logs }));
      disjoint.session.close();
    }

    // 片がすべて 429 で失敗しても、確定の行は落とさない（途中の文字が出ないだけ）
    const busy = make({ clients: { stt: scripted({ failPieces: true }) } });
    await busy.say({ t: 'hello', transcribe: true });
    await speak(busy, 1, 72);
    await busy.say({ t: 'stop' });
    t.ok('片が 429 で失敗しても、確定の行は届く（partial は出ない・エラーも出さない）',
      busy.sent.filter(m => m.t === 'row').length === 1 && busy.sent.find(m => m.t === 'row').text === '確定の文です' && !busy.sent.some(m => m.t === 'partial' || m.t === 'error'), JSON.stringify(busy.sent.map(m => m.t)));
    busy.session.close();

    // 雑音（確定の文字が空）なら drop で、出していた途中の文字を消させる
    const hush = make({ clients: { stt: { cooling: () => false, transcribe: async (pcm, kind) => ({ text: kind === 'piece' ? words[0] : '', model: 'fake', tookMs: 1, audioMs: 1, route: 'primary', fallback: false }) } } });
    await hush.say({ t: 'hello', transcribe: true });
    await speak(hush, 0, 40);
    await hush.say({ t: 'stop' });
    const shown = hush.sent.find(m => m.t === 'partial'), dropped = hush.sent.find(m => m.t === 'drop');
    t.ok('片: 確定が空の発話は drop（source・utt）を返し、行は出さない', shown && dropped?.source === 'mic' && dropped.utt === shown.utt && !hush.sent.some(m => m.t === 'row'));
    hush.session.close();
  }

  // ---- 片の分の聞き取りの秒数（sttSeconds）の増え方。話すテンポごとに、片の秒数 ÷ 確定の秒数を数える
  {
    const measure = async (speechFrames, breathFrames, repeats) => {
      const sec = { piece: 0, final: 0, pieces: 0 };
      let n = 0;   // 片が「ここまでの全部」を返す形にして、重なりの除去に失敗して片が打ち切られないようにする
      const client = { cooling: () => false, transcribe: async (pcm, kind) => {
        if (kind !== 'speculative') sec[kind] += pcm.length / 32000;
        if (kind === 'piece') sec.pieces++;
        if (kind === 'final') n = 0;
        return { text: kind === 'piece' ? Array.from({ length: ++n }, (_, i) => `語${i}`).join('') : '確定', model: 'fake', tookMs: 1, audioMs: 1, route: 'primary', fallback: false };
      } };
      const transcriber = createTranscriber({ client, cut: NOTES_CUT, emit: () => {} });
      // 1 フレームごとに結果の戻りを待つ（実際は音声が流れる間に片の結果が戻る。同期で流すと、戻る前に確定が来て片が捨てられる）
      const push = async (frame) => { transcriber.push(frame); await new Promise((r) => setImmediate(r)); };
      for (let r = 0; r < repeats; r++) {
        for (let i = 0; i < speechFrames; i++) await push(loud(0.2));
        for (let i = 0; i < breathFrames; i++) await push(Buffer.alloc(1365 * 2));
      }
      for (let i = 0; i < 16; i++) await push(Buffer.alloc(1365 * 2));   // 0.9 秒の無音で区切る
      transcriber.finish();
      await transcriber.drain();
      return sec;
    };
    // 85ms × 60 = 5.1 秒の話し + 0.25 秒の息継ぎ（4 回で 1 発話。最長 30 秒の手前）
    const slow = await measure(60, 3, 4), fast = await measure(24, 2, 10);
    const ratio = (sec) => sec.piece / sec.final;
    t.ok(`聞き取りの秒数: 片の分が確定の分に足される（5 秒ごとの息継ぎ: 片 ${slow.piece.toFixed(1)} 秒 / 確定 ${slow.final.toFixed(1)} 秒 = ${ratio(slow).toFixed(2)} 倍、2 秒ごと: ${ratio(fast).toFixed(2)} 倍）。聞き取りの合計は片なしの約 2.6 倍（増え分は +1.2〜+2.2 倍の範囲）`,
      slow.final > 15 && ratio(slow) > 1.2 && ratio(slow) < 2.2 && ratio(fast) > 1.2 && ratio(fast) < 2.2, JSON.stringify({ slow, fast }));
  }

  // ---- 要約
  {
    const calls = [];
    const clients = { stt: fakeStt(), summarize: async (config, input) => { calls.push(input); return { v: 1, model: 'fake', at: 1, sections: [] }; } };
    const a = make({ clients });
    await a.say({ t: 'hello', transcribe: false });
    await a.say({ t: 'summarize', id: 's1', input: { rows: [{ id: 'r1', at: 0, speaker: 'me', text: 'こんにちは', extra: 'x'.repeat(10) }, { nope: 1 }], names: { me: '私' }, memo: [{ text: 'メモ' }, 3, { id: 'n1', at: 2000, text: '時刻つき', extra: 1 }],
      language: 'zz-bad', format: 'weird', durationMs: 90_000, secret: 'x' } });
    const reply = a.sent.find(m => m.t === 'summary');
    t.ok('要約: 結果を id 付きで返す', reply?.id === 's1' && reply.summary.v === 1);
    t.ok('要約: 画面から来た材料は決まった形に整えて渡す（知らない項目・形の違う行は捨て、形式・言語は既定に戻す）',
      calls[0].rows.length === 1 && !('extra' in calls[0].rows[0]) && !('secret' in calls[0]) && calls[0].memo.length === 2 && calls[0].memo[1].id === 'n1' && calls[0].memo[1].at === 2000 && !('extra' in calls[0].memo[1]) && calls[0].format === 'auto' && calls[0].language === 'ja' && calls[0].durationMs === 90_000);
    t.ok('要約: 台帳に回数を足す', a.usage.row.summaries === 1);
    await a.say({ t: 'summarize', id: 'x'.repeat(65), input: {} });
    await a.say({ t: 'summarize', id: 's2', input: null });
    t.ok('要約: id の形・材料が無いものは何も返さず捨てる', a.sent.filter(m => m.t === 'summary' || m.t === 'summary-error').length === 1);
    a.session.close();

    const failing = make({ clients: { stt: fakeStt(), summarize: async () => { throw Object.assign(new Error('x'), { code: 'plus' }); } } });
    await failing.say({ t: 'hello', transcribe: false });
    await failing.say({ t: 'summarize', id: 'p1', input: { rows: [], durationMs: 0 } });
    t.ok('要約: 失敗は決まった code（short・empty・plus・parse、それ以外は upstream）だけを返す', failing.sent.find(m => m.t === 'summary-error')?.code === 'plus');
    failing.session.close();
  }

  // ---- 要約の回数の上限（要約だけの接続にも）
  {
    let release = null;
    const slow = make({ clients: { stt: fakeStt(), summarize: () => new Promise((resolve) => { release = () => resolve({ v: 1, sections: [] }); }) } });
    await slow.say({ t: 'hello', transcribe: false });
    const first = slow.say({ t: 'summarize', id: 'a', input: { rows: [], durationMs: 0 } });
    await sleep(10);
    await slow.say({ t: 'summarize', id: 'b', input: { rows: [], durationMs: 0 } });
    t.ok('要約の上限: 作っている途中に重ねて頼むと limit で断る（同時は 1 つ）', slow.sent.find(m => m.id === 'b')?.code === 'limit');
    release(); await first;
    t.ok('要約の上限: 先の 1 つは普通に返る', slow.sent.some(m => m.t === 'summary' && m.id === 'a'));
    slow.session.close();

    const many = make({ clients: { stt: fakeStt(), summarize: async () => ({ v: 1, sections: [] }) } });
    await many.say({ t: 'hello', transcribe: false });
    for (let i = 0; i < NOTES_SUMMARY_PER_CONNECTION + 2; i++) await many.say({ t: 'summarize', id: `m${i}`, input: { rows: [], durationMs: 0 } });
    t.ok(`要約の上限: 1 つの接続で ${NOTES_SUMMARY_PER_CONNECTION} 回まで。それを超えたら limit`,
      many.sent.filter(m => m.t === 'summary').length === NOTES_SUMMARY_PER_CONNECTION && many.sent.filter(m => m.code === 'limit').length === 2);
    many.session.close();

    const day = make({ usage: fakeUsage({ summaries: NOTES_SUMMARY_PER_DAY }), clients: { stt: fakeStt(), summarize: async () => ({ v: 1, sections: [] }) } });
    await day.say({ t: 'hello', transcribe: false });
    await day.say({ t: 'summarize', id: 'd1', input: { rows: [], durationMs: 0 } });
    t.ok(`要約の上限: 1 日 ${NOTES_SUMMARY_PER_DAY} 回まで（接続をつなぎ直しても数え直さない）`, day.sent.find(m => m.id === 'd1')?.code === 'limit');
    day.session.close();
  }

  // ---- 話者を分ける（声の特徴は数だけをこの PC に置き、音は残さない）
  const record = async (a, { hello = {}, takes = [[0, 0.2], [1, 0.5], [1, 0.8]] } = {}) => {
    await a.say({ t: 'hello', transcribe: true, ...hello });
    for (const [channel, amplitude] of takes) {
      for (let i = 0; i < 22; i++) await a.session.onMessage(frame(channel, loud(amplitude)), true);
      for (let i = 0; i < 16; i++) await a.session.onMessage(frame(channel, Buffer.alloc(1365 * 2)), true);
      await sleep(5);   // 本物の音は 85 ms ごとに届く（その間に特徴を取る）
    }
    await a.say({ t: 'stop' });
    return a.sent.filter(m => m.t === 'row').map((r, i) => ({ id: `r${i}`, source: r.source, speaker: r.source === 'mic' ? 'm1' : 'p1', vid: r.vid }));
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-notes-voices-'));
  try {
    const store = createVoicesStore({ dir });
    const vp = fakeVoiceprint();
    const a = make({ voiceprint: vp, voices: store });
    const rows = await record(a);
    t.ok('話者: 行には声の印（vid）だけを付けて返す（数は画面へ渡さない）', rows.length === 3 && rows.every(r => /^v[0-9a-z]+$/.test(r.vid)) && vp.calls === 3
      && !a.sent.some(m => m.t === 'row' && ('e' in m || 'pcm' in m)), JSON.stringify(rows));
    t.ok('話者: PC の中で取れたら stopped の voice は ok', a.sent.find(m => m.t === 'stopped')?.voice === 'ok', JSON.stringify(a.sent.find(m => m.t === 'stopped')));
    await a.say({ t: 'diarize', id: 'd1', split: 'them', rows, mic: 'keep', pc: true, voices: null });
    const done = a.sent.find(m => m.t === 'diarized' && m.id === 'd1');
    t.ok('話者: PC の音の別の声は別の相手、マイクは「自分」', done?.plan.assign.r0 === 'm1' && done.plan.assign.r1 === 'p1' && done.plan.assign.r2 === 'p2', JSON.stringify(done));
    const file = path.join(dir, `${done?.voices?.ref}.json`);
    const saved = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
    t.ok('話者: 特徴はブロックごとの置き場所に、行の id ごとの数だけを書く（音は書かない）',
      done?.voices?.model === 'fake' && done.voices.dim === 4 && Object.keys(saved?.rows ?? {}).join() === 'r0,r1,r2' && Object.values(saved.rows).every(v => Object.keys(v).sort().join() === 'd,e,l'));
    t.ok('話者: 置き場所のファイルにはブロックの場所（owner）を書かない（送られていなければ）', saved && !('owner' in saved));
    // 書き換えない: 新しく取った特徴で分け直すと、別の置き場所に書き、前のファイルは残す（複製したブロックが同じ ref を指していても壊さない）
    const owner = { place: 'pc', page: 'p1', block: 'b1', evil: '../x' };
    await a.say({ t: 'diarize', id: 'd1b', split: 'them', rows, mic: 'keep', pc: true, voices: done?.voices, owner });
    const rewrote = a.sent.find(m => m.t === 'diarized' && m.id === 'd1b');
    const second = rewrote?.voices?.ref ? JSON.parse(fs.readFileSync(path.join(dir, `${rewrote.voices.ref}.json`), 'utf8')) : null;
    t.ok('話者: 分け直しは新しい置き場所に書き、前のファイルは書き換えない（消すのは整理だけ）',
      rewrote?.voices?.ref && rewrote.voices.ref !== done?.voices?.ref && fs.existsSync(file) && fs.readFileSync(file, 'utf8') === JSON.stringify(saved));
    t.ok('話者: owner は決まった形だけ書く（知らない項目は捨てる）', JSON.stringify(second?.owner) === JSON.stringify({ place: 'pc', page: 'p1', block: 'b1' }));
    a.session.close();

    // 録った後に選び直す: 録らない接続でも、置き場所の特徴でマイクの行だけを分け直せる
    const b = make({ voiceprint: fakeVoiceprint(), voices: store });
    await b.say({ t: 'diarize', id: 'early', split: 'all', rows, voices: done?.voices });
    t.ok('話者: hello の前の diarize は受けない', !b.sent.length);
    await b.say({ t: 'hello', transcribe: false });
    await b.say({ t: 'diarize', id: 'd2', split: 'all', rows: rows.map(r => ({ ...r, vid: undefined, old: true })), mic: 'fresh', pc: false, voices: done?.voices });
    const again = b.sent.find(m => m.t === 'diarized' && m.id === 'd2');
    t.ok('話者: 置き場所の特徴から分け直し、同じ置き場所を返す（PC の音の行は変えない）', again?.plan.assign.r0 === 'm1' && !('r1' in again.plan.assign) && again.voices?.ref === done?.voices?.ref);
    b.session.close();

    // 録った PC が別: この PC に置き場所のファイルが無く、新しい特徴も無ければ断る（ブロックの置き場所は変えない）
    const c = make({ voiceprint: fakeVoiceprint(), voices: store });
    await c.say({ t: 'hello', transcribe: false });
    const away = { v: 1, model: 'fake', dim: 4, ref: '00000000-0000-4000-8000-000000000000' };
    await c.say({ t: 'diarize', id: 'd5', split: 'all', rows: rows.map(r => ({ ...r, vid: undefined, old: true })), mic: 'fresh', pc: false, voices: away });
    t.ok('話者: 特徴が録った PC にだけあるときは elsewhere で断る（同期した置き場所を消さない）', c.sent.find(m => m.id === 'd5')?.code === 'elsewhere' && !c.sent.some(m => m.t === 'diarized'));
    await c.say({ t: 'diarize', id: 'd6', split: 'all', rows, mic: 'fresh', pc: false, voices: { ...away, ref: '../../etc/passwd' } });
    t.ok('話者: 形の違う置き場所は読まない（道の外へ出ない）', c.sent.find(m => m.id === 'd6')?.t === 'diarized' && c.sent.find(m => m.id === 'd6').voices === null);
    c.session.close();

    // この PC で動かせない → 同意があれば OpenRouter で分ける
    const material = [];
    const cloud = async (config, items, { sources }) => {
      material.push({ items: items.map(item => ({ id: item.id, source: item.source, bytes: item.pcm.length })), sources });
      return new Map(items.filter(item => sources.includes(item.source)).map(item => [item.id, { e: Float32Array.from({ length: CLOUD_DIM }, (_, i) => (i === (item.id === 'r2' ? 1 : 0) ? 1 : 0)), d: 2000, l: 0.3 }]));
    };
    const d = make({ voiceprint: fakeVoiceprint({ ok: false }), voices: store, clients: { stt: fakeStt(), cloud } });
    const cloudRows = await record(d);
    t.ok('話者: この PC で動かせなければ、stopped の voice は cloud（送るかは画面が聞く）', d.sent.find(m => m.t === 'stopped')?.voice === 'cloud' && !material.length);
    await d.say({ t: 'diarize', id: 'd3', split: 'them', rows: cloudRows, mic: 'keep', pc: true, voices: null, cloud: true, consent: true });
    const sentUp = d.sent.find(m => m.t === 'diarized' && m.id === 'd3');
    t.ok('話者: 同意すると録った音を送って分け、相手だけのときは PC の音の声だけを使う',
      material.length === 1 && material[0].items.length === 3 && material[0].items.every(item => item.bytes > 0) && material[0].sources.join() === 'system'
      && sentUp?.plan.assign.r1 === 'p1' && sentUp.plan.assign.r2 === 'p2' && sentUp.voices?.model === CLOUD_VOICE_MODEL && sentUp.voices.dim === CLOUD_DIM);
    t.ok('話者: 送った後は音を捨てる', d.logs.some(l => l.event === 'notes.voice_audio_dropped' && l.reason === 'diarized'));
    await d.say({ t: 'diarize', id: 'd4', split: 'them', rows: cloudRows, mic: 'keep', pc: true, voices: sentUp?.voices, cloud: true, consent: true });
    t.ok('話者: 送るのは 1 回だけ（もう一度送ろうとしても、サーバーが断る）', d.sent.find(m => m.id === 'd4')?.code === 'cloud' && material.length === 1);
    d.session.close();

    // 同意の印が無い・送る提案を出していない（PC の中で分けられた）なら、画面が cloud: true を送ってきてもサーバーが送らない
    const unasked = make({ voiceprint: fakeVoiceprint({ ok: false }), voices: store, clients: { stt: fakeStt(), cloud } });
    const unaskedRows = await record(unasked);
    await unasked.say({ t: 'diarize', id: 'u1', split: 'them', rows: unaskedRows, mic: 'keep', pc: true, voices: null, cloud: true });
    t.ok('話者: 同意の印（consent）が無ければ送らず、音も捨てる', unasked.sent.find(m => m.id === 'u1')?.code === 'cloud' && material.length === 1
      && unasked.logs.some(l => l.event === 'notes.voice_audio_dropped' && l.reason === 'failed'));
    unasked.session.close();
    const local = make({ voiceprint: fakeVoiceprint(), voices: store, clients: { stt: fakeStt(), cloud } });
    const localRows = await record(local);
    await local.say({ t: 'diarize', id: 'u2', split: 'them', rows: localRows, mic: 'keep', pc: true, voices: null, cloud: true, consent: true });
    t.ok('話者: 止めた答えが cloud でなければ、同意の印があっても送らない', local.sent.find(m => m.t === 'stopped')?.voice === 'ok'
      && local.sent.find(m => m.id === 'u2')?.code === 'cloud' && material.length === 1);
    local.session.close();

    // 送るかの答えが CLOUD_HOLD_MS（10 分）来なければ、音を捨てる（時計の代わりに、止めたときに仕掛けたタイマーを試験で起こす）
    const realSetTimeout = globalThis.setTimeout;
    let holdFire = null;
    globalThis.setTimeout = (fn, ms, ...rest) => {
      if (ms === CLOUD_HOLD_MS) { holdFire = fn; return realSetTimeout(() => {}, 0); }
      return realSetTimeout(fn, ms, ...rest);
    };
    let heldRows;
    const held = make({ voiceprint: fakeVoiceprint({ ok: false }), voices: store, clients: { stt: fakeStt(), cloud } });
    try { heldRows = await record(held); } finally { globalThis.setTimeout = realSetTimeout; }
    t.ok(`話者: 送る提案を出したら、答えを待つ上限（${CLOUD_HOLD_MS / 60_000} 分）のタイマーを仕掛ける`, CLOUD_HOLD_MS === 10 * 60_000 && typeof holdFire === 'function'
      && held.sent.find(m => m.t === 'stopped')?.voice === 'cloud');
    holdFire?.();
    await held.say({ t: 'diarize', id: 'h1', split: 'them', rows: heldRows, mic: 'keep', pc: true, voices: null, cloud: true, consent: true });
    t.ok('話者: 上限を過ぎたら音を捨て、後から同意しても送らない', held.logs.some(l => l.event === 'notes.voice_audio_dropped' && l.reason === 'timeout')
      && held.sent.find(m => m.id === 'h1')?.code === 'empty' && material.length === 1);
    held.session.close();

    // 「送らない」と答えたら、すぐ音を捨てる
    const declined = make({ voiceprint: fakeVoiceprint({ ok: false }), voices: store, clients: { stt: fakeStt(), cloud } });
    const declinedRows = await record(declined);
    await declined.say({ t: 'cloud-decline' });
    t.ok('話者: 送らないと答えると、送るための音をすぐ捨てる', declined.logs.some(l => l.event === 'notes.voice_audio_dropped' && l.reason === 'declined'));
    await declined.say({ t: 'diarize', id: 'd7', split: 'them', rows: declinedRows, mic: 'keep', pc: true, voices: null, cloud: true, consent: true });
    t.ok('話者: 断った後に送ろうとしても、サーバーが断る（送らない）', declined.sent.find(m => m.id === 'd7')?.code === 'cloud' && material.length === 1);
    declined.session.close();

    // 相手だけ（split: them）の録音は、マイクの音を初めから持たない
    const them = make({ voiceprint: fakeVoiceprint({ ok: false }), voices: store, clients: { stt: fakeStt(), cloud } });
    const themRows = await record(them, { hello: { split: 'them' } });
    await them.say({ t: 'diarize', id: 'd8', split: 'them', rows: themRows, mic: 'keep', pc: true, voices: null, cloud: true, consent: true });
    t.ok('話者: 相手だけのときは、送るための音を PC の音の分だけ持つ', material.length === 2&& material[1].items.length === 2 && material[1].items.every(item => item.source === 'system'), JSON.stringify(material[1]));
    them.session.close();

    // 子プロセスが落ちても録音は続き、持っていた音で OpenRouter へ送る提案に回る
    const crashed = make({ voiceprint: fakeVoiceprint({ crash: true }), voices: store, clients: { stt: fakeStt(), cloud } });
    const crashedRows = await record(crashed);
    t.ok('話者: 特徴取りが落ちても行は返り、stopped の voice は cloud', crashedRows.length === 3 && crashed.sent.find(m => m.t === 'stopped')?.voice === 'cloud'
      && crashed.logs.some(l => l.event === 'notes.voice_failed' && l.code === 'crash'));
    crashed.session.close();

    // PC の中で間に合っていると分かったら（VOICE_PROVEN_ROWS 行）、送るための音を持ち続けない
    const fast = make({ voiceprint: fakeVoiceprint(), voices: store, clients: { stt: fakeStt(), cloud } });
    const takes = Array.from({ length: VOICE_PROVEN_ROWS + 1 }, (_, i) => [i % 2, i % 2 ? 0.5 : 0.2]);
    await record(fast, { takes });
    const provenAt = fast.logs.findIndex(l => l.event === 'notes.voice_audio_dropped' && l.reason === 'proven');
    const stoppedAt = fast.logs.findIndex(l => l.event === 'notes.voice_settled');
    t.ok(`話者: ${VOICE_PROVEN_ROWS} 行を境の内で取れたら、分け方を決める前に音を捨てる`, provenAt >= 0 && provenAt < stoppedAt
      && fast.sent.find(m => m.t === 'stopped')?.voice === 'ok', JSON.stringify(fast.logs.map(l => l.event)));
    fast.session.close();

    // 送れない（キーが無い）なら、初めから音を持たない
    const keyless = make({ voiceprint: fakeVoiceprint({ ok: false }), voices: store, hello: { config: null } });
    await record(keyless);
    t.ok('話者: OpenRouter へ送れない PC では音を持たず、voice は none', keyless.sent.find(m => m.t === 'stopped')?.voice === 'none');
    keyless.session.close();

    const none = make();
    const plain = await record(none);
    t.ok('話者: 分ける部品が無ければ voice は none、行に印は付かない', none.sent.find(m => m.t === 'stopped')?.voice === 'none' && plain.every(r => r.vid === undefined));
    none.session.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // ---- 録っている間に持つ量の上限: 送るための音は CLOUD_KEEP_MS（90 分）まで、特徴取りの待ちは VOICE_QUEUE_MAX_MS（10 分）まで
  {
    const fiveMin = { pcm: new Uint8Array(5 * 60_000 * 32), startMs: 0, endMs: 5 * 60_000 };   // 同じ受け口を何度も渡す（メモリーを食わない）
    const keepLogs = [];
    const kept = createVoiceTrack({ voiceprint: null, now: Date.now, log: (event, data) => keepLogs.push({ event, ...data }), keep: new Set(['system']) });
    for (let i = 0; i < 18; i++) kept.take('system', fiveMin);
    const full = kept.audio.size;
    kept.take('system', fiveMin);
    const afterCap = kept.audio.size;
    kept.take('system', fiveMin);
    t.ok('上限: 送るための音は 90 分まで持ち、越えたら持っていた音ごと捨て、以後も持たない', CLOUD_KEEP_MS === 90 * 60_000 && full === 18 && afterCap === 0 && kept.audio.size === 0
      && keepLogs.filter(l => l.event === 'notes.voice_audio_dropped' && l.reason === 'cap').length === 1, JSON.stringify({ full, afterCap, logs: keepLogs }));
    kept.close();

    const queueLogs = [];
    let embeds = 0;
    const neverReady = { model: 'fake', dim: 4, ready: () => new Promise(() => {}), embed: async () => { embeds++; return null; } };
    const queued = createVoiceTrack({ voiceprint: neverReady, now: Date.now, log: (event, data) => queueLogs.push({ event, ...data }), keep: new Set() });
    queued.take('mic', fiveMin);
    queued.take('mic', fiveMin);
    const atLimit = queueLogs.some(l => l.event === 'notes.voice_failed');
    queued.take('mic', fiveMin);
    queued.take('mic', fiveMin);
    t.ok('上限: 特徴取りの待ちが 10 分ぶんを越えたら、待ちを捨ててこの録音では PC の中で分けるのをやめる', VOICE_QUEUE_MAX_MS === 10 * 60_000 && !atLimit
      && queueLogs.filter(l => l.event === 'notes.voice_failed' && l.code === 'backlog').length === 1 && embeds === 0, JSON.stringify(queueLogs));
    queued.close();
  }

  // ---- 声の特徴のモデル: 決まった出どころから取り、sha256 を確かめてから置く（リポジトリには入れない）
  const modelDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-voice-model-'));
  try {
    const body = Buffer.from('fake onnx model bytes');
    const model = { ...VOICE_MODEL, file: 'fake.onnx', url: 'https://example.invalid/fake.onnx', sha256: createHash('sha256').update(body).digest('hex'), dim: 4 };
    let fetches = 0;
    const serve = bytes => async (url) => { fetches++; return { ok: url === model.url, status: 200, body: [bytes] }; };
    let code = null;
    try { await ensureModel({ dir: modelDir, model, fetch: serve(Buffer.from('tampered')) }); } catch (error) { code = error.code; }
    t.ok('モデル: 確かめが合わなければ置かない（途中のファイルも残さない）', code === 'checksum' && fs.readdirSync(modelDir).length === 0);
    const placed = await ensureModel({ dir: modelDir, model, fetch: serve(body) });
    await ensureModel({ dir: modelDir, model, fetch: serve(body) });
    t.ok('モデル: 合えば置き、次からは取りに行かない', placed === path.join(modelDir, 'fake.onnx') && fetches === 2);

    // 部品は子プロセス（voiceprint-runner.mjs）で動かす。試験では sherpa-onnx-node と同じ形の偽物（tests/lib/fake-sherpa.cjs）を読ませる
    const fakeModule = fileURLToPath(new URL('../lib/fake-sherpa.cjs', import.meta.url));
    const vp = createVoiceprint({ dir: modelDir, model, fetch: serve(body), module: fakeModule, idleMs: 100 });
    try {
      const ok = await vp.ready();
      const e = await vp.embed(new Uint8Array(3200));
      t.ok('モデル: 子プロセスで読み込めたら、行の特徴を長さ 1 にそろえて返す', ok && vp.state === 'ready' && Math.abs(e?.[0] - 0.6) < 1e-6 && Math.abs(e?.[1] - 0.8) < 1e-6);
      t.ok('モデル: 短すぎて取れない行は null', (await vp.embed(new Uint8Array(100))) === null);
      await until(() => vp.state === 'idle', 3000);
      const again = await vp.embed(new Uint8Array(3200));
      t.ok('モデル: しばらく使わなければ子を止め、次に使うときに起こし直す', again !== null && vp.state === 'ready');
      // ネイティブの部品の中で落ちる（偽物は最初の音が -32768 ならプロセスごと終わる）
      const poison = new Uint8Array(3200); poison[0] = 0x00; poison[1] = 0x80;
      let crash = null;
      try { await vp.embed(poison); } catch (error) { crash = error.code; }
      t.ok('モデル: 子プロセスが落ちても、このプロセス（サーバー）は落ちず、embed が crash で失敗する', crash === 'crash' && vp.state === 'unavailable');
      t.ok('モデル: 落ちた後はしばらく試し直さない（使わない = OpenRouter へ切り替える）', !(await vp.ready()) && (await vp.embed(new Uint8Array(3200))) === null);
    } finally { vp.close(); }

    // 1 行の特徴取りが固まる（偽物は最初の音が 16384 なら返さない）→ 時間切れで子を止め、理由は slow のまま（crash に上書きしない）
    const slowLogs = [];
    const stuck = createVoiceprint({ dir: modelDir, model, fetch: serve(body), module: fakeModule, embedLimitMs: 500, log: (event, data) => slowLogs.push({ event, ...data }) });
    try {
      await stuck.ready();
      const hang = new Uint8Array(3200); hang[0] = 0x00; hang[1] = 0x40;
      let slow = null;
      try { await stuck.embed(hang); } catch (error) { slow = error.code; }
      const stopped = await until(() => stuck.state === 'unavailable', 5000);
      const reasons = slowLogs.filter(l => l.event === 'voiceprint.unavailable').map(l => l.code);
      t.ok('モデル: 特徴取りが時間切れなら子を止め、理由は slow（止めた子の終わりを crash と書き直さない）', slow === 'slow' && stopped && reasons.join() === 'slow', JSON.stringify({ slow, state: stuck.state, reasons }));
    } finally { stuck.close(); }

    // 部品を読めない OS では、モデル（約 28 MB）を取りに行かない
    const emptyDir = path.join(modelDir, 'empty');
    const before = fetches;
    const broken = createVoiceprint({ dir: emptyDir, model, fetch: serve(body), module: path.join(modelDir, 'no-such-module.cjs') });
    t.ok('モデル: 部品を読めなければ使わない（呼ぶ側は OpenRouter へ切り替えられる）', !(await broken.ready()) && broken.state === 'unavailable' && (await broken.embed(new Uint8Array(3200))) === null);
    t.ok('モデル: 部品を先に確かめ、読めなければモデルを取りに行かない', fetches === before && !fs.existsSync(emptyDir));
    broken.close();
  } finally {
    fs.rmSync(modelDir, { recursive: true, force: true });
  }

  // ---- OpenRouter へ送る長い録音: 8 分ずつに切り、隣を重ね、重なった行で話し手をつなぐ
  {
    const row = (id, ms) => ({ id, pcm: new Uint8Array(Math.round(ms * 32)) });
    const rows = Array.from({ length: 40 }, (_, i) => row(`r${i}`, 29_700));   // 30 秒ずつ（間 0.3 秒を足すと 30 秒）× 40 = 20 分
    const chunks = cloudChunks(rows, { maxMs: 8 * 60_000, overlapMs: 60_000 });
    const span = chunk => chunk.reduce((sum, r) => sum + r.pcm.length / 32 + 300, 0);
    t.ok('長い録音: 1 回に送る長さは 8 分以内に切る', chunks.length >= 3 && chunks.every(chunk => span(chunk) <= 8 * 60_000), JSON.stringify(chunks.map(c => c.length)));
    t.ok('長い録音: 隣どうしは 1 分ぶん（2 行）重ね、全部の行を送る', chunks.slice(1).every((chunk, i) => chunks[i].slice(-2).map(r => r.id).join() === chunk.slice(0, 2).map(r => r.id).join())
      && new Set(chunks.flat().map(r => r.id)).size === rows.length);
    const huge = cloudChunks([row('big', 20 * 60_000)], { maxMs: 8 * 60_000, overlapMs: 60_000 });
    t.ok('長い録音: 1 行が長すぎるときは頭だけ送る', huge.length === 1 && huge[0][0].pcm.length / 32 <= 8 * 60_000 - 300);

    const global = new Map();
    let count = 0;
    linkSpeakers(global, new Map([['a', '0'], ['b', '1'], ['c', '0']]), () => count++);
    // 次の切れ目では上流の番号が入れ替わっている（0 と 1 が逆）。重なった行 b・c で前の話し手につなぐ
    linkSpeakers(global, new Map([['b', '0'], ['c', '1'], ['d', '1'], ['e', '2']]), () => count++);
    t.ok('長い録音: 切れ目ごとの話し手の番号を、重なった行の多数決でつなぐ（新しい人は新しい番号）',
      global.get('a') === global.get('c') && global.get('d') === global.get('a') && global.get('b') !== global.get('a') && global.get('e') === 2 && count === 3, JSON.stringify([...global]));
  }

  // ---- 声の特徴のファイルの整理（どのブロックにも指されていないファイルを、録った PC で消す）
  {
    const sweepDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-notes-sweep-'));
    try {
      const clock = { at: Date.now() };
      const store = createVoicesStore({ dir: sweepDir, now: () => clock.at });
      const info = { model: 'fake', dim: 4 };
      const voice = { e: Float32Array.from([1, 0, 0, 0]), l: 0.1, d: 100 };
      const owner = { place: 'pc', page: 'p1', block: 'b1' };
      const gone = store.write(info, new Map([['r1', voice]]), null, owner);
      const kept = store.write(info, new Map([['r1', voice]]), null, owner);
      const unknown = store.write(info, new Map([['r1', voice]]), null, null);
      fs.writeFileSync(path.join(sweepDir, '.stale.part'), 'x');
      const verdicts = { [gone]: false, [kept]: true, [unknown]: null };
      const seen = [];
      const isReferenced = (item) => { seen.push(item); return verdicts[item.ref]; };
      const fresh = await store.sweep({ isReferenced });
      t.ok('整理: 書いたばかりのファイルは確かめない', fresh.checked === 0 && !seen.length);
      clock.at += SWEEP_GRACE_MS + 1000;
      const first = await store.sweep({ isReferenced });
      t.ok('整理: 指されていないと初めて分かっても、すぐは消さない（取り消しが効く間は残す）', first.checked === 3 && first.removed === 0 && store.has(gone)
        && JSON.stringify(seen.find(item => item.ref === gone)?.owner) === JSON.stringify(owner) && seen.find(item => item.ref === unknown)?.owner === null);
      t.ok('整理: 古い書きかけ（.part）は消す', !fs.existsSync(path.join(sweepDir, '.stale.part')));
      clock.at += SWEEP_GRACE_MS;
      const second = await store.sweep({ isReferenced });
      t.ok('整理: 指されていない状態が続いたら消す。指されている・分からないファイルは残す', second.removed === 1 && !store.has(gone) && store.has(kept) && store.has(unknown));
      // 一度指されたら数え直す（取り消しで戻ったブロック）
      verdicts[kept] = false;
      await store.sweep({ isReferenced });
      verdicts[kept] = true;
      await store.sweep({ isReferenced });
      verdicts[kept] = false;
      clock.at += SWEEP_GRACE_MS;   // 初めに指されていないと分かった時から数えれば消える長さ
      const third = await store.sweep({ isReferenced });
      t.ok('整理: 間に一度でも指されたら、指されていない期間は数え直す', third.removed === 0 && store.has(kept));
      const throwing = await store.sweep({ isReferenced: () => { throw new Error('db'); } });
      t.ok('整理: 確かめに失敗したファイルは消さない', throwing.removed === 0 && store.has(kept) && store.has(unknown));
    } finally {
      fs.rmSync(sweepDir, { recursive: true, force: true });
    }

    const ref1 = '11111111-1111-4111-8111-111111111111', ref2 = '22222222-2222-4222-8222-222222222222';
    const blocks = [
      { type: 'notetaker', attrs: { voices: { v: 1, ref: ref1 } } },
      { type: 'column', content: [{ type: 'notetaker', attrs: { voices: JSON.stringify({ v: 1, ref: ref2 }) } }] },
      { type: 'notetaker', attrs: { voices: { ref: '../x' } } },
      { type: 'paragraph', attrs: { voices: { ref: '33333333-3333-4333-8333-333333333333' } } },
    ];
    t.ok('整理: ページの本文から、ノートテイカーの置き場所を入れ子・文字の形も含めて集める（形の違う ref・ほかのブロックは拾わない）',
      [...voicesRefsOfBlocks(blocks)].sort().join() === [ref1, ref2].join());

    // 消してよい（false）は「この PC で書いたファイルが、全部読めたこの PC のどこにも指されていない」ときだけ。少しでも分からなければ null
    const pcOwner = { place: 'pc', page: 'p1', block: 'b1' };
    const complete = voicesReferenceCheck({ refs: new Set([ref1]), complete: true });
    const partial = voicesReferenceCheck({ refs: new Set([ref1]), complete: false });
    const cases = {
      'この PC のページが指している': [complete({ ref: ref1, owner: pcOwner }), true],
      '読めないページがあっても、見つかれば指されている': [partial({ ref: ref1, owner: null }), true],
      'この PC で書き、全部読めたこの PC のどこにも無い': [complete({ ref: ref2, owner: pcOwner }), false],
      'この PC で書いたが、読めないページがあった': [partial({ ref: ref2, owner: pcOwner }), null],
      'Plus のページで書いた（Plus のゴミ箱は読めない）': [complete({ ref: ref2, owner: { place: 'plus', page: 'p1', block: 'b1' } }), null],
      'ほかのワークスペース（Plus のテナント）で書いた': [complete({ ref: ref2, owner: { place: 'plus', page: 'p1', block: 'b1', tenant: 'team-2' } }), null],
      'owner が無い（古いファイル・pin したファイル）': [complete({ ref: ref2, owner: null }), null],
    };
    const wrong = Object.entries(cases).filter(([, [got, want]]) => got !== want).map(([label, [got]]) => `${label}: ${got}`);
    t.ok('整理: 判定は pc・plus・ほかのワークスペース・owner 無し・読めないページありで分かれ、消してよいのは pc で全部読めたときだけ', !wrong.length, wrong.join(' / '));

    // Plus へ出ていく ref は、どの形（ブロックの並び・JSON の文字列・Markdown）で書いても拾える
    const upper = ref2.toUpperCase();
    const found = voicesRefsIn({ pageId: 'p', edits: [{ op: 'insert', blocks: [{ type: 'notetaker', attrs: { voices: { v: 1, ref: ref1 } } }] }], text: `x ${JSON.stringify({ voices: { ref: upper } })}`, bytes: new Uint8Array(4) });
    t.ok('pin: Plus へ書く中身から、入れ子・JSON の文字列の中の ref も拾う（大文字は小文字にそろえる）', found.has(ref1) && found.has(ref2) && found.size === 2, JSON.stringify([...found]));

    const pinDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-notes-pin-'));
    try {
      const clock = { at: Date.now() };
      const store = createVoicesStore({ dir: pinDir, now: () => clock.at });
      const info = { model: 'fake', dim: 4 };
      const voice = { e: Float32Array.from([1, 0, 0, 0]), l: 0.1, d: 100 };
      const pinned = store.write(info, new Map([['r1', voice]]), null, pcOwner);
      const orphan = store.write(info, new Map([['r1', voice]]), null, pcOwner);
      const before = store.read(pinned, info);
      t.ok('pin: owner を外して書き直す（特徴はそのまま）。無いファイル・形の違う ref は false', store.pin(pinned) && !('owner' in JSON.parse(fs.readFileSync(path.join(pinDir, `${pinned}.json`), 'utf8')))
        && store.read(pinned, info).get('r1')?.e[0] === before.get('r1')?.e[0] && store.pin(pinned) && !store.pin('00000000-0000-4000-8000-000000000000') && !store.pin('../x'));
      // どこにも指されていなくても、pin したファイルは消えない。pin していない pc のファイルは消える
      const isReferenced = voicesReferenceCheck({ refs: new Set(), complete: true });
      clock.at += SWEEP_GRACE_MS + 1000;
      await store.sweep({ isReferenced });
      clock.at += SWEEP_GRACE_MS;
      const result = await store.sweep({ isReferenced });
      t.ok('pin: pin したファイルは整理で消えず、本当に誰も指していない pc のファイルは消える', result.removed === 1 && store.has(pinned) && !store.has(orphan));
    } finally {
      fs.rmSync(pinDir, { recursive: true, force: true });
    }
  }
}
