// tests/run.mjs の「何を・どの順で・どう分けて走らせるか」。副作用は無い（ファイルを読むだけ）ので、tests/unit/runner-contract.mjs が直に確かめる。
//
//   - 引数の解釈（--jobs / --shard / --timings / --weights / --list / --json と、suite 名の絞り込み）。値を取る引数の値は suite 名にならない
//   - 登録の検査（重複・読めない名前・ファイルが無い・tests/unit に有るのに登録していない）。落とすのは、走らない suite を黙って作らないため
//   - 時間の重み（tests/suite-weights.<win32|linux>.json）と、その重みでの決定的な分割（LPT）・worker に配る順
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

export class ArgError extends Error {}

export const MAX_JOBS = 32;
// 32 コアでは 16 worker が最速だったが、繰り返すと負荷で suite が揺れた。全件が安定して 3 分以内に収まる 12 を上限にする。
export const DEFAULT_JOBS = Math.min(12, Math.max(1, os.availableParallelism()));
// 手元の PC では、子が何人も同時に流しても重くなりすぎないよう、既定を 4 にする（CI は共有しない 1 台なので、今のまま CPU の数）。--jobs で明示すれば従う
export const LOCAL_JOBS = 4;
export const MAX_SHARDS = 256;
export const MAX_RETRY = 1;
// 重い処理の鍵（scripts/heavy-lock.mjs）を取る重さ。選んだ suite の重みの合計がこれ以上なら、絞り込んでいても取る（全部・--shard は常に取る）
export const LOCK_WEIGHT_MS = 300_000;

/** CI か（環境変数 CI が空・0・false 以外）。GitHub Actions は CI=true を渡す */
export function isCi(env = process.env) {
  const v = env?.CI;
  return v !== undefined && v !== null && String(v).trim() !== "" && String(v).trim() !== "0" && String(v).trim().toLowerCase() !== "false";
}

/** --jobs を付けないときの worker の数。CI は利用可能な CPU 数（最大 12）、手元は 4（CPU が少なければそれ） */
export function defaultJobs(env = process.env) {
  return isCi(env) ? DEFAULT_JOBS : Math.min(LOCAL_JOBS, DEFAULT_JOBS);
}

/**
 * 重い処理の鍵を取るか。{ lock, why }。
 * 取らない: CI（why "ci"）・--no-lock（"no-lock"）・鍵を持つ道具から起こされた（"held"。二重に取って、独占の計測と止まり合わないため）・小さな流し方（"small"）。
 * 取る: 全部（"full"）・--shard（"shard"）・選んだ suite の重みの合計が LOCK_WEIGHT_MS 以上（"weight"）。
 * filtered は、絞り込みで suite が減ったか。sumMs は、選んだ suite の重みの合計（ミリ秒）。--list・--help は、ここへ来る前に終わる。
 */
export function lockPlan({ args, filtered, sumMs = 0, env = process.env, held = false }) {
  if (isCi(env)) return { lock: false, why: "ci" };
  if (args.noLock) return { lock: false, why: "no-lock" };
  if (held && String(held) !== "0") return { lock: false, why: "held" };
  if (args.shard) return { lock: true, why: "shard" };
  if (!filtered) return { lock: true, why: "full" };
  if (sumMs >= LOCK_WEIGHT_MS) return { lock: true, why: "weight" };
  return { lock: false, why: "small" };
}

export const USAGE = `使い方: node tests/run.mjs [絞り込み…] [オプション]

  絞り込み           suite 名の部分一致（複数なら OR）。無ければ全部
  --jobs N, -j N     子プロセスの worker を N 本使う（1〜${MAX_JOBS}。既定は手元 ${LOCAL_JOBS}・CI は利用可能な CPU 数（最大 12）。1 は同じプロセスで順に）
  --shard k/N        N 分割したうちの k 番目だけ走らせる（時間の重みで決定的に分ける。k は 1〜N）
  --timings <path>   suite ごとの時間・判定数・skip・worker を JSON で書く
  --weights <path>   時間の重みの JSON（既定 tests/suite-weights.<win32|linux>.json。OS で選ぶ）
  --retry-failed n   落ちた suite だけを n 回（0 か 1。既定 0 = 流し直さない）新しい worker で流し直す。通ったら緑として扱い、流し直したことを必ず出す（CI 用）
  --list [--json]    走らせずに、選ばれた suite と重みを出す
  --no-lock          重い処理の鍵を取らない（逃げ道。手元で全部・--shard・重みの合計が ${LOCK_WEIGHT_MS / 1000} 秒以上を流すときは、既定で鍵を取って、空くまで待つ。CI・--list・--help・小さな流し方では取らない）
  --help, -h         これ

環境変数:
  PLEIAD_HEAVY_LOCK_HELD  あれば鍵を取らない。scripts/heavy-lock.mjs（と、これを呼ぶ道具）が起こした子には、自動で 1 が渡る（二重に取らない）
  PLEIAD_LOCK_DIR       鍵の置き場の上書き（既定は主の作業場所の temporary/locks。worktree をまたいで 1 つ）
  PLEIAD_LOCK_SLOTS     共有の枠の数（既定 3）
  PLEIAD_TEST_SUITE_TIMEOUT_MS  suite ごとの上限を固定の値（ミリ秒）にする。0 で上限なし（既定は重みの 5 倍と 180 秒の大きい方。--jobs 2 以上）
  PLEIAD_TEST_PROGRESS_MS       長い suite の「実行中: <名前>」の間隔（ミリ秒。既定 120000）
  PLEIAD_TEST_GLOBALS           suite の後に global（globalThis・試験用の document・process.env）を suite の前の状態へ戻す動き。ライブラリが 1 回だけ足す項目（tests/lib/global-restore.mjs の KEEP_GLOBALS・KEEP_ENV）は戻さない。
                                on（既定。戻して、値のある変化だけ suite の出力に 1 行知らせる）・diff（知らせない分も含め、全部の変化を suite ごとに出す）・off（戻さない。原因の切り分け用）。
                                手元のシェルが継いでいる環境変数は、足されても漏れに見えない（CI や素の端末で初めて出る）`;

const intIn = (name, text, min, max) => {
  if (!/^\d+$/.test(text)) throw new ArgError(`${name} は整数: ${JSON.stringify(text)}`);
  const n = Number(text);
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new ArgError(`${name} は ${min}〜${max}: ${text}`);
  return n;
};

/** argv（node tests/run.mjs の後ろ）を解釈する。おかしければ ArgError */
export function parseArgs(argv, env = process.env) {
  const o = { names: [], jobs: defaultJobs(env), shard: null, timings: null, weights: null, retryFailed: 0, list: false, json: false, noLock: false, help: false };
  const seen = new Set();
  const once = (key) => {
    if (seen.has(key)) throw new ArgError(`${key} が 2 回指定されている`);
    seen.add(key);
  };
  for (let i = 0; i < argv.length; i++) {
    const a = String(argv[i]);
    if (a === "--") { o.names.push(...argv.slice(i + 1).map(String)); break; }
    if (!a.startsWith("-") || a === "-") { o.names.push(a); continue; }

    let key = a;
    let val = null;
    const eq = a.indexOf("=");
    if (a.startsWith("--") && eq > 0) { key = a.slice(0, eq); val = a.slice(eq + 1); }
    else if (/^-j\d+$/.test(a)) { key = "-j"; val = a.slice(2); }
    const need = () => {
      if (val !== null) return val;
      const next = argv[i + 1];
      if (next === undefined || String(next).startsWith("--")) throw new ArgError(`${key} に値が無い`);
      i++;
      return String(next);
    };
    const flag = () => { if (val !== null) throw new ArgError(`${key} は値を取らない`); };

    switch (key) {
      case "--jobs": case "-j": {
        once("--jobs");
        o.jobs = intIn("--jobs", need(), 1, MAX_JOBS);
        break;
      }
      case "--shard": {
        once("--shard");
        const text = need();
        const m = /^(\d+)\/(\d+)$/.exec(text);
        if (!m) throw new ArgError(`--shard は k/N の形（例 2/3）: ${JSON.stringify(text)}`);
        const total = intIn("--shard の N", m[2], 1, MAX_SHARDS);
        const index = intIn("--shard の k", m[1], 1, total);
        o.shard = { index, total };
        break;
      }
      case "--timings": { once(key); const p = need(); if (!p) throw new ArgError("--timings のパスが空"); o.timings = p; break; }
      case "--retry-failed": { once(key); o.retryFailed = intIn("--retry-failed", need(), 0, MAX_RETRY); break; }
      case "--weights": { once(key); const p = need(); if (!p) throw new ArgError("--weights のパスが空"); o.weights = p; break; }
      case "--list": flag(); once(key); o.list = true; break;
      case "--json": flag(); once(key); o.json = true; break;
      case "--no-lock": flag(); once(key); o.noLock = true; break;
      case "--help": case "-h": flag(); o.help = true; break;
      default: throw new ArgError(`知らないオプション: ${a}`);
    }
  }
  if (o.json && !o.list) throw new ArgError("--json は --list と一緒に使う");
  return o;
}

/** テストファイルの `export const name = "…"` を、読み込まずに取る（読み込むと副作用が走るので、割り当ての前には読み込まない） */
export function extractSuiteName(source) {
  const m = /^export\s+const\s+name\s*=\s*(["'`])([^"'`\\\r\n$]+)\1\s*;?/m.exec(String(source));
  return m ? m[2] : null;
}

/** 失敗の表示に使う題（読めなければ null。名前で代える） */
export function extractSuiteTitle(source) {
  const m = /^export\s+const\s+title\s*=\s*(["'`])(.*)\1\s*;?\s*$/m.exec(String(source));
  return m ? m[2] : null;
}

/**
 * 登録した suite のファイル（baseDir からの相対 "./unit/x.mjs"）を検査して、{ entries, problems } を返す。
 * entries は登録の順。problems が空でなければ走らせない。
 * unitDir を渡すと、その直下の *.mjs が全部登録されているかも見る（登録漏れ。走らない suite を作らない）。
 */
export function loadRegistry({ baseDir, files, unitDir = null }) {
  const problems = [];
  const entries = [];
  const byFile = new Map();
  const byName = new Map();
  if (!Array.isArray(files) || !files.length) problems.push("登録した suite が 1 本も無い");
  for (const [order, raw] of (Array.isArray(files) ? files : []).entries()) {
    const file = String(raw);
    if (!/^\.\/[\w./-]+\.mjs$/.test(file) || file.split("/").includes("..")) {
      problems.push(`登録の形が不正: ${JSON.stringify(file)}（"./unit/x.mjs" の形）`);
      continue;
    }
    const abs = path.resolve(baseDir, file);
    const key = abs.toLowerCase();
    if (byFile.has(key)) { problems.push(`同じファイルを 2 回登録している: ${file}`); continue; }
    byFile.set(key, file);
    let source;
    try { source = fs.readFileSync(abs, "utf8"); } catch { problems.push(`登録したファイルが読めない: ${file}`); continue; }
    const name = extractSuiteName(source);
    if (!name) { problems.push(`${file}: \`export const name = "…"\` が読めない`); continue; }
    if (name.startsWith("-")) { problems.push(`${file}: 名前が - で始まる（絞り込みに使えない）: ${name}`); continue; }
    if (byName.has(name)) { problems.push(`名前が重複: ${name}（${byName.get(name).file} と ${file}）`); continue; }
    const entry = { file, abs, name, title: extractSuiteTitle(source), order };
    byName.set(name, entry);
    entries.push(entry);
  }
  if (unitDir) {
    let onDisk = [];
    try { onDisk = fs.readdirSync(unitDir).filter((f) => f.endsWith(".mjs")); } catch (e) { problems.push(`${unitDir} が読めない: ${e.message}`); }
    for (const f of onDisk.sort()) {
      if (!byFile.has(path.resolve(unitDir, f).toLowerCase())) problems.push(`登録漏れ: ${path.relative(baseDir, path.resolve(unitDir, f)).replaceAll("\\", "/")} が tests/run.mjs の一覧に無い`);
    }
  }
  return { entries, problems };
}

/** 時間の重みの JSON を読む。{ schema: 1, defaultMs, suites: { <name>: <ms> } }。読めなければ ArgError（黙って均等に戻さない） */
export function loadWeights(file) {
  let doc;
  try { doc = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { throw new ArgError(`時間の重み ${file} が読めない: ${e.message}`); }
  if (!doc || typeof doc !== "object" || doc.schema !== 1) throw new ArgError(`時間の重み ${file}: schema が 1 でない`);
  const defaultMs = Number(doc.defaultMs);
  if (!Number.isFinite(defaultMs) || defaultMs <= 0) throw new ArgError(`時間の重み ${file}: defaultMs が正の数でない`);
  if (!doc.suites || typeof doc.suites !== "object" || Array.isArray(doc.suites)) throw new ArgError(`時間の重み ${file}: suites が無い`);
  const map = new Map();
  for (const [name, ms] of Object.entries(doc.suites)) {
    if (!Number.isFinite(ms) || ms <= 0) throw new ArgError(`時間の重み ${file}: ${name} が正の数でない`);
    map.set(name, ms);
  }
  return { map, defaultMs, file };
}

/** 重みの無い suite（新しく足したもの）は defaultMs で数える。落とさず、必ずどこかに入る */
export const weightOf = (weights, name) => weights.map.get(name) ?? weights.defaultMs;
export const isWeighted = (weights, name) => weights.map.has(name);

/**
 * suite ごとの時間の上限（worker の中で終わらない suite を、親が木ごと止めて失敗に数えるための値。tests/lib/runner.mjs）。
 * 重みの SUITE_LIMIT_FACTOR 倍と SUITE_LIMIT_FLOOR_MS の大きい方。
 *   - 重みは 16 並列で測った実測なので、2 並列の CI の Windows でも、重みの数倍あれば通常の揺れ（Windows Defender の初回読み・共有ランナーの負荷）に収まる。
 *     手元の Windows の --jobs 2 全件では、かかった時間の最大は重みの約 5 倍（重みが数十 ms の suite）で、重みが 1 秒以上のものは 2.8 倍までだった
 *   - 下限は、重みが小さい suite や、重みの無い新しい suite（defaultMs）が、起動の遅い回で落ちないための余裕
 * PLEIAD_TEST_SUITE_TIMEOUT_MS を渡すと、全 suite にその値（ミリ秒）を使う。0 は上限なし。
 */
export const SUITE_LIMIT_FACTOR = 5;
export const SUITE_LIMIT_FLOOR_MS = 180_000;
export const SUITE_LIMIT_ENV = "PLEIAD_TEST_SUITE_TIMEOUT_MS";
/** 長く走っている suite を知らせる間隔（ミリ秒）の既定と、上書きの環境変数 */
export const PROGRESS_MS = 120_000;
export const PROGRESS_ENV = "PLEIAD_TEST_PROGRESS_MS";

const envMs = (env, name) => {
  const raw = env[name];
  if (raw === undefined || raw === "") return null;
  if (!/^\d+$/.test(String(raw).trim())) throw new ArgError(`${name} は 0 以上の整数（ミリ秒）: ${JSON.stringify(raw)}`);
  return Number(String(raw).trim());
};

/** 環境変数から { fixedMs: 固定の上限（null なら重みから決める。0 は上限なし）, progressMs } を読む。おかしければ ArgError */
export function readTimeoutEnv(env = process.env) {
  const progress = envMs(env, PROGRESS_ENV);
  if (progress === 0) throw new ArgError(`${PROGRESS_ENV} は 1 以上`);
  return { fixedMs: envMs(env, SUITE_LIMIT_ENV), progressMs: progress ?? PROGRESS_MS };
}

/** suite 1 本の上限（ミリ秒）。null は上限なし */
export function suiteLimitMs(weights, name, fixedMs = null) {
  if (fixedMs !== null) return fixedMs === 0 ? null : fixedMs;
  return Math.max(SUITE_LIMIT_FLOOR_MS, SUITE_LIMIT_FACTOR * weightOf(weights, name));
}

/** 重い順（同じ重みは名前順）。分割と worker への配り方が同じ並びを使う。ロケールに依らない比較 */
export function heaviestFirst(entries, weights) {
  return [...entries].sort((a, b) => weightOf(weights, b.name) - weightOf(weights, a.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * entries を total 個に分ける（LPT: 重い順に、今いちばん軽い箱へ）。決定的（同じ entries・重みなら、どこで呼んでも同じ）。
 * 各箱は登録の順に戻して返す。全員がちょうど 1 つの箱に入る。
 */
export function assignShards(entries, weights, total) {
  const bins = Array.from({ length: total }, () => ({ sum: 0, items: [] }));
  for (const e of heaviestFirst(entries, weights)) {
    let best = bins[0];
    for (const b of bins) if (b.sum < best.sum) best = b;
    best.items.push(e);
    best.sum += weightOf(weights, e.name);
  }
  return bins.map((b) => ({ sumMs: b.sum, entries: b.items.sort((x, y) => x.order - y.order) }));
}

/** 計画の指紋。shard を走らせる各ジョブが同じ分け方を見ているかを、timings の JSON で突き合わせる */
export function planHash(entries, weights, total) {
  const h = crypto.createHash("sha1");
  h.update(`${total}\n`);
  for (const e of [...entries].sort((a, b) => a.order - b.order)) h.update(`${e.name}:${weightOf(weights, e.name)}\n`);
  return h.digest("hex").slice(0, 12);
}
