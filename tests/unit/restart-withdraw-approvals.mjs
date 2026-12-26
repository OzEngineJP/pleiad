// 更新の門（update-lock）が、人の答えを待つサーバー側の承認を取り下げて更新を通す（docs/specs/host.md）。
//   1. 保持役が持つ走っているターンが pleiad_shell の承認を待っているだけなら、門は通る。道具の結果は「断られたのではない」と読める取り下げの文で返り、
//      カード・あなた待ちは消える
//   2. ほかに止める理由（保持役が持たないターン）があるときは、承認を取り下げずに門は断る。その理由が解けたら 1 と同じになる
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { ensureHolder, connectHolder } from '../../core/holder/client.mjs';
import { uninstallRestartMode } from '../lib/restart.mjs';
import { ownPid, stopOwn } from '../lib/own-process.mjs';

const { createServerLink, readLinkInfo } = createRequire(import.meta.url)('../../desktop/server-link.cjs');

export const name = 'restart-withdraw-approvals';
export const title = '更新の門: 人の答えを待つ pleiad_shell の承認だけが残るなら、取り下げて通す（断られたのではない文を返す）。ほかの理由があれば取り下げずに断る';

const WAIT_MS = 30_000;
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
async function until(check, ms, label) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timeout: ${label}`);
    await sleep(50);   // wait: サーバーの状態が変わるまで
  }
}
const shellCall = command => `held:shell:${JSON.stringify({ name: 'start', arguments: { command } })}`;
const WITHDRAWN = /取り下げました|was withdrawn/;
const DENIED = /拒否|denied by|ユーザーが断/;

/** 偽の main（core/main-link.mjs の口）: パイプにつなぎ、受けたメッセージを溜める（restart-delegation-shell と同じ） */
async function attachMain(dataDir, server) {
  const deadline = Date.now() + WAIT_MS;
  let info = null;
  while (!(info = readLinkInfo(dataDir)) || info.pid !== server.child.pid) {
    if (Date.now() > deadline) throw new Error(`main-link.json が出ない\n${server.tail(15)}`);
    await sleep(25);   // wait: サーバーが main の口を書くまで
  }
  const link = createServerLink({ pipe: info.pipe, secret: info.secret, appVersion: '0.0.1' });
  const messages = [];
  link.on('message', message => {
    messages.push(message);
    if (message.type === 'chrome-os-ready-request') link.postMessage({ type: 'chrome-os-ready', supported: false, reason: 'platform' });
  });
  await link.connect();
  link.lock = async () => {
    const id = randomUUID();
    link.postMessage({ type: 'update-lock', id, leaseId: id, preserveTurns: true });
    return until(() => messages.find(m => m.type === 'update-lock' && m.id === id), WAIT_MS, 'update-lock の答え');
  };
  return link;
}

export default async function (t) {
  uninstallRestartMode();
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-restart-withdraw-')));
  const dataDir = path.join(scratch, 'data');
  const root = path.join(scratch, 'runtime');
  const env = { PLEIAD_BACKENDS: 'fake', PLEIAD_RUNTIME_ROOT: root, PLEIAD_HANDOVER: 'on' };
  let holderPid = null, s = null, c = null, link = null;
  try {
    const found = await ensureHolder({ dataDir, root, idleMs: 60_000, timeoutMs: 20_000 });
    holderPid = ownPid(found.pid);
    found.client.close();
    s = await startServer({ env, dataDir, timeoutMs: 30_000 });
    link = await attachMain(dataDir, s);
    c = await open({ port: s.port, token: s.token });

    // 保持役が持つターン（H）が、pleiad_shell の承認を待つ
    const held = (await c.runTurn({ backend: 'fake', cwd: ROOT, prompt: 'echo:held' }, { ms: WAIT_MS })).sessionId;
    const other = (await c.runTurn({ backend: 'fake', cwd: ROOT, prompt: 'echo:other' }, { ms: WAIT_MS })).sessionId;
    const mark = c.mark();
    void c.cmd('sendMessage', { sessionId: held, messageId: 'withdraw-held', prompt: shellCall('echo withdrawn-approval') }).catch(() => {});
    const card = await c.waitFor(e => e.type === 'permission' && e.toolName === 'pleiad_shell' && e.sessionId === held, { ms: WAIT_MS, from: mark })
      .catch(error => { throw new Error(`${error.message}\n${s.tail(40)}`); });
    const cardPending = () => c.waitingCards.some(w => w.id === card.id);
    assert.ok(cardPending(), '承認のカードが出ている');

    // ---- 2. ほかに止める理由（保持役が持たないターン）があるあいだは、承認を取り下げずに断る
    void c.cmd('sendMessage', { sessionId: other, messageId: 'withdraw-other', prompt: 'steps:' + JSON.stringify({ steps: [{ tool: 'Read', input: { path: 'wait' }, result: 'done', ms: 5_000 }] }) }).catch(() => {});
    await c.waitFor(e => e.type === 'tool.start' && e.sessionId === other, { ms: WAIT_MS, from: mark });
    const refused = await link.lock();
    await sleep(500);   // wait: 取り下げが誤って走ったときの結果が出る間
    t.ok('ほかに止める理由があるときは、門は断り、承認は取り下げない（カードが残り、道具の結果も出ない）',
      refused.ok === false && !refused.withdrawn && cardPending()
        && !c.since(mark).some(e => e.type === 'tool.result' && e.sessionId === held && WITHDRAWN.test(String(e.text))),
      JSON.stringify({ ok: refused.ok, reason: refused.reason, withdrawn: refused.withdrawn, tail: s.tail(10) }));

    // ---- 1. その理由が解けたら、承認だけが残る。門は通り、承認は取り下げられる
    await until(async () => !(await c.cmd('running')).turns?.some(turn => turn.sessionId === other), WAIT_MS, '保持役が持たないターンが終わる');
    const lock = await link.lock();
    t.ok('承認だけが残るなら、門は通り、取り下げた数と種類が答えに載る（updater.log へ残す元）',
      lock.ok === true && lock.withdrawn?.count === 1 && lock.withdrawn.kinds.includes('pleiad_shell'),
      JSON.stringify({ ok: lock.ok, reason: lock.reason, withdrawn: lock.withdrawn, tail: lock.ok ? undefined : s.tail(20) }));
    const result = await c.waitFor(e => e.type === 'tool.result' && e.sessionId === held && WITHDRAWN.test(String(e.text)), { ms: WAIT_MS, from: mark });
    t.ok('道具の結果は断られたと読めない取り下げの文で返る（拒否ではない旨を明記）',
      !DENIED.test(String(result.text)) && /断られたのではありません|It was not denied/.test(String(result.text)), String(result.text));
    await until(() => !cardPending(), WAIT_MS, 'カードが消える');
    const settled = c.since(mark).some(e => e.type === 'permissionSettled' && e.id === card.id);
    t.ok('カードは消え（決着が画面へ届く）、承認待ちの一覧にも残らない', settled && !cardPending());
  } finally {
    c?.close();
    link?.leave();
    await s?.stop().catch(() => {});
    if (holderPid && alive(holderPid)) {
      const probe = await connectHolder({ dataDir, root }).catch(() => null);
      probe?.shutdown();
      probe?.close();
      await until(() => !alive(holderPid), 10_000, '保持役が終わる').catch(() => { stopOwn(holderPid); });
    }
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
