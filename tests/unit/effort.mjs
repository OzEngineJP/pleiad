import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { buildAgyModels } from '../../core/backends/antigravity-models.mjs';
import { startServer, ROOT } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { effortOptions, validateEffort, effortCapability } from '../../core/effort.mjs';
export const name = 'effort';
export const title = 'エフォートの検証・予約・保存・引き継ぎ';
export default async function(t) {
  assert.deepEqual(Object.keys(await effortOptions({ id: 'claude' })), ['', 'low', 'medium', 'high', 'xhigh', 'max']);
  const codex = { id: 'codex', models: async () => ({ test: { efforts: ['low', 'high', 'ultra'] } }) };
  assert.deepEqual(Object.keys(await effortOptions(codex, 'test')), ['', 'low', 'high', 'ultra']);
  await assert.rejects(validateEffort(codex, 'max', 'test'));
  t.ok('Codex のモデル固有の候補と Claude の SDK 語彙を使う', true);
  // Antigravity: xhigh は Hydrogen の系統の段で、委譲の強さの能力も xhigh を固定の段として返す
  const agyModels = buildAgyModels(['low', 'medium', 'high', 'xhigh'].map(l => ({ id: `gemini-4-hydrogen-${l}`, label: `Gemini 4 Hydrogen (${l === 'xhigh' ? 'XHigh' : l[0].toUpperCase() + l.slice(1)})` }))
    .concat([{ id: 'gemini-3.8-flash-high', label: 'Gemini 3.8 Flash (High)' }, { id: 'gemini-3.8-flash-low', label: 'Gemini 3.8 Flash (Low)' }]), null);
  const agy = { id: 'antigravity', traits: { effortInModelId: true }, models: async () => agyModels };
  assert.deepEqual(Object.keys(await effortOptions(agy, 'gemini-4-hydrogen-high')), ['', 'low', 'medium', 'high', 'xhigh']);
  assert.equal(await validateEffort(agy, 'xhigh', 'gemini-4-hydrogen-high'), 'xhigh');
  await assert.rejects(validateEffort(agy, 'xhigh', 'gemini-3.8-flash-high'));
  assert.deepEqual(await effortCapability(agy, 'gemini-4-hydrogen-xhigh'), { levels: [], fixed: 'xhigh' });
  assert.deepEqual(await effortCapability(agy, 'gemini-4-hydrogen-high'), { levels: [], fixed: 'high' });
  t.ok('Antigravity の xhigh は Hydrogen の段（選べる・固定の段として返る）', true);
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-effort-'));
  let server, client;
  try {
    server = await startServer({ dataDir, env: { PLEIAD_BACKENDS: 'fake' } });
    client = await open({ port: server.port, token: server.token });
    const { sessionId } = await client.cmd('newSession', { backend: 'fake', cwd: ROOT });
    const get = async () => (await client.cmd('listSessions')).find(s => s.id === sessionId);
    await assert.rejects(client.cmd('setTurnSettings', { sessionId, effort: 'invalid' }));
    await client.cmd('setTurnSettings', { sessionId, effort: 'high', rememberEffort: true });
    assert.equal((await get()).effort, '');
    assert.equal((await get()).nextSettings.effort, 'high');
    assert.equal((await client.cmd('prefs')).backends.fake.effort, 'high');
    await client.cmd('setTurnSettings', { sessionId, cwd: ROOT });
    assert.equal((await get()).nextSettings.effort, 'high');
    client.close(); await server.stop();
    server = await startServer({ dataDir, env: { PLEIAD_BACKENDS: 'fake' } });
    client = await open({ port: server.port, token: server.token });
    assert.equal((await get()).nextSettings.effort, 'high');
    const turn = await client.runTurn({ sessionId, prompt: 'echo:effort' });
    assert.equal(turn.outcome, 'ok');
    assert.equal((await get()).effort, 'high');
    assert.equal((await get()).nextSettings, null);
    const mark = client.mark();
    await client.cmd('runTurn', { sessionId, prompt: 'slow' });
    await client.cmd('setTurnSettings', { sessionId, effort: 'low' });
    assert.equal((await get()).effort, 'high');
    assert.equal((await client.cmd('running')).turns.find(t => t.sessionId === sessionId).effort, 'high');
    const fork = await client.cmd('fork', { sessionId });
    const forkRow = (await client.cmd('listSessions')).find(s => s.id === fork.sessionId);
    assert.equal(forkRow.effort, 'high');
    assert.equal(forkRow.nextSettings.effort, 'low');
    await client.cmd('abort', { sessionId });
    await client.waitFor(e => e.type === 'turnEnd' && e.sessionId === sessionId, { from: mark });
    await client.cmd('setTurnSettings', { sessionId, cancel: true });
    t.ok('実行中の設定を保ち、分岐に現在値と予約を引き継ぐ', true);
    const child = await client.cmd('newSession', { sourceSessionId: sessionId, cwd: ROOT });
    assert.equal((await client.cmd('listSessions')).find(s => s.id === child.sessionId).effort, 'high');
    await client.cmd('setTurnSettings', { sessionId, effort: 'low' });
    await client.cmd('setTurnSettings', { sessionId, cancel: true });
    assert.equal((await get()).effort, 'high');
    assert.equal((await get()).nextSettings, null);
    await client.cmd('setTurnSettings', { sessionId, effort: '' });
    await client.runTurn({ sessionId, prompt: 'echo:reset' });
    assert.equal((await get()).effort, '');
    t.ok('予約の永続化・適用・引き継ぎ・取り消し・既定への復帰', true);
    // 自動圧縮の線: 1 トークン刻みの整数を会話に保ち、null で未選択へ戻す。範囲外は断る
    await assert.rejects(client.cmd('setTurnSettings', { sessionId, contextLimit: 69_999 }));
    const lineMark = client.mark();
    await client.cmd('setTurnSettings', { sessionId, contextLimit: 123_457 });
    assert.equal((await get()).contextLimit, 123_457);
    // 開いている画面の一覧の行は予約の通知で更新するので、線の変更も同じ通知で届く
    await client.waitFor(e => e.type === 'nextSettings' && e.sessionId === sessionId && e.contextLimit === 123_457, { from: lineMark });
    await client.cmd('setTurnSettings', { sessionId, contextLimit: null });
    assert.equal((await get()).contextLimit ?? null, null);
    t.ok('自動圧縮の線を会話に保ち、null で未選択へ戻す', true);
    // 分岐（fork。inheritSettings を通る）は、選んでいる線も引き継ぐ。選んでいなければ持たない
    const beforeBranch = await client.cmd('fork', { sessionId });
    assert.equal((await client.cmd('listSessions')).find(s => s.id === beforeBranch.sessionId).contextLimit ?? null, null);
    await client.cmd('setTurnSettings', { sessionId, contextLimit: 123_457 });
    const branched = await client.cmd('fork', { sessionId });
    assert.equal((await client.cmd('listSessions')).find(s => s.id === branched.sessionId).contextLimit, 123_457);
    t.ok('分岐しても自動圧縮の線が残る（選んでいなければ持たない）', true);
  } finally { client?.close(); await server?.stop(); await fs.rm(dataDir, { recursive: true, force: true }); }
}
