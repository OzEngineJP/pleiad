// ノートテイカー: 記録の形・行の足し方（マイクの拾い直しを落とす）・話し手の差し込み口・要約の取り込み・ブロックの検証・1 つぶんの動き（偽の接続と録音）
import { addPost, addRow, applySpeakers, clearedRecording, clock, defaultSpeaker, emptyTranscript, isNotetakerAttrs, notetakerText,
  removePost, renameSpeaker, selfKey, setSelf, speakerLabel, speakerName } from '../../core/notetaker/record.mjs';
import { parseSummary, summaryRequest } from '../../core/notetaker/summary.mjs';
import { createPageDocument, insertBlock, setBlockAttributes } from '../../core/workspace-data/document.mjs';
import { createNotetaker } from '../../web/ui/workspace-pages/notetaker/controller.mjs';

export const name = 'notetaker';
export const title = 'ノートテイカー: 記録の形・話し手の差し込み口・要約の取り込み・録る→止める→要約の流れ';

const row = (id, at, source, text, speaker = defaultSpeaker(source)) => ({ id, at, end: at + 1000, source, speaker, text });

/** 偽の接続と録音。サーバーの返事（ready・stopped・summary）は送った直後に返す */
function harness({ attrs = {}, summaryReply, startError } = {}) {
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
        if (msg.t === 'stop') h.onJson({ t: 'stopped' });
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
    onState: state => states.push(state),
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
  t.ok('依頼は番号つきの行・名前・メモを持ち、番号から行の id へ戻せる', request.body.messages[1].content.includes('[r2 00:04] 田中: 資料を送ります') && request.refs.get('r2') === 'r2' && request.body.messages[1].content.includes('- 宿題'));
  const parsed = parseSummary(JSON.stringify({ decisions: [], todos: [{ text: '資料を送る', owner: '@田中', cites: ['r2', 'r99'] }], topics: [{ text: '資料', cites: [] }] }),
    request.refs, { m1: '自分', p1: '田中' }, { at: '2026-01-01T00:00:00.000Z' });
  t.ok('要約は、担当を話し手の鍵へ戻し、知らない番号の根拠は落とす', parsed.sections[1].items[0].owner === 'p1' && parsed.sections[1].items[0].cites.join() === 'r2' && parsed.sections[1].items[0].done === false);
  t.ok('壊れた返事は null', parseSummary('これは JSON ではない', request.refs, {}) === null);
  t.ok('取り込んだ要約はブロックの検証を通る', isNotetakerAttrs({ summary: parsed }));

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
    const h = harness({ summaryReply: msg => ({ t: 'summary-error', id: msg.id, code: 'parse' }) });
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
