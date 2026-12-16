// モデルに渡る文と道具の定義を、決まった入力から組み立てる（指示と道具の写しの試験・文の検査・道具の上限の試験が同じ出どころを使う）。
// 渡し方の決まりは本物の部品をそのまま使う: 能力の印（core/backends/agent-marks.mjs）→ gateRunArgs（core/backends/contract.mjs）で
// そのエージェントに渡る配達物だけを残し、文は各部品の関数（agentT など）から作る。エージェントを起動はしない。
// 写していないもの: 各エージェントの runTurn の中での並べ方（COMPOSE_ORDER は代表の並び）、
//   ホストの道具（set_status・set_title・fork。claude.mjs の中で定義）、ユーザーの指示（設定 › 指示）・外部 MCP の道具・実行時の状態（会話の ToDo など）。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentT } from '../../core/i18n.mjs';
import { CAPABILITY_STATES, AGENT_TRAITS } from '../../core/backends/agent-marks.mjs';
import { capabilityValue } from '../../core/backends/capability-marks.mjs';
import { gateRunArgs } from '../../core/backends/contract.mjs';
import { DEFAULT_AGENT_IDS } from '../../core/backends/agents.mjs';
import { contextTools, resolveRuntime } from '../../core/context-runtime.mjs';
import { DEFAULT_SCAN } from '../../core/context-settings.mjs';
import { visualizeInstructions } from '../../core/visualize.mjs';
import { agentInstructions, agentTools } from '../../core/agent-bridge.mjs';
import { browserInstruction } from '../../core/agent-browser.mjs';
import { browserTools, fillSecretTool, profileTools, downloadTools } from '../../core/browser-bridge.mjs';
import { computerInstructions } from '../../core/computer-bridge.mjs';
import { computerPrompt } from '../../core/backends/computer-delivery.mjs';
import { computerTools } from '../../core/computer-use/tools.mjs';
import { registry } from '../../core/ops/index.mjs';
import { controlInstructions, controlTexts } from '../../core/ops/surfaces/control.mjs';
import { mcpTools } from '../../core/ops/surfaces/mcp.mjs';
import { shellTools } from '../../core/shell-bridge.mjs';
import { secretsPrompt } from '../../core/secrets-prompt.mjs';
import { botInstructions, pulseInstructions } from '../../core/bots/sessions.mjs';
import { beatPrompt } from '../../core/brain/inner.mjs';
import { sortPrompt } from '../../core/memory/sort.mjs';
import { nightlyHead } from '../../core/memory/learn.mjs';
import { estimateTokens } from '../../web/token-estimate.mjs';

export const SNAPSHOT_LOCALES = ['ja', 'en'];
/** 写しを取るエージェント（既定の一覧 + Pleiad Plus の接続先） */
export const SNAPSHOT_AGENTS = [...new Set([...DEFAULT_AGENT_IDS, 'pleiad-agent'])];
/** 会話の種類。agent を持つもの（エージェントごとに渡し方が変わる）と、持たないもの（common.txt） */
export const AGENT_KINDS = ['normal', 'child', 'bot', 'routine'];
export const COMMON_KINDS = ['heartbeat', 'nightly', 'title', 'memoryReview'];
export const ALL_KINDS = [...AGENT_KINDS, ...COMMON_KINDS];
/** 部品の代表の並び（エージェントごとの並びの細部は各 runTurn が決める。ここでは「何が渡るか」を見る） */
export const COMPOSE_ORDER = ['context', 'visualize', 'agents', 'agents.delivery', 'browser', 'computer', 'control', 'control.delivery', 'secrets', 'shell', 'bot', 'bot.routine', 'routine.payloadNote', 'routine.dryRunNote'];
/** 道具を渡す MCP サーバー（Pleiad が提供するもの） */
export const TOOL_SERVERS = ['pleiad_context', 'pleiad_agents', 'pleiad_browser', 'pleiad_computer', 'pleiad_control', 'pleiad_shell'];

const SAMPLE_BOT = { name: 'Aoi', icon: '🌸', persona: '(persona)' };
const SAMPLE_ORIGIN = 'http://127.0.0.1:7420';
const SAMPLE_PROFILES = [{ name: 'Profile A', dir: 'Default', note: 'note A' }, { name: 'Profile B', dir: 'Profile 1', note: '' }];
const SAMPLE_SECRETS = {
  entries: [{ name: 'SAMPLE_TOKEN', kind: 'secret', note: 'sample note' }, { name: 'SAMPLE_VAR', kind: 'variable' }],
  logins: [{ id: 'sec-sample', label: 'Sample site', username: 'user', sites: ['example.com'], note: '' }],
};

const hasText = (v) => typeof v === 'string' && v.length > 0;
/** 一時フォルダーの絶対パスを <cwd> に置き換える（OS・実行ごとに変わる部分を写しに入れない） */
function normalizer(cwd) {
  const forms = [...new Set([cwd, cwd.replaceAll('\\', '/')])];
  return (text) => {
    let out = String(text);
    for (const form of forms) out = out.replaceAll(form, '<cwd>');
    // Skill の id は作業場所の絶対パスから決まり、実行ごとに変わる。印に置き換える
    return out.replace(/<cwd>[^\s)）,、]*/g, (m) => m.replaceAll('\\', '/')).replace(/\bid: [0-9a-f]{24}\b/g, 'id: <skill-id>');
  };
}

/** 固定の入力（作業場所の AGENTS.md と Skill 1 つ）から、pleiad_context の文と道具を言語ごとに作る */
async function contextFor(locales) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-instruction-snapshot-'));
  try {
    const cwd = path.join(tmp, 'repo');
    await fs.mkdir(path.join(cwd, '.git'), { recursive: true });
    await fs.writeFile(path.join(cwd, 'AGENTS.md'), 'SAMPLE_AGENTS_MD');
    await fs.mkdir(path.join(cwd, '.agents/skills/demo'), { recursive: true });
    await fs.writeFile(path.join(cwd, '.agents/skills/demo/SKILL.md'), '---\nname: demo\ndescription: demo skill\n---\nDEMO_BODY');
    const policy = { version: 1, cwd, owners: { instruction: 'ply', skill: 'ply', mcp: 'native' }, user: { ...DEFAULT_SCAN, sources: [] }, directory: { ...DEFAULT_SCAN, sources: ['common'] } };
    const real = await fs.realpath(cwd).catch(() => cwd);
    const norm = (text) => normalizer(real)(normalizer(cwd)(text));
    const out = {};
    for (const locale of locales) {
      const helpers = contextTools(await resolveRuntime(policy, { locale }));
      out[locale] = { prompt: norm(helpers.prompt), tools: helpers.tools.map((t) => ({ name: t.name, description: norm(t.description), inputSchema: t.inputSchema })) };
    }
    return out;
  } finally { await fs.rm(tmp, { recursive: true, force: true }).catch(() => {}); }
}

/** 1 エージェント・1 言語に渡る部品（id・text）と道具。child は委譲の子（visualize と control の指示を渡さない） */
function deliverablesOf(agent, locale, ctx, { child = false } = {}) {
  const states = CAPABILITY_STATES[agent] ?? {};
  const delivery = capabilityValue(states.computerUse) || { images: 'inline', waitSliceMs: null };
  const brief = agent === 'antigravity';
  const hasBrowser = Boolean(capabilityValue(states.browser));
  const agentTool = agentTools(locale, [], [...DEFAULT_AGENT_IDS], undefined, true, false, false);
  const delegate = agentTool.find((t) => t.name === 'pleiad_delegate');
  const raw = {
    contextRuntime: { prompt: ctx.prompt },
    visualizeInstructions: child ? null : visualizeInstructions(locale),
    agentRuntime: { instructions: agentInstructions(locale, [...DEFAULT_AGENT_IDS]), delegateGuide: brief ? delegate.description : null },
    browserEnv: {}, browserRuntime: {}, browserInstructions: browserInstruction({}, locale, agentT, SAMPLE_PROFILES),
    computerRuntime: { instructions: computerInstructions(locale, delivery, 'win32') },
    controlRuntime: { instructions: child ? null : controlInstructions(locale) },
    secretsRuntime: { instructions: secretsPrompt({ ...SAMPLE_SECRETS, browser: hasBrowser, envFile: Boolean(AGENT_TRAITS[agent]?.secretsViaEnvFile), agentT, locale }) },
    shellRuntime: { instructions: capabilityValue(states.nativeShellOff) ? agentT(locale, 'shell.instructions') : null },
  };
  gateRunArgs(raw, states, { strict: false, log: () => {} });
  const parts = [];
  // Visualize の Markdown はチェックアウト時の改行を含む。トークンを数える前に LF にそろえる。
  const add = (id, text) => { if (hasText(text)) parts.push({ id, text: norm(text) }); };
  add('context', raw.contextRuntime?.prompt);
  add('visualize', raw.visualizeInstructions);
  add('agents', raw.agentRuntime?.instructions);
  if (raw.agentRuntime) {
    // Antigravity は中継の口で短い説明を渡し、使い方の全文を発言の前に足す（core/backends/antigravity.mjs）
    add('agents.delivery', brief ? [agentT(locale, 'antigravity.delegationDelivery'), agentT(locale, 'antigravity.delegateGuide', { guide: raw.agentRuntime.delegateGuide })].join('\n\n') : null);
  }
  add('browser', raw.browserInstructions);
  add('computer', raw.computerRuntime ? computerPrompt({ instructions: raw.computerRuntime.instructions }, { locale, agent }) : null);
  add('control', raw.controlRuntime?.instructions);
  add('control.delivery', raw.controlRuntime?.instructions && agent === 'antigravity' ? agentT(locale, 'antigravity.controlDelivery') : null);
  add('secrets', raw.secretsRuntime?.instructions);
  add('shell', raw.shellRuntime?.instructions);

  const tools = [];
  const addTools = (server, list) => { for (const t of list) tools.push({ server, name: t.name, description: t.description, inputSchema: t.inputSchema }); };
  if (raw.contextRuntime) addTools('pleiad_context', ctx.tools);
  if (raw.agentRuntime) addTools('pleiad_agents', agentTools(locale, [], [...DEFAULT_AGENT_IDS], undefined, true, false, brief));
  if (raw.browserRuntime) addTools('pleiad_browser', [...browserTools(locale), fillSecretTool(locale), ...profileTools(locale), ...downloadTools(locale)]);
  if (raw.computerRuntime) addTools('pleiad_computer', computerTools(locale, 'win32'));
  if (raw.controlRuntime) addTools('pleiad_control', mcpTools({ catalog: registry.describe({ by: 'agent', via: 'mcp' }, locale), texts: controlTexts(locale) }));
  if (raw.shellRuntime) addTools('pleiad_shell', shellTools(locale));
  return { parts, tools };
}

/** 種類ごとの部品の並び（そのエージェントの normal の部品に、種類が足す・外す部品を合わせる） */
function kindParts(kind, locale, normal, child) {
  const order = (list) => [...list].sort((a, b) => COMPOSE_ORDER.indexOf(a.id) - COMPOSE_ORDER.indexOf(b.id));
  const bot = (session, id = 'bot') => ({ id, text: botInstructions(SAMPLE_BOT, locale, { session, origin: SAMPLE_ORIGIN }) });
  if (kind === 'normal') return order(normal.parts);
  if (kind === 'child') return order(child.parts);
  if (kind === 'bot') return order([...normal.parts, bot({ kind: 'thread', threadId: 't1', channelId: 'c1' })]);
  // ルーティン: スレッドの無い bot の会話（予約・投稿へのリンクの案内が無い）。届くデータの注意と、試しの実行の注意
  return order([...normal.parts, bot({ kind: 'routine' }, 'bot.routine'),
    { id: 'routine.payloadNote', text: agentT(locale, 'routine.payloadNote') }, { id: 'routine.dryRunNote', text: agentT(locale, 'routine.dryRunNote') }]);
}

/** エージェントに依らない種類（心拍・夜の整理・題の生成・記憶の見直し）の文 */
function commonParts(locale) {
  // 時計は実行する PC の時刻帯で表示が変わるので、写しには固定の印にする
  const beat = beatPrompt({ bot: SAMPLE_BOT, locale, now: Date.UTC(2026, 0, 5, 3, 0) }).replace(/^Now: .*$/m, 'Now: <clock>');
  return {
    heartbeat: [{ id: 'pulse', text: pulseInstructions(SAMPLE_BOT, locale) }, { id: 'beat', text: beat }],
    nightly: [{ id: 'nightly', text: nightlyHead(3) }],
    title: ['claude', 'codex', 'internal'].map((id) => ({ id: `title.${id}`, text: agentT(locale, `title.${id}`) })),
    memoryReview: [{ id: 'memory-review', text: sortPrompt([], '2026-01-05') }],
    // macOS のコンピューター操作は文が別（実行する PC の OS で決まる）
    computerMac: [{ id: 'computer.mac', text: computerInstructions(locale, { images: 'inline', waitSliceMs: null }, 'darwin') }],
  };
}

const tokensOf = (parts) => parts.reduce((sum, p) => sum + estimateTokens(p.text), 0);
/** 道具の定義の大きさ（説明 + 入力の定義）。外部 MCP の宣言の大きさと同じ数え方（core/context-mcp-tools.mjs toolDeclarationBytes） */
export const toolBytes = (tool) => Buffer.byteLength(tool.description ?? '') + Buffer.byteLength(JSON.stringify(tool.inputSchema ?? {}));
export const toolTokens = (tool) => estimateTokens(tool.description) + estimateTokens(JSON.stringify(tool.inputSchema ?? {}));

/**
 * 全部の写しの元データ。
 * { [locale]: { agents: { [agent]: { kinds: { [kind]: parts }, tools }}, common: { [kind]: parts, computerMac }}}
 */
export async function collect() {
  const hadTz = Object.hasOwn(process.env, 'TZ'), prevTz = process.env.TZ;
  process.env.TZ = 'UTC';
  try {
    const ctx = await contextFor(SNAPSHOT_LOCALES);
    const data = {};
    for (const locale of SNAPSHOT_LOCALES) {
      const agents = {};
      for (const agent of SNAPSHOT_AGENTS) {
        const normal = deliverablesOf(agent, locale, ctx[locale]);
        const child = deliverablesOf(agent, locale, ctx[locale], { child: true });
        agents[agent] = { kinds: Object.fromEntries(AGENT_KINDS.map((kind) => [kind, kindParts(kind, locale, normal, child)])), tools: normal.tools };
      }
      data[locale] = { agents, common: commonParts(locale) };
    }
    return data;
  } finally {
    if (hadTz) process.env.TZ = prevTz; else delete process.env.TZ;
  }
}

/** 種類ごとの指示の大きさ（トークンの見積もり）の最大値と、道具の定義の大きさの最大値。上限の表（tests/instruction-limits.json）と同じ形 */
export function measure(data) {
  const instruction = Object.fromEntries(ALL_KINDS.map((kind) => [kind, {}]));
  const tools = {};
  for (const locale of SNAPSHOT_LOCALES) {
    for (const kind of AGENT_KINDS) instruction[kind][locale] = Math.max(...SNAPSHOT_AGENTS.map((a) => tokensOf(data[locale].agents[a].kinds[kind])));
    for (const kind of COMMON_KINDS) instruction[kind][locale] = tokensOf(data[locale].common[kind]);
    tools[locale] = Math.max(...SNAPSHOT_AGENTS.map((a) => data[locale].agents[a].tools.reduce((sum, t) => sum + toolTokens(t), 0)));
  }
  // 道具 1 つの定義の大きさ（バイト）の最大値と、サーバーごとの道具の数の最大値（全エージェント・全言語）
  const toolBytesMax = {}, toolCount = {};
  for (const locale of SNAPSHOT_LOCALES) {
    toolBytesMax[locale] = 0;
    for (const agent of SNAPSHOT_AGENTS) {
      const list = data[locale].agents[agent].tools;
      for (const t of list) toolBytesMax[locale] = Math.max(toolBytesMax[locale], toolBytes(t));
      for (const server of TOOL_SERVERS) toolCount[server] = Math.max(toolCount[server] ?? 0, list.filter((t) => t.server === server).length);
    }
  }
  return { instruction, tools, toolBytes: toolBytesMax, toolCount };
}

const fence = (text) => {
  const ticks = '`'.repeat(Math.max(3, ...[...String(text).matchAll(/`+/g)].map((m) => m[0].length + 1)));
  return `${ticks}text\n${text}\n${ticks}`;
};
const toolBlock = (t, headingLevel = '####') => `${headingLevel} ${t.server} / ${t.name}\n\n${fence(t.description)}\n\n入力の定義: \`${JSON.stringify(t.inputSchema)}\`\n`;
const HEADER = (rest) => `<!-- 自動生成。直接直さない。作り直す: node tests/instruction-snapshot.mjs --update（${rest}） -->\n`;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** 部品・道具ごとに、渡る 2 つ以上のエージェントで同じ文か（同じなら共通。写しの shared と、文の検査の「共通の文」で同じ分け方を使う） */
export function sharedOf(agents) {
  // 部品ごとに、渡る全エージェントで同じ文か
  const partIds = [...new Set(SNAPSHOT_AGENTS.flatMap((a) => AGENT_KINDS.flatMap((k) => agents[a].kinds[k].map((p) => p.id))))];
  const sharedPart = {};
  for (const id of partIds) {
    // エージェントごとに 1 つ（同じエージェントの種類違いで数えない）。2 つ以上のエージェントに同じ文で渡るものが共通
    const variants = SNAPSHOT_AGENTS.map((a) => AGENT_KINDS.map((k) => agents[a].kinds[k].find((p) => p.id === id)?.text).find((x) => x !== undefined)).filter((x) => x !== undefined);
    if (variants.length >= 2 && variants.every((x) => x === variants[0])) sharedPart[id] = variants[0];
  }
  const toolKey = (t) => `${t.server}/${t.name}`;
  const toolKeys = [...new Set(SNAPSHOT_AGENTS.flatMap((a) => agents[a].tools.map(toolKey)))];
  const sharedTool = {};
  for (const key of toolKeys) {
    const variants = SNAPSHOT_AGENTS.map((a) => agents[a].tools.find((t) => toolKey(t) === key)).filter(Boolean);
    if (variants.length >= 2 && variants.every((t) => same(t, variants[0]))) sharedTool[key] = variants[0];
  }
  return { partIds, sharedPart, toolKey, toolKeys, sharedTool };
}

const schemaTexts = (schema) => {
  const out = [];
  const walk = (node) => {
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (!node || typeof node !== 'object') return;
    for (const [key, value] of Object.entries(node)) {
      if (key === 'description' && typeof value === 'string') out.push(value); else walk(value);
    }
  };
  walk(schema);
  return out;
};

/**
 * 文の検査に渡す単位（重複なし）。{ locale, scope, id, text, shared }[]
 * scope: shared（2 つ以上のエージェントに同じ文で渡る部品・道具）・<エージェント>（そのエージェントだけの文）・common（エージェントに依らない種類）
 * shared: 全エージェントに同じ文で届く文か（見直しの儀式の規則はここにだけ当てる）。common は全エージェントに同じ文で使われるので shared とする
 */
export function textUnits(data) {
  const units = [];
  for (const locale of SNAPSHOT_LOCALES) {
    const { agents, common } = data[locale];
    const { partIds, sharedPart, toolKey, toolKeys, sharedTool } = sharedOf(agents);
    for (const id of partIds) if (sharedPart[id] !== undefined) units.push({ locale, scope: 'shared', id, text: sharedPart[id], shared: true });
    for (const key of toolKeys) if (sharedTool[key]) units.push({ locale, scope: 'shared', id: `tool:${key}`, text: [sharedTool[key].description, ...schemaTexts(sharedTool[key].inputSchema)].join('\n'), shared: true });
    for (const agent of SNAPSHOT_AGENTS) {
      const own = new Map();
      for (const kind of AGENT_KINDS) for (const p of agents[agent].kinds[kind]) if (sharedPart[p.id] === undefined && !own.has(p.id)) own.set(p.id, p.text);
      for (const [id, text] of own) units.push({ locale, scope: agent, id, text, shared: false });
      for (const t of agents[agent].tools) if (!sharedTool[toolKey(t)]) units.push({ locale, scope: agent, id: `tool:${toolKey(t)}`, text: [t.description, ...schemaTexts(t.inputSchema)].join('\n'), shared: false });
    }
    for (const kind of COMMON_KINDS) for (const p of common[kind]) units.push({ locale, scope: 'common', id: p.id, text: p.text, shared: true });
    units.push({ locale, scope: 'common', id: 'computer.mac', text: common.computerMac[0].text, shared: true });
  }
  return units;
}

/**
 * 写しのファイルの一覧（相対パス → 本文）。
 * <locale>/shared.txt   全エージェントに同じ文で渡る部品と道具（1 回だけ書く）
 * <locale>/<agent>.txt  そのエージェントに渡る部品の並び（種類ごと）・そのエージェントだけの文・道具の一覧
 * <locale>/common.txt   エージェントに依らない種類（心拍・夜の整理・題の生成・記憶の見直し）の文
 */
export function render(data) {
  const files = new Map();
  for (const locale of SNAPSHOT_LOCALES) {
    const { agents, common } = data[locale];
    const { partIds, sharedPart, toolKey, toolKeys, sharedTool } = sharedOf(agents);
    const sharedLines = [HEADER('全エージェントに同じ文で渡る部品と道具'), `# 共通の部品と道具（${locale}）\n`,
      `このファイルには、渡る全エージェントで文が同じ部品と道具の定義を 1 回だけ書く。エージェントごとの並びと、そのエージェントだけの文は <エージェント>.txt にある。\n`, '## 指示の部品\n'];
    for (const id of partIds.filter((i) => sharedPart[i] !== undefined)) sharedLines.push(`### ${id}（約 ${estimateTokens(sharedPart[id])} トークン）\n\n${fence(sharedPart[id])}\n`);
    sharedLines.push('## 道具の定義\n');
    for (const key of toolKeys.filter((k) => sharedTool[k])) sharedLines.push(toolBlock(sharedTool[key], '###'));
    files.set(`${locale}/shared.txt`, sharedLines.join('\n'));

    for (const agent of SNAPSHOT_AGENTS) {
      const a = agents[agent];
      const states = CAPABILITY_STATES[agent] ?? {};
      const marks = ['plyContext', 'plyAgents', 'visualize', 'browser', 'computerUse', 'plyControl', 'secrets', 'plyShell', 'nativeShellOff'].map((k) => `${k}=${JSON.stringify(capabilityValue(states[k]) ?? false)}`).join(', ');
      const lines = [HEADER(`${agent}・${locale}`), `# ${agent}（${locale}）に渡る指示と道具\n`,
        `能力の印: ${marks}\n`, `部品の文は、共通のものは shared.txt、このエージェントだけのものは下に書く。並びは代表の並びで、各エージェントの組み立ての細部（実際の並び・区切り）は写していない。\n`,
        '## 種類ごとに渡る部品\n'];
      for (const kind of AGENT_KINDS) {
        const parts = a.kinds[kind];
        lines.push(`- ${kind}: ${parts.map((p) => (sharedPart[p.id] !== undefined ? p.id : `${p.id}*`)).join(' → ')}（指示 約 ${tokensOf(parts)} トークン）`);
      }
      lines.push('\n`*` はこのエージェントだけの文（下に書く）、印の無いものは shared.txt の文。\n', '## このエージェントだけの文\n');
      const own = new Map();
      for (const kind of AGENT_KINDS) for (const p of a.kinds[kind]) if (sharedPart[p.id] === undefined && !own.has(p.id)) own.set(p.id, p.text);
      if (!own.size) lines.push('なし\n');
      for (const [id, text] of own) lines.push(`### ${id}（約 ${estimateTokens(text)} トークン）\n\n${fence(text)}\n`);
      lines.push('## 渡る道具\n');
      const bySvr = new Map();
      for (const t of a.tools) bySvr.set(t.server, [...(bySvr.get(t.server) ?? []), t]);
      for (const server of TOOL_SERVERS) {
        const list = bySvr.get(server);
        lines.push(list ? `- ${server}（${list.length} 個）: ${list.map((t) => (sharedTool[toolKey(t)] ? t.name : `${t.name}*`)).join(', ')}` : `- ${server}: 渡さない`);
      }
      lines.push(`\n道具の定義の合計 約 ${a.tools.reduce((s, t) => s + toolTokens(t), 0)} トークン。\`*\` はこのエージェントだけの定義（下に書く）、印の無いものは shared.txt の定義。\n`, '## このエージェントだけの道具の定義\n');
      const ownTools = a.tools.filter((t) => !sharedTool[toolKey(t)]);
      if (!ownTools.length) lines.push('なし\n');
      for (const t of ownTools) lines.push(toolBlock(t, '###'));
      files.set(`${locale}/${agent}.txt`, lines.join('\n'));
    }

    const commonLines = [HEADER('エージェントに依らない種類'), `# エージェントに依らない種類の文（${locale}）\n`];
    for (const kind of COMMON_KINDS) {
      commonLines.push(`## ${kind}（約 ${tokensOf(common[kind])} トークン）\n`);
      for (const p of common[kind]) commonLines.push(`### ${p.id}\n\n${fence(p.text)}\n`);
    }
    commonLines.push(`## computer（macOS）\n\n${fence(common.computerMac[0].text)}\n`);
    files.set(`${locale}/common.txt`, commonLines.join('\n'));
  }
  // 取り出し元の改行（CRLF の checkout）で写しが変わらないよう、LF にそろえる
  for (const [rel, text] of files) files.set(rel, String(text).replace(/\r\n/g, '\n'));
  return files;
}

export const SNAPSHOT_DIR = new URL('../instruction-snapshots/', import.meta.url);
export const LIMITS_FILE = new URL('../instruction-limits.json', import.meta.url);
export const UPDATE_COMMAND = 'node tests/instruction-snapshot.mjs --update';

const norm = (text) => String(text).replace(/\r\n/g, '\n');
/** 置いてある写しと比べる。差があれば { changed, missing, stale } の相対パスの一覧 */
export async function diffSnapshots(files) {
  const dir = fileURLToPath(SNAPSHOT_DIR);
  const present = new Map();
  const walk = async (rel) => {
    for (const entry of await fs.readdir(path.join(dir, rel), { withFileTypes: true }).catch(() => [])) {
      const sub = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(sub); else present.set(sub, norm(await fs.readFile(path.join(dir, sub), 'utf8')));
    }
  };
  await walk('');
  const changed = [], missing = [];
  for (const [rel, text] of files) { if (!present.has(rel)) missing.push(rel); else if (present.get(rel) !== text) changed.push(rel); }
  return { changed, missing, stale: [...present.keys()].filter((rel) => !files.has(rel)) };
}

/** 写しを書き直す（置いてあるものを消してから書く） */
export async function writeSnapshots(files) {
  const dir = fileURLToPath(SNAPSHOT_DIR);
  await fs.rm(dir, { recursive: true, force: true });
  for (const [rel, text] of files) {
    await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await fs.writeFile(path.join(dir, rel), text);
  }
}

export async function readLimits() {
  const file = fileURLToPath(LIMITS_FILE);
  return JSON.parse(await fs.readFile(file, 'utf8'));
}
