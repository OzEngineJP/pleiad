import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/** Git for Windows の bash（Windows の PATH の bash は WSL のことがある）。無ければ null */
export function findBash() {
  if (process.platform !== 'win32') return 'bash';
  try {
    const exec = execFileSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).trim();
    const bash = path.resolve(exec, '../../../bin/bash.exe');
    return fs.existsSync(bash) ? bash : null;
  } catch { return null; }
}
