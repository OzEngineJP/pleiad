// NSIS のインストーラーが内側の app-*.7z を全部出せるかの検査（scripts/verify-nsis-extraction.mjs）。
// ここでは 7z の一覧の読み取り・展開結果の突き合わせ・両 CPU の要求だけを見る。実際の nsis7z.dll の展開はリリースの CI（Windows）で行う。
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse7zListSlt, compareExtractedFiles, extractorNsiSource, verifyNsisExtraction, resolveInstaller7z } from '../../scripts/verify-nsis-extraction.mjs';

export const name = 'nsis-extraction-verify';
export const title = 'NSIS の展開検査: 7z の一覧と nsis7z.dll の展開結果を名前と大きさで突き合わせ、両 CPU を要求する';

export default async function (t) {
  const listing = `7-Zip 24.09 (x64) : Copyright (c) 1999-2024 Igor Pavlov : 2024-11-29\n\nListing archive: app.7z\n\n--\nPath = app.7z\nType = 7z\nPhysical Size = 100\nHeaders Size = 20\nMethod = LZMA2:20 BCJ2\nSolid = +\nBlocks = 1\n\n----------\nPath = resources/app/package.json\nSize = 12\nPacked Size = 10\nModified = 2026-12-11 00:00:00\nAttributes = A\nCRC = 1234\n\nPath = resources/app/bin\nSize = 0\nAttributes = D\n\nPath = resources/app/bin/tool.dll\nSize = 345\nAttributes = A\n`;
  const entries = parse7zListSlt(listing);
  assert.deepEqual([...entries], [['resources/app/package.json', 12], ['resources/app/bin/tool.dll', 345]]);
  t.ok('7z l -slt: ファイルの名前と大きさだけを読み、フォルダーとアーカイブ自身の情報は除く', true);

  const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'nsis-extract-verify-'));
  try {
    await fsp.mkdir(path.join(scratch, 'resources/app/bin'), { recursive: true });
    await fsp.writeFile(path.join(scratch, 'resources/app/package.json'), '123456789012');
    await fsp.writeFile(path.join(scratch, 'resources/app/bin/tool.dll'), Buffer.alloc(345));
    assert.deepEqual(await compareExtractedFiles(entries, scratch), { missing: [], different: [], extra: [] });
    t.ok('突き合わせ: 名前と大きさが全部一致すれば通る', true);

    await fsp.writeFile(path.join(scratch, 'resources/app/bin/tool.dll'), Buffer.alloc(344));
    await fsp.writeFile(path.join(scratch, 'extra.txt'), 'x');
    entries.set('missing.exe', 1);
    const comparison = await compareExtractedFiles(entries, scratch);
    assert.deepEqual(comparison.missing, ['missing.exe']);
    assert.deepEqual(comparison.different, [{ name: 'resources/app/bin/tool.dll', expected: 345, actual: 344 }]);
    assert.deepEqual(comparison.extra, ['extra.txt']);
    t.ok('突き合わせ: 欠け・大きさ違い・余分なファイルを区別して返す', true);

    const installers = path.join(os.tmpdir(), 'nsis-extract-installers');
    await fsp.rm(installers, { recursive: true, force: true });
    await fsp.mkdir(installers, { recursive: true });
    await fsp.writeFile(path.join(installers, 'Pleiad-1.2.3-win-x64.exe'), '');
    await assert.rejects(verifyNsisExtraction(installers, { requireArch: ['x64', 'arm64'] }), /Missing Windows installer architecture: arm64/);
    t.ok('両 CPU の要求: arm64 のインストーラーが無ければ検査を始める前に落ちる', true);
    await fsp.rm(installers, { recursive: true, force: true });

    const fake7z = path.join(scratch, '7z.exe');
    await fsp.writeFile(fake7z, '');
    assert.equal(await resolveInstaller7z({ env: { PLEIAD_7Z_PATH: fake7z }, candidates: [] }), fake7z);
    await assert.rejects(resolveInstaller7z({ env: {}, candidates: [path.join(scratch, 'missing-7z.exe')] }), /7z\.exe is required to read NSIS installers/);
    t.ok('7z の選び方: NSIS を開くのはフル版の 7z.exe。無ければ 7za では読めないと分かる失敗にする', true);

    const source = extractorNsiSource();
    t.ok('展開器: インストーラーと同じく SetOutPath で選んだ先へ nsis7z.dll の Extract を呼ぶ', source.includes('SetOutPath "$EXEDIR\\extracted"') && source.includes('Push "$EXEDIR\\app.7z"') && source.includes('CallInstDLL "$EXEDIR\\nsis7z.dll" Extract'));
  } finally {
    await fsp.rm(scratch, { recursive: true, force: true });
  }
}
