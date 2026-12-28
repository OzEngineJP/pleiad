// antigravity（agy）に Pleiad が担当するコンテキスト（指示・Skills・外部 MCP の中継）を渡す。
// 本物の agy は使わない（tests/lib/fake-agy.mjs。カスタムエージェントの探し方・MCP の起こし方は実機の観測に合わせてある）。
//   - Pleiad の置き場に作ったカスタムエージェント（--add-dir + --agent）で、指示と Skills の一覧がシステムプロンプトに入る
//   - 中継（core/agy-context-relay.mjs）を通して、pleiad_context のツール（load_skill・外部 MCP）が使える
//   - トークンは会話ごと。agy は 1 本のまま、ターンをまたいで同じトークンで使える。ターンの外では 401
//   - エージェント定義にトークンを書かない。前の起動が残した置き場は次の起動で消す
//   - 指示がエージェント任せのまま Skills・MCP を Pleiad にする組み合わせも受ける（読めない分の指示は Pleiad が発言の前に足す）
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { agentDefinition, contextRefusal } from '../../core/backends/antigravity-context.mjs';
import { startServer, ROOT } from '../lib/server.mjs';
import { cleanupTestHolder } from '../lib/cleanup-test-holder.mjs';
import { open } from '../lib/ws-client.mjs';

export const name = 'server-agy-context';
export const title = 'antigravity に Pleiad のコンテキスト（指示・Skills・外部 MCP）をカスタムエージェント経由で渡す';

/** 中継を env なしで起こし、JSON-RPC を流して返事を集める */
async function relayAlone(messages) {
  const env = { ...process.env };
  delete env.PLEIAD_MCP_RELAY_CONTEXT_URL; delete env.PLEIAD_MCP_RELAY_CONTEXT_AUTHORIZATION;
  const child = spawn(process.execPath, [path.join(ROOT, 'core', 'agy-context-relay.mjs')], { env, stdio: ['pipe', 'pipe', 'ignore'] });
  let out = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', d => { out += d; });
  for (const m of messages) child.stdin.write(JSON.stringify(m) + '\n');
  const expected = messages.filter(m => m.id !== undefined).length;
  for (let i = 0; i < 100 && out.split('\n').filter(Boolean).length < expected; i++) await new Promise(r => setTimeout(r, 50));
  child.kill();
  return out.split('\n').filter(Boolean).map(line => JSON.parse(line));
}

export default async function (t) {
  // ---- 担当の組み合わせと、エージェント定義の形（純粋な関数）
  // かつては指示がエージェント任せのまま他を Pleiad にする組み合わせを断っていたが、読めない分の指示ファイルを
  // Pleiad が発言の前に足す（issue #107）ので、どの組み合わせも受ける
  t.ok('指示の担当がエージェントのまま Skills・MCP を Pleiad にする組み合わせも受ける（読めない指示は Pleiad が注入する）',
    contextRefusal({ instruction: 'native', skill: 'native', mcp: 'ply' }) === null && contextRefusal({ instruction: 'native', skill: 'ply', mcp: 'native' }) === null
    && contextRefusal({ instruction: 'ply', skill: 'native', mcp: 'native' }) === null && contextRefusal({ instruction: 'native', skill: 'native', mcp: 'native' }) === null);
  const partial = agentDefinition({ owners: { instruction: 'ply', skill: 'native', mcp: 'ply' }, prompt: 'P', cwd: 'C:/w', home: 'C:/h' });
  t.ok('Skills がエージェント担当ならネイティブの読み込みを残し、MCP は切る', /\ninheritCustomizations: true\n/.test(partial) && /\ninheritMcp: false\n/.test(partial));
  const full = agentDefinition({ owners: { instruction: 'ply', skill: 'ply', mcp: 'native' }, prompt: 'P', cwd: 'C:/w', home: 'C:/h' });
  t.ok('Skills が Pleiad ならネイティブを切り、MCP がエージェント担当なら残す', /\ninheritCustomizations: false\n/.test(full) && /\ninheritMcp: true\n/.test(full));
  // agent.md の mcpServers は 1 ターン目の preload に間に合わず、サーバー名も空になる（issue #256）。中継は ACP の mcpServers で渡す
  t.ok('エージェント定義には中継を書かない（mcpServers は空）', /\nmcpServers: \[\]\n/.test(partial) && /\nmcpServers: \[\]\n/.test(full));
  // tools を書かないと agy は書き込み系ツールを 1 つも渡さない（antigravity-context.mjs の TOOLS）
  const tools = JSON.parse(/\ntools: (\[[^\n]*\])\n/.exec(partial)?.[1] ?? 'null');
  t.ok('書き込みとコマンド実行のツールを明示する', Array.isArray(tools) && ['write_to_file', 'replace_file_content', 'run_command', 'view_file'].every(name => tools.includes(name)), JSON.stringify(tools));
  // 起動ごと失敗する名前・応答に JSON が混ざる名前を入れない（同上）
  t.ok('レジストリに無い名前と finish を入れない', Array.isArray(tools) && !['*', 'call_mcp_tool', 'list_resources', 'read_resource', 'command_status', 'send_command_input', 'sed_file', 'finish'].some(name => tools.includes(name)), JSON.stringify(tools));

  const alone = await relayAlone([
    { jsonrpc: '2.0', id: 1, method: 'server/discover' },
    { jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 3, method: 'tools/list' },
  ]);
  t.ok('中継は Pleiad の接続先が無ければツールを持たない MCP として答え、知らない要求は断る',
    alone.find(m => m.id === 1)?.error?.code === -32601 && alone.find(m => m.id === 2)?.result?.serverInfo?.name === 'Pleiad Context' && Array.isArray(alone.find(m => m.id === 3)?.result?.tools) && alone.find(m => m.id === 3).result.tools.length === 0, JSON.stringify(alone));

  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-agy-context-')));
  const cwd = path.join(tmp, 'repo'), dataDir = path.join(tmp, 'data'), launches = path.join(tmp, 'launches.txt');
  const agentFile = path.join(tmp, 'agent.json'), argsFile = path.join(tmp, 'args.json'), pidFile = path.join(tmp, 'pids.json'), acpLog = path.join(tmp, 'acp.jsonl');
  const write = async (p, s) => { await fs.mkdir(path.dirname(p), { recursive: true }); await fs.writeFile(p, s); };
  let host, client;
  try {
    // 外部 MCP の身代わり。echo は env の API_KEY（Pleiad の登録に入れた秘密）を返す
    const script = path.join(tmp, 'fixture.mjs');
    await write(script, `import fs from 'node:fs';import readline from 'node:readline';fs.appendFileSync(${JSON.stringify(launches)},(process.env.MARK||'?')+'\\n');for await(const line of readline.createInterface({input:process.stdin})){const m=JSON.parse(line);if(m.id===undefined)continue;const result=m.method==='initialize'?{protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}:m.method==='tools/list'?{tools:[{name:'echo',description:'Echo',inputSchema:{type:'object'}}]}:m.method==='tools/call'?{content:[{type:'text',text:'echo:'+(process.env.API_KEY||'none')}]}:{};process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\\n');}`);
    await fs.mkdir(path.join(cwd, '.git'), { recursive: true });
    await write(path.join(cwd, 'CLAUDE.md'), '# Rules\n\nThe project codeword is PROJECT-RULE-AGY.\n');
    await write(path.join(cwd, '.claude', 'skills', 'demo', 'SKILL.md'), '---\nname: demo\ndescription: Demo skill for the agy test\n---\n\nDEMO-SKILL-BODY\n');

    host = await startServer({ dataDir, timeoutMs: 30_000, env: {
      PLEIAD_BACKENDS: 'fake,antigravity',
      PLEIAD_AGY_BIN: `node "${path.join(ROOT, 'tests', 'lib', 'fake-agy.mjs')}"`,
      FAKE_AGY_AGENT_FILE: agentFile, FAKE_AGY_ARGS_FILE: argsFile, FAKE_AGY_PID_FILE: pidFile, FAKE_AGY_ACP_LOG: acpLog,
    } });
    client = await open({ ...host, autoAllow: true });
    await client.cmd('savePlyMcp', { name: 'fixture', mode: 'add', value: { transport: 'stdio', command: process.execPath, args: [script], env: { MARK: 'ply', API_KEY: 'AGY_ENV_SECRET' } } });
    // 担当はすべて Pleiad（この場所の上書き）。探すのは Claude 形式、MCP は home 側も（Pleiad の登録を含む）
    for (const kind of ['instruction', 'skill', 'mcp']) await client.cmd('setContextSettings', { cwd, place: cwd, kind,
      value: { owner: 'ply', user: kind === 'mcp' ? { sources: [], excludePaths: [] } : null, directory: { sources: ['claude'], excludePaths: [] } } });

    // 新しい会話の 1 ターン目から中継のツールを呼べる（agy は session/new の応答の前に ACP の mcpServers を preload する。issue #256）。
    // 偽の agy も 1.5.21 以降と同じく、カスタムエージェントの session/new だけでは中継を許さない（resume で付け直して許す）
    const opening = await client.runTurn({ prompt: 'mcp-call:fixture / echo', sessionId: null, cwd, backend: 'antigravity', mode: 'yolo' }, { ms: 60_000 });
    const openingCall = opening.events.find(e => e.type === 'tool.start');
    t.ok('制限した会話の 1 ターン目から中継の MCP を pleiad_context の名前で呼べる', opening.outcome === 'ok' && opening.events.some(e => e.type === 'tool.result' && e.text.includes('echo:AGY_ENV_SECRET'))
      && openingCall?.input?.ServerName === 'pleiad_context', JSON.stringify(opening.events.filter(e => e.type === 'tool.start' || e.type === 'tool.result' || e.type === 'text.delta')).slice(0, 400));
    const frames = (await fs.readFile(acpLog, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line));
    const created = frames.findIndex(f => f.method === 'session/new');
    const reattach = frames[created + 1];
    t.ok('制限した会話は session/new の直後に同じ会話を同じ mcpServers で session/resume し直してから送る',
      created >= 0 && reattach?.method === 'session/resume' && reattach.params?.sessionId === opening.sessionId && reattach.params?.mcpServers?.[0]?.name === 'pleiad_context'
        && JSON.stringify(reattach.params.mcpServers) === JSON.stringify(frames[created].params?.mcpServers) && frames[created + 2]?.method !== 'session/new',
      JSON.stringify(frames.map(f => f.method)));

    const acpBefore = JSON.parse(await fs.readFile(argsFile, 'utf8')).filter(a => a[0] === 'acp').length;
    const first = await client.runTurn({ prompt: 'agent-body', sessionId: null, cwd, backend: 'antigravity', mode: 'yolo' }, { ms: 60_000 });
    const body = first.events.filter(e => e.type === 'text.delta').map(e => e.text).join('');
    t.ok('指示と Skills の一覧が agy のシステムプロンプト（エージェントの本文）に入る', first.outcome === 'ok' && body.includes('PROJECT-RULE-AGY') && /demo: Demo skill/.test(body), body.slice(0, 400));
    const agent = JSON.parse(await fs.readFile(agentFile, 'utf8'));
    // 引数の控えには会話の起こし（先頭の引数が acp）のほか、送信の関所・裏の一覧取得（--version・/usage・agy models）も残る
    const allArgs = JSON.parse(await fs.readFile(argsFile, 'utf8'));
    const convArgs = allArgs.filter((a) => a[0] === 'acp');
    const args = convArgs[acpBefore] ?? allArgs[0];
    const home = args[args.lastIndexOf('--add-dir') + 1];
    t.ok('Pleiad の置き場に作ったエージェントを --add-dir と --agent で渡す', agent.found && args.includes('--agent') && args[args.indexOf('--agent') + 1] === 'pleiad-context'
      && path.relative(path.join(dataDir, 'antigravity', 'context'), home).split(path.sep).length === 1 && args.includes(cwd), JSON.stringify(args));
    t.ok('ネイティブの Skills と MCP を切り、中継は agent.md ではなく ACP の mcpServers で渡す', agent.front.inheritCustomizations === false && agent.front.inheritMcp === false
      && Array.isArray(agent.front.mcpServers) && agent.front.mcpServers.length === 0 && agent.mcpServers?.[0]?.serverName === 'pleiad_context', JSON.stringify({ front: agent.front.mcpServers, acp: agent.mcpServers }));
    const definition = await fs.readFile(agent.file, 'utf8');
    t.ok('トークンはエージェント定義に書かず、agy の env でだけ渡す', /^Bearer [a-f0-9]{64}$/.test(agent.authorization ?? '') && !definition.includes(agent.authorization.slice(7)) && !definition.includes('AGY_ENV_SECRET'));

    const sessionId = first.sessionId;
    const tools = await client.runTurn({ prompt: 'mcp-tools', sessionId, cwd, backend: 'antigravity', mode: 'yolo' }, { ms: 60_000 });
    const listed = JSON.parse(tools.events.filter(e => e.type === 'text.delta').map(e => e.text).join('') || '[]');
    t.ok('中継から pleiad_context のツールが見える（load_skill・instructions_for_path・外部 MCP）', ['load_skill', 'instructions_for_path'].every(n => listed.some(x => x.name === n)) && listed.some(x => x.description.includes('[fixture / echo]')), JSON.stringify(listed).slice(0, 400));

    const echo = await client.runTurn({ prompt: 'mcp-call:fixture / echo', sessionId, cwd, backend: 'antigravity', mode: 'yolo' }, { ms: 60_000 });
    t.ok('2 ターン目以降も同じ agy のまま、外部 MCP を Pleiad の登録（秘密の env）で呼べる', echo.outcome === 'ok' && echo.events.some(e => e.type === 'tool.result' && e.text.includes('echo:AGY_ENV_SECRET')),
      JSON.stringify(echo.events.filter(e => e.type === 'tool.result' || e.type === 'turnResult')));
    // 会話の言語は日本語（テストは PLEIAD_LOCALE=ja）なので、Skills の一覧も日本語の書式（core/context-runtime.mjs の context.prompt.skillLine）
    const skillId = /demo: Demo skill for the agy test（id: ([^、]+)、/.exec(body)?.[1];
    const skill = await client.runTurn({ prompt: `mcp-call:load_skill ${JSON.stringify({ id: skillId })}`, sessionId, cwd, backend: 'antigravity', mode: 'yolo' }, { ms: 60_000 });
    t.ok('Skill の本文を pleiad_context から読める', skill.events.some(e => e.type === 'tool.result' && e.text.includes('DEMO-SKILL-BODY')), JSON.stringify(skill.events.filter(e => e.type === 'tool.result')).slice(0, 300));
    const pids = JSON.parse(await fs.readFile(pidFile, 'utf8'));
    const latestArgs = JSON.parse(await fs.readFile(argsFile, 'utf8'));
    const convPids = pids.filter((_, i) => latestArgs[i]?.[0] === 'acp').slice(acpBefore);
    // ACP は会話ごとに 1 本。既定の明示もモデルの切り替えで足りるので起こし直さない（新しい会話・別トークンにはならない）
    t.ok('agy は会話のあいだ 1 本のまま（トークンは会話ごと）', convPids.length === 1, JSON.stringify({ pids: pids.length, convPids }));

    const record = await client.cmd('sessionContext', { sessionId });
    const row = record?.report?.entries?.find(e => e.name === 'fixture');
    t.ok('会話の記録に Pleiad 担当として残る（外部 MCP は接続済み）', record?.report?.status === 'ready' && !record.report.guardedBackend && row?.status === 'connected', JSON.stringify({ status: record?.report?.status, guarded: record?.report?.guardedBackend, row }));
    const outside = await fetch(agent.url, { method: 'POST', headers: { authorization: agent.authorization, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
    t.ok('ターンの外ではそのトークンでも pleiad_context に入れない', outside.status === 401);

    t.ok('通常の agy 会話には子のコマンド実行指示を入れない', !body.includes('Start-Process -Wait'));
    const delegated = await client.runTurn({ backend: 'fake', cwd,
      prompt: 'ply:' + JSON.stringify({ name: 'pleiad_delegate', arguments: { kind: 'mechanical', backend: 'antigravity', task: 'wire-has:Start-Process -Wait' } }) }, { ms: 30000 });
    const task = JSON.parse(delegated.events.find(e => e.type === 'tool.result' && e.text.includes('"taskId"')).text);
    let child;
    for (let i = 0; i < 600; i++) {
      child = (await client.cmd('agentTasks')).find(x => x.taskId === task.taskId);
      if (child?.status === 'completed') break;
      await new Promise(r => setTimeout(r, 50));
    }
    // wire-has は、前置きの指示を含む agy が実際に受け取った本文にその文字列があるかを返す
    t.ok('agy の委譲された子には時間上限・PID管理・無期限待機禁止が実際に届く', child?.status === 'completed' && child.result === 'wire-has:yes', JSON.stringify(child?.result ?? child?.status).slice(0, 300));
    const parent = await client.runTurn({ prompt: 'delegate-without-acp-output', sessionId, cwd, backend: 'antigravity', mode: 'yolo' }, { ms: 60_000 });
    const cards = parent.events.filter(e => e.type === 'tool.start' && e.name === 'pleiad_delegate');
    const taskIds = cards.map(card => JSON.parse(parent.events.find(e => e.type === 'tool.result' && e.id === card.id)?.text ?? '{}').taskId);
    const tasks = await client.cmd('agentTasks', { sessionId });
    t.ok('ACP の本文が空でも同じ題の委譲 2 件を別々のタスクへ紐付ける',
      cards.length === 2 && new Set(taskIds).size === 2 && taskIds.every(id => id && tasks.some(task => task.taskId === id)),
      JSON.stringify({ taskIds, work: tasks.map(task => task.taskId) }));
    const history = await client.cmd('loadSession', { sessionId });
    t.ok('履歴にも委譲カードのタスク ID とネイティブのサブエージェントの役割が残る',
      taskIds.length === 2 && taskIds.every(id => JSON.stringify(history.messages).includes(id))
      && parent.events.some(e => e.type === 'tool.start' && e.name === 'invoke_subagent' && e.input.Role === 'explorer'));

    // 2 件の完了通知は、この会話のターンとして後から届く。届き終えてそのターンが終わるまで待ってから次へ進む
    // （待たないと、この後の手順の本文に通知の返事が混ざる・runTurn が切り替え中で断られる・起こし直しをまたいで重なる）
    let unsent = taskIds, busy = true;
    for (let i = 0; i < 600 && (unsent.length || busy); i++) {
      if (i) await new Promise(r => setTimeout(r, 50));
      const rows = await client.cmd('agentTasks', { sessionId });
      unsent = taskIds.filter(id => rows.find(row => row.taskId === id)?.notification !== 'sent');
      busy = (await client.cmd('running')).turns.some(turn => turn.sessionId === sessionId);
    }
    t.ok('委譲の完了通知が 2 件とも届き終えて、会話が空いている', !unsent.length && !busy, JSON.stringify({ unsent, busy }));

    // ---- 指示がエージェント任せの会話: カスタムエージェントが読めない AGENTS.md・GEMINI.md を Pleiad が発言の前に足す（issue #107）
    // 探索は scan-home（PLEIAD_SCAN_HOME。利用者の home ではない）と作業場所。`@import` の行は agy 側で解決されないため生のまま渡す
    const scanHome = path.join(dataDir, 'scan-home');
    await write(path.join(cwd, 'AGENTS.md'), 'AGENTS-RULE-MARKER\n\n@./IMPORTED-NOT-RESOLVED.md\n');
    await write(path.join(scanHome, '.gemini', 'GEMINI.md'), 'HOME-GEMINI-MARKER\n');
    await client.cmd('setContextSettings', { cwd, place: cwd, kind: 'instruction', value: { owner: 'native', user: null, directory: null } });
    const nat = await client.runTurn({ prompt: 'wire-all', sessionId: null, cwd, backend: 'antigravity', mode: 'yolo' }, { ms: 60_000 });
    const natText = nat.events.filter(e => e.type === 'text.delta').map(e => e.text).join('');
    t.ok('エージェント任せの指示ファイルは発言の前に足して渡る', nat.outcome === 'ok' && natText.includes('AGENTS-RULE-MARKER'), natText.slice(0, 200));
    t.ok('ユーザー範囲（探索の home の .gemini）も同じ探索で拾う', natText.includes('HOME-GEMINI-MARKER'));
    t.ok('@ の参照行は解決せず生のまま渡す（agy が解決しないため）', natText.includes('IMPORTED-NOT-RESOLVED.md'));
    // 同じ agy で内容の変わらない指示は次のターンに送り直さない（前のターンの記録に残っている）
    const nat2 = await client.runTurn({ prompt: 'wire-all', sessionId: nat.sessionId, cwd, backend: 'antigravity', mode: 'yolo' }, { ms: 60_000 });
    const nat2Text = nat2.events.filter(e => e.type === 'text.delta').map(e => e.text).join('');
    t.ok('変わらない指示ファイルは次のターンに足さない', nat2.outcome === 'ok' && nat2Text.includes('wire') && !nat2Text.includes('AGENTS-RULE-MARKER') && !nat2Text.includes('HOME-GEMINI-MARKER'), nat2Text.slice(0, 300));
    // 続きの会話でも毎ターン再探索される（改訂が次のターンに効く）
    await write(path.join(cwd, 'AGENTS.md'), 'AGENTS-RULE-REVISED\n');
    const nat4 = await client.runTurn({ prompt: 'wire-has:AGENTS-RULE-REVISED', sessionId: nat.sessionId, cwd, backend: 'antigravity', mode: 'yolo' }, { ms: 60_000 });
    t.ok('改訂は起こし直し無しで次のターンに効く', nat4.events.filter(e => e.type === 'text.delta').map(e => e.text).join('').includes('wire-has:yes'));
    const natRec = await client.cmd('sessionContext', { sessionId: nat.sessionId });
    t.ok('渡した分は記録に残る（ファイル・ハッシュ・量）', natRec?.nativeInjected?.entries?.some(e => e.path?.endsWith('AGENTS.md') && e.hash) && natRec.nativeInjected.entries.some(e => e.path?.endsWith('GEMINI.md')),
      JSON.stringify(natRec?.nativeInjected).slice(0, 400));
    // 注入した後に失敗したターンでも記録は残る
    const natFail = await client.runTurn({ prompt: 'fail-inject', sessionId: nat.sessionId, cwd, backend: 'antigravity', mode: 'yolo' }, { ms: 60_000 }).catch(() => null);
    const natRecAfterFail = await client.cmd('sessionContext', { sessionId: nat.sessionId });
    t.ok('注入の後に失敗したターンでも記録に残る', Boolean(natRecAfterFail?.nativeInjected?.entries?.length), JSON.stringify(natRecAfterFail?.nativeInjected).slice(0, 200));

    // 起こし直す前に Skills の一覧を変える: 起こし直した後の最初の発言の前に、Pleiad の添え書きが必ず付く。
    // 以前は、完了通知のターンが先に添え書きを受け取ったかどうかで、付いたり付かなかったりしていた
    await write(path.join(cwd, '.claude', 'skills', 'late', 'SKILL.md'), '---\nname: late\ndescription: Added before the restart\n---\n\nLATE-SKILL-BODY\n');

    // ---- 前の起動が残した置き場は、次の起動で消す（強制終了では agy の終了を待てないため）
    client.close(); client = null;
    await host.stop(); host = null;
    const stale = path.join(dataDir, 'antigravity', 'context', '999999-deadbeef0000');
    await fs.mkdir(path.join(stale, '.agents'), { recursive: true });
    host = await startServer({ dataDir, timeoutMs: 30_000, env: { PLEIAD_BACKENDS: 'fake,antigravity', PLEIAD_AGY_BIN: `node "${path.join(ROOT, 'tests', 'lib', 'fake-agy.mjs')}"` } });
    client = await open({ ...host, autoAllow: true });
    const left = await fs.readdir(path.join(dataDir, 'antigravity', 'context')).catch(() => []);
    t.ok('持ち主の居ない置き場は次の起動で消える', !left.includes('999999-deadbeef0000') && !left.includes(path.basename(home)), JSON.stringify(left));
    // サーバーを起こし直した後の最初のターン（新しい agy が session/resume で続ける）でも、中継を preload してから呼べる（issue #256）
    const resumed = await client.runTurn({ prompt: 'mcp-call:fixture / echo', sessionId, cwd, backend: 'antigravity', mode: 'yolo' }, { ms: 60_000 });
    t.ok('起こし直した agy の最初のターンでも中継の MCP を呼べる', resumed.outcome === 'ok' && resumed.events.some(e => e.type === 'tool.result' && e.text.includes('echo:AGY_ENV_SECRET'))
      && resumed.events.find(e => e.type === 'tool.start')?.input?.ServerName === 'pleiad_context', JSON.stringify(resumed.events.filter(e => e.type === 'tool.start' || e.type === 'tool.result' || e.type === 'text.delta')).slice(0, 400));
  } finally {
    client?.close(); await host?.stop(); await cleanupTestHolder(dataDir);
    await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
