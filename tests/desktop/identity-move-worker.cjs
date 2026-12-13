// tests/desktop/identity-move.cjs が本物の Electron で起動する側。役割は IM_ROLE で決める。
//   enc   旧い名前・旧い場所（IM_NAME・IM_UD）で safeStorage に暗号化して IM_FILE に書く（今の配布版の代わり）
//   lock  IM_UD でロックを取り、取れたら 1 行 {"op":"lock","got":true} を出して、親に kill されるまで持つ（旧い版が動いている状態の代わり）
//   move  desktop/identity-move.cjs で userData を移し、新しい場所のロックを取り、IM_FILE を復号して結果を 1 行の JSON で出す
// Pleiad 本体のデータ置き場には触らない（場所は全部、親が渡す一時のフォルダー）。
require('../lib/source-read-guard.cjs');
if (process.platform !== 'win32' || !process.env.IM_APPDATA || !process.env.IM_APPDATA.trim()) {
  process.stderr.write('identity-move-worker.cjs requires win32 and IM_APPDATA\n');
  process.exit(1);
}

const { app, safeStorage } = require('electron');
const fs = require('node:fs');
const { moveUserData } = require('../../desktop/identity-move.cjs');

const env = process.env;
/** lock の役が自分で終わるまでの上限 */
const HOLD_MAX_MS = 120_000;
const out = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
// app.exit は Local State を書かずに終わる。鍵を残すため、普通に終える
const finish = () => app.quit();

if (env.IM_ROLE === 'enc') {
  app.setName(env.IM_NAME);
  app.setPath('userData', env.IM_UD);
  app.whenReady().then(() => {
    try {
      fs.writeFileSync(env.IM_FILE, safeStorage.encryptString(`secret-${env.IM_NAME}`).toString('base64'));
      out({ op: 'enc', ok: true, available: safeStorage.isEncryptionAvailable() });
    } catch (error) { out({ op: 'enc', ok: false, error: String(error?.message ?? error) }); }
    finish();
  });
} else if (env.IM_ROLE === 'lock') {
  app.setName(env.IM_NAME);
  app.setPath('userData', env.IM_UD);
  const got = app.requestSingleInstanceLock();
  out({ op: 'lock', got, userData: app.getPath('userData') });
  if (!got) app.exit(0);
  else {
    app.on('second-instance', () => out({ op: 'second-instance' }));
    // 終わらせるのは親（kill）。標準入力を読み続ける形にすると、Windows では単一起動の窓が応答せず、ロックが効かなかった（実測）ので、
    // 親が死んだときの取り残し防止の上限だけを時間で持つ
    setTimeout(() => app.exit(0), HOLD_MAX_MS); // wait: 親が先に終わったときの取り残し防止の上限（通常は親が kill する）
  }
} else {
  app.setName('Pleiad');
  const result = moveUserData({ app, appData: env.IM_APPDATA, version: 'identity-move-test' });
  if (result.action === 'old-alive') { out({ op: 'move', result, note: 'old is alive; quit without touching anything' }); app.exit(0); }
  else {
    const newLock = app.requestSingleInstanceLock();
    app.on('second-instance', () => out({ op: 'second-instance' }));
    app.whenReady().then(() => {
      const report = { op: 'move', result, newLock, userData: app.getPath('userData') };
      try { report.plain = safeStorage.decryptString(Buffer.from(fs.readFileSync(env.IM_FILE, 'utf8'), 'base64')); }
      catch (error) { report.decryptError = String(error?.message ?? error); }
      out(report);
      finish();
    });
  }
}
