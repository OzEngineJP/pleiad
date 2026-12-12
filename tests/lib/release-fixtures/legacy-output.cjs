const fs = require('node:fs');

// 標準出力以外への書き出しを試みたら、呼び出し側が例外を握りつぶしても失敗させる。
let wrote = false;
for (const api of [fs, fs.promises]) {
  for (const method of ['writeFile', 'writeFileSync', 'appendFile', 'appendFileSync', 'createWriteStream']) {
    if (api[method]) api[method] = () => { wrote = true; throw new Error('unexpected file output'); };
  }
}
const { runLegacySecrets } = require('../../../desktop/legacy-secrets.cjs');
void runLegacySecrets({
  app: { whenReady: async () => {}, exit: code => { process.exitCode = wrote ? 1 : code; } },
  guard: () => true,
  safeStorage: { isEncryptionAvailable: () => true, decryptString: () => 'fixture-value' },
});
