// エージェントの CLI の更新（設定 › エージェントの版の行の［更新］）。
// 走らせるのは、今使っている実行ファイルに、エージェントの記述（core/backends/agents.mjs の cli.update）の引数を付けたものだけ。
// 画面・API からコマンド・パス・引数を受け取らない。CLI の出力は失敗の分類（権限が無い／それ以外）にだけ使い、外へ返さない（パスなどが入る）。
import fs from 'node:fs';
import os from 'node:os';
import { AGENTS } from './backends/agents.mjs';
import { compareCliVersions, executableCommand, installCommandOf } from './cli-installation.mjs';
import { runBackground } from './process.mjs';

/** 1 回の更新の上限。本体の取得（300 MB ほど）が遅い回線でも終わる長さで、返ってこない CLI を残さないための止め */
export const CLI_UPDATE_TIMEOUT_MS = 20 * 60_000;
/** 更新した直後の最初の起動の上限。ウイルス対策の走査で、ふだんの版の読み取りより長くかかる */
const FIRST_START_TIMEOUT_MS = 30_000;
const OUTPUT_CHARS = 64_000;
const DENIED = /\b(?:EACCES|EPERM)\b|permission denied|access is denied|insufficient permissions|operation not permitted/i;
// 使用中のファイルを置き換えられなかった失敗。Windows の npm は EPERM も一緒に書くが、権限の話ではない
const BUSY = /\bEBUSY\b|resource busy|being used by another process/i;

const realPath = (file) => {
  try { return (fs.realpathSync.native ?? fs.realpathSync)(file); } catch { return file; }
};

/**
 * その実行ファイルを Pleiad から更新できるか。更新の仕方の記述が無いもの・実行ファイルが無いものは null。
 * runnable: false は Pleiad から更新できない入れ方で、command は人が打つコマンド（確かめたものが無ければ null）
 */
export function cliUpdatePlan(id, executable, { platform = process.platform, exists = fs.existsSync, resolve = realPath } = {}) {
  const cli = AGENTS[id]?.cli;
  if (!cli?.update || !executable?.path || executable.missing) return null;
  const file = String(resolve(executable.path)).replace(/\\/g, '/');
  const manual = cli.update.manual?.({ source: executable.source ?? null, file, platform, exists }) ?? null;
  return manual ? { runnable: false, command: manual.command ?? null } : { runnable: true, command: [cli.exe, ...cli.update.args].join(' ') };
}

/** 失敗のときに人へ案内するコマンド。権限が無いときは公式の入れ直し、それ以外は同じ更新を自分で打つもの */
export function cliUpdateHelp(id, reason, plan) {
  return reason === 'denied' ? installCommandOf(id) : plan?.command ?? null;
}

/** 更新の子に渡す環境変数。エージェントの会話の中から起こされたときに残る印（記述の dropEnv で始まる名前）を外す */
export function cliUpdateEnv(id, env = process.env) {
  const drop = AGENTS[id]?.cli?.update?.dropEnv ?? [];
  return Object.fromEntries(Object.entries(env).filter(([key]) => !drop.some((prefix) => key.toUpperCase().startsWith(prefix))));
}

/**
 * 1 回更新する。inspect は実行ファイルの状態（inspectCliSelection の形）を読む関数。
 * 成功は終了コードではなく、読み直した版が上がったことで決める（claude update は、更新できない入れ方でも正常に終わる）。
 * @returns {Promise<{ ok: true } | { ok: false, reason: 'denied' | 'failed' }>}
 */
export async function updateCli(id, { inspect, run = runBackground, env = process.env, home = os.homedir(), timeoutMs = CLI_UPDATE_TIMEOUT_MS } = {}) {
  const before = inspect().effective;
  const update = AGENTS[id]?.cli?.update;
  const argv = update && before?.path ? executableCommand(id, before.path, update.args) : null;
  if (!argv) return { ok: false, reason: 'failed' };
  // 作業場所はホーム。Pleiad の作業フォルダーにあるプロジェクトの設定（.npmrc など）を読ませない
  const options = { cwd: home, env: cliUpdateEnv(id, env), maxOutputChars: OUTPUT_CHARS };
  const result = await run(argv[0], argv.slice(1), { ...options, timeoutMs });
  const version = executableCommand(id, before.path, ['--version']);
  // 版の読み直し（inspect）は同期で待つので、最初の遅い起動はここで済ませる
  if (version) await run(version[0], version.slice(1), { ...options, timeoutMs: FIRST_START_TIMEOUT_MS });
  const after = inspect({ forceProbe: true }).effective;
  if (after?.version && before.version && compareCliVersions(after.version, before.version) > 0) return { ok: true };
  const said = `${result.stdout}\n${result.stderr}\n${result.startError ?? ''}`;
  return { ok: false, reason: !result.timedOut && DENIED.test(said) && !BUSY.test(said) ? 'denied' : 'failed' };
}
