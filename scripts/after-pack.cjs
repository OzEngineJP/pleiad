// electron-builder.yml の afterPack。順番が大事なので 1 つにまとめる:
// agent-browser と署名済みの speech.exe（Windows x64）を置いた後で、実行場所の材料（公式の Node・manifest。agent-browser の SHA-256 も控える）を作る。
// macOS は node-pty の spawn-helper に実行権限を付ける（署名の前に。scripts/node-pty-mode.cjs）
const path = require('node:path');
const packAgentBrowser = require('./pack-agent-browser.cjs');
const { packSpeech } = require('./pack-speech.cjs');
const packRuntime = require('./pack-runtime.cjs');
const { fixSpawnHelperMode } = require('./node-pty-mode.cjs');

module.exports = async function afterPack(context) {
  if (context.electronPlatformName === 'win32') {
    // 7za 24.09 は ARM64 の実行ファイルを ARM64 フィルターで固め、nsis-resources 3.4.1（7-Zip 19.00）の展開器はそれを読めずに黙って落とす。
    // afterPack は app-*.7z を作る前の同じプロセスで走るので、両 CPU とも読める BCJ2 へ寄せる（明示された値は変えない）。
    process.env.ELECTRON_BUILDER_7Z_FILTER ??= 'BCJ2';
  }
  if (context.electronPlatformName === 'darwin') {
    fixSpawnHelperMode(path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources', 'app', 'node_modules'), { platform: 'darwin' });
  }
  await packAgentBrowser(context);
  await packSpeech(context);
  await packRuntime(context);
};
