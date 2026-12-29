// 既定のブラウザーで開く HTML（core/external-html.mjs）: 断片は包んだ写し、文書と読めないものは元のファイル。
// 写しの権限・置き換え・片付けと、写しを使えないときに元のファイルへ戻ることを確かめる。ブラウザーでの見た目は tests/browser/external-html.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { COPY_DIR, COPY_KEEP_MS, externalHtml, sweepExternalHtml } from '../../core/external-html.mjs';
import { TEXT_LIMIT } from '../../core/file-preview.mjs';

export const name = 'external-html';
export const title = '既定のブラウザーで開く HTML: 断片は包んだ写し・文書は元のまま・写しの権限と片付け';

export default async function (t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-external-html-')));
  const work = path.join(scratch, 'work & "図"'.replaceAll('"', process.platform === 'win32' ? '' : '"')), dataDir = path.join(scratch, 'data');
  await fs.mkdir(work); await fs.mkdir(dataDir);
  const logs = [];
  const open = (file, options = {}) => externalHtml(file, { dataDir, platform: 'darwin', log: line => logs.push(line), ...options });
  const write = async (name, body) => { const file = path.join(work, name); await fs.writeFile(file, body); return file; };
  const copies = () => fs.readdir(path.join(dataDir, COPY_DIR)).catch(() => []);
  try {
    // ---- 元のファイルのまま
    const documents = {
      'doctype.html': '<!doctype html><p>x</p>', 'html.html': '\n<HTML lang="ja"><p>x</p></HTML>', 'head.html': '<head><title>x</title></head>x', 'body.html': '<!-- c --><body class="a">x</body>',
      'sjis.html': Buffer.from([0x3c, 0x70, 0x3e, 0x93, 0xfa, 0x96, 0x7b]),
      'large.html': Buffer.alloc(TEXT_LIMIT + 1, 0x20),
    };
    for (const [name, body] of Object.entries(documents)) {
      const file = await write(name, body);
      assert.equal(await open(file), file, name);
    }
    assert.deepEqual(await copies(), []);
    t.ok('文書・UTF-8 以外・大きすぎるファイルは元のまま開き、写しを作らない', true);
    logs.length = 0;

    // ---- 断片
    const source = '<!-- <html> の例 --><div style="background:var(--card)">図 1</div><script>const s="<body>"</script>';
    const file = await write('図 1.html', source);
    const copy = await open(file);
    assert.notEqual(copy, file);
    assert.equal(path.basename(copy), '図 1.html', 'タブに出る名前を変えない');
    assert.equal(path.dirname(path.dirname(copy)), path.join(dataDir, COPY_DIR));
    const html = await fs.readFile(copy, 'utf8');
    assert.match(html, /^<!doctype html><html><head><meta charset="utf-8"><base href="[^"]+">/);
    const base = html.match(/<base href="([^"]+)">/)[1].replace(/&#(\d+);/g, (_, code) => String.fromCharCode(code));
    assert.equal(base, pathToFileURL(work + path.sep).href, '相対の資源は元のフォルダーから読む');
    assert(html.includes('--card:') && html.includes(source));
    assert(!html.includes('Content-Security-Policy') && !html.includes('postMessage'), 'CSP と会話の枠の橋は付けない');
    assert.equal(await fs.readFile(file, 'utf8'), source, '元のファイルは書き換えない');
    t.ok('断片は包んだ写しを開く（元の名前・元のフォルダーを基準にした相対パス）', true);
    if (process.platform !== 'win32') {
      assert.equal((await fs.stat(copy)).mode & 0o777, 0o600);
      assert.equal((await fs.stat(path.dirname(copy))).mode & 0o777, 0o700);
      assert.equal((await fs.stat(path.join(dataDir, COPY_DIR))).mode & 0o777, 0o700);
      t.ok('写しとフォルダーは自分だけが読める', true);
    }

    await fs.writeFile(file, '\ufeff<p>second</p>');
    assert.equal(await open(file), copy);
    const second = await fs.readFile(copy, 'utf8');
    assert(second.includes('<body><p>second</p></body>') && !second.includes('図 1'), '新しい中身に置き換え、BOM を本文に残さない');
    assert.equal((await copies()).length, 1);
    await fs.mkdir(path.join(work, 'sub'));
    const same = path.join(work, 'sub', '図 1.html');
    await fs.writeFile(same, '<p>other</p>');
    assert.notEqual(await open(same), copy);
    t.ok('同じファイルは同じ写しを置き換え、別のフォルダーの同じ名前とは混ざらない', true);

    // ---- 写しを使えないとき
    const asked = [];
    const browser = stdout => async (...args) => { asked.push(args); return { exitCode: stdout === null ? null : 0, stdout: stdout ?? '' }; };
    assert.equal(await open(file, { platform: 'linux', runImpl: browser('firefox_firefox.desktop\n') }), file);
    for (const name of ['firefox.desktop\n', 'org.mozilla.firefox.desktop\n', 'google-chrome.desktop\n', '', null])
      assert.equal(await open(file, { platform: 'linux', runImpl: browser(name) }), copy, String(name));
    assert(asked[0][0] === 'xdg-settings' && asked[0][2].timeoutMs > 0);
    await open(file, { runImpl: () => assert.fail('Linux 以外では聞かない') });
    t.ok('Linux の snap 版のブラウザーには、読める元のファイルを渡す', true);
    assert.deepEqual(logs, []);
    const blocked = path.join(scratch, 'blocked');
    await fs.writeFile(blocked, '');
    assert.equal(await open(file, { dataDir: blocked }), file);
    assert(logs.length === 1 && !logs[0].includes(scratch), logs.join('\n'));
    t.ok('写しを書けなければ元のファイルを開き、記録にパスを残さない', true);

    // ---- 片付け
    const now = Date.now(), old = new Date(now - COPY_KEEP_MS - 60_000);
    await fs.utimes(path.dirname(copy), old, old);
    await fs.mkdir(path.join(dataDir, COPY_DIR, 'keep'));
    await fs.utimes(path.join(dataDir, COPY_DIR, 'keep'), old, old);
    assert.deepEqual(await sweepExternalHtml({ dataDir, now: () => now }), { removed: 1 });
    assert.equal((await copies()).length, 2, '新しい写しと、写しでないものは残す');
    await assert.rejects(fs.stat(copy), { code: 'ENOENT' });
    assert.equal(await open(file), copy);
    await fs.utimes(path.dirname(copy), old, old);
    await open(file);
    assert.deepEqual(await sweepExternalHtml({ dataDir }), { removed: 0 }, '開き直すと期限が延びる');
    assert.deepEqual(await sweepExternalHtml({ dataDir: path.join(scratch, 'none') }), { removed: 0 });
    t.ok('最後に開いてから 7 日を過ぎた写しだけを片付ける', true);
  } finally {
    await fs.rm(scratch, { recursive: true, force: true });
  }
}
