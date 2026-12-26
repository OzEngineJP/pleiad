// 止まったホストの正本（bot・状態の見出しなど）を読む。PC の中の置き場（place.db）と写し（place-mirror.db）を scratchDir へ写してから、
// 本体と同じ開き方（core/place/index.mjs）で開く。元のデータ置き場には書かない。置き場が中継側なら、手元に残した写しの中身が返る。
// 正本が移る前の形のまま止まったホストは、前のファイルを scratchDir へ写し、そこで本体と同じ作り変え（core/place/first-run.mjs）をして読む。
import fs from 'node:fs';
import path from 'node:path';
import { openItemStore } from '../../relay/items/sqlite.mjs';
import { DB_FILE } from '../db.mjs';
import { LISTED, OLD_FILES, writeOld } from '../place/first-run.mjs';
import { openPlaces } from '../place/index.mjs';

const FILES = ['place.db', 'place-mirror.db'];
const BEFORE = ['data-schema.json', DB_FILE, `${DB_FILE}-wal`, ...OLD_FILES];
// 持ち主が分からない形式の id。停止中の返事は、物がどのホストの物かを出さない
const SOME_HOST = 'a'.repeat(26);

/**
 * @param {string} dataDir
 * @param {{ scratchDir: string, copyFile: (from: string, to: string) => boolean, before?: { ownerUid: string|null }|null }} o
 *   copyFile は無ければ false を返す。scratchDir はデータ置き場の外。before は、正本が移る前の形の時だけ
 */
export async function openStoppedPlaces(dataDir, { scratchDir, copyFile, before = null }) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(scratchDir), 'pleiad-ro-place-'));
  const cleanup = () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 掃除だけ */ } };
  let places;
  try {
    const copy = name => {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      copyFile(path.join(dataDir, name), path.join(dir, name));
    };
    let teams = [];
    if (before) {
      BEFORE.forEach(copy);
      ({ teams } = await writeOld(dir, { hostId: SOME_HOST, ownerUid: before.ownerUid, openStore: file => openItemStore({ file, capBytes: Infinity }), kinds: LISTED }));
    } else for (const name of FILES) for (const suffix of ['', '-wal']) copy(name + suffix);
    places = await openPlaces({ dataDir: dir, teams, onError: () => {} });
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
