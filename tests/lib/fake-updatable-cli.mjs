// `--version` と `update` だけを持つ偽の CLI（core/cli-update.mjs の試験）。本物の CLI には触れない。
// update は自分のファイルを新しい版で書き直す。動きは置き場の mode ファイルで決める:
//   ok      版を上げて正常に終わる
//   same    何も変えずに正常に終わる（更新できない入れ方の claude update と同じ）
//   denied  書けないことを告げて失敗する
//   busy    使用中のファイルを置き換えられずに失敗する（Windows の npm は EPERM も一緒に書く）
//   hang    孫のプロセスを起こして、どちらも終わらない
//   remove  実行ファイルを外したまま失敗する
//   wait    go ファイルが置かれるまで待ってから ok と同じことをする（wait-fail は戻さず失敗）
import fs from 'node:fs';
import path from 'node:path';

const body = (dir, exe, version, next, main) => `
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
const dir = ${JSON.stringify(dir)};
const args = process.argv.slice(2);
if (args[0] !== 'update' && args[0] !== '--version' && !${Boolean(main)}) process.exit(1);
if (args[0] === '--version') { console.log(${JSON.stringify(`${version} (fake)`)}); process.exit(0); }
${main ? `if (args[0] !== 'update') {
  fs.writeFileSync(path.join(dir, 'started'), '');
  await import(${JSON.stringify(main)});
} else {` : '{'}
fs.appendFileSync(path.join(dir, 'runs.jsonl'), JSON.stringify({ args, cwd: process.cwd(), env: Object.keys(process.env) }) + '\\n');
const mode = fs.readFileSync(path.join(dir, 'mode'), 'utf8');
if (mode === 'remove') {
  fs.unlinkSync(path.join(dir, ${JSON.stringify(exe)} + (process.platform === 'win32' ? '.cmd' : '')));
  process.exit(1);
}
if (mode === 'denied') { console.error('npm error code EACCES permission denied, mkdir'); process.exit(1); }
if (mode === 'busy') { console.error('npm error code EBUSY resource busy or locked; EPERM'); process.exit(1); }
if (mode === 'hang') {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'pids.json'), JSON.stringify([process.pid, child.pid]));
  setInterval(() => {}, 1000);
} else {
  while ((mode === 'wait' || mode === 'wait-fail') && !fs.existsSync(path.join(dir, 'go'))) await new Promise(resolve => setTimeout(resolve, 20));
  if (mode === 'wait-fail') process.exit(1);
  if (mode !== 'same') {
    const { writeUpdatableCli } = await import(${JSON.stringify(import.meta.url)});
    writeUpdatableCli(dir, ${JSON.stringify(exe)}, ${JSON.stringify(next)}, undefined, ${JSON.stringify(main)});
  }
  console.log('done');
}
}
`;

/** dir に偽の CLI を置く。next は update の後の版、main は update のほかの引数で起こす本体（偽の app-server など）。返り値は実行ファイルのパス */
export function writeUpdatableCli(dir, exe, version, next = version, main = null) {
  fs.mkdirSync(dir, { recursive: true });
  const script = path.join(dir, `${exe}-fake.mjs`);
  fs.writeFileSync(script, body(dir, exe, version, next, main));
  if (process.platform === 'win32') {
    const shim = path.join(dir, `${exe}.cmd`);
    fs.writeFileSync(shim, `@echo off\r\nnode "%dp0%\\${exe}-fake.mjs" %*\r\n`);
    return shim;
  }
  const file = path.join(dir, exe);
  // 版の覚えはファイルの大きさ・日時で引くので、包みにも版を書く
  fs.writeFileSync(file, `#!/bin/sh\n# ${version}\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`);
  fs.chmodSync(file, 0o755);
  return file;
}

export const setUpdateMode = (dir, mode) => fs.writeFileSync(path.join(dir, 'mode'), mode);

/** update が走った回（引数・作業場所・環境変数の名前） */
export function updateRuns(dir) {
  try { return fs.readFileSync(path.join(dir, 'runs.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)); } catch { return []; }
}
