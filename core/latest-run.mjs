/**
 * 重ねずに 1 回ずつ集め、集めている間に頼まれたら、終わってから取り直して最後の 1 回だけを渡す。
 * 重ねて集めると、集めるのに定期便の間隔より長くかかったときに積み上がって、ますます遅くなる。
 *
 * poll（定期便）は、集めている最中なら何もしない（次の定期便が拾う）。
 * 取り直しは出来事で頼まれた回なので、deliver に渡す poll は false になる。
 * staleMs: 始めてからこの時間を過ぎた回は待たずに新しく集め、古い回の結果は捨てる（返ってこない 1 回で、その後ずっと渡せなくなるのを防ぐ）。
 */
export function latestRun({ collect, deliver, staleMs, now = Date.now }) {
  let current = null;
  return async ({ poll = false } = {}) => {
    if (current && now() - current.at < staleMs) { current.again ||= !poll; return; }
    const mine = current = { at: 0, again: false };
    try {
      let result;
      do {
        mine.at = now();
        mine.again = false;
        result = await collect();
        if (mine.again) poll = false;
      } while (mine.again && current === mine);
      if (current === mine) deliver(result, { poll });
    } finally { if (current === mine) current = null; }
  };
}
