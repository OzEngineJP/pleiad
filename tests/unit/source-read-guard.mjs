import assert from 'node:assert/strict';
import fs, { readFile, readFileSync } from 'node:fs';
import { readFile as readAsync } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFiles } from '../lint-design.mjs';
import { scanWrites } from '../lib/data-writes-scan.mjs';

export const name = 'source-read-guard';
export const title = '試験から製品コードを直接読ませない';

export default async function (t) {
  const source = new URL('../../core/test-guard.mjs', import.meta.url);
  const file = fileURLToPath(source);
  const denied = { code: 'TEST_SOURCE_READ' };
  for (const [label, read] of [
    ['同期', () => readFileSync(source, 'utf8')],
    ['ファイルを開く', () => fs.openSync(file, 'r')],
    ['tests/lib 経由', () => scanWrites(fileURLToPath(new URL('../../', import.meta.url)), ['web/remote'])],
    ['コールバック', () => readFile(file, () => {})],
    ['ストリーム', () => fs.createReadStream(Buffer.from(file))],
    ['別の対象への例外は使えない', () => readFiles([file])],
  ]) {
    assert.throws(read, denied);
    t.ok(label, true);
  }
  await assert.rejects(readAsync(source), denied);
  await assert.rejects(fs.promises.open(file, 'r'), denied);
  t.ok('名前付きで取り込んだ Promise 版', true);

  // Node 22 の ESM 読み込み器も、試験が差し替えた fs.promises.readFile を通る。
  const callbackRead = fs.readFile;
  const promiseRead = fs.promises.readFile;
  try {
    fs.readFile = (...args) => callbackRead(...args);
    const index = fileURLToPath(new URL('../../web/index.html', import.meta.url));
    let readIndex = false;
    fs.promises.readFile = async (target, ...args) => {
      const data = await promiseRead(target, ...args);
      if (target === index) readIndex = true;
      return data;
    };
    assert.throws(() => fs.readFile(file, () => {}), denied);
    await assert.rejects(fs.promises.readFile(source), denied);
    t.ok('試験が包んだ readFile からの直接読み取りは拒否する', true);
    const loaded = await import('../../core/test-guard.mjs?wrapped');
    t.ok('readFile を包んだままでも import できる', typeof loaded.guardedDirectories === 'function');
    const { createStaticBundle } = await import('../../core/static-bundle.mjs');
    const bundle = createStaticBundle({
      webDir: fileURLToPath(new URL('../../web/', import.meta.url)),
      mime: { '.html': 'text/html' }, include: name => name === 'index.html',
    });
    await bundle.current();
    t.ok('試験が包んだ readFile で製品が配信用の HTML を読める', readIndex);
  } finally {
    fs.readFile = callbackRead;
    fs.promises.readFile = promiseRead;
  }

  const { guardedDirectories } = await import('../../core/test-guard.mjs');
  t.ok('モジュールを読み込める', typeof guardedDirectories === 'function');
  const { PLUGIN_SOURCE } = await import('../../core/backends/opencode-plugin.mjs?guard');
  t.ok('製品自身が配布するコードを読める', PLUGIN_SOURCE.length > 0);
  const css = fileURLToPath(new URL('../../web/style.css', import.meta.url));
  t.ok('デザイン規約の検査は対象の CSS を読める', readFiles([css])[0].text.length > 0);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'source-read-'));
  try {
    const fixture = path.join(tmp, 'example.mjs');
    fs.writeFileSync(fixture, 'export default 1');
    t.ok('一時ファイルを読める', await fs.promises.readFile(fixture, 'utf8') === 'export default 1');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
