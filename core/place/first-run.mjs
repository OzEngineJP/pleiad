// 前の版のファイルにある物を、PC の中の正本（place.db）へ 1 回だけ作り変える（データの形式 10 → 11）。
// サーバーの起動で、ensureDataSchema の後・サービスを始める前に呼ぶ。元のファイルは消さず、書かない。
//
// 決まるのは最後の形式番号の書き込みだけ。その前に落ちたら、次の起動で place.db を捨てて最初から作り直す
// （間に前の版で使われていても、その分まで入る）。
import fs from 'node:fs';
import path from 'node:path';
import { childOfBot, ItemError, parseWrite } from '../../relay/items/contract.mjs';
import { isOrg } from '../../web/workspace-key.mjs';
import { readChannelFile } from '../channels/store.mjs';
import { openData } from '../data-schema.mjs';
import { OWNER } from '../rows/place.mjs';
import { createSchemaBackup, writeSchemaFile } from '../schema-migration.mjs';
import { checkItems, hashOf, keyOf, readAll } from './copy.mjs';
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
export const OLD_FILES = ['channels/index.json', 'channels/thread-statuses.json', 'statuses.json', 'statuses.workspaces.json', 'status-renames.json',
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

const CHILDREN = [heading, bot, memory, routine, todo];
/** 一覧に出る物。止まっているホストの読み手（core/stopped-read/）は、この分だけを読む */
export const LISTED = [heading, bot];

/** 前のファイルの全部を、ワークスペースごとに読む */
async function readOldFiles(dataDir, { hostId, prefs, ownerUid, kinds }) {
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
    for (const { readOld } of kinds) writes.push(...await readOld(dataDir, { hostId, workspaceId, prefs, channelWorkspace }));
  }
  return found;
}

/**
 * 置き場に入る物だけを選ぶ。1 件の形か大きさが合わない物・同じ id の 2 件目と、それに付く物（bot の子・DM・ルーティン、記憶の履歴と使った時刻）は、
 * 前のファイルに残す。1 件のために起動を止めない
 * @returns {{ fitted: [string|null, object[]][], left: Record<string, number> }} left は、残した物の種類 → 件数
 */
function fitting(found) {
  const left = {}, kept = new Set(), lost = { bot: new Set(), channel: new Set(), memory: new Set() };
  const leave = kind => { left[kind] = (left[kind] ?? 0) + 1; };
  const parsed = [...found].map(([workspaceId, writes]) => {
    const scope = scopeOf(workspaceId);
    return [workspaceId, JSON.parse(JSON.stringify(writes)).flatMap((write) => {
      try {
        const [item] = parseWrite({ items: [write] }, scope);
        if (!kept.has(keyOf(item))) { kept.add(keyOf(item)); return [item]; }
      } catch (error) {
        if (error.code !== 'INVALID') throw error;
        lost[write.kind]?.add(write.id);
      }
      leave(write.kind);
      return [];
    })];
  });
  const gone = (kind, id) => lost[kind].has(id) && !kept.has(keyOf({ kind, id }));
  const drop = (item) => { leave(item.kind); lost[item.kind]?.add(item.id); kept.delete(keyOf(item)); };
  const without = (items, orphan) => items.filter(item => !orphan(item) || drop(item));
  // ルーティンは DM に投稿することもあるので、先に DM を決める
  const rooms = parsed.map(([workspaceId, items]) => [workspaceId, without(items, ({ kind, data }) => kind === 'channel' && data.kind === 'dm' && gone('bot', data.botId))]);
  const fitted = rooms.map(([workspaceId, items]) => [workspaceId, without(items, ({ kind, id, data }) => (childOfBot(kind) && gone('bot', data.botId))
    || (kind === 'memory_log' && gone('memory', data.id)) || (kind === 'memory_use' && gone('memory', id))
    || (kind === 'routine' && (gone('bot', data.botId) || gone('channel', data.channelId))))]);
  return { fitted, left };
}

/**
 * 前の形のファイルを読んで、dataDir の place.db へ書く。dataDir には書いてよいこと（状態の組は、ファイルを直してから読む）
 * @returns {Promise<{ written: number, left: Record<string, number>, teams: string[] }>} teams は、物のある組織
 */
export async function writeOld(dataDir, { hostId, prefs = null, ownerUid = null, openStore, kinds = CHILDREN }) {
  const old = await readOldFiles(dataDir, { hostId, prefs, ownerUid, kinds }), { fitted, left } = fitting(old);
  let written = 0;
  const store = openStore(path.join(dataDir, 'place.db'));
  try {
    for (const [workspaceId, items] of fitted) {
      if (!items.length) continue;
      const scope = scopeOf(workspaceId), side = { place: store, scope, viewer };
      const { revs } = await store.write(scope, viewer, items);
      if (!revs) throw new ItemError('CONFLICT');
      await checkItems(side, items.map(({ kind, id, data }, n) => ({ kind, id, hash: hashOf(data), rev: revs[n] })));
      const { size } = (await readAll(side)).items;
      if (size !== items.length) throw new ItemError('MISMATCH', `${size}/${items.length}`);
      written += size;
    }
  } finally { store.close(); }
  return { written, left, teams: [...old.keys()].filter(isOrg) };
}

const schemaOf = dataDir => JSON.parse(fs.readFileSync(path.join(dataDir, 'data-schema.json'), 'utf8')).schema;

/** 前のファイルが残っているか、保存先を覚えるファイルがまだ無い。どちらでもなければ firstRun は要らない */
export const needsFirstRun = dataDir => schemaOf(dataDir) < PLACE_SCHEMA || !fs.existsSync(path.join(dataDir, 'data-place.json'));

/**
 * @param {object} o
 * @param {string} o.dataDir
 * @param {string} o.hostId
 * @param {object} o.prefs 今の設定。bot ごとになる前の、記憶の自動整理の設定を読む
 * @param {string|null} o.ownerUid ホストの持ち主。チームのチャンネルの見える人に入る。まだ分からなければ null（ログインを読めた時に move.mjs が入れる）
 * @param {(file: string) => import('../../relay/items/contract.mjs').Place & { close: () => void }} o.openStore
 * @returns {Promise<{ backup: string, written: number, left: Record<string, number> }|null>} 作り変えた時だけ
 */
export async function firstRun({ dataDir, hostId, prefs, ownerUid, openStore, now = () => new Date() }) {
  const schema = schemaOf(dataDir);
  if (schema >= PLACE_SCHEMA) {
    createLedger(dataDir, { unread: true });
    return null;
  }
  for (const name of ['place.db', 'place-mirror.db']) removeDb(path.join(dataDir, name));
  fs.rmSync(path.join(dataDir, 'data-place.json'), { force: true });

  const { written, left, teams } = await writeOld(dataDir, { hostId, prefs, ownerUid, openStore });
  createLedger(dataDir, { unread: true, split: 'check', teams });

  const { db, release } = openData(dataDir);
  let backup;
  try { backup = createSchemaBackup(dataDir, db, { from: schema, now: now(), files: oldFiles(dataDir) }); } finally { release(); }
  writeSchemaFile(dataDir, PLACE_SCHEMA);
  return { backup, written, left };
}
