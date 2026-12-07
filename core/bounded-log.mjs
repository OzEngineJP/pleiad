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
  const prev = await fs.promises.readFile(filePath).catch(() => Buffer.alloc(0));
  const combined = Buffer.concat([prev, Buffer.from(block, 'utf8')]);
  const keepFrom = Math.max(0, combined.length - Math.floor(maxBytes / 2));
  const nl = keepFrom > 0 ? combined.indexOf(0x0a, keepFrom) : -1;
  let trimmed = nl >= 0 ? combined.subarray(nl + 1) : combined.subarray(keepFrom === 0 ? 0 : combined.length);
  if (trimmed.length > maxBytes) {
    // 1 行が上限より長いときでも、行の途中から始めない。入る行だけを新しい側から残す（入らない行は落とす）
    const rows = [];
    for (let at = 0; at < trimmed.length;) {
      const end = trimmed.indexOf(0x0a, at);
      const next = end < 0 ? trimmed.length : end + 1;
      rows.push(trimmed.subarray(at, next));
      at = next;
    }
    const kept = [];
    let size = 0;
    for (const row of rows.reverse()) {
      if (row.length > maxBytes) continue;
      if (size + row.length > maxBytes) break;
      kept.unshift(row);
      size += row.length;
    }
    trimmed = Buffer.concat(kept);
  }
  await fs.promises.writeFile(filePath, trimmed);
}
