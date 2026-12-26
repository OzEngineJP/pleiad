// 前の版のファイルにある物を、PC の中の正本（place.db）へ 1 回だけ作り変える（データの形式 10 → 11）。
// サーバーの起動で、ensureDataSchema の後・サービスを始める前に呼ぶ。元のファイルは消さず、書かない。
//
// 決まるのは最後の形式番号の書き込みだけ。その前に落ちたら、次の起動で place.db を捨てて最初から作り直す
// （間に前の版で使われていても、その分まで入る）。
import fs from 'node:fs';
import path from 'node:path';
import { openData } from '../data-schema.mjs';
import { createSchemaBackup, writeSchemaFile } from '../schema-migration.mjs';
import { childOfBot, ItemError, parseWrite } from '../../relay/items/contract.mjs';
import { checkItems, hashOf, readAll } from './copy.mjs';
import { scopeOf, viewer } from './index.mjs';
import { createLedger } from './ledger.mjs';

/** この番号から、正本は place.db にある */
export const PLACE_SCHEMA = 11;

/** 正本が移る前のファイル。形式の控えに一緒に残す */
const OLD_FILES = ['channels/index.json', 'channels/thread-statuses.json', 'statuses.json', 'statuses.workspaces.json', 'status-renames.json',
  'bots.json', 'bots.workspaces.json', 'routines.json'];
const MEMORY_DIR = 'memory/bots';
function oldFiles(dataDir) {
  const memory = path.join(dataDir, MEMORY_DIR);
  return [...OLD_FILES, ...(fs.existsSync(memory) ? fs.readdirSync(memory).filter(name => name.endsWith('.md')).map(name => `${MEMORY_DIR}/${name}`) : [])];
}

const removeDb = file => { for (const end of ['', '-wal', '-shm']) fs.rmSync(file + end, { force: true }); };

/**
 * @param {object} o
 * @param {string} o.dataDir
 * @param {string} o.hostId
 * @param {((dataDir: string, o: { hostId: string, workspaceId: string|null }) => Promise<import('../../relay/items/contract.mjs').Write[]>)[]} o.readers core/place/kinds/ の readOld
 * @param {string[]} o.workspaceIds このホストに物がある、個人のほかのワークスペース
 * @param {{ user: string|null, split: 'plus'|'server'|null }} o.first 最初の持ち主（ログイン中の人）と、まとめる先
 * @param {(file: string) => import('../../relay/items/contract.mjs').Place & { close: () => void }} o.openStore
 * @returns {Promise<{ backup: string, written: number, skipped: number }|null>} 作り変えた時だけ。skipped は、もう無い bot に残っていた物の数
 */
export async function firstRun({ dataDir, hostId, readers, workspaceIds, first, openStore, now = () => new Date() }) {
  const { schema } = JSON.parse(fs.readFileSync(path.join(dataDir, 'data-schema.json'), 'utf8'));
  if (schema >= PLACE_SCHEMA) {
    createLedger(dataDir, first);
    return null;
  }
  const file = path.join(dataDir, 'place.db');
  for (const name of [file, path.join(dataDir, 'place-mirror.db')]) removeDb(name);
  fs.rmSync(path.join(dataDir, 'data-place.json'), { force: true });

  let written = 0, skipped = 0;
  const store = openStore(file);
  try {
    for (const workspaceId of [null, ...workspaceIds]) {
      const scope = scopeOf(workspaceId), found = [];
      for (const readOld of readers) found.push(...await readOld(dataDir, { hostId, workspaceId }));
      const bots = new Set(found.filter(({ kind }) => kind === 'bot').map(({ id }) => id));
      const kept = found.filter(({ kind, data }) => !childOfBot(kind) || bots.has(data.botId));
      skipped += found.length - kept.length;
      if (!kept.length) continue;
      const items = parseWrite({ items: JSON.parse(JSON.stringify(kept)) }, scope), side = { place: store, scope, viewer };
      const { revs } = await store.write(scope, viewer, items);
      if (!revs) throw new ItemError('CONFLICT');
      await checkItems(side, items.map(({ kind, id, data }, n) => ({ kind, id, hash: hashOf(data), rev: revs[n] })));
      const { size } = (await readAll(side)).items;
      if (size !== items.length) throw new ItemError('MISMATCH', `${size}/${items.length}`);
      written += size;
    }
  } finally { store.close(); }
  createLedger(dataDir, first);

  const { db, release } = openData(dataDir);
  let backup;
  try { backup = createSchemaBackup(dataDir, db, { from: schema, now: now(), files: oldFiles(dataDir) }); } finally { release(); }
  writeSchemaFile(dataDir, PLACE_SCHEMA);
  return { backup, written, skipped };
}
