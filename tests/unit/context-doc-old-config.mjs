import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { antigravityAgentOwners, antigravitySkipsNativeInstructions } from '../../core/backends/antigravity-context.mjs';
import { claudeContextOptions, codexContextRpc } from '../../core/backends/context-options.mjs';
import { devinTurnConfig } from '../../core/backends/devin-config.mjs';
import { effectiveOpencodeOwners } from '../../core/backends/opencode-context.mjs';
import { createContextAgents } from '../../core/context-agents.mjs';
import { acceptsPleiadContext, attachDocPolicy, followSettings, managed, nativeEquivalentTurn, resolveRuntime } from '../../core/context-runtime.mjs';
import { createContextSettings } from '../../core/context-settings.mjs';

export const name = 'context-doc-old-config';
export const title = '指示・Skills の表: 旧い保存（context-scans.json）が、エージェントごとの起動の設定と渡す指示・Skills に出る';

const skillMd = (n) => `---\nname: ${n}\ndescription: ${n} desc\n---\n${n} body\n`;
const AGENTS = ['claude', 'codex', 'antigravity', 'opencode', 'devin', 'grok'];
const scope = (sources, excludePaths = []) => ({ sources, excludePaths });
const kindOf = (owner, dirExclude = []) => ({ owner, user: scope(['common', 'claude', 'codex']), directory: scope(['common', 'claude', 'codex'], dirExclude) });
const v3 = (instruction, skill) => ({
  version: 3,
  defaults: { roots: { instruction: [], skill: [], mcp: [] }, kinds: { instruction, skill, mcp: kindOf('native') } },
  places: {},
});
const rel = (root, p) => path.relative(root, p).replace(/\\/g, '/');

export default async function (t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-doc-oldcfg-')));
  try {
    const home = path.join(root, 'home'), repo = path.join(root, 'repo'), dataDir = path.join(root, 'data');
    const write = async (p, s) => { await fs.mkdir(path.dirname(p), { recursive: true }); await fs.writeFile(p, s); };
    await fs.mkdir(path.join(repo, '.git'), { recursive: true });
    for (const f of [['home', '.claude', 'CLAUDE.md'], ['home', '.codex', 'AGENTS.md'], ['repo', 'AGENTS.md'], ['repo', 'CLAUDE.md'], ['repo', '.claude', 'rules', 'style.md']]) {
      await write(path.join(root, ...f), `# ${f.join('/')}\n`);
    }
    const skillDirs = {
      'cl-user': [home, '.claude'], 'cx-user': [home, '.codex'], 'ag-user': [home, '.agents'],
      'cl-repo': [repo, '.claude'], 'cx-repo': [repo, '.codex'], 'ag-repo': [repo, '.agents'],
    };
    for (const [n, [base, dot]] of Object.entries(skillDirs)) await write(path.join(base, dot, 'skills', n, 'SKILL.md'), skillMd(n));
    await write(path.join(home, '.claude', 'skills', 'shared', 'SKILL.md'), skillMd('shared'));
    await write(path.join(home, '.agents', 'skills', 'shared', 'SKILL.md'), skillMd('shared'));
    const scanOptions = {
      home, codexHome: path.join(home, '.codex'), claudeHome: path.join(home, '.claude'), opencodeHome: path.join(home, '.config', 'opencode'),
      devinHome: path.join(home, 'AppData', 'Roaming', 'devin'), geminiHome: path.join(home, '.gemini'), grokHome: path.join(home, '.grok'),
    };
    // Codex が自分で読む Skills（.claude/skills は読まない）
    const codexSkills = ['cx-user', 'ag-user', 'cx-repo', 'ag-repo'].map((n) => path.join(skillDirs[n][0], skillDirs[n][1], 'skills', n, 'SKILL.md'))
      .concat(path.join(home, '.agents', 'skills', 'shared', 'SKILL.md'));
    const rpc = { async request(m) { if (m === 'skills/list') return { data: [{ skills: codexSkills.map((p) => ({ path: p })) }] }; return { config: { mcp_servers: {} } }; } };

    /** 1 ターン分の計画（server.mjs と各バックエンドが、ターンの頭で下す判定と同じ順） */
    const plan = async (agent) => {
      const store = createContextSettings(dataDir, home);
      const effective = attachDocPolicy(await store.get(repo), await store.read(), await createContextAgents(dataDir).read());
      const policy = { ...followSettings(null, effective).policy, agent };
      const backend = { id: agent, label: agent, capabilities: { plyContext: 'turn' } };
      let plyContext = managed(policy) && acceptsPleiadContext(backend, policy);
      let rc = plyContext ? await resolveRuntime(policy, { ...scanOptions, plyServers: null, snapshots: path.join(root, 'snap'), locale: 'en', agent }) : null;
      if (nativeEquivalentTurn(policy, rc)) { plyContext = false; rc = null; }
      const out = {};
      if (agent === 'claude') out.claude = claudeContextOptions(rc, {});
      if (agent === 'codex' && rc) out.codex = (await codexContextRpc(rc, repo, rpc)).config;
      if (agent === 'antigravity') out.antigravity = { customAgent: Boolean(rc), inheritCustomizations: antigravityAgentOwners(rc).skill !== 'ply', skipInject: antigravitySkipsNativeInstructions(rc) };
      if (agent === 'devin') out.devin = { turnConfig: devinTurnConfig({ hooksRuntime: null, nativeShellOff: false }) };
      if (agent === 'opencode') {
        const o = effectiveOpencodeOwners(rc);
        out.opencode = rc ? { managedServer: true, instructionOwner: o.instruction, skillOwner: o.skill, noSkill: o.skill === 'ply' } : { managedServer: false };
      }
      return {
        plyContext, out,
        instructions: (rc?.instructions ?? []).map((i) => rel(root, i.realPath)).sort(),
        skills: (rc?.skills ?? []).map((s) => s.name).sort(),
      };
    };
    const save = async (value) => {
      await fs.rm(path.join(dataDir, 'context-agents.json'), { force: true });
      await fs.mkdir(dataDir, { recursive: true });
      if (value) await fs.writeFile(path.join(dataDir, 'context-scans.json'), JSON.stringify(value));
      else await fs.rm(path.join(dataDir, 'context-scans.json'), { force: true });
    };
    const GLOBS = ['**/CLAUDE.md', '**/CLAUDE.local.md', '**/AGENTS.md', '**/.claude/rules/**'];
    const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const sortedPaths = (list) => (list ?? []).map((s) => path.basename(path.dirname(s.path))).sort();

    // ---- 保存が無い: どのエージェントにも Pleiad は指示・Skills を渡さず、起動の設定も触らない
    await save(null);
    const none = Object.fromEntries(await Promise.all(AGENTS.map(async (a) => [a, await plan(a)])));
    t.ok('保存が無いと、全エージェントで Pleiad は指示も Skills も渡さない', AGENTS.every((a) => !none[a].plyContext && !none[a].instructions.length && !none[a].skills.length));
    t.ok('保存が無いと、Claude・Codex・Grok の起動の設定は空で、Antigravity は自分で読み、OpenCode の管理サーバーも立てない',
      eq(none.claude.out.claude, {}) && none.codex.out.codex === undefined
      && eq(none.antigravity.out.antigravity, { customAgent: false, inheritCustomizations: true, skipInject: false })
      && eq(none.opencode.out.opencode, { managedServer: false }) && none.devin.out.devin.turnConfig === null);

    // ---- 指示も Skills も旧「Pleiad がそろえる」
    await save(v3(kindOf('ply'), kindOf('ply')));
    const both = Object.fromEntries(await Promise.all(AGENTS.map(async (a) => [a, await plan(a)])));
    t.ok('両方旧「Pleiad がそろえる」: 全エージェントで Pleiad が渡す', AGENTS.every((a) => both[a].plyContext));
    t.ok('両方旧「Pleiad がそろえる」: 渡す指示は、ホームの Claude・Codex のものと作業場所の AGENTS.md・CLAUDE.md・.claude/rules',
      eq(both.claude.instructions, ['home/.claude/CLAUDE.md', 'home/.codex/AGENTS.md', 'repo/.claude/rules/style.md', 'repo/AGENTS.md', 'repo/CLAUDE.md']));
    t.ok('両方旧「Pleiad がそろえる」: 渡す Skills は 7 つ（同じ名前は 1 つ）',
      eq(both.claude.skills, ['ag-repo', 'ag-user', 'cl-repo', 'cl-user', 'cx-repo', 'cx-user', 'shared']));
    const cl = both.claude.out.claude;
    t.ok('両方旧「Pleiad がそろえる」: Claude は自分の読み込み（CLAUDE.md・AGENTS.md・rules・メモリ・Skill）を止め、指示は systemPrompt の追記で受ける',
      eq(cl.settings?.claudeMdExcludes, GLOBS) && cl.settings?.autoMemoryEnabled === false
      && eq(cl.skills, []) && cl.disallowedTools?.includes('Skill') && cl.extraArgs?.['disable-slash-commands'] === null
      && cl.systemPrompt?.type === 'preset' && cl.systemPrompt.preset === 'claude_code' && cl.systemPrompt.append.includes('repo/CLAUDE.md'.replace(/\//g, path.sep)),
      JSON.stringify({ settings: cl.settings, skills: cl.skills, disallowedTools: cl.disallowedTools, extraArgs: cl.extraArgs }));
    const cx = both.codex.out.codex;
    t.ok('両方旧「Pleiad がそろえる」: Codex は作業場所の指示（project_doc）を読まず、自分で読む Skills 5 つと plugins を止める',
      cx.project_doc_max_bytes === 0 && cx['features.plugins'] === false
      && cx['skills.config'].every((s) => s.enabled === false)
      && eq(sortedPaths(cx['skills.config']), ['ag-repo', 'ag-user', 'cx-repo', 'cx-user', 'shared']),
      JSON.stringify(cx));
    t.ok('両方旧「Pleiad がそろえる」: Antigravity はカスタムエージェントにして自分の読み込みを引き継がず指示の注入も止め、OpenCode は管理サーバーで指示も Skills も Pleiad が持つ',
      eq(both.antigravity.out.antigravity, { customAgent: true, inheritCustomizations: false, skipInject: true })
      && eq(both.opencode.out.opencode, { managedServer: true, instructionOwner: 'ply', skillOwner: 'ply', noSkill: true }));
    t.ok('両方旧「Pleiad がそろえる」: Devin は表で止めず（取り込みの設定なし）、Grok の起動の設定は空',
      both.devin.out.devin.turnConfig === null && !('grok' in both.grok.out));

    // ---- 指示だけ旧「Pleiad がそろえる」で、作業場所の CLAUDE.md を除外
    await save(v3(kindOf('ply', [path.join(repo, 'CLAUDE.md')]), kindOf('native')));
    const excl = Object.fromEntries(await Promise.all(AGENTS.map(async (a) => [a, await plan(a)])));
    t.ok('指示だけ「そろえる」＋CLAUDE.md を除外: 渡す指示から外れ、Skills は渡さない',
      eq(excl.claude.instructions, ['home/.claude/CLAUDE.md', 'home/.codex/AGENTS.md', 'repo/.claude/rules/style.md', 'repo/AGENTS.md']) && AGENTS.every((a) => !excl[a].skills.length));
    t.ok('指示だけ「そろえる」: Claude は指示の読み込みとメモリだけを止め（Skill は止めない）、Codex は project_doc だけ止める',
      eq(excl.claude.out.claude.settings?.claudeMdExcludes, GLOBS) && excl.claude.out.claude.settings?.autoMemoryEnabled === false
      && excl.claude.out.claude.skills === undefined && !excl.claude.out.claude.disallowedTools?.includes('Skill')
      && eq(excl.codex.out.codex, { project_doc_max_bytes: 0 }));
    t.ok('指示だけ「そろえる」: Antigravity は Skills を引き継いだまま指示の注入を止め、OpenCode は指示だけ Pleiad が持つ',
      eq(excl.antigravity.out.antigravity, { customAgent: true, inheritCustomizations: true, skipInject: true })
      && eq(excl.opencode.out.opencode, { managedServer: true, instructionOwner: 'ply', skillOwner: 'native', noSkill: false }));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}
