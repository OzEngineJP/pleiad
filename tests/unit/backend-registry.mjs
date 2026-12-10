// 登録・CLI の発見・画面の記述を、エージェントの一覧から全件確かめる。実際の CLI は起動しない。
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { AGENTS, DEFAULT_AGENT_IDS, agentPresentation } from '../../core/backends/agents.mjs';
import { cliCommand, installation, INSTALL_URLS, findExecutable } from '../../core/cli-installation.mjs';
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
        options: r.describeBackends({ includeUnavailable: true }),
        delegation: r.listAutomaticDelegationBackends().map(b => b.id),
        automatic: Boolean(r.automaticDelegationBackend('pleiad-agent')),
        selectable: Boolean(r.getBackend('pleiad-agent')),
        history: Boolean(r.sessionBackend('pleiad-agent')),
      });
      const signedOut = read();
      r.setBackendPlusSignIn(true);
      const signedIn = read();
      r.setBackendPlusSignIn(false);
      console.log(JSON.stringify({ signedOut, signedIn, afterSignOut: read() }));
    `;
    const readRegistry = (ids, { legacy = false } = {}) => new Promise((resolve, reject) => {
      const env = { ...process.env, AGENT_HOST_DATA: path.join(scratch, 'data') };
      delete env.PLEIAD_KIND;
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
    const { signedOut, signedIn, afterSignOut } = await readRegistry(null);
    const defaults = signedOut.active;
    t.ok('既定のレジストリは記述順に並ぶ（CLI を起動せず読める）', defaults.map((b) => b.id).join() === DEFAULT_AGENT_IDS.join(), defaults.map((b) => b.id).join());
    for (const b of defaults) {
      const a = agentPresentation(b.id);
      t.ok(`${b.id}: 画面の記述はエージェントの記述から来る`, b.shortLabel === a.shortLabel && JSON.stringify(b.brand) === JSON.stringify(a.brand) && b.idleCompaction === a.idleCompaction && b.contextAt === a.contextAt
        && b.shellDefault === a.shellDefault && ['native', 'ply'].includes(b.shellDefault));
    }
    const option = state => state.options.find(b => b.id === 'pleiad-agent');
    t.ok('未サインインでは Pleiad Agent を選べないが画面の候補と会話履歴は残る',
      !signedOut.selectable && option(signedOut)?.requiresPlusSignIn === true && signedOut.history);
    t.ok('サインインすると同じホストで Pleiad Agent が選べる',
      signedIn.selectable && signedIn.active.at(-1)?.id === 'pleiad-agent' && option(signedIn)?.requiresPlusSignIn === false);
    t.ok('サインアウトすると同じホストで候補が非活性に戻る',
      JSON.stringify(afterSignOut) === JSON.stringify(signedOut));
    t.ok('既定で表示された Pleiad Agent は自動委譲に加わらない',
      option(signedIn)?.automaticDelegation === false && !signedIn.automatic && signedIn.delegation.join() === DEFAULT_AGENT_IDS.join());
    const explicit = await readRegistry(['pleiad-agent'], { legacy: true });
    t.ok('旧名の明示一覧も認証による既定の変更より優先する',
      explicit.signedOut.active.map(b => b.id).join() === 'pleiad-agent' && explicit.signedOut.automatic &&
      JSON.stringify(explicit.signedOut) === JSON.stringify(explicit.signedIn));
    const excluded = await readRegistry(['fake']);
    t.ok('明示一覧に無い Pleiad Agent はサインインしても追加しない',
      excluded.signedIn.options.map(b => b.id).join() === 'fake');
    const reverse = [...Object.keys(AGENTS)].reverse();
    const { signedOut: { active: selected } } = await readRegistry(['unknown-contract-backend', ...reverse, 'unknown-contract-backend']);
    t.ok('指定順の全エージェントを含み、未知の id は除く', selected.map((b) => b.id).join() === reverse.join(), selected.map((b) => b.id).join());
  } finally {
    await fs.rm(scratch, { recursive: true, force: true });
  }
}
