// 止まったホストの正本（bot・チャンネル・状態の見出し）を読む。元のデータ置き場には書かない。
// 正本が移った後の形は、PC の中の置き場（place.db）と写し（place-mirror.db）を scratchDir へ写してから、本体と同じ開き方（core/place/index.mjs）で開く。
// 置き場が中継側なら、手元に残した写しの中身が返る。
// 正本が移る前の形のまま止まったホストは、返事に出る種類だけを前のファイルから読んで、今の形にする（変換は起動の時の作り変えと同じ
// core/place/first-run.mjs）。置き場は作らず、記憶・ToDo・ルーティンは読まない（止まっているホストの返事に出ず、記憶は大きいことがある）。
import fs from 'node:fs';
import path from 'node:path';
import { readOldItems } from '../place/first-run.mjs';
import { openPlaces } from '../place/index.mjs';
import * as bot from '../place/kinds/bot.mjs';
import * as heading from '../place/kinds/heading.mjs';

const FILES = ['place.db', 'place-mirror.db'];
// 返事に出る種類。記憶・ToDo・ルーティンは出ないので読み込まない（記憶は大きいことがある）
const KINDS = ['channel', 'bot', 'bot_host', 'heading'];
// チャンネル・bot・見出しの前の形のファイル。形式 6 の版には、組織の物を分けるファイル（*.workspaces.json）がまだ無い
const OLD = ['channels/index.json', 'bots.json', 'bots.workspaces.json', 'bots.memory-seeded', 'statuses.json', 'statuses.workspaces.json'];
// 持ち主が分からない形式の id。停止中の返事は、物がどのホストの物かを出さない
const SOME_HOST = 'a'.repeat(26);

/** 読んだ物を、core/place/index.mjs と同じ読み方で返す（読むだけ） */
function heldPlaces(fitted) {
  const viewOf = (items) => {
    const kinds = new Map();
    items.forEach(({ kind, id, data }, n) => {
      if (!kinds.has(kind)) kinds.set(kind, new Map());
      kinds.get(kind).set(id, { id, rev: n + 1, data });
    });
    return { list: kind => [...kinds.get(kind)?.values() ?? []], get: (kind, id) => kinds.get(kind)?.get(id) };
  };
  const views = new Map(fitted.map(([workspaceId, items]) => [workspaceId, viewOf(items)]));
  const none = viewOf([]);
  return {
    of: workspaceId => views.get(workspaceId) ?? none,
    all: kind => [...views].flatMap(([workspaceId, view]) => view.list(kind).map(item => ({ workspaceId, ...item }))),
    release() {},
  };
}

/**
 * @param {string} dataDir
 * @param {{ scratchDir: string, copyFile: (from: string, to: string) => boolean, before?: { ownerUid: string|null }|null }} o
 *   copyFile は無ければ false を返す。scratchDir はデータ置き場の外。before は、正本が移る前の形の時だけ
 */
export async function openStoppedPlaces(dataDir, { scratchDir, copyFile, before = null }) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(scratchDir), 'pleiad-ro-place-'));
  const cleanup = () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 掃除だけ */ } };
  const copy = name => {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    copyFile(path.join(dataDir, name), path.join(dir, name));
  };
  let places;
  try {
    if (before) {
      // ファイルは、読み手の関所（core/stopped-read/safe-fs.mjs）を通した写しを読む
      OLD.forEach(copy);
      const { fitted } = await readOldItems(dir, { hostId: SOME_HOST, ownerUid: before.ownerUid, kinds: [heading, bot], sets: false });
      cleanup();
      return heldPlaces(fitted);
    }
    for (const name of FILES) for (const suffix of ['', '-wal']) copy(name + suffix);
    places = await openPlaces({ dataDir: dir, kinds: KINDS, onError: () => {} });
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
