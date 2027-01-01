// OpenAI Codex（公式 `codex` CLI の app-server）のバックエンド。
//
// プロトコルの正は `codex app-server generate-json-schema --out <dir>` が出す JSON Schema
// （`temporary/codex-schema/`、追跡外）。ここで使っている method 名とフィールド名は
// すべてそこから取った。**推測で足していない**。
//
// Claude との違いで効いてくるのは3つ:
//   1. **セッション id が開始前に確定する**（thread/start が thread.id を返す）。
//      だから `session` イベントを turn/start より前に出せる。
//   2. **承認が server -> client の JSON-RPC request** で来る。応答の形は承認の種類ごとに違う
//      （decision の enum が commandExecution と fileChange で違い、permissions には decision が無い）。
//   3. **ツールが「アイテム」として表現される**。item/started で始まり item/completed で終わる。
//      fileChange の承認要求には中身が入っていない（itemId だけ）ので、
//      item/started で見た item を覚えておいて承認カードに載せる。
import fs from 'node:fs';
import os from "node:os";
import { codexQuota, createCodexMeter } from '../usage.mjs';
import { codexLimitError, codexModelError, codexResetOf } from './codex-limit.mjs';
import { rpc as defaultRpc, withCodexEnvironment } from './codex-rpc.mjs';
import { commandActivity } from "./codex-background.mjs";
import { createTerminalTracker } from "./codex-background.mjs";
import { codexContextRpc } from './context-options.mjs';
import { promptTitle } from '../prompt-title.mjs';
import { CodexRpc as BaseCodexRpc } from './codex-rpc.mjs';
import { configureCodexHeld, heldAppServer as heldForAccount, acquireHeldAppServer, acquireHeldTurnAppServer } from './codex-held.mjs';
import { codexAccountKey, codexDefaultHome, prepareCodexAccount, readCodexCredential, validateCodexAccount, codexAccountLoggedOut, markCodexLoggedOut } from './codex-accounts.mjs';
import { ADOPT_TURN_MARK } from '../adopt.mjs';
import { codexHooksState, codexListProblem } from '../hooks-plan.mjs';
import { maskText } from '../hooks-config.mjs';
import crypto from 'node:crypto';
import { undelivered } from './undelivered.mjs';
import { codexCompatTools, normalizeCompatTool } from './codex-compat-tools.mjs';
import { codexCompatThread, isCodexCompatProviderId, redactSecret } from '../compat-endpoints.mjs';
import { endpointContextTokens } from '../endpoint-context.mjs';
import { CODEX_FALLBACK_CONTEXT_TOKENS } from '../codex-model-catalog.mjs';
import { MAX_RESULT_CHARS, cutText } from "./shared.mjs";
import { codexComputerConfig, codexComputerName, computerFailed, computerPrompt, computerResult, computerToolInput, mcpText } from "./computer-delivery.mjs";
import { readTurnRejections, rolloutPathOf, rolloutSize } from "./codex-rejections.mjs";
import { readThread, readThreadTail } from "./codex-history.mjs";
import { unknownField, listThreadsOfKinds, createThreadListMemo, codexSessionsStamp } from './codex-list.mjs';
import { createCodexOrigins } from '../external-origin.mjs';
import { BROWSER_SERVER } from "../browser-bridge.mjs";
import { CONTROL_SERVER } from "../ops/surfaces/mcp.mjs";
import { MCP_TOOL_TIMEOUT_SEC } from "../execution-limits.mjs";
import { SHELL_SERVER } from "../shell-bridge.mjs";
import * as store from '../store.mjs';
import { t, agentT } from "../i18n.mjs";
import { loginCancelledError, loginTimeoutError } from "../auth/login-watch.mjs";
import { stripInjectedContext } from "../system-messages.mjs";
import { CAPABILITY_STATES, AGENT_TRAITS } from './agent-marks.mjs';
import { compareCliVersions, inspectCliSelection, probeCliExecutable, cliPrefKeyOf, sameExecutablePath } from '../cli-installation.mjs';
import { limitError } from './limit-error.mjs';

const NL = String.fromCharCode(10);

const executableStartListeners = new Set();
const notifyExecutableStart = () => {
  for (const fn of [...executableStartListeners]) {
    try { fn(); } catch (error) { console.error('  codex: 実行ファイルの開始の知らせに失敗:', String(error?.message ?? error)); }
  }
};

// Each app-server owns its model/config caches, loaded threads, terminal watchers
// and handover metadata. Keeping these in one instance avoids cross-account
// cache hits and notifications, including helpers called outside runTurn.
export function createCodexBackend({ rpc = defaultRpc, account = null, env = null, modelRpc = null } = {}) {
const nativeRpc = rpc;
const heldAppServer = () => heldForAccount(account);
// 待っているログインをやめる口（auth.cancel）
const loginCancels = new Set();
class CodexRpc extends BaseCodexRpc {
  constructor(config = {}, options = {}) { super({ ...(account ? { cli_auth_credentials_store: 'file' } : {}), ...config }, { ...(env ? { env } : {}), ...options }); }
}
const contextRpc = async (context, cwd, native, { held = true } = {}) => {
  // ターン専用の app-server（Pleiad がコンテキストを持つ会話）も保持役の子に載せる（無停止の更新 段 2b）。
  // 載せられなければ今の流れ（このサーバーの子。サーバーの入れ替えで止まる）。圧縮のターンは載せない（付け直さないので、残すと止める人が居なくなる）
  const client = await withCodexEnvironment(env, () => codexContextRpc(context, cwd, native, {
    acquire: held ? config => acquireHeldTurnAppServer(config, { env, account }) : null,
  }));
  if (account) client.config.cli_auth_credentials_store = 'file';
  return client;
};

// 共有の app-server を保持役の子に載せるときの置き場（core/backends/codex-held.mjs）。データ置き場は store が持つ
configureCodexHeld({ dataDir: () => store.dataDir });

/**
 * 承認モード。approvalPolicy × sandbox の組に id を付けたもの（docs/specs/host.md）。
 *
 * spec の表は auto を `on-failure` に写していたが、**現行スキーマの AskForApproval に
 * on-failure は無い**（untrusted / on-request / never / granular の4つだけ）。
 * 「聞く回数」が spec の意図した順に並ぶよう untrusted -> on-request -> never に割り当てた。
 */
// label / note はゲッター（サーバーの言語は実行中に変わる。core/i18n.mjs）
const MODES = {
  ask:      { get label() { return t("modes.ask"); },      get short() { return t("modesShort.ask"); },      get note() { return t("codex.modes.ask"); },      approvalPolicy: "untrusted",  sandbox: "workspace-write", scope: "workspace", autonomy: "ask",   enforced: true },
  auto:     { label: "auto",                               get note() { return t("codex.modes.auto"); },     approvalPolicy: "on-request", sandbox: "workspace-write", scope: "workspace", autonomy: "judge", enforced: true },
  full:     { get label() { return t("modes.full"); },     get short() { return t("modesShort.full"); },     get note() { return t("codex.modes.full"); },     approvalPolicy: "never",     sandbox: "workspace-write", scope: "workspace", autonomy: "never", enforced: true },
  yolo:     { label: "Bypass",                               get note() { return t("codex.modes.yolo"); },     approvalPolicy: "never", sandbox: "danger-full-access", scope: "full", autonomy: "never", enforced: false },
  readonly: { get label() { return t("modes.readonly"); }, get short() { return t("modesShort.readonly"); }, get note() { return t("codex.modes.readonly"); }, approvalPolicy: "on-request", sandbox: "read-only", scope: "readonly", autonomy: "judge", enforced: true },
};

// 内部呼出し（Issue #180）の承認×sandbox の組。モードの一覧には出さない（画面のモードではない）。
// 本体は internalConfig が shell 系の道具自体を出さない形。承認が要る残りの道具は全部拒否（untrusted + deny）、read-only は二重の保険
const INTERNAL_MODE = { approvalPolicy: "untrusted", sandbox: "read-only", autonomy: "never", enforced: true };

// 外へ見せるのは語彙と軸だけ。approvalPolicy / sandbox は codex の内部事情なので出さない。
const vocab = ({ label, short, note, scope, autonomy, enforced }) => ({ label, ...(short ? { short } : {}), note, scope, autonomy, enforced });

// thread/resume が以前の設定を返しても、選んだアクセス範囲を turn/start に適用する。
// 同じ種類なら設定済みの追加ルートなどを保持し、Bypass から戻る場合は制限を復元する。
// writableRoots は bot の触れてよいフォルダーのうち書けるもの（cwd の外の分。core/bots/sessions.mjs の folderPlan）。
// null（bot でない会話）は何も足さない。bot の会話は、前のターンの書き込み先を引き継がず、渡した分に置き換える
function sandboxForTurn(mode, current, writableRoots = null) {
  const type = {
    "workspace-write": "workspaceWrite",
    "read-only": "readOnly",
    "danger-full-access": "dangerFullAccess",
  }[mode.sandbox];
  if (type === "dangerFullAccess") return { type };
  const base = current?.type === type ? current : { type, networkAccess: false };
  return type === "workspaceWrite" && writableRoots ? { ...base, writableRoots } : base;
}

/** ツール（アイテム）の表示ヒント。web/render.mjs の TOOL_LABEL を補う。 */
// label はゲッター（共有キー tools.*。言語は実行中に変わる）
// i18n-dynamic: tools.
const hint = (key, shape) => ({ get label() { return t(`tools.${key}`); }, shape });
const TOOL_HINTS = {
  commandExecution: hint("run", "shell"),
  fileChange:       hint("edit", "edit"),
  mcpToolCall:      { label: "MCP",     shape: "generic" },
  webSearch:        hint("webSearch", "web"),
  imageView:        hint("image", "read"),
  imageGeneration:  hint("imageGeneration", "generic"),
  dynamicToolCall:  hint("tool", "generic"),
  sleep:            hint("sleep", "generic"),
  // サブエージェント。gpt-6-astra（multi_agent v2）は subAgentActivity だけを出し、
  // 別の版・モデルは collabAgentToolCall を出す。どちらも web の drawTask（委譲カード）で描く
  subAgentActivity:    hint("delegate", "delegate"),
  collabAgentToolCall: hint("delegate", "delegate"),
};

/** 委譲ツールとして server に申告するアイテム（subagentTools）。tool.start の name と厳密一致する */
const SUBAGENT_ITEMS = ["subAgentActivity", "collabAgentToolCall"];

// tool.start / tool.result に落とすアイテム。これ以外（agentMessage / reasoning / plan …）は
// 本文や思考として別に扱う。知らない type は黙って落とす（増えても壊れない）。
const TOOL_ITEMS = new Set(Object.keys(TOOL_HINTS));
/** 入力欄の `!` で人が走らせたコマンド（thread/shellCommand。Codex の TUI・Desktop の `!` も同じ source） */
const isUserShell = (item) => item?.type === "commandExecution" && item.source === "userShell";
/** 走っている `!` の item id（出力の差分は item を運ばないので、id で見分ける） */
const userShellItems = new Set();
/** `!` の出力を履歴の形に（改行を揃え、末尾の空白を落とす。Claude の `!` の行と同じ扱い。core/system-messages.mjs） */
const shellText = (s) => String(s ?? "").replace(/\r\n/g, "\n").replace(/\s+$/, "");
/** 止めた `!`（turn/interrupt）。Codex は status: failed・exitCode -1・"command aborted by user" で閉じる（codex-cli 0.156.1 で確認） */
const userShellAborted = (item) => item?.exitCode === -1 && item.status !== "completed" && /^command aborted by user\s*$/.test(String(item.aggregatedOutput ?? ""));

/**
 * userShell の item の command は、Codex がシェルに包んで POSIX 式にクォートしてつないだ形
 * （Windows は `"C:\\…\\powershell.exe" -Command 'echo hi'`。codex-cli 0.156.1 で確認）。人が打った形に戻す。
 * 戻せなければ、commandActions が 1 つならその command、それも無ければそのまま
 */
function userShellCommand(item) {
  const raw = String(item?.command ?? "");
  const m = /^("[^"]*"|\S+)(?:\s+-(?:NoProfile|NoLogo))*\s+(?:-Command|-lc|-c)\s+(\S[\s\S]*)$/.exec(raw);
  const shell = m && /(?:^|[\\/])(?:bash|sh|zsh|powershell|pwsh)(?:\.exe)?$/i.test(m[1].replace(/^"|"$/g, ""));
  const inner = shell ? unquoteWord(m[2]) : null;
  if (inner != null) return inner;
  const actions = Array.isArray(item?.commandActions) ? item.commandActions : [];
  return actions.length === 1 && typeof actions[0]?.command === "string" ? actions[0].command : raw;
}

/** POSIX 式にクォートした 1 語（'…'・"…"（\ のエスケープ）・\x のつなぎ）を戻す。1 語でなければ null */
function unquoteWord(s) {
  let out = "";
  for (let i = 0; i < s.length;) {
    const c = s[i];
    if (c === "'") {
      const j = s.indexOf("'", i + 1);
      if (j < 0) return null;
      out += s.slice(i + 1, j); i = j + 1;
    } else if (c === '"') {
      let j = i + 1;
      for (; j < s.length && s[j] !== '"'; j++) {
        if (s[j] === "\\" && j + 1 < s.length && '"\\$`'.includes(s[j + 1])) j++;
        out += s[j];
      }
      if (j >= s.length) return null;
      i = j + 1;
    } else if (c === "\\" && i + 1 < s.length) { out += s[i + 1]; i += 2; }
    else if (/\s/.test(c)) return null;
    else { out += c; i++; }
  }
  return out;
}

/**
 * model/list の結果 `{ list, at }`。毎回 codex を叩かない（UI は表示のたびに引く）。
 * 覚えるのは少しの間だけ。codex の更新や OpenAI 側の入れ替えで候補が変わる
 */
let modelCache = null;
/** 引いている途中の model/list。同時に来た呼び出しで分け合う */
let modelFetch = null;
/** forgetModels で進める。途中で忘れた引きの結果（前のアカウントの一覧）は覚えない */
let modelGen = 0;
let modelNeedsFresh = false;
/** model/list の isDefault（codex 自身の既定）。config.toml に model が無いときに使われる */
let listDefault = null;
/** 覚えておく長さ。呼ぶたびに読む（テストが短くできるように） */
const modelTtlMs = () => Number(process.env.PLEIAD_CODEX_MODELS_TTL_MS ?? 300_000);
/** cursor を追う上限。モデルがこれを超えることは実際には無い */
const MAX_MODEL_PAGES = 20;

/** 覚えた一覧を捨てる。ログイン・ログアウトで使えるモデルが変わる */
function forgetModels() {
  modelCache = null;
  modelFetch = null;
  listDefault = null;
  modelNeedsFresh = false;
  modelGen += 1;
}

/** model/list を `nextCursor` を追って全部読む。途中の 1 ページでも落ちたら全体を失敗にする（半端な一覧を覚えない） */
async function listModelRows(source = rpc) {
  const rows = [];
  let cursor = null;
  for (let page = 0; page < MAX_MODEL_PAGES; page += 1) {
    const res = await source.request("model/list", cursor == null ? {} : { cursor }, 30_000);
    rows.push(...(res?.data ?? []));
    cursor = res?.nextCursor ?? null;
    if (cursor == null) return rows;
  }
  throw new Error(t("codex.errors.tooManyPages", { pages: MAX_MODEL_PAGES }));
}

function toModels(rows) {
  const out = { "": { label: t("models.default"), note: t("codex.models.defaultNote") } };
  for (const m of rows) {
    if (!m?.id || m.hidden) continue;
    out[m.id] = {
      label: m.displayName || m.id,
      efforts: m.supportedReasoningEfforts?.map(e => e.reasoningEffort),
      defaultEffort: m.defaultReasoningEffort,
      note: m.description || (m.model ?? m.id),
    };
  }
  const preferred = rows.find(m => m?.isDefault && !m.hidden && m.id);
  if (preferred) Object.assign(out[''], { efforts: out[preferred.id].efforts, defaultEffort: out[preferred.id].defaultEffort });
  return { list: out, isDefault: preferred?.id ?? null };
}

async function loadModels(refresh = false) {
  const gen = modelGen;
  const source = refresh ? (modelRpc ? modelRpc() : new CodexRpc()) : rpc;
  try {
    const { list, isDefault } = toModels(await listModelRows(source));
    // 引けたときだけ覚える。失敗を覚えると回復しない
    if (gen === modelGen) { modelCache = { list, at: Date.now() }; listDefault = isDefault; modelNeedsFresh = false; }
    return list;
  } catch (err) {
    console.error("  codex model/list に失敗:", String(err?.message ?? err));
    // 前の一覧は残し、専用プロセスでの更新失敗は TTL 内でも次回取り直す。
    if (gen === modelGen) modelNeedsFresh ||= refresh;
    return modelCache?.list ?? toModels([]).list;
  } finally {
    if (refresh) await source.stop();
    if (gen === modelGen) modelFetch = null;
  }
}

function modelList({ refresh = false } = {}) {
  if (modelFetch) return modelFetch;
  refresh ||= modelNeedsFresh;
  if (!refresh && modelCache && Date.now() - modelCache.at < modelTtlMs()) return Promise.resolve(modelCache.list);
  return (modelFetch ??= loadModels(refresh));
}

/**
 * models（modelList / models() の形）からタイトル生成の `{ effort? }` を選ぶ。
 * モデル名は持たず codex の既定に任せる。effort は既定のモデルが low を持つ（段が分からない）ときだけ low
 */
function titleModel(models) {
  const efforts = models?.[""]?.efforts;
  const low = !efforts?.length || efforts.includes("low");
  return low ? { effort: "low" } : {};
}

/**
 * config/read（作業場所ごとの config.toml）。表示のたびに引かないよう少しだけ覚える。読めなければ null。
 * fresh はキャッシュを迂回する（内部呼出しは利用者が直前に足した MCP も閉じるため、古い一覧を使わない）
 */
const configCache = new Map();
async function readConfig(cwd, { fresh = false } = {}) {
  const key = cwd || "";
  const hit = configCache.get(key);
  if (!fresh && hit && Date.now() - hit.at < 30_000) return hit.config;
  let config = null;
  try { config = (await rpc.request("config/read", { ...(cwd ? { cwd } : {}), includeLayers: false }, 10_000))?.config ?? null; }
  catch { /* 既定の解決ができないだけ */ }
  configCache.set(key, { config, at: Date.now() });
  return config;
}

/** 利用者の設定で update_plan の道具が有効か（config.toml の [tools.update_plan]）。config/read の config には出ないので、層の生の値を上から見る */
async function updatePlanEnabled(cwd) {
  let layers = [];
  try { layers = (await rpc.request("config/read", { ...(cwd ? { cwd } : {}), includeLayers: true }, 10_000))?.layers ?? []; }
  catch { /* 読めなければ Codex の既定（無効） */ }
  const set = layers.find(layer => !layer.disabledReason && typeof layer.config?.tools?.update_plan?.enabled === "boolean");
  return set?.config.tools.update_plan.enabled === true;
}

const cut = (s) => {
  const text = String(s ?? "");
  return text.length > MAX_RESULT_CHARS
    ? { text: cutText(text, MAX_RESULT_CHARS, t("codex.truncated")), truncated: true }
    : { text, truncated: false };
};

/**
 * codex の時刻を ms に均す。
 *
 * **スキーマは int64 としか言わないが、Thread / Turn の時刻は「秒」で来る**（実機で確認。
 * そのまま ms として読むと一覧が全部 1970 年になる）。一方 `startedAtMs` のように
 * 名前に Ms が付くものはミリ秒。名前で判別できないものがあるので桁で見分ける
 * （1e12 未満 = 2001-09-09 より前の ms 値は、この用途では事実上ありえない）。
 */
const toMs = (v) => (Number.isFinite(v) ? (v < 1e12 ? v * 1000 : v) : null);
const toIso = (v) => {
  const ms = toMs(v);
  return ms == null ? null : new Date(ms).toISOString();
};

// ---------------------------------------------------------------- アイテム

/**
 * ThreadItem -> tool.start の名前。pleiad_computer の mcpToolCall は 3 つのエージェントでそろえた mcp__pleiad_computer__<ツール>、
 * それ以外はアイテムの type（docs/specs/desktop.md）
 */
const toolName = (item) => codexComputerName(item) ?? item?.type;

/** ThreadItem -> tool.start の input。何をしようとしているかが1行で分かる形にする。 */
function toolInput(item) {
  const computer = codexComputerName(item);
  if (computer) return computerToolInput(computer, item.arguments && typeof item.arguments === "object" ? item.arguments : {});
  switch (item?.type) {
    case "commandExecution":
      return { command: item.command ?? "", cwd: item.cwd ?? null };
    case "fileChange":
      return { files: (item.changes ?? []).map((c) => c.path).filter(Boolean) };
    case "mcpToolCall":
      return { server: item.server ?? "", tool: item.tool ?? "", arguments: item.arguments ?? null };
    case "webSearch":
      return { query: item.query ?? "" };
    case "imageView":
      return { path: item.path ?? "" };
    case "imageGeneration":
      return { revisedPrompt: item.revisedPrompt ?? "" };
    // 委譲カード（web/render.mjs の drawTask）は description を見出し、prompt を「渡した指示」に出す。
    // server はこの description（無ければ prompt）を実行中一覧の見出しに使う
    case "subAgentActivity": {
      const name = agentName(item.agentPath) || t("codex.subagent.name");
      const kind = item.kind ?? "started";
      return {
        description: kind === "started" ? name : t("codex.subagent.withKind", { name, kind: activityLabel(kind) }),
        kind, agentPath: item.agentPath ?? null, agentThreadId: item.agentThreadId ?? null,
      };
    }
    case "collabAgentToolCall": {
      const names = (item.receiverThreadIds ?? []).map(nameOfChild).filter(Boolean);
      const verb = collabVerb(item.tool);
      const description = item.tool === "spawnAgent"
        ? names.join(", ") || firstLine(item.prompt) || t("codex.subagent.name")
        : names.length && verb ? t("codex.subagent.collab", { verb, names: names.join(", ") })
        : verb || names.join(", ");
      return {
        description, prompt: item.prompt ?? null, model: item.model ?? null,
        tool: item.tool ?? null, receiverThreadIds: item.receiverThreadIds ?? [],
      };
    }
    default: {
      // 知らないアイテムでも、id と type 以外は出せるものを出す
      const { id, type, ...rest } = item ?? {};
      return rest;
    }
  }
}

/**
 * 同梱の computer use が切れたかを確かめる。上書きのキーは Codex の版で変わりうるので、残っていればログに 1 行出す。
 * ターンは待たせない（失敗も黙って捨てる）
 */
function checkBundledComputerUse(rpc, threadId) {
  rpc.request("mcpServerStatus/list", { threadId }, 15_000).then((out) => {
    const left = (out?.data ?? []).filter((s) => s?.name === "cua_repl" || /computer-use/i.test(String(s?.pluginId ?? ""))).map((s) => s.name);
    if (left.length) console.error(`  codex: 同梱の computer use が切れていない（${left.join(", ")}）。上書きのキーを確かめる`);
  }).catch(() => {});
}

/** ThreadItem（完了後） -> tool.result の中身。 */
function toolResult(item) {
  if (item?.type === "imageGeneration") {
    const images = [];
    if (item.status === "completed") {
      if (item.savedPath) images.push({ url: `/local-file?path=${encodeURIComponent(item.savedPath)}`, path: item.savedPath });
      else if (typeof item.result === "string" && /^[A-Za-z0-9+/=\r\n]+$/.test(item.result)) {
        images.push({ dataUri: `data:image/png;base64,${item.result}` });
      }
    }
    return { ...cut(JSON.stringify({ status: item.status, revisedPrompt: item.revisedPrompt,
      savedPath: item.savedPath, failure: item.failure })), images,
      isError: item.status === "failed" || Boolean(item.failure) };
  }
  if (item?.type === "commandExecution") {
    const code = item.exitCode;
    const body = String(item.aggregatedOutput ?? "");
    const head = Number.isFinite(code) ? `exit=${code}${body ? NL : ""}` : "";
    return { ...cut(head + body), isError: item.status === "failed" || (Number.isFinite(code) && code !== 0) };
  }
  if (item?.type === "fileChange") {
    // 変更されたファイルの一覧。diff は長いので出さない（web は1行に要約する）
    const lines = (item.changes ?? []).map((c) => `${c.kind?.type ?? "update"} ${c.path}`);
    return { ...cut(lines.join(NL)), isError: item.status === "failed" };
  }
  // pleiad_computer: text ブロックだけをつなぎ（image の base64 は捨てる）、印の行から images と computer を作る。2000 字の切り詰めは印を除いた本文に掛ける
  if (codexComputerName(item) && !item.error && item.result) {
    const r = computerResult(mcpText(item.result), cut);
    return { ...r, isError: Boolean(item.result.isError) || item.status === "failed" || computerFailed(r.computer) };
  }
  if (item?.type === "mcpToolCall") {
    const body = item.error
      ? String(item.error.message ?? JSON.stringify(item.error))
      : JSON.stringify(item.result ?? {});
    return { ...cut(body), isError: Boolean(item.error) || item.status === "failed" };
  }
  if (item?.type === "webSearch") {
    const results = Array.isArray(item.results) ? item.results : [];
    return { ...cut(results.map((r) => r?.url ?? r?.title ?? "").filter(Boolean).join(NL) || item.query || ""), isError: false };
  }
  if (item?.type === "subAgentActivity") {
    const kind = item.kind ?? "started";
    return { ...cut(`${activityLabel(kind)}: ${item.agentPath ?? item.agentThreadId ?? ""}`), isError: false };
  }
  if (item?.type === "collabAgentToolCall") {
    const lines = Object.entries(item.agentsStates ?? {}).map(([id, s]) =>
      `${nameOfChild(id) || id}: ${s?.status ?? "?"}${s?.message ? ` — ${s.message}` : ""}`);
    return { ...cut(lines.join(NL) || String(item.status ?? "")), isError: item.status === "failed" };
  }
  const { id, type, ...rest } = item ?? {};
  return { ...cut(JSON.stringify(rest)), isError: false };
}

// ---------------------------------------------------------------- 承認

/** app-server の承認の依頼（server -> client の要求）と、承認カードに出す道具の名前 */
const APPROVAL_TOOLS = new Map([
  ["item/commandExecution/requestApproval", "commandExecution"],
  ["item/fileChange/requestApproval", "fileChange"],
  ["item/permissions/requestApproval", "permissions"],
]);

/**
 * 正規形の答え -> 各承認の Response。
 *
 * decision の語彙は**承認の種類ごとに違う**（スキーマで確認済み）:
 *   commandExecution … accept / acceptForSession / decline / cancel（+ 2種の amendment オブジェクト）
 *   fileChange       … accept / acceptForSession / decline / cancel
 *   permissions      … decision を持たない。{ permissions, scope } を返す形
 * 「常に許可」は acceptForSession（= このスレッドの残りは聞かない）に写す。
 * 拒否は decline（turn は続く）。cancel はターンごと止めるので、中断は abort が持つ経路に任せる。
 */
function approvalResponse(method, params, answer) {
  const allow = Boolean(answer?.allow);
  const always = Boolean(answer?.always);

  if (method === "item/permissions/requestApproval") {
    // 許可なら要求された権限をそのまま返す。「常に」はセッション、そうでなければこのターンだけ。
    // 拒否は「何も与えない」= 空の profile（decline に相当するものがスキーマに無い）。
    return allow
      ? { permissions: params?.permissions ?? {}, scope: always ? "session" : "turn" }
      : { permissions: {} };
  }

  if (!allow) return { decision: "decline" };
  return { decision: always ? "acceptForSession" : "accept" };
}

/**
 * サブエージェント（子スレッド）の承認・質問に添える名前。承認カードの見出し（title）に出る。
 * agent_path（`/root/csv_fixture_research`）の末尾は spawn_agent の task_name そのものなので優先する。
 * 孫は `/root/a/b` になるので、`/root/` だけ外して `a/b` と出す。
 */
function subagentLabel(child) {
  const path = String(child?.path ?? "").replace(/^\/root\/?/, "");
  const name = path || child?.nickname || child?.role || "";
  return name ? t("codex.subagent.named", { name }) : t("codex.subagent.name");
}

/**
 * 承認カード・通知の見出し（title）。Codex の承認要求は title を運ばない（commandExecution は null で来る。2026-10-03 の実機の確認）ので、
 * 何を許すのかが見出しで読めるよう、入力の対象（コマンドの 1 行目・変更するファイル・理由）で補う。無ければ null
 */
function approvalTitle(toolName, input) {
  const oneLine = (v) => {
    const text = (Array.isArray(v) ? v.join(' ') : String(v ?? '')).split(/\r?\n/).map((x) => x.trim()).find(Boolean) ?? '';
    return text.length > 80 ? `${text.slice(0, 80)}…` : text;
  };
  const picked = toolName === 'commandExecution' ? oneLine(input?.command)
    : toolName === 'fileChange' ? oneLine((input?.files ?? []).join(', '))
    : '';
  return picked || oneLine(input?.reason) || null;
}

// ------------------------------------------------ サブエージェント（一覧 UI）
//
// 実行中一覧（server の runningWork）に載せるための口。docs/specs/host.md。
//   - 一覧: `thread/list { parentThreadId }`（永続化された子）と、実行時に覚えた子（rpc.parents と
//     親の subAgentActivity / collabAgentToolCall）の和。前者は app-server の永続化の間合いに、
//     後者は子の通知がこの接続に流れるかに依存するので、和を取ってどちらにも寄りかからない
//   - 本文: readThread（codex-history.mjs。ページに分けて読み、画像の base64 を運ばない）を threadToMessages へ
//   - 生んだ委譲の id と状態: 親の items（実行時は通知、無ければ親の thread/read）
// server は 4 秒ごとに全部を呼ぶ（listSubagents / getSubagentMessages / getSubagentOrigin / getSubagentState）。
// 重い呼び出しを毎回しないよう、ここで短く覚える。

/** 子として受け付ける thread id。agentId は WS 越しにクライアントから戻ってくるので形を確かめる */
const THREAD_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const validId = (v) => typeof v === "string" && THREAD_ID.test(v);

/** `/root/a/b` -> `a/b`（subagentLabel と同じ規則） */
const agentName = (p) => String(p ?? "").replace(/^\/root\/?/, "");
const firstLine = (s) => String(s ?? "").split(/\r?\n/).map((l) => l.trim()).find(Boolean)?.slice(0, 80) ?? "";

// 見出しに添える語。呼ぶたびに引く（言語は実行中に変わる）
const ACTIVITY_KINDS = new Set(["started", "interacted", "completed", "interrupted"]);
// i18n-dynamic: codex.activity.
const activityLabel = (kind) => (ACTIVITY_KINDS.has(kind) ? t(`codex.activity.${kind}`) : kind);
const COLLAB_VERBS = new Set([
  "spawnAgent", "sendInput", "sendMessage", "followupTask",
  "resumeAgent", "wait", "closeAgent", "interruptAgent", "listAgents",
]);
// i18n-dynamic: codex.collab.
const collabVerb = (tool) => (COLLAB_VERBS.has(tool) ? t(`codex.collab.${tool}`) : String(tool ?? ""));

/** 状態の語彙（server の getSubagentState の契約）への写し。notFound など写せないものは null（分からない） */
// interacted（メッセージを届けただけ）は状態を変えない。走り出すのは子のターン開始（turn/started）と、collab の running（sendInput・followupTask）
const ACTIVITY_STATE = { started: "running", completed: "completed", interrupted: "stopped" };
const COLLAB_STATE = {
  pendingInit: "running", running: "running", completed: "completed",
  errored: "failed", shutdown: "stopped", interrupted: "stopped",
};
const TERMINAL = new Set(["completed", "failed", "stopped"]);

/** 覚えておく子の上限（1 本数百バイト）。古いものから忘れる */
const MAX_SUBAGENTS = 2000;
/** `thread/list { parentThreadId }` の 1 回の件数。既定は「サーバー任せ」なので明示する */
const SUBAGENT_LIST_LIMIT = 100;
/** 一覧を覚えている時間。同じ配信の中の重複（ターン開始時と runningWork）をまとめる程度 */
const LIST_TTL_MS = 2_000;
/** 走っている子の本文を読み直す間隔の下限 */
const MESSAGES_TTL_MS = 3_000;
/** 親の items を読み直す間隔の下限（生んだ委譲の id と状態を、通知を見ていない子について引く） */
const PARENT_TTL_MS = 10_000;

/**
 * 実行時に見た子。child threadId -> { parent, origin, originKind, status, startedAt, endedAt, path, prompt }。
 * 親の items の通知（item/started / item/completed）と子の thread/started から作る。
 */
const liveSubagents = new Map();
/** thread/list の行から覚えた子の時刻。child -> { createdAt, updatedAt } */
const childMeta = new Map();
const listCache = new Map();      // parent -> { at, promise }
const messageCache = new Map();   // child -> { parent, at, stamp, messages }
const parentCache = new Map();    // parent -> { at, promise }（promise は Map<child, entry>）
// 会話を開くと、履歴（getMessages）と圧縮の印（getCompactions）を続けて読む。後の方は直前に読んだものを使う（同じ会話を 2 度読まない）
const RECENT_READ_MS = 5_000;
const recentReads = new Map();    // thread -> { at, thread }
// 同じ会話の履歴は 1 本ずつ読む。並べると、片方の大きすぎるページで保持役が行を捨てたとき、もう片方の読みも失敗にされ
// （codex-rpc.mjs の mayBeLarge）、両方のページが倍の速さで小さくなって読み切れなくなる（ターンの終わりの検索の読み直しと委譲の結果の読み出し）
const historyReads = new Map();   // thread -> 最後に並んだ読みの終わり
function queuedRead(threadId, read) {
  const run = (historyReads.get(threadId) ?? Promise.resolve()).then(read);
  const tail = run.then(() => {}, () => {});
  historyReads.set(threadId, tail);
  tail.then(() => { if (historyReads.get(threadId) === tail) historyReads.delete(threadId); });
  return run;
}
/** false になったら thread/list の parentThreadId を使わない（持たない版） */
let listByParent = true;

const bounded = (map, max = MAX_SUBAGENTS) => {
  while (map.size > max) map.delete(map.keys().next().value);
};

const nameOfChild = (id) =>
  agentName(nativeRpc.agents.get(id)?.path ?? liveSubagents.get(id)?.path) || nativeRpc.agents.get(id)?.nickname || "";

/**
 * 親の items の 1 件を map に畳む。parent はその item が載っているスレッド（collab は senderThreadId）。
 * at は { start, end }（ISO）。実行時は通知の startedAtMs / completedAtMs、履歴はターンの時刻。
 * 後から来たものが勝つ（completed の後でも、collab の sendInput・followupTask が running を返せば再開）。
 */
function applySubagentItem(map, parent, item, at) {
  const entry = (id, create) => {
    let e = map.get(id);
    if (!e && create) {
      e = { parent, origin: null, originKind: null, status: null, startedAt: null, endedAt: null, path: null, prompt: null };
      map.set(id, e);
    }
    return e ?? null;
  };
  const setStatus = (e, status) => {
    if (!status) return;
    if (status === "running") {
      if (!e.startedAt) e.startedAt = at.start;
      e.endedAt = null;
    } else if (e.status !== status || !e.endedAt) {
      e.endedAt = at.end ?? at.start;
    }
    e.status = status;
  };

  if (item?.type === "subAgentActivity") {
    if (!validId(item.agentThreadId) || item.agentThreadId === parent) return;
    const e = entry(item.agentThreadId, true);
    if (item.agentPath) e.path = item.agentPath;
    // 生んだ委譲の id。kind=started の item id は spawn の function call id（call_…）そのもの
    if ((item.kind ?? "started") === "started" && item.id && e.originKind !== "activity") {
      e.origin = item.id;
      e.originKind = "activity";
    }
    setStatus(e, ACTIVITY_STATE[item.kind ?? "started"]);
    return;
  }

  if (item?.type === "collabAgentToolCall") {
    const spawn = item.tool === "spawnAgent";
    const ids = new Set([...(item.receiverThreadIds ?? []), ...Object.keys(item.agentsStates ?? {})]);
    for (const id of ids) {
      if (!validId(id) || id === parent) continue;
      // 親子を決めるのは spawn だけ。send_message などで兄弟を子と取り違えない（codex-rpc の #learn と同じ）
      const e = entry(id, spawn && (item.receiverThreadIds ?? []).includes(id));
      if (!e) continue;
      if (spawn && item.id && !e.origin) { e.origin = item.id; e.originKind = "collab"; }
      if (spawn && item.prompt && !e.prompt) e.prompt = item.prompt;
      const state = COLLAB_STATE[item.agentsStates?.[id]?.status];
      if (state) setStatus(e, state);
      else if (spawn && item.status === "failed") setStatus(e, "failed");
      else if (spawn && item.status === "interrupted") setStatus(e, "stopped");
      else if (spawn && !e.status) setStatus(e, "running");
    }
  }
}

/** 全部の通知から、実行時の子を覚える（native の接続は onNotify、別プロセスの接続は runTurn から） */
function observeSubagents(method, params) {
  if (method === "thread/started") {
    const t = params?.thread;
    const spawn = t?.source?.subAgent?.thread_spawn;
    const parent = t?.parentThreadId ?? spawn?.parent_thread_id;
    if (!validId(t?.id) || !validId(parent) || t.id === parent) return;
    let e = liveSubagents.get(t.id);
    if (!e) {
      e = { parent, origin: null, originKind: null, status: null, startedAt: null, endedAt: null, path: null, prompt: null };
      liveSubagents.set(t.id, e);
    }
    if (spawn?.agent_path) e.path = spawn.agent_path;
    if (!e.status) { e.status = "running"; e.startedAt = toIso(t.createdAt) ?? new Date().toISOString(); }
    bounded(liveSubagents);
    return;
  }
  // 終わった子に新しいターンが始まった = 再開（send_message の trigger_turn: true など）。届けただけ（interacted）では再開しない
  if (method === "turn/started") {
    const e = liveSubagents.get(params?.threadId);
    if (e && TERMINAL.has(e.status)) {
      e.status = "running";
      e.startedAt ??= toIso(params?.turn?.startedAt) ?? new Date().toISOString();
      e.endedAt = null;
    }
    return;
  }
  if (method !== "item/started" && method !== "item/completed") return;
  const item = params?.item;
  if (!SUBAGENT_ITEMS.includes(item?.type)) return;
  const parent = item.type === "collabAgentToolCall" ? (item.senderThreadId ?? params?.threadId) : params?.threadId;
  if (!validId(parent)) return;
  const now = new Date().toISOString();
  applySubagentItem(liveSubagents, parent, item, {
    start: toIso(params?.startedAtMs ?? params?.completedAtMs) ?? now,
    end: toIso(params?.completedAtMs ?? params?.startedAtMs) ?? now,
  });
  bounded(liveSubagents);
}

nativeRpc.onNotify(observeSubagents);

// ロード済みのスレッドがどの接続先（model_providers の id。公式は "default"）で読み込まれているか。
// app-server はロード済みのスレッドへの thread/resume で modelProvider・config を渡しても無視する（スパイク 2026-09-23、codex-cli 0.153.2）。
// 接続先が変わったスレッドは thread/unsubscribe してから resume すると新しい接続先が効くので、その判断に使う。
// app-server が落ちたら全部アンロードされるので捨てる
const loadedProvider = new Map();
// 同じく、ロード済みのスレッドに渡した developerInstructions。Pleiad の指示（core/pleiad-instructions.mjs）は
// 設定・承認モードでターンごとに変わるので、前と違えば接続先と同じく外してから読み直す（始まっている会話にも次のターンから効かせる）
const loadedInstructions = new Map();
// 同じく、ロード済みのスレッドに渡した hooks の config の指紋（'' は渡していない）。Hooks を Pleiad がそろえる会話は
// thread の config で hooks と hooks.state を渡すが、ロード済みのスレッドへの resume は config を無視する（実機で確認。2026-09-28）。
// 指紋が変わったら外してから読み直し、外せなければターンを始めない（二重実行か未実行になるため）
const loadedHooks = new Map();
// 互換の接続先の会話が、作られたときに記録した provider id と記録のパス（thread/read の modelProvider・path）。Codex は記録と違う id での再開を断るので、
// 再開はこの名前で行う（中身は今の接続先）。loadedProvider の値（中身が変わったかを見る印）とは別物。読み直せるので app-server が落ちたら捨てる
const recordedProvider = new Map();
nativeRpc.onDown(() => { loadedProvider.clear(); loadedInstructions.clear(); loadedHooks.clear(); recordedProvider.clear(); });
/** 会話に記録された互換の provider id と記録のパス。互換の id でなければ（公式で作った会話・読めない）null */
async function recordedCompatProvider(rpc, threadId) {
  if (rpc === nativeRpc && recordedProvider.has(threadId)) return recordedProvider.get(threadId);
  const read = await rpc.request('thread/read', { threadId }).catch(() => null);
  const id = read?.thread?.modelProvider;
  if (!isCodexCompatProviderId(id)) return null;
  const recorded = { id, path: rolloutPathOf(read) };
  if (rpc === nativeRpc) recordedProvider.set(threadId, recorded);
  return recorded;
}
/**
 * 再開が「記録された id と違う」と断られたとき、その記録された id をエラー文から取る（codex-cli 0.169 の実測の 2 つの文）:
 * 「This chat uses model provider “X”, which is no longer configured」（記録された id の定義を渡していない）と
 * 「Cannot change this thread's model provider from `X` to `Y` on resume」。読めなければ null
 */
const recordedProviderOfError = (err) => {
  const text = String(err?.message ?? '');
  const id = /uses model provider [“"`']([A-Za-z0-9_]+)[”"`']/.exec(text)?.[1] ?? /model provider from [`'"“]?([A-Za-z0-9_]+)[`'"”]? to/.exec(text)?.[1];
  return isCodexCompatProviderId(id) ? id : null;
};

// 指示の指紋（loadedInstructions の値。指示は長いので、保持役の札に控えを置くときも指紋だけにする）
const fingerprint = (text) => crypto.createHash('sha256').update(String(text)).digest('hex').slice(0, 24);
const markLoaded = (threadId, provider, instructions, hooks) => {
  loadedProvider.set(threadId, provider); loadedInstructions.set(threadId, instructions); loadedHooks.set(threadId, hooks);
  heldAppServer()?.touchLabel();
};
const forgetLoaded = (threadId) => {
  loadedProvider.delete(threadId); loadedInstructions.delete(threadId); loadedHooks.delete(threadId);
  heldAppServer()?.touchLabel();
};

/**
 * 保持役の子（共有の app-server）の札に置く、新しいサーバーが引き継ぐ控え（無停止の更新 段階 3。core/backends/codex-held.mjs）:
 * loaded = ロード済みのスレッドの設定（接続先・指示の指紋・hooks の指紋。上の 3 つの表）、watch = 裏の端末を数えているスレッドと報告先の会話の id。
 * 忘れると、新しいサーバーは「ロード済みのスレッドの設定は同じ」とみなし、変えた設定が resume で黙って無視される
 */
nativeRpc.onNotify((method, params) => {
  if (method === 'thread/closed') forgetLoaded(params.threadId);
});

function heldMeta() {
  const loaded = {};
  for (const id of new Set([...loadedProvider.keys(), ...loadedInstructions.keys(), ...loadedHooks.keys()])) {
    loaded[id] = [loadedProvider.get(id) ?? null, loadedInstructions.get(id) ?? null, loadedHooks.get(id) ?? null];
  }
  const watch = {};
  for (const [id, w] of trackers) if (w.tracker.size > 0) watch[id] = w.sessionId;
  return { loaded, watch };
}
function restoreHeldMeta(meta) {
  for (const [id, row] of Object.entries(meta?.loaded ?? {})) {
    if (!validId(id) || !Array.isArray(row)) continue;
    if (typeof row[0] === 'string') loadedProvider.set(id, row[0]);
    if (typeof row[1] === 'string') loadedInstructions.set(id, row[1]);
    if (typeof row[2] === 'string') loadedHooks.set(id, row[2]);
  }
}

/**
 * スレッドを hooks の config（指紋 hooksKey。'' は渡さない）で読み直せるように外す。共有の app-server だけ（専用の app-server は毎回新しい）。
 * 追跡している（loadedHooks にある）スレッドは指紋が違うときだけ外す。追跡していないスレッドは、圧縮・分岐など別の経路で
 * どの config でロードされたか分からないので、hooks を渡すなら必ず外す（ロードされていなければ notLoaded で通る）。
 * 外せなければ投げる（resume が config を黙って無視し、二重実行か未実行になるため）。外したかを返す
 */
async function unloadForHooks(rpc, threadId, hooksKey) {
  if (rpc !== nativeRpc || !threadId) return false;
  const needs = loadedHooks.has(threadId) ? loadedHooks.get(threadId) !== hooksKey : hooksKey !== '';
  if (!needs) return false;
  const out = await rpc.request('thread/unsubscribe', { threadId }).catch(e => ({ error: e }));
  if (out?.error || !['unsubscribed', 'notLoaded', 'notSubscribed'].includes(out?.status)) {
    throw new Error(t('codex.errors.hooksUnsubscribeFailed', { reason: out?.error?.message ?? out?.status ?? t('codex.errors.noResponse') }));
  }
  forgetLoaded(threadId);
  return true;
}

// Pleiad の登録を信頼済みとして渡す hash（hooks.state の trusted_hash）。同じ表を起動の -c で渡した app-server の hooks/list の
// currentHash（source: sessionFlags）から取る（LLM は呼ばない）。表が同じなら同じ hash なので、表ごとに覚える（新しく使った 50 表まで）。
// 同じ表を同時に頼まれたら 1 本のプローブを分け合い、失敗は 30 秒のあいだ覚えて app-server を起こし直さない
const probeCache = new Map();
const PROBE_KEEP = 50, PROBE_FAIL_MS = 30_000;
function probeHookHashes(table, cwd, { spawn = config => new CodexRpc(config), now = Date.now } = {}) {
  const key = JSON.stringify(table);
  const hit = probeCache.get(key);
  if (hit && !(hit.failedAt && now() - hit.failedAt > PROBE_FAIL_MS)) {
    probeCache.delete(key); probeCache.set(key, hit);   // 新しく使った順に並べ直す
    return hit.promise;
  }
  const entry = { failedAt: null, promise: null };
  entry.promise = (async () => {
    const probe = spawn({ hooks: table });
    try { return (await probe.request('hooks/list', { cwds: [cwd] }, 30_000))?.data ?? []; }
    finally { probe.stop(); }
  })();
  entry.promise.catch(() => { entry.failedAt = now(); });
  probeCache.delete(key); probeCache.set(key, entry);
  while (probeCache.size > PROBE_KEEP) probeCache.delete(probeCache.keys().next().value);
  return entry.promise;
}
/**
 * Hooks を Pleiad がそろえるターンの config の hooks。ターンごとに hooks/list（その会話の app-server・その cwd）を取り直し、
 * ユーザー・プロジェクトの定義の key を enabled:false にする。自分の定義には trusted_hash を付ける（Pleiad の画面で確かめた登録だけ）
 */
async function codexHooksConfig(runtime, rpc, cwd, { probe = probeHookHashes } = {}) {
  const list = (await rpc.request('hooks/list', { cwds: [cwd] }, 15_000))?.data;
  // 一覧が欠けている・形が違う・cwd ごとの errors があるときは、止める key が全部そろっていない。0 件として続けない（ネイティブが漏れて動く）
  const problem = codexListProblem(list, cwd);
  if (problem) throw new Error(t('codex.errors.hooksList', { detail: problem }));
  // 渡す登録すべての trusted_hash が取れなければ始めない。hash の無い登録を Codex は動かさず、ネイティブだけを止めることになる
  const probed = Object.keys(runtime.table).length ? await probe(runtime.table, cwd).catch(e => { throw new Error(t('codex.errors.hooksTrust', { detail: String(e?.message ?? e).slice(0, 200) })); }) : [];
  const { state, stopped, kept, untrusted } = codexHooksState({ table: runtime.table, probe: probed, list, ...(runtime.stopRows ? { stopRows: runtime.stopRows } : {}) });
  if (untrusted) throw new Error(t('codex.errors.hooksTrust', { detail: `${untrusted}` }));
  const row = h => ({ key: h.key, source: h.source, event: h.eventName ? h.eventName[0].toUpperCase() + h.eventName.slice(1) : null, path: h.sourcePath ?? '',
    command: h.command ? maskText(h.command) : '', matcher: typeof h.matcher === 'string' ? h.matcher : null, ...(h.pluginId ? { plugin: h.pluginId } : {}) });
  Object.assign(runtime.record, { stopped: stopped.map(row), kept: kept.map(row), ...(untrusted ? { untrusted } : {}) });
  const config = { ...runtime.table, ...(Object.keys(state).length ? { state } : {}) };
  return { config, key: crypto.createHash('sha256').update(JSON.stringify(config)).digest('hex') };
}
const HOOK_OUTCOME = { completed: 'success', failed: 'error', blocked: 'blocked', stopped: 'cancelled' };
/** Codex の hook/started・hook/completed を Pleiad の hookRun にする。出力（entries の本文）は秘密を含みうるので持ち出さない */
function codexHookRun(method, params, hooksRuntime = null) {
  const run = params?.run ?? {};
  const event = typeof run.eventName === 'string' && run.eventName ? run.eventName[0].toUpperCase() + run.eventName.slice(1) : '';
  const source = typeof run.source === 'string' ? run.source : 'unknown';
  const pleiad = source === 'sessionFlags';
  // Pleiad が渡した定義のうち、同じイベントが 1 件だけならその登録の名前で出す（通知には定義の位置が無い）
  const mine = pleiad ? (hooksRuntime?.supplied ?? []).filter(s => s.d.event === event) : [];
  const one = mine.length === 1 ? mine[0].hook : null;
  return { type: 'hookRun', phase: method === 'hook/started' ? 'started' : 'response', hookId: String(run.id ?? ''), name: one?.name ?? event, event, source,
    ...(pleiad ? { pleiad: true, ...(one ? { id: one.id } : {}) } : {}),
    // 行ごとに止める会話（stopRows）は、動き続けるユーザー・プロジェクトの定義もあるので、出どころだけでは漏れと言えない
    ...(hooksRuntime && !hooksRuntime.stopRows && ['user', 'project'].includes(source) ? { leak: true } : {}),
    ...(method === 'hook/completed' ? { outcome: HOOK_OUTCOME[run.status] ?? 'error', ...(Number.isInteger(run.durationMs) ? { ms: run.durationMs } : {}) } : {}) };
}
/** 公式の provider の id（config.toml の model_provider、無ければ openai）。互換から公式へ戻すときに明示する */
async function defaultProvider(rpc, cwd) {
  const { config } = await rpc.request('config/read', { cwd, includeLayers: false }).catch(() => ({}));
  return typeof config?.model_provider === 'string' && config.model_provider ? config.model_provider : 'openai';
}
// app-server が落ちた。走っていた子は道連れなので、実行時の観測は捨てて履歴（thread/read）から引き直す
nativeRpc.onDown(() => {
  liveSubagents.clear();
  listCache.clear();
  messageCache.clear();
  parentCache.clear();
  recentReads.clear();
});

/** 期限切れの覚えを捨てる（親が何百あっても膨らまない） */
function pruneCache(map, ttl) {
  const now = Date.now();
  for (const [k, v] of map) if (now - v.at > ttl) map.delete(k);
}

/**
 * `thread/list { parentThreadId }` の子 id。
 *
 * **返ってきた行を parentThreadId で絞り直す**。parentThreadId を知らない版は、知らないフィールドを
 * 黙って無視して普通の一覧（トップレベルの会話）を返しうる。そのまま載せると会話がサブエージェントとして並ぶ。
 * 行がそもそも parentThreadId を持たない（= 知らない版）か、パラメータを撥ねられたら以後は使わない。
 *
 * useStateDbOnly は付けない。走っている子が state DB に反映される間合いが未確認で、
 * 実機（0.153.2、rollout 875 本）では付けなくても 1〜2ms で返った（docs/specs/host.md）。
 */
function listChildren(parent) {
  const hit = listCache.get(parent);
  if (hit && Date.now() - hit.at < LIST_TTL_MS) return hit.promise;
  pruneCache(listCache, LIST_TTL_MS);
  const promise = (async () => {
    if (!listByParent) return [];
    let res;
    try {
      res = await nativeRpc.request("thread/list", { parentThreadId: parent, limit: SUBAGENT_LIST_LIMIT }, 15_000);
    } catch (err) {
      if (noSuchMethod(err) || unknownField(err)) {
        listByParent = false;
        console.error("  codex: thread/list の parentThreadId を使えない版。実行時に見た子だけを一覧に出す");
      }
      return [];
    }
    const rows = Array.isArray(res?.data) ? res.data : [];
    if (rows.length && rows.every((t) => !t || !("parentThreadId" in t) && !t.source?.subAgent)) {
      listByParent = false;
      console.error("  codex: thread/list が parentThreadId を返さない版。実行時に見た子だけを一覧に出す");
      return [];
    }
    const out = [];
    for (const t of rows) {
      const p = t?.parentThreadId ?? t?.source?.subAgent?.thread_spawn?.parent_thread_id ?? null;
      if (!validId(t?.id) || p !== parent) continue;
      out.push(t.id);
      childMeta.set(t.id, { createdAt: toIso(t.createdAt), updatedAt: toIso(t.updatedAt) });
    }
    bounded(childMeta);
    return out;
  })();
  listCache.set(parent, { at: Date.now(), promise });
  return promise;
}

/**
 * thread/resume・thread/fork は、既定では会話の中身（turns）も 1 行で返す。画像の多い会話は保持役の 1 行の上限（16 MiB）を超えて捨てられ、
 * 応答が来ない（追加の指示が届かない）。中身は使わないので excludeTurns を付ける。知らない版に撥ねられたら以後は付けない
 */
let excludeTurns = true;
async function requestWithoutTurns(rpc, method, params, timeoutMs = 0) {
  if (excludeTurns) {
    try {
      return await rpc.request(method, { ...params, excludeTurns: true }, timeoutMs);
    } catch (err) {
      if (!unknownField(err)) throw err;
      excludeTurns = false;
      console.error(`  codex: ${method} の excludeTurns を使えない版。会話の中身ごと受け取る`);   // i18n-ignore: サーバーのログ
    }
  }
  return rpc.request(method, params, timeoutMs);
}

/** 親の items を読んで、子ごとの { origin, status, 時刻 } を作る。PARENT_TTL_MS のあいだ覚える */
function scanParent(parent) {
  const hit = parentCache.get(parent);
  if (hit && Date.now() - hit.at < PARENT_TTL_MS) return hit.promise;
  pruneCache(parentCache, PARENT_TTL_MS);
  const promise = (async () => {
    const thread = await readThread(nativeRpc, parent);
    const map = new Map();
    for (const turn of thread?.turns ?? []) {
      const at = { start: toIso(turn.startedAt), end: toIso(turn.completedAt) ?? toIso(turn.startedAt) };
      for (const item of turn.items ?? []) {
        if (SUBAGENT_ITEMS.includes(item?.type)) {
          const from = item.type === "collabAgentToolCall" ? (item.senderThreadId ?? parent) : parent;
          applySubagentItem(map, from, item, at);
        }
      }
    }
    for (const [id, e] of map) if (e.parent !== parent) map.delete(id);   // 孫は直接の子ではない
    return map;
  })();
  promise.catch(() => parentCache.delete(parent));   // 失敗は覚えない
  parentCache.set(parent, { at: Date.now(), promise });
  return promise;
}

const isKnownChild = (parent, child) =>
  nativeRpc.parents.get(child) === parent || liveSubagents.get(child)?.parent === parent;

/** limit を超えたら先頭（依頼に当たる最初の発言）と末尾を残す。Claude の subagentEntries と同じ規則 */
function trimMessages(messages, limit) {
  const kept = limit > 0 && messages.length > limit
    ? [messages[0], ...(limit > 1 ? messages.slice(messages.length - (limit - 1)) : [])]
    : messages;
  return kept.map((m) => ({ ...m }));
}

function subagentState(e, child, fromHistory) {
  const meta = childMeta.get(child);
  const terminal = TERMINAL.has(e.status);
  // 履歴から導いた時刻はターンの時刻（粗い）。子の Thread の時刻があればそちらが正確
  const startedAt = fromHistory ? (meta?.createdAt ?? e.startedAt) : (e.startedAt ?? meta?.createdAt);
  const endedAt = !terminal ? null : fromHistory ? (meta?.updatedAt ?? e.endedAt) : (e.endedAt ?? meta?.updatedAt);
  return { status: e.status, startedAt: startedAt ?? null, endedAt: endedAt ?? null };
}

/** ToolRequestUserInputQuestion[] -> 正規形の questions（web の質問カードが読む形）。 */
function toQuestions(list) {
  return (list ?? []).map((q) => ({
    question: String(q.question ?? ""),
    header: q.header ?? null,
    // スキーマに複数選択の指定は無い。単一選択として出す
    multiSelect: false,
    options: (q.options ?? []).map((o) => ({ label: String(o.label ?? ""), description: o.description ?? null })),
  }));
}

/**
 * 正規形の answers（`{ 質問文: "A, B" }`） -> ToolRequestUserInputResponse。
 * codex は**質問 id をキーにした配列**を求めるので、質問文から id へ引き直す。
 */
function toUserInputResponse(questions, answers) {
  const out = {};
  for (const q of questions ?? []) {
    const raw = answers?.[q.question];
    const picked = Array.isArray(raw) ? raw.map(String)
      : typeof raw === "string" && raw.trim()
        ? raw.split(",").map((s) => s.trim()).filter(Boolean)
        : [];
    out[q.id] = { answers: picked };
  }
  return { answers: out };
}

// ---------------------------------------------------------------- 履歴

/**
 * thread/read {includeTurns:true} と同じ形の turns/items（readThread。codex-history.mjs）-> NormalizedMessage[]。
 *
 * codex のアイテムは「1ターンの中に時系列で並ぶ」形なので、
 * reasoning とツールを assistant の発言に畳んでから積む
 * （Claude の transcriptToMessages と同じ形にして、web/render.mjs をそのまま使う）。
 */
const userItemText = (item) => (item?.content ?? []).filter((c) => c?.type === "text" && typeof c.text === "string").map((c) => c.text).join("");

/**
 * モデルを断られて失敗した turn は、利用者の発言だけが記録に残る（Codex は発言を記録してからモデルを呼ぶ）。
 * 新しい版でのやり直し（同じスレッドへ同じ発言を送り直す）で同じ発言が 2 回並ばないよう、直後の turn が同じ発言で始まるときは前の分を捨てる。
 * 出力・ツール・エラー以外の項目を持つ失敗の turn は残す
 */
function supersededByRetry(turn, next) {
  if (turn?.status !== "failed" || !next) return false;
  const items = turn.items ?? [];
  if (items.length !== 1 || items[0]?.type !== "userMessage") return false;
  const again = (next.items ?? []).find((item) => item?.type === "userMessage");
  const text = userItemText(items[0]);
  return Boolean(text.trim()) && again != null && userItemText(again) === text;
}

function threadToMessages(thread, { fullResults = false, onCompaction = null } = {}) {
  const messages = [];

  const turns = thread?.turns ?? [];
  for (const [turnIndex, turn] of turns.entries()) {
    if (supersededByRetry(turn, turns[turnIndex + 1])) continue;
    const at = toIso(turn.startedAt ?? turn.completedAt);
    let thinking = "";
    let toolCalls = [];

    const flushTools = () => {
      if (!toolCalls.length) return;
      messages.push({
        role: "assistant", text: "", uuid: toolCalls[0].id, at,
        ...(thinking ? { thinking } : {}),
        toolCalls,
      });
      thinking = "";
      toolCalls = [];
    };

    // A replayed notification with the same id is still the same invocation.
    const unique = new Map();
    for (const item of turn.items ?? []) unique.set(item.id ?? Symbol(), item);
    for (const raw of unique.values()) {
      const item = normalizeCompatTool(raw);
      if (item?.type === 'contextCompaction') {
        onCompaction?.(item, turn, messages.length);
        continue;
      }
      if (item?.type === "userMessage") {
        flushTools();
        // Codex Desktop が人の本文の先頭に付ける画面の状態（<in-app-browser-context>）は外す
        const text = stripInjectedContext((item.content ?? [])
          .filter((c) => c?.type === "text" && typeof c.text === "string")
          .map((c) => c.text).join(""));
        const attachments = (item.content ?? []).filter(c => c?.type !== "text");
        if (text.trim() || attachments.length) messages.push({ role: "user", text, uuid: item.id, at,
          ...(attachments.length ? { attachments: structuredClone(attachments) } : {}) });
        continue;
      }

      if (item?.type === "reasoning") {
        // summary（要約された思考）が正。content が来るのは設定次第
        const parts = [...(item.summary ?? []), ...(item.content ?? [])].filter((s) => typeof s === "string");
        if (parts.length) thinking += (thinking ? NL : "") + parts.join(NL);
        continue;
      }

      if (item?.type === "agentMessage") {
        const msg = { role: "assistant", text: String(item.text ?? ""), uuid: item.id, at };
        if (thinking) { msg.thinking = thinking; thinking = ""; }
        if (toolCalls.length) {
          msg.toolCalls = toolCalls;
          // 畳んだツールは本文より前に走った（追加指示の置き場がツールの錨で発言を分けるときに使う。web/task-instructions.mjs）
          msg.textAfterTools = true;
          toolCalls = [];
        }
        if (msg.text || msg.thinking || msg.toolCalls) messages.push(msg);
        continue;
      }

      // 入力欄の `!`（Codex の TUI・Desktop の `!` も同じ）。エージェントのツールではなく、人が走らせた行
      if (isUserShell(item)) {
        flushTools();
        const command = userShellCommand(item);
        const aborted = userShellAborted(item);
        messages.push({ role: "user", kind: "shell", text: `! ${command}`, command,
          stdout: item.aggregatedOutput && !aborted ? shellText(item.aggregatedOutput) || null : null, stderr: null,
          exitCode: Number.isInteger(item.exitCode) && !aborted ? item.exitCode : null, uuid: item.id, at,
          ...(aborted ? { stopped: true } : {}), ...(item.status === "inProgress" ? { running: true } : {}) });
        continue;
      }

      if (TOOL_ITEMS.has(item?.type)) {
        const r = toolResult(item);
        // pleiad_computer の全文は印を除いた text（item には画像の base64 が入っているので JSON にしない）
        const full = !fullResults ? null : codexComputerName(item) && item.result ? computerResult(mcpText(item.result), (text) => ({ text, truncated: false })).text : JSON.stringify(item);
        toolCalls.push({
          id: item.id ?? null,
          name: toolName(item),
          input: toolInput(item),
          // 進行中のまま残っているアイテムは結果を持たない
          result: item.status === "inProgress" ? null : { ...r, text: fullResults ? full : r.text, truncated: fullResults ? false : r.truncated },
        });
      }
    }

    flushTools();
    if (thinking) messages.push({ role: "assistant", text: "", uuid: `${turn.id}-thinking`, at, thinking });
  }

  return messages;
}

/**
 * 発言の行と、その間の圧縮の境目を 1 回で作る。fromId は末尾だけを読んだときの、読み始めの手前の行（当たった返答）の id。
 * 先頭の境目の手前の行は読んでいないので、それを使う
 */
function historyWithCompactions(thread, options = {}, fromId = null) {
  const boundaries = [];
  const messages = threadToMessages(thread, { ...options, onCompaction: (item, turn, index) => {
    boundaries.push({ index, id: `native:${item.id}`, nativeId: item.id, turnId: turn.id ?? null,
      phase: 'complete', trigger: 'auto', atEstimated: true,
      at: Number(turn.completedAt ?? turn.startedAt ?? thread.updatedAt) * 1000 });
  } });
  const compactions = boundaries.map(({ index, ...entry }) => ({ ...entry,
    beforeMessageId: messages[index]?.uuid ?? null, afterMessageId: messages[index - 1]?.uuid ?? (index === 0 ? fromId : null) }));
  return { messages, compactions };
}

const codexCompactionsFromHistory = (thread) => historyWithCompactions(thread).compactions;

// 一覧に出す thread の作り手。既定は対話のもの（cli・vscode）だけ。外で走らせた codex exec などは、
// 一覧には出さず検索と絞り込みだけで探せる会話として運ぶので、全部を頼む（subAgent の子は含めない）
const LIST_SOURCE_KINDS = ['cli', 'vscode', 'exec', 'appServer', 'unknown'];
const codexOrigins = createCodexOrigins();

/** thread/list。sourceKinds を知らない版の app-server は、拒まれたら付けずにもう一度頼む（core/backends/codex-list.mjs） */
// sortKey を渡さないと Codex は作成時刻の順に返す（0.169・0.170 の実機で確認）。一覧は更新時刻で並べ、読み足した古い行を残す境目
// （core/session-list.mjs の floor）も「浅い読みは更新の新しい順」を前提にするので、更新時刻の順を頼む
function listCodexThreads({ limit, strict, until = null }) {
  return listThreadsOfKinds(rpc, { limit, strict, until, sortKey: "updated_at", sortDirection: "desc", sourceKinds: LIST_SOURCE_KINDS });
}
// 一覧の定期の照合が読み直さないよう、読んだ thread/list を rollout の形と一緒に覚える（core/backends/codex-list.mjs）。
// 見るのはこのバックエンドの app-server が読む置き場（アカウントの env の CODEX_HOME。無ければ既定）
const threadListMemo = createThreadListMemo({ stamp: () => codexSessionsStamp(env?.CODEX_HOME || codexDefaultHome()) });

/** Thread -> バックエンド共通のセッション行。時刻は秒ではなく**ミリ秒**（スキーマの int64）。 */
function toRow(t) {
  if (!t?.id) return null;
  return {
    sessionId: t.id,
    // name が正本（thread/name/set で公式クライアントと共有される）。無ければ preview を出す
    title: t.name || (t.preview ? promptTitle(t.preview) : null) || null,
    cwd: t.cwd ?? null,
    createdAt: toIso(t.createdAt),
    lastModified: toMs(t.updatedAt),
    tag: null,   // codex に状態タグは無い。sidecar が正本（capabilities.tag: false）
    ...(t.forkedFromId ? { parent: { sessionId: t.forkedFromId, atMessage: null } } : {}),
  };
}

// ------------------------------------------------ バックグラウンド端末の見張り

/**
 * ターンの外でも動いている端末（`unified_exec`）を、会話ごとに見張る（issue #6、docs/specs/host.md）。
 *
 * **runTurn の attach / detach とは独立**。`rpc.onNotify` は全部の通知を受けるので、
 * ターンが終わって detach した後に届く `item/completed`（turnId は終わったターンのまま）も拾える。
 * 見張るのは Pleiad が 1 度でもターンを回したスレッドだけ。子スレッド（サブエージェント）の
 * 通知は同じ接続に流れてくるが、会話を持たないので数えない
 * （親のターンをまたぐ子はこれまでの記録で 0 件。出てきたら同じ仕組みに kind: "agent" で足す）。
 *
 * contextRuntime のターンは別プロセスの app-server を立て、ターンの終わりに落とす。
 * 端末も道連れになるので見張らない（native の rpc だけを見る）。
 *
 * 印を出す先は**Pleiad の会話 id**（`hostSessionId`）。バックエンドを乗り換えた会話では
 * codex の threadId と会話 id が別物なので、通知を引く鍵（threadId）と報告先を分けて持つ。
 */
const trackers = new Map();   // threadId -> { tracker, sessionId }（sessionId = 報告先の会話 id）
let host = null;              // server が渡す口（background / event）
let watching = false;
nativeRpc.canReleaseThread = threadId => !(trackers.get(threadId)?.tracker.size > 0);

/** 報告先の会話 id から見張りを引く（stopBackground は会話 id で来る）。 */
const watchOf = (sessionId) =>
  [...trackers].find(([, w]) => w.sessionId === sessionId)?.[1] ?? null;

/**
 * `thread/backgroundTerminals/list` で照合できるか。
 *
 * この method は `generate-json-schema` の出力に**現れない**（experimental）。
 * 実機で叩いて確かめた（codex-cli 0.154.0-alpha.6.2、2026-09-16）:
 *   thread/backgroundTerminals/list      -> `{ data: [...], nextCursor: string|null }`（cursor は数字の文字列）
 *   thread/backgroundTerminals/terminate -> `{ terminated: boolean }`（processId は数字の文字列）
 *   thread/backgroundTerminals/clean     -> `{}`
 * 一覧はスレッドが**ロード済み**でないと `thread not found` になる（Pleiad は毎ターン resume するので通る）。
 * 古い版（0.147.0 で確認）はこの method を持たない。
 */
let reconcilable = true;
let reconcileTimer = null;
let warnedShape = false;
/** 照合の間隔。タイマーを張る時点で読む（テストが短くできるように） */
const reconcileMs = () => Number(process.env.PLEIAD_CODEX_RECONCILE_MS ?? 60_000);
/** cursor を追う上限。1 会話の端末がこれを超えることは実際には無い */
const MAX_TERMINAL_PAGES = 20;

/**
 * この版の「そんな method は無い」。
 * codex 0.154 は JSON-RPC の -32601 ではなく **-32600 + `unknown variant`** で返す
 * （実機で確認。`thread/definitelyNotAMethod` がこの形になる）。両方を見る。
 */
const noSuchMethod = (err) =>
  err?.code === -32601 || (err?.code === -32600 && /unknown variant/i.test(String(err?.message ?? "")));

const report = (w) => {
  for (const x of w.tracker.list()) host?.event?.(w.sessionId, { type: "task.command", id: x.id, state: "background" });
  host?.background?.(w.sessionId, w.tracker.list(), { account });   // 保持役は接続先ごと（holdsBackground）
  syncReconcile();
  heldAppServer()?.touchLabel();   // 保持役の札の watch（裏の端末を数えているスレッド）
};

/** 裏で終わった端末の結果を、終わったターンのツールカードへ差し込む。 */
const reportFinished = (w, item) =>
  host?.event?.(w.sessionId, { type: "tool.result", id: item.id, commandCompleted: true, ...toolResult(item) });

function onWatchedNotification(method, params, info = null) {
  const threadId = params?.threadId;
  const w = threadId ? trackers.get(threadId) : null;
  if (!w) return;
  const { changed, finished } = w.tracker.observe(method, params);
  // 付け直しの記録の再生（info.replay）は、追跡器の状態だけ作る。旧サーバーが出した印・結果は出し直さない
  if (info?.replay) return;
  for (const event of commandActivity(method, params)) host?.event?.(w.sessionId, event);
  if (finished) reportFinished(w, finished);
  if (changed) report(w);
}

/**
 * この会話を見張る。ターンの id が決まった時点で呼ぶ。
 * sessionId は印を出す先（乗り換えた会話なら Pleiad の会話 id、そうでなければ threadId と同じ）。
 */
function watchThread(threadId, sessionId) {
  if (!threadId) return null;
  const known = trackers.get(threadId);
  if (known) {
    known.sessionId = sessionId || known.sessionId;
    return known;
  }
  const w = { tracker: createTerminalTracker(), sessionId: sessionId || threadId };
  trackers.set(threadId, w);
  return w;
}

// 保持役の子の app-server につながった。このサーバーが札の控えを持つ口を渡し、引き継いだ子なら、前のサーバーの控えを戻す
// （ロード済みのスレッドの設定。裏の端末は app-server に聞き直して追跡器を作り直す。ターンの付け直しは adoptTurn）
let heldTerminalWatch = null;    // 付け直した子の札の watch（threadId -> 報告先の会話の id）。attachHost の後に端末を引き直す
nativeRpc.onStart(() => {
  const server = heldAppServer();
  if (server) {
    server.metaSnapshot = heldMeta;
    if (server.adopted) {
      restoreHeldMeta(server.meta);
      heldTerminalWatch = server.meta?.watch && typeof server.meta.watch === 'object' ? server.meta.watch : null;
      void restoreTerminals();
    }
  }
  notifyExecutableStart();
});

async function restoreTerminals() {
  if (!host || !heldTerminalWatch) return;
  const watch = heldTerminalWatch;
  heldTerminalWatch = null;
  for (const [threadId, sessionId] of Object.entries(watch)) {
    if (!validId(threadId)) continue;
    let entries;
    try { entries = await listTerminals(threadId); } catch { continue; }
    if (!entries?.length) continue;
    const w = watchThread(threadId, typeof sessionId === 'string' ? sessionId : threadId);
    if (w.tracker.restore(entries)) report(w);
  }
}

/**
 * ターンが終わった。`turn/completed` が来ない終わり方（error 通知・中断）でも裏へ回す。
 * 端末が 1 本も残らなければ見張りを畳む（次のターンでまた張る）。
 */
function endTurn(threadId) {
  const w = threadId ? trackers.get(threadId) : null;
  if (!w) return;
  if (w.tracker.endTurn()) report(w);
  if (!w.tracker.size) { trackers.delete(threadId); heldAppServer()?.touchLabel(); }
  syncReconcile();
}

function syncReconcile() {
  const want = reconcilable && [...trackers.values()].some((w) => w.tracker.size > 0);
  if (want && !reconcileTimer) {
    reconcileTimer = setInterval(() => { reconcileAll().catch(() => {}); }, reconcileMs());
    reconcileTimer.unref?.();
  }
  if (!want && reconcileTimer) { clearInterval(reconcileTimer); reconcileTimer = null; }
}

function giveUpReconcile(why) {
  if (!reconcilable) return;
  reconcilable = false;
  syncReconcile();
  console.error(`  codex: バックグラウンド端末の照合をやめた（${why}）。遅れて届く item/completed だけで数える`);
}

/**
 * 1 スレッド分の端末一覧を `nextCursor` を追って全部読む。読み切れなければ null。
 *
 * **途中までの一覧で引いてはいけない**。まだ生きている端末が次のページに居るだけかもしれず、
 * 消すと「動いているのに印が無い」に戻る。読めなかったときは何もしないのが正しい。
 */
async function listTerminals(threadId) {
  const all = [];
  let cursor = null;
  for (let page = 0; page < MAX_TERMINAL_PAGES; page += 1) {
    const res = await nativeRpc.request(
      "thread/backgroundTerminals/list",
      { threadId, ...(cursor == null ? {} : { cursor }) }, 15_000,
    );
    const entries = Array.isArray(res?.data) ? res.data
      : Array.isArray(res?.terminals) ? res.terminals
      : Array.isArray(res) ? res
      : null;
    if (!entries) return null;
    all.push(...entries);
    cursor = res?.nextCursor ?? null;
    if (cursor == null) return all;
  }
  return null;
}

/**
 * 数えている端末を app-server に問い合わせて突き合わせる。取りこぼした終了を引くため。
 * 読めない応答で印を消さない。
 */
async function reconcileAll() {
  if (!reconcilable) return;
  for (const [threadId, w] of [...trackers]) {
    if (!w.tracker.size) continue;
    let entries;
    try {
      entries = await listTerminals(threadId);
    } catch (err) {
      // method ごと無い版なら、以後は照合しない。
      // そうでなければこのスレッドだけ飛ばす（unload されていると thread not found が返る。
      // これは -32601 ではなく -32600 で、諦める理由にはならない）
      if (noSuchMethod(err)) return giveUpReconcile("この codex には thread/backgroundTerminals/list が無い"); // i18n-ignore: ログにだけ出る（giveUpReconcile は console.error）
      continue;
    }
    if (entries === null) continue;   // 読み切れなかった。消さずに見送る
    const before = w.tracker.list();
    const { changed, understood } = w.tracker.reconcile(entries);
    if (understood) for (const x of before) if (!w.tracker.has(x.id)) host?.event?.(w.sessionId, { type: "task.command", id: x.id, state: "completed" });
    if (!understood) {
      // 応答はあるが、端末を見分ける id を拾えなかった。実機の要素の形が分かったら reconcile を直す
      if (!warnedShape) {
        warnedShape = true;
        console.error(`  codex: バックグラウンド端末の一覧の形が読めない: ${JSON.stringify(entries).slice(0, 300)}`);
      }
      continue;
    }
    if (changed) report(w);
  }
}

// ---------------------------------------------------------------- backend

function codexContextWindow(tokenUsage) {
  const usedTokens = tokenUsage?.last?.totalTokens;
  const windowTokens = tokenUsage?.modelContextWindow;
  return Number.isFinite(usedTokens) && Number.isFinite(windowTokens) && windowTokens > 0
    ? { type: 'contextWindow', usedTokens, windowTokens } : null;
}

function codexCompactionEvent(method, params) {
  if (method === 'thread/compacted' ||
      (method === 'item/completed' && params?.item?.type === 'contextCompaction'))
    return { type: 'compaction', phase: 'complete', trigger: 'auto', nativeId: params?.item?.id ?? null,
      turnId: params?.turnId ?? null };
  if (method === 'item/started' && params?.item?.type === 'contextCompaction')
    return { type: 'compaction', phase: 'start', trigger: 'auto', turnId: params?.turnId ?? null };
  return null;
}

/**
 * 付け直し: 印より前に生まれて走っている子（サブエージェント）の親子を、thread/list { parentThreadId } から引き直す（孫まで 3 段）。
 * 子の thread/started は出ない版（0.160.0）があり、親の通知（collabAgentToolCall の receiverThreadIds）は印の後の分しか再生に無い。
 * 子の承認は親の会話へ回す（codex-rpc.mjs の #target）ので、親子が分からないと子の依頼が断られる
 */
async function relearnChildren(rpc, root) {
  const queue = [[root, 0]];
  const seen = new Set([root]);
  while (queue.length) {
    const [parent, depth] = queue.shift();
    if (depth >= 3) continue;
    const res = await rpc.request('thread/list', { parentThreadId: parent, limit: SUBAGENT_LIST_LIMIT }, 15_000).catch(() => null);
    for (const row of res?.data ?? []) {
      if (!validId(row?.id) || seen.has(row.id)) continue;
      seen.add(row.id);
      const spawn = row.source?.subAgent?.thread_spawn;
      rpc.learnChild(row.id, parent, { nickname: row.agentNickname ?? spawn?.agent_nickname, path: spawn?.agent_path, role: row.agentRole ?? spawn?.agent_role });
      queue.push([row.id, depth + 1]);
    }
  }
}

const backend = {
  async usage() { return codexQuota(await rpc.request('account/rateLimits/read', {}, 15_000)); },
  /**
   * Codex が今読む hooks と、その信頼状態（trustStatus: trusted / untrusted / modified / managed）と hash（hooks/list）。
   * 読むだけ。信頼・停止の RPC は無い（docs/specs/host.md）
   */
  async hooksList(cwds) { return (await rpc.request('hooks/list', { cwds }, 15_000))?.data ?? []; },
  id: "codex",
  label: "OpenAI Codex",
  get description() { return t("codex.description"); },

  // 能力の印と性質は core/backends/agent-marks.mjs（公開文書も同じデータから作る）
  capabilities: CAPABILITY_STATES.codex,
  traits: AGENT_TRAITS.codex,

  toolHints: TOOL_HINTS,
  subagentTools: SUBAGENT_ITEMS,

  async compact({ sessionId, emit, cwd, hooksRuntime = null, contextRuntime = null }) {
    if (!validId(sessionId)) throw new Error(t('codex.errors.noThreadId', { method: 'thread/compact/start' }));
    // 通常のターンと同じ設定のサーバーを使う。共有サーバーで開いたままにすると、次の専用サーバーが書き込みロックで再開できない。
    const rpc = contextRuntime ? await contextRpc(contextRuntime, cwd, nativeRpc, { held: false }) : nativeRpc;
    let off, timer;
    try {
      // 圧縮でも PreCompact / PostCompact の hooks が動く。通常のターンと同じく、Hooks を Pleiad がそろえる会話は登録と止める key を渡し、
      // 違う config でロードされている（か分からない）スレッドは外してから読み直す
      const hooks = hooksRuntime ? await codexHooksConfig(hooksRuntime, rpc, cwd) : null;
      const hooksKey = hooks?.key ?? '';
      await unloadForHooks(rpc, sessionId, hooksKey);
      await requestWithoutTurns(rpc, 'thread/resume', { threadId: sessionId, ...(hooks ? { config: { hooks: hooks.config } } : {}) });
      if (rpc === nativeRpc) { loadedHooks.set(sessionId, hooksKey); heldAppServer()?.touchLabel(); }
      const completed = new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Compaction timed out')), 300_000);
        timer.unref?.();
        off = rpc.onNotify((method, params) => {
          if (params?.threadId !== sessionId) return;
          if (method === 'thread/tokenUsage/updated') {
            const window = codexContextWindow(params.tokenUsage);
            if (window) emit(window);
            return;
          }
          if (method === 'hook/started' || method === 'hook/completed') { emit(codexHookRun(method, params, hooksRuntime)); return; }
          const event = codexCompactionEvent(method, params);
          if (event?.phase !== 'complete') return;
          clearTimeout(timer);
          emit({ ...event, trigger: 'manual' });
          resolve();
        });
      });
      completed.catch(() => {});
      emit({ type: 'compaction', phase: 'start', trigger: 'manual' });
      await rpc.request('thread/compact/start', { threadId: sessionId });
      await completed;
    } finally {
      clearTimeout(timer); off?.();
      if (rpc !== nativeRpc) await rpc.stop();
    }
  },

  // ---- サブエージェント（第 1 引数はネイティブの threadId。conversations.mjs が翻訳済み）--------

  /** 直接の子の threadId。thread/list { parentThreadId } と、実行時に覚えた子の和 */
  async listSubagents(threadId) {
    if (!validId(threadId)) return [];
    const ids = new Set(await listChildren(threadId));
    for (const [child, parent] of nativeRpc.parents) if (parent === threadId && validId(child)) ids.add(child);
    for (const [child, e] of liveSubagents) if (e.parent === threadId) ids.add(child);
    ids.delete(threadId);
    return [...ids];
  },

  /**
   * 子の会話。readThread（codex-history.mjs）-> threadToMessages。
   * 子であることを確かめてから返す（agentId はクライアントから戻ってくる値）。
   * 終わった子は updatedAt が変わらない限り読み直さない。走っている子は MESSAGES_TTL_MS ごと。
   */
  async getSubagentMessages(threadId, agentId, { limit = 200 } = {}) {
    if (!validId(threadId) || !validId(agentId) || threadId === agentId) return [];
    const cached = messageCache.get(agentId);
    if (cached?.parent === threadId) {
      const fresh = Date.now() - cached.at < MESSAGES_TTL_MS;
      const settled = liveSubagents.get(agentId)?.status !== "running"
        && cached.stamp && childMeta.get(agentId)?.updatedAt === cached.stamp;
      if (fresh || settled) return trimMessages(cached.messages, limit);
    }
    const t = await readThread(nativeRpc, agentId);
    if (!t) return [];
    const parent = t.parentThreadId ?? t.source?.subAgent?.thread_spawn?.parent_thread_id ?? null;
    if (parent ? parent !== threadId : !isKnownChild(threadId, agentId)) return [];
    const messages = threadToMessages(t);
    messageCache.set(agentId, { parent: threadId, at: Date.now(), stamp: toIso(t.updatedAt), messages });
    bounded(messageCache, 200);
    return trimMessages(messages, limit);
  },

  /**
   * 子を生んだ委譲の item id（= tool.start の event.id と同じ空間）。
   * subAgentActivity(kind=started) の id、無ければ spawnAgent の collabAgentToolCall の id。分からなければ null
   */
  async getSubagentOrigin(threadId, agentId) {
    if (!validId(threadId) || !validId(agentId)) return null;
    const live = liveSubagents.get(agentId);
    if (live?.parent === threadId && live.originKind === "activity") return live.origin;
    const past = (await scanParent(threadId).catch(() => null))?.get(agentId);
    return past?.origin ?? (live?.parent === threadId ? live.origin : null) ?? null;
  },

  /**
   * 子の状態 { status, startedAt, endedAt }。分からなければ null。
   * 親が native の接続で走っている間は通知が正（呼び出しなし）。そうでなければ親の items から
   * （PARENT_TTL_MS のあいだ覚える）。
   */
  async getSubagentState(threadId, agentId) {
    if (!validId(threadId) || !validId(agentId)) return null;
    const live = liveSubagents.get(agentId);
    const mine = live?.parent === threadId && live.status ? live : null;
    if (mine && (TERMINAL.has(mine.status) || nativeRpc.threads.has(threadId))) return subagentState(mine, agentId, false);
    const past = (await scanParent(threadId).catch(() => null))?.get(agentId);
    if (past?.status) return subagentState(past, agentId, true);
    return mine ? subagentState(mine, agentId, false) : null;
  },

  /**
   * server がターンの外の口を渡してくる（docs/specs/host.md）。起動時に 1 回。
   * ここで全通知の見張りを張る。runTurn の attach / detach とは独立に生き続ける。
   */
  attachHost(h) {
    host = h;
    if (watching) return;
    watching = true;
    nativeRpc.onNotify(onWatchedNotification);
    void restoreTerminals();
    // app-server が落ちた・入れ替わった。走っていた端末は道連れなので、数えたままにしない
    nativeRpc.onDown(() => {
      for (const [, w] of [...trackers]) {
        for (const id of w.tracker.commandIds()) host?.event?.(w.sessionId, { type: "task.command", id, state: "unknown" });
        if (w.tracker.clear()) host?.background?.(w.sessionId, []);
      }
      trackers.clear();
      syncReconcile();
    });
  },

  /**
   * 裏で動いている端末を 1 本止める（`running.background` の行から呼ぶ）。
   *
   * taskId は `background` の tasks の id、つまり `commandExecution` の itemId。
   * codex が求めるのは **processId**（数字の文字列）なので、見張りが覚えているものへ引き直す。
   * 止めた後は codex に聞き直して数え直す（`item/completed` を待たずに印を消すと、
   * 実際には生きている端末の印を落としうる）。
   */
  getBackgroundTask(sessionId, taskId) {
    return watchOf(sessionId)?.tracker.detail(taskId) ?? null;
  },

  async stopBackground(sessionId, taskId) {
    const w = watchOf(sessionId);
    const processId = w?.tracker.processIdOf(taskId) ?? null;
    if (!w) throw new Error(t("codex.errors.notWatching"));
    if (!processId) throw new Error(t("codex.errors.noProcessId"));

    const threadId = [...trackers].find(([, x]) => x === w)?.[0];
    let res;
    try {
      res = await nativeRpc.request(
        "thread/backgroundTerminals/terminate", { threadId, processId: String(processId) }, 30_000);
    } catch (err) {
      if (!noSuchMethod(err)) throw err;
      // 古い codex（0.147.0 で確認）はこの method を持たない。生のプロトコルエラーは見せず、直し方を言う
      throw new Error(t("codex.errors.cannotStopBackground"));
    }
    await reconcileAll().catch(() => {});
    return { stopped: res?.terminated !== false };
  },

  /** 裏の端末が、サーバーの入れ替えで止まらないか（共有の app-server が保持役の子のとき。新しいサーバーが app-server に聞き直して数え直す）。server の running の held */
  holdsBackground() { return Boolean(heldAppServer()); },

  modes: () => Object.fromEntries(Object.entries(MODES).map(([id, m]) => [id, vocab(m)])),

  /**
   * model/list の id。`""`（既定に従う）を先頭に置く。
   * `""` には実際に使われるモデル（resolvesTo）とその efforts / defaultEffort を写す。
   * 実際に使われるのは config.toml の model（config/read）、無ければ model/list の isDefault（runTurn と同じ順）。
   */
  async models(cwd, options = {}) {
    const list = await modelList(options);
    const config = await readConfig(cwd);
    const out = { ...list, "": { ...list[""] } };
    const configured = config?.model;
    const target = configured && out[configured] && configured !== "" ? configured : configured ? null : listDefault;
    const effort = config?.model_reasoning_effort;
    // 設定のエフォートはどのモデルにも効く（runTurn は config の値を先に見る）
    if (effort) for (const [id, m] of Object.entries(out)) if (id && m.efforts?.includes(effort)) out[id] = { ...m, defaultEffort: effort };
    if (target && out[target]) Object.assign(out[""], { resolvesTo: target, efforts: out[target].efforts, defaultEffort: out[target].defaultEffort });
    // 一覧に無いモデルを設定している。名前だけ出す（段は codex に任せる）
    else if (configured) Object.assign(out[""], { resolvedLabel: configured, note: t("codex.models.configured", { model: configured }) });
    return out;
  },

  // ---- 実行 ---------------------------------------------------------------

  async runTurn(turnArgs, adopt = null) {
    // 以前は引数だったので、本体は再代入してよい（const にすると "Assignment to constant variable" で最初のターンが落ちる）
    let { prompt, sessionId, hostSessionId, cwd, mode, model, effort, emit: emitInput, onPromptDelivered, askPermission, signal, control, ephemeral = false, autoCompactThreshold = null, visualizeInstructions, browserEnv, browserInstructions, browserRuntime = null, contextRuntime, agentRuntime, computerRuntime = null, controlRuntime = null, shellRuntime = null, hooksRuntime = null, secretsRuntime = null, endpoint = null, internal = false, locale, notes = [], botInstructions = null, botFolders = null } = turnArgs;
    let emit = emitInput;
    // 会話のシェルへ渡す秘密情報と変数。空なら渡さない
    const secretsEnv = secretsRuntime?.env && Object.keys(secretsRuntime.env).length ? secretsRuntime.env : null;
    // adopt は付け直し（{ source, card }。adoptTurn だけが渡す。無停止の更新 段階 3）。保持役の子の app-server が持つ走っているターンを、記録の再生で引き取る
    // 再生の間の emit は replay（実行中のスナップショットとメモリの状態だけを作り、画面へは流さない。server の makeEmit）
    const emitOut = emit;
    let replaying = false;
    emit = (event, opts) => emitOut(event, replaying && !opts?.replay ? { ...opts, replay: true } : opts);
    const rpc = adopt?.source?.rpc ?? (contextRuntime ? await contextRpc(contextRuntime, cwd, nativeRpc).catch(e => { throw undelivered(e); }) : nativeRpc);
    // Hooks を Pleiad がそろえる会話。止める key はこのターンの直前に作り直す（起動の後に足された定義も、次のターンからは止まる）。
    // 作れなければターンを始めない（ネイティブと Pleiad の登録が二重に動くか、どちらも動かないため）
    let hooks = null;
    if (hooksRuntime && !adopt) {
      try { hooks = await codexHooksConfig(hooksRuntime, rpc, cwd); }
      catch (e) { if (rpc !== nativeRpc) rpc.stop(); throw undelivered(e); }
    }
    const hooksKey = hooks?.key ?? '';
    // 互換の接続先（core/compat-endpoints.mjs）。スレッドごとに modelProvider と model_providers.<id> を渡す（app-server は共有のまま）。
    // 鍵は experimental_bearer_token / http_headers で JSON-RPC に載る（argv・環境に出ない）。エラー文からは伏せる
    if (endpoint && !model) model = endpoint.roles?.main || undefined;
    const updatePlan = endpoint && endpointContextTokens(endpoint, model ?? '') > CODEX_FALLBACK_CONTEXT_TOKENS ? await updatePlanEnabled(cwd) : false;
    const compatOf = recordedProvider => codexCompatThread(endpoint, { recordedProvider, model, dataDir: store.dataDir, updatePlan });
    let compat = endpoint ? compatOf() : null;
    const hide = text => redactSecret(text, endpoint?.key);
    // 内部呼出しは untrusted + read-only（Issue #180。INTERNAL_MODE。道具自体は下の internalConfig が閉じる）
    const m = internal ? INTERNAL_MODE : (MODES[mode] ?? MODES.ask);
    // 利用者の MCP を閉じるには config/read が要る。読めない（null）なら閉じられないので始めない（fail-closed）。
    // 「既定の解決ができないだけ」で開いたままにしない（MCP の起動・接続は内部呼出しの外の副作用）
    const config = internal ? await readConfig(cwd, { fresh: true }) : null;
    if (internal && !config) throw Object.assign(new Error('codex: could not read the config to disable MCP servers'), { code: 'INTERNAL_UNAVAILABLE' });
    // shell・子のエージェント・実行系以外の口を全部閉じる上書き（untrusted でも承認なしで動く安全な読み取りがあるので、
    // 道具自体を出さない。codex features list で確かめた stable の feature 名）。通常会話には影響しない（この thread の config だけ）
    const internalConfig = internal ? {
      'features.shell_tool': false,     // shell の道具を出さない（新しい統合 exec）
      'features.unified_exec': false,   // 旧 exec の道具も出さない（両方 false で shell 口は閉じる）
      'features.code_mode': false,      // コード実行の口を出さない
      'features.multi_agent': false,    // ネイティブの子エージェントを出さない（子は永続の会話を作り、ephemeral の保証を破る）
      'features.multi_agent_v2': false,
      'features.hooks': false,          // codex の lifecycle hooks（hooks.json・[hooks]）
      'web_search': 'disabled',         // Web 検索のツールを出さない
      'features.view_image': false,     // ローカルの画像を読む道具を出さない
      'features.goals': false,          // 永続の目標（自動の続き）を出さない
      'features.apps': false,           // コネクター（アプリ）を出さない
      'features.memories': false,       // codex の記憶を読ませない
      'notify': [],                     // ターン終了に外部プログラムを起こさない
      ...Object.fromEntries(Object.keys(config?.mcp_servers ?? {}).map((name) => [`mcp_servers.${name}.enabled`, false])),
    } : null;

    // 承認カードに中身を載せるために、見たアイテムを覚えておく。
    // fileChange の承認要求は itemId しか運ばない（スキーマで確認済み）。
    const items = new Map();       // itemId -> ThreadItem
    let thinkingOpen = false;
    let sawText = false;
    let sawThinking = false;
    const messageText = new Map();
    const completedMessages = new Set();
    let turnId = null;
    let settleTurn = null;
    let completing = false;
    // 新規スレッドの最初のリクエストの入力トークン数（固定の部分の重さ。委譲の子の自動圧縮の閾値の見積もりに使う）
    let toldBase = Boolean(sessionId || adopt);
    // 実行前の拒否を拾う rollout（thread.path）と、turn/start の直前の長さ（ここから後がこのターンの分）。ephemeral では持たない
    let rolloutPath = null;
    let rolloutFrom = null;
    let retryModelError = null;
    // このターンで承認を求められたアイテム（call id）。拒否の approvalRequested に使う
    const asked = new Set();
    const finished = new Promise((resolve) => { settleTurn = resolve; });

    const openThinking = () => {
      if (thinkingOpen) return;
      thinkingOpen = true;
      emit({ type: "thinking.start" });
      emit({ type: "activity", state: "thinking" });
    };

    // 実行前の拒否（アイテムにならず、通知にも thread/read にも出ない。core/backends/codex-rejections.mjs）。
    // 会話の画面にはツールのエラーとして出し、tool.result の rejection に構造を載せる（server が委譲の結果に集める）。
    // 会話を開き直すと thread/read から作る履歴には残らない（docs/specs/host.md）
    const reportRejections = async () => {
      const found = await readTurnRejections({ file: rolloutPath, from: rolloutFrom, turnId, dataDir: store.dataDir });
      const ids = new Set();
      for (const [i, r] of found.entries()) {
        const rejection = { ...r, approvalRequested: Boolean(r.callId && asked.has(r.callId)) };
        let id = r.callId ?? `rejected-${turnId}-${i}`;
        if (ids.has(id) || items.has(id)) id = `${id}-rejected-${i}`;
        ids.add(id);
        emit({ type: "tool.start", id, name: "commandExecution", input: { command: r.command ?? "", cwd: null, rejected: true } });
        // i18n-dynamic: codex.rejected.
        const head = t(`codex.rejected.${r.kind}`, { reason: r.reason ?? "" });
        emit({ type: "tool.result", id, ...cut(`${head}${NL}${r.raw}`), isError: true, rejection });
      }
    };

    // 途中送信した outbox item の id。turn/steer に clientUserMessageId として預けると、
    // 会話に入った userMessage アイテムの clientId として返ってくる（最初のプロンプトの分は null）。
    // 受理（turn/steer の応答）と「走っているターンに入った」は別の瞬間なので、後者をここで拾う
    const steered = new Set();
    const noteDelivered = (item) => {
      if (item?.type !== "userMessage" || !item.clientId) return;
      if (!steered.delete(item.clientId)) return;   // 一度だけ（started と completed の両方が来る）
      // item.id はネイティブ履歴のその発言の id。保存の照合に使う（追加指示の deliveryId と nativeId の対応）
      emit({ type: "userMessage.delivered", messageId: item.clientId, ...(item.id ? { nativeId: item.id } : {}) });
    };

    const meter = createCodexMeter();
    // 付け直しの札（backendCard）から、記録の再生では戻らない控えを戻す（途中送信の合図を待つ id・承認を求めた id・実行前の拒否を読む rollout の位置）
    if (adopt) {
      const card = adopt.card ?? {};
      turnId = typeof card.turnId === 'string' ? card.turnId : null;
      for (const id of Array.isArray(card.steered) ? card.steered : []) if (typeof id === 'string') steered.add(id);
      for (const id of Array.isArray(card.asked) ? card.asked : []) if (typeof id === 'string') asked.add(id);
      rolloutPath = typeof card.rollout?.path === 'string' ? card.rollout.path : null;
      rolloutFrom = Number.isFinite(card.rollout?.from) ? card.rollout.from : null;
    }
    const canRetryModel = (error) => codexModelError(error) && turnArgs.codexModelRetried !== true;
    const failureResult = async (error, turns = null) => {
      const message = hide(String(error?.message ?? error?.type ?? error ?? t('codex.errors.failed')));
      if (!codexLimitError(error)) {
        const modelError = codexModelError(error);
        return { type: 'turnResult', outcome: 'error', turns,
          error: modelError ? `${message}${NL}${t('codex.errors.modelUnsupported', { version: rpc.executableInfo?.()?.version ?? '' })}` : message,
          ...(modelError ? { kind: 'model' } : {}) };
      }
      const usage = await rpc.request('account/rateLimits/read', {}, 15_000).then(codexQuota, () => null);
      const next = codexResetOf(usage?.windows, Date.now(), model);
      return { type: 'turnResult', outcome: 'limited', error: message, turns,
        resetsAt: next?.resetsAt ?? null, window: next?.window ?? null };
    };
    // 別プロセスの接続（contextRuntime）の通知は native の onNotify に来ない。サブエージェントの観測はここで足す
    const observe = rpc === nativeRpc ? () => {} : observeSubagents;
    const onNotification = (method, params) => {
      observe(method, params);
      if (isUserShell(params?.item) || (method === 'item/commandExecution/outputDelta' && userShellItems.has(params?.itemId))) return;
      for (const event of commandActivity(method, params)) emit(event);
      switch (method) {
        case 'thread/tokenUsage/updated': {
          if (!turnId || (params.turnId && params.turnId !== turnId)) return;
          const baseTokens = params.tokenUsage?.last?.inputTokens;
          if (!toldBase && !replaying && Number.isFinite(baseTokens) && baseTokens > 0) {
            toldBase = true;
            emit({ type: 'contextBase', tokens: baseTokens });
          }
          if (codexContextWindow(params.tokenUsage)) emit(codexContextWindow(params.tokenUsage));
          return emit({ type: 'usage', ...meter(params.tokenUsage) });
        }
        case 'thread/compacted':
          return emit(codexCompactionEvent(method, params));
        // hooks の発火（会話の右パネルの「発火の記録」）。Pleiad が渡した定義は source: sessionFlags。
        // Hooks を Pleiad がそろえる会話で、止めたはずのユーザー・プロジェクトの定義が走ったら漏れとして記録する
        case 'hook/started':
        case 'hook/completed':
          return emit(codexHookRun(method, params, hooksRuntime));
        case "turn/started":
          turnId ??= params?.turn?.id ?? null;
          return;

        case "item/agentMessage/delta": {
          if (turnId && params?.turnId && params.turnId !== turnId) return;
          if (completedMessages.has(params?.itemId)) return;
          const text = String(params?.delta ?? "");
          if (params?.itemId) messageText.set(params.itemId, (messageText.get(params.itemId) ?? "") + text);
          if (!sawText) { sawText = true; emit({ type: "activity", state: "writing" }); }
          return emit({ type: "text.delta", text });
        }

        case "item/reasoning/summaryTextDelta":
        case "item/reasoning/textDelta":
          openThinking();
          if (params?.delta) sawThinking = true;
          return emit({ type: "thinking.delta", text: String(params?.delta ?? "") });

        case "item/started": {
          const item = normalizeCompatTool(params?.item);
          if (!item?.id) return;
          if (item.type === "agentMessage" && turnId && params?.turnId && params.turnId !== turnId) return;
          // 入力欄の `!` の結果はエージェントのツールではない。backend.shell が拾って shell.* で出す
          if (isUserShell(item)) return;
          if (item.type === 'contextCompaction') emit(codexCompactionEvent(method, params));
          items.set(item.id, item);
          noteDelivered(item);
          if (!TOOL_ITEMS.has(item.type)) return;
          emit({ type: "activity", state: "running", label: t("activity.tool", { label: TOOL_HINTS[item.type]?.label ?? item.type }) });
          return emit({ type: "tool.start", id: item.id, name: toolName(item), input: toolInput(item),
            turnId: params.turnId, startedAt: params.startedAtMs, processId: item.processId });
        }

        // 差分が後から確定することがある。承認カードに載せるので覚え直す
        case "item/fileChange/patchUpdated": {
          const known = params?.itemId ? items.get(params.itemId) : null;
          if (known) items.set(params.itemId, { ...known, changes: params.changes ?? known.changes });
          return;
        }

        case "item/completed": {
          const item = normalizeCompatTool(params?.item);
          if (!item?.id) return;
          if (isUserShell(item)) return;
          if (item.type === 'contextCompaction') emit(codexCompactionEvent(method, params));
          const started = items.has(item.id);
          // 終わったターンのアイテムが遅れて届くことがある（バックグラウンド端末。turnId は昔のまま）。
          // このターンのカードにはしない。結果は見張り（codex-background.mjs）が会話へ出す
          if (!started && turnId && params?.turnId && params.turnId !== turnId) return;
          items.set(item.id, item);
          // item/started を取りこぼしたときの保険。届いていれば steered から消えていて何もしない
          noteDelivered(item);
          if (item.type === "reasoning" && thinkingOpen) thinkingOpen = false;
          if (item.type === "agentMessage") {
            if (turnId && params?.turnId && params.turnId !== turnId) return;
            if (completedMessages.has(item.id)) return;
            completedMessages.add(item.id);
            // 完了だけ届く場合も本文を復元する。逐次配送済みの本文は重ねない。
            const sent = messageText.get(item.id) ?? "";
            const text = String(item.text ?? "");
            if (text.startsWith(sent) && text.length > sent.length) emit({ type: "text.delta", text: text.slice(sent.length) });
            messageText.delete(item.id);
            if (!text && !sent && !sawText && !sawThinking) return;
            sawText = false;
            sawThinking = false;
            return emit({ type: "text.end", uuid: item.id });
          }
          if (!TOOL_ITEMS.has(item.type)) return;
          if (!started) emit({ type: "tool.start", id: item.id, name: toolName(item), input: toolInput(item),
            turnId: params.turnId, startedAt: params.startedAtMs, processId: item.processId });
          const r = toolResult(item);
          return emit({ type: "tool.result", id: item.id, commandCompleted: item.type === "commandExecution", ...r });
        }

        case "turn/completed": {
          if (completing || (adopt?.source.state.truncated && params?.turn?.id !== turnId)) return;
          completing = true;
          const status = params?.turn?.status ?? "completed";
          const err = params?.turn?.error;
          if (sawText) emit({ type: "text.end" });
          const result = status === 'interrupted' ? { type: 'turnResult', outcome: 'aborted', turns: 1 }
            : status === 'failed' ? failureResult(err, 1)
            : { type: 'turnResult', outcome: 'ok', turns: 1 };
          // 実行前に拒否されたコマンドを rollout から拾ってから、ターンを閉じる（拾えなくても結果は変えない）
          return void reportRejections().finally(async () => {
            const out = await result;
            if (status === 'failed' && canRetryModel(err)) retryModelError = err;
            if (!retryModelError) emit(out);
            settleTurn?.();
          });
        }

        case "error": {
          // codex が再試行するなら畳まない（turn/completed がこの後に来る）。
          // 再試行しないときは turn/completed が来ないので、ここでターンを終える。
          if (params?.willRetry) return;
          return void failureResult(params?.error ?? t('codex.errors.errorReturned')).then((out) => {
            if (canRetryModel(params?.error)) retryModelError = params?.error;
            if (!retryModelError) emit(out);
          }).finally(() => settleTurn?.());
        }

        default:
          return;
      }
    };

    // サブエージェント（子スレッド）の通知。codex-rpc が親の会話へ回してくる。
    // **本文やツールとしては出さない**（出すと親の発言・ツールに混ざる。子の中身は子のスレッドにある）。
    // 子の承認カードに中身を載せるために、進行中のアイテムだけ覚えて、終わったら忘れる
    const childItems = new Map();   // `${threadId} ${itemId}` -> ThreadItem
    const childKey = (child, itemId) => `${child?.threadId} ${itemId}`;
    const onChildNotification = (method, params, child) => {
      observe(method, params);
      const item = params?.item;
      if (method === "item/started" && item?.id) childItems.set(childKey(child, item.id), item);
      else if (method === "item/completed" && item?.id) childItems.delete(childKey(child, item.id));
      else if (method === "item/fileChange/patchUpdated" && params?.itemId) {
        const known = childItems.get(childKey(child, params.itemId));
        if (known) childItems.set(childKey(child, params.itemId), { ...known, changes: params.changes ?? known.changes });
      }
    };

    // child は子スレッドから来た要求のときだけ入る（{ threadId, nickname?, path?, role? }）。
    // 承認は親の会話（sessionId = 親の threadId）に出し、どの子の要求かを title に添える
    let compatTools;
    // 道具の呼び出し（item/tool/call）は承認の依頼ではない。答えられないときもカードを出さず、道具の失敗として理由を返す
    const callTool = async (params, child, resumed) => {
      // i18n-dynamic: agent:compatTool.
      const failure = (key, values) => ({ success: false, contentItems: [{ type: "inputText", text: agentT(locale, `compatTool.${key}`, values) }] });
      if (resumed) return failure("interrupted");   // 前のサーバーが実行を始めていた。もう一度は実行しない
      // 子スレッド（サブエージェント）からの呼び出しは、この会話の道具として実行しない
      if (child) return failure("child");
      try {
        return (await compatTools?.call(params)) ?? failure("unavailable", { tool: String(params?.tool ?? "") });
      } catch (err) {
        console.warn(`codex: dynamic tool call failed (${err?.name ?? "Error"})`);
        return failure("failed", { error: hide(String(err?.message ?? err)) });
      }
    };
    const onRequest = async (method, params, child = null, { resumed = false } = {}) => {
      if (method === "item/tool/call") return callTool(params, child, resumed);
      // 承認カードにするのは Codex の承認の依頼だけ。知らない要求は中身を残さずに JSON-RPC のエラーで返す
      if (!APPROVAL_TOOLS.has(method) && method !== "item/tool/requestUserInput" && method !== "mcpServer/elicitation/request") {
        console.warn(`codex: unsupported app-server request: ${method}`);
        throw new Error(`Unsupported request: ${method}`);
      }
      if (typeof askPermission !== "function") throw new Error(t("codex.errors.noApprover"));
      const title = child ? subagentLabel(child) : null;

      if (method === "item/tool/requestUserInput") {
        emit({ type: "activity", state: "waiting", label: t("activity.waitingAnswer") });
        const questions = params?.questions ?? [];
        const answer = await askPermission({
          toolName: "requestUserInput",
          input: {},
          sessionId: threadId,
          toolUseID: params?.itemId ?? null,
          title,
          signal: signal?.signal,
          canAlways: false,
          kind: "question",
          questions: toQuestions(questions),
        });
        return toUserInputResponse(questions, answer?.answers);
      }

      if (method === "mcpServer/elicitation/request") {
        // MCP サーバからの問い合わせ。v3 では扱わない（承認カードに出しても答えの形が違う）
        return { action: "decline" };
      }

      emit({ type: "activity", state: "waiting", label: t("activity.waitingApproval") });
      if (!child && params?.itemId) asked.add(String(params.itemId));
      const item = !params?.itemId ? null
        : child ? childItems.get(childKey(child, params.itemId)) : items.get(params.itemId);
      const toolName = APPROVAL_TOOLS.get(method);

      // 承認要求そのものが運ぶ情報は薄い（fileChange は itemId だけ）。
      // item/started で見たものを足して、何を許すのかが読める形にする。
      const input = {
        ...(item ? toolInput(item) : {}),
        ...(params?.command ? { command: params.command } : {}),
        ...(params?.cwd ? { cwd: params.cwd } : {}),
        ...(params?.reason ? { reason: params.reason } : {}),
        ...(params?.permissions ? { permissions: params.permissions } : {}),
      };

      const answer = await askPermission({
        toolName,
        input,
        sessionId: threadId,
        toolUseID: params?.itemId ?? null,
        title: title ?? approvalTitle(toolName, input),
        signal: signal?.signal,
        canAlways: true,
        kind: "tool",
        questions: null,
      });
      return approvalResponse(method, params, answer);
    };

    const onGone = (err) => {
      emit({ type: "turnResult", outcome: "error", error: String(err?.message ?? err) });
      settleTurn?.();
    };

    const handlers = { onNotification, onRequest, onChildNotification, onGone };

    // thread/start の応答が返る前に通知が来ても落とさないよう、先に受け皿を張る。
    // 受け皿は見知らぬ threadId の frame を預かるだけで、渡すのは adopt で id が一致したものだけ
    let threadId = sessionId ?? null;
    // 付け直しは adoptThread が（記録の再生の後に）付ける。先に付けると、続きの frame が再生より前に届く
    let detach = adopt ? () => {} : threadId ? rpc.attach(threadId, handlers) : rpc.claimOrphan(handlers);
    let promptSent = Boolean(adopt);
    // ターン専用の app-server（Pleiad がコンテキストを持つ会話）のターン。付け直しは札の dedicated で分かる
    const dedicated = adopt ? Boolean(adopt.card?.dedicated) : Boolean(contextRuntime);
    // 保持役に載っている app-server のターン（札と印を置く口 control.holder）
    let heldServer = null;
    const bindHeld = (fresh) => {
      if (ephemeral || !control) return;
      // 共有の app-server はアカウントごとの口、ターン専用はこの rpc の口（rpc.heldChannel）を使う
      heldServer = rpc === nativeRpc ? (rpc.heldChannel ?? heldAppServer()) : rpc.heldChannel;
      if (!heldServer) return;
      // 札のバックエンドの欄（server の takeCard が読む）: 付け直す側の記録の再生では戻らない控え
      control.backendCard = () => ({ held: true, dedicated, turnId, steered: [...steered], asked: [...asked], rollout: { path: rolloutPath, from: rolloutFrom } });
      control.holder = { label: card => heldServer.putCard(threadId, card), codexAppServer: heldServer };
      if (fresh) heldServer.markTurn(threadId);
      control.touch?.();
    };

    try {
      if (browserEnv && m.sandbox === 'read-only') {
        browserInstructions = agentT(locale, 'browser.readonlyInstructions');
      }
      const computerInstructions = computerPrompt(computerRuntime, { locale, agent: 'codex', compat: Boolean(compat) });
      const compactLimit = Number.isInteger(autoCompactThreshold) && autoCompactThreshold > 0 ? autoCompactThreshold : null;
      // 既にある互換の会話の再開は、記録された id の名前で行う（API キーを変えると計算した id が変わる。別の接頭辞の版が作った会話もある）
      if (compat && threadId && !adopt) {
        const recorded = await recordedCompatProvider(rpc, threadId);
        if (recorded) {
          compat = compatOf(recorded.id);
          rolloutPath = recorded.path;
        }
      }
      const common = {
        cwd,
        config: {
          // Clear the retired built-in connection on already-loaded threads too.
          'mcp_servers.ply': { command: process.execPath, enabled: false, required: false },
          // 内部呼出しの閉じ方（hooks・検索・画像・目標・記憶・コネクター・利用者の MCP・notify。上の internalConfig）
          ...(internalConfig ?? {}),
          ...(agentRuntime ? { 'mcp_servers.pleiad_agents': { url: agentRuntime.url, http_headers: agentRuntime.headers, enabled: true, required: true, default_tools_approval_mode: 'approve', startup_timeout_sec: 20, tool_timeout_sec: MCP_TOOL_TIMEOUT_SEC } } : {}),
          // エージェントのブラウザー操作（core/browser-bridge.mjs）
          ...(browserRuntime ? { [`mcp_servers.${BROWSER_SERVER}`]: { url: browserRuntime.url, http_headers: browserRuntime.headers, enabled: true, required: false, default_tools_approval_mode: 'approve', startup_timeout_sec: 20, tool_timeout_sec: MCP_TOOL_TIMEOUT_SEC } } : {}),
          // Pleiad の操作の一覧（core/ops/surfaces/control.mjs）。承認は registry.invoke が会話の承認モードで決めるので、ツールごとには聞かない
          ...(controlRuntime ? { [`mcp_servers.${CONTROL_SERVER}`]: { url: controlRuntime.url, http_headers: controlRuntime.headers, enabled: true, required: false, default_tools_approval_mode: 'approve', startup_timeout_sec: 20, tool_timeout_sec: MCP_TOOL_TIMEOUT_SEC } } : {}),
          // Pleiad のシェルのツール。承認は橋が会話の承認モードで決める。run は最長 10 分待つ
          ...(shellRuntime ? { [`mcp_servers.${SHELL_SERVER}`]: { url: shellRuntime.url, http_headers: shellRuntime.headers, enabled: true, required: false, default_tools_approval_mode: 'approve', startup_timeout_sec: 20, tool_timeout_sec: MCP_TOOL_TIMEOUT_SEC } } : {}),
            // The context bridge applies the selected mode to external tool calls.
            ...(contextRuntime ? { 'mcp_servers.pleiad_context': { url: contextRuntime.url, http_headers: contextRuntime.headers, enabled: true, required: true, default_tools_approval_mode: 'approve', startup_timeout_sec: 20, tool_timeout_sec: MCP_TOOL_TIMEOUT_SEC } } : {}),
          // コンピューターの操作（pleiad_computer）と、同梱の computer use を切る上書き。渡さない会話には何も足さない（利用者の ~/.codex に任せる）
          ...codexComputerConfig(computerRuntime),
          ...(compat ? compat.config : {}),
          // 会話のシェルへ渡す環境変数。内蔵ブラウザーの接続と、pleiad CLI をこの会話に束縛する接続情報（PLEIAD_CONTROL_URL・PLEIAD_CONTROL_TOKEN）。
          // app-server は 1 本を全会話で共有するので、プロセスの env ではなくスレッドごとの config で渡す
          ...((browserEnv || controlRuntime || secretsEnv) ? { 'shell_environment_policy.set': {
            // 秘密情報と変数。set は既定の除外（名前に KEY・SECRET・TOKEN を含むもの）の後に入るので、そういう名前でも届く。
            // Pleiad の値（下）が同じ名前に勝つ（使えない名前は登録の時点で断っている）
            ...secretsEnv,
            ...(browserEnv ? {
              AGENT_BROWSER_CONFIG: browserEnv.AGENT_BROWSER_CONFIG,
              AGENT_BROWSER_SESSION: browserEnv.AGENT_BROWSER_SESSION,
              AGENT_BROWSER_SOCKET_DIR: browserEnv.AGENT_BROWSER_SOCKET_DIR,
              AGENT_BROWSER_NAMESPACE: browserEnv.AGENT_BROWSER_NAMESPACE,
              // Chrome の中継の道だけ（core/agent-browser.mjs の chromeRelayBrowser）。agent-browser を自分のタブに縛る
              ...(browserEnv.AGENT_BROWSER_PIN_TAB ? { AGENT_BROWSER_PIN_TAB: browserEnv.AGENT_BROWSER_PIN_TAB } : {}),
              // 暇なデーモンを落とすまでの時間
              ...(browserEnv.AGENT_BROWSER_IDLE_TIMEOUT_MS ? { AGENT_BROWSER_IDLE_TIMEOUT_MS: browserEnv.AGENT_BROWSER_IDLE_TIMEOUT_MS } : {}),
            } : {}),
            ...controlRuntime?.env,
          } } : {}),
          ...(hooks ? { hooks: hooks.config } : {}),
          ...(compactLimit ? { model_auto_compact_token_limit: compactLimit } : {}),
        },
        ...(compat ? { modelProvider: compat.modelProvider } : {}),
        // bot の人格（core/bots/sessions.mjs の botInstructions）はここに入れない。thread/resume は developerInstructions を渡し直しても、
        // 最初のターンの指示が履歴に残っていて効かない（人格を直した会話に届かない。2026-10-03 の実機の確認）ので、毎ターンの turn/start の collaborationMode で渡す
        ...((visualizeInstructions || browserInstructions || contextRuntime?.prompt || agentRuntime?.instructions || computerInstructions || controlRuntime?.instructions || secretsRuntime?.instructions) ? { developerInstructions: [contextRuntime?.prompt, visualizeInstructions, browserInstructions, agentRuntime?.instructions, computerInstructions, controlRuntime?.instructions, secretsRuntime?.instructions].filter(Boolean).join('\n\n') } : {}),
        approvalPolicy: m.approvalPolicy,
        sandbox: m.sandbox,
        ...(model ? { model } : {}),
      };

      if (compat) {
        compatTools = await codexCompatTools(common.config, { signal: signal?.signal, starting: !threadId, rolloutPath, locale, list: !adopt });
        if (!threadId && compatTools.dynamicTools.length) common.dynamicTools = compatTools.dynamicTools;
      }
      let effectiveSandbox, effectiveModel;
      // 接続先の中身が変わったかの印（記録された id の名前とは別。API キー・URL が変われば別の値になる）
      const providerKey = compat ? compat.providerKey : 'default';
      // 指示と pleiad_computer の接続先。どちらかが変わったロード済みのスレッドは外して読み直す（resume は config の変更を黙って無視する）
      const instructionsKey = (common.developerInstructions ?? '') + (computerRuntime ? `\0${computerRuntime.url} ${computerRuntime.headers?.Authorization ?? ''}` : '')
        + (browserRuntime ? `\0${browserRuntime.url} ${browserRuntime.headers?.Authorization ?? ''}` : '')
        + (controlRuntime ? `\0${controlRuntime.url} ${controlRuntime.headers?.Authorization ?? ''}` : '')
        + (shellRuntime ? `\0${shellRuntime.url} ${shellRuntime.headers?.Authorization ?? ''}` : '')
        // 秘密情報と変数が変わったスレッドも読み直す（resume は shell_environment_policy の変更も無視する）。値は指紋にするだけで残さない
        + (secretsEnv ? `\0${JSON.stringify(secretsEnv)}` : '')
        + `\0compact:${compactLimit ?? 'default'}`
        // モデルの一覧（ファイル名が中身のハッシュ）が変わったスレッドも読み直す。同じ会話で長いモデルに替えても効くように
        + (common.config.model_catalog_json ? `\0${common.config.model_catalog_json}` : '');
      // Codex の版が進んで一覧の行の形が合わないと、設定の読み込みで thread/start・thread/resume が落ちる。
      // 会話を始められなくしないように、一覧なし（長さは Codex の上限まで）でやり直す
      let catalogRejected = false;
      const sendThread = async (params, send) => {
        const { model_catalog_json: catalog, ...config } = params.config;
        if (!catalog) return send(params);
        if (!catalogRejected) {
          try { return await send(params); }
          catch (err) {
            if (!/failed to parse model_catalog_json/.test(String(err?.message ?? err))) throw err;
            catalogRejected = true;
            console.error(`  codex: モデルの一覧を読めない版。一覧なしで続ける: ${hide(err.message).slice(0, 300)}`);   // i18n-ignore: サーバーのログ
          }
        }
        return send({ ...params, config: { ...config, model_context_window: compat.contextTokens } });
      };
      const resume = params => requestWithoutTurns(rpc, "thread/resume", params);
      if (adopt) {
        // 付け直し: 印より前に生まれて走っている子の親子を引き直し、印から ack までの記録を再生して状態を作る（通知は全部 replay）。
        // 答えが残っている承認の依頼（保持役の控えの鍵）は、再生で onRequest が出し直す（承認の id はツールの id から決まる同じ値）。続きは預かっていた frame から
        const mark = adopt.source.state.marks?.[ADOPT_TURN_MARK];
        const acked = Math.max(mark - 1, adopt.source.state.acked ?? 0);
        await relearnChildren(rpc, threadId);
        const lines = acked >= mark ? await adopt.source.replay(mark, acked) : [];
        watchThread(threadId, hostSessionId ?? threadId);
        replaying = true;
        try { detach = rpc.adoptThread(threadId, handlers, { lines, pendingKeys: adopt.source.pendingKeys }); }
        finally { replaying = false; }
        bindHeld(false);
        if (adopt.source.state.truncated && turnId && !completing) {
          // 受け口を先に付ける。入れ替え中に終わりの通知まで落ちた場合だけ、同じターンの終了時刻で補う。
          // 照会の失敗・履歴に無いこと・別のターンの終了は、停止の根拠にしない。
          const page = await rpc.request('thread/turns/list', {
            threadId, sortDirection: 'desc', limit: 1, itemsView: 'notLoaded',
          }, 5000).catch(() => null);
          const last = page?.data?.[0];
          if (last?.id === turnId && Number.isFinite(last.completedAt) && ['completed', 'failed', 'interrupted'].includes(last.status)) {
            onNotification('turn/completed', { threadId, turn: last });
          }
        }
      } else if (threadId) {
        // 接続先が変わった（互換 ↔ 公式、別の互換、キーや URL の変更）ロード済みのスレッドは、いったん外してから読み直す。
        // 外さずに resume すると前の接続先のまま走る（スパイクで確認）
        const known = rpc === nativeRpc ? loadedProvider.get(threadId) : undefined;
        const instructionsChanged = rpc === nativeRpc && loadedInstructions.has(threadId) && loadedInstructions.get(threadId) !== fingerprint(instructionsKey);
        // app-server はロード済み thread への resume で config を無視する。Pleiad の再起動後は
        // 前回の compact limit を覚えていないため、Codex の自動圧縮設定を渡す会話は一度外して読み直す。
        const compactUntracked = rpc === nativeRpc && compactLimit != null && !loadedInstructions.has(threadId);
        // hooks は追跡していないロード済みのスレッド（圧縮・分岐でロードされたもの）も外す（unloadForHooks と同じ判断）
        const hooksChanged = rpc === nativeRpc && (loadedHooks.has(threadId) ? loadedHooks.get(threadId) !== hooksKey : hooksKey !== '');
        if ((known !== undefined && (known !== providerKey || instructionsChanged)) || hooksChanged || compactUntracked) {
          const out = await rpc.request('thread/unsubscribe', { threadId }).catch(e => ({ error: e }));
          const unloaded = !out?.error && ['unsubscribed', 'notLoaded', 'notSubscribed'].includes(out?.status);
          // 接続先が変わったのに外せなかったら、この後の resume は接続先の変更を黙って無視する。前の接続先へ送らないよう、ここで止める。
          // 指示だけが変わったときは止めない（前の指示のまま続け、次のターンでもう一度外す）
          if (!unloaded && known !== undefined && known !== providerKey) {
            throw new Error(t("codex.errors.unsubscribeFailed", { reason: out?.error?.message ?? out?.status ?? t("codex.errors.noResponse") }));
          }
          // hooks の渡し方が変わったのに外せなかったら、この後の resume は hooks の config を黙って無視する。ターンを始めない
          if (!unloaded && hooksChanged) {
            throw new Error(t("codex.errors.hooksUnsubscribeFailed", { reason: out?.error?.message ?? out?.status ?? t("codex.errors.noResponse") }));
          }
          if (unloaded) forgetLoaded(threadId);
        }
        // 互換から公式へ戻すときは公式の provider を明示する（スレッドに記録された互換の provider を使わせない）
        const back = !compat && known !== undefined && known !== 'default' ? { modelProvider: await defaultProvider(rpc, cwd) } : {};
        let resumed;
        try { resumed = await sendThread({ threadId, ...common, ...back }, resume); }
        catch (err) {
          // 記録を読めなかった（thread/read が使えない版など）会話が「記録された id と違う」と断られたら、エラー文の記録された id で 1 回だけやり直す
          const recorded = compat && recordedProviderOfError(err);
          if (!recorded || recorded === compat.modelProvider) throw err;
          const retry = compatOf(recorded);
          const { [`model_providers.${compat.modelProvider}`]: _drop, ...config } = common.config;
          resumed = await sendThread({ threadId, ...common, config: { ...config, ...retry.config }, modelProvider: retry.modelProvider }, resume);
          compat = retry;
        }
        // 実際に効いた接続先を確かめる。違えばターンを始めない（互換の会話が公式へ、公式へ戻した会話が互換の先へ送られるのを防ぐ）
        const expected = compat ? compat.modelProvider : back.modelProvider;
        if (expected && typeof resumed?.modelProvider === 'string' && resumed.modelProvider !== expected) {
          // 実際にロードされている接続先を覚えておく（次の送信でもう一度外してから読み直す）
          if (rpc === nativeRpc) { loadedProvider.set(threadId, isCodexCompatProviderId(resumed.modelProvider) ? resumed.modelProvider : 'default'); heldAppServer()?.touchLabel(); }
          throw new Error(t("codex.errors.stillOldEndpoint"));
        }
        if (compat && rpc === nativeRpc) recordedProvider.set(threadId, { id: compat.modelProvider, path: rolloutPathOf(resumed) ?? rolloutPath });
        effectiveSandbox = resumed?.sandbox;
        effectiveModel = resumed?.model;
        if (!ephemeral) rolloutPath = rolloutPathOf(resumed);
        if (rpc === nativeRpc && !ephemeral) markLoaded(threadId, providerKey, fingerprint(instructionsKey), hooksKey);
      } else {
        const started = await sendThread({ ...common, ...(ephemeral ? { ephemeral: true } : {}) }, params => rpc.request("thread/start", params));
        effectiveSandbox = started?.sandbox;
        effectiveModel = started?.model;
        if (!ephemeral) rolloutPath = rolloutPathOf(started);
        threadId = started?.thread?.id ?? null;
        if (!threadId) throw new Error(t("codex.errors.noThreadId", { method: "thread/start" }));
        if (rpc === nativeRpc && !ephemeral) markLoaded(threadId, providerKey, fingerprint(instructionsKey), hooksKey);
        // 受け皿を取り下げる前に attach する。逆にすると、預かっていた自分の通知が捨てられる
        detach = rpc.adopt(threadId, handlers);
        // **これを出さないと web が id を受け取れない**（P1 §5.1）。turn/start より前に出す。
        // `first: true` は「id が確定した最初の1本」の印で、web の isMine はこれだけを見て
        // 新規 id を採用する。再開ターンでは session を出さない（出すと別タブを奪う）。
        // sessionId が null の session は絶対に出さない（sidecar に "null" 行が生える）。
        emit({
          type: "session", sessionId: threadId, first: true,
          ...(started.model ? { model: started.model } : {}),
        });
      }

      // ターンの外でも生き続ける端末を見張る（issue #6）。
      // ターン専用の app-server はターンの終わりに落とす（端末も道連れ）。
      // ephemeral（タイトル生成）はそもそも会話ではないので数えない
      if (!dedicated && !ephemeral) watchThread(threadId, hostSessionId ?? threadId);
      if (computerRuntime && !adopt) checkBundledComputerUse(rpc, threadId);

      if (control) control.handle = { threadId, get turnId() { return turnId; } };

      // 中断は turn/interrupt。turnId が決まる前に来たら、決まってから投げる
      const interrupt = () => {
        if (!turnId) return;
        rpc.request("turn/interrupt", { threadId, turnId }).catch(() => {});
      };
      if (signal?.signal?.aborted) interrupt();
      else signal?.signal?.addEventListener?.("abort", interrupt, { once: true });

      if (!adopt) {
      // Loaded threads retain overrides. Resolve the native default explicitly on reset.
      let effectiveEffort = effort;
      // モデルも毎ターン turn/start で渡す。ロード済みのスレッドは thread/resume の model を無視するので、
      // 作業の途中で選び直したモデルが次のターンに効かなかった（v3 の不具合）。
      // 既定（''）に戻したときは、ロード済みのスレッドに前の指定が残るので、公式の既定（config の model）を明示する
      let turnModel = model || null;
      // 互換の接続先の既定の段は分からない（公式の model/list・config の段を持ち込まない）。'' なら段を送らない
      if ((effort === '' || !model) && !compat) {
        // 段を決めるのに要るときは、読めなければ今までどおり失敗にする。モデルの既定だけなら、読めなければ送らない（スレッドの指定のまま）
        const read = rpc.request('config/read', { cwd, includeLayers: false });
        const { config } = effort === '' ? await read : await read.catch(() => ({ config: null }));
        if (!model && typeof config?.model === 'string' && config.model) turnModel = config.model;
        if (effort === '') {
          const models = await backend.models();
          const selected = models[model || config?.model] ?? models[''];
          effectiveEffort = config?.model_reasoning_effort ?? selected?.defaultEffort;
        }
      }
      emit({ type: "activity", state: "thinking" });
      rolloutFrom = await rolloutSize(rolloutPath);
      // 印はターンの始まり（turn/start の書き込みより前）。札はここから置く（落ちたとき・手を離すとき、新しいサーバーが付け直す）
      bindHeld(true);
      // ここから先の失敗は、プロンプトが渡ったかどうか分からない（応答だけ失われた場合がある）
      promptSent = true;
      const res = await rpc.request("turn/start", {
        threadId,
        cwd,
        // ロード済み thread の resume だけに設定更新を任せない。
        // 毎ターン指定し、auto/full への変更も ask への復帰も確実に適用する。
        approvalPolicy: m.approvalPolicy,
        sandboxPolicy: sandboxForTurn(m, effectiveSandbox, botFolders ? botFolders.writableRoots ?? [] : null),
        ...(turnModel ? { model: turnModel } : {}),
        ...(effectiveEffort ? { effort: effectiveEffort } : {}),
        // bot の人格。毎ターン同じ文を渡す（Codex は前のターンと同じなら履歴に足さないので、キャッシュは保たれ、直したターンだけ新しい文が入る）。
        // collaborationMode は model が必須で、model・effort は上と同じ値を渡す
        ...(botInstructions && (model || effectiveModel) ? { collaborationMode: { mode: 'default', settings: { model: model || effectiveModel, reasoning_effort: effectiveEffort || null, developer_instructions: botInstructions } } } : {}),
        // 中断の後に Pleiad が添える文（core/interrupt-stops.mjs）は、人の発言とは別の入力にして前に置く（本文は書き換えない）
        input: [...notes, String(prompt ?? "")].map(text => ({ type: "text", text })),
      });
      turnId ??= res?.turn?.id ?? null;
      onPromptDelivered?.();
      }
      // 「渡った」合図（userMessage.delivered）を後から出せる。server は渡るまでを pending として画面に出す
      if (control) control.steerConfirms = true;
      // 開始からの記録を復元できなかったターンへの追加指示は、終了後の次のターンに回す。
      if (control && !adopt?.source.state.truncated) control.steer = async (item) => {
        if (!turnId || signal?.signal?.aborted) return false;
        const messageId = item?.id ?? null;
        if (messageId) steered.add(messageId);
        try {
          await rpc.request("turn/steer", {
            threadId, expectedTurnId: turnId,
            // 預けた id は userMessage アイテムの clientId として返ってくる。どれが入ったかの照合に使う
            ...(messageId ? { clientUserMessageId: String(messageId) } : {}),
            input: [{ type: "text", text: String(item?.args?.prompt ?? "") }],
          }, 15000);
        } catch (e) {
          if (messageId) steered.delete(messageId);
          // Explicit protocol rejection means no input was accepted. Transport
          // failures are ambiguous and must not be automatically re-delivered.
          if ([-32600, -32601, -32602].includes(e.code)) return false;
          throw e;
        }
        control?.persistSteer?.();
        return true;
      };
      control?.onReady?.();
      // turn/start の応答が返る前に abort されていた分をここで拾う
      if (signal?.signal?.aborted) interrupt();

      await finished;
    } catch (err) {
      // 中断は「失敗」ではない。throw すると server が reply を二重に送る（P1 §5.1）
      if (signal?.signal?.aborted) {
        emit({ type: "turnResult", outcome: "aborted" });
        return { sessionId: threadId };
      }
      // 付け直せなかった（記録が読めない・子が居ない）ときは投げる。server が restart の中断で締める
      if (adopt) throw err;
      if (canRetryModel(err)) retryModelError = err;
      if (!retryModelError) emit({ type: "turnResult", outcome: "error", error: hide(String(err?.message ?? err)) });
      if (!retryModelError) {
        const thrown = endpoint?.key && String(err?.message ?? '').includes(endpoint.key) ? new Error(hide(err.message)) : err;
        throw promptSent ? thrown : undelivered(thrown);
      }
    } finally {
      detach();
      // turn/completed が来ない終わり方（error 通知・中断）でも、走ったままの端末を裏へ回す
      if (!dedicated && !ephemeral) endTurn(threadId);
      if (ephemeral && threadId) await rpc.request("thread/unsubscribe", { threadId }).catch(() => {});
      // 保持役の札と印を外す
      if (heldServer) heldServer.endTurn(threadId);
      if (adopt) adopt.source.dispose();
      if (control) { control.handle = null; control.steer = null; control.steerConfirms = false; control.holder = null; control.backendCard = null; }
      // ターン用の app-server は終わるまで待ってから返す。返った直後に共有の app-server が同じ履歴の DB を読むので
      // （委譲の結果・画面の履歴）、止めたプロセスが DB を開いたままだとぶつかる（core/history-retry.mjs）
      if (rpc !== nativeRpc) await rpc.stop();
    }

    if (retryModelError) {
      // 切り替えは server の保留の流れ（走っている会話が無いときだけ app-server を止める）に頼む。ここでは止めない。
      // 済んだときだけ、同じスレッドの続きとして 1 回だけやり直す（新しいスレッドを作り直さない）
      let switched = false;
      if (turnArgs.switchExecutable && !adopt) {
        const state = await backend.cliSelection.updateCheck({ log: () => {} }).catch(() => null);
        if (state?.updateAvailable) {
          emit({ type: 'activity', state: 'thinking', label: t('codex.errors.modelRetry') });
          switched = await turnArgs.switchExecutable().catch(() => false) === true;
        }
      }
      if (switched) return backend.runTurn({ ...turnArgs, sessionId: threadId ?? sessionId, codexModelRetried: true }, adopt);
      const message = hide(String(retryModelError?.message ?? retryModelError));
      emit({ type: 'turnResult', outcome: 'error', error: `${message}${NL}${t('codex.errors.modelUnsupported', { version: rpc.executableInfo?.()?.version ?? '' })}`, kind: 'model' });
    }
    return { sessionId: threadId };
  },

  /**
   * 付け直し（無停止の更新 段階 3。codex-held.mjs）: 保持役の子の app-server（共有の 1 本）が持つ、このスレッドの走っているターンを引き取る。
   * card は runTurn が札に置いた分（control.backendCard の { held, turnId, steered, asked, rollout }）、source は core/backends/codex-held.mjs の付け直す元
   * （札のターン 1 つ分。記録の再生・控えの鍵）。sessionId はネイティブの threadId（会話の層 core/conversations.mjs が訳す）。
   * turn/start も thread/resume も送らない（app-server は走ったまま、initialize も済んでいる）
   */
  async adoptTurn(args) {
    if (!args.card?.held || !args.source?.held) throw new Error('codex: the turn was not on the holder');
    return backend.runTurn(args, { source: args.source, card: args.card });
  },

  /**
   * 入力欄の `!`。app-server の thread/shellCommand { threadId, command, timeoutMs }（応答は {}。
   * codex-cli 0.156.1 の generate-json-schema で確認。サンドボックスの外・全権限で走る）。
   * 結果は commandExecution（source: userShell）の item/started → item/commandExecution/outputDelta → item/completed で流れる。
   * スレッドがこの app-server に読み込まれていなければ読み込み、終わったら外す（次のターンが自分の設定で読み込めるように）。
   * 止めるのは turn/interrupt（item の turnId）。止まった合図が 5 秒来なければ待つのをやめる
   */
  async shell({ sessionId: threadId, command, timeoutMs, signal, onOutput = () => {} }) {
    if (!validId(threadId)) throw new Error(t("codex.errors.shellNotStarted"));
    const loadedHere = !loadedProvider.has(threadId) && !nativeRpc.threads.has(threadId);
    let itemId = null, turnId = null, finished = null, output = "", stopped = false, settle;
    const done = new Promise((resolve) => { settle = resolve; });
    // 終わった item を受け取っていれば、どの終わり方でもそれを返す（見張りや停止で捨てない）
    const end = (rest) => settle(finished ? { item: finished } : rest);
    const off = nativeRpc.onNotify((method, params) => {
      if (params?.threadId !== threadId) return;
      const item = params?.item;
      if (method === "item/started" && isUserShell(item) && !itemId) {
        itemId = item.id; turnId = params.turnId ?? null; userShellItems.add(itemId);
        if (signal?.aborted) stop();
      } else if (method === "item/commandExecution/outputDelta" && itemId && params.itemId === itemId) {
        const delta = String(params.delta ?? "");
        output += delta;
        onOutput("stdout", delta);
      } else if (method === "item/completed" && isUserShell(item) && (!itemId || item.id === itemId)) {
        // 包んだターンが閉じてから終える。閉じる前に次の turn/start が来ると、Codex はその発言を `!` のターンに入れて返答しない。
        // ターンの終わりは turn/completed で分かる（item/completed の後に来る。本物の codex-cli 0.169.0 で通常・中断とも確認）ので、時間では待たない
        finished = item;
        if (!turnId) settle({ item });
      } else if (method === "turn/completed" && turnId && params?.turn?.id === turnId) {
        end({});
      }
    });
    // app-server が落ちたら turn/completed は来ないので、その場で終える
    const offDown = nativeRpc.onDown(() => end({}));
    const stop = () => {
      stopped = true;
      if (turnId) nativeRpc.request("turn/interrupt", { threadId, turnId }).catch(() => {});
      setTimeout(() => end({}), 5000).unref?.();
    };
    signal?.addEventListener?.("abort", stop, { once: true });
    // 上限は codex にも渡す。合図が来ないときの保険に、少し長く待ってからやめる
    const guard = setTimeout(() => end({ timedOut: true }), timeoutMs + 30_000);
    const started = Date.now();
    try {
      if (loadedHere) await requestWithoutTurns(nativeRpc, "thread/resume", { threadId });
      await nativeRpc.request("thread/shellCommand", { threadId, command, timeoutMs });
      const { item, timedOut } = await done;
      // 止めた分は exitCode -1 と "command aborted by user" で閉じる。終了コードにせず「止めました」とそれまでの出力にする
      const aborted = userShellAborted(item) || (stopped && item?.exitCode === -1);
      const text = item?.aggregatedOutput != null && !aborted ? String(item.aggregatedOutput) : output;
      return { exitCode: Number.isInteger(item?.exitCode) && !aborted ? item.exitCode : null, output: text,
        durationMs: Number.isFinite(item?.durationMs) && !aborted ? item.durationMs : Date.now() - started,
        stopped: aborted || (stopped && !Number.isInteger(item?.exitCode)), timedOut: Boolean(timedOut) };
    } finally {
      clearTimeout(guard);
      off();
      offDown();
      if (itemId) userShellItems.delete(itemId);
      signal?.removeEventListener?.("abort", stop);
      if (loadedHere && !nativeRpc.threads.has(threadId)) await nativeRpc.request("thread/unsubscribe", { threadId }).catch(() => {});
    }
  },

  // locale は会話の言語。タイトルもその言語で作らせる
  /**
   * 履歴に残さない 1 回きりの内部呼出し（Issue #180。core/internal-call.mjs → host.internalCall）。
   * 軽いモデルの使い捨てスレッド（ephemeral。会話の一覧に残らない）で 1 回だけ回す。
   * 返りは { text, usage, nativeId }。usage は turn の usage 出来事（thread/tokenUsage/updated）の最後の値。
   * 止められた（signal）ときは null、失敗は投げる（取れた分の使用量は error.usage に載せる）。
   * 会話の fork（thread/fork）では作らない: fork は新しいスレッドの id で、会話の部分がキャッシュに乗らない（2026-10-15 実測）
   */
  async internalTurn({ prompt, model, effort, signal, locale, cwd, endpoint }) {
    const ac = new AbortController();
    const stop = () => ac.abort();
    if (signal?.aborted) return null;
    signal?.addEventListener('abort', stop, { once: true });
    // 呼び出し側の作業場所を使う（learner はホーム、題・候補は呼び出し側の指定）。MCP を読む cwd と実行の cwd を一致させる。
    // locale は codex の内部呼出しでは使わない（題の指示はサーバーが作る）
    const workdir = cwd || os.tmpdir();
    let text = "", error = null, usage = null, nativeId = null, limit = null;
    try {
      // モデル・段の指定が無ければ Codex の既定のモデルを low で使う。
      // 互換の接続先はその接続先の既定のモデルで段を送らずに作る（公式の model/list は互換の先のモデルを知らない）
      const base = endpoint ? { model: endpoint.roles?.main || undefined, effort: '' } : titleModel(await backend.models(workdir));
      const pick = { model: model || base.model, effort: effort ?? base.effort };
      await backend.runTurn({
        prompt, cwd: workdir, internal: true, mode: "readonly", model: pick.model, effort: pick.effort, ephemeral: true, signal: ac, endpoint,
        askPermission: async () => ({ allow: false }),
        emit: (ev) => {
          if (ev.type === "text.delta") text += ev.text;
          if (ev.type === "session") nativeId = ev.sessionId ?? nativeId;
          if (ev.type === "usage") usage = { inputTokens: ev.inputTokens ?? null, outputTokens: ev.outputTokens ?? null, cachedTokens: ev.cachedTokens ?? null };
          if (ev.type === "turnResult" && ev.outcome !== "ok") error = ev.error || ev.outcome;
          // 上限の見分けはふだんのターンのもの（failureResult。codexLimitError と account/rateLimits/read の解除時刻）をそのまま使う
          if (ev.type === "turnResult" && ev.outcome === "limited") limit = { resetsAt: ev.resetsAt ?? null, window: ev.window ?? null };
        },
      });
    } finally { signal?.removeEventListener('abort', stop); }
    // 止められても、取れた分の使用量は捨てない（internal-call が aborted の行に載せる）
    if (ac.signal.aborted) return { text, usage, nativeId, aborted: true };
    if (error) {
      const e = limit ? limitError(String(error), limit) : new Error(String(error));   // 上限なら共通の印つき（心拍が次の候補へ進む）
      e.usage = usage; e.nativeId = nativeId; throw e;
    }
    return { text, usage, nativeId };
  },

  summaryDefaults: models => titleModel(models),
  /** 題を作る指示（server が internalCall へ渡す。エージェントごとの文をサーバーに分岐させない） */
  titlePrompt(locale) { return agentT(locale, 'title.codex'); },

  async suggestTitle({ transcript, endpoint = null, locale }) {
    // 互換の接続先の会話は、その接続先の既定のモデルで段を送らずに作る（公式の model/list は互換の先のモデルを知らない）
    const signal = new AbortController();
    const timer = setTimeout(() => signal.abort(), 90_000);
    try {
      const out = await backend.internalTurn({ prompt: agentT(locale, 'title.codex') + NL + NL + transcript, endpoint, signal: signal.signal, locale });
      return out?.aborted ? "" : (out?.text ?? "");
    } finally { clearTimeout(timer); }
  },

  /**
   * 次の発言の候補（core/prompt-suggestions.mjs）。prompt は指示と要約。返すのは生の返り（読むのは server 側）。
   * 内部呼出しと同じ ephemeral の使い捨てのスレッドで 1 回だけ回す
   */
  async suggestNext({ prompt, endpoint = null, signal }) {
    const out = await backend.internalTurn({ prompt, endpoint, signal });
    return out?.aborted ? null : (out?.text ?? null);
  },

  // ---- セッション管理 -----------------------------------------------------

  nativeListReliable: true,
  // Pleiad の外で作った会話を、一覧の読み込みの範囲を広げて読み足せる（core/session-list.mjs）
  listsExternal: true,
  async listSessions({ limit = 100, strict = false } = {}) {
    const threads = strict
      ? await threadListMemo.get(limit, (until) => listCodexThreads({ limit, strict, until }))
      : await listCodexThreads({ limit, strict });
    const rows = threads.map(toRow);
    // 作成元（外で作った・人が打たずに走った会話にだけ origin を付ける。Pleiad が作った会話は付けない）。読めなければ付けずに返す
    if (strict && threads.length) {
      const origins = await codexOrigins.lookup(threads).catch(() => new Map());
      threads.forEach((thread, index) => {
        const origin = origins.get(thread.id);
        if (rows[index] && origin && origin.by !== 'pleiad') rows[index].origin = origin;
      });
    }
    return rows.filter(Boolean);
  },

  async getSession(sessionId) {
    if (!sessionId) return null;
    try {
      const res = await rpc.request("thread/read", { threadId: sessionId });
      return toRow(res?.thread);
    } catch {
      return null;
    }
  },

  // 履歴はページに分けて読み、画像の base64 を運ばない。1 回の応答は 30 秒で打ち切る（codex-history.mjs）
  async getMessages(sessionId, options) {
    if (!sessionId) return [];
    const thread = await queuedRead(sessionId, () => readThread(rpc, sessionId));
    if (!thread) throw new Error(t("codex.errors.historyUnreadable"));
    pruneCache(recentReads, RECENT_READ_MS);
    recentReads.set(sessionId, { at: Date.now(), thread });
    return threadToMessages(thread, options);
  },

  /**
   * 末尾だけを読む（core/conversations.mjs が、記録に写してある返答の item id を anchors に渡す。codex-history.mjs の readThreadTail）。
   * 発言の行と圧縮の境目を 1 回の読みで返す。from は当たった返答（{ id, text, at, turn }。記録の行と同じかは呼び出し側が確かめる）。
   * from が null なら全体を読んだ（当たらなかった・legacy・ページ読みを知らない版）。
   * replies は読んだ返答（from を含む）の [item id, ターンの id]。呼び出し側が次の起点のターンを覚えるのに使う
   */
  async readTail(sessionId, { anchors = [], fullResults = false } = {}) {
    if (!sessionId) return { messages: [], compactions: [], from: null, replies: [] };
    const thread = await queuedRead(sessionId, () => readThreadTail(rpc, sessionId, { anchors: new Set(anchors) }));
    if (!thread) throw new Error(t("codex.errors.historyUnreadable"));
    const turn = thread.from?.turn;
    const from = thread.from ? { id: thread.from.item.id, text: String(thread.from.item.text ?? ""), at: toIso(turn?.startedAt ?? turn?.completedAt), turn: turn?.id ?? null } : null;
    const replies = from ? [[from.id, from.turn]] : [];
    for (const each of thread.turns ?? []) for (const item of each.items ?? []) if (item?.type === "agentMessage") replies.push([item.id, each.id ?? null]);
    return { ...historyWithCompactions(thread, { fullResults }, from?.id ?? null), from, replies };
  },

  async getCompactions(sessionId) {
    const hit = recentReads.get(sessionId);
    recentReads.delete(sessionId);
    const thread = hit && Date.now() - hit.at < RECENT_READ_MS ? hit.thread : await readThread(nativeRpc, sessionId);
    return codexCompactionsFromHistory(thread);
  },

  async setTitle(sessionId, title) {
    await rpc.request("thread/name/set", { threadId: sessionId, name: String(title ?? "") });
  },

  /**
   * 同じ会話の中で、ある発言（ユーザーの発言の item id）の手前まで巻き戻す（conversations.mjs の rewind）。
   * 切れるのはターン単位なので、その発言がターンの先頭にあるときだけ（ターンの途中に差し込んだ送信は、前半も道連れになるので断る）。
   * まず thread/revert（paginated のスレッドだけ。codex-cli 0.156.1。履歴を置き換え、thread id は変わらない）。
   * 断られたら（以前に作った legacy のスレッド）thread/fork { beforeTurnId } で別スレッドに差し替える（thread id が変わるので返す）。
   * どちらもだめなら投げる（呼び出し側がホスト管理に落とす）。返り値 { sessionId, via: "revert" | "fork" }
   */
  async rewind(threadId, { beforeMessageId } = {}) {
    if (!validId(threadId)) throw new Error(t("codex.errors.noThreadId", { method: "thread/revert" }));
    const read = await readThread(nativeRpc, threadId);
    // item id を使い回すネイティブでは、最初に当たったターンで切ると残すべき履歴まで消える。当たるのが 1 つのターンだけのときだけ進む
    const hits = (read?.turns ?? []).filter(x => (x.items ?? []).some(item => item?.type === "userMessage" && item.id === beforeMessageId));
    const turn = hits.length === 1 ? hits[0] : null;
    if (!turn?.id) throw new Error(t("codex.errors.rewindTurnNotFound"));
    if (turn.items[0]?.id !== beforeMessageId) throw new Error(t("codex.errors.rewindMidTurn"));
    // この app-server に読み込まれていなければ読み込み、終わったら外す（次のターンが自分の設定で読み込めるように。shell と同じ）
    const loadedHere = !loadedProvider.has(threadId) && !nativeRpc.threads.has(threadId);
    try {
      if (loadedHere) await requestWithoutTurns(nativeRpc, "thread/resume", { threadId });
      try {
        await nativeRpc.request("thread/revert", { threadId, beforeTurnId: turn.id }, 30_000);
        return { sessionId: threadId, via: "revert" };
      } catch (error) {
        // 履歴の置き換えを断られた。legacy のスレッドは別スレッドへ切り出す
        console.error("  codex: thread/revert を断られたので thread/fork で切り出す:", String(error?.message ?? error).slice(0, 200));
      }
      const forked = await requestWithoutTurns(nativeRpc, "thread/fork", { threadId, beforeTurnId: turn.id }, 30_000);
      const child = forked?.thread?.id;
      if (!child) throw new Error(t("codex.errors.noThreadId", { method: "thread/fork" }));
      // 切り出した子はロードされている。次のターンが自分の設定で読み込めるように外す
      await nativeRpc.request("thread/unsubscribe", { threadId: child }).catch(() => {});
      return { sessionId: child, via: "fork" };
    } finally {
      if (loadedHere) await nativeRpc.request("thread/unsubscribe", { threadId }).catch(() => {});
    }
  },

  async fork(sessionId, { upToMessageId } = {}) {
    // upToMessageId は使えない。codex の分岐点は turn 単位（lastTurnId）で、
    // web が渡すのはメッセージ id なので、そのまま渡すと別のところで切れる。
    // 黙って末尾から分けると「途中から分けた」つもりの枝に後ろの発言が残るので断る
    if (upToMessageId) throw new Error(t("codex.errors.forkMidway"));
    const res = await requestWithoutTurns(rpc, "thread/fork", { threadId: sessionId });
    const child = res?.thread?.id;
    if (!child) throw new Error(t("codex.errors.noThreadId", { method: "thread/fork" }));
    return { sessionId: child };
  },

  // ---- 認証 ---------------------------------------------------------------

  auth: {
    async status() {
      const res = await rpc.request("account/read", {}, 30_000).catch((err) => {
        throw new Error(t("codex.errors.authReadFailed", { message: String(err?.message ?? err) }));
      });
      const a = res?.account ?? null;
      if (!a) return { loggedIn: false, account: null, detail: t("codex.auth.notLoggedIn") };
      const account = a.type === "chatgpt" ? (a.email || "ChatGPT") : a.type;
      const detail = a.type === "chatgpt" ? `ChatGPT / ${a.planType ?? "?"}` : a.type;
      return { loggedIn: true, account, detail };
    },

    /**
     * ChatGPT のログイン。authUrl を出したうえで、完了通知が来るまで待つ。
     * `account/login/completed` は **threadId を持たない**ので、
     * スレッドへの振り分けではなく rpc.onNotify（全通知の聞き手）で拾う。
     */
    async login({ emit, signal, openExternal }) {
      const abortSignal = signal?.signal ?? signal;
      if (abortSignal?.aborted) throw new Error(t('accounts.backend.loginCancelled', { agent: 'Codex' }));
      // Subscribe before starting: completion can precede the request response.
      const early = [];
      let loginId, accept, timer, offDown, stopped = null;
      // やめた（cancel）・時間切れは、それと分かる code で返す（画面はやめたものを失敗として出さない）
      const failure = () => stopped === 'cancel' ? loginCancelledError('Codex')
        : stopped === 'timeout' ? loginTimeoutError(t('codex.auth.loginFailed')) : new Error(t('codex.auth.loginFailed'));
      const completed = new Promise((resolve, reject) => { accept = p => p.success ? resolve() : reject(failure()); });
      completed.catch(() => {});
      const off = rpc.onNotify((method, params) => {
        if (method !== 'account/login/completed') return;
        if (loginId === undefined) { early.push(params); return; }
        if (!loginId || params?.loginId === loginId) accept(params);
      });
      const abort = () => accept({ success: false });
      const cancel = () => { stopped ??= 'cancel'; abort(); };
      loginCancels.add(cancel);
      abortSignal?.addEventListener('abort', abort, { once: true });
      offDown = rpc.onDown(abort);
      timer = setTimeout(() => { stopped ??= 'timeout'; abort(); }, 11 * 60_000); timer.unref?.();
      try {
        const res = await rpc.request('account/login/start', { type: 'chatgpt' }, 60_000);
        loginId = res?.loginId ?? null;
        const url = res?.authUrl ?? res?.verificationUrl ?? null;
        for (const p of early) if (!loginId || p?.loginId === loginId) accept(p);
        // 始める応答を待つ間にやめた。app-server の待ち受け（1455 番）は下の account/login/cancel で閉じる
        if (stopped === 'cancel') throw failure();
        if (url) {
          emit?.({ type: 'auth', phase: 'url', url, message: t('codex.auth.openBrowser') });
          if (openExternal) await openExternal(url);
          await completed;
        }
        forgetModels();
        emit?.({ type: 'auth', phase: 'done', message: t('codex.auth.loggedIn') });
      } catch (error) {
        // app-server がログインの戻り先（localhost:1455）の待ち受けを閉じる
        if (loginId) await rpc.request('account/login/cancel', { loginId }, 5000).catch(() => {});
        throw error;
      } finally {
        clearTimeout(timer); off(); offDown?.(); abortSignal?.removeEventListener('abort', abort);
        loginCancels.delete(cancel);
      }
    },

    /** 待っているログインをやめる。login は CANCELLED で返り、app-server に account/login/cancel を送る */
    async cancel() {
      if (!loginCancels.size) return { cancelled: false };
      for (const cancel of [...loginCancels]) cancel();
      return { cancelled: true };
    },

    async logout() {
      try { await rpc.request("account/logout", {}); }
      finally { forgetModels(); }
    },
  },
};

const hasBackground = () => [...trackers.values()].some(w => w.tracker.size > 0);
const dispose = async () => {
  host = null;
  reconcilable = false;
  clearInterval(reconcileTimer); reconcileTimer = null;
  trackers.clear();
  await rpc.stop();
};
// preferFreshModels: 世代を進めてから立てる。古い共有 app-server へ送っておいた引きの結果は、覚えもせず印も戻さない
return { backend, rpc, dispose, hasBackground, forgetModels, preferFreshModels: () => { forgetModels(); modelNeedsFresh = true; }, sandboxForTurn, userShellCommand, titleModel, approvalTitle, probeHookHashes, codexHooksConfig, codexHookRun, threadToMessages, codexCompactionsFromHistory, codexContextWindow, codexCompactionEvent, MODES, TOOL_HINTS };
}

const initial = createCodexBackend();
export const { forgetModels, sandboxForTurn, userShellCommand, titleModel, approvalTitle, probeHookHashes, codexHooksConfig, codexHookRun, threadToMessages, codexCompactionsFromHistory, codexContextWindow, codexCompactionEvent, MODES, TOOL_HINTS } = initial;
const accountBackends = new Map();
const readyBackends = new Map();
const activeAccounts = new Map();
const removingAccounts = new Set();
const removedAccounts = new Set();
let attachedHost = null;

async function usingAccount(account, fn) {
  const key = codexAccountKey(account);
  if (removingAccounts.has(key) || removedAccounts.has(key)) throw new Error(t('accounts.backend.removedOrRemoving', { agent: 'Codex' }));
  activeAccounts.set(key, (activeAccounts.get(key) ?? 0) + 1);
  try { return await fn(); }
  finally { const count = activeAccounts.get(key) - 1; if (count) activeAccounts.set(key, count); else activeAccounts.delete(key); }
}

export async function codexBackendForAccount(account, { login = false, allowUnauthenticated = false } = {}) {
  if (!account) return initial.backend;
  const key = codexAccountKey(account);
  if (removingAccounts.has(key) || removedAccounts.has(key)) throw new Error(t('accounts.backend.removedOrRemoving', { agent: 'Codex' }));
  let pending = accountBackends.get(key);
  if (!pending) {
    pending = (async () => {
      const env = await prepareCodexAccount(account, { login, allowUnauthenticated });
      const rpc = new BaseCodexRpc({ cli_auth_credentials_store: 'file' }, { env, acquire: config => acquireHeldAppServer(config, { account, env }) });
      const instance = createCodexBackend({ rpc, account: { id: account.id, dir: account.dir }, env });
      if (attachedHost) instance.backend.attachHost(attachedHost);
      readyBackends.set(key, instance);
      return instance;
    })();
    accountBackends.set(key, pending);
    pending.catch(() => { if (accountBackends.get(key) === pending) accountBackends.delete(key); });
  }
  const instance = await pending;
  // Revalidate even on a cache hit: deletion or a substituted auth link must not
  // keep using in-memory credentials or silently revive the account directory.
  if (!login) {
    try { if (!(await validateCodexAccount(account)) && !allowUnauthenticated) throw new Error(t('accounts.backend.notLoggedIn', { agent: 'Codex' })); }
    catch (e) { await instance.dispose(); accountBackends.delete(key); readyBackends.delete(key); throw e; }
  }
  return instance.backend;
}

const positional = new Set(['models', 'hooksList', 'getSession', 'getMessages', 'readTail', 'getCompactions', 'setTitle', 'fork', 'rewind', 'listSubagents', 'getSubagentMessages', 'getSubagentOrigin', 'getSubagentState', 'stopBackground']);
const defaultMethods = { ...initial.backend };
export const backend = initial.backend;
for (const [name, fn] of Object.entries(defaultMethods)) {
  if (typeof fn !== 'function' || ['modes', 'attachHost', 'usage', 'getBackgroundTask', 'holdsBackground'].includes(name)) continue;
  backend[name] = async (...args) => {
    const options = positional.has(name) ? args.at(-1) : args[0];
    const account = (options && typeof options === 'object' ? options.account : null) ?? (name === 'adoptTurn' ? args[0]?.source?.account : null);
    if (name === 'adoptTurn' && codexAccountKey(account) !== codexAccountKey(args[0]?.source?.account)) throw new Error('Codex adoption account mismatch');
    return usingAccount(account, async () => account ? (await codexBackendForAccount(account))[name](...args) : fn(...args));
  };
}
backend.attachHost = h => {
  attachedHost = h;
  defaultMethods.attachHost(h);
  for (const pending of accountBackends.values()) void pending.then(i => i.backend.attachHost(h)).catch(() => {});
};
backend.getBackgroundTask = (sessionId, taskId, { account = null } = {}) => account
  ? readyBackends.get(codexAccountKey(account))?.backend.getBackgroundTask(sessionId, taskId) ?? null
  : defaultMethods.getBackgroundTask(sessionId, taskId) ?? [...readyBackends.values()].map(i => i.backend.getBackgroundTask(sessionId, taskId)).find(Boolean) ?? null;
backend.holdsBackground = ({ account = null } = {}) => Boolean(heldForAccount(account));
export async function codexRpcForAccount(account) {
  await codexBackendForAccount(account);
  return account ? (await accountBackends.get(codexAccountKey(account))).rpc : defaultRpc;
}
/**
 * ターン専用の app-server（Pleiad がコンテキストを持つ会話。1 ターン 1 本）を、起動で拾った子に話させる rpc を作る。
 * core/backends/codex-held.mjs の expandCodexHeld が呼ぶ（子は initialize 済みなので、start は initialize を送らない）
 */
export async function codexRpcForHeld({ held }) {
  return new BaseCodexRpc({}, { acquire: async () => held });
}
backend.accountDispose = async ({ account }) => {
  const key = codexAccountKey(account), pending = accountBackends.get(key);
  if (!pending) return;
  const instance = await pending;
  await instance.dispose();
  accountBackends.delete(key);
  readyBackends.delete(key);
};

/**
 * 実行ファイルの切り替え。走っているターンが無いときだけ呼ぶ（rpc.stop は走っている依頼を失敗にする）。
 * 共有・接続先ごとの app-server を止め、次に要ったときに今の cliCommand（codexCliPath / 自動）で起こし直す。
 * 既定の backend 本体は捨てない（host の接続や購読を保つ）。接続先ごとの backend は作り直す
 */
async function restartExecutable() {
  initial.forgetModels();
  try {
    await defaultRpc.stop({ waitMs: 10_000 }); // wait: DB を開いたまま次の app-server を起こさない
    const instances = new Set();
    for (const pending of accountBackends.values()) instances.add(await pending.catch(() => null));
    for (const instance of readyBackends.values()) instances.add(instance);
    for (const instance of instances) if (instance) await instance.dispose().catch(() => {});
    accountBackends.clear();
    readyBackends.clear();
  } finally {
    initial.forgetModels();
  }
}
backend.restartExecutable = restartExecutable;
// 実行ファイルの選択（設定 › エージェント設定）。server はこの印のあるバックエンドを探し、id を直書きしない。
// prefKey はエージェントの記述（core/backends/agents.mjs の cli.prefKey）から引く
/** 動いている app-server（共有・接続先ごと）が、どの実行ファイルで起きているか。候補の探索（inspectCliSelection）は走らせない */
async function runningExecutableRows() {
  const rows = [];
  const add = (rpc, account = null) => {
    if (!rpc?.proc) return;
    rows.push({ account: account?.id ?? null, executable: rpc.executableInfo?.() ?? null });
  };
  add(defaultRpc);
  const instances = new Set();
  for (const pending of accountBackends.values()) instances.add(await pending.catch(() => null));
  for (const instance of readyBackends.values()) instances.add(instance);
  for (const instance of instances) add(instance?.rpc, instance?.account ?? null);
  return rows;
}

/**
 * 動いている実行ファイルと、自動で選んだ版の比べ。info（inspectCliSelection の結果）と rows は、呼ぶ側が 1 回だけ取ったものを渡す。
 * 札に版の無い app-server（前の版の Pleiad が起こしたもの）は「更新あり」と読む。起こし直した後は版が分かるので、起こし直しは 1 回で済む
 */
function goneOf(info, rows) {
  const missing = rows.map((row) => row.executable?.path).filter((file) => file && !fs.existsSync(file));
  if (!missing.length) return false;
  // 起こし直し先は、実際に起動できるものだけ（環境変数の指定が消えている { missing: true }・ディスクに無いものは先にならない）
  const target = info.effective ?? info.automatic ?? null;
  const replacement = target && target.missing !== true && target.path && fs.existsSync(target.path) ? target.path : null;
  return Boolean(replacement && missing.some((file) => !sameExecutablePath(replacement, file)));
}

function executableStateOf(info, rows) {
  const unknown = rows.some((row) => !row.executable);
  const running = rows.map((row) => row.executable).filter(Boolean);
  const automatic = info.automatic ?? null;
  const gone = goneOf(info, rows);
  const versionUpdate = Boolean(automatic?.version && rows.length && rows.some((row) =>
    !row.executable || (row.executable.automatic === true && row.executable.version && compareCliVersions(automatic.version, row.executable.version) > 0)));
  return { running, unknown, updateAvailable: gone || versionUpdate, automatic, effective: info.effective ?? null, ...(gone ? { gone: true } : {}) };
}

/** 設定の画面の状態。info を渡せば（呼ぶ側がもう探索したなら）探索し直さない */
async function codexExecutableState(options = {}) {
  const { info = inspectCliSelection('codex', options), rows = await runningExecutableRows() } = options;
  return executableStateOf(info, rows);
}

/**
 * ターンを始める前・モデルを断られた後の安い判定。比べる相手（自動で選んだ実行ファイルで動いている app-server、
 * か、札に版の無い app-server）が居ないときは、候補の探索を走らせない
 */
async function codexExecutableUpdateCheck(options = {}) {
  const rows = await runningExecutableRows();
  const missing = rows.some((row) => row.executable?.path && !fs.existsSync(row.executable.path));
  if (!missing && !rows.some((row) => !row.executable || row.executable.automatic === true)) return { updateAvailable: false };
  const state = await codexExecutableState({ ...options, rows });
  if (state.updateAvailable) {
    initial.preferFreshModels();
    for (const instance of readyBackends.values()) instance.preferFreshModels();
  }
  return state;
}

/**
 * 保留（upgrade: true）が残っている間の確かめ。動いている app-server の実行ファイルが消え、起こし直せる先がある、だけを返す。
 * 版の比べ・preferFreshModels の副作用は持たない（ターンごとに呼ばれても、モデル一覧を取る app-server を増やさない）
 */
async function codexExecutableGoneCheck(options = {}) {
  const rows = await runningExecutableRows();
  if (!rows.some((row) => row.executable?.path && !fs.existsSync(row.executable.path))) return { updateAvailable: false };
  const gone = goneOf(inspectCliSelection('codex', options), rows);
  return gone ? { updateAvailable: true, gone: true } : { updateAvailable: false };
}

/** 動いている app-server に、裏の端末・走っている依頼があるか（切り替えで止めると切れるもの）。ターンの数は server が数える */
async function codexExecutableBusy() {
  const instances = new Set([initial]);
  for (const pending of accountBackends.values()) instances.add(await pending.catch(() => null));
  for (const instance of readyBackends.values()) instances.add(instance);
  return [...instances].some((instance) => instance && (instance.hasBackground() || instance.rpc.pending.size > 0));
}

backend.cliSelection = {
  prefKey: cliPrefKeyOf('codex'),
  deferSwitch: true,
  inspect: (options) => inspectCliSelection('codex', options),
  probe: (file) => probeCliExecutable('codex', file),
  executableState: (options) => codexExecutableState(options),
  updateCheck: (options) => codexExecutableUpdateCheck(options),
  goneCheck: (options) => codexExecutableGoneCheck(options),
  busy: () => codexExecutableBusy(),
  onExecutableStart(fn) {
    executableStartListeners.add(fn);
    return () => executableStartListeners.delete(fn);
  },
};
backend.accountRemove = async ({ account }) => {
  if (!account) throw new Error('A dedicated Codex account is required');
  const key = codexAccountKey(account);
  if (removingAccounts.has(key) || activeAccounts.get(key)) throw new Error(t('accounts.backend.inUse', { agent: 'Codex' }));
  removingAccounts.add(key);
  try {
    const pending = accountBackends.get(key);
    if (!pending) { removedAccounts.add(key); return; }
    const instance = await pending;
    if (instance.rpc.threads.size || instance.rpc.claims.size || instance.rpc.expecting.size || instance.rpc.pending.size || instance.hasBackground()) throw new Error(t('accounts.backend.inUseByTurn', { agent: 'Codex' }));
    await backend.accountDispose({ account });
    removedAccounts.add(key);
  } finally { removingAccounts.delete(key); }
};

backend.accountStatus = async ({ account }) => usingAccount(account, async () => {
  if (!account) { const s = await initial.backend.auth.status(); return { hasCredential: s.loggedIn, label: s.account }; }
  if (await codexAccountLoggedOut(account)) return { hasCredential: false };
  if (!account.credential && !(await readCodexCredential(account))) return { hasCredential: false };
  const b = await codexBackendForAccount(account);
  const s = await b.auth.status();
  return { hasCredential: s.loggedIn, label: s.account };
});

backend.accountLogin = async ({ account, emit, signal, openExternal }) => usingAccount(account, async () => {
  if (!account) throw new Error('A dedicated Codex account is required');
  const b = await codexBackendForAccount(account, { login: true });
  await b.auth.login({ emit, signal, openExternal });
  const credential = await readCodexCredential(account);
  if (!credential) throw new Error(t('accounts.backend.loginNoCredential', { agent: 'Codex' }));
  const s = await b.auth.status();
  if (!s.loggedIn) throw new Error(t('accounts.backend.loginFailed', { agent: 'Codex' }));
  await markCodexLoggedOut(account, false);
  return { credential, label: s.account };
});

async function readAccountQuota(account) {
  const base = { accountId: account?.id ?? null, label: account?.name ?? 'Codex', ready: account?.ready !== false };
  return usingAccount(account, async () => {
    if (account?.ready === false) return { ...base, windows: [], checkedAt: null, message: t('usage.codexUnavailable') };
    try {
      const b = await codexBackendForAccount(account);
      const quota = await (account ? b.usage() : defaultMethods.usage());
      const identity = await (await codexRpcForAccount(account)).request('account/read', {}, 15_000).then(r => {
        const a = r?.account;
        return a ? { org: a.chatgptAccountId ?? null, email: a.email ?? null } : null;
      }, () => null);
      return { ...base, ...quota, identity, checkedAt: quota.windows.length ? Date.now() : null };
    } catch {
      return { ...base, windows: [], checkedAt: null, message: t('usage.codexUnavailable') };
    }
  }).catch(() => ({ ...base, windows: [], checkedAt: null, message: t('usage.codexUnavailable') }));
}
backend.usage = async ({ accounts = [] } = {}) => {
  const rows = await Promise.all([readAccountQuota(null), ...accounts.map(readAccountQuota)]);
  return { plan: rows[0].plan ?? null, windows: rows[0].windows, message: rows[0].message, accounts: rows };
};

// Conversation wrappers can drop options on nested native calls. Bind before
// wrapping so every entry point, including calls without options, keeps account.
const optionAt = {
  models: 1, hooksList: 1, getSession: 1, getMessages: 1, readTail: 1, getCompactions: 1, setTitle: 2,
  fork: 1, rewind: 1, listSubagents: 1, getSubagentMessages: 2, getSubagentOrigin: 2,
  getSubagentState: 2, stopBackground: 2, getBackgroundTask: 2,
};
backend.forAccount = async account => usingAccount(account, async () => {
  // No credential or account descriptor is exposed on the returned backend.
  const selected = account ? { ...account } : null;
  const native = await codexBackendForAccount(selected);
  const bound = Object.defineProperties({}, Object.getOwnPropertyDescriptors(backend));
  for (const [name, fn] of Object.entries(backend)) {
    if (typeof fn !== 'function') continue;
    if (name === 'forAccount') { bound[name] = next => backend.forAccount(next); continue; }
    if (name === 'usage') {
      bound[name] = async () => { const row = await readAccountQuota(selected); return { ...row, accounts: [row] }; };
      continue;
    }
    if (name === 'modes') { bound[name] = (...args) => fn(...args); continue; }
    if (name === 'attachHost') { bound[name] = host => native.attachHost(host); continue; }
    bound[name] = (...args) => {
      const index = optionAt[name] ?? 0;
      args[index] = { ...args[index], account: selected };
      return fn(...args);
    };
  }
  bound.auth = Object.fromEntries(Object.keys(native.auth).map(name => [name, (...args) => usingAccount(selected, async () => {
    if (selected && name === 'status' && await codexAccountLoggedOut(selected)) return { loggedIn: false, account: null, detail: t('codex.auth.notLoggedIn') };
    const current = await codexBackendForAccount(selected, { login: name === 'login', allowUnauthenticated: name === 'status' });
    if (selected && name === 'logout') await markCodexLoggedOut(selected, true);
    const result = await current.auth[name](...args);
    if (selected && name === 'login') await markCodexLoggedOut(selected, false);
    return result;
  })]));
  return bound;
});
