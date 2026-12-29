// 入力欄の `!`（シェルの行）で、人が打ったコマンドをホストのシェルで走らせる（docs/specs/host.md）。
// Claude と fake はここで走らせ、結果を次の発言と一緒にエージェントへ渡す（core/shell-runs.mjs）。Codex は app-server が走らせる。
//
// - シェル: PLEIAD_SHELL があればそれ。Windows は Git Bash（CLI の `!` の既定と同じ bash）、無ければ PowerShell。
//   ほかの OS は $SHELL、無ければ /bin/sh
// - 標準入力は渡さない（閉じる）。対話が要るコマンドは入力を待たずに終わるか、止めるまで止まっている
// - 上限の時間を過ぎたら、子のプロセスごと止める
import { run } from './process.mjs';
import { bootEnv } from './boot-env.mjs';
import { shellTreeKill } from './win-shell-kill.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { classifySystemMessages } from './system-messages.mjs';

/** 出力を貯める上限（stdout・stderr それぞれ）。越えた分は捨て、truncated を立てる */
export const OUTPUT_LIMIT = 256 * 1024;
/** 止めた・上限のシェルが終わってから、出力のパイプが閉じるのを待つ上限 */
const KILLED_CLOSE_GRACE_MS = 1000;
/** 自分で終わったシェルの後、出力のパイプが閉じるのを待つ上限（過ぎたら、パイプを握ったまま残ったプロセスがあるとみなして締める） */
export const EXIT_CLOSE_GRACE_MS = 2000;

// PowerShell は出力を、コンソールの文字コード（日本語の Windows は cp932）で書く。Pleiad は子の出力を UTF-8 で読むので、日本語が化ける
// （pleiad_shell の記録で、powershell の run 162 本のうち 23 本。コマンドレットの出力も、エラーの文面も）。
// 先に出力の文字コードを UTF-8（BOM なし）にする。入力側（`$OutputEncoding`。パイプで native に渡す文字）も揃える。
// 利用者のコマンドは、構文エラーの文面も UTF-8 で読めるよう、その設定の後で組み立てて走らせる（`&&` のように PowerShell 5.1 で通らない書き方の
// エラーは、設定より前の構文解析で出て化ける。化けた 25 本のうち 7 本）。同じスコープで走らせるので変数・関数は今までどおり。
// 終了コードは今までどおり、最後の文の成否（`$?`。失敗なら 1）で返す。コマンドラインの上限（32767 字）に近いときは包まず、先頭の設定だけ付ける
const PS_UTF8 = 'try{[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);$OutputEncoding=[Console]::OutputEncoding}catch{}';
export const powershellCommand = (command) => {
  const b64 = Buffer.from(command, 'utf8').toString('base64');
  const wrapped = [
    PS_UTF8,
    `$__plyCommand=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}'))`,
    // 行末のバッククォート（次の行へ続く）で終わるコマンドでも、控えの文が前の文の引数にならないよう、改行を 2 つ挟む
    '. ([scriptblock]::Create($__plyCommand+"`n`n"+\'$global:__plyOk=$?\'))',
    'if($global:__plyOk -eq $false){exit 1}',
  ].join('\n');
  return wrapped.length <= 30_000 ? wrapped : `${PS_UTF8};${command}`;
};

const argsFor = (file, command) => {
  const base = path.basename(file).toLowerCase().replace(/\.exe$/, '');
  if (base === 'powershell' || base === 'pwsh') return ['-NoProfile', '-NonInteractive', '-Command', powershellCommand(command)];
  if (base === 'cmd') return ['/d', '/s', '/c', command];
  return ['-c', command];
};

/** 走らせるシェル。{ file, name } か、見つからなければ null */
export function hostShell(env = process.env) {
  const configured = env.PLEIAD_SHELL || env.AGENT_HOST_SHELL; // legacy-name-ok
  if (configured) return { file: configured, name: path.basename(configured).replace(/\.exe$/i, '') };
  if (process.platform === 'win32') {
    const bash = [env.CLAUDE_CODE_GIT_BASH_PATH, 'C:/Program Files/Git/bin/bash.exe', 'C:/Program Files/Git/usr/bin/bash.exe'].filter(Boolean).find(p => fs.existsSync(p));
    if (bash) return { file: bash, name: 'bash' };
    const root = env.SystemRoot || 'C:/Windows';
    return { file: path.join(root, 'System32/WindowsPowerShell/v1.0/powershell.exe'), name: 'powershell' };
  }
  const file = env.SHELL && fs.existsSync(env.SHELL) ? env.SHELL : '/bin/sh';
  return { file, name: path.basename(file) };
}

/** command を走らせるシェルの起動 { file, args } */
export function shellCommand(command, env = process.env) {
  const { file } = hostShell(env);
  return { file, args: argsFor(file, command) };
}

// ---- 起動役（launcher）
//
// クラウドのホストでは、エージェントや利用者の設定が決めるコマンド（会話のシェル・Hooks・stdio の MCP）を、制御プロセスから直に起こさず、起動役に渡す。
// 起動役は [起動役, 実行ファイル, ...引数] で起こす。起動役の環境は、下の名前だけで全部組み立てる（制御プロセスの環境は継がせない）。

/** 起動役の場所を渡す起動用の変数 */
export const SHELL_LAUNCHER_ENV = 'PLEIAD_SHELL_LAUNCHER';
/** 起動役へ渡す変数の名前の接頭辞。起動役が外して、コマンドの側の名前に戻す */
export const SHELL_VAR_PREFIX = 'PLEIAD_SHELL_VAR_';
/** コマンドの作業フォルダー。制御プロセスが入れない場所もあるので、起動役の cwd ではなく値で渡す */
export const SHELL_CWD_ENV = 'PLEIAD_SHELL_CWD';
/** '1' なら、起動役の標準入力をコマンドへ渡す */
export const SHELL_STDIN_ENV = 'PLEIAD_SHELL_STDIN';
/** '1' なら、起動役が終わり方 { code, signal, leftover? } を fd 3 へ書く */
export const SHELL_STATUS_ENV = 'PLEIAD_SHELL_STATUS';
const LAUNCH_ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * シェル・Hooks・stdio の MCP の起こし方。判定はここだけに置く。
 * 起動用の変数はサーバーが起動の時に process.env から外すので bootEnv で読む。保持役の包み（shell-held-child）は
 * その値を持たないので、サーバーが決めた結果を run の行で受け取る。
 * @returns {{ launcher: string|null, required: boolean }} required は、起動役なしでは走らせない
 *   （クラウドのホストでは、起動役なしのコマンドは制御プロセスと同じ権限になる）
 */
export function shellLaunchPlan() {
  return { launcher: bootEnv(SHELL_LAUNCHER_ENV) || null, required: bootEnv('PLEIAD_KIND') === 'cloud' };
}

const usesLauncher = launch => Boolean(launch.launcher || launch.required);

/**
 * 設定に書かれたコマンド（stdio の MCP）に継がせる環境。起動役を通すホストでは何も継がせない（コマンドの側の環境が土台になる）
 */
export const inheritedEnv = (env, launch = shellLaunchPlan()) => (usesLauncher(launch) ? {} : env);

/**
 * 起動役へ渡す環境。変数の値はエージェントが決められる（`secrets.setVariable`・MCP の設定）ので、元の名前では載せない。
 * LD_PRELOAD・NODE_OPTIONS などを預けられても、接頭辞の付いた名前は起動役（制御側の権限）の実行に効かない。
 */
function launcherEnvironment(env) {
  const carried = {};
  for (const [name, value] of Object.entries(env ?? {})) {
    if (LAUNCH_ENV_NAME.test(name) && value != null) carried[SHELL_VAR_PREFIX + name] = String(value);
  }
  return carried;
}

/** 起動役を起こす場所。コマンドの作業フォルダーには、制御プロセスが入れないことがある */
const LAUNCHER_CWD = path.resolve('/');

/** コマンドを起こす包み（保持役の子）自身の作業フォルダー。起動役を通すときは、コマンドの作業フォルダーへ入らない */
export const wrapperCwd = (cwd, launch = shellLaunchPlan()) => (usesLauncher(launch) ? LAUNCHER_CWD : cwd || undefined);

/** 場所の指定が無いコマンドの作業フォルダー。起動役を通すホストは渡さない（起動役がエージェントの作業場所で起こす）。直に起こすホストはサーバーの作業フォルダー */
export const defaultCommandCwd = (cwd, launch = shellLaunchPlan()) => cwd ?? (usesLauncher(launch) ? undefined : process.cwd());

/**
 * 起動役を通して起こすときの { command, args, cwd, env }。起動役を使わないホストでは null（呼び出し側が直に起こす）。
 * 起動役が要るのに無ければ投げる（直の起動へ落とさない）。env はコマンドへ渡す変数だけ
 */
export function throughLauncher({ file, args = [], cwd, env = {}, stdin = false, status = false }, launch = shellLaunchPlan()) {
  if (!usesLauncher(launch)) return null;
  if (!launch.launcher) throw Object.assign(new Error('the cloud shell launcher is unavailable'), { code: 'SHELL_LAUNCHER_MISSING' });
  return { command: launch.launcher, args: [file, ...args], cwd: LAUNCHER_CWD, env: {
    ...launcherEnvironment(env), ...(cwd ? { [SHELL_CWD_ENV]: cwd } : {}), ...(stdin ? { [SHELL_STDIN_ENV]: '1' } : {}), ...(status ? { [SHELL_STATUS_ENV]: '1' } : {}),
  } };
}

/**
 * 起動役を通して 1 回走らせ、終わりを待つ（run() と同じ形の結果）。input を渡すと、コマンドの標準入力へ流す。
 * 起動役が起こせない・つながらないときも直の起動へ落とさず、その失敗・終了コードをそのまま返す
 */
export async function runThroughLauncher({ file, args, cwd, env, input = null }, options = {}, launch = shellLaunchPlan()) {
  let plan;
  try { plan = throughLauncher({ file, args, cwd, env, stdin: input !== null, status: true }, launch); }
  catch (error) {
    return { exitCode: null, signal: null, stdout: '', stderr: '', durationMs: 0, timedOut: false, stopped: Boolean(options.signal?.aborted), truncated: false, startError: error.message };
  }
  const { status, ...result } = await run(plan.command, plan.args, { ...options, input, cwd: plan.cwd, env: plan.env, stdio: ['ignore', 'pipe', 'pipe', 'pipe'] });
  let ended = null;
  try { ended = JSON.parse(status); } catch { /* 起動役が知らせる前に終わった。起動役の終了コードを使う */ }
  if (!ended || result.timedOut || result.stopped || result.startError) return result;
  return { ...result, exitCode: ended.code ?? null, signal: ended.signal ?? null, ...(ended.leftover ? { leftover: true } : {}) };
}

/**
 * コマンドを 1 回走らせる。
 * @returns Promise<{ exitCode, signal, stdout, stderr, durationMs, timedOut, stopped, truncated, leftover?, startError? }>
 *   exitCode は分からなければ null（止めた・上限・起動できない）
 *   leftover は、シェルは終わったが出力のパイプを握ったプロセスが残った（裏で起こしたサーバーなど。その後の出力は読まない）
 */
export function runHostShell({ command, cwd, timeoutMs, signal, onOutput = () => {}, env = process.env, passEnv = null, launch = shellLaunchPlan() }) {
  // シェルが終わっても、出力のパイプを握った子が残って close が来ないことがある。
  //   - 止めたとき: Git Bash のループを止めると、fork の途中の子が親を失って止まったまま残る（40 回に 1 回ほど）
  //   - 自分で終わったとき: PowerShell の `Start-Process -RedirectStandardOutput` で起こしたサーバーが、シェルの出力のパイプを継いで握り続ける
  //     （シェルの子でなくなるので、上限で木ごと止めても届かない。2026-10-18）
  // どちらも、シェルが終わってから少し待って締める。自分で終わったときは終了コードを残し、パイプが残ったこと（leftover）を返す（core/process.mjs の exitCloseGraceMs）
  const shell = shellCommand(command, env);
  const options = {
    cwd, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'],
    timeoutMs, signal, onOutput, maxOutputChars: OUTPUT_LIMIT, killTree: true,
    // Git Bash は Windows の親子関係が切れるので、taskkill だけでは中の処理が残る
    treeKill: shellTreeKill(shell.file),
    exitCloseGraceMs: EXIT_CLOSE_GRACE_MS, killedCloseGraceMs: KILLED_CLOSE_GRACE_MS,
  };
  // 起動役へ渡すのは passEnv に入れた名前の変数だけ
  if (usesLauncher(launch)) return runThroughLauncher({ ...shell, cwd, env: Object.fromEntries((passEnv ?? []).filter(name => Object.hasOwn(env, name)).map(name => [name, env[name]])) }, options, launch);
  return run(shell.file, shell.args, { ...options, env });
}

/**
 * エージェントへ渡す 2 行（Claude の CLI の `!` と同じ形。core/system-messages.mjs が同じ形で読む）。
 * 終了コードは CLI の形に入らないので、ここにも入れない（会話の記録の shellExits に控える）
 */
export function shellLines({ command, stdout, stderr }) {
  return [
    `<bash-input>${command}</bash-input>`,
    `<bash-stdout>${stdout ?? ''}</bash-stdout><bash-stderr>${stderr ?? ''}</bash-stderr>`,
  ];
}

/**
 * 履歴の `!` の行（kind: 'shell'）と、Pleiad が走らせた結果を照らす鍵。履歴で読んだときと同じ形に揃えてから取る
 * （classifySystemMessages を通す。改行・色の指定・末尾の空白の扱いがずれない）
 */
export function shellKey({ command, stdout, stderr }) {
  const [shell] = classifySystemMessages(shellLines({ command, stdout, stderr }).map(text => ({ role: 'user', text })));
  return messageShellKey(shell);
}

/** 読んだ履歴の kind: 'shell' の発言の鍵 */
export function messageShellKey(m) {
  return crypto.createHash('sha256').update(JSON.stringify([m?.command ?? '', m?.stdout ?? null, m?.stderr ?? null])).digest('hex').slice(0, 32);
}
