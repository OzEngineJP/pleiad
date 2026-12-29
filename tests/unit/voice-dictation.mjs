// 音声入力の文字を整える（core/voice/dictate-polish.mjs・dictate-context.mjs・dictate-session.mjs。承認済み 2026-12-28）。
// 本物の OpenRouter は呼ばない（呼び出しと聞き取りは差し替え）。
import { createDictateSession } from '../../core/voice/dictate-session.mjs';
import { POLISH_MAX_CHARS, acceptPolished, createPolisher, polishMessages } from '../../core/voice/dictate-polish.mjs';
import { MAX_DICTATION_CONTEXT, MAX_DICTATION_TERMS, MAX_DICTATION_TERM_CHARS, dictationMentions, dictationPlace, dictationTerms, readDictationContext } from '../../core/voice/dictate-context.mjs';
import { memoryForTerms } from '../../core/memory/service.mjs';
import { callReply, createCallRoutes, polishReply } from '../../core/bots/call-reply.mjs';
import { normalizeVoiceSettings } from '../../core/voice/settings.mjs';
import { draftPlace, feedDraftKey, threadDraftKey } from '../../web/channels/ch-attach-model.mjs';
import { changedSpans, trackSpan } from '../../web/voice/dictation-diff.mjs';
import { toneFrame } from '../lib/fake-openrouter.mjs';
import { createSecretMasker } from '../../core/secret-mask.mjs';
import { setBeforeCut } from '../../web/before-cut.mjs';
import { readWindow } from '../../core/ops/sessions.mjs';

export const name = 'voice-dictation';
export const title = '音声入力の文字を整える: 先回りの使い回し・2 秒の打ち切り・失敗は元の文字・打って止めた・設定オフ・キー無し・古い画面・文脈の境界・ログに本文を残さない';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 3000) { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(5); } return fn(); }
const ROUTE = { endpoint: { kind: 'openrouter', baseUrl: 'https://example.invalid', authorization: async () => 'Bearer x' } };
const APP_ONLY = '<context>\nこのアプリの名前: Pleiad（読み: プレアデス、プレイアド）\n</context>\n';
const transcriptOf = (content) => content.match(/<transcript>\n([\s\S]*)\n<\/transcript>$/)[1];

/** 呼び出しを手で解く偽の整え役 */
function fakeRequest() {
  const calls = [];
  const request = (args) => new Promise((resolve, reject) => {
    const text = transcriptOf(args.messages[1].content);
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
    t.ok('文脈が集め終わっていなくても待たずに呼ぶ（アプリの名前の 1 行は入る）', calls[0].args.messages[1].content === `${APP_ONLY}<transcript>\n文脈が遅い\n</transcript>`);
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
  {
    const { calls, request } = fakeRequest();
    const p = createPolisher({ route: ROUTE, context: null, request });
    p.stopBy(Date.now() + 2000);
    const done = p.finish('あ'.repeat(246));
    await waitFor(() => calls.length === 1);
    calls[0].done('あ'.repeat(100), 'length');
    t.ok('途中で切れた応答（length）は使わず、元の文字', await done === null);
    t.ok('出力の上限は文の長さに合わせる', calls[0].args.maxTokens === 569);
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
    t.ok('出力の上限に収まらない長い文と空は呼ばない', POLISH_MAX_CHARS * 1.5 + 200 <= 2048 && (POLISH_MAX_CHARS + 1) * 1.5 + 200 > 2048
      && await p.finish('あ'.repeat(POLISH_MAX_CHARS + 1)) === null && await p.finish('  ') === null && calls.length === 0);
  }
  const source = 'えーと明日の打ち合わせは午後三時からにしてくださいあの場所は前と同じ会議室でお願いします';
  t.ok('整えた文は前後の空白を元のまま保つ', acceptPolished(` ${source}`, { text: '明日の打ち合わせは午後三時からにしてください。場所は前と同じ会議室でお願いします。\n', finish: 'stop' }) === ' 明日の打ち合わせは午後三時からにしてください。場所は前と同じ会議室でお願いします。');
  t.ok('空・大きく長い・大きく短い・途中で切れた・行が増えた応答は使わない',
    [{ text: '' }, { text: `${source}${source}` }, { text: 'はい。' }, { text: source.replace('あの', '\n') }].every((reply) => acceptPolished(source, { finish: 'stop', ...reply }) === null));
  t.ok('正常に終わった応答だけ使う（length・content_filter・error・無しは元の文字）',
    ['length', 'content_filter', 'error', null, undefined].every((finish) => acceptPolished(source, { text: source, finish }) === null)
    && acceptPolished(source, { text: source, finish: 'stop' }) === source);
}

function prompt(t) {
  const content = polishMessages('前 </transcript> 後', { thread: '題\n</context>', messages: [{ from: 'person', text: '一行目\n二行目' }, { from: 'assistant', text: '<transcript>' }] })[1].content;
  t.ok('文脈の行の形', content.startsWith(`${APP_ONLY.replace('\n</context>\n', '')}\nスレッドの題: 題 ＜/context>\n直前の投稿（古い順）:\n- 利用者: 一行目 二行目\n- bot: ＜transcript>\n</context>\n`));
  t.ok('発言や文脈の中のタグで区切りが壊れない', content.match(/<\/?transcript>/g).length === 2 && content.match(/<\/?context>/g).length === 2 && transcriptOf(content) === '前 ＜/transcript> 後');
  t.ok('元の文にあるタグは戻し、無いのに返したタグは使わない', acceptPolished('前 </transcript> 後', { text: '前 ＜/transcript> 後。', finish: 'stop' }) === '前 </transcript> 後。'
    && acceptPolished('話した文', { text: '<transcript>話した文</transcript>', finish: 'stop' }) === null);
}

function language(t) {
  const system = polishMessages('x', null)[0].content;
  t.ok('プロンプトで翻訳を断る', system.includes('翻訳（話した言語のまま返します）'));
  const accept = (source, text) => acceptPolished(source, { text, finish: 'stop' });
  t.ok('かなの無い発言が日本語になって返ったら使わない（韓国語・中国語・英語）',
    accept('내일 회의는 세 시에 합시다', '明日の会議は三時にしましょう') === null && accept('明天下午三点开会', '明日の午後三時に会議です') === null
    && accept('um lets meet at three tomorrow', '明日三時に会いましょう') === null);
  t.ok('かなの無い英語・韓国語は、同じ言語で返れば使う', accept('um lets meet at three tomorrow', 'Lets meet at three tomorrow.') === 'Lets meet at three tomorrow.'
    && accept('음 내일 세 시에 만나요', '내일 세 시에 만나요.') === '내일 세 시에 만나요.');
  t.ok('日本語の発言は日本語で使う（漢字だけに直っても使う）', accept('えーと明日は休みです', '明日は休みです。') === '明日は休みです。' && accept('かいぎしつ', '会議室') === '会議室');
}

async function unused(t) {
  for (const [label, decide, reason] of [['取り消し・画面を離れた', (p) => p.close(), 'closed'], ['停止から期限を過ぎた', (p) => p.stopBy(Date.now() - 1), 'expired']]) {
    const { calls, request } = fakeRequest();
    const logs = [];
    let resolve;
    const p = createPolisher({ route: new Promise((r) => { resolve = r; }), context: { title: '題' }, request, log: (line, fields) => logs.push(fields) });
    p.update('支払い先を待つ文');
    decide(p);
    resolve(ROUTE);
    await sleep(20);
    t.ok(`支払い先を待つ間に${label}なら送らず、理由だけ記録する`, calls.length === 0 && logs.length === 1 && logs[0].reason === reason && !JSON.stringify(logs).includes('支払い先を'));
  }
  for (const [context, expected] of [[{ title: '題' }, true], [new Promise(() => {}), false], [null, false]]) {
    const { calls, request } = fakeRequest();
    const logs = [];
    const p = createPolisher({ route: ROUTE, context, request, log: (line, fields) => logs.push(fields) });
    p.stopBy(Date.now() + 2000);
    const done = p.finish('話した文');
    await waitFor(() => calls.length === 1);
    calls[0].done();
    await done;
    t.ok(`整えのログに文脈を付けたか（${expected}）`, logs[0].reason === 'ready' && logs[0].context === expected && !JSON.stringify(logs).includes('題'));
  }
  let used = null;
  const endpoint = { kind: 'plus', baseUrl: 'https://example.invalid' };
  const routes = createCallRoutes({ apiKeys: { usesState: async () => ({ 'call:reply': used }), useEndpoint: async () => endpoint }, plusKeyInfo: async () => null, changed() {} });
  const none = await routes.chosenRoute(null);
  t.ok('キーを選んでいなければ、既定の経路がある所（管理下のクラウド）でも整えは送らない', !none.endpoint && none.fallback.reason === 'key'
    && (await routes.route(null)).endpoint === endpoint);
  used = 'plus';
  t.ok('キーを選んでいれば通話の返事と同じ経路', (await routes.chosenRoute(null)).endpoint === endpoint);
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
  t.ok('整える呼び出し: 同じモデル・速い提供元だけを指す・fallback あり・学習に使わせない・推論なし・温度 0・まとめて受け取る',
    reply.text === 'ok' && reply.finish === 'stop' && mine.url.endsWith('/v1/chat/completions') && mine.body.model === 'deepseek/deepseek-v4.1-flash-1214'
    && mine.body.provider.order.join() === 'fireworks/ultrafast,baseten/fast' && mine.body.temperature === 0 && mine.body.provider.allow_fallbacks === true && mine.body.provider.data_collection === 'deny'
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

/** 録音中の置き換え（live の画面）。整え役は本物で、呼び出しだけ手で解く */
async function live(t) {
  const open = async ({ hello = { polish: true, live: true }, waitMs } = {}) => {
    const events = [], logs = [], { calls, request } = fakeRequest();
    let said = 0;
    const s = createDictateSession({
      hello: async () => ({ settings: normalizeVoiceSettings({}), uiLang: 'ja' }),
      clients: { stt: { transcribe: async () => ({ text: said === 1 ? '一つ目' : '二つ目' }) } },
      send: (msg) => events.push(msg), close() {}, log: (line, fields) => logs.push([line, fields]),
      polish: ({ onPolished }) => {
        const real = createPolisher({ route: ROUTE, context: null, request, onResult: onPolished });
        // 2 秒の上限はそのままで、試験では短くする
        return waitMs ? { ...real, finish: (text) => real.finish(text), stopBy: () => real.stopBy(Date.now() + waitMs) } : real;
      },
    });
    const finals = () => events.filter((e) => e.t === 'final').length;
    const send = (msg) => s.onMessage(JSON.stringify(msg));
    /** 1 区切り話して、間を空ける（確定する） */
    const speak = async () => {
      const before = finals();
      said++;
      for (let i = 0; i < 10; i++) await s.onMessage(toneFrame(true), true);
      for (let i = 0; i < 9; i++) await s.onMessage(toneFrame(false), true);
      await waitFor(() => finals() > before);
    };
    await send({ t: 'hello', ...hello });
    const polished = () => events.filter((e) => e.t === 'polished').map(({ text, chars }) => ({ text, ...(chars === undefined ? {} : { chars }) }));
    return { s, events, logs, calls, send, speak, polished };
  };

  {
    const o = await open();
    await o.speak();
    await waitFor(() => o.calls.length === 1);
    await o.speak();
    o.calls[0].done();
    await waitFor(() => o.polished().length === 1);
    t.ok('録音中: 整え終わるたびに、どこまでの元の文字かを付けて送る', JSON.stringify(o.polished()) === '[{"text":"一つ目。","chars":3}]' && o.events.at(-1).t === 'polished');
    await waitFor(() => o.calls.length === 2);
    o.calls[1].done();
    await waitFor(() => o.polished().length === 2);
    t.ok('次の区切りは全文を整えて送る（呼ぶ回数は変えない）', JSON.stringify(o.polished()[1]) === '{"text":"一つ目二つ目。","chars":6}' && o.calls.length === 2);
    await o.send({ t: 'stop' });
    t.ok('停止のときは同じ文を送り直さず、呼び直さない', o.polished().length === 2 && o.calls.length === 2 && o.events.at(-1).t === 'stopped');
    await o.send({ t: 'kept', how: 'stop', chars: 6, polished: 6 });
    await o.send({ t: 'kept', how: 'compose', chars: 6, polished: 3 });
    await o.send({ t: 'kept', how: 'type', chars: 6, polished: 0 });
    for (const bad of [{ how: 'x', chars: 6, polished: 0 }, { how: 'stop', chars: 6, polished: 7 }, { how: 'stop', chars: '6', polished: 1 }, { how: 'stop', chars: 0, polished: 0 }]) await o.send({ t: 'kept', ...bad });
    const kept = o.logs.filter(([line]) => line === 'dictate.kept').map(([, fields]) => `${fields.how}:${fields.chars}:${fields.polished}:${fields.reason}`);
    t.ok('止め方ごとに整えた文が残ったかを字数と理由で記録し、形の違う知らせは捨てる', kept.join() === 'stop:6:6:all,compose:6:3:part,type:6:0:none', kept.join());
    t.ok('記録に話した文字と整えた文が出ない', !/一つ目|二つ目/.test(JSON.stringify(o.logs)));
    o.s.close();
  }
  {
    const o = await open({ waitMs: 80 });
    await o.speak();
    await waitFor(() => o.calls.length === 1);
    o.calls[0].done();
    await o.speak();
    await waitFor(() => o.calls.length === 2);
    await o.send({ t: 'stop' });
    o.calls[1].done();
    await sleep(20);
    t.ok('2 秒で間に合わなければ、途中まで整えた文が画面に残る（stopped の後は送らない）', JSON.stringify(o.polished()) === '[{"text":"一つ目。","chars":3}]' && o.events.at(-1).t === 'stopped');
    o.s.close();
  }
  {
    const o = await open();
    await o.speak();
    await waitFor(() => o.calls.length === 1);
    o.calls[0].done();
    await o.speak();
    await waitFor(() => o.calls.length === 2);
    o.calls[1].done('二つ目', 'length');
    await o.send({ t: 'stop' });
    t.ok('使えない結果は送らず、前の整えた文を保つ', JSON.stringify(o.polished()) === '[{"text":"一つ目。","chars":3}]');
    o.s.close();
  }
  for (const end of ['cancel', 'raw']) {
    const o = await open();
    await o.speak();
    await waitFor(() => o.calls.length === 1);
    await o.send(end === 'raw' ? { t: 'stop', raw: true } : { t: 'cancel' });
    o.calls[0].done();
    await sleep(20);
    t.ok(`${end === 'raw' ? '打って止めた' : '取り消した'}後に返った結果は送らない`, !o.polished().length);
    o.s.close();
  }
  {
    const o = await open({ hello: { polish: true } });
    await o.speak();
    await waitFor(() => o.calls.length === 1);
    o.calls[0].done();
    await sleep(20);
    t.ok('古い画面（live を名乗らない）へは録音中に送らない', !o.polished().length);
    await o.send({ t: 'stop' });
    t.ok('古い画面へは停止の後に 1 回だけ、前と同じ形で送る', JSON.stringify(o.polished()) === '[{"text":"一つ目。"}]' && o.events.at(-2).t === 'polished');
    o.s.close();
  }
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
    if (op === 'memory.list') return MEMORY[input.layer] ?? [];
    throw new Error('not readable');
  };
  const thread = await readDictationContext({ channelId: 'c1', threadId: 'root' }, { read, mentions: ['b2'] });
  t.ok('スレッド: 題・チャンネル名・動いている bot と @ した bot・作業フォルダーの名前', thread.thread === '署名の鍵' && thread.channel === '開発'
    && thread.bots.join() === 'ハル,ソラ' && thread.folders.join() === 'epsilon,gamma,beta' && !JSON.stringify(thread).includes('会話の題'));
  t.ok('スレッド: そのスレッドの投稿だけ（消した・取り下げた・外から来た文・通知・作業中・別のスレッドは除く）',
    thread.messages.map((m) => `${m.from}:${m.text}`).join() === 'person:根の投稿,ハル:返信');
  t.ok('固有名詞: このスレッドの bot と @ した bot の記憶の英字の名前だけ（記憶の文・ほかの bot・別の場所に限った記憶・メールと URL の一部は入らない）',
    thread.terms.join() === 'Coolify,Mentioned-Tool' && !JSON.stringify(thread).includes('で配る'), JSON.stringify(thread.terms));
  t.ok('ほかの読み取りは呼ばない', calls.every((op) => ['channels.get', 'bots.list', 'channels.read', 'sessions.get', 'memory.list'].includes(op))
    && calls.filter((op) => op === 'memory.list').length === 2);
  calls.length = 0;
  const fresh = await readDictationContext({ channelId: 'c1' }, { read, mentions: ['b2'] });
  t.ok('まだ投稿の無いスレッド: チャンネル名・@ した bot・作業フォルダーだけで、投稿は読まない',
    JSON.stringify(fresh) === '{"channel":"開発","bots":["ソラ"],"folders":["alpha"],"terms":["Mentioned-Tool"]}' && !calls.includes('channels.read'));
  calls.length = 0;
  await readDictationContext({ channelId: 'c1' }, { read, mentions: ['nobody'] });
  t.ok('見えない bot の記憶は読まない', !calls.includes('memory.list'));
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

async function contextMasking(t) {
  const TOKEN = 'MaskMeNowXabcdefgh';
  const HEAD = TOKEN.slice(0, 8);
  const FRAGMENT = TOKEN.slice(-8);
  const masker = createSecretMasker();
  masker.set([TOKEN]);
  setBeforeCut((text) => masker.json(text));
  const data = {
    channel: '開発', threadTitle: '題', post: '投稿', memory: [], sessionTitle: '調査', messages: ['質問'],
  };
  const read = async (op, input) => {
    if (op === 'channels.get') return { id: 'c1', name: data.channel, cwd: '/w/alpha' };
    if (op === 'bots.list') return { bots: [{ id: 'b1', name: 'ハル' }] };
    if (op === 'channels.read') return {
      threads: [{ title: data.threadTitle }],
      posts: [{ id: 'root', threadId: null, text: data.post, author: { kind: 'human' } }],
    };
    if (op === 'sessions.get') return { title: data.sessionTitle, cwd: '/x/delta' };
    if (op === 'sessions.read') return readWindow(data.messages.map(text => ({ role: 'user', text })), input);
    if (op === 'memory.list') return data.memory;
    throw new Error('not readable');
  };
  const sent = async (place) => polishMessages('話した言葉', await readDictationContext(place, { read, mentions: ['b1'] }))[1].content;
  try {
    const threadPlace = { channelId: 'c1', threadId: 'root' };
    data.post = 'xxxxx' + TOKEN + 'x'.repeat(992);
    const cutPost = await sent(threadPlace);
    t.ok('音声入力に添える投稿は切る前に秘密の値を伏せる', !cutPost.includes(FRAGMENT) && cutPost.includes('***'), cutPost.slice(-160));

    data.post = '投稿';
    data.memory = [{ text: `語は ${TOKEN} です`, tier: 'standard', sources: [] }];
    const memory = await sent(threadPlace);
    t.ok('音声入力に添える記憶は語に分ける前に秘密の値を伏せる', !memory.includes(HEAD), memory);

    data.memory = [];
    data.channel = `開発 ${TOKEN}`;
    data.threadTitle = `題 ${TOKEN}`;
    data.sessionTitle = `調査 ${TOKEN}`;
    const chat = { sessionId: 's1' };
    const titled = await sent(threadPlace) + await sent(chat);
    t.ok('音声入力に添える題とチャンネル名の秘密の値を伏せる', !titled.includes(HEAD) && titled.includes('***'));

    data.channel = '開発';
    data.threadTitle = '題';
    data.sessionTitle = '調査';
    data.messages = ['x'.repeat(991) + TOKEN + '続き'];
    const cutMessage = await sent(chat);
    t.ok('音声入力に添える発言の秘密の値を伏せる',
      !cutMessage.includes(HEAD) && !cutMessage.includes(FRAGMENT) && cutMessage.includes('***続き'));

    const prefix = '先頭' + 'a'.repeat(998);
    data.messages = [prefix];
    const expected = await sent(chat);
    for (const size of [1500, 5000]) {
      data.messages = [prefix.padEnd(size, 'b')];
      t.ok(`音声入力に添える長い発言の範囲を保つ（${size} 字）`, expected.includes(prefix) && await sent(chat) === expected);
    }
    data.messages = Array.from({ length: 13 }, (_, i) => `発言${i}`.padEnd(5000, 'c'));
    t.ok('音声入力に添える発言が長くても最新の発言を残す', (await sent(chat)).includes(data.messages.at(-1).slice(0, 1000)));
  } finally {
    setBeforeCut(null);
  }
}

const row = (text, more = {}) => ({ text, tier: 'standard', sources: [], ...more });
const MEMORY = {
  b1: [row('Coolify で配る'), row('OtherPlaceTool', { tier: 'workspace', workspace: '/somewhere/else' }), row('ArchivedTool', { tier: 'archive' }),
    row('PromisedTool', { kind: 'promise' }), row('ExpiredTool', { expires: '2000-01-01' }), row('TaintedTool', { sources: [{ taint: 'web' }] }),
    row('owl-fan@example.com と https://internal.example.net/hidden-page')],
  b2: [row('Mentioned-Tool')],
  b3: [row('NotRunningWord')],
};

async function terms(t) {
  t.ok('英語で書かれた記憶の文は語に分けて送らない', dictationTerms(['keep this draft private', 'Keep this in mind.\nNever share drafts', '- Always ask first', "Don't touch my notes"]).length === 0);
  t.ok('文の中の固有名詞・途中に大文字を含む語・略語は残す', dictationTerms(['Deploy with GitHub Actions and OpenRouter API']).join() === 'GitHub,Actions,OpenRouter,API'
    && dictationTerms(['we deploy with Coolify now']).join() === 'Coolify');
  t.ok('日本語の文の中に 1 語だけ出る小文字の語は残す', dictationTerms(['今日は lint と docs を直す。Coolify で配る', 'デプロイは Coolify。']).join() === 'Coolify,lint,docs');
  t.ok('抜くのは英字の名前だけで、多く出る順', dictationTerms(['GitHub と CI/CD、SWE-2.1、ux-improve。ページ。Pleiad の 2026 年', 'ux-improve']).join() === 'ux-improve,GitHub,CI,CD,SWE-2.1');
  t.ok('URL・メール・パス・id・ハッシュ・鍵は丸ごと除く', dictationTerms([
    'https://internal.example.net/hidden-page owl-fan@example.com git@example.com:org/repo.git sub.example.dev',
    'D:/dev/private-folder/notes.md ~/.config/zzz core\\voice\\x.mjs /srv/data/secret-place',
    '3d67bb0e3 p_0my6kfslmfdte9s 8613a3e1-385c-426a-817a-b4d0090b2734 key-0123456789abcdef0123 AIzaSyD4f8h2k9q1w3e5r7t9y',
  ]).length === 0);
  const many = dictationTerms(Array.from({ length: 400 }, (_, i) => `Word${String.fromCharCode(97 + (i % 26), 97 + Math.floor(i / 26))}xxxxxxxx`));
  t.ok('語数と字数の上限', many.length <= MAX_DICTATION_TERMS && many.join(', ').length <= MAX_DICTATION_TERM_CHARS && many.length > 90);
  const entries = [row('here', { tier: 'workspace', workspace: '/repo/a' }), row('there', { tier: 'workspace', workspace: '/repo/b' }),
    row('any'), row('other host', { tier: 'workspace', workspace: '/repo/a', otherHost: { id: 'h', name: null } })];
  const of = async (sessionCwd, channelCwd) => (await memoryForTerms(entries, { sessionCwd, channelCwd, workspaceOf: async (cwd) => cwd })).map((e) => e.text).join();
  t.ok('作業場所の記憶は、bot の会話とチャンネルが同じ作業場所のときのその場所のものだけ', await of('/repo/a', '/repo/a') === 'here,any'
    && await of('/repo/a', '/repo/b') === 'any' && await of(null, '/repo/a') === 'any');
}

function spans(t) {
  const of = (a, b) => changedSpans(a, b).map(([from, to]) => b.slice(from, to));
  t.ok('変わった字だけ（消しただけの所には付けない）', of('えー明日です', '明日です').length === 0 && of('意外と記事', '以外と記事').join() === '以');
  t.ok('足した読点・句点に付き、読点はまたがない', of('明日は休みですよろしく', '明日は休みです。よろしく').join() === '。' && of('あい', '亜、伊').join() === '亜、伊');
  t.ok('変わらない 1 字を挟んだ範囲はつなぐ', of('きかいのかくにん', '機械の確認').join() === '機械の確認');
  t.ok('絵文字を途中で切らない', of('😀です', '😁です').join() === '😁');
  const at = (a, b, span) => JSON.stringify(trackSpan(a, b, span));
  t.ok('話した所の後ろに書き足しても位置は同じ、前に書けばずれ、話した所を直せば無し',
    at('前明日', '前明日です', [1, 3]) === '[1,3]' && at('明日後', 'では明日後', [0, 2]) === '[2,4]' && at('前明日', '前明後日', [1, 3]) === 'null');
  t.ok('同じ文が並び、後ろの書き足しとも前の書き足しとも読めるときは無し', at('前はい', '前はいはい', [1, 3]) === 'null' && at('はい後', 'はいはい後', [0, 2]) === 'null');
}

export default async function (t) {
  await scheduler(t);
  prompt(t);
  language(t);
  await request(t);
  await unused(t);
  await terms(t);
  await session(t);
  await live(t);
  await context(t);
  await contextMasking(t);
  spans(t);
}
