// 止まったホストの DB を、元のデータ置き場に何も書かずに開く。pleiad.db・place.db・place-mirror.db のどれも、ここだけで開く。
// 正しく止まったホストには先行書き込みログ（-wal）が残らないので、元のファイルをそのまま読む。写すと、書き終わっていない分が
// コンテナーのメモリに数えられ、大きい DB では上限を超えて読み手が強制終了される。
// 中身のある -wal が残っている時だけ、一緒に scratchDir へ写して開く（immutable では -wal が読まれず、普通に開くと隣に -shm を作る）。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { openRaw } from '../db.mjs';
import { copyFileSafeSync, inspectFileSafeSync } from './safe-fs.mjs';

/**
 * @param {string} dataDir
 * @param {string} scratchDir データ置き場の外
 */
export function stoppedDbs(dataDir, scratchDir) {
  if (!scratchDir) throw new Error('stoppedDbs: scratchDir is required');
  let copies = null;
  function scratchOutside() {
    const scratch = fs.realpathSync(scratchDir);
    const rel = path.relative(fs.realpathSync(dataDir), scratch);
    if (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep)) {
      throw new Error('scratchDir must be outside the data directory');
    }
    return scratch;
  }
  return {
    /** 読むだけの接続。無ければ null。閉じるのは呼ぶ側 */
    open(name) {
      const scratch = scratchOutside();
      const file = path.join(dataDir, name), wal = `${file}-wal`;
      if (!inspectFileSafeSync(dataDir, file, Infinity)) return null;
      if (!inspectFileSafeSync(dataDir, wal, Infinity)?.size) return openRaw(file, { readOnly: true, location: `${pathToFileURL(file)}?immutable=1` });
      copies ??= fs.mkdtempSync(path.join(scratch, 'pleiad-ro-'));
      const copy = path.join(copies, name);
      copyFileSafeSync(dataDir, file, copy);
      copyFileSafeSync(dataDir, wal, `${copy}-wal`);
      return openRaw(copy, { readOnly: true });
    },
    /** 写しを消す。接続を閉じた後に呼ぶ */
    release() {
      if (copies) try { fs.rmSync(copies, { recursive: true, force: true }); } catch { /* 掃除だけ */ }
      copies = null;
    },
  };
}
