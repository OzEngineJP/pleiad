// クラウドのホストの Pleiad Agent の会話へ、秘密情報と変数の「渡す場所」が効くことを通しで確かめる
// （サーバー + 本物の Pleiad Agent の CLI + 台本のモデル + 起動役。値は架空）:
//   - 渡す場所の中の会話は、pleiad_shell の環境変数として受け取る。外の会話には渡らない
//   - モデルへ足す指示は名前・種類・メモだけで、値は無い。画面・開き直した履歴には、表示した値が伏せて出る
//   - 会話の途中で外した項目は、次のコマンドから渡らない
//   - ホストを止めた後の読み取り（core/stopped-read）も、起きている時と同じ伏せ方で同じ会話を返す
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { cloudModel, startPleiadAgentFixture } from '../lib/pleiad-agent-fixture.mjs';
import { hostShell, SHELL_CWD_ENV, SHELL_VAR_PREFIX } from '../../core/host-shell.mjs';
import { startServer } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { createStoppedReader } from '../../core/stopped-read/reader.mjs';

export const name = 'server-pleiad-agent-secrets';
export const title = 'クラウドの Pleiad Agent の会話に秘密情報と変数を渡す: 渡す場所・名前だけの指示・画面と履歴で伏せる';

const TOKEN = 'fixture-token-' + 'q'.repeat(24);
const OTHER = 'fixture-other-' + 'w'.repeat(24);

// 発言の本文とツールの呼び出し（起きている時と止まっている時で、行のほかの欄の持ち方は違う）
const said = messages => messages.map(m => ({ role: m.role, text: m.text ?? '',
  tools: (m.toolCalls ?? []).map(c => ({ name: c.name, input: c.input, result: c.result })) }));

export default async function (t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-agent-secrets-')));
  const repo = path.join(scratch, 'repo'), elsewhere = path.join(scratch, 'elsewhere');
  const shell = hostShell();
  const ref = n => (shell.name === 'powershell' ? `$env:${n}` : `$${n}`);
  const command = `echo "t=[${ref('API_TOKEN')}] n=[${ref('NODE_ENV')}] o=[${ref('OTHER_TOKEN')}]"`;
  const fixture = await startPleiadAgentFixture({ token: 'fixture-key-only', reply: async body => {
    const last = body.messages.at(-1);
    // 渡った値は、返答の文でもそのまま口にする（画面へ出る前に伏せることを確かめる）
    if (last?.role === 'tool') return String(last.content).includes(TOKEN) ? `the value is ${TOKEN}` : 'Tool completed';
    if (typeof last?.content === 'string' && last.content.includes('print the variables')) {
      return { tool: { name: 'mcp__pleiad_shell__run', args: { command } } };
    }
  } });
  const cloud = await cloudModel(fixture.model.baseUrl, 'fixture-key-only');
  // クラウドのホストは起動役が無いとシェルを走らせない。試験の起動役は node で、接頭辞を外して本物のシェルを起こす
  const launcher = path.join(scratch, 'forward-shell.mjs');
  await fs.writeFile(launcher, `import { spawnSync } from 'node:child_process';
const env = { ...process.env };
for (const [name, value] of Object.entries(process.env)) if (name.startsWith(${JSON.stringify(SHELL_VAR_PREFIX)})) {
  delete env[name]; env[name.slice(${SHELL_VAR_PREFIX.length})] = value;
}
process.exit(spawnSync(${JSON.stringify(shell.file)}, process.argv.slice(2), { stdio: 'inherit', cwd: process.env.${SHELL_CWD_ENV}, env }).status ?? 1);
`);
  let server, client;
  try {
    await fs.mkdir(repo);
    await fs.mkdir(elsewhere);
    server = await startServer({ dataDir: path.join(scratch, 'data'), timeoutMs: 60_000, env: {
      ...fixture.env, ...cloud.env, PLEIAD_AGENT_BASE_URL: 'http://127.0.0.1:1/v1',
      PLEIAD_SHELL_LAUNCHER: process.execPath, PLEIAD_SHELL: launcher,
    } });
    client = await open(server);
    const raw = [];
    client.ws.on('message', data => raw.push(data.toString()));
    const invoke = (op, args = {}) => client.cmd('invoke', { op, args });
    await invoke('secrets.save', { kind: 'var', label: 'NODE_ENV', value: 'development', env: { name: 'NODE_ENV', scope: 'all' } });
    const token = await invoke('secrets.save', { kind: 'secret', label: 'API_TOKEN', value: TOKEN, note: '試験用', env: { name: 'API_TOKEN', scope: { folders: [repo] } } });
    await invoke('secrets.save', { kind: 'secret', label: 'OTHER_TOKEN', value: OTHER, env: { name: 'OTHER_TOKEN', scope: { folders: [elsewhere] } } });

    // ターンを 1 本流し、モデルが受けた要求（指示とツールの結果）と画面の出来事を返す
    async function print(cwd, sessionId) {
      sessionId ??= (await client.cmd('newSession', { backend: 'pleiad-agent', cwd })).sessionId;
      const from = fixture.model.calls.length;
      const turn = await client.runTurn({ sessionId, prompt: 'print the variables', model: 'fixture', mode: 'bypass' }, { ms: 30_000 });
      const calls = fixture.model.calls.slice(from).filter(call => call.tools?.length);
      const toolResult = calls.at(-1)?.messages.filter(m => m.role === 'tool').at(-1)?.content ?? '';
      return { sessionId, turn, before: JSON.stringify(calls[0]?.messages ?? []), toolResult: String(toolResult),
        said: turn.events.filter(e => e.type === 'text.delta').map(e => e.text).join('') };
    }

    const inside = await print(repo);
    t.ok('渡す場所の中の会話は、pleiad_shell で秘密の値と変数を受け取る（外の場所の値は受け取らない）',
      inside.toolResult.includes(`t=[${TOKEN}] n=[development] o=[]`), inside.toolResult || server.tail());
    t.ok('モデルへ足す指示は名前とメモだけで、値は無い', inside.before.includes('API_TOKEN（秘密 · 試験用）') && inside.before.includes('NODE_ENV')
      && !inside.before.includes(TOKEN) && !inside.before.includes(OTHER) && !inside.before.includes('OTHER_TOKEN') && !inside.before.includes('development'), inside.before.slice(0, 2000));
    t.ok('AI が返答の文で値を口にしても、画面へ出る前に伏せる', inside.said.includes('the value is ***'), inside.said);
    const loaded = JSON.stringify(await client.cmd('loadSession', { sessionId: inside.sessionId }));
    t.ok('開き直した履歴でも伏せる', loaded.includes('t=[***]') && !loaded.includes(TOKEN));

    const outside = await print(elsewhere);
    t.ok('別のフォルダーの会話には、そのフォルダーの値だけが渡る', outside.toolResult.includes(`t=[] n=[development] o=[${OTHER}]`)
      && outside.before.includes('OTHER_TOKEN') && !outside.before.includes('API_TOKEN（'), outside.toolResult || server.tail());

    await invoke('secrets.save', { id: token.id, kind: 'secret', label: 'API_TOKEN', note: '試験用', env: null });
    const after = await print(repo, inside.sessionId);
    t.ok('渡す場所から外した値は、同じ会話でも次のコマンドから渡らない', after.toolResult.includes('t=[] n=[development]'), after.toolResult || server.tail());
    t.ok('画面へ送った全部の通信に、秘密の値は無い', !raw.some(m => m.includes(TOKEN) || m.includes(OTHER)));

    // 同じ会話を、起きているうちに読んでから、ホストを止めて読み直す
    const sessions = [inside.sessionId, outside.sessionId];
    const live = [];
    for (const sessionId of sessions) live.push(said((await client.cmd('loadSession', { sessionId })).messages));
    client.close(); client = null;
    await server.kill(); server = null;
    const dataDir = path.join(scratch, 'data');
    const reader = createStoppedReader({ dataDir, agentDir: path.join(dataDir, 'pleiad-agent'), scratchDir: scratch });
    try {
      for (const [i, sessionId] of sessions.entries()) {
        const answer = await reader.handle({ uid: 'u', owner: true, workspaceId: null, command: 'loadSession', args: { sessionId } });
        const text = JSON.stringify(answer);
        const stopped = said(answer.result?.messages ?? []);
        t.ok(`止まっている時も、起きている時と同じ伏せ方で返す（${i ? '外' : '中'}の会話）`,
          isDeepStrictEqual(stopped, live[i]) && JSON.stringify(stopped).includes('***') && !text.includes(TOKEN) && !text.includes(OTHER),
          `${JSON.stringify(live[i]).slice(0, 1200)}\n${text.slice(0, 1200)}`);
      }
    } finally { await reader.close(); }
  } finally {
    client?.close();
    await server?.kill();
    await Promise.all([cloud.close(), fixture.close()]);
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
