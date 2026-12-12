import { bootDesktop } from '../lib/group-6/desktop.mjs';
// main がサーバーを起こす前に safeStorage の鍵を一度取り出す（desktop/secret-bridge.cjs の warmSecretStorage・desktop/main.cjs の boot）。
// macOS のキーチェーンの確認で main が止まっても、サーバーの起動の待ち（60 秒）が走っていないようにする。Electron は起動しない
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { warmSecretStorage } = require('../../desktop/secret-bridge.cjs');

export const name = 'secret-warmup';
export const title = 'キーチェーンの確認をサーバーの起動の待ちより前に済ませる（safeStorage の鍵の取り出し）';

export default async function (t) {
  const calls = [];
  const ok = warmSecretStorage({ isEncryptionAvailable: () => true, encryptString: s => { calls.push('enc'); return Buffer.from(s); }, decryptString: b => { calls.push('dec'); return b.toString(); } });
  t.ok('鍵を一度取り出す（暗号化と復号を 1 回ずつ）', ok === true && calls.join(',') === 'enc,dec');
  const logs = [];
  const denied = warmSecretStorage({ isEncryptionAvailable: () => true, encryptString: () => { throw new Error('denied'); } }, { log: line => logs.push(line) });
  t.ok('拒否されても投げず、記録だけ残す', denied === false && logs.length === 1 && /denied/.test(logs[0]));
  t.ok('使えない起動では取り出さない', warmSecretStorage({ isEncryptionAvailable: () => false, encryptString: () => { throw new Error('x'); } }) === false);
  t.ok('safeStorage が無くても投げない', warmSecretStorage(undefined) === false);

  for (const linked of [false, true]) {
    const { bootSteps } = await bootDesktop({ linked });
    t.ok('鍵を一度取り出してから起動する', bootSteps[0] === 'secret-warm' && bootSteps.filter(x => x === 'secret-warm').length === 1 &&
      bootSteps.includes(linked ? 'chooseServer' : 'fork') && bootSteps.includes('wait'), bootSteps.join());
  }
}
