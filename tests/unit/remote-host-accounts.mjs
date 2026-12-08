// 別の PC（ホスト）へ委譲するとき、その PC の接続先（アカウント）を選び、使用枠を読む（Issue #397）。
//   - 端末の側（core/remote-delegation.mjs。橋は偽物）: delegate の account は host と一緒にそのままホストへ送る。pleiad_usage の host は usage の依頼で読む。
//     account・usage を知らない古いホストへは、黙って捨てずに HOST_UPDATE_REQUIRED で断る（依頼は一度も送られない）
//   - ホストの側（口 /agent を中継・ホスト・端末で通す。Claude は身代わりの CLI）: account はホストの手元の account と同じ規則で確かめ、
//     断るときは選べる名前を返す。usage は読み出しの依頼で、各アカウントの account・runnable・使用枠を返す
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRelay } from '../../relay/server.mjs';
import { startServer } from '../lib/server.mjs';
import { createFakeGates } from '../lib/fake-gate.mjs';
import { open } from '../lib/ws-client.mjs';
import { pairDevice, connectDevice } from '../lib/remote-device.mjs';
import { openAgent, requesterOf } from '../lib/remote-agent-client.mjs';
import { installFakeClaude } from '../lib/fake-claude.mjs';
import { seedClaudeAccount } from '../lib/claude-account-seed.mjs';
import { VERIFIED_VERSIONS } from '../../core/claude-connectors-auth.mjs';
import { createAgentTasks } from '../../core/agent-tasks.mjs';
import { createRemoteDelegation } from '../../core/remote-delegation.mjs';
import { agentT } from '../../core/i18n.mjs';
import { AGENT_OPS, AGENT_FEATURES, normalizeAgentFeatures } from '../../core/remote/agent-protocol.mjs';

export const name = 'remote-host-accounts';
export const title = '別の PC への委譲: account はその PC の接続先として確かめ、pleiad_usage は host の使用枠を読む（古いホストは更新を求めて断る）';

const SECRET = crypto.randomBytes(32).toString('base64url');
const ORG = '33333333-1111-4000-8000-00000000000d';
const NO_TOKEN = 'acct-bbbbbbbbbbbb';
const id = n => `ply-task-${String(n).padStart(8, '0')}-0000-0000-0000-000000000000`;
const within = (p, ms, label) => {
  let timer;
  return Promise.race([Promise.resolve(p).finally(() => clearTimeout(timer)), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`${label} が ${ms}ms で終わらない`)), ms); })]);
};
const code = p => p.then(() => null, e => e.code ?? e.message);

export default async function (t) {
  // ---- 純粋な部分
  t.ok('依頼の種類に usage（読み出し）がある', AGENT_OPS.includes('usage') && !AGENT_OPS.includes('view'));
  t.ok('ホストの機能の印に accounts（account の確かめと usage の読み出し）がある', AGENT_FEATURES.accounts === true);
  t.ok('機能の印の正規化: 古いホスト（印なし）は accounts が偽', normalizeAgentFeatures(undefined)?.accounts !== true && normalizeAgentFeatures({ childHosts: true })?.accounts !== true);
  t.ok('機能の印の正規化: accounts: true は残る', normalizeAgentFeatures({ accounts: true })?.accounts === true);

  // ---- 端末の側（橋は偽物。送った依頼を記録する）
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-host-accounts-'));
  const manager = await createAgentTasks({ dataDir: dir, silenceMinutes: 0, commandMinutes: 0, backgroundMinutes: 0, log: () => {},
    prepare: async () => ({ sessionId: 'local', backend: 'fake' }), execute: async () => ({ outcome: 'ok' }),
    ready: async () => true, deliver: async () => 'ok' });
  const sent = [];
  let seq = 100;
  const usageBody = { backends: [{ backend: 'claude', label: 'Claude', accounts: [{ account: 'login', runnable: true }] }] };
  const bridge = {
    hosts: [
      { hostId: 'h1', name: 'desk', state: 'ready', allowed: true, features: { accounts: true } },
      { hostId: 'hOld', name: 'old', state: 'ready', allowed: true, features: {} },
      { hostId: 'hNew', name: 'reconnecting', state: 'connecting', allowed: false, pending: true, features: null },
    ],
    connected: true,
    onEvent: () => () => {}, onState: () => () => {}, onReady: () => () => {}, onHosts: () => () => {},
    refresh: async () => {}, sync: async () => true,
    request: async (hostId, op, args, requester) => {
      sent.push({ hostId, op, args, requester });
      if (op === 'usage') return usageBody;
      if (op === 'delegate') return { task: { taskId: id(++seq), status: 'running', title: 'child', updatedAt: 1 } };
      return { taskId: args.taskId, task: { taskId: args.taskId, status: 'running', updatedAt: 2 } };
    },
  };
  const remote = createRemoteDelegation({ bridge, tasks: () => manager, agentT, locale: () => 'ja', log: () => {} });
  const delegate = (host, extra = {}) => remote.delegate({ owner: 'O', args: { host, task: 'x', kind: 'mechanical', ...extra }, lng: 'ja' });
  const usage = (host, extra = {}) => remote.usage({ owner: 'O', args: { host, ...extra }, lng: 'ja' });
  try {
    sent.length = 0;
    const ok = await delegate('desk', { backend: 'claude', account: 'acct-x' });
    t.ok('account は host と一緒にそのままホストへ送る（手元では確かめない）', /^ply-task-/.test(ok.taskId) && sent.length === 1 && sent[0].op === 'delegate' && sent[0].args.account === 'acct-x' && sent[0].args.backend === 'claude', JSON.stringify(sent[0]));
    sent.length = 0;
    await delegate('desk', { backend: 'claude' });
    t.ok('account を書かなければ account の項目を送らない（従来どおり）', sent.length === 1 && !('account' in sent[0].args));
    sent.length = 0;
    t.ok('account を知らない古いホストは、黙って捨てずに HOST_UPDATE_REQUIRED で断り、依頼は送られない', await code(delegate('old', { backend: 'claude', account: 'acct-x' })) === 'HOST_UPDATE_REQUIRED' && sent.length === 0);
    const legacy = await delegate('old', { backend: 'claude' });
    t.ok('account を書かない委譲は古いホストへも従来どおり任せられる', Boolean(legacy.taskId) && sent.length === 1 && sent[0].hostId === 'hOld');
    sent.length = 0;
    t.ok('機能の印をまだ読めない接続中のホストは、古いホストと見なさず HOST_OFFLINE で断る', await code(delegate('reconnecting', { backend: 'claude', account: 'acct-x' })) === 'HOST_OFFLINE' && sent.length === 0);

    sent.length = 0;
    const u = await usage('desk', { backend: 'claude' });
    t.ok('usage: ホストへ usage の依頼を送り（backend を添える）、ホストの使用枠を host の名前付きで返す',
      sent.length === 1 && sent[0].op === 'usage' && sent[0].hostId === 'h1' && sent[0].args.backend === 'claude' && u.host === 'desk' && JSON.stringify(u.backends) === JSON.stringify(usageBody.backends), JSON.stringify([sent[0], u]));
    sent.length = 0;
    await usage('desk');
    t.ok('usage: backend を書かなければ送らない（全部を読む）', sent.length === 1 && !('backend' in sent[0].args));
    sent.length = 0;
    t.ok('usage: 古いホストは HOST_UPDATE_REQUIRED で断り、依頼は送られない', await code(usage('old')) === 'HOST_UPDATE_REQUIRED' && sent.length === 0);
    t.ok('usage: 知らないホストは HOST_UNKNOWN', await code(usage('nowhere')) === 'HOST_UNKNOWN');
    bridge.hosts[0].state = 'offline';
    t.ok('usage: オフラインのホストは HOST_OFFLINE', await code(usage('desk')) === 'HOST_OFFLINE');
    bridge.hosts[0].state = 'ready';
    const failing = createRemoteDelegation({ bridge: { ...bridge, request: async () => { throw Object.assign(new Error('x'), { code: 'OFFLINE' }); } }, tasks: () => manager, agentT, locale: () => 'ja', log: () => {} });
    t.ok('usage: 送っている間に線が切れたら HOST_OFFLINE', await code(failing.usage({ owner: 'O', args: { host: 'desk' }, lng: 'ja' })) === 'HOST_OFFLINE');
  } finally { await manager.close(); await fs.rm(dir, { recursive: true, force: true }); }

  // ---- ホストの側（中継・ホスト・端末を通す。Claude は身代わりの CLI）
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-host-accounts-e2e-')));
  const cliDir = path.join(scratch, 'cli-config');
  await fs.mkdir(cliDir, { recursive: true });
  await fs.writeFile(path.join(cliDir, '.claude.json'), JSON.stringify({ oauthAccount: { organizationUuid: ORG, emailAddress: 'logged-in@example.com' } }));
  await seedClaudeAccount(scratch, 'no-token@example.com', { id: NO_TOKEN, login: false });
  const work = await seedClaudeAccount(scratch, '仕事用 work@example.com');
  const fake = await installFakeClaude(path.join(scratch, 'cli'));
  const relay = createRelay({ enrollSecret: SECRET, trustProxy: false, logger: () => {} });
  const relayPort = (await relay.listen(0, '127.0.0.1')).port;
  const gates = await createFakeGates(scratch);
  const server = await startServer({ dataDir: scratch, timeoutMs: 30_000,
    env: { PLEIAD_BACKENDS: 'fake,claude', FAKE_ACCOUNTS: 'off', ...fake.env, ...gates.env, FAKE_CLAUDE_VERSION: VERIFIED_VERSIONS[0].cli, PLEIAD_FAKE_OWN_DIR_LOGIN: 'file', CLAUDE_CONFIG_DIR: cliDir } });
  const c = await open({ port: server.port, token: server.token });
  const cmd = (command, args = {}) => within(c.cmd(command, args), 15_000, `コマンド ${command}`);
  const devices = [], agents = [];
  try {
    await cmd('setRemoteSettings', { relayUrl: `http://127.0.0.1:${relayPort}`, enrollSecret: SECRET, enabled: true, hostName: 'desk-test' });
    await c.waitFor(e => e.type === 'remoteStatus' && e.status.connection.state === 'connected', { from: 0, ms: 10_000 });
    const offer = await cmd('remotePairingStart');
    const from = c.mark();
    const p = pairDevice({ payload: offer.payload, name: 'laptop', platform: 'desktop' });
    const req = await c.waitFor(e => e.type === 'remotePairing' && e.phase === 'request', { from, ms: 10_000 });
    await cmd('remotePairingApprove', { id: req.request.id });
    const d = await connectDevice(await within(p.result, 15_000, 'ペアリングの結果'));
    devices.push(d);
    const a = await within(openAgent(d), 15_000, '/agent を開く');
    agents.push(a);
    t.ok('ホストは ready で accounts の印を知らせる', a.accepted && a.ready.features?.accounts === true, JSON.stringify(a.ready?.features));
    const req1 = requesterOf('conv-A');
    const rows = async () => (await cmd('agentTasks')).length;

    // usage（読み出し）: 手元の pleiad_usage と同じ形。資格情報・メールアドレスは出さない
    const u = await a.call('usage', { backend: 'claude' }, req1);
    const accounts = u.result?.backends?.[0]?.accounts ?? [];
    t.ok('usage: Claude の各アカウントに account の名前・runnable（ログインの無い行は false）', u.ok === true && ['login', work, NO_TOKEN].every(n => accounts.some(x => x.account === n))
      && accounts.find(x => x.account === NO_TOKEN)?.runnable === false && accounts.find(x => x.account === work)?.runnable === undefined, JSON.stringify(u).slice(0, 300));
    t.ok('usage: 資格情報・メールアドレスを出さない', !/sk-ant|fake-access|work@example|no-token@example|logged-in@example|hasToken/.test(JSON.stringify(u)), JSON.stringify(u).slice(0, 300));
    const uAll = await a.call('usage', {}, req1);
    t.ok('usage: backend を省くと、使用枠の読めるバックエンドをすべて返す（手元の pleiad_usage と同じ）', uAll.ok === true && uAll.result.backends.some(b => b.backend === 'claude'), JSON.stringify(uAll).slice(0, 200));
    const uBad = await a.call('usage', { backend: 'nope' }, req1);
    t.ok('usage: 知らない backend はエラー', uBad.ok === false, JSON.stringify(uBad).slice(0, 200));

    // 断る: ホストの手元の account と同じ規則。選べる名前を返し、タスクは作らない
    const before = await rows();
    const unknown = await a.call('delegate', { kind: 'mechanical', backend: 'claude', account: 'acct-ffffffffffff', task: 'hello' }, req1);
    t.ok('登録に無い名前は account_unknown で断り、選べる名前を添える', unknown.ok === false && String(unknown.error).includes('account_unknown') && unknown.error.includes(work) && unknown.error.includes('login') && !unknown.error.includes(NO_TOKEN), JSON.stringify(unknown));
    const noToken = await a.call('delegate', { kind: 'mechanical', backend: 'claude', account: NO_TOKEN, task: 'hello' }, req1);
    t.ok('ログインの無いアカウントは account_no_token で断る', noToken.ok === false && String(noToken.error).includes('account_no_token'), JSON.stringify(noToken));
    const noBackend = await a.call('delegate', { kind: 'mechanical', account: work, task: 'hello' }, req1);
    t.ok('backend なしの account は断る（ほかのアカウントへ黙って切り替えない）', noBackend.ok === false && String(noBackend.error).includes('backend'), JSON.stringify(noBackend));
    const other = await a.call('delegate', { kind: 'mechanical', backend: 'fake', account: work, task: 'hello' }, req1);
    t.ok('アカウントを選べない backend の account は断る', other.ok === false && String(other.error).includes('fake'), JSON.stringify(other));
    t.ok('断った委譲はタスクを作らない', await rows() === before);

    // 通る: 振り分けの候補（段）に入っていないアカウントも、account に書けば使う
    const good = await a.call('delegate', { kind: 'mechanical', backend: 'claude', account: work, task: 'hello', title: 'アカウント指定' }, req1);
    t.ok('登録済みの account は通り、タスクが作られる', good.ok === true && (good.result?.task?.taskId || good.result?.plan), JSON.stringify(good).slice(0, 300));
    const row = good.result?.task?.taskId ? (await cmd('agentTasks')).find(r => r.taskId === good.result.task.taskId) : null;
    t.ok('子はそのアカウントで走る（routing.target に残る）', row?.routing?.target?.account === work || JSON.stringify(row?.routing ?? {}).includes(work), JSON.stringify(row?.routing));
  } finally {
    for (const x of agents) { try { x.close(); } catch {} }
    for (const x of devices) { try { x.close(); } catch {} }
    try { c.close(); } catch {}
    await within(server.stop(), 15_000, 'サーバーの停止').catch(e => t.note(e.message));
    await within(relay.close(), 5000, '中継の停止').catch(e => t.note(e.message));
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
