// ログイン切れで止まった返事の行（web/channels/post.mjs）。スレッドとチャンネル・DM の流れが同じ部品を使う。
//   loginExpiredOf(post) … 返事のない失敗で、切れた接続先の記録（Post.notice.kind: 'loginExpired'）がある投稿なら { backend, account, name }。
//                          そうでなければ null（返事のない失敗の判定は reply-excerpt.mjs の isTurnFailure と同じ）
//   createLoginExpired({ host, onChange, retry }) … その投稿の行の状態（waiting = ログイン中・resending = 送り直し中）を持つ。
//     ログインが切れている間は［やり直す］の代わりに［ログインし直す］を出し、押したスレッドのその返事だけ、ログインが済んだら送り直す（チャットと同じ）。
//     ほかの場所でログインし直した後は、切れていないので［やり直す］に戻る（post.mjs が host.accountExpired を見る）。
//     host: accountExpired(backend, account)・accountLogin(backend, account)・accountLoginCancel(backend, account)・conn.load(backend)（web/channels/index.mjs）
export const loginExpiredOf = (post) =>
  post?.state === 'failed' && Boolean(post.turn) && !post.failedWithBody && typeof post.failure === 'string' && !post.deletedAt
    && post.notice?.kind === 'loginExpired' && post.notice.loginExpired?.backend ? post.notice.loginExpired : null;

export function createLoginExpired({ host, onChange, retry }) {
  // 投稿の id → { phase: 'waiting' | 'resending', le }
  const states = new Map();
  // アカウントの一覧（切れているかの印）を読み終えた backend
  const loaded = new Set();
  const expired = (le) => { try { return Boolean(host.accountExpired?.(le.backend, le.account ?? '')); } catch { return false; } };
  const phase = (id) => states.get(id)?.phase ?? '';

  /** ［ログインし直す］: 設定 › 接続先 のその接続先のログインの手順を開き、この行を待ちにする */
  const start = (post) => {
    const le = loginExpiredOf(post);
    if (!le) return;
    states.set(post.id, { phase: 'waiting', le });
    onChange();
    try { host.accountLogin?.(le.backend, le.account ?? ''); } catch { /* 開けなければ押し直せる */ }
  };

  /** ［取り消す］: 待ちをやめる（ログインの流れも止められるなら止める） */
  const cancel = (post) => {
    const st = states.get(post.id);
    if (!st) return;
    states.delete(post.id);
    onChange();
    try { host.accountLoginCancel?.(st.le.backend, st.le.account ?? ''); } catch { /* 画面だけ戻す */ }
  };

  /** 投稿にログイン切れの失敗があれば、その backend のアカウントの一覧を読み直して描き直す（切れているかの印はサーバーの一覧にある） */
  async function warm(posts) {
    const backends = new Set();
    for (const p of posts ?? []) {
      const le = loginExpiredOf(p);
      if (le && !loaded.has(le.backend)) backends.add(le.backend);
    }
    if (!backends.size) return;
    let got = false;
    await Promise.all([...backends].map(async (b) => {
      try { await host.conn?.load?.(b); loaded.add(b); got = true; } catch { /* 読めなければ切れていない扱い（［やり直す］を出す） */ }
    }));
    if (got) onChange();
  }

  /**
   * 接続先の登録が変わった（ログインが済んだ・切れた）。一覧を読み直して描き直し、
   * 待っている行のうち接続先が切れていないものを、この行だけ送り直す（ほかのスレッドは送り直さない）
   */
  async function connChanged(posts) {
    loaded.clear();
    await warm(posts);
    for (const [id, st] of [...states]) {
      if (states.get(id) !== st || st.phase !== 'waiting' || expired(st.le)) continue;
      const next = { ...st, phase: 'resending' };
      states.set(id, next);
      onChange();
      try { await retry(id); } catch { /* 送れなければ元の行に戻す */ }
      if (states.get(id) === next) {
        // 送れたら行は新しい投稿に置き換わる。送れなかったら元の行に戻す（［やり直す］から押せる）
        states.delete(id);
        onChange();
      }
    }
  }

  return { expired, phase, start, cancel, warm, connChanged };
}
