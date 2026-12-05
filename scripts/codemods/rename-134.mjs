#!/usr/bin/env node
// #134 名前の移行（PR-2: 環境変数・Cookie・localStorage・IPC、PR-3: MCP サーバー名・ツール名・モジュール名）を
// 再現可能かつ冪等に適用する codemod スクリプト。
//
// 使い方:
//   node scripts/codemods/rename-134.mjs [--check] [--dry-run] [--only=env,mcp,storage,imports] [paths...]
//
// 別スレッドのブランチを移行後の main に積み直す前に同じコマンドを流すと、
// AGENT_HOST_* / PLY_* / ply_* / agent-host-* / 旧モジュールパスを一括で追従できる。
// 意図的に旧名を残す行には `legacy-name-ok` コメントを付けると、再実行しても書き換えない。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const TEXT_EXTS = new Set([
  '.mjs', '.cjs', '.js', '.ts', '.tsx', '.jsx', '.json', '.html', '.css', '.md', '.mdx',
  '.ps1', '.sh', '.cmd', '.yml', '.yaml', '.gradle', '.kt', '.swift', '.py', '.toml', '.xml',
]);

const SKIP_DIRS = new Set([
  '.git', 'node_modules', 'dist', 'build-out', 'out', 'temporary', '.gradle', 'Pods',
]);

const SKIP_PREFIXES = [
  'web/vendor/',
  'docs/decisions/',
  'docs/specs/',
  '.github/workflows/',
  'tests/fixtures/',
  'mobile/ios/App/Pods/',
  // リリースノート（releases/*.json）は改名の説明として旧名（ply_*・AGENT_HOST_*・PLY_*）を意図的に書く。過去・これからの分も書き換えない
  'releases/',
];

const SKIP_FILES = new Set([
  'core/legacy-names.mjs',
  'core/legacy-env-boot.mjs',
  'scripts/codemods/rename-134.mjs',
  'tests/unit/legacy-names.mjs',
  'web/release-info.json',
  'package-lock.json',
  // CI ワークフロー（PR-5 で移行）を直接検査する試験・文書
  'tests/unit/release-ci-gate.mjs',
  'tests/unit/android-play-workflow.mjs',
  'docs/android-releases.md',
  'docs/desktop-releases.md',
  'docs/microsoft-store.md',
  // 履歴として残るビルド設定
  'mobile/android/app/build.gradle',
]);

const SKIP_ENV_FILES = new Set([
  'scripts/build-evaluation.ps1',
  'scripts/import-evaluation-signing.ps1',
  'scripts/publish-evaluation.ps1',
  'tests/unit/desktop-update-signature.mjs',
  'tests/unit/desktop-store.mjs',
]);

// ---- Phase 1: 環境変数置換規則（長い・衝突回避の規則を先に適用する） ----------------------------------

const EXACT_ENV_REPLACEMENTS = [
  // 衝突回避・二重接頭辞の整理（plan-v2 §5.2 項目 5）
  ['AGENT_HOST_PLY_SHELL_HOLDER', 'PLEIAD_TOOL_SHELL_HOLDER'],
  ['AGENT_HOST_SHELL_HOLDER', 'PLEIAD_LINE_SHELL_HOLDER'],
  // main の holder の入口 PLEIAD_HOLDER_IDLE_MS（core/holder/protocol.mjs）とは別の役。起動用の変数としてサーバーが読む側を分ける
  ['AGENT_HOST_HOLDER_IDLE_MS', 'PLEIAD_HOLDER_BOOT_IDLE_MS'],
  ['AGENT_HOST_PLEIAD_AGENT_API_KEY', 'PLEIAD_AGENT_API_KEY'],
  ['AGENT_HOST_PLEIAD_AGENT_BASE_URL', 'PLEIAD_AGENT_BASE_URL'],
  ['AGENT_HOST_PLEIAD_AGENT_BIN', 'PLEIAD_AGENT_BIN'],
  ['AGENT_HOST_PLEIAD_AGENT_KEY_ID', 'PLEIAD_AGENT_KEY_ID'],
  ['AGENT_HOST_PLEIAD_AGENT_MODEL', 'PLEIAD_AGENT_MODEL'],
  ['AGENT_HOST_PLEIAD_AGENT_PROVIDER', 'PLEIAD_AGENT_PROVIDER'],
  ['AGENT_HOST_PLEIAD_AGENT_VISION', 'PLEIAD_AGENT_VISION'],
  ['AGENT_HOST_PLEIAD_AGENT_', 'PLEIAD_AGENT_'],
  ['AGENT_HOST_PLEIAD_AGENT', 'PLEIAD_AGENT'],

  // テスト専用（別名なし）
  ['AGENT_HOST_IMAGE_IMPORT_TEST_ORIGIN', 'PLEIAD_TEST_IMAGE_IMPORT_ORIGIN'],
  ['AGENT_HOST_SPAWN_TEST_CRASH', 'PLEIAD_TEST_SPAWN_CRASH'],
  ['AGENT_HOST_SPAWN_TEST_STALL_MS', 'PLEIAD_TEST_SPAWN_STALL_MS'],
  ['AGENT_HOST_MACOS_OWN_DIR', 'PLEIAD_TEST_MACOS_OWN_DIR'],
  ['AGENT_HOST_MEMORY_NO_SQLITE', 'PLEIAD_TEST_MEMORY_NO_SQLITE'],

  // agy 中継（PLEIAD_CONTROL_URL・利用者向けの PLEIAD_RELAY_URL/SECRET とぶつからないよう PLEIAD_MCP_RELAY_* へ分離）
  ['PLY_CONTEXT_URL', 'PLEIAD_MCP_RELAY_CONTEXT_URL'],
  ['PLY_CONTEXT_AUTHORIZATION', 'PLEIAD_MCP_RELAY_CONTEXT_AUTHORIZATION'],
  ['PLY_CONTEXT_LOCALE', 'PLEIAD_MCP_RELAY_CONTEXT_LOCALE'],
  ['PLY_AGENTS_URL', 'PLEIAD_MCP_RELAY_AGENTS_URL'],
  ['PLY_AGENTS_AUTHORIZATION', 'PLEIAD_MCP_RELAY_AGENTS_AUTHORIZATION'],
  ['PLY_COMPUTER_URL', 'PLEIAD_MCP_RELAY_COMPUTER_URL'],
  ['PLY_COMPUTER_AUTHORIZATION', 'PLEIAD_MCP_RELAY_COMPUTER_AUTHORIZATION'],
  ['PLY_BROWSER_URL', 'PLEIAD_MCP_RELAY_BROWSER_URL'],
  ['PLY_BROWSER_AUTHORIZATION', 'PLEIAD_MCP_RELAY_BROWSER_AUTHORIZATION'],
  ['PLY_CONTROL_URL', 'PLEIAD_MCP_RELAY_CONTROL_URL'],
  ['PLY_CONTROL_AUTHORIZATION', 'PLEIAD_MCP_RELAY_CONTROL_AUTHORIZATION'],
  ['PLY_RELAY_RETRY_MS', 'PLEIAD_MCP_RELAY_RETRY_MS'],

  // テスト専用 PLY_*
  ['PLY_ATTACH_SHOTS', 'PLEIAD_TEST_ATTACH_SHOTS'],
  ['PLY_CLI_CAPTURE', 'PLEIAD_TEST_CLI_CAPTURE'],
  ['PLY_CLI_EXIT', 'PLEIAD_TEST_CLI_EXIT'],
  ['PLY_CLI_LOCK_CAPTURE', 'PLEIAD_TEST_CLI_LOCK_CAPTURE'],
  ['PLY_CONTEXT_CONFLICTS', 'PLEIAD_TEST_CONTEXT_CONFLICTS'],
  ['PLY_DATABASE_SHARING_SHOT', 'PLEIAD_TEST_DATABASE_SHARING_SHOT'],
  ['PLY_DELETE_SHOTS', 'PLEIAD_TEST_DELETE_SHOTS'],
  ['PLY_EXPLICIT_CONTEXT', 'PLEIAD_TEST_EXPLICIT_CONTEXT'],
  ['PLY_FRAME_SHOTS', 'PLEIAD_TEST_FRAME_SHOTS'],
  ['PLY_PLUS_EDITOR_SHOTS', 'PLEIAD_TEST_PLUS_EDITOR_SHOTS'],
  ['PLY_PLUS_LIVE_SHOTS', 'PLEIAD_TEST_PLUS_LIVE_SHOTS'],
  ['PLY_PLUS_NEWER_SHOTS', 'PLEIAD_TEST_PLUS_NEWER_SHOTS'],
  ['PLY_PLUS_SERVED_SHOTS', 'PLEIAD_TEST_PLUS_SERVED_SHOTS'],
  ['PLY_PROJECT_SENTINEL', 'PLEIAD_TEST_PROJECT_SENTINEL'],
  ['PLY_RELAY_7Q', 'PLEIAD_TEST_RELAY_7Q'],
  ['PLY_REMOTE_WORKSPACE_SHOTS', 'PLEIAD_TEST_REMOTE_WORKSPACE_SHOTS'],
  ['PLY_SAFE_STORAGE_SMOKE_SENTINEL', 'PLEIAD_TEST_SAFE_STORAGE_SMOKE_SENTINEL'],
  ['PLY_SHELL_PROBE', 'PLEIAD_TEST_SHELL_PROBE'],
  ['PLY_STEER_CONFIRMED', 'PLEIAD_TEST_STEER_CONFIRMED'],
  ['PLY_STORAGE_SHOTS', 'PLEIAD_TEST_STORAGE_SHOTS'],
  ['PLY_STORE_CAPTURE', 'PLEIAD_TEST_STORE_CAPTURE'],
  ['PLY_USER_SENTINEL', 'PLEIAD_TEST_USER_SENTINEL'],
  ['PLY_WORKSPACE_COMPARISON', 'PLEIAD_TEST_WORKSPACE_COMPARISON'],
  ['PLY_WORKSPACE_MOCK', 'PLEIAD_TEST_WORKSPACE_MOCK'],
];

const COMPILED_EXACT_ENV = EXACT_ENV_REPLACEMENTS.map(([from, to]) => [
  from.endsWith('_') ? new RegExp(`\\b${from}`, 'g') : new RegExp(`\\b${from}\\b`, 'g'),
  to,
]);

/** core/paths.cjs が新旧両方を扱う環境変数（AGENT_HOST_ の後ろの部分）。codemod は旧名を書き換えない */
const PATHS_CJS_ENV = new Set(['DATA', 'RUNTIME_DIR']);

function transformEnvLine(line, relPath) {
  if (SKIP_ENV_FILES.has(relPath)) return line;
  if (!line.includes('AGENT_HOST_') && !line.includes('PLY_') && !line.includes('agent_host_port')) return line;
  let out = line;
  for (const [re, to] of COMPILED_EXACT_ENV) out = out.replace(re, to);
  // テスト専用プレフィックス
  out = out.replace(/\bAGENT_HOST_FAKE_([A-Z0-9_]+)\b/g, 'PLEIAD_FAKE_$1');
  out = out.replace(/\bAGENT_HOST_E2E_([A-Z0-9_]+)\b/g, 'PLEIAD_TEST_E2E_$1');
  // 残りの AGENT_HOST_* → PLEIAD_*。データ置き場と実行場所の 2 つは core/paths.cjs が新旧両方を決めた順で読み・書く（#134 S1 PR-1。旧名が先）ので、
  // 旧名の行は書き換えない（書き換えると、子へ渡した新名より継いだ旧名が優先されて、試験の一時の置き場が効かなくなる）
  out = out.replace(/\bAGENT_HOST_([A-Z0-9_]+)\b/g, (whole, rest) => (PATHS_CJS_ENV.has(rest) ? whole : `PLEIAD_${rest}`));
  // 小文字のテスト用キー（例: agent_host_port）
  out = out.replace(/\bagent_host_port\b/g, 'pleiad_port');
  return out;
}

// ---- Phase 2: MCP サーバー名・ツール名・接頭辞（ply_* → pleiad_*） ---------------------------------------

function transformMcpLine(line) {
  let out = line;
  // テンプレート中の mcp__ply_${kind}__
  out = out.replace(/\bmcp__ply_\$\{/g, 'mcp__pleiad_${');
  // Claude / 正規化形式: mcp__ply_<server>__
  out = out.replace(/\bmcp__ply_(computer|browser|control|shell|agents|context)__/g, 'mcp__pleiad_$1__');
  // agy 直接ツール形式: mcp_ply_<server>_
  out = out.replace(/\bmcp_ply_(computer|browser|control|shell|agents|context)_/g, 'mcp_pleiad_$1_');
  // agy 接頭辞・OpenCode 権限・ツール接頭辞（直前が _ の mcp_<server>_ply_computer_* 等も含む）
  out = out.replace(/(?<![a-zA-Z0-9])ply_(computer|browser|control|shell|agents|context)_/g, 'pleiad_$1_');
  // JSON 文字列の中の escaped newline（\\nply_shell）でも追従する
  out = out.replace(/\\nply_(computer|browser|control|shell|agents|context)\b/g, '\\npleiad_$1');
  // サーバー名単体: ply_computer, ply_browser, ply_control, ply_shell, ply_agents, ply_context
  out = out.replace(/(?<![a-zA-Z0-9])ply_(computer|browser|control|shell|agents|context)\b/g, 'pleiad_$1');
  // 委譲ツール名（1対1改名。mcp__pleiad_agents__ply_delegate や mcp_pleiad_context_ply_delegate も含む）
  out = out.replace(/(?<![a-zA-Z0-9])ply_(delegate|task_status|task_wait|task_send|task_cancel|task_list|usage)\b/g, 'pleiad_$1');
  // 記述中のパターン ply_task_*
  out = out.replace(/(?<![a-zA-Z0-9])ply_task_\*/g, 'pleiad_task_*');
  out = out.replace(/(?<![a-zA-Z0-9])ply_task_/g, 'pleiad_task_');
  // コンピューター操作の印の行 [ply_computer]
  out = out.replace(/\[ply_computer\]/g, '[pleiad_computer]');
  // agy のカスタムエージェントと、context の resources/prompts に付ける内部接頭辞
  out = out.replace(/(?<![a-zA-Z0-9_-])ply-context(?![a-zA-Z0-9_-])/g, 'pleiad-context');
  out = out.replace(/(?<![a-zA-Z0-9_-])ply-mcp:/g, 'pleiad-mcp:');
  return out;
}

// ---- Phase 3: Cookie・localStorage/sessionStorage・IPC・CustomEvent --------------------------------------

const STORAGE_REPLACEMENTS = [
  ['agent_host_token', 'pleiad_token'],
  ['agent-host-bot-view', 'pleiad-bot-view'],
  ['agent-host-channel-drafts', 'pleiad-channel-drafts'],
  ['agent-host-current-title', 'pleiad-current-title'],
  ['agent-host-current', 'pleiad-current'],
  ['agent-host-drafts-v1', 'pleiad-drafts-v1'],
  ['agent-host-emoji-recent', 'pleiad-emoji-recent'],
  ['agent-host-lang-source', 'pleiad-lang-source'],
  ['agent-host-lang', 'pleiad-lang'],
  ['agent-host-read-completions', 'pleiad-read-completions'],
  ['agent-host-side-recent', 'pleiad-side-recent'],
  ['agent-host-side-routines-open', 'pleiad-side-routines-open'],
  ['agent-host-side-tab', 'pleiad-side-tab'],
  ['agent-host-sidebar-width', 'pleiad-sidebar-width'],
  ['agent-host-sidebar', 'pleiad-sidebar'],
  ['agent-host-side', 'pleiad-side'],
  ['agent-host-theme', 'pleiad-theme'],
  ['agent-host-view', 'pleiad-view'],
  ['agent-host-work-list', 'pleiad-work-list'],
  ['ply-context-tab', 'pleiad-context-tab'],
  ['ply-update-interrupts-dismissed', 'pleiad-update-interrupts-dismissed'],
  ['ply-version-reload', 'pleiad-version-reload'],
  ['ply-voice-debug', 'pleiad-voice-debug'],
  ['--ply-remote=', '--pleiad-remote='],
  // 画面の CustomEvent（同じ版の中だけ）
  ['ply-context-usage', 'pleiad-context-usage'],
  ['ply-open-settings', 'pleiad-open-settings'],
  ['ply-browser-toggle', 'pleiad-browser-toggle'],
  ['ply-browser-availability', 'pleiad-browser-availability'],
  ['ply-update-deferred', 'pleiad-update-deferred'],
  ['ply-update-notice', 'pleiad-update-notice'],
  ['ply-message-receipts', 'pleiad-message-receipts'],
  ['ply-md-mermaid', 'pleiad-md-mermaid'],
  ['ply-preview-blocked', 'pleiad-preview-blocked'],
  ['ply-preview-location', 'pleiad-preview-location'],
  ['ply-preview-open-link', 'pleiad-preview-open-link'],
  ['ply-preview-point', 'pleiad-preview-point'],
  ['ply-visualize-browser', 'pleiad-visualize-browser'],
  ['ply-visualize-external', 'pleiad-visualize-external'],
  ['ply-visualize-height', 'pleiad-visualize-height'],
  ['ply-visualize-menu', 'pleiad-visualize-menu'],
  ['ply-voice-capture', 'pleiad-voice-capture'],
  ['ply:settings-changed', 'pleiad:settings-changed'],
  ['ply:claude-accounts-changed', 'pleiad:claude-accounts-changed'],
  ['ply:mcp-auth', 'pleiad:mcp-auth'],
  ['ply:voice-delivered', 'pleiad:voice-delivered'],
  ['ply:voice-queued', 'pleiad:voice-queued'],
];

const COMPILED_STORAGE = STORAGE_REPLACEMENTS.map(([from, to]) => [
  new RegExp(`(?<![a-zA-Z0-9_-])${from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-zA-Z0-9_-])`, 'g'),
  to,
]);

function transformStorageLine(line, relPath) {
  let out = line;
  if (out.includes('agent_host_') || out.includes('agent-host-') || out.includes('ply-') || out.includes('ply:')) {
    for (const [re, to] of COMPILED_STORAGE) out = out.replace(re, to);
    // Electron IPC チャンネル（desktop/ と tests/ の 'ply:<name>' → 'pleiad:<name>'）
    if (relPath.startsWith('desktop/') || relPath.startsWith('tests/')) {
      out = out.replace(/(['"])ply:([a-z][a-z0-9:-]*)\1/g, '$1pleiad:$2$1');
      // 期待値をカンマでつないだ文字列の中にある IPC 名も拾う。fake 台本の `ply:{...}` には当たらない。
      out = out.replace(/ply:(?=(?:remote|hosts|choose-folder|update|notify|notification|open|login-item|title-bar|window-front|flush-update|release-update))/g, 'pleiad:');
    }
  }
  return out;
}

// ---- Phase 4: モジュールパスの改名 -----------------------------------------------------------------------

const MODULE_RENAMES = [
  ['ply-mcp.mjs', 'pleiad-mcp.mjs'],
  ['ply-hooks.mjs', 'pleiad-hooks.mjs'],
  ['ply-shell-held.mjs', 'pleiad-shell-held.mjs'],
  ['ply-instructions.mjs', 'pleiad-instructions.mjs'],
  ['ply-instructions-card.mjs', 'pleiad-instructions-card.mjs'],
];

const COMPILED_IMPORTS = MODULE_RENAMES.map(([from, to]) => [
  new RegExp(`(?<![a-zA-Z0-9_-])${from.replace('.', '\\.')}(?![a-zA-Z0-9_-])`, 'g'),
  to,
]);

function transformImportsLine(line) {
  if (!line.includes('ply-')) return line;
  let out = line;
  for (const [re, to] of COMPILED_IMPORTS) out = out.replace(re, to);
  return out;
}

// ---- ファイル走査・変換 ----------------------------------------------------------------------------------

function shouldSkipRel(relPath) {
  const norm = relPath.replace(/\\/g, '/');
  if (SKIP_FILES.has(norm)) return true;
  if (SKIP_PREFIXES.some(p => norm.startsWith(p))) return true;
  return false;
}

function collectFiles(targetPath, rootDir, out = []) {
  const stat = fs.statSync(targetPath);
  if (stat.isFile()) {
    const rel = path.relative(rootDir, targetPath).replace(/\\/g, '/');
    const ext = path.extname(targetPath).toLowerCase();
    if ((TEXT_EXTS.has(ext) || path.basename(targetPath) === 'pleiad') && !shouldSkipRel(rel)) {
      out.push({ abs: targetPath, rel });
    }
    return out;
  }
  if (!stat.isDirectory()) return out;
  for (const entry of fs.readdirSync(targetPath, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(targetPath, entry.name);
    const rel = path.relative(rootDir, full).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      if (SKIP_PREFIXES.some(p => (rel + '/').startsWith(p))) continue;
      collectFiles(full, rootDir, out);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if ((TEXT_EXTS.has(ext) || entry.name === 'pleiad') && !shouldSkipRel(rel)) {
        out.push({ abs: full, rel });
      }
    }
  }
  return out;
}

export function transformContent(content, relPath, phases) {
  // 1 行ごとの行末を保つ。テンプレート文字列の中の CRLF があるファイルを全体 CRLF に寄せないため。
  const parts = content.split(/(\r\n|\n|\r)/);
  let changed = false;
  let next = '';
  for (let i = 0; i < parts.length; i += 2) {
    const line = parts[i];
    const eol = parts[i + 1] ?? '';
    if (line.includes('legacy-name-ok')) {
      next += line + eol;
      continue;
    }
    let cur = line;
    if (phases.has('env')) cur = transformEnvLine(cur, relPath);
    if (phases.has('mcp')) cur = transformMcpLine(cur);
    if (phases.has('storage')) cur = transformStorageLine(cur, relPath);
    if (phases.has('imports')) cur = transformImportsLine(cur);
    if (cur !== line) changed = true;
    next += cur + eol;
  }
  return { text: changed ? next : content, changed };
}

function parseCli(argv) {
  let check = false;
  let dryRun = false;
  let help = false;
  let phases = new Set(['env', 'mcp', 'storage', 'imports']);
  const targets = [];
  for (const arg of argv) {
    if (arg === '--check') check = true;
    else if (arg === '--dry-run') dryRun = true;
    else if (arg === '-h' || arg === '--help') help = true;
    else if (arg.startsWith('--only=')) {
      const list = arg.slice('--only='.length).split(',').map(s => s.trim()).filter(Boolean);
      if (list.includes('all')) phases = new Set(['env', 'mcp', 'storage', 'imports']);
      else phases = new Set(list);
    } else if (!arg.startsWith('-')) {
      targets.push(arg);
    }
  }
  return { check, dryRun, help, phases, targets };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const { check, dryRun, help, phases, targets } = parseCli(process.argv.slice(2));
  if (help) {
    console.log('Usage: node scripts/codemods/rename-134.mjs [--check] [--dry-run] [--only=env,mcp,storage,imports] [paths...]');
    process.exit(0);
  }
  const roots = targets.length ? targets.map(t => path.resolve(ROOT, t)) : [ROOT];
  const files = [];
  for (const r of roots) {
    if (fs.existsSync(r)) collectFiles(r, ROOT, files);
  }
  const modified = [];
  for (const { abs, rel } of files) {
    const before = fs.readFileSync(abs, 'utf8');
    const { text, changed } = transformContent(before, rel, phases);
    if (!changed) continue;
    modified.push(rel);
    if (!check && !dryRun) fs.writeFileSync(abs, text, 'utf8');
  }
  if (check) {
    if (modified.length) {
      console.error(`rename-134: ${modified.length} file(s) need migration:`);
      for (const f of modified.slice(0, 40)) console.error(`  ${f}`);
      if (modified.length > 40) console.error(`  ... (+${modified.length - 40} more)`);
      process.exit(1);
    }
    console.log('rename-134: up to date (0 files need changes).');
    process.exit(0);
  }
  console.log(`rename-134: ${dryRun ? 'would update' : 'updated'} ${modified.length} file(s) [${[...phases].join(',')}].`);
}
