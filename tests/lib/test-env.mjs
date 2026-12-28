// tests/run.mjs の最初の import。**どの import よりも前に**（import は書いた順に評価される）、テストのデータ置き場を決める。
//
// 1) AGENT_HOST_DATA / PLEIAD_DATA が未設定のとき、または本物の置き場（PLEIAD_TEST_GUARD_HOME。インストール版 Pleiad の会話のシェルから
//    引き継いだ ~/.pleiad を含む）を指しているときは、新しい一時ディレクトリに差し替え、AGENT_HOST_DATA と PLEIAD_DATA を同期する。
//    core を同じプロセスに読み込むテスト（core/store・conversations など）は、置き場を指定しないと既定の ~/.pleiad を使う。今の作りでは
//    開いただけで形式の移行が走るので、テストが利用者の本物のデータを書き換えてしまう（2026-10-03 に起きた。tests/unit/system-messages-leading.mjs が
//    prepareMessages → store.get で既定の置き場を開いた）。
//    子プロセス（サーバー・worker）は環境変数を引き継ぐ。テストが自分の置き場を指定するときは、そちらが使われる。
// 2) PLEIAD_TEST_GUARD_HOME に本物の置き場（os.homedir()/.pleiad）を入れる。値がある間、core/test-guard.mjs が、その中を
//    DB・ロック・形式の移行・設定の JSON で開こうとすると例外にする。AGENT_HOST_DATA を本物に向けても、サーバーを子プロセスで立てても効く。
// 3) 実行元（Pleiad の会話のシェルなど）から継いだ Pleiad の環境変数（AGENT_HOST_・PLEIAD_・PLY_・AGENT_BROWSER_ で始まるもの）を外す
//    （tests/lib/inherited-env.mjs。テストの実行に要る利用者の変数だけ残す）。残すと、会話に束縛された CLI の接続情報が
//    テストの中の Claude の env へ引き継がれて control-delivery が落ち、ops-cli などが走っている本物の Pleiad につながり、
//    PLEIAD_SERVER_LOG でテストのサーバーの出力がインストール版の server.log へ流れて起動の合図が見えなくなる。
//    CI（これらが無い）と同じ条件にそろえる。テストが自分で渡す値（子プロセスの env へ明示するもの）は、ここより後なので影響を受けない。
//    tests/run.mjs の子プロセス worker も、最初にこのファイルを読むので同じ。
import './source-read-guard.cjs';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { defaultDataDirs, dataDirFromEnv, publishDataDir } from '../../core/paths.cjs';
import { assertNotGuarded } from '../../core/test-guard.mjs';
import { scrubInheritedEnv, TEST_BROWSER_HALT_URL } from './inherited-env.mjs';

/** 重い処理の鍵（scripts/heavy-lock.mjs）の環境変数。下の scrub が PLEIAD_ で始まる変数を外すので、その前に控える（値は tests/lib/heavy-lock-gate.mjs が使う） */
export const inheritedLockEnv = Object.freeze({
  held: process.env.PLEIAD_HEAVY_LOCK_HELD,
  dir: process.env.PLEIAD_LOCK_DIR,
  slots: process.env.PLEIAD_LOCK_SLOTS,
});

/** 実際に外したもの（名前だけ。値は持たない） */
export const scrubbedEnv = scrubInheritedEnv(process.env);
process.env.PLEIAD_BROWSER_HALT_URL = TEST_BROWSER_HALT_URL;
// 毎ターンの先頭に足す「実行の予算」の行（core/execution-budget.mjs）を、予算を確かめる試験以外では足さない（送った本文・履歴の並びを確かめる試験が、予算の行に関係なく読めるように）
process.env.PLEIAD_TEST_NO_BUDGET_NOTE = '1';
process.env.PLEIAD_CLI_PUBLISHED_REGISTRY = 'http://127.0.0.1:9/';

const guarded = new Set(String(process.env.PLEIAD_TEST_GUARD_HOME ?? '').split(path.delimiter).map(s => s.trim()).filter(Boolean));
for (const dir of defaultDataDirs()) guarded.add(dir);
process.env.PLEIAD_TEST_GUARD_HOME = [...guarded].join(path.delimiter);

const isGuarded = (target) => {
  try { assertNotGuarded(target, 'use'); return false; }
  catch (error) { return error?.code === 'TEST_GUARD'; }
};

/** このプロセスが作った一時の置き場（利用者が本物以外の AGENT_HOST_DATA / PLEIAD_DATA を渡したときは作らない） */
const inheritedDataDir = dataDirFromEnv(process.env);
let created = null;
if (!inheritedDataDir || isGuarded(inheritedDataDir)) {
  created = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-test-data-'));
  publishDataDir(created, process.env);
} else {
  publishDataDir(inheritedDataDir, process.env);
}
// 4) Chrome の User Data を、存在しない一時ディレクトリへ向ける。テストが利用者の本物の Chrome の DevToolsActivePort を読まない（core/chrome/locate.mjs。
//    偽の Chrome を使うテストは、自分の一時ディレクトリを PLEIAD_CHROME_USER_DATA に渡す）
if (!process.env.PLEIAD_CHROME_USER_DATA) process.env.PLEIAD_CHROME_USER_DATA = path.join(os.tmpdir(), `pleiad-test-no-chrome-${process.pid}`);
// 5) Devin の実 CLI は既定では起こさない。登録が増えても、モデル一覧やログイン確認が
// 利用者の資格情報に届かないようにする。Devin の試験は明示的に身代わりを渡す。
for (const key of Object.keys(process.env)) if (key.toUpperCase().startsWith('DEVIN_') || key.toUpperCase() === 'WINDSURF_API_KEY') delete process.env[key];
process.env.PLEIAD_DEVIN_BIN = 'missing-pleiad-test-devin-cli';
// Grok の実 CLI は既定では起こさない。GROK_HOME を試験の置き場へ向け、利用者のログイン（~/.grok/auth.json）を読まない
for (const key of Object.keys(process.env)) if (key.toUpperCase().startsWith('GROK_') || key.toUpperCase().startsWith('XAI_')) delete process.env[key];
process.env.PLEIAD_GROK_BIN = 'missing-pleiad-test-grok-cli';
// Copilot の実 CLI は既定では起こさない。COPILOT_HOME を試験の置き場へ向け、利用者のログイン（~/.copilot）や環境変数のトークンを読まない
for (const key of Object.keys(process.env)) if (key.toUpperCase().startsWith('COPILOT_')) delete process.env[key];
delete process.env.GH_TOKEN; delete process.env.GITHUB_TOKEN;
process.env.PLEIAD_COPILOT_BIN = 'missing-pleiad-test-copilot-cli';
process.env.COPILOT_HOME = path.join(process.env.AGENT_HOST_DATA, 'copilot-home');
process.env.GROK_HOME = path.join(process.env.AGENT_HOST_DATA, 'grok-home');
process.env.DEVIN_CONFIG_HOME = path.join(process.env.AGENT_HOST_DATA, 'devin-config');
process.env.DEVIN_SESSIONS_DIR = path.join(process.env.AGENT_HOST_DATA, 'devin-sessions');
export const testDataDir = process.env.AGENT_HOST_DATA;
/** このプロセスが作った一時の置き場か（利用者が AGENT_HOST_DATA を渡したときは false） */
export const testDataOwned = created !== null;

/** ファイルを直接実行した場合だけ、そのプロセスの終了時に置き場を片付ける。 */
export async function runStandalone(url, run) {
  if (!process.argv[1] || path.resolve(process.argv[1]) !== fileURLToPath(url)) return;
  try { await run(); }
  finally { await cleanupTestData(); }
}

/** 終わりに、一時の置き場の DB の接続を離してから消す（Windows は開いたままのファイルを消せない）。消せなくても、残るだけ */
export async function cleanupTestData() {
  if (!created) return;
  try { (await import('../../core/store.mjs')).closeStore(); } catch { /* 開いていない */ }
  try { await (await import('../../core/conversations.mjs')).closeConversations(); } catch { /* 開いていない */ }
  try { fs.rmSync(created, { recursive: true, force: true }); } catch { /* 開いたままのものがあれば、残るだけ */ }
}
