// 「内部名を変えた版 → 戻した版」のインストーラーの試験（Issue #134・PR-4w）の共通の部品。
// 試験用の 2 つの appId（新しい内部名の版を模す new・古い内部名の版を模す old）と、その場所・データの置き場。
// どれも本物の Pleiad（旧 jp.ply.desktop・新 dev.pleiad.desktop。インストール先 Programs\Ply・Programs\Pleiad）と、名前・場所・GUID が重ならない。
// 重ならないことは assertRevertIsolated() が毎回確かめ、重なれば投げる（本物のデータ・インストール先には触れない）。
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { LOCAL, USER_INSTALL, assertIsolated, repoRoot, zdPaths } from '../stage1-7/lib.mjs';

const require = createRequire(import.meta.url);
const { UUID } = require('builder-util-runtime');

/** electron-builder が appId から GUID を作る名前空間（app-builder-lib の NsisTarget.js と同じ） */
const NS = UUID.parse('50e065bc-3134-11e6-9bab-38c9862bdaf3');
export const guidOf = appId => UUID.v5(appId, NS);

/** 本物の appId と、その GUID（build/installer.nsh の PLEIAD_NEW_GUID の既定と、旧版の GUID。tests/unit/windows-revert-installer.mjs が突き合わせる） */
export const REAL = { oldAppId: 'jp.ply.desktop', newAppId: 'dev.pleiad.desktop' };
export const REAL_GUID = { old: guidOf(REAL.oldAppId), new: guidOf(REAL.newAppId) };

const APPDATA = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
const PROGRAM_FILES = process.env.ProgramFiles || 'C:\\Program Files';
const HOME = path.join(LOCAL, 'pleiad-zdrevert');

const app = (kind, appId, productName, packageName, version) => ({
  kind, appId, guid: guidOf(appId), productName, packageName, version,
  exe: `${productName}.exe`,
  uninstaller: `Uninstall ${productName}.exe`,
  perUserDir: path.join(LOCAL, 'Programs', productName),
  perMachineDir: path.join(PROGRAM_FILES, productName),
  /** 試験で作るユーザーのデータ（インストール先の外。アンインストーラーが消してはいけない） */
  roaming: [path.join(APPDATA, productName), path.join(APPDATA, packageName)],
  shortcuts: [
    path.join(APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', `${productName}.lnk`),
    path.join(os.homedir(), 'Desktop', `${productName}.lnk`),
  ],
});

export const OLD = app('old', 'test.pleiad.zdrevertold', 'ZdRevertOld', 'zdrevert-old', '1.0.0');
export const NEW = app('new', 'test.pleiad.zdrevertnew', 'ZdRevertNew', 'zdrevert-new', '2.0.0');
export const TEST = { home: HOME, ...zdPaths(HOME), chosenDir: path.join(LOCAL, 'zdrevert-chosen', 'Pleiad Next') };
/** 実際の GUID に似せない、何にも当たらない GUID（「片付けの処理が無い旧版」の対照の組み立てに使う） */
export const NO_MATCH_GUID = '00000000-0000-5000-8000-000000000000';

export const work = (name = 'revert') => path.resolve(repoRoot, 'temporary', name);

/** 本物の Pleiad（旧・新の両方のインストール先・appId）と重ならないことを確かめる。重なれば投げる */
export function assertRevertIsolated() {
  const realNew = { ...USER_INSTALL, installDir: path.join(LOCAL, 'Programs', 'Pleiad'), appId: REAL.newAppId };
  for (const a of [OLD, NEW]) {
    const zd = { appId: a.appId, installDir: a.perUserDir, home: HOME, port: 17421 };
    assertIsolated(zd, USER_INSTALL);
    assertIsolated(zd, realNew);
  }
  const guids = [OLD.guid, NEW.guid];
  if (guids.some(g => g === REAL_GUID.old || g === REAL_GUID.new)) throw new Error('a test GUID equals a real Pleiad GUID');
  if (new Set(guids).size !== 2) throw new Error('the test GUIDs are not distinct');
  return { old: OLD.guid, new: NEW.guid };
}
