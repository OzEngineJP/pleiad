// 前の版のファイルにある物を、PC の中の正本（place.db）へ 1 回だけ作り変える（データの形式 10 → 11）。
// サーバーの起動で、ensureDataSchema の後・サービスを始める前に呼ぶ。元のファイルは消さず、書かない。
//
// 決まるのは最後の形式番号の書き込みだけ。その前に落ちたら、次の起動で place.db を捨てて最初から作り直す
// （間に前の版で使われていても、その分まで入る）。
import fs from 'node:fs';
import path from 'node:path';
import { ItemError, parseWrite } from '../../relay/items/contract.mjs';
import { isOrg } from '../../web/workspace-key.mjs';
import { readChannelFile } from '../channels/store.mjs';
import { openData } from '../data-schema.mjs';
import { OWNER } from '../rows/place.mjs';
import { createSchemaBackup, writeSchemaFile } from '../schema-migration.mjs';
import { checkItems, hashOf, readAll } from './copy.mjs';
import { scopeOf, viewer } from './index.mjs';
import * as bot from './kinds/bot.mjs';
import * as channel from './kinds/channel.mjs';
import * as heading from './kinds/heading.mjs';
import * as memory from './kinds/memory.mjs';
import * as routine from './kinds/routine.mjs';
import * as todo from './kinds/todo.mjs';
import { createLedger } from './ledger.mjs';

/** この番号から、正本は place.db にある */
export const PLACE_SCHEMA = 11;

/** 正本が移る前のファイル。形式の控えに一緒に残す */
const OLD_FILES = ['channels/index.json', 'channels/thread-statuses.json', 'statuses.json', 'statuses.workspaces.json', 'status-renames.json',
  'bots.json', 'bots.workspaces.json', 'bots.memory-seeded', 'routines.json', 'memory/log.jsonl'];
const MEMORY_DIR = 'memory/bots';
function oldFiles(dataDir) {
  const memory = path.join(dataDir, MEMORY_DIR);
  return [...OLD_FILES, ...(fs.existsSync(memory) ? fs.readdirSync(memory).filter(name => name.endsWith('.md')).map(name => `${MEMORY_DIR}/${name}`) : [])];
}

const removeDb = file => { for (const end of ['', '-wal', '-shm']) fs.rmSync(file + end, { force: true }); };

/** 前のファイルに物がある、個人のほかのワークスペース。ルーティン・ToDo・記憶は、bot かチャンネルに従う */
async function teamsOf(dataDir) {
  const json = (name) => {
    try { return JSON.parse(fs.readFileSync(path.join(dataDir, name), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return null; throw error; }   // 壊れたファイルをどう扱うかは、種類ごとの readOld が決める
  };
  const index = await readChannelFile(path.join(dataDir, 'channels'), 'index.json');
  const rows = [...index?.channels ?? [], ...json('bots.json')?.bots ?? []].map(row => row?.workspaceId);
  const tables = ['statuses.json', 'statuses.workspaces.json'].flatMap(name => Object.keys(json(name)?.workspaces ?? {}));
  return [...new Set([...rows, ...Object.values(json('bots.workspaces.json')?.bots ?? {}), ...tables])].filter(isOrg);
}

/** 前のファイルの全部を、ワークスペースごとに読む */
async function readOldFiles(dataDir, { hostId, prefs, ownerUid }) {
  await channel.upgradeOld(dataDir);
  const found = new Map(), rooms = new Map();
  for (const workspaceId of [null, ...await teamsOf(dataDir)]) {
    const channels = await channel.readOld(dataDir, { workspaceId, ownerUid: ownerUid ?? OWNER });
    for (const { id } of channels) rooms.set(id, workspaceId);
    found.set(workspaceId, channels);
  }
  // 組み込みの bot のルーティンは投稿先のチャンネルに従うので、チャンネルを全部読んでから
  const channelWorkspace = id => rooms.get(id);
  for (const [workspaceId, writes] of found) {
    for (const { readOld } of [heading, bot, memory, routine, todo]) writes.push(...await readOld(dataDir, { hostId, workspaceId, prefs, channelWorkspace }));
  }
  return found;
}

const schemaOf = dataDir => JSON.parse(fs.readFileSync(path.join(dataDir, 'data-schema.json'), 'utf8')).schema;

/** 前のファイルが残っているか、保存先を覚えるファイルがまだ無い。どちらでもなければ firstRun は要らない */
export const needsFirstRun = dataDir => schemaOf(dataDir) < PLACE_SCHEMA || !fs.existsSync(path.join(dataDir, 'data-place.json'));

/**
 * @param {object} o
 * @param {string} o.dataDir
 * @param {string} o.hostId
 * @param {object} o.prefs 今の設定。bot ごとになる前の、記憶の自動整理の設定を読む
 * @param {string|null} o.ownerUid ホストの持ち主。チームのチャンネルの見える人に入る。ログアウト中は null
 * @param {string|null} o.user 最初の持ち主（ログイン中の人）
 * @param {(file: string) => import('../../relay/items/contract.mjs').Place & { close: () => void }} o.openStore
 * @returns {Promise<{ backup: string, written: number }|null>} 作り変えた時だけ
 */
export async function firstRun({ dataDir, hostId, prefs, ownerUid, user, openStore, now = () => new Date() }) {
  const schema = schemaOf(dataDir);
  if (schema >= PLACE_SCHEMA) {
    createLedger(dataDir, { user });
    return null;
  }
  const file = path.join(dataDir, 'place.db');
  for (const name of [file, path.join(dataDir, 'place-mirror.db')]) removeDb(name);
  fs.rmSync(path.join(dataDir, 'data-place.json'), { force: true });

  let written = 0;
  const old = await readOldFiles(dataDir, { hostId, prefs, ownerUid });
  const store = openStore(file);
  try {
    for (const [workspaceId, found] of old) {
      if (!found.length) continue;
      const scope = scopeOf(workspaceId), items = parseWrite({ items: JSON.parse(JSON.stringify(found)) }, scope), side = { place: store, scope, viewer };
      const { revs } = await store.write(scope, viewer, items);
      if (!revs) throw new ItemError('CONFLICT');
      await checkItems(side, items.map(({ kind, id, data }, n) => ({ kind, id, hash: hashOf(data), rev: revs[n] })));
      const { size } = (await readAll(side)).items;
      if (size !== items.length) throw new ItemError('MISMATCH', `${size}/${items.length}`);
      written += size;
    }
  } finally { store.close(); }
  createLedger(dataDir, { user, split: 'check', teams: [...old.keys()].filter(isOrg) });

  const { db, release } = openData(dataDir);
  let backup;
  try { backup = createSchemaBackup(dataDir, db, { from: schema, now: now(), files: oldFiles(dataDir) }); } finally { release(); }
  writeSchemaFile(dataDir, PLACE_SCHEMA);
  return { backup, written };
}
