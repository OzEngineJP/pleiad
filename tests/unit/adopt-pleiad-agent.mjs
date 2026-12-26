// 付け直し: 保持役に載せた Pleiad Agent（実体の CLI と固定のモデル）のターンを、サーバーの入れ替えをまたいで続ける
// （docs/specs/host.md。載せ方は core/backends/acp-held.mjs、付け直しは core/backends/pleiad-agent.mjs の adoptTurn・pleiad-agent-held.mjs）。
// Pleiad Agent の CLI はモデルを呼ばず、サーバーが中継する（relayModel）。サーバーが落ちた回の応答は、新しいサーバーが model.retry で取り直す。
//   a. モデルの応答の途中（ヘッダと本文の一部が流れた後）で入れ替える: 取り直しの応答だけが残り、本文は重ならず、turnEnd は 1 回で ok
//   b. 承認待ちの途中で入れ替える: 同じ承認が B に出て、承認すると書き込みは 1 回で続きが締まる
//   どちらも update-lock（preserveTurns）が断られない（nonResumable に入らない）
// 待ちは実時間でなく、出来事（イベント・モデルの口が受けた回数）
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { startServer } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { cloudModel, startPleiadAgentFixture } from '../lib/pleiad-agent-fixture.mjs';
import { ensureHolder, connectHolder } from '../../core/holder/client.mjs';
import { cleanupTestHolder } from '../lib/cleanup-test-holder.mjs';
import { ownPid, stopOwn } from '../lib/own-process.mjs';

const require = createRequire(import.meta.url);
const { createServerLink, readLinkInfo } = require('../../desktop/server-link.cjs');

export const name = 'adopt-pleiad-agent';
export const title = '付け直し: 保持役の Pleiad Agent のターンを、モデルの応答の途中・承認待ちの途中で入れ替えても続ける';

const WAIT_MS = 20_000;
const POLL_MS = 25;
const SETTLE_MS = 500;
const PARTIAL = '前置き。';
const REST = '終わり';
const PADDING = 64;
const step = (label, promise) => promise.catch(error => { throw new Error(`${label}: ${error.message}`, { cause: error }); });
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
async function until(check, ms, label) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timeout: ${label}`);
    await sleep(POLL_MS);
  }
}

/** 偽の main（adopt-claude と同じ）: パイプにつなぎ、update-lock などを頼む */
async function attachMain(dataDir, server) {
  const pid = server.child.pid;
  const info = await until(() => { const found = readLinkInfo(dataDir); return found?.pid === pid ? found : null; }, WAIT_MS, `main-link.json (pid ${pid})`);
  const link = createServerLink({ pipe: info.pipe, secret: info.secret, appVersion: '0.0.1' });
  const seen = { messages: [] };
  link.on('message', message => {
    seen.messages.push(message);
    if (message.type === 'chrome-os-ready-request') link.postMessage({ type: 'chrome-os-ready', supported: false, reason: 'platform' });
  });
  await link.connect();
  return { link, request: async (type, extra = {}) => {
    const id = Math.floor(Math.random() * 1e9);
    link.postMessage({ ...extra, type, id });
    return until(() => seen.messages.find(m => m.type === type && m.id === id), WAIT_MS, `${type} の答え`);
  } };
}

/**
 * 途中で止まるモデルの口。1 回目の要求は本文の一部（PARTIAL）を流したところで止まる（ヘッダは出た後）。
 * 2 回目からは全文（PARTIAL + REST）を流し、release() まで止まってから終える（止まっている間に、画面の途中の状態を見る）。
 * 止まった 1 回目はサーバーが落ちて切れる
 */
async function startPartialModel() {
  const calls = [];
  let release;
  const released = new Promise(resolve => { release = resolve; });
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    calls.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const sse = choice => response.write('data: ' + JSON.stringify({ choices: [{ index: 0, ...choice }] }) + '\n\n');
    if (calls.length === 1) {
      sse({ delta: { content: PARTIAL } });
      // 中継は鍵の長さ分だけ末尾を控える（鍵が行をまたいで出るのを防ぐ）。1 つ目の出来事が最後まで流れるよう、コメント行で押し出す
      response.write(`: ${'.'.repeat(PADDING)}\n\n`);
      await new Promise(resolve => response.once('close', resolve));
      return;
    }
    sse({ delta: { content: PARTIAL + REST } });
    response.write(`: ${'.'.repeat(PADDING)}\n\n`);
    await Promise.race([released, new Promise(resolve => response.once('close', resolve))]);
    sse({ delta: {}, finish_reason: 'stop' });
    response.end('data: [DONE]\n\n');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    calls,
    release,
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    async close() {
      const closed = new Promise(resolve => server.close(resolve));
      server.closeAllConnections();
      await closed;
    },
  };
}

export default async function (t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-adopt-pagent-')));
  const dataDir = path.join(scratch, 'data');
  const root = path.join(scratch, 'runtime');
  const work = path.join(scratch, 'work');
  await fs.mkdir(work, { recursive: true });
  const fixture = await startPleiadAgentFixture({ token: 'adopt-key' });
  const partial = await startPartialModel();
  const first = await cloudModel(partial.baseUrl, 'adopt-key');
  const second = await cloudModel(fixture.model.baseUrl, 'adopt-key');
  const baseEnv = { ...fixture.env, PLEIAD_RUNTIME_ROOT: root, PLEIAD_HANDOVER: 'on' };
  let a = null, b = null, ca = null, cb = null, m1 = null, m2 = null, holderPid = null;
  /** A で始めたターンの途中で update-lock を頼み、A を普通に止め、同じポート・トークンの B を起こして付け直させる */
  const swap = async (env, sessionId, ready) => {
    await ready(ca);
    const held = await until(async () => (await ca.cmd('running')).turns.find(x => x.sessionId === sessionId && x.held), WAIT_MS, 'ターンが保持役に載る');
    assert.ok(held, 'ターンは held');
    // 札の置き直し（touchCard）が保持役へ届くまで
    await sleep(SETTLE_MS); // wait: 札の置き直しが保持役へ届く
    const gate = await m1.request('update-lock', { preserveTurns: true, leaseId: randomUUID() });
    assert.equal(gate.ok, true, `update-lock が断られない（nonResumable に入らない）: ${gate.reason}`);
    const { port, token } = a;
    ca.close(); ca = null;
    await a.stop(); a = null;
    b = await startServer({ env: { ...env, PLEIAD_PORT: String(port), PLEIAD_TOKEN: token }, dataDir, timeoutMs: 60_000 });
    m2 = await attachMain(dataDir, b);
    cb = await open({ port, token });
  };
  const finish = async () => {
    cb.close(); cb = null;
    m2.link.kill(); m2 = null;
    await b.stop(); b = null;
    m1 = null;
  };
  try {
    const found = await ensureHolder({ dataDir, root, mode: 'detached', idleMs: WAIT_MS, timeoutMs: WAIT_MS });
    holderPid = ownPid(found.pid);
    found.client.close();

    // a. モデルの応答の途中
    {
      const env = { ...baseEnv, ...first.env };
      a = await startServer({ env, dataDir, timeoutMs: 40_000 });
      m1 = await attachMain(dataDir, a);
      ca = await open({ port: a.port, token: a.token });
      const { sessionId } = await ca.cmd('newSession', { backend: 'pleiad-agent', cwd: work });
      await ca.cmd('setTurnSettings', { sessionId, model: 'fixture' });
      const mark = ca.mark();
      await ca.cmd('sendMessage', { sessionId, messageId: 'adopt-pa-stream-0001', prompt: '途中で更新される応答' });
      await swap(env, sessionId, c => step('A の本文の差分', c.waitFor(e => e.type === 'text.delta' && e.sessionId === sessionId && e.text.includes(PARTIAL), { ms: WAIT_MS, from: mark })));
      await step('B の取り直した本文の差分', cb.waitFor(e => e.type === 'text.delta' && e.sessionId === sessionId && e.text.includes(REST), { ms: WAIT_MS }));
      // 取り直しの応答が止まっている間に、画面がつなぎ直したとき配られる途中の状態（再生の分を積んだもの）を見る。途中まで流れた分が残っていると本文が重なる
      const snap = await cb.cmd('loadSession', { sessionId, live: true });
      const midway = [...snap.messages.filter(m => m.role === 'assistant').map(m => m.text ?? ''), ...(snap.stream?.events ?? []).filter(e => e.type === 'text.delta').map(e => e.text)].join('');
      assert.equal(midway, PARTIAL + REST, `つなぎ直した画面に配る途中の本文は取り直しの 1 回分だけ: ${JSON.stringify(midway)}`);
      partial.release();
      const end = await cb.waitFor(e => e.type === 'turnEnd' && e.sessionId === sessionId, { ms: WAIT_MS }).catch(e => { throw new Error(`${e.message}\n${b.tail(30)}`); });
      await sleep(SETTLE_MS); // wait: 重なって届く turnEnd・本文があれば出そろう
      assert.equal(end.outcome, 'ok', b.tail(20));
      assert.deepEqual(cb.events.filter(e => e.type === 'turnEnd' && e.sessionId === sessionId).map(e => e.outcome), ['ok'], 'turnEnd は 1 回で ok');
      assert.equal(partial.calls.length, 2, 'モデルの口は 1 回目（途中で切れた）と取り直しの 2 回');
      const live = cb.events.filter(e => e.type === 'text.delta' && e.sessionId === sessionId && !e.replay).map(e => e.text).join('');
      assert.equal(live, PARTIAL + REST, `B が流した本文は取り直しの応答 1 回分だけ（途中まで流れた分は重ならない）: ${JSON.stringify(live)}`);
      const loaded = await cb.cmd('loadSession', { sessionId });
      const replies = loaded.messages.filter(m => m.role === 'assistant' && String(m.text).includes(REST));
      assert.equal(replies.length, 1, `最後の本文は履歴に 1 回 ${b.tail(30)}`);
      assert.equal(replies[0].text, PARTIAL + REST, '履歴の本文は欠けず重ならない');
      assert.equal(loaded.messages.filter(m => m.role === 'user' && m.text === '途中で更新される応答').length, 1, '人の発言は履歴に 1 回');
      assert.ok(!b.tail(200).includes('[unhandledRejection]'), b.tail(20));
      t.ok('モデルの応答の途中: update-lock が断られず、B が model.retry で取り直して締める。本文は重ならず、turnEnd は 1 回で ok', true);
      await finish();
    }

    // b. 承認待ちの途中
    {
      const env = { ...baseEnv, ...second.env };
      a = await startServer({ env, dataDir, timeoutMs: 40_000 });
      m1 = await attachMain(dataDir, a);
      ca = await open({ port: a.port, token: a.token });
      const { sessionId } = await ca.cmd('newSession', { backend: 'pleiad-agent', cwd: work });
      await ca.cmd('setTurnSettings', { sessionId, model: 'fixture', mode: 'default' });
      const mark = ca.mark();
      await ca.cmd('sendMessage', { sessionId, messageId: 'adopt-pa-approval-0001', prompt: '[fixture:write]', mode: 'default' });
      let card = null;
      await swap(env, sessionId, async c => { card = await c.waitFor(e => e.type === 'permission' && e.sessionId === sessionId && e.kind === 'tool', { ms: WAIT_MS, from: mark }); });
      const again = await cb.waitFor(e => e.type === 'permission' && e.sessionId === sessionId, { ms: WAIT_MS }).catch(e => { throw new Error(`${e.message}\n${b.tail(30)}`); });
      await sleep(SETTLE_MS); // wait: 承認の出し直しが重なって届くなら出そろう
      assert.equal(again.id, card.id, '承認の id は A と同じ');
      assert.equal(cb.events.filter(e => e.type === 'permission' && e.sessionId === sessionId).length, 1, 'B に承認は 1 つだけ');
      const written = path.join(work, '結果 ファイル.txt');
      assert.equal(await fs.stat(written).then(() => true, () => false), false, '承認の前は書かない');
      await cb.cmd('resolvePermission', { id: again.id, allow: true });
      const end = await cb.waitFor(e => e.type === 'turnEnd' && e.sessionId === sessionId, { ms: WAIT_MS }).catch(e => { throw new Error(`${e.message}\n${b.tail(30)}`); });
      await sleep(SETTLE_MS); // wait: 重なって届く turnEnd があれば出そろう
      assert.equal(end.outcome, 'ok', b.tail(20));
      assert.deepEqual(cb.events.filter(e => e.type === 'turnEnd' && e.sessionId === sessionId).map(e => e.outcome), ['ok'], 'turnEnd は 1 回で ok');
      assert.equal(await fs.readFile(written, 'utf8'), 'proposed text', '承認後に書き込む');
      const loaded = await cb.cmd('loadSession', { sessionId });
      assert.equal(loaded.messages.filter(m => m.role === 'user' && m.text.includes('[fixture:write]')).length, 1, '人の発言は履歴に 1 回');
      assert.equal(loaded.messages.flatMap(m => m.toolCalls ?? []).filter(c => c.name === 'write_file').length, 1, '書き込みのツールは履歴に 1 回');
      assert.equal(loaded.messages.filter(m => m.role === 'assistant' && String(m.text).startsWith('Read:')).length, 1, '最後の本文は履歴に 1 回');
      assert.ok(!b.tail(200).includes('[unhandledRejection]'), b.tail(20));
      t.ok('承認待ちの途中: update-lock が断られず、同じ承認が B に 1 つ出て、承認すると書き込みは 1 回で締まる', true);
      await finish();
    }
  } catch (error) {
    // 待ちが切れたとき、どちらのサーバーが何を言っていたかを添える
    const seen = c => JSON.stringify((c?.events ?? []).filter(e => e.sessionId).slice(-15).map(e => ({ type: e.type, text: e.text ?? e.message ?? e.outcome })));
    throw new Error(`${error.message}\n[A]\n${a?.tail(40) ?? ''}\n[A の出来事] ${seen(ca)}\n[B]\n${b?.tail(40) ?? ''}\n[B の出来事] ${seen(cb)}`, { cause: error });
  } finally {
    ca?.close();
    cb?.close();
    for (const m of [m1, m2]) { try { m?.link?.kill(); } catch { /* 終わっていれば何もしない */ } }
    await a?.stop();
    await b?.stop();
    if (holderPid && alive(holderPid)) {
      const probe = await connectHolder({ dataDir, root }).catch(() => null);
      probe?.shutdown();
      probe?.close();
      await until(() => !alive(holderPid), 10_000, '保持役が終わる').catch(() => { stopOwn(holderPid); });
    }
    await cleanupTestHolder(dataDir, root);
    await first.close();
    await second.close();
    await partial.close();
    await fixture.close();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
