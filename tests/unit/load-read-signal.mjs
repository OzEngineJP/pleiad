// 会話を開いたときのサーバーの [loadSession] の行に、会話の id・バックエンド・読み方・渡した件数が載る（遅い読みを、どの会話のどの読み方か分かるようにする）。
// 偽のバックエンドを記録の層に重ね、Codex の末尾読み・全部読み、Devin・Grok のメモリの写しと CLI を起こした読みで、行に読み方が出ることを確かめる。
// 本体は tests/lib/load-read-signal-worker.mjs（データ置き場を作業用に向けるため、別のプロセスで走らせる）。
// サーバー側の組み込み（createLoadTiming に会話の id を渡す・件数を載せる）は tests/unit/session-stream.mjs
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

export const name = 'load-read-signal';
export const title = '[loadSession] の行に会話の id・バックエンド・読み方（tail / full / cache / cli）・件数が載り、中身は出ない';

const CHECKS = [
  ['codex', 'Codex: 末尾読みは read=tail、起点が合わず全部に戻ると full、readTail の無い相手も full、ネイティブが無い会話は saved。id・backend・件数が載り、本文・パスは出ない'],
  ['devin', 'Devin: ターン後のメモリの写しは read=cache、写しが無いと CLI を起こして read=cli（段 read.cli の時間つき）、読んだ後は cache に戻る'],
  ['grok', 'Grok: Devin と同じく cache / cli が行に出る'],
];

export default async function (t) {
  const worker = fileURLToPath(new URL('../lib/load-read-signal-worker.mjs', import.meta.url));
  const run = await promisify(execFile)(process.execPath, [worker], { timeout: 60_000 })
    .catch(error => ({ stdout: error.stdout ?? '', stderr: `${error.stderr ?? ''}\n${error.message}` }));
  for (const [key, label] of CHECKS) t.ok(label, run.stdout.includes(`${key} contracts passed`), `${run.stdout}\n${run.stderr ?? ''}`.slice(-3000));
}
