// リリースの起動の確かめ（scripts/release-ui-smoke.mjs）の、インストールした版で無停止の更新の実行場所が組めるかの検査（2026-12-11）。
// 本物のインストーラーは CI でだけ入れる。ここでは選び方と、手元で入れないことだけ見る。
//   - runner の CPU のインストーラーを選ぶ（無ければ両 CPU 入り。どちらも無ければ失敗）
//   - CI（GITHUB_ACTIONS）か PLEIAD_SMOKE_INSTALL=1 のとき以外は、本物の appId で入れずに飛ばす
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { windowsInstaller, installedRuntimeSmoke, windowTimeoutMs } from '../../scripts/release-ui-smoke.mjs';

export const name = 'release-ui-smoke-install';
export const title = 'リリースの起動の確かめ: インストールした版で実行場所が組めるかの検査の、インストーラーの選び方と手元での飛ばし方';

export default async function (t) {
  t.ok(windowTimeoutMs({ platform: 'darwin', arch: 'x64' }) === 240000 && windowTimeoutMs({ platform: 'darwin', arch: 'arm64' }) === 60000 && windowTimeoutMs({ platform: 'win32', arch: 'x64' }) === 60000,
    'macOS の x64（Rosetta 2 の下）だけ、最初の Electron の起動（約 75 秒）を待てる上限にする');
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'pleiad-smoke-install-'));
  try {
    for (const file of ['Pleiad-1.2.3-win-x64.exe', 'Pleiad-1.2.3-win-arm64.exe', 'Pleiad-1.2.3-win-x64.exe.blockmap', 'beta.yml']) await fsp.writeFile(path.join(dir, file), '');
    t.ok(path.basename(await windowsInstaller(dir, 'x64')) === 'Pleiad-1.2.3-win-x64.exe', 'x64 の runner は x64 のインストーラーを選ぶ');
    t.ok(path.basename(await windowsInstaller(dir, 'arm64')) === 'Pleiad-1.2.3-win-arm64.exe', 'arm64 の runner は arm64 のインストーラーを選ぶ');

    const both = await fsp.mkdtemp(path.join(os.tmpdir(), 'pleiad-smoke-install-both-'));
    await fsp.writeFile(path.join(both, 'Pleiad-1.2.3-win.exe'), '');
    t.ok(path.basename(await windowsInstaller(both, 'x64')) === 'Pleiad-1.2.3-win.exe', 'CPU 別が無ければ両 CPU 入りのインストーラーを選ぶ');
    await fsp.rm(both, { recursive: true, force: true });

    const empty = await fsp.mkdtemp(path.join(os.tmpdir(), 'pleiad-smoke-install-empty-'));
    let error = null;
    try { await windowsInstaller(empty, 'x64'); } catch (e) { error = e; }
    t.ok(error && /No Windows installer for x64/.test(error.message), 'インストーラーが無ければ失敗する（黙って飛ばさない）');
    await fsp.rm(empty, { recursive: true, force: true });

    const skipped = await installedRuntimeSmoke(dir, { env: {} });
    t.ok(skipped === null, 'CI でも PLEIAD_SMOKE_INSTALL=1 でもなければ、本物の appId で入れずに飛ばす');
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
}
