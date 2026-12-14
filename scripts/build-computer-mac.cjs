// macOS のパッケージを作る前に、同梱する Swift ヘルパーを作る。
// 既定は両 CPU 向け（universal）。リリースの CPU ごとのジョブは PLY_MAC_ARCH（x64・arm64）でその CPU の分だけ作る（ビルドが半分で済む）。
// Windows のパッケージでは Swift を呼ばない。開発時はこのファイルを node で直接実行する。
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ARCHS = { x64: ['x86_64'], arm64: ['arm64'] };

function build({ root = path.resolve(__dirname, '..'), run = execFileSync, macArch = process.env.PLY_MAC_ARCH } = {}) {
  const cwd = path.join(root, 'desktop', 'computer', 'mac');
  const options = { cwd, stdio: 'inherit' };
  const archs = ARCHS[macArch] ?? ['arm64', 'x86_64'];
  const archFlags = archs.flatMap(arch => ['--arch', arch]);
  run('swift', ['build', '-c', 'release', ...archFlags], options);
  const bin = run('swift', ['build', '-c', 'release', ...archFlags, '--show-bin-path'], { cwd, encoding: 'utf8' }).trim();
  const source = path.join(bin, 'pleiad-computer-helper');
  run('lipo', [source, '-verify_arch', ...archs], options);
  const dist = path.join(cwd, 'dist');
  fs.mkdirSync(dist, { recursive: true });
  fs.copyFileSync(source, path.join(dist, 'pleiad-computer-helper'));
  fs.chmodSync(path.join(dist, 'pleiad-computer-helper'), 0o755);
}

// リリースのジョブは、ヘルパーを先に（キャッシュから戻すか node scripts/build-computer-mac.cjs で）置き、PLY_COMPUTER_HELPER_PREBUILT=1 を付ける。
// そのとき、置いてあるヘルパーがこの CPU 向けなら作り直さない。CPU が合わない・無いときは、今までどおり作る
function prebuilt({ root, macArch = process.env.PLY_MAC_ARCH, env = process.env, run = execFileSync } = {}) {
  if (env.PLY_COMPUTER_HELPER_PREBUILT !== '1' || !ARCHS[macArch]) return false;
  const helper = path.join(root, 'desktop', 'computer', 'mac', 'dist', 'pleiad-computer-helper');
  if (!fs.existsSync(helper)) return false;
  try {
    run('lipo', [helper, '-verify_arch', ...ARCHS[macArch]], { stdio: 'ignore' });
    return true;
  } catch { return false; }
}

let built = false;
module.exports = async context => {
  if (context.electronPlatformName !== 'darwin' || built) return;
  const root = context.packager.projectDir;
  if (!prebuilt({ root })) build({ root });
  built = true;
};
module.exports.build = build;
module.exports.prebuilt = prebuilt;
if (require.main === module) build();
