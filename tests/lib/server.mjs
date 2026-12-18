import { dataDirFromEnv } from '../../core/paths.cjs';
// テスト用に core/server.mjs を別プロセスで起動する。
//
// ポートは 0 を渡して OS に空きを選ばせる。だから 7420 が塞がっていても、
// 普段使いのサーバが動いたままでも衝突しない。実際のポートは起動メッセージから読む。
// sidecar（AGENT_HOST_DATA）も使い捨ての場所へ逃がし、普段の ~/.pleiad を汚さない。
import './source-read-guard.cjs';
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defaultHolderRoot } from '../../core/process.mjs';
import { connectHolder } from '../../core/holder/client.mjs';
import { assertNotGuarded } from "../../core/test-guard.mjs";
import { serverBaseEnv } from "./inherited-env.mjs";
import { restartMode } from "./restart.mjs";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");


const LAUNCHED = /http:\/\/(localhost|[\d.]+|\[[\da-f:]+\]):(\d+)\/\?token=(\S+)/i;
const testHolders = new Map();

/** suite が終了した後、テストサーバーが使った保持役が idle で終了するまで待つ。終わらなかったものは止めて、漏れとして返す */
export async function waitForTestHolders({ timeoutMs = 12_000 } = {}) {
  const entries = [...testHolders.values()];
  testHolders.clear();
  const found = (await Promise.all(entries.map(async entry => {
    try {
      const client = await connectHolder(entry);
      const holder = { ...entry, client, pid: client.pid };
      client.close();
      return holder;
    } catch (error) {
      if (error?.code === 'HOLDER_NONE' || error?.code === 'ENOENT' || error?.code === 'ECONNREFUSED') return null;
      return { ...entry, error: error?.message ?? String(error) };
    }
  }))).filter(Boolean);
  if (!found.length) return [];

  const alive = holder => {
    if (!holder.pid) return false;
    try { process.kill(holder.pid, 0); return true; }
    catch (error) { return error.code === 'EPERM'; }
  };
  const end = Date.now() + timeoutMs;
  while (Date.now() < end && found.some(alive)) await new Promise(resolve => setTimeout(resolve, 100));
  const remaining = found.filter(alive);
  if (!remaining.length) return [];

  // suite 終了時にだけ使うテスト置き場の最終回収。通常停止・再起動では保持役へ shutdown を送らない。
  const connected = await Promise.all(remaining.map(async holder => {
    try { return await connectHolder(holder); } catch { return null; }
  }));
  for (const client of connected) if (client) client.shutdown();
  const forcedEnd = Date.now() + 5000;
  while (Date.now() < forcedEnd && remaining.some(alive)) await new Promise(resolve => setTimeout(resolve, 100));
  for (const client of connected) client?.close();
  // 置き場が消えていてつなげない保持役は、試験が起こしたものの pid なので直に止める
  for (const holder of remaining) if (alive(holder)) { try { process.kill(holder.pid); } catch { /* 既に終わっている */ } }
  await new Promise(resolve => setTimeout(resolve, 200));
  // 回収できても漏れとして出す（idle で終わらない保持役は、本番でも残る。黙って止めると次の漏れが見えない）
  return remaining.map(holder => `保持役 pid ${holder.pid} が子も親も無いのに ${timeoutMs}ms で終わらなかった（${alive(holder) ? '止めても残った' : '最後に止めた'}。${holder.dataDir}）`);
}

/**
 * サーバを起動し、ready になるまで待つ。
 * @param env サーバプロセスに足す環境変数（PLEIAD_GRACE_MS など）
 * @param dataDir sidecar の置き場。使い捨ての場所を渡すこと
 * @param entry 起動するスクリプト（既定は core/server.mjs。parentPort の身代わりを置く tests/lib/parent-port-server.mjs など）
 * @param args entry の後ろに付ける引数
 * @param lazy 待ち受けるのを待たず、起こしてすぐ返す
 *   返り値の ready() が待ち受けるまで待ち、port を決める。起動前に終われば ready() が投げる
 */
export async function startServer({ env = {}, dataDir, timeoutMs = 90_000, entry = path.join(ROOT, "core", "server.mjs"), args = [], lazy = false, ipc = false } = {}) {
  // 呼び出し側がトークンを渡したらそれを使う（起こし直すときに、前のサーバーと同じトークンで起こす。tests/lib/restart.mjs）
  const token = env.PLEIAD_TOKEN || crypto.randomBytes(12).toString("hex");
  // 夜の記憶整理（core/memory/learn.mjs）は、起動のときに一度「追いつく」実行をし、そのときの会話・投稿を読んで隠れた learner 会話を作る。
  // 負荷で起動直後の読み取りが遅れると、テストが投稿した直後や runTurn の最中にその会話が走り、その session イベントを
  // ws-client.runTurn が自分の会話と取り違える（会話が control-info の返事でなく {"memories":[]} になる）。テストの server は止めておく。
  // 確かめるテストは prefs.json に memoryAutoLearn: true を置いてから起動する。
  // 次の発言の候補（core/prompt-suggestions.mjs）も止めておく（ターンのたびに候補を作る裏の 1 回が、ターンや保持役の数え方の試験に混ざる）。
  // 確かめるテスト（server-prompt-suggestions）は起動後に設定でオンにする
  // 本物のデータ置き場（PLEIAD_TEST_GUARD_HOME。tests/lib/test-env.mjs）には、prefs.json を置くことも、サーバーを立てることもしない
  // env だけで置き場を渡す試験（審査用の初回起動など）は、設定を書かず空のまま起動する。
  const seedPrefs = Boolean(dataDir);
  dataDir = dataDirFromEnv(env) ?? dataDir;
  if (dataDir) assertNotGuarded(dataDir, "start a test server on", { ...process.env, ...env });
  if (seedPrefs) {
    const file = path.join(dataDir, "prefs.json");
    let prefs = {};
    try { prefs = JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* 無ければ空から */ }
    if (prefs.memoryAutoLearn === undefined || prefs.composerSuggestions === undefined) {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ memoryAutoLearn: false, composerSuggestions: false, ...prefs }));
    }
  }
  const testRoot = dataDir ?? dataDirFromEnv() ?? os.tmpdir();
  const childEnv = {
      // main がサーバーを起こすときにだけ渡す変数（PLEIAD_HANDOVER・SERVER_LOG・RUNTIME_KEY など。core/boot-env.mjs）と、Pleiad が会話のシェルへ渡す
      // PLEIAD_CLI_*・PLEIAD_CONTROL_* などは、実行元から継がない（tests/lib/inherited-env.mjs の serverBaseEnv）。test-env を読まずに startServer を使う入口
      // （tests/browser/*）でも、インストール版の実行場所・server.log・Ply.exe へ向かない。確かめるテストは env で渡す
      ...Object.fromEntries(Object.entries(serverBaseEnv(process.env)).filter(([key]) => !key.toUpperCase().startsWith('DEVIN_') && !key.toUpperCase().startsWith('GROK_') && !key.toUpperCase().startsWith('XAI_') && !key.toUpperCase().startsWith('COPILOT_') && !['WINDSURF_API_KEY', 'GH_TOKEN', 'GITHUB_TOKEN'].includes(key.toUpperCase()))),
      // test-env を読まないブラウザー試験でも、予算の行で履歴の位置や偽の CLI の台本が変わらないようにする。
      // 予算を確かめる試験は下の ...env で空文字を渡す。
      PLEIAD_TEST_NO_BUDGET_NOTE: process.env.PLEIAD_TEST_NO_BUDGET_NOTE ?? '1',
      // test-env を読まない入口でも、実 Devin・Grok の起動と継承した資格情報の利用を防ぐ。
      // Devin・Grok の試験だけが env で身代わりを指定する。
      PLEIAD_DEVIN_BIN: 'missing-pleiad-test-devin-cli',
      PLEIAD_GROK_BIN: 'missing-pleiad-test-grok-cli',
      GROK_HOME: path.join(testRoot, 'grok-home'),
      PLEIAD_COPILOT_BIN: 'missing-pleiad-test-copilot-cli',
      COPILOT_HOME: path.join(testRoot, 'copilot-home'),
      DEVIN_CONFIG_HOME: path.join(testRoot, 'devin-config'),
      DEVIN_SESSIONS_DIR: path.join(testRoot, 'devin-sessions'),
      PLEIAD_PORT: "0",
      PLEIAD_TOKEN: token,
      // 保持役（core/holder/）は、子も親も居なくなったら 5 秒で終わる。テストの後片付けで保持役のプロセスを残さない
      PLEIAD_HOLDER_BOOT_IDLE_MS: "5000",
      // 委譲の振り分け用の使用量を定期的に取らない（agy などの子プロセスを勝手に起こさない）。確かめるテストは "on" を渡す
      PLEIAD_ROUTING_USAGE: "off",
      // 自動選択（OpenRouter の判定のモデル）へは送らない。キーを登録するテストは偽の自動選択を渡す
      PLEIAD_OPENROUTER_API: "http://127.0.0.1:9",
      // 通話モード（core/voice/）の OpenRouter へは送らない。通話を確かめるテストは偽の送り先（tests/lib/fake-openrouter.mjs）を渡す
      PLEIAD_VOICE_API: "http://127.0.0.1:9",
      // Plus の共同編集（core/server.mjs の connectCollab。既定は本番の collab.pleiad.dev）へはつながない。
      // 偽の Plus の共同編集を使うテストは、その /collab を渡す（tests/lib/plus-host.mjs の startPlusHost）
      PLEIAD_PLUS_COLLAB_URL: "ws://127.0.0.1:9/collab",
      // ノートテイカーの話者を分けるモデル（core/voice/voiceprint.mjs）を取りに行かない（約 28 MB）
      PLEIAD_VOICE_MODEL: "off",
      // 聞き取りのモデル（core/voice/stt-local.mjs。約 460 MB）を取らず、決まった文字を返す偽の子で読む
      PLEIAD_TTS_RUNNER: path.join(ROOT, "tests", "lib", "fake-tts-runner.mjs"),
      PLEIAD_STT_RUNNER: path.join(ROOT, "tests", "lib", "fake-stt-runner.mjs"),
      // worktree（git worktree）は作らない。cwd がこのリポジトリのテストが <リポジトリ>.pleiad に作業場所を残すため。
      // 確かめるテスト（server-worktree）は一時のリポジトリを cwd にして "on" を渡す
      PLEIAD_WORKTREES: "off",
      // agent-browser のデーモンを先に起こさない。偽の中継のテストが PATH の上の本物を起こし、ターンの cwd を掴んだまま残すため
      PLEIAD_AGENT_BROWSER_PRESTART: "off",
      // 言語は日本語に固定する。テストは日本語の文言に依存している（CI の OS の言語で変わらないように）
      PLEIAD_LOCALE: process.env.PLEIAD_LOCALE || "ja",
      // Antigravity・Grok・Devin・OpenCode の内部呼出しの使い捨てホームは、利用者の一時フォルダーでなくデータ置き場の下に
      PLEIAD_AGY_INTERNAL_HOME: path.join(testRoot, "pleiad-agy-internal"),
      PLEIAD_GROK_INTERNAL_HOME: path.join(testRoot, "pleiad-grok-internal"),
      PLEIAD_DEVIN_INTERNAL_HOME: path.join(testRoot, "pleiad-devin-internal"),
      PLEIAD_OPENCODE_INTERNAL_HOME: path.join(testRoot, "pleiad-opencode-internal"),
      PLEIAD_COPILOT_INTERNAL_HOME: path.join(testRoot, "pleiad-copilot-internal"),
      // バックエンドが出したイベントを契約（core/backends/contract.mjs）に照らし、外れたら [backend-contract] の行を出させる。
      // 下の stop() がその行を見つけたら落とす（どの試験のサーバーでも、契約に外れたイベントを見逃さない）
      PLEIAD_BACKEND_CONTRACT: "strict",
      // OpenCode の会話の DB・資格情報の置き場（core/backends/opencode.mjs）。利用者の本物（~/.local/share/opencode）を読まない
      PLEIAD_OPENCODE_DATA: path.join(testRoot, "opencode-data"),
      // コンテキスト探索の home（agy が発言の前に足すネイティブの指示ファイルなど）。利用者の本物（~/.gemini など）を読まない
      PLEIAD_SCAN_HOME: path.join(testRoot, "scan-home"),
      ...env,
      ...(dataDir ? { AGENT_HOST_DATA: dataDir, PLEIAD_DATA: dataDir } : {}),
  };
  const holderDataDir = childEnv.AGENT_HOST_DATA;
  if (holderDataDir) {
    const holderRoot = childEnv.PLEIAD_RUNTIME_ROOT || defaultHolderRoot(holderDataDir);
    testHolders.set(`${path.resolve(holderDataDir).toLowerCase()}\n${path.resolve(holderRoot).toLowerCase()}`, { dataDir: holderDataDir, root: holderRoot });
  }
  const child = spawn(process.execPath, [entry, ...args], {
    cwd: ROOT,
    env: childEnv,
    stdio: ipc ? ["ignore", "pipe", "pipe", "ipc"] : ["ignore", "pipe", "pipe"],
  });

  // 落ちたときに何が起きていたか言えるよう、直近の出力だけ手元に残す
  const log = [];
  // 契約に外れたイベント（[backend-contract] の行）。直近の出力と違い、捨てずに全部持つ
  const contract = [];
  // 番号を振った出力の行（試験が「この行が出るまで待つ」ため。mark・lines・waitLine）。直近の出力（log）より長く、2,000 行まで持つ
  const numbered = [];
  let lineNo = 0;
  const lineWaiters = new Set();
  const keep = (chunk) => {
    for (const line of String(chunk).split(/\r?\n/)) {
      if (!line.trim()) continue;
      if (line.includes("[backend-contract]")) contract.push(line.trim());
      log.push(line);
      if (log.length > 200) log.shift();
      const row = { n: ++lineNo, line };
      numbered.push(row);
      if (numbered.length > 2000) numbered.shift();
      for (const w of lineWaiters) w(row);
    }
  };
  child.stdout.on("data", keep);
  child.stderr.on("data", keep);

  const tail = (n = 20) => log.slice(-n).join("\n").replaceAll(token, "[redacted]");

  const waiting = new Promise((res, rej) => {
    const timer = setTimeout(() => rej(new Error(`サーバが ${timeoutMs}ms で起動しなかった\n${tail()}`)), timeoutMs);
    const look = (chunk) => {
      const m = LAUNCHED.exec(String(chunk));
      if (!m) return;
      clearTimeout(timer);
      child.stdout.off("data", look);
      res(Number(m[2]));
    };
    child.stdout.on("data", look);
    child.once("exit", (code) => {
      clearTimeout(timer);
      rej(new Error(`サーバが起動前に終了した (exit ${code})\n${tail()}`));
    });
  });
  waiting.catch(() => {});
  const port = lazy ? null : await waiting;

  const server = {
    port,
    /** 起こした子（lazy で、待ち受けの前に pid・終了を見るため） */
    child,
    /** lazy で起こしたとき、待ち受けるまで待つ。port が決まる */
    async ready() { this.port = await waiting; return this; },
    token,
    root: ROOT,
    dataDir,
    tail,
    /** 強制終了（後片付けも保持役への手を離す口も通らない。無停止の更新の「サーバーが落ちた」を作る）。落ちるまで待つ */
    async kill() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const done = new Promise((r) => child.once("exit", r));
      child.kill("SIGKILL");
      await done;
    },
    /** 契約に外れたイベントの行（core/backends/contract.mjs）。契約の違反を確かめる試験が読む */
    contractViolations: () => [...contract],
    /** 今までに出た行の番号（waitLine の from に渡す） */
    mark: () => lineNo,
    /** 持っている行のうち re に合うもの（{ n, line }。古い順） */
    lines: (re) => numbered.filter((row) => re.test(row.line)),
    /** from より後に re に合う行が出るまで待つ（{ n, line }）。ms を過ぎる・サーバーが終わると、直近の出力を付けて失敗 */
    waitLine(re, { from = 0, ms = 30_000 } = {}) {
      const hit = numbered.find((row) => row.n > from && re.test(row.line));
      if (hit) return Promise.resolve(hit);
      return new Promise((resolve, reject) => {
        const done = (fn, value) => { clearTimeout(timer); lineWaiters.delete(watch); child.off("exit", onExit); fn(value); };
        const watch = (row) => { if (re.test(row.line)) done(resolve, row); };
        const onExit = () => done(reject, new Error(`${re} の行が出る前にサーバーが終わった\n${tail()}`));
        const timer = setTimeout(() => done(reject, new Error(`${re} の行が ${ms}ms で出なかった\n${tail()}`)), ms);
        lineWaiters.add(watch);
        child.once("exit", onExit);
      });
    },
    async stop() {
      if (child.exitCode === null && child.signalCode === null) {
        const done = new Promise((r) => child.once("exit", r));
        child.kill();
        // 行儀よく終わらないなら諦めて落とす（SDK が子を抱えたままのことがある）
        const hard = setTimeout(() => child.kill("SIGKILL"), 5000);
        await done;
        clearTimeout(hard);
      }
      if (contract.length && env.PLEIAD_BACKEND_CONTRACT !== "off") {
        const lines = [...new Set(contract)];
        contract.length = 0;
        throw new Error(`バックエンドのイベントが契約（core/backends/contract.mjs）に外れた:\n${lines.join("\n")}`);
      }
    },
  };
  // 「途中でサーバーを止めて起こし直す」モード（tests/lib/restart.mjs）。入っていなければ何もしない。
  // 起こし直す側は、この startServer をもう一度呼ぶ（同じデータ置き場・同じトークン・同じポート・保持役はそのまま）
  restartMode()?.registerServer(server, { env, dataDir, timeoutMs, entry, args, lazy }, options => startServer(options));
  return server;
}
