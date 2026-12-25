// Claude のログインの期限切れ（401。#53）。
//   - normalize: assistant の error: 'authentication_failed' と、result の is_error・api_error_status: 401 から印（authFailed）を作る
//   - claude バックエンド: 失敗の turnResult に kind: 'auth' と pristine（ツールも本文もまだ出ていない）を付ける。印が無くても文面で拾う
//   - server（fake の台本 "fail-auth"）: auth（cli / connectorsLogin）と backend を添える。設定の行の expired・cliPath・cliVersion、印の消え方
// SDK の query は身代わりに差し替え（setClaudeSdkForTest）、server は fake バックエンドで流す。CLI も LLM も呼ばない
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { normalizeSdkMessage, isClaudeAuthError } from '../../core/backends/claude-normalize.mjs';
import { backend as claude, setClaudeSdkForTest } from '../../core/backends/claude.mjs';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { installFakeClaude } from '../lib/fake-claude.mjs';
import { VERIFIED_VERSIONS } from '../../core/claude-connectors-auth.mjs';
import { readSessions, writeSessions } from '../lib/data-store.mjs';
import { claudeAccountServerEnv, seedClaudeAccount } from '../lib/claude-account-seed.mjs';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createClaudeAuth } from '../../core/auth/claude-cli.mjs';
import { authFailureMessage, shouldAutoResend } from '../../web/auth-expired.mjs';

export const name = 'claude-auth-expired';
export const title = 'Claude のログインの期限切れ: 401 の見分け（SDK の印・文面）・pristine・失敗の行に添える auth・設定の行の期限切れの印と CLI の在り処';

const SESSION = '11111111-2222-4333-8444-555555555556';
const MESSAGE = 'Failed to authenticate. API Error: 401 OAuth access token has expired. Re-authenticate to continue.';
const THROWN = `Claude Code returned an error result: ${MESSAGE}`;

const init = () => ({ type: 'system', subtype: 'init', session_id: SESSION, model: 'claude-test' });
const authAssistant = () => ({ type: 'assistant', parent_tool_use_id: null, session_id: SESSION, uuid: crypto.randomUUID(), error: 'authentication_failed',
  message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: MESSAGE }] } });
const authResult = () => ({ type: 'result', subtype: 'success', is_error: true, api_error_status: 401, result: MESSAGE, session_id: SESSION, num_turns: 1, total_cost_usd: 0 });
const delta = (text) => ({ type: 'stream_event', parent_tool_use_id: null, session_id: SESSION, event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } });
const toolUse = (id) => ({ type: 'assistant', parent_tool_use_id: null, session_id: SESSION, uuid: crypto.randomUUID(), message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Read', input: {} }] } });
const toolResult = (id) => ({ type: 'user', parent_tool_use_id: null, session_id: SESSION, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });

/** 決まった並びを流してから、throws があればその例外で終わる SDK の query の身代わり。stderr は終わる直前に CLI の stderr として渡す */
function scriptedSdk(messages, throws = null, { stderr = null } = {}) {
  const query = ({ prompt, options }) => {
    (async () => { for await (const _ of prompt) { /* 最初のプロンプト */ } })();
    return {
      interrupt: () => Promise.resolve({}), close() {},
      async *[Symbol.asyncIterator]() {
        for (const m of messages) yield m;
        if (stderr != null) options?.stderr?.(stderr);
        if (throws) throw new Error(throws);
      },
    };
  };
  return setClaudeSdkForTest({ query, executable: () => 'claude-fake', resumeGraceMs: 30 });
}

async function runClaude(messages, throws, { stderr = null } = {}) {
  const restore = scriptedSdk(messages, throws, { stderr });
  const events = [];
  try {
    await claude.runTurn({
      prompt: 'work', sessionId: null, cwd: process.cwd(), mode: 'bypass',
      emit: (ev) => events.push(ev), askPermission: async () => ({ allow: true }),
      signal: new AbortController(), control: {}, hostSessionId: 'host-auth-expired',
    }).catch(() => {});
  } finally { restore(); }
  return events;
}
const resultOf = (events) => events.filter((e) => e.type === 'turnResult');

export default async function (t) {
  // ---- 1. normalize
  {
    const a = normalizeSdkMessage(authAssistant());
    t.ok('assistant の error: authentication_failed から印を作る', a.some((e) => e.type === 'authFailed'), JSON.stringify(a));
    t.ok('合成の発言は本文を流さない（text.delta が無い）', !a.some((e) => e.type === 'text.delta'));
    const r = normalizeSdkMessage(authResult());
    t.ok('result の is_error・api_error_status: 401 から、文面つきの印を作る', r.some((e) => e.type === 'authFailed' && e.message === MESSAGE), JSON.stringify(r));
    t.ok('ふつうの成功の result には印を付けない', !normalizeSdkMessage({ type: 'result', subtype: 'success', num_turns: 1 }).some((e) => e.type === 'authFailed'));
    t.ok('ほかの失敗（rate_limit）には印を付けない', !normalizeSdkMessage({ type: 'assistant', error: 'rate_limit', message: { content: [] } }).some((e) => e.type === 'authFailed'));
    t.ok('文面の控え: SDK の例外の文を 401 と見分ける', isClaudeAuthError(THROWN));
    t.ok('文面の控え: login reached its time limit の文を見分ける',
      isClaudeAuthError('This login reached its time limit and cannot be renewed.') && isClaudeAuthError('Failed to authenticate: this login reached its time limit'));
    t.ok('文面の控え: ほかの失敗は見分けない', !isClaudeAuthError('Claude Code process exited with code 1') && !isClaudeAuthError('ENOENT: line 401 of file') && !isClaudeAuthError('') && !isClaudeAuthError('the command reached its time limit'));
  }

  // ---- 1b. 失敗の行の一文と、自動でもう一度送る条件（web/auth-expired.mjs）
  {
    const login = authFailureMessage({ mode: 'cli', email: 'user@example.com' }, { agent: 'Claude Code' });
    t.ok('CLI のログイン: エージェントとアカウントを出す（CLI のパスは出さない）', login.includes('Claude Code') && login.includes('user@example.com') && !login.includes('/'), login);
    const unknown = authFailureMessage({ mode: 'cli', email: null }, { agent: 'Claude Code' });
    t.ok('アカウントが分からなければ括弧ごと省く', unknown.includes('Claude Code') && !/[（(]/.test(unknown), unknown);
    const token = authFailureMessage({ mode: 'token', accountId: 'acct-1', name: '仕事用' });
    t.ok('アカウントのトークン: 名前を出す', token.includes('仕事用'), token);
    t.ok('名前が添えられていなければ一覧の名前を使う', authFailureMessage({ mode: 'token', accountId: 'acct-1' }, { accountName: '私用' }).includes('私用'));
    const same = { fromRow: true, pristine: true, before: 'a@example.com', after: 'a@example.com' };
    t.ok('3 つがそろえば自動でもう一度送る', shouldAutoResend(same));
    t.ok('設定・ほかの窓からのログインでは自動で送らない', !shouldAutoResend({ ...same, fromRow: false }));
    t.ok('ツールの実行か返答が出た後の失敗は自動で送らない', !shouldAutoResend({ ...same, pristine: false }));
    t.ok('別のアカウントでログインし直したら自動で送らない', !shouldAutoResend({ ...same, after: 'b@example.com' }));
    t.ok('前のアカウントが分からなければ自動で送らない', !shouldAutoResend({ ...same, before: null }) && !shouldAutoResend({ ...same, after: undefined }));
  }

  // ---- 1c. claude auth login の取り消し（core/auth/claude-cli.mjs の cancel）
  {
    let loginChild = null;
    const auth = createClaudeAuth((args) => {
      const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
      child.kill = () => queueMicrotask(() => child.emit('close', null));
      if (args[1] === 'login') loginChild = child;
      else queueMicrotask(() => { child.stdout.write(JSON.stringify({ loggedIn: true, email: 'a@example.com' })); child.emit('close', 0); });
      return child;
    });
    t.ok('待っていなければ cancel は何もしない', (await auth.cancel()).cancelled === false);
    const login = auth.login({ emit() {} }).then(() => null, (e) => e);
    await new Promise((r) => setTimeout(r, 5));
    const res = await auth.cancel();
    const error = await login;
    t.ok('cancel で claude auth login の子を止め、login は CANCELLED で返る', res.cancelled === true && loginChild && error?.code === 'CANCELLED', `${error?.code} ${error?.message}`);
    t.ok('取り消した後は次のログインを始められる（待ちが残らない）', (await auth.status()).pending !== true);
  }

  // ---- 1d. Claude のアカウント（Pro・Max）の認可の URL（claude.com）も画面へ出す（CLI 2.1.303 の CLAUDE_AI_AUTHORIZE_URL）
  {
    let loginChild = null;
    const auth = createClaudeAuth((args) => {
      const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
      child.kill = () => queueMicrotask(() => child.emit('close', null));
      loginChild = child;
      return child;
    });
    const urls = [];
    const login = auth.login({ emit: (ev) => { if (ev.phase === 'url') urls.push(ev.url); } }).then(() => null, (e) => e);
    await new Promise((r) => setTimeout(r, 5));
    loginChild.stdout.write('Opening browser to sign in…\nIf the browser didn\'t open, visit: https://claude.com/cai/oauth/authorize?code=true&client_id=x&state=y\n');
    loginChild.stdout.write('https://example.com/not-a-login\n');
    await new Promise((r) => setTimeout(r, 5));
    t.ok('claude.com の認可の URL を拾い、ほかのホストは拾わない', urls.length === 1 && urls[0].startsWith('https://claude.com/cai/oauth/authorize'), JSON.stringify(urls));
    await auth.cancel();
    t.ok('やめたら CANCELLED で返る', (await login)?.code === 'CANCELLED');
  }

  // ---- 2. claude バックエンドの turnResult
  {
    const events = await runClaude([init(), authAssistant(), authResult()], THROWN);
    const [res] = resultOf(events);
    t.ok('最初の API 呼び出しで 401: error の turnResult に kind: auth と pristine: true', resultOf(events).length === 1 && res.outcome === 'error' && res.kind === 'auth' && res.pristine === true && res.error.includes('401'), JSON.stringify(resultOf(events)));
    t.ok('印（authFailed）は外へ流さない', !events.some((e) => e.type === 'authFailed'));
  }
  {
    const events = await runClaude([init(), toolUse('toolu_1'), toolResult('toolu_1'), authAssistant(), authResult()], THROWN);
    const [res] = resultOf(events);
    t.ok('ツールが動いた後の 401 は pristine: false', res?.kind === 'auth' && res.pristine === false, JSON.stringify(res));
  }
  {
    const events = await runClaude([init(), delta('途中まで'), authAssistant(), authResult()], THROWN);
    t.ok('本文が出た後の 401 も pristine: false', resultOf(events)[0]?.pristine === false);
  }
  {
    const events = await runClaude([init()], THROWN);
    const [res] = resultOf(events);
    t.ok('SDK の印が無くても、例外の文面で kind: auth にする', res?.kind === 'auth' && res.pristine === true, JSON.stringify(res));
  }
  {
    const events = await runClaude([init(), authAssistant(), authResult()], null);
    const [res] = resultOf(events);
    t.ok('例外にならずに終わっても（is_error の result だけ）、成功ではなく auth の失敗で出す', resultOf(events).length === 1 && res.outcome === 'error' && res.kind === 'auth' && res.error === MESSAGE, JSON.stringify(resultOf(events)));
  }
  {
    const events = await runClaude([init()], 'Claude Code process exited with code 1');
    const [res] = resultOf(events);
    t.ok('ほかの失敗には kind を付けない（今のまま）', res?.outcome === 'error' && !('kind' in res) && !('pristine' in res), JSON.stringify(res));
  }
  {
    // 専用フォルダのログインが切れたときの CLI: stderr にログイン切れの文を出して終了コード 1 で終わる（例外の文面は終了コードだけ）
    const stderr = 'Failed to authenticate: this login reached its time limit and cannot be renewed\n';
    const events = await runClaude([init()], 'Claude Code process exited with code 1', { stderr });
    const [res] = resultOf(events);
    t.ok('終了コード 1 でも、stderr にログイン切れの文があれば kind: auth と pristine: true を付ける',
      res?.outcome === 'error' && res.kind === 'auth' && res.pristine === true, JSON.stringify(resultOf(events)));
    t.ok('失敗の文は今までどおり終了コードの文で、生の stderr は出さない',
      res?.error === 'Claude Code process exited with code 1' && !String(res?.error ?? '').includes('time limit'), JSON.stringify(res));
  }
  {
    const events = await runClaude([init()], 'Claude Code process exited with code 1', { stderr: 'This login reached its time limit.\n' });
    const [res] = resultOf(events);
    t.ok('stderr が「This login reached its time limit.」だけでも kind: auth にする', res?.kind === 'auth' && res.pristine === true, JSON.stringify(res));
  }
  {
    const events = await runClaude([init()], 'Claude Code process exited with code 1', { stderr: 'some unrelated warning\n' });
    const [res] = resultOf(events);
    t.ok('stderr にログイン切れの文が無ければ kind を付けない', res?.outcome === 'error' && !('kind' in res), JSON.stringify(res));
  }

  // ---- 3. server（fake の台本 fail-auth）
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-claude-auth-expired-'));
  const cliDir = path.join(scratch, 'cli-config');
  await fs.mkdir(cliDir, { recursive: true });
  // 登録したアカウント（専用フォルダでログイン済み）
  const accountId = await seedClaudeAccount(path.join(scratch, 'data'), '仕事用');
  const server = await startServer({ env: { PLEIAD_BACKENDS: 'fake', CLAUDE_CONFIG_DIR: cliDir, ...await claudeAccountServerEnv(path.join(scratch, 'fake-cli')) },
    dataDir: path.join(scratch, 'data') });
  const c = await open({ port: server.port, token: server.token, autoAllow: true });
  const status = () => c.cmd('authStatus', { backend: 'fake' });
  const ends = new Map();
  const failure = async (sessionId, prompt) => {
    const r = await c.runTurn({ sessionId, prompt });
    ends.set(sessionId, r.events.find((e) => e.type === 'turnEnd' && e.sessionId === sessionId) ?? null);
    return r.events.find((e) => e.type === 'turnResult' && e.sessionId === sessionId);
  };
  const loaded = async (sessionId) => (await c.cmd('loadSession', { sessionId })).interrupted ?? null;
  try {
    const before = await status();
    t.ok('設定の行に CLI の在り処と版（cliInfo を持つバックエンド）', typeof before.cliPath === 'string' && before.cliPath.endsWith('fake.mjs') && before.cliVersion === '0.0.0-fake', JSON.stringify(before));
    t.ok('ホームの下の在り処は ~ で短くする', !ROOT.startsWith(os.homedir()) || before.cliPath.startsWith('~'), before.cliPath);
    await c.cmd('authLogin', { backend: 'fake' });
    t.ok('ログインした直後は期限切れではない', (await status()).loggedIn === true && !(await status()).expired);

    const { sessionId } = await c.cmd('newSession', { backend: 'fake', cwd: ROOT });
    const failed = await failure(sessionId, 'fail-auth');
    t.ok('401 の失敗に kind・pristine・backend・auth（mode: cli とメールアドレス）を添える', failed?.outcome === 'error' && failed.kind === 'auth' && failed.pristine === true
      && failed.backend === 'fake' && failed.auth?.mode === 'cli' && failed.auth.email === 'tester' && failed.error.includes('401'), JSON.stringify(failed));
    // Issue #232: ほかの失敗と分けて、会話に中断（reason: auth・何が切れたか）として残す。開き直しても出る
    const authEnd = ends.get(sessionId)?.interrupted;
    t.ok('ログイン切れのターンは中断（reason: auth）で終わり、エージェントと auth を添える', authEnd?.reason === 'auth' && authEnd.backend === 'fake'
      && authEnd.auth?.mode === 'cli' && authEnd.auth.email === 'tester' && Number.isFinite(authEnd.at), JSON.stringify(ends.get(sessionId)));
    const reopened = await loaded(sessionId);
    t.ok('開き直しても（loadSession）ログイン切れの中断が載る', reopened?.reason === 'auth' && reopened.backend === 'fake' && reopened.auth?.mode === 'cli', JSON.stringify(reopened));
    const expired = await status();
    t.ok('CLI はログイン済みのままでも、設定の行は期限切れ（expired）', expired.loggedIn === true && expired.expired === true, JSON.stringify(expired));
    const ok = await c.runTurn({ sessionId, prompt: 'echo:ok' });
    t.ok('次の CLI のログインのターンが通ると期限切れの印は消える', ok.outcome === 'ok' && !(await status()).expired);
    t.ok('次のターンが通ると中断の印も消える', (await loaded(sessionId)) === null);

    const midway = await failure(sessionId, 'fail-auth tool');
    t.ok('ツールが動いた後の失敗は pristine: false', midway?.kind === 'auth' && midway.pristine === false, JSON.stringify(midway));
    t.ok('ふたたび期限切れ', (await status()).expired === true);
    const relogin = await c.cmd('authLogin', { backend: 'fake' });
    t.ok('ログインし直すと期限切れの印は消える（応答にも出さない）', relogin.loggedIn === true && !relogin.expired && !(await status()).expired, JSON.stringify(relogin));

    const plain = await failure(sessionId, 'fail');
    t.ok('ほかの失敗には auth を添えず、期限切れにもしない', plain?.outcome === 'error' && !plain.kind && !plain.auth && !(await status()).expired, JSON.stringify(plain));
    t.ok('ほかの失敗は中断にしない（今のまま）', ends.get(sessionId)?.interrupted == null && (await loaded(sessionId)) === null, JSON.stringify(ends.get(sessionId)));

    // Pleiad の Claude のアカウント（専用フォルダのログイン）を使う会話
    const { sessionId: tokenSession } = await c.cmd('newSession', { backend: 'fake', cwd: ROOT });
    await c.cmd('setTurnSettings', { sessionId: tokenSession, account: accountId });
    const tokenFailed = await failure(tokenSession, 'fail-auth');
    t.ok('アカウントの会話は auth: { mode: connectorsLogin, accountId, name }', tokenFailed?.kind === 'auth' && tokenFailed.auth?.mode === 'connectorsLogin'
      && tokenFailed.auth.accountId === accountId && tokenFailed.auth.name === '仕事用' && !('email' in tokenFailed.auth), JSON.stringify(tokenFailed));
    t.ok('アカウントのログイン切れは CLI のログインの期限切れにしない', !(await status()).expired);
    const tokenStop = await loaded(tokenSession);
    t.ok('アカウントの会話の中断には、アカウントの id と名前を残す', tokenStop?.reason === 'auth' && tokenStop.auth?.mode === 'connectorsLogin'
      && tokenStop.auth.accountId === accountId && tokenStop.auth.name === '仕事用', JSON.stringify(tokenStop));

    // ログインをやめる（設定のカード・初回の案内・会話の失敗の行の［やめる］）。待っていなければ何もしない
    const idle = await c.cmd('authCancel', { backend: 'fake' });
    t.ok('待っているログインが無ければ authCancel は何もしない', idle.supported === true && idle.cancelled === false, JSON.stringify(idle));
    await c.cmd('authLogout', { backend: 'fake' });
    t.ok('ログアウトしたら期限切れは出さない', (await status()).loggedIn === false && !(await status()).expired);
  } finally {
    c.close?.();
    await server.stop();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }

  // #122: アカウントを持たないエージェントが依頼元の id を継いだ会話
  {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-auth-inherited-'));
    const env = { PLEIAD_BACKENDS: 'fake', FAKE_ACCOUNTS: 'off' };
    let srv = await startServer({ env, dataDir: dir });
    let w = await open({ port: srv.port, token: srv.token, autoAllow: true });
    try {
      const { sessionId } = await w.cmd('newSession', { backend: 'fake', cwd: ROOT });
      await w.runTurn({ sessionId, prompt: 'echo:seed' });
      w.close(); await srv.stop();
      const sessions = readSessions(dir);
      sessions[sessionId].claudeAccount = 'acct-parent';
      writeSessions(dir, sessions);
      srv = await startServer({ env, dataDir: dir });
      w = await open({ port: srv.port, token: srv.token, autoAllow: true });
      await w.cmd('authLogin', { backend: 'fake' });
      const failed = await w.runTurn({ sessionId, prompt: 'fail-auth' });
      const auth = failed.events.find(e => e.type === 'turnResult' && e.sessionId === sessionId)?.auth;
      t.ok('継いだ id は無視し CLI の期限切れとして知らせる', auth?.mode === 'cli' && auth.email === 'tester' && !auth.accountId, JSON.stringify(auth));
      t.ok('継いだ id があっても期限切れの印を付ける', (await w.cmd('authStatus', { backend: 'fake' })).expired === true);
      await w.runTurn({ sessionId, prompt: 'echo:ok' });
      t.ok('継いだ id があっても成功で期限切れを解く', !(await w.cmd('authStatus', { backend: 'fake' })).expired);
    } finally {
      w.close(); await srv.stop();
      await fs.rm(dir, { recursive: true, force: true });
    }
  }

  // ---- 4. 待っているログインをやめる（fake のログインを遅らせる）。ほかの窓は cancelled のイベントで待ちを畳む
  {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-claude-auth-cancel-'));
    const slow = await startServer({ env: { PLEIAD_BACKENDS: 'fake', PLEIAD_FAKE_LOGIN_MS: '20000' }, dataDir: dir });
    const w = await open({ port: slow.port, token: slow.token, autoAllow: true });
    const other = await open({ port: slow.port, token: slow.token, autoAllow: true });
    try {
      const login = w.cmd('authLogin', { backend: 'fake' }).then(() => null, (e) => e);
      let pending = false;
      for (let i = 0; i < 100 && !pending; i++) { pending = (await w.cmd('authStatus', { backend: 'fake' })).pending === true; if (!pending) await new Promise((r) => setTimeout(r, 20)); }
      t.ok('ログインを待っている間は pending', pending);
      const cancelled = await w.cmd('authCancel', { backend: 'fake' });
      const error = await login;
      t.ok('authCancel で待っているログインが CANCELLED の失敗で返る', cancelled.cancelled === true && error?.code === 'CANCELLED', `${JSON.stringify(cancelled)} ${error?.code} ${error?.message}`);
      t.ok('取り消した後はログインしていない', (await w.cmd('authStatus', { backend: 'fake' })).loggedIn === false);
      const ev = await other.waitFor((e) => e.type === 'auth' && e.phase === 'cancelled', { ms: 5000 }).catch(() => null);
      t.ok('ほかの窓には cancelled のイベントが届き、失敗のイベントは届かない', ev?.backend === 'fake' && !other.events.some((e) => e.type === 'auth' && e.phase === 'error'), JSON.stringify(other.events.filter((e) => e.type === 'auth')));
    } finally {
      w.close?.();
      other.close?.();
      await slow.stop();
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  // ---- 5. 時間切れ・失敗は、どの窓にも error のイベントで届く（時間切れは code: TIMEOUT。カードの中に一文を出す）
  for (const [fail, code] of [['timeout', 'TIMEOUT'], ['fake: boom', undefined]]) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-claude-auth-fail-'));
    const srv = await startServer({ env: { PLEIAD_BACKENDS: 'fake', PLEIAD_FAKE_LOGIN_FAIL: fail }, dataDir: dir });
    const w = await open({ port: srv.port, token: srv.token, autoAllow: true });
    const other = await open({ port: srv.port, token: srv.token, autoAllow: true });
    try {
      const error = await w.cmd('authLogin', { backend: 'fake' }).then(() => null, (e) => e);
      const ev = await other.waitFor((e) => e.type === 'auth' && e.phase === 'error', { ms: 5000 }).catch(() => null);
      t.ok(`${fail}: 応答は失敗で返り、ほかの窓に error のイベントが 1 つだけ届く`, error && ev?.code === code
        && other.events.filter((e) => e.type === 'auth' && e.phase === 'error').length === 1, `${error?.code} ${JSON.stringify(ev)}`);
    } finally {
      w.close?.();
      other.close?.();
      await srv.stop();
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  // ---- 6. サーバー通し: 登録したアカウントのログイン切れ（CLI は stderr に文を出して終了コード 1）。
  // server が turn.authFailure を立て、bot は次の候補へ切り替えて続ける（PR #1428 の経路）
  {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-claude-auth-stderr-'));
    const dataDir = path.join(dir, 'data');
    const cliDir = path.join(dir, 'cli-config');
    await fs.mkdir(cliDir, { recursive: true });
    const expiredId = await seedClaudeAccount(dataDir, '切れた private', { access: 'fake-access-expired' });
    const workId = await seedClaudeAccount(dataDir, '仕事用', { access: 'fake-access-work' });
    const models = [{ value: 'default', displayName: 'Default' }, { value: 'opus', displayName: 'Opus' }, { value: 'sonnet', displayName: 'Sonnet' }];
    const modelsFile = path.join(dir, 'models.json');
    await fs.writeFile(modelsFile, JSON.stringify({ login: models, default: models,
      tokens: { 'cred:fake-access-expired': models, 'cred:fake-access-work': models },
      labels: { 'cred:fake-access-expired': 'expired', 'cred:fake-access-work': 'work' } }));
    const fake = await installFakeClaude(path.join(dir, 'cli'));
    const srv = await startServer({ dataDir, env: { ...fake.env, PLEIAD_BACKENDS: 'claude', CLAUDE_CONFIG_DIR: cliDir,
      FAKE_CLAUDE_VERSION: VERIFIED_VERSIONS[0].cli, PLEIAD_FAKE_OWN_DIR_LOGIN: 'file',
      FAKE_CLAUDE_AUTH_EXPIRED: expiredId, FAKE_CLAUDE_MODELS_FILE: modelsFile } });
    const w = await open({ port: srv.port, token: srv.token, autoAllow: true });
    const call = (op, args) => w.cmd('invoke', { op, args });
    const wait = async (check, ms = 30_000) => {
      const end = Date.now() + ms; let last;
      while (Date.now() < end) { last = await check(); if (last) return last; await sleep(50); }
      throw new Error('timed out: ' + JSON.stringify(last ?? null)?.slice(0, 500));
    };
    try {
      await call('settings.set', { key: 'botEnabled', value: true });
      const bot = await call('bots.create', { name: 'Owl', backend: 'claude' });
      const view = await call('bots.routing', { botId: bot.id });
      const first = `claude@${expiredId}:opus`;
      const second = `claude@${workId}:sonnet`;
      const settings = { levels: [{ id: 'level_1', name: '' }], tiers: { level_1: [first, second] }, efforts: { level_1: {} } };
      await call('bots.setRouting', { botId: bot.id, settings, version: view.version });
      const root = await call('channels.post', { channelId: bot.dmChannelId, text: 'hello' });
      const done = await wait(async () => {
        const { posts, threads } = await call('channels.read', { channelId: bot.dmChannelId, threadId: root.id });
        const notice = posts.find(p => p.author?.kind === 'system' && p.notice?.reason === 'login_expired');
        const reply = posts.find(p => p.author?.kind === 'bot' && p.state === 'done');
        const sessionId = threads[0]?.sessions?.[bot.id];
        return notice && reply && sessionId ? { notice, reply, sessionId } : null;
      });
      t.ok('CLI が stderr にログイン切れの文を出して終了コード 1 で終わったら、bot は次の接続先に切り替えて続ける（切り替えの知らせ）',
        done.notice.notice.kind === 'limitSwitched' && done.notice.notice.from?.account === expiredId && done.notice.notice.to?.account === workId,
        JSON.stringify(done.notice));
      const rows = await w.cmd('listSessions');
      const row = rows.find(r => r.id === done.sessionId);
      t.ok('bot の会話は次の候補（仕事用のアカウント）で作られて応答する', row?.claudeAccount === workId, JSON.stringify({ account: row?.claudeAccount, dm: done.sessionId }));
      t.ok('ログインが切れたアカウントには期限切れの印が付く（次から選ばない）',
        await fs.readFile(path.join(dataDir, 'claude-usage', expiredId, 'pleiad-usage-expired.json'), 'utf8').then(() => true, () => false));
    } finally {
      w.close(); await srv.stop(); await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
