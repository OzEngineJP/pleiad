import assert from 'node:assert/strict';
import { createPlusEntrance, passiveKey } from '../../web/plus-entrance.mjs';
import { appReturn, entryContext } from '../../web/plus-entrance-return.mjs';
import { createPlusBrowserTransport } from '../../web/transport.mjs';

export const name = 'plus-entrance';
export const title = 'Plus が配る画面のログインの入口: 401 のとき code の引き換え・黙ってのログイン（1 回だけ）・ログインの画面に分け、失敗ごとの表示と returnTo を決める';

const tenant = '3b0c0f6e-1c1d-4b8a-9d57-6f3d5f2a7e11';
const workspace = '9c1e2d3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const origin = 'https://app.example';
const loginUrl = 'https://account.example/login?state=1';
const json = (status, body, headers) => new Response(JSON.stringify(body), { status, headers });
const empty = (status = 204, headers) => new Response(null, { status, headers });
const fail = (status, reason, message) => Object.assign(new Error(message ?? `HTTP ${status}`), { status, reason });
const signedIn = { manifest: {}, account: { tenants: [{ id: tenant }] }, tenant: { id: tenant } };
// enter() は、画面を出した・ほかのページへ移るときは終わらない。少し待って終わらなければ pending とみなす
const settle = promise => Promise.race([promise.then(session => ({ session })), new Promise(done => setTimeout(() => done('pending'), 15))]);

function place(url) {
  const parsed = new URL(url, origin);
  const calls = { replace: [], assign: [] };
  return { pathname: parsed.pathname, search: parsed.search, hash: parsed.hash, href: parsed.href, origin,
    replace: value => calls.replace.push(value), assign: value => calls.assign.push(value), calls };
}

async function run({ url = '/', outcome = signedIn, routes = {}, memory = new Map(), at = 1_000_000 } = {}) {
  const location = place(url);
  const replaced = [];
  const screens = [];
  const calls = [];
  const loads = [];
  const fixed = {
    '/session/login': () => json(200, { redirect: loginUrl }),
    '/session/exchange': () => empty(),
    '/session/navigation': () => empty(),
    ...routes,
  };
  const send = async (path, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ path, method: init.method ?? 'GET', body, headers: init.headers });
    return (fixed[path.split('?')[0]] ?? (() => empty(404)))(body, path);
  };
  const plusBrowser = { async loadSession(options) { loads.push(options); if (outcome instanceof Error) throw outcome; return outcome; } };
  const storage = { getItem: key => memory.get(key) ?? null, setItem: (key, value) => memory.set(key, value) };
  const entrance = createPlusEntrance({ plusBrowser, location, history: { replaceState: (_state, _title, to) => replaced.push(to) },
    fetch: send, storage: () => storage, now: () => at, present: screen => screens.push(screen) });
  const result = await settle(entrance.enter());
  return { result, location, replaced, screens, last: screens.at(-1), calls, loads, memory };
}

const logins = run_ => run_.calls.filter(call => call.path === '/session/login').map(call => call.body);

export default async function (t) {
  // ログイン済み: そのまま session を返し、入口の画面は出さない（出ていれば閉じる）
  const ok = await run();
  assert.equal(ok.result.session, signedIn);
  assert.deepEqual(ok.screens, [null]);
  assert.deepEqual(ok.calls, []);
  assert.deepEqual(ok.loads, [{ quiet: true }]);
  t.ok('ログイン済みなら session を返し、何も POST しない（401 の読み直しは入口が受けるので quiet で読む）', true);

  // 1. 黙ってのログイン: 401 のとき 1 回だけ。アカウント側の URL へ置き換える
  const passive = await run({ outcome: fail(401) });
  assert.equal(passive.result, 'pending');
  assert.deepEqual(passive.screens.map(screen => screen.kind), ['loading']);
  assert.deepEqual(logins(passive), [{ passive: true, returnTo: '/' }]);
  assert.deepEqual(passive.calls.find(call => call.path === '/session/login').headers, { 'Content-Type': 'application/json' });
  assert.deepEqual(passive.location.calls.replace, [loginUrl]);
  assert.deepEqual(passive.location.calls.assign, []);
  assert.equal(passive.memory.get(passiveKey), '1000000');
  t.ok('401 でフラグメントが無ければ、passive:true・returnTo 付きで /session/login を 1 回だけ POST し、返った URL へ replace する', true);
  const again = await run({ outcome: fail(401), memory: passive.memory, at: 1_030_000 });
  assert.deepEqual(logins(again), []);
  assert.equal(again.last.kind, 'login');
  const later = await run({ outcome: fail(401), memory: passive.memory, at: 1_061_000 });
  assert.equal(logins(later).length, 1);
  t.ok('1 分のうちは 2 度目を試さずログインの画面を出す（1 分たてばまた 1 回）', true);
  const returned = await run({ url: '/#login=required', outcome: fail(401) });
  assert.deepEqual(logins(returned), []);
  assert.equal(returned.last.kind, 'login');
  t.ok('#login=required（passive が戻された印）では試さず、ログインの画面を出す', true);
  const signedOut = await run({ outcome: fail(401), routes: { '/session/login': () => empty() } });
  assert.equal(signedOut.last.kind, 'login');
  assert.deepEqual(signedOut.location.calls.replace, []);
  const broken = await run({ outcome: fail(401), routes: { '/session/login': () => json(500, { error: { code: 'boom' } }) } });
  assert.equal(broken.last.kind, 'login');
  t.ok('passive が 204（ログアウトの印）や失敗でも、手動のログインの画面に落ちる', true);
  const noStorage = createPlusEntrance({ plusBrowser: { loadSession: async () => { throw fail(401); } }, location: place('/'), history: {},
    fetch: async () => empty(), storage: () => { throw new Error('denied'); }, present: () => {} });
  assert.equal(await settle(noStorage.enter()), 'pending');
  t.ok('記録を使えない環境では黙ってのログインを試さない（繰り返しを防ぐ）', true);

  // 3. ログインの画面: ボタンで passive:false・returnTo・switchAccount 付きの POST。返った URL へ assign する
  const login = await run({ outcome: fail(401), memory: new Map([[passiveKey, '999999']]) });
  assert.equal(login.last.kind, 'login');
  assert.equal(login.last.back, false);
  await login.last.login();
  assert.deepEqual(logins(login), [{ passive: false, returnTo: '/' }]);
  assert.deepEqual(login.location.calls.assign, [loginUrl]);
  const notStarted = await run({ outcome: fail(401), memory: new Map([[passiveKey, '999999']]), routes: { '/session/login': () => json(500, {}) } });
  await assert.rejects(notStarted.last.login());
  t.ok('ログインのボタンは /session/login へ POST して assign し、始められなければ投げる（画面が「開始できませんでした」を出す）', true);
  const relogin = new Map([['pleiad.plus.relogin', '995000']]);
  assert.equal((await run({ url: '/#login=required', outcome: fail(401), memory: relogin })).last.kind, 'expired');
  assert.equal((await run({ url: '/#login=required', outcome: fail(401), memory: new Map([['pleiad.plus.relogin', '1']]) })).last.kind, 'login');
  t.ok('読み直して（期限切れで）入口に戻った直後なら「期限切れ」、そうでなければふつうのログインの画面', true);

  // 2. ログインから戻った: code・state を引き換え、X-Pleiad-Return があればそこへ置き換える
  const hash = '#code=c-1&state=s-1';
  const settings = `/settings/billing?tenant=${tenant}`;
  const back = await run({ url: '/auth/browser/callback' + hash, outcome: fail(401), routes: { '/session/exchange': () => empty(204, { 'X-Pleiad-Return': settings }) } });
  assert.deepEqual(back.calls, [{ path: '/session/exchange', method: 'POST', body: { code: 'c-1', state: 's-1' },
    headers: { 'Content-Type': 'application/json' } }]);
  assert.deepEqual(back.replaced, ['/auth/browser/callback']);
  assert.deepEqual(back.location.calls.replace, [origin + settings]);
  assert.deepEqual(back.loads, []);
  assert.equal(back.result, 'pending');
  t.ok('# の code・state を POST /session/exchange へ送り、# を消して、X-Pleiad-Return へ replace する（このとき session は読まない）', true);
  const here = await run({ url: '/' + hash });
  assert.equal(here.result.session, signedIn);
  assert.deepEqual(here.replaced, ['/']);
  assert.deepEqual(here.location.calls.replace, []);
  t.ok('X-Pleiad-Return が無く、いま居る URL が入口の URL ならその場で続ける', true);
  const callback = await run({ url: '/auth/browser/callback' + hash });
  assert.deepEqual(callback.location.calls.replace, ['/']);
  t.ok('X-Pleiad-Return が無く、入口の URL でもない（/auth/browser/callback）ときは / へ置き換える', true);
  const foreign = await run({ url: '/' + hash, routes: { '/session/exchange': () => empty(204, { 'X-Pleiad-Return': 'https://evil.example/' }) } });
  assert.equal(foreign.last.kind, 'failed');
  assert.deepEqual(foreign.location.calls.replace, []);
  t.ok('別のオリジンの X-Pleiad-Return には移らない', true);
  const spent = await run({ url: '/' + hash, routes: { '/session/exchange': () => json(401, { error: { code: 'unauthorized' } }) } });
  assert.equal(spent.last.kind, 'login');
  assert.deepEqual(logins(spent), []);
  t.ok('引き換えが 401 でも黙ってのログインは繰り返さず、ログインの画面を出す', true);

  // 失敗の表示
  const kinds = async (status, body, url = '/' + hash) => (await run({ url, routes: { '/session/exchange': () => json(status, body) } })).last;
  const notPlus = await kinds(403, { error: { code: 'not_plus', message: 'x' } });
  assert.equal(notPlus.kind, 'inviteOnly');
  assert.equal(notPlus.login, undefined);
  assert.equal((await kinds(403, { error: { code: 'account_disabled' } })).kind, 'stopped');
  t.ok('403 の停止は招待制と区別する', true);
  assert.equal((await kinds(403, { error: { code: 'forbidden', message: 'seat_limit' } })).kind, 'seatLimit');
  assert.equal((await kinds(500, { error: { message: 'oops' } })).kind, 'failed');
  assert.equal((await run({ outcome: new Error('Incompatible Plus startup contract') })).last.kind, 'failed');
  assert.equal((await run({ outcome: fail(403, 'not_plus') })).last.kind, 'inviteOnly');
  assert.equal((await run({ outcome: fail(500, undefined, 'seat_limit') })).last.kind, 'seatLimit');
  t.ok('席が無い（メッセージ seat_limit）・そのほかの失敗（契約が合わない含む）は、それぞれの画面。通常の画面は始めない', true);

  // URL のワークスペースがアカウントに無い: ログインのボタンは出さず、?workspace= を外して開き直すボタンを出す
  const missing = await run({ url: '/?workspace=00000000-0000-4000-8000-000000000000&tenant=old&theme=dark#pleiad/pages/p1', outcome: fail(403, 'workspace_not_found') });
  assert.equal(missing.result, 'pending');
  assert.equal(missing.last.kind, 'workspaceMissing');
  assert.equal(missing.last.login, undefined);
  assert.equal(missing.last.plans, undefined);
  assert.equal(typeof missing.last.open, 'function');
  assert.deepEqual(logins(missing), []);
  assert.deepEqual(missing.location.calls.assign, []);
  missing.last.open();
  assert.deepEqual(missing.location.calls.assign, [origin + '/?theme=dark#pleiad/pages/p1']);
  t.ok('403 workspace_not_found は「指定したワークスペースを使えません」の画面（ログインのボタンなし）。ボタンは ?workspace=・?tenant= だけを外し、ほかの query と # は残して開き直す', true);
  const forbidden403 = await run({ outcome: fail(403, 'forbidden') });
  assert.equal(forbidden403.last.kind, 'failed');
  assert.equal(typeof forbidden403.last.login, 'function');
  assert.equal(forbidden403.last.open, undefined);
  t.ok('ほかの 403 は今までどおり（ログインのボタンがあり、開き直すボタンはない）', true);

  // 設定のリンク: 権限を確かめ、通らなければ理由ごとの画面（どれも「アプリに戻る」付き）
  const path = `/settings/organization?tenant=${tenant}&theme=dark`;
  const setting = (status, error) => run({ url: path, routes: { '/session/navigation': () => json(status, { error }) } });
  const allowed = await run({ url: path });
  assert.equal(allowed.result.session, signedIn);
  assert.equal(new URL(allowed.calls[0].path, origin).searchParams.get('path'), path);
  const mismatch = await setting(409, { code: 'account_mismatch' });
  assert.equal(mismatch.last.kind, 'mismatch');
  assert.equal(mismatch.last.back, true);
  await mismatch.last.login();
  assert.deepEqual(logins(mismatch), [{ passive: false, returnTo: path, switchAccount: true }]);
  const sso = await setting(403, { code: 'sso_required' });
  assert.equal(sso.last.kind, 'sso');
  await sso.last.login();
  assert.deepEqual(logins(sso), [{ passive: false, tenantId: tenant, returnTo: path }]);
  for (const [status, code] of [[403, 'forbidden'], [404, 'not_found'], [410, 'navigation_expired']]) {
    const denied = await setting(status, { code });
    assert.equal(denied.last.kind, 'denied');
    assert.equal(denied.last.back, true);
  }
  t.ok('設定のリンクは /session/navigation で確かめ、別アカウント（account_mismatch）・組織の認証（sso_required）・権限なしを、戻る付きで分ける', true);
  const noTenant = await run({ url: '/settings/billing', routes: { '/session/navigation': () => json(403, { error: { code: 'sso_required' } }) } });
  assert.equal(noTenant.last.kind, 'denied');
  const lost = await run({ url: path, routes: { '/session/navigation': () => json(401, { error: {} }) } });
  assert.equal(logins(lost)[0].returnTo, path);
  t.ok('組織の指定が無い設定の URL の sso は権限なし。設定の確認中に 401 なら、設定の URL を returnTo にして黙ってログインする', true);

  // 支払いのタブの指定（tab=pay）: 知らない Plus は 400 で断るので、外して聞き直す。ログインの戻り先も同じ
  const payUrl = `/settings/billing?tenant=${tenant}&tab=pay`;
  const plainUrl = `/settings/billing?tenant=${tenant}`;
  const askedPaths = run_ => run_.calls.filter(call => call.path.startsWith('/session/navigation')).map(call => new URL(call.path, origin).searchParams.get('path'));
  const tabKnown = await run({ url: payUrl });
  assert.equal(tabKnown.result.session, signedIn);
  assert.deepEqual(askedPaths(tabKnown), [payUrl]);
  const oldPlus = await run({ url: payUrl, routes: { '/session/navigation': (_body, asked) => new URL(asked, origin).searchParams.get('path').includes('tab=') ? json(400, {}) : empty() } });
  assert.equal(oldPlus.result.session, signedIn);
  assert.deepEqual(askedPaths(oldPlus), [payUrl, plainUrl]);
  const payDenied = await run({ url: payUrl, routes: { '/session/navigation': () => json(403, { error: { code: 'forbidden' } }) } });
  assert.equal(payDenied.last.kind, 'denied');
  assert.deepEqual(askedPaths(payDenied), [payUrl]);
  assert.deepEqual(logins(await run({ url: payUrl, outcome: fail(401) })), [{ passive: true, returnTo: payUrl }]);
  const oldLogin = await run({ url: payUrl, outcome: fail(401), routes: { '/session/login': body => body.returnTo.includes('tab=') ? json(400, {}) : json(200, { redirect: loginUrl }) } });
  assert.deepEqual(logins(oldLogin), [{ passive: true, returnTo: payUrl }, { passive: true, returnTo: plainUrl }]);
  assert.deepEqual(oldLogin.location.calls.replace, [loginUrl]);
  assert.equal(appReturn(payUrl), payUrl);
  assert.equal(appReturn(`/settings/billing?tenant=${tenant}&tab=../x`), null);
  assert.equal(appReturn('/?tab=pay'), null);
  t.ok('設定の URL の tab は、権限の確認にもログインの戻り先にも付け、知らない Plus が断ったら外して頼み直す', true);

  // 招待のリンク（?tenant=）: ログアウト中は SSO の画面。入っている組織なら通常どおり
  const join = await run({ url: `/?tenant=${tenant.toUpperCase()}`, outcome: fail(401) });
  assert.equal(join.last.kind, 'join');
  assert.deepEqual(logins(join), []);
  await join.last.login();
  assert.deepEqual(logins(join), [{ passive: false, tenantId: tenant, returnTo: '/' }]);
  assert.equal((await run({ url: `/?tenant=${tenant}` })).result.session, signedIn);
  const other = await run({ url: `/?tenant=${workspace}` });
  assert.equal(other.last.kind, 'join');
  assert.equal((await run({ url: `/?tenant=${tenant}&page=p1`, outcome: fail(401) })).last.kind, 'loading');
  assert.equal((await run({ url: '/?tenant=not-a-uuid', outcome: fail(401) })).last.kind, 'loading');
  t.ok('?tenant= の招待のリンクは、ログアウト中なら SSO のログイン（tenantId 付き）・未参加の組織でも同じ。page 付きや不正な値では使わない', true);

  // returnTo（Plus の appReturn と同じ規則）
  assert.equal(entryContext(place('/')).returnTo, '/');
  assert.equal(entryContext(place(`/?tenant=${tenant}`)).returnTo, '/');
  assert.equal(entryContext(place(`/?workspace=${workspace}&page=docs/a.md&view=list`)).returnTo, `/?workspace=${workspace}&page=docs/a.md&view=list`);
  assert.equal(entryContext(place(`/settings/billing?tenant=${tenant}&theme=light`)).returnTo, `/settings/billing?tenant=${tenant}&theme=light`);
  assert.equal(entryContext(place('/?workspace=not-a-uuid')).returnTo, '/');
  assert.equal(entryContext(place('/settings/billing')).returnTo, '/');
  assert.equal(entryContext(place('/auth/browser/callback')).returnTo, '/');
  assert.equal(appReturn('/legacy'), null);
  assert.equal(appReturn('//evil.example/'), null);
  assert.equal(appReturn(`/settings/organization?tenant=${tenant}&return=/settings/billing`), null);
  assert.equal(appReturn(`/settings/organization?tenant=${tenant}&navigation=${'n'.repeat(43)}`).includes('navigation='), true);
  t.ok('returnTo は / と /settings/organization|billing（決まった問い合わせだけ）。/legacy・別オリジン・不正な値は / に落とす', true);

  // ストレージ: 組織・請求と同じ形（tenant 必須、theme・return・navigation だけ）。招待のリンクとは取り違えない
  assert.equal(entryContext(place(`/settings/storage?tenant=${tenant}&theme=dark`)).returnTo, `/settings/storage?tenant=${tenant}&theme=dark`);
  assert.equal(entryContext(place(`/settings/storage?tenant=${tenant}`)).settingsRoute, true);
  assert.equal(entryContext(place(`/settings/storage?tenant=${tenant}`)).joinTenant, null);
  assert.equal(entryContext(place(`/settings/storage?tenant=${tenant}`)).settingsTenant, tenant);
  assert.equal(entryContext(place('/settings/storage')).returnTo, '/');
  assert.equal(entryContext(place(`/settings/storage?tenant=${tenant}&extra=1`)).returnTo, '/');
  assert.equal(appReturn(`/settings/storage?tenant=${tenant}&navigation=${'n'.repeat(43)}`).includes('navigation='), true);
  t.ok('ストレージの設定の URL（/settings/storage?tenant=）も戻り先に使える。tenant が無い・知らない問い合わせは / に落とす', true);

  // アカウント・運営者の入口（account.pleiad.dev の /account・/admin の転送先）: 組織の指定も権限の問い合わせも要らず、theme だけ受ける
  assert.equal(entryContext(place('/settings/account')).returnTo, '/settings/account');
  assert.equal(entryContext(place('/settings/account?theme=dark')).returnTo, '/settings/account?theme=dark');
  assert.equal(entryContext(place('/settings/operator/accounts')).returnTo, '/settings/operator/accounts');
  assert.equal(entryContext(place('/settings/operator/tenant-billing?theme=light')).returnTo, '/settings/operator/tenant-billing?theme=light');
  assert.equal(entryContext(place('/settings/account')).settingsRoute, false);
  assert.equal(entryContext(place('/settings/account')).entryRoute, true);
  assert.equal(entryContext(place('/settings/operator/audit')).entryRoute, true);
  assert.equal(entryContext(place(`/settings/account?tenant=${tenant}`)).returnTo, '/');
  assert.equal(entryContext(place(`/settings/account?tenant=${tenant}`)).joinTenant, null);
  // 節の名前は Pleiad に持たない: 形（[a-z0-9-]+）が合えば通す。開くかどうかは契約に登録された項目で決まる（plus-settings-contract の試験）
  assert.equal(entryContext(place('/settings/operator/some-future-section')).returnTo, '/settings/operator/some-future-section');
  assert.equal(entryContext(place('/settings/operator/some-future-section')).entryRoute, true);
  for (const shape of ['/settings/operator/Audit', '/settings/operator/a_b', '/settings/operator/audit/x', '/settings/operator/', '/settings/operator/%61udit']) {
    assert.equal(entryContext(place(shape)).returnTo, '/', shape);
    assert.equal(entryContext(place(shape)).entryRoute, false, shape);
  }
  assert.equal(entryContext(place('/settings/operator')).entryRoute, false);
  assert.equal(entryContext(place('/')).entryRoute, false);
  assert.equal(appReturn('/settings/account?theme=dark&x=1'), null);
  assert.equal(appReturn('/settings/operator/audit', { settings: false }), null);
  assert.equal(appReturn('/settings/account/'), '/settings/account/');
  t.ok('/settings/account・/settings/operator/<節> は returnTo にできる（theme だけ。組織の招待のリンクには使わない）。節は形だけ見て名前は持たない。形が合わない節・別の問い合わせは / に落とす', true);
  const entryUrl = '/settings/account?theme=dark';
  const entered = await run({ url: entryUrl });
  assert.equal(entered.result.session, signedIn);
  assert.deepEqual(entered.calls, []);
  const operatorEntered = await run({ url: '/settings/operator/audit' });
  assert.equal(operatorEntered.result.session, signedIn);
  assert.deepEqual(operatorEntered.calls, []);
  t.ok('ログイン済みのアカウント・運営者の入口では、権限の問い合わせ（/session/navigation）を呼ばず、そのまま通常の画面を始める', true);
  const entryLost = await run({ url: entryUrl, outcome: fail(401) });
  assert.deepEqual(logins(entryLost), [{ passive: true, returnTo: entryUrl }]);
  assert.deepEqual(entryLost.calls.filter(call => call.path === '/session/navigation'), []);
  const operatorLost = await run({ url: '/settings/operator/accounts', outcome: fail(401), memory: new Map([[passiveKey, '999999']]) });
  assert.equal(operatorLost.last.kind, 'login');
  await operatorLost.last.login();
  assert.deepEqual(logins(operatorLost), [{ passive: false, returnTo: '/settings/operator/accounts' }]);
  t.ok('ログアウト中にアカウント・運営者の URL へ来たら、その URL を returnTo にして黙ってログインする（手動のログインでも同じ）', true);

  // transport: 入口は 401 を quiet で受ける（読み直さない）。通常の読み込みは今までどおり 1 回だけ読み直す。契約は変わらない
  const release = 'a'.repeat(64);
  const startup = `/_app/releases/${release}/startup.json`;
  const memory = new Map();
  const storage = { getItem: key => memory.get(key) ?? null, setItem: (key, value) => memory.set(key, value) };
  let reloads = 0;
  let reply = () => json(401, { error: { code: 'unauthorized' } });
  const sent = [];
  const send = async (path, init = {}) => {
    sent.push({ path, init });
    return path === startup ? json(200, { release, api: { browser: 1 } }) : reply();
  };
  const make = () => createPlusBrowserTransport(startup, { search: '' }, send, { reload: () => { reloads += 1; }, storage: () => storage });
  const quiet = await make().loadSession({ quiet: true }).then(() => null, error => error);
  assert.equal(quiet.status, 401);
  assert.equal(reloads, 0);
  const loud = await make().loadSession().then(() => null, error => error);
  assert.equal(loud.status, 401);
  assert.equal(reloads, 1);
  t.ok('loadSession({ quiet: true }) は 401 でも読み直さない（通常は今までどおり 1 回）', true);
  reply = () => json(403, { error: { code: 'not_plus', message: 'no' } });
  const refused = await make().loadSession({ quiet: true }).then(() => null, error => error);
  assert.equal(refused.status, 403);
  assert.equal(refused.reason, 'not_plus');
  assert.equal(refused.code, 'FORBIDDEN');
  reply = () => json(200, { csrf: 'x', appApi: { browser: 1 }, tenants: [{ id: tenant, kind: 'personal', own: true }] });
  const loaded = await make().loadSession({ quiet: true });
  assert.equal(loaded.tenant.id, tenant);
  assert.equal(loaded.account.csrf, 'x');
  const browser = make();
  const account = { ...loaded.account, accountId: 'one', personalAccess: { mode: 'read_only' } };
  reply = () => json(200, account);
  const original = await browser.loadSession({ quiet: true });
  reply = () => json(200, { ...account, accountId: 'two', personalAccess: { mode: 'active' } });
  t.ok('別の人の契約では再開しない', !await browser.refreshPersonalAccess() && original.account.personalAccess.mode === 'read_only');
  reply = () => json(200, { ...account, personalAccess: null });
  t.ok('契約の再開は開き直さず接続にも反映する', await browser.refreshPersonalAccess() && !original.account.personalAccess);
  // ワークスペースの名前を変えた・組織をつくったあと: 一覧だけを新しくし、今のワークスペースは同じ物のまま。失敗・別の人・今のものが無い答えでは変えない
  const listed = make();
  const named = (name, ...more) => [{ id: tenant, kind: 'organization', role: 'owner', name }, ...more];
  const before = { ...loaded.account, uid: 'one', displayName: '前の名前', tenants: [{ ...named('前の組織')[0], deleteAt: '2027-01-01' }] };
  reply = () => json(200, before);
  const remembered = await listed.loadSession({ quiet: true });
  const current = remembered.tenant;
  for (const [label, refusal] of [
    ['別の人', json(200, { ...before, uid: 'two', tenants: named('別の人の組織') })],
    ['今のワークスペースが無い', json(200, { ...before, tenants: [{ id: workspace, name: '別' }] })],
    ['契約の違う Plus', json(200, { ...before, appApi: { browser: 2 }, tenants: named('違う契約') })],
  ]) {
    reply = () => refusal;
    assert.equal(await listed.refreshTenants(), false, label);
  }
  reply = () => json(503, {});
  await assert.rejects(listed.refreshTenants());
  reply = () => json(401, {});
  await assert.rejects(listed.refreshTenants());
  assert.equal(reloads, 1);
  assert.deepEqual(remembered.account.tenants, before.tenants);
  reply = () => json(200, { ...before, displayName: '別の窓の名前', tenants: named('新しい組織', { id: workspace, name: 'つくった組織' }) });
  assert.equal(await listed.refreshTenants(), true);
  assert.equal(remembered.tenant, current);
  assert.equal(remembered.account.tenants[0], current);
  assert.deepEqual([current.name, current.deleteAt, remembered.account.displayName], ['新しい組織', undefined, '前の名前']);
  assert.deepEqual(remembered.account.tenants.map(item => item.name), ['新しい組織', 'つくった組織']);
  t.ok('ワークスペースの一覧だけを取り直す。失敗・401・別の人の答えでは今の一覧のままで、読み直さない', true);
  const sessionInit = sent.filter(request => request.path === '/session').at(-1).init;
  assert.equal('X-Pleiad-Personal-Access' in (sessionInit.headers ?? {}), false);
  t.ok('失敗にサーバーの理由（reason）を載せ、起動の契約（manifest・account・tenant）は変えず、/session に互換の印を付けない', true);

  // 起動の順（v0.49.1-beta.2 の不具合）: 入口より先に、左の列のワークスペースの切り替えが client を読み、quiet でない loadSession を呼ぶ
  // （web/ui/entry.tsx の useWorkspaceClient → web/client-wire/frame.mjs の deletionScheduled）。入口の判定までは待たせる
  await startupOrder(t);
}

async function startupOrder(t) {
  const release = 'b'.repeat(64);
  const startup = `/_app/releases/${release}/startup.json`;
  const account = { csrf: 'x', appApi: { browser: 1 }, pagesEnabled: true, tenants: [{ id: tenant, kind: 'personal', own: true }] };
  /** signedIn: /session が通るか。expired: ログインの後の読み込みが 401 になるか */
  function boot({ signedIn, expired = false, memory = new Map() }) {
    const sessionStorage = { getItem: key => memory.get(key) ?? null, setItem: (key, value) => memory.set(key, value) };
    const calls = [];
    let reloads = 0;
    const unauthorized = () => json(401, { error: { code: 'unauthorized' } });
    const plusBrowser = createPlusBrowserTransport(startup, { search: '' }, async path => {
      calls.push(path);
      if (path === startup) return json(200, { release, api: { browser: 1 } });
      if (path === '/session') return signedIn ? json(200, account) : unauthorized();
      return expired ? unauthorized() : json(200, { workspace_id: workspace });
    }, { entrance: true, reload: () => { reloads += 1; }, storage: () => sessionStorage, workspaceStorage: () => undefined });
    // 入口より先に走る部品（ページの client の読み込み口）
    const early = plusBrowser.loadSession();
    early.catch(() => {});
    const screens = [];
    const entrance = createPlusEntrance({ plusBrowser, location: place('/'), history: {}, storage: () => sessionStorage,
      fetch: async path => path === '/session/login' ? empty() : empty(404), present: screen => screens.push(screen) });
    return { plusBrowser, early, entered: settle(entrance.enter()), screens, calls, memory, reloads: () => reloads };
  }

  // ログアウト → / : 入口の判定（quiet）の 401 だけ。期限切れの印は付けず、読み直さず、「Sign in」の画面
  const out = boot({ signedIn: false, memory: new Map([[passiveKey, String(Date.now())]]) });
  assert.equal(await out.entered, 'pending');
  assert.equal(out.screens.at(-1).kind, 'login');
  assert.equal(out.reloads(), 0);
  assert.equal(out.memory.has('pleiad.plus.relogin'), false);
  assert.deepEqual(out.calls.filter(path => path === '/session'), ['/session']);
  assert.equal(await settle(out.early), 'pending');
  t.ok('ログアウトして / を開くと、入口より先の quiet でない読み込みは待ち、401 は入口だけが受けて「ログイン」の画面（期限切れの印も読み直しも無い）', true);

  // 黙ってのログインを試す起動（最初のログインの途中）でも、入口より先の読み込みが印を付けて読み直さない
  const passive = boot({ signedIn: false });
  assert.equal(await passive.entered, 'pending');
  assert.equal(passive.screens.at(-1).kind, 'login');
  assert.equal(passive.reloads(), 0);
  assert.equal(passive.memory.has('pleiad.plus.relogin'), false);
  t.ok('黙ってのログインを試す起動でも、入口より先の読み込みは 401 で読み直さない', true);

  // ログイン中: 入口がログインを確かめたら、待たせていた読み込みが同じ session で終わる
  const inside = boot({ signedIn: true });
  const { session } = await inside.entered;
  assert.equal(session.tenant.id, tenant);
  assert.equal((await inside.early).tenant.id, tenant);
  assert.deepEqual(inside.calls.filter(path => path === '/session'), ['/session']);
  await inside.plusBrowser.loadScope();
  t.ok('ログイン済みなら、入口の判定の後に待たせていた読み込みが始まり、/session は 1 回だけ読む', true);

  // ログイン中に 401（本当にセッションが切れた）: 今までどおり印を付けて 1 回読み直し、読み直した入口は「期限切れ」
  const lost = boot({ signedIn: true, expired: true });
  await lost.entered;
  const failed = await lost.plusBrowser.loadScope().then(() => null, error => error);
  assert.equal(failed.status, 401);
  assert.equal(lost.reloads(), 1);
  assert.equal(lost.memory.has('pleiad.plus.relogin'), true);
  const reopened = boot({ signedIn: false, memory: lost.memory });
  await reopened.entered;
  assert.equal(reopened.screens.at(-1).kind, 'expired');
  assert.equal(reopened.reloads(), 0);
  t.ok('ログイン中に 401 になったら、印を付けて 1 回だけ読み直し、読み直した入口は「セッションの期限が切れました」を出す', true);
}
