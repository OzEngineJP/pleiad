// ほかのホストのスレッドの「中断」: 確かめを開いた時に、そのホストから今の状態を読み直す部品（DOM を触らない）。
// ほかのホストのスレッドは、そのホストの知らせが画面に届かず（sessionId の無い channelThread は捨てられる）、開いたときの状態のまま古くなる。
// 古い印（ThreadState.liveSince）を付けて止めると、サーバーは「応答が替わった」と見て何も止めない。確かめを開くたびに、今の印を取り直す。

/**
 * そのホストのスレッドの今の印と、派生のスレッドを辿る索引（channels.threads）を読む。
 * 索引だけ読めなかったときは index: null（印は取れる。子の数は数えられないので出さない）。印が読めない・timeoutMs を過ぎたら reject
 * @param {{ invokeOn: (hostId: string, op: string, args: object) => Promise<any>, hostId: string, channelId: string, threadId: string, timeoutMs: number }} a
 * @returns {Promise<{ liveSince: Record<string, number>, index: Array<object> | null }>}
 */
export function readRemoteStop({ invokeOn, hostId, channelId, threadId, timeoutMs }) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), timeoutMs); });   // wait: 読めない・遅いホストを待ち続けない（過ぎたら呼び手が印なしで止める）
  const read = (async () => {
    const [page, index] = await Promise.all([
      invokeOn(hostId, 'channels.read', { channelId, threadId, limit: 1 }),
      (async () => invokeOn(hostId, 'channels.threads', { channelId, all: true }))().catch(() => null),
    ]);
    const fresh = (page?.threads ?? []).find((th) => th.threadId === threadId);
    if (!fresh) throw new Error('thread not found');
    return { liveSince: { ...(fresh.liveSince ?? {}) }, index: Array.isArray(index?.threads) ? index.threads : null };
  })();
  return Promise.race([read, timeout]).finally(() => clearTimeout(timer));
}

/**
 * channels.stopThread が何も止めなかった（stale: true）ときに出す知らせの文言の key。
 * 返ったスレッドの今の状態が working なら、応答が入れ替わった（もう一度押せば今の応答を止める）。そうでなければ、すでに終わっていた
 * @param {{ state?: string } | null | undefined} thread 返ったスレッド
 * @param {boolean} workingNow 返りに状態が無いときの代わり（画面が知っている今の状態）
 */
export function staleNoticeKey(thread, workingNow) {
  return (thread?.state ?? (workingNow ? 'working' : '')) === 'working' ? 'ui:interrupt.confirm.stale' : 'ui:interrupt.confirm.ended';
}
