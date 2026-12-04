// Antigravity（`agy`）の内部呼出し（題・次の発言の候補・bot の心拍・記憶の整理。core/internal-call.mjs。Issue #180）の置き場と道具。
//
// **agy には履歴に残さない旗が無い**（`agy --help`・`agy acp --help` の 1.5.24 に no-history・ephemeral の旗は無い。2026-12-05 に確認）。
// ACP の 1 回（session/new → session/prompt）も `--print` も、~/.gemini/antigravity-cli/ の conversations・brain・annotations・要約の DB に
// 1 件ずつ残し、利用者の /resume の一覧と `agy --continue` に出る。「作って消す」では、消す前に止まった・落ちた回が残る。
// そこで **agy の `~` そのもの（USERPROFILE と HOME）を、呼出しごとの使い捨ての場所へ向ける**。agy が書く会話はすべてその場所に入り、
// 利用者の ~/.gemini には何も書かれない（成功・中断・強制終了のどれでも。実機 1.5.24 で前後の一覧を比べた。2026-12-05）。
// ログインは Windows の資格情報（gemini:antigravity）にあり、`~` を替えてもそのまま通る。2 つ目以降のアカウントは、トークンのファイルを
// その場所へ写し、ファイル保存（AGY_CLI_FORCE_FILE_TOKEN_STORAGE）で起こす（印をログで確かめる。鍵束へ黙って戻さない）。
//
// 道具は持たせない: 作業場所（<home>/work）の .agents/agents に、道具も MCP も Skills も持たない主エージェント（ply-internal）を置き、
// `--agent` で選ぶ。利用者の hooks・MCP・Skills・プラグインは ~/.gemini の下にあるので、`~` を替えた agy からは見えない。
// 残る道具は agy の組み込みの manage_task だけ（ファイル・シェルの道具は無い。実機で確かめた）。確認の要る要求は拒否する。
//
// 使い捨ての場所は一時フォルダーの下（データ置き場には置かない。1 回 2 MB ほど）。`<pid>-<乱数>` の名前で呼出しごとに作り、終わったら消す。
// Pleiad が落ちて消せなかった分は、次の呼出しの前に、名前の pid が生きていないものを消す（履歴の保証は片付けに頼らない。利用者の置き場とは別の場所なので）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FILE_STORAGE_ENV, TOKEN_FILE_NAME } from './antigravity-acp.mjs';
import { acpPromptUsage, allocateInternalHome, removeHome, sweepInternal as sweepHomes } from './internal-home.mjs';

export { removeHome };

/** 内部呼出しに使う、道具の無い主エージェントの名前（agent.md の name と `--agent`） */
export const INTERNAL_AGENT = 'ply-internal';

/** 使い捨ての場所の親。AGENT_HOST_AGY_INTERNAL_HOME があればそこ（試験が自分の一時の置き場へ向ける） */
export const internalRoot = () => process.env.AGENT_HOST_AGY_INTERNAL_HOME || path.join(os.tmpdir(), 'pleiad-agy-internal');

/** 前の Pleiad が残した使い捨ての場所を消す（名前の pid が生きていないものだけ） */
export const sweepInternal = (root = internalRoot()) => sweepHomes(root);

const AGENT_MD = ['---', `name: ${INTERNAL_AGENT}`, 'description: "internal"', 'mainAgent: true', 'subagent: false', 'hidden: true',
  'inheritCustomizations: false', 'inheritMcp: false', 'mcpServers: []', 'tools: []', '---', '', '# Internal', '',
  'Answer the request directly in text. Do not use tools.', ''].join('\n');

/**
 * 呼出し 1 回の使い捨ての場所を作る。tokenFile（2 つ目以降のアカウントのトークンのファイル）があれば写してファイル保存で起こす。
 * 返す profile は AgyAcp にそのまま渡せる形（agyLaunchProfile と同じ鍵。guard のときは assertFileStorage でログの印を確かめる）
 * @returns {Promise<{ home: string, work: string, profile: object }>}
 */
export async function prepareInternalHome({ tokenFile = null, root = internalRoot() } = {}) {
  const home = allocateInternalHome(root);
  const work = path.join(home, 'work');
  const agentDir = path.join(work, '.agents', 'agents', INTERNAL_AGENT);
  try {
    await fs.promises.mkdir(agentDir, { recursive: true, mode: 0o700 });
    await fs.promises.writeFile(path.join(agentDir, 'agent.md'), AGENT_MD);
    let logFile = null;
    if (tokenFile) {
      const appData = path.join(home, '.gemini', 'antigravity-cli');
      await fs.promises.mkdir(appData, { recursive: true, mode: 0o700 });
      await fs.promises.copyFile(tokenFile, path.join(appData, TOKEN_FILE_NAME));
      await fs.promises.chmod(path.join(appData, TOKEN_FILE_NAME), 0o600).catch(() => {});
      logFile = path.join(home, 'agy.log');
    }
    const profile = {
      key: 'internal',
      args: ['--agent', INTERNAL_AGENT, '--disable-telemetry', ...(logFile ? ['--log-file', logFile] : [])],
      env: { USERPROFILE: home, HOME: home, ...(tokenFile ? { [FILE_STORAGE_ENV]: '1' } : {}) },
      guard: Boolean(tokenFile), logFile,
    };
    return { home, work, profile };
  } catch (error) {
    await removeHome(home);
    throw error;
  }
}

/**
 * 1 つ目（OS 資格情報ストア）の内部呼出しでは、親プロセスから引き継いだ AGY_CLI_FORCE_FILE_TOKEN_STORAGE を外す。
 * 残っていると使い捨てホーム内の空のファイルを探して -32000 で落ちる（実機 1.5.24 で確認）。
 */
export function internalEnv(baseEnv, profile) {
  const env = { ...(baseEnv ?? process.env) };
  if (!profile?.guard) delete env[FILE_STORAGE_ENV];
  return env;
}

/** ACP の prompt の返り（usage）を、internal-call の形にする */
export const promptUsage = acpPromptUsage;

/** 軽い用（題・候補・心拍）に使うモデル。一覧にある Flash の low、無ければ Flash。どちらも無ければ null（一覧の既定へ） */
export function lightModel(models) {
  const ids = Object.keys(models ?? {}).filter(Boolean);
  return ids.find((id) => /flash/i.test(id) && /-low$/i.test(id)) ?? ids.find((id) => /flash/i.test(id)) ?? null;
}
