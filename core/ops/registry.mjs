// 操作の一覧（レジストリ）。画面・MCP・CLI が外へ出す操作の正本。
//
// 操作は defineOp、設定は defineSetting で定義し、createRegistry で集める。口はすべて registry.invoke を通り、
// 入力の検査・権限（policy.mjs）・記録・伏せ字をここで 1 回だけ行う。handler は人間の操作と同じ store・同じイベントを使う。
//
// 説明は辞書キー（agent: 名前空間）で持つ。操作は `agent:ops.<id>.summary`、設定は `agent:settings.<key>`、
// 引数の説明は zod の .describe('agent:ops.<id>.<引数>')。口が言語で引く（会話の言語・CLI は PC の言語）。
//
// i18n-dynamic: agent:ops.
// i18n-dynamic: agent:settings.
import crypto from 'node:crypto';
import { z } from 'zod';
import { agentT, i18n, agentLocaleOf, FALLBACK } from '../i18n.mjs';
import { RISKS, decide, maxRisk } from './policy.mjs';
import { treatmentsIn, whenStoppedProblem } from '../../web/stopped-when.mjs';
import { validShows } from '../../web/shows-rule.mjs';

const ID_RX = /^[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*){1,2}$/;
const KEY_RX = /^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)*$/;
const APPROVAL_WORDS_RX = /^[a-z][a-zA-Z]*$/;

export const MCP_SURFACES = ['direct', 'catalog'];
export const MASK = '••••';

/** code を持つ失敗。handler が投げると、invoke が { ok: false, code } にして返す（それ以外の例外はそのまま投げる）。 */
export class OpError extends Error {
  constructor(code, message, extra = {}) {
    super(message ?? code);
    this.name = 'OpError';
    this.code = code;
    Object.assign(this, extra);
  }
}

const isZodObject = (schema) => schema?._zod?.def?.type === 'object' && typeof schema.strict === 'function';
const fail = (what, why) => { throw new Error(`ops: ${what}: ${why}`); };

/**
 * 操作を定義する。
 * 必須: id・summary・risk・input・surfaces・handler。read は output も。write は riskReason（なぜ guarded でないか）も。
 * surfaces.ui の op は whenStopped（組織のクラウドが止まっている間の扱い。web/stopped-when.mjs）も。
 */
export function defineOp(def) {
  const id = def?.id;
  if (typeof id !== 'string' || !ID_RX.test(id)) fail(String(id), 'id must be <area>.<verb> or <area>.<sub>.<verb> (each part starts with a lowercase letter followed by letters or digits)');
  if (def.summary !== `agent:ops.${id}.summary`) fail(id, `summary must be agent:ops.${id}.summary`);
  if (!RISKS.includes(def.risk)) fail(id, `risk must be one of ${RISKS.join(' / ')}`);
  if (!isZodObject(def.input)) fail(id, 'input must be z.object(…) (z.object({}) for no arguments)');
  if (def.humanSecretOutput && (def.risk !== 'human-only' || def.surfaces?.ui !== true || def.surfaces?.mcp || def.surfaces?.cli)) fail(id, 'secret output requires a human-only UI operation');
  if (def.risk === 'read' && !def.output) fail(id, 'a read op needs an output schema');
  if (def.output && typeof def.output.parse !== 'function') fail(id, 'output must be a zod schema');
  if (def.risk === 'write' && !(typeof def.riskReason === 'string' && def.riskReason.trim()))
    fail(id, 'a write op needs riskReason (why it is not guarded); the default for writes is guarded');
  if (def.riskOf !== undefined && typeof def.riskOf !== 'function') fail(id, 'riskOf must be a function (ctx, args) => risk');
  if ((def.risk === 'guarded' || def.riskOf) && typeof def.confirm !== 'function')
    fail(id, 'an op that can be guarded needs confirm(ctx, args) (the approval card line and the receipt)');
  // 承認カードの言葉の組（見出し・項目名・許可のボタン・畳んだ 1 行・⚠・通知）。画面の辞書 ui:chat.opApproval.<組> にある。無ければ共通の言葉
  if (def.approvalWords !== undefined && !(typeof def.approvalWords === 'string' && APPROVAL_WORDS_RX.test(def.approvalWords)))
    fail(id, 'approvalWords must be a word set name of ui:chat.opApproval (lowercase start, letters only)');
  if (def.approvalWords !== undefined && typeof def.confirm !== 'function') fail(id, 'approvalWords is for an op that can be guarded (it has confirm)');
  if (def.scope !== undefined && !['session', 'global'].includes(def.scope)) fail(id, 'scope must be session | global');
  if (typeof def.handler !== 'function') fail(id, 'handler is required');
  if (def.legacyAliases !== undefined && !(Array.isArray(def.legacyAliases) && def.legacyAliases.every((n) => typeof n === 'string' && n)))
    fail(id, 'legacyAliases must be an array of WS command names');
  if (def.uiHandler !== undefined && typeof def.uiHandler !== 'function') fail(id, 'uiHandler must be a function (ctx, args) => result');
  if (def.uiHandler && def.surfaces?.ui !== true) fail(id, 'uiHandler needs surfaces.ui: true');
  // 組織のクラウドが止まっている間の扱い。画面から呼べる op は必ず決める（書き方は web/stopped-when.mjs）。画面から呼ばない op には持たせない
  if (def.surfaces?.ui === true) {
    const argNames = isZodObject(def.input) ? Object.keys(def.input.shape) : undefined;
    const problem = def.whenStopped === undefined ? 'is required for a UI op (what happens while the organization cloud is stopped)' : whenStoppedProblem(def.whenStopped, argNames);
    if (problem) fail(id, `whenStopped ${problem}`);
    if (treatmentsIn(def.whenStopped).includes('read') && def.risk !== 'read') fail(id, 'whenStopped read is for a read op (the stopped cloud only answers reads)');
  } else if (def.whenStopped !== undefined) fail(id, 'whenStopped is for an op with surfaces.ui: true');
  // 直に出すツールの入力から外す引数（毎ターン載る文の量を増やさない。list_ops の input と call_op では使える）。省ける引数だけ
  if (def.directOmit !== undefined) {
    if (def.surfaces?.mcp !== 'direct') fail(id, 'directOmit is for an op with surfaces.mcp: direct');
    const shape = isZodObject(def.input) ? def.input.shape : {};
    if (!(Array.isArray(def.directOmit) && def.directOmit.every((n) => typeof n === 'string' && shape[n]?.safeParse(undefined).success)))
      fail(id, 'directOmit must name optional inputs');
  }

  const s = def.surfaces;
  if (!s || typeof s.ui !== 'boolean') fail(id, 'surfaces.ui (true | false) is required');
  if (s.mcp !== false && !MCP_SURFACES.includes(s.mcp)) fail(id, `surfaces.mcp must be false | ${MCP_SURFACES.join(' | ')}`);
  if (!(s.cli === false || s.cli === true || (s.cli && Array.isArray(s.cli.path)))) fail(id, 'surfaces.cli must be true | false | { path, positional? }');
  if (def.risk === 'human-only' && (s.mcp !== false || s.cli !== false)) fail(id, 'a human-only op must not be on MCP or CLI (surfaces.mcp and surfaces.cli are false)');

  return Object.freeze({
    ...def,
    kind: 'op',
    scope: def.scope ?? 'global',
    modeGate: def.modeGate !== false,
    hostScreenOnly: def.hostScreenOnly === true,
    input: def.input.strict(),
  });
}

/**
 * 設定を定義する。settings.list / get / schema / set の 4 操作はこの一覧から作る。
 *   必須: key・summary・risk・schema（読んだ値の形）・default・read(ctx)。write が無ければ読むだけ（readOnly）
 *   書く設定（write あり）:
 *     normalize(ctx, input, { before, backend })  渡された値の検査と、書いたあとの値。{ after, arg? } を返す（INVALID は OpError で投げる）。無ければ schema で検査して after = 入力
 *     write(ctx, arg, { before, backend })         arg（無ければ after）を保存し、人間の操作と同じ配信を出す
 *     writeSchema                                   settings.set の value の形（読んだ値と違うときだけ。既定は schema）
 *   riskOf(before, after) は、関所を緩める向きだけ 'guarded' を返す（定義の risk を下げられない）。riskOf を持つ設定は riskExamples
 *   （[{ before, after, risk }]。tests/unit/ops-settings.mjs が riskOf と突き合わせる）を書く。
 *   sync（boolean、既定 true）: Plus の同期でほかの PC へ運ぶか。human-only・guarded・riskOf・読むだけの設定は false にする
 *   範囲（docs/specs/host.md）: 置ける範囲は prefKeys の範囲の表（core/settings-scope.mjs）で決まる。
 *     reset: false   settings.reset で範囲の層から外すのを断る（書く順や、モジュールが持つ状態を崩す設定）
 *     perBackend     読む値が既定のエージェントの行（backends[backend]）にある設定。出どころもその行で見る
 *   shows（必須）: 画面に出すのはどの画面（desktop・browser）とどのホスト（pc・cloud）か。書き方は web/shows-rule.mjs、
 *     判定は web/setting-shows.mjs の shows()。web/ は写し（node scripts/generate-setting-shows.mjs）を読む。一覧・取得の答えには出さない
 */
export function defineSetting(def) {
  const key = def?.key;
  if (typeof key !== 'string' || !KEY_RX.test(key)) fail(String(key), 'key must be dot-separated, starting with a lowercase letter');
  if (def.summary !== `agent:settings.${key}`) fail(key, `summary must be agent:settings.${key}`);
  if (!RISKS.includes(def.risk)) fail(key, `risk must be one of ${RISKS.join(' / ')}`);
  if (typeof def.schema?.parse !== 'function') fail(key, 'schema must be a zod schema');
  if (!('default' in def)) fail(key, 'default is required');
  if (typeof def.read !== 'function') fail(key, 'read is required');
  if (!validShows(def.shows)) fail(key, 'shows is required: { screens: [desktop | browser], hosts: [pc | cloud] } (web/shows-rule.mjs)');
  if (def.write !== undefined && typeof def.write !== 'function') fail(key, 'write must be a function (ctx, arg, { before, backend }) => void');
  if (def.normalize !== undefined && typeof def.normalize !== 'function') fail(key, 'normalize must be a function (ctx, input, { before, backend }) => { after, arg? }');
  if (def.writeSchema !== undefined && typeof def.writeSchema?.parse !== 'function') fail(key, 'writeSchema must be a zod schema');
  if (def.risk === 'write' && !(typeof def.riskReason === 'string' && def.riskReason.trim())) fail(key, 'a write setting needs riskReason');
  if (def.riskOf !== undefined && typeof def.riskOf !== 'function') fail(key, 'riskOf must be a function (before, after) => risk');
  if (def.riskOf && !(Array.isArray(def.riskExamples) && def.riskExamples.length && def.riskExamples.every((e) => RISKS.includes(e?.risk) && 'before' in e && 'after' in e)))
    fail(key, 'a setting with riskOf needs riskExamples: [{ before, after, risk }]');
  if (def.sync !== undefined && typeof def.sync !== 'boolean') fail(key, 'sync must be a boolean');
  if (def.reset !== undefined && def.reset !== false) fail(key, 'reset must be false or omitted');
  if (def.perBackend !== undefined && typeof def.perBackend !== 'boolean') fail(key, 'perBackend must be a boolean');
  if (def.sync !== false && (def.risk === 'human-only' || def.risk === 'guarded' || def.riskOf || def.write === undefined))
    fail(key, 'a human-only, guarded, riskOf or read-only setting must be sync: false');
  // prefs.json に書くキー（既定は key 自身）。tests/lint-ops.mjs が「prefs に書くキーは設定の一覧にある」の照合に使う
  const prefKeys = def.prefKeys ?? [key];
  if (!Array.isArray(prefKeys) || !prefKeys.every((k) => typeof k === 'string' && k)) fail(key, 'prefKeys must be an array of strings');
  return Object.freeze({ ...def, kind: 'setting', prefKeys, readOnly: def.write === undefined, sync: def.sync !== false });
}

/** 口 → surfaces の欄。human は画面、agent は via で決まる（cli は CLI、mcp と mcp-stdio は MCP）。 */
export function surfaceOf(principal) {
  if (principal?.by === 'human') return 'ui';
  return principal?.via === 'cli' ? 'cli' : 'mcp';
}

/** MCP に直に出すツールの名前。決めてある操作は動詞が先（search_sessions）。無ければ id の . を _ にする（sessions.foo → sessions_foo） */
export const DIRECT_TOOL_NAMES = {
  'sessions.search': 'search_sessions',
  'sessions.get': 'get_session',
  'sessions.read': 'read_session',
  'settings.get': 'get_setting',
  'settings.set': 'set_setting',
};
const directToolName = (op) => DIRECT_TOOL_NAMES[op.id] ?? op.id.replace('.', '_');

const onSurface = (op, surface) => (surface === 'ui' ? op.surfaces.ui : surface === 'cli' ? Boolean(op.surfaces.cli) : op.surfaces.mcp !== false);

/** JSON Schema の description（辞書キー）を言語で引く。引けなければキーのまま残す（T7 が落とす）。 */
function localize(node, locale) {
  if (Array.isArray(node)) return node.map((n) => localize(n, locale));
  if (!node || typeof node !== 'object') return node;
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    out[k] = k === 'description' && typeof v === 'string' && v.startsWith('agent:') ? agentT(locale, v.slice('agent:'.length)) : localize(v, locale);
  }
  return out;
}

/**
 * 診断用の引数は、操作の一覧（/api/ops・pleiad_control の tools/list・CLI の help）には出さない。
 * 入力としては受け付ける（handler は args から読む）が、AI に渡す文の量（tools/list の上限）を増やさない。
 * 既存の会話の get/read を調べるときだけ使う includeInternal が該当する（Issue #180）。
 */
const DIAGNOSTIC_INPUTS = new Set(['includeInternal']);

/** zod → JSON Schema。変換できない入力（Date・関数など）は投げる（T8）。 */
export function inputJsonSchema(op, locale) {
  const schema = z.toJSONSchema(op.input, { unrepresentable: 'throw', io: 'input' });
  for (const key of DIAGNOSTIC_INPUTS) {
    if (!schema?.properties?.[key]) continue;
    delete schema.properties[key];
    if (Array.isArray(schema.required)) {
      schema.required = schema.required.filter((name) => name !== key);
      if (!schema.required.length) delete schema.required;
    }
  }
  return locale === undefined ? schema : localize(schema, locale);
}

const SECRET_KEY = /(secret|token|password|passwd|api[_-]?key|authorization|credential|cookie)s?$/i;

/** 返す前の伏せ字。秘密らしい名前の欄の文字列を伏せる（hasKey のような真偽・個数は残る）。出力の型で秘密を持たせないのが本筋で、これは最後の網。 */
export function maskOutput(value, key = '') {
  if (Array.isArray(value)) return value.map((v) => maskOutput(v));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, maskOutput(v, k)]));
  if (typeof value === 'string' && value !== '' && SECRET_KEY.test(key)) return MASK;
  return value;
}

/** キーを並べ替えた JSON（受領証の元。同じ内容なら同じ文字列になる） */
export function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}

/** 承認の受領証。承認した変更（操作・引数・承認時の前の値）の印。書く直前に今の値で作り直して合わなければ、別の変更として聞き直す */
export const receiptOf = (opId, args, before) => crypto.createHash('sha256').update(stableStringify([opId, args, before ?? null])).digest('hex').slice(0, 32);

// 通常の呼び出しと、承認後に別途走る処理の両方で、切る前と失敗の返りに同じ一覧を使う。
async function withMaskedErrors(ctx, fn) {
  if (ctx.principal.by !== 'agent' || !ctx.secretMaskForActor) return fn();
  const mask = await ctx.secretMaskForActor(ctx.principal);
  if (!mask) return fn();
  ctx.secretMask = mask;
  try {
    const reply = await fn();
    return reply.ok ? reply : mask.deep(reply);
  } catch (err) {
    // HTTP や委譲の口が例外の文を返す。元の例外を変更せず、型・コード・発生場所を保つ。
    if (!err || typeof err !== 'object') throw mask.json(err);
    const message = mask.json(String(err.message ?? err));
    if (message === err.message) throw err;
    const props = Object.getOwnPropertyDescriptors(err);
    props.message = { value: message, writable: true, configurable: true };
    if (typeof err.stack === 'string') props.stack = { value: mask.json(err.stack), writable: true, configurable: true };
    throw Object.create(Object.getPrototypeOf(err), props);
  }
}

// 許可のあとに値が変わって聞き直す上限（これを超えて変わり続けたら STALE）
const RECEIPT_RETRIES = 2;

/**
 * 承認が要る呼び出し（policy の ask）。承認を待たずに返す。
 * confirm(ctx, args) が承認カードに出す変更（{ key, rows, loosens } か説明の文字列）を返し、
 * deps.approve({ op, change, receipt, reason, actor, requestId?, proceed }) が会話にカードを出して { pending: true, requestId } か
 * { allow: false, code } をすぐ返す。人が許可したら、サーバーが proceed() を呼ぶ: 前の値を読み直して受領証を作り直し、
 * 合えば run()（記録と実行）の返り、合わなければ同じ requestId で聞き直して承認待ちの返り（変わり続けたら STALE）。
 */
async function approval(ctx, op, args, failure, run) {
  if (typeof ctx.approve !== 'function') return failure('NEEDS_APPROVAL', { id: op.id }, { decision: 'ask' });
  const describe = async () => {
    const c = await op.confirm(ctx, args);
    return typeof c === 'string' ? { note: c, before: null } : c;
  };
  const reason = typeof args?.reason === 'string' ? args.reason : null;
  const ask = async (attempt, requestId) => {
    let change;
    try { change = await describe(); }
    catch (err) {
      if (err instanceof OpError) return { ok: false, code: err.code, error: err.message, decision: 'ask' };
      throw err;
    }
    const receipt = receiptOf(op.id, args, change.before);
    let id = requestId;
    const proceed = () => withMaskedErrors(ctx, async () => {
      if (receiptOf(op.id, args, (await describe()).before) === receipt) return run();
      return attempt < RECEIPT_RETRIES ? ask(attempt + 1, id) : failure('STALE', { id: op.id }, { decision: 'ask' });
    });
    const answer = await ctx.approve({ op: op.id, change: { ...change, op: op.id, ...(op.approvalWords ? { words: op.approvalWords } : {}) }, receipt, reason, actor: ctx.actor, ...(requestId ? { requestId } : {}), proceed });
    if (!answer?.pending) return failure(answer?.code ?? 'DENIED', { id: op.id }, { decision: 'ask' });
    id = answer.requestId;
    return pendingResult(ctx.locale, op.id, change.key, op.approvalWords, id);
  };
  return ask(0, null);
}

/** 承認待ちの返り値。エージェントへの文（会話の言語）と requestId。結果は後で会話に届く */
function pendingResult(locale, opId, key, words, requestId) {
  const message = opId === 'settings.set' || opId === 'settings.reset'
    ? agentT(locale, 'ops.pending', { target: targetText(locale, opId, key), requestId })
    : agentT(locale, 'ops.pendingOp', { ...approvalWords(locale, words), requestId });
  return { ok: true, pending: true, decision: 'ask', result: { status: 'pending', code: 'PENDING_APPROVAL', requestId, message } };
}

/** 操作の結果と承認待ちに使う言葉。未定義の組は共通の操作の言葉にする。 */
export function approvalWords(locale, words) {
  const lng = agentLocaleOf(locale) ?? FALLBACK;
  const set = typeof words === 'string' && APPROVAL_WORDS_RX.test(words) && i18n.getResource(lng, 'agent', `ops.approvalWords.${words}`) ? words : 'op';
  return Object.fromEntries(['target', 'done', 'notDone', 'failed'].map((field) => [field, agentT(locale, `ops.approvalWords.${set}.${field}`)]));
}

/**
 * エージェントへの設定の文に入れる対象。画面でのラベルとキー（ラベルの辞書 agent:ops.settingLabel.<key> にある設定。
 * 無ければキーだけ）
 */
export function targetText(locale, opId, key) {
  if (!key) return agentT(locale, 'ops.opTarget', { id: opId });
  // i18n-dynamic: agent:ops.settingLabel.
  const path = `ops.settingLabel.${key}`;
  const label = [agentLocaleOf(locale), FALLBACK].map((lng) => lng && i18n.getResource(lng, 'agent', path)).find((x) => typeof x === 'string');
  return label
    ? agentT(locale, 'ops.settingTargetLabeled', { label, key })
    : agentT(locale, 'ops.settingTarget', { key });
}

const issuesOf = (error) => error.issues.map((i) => ({ path: i.path.join('.'), code: i.code, message: i.message }));

export function createRegistry({ ops = [], settings = [] } = {}) {
  const byId = new Map();
  const byLegacy = new Map();
  for (const op of ops) {
    if (op?.kind !== 'op') throw new Error('ops: createRegistry ops must come from defineOp');
    if (byId.has(op.id)) throw new Error(`ops: duplicate id: ${op.id}`);
    byId.set(op.id, op);
    // legacyAliases: 同じ操作を別の引数の形で呼ぶ WS のコマンド（画面が持つ形のまま。例: setAutoCompaction は settings.set の compaction.auto）
    for (const name of [op.legacyCommand, ...(op.legacyAliases ?? [])].filter(Boolean)) {
      if (byLegacy.has(name)) throw new Error(`ops: duplicate legacyCommand: ${name}`);
      byLegacy.set(name, op);
    }
  }
  const settingsByKey = new Map();
  for (const s of settings) {
    if (s?.kind !== 'setting') throw new Error('ops: createRegistry settings must come from defineSetting');
    if (settingsByKey.has(s.key)) throw new Error(`ops: duplicate setting key: ${s.key}`);
    settingsByKey.set(s.key, s);
  }

  /** その主体から見える操作（その口に出していて、policy が hidden にしないもの）。 */
  function list(principal) {
    const surface = surfaceOf(principal);
    return [...byId.values()].filter((op) => onSurface(op, surface) && decide(principal, op.risk).decision !== 'hidden');
  }

  /**
   * 関所。すべての口はここを通る。
   *   principal  { by: 'human', via?: 'ui', local?: boolean } | { by: 'agent', via: 'mcp'|'cli'|'mcp-stdio', sessionId?: string }
   *   deps       handler へ渡す依存。ほかに locale（失敗の文の言語）・modeOf(sessionId)（束縛された会話の承認モード）・audit(entry)・
   *              narrow(actor, args, op)（主体のワークスペースへ狭める。返した欄を ctx に重ねる。core/ops/workspace-scope.mjs）
   * 返り値: { ok: true, result, decision } | { ok: false, code, error, issues?, decision? } |
   *         承認待ち { ok: true, pending: true, result: { status: 'pending', code: 'PENDING_APPROVAL', requestId, message }, decision: 'ask' }
   */
  async function invoke(principal, id, args, deps = {}) {
    const ctx = { ...deps, principal };
    return withMaskedErrors(ctx, async () => {
      try {
        const call = () => invokeUnchecked(principal, id, args, ctx);
        return principal.by === 'agent' && principal.sessionId && deps.withSessionWrite
          ? await deps.withSessionWrite(principal.sessionId, call) : await call();
      } catch (err) {
        if (err instanceof OpError) return { ok: false, code: err.code, error: err.message };
        throw err;
      }
    });
  }
  async function invokeUnchecked(principal, id, args, deps = {}) {
    const locale = deps.locale;
    const failure = (code, params, extra) => ({ ok: false, code, error: agentT(locale, `ops.errors.${code}`, params), ...extra });
    const notFound = () => failure('NOT_FOUND', { id: String(id) });

    const op = typeof id === 'string' ? byId.get(id) : undefined;
    if (!op || !onSurface(op, surfaceOf(principal))) return notFound();
    // 人間以外には、human-only が在ることを明かさない（見つからないのと同じに見せる）
    if (decide(principal, op.risk).decision === 'hidden') return notFound();

    if (op.hostScreenOnly && !(principal.by === 'human' && principal.local === true)) return failure('HOST_SCREEN_ONLY');

    // 旧画面の要求は、新しい必須項目の検証より先に更新を案内する。
    if (id.startsWith('call.') && op.input.shape.version && !op.input.shape.version.safeParse(args?.version).success) return failure('CALL_UPDATE_REQUIRED');
    const parsed = op.input.safeParse(args ?? {});
    if (!parsed.success) {
      const issues = issuesOf(parsed.error);
      return failure('INVALID', { detail: issues.map((i) => `${i.path || '(root)'}: ${i.message}`).join('; ') }, { issues });
    }
    deps.validateInput?.(op.id, parsed.data);

    // 束縛された会話の承認モード（agent だけ）。引けなければ policy が弱い側に倒す
    const sessionId = principal.by === 'agent' && principal.sessionId ? principal.sessionId : null;
    const mode = sessionId ? await deps.modeOf?.(sessionId) : undefined;
    const subject = { by: principal.by, sessionId, mode };
    const actor = { by: principal.by, ...(principal.via ? { via: principal.via } : {}), ...(sessionId ? { sessionId } : {}) };
    // 主体のワークスペースへ狭める（core/ops/workspace-scope.mjs）。handler が見る会話の一覧・検索を差し替え、
    // ほかのワークスペースの会話を名指す引数を断る（OpError を投げる）。無ければ今までどおり全部を見る
    const narrowed = deps.narrow ? await deps.narrow(actor, parsed.data, op) : null;
    const ctx = { ...deps, ...narrowed, actor, principal, op, registry: api };

    // 値に依って危険度が上がる操作は、定義の risk より下げない
    let risk = op.risk;
    if (op.riskOf) {
      let raised;
      try { raised = await op.riskOf(ctx, parsed.data); }
      catch (err) { if (err instanceof OpError) return { ok: false, code: err.code, error: err.message }; throw err; }
      if (!RISKS.includes(raised)) throw new Error(`ops: riskOf of ${op.id} returned an invalid risk: ${raised}`);
      risk = maxRisk(risk, raised);
    }

    const verdict = decide(subject, risk, { modeGate: op.modeGate });
    if (verdict.decision === 'hidden') return notFound();
    if (verdict.decision === 'deny') return failure(verdict.code, { id: op.id }, { decision: 'deny' });
    const run = async () => {
      if (risk !== 'read') await deps.audit?.({ op: op.id, risk, reason: verdict.reason, actor, sessionScope: op.scope });
      try {
        // 画面（人）には、画面が読む全量の形を返せる（uiHandler）。AI・CLI は handler の、件数と字数に上限のある形
        const handle = () => op.uiHandler && principal.by === 'human' ? op.uiHandler(ctx, parsed.data) : op.handler(ctx, parsed.data);
        const result = principal.by === 'agent' && sessionId && deps.withSessionWrite
          ? await deps.withSessionWrite(sessionId, handle) : await handle();
        const shown = ctx.secretMask ? ctx.secretMask.deep(result) : result;
        return { ok: true, result: op.humanSecretOutput && principal.by === 'human' && principal.via === 'ui' ? result : maskOutput(shown ?? null), decision: verdict.decision };
      } catch (err) {
        if (err instanceof OpError) return { ok: false, code: err.code, error: err.message, decision: verdict.decision };
        throw err;
      }
    };
    // 会話の承認カード（askPermission の settingChange）。待たずに承認待ち（PENDING_APPROVAL）を返し、人が許可したら run する。
    // 許可のあとに値が変わっていれば（受領証が合わない）聞き直す。承認の口が無い呼び出し（単体の検査）は NEEDS_APPROVAL
    if (verdict.decision === 'ask') return approval(ctx, op, parsed.data, failure, run);
    return run();
  }

  /**
   * 主体から見える操作の説明（GET /api/ops と pleiad_control の tools/list の元。JSON にできる）。
   * 説明と入力のスキーマの description は locale の言語。口が違っても同じ操作は同じ形で出る
   */
  function describe(principal, locale) {
    return list(principal).map((op) => {
      const input = inputJsonSchema(op, locale);
      return {
        id: op.id,
        summary: agentT(locale, op.summary.slice('agent:'.length)),
        risk: op.risk,
        scope: op.scope,
        input,
        ...(op.directOmit ? { toolInput: { ...input, properties: Object.fromEntries(Object.entries(input.properties).filter(([k]) => !op.directOmit.includes(k))) } } : {}),
        mcp: op.surfaces.mcp,
        tool: op.surfaces.mcp === 'direct' ? directToolName(op) : null,
        cli: op.surfaces.cli === true ? { path: op.id.split('.') } : op.surfaces.cli || null,
      };
    });
  }

  const api = {
    ops: [...byId.values()],
    settings: [...settingsByKey.values()],
    get: (id) => byId.get(id),
    getLegacy: (command) => byLegacy.get(command),
    getSetting: (key) => settingsByKey.get(key),
    legacyCommands: () => new Set(byLegacy.keys()),
    list,
    describe,
    invoke,
  };
  return api;
}
