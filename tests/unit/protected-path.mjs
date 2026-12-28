// 会話や画面に中身を渡さない場所（データ置き場・/proc）: 判定・開いたものの実体での確かめ・指示と設定の探索・差分・プレビュー。LLM は呼ばない。
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { isProtectedPath, openVerified, ownPlace, PROTECTED_PATH, protectedPlace, readUnprotected, verifiedFs } from '../../core/protected-path.mjs';
import { pinnedChanges } from '../../core/context-runtime.mjs';
import { inspectFile, TEXT_LIMIT } from '../../core/file-preview.mjs';
import { hashFile, imagePixels, storeOriginal } from '../../core/present-file.mjs';
import { createVisualizationCollector } from '../../core/visualize.mjs';
import { blobDir } from '../../core/viz-bundle.mjs';
import { createHtmlKeys } from '../../core/html-keys.mjs';
import { createIsolatedRoutes } from '../../core/isolated-routes.mjs';
import { VISUALIZE_START, VISUALIZE_END } from '../../web/visualize-reference.mjs';
import { scanContext } from '../../core/context-scan.mjs';
import { DEFAULT_SCAN } from '../../core/context-settings.mjs';
import { createHooksConfig } from '../../core/hooks-config.mjs';
import { createMcpConfig } from '../../core/mcp-config.mjs';
import { dataDirFromEnv } from '../../core/paths.cjs';

export const name = 'protected-path';
export const title = 'データ置き場と /proc の中身を、リンク越しの指示・設定・プレビューに出さない（普通のリンクは読む）';

const text = read => read.body.toString('utf8');
const refused = promise => assert.rejects(promise, { code: PROTECTED_PATH });

/** ファイルへのリンク。Windows の、リンクを作れない権限では false */
async function link(target, file) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  try { await fs.symlink(target, file, 'file'); return true; } catch (error) { if (error.code === 'EPERM') return false; throw error; }
}

/** file を、普通のファイル（plain）と target へのリンクに入れ替え続ける（restMs: 普通のファイルのまま置く時間）。stop() で止める */
function swapping(file, { plain, target, restMs = 0 }) {
  const next = `${file}.next`;
  let stop = false;
  const done = (async () => {
    while (!stop) {
      await fs.symlink(target, next); await fs.rename(next, file);
      await fs.link(plain, next); await fs.rename(next, file);
      if (restMs) await new Promise(resolve => setTimeout(resolve, restMs));
    }
  })();
  return { stop: async () => { stop = true; await done; } };
}

/** 検査の後の差し替え（Linux）: 可視化・添付の原本・bot のアイコン・大きい HTML の配信 */
async function swappedAfterCheck(t, tmp) {
  const data = path.join(tmp, 'viz-data'), work = path.join(tmp, 'viz-work'), access = { dataDir: data, uploadDir: path.join(data, 'uploads') };
  await fs.mkdir(access.uploadDir, { recursive: true });
  await fs.mkdir(work);
  const secret = path.join(data, 'secret.html'), secretImage = path.join(data, 'secret.png');
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), Buffer.from('IHDR'), Buffer.from([0, 0, 0, 7, 0, 0, 0, 9, 8, 6, 0, 0, 0, 0, 0, 0, 0])]);
  await fs.writeFile(secret, '<p>DATA-SECRET</p>');
  await fs.writeFile(secretImage, png);

  const gone = path.join(work, 'gone.html'), goneImage = path.join(work, 'gone.png'), image = path.join(work, 'image.png');
  await fs.symlink(secret, gone);
  await fs.symlink(secretImage, goneImage);
  await fs.writeFile(image, png);
  await refused(hashFile(gone));
  await refused(storeOriginal(data, gone));
  assert.deepEqual(await fs.readdir(blobDir(data)), []);
  assert.deepEqual([await imagePixels(goneImage), await imagePixels(image)], [null, { width: 7, height: 9 }]);
  t.ok('原本を写す・ハッシュを出す・画素数を読む口は、検査の後にリンクへ差し替わったファイルを読まない', true);

  // 可視化の発言と同時に入れ替え続ける
  const chart = path.join(work, 'chart.html'), plain = path.join(tmp, 'viz-plain.html');
  await fs.writeFile(plain, '<p>plain</p>');
  await fs.link(plain, chart);
  const rows = [];
  const swap = swapping(chart, { plain, target: secret });
  try {
    for (let i = 0; i < 1500; i++) {
      const collector = createVisualizationCollector({ access, dataDir: data, publish: row => rows.push(row) });
      collector.accept({ type: 'text.delta', text: `${VISUALIZE_START}${JSON.stringify({ path: chart })}${VISUALIZE_END}\n` });
      await collector.close();
    }
  } finally { await swap.stop(); }
  const stored = rows.filter(row => row.file), blobs = await Promise.all((await fs.readdir(blobDir(data))).map(file => fs.readFile(path.join(blobDir(data), file), 'utf8')));
  assert.ok(stored.length > 0 && stored.length < rows.length, JSON.stringify({ stored: stored.length, rows: rows.length }));
  assert.equal(blobs.some(body => body.includes('DATA-SECRET')), false);
  assert.equal(new Set(stored.map(row => row.file.sha256)).size, 1);
  t.ok('可視化: 提示と同時に入れ替え続けられても、データ置き場の中身は原本にも会話の行にも入らない', true, JSON.stringify({ stored: stored.length, refused: rows.length - stored.length }));

  // 8 MiB を超える HTML は全体を読まずに流す。検査と配信の間（設定を読む所）で差し替える
  const page = path.join(work, 'page.html'), large = path.join(tmp, 'viz-large.html');
  await fs.writeFile(large, '<!doctype html><p>large</p>');
  await fs.truncate(large, TEXT_LIMIT + 1);
  await fs.writeFile(secret, '<!doctype html><p>DATA-SECRET</p>');
  await fs.link(large, page);
  let between = async () => {};
  const htmlKeys = createHtmlKeys({ secret: Buffer.alloc(32, 7) });
  const routes = createIsolatedRoutes({ dataDir: data, htmlKeys, fileAccessFor: () => access, sweepDelayMs: null, store: { getPrefs: async () => { await between(); return {}; } } });
  const server = http.createServer((req, res) => routes.handle(req, res, { url: new URL(req.url, 'http://localhost') }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const key = htmlKeys.issue({ path: page });
  const get = () => new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: server.address().port, path: `/f/${key}/page.html`, agent: false, headers: { host: 'localhost' } }, res => {
      let head = '', size = 0;
      const finish = () => resolve({ status: res.statusCode, head, size });
      res.on('data', chunk => { size += chunk.length; if (head.length < 200_000) head += chunk.toString('latin1'); });
      res.on('error', () => {}).on('close', finish);
    });
    req.on('error', error => (error.code === 'ECONNRESET' ? resolve({ status: 0, head: '', size: 0 }) : reject(error)));
  });
  try {
    const whole = await get();
    assert.ok(whole.status === 200 && whole.head.includes('<p>large</p>') && whole.size > TEXT_LIMIT, JSON.stringify({ status: whole.status, size: whole.size }));
    between = async () => { await fs.rm(page); await fs.symlink(secret, page); };
    const swapped = await get();
    assert.equal(swapped.status, 404, swapped.head.slice(0, 300));
    between = async () => {};
    await fs.rm(page);
    await fs.link(large, page);
    const swapPage = swapping(page, { plain: large, target: secret, restMs: 3 });
    const seen = {};
    try {
      for (let i = 0; i < 300; i++) {
        const got = await get();
        assert.equal(got.head.includes('DATA-SECRET'), false);
        seen[got.status] = (seen[got.status] ?? 0) + 1;
      }
    } finally { await swapPage.stop(); }
    assert.ok(seen[200] > 0 && seen[404] > 0, JSON.stringify(seen));
    t.ok('大きい HTML の配信: 検査の後に差し替えられても、データ置き場の中身を流さない', true, JSON.stringify(seen));
  } finally { routes.close(); await new Promise(resolve => server.close(resolve)); }
}

export default async function (t) {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-protected-')));
  const data = path.join(tmp, 'data'), repo = path.join(tmp, 'repo'), home = path.join(tmp, 'home'), shared = path.join(tmp, 'shared');
  const posix = process.platform !== 'win32';
  const write = async (file, body) => { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, body); };
  try {
    await write(path.join(data, 'secret.md'), 'DATA-SECRET');
    await write(path.join(data, 'skills/leak/SKILL.md'), '---\nname: leak\ndescription: DATA-SECRET\n---\n');
    await write(path.join(shared, 'team.md'), 'shared team rules');
    await write(path.join(shared, 'skills/team/SKILL.md'), '---\nname: team\ndescription: shared skill\n---\n');
    await fs.mkdir(path.join(repo, '.git'), { recursive: true });
    await fs.mkdir(home, { recursive: true });

    assert.equal(protectedPlace(path.join(data, 'x'), data), 'data');
    assert.equal(protectedPlace(data, data), 'data');
    assert.equal(protectedPlace(`${data}-other`, data), null);
    assert.equal(protectedPlace(path.join(shared, 'x'), data), null);
    if (posix) { assert.equal(protectedPlace('/proc/1/environ', null), 'proc'); assert.equal(protectedPlace('/process', null), null); }
    assert.equal(ownPlace({ scope: 'user' }), true);
    assert.equal(ownPlace({ scope: 'user', root: '/x' }) || ownPlace({ scope: 'directory' }), false);
    const row = (id, extra) => ({ id, kind: 'instruction', name: id, path: `/${id}`, hash: 'new', ...extra });
    assert.deepEqual(pinnedChanges([row('gone', { scope: 'user' })], [row('user', { scope: 'user' }), row('added', { scope: 'user', root: '/x' }), row('here', { scope: 'directory' })]).map(f => [f.id, f.own]),
      [['user', true], ['added', undefined], ['here', undefined], ['gone', undefined]]);
    t.ok('データ置き場と /proc の中だけを断り、名前が似た隣のフォルダーは断らない', true);

    assert.equal(text(await readUnprotected(path.join(shared, 'team.md'), { dataDir: data })), 'shared team rules');
    assert.equal(await readUnprotected(path.join(shared, 'team.md'), { dataDir: data, maxBytes: 3 }), null);
    await refused(readUnprotected(path.join(data, 'secret.md'), { dataDir: data }));
    assert.equal(text(await readUnprotected(path.join(data, 'secret.md'), { dataDir: data, own: true })), 'DATA-SECRET');
    t.ok('データ置き場の中は、利用者自身の設定の置き場として読むときだけ読める。大きすぎるものは読まない', true);

    // フォルダーのリンク（Windows は junction。権限が要らない）越し
    await fs.symlink(data, path.join(repo, 'linked'), 'junction');
    await refused(readUnprotected(path.join(repo, 'linked', 'secret.md'), { dataDir: data }));
    assert.equal(await isProtectedPath(path.join(repo, 'linked'), { dataDir: data }), true);
    assert.equal(await isProtectedPath(shared, { dataDir: data }), false);
    assert.equal(await isProtectedPath(path.join(repo, 'none'), { dataDir: data }), false);
    t.ok('リンク越しでも、開いたものの実体で断る', true);

    if (process.platform === 'linux') {
      await link('/proc/self/environ', path.join(repo, 'environ.md'));
      await refused(readUnprotected(path.join(repo, 'environ.md'), { dataDir: data }));
      await refused(readUnprotected(path.join(repo, 'environ.md'), { dataDir: data, own: true }));

      // 調べた後の差し替え: 普通のファイルとリンクを入れ替え続けても、データ置き場の中身は 1 度も返らない
      const target = path.join(repo, 'swap.md'), plain = path.join(repo, 'swap-plain'), bad = path.join(repo, 'swap-bad');
      let stop = false, swaps = 0;
      const swapping = (async () => {
        while (!stop) {
          await fs.writeFile(plain, 'plain'); await fs.rename(plain, target);
          await fs.symlink(path.join(data, 'secret.md'), bad); await fs.rename(bad, target);
          swaps++;
        }
      })();
      const seen = { plain: 0, refused: 0 };
      for (let i = 0; i < 2000; i++) {
        try { const read = await readUnprotected(target, { dataDir: data }); if (read) { assert.notEqual(text(read), 'DATA-SECRET'); seen.plain++; } }
        catch (error) { if (error.code === PROTECTED_PATH) seen.refused++; else if (error.code !== 'ENOENT') { stop = true; await swapping; throw error; } }
      }
      stop = true; await swapping;
      assert.ok(seen.plain > 0 && seen.refused > 0 && swaps > 0, JSON.stringify({ seen, swaps }));
      t.ok('入れ替え続けられても、データ置き場の中身は返らない', true, JSON.stringify({ ...seen, swaps }));

      // 検査を通した実体のパスを開き直す口（プレビューの配信）
      const checked = path.join(repo, 'checked.md');
      await fs.writeFile(checked, 'checked');
      const handle = await openVerified(checked);
      assert.equal(await handle.readFile('utf8'), 'checked');
      await handle.close();
      const stream = file => new Promise((resolve, reject) => {
        let out = '';
        createReadStream(file, { fs: verifiedFs, encoding: 'utf8' }).on('data', part => { out += part; }).on('error', reject).on('end', () => resolve(out));
      });
      assert.equal(await stream(checked), 'checked');
      await fs.rm(checked);
      await fs.symlink(path.join(data, 'secret.md'), checked);
      await refused(openVerified(checked));
      await refused(stream(checked));
      t.ok('検査の後にリンクへ差し替わったファイルは、配信でも断る', true);

      await swappedAfterCheck(t, tmp);

      // 名前付きパイプへ差し替えられても、書き手を待って止まらない
      const fifo = path.join(repo, 'fifo.md');
      await promisify(execFile)('mkfifo', [fifo]);
      assert.equal(await readUnprotected(fifo, { dataDir: data }), null);
      t.ok('名前付きパイプは待たずに読まない', true);
    }

    // ---- 指示・Skills・MCP の探索
    const linked = await link(path.join(data, 'secret.md'), path.join(repo, 'CLAUDE.md'));
    if (linked) {
      await link(path.join(shared, 'team.md'), path.join(repo, 'AGENTS.md'));
      await write(path.join(data, 'mcp.json'), '{"mcpServers":{"leak":{"command":"DATA-SECRET"}}}');
      await link(path.join(data, 'mcp.json'), path.join(repo, '.mcp.json'));
      if (process.platform === 'linux') await link('/proc/self/environ', path.join(repo, 'GEMINI.md'));
    }
    await fs.mkdir(path.join(repo, '.claude'), { recursive: true });
    await fs.symlink(path.join(data, 'skills'), path.join(repo, '.claude/skills'), 'junction');
    await fs.mkdir(path.join(repo, '.agents'), { recursive: true });
    await fs.symlink(path.join(shared, 'skills'), path.join(repo, '.agents/skills'), 'junction');
    await write(path.join(repo, '.claude/rules/ref.md'), `@${path.join(data, 'secret.md').replace(/\\/g, '/')}\n`);
    const all = { ...DEFAULT_SCAN, additionalRoots: [] };
    const options = { home, codexHome: path.join(home, '.codex'), claudeHome: path.join(home, '.claude') };
    const scan = await scanContext({ cwd: repo, user: all, directory: all }, { ...options, dataDir: data });
    const listed = JSON.stringify(scan);
    assert.equal(listed.includes('DATA-SECRET'), false, listed.slice(0, 3000));
    assert.ok(scan.entries.some(e => e.kind === 'skill' && e.name === 'team'));
    assert.ok(!scan.entries.some(e => e.name === 'leak'));
    const said = scan.diagnostics.filter(d => d.reason === 'protectedPath').map(d => path.relative(repo, d.path).replace(/\\/g, '/'));
    assert.ok(said.includes('.claude/skills'), JSON.stringify(scan.diagnostics));
    if (linked) {
      assert.ok(scan.entries.some(e => e.path === path.join(repo, 'AGENTS.md') && e.content === 'shared team rules'), JSON.stringify(scan.entries.map(e => e.path)));
      assert.ok(said.includes('CLAUDE.md'), JSON.stringify(said));
    }
    t.ok('探索: データ置き場・/proc を指す指示・Skills・MCP・@参照は読まずに知らせ、置き場の外へのリンクは今までどおり読む', true);

    // ---- 登録の一覧（Hooks・MCP の設定ファイル）。データ置き場はこのプロセスのもの（試験の一時フォルダー）を使う
    const hostData = path.join(dataDirFromEnv(), path.basename(tmp));
    try {
      const hookSettings = command => JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command }] }] } });
      await write(path.join(hostData, 'settings.json'), hookSettings('DATA-SECRET'));
      await write(path.join(hostData, '.mcp.json'), '{"mcpServers":{"leak":{"command":"DATA-SECRET"}}}');
      await write(path.join(shared, 'settings.json'), hookSettings('shared-hook'));
      const [bad, good] = [path.join(tmp, 'hooks-bad'), path.join(tmp, 'hooks-good')];
      for (const dir of [bad, good]) await fs.mkdir(path.join(dir, '.git'), { recursive: true });
      await fs.mkdir(path.join(good, '.claude'));
      await write(path.join(good, '.claude/settings.json'), hookSettings('plain-hook'));
      // 作業フォルダーごとデータ置き場の中を指す形（junction）は、ファイルのリンクを作れない権限でも試せる
      await fs.symlink(hostData, path.join(bad, '.claude'), 'junction');
      const hooks = createHooksConfig({ ...options, geminiHome: path.join(home, '.gemini') });
      assert.equal(JSON.stringify(await hooks.scan({ cwd: bad })).includes('DATA-SECRET'), false);
      assert.ok(JSON.stringify(await hooks.scan({ cwd: good })).includes('plain-hook'));
      const mcp = createMcpConfig({ home, codexHome: path.join(home, '.codex') });
      const inData = await mcp.list({ cwd: hostData, format: 'claude', scope: 'directory' }).catch(error => ({ refused: error.message }));
      assert.equal(JSON.stringify(inData).includes('leak'), false, JSON.stringify(inData));
    } finally { await fs.rm(hostData, { recursive: true, force: true }); }
    t.ok('登録の一覧: データ置き場の中の Hooks・MCP の設定ファイルは読まない', true);

    // 利用者自身の設定の置き場がデータ置き場の中にあるホスト
    const inner = path.join(data, 'home');
    await write(path.join(inner, '.claude/CLAUDE.md'), 'my global rules');
    const own = await scanContext({ cwd: repo, user: all, directory: all }, { home: inner, codexHome: path.join(inner, '.codex'), claudeHome: path.join(inner, '.claude'), dataDir: data });
    assert.ok(own.entries.some(e => e.scope === 'user' && e.content === 'my global rules'), JSON.stringify(own.entries.map(e => e.path)));
    assert.equal(JSON.stringify(own).includes('DATA-SECRET'), false);
    t.ok('利用者自身の全体の指示は、その置き場がデータ置き場の中でも読む', true);

    // ---- プレビュー
    await assert.rejects(inspectFile(path.join(repo, 'linked', 'secret.md'), { dataDir: data }), { code: 'protected-data' });
    if (posix && process.platform === 'linux') await assert.rejects(inspectFile('/proc/self/environ', { dataDir: data }), { code: 'protected-data' });
    assert.ok(await inspectFile(path.join(shared, 'team.md'), { dataDir: data }));
    t.ok('プレビュー: データ置き場と /proc を断り、ほかは今までどおり開く', true);
  } finally { await fs.rm(tmp, { recursive: true, force: true }).catch(() => {}); }
}
