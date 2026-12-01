// 実行場所の使用中の印（core/runtime-use.mjs）を、別のプロセスとして持つ試験用の子。
//   node tests/lib/runtime-lock-holder.mjs <root> <key> [drop | exit <合図のファイル> | legacy]
// 印を付けたら標準出力に `held` を 1 行出し、標準入力が閉じる（親が終わる・stdin を end する）まで持ち続ける。
// drop を付けると、外す関数を捨てて GC を回してから `held` を出す（core/server.mjs は戻り値を捨てる。GC で外れないことを見る）。
// exit を付けると、外す関数を捨て、標準入力が閉じたら process.exit する。後から足した exit の処理が合図のファイルを書いて 3 秒止まる
// （サーバーの終了の後片付けの代わり。その間に、印が exit で外れていて OS のハンドルの片付けを待たないことを見る）。
// legacy を付けると、前の版と同じ開き方（journal をファイルに置く。<印>-journal ができる）で印を持つ（新しい掃除が前の版の印を使用中と見て、
// その journal に触らないことを見る）。
import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import vm from 'node:vm';
import { markRuntimeInUse, runtimeLockFile } from '../../core/runtime-use.mjs';
import { loadSqlite } from '../../core/db.mjs';

const [root, key, mode, signal] = process.argv.slice(2);
let release = null;
if (mode === 'drop') {
  const marked = Boolean(markRuntimeInUse({ root, key }));
  v8.setFlagsFromString('--expose-gc');
  const gc = vm.runInNewContext('gc');
  for (let i = 0; i < 5; i++) { gc(); await new Promise(resolve => setTimeout(resolve, 20)); }
  console.log(marked ? 'held' : 'failed');
} else if (mode === 'exit') {
  const marked = Boolean(markRuntimeInUse({ root, key }));
  process.on('exit', () => {
    fs.writeFileSync(signal, 'exiting');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000);
  });
  console.log(marked ? 'held' : 'failed');
} else if (mode === 'legacy') {
  const file = runtimeLockFile(root, key);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const { DatabaseSync } = loadSqlite();
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout = 0');
  db.exec('PRAGMA locking_mode = EXCLUSIVE');
  db.exec('BEGIN EXCLUSIVE');
  db.exec('CREATE TABLE IF NOT EXISTS runtime_use (id INTEGER PRIMARY KEY CHECK (id = 1), pid INTEGER)');
  db.exec('COMMIT');
  globalThis.legacyDb = db;
  console.log(fs.existsSync(`${file}-journal`) ? 'held' : 'no-journal');
} else {
  release = markRuntimeInUse({ root, key });
  console.log(release ? 'held' : 'failed');
}
process.stdin.resume();
process.stdin.on('end', () => { release?.(); process.exit(0); });
