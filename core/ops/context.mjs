// context.*: コンテキスト（指示・Skills・外部 MCP をどこから読み、誰が担当するか）の設定、Pleiad の指示、会話ごとの読み込み直しと MCP の外し方。
// 画面の WS コマンド（contextSettings・setPlyInstructions など）はこの操作を呼ぶ薄い外側。本体はサーバーが ctx.context で渡す（core/server.mjs の opsDeps）。
//
// 危険度:
//   setSettings・setPlyInstructions は guarded。どちらも全部の会話のエージェントに渡る文脈を変える（どのフォルダーの指示・Skills を読むか、
//   担当を Pleiad にして Pleiad の MCP の登録をつなぐか、会話ごとに足す指示の本文）。同じ値を変える settings.set の
//   context.default・plyInstructions も guardedなので、こちらだけ緩めると抜け道になる。
//   setDocAgent・setDocRow（名前×エージェントの表）も、入れる・外すのどちらの向きも guarded。外すのは「守るべき決まり」を減らすので、
//   外部 MCP（setMcpAgent。外すと呼べる道具が減るだけ）と違い、今の除外（setSettings）と同じ強さにする。指示も Skills も同じ（レビュー M1）。
//   表の Pleiad の指示のマスは setPlyInstructions（guarded）を通る。
//   Pleiad の Skills（pleiadSkills は read）。savePleiadSkill・deletePleiadSkill は guarded（全部のエージェントに渡る手順書を作る・直す・消す）。
//   setPleiadSkill は write で、切るだけ（場所は変えない）のとき以外は riskOf が guarded に上げる（入れる・場所を広げる・層の指定を外すと、
//   渡る手順が増える）。指示・Skills の層（scope: account は同期でほかの PC へ届く・host はこの PC だけ）の書き換えも同じ口を通る。
//   人の画面は承認カードを通らない（registry の confirm は agent の行為にだけ掛かる）。
//   repairDocAgents（読めない context-agents.json を退避して表を触る前の動きに戻す。レビュー M6）も guarded。表で外していた物が旧い設定に戻って渡り直すので、緩める向き。
//   refresh は write（その会話の固定した文脈を、今のファイルから読み直すだけ。読む場所は変わらない）。
//   setSessionMcp は write で、外した MCP を戻す向き（removed: false）だけ riskOf が guarded に上げる（戻すと次のターンでつなぎ直す）。
// 中身を読む操作（session・diff・scan・skills・agentMcp・nativeInstructions・findings）は read。画面（人）には今までの形を返し（uiHandler）、
// AI・CLI には一覧を limit / cursor で区切り、本文を切り、コマンド・URL・env の秘密を伏せた形を返す（maskTree）。
// 探索（scan・skills・会話の文脈の突き合わせ）は 1 つずつ。画面は接続ごと、AI はまとめて 1 つ（ctx.scanLock。core/server.mjs）。
import { z } from 'zod';
import { agentT, t } from '../i18n.mjs';
import { defineOp, OpError } from './registry.mjs';
import { diffRows } from './settings.mjs';
import { agentShortName } from '../backends/agents.mjs';
import { managedBackendIds } from '../backends/host-policy.mjs';
import { mcpAgentsFromLegacy, toggleMcpAgent } from '../context-settings.mjs';
import { buildMcpMatrix, mcpLegacyInfo, planMcpRowPress } from '../context-mcp-matrix.mjs';
import { byAgent, cwdFor, maskTree, run, sessionFor } from './redact.mjs';
import { MAX_QUOTE } from '../context-findings.mjs';
import { clipText, maskExcerpt, pageOf, PAGE_MAX } from './host.mjs';
import { MAX_BODY, MAX_DESCRIPTION } from '../pleiad-skills.mjs';

const D = (id, key) => `agent:ops.context.${id}.${key}`;
const A = (key) => `agent:ops.context.arg.${key}`;
const loose = z.record(z.string(), z.unknown());
const reason = z.string().max(500).optional().describe(A('reason'));

/** 中身を読む操作の本文の字数（既定・上限） */
export const CONTEXT_CHARS_DEFAULT = 2_000;
export const CONTEXT_CHARS_MAX = 20_000;
const limit = z.number().int().min(1).max(PAGE_MAX).optional().describe(A('limit'));
const cursor = z.string().max(400).optional().describe(A('cursor'));
const maxChars = z.number().int().min(100).max(CONTEXT_CHARS_MAX).optional().describe(A('maxChars'));
const backendArg = z.string().max(40).nullable().optional().describe(A('backend'));
const sessionArg = z.string().max(200).nullable().optional().describe(A('sessionId'));
const cwdArg = z.string().max(4096).nullable().optional().describe(A('cwd'));

// Pleiad の指示・Skills の層（account = アカウントの層。同期でほかの PC へ。host = この PC だけ）と、渡す場所（'all' か { folders }）
const scopeArg = z.enum(['account', 'host']);
const placesArg = z.union([z.literal('all'), z.object({ folders: z.array(z.string().min(1).max(4096)).min(1).max(50) }).strict()]);
const skillName = z.string().min(1).max(64).describe(A('skillName'));
/** アカウントの層に書くときは、承認カードの説明に「ほかの PC のエージェントにも届く」を 1 文足す */
const withAccountNote = (note, layer) => (layer === 'account' ? t('opsApproval.withAccountReach', { note }) : note);
/** Skill 1 つの今の姿（無ければ null）。承認カードの前の値 */
async function skillView(ctx, name) {
  try {
    const out = await ctx.context.pleiadSkills({ name });
    return out && typeof out === 'object' && out.name ? out : null;
  } catch { return null; }
}
/** 承認カードに出す Skill の項目（本文は長いので字数だけでなく中身そのものを出す。承認する人が読む） */
const pickSkill = (v) => ({ layer: v.source ?? v.layer, description: v.description, ...(v.body !== undefined ? { body: v.body } : {}), on: v.on, places: v.places });

/**
 * 探索の行 1 つ（AI 向け）: 本文（content）は切り、切ったら truncated。外部 MCP の行の本文は設定ファイルの生の中身で、
 * 複数行に分かれた引数の秘密（"--token",\n "値"）を形で伏せきれないので返さない（コマンド・引数・env・URL は行の欄で伏せて返る）
 */
function entryRow(ctx, e, chars) {
  if (!e || typeof e !== 'object' || typeof e.content !== 'string') return e;
  if (e.kind === 'mcp') { const { content: _c, ...rest } = e; return rest; }
  const { text, truncated } = clipText(ctx, e.content, chars);
  return { ...e, content: text, ...(truncated ? { truncated: true } : {}) };
}
// 強調の境目をまたぐ値もあるので、引用ごとに判定する。伏せた引用だけ強調を外す。
function maskedSide(ctx, side) {
  const text = side.segments.map(s => s.text).join('');
  const shown = maskExcerpt(ctx, text, text.length === MAX_QUOTE + 1 && text.endsWith('…'), '…');
  return shown === text ? side : { ...side, segments: [{ text: shown, common: false }] };
}

/** 探索の結果（AI 向け）: entries を種類で絞って区切り、本文を切り、秘密を伏せる */
function scanPage(ctx, report, { kind, limit: n, cursor: c, maxChars: chars = CONTEXT_CHARS_DEFAULT }) {
  if (!report || typeof report !== 'object') return report ?? null;
  const all = (report.entries ?? []).filter((e) => !kind || e?.kind === kind);
  const page = pageOf(ctx, all, { limit: n, cursor: c });
  // configs は外部 MCP の設定ファイルそのもの（生の本文）。場所と大きさだけ返す
  const configs = Array.isArray(report.configs) ? report.configs.map(({ content: _c, ...rest }) => rest) : report.configs;
  return maskTree({ ...report, ...(configs !== undefined ? { configs } : {}), entries: page.items.map((e) => entryRow(ctx, e, chars)), total: page.total, next: page.next });
}
/** 探索は 1 つずつ（ほかが探していれば SCAN_BUSY）。錠が無ければ（単体の検査）そのまま */
const exclusive = (ctx, fn) => (ctx.scanLock ? ctx.scanLock.run(fn) : fn());
/** AI が backend を省いたら、その会話のエージェント */
const backendFor = async (ctx, backend) => backend ?? (byAgent(ctx) && ctx.actor?.sessionId ? await ctx.sessionBackend?.(ctx.actor.sessionId) : undefined);

const needSession = (ctx, sessionId) => {
  const id = sessionFor(ctx, sessionId);
  if (!id && byAgent(ctx)) throw new OpError('INVALID', agentT(ctx.locale, 'ops.errors.sessionRequired'));
  return id;
};

/** setContextSettings の 1 か所の変更を、承認カードの前後にする（今の画面の形から、変える種類だけ） */
function contextChange(view, args) {
  const level = args.place ? (view?.places ?? []).find((p) => p.current) ?? null : view?.defaults ?? null;
  const where = args.place ? 'context.place' : 'context.default';
  if (args.remove) return diffRows(where, { path: args.place }, null);
  if (args.add) return diffRows(where, null, { path: args.place });
  if (Object.hasOwn(args, 'addRoot')) return diffRows(`${where}.roots.${args.kind ?? ''}`, null, args.addRoot);
  if (Object.hasOwn(args, 'removeRoot')) return diffRows(`${where}.roots.${args.kind ?? ''}`, args.removeRoot, null);
  if (Array.isArray(args.revertRows)) return diffRows(`${where}.${args.kind ?? ''}.rows`, args.revertRows, null);
  if (Object.hasOwn(args, 'roots')) {
    const kinds = args.kind ? [args.kind] : Object.keys(level?.roots ?? {});
    return diffRows(`${where}.roots`, Object.fromEntries(kinds.map((k) => [k, level?.roots?.[k]?.value ?? null])), Object.fromEntries(kinds.map((k) => [k, args.roots])));
  }
  return diffRows(`${where}.${args.kind ?? ''}`, level?.kinds?.[args.kind]?.value ?? null, args.value ?? null);
}

/** agentMcp の結果から、エージェントごとに作業場所の設定（user 以外の範囲）に有効な定義がある名前 */
function workspaceNames(known) {
  return Object.fromEntries(Object.entries(known?.agents ?? {}).map(([agent, list]) => [agent,
    [...new Set(list.filter((s) => !s.disabled && (s.scopes ?? (s.scope ? [s.scope] : [])).some((x) => x !== 'user')).map((s) => s.name))]]));
}

/**
 * 一覧（context.mcpMatrix）と更新（context.setMcpAgent）が同じ材料で組み立てるための入力。cwd・place が同じなら同じ一覧になる。
 * wait: コネクターの一覧が未読なら、読み終えるまで待つ（読めなければ readFailed）
 */
async function matrixInput(ctx, { cwd, place, refresh = false, wait = false }) {
  const dir = (await cwdFor(ctx, cwd)) ?? null;
  const view = await ctx.context.view(dir);
  const level = place ? (view.places ?? []).find((p) => p.path === place) ?? view.defaults : view.defaults;
  // 場所ごとの設定（place）では、その場所の作業場所の設定に定義がある名前を、ユーザーの設定の定義しか止められないエージェントで鍵にする。
  // 全体の設定は一覧を出した場所（cwd）に関わらず鍵にしない（core/context-mcp-matrix.mjs の buildMcpMatrix の workspace）
  const placeDir = place && level !== view.defaults ? place : null;
  const [known, list, atPlace] = await Promise.all([ctx.context.agentMcp(dir), ctx.mcp.list().catch(() => ({ servers: [] })),
    placeDir ? ctx.context.agentMcp(placeDir).catch(() => null) : null]);
  const servers = list.servers ?? [];
  // 読み取りの起動で、利用者の stdio の MCP が動かないように、claude.ai 以外の既知の名前（Pleiad の登録すべて・Claude の設定の MCP）を止める
  const deny = [...servers.map((s) => s.name), ...(known.agents?.claude ?? []).map((s) => s.name)];
  // クラウドのホストは列を Pleiad Agent だけにする（ほかのエージェントの設定の定義は、行の出どころとして出す）。Claude は選べないので、
  // プラグインの MCP と claude.ai のコネクターは読まない
  const columns = managedBackendIds;
  const claude = !columns && Object.hasOwn(known.agents ?? {}, 'claude'); // backend-allow: コネクターの読み取りは Claude 固有
  const extras = columns ? { plugins: [], connectors: [] } : await ctx.context.claudeExtras({ refresh, deny, wait: wait && claude, cwd: dir });
  const input = {
    columns,
    kind: level.kinds.mcp.value,
    registered: servers.map((s) => ({ name: s.name, transport: s.transport ?? null })),
    native: known.agents ?? {}, plugins: extras.plugins,
    // null（1 度も読めていない）と [] （読めて 0 件）は最後まで区別する。null のまま保存すると、止めたはずのコネクターが開く
    connectors: Array.isArray(extras.connectors) ? extras.connectors : null,
    connectorAccounts: Array.isArray(extras.connectorAccounts) ? extras.connectorAccounts : [],
    reading: extras.reading === true,
    needsAuth: Array.isArray(extras.needsAuth) ? extras.needsAuth : [],
    workspace: placeDir ? workspaceNames(atPlace) : null,
    // 行のスイッチでオフにする前の組（無ければ {}。読めなくても一覧は出す）
    restore: await Promise.resolve(ctx.context.mcpRestore?.get(place ?? null)).catch(() => ({})) ?? {},
  };
  return { input, extras, level, dir, claude };
}

/**
 * 行のスイッチの戻し先（オフにする前に使っていたエージェントの組。core/context-mcp-was.mjs）を覚える。list が空・null なら消す。
 * 戻し先は覚えだけ（設定ではない）なので、覚えられなくても操作は成功とする（次にオンにするときの戻し先が既定になるだけ）
 */
async function rememberMcpRow(ctx, place, name, list) {
  try { await ctx.context.mcpRestore?.set(place, name, list?.length ? list : null); } catch { /* 覚えだけ */ }
}

/**
 * 追加した外部 MCP の登録を、全体の設定でどのエージェントにもつなぐ状態にする（mcp.save の追加から。追加の画面の文言どおり）。
 * 担当の 2 択のままの「エージェントに任せる」は登録をどのエージェントにも渡さないので、今の登録の見え方を名前 × エージェントの設定へ写し、
 * 追加した名前だけは外さない（前からある登録は変わらない）。同じ名前に残っていた外し方（消した登録の分など）も引き継がない。
 */
export async function connectRegisteredMcp(ctx, name) {
  const view = await ctx.context.view(null);
  const kind = view.defaults.kinds.mcp.value;
  const save = (place, value) => ctx.context.set({ place, kind: 'mcp', value }, ctx.actor);
  if (kind.agents) {
    if (!kind.agents.off?.[name]) return;
    const { [name]: _removed, ...off } = kind.agents.off;
    await save(null, { ...kind, agents: { ...kind.agents, off } });
  } else if (kind.owner === 'ply') {
    if (kind.disabled?.includes(name)) await save(null, { ...kind, disabled: kind.disabled.filter((n) => n !== name) });
  } else {
    const [known, list] = await Promise.all([ctx.context.agentMcp(null), ctx.mcp.list()]);
    const registered = (list.servers ?? []).filter((s) => s.name !== name);
    const agents = mcpAgentsFromLegacy(kind, mcpLegacyInfo({ kind, registered, native: known.agents ?? {} }));
    delete agents.off[name];
    const { disabled: _disabled, ...rest } = kind;
    // 場所で「Pleiad がそろえる」にしている所は、担当の 2 択のまま残す（全体の名前ごとの設定を受け継ぐと、そこで渡していた登録が外れる）
    const places = (view.places ?? []).filter((p) => p.kinds.mcp.override && p.kinds.mcp.value.owner === 'ply' && !p.kinds.mcp.value.agents)
      .sort((a, b) => a.path.length - b.path.length);
    await save(null, { ...rest, agents });
    // 消えたフォルダーの設定は保存できない（そこで始まる会話も無い）
    for (const p of places) await save(p.path, p.kinds.mcp.value).catch(() => {});
  }
}

export const contextOps = [
  defineOp({
    whenStopped: 'unavailable',
    paging: { fixed: 'One effective configuration and its source locations' },
    id: 'context.settings', summary: 'agent:ops.context.settings.summary', risk: 'read',
    input: z.object({ cwd: z.string().max(4096).optional().describe(A('cwd')) }),
    output: z.object({ defaults: loose, places: z.array(loose) }).passthrough(),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['context', 'settings'] } },
    legacyCommand: 'contextSettings',
    handler: async (ctx, { cwd }) => run(ctx, async () => ctx.context.view((await cwdFor(ctx, cwd)) ?? null)),
  }),
  defineOp({
    whenStopped: 'unavailable',
    paging: { fixed: 'One effective server configuration matrix' },
    id: 'context.mcpMatrix', summary: 'agent:ops.context.mcpMatrix.summary', risk: 'read',
    input: z.object({
      cwd: z.string().max(4096).optional().describe(A('cwd')),
      place: z.string().max(4096).nullable().optional().describe(D('setSettings', 'place')),
      refresh: z.boolean().optional().describe(D('mcpMatrix', 'refresh')),
    }),
    output: z.object({ agents: z.array(z.string()), rows: z.array(loose), locked: z.boolean(), connectors: z.string() }).passthrough(),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['context', 'mcp-matrix'] } },
    legacyCommand: 'mcpMatrix',
    handler: (ctx, { cwd, place, refresh }) => run(ctx, async () => {
      const { input } = await matrixInput(ctx, { cwd, place, refresh: refresh === true });
      return { ...buildMcpMatrix(input), connectorAccounts: input.connectorAccounts };
    }),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'context.setSettings', summary: 'agent:ops.context.setSettings.summary', risk: 'guarded',
    input: z.object({
      place: z.string().max(4096).nullable().optional().describe(D('setSettings', 'place')),
      kind: z.enum(['instruction', 'skill', 'mcp', 'hooks']).optional().describe(D('setSettings', 'kind')),
      value: z.unknown().optional().describe(D('setSettings', 'value')),
      roots: z.array(z.string().max(4096)).max(50).nullable().optional().describe(D('setSettings', 'roots')),
      addRoot: z.string().min(1).max(4096).optional().describe(D('setSettings', 'addRoot')),
      removeRoot: z.string().min(1).max(4096).optional().describe(D('setSettings', 'removeRoot')),
      revertRows: z.array(z.string().min(1).max(128)).max(500).optional().describe(D('setSettings', 'revertRows')),
      add: z.boolean().optional().describe(D('setSettings', 'add')),
      remove: z.boolean().optional().describe(D('setSettings', 'remove')),
      cwd: z.string().max(4096).optional().describe(A('cwd')),
      reason,
    }),
    approvalWords: 'context',
    confirm: async (ctx, { reason: _r, ...args }) => {
      const view = await ctx.context.view(args.place ?? null).catch(() => null);
      return { key: null, before: view, rows: contextChange(view, args), note: t('opsApproval.contextSettings', { place: args.place ?? t('opsApproval.everywhere') }), loosens: true };
    },
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['context', 'set'] } },
    legacyCommand: 'setContextSettings',
    handler: (ctx, { reason: _r, ...args }) => run(ctx, () => ctx.context.set(args, ctx.actor)),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'context.setMcpAgent', summary: 'agent:ops.context.setMcpAgent.summary', risk: 'guarded',
    riskReason: 'Turning a server off for an agent only narrows what it can call; turning it on (or spreading it to another agent) connects it, so it is raised to guarded by riskOf',
    riskOf: (_ctx, { on }) => (on === false ? 'write' : 'guarded'),
    input: z.object({
      name: z.string().min(1).max(128).describe(D('setMcpAgent', 'name')),
      agent: z.string().max(40).describe(D('setMcpAgent', 'agent')),
      on: z.boolean().describe(D('setMcpAgent', 'on')),
      place: z.string().max(4096).nullable().optional().describe(D('setSettings', 'place')),
      cwd: z.string().max(4096).optional().describe(A('cwd')),
      reason,
    }),
    approvalWords: 'mcp',
    confirm: async (_ctx, { name, agent, on }) => ({ key: null, before: null, rows: [{ path: `context.mcp.${name}.${agent}`, before: JSON.stringify(on ? 'off' : 'on'), after: JSON.stringify(on ? 'on' : 'off') }],
      note: t('opsApproval.mcpAgent', { name, agent }), loosens: on !== false }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['context', 'mcp-agent'], positional: ['name', 'agent'] } },
    legacyCommand: 'setMcpAgent',
    handler: (ctx, { name, agent, on, place, cwd }) => run(ctx, async () => {
      const where = place ?? null;
      // 「Pleiad がそろえる」の移行（agents が無い）と、コネクターの名前を触るときは、コネクターの一覧を読み終えてから決める
      const first = await matrixInput(ctx, { cwd, place: where });
      const kind = first.level.kinds.mcp.value;
      const needConnectors = first.claude && (name.startsWith('claude.ai ') || (!kind.agents && kind.owner === 'ply'));
      const { input } = needConnectors && first.input.connectors === null ? await matrixInput(ctx, { cwd, place: where, wait: true }) : first;
      const ids = Object.keys(input.native);
      if (!ids.includes(agent)) throw new OpError('INVALID', t('context.settings.unknownAgent', { agent }));
      // 読めなかったまま「Pleiad がそろえる」を写すと、外してあったコネクターが Claude に開いてしまう。保存しない
      // 待っても読めなかったとき（読み取りの失敗・Claude が起動できない）。未読のまま保存しない
      if (needConnectors && input.connectors === null) throw new OpError('INVALID', t('context.settings.connectorsUnread'));
      const matrix = buildMcpMatrix(input);
      const row = matrix.rows.find((r) => r.key === name);
      if (!row) throw new OpError('INVALID', t('context.settings.unknownMcp', { name }));
      const cell = row.cells[agent];
      if (!cell || cell.mode !== 'toggle') throw new OpError('INVALID', t('context.settings.mcpNotPressable', { name, agent: agentShortName(agent) }));
      const info = mcpLegacyInfo(input);
      const current = kind.agents ?? mcpAgentsFromLegacy(kind, info);
      // プラグインの MCP・claude.ai のコネクターは Claude 自身の名前として数える（止めるのは deniedMcpServers）
      const full = { ...info, native: { ...info.native, ...(info.extras?.claude ? { claude: [...(info.native.claude ?? []), ...info.extras.claude] } : {}) } };
      const next = toggleMcpAgent(current, { name, agent, on }, full);
      // 名前で外してあったもの（disabled）は agents に写したので、二重に効かせないよう消す
      const { disabled: _d, ...rest } = kind;
      const result = await ctx.context.set({ place: where, kind: 'mcp', value: { ...rest, agents: next }, cwd }, ctx.actor);
      // 行のスイッチの戻し先: アイコン 1 つの変更で、前の記録は古くなる。最後の 1 つを外して行がオフになったときだけ、外す前の組を覚える
      // （そのまま行のスイッチで戻せる）。覚えられなくても保存は済んでいる（戻し先が既定になるだけ）
      const before = matrix.agents.filter(a => row.cells[a].mode === 'toggle' && row.cells[a].state === 'on');
      const left = before.filter(a => !(a === agent && !on));
      await rememberMcpRow(ctx, where, name, !on && !left.length && before.length ? before : null);
      return { ok: true, agents: next, defaults: result.defaults };
    }),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'context.setMcpRow', summary: 'agent:ops.context.setMcpRow.summary', risk: 'guarded',
    riskReason: 'Turning a row off only narrows what the agents can call (the changeable ones, together); turning it back on connects it again, so it is raised to guarded by riskOf',
    riskOf: (_ctx, { on }) => (on === false ? 'write' : 'guarded'),
    input: z.object({
      name: z.string().min(1).max(128).describe(D('setMcpAgent', 'name')),
      on: z.boolean().describe(D('setMcpRow', 'on')),
      place: z.string().max(4096).nullable().optional().describe(D('setSettings', 'place')),
      cwd: z.string().max(4096).optional().describe(A('cwd')),
      reason,
    }),
    approvalWords: 'mcp',
    confirm: async (_ctx, { name, on }) => ({ key: null, before: null, rows: [{ path: `context.mcp.${name}`, before: JSON.stringify(on ? 'off' : 'on'), after: JSON.stringify(on ? 'on' : 'off') }],
      note: t('opsApproval.mcpRow', { name }), loosens: on !== false }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['context', 'mcp-row'], positional: ['name'] } },
    legacyCommand: 'setMcpRow',
    // 行のスイッチ。鍵の無いオンをまとめて 1 度の保存でオフにする（鍵つきのオンは残る）。
    // オンは、鍵の無いオンが 1 つも無いときだけ、オフにする前の組（無ければ既定）へ戻す。途中まで保存した状態を作らない
    handler: (ctx, { name, on, place, cwd }) => run(ctx, async () => {
      const where = place ?? null;
      const first = await matrixInput(ctx, { cwd, place: where });
      const kind = first.level.kinds.mcp.value;
      const needConnectors = first.claude && (name.startsWith('claude.ai ') || (!kind.agents && kind.owner === 'ply'));
      const { input } = needConnectors && first.input.connectors === null ? await matrixInput(ctx, { cwd, place: where, wait: true }) : first;
      if (needConnectors && input.connectors === null) throw new OpError('INVALID', t('context.settings.connectorsUnread'));
      const matrix = buildMcpMatrix(input);
      const row = matrix.rows.find((r) => r.key === name);
      if (!row) throw new OpError('INVALID', t('context.settings.unknownMcp', { name }));
      const plan = planMcpRowPress(row, matrix.agents, input.restore?.[name] ?? null, on);
      if (plan.refused) throw new OpError('INVALID', t('context.settings.mcpRowNotPressable', { name }));
      if (plan.noop) return { ok: true, changed: [], on, agents: kind.agents ?? null };
      const info = mcpLegacyInfo(input);
      let next = kind.agents ?? mcpAgentsFromLegacy(kind, info);
      const full = { ...info, native: { ...info.native, ...(info.extras?.claude ? { claude: [...(info.native.claude ?? []), ...info.extras.claude] } : {}) } };
      for (const c of plan.changes) next = toggleMcpAgent(next, { name, agent: c.agent, on: c.on }, full);
      const { disabled: _d, ...rest } = kind;
      // オフ: 戻し先を先に覚える（保存に失敗したら消す）。オン: 保存してから消す
      if (!on) await rememberMcpRow(ctx, where, name, plan.was);
      let result;
      try { result = await ctx.context.set({ place: where, kind: 'mcp', value: { ...rest, agents: next }, cwd }, ctx.actor); }
      catch (e) { if (!on) await rememberMcpRow(ctx, where, name, null); throw e; }
      if (on) await rememberMcpRow(ctx, where, name, null);
      return { ok: true, changed: plan.changes.map((c) => c.agent), on, source: plan.source, agents: next, defaults: result.defaults };
    }),
  }),
  defineOp({
    whenStopped: 'unavailable',
    id: 'context.docMatrix', summary: 'agent:ops.context.docMatrix.summary', risk: 'read',
    input: z.object({
      kind: z.enum(['instruction', 'skill']).describe(D('docMatrix', 'kind')),
      cwd: cwdArg,
      place: z.string().max(4096).nullable().optional().describe(D('docMatrix', 'place')),
      limit, cursor, maxChars,
    }),
    output: z.object({ kind: z.enum(['instruction', 'skill']), agents: z.array(z.string()), rows: z.array(loose) }).passthrough(),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['context', 'doc-matrix'] } },
    legacyCommand: 'docMatrix',
    uiHandler: (ctx, { kind, cwd, place }) => exclusive(ctx, () => ctx.context.docMatrix({ kind, cwd, place })),
    handler: (ctx, { kind, cwd, place, limit: n, cursor: c, maxChars: chars = CONTEXT_CHARS_DEFAULT }) => run(ctx, async () => {
      const dir = place === undefined ? await cwdFor(ctx, cwd) : cwd;
      const got = await exclusive(ctx, () => ctx.context.docMatrix({ kind, cwd: dir, place }));
      const page = pageOf(ctx, got.rows ?? [], { limit: n, cursor: c });
      return maskTree({
        ...got,
        rows: page.items.map((r) => entryRow(ctx, r, chars)),
        total: page.total,
        next: page.next,
      });
    }),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'context.setDocAgent', summary: 'agent:ops.context.setDocAgent.summary', risk: 'guarded',
    input: z.object({
      kind: z.enum(['instruction', 'skill']).describe(D('setDocAgent', 'kind')),
      key: z.string().min(1).max(4096).describe(D('setDocAgent', 'key')),
      keys: z.array(z.string().min(1).max(4096)).max(1000).optional().describe(D('setDocAgent', 'keys')),
      agent: z.string().max(40).describe(D('setDocAgent', 'agent')),
      on: z.boolean().describe(D('setDocAgent', 'on')),
      place: z.string().max(4096).nullable().optional().describe(D('setSettings', 'place')),
      cwd: z.string().max(4096).optional().describe(A('cwd')),
      reason,
    }),
    approvalWords: 'context',
    // i18n-dynamic: server:opsApproval.kind.
    confirm: async (_ctx, { kind, key, keys, agent, on }) => ({
      key: null, before: null,
      rows: [...new Set([key, ...(keys ?? [])])].map((k) => ({ path: `context.${kind}.${k}.${agent}`, before: JSON.stringify(on ? 'off' : 'on'), after: JSON.stringify(on ? 'on' : 'off') })),
      note: t('opsApproval.docAgent', { kind: t(`opsApproval.kind.${kind}`), name: keys?.length > 1 ? `${key} (+${new Set([key, ...keys]).size - 1})` : key, agent }),
      // 外す向きも、エージェントが守る決まりを減らすので緩める変更として扱う（setSettings の除外と同じ）
      loosens: true,
    }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['context', 'doc-agent'], positional: ['kind', 'key', 'agent'] } },
    legacyCommand: 'setDocAgent',
    handler: (ctx, { kind, key, keys, agent, on, place, cwd }) => run(ctx, () => ctx.context.setDocAgent({ kind, key, keys, agent, on, place, cwd }, ctx.actor)),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'context.setDocRow', summary: 'agent:ops.context.setDocRow.summary', risk: 'guarded',
    input: z.object({
      kind: z.enum(['instruction', 'skill']).describe(D('setDocRow', 'kind')),
      key: z.string().min(1).max(4096).optional().describe(D('setDocRow', 'key')),
      keys: z.array(z.string().min(1).max(4096)).max(1000).optional().describe(D('setDocRow', 'keys')),
      on: z.boolean().describe(D('setDocRow', 'on')),
      place: z.string().max(4096).nullable().optional().describe(D('setSettings', 'place')),
      cwd: z.string().max(4096).optional().describe(A('cwd')),
      reason,
    }),
    approvalWords: 'context',
    confirm: async (_ctx, { kind, key, keys, on }) => {
      const label = key ?? (keys?.length ? `${keys[0]}${keys.length > 1 ? ` (+${keys.length - 1})` : ''}` : '');
      return {
        key: null, before: null,
        rows: [{ path: `context.${kind}.${label}`, before: JSON.stringify(on ? 'off' : 'on'), after: JSON.stringify(on ? 'on' : 'off') }],
        note: t('opsApproval.docRow', { kind: t(`opsApproval.kind.${kind}`), name: label }),
        loosens: true,
      };
    },
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['context', 'doc-row'], positional: ['kind'] } },
    legacyCommand: 'setDocRow',
    handler: (ctx, { kind, key, keys, on, place, cwd }) => run(ctx, () => ctx.context.setDocRow({ kind, key, keys, on, place, cwd }, ctx.actor)),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'context.revertDocRows', summary: 'agent:ops.context.revertDocRows.summary', risk: 'guarded',
    input: z.object({
      kind: z.enum(['instruction', 'skill']).describe(D('setDocRow', 'kind')),
      keys: z.array(z.string().min(1).max(4096)).min(1).max(1000).describe(D('revertDocRows', 'keys')),
      place: z.string().min(1).max(4096).describe(D('revertDocRows', 'place')),
      reason,
    }),
    approvalWords: 'context',
    confirm: async (_ctx, { kind, keys, place }) => ({
      key: null, before: null,
      rows: keys.map((k) => ({ path: `context.${kind}.${k}`, before: JSON.stringify('place'), after: JSON.stringify('inherited') })),
      note: t('opsApproval.docRevert', { kind: t(`opsApproval.kind.${kind}`), name: keys.length > 1 ? `${keys[0]} (+${keys.length - 1})` : keys[0], place }),
      // 戻すと、この場所で外していた物がまた渡りうる
      loosens: true,
    }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['context', 'doc-revert'], positional: ['kind'] } },
    legacyCommand: 'revertDocRows',
    handler: (ctx, { kind, keys, place }) => run(ctx, () => ctx.context.revertDocRows({ kind, keys, place }, ctx.actor)),
  }),
  defineOp({
    whenStopped: 'unavailable',
    paging: { fixed: 'Supported configuration scopes' },
    id: 'context.scopes', summary: 'agent:ops.context.scopes.summary', risk: 'read',
    input: z.object({}),
    output: z.object({ places: z.array(loose) }).passthrough(),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['context', 'scopes'] } },
    legacyCommand: 'contextScopes',
    uiHandler: (ctx) => exclusive(ctx, () => ctx.context.scopes()),
    handler: (ctx) => run(ctx, () => exclusive(ctx, () => ctx.context.scopes())),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'context.removePlace', summary: 'agent:ops.context.removePlace.summary', risk: 'guarded',
    input: z.object({ place: z.string().min(1).max(4096).describe(D('removePlace', 'place')), reason }),
    approvalWords: 'context',
    confirm: async (_ctx, { place }) => ({
      key: null, before: null,
      rows: diffRows('context.place', { path: place }, null),
      note: t('opsApproval.contextSettings', { place }),
      loosens: true,
    }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['context', 'remove-place'], positional: ['place'] } },
    legacyCommand: 'removeContextPlace',
    handler: (ctx, { place }) => run(ctx, () => ctx.context.removePlace({ place }, ctx.actor)),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'context.repairDocAgents', summary: 'agent:ops.context.repairDocAgents.summary', risk: 'guarded',
    input: z.object({ reason }),
    approvalWords: 'context',
    confirm: async () => ({
      key: null, before: null,
      rows: [{ path: 'context.docAgents', before: JSON.stringify('unreadable'), after: JSON.stringify('legacy') }],
      note: t('opsApproval.docAgentsRepair'),
      loosens: true,
    }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['context', 'doc-repair'] } },
    legacyCommand: 'repairDocAgents',
    handler: (ctx) => run(ctx, () => ctx.context.repairDocAgents(ctx.actor)),
  }),
  defineOp({
    whenStopped: 'unavailable',
    id: 'context.plyInstructions', summary: 'agent:ops.context.plyInstructions.summary', risk: 'read',
    input: z.object({}),
    output: z.object({ items: z.array(loose) }).passthrough(),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['context', 'instructions'] } },
    legacyCommand: 'plyInstructions',
    handler: (ctx) => run(ctx, () => ctx.context.plyInstructions()),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'context.setPlyInstructions', summary: 'agent:ops.context.setPlyInstructions.summary', risk: 'guarded',
    input: z.object({
      action: z.enum(['save', 'toggle', 'toggleAgent', 'delete', 'reset', 'revert', 'order', 'places', 'move']).describe(D('setPlyInstructions', 'action')),
      scope: scopeArg.optional().describe(D('setPlyInstructions', 'scope')),
      to: scopeArg.optional().describe(D('setPlyInstructions', 'to')),
      leaveAccount: z.boolean().optional().describe(D('setPlyInstructions', 'leaveAccount')),
      places: placesArg.nullable().optional().describe(D('setPlyInstructions', 'places')),
      id: z.string().max(100).optional().describe(D('setPlyInstructions', 'id')),
      name: z.string().max(200).optional().describe(D('setPlyInstructions', 'name')),
      body: z.string().max(20000).optional().describe(D('setPlyInstructions', 'body')),
      target: z.string().max(20).optional().describe(D('setPlyInstructions', 'target')),
      agents: z.array(z.string().max(40)).max(10).optional().describe(D('setPlyInstructions', 'agents')),
      agent: z.string().max(40).optional().describe(D('setPlyInstructions', 'agent')),
      on: z.boolean().optional().describe(D('setPlyInstructions', 'on')),
      ids: z.array(z.string().max(100)).max(100).optional().describe(D('setPlyInstructions', 'ids')),
      reason,
    }),
    approvalWords: 'context',
    confirm: async (ctx, { reason: _r, ...action }) => {
      if (action.action === 'move' && byAgent(ctx)) throw new OpError('INVALID', agentT(ctx.locale, 'ops.errors.humanOnlyMove'));
      const before = await ctx.context.plyInstructionItems(action.scope);
      let after = null;
      try { after = await ctx.context.previewPlyInstructions(action); } catch { after = null; }
      const pick = (list) => (list ? Object.fromEntries(list.map((i) => [i.id, { on: i.on !== false, ...(i.name ? { name: i.name } : {}), ...(i.body ? { body: i.body } : {}), ...(i.target ? { target: i.target } : {}), ...(i.agents ? { agents: i.agents } : {}), ...(i.pleiadAgent !== undefined ? { pleiadAgent: i.pleiadAgent } : {}), ...(i.places !== undefined ? { places: i.places } : {}) }])) : null);
      return { key: null, before, rows: diffRows('plyInstructions', pick(before), pick(after)), note: withAccountNote(t('opsApproval.plyInstructions'), action.scope), loosens: true };
    },
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['context', 'set-instructions'] } },
    legacyCommand: 'setPlyInstructions',
    handler: (ctx, { reason: _r, ...action }) => {
      if (action.action === 'move' && byAgent(ctx)) throw new OpError('INVALID', agentT(ctx.locale, 'ops.errors.humanOnlyMove'));
      return run(ctx, () => ctx.context.setPlyInstructions(action, ctx.actor));
    },
  }),
  defineOp({
    whenStopped: 'unavailable',
    id: 'context.pleiadSkills', summary: 'agent:ops.context.pleiadSkills.summary', risk: 'read',
    input: z.object({ name: skillName.optional(), maxChars }),
    output: z.object({}).passthrough(),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['context', 'pleiad-skills'], positional: ['name'] } },
    // 本文は AI・CLI には切って返し、秘密の形を伏せる。画面（人）には今までの形（全文）を返す
    handler: (ctx, { name, maxChars: chars = CONTEXT_CHARS_MAX }) => run(ctx, async () => {
      const out = await ctx.context.pleiadSkills({ name });
      if (!byAgent(ctx)) return out;
      const row = (s) => {
        if (typeof s?.body !== 'string') return s;
        const { text, truncated } = clipText(ctx, s.body, chars);
        return { ...s, body: text, ...(truncated ? { truncated: true } : {}) };
      };
      return maskTree(Array.isArray(out?.skills) ? { ...out, skills: out.skills.map(row) } : row(out));
    }),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'context.savePleiadSkill', summary: 'agent:ops.context.savePleiadSkill.summary', risk: 'guarded',
    input: z.object({
      name: skillName,
      // 上限は保存側（core/pleiad-skills.mjs）と同じ値。ここで落とせば、承認カードを出す前に断れる
      description: z.string().min(1).max(MAX_DESCRIPTION).describe(D('savePleiadSkill', 'description')),
      body: z.string().min(1).max(MAX_BODY).describe(D('savePleiadSkill', 'body')),
      scope: scopeArg.optional().describe(D('savePleiadSkill', 'scope')),
      on: z.boolean().optional().describe(D('savePleiadSkill', 'on')),
      places: placesArg.optional().describe(D('savePleiadSkill', 'places')),
      reason,
    }),
    approvalWords: 'context',
    confirm: async (ctx, { name, description, body, scope, on, places }) => {
      const before = await skillView(ctx, name);
      const layer = before?.source ?? scope ?? 'host';
      const after = { source: layer, description, body, on: on ?? before?.on ?? true, places: places ?? before?.places ?? 'all' };
      const rows = diffRows(`pleiadSkill.${name}`, before ? pickSkill(before) : null, pickSkill(after));
      return { key: null, before, rows, note: withAccountNote(t('opsApproval.pleiadSkill', { name }), layer), loosens: true };
    },
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['context', 'save-pleiad-skill'], positional: ['name'] } },
    handler: (ctx, { reason: _r, ...args }) => run(ctx, () => ctx.context.savePleiadSkill(args, ctx.actor)),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'context.setPleiadSkill', summary: 'agent:ops.context.setPleiadSkill.summary', risk: 'write',
    riskReason: 'Turning a Pleiad Skill off only stops it being handed over; turning it on, widening where it applies, or returning to the layer above is raised to guarded by riskOf',
    // 切るだけ（場所は変えない）は write。入れる・場所を変える・層の指定を外す（上の層が入れていれば入る）は guarded
    riskOf: (_ctx, { on, places }) => (on === false && places === undefined ? 'write' : 'guarded'),
    input: z.object({
      name: skillName,
      scope: scopeArg.optional().describe(D('setPleiadSkill', 'scope')),
      on: z.boolean().nullable().optional().describe(D('setPleiadSkill', 'on')),
      places: placesArg.nullable().optional().describe(D('setPleiadSkill', 'places')),
      reason,
    }),
    approvalWords: 'context',
    confirm: async (ctx, { name, scope, on, places }) => {
      const before = await skillView(ctx, name);
      // 指定を外す（null）ときの実際の値は上の層次第なので、カードには「上の層を継ぐ」と出す
      const next = { ...before, ...(on !== undefined ? { on: on === null ? 'inherit' : on } : {}), ...(places !== undefined ? { places: places === null ? 'inherit' : places } : {}) };
      return { key: null, before, rows: diffRows(`pleiadSkill.${name}`, before ? pickSkill(before) : null, before ? pickSkill(next) : null),
        note: withAccountNote(t('opsApproval.pleiadSkill', { name }), scope ?? before?.source), loosens: on !== false };
    },
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['context', 'set-pleiad-skill'], positional: ['name'] } },
    handler: (ctx, { reason: _r, ...args }) => run(ctx, () => ctx.context.setPleiadSkill(args, ctx.actor)),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'context.deletePleiadSkill', summary: 'agent:ops.context.deletePleiadSkill.summary', risk: 'guarded',
    input: z.object({ name: skillName, reason }),
    approvalWords: 'context',
    confirm: async (ctx, { name }) => {
      const before = await skillView(ctx, name);
      return { key: null, before, rows: diffRows(`pleiadSkill.${name}`, before ? pickSkill(before) : null, null), note: withAccountNote(t('opsApproval.pleiadSkillDelete', { name }), before?.source), loosens: false };
    },
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['context', 'delete-pleiad-skill'], positional: ['name'] } },
    handler: (ctx, { name }) => run(ctx, () => ctx.context.deletePleiadSkill({ name }, ctx.actor)),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'context.refresh', summary: 'agent:ops.context.refresh.summary', risk: 'write', scope: 'session',
    riskReason: 'Re-reads the pinned instructions and Skills of one conversation from the same places; it does not change where they are read from or who owns them',
    input: z.object({ sessionId: z.string().max(200).optional().describe(A('sessionId')) }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['context', 'refresh'] } },
    legacyCommand: 'refreshContext',
    handler: (ctx, { sessionId }) => run(ctx, async () => { await ctx.context.refresh(needSession(ctx, sessionId)); return { ok: true }; }),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'context.setSessionMcp', summary: 'agent:ops.context.setSessionMcp.summary', risk: 'write', scope: 'session',
    riskReason: 'Removing an MCP server from one conversation only narrows what it can call; putting it back (removed: false) is raised to guarded by riskOf (it is connected again on the next turn)',
    riskOf: (_ctx, { removed }) => (removed === false ? 'guarded' : 'write'),
    input: z.object({
      sessionId: z.string().max(200).optional().describe(A('sessionId')),
      name: z.string().min(1).max(128).describe(D('setSessionMcp', 'name')),
      removed: z.boolean().optional().describe(D('setSessionMcp', 'removed')),
      reason,
    }),
    approvalWords: 'mcp',
    confirm: async (ctx, { sessionId, name, removed }) => {
      const id = sessionFor(ctx, sessionId);
      const list = id ? await ctx.context.removedMcp(id).catch(() => []) : [];
      return { key: null, before: list, rows: [{ path: `context.session.mcp.${name}`, before: JSON.stringify(list.includes(name) ? 'removed' : 'on'), after: JSON.stringify(removed === false ? 'on' : 'removed') }],
        note: t('opsApproval.sessionMcp', { name }), loosens: removed === false };
    },
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['context', 'session-mcp'], positional: ['name'] } },
    legacyCommand: 'setSessionMcp',
    handler: (ctx, { sessionId, name, removed }) => run(ctx, async () => { await ctx.context.setSessionMcp(needSession(ctx, sessionId), name, removed !== false); return { ok: true }; }),
  }),

  // ---- 中身を読む
  defineOp({
    whenStopped: 'unavailable',
    id: 'context.session', summary: 'agent:ops.context.session.summary', risk: 'read', scope: 'session',
    input: z.object({ sessionId: sessionArg, compare: z.boolean().optional().describe(D('session', 'compare')), kind: z.enum(['instruction', 'skill', 'mcp']).optional().describe(D('scan', 'kind')), limit, cursor, maxChars }),
    output: z.object({ report: loose.nullable() }).passthrough().nullable(),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['context', 'session'] } },
    legacyCommand: 'sessionContext',
    // 画面は会話を言わなければ null（新しい会話の右パネル）
    uiHandler: (ctx, { sessionId, compare }) => (sessionId ? ctx.context.session(sessionId, { compare: compare !== false, lock: ctx.scanLock }) : null),
    handler: (ctx, { sessionId, compare, ...page }) => run(ctx, async () => {
      const got = await ctx.context.session(needSession(ctx, sessionId), { compare: compare !== false, lock: ctx.scanLock });
      return got ? maskTree({ ...got, report: scanPage(ctx, got.report, page) }) : null;
    }),
  }),
  defineOp({
    whenStopped: 'unavailable',
    id: 'context.diff', summary: 'agent:ops.context.diff.summary', risk: 'read', scope: 'session',
    input: z.object({ sessionId: sessionArg, limit, cursor, maxChars }),
    output: z.object({ files: z.array(loose) }).passthrough(),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['context', 'diff'] } },
    legacyCommand: 'contextDiff',
    uiHandler: (ctx, { sessionId }) => ctx.context.diff(sessionId),
    handler: (ctx, { sessionId, limit: n, cursor: c, maxChars: chars = CONTEXT_CHARS_DEFAULT }) => run(ctx, async () => {
      const page = pageOf(ctx, (await ctx.context.diff(needSession(ctx, sessionId)))?.files ?? [], { limit: n, cursor: c });
      const cut = (text) => typeof text === 'string' ? clipText(ctx, text, chars) : { text };
      const files = page.items.map((f) => {
        const before = cut(f.before), after = cut(f.after);
        return { ...f, before: before.text, after: after.text, ...(before.truncated || after.truncated ? { truncated: true } : {}) };
      });
      return maskTree({ total: page.total, next: page.next, files });
    }),
  }),
  defineOp({
    whenStopped: 'unavailable',
    id: 'context.scan', summary: 'agent:ops.context.scan.summary', risk: 'read',
    input: z.object({
      cwd: cwdArg,
      place: z.enum(['default']).optional().describe(D('scan', 'place')),
      scope: z.enum(['user', 'directory']).optional().describe(D('scan', 'scope')),
      kind: z.enum(['instruction', 'skill', 'mcp']).optional().describe(D('scan', 'kind')),
      limit, cursor, maxChars,
    }),
    output: z.object({ entries: z.array(loose) }).passthrough(),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['context', 'scan'] } },
    legacyCommand: 'scanContext',
    uiHandler: (ctx, { cwd, place, scope }) => exclusive(ctx, () => ctx.context.scan({ cwd, place, scope })),
    handler: (ctx, { cwd, place, scope, ...page }) => run(ctx, async () => {
      const dir = await cwdFor(ctx, cwd);
      return scanPage(ctx, await exclusive(ctx, () => ctx.context.scan({ cwd: dir, place, scope })), page);
    }),
  }),
  defineOp({
    whenStopped: 'unavailable',
    id: 'context.skills', summary: 'agent:ops.context.skills.summary', risk: 'read',
    // progressive・scan・after・gen は画面（入力欄の「/」）だけの入力。AI・CLI の handler は読まない
    input: z.object({ cwd: cwdArg, backend: backendArg, limit, cursor,
      progressive: z.boolean().optional().describe(A('progressive')),
      scan: z.string().max(40).optional().describe(A('skillScan')),
      after: z.number().int().min(0).max(100_000).optional().describe(A('skillAfter')),
      gen: z.number().int().min(0).max(1_000_000).optional().describe(A('skillGen')) }),
    output: z.object({ skills: z.array(loose) }).passthrough(),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['context', 'skills'] } },
    legacyCommand: 'slashSkills',
    uiHandler: (ctx, { cwd, backend, progressive, scan, after, gen }) => progressive
      ? ctx.context.skillsProgressive({ cwd, backend, scan, after, gen, lock: ctx.scanLock })
      : exclusive(ctx, () => ctx.context.skills(cwd, backend)),
    handler: (ctx, { cwd, backend, limit: n, cursor: c }) => run(ctx, async () => {
      const dir = await cwdFor(ctx, cwd);
      const agent = await backendFor(ctx, backend);
      const page = pageOf(ctx, await exclusive(ctx, () => ctx.context.skills(dir, agent, { masker: ctx.secretMask })), { limit: n, cursor: c });
      return maskTree({ total: page.total, skills: page.items, next: page.next });
    }),
  }),
  defineOp({
    whenStopped: 'unavailable',
    id: 'context.agentMcp', summary: 'agent:ops.context.agentMcp.summary', risk: 'read',
    input: z.object({ cwd: cwdArg }),
    output: z.object({ agents: loose }).passthrough(),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['context', 'agent-mcp'] } },
    legacyCommand: 'agentMcp',
    uiHandler: (ctx, { cwd }) => ctx.context.agentMcp(cwd),
    handler: (ctx, { cwd }) => run(ctx, async () => maskTree(await ctx.context.agentMcp(await cwdFor(ctx, cwd)))),
  }),
  defineOp({
    whenStopped: 'unavailable',
    id: 'context.nativeInstructions', summary: 'agent:ops.context.nativeInstructions.summary', risk: 'read',
    input: z.object({ cwd: cwdArg, backend: backendArg, limit, cursor }),
    output: z.object({ entries: z.array(loose).nullable() }).passthrough(),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['context', 'native-instructions'] } },
    legacyCommand: 'nativeInstructions',
    uiHandler: (ctx, { cwd, backend }) => ctx.context.nativeInstructions(cwd, backend),
    handler: (ctx, { cwd, backend, limit: n, cursor: c }) => run(ctx, async () => {
      const got = await ctx.context.nativeInstructions(await cwdFor(ctx, cwd), await backendFor(ctx, backend));
      if (!Array.isArray(got?.entries)) return maskTree(got);
      const page = pageOf(ctx, got.entries, { limit: n, cursor: c });
      return maskTree({ ...got, entries: page.items, total: page.total, next: page.next });
    }),
  }),
  defineOp({
    whenStopped: 'unavailable',
    paging: { fixed: 'Diagnostic report for one session' },
    id: 'context.findings', summary: 'agent:ops.context.findings.summary', risk: 'read', scope: 'session',
    input: z.object({ sessionId: sessionArg, cwd: cwdArg, backend: backendArg }),
    output: z.object({ duplicates: z.array(loose), missing: z.array(loose) }).passthrough().nullable(),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['context', 'findings'] } },
    legacyCommand: 'contextFindings',
    uiHandler: (ctx, { sessionId, cwd, backend }) => ctx.context.findings(sessionId, cwd, backend),
    handler: (ctx, { sessionId, cwd, backend }) => run(ctx, async () => {
      const got = await ctx.context.findings(needSession(ctx, sessionId), await cwdFor(ctx, cwd), await backendFor(ctx, backend));
      if (!got || !ctx.secretMask) return maskTree(got);
      const duplicates = got.duplicates.map(d => ({ ...d, sides: d.sides.map(side => maskedSide(ctx, side)) }));
      return maskTree({ ...got, duplicates });
    }),
  }),
];
