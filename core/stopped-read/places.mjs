// 止まったホストの正本（bot・状態の見出しなど）を読む。PC の中の置き場（place.db）と写し（place-mirror.db）を scratchDir へ写してから、
// 本体と同じ開き方（core/place/index.mjs）で開く。元のデータ置き場には書かない。置き場が中継側なら、手元に残した写しの中身が返る。
import fs from 'node:fs';
import path from 'node:path';
import { openPlaces } from '../place/index.mjs';

const FILES = ['place.db', 'place-mirror.db'];

/**
 * @param {string} dataDir
 * @param {{ scratchDir: string, copyFile: (from: string, to: string) => boolean }} o copyFile は無ければ false を返す。scratchDir はデータ置き場の外
 */
export async function openStoppedPlaces(dataDir, { scratchDir, copyFile }) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(scratchDir), 'pleiad-ro-place-'));
  const cleanup = () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 掃除だけ */ } };
  let places;
  try {
    for (const name of FILES) for (const suffix of ['', '-wal']) copyFile(path.join(dataDir, name + suffix), path.join(dir, name + suffix));
    places = await openPlaces({ dataDir: dir, onError: () => {} });
  } catch (error) {
    cleanup();
    throw error;
  }
  let released = false;
  return {
    of: places.of,
    all: places.all,
    release() {
      if (released) return;
      released = true;
      try { places.close(); } catch { /* 閉じるだけ */ }
      cleanup();
    },
  };
}
