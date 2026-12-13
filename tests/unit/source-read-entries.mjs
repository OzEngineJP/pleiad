import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { unguardedEntries } from '../lib/source-read-entries.mjs';

export const name = 'source-read-entries';
export const title = '新しい試験の入口も製品コードの読み取りを防ぐ';

export default async function (t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'test-entries-'));
  const write = (file, source) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), source);
  };
  try {
    write('.github/workflows/test.yml', 'jobs:\n  test:\n    steps:\n      - run: node tests/new.mjs --check\n');
    const entries = ['tests/browser/new.mjs', 'tests/desktop/new.cjs', 'tests/new.mjs'];
    for (const file of entries) write(file, "// import '../lib/source-read-guard.cjs';");
    t.ok('防御のない入口を追加するとすべて検出する', unguardedEntries(root).join() === entries.join());
    write(entries[0], "import '../lib/source-read-guard.cjs';");
    write(entries[1], "require('../lib/source-read-guard.cjs');");
    write(entries[2], "import './lib/server.mjs';");
    write('tests/lib/server.mjs', "import './source-read-guard.cjs';");
    t.ok('直接と共通処理経由の両方を認める', unguardedEntries(root).length === 0);
    write('tests/lib/server.mjs', '');
    t.ok('共通処理から防御が消えても検出する', unguardedEntries(root).join() === entries[2]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
