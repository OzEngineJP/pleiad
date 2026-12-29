// 操作の一覧（core/ops/registry.mjs）の仕組み: 定義の検査・関所（invoke）の順序・権限の配線・伏せ字・JSON Schema。
// 実際の操作の一覧の中身（snapshot・辞書・主体ごとの見え方）は ops-surface.mjs。
import { z } from 'zod';
import { createRegistry, defineOp, defineSetting, inputJsonSchema, maskOutput, OpError, MASK } from '../../core/ops/registry.mjs';
import { createOpsNarrow, createFixedScopeNarrow, narrowDelegation, namedSessions, SESSION_ARG_KEYS } from '../../core/ops/workspace-scope.mjs';
import { registry as fullRegistry } from '../../core/ops/index.mjs';
import { backend as claude } from '../../core/backends/claude.mjs';
import { backend as codex } from '../../core/backends/codex.mjs';

export const name = 'ops-registry';
export const title = '操作の一覧: 定義の検査・関所の順序・権限の配線・伏せ字';

const base = (id, extra = {}) => ({
  id, summary: `agent:ops.${id}.summary`, risk: 'read', input: z.object({}), output: z.object({}),
  surfaces: { ui: true, mcp: 'catalog', cli: true }, whenStopped: 'wake', handler: () => ({}), ...extra,
});
const throws = (fn) => { try { fn(); return null; } catch (e) { return String(e.message); } };

export default async function (t) {
  // ---- defineOp の検査
  t.ok('正しい定義は通り、input は strict になる', (() => { const op = defineOp(base('t.ok')); return op.kind === 'op' && op.scope === 'global' && op.modeGate === true && op.input.safeParse({ x: 1 }).success === false; })());
  const nested = defineOp(base('t.group2.readAll'));
  const [entry] = createRegistry({ ops: [nested] }).describe({ by: 'human', via: 'ui' }, 'ja');
  t.ok('3 段の操作名を受け付け、CLI のパスに全段を残す', entry.cli.path.join('/') === 't/group2/readAll');
  const bad = [
    ['id が 1 段', base('nodot')],
    ['whenStopped が無い画面の op', (() => { const d = base('t.a'); delete d.whenStopped; return d; })()],
    ['id が 4 段', base('t.group.sub.read')],
    ['領域が大文字始まり', base('T.group.read')],
    ['中間の名前が大文字始まり', base('t.Group.read')],
    ['動詞が大文字始まり', base('t.group.Read')],
    ['summary のキーが id と合わない', base('t.a', { summary: 'agent:ops.t.b.summary' })],
    ['秘密の出力をAIに公開できない', base('t.a', { humanSecretOutput: true })],
    ['risk が不正', base('t.a', { risk: 'admin' })],
    ['input が z.object でない', base('t.a', { input: z.string() })],
    ['read に output が無い', base('t.a', { output: undefined })],
    ['write に riskReason が無い', base('t.a', { risk: 'write', riskReason: ' ' })],
    ['guarded に confirm が無い', base('t.a', { risk: 'guarded' })],
    ['riskOf があるのに confirm が無い', base('t.a', { risk: 'write', riskReason: 'x', riskOf: () => 'guarded' })],
    ['handler が無い', base('t.a', { handler: undefined })],
    ['surfaces.ui が無い', base('t.a', { surfaces: { mcp: false, cli: false } })],
    ['surfaces.mcp が不正', base('t.a', { surfaces: { ui: true, mcp: 'yes', cli: false } })],
    ['human-only を MCP に出す', base('t.a', { risk: 'human-only', surfaces: { ui: true, mcp: 'catalog', cli: false } })],
    ['human-only を CLI に出す', base('t.a', { risk: 'human-only', surfaces: { ui: true, mcp: false, cli: true } })],
    ['scope が不正', base('t.a', { scope: 'all' })],
  ];
  for (const [label, def] of bad) t.ok(`defineOp は断る: ${label}`, throws(() => defineOp(def)) !== null);
  t.ok('human-only は画面だけなら定義できる', throws(() => defineOp(base('t.h', { risk: 'human-only', surfaces: { ui: true, mcp: false, cli: false } }))) === null);

  // ---- defineSetting の検査
  const setting = (key, extra = {}) => ({ key, shows: { screens: ['desktop'], hosts: ['pc'] }, summary: `agent:settings.${key}`, risk: 'read', schema: z.string(), default: '', read: () => '', write: () => {}, ...extra });
  t.ok('defineSetting: 正しい定義は通り、prefKeys の既定は key', defineSetting(setting('memoryLearnAt')).prefKeys[0] === 'memoryLearnAt');
  t.ok('defineSetting: prefKeys を [] にできる（prefs 以外に保存するもの）', defineSetting(setting('hooks.owner', { prefKeys: [] })).prefKeys.length === 0);
  for (const [label, def] of [
    ['key が不正', setting('Bad-Key')], ['summary が合わない', setting('a', { summary: 'agent:settings.b' })], ['schema が無い', setting('a', { schema: null })],
    ['default が無い', (() => { const s = setting('a'); delete s.default; return s; })()], ['write に riskReason が無い', setting('a', { risk: 'write' })],
  ]) t.ok(`defineSetting は断る: ${label}`, throws(() => defineSetting(def)) !== null);

  // ---- レジストリの集め方
  const noop = defineOp(base('t.noop'));
  t.ok('同じ id は断る', throws(() => createRegistry({ ops: [noop, noop] })) !== null);
  t.ok('同じ legacyCommand は断る', throws(() => createRegistry({ ops: [defineOp(base('t.a', { legacyCommand: 'x' })), defineOp(base('t.b', { legacyCommand: 'x' }))] })) !== null);
  t.ok('defineOp を通していないものは断る', throws(() => createRegistry({ ops: [{ id: 'x.y' }] })) !== null);
  const legacyRead = defineOp(base('t.legacyRead', { legacyCommand: 'list', legacyAliases: ['listAlias'] }));
  const legacyRegistry = createRegistry({ ops: [legacyRead] });
  t.ok('Legacy command lookup returns the authoritative definition, including aliases', legacyRegistry.getLegacy('list') === legacyRead && legacyRegistry.getLegacy('listAlias') === legacyRead && legacyRegistry.getLegacy('unknown') === undefined);

  // ---- 関所
  const calls = [];
  const ops = [
    defineOp(base('t.read', { output: z.object({ n: z.number() }), input: z.object({ n: z.number().int().describe('agent:ops.errors.NOT_FOUND') }), handler: (ctx, { n }) => { calls.push(ctx.actor); return { n }; } })),
    defineOp(base('t.write', { risk: 'write', riskReason: '題の変更は履歴に残り、いつでも戻せる', handler: () => ({ done: true }) })),
    defineOp(base('t.guarded', { risk: 'guarded', confirm: () => 'x', handler: () => ({ done: true }) })),
    defineOp(base('t.secret', { risk: 'human-only', surfaces: { ui: true, mcp: false, cli: false }, handler: () => ({ done: true }) })),
    defineOp(base('t.screen', { hostScreenOnly: true, handler: () => ({ opened: true }) })),
    defineOp(base('t.ui', { surfaces: { ui: true, mcp: false, cli: false }, handler: () => ({}) })),
    defineOp(base('t.cliOnly', { surfaces: { ui: false, mcp: false, cli: true }, whenStopped: undefined, handler: () => ({}) })),
    defineOp(base('t.raise', { risk: 'write', riskReason: '狭める向きは write', input: z.object({ widen: z.boolean() }), confirm: () => 'x', riskOf: (ctx, { widen }) => (widen ? 'guarded' : 'write'), handler: () => ({ done: true }) })),
    defineOp(base('t.lower', { risk: 'guarded', confirm: () => 'x', riskOf: () => 'read', handler: () => ({ done: true }) })),
    defineOp(base('t.fail', { handler: () => { throw new OpError('GONE', 'もう無い'); } })),
    defineOp(base('t.boom', { handler: () => { throw new Error('想定外'); } })),
    defineOp(base('t.mask', { output: z.object({}), handler: () => ({ name: 'x', token: 'tok-123', hasToken: true, nested: [{ apiKey: 'k', authorization: '' }] }) })),
  ];
  const reg = createRegistry({ ops });
  const human = { by: 'human', via: 'ui', local: true };
  const remote = { by: 'human', via: 'ui', local: false };
  const mcp = (sessionId) => ({ by: 'agent', via: 'mcp', sessionId });
  const MODES = { bypass: claude.modes().bypass, plan: claude.modes().plan, ask: claude.modes().default, codexFull: codex.modes().full };
  const modeOf = async (sessionId) => MODES[sessionId];
  const audits = [];
  const deps = { locale: 'ja', modeOf, audit: (e) => audits.push(e) };
  const run = (p, id, args) => reg.invoke(p, id, args, deps);

  const r1 = await run(human, 't.read', { n: 3 });
  t.ok('human の read は通り、actor が handler へ渡る', r1.ok && r1.result.n === 3 && calls[0].by === 'human' && calls[0].via === 'ui' && !('sessionId' in calls[0]));
  t.ok('read は audit に残さない', audits.length === 0);

  const unknown = await run(human, 't.nothing', {});
  t.ok('無い操作は NOT_FOUND', !unknown.ok && unknown.code === 'NOT_FOUND');
  const hid = await run(mcp('bypass'), 't.secret', {});
  t.ok('human-only を agent が呼ぶと、無い操作と同じ NOT_FOUND（在ることを明かさない）', !hid.ok && hid.code === 'NOT_FOUND' && hid.error.replace('t.secret', 'X') === unknown.error.replace('t.nothing', 'X'));
  t.ok('human は human-only を呼べる', (await run(human, 't.secret', {})).ok);
  t.ok('MCP に出していない操作は agent から NOT_FOUND', (await run(mcp('bypass'), 't.ui', {})).code === 'NOT_FOUND');
  t.ok('CLI だけの操作は画面と MCP から NOT_FOUND', (await run(human, 't.cliOnly', {})).code === 'NOT_FOUND' && (await run(mcp('bypass'), 't.cliOnly', {})).code === 'NOT_FOUND');
  t.ok('CLI から CLI だけの操作を呼べる', (await run({ by: 'agent', via: 'cli' }, 't.cliOnly', {})).ok);
  t.ok('id が文字列でないと NOT_FOUND（落ちない）', (await run(human, undefined, {})).code === 'NOT_FOUND' && (await run(human, { a: 1 }, {})).code === 'NOT_FOUND');

  t.ok('hostScreenOnly は local の人間だけ', (await run(human, 't.screen', {})).ok
    && (await run(remote, 't.screen', {})).code === 'HOST_SCREEN_ONLY'
    && (await run(mcp('bypass'), 't.screen', {})).code === 'HOST_SCREEN_ONLY');

  const inv = await run(human, 't.read', { n: 1.5, extra: 1 });
  t.ok('INVALID は issues（path・code・message）を返す', !inv.ok && inv.code === 'INVALID' && inv.issues.length >= 2 && inv.issues.every((i) => 'path' in i && i.code && i.message), JSON.stringify(inv.issues));
  t.ok('未知のキーも INVALID（strict）', inv.issues.some((i) => i.code === 'unrecognized_keys'));
  t.ok('INVALID は権限より先（中身を検査してから判定する）', (await run(mcp(undefined), 't.guarded', { x: 1 })).code === 'INVALID');
  t.ok('args が無くても {} として検査する', (await run(human, 't.write', undefined)).ok);

  // 権限の配線
  t.ok('agent（会話あり・plan）の write は READ_ONLY_MODE', (await run(mcp('plan'), 't.write', {})).code === 'READ_ONLY_MODE');
  t.ok('agent（会話あり・ask）の write は通る', (await run(mcp('ask'), 't.write', {})).ok);
  t.ok('agent（会話なし）の write は通る', (await run({ by: 'agent', via: 'cli' }, 't.write', {})).ok);
  const ng = await run({ by: 'agent', via: 'cli' }, 't.guarded', {});
  t.ok('agent（会話なし）の guarded は NEEDS_UI（decision: deny）', !ng.ok && ng.code === 'NEEDS_UI' && ng.decision === 'deny');
  t.ok('mcp-stdio も会話なしとして NEEDS_UI', (await run({ by: 'agent', via: 'mcp-stdio' }, 't.guarded', {})).code === 'NEEDS_UI');
  const needs = await run(mcp('ask'), 't.guarded', {});
  t.ok('agent（ask の会話）の guarded は NEEDS_APPROVAL（decision: ask。承認カードは段階 2）', !needs.ok && needs.code === 'NEEDS_APPROVAL' && needs.decision === 'ask');
  t.ok('agent（Codex の full＝sandbox で閉じた never）の guarded も NEEDS_APPROVAL', (await run(mcp('codexFull'), 't.guarded', {})).code === 'NEEDS_APPROVAL');
  t.ok('agent（plan）の guarded は READ_ONLY_MODE', (await run(mcp('plan'), 't.guarded', {})).code === 'READ_ONLY_MODE');
  audits.length = 0;
  const through = await run(mcp('bypass'), 't.guarded', {});
  t.ok('agent（bypass の会話）の guarded は通り、記録が残る', through.ok && through.decision === 'allow'
    && audits.length === 1 && audits[0].op === 't.guarded' && audits[0].risk === 'guarded' && audits[0].reason === 'mode-never-full'
    && audits[0].actor.by === 'agent' && audits[0].actor.via === 'mcp' && audits[0].actor.sessionId === 'bypass', JSON.stringify(audits));
  t.ok('記録に引数を入れない（秘密が混ざりうる）', !('args' in audits[0]));
  t.ok('human の write も audit に渡る', (await run(human, 't.write', {})).ok && audits.at(-1).op === 't.write' && audits.at(-1).actor.by === 'human');

  // riskOf は上げるだけ
  t.ok('riskOf が上げた操作は、広げる向きだけ guarded として扱う', (await run(mcp('ask'), 't.raise', { widen: true })).code === 'NEEDS_APPROVAL' && (await run(mcp('ask'), 't.raise', { widen: false })).ok);
  t.ok('riskOf が guarded から read へ下げても guarded のまま', (await run({ by: 'agent', via: 'cli' }, 't.lower', {})).code === 'NEEDS_UI');
  let invalidRisk = null;
  try { await createRegistry({ ops: [defineOp(base('t.bogus', { risk: 'write', riskReason: 'x', confirm: () => 'x', riskOf: () => 'admin', handler: () => ({}) }))] }).invoke(human, 't.bogus', {}, deps); } catch (e) { invalidRisk = e; }
  t.ok('riskOf の戻りが不正なら投げる（黙って通さない）', invalidRisk !== null);

  // audit が落ちたら実行しない
  let ran = false;
  const guardReg = createRegistry({ ops: [defineOp(base('t.w', { risk: 'write', riskReason: 'x', handler: () => { ran = true; return {}; } }))] });
  let audited = null;
  try { await guardReg.invoke(human, 't.w', {}, { audit: () => { throw new Error('disk full'); } }); } catch (e) { audited = e; }
  t.ok('記録に失敗したら handler を実行しない（閉じる側に倒す）', audited?.message === 'disk full' && !ran);

  // 失敗の形
  const f = await run(human, 't.fail', {});
  t.ok('handler の OpError は code 付きの失敗になる', !f.ok && f.code === 'GONE' && f.error === 'もう無い');
  let boom = null;
  try { await run(human, 't.boom', {}); } catch (e) { boom = e; }
  t.ok('想定外の例外はそのまま投げる（握りつぶさない）', boom?.message === '想定外');
  t.ok('失敗の文は locale の言語', (await reg.invoke(human, 't.zzz', {}, { locale: 'en' })).error.includes('No such operation') && (await reg.invoke(human, 't.zzz', {}, { locale: 'ja' })).error.includes('ありません'));

  // 伏せ字
  const m = (await run(human, 't.mask', {})).result;
  t.ok('秘密らしい名前の欄の文字列を伏せる（入れ子・配列も）', m.token === MASK && m.nested[0].apiKey === MASK, JSON.stringify(m));
  t.ok('真偽・空の文字列・普通の欄は残す', m.hasToken === true && m.nested[0].authorization === '' && m.name === 'x');
  t.ok('maskOutput は null・数・配列を壊さない', maskOutput(null) === null && maskOutput(5) === 5 && JSON.stringify(maskOutput([1, { tokens: 3 }])) === '[1,{"tokens":3}]');

  // 一覧
  const ids = (p) => reg.list(p).map((o) => o.id).sort();
  t.ok('list: human は画面に出す操作（human-only も）', ids(human).includes('t.secret') && ids(human).includes('t.ui') && !ids(human).includes('t.cliOnly'));
  t.ok('list: MCP の agent は human-only と MCP に出さないものを見ない', !ids(mcp('bypass')).includes('t.secret') && !ids(mcp('bypass')).includes('t.ui') && ids(mcp('bypass')).includes('t.guarded'));
  t.ok('list: CLI の agent は CLI に出すものだけ', ids({ by: 'agent', via: 'cli' }).includes('t.cliOnly') && !ids({ by: 'agent', via: 'cli' }).includes('t.ui'));

  // JSON Schema と説明の言語
  const schema = inputJsonSchema(reg.get('t.read'));
  t.ok('input は JSON Schema になり、additionalProperties: false', schema.type === 'object' && schema.additionalProperties === false && schema.properties.n.type === 'integer');
  t.ok('説明は辞書キーのまま取れる', schema.properties.n.description === 'agent:ops.errors.NOT_FOUND');
  t.ok('locale を渡すと説明を言語で引く', inputJsonSchema(reg.get('t.read'), 'en').properties.n.description.includes('No such operation') && inputJsonSchema(reg.get('t.read'), 'ja').properties.n.description.includes('ありません'));
  t.ok('変換できない入力は投げる', throws(() => inputJsonSchema(defineOp(base('t.date', { input: z.object({ at: z.date() }) })))) !== null);

  // ---- 主体のワークスペースへ狭める（core/ops/workspace-scope.mjs と invoke の deps.narrow）
  t.ok('namedSessions: 最上位の sessionId・parentSessionId・sourceSessionId・sessionIds・parentSessionIds を重なりなしで拾う（空・文字列でないものは拾わない）',
    JSON.stringify(namedSessions({ sessionId: 'a', parentSessionId: 'b', sourceSessionId: 'a', sessionIds: ['c', '', 3, 'b'], parentSessionIds: ['d', 'b', ''], other: 'x' })) === JSON.stringify(['a', 'b', 'c', 'd'])
    && namedSessions(null).length === 0 && namedSessions({ schedule: { scope: { sessionIds: ['nested'] } } }).length === 0 && SESSION_ARG_KEYS.length === 3);
  // 会話の持ち主: s-team は tenant-a、s-me・s-agent は個人（null）
  const owner = { 's-team': 'tenant-a', 's-team2': 'tenant-a', 's-me': null, 's-agent': null };
  const seen = [];
  const narrow = createOpsNarrow({
    locale: 'ja',
    workspaceOfActor: async (actor) => (actor.sessionId ? owner[actor.sessionId] ?? null : 'tenant-a'),   // 人・束縛されない CLI はデスクトップの選び（ここでは tenant-a）
    access: async (ws) => (id) => Object.hasOwn(owner, id) && owner[id] === ws,
    sessionsFor: (ws) => ({ list: () => Object.keys(owner).filter((id) => owner[id] === ws) }),
    appFor: (ws) => ({ workspace: ws }),
  });
  const scopeReg = createRegistry({ ops: [
    defineOp(base('t.see', { input: z.object({ sessionId: z.string().optional(), sessionIds: z.array(z.string()).optional() }), output: z.object({}).passthrough(),
      handler: (ctx) => { seen.push(ctx); return { ws: ctx.actorWorkspaceId, ids: ctx.sessions.list(), app: ctx.app.workspace }; } })),
  ] });
  const scoped = (p, args) => scopeReg.invoke(p, 't.see', args, { locale: 'ja', modeOf, narrow, sessions: { list: () => Object.keys(owner) }, app: { workspace: 'all' } });
  const inTeam = await scoped(mcp('s-team'), {});
  t.ok('束縛された AI は、その会話のワークスペースの一覧・app と actorWorkspaceId を受け取る（deps の全部の一覧を差し替える）',
    inTeam.ok && inTeam.result.ws === 'tenant-a' && JSON.stringify(inTeam.result.ids) === JSON.stringify(['s-team', 's-team2']) && inTeam.result.app === 'tenant-a');
  const inMe = await scoped(mcp('s-agent'), {});
  t.ok('個人の会話の AI は actorWorkspaceId が null で、個人の会話だけを見る', inMe.ok && inMe.result.ws === null && JSON.stringify(inMe.result.ids) === JSON.stringify(['s-me', 's-agent']));
  t.ok('同じワークスペースの会話・自分の会話は名指せる', (await scoped(mcp('s-team'), { sessionId: 's-team2' })).ok && (await scoped(mcp('s-agent'), { sessionId: 's-agent' })).ok);
  const ranBefore = seen.length;
  const outside = await scoped(mcp('s-agent'), { sessionId: 's-team' });
  const missing = await scoped(mcp('s-agent'), { sessionId: 's-none' });
  t.ok('AI がほかのワークスペースの会話を名指すと、無い会話と同じ SESSION_NOT_FOUND（handler は走らない・在ることを明かさない）',
    !outside.ok && outside.code === 'SESSION_NOT_FOUND' && !missing.ok && missing.code === 'SESSION_NOT_FOUND'
    && outside.error.replace('s-team', 'X') === missing.error.replace('s-none', 'X') && seen.length === ranBefore, JSON.stringify([outside, missing]));
  t.ok('sessionIds の中に 1 つでもほかのワークスペースの会話があれば断る', (await scoped(mcp('s-team'), { sessionIds: ['s-team2', 's-me'] })).code === 'SESSION_NOT_FOUND');
  const humanSees = await scoped(human, { sessionId: 's-me' });
  t.ok('人は断らない（画面は今のワークスペースの会話しか並べない）。一覧は人の選び（tenant-a）に狭める',
    humanSees.ok && humanSees.result.ws === 'tenant-a' && JSON.stringify(humanSees.result.ids) === JSON.stringify(['s-team', 's-team2']));
  t.ok('ctx には actor・principal・op が残る（narrow の欄で上書きしない）', seen.at(-1).actor.by === 'human' && seen.at(-1).op.id === 't.see' && seen.at(-1).registry === scopeReg);
  const plain = await scopeReg.invoke(human, 't.see', {}, { locale: 'ja', sessions: { list: () => Object.keys(owner) }, app: { workspace: 'all' } });
  t.ok('narrow を渡さなければ今までどおり全部を見る', plain.ok && plain.result.ids.length === 4 && plain.result.app === 'all' && plain.result.ws === undefined);

  // ---- 委譲のタスクを所で狭める（ctx.delegation。delegation.* の op のときだけ）
  const TASKS = [{ taskId: 't-team', parentSessionId: 's-team' }, { taskId: 't-me', parentSessionId: 's-me' }, { taskId: 't-orphan', parentSessionId: null }];
  const delegationStub = {
    list: (ownerId) => TASKS.filter((r) => ownerId === undefined || r.parentSessionId === ownerId),
    descendants: (roots) => TASKS.filter((r) => roots.includes(r.parentSessionId)),
    get: (taskId) => TASKS.find((r) => r.taskId === taskId) ?? null,
    instructions: (taskId) => (TASKS.some((r) => r.taskId === taskId) ? [{ taskId, text: 'x' }] : null),
    call: () => 'called',
  };
  const allowedIn = (ws) => (id) => Object.hasOwn(owner, id) && owner[id] === ws;
  const taskIds = (rows) => rows.map((r) => r.taskId).join();
  const teamAgent = narrowDelegation(delegationStub, allowedIn('tenant-a'), { workspaceId: 'tenant-a', agent: true });
  const meAgent = narrowDelegation(delegationStub, allowedIn(null), { workspaceId: null, agent: true });
  t.ok('narrowDelegation: 一覧・descendants は依頼元がその所の会話のタスクだけ（依頼元の無いタスクは個人）',
    taskIds(teamAgent.list()) === 't-team' && taskIds(meAgent.list()) === 't-me,t-orphan' && taskIds(meAgent.list('s-team')) === ''
    && taskIds(teamAgent.descendants(['s-team', 's-me'])) === 't-team' && taskIds(meAgent.descendants(['s-team', 's-me'])) === 't-me');
  t.ok('narrowDelegation: AI の get・instructions は外のタスクを null（TASK_NOT_FOUND になる）にし、ほかの口（call）はそのまま',
    teamAgent.get('t-me') === null && teamAgent.instructions('t-me') === null && teamAgent.get('t-team')?.taskId === 't-team'
    && teamAgent.instructions('t-team')?.length === 1 && meAgent.get('t-orphan')?.taskId === 't-orphan' && meAgent.get('t-team') === null && teamAgent.call() === 'called');
  const teamHuman = narrowDelegation(delegationStub, allowedIn('tenant-a'), { workspaceId: 'tenant-a', agent: false });
  t.ok('narrowDelegation: 人は一覧だけを狭め、get・instructions は今までどおり（会話の委譲カード・通知から開く詳細）',
    taskIds(teamHuman.list()) === 't-team' && teamHuman.get('t-me')?.taskId === 't-me' && teamHuman.instructions('t-me')?.length === 1);

  const opsAsked = [];
  const narrowD = createOpsNarrow({
    locale: 'ja',
    workspaceOfActor: async (actor, op) => { opsAsked.push(op?.id); return actor.sessionId ? owner[actor.sessionId] ?? null : 'tenant-a'; },
    access: async (ws) => allowedIn(ws),
    sessionsFor: () => ({ list: () => [] }), appFor: () => ({}),
    delegation: delegationStub,
  });
  const peek = async (ctx) => ({ tasks: taskIds(ctx.delegation.list()), one: ctx.delegation.get('t-team')?.taskId ?? null,
    inside: ctx.sessionInWorkspace ? [await ctx.sessionInWorkspace('s-team'), await ctx.sessionInWorkspace('s-me')].join() : 'none' });
  const dReg = createRegistry({ ops: [
    defineOp(base('delegation.peek', { input: z.object({ parentSessionId: z.string().optional(), parentSessionIds: z.array(z.string()).optional(), taskIds: z.array(z.string()).optional() }), output: z.object({}).passthrough(), handler: peek })),
    defineOp(base('t.other', { output: z.object({}).passthrough(), handler: peek })),
  ] });
  const dDeps = { locale: 'ja', modeOf, narrow: narrowD, delegation: delegationStub, sessions: { list: () => [] }, app: {} };
  const meSees = await dReg.invoke(mcp('s-agent'), 'delegation.peek', {}, dDeps);
  t.ok('関所: AI の delegation.* は、その会話の所のタスクだけ（外のタスクの get は null）', meSees.ok && meSees.result.tasks === 't-me,t-orphan' && meSees.result.one === null, JSON.stringify(meSees));
  const meOutsideParents = await dReg.invoke(mcp('s-agent'), 'delegation.peek', { parentSessionIds: ['s-me', 's-team'] }, dDeps);
  t.ok('関所: AI が parentSessionIds にほかのワークスペースの会話を入れると SESSION_NOT_FOUND', meOutsideParents.code === 'SESSION_NOT_FOUND', JSON.stringify(meOutsideParents));
  const humanAll = await dReg.invoke(human, 'delegation.peek', {}, dDeps);
  const humanPinned = await dReg.invoke(human, 'delegation.peek', { parentSessionId: 's-me' }, dDeps);
  const humanPinnedMany = await dReg.invoke(human, 'delegation.peek', { parentSessionIds: ['s-me'] }, dDeps);
  t.ok('関所: 人は名指さない一覧だけを選んでいる所（tenant-a）に狭め、親・タスクを名指した読みは狭めない',
    humanAll.result?.tasks === 't-team' && humanAll.result.one === 't-team' && humanPinned.result?.tasks === 't-team,t-me,t-orphan'
    && humanPinnedMany.result?.tasks === 't-team,t-me,t-orphan', JSON.stringify([humanAll, humanPinned, humanPinnedMany]));
  const otherOp = await dReg.invoke(mcp('s-agent'), 't.other', {}, dDeps);
  t.ok('関所: delegation.* でない op の ctx.delegation は狭めない', otherOp.ok && otherOp.result.tasks === 't-team,t-me,t-orphan', JSON.stringify(otherOp));
  t.ok('関所: sessionInWorkspace は AI だけに渡し、その会話の所の会話かを答える', meSees.result.inside === 'false,true' && humanAll.result.inside === 'none', JSON.stringify([meSees.result, humanAll.result]));
  t.ok('関所: workspaceOfActor に呼んだ op を渡す（会話を作る op だけ所の覚え直しを待つため）', opsAsked.includes('delegation.peek') && opsAsked.includes('t.other'), opsAsked.join());

  const fixedNarrow = createFixedScopeNarrow({ workspaceId: 'tenant-a', delegation: delegationStub, access: async (ws) => allowedIn(ws) });
  const fixedDeps = { locale: 'ja', modeOf, narrow: fixedNarrow, delegation: delegationStub, sessions: { list: () => [] }, app: {} };
  const fixedList = await dReg.invoke(human, 'delegation.peek', {}, fixedDeps);
  const fixedPinned = await dReg.invoke(human, 'delegation.peek', { taskIds: ['t-me'] }, fixedDeps);
  const fixedOther = await dReg.invoke(human, 't.other', {}, fixedDeps);
  t.ok('画面の関所（所を固定）: 名指さない委譲の一覧だけを狭め、名指した読み・ほかの op はそのまま',
    fixedList.result?.tasks === 't-team' && fixedPinned.result?.tasks === 't-team,t-me,t-orphan' && fixedOther.result?.tasks === 't-team,t-me,t-orphan',
    JSON.stringify([fixedList, fixedPinned, fixedOther]));

  // ---- 置き換えられた会話あての sessions.send の転送先も、同じ所の会話に限る
  {
    const where = { caller: null, old: null, 'new-mine': null, stale: null, 'new-team': 'tenant-a' };
    const forwardTo = { old: 'new-mine', stale: 'new-team' };
    const ASK = { scope: 'workspace', autonomy: 'ask', label: 'ask' };
    const sent = [];
    const get = async (id) => (Object.hasOwn(where, id) ? { row: { id, title: id } } : null);
    const fwdNarrow = createOpsNarrow({ locale: 'ja',
      workspaceOfActor: async (actor) => where[actor.sessionId] ?? null,
      access: async (ws) => (id) => Object.hasOwn(where, id) && where[id] === ws,
      sessionsFor: (ws) => ({ get: async (id) => (where[id] === ws ? get(id) : null) }), appFor: () => ({}) });
    const fwdDeps = { locale: 'ja', modeOf: async () => ASK, botOfSession: async () => null, narrow: fwdNarrow, sessions: { get },
      conversations: { modesOf: async () => [ASK], refused: async () => {}, send: async (a) => { sent.push(a.sessionId); return { id: `m${sent.length}`, status: 'queued' }; } },
      currentSessionOf: async (id) => forwardTo[id] ?? id };
    const send = (id) => fullRegistry.invoke({ by: 'agent', via: 'mcp', sessionId: 'caller' }, 'sessions.send', { sessionId: id, text: '続きを' }, fwdDeps);
    const same = await send('old');
    t.ok('sessions.send の転送先が同じ所の会話なら、今までどおり転送する', same.ok && same.result.sessionId === 'new-mine' && same.result.forwardedFrom === 'old' && sent.join() === 'new-mine', JSON.stringify(same));
    const crossed = await send('stale');
    const none = await send('no-such');
    t.ok('転送先がほかの所の会話なら、送ろうとした会話が無いのと同じ SESSION_NOT_FOUND で断る（送らない・転送先を明かさない）',
      crossed.code === 'SESSION_NOT_FOUND' && none.code === 'SESSION_NOT_FOUND' && sent.length === 1 && !JSON.stringify(crossed).includes('new-team')
      && crossed.error?.replace('stale', 'X') === none.error?.replace('no-such', 'X'), JSON.stringify([crossed, none]));
  }
}
