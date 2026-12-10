// ノートテイカーのサーバー側（core/voice/notes-session.mjs・access.mjs）: hello・チャンネルの振り分け・上限（1 回・1 日・同時に 2 本）・要約と回数の上限・入口の許可
import { createNotesSession, NOTES_DAILY_MINUTES, NOTES_SESSION_MINUTES, NOTES_SUMMARY_PER_CONNECTION, NOTES_SUMMARY_PER_DAY } from '../../core/voice/notes-session.mjs';
import { notesAllowed, voiceAllowed } from '../../core/voice/access.mjs';
import { toneFrame } from '../lib/fake-openrouter.mjs';
import { CLOUD_DIM, CLOUD_VOICE_MODEL } from '../../core/voice/notes-cloud.mjs';
import { createVoicesStore } from '../../core/voice/notes-voices.mjs';
import { createVoiceprint, ensureModel, VOICE_MODEL } from '../../core/voice/voiceprint.mjs';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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
const fakeVoiceprint = ({ ok = true } = {}) => ({
  model: 'fake', dim: 4, calls: 0,
  ready: async () => ok,
  embed(pcm) {
    this.calls++;
    const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    let peak = 0;
    for (let i = 0; i + 1 < pcm.byteLength; i += 2) peak = Math.max(peak, Math.abs(view.getInt16(i, true)));
    const level = peak / 32767;
    return Float32Array.from(level > 0.65 ? [0, 1, 0, 0] : level > 0.3 ? [1, 0, 0, 0] : [0, 0, 1, 0]);
  },
});

function make({ usage = fakeUsage(), clients = { stt: fakeStt() }, clock = { at: 1_700_000_000_000 }, tickMs = 10, hello = {}, voiceprint = null, voices = null } = {}) {
  const sent = [];
  let closed = 0;
  const session = createNotesSession({
    send: (o) => sent.push(o), close: () => { closed++; }, now: () => clock.at, tickMs, clients, voiceprint, voices,
    hello: async () => ({ settings: { language: 'auto', sttModel: 'fake', sttFallbackModel: '' }, config: { kind: 'key' }, uiLang: 'ja', usage, todayNotesSeconds: (await usage.today()).notesSeconds, ...hello }),
  });
  const say = (o) => session.onMessage(JSON.stringify(o), false);
  return { session, sent, say, usage, clock, get closed() { return closed; } };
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

  // ---- 要約
  {
    const calls = [];
    const clients = { stt: fakeStt(), summarize: async (config, input) => { calls.push(input); return { v: 1, model: 'fake', at: 1, sections: [] }; } };
    const a = make({ clients });
    await a.say({ t: 'hello', transcribe: false });
    await a.say({ t: 'summarize', id: 's1', input: { rows: [{ id: 'r1', at: 0, speaker: 'me', text: 'こんにちは', extra: 'x'.repeat(10) }, { nope: 1 }], names: { me: '私' }, memo: [{ text: 'メモ' }, 3],
      language: 'zz-bad', format: 'weird', durationMs: 90_000, secret: 'x' } });
    const reply = a.sent.find(m => m.t === 'summary');
    t.ok('要約: 結果を id 付きで返す', reply?.id === 's1' && reply.summary.v === 1);
    t.ok('要約: 画面から来た材料は決まった形に整えて渡す（知らない項目・形の違う行は捨て、形式・言語は既定に戻す）',
      calls[0].rows.length === 1 && !('extra' in calls[0].rows[0]) && !('secret' in calls[0]) && calls[0].memo.length === 1 && calls[0].format === 'auto' && calls[0].language === 'ja' && calls[0].durationMs === 90_000);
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
  const record = async (a) => {
    await a.say({ t: 'hello', transcribe: true });
    for (const [channel, amplitude] of [[0, 0.2], [1, 0.5], [1, 0.8]]) {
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
    a.session.close();

    // 録った後に選び直す: 録らない接続でも、置き場所の特徴でマイクの行だけを分け直せる
    const b = make({ voiceprint: fakeVoiceprint(), voices: store });
    await b.say({ t: 'diarize', id: 'early', split: 'all', rows, voices: done?.voices });
    t.ok('話者: hello の前の diarize は受けない', !b.sent.length);
    await b.say({ t: 'hello', transcribe: false });
    await b.say({ t: 'diarize', id: 'd2', split: 'all', rows: rows.map(r => ({ ...r, vid: undefined, old: true })), mic: 'fresh', pc: false, voices: done?.voices });
    const again = b.sent.find(m => m.t === 'diarized' && m.id === 'd2');
    t.ok('話者: 置き場所の特徴から分け直し、同じ置き場所を返す（PC の音の行は変えない）', again?.plan.assign.r0 === 'm1' && !('r1' in again.plan.assign) && again.voices?.ref === done?.voices?.ref);
    await b.say({ t: 'voices-delete', ref: done?.voices?.ref });
    t.ok('話者: 消すと置き場所のファイルが無くなり、消した返事を返す', !fs.existsSync(file) && b.sent.some(m => m.t === 'voices-deleted' && m.ref === done?.voices?.ref));
    b.session.close();

    const c = make({ voiceprint: fakeVoiceprint(), voices: store });
    await c.say({ t: 'voices-delete', ref: '../../etc/passwd' });
    t.ok('話者: 形の違う置き場所は消さない（道の外へ出ない）', !c.sent.length);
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
    await d.say({ t: 'diarize', id: 'd3', split: 'them', rows: cloudRows, mic: 'keep', pc: true, voices: null, cloud: true });
    const sentUp = d.sent.find(m => m.t === 'diarized' && m.id === 'd3');
    t.ok('話者: 同意すると録った音を送って分け、相手だけのときは PC の音の声だけを使う',
      material.length === 1 && material[0].items.length === 3 && material[0].items.every(item => item.bytes > 0) && material[0].sources.join() === 'system'
      && sentUp?.plan.assign.r1 === 'p1' && sentUp.plan.assign.r2 === 'p2' && sentUp.voices?.model === CLOUD_VOICE_MODEL && sentUp.voices.dim === CLOUD_DIM);
    await d.say({ t: 'diarize', id: 'd4', split: 'them', rows: cloudRows, mic: 'keep', pc: true, voices: sentUp?.voices, cloud: true });
    t.ok('話者: 送った後は音を捨てる（もう一度送ろうとしても材料が無い）', d.sent.find(m => m.id === 'd4')?.code === 'empty' && material.length === 1);
    d.session.close();

    const none = make();
    const plain = await record(none);
    t.ok('話者: 分ける部品が無ければ voice は none、行に印は付かない', none.sent.find(m => m.t === 'stopped')?.voice === 'none' && plain.every(r => r.vid === undefined));
    none.session.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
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

    const extractor = { dim: 4, createStream: () => ({ acceptWaveform() {}, inputFinished() {} }), isReady: () => true, compute: () => Float32Array.from([3, 4, 0, 0]) };
    const vp = createVoiceprint({ dir: modelDir, model, fetch: serve(body), load: () => ({ SpeakerEmbeddingExtractor: function () { return extractor; } }) });
    const ok = await vp.ready();
    const e = vp.embed(new Uint8Array(3200));
    t.ok('モデル: 読み込めたら、行の特徴を長さ 1 にそろえて返す', ok && vp.state === 'ready' && Math.abs(e[0] - 0.6) < 1e-6 && Math.abs(e[1] - 0.8) < 1e-6);
    const broken = createVoiceprint({ dir: modelDir, model, fetch: serve(body), load: () => { throw new Error('no native module'); } });
    t.ok('モデル: 部品を読めなければ使わない（呼ぶ側は OpenRouter へ切り替えられる）', !(await broken.ready()) && broken.state === 'unavailable' && broken.embed(new Uint8Array(3200)) === null);
  } finally {
    fs.rmSync(modelDir, { recursive: true, force: true });
  }
}
