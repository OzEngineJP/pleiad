import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildMcpMatrix } from '../../core/context-mcp-matrix.mjs';
import { connectorLegendShown } from '../../web/mcp-matrix.mjs';
import { createConnectorReader, connectorList, connectorNames, readClaudePlugins } from '../../core/context-claude-extras.mjs';
import { DEFAULT_SCAN, legacyPlan, mcpAgentsFromLegacy } from '../../core/context-settings.mjs';
import { resolveRuntime } from '../../core/context-runtime.mjs';
import { createContextSession } from '../../core/context-session.mjs';
import { mcpImportFile } from '../../core/context-scan.mjs';

export const name = 'context-mcp-matrix';
export const title = '外部 MCP の一覧（名前 × エージェント）・プラグインとコネクターの読み取り・更新前後で今の接続が変わらないこと';

export default async function (t) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-mcp-matrix-')), cwd = path.join(tmp, 'repo'), home = path.join(tmp, 'home');
  const write = async (p, s) => { await fs.mkdir(path.dirname(p), { recursive: true }); await fs.writeFile(p, s); };
  try {
    // --- 一覧の組み立て
    const native = {
      claude: [{ name: 'cl', transport: 'stdio' }, { name: 'both', transport: 'stdio' }],
      codex: [{ name: 'cx', transport: 'http' }, { name: 'both', transport: 'stdio' }],
      grok: [], devin: [{ name: 'dv', transport: 'stdio' }], antigravity: [], opencode: [],
    };
    const base = { kind: { owner: 'native' }, owners: { instruction: 'native', skill: 'native', mcp: 'native' }, registered: [{ name: 'reg', transport: 'http' }], native, installed: {} };
    const m = buildMcpMatrix(base);
    t.ok('列の順は Claude・Codex・Antigravity・OpenCode・Devin・Grok', m.agents.join() === 'claude,codex,antigravity,opencode,devin,grok', m.agents);
    const row = key => m.rows.find(r => r.key === key);
    t.ok('表は列の表示名（labels: id → 短い名前）を持つ（有効なエージェントの一覧に無い列でも、画面が内部のキーを出さない）',
      m.labels && Object.keys(m.labels).join() === m.agents.join() && m.labels.devin === 'Devin' && m.labels.grok === 'Grok' && m.labels.claude === 'Claude'
      && Object.entries(m.labels).every(([id, n]) => n && n !== id), JSON.stringify(m.labels));
    t.ok('Pleiad の登録の行は「Pleiad に登録」の組で、「任せる」のままなら全部 off（今と同じ）',
      row('reg').group === 'ply' && m.agents.every(a => row('reg').cells[a].state === 'off'));
    t.ok('エージェントの設定にだけある名前は「エージェントの設定」の組で、持つエージェントは on', row('cl').group === 'agent' && row('cl').cells.claude.state === 'on' && row('cl').origins.join() === 'claude');
    t.ok('同じ名前を持つエージェントはすべて出どころに入る', row('both').origins.join() === 'claude,codex');
    t.ok('止められるエージェントは toggle（Devin のユーザーの設定の定義も）', row('cl').cells.claude.mode === 'toggle' && row('dv').cells.devin.mode === 'toggle');
    const withAg = buildMcpMatrix({ ...base, native: { ...native, antigravity: [{ name: 'ag', transport: 'stdio' }] } });
    t.ok('鍵があれば locked が真（Antigravity 自身の定義は鍵・理由は own）、無ければ偽',
      withAg.rows.find(r => r.key === 'ag').cells.antigravity.mode === 'locked' && withAg.rows.find(r => r.key === 'ag').cells.antigravity.reason === 'own'
      && withAg.locked === true && m.locked === false);
    t.ok('他のエージェントの設定にだけある名前は、広げていなければ off で、押せる', row('cx').cells.claude.state === 'off' && row('cx').cells.claude.mode === 'toggle');

    // 「Pleiad がそろえる」: 今そろっている名前は全部 on
    const ply = buildMcpMatrix({ ...base, kind: { owner: 'ply' }, owners: { ...base.owners, mcp: 'ply' } });
    t.ok('「Pleiad がそろえる」の人: 広げられていた名前は他のエージェントでも on', ply.rows.find(r => r.key === 'cx').cells.claude.state === 'on' && ply.rows.find(r => r.key === 'reg').cells.codex.state === 'on');
    t.ok('今は外してあるもの（disabled）は広げない', buildMcpMatrix({ ...base, kind: { owner: 'ply', disabled: ['cx'] } }).rows.find(r => r.key === 'cx').cells.claude.state === 'off');

    t.ok('Grok でも Pleiad の登録と他のエージェントから広げる MCP を切り替えられる',
      row('reg').cells.grok.mode === 'toggle' && row('cx').cells.grok.mode === 'toggle');

    // プラグインとコネクター
    const rich = buildMcpMatrix({ ...base, plugins: [{ plugin: 'Notion', server: 'notion', key: 'plugin:Notion:notion', transport: 'http' }], connectors: ['Slack'] });
    const plug = rich.rows.find(r => r.kind === 'plugin'), conn = rich.rows.find(r => r.kind === 'connector');
    t.ok('プラグインの MCP は Claude だけ押せて、プラグイン名を持つ', plug.plugin === 'Notion' && plug.cells.claude.mode === 'toggle' && plug.cells.codex.mode === 'none');
    t.ok('コネクターは claude.ai <名前> の行で、Claude だけ押せる', conn.key === 'claude.ai Slack' && conn.cells.claude.mode === 'toggle' && conn.cells.grok.mode === 'none' && conn.group === 'agent');
    t.ok('読み取り中（null）は connectors が reading、読めなかった（null で読み取り中でない）・空なら none、あれば ready', buildMcpMatrix({ ...base, connectors: null, reading: true }).connectors === 'reading' && buildMcpMatrix({ ...base, connectors: null }).connectors === 'none' && buildMcpMatrix({ ...base, connectors: [] }).connectors === 'none' && rich.connectors === 'ready');
    const noClaude = buildMcpMatrix({ ...base, native: { codex: native.codex }, installed: { claude: false }, connectors: ['Slack'], plugins: [{ plugin: 'P', server: 's', key: 'plugin:P:s' }] });
    t.ok('Claude が無ければ行も凡例も出さない', noClaude.rows.every(r => r.kind === 'config') && noClaude.connectors === 'none');
    // 凡例の雲（claude.ai のコネクター）: 表にコネクターの行があるか読み取り中のときだけ。アカウントの欄だけでは出さない
    const noConnRows = buildMcpMatrix({ ...base, connectors: [] });
    t.ok('凡例の雲は、表にコネクターの行が無く読み取り中でもなければ出さず（アカウントの欄があっても）、行があるか読み取り中なら出す',
      noConnRows.rows.every(r => r.kind !== 'connector') && !connectorLegendShown({ connectors: 'none' }, noConnRows.rows)
      && connectorLegendShown({ connectors: 'reading' }, noConnRows.rows) && connectorLegendShown(rich, rich.rows));

    // --- Devin の取り込みが止まる場所（Pleiad が Devin へ Hook を渡す）: 取り込んだだけの定義の Devin のマスは鍵つきのオフ（表示だけ）
    {
      const h2 = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-mcp-import-')));
      const r2 = path.join(h2, 'repo');
      const devinHome = path.join(h2, 'devin-config', 'devin');
      await write(path.join(r2, 'x.txt'), '');
      await write(path.join(h2, '.claude.json'), JSON.stringify({ mcpServers: { fromClaude: { command: 'c' }, both: { command: 'b' } } }));
      await write(path.join(devinHome, 'mcp_config.json'), JSON.stringify({ mcpServers: { devinOwn: { command: 'd' }, both: { command: 'b' } } }));
      await write(path.join(h2, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { fromCursor: { command: 'u' } } }));
      const scanOptions = { home: h2, devinHome, claudeHome: path.join(h2, '.claude'), codexHome: path.join(h2, '.codex'), opencodeHome: path.join(h2, 'opencode'), geminiHome: path.join(h2, '.gemini'), grokHome: path.join(h2, '.grok') };
      try {
        t.ok('取り込みのファイルの見分け: Cursor・Zed・Windsurf の MCP のファイルだけ', mcpImportFile(path.join(h2, '.cursor', 'mcp.json')) === 'cursor'
          && mcpImportFile(path.join(h2, '.config', 'zed', 'settings.json')) === 'zed' && mcpImportFile(path.join(h2, '.codeium', 'windsurf', 'mcp_config.json')) === 'windsurf'
          && mcpImportFile(path.join(devinHome, 'mcp_config.json')) === null && mcpImportFile(path.join(r2, '.devin', 'mcp_config.json')) === null);
        const stopped = await createContextSession({ store: null, snapshots: null, scanOptions, devinImportsStopped: async (_cwd, agent) => agent === 'devin' }).agentMcp(r2);
        const flags = list => Object.fromEntries((list ?? []).map(s => [s.name, s.importStopped === true]));
        const dv = flags(stopped.agents.devin), cl = flags(stopped.agents.claude);
        t.ok('agentMcp: 取り込みが止まる Devin では、Claude・Cursor から取り込んだだけの名前に importStopped。Devin 自身の設定にもある名前と、Claude の列には付かない',
          dv.fromClaude === true && dv.fromCursor === true && dv.devinOwn === false && dv.both === false && cl.fromClaude === false, JSON.stringify({ dv, cl }));
        const open = await createContextSession({ store: null, snapshots: null, scanOptions, devinImportsStopped: async () => false }).agentMcp(r2);
        t.ok('agentMcp: 取り込みが止まらない場所では、どの名前にも付かない（今までと同じ）', Object.values(open.agents).flat().every(s => !s.importStopped));
        const m2 = buildMcpMatrix({ ...base, registered: [], native: stopped.agents });
        const c2 = key => m2.rows.find(r => r.key === key)?.cells;
        t.ok('一覧: 取り込んだだけの名前の Devin のマスは鍵つきのオフ（reason devinHooks）。Devin 自身の定義は今までどおり押せる。Claude の列は変わらない',
          c2('fromClaude').devin.state === 'off' && c2('fromClaude').devin.mode === 'locked' && c2('fromClaude').devin.reason === 'devinHooks'
          && c2('fromCursor').devin.reason === 'devinHooks' && c2('devinOwn').devin.mode === 'toggle' && c2('both').devin.mode === 'toggle'
          && c2('fromClaude').claude.state === 'on', JSON.stringify({ fromClaude: c2('fromClaude'), devinOwn: c2('devinOwn')?.devin }));
        const m3 = buildMcpMatrix({ ...base, registered: [], native: open.agents });
        t.ok('一覧: 取り込みが止まらない場所では、取り込んだ名前の Devin のマスは今までどおり（押せる）', m3.rows.find(r => r.key === 'fromClaude')?.cells.devin.mode === 'toggle');
      } finally { await fs.rm(h2, { recursive: true, force: true, maxRetries: 5 }); }
    }

    // --- プラグインの読み取り
    const claudeHome = path.join(tmp, 'claude-home'), inst = path.join(claudeHome, 'plugins', 'cache', 'notion'), off = path.join(claudeHome, 'plugins', 'cache', 'off');
    await write(path.join(inst, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'Notion' }));
    await write(path.join(inst, '.mcp.json'), JSON.stringify({ mcpServers: { notion: { type: 'http', url: 'https://x.invalid/mcp' } } }));
    await write(path.join(off, '.mcp.json'), JSON.stringify({ mcpServers: { gone: { command: 'x' } } }));
    await write(path.join(claudeHome, 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'notion@mk': [{ installPath: inst }], 'off@mk': [{ installPath: off }] } }));
    await write(path.join(claudeHome, 'settings.json'), JSON.stringify({ enabledPlugins: { 'notion@mk': true, 'off@mk': false } }));
    const plugins = await readClaudePlugins({ claudeHome });
    t.ok('有効なプラグインの MCP だけを plugin:<名>:<サーバー> の名前で読む', plugins.length === 1 && plugins[0].key === 'plugin:Notion:notion' && plugins[0].transport === 'http', plugins);
    t.ok('プラグインが無い置き場は空', (await readClaudePlugins({ claudeHome: path.join(tmp, 'none') })).length === 0);

    // --- コネクターの読み取りと覚え
    t.ok('mcpServerStatus から claude.ai のものだけを名前にする', connectorNames([{ name: 'claude.ai Slack' }, { name: 'cl' }, { name: 'claude.ai Gmail' }]).join() === 'Gmail,Slack');
    const file = path.join(tmp, 'claude-connectors.json');
    let calls = 0, fail = false, seenDeny = null;
    const probe = async ({ deny }) => { calls++; seenDeny = deny; if (fail) throw new Error('boom'); return ['Slack', 'Gmail']; };
    const r1 = createConnectorReader({ file, probe });
    t.ok('最初は一覧が無い（null）', (await r1.get()).connectors === null);
    await r1.refresh({ deny: ['reg'] });
    t.ok('読めたら一覧を返し、止める名前を probe に渡す', (await r1.get()).connectors.join() === 'Gmail,Slack' && seenDeny.join() === 'reg');
    t.ok('覚えは小さい JSON で置き場に残る', JSON.parse(await fs.readFile(file, 'utf8')).connectors.length === 2);
    const r2 = createConnectorReader({ file, probe });
    t.ok('次に起動した側は、読み取りを待たず前の一覧をすぐ出せる', (await r2.get()).connectors.join() === 'Gmail,Slack');
    const r3 = createConnectorReader({ file, probe: async () => { throw new Error('boom'); } });
    const [, early] = await Promise.all([r3.refresh(), r3.get()]);
    t.ok('起動直後に読み取りと表示が重なっても、覚えの一覧が見える', early.connectors?.join() === 'Gmail,Slack', early);
    fail = true; await r2.refresh();
    t.ok('読み取りが失敗しても前の一覧を残す', (await r2.get()).connectors.join() === 'Gmail,Slack');
    fail = false;
    const before = calls;
    const both = [r2.refresh({ force: true }), r2.refresh({ force: true })]; await Promise.all(both);
    t.ok('読み取りは同時に 1 つだけ', calls === before + 1, calls);
    const again = calls; await r2.refresh();
    t.ok('読めてから 5 分は、開くたびに読み直さない', calls === again, calls);

    // --- 接続状況が埋まるのを、時間の見込みではなく状態の変化で待つ（遅い PC で、空・pending のまま「未接続」に見えないこと）
    {
      const { probeClaudeConnectors, setClaudeSdkForTest } = await import('../../core/backends/claude.mjs');
      // 起動直後は空 → pending → 接続済み、と埋まっていく CLI。何回目の問い合わせで埋まるかを変えて、時間では決まらないことを見る
      const slowCli = fillsAt => { let n = 0; return {
        executable: () => 'fake-claude', resolveSettings: async () => ({ sources: [] }),
        query: () => ({
          initializationResult: async () => ({}), close() {},
          mcpServerStatus: async () => { n++; return n < fillsAt - 1 ? [] : n < fillsAt ? [{ name: 'claude.ai Slack', status: 'pending' }, { name: 'claude.ai Gmail', status: 'connected' }] : [{ name: 'claude.ai Slack', status: 'connected' }, { name: 'claude.ai Gmail', status: 'connected' }, { name: 'plain', status: 'connected' }]; },
        }),
      }; };
      for (const fillsAt of [3, 12]) {
        const restore = setClaudeSdkForTest(slowCli(fillsAt));
        try {
          const list = await probeClaudeConnectors({});
          t.ok(`接続状況が ${fillsAt} 回目の問い合わせで埋まる CLI でも、埋まるまで待ち、pending のコネクターを返さない`,
            list.map(c => `${c.name}:${c.status}`).join() === 'Gmail:connected,Slack:connected', JSON.stringify(list));
        } finally { restore(); }
      }
      // 埋まる合図が来ないときの保険: 時間切れ（取れた分を返す・失敗にはしない）と、止められたらすぐ戻ること
      const { waitConnectorsSettled, CONNECTOR_SETTLE_MAX_MS } = await import('../../core/context-claude-extras.mjs');
      let clock = 0, polls = 0;
      const stuck = await waitConnectorsSettled(async () => { polls++; return [{ name: 'claude.ai Slack', status: 'pending' }]; }, { now: () => clock, sleep: async ms => { clock += ms; } });
      t.ok('合図が来ないときは、保険の時間（CONNECTOR_SETTLE_MAX_MS）で切って、そこまでに見えた分を返す',
        stuck.length === 1 && stuck[0].status === 'pending' && clock >= CONNECTOR_SETTLE_MAX_MS && polls > 2, `clock=${clock} polls=${polls}`);
      const ac = new AbortController(); ac.abort(); polls = 0;
      await waitConnectorsSettled(async () => { polls++; return []; }, { signal: ac.signal });
      t.ok('止められたら、待たずに 1 回読んで戻る', polls === 1, polls);
    }

    // --- NEW-3: ログインが必要なコネクター（実機の状態は needs-auth）を名前と一緒に覚える。古い覚えの形（名前の配列だけ）も読む
    const authFile = path.join(tmp, 'claude-connectors-auth.json');
    const ra = createConnectorReader({ file: authFile, probe: async () => connectorList([{ name: 'claude.ai Slack', status: 'connected' }, { name: 'claude.ai Gmail', status: 'needs-auth' }, { name: 'plain', status: 'connected' }]) });
    await ra.refresh();
    t.ok('ログインが必要なコネクターを名前つきで返す（needs-auth）', (await ra.get()).needsAuth.join() === 'Gmail' && (await ra.get()).connectors.join() === 'Gmail,Slack');
    const rb = createConnectorReader({ file: authFile, probe });
    t.ok('次に起動した側も、覚えからログインが必要な名前を出せる', (await rb.get()).needsAuth.join() === 'Gmail');
    const oldFile = path.join(tmp, 'claude-connectors-old.json');
    await fs.writeFile(oldFile, JSON.stringify({ connectors: ['Slack'], at: 1 }));
    const ro = createConnectorReader({ file: oldFile, probe });
    t.ok('古い形の覚え（名前の配列だけ）も読める。ログインが必要な名前は無し', (await ro.get()).connectors.join() === 'Slack' && (await ro.get()).needsAuth.length === 0);
    const mAuth = buildMcpMatrix({ ...base, connectors: ['Gmail', 'Slack'], needsAuth: ['Gmail'] });
    t.ok('行に needsAuth が付く（Gmail だけ）', mAuth.rows.find(r => r.key === 'claude.ai Gmail').needsAuth === true && mAuth.rows.find(r => r.key === 'claude.ai Slack').needsAuth === false);

    // --- 更新の前後で、今の接続が変わらない（担当の 2 択 → 名前ごと）
    await fs.mkdir(path.join(cwd, '.git'), { recursive: true });
    await fs.mkdir(home, { recursive: true });
    await write(path.join(cwd, '.mcp.json'), JSON.stringify({ mcpServers: { cl: { command: 'cl-cmd' }, both: { command: 'both-cmd' } } }));
    await write(path.join(cwd, '.codex/config.toml'), '[mcp_servers.cx]\ncommand = "cx-cmd"\n[mcp_servers.both]\ncommand = "both-cmd"\n');
    const plyServers = { file: path.join(tmp, 'ply-mcp.json'), servers: [{ name: 'reg', definition: { transport: 'stdio', command: 'reg-cmd', args: [] } }] };
    const scope = { ...DEFAULT_SCAN, sources: ['common', 'claude', 'codex'] };
    const info = { registered: ['reg'], native: { claude: ['cl', 'both'], codex: ['cx', 'both'] } };
    for (const owner of ['native', 'ply']) {
      const legacyPlan_ = legacyPlan(scope, scope), namedPlan = legacyPlan(scope, scope);
      namedPlan.mcp.agents = mcpAgentsFromLegacy({ owner }, info);
      for (const agent of ['claude', 'codex']) {
        const before = await resolveRuntime({ version: 2, cwd, owners: { instruction: 'native', skill: 'native', mcp: owner }, plan: legacyPlan_, agent }, { home, plyServers, agent });
        const after = await resolveRuntime({ version: 2, cwd, owners: { instruction: 'native', skill: 'native', mcp: 'ply' }, plan: namedPlan, agent }, { home, plyServers, agent });
        // そのエージェントから見える名前 = Pleiad が渡すもの + 自分の設定のうち止めていないもの。「任せる」は前も後も自分の設定のまま
        const own = info.native[agent];
        const seen = r => [...new Set([...r.servers.map(s => s.name), ...(r.owners.mcp === 'ply' && !r.mcp.named ? [] : own.filter(n => !r.mcp.suppress.includes(n) && !r.servers.some(s => s.name === n)))])].sort().join();
        t.ok(`更新の前後で ${agent} に見える MCP が同じ（もとは「${owner === 'ply' ? 'Pleiad がそろえる' : '任せる'}」）`, seen(before) === seen(after), { before: seen(before), after: seen(after) });
      }
    }

    // --- 6 エージェント・Antigravity の定義・コネクター・プラグイン・名前で外したもの・探す対象でなかったエージェントを含めても、Claude・Codex の接続が変わらない
    await write(path.join(cwd, 'opencode.json'), JSON.stringify({ mcp: { oc: { type: 'local', command: ['oc-cmd'] } } }));
    await write(path.join(cwd, '.devin/mcp_config.json'), JSON.stringify({ mcpServers: { dv: { command: 'dv-cmd' } } }));
    await write(path.join(home, '.gemini/settings.json'), JSON.stringify({ mcpServers: { ag: { command: 'ag-cmd' } } }));
    await write(path.join(cwd, '.codex/config.toml'), '[mcp_servers.cx]\ncommand = "cx-cmd"\n[mcp_servers.both]\ncommand = "both-cmd"\n[mcp_servers.cxd]\ncommand = "cxd-cmd"\nenabled = false\n');
    const six = { claude: ['cl', 'both'], codex: ['cx', 'both', 'cxd'], antigravity: ['ag'], opencode: ['oc'], devin: ['dv'], grok: [] };
    const extras = { claude: ['claude.ai Gmail', 'plugin:p:s'] };
    const sixInfo = { registered: ['reg'], native: six, disabled: { codex: ['cxd'] }, spreadFrom: ['claude', 'codex'], extras };
    for (const [owner, disabled] of [['native', []], ['ply', []], ['ply', ['both']]]) {
      const kind = { owner, disabled };
      const before = legacyPlan(scope, scope), after = legacyPlan(scope, scope);
      after.mcp.agents = mcpAgentsFromLegacy(kind, sixInfo);
      if (disabled.length) before.mcp.disabled = disabled;
      for (const agent of ['claude', 'codex']) {
        const b = await resolveRuntime({ version: 2, cwd, owners: { instruction: 'native', skill: 'native', mcp: owner }, plan: before, agent }, { home, plyServers, agent });
        const a = await resolveRuntime({ version: 2, cwd, owners: { instruction: 'native', skill: 'native', mcp: 'ply' }, plan: after, agent }, { home, plyServers, agent });
        const own = six[agent].filter(n => !(sixInfo.disabled[agent] ?? []).includes(n));
        const ex = agent === 'claude' ? extras.claude : [];
        const visible = (r, legacyPly) => [...new Set([...r.servers.map(x => x.name),
          ...(legacyPly ? [] : [...own, ...ex].filter(n => !r.mcp.suppress.includes(n) && !r.servers.some(x => x.name === n)))])].sort().join();
        t.ok(`6 エージェントの設定でも、更新の前後で ${agent} に見える MCP が同じ（もとは「${owner === 'ply' ? 'Pleiad がそろえる' : '任せる'}」${disabled.length ? '・名前で外してある' : ''}）`,
          visible(b, owner === 'ply') === visible(a, false), { before: visible(b, owner === 'ply'), after: visible(a, false) });
      }
    }
    // Antigravity は、更新の後も自分の設定の MCP を自分で読む（inheritMcp のまま）。Pleiad は自分の登録だけを渡す
    const agAfter = await resolveRuntime({ version: 2, cwd, owners: { instruction: 'native', skill: 'native', mcp: 'ply' }, plan: (() => { const x = legacyPlan(scope, scope); x.mcp.agents = mcpAgentsFromLegacy({ owner: 'native' }, sixInfo); return x; })(), agent: 'antigravity' }, { home, plyServers, agent: 'antigravity' });
    t.ok('Antigravity: 自分の設定は渡さず（自分で読む）、止める名前も作らない', !agAfter.servers.some(x => x.name === 'ag') && agAfter.mcp.suppress.length === 0, { servers: agAfter.servers.map(x => x.name), mcp: agAfter.mcp });
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}
