// 試験用: 正本へ移る前の版が残した記憶のファイル（memory/bots/<botId>.md・memory/log.jsonl・memory_state）を作る。
import fs from 'node:fs/promises';
import path from 'node:path';
import { openData } from '../../core/data-schema.mjs';
import { memoryStateTable } from '../../core/db.mjs';
import { readOld } from '../../core/place/kinds/memory.mjs';
import { memoryPlaces } from './memory-places.mjs';

export async function migrateMarkdown(dataDir, id, markdown) {
  await writeOldMemory(dataDir, { bots: [{ id }] });
  await fs.writeFile(path.join(dataDir, 'memory', 'bots', id + '.md'), markdown);
  const writes = await readOld(dataDir, { hostId: 'a'.repeat(26) });
  const places = await memoryPlaces([id]);
  await places.of(null).write(() => writes);
  const rows = writes.filter((w) => w.kind === 'memory');
  return { places, parsed: rows.map((w) => w.data), again: rows.map((w) => places.of(null).get('memory', w.id).data) };
}

/** 前の版の markdown の 1 行（本文の後ろに、メタの JSON を HTML のコメントで付ける） */
export const oldLine = ({ id, text, at, updatedAt, by, origBy, why, sources = [], kind, weight, status, hostId, tier, workspace, use, org, expires, ref, scene, extraMeta = {} }) => {
  const meta = { ...extraMeta, id, at, up: updatedAt, by, ob: origBy, why, src: sources, k: kind, w: weight, st: status, h: hostId, tier, ws: workspace, use, org, exp: expires, ref, scn: scene };
  return `- ${text} <!-- ${JSON.stringify(meta).replace(/</g, '\\u003c').replace(/>/g, '\\u003e')} -->`;
};
const oldLayer = (botId, lines) => `<!-- pleiad-memory v1 layer=${botId} -->\n# 記憶\n\n${lines.map((line) => `${typeof line === 'string' ? line : oldLine(line)}\n`).join('')}`;

const oldBot = (bot) => ({ name: bot.id, icon: '🦉', persona: '', backend: 'fake', model: '', effort: '', mode: 'default', folders: [], sendToOthers: true, dmChannelId: '', createdAt: 1, updatedAt: 1, ...bot });

/**
 * @param {string} dataDir
 * @param {object} o
 * @param {object[]} o.bots bots.json の行（id だけでよい）
 * @param {Record<string, (object|string)[]>} [o.layers] botId → 記憶。文字列は、その行をそのまま書く
 * @param {object[]} [o.records] 変更履歴
 * @param {boolean} [o.inDatabase] 履歴を log.jsonl ではなく DB に置く（bot を 1 度でも消した人の形）
 * @param {Record<string, number>} [o.uses] 使った時刻
 * @param {string[]} [o.ownHosts] このホストが前に使った hostId
 */
export async function writeOldMemory(dataDir, { bots, layers = {}, records = [], inDatabase = false, uses = {}, ownHosts = [] }) {
  await fs.mkdir(path.join(dataDir, 'memory', 'bots'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'bots.json'), JSON.stringify({ version: 1, bots: bots.map(oldBot) }));
  for (const [botId, lines] of Object.entries(layers)) await fs.writeFile(path.join(dataDir, 'memory', 'bots', `${botId}.md`), oldLayer(botId, lines));
  if (!inDatabase && records.length) await fs.writeFile(path.join(dataDir, 'memory', 'log.jsonl'), records.map((record) => `${JSON.stringify(record)}\n`).join(''));
  const handle = openData(dataDir);
  try {
    memoryStateTable(handle.db).save([
      ...(inDatabase ? [['memory.log.meta', 'migrated', true], ...records.map((record) => ['memory.log', String(record.rev), record])] : []),
      ...Object.entries(uses).map(([id, at]) => ['memory.use', id, at]),
      ...ownHosts.map((id) => ['memory.ownHost', id, true]),
    ]);
  } finally { handle.release(); }
}
