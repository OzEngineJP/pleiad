// 2 台のサーバー（端末 → 中継 → ホスト）をつないだ実機構成で、ホストの子のアカウント名・メール伏せ・CLI のログイン・孫・追いつきが届くことを確かめる。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRelay } from '../../relay/server.mjs';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { createRemoteDevice } from '../../core/remote/device.mjs';
import { installFakeClaude } from '../lib/fake-claude.mjs';
import { seedClaudeAccount } from '../lib/claude-account-seed.mjs';
import { cleanupTestHolder } from '../lib/cleanup-test-holder.mjs';
import { VERIFIED_VERSIONS } from '../../core/claude-connectors-auth.mjs';

export const name = 'remote-account-label';
export const title = '2 台接続（端末 → 中継 → ホスト）で登録アカウント名・メール伏せ・CLI のログイン・孫・追いつきが届く';

const SECRET = crypto.randomBytes(32).toString('base64url');
const ORG = '33333333-2222-4000-8000-00000000000c';
const prompt = (name, args) => 'ply:' + JSON.stringify({ name, arguments: args });
const within = (p, ms, label) => {
  let timer;
  return Promise.race([Promise.resolve(p).finally(() => clearTimeout(timer)), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`${label} が ${ms}ms で終わらない`)), ms); })]);
};
const until = async (fn, ms, label) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`${label} が ${ms}ms で満たされない`); await sleep(100); }
};

export default async function (t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-remote-acct-e2e-')));
  const hostDir = path.join(scratch, 'host');
  const termDir = path.join(scratch, 'term');
  const devDir = path.join(scratch, 'device');
  const cliDir = path.join(scratch, 'cli-config');
  await fs.mkdir(hostDir, { recursive: true });
  await fs.mkdir(cliDir, { recursive: true });
  await fs.writeFile(path.join(cliDir, '.claude.json'), JSON.stringify({ oauthAccount: { organizationUuid: ORG, emailAddress: 'cli@example.com' } }));
  const workAcct = await seedClaudeAccount(hostDir, '仕事用 work@example.com');
  const fakeClaude = await installFakeClaude(path.join(scratch, 'cli'));

  let relay = createRelay({ enrollSecret: SECRET, trustProxy: false, logger: () => {} });
  const relayPort = (await relay.listen(0, '127.0.0.1')).port;
  const host = await startServer({
    dataDir: hostDir,
    env: {
      PLEIAD_BACKENDS: 'fake,claude',
      FAKE_ACCOUNTS: 'off',
      ...fakeClaude.env,
      FAKE_CLAUDE_VERSION: VERIFIED_VERSIONS[0].cli,
      PLEIAD_FAKE_OWN_DIR_LOGIN: 'file',
      CLAUDE_CONFIG_DIR: cliDir,
    },
    timeoutMs: 30_000,
  });
  const ch = await open({ port: host.port, token: host.token, autoAllow: true });
  const hostCmd = (command, args = {}) => within(ch.cmd(command, args), 15_000, `ホストの ${command}`);
  let term = null, ct = null;
  try {
    await hostCmd('setRemoteSettings', { relayUrl: `http://127.0.0.1:${relayPort}`, enrollSecret: SECRET, enabled: true, hostName: 'host-acct' });
    await ch.waitFor(e => e.type === 'remoteStatus' && e.status.connection.state === 'connected', { from: 0, ms: 10_000 });
    const offer = await hostCmd('remotePairingStart');
    const dev = createRemoteDevice({ dir: devDir, app: 'test', name: 'term-acct', platform: 'desktop' });
    const from = ch.mark();
    const paired = dev.pair(offer.payload, { onCode: () => {} });
    const req = await ch.waitFor(e => e.type === 'remotePairing' && e.phase === 'request', { from, ms: 10_000 });
    await hostCmd('remotePairingApprove', { id: req.request.id });
    await within(paired, 20_000, 'ペアリング');
    await dev.closeAll();

    term = await startServer({
      dataDir: termDir,
      env: { PLEIAD_BACKENDS: 'fake', FAKE_REMOTE_DEVICE_DIR: devDir },
      entry: path.join(ROOT, 'tests', 'lib', 'remote-agent-parent-port.mjs'),
      timeoutMs: 60_000,
    });
    ct = await open({ port: term.port, token: term.token, autoAllow: true });
    const termCmd = (command, args = {}) => within(ct.cmd(command, args), 15_000, `端末の ${command}`);
    const tool = async (sessionId, name, args) => {
      for (let i = 0; ; i++) {
        try {
          const mark = ct.mark();
          const r = await ct.runTurn({ ...(sessionId ? { sessionId } : { backend: 'fake', cwd: ROOT }), prompt: prompt(name, args) }, { ms: 60_000 });
          if (!r.events.some(e => e.type === 'tool.result')) {
            await ct.waitFor(e => e.type === 'tool.result', { from: mark, ms: 30_000 });
            return ct.turnResult(mark, { sessionId: r.sessionId });
          }
          return r;
        } catch (e) {
          if (i < 40 && /切り替え中/.test(e.message)) { await sleep(250); continue; }
          throw e;
        }
      }
    };
    const toolResult = r => { const e = r.events.findLast(x => x.type === 'tool.result'); return { isError: Boolean(e?.isError), text: e?.text ?? '', json: (() => { try { return JSON.parse(e?.text); } catch { return null; } })() }; };

    // 1. 登録アカウント（メール含む）でホストへ委譲
    const started = await until(async () => {
      const r = await tool(null, 'pleiad_delegate', { host: 'host-acct', kind: 'mechanical', backend: 'claude', account: workAcct, task: 'hello from remote', title: '登録アカウントの子' });
      const res = toolResult(r);
      return res.isError ? null : { sid: r.sessionId, ...res };
    }, 30_000, '登録アカウントで委譲');
    const sid = started.sid;
    const taskId = started.json.taskId;
    const doneNamed = await until(async () => (await termCmd('agentTasks')).find(r => r.taskId === taskId && r.status === 'completed'), 40_000, '登録アカウントの子の完了');
    t.ok('登録アカウントの名前がメールを伏せて届き、ホストの id は写さない',
      doneNamed.accountKind === 'named'
      && doneNamed.accountLabel === '仕事用 w***@example.com'
      && doneNamed.routing?.target?.account === null
      && doneNamed.routing?.target?.accountLabel === '仕事用 w***@example.com'
      && !JSON.stringify(doneNamed).includes('work@example.com'),
      JSON.stringify({ kind: doneNamed.accountKind, label: doneNamed.accountLabel, target: doneNamed.routing?.target }));

    // 2. CLI のログインで動く子（fake / account 未登録）
    const cliCall = toolResult(await tool(sid, 'pleiad_delegate', { host: 'host-acct', kind: 'mechanical', backend: 'fake', task: 'echo:CLI_OK', title: 'CLI の子' }));
    const doneCli = await until(async () => (await termCmd('agentTasks')).find(r => r.taskId === cliCall.json?.taskId && r.status === 'completed'), 30_000, 'CLI の子の完了');
    t.ok('登録アカウント無しで動く子は accountKind: cli で届く',
      doneCli.accountKind === 'cli' && !doneCli.accountLabel && doneCli.routing?.target?.account === null,
      JSON.stringify({ kind: doneCli.accountKind, label: doneCli.accountLabel, target: doneCli.routing?.target }));

    // 3. ホストの子がホスト内で孫を委譲 → 端末の delegation.hostView で孫にも名前が届く
    const parentCall = toolResult(await tool(sid, 'pleiad_delegate', {
      host: 'host-acct', kind: 'mechanical', backend: 'fake', title: '孫を作る親',
      task: prompt('pleiad_delegate', { kind: 'mechanical', backend: 'claude', account: workAcct, task: 'grandchild hello', title: 'ホストの孫' }),
    }));
    const parentId = parentCall.json?.taskId;
    await until(async () => (await termCmd('agentTasks')).find(r => r.taskId === parentId && r.status === 'completed'), 40_000, '孫を作る親の完了');
    const viewed = await until(async () => {
      const v = await termCmd('invoke', { op: 'delegation.hostView', args: { taskId: parentId } });
      return v?.state === 'ok' && v.descendants?.length > 0 ? v : null;
    }, 30_000, '孫の経過の読み出し');
    const grand = viewed.descendants.find(d => d.title === 'ホストの孫');
    t.ok('ホストの子孫（孫）にも伏せたアカウント名が届く',
      viewed.task?.accountKind === 'cli'
      && grand?.accountKind === 'named'
      && grand?.accountLabel === '仕事用 w***@example.com',
      JSON.stringify({ task: viewed.task, grand }));

    // 4. 追いつき（中継を再起動してつなぎ直す）でも走っている子の名前が届く
    const slowCall = toolResult(await tool(sid, 'pleiad_delegate', { host: 'host-acct', kind: 'mechanical', backend: 'fake', task: 'slow', title: '追いつき確認' }));
    const slowId = slowCall.json?.taskId;
    await until(async () => (await termCmd('agentTasks')).find(r => r.taskId === slowId && r.status === 'running'), 20_000, 'slow 開始');
    await within(relay.close(), 5000, '中継の停止');
    relay = createRelay({ enrollSecret: SECRET, trustProxy: false, logger: () => {} });
    await within(relay.listen(relayPort, '127.0.0.1'), 5000, '中継の再起動');
    await ch.waitFor(e => e.type === 'remoteStatus' && e.status.connection.state === 'connected', { from: ch.mark(), ms: 15_000 });
    await hostCmd('invoke', { op: 'delegation.taskCancel', args: { taskId: slowId } });
    const caught = await until(async () => (await termCmd('agentTasks')).find(r => r.taskId === slowId && r.status === 'cancelled'), 30_000, 'つなぎ直し後の追いつき');
    t.ok('つなぎ直しの追いつきでも accountKind が入る', caught.accountKind === 'cli', JSON.stringify({ status: caught.status, kind: caught.accountKind }));
  } finally {
    ct?.close();
    ch.close();
    await within(term?.stop() ?? Promise.resolve(), 15_000, '端末の停止').catch(() => {});
    await within(host.stop(), 15_000, 'ホストの停止').catch(() => {});
    await within(relay.close(), 5000, '中継の停止').catch(() => {});
    await cleanupTestHolder(hostDir);
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
