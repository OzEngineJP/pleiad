import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { isEntryNativeTo, mayReadNatively } from '../../core/backends/context-capabilities.mjs';
import { agentDefinition } from '../../core/backends/antigravity-context.mjs';
import { claudeContextOptions, codexContextRpc } from '../../core/backends/context-options.mjs';
import { devinTurnConfig } from '../../core/backends/devin-config.mjs';
import { effectiveOpencodeOwners } from '../../core/backends/opencode-context.mjs';
import {
  WORKSPACE_SUMMARY_KEY,
  docItemKey,
  emptyDocAgentsConfig,
  normalizeDocAgentsConfig,
} from '../../core/context-agents.mjs';
import { resolveDocForAgent } from '../../core/context-doc-matrix.mjs';
import { createContextBridge } from '../../core/context-bridge.mjs';
import {
  attachDocPolicy,
  contextPolicy,
  contextTools,
  followSettings,
  resolveRuntime,
} from '../../core/context-runtime.mjs';
import { DEFAULT_SCAN, DEFAULT_SOURCES, createContextSettings, pathKey } from '../../core/context-settings.mjs';
import { registry } from '../../core/ops/index.mjs';
import { ROOT, startServer } from '../lib/server.mjs';
import { cleanupTestHolder } from '../lib/cleanup-test-holder.mjs';
import { open } from '../lib/ws-client.mjs';

export const name = 'context-doc-runtime';
export const title = 'Stage 2 実行時: エージェント別バイパス・各バックエンド制御・MCP補填・ops権限とサーバー連携';

export default async function (t) {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-doc-runtime-')));
  const home = path.join(tmp, 'home');
  const repo = path.join(tmp, 'repo');
  const dataDir = path.join(tmp, 'data');
  const write = async (p, s) => { await fs.mkdir(path.dirname(p), { recursive: true }); await fs.writeFile(p, s); };
  let host, client, bridge, server, connection;

  try {
    await fs.mkdir(path.join(repo, '.git'), { recursive: true });
    await write(path.join(repo, 'CLAUDE.md'), 'REPO_CLAUDE_SECRET');
    await write(path.join(repo, 'AGENTS.md'), 'REPO_AGENTS_COMMON');
    await write(path.join(repo, '.claude', 'skills', 's-claude', 'SKILL.md'), '---\nname: s-claude\ndescription: Claude native skill\n---\nCLAUDE_SKILL_BODY');
    await write(path.join(repo, '.agents', 'skills', 's-common', 'SKILL.md'), '---\nname: s-common\ndescription: Common skill\n---\nCOMMON_SKILL_BODY');
    await write(path.join(repo, '.codex', 'skills', 's-codex', 'SKILL.md'), '---\nname: s-codex\ndescription: Codex native skill\n---\nCODEX_SKILL_BODY');
    await write(path.join(repo, '.mcp.json'), JSON.stringify({ mcpServers: { claudemcp: { command: process.execPath, args: ['-e', '0'] } } }));
    await write(path.join(repo, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { cursormcp: { command: process.execPath, args: ['-e', '0'] } } }));
    await write(path.join(home, '.claude', 'CLAUDE.md'), 'USER_CLAUDE_INST');

    const settingsStore = createContextSettings(dataDir, home);
    const baseSettings = await settingsStore.get(repo);
    const rawCfg = await settingsStore.read();

    // ---- 1. 未操作時は Stage 2 プランを通しても全エージェントが untouchedNative
    const attachedUntouched = attachDocPolicy(baseSettings, rawCfg, emptyDocAgentsConfig());
    t.ok('未操作時は docSourceState が instruction/skill ともに touched=false',
      !attachedUntouched.docSourceState.instruction.touched && !attachedUntouched.docSourceState.skill.touched);

    // ---- 2. Claude の CLAUDE.md を 1 件だけオフにし、AGENTS.md を Claude に広げる
    const keyRepoClaude = docItemKey({ kind: 'instruction', path: path.join(repo, 'CLAUDE.md') });
    const keyRepoAgents = docItemKey({ kind: 'instruction', path: path.join(repo, 'AGENTS.md') });
    const keyUserClaude = docItemKey({ kind: 'instruction', path: path.join(home, '.claude', 'CLAUDE.md') });
    const mixedDocAgents = normalizeDocAgentsConfig({
      version: 1,
      defaults: {
        instruction: {
          agents: {
            [WORKSPACE_SUMMARY_KEY]: { off: [], spread: [] },
            [keyRepoClaude]: { off: ['claude'], spread: [] },
            [keyRepoAgents]: { off: [], spread: [] },
            [keyUserClaude]: { off: [], spread: [] },
          },
        },
        skill: {
          agents: {
            [WORKSPACE_SUMMARY_KEY]: { off: [], spread: [] },
            'skill:s-claude': { off: [], spread: ['codex'] },
            'skill:s-codex': { off: ['codex'], spread: [] },
          },
        },
      },
      places: {},
    });
    const attachedMixed = attachDocPolicy(baseSettings, rawCfg, mixedDocAgents);
    const mixedPolicy = contextPolicy(attachedMixed);

    // Claude runtime & options
    const clRuntime = await resolveRuntime(mixedPolicy, { home, agent: 'claude' });
    const clOpts = claudeContextOptions({ owners: mixedPolicy.owners, docs: clRuntime.docs, prompt: clRuntime.prompt });
    // Claude Code は作業場所の AGENTS.md を、同じフォルダーに CLAUDE.md・.claude/CLAUDE.md・CLAUDE.local.md が無いときだけ代わりに読む（2.1.322 で本物で確かめた）。
    // ここは横に CLAUDE.md があるので、Claude の AGENTS.md は既定でオフ。CLAUDE.md を外すと読み始めるので、一緒に外す
    t.ok('Claude: オフにした CLAUDE.md と、それを外すと代わりに読み始める同じ場所の AGENTS.md が claudeMdExcludes に入り、ほかは止めない',
      clOpts.settings?.claudeMdExcludes?.some((p) => p.endsWith('/repo/CLAUDE.md'))
      && clOpts.settings.claudeMdExcludes.some((p) => p.endsWith('/repo/AGENTS.md'))
      && clOpts.settings.claudeMdExcludes.every((p) => /\/repo\/(?:claude|agents)\.md$/i.test(p))
      && !clOpts.settings.claudeMdExcludes.includes('**/CLAUDE.md'),
      JSON.stringify({ excludes: clOpts.settings?.claudeMdExcludes }));
    const clAgentsRow = clRuntime.docs?.instruction?.matrix?.rows?.find((r) => r.name === 'AGENTS.md');
    t.ok('Claude: ネイティブの s-claude は untouchedNative なため Skill を止めず、横に CLAUDE.md がある AGENTS.md は表でオフ・注入もしない',
      clOpts.skills === undefined && !clRuntime.prompt.includes('REPO_AGENTS_COMMON')
      && clAgentsRow?.cells?.claude?.on === false && clAgentsRow?.cells?.claude?.native === false
      && clAgentsRow?.cells?.codex?.on === true
      && clRuntime.report.entries.some((e) => e.name === 'CLAUDE.md' && e.scope === 'user' && e.status === 'native' && e.tokens > 0),
      JSON.stringify({ cells: clAgentsRow?.cells }));

    // 置き方ごとの「Claude が自分で読むか」（本物の 4 つの置き方と同じ）
    const layout = async (name, files) => {
      const dir = path.join(tmp, 'layouts', name);
      for (const f of files) await write(path.join(dir, f), 'x');
      await write(path.join(dir, 'AGENTS.md'), 'x');
      return { kind: 'instruction', name: 'AGENTS.md', path: path.join(dir, 'AGENTS.md'), scope: 'directory', origins: [{ path: path.join(dir, 'AGENTS.md'), source: 'common', scope: 'directory' }] };
    };
    const lyAlone = await layout('alone', []);
    const lyBeside = await layout('beside', ['CLAUDE.md']);
    const lyDot = await layout('dot', [path.join('.claude', 'CLAUDE.md')]);
    const lyLocal = await layout('local', ['CLAUDE.local.md']);
    t.ok('Claude: AGENTS.md だけの場所では自分で読み、CLAUDE.md・.claude/CLAUDE.md・CLAUDE.local.md が横にあると読まない（どれも外せば読み始める物として数える）',
      isEntryNativeTo('claude', 'instruction', lyAlone)
      && !isEntryNativeTo('claude', 'instruction', lyBeside)
      && !isEntryNativeTo('claude', 'instruction', lyDot)
      && !isEntryNativeTo('claude', 'instruction', lyLocal)
      && [lyAlone, lyBeside, lyDot, lyLocal].every((e) => mayReadNatively('claude', 'instruction', e))
      && [lyBeside, lyDot, lyLocal].every((e) => isEntryNativeTo('codex', 'instruction', e) && isEntryNativeTo('opencode', 'instruction', e)));

    // AGENTS.md を Claude に広げると、Pleiad が渡し、Claude の自分での読み込みは外す（CLAUDE.md は止めない）
    const clSpreadPolicy = contextPolicy(attachDocPolicy(baseSettings, rawCfg, normalizeDocAgentsConfig({
      version: 1,
      defaults: { instruction: { agents: { [keyRepoAgents]: { off: [], spread: ['claude'] } } } },
      places: {},
    })));
    const clSpreadRuntime = await resolveRuntime(clSpreadPolicy, { home, agent: 'claude' });
    const clSpreadOpts = claudeContextOptions({ owners: clSpreadPolicy.owners, docs: clSpreadRuntime.docs, prompt: clSpreadRuntime.prompt });
    t.ok('Claude: 横に CLAUDE.md がある AGENTS.md を広げると、Pleiad が本文を渡し、AGENTS.md だけを claudeMdExcludes に入れる',
      clSpreadRuntime.prompt.includes('REPO_AGENTS_COMMON')
      && clSpreadOpts.settings?.claudeMdExcludes?.some((p) => p.endsWith('/repo/AGENTS.md'))
      && clSpreadOpts.settings.claudeMdExcludes.every((p) => /\/repo\/agents\.md$/i.test(p)),
      JSON.stringify({ excludes: clSpreadOpts.settings?.claudeMdExcludes }));

    // ほかのエージェントのセルだけを触った場所では、Claude の起動は今までと同じ（AGENTS.md も外さない）
    const devinOnlyPolicy = contextPolicy(attachDocPolicy(baseSettings, rawCfg, normalizeDocAgentsConfig({
      version: 1,
      defaults: { instruction: { agents: { [keyRepoAgents]: { off: ['devin'], spread: [] } } } },
      places: {},
    })));
    const devinOnlyRuntime = await resolveRuntime(devinOnlyPolicy, { home, agent: 'claude' });
    const devinOnlyOpts = claudeContextOptions({ owners: devinOnlyPolicy.owners, docs: devinOnlyRuntime.docs, prompt: devinOnlyRuntime.prompt });
    t.ok('Claude: Devin のセルだけを触った場所では claudeMdExcludes を渡さず、注入もしない',
      !devinOnlyOpts.settings?.claudeMdExcludes && !devinOnlyRuntime.prompt.includes('REPO_AGENTS_COMMON') && !devinOnlyRuntime.prompt.includes('REPO_CLAUDE_SECRET'),
      JSON.stringify({ settings: devinOnlyOpts.settings }));

    // Skill を 2 つのうち 1 つだけオフにした場合（Claude で s-claude オフ・新スキル s-kept 残し）
    await write(path.join(repo, '.claude', 'skills', 's-kept', 'SKILL.md'), '---\nname: s-kept\ndescription: Kept\n---\nKEPT');
    const clSelectiveAgents = normalizeDocAgentsConfig({
      version: 1,
      defaults: { skill: { agents: { 'skill:s-claude': { off: ['claude'], spread: [] } } } },
      places: {},
    });
    const clSelPolicy = contextPolicy(attachDocPolicy(baseSettings, rawCfg, clSelectiveAgents));
    const clSelRuntime = await resolveRuntime(clSelPolicy, { home, agent: 'claude' });
    const clSelOpts = claudeContextOptions({ owners: clSelPolicy.owners, docs: clSelRuntime.docs, prompt: clSelRuntime.prompt });
    t.ok('Claude: 複数スキルのうち 1 つ残しなら skills: [残す名前] になる',
      Array.isArray(clSelOpts.skills) && clSelOpts.skills.join(',') === 's-kept' && !clSelOpts.disallowedTools);

    // Codex RPC: 指示 1 件オフ -> project_doc_max_bytes=0 + 残りの渡し直し、スキル部分オフ -> skills.config
    const cxRuntime = await resolveRuntime(mixedPolicy, { home, agent: 'codex' });
    const fakeRpc = {
      requests: [],
      async request(method) {
        this.requests.push(method);
        if (method === 'skills/list') {
          return {
            data: [{
              skills: [
                { path: path.join(repo, '.codex', 'skills', 's-codex', 'SKILL.md') },
                { path: path.join(repo, '.agents', 'skills', 's-common', 'SKILL.md') },
              ],
            }],
          };
        }
        return { config: { mcp_servers: {} } };
      },
    };
    const cxRpc = await codexContextRpc({ owners: mixedPolicy.owners, docs: cxRuntime.docs, mcp: { named: true, suppress: [] } }, repo, fakeRpc);
    t.ok('Codex: 選択的スキル停止は該当パスの skills.config disabled だけで features.plugins は残す（残すネイティブスキルあり）',
      Array.isArray(cxRpc.config['skills.config'])
      && cxRpc.config['skills.config'].length === 1
      && cxRpc.config['skills.config'][0].path.endsWith('SKILL.md')
      && cxRpc.config['features.plugins'] === undefined
      && !cxRpc.config.project_doc_max_bytes);
    // MCP を Pleiad が担当する会話: mcp_servers は無効の置き換えだけでは codex_apps（features.apps が足す組み込みのコネクター用 MCP。
    // config の mcp_servers に出ない）が残るので、features.apps も止める。ネイティブ担当のときは触らない
    const mcpRpc = (owner) => ({ request: async () => ({ config: { mcp_servers: { notion: { url: 'https://example.invalid' } } } }), owner });
    const plyMcp = await codexContextRpc({ owners: { instruction: 'native', skill: 'native', mcp: 'ply' } }, repo, mcpRpc());
    const nativeMcp = await codexContextRpc({ owners: { instruction: 'native', skill: 'native', mcp: 'native' } }, repo, mcpRpc());
    t.ok('Codex: MCP を Pleiad が担当するとき features.apps=false（codex_apps を残さない）と mcp_servers の無効化を両方渡す',
      plyMcp.config['features.apps'] === false && plyMcp.config.mcp_servers?.notion?.enabled === false);
    t.ok('Codex: MCP がネイティブ担当のときは features.apps に触らない',
      nativeMcp.config['features.apps'] === undefined && nativeMcp.config.mcp_servers === undefined);
    t.ok('Codex: Claude 由来 s-claude が遅れて deliver に乗り、contextTools から load_skill できる',
      (await contextTools(cxRuntime).call('load_skill', { id: cxRuntime.skills.find((s) => s.name === 's-claude').id })).content[0].text.includes('CLAUDE_SKILL_BODY'));

    // OpenCode: untouched のままなら native、1 件でも外せば ply として managedServer 対象
    t.ok('OpenCode: effectiveOpencodeOwners は docs の抑制有無で切り替わる',
      effectiveOpencodeOwners({ owners: { instruction: 'native', skill: 'native', mcp: 'native' }, docs: { instruction: { untouchedNative: true, suppress: [] }, skill: { untouchedNative: false, suppress: [{ path: 'x' }] } } }).instruction === 'native'
      && effectiveOpencodeOwners({ owners: { instruction: 'native', skill: 'native', mcp: 'native' }, docs: { instruction: { untouchedNative: true, suppress: [] }, skill: { untouchedNative: false, suppress: [{ path: 'x' }] } } }).skill === 'ply');

    // Antigravity: custom agent inheritCustomizations は Skill が抑制あるときだけ false
    const agDefKeep = agentDefinition({ owners: { instruction: 'native', skill: 'native', mcp: 'native' }, prompt: '', cwd: repo, home, locale: 'ja' });
    const agDefSuppressSkill = agentDefinition({ owners: { instruction: 'native', skill: 'ply', mcp: 'native' }, prompt: '', cwd: repo, home, locale: 'ja' });
    t.ok('Antigravity: Skill 抑制無しのとき inheritCustomizations: true、抑制ありで false',
      agDefKeep.includes('inheritCustomizations: true') && agDefSuppressSkill.includes('inheritCustomizations: false'));

    // Devin: 取り込みは表で止めない。Claude 形式の指示を off と書いても鍵付きでオンのまま、--config も MCP も main と同じ
    const dvOffAgents = normalizeDocAgentsConfig({
      version: 1,
      defaults: { instruction: { agents: { [keyRepoClaude]: { off: ['devin'], spread: [] } } } },
      places: {},
    });
    const dvPolicy = contextPolicy(attachDocPolicy(baseSettings, rawCfg, dvOffAgents));
    const dvRuntime = await resolveRuntime(dvPolicy, { home, agent: 'devin' });
    const dvCfg = devinTurnConfig({ hooksRuntime: null });
    t.ok('Devin: 取り込む物を off と書いても止めず（suppress 空）、--config を作らず、Claude 形式の MCP を Pleiad から渡さない',
      dvCfg === null
      && (dvRuntime.docs?.instruction?.suppress.length ?? 0) === 0
      && !dvRuntime.servers.some((s) => s.name === 'claudemcp')
      && dvRuntime.docs?.skill == null,
      JSON.stringify({ suppress: dvRuntime.docs?.instruction?.suppress.map((e) => e.path), servers: dvRuntime.servers.map((s) => s.name) }));
    const dvMatrix = resolveDocForAgent({ kind: 'instruction', agent: 'devin', entries: [], legacyConfig: rawCfg, docAgentsConfig: dvOffAgents, cwd: repo, home }).matrix;
    t.ok('Devin: まとめの行（CLAUDE.md・AGENTS.md）の Devin のマスは鍵付きでオン（止めると Hooks・MCP も止まる）',
      dvMatrix.summaryRow.cells.devin.locked && dvMatrix.summaryRow.cells.devin.on && dvMatrix.summaryRow.cells.devin.reason === 'bundled');

    // followSettings は docSourceState 変化を検出し keepNative では無視する
    const afterFollow = followSettings(mixedPolicy, attachedUntouched);
    t.ok('followSettings は Stage 2 状態の変化を changed に検出し、keepNative では無効のまま',
      afterFollow.changed.includes('instruction') && followSettings(null, attachedMixed, { keepNative: true }).policy.keepNative === true);

    // contextBridge.open は docs を返す
    bridge = createContextBridge();
    server = http.createServer(bridge.handle);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    connection = await bridge.open({ runtime: clRuntime, prompt: clRuntime.prompt, origin: `http://127.0.0.1:${server.address().port}`, isActive: () => true });
    t.ok('contextBridge.open() は runtime.docs を引き渡す', Boolean(connection.docs?.instruction && connection.docs?.skill));
    await connection.close();
    await bridge.dispose(); server.close(); connection = null; bridge = null; server = null;

    // ---- 3. ops riskOf & 実サーバー統合検査 (WS: docMatrix / setDocAgent / setDocRow / setPlyInstructions / 場所削除連動)
    // 外す向きも承認が要る（指示も Skills も。今の除外 setSettings と同じ強さ。レビュー M1）。会話に紐づかない CLI は画面へ回す
    const askMode = { scope: 'workspace', autonomy: 'ask' };
    const offCalled = [];
    const offCtx = (tag) => ({ context: { setDocAgent: async () => { offCalled.push(tag); return { ok: true }; }, setDocRow: async () => { offCalled.push(tag); return { ok: true }; } }, modeOf: async () => askMode, approve: async () => ({ pending: true, requestId: `req-${tag}` }), reason: 'off' });
    const offAgentInst = await registry.invoke({ by: 'agent', via: 'mcp', sessionId: 's1', mode: askMode }, 'context.setDocAgent', { kind: 'instruction', key: 'file:/x', agent: 'claude', on: false }, offCtx('agent-inst'));
    const offAgentSkill = await registry.invoke({ by: 'agent', via: 'mcp', sessionId: 's1', mode: askMode }, 'context.setDocAgent', { kind: 'skill', key: 'skill:x', agent: 'claude', on: false }, offCtx('agent-skill'));
    const offRowInst = await registry.invoke({ by: 'agent', via: 'mcp', sessionId: 's1', mode: askMode }, 'context.setDocRow', { kind: 'instruction', key: 'file:/x', on: false, place: '/p' }, offCtx('row-inst'));
    const offRowSkill = await registry.invoke({ by: 'agent', via: 'mcp', sessionId: 's1', mode: askMode }, 'context.setDocRow', { kind: 'skill', keys: ['skill:x'], on: false, place: '/p' }, offCtx('row-skill'));
    const offUnbound = await registry.invoke({ by: 'agent', via: 'cli', sessionId: null }, 'context.setDocRow', { kind: 'instruction', key: 'file:/x', on: false, place: '/p' }, offCtx('unbound'));
    const offHuman = await registry.invoke({ by: 'human', via: 'ui' }, 'context.setDocAgent', { kind: 'instruction', key: 'file:/x', agent: 'claude', on: false }, offCtx('human'));
    t.ok('ops: 外す向き（setDocAgent / setDocRow の on:false）も、指示・Skills とも ask の会話では承認待ち、紐づかない CLI は断る、人の画面はそのまま通る',
      [offAgentInst, offAgentSkill, offRowInst, offRowSkill].every(r => r.pending === true)
        && offUnbound.ok === false && offUnbound.code === 'NEEDS_UI'
        && offHuman.ok === true && offCalled.join(',') === 'human',
      JSON.stringify({ offAgentInst, offAgentSkill, offRowInst, offRowSkill, offUnbound, offHuman, offCalled }));
    const opGuarded = await registry.invoke(
      { by: 'agent', via: 'mcp', sessionId: 's1', mode: { scope: 'workspace', autonomy: 'ask' } },
      'context.setDocAgent',
      { kind: 'instruction', key: 'file:/x', agent: 'claude', on: true },
      { context: { setDocAgent: async () => ({ ok: true }) }, modeOf: async () => ({ scope: 'workspace', autonomy: 'ask' }), approve: async () => ({ pending: true, requestId: 'req-1' }), reason: 'on' },
    );
    t.ok('ops: setDocAgent(on=true) も guarded で承認待ち', opGuarded.pending === true, JSON.stringify({ opGuarded }));

    const osHome = path.join(tmp, 'os-home');
    await fs.mkdir(path.join(osHome, '.claude'), { recursive: true });
    await fs.writeFile(path.join(osHome, '.claude', 'CLAUDE.md'), 'NEVER_SCAN_OS_HOME\n');
    // まとまりの 1 回の書き込み（レビュー S3）に使う 20 個の Skills
    for (let i = 0; i < 20; i++) {
      const n = `bulk-${String(i).padStart(2, '0')}`;
      await write(path.join(home, '.claude', 'skills', n, 'SKILL.md'), `---\nname: ${n}\ndescription: bulk ${i}\n---\nBULK_${i}`);
    }
    host = await startServer({ dataDir, env: {
      PLEIAD_BACKENDS: 'fake,devin',
      PLEIAD_DEVIN_BIN: `node "${path.join(ROOT, 'tests/lib/fake-devin.mjs')}"`,
      HOME: osHome,
      USERPROFILE: osHome,
      PLEIAD_SCAN_HOME: home,
      // OpenCode の置き場は XDG_CONFIG_HOME が先に効く（core/context-scan.mjs）。CI の runner はこれを持つので、試験の home の下へ向ける
      XDG_CONFIG_HOME: path.join(home, '.config'),
    } });
    client = await open(host);

    const initM = await client.cmd('docMatrix', { kind: 'instruction', place: 'default' });
    t.ok('WS docMatrix(default): untouched で summaryRow(__workspace__) とユーザー行を返す',
      initM.touched === false && initM.summaryRow.key === WORKSPACE_SUMMARY_KEY
      && initM.rows.some((r) => r.scope === 'user' && r.name === 'CLAUDE.md'));
    t.ok('WS docMatrix は、列と読み込み元のエージェントの表示名も渡す（画面が内部の id を出さないため）',
      initM.agents.every((id) => initM.labels?.[id] && initM.labels[id] !== id), initM.labels);

    // ユーザーの CLAUDE.md を Codex へ広げる
    const userRow = initM.rows.find((r) => r.scope === 'user' && r.name === 'CLAUDE.md');
    await client.cmd('setDocAgent', { kind: 'instruction', key: userRow.key, agent: 'codex', on: true, place: 'default' });
    const afterToggle = await client.cmd('docMatrix', { kind: 'instruction', place: 'default' });
    t.ok('WS setDocAgent 後は touched=true になり、Codex が spread ON で永続化される',
      afterToggle.touched === true && afterToggle.rows.find((r) => r.key === userRow.key).cells.codex.on === true);

    // まとまりのチップ・確認の後の広げは、20 個の名前を 1 回の操作で書く（レビュー S3: 途中で止まって半端に残らない・1.5 秒以内）
    const skBefore = await client.cmd('docMatrix', { kind: 'skill', place: 'default' });
    const bulkKeys = skBefore.rows.filter((r) => /^bulk-\d+$/.test(r.name)).map((r) => r.key);
    let bulkErr = null;
    try {
      await client.cmd('setDocAgent', { kind: 'skill', key: bulkKeys[0], keys: [...bulkKeys, 'skill:no-such-skill'], agent: 'codex', on: true, place: 'default' });
    } catch (e) { bulkErr = e; }
    const skMid = await client.cmd('docMatrix', { kind: 'skill', place: 'default' });
    const bulkStart = performance.now();
    await client.cmd('setDocAgent', { kind: 'skill', key: bulkKeys[0], keys: bulkKeys, agent: 'codex', on: true, place: 'default' });
    const bulkMs = Math.round(performance.now() - bulkStart);
    const skAfter = await client.cmd('docMatrix', { kind: 'skill', place: 'default' });
    const codexOn = (m) => bulkKeys.filter((k) => m.rows.find((r) => r.key === k)?.cells.codex.on).length;
    t.ok('setDocAgent の keys: 20 個の名前を 1 回で書き（1.5 秒以内）、知らない名前が混ざればどれも書かない',
      bulkKeys.length === 20 && bulkErr && codexOn(skBefore) === 0 && codexOn(skMid) === 0 && codexOn(skAfter) === 20 && bulkMs < 1500,
      JSON.stringify({ n: bulkKeys.length, err: bulkErr?.message, before: codexOn(skBefore), mid: codexOn(skMid), after: codexOn(skAfter), bulkMs }));

    // この PC（全体）の段の ↺: 既定（表が無いときの動き）から変えた行だけ changedHere。place: 'default' の revertDocRows で、その行だけ既定へ戻す
    const hereOf = (m, k) => m.rows.find((r) => r.key === k)?.changedHere === true;
    const unchanged = skAfter.rows.find((r) => !bulkKeys.includes(r.key));
    t.ok('この PC の段の changedHere: 変えた行だけ（触る前はどの行も無い・変えていない行には無い）',
      bulkKeys.every((k) => !hereOf(skBefore, k)) && bulkKeys.every((k) => hereOf(skAfter, k)) && (!unchanged || !hereOf(skAfter, unchanged.key)) && skAfter.changes === 0,
      JSON.stringify({ before: bulkKeys.filter((k) => hereOf(skBefore, k)).length, after: bulkKeys.filter((k) => hereOf(skAfter, k)).length, unchanged: unchanged?.key, changes: skAfter.changes }));
    await client.cmd('revertDocRows', { kind: 'skill', keys: [bulkKeys[0]], place: 'default' });
    const skReverted = await client.cmd('docMatrix', { kind: 'skill', place: 'default' });
    t.ok('この PC の段の revertDocRows: 選んだ行だけ既定（Codex に渡さない）へ戻り、ほかの変えた行は残る',
      !hereOf(skReverted, bulkKeys[0]) && skReverted.rows.find((r) => r.key === bulkKeys[0]).cells.codex.on === false
      && bulkKeys.slice(1).every((k) => hereOf(skReverted, k)) && codexOn(skReverted) === 19,
      JSON.stringify({ here0: hereOf(skReverted, bulkKeys[0]), on: codexOn(skReverted) }));

    // agent handler 側（ページネーション・maskTree・maxChars）も ops 経由で検査
    const opDocM = await registry.invoke(
      { by: 'agent', via: 'mcp', sessionId: 's1' },
      'context.docMatrix',
      { kind: 'instruction', place: repo, limit: 1, maxChars: 120 },
      { context: { docMatrix: (a) => client.cmd('docMatrix', a) } },
    );
    t.ok('AI 向け context.docMatrix handler は limit=1 でページ分割し total・next を返す',
      opDocM.ok && opDocM.result.rows.length === 1 && opDocM.result.total >= 2 && Boolean(opDocM.result.next));

    // setDocRow で場所のまとめ切り替え + setContextSettings({ remove: true }) で同期削除。
    // AGENTS.md は Devin・Grok が自分で読む（鍵つきでオン）。行のスイッチは、鍵の無いオンだけをまとめてオフにし、鍵つきのオンは残す
    // （押したのに変わらない、を作らず、全部止められない行でも変えられる分は止められる）。
    // その場所だけの設定を、GEMINI.md（鍵つきのオンが無い行）と AGENTS.md（鍵つきのオンが残る行）で確かめる
    await write(path.join(repo, 'GEMINI.md'), 'REPO_GEMINI_INST');
    const wsM = await client.cmd('docMatrix', { kind: 'instruction', cwd: repo, place: repo });
    const agentsKey = docItemKey(wsM.rows.find((r) => r.name === 'AGENTS.md'));
    await client.cmd('setDocRow', { kind: 'instruction', key: agentsKey, on: false, place: repo, cwd: repo });
    const agentsOffM = await client.cmd('docMatrix', { kind: 'instruction', cwd: repo, place: repo });
    const agentsOff = agentsOffM.rows.find((r) => r.name === 'AGENTS.md');
    const agentsWas = wsM.rows.find((r) => r.name === 'AGENTS.md');
    const lockedCellsOf = (row) => JSON.stringify(Object.fromEntries(Object.entries(row.cells).filter(([, c]) => c.locked)));
    t.ok('WS setDocRow(place): 鍵つきでオンの残る AGENTS.md も、鍵の無いマスだけ全部 off になり、鍵つきのマスは変わらず「一部」＋鍵の形になる',
      agentsWas.rowLocked === false && agentsWas.rowChangeableOn === true && agentsWas.rowFixed === true
      && Object.values(agentsOff.cells).every((c) => c.locked || !c.on)
      && lockedCellsOf(agentsOff) === lockedCellsOf(agentsWas)
      && agentsOff.rowSwitchOn === true && agentsOff.rowMixed === true && agentsOff.rowChangeableOn === false && agentsOff.rowFixed === true
      && agentsOff.rowRestore === 'was' && agentsOff.rowNextOn === true && agentsOff.rowLocked === false,
      JSON.stringify({ was: agentsWas.cells, off: agentsOff.cells, flags: [agentsOff.rowRestore, agentsOff.rowNextOn, agentsOff.rowLocked] }));
    await client.cmd('setDocRow', { kind: 'instruction', key: agentsKey, on: true, place: repo, cwd: repo });
    const agentsBackM = await client.cmd('docMatrix', { kind: 'instruction', cwd: repo, place: repo });
    t.ok('WS setDocRow(place): AGENTS.md をもう一度押すと外す前のマスに戻る（鍵つきのマスは触らない）',
      JSON.stringify(agentsBackM.rows.find((r) => r.name === 'AGENTS.md').cells) === JSON.stringify(agentsWas.cells),
      JSON.stringify(agentsBackM.rows.find((r) => r.name === 'AGENTS.md').cells));
    await client.cmd('setDocRow', { kind: 'instruction', key: docItemKey(wsM.rows.find((r) => r.name === 'GEMINI.md')), on: false, place: repo, cwd: repo });
    const afterPlaceEdit = await client.cmd('docMatrix', { kind: 'instruction', cwd: repo, place: repo });
    const geminiAfter = afterPlaceEdit.rows.find((r) => r.name === 'GEMINI.md');
    const agentsAfter = afterPlaceEdit.rows.find((r) => r.name === 'AGENTS.md');
    t.ok('WS setDocRow(place): 鍵の無い行（GEMINI.md）は鍵の無いマスが全部 off になる（Copilot の鍵つきでオンのマスは残る）',
      Object.values(geminiAfter.cells).every((c) => c.locked || !c.on)
      && geminiAfter.cells.copilot?.locked && geminiAfter.cells.copilot?.on
      && geminiAfter.rowSwitchOn === true && geminiAfter.rowMixed === true && geminiAfter.rowFixed === true,
      JSON.stringify({ gemini: geminiAfter.cells }));

    // 右パネルの「この場所で外しています / 全体の設定で外しています」は行ごとの inheritedOn で決める（レビュー S8）。
    // この場所だけで外した行は、場所の設定を除けばオン（inheritedOn=true）。全体でも外すと、場所の設定を除いてもオフ（false）。
    // 外していない行（AGENTS.md）はそのままオン
    t.ok('docMatrix(place) の inheritedOn: この場所だけで外した行は true、外していない行は true',
      geminiAfter.inheritedOn === true && agentsAfter.inheritedOn === true,
      JSON.stringify({ gemini: geminiAfter.inheritedOn, agents: agentsAfter.inheritedOn }));
    // 全体の設定（place: 'default'）に出るのはユーザーの段の物だけ。どのエージェントも鍵をかけない OpenCode の全体の指示（~/.config/opencode/AGENTS.md）で試す
    const userOc = path.join(home, '.config', 'opencode', 'AGENTS.md');
    await write(userOc, 'USER_OPENCODE_INST');
    const userOcKey = docItemKey({ kind: 'instruction', path: userOc });
    const findUserOc = (m) => m.rows.find((r) => docItemKey(r) === userOcKey);
    await client.cmd('setDocRow', { kind: 'instruction', key: userOcKey, on: false, place: 'default', cwd: repo });
    const ugOff = findUserOc(await client.cmd('docMatrix', { kind: 'instruction', cwd: repo, place: repo }));
    t.ok('docMatrix(place) の inheritedOn: 全体の設定で外した行は false（「全体の設定で外しています」）',
      ugOff?.rowSwitchOn === false && ugOff?.inheritedOn === false,
      JSON.stringify({ on: ugOff?.rowSwitchOn, inheritedOn: ugOff?.inheritedOn }));
    await client.cmd('setDocRow', { kind: 'instruction', key: userOcKey, on: true, place: 'default', cwd: repo });
    const ugBack = findUserOc(await client.cmd('docMatrix', { kind: 'instruction', cwd: repo, place: repo }));
    const geminiStill = (await client.cmd('docMatrix', { kind: 'instruction', cwd: repo, place: repo })).rows.find((r) => r.name === 'GEMINI.md' && docItemKey(r) !== userOcKey);
    const geminiStillUnlockedOff = Object.values(geminiStill?.cells ?? {}).every((c) => c.locked || !c.on);
    t.ok('全体の設定を戻すとその行はオン、この場所だけで外した行は外したまま inheritedOn=true（ほかの行の注記は変わらない）',
      ugBack?.rowSwitchOn === true && ugBack?.inheritedOn === true && geminiStillUnlockedOff && geminiStill?.inheritedOn === true,
      JSON.stringify({ ugBack: [ugBack?.rowSwitchOn, ugBack?.inheritedOn], gemini: [geminiStill?.rowSwitchOn, geminiStill?.inheritedOn, geminiStillUnlockedOff] }));

    // prepareTurn の resolveRuntime も HOME/USERPROFILE ではなく PLEIAD_SCAN_HOME(SCAN_OPTIONS) で解決する
    // Devin は自分で取り込む物を止めないので、Devin が読まないユーザーの Codex の指示を Devin へ広げて、Pleiad が渡す物を作る
    await write(path.join(home, '.codex', 'AGENTS.md'), 'USER_CODEX_INST');
    const keyUserCodex = docItemKey({ kind: 'instruction', path: path.join(home, '.codex', 'AGENTS.md') });
    await client.cmd('setDocAgent', { kind: 'instruction', key: keyUserCodex, agent: 'devin', on: true, place: repo, cwd: repo });
    const sScanHome = await client.cmd('newSession', { cwd: repo, backend: 'devin' });
    await client.runTurn({ ...sScanHome, prompt: 'echo:scan-home', model: 'swe-2-high' }, { ms: 60_000 });
    const scanHomeRec = await client.cmd('sessionContext', sScanHome);
    const recPaths = (scanHomeRec?.report?.entries ?? []).map((e) => String(e.path ?? '').toLowerCase());
    t.ok('WS ターン実行時も os.homedir() ではなく PLEIAD_SCAN_HOME から指示を読む',
      recPaths.some((p) => p.startsWith(home.toLowerCase())) && !recPaths.some((p) => p.includes('os-home')),
      JSON.stringify(recPaths));

    // 表を触った場所の旧い設定（レビュー S1）: 何も変わらない変更は理由と代わりの操作を言って断り、効く変更（表より深い場所の上書き）は通す
    const legacyView = await client.cmd('contextSettings', { cwd: repo });
    const instValue = structuredClone(legacyView.places.find((p) => p.current).kinds.instruction.value);
    const scansBefore = await fs.readFile(path.join(dataDir, 'context-scans.json'), 'utf8').catch(() => null);
    let legacyErr = null;
    try {
      await client.cmd('setContextSettings', { place: repo, cwd: repo, kind: 'instruction',
        value: { ...instValue, user: { ...(instValue.user ?? { sources: ['common', 'claude', 'codex'] }), excludePaths: ['no-such-instruction-file.md'] } } });
    } catch (e) { legacyErr = e; }
    const scansAfter = await fs.readFile(path.join(dataDir, 'context-scans.json'), 'utf8').catch(() => null);
    const subDir = path.join(repo, 'legacy-sub');
    await fs.mkdir(subDir, { recursive: true });
    let deeperErr = null;
    try { await client.cmd('setContextSettings', { place: subDir, cwd: subDir, kind: 'instruction', value: { ...instValue, owner: instValue.owner === 'ply' ? 'native' : 'ply' } }); }
    catch (e) { deeperErr = e; }
    const subMatrix = await client.cmd('docMatrix', { kind: 'instruction', cwd: subDir, place: subDir });
    await client.cmd('setContextSettings', { place: subDir, remove: true });
    t.ok('表を触った場所: 効かない旧い設定の変更は INVALID で断り（表で決めていること・やめ方を言う。画面の人には操作名を出さない）、保存しない。表より深い場所の旧い上書きは効くので通す',
      legacyErr?.code === 'INVALID' && /表で決めています/.test(String(legacyErr?.message ?? ''))
      && /全体の設定に戻す/.test(String(legacyErr?.message ?? '')) && !/context\.set|value: null/.test(String(legacyErr?.message ?? ''))
      && scansAfter === scansBefore && !deeperErr && subMatrix.touched === false,
      JSON.stringify({ legacy: legacyErr?.message, code: legacyErr?.code, same: scansAfter === scansBefore, deeper: deeperErr?.message, subTouched: subMatrix.touched }));

    // 同じ断りを AI の会話（pleiad_control。人の画面以外）から受けたときは、代わりの操作名を足す（2 回目のレビュー S1）
    const agentTurn = await client.runTurn({ prompt: 'control-info', sessionId: null, cwd: repo, backend: 'fake', mode: 'bypass' }, { ms: 30_000 });
    const agentInfo = JSON.parse((await client.cmd('loadSession', { sessionId: agentTurn.sessionId })).messages.at(-1).text);
    const agentRes = await fetch(`${agentInfo.envUrl}/api/ops/context.setSettings`, { method: 'POST',
      headers: { authorization: `Bearer ${agentInfo.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ place: repo, cwd: repo, kind: 'instruction',
        value: { ...instValue, user: { ...(instValue.user ?? { sources: ['common', 'claude', 'codex'] }), excludePaths: ['no-such-instruction-file.md'] } } }) });
    const agentBody = await agentRes.json().catch(() => null);
    const scansAfterAgent = await fs.readFile(path.join(dataDir, 'context-scans.json'), 'utf8').catch(() => null);
    t.ok('AI の会話から同じ旧い設定を変えると、同じ断りに代わりの操作名（context.setDocAgent・value: null）が付き、保存しない',
      agentBody?.ok === false && agentBody.code === 'INVALID' && /表で決めています/.test(String(agentBody.error ?? ''))
      && /context\.setDocAgent/.test(String(agentBody.error ?? '')) && /value: null/.test(String(agentBody.error ?? ''))
      && scansAfterAgent === scansBefore,
      JSON.stringify({ status: agentRes.status, body: agentBody, same: scansAfterAgent === scansBefore }));

    // 場所の設定を消すとき、旧い設定（context-scans.json）の保存が失敗したら、表の場所の設定も消さない（2 回目のレビュー: 消す順）。
    // 旧い設定を先に保存し、通ってから表の場所を消す。読めない context-scans.json で保存を失敗させる（どの OS でも同じに落ちる）
    const scansFile = path.join(dataDir, 'context-scans.json');
    const tableFile = path.join(dataDir, 'context-agents.json');
    const repoKey = (cfg) => Object.keys(cfg?.places ?? {}).find((k) => k === pathKey(repo));
    const tableBefore = JSON.parse(await fs.readFile(tableFile, 'utf8'));
    const scansSaved = await fs.readFile(scansFile, 'utf8');
    await fs.writeFile(scansFile, '{ broken', 'utf8');
    let removeErr = null;
    try { await client.cmd('setContextSettings', { place: repo, remove: true }); } catch (e) { removeErr = e; }
    await fs.writeFile(scansFile, scansSaved, 'utf8');
    const tableAfter = JSON.parse(await fs.readFile(tableFile, 'utf8'));
    t.ok('場所の設定を消す: 旧い設定の保存が失敗したら、表の場所の設定も残る（失敗を返す）',
      Boolean(removeErr) && Boolean(repoKey(tableBefore))
      && JSON.stringify(tableAfter.places[repoKey(tableBefore)]) === JSON.stringify(tableBefore.places[repoKey(tableBefore)]),
      JSON.stringify({ err: removeErr?.message, before: Boolean(repoKey(tableBefore)), after: Boolean(repoKey(tableAfter)) }));

    // 未操作と変更ありでゼロ変更バイパスを確認（fake セッションの contextSession で native vs ply）
    const sNative = await client.cmd('newSession', { cwd: repo, backend: 'fake' });
    // fake backend でも、スキル未編集（all native）時は Stage 2 touched(instruction)=true なので instruction だけ active
    // 代わりに codex をオフにした場所と未変更スキルを確認するなら、場所を削除して元に戻すと native に戻る
    await client.cmd('setContextSettings', { place: repo, remove: true });
    const agentsDisk = JSON.parse(await fs.readFile(path.join(dataDir, 'context-agents.json'), 'utf8'));
    t.ok('setContextSettings(remove: true) で context-agents.json の該当 place も同期削除される',
      !Object.hasOwn(agentsDisk.places ?? {}, pathKey(repo)));

    // 読めない context-agents.json（レビュー M6）: 会話を断り、設定のページも読めず、context.repairDocAgents で退避して直すと会話が通る
    const agentsFile = path.join(dataDir, 'context-agents.json');
    await fs.writeFile(agentsFile, '{"version": 9, "defaults": {}, "places": {}}');
    let refused = null;
    try { await client.runTurn({ ...sNative, prompt: 'echo:broken-agents' }, { ms: 60_000 }); } catch (e) { refused = e; }
    let viewErr = null;
    try { await client.cmd('contextSettings', {}); } catch (e) { viewErr = e; }
    t.ok('読めない context-agents.json では会話を断り（ファイル名と直し方を言う）、設定のページは DOC_AGENTS_UNREADABLE を返す',
      /context-agents\.json/.test(String(refused?.message ?? '')) && /context\.repairDocAgents/.test(String(refused?.message ?? ''))
      && viewErr?.code === 'DOC_AGENTS_UNREADABLE',
      JSON.stringify({ refused: refused?.message, view: viewErr?.code }));
    const repairedRes = await client.cmd('repairDocAgents', {});
    const dataFiles = await fs.readdir(dataDir);
    let afterRepairErr = null;
    try { await client.runTurn({ ...sNative, prompt: 'echo:after-repair' }, { ms: 60_000 }); } catch (e) { afterRepairErr = e; }
    t.ok('repairDocAgents は context-agents.broken-<時刻>.json へ移して（中身はそのまま）、会話が通るようにする',
      repairedRes?.repaired === true && /^context-agents\.broken-.+\.json$/.test(repairedRes.backup ?? '')
      && dataFiles.includes(repairedRes.backup) && !dataFiles.includes('context-agents.json')
      && (await fs.readFile(path.join(dataDir, repairedRes.backup), 'utf8')).includes('"version": 9') && !afterRepairErr,
      JSON.stringify({ repairedRes, afterRepair: afterRepairErr?.message }));

    // 既定も含めて消して完全 untouched 状態のセッションを実行
    await fs.rm(path.join(dataDir, 'context-agents.json'), { force: true });
    await client.runTurn({ ...sNative, prompt: 'echo:zero-change' }, { ms: 60_000 });
    const nativeRecord = await client.cmd('sessionContext', sNative);
    t.ok('完全未操作の会話は status=native でゼロ変更バイパスを通る',
      nativeRecord.report?.status === 'native', JSON.stringify(nativeRecord.report));

    // WS setPlyInstructions toggleAgent で Grok をオンにできる
    const ply0 = await client.cmd('plyInstructions', {});
    t.ok('既定の指示はない', ply0.items.length === 0);
    const saved = await client.cmd('setPlyInstructions', { action: 'save', name: 'Grok の切り替え', body: 'テスト用の指示', target: 'all', agents: ['claude'] });
    const targetItem = saved.items.find((i) => i.id.startsWith('u-'));
    const grokWasOn = targetItem.agents.includes('grok');
    const ply1 = await client.cmd('setPlyInstructions', { action: 'toggleAgent', id: targetItem.id, agent: 'grok', on: !grokWasOn });
    t.ok('WS setPlyInstructions(toggleAgent) で Grok を切り替えられる',
      ply1.items.find((i) => i.id === targetItem.id).agents.includes('grok') === !grokWasOn);
  } finally {
    if (connection) await connection.close().catch(() => {});
    if (bridge) await bridge.dispose().catch(() => {});
    if (server) server.close();
    client?.close();
    if (host) await host.stop().catch(() => {});
    await cleanupTestHolder(dataDir).catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true });
  }
}
