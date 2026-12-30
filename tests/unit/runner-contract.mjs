// テストランナー（tests/run.mjs・tests/lib/runner*.mjs・run-worker.mjs）の契約:
//   - 引数: --jobs / --shard / --timings の値は suite 名にならない。不正な引数・重複・範囲外は何も走らせずに 2 で終わる
//   - 登録: 重複（ファイル・名前）・読めない名前・ファイルが無いは、走る前に落ちる。実際の export const name との不一致も落ちる
//   - 分割: --shard は決定的で、全 suite がちょうど 1 つの shard に入る（重みの無い新しい suite も）。重い suite が 1 つの shard に偏らない
//   - 実行: --jobs 1（同じプロセス）と --jobs 2（子プロセス）で、同じ suite が同じ結果になる。失敗の詳細・skip・例外・判定数が残る
//   - 異常系: worker が途中で死ぬ・例外・読み込めない・名前の不一致は、他の suite を巻き込まず、その suite を失敗にして全体の終了コードを 1 にする
//   - 流し直し: --retry-failed 1 は落ちた suite だけを新しい worker で 1 回流し直し、通れば緑・2 回目も落ちれば赤。流し直したことは端末・timings・Actions の注釈とまとめに残す。既定（指定なし）は流し直さない。ランナーの整合の失敗は流し直さない
//   - 上限: 結果を返さない suite は、suite ごとの時間の上限（重みの 5 倍と 180 秒の大きい方。試験では PLEIAD_TEST_SUITE_TIMEOUT_MS で縮める）で、名前・そこまでの出力を出して worker を木ごと止め、失敗に数える。残りは新しい worker で続く。--retry-failed では流し直す。長い suite は「実行中: <名前>」を出す
//   - 隔離: worker は親の AGENT_HOST_DATA を使わず、worker ごとの一時ディレクトリを作って消す。実行元の制御用の環境変数（PLEIAD_CONTROL_* など）はテストに届かない。子プロセスは残らない
//   - 後片付け: 試験が後から pid で止めるのは、自分の物だと分かっていた時刻より前に作られたプロセスだけ（tests/lib/own-process.mjs）。使い回された pid の相手は止めない
//   - global の戻し: suite の終わりに、ランナーが globalThis・document（代役）・N.prototype・process.env を suite の前の状態へ戻す（足された項目は消し、消された・替えられた項目は元へ）。ライブラリが 1 回だけ足す global（KEEP_GLOBALS）と環境変数（KEEP_ENV）は残す。--jobs 1（同じプロセス）と --jobs 2（worker）で同じ動き。戻せない項目・戻す処理の例外は suite の結果を変えない。値のある変化は suite の出力に 1 行で知らせ、PLEIAD_TEST_GLOBALS=diff で全部、off で昔の動き（戻さない）
// 実際の tests/run.mjs は --list（走らせない）で見る。走らせるのは tests/lib/runner-fixtures/ の小さな試験用 suite（入口は tests/lib/runner-fixture-entry.mjs）。
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ROOT } from "../lib/server.mjs";
import { ownedDescendants, reapOwned, killTagged, WORKER_TAG_ENV } from "../lib/process-reap.mjs";
import { Suite } from "../lib/harness.mjs";
import { isRetryable, buildRetryEntry, reportRetriesToCi } from "../lib/runner-retry.mjs";
import { ArgError, DEFAULT_JOBS, parseArgs, extractSuiteName, extractSuiteTraits, loadRegistry, loadWeights, assignShards, heaviestFirst, weightOf, suiteLimitMs, readTimeoutEnv, SUITE_LIMIT_FLOOR_MS, SUITE_LIMIT_FACTOR, PROGRESS_MS } from "../lib/runner-plan.mjs";
import { snapshotGlobals, restoreGlobals, formatReport, createGlobalGuard, defaultTargets, globalsModeFromEnv, KEEP_GLOBALS, KEEP_ENV, RUNNER_OWNED_GLOBALS } from "../lib/global-restore.mjs";
import { RESTART_GLOBAL_KEY } from "../lib/restart.mjs";
import { ownAlive, ownPid, ownPidsIn, stopOwn } from "../lib/own-process.mjs";
import { BLOCKED_PORTS, listenLocal } from "../lib/listen-local.mjs";

export const name = "runner-contract";
export const title = "テストランナー: 引数・登録・分割・worker・異常系・環境の隔離・global の戻し（--jobs / --shard）";

const RUN = path.join(ROOT, "tests", "run.mjs");
const ENTRY = path.join(ROOT, "tests", "lib", "runner-fixture-entry.mjs");

const spawnNode = (args, env = {}) => new Promise((resolve) => {
  const e = { ...process.env, ...env };
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete e[k];
  execFile(process.execPath, args, { cwd: ROOT, env: e, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 120_000, windowsHide: true }, (err, stdout, stderr) => {
    resolve({ code: err ? (typeof err.code === "number" ? err.code : 99) : 0, stdout, stderr });
  });
});
/** 試験用の入口（登録は fixtures の suite）を走らせる。AGENT_HOST_DATA は引き継がない（入口が自分で作る） */
const fixtureRun = (files, args, env = {}) => spawnNode([ENTRY, ...args], { AGENT_HOST_DATA: undefined, PLEIAD_DATA: undefined, RUNNER_FIXTURE_FILES: JSON.stringify(files), ...env });
const throws = (fn) => { try { fn(); return null; } catch (e) { return e; } };
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const waitFor = async (fn, ms = 15_000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); } return null; };
const readJsonIf = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };

export default async function (t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pleiad-runner-contract-"));
  // ほかのプロセス（ユーザーの別の作業の代わり）。ランナーが回収するのは worker の子孫だけなので、これは最後まで生きている
  const bystander = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  const stray = [];   // 試験用の suite が起こして、回収されなかったものがあれば、終わりにこの試験が止める（自分が起こした試験用のものだけ）
  try {
    // ---- 引数 ------------------------------------------------------------------------------------------------------
    {
      const a = parseArgs(["markdown", "--jobs", "2", "--shard", "1/3", "--timings", "out.json", "tree"]);
      t.ok("値を取る引数の値は suite 名にならない（--jobs 2・--shard 1/3・--timings out.json）", same(a.names, ["markdown", "tree"]) && a.jobs === 2 && same(a.shard, { index: 1, total: 3 }) && a.timings === "out.json", JSON.stringify(a));
    }
    {
      const a = parseArgs(["--jobs=3", "--shard=2/2", "x"]);
      t.ok("--jobs=N・--shard=k/N の形", a.jobs === 3 && same(a.shard, { index: 2, total: 2 }) && same(a.names, ["x"]), JSON.stringify(a));
      t.ok("-jN・-j N の形", parseArgs(["-j4"]).jobs === 4 && parseArgs(["-j", "5"]).jobs === 5);
      // 手元の既定は 4（CPU が少なければそれ）・CI（環境変数 CI）は利用可能な CPU 数（最大 12）。環境は引数で渡して、この試験を動かす環境の CI に左右されない
      t.ok("既定は手元 4（CPU が少なければそれ）・CI は利用可能な CPU 数（最大 12）・shard なし・絞り込みなし・鍵は取る", DEFAULT_JOBS === Math.min(12, Math.max(1, os.availableParallelism()))
        && same(parseArgs([], {}), { names: [], jobs: Math.min(4, DEFAULT_JOBS), shard: null, also: null, timings: null, weights: null, retryFailed: 0, list: false, json: false, noLock: false, help: false })
        && same(parseArgs([], { CI: "true" }), { names: [], jobs: DEFAULT_JOBS, shard: null, also: null, timings: null, weights: null, retryFailed: 0, list: false, json: false, noLock: false, help: false })
        && parseArgs(["--jobs", "7"], {}).jobs === 7 && parseArgs(["--jobs", "7"], { CI: "true" }).jobs === 7);
      t.ok("--retry-failed n・--retry-failed=n（0 か 1）。値は suite 名にならない。既定は 0", parseArgs(["--retry-failed", "1", "x"]).retryFailed === 1 && same(parseArgs(["--retry-failed", "1", "x"]).names, ["x"]) && parseArgs(["--retry-failed=0"]).retryFailed === 0 && parseArgs([]).retryFailed === 0);
      t.ok("-- の後ろは全部 suite 名（npm test -- … の形）", same(parseArgs(["--", "--jobs", "2"]).names, ["--jobs", "2"]));
      const bad = [
        [["--jobs"], "値が無い"], [["--jobs", "--shard", "1/2"], "値が無い（次が別のオプション）"], [["--jobs", "0"], "0"], [["--jobs", "-3"], "負"], [["--jobs", "abc"], "整数でない"],
        [["--jobs", "1.5"], "小数"], [["--jobs", "999"], "上限超え"], [["--jobs", "2", "--jobs", "3"], "重複"], [["--shard", "3/2"], "k > N"], [["--shard", "0/2"], "k = 0"],
        [["--shard", "1"], "k/N の形でない"], [["--shard", "a/b"], "数字でない"], [["--shard", "1/9999"], "N が大きすぎる"], [["--bogus"], "知らないオプション"],
        [["--list=1"], "値を取らない旗に値"], [["--json"], "--json だけ"], [["--timings"], "値が無い"], [["--timings", "a", "--timings", "b"], "重複"],
        [["--retry-failed"], "値が無い"], [["--retry-failed", "2"], "上限超え"], [["--retry-failed", "-1"], "負"], [["--retry-failed", "x"], "整数でない"], [["--retry-failed", "1", "--retry-failed", "1"], "重複"],
      ];
      for (const [argv, why] of bad) t.ok(`不正な引数は ArgError: ${argv.join(" ")}（${why}）`, throws(() => parseArgs(argv)) instanceof ArgError);
    }

    // ---- 登録の検査 ---------------------------------------------------------------------------------------------------
    {
      t.ok("extractSuiteTraits: 本文が main.cjs か lib/desktop-boot.mjs に触れる suite は desktop-main・宣言した suite も・無関係な suite は空",
        same(extractSuiteTraits("import { bootDesktop } from '../lib/desktop-boot.mjs';"), ["desktop-main"])
        && same(extractSuiteTraits("fs.readFileSync(new URL('../../desktop/" + "main.cjs', import.meta.url), 'utf8')"), ["desktop-main"])
        && same(extractSuiteTraits("export const traits = ['desktop-main'];\nconst x = 1;"), ["desktop-main"])
        && same(extractSuiteTraits("export const name = 'x'; const m = 'domain.cjsx';"), []));
      t.ok("extractSuiteTraits: snapshot は、作り直しの環境変数・snap の JSON・generated の生成物・instruction-snapshot の読み込みに触れる suite と、名乗った suite。無関係・CALL_UPDATE_REQUIRED・web/generated/ は拾わない",
        // 判定の見本の文字列は、この suite 自身が snapshot に拾われないよう、つないで書く（上の main.cjs と同じ）
        same(extractSuiteTraits("const SNAPSHOT = join(d, 'ops-surface.snap" + ".json');"), ["snapshot"])
        && same(extractSuiteTraits("if (process.env.OPS_UPDATE" + "_SNAPSHOT) write();"), ["snapshot"])
        && same(extractSuiteTraits("if (process.env.UPDATE_STOPPED_READ" + "_SAMPLES === '1') write();"), ["snapshot"])
        && same(extractSuiteTraits("import x from '../../web/stopped-ops.generated" + ".mjs';"), ["snapshot"])
        && same(extractSuiteTraits("import { collect } from '../lib/instruction-snapshot" + ".mjs';"), ["snapshot"])
        && same(extractSuiteTraits("export const traits = ['snapshot'];\nconst x = 1;"), ["snapshot"])
        && same(extractSuiteTraits("import { bootDesktop } from '../lib/desktop-boot.mjs';\nconst s = 'x.snap" + ".json';"), ["desktop-main", "snapshot"])
        && same(extractSuiteTraits("code: 'CALL_UPDATE_REQUIRED'; import('../../web/generated/store.mjs'); const m = 'snapshot of x';"), []));
      t.ok("extractSuiteTraits: lint は、lint-*.mjs から selftest を import する suite（tests/・scripts/ のどちらも・複数行も）。部品だけ借りる suite・動的 import・コメント・無関係は拾わない",
        same(extractSuiteTraits("import { lintRepo, selftest } from '../lint-agents.mjs';"), ["lint"])
        && same(extractSuiteTraits("import { lintTree, selftest } from '../../scripts/lint-doc-refs.mjs';"), ["lint"])
        && same(extractSuiteTraits('import { lintRepo, selftest } from "../lint-i18n.mjs";'), ["lint"])
        && same(extractSuiteTraits("import {\n  lintRepo,\n  selftest,\n} from '../lint-motion.mjs';"), ["lint"])
        && same(extractSuiteTraits("export const traits = ['lint'];\nconst x = 1;"), ["lint"])
        && same(extractSuiteTraits("import { readFiles } from '../lint-design.mjs';"), [])
        && same(extractSuiteTraits("import { checkPages } from '../../scripts/lint-legal-pages.mjs';"), [])
        && same(extractSuiteTraits("// import { selftest } from '../lint-agents.mjs';\nconst m = await import('../lint-agents.mjs');"), [])
        && same(extractSuiteTraits("import { selftest } from '../lib/selftest-helper.mjs';"), []));
      t.ok("parseArgs: --also は 1 回だけ・知っている性質だけ（カンマ区切りで複数・重ねは 1 つ・空の要素は断る）",
        same(parseArgs(["--also", "desktop-main"]).also, ["desktop-main"])
        && same(parseArgs(["--also", "desktop-main,snapshot"]).also, ["desktop-main", "snapshot"])
        && same(parseArgs(["--also=snapshot,desktop-main"]).also, ["snapshot", "desktop-main"])
        && same(parseArgs(["--also", "snapshot,snapshot"]).also, ["snapshot"])
        && throws(() => parseArgs(["--also", "zzz"])) instanceof ArgError
        && throws(() => parseArgs(["--also", "desktop-main,zzz"])) instanceof ArgError
        && throws(() => parseArgs(["--also", "desktop-main,"])) instanceof ArgError
        && throws(() => parseArgs(["--also", ","])) instanceof ArgError
        && throws(() => parseArgs(["--also", "desktop-main", "--also", "desktop-main"])) instanceof ArgError
        && throws(() => parseArgs(["--also"])) instanceof ArgError);
      t.ok("extractSuiteName: 通常の形・コメントの中は静的には見分けない（実行時に export と突き合わせる）", extractSuiteName('export const name = "a-b";') === "a-b" && extractSuiteName("export const name = 'x'") === "x" && extractSuiteName("export const name = foo;") === null);
      const base = path.join(tmp, "reg");
      const unit = path.join(base, "unit");
      fs.mkdirSync(unit, { recursive: true });
      const put = (f, body) => fs.writeFileSync(path.join(unit, f), body);
      put("a.mjs", 'export const name = "alpha";\nexport default async () => {};\n');
      put("b.mjs", 'export const name = "beta";\nexport default async () => {};\n');
      put("dup.mjs", 'export const name = "alpha";\nexport default async () => {};\n');
      put("noname.mjs", "export default async () => {};\n");
      put("dash.mjs", 'export const name = "-x";\n');
      put("unlisted.mjs", 'export const name = "unlisted";\n');
      const probs = (files) => loadRegistry({ baseDir: base, files }).problems;
      t.ok("正しい登録は問題なし・登録の順を保つ", probs(["./unit/a.mjs", "./unit/b.mjs"]).length === 0 && same(loadRegistry({ baseDir: base, files: ["./unit/b.mjs", "./unit/a.mjs"] }).entries.map((e) => e.name), ["beta", "alpha"]));
      t.ok("同じファイルを 2 回登録するとエラー", probs(["./unit/a.mjs", "./unit/a.mjs"]).some((p) => p.includes("2 回登録")));
      t.ok("名前の重複（別のファイルで同じ name）はエラー", probs(["./unit/a.mjs", "./unit/dup.mjs"]).some((p) => p.includes("名前が重複")));
      t.ok("export const name が読めなければエラー", probs(["./unit/noname.mjs"]).some((p) => p.includes("export const name")));
      t.ok("名前が - で始まるとエラー（絞り込みの引数と区別できない）", probs(["./unit/dash.mjs"]).some((p) => p.includes("- で始まる")));
      t.ok("ファイルが無ければエラー", probs(["./unit/none.mjs"]).some((p) => p.includes("読めない")));
      t.ok("登録の形が不正（絶対パス・.. ・拡張子違い）はエラー", probs(["/abs/a.mjs", "./unit/../a.mjs", "./unit/a.js", "unit/a.mjs"]).length === 4);
      t.ok("登録が空ならエラー", probs([]).length > 0);
      const discovered = loadRegistry({ baseDir: base, unitDir: unit });
      t.ok("一覧なしで全 .mjs をファイル名順に検出し、不正な試験も検査する",
        same(discovered.entries.map((e) => e.name), ["alpha", "beta", "unlisted"])
        && discovered.problems.some((p) => p.includes("名前が重複")), discovered.problems.join(" / "));
    }

    // ---- 時間の重みと分割 ----------------------------------------------------------------------------------------------
    {
      const wfile = path.join(tmp, "w.json");
      fs.writeFileSync(wfile, JSON.stringify({ schema: 1, defaultMs: 100, suites: { heavy1: 900, heavy2: 800, heavy3: 700, m1: 300, m2: 200 } }));
      const w = loadWeights(wfile);
      const entries = ["heavy1", "heavy2", "heavy3", "m1", "m2", "fresh1", "fresh2", "l1", "l2", "l3"].map((n, order) => ({ name: n, order, file: `./${n}.mjs` }));
      t.ok("重みの無い suite は defaultMs で数える", weightOf(w, "fresh1") === 100 && weightOf(w, "heavy1") === 900);
      const bins = assignShards(entries, w, 3);
      const flat = bins.flatMap((b) => b.entries.map((e) => e.name));
      t.ok("全 suite がちょうど 1 つの shard に入る（重みの無い新しい suite も）", flat.length === entries.length && new Set(flat).size === entries.length && entries.every((e) => flat.includes(e.name)), flat.join(","));
      t.ok("重い 3 本は別々の shard（偏らない）", new Set(["heavy1", "heavy2", "heavy3"].map((n) => bins.findIndex((b) => b.entries.some((e) => e.name === n)))).size === 3);
      t.ok("同じ入力なら同じ分け方（決定的）。登録の並びを入れ替えても同じ", same(assignShards([...entries].reverse().map((e, i) => ({ ...e, order: i })), w, 3).map((b) => b.entries.map((e) => e.name).sort()), bins.map((b) => b.entries.map((e) => e.name).sort())));
      t.ok("各 shard の中は登録の順", bins.every((b) => b.entries.every((e, i, arr) => i === 0 || arr[i - 1].order < e.order)));
      const sums = bins.map((b) => b.sumMs);
      const total = sums.reduce((a, b) => a + b, 0);
      t.ok("最大の shard は 理想値 + 最大の 1 本 以下（LPT の上限）", Math.max(...sums) <= total / 3 + 900, JSON.stringify(sums));
      t.ok("shard を 1 つにすると全部・並びは登録の順", same(assignShards(entries, w, 1)[0].entries.map((e) => e.name), entries.map((e) => e.name)));
      t.ok("worker へ配る順は重い順（同じ重みは名前順）", heaviestFirst(entries, w).map((e) => e.name).join() === "heavy1,heavy2,heavy3,m1,m2,fresh1,fresh2,l1,l2,l3");
      for (const [doc, why] of [[{ schema: 2, defaultMs: 1, suites: {} }, "schema"], [{ schema: 1, defaultMs: 0, suites: {} }, "defaultMs"], [{ schema: 1, defaultMs: 1, suites: { a: -1 } }, "負の重み"], [{ schema: 1, defaultMs: 1 }, "suites なし"]]) {
        const f = path.join(tmp, "bad-w.json");
        fs.writeFileSync(f, JSON.stringify(doc));
        t.ok(`不正な重みの JSON は ArgError（${why}）`, throws(() => loadWeights(f)) instanceof ArgError);
      }
      fs.writeFileSync(path.join(tmp, "broken.json"), "{ not json");
      t.ok("壊れた重みの JSON・無いファイルも ArgError（黙って均等に戻さない）", throws(() => loadWeights(path.join(tmp, "broken.json"))) instanceof ArgError && throws(() => loadWeights(path.join(tmp, "nope.json"))) instanceof ArgError);
    }

    // ---- 本物の tests/run.mjs（--list。suite は走らせない）-----------------------------------------------------------
    {
      const list = async (args) => {
        const r = await spawnNode([RUN, "--list", "--json", ...args], { AGENT_HOST_DATA: undefined, PLEIAD_DATA: undefined });
        let doc = null;
        try { doc = JSON.parse(r.stdout); } catch { /* 下で落とす */ }
        return { ...r, doc };
      };
      const all = await list([]);
      const onDisk = fs.readdirSync(path.join(ROOT, "tests", "unit")).filter((f) => f.endsWith(".mjs"));
      t.ok("実際の登録: 終了コード 0・tests/unit の *.mjs と同じ本数（登録漏れなし）", all.code === 0 && all.doc?.registered === onDisk.length && all.doc?.selected === onDisk.length, `${all.doc?.registered} / ${onDisk.length} ${all.stderr.slice(0, 200)}`);
      const names = (all.doc?.suites ?? []).map((s) => s.name);
      t.ok("実際の登録: 名前は一意・自分（runner-contract）を含む", new Set(names).size === names.length && names.includes(name));
      const shards = await Promise.all([1, 2, 3].map((k) => list(["--shard", `${k}/3`])));
      const parts = shards.map((s) => (s.doc?.suites ?? []).map((x) => x.name));
      const union = parts.flat();
      t.ok("実際の登録: --shard 1/3・2/3・3/3 の和は全 suite をちょうど 1 回ずつ（重なり・漏れなし）", shards.every((s) => s.code === 0) && union.length === names.length && new Set(union).size === names.length && names.every((n) => union.includes(n)), parts.map((p) => p.length).join("+"));
      t.ok("実際の登録: shard の分け方の指紋（分割数を含む）が全 shard で同じ（別々のジョブが同じ計画を見る）", new Set(shards.map((s) => s.doc?.planHash)).size === 1 && !!shards[0].doc?.planHash && shards[0].doc.planHash !== all.doc?.planHash);
      const sums = shards.map((s) => s.doc?.sumWeightMs);
      const totalW = sums.reduce((a, b) => a + b, 0);
      const maxW = Math.max(...(all.doc?.suites ?? []).map((s) => s.weightMs));
      t.ok("実際の登録: 最大の shard は 理想値 + 最重の 1 本 以下（重い suite が偏らない）", Math.max(...sums) <= totalW / 3 + maxW, `${sums.join(" / ")}（最重 ${maxW}）`);
      const second = await list(["--shard", "1/3"]);
      t.ok("実際の登録: 同じ引数なら同じ shard（決定的）", same(second.doc?.suites?.map((s) => s.name), parts[0]));
      // 値が suite 名と取り違えられない: 名前に "1" を含む suite（i18n など）が混ざらない
      const filtered = await list(["--jobs", "1", "--shard", "1/3", "markdown-xss"]);
      const only = await list(["markdown-xss"]);
      t.ok("実際の登録: `--jobs 1 --shard 1/3 markdown-xss` の選択は markdown-xss だけ（1・1/3 が絞り込みに入らない）", same(only.doc?.suites?.map((s) => s.name), ["markdown-xss"]) && same(filtered.doc?.suites?.map((s) => s.name), ["markdown-xss"]), JSON.stringify(filtered.doc?.suites?.map((s) => s.name)));
      const bad = await Promise.all([["--jobs", "0"], ["--shard", "4/3"], ["--bogus"], ["--jobs", "2", "--jobs", "2"]].map((a) => spawnNode([RUN, "--list", ...a], { AGENT_HOST_DATA: undefined, PLEIAD_DATA: undefined })));
      t.ok("実際の run.mjs: 不正な引数は 2 で終わり、suite 名の一覧も出さない", bad.every((r) => r.code === 2 && !r.stdout.includes("\t")), bad.map((r) => r.code).join());
      const none = await spawnNode([RUN, "--list", "no-such-suite-zzz"], { AGENT_HOST_DATA: undefined, PLEIAD_DATA: undefined });
      t.ok("該当する suite が無いと 1（従来どおり）", none.code === 1 && none.stdout.includes("該当するテストが無い"));
      // --also: shard の分け方にかかわらず、性質の suite を足す。shard にあるものは二重にしない（PR の速い検査が main.cjs を偽の部品で動かす suite を必ず流すため）
      const traitNames = all.doc.suites.map((s) => s.name).filter((n) => {
        const src = fs.readFileSync(path.join(ROOT, "tests", "unit", all.doc.suites.find((x) => x.name === n).file.replace(/^.*\//, "")), "utf8");
        return extractSuiteTraits(src).includes("desktop-main");
      });
      t.ok("desktop-main の性質: 偽の部品で main を起動する suite（bootDesktop・main.cjs の読み込み）と、名乗った desktop-switch が入る",
        ["desktop-boot", "desktop-exit-dialog", "desktop-renderer-recovery", "desktop-switch", "secret-warmup", "computer-native", "desktop-external-link", "desktop-login-item", "desktop-remote", "server-boot-env", "voice-ui"].every((n) => traitNames.includes(n)), traitNames.join(","));
      const also = await Promise.all([1, 2, 3, 4, 5, 6].map((k) => list(["--shard", `${k}/6`, "--also", "desktop-main"])));
      const plain = await Promise.all([1, 2, 3, 4, 5, 6].map((k) => list(["--shard", `${k}/6`])));
      t.ok("--also desktop-main: どの shard でも、性質の suite が全部入り、同じ suite が 2 回入らない",
        also.every((s) => s.code === 0 && traitNames.every((n) => s.doc.suites.some((x) => x.name === n)) && new Set(s.doc.suites.map((x) => x.name)).size === s.doc.suites.length));
      t.ok("--also desktop-main: 足すのは性質の suite だけ（元の shard の suite は消えず、それ以外は増えない）",
        also.every((s, i) => plain[i].doc.suites.every((x) => s.doc.suites.some((y) => y.name === x.name)) && s.doc.suites.every((y) => plain[i].doc.suites.some((x) => x.name === y.name) || traitNames.includes(y.name))));
      // snapshot: リポジトリに置いた写しと比べる suite（作り直し忘れを PR で見つけるため。判定は本文から。名前の表は持たない）
      const srcOf = (n) => fs.readFileSync(path.join(ROOT, "tests", "unit", all.doc.suites.find((x) => x.name === n).file.replace(/^.*\//, "")), "utf8");
      const snapNames = names.filter((n) => extractSuiteTraits(srcOf(n)).includes("snapshot"));
      t.ok("snapshot の性質: 操作の一覧の写し・止まったクラウドの写し・指示の写しと比べる suite が入る",
        ["ops-surface", "stopped-ops", "instruction-snapshot"].every((n) => snapNames.includes(n)), snapNames.join(","));
      t.ok("snapshot の性質: 写しを作っているだけの suite（harness-audit の偽の木）や無関係の suite は入らない", !snapNames.includes("harness-audit") && !snapNames.includes("runner-contract"), snapNames.join(","));
      const both = await Promise.all([1, 2, 3, 4, 5, 6].map((k) => list(["--shard", `${k}/6`, "--also", "desktop-main,snapshot"])));
      const snapOnly = await Promise.all([1, 2, 3, 4, 5, 6].map((k) => list(["--shard", `${k}/6`, "--also", "snapshot"])));
      t.ok("--also desktop-main,snapshot: どの shard でも、両方の性質の suite が全部入り、同じ suite が 2 回入らない",
        both.every((s) => s.code === 0 && [...traitNames, ...snapNames].every((n) => s.doc.suites.some((x) => x.name === n)) && new Set(s.doc.suites.map((x) => x.name)).size === s.doc.suites.length));
      t.ok("--also desktop-main,snapshot: 足すのは、どちらかの性質の suite だけ（元の shard は消えず、それ以外は増えない）。順は結果に影響しない",
        both.every((s, i) => plain[i].doc.suites.every((x) => s.doc.suites.some((y) => y.name === x.name))
          && s.doc.suites.every((y) => plain[i].doc.suites.some((x) => x.name === y.name) || traitNames.includes(y.name) || snapNames.includes(y.name))));
      const reversed = await list(["--shard", "1/6", "--also", "snapshot,desktop-main"]);
      t.ok("--also の順を替えても同じ suite が同じ並びで入る", reversed.code === 0 && same(reversed.doc.suites.map((s) => s.name), both[0].doc.suites.map((s) => s.name)));
      t.ok("--also snapshot だけなら、desktop-main の suite は足さない（性質ごとの和であって、全部ではない）",
        snapOnly.every((s, i) => s.code === 0 && snapNames.every((n) => s.doc.suites.some((x) => x.name === n))
          && s.doc.suites.every((y) => plain[i].doc.suites.some((x) => x.name === y.name) || snapNames.includes(y.name))));
      const badAlso = await spawnNode([RUN, "--list", "--shard", "1/6", "--also", "desktop-main,no-such-trait"], { AGENT_HOST_DATA: undefined, PLEIAD_DATA: undefined });
      t.ok("--also に知らない性質が 1 つでも混じると 2", badAlso.code === 2, String(badAlso.code));
      // lint: リポジトリのコードを静的に検べる lint の suite（基準つきのラチェットを含む。#1287 の id の直書きが全体試験で初めて落ちた）
      const lintNames = names.filter((n) => extractSuiteTraits(srcOf(n)).includes("lint"));
      t.ok("lint の性質: エージェントの種類・翻訳・設計・待ちの文言など、静的に検べる lint の suite が入る",
        ["agents-lint", "i18n-lint", "design-lint", "wait-text-lint", "child-process-lint", "data-paths-lint", "magic-numbers-lint"].every((n) => lintNames.includes(n)), lintNames.join(","));
      t.ok("lint の性質: lint の部品だけ借りる suite・一時の git で台帳の道具を動かす suite・無関係の suite は入らない",
        ["source-read-guard", "win-system-tools", "decision-ledger", "runner-contract", "markdown-xss"].every((n) => !lintNames.includes(n)), lintNames.join(","));
      const withLint = await Promise.all([1, 2, 3, 4, 5, 6].map((k) => list(["--shard", `${k}/6`, "--also", "desktop-main,snapshot,lint"])));
      t.ok("--also desktop-main,snapshot,lint: どの shard でも、3 つの性質の suite が全部入り、同じ suite が 2 回入らない。足すのは 3 つの性質の suite だけ",
        withLint.every((s, i) => s.code === 0 && [...traitNames, ...snapNames, ...lintNames].every((n) => s.doc.suites.some((x) => x.name === n))
          && new Set(s.doc.suites.map((x) => x.name)).size === s.doc.suites.length
          && plain[i].doc.suites.every((x) => s.doc.suites.some((y) => y.name === x.name))
          && s.doc.suites.every((y) => plain[i].doc.suites.some((x) => x.name === y.name) || [...traitNames, ...snapNames, ...lintNames].includes(y.name))));
      const lintOnly = await list(["--shard", "1/6", "--also", "lint"]);
      t.ok("--also lint だけなら、desktop-main・snapshot の suite は足さない（lint の suite か、元の shard の suite だけ）",
        lintOnly.code === 0 && lintNames.every((n) => lintOnly.doc.suites.some((x) => x.name === n))
          && lintOnly.doc.suites.every((y) => plain[0].doc.suites.some((x) => x.name === y.name) || lintNames.includes(y.name)));
      {
        const covered = ["react-ui-lint", "react-stage1-sync", "wait-text-lint", "data-writes"];
        const result = await list(["--shard", "1/3", "--covered-by", "pr"]);
        t.ok("--covered-by pr は分割後に別手順の試験だけを外す",
          result.code === 0 && same(result.doc.suites.map(s => s.name), parts[0].filter(n => !covered.includes(n))));
        const full = await list(["--shard", "1/1", "--covered-by", "pr"]);
        t.ok("--covered-by pr は全件でも過不足なく外す",
          full.code === 0 && covered.every(n => names.includes(n)) && same(full.doc.suites.map(s => s.name).sort(), names.filter(n => !covered.includes(n)).sort()));
      }
      t.ok("--covered-by は分割指定が必要で、pr 以外の値を断る",
        throws(() => parseArgs(["--covered-by", "pr"])) instanceof ArgError
        && throws(() => parseArgs(["--shard", "1/2", "--covered-by", "ui"])) instanceof ArgError
        && throws(() => parseArgs(["--shard", "1/2", "--covered-by", "other"])) instanceof ArgError);
      const unknownAlso = await spawnNode([RUN, "--list", "--also", "no-such-trait"], { AGENT_HOST_DATA: undefined, PLEIAD_DATA: undefined });
      t.ok("--also に知らない性質を渡すと 2", unknownAlso.code === 2, String(unknownAlso.code));
      const emptyShard = await spawnNode([RUN, "--list", "markdown-xss", "--shard", "2/3"], { AGENT_HOST_DATA: undefined, PLEIAD_DATA: undefined });
      t.ok("選んだ suite より shard が多くて空の shard は 2（黙って 0 本で成功しない）", emptyShard.code === 2, `${emptyShard.code} ${emptyShard.stderr.slice(0, 120)}`);
    }

    // ---- 試験用の suite を、--jobs 1 / --jobs 2 / --shard で走らせる ------------------------------------------------------
    const GOOD = ["./fx-pass-a.mjs", "./fx-fail.mjs", "./fx-skip.mjs", "./fx-probe.mjs", "./fx-heavy.mjs", "./fx-pass-b.mjs"];
    const probeDir = path.join(tmp, "probe1");
    const probeDir2 = path.join(tmp, "probe2");
    fs.mkdirSync(probeDir);
    fs.mkdirSync(probeDir2);
    // インストール版 Pleiad の会話のシェルが渡す変数（無停止の更新の PLEIAD_HANDOVER・PLEIAD_SERVER_LOG などを含む）。接頭辞で外し、利用者の上書き（KEPT）だけ残る
    const inheritedNames = [
      "PLEIAD_HANDOVER", "PLEIAD_RUNTIME_ROOT", "PLEIAD_RUNTIME_KEY", "PLEIAD_PORT", "PLEIAD_BIND", "PLEIAD_SERVER_LOG", "PLEIAD_SYSTEM_LOCALE",
      "PLEIAD_CONTROL_URL", "PLEIAD_CONTROL_TOKEN", "PLEIAD_CLI_EXEC", "PLEIAD_CLI_SCRIPT", "PLEIAD_CLI_ELECTRON",
      "AGENT_BROWSER_CONFIG", "AGENT_BROWSER_SOCKET_DIR", "AGENT_BROWSER_NAMESPACE", "AGENT_BROWSER_SESSION",
      "PLEIAD_SOME_FUTURE_VARIABLE",
    ];
    const keptNames = ["PLEIAD_TASK_SILENCE_MINUTES", "PLEIAD_CODEX_BIN"];
    const ambient = {
      ...Object.fromEntries(inheritedNames.map((k) => [k, k === "PLEIAD_CONTROL_TOKEN" ? "ambient-secret-token" : k === "PLEIAD_CONTROL_URL" ? "http://127.0.0.1:1" : k === "PLEIAD_PORT" ? "1" : "ambient"])),
      ...Object.fromEntries(keptNames.map((k) => [k, "7"])),
      RUNNER_FIXTURE_WATCH: JSON.stringify([...inheritedNames, ...keptNames]),
    };
    const j1 = await fixtureRun(GOOD, ["--jobs", "1", "--timings", path.join(tmp, "j1.json")], { RUNNER_FIXTURE_OUT: probeDir, ...ambient });
    const userData = fs.mkdtempSync(path.join(tmp, "user-data-"));
    const j2 = await fixtureRun(GOOD, ["--jobs", "2", "--timings", path.join(tmp, "j2.json")], { RUNNER_FIXTURE_OUT: probeDir2, ...ambient, AGENT_HOST_DATA: userData });
    const T1 = read(path.join(tmp, "j1.json"));
    const T2 = read(path.join(tmp, "j2.json"));
    const view = (T) => T.suites.map((s) => [s.name, s.status, s.judgements, s.passed, s.failed, s.skipped]);
    t.ok("--jobs 1 と --jobs 2 は同じ suite を同じ結果にする（登録の順・状態・判定数・skip）", same(view(T1), view(T2)) && T1.suites.length === GOOD.length, JSON.stringify(view(T2)));
    t.ok("どちらも失敗する suite があるので終了コード 1・末尾に失敗の詳細（判定名・詳細・suite 名）が残る", j1.code === 1 && j2.code === 1 && [j1, j2].every((r) => r.stdout.includes("[fx-fail]") && r.stdout.includes("落ちる判定") && r.stdout.includes("FAIL-DETAIL-1")), `${j1.code} ${j2.code}`);
    t.ok("skip は理由つきで機械可読（timings）にも、末尾の一覧にも出る", T2.suites.find((s) => s.name === "fx-skip")?.skipped === "前提が無い（試験用）" && j2.stdout.includes("とばした  fx-skip") && T1.totals.skippedSuites === 1);
    t.ok("判定数の合計・通った数が合う（6 判定 + …）", T1.totals.judgements === T2.totals.judgements && T2.totals.passed === T2.totals.judgements - T2.totals.failedJudgements && T2.totals.failedJudgements === 1, JSON.stringify(T2.totals));
    t.ok("--jobs 2 は worker 2 本・全 suite を 1 回ずつ・各 worker の一時の置き場は消えている", T2.workers.length >= 2 && T2.workers.reduce((n, w) => n + w.suites, 0) === GOOD.length && T2.workers.every((w) => w.exit?.code === 0 && w.dataDirRemoved === true) && T2.problems.length === 0, JSON.stringify({ workers: T2.workers, problems: T2.problems }));
    const heavy = T2.suites.find((s) => s.name === "fx-heavy");
    t.ok("重い suite から先に配る（最初に配られる）", T2.suites.every((s) => heavy.startMs <= s.startMs), JSON.stringify(T2.suites.map((s) => [s.name, s.startMs])));
    t.ok("timings: 重み・重みの有無・時間・worker・開始終了が入る", T2.suites.every((s) => typeof s.ms === "number" && typeof s.weightMs === "number" && typeof s.weighted === "boolean" && s.worker >= 1 && s.endMs >= s.startMs) && T1.suites.every((s) => s.worker === null) && T2.args.jobs === 2 && T2.registered === GOOD.length);

    const p1 = fs.readdirSync(probeDir).map((f) => read(path.join(probeDir, f)));
    const p2 = fs.readdirSync(probeDir2).map((f) => read(path.join(probeDir2, f)));
    t.ok("--jobs 1: 同じプロセスの中・実行元の制御用の環境変数はテストに届かない（PLEIAD_CONTROL_*）", p1.length === 1 && p1[0].inWorker === false && p1[0].controlToken === null && p1[0].controlUrl === null && j1.stdout.includes("実行元の制御用の環境変数を外した"), JSON.stringify(p1));
    t.ok("継いだ Pleiad の変数（AGENT_HOST_・PLEIAD_・AGENT_BROWSER_。まだ名前の無い将来の変数も）は --jobs 1・--jobs 2 の両方で外れ、利用者の上書き（KEPT）だけ残る",
      [p1[0], p2[0]].every((p) => same(p.remaining, keptNames)), JSON.stringify([p1[0]?.remaining, p2[0]?.remaining]));
    t.ok("--jobs 2: worker（子プロセス）の中・制御用の環境変数は届かない・言語は ja・本物の置き場を守る設定が入っている", p2.length === 1 && p2[0].inWorker === true && p2[0].controlToken === null && p2[0].controlUrl === null && p2[0].locale === "ja" && String(p2[0].guard).includes(".pleiad"), JSON.stringify(p2));
    t.ok("--jobs 2: worker の置き場は親が渡した AGENT_HOST_DATA ではなく、worker 専用の一時ディレクトリ（終わると消える）", !!p2[0]?.data && path.resolve(p2[0].data) !== path.resolve(userData) && path.basename(p2[0].data).startsWith("pleiad-test-data-") && p2[0].dataExists === true && !fs.existsSync(p2[0].data), p2[0]?.data);
    t.ok("--jobs 2: 親が渡した AGENT_HOST_DATA（利用者の置き場の代わり）には何も書かれない・消されない", fs.existsSync(userData) && fs.readdirSync(userData).length === 0);
    t.ok("--jobs 1 の置き場も一時ディレクトリで、終わると消える", !!p1[0]?.data && path.basename(p1[0].data).startsWith("pleiad-test-data-") && !fs.existsSync(p1[0].data) && p1[0].data !== p2[0]?.data);

    const probeDir3 = path.join(tmp, "probe3");
    fs.mkdirSync(probeDir3);
    const sh1 = await fixtureRun(GOOD, ["--shard", "1/2", "--timings", path.join(tmp, "s1.json")], { RUNNER_FIXTURE_OUT: probeDir3 });
    const sh2 = await fixtureRun(GOOD, ["--shard", "2/2", "--timings", path.join(tmp, "s2.json")], { RUNNER_FIXTURE_OUT: probeDir3 });
    const S1 = read(path.join(tmp, "s1.json"));
    const S2 = read(path.join(tmp, "s2.json"));
    const sn = [...S1.suites, ...S2.suites].map((s) => s.name);
    t.ok("--shard 1/2 と 2/2 を走らせた和は、全 suite をちょうど 1 回ずつ・同じ結果（--jobs 1 と一致）", sn.length === GOOD.length && new Set(sn).size === GOOD.length && same([...S1.suites, ...S2.suites].map((s) => [s.name, s.status, s.judgements]).sort(), T1.suites.map((s) => [s.name, s.status, s.judgements]).sort()) && sh1.stdout.includes("shard 1/2") && sh2.stdout.includes("shard 2/2"), JSON.stringify({ expected: view(T1), shards: [S1, S2].map(doc => ({ suites: view(doc), problems: doc.problems })), exits: [sh1.code, sh2.code] }));
    t.ok("fx-heavy（重い）は fx-pass-a と別の shard", S1.suites.some((s) => s.name === "fx-heavy") !== S1.suites.some((s) => s.name === "fx-pass-a") && S1.planHash === S2.planHash && S1.planHash !== T1.planHash);

    // ---- store の置き場 ------------------------------------------------------------------------------------------------------
    {
      const r = await fixtureRun(["./fx-data-take.mjs", "./fx-data-use.mjs"], ["--jobs", "1"]);
      t.ok("先の suite が自分の置き場を指して store を読み、消しても、後の suite の store はプロセスの置き場を使う（走らせる前に固める）", r.code === 0, r.stdout.slice(-600));
      const deleted = await fixtureRun(["./fx-data-delete.mjs", "./fx-data-use.mjs"], ["--jobs", "1"]);
      t.ok("共有の置き場を消した suite だけが落ち、次の suite は置き場を使える",
        deleted.code === 1 && deleted.stdout.includes("[fx-data-delete]") && deleted.stdout.includes("共有データ置き場を削除した")
        && deleted.stdout.includes("OK  store の置き場は、このプロセスの置き場"), deleted.stdout.slice(-600));
    }

    // ---- 絞り込みと worker の本数 -----------------------------------------------------------------------------------------
    {
      const f = await fixtureRun(GOOD, ["--jobs", "3", "--shard", "1/1", "pass", "--timings", path.join(tmp, "f.json")]);
      const F = read(path.join(tmp, "f.json"));
      t.ok("絞り込み（pass）・--jobs 3・--shard 1/1 の組み合わせ: 選ばれた 2 本だけ走り、worker は本数に合わせて 2 本まで", same(F.suites.map((s) => s.name), ["fx-pass-a", "fx-pass-b"]) && f.code === 0 && F.workers.filter((w) => w.suites > 0).length <= 2 && f.stdout.includes("減らした"), `${f.code} ${JSON.stringify(F.suites.map((s) => s.name))}`);
      t.ok("全部通ると終了コード 0・timings の ok が true", F.ok === true && F.totals.failedSuites === 0);
    }

    // ---- 異常系 -----------------------------------------------------------------------------------------------------------
    {
      const C = ["./fx-pass-a.mjs", "./fx-exit.mjs", "./fx-kill.mjs", "./fx-throw.mjs", "./fx-mismatch.mjs", "./fx-nodefault.mjs", "./fx-pass-b.mjs"];
      const c = await fixtureRun(C, ["--jobs", "2", "--timings", path.join(tmp, "c.json")]);
      const CT = read(path.join(tmp, "c.json"));
      const st = Object.fromEntries(CT.suites.map((s) => [s.name, s.status]));
      t.ok("worker が途中で死んでも（exit・kill）、その suite だけが crash の失敗になり、ほかは最後まで走る", c.code === 1 && st["fx-exit"] === "crash" && st["fx-kill"] === "crash" && st["fx-pass-a"] === "pass" && st["fx-pass-b"] === "pass", JSON.stringify(st));
      t.ok("suite の例外・読み込めない・default が関数でない・登録と実際の name の不一致は、その suite の失敗（error / fail）", st["fx-throw"] === "error" && st["fx-nodefault"] === "error" && Object.values(st).includes("fail") && c.stdout.includes("FX-THROW-BOOM") && c.stdout.includes("登録した名前と export const name が一致する"), JSON.stringify(st));
      t.ok("例外に cause があれば、そのコードとメッセージが 1 行で出る（fetch failed の原因が読める。worker 経由でも）", c.stdout.includes("原因(cause): FX_CAUSE_CODE FX-CAUSE-MESSAGE"));
      t.ok("死んだ worker の失敗には、終了コードと直近の出力（遺言）が残る", c.stdout.includes("exit 7") && c.stdout.includes("FX-EXIT-LAST-WORDS") && c.stdout.includes("worker が最後まで走り切る"));
      t.ok("登録した 7 本が欠けも重複もなく 1 回ずつ記録される・実行の整合の問題は無い（worker の死は suite の失敗として数える）", CT.suites.length === C.length && new Set(CT.suites.map((s) => s.name)).size === C.length && CT.problems.length === 0, JSON.stringify(CT.problems));
      t.ok("死んだ worker の置き場も後始末される・生きている worker は残らない", CT.workers.length >= 3 && CT.workers.every((w) => w.dataDirRemoved === true && w.pid > 0 && !alive(w.pid)), JSON.stringify(CT.workers.map((w) => [w.id, w.pid, w.dataDirRemoved])));
      t.ok("全体の終了コードは 1・timings の ok は false", CT.ok === false);

      const D = ["./fx-pass-a.mjs", "./fx-throw.mjs", "./fx-mismatch.mjs", "./fx-nodefault.mjs"];
      const d = await fixtureRun(D, ["--jobs", "1", "--timings", path.join(tmp, "d.json")]);
      const DT = read(path.join(tmp, "d.json"));
      const ds = Object.fromEntries(DT.suites.map((s) => [s.name, s.status]));
      t.ok("--jobs 1 でも、例外・default が関数でない・name の不一致は失敗になり、残りは走る", d.code === 1 && ds["fx-pass-a"] === "pass" && ds["fx-throw"] === "error" && ds["fx-nodefault"] === "error" && Object.values(ds).includes("fail"), JSON.stringify(ds));
      t.ok("--jobs 1 でも cause の 1 行が、その場の出力と末尾の失敗の一覧の両方に出る・timings の error は 1 行目のまま", d.stdout.split("原因(cause): FX_CAUSE_CODE FX-CAUSE-MESSAGE").length - 1 === 2 && DT.suites.find((s) => s.name === "fx-throw").error === "Error: FX-THROW-BOOM", JSON.stringify(DT.suites.find((s) => s.name === "fx-throw")));
    }

    // ---- React の画面と言語の受け手の後始末（残した suite だけを落とし、次の suite を巻き込まない）--------------------------------------
    {
      const direct = [];
      for (const dir of ["tests/unit", "tests/lib"]) {
        for (const item of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
          const file = `${dir}/${item.name}`;
          if (!item.isFile() || !file.endsWith(".mjs") || file === "tests/lib/react-views.mjs") continue;
          if (/from\s+['"]react-dom\/client['"]/.test(fs.readFileSync(path.join(ROOT, file), "utf8"))) direct.push(file);
        }
      }
      t.ok("試験は createRoot を react-dom/client から直接 import しない（tests/lib/react-views.mjs を使う）", direct.length === 0, direct.join("\n"));
      const r = await fixtureRun(["./fx-react-leak.mjs", "./fx-react-after.mjs"], ["--jobs", "1", "--retry-failed", "1", "--timings", path.join(tmp, "react-leak.json")]);
      const R = read(path.join(tmp, "react-leak.json"));
      const st = Object.fromEntries(R.suites.map((s) => [s.name, s.status]));
      t.ok("React の root・言語の受け手を残した suite だけが落ち、落ちた所に root の作成位置と受け手の件数が出る",
        r.code === 1 && st["fx-react-leak"] === "fail" && R.suites[0].retried === null && r.stdout.includes("React root") && r.stdout.includes("fx-react-leak.mjs") && r.stdout.includes("言語の受け手が 1 件"),
        `${r.code} ${JSON.stringify(st)} ${r.stdout.slice(-700)}`);
      t.ok("次の無関係な suite は、残った画面や受け手に巻き込まれずに通る", st["fx-react-after"] === "pass", JSON.stringify(st));
    }

    // ---- 回収の判定（合成データ。pid の使い回し・止める直前の再確認・読めないときの扱い）-----------------------------------------------
    {
      const T0 = 1_000_000;   // worker を起こした時刻
      const tbl = (rows) => new Map(rows.map(([pid, ppid, created]) => [pid, { ppid, created }]));
      const root = { pid: 100, spawnedAt: T0, endedAt: T0 + 5000 };
      const names = (m) => [...m.keys()].sort((a, b) => a - b);
      t.ok("生きている worker の子孫（孫まで）を集める。root 自身・自分・無関係なプロセスは入れない", same(names(ownedDescendants(tbl([[100, 1, T0 + 10], [200, 100, T0 + 100], [300, 200, T0 + 200], [400, 1, T0 + 50], [500, 400, T0 + 60], [999, 100, T0 + 300]]), [{ pid: 100, spawnedAt: T0 }], 999)), [200, 300]));
      t.ok("root の pid が別のプロセスに使い回されている（生まれた時刻が、起こした時刻と違う）なら、その新しい子孫も辿らない", ownedDescendants(tbl([[100, 1, T0 + 3_600_000], [200, 100, T0 + 3_600_500], [300, 200, T0 + 3_600_900]]), [root]).size === 0);
      t.ok("root が死んでいて、その pid の子が root の死より後に生まれていたら（使い回された pid の子）辿らない。死ぬ前に生まれた子（本物の孫）は辿る", same(names(ownedDescendants(tbl([[200, 100, T0 + 1000], [201, 100, T0 + 3_600_000], [300, 201, T0 + 3_600_100]]), [root])), [200]));
      // 起こした時刻 1000 → worker の死 2000 → 同じ pid の新しいプロセスが 2500（許容幅の 15 秒の中）に生まれ、その子が 3000 に生まれた
      const reusedSoon = ownedDescendants(tbl([[100, 1, 2500], [200, 100, 3000]]), [{ pid: 100, spawnedAt: 1000, endedAt: 2000 }], 999, 10_000);
      t.ok("worker の死（endedAt 2000）より後に同じ pid で生まれた新しいプロセス（2500。起こした時刻 1000 から 15 秒の許容幅の中）とその新しい子（3000）は、絶対に対象にしない", reusedSoon.size === 0);
      t.ok("死んだ worker が（ハンドルが残って）表にまだ載っているときは、本物として子孫を辿る（生まれた時刻が死より前）", ownedDescendants(tbl([[100, 1, 1100], [200, 100, 1500]]), [{ pid: 100, spawnedAt: 1000, endedAt: 2000 }], 999, 10_000).has(200));
      t.ok("worker が知らせた bornAt があれば、それと 3 秒以内の作成時刻だけを本物とする（15 秒の許容幅の中でも、bornAt から離れていれば辿らない）", ownedDescendants(tbl([[100, 1, 1000 + 10_000], [200, 100, 1000 + 10_500]]), [{ pid: 100, spawnedAt: 1000, bornAt: 1100 }], 999).size === 0 && ownedDescendants(tbl([[100, 1, 1500], [200, 100, 1800]]), [{ pid: 100, spawnedAt: 1000, bornAt: 1100 }], 999).has(200));
      t.ok("作成時刻が表に無い（0）root は、本物かを確かめられないので辿らない（対象にしない）", ownedDescendants(tbl([[100, 1, 0], [200, 100, 5000]]), [{ pid: 100, spawnedAt: 1000 }], 999).size === 0);
      t.ok("子が親より先に生まれていたら（親の pid が使い回された）辿らない", ownedDescendants(tbl([[100, 1, T0 + 10], [200, 100, T0 + 100], [300, 200, T0 - 600_000]]), [{ pid: 100, spawnedAt: T0 }]).has(300) === false);
      t.ok("root の生まれた時刻が許容幅の中なら生きている root として辿る", ownedDescendants(tbl([[100, 1, T0 + 500], [200, 100, T0 + 900]]), [{ pid: 100, spawnedAt: T0 }]).has(200));
      const kills = [];
      const kill = (pid, sig) => { kills.push([pid, sig]); };
      const live = tbl([[200, 100, T0 + 1000], [300, 200, T0 + 1100], [700, 1, T0 + 1200]]);
      const r1 = reapOwned([root], { platform: "win32", list: () => live, kill });
      t.ok("Windows: 鎖で辿れる子孫だけを止める（無関係な 700 は止めない）", r1.killed === 2 && same(kills.map((k) => k[0]).sort(), [200, 300]) && !r1.error, JSON.stringify({ r1, kills }));
      kills.length = 0;
      const r2 = reapOwned([root], { platform: "win32", list: () => null, kill });
      t.ok("Windows: プロセス表が読めないときは error を返し、何も止めない（注意だけで成功にしない）", !!r2.error && r2.killed === 0 && kills.length === 0);
      let calls = 0;
      const r3 = reapOwned([root], { platform: "win32", list: () => (++calls === 1 ? live : null), kill });
      t.ok("Windows: 止める直前の再読みができなければ error・何も止めない", !!r3.error && kills.length === 0);
      calls = 0;
      const r4 = reapOwned([root], { platform: "win32", list: () => (++calls === 1 ? live : tbl([[200, 100, T0 + 1000], [300, 4242, T0 + 1100]])), kill });
      t.ok("Windows: 読んでから止めるまでに別のプロセスへ変わったもの（親が違う）は止めない", same(kills.map((k) => k[0]), [200]) && r4.killed === 1, JSON.stringify(kills));
      calls = 0;
      kills.length = 0;
      reapOwned([root], { platform: "win32", list: () => (++calls === 1 ? live : tbl([[200, 100, T0 + 77_000], [300, 200, T0 + 1100]])), kill });
      t.ok("Windows: 生まれた時刻が変わっていたもの（pid の使い回し）は止めない", same(kills.map((k) => k[0]), [300]), JSON.stringify(kills));
      kills.length = 0;
      reapOwned([{ pid: 100, spawnedAt: T0 }], { platform: "win32", list: () => tbl([[100, 1, T0 + 10], [200, 100, T0 + 100]]), kill });
      t.ok("root が今も生きている場合も、子孫だけを止める（root は止めない。root は呼び出し側が止める）", same(kills.map((k) => k[0]), [200]));

      // Linux: 環境変数の印（/proc/<pid>/environ）。偽の /proc で
      const proc = path.join(tmp, "fakeproc");
      for (const [pid, env] of [[10, `A=1\0${WORKER_TAG_ENV}=run-w1\0B=2`], [11, `${WORKER_TAG_ENV}=run-w2\0`], [12, "A=1\0B=2"], [13, `${WORKER_TAG_ENV}=run-w1`], [14, `${WORKER_TAG_ENV}=run-w1x`], [15, `X${WORKER_TAG_ENV}=run-w1`]]) {
        fs.mkdirSync(path.join(proc, String(pid)), { recursive: true });
        fs.writeFileSync(path.join(proc, String(pid), "environ"), env);
      }
      fs.mkdirSync(path.join(proc, "notapid"));
      fs.mkdirSync(path.join(proc, "16"));   // environ が読めない
      kills.length = 0;
      const n = killTagged(["run-w1"], { procDir: proc, kill, selfPid: 13 });
      t.ok("印（worker ごとの一意の文字列）が完全一致するプロセスだけを止める（別の worker の印・印なし・前方一致・別の変数名・自分・読めないものは止めない）", n === 1 && same(kills, [[10, "SIGKILL"]]), JSON.stringify(kills));
      t.ok("印の一覧が空・/proc が無いときは何もしない", killTagged([], { procDir: proc, kill }) === 0 && killTagged(["x"], { procDir: path.join(tmp, "none"), kill }) === 0);
      kills.length = 0;
      const rp = reapOwned([{ pid: 4321, spawnedAt: T0, tag: "run-w2" }], { platform: "linux", kill });
      t.ok("POSIX: worker のグループへ kill（-pid）してから、印のあるものを探す（本物の /proc に印が無ければ、グループだけ）", kills.some((k) => k[0] === -4321 && k[1] === "SIGKILL") && rp.killed >= 1);
    }

    // ---- 孫のプロセスの回収（所有した worker の子孫だけ。ほかのプロセスには触れない）------------------------------------------------------
    {
      const outDir = path.join(tmp, "orphans");
      fs.mkdirSync(outDir);
      const r = await fixtureRun(["./fx-pass-a.mjs", "./fx-orphan.mjs", "./fx-leak.mjs", "./fx-pass-b.mjs"], ["--jobs", "2", "--timings", path.join(tmp, "o.json")], { RUNNER_FIXTURE_OUT: outDir });
      const O = read(path.join(tmp, "o.json"));
      const orphan = readJsonIf(path.join(outDir, "child-fx-orphan.json"));
      const leak = readJsonIf(path.join(outDir, "child-fx-leak.json"));
      const pids = [orphan?.plain, orphan?.holder, orphan?.detached, leak?.child].filter(Boolean);
      for (const name of ["orphan", "leak"]) stray.push(...ownPidsIn(path.join(outDir, `child-fx-${name}.json`)));
      // 止めるのは非同期（OS が片付けるまで少しかかる）ので、少し待って見る
      const gone = await waitFor(() => pids.every((p) => !alive(p)), 8000);
      const st = Object.fromEntries(O.suites.map((x) => [x.name, x.status]));
      t.ok("worker が途中で死んだ suite は crash の失敗・suite が子を残して普通に終わったものと、ほかは通る", r.code === 1 && st["fx-orphan"] === "crash" && st["fx-leak"] === "pass" && st["fx-pass-a"] === "pass" && st["fx-pass-b"] === "pass", JSON.stringify(st));
      t.ok("worker が起こした孫（worker の出力を掴んだまま居座る子・detached の子・普通の子・suite が残した子）は、ランナーが終わるまでに残らない（detached の子は、Windows は親子の鎖で・Linux は worker ごとの環境変数の印で見つける。印の読める /proc が無い macOS だけは、グループを抜けた子が範囲外）", pids.length === 4 && (gone || (process.platform === "darwin" && [orphan.plain, orphan.holder, leak.child].every((p) => !alive(p)))), JSON.stringify({ orphan, leak, aliveNow: pids.filter(alive) }));
      t.ok("worker（死んだもの・終わったもの）も残らない", O.workers.every((w) => !alive(w.pid)) && O.workers.every((w) => w.dataDirRemoved === true), JSON.stringify(O.workers.map((w) => [w.id, w.pid, w.dataDirRemoved])));
      t.ok("関係ないプロセス（ユーザーの別の作業の代わり）には触れない", alive(bystander.pid));
      t.ok("回収した本数が timings に残る（Windows は detached の子を鎖で辿って止める）", process.platform !== "win32" || O.reapedProcesses >= 1, JSON.stringify({ reaped: O.reapedProcesses, errors: O.reapErrors }));
      t.ok("終了コード 1（worker の死は失敗）", r.code === 1);

      // 実際の経路: core/host-shell.mjs（POSIX は detached のシェル。入力欄の `!` と同じ）で孫を起こしたまま worker が死ぬ
      const shellOut = path.join(tmp, "shell");
      fs.mkdirSync(shellOut);
      const rs = await fixtureRun(["./fx-pass-a.mjs", "./fx-shell.mjs"], ["--jobs", "2", "--timings", path.join(tmp, "sh.json")], { RUNNER_FIXTURE_OUT: shellOut });
      const SH = read(path.join(tmp, "sh.json"));
      const shellChild = readJsonIf(path.join(shellOut, "child-fx-shell.json"));
      stray.push(...ownPidsIn(path.join(shellOut, "child-fx-shell.json")));
      const shellGone = shellChild && process.platform !== "win32" ? await waitFor(() => !alive(shellChild.child), 8000) : null;
      // Windows の Git Bash（msys）は、孫を自分の子として起こした後、仲介のプロセスが worker の死と一緒に消えると親子の鎖が切れる（孫の親が存在しない pid になる）。
      // 鎖で辿れず、ほかの作業のプロセスと区別する印も無いので、この場合だけは回収を保証しない（止められるのは worker が生きている間の取り消し・正常な終わり）。ここでは残りものを最後に止める
      // macOS も保証しない: POSIX のシェルは detached（グループを抜ける）で、印の読める /proc が無いので見つけられない（上の「worker が起こした孫」の判定と同じ。issue #72）
      t.ok("ホストのシェル（core/host-shell.mjs）が起こした孫は、worker が途中で死んでも残らない（Linux。Windows の Git Bash 経由と macOS は保証しない）", rs.code === 1 && SH.suites.find((x) => x.name === "fx-shell")?.status === "crash" && !!shellChild && (process.platform === "win32" || process.platform === "darwin" || !!shellGone), JSON.stringify({ code: rs.code, shellChild, alive: shellChild && alive(shellChild.child), tail: rs.stdout.slice(-300) }));
      t.ok("そのときも関係ないプロセスには触れない", alive(bystander.pid));
    }
    {
      // 親のランナー（入口のプロセス）を外から止める: worker は自分と子孫（suite が起こしたもの）を残さない
      const outDir = path.join(tmp, "cancel");
      fs.mkdirSync(outDir);
      const env = { ...process.env, RUNNER_FIXTURE_FILES: JSON.stringify(["./fx-hang.mjs", "./fx-pass-a.mjs"]), RUNNER_FIXTURE_OUT: outDir };
      delete env.AGENT_HOST_DATA;
      delete env.PLEIAD_DATA;
      const driver = spawn(process.execPath, [ENTRY, "--jobs", "2"], { cwd: ROOT, env, stdio: "ignore", windowsHide: true });
      const info = await waitFor(() => readJsonIf(path.join(outDir, "child-fx-hang.json")), 30_000);
      stray.push(...ownPidsIn(path.join(outDir, "child-fx-hang.json")));
      t.ok("取り消しの準備: suite が子を起こしてから待っている", !!info && alive(info.worker) && alive(info.child), JSON.stringify(info));
      driver.kill();
      const reaped = info ? await waitFor(() => !alive(info.worker) && !alive(info.child), 15_000) : null;
      t.ok("親のランナーが止められると、worker と、その suite が起こした孫が残らない", !!reaped, JSON.stringify({ info, workerAlive: info && alive(info.worker), childAlive: info && alive(info.child) }));
      t.ok("関係ないプロセスには触れない（取り消しのとき）", alive(bystander.pid));
    }

    if (process.platform === "win32") {
      // プロセス表（PowerShell）が読めない環境: 子孫が残っていないか確かめられないので、注意だけで成功にせず失敗にする
      const blind = await fixtureRun(["./fx-pass-a.mjs", "./fx-pass-b.mjs"], ["--jobs", "2"], { PATH: path.dirname(process.execPath) });
      t.ok("Windows: プロセス表が読めないと、suite が全部通っても終了コード 1（回収を確かめられなかったことを失敗に数える）", blind.code === 1 && blind.stdout.includes("子孫のプロセスの回収を確かめられなかった"), `${blind.code} ${blind.stdout.slice(-300)} ${blind.stderr.slice(-300)}`);
    }

    // ---- 落ちた suite だけの流し直し（--retry-failed）------------------------------------------------------------------------------
    {
      const attempts = (dir) => { try { return fs.readFileSync(path.join(dir, "flaky-attempts"), "utf8").split("\n").filter(Boolean).length; } catch { return 0; } };
      const outDir = (n) => { const d = path.join(tmp, n); fs.mkdirSync(d); return d; };
      const noCi = { GITHUB_ACTIONS: undefined, GITHUB_STEP_SUMMARY: undefined };
      const F2 = ["./fx-pass-a.mjs", "./fx-flaky.mjs"];

      // 既定は流し直さない（手元の npm test と同じ）。--retry-failed 0 も同じ
      for (const extra of [[], ["--retry-failed", "0"]]) {
        const out = outDir(`retry-off-${extra.length}`);
        const r = await fixtureRun(F2, ["--timings", path.join(tmp, `ro${extra.length}.json`), ...extra], { RUNNER_FIXTURE_OUT: out, ...noCi });
        const R = read(path.join(tmp, `ro${extra.length}.json`));
        t.ok(`既定（${extra.join(" ") || "指定なし"}）は流し直さない: 1 回目だけ落ちる suite は落ちたまま・終了コード 1・1 回しか走らない`, r.code === 1 && attempts(out) === 1 && R.suites.every((s) => s.retried === null) && R.totals.retriedSuites === 0 && !r.stdout.includes("流し直し"), `${r.code} ${attempts(out)}`);
      }

      for (const jobs of ["1", "2"]) {
        const out = outDir(`retry-on-${jobs}`);
        const summary = path.join(tmp, `summary-${jobs}.md`);
        const r = await fixtureRun(F2, ["--jobs", jobs, "--retry-failed", "1", "--timings", path.join(tmp, `rt${jobs}.json`)], { RUNNER_FIXTURE_OUT: out, GITHUB_ACTIONS: "true", GITHUB_STEP_SUMMARY: summary });
        const R = read(path.join(tmp, `rt${jobs}.json`));
        const flaky = R.suites.find((s) => s.name === "fx-flaky");
        t.ok(`--retry-failed 1（--jobs ${jobs}）: 1 回目だけ落ちた suite は流し直しで通り、終了コード 0・ちょうど 2 回走る・通った suite は流し直さない`, r.code === 0 && attempts(out) === 2 && flaky.status === "pass" && R.ok === true && R.suites.find((s) => s.name === "fx-pass-a").retried === null && (r.stdout.match(/── fx-pass-a/g) ?? []).length === 1, `${r.code} ${attempts(out)} ${r.stdout.slice(-300)}`);
        t.ok(`流し直しは timings に残る（retried: 1 回目の失敗・結果。totals.retriedPassed。args.retryFailed）。流し直しの worker は別（retry: true）`, flaky.retried?.outcome === "passed" && flaky.retried.first.failedJudgements === 1 && flaky.retried.first.description.includes("FLAKY-FIRST-ATTEMPT") && flaky.retried.second === null && R.totals.retriedSuites === 1 && R.totals.retriedPassed === 1 && R.args.retryFailed === 1 && R.workers.some((w) => w.retry === true) && R.problems.length === 0, JSON.stringify(flaky.retried));
        t.ok(`端末に、どの suite が 1 回目に落ちて流し直しで通ったかが残る`, /流し直しで通った suite[^\n]*: 1 本/.test(r.stdout) && r.stdout.includes("- fx-flaky — 1 回目: 1 回目だけ落ちる判定") && r.stdout.includes("══ 流し直し"), r.stdout.slice(-500));
        t.ok(`GitHub Actions の中（GITHUB_ACTIONS=true）では、警告の注釈（::warning）と、ジョブのまとめ（GITHUB_STEP_SUMMARY）に残る`, /^::warning title=[^\n]*::fx-flaky: 1 回目に落ちたが、流し直しで通った/m.test(r.stdout) && fs.existsSync(summary) && fs.readFileSync(summary, "utf8").includes("| fx-flaky |") && fs.readFileSync(summary, "utf8").includes("緑として扱っている"), fs.existsSync(summary) ? fs.readFileSync(summary, "utf8") : "まとめが無い");
      }
      {
        const out = outDir("retry-no-ci");
        const r = await fixtureRun(F2, ["--retry-failed", "1"], { RUNNER_FIXTURE_OUT: out, ...noCi });
        t.ok("GitHub Actions の外では注釈を出さない（端末の一覧だけ）", r.code === 0 && !r.stdout.includes("::warning") && r.stdout.includes("流し直しで通った suite"));
      }

      // 2 回目も落ちれば赤。落ちた suite だけを流し直す
      for (const jobs of ["1", "2"]) {
        const summary = path.join(tmp, `summary-fail-${jobs}.md`);
        const r = await fixtureRun(["./fx-pass-a.mjs", "./fx-fail.mjs", "./fx-pass-b.mjs"], ["--jobs", jobs, "--retry-failed", "1", "--timings", path.join(tmp, `rf${jobs}.json`)], { GITHUB_ACTIONS: "true", GITHUB_STEP_SUMMARY: summary });
        const R = read(path.join(tmp, `rf${jobs}.json`));
        const fail = R.suites.find((s) => s.name === "fx-fail");
        t.ok(`--retry-failed 1（--jobs ${jobs}）: 2 回目も落ちる suite は赤のまま（終了コード 1・失敗の詳細が末尾に残る・ちょうど 2 回走る・通った suite は 1 回）`, r.code === 1 && fail.status === "fail" && fail.retried?.outcome === "failed" && fail.retried.second.failedJudgements === 1 && R.ok === false && (r.stdout.match(/── fx-fail/g) ?? []).length === 2 && (r.stdout.match(/── fx-pass-/g) ?? []).length === 2 && r.stdout.includes("[fx-fail]") && r.stdout.includes("FAIL-DETAIL-1") && r.stdout.includes("流し直しでも落ちた suite"), `${r.code} ${r.stdout.slice(-400)}`);
        t.ok(`2 回とも落ちたことも、ジョブのまとめに残る（赤）`, fs.readFileSync(summary, "utf8").includes("流し直しでも落ちたもの") && fs.readFileSync(summary, "utf8").includes("| fx-fail |"));
      }

      // ランナーの整合の失敗（worker の死・登録した名前の不一致）は流し直さない。例外は流し直す（通常の失敗と同じ）
      {
        const r = await fixtureRun(["./fx-pass-a.mjs", "./fx-exit.mjs", "./fx-mismatch.mjs", "./fx-throw.mjs"], ["--jobs", "2", "--retry-failed", "1", "--timings", path.join(tmp, "ri.json")], { ...noCi });
        const R = read(path.join(tmp, "ri.json"));
        const st = Object.fromEntries(R.suites.map((s) => [s.name, [s.status, s.retried?.outcome ?? null]]));
        const header = /══ 流し直し[^\n]*/.exec(r.stdout)?.[0] ?? "";
        t.ok("worker の異常終了（crash）・登録した名前の不一致（fx-ghost。ファイルは fx-mismatch）は流し直さない（失敗のまま）。例外で中断した suite は流し直す", r.code === 1 && st["fx-exit"][0] === "crash" && st["fx-exit"][1] === null && st["fx-ghost"][1] === null && st["fx-ghost"][0] === "fail" && st["fx-throw"][1] === "failed" && header.includes("fx-throw") && !header.includes("fx-exit") && !header.includes("fx-ghost"), `${JSON.stringify(st)} ${header}`);
      }

      // 部品: 何を流し直すか・注釈の escape・まとめの書き込み失敗
      {
        const mkSuite = (label, detail) => { const s = new Suite("x", "x"); const log = console.log; console.log = () => {}; try { s.ok(label, false, detail); } finally { console.log = log; } return s; };
        t.ok("isRetryable: 判定が落ちた・例外 → 流し直す / 通った・skip・crash・missing・ランナーの整合の判定 → 流し直さない",
          isRetryable({ suite: mkSuite("a", "d") }) && isRetryable({ suite: Object.assign(new Suite("x", "x"), { error: "boom" }) })
          && !isRetryable({ suite: new Suite("x", "x") }) && !isRetryable({ suite: mkSuite("a", "d"), status: "crash" }) && !isRetryable({ suite: mkSuite("a", "d"), status: "missing" })
          && !isRetryable({ suite: mkSuite("テストの後に本体の git の worktree が増えていない", "d") }) && !isRetryable({ suite: mkSuite("登録した名前と export const name が一致する", "d") }));
        const info = buildRetryEntry({ name: "n|1", first: mkSuite("100%\n落ちた, :", "a\nb"), second: new Suite("x", "x") });
        const lines = [];
        const files = [];
        const env = { GITHUB_ACTIONS: "true", GITHUB_STEP_SUMMARY: "S" };
        const r1 = reportRetriesToCi([info], { env, write: (s) => lines.push(s), append: (f, s) => files.push([f, s]), platform: "linux", node: "v22.13.0" });
        t.ok("注釈は 1 行（改行・% は escape。title の : と , も）・まとめの表の | は escape", r1.annotations === 1 && lines.length === 1 && lines[0].startsWith("::warning title=") && !lines[0].slice(0, -1).includes("\n") && lines[0].includes("100%25%0A落ちた, :") && lines[0].includes("linux / node v22.13.0") && files[0][1].includes("n\\|1"), lines[0]);
        const many = Array.from({ length: 13 }, (_, i) => ({ ...info, name: `s${i}` }));
        lines.length = 0;
        const r2 = reportRetriesToCi(many, { env, write: (s) => lines.push(s), append: () => {} });
        t.ok("注釈は 10 本まで + 残りの件数の 1 行（まとめには全部）", r2.annotations === 11 && lines.length === 11 && lines[10].includes("ほか 3 本"));
        const r3 = reportRetriesToCi([info], { env, write: (s) => lines.push(s), append: () => { throw new Error("EACCES"); } });
        t.ok("まとめのファイルが書けなくても失敗にしない（注釈は出る）・Actions の外・流し直し 0 本では何も出さない", r3.annotations === 1 && r3.summary === false && reportRetriesToCi([info], { env: {}, write: () => { throw new Error("出さない"); }, append: () => { throw new Error("出さない"); } }).annotations === 0 && reportRetriesToCi([], { env, write: () => { throw new Error("出さない"); } }).annotations === 0);
      }
    }

    // ---- suite ごとの時間の上限（結果を返さない suite で、CI が黙って止まらない）---------------------------------------------------
    {
      const W = { map: new Map([["heavy", 77_000], ["light", 40], ["huge", 600_000]]), defaultMs: 3000 };
      t.ok("上限: 重みの 5 倍と 180 秒の大きい方（軽い suite・重みの無い suite は下限、重い suite は 5 倍）",
        suiteLimitMs(W, "light") === SUITE_LIMIT_FLOOR_MS && suiteLimitMs(W, "unknown") === SUITE_LIMIT_FLOOR_MS && suiteLimitMs(W, "heavy") === 77_000 * SUITE_LIMIT_FACTOR && suiteLimitMs(W, "huge") === 3_000_000 && SUITE_LIMIT_FLOOR_MS === 180_000 && SUITE_LIMIT_FACTOR === 5);
      t.ok("上限: 固定の値（PLEIAD_TEST_SUITE_TIMEOUT_MS）は全 suite に効き、0 は上限なし", suiteLimitMs(W, "heavy", 1500) === 1500 && suiteLimitMs(W, "light", 1500) === 1500 && suiteLimitMs(W, "heavy", 0) === null);
      const env = readTimeoutEnv({ PLEIAD_TEST_SUITE_TIMEOUT_MS: "2500", PLEIAD_TEST_PROGRESS_MS: "800" });
      t.ok("環境変数: 上限と知らせる間隔を読む。無ければ（重みから決める・既定の間隔）", env.fixedMs === 2500 && env.progressMs === 800 && readTimeoutEnv({}).fixedMs === null && readTimeoutEnv({}).progressMs === PROGRESS_MS && readTimeoutEnv({ PLEIAD_TEST_SUITE_TIMEOUT_MS: "0" }).fixedMs === 0);
      t.ok("環境変数が不正（整数でない・負・間隔 0）なら ArgError",
        ["abc", "-1", "1.5"].every((v) => throws(() => readTimeoutEnv({ PLEIAD_TEST_SUITE_TIMEOUT_MS: v })) instanceof ArgError) && throws(() => readTimeoutEnv({ PLEIAD_TEST_PROGRESS_MS: "0" })) instanceof ArgError);
      const NOENV = { PLEIAD_TEST_SUITE_TIMEOUT_MS: undefined, PLEIAD_TEST_PROGRESS_MS: undefined };
      const badEnv = await fixtureRun(["./fx-pass-a.mjs"], ["--jobs", "1"], { ...NOENV, PLEIAD_TEST_SUITE_TIMEOUT_MS: "abc" });
      t.ok("環境変数が不正なら、何も走らせず終了コード 2", badEnv.code === 2 && !badEnv.stdout.includes("── fx-"), `${badEnv.code} ${badEnv.stderr.slice(0, 200)}`);

      // 終わらない suite 2 本 + 通る 2 本。上限（2.5 秒）で止められ、残りは新しい worker で続く
      const LIMIT = { PLEIAD_TEST_SUITE_TIMEOUT_MS: "2500", PLEIAD_TEST_PROGRESS_MS: "800" };
      const STALL = ["./fx-stall.mjs", "./fx-stall-once.mjs", "./fx-pass-a.mjs", "./fx-pass-b.mjs"];
      const out1 = path.join(tmp, "stall-1");
      fs.mkdirSync(out1);
      const r = await fixtureRun(STALL, ["--jobs", "2", "--timings", path.join(tmp, "stall-1.json")], { RUNNER_FIXTURE_OUT: out1, ...LIMIT });
      const R = read(path.join(tmp, "stall-1.json"));
      const by = Object.fromEntries(R.suites.map((x) => [x.name, x]));
      const info = readJsonIf(path.join(out1, "child-fx-stall.json"));
      stray.push(...ownPidsIn(path.join(out1, "child-fx-stall.json")));
      t.ok("上限を過ぎた suite は timeout の失敗に数え、終了コード 1。時間は上限の近く（その suite が 120 秒待たれない）",
        r.code === 1 && by["fx-stall"].status === "timeout" && by["fx-stall-once"].status === "timeout" && by["fx-stall"].ms >= 2400 && by["fx-stall"].ms < 15_000 && by["fx-stall"].limitMs === 2500 && R.ok === false, `${r.code} ${JSON.stringify(R.suites.map((x) => [x.name, x.status, x.ms]))}`);
      t.ok("名前・上限・そこまでの出力が出る（worker が抱えていた分も）", r.stdout.includes("── fx-stall") && r.stdout.includes("STALL-PARTIAL-OUTPUT") && r.stdout.includes("STALL-ONCE-OUTPUT") && r.stdout.includes("の時間内に終わる") && r.stdout.includes("fx-stall が") && r.stdout.includes("直近の出力"), r.stdout.slice(-900));
      t.ok("残りの suite は新しい worker で続き、通る（worker が 4 本以上起きる・止めた worker の置き場は消える）",
        by["fx-pass-a"].status === "pass" && by["fx-pass-b"].status === "pass" && R.workers.length >= 4 && R.workers.every((w) => w.dataDirRemoved === true) && R.problems.length === 0 && R.totals.failedSuites === 2, JSON.stringify({ workers: R.workers.length, problems: R.problems, totals: R.totals }));
      const gone = info ? await waitFor(() => !alive(info.worker) && !alive(info.child), 15_000) : null;
      t.ok("止めた worker と、その suite が起こした孫は残らない・関係ないプロセスには触れない", !!info && !!gone && alive(bystander.pid), JSON.stringify(info));
      t.ok("長く走っている suite は「実行中: <名前>（経過 …）」と知らせる（間隔ごと）", /実行中: fx-stall（経過 \d+ 秒・上限 3 秒・worker \d+）/.test(r.stdout), r.stdout.slice(-900));

      // --retry-failed: 止められた suite も流し直す。揺れで止まった suite は通れば緑、止まり続ける suite は赤のまま
      const out2 = path.join(tmp, "stall-2");
      fs.mkdirSync(out2);
      const rr = await fixtureRun(STALL, ["--jobs", "2", "--retry-failed", "1", "--timings", path.join(tmp, "stall-2.json")], { RUNNER_FIXTURE_OUT: out2, ...LIMIT });
      const RR = read(path.join(tmp, "stall-2.json"));
      const byR = Object.fromEntries(RR.suites.map((x) => [x.name, x]));
      const infoR = readJsonIf(path.join(out2, "child-fx-stall.json"));
      stray.push(...ownPidsIn(path.join(out2, "child-fx-stall.json")));
      const count = (file) => { try { return fs.readFileSync(path.join(out2, file), "utf8").split("\n").filter(Boolean).length; } catch { return 0; } };
      t.ok("--retry-failed 1: 1 回目だけ止まった suite は流し直しで通って緑、止まり続ける suite は 2 回止められて赤（終了コード 1）",
        rr.code === 1 && byR["fx-stall-once"].status === "pass" && byR["fx-stall-once"].retried?.outcome === "passed" && count("stall-once-attempts") === 2 && byR["fx-stall"].status === "timeout" && byR["fx-stall"].retried?.outcome === "failed" && count("stall-attempts") === 2 && RR.totals.retriedSuites === 2 && RR.totals.retriedPassed === 1, `${rr.code} ${JSON.stringify(RR.suites.map((x) => [x.name, x.status, x.retried?.outcome]))} ${rr.stdout.slice(-500)}`);
      t.ok("流し直しの注釈・まとめに、止められたことが残る", rr.stdout.includes("流し直しで通った suite") && rr.stdout.includes("fx-stall-once") && rr.stdout.includes("流し直しでも落ちた suite") && rr.stdout.includes("の時間内に終わる"), rr.stdout.slice(-700));
      // 止めたのに結果を返さなかった後も、通る suite は 1 回ずつしか走らない
      t.ok("通る suite は流し直さない・ちょうど 1 回ずつ走る", byR["fx-pass-a"].retried === null && byR["fx-pass-b"].retried === null && (rr.stdout.match(/── fx-pass-a/g) ?? []).length === 1);
      const gone2 = infoR ? await waitFor(() => !alive(infoR.worker) && !alive(infoR.child), 15_000) : null;
      t.ok("流し直しで止めた worker と孫も残らない", !!infoR && !!gone2);

      // 上限の無い通常の実行（--jobs 1 は止められないが、通る suite は今までどおり）
      const j1 = await fixtureRun(["./fx-pass-a.mjs", "./fx-pass-b.mjs"], ["--jobs", "1", "--timings", path.join(tmp, "limit-j1.json")], NOENV);
      const J1 = read(path.join(tmp, "limit-j1.json"));
      t.ok("既定の上限（重みから決める）では、通る suite は影響を受けない・timings に suite ごとの上限が入る（--jobs 1 は null）", j1.code === 0 && J1.suites.every((x) => x.limitMs === null));
      const j2 = await fixtureRun(["./fx-pass-a.mjs", "./fx-pass-b.mjs"], ["--jobs", "2", "--timings", path.join(tmp, "limit-j2.json")], NOENV);
      const J2 = read(path.join(tmp, "limit-j2.json"));
      t.ok("--jobs 2 の timings には suite ごとの上限が入る（重みの 5 倍と 180 秒の大きい方）", j2.code === 0 && J2.suites.every((x) => x.limitMs === SUITE_LIMIT_FLOOR_MS), JSON.stringify(J2.suites.map((x) => x.limitMs)));
    }

    // ---- global の戻し（suite が global に残したものが、同じ worker の次の suite に届かない）----------------------------------------------
    {
      // 部品: 代役の対象（本物の global には触れない）で、控える・戻す・知らせるを見る
      const target = (label, object, extra = {}) => ({ label, kind: "object", object, ...extra });
      /** 控えて、change で汚して、戻す。戻した項目の一覧と、on・diff で出る行を返す */
      const cycle = (targets, change) => {
        const snap = snapshotGlobals(targets);
        change();
        const items = restoreGlobals(snap);
        return { snap, items, on: formatReport(items, "on"), diff: formatReport(items, "diff") };
      };
      const summary = (items) => items.map((i) => `${i.what}:${i.key}:${i.how}${i.quiet ? ":quiet" : ""}`).sort();
      const entriesOf = (o) => JSON.stringify(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
      // 通ったときは補足を出さない（補足は失敗の手がかり。通るたびに数十行の出力が出ると、全件の出力が読みにくくなる）
      const judge = (label, pass, detail = "") => t.ok(label, pass, pass ? "" : detail);

      {
        const SYM = Symbol("fx.unit");
        const o = { stay: 1, swapped: { gen: 0 }, removed: "r" };
        const first = o.swapped;
        const c = cycle([target("fake", o)], () => { o.added = { v: 1 }; o[SYM] = "s"; delete o.removed; o.swapped = { gen: 1 }; });
        judge("戻す（部品）: 足された項目（文字列・Symbol）は消え、消された項目と替えられた項目は元へ戻る。戻した後にもう一度戻しても何も起きない",
          !("added" in o) && !(SYM in o) && o.removed === "r" && o.swapped === first && o.stay === 1 && restoreGlobals(c.snap).length === 0
          && same(summary(c.items), ["added:Symbol(fx.unit):restored", "added:added:restored", "changed:swapped:restored", "removed:removed:restored"]), JSON.stringify(summary(c.items)));
      }
      {
        const o = { gone: undefined, valued: 1, hollowToValue: undefined };
        const c = cycle([target("fake", o)], () => { o.CSS = undefined; delete o.gone; o.valued = undefined; o.hollowToValue = 5; });
        judge("戻す（部品）: 元の不具合の形（代入で戻したつもりで、値 undefined の自前の項目が残る）も消える。消された値の無い項目も戻り、値が変わったものも戻る",
          !Object.hasOwn(o, "CSS") && Object.hasOwn(o, "gone") && o.gone === undefined && o.valued === 1 && Object.hasOwn(o, "hollowToValue") && o.hollowToValue === undefined
          && same(summary(c.items), ["added:CSS:restored:quiet", "changed:hollowToValue:restored", "changed:valued:restored", "removed:gone:restored:quiet"]), JSON.stringify(summary(c.items)));
        judge("知らせる（部品）: 値の無い項目だけが変わった分は、on では知らせず（毎回出すと本物の知らせが埋もれる）、diff だけが「値の無い項目」と出す。値が変わったものは on でも知らせる",
          c.on.length === 1 && c.on[0].includes("valued") && c.on[0].includes("hollowToValue") && !c.on[0].includes("CSS") && !c.on[0].includes("gone")
          && c.diff.some((l) => l.includes("CSS（値の無い項目）")) && c.diff.some((l) => l.includes("gone（値の無い項目）")), JSON.stringify({ on: c.on, diff: c.diff }));
      }
      {
        const o = {};
        const c = cycle([target("fake", o, { keep: [{ key: "libKey", why: "試験用の理由" }] })], () => { o.libKey = { init: true }; o.other = 1; });
        judge("残す項目（KEEP）: ライブラリが 1 回だけ足す項目は足されても残り、一覧に当たらない項目だけ消える。on では残した項目を知らせず、diff は「残した」と出す",
          Object.hasOwn(o, "libKey") && !Object.hasOwn(o, "other") && same(summary(c.items), ["added:libKey:kept:quiet", "added:other:restored"])
          && c.on.length === 1 && c.on[0].includes("other") && !c.on[0].includes("libKey") && c.diff.some((l) => l.includes("libKey は残した（KEEP_GLOBALS")), JSON.stringify({ items: summary(c.items), on: c.on, diff: c.diff }));
      }
      {
        const OWN = Symbol.for("fx.unit.owned");
        const o = { [OWN]: "before" };
        const c = cycle([target("fake", o, { owned: [{ key: OWN, why: "ランナーが入れ直す" }] })], () => { o[OWN] = "after"; o.fresh = 1; });
        judge("ランナー自身が入れ直す項目（RUNNER_OWNED_GLOBALS）は、見ない・戻さない・知らせない", o[OWN] === "after" && !("fresh" in o) && same(summary(c.items), ["added:fresh:restored"]), JSON.stringify(summary(c.items)));
      }
      {
        const o = { fixed: 1 };
        Object.defineProperty(o, "fixed", { writable: true, configurable: false });
        let c = null;
        const e = throws(() => { c = cycle([target("fake", o)], () => { Object.defineProperty(o, "sticky", { value: 1, configurable: false }); Object.defineProperty(o, "fixed", { writable: false }); }); });
        judge("戻せない項目（configurable でない足された項目・writable を締められた項目）は、例外を出さず、戻したとは言わずに名前と理由を知らせる",
          e === null && o.sticky === 1 && Object.getOwnPropertyDescriptor(o, "fixed").writable === false && same(summary(c.items), ["added:sticky:failed", "changed:fixed:failed"])
          && c.on.length === 1 && /sticky は消せなかった（configurable でない）/.test(c.on[0]) && /fixed は戻せなかった/.test(c.on[0]) && !c.on[0].includes("KEEP_GLOBALS"), JSON.stringify({ e: e && String(e), on: c?.on }));
      }
      {
        const raw = {};
        let phase = "normal";
        const proxy = new Proxy(raw, {
          deleteProperty() { throw new Error("trap-delete"); },
          ownKeys(base) { if (phase === "ownKeys") throw new Error("trap-ownKeys"); return Reflect.ownKeys(base); },
        });
        let c1 = null;
        let c2 = null;
        let c3 = null;
        const e = throws(() => {
          c1 = cycle([target("proxy", proxy)], () => { raw.added = 1; });                    // 消す処理が例外
          const snap = snapshotGlobals([target("proxy", proxy)]);
          phase = "ownKeys";
          c2 = { items: restoreGlobals(snap) };                                              // 戻すときに一覧が読めない
          c3 = { items: restoreGlobals(snapshotGlobals([target("proxy", proxy)])) };         // 控えるときに一覧が読めない
        });
        judge("対象が例外を投げても（消す・一覧を読む・控える）、戻す処理は例外を出さず、戻せなかった理由を 1 行で知らせる",
          e === null && same(summary(c1.items), ["added:added:failed"]) && same(summary(c2.items), ["restore::failed"]) && same(summary(c3.items), ["snapshot::failed"])
          && formatReport(c1.items)[0].includes("消せなかった（trap-delete）") && formatReport(c2.items)[0].includes("戻す途中で失敗した（trap-ownKeys）") && formatReport(c3.items)[0].includes("控えられなかった（trap-ownKeys）"),
          JSON.stringify({ e: e && String(e), c1: c1?.items, c2: c2?.items, c3: c3?.items }));
      }
      {
        const o = {};
        const guard = createGlobalGuard({ mode: "on", targets: [target("fake", o)] });
        const snap = guard.begin();
        o.leftover = "x";
        const lines = guard.end(snap);
        judge("ガード: begin で控え、end で戻して、suite の出力に出す行（文字列の配列）を返す", !("leftover" in o) && lines.length === 1 && lines[0].startsWith("  [global] ") && lines[0].includes("leftover") && guard.mode === "on");
        const off = createGlobalGuard({ mode: "off", targets: [target("fake", o)] });
        const offSnap = off.begin();
        o.leftover = "y";
        judge("ガード（off）: 控えず・戻さず・出さない（昔の動き）", offSnap === null && same(off.end(offSnap), []) && o.leftover === "y" && off.mode === "off");
        const noTargets = createGlobalGuard({ mode: "on", targets: () => { throw new Error("targets-boom"); } });
        const brokenLines = noTargets.end(noTargets.begin());
        const weird = createGlobalGuard({ mode: "on", targets: [] });
        let weirdLines = null;
        const weirdError = throws(() => { weirdLines = weird.end({}); });
        judge("ガード: 対象の一覧が作れない・控えが壊れていても例外は出さず、suite の結果に影響しない旨を 1 行で知らせる（戻す処理の失敗が suite を落とさない）",
          brokenLines.length === 1 && brokenLines[0].includes("控えられなかった（targets-boom）") && weirdError === null && weirdLines.length === 1 && weirdLines[0].includes("戻す処理が失敗した（suite の結果には影響しない）"), JSON.stringify({ brokenLines, weirdLines }));
      }
      {
        const env = { KEEP_ME: "keep-me-value", GONE: "gone-secret-value", CHANGED: "orig-secret-value" };
        const origin = entriesOf(env);
        const c = cycle([{ label: "process.env", kind: "env", object: env }], () => { env.NEWVAR = "new-secret-value"; delete env.GONE; env.CHANGED = "changed-secret-value"; });
        const text = c.diff.join("\n");
        judge("環境変数（部品）: 足された・消された・替えられた名前が元へ戻る。知らせるのは名前だけで、値（秘密になりうる）は行に出ない",
          entriesOf(env) === origin && same(summary(c.items), ["added:NEWVAR:restored", "changed:CHANGED:restored", "removed:GONE:restored"]) && ["NEWVAR", "GONE", "CHANGED"].every((n) => text.includes(n)) && !/secret-value|keep-me-value/.test(text), text);
        const probeName = `PLEIAD_RC_ENV_PROBE_${process.pid}`;
        const real = cycle([{ label: "process.env", kind: "env", object: process.env }], () => { process.env[probeName] = "1"; });
        judge("環境変数（本物の process.env）: 足した名前が戻る", !(probeName in process.env) && same(summary(real.items), [`added:${probeName}:restored`]), JSON.stringify(summary(real.items)));
      }
      {
        // 環境変数の残す一覧（KEEP_ENV）は KEEP_GLOBALS と同じ考え方。残すのは「足された」ときだけで、値を替えられた・消された名前は、一覧にあっても今までどおり元へ戻す
        const keepEnv = [{ key: "LIB_ONCE", why: "試験用の理由" }];
        const envOf = (object) => ({ label: "process.env", kind: "env", object, keep: keepEnv });
        const added = { STAY: "stay-secret-value" };
        const a = cycle([envOf(added)], () => { added.LIB_ONCE = "once-secret-value"; added.OTHER_NEW = "other-secret-value"; });
        const changed = { LIB_ONCE: "orig-secret-value" };
        const b = cycle([envOf(changed)], () => { changed.LIB_ONCE = "changed-secret-value"; });
        const removed = { LIB_ONCE: "orig-secret-value" };
        const c = cycle([envOf(removed)], () => { delete removed.LIB_ONCE; });
        const text = [a, b, c].flatMap((x) => [...x.on, ...x.diff]).join("\n");
        judge("残す環境変数（KEEP_ENV の形・部品）: 足された名前は値のまま残り、一覧に当たらない名前だけ消える。on では残した名前を知らせず、diff は「残した」と出す。知らせるのは名前だけで、値は出ない",
          added.LIB_ONCE === "once-secret-value" && !("OTHER_NEW" in added) && added.STAY === "stay-secret-value" && same(summary(a.items), ["added:LIB_ONCE:kept:quiet", "added:OTHER_NEW:restored"])
          && a.on.length === 1 && a.on[0].includes("OTHER_NEW") && !a.on[0].includes("LIB_ONCE") && a.diff.some((l) => l.includes("LIB_ONCE は残した（KEEP_ENV の項目）")) && !/secret-value/.test(text),
          JSON.stringify({ items: summary(a.items), on: a.on, diff: a.diff }));
        judge("残す環境変数（KEEP_ENV の形・部品）: 残すのは足されたときだけ。一覧にある名前でも、値を替えられた分・消された分は今までどおり元へ戻る",
          changed.LIB_ONCE === "orig-secret-value" && same(summary(b.items), ["changed:LIB_ONCE:restored"]) && removed.LIB_ONCE === "orig-secret-value" && same(summary(c.items), ["removed:LIB_ONCE:restored"]),
          JSON.stringify([summary(b.items), summary(c.items)]));
      }
      {
        // 本物の一覧の項目の形。この 2 つが一覧に無いと、足されたものとして消される（globalDispatcher は消せずに知らせが出る・環境変数は消えて同じ worker では置き直されない）
        const dispatcher = Symbol.for("undici.globalDispatcher.1");
        const noDefault = "NoDefaultCurrentDirectoryInExePath";
        const addDispatcher = (o) => Object.defineProperty(o, dispatcher, { value: { simulatedBy: "runner-contract" }, writable: true, enumerable: false, configurable: false });
        const g1 = {};
        const withList = cycle([target("fake", g1, { keep: KEEP_GLOBALS })], () => addDispatcher(g1));
        const g0 = {};
        const withoutList = cycle([target("fake", g0, { keep: KEEP_GLOBALS.filter((k) => k.key !== dispatcher) })], () => addDispatcher(g0));
        const e1 = {};
        const envWith = cycle([{ label: "process.env", kind: "env", object: e1, keep: KEEP_ENV }], () => { e1[noDefault] = "1"; });
        const e0 = {};
        const envWithout = cycle([{ label: "process.env", kind: "env", object: e0, keep: KEEP_ENV.filter((k) => k.key !== noDefault) }], () => { e0[noDefault] = "1"; });
        judge("本物の一覧: Node の fetch（undici）の configurable でない globalDispatcher と、Claude の SDK の NoDefaultCurrentDirectoryInExePath は、足されても残り、on では知らせない。一覧に無ければ、前者は「消せなかった」、後者は消される（この 2 項目が一覧に要る理由）",
          Object.hasOwn(g1, dispatcher) && same(summary(withList.items), ["added:Symbol(undici.globalDispatcher.1):kept:quiet"]) && withList.on.length === 0 && withList.diff.some((l) => l.includes("Symbol(undici.globalDispatcher.1) は残した（KEEP_GLOBALS の項目）"))
          && Object.hasOwn(g0, dispatcher) && same(summary(withoutList.items), ["added:Symbol(undici.globalDispatcher.1):failed"]) && withoutList.on.length === 1 && withoutList.on[0].includes("消せなかった")
          && e1[noDefault] === "1" && same(summary(envWith.items), [`added:${noDefault}:kept:quiet`]) && envWith.on.length === 0 && envWith.diff.some((l) => l.includes(`${noDefault} は残した（KEEP_ENV の項目）`))
          && !(noDefault in e0) && same(summary(envWithout.items), [`added:${noDefault}:restored`]) && envWithout.on.length === 1,
          JSON.stringify({ withList: summary(withList.items), withoutList: summary(withoutList.items), envWith: summary(envWith.items), envWithout: summary(envWithout.items) }));
      }
      {
        const o = {};
        Object.defineProperty(o, "lazyA", { get() { return 42; }, configurable: true, enumerable: true });
        Object.defineProperty(o, "lazyB", { get() { return 42; }, configurable: true, enumerable: true });
        const c = cycle([target("fake", o)], () => {
          Object.defineProperty(o, "lazyA", { value: 42, writable: true, configurable: true, enumerable: true });   // 触られて、値の項目になっただけ（値は同じ）
          Object.defineProperty(o, "lazyB", { value: 43, writable: true, configurable: true, enumerable: true });   // 値まで替わった
        });
        judge("遅延の項目（getter が、触られて値の項目に置き換わっただけ。値が同じ）は戻さず、知らせない。値まで替わっていれば元の getter へ戻す",
          Object.getOwnPropertyDescriptor(o, "lazyA").value === 42 && typeof Object.getOwnPropertyDescriptor(o, "lazyB").get === "function" && o.lazyB === 42
          && same(summary(c.items), ["changed:lazyA:left:quiet", "changed:lazyB:restored"]) && c.on.length === 1 && c.on[0].includes("lazyB") && !c.on[0].includes("lazyA")
          && c.diff.some((l) => l.includes("lazyA") && l.includes("そのままにした")), JSON.stringify({ items: summary(c.items), on: c.on }));
      }
      {
        const raw = { lazy: 1 };
        let fired = false;
        const proxy = new Proxy(raw, {
          getOwnPropertyDescriptor(base, key) {
            // 記述子を読んだだけで、別の項目が足される遅延の項目（V8 の遅延の data 項目。読み込まれる undici が configurable でない global を足す形）
            if (key === "lazy" && !fired) { fired = true; Object.defineProperty(base, "late", { value: 1, configurable: false }); }
            return Reflect.getOwnPropertyDescriptor(base, key);
          },
        });
        const c = cycle([target("lazy", proxy)], () => {});
        judge("控えるために記述子を読んだ途中で足された項目（遅延の項目が読み込むライブラリの global）は、suite が足したものとして扱わない（消せない失敗を毎回知らせない）", fired && Object.hasOwn(raw, "late") && c.items.length === 0, JSON.stringify(summary(c.items)));
      }
      {
        const o = { swapped: 1 };
        const many = cycle([target("globalThis", o)], () => { for (let i = 1; i <= 10; i++) o[`leak${String(i).padStart(2, "0")}`] = i; });
        const changedOnly = cycle([target("globalThis", o)], () => { o.swapped = 2; });
        const doc = {};
        const onDocument = cycle([target("document", doc)], () => { doc.activeElement = null; });
        const envKept = { SWAPPED: "swapped-secret-value" };
        const envOf = () => ({ label: "process.env", kind: "env", object: envKept, keep: KEEP_ENV });
        const envOnly = cycle([envOf()], () => { envKept.LEAK_ENV = "leak-secret-value"; });
        const envChanged = cycle([envOf()], () => { envKept.SWAPPED = "changed-secret-value"; });
        const both = cycle([target("globalThis", o), envOf()], () => { o.leakBoth = 1; envKept.LEAK_BOTH = "both-secret-value"; });
        judge("知らせる行（環境変数）: process.env に足された項目を消したときは KEEP_ENV へ、globalThis と両方なら KEEP_GLOBALS・KEEP_ENV へ足す案内が付く。値が替わっただけなら付かない。名前だけが出て、値は出ない",
          envOnly.on.length === 1 && envOnly.on[0].includes("LEAK_ENV") && envOnly.on[0].includes("KEEP_ENV へ") && !envOnly.on[0].includes("KEEP_GLOBALS")
          && envChanged.on.length === 1 && envChanged.on[0].includes("SWAPPED") && !envChanged.on[0].includes("KEEP_ENV") && !envChanged.on[0].includes("KEEP_GLOBALS")
          && both.on.length === 1 && both.on[0].includes("leakBoth") && both.on[0].includes("LEAK_BOTH") && both.on[0].includes("KEEP_GLOBALS・KEEP_ENV へ")
          && !/secret-value/.test([envOnly, envChanged, both].flatMap((x) => [...x.on, ...x.diff]).join("\n")) && !("LEAK_ENV" in envKept) && !("LEAK_BOTH" in envKept) && envKept.SWAPPED === "swapped-secret-value", JSON.stringify({ envOnly: envOnly.on, envChanged: envChanged.on, both: both.on }));
        judge("知らせる行: 名前は 8 件まで（残りは「ほか N 件」）。足された項目を消したときだけ、残す一覧へ足す案内が付く（globalThis には KEEP_GLOBALS。それぞれの一覧はその対象にしか効かないので、document に足された項目には付けない）",
          many.on.length === 1 && many.on[0].includes("leak08") && !many.on[0].includes("leak09") && many.on[0].includes("ほか 2 件") && many.on[0].includes("KEEP_GLOBALS")
          && changedOnly.on.length === 1 && !changedOnly.on[0].includes("KEEP_GLOBALS")
          && onDocument.on.length === 1 && onDocument.on[0].includes("activeElement") && !onDocument.on[0].includes("KEEP_GLOBALS") && !Object.hasOwn(doc, "activeElement")
          && same(formatReport([]), []), JSON.stringify({ many: many.on, changedOnly: changedOnly.on, onDocument: onDocument.on }));
      }
      {
        const keepKeys = KEEP_GLOBALS.map((k) => k.key);
        judge("KEEP_GLOBALS: 項目ごとに理由が書いてあり、重複せず、今ある 4 件（zod の 2 つ・graceful-fs の queue・Node の fetch（undici）の globalDispatcher）が入っている。ライブラリの global の名前が変わったら、この一覧と fx-g-dirty の判定が先に落ちる",
          Object.isFrozen(KEEP_GLOBALS) && KEEP_GLOBALS.every((k) => (typeof k.key === "string" || typeof k.key === "symbol") && typeof k.why === "string" && k.why.trim().length > 10) && new Set(keepKeys).size === keepKeys.length
          && keepKeys.includes("__zod_globalConfig") && keepKeys.includes("__zod_globalRegistry") && keepKeys.includes(Symbol.for("graceful-fs.queue")) && keepKeys.includes(Symbol.for("undici.globalDispatcher.1")));
        const envKeys = KEEP_ENV.map((k) => k.key);
        judge("KEEP_ENV: KEEP_GLOBALS と同じ形（項目ごとに理由が書いてあり、重複しない。名前は文字列）で、今ある 1 件（Claude の SDK が読み込まれたとき 1 回だけ代入する NoDefaultCurrentDirectoryInExePath）が入っている",
          Object.isFrozen(KEEP_ENV) && KEEP_ENV.every((k) => typeof k.key === "string" && k.key.length > 0 && typeof k.why === "string" && k.why.trim().length > 10) && new Set(envKeys).size === envKeys.length
          && envKeys.includes("NoDefaultCurrentDirectoryInExePath"));
        judge("RUNNER_OWNED_GLOBALS: ランナーが suite のたびに入れ直す再起動用の項目（RESTART_GLOBAL_KEY）が入っている", Object.isFrozen(RUNNER_OWNED_GLOBALS) && RUNNER_OWNED_GLOBALS.some((o) => o.key === RESTART_GLOBAL_KEY && o.why.length > 10));
        const targets = defaultTargets();
        const labels = targets.map((x) => x.label);
        const hasDocument = typeof globalThis.document === "object" && globalThis.document !== null;
        const envTarget = targets.find((x) => x.label === "process.env");
        judge("既定の対象: globalThis（KEEP_GLOBALS とランナー自身の項目つき）・document（代役が object のときだけ）・N.prototype・process.env（環境変数は名前と値で扱う。KEEP_ENV つき）",
          labels[0] === "globalThis" && targets[0].keep === KEEP_GLOBALS && targets[0].owned === RUNNER_OWNED_GLOBALS && labels.includes("N.prototype") && labels.includes("document") === hasDocument
          && envTarget?.kind === "env" && envTarget?.object === process.env && envTarget?.keep === KEEP_ENV, labels.join());
        const modeOf = (v) => globalsModeFromEnv({ PLEIAD_TEST_GLOBALS: v });
        judge("PLEIAD_TEST_GLOBALS: 無い・空 → on。on・diff・off（前後の空白は無視）。おかしな値は例外にする（黙って既定に戻さない）",
          globalsModeFromEnv({}) === "on" && modeOf("") === "on" && modeOf("on") === "on" && modeOf(" diff ") === "diff" && modeOf("off") === "off"
          && ["bogus", "1", "true", "ON"].every((v) => String(throws(() => modeOf(v))?.message).includes("PLEIAD_TEST_GLOBALS")));
      }

      // 実際の流れ: fx-g-dirty が globalThis・document・N.prototype・process.env に足す・消す・替えるをした後に、同じ worker で fx-g-probe が流れて、何が残っているかを記録する。
      // fx-g-hold は --jobs 2 で fx-g-dirty と fx-g-probe を同じ worker に続けて流すための保持役（重い順に配るので、hold が 1 本をふさぎ、もう 1 本に dirty → probe が続く）
      const gWeights = path.join(tmp, "g-weights.json");
      fs.writeFileSync(gWeights, JSON.stringify({ schema: 1, defaultMs: 100, suites: { "fx-g-hold": 900, "fx-g-dirty": 50, "fx-g-probe": 10 } }));
      const gDirty = ["./fx-g-dirty.mjs", "./fx-g-probe.mjs"];
      const gHold = ["./fx-g-hold.mjs", ...gDirty];
      const gRun = async (tag, files, args, env = {}) => {
        const out = path.join(tmp, `g-${tag}`);
        fs.mkdirSync(out);
        const timings = path.join(tmp, `g-${tag}.json`);
        const r = await fixtureRun(files, [...args, "--timings", timings], { PLEIAD_TEST_GLOBALS: undefined, RUNNER_FIXTURE_WEIGHTS: gWeights, RUNNER_FIXTURE_OUT: out, ...env });
        return { ...r, dirty: readJsonIf(path.join(out, "g-dirty.json")), probe: readJsonIf(path.join(out, "g-probe.json")), T: readJsonIf(timings), lines: r.stdout.split("\n").filter((l) => l.includes("[global]")) };
      };
      const [on1, on2, off1, off2, diff1, badMode] = await Promise.all([
        gRun("on1", gDirty, ["--jobs", "1"]),
        gRun("on2", gHold, ["--jobs", "2"]),
        gRun("off1", gDirty, ["--jobs", "1"], { PLEIAD_TEST_GLOBALS: "off" }),
        gRun("off2", gHold, ["--jobs", "2"], { PLEIAD_TEST_GLOBALS: "off" }),
        gRun("diff1", gDirty, ["--jobs", "1"], { PLEIAD_TEST_GLOBALS: "diff" }),
        fixtureRun(["./fx-pass-a.mjs"], ["--jobs", "1"], { PLEIAD_TEST_GLOBALS: "bogus" }),
      ]);
      const SHAPES = {
        "globalThis（足す・値の無い項目を足す・Symbol を足す・消す・値を替える・記述子を替える）": ["global:add", "global:add-hollow", "global:add-symbol", "global:remove", "global:swap-value", "global:swap-descriptor"],
        "document（足す・値の無い項目を足す・消す・メソッドを替える・document と location 自体を替える）": ["document:add", "document:add-hollow", "document:remove", "document:swap", "document:replace-object", "location:replace-object"],
        "N.prototype（足す・消す・替える）": ["proto:add", "proto:swap", "proto:remove"],
        "process.env（足す・消す・替える）": ["env:add", "env:remove", "env:change"],
      };
      const shown = (g) => JSON.stringify(g.probe);
      for (const [group, shapes] of Object.entries(SHAPES)) {
        judge(`${group}: 戻す仕組みを外すと（off）、次の suite に残りが届く。この試験が残りを見られていることの確認（--jobs 1・--jobs 2）`, [off1, off2].every((g) => g.probe && shapes.every((s) => g.probe.leaks.includes(s))), `${shown(off1)} ${shown(off2)}`);
        judge(`${group}: 戻す仕組みがあれば、同じ worker の次の suite に何も届かない（--jobs 1・--jobs 2）`, [on1, on2].every((g) => g.probe && shapes.every((s) => !g.probe.leaks.includes(s))), `${shown(on1)} ${shown(on2)}`);
      }
      judge("次の suite は fx-g-dirty と同じプロセス（--jobs 1）・同じ worker（--jobs 2。親ではない）で流れた", !!on1.dirty && on1.dirty.pid === on1.probe?.pid && on1.probe?.inWorker === false
        && !!on2.dirty && on2.dirty.pid === on2.probe?.pid && on2.probe?.inWorker === true && on2.dirty.pid !== process.pid && !!off2.dirty && off2.dirty.pid === off2.probe?.pid, JSON.stringify([on1.dirty, on1.probe?.pid, on2.dirty, on2.probe?.pid, off2.dirty, off2.probe?.pid]));
      judge("残すと決めた項目（zod の __zod_globalConfig・__zod_globalRegistry・graceful-fs の queue・undici の globalDispatcher・Claude の SDK の環境変数 NoDefaultCurrentDirectoryInExePath）は戻されずに残る。戻せない項目（configurable でない）も残る。--jobs 1・--jobs 2 の両方で同じ",
        [on1, on2].every((g) => same(g.probe?.kept, ["keep:zod-config", "keep:zod-registry", "keep:graceful-fs", "keep:undici", "keep:env", "keep:sticky"])), `${shown(on1)} ${shown(on2)}`);
      const suiteOf = (g, n) => g.T?.suites.find((s) => s.name === n);
      judge("戻す仕組みは suite の結果を変えない: 戻せない項目があっても、fx-g-dirty の 2 判定・fx-g-probe の 1 判定は通り、終了コードは 0（on・diff・off、--jobs 1・2 のどれも同じ。zod のキーの名前が変わると、fx-g-dirty の判定が落ちる）",
        [on1, on2, off1, off2, diff1].every((g) => g.code === 0 && suiteOf(g, "fx-g-dirty")?.status === "pass" && suiteOf(g, "fx-g-dirty")?.judgements === 2 && suiteOf(g, "fx-g-probe")?.status === "pass" && suiteOf(g, "fx-g-probe")?.judgements === 1 && g.T?.totals?.failedJudgements === 0),
        JSON.stringify([on1, on2, off1, off2, diff1].map((g) => [g.code, g.T?.suites.map((s) => [s.name, s.status, s.judgements])])));

      const NAMES = ["__fxGAdded", "Symbol(fx.g.sym)", "__fxGRemoved", "__fxGSwapped", "__fxGDescriptor", "fxDocAdded", "createElementNS", "createElement ", "fxProtoAdded", "matches", "after", "FX_G_ADDED", "FX_G_REMOVED", "FX_G_CHANGED", "__fxGSticky"];
      const VALUES = ["added-by-dirty", "sym-by-dirty", "removed-original", "descriptor-original", "descriptor-replaced", "doc-added", "doc-swapped", "doc-replaced", "proto-added", "proto-swapped", "env-added", "env-changed", "env-removed-original", "env-changed-original", "replaced.invalid"];
      judge("既定（on）: 値のある変化は、suite の出力の末尾に 1 行（[global]）で知らせる。戻した項目の名前は出て、値（環境変数の値も）は出ない",
        [on1, on2].every((g) => g.lines.length === 1 && g.lines[0].startsWith("  [global] ") && NAMES.every((n) => g.lines[0].includes(n)) && VALUES.every((v) => !g.stdout.includes(v)) && /__fxGSticky は消せなかった/.test(g.lines[0])), `${on1.lines.join("\n")}`);
      judge("既定（on）: 値の無い項目と、残した項目（KEEP_GLOBALS・KEEP_ENV）は知らせない（毎回出すと本物の知らせが埋もれる）。足された項目を消したときは、KEEP_GLOBALS・KEEP_ENV の案内が付く",
        [on1, on2].every((g) => !/__fxGHollow|fxDocHollow|__zod_global|graceful-fs|undici|NoDefaultCurrentDirectoryInExePath/.test(g.stdout) && g.lines[0]?.includes("KEEP_GLOBALS・KEEP_ENV へ")), on1.stdout.slice(-900));
      judge("--jobs 1 と --jobs 2 は、知らせる行も同じ（同じプロセス・worker のどちらでも同じ動き）", on1.lines.length === 1 && same(on1.lines, on2.lines), JSON.stringify([on1.lines, on2.lines]));
      const diffText = diff1.lines.join("\n");
      judge("PLEIAD_TEST_GLOBALS=diff: 知らせない分（値の無い項目・残した項目）も含めて、対象と種類ごとに 1 行ずつ全部出す。先頭に、そのモードで走っていると出す",
        diff1.lines.length > 10 && diff1.lines.every((l) => l.startsWith("  [global] ")) && diffText.includes("__fxGHollow（値の無い項目）") && diffText.includes("fxDocHollow（値の無い項目）")
        && /__zod_globalConfig[^\n]*残した（KEEP_GLOBALS/.test(diffText) && diffText.includes("Symbol(graceful-fs.queue)") && /NoDefaultCurrentDirectoryInExePath[^\n]*残した（KEEP_ENV/.test(diffText)
        && VALUES.every((v) => !diff1.stdout.includes(v)) && diff1.stdout.includes("PLEIAD_TEST_GLOBALS=diff"), diff1.stdout.slice(-1200));
      judge("PLEIAD_TEST_GLOBALS=off: 戻さず・知らせず、そのモードで走っていると先頭に出す（昔の動き。原因の切り分け用）。既定では、モードの行は出ない",
        [off1, off2].every((g) => g.lines.length === 0 && g.stdout.includes("PLEIAD_TEST_GLOBALS=off")) && [on1, on2].every((g) => !g.stdout.includes("PLEIAD_TEST_GLOBALS=")));
      judge("PLEIAD_TEST_GLOBALS がおかしな値なら、何も走らせず終了コード 2（黙って既定に戻さない）", badMode.code === 2 && !badMode.stdout.includes("── fx-") && badMode.stderr.includes("PLEIAD_TEST_GLOBALS"), `${badMode.code} ${badMode.stderr.slice(0, 200)}`);
    }

    // ---- 後片付け（own-process）と、偽のサーバーの番号（listen-local） ---------------------------------------------------------------
    {
      const idle = () => spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
      const mine = idle(), other = idle();
      try {
        ownPid(mine.pid);
        t.ok("自分が起こしたプロセスは、後から pid で止められる", ownAlive(mine.pid) && stopOwn(mine.pid, "SIGKILL") && await waitFor(() => !ownAlive(mine.pid)));
        // 覚えた時刻より後に作られた = その pid は、間に終わって別のプロセスへ使い回された
        ownPid(other.pid, Date.now() - 60_000);
        const file = path.join(tmp, "old-pid.txt");
        fs.writeFileSync(file, String(other.pid));
        const reused = [ownAlive(other.pid), stopOwn(other.pid, "SIGKILL")];
        fs.utimesSync(file, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
        const [fromFile] = ownPidsIn(file);
        reused.push(ownAlive(fromFile), stopOwn(fromFile, "SIGKILL"));
        await new Promise((r) => setTimeout(r, 200));
        t.ok("使い回された pid の相手（覚えた時刻より後に作られたプロセス）は、生きていると数えず、止めない", fromFile === other.pid && !reused.includes(true) && other.exitCode === null && other.signalCode === null && alive(other.pid), JSON.stringify(reused));
        t.ok("覚えていない pid・無い pid・無いファイルは、何もしない", !stopOwn(bystander.pid) && !stopOwn(undefined) && !stopOwn(ownPid(null)) && !ownPidsIn(path.join(tmp, "none.txt")).length && alive(bystander.pid));
      } finally { for (const child of [mine, other]) child.kill("SIGKILL"); }
    }
    {
      const ports = [6667, 10080, 50123], closed = [];
      const server = { once() {}, off() {}, listen: (_port, _host, done) => done(), address: () => ({ port: ports[0] }), close: (done) => { closed.push(ports.shift()); done(); } };
      t.ok("偽のサーバーは、fetch が断る番号に当たったら取り直す", await listenLocal(server) === 50123 && same(closed, [6667, 10080]), closed.join());
      const causes = await Promise.all([...BLOCKED_PORTS].map((port) => fetch(`http://127.0.0.1:${port}/`).then(() => "", (e) => e.cause?.message)));
      t.ok("取り直す番号は、どれも fetch が断る", causes.every((cause) => cause === "bad port"), causes.join());
    }

    // ---- 不正な引数・登録は、何も走らせない -------------------------------------------------------------------------------------
    {
      const rs = await Promise.all([
        fixtureRun(GOOD, ["--jobs", "0"]), fixtureRun(GOOD, ["--jobs", "2", "--shard", "5/2"]), fixtureRun(GOOD, ["--wat"]), fixtureRun(GOOD, ["--jobs", "2", "--jobs", "3"]),
        fixtureRun(["./fx-pass-a.mjs", "./fx-pass-a.mjs"], []), fixtureRun(["./fx-pass-a.mjs", "./fx-nope.mjs"], []), fixtureRun(["./fx-pass-a.mjs"], ["--shard", "2/3"]),
      ]);
      t.ok("不正な引数（0 本・k>N・不明・重複）は終了コード 2 で、suite を 1 本も走らせない", rs.slice(0, 4).every((r) => r.code === 2 && !r.stdout.includes("── fx-")), rs.slice(0, 4).map((r) => r.code).join());
      t.ok("登録の重複・ファイルが無いは終了コード 2 で、何も走らせない", rs[4].code === 2 && rs[5].code === 2 && !rs[4].stdout.includes("── fx-") && !rs[5].stdout.includes("── fx-") && rs[4].stderr.includes("2 回登録") && rs[5].stderr.includes("読めない"), `${rs[4].code} ${rs[5].code}`);
      t.ok("shard に割り当てる suite が無ければ終了コード 2（空の shard で成功にしない）", rs[6].code === 2 && !rs[6].stdout.includes("── fx-"), String(rs[6].code));
    }
  } finally {
    for (const pid of stray) stopOwn(pid, "SIGKILL");
    try { bystander.kill(); } catch { /* もう居ない */ }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
