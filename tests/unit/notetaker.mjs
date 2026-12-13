// ノートテイカー: 記録の形・行の足し方（マイクの拾い直しを落とす）・話し手の差し込み口・要約の取り込み・ブロックの検証・1 つぶんの動き（偽の接続と録音）
import { addPost, addRow, applySpeakers, clearedRecording, clock, defaultSpeaker, emptyTranscript, isNotetakerAttrs, notetakerText,
  removePost, renameSpeaker, selfKey, setSelf, speakerLabel, speakerName } from '../../core/notetaker/record.mjs';
import { limitError } from '../../core/backends/limit-error.mjs';
import { createSummary, parseSummary, summaryModels, summaryRequest } from '../../core/notetaker/summary.mjs';
import { INTERNAL_TIMEOUT_MS } from '../../core/internal-call.mjs';
import { createPageDocument, insertBlock, setBlockAttributes } from '../../core/workspace-data/document.mjs';
import { applyPlan, clusterVoices, planSpeakers, unit } from '../../core/notetaker/diarize.mjs';
import { INITIAL_TAB, createNotetaker, lastSplit, remapSummaryOwners, rememberSplit, splitOf } from '../../web/ui/workspace-pages/notetaker/controller.mjs';

export const name = 'notetaker';
export const title = 'ノートテイカー: 記録の形・話し手の差し込み口・要約の取り込み・録る→止める→要約の流れ';

const row = (id, at, source, text, speaker = defaultSpeaker(source)) => ({ id, at, end: at + 1000, source, speaker, text });

/** 偽の接続と録音。サーバーの返事（ready・stopped・summary）は送った直後に返す */
function harness({ attrs = {}, summaryReply, startError, voice, diarizeReply, owner } = {}) {
  let clockMs = 1_700_000_000_000;
  const current = { ...attrs };
  let view = { ...current };
  const writes = [], sent = [], audio = [], states = [];
  let handlers = null, closed = 0, recorderStops = 0, timerSeq = 0;
  const timers = new Map();
  const makeLink = (h) => {
    handlers = h;
    return {
      connect: async () => {},
      send: (msg) => {
        sent.push(msg);
        if (msg.t === 'hello') queueMicrotask(() => h.onJson({ t: 'ready', language: 'ja' }));
        if (msg.t === 'stop') h.onJson({ t: 'stopped', ...(voice ? { voice } : {}) });
        if (msg.t === 'diarize' && diarizeReply) queueMicrotask(() => h.onJson(diarizeReply(msg)));
        if (msg.t === 'summarize') queueMicrotask(() => h.onJson(summaryReply ? summaryReply(msg) : { t: 'summary', id: msg.id, summary: { v: 1, sections: [] } }));
      },
      sendAudio: (channel, pcm) => audio.push([channel, pcm.length]),
      close: () => { closed++; },
    };
  };
  const makeRecorder = ({ onFrame }) => ({
    start: async () => { if (startError) throw startError; onFrame('mic', new Int16Array(4)); return { system: 'on' }; },
    stop: async () => { recorderStops++; },
  });
  const note = createNotetaker({
    // 画面の attrs は React の描画のあとで追いつく（書いた直後にはまだ古い）。ここでも次の周回まで古いままにする
    attrs: () => view,
    write: (patch, key) => { writes.push([patch, key]); Object.assign(current, patch); setTimeout(() => { view = { ...current }; }, 0); },
    token: 'tok', nameOf: (record, key) => speakerName(record, key), uiLanguage: () => 'ja',
    onState: state => states.push(state), ...(owner ? { owner: () => owner } : {}),
    now: () => clockMs, makeLink, makeRecorder, systemAvailable: () => true,
    // 数秒ごとのまとめ書きだけを時計で動かす（待ち時間の長いタイマーは動かさない）
    setTimer: (fn, ms) => { const id = ++timerSeq; timers.set(id, { fn, ms }); return id; }, clearTimer: (id) => { timers.delete(id); },
  });
  const flushTimers = () => { for (const [id, { fn, ms }] of [...timers]) if (ms < 16_000 && timers.delete(id)) fn(); };
  return { note, current, writes, sent, audio, states, advance: ms => { clockMs += ms; }, emit: msg => handlers.onJson(msg), flushTimers, timers,
    stats: () => ({ closed, recorderStops }) };
}

export default async function (t) {
  // --- 記録の形
  t.ok('空の記録は検証を通り、足りない項目は無くてよい', isNotetakerAttrs({}) && isNotetakerAttrs({ transcript: emptyTranscript() }));
  t.ok('壊れた記録は通さない（行の時刻の逆順・知らない出どころ・話し手の鍵の形）',
    !isNotetakerAttrs({ transcript: { v: 1, rows: [{ ...row('a', 5000, 'mic', 'x'), end: 1 }] } })
    && !isNotetakerAttrs({ transcript: { v: 1, rows: [{ ...row('a', 0, 'mic', 'x'), source: 'tv' }] } })
    && !isNotetakerAttrs({ transcript: { v: 1, rows: [{ ...row('a', 0, 'mic', 'x'), speaker: 'Me!' }] } })
    && !isNotetakerAttrs([]) && !isNotetakerAttrs({ format: 'weekly' }));
  t.ok('通話・声の特徴の置き場所（origin・voices）も形だけ受ける',
    isNotetakerAttrs({ origin: { kind: 'call', thread: 't1' }, split: 'all', voices: { v: 1, model: 'm', dim: 192, ref: '0123abcd-0123-4abc-8abc-0123456789ab' } })
    && !isNotetakerAttrs({ origin: { kind: 'call' } }));

  // --- 行の足し方
  let tr = addRow(null, row('r2', 5000, 'system', 'では、次の議題に進みます'));
  tr = addRow(tr, row('r1', 1000, 'mic', 'お願いします'));
  t.ok('行は時刻の順に並ぶ', tr.rows.map(r => r.id).join() === 'r1,r2');
  t.ok('PC の音の拾い直し（マイクの行が後から届く）は落とす', addRow(tr, row('r3', 5200, 'mic', 'では次の議題に進みます')).rows.length === 2);
  const echo = addRow(addRow(null, row('m', 5100, 'mic', 'では次の議題に進みます')), row('s', 5000, 'system', 'では、次の議題に進みます'));
  t.ok('PC の音が後から届いたときは、マイク側を落とす', echo.rows.length === 1 && echo.rows[0].source === 'system');
  t.ok('似ていないマイクの行は残す', addRow(tr, row('r4', 5200, 'mic', '予算の話もしたいです')).rows.length === 3);

  // --- 話し手（声で分ける・名前・自分の入れ替え）
  t.ok('既定はマイク=自分・PC の音=相手', selfKey(tr) === 'm1' && speakerLabel(tr, 'm1').kind === 'me' && speakerLabel(tr, 'p1').kind === 'them');
  const named = renameSpeaker(tr, 'p1', ' 田中 ');
  t.ok('名前は鍵に付き、空に戻すと既定へ戻る', speakerLabel(named, 'p1').name === '田中' && speakerLabel(renameSpeaker(named, 'p1', ''), 'p1').kind === 'them');
  t.ok('自分の入れ替えは me だけを変える（行は書き換えない）', setSelf(tr, 'p1').me === 'p1' && setSelf(tr, 'p1').rows === tr.rows);
  const split = applySpeakers(tr, { r2: 'p2', nothing: 'p3' });
  t.ok('声の結果は行の話し手を差し替えるだけ（何度でも当て直せる）', split.rows[1].speaker === 'p2' && applySpeakers(split, { r2: 'p1' }).rows[1].speaker === 'p1');
  const two = addRow(split, row('r5', 9000, 'system', 'もう一人', 'p1'));
  t.ok('相手が 1 人なら「相手」、2 人以上なら 相手 n', speakerLabel(split, 'p2').n === undefined && speakerLabel(two, 'p2').n === 1 && speakerLabel(two, 'p1').n === 2);
  const mixed = addRow(tr, row('r6', 7000, 'mic', '隣の人の声', 'm2'));
  t.ok('マイク側の別の話し手は 同席 n', speakerLabel(mixed, 'm2').kind === 'room' && speakerLabel(mixed, 'm2').n === 1);
  t.ok('話し手の上限・形に合わない鍵は受けない', setSelf(tr, 'X y') === tr);

  // --- 通話の投稿（行の形は録り方に依らない）
  const post = { id: 'post-1', at: 0, author: { kind: 'person', id: 'u1', name: '佐藤' }, text: 'はじめます' };
  let call = addPost(null, post, 'u1');
  t.ok('投稿は行になり、書いた人の名前と出どころの id を持つ', call.rows[0].source === 'call' && call.rows[0].post === 'post-1' && speakerName(call, call.rows[0].speaker) === '佐藤' && call.me === call.rows[0].speaker);
  call = addPost(call, { ...post, text: '直しました' }, 'u1');
  t.ok('同じ投稿は重ならず、直した文に差し替わる', call.rows.length === 1 && call.rows[0].text === '直しました');
  call = addPost(call, { id: 'post-2', at: 3000, author: { kind: 'bot', id: 'b1', name: 'Pleiad' }, text: '議事録です' }, 'u1');
  t.ok('Bot の投稿は kind: bot の話し手になる', Object.values(call.speakers).some(s => s.kind === 'bot' && s.name === 'Pleiad'));
  t.ok('消えた投稿の行を外す', removePost(call, 'post-1').rows.length === 1);
  t.ok('通話から残した記録も検証を通る', isNotetakerAttrs({ transcript: call }));

  // --- 文字・消す・時計
  t.ok('時計は mm:ss（1 時間を超えたら h:mm:ss）', clock(65_000) === '01:05' && clock(3_725_000) === '1:02:05' && clock(-5) === '00:00');
  const cleared = clearedRecording();
  t.ok('消すと文字起こし・要約・声の特徴・時刻が一緒に null になる（メモは残る）', ['transcript', 'summary', 'voices', 'startedAt', 'endedAt', 'durationMs'].every(k => cleared[k] === null) && !('memo' in cleared));
  const text = notetakerText({ title: '定例', memo: [{ text: '宿題' }], transcript: named, summary: { v: 1, sections: [{ kind: 'topics', items: [{ text: '予算', cites: [] }] }] } });
  t.ok('検索用の文字に見出し・メモ・要約・文字起こし（話し手の名前つき）が入る', text.includes('定例') && text.includes('宿題') && text.includes('予算') && text.includes('田中: では、次の議題に進みます'));

  // --- 要約の依頼と取り込み
  const request = summaryRequest({ rows: [{ id: 'r1', at: 0, speaker: 'm1', text: '始めます' }, { id: 'r2', at: 4000, speaker: 'p1', text: '資料を送ります' }], names: { m1: '自分', p1: '田中' }, memo: [{ text: '宿題' }], language: 'ja' });
  t.ok('依頼は番号つきの行・名前・メモを持ち、番号から行の id へ戻せる', request.prompt.includes('[r2 00:04] 田中: 資料を送ります') && request.refs.get('r2') === 'r2' && request.prompt.includes('[m1] memo: 宿題'));
  const timed = summaryRequest({ rows: [{ id: 'r1', at: 0, speaker: 'm1', text: '始めます' }, { id: 'r2', at: 4000, speaker: 'p1', text: '資料を送ります' }], names: { m1: '自分', p1: '田中' },
    memo: [{ id: 'n1', at: 2000, text: '資料は金曜' }, { text: '録る前のメモ' }], language: 'ja' }).prompt;
  t.ok('時刻つきのメモは発言と時刻の順に混ぜ、時刻の無いメモは先頭に置く', timed.indexOf('[m2] memo: 録る前のメモ') < timed.indexOf('[r1 00:00]')
    && timed.indexOf('[r1 00:00]') < timed.indexOf('[m1 00:02] memo: 資料は金曜') && timed.indexOf('[m1 00:02]') < timed.indexOf('[r2 00:04]'));
  const memoRefs = summaryRequest({ rows: [{ id: 'r1', at: 0, speaker: 'm1', text: '始めます' }], names: { m1: '自分' }, memo: [{ id: 'n1', at: 2000, text: '資料は金曜' }], language: 'ja' }).refs;
  const fromMemo = parseSummary(JSON.stringify({ decisions: [{ text: '資料は金曜', cites: ['m1'] }], todos: [], topics: [] }), memoRefs, { m1: '自分' }, { at: '2026-01-01T00:00:00.000Z' });
  t.ok('メモだけから書いた項目は、メモの id を根拠に持つ', fromMemo.sections[0].items[0].cites.join() === 'n1' && isNotetakerAttrs({ summary: fromMemo }));
  t.ok('メモの id と時刻は記録の検証を通り、形の違う id は通らない', isNotetakerAttrs({ memo: [{ id: 'n1', at: 2000, text: 'a' }, { text: 'b', checked: true }] })
    && !isNotetakerAttrs({ memo: [{ id: 'bad id!', text: 'a' }] }) && !isNotetakerAttrs({ memo: [{ text: 'a', at: -1 }] }));
  const parsed = parseSummary(JSON.stringify({ decisions: [], todos: [{ text: '資料を送る', owner: '@田中', cites: ['r2', 'r99'] }], topics: [{ text: '資料', cites: [] }] }),
    request.refs, { m1: '自分', p1: '田中' }, { at: '2026-01-01T00:00:00.000Z' });
  t.ok('要約は、担当を話し手の鍵へ戻し、知らない番号の根拠は落とす', parsed.sections[1].items[0].owner === 'p1' && parsed.sections[1].items[0].cites.join() === 'r2' && parsed.sections[1].items[0].done === false);
  t.ok('壊れた返事は null', parseSummary('これは JSON ではない', request.refs, {}) === null);
  t.ok('取り込んだ要約はブロックの検証を通る', isNotetakerAttrs({ summary: parsed }));

  {
    const reply = JSON.stringify({ decisions: [{ text: 'A } "B" の案', cites: ['r1'] }], todos: [], topics: [] });
    const input = { rows: [row('line', 0, 'mic', 'A')], names: {}, language: 'ja', durationMs: 72_000 };
    const calls = [];
    const choice = { backend: 'one', model: 'large', effort: 'high' };
    const until = Date.now() + 60_000;
    const host = {
      candidates: async selected => ({ first: selected ? [selected] : [] }),
      resolve: async ({ backend, model, effort }) => ({ backend: { id: backend, label: backend }, model, effort }),
      botSlots: {
        next: async (_, { rejected }) => ({ target: rejected.two ? null : { backend: 'two', model: 'small', candidate: 'two' } }),
        held: () => null, limited: slot => slot.resetsAt, passed() {},
      },
      internalCall: async args => {
        calls.push(args);
        if (args.backend.id === 'one') throw limitError('quota', { resetsAt: until });
        return { text: '結果 {}\n```json\n' + reply + '\n```\n以上です' };
      },
    };
    const result = await createSummary(host, input, { choice });
    t.ok('指定のモデルと段を内部呼び出しに渡し、上限なら次の候補で作る', calls.length === 2 && calls[0].kind === 'summary'
      && calls[0].model === 'large' && calls[0].effort === 'high' && result.agent === 'two' && result.model === 'small');
    t.ok('切り替えた理由・解除時刻と、囲みの中の根拠を保存できる', result.fallback.agent === 'one' && result.fallback.until === until
      && result.sections[0].items[0].cites[0] === 'line' && isNotetakerAttrs({ summary: result }));
    let passed;
    const automatic = await createSummary({
      ...host,
      candidates: async () => ({ first: [{ backend: 'codex', light: true }] }),
      resolve: async () => ({ backend: { id: 'codex', label: 'Codex' }, ...summaryModels({ effort: 'low' }, 'resolved-id'), modelLabel: 'Default', effort: 'low' }),
      botSlots: { ...host.botSlots, passed: slot => { passed = slot; } },
      internalCall: async args => {
        t.ok('自動要約は表示・使用枠の ID を指定せず low で実行する', args.model === undefined && args.effort === 'low');
        return { text: reply };
      },
    }, input);
    t.ok('自動要約の使用枠と表示には解決したモデルを使う', passed?.model === 'resolved-id' && automatic.model === 'Default');
    host.botSlots.held = slot => ({ until: slot.backend === 'one' ? until + 1000 : until });
    const held = await createSummary(host, input, { choice }).catch(e => e);
    t.ok('全候補が上限なら呼び出さず、一番早い解除時刻を返す', held.code === 'limited' && held.until === until && calls.length === 2);
    host.botSlots.held = () => null;
    host.internalCall = async () => ({ text: '{"todos":[]}' });
    t.ok('必要な配列が欠けた返事は空の要約として保存しない', (await createSummary(host, input).catch(e => e)).code === 'parse');
    host.internalCall = async () => ({ text: '{"decisions":["金曜に送る"],"todos":[],"topics":[]}' });
    t.ok('決定が文字列の配列なら parse になる', (await createSummary(host, input).catch(e => e)).code === 'parse');
    host.internalCall = async () => ({ text: '{"decisions":[],"todos":[],"topics":[]}' });
    const empty = await createSummary(host, input);
    t.ok('空の配列はそのまま通る', empty.sections.length === 3 && empty.sections.every(section => section.items.length === 0));
    t.ok('本文が文字列でない項目が混じれば要約全体を受け取らない',
      parseSummary({ decisions: [], todos: [{ text: '送る' }, { text: 1 }], topics: [] }, request.refs, {}) === null);
    host.botSlots.next = async (_, { onSkipped }) => {
      onSkipped([{ candidate: 'two:small', reason: 'quota_high' }], {
        two: { windows: [{ usedPercent: 50, resetsAt: until - 1000 }, { usedPercent: 100, resetsAt: until }] },
      });
      return { target: null, until: until + 1000 };
    };
    const quota = await createSummary(host, input).catch(e => e);
    t.ok('振り分けで満杯の候補を飛ばしたときも、上限のうち最初の解除時刻を返す', quota.code === 'limited' && quota.until === until);
    host.botSlots.next = async () => ({ target: null, unknown: true });
    t.ok('候補なしは上限と区別する', (await createSummary(host, input).catch(e => e)).code === 'unavailable');
  }

  // --- 録る → 止める → 要約
  {
    const h = harness();
    await h.note.start();
    t.ok('録り始めると記録へ書き、溜めた音を接続が整ってから送る', h.note.state.phase === 'recording' && h.audio.length === 1 && h.current.startedAt && h.current.endedAt === null);
    h.emit({ t: 'row', source: 'mic', startMs: 500, endMs: 1500, text: ' こんにちは ' });
    h.emit({ t: 'row', source: 'system', startMs: 2000, endMs: 4000, text: 'よろしくお願いします' });
    h.emit({ t: 'row', source: 'system', startMs: 5000, endMs: 5500, text: '   ' });
    h.flushTimers();
    t.ok('届いた行は話し手の既定つきで記録へ足す（空の行は足さない）', h.current.transcript.rows.length === 2 && h.current.transcript.rows[0].text === 'こんにちは' && h.current.transcript.rows[1].speaker === 'p1');
    h.advance(90_000);
    await h.note.stop();
    t.ok('止めると終わりの時刻と長さを残して要約を頼む', h.current.durationMs === 90_000 && typeof h.current.endedAt === 'string' && h.sent.some(m => m.t === 'summarize' && m.input.rows.length === 2 && m.input.names.m1 && m.input.language === 'ja'));
    t.ok('要約が返ると書き、接続を閉じる', h.current.summary?.v === 1 && h.note.state.summary === 'idle' && h.stats().closed >= 1);

    await new Promise(resolve => setTimeout(resolve, 5));   // 画面が描き直されて、attrs が追いつく
    await h.note.start();
    h.emit({ t: 'row', source: 'mic', startMs: 100, endMs: 900, text: '続きです' });
    h.flushTimers();
    t.ok('続けて録ると、前の長さの後ろに足す', h.current.transcript.rows.length === 3 && h.current.transcript.rows[2].at === 90_100);
    await h.note.dispose();
    t.ok('ページを離れると、録っていれば止めて届いた分を残す（要約は作らない）', h.current.durationMs >= 90_000 && h.sent.filter(m => m.t === 'summarize').length === 1);
  }
  {
    const h = harness();
    await h.note.start();
    h.advance(20_000);
    await h.note.stop();
    t.ok('1 分に満たない録音は要約せず、理由を残す', h.note.state.summary === 'error' && h.note.state.summaryError === 'empty' && !h.sent.some(m => m.t === 'summarize'));
  }
  {
    const h = harness();
    await h.note.start();
    h.emit({ t: 'row', source: 'mic', startMs: 0, endMs: 900, text: '短い' });
    h.advance(20_000);
    await h.note.stop();
    t.ok('行があっても短ければ short', h.note.state.summaryError === 'short');
  }
  {
    const h = harness({ summaryReply: msg => {
      t.ok('画面はホストの要約期限からさらに30秒待つ', [...h.timers.values()].some(timer => timer.ms === INTERNAL_TIMEOUT_MS + 30_000));
      return { t: 'summary-error', id: msg.id, code: 'parse' };
    } });
    await h.note.start();
    h.emit({ t: 'row', source: 'mic', startMs: 0, endMs: 900, text: '内容' });
    h.advance(120_000);
    await h.note.stop();
    t.ok('要約が失敗しても記録は残り、理由が出る', h.note.state.summary === 'error' && h.note.state.summaryError === 'parse' && h.current.transcript.rows.length === 1 && !h.current.summary);
  }
  {
    const h = harness();
    await h.note.start();
    h.emit({ t: 'error', code: 'credit_exhausted', fatal: true });
    await new Promise(resolve => setTimeout(resolve, 20));
    t.ok('致命的な失敗（残高なし）は録るのを終えて知らせる', h.note.state.phase === 'idle' && h.note.state.error?.code === 'credit_exhausted' && typeof h.current.endedAt === 'string');
  }
  {
    // 聞き取りのモデルの初回の取り込み: 進み具合（%）だけを知らせ、取り終わったら消す。読み込みだけのとき（ホストが何も送らない）は何も出ない
    const h = harness();
    await h.note.start();
    h.emit({ t: 'stt-status', source: 'mic', status: 'downloading', percent: 0 });
    h.emit({ t: 'stt-status', source: 'mic', status: 'downloading', percent: 41.6 });
    t.ok('モデルの取り込み: 進み具合（整数の %）が error 欄に出て、録るのは続く', h.note.state.error?.code === 'stt-downloading' && h.note.state.error.percent === 42 && h.note.state.phase !== 'idle');
    h.emit({ t: 'stt-status', source: 'mic', status: 'ready' });
    t.ok('モデルの取り込み: 取り終わったら（ready）消える', h.note.state.error === null);
    h.emit({ t: 'stt-status', source: 'mic', status: 'unavailable', reason: 'download' });
    h.emit({ t: 'stt-status', source: 'mic', status: 'downloading', percent: 5 });
    t.ok('モデルの取り込み: 使えない（unavailable）の表示のあとに取り込みが始まれば、取り込みの表示に替わる', h.note.state.error?.code === 'stt-downloading');
  }
  // --- 文字起こしの書き込みをまとめる（行ごとに全体を書き直すと、長い会議で更新の合計が 2 乗で増える）
  {
    const h = harness();
    await h.note.start();
    const transcriptWrites = () => h.writes.filter(([, key]) => key === 'notetaker:transcript').length;
    for (let i = 0; i < 5; i++) h.emit({ t: 'row', source: 'mic', startMs: i * 1000, endMs: i * 1000 + 500, text: `発言 ${i}` });
    t.ok('行が届いても、その場では書かない（数秒の待ちか行数がたまるまで）', transcriptWrites() === 0 && h.timers.size === 1);
    h.flushTimers();
    t.ok('待ちが終わると、たまった分を 1 回で書く', transcriptWrites() === 1 && h.current.transcript.rows.length === 5);
    for (let i = 0; i < 45; i++) h.emit({ t: 'row', source: 'system', startMs: 10_000 + i * 1000, endMs: 10_500 + i * 1000, text: `返事 ${i}` });
    t.ok('行が 20 たまるごとに、待たずに書く（45 行で 2 回。残りの 5 行は待ち）', transcriptWrites() === 3 && h.current.transcript.rows.length === 45 && h.timers.size === 1, String(transcriptWrites()));
    h.advance(60_000);
    await h.note.stop();
    t.ok('止めたら残りも書き切る（待ちのタイマーは捨てる）', h.writes.some(([patch, key]) => key === 'notetaker:stop' && patch.transcript.rows.length === 50));
    t.ok('止めた後に、遅れて書く分は残らない', ![...h.timers.values()].some(({ ms }) => ms < 16_000));
  }
  {
    const h = harness();
    await h.note.start();
    h.emit({ t: 'row', source: 'mic', startMs: 0, endMs: 500, text: '離れる直前の発言' });
    await h.note.dispose();
    t.ok('ページを離れるときも、書いていない分を書き切る', h.current.transcript.rows.length === 1 && h.current.transcript.rows[0].text === '離れる直前の発言' && ![...h.timers.values()].some(({ ms }) => ms < 16_000));
  }
  {
    const h = harness();
    await h.note.start();
    h.emit({ t: 'row', source: 'mic', startMs: 0, endMs: 500, text: '接続が切れる前の発言' });
    h.emit({ t: 'error', code: 'credit_exhausted', fatal: true });
    await new Promise(resolve => setTimeout(resolve, 20));
    t.ok('致命的な失敗で終えるときも、届いた分は残る', h.current.transcript.rows.length === 1);
  }

  // --- 途中の文字（partial）: 画面の状態だけで持ち、確定の行が来たら置き換わる。ページへは書かない
  {
    t.ok('初めのタブは文字起こし（置いた直後・録っている間・開き直したとき。選んだタブは画面の中だけで覚える）', INITIAL_TAB === 'transcript');
    const h = harness();
    await h.note.start();
    h.emit({ t: 'partial', source: 'mic', utt: 3, startMs: 500, text: ' こんにち ' });
    t.ok('途中の文字は話し手ごとに 1 行、画面の状態へ出る（時刻は録り始めからの位置）', h.note.state.partials.length === 1 && h.note.state.partials[0].source === 'mic' && h.note.state.partials[0].text === 'こんにち' && h.note.state.partials[0].at === 500 && h.note.state.partials[0].utt === 3);
    h.emit({ t: 'partial', source: 'mic', utt: 3, startMs: 500, text: ' こんにちは、今日は ' });
    h.emit({ t: 'partial', source: 'system', utt: 1, startMs: 200, text: 'もしもし' });
    t.ok('同じ話し手の途中の文字は伸びて置き換わり、別の話し手は別の行（時刻の順）', h.note.state.partials.length === 2 && h.note.state.partials[0].source === 'system' && h.note.state.partials[1].text === 'こんにちは、今日は');
    h.emit({ t: 'partial', source: 'mic', utt: 4, startMs: 9000, text: '   ' });
    h.emit({ t: 'partial', source: 'other', utt: 5, startMs: 9000, text: '知らない出どころ' });
    t.ok('空の文字・知らない出どころは無視する', h.note.state.partials.length === 2);
    h.flushTimers();
    t.ok('途中の文字はページへ書かない（記録の行にも書き込みにも入らない）', (h.current.transcript?.rows.length ?? 0) === 0 && !JSON.stringify(h.writes).includes('こんにち') && !JSON.stringify(h.writes).includes('もしもし'));

    h.emit({ t: 'row', source: 'mic', utt: 3, startMs: 500, endMs: 2500, text: 'こんにちは、今日は晴れです' });
    h.flushTimers();
    t.ok('同じ話し手・同じ発話の確定の行が来たら、その話し手の途中の文字を消して行へ置き換える（別の話し手の分は残す）',
      h.note.state.partials.length === 1 && h.note.state.partials[0].source === 'system' && h.current.transcript.rows.length === 1 && h.current.transcript.rows[0].text === 'こんにちは、今日は晴れです');

    h.emit({ t: 'drop', source: 'system', utt: 1 });
    t.ok('drop（確定が空だった発話）は途中の文字を消す', h.note.state.partials.length === 0);

    h.emit({ t: 'partial', source: 'mic', utt: 8, startMs: 6000, text: '次の発話' });
    h.emit({ t: 'row', source: 'mic', utt: 7, startMs: 3000, endMs: 4000, text: '前の発話の遅れた確定' });
    t.ok('前の発話の確定の行（utt が小さい）は、いま話している次の発話の途中の文字を消さない', h.note.state.partials.length === 1 && h.note.state.partials[0].utt === 8);

    h.advance(90_000);
    await h.note.stop();
    t.ok('止めたら途中の文字は残さない', h.note.state.partials.length === 0);
    h.emit({ t: 'partial', source: 'mic', utt: 9, startMs: 100, text: '止めた後に遅れて届いた' });
    t.ok('録っていないときに届いた途中の文字は出さない', h.note.state.partials.length === 0);
  }
  // --- 確定の行は、ページへのまとめ書き（15 秒・20 行）を待たずに画面の状態（live）へ出る。途中の文字が消えたその場で、行が入る
  {
    const h = harness();
    await h.note.start();
    await new Promise(resolve => setTimeout(resolve, 5));   // 録り始めの書き込みに attrs が追いつく
    h.emit({ t: 'partial', source: 'mic', utt: 1, startMs: 500, text: 'こんにち' });
    h.emit({ t: 'row', source: 'mic', utt: 1, startMs: 500, endMs: 2000, text: ' こんにちは ' });
    const transcriptWrites = () => h.writes.filter(([, key]) => key === 'notetaker:transcript').length;
    t.ok('確定の行は届いたその場で live に入り、途中の文字と入れ替わる（ページへはまだ書かない）',
      h.note.state.partials.length === 0 && h.note.state.live.length === 1 && h.note.state.live[0].text === 'こんにちは' && h.note.state.live[0].at === 500
      && h.note.state.live[0].speaker === 'm1' && transcriptWrites() === 0);
    h.note.settle();
    t.ok('attrs に載る前は、settle しても live に残る', h.note.state.live.length === 1);
    h.emit({ t: 'row', source: 'system', utt: 1, startMs: 2500, endMs: 3000, text: 'はい' });
    t.ok('次の行も足される（時刻の順）', h.note.state.live.map(r => r.text).join() === 'こんにちは,はい');
    h.flushTimers();
    await new Promise(resolve => setTimeout(resolve, 5));   // まとめ書きに attrs が追いつく
    h.note.settle();
    t.ok('ページへ書いて attrs に載ったら、live から外す', transcriptWrites() === 1 && h.note.state.live.length === 0);
    h.emit({ t: 'row', source: 'mic', utt: 2, startMs: 4000, endMs: 5000, text: '続き' });
    t.ok('外した行は戻らず、新しい行だけが live に入る', h.note.state.live.map(r => r.text).join() === '続き');
    h.advance(90_000);
    await h.note.stop();
    await new Promise(resolve => setTimeout(resolve, 5));
    h.note.settle();
    t.ok('止めた書き込みが attrs に載ったら live は空（後で記録を消しても、行が画面に戻らない）', h.note.state.live.length === 0);
  }
  {
    const h = harness({ startError: Object.assign(new Error('denied'), { reason: 'denied' }) });
    await h.note.start();
    t.ok('マイクが許可されなければ録り始めず、理由を出す', h.note.state.phase === 'idle' && h.note.state.error?.code === 'denied' && !h.current.startedAt);
  }
  {
    const h = harness({ attrs: { transcript: { v: 1, rows: [row('a', 0, 'mic', 'x')], speakers: {}, me: 'm1' }, durationMs: 120_000 } });
    await h.note.summarize();
    t.ok('録り直さなくても、今の記録から要約を作り直せる', h.current.summary?.v === 1 && h.sent.some(m => m.t === 'hello' && m.transcribe === false));
  }

  // --- 話者を分ける: 声の特徴のまとめ方（数だけ。音は扱わない）
  const A = unit([1, 0.05, 0, 0]), A2 = unit([1, -0.05, 0.02, 0]), B = unit([0, 1, 0.05, 0]), B2 = unit([0.03, 1, 0, 0]), C = unit([0.3, 0, 1, 0]);
  t.ok('似た声は同じ群、違う声は別の群（番号は最初に出た順）',
    clusterVoices([{ e: A, d: 2000 }, { e: B, d: 2500 }, { e: A2, d: 3000 }, { e: B2, d: 2000 }]).join() === '0,1,0,1');
  t.ok('1 秒に満たない行は、いちばん近い群へ寄せる', clusterVoices([{ e: A, d: 2000 }, { e: B, d: 2500 }, { e: A2, d: 3000 }, { e: B2, d: 2000 }, { e: unit([1, 0.2, 0, 0]), d: 400 }]).join() === '0,1,0,1,0');
  t.ok('声の合計が 4 秒に満たない群は、いちばん近い大きな群へ寄せる',
    clusterVoices([{ e: A, d: 2000 }, { e: A2, d: 3000 }, { e: B, d: 2500 }, { e: B2, d: 2000 }, { e: C, d: 1500 }]).join() === '0,0,1,1,0');
  t.ok('行が無ければ空', clusterVoices([]).length === 0);
  {
    const voices = new Map([['m-a', { e: A, d: 3000, l: 0.05 }], ['m-b', { e: B, d: 3000, l: 0.4 }], ['m-a2', { e: A2, d: 3000, l: 0.06 }], ['m-b2', { e: B2, d: 3000, l: 0.5 }],
      ['s-a', { e: A, d: 3000 }], ['s-b', { e: B, d: 3000 }], ['s-a2', { e: A2, d: 3000 }], ['s-b2', { e: B2, d: 3000 }]]);
    const rows = [['m-a', 'mic'], ['m-b', 'mic'], ['m-a2', 'mic'], ['m-b2', 'mic'], ['s-a', 'system'], ['s-b', 'system'], ['s-a2', 'system'], ['s-b2', 'system']]
      .map(([id, source]) => ({ id, source, speaker: defaultSpeaker(source) }));
    const them = planSpeakers({ rows, voices, split: 'them' });
    t.ok('相手だけ: マイクの行は全部「自分」、PC の音の行は相手ごとに分ける', ['m-a', 'm-b', 'm-a2', 'm-b2'].every(id => them.assign[id] === 'm1')
      && them.assign['s-a'] === 'p1' && them.assign['s-b'] === 'p2' && them.assign['s-a2'] === 'p1' && them.me === null && !them.resetMic);
    const all = planSpeakers({ rows, voices, split: 'all' });
    t.ok('全員: マイクにいちばん大きく入った声が「自分」（m1）、ほかは同席', all.assign['m-b'] === 'm1' && all.assign['m-b2'] === 'm1' && all.assign['m-a'] === 'm2' && all.me === 'm1' && all.resetMic);
    t.ok('PC の音は変えない（pc: false）', !('s-a' in planSpeakers({ rows, voices, split: 'all', pc: false }).assign));
    const kept = planSpeakers({ rows: [{ id: 'old', source: 'system', speaker: 'p2', old: true }, { id: 's-a', source: 'system', speaker: 'p1' }, { id: 's-b', source: 'system', speaker: 'p1' }],
      voices: new Map([['old', { e: B2, d: 3000 }], ['s-a', { e: A, d: 5000 }], ['s-b', { e: B, d: 4000 }]]), split: 'them' });
    t.ok('続けて録ると、前の行の鍵を引き継ぎ（前の行は動かさない）、新しい声には次の番号', kept.assign['s-b'] === 'p2' && kept.assign['s-a'] === 'p3' && !('old' in kept.assign));
    let named = renameSpeaker(renameSpeaker(emptyTranscript(), 'm2', '佐藤'), 'p1', '田中');
    named = { ...setSelf(addRow(named, row('m-a', 0, 'mic', '同席の声')), 'm2') };
    const applied = applyPlan(named, { assign: { 'm-a': 'm1' }, me: 'm1', resetMic: true });
    t.ok('マイクを分け直すと、マイク側の名前と「自分」の入れ替えを外す（相手の名前は残す）',
      applied.me === 'm1' && !applied.speakers.m2 && speakerName(applied, 'p1') === '田中' && applied.rows[0].speaker === 'm1');
  }

  // --- 話者を分ける: 最後に選んだものが新しいブロックの既定（⑩）
  {
    const store = new Map();
    const storage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
    t.ok('何も選んでいなければ 相手だけ', lastSplit(storage) === 'them' && lastSplit(undefined) === 'them');
    rememberSplit('all', storage);
    rememberSplit('nobody', storage);
    t.ok('選んだものを覚え、知らない値は覚えない', lastSplit(storage) === 'all');
    t.ok('ブロックの今の選択: 決めていればそれ、録った後で未決なら 相手だけ、まだ録っていなければ最後に選んだもの',
      splitOf({ split: 'them' }, storage) === 'them' && splitOf({ transcript: { rows: [row('a', 0, 'mic', 'x')] } }, storage) === 'them' && splitOf({}, storage) === 'all');
  }

  // --- 話者を分ける: 止めた後に分ける（⑧）
  const REF = '0123abcd-0123-4abc-8abc-0123456789ab';
  const voicesOf = { v: 1, model: 'fake', dim: 4, ref: REF };
  const splitReply = msg => ({ t: 'diarized', id: msg.id, plan: { assign: Object.fromEntries(msg.rows.filter(r => r.source === 'system').map((r, i) => [r.id, i ? 'p2' : 'p1'])), me: null, resetMic: false }, voices: voicesOf });
  const recordTwo = async (h) => {
    await h.note.start();
    h.emit({ t: 'row', source: 'mic', startMs: 0, endMs: 900, text: 'はじめます', vid: 'v0' });
    h.emit({ t: 'row', source: 'system', startMs: 1000, endMs: 3000, text: 'よろしくお願いします', vid: 'v1' });
    h.emit({ t: 'row', source: 'system', startMs: 4000, endMs: 6000, text: '別の人です', vid: 'v2' });
    h.advance(90_000);
  };
  // 要約の担当は、根拠の行（3 行目 = 分けた後は p2）の話し手で書く
  const todoReply = msg => ({ t: 'summary', id: msg.id, summary: { v: 1, at: 7, sections: [{ kind: 'todos', items: [{ text: '資料を送る', owner: 'p1', cites: [msg.input.rows[2].id], done: false }] }] } });
  {
    const owner = { place: 'pc', page: 'p1', block: 'b1' };
    const h = harness({ voice: 'ok', diarizeReply: splitReply, summaryReply: todoReply, owner });
    await recordTwo(h);
    await h.note.stop();
    const hello = h.sent.find(m => m.t === 'hello');
    t.ok('録り始めの hello に「話者を分ける」を付ける（相手だけなら、ホストはマイクの音を送る用に持たない）', hello?.transcribe === true && hello.split === 'them');
    const ask = h.sent.find(m => m.t === 'diarize');
    t.ok('止めると、行と声の印を送って分けてもらう（既定は 相手だけ・前の行は無い）',
      ask && ask.split === 'them' && ask.mic === 'keep' && ask.pc === true && !('cloud' in ask) && ask.rows.length === 3 && ask.rows[1].vid === 'v1' && !ask.rows.some(r => r.old));
    t.ok('分けるときにブロックの場所（owner）を添える（ホストの整理が確かめる先）', JSON.stringify(ask?.owner) === JSON.stringify(owner));
    const split = h.writes.find(([, key]) => key === 'notetaker:split')?.[0];
    t.ok('返ってきた案を記録に当て、声の特徴の置き場所と選択を書く', split?.transcript.rows[2].speaker === 'p2' && split.voices.ref === REF && split.split === 'them');
    t.ok('分けている間は待ちの印（all）を出し、終わると消える', h.states.some(s => s.splitting === 'all') && h.note.state.splitting === null);
    const summary = h.sent.find(m => m.t === 'summarize');
    t.ok('要約は分け終わるのを待たずに作り始める', summary && !h.sent.slice(0, h.sent.indexOf(summary)).some(m => m.t === 'diarized'));
    const owners = h.writes.filter(([, key]) => key === 'notetaker:summary').map(([patch]) => patch.summary.sections[0].items[0].owner);
    t.ok('要約の担当は、分けた後の話し手に付け替えて書き直す', owners.join() === 'p1,p2' && h.current.summary.sections[0].items[0].owner === 'p2', JSON.stringify(owners));
    t.ok('分けるのと要約の両方が終わってから接続を閉じる', h.stats().closed === 1);
  }
  {
    const h = harness({ voice: 'ok', diarizeReply: msg => ({ t: 'diarize-error', id: msg.id, code: 'failed' }) });
    await recordTwo(h);
    await h.note.stop();
    t.ok('分けられなくても記録は 自分・相手 のまま残り、理由を出して要約へ進む',
      h.note.state.splitError === 'failed' && h.current.transcript.rows.every(r => r.speaker === defaultSpeaker(r.source)) && h.current.summary?.v === 1);
  }
  {
    const h = harness({ voice: 'none', diarizeReply: splitReply });
    await recordTwo(h);
    await h.note.stop();
    t.ok('ホストが特徴を取れない（none）なら分けない', !h.sent.some(m => m.t === 'diarize') && h.current.summary?.v === 1);
  }
  {
    const before = { v: 1, rows: [row('a', 0, 'system', 'x', 'p1'), row('b', 1000, 'system', 'y', 'p1'), row('c', 2000, 'mic', 'z', 'm1')] };
    const after = { ...before, rows: [{ ...before.rows[0], speaker: 'p2' }, { ...before.rows[1], speaker: 'p2' }, before.rows[2]] };
    const summary = { v: 1, at: 1, sections: [{ kind: 'decisions', items: [{ text: 'd', cites: ['a'] }] }, { kind: 'todos', items: [
      { text: 't1', owner: 'p1', cites: ['a', 'b'] }, { text: 't2', owner: 'm1', cites: ['c'] }, { text: 't3', owner: 'p1', cites: [] }, { text: 't4', cites: ['a'] }] }] };
    const moved = remapSummaryOwners(summary, before, after);
    const items = moved.sections[1].items;
    t.ok('担当の付け替え: 根拠の行が分けた後に誰になったかで決め、根拠が無く分けた後に居ない鍵は担当を外す・担当の無い項目と決定は変えない',
      items[0].owner === 'p2' && items[1].owner === 'm1' && !('owner' in items[2]) && !('owner' in items[3]) && moved.sections[0] === summary.sections[0], JSON.stringify(items));
    t.ok('担当の付け替え: 変わらなければ同じものを返す', remapSummaryOwners(summary, before, before) === summary);
  }

  // --- 話者を分ける: 録った後に選び直す（⑫）
  const roomRecord = () => {
    let record = emptyTranscript();
    record = addRow(record, row('a', 0, 'mic', '自分の声', 'm1'));
    record = addRow(record, row('b', 3000, 'mic', '同席の声', 'm2'));
    record = addRow(record, row('c', 6000, 'system', '相手の声', 'p1'));
    return setSelf(renameSpeaker(record, 'm2', '佐藤'), 'm2');
  };
  {
    const h = harness({ attrs: { transcript: roomRecord(), split: 'all', voices: voicesOf, durationMs: 120_000 } });
    await h.note.resplit('them');
    const [patch] = h.writes.at(-1);
    t.ok('相手だけに変えると、その場でマイクの行を全部「自分」に戻す（接続しない）',
      patch.split === 'them' && patch.transcript.rows.filter(r => r.source === 'mic').every(r => r.speaker === 'm1') && patch.transcript.me === 'm1' && !patch.transcript.speakers.m2
      && patch.transcript.rows[2].speaker === 'p1' && !h.sent.length);
  }
  {
    const h = harness({ attrs: { transcript: roomRecord(), split: 'them', voices: voicesOf, durationMs: 120_000 },
      diarizeReply: msg => ({ t: 'diarized', id: msg.id, plan: { assign: { a: 'm1', b: 'm2' }, me: 'm1', resetMic: true }, voices: voicesOf }) });
    await h.note.resplit('all');
    const ask = h.sent.find(m => m.t === 'diarize');
    const [patch, key] = h.writes.at(-1);
    t.ok('全員に変えると、残した特徴でマイクの行だけを分け直す（音は送らない）',
      h.sent.some(m => m.t === 'hello' && m.transcribe === false) && ask?.mic === 'fresh' && ask.pc === false && ask.voices.ref === REF && ask.rows.every(r => r.old && !r.vid));
    t.ok('分け直した結果と選択を書き、接続を閉じる', key === 'notetaker:split' && patch.split === 'all' && patch.transcript.rows[1].speaker === 'm2' && h.stats().closed >= 1
      && h.states.some(s => s.splitting === 'mic') && h.note.state.splitting === null);
  }
  {
    const h = harness({ attrs: { transcript: roomRecord(), split: 'them', durationMs: 120_000 } });
    await h.note.resplit('all');
    t.ok('特徴が残っていなければ、選択だけ変える（次に録る分から全員で分ける）', h.writes.length === 1 && h.writes[0][0].split === 'all' && !h.writes[0][0].transcript && !h.sent.length);
  }
  {
    const h = harness({ attrs: { transcript: roomRecord(), durationMs: 120_000 } });
    await h.note.resplit('them');
    t.ok('今と同じものを選ぶと、記録は変えず選択だけ残す', h.writes.length === 1 && Object.keys(h.writes[0][0]).join() === 'split');
  }

  {
    // 録った PC が別（特徴のファイルはその PC にだけある）: 置き場所は消さずに残し、理由（elsewhere）を出す
    const h = harness({ attrs: { transcript: roomRecord(), split: 'them', voices: voicesOf, durationMs: 120_000 },
      diarizeReply: msg => ({ t: 'diarize-error', id: msg.id, code: 'elsewhere' }) });
    await h.note.resplit('all');
    t.ok('ほかの PC で分け直そうとしたら、ブロックの置き場所（voices）を消さず、録った PC でだけ分け直せると知らせる',
      h.note.state.splitError === 'elsewhere' && !h.writes.some(([patch]) => 'voices' in patch) && h.current.voices === voicesOf && h.note.state.splitting === null);
  }

  // --- 声の特徴を消すのは画面ではなく、録った PC の整理（core/voice/notes-voices.mjs の sweep）。文字起こしを消しても voices の置き場所を消すだけ
  {
    const cleared = clearedRecording();
    t.ok('文字起こしを消すと、ブロックの置き場所（voices）も消す（ファイルは整理が片付ける）', 'voices' in cleared && cleared.voices === null);
  }

  // --- ページの文書（本物の検証）。null は「その項目を消す」ので、録り始めの endedAt: null や、消去の差分（clearedRecording）が通る
  {
    const doc = createPageDocument();
    const id = insertBlock(doc, { type: 'notetaker', attrs: {} });
    setBlockAttributes(doc, id, { transcript: emptyTranscript(), startedAt: '2026-12-11T01:00:00.000Z', endedAt: null });
    setBlockAttributes(doc, id, { endedAt: '2026-12-11T01:05:00.000Z', durationMs: 300_000 });
    setBlockAttributes(doc, id, clearedRecording());
    const attrs = doc.getXmlFragment('default').get(0).getAttributes();
    t.ok('null を含む差分が文書の検証を通り、項目は消える', !('endedAt' in attrs) && !('transcript' in attrs) && !('startedAt' in attrs));
  }
}
