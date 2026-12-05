// mac の bundle id 移行の通し試験（Issue #134・計画 §6.1）の共通の部品。
// 試験用の appId・製品名・データの置き場が、本物の Pleiad（旧 jp.ply.desktop・新 dev.pleiad.desktop）と重ならないことをここで止める。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'yaml';

// 置き場の既定の名前は core/paths.cjs だけが持つ（tests/lint-data-paths.mjs）。差し替え先・重なりの検査にはそこから取る
const realPaths = createRequire(import.meta.url)('../../core/paths.cjs');

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export const MIGTEST = Object.freeze({
  productName: 'PleiadMigTest',
  appName: 'PleiadMigTest.app',
  executable: 'PleiadMigTest',
  oldId: 'dev.pleiad.migtest.old',
  newId: 'dev.pleiad.migtest.new',
  teamId: '84HT58865U',
  supportName: 'PleiadMigTest',
  dataDirName: '.pleiad-migtest',
  runtimeDirName: 'pleiad-migtest-runtime',
  feedPort: 17641,
  feedHost: '127.0.0.1',
  fakeFeedOrigin: 'https://migtest.invalid',
  keychainService: 'PleiadMigTest Safe Storage',
});

export const VARIANTS = Object.freeze({
  old100: { key: 'old100', version: '1.0.0', bundleId: MIGTEST.oldId, bridge: false },
  old101: { key: 'old101', version: '1.0.1', bundleId: MIGTEST.oldId, bridge: true },
  new200: { key: 'new200', version: '2.0.0', bundleId: MIGTEST.newId, bridge: true },
});

export const feedBaseUrl = `http://${MIGTEST.feedHost}:${MIGTEST.feedPort}/`;
export const fakeFeedBaseUrl = `${MIGTEST.fakeFeedOrigin}/pleiad-mac.yml`;

const REAL = Object.freeze({
  oldId: 'jp.ply.desktop',
  newId: 'dev.pleiad.desktop',
  productNames: ['Pleiad', 'Ply'],
  keychainServices: ['Pleiad Safe Storage', 'agent-host Safe Storage', 'Pleiad Dev Safe Storage'],
  pathNames: [realPaths.DATA_DIR_NAME, realPaths.DEV_DATA_DIR_NAME, realPaths.RUNTIME_DIR_NAME, '.pleiad', 'pleiad-runtime'],
});

/** 試験用の識別子・名前・置き場が本物と重ならないこと。重なれば投げる（CI が本物のデータ・Keychain に触れないための関所） */
export function assertMacMigtestIsolated(names = MIGTEST) {
  const bad = [];
  if ([REAL.oldId, REAL.newId].includes(names.oldId) || [REAL.oldId, REAL.newId].includes(names.newId)) bad.push('bundle id');
  if (names.oldId === names.newId) bad.push('test bundle ids are not distinct');
  if (REAL.productNames.includes(names.productName)) bad.push('product name');
  if (REAL.keychainServices.includes(names.keychainService)) bad.push('keychain service');
  if (REAL.pathNames.includes(names.dataDirName) || REAL.pathNames.includes(names.runtimeDirName)) bad.push('data/runtime directory');
  if (/\bagent-host\b|\bply\b/i.test(`${names.oldId} ${names.newId} ${names.productName} ${names.dataDirName} ${names.runtimeDirName}`)) bad.push('legacy name in test names');
  if (bad.length) throw new Error(`mac migration test setup overlaps the real app: ${bad.join(', ')}`);
  return true;
}

export function replaceOnce(text, from, to, label) {
  const first = text.indexOf(from);
  if (first < 0) throw new Error(`missing patch target: ${label}`);
  if (text.indexOf(from, first + from.length) >= 0) throw new Error(`patch target is not unique: ${label}`);
  return text.slice(0, first) + to + text.slice(first + from.length);
}

function patchFile(root, rel, patch) {
  const file = path.join(root, rel);
  const before = fs.readFileSync(file, 'utf8');
  const after = patch(before);
  if (after === before) throw new Error(`patch made no change: ${rel}`);
  fs.writeFileSync(file, after);
  return { file: rel, before, after };
}

/**
 * ビルド用の checkout を試験用に書き換える。本物の実装の差し替えポイント（id・名前・置き場）が変わっていればここで止まる。
 * 生成する desktop/migtest-mode.cjs は配布物には入らず、この試験用ビルドだけに入る。
 */
export function patchMigtestSource(root = repoRoot) {
  assertMacMigtestIsolated();
  const patches = [];
  patches.push(patchFile(root, 'core/paths.cjs', text => {
    let out = replaceOnce(text, `const DATA_DIR_NAME = '${realPaths.DATA_DIR_NAME}';`, `const DATA_DIR_NAME = '${MIGTEST.dataDirName}';`, 'data dir name');
    out = replaceOnce(out, `const RUNTIME_DIR_NAME = '${realPaths.RUNTIME_DIR_NAME}';`, `const RUNTIME_DIR_NAME = '${MIGTEST.runtimeDirName}';`, 'runtime dir name');
    // macOS には LOCALAPPDATA が無い。open から起こしても環境変数を渡せないので、試験用ビルドでは専用の実行場所を焼き込む
    out = replaceOnce(out,
      '  return localAppData ? [path.join(localAppData, RUNTIME_DIR_NAME), path.join(localAppData, RUNTIME_FALLBACK_DIR)] : [];',
      `  return localAppData ? [path.join(localAppData, RUNTIME_DIR_NAME), path.join(localAppData, RUNTIME_FALLBACK_DIR)] : [path.join(os.homedir(), 'Library', 'Application Support', '${MIGTEST.runtimeDirName}')];`,
      'mac runtime fallback');
    return out;
  }));
  patches.push(patchFile(root, 'desktop/mac-bridge.cjs', text => {
    let out = replaceOnce(text, "const LEGACY_APP_NAME = 'Pleiad.app';", `const LEGACY_APP_NAME = '${MIGTEST.appName}';`, 'legacy app name');
    out = replaceOnce(out, "const INSTALL_PATH = '/Applications/Pleiad.app';", `const INSTALL_PATH = '/Applications/${MIGTEST.appName}';`, 'install path');
    return out;
  }));
  patches.push(patchFile(root, 'desktop/mac-bridge-swap.sh', text => {
    let out = replaceOnce(text, 'APP_NAME=Pleiad.app', `APP_NAME=${MIGTEST.appName}`, 'shell app name');
    // 途中で止める試験が確実に 1 回目の mv の後で止められるよう、この試験用ビルドだけに短い間を入れる。
    // 実際の製品のスクリプトには入れない。pid は CI が TERM を送るためだけに書く
    out = replaceOnce(out,
      '  mv "$target" "$work/old.app" || exit 1\n',
      '  mv "$target" "$work/old.app" || exit 1\n  printf \'%s\\n\' "$$" > "$legacy/../migtest-swap.pid" 2>/dev/null || true\n  sleep 4\n',
      'swap interruption window');
    return out;
  }));
  patches.push(patchFile(root, 'desktop/main.cjs', text => {
    let out = text.split("path.join(app.getPath('appData'), 'Pleiad')").join(`path.join(app.getPath('appData'), '${MIGTEST.supportName}')`);
    if (out === text) throw new Error('missing patch target: support dir');
    out = replaceOnce(out,
      "const { isLegacySecretsMode, runLegacySecrets, checkLegacyCaller } = require('./legacy-secrets.cjs');",
      "const { isLegacySecretsMode, runLegacySecrets, checkLegacyCaller } = require('./legacy-secrets.cjs');\nconst { isMigtestMode, runMigtestMode } = require('./migtest-mode.cjs');",
      'migtest require');
    out = replaceOnce(out,
      'else if (!app.requestSingleInstanceLock()) app.quit();',
      'else if (isMigtestMode(process.argv)) runMigtestMode(process.argv);\nelse if (!app.requestSingleInstanceLock()) app.quit();',
      'migtest mode branch');
    return out;
  }));
  fs.copyFileSync(path.join(root, 'scripts', 'mac-migtest', 'migtest-mode.cjs'), path.join(root, 'desktop', 'migtest-mode.cjs'));
  return patches;
}

/** package.json を版ごとに書き換える。macBridge は extraMetadata へも入れるが、版本体にも入れておき、どちらの読み方でも同じになるようにする */
export function writeVariantPackage(root, variant) {
  const file = path.join(root, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
  pkg.version = variant.version;
  if (variant.bridge) pkg.macBridge = { bundleId: MIGTEST.newId, teamId: MIGTEST.teamId, elevate: 'sudo' };
  else delete pkg.macBridge;
  fs.writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`);
}

/** electron-builder.yml を本物と同じ形で読み、mac arm64・試験用の id・generic feed だけ差し替えた設定 */
export function builderConfig(root, variant, outputDir) {
  const file = path.join(root, 'electron-builder.yml');
  const config = parse(fs.readFileSync(file, 'utf8'));
  config.appId = variant.bundleId;
  config.productName = MIGTEST.productName;
  config.artifactName = 'PleiadMigTest-${version}-${os}-${arch}.${ext}';
  config.directories = { ...(config.directories ?? {}), output: outputDir };
  // 橋の確かめ（desktop/mac-bridge.cjs の verifyCommands）に spctl があり、公証の無い版は通らない。だから 3 版とも公証する
  // （公証は本物の配布と同じ afterSign。electron-builder 側の公証は止める）
  config.mac = {
    ...(config.mac ?? {}),
    target: [{ target: 'dmg', arch: ['arm64'] }, { target: 'zip', arch: ['arm64'] }],
    hardenedRuntime: true,
    notarize: false,
  };
  config.afterSign = path.join(root, 'scripts', 'notarize-mac.cjs');
  config.beforePack = path.join(root, 'scripts', 'build-computer-mac.cjs');
  config.afterPack = path.join(root, 'scripts', 'after-pack.cjs');
  delete config.win;
  delete config.nsis;
  config.forceCodeSigning = true;
  config.extraMetadata = {
    plyRelease: true,
    migtest: true,
    version: variant.version,
    ...(variant.bridge ? { macBridge: { bundleId: MIGTEST.newId, teamId: MIGTEST.teamId, elevate: 'sudo' } } : {}),
  };
  // channel は書かない（既定の latest）。electron-updater は mac で channel に「-mac」を足して latest-mac.yml を取りに行く。
  // channel: 'latest-mac' と書くと latest-mac-mac.yml を取りに行って 404 になり、同じ id の更新（a）が始まらない
  config.publish = [{ provider: 'generic', url: feedBaseUrl }];
  config.generateUpdatesFilesForAllChannels = false;
  return config;
}


/** feed に置く zip の名前。橋の feed の読み（parseBridgeFeed）は CPU の名前（arm64）を含む zip だけを選ぶ */
export function feedZipName(key) {
  return `${key}-arm64.zip`;
}

export function sha512Base64(file) {
  return crypto.createHash('sha512').update(fs.readFileSync(file)).digest('base64');
}

export function feedYaml({ version, zipName, zipFile, bundleId = null }) {
  const doc = {
    version,
    files: [{ url: zipName, sha512: sha512Base64(zipFile), size: fs.statSync(zipFile).size }],
    path: zipName,
    sha512: sha512Base64(zipFile),
    releaseDate: new Date().toISOString(),
  };
  if (bundleId) doc.bundleId = bundleId;
  return stringify(doc);
}

export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

export function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
