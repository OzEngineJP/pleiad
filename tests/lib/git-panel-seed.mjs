import './source-read-guard.cjs';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

function seedChanges(work) {
  if (!work) throw Error('usage: node git-panel-seed.mjs <data dir> <empty repo dir>');
  fs.mkdirSync(work, { recursive: true });
  if (fs.readdirSync(work).length) throw Error('Expected an empty test directory');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Seed', '-c', 'user.email=seed@example.com',
    '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd: work, env });
  const write = (name, version) => fs.writeFileSync(path.join(work, name),
    Array.from({ length: 80 }, (_, i) => i === 30 ? version : 'line ' + i).join('\n') + '\n');
  git('init', '-q', '-b', 'main');
  // Windows の一時フォルダーは短い名前でも渡される。Git が返す長い名前にそろえる。
  const actual = git('rev-parse', '--absolute-git-dir').toString().trim();
  if (fs.realpathSync.native(actual) !== fs.realpathSync.native(path.join(work, '.git'))) {
    throw Error('Unexpected Git directory');
  }
  write('sample.txt', 'initial');
  write('existing.md', 'initial');
  git('add', '.');
  git('commit', '-qm', 'initial');
  for (const version of ['add files', 'edit files']) {
    if (version === 'add files') write('existing.md', version);
    for (const file of ['first.md', 'second.md']) write(file, version);
    git('add', '.');
    git('commit', '-qm', version);
  }
  if (process.env.GIT_PANEL_CLEAN === '1') return;
  write('first.md', 'staged');
  git('add', 'first.md');
  write('sample.txt', 'changed');
}

seedChanges(process.argv[3]);
