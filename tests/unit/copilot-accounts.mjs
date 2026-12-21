// Copilot CLI の会話アカウント: アカウントごとの COPILOT_HOME（storeTokenPlaintext で config.json にトークンを置く）・
// copilot login --device-code の案内と完了・ログインの台帳への返し・置き場の復元と安全の検査・環境変数のトークンの除外・子エージェントの読み出し。
// 実物の CLI は起こさず、tests/lib/fake-copilot.mjs を使う（login の出力の形は 1.0.129 の実測）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCopilotBackend } from '../../core/backends/copilot.mjs';
import { parseCopilotConfig, credentialOf } from '../../core/backends/copilot-accounts.mjs';

export const name = 'copilot-accounts';
export const title = 'Copilot CLI の会話アカウント: 置き場ごとの COPILOT_HOME・device code のログイン・台帳への返し・復元・トークンの環境変数の除外';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export default async function (t) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-copilot-accounts-'));
  const fake = path.join(ROOT, 'tests', 'lib', 'fake-copilot.mjs');
  const dataDir = path.join(scratch, 'data'), defaultHome = path.join(scratch, 'default-home'), cwd = path.join(scratch, 'project');
  fs.mkdirSync(cwd, { recursive: true }); fs.mkdirSync(defaultHome, { recursive: true });
  const saved = {};
  const setEnv = (key, value) => { if (!(key in saved)) saved[key] = process.env[key]; if (value === undefined) delete process.env[key]; else process.env[key] = value; };
  const accountOf = (n, extra = {}) => {
    const id = `acct-${String(n).padStart(12, '0')}`;
    const dir = path.join(dataDir, 'accounts', 'copilot', id);
    fs.mkdirSync(dir, { recursive: true });   // 台帳（agent-accounts.mjs）が登録のときに作る置き場
    return { id, name: `Work ${n}`, dir, credential: null, ...extra };
  };
  try {
    setEnv('COPILOT_HOME', defaultHome);
    setEnv('PLEIAD_COPILOT_INTERNAL_HOME', path.join(scratch, 'internal'));
    for (const key of ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN']) setEnv(key, undefined);
    const backend = createCopilotBackend({ command: () => [process.execPath, fake], dataDir, cancelGraceMs: 200 });
    const a1 = accountOf(1);

    t.ok('印: accounts は agent（アカウントの口を全部持つ）', backend.capabilities.accounts === 'agent'
      && ['forAccount', 'accountStatus', 'accountLogin', 'accountRemove'].every(m => typeof backend[m] === 'function'));

    // 1. ログイン前: 置き場はできるが、ログインが無いので会話には使えない
    let noLogin = null;
    try { await backend.forAccount(a1); } catch (e) { noLogin = e; }
    t.ok('ログインが無いアカウントは forAccount で no-login として断る', noLogin?.reason === 'no-login', String(noLogin?.message));
    const before = await backend.accountStatus({ account: a1 });
    t.ok('ログイン前の accountStatus は hasCredential: false', before.hasCredential === false && before.label === undefined, JSON.stringify(before));

    // 2. device code のログイン: 案内（URL とコード）を出し、承認されたら config.json のログインを返す
    const events = [];
    const login = await backend.accountLogin({ account: a1, emit: e => events.push(e), signal: new AbortController().signal });
    const urlEvent = events.find(e => e.type === 'auth' && e.phase === 'url');
    t.ok('案内に URL とコードを載せる（1 回だけ）', urlEvent?.url === 'https://github.com/login/device' && /ABCD-1234/.test(urlEvent.message ?? '') && events.filter(e => e.phase === 'url').length === 1, JSON.stringify(events));
    t.ok('完了で done を出し、台帳へ返すのは config.json のログイン 3 項目（authTokens・loggedInUsers・lastLoggedInUser）',
      events.some(e => e.phase === 'done') && login.label === a1.name
      && login.credential?.config?.authTokens?.['https://github.com:fixture-user']?.token === 'fixture-token-fixture-user'
      && login.credential.config.lastLoggedInUser.login === 'fixture-user' && Object.keys(login.credential.config).sort().join() === 'authTokens,lastLoggedInUser,loggedInUsers',
      JSON.stringify(Object.keys(login.credential?.config ?? {})));
    t.ok('置き場には settings.json の storeTokenPlaintext（鍵束でなく config.json にトークンを置く）と config.json ができ、本人の ~/.copilot には何も書かない',
      JSON.parse(fs.readFileSync(path.join(a1.dir, 'settings.json'), 'utf8')).storeTokenPlaintext === true && fs.existsSync(path.join(a1.dir, 'config.json'))
      && fs.readdirSync(defaultHome).length === 0, fs.readdirSync(defaultHome).join());
    const after = await backend.accountStatus({ account: a1 });
    t.ok('ログイン後の accountStatus は hasCredential: true とアカウント名', after.hasCredential === true && after.label === a1.name, JSON.stringify(after));

    // 3. 会話: そのアカウントの COPILOT_HOME で動き、環境変数のトークンは渡さない（config.json より先に使われてしまうため）
    setEnv('GH_TOKEN', 'must-not-reach-the-account');
    const account = { ...a1, credential: login.credential };
    const scoped = await backend.forAccount(account);
    const replies = [];
    await scoped.runTurn({ prompt: '[env]', cwd, mode: 'ask', emit: e => { if (e.type === 'text.delta') replies.push(e.text); } });
    const delivery = JSON.parse(replies.join(''));
    t.ok('アカウントの会話は、そのアカウントの COPILOT_HOME で CLI を起こし、GH_TOKEN などの環境変数は渡さない',
      path.resolve(delivery.copilotHome) === path.resolve(a1.dir) && delivery.tokenEnv.length === 0, JSON.stringify({ home: delivery.copilotHome, tokenEnv: delivery.tokenEnv }));
    const defaultReplies = [];
    await backend.runTurn({ prompt: '[env]', cwd, mode: 'ask', emit: e => { if (e.type === 'text.delta') defaultReplies.push(e.text); } });
    const defaultDelivery = JSON.parse(defaultReplies.join(''));
    t.ok('アカウントを選ばない会話は今までどおり本人の COPILOT_HOME と環境変数のトークンを使う', path.resolve(defaultDelivery.copilotHome) === path.resolve(defaultHome) && defaultDelivery.tokenEnv.includes('GH_TOKEN'), JSON.stringify(defaultDelivery));
    setEnv('GH_TOKEN', undefined);

    // 4. 子エージェントは、そのアカウントの置き場の events.jsonl から読む（本人の ~/.copilot は見ない）
    const subReplies = [];
    const sub = await scoped.runTurn({ prompt: '[subagent]', cwd, mode: 'ask', emit: e => { if (e.type === 'text.delta') subReplies.push(e.text); } });
    t.ok('アカウントの会話の子は、アカウントの置き場から一覧・発言・起点・状態を読める',
      JSON.stringify(await scoped.listSubagents(sub.sessionId)) === '["fixture-child"]'
      && (await scoped.getSubagentMessages(sub.sessionId, 'fixture-child'))[0]?.text === 'child says hi'
      && await scoped.getSubagentOrigin(sub.sessionId, 'fixture-child') === 'fixture-task'
      && (await scoped.getSubagentState(sub.sessionId, 'fixture-child'))?.status === 'completed');
    t.ok('本人のアカウントのバックエンドは、同じ会話 id の子を本人の置き場には見つけない', (await backend.listSubagents(sub.sessionId)).length === 0);

    // 5. 置き場が消えても、台帳の資格情報から config.json を書き戻す
    fs.rmSync(path.join(a1.dir, 'config.json'));
    const restored = await backend.accountStatus({ account });
    t.ok('config.json が無くなっても、台帳の資格情報から書き戻してログイン済みとして読める', restored.hasCredential === true && fs.existsSync(path.join(a1.dir, 'config.json')), JSON.stringify(restored));
    t.ok('書き戻した config.json は credentialOf で同じ中身になる',
      JSON.stringify(credentialOf(parseCopilotConfig(fs.readFileSync(path.join(a1.dir, 'config.json'), 'utf8')))) === JSON.stringify(login.credential));

    // 6. 別アカウントは別の置き場とログイン
    setEnv('FAKE_COPILOT_LOGIN_USER', 'second-user');
    const a2 = accountOf(2);
    const second = await backend.accountLogin({ account: a2, emit: () => {}, signal: new AbortController().signal });
    setEnv('FAKE_COPILOT_LOGIN_USER', undefined);
    t.ok('別のアカウントは別の置き場に別のログインを持つ',
      second.credential.config.lastLoggedInUser.login === 'second-user' && a1.dir !== a2.dir
      && !JSON.stringify(parseCopilotConfig(fs.readFileSync(path.join(a1.dir, 'config.json'), 'utf8'))).includes('second-user'));

    // 6b. 使用枠: 本人のログインの行と、追加したアカウントごとの行（そのアカウントの置き場のトークンで読む）
    const realFetch = globalThis.fetch, asked = [];
    globalThis.fetch = async (url, init) => {
      const token = String(init?.headers?.authorization ?? '').replace(/^token /, '');
      asked.push(token);
      const remaining = token === 'own-token' ? 90 : token === 'fixture-token-second-user' ? 30 : 60;
      return new Response(JSON.stringify({ copilot_plan: 'individual', quota_snapshots: { chat: { entitlement: 100, remaining, percent_remaining: remaining, unlimited: false, has_quota: true } } }), { status: 200 });
    };
    try {
      setEnv('GH_TOKEN', 'own-token');
      const lost = accountOf(11, { credential: null });   // 置き場にも台帳にもログインが無い
      const rows = [
        { id: account.id, name: a1.name, ready: true, dir: a1.dir, credential: login.credential },
        { id: a2.id, name: a2.name, ready: true, dir: a2.dir, credential: second.credential },
        { id: lost.id, name: lost.name, ready: true, dir: lost.dir, credential: null },
        { id: 'acct-000000000012', name: 'Pending', ready: false, dir: null, credential: null },
      ];
      const quota = await backend.usage({ accounts: rows, skip: [] });
      const used = row => row.windows?.[0]?.usedPercent;
      t.ok('本人のログインの行は今までどおり環境変数のトークンで読む（アカウントの行とは別）', used(quota) === 10 && quota.accounts[0].accountId === null);
      t.ok('追加したアカウントは、そのアカウントの置き場のトークンで読み、アカウントごとの行（accountId・名前つき）で出す',
        used(quota.accounts[1]) === 40 && quota.accounts[1].accountId === account.id && quota.accounts[1].label === a1.name
        && used(quota.accounts[2]) === 70 && quota.accounts[2].accountId === a2.id, JSON.stringify(quota.accounts.map(r => [r.accountId, used(r)])));
      t.ok('ログインの無いアカウントは、本人や別のアカウントの枠で埋めずに「読めない」行（no-login・ready: false・理由つき）にする',
        quota.accounts.slice(3).every(r => r.reason === 'no-login' && r.ready === false && r.windows.length === 0 && typeof r.message === 'string' && r.message) && quota.accounts.length === 5);
      t.ok('読んだのは本人 1 回・アカウントごとに自分のトークン 1 回だけで、トークンの値は返り値に出ない',
        JSON.stringify(asked.sort()) === JSON.stringify(['fixture-token-fixture-user', 'fixture-token-second-user', 'own-token'])
        && !/fixture-token|own-token/.test(JSON.stringify(quota)), JSON.stringify(asked.length));
      // アカウントを 1 つだけ指す形（account）と、追加のアカウントの会話のバックエンド自身の usage()
      asked.length = 0;
      const { chmod, readFile } = fs.promises;
      let single, protections = 0, reads = 0;
      try {
        fs.promises.chmod = async (file, ...args) => {
          if (file === a2.dir) protections++;
          return chmod(file, ...args);
        };
        fs.promises.readFile = async (file, ...args) => {
          if (file === path.join(a2.dir, 'config.json')) reads++;
          return readFile(file, ...args);
        };
        single = await backend.usage({ account: rows[1] });
      } finally { Object.assign(fs.promises, { chmod, readFile }); }
      t.ok('ログイン済みなら置き場を保護し直さず設定を1回だけ読む', protections === 0 && reads === 1, JSON.stringify({ protections, reads }));
      const viaScope = await (await backend.forAccount(account)).usage();
      t.ok('account だけを渡すとそのアカウントの枠だけ、アカウントの会話のバックエンドは自分の置き場のトークンで読む',
        used(single) === 70 && used(viaScope) === 40 && !('accounts' in single) && asked.length === 2 && !asked.includes('own-token'), JSON.stringify(asked.length));
      fs.rmSync(path.join(a2.dir, 'config.json'));
      t.ok('設定が消えた場合は台帳から復元して使用枠を読む', used(await backend.usage({ account: rows[1] })) === 70 && fs.existsSync(path.join(a2.dir, 'config.json')));
    } finally { globalThis.fetch = realFetch; setEnv('GH_TOKEN', undefined); }

    // 6c. 置き場が無い登録済みアカウントで、設定の一覧（accountStatus）と会話の準備（forAccount）が同時に来ても、両方成功する
    const racing = accountOf(13, { credential: login.credential });
    const results = await Promise.allSettled([backend.accountStatus({ account: racing }), backend.forAccount(racing), backend.accountStatus({ account: racing }), backend.forAccount(racing)]);
    t.ok('config.json・settings.json の初期化と復元が同時に走っても、どれも EEXIST で止まらず、ログインが書き戻される',
      results.every(r => r.status === 'fulfilled') && fs.existsSync(path.join(racing.dir, 'config.json')) && fs.existsSync(path.join(racing.dir, 'settings.json')),
      results.filter(r => r.status === 'rejected').map(r => String(r.reason?.message)).join('; '));

    // 7. 失敗・中断・鍵束に書かれて config.json にログインが残らなかった場合
    setEnv('FAKE_COPILOT_LOGIN_FAIL', '1');
    let failed = null;
    try { await backend.accountLogin({ account: accountOf(3), emit: () => {}, signal: new AbortController().signal }); } catch (e) { failed = e; }
    setEnv('FAKE_COPILOT_LOGIN_FAIL', undefined);
    t.ok('login が失敗で終わったら、ログインを完了できなかったと断る', failed instanceof Error && /ログインを完了できません|sign|login/i.test(failed.message), String(failed?.message));
    setEnv('FAKE_COPILOT_LOGIN_MS', '60000');
    const stop = new AbortController();
    const slowEvents = [];
    const slow = backend.accountLogin({ account: accountOf(4), emit: e => slowEvents.push(e), signal: stop.signal }).catch(e => e);
    for (let i = 0; i < 100 && !slowEvents.some(e => e.phase === 'url'); i++) await new Promise(resolve => setTimeout(resolve, 50));
    stop.abort();
    const aborted = await slow;
    setEnv('FAKE_COPILOT_LOGIN_MS', undefined);
    t.ok('承認を待つ間に中断すると、案内を出した後で子を止めて中断として返る', slowEvents.some(e => e.phase === 'url') && aborted instanceof Error && aborted.aborted === true, String(aborted?.message));
    const a5 = accountOf(5);
    fs.mkdirSync(a5.dir, { recursive: true });
    await backend.accountStatus({ account: a5 });
    fs.writeFileSync(path.join(a5.dir, 'settings.json'), '{}');
    let noToken = null;
    try { await backend.accountLogin({ account: a5, emit: () => {}, signal: new AbortController().signal }); } catch (e) { noToken = e; }
    t.ok('トークンが config.json に残らなかった（鍵束に書かれた）ログインは、成功にしない', noToken instanceof Error && /認証情報を確認できません|credential/i.test(noToken.message), String(noToken?.message));

    // 8. 置き場の安全: 台帳の外・本人のホームと重なる・壊れた設定は使わない
    for (const [label, bad] of [
      ['台帳の外の置き場', { ...accountOf(6), dir: path.join(scratch, 'elsewhere') }],
      ['id と合わない置き場', { ...accountOf(7), dir: path.join(dataDir, 'accounts', 'copilot', 'acct-aaaaaaaaaaaa') }],
      ['相対パスの置き場', { ...accountOf(8), dir: 'relative/dir' }],
    ]) {
      let err = null;
      try { await backend.accountStatus({ account: bad }); } catch (e) { err = e; }
      t.ok(`${label}は使わない`, err instanceof Error, String(err?.message));
    }
    const broken = accountOf(9);
    fs.mkdirSync(broken.dir, { recursive: true });
    fs.writeFileSync(path.join(broken.dir, 'config.json'), '{not json');
    const unavailable = await backend.usage({ account: broken });
    t.ok('設定が壊れていても別の枠を返さず、取得失敗の理由を返す', unavailable.reason === 'error' && unavailable.message && unavailable.windows.length === 0);
    let unreadable = null;
    try { await backend.accountStatus({ account: broken }); } catch (e) { unreadable = e; }
    t.ok('config.json が壊れているアカウントは、読めないと断る（空のログインにしない）', unreadable instanceof Error, String(unreadable?.message));
    t.ok('トークンの無い config.json は資格情報にならない', credentialOf({ authTokens: {} }) === null && credentialOf({ authTokens: { x: { token: '' } } }) === null && credentialOf({}) === null);

    // 9. 外す: 使っていなければ外せる
    const kept = await backend.forAccount(account);
    t.ok('同じ置き場の forAccount は同じバックエンドを返す', await backend.forAccount(account) === kept);
    await backend.accountRemove({ account: a1 });
    t.ok('使っていないアカウントは accountRemove で外せ、控えていたバックエンドを捨てる（次の forAccount は作り直す）', await backend.forAccount(account) !== kept);
    await backend.shutdown();
  } finally {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
