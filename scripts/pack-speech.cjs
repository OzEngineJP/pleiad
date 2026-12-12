// 公式 ZIP の全体を照合してから、Windows と macOS 標準の bsdtar で 1 ファイルだけ読む。
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { sha256 } = require('../desktop/runtime-manifest.cjs');

const version = '0.17.0';
// electron-builder の Arch.x64 = 1、Arch.arm64 = 3。ビルド機の CPU では選ばない。
const targets = {
  'win32-1': {
    name: `speech-${version}-windows-x64-vulkan.zip`, member: 'speech.exe',
    size: 30189743, sha256: 'eafa1bbf43f8d5476fc0c3c11a2d5d1eae0ffb845ca691fc76d449e6df050dda',
  },
  'darwin-3': {
    name: `speech-${version}-macos-arm64-metal.zip`, member: 'speech',
    size: 6790212, sha256: '7e64b316f0ffbf4fe28b2f07a99fc429649df46031c0cfac9957b9f33faec4c1',
  },
};

async function download(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

function extract(input, member) {
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
  return execFileSync(tar, ['-xOf', '-', member], { input, maxBuffer: 64 * 1024 * 1024 });
}

async function packSpeech({ electronPlatformName, arch, appOutDir, packager }, options = {}) {
  const entry = (options.targets ?? targets)[`${electronPlatformName}-${arch}`];
  if (!entry) return;
  const url = `https://github.com/nyosegawa/speech.cpp/releases/download/v${version}/${entry.name}`;
  const zip = await (options.download ?? download)(url);
  if (zip.length !== entry.size || sha256(zip) !== entry.sha256) throw new Error(`Invalid speech.cpp archive: ${entry.name}`);
  const bytes = (options.extract ?? extract)(zip, entry.member);
  if (!bytes.length) throw new Error(`Empty ${entry.member}`);
  const win = electronPlatformName === 'win32';
  const dir = win ? path.join(appOutDir, 'resources', 'app', 'bin')
    : path.join(appOutDir, `${packager.appInfo.productFilename}.app`, 'Contents', 'Helpers');
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, entry.member);
  await fs.writeFile(file, bytes, { mode: 0o755, flag: 'wx' });
  // asar: false では afterPack で追加した exe は自動署名の対象外。none では signIf が署名を省く。
  // Mac は @electron/osx-sign が Contents 内の Mach-O を列挙し、外側より先に署名する。
  if (win) await packager.signIf(file);
}

module.exports = { packSpeech, targets };
