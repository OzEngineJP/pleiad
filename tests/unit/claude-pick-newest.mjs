// Claude の実行ファイルの選び方: Codex と同じく、PATH の先頭ではなく見つかった中で一番新しい安定版を選ぶ。
// 実際の claude は起動しない（版は身代わりが返す）。候補の場所・複数・読めない候補・環境変数と設定・モデル一覧の目印を確かめる。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cliCommand, cliCandidatePaths, selectCliExecutable, inspectCliSelection, probeCliExecutable, configuredCliPath } from '../../core/cli-installation.mjs';

export const name = 'claude-pick-newest';
export const title = 'Claude の実行ファイルの選び方: 候補の場所・一番新しい安定版・読めない候補は外す・設定と環境変数が先';

const win = process.platform === 'win32';
const exeName = win ? 'claude.exe' : 'claude';

function put(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '');
  if (!win) fs.chmodSync(file, 0o755);
  return file;
}

export default async function (t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-claude-pick-'));
  try {
    const same = (a, b) => Boolean(a && b && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase());

    // ---- 1. 候補の場所: PATH のすべての項目・~/.local/bin・~/.claude/local・npm グローバル・WinGet Links（Windows）
    {
      const home = path.join(root, 'layout-home');
      const pathA = path.join(root, 'layout-bin-a');
      const pathB = path.join(root, 'layout-bin-b');
      const appData = path.join(root, 'layout-appdata');
      const localAppData = path.join(root, 'layout-localappdata');
      const npmPrefix = path.join(root, 'layout-npm-prefix');
      const localBin = put(path.join(home, '.local', 'bin', 'claude.exe'));
      const claudeLocal = put(path.join(home, '.claude', 'local', 'claude.exe'));
      const pathAExe = put(path.join(pathA, 'claude.exe'));
      const pathBExe = put(path.join(pathB, 'claude.exe'));
      const npmExe = put(path.join(appData, 'npm', 'claude.exe'));
      const wingetExe = put(path.join(localAppData, 'Microsoft', 'WinGet', 'Links', 'claude.exe'));
      const prefixExe = put(path.join(npmPrefix, 'claude.exe'));
      fs.writeFileSync(path.join(home, '.npmrc'), `prefix=${npmPrefix}\n`);
      const env = { PATH: `${pathA};${pathB}`, HOME: home, USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: localAppData };
      const rows = cliCandidatePaths('claude', { env, platform: 'win32', home });
      const has = (file, source) => rows.some((row) => same(row.path, file) && row.source === source);
      t.ok('候補: PATH のすべての項目を拾う（最初の 1 つだけでない）', has(pathAExe, 'path') && has(pathBExe, 'path'), JSON.stringify(rows));
      t.ok('候補: ~/.local/bin と ~/.claude/local を拾う', has(localBin, 'local-bin') && has(claudeLocal, 'claude-local'), JSON.stringify(rows));
      t.ok('候補: npm グローバル（%APPDATA%\\npm・.npmrc の prefix）を拾う', has(npmExe, 'npm-global') && has(prefixExe, 'npm-global'), JSON.stringify(rows));
      t.ok('候補: WinGet の Links を拾う', has(wingetExe, 'winget'), JSON.stringify(rows));
    }

    // ---- 2. 候補の場所: macOS（~/.local/bin・~/.claude/local・npm の prefix/bin）
    {
      const home = path.join(root, 'layout-mac-home');
      const pathDir = path.join(root, 'layout-mac-bin');
      const npmPrefix = path.join(root, 'layout-mac-prefix');
      const pathExe = put(path.join(pathDir, 'claude'));
      const localBin = put(path.join(home, '.local', 'bin', 'claude'));
      const claudeLocal = put(path.join(home, '.claude', 'local', 'claude'));
      const prefixExe = put(path.join(npmPrefix, 'bin', 'claude'));
      fs.writeFileSync(path.join(home, '.npmrc'), `prefix=${npmPrefix}\n`);
      const env = { PATH: pathDir, HOME: home };
      const rows = cliCandidatePaths('claude', { env, platform: 'darwin', home });
      const has = (file, source) => rows.some((row) => same(row.path, file) && row.source === source);
      // Windows では PATH の区切り（:）がドライブのコロンとぶつかるので、PATH の確認は Windows の節で行う
      t.ok('候補（macOS）: ~/.local/bin・~/.claude/local・npm の置き場を拾う',
        has(localBin, 'local-bin') && has(claudeLocal, 'claude-local') && has(prefixExe, 'npm-global') && (win || has(pathExe, 'path')), JSON.stringify(rows));
    }

    // ---- 3. 複数の claude から一番新しい安定版を選ぶ
    const home = path.join(root, 'home');
    const pathDir = path.join(root, 'bin');
    const oldOnPath = put(path.join(pathDir, exeName));
    const localBin = put(path.join(home, '.local', 'bin', exeName));
    const claudeLocal = put(path.join(home, '.claude', 'local', exeName));
    const dataDir = path.join(root, 'data');
    const env = { PATH: pathDir, HOME: home, USERPROFILE: home, PLEIAD_DATA: dataDir };
    const versions = new Map([
      [oldOnPath, '2.1.300 (Claude Code)\n'],
      [localBin, '2.1.328 (Claude Code)\n'],
      [claudeLocal, '2.1.330-alpha.1 (Claude Code)\n'],
    ]);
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
    const select = (extra = {}) => selectCliExecutable('claude', { ...common, cacheDir: path.join(root, `cache-${n}`), ...extra });

    let r = select();
    t.ok('複数の claude: PATH の先頭（2.1.300）ではなく一番新しい安定版（2.1.328）を選ぶ',
      same(r.path, localBin) && r.version === '2.1.328' && r.reason === 'latest-stable', JSON.stringify(r));
    t.ok('ログ: 選んだ実行ファイルと理由・候補と版を 1 行に出す',
      logs.some((l) => l.includes('claude CLI: selected') && l.includes('2.1.328') && l.includes('latest-stable') && l.includes('2.1.300')), logs.join('\n'));
    t.ok('キャッシュ: claude-cli-versions.json に書く（Codex のキャッシュと混ぜない）',
      fs.existsSync(path.join(root, 'cache-0', 'claude-cli-versions.json')) && !fs.existsSync(path.join(root, 'cache-0', 'codex-cli-versions.json')));

    // 前リリースだけなら、その中で一番新しいものを選ぶ
    versions.set(oldOnPath, '2.1.300-alpha.1 (Claude Code)\n');
    versions.set(localBin, '2.1.330-beta.1 (Claude Code)\n');
    n++;
    r = select();
    t.ok('前リリースだけなら、その中で一番新しいものを選ぶ', same(r.path, localBin) && r.version === '2.1.330-beta.1' && r.reason === 'latest-prerelease', JSON.stringify(r));

    // 読めない候補は外し、読めたものから選ぶ
    versions.delete(oldOnPath);
    versions.set(localBin, 'garbage\n');
    versions.set(claudeLocal, '2.1.330-beta.1 (Claude Code)\n');
    n++;
    r = select();
    t.ok('読めない候補（起動失敗・版の文字が無い）は外し、読めたものから選ぶ',
      same(r.path, claudeLocal) && r.version === '2.1.330-beta.1', JSON.stringify(r));

    // 全部読めなければ、最初に見つかった候補に戻す
    versions.clear();
    n++;
    r = select();
    t.ok('全部読めなければ、最初に見つかった候補に戻す（Claude を「無い」扱いにしない）',
      same(r.path, oldOnPath) && r.version === null && r.reason === 'fallback-first-found', JSON.stringify(r));
    t.ok('ログ: 戻した理由（fallback-first-found）を出す', logs.some((l) => l.includes('claude CLI: selected') && l.includes('fallback-first-found')), logs.join('\n'));

    // ---- 4. 環境変数・設定（claudeCliPath）・自動の優先順
    const chosen = put(path.join(root, 'chosen', exeName));
    versions.clear();
    versions.set(oldOnPath, '2.1.300 (Claude Code)\n');
    versions.set(localBin, '2.1.328 (Claude Code)\n');
    versions.set(chosen, '2.2.0 (Claude Code)\n');
    fs.mkdirSync(dataDir, { recursive: true });
    try { fs.rmSync(path.join(dataDir, 'prefs.json')); } catch { /* まだ無い */ }
    n++;
    const cacheDir = path.join(root, `cache-${n}`);
    const auto = cliCommand('claude', { env, home, cacheDir, probeVersion, log: () => {} });
    t.ok('cliCommand: 自動のときは選んだ実行ファイルを返す', same(auto?.[0], localBin) && auto?.cliSelection?.automatic === true, JSON.stringify(auto));

    fs.writeFileSync(path.join(dataDir, 'prefs.json'), JSON.stringify({ claudeCliPath: chosen }));
    t.ok('設定の読み取り: claudeCliPath を読む', configuredCliPath('claude', { env }) === chosen);
    const viaPref = cliCommand('claude', { env, home, cacheDir, probeVersion, log: () => {} });
    t.ok('cliCommand: 設定（claudeCliPath）で選んだパスがあれば、自動より先に使う',
      same(viaPref?.[0], chosen) && viaPref?.cliSelection?.automatic === false, JSON.stringify(viaPref));

    const viaEnv = cliCommand('claude', { env: { ...env, PLEIAD_CLAUDE_BIN: oldOnPath }, home, cacheDir, probeVersion, log: () => {} });
    t.ok('cliCommand: 環境変数と設定の両方があれば環境変数が先',
      same(viaEnv?.[0], oldOnPath) && viaEnv?.cliSelection?.automatic === false, JSON.stringify(viaEnv));

    const missingChosen = path.join(root, 'gone', exeName);
    fs.writeFileSync(path.join(dataDir, 'prefs.json'), JSON.stringify({ claudeCliPath: missingChosen }));
    n++;
    const missingPrefCache = path.join(root, `cache-${n}`);
    const fallbackPref = cliCommand('claude', { env, home, cacheDir: missingPrefCache, probeVersion, log: () => {} });
    t.ok('cliCommand: 設定で選んだパスが無くなっても Claude を止めず自動へ退避する', same(fallbackPref?.[0], localBin), JSON.stringify(fallbackPref));

    const missingEnv = cliCommand('claude', { env: { ...env, PLEIAD_CLAUDE_BIN: missingChosen }, home, cacheDir: missingPrefCache, probeVersion, log: () => {} });
    t.ok('cliCommand: 環境変数の指す先が無ければ別のものに替えず null（利用者の指定を黙って無視しない）', missingEnv === null, JSON.stringify(missingEnv));

    // ---- 5. 設定画面: 手で選んだパス・無くなったパス・読めないパス
    fs.writeFileSync(path.join(dataDir, 'prefs.json'), JSON.stringify({ claudeCliPath: chosen }));
    n++;
    const inspected = inspectCliSelection('claude', { env, home, cacheDir: path.join(root, `cache-${n}`), probeVersion, log: () => {} });
    t.ok('設定画面: 手で選んだパスは custom で effective に出る', inspected.mode === 'custom' && same(inspected.effective?.path, chosen), JSON.stringify(inspected));

    fs.writeFileSync(path.join(dataDir, 'prefs.json'), JSON.stringify({ claudeCliPath: missingChosen }));
    n++;
    const missing = inspectCliSelection('claude', { env, home, cacheDir: path.join(root, `cache-${n}`), probeVersion, log: () => {} });
    t.ok('設定画面: 選んだパスが無くなったら missingSelected を出し、実際に使うものは自動へ退避する',
      missing.missingSelected === true && same(missing.effective?.path, localBin), JSON.stringify(missing));

    // ---- 6. 任意パスの確認
    const probed = probeCliExecutable('claude',chosen, { env, home, probeVersion });
    t.ok('任意パスの確認: 実行ファイルなら絶対パスと版を返す', probed.exists && same(probed.path, chosen) && probed.version === '2.2.0', JSON.stringify(probed));
    const missingProbe = probeCliExecutable('claude',missingChosen, { env, home, probeVersion });
    t.ok('任意パスの確認: 無いものは missing を返す', missingProbe.exists === false, JSON.stringify(missingProbe));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
