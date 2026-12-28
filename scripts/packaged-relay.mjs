import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

/** 配る側から relay/ に入る import と require、そこから先の相対参照をたどる。 */
export function relayModules(ROOT) {
  const needed = new Set();
  function scan(file) {
    const source = fs.readFileSync(path.join(ROOT, file), 'utf8');
    if (!file.startsWith('relay/') && !source.includes('relay/')) return;
    for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
      if (!fileName.startsWith('.')) continue;
      const target = path.posix.join(path.posix.dirname(file), fileName);
      if (target.startsWith('relay/')) needed.add(target);
    }
  }
  for (const file of fs.globSync('{core,desktop,web}/**/*.{mjs,cjs,js,ts,tsx}', {
    cwd: ROOT, exclude: ['**/node_modules/**', 'web/generated/**', 'web/vendor/**'],
  })) scan(file.split(path.sep).join('/'));
  // Set の走査中に見つかった依存先も 1 回ずつ調べる。
  for (const file of needed) scan(file);
  return [...needed].sort();
}
