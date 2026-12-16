// Plus に「届くようになった」瞬間を 1 回だけ知らせる（新しいチャットの作業場所の一覧を読み直させるきっかけ）。
// 起動の直後の workspaceHosts は、サインインの読み込み前・個人のワークスペースの取得失敗・host-catalog が届かない、のどれでも
// Plus のホストの無い答えになる。画面（web/workspace-host-gate.mjs）は個人では読み直さないので、届いた後に 1 回読み直させる必要がある。
//
// 「届いた」の定義: サインインしていて、Plus へ届いていて（reachable）、アカウントを 1 度読めている（account）。
// 同じ人のまま状態が変わらない間（5 分ごとのアカウントの読み直し・アバターや表示名の更新）は知らせない。
// 届かなくなって（reachable = false）また届いたとき・サインインし直したとき・別のアカウントに替わったときは、もう 1 回知らせる。

/**
 * @returns {(status: { signedIn?: boolean, reachable?: boolean, account?: object | null, uid?: string | null }) => boolean}
 *   plusSession.onChange の status を渡す。届くようになった（その人で初めて・届かなかった後に）ときだけ true
 */
export function createPlusReachWatch() {
  let reachedUid = null;
  return status => {
    const uid = status?.signedIn && status.reachable && status.account && status.uid ? status.uid : null;
    const reached = uid !== null && uid !== reachedUid;
    reachedUid = uid;
    return reached;
  };
}
