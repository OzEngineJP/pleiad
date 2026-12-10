// ノートテイカーのサーバー側（core/voice/notes-session.mjs・access.mjs）: hello・チャンネルの振り分け・上限（1 回・1 日・同時に 2 本）・要約と回数の上限・入口の許可
import { createNotesSession, NOTES_DAILY_MINUTES, NOTES_SESSION_MINUTES, NOTES_SUMMARY_PER_CONNECTION, NOTES_SUMMARY_PER_DAY } from '../../core/voice/notes-session.mjs';
import { notesAllowed, voiceAllowed } from '../../core/voice/access.mjs';
import { toneFrame } from '../lib/fake-openrouter.mjs';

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

function make({ usage = fakeUsage(), clients = { stt: fakeStt() }, clock = { at: 1_700_000_000_000 }, tickMs = 10, hello = {} } = {}) {
  const sent = [];
  let closed = 0;
  const session = createNotesSession({
    send: (o) => sent.push(o), close: () => { closed++; }, now: () => clock.at, tickMs, clients,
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
}
