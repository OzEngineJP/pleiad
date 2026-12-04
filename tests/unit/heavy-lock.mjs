// 重い処理の鍵（scripts/heavy-lock.mjs・tests/lib/heavy-lock-gate.mjs・tests/run.mjs への組み込み）の契約:
//   - 置き場: PLEIAD_LOCK_DIR が優先。無ければ `git rev-parse --git-common-dir` から求めた主の作業場所の temporary/locks（どの worktree・どのフォルダーから呼んでも 1 つ）
//   - 古い道具との共存: 昔の temporary/locks/with-lock.mjs の写し（tests/lib/heavy-lock-fixtures/legacy-with-lock.mjs）と新しい道具が、
//     同じフォルダー名・owner.json・history.log で、互いの枠・独占・待ちを見る（共有の枠の取り合い・独占が待つ間は共有が始まらない・持ち主が居なくなった鍵は捨てる）
//   - 二重に取らない: 鍵の道具から起こされた子には PLEIAD_HEAVY_LOCK_HELD=1 が渡り、tests/run.mjs は取らない。昔の道具に巻かれた場合は、祖先が枠を持つことで気づく
//   - 小さな流し方は取らない（1〜数本の絞り込み・--list・--help）。全部は取って、空くまで待つ。--no-lock・CI は取らない
// 実際の tests/run.mjs と同じ作りの試験用の入口（tests/lib/runner-fixture-entry.mjs。RUNNER_FIXTURE_LOCK=1 で鍵を実物と同じに扱う）を、一時の置き場で走らせる。全部の試験は走らせない。
import { execFile, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { acquireHeavyLock, createHeavyLock, heldByAncestor, resolveLockDir, slotsFromEnv, waitingPids, PERF_RE, HELD_ENV } from "../../scripts/heavy-lock.mjs";
import { lockForRun, ownerLabel } from "../lib/heavy-lock-gate.mjs";
import { isCi, defaultJobs, lockPlan, parseArgs, LOCK_WEIGHT_MS, LOCAL_JOBS, DEFAULT_JOBS } from "../lib/runner-plan.mjs";

export const name = "heavy-lock";
export const title = "重い処理の鍵: 置き場・古い道具との共存・二重に取らない・小さな流し方と CI は取らない（tests/run.mjs への組み込み）";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const NEW = path.join(ROOT, "scripts", "heavy-lock.mjs");
const FIX = path.join(ROOT, "tests", "lib", "heavy-lock-fixtures");
const OLD = path.join(FIX, "legacy-with-lock.mjs");
const HOLD = path.join(FIX, "hold.mjs");
const INSPECT = path.join(FIX, "inspect-env.mjs");
const ENTRY = path.join(ROOT, "tests", "lib", "runner-fixture-entry.mjs");
const FX = ["./fx-pass-a.mjs", "./fx-pass-b.mjs"];

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 15_000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(50); } return null; };
const readJsonIf = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
const aliveOf = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
const exists = (...p) => fs.existsSync(path.join(...p));
const owner = (dir, folder) => readJsonIf(path.join(dir, folder, "owner.json"));

/** 子プロセスの環境。CI は外す（この試験が CI の中で走っても、手元の動きを見られるように）。undefined の値は消す */
function envOf(extra = {}) {
  const e = { ...process.env };
  delete e.CI;
  delete e.AGENT_HOST_DATA;
  delete e.PLEIAD_DATA;
  for (const [k, v] of Object.entries(extra)) { if (v === undefined) delete e[k]; else e[k] = v; }
  return e;
}
/** 裏で走らせる。出力を溜める */
function start(args, env = {}) {
  const child = spawn(process.execPath, args, { cwd: ROOT, env: envOf(env), stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  const h = { child, out: "", err: "", code: undefined, done: null };
  child.stdout.on("data", (d) => { h.out += d; });
  child.stderr.on("data", (d) => { h.err += d; });
  h.done = new Promise((resolve) => child.on("exit", (code) => { h.code = code; resolve(code); }));
  return h;
}
/** 終わるまで走らせる */
function run(args, env = {}, timeout = 60_000) {
  return new Promise((resolve) => {
    execFile(process.execPath, args, { cwd: ROOT, env: envOf(env), encoding: "utf8", timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === "number" ? err.code : 99) : 0, stdout, stderr });
    });
  });
}
const holdCommand = (marker, ...extra) => `"${process.execPath}" "${HOLD}" "${marker}"${extra.length ? ` ${extra.join(" ")}` : ""}`;
const stopHold = (marker) => fs.writeFileSync(`${marker}.stop`, "");
const historyKinds = (dir) => {
  let text = "";
  try { text = fs.readFileSync(path.join(dir, "history.log"), "utf8"); } catch { /* まだ無い */ }
  return text.split("\n").filter(Boolean).map((l) => l.replace(/^\S+ heavy pid=\d+ /, "").replace(/ cwd=.*$/, "").replace(/ cmd=.*$/, ""));
};
const HISTORY_LINE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z heavy pid=\d+ \S/;
const OWNER_KEYS = "pid,command,cwd,startedAt,exclusive,slot";
const WANTED_KEYS = "pid,command,cwd,startedAt,exclusive";

export default async function (t) {
  // 通ったときは詳細を出さない（入れ子の実行の出力が、通った行に付いて長くなるため）
  const ck = (label, cond, detail) => t.ok(label, !!cond, cond ? undefined : detail);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pleiad-heavy-lock-"));
  const markerDir = path.join(tmp, "markers");   // 目印は鍵の置き場の外（置き場の中身の比べに混ざらない）
  fs.mkdirSync(markerDir);
  let seq = 0;
  const fresh = () => { const d = path.join(tmp, `lock${++seq}`); fs.mkdirSync(d); return d; };
  const bystanders = [];
  const markers = [];
  const handles = [];
  const locks = [];
  const bystander = () => { const c = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", windowsHide: true }); bystanders.push(c); return c; };
  const marker = (_dir, n) => { const m = path.join(markerDir, `m${markers.length}-${n}`); markers.push(m); return m; };
  const track = (h) => { handles.push(h); return h; };
  const lockOf = (o) => { const l = createHeavyLock({ cwd: ROOT, ...o }); locks.push(l); return l; };
  const acquire = async (o) => { const g = await acquireHeavyLock({ cwd: ROOT, signals: false, autoRelease: false, note: () => {}, ...o }); locks.push(g.lock); return g; };
  /** 持ち主が居る枠を、道具を通さずに作る（古い道具が書く形そのまま） */
  const plant = (dir, folder, o) => {
    fs.mkdirSync(path.join(dir, folder), { recursive: true });
    fs.writeFileSync(path.join(dir, folder, "owner.json"), JSON.stringify({ command: "planted", cwd: ROOT, startedAt: new Date().toISOString(), exclusive: false, ...o }));
  };

  try {
    // ---- 置き場 -----------------------------------------------------------------------------------------------------
    {
      const git = (cwd) => {
        const r = execFileSyncText("git", ["rev-parse", "--git-common-dir"], cwd);
        return r;
      };
      const common = git(ROOT);
      const expected = path.join(path.dirname(path.resolve(ROOT, common)), "temporary", "locks");
      ck("置き場: PLEIAD_LOCK_DIR があればそれ（相対でも絶対にする）", resolveLockDir({ env: { PLEIAD_LOCK_DIR: path.join(tmp, "x") } }) === path.join(tmp, "x") && path.isAbsolute(resolveLockDir({ env: { PLEIAD_LOCK_DIR: "rel-dir" } })));
      ck("置き場: 主の .git の親の temporary/locks（絶対パスで返る worktree の場合）", resolveLockDir({ env: {}, exec: () => path.join(tmp, "main", ".git") }) === path.join(tmp, "main", "temporary", "locks"));
      ck("置き場: 相対パスで返る場合（主の作業場所の中。../.git・.git）も、呼んだ場所から解く", resolveLockDir({ env: {}, cwd: path.join(tmp, "main", "scripts"), exec: () => "../.git" }) === path.join(tmp, "main", "temporary", "locks")
        && resolveLockDir({ env: {}, cwd: path.join(tmp, "main"), exec: () => ".git" }) === path.join(tmp, "main", "temporary", "locks"));
      ck("置き場: git が使えないときだけ、道具のある作業ツリーの temporary/locks", resolveLockDir({ env: {}, exec: () => null }) === path.join(ROOT, "temporary", "locks"));
      ck("置き場: この作業ツリー（worktree でも）から、git の共通の .git を元にした 1 つの置き場になる", resolveLockDir({ env: {} }) === expected, `${resolveLockDir({ env: {} })} / ${expected}`);
      ck("置き場: 呼ぶフォルダー（cwd）が変わっても同じ（tests/ からでも）", resolveLockDir({ env: {}, cwd: path.join(ROOT, "tests") }) === expected);
      ck("枠の数: PLEIAD_LOCK_SLOTS（1 以上の整数）か既定の 3", slotsFromEnv({}) === 3 && slotsFromEnv({ PLEIAD_LOCK_SLOTS: "5" }) === 5 && slotsFromEnv({ PLEIAD_LOCK_SLOTS: "0" }) === 3 && slotsFromEnv({ PLEIAD_LOCK_SLOTS: "x" }) === 3 && slotsFromEnv({ PLEIAD_LOCK_SLOTS: "1.5" }) === 3);
    }

    // ---- 取るか取らないかの判定・並列数 -------------------------------------------------------------------------------
    {
      const a = (argv, env = {}) => parseArgs(argv, env);
      ck("CI の判定: CI が空・0・false・無いときは CI でない。true・1 などは CI", !isCi({}) && !isCi({ CI: "" }) && !isCi({ CI: "0" }) && !isCi({ CI: "false" }) && !isCi({ CI: "FALSE" }) && isCi({ CI: "true" }) && isCi({ CI: "1" }) && isCi({ CI: "yes" }));
      ck("並列数の既定: 手元は 4（CPU が少なければそれ）・CI は今のまま（CPU の数、最大 12）。--jobs の明示が優先", LOCAL_JOBS === 4 && defaultJobs({}) === Math.min(4, DEFAULT_JOBS) && defaultJobs({ CI: "true" }) === DEFAULT_JOBS && a(["-j", "9"], {}).jobs === 9 && a([], { CI: "true" }).jobs === DEFAULT_JOBS);
      const plan = (argv, o = {}) => lockPlan({ args: a(argv, {}), filtered: false, sumMs: 0, env: {}, ...o });
      ck("取る: 全部（絞り込みなし）・--shard・重みの合計が一定以上", plan([]).lock && plan([]).why === "full" && plan(["--shard", "1/3"], { filtered: true }).why === "shard"
        && plan(["a"], { filtered: true, sumMs: LOCK_WEIGHT_MS }).why === "weight" && plan(["a"], { filtered: true, sumMs: LOCK_WEIGHT_MS + 1 }).lock);
      ck("取らない: 小さな流し方（1〜数本・重みが一定未満）", !plan(["a"], { filtered: true, sumMs: 0 }).lock && plan(["a", "b"], { filtered: true, sumMs: LOCK_WEIGHT_MS - 1 }).why === "small");
      ck("取らない: --no-lock・CI・鍵を持つ道具から起こされた（全部でも）", plan(["--no-lock"]).why === "no-lock" && plan([], { env: { CI: "true" } }).why === "ci" && plan([], { held: "1" }).why === "held" && !plan([], { held: "1" }).lock
        && plan([], { held: "0" }).lock && plan(["--shard", "1/2"], { env: { CI: "true" } }).why === "ci" && plan(["--shard", "1/2", "--no-lock"], { held: "" }).why === "no-lock");
      ck("--no-lock は 2 回指定できず、値を取らない", (() => { try { a(["--no-lock", "--no-lock"]); return false; } catch (e) { return e.constructor.name === "ArgError"; } })() && (() => { try { a(["--no-lock=1"]); return false; } catch (e) { return e.constructor.name === "ArgError"; } })());
      const label = ownerLabel({ argv: ["--shard", "1/3", "compare-react-perf", "cpuprofile", "migration-perf", "compare:web"], root: path.join(tmp, "wt-name") });
      ck("持ち主の名前: node tests/run.mjs と作業場所の名前を含み、性能の計測の語（独占に見える語）は崩す", label.startsWith("node tests/run.mjs ") && label.endsWith("(wt-name)") && !PERF_RE.test(label), label);
    }

    // ---- 昔の道具と新しい道具: 同じ形で枠を取り、history.log に書く ------------------------------------------------------
    {
      const shapes = {};
      for (const [who, tool] of [["古い", OLD], ["新しい", NEW]]) {
        const dir = fresh();
        const m = marker(dir, "shared");
        const h = track(start([tool, "--", holdCommand(m)], { PLEIAD_LOCK_DIR: dir }));
        const info = await waitFor(() => readJsonIf(m));
        const during = fs.readdirSync(dir).sort();
        const o = owner(dir, "heavy.lock");
        stopHold(m);
        const code = await h.done;
        shapes[who] = { during, keys: Object.keys(o ?? {}).join(), slot: o?.slot, exclusive: o?.exclusive, command: o?.command === holdCommand(m), pidIsTool: o?.pid === h.child.pid, held: info?.held, after: fs.readdirSync(dir).sort(), kinds: historyKinds(dir), code };
        const lines = fs.existsSync(path.join(dir, "history.log")) ? fs.readFileSync(path.join(dir, "history.log"), "utf8").split("\n").filter(Boolean) : [];
        shapes[who].lineFormat = lines.length === 2 && lines.every((l) => HISTORY_LINE.test(l));
      }
      const o = shapes["古い"], n = shapes["新しい"];
      ck("共有 1 本: 古い道具と新しい道具が、同じフォルダー（heavy.lock・heavy.waiting・history.log）・同じ owner.json の項目（pid・command・cwd・startedAt・exclusive・slot）・slot 1・exclusive false を作る",
        same(o.during, ["heavy.lock", "heavy.waiting", "history.log"]) && same(n.during, o.during) && o.keys === OWNER_KEYS && n.keys === OWNER_KEYS && n.slot === 1 && n.exclusive === false && n.command && n.pidIsTool, JSON.stringify({ o, n }));
      ck("共有 1 本: 終わると枠のフォルダーが消え、history.log は同じ決まり（`<時刻> heavy pid=<pid> acquired shared slots=1 cwd=… cmd=…` → `released slots=1`）", same(n.after, o.after) && !n.after.includes("heavy.lock") && same(o.kinds, ["acquired shared slots=1", "released slots=1"]) && same(n.kinds, o.kinds) && o.lineFormat && n.lineFormat && o.code === 0 && n.code === 0);
      ck("鍵の道具から起こされた子には PLEIAD_HEAVY_LOCK_HELD=1 が渡る（新しい道具）。古い道具は渡さない（祖先で見分ける。下）", n.held === "1" && o.held === null && HELD_ENV === "PLEIAD_HEAVY_LOCK_HELD");
    }

    // ---- 独占（性能の計測）も同じ形 -----------------------------------------------------------------------------------
    {
      const shapes = {};
      for (const [who, tool] of [["古い", OLD], ["新しい", NEW]]) {
        const dir = fresh();
        const m = marker(dir, "excl");
        // compare-react-perf を含むコマンドは、--exclusive を付けなくても独占になる
        const h = track(start([tool, "--", holdCommand(m, "compare-react-perf")], { PLEIAD_LOCK_DIR: dir }));
        await waitFor(() => readJsonIf(m));
        const during = fs.readdirSync(dir).sort();
        const slots = ["heavy.lock", "heavy-2.lock", "heavy-3.lock"].map((f) => owner(dir, f));
        const wanted = owner(dir, "heavy.exclusive");
        stopHold(m);
        const code = await h.done;
        shapes[who] = { during, slotKeys: slots.map((s) => Object.keys(s ?? {}).join()), slotNums: slots.map((s) => s?.slot), ex: slots.map((s) => s?.exclusive), wantedKeys: Object.keys(wanted ?? {}).join(), after: fs.readdirSync(dir).sort(), kinds: historyKinds(dir), code, last: /^\d+$/.test(fs.existsSync(path.join(dir, "heavy.last-exclusive")) ? fs.readFileSync(path.join(dir, "heavy.last-exclusive"), "utf8") : "") };
      }
      const o = shapes["古い"], n = shapes["新しい"];
      ck("独占: 3 つの枠と heavy.exclusive を取り、owner.json の項目・exclusive true・slot 1,2,3 が古い道具と同じ", same(o.during, ["heavy-2.lock", "heavy-3.lock", "heavy.exclusive", "heavy.lock", "history.log"]) && same(n.during, o.during)
        && o.slotKeys.every((k) => k === OWNER_KEYS) && same(n.slotKeys, o.slotKeys) && same(n.slotNums, [1, 2, 3]) && n.ex.every((e) => e === true) && o.wantedKeys === WANTED_KEYS && n.wantedKeys === WANTED_KEYS, JSON.stringify({ o, n }));
      ck("独占: 終わると全部消えて heavy.last-exclusive が残り、history.log は同じ決まり（exclusive wanted → acquired exclusive slots=1,2,3 → released slots=1,2,3）",
        same(o.after, ["heavy.last-exclusive", "history.log"]) && same(n.after, o.after) && o.last && n.last && same(o.kinds, ["exclusive wanted", "acquired exclusive slots=1,2,3", "released slots=1,2,3"]) && same(n.kinds, o.kinds) && o.code === 0 && n.code === 0);
    }

    // ---- 古い道具と新しい道具が同時に動く ----------------------------------------------------------------------------
    {
      // 共有の枠の取り合い: 古い道具が 1 つ目を持つ → 新しい道具が 2・3 つ目 → 4 つ目は取れず、待ちの名簿に載る
      const dir = fresh();
      const m = marker(dir, "old-shared");
      const oldHolder = track(start([OLD, "--", holdCommand(m)], { PLEIAD_LOCK_DIR: dir }));
      await waitFor(() => readJsonIf(m));
      const g2 = await acquire({ dir, command: "new-2" });
      const g3 = await acquire({ dir, command: "new-3" });
      const slotsNow = [owner(dir, "heavy.lock")?.slot, owner(dir, "heavy-2.lock")?.slot, owner(dir, "heavy-3.lock")?.slot];
      const fourth = lockOf({ dir, command: "new-4" });
      const got4 = fourth.tryShared();
      fourth.markWaiting(true);
      ck("共有: 古い道具が枠 1 を持つ間、新しい道具は枠 2・3 を取る。4 つ目は取れない", g2.ok && g3.ok && same(g2.lock.heldSlots(), [2]) && same(g3.lock.heldSlots(), [3]) && same(slotsNow, [1, 2, 3]) && got4 === false);
      ck("共有: 待つ新しい道具が名簿（heavy.waiting/<pid>.json）に載り、待ちの表示に 3 つの持ち主が出る（`slotN: pid=… <コマンド>` を ` | ` でつなぐ）",
        exists(dir, "heavy.waiting", `${process.pid}.json`) && /^slot1: pid=\d+ .+ \| slot2: pid=\d+ new-2 \| slot3: pid=\d+ new-3$/.test(fourth.holders()), fourth.holders());
      fourth.markWaiting(false);
      g3.release();
      g2.release();
      ck("共有: 新しい道具が外すと自分の枠だけ消え、古い道具の枠は残る（history.log は古い道具と同じ決まりで released slots=2・3）", !exists(dir, "heavy-2.lock") && !exists(dir, "heavy-3.lock") && exists(dir, "heavy.lock")
        && historyKinds(dir).includes("released slots=2") && historyKinds(dir).includes("released slots=3") && fs.readFileSync(path.join(dir, "history.log"), "utf8").split("\n").filter(Boolean).every((l) => HISTORY_LINE.test(l)));
      // 古い道具が独占で待つ間は、新しい道具の共有は始まらない。新しい共有の持ち主が外すと、古い道具の独占が始まる
      const mine = lockOf({ dir, command: "new-holder" });
      mine.tryShared();   // 枠 2（枠 1 は古い道具の共有）
      const heldBefore = mine.heldSlots();
      stopHold(m);
      await oldHolder.done;
      const dir2 = fresh();
      const mine2 = lockOf({ dir: dir2, command: "new-holder" });
      mine2.tryShared();
      const m2 = marker(dir2, "old-excl");
      const oldExcl = track(start([OLD, "--exclusive", "--", holdCommand(m2)], { PLEIAD_LOCK_DIR: dir2 }));
      await waitFor(() => exists(dir2, "heavy.exclusive"));
      const wantedByOld = owner(dir2, "heavy.exclusive");
      const other = lockOf({ dir: dir2, command: "new-late" });
      const lateShared = other.tryShared();
      const startedEarly = !!readJsonIf(m2);
      mine2.release();
      const info2 = await waitFor(() => readJsonIf(m2));
      ck("独占: 古い道具の独占が待つ間（heavy.exclusive）は、新しい道具の共有は始まらず、新しい共有が外すと古い道具の独占が全部の枠で始まる",
        heldBefore.length === 1 && wantedByOld?.pid === oldExcl.child.pid && lateShared === false && !startedEarly && !!info2 && ["heavy.lock", "heavy-2.lock", "heavy-3.lock"].every((f) => owner(dir2, f)?.exclusive === true));
      stopHold(m2);
      await oldExcl.done;
      mine.release();

      // 新しい道具の独占が待つ間は、古い道具の共有も始まらない（古い道具の待ちの表示に、新しい道具の独占が出る）
      const dir3 = fresh();
      const m3 = marker(dir3, "old-1");
      const oldA = track(start([OLD, "--", holdCommand(m3)], { PLEIAD_LOCK_DIR: dir3 }));
      await waitFor(() => readJsonIf(m3));
      const exclusivePromise = acquire({ dir: dir3, command: "new-exclusive", exclusive: true, pollMs: 50 });
      await waitFor(() => exists(dir3, "heavy.exclusive"));
      const m4 = marker(dir3, "old-2");
      const oldB = track(start([OLD, "--", holdCommand(m4)], { PLEIAD_LOCK_DIR: dir3 }));
      const sawExclusive = await waitFor(() => oldB.err.includes(`exclusive waiting: pid=${process.pid}`), 8000);
      const lateStarted = !!readJsonIf(m4);
      stopHold(m3);
      await oldA.done;
      const ex = await exclusivePromise;
      const exSlots = [...ex.lock.heldSlots()].sort();   // 独占は先に空いた枠（2・3）から取るので、並べ替えて比べる
      const exOwners = [1, 2, 3].map((i) => owner(dir3, i === 1 ? "heavy.lock" : `heavy-${i}.lock`));
      const stillWaiting = !readJsonIf(m4);
      ex.release();
      ck("独占: 新しい道具の独占が待つ間、古い道具の共有は始まらず（待ちの表示に `exclusive waiting: pid=…`）、枠が空くと新しい道具が全部の枠を取る", !!sawExclusive && !lateStarted && ex.ok && same(exSlots, [1, 2, 3]) && exOwners.every((o) => o?.exclusive === true && o.slot > 0) && stillWaiting, `${oldB.err.slice(0, 200)}`);
      const resumed = await waitFor(() => readJsonIf(m4), 12_000);
      ck("独占: 新しい道具の独占が終わると、待っていた古い道具の共有が始まる（独占の後の待ちは共有が先）", !!resumed && exists(dir3, "heavy.last-exclusive") && !exists(dir3, "heavy.exclusive"));
      stopHold(m4);
      await oldB.done;
    }

    // ---- 持ち主が居なくなった鍵は、どちらの道具でも捨てる -------------------------------------------------------------
    {
      const dir = fresh();
      const dead = spawn(process.execPath, ["-e", "0"], { stdio: "ignore", windowsHide: true });
      await new Promise((r) => dead.on("exit", r));
      plant(dir, "heavy.lock", { pid: dead.pid, slot: 1, command: "dead-holder" });
      plant(dir, "heavy.exclusive", { pid: dead.pid, exclusive: true, command: "dead-wanted" });
      const l = lockOf({ dir, command: "after-dead" });
      ck("持ち主が居ない枠と独占の印は捨てて、共有を取る（history.log に `stale <フォルダー> from pid=… removed`）", l.tryShared() && same(l.heldSlots(), [1]) && owner(dir, "heavy.lock")?.pid === process.pid
        && !exists(dir, "heavy.exclusive") && historyKinds(dir).includes(`stale heavy.lock from pid=${dead.pid} removed`) && historyKinds(dir).includes(`stale heavy.exclusive from pid=${dead.pid} removed`));
      l.release();
      // owner.json の無い枠: 書きかけのまま落ちたものだけ（30 秒を過ぎたら）捨てる
      fs.mkdirSync(path.join(dir, "heavy.lock"));
      const l2 = lockOf({ dir, command: "young-ownerless" });
      const youngKept = l2.tryShared() && !l2.heldSlots().includes(1);
      const old = new Date(Date.now() - 60_000);
      fs.utimesSync(path.join(dir, "heavy.lock"), old, old);
      const l3 = lockOf({ dir, command: "old-ownerless" });
      ck("owner.json の無い枠は、30 秒たつまでは持ち主扱い・過ぎたら捨てる", youngKept && l3.tryShared() && same(l3.heldSlots(), [1]), JSON.stringify([l2.heldSlots(), l3.heldSlots()]));
      l2.release();
      l3.release();
      // 名簿は読むだけで消さない・生きている pid だけ
      const dirW = fresh();
      fs.mkdirSync(path.join(dirW, "heavy.waiting"));
      fs.writeFileSync(path.join(dirW, "heavy.waiting", `${process.pid}.json`), "{}");
      fs.writeFileSync(path.join(dirW, "heavy.waiting", `${dead.pid}.json`), "{}");
      fs.writeFileSync(path.join(dirW, "heavy.waiting", "junk.json"), "{}");
      ck("待ちの名簿（waitingPids）は、生きている pid だけを返し、何も消さない（性能の計測の前の「PC が静か」の判定が、待っているだけの試験を負荷に数えないため）",
        same([...waitingPids({ dir: dirW })], [process.pid]) && exists(dirW, "heavy.waiting", `${dead.pid}.json`) && same([...waitingPids({ dir: path.join(dirW, "none") })], []));
    }

    // ---- 待ちの表示・待ちの上限 --------------------------------------------------------------------------------------
    {
      const dir = fresh();
      const by = bystander();
      for (const [i, f] of ["heavy.lock", "heavy-2.lock", "heavy-3.lock"].entries()) plant(dir, f, { pid: by.pid, slot: i + 1, command: `holder-${i + 1}` });
      const notes = [];
      let slept = 0;
      const g = await acquire({ dir, command: "waiter", note: (m) => notes.push(m), pollMs: 1, sleep: async () => { if (++slept === 2) fs.rmSync(path.join(dir, "heavy-2.lock"), { recursive: true, force: true }); } });
      ck("待ちの表示: `[with-lock] waiting (shared): slot1: pid=… <コマンド> | slot2: … (waited N min)`（古い道具の表示に待った分数を足した形）。空いた枠 2 を取る",
        notes.length === 1 && notes[0] === `[with-lock] waiting (shared): slot1: pid=${by.pid} holder-1 | slot2: pid=${by.pid} holder-2 | slot3: pid=${by.pid} holder-3 (waited 0 min)` && g.ok && same(g.lock.heldSlots(), [2]) && slept === 2, JSON.stringify(notes));
      g.release();
      ck("待ちの名簿は、取れたら（外したら）消える", !exists(dir, "heavy.waiting", `${process.pid}.json`));
      plant(dir, "heavy-2.lock", { pid: by.pid, slot: 2, command: "holder-2" });
      const to = await acquire({ dir, command: "gives-up", waitMin: 0, pollMs: 5 });
      ck("待ちが上限（--wait-min）を超えたら、記録を残して鍵なしで走る（ok が false。history.log に `waited N min, running with slots=none: …`）", to.ok === false && to.lock.heldSlots().length === 0 && historyKinds(dir).some((k) => k.startsWith("waited 0 min, running with slots=none: gives-up")));
    }

    // ---- 祖先が枠を持っているか（古い道具に巻かれた `npm test` の中の run.mjs が、もう 1 つ枠を取りに行かない）------------------------
    {
      const dir = fresh();
      const fakePid = 2_000_000_001;
      plant(dir, "heavy.lock", { pid: process.pid, slot: 1, command: "wrapper" });
      let called = 0;
      const tableWith = (chain) => () => { called++; return new Map(chain); };
      const hit = heldByAncestor({ dir, pid: fakePid, table: tableWith([[fakePid, 2_000_000_002], [2_000_000_002, process.pid], [process.pid, 1]]) });
      const miss = heldByAncestor({ dir, pid: fakePid, table: tableWith([[fakePid, 2_000_000_002], [2_000_000_002, 2_000_000_003], [2_000_000_003, 1]]) });
      const dirNone = fresh();
      called = 0;
      const none = heldByAncestor({ dir: dirNone, pid: fakePid, table: tableWith([]) });
      const readForNone = called;
      const unreadable = heldByAncestor({ dir, pid: fakePid, table: () => null });
      const cyc = heldByAncestor({ dir, pid: fakePid, table: tableWith([[fakePid, 2_000_000_002], [2_000_000_002, fakePid]]) });
      ck("祖先の判定: 親の連なりに枠の持ち主がいれば、その持ち主を返す。いなければ null。枠が無ければプロセス表を読まない。読めない・輪になっていても止まらず null", hit?.pid === process.pid && hit.slot === 1 && miss === null && none === null && readForNone === 0 && unreadable === null && cyc === null);
      const gate = await lockForRun({ args: parseArgs([], {}), argv: [], filtered: false, root: ROOT, env: {}, inherited: { dir }, log: () => {}, ancestor: () => hit, acquire: async () => { throw new Error("取りに行ってはいけない"); } });
      ck("祖先が持っているときは、取りに行かない（plan.why ancestor）", gate.taken === false && gate.plan.why === "ancestor" && gate.owner?.pid === process.pid);
    }

    // ---- 環境変数は scrub の前に控える ------------------------------------------------------------------------------
    {
      const r = await run([INSPECT], { PLEIAD_HEAVY_LOCK_HELD: "1", PLEIAD_LOCK_DIR: "D:/somewhere/locks", PLEIAD_LOCK_SLOTS: "2" });
      const doc = (() => { try { return JSON.parse(r.stdout.trim().split("\n").pop()); } catch { return null; } })();
      ck("tests/lib/test-env.mjs: PLEIAD_HEAVY_LOCK_HELD・PLEIAD_LOCK_DIR・PLEIAD_LOCK_SLOTS は、scrub が消す前に inheritedLockEnv へ控え、process.env からは消える", r.code === 0 && doc?.inherited?.held === "1" && doc.inherited.dir === "D:/somewhere/locks" && doc.inherited.slots === "2" && doc.after.held === null && doc.after.dir === null && doc.after.slots === null, `${r.stdout} ${r.stderr}`.slice(0, 300));
    }

    // ---- tests/run.mjs と同じ入口: 二重に取らない・小さな流し方・--no-lock・CI --------------------------------------------
    const entryEnv = (dir, extra = {}) => ({ RUNNER_FIXTURE_FILES: JSON.stringify(FX), RUNNER_FIXTURE_LOCK: "1", PLEIAD_LOCK_DIR: dir, PLEIAD_LOCK_SLOTS: "1", PLEIAD_HEAVY_LOCK_HELD: undefined, ...extra });
    {
      // 枠が 1 つで、持ち主（居続ける別のプロセス）がいる。ここで取りに行くと、止まる
      const dir = fresh();
      const by = bystander();
      plant(dir, "heavy.lock", { pid: by.pid, slot: 1, command: "someone-heavy" });
      const small = await run([ENTRY, "fx-pass-a"], entryEnv(dir), 40_000);
      ck("小さな流し方（1 本の絞り込み）は鍵を取らず、枠がふさがっていても待たずに終わる", small.code === 0 && !small.stdout.includes("with-lock") && !small.stdout.includes("重い処理の鍵") && !exists(dir, "heavy.waiting") && owner(dir, "heavy.lock")?.pid === by.pid && historyKinds(dir).length === 0, `${small.code} ${small.stdout.slice(0, 300)} ${small.stderr.slice(0, 200)}`);
      const list = await run([ENTRY, "--list"], entryEnv(dir), 40_000);
      const help = await run([ENTRY, "--help"], entryEnv(dir), 40_000);
      ck("--list・--help も鍵を取らない（枠がふさがっていても終わる）", list.code === 0 && list.stdout.includes("fx-pass-a") && help.code === 0 && help.stdout.includes("--no-lock") && historyKinds(dir).length === 0);
      const noLock = await run([ENTRY, "--no-lock"], entryEnv(dir), 40_000);
      ck("--no-lock: 全部でも鍵を取らず、枠がふさがっていても終わる（取らないと表示する）", noLock.code === 0 && noLock.stdout.includes("--no-lock: 重い処理の鍵を取らない") && historyKinds(dir).length === 0, `${noLock.code} ${noLock.stdout.slice(0, 300)}`);
      const ci = await run([ENTRY], entryEnv(dir, { CI: "true" }), 40_000);
      ck("CI（環境変数 CI）: 全部でも鍵を取らず、枠がふさがっていても終わる", ci.code === 0 && !ci.stdout.includes("重い処理の鍵") && historyKinds(dir).length === 0, `${ci.code} ${ci.stdout.slice(0, 300)}`);
      const held = await run([ENTRY], entryEnv(dir, { PLEIAD_HEAVY_LOCK_HELD: "1" }), 40_000);
      ck("PLEIAD_HEAVY_LOCK_HELD=1: 全部でも鍵を取らず、枠がふさがっていても終わる", held.code === 0 && !held.stdout.includes("重い処理の鍵") && historyKinds(dir).length === 0, `${held.code} ${held.stdout.slice(0, 300)}`);
      // 試験用の入口は、RUNNER_FIXTURE_LOCK が無ければ取らない（全部の試験の中の runner-contract が、枠を持つ親の中で枠を待たない）
      const fixtureDefault = await run([ENTRY], { RUNNER_FIXTURE_FILES: JSON.stringify(FX), PLEIAD_LOCK_DIR: dir, PLEIAD_LOCK_SLOTS: "1", PLEIAD_HEAVY_LOCK_HELD: undefined }, 40_000);
      ck("試験用の入口は、RUNNER_FIXTURE_LOCK が無ければ全部でも鍵を取らない（runner-contract の入れ子の保険）", fixtureDefault.code === 0 && historyKinds(dir).length === 0, `${fixtureDefault.code} ${fixtureDefault.stdout.slice(0, 200)}`);

      // 全部は取って、空くまで待つ。持ち主が居なくなったら（古い鍵は捨てられて）取れて、走り切る
      const full = track(start([ENTRY], entryEnv(dir)));
      const noted = await waitFor(() => full.out.includes("[with-lock] waiting (shared): slot1: pid="), 20_000);
      const roster = readJsonIf(path.join(dir, "heavy.waiting", `${full.child.pid}.json`));
      await sleep(1500);
      ck("全部は鍵を取って待つ: 待ちの表示（持ち主の pid・コマンド・待った分数）が出て、名簿に載り、走らない", !!noted && full.out.includes(`pid=${by.pid} someone-heavy (waited 0 min)`) && roster?.pid === full.child.pid && /^node tests\/run\.mjs \(ply-e674|^node tests\/run\.mjs \(/.test(roster?.command ?? "") && !PERF_RE.test(roster?.command ?? "") && full.code === undefined && !full.out.includes("fx-pass-a"), `${full.out.slice(0, 400)} ${JSON.stringify(roster)}`);
      by.kill();
      const code = await Promise.race([full.done, sleep(30_000).then(() => "timeout")]);
      const kinds = historyKinds(dir);
      ck("持ち主が居なくなると鍵を取って走り切り、外す（history.log: stale → acquired shared slots=1 → released slots=1。名簿は空）",
        code === 0 && full.out.includes("重い処理の鍵を取った: 共有 slot 1") && full.out.includes("fx-pass-a") && kinds.some((k) => k.startsWith("stale heavy.lock from pid=")) && kinds.includes("acquired shared slots=1") && kinds.includes("released slots=1")
        && !exists(dir, "heavy.lock") && !exists(dir, "heavy.waiting", `${full.child.pid}.json`), `${code} ${full.out.slice(-400)} ${kinds.join(" / ")}`);
      const acquiredLine = fs.readFileSync(path.join(dir, "history.log"), "utf8").split("\n").find((l) => l.includes(" acquired shared "));
      ck("history.log の acquired の行は、持ち主の名前（node tests/run.mjs …）と作業場所（cwd=）が残り、独占に見える語を含まない", /cwd=.+ cmd=node tests\/run\.mjs \(/.test(acquiredLine ?? "") && !PERF_RE.test(acquiredLine ?? ""), acquiredLine);
    }
    {
      // 二重に取らない 1: 新しい道具に巻かれる（`heavy-lock.mjs -- <全部を流す入口>`）。枠は 1 つ。中でもう 1 つ取りに行けば止まる
      const dir = fresh();
      const wrapped = await run([NEW, "--wait-min", "1", "--", `"${process.execPath}" "${ENTRY}"`], entryEnv(dir), 60_000);
      const kinds = historyKinds(dir);
      ck("二重に取らない（新しい道具に巻かれた全部）: 枠が 1 つでも止まらず走り切り、枠を取るのは外側の 1 回だけ", wrapped.code === 0 && wrapped.stdout.includes("fx-pass-a") && !wrapped.stdout.includes("重い処理の鍵を取った") && !wrapped.stdout.includes("waiting")
        && same(kinds, ["acquired shared slots=1", "released slots=1"]), `${wrapped.code} ${wrapped.stdout.slice(-300)} ${wrapped.stderr.slice(0, 200)} ${kinds.join(" / ")}`);
    }
    {
      // 二重に取らない 2: 古い道具に巻かれる（環境変数を渡さない）。祖先が枠を持つことで気づく
      const dir = fresh();
      const wrapped = await run([OLD, "--wait-min", "1", "--", `"${process.execPath}" "${ENTRY}"`], entryEnv(dir), 90_000);
      const kinds = historyKinds(dir);
      ck("二重に取らない（古い道具に巻かれた全部。環境変数なし）: 祖先が枠を持つので取りに行かず、止まらずに走り切る", wrapped.code === 0 && wrapped.stdout.includes("fx-pass-a") && /重い処理の鍵: 親の pid=\d+（枠 1）がすでに持っている/.test(wrapped.stdout)
        && same(kinds, ["acquired shared slots=1", "released slots=1"]), `${wrapped.code} ${wrapped.stdout.slice(-300)} ${wrapped.stderr.slice(0, 200)} ${kinds.join(" / ")}`);
    }
  } finally {
    for (const l of locks) { try { l.release(); } catch { /* 残っても一時のフォルダー */ } }
    for (const m of markers) { try { stopHold(m); } catch { /* 置き場が無い */ } }
    await sleep(200);
    for (const h of handles) { try { h.child.kill(); } catch { /* もう居ない */ } }
    for (const b of bystanders) { try { b.kill(); } catch { /* もう居ない */ } }
    await sleep(100);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 開いたままなら残るだけ */ }
  }
}

function execFileSyncText(cmd, args, cwd) {
  // 同期で git を呼ぶだけの小さな関数（置き場の期待値を、道具とは別の経路で求める）
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", windowsHide: true });
  return String(r.stdout ?? "").trim();
}
