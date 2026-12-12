import { generate } from '../lib/fake-tts-runner.mjs';
// チャンネルの通話の声（core/voice/call-voice.mjs。C4）: 2 人の端末の声を偽の聞き取り（PC の中のモデルの身代わり）で書き起こし、話した人の身分でスレッドへ書く・
// 呼ばれた bot の返事は部屋に 1 回だけ合成して全員へ流す・上限は bot が話した音の長さだけで数える・部屋の出来事（出た・終わり・共有）。
// 部屋の知らせ（core/call/room.mjs の onChange）と、bot の名前に @ を付ける tagBotNames も。
import { EventEmitter } from 'node:events';
import { createCallVoice, tagBotNames } from '../../core/voice/call-voice.mjs';
import { createCallRooms } from '../../core/call/room.mjs';
import { BINARY_AUDIO } from '../../core/voice/session.mjs';
import { CALL_LIMIT_MINUTES, DAILY_LIMIT_MINUTES } from '../../core/voice/settings.mjs';
import { startFakeOpenRouter, toneFrame } from '../lib/fake-openrouter.mjs';

export const name = 'call-voice';
export const title = 'チャンネルの通話の声: 2 人の書き起こしを話した人の身分でスレッドへ・bot の声は 1 回だけ合成して全員へ・上限は bot の声だけで数える・出た・終わり・共有の印・@ の付け方・部屋の知らせ';

const CH = 'c_call';
// wait: 偽の聞き取り・読み上げの非同期の結果を待つ（出来事の口が無いので、条件を短い間隔で見る）
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 8000) { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(10); } return fn(); }

/** ws の代わり: 送った JSON とバイナリを溜める。close で 'close' を出す */
function fakeWs() {
  const ws = new EventEmitter();
  Object.assign(ws, { OPEN: 1, readyState: 1, json: [], audio: [], closedWith: null });
  ws.send = (data, opts) => { if (opts?.binary) ws.audio.push(Buffer.from(data)); else ws.json.push(JSON.parse(data)); };
  ws.close = (code) => { if (ws.readyState !== 1) return; ws.readyState = 3; ws.closedWith = code; ws.emit('close', code); };
  ws.hello = (target) => ws.emit('message', Buffer.from(JSON.stringify({ t: 'hello', target })), false);
  ws.msg = (o) => ws.emit('message', Buffer.from(JSON.stringify(o)), false);
  ws.frames = (voiced, n) => { for (let i = 0; i < n; i++) ws.emit('message', toneFrame(voiced), true); };
  /** 1 つの発話（声 8 枚 → 無音）。ノートテイカーと同じ切り方（NOTES_CUT）で 1 つの確定になる長さ */
  ws.speak = () => { ws.frames(false, 3); ws.frames(true, 8); ws.frames(false, 16); };
  return ws;
}

export default async function (t) {
  let spoken = '';
  const api = await startFakeOpenRouter({ transcripts: () => spoken });
  const roomPeers = new Map([[CH, [{ id: 'pa', uid: 'ua' }, { id: 'pb', uid: 'ub' }]]]);
  const rooms = { get: (id) => (roomPeers.has(id) ? { peers: roomPeers.get(id) } : null) };
  const posts = [];
  let threadSeq = 0;
  // ua はオーナー、ub はメンバー。メンバーの身分で呼べるのはチャンネル・知らせ・call.* だけ（#823）なので、ub の bots.list は断る。
  // bot の名前はホストの bot の一覧（listBots。オーナーの権限）から引くので、メンバーの発話にも @ が付く
  const BOTS = [{ id: 'b_owl', name: 'Owl' }, { id: 'b_kit', name: 'Kit' }, { id: 'b_far', name: '議題' }];
  const MEMBERS = new Set(['ub']);
  const invoked = [];
  const invokeFor = (uid) => async (op, args) => {
    invoked.push({ uid, op });
    if (op === 'channels.post') { posts.push({ uid, ...args }); return { id: args.threadId ? `r_${posts.length}` : `th_${++threadSeq}` }; }
    if (op === 'channels.get') return { id: args.channelId, members: ['b_owl', 'b_kit'] };
    if (op === 'bots.list') {
      if (MEMBERS.has(uid)) throw Object.assign(new Error('members cannot call bots.list'), { code: 'FORBIDDEN' });
      return { bots: BOTS };
    }
    throw new Error(`unexpected ${op}`);
  };
  let listBotsCalls = 0;
  const listBots = async () => { listBotsCalls++; return BOTS; };
  const adds = [];
  let todayCall = 0;
  const usage = { add: async (d) => { adds.push(d); }, today: async () => ({ callSeconds: todayCall, ttsChars: 0 }) };
  const phrases = () => ({ code: 'コード', table: '表', log: 'ログ', shareOn: '画面の共有を始めました', shareOff: '画面の共有を終えました' });
  // 聞き取りの身代わり: spoken をそのまま返す（試験用の合成器 は読み上げだけ受ける）
  let sttCalls = 0;
  const stt = { model: 'cohere-transcribe-2-nano-int4', transcribe: async () => { sttCalls++; return { text: spoken, model: 'cohere-transcribe-2-nano-int4', tookMs: 1 }; } };
  let voice;
  const make = (clients = {}) => createCallVoice({
    rooms, clients: { stt, generate: (...args) => generate(...args, api.url), ...clients }, usage, phrases, sockets: new Map(), uiLang: () => 'ja', getPrefs: async () => ({ voice }),
    listBots,
  });
  const ready = (ws) => waitFor(() => ws.json.some((m) => m.t === 'ready' || m.t === 'error'));
  const say = async (cv, ws, text) => {
    spoken = text;
    const before = ws.json.filter((m) => m.t === 'final').length;
    const posted = posts.length;
    ws.speak();
    await waitFor(() => ws.json.filter((m) => m.t === 'final').length > before);
    await waitFor(() => posts.length > posted);
    await cv.idle(CH);
  };
  /** bot の会話の出来事（host.mjs の振り分けが、スレッドを見る部屋の声へ渡すもの）で 1 回返事する */
  const botTurn = (w, text) => { w.onAgentEvent({ type: 'userMessage' }); w.onAgentEvent({ type: 'text.delta', text }); w.onAgentEvent({ type: 'text.end' }); w.onAgentEvent({ type: 'turnEnd' }); };
  const pcmOf = (ws) => ws.audio.filter((b) => b[0] === BINARY_AUDIO).reduce((n, b) => n + b.length - 5, 0);

  try {
    // ---- 入る: 部屋の席（call.join の id）と人（uid）が合う接続だけ
    let prepared = 0;
    const run = (...args) => generate(...args, api.url);
    run.prepare = async () => { prepared++; throw new Error('offline'); };
    const speakers = [];
    const qwen = { warmup: async () => {}, status: () => ({ phase: 'ready' }),
      synthesize: async (_, { voice, onChunk }) => { speakers.push(voice); onChunk(Buffer.alloc(480)); } };
    const cv = make({ generate: run, qwen });
    const a = fakeWs(), b = fakeWs(), intruder = fakeWs(), lost = fakeWs();
    cv.connect(a, { uid: 'ua', invoke: invokeFor('ua') });
    cv.connect(b, { uid: 'ub', invoke: invokeFor('ub') });
    cv.connect(intruder, { uid: 'ux', invoke: invokeFor('ux') });
    cv.connect(lost, { uid: 'ua', invoke: invokeFor('ua') });
    a.hello({ kind: 'call', channelId: CH, peer: 'pa' });
    b.hello({ kind: 'call', channelId: CH, peer: 'pb' });
    intruder.hello({ kind: 'call', channelId: CH, peer: 'pa' });
    lost.hello({ kind: 'call', channelId: CH, peer: 'no-such-seat' });
    await Promise.all([ready(a), ready(b), ready(intruder), ready(lost)]);
    t.ok('同じ部屋で初回参加時だけ準備し、失敗しても通話できる', prepared === 1);
    const ra = a.json.find((m) => m.t === 'ready');
    t.ok('入る: 2 人とも ready（再生レート 24000・上限は 1 回 30 分・1 日 120 分）',
      ra?.rate === 24000 && ra.limits.callMinutes === CALL_LIMIT_MINUTES && ra.limits.dailyMinutes === DAILY_LIMIT_MINUTES && !('limited' in ra) && b.json.some((m) => m.t === 'ready'));
    t.ok('入る: ほかの人の席を名乗る接続・部屋に無い席は call-not-joined（fatal）で閉じる',
      intruder.json[0]?.code === 'call-not-joined' && intruder.json[0].fatal === true && intruder.readyState === 3
      && lost.json[0]?.code === 'call-not-joined' && lost.readyState === 3);

    // ---- A が bot を呼ぶ → 新しいスレッドを A の身分で作る（名前に @ を付ける）
    await say(cv, a, 'Owl echo:了解です');
    t.ok('書き起こし: 確定は話した本人の接続へだけ（B には partial・final が届かない）',
      a.json.some((m) => m.t === 'final' && m.text === 'Owl echo:了解です') && !b.json.some((m) => m.t === 'final' || m.t === 'partial'));
    t.ok('書き起こし: 通話の最初の投稿は、話した A の身分で流れへ（新しいスレッド）。bot の名前の前に @ を付ける',
      posts[0]?.uid === 'ua' && posts[0].channelId === CH && !('threadId' in posts[0]) && posts[0].text === '@Owl echo:了解です', JSON.stringify(posts[0]));
    t.ok('書き起こし: その投稿がこの通話のスレッドになる', cv.threadOf(CH) === 'th_1');
    const [w] = [...cv.watchers()];
    t.ok('振り分け: 部屋の声はスレッドの bot の会話を見る（target は thread）', w?.target?.kind === 'thread' && w.target.channelId === CH && w.target.threadId === 'th_1');

    // ---- bot の返事: 部屋に 1 回だけ合成して、2 人へ同じ音
    const tts0 = api.records.tts.length;
    botTurn(w, '了解です。');
    await waitFor(() => a.json.some((m) => m.t === 'seg.end') && b.json.some((m) => m.t === 'seg.end'));
    await waitFor(() => a.json.some((m) => m.t === 'turn.end') && b.json.some((m) => m.t === 'turn.end'));
    t.ok('bot の声: 聞く人が 2 人でも合成は 1 回（試験用の合成器 への読み上げの要求が 1 つ）',
      api.records.tts.length - tts0 === 1 && api.records.tts.at(-1).input === '了解です。' && api.records.tts.at(-1).auth === '', JSON.stringify(api.records.tts.map((r) => r.input)));
    const ida = a.audio.filter((x) => x[0] === BINARY_AUDIO).map((x) => x.readUInt32LE(1));
    const idb = b.audio.filter((x) => x[0] === BINARY_AUDIO).map((x) => x.readUInt32LE(1));
    t.ok('bot の声: 2 人に同じ文の id・同じ長さの音が届く（[1][id][PCM]）', ida.length > 0 && JSON.stringify(ida) === JSON.stringify(idb) && pcmOf(a) === pcmOf(b) && pcmOf(a) > 0);
    t.ok('bot の声: seg・turn.end は全員へ', a.json.some((m) => m.t === 'seg' && m.text === '了解です。') && b.json.some((m) => m.t === 'seg' && m.text === '了解です。'));
    const callSec = adds.filter((d) => 'callSeconds' in d).reduce((n, d) => n + d.callSeconds, 0);
    t.ok('上限の数え方: 使った時間（callSeconds）は bot が話した音の長さだけ（流した PCM ÷ 2 ÷ 24000）。2 人へ流しても 1 回分',
      Math.abs(callSec - pcmOf(a) / 2 / 24000) < 1e-6, `${callSec} vs ${pcmOf(a) / 2 / 24000}`);
    t.ok('上限の数え方: 聞き取り（PC の中）の時間は台帳に足さない', adds.every((d) => !('sttSeconds' in d)));

    // ---- B が話す → 同じスレッドへ B の身分で
    await say(cv, b, '次はKitやって');
    t.ok('書き起こし: B の発言は B の身分で同じスレッドへ（話した人ごとの投稿）。名前の直後が字なら空白を挟んで @ を付ける',
      posts[1]?.uid === 'ub' && posts[1].threadId === 'th_1' && posts[1].text === '次は@Kit やって', JSON.stringify(posts[1]));
    t.ok('書き起こし: チャンネルのメンバーでない bot の名前には @ を付けない', !posts.some((p) => p.text.includes('@議題')));
    t.ok('bot の名前: 話した人の身分では bots.list を呼ばず、ホストの bot の一覧（listBots）から引く（メンバーの身分は bots.list を断られる）',
      !invoked.some((c) => c.op === 'bots.list') && listBotsCalls >= 2, JSON.stringify(invoked.filter((c) => c.op !== 'channels.post')));
    t.ok('書き起こし: B の確定は B の接続へだけ', b.json.some((m) => m.t === 'final') && a.json.filter((m) => m.t === 'final').length === 1);

    // ---- スピーカーを切った人へは流さない。合成はやはり 1 回
    b.msg({ t: 'spk', on: true });
    const bAudio = b.audio.length, ttsBefore = api.records.tts.length;
    botTurn(w, 'はい。');
    await waitFor(() => a.json.filter((m) => m.t === 'turn.end').length === 2);
    await waitFor(() => a.json.filter((m) => m.t === 'seg.end').length === 2);
    t.ok('スピーカー: 切った B へは音も seg も流さない。A へは流す。合成は 1 回', b.audio.length === bAudio && api.records.tts.length - ttsBefore === 1 && a.json.some((m) => m.t === 'seg' && m.text === 'はい。') && !b.json.some((m) => m.t === 'seg' && m.text === 'はい。'));

    // ---- マイク: 切った人の音は聞き取らない
    const sttBefore = sttCalls;
    b.msg({ t: 'mute', on: true });
    b.speak();
    await sleep(300); // wait: 送った音が聞き取りへ行かないこと（来ないものは出来事で待てない）
    t.ok('マイク: mute の間に届いた音は聞き取りへ送らない', sttCalls === sttBefore);

    // ---- 画面共有の印・出た人
    cv.onRoomChange({ type: 'share', channelId: CH, connId: 'pb', uid: 'ub', on: true });
    cv.onRoomChange({ type: 'share', channelId: CH, connId: 'pb', uid: 'ub', on: false });
    await cv.idle(CH);
    t.ok('共有: 始まり・終わりを、共有した B の身分でスレッドへ印の投稿にする（録画はしない）',
      posts[2]?.uid === 'ub' && posts[2].threadId === 'th_1' && posts[2].text === '画面の共有を始めました' && posts[3]?.text === '画面の共有を終えました');
    cv.onRoomChange({ type: 'leave', channelId: CH, connId: 'pb', uid: 'ub' });
    t.ok('出た: 出た B の声の接続だけに end を送って閉じる。A は続く', b.json.at(-1)?.t === 'end' && b.readyState === 3 && a.readyState === 1 && [...cv.watchers()].length === 1);

    // ---- 部屋の終わり → 次の通話は新しいスレッド
    roomPeers.delete(CH);
    cv.onRoomChange({ type: 'end', channelId: CH });
    t.ok('終わり: 残りの接続に end を送って閉じ、スレッドを忘れる', a.json.at(-1)?.t === 'end' && a.readyState === 3 && cv.threadOf(CH) === null && [...cv.watchers()].length === 0);
    roomPeers.set(CH, [{ id: 'pa2', uid: 'ua' }]);
    voice = { ttsModel: 'local/qwen3-tts-1.7b-q8_0', ttsVoice: 'aiden' };
    const a2 = fakeWs();
    cv.connect(a2, { uid: 'ua', invoke: invokeFor('ua') });
    a2.hello({ kind: 'call', channelId: CH, peer: 'pa2' });
    await ready(a2);
    await say(cv, a2, '二回目の通話です');
    t.ok('次の通話: 最初の投稿は新しいスレッド（threadId を付けずに流れへ）', !('threadId' in posts.at(-1)) && posts.at(-1).text === '二回目の通話です' && cv.threadOf(CH) === 'th_2');
    botTurn([...cv.watchers()][0], '確認しました。');
    await waitFor(() => a2.audio.length);
    t.ok('チャンネル通話で選んだ Qwen の声を送る', speakers.join() === 'aiden' && pcmOf(a2) > 0);
    voice = undefined;
    cv.close();
    roomPeers.set(CH, [{ id: 'pa', uid: 'ua' }, { id: 'pb', uid: 'ub' }]);

    // ---- 上限: 1 回 30 分（bot の声だけ）。届いたら全員へ cancel・limit を送り、その後は読まない。書き起こしは続ける
    let synth = 0;
    // 1 文で 30 分ちょうどになる音（サンプリング 100Hz の偽の合成）
    const longTts = { sampleRate: 100, synthesize: async (_text, { onChunk }) => { synth++; onChunk(Buffer.alloc(CALL_LIMIT_MINUTES * 60 * 100 * 2)); return { audioMs: CALL_LIMIT_MINUTES * 60_000, chars: 1 }; } };
    const cv2 = make({ tts: longTts });
    const c = fakeWs(), d = fakeWs();
    cv2.connect(c, { uid: 'ua', invoke: invokeFor('ua') });
    cv2.connect(d, { uid: 'ub', invoke: invokeFor('ub') });
    c.hello({ kind: 'call', channelId: CH, peer: 'pa' });
    d.hello({ kind: 'call', channelId: CH, peer: 'pb' });
    await Promise.all([ready(c), ready(d)]);
    await say(cv2, c, 'Owl echo:長い話');
    const [w2] = [...cv2.watchers()];
    botTurn(w2, '長い返事です。');
    await waitFor(() => c.json.some((m) => m.t === 'limit') && d.json.some((m) => m.t === 'limit'));
    t.ok('上限（1 回）: bot の声が 30 分に届いたら、全員へ cancel と limit { reason: call }', c.json.find((m) => m.t === 'limit')?.reason === 'call' && d.json.find((m) => m.t === 'limit')?.reason === 'call' && c.json.some((m) => m.t === 'cancel'));
    botTurn(w2, 'まだ話します。');
    await sleep(100); // wait: 上限の後の返事が合成へ行かないこと（来ないものは出来事で待てない）
    t.ok('上限（1 回）: その後の bot の返事は合成しない', synth === 1);
    const postsBefore = posts.length;
    await say(cv2, d, '書き起こしは続く');
    t.ok('上限（1 回）: 書き起こしは続ける（上限は bot の声だけ）', posts.length === postsBefore + 1 && posts.at(-1).uid === 'ub');
    cv2.close();

    // ---- 上限: 1 日 120 分（今日すでに使った分 + この通話の bot の声）
    todayCall = DAILY_LIMIT_MINUTES * 60 - 1;
    let synth3 = 0;
    const shortTts = { sampleRate: 100, synthesize: async (_text, { onChunk }) => { synth3++; onChunk(Buffer.alloc(2 * 100 * 2)); return { audioMs: 2000, chars: 1 }; } };
    const cv3 = make({ tts: shortTts });
    const e = fakeWs();
    cv3.connect(e, { uid: 'ua', invoke: invokeFor('ua') });
    e.hello({ kind: 'call', channelId: CH, peer: 'pa' });
    await ready(e);
    t.ok('上限（1 日）: 残りがあれば ready に limited は無い', !('limited' in e.json.find((m) => m.t === 'ready')));
    await say(cv3, e, 'Owl echo:今日の分');
    botTurn([...cv3.watchers()][0], '二秒の返事です。');
    await waitFor(() => e.json.some((m) => m.t === 'limit'));
    t.ok('上限（1 日）: 今日の分 + bot の声が 120 分を越えたら limit { reason: daily }', e.json.find((m) => m.t === 'limit')?.reason === 'daily' && synth3 === 1);
    cv3.close();
    todayCall = DAILY_LIMIT_MINUTES * 60;
    const cv4 = make({ tts: shortTts });
    const f = fakeWs();
    cv4.connect(f, { uid: 'ua', invoke: invokeFor('ua') });
    f.hello({ kind: 'call', channelId: CH, peer: 'pa' });
    await ready(f);
    t.ok('上限（1 日）: 今日の分を使い切っていれば ready に limited: daily（書き起こしの接続は受ける）', f.json.find((m) => m.t === 'ready')?.limited === 'daily' && f.readyState === 1);
    cv4.close();
    todayCall = 0;
  } finally {
    await api.close();
  }

  // ---- tagBotNames: 声では @ を言えないので、チャンネルの bot の名前の前に付ける
  t.ok('@ を付ける: 最初に出た所だけ・全角や大文字小文字の違いも名前とみなす', tagBotNames('owl さん、Owl も', ['Owl']) === '@owl さん、Owl も' && tagBotNames('ＯＷＬ聞いて', ['Owl']) === '@ＯＷＬ 聞いて');
  t.ok('@ を付けない: もう @ がある・英数字の語の中（bowl）・長い名前の一部（Owl-2 の Owl）', tagBotNames('@Owl どう', ['Owl']) === '@Owl どう' && tagBotNames('bowl', ['Owl']) === 'bowl' && tagBotNames('Owl-2 お願い', ['Owl', 'Owl-2']) === '@Owl-2 お願い');

  // ---- 部屋の知らせ（core/call/room.mjs の onChange）: 始まり・共有・出た・終わり
  const changes = [];
  const call = createCallRooms({ send: () => {}, onChange: (ch) => changes.push(ch), setTimer: () => null, clearTimer: () => {} });
  call.join({ channelId: 'c1', connId: 'x', uid: 'ux' });
  call.join({ channelId: 'c1', connId: 'y', uid: 'uy' });
  t.ok('部屋の知らせ: 最初の 1 人で start（2 人目では出さない）', changes.length === 1 && changes[0].type === 'start' && changes[0].channelId === 'c1' && changes[0].connId === 'x' && changes[0].uid === 'ux');
  call.state({ channelId: 'c1', connId: 'y', media: { screen: true } });
  t.ok('部屋の知らせ: 画面共有の始まりは share { on: true }', changes.at(-1).type === 'share' && changes.at(-1).on === true && changes.at(-1).connId === 'y');
  call.leave({ channelId: 'c1', connId: 'y' });
  t.ok('部屋の知らせ: 共有したまま出たら share { on: false } のあと leave', changes.at(-2).type === 'share' && changes.at(-2).on === false && changes.at(-1).type === 'leave' && changes.at(-1).connId === 'y');
  call.leave({ channelId: 'c1', connId: 'x' });
  t.ok('部屋の知らせ: 最後の 1 人が出たら leave のあと end', changes.at(-2).type === 'leave' && changes.at(-1).type === 'end' && changes.at(-1).channelId === 'c1');
  const quiet = createCallRooms({ send: () => {}, onChange: () => { throw new Error('受け側の失敗'); }, setTimer: () => null, clearTimer: () => {} });
  t.ok('部屋の知らせ: 受け側が投げても部屋の操作は止めない', quiet.join({ channelId: 'c2', connId: 'z', uid: null })?.self === 'z');
}
