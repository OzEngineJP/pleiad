// 新しいページ（親の無いもの）を置く場所の既定（'pc' = この PC、'plus' = Plus）を、ホストに覚えておく。
// 画面で選んだ置き場所と、AI がページを作るときの既定は、この 1 つを見る（端末ごとに食い違わない）。
// 秘密ではない（'pc' か 'plus' の 1 語だけ）。壊れたファイル・読めないファイルは「決めていない」として扱う。
import fs from 'node:fs';
import path from 'node:path';

const PLACES = new Set(['pc', 'plus']);

/**
 * @param {object} o
 * @param {string} [o.file] 保管するファイル（JSON。dataDir の下）。無ければ、この起動の間だけ覚える
 * @returns {{ get: () => 'pc' | 'plus' | undefined, set: (place: 'pc' | 'plus') => void }}
 */
export function createDefaultPlace({ file } = {}) {
  let cache; // 'pc' | 'plus' | null（ファイルを読んだあとの値。undefined は未読）

  function load() {
    if (cache !== undefined) return cache;
    if (!file) { cache = null; return cache; }
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      cache = PLACES.has(raw?.place) ? raw.place : null;
    } catch { cache = null; }
    return cache;
  }

  return {
    /** 決めていなければ undefined（呼ぶ側が、Plus を使える人は Plus、使えない人は PC にする） */
    get() { return load() ?? undefined; },
    set(place) {
      if (!PLACES.has(place)) throw new TypeError('Invalid place');
      cache = place;
      if (!file) return;
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const tmp = `${file}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify({ version: 1, place }) + '\n', 'utf8');
        fs.renameSync(tmp, file);
      } catch { /* 保管できなくても、この起動の間は選びを覚えている */ }
    },
  };
}
