// 登録・CLI の発見・画面の記述を、エージェントの一覧から全件確かめる。実際の CLI は起動しない。
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { AGENTS, DEFAULT_AGENT_IDS, agentPresentation } from '../../core/backends/agents.mjs';
import { cliCommand, installation, INSTALL_URLS, findExecutable, sameExecutablePath } from '../../core/cli-installation.mjs';
import { ROOT } from '../lib/server.mjs';

export const name = 'backend-registry';
export const title = '全エージェントの登録・CLI 差し替え・インストール案内・既定と指定順の記述';

export default async function (t) {
  for (const [id, agent] of Object.entries(AGENTS)) {
    if (!agent.cli) continue;
    const { binEnv, installUrl } = agent.cli;
    const saved = process.env[binEnv];
    try {
      process.env[binEnv] = `missing-pleiad-contract-${id}-${process.pid}`;
      t.ok(`${id}: CLI が無ければインストールの案内を返す`, cliCommand(id) === null && !installation(id).installed && INSTALL_URLS[id] === installUrl);
      process.env[binEnv] = `"${process.execPath}" --no-warnings`;
      const argv = cliCommand(id);
      t.ok(`${id}: 個別の環境変数で CLI と引数を差し替えられる`, argv?.[0] === process.execPath && argv?.[1] === '--no-warnings', JSON.stringify(argv));
    } finally {
      if (saved === undefined) delete process.env[binEnv]; else process.env[binEnv] = saved;
    }
  }
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-registry-'));
  try {
    const writeCli = async (dir, name) => {
      await fs.mkdir(dir, { recursive: true });
      const file = path.join(dir, process.platform === 'win32' ? `${name}.exe` : name);
      await fs.writeFile(file, 'x');
      if (process.platform !== 'win32') await fs.chmod(file, 0o755);
      return file;
    };
    for (const [id, agent] of Object.entries(AGENTS)) {
      if (!agent.cli) continue;
      const home = path.join(scratch, `home-${id}`);
      const shimDir = path.join(scratch, `shim-${id}`);
      const realDir = path.join(scratch, `real-${id}`);
      const emptyDir = path.join(scratch, `empty-${id}`);
      await fs.mkdir(emptyDir, { recursive: true });
      const shim = await writeCli(shimDir, agent.cli.exe);
      const real = await writeCli(realDir, agent.cli.exe);
      const probeVersion = (command) => {
        if (sameExecutablePath(command, shim)) return { ok: false, exitCode: 127, output: `The ${agent.cli.exe} CLI was not found. Run ${agent.cli.exe} in a terminal to install it.`, error: 'exit 127' };
        if (sameExecutablePath(command, real)) return { ok: true, output: `${agent.cli.exe} 1.2.3.` };
        return { ok: false, exitCode: 127, output: 'command not found', error: 'exit 127' };
      };
      const envFor = (dirs) => ({
        PATH: dirs.join(path.delimiter), HOME: home, USERPROFILE: home,
        LOCALAPPDATA: path.join(home, 'local'), APPDATA: path.join(home, 'appdata'), PLEIAD_DATA: path.join(home, 'data'),
      });
      const optionsFor = (dirs, cache) => ({
        env: envFor(dirs), home, cacheDir: path.join(scratch, `cache-${id}-${cache}`), probeVersion, log: () => {},
      });
      const shimOnly = optionsFor([shimDir], 'shim');
      t.ok(`${id}: 本体が無いことを告げる候補だけなら未インストールとして案内する`,
        cliCommand(id, shimOnly) === null && installation(id, shimOnly).installed === false);
      const both = cliCommand(id, optionsFor([shimDir, realDir], 'both'));
      t.ok(`${id}: 本体が無い候補が PATH の先でも、あとにある本物を選ぶ`, Boolean(both) && sameExecutablePath(both[0], real), JSON.stringify(both));
      const nothing = optionsFor([emptyDir], 'none');
      t.ok(`${id}: 候補が無ければ未インストールとして案内する`, cliCommand(id, nothing) === null && installation(id, nothing).installed === false);

      const winEnvFor = (dirs) => ({ ...envFor([]), PATH: dirs.join(';') });
      const winOptionsFor = (dirs, cache, probe) => ({
        env: winEnvFor(dirs), platform: 'win32', home, cacheDir: path.join(scratch, `cache-${id}-${cache}`), probeVersion: probe, log: () => {}, storeQuery: () => [],
      });
      const wrapperDir = path.join(scratch, `wrapper-${id}`);
      await fs.mkdir(wrapperDir, { recursive: true });
      const wrapper = path.join(wrapperDir, `${agent.cli.exe}.cmd`);
      await fs.writeFile(wrapper, `"%~dp0${agent.cli.exe}-real.exe" %*\r\n`);
      let wrapperProbes = 0;
      const wrapped = cliCommand(id, winOptionsFor([wrapperDir], 'wrapper', () => { wrapperProbes += 1; return { ok: true, output: '9.9.9' }; }));
      t.ok(`${id}: 解析できない包みだけでも、版を読める候補が無ければ従来どおり起動の候補にする`,
        Boolean(wrapped) && sameExecutablePath(wrapped[0], wrapper, 'win32') && installation(id, winOptionsFor([wrapperDir], 'wrapper-install', () => null)).installed === true && wrapperProbes === 0,
        JSON.stringify(wrapped));

      const recheckDir = path.join(scratch, `recheck-${id}`);
      await fs.mkdir(recheckDir, { recursive: true });
      const recheckExe = path.join(recheckDir, `${agent.cli.exe}.exe`);
      await fs.writeFile(recheckExe, 'x');
      let missingBody = true;
      const recheckProbe = (command) => {
        if (!sameExecutablePath(command, recheckExe, 'win32')) return { ok: false, exitCode: 127, output: 'command not found', error: 'exit 127' };
        return missingBody
          ? { ok: false, exitCode: 127, output: `The ${agent.cli.exe} CLI was not found.`, error: 'exit 127' }
          : { ok: true, output: `${agent.cli.exe} 2.0.0` };
      };
      const recheckCache = `recheck-${process.pid}`;
      const recheckOptions = (extra = {}) => ({ ...winOptionsFor([recheckDir], recheckCache, recheckProbe), ...extra });
      t.ok(`${id}: 本体不在を告げた候補だけなら未インストールのまま`, cliCommand(id, recheckOptions()) === null);
      missingBody = false;
      t.ok(`${id}: 通常の確認では本体不在の覚えを使う`, cliCommand(id, recheckOptions()) === null);
      const reprobed = cliCommand(id, recheckOptions({ forceProbe: true }));
      t.ok(`${id}: 明示の再確認では本体不在の覚えを使わず調べ直す`, Boolean(reprobed) && sameExecutablePath(reprobed[0], recheckExe, 'win32'), JSON.stringify(reprobed));

      if (!agent.cli.pickNewest) {
        const firstDir = path.join(scratch, `first-${id}`);
        const laterDir = path.join(scratch, `later-${id}`);
        await fs.mkdir(firstDir, { recursive: true });
        await fs.mkdir(laterDir, { recursive: true });
        const first = path.join(firstDir, `${agent.cli.exe}.exe`);
        const later = path.join(laterDir, `${agent.cli.exe}.exe`);
        await fs.writeFile(first, 'x');
        await fs.writeFile(later, 'x');
        const probes = [];
        const stopProbe = (command) => {
          probes.push(command);
          return { ok: true, output: `${agent.cli.exe} 3.0.0` };
        };
        const stopped = cliCommand(id, winOptionsFor([firstDir, laterDir], `stop-${process.pid}`, stopProbe));
        t.ok(`${id}: 版を比べないエージェントは最初に版を読めた候補で探索を打ち切る`,
          Boolean(stopped) && sameExecutablePath(stopped[0], first, 'win32') && probes.length === 1 && sameExecutablePath(probes[0], first, 'win32'),
          JSON.stringify({ stopped, probes }));
      }
    }
    const winBin = path.join(scratch, 'devin', 'cli', 'bin');
    await fs.mkdir(winBin, { recursive: true });
    await fs.writeFile(path.join(winBin, 'devin.exe'), '');
    t.ok('Windows の公式インストール先は PATH の更新前にも見つかる',
      findExecutable('devin', { LOCALAPPDATA: scratch }, 'win32') === path.join(winBin, 'devin.exe'));
    const index = pathToFileURL(path.join(ROOT, 'core/backends/index.mjs')).href;
    const legacyBoot = pathToFileURL(path.join(ROOT, 'core/legacy-env-boot.mjs')).href;
    const source = `
      await import(${JSON.stringify(legacyBoot)});
      const r = await import(${JSON.stringify(index)});
      const read = () => ({
        active: r.describeBackends(),
        selectable: Boolean(r.getBackend('pleiad-agent')),
        history: Boolean(r.sessionBackend('pleiad-agent')),
      });
      console.log(JSON.stringify(read()));
    `;
    const readRegistry = (ids, { legacy = false, cloud = false } = {}) => new Promise((resolve, reject) => {
      const env = { ...process.env, PLEIAD_DATA: path.join(scratch, 'data') };
      if (cloud) env.PLEIAD_KIND = 'cloud'; else delete env.PLEIAD_KIND;
      delete env.PLEIAD_BACKENDS;
      delete env.AGENT_HOST_BACKENDS; // legacy-name-ok
      if (ids !== null) env[legacy ? 'AGENT_HOST_BACKENDS' : 'PLEIAD_BACKENDS'] = ids.join(','); // legacy-name-ok
      for (const a of Object.values(AGENTS)) if (a.cli) env[a.cli.binEnv] = `missing-pleiad-contract-${process.pid}`;
      execFile(process.execPath, ['--input-type=module', '-e', source], { cwd: ROOT, env, timeout: 30_000 }, (error, stdout, stderr) => {
        if (error) reject(new Error(`${error.message}\n${stderr}`)); else {
          try { resolve(JSON.parse(stdout.trim())); } catch (e) { reject(e); }
        }
      });
    });
    const pc = await readRegistry(null);
    const defaults = pc.active;
    t.ok('既定のレジストリは記述順に並ぶ（CLI を起動せず読める）', defaults.map((b) => b.id).join() === DEFAULT_AGENT_IDS.join(), defaults.map((b) => b.id).join());
    for (const b of defaults) {
      const a = agentPresentation(b.id);
      t.ok(`${b.id}: 画面の記述はエージェントの記述から来る`, b.shortLabel === a.shortLabel && JSON.stringify(b.brand) === JSON.stringify(a.brand) && b.idleCompaction === a.idleCompaction && b.contextAt === a.contextAt
        && b.shellDefault === a.shellDefault && ['native', 'ply'].includes(b.shellDefault));
    }
    t.ok('PC は既定で Pleiad Agent の履歴だけ読める', !pc.selectable && pc.history);
    const explicit = await readRegistry(['pleiad-agent']);
    t.ok('PC は明示しても登録しない', !explicit.active.length && !explicit.selectable && explicit.history);
    const legacy = await readRegistry(['pleiad-agent', 'fake'], { legacy: true });
    t.ok('旧名の明示でも PC で使えるものだけ', legacy.active.map(b => b.id).join() === 'fake');
    const cloud = await readRegistry(['fake'], { cloud: true });
    t.ok('クラウドは明示一覧にかかわらず Pleiad Agent だけ', cloud.selectable && cloud.active.map(b => b.id).join() === 'pleiad-agent');
    const reverse = Object.keys(AGENTS).filter(id => id !== 'pleiad-agent').reverse();
    const { active: selected } = await readRegistry(['unknown-contract-backend', ...reverse, 'unknown-contract-backend']);
    t.ok('指定順の全エージェントを含み、未知の id は除く', selected.map((b) => b.id).join() === reverse.join(), selected.map((b) => b.id).join());
  } finally {
    await fs.rm(scratch, { recursive: true, force: true });
  }
}
