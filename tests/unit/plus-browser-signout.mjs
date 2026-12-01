import assert from 'node:assert/strict';
import { signOutPlus } from '../../web/plus-account.mjs';
import { createPlusBrowserTransport } from '../../web/transport.mjs';

export const name = 'plus-browser-signout';
export const title = 'Plus が配る画面のログアウトは CSRF 付きで終えて入口（または account の /logout）へ戻り、期限切れ（401）は 1 分に 1 回だけ読み直す';

export default async function (t) {
  const session = { account: { csrf: 'csrf-token-for-the-signed-in-session' } };
  const app = { loadSession: async () => session };
  const run = async status => {
    const calls = [];
    const left = [];
    const send = async (path, init) => {
      calls.push({ path, init });
      return new Response(null, { status });
    };
    const error = await signOutPlus(app, { fetch: send, leave: url => left.push(url) }).then(() => null, error => error);
    return { calls, left, error };
  };

  const ok = await run(204);
  assert.equal(ok.error, null);
  assert.equal(ok.calls.length, 1);
  assert.equal(ok.calls[0].path, '/session/logout');
  assert.equal(ok.calls[0].init.method, 'POST');
  assert.equal(ok.calls[0].init.headers['X-CSRF-Token'], session.account.csrf);
  assert.equal(ok.calls[0].init.credentials, 'same-origin');
  assert.equal(ok.calls[0].init.redirect, 'error');
  t.ok('セッションの CSRF トークンを付けて /session/logout を POST する', true);
  assert.deepEqual(ok.left, ['/']);
  t.ok('終えたら入口（/）へ戻る', true);

  // Plus が account 側のログインも外す道（X-Pleiad-Return）を返したら、入口の代わりにそこへ進む（http(s) だけ）
  const runReturn = async value => {
    const left = [];
    await signOutPlus(app, {
      fetch: async () => new Response(null, { status: 204, headers: value ? { 'X-Pleiad-Return': value } : {} }),
      leave: url => left.push(url),
    });
    return left;
  };
  assert.deepEqual(await runReturn('https://account.pleiad.dev/logout'), ['https://account.pleiad.dev/logout']);
  assert.deepEqual(await runReturn(''), ['/']);
  assert.deepEqual(await runReturn('javascript:alert(1)'), ['/']);
  assert.deepEqual(await runReturn('not a url'), ['/']);
  t.ok('X-Pleiad-Return があれば（http(s) のみ）そこへ進み、無い・不正なときは入口へ戻る', true);

  const expired = await run(401);
  assert.equal(expired.error, null);
  assert.deepEqual(expired.left, ['/']);
  t.ok('すでにログインが切れていても（401）入口へ戻る', true);

  const refused = await run(403);
  assert.equal(refused.error.status, 403);
  assert.deepEqual(refused.left, []);
  t.ok('終えられなかったとき（403・500 など）は入口へ戻さない', true);

  // 入口がホストの接続を持つときは、セッションを終える前に接続と束を消す。消せなくてもログアウトは終える
  const order = [];
  await signOutPlus(app, {
    fetch: async () => { order.push('logout'); return new Response(null, { status: 204 }); },
    leave: () => order.push('leave'), beforeLogout: async () => { order.push('clear'); },
  });
  assert.deepEqual(order, ['clear', 'logout', 'leave']);
  t.ok('ホストの接続と束を消してから /session/logout を送る', true);
  const failing = [];
  const logged = [];
  const original = console.error;
  console.error = error => logged.push(error.message);
  try {
    await signOutPlus(app, {
      fetch: async () => { failing.push('logout'); return new Response(null, { status: 204 }); },
      leave: () => failing.push('leave'), beforeLogout: async () => { throw new Error('cache busy'); },
    });
  } finally { console.error = original; }
  assert.deepEqual(failing, ['logout', 'leave']);
  assert.deepEqual(logged, ['cache busy']);
  t.ok('束を消せなくてもログアウトは終える（失敗は console に出す）', true);

  let sent = false;
  const broken = await signOutPlus({ loadSession: async () => { throw new Error('offline'); } }, {
    fetch: async () => { sent = true; return new Response(null, { status: 204 }); }, leave: () => {},
  }).then(() => null, error => error);
  assert.equal(broken.message, 'offline');
  assert.equal(sent, false);
  t.ok('セッションを読めないときは何も送らない', true);

  // ログインの期限切れ（401）: 入口が黙ってログインし直して戻してくれるので、画面は 1 回だけ読み直す。
  // 読み直したあとも 401 のとき（ログアウト直後など）に繰り返さないよう、1 分の間は見送る。
  const startup = `/_app/releases/${'a'.repeat(64)}/startup.json`;
  const memory = new Map();
  const storage = { getItem: key => memory.get(key) ?? null, setItem: (key, value) => memory.set(key, value) };
  let status = 401;
  let reloads = 0;
  const transport = createPlusBrowserTransport(startup, { search: '' }, async () => new Response('{}', { status }), {
    reload: () => { reloads += 1; }, storage: () => storage,
  });
  const attempt = () => transport.loadSession().then(() => null, error => error);
  const first = await attempt();
  assert.equal(first.status, 401);
  assert.equal(reloads, 1);
  t.ok('401 のときは失敗を返しつつ、画面を 1 回読み直す', true);
  await attempt();
  assert.equal(reloads, 1);
  t.ok('直後にまた 401 でも読み直さない（ループしない）', true);
  const realNow = Date.now;
  Date.now = () => realNow() + 61_000;
  try { await attempt(); } finally { Date.now = realNow; }
  assert.equal(reloads, 2);
  t.ok('1 分たてば、また 1 回だけ読み直す', true);
  status = 403;
  memory.clear();
  await attempt();
  assert.equal(reloads, 2);
  t.ok('401 以外の失敗では読み直さない', true);
  status = 401;
  const noStorage = createPlusBrowserTransport(startup, { search: '' }, async () => new Response('{}', { status }), {
    reload: () => { reloads += 1; }, storage: () => { throw new Error('denied'); },
  });
  assert.equal((await noStorage.loadSession().then(() => null, error => error)).status, 401);
  assert.equal(reloads, 2);
  t.ok('記録を使えない環境（sessionStorage が例外）では読み直さず、401 の失敗だけを返す', true);
}
