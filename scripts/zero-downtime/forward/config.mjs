// 「古い内部名の版 → 新しい内部名の版」のインストーラーの試験（Issue #134・PR-7w）の共通の部品。
// 試験用の 2 つの appId（古い内部名の版を模す old・新しい内部名の版を模す new）と、その場所・データの置き場。
// どれも本物の Pleiad（旧 jp.ply.desktop・新 dev.pleiad.desktop。インストール先 Programs\Ply・Programs\Pleiad）と、名前・場所・GUID が重ならない。
// 重ならないことは assertForwardIsolated() が毎回確かめ、重なれば投げる（本物のデータ・インストール先・固定には触れない）。
import os from 'node:os';
import path from 'node:path';
import { LOCAL, USER_INSTALL, assertIsolated, repoRoot, zdPaths } from '../stage1-7/lib.mjs';
import { NO_MATCH_GUID, REAL, REAL_GUID, guidOf } from '../revert/config.mjs';

export { NO_MATCH_GUID, REAL, REAL_GUID, guidOf };

const APPDATA = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
const PROGRAM_FILES = process.env.ProgramFiles || 'C:\\Program Files';
const HOME = path.join(LOCAL, 'pleiad-zdforward');

/** 本物の旧・新と同じく、古い版と新しい版のショートカットの名前は同じ（Ply → Pleiad ではどちらも「Pleiad」） */
export const SHORTCUT = 'ZdForward Link';
/** 旧い版のショートカットの名前が今の名前と違うときの試験用（変種 oldrename） */
export const SHORTCUT_LEGACY = 'ZdForward Legacy Link';

const app = (kind, appId, productName, packageName, version) => ({
  kind, appId, guid: guidOf(appId), productName, packageName, version,
  exe: `${productName}.exe`,
  uninstaller: `Uninstall ${productName}.exe`,
  perUserDir: path.join(LOCAL, 'Programs', productName),
  perMachineDir: path.join(PROGRAM_FILES, productName),
  /** 試験で作るユーザーのデータ（インストール先の外。アンインストーラーが消してはいけない） */
  roaming: [path.join(APPDATA, productName), path.join(APPDATA, packageName)],
});

export const OLD = app('old', 'test.pleiad.zdforwardold', 'ZdForwardOld', 'zdforward-old', '1.0.0');
export const NEW = app('new', 'test.pleiad.zdforwardnew', 'ZdForwardNew', 'zdforward-new', '2.0.0');
export const TEST = {
  home: HOME, ...zdPaths(HOME),
  /** 旧い版を入れる、既定とは違う場所（引き継がれることを見る） */
  chosenDir: path.join(LOCAL, 'zdforward-chosen', 'Pleiad Chosen'),
  /** 新しい版を /D= で入れる場所 */
  explicitDir: path.join(LOCAL, 'zdforward-explicit', 'Pleiad Explicit'),
  /** 試験用の「タスクバーの固定」のフォルダー（本物の User Pinned\TaskBar ではない。試験のビルドだけ PLEIAD_TEST_PIN_DIR で差し替える） */
  pinDir: path.join(HOME, 'pins'),
};

export const work = (name = 'forward') => path.resolve(repoRoot, 'temporary', name);

/** 本物の Pleiad（旧・新の両方のインストール先・appId）と重ならないことを確かめる。重なれば投げる */
export function assertForwardIsolated() {
  const realNew = { ...USER_INSTALL, installDir: path.join(LOCAL, 'Programs', 'Pleiad'), appId: REAL.newAppId };
  for (const a of [OLD, NEW]) {
    const zd = { appId: a.appId, installDir: a.perUserDir, home: HOME, port: 17422 };
    assertIsolated(zd, USER_INSTALL);
    assertIsolated(zd, realNew);
  }
  for (const p of [TEST.chosenDir, TEST.explicitDir, TEST.pinDir]) {
    for (const real of [USER_INSTALL.installDir, realNew.installDir]) {
      if (path.resolve(p).toLowerCase().startsWith(path.resolve(real).toLowerCase())) throw new Error(`a test path is inside a real install dir: ${p}`);
    }
    if (!/zdforward/i.test(p)) throw new Error(`a test path does not carry the test name: ${p}`);
  }
  const guids = [OLD.guid, NEW.guid];
  if (guids.some(g => g === REAL_GUID.old || g === REAL_GUID.new)) throw new Error('a test GUID equals a real Pleiad GUID');
  if (new Set(guids).size !== 2) throw new Error('the test GUIDs are not distinct');
  return { old: OLD.guid, new: NEW.guid };
}
