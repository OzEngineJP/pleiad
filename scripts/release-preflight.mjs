import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
const pkg = JSON.parse(await fs.readFile('package.json', 'utf8'));
// タグは版から決まる 1 つだけ（安定版・β は v<版>、α は alpha-v<版>。desktop/release-channel.cjs）
const { releaseKind, releaseTag } = createRequire(import.meta.url)('../desktop/release-channel.cjs');
if (!releaseKind(pkg.version) || process.env.RELEASE_TAG !== releaseTag(pkg.version)) throw new Error('Tag must match package version');
createRequire(import.meta.url)('../electron-builder.release.cjs');
// node-pty は optionalDependencies（Linux の CI でビルドに失敗しても npm ci を止めないため）。
// 配布物には必ず入れる（Claude のアカウントの認可が疑似端末を使う。core/claude-login.mjs）。win / mac は prebuild を使う
const pty = createRequire(import.meta.url)('node-pty');
for (const arch of process.platform === 'win32' ? ['x64', 'arm64'] : process.platform === 'darwin' ? ['x64', 'arm64'] : []) {
  await fs.access(new URL(`../node_modules/node-pty/prebuilds/${process.platform}-${arch}/pty.node`, import.meta.url));
}
if (typeof pty.spawn !== 'function') throw new Error('node-pty を読み込めません');
// koffi（computer use）の Windows の本体は両 CPU の分が要る。npm ci はビルド機の分しか入れないので、ワークフローが arm64 を足す
if (process.platform === 'win32') for (const arch of ['x64', 'arm64']) {
  await fs.access(new URL(`../node_modules/@koromix/koffi-win32-${arch}/win32_${arch}/koffi.node`, import.meta.url));
}
// sherpa-onnx（ノートテイカーの話者を分ける。core/voice/voiceprint.mjs）も両 CPU の分が要る。npm ci はビルド機の分しか入れないので、
// ワークフローが Windows は arm64、macOS（Apple Silicon の 1 台で両方を作る）は x64 を足す
const sherpaOs = process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'darwin' : null;
if (sherpaOs) for (const arch of ['x64', 'arm64']) {
  await fs.access(new URL(`../node_modules/sherpa-onnx-${sherpaOs}-${arch}/sherpa-onnx.node`, import.meta.url));
}
