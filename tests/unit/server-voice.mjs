// 通話モードをサーバー越しに（偽の OpenRouter・Pleiad Agent）: キーは人だけが入れ、画面へもログへも返さない・/voice-ws の認可・声から返事の読み上げまでの一巡・設定と使用量。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { startServer, ROOT } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { startFakeOpenRouter, toneFrame } from '../lib/fake-openrouter.mjs';
import { startPleiadAgentFixture } from '../lib/pleiad-agent-fixture.mjs';
import { BINARY_AUDIO } from '../../core/voice/session.mjs';
import { voiceAllowed } from '../../core/voice/access.mjs';
import { BROWSER_SCOPE_HEADER } from '../../core/remote/browser-workspace.mjs';

export const name = 'server-voice';
export const title = '通話モードをサーバー越しに: キーは human-only・画面とログへ返さない・/voice-ws の認可（トークン・中継は断る）・声 → 確定 → 返事の読み上げ・設定の検査と上限の承認・使用量';

const KEY = 'sk-or-v1-0123456789abcdef0123456789abcdef';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 8000) { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(10); } return fn(); }

/** /voice-ws へつなぐ。受けた JSON・バイナリを溜める */
async function voiceSocket({ port, token, headers = {}, query = '' }) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/voice-ws?token=${token}${query}`, { headers });
  const json = [], audio = [];
  ws.on('message', (data, isBinary) => { if (isBinary) audio.push(Buffer.from(data)); else json.push(JSON.parse(data.toString())); });
  const closed = new Promise((res) => ws.on('close', (code) => res(code)));
  await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); ws.once('unexpected-response', (_req, r) => rej(Object.assign(new Error(`HTTP ${r.statusCode}`), { status: r.statusCode }))); });
  return { ws, json, audio, closed, send: (o) => ws.send(JSON.stringify(o)), frames(voiced, n) { for (let i = 0; i < n; i++) ws.send(toneFrame(voiced)); } };
}

export default async function (t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'agent-host-voice-')));
  const reply = '署名の鍵は、リポジトリの Secrets にあります。\n\n```\ngh secret set SIGNING_KEY\n```\n';
  const api = await startFakeOpenRouter({ transcripts: [`steps:${JSON.stringify({ steps: [{ text: reply }] })}`] });
  let agentReply = reply;
  const model = await startPleiadAgentFixture({ reply: () => agentReply });
  const dataDir = path.join(scratch, 'data');
  const server = await startServer({ env: { ...model.env, PLEIAD_VOICE_API: api.url }, dataDir, timeoutMs: 60_000 });
  const c = await open({ port: server.port, token: server.token });
  const log = () => server.tail(400);
  try {
    // ---- ホストが対応していることと、キー
    t.ok('ready: この PC の画面には voice: 1（通話に対応）を伝える', c.ready.voice === 1);
    const s0 = await c.cmd('invoke', { op: 'voice.status' });
    t.ok('voice.status: キーは未登録・今日の使用は 0・設定は既定（キーそのものの欄は無い）', s0.hasKey === false && s0.today.callSeconds === 0 && s0.settings.ttsVoice === 'ono_anna' && s0.active === 0 && !JSON.stringify(s0).includes('key"'));

    const bad = await c.cmd('setVoiceKey', { key: 'bad key' }).catch((e) => e);
    t.ok('setVoiceKey: 形が正しくないキー（空白を含む）は断る', bad instanceof Error && /キー/.test(bad.message), bad.message);
    const set = await c.cmd('setVoiceKey', { key: KEY });
    t.ok('setVoiceKey: 登録できる。返りにキーは無く、登録済みと確認の結果（OpenRouter の GET /key）だけ', set.hasKey === true && set.check === 'ok' && api.records.key === 1 && !JSON.stringify(set).includes(KEY));
    const stored = await fs.readFile(path.join(dataDir, 'voice-secrets.json'), 'utf8');
    t.ok('キーは voice-secrets.json（権限を絞った別の置き場）にだけある。prefs.json・usage には無い', (stored.includes(KEY) || stored.includes('"enc"')) && !(await fs.readFile(path.join(dataDir, 'prefs.json'), 'utf8').catch(() => '')).includes(KEY));
    t.ok('voice.status: 登録済みになる。キーは返さない', (await c.cmd('invoke', { op: 'voice.status' })).hasKey === true && !JSON.stringify(await c.cmd('invoke', { op: 'voice.status' })).includes(KEY));

    // ---- 設定（settings.set の voice）
    const set1 = await c.cmd('invoke', { op: 'settings.set', args: { key: 'voice', value: { ttsVoice: 'vivian' } } });
    t.ok('settings.set voice: 渡した欄だけ重ねて保存する（人は承認なし）', set1.changed === true && set1.value.ttsVoice === 'vivian' && !('sttModel' in set1.value) && !('maxCallMinutes' in set1.value));
    const invalid = await c.cmd('invoke', { op: 'settings.set', args: { key: 'voice', value: { maxCallMinutes: 0 } } }).catch((e) => e);
    t.ok('settings.set voice: 範囲外・形の違う値・知らない欄は INVALID', invalid.code === 'INVALID' && (await c.cmd('invoke', { op: 'settings.set', args: { key: 'voice', value: { surprise: 1 } } }).catch((e) => e)).code === 'INVALID');
    t.ok('settings.set voice: key を含めようとしても受けない（キーは human-only の別の口）', (await c.cmd('invoke', { op: 'settings.set', args: { key: 'voice', value: { apiKey: KEY } } }).catch((e) => e)).code === 'INVALID');
    const reset = await c.cmd('invoke', { op: 'settings.set', args: { key: 'voice', value: { ttsVoice: null } } });
    t.ok('settings.set voice: null の欄は既定に戻す', reset.value.ttsVoice === 'ono_anna');

    // ---- /voice-ws の認可
    const noToken = await voiceSocket({ port: server.port, token: 'wrong' }).catch((e) => e);
    t.ok('/voice-ws: トークンが違えば 401', noToken.status === 401, String(noToken.message));
    const relayed = await voiceSocket({ port: server.port, token: server.token, headers: { 'x-forwarded-for': '10.0.0.5' } }).catch((e) => e);
    t.ok('/voice-ws: 中継越しでも端末の印（x-pleiad-device）が無い・登録に無い接続は 403。画面の /ws と同じ線引き', relayed.status === 403, String(relayed.message));
    const stranger = await voiceSocket({ port: server.port, token: server.token, headers: { 'x-forwarded-for': '10.0.0.5', 'x-pleiad-device': 'no-such-device' } }).catch((e) => e);
    t.ok('/voice-ws: 登録に無い端末の名乗りも 403', stranger.status === 403, String(stranger.message));
    const noScope = await voiceSocket({ port: server.port, token: server.token, headers: { [BROWSER_SCOPE_HEADER]: 'not-a-handle' } }).catch((e) => e);
    t.ok('/voice-ws: ブラウザー範囲の札が無効・使用済みなら、この PC からでも 403（札が先）', noScope.status === 403, String(noScope.message));
    // ノートテイカー（?mode=notes）の入口は通話より狭い: この PC の窓とペアリング済みの端末だけ。ブラウザー範囲の接続は 403（クラウドの PC で払い先があいまいになるため）
    const notesLocal = await voiceSocket({ port: server.port, token: server.token, query: '&mode=notes' }).catch((e) => e);
    t.ok('/voice-ws?mode=notes: この PC の窓は入れる（要約だけの hello に ready が返る）', notesLocal.ws && (notesLocal.send({ t: 'hello', transcribe: false }), await waitFor(() => notesLocal.json.some((m) => m.t === 'ready'))), String(notesLocal.message));
    agentReply = JSON.stringify({ decisions: [{ text: '金曜に公開', cites: ['r1'] }], todos: [], topics: [] });
    notesLocal.send({ t: 'summarize', id: 'auto', input: { durationMs: 72_000, rows: [{ id: 'line', at: 0, text: '金曜に公開' }] } });
    await waitFor(() => notesLocal.json.some(m => m.id === 'auto'));
    const auto = notesLocal.json.find(m => m.id === 'auto');
    t.ok('ノートの自動選択: Pleiad Agent だけで要約し、モデルと根拠を返す', auto?.summary?.model === 'fixture'
      && auto.summary.agent && auto.summary.sections[0].items[0]?.cites[0] === 'line', JSON.stringify(auto));
    agentReply = reply;
    notesLocal.ws?.close();
    const notesBadToken = await voiceSocket({ port: server.port, token: 'wrong', query: '&mode=notes' }).catch((e) => e);
    t.ok('/voice-ws?mode=notes: トークンが違えば 401', notesBadToken.status === 401, String(notesBadToken.message));
    const notesRelayed = await voiceSocket({ port: server.port, token: server.token, headers: { 'x-forwarded-for': '10.0.0.5' }, query: '&mode=notes' }).catch((e) => e);
    t.ok('/voice-ws?mode=notes: 端末の印が無い中継越しは 403', notesRelayed.status === 403, String(notesRelayed.message));
    const notesStranger = await voiceSocket({ port: server.port, token: server.token, headers: { 'x-forwarded-for': '10.0.0.5', 'x-pleiad-device': 'no-such-device' }, query: '&mode=notes' }).catch((e) => e);
    t.ok('/voice-ws?mode=notes: 登録に無い端末の名乗りも 403', notesStranger.status === 403, String(notesStranger.message));
    const notesScope = await voiceSocket({ port: server.port, token: server.token, headers: { [BROWSER_SCOPE_HEADER]: 'not-a-handle' }, query: '&mode=notes' }).catch((e) => e);
    t.ok('/voice-ws?mode=notes: ブラウザー範囲の札が無効なら、この PC からでも 403', notesScope.status === 403, String(notesScope.message));
    // 通話を受ける接続の線引き（/ws の ready.voice と /voice-ws が同じ判定）
    t.ok('voiceAllowed: この PC の画面・中継越しのペアリング済み端末・範囲 remote のブラウザーは通話できる',
      voiceAllowed({ local: true }) && voiceAllowed({ via: { id: 'd1' } }) && voiceAllowed({ browserLevel: 'remote' }));
    t.ok('voiceAllowed: 範囲 conversation のブラウザー・素性の分からない接続は通話できない（ローカル扱いの接続でもブラウザー範囲があれば範囲が優先）',
      !voiceAllowed({ browserLevel: 'conversation' }) && !voiceAllowed({}) && !voiceAllowed({ via: null, local: false }) && !voiceAllowed({ local: true, browserLevel: 'conversation' }));

    // ---- 声 → 確定 → 返事の読み上げ
    const voice = await voiceSocket({ port: server.port, token: server.token });
    voice.send({ t: 'hello', target: { kind: 'chat', sessionId: null } });
    await waitFor(() => voice.json.some((m) => m.t === 'ready'));
    const ready = voice.json.find((m) => m.t === 'ready');
    t.ok('ready: 既定のモデルと再生レート 24000 を返す（キーは返さない）', ready?.sttModel === 'cohere-transcribe-2-nano-int4-v2' && ready.ttsModel === 'qwen/qwen3-tts-1.7b' && ready.rate === 24000 && !JSON.stringify(ready).includes(KEY));
    t.ok('voice.status: 通話中は active が 1', (await c.cmd('invoke', { op: 'voice.status' })).active === 1);

    voice.frames(false, 3); voice.frames(true, 8); voice.frames(false, 8);
    await waitFor(() => voice.json.some((m) => m.t === 'final'));
    const final = voice.json.find((m) => m.t === 'final');
    t.ok('声（正弦波のフレーム）→ final。声の終わり→確定の遅れも付く', final?.text === '署名の鍵はどこにありますか' && Number.isFinite(final.speechEndToFinalMs));
    t.ok('聞き取りは PC の中で読む。偽の OpenRouter へは音を送らない', api.records.stt.length === 0);

    // 画面（クライアント）の役: 確定した発言を、いまの送信の経路で会話へ送る → 返事がホストで読み上げられる
    const { sessionId: session } = await c.cmd('newSession', { backend: 'pleiad-agent', cwd: ROOT });
    voice.send({ t: 'target', target: { kind: 'chat', sessionId: session } });
    await c.cmd('runTurn', { sessionId: session, prompt: final.text, messageId: 'voice-m1' });
    await waitFor(() => voice.json.filter((m) => m.t === 'seg.end').length >= 2, 15000);
    const segs = voice.json.filter((m) => m.t === 'seg');
    t.ok('返事: 本文の文だけを読み、コードは読まずに言い添えの文（skip: code）', segs.map((s) => s.text).join('|') === '署名の鍵は、リポジトリの Secrets にあります。|コードは画面に出しました' && segs.at(-1).skip === 'code', JSON.stringify(segs.map((s) => s.text)));
    const audio = voice.audio.filter((b) => b[0] === BINARY_AUDIO);
    t.ok('音: [1][文の id][PCM] のバイナリ。どの文にも届く。受け側で奇数バイトに割れていない', audio.length >= 2 && audio.every((b) => (b.length - 5) % 2 === 0) && new Set(audio.map((b) => b.readUInt32LE(1))).size === 2);
    t.ok('偽の OpenRouter への読み上げの要求: PCM・声（ono_anna）・モデル・文の中身にコードが無い・キーはヘッダ', api.records.tts.length === 2 && api.records.tts.every((r) => r.format === 'pcm' && r.voice === 'ono_anna' && r.model === 'qwen/qwen3-tts-1.7b' && r.auth === `Bearer ${KEY}`)
      && !api.records.tts.some((r) => /gh secret/.test(r.input)));
    await waitFor(() => voice.json.some((m) => m.t === 'turn.end'));
    t.ok('ターンの終わり: turn.end（読んだ文があった）', voice.json.find((m) => m.t === 'turn.end')?.spoke === true);
    const lat = voice.json.find((m) => m.t === 'lat');
    t.ok('遅延の内訳: 確定 → 最初の音までを測れる', lat && Number.isFinite(lat.finalToFirstAudioMs) && lat.finalToFirstAudioMs >= 0 && Number.isFinite(lat.speechEndToFinalMs), JSON.stringify(lat));
    t.ok('サーバーのログに遅延の行（voice.latency・voice.final）が出る。本文もキーも含まない', /voice\.latency/.test(log()) && /voice\.final/.test(log()) && !log().includes(KEY) && !log().includes('署名の鍵は'), log().slice(-300));

    voice.ws.close();
    await voice.closed;
    await sleep(300);
    const after = await c.cmd('invoke', { op: 'voice.status' });
    t.ok('終えたら active は 0。今日の使用量（読み上げの字数）が台帳に載る', after.active === 0 && !('sttSeconds' in after.today) && after.today.ttsChars > 10, JSON.stringify(after.today));

    // ---- 削除
    const del = await c.cmd('deleteVoiceKey', {});
    t.ok('deleteVoiceKey: 消えると登録なしに戻る。キーは返らない', del.hasKey === false && !JSON.stringify(del).includes(KEY));
    const nokey = await voiceSocket({ port: server.port, token: server.token });
    nokey.send({ t: 'hello', target: { kind: 'chat', sessionId: null } });
    await waitFor(() => nokey.json.some((m) => m.t === 'error'));
    t.ok('キーが無ければ通話は始められない（no-key）', nokey.json.find((m) => m.t === 'error')?.code === 'no-key');
    nokey.ws.close();

    // ---- キーはログにも出ない
    t.ok('キーはサーバーのログにも出ない', !log().includes(KEY) && !log().includes('sk-or'));
  } finally {
    c.close();
    await server.stop();
    await api.close();
    await model.close();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
