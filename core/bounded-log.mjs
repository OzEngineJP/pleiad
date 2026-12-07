import fs from 'node:fs';
import path from 'node:path';

/**
 * 行の記録のファイルの末尾へ block を足す。足すと maxBytes を超えるときは、古い側を捨てて（残すのは maxBytes の半分、行の境で切る）書き直す。
 * 書き込みの順は呼ぶ側が保つ（promise の列に載せる）。slow-log（slow-commands.log）と委譲の設定の履歴（routing-history.jsonl）が使う
 */
export async function appendBounded(filePath, block, maxBytes) {
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
  const stat = await fs.promises.stat(filePath).catch(() => null);
  const blockBytes = Buffer.byteLength(block, 'utf8');
  if (!stat || stat.size + blockBytes <= maxBytes) {
    await fs.promises.appendFile(filePath, block, 'utf8');
    return;
  }
  const prev = await fs.promises.readFile(filePath, 'utf8').catch(() => '');
  const combined = prev + block;
  const keepFrom = Math.max(0, combined.length - Math.floor(maxBytes / 2));
  const nl = keepFrom > 0 ? combined.indexOf('\n', keepFrom) : -1;
  const trimmed = nl >= 0 ? combined.slice(nl + 1) : combined.slice(keepFrom);
  await fs.promises.writeFile(filePath, trimmed, 'utf8');
}
