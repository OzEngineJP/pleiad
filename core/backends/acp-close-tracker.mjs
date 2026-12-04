// 履歴を読むためだけに起こした ACP CLI の終了を、返事を待たせずに追う部品。
// 会話ごとに「終わりかけの close」を覚え、同じ会話で次に CLI を起こす前だけ待つ。
// サーバーの終了時は、まだ読みの途中のものにも close を始めて、終わるまで待つ。
export function createAcpCloseTracker({ label, log = console.error } = {}) {
  const entries = new Map();   // sessionId -> Set<{ closePromise, finish }>
  const setFor = id => {
    let set = entries.get(id);
    if (!set) entries.set(id, set = new Set());
    return set;
  };
  const drop = (id, entry) => {
    const set = entries.get(id);
    if (!set?.delete(entry)) return;
    if (!set.size) entries.delete(id);
  };
  return {
    /** 読みの CLI を登録する。返した関数を呼ぶと close を裏で始める（返事は待たない）。 */
    begin(id, client) {
      const entry = { closePromise: null, finish: null };
      entry.finish = () => {
        if (!entry.closePromise) {
          entry.closePromise = Promise.resolve().then(() => client.close());
          entry.closePromise.then(() => drop(id, entry), () => drop(id, entry));
          // i18n-ignore: 開発者向けのログ（画面には出ない）
          entry.closePromise.catch(error => log(`  ${label}: 履歴を読んだ CLI の終了に失敗:`, String(error?.message ?? error).slice(0, 300)));
        }
        return entry.closePromise;
      };
      setFor(id).add(entry);
      return entry.finish;
    },
    /** 同じ会話で次に CLI を起こす前に、終わりかけの close だけを待つ。失敗は begin の記録で出る。 */
    async wait(id) {
      const pending = [...entries.get(id) ?? []].map(entry => entry.closePromise).filter(Boolean);
      if (pending.length) await Promise.allSettled(pending);
    },
    /** サーバーの終了。読みの途中のものも close を始め、全部の終了を待つ。 */
    async shutdown() {
      for (;;) {
        const all = [...entries.values()].flatMap(set => [...set]);
        if (!all.length) return;
        for (const entry of all) entry.finish();
        await Promise.allSettled(all.map(entry => entry.closePromise).filter(Boolean));
      }
    },
  };
}
