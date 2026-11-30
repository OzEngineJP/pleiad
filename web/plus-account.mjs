/**
 * Plus が配る画面（ブラウザー版）のログインを終える。旧画面のアカウントのログアウトと同じ口（POST /session/logout。
 * CSRF のトークン付き。成功は 204）を呼び、セッションの Cookie が消えたあと入口（ログイン）へ戻る。
 * 入口は Plus が配る旧画面で、ログイン前の画面（Pleiad Plus にログイン）が出る。ホストの接続や保存はこの画面に無いので、消すものは無い。
 * @param {ReturnType<import('./transport.mjs').createPlusBrowserTransport>} app
 * @param {{ leave: (url: string) => void, fetch?: typeof fetch, beforeLogout?: () => Promise<unknown> }} options
 *   beforeLogout は、入口がホストの接続とキャッシュを持つとき、セッションを終える前に消す（接続を閉じ、保存したホストの束を消す）。
 *   消せなくてもログアウトは止めない（残るのは束だけで、セッションが残るほうが重い）。失敗は console に出す。
 */
export async function signOutPlus(app, { leave, fetch: send = globalThis.fetch.bind(globalThis), beforeLogout }) {
  const { account } = await app.loadSession();
  if (beforeLogout) await beforeLogout().catch(error => console.error(error));
  const response = await send('/session/logout', {
    method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    headers: { 'X-CSRF-Token': account.csrf },
  });
  // 401 は、別のタブなどで先にログインが切れていた場合。どちらも終えた状態なので入口へ戻る
  if (!response.ok && response.status !== 401) {
    throw Object.assign(new Error('Plus sign-out failed'), { status: response.status });
  }
  leave('/');
}
