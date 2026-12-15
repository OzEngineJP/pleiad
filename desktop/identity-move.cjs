// userData の移動（#134 の名前の移行 D1。計画 §4.1）: 旧フォルダー → <appData>\Pleiad。
//
// mac は版 N+1 から、desktop/mac-migration.cjs の applyMacIdentity が main.cjs の先頭で呼ぶ（新 id の配布版だけ）。
// Windows も配布版の最初に呼ぶ。
//
// 決まり:
//   - 新しい場所が「出来上がっている」（Local State か pleiad-identity.json がある）なら、旧い場所には触れない。
//     旧い場所を使う設定（setPath）やロックを取ると、Chromium が旧いフォルダーを作り直してしまう。
//   - 旧い場所のロックを取れなければ、旧い版が動いている。何も移さない（呼び出し側は終わる。旧い版に second-instance が届く）。
//   - 移すのは fs.renameSync 1 回だけ。リンク（junction）は張らない（旧い版と新しい版が同時に同じデータで動いてしまう）。
//   - rename が失敗したら（Windows で中のファイルが開いている EPERM・EBUSY など）旧い場所のまま動き、次の起動でやり直す。データは失わない。
//   - 鍵（safeStorage）は userData の Local State と一緒に移るので、秘密の書き直しは要らない（Windows）。
//   - 最後のロック（新しい場所の requestSingleInstanceLock）は呼び出し側が取る。今の起動と同じ位置・同じ形。
const nodePath = require('node:path');
const nodeFs = require('node:fs');

const { OLD_USER_DATA_NAME: OLD_NAME, usesOldDataDir, overlapsData } = require('../core/paths.cjs');
const NEW_NAME = 'Pleiad';
const IDENTITY_FILE = 'pleiad-identity.json';
const RETRY_FILE = 'pleiad-move-retry.json';
const COMPLETE_MARKERS = ['Local State', IDENTITY_FILE];
/** 新しい場所に、旧い版（mac の橋）が先に置く物。これだけなら「中途半端」ではない（desktop/mac-bridge.cjs の BRIDGE_ENTRIES） */
const PRESERVED_ENTRIES = ['legacy-app', 'bridge'];

/** 新しい場所が「出来上がっている」か。空・ほかの物が作っただけのフォルダーは出来上がっていない */
function isComplete(fs, dir) {
  return COMPLETE_MARKERS.some((name) => fs.existsSync(nodePath.join(dir, name)));
}

/**
 * @param {object} deps
 * @param {{ setPath(name: string, value: string): void, requestSingleInstanceLock(): boolean, releaseSingleInstanceLock(): void }} deps.app Electron の app（試験では身代わり）
 * @param {string} deps.appData %APPDATA% など
 * @param {object} [deps.fs] node:fs（試験では差し替える）
 * @param {() => number} [deps.now]
 * @param {string} [deps.version] 印に書く版
 * @param {Array<() => string | null>} [deps.probes] 旧い場所を使っている物の確かめ（生きていれば理由の文字列を返す）。ロックのほかに、main-link・保持役など
 * @returns {{ action: 'use-new' | 'fresh' | 'moved' | 'old-alive' | 'retry-later', userData: string, reason?: string, code?: string, stray?: string }}
 *   use-new: 新しい場所を使う / fresh: どちらも無い（新しく入れた人）/ moved: 今回移した / old-alive: 旧い版が動いている（呼び出し側は終わる）/ retry-later: 移せず旧い場所を使う（次の起動でやり直す）
 */
function moveUserData(deps) {
  const fs = deps.fs ?? nodeFs;
  const now = deps.now ?? Date.now;
  const aside = setAsidePreserved({ fs, dir: nodePath.join(deps.appData, NEW_NAME), now });
  try { return moveUserDataInner(deps); } finally { restorePreserved({ fs, aside }); }
}

/**
 * 新しい場所に、mac の橋（desktop/mac-bridge.cjs）が置いた物だけがあるとき（旧い版が <appData>/Pleiad/legacy-app を作った）は、
 * 「ほかの物が作った中途半端なフォルダー」として脇へ置かない。一度どかして移しを済ませ、移した後に元の位置へ戻す
 */
function setAsidePreserved({ fs, dir, now }) {
  try {
    if (!fs.existsSync(dir) || isComplete(fs, dir)) return null;
    const entries = fs.readdirSync(dir);
    if (!entries.length || !entries.every((name) => PRESERVED_ENTRIES.includes(name))) return null;
    const holder = `${dir}.keep-${now()}`;
    fs.renameSync(dir, holder);
    return { dir, holder, entries };
  } catch { return null; }
}

function restorePreserved({ fs, aside }) {
  if (!aside) return;
  try {
    fs.mkdirSync(aside.dir, { recursive: true });
    for (const name of aside.entries) fs.renameSync(nodePath.join(aside.holder, name), nodePath.join(aside.dir, name));
    fs.rmdirSync(aside.holder);
  } catch { /* 戻せなければ <Pleiad>.keep-<時刻> に残る（橋は legacy-app が無いものとして案内に切り替わる） */ }
}

function moveUserDataInner({ app, appData, fs = nodeFs, now = Date.now, version = '', probes = [] }) {
  const oldDir = nodePath.join(appData, OLD_NAME);
  const newDir = nodePath.join(appData, NEW_NAME);
  const use = (dir) => { app.setPath('userData', dir); return dir; };

  // 2. 出来上がっていれば、旧い場所には触らない
  if (fs.existsSync(newDir) && isComplete(fs, newDir)) return { action: 'use-new', userData: use(newDir) };

  // 3. 新しい場所があるのに出来上がっていない（空・ほかの物が作った）: 名前を変えて脇へ置く。置けなければ移さずに旧い場所で動く（壊さない）
  let stray;
  if (fs.existsSync(newDir)) {
    stray = `${newDir}.stray-${now()}`;
    try { fs.renameSync(newDir, stray); } catch (error) {
      return fs.existsSync(oldDir)
        ? { action: 'retry-later', userData: use(oldDir), code: error?.code ?? 'UNKNOWN' }
        : { action: 'use-new', userData: use(newDir), code: error?.code ?? 'UNKNOWN' };
    }
  }

  // 4. 旧い場所が無ければ、新しい場所で始める（新しく入れた人）
  if (!fs.existsSync(oldDir)) return { action: 'fresh', userData: use(newDir), ...(stray ? { stray } : {}) };

  // 5. 旧い版が生きているか。旧い場所のロックが取れなければ動いている
  use(oldDir);
  if (!app.requestSingleInstanceLock()) return { action: 'old-alive', userData: oldDir, reason: 'lock', ...(stray ? { stray } : {}) };
  app.releaseSingleInstanceLock();
  for (const probe of probes) {
    const reason = probe();
    if (reason) return { action: 'old-alive', userData: oldDir, reason, ...(stray ? { stray } : {}) };
  }

  // 6. 移す。失敗したら旧い場所のまま動き、印を残して次の起動でやり直す
  try { fs.renameSync(oldDir, newDir); } catch (error) {
    const code = error?.code ?? 'UNKNOWN';
    try { fs.writeFileSync(nodePath.join(oldDir, RETRY_FILE), JSON.stringify({ code, at: new Date(now()).toISOString(), version })); } catch { /* 印が書けなくても旧い場所で動く */ }
    return { action: 'retry-later', userData: oldDir, code, ...(stray ? { stray } : {}) };
  }

  // 7・8. 新しい場所へ向け、移した印を書く（書けなくても、Local State があれば出来上がりとみなされる）
  use(newDir);
  try {
    fs.writeFileSync(nodePath.join(newDir, IDENTITY_FILE), JSON.stringify({ movedFrom: OLD_NAME, at: new Date(now()).toISOString(), version }));
    fs.rmSync(nodePath.join(newDir, RETRY_FILE), { force: true });
  } catch { /* 同上 */ }
  return { action: 'moved', userData: newDir, ...(stray ? { stray } : {}) };
}

// 旧設定の移動も新しい場所の一時退避も、指定先を巻き込むときは行わない。
function keepUserData({ app, appData, explicitData, fs = nodeFs }) {
  if (!explicitData) return null;
  const old = nodePath.join(appData, OLD_NAME);
  const current = nodePath.join(appData, NEW_NAME);
  if (!overlapsData(fs, old, explicitData) && !overlapsData(fs, current, explicitData)) return null;
  const userData = isComplete(fs, current) || !fs.existsSync(old) ? current : old;
  app.setPath('userData', userData);
  return userData;
}

function applyWindowsIdentity({ app, dataDir, explicitData, home }) {
  app.setName(NEW_NAME);
  const appData = app.getPath('appData');
  const kept = keepUserData({ app, appData, explicitData });
  if (kept) return { action: 'skipped', userData: kept };
  // 以前の保持役に引き継ぐ間は、ポートの記録と鍵も元の場所にそろえておく。
  const old = nodePath.join(appData, OLD_NAME);
  if (usesOldDataDir(dataDir, home) && nodeFs.existsSync(old) && !isComplete(nodeFs, nodePath.join(appData, NEW_NAME))) {
    app.setPath('userData', old);
    return { action: 'retry-later', userData: old };
  }
  return moveUserData({ app, appData, version: app.getVersion() });
}

module.exports = { applyWindowsIdentity, keepUserData, moveUserData, isComplete, PRESERVED_ENTRIES, OLD_NAME, NEW_NAME, IDENTITY_FILE, RETRY_FILE };
