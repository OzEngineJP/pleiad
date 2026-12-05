// mac の橋の署名つき通し試験（.github/workflows/mac-migration-test.yml・scripts/mac-migtest/）の「組み立て」だけを確かめる。
// 署名・公証・Squirrel・Keychain は macOS の runner でしか確かめられない。ここでは、試験用の id・置き場の焼き込み・feed の欄・設定が、
// 本物の橋（desktop/mac-bridge.cjs）の読み方と噛み合うこと、本物の Pleiad と重ならないことを、Windows でも通る形で見る。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const lib = await import(pathToFileURL(path.join(root, 'scripts', 'mac-migtest', 'lib.mjs')).href);
const bridge = require('../../desktop/mac-bridge.cjs');

export const name = 'mac-migtest';
export const title = 'mac の橋の署名つき通し試験: 試験用の id・置き場の隔離と焼き込み・feed が本物の橋の読み方に通ること・設定の組み立て';

const { MIGTEST, VARIANTS } = lib;

function copyInto(dest, rels) {
  for (const rel of rels) {
    const to = path.join(dest, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(root, rel), to);
  }
}

function syntaxOk(file) {
  return spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' }).status === 0;
}

export default async function (t) {
  // 隔離: 試験用の名前は本物と重ならない。重なる名前は止める
  t.ok('試験用の id・製品名・置き場・鍵束の項目は本物と重ならない', lib.assertMacMigtestIsolated() === true);
  const clash = (patch) => { try { lib.assertMacMigtestIsolated({ ...MIGTEST, ...patch }); return false; } catch { return true; } };
  t.ok('本物の旧い id・新しい id は止める', clash({ oldId: 'jp.ply.desktop' }) && clash({ newId: 'dev.pleiad.desktop' }));
  t.ok('旧い id と新しい id が同じなら止める', clash({ newId: MIGTEST.oldId }));
  t.ok('本物の製品名・鍵束の項目・置き場の名前は止める', clash({ productName: 'Pleiad' }) && clash({ keychainService: 'Pleiad Safe Storage' }) && clash({ dataDirName: '.agent-host' }) && clash({ runtimeDirName: 'pleiad-runtime' }));
  t.ok('試験用の名前に旧い名前（ply・agent-host）を使わない', !/ply|agent-host/i.test(`${MIGTEST.oldId} ${MIGTEST.newId} ${MIGTEST.productName} ${MIGTEST.dataDirName} ${MIGTEST.runtimeDirName} ${MIGTEST.keychainService}`));
  t.ok('Team は本物の橋の既定と同じ（公開の値）', MIGTEST.teamId === bridge.DEFAULT_TEAM_ID);

  // 3 つの版
  t.ok('3 版: 旧 1.0.0（橋なし）・旧 1.0.1（橋あり）・新 2.0.0（新しい id）',
    VARIANTS.old100.version === '1.0.0' && VARIANTS.old100.bridge === false && VARIANTS.old100.bundleId === MIGTEST.oldId
    && VARIANTS.old101.version === '1.0.1' && VARIANTS.old101.bridge === true && VARIANTS.old101.bundleId === MIGTEST.oldId
    && VARIANTS.new200.version === '2.0.0' && VARIANTS.new200.bundleId === MIGTEST.newId);

  // 作業用の checkout を作って、焼き込みを当てる
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-migtest-'));
  try {
    copyInto(dir, ['core/paths.cjs', 'desktop/mac-bridge.cjs', 'desktop/mac-bridge-swap.sh', 'desktop/main.cjs', 'scripts/mac-migtest/migtest-mode.cjs', 'package.json', 'electron-builder.yml']);
    const patches = lib.patchMigtestSource(dir);
    t.ok('置き場・入れ先・入れ替えの手順・main の 4 つのファイルへ焼き込む', patches.length === 4 && patches.every(p => p.before !== p.after));
    const paths = fs.readFileSync(path.join(dir, 'core/paths.cjs'), 'utf8');
    t.ok('データ・実行場所の名前が試験用になり、mac の実行場所の既定が付く', paths.includes(`'${MIGTEST.dataDirName}'`) && paths.includes(`'${MIGTEST.runtimeDirName}'`) && paths.includes("os.homedir(), 'Library', 'Application Support'"));
    const bridgeSource = fs.readFileSync(path.join(dir, 'desktop/mac-bridge.cjs'), 'utf8');
    t.ok('入れ先・旧い版の名前が試験用の app になる', bridgeSource.includes(`LEGACY_APP_NAME = '${MIGTEST.appName}'`) && bridgeSource.includes(`/Applications/${MIGTEST.appName}`));
    const swap = fs.readFileSync(path.join(dir, 'desktop/mac-bridge-swap.sh'), 'utf8');
    t.ok('入れ替えのスクリプトの app 名が試験用になり、途中で止める窓だけが足される（ASCII のまま）', swap.includes(`APP_NAME=${MIGTEST.appName}`) && swap.includes('migtest-swap.pid') && /^[\x00-\x7f]*$/.test(swap));
    const main = fs.readFileSync(path.join(dir, 'desktop/main.cjs'), 'utf8');
    t.ok('main の作業場所（appData の下）が試験用になり、通し試験の分岐が単一起動の前に入る',
      !main.includes("path.join(app.getPath('appData'), 'Pleiad')") && main.includes(`'${MIGTEST.supportName}'`) && main.indexOf('isMigtestMode(process.argv)') < main.indexOf('requestSingleInstanceLock'));
    t.ok('焼き込んだ後の JS が構文として通る', syntaxOk(path.join(dir, 'core/paths.cjs')) && syntaxOk(path.join(dir, 'desktop/mac-bridge.cjs')) && syntaxOk(path.join(dir, 'desktop/main.cjs')) && syntaxOk(path.join(dir, 'desktop/migtest-mode.cjs')));
    const sh = spawnSync('sh', ['-n', path.join(dir, 'desktop/mac-bridge-swap.sh')], { encoding: 'utf8' });
    t.ok('焼き込んだ後のスクリプトが sh の構文として通る（sh が無い環境では見ない）', sh.error ? true : sh.status === 0);
    let twice = false;
    try { lib.patchMigtestSource(dir); } catch { twice = true; }
    t.ok('焼き込みは二重に当たらない（元の文字列が無ければ止まる）', twice);

    // package.json
    lib.writeVariantPackage(dir, VARIANTS.old101);
    const pkg101 = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    t.ok('橋あり版の package.json は版と macBridge（新しい id・Team・sudo）を持つ', pkg101.version === '1.0.1' && pkg101.macBridge.bundleId === MIGTEST.newId && pkg101.macBridge.teamId === MIGTEST.teamId && pkg101.macBridge.elevate === 'sudo');
    lib.writeVariantPackage(dir, VARIANTS.old100);
    const pkg100 = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    t.ok('橋なし版は macBridge を持たない', pkg100.version === '1.0.0' && !('macBridge' in pkg100));
    t.ok('橋の設定が本物の橋の読みに通る（橋あり版は新しい id・sudo。橋なし版は既定）',
      bridge.bridgeConfig(pkg101).bundleId === MIGTEST.newId && bridge.bridgeConfig(pkg101).elevate === 'sudo' && bridge.bridgeConfig(pkg100).bundleId === bridge.DEFAULT_BUNDLE_ID);

    // electron-builder の設定
    const config = lib.builderConfig(dir, VARIANTS.new200, path.join(dir, 'out'));
    t.ok('設定は試験用の id・製品名・arm64 だけの zip と dmg・公証つきの署名', config.appId === MIGTEST.newId && config.productName === MIGTEST.productName
      && config.mac.target.every(target => target.arch.length === 1 && target.arch[0] === 'arm64') && config.mac.hardenedRuntime === true && config.forceCodeSigning === true
      && config.afterSign.endsWith('notarize-mac.cjs') && !config.win && !config.nsis);
    t.ok('設定の更新の配り先は手元の feed（GitHub の本物の配布先ではない）', config.publish.length === 1 && config.publish[0].provider === 'generic' && config.publish[0].url === lib.feedBaseUrl && lib.feedBaseUrl.startsWith('http://127.0.0.1:'));
    t.ok('橋なし版の設定は macBridge を持たず、橋あり版は新しい id を指す', !('macBridge' in lib.builderConfig(dir, VARIANTS.old100, 'out').extraMetadata) && lib.builderConfig(dir, VARIANTS.old101, 'out').extraMetadata.macBridge.bundleId === MIGTEST.newId);

    // feed が本物の橋の読み方に通る
    const zip = path.join(dir, 'new200.zip');
    fs.writeFileSync(zip, 'zip body');
    const zipName = lib.feedZipName('new200');
    t.ok('feed の zip 名は arm64 を含む（本物の読みは CPU に合う zip だけを選ぶ）', /arm64/.test(zipName) && zipName.endsWith('.zip'));
    const feed = bridge.parseBridgeFeed(lib.feedYaml({ version: '2.0.0', zipName, zipFile: zip, bundleId: MIGTEST.newId }), { arch: 'arm64', baseUrl: lib.fakeFeedBaseUrl });
    t.ok('橋の feed を本物の parseBridgeFeed が読める（id・版・zip・sha512・大きさ）', feed?.bundleId === MIGTEST.newId && feed.version === '2.0.0' && feed.url === `${MIGTEST.fakeFeedOrigin}/${zipName}` && feed.sha512 === lib.sha512Base64(zip) && feed.size === 8);
    const offer = bridge.offerFor({ feed, selfBundleId: MIGTEST.oldId, config: bridge.bridgeConfig(pkg101), currentVersion: '1.0.1' });
    t.ok('旧 1.0.1 の橋は 2.0.0 の申し出を受ける。新しい id の版・古い版には出さない', offer?.version === '2.0.0'
      && bridge.offerFor({ feed, selfBundleId: MIGTEST.newId, config: bridge.bridgeConfig(pkg101), currentVersion: '1.0.1' }) === null
      && bridge.offerFor({ feed, selfBundleId: MIGTEST.oldId, config: bridge.bridgeConfig(pkg101), currentVersion: '2.0.0' }) === null);
    const plain = bridge.parseBridgeFeed(lib.feedYaml({ version: '1.0.1', zipName: lib.feedZipName('old101'), zipFile: zip }), { arch: 'arm64', baseUrl: lib.fakeFeedBaseUrl });
    t.ok('橋の欄（bundleId）が無い latest-mac.yml は橋の feed として読まない', plain === null);
    t.ok('latest-mac.yml の形（files・path・sha512）を持つ', /files:/.test(lib.feedYaml({ version: '1.0.1', zipName, zipFile: zip })) && /path: /.test(lib.feedYaml({ version: '1.0.1', zipName, zipFile: zip })));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // 本物の実装の上で、焼き込みの差し替え先が今もある（本物が変わったらここで止まる）
  const scriptsOk = ['build.mjs', 'runner.mjs', 'serve-feed.mjs', 'lib.mjs'].every(file => syntaxOk(path.join(root, 'scripts', 'mac-migtest', file)));
  t.ok('作りのスクリプトが構文として通る', scriptsOk && syntaxOk(path.join(root, 'scripts', 'mac-migtest', 'legacy-parent.cjs')));
}
