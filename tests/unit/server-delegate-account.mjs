// 依頼元の AI が、委譲する子の Claude のアカウントを登録済みの中から選ぶ（docs/specs/host.md）。
// 依頼元は fake、子は身代わりの Claude CLI でサーバー全体を通す。LLM は呼ばない
//   - pleiad_usage: Claude の各アカウントに account の名前（login・内部の id）。claude.ai のログインが無い行は runnable: false。資格情報・メールアドレスは出さない
//   - pleiad_delegate: backend: "claude" と account で、その子はそのアカウントで走り、routing.target に残る
//   - 断る: 登録に無い名前（選べる名前を添える）・ログインの無いアカウント・backend なし・Claude 以外の backend。断ったら何も作らない
//   - pleiad_task_send: account で子のアカウントを次のターンから替える。変更の記録・routing.changed に残る。断ったら何も変えない
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { installFakeClaude } from '../lib/fake-claude.mjs';
import { seedClaudeAccount } from '../lib/claude-account-seed.mjs';
import { cleanupTestHolder } from '../lib/cleanup-test-holder.mjs';
import { VERIFIED_VERSIONS } from '../../core/claude-connectors-auth.mjs';

export const name = 'server-delegate-account';
export const title = '依頼元の AI が pleiad_delegate・pleiad_task_send の account で子の Claude のアカウントを選ぶ';
const prompt = (name, args) => 'ply:' + JSON.stringify({ name, arguments: args });

const ORG = '33333333-1111-4000-8000-00000000000c';
// claude.ai のログインが無い登録（表示名にメールアドレスを含む）
const NO_TOKEN = 'acct-aaaaaaaaaaaa';
// ログインが切れた印（pleiad-usage-expired.json）の付いた登録
const EXPIRED = 'acct-bbbbbbbbbbbb';

export default async function (t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-delegate-account-'));
  const cliDir = path.join(scratch, 'cli-config');
  await fs.mkdir(cliDir, { recursive: true });
  await fs.writeFile(path.join(cliDir, '.claude.json'), JSON.stringify({ oauthAccount: { organizationUuid: ORG, emailAddress: 'logged-in@example.com' } }));
  await seedClaudeAccount(scratch, 'no-token@example.com', { id: NO_TOKEN, login: false });
  await seedClaudeAccount(scratch, '切れた private', { id: EXPIRED });
  await fs.writeFile(path.join(scratch, 'claude-usage', EXPIRED, 'pleiad-usage-expired.json'), JSON.stringify({ at: '2026-12-17T00:00:00.000Z', reason: 'no-login' }) + '\n');
  const work = await seedClaudeAccount(scratch, '仕事用 work@example.com');
  const fake = await installFakeClaude(path.join(scratch, 'cli'));
  const server = await startServer({ dataDir: scratch, env: { PLEIAD_BACKENDS: 'fake,claude', FAKE_ACCOUNTS: 'off', ...fake.env, FAKE_CLAUDE_VERSION: VERIFIED_VERSIONS[0].cli, PLEIAD_FAKE_OWN_DIR_LOGIN: 'file', CLAUDE_CONFIG_DIR: cliDir } });
  const c = await open({ port: server.port, token: server.token, autoAllow: true });
  const tasks = async () => c.cmd('agentTasks');
  const task = async taskId => (await tasks()).find(r => r.taskId === taskId);
  const row = async sessionId => (await c.cmd('listSessions')).find(s => s.id === sessionId);
  const awaitTask = async (taskId, fn, what = '') => {
    const deadline = Date.now() + 60_000;
    let r;
    while (Date.now() < deadline) { r = await task(taskId); if (r && fn(r)) return r; await sleep(50); }
    throw new Error(`task timeout ${what}: ` + JSON.stringify(r && { status: r.status, backend: r.backend, notification: r.notification, error: r.error }));
  };
  // その会話から pleiad_agents のツールを 1 回呼び、戻り（エラーなら { error }）を読む
  const call = async (sessionId, name, args) => {
    const from = c.mark();
    await c.runTurn({ sessionId, prompt: prompt(name, args) });
    const ev = await c.waitFor(e => e.type === 'tool.result' && e.sessionId === sessionId, { from, ms: 60000 });
    return ev.isError ? { error: ev.text } : JSON.parse(ev.text);
  };
  // 変更の記録は AI の口（pleiad_control の sessions.changes）で読む
  let reader = null;
  const changes = async sessionId => {
    const turn = await c.runTurn({ ...(reader ? { sessionId: reader } : { backend: 'fake', cwd: ROOT }),
      prompt: 'control:' + JSON.stringify({ name: 'call_op', arguments: { op: 'sessions.changes', args: { sessionId, limit: 50 } } }) });
    reader = turn.sessionId;
    const got = JSON.parse(turn.events.find(e => e.type === 'tool.result').text);
    return (got.result ?? got).changes ?? [];
  };
  let parent;
  // 依頼元へ完了通知が届き、依頼元のターンが終わるまで待つ
  const settle = async taskId => {
    await awaitTask(taskId, r => !['queued', 'running', 'cancelling'].includes(r.status) && !['none', 'pending', 'delivering'].includes(r.notification), 'settle');
    for (let i = 0; i < 200 && (await c.cmd('running')).turns.some(x => x.sessionId === parent); i++) await sleep(50);
  };
  try {
    t.ok('登録したアカウントの id は acct- と 12 桁の 16 進', /^acct-[0-9a-f]{12}$/.test(work), work);

    // ---- pleiad_usage に account の名前。資格情報・メールアドレスは出さない
    const first = await c.runTurn({ backend: 'fake', cwd: ROOT, prompt: prompt('pleiad_usage', { backend: 'claude' }) });
    parent = first.sessionId;
    const usageText = first.events.find(e => e.type === 'tool.result').text;
    const accounts = JSON.parse(usageText).backends[0].accounts ?? [];
    t.ok('pleiad_usage の Claude の各アカウントに account の名前（login・登録した id）', ['login', work, NO_TOKEN].every(a => accounts.some(x => x.account === a)), JSON.stringify(accounts.map(a => a.account)));
    t.ok('ログインの無いアカウントは runnable: false', accounts.find(x => x.account === NO_TOKEN)?.runnable === false && accounts.find(x => x.account === work)?.runnable === undefined);
    t.ok('ログイン切れの印の付いたアカウントも runnable: false（振り分けで選ばない）', accounts.find(x => x.account === EXPIRED)?.runnable === false, JSON.stringify(accounts));
    t.ok('pleiad_usage に資格情報・メールアドレスを出さない', !/sk-ant|fake-access|work@example|no-token@example|logged-in@example|hasToken/.test(usageText), usageText.slice(0, 300));

    // ---- 断る。断ったら何も作らない
    const before = (await tasks()).length;
    const unknown = await call(parent, 'pleiad_delegate', { kind: 'mechanical', backend: 'claude', account: 'acct-ffffffffffff', task: 'hello' });
    t.ok('登録に無い名前は account_unknown で断り、選べる名前を添える', String(unknown.error ?? '').includes('account_unknown') && unknown.error.includes(work) && unknown.error.includes('login') && !unknown.error.includes(NO_TOKEN), unknown.error);
    const noToken = await call(parent, 'pleiad_delegate', { kind: 'mechanical', backend: 'claude', account: NO_TOKEN, task: 'hello' });
    t.ok('ログインの無いアカウントは account_no_token で断る', String(noToken.error ?? '').includes('account_no_token'), noToken.error);
    const expired = await call(parent, 'pleiad_delegate', { kind: 'mechanical', backend: 'claude', account: EXPIRED, task: 'hello' });
    t.ok('ログイン切れの印の付いたアカウントは account_login_expired で断り、設定のどこからログインし直せるかを書く',
      String(expired.error ?? '').includes('account_login_expired') && /設定 › エージェント設定|Settings › Agent settings/.test(expired.error ?? ''), expired.error);
    // bot の接続先にもログイン切れのアカウントは選べない（登録済みでも使えない）
    await c.cmd('invoke', { op: 'settings.set', args: { key: 'botEnabled', value: true } });
    const checkBot = await c.cmd('invoke', { op: 'bots.create', args: { name: 'ExpiredCheck', backend: 'claude' } });
    const botExpired = await c.cmd('invoke', { op: 'bots.setAccount', args: { botId: checkBot.id, account: EXPIRED } }).then(() => null, e => e);
    t.ok('bot の接続先にログイン切れのアカウントは選べない', Boolean(botExpired) && /not ready/.test(botExpired.message ?? ''), String(botExpired?.message));
    const noBackend = await call(parent, 'pleiad_delegate', { kind: 'mechanical', account: work, task: 'hello' });
    t.ok('backend なしの account は断る（自動の振り分けは今どおり）', Boolean(noBackend.error) && noBackend.error.includes('backend'), noBackend.error);
    const otherBackend = await call(parent, 'pleiad_delegate', { kind: 'mechanical', backend: 'fake', account: work, task: 'hello' });
    t.ok('Claude 以外の backend の account は断る', Boolean(otherBackend.error) && otherBackend.error.includes('fake'), otherBackend.error);
    t.ok('断った委譲はタスクを作らない', (await tasks()).length === before);

    // ---- 固定の委譲でアカウントを選ぶ
    const made = await call(parent, 'pleiad_delegate', { kind: 'mechanical', backend: 'claude', account: work, task: 'hello' });
    t.ok('backend: "claude" と account で委譲できる', !made.error && made.taskId, JSON.stringify(made).slice(0, 300));
    await settle(made.taskId);
    let done = await task(made.taskId);
    let child = await row(made.sessionId);
    t.ok('子の会話はそのアカウントで走る', done.status === 'completed' && child.backend === 'claude' && child.claudeAccount === work, JSON.stringify({ status: done.status, error: done.error, account: child.claudeAccount }));
    t.ok('routing.target にアカウントと伏せた見出しが残る', done.routing?.target?.account === work && done.routing.target.accountLabel === '仕事用 w***@example.com'
      && !JSON.stringify(done.routing).includes('work@example'), JSON.stringify(done.routing));

    // ---- pleiad_task_send で断る。何も変えない
    const snapshot = async () => JSON.stringify({ task: await task(made.taskId), child: await row(made.sessionId), changes: await changes(made.sessionId) });
    const kept = await snapshot();
    const badSend = await call(parent, 'pleiad_task_send', { taskId: made.taskId, account: 'nope' });
    t.ok('pleiad_task_send でも登録に無い名前は断る', String(badSend.error ?? '').includes('account_unknown'), badSend.error);
    const noTokenSend = await call(parent, 'pleiad_task_send', { taskId: made.taskId, account: NO_TOKEN, message: 'again' });
    t.ok('ログインの無いアカウントは message と一緒でも断る', String(noTokenSend.error ?? '').includes('account_no_token'), noTokenSend.error);
    const expiredSend = await call(parent, 'pleiad_task_send', { taskId: made.taskId, account: EXPIRED, message: 'again' });
    t.ok('ログイン切れのアカウントは message と一緒でも account_login_expired で断る', String(expiredSend.error ?? '').includes('account_login_expired'), expiredSend.error);
    t.ok('断ったらタスク・子の会話・変更の記録を変えない', (await snapshot()) === kept);

    // ---- pleiad_task_send でアカウントを替える（次のターンから）
    const switched = await call(parent, 'pleiad_task_send', { taskId: made.taskId, account: 'login' });
    t.ok('設定だけ替えられ、新しいアカウントを返す', !switched.error && switched.settings?.appliesTo === 'nextTurn', JSON.stringify(switched).slice(0, 300));
    done = await task(made.taskId);
    child = await row(made.sessionId);
    t.ok('子の次のターンの予約（nextSettings.account）に入る。完了した子は勝手に走らせない', done.status === 'completed' && child.claudeAccount === work && child.nextSettings?.account === '',
      JSON.stringify({ status: done.status, account: child.claudeAccount, next: child.nextSettings }));
    t.ok('routing.changed に元のアカウントが残り、target は新しいアカウント', done.routing?.changed?.by === 'parent' && done.routing.changed.from?.account === work
      && done.routing.target?.account === '' && !JSON.stringify(done.routing).includes('work@example'), JSON.stringify(done.routing));
    const logged = (await changes(made.sessionId)).filter(x => x.field === 'account');
    t.ok('子の会話の変更の記録に、伏せた見出しで残る（by: agent）', logged.length === 1 && logged[0].by === 'agent' && logged[0].bySession === parent
      && logged[0].from === '仕事用 w***@example.com' && !JSON.stringify(logged).includes(work), JSON.stringify(logged));
    await call(parent, 'pleiad_task_send', { taskId: made.taskId, message: 'again' });
    await settle(made.taskId);
    child = await row(made.sessionId);
    t.ok('次のターンは新しいアカウントで走る', child.claudeAccount === '' && !child.nextSettings?.account, JSON.stringify({ account: child.claudeAccount, next: child.nextSettings }));

    // ---- Claude 以外の子
    const plain = await call(parent, 'pleiad_delegate', { kind: 'mechanical', backend: 'fake', task: 'echo:ONE' });
    await settle(plain.taskId);
    const plainBefore = JSON.stringify(await task(plain.taskId));
    const wrong = await call(parent, 'pleiad_task_send', { taskId: plain.taskId, account: work });
    t.ok('Claude 以外の子の account は断り、何も変えない', Boolean(wrong.error) && JSON.stringify(await task(plain.taskId)) === plainBefore && !(await row(plain.sessionId)).nextSettings, wrong.error);
    const toClaude = await call(parent, 'pleiad_task_send', { taskId: plain.taskId, backend: 'claude', account: work });
    child = await row(plain.sessionId);
    t.ok('同じ送信で backend: "claude" に替えるなら account も書ける', !toClaude.error && child.nextSettings?.backend === 'claude' && child.nextSettings.account === work,
      JSON.stringify({ error: toClaude.error, next: child.nextSettings }));
  } finally {
    c.close();
    await server.stop();
    await cleanupTestHolder(scratch);
    await fs.rm(scratch, { recursive: true, force: true });
  }
}
