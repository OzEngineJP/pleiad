// require と ESM の名前付き import の両方に、試験の起動時に取り付ける。
const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { getCallSites } = require('node:util');
const { syncBuiltinESMExports } = require('node:module');

const exceptions = require('./source-read-allow.json');
const root = path.resolve(__dirname, '../..');
const code = /\.(?:[cm]?[jt]sx?|css|html|sh|ps1|kt|swift)$/i;

function relative(file) {
  return path.relative(root, file).split(path.sep).join('/');
}

function check(file) {
  if (Buffer.isBuffer(file)) file = file.toString();
  if (file?.href && file.protocol === 'file:') file = file.href;
  if (typeof file === 'string' && file.startsWith('file:')) file = fileURLToPath(file);
  if (typeof file !== 'string' || !code.test(file)) return;
  const target = relative(file);
  if (/^(?:\.\.\/|tests\/|docs\/)|(?:^|\/)(?:node_modules|\.git)\//i.test(target) || path.isAbsolute(target)) return;

  // Node 22 の読み込み器は試験が包んだ readFile を呼ぶため、呼び出し元より先に調べる。
  const frames = getCallSites(32).slice(2);
  if (frames.some(({ scriptName }) => scriptName?.startsWith('node:internal/modules/'))) return;
  let caller;
  for (const { scriptName } of frames) {
    if (!scriptName || scriptName.startsWith('node:')) continue;
    const source = relative(scriptName.startsWith('file:') ? fileURLToPath(scriptName) : scriptName);
    // readFile が内部で open を呼ぶ場合は外側で検査済み。
    if (scriptName === __filename) return;
    if (source.includes('/node_modules/')) {
      if (!caller) return;
      continue;
    }
    // 試験が fs を包んでいても、その先に製品の呼び出し元があれば通す。
    if (!source.startsWith('tests/')) return;
    caller ??= source;
  }
  if (!caller || exceptions.some(([test, pattern]) => test === caller && path.posix.matchesGlob(target, pattern))) return;
  throw Object.assign(new Error(caller + ' から ' + target + ' を直接読めません。製品を動かして確かめてください。'),
    { code: 'TEST_SOURCE_READ' });
}

function writeOnly(flags) {
  if (typeof flags === 'number') return (flags & fs.constants.O_WRONLY) !== 0;
  return typeof flags === 'string' && /^[aw]/.test(flags) && !flags.includes('+');
}

for (const [api, name] of [
  [fs, 'readFileSync'], [fs, 'readFile'], [fs.promises, 'readFile'], [fs, 'createReadStream'],
  [fs, 'openSync'], [fs, 'open'], [fs.promises, 'open'],
]) {
  const read = api[name];
  const open = name.startsWith('open');
  // Promise 版は拒否、それ以外は呼び出した場で例外にする。
  api[name] = api === fs.promises
    ? async function guardedRead(file, ...args) {
      if (!open || !writeOnly(args[0])) check(file);
      return read.call(this, file, ...args);
    }
    : function guardedRead(file, ...args) {
      if (!open || !writeOnly(args[0])) check(file);
      return read.call(this, file, ...args);
    };
}
syncBuiltinESMExports();
