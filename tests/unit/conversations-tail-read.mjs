// 記録の層（core/conversations.mjs の wrapBackend）で、末尾だけを読むバックエンド（native.readTail。Codex）の約束。
// 末尾だけを読む作り物と、同じ作り物から readTail を外したもの（毎回全体を読む）に同じ操作を重ね、記録・返す発言・圧縮の境目が毎回同じかを比べる。
// 本体は tests/lib/conversations-tail-read-worker.mjs（データ置き場を作業用に向けるため、別のプロセスで走らせる）
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

export const name = 'conversations-tail-read';
export const title = '末尾だけを読む会話（Codex）は、ターン・途中の読み・圧縮・巻き戻し・分岐・読み込み直しの後も、全体を読んだときと同じ行になる（重複・欠落しない）';

const CHECKS = [
  ['differential', 'ターン・途中の読み・圧縮・巻き戻し・分岐・書き換わった起点・読み込み直しのたびに、記録・開いた発言・圧縮の境目が全体を読んだときと同じで、読みは末尾だけ（全体を読むのは起点が無い・合わないときだけ）'],
  ['empty turn', '何も残さないターンは、最初なら採用を戻して読めないと返し、末尾だけを読んだ後なら空と見なさない'],
  ['reused id', 'item id を使い回す版は、新しい行があれば全体を読み直す（重ねる位置を取り違えない）'],
];

export default async function (t) {
  const worker = fileURLToPath(new URL('../lib/conversations-tail-read-worker.mjs', import.meta.url));
  const run = await promisify(execFile)(process.execPath, [worker], { timeout: 60_000 })
    .catch(error => ({ stdout: error.stdout ?? '', stderr: `${error.stderr ?? ''}\n${error.message}` }));
  for (const [key, label] of CHECKS) t.ok(label, run.stdout.includes(`${key} contracts passed`), `${run.stdout}\n${run.stderr ?? ''}`.slice(-3000));
}
