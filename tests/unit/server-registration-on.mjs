// 設定の画面からの新しい登録が、一覧（× エージェント）でオンになる（LLM は呼ばない。ホームは使い捨ての場所）。
//   - 何も保存していない所（Hooks の選択も、外部 MCP の名前 × エージェントの設定も無い）で試す。PC とクラウドのホストの両方
//   - Hook: 登録の画面で選んだ渡す先がオン。MCP: 全エージェントでオン
//   - 前からある登録・人がオフにしたもの・場所で「Pleiad がそろえる」にした設定は変えない
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';

export const name = 'server-registration-on';
export const title = '外部 MCP・Hook の新しい登録: 一覧を保存していなくても選んだとおりにオン';

export default async function (t) {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-registration-on-')));
  try {
    await pc(t, path.join(tmp, 'pc'));
    await cloud(t, path.join(tmp, 'cloud'));
  } finally {
    await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

async function host(dir, env, run) {
  const home = path.join(dir, 'home');
  await fs.mkdir(home, { recursive: true });
  const server = await startServer({ dataDir: path.join(dir, 'data'), env: {
    USERPROFILE: home, HOME: home, CODEX_HOME: path.join(home, '.codex'), CLAUDE_CONFIG_DIR: path.join(home, '.claude'), ...env } });
  let client;
  try {
    client = await open(server);
    await run(client, home);
  } finally {
    client?.close();
    await server.stop();
  }
}

const addMcp = (client, name) => client.cmd('savePlyMcp', { name, mode: 'add', value: { transport: 'stdio', command: process.execPath, args: [] } });
const addHook = (client, name, targets) => client.cmd('savePlyHook', { value: { name, agent: 'claude', event: 'PreToolUse', matcher: 'Bash', command: `node ${name}.mjs`, targets } });
/** 行のマスのうち、オンのエージェントの並び */
const onOf = (matrix, name) => matrix.agents.filter(a => matrix.rows.find(r => r.name === name)?.cells[a]?.state === 'on').join();
const mcpOn = async (client, name, args = {}) => onOf(await client.cmd('mcpMatrix', args), name);

async function pc(t, dir) {
  const place = path.join(dir, 'repo');
  await fs.mkdir(path.join(place, '.git'), { recursive: true });
  // 前の版で作ったまま（選択の保存が無い）登録。どの渡す先にも渡っていない
  await fs.mkdir(path.join(dir, 'data'), { recursive: true });
  await fs.writeFile(path.join(dir, 'data', 'hooks.json'), JSON.stringify({ version: 1, hooks: [
    { id: 'h-000000000001', name: 'old-hook', agent: 'claude', event: 'PreToolUse', matcher: 'Bash', command: 'node old.mjs', targets: ['claude', 'codex'], enabled: true },
  ] }));
  await fs.writeFile(path.join(dir, 'data', 'mcp-servers.json'), JSON.stringify({ version: 1, servers: {
    'old-mcp': { transport: 'stdio', command: process.execPath, args: [] },
  } }));
  await host(dir, { PLEIAD_BACKENDS: 'claude,codex,fake' }, async client => {
    // 場所で「Pleiad がそろえる」にしていた設定（そこでは前からある登録も渡る）
    const none = { sources: [], excludePaths: [] };
    await client.cmd('setContextSettings', { place, kind: 'mcp', value: { owner: 'ply', user: none, directory: none } });
    const agents = (await client.cmd('mcpMatrix', {})).agents;
    const hookAgents = (await client.cmd('hooksMatrix', {})).agents;
    t.ok('前提: 前の登録はどのエージェントでもオフ・場所では渡っている', await mcpOn(client, 'old-mcp') === '' && onOf(await client.cmd('hooksMatrix', {}), 'old-hook') === '' &&
      await mcpOn(client, 'old-mcp', { place }) === agents.join() && agents.length > 1 && hookAgents.length > 1,
    JSON.stringify({ agents, hookAgents }));

    await addMcp(client, 'new-mcp');
    t.ok('PC: 追加した MCP は全エージェントでオン', await mcpOn(client, 'new-mcp') === agents.join(), await mcpOn(client, 'new-mcp'));
    t.ok('PC: 前からある MCP はオフのまま・場所で渡していた設定も変わらない', await mcpOn(client, 'old-mcp') === '' &&
      await mcpOn(client, 'old-mcp', { place }) === agents.join() && await mcpOn(client, 'new-mcp', { place }) === agents.join(),
    JSON.stringify([await mcpOn(client, 'old-mcp'), await mcpOn(client, 'old-mcp', { place }), await mcpOn(client, 'new-mcp', { place })]));

    await addHook(client, 'new-hook', [hookAgents[1]]);
    let hooks = await client.cmd('hooksMatrix', {});
    t.ok('PC: 追加した Hook は選んだ渡す先だけがオン', onOf(hooks, 'new-hook') === hookAgents[1], onOf(hooks, 'new-hook'));
    t.ok('PC: 前からある Hook はオフのまま', onOf(hooks, 'old-hook') === '', onOf(hooks, 'old-hook'));

    // 人がオフにした後の追加・編集で戻らない
    const key = hooks.rows.find(r => r.name === 'new-hook').key;
    await client.cmd('setHookAgent', { key, agent: hookAgents[1], on: false, revision: hooks.revision });
    await client.cmd('setMcpAgent', { name: 'new-mcp', agent: agents[0], on: false });
    await addHook(client, 'third-hook', [hookAgents[0]]);
    await addMcp(client, 'third-mcp');
    await client.cmd('savePlyMcp', { name: 'new-mcp', mode: 'edit', value: { transport: 'stdio', command: process.execPath, args: ['edited'] } });
    hooks = await client.cmd('hooksMatrix', {});
    t.ok('PC: 一覧を保存した後の追加もオン', onOf(hooks, 'third-hook') === hookAgents[0] && await mcpOn(client, 'third-mcp') === agents.join());
    t.ok('PC: 人がオフにしたものは、ほかの追加と編集の後もオフ', onOf(hooks, 'new-hook') === '' && await mcpOn(client, 'new-mcp') === agents.slice(1).join(),
      JSON.stringify([onOf(hooks, 'new-hook'), await mcpOn(client, 'new-mcp')]));

    // 消した登録を同じ名前で足し直すと、前の外し方を引き継がない
    await client.cmd('deletePlyMcp', { name: 'new-mcp' });
    await addMcp(client, 'new-mcp');
    t.ok('PC: 足し直した MCP は全エージェントでオン', await mcpOn(client, 'new-mcp') === agents.join(), await mcpOn(client, 'new-mcp'));
  });
}

async function cloud(t, dir) {
  await host(dir, { PLEIAD_KIND: 'cloud', PLEIAD_BACKENDS: 'fake,claude', PLEIAD_SHELL_LAUNCHER: process.execPath }, async client => {
    await addMcp(client, 'new-mcp');
    await addHook(client, 'new-hook', ['pleiad-agent']);
    const mcp = await client.cmd('mcpMatrix', {}), hooks = await client.cmd('hooksMatrix', {});
    // Pleiad Agent は MCP の一覧に列が無い（中継が開けば渡る。会話に届くことは server-pleiad-agent で確かめる）
    t.ok('クラウドのホスト: 追加した MCP は全部の列でオン・Hook は Pleiad Agent でオン', mcp.agents.length > 0 && onOf(mcp, 'new-mcp') === mcp.agents.join() &&
      onOf(hooks, 'new-hook') === 'pleiad-agent', JSON.stringify({ agents: mcp.agents, mcp: onOf(mcp, 'new-mcp'), hook: onOf(hooks, 'new-hook') }));
  });
}
