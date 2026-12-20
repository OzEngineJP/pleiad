// 内部名を変える前の版（Issue #134）が %LOCALAPPDATA% に残した、もう使わない置き場の片付け。
// 消すのは更新の一時置き場（electron-updater のダウンロードの置き場）だけで、利用者のデータ（userData・データ置き場・実行場所）には触れない。
// 旧い置き場の名前は、旧い package.json の name から作られた <name>-updater。今の更新の置き場と同じ名前なら（package.json の name がまだ同じなら）消さない。
const { overlapsData } = require('../core/paths.cjs');
const nodeFs = require('node:fs');
const nodePath = require('node:path');

const LEGACY_UPDATER_CACHE = 'agent-host-updater'; // legacy-name-ok

/**
 * Windows の旧い更新の置き場を消す。戻り値は消したか。無い・今の置き場と同じ・消せなかったときは false（起動を止めない）
 * @param options.platform      process.platform
 * @param options.env           環境変数（LOCALAPPDATA を読む）
 * @param options.packageName   今の package.json の name（今の更新の置き場は <name>-updater）
 * @param options.dataDir       起動時に決めたデータの保存先
 * @param options.userData      Electron が現在使っている設定の保存先
 * @param options.migrationAction Windows の保存先の移行結果。再試行する間は旧い更新の置き場を残す
 * @param options.fs            試験では偽物
 */
function removeLegacyUpdaterCache({ platform = process.platform, env = process.env, packageName = '', dataDir, userData, migrationAction, fs = nodeFs } = {}) {
  if (platform !== 'win32' || !env?.LOCALAPPDATA || migrationAction === 'retry-later') return false;
  if (`${packageName}-updater`.toLowerCase() === LEGACY_UPDATER_CACHE) return false;
  const dir = nodePath.win32.join(env.LOCALAPPDATA, LEGACY_UPDATER_CACHE);
  try {
    if (!dataDir || !userData || !fs.existsSync(dir) || overlapsData(fs, dir, dataDir) || overlapsData(fs, dir, userData)) return false;
    fs.rmSync(dir, { recursive: true, force: true });
    return true;
  } catch { return false; }
}

module.exports = { removeLegacyUpdaterCache, LEGACY_UPDATER_CACHE };
