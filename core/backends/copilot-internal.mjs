// Copilot CLI の内部呼出し（題・次の発言の候補・bot の心拍・記憶の整理。core/internal-call.mjs。Issue #180）の置き場と設定。
//
// **Copilot CLI には履歴を残さない旗が無い**（`copilot --help` 1.0.129 に no-history・ephemeral の旗は無い）。どのモードも
// `$COPILOT_HOME/session-state/<session-id>/` に会話を保存する。そこで **呼出しごとに使い捨ての COPILOT_HOME と空の作業場所を作る**。
// 会話・索引はすべて使い捨ての場所に入り、利用者の `~/.copilot` には何も残らない。
//
// 認証: gh CLI のログインや環境変数のトークンはそのまま使える（COPILOT_HOME を分けても有効）。鍵束を使えない PC で
// config.json に保存したログインと BYOK の providers.json だけを写して引き継ぐ（MCP・hooks・skills・指示は写さない）。
// 会話アカウント（copilot-accounts.mjs）の内部呼出しは、写す元がそのアカウントの置き場で、環境変数のトークンは渡さない。
// 道具・MCP・指示は `--excluded-tools`（全内蔵ツール）・`--disable-builtin-mcps`・`--no-custom-instructions` で止め、
// 確認要求（session/request_permission）もすべて拒否する。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { acpPromptUsage, allocateInternalHome, removeHome, sweepInternal as sweepHomes } from './internal-home.mjs';

export { acpPromptUsage as promptUsage, removeHome };

/** 使い捨ての場所の親。PLEIAD_COPILOT_INTERNAL_HOME があればそこ（試験が自分の一時の置き場へ向ける） */
export const internalRoot = () => process.env.PLEIAD_COPILOT_INTERNAL_HOME || path.join(os.tmpdir(), 'pleiad-copilot-internal');

/** 前の Pleiad が残した使い捨ての場所を消す（名前の pid が生きていないものだけ） */
export const sweepInternal = (root = internalRoot()) => sweepHomes(root);

/**
 * Copilot CLI 1.0.129 の内蔵ツール（`copilot help` と公式の Tool availability values）。
 * `--excluded-tools` に渡して、内部呼出しではどの道具も使えないようにする。
 */
// write_bash・write_powershell は公式の表にあるが、1.0.129 の --excluded-tools は「知らない名前」として標準出力に Info を出し、
// その行が発言の本文に混ざる（実測）。確かめた名前だけを渡す
export const COPILOT_INTERNAL_EXCLUDED_TOOLS = Object.freeze([
  'bash', 'powershell', 'list_bash', 'list_powershell', 'read_bash', 'read_powershell', 'stop_bash', 'stop_powershell',
  'apply_patch', 'create', 'edit', 'view', 'list_agents', 'read_agent', 'task', 'write_agent', 'ask_user', 'glob', 'grep', 'rg', 'run_program',
  'skill', 'web_fetch',
]);

/** 内部呼出しの起動の引数（ACP の前後は copilot-acp.mjs が付ける） */
export const COPILOT_INTERNAL_ARGS = Object.freeze([
  '--no-auto-update', '--no-custom-instructions', '--disable-builtin-mcps',
  '--excluded-tools', COPILOT_INTERNAL_EXCLUDED_TOOLS.join(','),
]);

/** 利用者の Copilot の置き場（config.json の認証を写す元） */
export function copilotHome(env = process.env) {
  return path.resolve(env.COPILOT_HOME || path.join(os.homedir(), '.copilot'));
}

/**
 * Copilot の内部呼出し 1 回分の使い捨てホームを作る。
 * @returns {Promise<{ home: string, work: string, env: Record<string, string> }>}
 */
export async function prepareCopilotInternalHome({ sourceHome = copilotHome(), baseEnv = process.env, root = internalRoot() } = {}) {
  const home = allocateInternalHome(root);
  const work = path.join(home, 'work');
  try {
    await fs.mkdir(work, { recursive: true, mode: 0o700 });
    // 鍵束を使えない PC のログイン（config.json）と BYOK の定義（providers.json）。無ければ gh CLI のログインや環境変数のトークンで認証する
    for (const name of ['config.json', 'providers.json']) {
      let text = null;
      try { text = await fs.readFile(path.join(sourceHome, name), 'utf8'); } catch {}
      if (text) await fs.writeFile(path.join(home, name), text, { encoding: 'utf8', mode: 0o600 });
    }
    const env = { ...baseEnv, COPILOT_HOME: home, COPILOT_AUTO_UPDATE: 'false' };
    // 内部呼出しに利用者の Pleiad の接続情報は渡さない
    for (const key of Object.keys(env)) if (/^(AGENT_BROWSER_|PLEIAD_CONTROL_|PLEIAD_SHELL_|PLEIAD_COMPUTER_|PLEIAD_MCP_RELAY_)/.test(key)) delete env[key];
    return { home, work, env };
  } catch (error) {
    await removeHome(home);
    throw error;
  }
}
