// Copilot CLI の認証: ログインの確認（使い捨ての COPILOT_HOME で ACP の session/new が通るか）・ログアウト・版。
// 実物の CLI は起こさず、tests/lib/fake-copilot.mjs を使う。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const name = 'copilot-auth';
export const title = 'Copilot CLI の認証: ログイン状態の確認・ログアウト（管理外のログインの案内）・版';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export default async function (t) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-copilot-auth-'));
  const fake = path.join(ROOT, 'tests', 'lib', 'fake-copilot.mjs');
  const saved = {};
  const setEnv = (key, value) => { if (!(key in saved)) saved[key] = process.env[key]; if (value === undefined) delete process.env[key]; else process.env[key] = value; };
  try {
    setEnv('PLEIAD_COPILOT_BIN', `"${process.execPath}" "${fake}"`);
    setEnv('COPILOT_HOME', path.join(scratch, 'copilot-home'));
    setEnv('PLEIAD_COPILOT_INTERNAL_HOME', path.join(scratch, 'copilot-internal'));
    for (const key of ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN']) setEnv(key, undefined);
    const { backend } = await import('../../core/backends/copilot.mjs');

    const info = await backend.cliInfo();
    t.ok('cliInfo は CLI の場所と版を返す', info?.version === '1.0.129' && info.path.includes('fake-copilot.mjs'), JSON.stringify(info));

    const signedIn = await backend.auth.status();
    t.ok('ログインしていれば loggedIn: true', signedIn.loggedIn === true && typeof signedIn.account === 'string' && signedIn.account.length > 0, JSON.stringify(signedIn));

    process.env.FAKE_COPILOT_AUTH = '0';
    const signedOut = await backend.auth.status();
    t.ok('ログインしていなければ loggedIn: false と端末の案内（copilot login）', signedOut.loggedIn === false && signedOut.unconfirmed !== true && /copilot login/.test(signedOut.detail ?? ''), JSON.stringify(signedOut));

    // 環境変数のトークンがあっても、変数の有無ではなく session/new が通るかで見る（拒否されたトークンをログイン済みにしない）
    setEnv('COPILOT_GITHUB_TOKEN', 'rejected-token');
    const rejected = await backend.auth.status();
    t.ok('環境変数のトークンが拒否されていれば未ログイン（ログイン済みにしない）', rejected.loggedIn === false && rejected.unconfirmed !== true, JSON.stringify(rejected));
    const cancel = new AbortController();
    const rejectedLogin = [];
    const loginRun = backend.auth.login({ emit: e => rejectedLogin.push(e), signal: cancel.signal }).catch(e => e);
    for (let i = 0; i < 100 && !rejectedLogin.some(e => e.phase === 'url'); i++) await new Promise(resolve => setTimeout(resolve, 50));
    cancel.abort();
    await loginRun;
    t.ok('拒否されたトークンでは login は「すでにログイン済み」で終わらず、端末で login するコマンドを案内する',
      rejectedLogin.some(e => e.type === 'auth' && e.phase === 'url' && /\slogin$/.test(e.url ?? '')) && !rejectedLogin.some(e => e.phase === 'done'),
      JSON.stringify(rejectedLogin));
    setEnv('COPILOT_GITHUB_TOKEN', undefined);
    delete process.env.FAKE_COPILOT_AUTH;

    const emitted = [];
    await backend.auth.login({ emit: e => emitted.push(e), signal: new AbortController().signal });
    t.ok('すでにログインしていれば、login は案内を待たずに done を出す', emitted.some(e => e.type === 'auth' && e.phase === 'done'), JSON.stringify(emitted));

    process.env.FAKE_COPILOT_LOGOUT_EXTERNAL = '1';
    let external = null;
    try { await backend.auth.logout(); } catch (e) { external = e.message; }
    t.ok('Copilot の管理外のログイン（gh CLI・環境変数）は外せず、その案内を返す', typeof external === 'string' && /gh CLI|Copilot CLI/.test(external), String(external));
    delete process.env.FAKE_COPILOT_LOGOUT_EXTERNAL;

    let ok = true;
    try { await backend.auth.logout(); } catch { ok = false; }
    t.ok('Copilot が管理するログインは logout で外せる', ok);
  } finally {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
