/**
 * 遅い履歴要求だけを 1 行で記録する。段階は重なる（transcript 内の read / extras など）。
 * 行には会話の id（sid）・始めた時刻（at）・渡した件数（n.served / n.total）を載せる。
 * 子と本体の会話を分け、slow-commands.log の history-open と時刻で突き合わせるため
 */
export function createLoadTiming({ sid, now = () => performance.now(), clock = () => Date.now(), log = line => console.log(line), threshold = 200 } = {}) {
  const started = now(), at = new Date(clock()).toISOString(), stages = {};
  let counts = null;
  const add = (stage, ms) => { stages[stage] = (stages[stage] ?? 0) + ms; };
  return {
    add,
    async run(stage, work) {
      const start = now();
      try { return await work(); } finally { add(stage, now() - start); }
    },
    /** 返した件数（窓なら窓の中の件数）と、会話の全体の件数 */
    note({ served, total } = {}) {
      counts = { ...(Number.isFinite(served) ? { served } : {}), ...(Number.isFinite(total) ? { total } : {}) };
    },
    finish(mode) {
      const total = now() - started;
      if (total >= threshold) log(`  [loadSession] ${JSON.stringify({ at, ...(sid ? { sid } : {}), mode, totalMs: Math.round(total),
        ...(counts && Object.keys(counts).length ? { n: counts } : {}),
        ...Object.fromEntries(Object.entries(stages).map(([key, ms]) => [key, Math.round(ms)])) })}`);
    },
  };
}
