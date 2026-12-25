// ターンの準備中（コンテキストの記録を読んだ後・ターンの登録の前）に「この会話では外す」を押しても、ターンの後まで残ることを
// サーバー越しに確かめる（fake バックエンド。LLM は呼ばない）。準備は tests/lib/hold-read-preload.mjs でファイルの読み取りの所に止める。
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, startServer } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';

export const name = 'server-context-remove-preparing';
export const title = 'この会話のコンテキスト: ターンの準備中の「この会話では外す」が残る';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export default async function (t) {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-remove-preparing-')));
  const cwd = path.join(tmp, 'repo'), dataDir = path.join(tmp, 'data'), hold = path.join(tmp, 'hold');
  const write = async (p, s) => { await fs.mkdir(path.dirname(p), { recursive: true }); await fs.writeFile(p, s); };
  let host, client;
  try {
    const script = path.join(tmp, 'fixture.mjs');
    await write(script, `import readline from 'node:readline';for await(const line of readline.createInterface({input:process.stdin})){const m=JSON.parse(line);if(m.id===undefined)continue;const result=m.method==='initialize'?{protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}:m.method==='tools/list'?{tools:[{name:'echo',inputSchema:{type:'object'}}]}:{};process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\\n');}`);
    await fs.mkdir(path.join(cwd, '.git'), { recursive: true });
    await fs.mkdir(hold, { recursive: true });
    await write(path.join(cwd, 'AGENTS.md'), 'RULE');
    await write(path.join(cwd, '.mcp.json'), JSON.stringify({ mcpServers: { fixture: { command: process.execPath, args: [script] } } }));

    const preload = pathToFileURL(path.join(ROOT, 'tests', 'lib', 'hold-read-preload.mjs')).href;
    host = await startServer({ dataDir, env: { PLEIAD_BACKENDS: 'fake', PLEIAD_HOLD_DIR: hold, NODE_OPTIONS: `--import=${preload}` } });
    client = await open(host);
    const none = { sources: [], excludePaths: [] };
    await client.cmd('setContextSettings', { cwd, place: cwd, kind: 'instruction', value: { owner: 'ply', user: none, directory: { sources: ['common'], excludePaths: [] } } });
    await client.cmd('setContextSettings', { cwd, place: null, kind: 'skill', value: { owner: 'native', user: none, directory: none } });
    await client.cmd('setContextSettings', { cwd, place: cwd, kind: 'mcp', value: { owner: 'ply', user: none, directory: { sources: ['claude'], excludePaths: [] } } });

    // 止める場所。設定の読み取りは記録を読んだ直後（方針を解く前）、指示ファイルの読み取りは方針を解いた後（接続する MCP を決める途中）
    for (const [label, file] of [['方針を解く前', 'context-scans.json'], ['方針を解いた後', 'repo/AGENTS.md']]) {
      const session = await client.cmd('newSession', { cwd, backend: 'fake' });
      const fixture = async () => {
        const record = await client.cmd('sessionContext', session);
        return { removed: record.removedMcp.join(), status: record.report.entries.find(e => e.name === 'fixture')?.status };
      };
      await client.runTurn({ ...session, prompt: 'echo:one' }, { ms: 60_000 });
      const before = await fixture();
      t.ok(`${label}: 前のターンでは外していない`, before.removed === '' && ['connected', 'standby'].includes(before.status), JSON.stringify(before));

      await fs.rm(path.join(hold, 'held'), { force: true });
      await fs.rm(path.join(hold, 'release'), { force: true });
      await write(path.join(hold, 'arm'), file);
      const running = client.runTurn({ ...session, prompt: 'echo:two' }, { ms: 60_000 });
      for (const end = Date.now() + 30_000; !existsSync(path.join(hold, 'held')) && Date.now() < end;) await sleep(20);
      t.ok(`${label}: ターンの準備が途中で止まる`, existsSync(path.join(hold, 'held')));

      const removing = client.cmd('setSessionMcp', { ...session, name: 'fixture', removed: true });
      const answered = await Promise.race([removing.then(() => true), sleep(10_000).then(() => false)]);
      t.ok(`${label}: 外す操作は準備の終わりを待たずに返る`, answered);
      await write(path.join(hold, 'release'), '');
      await removing;
      const turn = await running;
      const after = await fixture();
      t.ok(`${label}: 外した印がターンの後も残り、そのターンではつながない`, turn.outcome === 'ok' && after.removed === 'fixture' && after.status === 'removed', JSON.stringify(after));

      await client.runTurn({ ...session, prompt: 'echo:three' }, { ms: 60_000 });
      const next = await fixture();
      t.ok(`${label}: 次のターンでも外れたまま`, next.removed === 'fixture' && next.status === 'removed', JSON.stringify(next));
    }
  } finally {
    client?.close();
    await host?.stop();
    await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
}
