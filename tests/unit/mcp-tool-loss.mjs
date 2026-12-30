import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { observeMcpResult } from '../../core/mcp-tool-loss.mjs';

export const name = 'mcp-tool-loss';
export const title = 'Pleiad の道具の切断を同じサーバーの成功だけで解除する';

export default async function (t) {
  const losses = new Map();
  const result = (tool, text, isError = true) => observeMcpResult(losses, 'mcp__' + tool, { text, isError });
  result('other__run', 'ECONNRESET');
  result('pleiad_shell__run', 'exit 1: ECONNRESET');
  result('pleiad_shell__run', 'ECONNRESET', false);
  result('pleiad_control__call_op', 'invalid argument');
  result('pleiad_context__mcp_call', 'MCP server "other" is not connected');
  result('pleiad_shell__run', 'cancelled');
  t.ok('外部の道具、コマンド出力、道具のエラー、取り消しは除く', !losses.size);
  result('pleiad_shell__run', 'ECONNRESET');
  result('pleiad_shell__output', 'ECONNREFUSED: Unable to connect');
  result('pleiad_control__call_op', 'MCP server "pleiad_control" is not connected');
  result('pleiad_agents__pleiad_delegate', 'No such tool available: pleiad_delegate has disconnected');
  t.ok('通信の失敗をサーバーごとにまとめる', losses.size === 3 && losses.get('pleiad_shell').size === 2);
  result('pleiad_shell__output', 'not found');
  result('pleiad_control__list_ops', 'ok', false);
  t.ok('通常のエラーや別のサーバーの成功では解除しない', losses.has('pleiad_shell') && !losses.has('pleiad_control'));
  result('pleiad_shell__list', 'ok', false);
  result('pleiad_agents__pleiad_task_status', 'ok', false);
  t.ok('同じサーバーで成功したら知らせない', !losses.size);
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-tool-loss-'));
  const server = await startServer({ dataDir, env: { PLEIAD_BACKENDS: 'fake' } });
  const c = await open({ port: server.port, token: server.token });
  try {
    const failed = { tool: 'mcp__pleiad_shell__run', result: 'ECONNRESET', error: true };
    const turn = async steps => {
      const run = await c.runTurn({ backend: 'fake', cwd: ROOT, prompt: 'steps:' + JSON.stringify({ steps }) });
      return run.events.find(e => e.type === 'turnResult' && e.sessionId === run.sessionId);
    };
    const lost = await turn([failed]);
    t.ok('普通の会話は終了時の表示に理由を添える', lost.outcome === 'ok' && lost.toolLoss?.includes('pleiad_shell.run'));
    const recovered = await turn([failed, { tool: 'mcp__pleiad_shell__list', result: 'ok' }]);
    t.ok('回復済みなら表示に出さない', recovered.outcome === 'ok' && !recovered.toolLoss);
  } finally {
    c.close();
    await server.stop();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
}
