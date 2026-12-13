// LLM もサーバも要らないテスト。CI で常時回す。
//
//   npm test                          全部（worker は手元 4 本・CI は利用可能な CPU 数で最大 12 本。手元では重い処理の鍵を取って、空くまで待つ）
//   npm test -- markdown              名前で絞る（部分一致。小さな流し方は鍵を取らない）
//   npm test -- --no-lock             鍵を取らない（逃げ道。--list・--help・CI でも取らない。PLEIAD_HEAVY_LOCK_HELD があるときも取らない）
//   npm test -- --jobs 1              同じプロセスでファイル名順に 1 本ずつ
//   npm test -- --jobs 2              子プロセスの worker 2 本で並列に（重い suite から配る）
//   npm test -- --shard 2/3           3 分割の 2 番目だけ（時間の重み tests/suite-weights.<win32|linux>.json で決定的に分ける。CI のジョブ分けに）
//   npm test -- --timings out.json    suite ごとの時間・判定数・skip・worker を JSON で書く
//   npm test -- --list [--json]       走らせずに、選ばれた suite と重みを出す
//
// 落ちたテストは末尾にまとめて出る。終了コードで成否を返す（0 通過 / 1 失敗 / 2 引数か登録が不正）。
// 実行の仕組み（引数の解釈・登録の検査・分割・worker）は tests/lib/runner*.mjs。tests/unit 直下の *.mjs をファイル名順に検出する。
//
// 画面とサーバーの言語は日本語に固定する（テストは日本語の文言に依存している。CI の OS の言語で変わらないように）。
// 英語のケースは i18n のテストが明示的に切り替えて見る。起動するサーバーにも環境変数で引き継がれる。
process.env.PLEIAD_LOCALE ||= "ja";
// データ置き場を一時ディレクトリへ向け、本物（~/.agent-host）を開こうとしたら例外にする。実行元の制御用の環境変数も外す。**どの import よりも前**（最初の import）。理由は tests/lib/test-env.mjs
import * as testEnv from "./lib/test-env.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { main } from "./lib/runner.mjs";
import { installRestartFromEnv } from "./lib/restart.mjs";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";

const TESTS = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(TESTS, "..");

// PLEIAD_TEST_RESTART があれば、「途中でサーバーを止めて起こし直す」モードを、suite を読み込む前にこのプロセスへ入れる
// （--jobs 1 のとき。--jobs N は run-worker.mjs が worker ごとに入れる）。無ければ何もしない
installRestartFromEnv();
const code = await main({
  baseDir: TESTS,
  unitDir: path.join(TESTS, "unit"),
  argv: process.argv.slice(2),
  root: ROOT,
  // 時間の重みは OS ごと（CI の実測の中央値）。Windows 以外（macOS の手元も）は linux の表を使う
  weightsFile: path.join(TESTS, `suite-weights.${process.platform === "win32" ? "win32" : "linux"}.json`),
  testEnv,
  // suite を読み込む前に生成物を用意する（--list・--help では runner が実行前に返るので、ここは呼ばれない）
  beforeRun() {
    if (!existsSync(path.join(ROOT, "web/generated/react.mjs"))) {
      execFileSync(process.execPath, [path.join(ROOT, "node_modules/vite/bin/vite.js"), "build", "--logLevel", "warn"],
        { cwd: ROOT, stdio: "inherit", windowsHide: true });
    }
  },
});
await testEnv.cleanupTestData();
// パイプへの書き込みは非同期。--list --json などの末尾を切らないよう、先に書いた分の完了を待つ。
await Promise.all([process.stdout, process.stderr].map((stream) =>
  new Promise((resolve) => stream.write("", resolve))));
process.exit(code);
