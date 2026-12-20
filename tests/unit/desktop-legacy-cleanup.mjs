// 内部名を変える前の版（Issue #134）が %LOCALAPPDATA% に残した更新の置き場の片付け（desktop/legacy-cleanup.cjs）。偽の fs で、消す・消さない条件を見る。
import { createRequire } from 'node:module';
import { win32 } from 'node:path';

export const name = 'desktop-legacy-cleanup';
export const title = '旧い更新の置き場の片付け: Windows だけ・今の置き場と同名なら消さない・無ければ何もしない・消せなくても投げない・データの置き場には触れない';

const require = createRequire(import.meta.url);
const { removeLegacyUpdaterCache, LEGACY_UPDATER_CACHE } = require('../../desktop/legacy-cleanup.cjs');

const LOCAL = 'C:\\Users\\u\\AppData\\Local';
const separateDir = LOCAL + '\\data';
const fakeFs = ({ exists = true, throws = false } = {}) => {
  const calls = { exists: [], rm: [] };
  return {
    calls,
    lstatSync: () => ({}),
    realpathSync: file => file.replaceAll('\\', '/'),
    existsSync: p => { calls.exists.push(p); return exists; },
    rmSync: (p, o) => { calls.rm.push({ p, o }); if (throws) throw new Error('EBUSY'); },
  };
};

export default async function (t) {
  t.ok('旧い置き場の名前は agent-host-updater（旧い package.json の name から作られた名前）', LEGACY_UPDATER_CACHE === 'agent-host-updater'); // legacy-name-ok
  {
    const fs = fakeFs();
    const { name: packageName } = require('../../package.json');
    const lock = require('../../package-lock.json');
    t.ok('配布パッケージと依存関係の固定ファイルで名前が pleiad に揃う',
      packageName === 'pleiad' && lock.name === packageName && lock.packages[''].name === packageName);
    const removed = removeLegacyUpdaterCache({ platform: 'win32', userData: win32.join(LOCAL, 'settings'), dataDir: separateDir, env: { LOCALAPPDATA: LOCAL }, packageName, fs });
    t.ok('置き場があれば、%LOCALAPPDATA%\\agent-host-updater だけを再帰で消す', removed === true && fs.calls.rm.length === 1 && fs.calls.rm[0].p === `${LOCAL}\\${LEGACY_UPDATER_CACHE}` && fs.calls.rm[0].o.recursive === true, JSON.stringify(fs.calls.rm));
  }
  {
    const fs = fakeFs();
    const options = { platform: 'win32', userData: win32.join(LOCAL, 'settings'), dataDir: separateDir, env: { LOCALAPPDATA: LOCAL }, packageName: require('../../package.json').name, fs };
    const deferred = removeLegacyUpdaterCache({ ...options, migrationAction: 'retry-later' });
    t.ok('旧保存先の使用中や鍵の移動失敗で移行を保留したら、旧更新キャッシュを調べずに残す',
      deferred === false && fs.calls.exists.length === 0 && fs.calls.rm.length === 0);
    const removed = removeLegacyUpdaterCache({ ...options, migrationAction: 'moved' });
    t.ok('次の起動で移行に成功したら旧更新キャッシュだけを消す',
      removed === true && fs.calls.rm.length === 1 && fs.calls.rm[0].p === `${LOCAL}\\${LEGACY_UPDATER_CACHE}`);
  }
  {
    const cache = LOCAL + '\\' + LEGACY_UPDATER_CACHE;
    const alias = LOCAL + '\\alias';
    const options = { platform: 'win32', userData: win32.join(LOCAL, 'settings'), env: { LOCALAPPDATA: LOCAL }, packageName: require('../../package.json').name };
    const settings = fakeFs();
    settings.realpathSync = file => file.endsWith('Pleiad') ? win32.join(cache, 'settings').replaceAll('\\', '/') : file.replaceAll('\\', '/');
    t.ok('設定が旧キャッシュを指すときは消さない', !removeLegacyUpdaterCache({ ...options, fs: settings,
      dataDir: separateDir, userData: win32.join(LOCAL, 'Pleiad') }) && !settings.calls.rm.length);
    for (const [label, dataDir] of [
      ['旧キャッシュ配下', cache + '\\data'], ['旧キャッシュと同一', cache], ['旧キャッシュの親', LOCAL],
      ['保存先が不明', undefined],
    ]) {
      const fs = fakeFs();
      t.ok(label + 'なら削除しない', !removeLegacyUpdaterCache({ ...options, fs, dataDir }) && fs.calls.rm.length === 0);
    }
    const fs = fakeFs();
    fs.realpathSync = () => cache;
    t.ok('リンクを解決すると同じ場所なら削除しない',
      !removeLegacyUpdaterCache({ ...options, fs, dataDir: alias }) && fs.calls.rm.length === 0);
    fs.realpathSync = () => { throw new Error('EACCES'); };
    t.ok('実際の場所を判定できなければ削除しない',
      !removeLegacyUpdaterCache({ ...options, fs, dataDir: alias }) && fs.calls.rm.length === 0);
  }
  {
    const fs = fakeFs({ exists: false });
    t.ok('置き場が無ければ何もしない', removeLegacyUpdaterCache({ platform: 'win32', userData: win32.join(LOCAL, 'settings'), dataDir: separateDir, env: { LOCALAPPDATA: LOCAL }, packageName: 'pleiad', fs }) === false && fs.calls.rm.length === 0);
  }
  {
    // package.json の name がまだ agent-host の間は、今の更新の置き場と同じ名前なので消さない（生きた置き場を消さない）
    const fs = fakeFs();
    t.ok('今の更新の置き場と同じ名前（package.json の name がまだ旧いまま）なら消さない', removeLegacyUpdaterCache({ platform: 'win32', userData: win32.join(LOCAL, 'settings'), dataDir: separateDir, env: { LOCALAPPDATA: LOCAL }, packageName: 'agent-host', fs }) === false && fs.calls.exists.length === 0 && fs.calls.rm.length === 0); // legacy-name-ok
    t.ok('大文字小文字が違っても同じ名前として消さない', removeLegacyUpdaterCache({ platform: 'win32', userData: win32.join(LOCAL, 'settings'), dataDir: separateDir, env: { LOCALAPPDATA: LOCAL }, packageName: 'Agent-Host', fs }) === false && fs.calls.rm.length === 0); // legacy-name-ok
  }
  for (const platform of ['darwin', 'linux']) {
    const fs = fakeFs();
    t.ok(`${platform} では何もしない`, removeLegacyUpdaterCache({ platform, dataDir: separateDir, env: { LOCALAPPDATA: LOCAL }, packageName: 'pleiad', fs }) === false && fs.calls.exists.length === 0);
  }
  {
    const fs = fakeFs();
    t.ok('LOCALAPPDATA が無ければ何もしない', removeLegacyUpdaterCache({ platform: 'win32', userData: win32.join(LOCAL, 'settings'), dataDir: separateDir, env: {}, packageName: 'pleiad', fs }) === false && fs.calls.exists.length === 0);
  }
  {
    const fs = fakeFs({ throws: true });
    let result;
    let threw = false;
    try { result = removeLegacyUpdaterCache({ platform: 'win32', userData: win32.join(LOCAL, 'settings'), dataDir: separateDir, env: { LOCALAPPDATA: LOCAL }, packageName: 'pleiad', fs }); } catch { threw = true; }
    t.ok('消せなくても投げない（起動を止めない）', !threw && result === false);
  }
  {
    // 消す先は更新の置き場だけ。userData・データ置き場・実行場所（~/.pleiad など）や Programs 以下には触れない
    const fs = fakeFs();
    const appData = win32.dirname(LOCAL);
    removeLegacyUpdaterCache({ platform: 'win32', userData: win32.join(LOCAL, 'settings'), dataDir: separateDir, env: { LOCALAPPDATA: LOCAL, APPDATA: win32.join(appData, 'Roaming'), USERPROFILE: win32.dirname(appData) }, packageName: 'pleiad', fs });
    t.ok('触れるのは %LOCALAPPDATA% 直下の旧い置き場だけ（Roaming・Programs・ホームの下は触れない）', fs.calls.rm.every(c => c.p === `${LOCAL}\\${LEGACY_UPDATER_CACHE}`) && fs.calls.exists.every(p => p === `${LOCAL}\\${LEGACY_UPDATER_CACHE}`));
  }
}
