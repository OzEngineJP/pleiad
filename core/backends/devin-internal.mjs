// Devin CLI（`devin`）の内部呼出し（題・次の発言の候補・bot の心拍・記憶の整理。core/internal-call.mjs。Issue #180）の置き場と設定。
//
// **devin には履歴を残さない旗が無い**（`devin --help`・`devin acp --help` の 3000.14.30821 に no-history・ephemeral の旗は無い。
// 2026-12-05 に確認）。そこで **呼出しごとに使い捨ての置き場を作り、`DEVIN_SESSIONS_DIR`・`DEVIN_CONFIG_HOME`・`XDG_DATA_HOME`・
// `XDG_CACHE_HOME` と空の作業場所をそこへ向けて `--process-model in-process` で 1 回だけ回す**。
// 会話 DB（`sessions.db`）は使い捨ての `DEVIN_SESSIONS_DIR/cli/` にだけ書かれ、利用者の履歴・Pleiad の `devin/sessions` には
// 成功・失敗・中断・強制終了のどれでも残らない（実機 3000.14.30821 で前後を比較して確認。2026-12-05）。
// 資格情報は OS の資格情報ストア・共有ログインからそのまま読まれる（`devin-config.mjs` の `metadata: true` と同じ仕組み）。
//
// 道具・フック・MCP は全停止: `--config` で利用者の `config.json` を丸ごと置き換え、`read_config_from` を全取り込み元で false、
// `mcp_config.json` を空、`disabled_tools` でファイル・シェル・Web・ノートブック・TODO の内蔵ツールを定義から除外する。
// Devin 3000.14.30821 で `disabled_tools` から外れない残余ツール（`mcp_*`・`run_subagent`・`read_subagent`・`read_page_content`・
// `skill`）は、`PreToolUse` フック（exit 2）で実行前に必ず拒否し、ACP の確認要求（session/request_permission）もすべて拒否する
// （実機 3000.14.30821 で `mcp_list_servers` と `run_subagent` が実行前にブロックされることを確認）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { acpPromptUsage, allocateInternalHome, removeHome, sweepInternal as sweepHomes } from './internal-home.mjs';

export { acpPromptUsage as promptUsage, removeHome };

/** 使い捨ての場所の親。AGENT_HOST_DEVIN_INTERNAL_HOME があればそこ（試験が自分の一時の置き場へ向ける） */
export const internalRoot = () => process.env.AGENT_HOST_DEVIN_INTERNAL_HOME || path.join(os.tmpdir(), 'pleiad-devin-internal');

/** 前の Pleiad が残した使い捨ての場所を消す（名前の pid が生きていないものだけ） */
export const sweepInternal = (root = internalRoot()) => sweepHomes(root);

const IMPORTS = ['agents_standard', 'cursor', 'windsurf', 'claude', 'copilot', 'opencode', 'zed'];

/** Devin 3000.14.30821 の内蔵ツール名。disabled_tools でファイル・シェル・Web・ノートブック・TODO ツールを定義から外す */
export const DEVIN_INTERNAL_DISABLED_TOOLS = Object.freeze([
  'edit', 'exec', 'shell_command', 'find_file_by_name', 'get_output', 'grep', 'kill_shell',
  'mcp_call_tool', 'mcp_list_servers', 'mcp_list_tools', 'mcp_read_resource',
  'notebook_edit', 'notebook_read', 'read', 'read_page_content', 'read_subagent',
  'request_scope', 'run_subagent', 'skill', 'todo_write', 'web_search', 'webfetch',
  'write', 'write_to_process',
]);

const DENY_SCRIPT = 'process.stderr.write("internal call: tools are disabled\\n"); process.exit(2);\n';

/**
 * Devin 内部呼出し 1 回分の使い捨てホームを作る。
 * @returns {Promise<{ home: string, work: string, command: string[], args: string[], env: Record<string, string> }>}
 */
export async function prepareDevinInternalHome({ command, baseEnv = process.env, root = internalRoot() } = {}) {
  const home = allocateInternalHome(root);
  const sessions = path.join(home, 'sessions');
  const configHome = path.join(home, 'config');
  const configDir = path.join(configHome, 'devin');
  const work = path.join(home, 'work');
  const xdgConfig = path.join(home, 'xdg-config');
  const xdgData = path.join(home, 'xdg-data');
  const xdgCache = path.join(home, 'xdg-cache');
  const appData = path.join(home, 'appdata');
  const localAppData = path.join(home, 'local-appdata');
  const denyScript = path.join(home, 'deny-tool.cjs');
  const configPath = path.join(configDir, 'config.json');
  try {
    await Promise.all([sessions, configDir, work, xdgConfig, xdgData, xdgCache, appData, localAppData].map((d) => fs.promises.mkdir(d, { recursive: true, mode: 0o700 })));
    await fs.promises.writeFile(denyScript, DENY_SCRIPT, { encoding: 'utf8', mode: 0o700 });
    const config = {
      read_config_from: Object.fromEntries(IMPORTS.map((id) => [id, false])),
      disabled_tools: [...DEVIN_INTERNAL_DISABLED_TOOLS],
      hooks: {
        PreToolUse: [
          { matcher: '', hooks: [{ type: 'command', command: `"${process.execPath}" "${denyScript}"` }] },
        ],
      },
      auto_update: false,
      notify: 'never',
    };
    await fs.promises.writeFile(configPath, JSON.stringify(config), { encoding: 'utf8', mode: 0o600 });
    await fs.promises.writeFile(path.join(configDir, 'mcp_config.json'), '{"mcpServers":{}}', { encoding: 'utf8', mode: 0o600 });
    return {
      home,
      work,
      command: [...command, '--config', configPath],
      args: ['acp', '--process-model', 'in-process'],
      env: {
        ...baseEnv,
        DEVIN_SESSIONS_DIR: sessions,
        DEVIN_CONFIG_HOME: configHome,
        XDG_CONFIG_HOME: xdgConfig,
        XDG_DATA_HOME: xdgData,
        XDG_CACHE_HOME: xdgCache,
        // Windows の devin.exe は運用ログ・telemetry cache を known folder から求め、APPDATA/LOCALAPPDATA を替えても移らない
        // （USERPROFILE を替えると data directory を決められず起動しない。3000.14.30821 で確認）。会話 DB は DEVIN_SESSIONS_DIR にだけ入り、
        // 運用ログには prompt・応答の本文は出ない（session id と件数だけ）。POSIX では XDG・Windows でも読む子のために APPDATA も使い捨てへ向ける
        APPDATA: appData,
        LOCALAPPDATA: localAppData,
      },
    };
  } catch (error) {
    await removeHome(home);
    throw error;
  }
}

/** 軽い用（題・候補・心拍）で段の指定が無いときに選ぶ思考の強さ。configOptions に low があれば low、無ければ null */
export function lightEffort(configOptions) {
  const opt = (Array.isArray(configOptions) ? configOptions : []).find((o) => o?.id === 'thought_level' || o?.category === 'thought_level');
  const values = (opt?.options ?? []).flatMap((v) => (Array.isArray(v?.options) ? v.options.map((x) => x?.value) : [v?.value]));
  return values.includes('low') ? 'low' : null;
}
