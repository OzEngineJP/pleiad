// 更新の後の起こし直し（relaunch.mjs）の印。本体（desktop/main.cjs）が置いて消し、保持役が読む。
// 本体が閉じる直前の同期の処理から呼ぶので、同期で書く。
const fs = require('node:fs');
const path = require('node:path');

const RELAUNCH_FILE = 'update-relaunch.json';

const relaunchMarkPath = dataDir => path.join(dataDir, RELAUNCH_FILE);

function armRelaunch({ dataDir, exe, version, installer, now = Date.now() }) {
  if (!exe || !version || !installer) throw new Error('relaunch mark needs exe, version and installer');
  // 見張りが書きかけを読まないように、書き終えてから名前を変える
  const file = relaunchMarkPath(dataDir);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify({ exe, version, installer, armedAt: now }));
  fs.renameSync(`${file}.tmp`, file);
}

/** 印を消す。自分が消せたときだけ true（起こす権利を 1 つにする） */
function clearRelaunch(dataDir) {
  try { fs.unlinkSync(relaunchMarkPath(dataDir)); return true; } catch { return false; }
}

module.exports = { relaunchMarkPath, armRelaunch, clearRelaunch };
