// core/server.mjs の中だけで、指定したファイルの読み取りを 1 回だけ止める（NODE_OPTIONS=--import=<このファイル>）。
// PLEIAD_HOLD_DIR の arm に書いた末尾を持つファイルを次に読もうとしたら、held を作って release ができるまで待つ（arm・release はテストが作る）。
// サーバー以外の node プロセスでは何もしない。tests/unit/server-context-remove-preparing.mjs が使う。
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const entry = String(process.argv[1] ?? '').replaceAll('\\', '/');
const dir = process.env.PLEIAD_HOLD_DIR;
if (dir && entry.endsWith('core/server.mjs')) {
  const hold = async file => {
    let suffix;
    try { suffix = fs.readFileSync(`${dir}/arm`, 'utf8'); } catch { return; }
    if (!String(file).replaceAll('\\', '/').endsWith(suffix)) return;
    fs.unlinkSync(`${dir}/arm`);
    fs.writeFileSync(`${dir}/held`, '');
    while (!fs.existsSync(`${dir}/release`)) await new Promise(resolve => setTimeout(resolve, 20));
  };
  for (const name of ['readFile', 'open']) {
    const original = fs.promises[name];
    fs.promises[name] = async function (file, ...rest) {
      await hold(file);
      return original.call(this, file, ...rest);
    };
  }
  syncBuiltinESMExports();
}
