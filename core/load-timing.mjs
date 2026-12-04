/**
 * 遅い履歴要求だけを 1 行で記録する。段階は重なる（transcript 内の read / extras など）。
 * 行には会話の id（sid）・バックエンド（backend）・読み方（read）・始めた時刻（at）・渡した件数（n.served / n.total）を載せる。
 * 子と本体の会話を分け、slow-commands.log の history-open と会話の id・時刻で突き合わせるため。
 * 中身（本文・プロンプト・パス）は載せない。id・数・読み方の名前だけ
 *
 * 読み方は、読んだ側が段の名前 `read.<読み方>` で申告する（ms は読みにかかった時間）:
 *   tail  … 末尾だけ読んだ（Codex の readTail。起点が合った）
 *   full  … 全部読んだ（readTail が無い、または起点が合わず全部に戻った）
 *   cache … メモリの写しから返した（Devin・Grok）
 *   cli   … CLI を起こして session/load で読んだ（Devin・Grok）
 *   saved … ネイティブを読まず、Pleiad の保存分だけで返した
 * 重なるとき（Devin は full と cli）は、より具体的な cli > cache > tail > full > saved の先頭を `read` に出す
 */
export const READ_MODES = ['cli', 'cache', 'tail', 'full', 'saved'];

export function createLoadTiming({ sid, now = () => performance.now(), clock = () => Date.now(), log = line => console.log(line), threshold = 200 } = {}) {
  const started = now(), at = new Date(clock()).toISOString(), stages = {};
  let counts = {}, backend = null;
  const add = (stage, ms) => { stages[stage] = (stages[stage] ?? 0) + ms; };
  return {
    add,
    async run(stage, work) {
      const start = now();
      try { return await work(); } finally { add(stage, now() - start); }
    },
    /** 返した件数（窓なら窓の中の件数）・会話の全体の件数・バックエンドの id。呼んだ分だけ上書きし、残りは前のまま */
    note({ served, total, backend: id } = {}) {
      if (Number.isFinite(served)) counts.served = served;
      if (Number.isFinite(total)) counts.total = total;
      if (typeof id === 'string' && id) backend = id;
    },
    finish(mode) {
      const total = now() - started;
      if (total >= threshold) {
        const read = READ_MODES.find(name => `read.${name}` in stages);
        log(`  [loadSession] ${JSON.stringify({ at, ...(sid ? { sid } : {}), ...(backend ? { backend } : {}), mode, ...(read ? { read } : {}), totalMs: Math.round(total),
          ...(Object.keys(counts).length ? { n: counts } : {}),
          ...Object.fromEntries(Object.entries(stages).map(([key, ms]) => [key, Math.round(ms)])) })}`);
      }
    },
  };
}
