// 実行元（インストール版 Pleiad の会話のシェルなど）から継いだ Pleiad の環境変数を、テストへ持ち込まない。
//
// 一覧を手で並べると、Pleiad が新しい変数を渡すようになるたびに漏れる（PLEIAD_SERVER_LOG が漏れて、テストのサーバーの出力が
// インストール版の server.log へ流れ、起動の合図が見えず「サーバが 90000ms で起動しなかった」になった。2026-10-07）。
// だから接頭辞で外し、テストの実行に要る変数だけを KEPT に並べて残す。テストが子プロセスへ明示して渡す値には影響しない
// （継いだ値を外すだけ。テストが自分で足すものは、この後で env に入る）。
//
// - tests/lib/test-env.mjs が、テストのプロセスの最初に process.env から外す（run.mjs・worker）。子プロセスは process.env を引き継ぐので全部きれいになる
// - tests/e2e.mjs（test-env を読まない）も、最初に同じ関数を通す
// - tests/lib/server.mjs の startServer は、サーバーの env を下の serverBaseEnv から組む（test-env を読まない tests/browser/* の入口も同じ）

import { isBootEnvName } from '../../core/boot-env.mjs';

// 試験プロセス内のホストも startServer の子も、本番の停止の印を読まず通信失敗の経路を通す。
export const TEST_BROWSER_HALT_URL = 'http://127.0.0.1:1/';

/** Pleiad・agent-browser・Pleiad の制御の口・Antigravity の親会話（2 つ目以降のアカウントのファイル保存 env 含む）の変数は、この接頭辞で外す */
export const SCRUBBED_PREFIXES = ['AGENT_HOST_', 'PLEIAD_', 'PLY_', 'AGENT_BROWSER_', 'AGY_CLI_', 'ANTIGRAVITY_', 'COPILOT_'];

/**
 * 接頭辞に当たっても残す変数（テストの実行に要り、利用者が意図して付けるもの）。
 * データ置き場（AGENT_HOST_DATA・PLEIAD_DATA）はインストール版 Pleiad も会話のシェルへ渡す（desktop/main.cjs）ため、
 * 本物の既定置き場を指している場合は test-env.mjs が一時ディレクトリへ差し替える。ほかの変数はインストール版 Pleiad は会話のシェルへ渡さない。
 * - AGENT_HOST_DATA・PLEIAD_DATA: テストのデータ置き場。未設定または守っている置き場（PLEIAD_TEST_GUARD_HOME）を指すときは test-env が一時ディレクトリにして両方を同期する（本物の置き場は core/test-guard.mjs が守る。run.mjs の worker は親の値を外してから起こす）
 * - PLEIAD_LOCALE: テストの言語（run.mjs が ja にそろえる。英語で確かめる利用者の上書き）
 * - PLEIAD_CLAUDE_BIN・PLEIAD_CODEX_BIN・PLEIAD_AGY_BIN・PLEIAD_GIT_BIN: 利用者が試験用に渡す実行ファイルの上書き（docs/dev-verification.md）
 * - PLEIAD_TASK_SILENCE_MINUTES・PLEIAD_TASK_COMMAND_MINUTES: 委譲のタスクの待ち時間の調整（core/agent-tasks.mjs）
 * - PLEIAD_CHROME_USER_DATA: 利用者の本物の Chrome を読まないための差し替え先（test-env が無ければ存在しない一時ディレクトリを入れる）
 * - PLEIAD_TEST_*: テストの走らせ手が自分の worker へ渡す印（PLEIAD_TEST_GUARD_HOME・PLEIAD_TEST_WORKER_TAG）
 */
export const KEPT_ENV = new Set([
  'PLEIAD_DATA', 'PLEIAD_DATA', 'PLEIAD_LOCALE',
  'PLEIAD_CLAUDE_BIN', 'PLEIAD_CODEX_BIN', 'PLEIAD_AGY_BIN', 'PLEIAD_GIT_BIN',
  'PLEIAD_TASK_SILENCE_MINUTES', 'PLEIAD_TASK_COMMAND_MINUTES',
  'PLEIAD_CHROME_USER_DATA',
  // S1/S2: 旧名で渡されたテスト実行用の変数も残す
  'AGENT_HOST_DATA', 'AGENT_HOST_LOCALE', // legacy-name-ok
  'AGENT_HOST_CLAUDE_BIN', 'AGENT_HOST_CODEX_BIN', 'AGENT_HOST_AGY_BIN', 'AGENT_HOST_GIT_BIN', // legacy-name-ok
  'AGENT_HOST_TASK_SILENCE_MINUTES', 'AGENT_HOST_TASK_COMMAND_MINUTES', // legacy-name-ok
  'AGENT_HOST_CHROME_USER_DATA', // legacy-name-ok
]);
const KEPT_PREFIXES = ['PLEIAD_TEST_'];
/** 会話のシェル・中継・保持役へ Pleiad が差し込む変数。serverBaseEnv でテストサーバーに継がない */
const SERVER_SCRUBBED_PREFIXES = ['PLEIAD_CLI_', 'PLEIAD_CONTROL_', 'PLEIAD_MCP_RELAY_', 'PLEIAD_OPENCODE_', 'PLEIAD_LINK_', 'PLY_', 'AGENT_BROWSER_', 'AGY_CLI_', 'ANTIGRAVITY_']; // legacy-name-ok

/** この名前は、実行元から継いだものとして外すか（Windows は変数名の大小を区別しないので、大文字にそろえて見る） */
export function isInheritedEnvName(name) {
  const upper = String(name).toUpperCase();
  if (KEPT_ENV.has(upper) || KEPT_PREFIXES.some((p) => upper.startsWith(p))) return false;
  return SCRUBBED_PREFIXES.some((p) => upper.startsWith(p));
}

/** env（既定は process.env）から外し、外した名前を返す（値は返さない）。env を直接書き換える */
export function scrubInheritedEnv(env = process.env) {
  const removed = Object.keys(env).filter(isInheritedEnvName);
  for (const k of removed) delete env[k];
  return removed;
}

/**
 * テストのサーバーの env の元（tests/lib/server.mjs）。env の写しから、main が起動の時にだけ渡す変数（core/boot-env.mjs）と、
 * Pleiad が会話のシェル・中継へ渡す変数（PLEIAD_CLI_*・PLEIAD_CONTROL_*・PLEIAD_MCP_RELAY_*（利用者が付ける PLEIAD_RELAY_URL・PLEIAD_RELAY_SECRET とは別）・PLY_*・AGENT_BROWSER_*。PLEIAD_TEST_* は残す）を除く。
 * 実行元から継いだ分は test-env が先に外しているが、test-env を読まない入口でも、サーバーと `!` の行の結果が実行元のシェルに左右されない
 * （PLEIAD_CLI_* が残ると cli-launcher の起動口の判定が実行元の Ply.exe を指す）。
 * ほかの PLEIAD_* / AGENT_HOST_* は残す（テストが process.env に入れてサーバーへ継がせるもの: PLEIAD_CODEX_BIN など）
 */
export function serverBaseEnv(env = process.env) {
  const base = Object.fromEntries(Object.entries(env).filter(([name]) => {
    if (isBootEnvName(name)) return false;
    const upper = String(name).toUpperCase();
    if (KEPT_PREFIXES.some((p) => upper.startsWith(p))) return true;
    if (SERVER_SCRUBBED_PREFIXES.some((p) => upper.startsWith(p))) return false;
    return true;
  }));
  return { ...base, PLEIAD_BROWSER_HALT_URL: TEST_BROWSER_HALT_URL };
}
