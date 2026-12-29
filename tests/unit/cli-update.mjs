// エージェントの CLI の更新（core/cli-update.mjs）。偽の実行ファイルだけを使い、本物の claude・codex は起こさない。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cliUpdateEnv, cliUpdateHelp, cliUpdatePlan, updateCli } from '../../core/cli-update.mjs';
import { inspectCliSelection, installCommandOf } from '../../core/cli-installation.mjs';
import { pathKey } from '../../core/cli-launcher.mjs';
import { pidIsGone } from '../../core/process.mjs';
import { waitFor } from '../lib/holder-harness.mjs';
import { setUpdateMode, updateRuns, writeUpdatableCli } from '../lib/fake-updatable-cli.mjs';

export const name = 'cli-update';
export const title = 'CLI の更新: 決まった引数だけで走らせ、成功は読み直した版で決め、失敗は権限かそれ以外に分け、時間切れは子のプロセスごと止める';

const OLD = '2.1.100';
const NEW = '2.1.200';

export default async function (t) {
  const eq = (label, got, want) => t.ok(label, JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got));
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-cli-update-')));
  try {
    let n = 0;
    const place = (mode) => {
      const dir = path.join(root, `case-${n++}`);
      const bin = path.join(dir, 'bin');
      const home = path.join(dir, 'home');
      fs.mkdirSync(home, { recursive: true });
      const exe = writeUpdatableCli(bin, 'claude', OLD, NEW);
      setUpdateMode(bin, mode);
      const env = { ...process.env, [pathKey(process.env)]: bin, HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'roaming'), LOCALAPPDATA: path.join(home, 'local'),
        PLEIAD_DATA: path.join(dir, 'data'), PLEIAD_CLAUDE_BIN: '', CLAUDE_CONFIG_DIR: path.join(dir, 'elsewhere'), CLAUDECODE: '1', CLAUDE_CODE_OAUTH_TOKEN: 'x', DISABLE_UPDATES: '0' };
      // 候補は偽の CLI の置き場だけにする（この PC に入っている本物を候補にしない）
      const inspect = (options = {}) => {
        const info = inspectCliSelection('claude', { env, home, cacheDir: path.join(dir, 'cache'), log: () => {}, storeQuery: () => [], publishedVersion: NEW, ...options });
        if (!info.effective?.path?.startsWith(dir)) throw new Error(`outside the test place: ${info.effective?.path}`);
        return info;
      };
      return { bin, home, exe, env, inspect };
    };

    const ok = place('ok');
    t.ok('更新の前: 新しい版があると分かる', ok.inspect().newerVersion === NEW);
    const done = await updateCli('claude', { inspect: ok.inspect, env: ok.env, home: ok.home });
    const [run] = updateRuns(ok.bin);
    t.ok('成功: 版が上がり、新しい版の知らせが消える', done.ok === true && ok.inspect().effective.version === NEW && ok.inspect().newerVersion === null, JSON.stringify(done));
    t.ok('走らせるのは今使っている実行ファイルに update を付けたものだけ', updateRuns(ok.bin).length === 1 && JSON.stringify(run.args) === '["update"]', JSON.stringify(run.args));
    t.ok('作業場所はホーム', fs.realpathSync(run.cwd) === fs.realpathSync(ok.home), run.cwd);
    t.ok('会話の中で動いている印は渡さない。設定の置き場 CLAUDE_CONFIG_DIR・更新を止める DISABLE_UPDATES と、ほかの環境変数は残す',
      !run.env.some((key) => /^(?:CLAUDECODE|CLAUDE_CODE_)/i.test(key)) && run.env.includes('CLAUDE_CONFIG_DIR') && run.env.includes('DISABLE_UPDATES') && run.env.some((key) => key.toUpperCase() === 'PATH'));

    const same = place('same');
    const unchanged = await updateCli('claude', { inspect: same.inspect, env: same.env, home: same.home });
    t.ok('正常に終わっても版が変わらなければ失敗', unchanged.ok === false && unchanged.reason === 'failed' && updateRuns(same.bin).length === 1, JSON.stringify(unchanged));

    const denied = place('denied');
    eq('権限が無い: 分類だけを返す（CLI の出力は返さない）', await updateCli('claude', { inspect: denied.inspect, env: denied.env, home: denied.home }), { ok: false, reason: 'denied' });
    const busy = place('busy');
    eq('使用中のファイルで失敗: 権限の失敗とは言わない', await updateCli('claude', { inspect: busy.inspect, env: busy.env, home: busy.home }), { ok: false, reason: 'failed' });

    const hang = place('hang');
    const timedOut = await updateCli('claude', { inspect: hang.inspect, env: hang.env, home: hang.home, timeoutMs: 3_000 });
    const pids = JSON.parse(fs.readFileSync(path.join(hang.bin, 'pids.json'), 'utf8'));
    const stopped = await waitFor(() => pids.every(pidIsGone)).then(() => true, () => false);
    t.ok('時間切れ: 失敗になり、孫のプロセスまで止まる', timedOut.reason === 'failed' && stopped, JSON.stringify({ timedOut, pids }));

    // ---- 入れ方ごとの見分け（ファイルは読まない）
    const plan = (id, file, options = {}) => cliUpdatePlan(id, { path: file, source: options.source ?? 'path' }, { platform: 'linux', exists: (p) => (options.has ?? []).includes(p), resolve: (p) => p, ...options });
    const manual = (id, file, options) => { const p = plan(id, file, options); return p && !p.runnable ? p.command : `runnable:${p?.command}`; };
    eq('Homebrew: 入れた cask の名前でコマンドを出す', ['claude-code', 'claude-code@latest'].map((cask) => manual('claude', `/opt/homebrew/Caskroom/${cask}/2.1.100/claude`, { platform: 'darwin' })),
      ['brew upgrade claude-code', 'brew upgrade claude-code@latest']);
    eq('Homebrew の node で入れた npm の版は更新できる', manual('claude', '/opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/cli.js', { platform: 'darwin', source: 'homebrew' }), 'runnable:claude update');
    eq('WinGet', manual('claude', 'C:\\Users\\x\\AppData\\Local\\Microsoft\\WinGet\\Links\\claude.exe', { platform: 'win32', source: 'winget' }), 'winget upgrade Anthropic.ClaudeCode');
    eq('apt・apk・dnf・見分けられないもの', [['/var/lib/dpkg/info/claude-code.list'], ['/etc/apk/repositories'], ['/usr/bin/dnf'], []].map((has) => manual('claude', '/usr/bin/claude', { has })),
      ['sudo apt update && sudo apt upgrade claude-code', 'apk update && apk upgrade claude-code', 'sudo dnf upgrade claude-code', null]);
    eq('ネイティブ・npm は更新できる', [manual('claude', '/home/x/.local/share/claude/versions/2.1.100'), manual('claude', '/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js'), manual('codex', '/usr/local/bin/codex')],
      ['runnable:claude update', 'runnable:claude update', 'runnable:codex update']);
    eq('デスクトップアプリに同梱の Codex は、更新もコマンドも出さない', manual('codex', '/x/OpenAI/Codex/bin/1/codex', { source: 'codex-app' }), null);
    t.ok('更新の仕方の記述が無いエージェント・見つからない実行ファイル: 何も出さない', plan('opencode', '/usr/local/bin/opencode') === null && cliUpdatePlan('claude', { path: '/x', missing: true }) === null && cliUpdatePlan('claude', null) === null);
    eq('失敗の案内: それ以外は同じ更新のコマンド、権限は公式の入れ直し', [cliUpdateHelp('claude', 'failed', plan('claude', '/x')), cliUpdateHelp('claude', 'denied', plan('claude', '/x'))], ['claude update', installCommandOf('claude')]);
    eq('Codex: 入れ方の印は渡さず、置き場と入れる場所を決めるものは渡す', cliUpdateEnv('codex', { CODEX_HOME: 'x', CODEX_INSTALL_DIR: 'y', codex_managed_by_npm: '1', CODEX_MANAGED_BY_BUN: '1', PATH: 'p' }), { CODEX_HOME: 'x', CODEX_INSTALL_DIR: 'y', PATH: 'p' });
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
