import readline from 'node:readline';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
if (process.env.MCP_TEST_CHILD_ONLY) {
  fs.writeFileSync(process.env.MCP_TEST_CHILD_PID, String(process.pid));
  setInterval(() => {}, 1000);
  await new Promise(() => {});
}
const child = process.env.MCP_TEST_CHILD_PID ? spawn(process.execPath, [process.argv[1]], {
  env: { ...process.env, MCP_TEST_CHILD_ONLY: '1' }, stdio: 'ignore', windowsHide: true,
}) : null;
if (child) process.once('SIGTERM', () => { child.kill(); process.exit(0); });
const input = readline.createInterface({ input: process.stdin });
// 作業フォルダーの mcp-fixture.json（{ version, tools: [名前], noEcho, failList }）で、フォルダーによって版と一覧が変わる MCP になる
// noEcho は echo を一覧に出さない（tools も無ければ 0 件）。failList は一覧の取得をエラーにする
const folder = () => { try { return JSON.parse(fs.readFileSync('mcp-fixture.json', 'utf8')); } catch { return {}; } };
const toolNamed = name => ({ name, description: `${name} fixture`, inputSchema: { type: 'object', properties: {} } });
for await (const line of input) {
  const req = JSON.parse(line);
  if (!Object.hasOwn(req, 'id')) continue;
  if (process.env.MCP_TEST_LOG) fs.appendFileSync(process.env.MCP_TEST_LOG, JSON.stringify({ pid: process.pid, method: req.method, cwd: process.cwd() }) + '\n');
  if (req.method === 'initialize' && process.env.MCP_TEST_WAIT_INITIALIZE) await new Promise(() => {});
  if (req.method === 'initialize' && process.env.MCP_TEST_INIT_DELAY_MS) await new Promise(r => setTimeout(r, Number(process.env.MCP_TEST_INIT_DELAY_MS))); // wait: 起動の遅い MCP の再現
  const result = req.method === 'initialize' ? { protocolVersion: '2025-03-26', capabilities: { tools: {}, ...(process.env.MCP_TEST_METADATA ? { resources: {}, prompts: {} } : {}) }, serverInfo: { name: 'fixture', version: folder().version ?? '1' } }
    : req.method === 'tools/list' ? { tools: [...(folder().noEcho ? [] : [{ name: 'echo', description: 'Echo fixture', inputSchema: { type: 'object', properties: {} } }]), ...(folder().tools ?? []).map(toolNamed)] }
    : req.method === 'resources/list' ? { resources: [{ uri: 'test://guide', name: folder().guide ?? 'Guide' }] }
    : req.method === 'resources/read' ? { contents: [{ uri: req.params.uri, text: 'guide text' }] }
    : req.method === 'prompts/list' ? { prompts: folder().empty ? [] : [{ name: 'review' }] }
    : req.method === 'tools/call' ? { content: [{ type: 'text', text: process.env.MCP_TEST_VALUE || 'stdio-result' }] }
    : {};
  const errorCode = req.method === 'prompts/list' ? folder().promptError : req.method === 'tools/list' && folder().failList && -32603;
  const reply = errorCode ? { error: { code: errorCode, message: 'list failed' } } : { result };
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, ...reply }) + '\n');
}
child?.kill();
