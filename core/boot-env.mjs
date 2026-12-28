// main（desktop/main.cjs の utilityProcess・desktop/server-boot.cjs の serverEnv）がサーバーを起こすときにだけ渡す環境変数。
//
// サーバーは起動の時に読んだら process.env から外す（core/server.mjs の最初）。エージェントの CLI・`!` の行・外部の MCP・git などの子は
// process.env を写す・継ぐので、残すと会話のシェルまで届く。届くと、そのシェルで起こしたサーバー（Pleiad で Pleiad を開発するとき）が
// PLEIAD_HANDOVER=on で main のパイプを待って止まる、PLEIAD_RUNTIME_KEY でインストール版の実行場所に使用中の印を付ける、
// PLEIAD_SERVER_LOG でインストール版の server.log に書く。
// 子へ渡すために main が付けるもの（PLEIAD_CLI_*・agent-browser を足した PATH・utilityProcess の ELECTRON_RUN_AS_NODE）は外さない。
// テストのサーバーの起動（tests/lib/server.mjs）も、この一覧を実行元から継がない。

/**
 * - PLEIAD_HANDOVER: 名前付きパイプで main とつなぐか（core/main-link.mjs）。main 自身の切り替えでもある
 * - PLEIAD_PORT・PLEIAD_BIND・PLEIAD_TOKEN: 待ち受けの場所とトークン（切り替えの後の起こし直しは前のトークンを渡す。desktop/switch.cjs）
 * - PLEIAD_SYSTEM_LOCALE: main が渡す OS の言語（core/i18n.mjs）
 * - PLEIAD_QUEUED_RESUME_VERSION: main が確認した更新・再起動の対象版（委譲の待ち行列を引き継ぐ）
 * - PLEIAD_SERVER_LOG: 出力を書くファイル（core/server-log-boot.mjs）
 * - PLEIAD_RUNTIME_ROOT・PLEIAD_RUNTIME_KEY: 走っている版の実行場所と版の名前（core/runtime-use.mjs）
 * - PLEIAD_RUNTIME_RESOURCES・AGENT_HOST_RUNTIME_DIR・PLEIAD_RUNTIME_DIR: main が実行場所を組む元と置き場（desktop/runtime.cjs）。サーバーは読まず、継いでいるだけ
 * - PLEIAD_CLAUDE_HOLDER: Claude の CLI を保持役に載せるか（無停止の更新 段階 2 の 2c。core/backends/claude-held.mjs）。会話のシェルで起こしたサーバーに継がせない
 * - PLEIAD_AGY_HOLDER: agy を保持役に載せるか（段階 3。core/backends/antigravity.mjs・acp-held.mjs）。同上
 * - PLEIAD_LINE_SHELL_HOLDER: `!` の行を保持役に載せるか（無停止の更新 段階 3。core/shell-held.mjs）。同じく継がせない
 * - PLEIAD_TOOL_SHELL_HOLDER: pleiad_shell のジョブを保持役に載せるか（core/pleiad-shell-held.mjs）。同じく継がせない
 * - PLEIAD_SHELL_LAUNCHER: 会話のシェル・Hooks・stdio の MCP を実際に起こす起動役（core/host-shell.mjs）。クラウドのホストだけが使い、子へは継がせない
 * - PLEIAD_MCP_HOLDER: 外部の stdio MCP を保持役に載せるか（core/context-mcp-held.mjs）。同じく継がせない
 * - PLEIAD_HOLDER_BOOT_IDLE_MS: 保持役が、子も親も居ないまま終わるまでの ms（テストが短くする。core/process.mjs の start）
 * - PLEIAD_CHROME_LINK: Chrome への接続を接続の子（保持役の子）に持たせるか（core/chrome/link.mjs）。`off` でサーバーの中の ws。同じく継がせない
 * - PLEIAD_CODEX_HOLDER: Codex の共有の app-server を保持役に載せるか（無停止の更新 段階 3。core/backends/codex-held.mjs）。同上
 * - PLEIAD_OPENCODE_HOLDER: OpenCode の共有のサーバーを保持役に載せるか（無停止の更新。core/backends/opencode-held.mjs）。同上
 */
import { BOOT_LEGACY_TO_NEW } from './legacy-names.mjs';

export const BOOT_ENV_NAMES = Object.freeze([
  'PLEIAD_KIND',
  'PLEIAD_CLOUD_TENANT_ID', 'PLEIAD_CLOUD_HOST_ID', 'PLEIAD_CLOUD_GENERATION',
  'PLEIAD_CLOUD_RUNTIME_TOKEN', 'PLEIAD_CLOUD_UID',
  'PLEIAD_HANDOVER',
  'PLEIAD_PORT', 'PLEIAD_BIND', 'PLEIAD_TOKEN',
  'PLEIAD_SYSTEM_LOCALE', 'PLEIAD_SERVER_LOG', 'PLEIAD_QUEUED_RESUME_VERSION',
  'PLEIAD_RUNTIME_ROOT', 'PLEIAD_RUNTIME_KEY',
  'PLEIAD_RUNTIME_RESOURCES', 'AGENT_HOST_RUNTIME_DIR', 'PLEIAD_RUNTIME_DIR',
  'PLEIAD_CLAUDE_HOLDER', 'PLEIAD_CODEX_HOLDER', 'PLEIAD_OPENCODE_HOLDER', 'PLEIAD_AGY_HOLDER', 'PLEIAD_LINE_SHELL_HOLDER',
  'PLEIAD_TOOL_SHELL_HOLDER', 'PLEIAD_HOLDER_BOOT_IDLE_MS', 'PLEIAD_MCP_HOLDER',
  'PLEIAD_SHELL_LAUNCHER',
  'PLEIAD_CHROME_LINK',
  'PLEIAD_WAITING_TRACE',
  'PLEIAD_REMOTE_BROWSER_ORIGIN', 'PLEIAD_BROWSER_HALT_URL',
]);
const NAMES = new Set(BOOT_ENV_NAMES);
// サーバーが起動の時に process.env から外した値。外した後に読むモジュール（段階 2 の保持役の置き場など）はここから読む
let taken = Object.freeze({});

/** 起動用の変数の名前か（新旧両方。Windows は変数名の大小を区別しないので、大文字にそろえて見る） */
export const isBootEnvName = name => {
  const upper = String(name).toUpperCase();
  return NAMES.has(upper) || Object.hasOwn(BOOT_LEGACY_TO_NEW, upper);
};

/** env から起動用の変数（新旧両方）を外し、その値を新しい一覧の名前で返す（凍らせる）。env を直接書き換える */
export function takeBootEnv(env = process.env) {
  const values = {};
  const keys = Object.keys(env);
  // 新しい名前を先に写し、旧名は新しい名前が無いときだけ補う（両方 env から外す）
  for (const key of keys) {
    const upper = key.toUpperCase();
    if (!NAMES.has(upper)) continue;
    values[upper] = env[key];
    delete env[key];
  }
  for (const key of keys) {
    const upper = key.toUpperCase();
    if (!Object.hasOwn(BOOT_LEGACY_TO_NEW, upper)) continue;
    const canonical = BOOT_LEGACY_TO_NEW[upper];
    if (values[canonical] === undefined) values[canonical] = env[key];
    delete env[key];
  }
  const frozen = Object.freeze(values);
  if (env === process.env) taken = frozen;
  return frozen;
}

/** process.env から外した起動用の変数（takeBootEnv の前は空）。外していなければ process.env の値 */
export const bootEnv = name => taken[name] ?? process.env[name];

/** env の写しから起動用の変数を除いたもの（env は書き換えない） */
export function withoutBootEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !isBootEnvName(key)));
}
