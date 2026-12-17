// Claude Agent SDK のバックエンド。
//
// **SDK を呼ぶのはこのファイルだけ**（と、ここが import する範囲）。
// v1 では session.mjs / tools.mjs / history.mjs / store.mjs / server.mjs の5か所に
// 散っていた。散っていること自体は動くが、「SDK が実行エンジンとセッション管理 DB を
// 兼ねている」ことが見えなくなり、別のバックエンドを足すときに一度に全部を直す羽目になる。
//
// SDK メッセージ -> 正規化イベントの変換は claude-normalize.mjs（SDK 非依存・テスト可能）。
//
// SDK は静的に import しない。配布物には入っておらず、初めて要るときに npm から取る（core/claude-sdk.mjs）。
// 取っていないうちも、起動・ほかのバックエンド・会話の一覧は動く（一覧は空、会話を始めると取得の案内）。
import { loadClaudeSdk, isClaudeSdkMissing, requestClaudeSdkConsent, claudeSdkStatus, onClaudeSdkChange, ensureClaudeSdk, startClaudeSdkMaintenance } from '../claude-sdk.mjs';
import { claudeAuth } from '../auth/claude-cli.mjs';
import { t, agentT } from '../i18n.mjs';
import { claudeUsageAuthFailure, readClaudeAccountsUsage } from './claude-usage.mjs';
import { claudeCompatEnv, writeClaudeFlagSettings, adoptClaudeFlagSettings, redactSecret } from '../compat-endpoints.mjs';
import { writeClaudeEnvFile, adoptClaudeEnvFile } from '../claude-env-file.mjs';
import { writeClaudeMcpFile, adoptClaudeMcpFile } from '../claude-mcp-file.mjs';
import { claudeExecutable, inspectClaudeCli, probeClaudeExecutable, cliSelectionOf, compareCliVersions, sameExecutablePath } from '../cli-installation.mjs';
import { waitConnectorsSettled } from '../context-claude-extras.mjs';
import { AUTO_COMPACT_WINDOW_ENV } from '../compaction-settings.mjs';
import { claudeContextOptions, claudeQueryExtraArgs, unexpectedNativeMcp } from './context-options.mjs';
import { docStopsNative, normalizeSlashPath } from './context-capabilities.mjs';
import { claudeHookCallbacks, mergeCallbacks } from '../hooks-unify.mjs';
import { undelivered } from './undelivered.mjs';
import { normalizeLegacyToolName } from '../legacy-names.mjs';
import { z } from "zod";
import fs from "node:fs/promises";
import { statSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import os from "node:os";
import * as store from "../store.mjs";
import { recordBackendShapeMismatch } from '../backend-shape-diagnostics.mjs';
import { promptShape, observePromptShape } from './claude-prompt-shape.mjs';
import { buildClaudeModels, catalogIsComplete, FALLBACK_MODELS, matchClaudeModel } from "./claude-models.mjs";
import { ZERO_COST, readCostState, decideCostBase } from "./claude-cost-state.mjs";
import { normalizeSdkMessage, isClaudeAuthError, isClaudeModelError, createClaudeCompactDiagnostic, claudeCompactionsFromHistory, transcriptToMessages, mergeQueuedCommands, createSubagentParser } from "./claude-normalize.mjs";
import { createTranscriptReader, statTranscriptFile, readAppendedText, trackTail, trackHead, trackTailAfterAppend, feedAppended, feedBufferLines, hydrateSlim, slimLeak, stitchCompactions } from "./claude-transcript.mjs";
import { classifySystemMessages } from "../system-messages.mjs";
import { promptTitle } from "../prompt-title.mjs";
import { createTurnTracker, createInputQueue, createInputCloser, createHostCalls, createStderrLog, RESUME_GRACE_MS } from "./claude-background.mjs";
import { COMPUTER_CALL_TIMEOUT_SEC, COMPUTER_SERVER, computerPrompt, isComputerTool } from "./computer-delivery.mjs";
import { BROWSER_SERVER } from "../browser-bridge.mjs";
import { promptHash } from "../turn-card.mjs";
import { ADOPT_TURN_MARK, replayLines } from "../adopt.mjs";
import { createHeldCli, heldPlan, cliVersion } from "./claude-held.mjs";
import { CONTROL_SERVER } from "../ops/surfaces/mcp.mjs";
import { SHELL_SERVER, CALL_TIMEOUT_MS } from "../shell-bridge.mjs";
import { stripAnsi } from "../claude-login.mjs";
import { CAPABILITY_STATES, AGENT_TRAITS } from './agent-marks.mjs';
import { claudeOwnDirEnv } from "../claude-connectors-auth.mjs";
import { OWN_DIR } from "../claude-own-dir.mjs";
import { createNativeListMemo, projectsStamp } from "../claude-native-list.mjs";
import { createClaudeOrigins } from "../external-origin.mjs";
import { limitError, markLimit, limitOf } from "./limit-error.mjs";

const NL = String.fromCharCode(10);

// runTurn が使う SDK の入口と中断の待ち時間。テスト（tests/unit/claude-steer-stop.mjs）だけが差し替える。
// 中断は CLI に interrupt を頼み、stopAckMs のうちに受領（interrupt の応答か result）が無ければ
// 入力を閉じて SDK の abort に落とす。受領の後も stopExitMs のうちに終わらなければ同じく落とす。
// resumeGraceMs は裏の作業を見たターンで入力を閉じる前に置く猶予（claude-background.mjs の RESUME_GRACE_MS）
// probe / cliSigThrottleMs はモデル一覧の引き直し（下の CATALOG_TTL のあたり）だけがテストで差し替える
// query が null のときは読み込んだ SDK の query（loadClaudeSdk）。listSessions も同じで、会話の一覧の試験だけが差し替える
const sdk = { query: null, resolveSettings: null, listSessions: null, executable: claudeExecutable, probe: null, cliSigThrottleMs: 5_000, stopAckMs: 2500, stopExitMs: 3000, resumeGraceMs: RESUME_GRACE_MS };
export function setClaudeSdkForTest(over = {}) {
  const prev = { ...sdk };
  Object.assign(sdk, over);
  resetCliSignatureCache();
  return () => { Object.assign(sdk, prev); resetCliSignatureCache(); };
}

// Pleiadが提供するツール。名前はMCPサーバー名 host / ply から決まる。
const HOST_TOOL_NAMES = [
  "mcp__host__set_status",
  "mcp__host__set_title",
  "mcp__host__fork",
];

// 自動で許可するもの。読み取り専用のツールと、host が自分で出しているツール。
// ここに無いものは人間に問う（askPermission）。
// ワークスペースへの破壊的操作の承認は Claude Code の権限層と同じ層の話で、
// セッションのメタ情報（status / title）の扱いとは直交する（設計メモ 2.2 の括弧書き）。
const AUTO_ALLOW = new Set([
  ...HOST_TOOL_NAMES,
  "Read", "Glob", "Grep", "Skill", "TodoWrite", "WebFetch", "WebSearch",
]);

// 質問は「危ないから承認する」ツールではなく、こちらに聞いているツール。
// 正規化イベントでは permission.kind = "question" に落とし、web は専用のカードを出す。
const QUESTION_TOOL = "AskUserQuestion";

// 使える承認モード。scope / autonomy / enforced は core/modes.mjs の軸。
// Claude は sandbox を持たず、範囲は「約束」にすぎないので enforced は全部 false。
//
// bypassPermissions は以前ここに出していなかったが、出すことにした。理由は2つ:
// 他のエンジンには Bypass 相当があり、Claude だけ無いと委任のときに「親と同じ強さ」を継げない。
// そして危険の度合いは軸（full / never / 強制なし）で表せるようになったので、
// 隠すのではなく「選んだことが見える」形で扱うほうがよい。
// 表示名と説明は言語が実行中に変わるので、読むたびに引く（ゲッター）
const MODES = {
  default:     { get label() { return t("modes.ask"); },         get short() { return t("modesShort.ask"); },         get note() { return t("claude.modes.defaultNote"); },     scope: "workspace", autonomy: "ask",   enforced: false },
  auto:        { label: "auto",                                  get note() { return t("claude.modes.autoNote"); },        scope: "workspace", autonomy: "judge", enforced: false },
  acceptEdits: { get label() { return t("modes.acceptEdits"); }, get short() { return t("modesShort.acceptEdits"); }, get note() { return t("claude.modes.acceptEditsNote"); }, scope: "workspace", autonomy: "judge", enforced: false },
  plan:        { get label() { return t("modes.plan"); },        get short() { return t("modesShort.plan"); },        get note() { return t("claude.modes.planNote"); },        scope: "none",      autonomy: "ask",   enforced: false },
  bypass:      { label: "Bypass",                                  get note() { return t("claude.modes.bypassNote"); },      scope: "full", autonomy: "never", enforced: false },
};

// SDK の PermissionMode 名。食い違うのは bypass だけ。
// bypassPermissions は allowDangerouslySkipPermissions: true を同時に渡さないと使えない
// （sdk.d.ts の Options: "Must be set to `true` when using `permissionMode: 'bypassPermissions'`"。
// sdk.mjs は真のときだけ CLI へ --allow-dangerously-skip-permissions を足す）。
// このモードでも、Claude Code は安全の検査（中身が空かもしれない変数を使った危ない rm など）に当たる呼び出しだけは
// 飛ばさず canUseTool で聞いてくる。承認カードが全く出ないとは限らない（bypass の子の `rm -f $OUT/*` で出た）。
// 受ける側（askPermission）は、モードによらず来た問いを人に回す。
const SDK_MODES = { bypass: "bypassPermissions" };
// Bypass（allowDangerouslySkipPermissions 付き）で始めた Query。走っている途中で Bypass へ替えられるのはこれだけ（setModeLive）
const bypassQueries = new WeakSet();
const sdkMode = (mode) => (MODES[mode] ? SDK_MODES[mode] ?? mode : "default");

// 選べるモデル。版付きの名前・対応するエフォート・「既定」が実際に何かは SDK から引く（claude-models.mjs）。
// 空文字は「指定しない」＝ Claude Code の設定に従う。引けないときは固定の一覧（エイリアス）に戻す。
const MODELS = FALLBACK_MODELS;

// SDK の supportedModels() は CLI を起こさないと取れない。1 回起こして（LLM に問いは送らない。会話も残さない）、
// 一覧と、モデルごとに CLI が実際に当てるエフォート（getSettings の applied.effort）を覚える。
// 段は利用者の設定のもとで引く。settings.json の effortLevel をそのまま既定と見なすと外れるため
// （2026-09-25: effortLevel が high でも claude-opus-5-5 には medium が当たり、画面は high と出ていた。
//  同じ値をフラグの設定で渡すと high になるので、CLI の規則を外から真似せず CLI に聞く）。
// 設定を読ませても hooks は止め（disableAllHooks）、MCP は起こさない（strictMcpConfig + 空）。
// ただし設定が別の接続先（ANTHROPIC_BASE_URL・Bedrock など）を指すときは設定を読ませない: setModel は
// モデルの確かめに接続先へ POST /v1/messages を送るので、利用者の接続先へ裏で投げてしまう。
// そのときの段は settings.json の effortLevel で補う（applied: false）。
// CATALOG_WAIT は手元に一覧が何も無いとき（起動直後の初回）だけ待つ上限。引き直しは 9〜11 秒掛かるので、8 秒待っても
// 間に合わず固定の一覧で答えていた。起動のときに warmModels で引いておくので、ここで待つのは起動から数秒の間だけにする
const CATALOG_TTL = 30 * 60_000, CATALOG_RETRY = 60_000, CATALOG_WAIT = 3_000, CATALOG_MAX = 64;
const PROVIDER_ENV = ["ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY",
  "CLAUDE_CODE_USE_MANTLE", "CLAUDE_CODE_USE_ANTHROPIC_AWS", "CLAUDE_CODE_USE_GATEWAY"];
// アカウントごとに一覧・再試行待ち・手元の答え・世代を分ける（別のアカウントの一覧を混ぜない）。
// キーは `'login'` または `'account:<id>'`（トークンそのものはキーにしない）
const states = new Map();
// 走っている Claude のターンが使っている実行ファイル（設定画面の「動いている版」と、モデル拒否後の切り替え判定に使う）
const runningExecutables = new Map();
const accountScopeKey = (account) => {
  const id = typeof account === "string" ? account : account?.id;
  // 登録したアカウントは、コネクターのオン・オフに関係なく専用フォルダのログインで一覧を引く。一覧はオン・オフで変わらないので分けない
  return id ? `account:${id}` : "login";
};
/** 試験用: アカウントごとのキャッシュのキー（コネクターのオン・オフで変わらないことを試験が確かめる） */
export const accountScopeKeyForTest = (account) => accountScopeKey(account);
/** 試験用: 一覧を覚える場所を作り（touch のアカウントごと）、今あるキーを返す（invalidateModels が入口オンのキーも消すことを試験が確かめる） */
export const catalogStateKeysForTest = (touch = []) => { for (const account of touch) stateFor(account); return [...states.keys()]; };
function stateFor(account) {
  const key = accountScopeKey(account);
  let s = states.get(key);
  if (!s) {
    s = { key, gen: 0, catalogs: new Map(), anyCatalog: null, anyCatalogSig: null, coldSince: 0 };
    states.set(key, s);
  }
  return s;
}
function invalidateCatalog(accountId) {
  if (accountId === undefined) {
    for (const s of states.values()) s.gen++;
    states.clear();
    return;
  }
  const key = accountScopeKey(accountId);
  const s = states.get(key);
  if (s) { s.gen++; states.delete(key); }
}
// 一覧が手元に入った・変わったことを知らせる口（サーバーが画面へ取り直しを促す）。
// 画面の要求が先に着いて固定の一覧を答えたあと（起動直後・アカウントの追加直後）に本物の一覧が取れても、画面からは見えないので、
// 取れた時点で知らせる。渡すのはアカウントの id だけ（トークンは渡さない。ログイン中は ''）。
// 答えていた一覧と同じ中身のとき（TTL の取り直し・別の作業場所の取得）は知らせない
const catalogListeners = new Set();
function onCatalogChange(listener) {
  catalogListeners.add(listener);
  return () => catalogListeners.delete(listener);
}
const sameCatalog = (a, b) => JSON.stringify([a?.rows, a?.efforts]) === JSON.stringify([b?.rows, b?.efforts]);
function notifyCatalogChange(account) {
  const id = (typeof account === "string" ? account : account?.id) || "";
  for (const listener of catalogListeners) {
    try { listener({ account: id }); } catch { /* 知らせる側の失敗で一覧の取得を巻き込まない */ }
  }
}

// CLI の実体（パス・更新時刻・サイズ）の目印。claude update でモデルが増えても（2026-09-29、
// 2.1.284 で Sonnet 5.5）CATALOG_TTL の 30 分は古い一覧のままだったので、版が変わったら TTL 内でも引き直す。
// claudeExecutable() はプロセスを起こさず PATH を辿るだけだが、呼ばれる頻度（models() は request のたびに来る）
// に合わせて数秒だけ間引く。stat に失敗したら（未導入など）null を返し、今までどおり目印無しで動く
let cliSigAt = 0, cliSigValue = null;
function cliSignature() {
  const now = Date.now();
  if (now - cliSigAt < sdk.cliSigThrottleMs) return cliSigValue;
  cliSigAt = now;
  try {
    const exe = sdk.executable();
    const stat = statSync(exe);
    cliSigValue = `${exe}|${stat.mtimeMs}|${stat.size}`;
  } catch { cliSigValue = null; }
  return cliSigValue;
}
function resetCliSignatureCache() { cliSigAt = 0; cliSigValue = null; }

async function probeCatalog(cwd, withSettings, account = null) {
  // 登録したアカウントは、会話と同じく専用フォルダを整えてから、そのログインで引く。整えられなければ投げる（保存した一覧か固定の一覧に戻る）
  if (account?.id && !account?.ownDir) throw new Error("missing Claude account own dir");
  const auth = account?.ownDir ? await account.ownDir.prepare({ cwd }) : null;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 30_000);
  const idle = async function* () { await new Promise((resolve) => ac.signal.addEventListener("abort", resolve, { once: true })); };
  let q = null;
  try {
    const query = sdk.query ?? (await loadClaudeSdk()).query;
    q = query({ prompt: idle(), options: {
      pathToClaudeCodeExecutable: sdk.executable(),
      // アカウントの指定があるときは会話と同じ専用フォルダで引く。無ければログイン中のアカウント（共有の ~/.claude）
      env: auth ? claudeOwnDirEnv(process.env, auth.env) : { ...process.env },
      abortController: ac,
      ...(withSettings
        ? { settingSources: ["user", "project", "local"], settings: { disableAllHooks: true }, strictMcpConfig: true, mcpServers: {}, ...(cwd ? { cwd } : {}) }
        : { settingSources: [] }),
      persistSession: false, stderr: () => {},
    } });
    const init = await q.initializationResult();
    const rows = Array.isArray(init?.models) && init.models.length ? init.models : await q.supportedModels();
    const efforts = {};
    if (typeof q.getSettings === "function") {
      for (const r of rows) {
        if (!r?.value || r.value === "default" || !r.supportedEffortLevels?.length) continue;
        try { await q.setModel(r.value); const applied = (await q.getSettings())?.applied; if (applied?.effort) efforts[r.value] = applied.effort; }
        catch { /* 既定のエフォートが分からないだけ。一覧は使える */ }
      }
    }
    return { rows, efforts, applied: withSettings };
  } finally {
    clearTimeout(timer);
    try { q?.close?.(); } catch { /* 既に閉じている */ }
    ac.abort();
  }
}
sdk.probe ??= probeCatalog;
// 試験用: 一覧の取得（CLI を起こす 1 回分）そのもの。登録したアカウントを専用フォルダで引くことを試験が確かめる
export const probeClaudeCatalogForTest = (cwd, withSettings, account = null) => probeCatalog(cwd, withSettings, account);

/** コネクターの読み取りの上限（ms）。画面の待ちはこれ以上にする */
export const CONNECTOR_PROBE_MS = 20_000;

/** claude.ai のコネクターの名前を読む（設定 › 外部 MCP の一覧用）。話しかけずに起こし、deny の名前は止める（読み取りが Pleiad の登録をつながない） */
// connectors: 登録したアカウントの専用フォルダの認証。会話と同じ組み立て（専用フォルダ・権限）で読み、取れなければ投げる。無ければログイン中のアカウント
export async function probeClaudeConnectors({ deny = [], connectors = null, signal = null } = {}) {
  const ownDir = connectors?.identity === OWN_DIR;
  const auth = ownDir ? await connectors.prepare() : null;
  const ac = new AbortController();
  const abort = () => ac.abort();
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) ac.abort();
  const timer = setTimeout(() => ac.abort(), CONNECTOR_PROBE_MS);
  const idle = async function* () { await new Promise((resolve) => ac.signal.addEventListener("abort", resolve, { once: true })); };
  let q = null;
  try {
    const query = sdk.query ?? (await loadClaudeSdk()).query;
    q = query({ prompt: idle(), options: {
      pathToClaudeCodeExecutable: sdk.executable(),
      env: ownDir ? claudeOwnDirEnv(process.env, auth.env) : { ...process.env },
      abortController: ac,
      settingSources: ["user"], settings: { disableAllHooks: true, ...(deny.length ? { deniedMcpServers: deny.map((serverName) => ({ serverName })) } : {}) },
      persistSession: false, stderr: () => {},
    } });
    await q.initializationResult();
    // 起動直後は接続状況が空か pending。埋まるまで状態を見て待つ（固定の時間では、遅い PC で空・一部のまま「未接続」に見えた）
    return await waitConnectorsSettled(() => q.mcpServerStatus(), { signal: ac.signal });
  } catch (err) {
    if (!auth) throw err;
    // 専用フォルダのときは、ログインが切れたか（ログインし直しの案内に使う）を持たせて投げる
    throw Object.assign(new Error(String(err?.message ?? err)), {
      ...(err?.code ? { code: err.code } : {}),
      cliAuthFailed: claudeUsageAuthFailure(err),
    });
  } finally {
    signal?.removeEventListener('abort', abort);
    clearTimeout(timer);
    try { q?.close?.(); } catch { /* 既に閉じている */ }
    ac.abort();
  }
}

/** anyCatalog を、今の CLI の目印と食い違わない間だけ返す。食い違ったら（版が変わった）忘れる */
function freshAnyCatalog(scope, cliSig) {
  if (scope.anyCatalog && cliSig && scope.anyCatalogSig && cliSig !== scope.anyCatalogSig) {
    scope.anyCatalog = null; scope.anyCatalogSig = null; scope.coldSince = 0;
  }
  return scope.anyCatalog;
}
/**
 * 一覧を引かずに、手元にあるものだけで答える（使用量の判定用。CLI を起こさない・待たない・記憶の並びも変えない）。
 * このアカウント・この条件の一覧（期限切れでも）→ このアカウントで別の条件に取れた一覧 → 無ければ null（呼び出し側は固定の一覧で答える）
 */
function passiveCatalog(cwd, pref, account) {
  const scope = states.get(accountScopeKey(account));
  if (!scope) return null;
  const key = pref.custom ? "custom" : `${cwd || ""}|${pref.sig}`, cliSig = cliSignature();
  const e = scope.catalogs.get(key);
  if (e?.value && !(e.cliSig && cliSig && e.cliSig !== cliSig)) return e.value;
  return (freshAnyCatalog(scope, cliSig) && { ...scope.anyCatalog, applied: false }) || null;
}
/** 手元の答えを返しながら（または先読みで）裏で引き直している一覧が、どこかのアカウントにあるか */
function backgroundRefreshBusy() {
  for (const s of states.values()) for (const x of s.catalogs.values()) if (x.probe && x.background) return true;
  return false;
}
function loadCatalog(cwd, pref, { refresh = false, waitProbe = false, passive = false } = {}, account = null) {
  if (passive) return Promise.resolve(passiveCatalog(cwd, pref, account));
  const scope = stateFor(account);
  const { catalogs, gen } = scope;
  // 別の接続先のときは設定を読まないので、作業場所で結果は変わらない
  const key = pref.custom ? "custom" : `${cwd || ""}|${pref.sig}`, now = Date.now();
  const cliSig = cliSignature();
  let e = catalogs.get(key);
  if (!e) {
    if (catalogs.size >= CATALOG_MAX) catalogs.delete(catalogs.keys().next().value);
    e = { value: null, at: 0, failed: 0, probe: null, background: false, cliSig: null }; catalogs.set(key, e);
  } else {
    catalogs.delete(key); catalogs.set(key, e);
  }
  // CLI の版が変わっていたら（claude update）、30 分の TTL 内・失敗の再試行待ちの中でも忘れて引き直す
  if (e.cliSig && cliSig && e.cliSig !== cliSig) { e.value = null; e.at = 0; e.failed = 0; }
  if (!refresh && e.value && now - e.at < CATALOG_TTL) return Promise.resolve(e.value);
  // 手元の答え: このアカウント・この条件の古い一覧 → このアカウントで別の条件に取れた一覧（段は利用者の設定で補う）。無ければ null（固定の一覧で答える）
  const stand = () => e.value ?? (freshAnyCatalog(scope, cliSig) && { ...scope.anyCatalog, applied: false }) ?? null;
  // 失敗の再試行待ちは取り直し（refresh）でも守る（失敗し続ける間、確かめるたびに CLI を起こして待たせない）
  if (now - e.failed < CATALOG_RETRY) return Promise.resolve(stand());
  // 明示の取り直し（models({ refresh })。選ぶときに「一覧に無い」を確かめ直す呼び出し）は TTL を無視して起こし、
  // 結果を待つ。ただしその条件の一覧を取ってから再試行待ちと同じ間（60 秒）は手元の一覧を返す——「一覧に無い」の
  // 確かめが並ぶ経路（委譲の読み替え・候補ごとの確かめ）で CLI を続けて起こさないため
  if (refresh && e.value && now - e.at < CATALOG_RETRY) return Promise.resolve(e.value);
  if (!e.probe) {
    // 手元の答えを返しながら裏で引き直す呼び出し（取り直し・先読み・初回の待ちではないもの）は、アカウントをまたいでも 1 本ずつにする。
    // 期限切れの一覧が何件あっても、一覧を開く・使用量を取り直すたびに CLI が並んで起きない（次の呼び出しが順に引く）。
    // 先読み（waitProbe）は自分で順に並べるので止めないが、走っている間は裏の取り直しを重ねない
    if (!refresh && !waitProbe && stand() && backgroundRefreshBusy()) return Promise.resolve(stand());
    e.background = !refresh && (waitProbe || Boolean(stand()));
  }
  e.probe ??= (sdk.probe === probeCatalog
    ? probeCatalog(cwd, !pref.custom, account)
    : sdk.probe(cwd, !pref.custom, ...(account?.id ? [{ accountId: account.id }] : [])))
    .then((c) => {
      if (scope.gen !== gen || states.get(scope.key) !== scope) return null;
      e.cliSig = cliSig;
      // CLI がときどき「短い一覧」（系統の別名の行が欠けたもの。claude-models.mjs の catalogIsComplete）を返す。
      // 手元に完全な一覧（この条件の一覧か、このアカウントの別の条件で取れた一覧）があれば短い一覧で上書きせず、
      // 失敗と同じ間隔で取り直す。完全な一覧を一度も取れていなければ短い一覧も使う（無いよりは出す）
      const any = freshAnyCatalog(scope, cliSig) && { ...scope.anyCatalog, applied: false };
      const best = catalogIsComplete(e.value?.rows) ? e.value : (catalogIsComplete(any?.rows) ? any : e.value ?? any);
      if (!catalogIsComplete(c.rows) && catalogIsComplete(best?.rows)) {
        e.failed = Date.now();
        return best;
      }
      // これまで答えていた一覧（無ければ固定の一覧）と中身が違うときだけ、取れたことを知らせる（画面が固定の一覧を持ち続けない）
      const answered = stand();
      e.value = c; e.failed = 0; scope.coldSince = 0; e.at = Date.now();
      // このアカウントで別の条件の一覧を先に答える stand() には、最後に取れた完全な一覧を持たせる（短い一覧で上書きしない）
      if (catalogIsComplete(c.rows) || !catalogIsComplete(scope.anyCatalog?.rows)) {
        scope.anyCatalog = c; scope.anyCatalogSig = cliSig;
      }
      if (!answered || !sameCatalog(answered, c)) notifyCatalogChange(account);
      return c;
    })
    .catch((err) => {
      if (scope.gen !== gen || states.get(scope.key) !== scope) return null;
      e.failed = Date.now(); e.cliSig = cliSig;
      // SDK を取っていないだけなら黙る（固定の一覧で答える。取った後の引き直しで埋まる）
      if (!isClaudeSdkMissing(err)) console.error("  Claude のモデル一覧を取れなかった:", String(err?.message ?? err));
      return e.value;
    })
    .finally(() => { e.probe = null; e.background = false; });
  // 取れなければ手元の答え（古い一覧・このアカウントの別条件の一覧・無ければ固定の一覧）に戻る
  // 先読み（waitProbe）も 3 秒で抜けて次のアカウントの CLI を重ねないよう、この probe の完了まで待つ
  if (refresh || waitProbe) return e.probe.then((v) => v ?? stand());
  // 引き直しは裏で走らせ、手元の答えがあれば待たずに返す（引き直しは CLI を起こして 10 秒ほど掛かる。会話を作る・一覧を開くたびに待たせない）
  const handy = stand();
  if (handy) return Promise.resolve(handy);
  // 手元に何も無い（起動直後の初回）ときだけ待つ。長く掛かる（未ログイン・未導入）ときは固定の一覧で先に答える
  scope.coldSince ||= now;
  const left = CATALOG_WAIT - (now - scope.coldSince);
  if (left <= 0) return Promise.resolve(null);
  return Promise.race([e.probe.then((v) => v ?? stand()), new Promise((resolve) => setTimeout(() => resolve(stand()), left).unref?.())]);
}

/** 起動のときに一覧を裏で引いておく（最初の会話・一覧の要求が待たない）。複数のアカウントも同時に CLI を起こさず順に引く */
let warmChain = Promise.resolve();
async function warmCatalog(cwd, account = null) {
  const run = async () => {
    const pref = await preferredSettings(cwd);
    await loadCatalog(cwd, pref, { waitProbe: true }, account);
  };
  const p = warmChain.then(run, run);
  warmChain = p.catch(() => {});
  return p;
}
// 利用者の設定のモデルとエフォート。env が settings.json より強い（CLI と同じ順）。作業場所ごとに違いうるので cwd で引く。
// effort は段を利用者の設定のもとで引けなかったとき（applied: false）だけ既定の段に重ねる。
// sig は段に効く設定の写し（変わったら一覧を引き直す）。custom は設定か env が別の接続先を指すか
const preferredCache = new Map();
async function preferredSettings(cwd) {
  const key = cwd || "";
  const hit = preferredCache.get(key);
  if (hit && Date.now() - hit.at < 30_000) return hit.value;
  let effective = null;
  try { ({ effective } = await (await loadClaudeSdk()).resolveSettings({ ...(cwd ? { cwd } : {}), settingSources: ["user", "project", "local"] })); }
  catch { /* 読めなければ SDK の既定の行と段に任せる */ }
  const on = (v) => Boolean(v) && v !== "0" && String(v).toLowerCase() !== "false";
  const value = {
    model: process.env.ANTHROPIC_MODEL || effective?.env?.ANTHROPIC_MODEL || effective?.model || null,
    effort: process.env.CLAUDE_CODE_EFFORT_LEVEL || effective?.env?.CLAUDE_CODE_EFFORT_LEVEL || effective?.effortLevel || null,
    custom: PROVIDER_ENV.some((k) => on(process.env[k]) || on(effective?.env?.[k])),
  };
  value.sig = JSON.stringify([value.model, value.effort, effective?.modelSettings ?? null]);
  preferredCache.set(key, { value, at: Date.now() });
  return value;
}
// passive: 手元の一覧だけで答える（CLI を起こさない・待たない。無ければ固定の一覧）。使用量の判定が一覧の CLI を起こさないための口
async function claudeModels(cwd, { refresh = false, passive = false } = {}, account = null) {
  const pref = await preferredSettings(cwd);
  const c = await loadCatalog(cwd, pref, { refresh, passive }, account);
  if (!c) return MODELS;
  return buildClaudeModels({ rows: c.rows, efforts: c.efforts, preferred: pref.model, preferredEffort: c.applied ? null : pref.effort });
}
async function validClaudeModel(model, account = null) {
  if (typeof model !== "string" || model.length > 200 || /[\r\n\x00]/.test(model)) return false;
  if (!model) return true;
  const scope = states.get(accountScopeKey(account));
  return !(scope && freshAnyCatalog(scope, cliSignature())) && /^[\w.\-\[\]]+$/.test(model);
}
async function matchClaude(name, cwd, account = null, { passive = false } = {}) {
  const pref = await preferredSettings(cwd);
  const c = await loadCatalog(cwd, pref, { passive }, account);
  return matchClaudeModel(await claudeModels(cwd, { passive }, account), c?.rows, name);
}
function makeScopedBackend(account) {
  const scoped = {
    ...backend,
    get description() { return backend.description; },
    models: (cwd, { refresh = false, passive = false } = {}) => claudeModels(cwd, { refresh, passive }, account),
    warmModels: (cwd) => warmCatalog(cwd, account),
    validModel: (model) => validClaudeModel(model, account),
    matchModel: (name, cwd, opts) => matchClaude(name, cwd, account, opts),
  };
  return account?.ownDir ? withOwnDirAuth(scoped, account) : scoped;
}

/**
 * 登録したアカウント（専用フォルダ方式）の会話・内部呼出し: 起動の直前に専用フォルダを整え（リンク・設定の反映。
 * core/claude-connectors-auth.mjs の prepare）、env（CLAUDE_CONFIG_DIR。コネクターがオフなら ENABLE_CLAUDEAI_MCP_SERVERS=false も）を渡す。
 * トークンは渡さない（更新は CLI が自分で行う）。整えられなければ投げて始めない。
 * 互換の接続先の呼出しは今までどおり（専用フォルダの認証を足さない）
 */
function withOwnDirAuth(scoped, account) {
  const authed = async (opts, call) => {
    if (opts?.endpoint) return call(opts);
    const auth = await account.ownDir.prepare({ cwd: opts?.cwd }).catch(error => { throw undelivered(error); });
    return call({ ...opts, connectorsEnv: auth.env, connectors: account.ownDir });
  };
  return {
    ...scoped,
    runTurn: (opts, adopt) => authed(opts, o => scoped.runTurn(o, adopt)),
    adoptTurn: (args) => authed(args, o => scoped.adoptTurn(o)),
    internalTurn: (opts) => authed(opts, o => scoped.internalTurn(o)),
    suggestTitle: (opts) => authed(opts, o => scoped.suggestTitle(o)),
  };
}

// web/render.mjs の TOOL_LABEL / TOOL_DRAW を補うヒント。
// render.mjs は Claude の名前を既に知っているので、ここは「同じものを別経路でも渡せる」
// ことの担保でもある（codex はこれしか手がかりが無い）。
// label は言語が実行中に変わるので、読むたびに辞書（server の tools.*）から引く
// i18n-dynamic: tools.
const hint = (key, shape) => ({ get label() { return t(`tools.${key}`); }, shape });
const TOOL_HINTS = {
  Bash:         hint("run", "shell"),
  PowerShell:   hint("run", "shell"),
  Read:         hint("read", "read"),
  Write:        hint("write", "write"),
  Edit:         hint("edit", "edit"),
  MultiEdit:    hint("edit", "edit"),
  NotebookEdit: hint("edit", "edit"),
  Glob:         hint("find", "search"),
  Grep:         hint("search", "search"),
  Task:         hint("delegate", "delegate"),
  Agent:        hint("delegate", "delegate"),
  WebFetch:     hint("fetch", "web"),
  WebSearch:    hint("webSearch", "web"),
  TodoWrite:    { label: "TODO", shape: "generic" },
  mcp__host__present:    hint("present", "generic"),
  mcp__ply__present:     hint("present", "generic"),
  mcp__host__set_status: hint("status", "generic"),
  mcp__host__set_title:  hint("title", "generic"),
  mcp__host__fork:       hint("fork", "generic"),
};

// ---------------------------------------------------------------- host ツール
// すべて「AI が人間と同じことをする」ための口（設計メモ 2.2）。
// 人間の操作（server.mjs のコマンド）と同じ store・同じイベントを通る。

/**
 * ctx = { sessionId, emit(event), locale }
 * sessionId は新規セッションだと init メッセージまで確定しないので、
 * ctx を書き換えられるオブジェクトとして渡す（runTurn が差し替える）。
 * 説明・引数の説明・返り値はエージェントが読むので、会話の言語（ctx.locale）で引く（agent 名前空間）
 * api は読み込んだ SDK（createSdkMcpServer・tool）
 */
export function buildToolServer(ctx,{ createSdkMcpServer, tool }) {
  // 応答は CLI の stdin を通る。走っている間は入力を閉じさせない（claude-background.mjs）。
  const hosted = (name, handler) => (args) => {
    const work = ctx.hostCalls ? ctx.hostCalls.run(name, () => handler(args)) : handler(args);
    return work;
  };
  return createSdkMcpServer({
    name: "host",
    version: "0.0.0",
    tools: [
      tool(
        "set_status",
        agentT(ctx.locale, 'host.setStatus.description'),
        {
          status: z.string().describe(agentT(ctx.locale, 'host.setStatus.status')),
          reason: z.string().optional().describe(agentT(ctx.locale, 'host.setStatus.reason')),
          icon: z.string().optional().describe(agentT(ctx.locale, 'host.setStatus.icon')),
        },
        hosted("mcp__host__set_status", async (args) => {
          const sessionId = ctx.hostSessionId ?? ctx.sessionId;
          if (!sessionId) return { isError: true, content: [{ type: "text", text: agentT(ctx.locale, 'host.sessionPending') }] };
          await ctx.hostInvoke('sessions.setStatus', { sessionId, ...args });
          return { content: [{ type: "text", text: agentT(ctx.locale, 'host.setStatus.done', { status: args.status }) }] };
        }),
      ),

      tool(
        "set_title",
        agentT(ctx.locale, 'host.setTitle.description'),
        {
          title: z.string(),
          reason: z.string().optional().describe(agentT(ctx.locale, 'host.setTitle.reason')),
        },
        hosted("mcp__host__set_title", async (args) => {
          const sessionId = ctx.hostSessionId ?? ctx.sessionId;
          if (!sessionId) return { isError: true, content: [{ type: "text", text: agentT(ctx.locale, 'host.sessionPending') }] };
          await ctx.hostInvoke('sessions.setTitle', { sessionId, ...args });
          return { content: [{ type: "text", text: agentT(ctx.locale, 'host.setTitle.done', { title: args.title }) }] };
        }),
      ),

      tool(
        "fork",
        agentT(ctx.locale, 'host.fork.description'),
        {
          title: z.string().optional().describe(agentT(ctx.locale, 'host.fork.title')),
          reason: z.string().optional().describe(agentT(ctx.locale, 'host.fork.reason')),
        },
        hosted("mcp__host__fork", async (args) => {
          const sessionId = ctx.hostSessionId ?? ctx.sessionId;
          if (!sessionId) return { isError: true, content: [{ type: "text", text: agentT(ctx.locale, 'host.sessionPending') }] };
          const { sessionId: child } = await ctx.hostInvoke('sessions.fork', { sessionId, ...args });
          return { content: [{ type: "text", text: agentT(ctx.locale, 'host.fork.done', { sessionId: child }) }] };
        }),
      ),
    ],
  });
}

/** 同梱の Claude Code CLI が読むプロンプトキャッシュの TTL（"5m" | "1h"）。未指定の既定は、サブスクが枠内なら 1 時間・API キーなら 5 分 */
export const PROMPT_CACHE_TTL_ENV = 'CLAUDE_CODE_PROMPT_CACHE_TTL';
/** 委譲の子に渡すプロンプトキャッシュの TTL（理由は claudeExtraEnv のコメント） */
export const DELEGATED_CHILD_PROMPT_CACHE_TTL = '5m';

/**
 * 委譲の子（Claude）に使わせない組み込みの道具。定義だけで約 12,300 トークンあり、子の最初のリクエストを膨らませる。
 * Workflow は子が更に多段のエージェントを組む道具、ScheduleWakeup は /loop 用、ReportFindings は code-review 用、ListAgents は SendMessage の宛先の一覧で、
 * いずれも子の仕事（依頼元へ結果を返す）には要らない。AskUserQuestion・Agent・Bash・PowerShell は残す。
 */
export const DELEGATED_CHILD_DISALLOWED_TOOLS = ['Workflow', 'ScheduleWakeup', 'ReportFindings', 'ListAgents'];
/** エージェントのシェルのツールを切る会話で外すもの（pleiad_shell だけにする）。TOOL_HINTS の shape: 'shell'（記述の shellTools と同じ名前） */
export const NATIVE_SHELL_TOOLS = Object.freeze(Object.keys(TOOL_HINTS).filter((name) => TOOL_HINTS[name].shape === 'shell'));

/**
 * 読み取り専用のフォルダーの deny ルール。Claude Code の `Edit(...)` は Edit・Write・NotebookEdit などファイルを書き換える道具に掛かる。
 * パスは `//` で始めるとファイルシステムの根からの絶対パス。Windows は 'C:\a\b' を '//c/a/b' にそろえる（Claude Code の照合の形）
 */
export function readOnlyDenyRules(roots) {
  return roots.map((root) => {
    const p = String(root).replace(/[\\]/g, '/').replace(/\/+$/, '');
    const drive = /^([A-Za-z]):(\/.*)?$/.exec(p);
    return `Edit(/${drive ? `/${drive[1].toLowerCase()}${drive[2] ?? ''}` : p}/**)`;
  });
}

// ---------------------------------------------------------------- 承認

/**
 * SDK の canUseTool を、バックエンド非依存の askPermission に橋渡しする。
 *
 * askPermission({ toolName, input, sessionId, toolUseID, title, signal, canAlways, kind, questions })
 *   -> Promise<{ allow, always?, message?, answers?, annotations?, response? }>
 *
 * 「常に許可」の候補（options.suggestions）は SDK 固有の構造なので**外に出さない**。
 * host に渡すのは canAlways（選べるかどうか）だけで、中身はここに閉じる。
 * 回答（answers）を SDK の updatedInput へ戻すのもここの責務。
 *
 * 返事は CLI の stdin を通る。人の返答を待つ間は入力を閉じさせない（claude-background.mjs）。
 */
function makeCanUseTool(ctx, askPermission) {
  return async (toolName, input, options) =>
    // i18n-ignore: サーバーのログにだけ出る名前（claude-background.mjs の createHostCalls）
    ctx.hostCalls ? ctx.hostCalls.run(`${toolName} の承認`, () => decidePermission(ctx, askPermission, toolName, input, options))
      : decidePermission(ctx, askPermission, toolName, input, options);
}

// deny の理由はツールの結果としてエージェントに返る（画面のツールの結果にも出る）。会話の言語（ctx.locale）で
async function decidePermission(ctx, askPermission, toolName, input, options) {
  const normalizedTool = normalizeLegacyToolName(toolName);
  if (AUTO_ALLOW.has(normalizedTool)) return { behavior: "allow", updatedInput: input };
  // コンピューターの操作はツールごとに聞かない。アプリ単位の承認は橋（core/computer-bridge.mjs）の中で行う
  if (isComputerTool(normalizedTool)) return { behavior: "allow", updatedInput: input };
  // pleiad_browser も聞かない。サイトの利用の確認は中継が行う
  if (typeof normalizedTool === "string" && normalizedTool.startsWith(`mcp__${BROWSER_SERVER}__`)) return { behavior: "allow", updatedInput: input };
  // 操作の一覧（pleiad_control）も聞かない。権限と承認は registry.invoke が会話の承認モードで決める
  if (typeof normalizedTool === "string" && normalizedTool.startsWith(`mcp__${CONTROL_SERVER}__`)) return { behavior: "allow", updatedInput: input };
  // pleiad_shell も聞かない。承認は橋（core/shell-bridge.mjs）が会話の承認モードで決める（二重に聞かない）
  if (typeof normalizedTool === "string" && normalizedTool.startsWith(`mcp__${SHELL_SERVER}__`)) return { behavior: "allow", updatedInput: input };

  if (typeof askPermission !== "function") {
    return { behavior: "deny", message: agentT(ctx.locale, 'approval.noHandler', { tool: toolName }) };
  }

  const isQuestion = toolName === QUESTION_TOOL && Array.isArray(input?.questions);
  const canAlways = Array.isArray(options?.suggestions) && options.suggestions.length > 0;

  let answer;
  try {
    answer = await askPermission({
      toolName,
      input,
      sessionId: ctx.sessionId,
      // 以下は承認 UI を読みやすくするための添え物。無くても判断はできる。
      toolUseID: options?.toolUseID ?? null,
      title: options?.title ?? null,
      signal: options?.signal,
      canAlways,
      kind: isQuestion ? "question" : "tool",
      // 質問の形は docs/specs/host.md。AskUserQuestion の入力がそのまま正規形。
      questions: isQuestion ? input.questions : null,
    });
  } catch (err) {
    return { behavior: "deny", message: agentT(ctx.locale, 'approval.failed', { error: String(err?.message ?? err) }) };
  }

  if (!answer?.allow) {
    return { behavior: "deny", message: answer?.message || agentT(ctx.locale, 'approval.notAllowed') };
  }

  // AskUserQuestion のように、承認そのものではなく**回答**を運ぶツールがある。
  // host は正規形（answers など）で返してくるので、ここで SDK の updatedInput へ戻す。
  // 複数選択の回答は配列で届くことがあるが、SDK の出力仕様はカンマ区切りの文字列なので結合する
  const extra = {
    ...(answer.answers ? { answers: Object.fromEntries(Object.entries(answer.answers).map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : v])) } : {}),
    ...(answer.annotations ? { annotations: answer.annotations } : {}),
    ...(answer.response ? { response: answer.response } : {}),
  };
  const nextInput = Object.keys(extra).length ? { ...(input ?? {}), ...extra } : input;

  // 「常に許可」を選んだときだけ、SDK が出した候補をそのまま返す。
  // 候補は SDK が組み立てたものをそのまま使う（こちらで作らない）。
  return answer.always && canAlways
    ? { behavior: "allow", updatedInput: nextInput, updatedPermissions: options.suggestions }
    : { behavior: "allow", updatedInput: nextInput };
}

// ---------------------------------------------------------------- backend

/** SDKSessionInfo -> バックエンド共通のセッション行 */
function toRow(s) {
  if (!s?.sessionId) return null;
  return {
    sessionId: s.sessionId,
    // 3段のフォールバックは Claude Code の概念（自動生成 summary / 最初のプロンプト）。
    // 見つからなければ null を返し、sidecar の title に譲る。
    // customTitle は人が付けた題なのでそのまま。summary・firstPrompt は最初の発言の本文そのものであることがあるので、題の形にする（core/prompt-title.mjs）
    title: s.customTitle ?? (promptTitle(s.summary ?? s.firstPrompt) || null),
    cwd: s.cwd ?? null,
    createdAt: s.createdAt ?? null,
    lastModified: s.lastModified ?? null,
    tag: s.tag ?? null,
  };
}

// 会話の一覧の使い回し。SDK が読む置き場は process.env.CLAUDE_CONFIG_DIR（なければ ~/.claude）の projects なので、印も同じ所を呼ぶたびに引く
const nativeListMemo = createNativeListMemo({
  stamp: () => projectsStamp(path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects')),
});

// 会話の作成元は記録の先頭の entrypoint（core/external-origin.mjs）。置き場は SDK と同じ projects
const claudeOrigins = createClaudeOrigins({ projects: () => transcriptSource.projects() });

const SAFE_ID = /^[A-Za-z0-9_-]+$/;
const subagentFiles = new Map();   // "sessionId/agentId" -> transcript のパス。置き場は変わらない
const subagentReads = new Map();   // "sessionId/agentId" -> { stamp, size, ino, dev, head, tail, tailStart, windowStart, window, parser, version, bytes }。running の配信が 4 秒ごとに読みに来る
const subagentBusy = new Map();    // "sessionId/agentId" -> 直列化のための promise。差分の追記状態を並行に触らない
const SUBAGENT_CACHE_BYTES = 64 * 1024 * 1024;   // 蒸留した行で数える保持量の上限
let subagentBytes = 0;
const dropSubagent = (key) => {
  const s = subagentReads.get(key);
  if (s) { subagentBytes -= s.bytes; subagentReads.delete(key); }
};

/**
 * サブエージェントの transcript を自分で読む。SDK の getSubagentMessages は最後の 1 件しか返さない
 * （claude-normalize.mjs の subagentEntries）。見つからなければ null（呼び出し側が SDK へ落とす）。
 * 置き場は組み立てず、projects の下を探す。
 * 追記しかない版は、親の transcript と同じく窓を照合して差分だけを読む（claude-transcript.mjs）。
 */
async function readSubagentEntries(sessionId, agentId, { limit = 0 } = {}) {
  if (!SAFE_ID.test(String(sessionId ?? "")) || !SAFE_ID.test(String(agentId ?? ""))) return null;
  const key = `${sessionId}/${agentId}`;
  return serialSubagent(key, () => readSubagentEntriesNow(sessionId, agentId, key, { limit }));
}

/** 同じ子の読みを直列にする（差分の追記状態を並行に触らない） */
function serialSubagent(key, work) {
  const prev = subagentBusy.get(key) ?? Promise.resolve();
  const run = prev.then(work, work);
  const marker = run.catch(() => {});
  subagentBusy.set(key, marker);
  marker.finally(() => { if (subagentBusy.get(key) === marker) subagentBusy.delete(key); });
  return run;
}

// 実行中一覧（runningWork）が 4 秒ごとに聞く、子の要約で数える行。getSubagentMessages(limit 200) と同じ窓
const SUBAGENT_SUMMARY_LIMIT = 200;

/**
 * 子の要約 { messages, said, lastAt, model }。実行中一覧が使うのはこの 4 つだけなので、
 * 蒸留した行のまま数え、大きい行をディスクから読み直さない（tool_use の name と thinking の頭は蒸留でも残る）。
 * 記録が変わっていなければ前の要約を返す。読めなければ null（呼び出し側が getSubagentMessages へ落とす）
 */
async function readSubagentSummary(sessionId, agentId) {
  if (!SAFE_ID.test(String(sessionId ?? "")) || !SAFE_ID.test(String(agentId ?? ""))) return null;
  const key = `${sessionId}/${agentId}`;
  return serialSubagent(key, async () => {
    try {
      const state = await loadSubagentState(sessionId, agentId, key);
      if (!state) return null;
      if (state.summary?.stamp === state.stamp) return state.summary.value;
      const msgs = transcriptToMessages(state.parser.finish({ limit: SUBAGENT_SUMMARY_LIMIT }), { includeNested: true });
      const value = { messages: msgs.length, said: msgs.map((m) => m.text).find(Boolean)?.slice(0, 120) ?? null,
        lastAt: msgs.at(-1)?.at ?? null, model: msgs.findLast((m) => m.model)?.model ?? null };
      state.summary = { stamp: state.stamp, value };
      return value;
    } catch {
      subagentFiles.delete(key);
      dropSubagent(key);
      return null;
    }
  });
}

/** 子の transcript を見つけ、差分を読んで解釈器の状態を返す。見つからなければ null。読めなければ throw */
async function loadSubagentState(sessionId, agentId, key) {
  if (!subagentFiles.has(key)) {
    const projects = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "projects");
    for (const dir of await fs.readdir(projects)) {
      const base = path.join(projects, dir, sessionId, "subagents");
      // 孫のエージェントは subagents/<親>/ の下に入る
      const found = (await fs.readdir(base, { recursive: true }).catch(() => []))
        .find((f) => path.basename(f) === `agent-${agentId}.jsonl`);
      if (found) { subagentFiles.set(key, path.join(base, found)); break; }
    }
  }
  const file = subagentFiles.get(key);
  if (!file) return null;
  const stat = await fs.stat(file);
  const stamp = `${stat.mtimeMs}:${stat.size}`;
  let state = subagentReads.get(key);
  if (state?.stamp !== stamp) {
    const delta = await readAppendedText(fs, file, stat, state);
    if (delta && feedAppended(state.parser,
        delta.chunk.subarray(state.tailStart - state.windowStart), state.tailStart)) {
      Object.assign(state, trackTailAfterAppend(state, stat.size, delta.chunk, state.parser.tail), { stamp, size: stat.size });
      subagentBytes += state.parser.kept - state.bytes;
      state.bytes = state.parser.kept;
      subagentReads.delete(key);
      subagentReads.set(key, state);
      while (subagentReads.size && (subagentReads.size > 24 || subagentBytes > SUBAGENT_CACHE_BYTES)) {
        dropSubagent(subagentReads.keys().next().value);   // 追記で育っても上限を守る
      }
    } else {
      dropSubagent(key);
      const buf = await fs.readFile(file);
      // 行の解釈は区切ってイベントループへ返す。版と形の検査は解釈器が feed で畳み込む
      const parser = createSubagentParser();
      await feedBufferLines(parser, buf);
      if (parser.invalid) await recordBackendShapeMismatch({ dataDir: store.dataDir, backend: 'claude', kind: 'subagent-shape', detectedVersion: parser.version });
      state = { file, stamp, size: stat.size, ino: stat.ino, dev: stat.dev,
        head: trackHead(buf), ...trackTail(buf), parser, version: parser.version, bytes: parser.kept };
      subagentReads.set(key, state);
      subagentBytes += parser.kept;
      while (subagentReads.size && (subagentReads.size > 24 || subagentBytes > SUBAGENT_CACHE_BYTES)) {
        dropSubagent(subagentReads.keys().next().value);   // 古いものから捨てる
      }
    }
  }
  return state;
}

async function readSubagentEntriesNow(sessionId, agentId, key, { limit }) {
  try {
    const state = await loadSubagentState(sessionId, agentId, key);
    if (!state) return null;
    const file = state.file;
    const metaText = await fs.readFile(file.replace(/\.jsonl$/, ".meta.json"), "utf8").catch(() => null);
    let meta = null;
    if (metaText !== null) {
      try { meta = JSON.parse(metaText); } catch {}
    }
    if (typeof meta?.toolUseId !== 'string') await recordBackendShapeMismatch({ dataDir: store.dataDir, backend: 'claude', kind: 'subagent-meta', detectedVersion: state.version });
    const toolUseId = typeof meta?.toolUseId === "string" ? meta.toolUseId : null;
    const raw = state.parser.finish({ toolUseId, limit });
    // 蒸留した message を行から読み直して戻す。途中で差し替わっていたら読めなかった扱い（SDK へ落とす）
    if (await hydrateSlim(fs, file, raw, state.parser.slimIndex) < 0) { dropSubagent(key); return null; }
    if (slimLeak(raw)) {
      // 蒸留形が返り値に残る版 → 蒸留せず全部読み直して返す。記録には載せない
      dropSubagent(key);
      await recordBackendShapeMismatch({ dataDir: store.dataDir, backend: 'claude', kind: 'subagent-slim-leak', detectedVersion: state.version });
      const buf = await fs.readFile(file);
      const whole = createSubagentParser();
      await feedBufferLines(whole, buf, { offsets: false });
      return whole.finish({ toolUseId, limit });
    }
    return raw;
  } catch {
    if (subagentFiles.has(key)) await recordBackendShapeMismatch({ dataDir: store.dataDir, backend: 'claude', kind: 'subagent-unreadable', detectedVersion: null });
    subagentFiles.delete(key);
    dropSubagent(key);
    return null;
  }
}

// パスは cwd から組み立てず projects の下で探す。SDK の選別は sessionStore に解析済みの行を渡す。
const transcriptSource = {
  projects: () => path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects'),
  // 圧縮の区切りをまたいで親をつなぎ直してから選ばせる（圧縮の前の返答も返す。stitchCompactions）
  selectMessages: async (sessionId, entries) => {
    const stitched = stitchCompactions(entries);
    return (await loadClaudeSdk()).getSessionMessages(sessionId, {
      sessionStore: { load: async () => stitched, append: async () => { throw new Error('Read-only transcript'); } },
    });
  },
};
const reportTranscriptUnreadable = () => recordBackendShapeMismatch({ dataDir: store.dataDir, backend: 'claude', kind: 'transcript-unreadable', detectedVersion: null });
// resume の前の有無の確認は毎ターン走るので、見つかった transcript の場所だけ覚える（本文は読まない。無いときは毎回探す）
const transcriptFileCache = new Map();
const rememberTranscriptFile = (key, file) => {
  transcriptFileCache.delete(key);
  transcriptFileCache.set(key, file);
  if (transcriptFileCache.size > 128) transcriptFileCache.delete(transcriptFileCache.keys().next().value);
};
const readSessionTranscript = createTranscriptReader({
  ...transcriptSource,
  onUnreadable: reportTranscriptUnreadable,
  onSlimLeak: (version) => recordBackendShapeMismatch({ dataDir: store.dataDir, backend: 'claude', kind: 'transcript-slim-leak', detectedVersion: version }),
});

export function createClaudeSearchReader() {
  const read = createTranscriptReader({ ...transcriptSource, verifyAppend: true });
  return (id, options) => readClaudeMessages(id, options, read);
}

async function readClaudeMessages(id, options, read, report = false) {
  const timing = options?.timing;
  const reading = performance.now();
  const snapshot = await read(id, timing);
  timing?.('claude.snapshot', performance.now() - reading);
  const cloning = performance.now();
  const entries = snapshot?.entries ? structuredClone(snapshot.entries) : await loadClaudeSdk().then(api => api.getSessionMessages(id)).catch(() => []);
  timing?.('claude.clone', performance.now() - cloning);
  if (report && snapshot?.invalidQueued) await recordBackendShapeMismatch({ dataDir: store.dataDir, backend: 'claude', kind: 'transcript-shape', detectedVersion: snapshot.version });
  const { rows = [], followUps = null, marks = null } = snapshot ?? {};
  const converting = performance.now();
  const converted = transcriptToMessages(mergeQueuedCommands(entries, rows), { ...options, followUps });
  timing?.('claude.convert', performance.now() - converting);
  const classifying = performance.now();
  const classified = classifySystemMessages(converted, marks);
  timing?.('claude.classify', performance.now() - classifying);
  return classified;
}

/**
 * ターン開始時点の使用量の累計（transcript の最後の cost-state）。result の累計から引いてターンの分にする（claude-cost-state.mjs）。
 * 新しい会話は 0。置き場は projects の下を順に探す。
 * null は「分からない」（見つからない・読めない・形が違う）で、そのターンの記録は数値を null にする（数えすぎを防ぐ）
 */
async function readCostBase(sessionId) {
  if (!sessionId) return ZERO_COST;
  if (!SAFE_ID.test(String(sessionId))) return null;
  let read = null;
  try {
    const projects = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "projects");
    for (const dir of await fs.readdir(projects)) {
      try { read = await readCostState(path.join(projects, dir, `${sessionId}.jsonl`)); break; }
      catch (error) { if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') throw error; }
    }
  } catch {
    await recordBackendShapeMismatch({ dataDir: store.dataDir, backend: 'claude', kind: 'transcript-unreadable', detectedVersion: null });
    return null;
  }
  if (!read) return null;
  const { cost, mismatch } = decideCostBase(read);
  if (mismatch) await recordBackendShapeMismatch({ dataDir: store.dataDir, backend: 'claude', kind: mismatch, detectedVersion: read.version });
  return cost;
}

// 走っているターンの query。停止ボタン（stopBackground -> Query.stopTask）はターンの外から来るので、
// 会話 id から引けるようにしておく。ターンが終わったら必ず外す（finally）。
// SDK の options には `perTaskStopAffordance` があるが**宣言しない**。宣言すると中断（interrupt）が
// バックグラウンドのタスクを見逃すようになる（sdk.d.ts）。停止は 1 本ずつ、中断はターンごと、で分けたまま置く。
const liveQueries = new Map();   // sessionId -> Query
// 同じ鍵で、そのターンの tracker。裏のコマンドの詳細（getBackgroundTask）がコマンド・状態・時刻を引く。外すのも同じ所（finally）
const liveTrackers = new Map();  // sessionId -> tracker

// サブエージェントの状態（getSubagentState）。**Claude のネイティブ id** -> そのターンの tracker。
// 状態はターンの中で流れる SDK メッセージ（task_* と委譲ツールの結果）からしか取らない。
// 4 秒ごとの runningWork から親 transcript を読むと、走っている間は mtime が毎回変わって最悪 9MB を読み直すことになる。
// ターンが終わっても外さない（終わり際の配信が状態を引ける）。次のターンが同じ会話の分を置き換える
const turnTrackers = new Map();

// SDK が自分で処理して、ループへ流さない行（control_* と keep_alive・transcript_mirror。sdk.mjs の readMessages）。付け直しの記録の読み直しでも飛ばす
const SDK_CONSUMED = new Set(["control_request", "control_response", "control_cancel_request", "keep_alive", "transcript_mirror"]);
/**
 * 上限の印を重ねる。分かっている解除時刻と枠は、後から来た分からない印で消さない。
 * 範囲（scope）は枠に付くので、枠が分かる印が来たらその印の範囲にする
 */
export function mergeLimit(prev, ev) {
  const window = ev.window ?? prev?.window ?? null;
  return { resetsAt: ev.resetsAt ?? prev?.resetsAt ?? null, window, scope: (ev.window != null ? ev.scope : prev?.scope) ?? null };
}
const limitFields = (limit) => ({ resetsAt: limit.resetsAt, window: limit.window, ...(limit.scope ? { scope: limit.scope } : {}) });
const parseLine = (line) => { try { const m = JSON.parse(line); return m && typeof m === "object" ? m : null; } catch { return null; } };

function restoredSteers(steers) {
  return (Array.isArray(steers) ? steers : []).filter((p) => typeof p?.uuid === "string" && p.uuid)
    .map((p) => ({ id: typeof p.id === "string" ? p.id : null, uuid: p.uuid, text: null, hash: typeof p.hash === "string" ? p.hash : null, sawResult: Boolean(p.sawResult) }));
}

/**
 * 内部呼出しで管理層の hooks を止められないなら、その理由を返す（止められる・管理層が無いなら null）。
 * SDK の resolveSettings は CLI を起こさずに実効の設定を読む。管理層に hooks が 1 つでもあれば、
 * managedSettings の disableAllHooks では消えない（管理ポリシーは迂回しない）。読めないときも始めない（fail-closed）。
 * 管理設定はあとから変わりうるので、結果は覚えず、呼出しのたびに実効値を確かめる。
 */
async function managedHooksBlockReason(sdk, cwd) {
  try {
    if (typeof sdk?.resolveSettings !== 'function') throw new Error('resolveSettings is unavailable');
    const resolved = await sdk.resolveSettings({ ...(cwd ? { cwd } : {}), settingSources: [], managedSettings: { disableAllHooks: true } });
    if (!Array.isArray(resolved?.sources)) throw new Error('resolveSettings returned no sources');
    const managedSources = resolved.sources.filter((s) => s?.source === 'managed');
    // policyHelper が管理設定を注入する構成では、その結果（hooks を含みうる）を resolveSettings が実行しない。
    // 読めたつもりで通さず、検証できないものとして内部呼出しを止める
    if (managedSources.some((s) => s.settings?.policyHelper || s.policyOrigin === 'helper'))
      return 'internal call: managed policyHelper cannot be verified';
    const managed = managedSources.map((s) => s.settings ?? {});
    const hasHooks = managed.some((settings) => {
      const hooks = settings.hooks;
      if (!hooks || typeof hooks !== 'object') return false;
      return Object.values(hooks).some((v) => Array.isArray(v) ? v.length > 0 : Boolean(v) && typeof v === 'object' && Object.keys(v).length > 0);
    });
    return hasHooks ? 'internal call: managed hooks cannot be disabled' : null;
  } catch (e) {
    return `internal call: could not verify managed hooks: ${String(e?.message ?? e)}`;
  }
}

export const backend = {
  // 登録したアカウントがあれば、アカウントごとに見出しを付けて返す（server が accounts を解いて渡す）
  usage: ({ accounts, loginLabel, skip } = {}) => readClaudeAccountsUsage({ accounts, loginLabel, skip }),
  id: "claude",
  label: "Claude Code",
  get description() { return t("claude.description"); },

  // 能力の印と性質は core/backends/agent-marks.mjs（公開文書も同じデータから作る）
  capabilities: CAPABILITY_STATES.claude,
  traits: AGENT_TRAITS.claude,
  // Pleiad の外で作った会話を、一覧の読み込みの範囲を広げて読み足せる（core/session-list.mjs。作成元の印は originOf / 行の origin）
  listsExternal: true,

  // 親側の Task の説明を拾ってサブエージェントの見出しにする（server.mjs）。
  // ツール名はバックエンドごとに違うので、ここで宣言する。
  subagentTools: ["Task", "Agent"],

  auth: claudeAuth,
  // 使っている claude の実行ファイルと版（設定の Claude の行の名前の下。版は説明にだけ出す）。版は実体ごとに 1 回だけ聞く（claude-held.mjs）
  async cliInfo() {
    let exe; try { exe = sdk.executable(); } catch { return null; }
    return { path: exe, version: await cliVersion(exe) };
  },
  // SDK の取得（配布物は SDK を持たず、初めて要るときに npm から取る。core/claude-sdk.mjs）。設定の Claude の行と ops が使う
  sdk: { status: () => claudeSdkStatus(), ensure: (options) => ensureClaudeSdk(options), onChange: (fn) => onClaudeSdkChange(fn), maintain: () => startClaudeSdkMaintenance() },
  toolHints: TOOL_HINTS,

  modes: () => MODES,
  models: (cwd, { refresh = false, passive = false } = {}) => claudeModels(cwd, { refresh, passive }),
  warmModels: (cwd) => warmCatalog(cwd),
  forAccount: (account) => account?.id ? makeScopedBackend(account) : backend,
  invalidateModels: (accountId) => invalidateCatalog(accountId),
  onModelsChanged: (listener) => onCatalogChange(listener),
  // server の共通の確かめ（一覧の確認 → 取り直し）のあと、それでも無いときの最後の判断:
  // 一覧を 1 度も取れていない間（未ログイン・取得が失敗し続けている）は、形の良い id を断らない
  // （使えるかは CLI が確かめる。固定の一覧に無い新しいモデル・保存済みの id を「一覧に無い」で消さない。
  // 一覧が取れたあとは共通側の結果どおり。antigravity の validModel と同じ形）
  validModel: (model) => validClaudeModel(model),
  // 明示して渡された名前（claude-sonnet-5-5 など）を一覧の id に当てる。当たらなければ null
  // （呼び手はそのまま送る。一覧に無い名前を系統名へ縮めない —— 指す版は CLI が決めるので、別の版で走ることがあった）
  matchModel: (name, cwd, opts) => matchClaude(name, cwd, null, opts),

  // ---- 実行 ---------------------------------------------------------------

  /**
   * 1ターン回す。正規化イベントだけを emit する（生の SDK メッセージは外に出さない）。
   * 新規セッションは走り出すまで id が無いので、確定した時点で `session` イベントを出す。
   */
  // adopt は付け直し（{ source, card }。adoptTurn だけが渡す）。無ければ普通のターン（保持役に載せるかは claude-held.mjs の heldPlan が決める）
  async runTurn(turnArgs, adopt = null) {
    const { prompt, sessionId, cwd, mode, model, effort, emit, onPromptDelivered, askPermission, signal, control, hostSessionId, hostBackend, hostInvoke, visualizeInstructions, browserEnv, browserInstructions, browserRuntime = null, delegatedChild = false, contextRuntime, agentRuntime, computerRuntime = null, controlRuntime = null, shellRuntime = null, hooksRuntime = null, secretsRuntime = null, connectorsEnv = null, connectors = null, endpoint = null, autoCompactWindow = null, locale, compact, shellAppends = [], notes = [], botInstructions = null, botFolders = null, rewind = null, promptSuggestions = false } = turnArgs;
    // SDK を読む（配布物で初めてなら、同意があればここで取る。core/claude-sdk.mjs）。読めなければプロンプトを渡す前の失敗にする
    // （送信待ちが「失敗」に戻り、取った後に再送できる）。同意が無ければ、画面に取得の案内を出させる
    let api;
    try { api = await loadClaudeSdk({ fetch: true }); }
    catch (err) {
      if (isClaudeSdkMissing(err) && !err.kind) requestClaudeSdkConsent();
      throw undelivered(err);
    }
    const query = sdk.query ?? api.query;
    // locale は会話の言語（host ツールの説明と承認の deny の理由。core/server.mjs が会話ごとに決めて渡す）
    const ctx = { sessionId: sessionId ?? null, emit, hostSessionId, hostBackend, hostInvoke, locale };
    // このターンで呼んだ pleiad_computer の tool_use の id。tool_result に名前は載らないので、印の行を読むのはこの id の結果だけにする
    const computerIds = new Set();
    let releaseContext;
    const readyContext = new Promise(resolve => { releaseContext = resolve; });
    const userMessage = (text) => ({ type: 'user', session_id: ctx.sessionId ?? '', parent_tool_use_id: null, message: { role: 'user', content: String(text ?? '') } });

    // 入力（CLI の stdin）は開けたままにする。文字列のプロンプトや 1 件で終わる generator だと、
    // SDK は最初の result の直後に stdin を閉じる。閉じた CLI はバックグラウンドの subagent を
    // 待つが、待つのは CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS（既定 600 秒）までで、超えると殺して終わる。
    // 開けておけば、裏で走っている間も途中送信（control.steer）を main に届けられる。
    // 閉じるのは tracker.canCloseInput() が揃ったとき（claude-background.mjs）と中断のときだけ。
    const tracker = createTurnTracker();
    const activeConnectorsEnv = connectorsEnv;
    const ownDir = connectors?.identity === OWN_DIR || adopt?.card.connectorsMode === OWN_DIR;
    // 専用フォルダのログインで CLI が断られたとき、macOS で項目が有れば鍵束を開けなかった（ロック中など）とみて keychain の失敗にする
    // （server は connectorsError があれば期限切れの印を付けない）。それ以外は null
    const ownDirAuthFailure = async () => ownDir && typeof connectors?.authFailure === 'function'
      ? await connectors.authFailure().catch(() => null) : null;
    let resumeTarget = sessionId;
    let promptDeliveredOnce = false;
    let input = createInputQueue();
    // プロンプトを CLI へ渡したか。渡す前の失敗（ネイティブの指示・MCP を止められないなど）は undelivered を付けて投げる
    let promptSent = Boolean(adopt);
    async function* promptStream() {
      // 付け直し（2c）は発言を送らない（旧サーバーが渡し済み）。空の入力の流れで、途中送信だけを流す
      if (adopt) { yield* input; return; }
      if (contextRuntime) await readyContext;
      if (input.closed || signal?.signal?.aborted) return;       // 走り出す前に中断された
      promptSent = true;
      // 最初のプロンプトにも uuid を振る。transcript のその発言の id になり、追加指示の配送との対応を ID で引ける
      const promptUuid = randomUUID();
      if (!promptDeliveredOnce) {
        promptDeliveredOnce = true;
        onPromptDelivered?.(promptUuid);
      }
      // 入力欄の `!` の結果（CLI の `!` と同じ <bash-input> / <bash-stdout><bash-stderr> の 2 行）。
      // shouldQuery: false は返答を起こさずに transcript へ積み、次に query する user 行（このプロンプト）と合わせて渡す（sdk.d.ts の SDKUserMessage）
      for (const text of shellAppends) yield { ...userMessage(text), shouldQuery: false };
      // 中断の後に Pleiad が添える文（core/interrupt-stops.mjs）。人の発言とは別の text ブロックにし、本文は書き換えない
      if (notes.length) {
        const message = userMessage(prompt);
        message.message.content = [...notes, String(prompt ?? '')].map(text => ({ type: 'text', text }));
        yield { ...message, uuid: promptUuid };
      } else yield { ...userMessage(prompt), uuid: promptUuid };
      yield* input;
    }
    // host ツールの結果も承認の返事も、この入力（CLI の stdin）を通って CLI へ戻る。
    // 走っている間は閉じない。閉じた後に終わったものは届かないので、そのときは log に出す
    // （claude-background.mjs の注意書き）。
    let hostCalls;
    let closer;
    let sdkAbort;
    const resetInputChannel = () => {
      input = createInputQueue();
      hostCalls = createHostCalls();
      ctx.hostCalls = hostCalls;
      const curInput = input;
      const curHost = hostCalls;
      closer = createInputCloser({
        tracker,
        inflight: () => curHost.inflight,
        graceMs: sdk.resumeGraceMs,
        close: () => { curHost.markClosed(); curInput.close(); },
      });
      curHost.watch(() => closer.settle());   // 最後の応答が終わった時点でも閉じてよいか見直す
      sdkAbort = new AbortController();
    };
    resetInputChannel();
    const settleInput = () => closer.settle();
    const closeInput = () => closer.now();

    // Pleiad 自身が渡す MCP。MCP を Pleiad が担当するときの「ネイティブ MCP を止められたか」の確認でも、これらは除く
    // pleiad_computer はロックを最長 10 分待つ。HTTP の MCP は既定で 60 秒（と無通信 300 秒）で切れるので、timeout で両方を上げる（実測 2026-10-01）
    const runtimeServers = { host: buildToolServer(ctx, api), ...(agentRuntime ? { pleiad_agents: { type: "http", url: agentRuntime.url, headers: agentRuntime.headers } } : {}), ...(contextRuntime ? { pleiad_context: { type: 'http', url: contextRuntime.url, headers: contextRuntime.headers } } : {}),
      ...(computerRuntime ? { [COMPUTER_SERVER]: { type: 'http', url: computerRuntime.url, headers: computerRuntime.headers, timeout: COMPUTER_CALL_TIMEOUT_SEC * 1000 } } : {}),
      // エージェントのブラウザー操作（core/browser-bridge.mjs）。hand_to_user は人が戻すまで最長 BROWSER_WAIT_SLICE_MS（600 秒）待つので、pleiad_computer と同じ上限にする
      ...(browserRuntime ? { [BROWSER_SERVER]: { type: 'http', url: browserRuntime.url, headers: browserRuntime.headers, timeout: COMPUTER_CALL_TIMEOUT_SEC * 1000 } } : {}),
      // Pleiad の操作の一覧（core/ops/surfaces/control.mjs）。全会話に渡す
      // 承認が要る呼び出しも待たずに返るので、待ちの上限はほかの Pleiad の MCP と同じ既定
      ...(controlRuntime ? { [CONTROL_SERVER]: { type: 'http', url: controlRuntime.url, headers: controlRuntime.headers } } : {}),
      // Pleiad のシェルのツール（core/shell-bridge.mjs）。承認を待つ時間と run の待ちを足した分より、待ちの上限を長くする。
      // ネイティブのシェルを切った会話（nativeOff）では pleiad_shell が唯一のシェルなので、ツール検索の後ろに回さず最初から読み込む（alwaysLoad。
      // 後ろに回すと、スキーマを読む前に呼んで一度失敗する・検索の 1 手が増える。2026-11-25 の実測）。切っていない会話は今のまま（ネイティブの Bash がある）
      ...(shellRuntime ? { [SHELL_SERVER]: { type: 'http', url: shellRuntime.url, headers: shellRuntime.headers, timeout: CALL_TIMEOUT_MS, ...(shellRuntime.nativeOff ? { alwaysLoad: true } : {}) } } : {}) };
    // SDK がインプロセスで持つ sdk 型（host）と、CLI の設定に載るもの（HTTP。トークンを headers に持つ）に分ける。
    // mcpServers に入れたものは SDK が --mcp-config の JSON に直列化して argv に載せるので、
    // HTTP 系は 0600 のファイルに書き、--mcp-config にはパスだけを渡す（core/claude-mcp-file.mjs）
    const sdkServers = {}, httpServers = {};
    for (const [name, s] of Object.entries(runtimeServers)) (s && s.type === 'sdk' && s.instance ? sdkServers : httpServers)[name] = s;
    const computerInstructions = computerPrompt(computerRuntime, { locale, agent: 'claude' });
    // 互換の接続先（core/compat-endpoints.mjs）。env を組み替え（親の ANTHROPIC_* と OAuth トークンを外して接続先の値を入れる）、
    // 同じ値をフラグ設定のファイルにも書く（ユーザーの settings.json の env が options.env に勝つため。オブジェクトで渡すと argv にキーが載る）。
    // Pleiad の担当の設定（claudeContextOptions の settings）も同じファイルに入れる
    // Hooks を Pleiad がそろえる会話（hooksRuntime）は、ネイティブの hooks をフラグ設定の disableAllHooks で止め、登録をコールバックで渡す。
    // Hook × エージェントの一覧で止める行が無いターンは stopAll: false（ネイティブはそのまま動き、渡すものだけをコールバックで足す）
    const contextOptions = claudeContextOptions(contextRuntime, { compact: Boolean(compact), hooks: Boolean(hooksRuntime) && hooksRuntime.stopAll !== false, bot: Boolean(botInstructions) });
    const compactDiagnostic = compact ? createClaudeCompactDiagnostic() : null;
    // 付け直しは、旧サーバーが書いたファイルを札から引き継ぐ（CLI は起動のときだけ読む。ターンの終わりにこちらが消す）
    const flag = adopt ? adoptClaudeFlagSettings(store.dataDir, adopt.card.flag) : endpoint ? await writeClaudeFlagSettings(store.dataDir, endpoint, contextOptions.settings) : null;
    // 秘密情報と変数。CLI 本体の env には入れず、CLAUDE_ENV_FILE で Bash ツールのシェルにだけ渡す（core/claude-env-file.mjs）。
    // 付け直しは旧サーバーが書いたファイルを札から引き継ぐ（Bash の各コマンドの前に読まれるので、ターンの終わりまで消さない）
    let envFile = null, mcpFile = null;
    try {
      envFile = adopt ? adoptClaudeEnvFile(store.dataDir, adopt.card.envFile) : await writeClaudeEnvFile(store.dataDir, secretsRuntime?.env);
      if (control && !compact) {
        control.updateSecrets = vars => envFile ? envFile.update(vars) : Promise.resolve(false);
        // 準備中の変更・無停止の更新のあいだの変更も、起動／読み直しより先に反映する。
        { const env = await control.readSecretsEnv?.(); if (env) await control.updateSecrets(env); }   // 変わっていなければ null（読み直さない）
      }
      // HTTP の MCP の設定。付け直しは CLI が起動済みなので新たに書かず、旧サーバーのファイルを札から引き継ぐ
      mcpFile = adopt ? adoptClaudeMcpFile(store.dataDir, adopt.card.mcpFile) : await writeClaudeMcpFile(store.dataDir, httpServers);
    }
    catch (e) { if (!adopt) { await flag?.dispose(); await envFile?.dispose(); } throw undelivered(e); }
    const hide = text => redactSecret(text, endpoint?.key);
    // resume する前に読む（CLI はこの値を読み戻し、result はそこからの累計になる）。1 つの query の result は全部これから引く。
    // 付け直しは札の値（旧サーバーがターンの始まりに読んだもの。CLI が query の終わりに書く値を読み直すとずれる）
    const costBase = adopt ? (adopt.card.costBase ?? null) : await readCostBase(sessionId);

    // 保持役に載せるか（claude-held.mjs）。付け直しは、印から ack までを読み直した（下の再生）うえで、保持役の子の続きを SDK へ流す。
    // 子が終わっていれば（旧サーバーが読み終えないうちに CLI が終わった）query を作らず、記録だけで締める
    const mark = adopt ? adopt.source.state.marks?.[ADOPT_TURN_MARK] : null;
    const acked = adopt ? Math.max(mark - 1, adopt.source.state.acked ?? 0) : 0;
    const finished = Boolean(adopt) && adopt.source.state.alive === false;
    let executable = null;
    try { executable = sdk.executable(); } catch { /* 入っていない。下の query が伝える */ }
    let executableSelection = null;
    try { executableSelection = cliSelectionOf('claude'); } catch { /* 記録が無ければ自動の判定は付けない */ }
    const runningExecutable = executable ? {
      path: executable,
      version: executableSelection?.path && sameExecutablePath(executableSelection.path, executable) ? executableSelection.version ?? null : null,
      automatic: Boolean(executableSelection?.path && sameExecutablePath(executableSelection.path, executable) && executableSelection.automatic === true),
    } : null;
    const runningKey = {};
    let held = adopt ? (finished ? null : createHeldCli({ mode: 'adopt', source: adopt.source, from: acked + 1 }))
      : await heldPlan({ dataDir: store.dataDir, executable, compact: Boolean(compact) })
        .then(plan => plan && createHeldCli({ mode: 'spawn', client: plan.client, onSpawn: () => bindHolder() }));

    let q = null;
    // 裏のコマンドの停止ボタンはターンの外（WS の stopBackground）から来る。**Pleiad の会話 id**で引けるようにする
    // （バックエンドを乗り換えた会話では、Claude の id と会話 id が別物になる）
    const holdQuery = (id) => {
      const key = hostSessionId ?? id; if (key && q) { liveQueries.set(key, q); liveTrackers.set(key, tracker); }
      if (id) turnTrackers.set(id, tracker);   // getSubagentState はネイティブ id で来る（conversations.mjs が訳す）
    };

    // 途中送信。受け付けたら true。入力を閉じた後・中断後は false を返し、server はそのメッセージを
    // 今のターンが終わってから次のターンで送る（codex.mjs の control.steer と同じ約束）。
    //
    // priority "next" で流すと、**次のツール結果の区切り**で今のターンに折り込まれ、
    // そのターンの中で答える。実測（2026-09、CLI 2.1.273。temporary/steer-inline/）:
    //   - ツールを走らせている最中: その結果の直後に折り込まれ、同じターンで答える
    //   - 承認を待っている最中: 承認が返るまで待ち、返った区切りで同じターンに折り込まれる
    //   - 裏の作業を待って main が止まっている最中: 止まっていること自体が区切りになり、
    //     約 1.6 秒で折り込まれてすぐ答える（"later" と同じ速さ）
    // どの場面でも遅れないので、tracker の状態で priority を出し分けることはしない。
    // 区切りが来ないまま CLI の内部ターンが終わったとき（最後の本文を書いている最中に送ったとき）は、
    // CLI が待ち行列に溜まった分を**全部まとめて**次の内部ターンとして取り出す。Claude の Pleiad ターンは
    // query 全体なので（途中の result は heldResult で保留する）、その答えも**同じ Pleiad ターンの中**で流れる。
    //
    // 折り込まれた瞬間はストリームに合図が無い。`replay-user-messages`（options の extraArgs）を
    // 付けると、折り込みと同時に isReplay の user が流れるので、それと突き合わせて渡ったものを
    // userMessage.delivered として外へ出す（takeDelivered）。突き合わせは**毎回新しく振る uuid** が本命。
    // 本文だけで照合していたころは、まとめて取り出された分（本文が \n でつながった replay が 1 本だけ）を
    // 取りこぼし、答えが返っているのに「次の区切りで AI に渡します」が残った（実測 2026-09-23、CLI 2.1.280。
    // uuid を付けたフレームだけ、メンバーごとの replay が出る）。uuid は CLI の重複除けにも効くので使い回さない。
    // uuid は interrupt({ cancelQueued }) で取り消された分を知るのにも使う（stopTurn）
    // 付け直しは札の控え（本文の代わりにハッシュ。uuid で突き合わせ、uuid の無い echo はハッシュで当てる）から作り直す
    const pendingSteers = adopt ? restoredSteers(adopt.card.steers) : [];   // { id, uuid, text, hash, sawResult } 流し込んだが、まだ折り込まれていないもの
    /**
     * 札のバックエンドの欄（保持役に載せたターンだけ。core/server.mjs の heldTurnCard が control.backendCard から読み、付け直す側の adoptTurn の card になる）。
     * 途中送信は本文を入れずハッシュにする（札の上限。core/turn-card.mjs と同じ）。裏の作業と main の状態（claude-background.mjs の tracker）は、
     * 印からの再生で作り直る（付け直し直後の background_tasks_changed が全量で置き換える）ので、再生に出ない流し込みの数（pushed）だけを置く
     */
    const backendCard = () => ({ held: true, costBase, flag: flag ? path.basename(flag.file) : null, envFile: envFile ? path.basename(envFile.file) : null, mcpFile: mcpFile ? path.basename(mcpFile.file) : null,
      ...(ownDir ? { connectorsMode: OWN_DIR } : {}),
      steers: pendingSteers.map(p => ({ id: p.id, uuid: p.uuid, hash: p.hash, sawResult: p.sawResult })), pushed: tracker.pending });
    // 札を保持役の子に置く口（server の touchCard が、札の中身が変わるたびに呼ぶ）。最初の 1 回は子を起こした直後・付け直した直後に置く。
    // intact は、付け直しに要る記録が保持役の上限で欠けていないか（server の更新の前の知らせと更新の門が見る。docs/specs/host.md）
    const bindHolder = () => {
      if (!control || !held?.source) return;
      control.holder = { label: card => held.source.client.label(held.id, card), intact: () => held.intact() };
      control.backendCard = backendCard;
      control.touch?.();
    };
    const openSteer = () => {
      if (!control) return;
      // 「渡った」合図を後から出せる。server はこれを見て、渡るまでを pending として画面に出す
      control.steerConfirms = true;
      control.steer = async (item) => {
        const text = String(item?.args?.prompt ?? "");
        if (input.closed || signal?.signal?.aborted) return false;
        // item.id（outbox の id）は UUID とは限らないので、CLI に渡す uuid は別に振る
        const uuid = randomUUID();
        pendingSteers.push({ id: item?.id ?? null, uuid, text, hash: promptHash(text), sawResult: false });
        if (!input.push({ ...userMessage(text), uuid, priority: "next" })) {
          pendingSteers.pop();
          return false;
        }   // CLI の既定と同じだが、既定が変わっても折り込みを保つ
        control.persistSteer?.();
        tracker.pushed();
        settleInput();   // 流し込んだ分がまだ手付かずなので、閉じる予約が出ていたら取り消す
        return true;
      };
      control.onReady?.();
    };

    const takeAt = (i) => pendingSteers.splice(i, 1)[0];   // { id, uuid, ... }。uuid がネイティブ履歴の行の id（nativeId）
    // 札から作り直した控えは本文を持たない（ハッシュで当てる）
    const sameText = (p, text) => p.text != null ? p.text === text : Boolean(p.hash) && p.hash === promptHash(text);
    /**
     * まとめて取り出された分の本文（メンバーの本文を \n でつないだもの）から、含まれる途中送信を取り出す。
     * 先頭から順に、覚えている順で当てはめる。最後まで当てはまったときだけ取り出す（途中で外れたら何もしない）
     */
    const takeMerged = (text) => {
      const hits = [];
      let pos = 0;
      for (let i = 0; i < pendingSteers.length && pos < text.length; i++) {
        const t = pendingSteers[i].text;
        if (!t || !text.startsWith(t, pos)) continue;
        const end = pos + t.length;
        if (end !== text.length && text[end] !== "\n") continue;
        hits.push(i);
        pos = end === text.length ? end : end + 1;
      }
      if (pos !== text.length || !hits.length) return [];
      return hits.reverse().map(takeAt).reverse();
    };
    /**
     * 折り込みの echo（isReplay の user）と、流し込んだ途中送信を突き合わせ、渡った分の id を返す。
     * 1. uuid で引く。まとめて取り出された分の replay は最後のメンバーの uuid を持ち、本文はつないだもの。
     *    前のメンバーは普通それぞれの uuid で先に来るが、来なかったときに備えて本文の残りからも拾う
     * 2. 本文の完全一致（uuid を返さない CLI への備え）
     * 3. 本文がつないだものなら、含まれる分をまとめて
     * 最初のプロンプトも replay されるが、覚えていないので素通りする。
     */
    const takeDelivered = (m) => {
      if (m?.type !== "user" || !m.isReplay || !pendingSteers.length) return [];
      const text = typeof m.message?.content === "string" ? m.message.content : null;
      const byUuid = m.uuid ? pendingSteers.findIndex((p) => p.uuid === m.uuid) : -1;
      if (byUuid >= 0) {
        const hit = pendingSteers[byUuid];
        const taken = [takeAt(byUuid)];
        if (text && hit.text && text !== hit.text && text.endsWith("\n" + hit.text)) {
          taken.unshift(...takeMerged(text.slice(0, text.length - hit.text.length - 1)));
        }
        return taken;
      }
      if (text === null) return [];
      const same = pendingSteers.findIndex((p) => sameText(p, text));
      if (same >= 0) return [takeAt(same)];
      return takeMerged(text);
    };
    /**
     * 保険。CLI の内部ターンが終わった（result）後に次の内部ターンが始まった（system/init）なら、
     * その result より前に流し込んで残っている分は、もう取り出されている（CLI は区切りで溜まった分を全部取り出す）。
     * replay を取りこぼしても、答えが流れている間ずっと「渡します」のまま残らないようにする
     */
    const takeLeftovers = (m) => {
      if (m?.type === "result") { for (const p of pendingSteers) p.sawResult = true; return []; }
      if (m?.type !== "system" || m.subtype !== "init") return [];
      const ids = [];
      for (let i = pendingSteers.length - 1; i >= 0; i--) if (pendingSteers[i].sawResult) ids.unshift(takeAt(i));
      return ids;
    };

    // 中断（server の turn.ac）。まず CLI に interrupt を頼む（Esc と同じで、今のターンをすぐ打ち切る）。
    // cancelQueued で、流し込んだがまだ折り込まれていない途中送信も CLI 側で取り消させる
    // （d.ts の型には引数が無いが、SDK 0.3.258 の実装は受けて cancel_queued を付ける。古い CLI は無視する）。
    // 取り消された分は userMessage.dropped を出し、server が送信待ちの保留へ戻す。
    // perTaskStopAffordance を宣言していないので、interrupt は裏のタスクも止める。
    // 受領（interrupt の応答か result）が stopAckMs のうちに来なければ、入力を閉じて SDK の abort に落とす。
    // 受領した後は入力を閉じ、CLI が自分で終わるのを stopExitMs まで待つ（過ぎたら同じく SDK の abort）。
    // どちらで終わっても、このターンの結果は aborted にする（interrupt の後は例外ではなく result で終わるため、
    // signal.aborted の catch だけでは拾えない）。
    // Windows でのプロセスツリーごとの強制終了は入れていない。SDK が pid を渡すのは spawnClaudeCodeProcess で
    // 自前に起動したときだけで、そうすると SDK の stderr の扱い（終了時のエラーに添える末尾）を失うため
    // （保持役に載せたターンは、SDK の kill を保持役が木ごと止める形で写す。claude-held.mjs）
    let stop = null;   // { acked, forced, timer }
    const clearStopTimer = () => { if (stop?.timer) { clearTimeout(stop.timer); stop.timer = null; } };
    const forceStop = () => {
      if (!stop || stop.forced) return;
      stop.forced = true;
      clearStopTimer();
      closeInput();
      sdkAbort.abort();
    };
    const stopAcked = () => {
      if (!stop || stop.acked || stop.forced) return;
      stop.acked = true;
      clearStopTimer();
      closeInput();
      stop.timer = setTimeout(forceStop, sdk.stopExitMs);
    };
    const dropCancelled = (uuids) => {
      if (!Array.isArray(uuids)) return;
      for (const uuid of uuids) {
        const i = pendingSteers.findIndex((p) => p.uuid === uuid);
        if (i < 0) continue;   // こちらが送っていない uuid（CLI 内部の分）は無視する
        const p = takeAt(i);
        if (p?.id) emit({ type: "userMessage.dropped", messageId: p.id });
      }
    };
    const stopTurn = () => {
      if (stop) return;
      stop = { acked: false, forced: false, timer: null };
      if (typeof q?.interrupt !== "function") return forceStop();
      stop.timer = setTimeout(forceStop, sdk.stopAckMs);
      Promise.resolve()
        .then(() => q.interrupt({ cancelQueued: true }))
        .then((receipt) => { dropCancelled(receipt?.cancelled); stopAcked(); },
          () => forceStop());   // 送れなかった（CLI が既に落ちている・受け付けない）
    };

    // init メッセージには**実際に解決されたモデル**が乗る。エイリアス（opus / haiku）が
    // 何になったかはこれでしか分からないので、session イベントに添えて外へ出す。
    // init が最初に来るとは限らない（stream_event が先に session_id を運ぶことがある）ので、
    // 「id が決まった」と「モデルが分かった」を別々に見る。
    //
    // `first: true` は「この session で id が確定した」の印。web の isMine は
    // 新規セッションの id をこの印が付いた 1 本からしか採用しない。
    // モデルが分かっただけの 2 本目や、再開ターンが出す session には付けない
    // （付けると、別タブが新規の id を待っている最中に再開ターンの id を掴んでしまう）。
    let toldModel = false;
    let heldResult = null;
    // 上限で断られたとき、生きていた裏の作業を止めて入力を閉じたか（limited の turnResult に載せる）
    let backgroundStopped = false;
    // 使用量の上限。limit は Claude Code が実際に断った印（assistant の error と result の 429）。
    // limitInfo は rate_limit_event の知らせ（解除時刻と枠だけ。これだけでは止まったことにしない）
    let limit = null;
    let limitInfo = null;
    // ログインの期限切れ（401）の印（normalize の authFailed）と、このターンにツールの実行か返答の本文がもう出たか。
    // 失敗の turnResult に kind: 'auth' と pristine（何も出ていない = 最初の API 呼び出しで断られた）を付ける
    let authFailed = null;
    // 選んだモデルを API が断った（404）印（normalize の modelRejected）。失敗の turnResult に kind: 'model' と pristine を付ける
    let modelRejected = null;
    // モデルを断られて新しい実行ファイルへ切り替えるときに、後片付けの後で 1 回だけやり直すための控え
    let retryFailure = null;
    let produced = false;
    // CLI から最初のメッセージが届いたか。巻き戻しを伴うターンが、これより前に失敗したら（catch の rewindRejected）
    let sawMessage = false;
    // 新しい会話の最初のリクエストの文脈の大きさ（固定の部分）を出したか。委譲の子の自動圧縮の閾値に使う（server の makeEmit）
    let toldBase = Boolean(sessionId || adopt);
    // replay は付け直しの再生（印から ack まで。画面へは出さず、実行中のスナップショットとメモリの状態だけを作る。server の makeEmit）
    const send = (ev, replay) => replay ? emit(ev, { replay: true }) : emit(ev);
    /** SDK のメッセージ 1 件を取り込む。ライブのループと、付け直しの記録の読み直しが同じ道を通る */
    const handle = async (message, replay = false) => {
      sawMessage = true;
      compactDiagnostic?.observe(message);
      // 最初の返答の usage の入力の合計（キャッシュの作成・読み出しを含む）。サブエージェントの返答（parent_tool_use_id）は除く
      if (!toldBase && !replay && message.type === 'assistant' && !message.parent_tool_use_id) {
        const usage = message.message?.usage;
        const tokens = ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'].reduce((sum, key) => sum + (Number.isFinite(usage?.[key]) ? usage[key] : 0), 0);
        if (tokens > 0) { toldBase = true; emit({ type: 'contextBase', tokens }); }
      }
      const model = message.type === "system" && message.subtype === "init" && message.model
        ? String(message.model) : null;
      // bot のターン: system prompt の append とツールの一覧が前のターンから変わったら、変わった部分のハッシュを診断の記録に 1 行残す
      // （キャッシュの読みが落ちた原因を後から特定する。値の中身は残さない。core/backends/claude-prompt-shape.mjs）
      if (botInstructions && !replay && message.type === 'system' && message.subtype === 'init') {
        try {
          await observePromptShape({
            sessionId: message.session_id ?? sessionId,
            shape: promptShape({
              parts: { context: contextRuntime?.prompt, visualize: visualizeInstructions, browser: browserInstructions, agent: agentRuntime?.instructions, computer: computerInstructions,
                control: controlRuntime?.instructions, shell: shellRuntime?.instructions, secrets: secretsRuntime?.instructions, bot: botInstructions },
              tools: Array.isArray(message.tools) ? message.tools : [],
            }),
            record: (row) => recordBackendShapeMismatch({ dataDir: store.dataDir, backend: 'claude', detectedVersion: null, ...row }),
          });
        } catch { /* 診断は会話を止めない */ }
      }

      // 再開を頼んだのに別の id が来た = Claude Code が transcript を見つけられず新しく始めた
      // （作業ディレクトリを変えて再開したときに起きうる。CLI は cwd のプロジェクトを探す）。
      // 黙って別のセッションに書き続けるより、止めて知らせる
      if (sessionId && message.session_id && message.session_id !== sessionId) {
        throw new Error(t('claude.errors.resumeMismatch', { expected: sessionId, actual: message.session_id }));
      }
      if (message.session_id && ctx.sessionId !== message.session_id) {
        ctx.sessionId = message.session_id;
        holdQuery(message.session_id);
        toldModel ||= Boolean(model);
        send({ type: "session", sessionId: message.session_id, first: true, ...(model ? { model } : {}) }, replay);
        if (held) control?.touch?.();   // 会話の id が決まった（札を置けるようになった）
      } else if (model && !toldModel) {
        toldModel = true;
        send({ type: "session", sessionId: ctx.sessionId ?? message.session_id ?? null, model }, replay);
      }

      // 流し込んだ途中送信が会話に折り込まれた。どれが渡ったかを、返答より先に知らせる。
      // nativeId はその発言の transcript 上の uuid（保存済みの履歴と照合するための正確な対応）
      for (const p of [...takeDelivered(message), ...takeLeftovers(message)]) {
        if (p?.id) send({ type: "userMessage.delivered", messageId: p.id, nativeId: p.uuid }, replay);
      }
      // 中断を頼んだ後の result は、interrupt が効いた合図（応答より先に来ることがある）
      if (!replay && stop && message.type === "result") stopAcked();

      for (const ev of normalizeSdkMessage(message, { costBase, computerIds })) {
        // result は 1 回の query で何度も出る（裏の subagent が終わるたびに main が再開する・途中送信に答える）。
        // turnResult は「このターンが終わった」の合図で、server はそれを見て途中送信を止める。
        // 成功の分は最後の 1 つだけを query の終わりに出す。使用量（usage）は開始時点からの累計なので、その都度出してよい（server は上書きする）。
        // 中断を頼んだ後の result（打ち切られた内部ターン）は出さない。結果は最後に aborted で出す
        // 上限の知らせは 1 回の上限で 2 度来る。先の rate_limit_event（limitInfo）は解除時刻と枠を持ち、後のライブの assistant の error 行（limit）は持たない
        // （SDKAssistantMessage に quotaLimits は載らない）。後の印で上書きすると解除時刻の分からない上限になり、振り分けが外さない（2026-10-21）。
        // だから失敗の印に、先の知らせの解除時刻と枠を足す。知らせだけでは止まらない（追加の使用量が有効なら CLI は走り続ける）
        if (ev.type === 'limitInfo') { limitInfo = mergeLimit(limitInfo, ev); continue; }
        if (ev.type === 'limit') { limit = mergeLimit(limit ?? limitInfo, ev); continue; }
        if (ev.type === 'authFailed') { authFailed = { message: ev.message ?? authFailed?.message ?? null, ...(authFailed?.connectorsError ? { connectorsError: authFailed.connectorsError } : {}) }; continue; }
        if (ev.type === 'modelRejected') { modelRejected = { message: ev.message ?? modelRejected?.message ?? null }; continue; }
        if (ev.type === 'text.delta' || ev.type === 'tool.start') produced = true;
        if (ev.type === "turnResult" && stop) continue;
        if (ev.type === 'turnResult' && limit) {
          // 断られたターンの result だけを limited にする。成功した result は書き換えない
          // （同じ query の途中で断られた後に、次の指示が通ったとき、先の印が最後の成功を上書きしない）
          if (message.is_error === true) { heldResult = { ...ev, outcome: 'limited', ...limitFields(limit) }; continue; }
          limit = null;
        }
        if (ev.type === "turnResult" && ev.outcome === "ok") { heldResult = ev; continue; }
        send(ev, replay);
      }
      if (!replay && q && (message.type === 'result' || message.subtype === 'compact_boundary')) {
        const usage = typeof q.getContextUsage === 'function' ? await q.getContextUsage().catch(() => null) : null;
        if (Number.isFinite(usage?.totalTokens) && Number.isFinite(usage?.rawMaxTokens))
          emit({ type: 'contextWindow', usedTokens: usage.totalTokens, windowTokens: usage.rawMaxTokens });
      }
      // 裏の作業と main の状態（background / phase）。変わったときだけ出る
      for (const ev of tracker.observe(message)) send(ev, replay);
      // 上限で断られたのに裏の作業（local_bash・subagent）が残っている間は、入力が閉じられず query が終わらない（tracker.canCloseInput）。
      // 終わらない限り limited の turnResult が出ず、server は別の委譲先へ切り替えられず、追加の指示も断られた main に積まれたままになる（2026-12-04）。
      // 断られた main は裏の完了通知で再開しても同じ上限に当たるだけなので、待たずに入力を閉じる（CLI は残った裏の作業を止めて終わる）。
      // 止めた印は limited の turnResult に載せ、server が続きの文に「前の回の裏の作業は止まった」と添える（backgroundStopped）
      if (!replay && limit && !stop && tracker.tasks.length && (message.type === 'result' || tracker.phase === 'waiting')) { backgroundStopped = true; closeInput(); }
      else if (!replay) settleInput();
    };

    // 付け直し: 印から ack まで（旧サーバーが処理し終えた分）を読み直し、実行中のスナップショット・途中送信の控え・裏の作業・使用量を作る。
    // 読み直しの失敗は投げる（server の adoptTurn が restart の中断にする）
    if (adopt) {
      if (acked >= mark) for await (const [, line] of replayLines(adopt.source, mark, acked)) {
        const m = parseLine(line);
        if (m && !SDK_CONSUMED.has(m.type)) await handle(m, true);
      }
      for (let i = 0; i < (Number.isInteger(adopt.card.pushed) ? adopt.card.pushed : 0); i++) tracker.pushed();
    }

    // 外す道具: bot の読み取り専用フォルダーの deny ルール + 委譲の子が使わない組み込みの道具（DELEGATED_CHILD_DISALLOWED_TOOLS）
    // + エージェントのシェルのツールを切る会話（pleiad_shell だけにする）の Bash・PowerShell。
    // コンテキストの担当が足す分（Skill。context-options.mjs）も残す（後ろの disallowedTools が上書きしないように混ぜる）
    const disallowedTools = [...(contextOptions.disallowedTools ?? []), ...(botFolders?.readOnlyRoots?.length ? readOnlyDenyRules(botFolders.readOnlyRoots) : []), ...(delegatedChild ? DELEGATED_CHILD_DISALLOWED_TOOLS : []),
      ...(shellRuntime?.nativeOff ? NATIVE_SHELL_TOOLS : [])];
    // 次の発言の候補を頼むターンは CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION も付ける。付けないと CLI は使用枠の警告（allowed_warning。週次 95% など）の間、
    // 候補を黙って作らない（付けると警告の間も作る。上限に達した rejected では作らない）。利用者の設定 promptSuggestionEnabled より Pleiad の設定 › 入力を優先する
    const claudeExtraEnv = { CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: "0", ...(autoCompactWindow ? { [AUTO_COMPACT_WINDOW_ENV]: String(autoCompactWindow) } : {}),
      ...(promptSuggestions ? { CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: "true" } : {}),
      // 委譲の子だけ、プロンプトキャッシュの TTL を 5 分にする。子は数分でターンを終えることが多く、1 時間のキャッシュ書き込み（2 倍。5 分は 1.25 倍）は
      // 使われないまま払うだけになる（直近 7 日の実ログで、子だけ 5 分にすると全体の重み付き費用が約 8% 下がる）。
      // 人の返事を 5〜60 分待つ bot・通常の会話は既定（1 時間）のまま。利用者が process.env に同名を置いていればそちらを優先する
      ...(delegatedChild && !String(process.env[PROMPT_CACHE_TTL_ENV] ?? '').trim() ? { [PROMPT_CACHE_TTL_ENV]: DELEGATED_CHILD_PROMPT_CACHE_TTL } : {}) };
    const createSdkQuery = async () => {
      if (finished) return null;
      try {
        return query({
          prompt: promptStream(),
          options: {
            pathToClaudeCodeExecutable: sdk.executable(),
            // 保持役に載せたターンは、CLI の起動と stdin・stdout を保持役へ回す（claude-held.mjs。付け直しは走っている CLI の続き）
            ...(held ? { spawnClaudeCodeProcess: held.spawnClaudeCodeProcess } : {}),
            // env は置き換え（足し算ではない）なので process.env を必ず広げる。
            // 待ちの上限は 0 = 無し。入力を開けている限り CLI は上限を見ないが、閉じた後の保険として外す。
            // 会話で選んだアカウントは専用フォルダ（CLAUDE_CONFIG_DIR）を、この会話の env にだけ入れる（process.env は触らない）
            // 委譲の子だけ、自動圧縮の閾値を下げる窓（autoCompactWindow。固定の部分 + 設定 compaction.auto の delegatedHeadroom）を足す
            env: { ...(endpoint ? { ...claudeCompatEnv(process.env, endpoint, claudeExtraEnv), ...browserEnv, ...controlRuntime?.env }
              : ownDir ? claudeOwnDirEnv({ ...process.env, ...browserEnv, ...controlRuntime?.env }, { ...claudeExtraEnv, ...activeConnectorsEnv })
              : { ...process.env, ...claudeExtraEnv, ...browserEnv, ...controlRuntime?.env }),
              // 秘密情報と変数は Bash ツールのシェルにだけ（上の envFile）。値そのものは CLI 本体の env に入れない
              ...(envFile ? { CLAUDE_ENV_FILE: envFile.file } : {}) },
            // CLI の stderr は今まで捨てていた（上限で subagent を殺したことも分からなかった）。トークン・接続先のキーが紛れても伏せる
            stderr: createStderrLog({ secrets: [endpoint?.key].filter(Boolean) }),
            resume: resumeTarget ?? undefined,
        // 同じ会話の中で巻き戻して送り直す（core/conversations.mjs の rewind）。at は残す最後の発言、drops は捨てる発言（ユーザーの発言）の uuid。
        // 同じ session id・同じ JSONL のまま、at から枝を伸ばす。捨てる範囲が drops のターンだけでなければ CLI が拒否する（下の catch）
        ...(rewind && sessionId ? { resumeSessionAt: rewind.at, resumeDropsTurn: rewind.drops } : {}),
        cwd,
        abortController: sdkAbort,
        // 流し込んだ user メッセージが**折り込まれた瞬間**に echo（isReplay）を返させる。
        // 既定ではストリームに合図が無く、途中送信が会話に入ったことを外から確かめられない。
        // 返ってくるのは最初のプロンプトと自分が push した分だけで、CLI 内部の通知は replay されない
        // （実測 2026-09、CLI 2.1.273）。content が文字列の user から normalize は何も作らないので表示は変わらない
        mcpServers: sdkServers,
        // ~/.claude と .claude を読ませる。R1（skill / command / hooks / memory）はここで効く。
        settingSources: ["user", "project", "local"],
        skills: "all",
        ...contextOptions,
        extraArgs: { ...claudeQueryExtraArgs(contextOptions), ...(mcpFile ? { 'mcp-config': mcpFile.file } : {}) },
        ...(flag ? { settings: flag.file } : {}),
        // bot の人格（core/bots/sessions.mjs の botInstructions）は並びの最後。同じ bot なら毎ターン同じバイト列（キャッシュを壊さない）。
        // bot の会話も、ふつうの会話と同じく最初のターンのシステムプロンプトを CLI に記録させて使い回す（SDK の既定。snapshot を付けない）。
        // 使い回すと、人格を直しても動いている会話の append には届かない（2026-10-03 の実機の確認）。だから直した人格は、
        // 次のターンの末尾の知らせ（channel.personaUpdated。core/bots/dispatch.mjs。traits.instructionsAtStart）で渡す。Antigravity と同じ道。
        // 毎ターン組み直していた間は、bot のターンの最初のリクエストの 2.5% で、キャッシュの読みがツール定義の長さまで落ちた（7 日分の実測）。
        // 読めないファイルがあって指示・Skills が欠けたターン（contextRuntime.partial）も記録させる（snapshot:false にしない）。
        // 毎ターン組み直すと、そのたびにキャッシュと前のターンの思考（Opus 5.5）が捨てられる。記録した欠けた一覧は使い回されるが、
        // 次のターンで読めた分は、サーバーが末尾の知らせで渡す（core/prompt-freeze.mjs。共通の指示は会話の最初の文に固定する）
        // excludeDynamicSections は付けない。作業場所・git status を最初のユーザーの発言へ移すだけで、記録した prompt の使い回しとは別の話
        // （resume のたびにその発言を足す形かは確かめていない。足すなら会話が毎ターン伸びる）
        ...((visualizeInstructions || browserInstructions || contextRuntime?.prompt || agentRuntime?.instructions || computerInstructions || controlRuntime?.instructions || shellRuntime?.instructions || secretsRuntime?.instructions || botInstructions) ? { systemPrompt: { type: 'preset', preset: 'claude_code', append: [contextRuntime?.prompt, visualizeInstructions, browserInstructions, agentRuntime?.instructions, computerInstructions, controlRuntime?.instructions, shellRuntime?.instructions, secretsRuntime?.instructions, botInstructions].filter(Boolean).join('\n\n') } } : {}),
        // bot の触れてよいフォルダー（cwd の外の分）。読み取り専用（ro）のフォルダーは、acceptEdits が聞かずに通す編集を deny ルールで断る（シェルの書き込みは断れない。docs/specs/host.md）
        ...(botFolders?.additionalDirectories?.length ? { additionalDirectories: botFolders.additionalDirectories } : {}),
        ...(disallowedTools.length ? { disallowedTools } : {}),
        // adaptive = モデルが必要な分だけ考える。
        // display: 'summarized' で要約を受け取る。既定（omitted）だと thinking の中身が空で届き、Opus 5.5 が道具の呼び出しの間に書く文も
        // thinking ブロックで返るので、長いターンの間、画面が黙る。要約は claude-normalize.mjs の今の思考の表示の経路にそのまま流れる。
        // 互換の接続先は要約を返さない（空のまま）こともあるが、空なら今までどおり「考えている」と estimatedTokens だけになる。
        // 互換の接続先は「思考を送る」をオンにした先にだけ送る（決定 4。オフの先は env で thinking・effort を止めてある）
        ...(!endpoint || endpoint.options?.sendThinking ? { thinking: { type: "adaptive", display: "summarized" } } : {}),
        // 承認モード。既定は都度確認。切り替えは人間だけができる（server 側で担保）。
        // SDK 側が先に判断し、なお迷うものだけが canUseTool に来る（bypass では、ふつうの呼び出しは来ない。
        // 危ない rm のような安全の検査に当たったものは来る）。
        permissionMode: sdkMode(mode),
        ...(sdkMode(mode) === "bypassPermissions" ? { allowDangerouslySkipPermissions: true } : {}),
        // 未指定なら SDK の既定に任せる（設定を上書きしない）
        ...(model || endpoint?.roles?.main ? { model: model || endpoint.roles.main } : {}),
        ...(effort && (!endpoint || endpoint.options?.sendThinking) ? { effort } : {}),
        includePartialMessages: true,
        // 次の発言の候補（core/prompt-suggestions.mjs）。result の後に prompt_suggestion が 1 つ届く（最初のターン・プランモード・上限の近くでは来ない）。
        // 入力を result の直後に閉じても、CLI は終わる前に届ける（2026-10-15 実測。resume で起こし直したプロセスの 1 ターン目でも届く）
        ...(promptSuggestions ? { promptSuggestions: true } : {}),
        // hooks の発火（hook_started / hook_response）を受け取る。会話の右パネルの「発火の記録」に使う（claude-normalize.mjs）
        includeHookEvents: true,
        hooks: mergeCallbacks({
          PreCompact: [{ hooks: [async input => {
            emit({ type: 'compaction', phase: 'start', trigger: input.trigger === 'manual' ? 'manual' : 'auto' });
            return {};
          }] }],
          PostCompact: [{ hooks: [async input => {
            if (input.compact_summary) emit({ type: 'compaction', phase: 'summary', trigger: input.trigger === 'manual' ? 'manual' : 'auto', summary: input.compact_summary });
            return {};
          }] }],
        // Pleiad の Hooks の登録。コールバックは Pleiad の中で走るので、発火の記録は自分で出す（hook_started は届かない）
        }, claudeHookCallbacks(hooksRuntime, { onRun: run => emit({ type: 'hookRun', ...run }) })),
        canUseTool: makeCanUseTool(ctx, askPermission),
      },
        });
      } catch (e) { if (!adopt) { await flag?.dispose(); await envFile?.dispose(); await mcpFile?.dispose(); } void held?.finish(); throw undelivered(e); }
    };
    const bindQuery = () => {
      if (control) {
        control.handle = q;
        control.processRootPid = held ? () => held.source?.state?.pid ?? null : null;
      }
      if (q && sdkMode(mode) === "bypassPermissions") bypassQueries.add(q);
      holdQuery(ctx.sessionId);
    };
    q = await createSdkQuery();
    bindQuery();
    if (adopt) bindHolder();
    if (signal?.signal?.aborted) stopTurn();
    else signal?.signal?.addEventListener?.("abort", stopTurn, { once: true });

    let sawExit = false;
    try {
      if (runningExecutable) runningExecutables.set(runningKey, runningExecutable);
      if (contextRuntime) {
        await q.initializationResult();
        const docInst = contextRuntime.docs?.instruction;
        if (docInst ? docStopsNative(docInst) : contextRuntime.owners.instruction === 'ply') {
          // 指示ファイルは最初のプロンプトを処理するときに読まれることが多く、ここではまだ空のことがある。
          // 止める本体は claudeMdExcludes（context-options.mjs）で、この確認は取りこぼしを拾う保険
          const usage = await q.getContextUsage({ detail: 'summary' });
          if (docInst && !docInst.legacyPly) {
            const suppressed = new Set(docInst.suppress.flatMap((e) => [normalizeSlashPath(e.path), normalizeSlashPath(e.realPath ?? e.path)]).filter(Boolean));
            if (usage.memoryFiles?.some((m) => suppressed.has(normalizeSlashPath(typeof m === 'string' ? m : (m?.path ?? ''))))) {
              throw new Error(t('claude.errors.nativeInstructions'));
            }
          } else if (usage.memoryFiles?.length) {
            throw new Error(t('claude.errors.nativeInstructions'));
          }
        }
        if (contextRuntime.owners.mcp === 'ply' && !contextRuntime.mcp?.named) {
          const native = await q.mcpServerStatus();
          const left = unexpectedNativeMcp(native, Object.keys(runtimeServers));
          if (left.length) throw new Error(t('claude.errors.nativeMcp', { names: left.join(t('claude.listSeparator')) }));
        }
        releaseContext();
      }
      if (finished) {
        // 子が終わっていた: 記録の続きを処理して締める（控えの渡し直しは答える相手がいないので読まない）
        for await (const item of adopt.source.attach(acked + 1)) {
          if (item.exit) { sawExit = item.exit; break; }
          if (item.redelivered) continue;
          const m = parseLine(item.line);
          if (m && !SDK_CONSUMED.has(m.type)) await handle(m, false);
          adopt.source.ack(item.seq);
        }
        // result の無いまま終わった（CLI が落ちた）。ライブなら SDK が終了コードで投げる
        if (!heldResult && !limit && !stop) throw new Error(`Claude Code process exited with code ${sawExit?.code ?? 'unknown'}`);
      } else {
        openSteer();
        // 付け直した直後に、もう閉じてよい（旧サーバーが閉じる前の猶予の間に手を離した）なら閉じる予約を置く
        if (adopt) settleInput();
        for await (const message of q) {
          await handle(message, false);
          held?.ack(message.uuid);
        }
      }
      if (stop) emit({ type: "turnResult", outcome: "aborted" });
      else if (limit) emit({ type: 'turnResult', outcome: 'limited', ...limitFields(limit), ...(backgroundStopped ? { backgroundStopped: true } : {}) });
      // 401 の result は subtype が success のまま（is_error だけが立つ）。例外にならずに終わっても、成功として出さない
      else if (authFailed) {
        if (!authFailed.connectorsError) {
          const keychain = await ownDirAuthFailure();
          if (keychain) authFailed = { message: keychain.message, connectorsError: keychain.connectorsError };
        }
        emit({ type: 'turnResult', outcome: 'error', error: hide(authFailed.message ?? 'authentication_failed'), kind: 'auth', pristine: !produced, ...(authFailed.connectorsError ? { connectorsError: authFailed.connectorsError } : {}) });
        if (!promptSent) return { sessionId: ctx.sessionId, undelivered: true };
      }
      else if (modelRejected) {
        const message = hide(modelRejected.message ?? 'model_not_found');
        if (turnArgs.switchExecutable && !adopt && turnArgs.claudeModelRetried !== true) retryFailure = { message, pristine: !produced };
        else emit({ type: 'turnResult', outcome: 'error', error: message, kind: 'model', pristine: !produced });
      }
      else if (heldResult) emit(heldResult);
    } catch (err) {
      // transcript の無い会話の resume は、プロンプトを渡す前に `No conversation found with session ID` で断られる。
      // 失敗として見せず、呼び出し側（conversations.mjs）が記録を新しい会話へ引き継いで 1 度だけ送り直す。繰り返し再試行しない
      // CLI が stdin のプロンプトを読んだ後に断ることもあるので、promptSent ではなく「CLI から何も届かないうち」（セッションが始まる前）で見分ける
      const missingResume = Boolean(sessionId && !sawMessage && !stop && !signal?.signal?.aborted
        && /No conversation found with session ID/i.test(String(err?.message ?? err)));
      // 巻き戻しを伴うターンが、CLI から何も届かないうちに失敗した（resume の拒否。`Resume rejected by --resume-drops-turn:` の文面は SDK の例外に載るとは限らないので、
      // 文面には頼らない）か、拒否の文そのものが来たときは、失敗として見せず呼び出し側（conversations.mjs）がホスト管理に落として 1 度だけ送り直す。繰り返し再試行しない
      if (rewind && sessionId && !stop && !signal?.signal?.aborted && (!sawMessage || /Resume rejected by --resume-drops-turn/.test(String(err?.message ?? '')))) {
        throw Object.assign(new Error(String(err?.message ?? err)), { rewindRejected: true, undelivered: true });
      }
      // 中断は「失敗」ではない。呼び出し側（server）は finally で片付けるだけなので、
      // 何が起きたかは turnResult で web に伝える。
      if (stop || signal?.signal?.aborted) {
        emit({ type: "turnResult", outcome: "aborted" });
        return { sessionId: ctx.sessionId };
      }
      if (limit) {
        emit({ type: 'turnResult', outcome: 'limited', ...limitFields(limit), ...(backgroundStopped ? { backgroundStopped: true } : {}) });
        return { sessionId: ctx.sessionId };
      }
      const errOut = err;
      let message = authFailed?.message ? hide(authFailed.message) : hide(errOut?.message ?? errOut);
      const auth = authFailed || isClaudeAuthError(errOut?.message ?? errOut);
      let connectorsError = authFailed?.connectorsError ?? errOut?.connectorsError ?? null;
      let ownDirKeychain = false;
      if (auth && !connectorsError) {
        const keychain = await ownDirAuthFailure();
        if (keychain) { message = keychain.message; connectorsError = keychain.connectorsError; ownDirKeychain = true; }
      }
      const modelFailed = !auth && (modelRejected || isClaudeModelError(err?.message ?? err));
      const thrown = ownDirKeychain || (endpoint && errOut?.message && message !== errOut.message) ? Object.assign(new Error(message), connectorsError ? { connectorsError } : {}) : errOut;
      if (missingResume && thrown && typeof thrown === 'object') thrown.nativeUnusable = true;
      if (modelFailed && !missingResume && turnArgs.switchExecutable && !adopt && turnArgs.claudeModelRetried !== true) {
        retryFailure = { message, pristine: !produced, thrown, undelivered: !(promptSent && !missingResume) };
      } else {
        if (!missingResume) emit({ type: "turnResult", outcome: "error", error: message, ...(auth ? { kind: 'auth', pristine: !produced, ...(connectorsError ? { connectorsError } : {}) } : modelFailed ? { kind: 'model', pristine: !produced } : {}) });
        throw promptSent && !missingResume ? thrown : undelivered(thrown);
      }
    } finally {
      runningExecutables.delete(runningKey);
      clearStopTimer();
      await flag?.dispose(); await envFile?.dispose(); await mcpFile?.dispose();
      signal?.signal?.removeEventListener?.("abort", stopTurn);
      for (const [id, x] of liveQueries) if (x === q) liveQueries.delete(id);
      for (const [id, x] of liveTrackers) if (x === tracker) liveTrackers.delete(id);
      closeInput();
      if (contextRuntime) { q.close(); releaseContext(); }
      if (control) { control.handle = null; control.steer = null; control.steerConfirms = false; control.updateSecrets = null; control.holder = null; control.backendCard = null; control.processRootPid = null; }
      // 保持役の子の片付け（終わった子の記録を捨てる）
      if (held) void held.finish();
      else if (finished) { if (sawExit) adopt.source.release(); adopt.source.dispose(); }
    }

    const compactionFailureReason = compactDiagnostic?.reason();
    if (retryFailure) {
      // モデルを断られた: 自動で選ばれる実行ファイルが新しければ、server の保留の流れで切り替え、済んだときだけ 1 回やり直す
      let switched = false;
      if (turnArgs.switchExecutable && !adopt) {
        const state = await backend.cliSelection.updateCheck({ log: () => {}, rows: runningExecutable ? [{ executable: runningExecutable }] : [] }).catch(() => null);
        if (state?.updateAvailable) {
          emit({ type: 'activity', state: 'thinking', label: t('claude.errors.modelRetry') });
          switched = await turnArgs.switchExecutable().catch(() => false) === true;
        }
      }
      if (switched) return backend.runTurn({ ...turnArgs, sessionId: ctx.sessionId ?? sessionId, claudeModelRetried: true }, adopt);
      emit({ type: 'turnResult', outcome: 'error', error: retryFailure.message, kind: 'model', pristine: retryFailure.pristine });
      if (retryFailure.thrown) throw retryFailure.undelivered ? undelivered(retryFailure.thrown) : retryFailure.thrown;
      return { sessionId: ctx.sessionId, ...(compactionFailureReason ? { compactionFailureReason } : {}) };
    }
    return { sessionId: ctx.sessionId, ...(compactionFailureReason ? { compactionFailureReason } : {}) };
  },

  /**
   * 付け直し（無停止の更新 段階 2 の 2c。claude-held.mjs）: 保持役が持つ走っている CLI に query を作り直し、続きを受ける。
   * card は runTurn が札に置いた分（control.backendCard の { held, costBase, flag, steers, pushed }）、source は保持役の子（core/adopt.mjs の holderSource）。
   * 印から ack までは記録を読み直して状態を作り（emit の replay）、続きを SDK へ流す。発言は送らない（空の入力の流れで 2 回目の initialize を送り、
   * CLI が承認待ちを pending_permission_requests で canUseTool へ回し直す）。systemPrompt・skills は 2 回目の initialize では効かないので札に要らない（docs/specs/host.md）。
   * sessionId はネイティブの id（会話の層 core/conversations.mjs が訳す）
   */
  async adoptTurn(args) {
    if (!args.card?.held || typeof args.source?.write !== 'function') throw new Error('claude: the turn was not on the holder');
    return backend.runTurn(args, { source: args.source, card: args.card });
  },

  /**
   * 裏で走っているタスクを 1 本止める（子の会話の入力欄の中断ボタンから）。
   *
   * ターンを保持したまま待つのが Claude なので、止める相手は**走っているターンの query**。
   * `Query.stopTask` を叩くと CLI は status: "stopped" の task_notification を出し、
   * tracker がそれで一覧から消す。**先回りして印を消さない**（止めたつもりで生きている方が悪い）。
   * 終わらないコマンド（`npm run dev` など）で入力が閉じられなくなったときの唯一の逃げ道でもある。
   */
  async stopBackground(sessionId, taskId) {
    const q = liveQueries.get(sessionId);
    if (!q) throw new Error(t("claude.errors.turnNotRunning"));
    if (typeof q.stopTask !== "function") throw new Error(t("claude.errors.stopUnsupported"));
    await q.stopTask(taskId);
    return { stopped: true };
  },

  /**
   * 裏のコマンドの出力を読む（作業ダイアログの詳細。開いている間、画面が定期的に呼ぶ。停止や再開はしない）。
   *
   * SDK の `Query.getTaskOutput`（control の get_task_output）は、シェルと Monitor のタスクの出力の**末尾 8 KiB**と
   * 全体の大きさを返す。走っている間も、終わった直後も読める。読む相手は走っているターンの query なので、
   * ターンが終わった後は読めない（null。画面は最後に取った出力を残す）。サブエージェントは出力ではなく会話（loadSubagent）で読む。
   * 出力は端末の制御文字を含みうるので、落とした本文にする。読めなかった（古い CLI が断った・知らない id）ときも null
   */
  async getBackgroundTask(sessionId, taskId) {
    const q = liveQueries.get(sessionId);
    if (typeof q?.getTaskOutput !== "function") return null;
    const info = liveTrackers.get(sessionId)?.taskDetail(taskId) ?? null;
    if (info?.kind === "agent") return null;
    const got = await q.getTaskOutput(taskId).catch(() => null);
    if (!got || typeof got.output !== "string") return null;
    const ended = Boolean(info?.status && info.status !== "running");
    const startedAtMs = info?.startedAt ? Date.parse(info.startedAt) : NaN;
    return {
      id: taskId, kind: info?.kind ?? "shell", label: info?.label ?? "", command: info?.command ?? info?.label ?? "",
      output: stripAnsi(got.output), outputTruncated: Boolean(got.truncated),
      ...(Number.isFinite(got.total_bytes) ? { outputTotalBytes: got.total_bytes } : {}),
      ...(Number.isFinite(startedAtMs) ? { startedAtMs } : {}),
      status: ended ? "completed" : "running",
      ...(ended ? { stopped: info.status === "stopped", failed: info.status === "failed", endedAt: info.endedAt } : {}),
    };
  },

  /** 走っている最中のモデル切り替え。効かなければ false（web は「次のターンから」になる）。 */
  async setModelLive(handle, model) {
    if (!handle?.setModel || !model) return false;
    try { await handle.setModel(model); return true; } catch { return false; }
  },

  async setModeLive(handle, mode) {
    if (!handle?.setPermissionMode) return false;
    // Bypass はセッションの開始時の allowDangerouslySkipPermissions が要る。Bypass で始めていないターンでは効かない（server が止めて新しい設定で続ける）
    if (sdkMode(mode) === "bypassPermissions" && !bypassQueries.has(handle)) return false;
    try { await handle.setPermissionMode(sdkMode(mode)); return true; } catch { return false; }
  },

  /** 走っている最中のエフォート切り替え（SDK の applyFlagSettings。'' はモデルの既定に戻す）。効かなければ false（server が止めて新しい設定で続ける） */
  async setEffortLive(handle, effort) {
    if (!handle?.applyFlagSettings) return false;
    try { await handle.applyFlagSettings({ effortLevel: effort || null }); return true; } catch { return false; }
  },

  // ---- セッション管理 -----------------------------------------------------

  // SDK を取っていないうちは空（読めないことで起動・一覧を止めない。取った後の一覧で出る）
  // SDK は読めないディレクトリや会話を一覧から黙って落とすため、欠落を削除の根拠にできない。
  // strict（ホストが 10 秒ごとに引き直す経路）は、置き場（projects の uuid.jsonl）が前回と同じなら SDK を呼ばず前回の結果を返す
  // （SDK は呼ぶたびに上位 limit 件の jsonl を読み直し、500 件で主スレッドが約 0.3 秒止まる。core/claude-native-list.mjs）
  async listSessions({ limit = 100, strict = false } = {}) {
    const api = sdk.listSessions ? sdk : await loadClaudeSdk().catch((err) => { if (!strict && isClaudeSdkMissing(err)) return null; throw err; });
    if (!api) return [];
    const fromSdk = async () => {
      const rows = await api.listSessions({ limit });
      if (strict && (!Array.isArray(rows) || rows.some(row => !row?.sessionId))) throw new Error('Incomplete Claude session list');
      return rows;
    };
    const rows = (strict ? await nativeListMemo.get(limit, api, fromSdk) : await fromSdk()).map(toRow).filter(Boolean);
    // 作成元（外で作った・人が打たずに走った会話にだけ origin を付ける。Pleiad が作った会話は付けない）。読めなければ付けずに一覧は返す
    if (strict && rows.length) {
      const origins = await claudeOrigins.lookup(rows.map(row => row.sessionId)).catch(() => new Map());
      for (const row of rows) {
        const origin = origins.get(row.sessionId);
        if (origin && origin.by !== 'pleiad') row.origin = origin;
      }
    }
    return rows;
  },

  /** 会話の作成元（外で作った会話なら { by, place }。Pleiad が作った会話・分からないときは null）。Pleiad で続けた会話の行にも残すために引く */
  async originOf(sessionId) {
    const origin = (await claudeOrigins.lookup([sessionId]).catch(() => new Map())).get(sessionId);
    return origin && origin.by !== 'pleiad' ? origin : null;
  },

  /** 外で作った会話を Pleiad で続けた最初の発言（{ beforeMessageId }）。外で作っていない・まだ続けていないときは null */
  async handoffOf(sessionId) {
    if (!sessionId || !(await this.originOf(sessionId))) return null;
    return claudeOrigins.handoff(sessionId).catch(() => null);
  },

  async getSession(sessionId) {
    if (!sessionId) return null;
    try {
      return toRow(await (await loadClaudeSdk()).getSessionInfo(sessionId));
    } catch {
      return null;
    }
  },

  async transcriptFileMissing(sessionId) {
    const root = transcriptSource.projects();
    const key = JSON.stringify([root, sessionId]);
    const known = transcriptFileCache.get(key);
    if (known) {
      try {
        await fs.stat(known);
        rememberTranscriptFile(key, known);
        return false;
      } catch (error) {
        if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') {
          await reportTranscriptUnreadable();
          return null;
        }
        transcriptFileCache.delete(key);
      }
    }
    const result = await statTranscriptFile(root, sessionId, { onUnreadable: reportTranscriptUnreadable }).catch(() => ({ state: 'unknown' }));
    if (result.state === 'missing') return true;
    if (result.state === 'present') {
      rememberTranscriptFile(key, result.file);
      return false;
    }
    return null;
  },

  searchTranscript: 'claude',
  getMessages: (sessionId, options) => readClaudeMessages(sessionId, options, readSessionTranscript, true),

  async getCompactions(sessionId) {
    const snapshot = await readSessionTranscript(sessionId);
    if (snapshot) return structuredClone(snapshot.marks.compactions);
    const rows = await loadClaudeSdk().then(api => api.getSessionMessages(sessionId, { includeSystemMessages: true })).catch(() => []);
    return claudeCompactionsFromHistory(rows);
  },

  setTitle: async (sessionId, title) => (await loadClaudeSdk()).renameSession(sessionId, title),
  // 隠れた会話（夜の整理・心拍）を片付けるときだけ使う（core/conversations.mjs の deleteHiddenConversation）
  deleteSession: async (sessionId) => (await loadClaudeSdk()).deleteSession(sessionId),
  setTag: async (sessionId, tag) => (await loadClaudeSdk()).tagSession(sessionId, tag || null),
  fork: async (sessionId, { upToMessageId, title } = {}) => (await loadClaudeSdk()).forkSession(sessionId, { upToMessageId, title }),

  listSubagents: async (sessionId) => (await loadClaudeSdk()).listSubagents(sessionId),

  // どの委譲ツール（tool_use id）から生まれたか。SDK は meta.json の toolUseId を各エントリの parent_tool_use_id に載せる
  async getSubagentOrigin(sessionId, agentId) {
    const raw = await readSubagentEntries(sessionId, agentId, { limit: 1 })
      ?? await loadClaudeSdk().then((api) => api.getSubagentMessages(sessionId, agentId, { limit: 1 })).catch(() => []);
    return raw.find((e) => e?.parent_tool_use_id)?.parent_tool_use_id ?? null;
  },

  /**
   * サブエージェントの状態。そのターンで見た SDK メッセージから答える（追加の I/O はしない）。
   * 見ていない子（Pleiad の外で動かした分・サーバー再起動の前の分）は null＝分からない
   */
  async getSubagentState(sessionId, agentId) {
    return turnTrackers.get(sessionId)?.subagentState(agentId) ?? null;
  },

  async getSubagentMessages(sessionId, agentId, { limit = 200 } = {}) {
    const raw = await readSubagentEntries(sessionId, agentId, { limit })
      ?? await loadClaudeSdk().then((api) => api.getSubagentMessages(sessionId, agentId, { limit })).catch(() => []);
    // サブエージェント側のメッセージは parent_tool_use_id を持つので、落とさずに読む
    return transcriptToMessages(raw, { includeNested: true });
  },

  /**
   * 実行中一覧に出す子の要約（発言の数・最後の時刻・最初の発言の頭・最後のモデル）。
   * 大きな行を読み直さず、記録が変わらなければ前の答えを返す。読めなければ null
   */
  async getSubagentSummary(sessionId, agentId) {
    return readSubagentSummary(sessionId, agentId);
  },

  /**
   * 履歴に残さない 1 回きりの内部呼出し（Issue #180。core/internal-call.mjs → host.internalCall）。
   * 道具も設定も要らないので settingSources / allowedTools を切って軽く回し、persistSession: false で
   * 接続先の会話一覧にも残さない。止められた（signal）ときは null、失敗は投げる（取れた分の使用量は error.usage に載せる）。
   * 返りは { text, usage }。usage は測れなければ null（0 扱いにしない。core/usage.mjs の internalTask 行へ渡る）。
   * 使用量の上限で断られたときは、ふだんのターンと同じ判定（normalizeSdkMessage の limit / limitInfo）で見分け、
   * 上限の印（error.backendLimit = { resetsAt, window }。core/backends/limit-error.mjs）つきで投げる（断りの文は text に混ぜない）
   * schema（JSON Schema）を渡すと、SDK の構造化出力（outputFormat）で形を保証し、text にはその JSON を入れて返す
   * （呼び出し側の読み取りはほかのエージェントと同じまま）。互換の接続先は道具の扱いがモデル次第なので、今までどおり文で受ける
   */
  async internalTurn({ kind, prompt, model, effort, signal, locale, cwd, endpoint, connectorsEnv = null, connectors = null, schema = null }) {
    let text = "", usage = null, limit = null, limitInfo = null, limitText = "", structured;
    const effortForCall = kind === 'title' ? 'low' : effort;
    const outputSchema = schema && !endpoint ? schema : null;
    const ac = new AbortController();
    const stop = () => ac.abort();
    if (signal?.aborted) return null;
    signal?.addEventListener?.("abort", stop, { once: true });
    try {
      // 試験が query と resolveSettings の両方を差し替えていれば SDK を読み込まない
      const api = sdk.query && sdk.resolveSettings ? sdk : await loadClaudeSdk();
      // 管理（admin）層の hooks は managedSettings の disableAllHooks では止まらないことがある（SDK 0.3.288 の管理層の説明）。
      // 実効の設定を CLI 無しで読み、管理層に hooks があれば内部呼出しを始めない（管理ポリシーを迂回しない）。
      // query / resolveSettings は既存の試験の差し替え口（setClaudeSdkForTest）を優先する
      const blocked = await managedHooksBlockReason({ resolveSettings: sdk.resolveSettings ?? api.resolveSettings }, cwd);
      if (blocked) throw Object.assign(new Error(blocked), { code: 'INTERNAL_UNAVAILABLE' });
      const query = sdk.query ?? api.query;
      for await (const m of query({
        prompt,
        options: {
          // 実行ファイルも sdk.executable（試験の差し替え口）を通す。実 CLI の有無で内部呼出しの試験が落ちない
          pathToClaudeCodeExecutable: sdk.executable(), model: model || "haiku",
          ...(effortForCall && (!endpoint || endpoint.options?.sendThinking) ? { effort: effortForCall } : {}),
          // 道具は渡さない。tools: [] が内蔵ツールを全て無効にする（--tools "" と同じ。allowedTools は許可側の抑止でしかない）、
          // 残った何かが承認を求めても dontAsk + canUseTool で必ず拒否する
          tools: [], allowedTools: [], permissionMode: "dontAsk",
          canUseTool: async () => ({ behavior: 'deny', message: 'internal call: tools are disabled' }),
          // 設定ファイルは読まない（SDK の分離モード）。ユーザーの MCP・フック・権限は載らない
          settingSources: [],
          // SDK 内の MCP も登録せず、設定由来の MCP（.mcp.json・plugin・frontmatter 含む）を全部無視する
          mcpServers: {}, strictMcpConfig: true,
          // 設定・プラグインの hooks を止める。flag 層（settings）と管理層（managedSettings）の両方を指定し、
          // 管理層がある環境では上の managedHooksBlockReason が実効値を確かめてから呼ぶ
          settings: { disableAllHooks: true }, managedSettings: { disableAllHooks: true },
          // 1 回きりの問い合わせ。会話として残すと「次は作業ログの冒頭です…」で始まる会話が Claude の一覧に出る。
          // 構造化出力は SDK が足す StructuredOutput の道具（tools: [] でもこれだけは載り、canUseTool を通らない）で返る。
          // モデルが先に文で JSON を書くと SDK が道具で返し直させるので、その 1 回の取り直しの分だけ 2 にする
          // （1 のままだと error_max_turns で落ちる。道具はほかに無いので、2 回目はこの取り直しにしか使われない）
          ...(outputSchema ? { outputFormat: { type: "json_schema", schema: outputSchema } } : {}),
          maxTurns: outputSchema ? 2 : 1, persistSession: false,
          ...(cwd ? { cwd } : {}),
          // その会話で選んだアカウントで回す。選んでいなければ env を渡さない（今までどおり SDK が process.env を使う）。
          // 互換の接続先の呼出しは、その接続先のモデル（"haiku" が ANTHROPIC_DEFAULT_HAIKU_MODEL に置き換わる）。
          // settingSources が空なのでユーザーの settings.json は読まれず、env だけで足りる
          abortController: ac,
          ...(endpoint ? { env: claudeCompatEnv(process.env, endpoint) }
            : connectors?.identity === OWN_DIR ? { env: claudeOwnDirEnv(process.env, connectorsEnv) } : {}) },
      })) {
        // 上限の見分けは、ふだんのターンと同じ（rate_limit_event は解除時刻と枠だけ覚え、止まった印は断られたときの assistant の error・429 の result だけ）
        if (m.type === "rate_limit_event" || m.type === "assistant" || m.type === "result") {
          for (const ev of normalizeSdkMessage(m)) {
            if (ev.type === "limitInfo") limitInfo = mergeLimit(limitInfo, ev);
            else if (ev.type === "limit") limit = mergeLimit(limit ?? limitInfo, ev);
          }
        }
        if (m.type === "assistant") {
          const said = (m.message?.content ?? []).filter((b) => b.type === "text").map((b) => b.text).join("");
          if (m.error === "rate_limit") limitText = said || limitText;   // 断りの文は返事ではない
          else text += said;
        }
        if (m.type === "result" && limit && !limitText && typeof m.result === "string") limitText = m.result;
        if (m.type === "result" && outputSchema && m.subtype === "success" && m.structured_output !== undefined) structured = m.structured_output;
        // 最後の result メッセージにこの呼出しの使用量が載る（入力はキャッシュの作成・読みを含む）
        if (m.type === "result" && m.usage) {
          const cached = (m.usage.cache_creation_input_tokens ?? 0) + (m.usage.cache_read_input_tokens ?? 0);
          usage = { inputTokens: (m.usage.input_tokens ?? 0) + cached, outputTokens: m.usage.output_tokens ?? 0, cachedTokens: cached,
            costUsd: Number.isFinite(m.total_cost_usd) ? m.total_cost_usd : null };
        }
      }
      // 断られた（SDK が例外にせず result だけで終えた場合）。取れた text は上限の文ではないので捨てる
      if (limit && !ac.signal.aborted) throw limitError(limitText || "Claude usage limit reached", limit);
    } catch (err) {
      // 秘密を消すために Error を作り直しても、呼び出し側が使う code（INTERNAL_UNAVAILABLE 等）・usage・cause・上限の印は落とさない
      const failure = limit && !ac.signal.aborted && !limitOf(err)
        ? markLimit(err instanceof Error ? err : new Error(String(err)), limit) : err;
      const e = endpoint ? new Error(redactSecret(failure?.message ?? failure, endpoint?.key)) : failure;
      e.usage = usage;
      if (e !== failure) { e.code = failure?.code; e.cause = failure; if (limitOf(failure)) e.backendLimit = failure.backendLimit; }
      if (ac.signal.aborted) return { text, usage, aborted: true };
      throw e;
    } finally { signal?.removeEventListener?.("abort", stop); }
    // 止められても、取れた分の使用量は捨てない（internal-call が aborted の行に載せる）
    if (ac.signal.aborted) return { text, usage, aborted: true };
    // 構造化出力が届いたら、それを返事にする（取り直しの前に文で書いた JSON は捨てる）
    return { text: structured !== undefined ? JSON.stringify(structured) : text, usage };
  },

  summaryDefaults: () => ({ model: "haiku", modelLabel: "Haiku" }),
  /** 題を作る指示（server が internalCall へ渡す。エージェントごとの文をサーバーに分岐させない） */
  titlePrompt(locale) { return agentT(locale, 'title.claude'); },

  /**
   * 小さいモデルで1発。会話の中身を見て決めるので、走っているターンとは別に立てる。
   * 返すのは生成された生のテキスト。前後の記号を落とす整形は server 側（バックエンド非依存）。
   */
  // locale は会話の言語。タイトルもその言語で作らせる
  async suggestTitle({ transcript, connectorsEnv = null, connectors = null, endpoint = null, locale }) {
    const out = await backend.internalTurn({ kind: 'title', prompt: agentT(locale, 'title.claude') + NL + NL + transcript, model: "haiku", endpoint, ...(connectorsEnv ? { connectorsEnv, connectors } : {}), locale });
    return out?.text ?? "";
  },
};

// 実行ファイルの選択（設定 › エージェント設定）。server はこの印のあるバックエンドを探し、id を直書きしない。
// prefKey は設定の一覧（core/ops/settings.mjs の claudeCliPath）が書く prefs のキー
async function runningExecutableRows() {
  return [...runningExecutables.values()].map((executable) => ({ executable }));
}

function executableStateOf(info, rows) {
  const unknown = rows.some((row) => !row.executable);
  const running = rows.map((row) => row.executable).filter(Boolean);
  const automatic = info.automatic ?? null;
  const updateAvailable = Boolean(automatic?.version && rows.length && rows.some((row) =>
    !row.executable || (row.executable.automatic === true && row.executable.version && compareCliVersions(automatic.version, row.executable.version) > 0)));
  return { running, unknown, updateAvailable, automatic, effective: info.effective ?? null };
}

async function claudeExecutableState(options = {}) {
  const { info = inspectClaudeCli(options), rows = await runningExecutableRows() } = options;
  return executableStateOf(info, rows);
}

/** ターンを始める前・モデルを断られた後の安い判定。自動で選んだ実行ファイルで走っているターンが無ければ探索しない */
async function claudeExecutableUpdateCheck(options = {}) {
  const rows = options.rows ?? await runningExecutableRows();
  if (!rows.some((row) => !row.executable || row.executable.automatic === true)) return { updateAvailable: false };
  const state = await claudeExecutableState({ ...options, rows });
  if (state.updateAvailable) invalidateCatalog();
  return state;
}

async function claudeExecutableBusy() {
  return runningExecutables.size > 0;
}

/**
 * 実行ファイルの切り替え。走っているターンが無いときだけ呼ぶ（Claude はターンごとに CLI を起こすので、止めておく共有プロセスは無い）。
 * モデル一覧の目印を引き直し、覚えた一覧を捨てて、次のターンから新しい実行ファイルを使う
 */
async function restartExecutable() {
  resetCliSignatureCache();
  invalidateCatalog();
  notifyCatalogChange();
}
backend.restartExecutable = restartExecutable;
backend.cliSelection = {
  prefKey: 'claudeCliPath',
  inspect: (options) => inspectClaudeCli(options),
  probe: (file) => probeClaudeExecutable(file),
  executableState: (options) => claudeExecutableState(options),
  updateCheck: (options) => claudeExecutableUpdateCheck(options),
  busy: () => claudeExecutableBusy(),
  onExecutableStart() { return () => {}; },
};

export { AUTO_ALLOW, HOST_TOOL_NAMES, MODES, MODELS };
