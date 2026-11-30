import assert from 'node:assert/strict';
import { signOutPlus } from '../../web/plus-account.mjs';

export const name = 'plus-browser-signout';
export const title = 'Plus が配る画面のログアウトは CSRF 付きで終え、入口へ戻る';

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
}
