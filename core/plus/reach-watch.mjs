// Plus のホストの一覧を読み直させるきっかけを知らせる（画面の web/workspace-host-gate.mjs は、この知らせで読み直す）。
// 起動の直後の workspaceHosts は、ログインの読み込み前・個人のワークスペースの取得失敗・host-catalog が届かない、のどれかで
// Plus のホストの無い答えになる。
//
// 知らせるのは次の 2 つ。同じ人のまま状態が変わらない間（定期のアカウントの読み直し・アバターや表示名の更新）は知らせない。
//   - ログインの状態が決まった・変わった（loginKnown になった・サインインした・した人が替わった・ログアウトした）
//   - 届くようになった: サインインしていて、Plus へ届いていて（reachable）、アカウントを読めている（account）。
//     届かなくなって（reachable = false）また届いたとき、missed() の後に届いたときも、もう 1 回知らせる。

/**
 * @returns {((status: { loginKnown?: boolean, signedIn?: boolean, reachable?: boolean, account?: object | null, uid?: string | null }) => boolean) & { missed: () => void }}
 *   plusSession.onChange の status を渡す。一覧を読み直させるときだけ true。
 *   missed() は、一覧の読み取りが失敗したことを覚える（次に届いた時に知らせる）
 */
export function createPlusReachWatch() {
  let reachedUid = null;
  let login; // undefined = まだ分からない、null = サインアウト、それ以外はサインインしている人
  const watch = status => {
    const next = status?.loginKnown === false ? undefined : status?.signedIn ? status.uid ?? null : null;
    const changed = next !== undefined && next !== login;
    login = next;
    const uid = status?.signedIn && status.reachable && status.account && status.uid ? status.uid : null;
    const reached = uid !== null && uid !== reachedUid;
    reachedUid = uid;
    return changed || reached;
  };
  watch.missed = () => { reachedUid = null; };
  return watch;
}
