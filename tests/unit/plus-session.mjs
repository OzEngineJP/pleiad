// Pleiad Plus のセッション（core/plus/）。偽の Plus（tests/lib/fake-plus.mjs）だけと話す。本物の api には送らない。
// 「ブラウザー」は openExternal が受けたログインの URL を fetch して 302 の行き先（ループバックの戻り先）を叩くことで代わりにする。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createPlusConfig, parseAuthConfig } from '../../core/plus/config.mjs';
import { createPlusSession, PlusError } from '../../core/plus/session.mjs';
import { createPlusProfile } from '../../core/plus/profile.mjs';
import { createSecretStore, plainCipher } from '../../core/secret-store.mjs';
import { fakeClock } from '../lib/fake-clock.mjs';
import { startFakePlus } from '../lib/fake-plus.mjs';

export const name = 'plus-session';
export const title = 'Plus のセッション: ログインの往復・失敗・取り直し・保管・状態・写し・401 のやり直し';

const tick = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };

/** p が ms（実時間）以内に終わらなければ 'pending'。偽の時計は進めない（眠りに待たされているかを見る） */
function soon(p, ms = 3000) {
  let timer;
  return Promise.race([
    Promise.resolve(p).finally(() => clearTimeout(timer)),
    new Promise(resolve => { timer = setTimeout(() => resolve('pending'), ms); }),
  ]);
}

async function setup({ env = {}, loginTtlMs = 10 * 60_000, dataDir, appVersion = '0.32.0', optIn, fetchFn = fetch } = {}) {
  const plus = await startFakePlus();
  const dir = dataDir ?? await fs.mkdtemp(path.join(os.tmpdir(), 'ply-plus-'));
  const secrets = createSecretStore({ file: path.join(dir, 'plus-secrets.json'), cipher: plainCipher });
  const clock = fakeClock(Date.now());
  const opened = [];
  const config = createPlusConfig({ env: { PLEIAD_PLUS_API: plus.url, ...env }, dataDir: dir, appVersion, now: clock.now, optIn });
  const logs = [];
  const session = createPlusSession({ config, secrets, log: line => logs.push(line), openExternal: u => opened.push(u), now: clock.now, timers: clock, loginTtlMs, fetchFn, appVersion });
  const events = [];
  session.onChange(ev => events.push(ev));
  return { plus, dir, config, secrets, clock, opened, session, events, logs };
}

/** 外のブラウザーの代わり: ログインのページを開き、302 の戻り先（ループバック）を叩く */
async function browse(opened, { state } = {}) {
  const url = new URL(opened.at(-1));
  if (state !== undefined) url.searchParams.set('state', state);
  const r = await fetch(url, { redirect: 'manual' });
  const location = r.headers.get('location');
  await r.body?.cancel().catch(() => {});
  if (!location) throw new Error(`login page did not redirect: ${r.status}`);
  const back = await fetch(location);
  return { status: back.status, text: await back.text(), location };
}

async function signedInSession(opts) {
  const ctx = await setup(opts);
  await ctx.session.init();
  ctx.plus.state.nextLogin = { uid: 'user-1', email: 'user@example.com' };
  await ctx.session.login();
  await browse(ctx.opened);
  await tick();
  return ctx;
}

export default async function (t) {
  {
    const { plus, session, opened } = await setup();
    plus.route('GET', '/v1/account', (req, res) => {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'account_disabled', message: 'stopped' } }));
    });
    await session.init();
    plus.state.nextLogin = { uid: 'user-1' };
    await session.login();
    await browse(opened);
    const status = await session.status({ refresh: true });
    t.ok('初回のアカウント取得が停止で拒否されても停止を伝える', status.account?.status === 'disabled');
    await plus.close();
  }
  {
    const { plus, secrets, opened, session, events, logs } = await setup();
    const get = secrets.get, set = secrets.set;
    secrets.get = async () => { throw Object.assign(new Error('private detail'), { code: 'SECRET_UNDECRYPTABLE' }); };
    const initial = await session.init();
    t.ok('復号できなければ理由を付けて未ログインで起動する', !initial.signedIn && initial.error?.code === 'undecryptable'
      && logs.length === 1 && logs[0].includes('SECRET_UNDECRYPTABLE'));
    secrets.get = get;
    secrets.set = async () => { throw Object.assign(new Error('private detail'), { code: 'ENOSPC' }); };
    plus.state.nextLogin = { uid: 'user-1' };
    await session.login();
    const back = await browse(opened);
    const status = await session.status({ refresh: true });
    t.ok('認証後の保存失敗をブラウザーに返す', back.status === 500 && /保存できませんでした|couldn.t save/.test(back.text));
    t.ok('保存失敗ではログインを確定せず待ち受けを閉じる', !status.signedIn && !status.account && !status.uid
      && status.error?.code === 'save_failed' && status.login.phase === 'failed' && !events.some(e => e.type === 'signedIn')
      && await fetch(back.location).then(() => false, () => true));
    t.ok('保存の失敗理由に例外の本文を載せない', logs.some(line => line.includes('ENOSPC')) && !logs.join('').includes('private detail'));
    secrets.set = set;
    plus.state.nextLogin = { uid: 'user-1' };
    await session.login();
    await browse(opened);
    const retry = await session.status();
    t.ok('再ログインで復旧し理由が消える', retry.signedIn && !retry.error && (await get('plus:session'))?.uid === retry.uid);
    await plus.close();
  }
  {
    const { plus, secrets, opened, session, events } = await setup();
    await session.init();
    plus.state.nextLogin = { uid: 'user-1' };
    await session.login();
    const started = Promise.withResolvers(), resume = Promise.withResolvers();
    const set = secrets.set;
    secrets.set = async (...args) => { started.resolve(); await resume.promise; return set(...args); };
    const redirect = await fetch(opened[0], { redirect: 'manual' });
    const location = redirect.headers.get('location');
    const first = fetch(location);
    await started.promise;
    const second = await fetch(location);
    t.ok('保存中の再通知を断り、まだログイン済みにしない', second.status === 409 && !(await session.status()).signedIn);
    resume.resolve();
    t.ok('最初の通知だけでログインを終える', (await first).status === 200 && events.filter(e => e.type === 'signedIn').length === 1
      && plus.state.calls.filter(c => c.path === '/v1/auth/token').length === 1);
    await plus.close();
  }

  // ---- 1. ログインの往復 ----------------------------------------------------
  {
    const { plus, dir, secrets, opened, session, events } = await setup();
    await session.init();
    const st0 = await session.status();
    t.ok('起動: 未ログイン・state on・入口あり', st0.signedIn === false && st0.available === true && st0.state === 'on');

    plus.state.nextLogin = { uid: 'user-1', email: 'user@example.com' };
    const r = await session.login();
    t.ok('login() が始まる', r.started === true && (await session.status()).login.phase === 'waiting');
    t.ok('ログインの URL に PKCE と state と言語が載る',
      /code_challenge=[^&]+/.test(opened[0]) && /code_challenge_method=S256/.test(opened[0]) && /state=[^&]+/.test(opened[0])
      && /redirect_uri=http%3A%2F%2F127\.0\.0\.1%3A\d+%2Fcallback/.test(opened[0]) && /lang=(ja|en)/.test(opened[0]));

    const back = await browse(opened);
    await tick();
    const st = await session.status();
    t.ok('往復でログインできる', st.signedIn === true && st.login.phase === 'idle', `status=${back.status} phase=${st.login.phase}`);
    t.ok('成功ページの文', back.status === 200 && /close this tab|閉じてかまいません/.test(back.text));
    const stored = await secrets.get('plus:session');
    t.ok('保管に plus:session が入り、ID トークンは保管に無い',
      typeof stored?.refreshToken === 'string' && stored.uid === 'user-1' && stored.tokenProjectId === 'test-project' && !('idToken' in stored));
    const rawEntry = JSON.parse(await fs.readFile(path.join(dir, 'plus-secrets.json'), 'utf8')).entries['plus:session'];
    t.ok('保管ファイルの中身にも ID トークンが無い', rawEntry && !('idToken' in JSON.parse(rawEntry.data)));
    t.ok('signedIn・login の知らせが出る', events.some(e => e.type === 'signedIn') && events.some(e => e.type === 'login'));
    // account の読み取り（無い uid は free）
    await tick(20);
    t.ok('account が読める（free）', (await session.status()).account?.status === 'free', JSON.stringify((await session.status()).account));
    await plus.close();
  }

  // ---- 2. 失敗: state が違う・error・期限切れ --------------------------------
  {
    const { plus, opened, session } = await setup();
    await session.init();
    plus.state.nextLogin = { uid: 'user-1' };
    await session.login();
    const back = await browse(opened, { state: 'wrong-state' });
    await tick();
    t.ok('state が違う → failed', back.status === 400 && (await session.status()).login.phase === 'failed');
    t.ok('state が違う失敗は、人がやめた印を付けない', !(await session.status()).login.abandoned);
    t.ok('失敗ページの文', /Couldn't sign in|ログインできませんでした/.test(back.text));

    plus.state.nextLogin = { error: 'access_denied' };
    await session.login();
    await browse(opened);
    await tick();
    t.ok('error が来る → failed', (await session.status()).login.phase === 'failed');
    t.ok('ログインの画面で取り消した（access_denied）は、人がやめた印を付ける', (await session.status()).login.abandoned === true);
    await plus.close();
  }
  {
    // 受け口の期限（試験の時計で短く）に何も来ない
    const { plus, session, clock } = await setup({ loginTtlMs: 60 });
    await session.init();
    plus.state.nextLogin = { uid: 'user-1' };
    await session.login();
    await clock.advance(61);
    t.ok('期限を過ぎる → failed（戻って来なかったので、人がやめた印が付く）', (await session.status()).login.phase === 'failed' && (await session.status()).login.abandoned === true);
    await plus.close();
  }

  // ---- 3. ログイン中にもう一度 login() / cancelLogin() ----------------------
  {
    const { plus, opened, session } = await setup();
    await session.init();
    plus.state.nextLogin = { uid: 'user-1' };
    await session.login();
    const firstRedirect = new URL(opened[0]).searchParams.get('redirect_uri');
    await session.login();
    t.ok('2 回目も始まる', opened.length === 2 && opened[1] !== opened[0]);
    const refused = await fetch(firstRedirect).then(() => false, () => true);
    t.ok('前の受け口は閉じている', refused === true);
    await browse(opened);
    await tick();
    t.ok('新しい試みは通る', (await session.status()).signedIn === true);

    await session.logout();
    await session.login();
    session.cancelLogin();
    t.ok('cancelLogin → idle', (await session.status()).login.phase === 'idle');
    await plus.close();
  }

  for (const method of ['更新', 'ブラウザー', 'パスワード']) {
    const { plus, secrets, session, opened, events } = method === '更新' ? await signedInSession() : await setup();
    if (method !== '更新') await session.init();
    plus.state.rotateRefresh = true;
    const email = 'test@example.invalid', password = 'fixture';
    plus.state.passwordUsers[email] = { uid: 'user-1', password };
    if (method === 'ブラウザー') {
      plus.state.nextLogin = { uid: 'user-1', email };
      await session.login();
    }
    const set = secrets.set;
    const saving = Promise.withResolvers(), resume = Promise.withResolvers();
    secrets.set = async (...args) => {
      await set(...args);
      saving.resolve();
      await resume.promise;
    };
    const pending = (method === '更新' ? session.getIdToken({ force: true })
      : method === 'ブラウザー' ? browse(opened) : session.loginWithPassword({ email, password })).catch(() => null);
    await saving.promise;
    await session.logout();
    events.length = 0;
    resume.resolve();
    const result = await pending;
    await tick();
    t.ok(`${method}の保存中にログアウトしたら認証を戻さず成功も通知しない`,
      !result && !(await session.status()).signedIn && !await secrets.get('plus:session') && !events.some(e => e.type === 'signedIn'));
    await plus.close();
  }

  // ---- 4. 期限の 5 分前で取り直す・single-flight・refresh_token の保管 ------
  {
    const { plus, secrets, session, clock } = await signedInSession();
    plus.state.rotateRefresh = true;
    const before = (await secrets.get('plus:session')).refreshToken;
    const calls0 = plus.state.calls.filter(c => c.path.startsWith('/v1/token')).length;
    // 期限はまだ先 → 取り直さない
    await session.getIdToken();
    t.ok('期限前は取り直さない', plus.state.calls.filter(c => c.path.startsWith('/v1/token')).length === calls0);
    // 期限の 5 分前を過ぎる → 5 本同時でも更新の口は 1 回
    await clock.advance(3600_000);
    await Promise.all([...Array(5)].map(() => session.getIdToken()));
    const refreshCalls = plus.state.calls.filter(c => c.path.startsWith('/v1/token')).length - calls0;
    t.ok('取り直しは 1 本にまとまる', refreshCalls === 1, `calls=${refreshCalls}`);
    const after = (await secrets.get('plus:session')).refreshToken;
    t.ok('替わった refresh_token が保管される', typeof after === 'string' && after !== before);
    await plus.close();
  }

  {
    const { plus, config, secrets, session } = await signedInSession();
    plus.state.refreshError = 'TOKEN_EXPIRED';
    await session.getIdToken({ force: true }).catch(() => {});
    const { uid } = session.owner();
    let locked = true;
    const again = createPlusSession({ config, secrets: { ...secrets, get: async (key) => { if (locked) throw Object.assign(new Error('locked'), { code: 'SECRET_LOCKED' }); return secrets.get(key); } }, appVersion: '0.0.0' });
    const before = again.known();
    await again.init();
    const during = again.known();
    locked = false;
    await again.retryLocked();
    t.ok('鍵を読めない間は、ログアウト中と区別できる。後から読めたら、期限が切れた人も分かる', !before && !during && again.known() && again.owner()?.uid === uid && again.owner().expired, JSON.stringify([before, during, again.owner()]));
    await plus.close();
  }

  // ---- 5. 更新の拒否（TOKEN_EXPIRED など）→ 保管が消えて未ログイン -----------
  {
    const { plus, secrets, session } = await signedInSession();
    plus.state.refreshError = 'TOKEN_EXPIRED';
    const err = await session.getIdToken({ force: true }).then(() => null, e => e);
    const st = await session.status();
    t.ok('TOKEN_EXPIRED → 期限切れ。誰のログインだったかは覚えている', err?.code === 'unauthenticated' && st.signedIn === false && st.error?.code === 'relogin' && (await secrets.get('plus:session')) === undefined
      && session.owner()?.expired === true && (await secrets.get('plus:expired'))?.uid === session.owner().uid);
    await session.logout();
    t.ok('ログアウトすると、期限切れの人も忘れる', session.owner() === null && (await session.status()).error === null && !await secrets.get('plus:expired'));
    await plus.close();
  }
  {
    const { plus, secrets, session } = await signedInSession();
    plus.state.refreshError = 'USER_NOT_FOUND';
    await session.getIdToken({ force: true }).catch(() => {});
    t.ok('もう無いアカウントは、期限切れではなくログアウトになる', session.owner() === null && (await session.status()).error === null && !await secrets.get('plus:expired'));
    await plus.close();
  }

  // ---- 6. 届かない（state.down）: reachable: false、1 分おきに 5 回 ----------
  {
    const { plus, session, clock } = await signedInSession();
    plus.state.down = true;
    const p = session.getIdToken({ force: true }).then(() => null, e => e);
    await tick();
    t.ok('届かない間は reachable: false', (await session.status()).reachable === false);
    // 1 分ずつ進める。切られた接続の失敗は実の通信で返るので（macOS では setImmediate の数回では返らない）、
    // 次の 1 分の待ちが入った（または諦めた）のを実時間で待ってから進める
    let settled = false;
    p.finally(() => { settled = true; });
    for (let i = 0; i < 5 && !settled; i++) {
      const deadline = Date.now() + 10_000;
      while (!settled && !clock.dueWithin(60_000) && Date.now() < deadline) await new Promise(r => setTimeout(r, 10));
      await clock.advance(60_000);
    }
    const err = await p;
    const tries = plus.state.calls.filter(c => c.path.startsWith('/v1/token')).length;
    t.ok('5 回で諦める', err?.code === 'network' && tries === 5, `tries=${tries}`);
    await plus.close();
  }

  // ---- 6b. accountReadAt: GET /v1/account を読めたときだけ進む（中継の 4401 account の止まりを解く手がかり） ----
  {
    const { plus, session, clock } = await signedInSession();
    await tick(20);
    const read1 = session.snapshot().accountReadAt;
    t.ok('account を読めたら accountReadAt が入る', typeof read1 === 'number' && read1 > 0, String(read1));
    let reply = { status: 403, body: { error: { code: 'account_disabled', message: 'stopped' } } };
    plus.route('GET', '/v1/account', (req, res) => {
      res.writeHead(reply.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(reply.body));
    });
    await clock.advance(30_000);
    await session.status({ refresh: true });
    await tick(20);
    const s2 = session.snapshot();
    t.ok('読めなかった（403 account_disabled）ときは accountReadAt が進まない', s2.account?.status === 'disabled' && s2.accountReadAt === read1,
      `${s2.account?.status} ${s2.accountReadAt}`);
    reply = { status: 200, body: { uid: 'user-1', email: 'user@example.com', status: 'plus',
      personalAccess: { mode: 'read_only', reason: 'ended', endedAt: '2026-12-01', readOnlyUntil: '2026-12-31', unexpected: true } } };
    await clock.advance(30_000);
    await session.status({ refresh: true });
    await tick(20);
    const s3 = session.snapshot();
    const access = s3.account?.personalAccess;
    t.ok('個人の契約終了日と読み取り期限を画面に渡す', access?.mode === 'read_only' && access.reason === 'ended'
      && access.endedAt === '2026-12-01' && access.readOnlyUntil === '2026-12-31' && !('unexpected' in access));
    t.ok('読み直して plus と分かると accountReadAt が進む', s3.account?.status === 'plus' && s3.accountReadAt > read1,
      `${s3.account?.status} ${s3.accountReadAt}`);
    await plus.close();
  }

  // ---- 6b2. 表示名: account に名前と「変えられる」が載り、plusProfileSet（createPlusProfile）で変えると読み直さずに知らせる ----
  {
    const ctx = await setup();
    await ctx.session.init();
    ctx.plus.state.accounts['user-1'] = { uid: 'user-1', email: 'user@example.com', status: 'plus', displayName: ' Hanako Example ', displayNameEditable: true };
    ctx.plus.state.googleNames = { 'user-1': 'Hanako Example' };
    ctx.plus.state.nextLogin = { uid: 'user-1', email: 'user@example.com' };
    await ctx.session.login();
    await browse(ctx.opened);
    await tick(20);
    const first = ctx.session.snapshot().account;
    t.ok('account に Plus の表示名（trim したもの）と displayNameEditable が載る',
      first?.displayName === 'Hanako Example' && first?.displayNameEditable === true, JSON.stringify(first));

    const profile = createPlusProfile({ session: ctx.session });
    const before = ctx.events.length;
    const changed = await profile.setName({ displayName: '  Taro Example ' });
    const afterChange = ctx.session.snapshot().account;
    t.ok('名前を変えると Plus に保存し、account の名前を読み直さずに変えて account を知らせる',
      changed.displayName === 'Taro Example' && ctx.plus.state.accounts['user-1'].displayName === 'Taro Example'
      && afterChange.displayName === 'Taro Example' && ctx.events.slice(before).some(event => event.type === 'account'
        && event.status.account?.displayName === 'Taro Example'), JSON.stringify(afterChange));
    const reset = await profile.setName({ displayName: '   ' });
    t.ok('空白だけは初期値（Google のアカウント名）へ戻す', reset.displayName === 'Hanako Example' && ctx.session.snapshot().account.displayName === 'Hanako Example');
    const tooLong = await profile.setName({ displayName: 'a'.repeat(41) }).catch(error => error);
    t.ok('41 文字は Plus へ送らず bad_request', tooLong instanceof PlusError && tooLong.code === 'bad_request' && ctx.plus.state.accounts['user-1'].displayName === 'Hanako Example');
    ctx.session.noteProfile('someone-else', 'Other');
    t.ok('ほかの uid の知らせは無視する', ctx.session.snapshot().account.displayName === 'Hanako Example');

    // Google の名前も決めた名前も無い人: Plus はメールの @ より前を返す。画面にメールアドレスそのものは届かない
    ctx.plus.state.googleNames = {};
    const local = await profile.setName({ displayName: null });
    t.ok('初期値の名前が無ければ、Plus が返すメールの @ より前を名前にする（メールアドレスそのものは載せない）',
      local.displayName === 'user' && ctx.session.snapshot().account.displayName === 'user'
      && !JSON.stringify(ctx.session.snapshot().account.displayName).includes('@'));
    await ctx.plus.close();
  }

  // ---- 6b3. 前の版の Plus: displayName・displayNameEditable を返さない。名前を変える口は 404（画面は名前の編集を出さない） ----
  {
    const ctx = await setup();
    await ctx.session.init();
    ctx.plus.state.accounts['user-1'] = { uid: 'user-1', email: 'user@example.com', status: 'plus', displayName: 'a'.repeat(41) };
    ctx.plus.state.nextLogin = { uid: 'user-1', email: 'user@example.com' };
    await ctx.session.login();
    await browse(ctx.opened);
    await tick(20);
    const account = ctx.session.snapshot().account;
    t.ok('不正な表示名と displayNameEditable の無い応答は、どちらも account に載せない',
      account?.status === 'plus' && !('displayName' in account) && !('displayNameEditable' in account), JSON.stringify(account));
    const old = await createPlusProfile({ session: ctx.session }).setName({ displayName: 'Taro Example' }).catch(error => error);
    t.ok('前の版の Plus では変えられない（404 をそのまま返し、account は変えない）',
      old instanceof PlusError && old.status === 404 && !('displayName' in ctx.session.snapshot().account));
    await ctx.session.logout();
    const signedOut = await createPlusProfile({ session: ctx.session }).setName({ displayName: 'Taro Example' }).catch(error => error);
    t.ok('ログアウト中は 401', signedOut instanceof PlusError && signedOut.status === 401);
    await ctx.plus.close();
  }

  // ---- 6c. account をまだ一度も読めていないときの status({ refresh }) は間隔を待たずに読み、読み終わるまで待つ（設定の「再試行」） ----
  {
    const ctx = await setup();
    await ctx.session.init();
    let ok = false;
    ctx.plus.route('GET', '/v1/account', (req, res) => {
      res.writeHead(ok ? 200 : 400, { 'content-type': 'application/json' });
      res.end(JSON.stringify(ok ? { uid: 'user-1', email: 'user@example.com', status: 'plus' } : { error: { code: 'bad_request', message: 'x' } }));
    });
    ctx.plus.state.nextLogin = { uid: 'user-1', email: 'user@example.com' };
    await ctx.session.login();
    await browse(ctx.opened);
    await tick(20);
    t.ok('ログインの直後に account を読めなかった → account は無い', ctx.session.snapshot().account == null, JSON.stringify(ctx.session.snapshot().account));
    ok = true;
    const st = await ctx.session.status({ refresh: true });
    t.ok('読めていなければ、間隔の内でもすぐ読み直して、返す status に載せる', st.account?.status === 'plus', JSON.stringify(st.account));
    await ctx.plus.close();
  }

  // ---- 6d. 前に届かなかった印（reachable: false）は、入り直したら消す（account を読むまでの間、プランを「読み込めませんでした」にしない） ----
  {
    const ctx = await setup();
    await ctx.session.init();
    let mode = 'fail';
    let release = () => {};
    ctx.plus.route('GET', '/v1/account', async (req, res) => {
      if (mode === 'hold') await new Promise(r => { release = r; });
      res.writeHead(mode === 'fail' ? 400 : 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(mode === 'fail' ? { error: { code: 'bad_request', message: 'x' } } : { uid: 'user-1', email: 'user@example.com', status: 'plus' }));
    });
    ctx.plus.state.nextLogin = { uid: 'user-1', email: 'user@example.com' };
    await ctx.session.login();
    await browse(ctx.opened);
    await tick(20);
    t.ok('account を読めなかった → reachable: false', ctx.session.snapshot().reachable === false);
    await ctx.session.logout();
    mode = 'hold';
    ctx.plus.state.nextLogin = { uid: 'user-1', email: 'user@example.com' };
    await ctx.session.login();
    await browse(ctx.opened);
    await tick(20);
    const st = ctx.session.snapshot();
    t.ok('入り直した直後（account を読んでいる間）は reachable: true', st.signedIn === true && st.account == null && st.reachable === true, JSON.stringify({ signedIn: st.signedIn, account: st.account, reachable: st.reachable }));
    mode = 'ok'; release();
    await tick(20);
    await ctx.plus.close();
  }

  // ---- 7. tokenProjectId が違う → 保管を消して relogin ----------------------
  {
    // 前の起動で別のプロジェクト宛に保管されたセッションが残っている、を模す
    const { plus, secrets, session } = await setup();
    await secrets.set('plus:session', { refreshToken: 'rt-old', uid: 'user-1', email: 'user@example.com', tokenProjectId: 'other-project', apiKey: 'test-api-key', savedAt: new Date().toISOString() });
    await session.init();
    const st = await session.status();
    t.ok('tokenProjectId が違う → relogin', st.error?.code === 'relogin' && st.signedIn === false && (await secrets.get('plus:session')) === undefined);
    await plus.close();
  }

  // ---- 8. off・PLEIAD_PLUS=0・maintenance・minClient ----------------------
  {
    const { plus, session } = await setup();
    plus.state.state = 'off';
    await session.init();
    const st = await session.status();
    t.ok('state off → available: false', st.available === false && st.state === 'off');
    const err = await session.login().then(() => null, e => e);
    t.ok('off のとき login() は始まらない', err instanceof PlusError);
    await plus.close();
  }
  {
    const { plus, session } = await setup({ env: { PLEIAD_PLUS: '0' } });
    await session.init();
    t.ok('PLEIAD_PLUS=0 → available: false', (await session.status()).available === false);
    await plus.close();
  }
  {
    const { plus, session } = await setup();
    plus.state.state = 'maintenance';
    await session.init();
    const err = await session.login().then(() => null, e => e);
    t.ok('maintenance → login() は始まらない（code maintenance）', err?.code === 'maintenance', String(err?.code));
    await plus.close();
  }
  for (const appVersion of ['0.46.0', '0.46.0-beta.26']) {
    const { plus, session } = await setup({ appVersion });
    plus.state.minClient = { desktop: '0.47.0-beta.2', android: '9.9.9' };
    await session.init();
    const st = await session.status();
    const err = await session.login().then(() => null, e => e);
    t.ok(appVersion + ' は更新案内が出てサインインを始められない', st.needsUpdate === true && err?.code === 'update',
      `needsUpdate=${st.needsUpdate} code=${err?.code}`);
    await plus.close();
  }
  for (const appVersion of ['0.47.0-beta.2', '0.47.0-beta.3', '0.47.0']) {
    const ctx = await setup({ appVersion });
    ctx.plus.state.minClient = { desktop: '0.47.0-beta.2' };
    await ctx.session.init();
    ctx.plus.state.nextLogin = { uid: 'user-1', email: 'user@example.com' };
    await ctx.session.login();
    await browse(ctx.opened);
    await tick();
    const status = await ctx.session.status();
    t.ok(appVersion + ' は更新案内なしでサインインできる', !status.needsUpdate && status.signedIn);
    await ctx.plus.close();
  }

  // ---- 9. api に届かないとき plus-config.json の写しで状態を作る -------------
  {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-plus-cfg-'));
    const a = await setup({ dataDir: dir });
    await a.session.init();
    t.ok('読めた値が plus-config.json に残る', JSON.parse(await fs.readFile(path.join(dir, 'plus-config.json'), 'utf8'))?.state === 'on');
    await a.plus.close();   // api を止める
    // 新しい設定（同じ dataDir）では届かないので写しを使う
    const clock = fakeClock(Date.now());
    const config = createPlusConfig({ env: { PLEIAD_PLUS_API: a.plus.url }, dataDir: dir, appVersion: '0.32.0', now: clock.now });
    const got = await config.get({ fresh: true });
    t.ok('届かないとき写しの値で状態を作る', got?.state === 'on' && config.derive(got).available === true);
    // 写しも無く届かない → state は null
    const dir2 = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-plus-cfg2-'));
    const config2 = createPlusConfig({ env: { PLEIAD_PLUS_API: a.plus.url }, dataDir: dir2, appVersion: '0.32.0', now: clock.now });
    const got2 = await config2.get({ fresh: true });
    t.ok('写しも届かない → state は null', got2 === null && config2.derive(got2).state === null);
  }

  // ---- 10. 401 を 1 回 → 取り直してやり直す。2 回続く → relogin -------------
  {
    const { plus, session } = await signedInSession();
    let n = 0;
    plus.route('GET', '/v1/thing', (req, res) => {
      n++;
      if (n === 1) { res.writeHead(401, { 'content-type': 'application/json' }); return res.end('{"error":{"code":"unauthenticated","message":"bad token"}}'); }
      res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}');
    });
    const wrongAccount = await session.client.request('GET', '/v1/thing', { expectedUid: 'other-user' }).catch(error => error);
    t.ok('対象と異なるアカウントで Plus へ送らない', wrongAccount?.status === 403 && n === 0);
    const out = await session.client.request('GET', '/v1/thing', { expectedUid: 'user-1' });
    t.ok('アカウントを固定した要求も 401 を 1 回 → 取り直してやり直す', out?.ok === true && n === 2, `n=${n}`);
    // ずっと 401 → relogin
    let m = 0;
    plus.route('GET', '/v1/bad', (req, res) => { m++; res.writeHead(401, { 'content-type': 'application/json' }); res.end('{"error":{"code":"unauthenticated","message":"bad token"}}'); });
    const err = await session.client.request('GET', '/v1/bad').then(() => null, e => e);
    const st = await session.status();
    t.ok('2 回続けて 401 → relogin', m === 2 && err?.code === 'unauthenticated' && st.error?.code === 'relogin' && st.signedIn === false, `m=${m} code=${err?.code} err=${st.error?.code}`);
    await plus.close();
  }

  // ---- 11. logout は api に何も送らない ------------------------------------
  {
    const { plus, session } = await signedInSession();
    const calls = plus.state.calls.length;
    const st = await session.logout();
    t.ok('logout → 未ログイン・api には送らない', st.signedIn === false && plus.state.calls.length === calls);
    await plus.close();
  }

  // ---- 12. visibility と入口の印 ----
  {
    const plus = await startFakePlus();
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-plus-vis-'));
    const base = { env: { PLEIAD_PLUS_API: plus.url }, dataDir: dir, appVersion: '0.32.0' };
    t.ok('visibility の欄が無い・知らない値 → optin に倒す',
      parseAuthConfig({ state: 'on' }).visibility === 'optin' && parseAuthConfig({ state: 'on', visibility: 'beta' }).visibility === 'optin');
    // optin: 印（pleiad://plus/enable）が無い端末は入口を出さない。印有り・PLEIAD_PLUS=1 は出す
    plus.state.visibility = 'optin';
    const optinCfg = await createPlusConfig(base).get({ fresh: true });
    t.ok('optin・印無し → 入口を出さない', createPlusConfig(base).derive(optinCfg).available === false);
    t.ok('optin・印有り → 入口を出す', createPlusConfig({ ...base, optIn: () => true }).derive(optinCfg).available === true);
    t.ok('optin・PLEIAD_PLUS=1 → 印無しでも出す', createPlusConfig({ ...base, env: { ...base.env, PLEIAD_PLUS: '1' } }).derive(optinCfg).available === true);
    // public は印無しでも出る。state off・PLEIAD_PLUS=0 はいつでも隠す
    plus.state.visibility = 'public';
    const pubCfg = await createPlusConfig(base).get({ fresh: true });
    t.ok('public・印無し → 入口を出す', createPlusConfig(base).derive(pubCfg).available === true);
    t.ok('PLEIAD_PLUS=0 → 全部隠す', createPlusConfig({ ...base, env: { ...base.env, PLEIAD_PLUS: '0' }, optIn: () => true }).derive(pubCfg).available === false);
    t.ok('state off → 全部隠す', createPlusConfig({ ...base, optIn: () => true }).derive({ ...pubCfg, state: 'off' }).available === false);
    await plus.close();
  }
  {
    // セッションの status も同じ。印を変えて refresh() すると知らせる（plusStatus イベントが画面を描き直す）
    let flag = false;
    const { plus, session, events } = await setup({ optIn: () => flag });
    plus.state.visibility = 'optin';
    await session.init();
    t.ok('status も optin・印無しを隠す', session.snapshot().available === false);
    flag = true;
    session.refresh();
    t.ok('印を立てて refresh() → 知らせて出す', events.some(e => e.type === 'config') && session.snapshot().available === true);
    await plus.close();
  }

  // ---- 9. 保管を読めない起動（暗号化の口が答えない）→ retryLocked で、再起動せずにログイン中へ戻る ----------------
  {
    const { plus, dir, secrets, clock } = await signedInSession();
    let locked = true;
    const gated = new Proxy(secrets, { get: (target, key) => key === 'get'
      ? async k => { if (locked) throw Object.assign(new Error('pending'), { code: 'SECRET_LOCKED', pending: true }); return target.get(k); }
      : Reflect.get(target, key) });
    const config = createPlusConfig({ env: { PLEIAD_PLUS_API: plus.url }, dataDir: dir, appVersion: '0.32.0', now: clock.now });
    const session = createPlusSession({ config, secrets: gated, openExternal: () => {}, now: clock.now, timers: clock, fetchFn: fetch, appVersion: '0.32.0' });
    const events = [];
    session.onChange(ev => events.push(ev));
    await session.init();
    const stuck = await session.status();
    t.ok('保管を読めない間は locked・未ログイン（保管は消さない）', stuck.error?.code === 'locked' && stuck.signedIn === false && (await secrets.get('plus:session'))?.refreshToken);
    await session.retryLocked();
    t.ok('まだ読めなければ locked のまま', (await session.status()).error?.code === 'locked');
    locked = false;
    events.length = 0;
    await session.retryLocked();
    await tick(20);
    const back = await session.status();
    t.ok('読めるようになった後の retryLocked で、ログイン中に戻って知らせる', back.signedIn === true && back.error == null && events.some(e => e.type === 'config'), JSON.stringify(back.error));
    await plus.close();
  }

  // ---- 14. 更新が失敗して眠っている間の要求は、眠りを切り上げる（直前の失敗から 2 秒は空ける） ----
  {
    let broken = false;
    let attempts = 0;
    const fetchFn = async (url, init) => {
      if (new URL(url).pathname === '/v1/token') {
        attempts++;
        if (broken) throw new TypeError('fetch failed');
      }
      return fetch(url, init);
    };
    const { plus, session, clock } = await signedInSession({ fetchFn });
    attempts = 0;
    broken = true;
    // force: true は「手元の ID トークンは使えない」要求（期限切れと同じ取り直しの経路）
    const first = session.getIdToken({ force: true }).then(() => 'ok', e => e.code);
    for (let i = 0; i < 200 && !attempts; i++) await tick();
    await tick(20);
    broken = false;                  // 回線はすぐ戻った
    await clock.advance(500);
    const burst = [...Array(5)].map(() => session.getIdToken({ force: true }).then(() => 'ok', e => e.code));
    await tick(20);
    t.ok('失敗から 2 秒以内の要求が続いても、更新は増えない', attempts === 1, `attempts=${attempts}`);
    await clock.advance(1500);
    const results = await soon(Promise.all([first, ...burst]));
    t.ok('眠っている間の要求で、60 秒を待たずにやり直して返る', results !== 'pending' && results.every(r => r === 'ok') && attempts === 2,
      `${JSON.stringify(results)} attempts=${attempts}`);
    if (results === 'pending') { await clock.advance(60_000); await first; }

    // 要求が無ければ今までどおり 60 秒待つ。要求で早く起きた分は、諦めるまでの長さを縮めない
    attempts = 0;
    broken = true;
    let gaveUp = null;
    const second = session.getIdToken({ force: true }).then(() => 'ok', e => (gaveUp = e.code));
    for (let i = 0; i < 200 && !attempts; i++) await tick();
    await tick(20);
    await clock.advance(59_000);
    await tick(20);
    t.ok('要求が無ければ 60 秒はやり直さない', attempts === 1, `attempts=${attempts}`);
    await clock.advance(1000);
    for (let i = 0; i < 200 && attempts < 2; i++) await tick();
    for (let i = 0; i < 8; i++) {
      await tick(20);
      await clock.advance(2000);
      void session.getIdToken({ force: true }).catch(() => {});
      await new Promise(r => setTimeout(r, 30));
    }
    t.ok('要求が続いても、5 回を使い切ってすぐに諦めない', gaveUp === null && attempts > 5, `gaveUp=${gaveUp} attempts=${attempts}`);
    for (let i = 0; i < 10 && gaveUp === null; i++) { await clock.advance(60_000); await new Promise(r => setTimeout(r, 30)); }
    t.ok('失敗が続けば、今までと同じ長さで諦める', await soon(second) === 'network');
    await plus.close();
  }

  // ---- 15. 設定（/v1/auth/config）は覚えがあれば期限切れでもすぐ返し、裏で 1 本だけ読み直す ----
  {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-plus-swr-'));
    const clock = fakeClock(Date.now());
    let state = 'on';
    let hang = false;
    let calls = 0;
    const waiting = [];
    const reply = () => new Response(JSON.stringify({ state, visibility: 'public', minClient: {} }), { status: 200 });
    const fetchFn = async () => { calls++; return hang ? new Promise(resolve => waiting.push(resolve)) : reply(); };
    const make = () => createPlusConfig({ env: { PLEIAD_PLUS_API: 'http://127.0.0.1:1' }, dataDir: dir, appVersion: '0.32.0', now: clock.now, fetchFn });
    const config = make();
    await config.get();
    hang = true;
    await clock.advance(5 * 60_000 + 1);
    const [a, b] = [await soon(config.get(), 500), await soon(config.get(), 500)];
    t.ok('期限切れの覚えをすぐ返す', a?.state === 'on' && b?.state === 'on', `${a?.state ?? a} ${b?.state ?? b}`);
    t.ok('裏の読み直しは 1 本だけ', calls === 2, `calls=${calls}`);
    const c = await soon(make().get(), 500);
    t.ok('起動直後はファイルの写しをすぐ返す', c?.state === 'on', String(c?.state ?? c));
    state = 'maintenance';
    for (const resolve of waiting.splice(0)) resolve(reply());
    await new Promise(r => setTimeout(r, 100));
    const d = await soon(config.get(), 500);
    t.ok('読み直した値は次から使う', d?.state === 'maintenance', String(d?.state ?? d));
  }
  {
    // 読み直しで state・minClient が変わったら、セッションが知らせる（画面と判定に届く）
    for (const [label, change, check] of [
      ['state', plus => { plus.state.state = 'maintenance'; }, status => status.state === 'maintenance'],
      ['minClient', plus => { plus.state.minClient = { desktop: '9.0.0' }; }, status => status.needsUpdate === true],
    ]) {
      const { plus, session, clock, events } = await signedInSession();
      await session.status();
      change(plus);
      events.length = 0;
      await clock.advance(5 * 60_000 + 1);
      await session.status();
      for (let i = 0; i < 100 && !events.some(e => e.type === 'config'); i++) await new Promise(r => setTimeout(r, 20));
      t.ok(`裏の読み直しで ${label} が変わったら config を知らせる`, events.some(e => e.type === 'config' && check(e.status)),
        JSON.stringify(events.map(e => e.type)));
      await plus.close();
    }
  }
}
