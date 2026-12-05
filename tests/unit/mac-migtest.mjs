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

  // 書き換えた後でも隔離の確かめが本物の置き場を見失わない（build.mjs が core/paths.cjs を試験用に書き換えた後、runner.mjs が同じ確かめを走らせる）
  const gitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-migtest-git-'));
  try {
    const git = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args], { cwd: gitDir, encoding: 'utf8' });
    const sources = ['core/paths.cjs', 'desktop/mac-bridge.cjs', 'desktop/mac-bridge-swap.sh', 'desktop/main.cjs', 'scripts/mac-migtest/migtest-mode.cjs'];
    copyInto(gitDir, sources);
    const committed = git('init', '-q').status === 0 && git('add', '-A').status === 0 && git('commit', '-q', '-m', 'pristine').status === 0;
    if (!committed) {
      t.ok('（git が使えない環境なので、書き換え後の隔離の確かめは省いた）', true);
    } else {
      const pristine = lib.realIdentity();
      lib.patchMigtestSource(gitDir);
      const onDisk = fs.readFileSync(path.join(gitDir, 'core/paths.cjs'), 'utf8');
      t.ok('前提: 書き換え後のディスクの core/paths.cjs は試験用の置き場の名前になっている', onDisk.includes(`'${MIGTEST.dataDirName}'`) && onDisk.includes(`'${MIGTEST.runtimeDirName}'`));
      const after = lib.realIdentity(gitDir);
      t.ok('書き換え後でも、本物の置き場の名前は書き換える前の値（git の HEAD）から取れる',
        JSON.stringify(after.pathNames) === JSON.stringify(pristine.pathNames) && !after.pathNames.includes(MIGTEST.dataDirName) && !after.pathNames.includes(MIGTEST.runtimeDirName));
      t.ok('書き換え後でも、隔離の確かめは通る（試験用の置き場は本物と重ならない）', lib.assertMacMigtestIsolated(MIGTEST, after) === true);
      const clashAfter = (patch) => { try { lib.assertMacMigtestIsolated({ ...MIGTEST, ...patch }, after); return false; } catch { return true; } };
      t.ok('書き換え後でも、本物の置き場・id・鍵束の項目と重なる名前は止める', clashAfter({ dataDirName: pristine.pathNames[0] }) && clashAfter({ runtimeDirName: pristine.pathNames[2] }) && clashAfter({ newId: 'dev.pleiad.desktop' }) && clashAfter({ keychainService: 'Pleiad Safe Storage' }));
      // 以前の不具合: 書き換え後のディスクの版から本物の置き場を読むと、試験用の名前と同じになり、確かめが必ず落ちる
      const diskNames = ['DATA_DIR_NAME', 'DEV_DATA_DIR_NAME', 'RUNTIME_DIR_NAME'].map(name => new RegExp(`^const ${name} = '([^']+)';`, 'm').exec(onDisk)?.[1]);
      let overlapped = false;
      try { lib.assertMacMigtestIsolated(MIGTEST, { ...pristine, pathNames: diskNames }); } catch { overlapped = true; }
      t.ok('（再現）書き換え後のディスクの版を「本物」として読むと重なって止まる。これを避けるため HEAD から読む', overlapped);
      let refused = false;
      try { lib.realPathNames(gitDir, { git: false }); } catch { refused = true; }
      t.ok('git から読めず、ディスクの版が書き換え済みなら、黙って通さず止まる', refused);
      t.ok('書き換え前のディスクの版は、git が無くても読める', JSON.stringify(lib.realPathNames(root, { git: false })) === JSON.stringify(pristine.pathNames.slice(0, 3)));
    }
  } finally {
    fs.rmSync(gitDir, { recursive: true, force: true });
  }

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
    // 同じ id の更新（a）が取りに行く feed のファイル名。channel に「latest-mac」を書くと electron-updater が「-mac」を足して latest-mac-mac.yml（404）を取りに行く
    const { GenericProvider } = require('electron-updater/out/providers/GenericProvider');
    const { getChannelFilename } = require('electron-updater/out/util');
    const channelFileOf = (publish, platform) => getChannelFilename(new GenericProvider(publish, { channel: null }, { platform, executor: null }).channel);
    t.ok('設定は channel を書かない（既定のまま）', !('channel' in config.publish[0]));
    t.ok('mac の更新は latest-mac.yml を取りに行く（feed に置くファイルと同じ名前）', channelFileOf(config.publish[0], 'darwin') === 'latest-mac.yml');
    t.ok('channel に latest-mac を書くと latest-mac-mac.yml を取りに行って噛み合わない（書かない理由）', channelFileOf({ ...config.publish[0], channel: 'latest-mac' }, 'darwin') === 'latest-mac-mac.yml');
    t.ok('橋なし・橋あり版の設定も同じ名前を取りに行く', ['old100', 'old101'].every(key => channelFileOf(lib.builderConfig(dir, VARIANTS[key], 'out').publish[0], 'darwin') === 'latest-mac.yml'));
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
  t.ok('作りのスクリプトが構文として通る', scriptsOk && syntaxOk(path.join(root, 'scripts', 'mac-migtest', 'legacy-parent.cjs')) && syntaxOk(path.join(root, 'scripts', 'mac-migtest', 'migtest-mode.cjs')) && syntaxOk(path.join(root, 'scripts', 'mac-migtest', 'summary.mjs')));

  // 結果の要約: 項目・確かめ 1 つずつ・片付けの警告が出る。片付けの失敗があっても確かめの結果が残る
  const { renderSummary, renderMissing } = await import(pathToFileURL(path.join(root, 'scripts', 'mac-migtest', 'summary.mjs')).href);
  const rendered = renderSummary({ results: [
    { name: 'a', ok: true },
    { name: 'e', ok: false, error: 'first line\nsecond', checks: [{ name: 'secret readable', ok: true }, { name: 'gate refuses', ok: false, error: 'not forbidden' }], cleanupWarnings: ['remove x: ENOTEMPTY'] },
  ] });
  t.ok('要約に項目の成否が出る', rendered.includes('- ok: a') && rendered.includes('- NOT OK: e — first line') && !rendered.includes('second'));
  t.ok('要約に確かめ 1 つずつ（成否とも）と片付けの警告が出る', rendered.includes('  - ok: secret readable') && rendered.includes('  - NOT OK: gate refuses — not forbidden') && rendered.includes('cleanup warning: remove x: ENOTEMPTY'));
  t.ok('結果の無いときは、ログを見るよう出す', /step logs/.test(renderMissing()));

  // runner の作り（macOS でしか走らせられないので、持つべき性質を文字で見る）
  const runnerSource = fs.readFileSync(path.join(root, 'scripts', 'mac-migtest', 'runner.mjs'), 'utf8');
  t.ok('片付けはプロセスの終わりを出来事で待ち、消してよい場所を許可リストで絞る', runnerSource.includes('async function stopProcesses') && runnerSource.includes('assertTestPath') && runnerSource.includes('TEST_PATHS.includes(target)'));
  t.ok('片付けの失敗は警告に回し、確かめの結果を失わない（e の確かめは 1 つずつ記録する）', runnerSource.includes('cleanupWarnings') && (runnerSource.match(/\bcheck\('/g) ?? []).length >= 3);
  t.ok('落ちた項目の記録を ::group:: でログへ出し、秘密の値は伏せる', runnerSource.includes('::group::') && runnerSource.includes("'ciphertext'") && runnerSource.includes('[redacted]'));
  t.ok('秘密の暗号文はレポートの artifact に入れない', !/reportDir, `\$\{name\}-secret/.test(runnerSource));
  const modeSource = fs.readFileSync(path.join(root, 'scripts', 'mac-migtest', 'migtest-mode.cjs'), 'utf8');
  t.ok('Squirrel の試験は、更新・本体の出来事とアプリの終了を順に結果へ残す', ['native:', 'updater:update-downloaded', 'updater:quit-and-install', 'app:before-quit', "phase: 'progress'"].every(text => modeSource.includes(text)));
  t.ok('Squirrel の試験は updater と native の両方の error で文・code・domain を報告に入れ、終わりの phase を progress で上書きしない',
    modeSource.includes("native.on('error', error => failWith('native:error', 'error', error))")
    && modeSource.includes("autoUpdater.on('error', error => failWith('updater:error', 'error', error))")
    && modeSource.includes('domain:')
    && modeSource.includes('finalReport'));

  // 項目 b（id をまたぐ Squirrel 更新の断り）の判定
  const { evaluateSquirrelCrossIdRejection, SQUIRREL_REJECT_DOMAIN, SQUIRREL_REJECT_MESSAGE } = await import(pathToFileURL(path.join(root, 'scripts', 'mac-migtest', 'runner.mjs')).href);
  const rejectEvents = [
    'updater:checking-for-update',
    'updater:update-available',
    'updater:update-downloaded',
    'updater:quit-and-install',
    'native:checking-for-update',
    'native:update-available',
    'updater:error',
    'native:error',
  ].map(eventName => ({ at: '2026-01-01T00:00:00.000Z', name: eventName }));
  const goodReport = {
    ok: false,
    phase: 'error',
    last: 'native:error',
    error: `${SQUIRREL_REJECT_MESSAGE} for ${MIGTEST.oldId} within file:///tmp/update.test/`,
    code: 2,
    domain: SQUIRREL_REJECT_DOMAIN,
    events: rejectEvents,
  };
  const baseCheck = (report, overrides = {}) => evaluateSquirrelCrossIdRejection({
    report,
    actualVersion: VARIANTS.old101.version,
    actualBundleId: MIGTEST.oldId,
    ...overrides,
  });
  const accepted = baseCheck(goodReport);
  t.ok('項目 b: update-available と update-downloaded の後に SQRLUpdaterErrorDomain の断りで終わり、元の id・元の版のままなら ok',
    accepted.ok === true && accepted.errorPhase === 'error' && accepted.domain === SQUIRREL_REJECT_DOMAIN && accepted.code === 2);
  t.ok('項目 b: updater:error のみ・native:error のみで終わっても、条件を満たせば ok',
    baseCheck({ ...goodReport, last: 'updater:error', events: rejectEvents.slice(0, -1) }).ok === true
    && baseCheck({ ...goodReport, events: rejectEvents.filter(event => event.name !== 'updater:error') }).ok === true);
  t.ok('項目 b: phase が progress のまま（error・domain なし）の報告は not ok',
    baseCheck({ phase: 'progress', last: 'native:error', events: rejectEvents }).ok === false);
  t.ok('項目 b: domain が SQRLUpdaterErrorDomain 以外または無しなら not ok',
    baseCheck({ ...goodReport, domain: 'NSCocoaErrorDomain' }).ok === false
    && baseCheck({ ...goodReport, domain: null }).ok === false);
  t.ok('項目 b: 断りの文が無い・別のエラー文なら not ok',
    baseCheck({ ...goodReport, error: '' }).ok === false
    && baseCheck({ ...goodReport, error: 'Code signature invalid' }).ok === false);
  t.ok('項目 b: update-available や update-downloaded の前に落ちたなら not ok',
    baseCheck({ ...goodReport, phase: 'download-error', events: rejectEvents.slice(0, 2) }).ok === false
    && baseCheck({ ...goodReport, events: rejectEvents.filter(event => event.name !== 'updater:update-downloaded') }).ok === false
    && baseCheck({ ...goodReport, events: [{ at: '2026-01-01T00:00:00.000Z', name: 'updater:error' }, ...rejectEvents] }).ok === false);
  t.ok('項目 b: エラーの後に別の出来事が続いて終わったなら not ok',
    baseCheck({ ...goodReport, events: [...rejectEvents, { at: '2026-01-01T00:00:00.000Z', name: 'native:update-downloaded' }] }).ok === false);
  t.ok('項目 b: アプリの版や bundle id が変わっていたら not ok',
    baseCheck(goodReport, { actualVersion: VARIANTS.new200.version }).ok === false
    && baseCheck(goodReport, { actualBundleId: MIGTEST.newId }).ok === false);

  const workflow = fs.readFileSync(path.join(root, '.github', 'workflows', 'mac-migration-test.yml'), 'utf8');
  t.ok('artifact は結果（落ちても残る）と大きい成果物に分ける', /name: mac-migtest-report/.test(workflow) && /name: mac-migtest-artifacts/.test(workflow) && workflow.indexOf('name: mac-migtest-report') < workflow.indexOf('name: mac-migtest-artifacts') && !/name: mac-migtest\n/.test(workflow));
}
