import path from 'node:path';
import { CodexRpc } from './codex-rpc.mjs';
import { t } from '../i18n.mjs';
import { pathKey } from '../context-settings.mjs';
import { docStopsNative, normalizeSlashPath } from './context-capabilities.mjs';

// 指示を Pleiad が担当するとき、Claude Code に読ませない指示ファイル。
// AGENTS.md も含める: CLI 2.1.280 は CLAUDE.md と同じく Project の指示として読む（2026-09-23 確認）。
// 読んだかどうかは最初のプロンプトを処理するまで memoryFiles に出ないので、claude.mjs の起動時の確認では見逃す
export const CLAUDE_MD_EXCLUDES = ['**/CLAUDE.md', '**/CLAUDE.local.md', '**/AGENTS.md', '**/.claude/rules/**'];

/**
 * Pleiad の担当の分の query() のオプション。hooks: Hooks を Pleiad がそろえる会話なら、フラグ設定に disableAllHooks を入れて
 * ユーザー・プロジェクト・ローカル・プラグインの hooks を止める（管理者の hooks は止まらない）。登録はコールバックで渡す（claude.mjs）
 * bot: bot の会話。Claude Code の組み込みの自動メモリを切る。「覚えて」は Pleiad の記憶（memory.write）に入れるもので、
 * 組み込みのメモリは本物のホーム（~/.claude/projects/…/memory）へ確認なしに書いてしまう（2026-10-03 の実機の確認）
 */
export function claudeContextOptions(context, { compact = false, hooks = false, bot = false } = {}) {
  const docInst = context?.docs?.instruction;
  const docSkill = context?.docs?.skill;
  const instSuppress = docInst ? (!docInst.untouchedNative ? docInst.suppress : []) : null;
  // 旧い「Pleiad がそろえる」の場所は、触った後も main と同じグロブで止める（表に無い入れ子の CLAUDE.md・CLAUDE.local.md・ほかの rules も）
  const excludeList = docInst?.legacyPly
    ? CLAUDE_MD_EXCLUDES
    : docInst
    ? [...new Set(instSuppress.flatMap((e) => {
        const raw = e.path ? path.resolve(e.path).replace(/\\/g, '/') : '';
        const real = (e.realPath ?? e.path) ? path.resolve(e.realPath ?? e.path).replace(/\\/g, '/') : '';
        return [raw, real, normalizeSlashPath(e.path), normalizeSlashPath(e.realPath ?? e.path)];
      }).filter(Boolean))]
    : (context?.owners.instruction === 'ply' ? CLAUDE_MD_EXCLUDES : []);
  const autoMemOff = docInst ? Boolean(docInst.legacyPly || bot) : (context?.owners.instruction === 'ply' || bot);
  const settings = {
    ...(excludeList.length ? { claudeMdExcludes: excludeList } : {}),
    ...(autoMemOff ? { autoMemoryEnabled: false } : {}),
    ...(hooks ? { disableAllHooks: true } : {}),
  };
  const denied = context?.mcp?.named ? context.mcp.suppress ?? [] : [];
  if (denied.length) settings.deniedMcpServers = denied.map(serverName => ({ serverName }));
  const withSettings = Object.keys(settings).length ? { settings } : {};
  if (!context) return withSettings;
  const { owners } = context;
  let skillOpt = {};
  if (docSkill?.legacyPly) {
    skillOpt = { skills: [], ...(!compact ? { extraArgs: { 'disable-slash-commands': null } } : {}), disallowedTools: ['Skill'] };
  } else if (docSkill) {
    if (!docSkill.untouchedNative && docSkill.suppress.length > 0) {
      if (docSkill.nativeKeep.length > 0) {
        skillOpt = { skills: [...new Set(docSkill.nativeKeep.map((e) => e.name))] };
      } else {
        skillOpt = { skills: [], ...(!compact ? { extraArgs: { 'disable-slash-commands': null } } : {}), disallowedTools: ['Skill'] };
      }
    }
  } else if (owners.skill === 'ply') {
    skillOpt = { skills: [], ...(!compact ? { extraArgs: { 'disable-slash-commands': null } } : {}), disallowedTools: ['Skill'] };
  }
  return {
    ...withSettings,
    ...skillOpt,
    // 名前ごとのモデル（context.mcp.named）では、エージェントの設定は書き換えず、起動のときに名前ごとに止める（deniedMcpServers。
    // 設定ファイル・SDK で渡したもの・claude.ai のコネクター・プラグインの MCP に効く）。2 択の「Pleiad がそろえる」は全部止める（strict）
    ...(owners.mcp === 'ply' && !context.mcp?.named ? { strictMcpConfig: true } : {}),
    ...(context.prompt ? { systemPrompt: { type: 'preset', preset: 'claude_code', append: context.prompt } } : {}),
  };
}

export function claudeQueryExtraArgs(contextOptions) {
  return { 'replay-user-messages': null, ...contextOptions.extraArgs };
}

/**
 * MCP を Pleiad が担当する Claude の会話で、止められなかったネイティブ MCP の名前。
 * Pleiad 自身が渡したもの（host・ply_agents・ply_context など mcpServers に入れた名前）はネイティブではない。
 * 固定の名前の一覧で許すと、Pleiad が渡す MCP を足したとき（beta.15 の ply_agents）に必ず止まる
 */
export function unexpectedNativeMcp(status, passed) {
  const own = new Set(['ply', ...passed]);
  return (status ?? []).map(s => s.name).filter(name => !own.has(name));
}
export async function codexContextRpc(context, cwd, nativeRpc, { acquire = null } = {}) {
  const config = {};
  const docInst = context.docs?.instruction;
  const docSkill = context.docs?.skill;
  const stopInst = docInst ? docStopsNative(docInst) : context.owners.instruction === 'ply';
  if (stopInst) config.project_doc_max_bytes = 0;
  if (docSkill && !docSkill.legacyPly) {
    if (!docSkill.untouchedNative && docSkill.suppress.length > 0) {
      const { data } = await nativeRpc.request('skills/list', { cwds: [cwd], forceReload: true });
      if (!Array.isArray(data)) throw new Error(t('backends.context.codexSkills'));
      const suppressed = new Set(docSkill.suppress.flatMap((e) => [pathKey(e.path), pathKey(e.realPath ?? e.path)]));
      config['skills.config'] = data.flatMap(d => d.skills ?? [])
        .filter((s) => suppressed.has(pathKey(s.path)))
        .map(s => ({ path: s.path, enabled: false }));
      if (docSkill.nativeKeep.length === 0) config['features.plugins'] = false;
    }
  } else if (docSkill?.legacyPly || (!docSkill && context.owners.skill === 'ply')) {
    const { data } = await nativeRpc.request('skills/list', { cwds: [cwd], forceReload: true });
    if (!Array.isArray(data)) throw new Error(t('backends.context.codexSkills'));
    config['skills.config'] = data.flatMap(d => d.skills ?? []).map(s => ({ path: s.path, enabled: false }));
    config['features.plugins'] = false;
  }
  if (context.mcp?.named) {
    // 名前ごとのモデル: 設定に在る名前だけ enabled=false にする（在る名前以外は起動に失敗する）
    const wanted = new Set(context.mcp.suppress ?? []);
    if (wanted.size) {
      // codex_apps（組み込みのコネクター）は名前で選べず、止めた MCP と同じサービスへの別経路になりうる。
      // 何かを止めたときだけ features.apps も止める（何も止めない会話では、利用者が自分で使うアプリ連携に触らない）
      config['features.apps'] = false;
      const result = await nativeRpc.request('config/read', { cwd, includeLayers: false });
      if (!result.config) throw new Error(t('backends.context.codexMcp'));
      // -c の点つきのパーサーは、点や引用符を含む名前を扱えない。そういう名前は止められない
      for (const name of Object.keys(result.config.mcp_servers ?? {})) if (wanted.has(name) && /^[A-Za-z0-9_-]+$/.test(name)) config[`mcp_servers.${name}.enabled`] = false;
    }
  } else if (context.owners.mcp === 'ply') {
    const result = await nativeRpc.request('config/read', { cwd, includeLayers: false });
    if (!result.config) throw new Error(t('backends.context.codexMcp'));
    // Replace the map with disabled, credential-free placeholders. Codex's -c
    // dotted-path parser does not support quoted server names containing dots.
    config.mcp_servers = Object.fromEntries(Object.keys(result.config.mcp_servers ?? {}).map(name => [name, { command: process.execPath, enabled: false, required: false }]));
    config['features.plugins'] = false;
    // codex_apps（コネクター用の組み込み MCP）は features.apps が足すもので、config の mcp_servers には出ない。
    // 上の無効化では残るので、Pleiad が担当する会話では features.apps も止める（同じサービスへの経路が二重にならない）
    config['features.apps'] = false;
  }
  return new CodexRpc(config, { acquire });
}
