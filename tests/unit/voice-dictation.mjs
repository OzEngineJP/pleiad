// 音声入力の文字を整える（core/voice/dictate-polish.mjs・dictate-context.mjs・dictate-session.mjs。承認済み 2026-12-28）。
// 本物の OpenRouter は呼ばない（呼び出しと聞き取りは差し替え）。
import { createDictateSession } from '../../core/voice/dictate-session.mjs';
import { POLISH_MAX_CHARS, acceptPolished, createPolisher } from '../../core/voice/dictate-polish.mjs';
import { MAX_DICTATION_CONTEXT, dictationMentions, dictationPlace, readDictationContext } from '../../core/voice/dictate-context.mjs';
import { callReply, polishReply } from '../../core/bots/call-reply.mjs';
import { normalizeVoiceSettings } from '../../core/voice/settings.mjs';
import { draftPlace, feedDraftKey, threadDraftKey } from '../../web/channels/ch-attach-model.mjs';
import { changedSpans } from '../../web/voice/dictation-diff.mjs';
import { toneFrame } from '../lib/fake-openrouter.mjs';

export const name = 'voice-dictation';
export const title = '音声入力の文字を整える: 先回りの使い回し・2 秒の打ち切り・失敗は元の文字・打って止めた・設定オフ・キー無し・古い画面・文脈の境界・ログに本文を残さない';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 3000) { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(5); } return fn(); }
const ROUTE = { endpoint: { kind: 'openrouter', baseUrl: 'https://example.invalid', authorization: async () => 'Bearer x' } };

/** 呼び出しを手で解く偽の整え役 */
function fakeRequest() {
  const calls = [];
  const request = (args) => new Promise((resolve, reject) => {
    const text = JSON.parse(args.messages[1].content).transcript;
    calls.push({ text, args, done: (out = `${text}。`, finish = 'stop') => resolve({ text: out, finish }), fail: (error) => reject(error) });
  });
  return { calls, request };
}

async function scheduler(t) {
  {
    const { calls, request } = fakeRequest();
    const logs = [];
    const p = createPolisher({ route: ROUTE, context: { title: '秘密の題' }, request, log: (line, fields) => logs.push([line, fields]) });
    p.update('一つ目の言葉');
    await waitFor(() => calls.length === 1);
    p.update('一つ目の言葉二つ目');
    p.update('一つ目の言葉二つ目三つ目');
    await sleep(20);
    t.ok('走っている間は呼び足さない（1 本だけ）', calls.length === 1);
    calls[0].done();
    await waitFor(() => calls.length === 2);
    t.ok('終わったら最新の全文でもう 1 回（途中の版は呼ばない）', calls[1].text === '一つ目の言葉二つ目三つ目');
    calls[1].done();
    await sleep(10);
    p.update('一つ目の言葉二つ目三つ目');
    p.stopBy(Date.now() + 2000);
    t.ok('最新の全文の結果があれば、停止したときに呼び直さずすぐ使う', await p.finish('一つ目の言葉二つ目三つ目') === '一つ目の言葉二つ目三つ目。' && calls.length === 2);
    t.ok('文脈は本文へ入り、ログには話した文字も文脈も整えた文も出ない', calls[0].args.messages[1].content.includes('秘密の題')
      && logs.length > 0 && !/秘密の題|言葉|三つ目/.test(JSON.stringify(logs)));
  }
  {
    const { calls, request } = fakeRequest();
    const p = createPolisher({ route: ROUTE, context: new Promise(() => {}), request });
    p.update('文脈が遅い');
    await waitFor(() => calls.length === 1);
    t.ok('文脈が集め終わっていなくても待たずに呼ぶ', !('context' in JSON.parse(calls[0].args.messages[1].content)));
    const started = Date.now();
    p.stopBy(Date.now() + 60);
    t.ok('期限までに返らなければ null（元の文字）', await p.finish('文脈が遅い') === null && Date.now() - started < 1000);
    p.update('文脈が遅い続き');
    calls[0].done();
    await sleep(20);
    t.ok('期限を過ぎたら、もう呼ばない', calls.length === 1);
  }
  {
    const { calls, request } = fakeRequest();
    const p = createPolisher({ route: ROUTE, context: null, request });
    p.update('古い文');
    await waitFor(() => calls.length === 1);
    p.stopBy(Date.now() + 2000);
    const done = p.finish('古い文と新しい文');
    calls[0].done();
    await waitFor(() => calls.length === 2);
    calls[1].done();
    t.ok('停止のときに古い版が走っていれば、切らずに終わりを待ってから最新の全文を呼ぶ', await done === '古い文と新しい文。' && !calls[0].args.signal?.aborted);
  }
  {
    const { calls, request } = fakeRequest();
    const limits = [];
    const route = { ...ROUTE, endpoint: { ...ROUTE.endpoint, refreshAccount: async () => limits.push('refresh') }, noteLimit: (date) => limits.push(date) };
    const p = createPolisher({ route, context: null, request });
    p.stopBy(Date.now() + 2000);
    const done = p.finish('失敗する文');
    await waitFor(() => calls.length === 1);
    calls[0].fail(Object.assign(new Error('limit'), { code: 'credit_exhausted', resetAt: '2027-01-01T00:00:00Z' }));
    t.ok('通信の失敗・上限は null（元の文字）で、上限は通話の返事と同じに覚える', await done === null && limits.join() === '2027-01-01T00:00:00Z,refresh');
    p.update('失敗する文');
    await sleep(10);
    t.ok('同じ文では呼び直さない', calls.length === 1);
  }
  for (const [label, route] of [['キー無し', { fallback: { reason: 'key' } }], ['上限中', { ...ROUTE, fallback: { reason: 'limit' } }], ['支払い先が読めない', Promise.reject(new Error('x'))]]) {
    const { calls, request } = fakeRequest();
    const p = createPolisher({ route, context: null, request });
    p.stopBy(Date.now() + 500);
    t.ok(`${label}は呼ばずに null`, await p.finish('話した文') === null && calls.length === 0);
  }
  {
    const { calls, request } = fakeRequest();
    const p = createPolisher({ route: ROUTE, context: null, request });
    p.stopBy(Date.now() + 500);
    t.ok('長すぎる文と空は呼ばない', await p.finish('あ'.repeat(POLISH_MAX_CHARS + 1)) === null && await p.finish('  ') === null && calls.length === 0);
  }
  const source = 'えーと明日の打ち合わせは午後三時からにしてくださいあの場所は前と同じ会議室でお願いします';
  t.ok('整えた文は前後の空白を元のまま保つ', acceptPolished(` ${source}`, { text: '明日の打ち合わせは午後三時からにしてください。場所は前と同じ会議室でお願いします。\n' }) === ' 明日の打ち合わせは午後三時からにしてください。場所は前と同じ会議室でお願いします。');
  t.ok('空・大きく長い・大きく短い・途中で切れた・行が増えた応答は使わない',
    [{ text: '' }, { text: `${source}${source}` }, { text: 'はい。' }, { text: source, finish: 'length' }, { text: source.replace('あの', '\n') }].every((reply) => acceptPolished(source, reply) === null));
}

async function request(t) {
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push({ url, body: JSON.parse(init.body) });
    return sent.at(-1).body.stream ? new Response('data: [DONE]\n') : Response.json({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] });
  };
  const reply = await polishReply({ endpoint: ROUTE.endpoint, messages: [{ role: 'user', content: 'x' }], maxTokens: 64, fetchImpl });
  await polishReply({ endpoint: { ...ROUTE.endpoint, kind: 'plus' }, messages: [], maxTokens: 64, fetchImpl });
  await Array.fromAsync(await callReply({ endpoint: ROUTE.endpoint, prompt: 'x', fetchImpl }));
  const [mine, plus, call] = sent;
  t.ok('整える呼び出し: 同じモデル・fireworks/ultrafast を先に・fallback あり・学習に使わせない・推論なし・まとめて受け取る',
    reply.text === 'ok' && reply.finish === 'stop' && mine.url.endsWith('/v1/chat/completions') && mine.body.model === 'deepseek/deepseek-v4.1-flash-1214'
    && mine.body.provider.order.join() === 'fireworks/ultrafast,fireworks' && mine.body.provider.allow_fallbacks === true && mine.body.provider.data_collection === 'deny'
    && mine.body.reasoning.effort === 'none' && mine.body.max_tokens === 64 && !mine.body.stream);
  t.ok('Pleiad Plus は通話の返事と同じ道', plus.url.endsWith('/v1/call/reply'));
  t.ok('通話の返事の指定は変えない', call.body.provider.order.join() === 'fireworks,baseten' && call.body.max_tokens === 768);
}

async function session(t) {
  const run = async ({ hello = { polish: true }, settings = {}, stop = {}, end = 'stop', result = '整えた文。' } = {}) => {
    const events = [], factory = [], finished = [];
    let updates = 0, closed = 0;
    const s = createDictateSession({
      hello: async () => ({ settings: normalizeVoiceSettings(settings), uiLang: 'ja' }),
      clients: { stt: { transcribe: async () => ({ text: '話した文' }) } },
      send: (msg) => events.push(msg), close() {},
      polish: (at) => {
        factory.push(at);
        return { update: () => { updates++; }, stopBy() {}, finish: async (text) => { finished.push(text); return result; }, close: () => { closed++; } };
      },
    });
    await s.onMessage(JSON.stringify({ t: 'hello', ...hello }));
    for (let i = 0; i < 10; i++) await s.onMessage(toneFrame(true), true);
    await s.onMessage(JSON.stringify({ t: end, ...stop }));
    s.close();
    return { events, factory, finished, updates, closed, polished: events.filter((e) => e.t === 'polished') };
  };
  const ok = await run({ hello: { polish: true, place: { sessionId: 's1' }, mentions: ['b1'] } });
  t.ok('確定するたびに全文を渡し、stopped の前に整えた文を 1 回送る', ok.updates === 1 && ok.finished.join() === '話した文'
    && ok.polished.length === 1 && ok.polished[0].text === '整えた文。' && ok.events.at(-2).t === 'polished' && ok.events.at(-1).t === 'stopped');
  t.ok('場所と @ した bot は整え役へ渡る', ok.factory[0].place.sessionId === 's1' && ok.factory[0].mentions[0] === 'b1');
  const none = await run({ result: null });
  t.ok('間に合わない・使えないときは polished を送らず stopped だけ', !none.polished.length && none.events.at(-1).t === 'stopped');
  const raw = await run({ stop: { raw: true } });
  t.ok('文字を打って止めたときは整えない', !raw.polished.length && !raw.finished.length && raw.closed === 1 && raw.events.at(-1).t === 'stopped');
  const cancelled = await run({ end: 'cancel' });
  t.ok('取り消しは整えず、何も送らない', !cancelled.polished.length && !cancelled.finished.length && cancelled.closed === 1);
  const old = await run({ hello: {} });
  t.ok('古い画面（polish を名乗らない）は整え役を作らない', !old.factory.length && !old.polished.length && old.events.at(-1).t === 'stopped');
  const off = await run({ settings: { polishDictation: false } });
  t.ok('設定が切なら整え役を作らない（支払い先も文脈も読まない）', !off.factory.length && !off.polished.length);
  t.ok('設定の既定はオンで、真偽値でなければ書くときに断る', normalizeVoiceSettings({}).polishDictation === true && normalizeVoiceSettings({ polishDictation: 'x' }).polishDictation === true
    && (() => { try { normalizeVoiceSettings({ polishDictation: 'x' }, { strict: true }); return false; } catch { return true; } })());
}

async function context(t) {
  t.ok('場所は id だけを受ける', JSON.stringify(dictationPlace({ channelId: 'c1', threadId: 'p1', text: '混ぜ物' })) === '{"channelId":"c1","threadId":"p1"}'
    && JSON.stringify(dictationPlace({ sessionId: 's1' })) === '{"sessionId":"s1"}' && JSON.stringify(dictationPlace({ channelId: 'c1' })) === '{"channelId":"c1"}'
    && dictationPlace({ channelId: '../x y' }) === null && dictationPlace({ channelId: 'c1', threadId: 3 }) === null && dictationPlace(null) === null);
  t.ok('@ した bot の id は形の合うものだけ', dictationMentions(['b1', 'b1', 3, 'x y']).join() === 'b1' && dictationMentions('b1').length === 0);
  t.ok('下書きの key から場所（別のホストの key は渡さない）', JSON.stringify(draftPlace(feedDraftKey('c1'))) === '{"channelId":"c1"}'
    && JSON.stringify(draftPlace(threadDraftKey('c1', 'p1'))) === '{"channelId":"c1","threadId":"p1"}'
    && draftPlace(feedDraftKey('c1', 'a'.repeat(26))) === null && draftPlace(null) === null);

  const post = (id, text, more = {}) => ({ id, threadId: id === 'root' ? null : 'root', text, author: { kind: 'human' }, ...more });
  const calls = [];
  const read = async (op, input) => {
    calls.push(op);
    if (op === 'channels.get') return { id: 'c1', name: '開発', cwd: 'C:\\work\\alpha' };
    if (op === 'bots.list') return { bots: [{ id: 'b1', name: 'ハル' }, { id: 'b2', name: 'ソラ' }, { id: 'b3', name: '別の場所の bot' }] };
    if (op === 'channels.read' && input.threadId === 'root') return {
      threads: [{ title: '署名の鍵', sessions: { b1: 's-bot' }, initialCwd: '/w/beta', placeChoice: { b1: { cwd: '/srv/gamma/' } } }],
      posts: [post('root', '根の投稿'), post('r1', '返信', { author: { kind: 'bot', botId: 'b1' } }), post('r2', '消した投稿', { deletedAt: 1 }),
        post('r3', '取り下げた投稿', { withdrawnAt: 1 }), post('r4', '外から来た文', { taint: 'web' }), post('r5', '通知', { notice: { kind: 'initialCwd' } }),
        post('r6', '作業中の投稿', { state: 'working' }), { id: 'x1', threadId: 'other', text: '別のスレッドの投稿', author: { kind: 'human' } }],
    };
    if (op === 'sessions.get' && input.sessionId === 's-bot') return { title: '会話の題', cwd: '/w/epsilon' };
    throw new Error('not readable');
  };
  const thread = await readDictationContext({ channelId: 'c1', threadId: 'root' }, { read, mentions: ['b2'] });
  t.ok('スレッド: 題・チャンネル名・動いている bot と @ した bot・作業フォルダーの名前', thread.thread === '署名の鍵' && thread.channel === '開発'
    && thread.bots.join() === 'ハル,ソラ' && thread.folders.join() === 'epsilon,gamma,beta' && !JSON.stringify(thread).includes('会話の題'));
  t.ok('スレッド: そのスレッドの投稿だけ（消した・取り下げた・外から来た文・通知・作業中・別のスレッドは除く）',
    thread.messages.map((m) => `${m.from}:${m.text}`).join() === 'person:根の投稿,ハル:返信');
  t.ok('記憶やほかの読み取りは呼ばない', calls.every((op) => ['channels.get', 'bots.list', 'channels.read', 'sessions.get'].includes(op)));
  calls.length = 0;
  const fresh = await readDictationContext({ channelId: 'c1' }, { read, mentions: ['b2'] });
  t.ok('まだ投稿の無いスレッド: チャンネル名・@ した bot・作業フォルダーだけで、投稿は読まない',
    JSON.stringify(fresh) === '{"channel":"開発","bots":["ソラ"],"folders":["alpha"]}' && !calls.includes('channels.read'));
  t.ok('読めない場所は文脈なし', await readDictationContext({ channelId: 'c1', threadId: 'secret' }, { read }) === null
    && await readDictationContext({ sessionId: 'no' }, { read }) === null && await readDictationContext(null, { read }) === null);
  const chat = await readDictationContext({ sessionId: 's1' }, {
    read: async (op) => (op === 'sessions.get' ? { title: '調査', cwd: '/x/delta' }
      : { messages: [{ role: 'user', text: '<pleiad-turn-context>\n時刻\n</pleiad-turn-context>\n質問です' }, { role: 'assistant', text: '答え' }, { role: 'user', text: '<teammate-message>知らせ</teammate-message>' }] }),
  });
  t.ok('チャット: 題・作業フォルダー・直近の発言（添えた知らせは除く）', JSON.stringify(chat) === '{"title":"調査","folders":["delta"],"messages":[{"from":"person","text":"質問です"},{"from":"assistant","text":"答え"}]}');
  const long = await readDictationContext({ sessionId: 's1' }, {
    read: async (op) => (op === 'sessions.get' ? {} : { messages: Array.from({ length: 12 }, (_, i) => ({ role: 'user', text: `${i}`.padEnd(1500, 'あ') })) }),
  });
  t.ok('長さの上限: 新しい方から残す', long.messages.reduce((n, m) => n + m.text.length, 0) <= MAX_DICTATION_CONTEXT && long.messages.length === 4 && long.messages.at(-1).text.length === 1000);
}

function spans(t) {
  const of = (a, b) => changedSpans(a, b).map(([from, to]) => b.slice(from, to));
  t.ok('変わった字だけ（消しただけの所には付けない）', of('えー明日です', '明日です').length === 0 && of('意外と記事', '以外と記事').join() === '以');
  t.ok('足した読点・句点に付き、読点はまたがない', of('明日は休みですよろしく', '明日は休みです。よろしく').join() === '。' && of('あい', '亜、伊').join() === '亜、伊');
  t.ok('変わらない 1 字を挟んだ範囲はつなぐ', of('きかいのかくにん', '機械の確認').join() === '機械の確認');
  t.ok('絵文字を途中で切らない', of('😀です', '😁です').join() === '😁');
}

export default async function (t) {
  await scheduler(t);
  await request(t);
  await session(t);
  await context(t);
  spans(t);
}
