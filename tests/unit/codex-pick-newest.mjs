// Codex の実行ファイルの選び方: PATH の先頭ではなく、見つかった中で一番新しい安定版を選ぶ。実際の codex は起動しない（版は身代わりが返す）。
// 候補が複数・前リリースだけ・読めない・環境変数や設定で明示・版の読み直し（更新日時が変わったときだけ）を確かめる。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cliCommand, compareCodexVersions, parseCodexVersion, selectCodexExecutable, codexCandidatePaths } from '../../core/cli-installation.mjs';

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
    // ---- 1. 版の読み取りと比べ方
    t.ok('版を読む: codex-cli 0.170.0', parseCodexVersion('codex-cli 0.170.0\n')?.version === '0.170.0');
    t.ok('版を読む: 前リリースの印', parseCodexVersion('codex-cli 0.175.0-alpha.2')?.prerelease === true);
    t.ok('版を読む: 読めない文字は null', parseCodexVersion('error: nope') === null && parseCodexVersion('') === null);
    t.ok('semver: 0.170.0 > 0.169.0・0.174.0 > 0.170.0', compareCodexVersions('0.170.0', '0.169.0') > 0 && compareCodexVersions('0.174.0', '0.170.0') > 0);
    t.ok('semver: 桁は数で比べる（0.100.0 > 0.99.0）', compareCodexVersions('0.100.0', '0.99.0') > 0);
    t.ok('semver: 前リリースは同じ版の安定版より小さい', compareCodexVersions('0.175.0-alpha.1', '0.175.0') < 0 && compareCodexVersions('0.175.0-alpha.2', '0.175.0-alpha.1') > 0);

    // ---- 2. 置き場を用意（PATH 上・単体インストール版の current・app-server-daemon の current。releases は候補に入れない）
    const home = path.join(root, 'home');
    const pathDir = path.join(root, 'bin');
    const standalone = put(path.join(home, '.codex', 'packages', 'standalone', 'current', 'bin', exeName));
    const daemon = put(path.join(home, '.codex', 'packages', 'app-server-daemon', 'current', 'bin', exeName));
    const releases = put(path.join(home, '.codex', 'packages', 'standalone', 'releases', '0.999.0', 'bin', exeName));
    const onPath = put(path.join(pathDir, exeName));
    const dataDir = path.join(root, 'data');
    const env = { PATH: pathDir, HOME: home, USERPROFILE: home, AGENT_HOST_DATA: dataDir };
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
    const select = (extra = {}) => selectCodexExecutable({ ...common, cacheDir: path.join(root, `cache-${n}`), ...extra });
    const same = (a, b) => a && b && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

    const found = codexCandidatePaths({ env, home }).map((row) => path.resolve(row.path).toLowerCase());
    t.ok('候補: PATH・単体インストール版・app-server-daemon を拾い、releases は拾わない',
      [onPath, standalone, daemon].every((f) => found.includes(path.resolve(f).toLowerCase())) && !found.includes(path.resolve(releases).toLowerCase()), found.join(', '));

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
    t.ok('全部読めなければ選ばない（path は null）', r.path === null && r.reason === 'no-readable-candidate', JSON.stringify(r));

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
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
