// Codex の実行ファイルの選び方: PATH の先頭ではなく、見つかった中で一番新しい安定版を選ぶ。実際の codex は起動しない（版は身代わりが返す）。
// 候補が複数・前リリースだけ・読めない・環境変数や設定で明示・版の読み直し（更新日時が変わったときだけ）を確かめる。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cliCommand, compareCliVersions, parseCliVersion, selectCliExecutable, cliCandidatePaths, inspectCliSelection, probeCliExecutable, windowsDriveInWsl } from '../../core/cli-installation.mjs';

export const name = 'codex-pick-newest';
export const title = 'Codex の実行ファイルの選び方: 見つかった中で一番新しい安定版・前リリースは安定版があれば選ばない・読めないものは外す・環境変数と設定が先';

const win = process.platform === 'win32';
const exeName = win ? 'codex.exe' : 'codex';

function put(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '');
  if (!win) fs.chmodSync(file, 0o755);
  return file;
}

export default async function (t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-codex-pick-'));
  try {
    // ---- 0. WSL の中では、Windows のドライブ（WSL が後ろに足す Windows の PATH）の CLI を候補にしない
    t.ok('WSL: /mnt/c/… の CLI は外す', windowsDriveInWsl('/mnt/c/Users/u/AppData/Roaming/npm/codex', { WSL_DISTRO_NAME: 'Ubuntu' }, 'linux'));
    t.ok('WSL: Linux の置き場の CLI は残す', !windowsDriveInWsl('/home/u/.nvm/versions/node/v24/bin/codex', { WSL_DISTRO_NAME: 'Ubuntu' }, 'linux'));
    t.ok('WSL の外（普通の Linux）の /mnt は外さない', !windowsDriveInWsl('/mnt/c/bin/codex', {}, 'linux'));

    // ---- 1. 版の読み取りと比べ方
    t.ok('版を読む: codex-cli 0.170.0', parseCliVersion('codex-cli 0.170.0\n')?.version === '0.170.0');
    t.ok('版を読む: 前リリースの印', parseCliVersion('codex-cli 0.175.0-alpha.2')?.prerelease === true);
    t.ok('版を読む: 読めない文字は null', parseCliVersion('error: nope') === null && parseCliVersion('') === null);
    t.ok('semver: 0.170.0 > 0.169.0・0.174.0 > 0.170.0', compareCliVersions('0.170.0', '0.169.0') > 0 && compareCliVersions('0.174.0', '0.170.0') > 0);
    t.ok('semver: 桁は数で比べる（0.100.0 > 0.99.0）', compareCliVersions('0.100.0', '0.99.0') > 0);
    t.ok('semver: 前リリースは同じ版の安定版より小さい', compareCliVersions('0.175.0-alpha.1', '0.175.0') < 0 && compareCliVersions('0.175.0-alpha.2', '0.175.0-alpha.1') > 0);

    // ---- 2. 置き場を用意（PATH 上・単体インストール版の current・app-server-daemon の current。releases は候補に入れない）
    const home = path.join(root, 'home');
    const pathDir = path.join(root, 'bin');
    const standalone = put(path.join(home, '.codex', 'packages', 'standalone', 'current', 'bin', exeName));
    const daemon = put(path.join(home, '.codex', 'packages', 'app-server-daemon', 'current', 'bin', exeName));
    const releases = put(path.join(home, '.codex', 'packages', 'standalone', 'releases', '0.999.0', 'bin', exeName));
    const onPath = put(path.join(pathDir, exeName));
    const dataDir = path.join(root, 'data');
    const env = { PATH: pathDir, HOME: home, USERPROFILE: home, PLEIAD_DATA: dataDir };
    const versions = new Map();
    let probes = 0;
    const probeVersion = (command) => {
      probes++;
      const key = path.resolve(command);
      const text = [...versions].find(([file]) => path.resolve(file) === key)?.[1];
      return text === undefined ? { ok: false, output: '', error: 'exit 1' } : { ok: true, output: text };
    };
    const logs = [];
    const common = { env, home, probeVersion, log: (line) => logs.push(line) };
    let n = 0;
    const select = (extra = {}) => selectCliExecutable('codex', { ...common, cacheDir: path.join(root, `cache-${n}`), ...extra });
    const same = (a, b) => a && b && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

    const found = cliCandidatePaths('codex', { env, home }).map((row) => path.resolve(row.path).toLowerCase());
    t.ok('候補: PATH・単体インストール版・app-server-daemon を拾い、releases は拾わない',
      [onPath, standalone, daemon].every((f) => found.includes(path.resolve(f).toLowerCase())) && !found.includes(path.resolve(releases).toLowerCase()), found.join(', '));

    // Windows のデスクトップアプリ（MSIX）に同梱の codex.exe。パッケージの版がパスに入るので、登録表の PackageRootFolder から辿る
    if (win) {
      const packageRoot = path.join(root, 'WindowsApps', 'OpenAI.Codex_26.1209.2770.0_x64__test');
      const bundled = put(path.join(packageRoot, 'app', 'resources', 'codex.exe'));
      const storeEnv = { ...env, LOCALAPPDATA: path.join(root, 'local-app-data') };
      const rows = cliCandidatePaths('codex', { env: storeEnv, home, platform: 'win32', storeQuery: () => [packageRoot] });
      t.ok('候補: Windows のデスクトップアプリに同梱の codex.exe を拾う', rows.some((row) => row.source === 'codex-app' && same(row.path, bundled)), rows.map((row) => row.path).join(', '));
      versions.set(bundled, 'codex-cli 0.177.1\n');
      n++;
      const storePick = select({ env: storeEnv, platform: 'win32', storeQuery: () => [packageRoot] });
      t.ok('候補が複数: デスクトップアプリの方が新しければそちらを選ぶ', same(storePick.path, bundled) && storePick.version === '0.177.1', JSON.stringify(storePick));
    }

    // ---- 3. 候補が複数: 一番新しい安定版（PATH の先頭が古くても）
    versions.set(onPath, 'codex-cli 0.169.0\n');
    versions.set(standalone, 'codex-cli 0.169.0\n');
    versions.set(daemon, 'codex-cli 0.170.0\n');
    versions.set(releases, 'codex-cli 0.999.0\n');
    n++;
    let r = select();
    t.ok('候補が複数: PATH の先頭（0.169.0）ではなく一番新しい 0.170.0 を選ぶ', same(r.path, daemon) && r.version === '0.170.0' && r.reason === 'latest-stable', JSON.stringify(r));
    t.ok('ログ: 選んだ実行ファイルと理由・候補と版を 1 行に出す', logs.some((l) => l.includes('selected') && l.includes('0.170.0') && l.includes('latest-stable') && l.includes('0.169.0')), logs.join('\n'));

    // ---- 4. 前リリースは、安定版があれば選ばない
    versions.set(standalone, 'codex-cli 0.175.0-alpha.3\n');
    n++;
    r = select();
    t.ok('前リリースの方が数字が大きくても、安定版があればそちらを選ぶ', same(r.path, daemon) && r.version === '0.170.0' && r.reason === 'latest-stable', JSON.stringify(r));

    // ---- 4b. デスクトップアプリに同梱の前リリースは、アプリが製品として使っている版なので安定版の側で比べる
    {
      const appHome = path.join(root, 'app-home');
      const appPathDir = path.join(root, 'app-path');
      const appLocal = path.join(root, 'app-local');
      const appData = path.join(root, 'app-data');
      const pathExe = put(path.join(appPathDir, 'codex.exe'));
      const daemonExe = put(path.join(appHome, '.codex', 'packages', 'app-server-daemon', 'current', 'bin', 'codex.exe'));
      const hashExe = put(path.join(appLocal, 'OpenAI', 'Codex', 'bin', 'hash123', 'codex.exe'));
      const packageRoot = path.join(root, 'WindowsApps', 'OpenAI.Codex_26.1215.2850.0_x64__test');
      const msixExe = put(path.join(packageRoot, 'app', 'resources', 'codex.exe'));
      const appEnv = { PATH: appPathDir, HOME: appHome, USERPROFILE: appHome, LOCALAPPDATA: appLocal, PLEIAD_DATA: appData };
      const appVersions = new Map([
        [pathExe, 'codex-cli 0.162.0\n'],
        [daemonExe, 'codex-cli 0.162.0\n'],
        [hashExe, 'codex-cli 0.162.0-alpha.2\n'],
        [msixExe, 'codex-cli 0.179.0-alpha.5.1\n'],
      ]);
      const appProbe = (command) => {
        const key = path.resolve(command);
        const text = [...appVersions].find(([file]) => path.resolve(file) === key)?.[1];
        return text === undefined ? { ok: false, output: '', error: 'exit 1' } : { ok: true, output: text };
      };
      const appCommon = { env: appEnv, home: appHome, platform: 'win32', storeQuery: () => [packageRoot], probeVersion: appProbe, log: () => {} };
      let appPick = selectCliExecutable('codex', { ...appCommon, cacheDir: path.join(root, 'cache-app-1') });
      t.ok('デスクトップアプリの前リリース: MSIX の 0.179.0-alpha.5.1 を安定版の側で比べて選ぶ',
        same(appPick.path, msixExe) && appPick.version === '0.179.0-alpha.5.1' && appPick.reason === 'latest-stable', JSON.stringify(appPick));
      const msixRow = appPick.candidates.find((row) => same(row.path, msixExe));
      t.ok('デスクトップアプリの前リリース: 候補の prerelease の札は事実のまま残す', msixRow?.source === 'codex-app' && msixRow.prerelease === true, JSON.stringify(msixRow));

      fs.mkdirSync(appData, { recursive: true });
      fs.writeFileSync(path.join(appData, 'prefs.json'), JSON.stringify({ codexCliPath: pathExe }));
      const inspectedApp = inspectCliSelection('codex', { ...appCommon, cacheDir: path.join(root, 'cache-app-inspect') });
      t.ok('設定画面: デスクトップアプリの前リリースも newerVersion の比べる側に入れる', inspectedApp.newerVersion === '0.179.0-alpha.5.1', JSON.stringify(inspectedApp));
      fs.rmSync(path.join(appData, 'prefs.json'));

      appVersions.set(pathExe, 'codex-cli 0.180.0-alpha.1\n');
      appVersions.set(msixExe, 'codex-cli 0.150.0-alpha.1\n');
      appPick = selectCliExecutable('codex', { ...appCommon, cacheDir: path.join(root, 'cache-app-2') });
      t.ok('PATH 上の前リリース: 安定版があれば今までどおり選ばない', same(appPick.path, daemonExe) && appPick.version === '0.162.0' && appPick.reason === 'latest-stable', JSON.stringify(appPick));
    }

    // ---- 4c. 同じ実体が PATH とデスクトップアプリ同梱の両方で見つかっても、codex-app の印を落とさない（落とすと古い安定版が選ばれる）
    {
      const dupHome = path.join(root, 'dup-home');
      const dupLocal = path.join(root, 'dup-local');
      const dupHash = put(path.join(dupLocal, 'OpenAI', 'Codex', 'bin', 'hash456', 'codex.exe'));
      const dupDaemon = put(path.join(dupHome, '.codex', 'packages', 'app-server-daemon', 'current', 'bin', 'codex.exe'));
      const dupCopyDir = path.join(root, 'dup-copy');
      const dupCopy = put(path.join(dupCopyDir, 'codex.exe'));
      const dupVersions = new Map([[dupHash, 'codex-cli 0.179.0-alpha.5.1\n'], [dupCopy, 'codex-cli 0.179.0-alpha.5.1\n'], [dupDaemon, 'codex-cli 0.162.0\n']]);
      const dupProbe = (command) => {
        const text = [...dupVersions].find(([file]) => path.resolve(file) === path.resolve(command))?.[1];
        return text === undefined ? { ok: false, output: '', error: 'exit 1' } : { ok: true, output: text };
      };
      const dupCommon = { home: dupHome, platform: 'win32', storeQuery: () => [], probeVersion: dupProbe, log: () => {} };
      // アプリの bin フォルダーが PATH に入っている（同じ実体が PATH と codex-app の両方で見つかる）
      const samePick = selectCliExecutable('codex', { ...dupCommon, env: { PATH: path.dirname(dupHash), HOME: dupHome, USERPROFILE: dupHome, LOCALAPPDATA: dupLocal, PLEIAD_DATA: path.join(root, 'dup-data') }, cacheDir: path.join(root, 'cache-dup-1') });
      t.ok('同じ実体が PATH とアプリ同梱の両方: codex-app として安定版の側で比べ、0.179.0-alpha.5.1 を選ぶ',
        same(samePick.path, dupHash) && samePick.version === '0.179.0-alpha.5.1' && samePick.candidates.find((row) => same(row.path, dupHash))?.source === 'codex-app', JSON.stringify(samePick));
      // PATH の写し（版とサイズが同じ別のファイル）が先に見つかる
      const copyPick = selectCliExecutable('codex', { ...dupCommon, env: { PATH: dupCopyDir, HOME: dupHome, USERPROFILE: dupHome, LOCALAPPDATA: dupLocal, PLEIAD_DATA: path.join(root, 'dup-data') }, cacheDir: path.join(root, 'cache-dup-2') });
      t.ok('版とサイズが同じ写しが PATH にあっても: codex-app の印は残り、0.179.0-alpha.5.1 を選ぶ',
        copyPick.version === '0.179.0-alpha.5.1' && copyPick.candidates.filter((row) => row.version === '0.179.0-alpha.5.1').length === 1 && copyPick.candidates.find((row) => row.version === '0.179.0-alpha.5.1')?.source === 'codex-app', JSON.stringify(copyPick));
    }

    // ---- 5. 前リリースだけ: その中で一番新しいもの
    versions.set(onPath, 'codex-cli 0.174.0-beta.1\n');
    versions.set(daemon, 'codex-cli 0.173.0-alpha.9\n');
    n++;
    r = select();
    t.ok('前リリースだけなら、その中で一番新しいものを選ぶ', same(r.path, standalone) && r.reason === 'latest-prerelease', JSON.stringify(r));

    // ---- 6. 読めないものは外す・全部読めなければ null
    versions.set(onPath, 'codex-cli 0.169.0\n');
    versions.delete(daemon);
    versions.set(standalone, 'garbage\n');
    n++;
    r = select();
    t.ok('読めないもの（起動失敗・版の文字が無い）は外し、読めたものから選ぶ', same(r.path, onPath) && r.version === '0.169.0', JSON.stringify(r));
    versions.clear();
    n++;
    r = select();
    t.ok('全部読めなければ、前と同じ findExecutable の結果に戻す（Codex を「無い」扱いにしない）', same(r.path, onPath) && r.version === null && r.reason === 'fallback-first-found', JSON.stringify(r));
    t.ok('ログ: 戻した理由（fallback-first-found）を出す', logs.some((l) => l.includes('fallback-first-found')), logs.join('\n'));

    // ---- 6b. 一時的な失敗（timeout）は覚えない: 次の呼び出しで読み直し、読めたらその版を選ぶ
    {
      let calls = 0;
      // PATH 先頭の 1 件だけが候補になるように、daemon だけを置いた別の home で試す
      const home2 = path.join(root, 'home2');
      const only = put(path.join(home2, '.codex', 'packages', 'app-server-daemon', 'current', 'bin', exeName));
      const env2 = { PATH: path.join(root, 'empty'), HOME: home2, USERPROFILE: home2, PLEIAD_DATA: dataDir };
      const flakyDir = path.join(root, 'cache-flaky');
      const flakyProbe = (command) => {
        calls++;
        if (calls === 1) return { ok: false, output: '', error: 'timeout' };
        return { ok: true, output: 'codex-cli 0.170.0\n' };
      };
      calls = 0;
      let clock = 1_000_000;
      const flaky = { env: env2, home: home2, cacheDir: flakyDir, probeVersion: flakyProbe, log: () => {}, now: () => clock };
      const a = selectCliExecutable('codex', flaky);
      t.ok('1 回目が timeout: その候補は読めず、前と同じ結果（findExecutable の先）に戻す', a.version === null && a.reason !== 'latest-stable', JSON.stringify(a));
      t.ok('timeout はファイルに残さない', !fs.existsSync(path.join(flakyDir, 'codex-cli-versions.json')) || !fs.readFileSync(path.join(flakyDir, 'codex-cli-versions.json'), 'utf8').includes(path.basename(only)));
      clock += 10_000;
      selectCliExecutable('codex', flaky);
      t.ok('timeout の直後（待ち時間の内）は読み直さない（毎ターンの前に --version を待たない）', calls === 1, `calls=${calls}`);
      clock += 600_000;
      const b = selectCliExecutable('codex', flaky);
      t.ok('待ち時間が過ぎたら読み直し、読めたのでその版（0.170.0）を選ぶ', same(b.path, only) && b.version === '0.170.0' && b.reason === 'latest-stable' && calls === 2, `calls=${calls} ${JSON.stringify(b)}`);
      const c = selectCliExecutable('codex', flaky);
      t.ok('読めた版は覚える（3 回目は --version を走らせない）', same(c.path, only) && calls === 2, `calls=${calls}`);
    }

    // ---- 6c. 起動できて exit 0 なのに版の字が無いものは、変わらない失敗として、このプロセスの間だけ覚える（ファイルには書かない）
    {
      const home3 = path.join(root, 'home3');
      const odd = put(path.join(home3, '.codex', 'packages', 'app-server-daemon', 'current', 'bin', exeName));
      const env3 = { PATH: path.join(root, 'empty'), HOME: home3, USERPROFILE: home3, PLEIAD_DATA: dataDir };
      const oddDir = path.join(root, 'cache-odd');
      let oddCalls = 0;
      const oddProbe = () => { oddCalls++; return { ok: true, output: 'garbage\n' }; };
      selectCliExecutable('codex', { env: env3, home: home3, cacheDir: oddDir, probeVersion: oddProbe, log: () => {} });
      selectCliExecutable('codex', { env: env3, home: home3, cacheDir: oddDir, probeVersion: oddProbe, log: () => {} });
      t.ok('版の字が無い失敗は、同じプロセスでは読み直さない', oddCalls === 1 && fs.existsSync(odd), `calls=${oddCalls}`);
      t.ok('版の字が無い失敗はファイルに書かない', !fs.existsSync(path.join(oddDir, 'codex-cli-versions.json')));
    }

    // ---- 7. 版の読み直しは、更新日時（かサイズ）が変わったときだけ
    versions.set(onPath, 'codex-cli 0.169.0\n');
    versions.set(daemon, 'codex-cli 0.170.0\n');
    versions.set(standalone, 'codex-cli 0.169.0\n');
    n++;
    const cacheDir = path.join(root, `cache-${n}`);
    probes = 0;
    select({ cacheDir });
    const first = probes;
    select({ cacheDir });
    t.ok('2 回目は --version を走らせない（結果を覚えている）', first >= 3 && probes === first, `first=${first} after=${probes}`);
    t.ok('覚えた結果をファイルに残す（再起動後も効く）', fs.existsSync(path.join(cacheDir, 'codex-cli-versions.json')));
    const later = new Date(Date.now() + 60_000);
    fs.utimesSync(daemon, later, later);
    versions.set(daemon, 'codex-cli 0.174.0\n');
    r = select({ cacheDir });
    t.ok('更新日時が変わったものだけ読み直す（1 件だけ増え、新しい版を選ぶ）', probes === first + 1 && same(r.path, daemon) && r.version === '0.174.0', `probes=${probes} ${JSON.stringify(r)}`);

    // ---- 8. cliCommand: 自動の選び方・環境変数・設定
    const argvAuto = cliCommand('codex', { ...common, cacheDir });
    t.ok('cliCommand: 自動のときは選んだ実行ファイルを返す', same(argvAuto?.[0], daemon), JSON.stringify(argvAuto));

    probes = 0;
    const viaEnv = cliCommand('codex', { ...common, env: { ...env, PLEIAD_CODEX_BIN: `"${onPath}" --flag` }, cacheDir: path.join(root, 'cache-env') });
    t.ok('cliCommand: PLEIAD_CODEX_BIN があればそれを使い（引数も保つ）、版は調べない', same(viaEnv?.[0], onPath) && viaEnv[1] === '--flag' && probes === 0, JSON.stringify(viaEnv));

    const chosen = put(path.join(root, 'chosen', exeName));
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'prefs.json'), JSON.stringify({ codexCliPath: chosen }));
    probes = 0;
    const viaPref = cliCommand('codex', { ...common, cacheDir: path.join(root, 'cache-pref') });
    t.ok('cliCommand: 設定（codexCliPath）で選んだパスがあれば、自動より先に使う', same(viaPref?.[0], chosen) && probes === 0, JSON.stringify(viaPref));
    const envWins = cliCommand('codex', { ...common, env: { ...env, PLEIAD_CODEX_BIN: `"${onPath}"` }, cacheDir: path.join(root, 'cache-both') });
    t.ok('cliCommand: 環境変数と設定の両方があれば環境変数が先', same(envWins?.[0], onPath), JSON.stringify(envWins));
    fs.rmSync(path.join(dataDir, 'prefs.json'));
    const missing = cliCommand('codex', { ...common, env: { ...env, PLEIAD_CODEX_BIN: path.join(root, 'nope', exeName) }, cacheDir: path.join(root, 'cache-missing') });
    t.ok('cliCommand: 指した先が無ければ自動で別のものに替えず null（利用者の指定を黙って無視しない）', missing === null, JSON.stringify(missing));

    // ---- 9. 設定画面の状態: 手で選んだ実行ファイル・無くなったときの自動への退避・任意パスの確認
    fs.writeFileSync(path.join(dataDir, 'prefs.json'), JSON.stringify({ codexCliPath: chosen }));
    versions.set(chosen, 'codex-cli 0.175.0-alpha.3\n');
    let inspected = inspectCliSelection('codex', { ...common, cacheDir: path.join(root, 'cache-inspect') });
    t.ok('設定画面: 手で選んだ前リリースは読めなくても手で選べる（自動には使わない）', inspected.mode === 'custom' && same(inspected.effective?.path, chosen) && inspected.effective?.prerelease === true, JSON.stringify(inspected));
    const missingChosen = path.join(root, 'gone', exeName);
    fs.writeFileSync(path.join(dataDir, 'prefs.json'), JSON.stringify({ codexCliPath: missingChosen }));
    inspected = inspectCliSelection('codex', { ...common, cacheDir: path.join(root, 'cache-inspect-missing') });
    t.ok('設定画面: 選んだパスが無くなったら ⚠ を出し、実際に使うものは自動へ退避する', inspected.missingSelected === true && !same(inspected.effective?.path, missingChosen), JSON.stringify(inspected));
    const fallbackPref = cliCommand('codex', { ...common, cacheDir: path.join(root, 'cache-pref-missing') });
    t.ok('cliCommand: 設定で選んだパスが無くなっても Codex を止めず自動へ退避する', fallbackPref && !same(fallbackPref[0], missingChosen), JSON.stringify(fallbackPref));
    fs.rmSync(path.join(dataDir, 'prefs.json'));
    const probed = probeCliExecutable('codex',chosen, { env, platform: process.platform, home, probeVersion });
    t.ok('任意パスの確認: 実行ファイルなら絶対パスと版を返す', same(probed.path, chosen) && probed.version === '0.175.0-alpha.3' && probed.prerelease === true, JSON.stringify(probed));
    const probedMissing = probeCliExecutable('codex',missingChosen, { env, platform: process.platform, home, probeVersion });
    t.ok('任意パスの確認: 無いものは missing を返す', probedMissing.exists === false, JSON.stringify(probedMissing));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
