// チャンネル（`channel`）を、前の形のファイルから正本へ移す元と、置き場を足す時の一時チャットの付け替え。
// 既読・最後の投稿の時刻・作業フォルダー（cwd）はホストに残し、core/channels/store.mjs が自分で取る。
//
// 順番: upgradeOld（前の版のフォルダーが残っていれば、状態の組に直す）→ readOld（読むだけ）→ 置き場へ書く
import fs from 'node:fs';
import path from 'node:path';
import { writeAtomic } from '../../atomic-file.mjs';
import { readChannelFile, usesStatusSet } from '../../channels/store.mjs';
import { planStatusMigration, statusSetKey, THREAD_STATUS_VERSION } from '../../channels/thread-statuses.mjs';
import { createThreadStore } from '../../channels/threads.mjs';
import { channelWorkspaceId } from '../../channels/types.mjs';
import { openData } from '../../data-schema.mjs';
import { OWNER } from '../../rows/place.mjs';
import { transaction } from '../../db.mjs';
import { replaceFileSync } from '../../schema-migration.mjs';

const INDEX = 'index.json';
const STATUSES = 'thread-statuses.json';

/** 前の形の定義と、状態の組 { [チャンネルの id か、ワークスペースに 1 組だった頃の鍵]: ThreadStatus[] }。無ければ null */
async function readFiles(dir, withSets = true) {
  const index = await readChannelFile(dir, INDEX);
  if (!index) return null;
  const statuses = withSets ? await readChannelFile(dir, STATUSES) : null;
  const sets = statuses?.threadStatuses ?? {};
  return {
    channels: index.channels, sets, version: statuses?.threadStatusVersion ?? 0,
    setOf: channel => sets[channel.id] ?? sets[statusSetKey(channel.workspaceId)] ?? null,
  };
}

/** bot の持ち主のワークスペース（bot の id → ワークスペースの id か null）。bot との DM は、欄が無ければ bot に従う */
async function botWorkspaces(dataDir) {
  const read = async (name) => {
    try { return JSON.parse(await fs.promises.readFile(path.join(dataDir, name), 'utf8')).bots; }
    catch (e) { if (e.code === 'ENOENT') return undefined; throw new Error(`cannot read ${name} (${e.code ?? 'not valid JSON'})`); }
  };
  const [bots = [], copies = {}] = [await read('bots.json'), await read('bots.workspaces.json')];
  return new Map(bots.map(bot => [bot?.id, bot?.workspaceId || copies[bot?.id] || null]));   // 空の行があっても止めない
}

/** 前の版のフォルダー・アーカイブ・スレッドの状態の名前を、状態の組とスレッドの statusId に直す。済んでいれば何もしない。途中で落ちても、やり直せば同じ結果になる */
export async function upgradeOld(dataDir) {
  const dir = path.join(dataDir, 'channels');
  const old = await readFiles(dir);
  if (!old || old.version >= THREAD_STATUS_VERSION) return;
  const threads = createThreadStore({ dir });
  try {
    const channels = old.channels.filter(usesStatusSet);
    const ids = new Set(channels.map(c => c.id));
    const plan = planStatusMigration({ channels, states: (await threads.list()).filter(th => ids.has(th.channelId)), sets: old.sets, seedOf: old.setOf });
    // 組を先に書く。スレッドの途中で落ちても、次は同じ名前の状態を同じ id で使う
    const save = version => writeAtomic(path.join(dir, STATUSES), JSON.stringify({ version: 1, threadStatuses: plan.sets, threadStatusVersion: version }, null, 2));
    await save(old.version);
    for (const { channelId, threadId, ...patch } of plan.patches) await threads.update(channelId, threadId, patch);
    await save(THREAD_STATUS_VERSION);
  } finally { await threads.close(); }
}

/**
 * @param {string} dataDir
 * @param {{ workspaceId?: string|null, ownerUid?: string|null }} o
 *   workspaceId … このワークスペースのチャンネルだけを返す（null は個人）
 *   ownerUid … ホストのオーナーの uid。前の形は people にオーナーを書いていないので、組織の分には要る
 *   sets … false ならスレッドの状態の組を読まない（statuses は null。upgradeOld も要らない）
 * @returns {Promise<import('../../../relay/items/contract.mjs').Write[]>}
 */
export async function readOld(dataDir, { workspaceId = null, ownerUid = null, sets = true }) {
  const old = await readFiles(path.join(dataDir, 'channels'), sets);
  if (!old) return [];
  if (sets && old.version < THREAD_STATUS_VERSION) throw new Error('call upgradeOld before readOld');
  const botWorkspace = await botWorkspaces(dataDir);
  const mine = old.channels.filter(c => c && channelWorkspaceId(c, id => botWorkspace.get(id)) === workspaceId);
  if (workspaceId !== null && !ownerUid && mine.length) throw new Error('the owner of this host is unknown');
  return mine.map((channel) => {
    const { id, workspaceId: _workspaceId, cwd: _cwd, lastPostAt: _lastPostAt, threadFolders: _threadFolders, budget: _budget, ...rest } = channel;
    const data = { ...rest, purpose: rest.purpose ?? '', memo: rest.memo ?? '', members: rest.members ?? [], statuses: sets && usesStatusSet(channel) ? old.setOf(channel) : null };
    if (workspaceId !== null) {
      data.createdBy = rest.createdBy ?? ownerUid;
      const people = rest.kind === 'dm' ? [{ uid: data.createdBy, addedBy: null, addedAt: rest.createdAt }] : rest.people ?? [];
      // 人どうしの DM は当事者 2 人だけ
      // 並びの形が違う物は、そのまま返す（置き場の検査が、この 1 件を残す）
      data.people = !Array.isArray(people) || rest.kind === 'direct' || people.some(p => p?.uid === ownerUid) ? people : [{ uid: ownerUid, addedBy: null, addedAt: rest.createdAt }, ...people];
    }
    return { kind: 'channel', id, base: 0, data };
  });
}

/** 持ち主が分からない間に readOld で作った中身へ、持ち主を入れる。入れる所が無ければ null */
export function withOwner(data, uid) {
  const { people = [], createdBy } = data;
  if (createdBy !== OWNER && !people.some(person => person.uid === OWNER)) return null;
  const others = people.some(person => person.uid === uid) ? people.filter(person => person.uid !== OWNER) : people;
  return { ...data, createdBy: createdBy === OWNER ? uid : createdBy, people: others.map(person => (person.uid === OWNER ? { ...person, uid } : person)) };
}

/** 一時チャットの id が入っている列。id は時刻と乱数でできていて、ほかの物とは重ならない。鍵が to の物とぶつかる行（両方の下書きなど）は、to の方を残す */
const COLUMNS = {
  channel_threads: ['thread_key', 'channel_id', 'data'],
  session_fields: ['value'],
  notifications: ['dedupe_key', 'channel_id', 'data'],
  todos: ['text', 'links', 'external'],
  brain_stream: ['data'],
  brain_loops: ['data'],
  brain_wakes: ['data'],
  memory_state: ['id', 'value'],
  waiting_cards: ['origin', 'data'],
  drafts: ['owner_key'],
};

/**
 * このホストのチャンネル（from）のスレッドを、置き場にもうあるチャンネル（to）へ付け替える。一時チャットと bot ごとの DM は置き場に 1 つなので、
 * 移行・追加で行き先の方に寄せた時に呼ぶ。サービスが動いている間は、読んだ控えも替わる botHost.adoptChannel から呼ぶ。
 * このホストに to のスレッドがもうあれば、その後ろに足す。途中で落ちても、もう一度呼べば続きから終わる
 */
export function adoptHome(dataDir, { from, to }) {
  if (from === to) return;
  const dir = path.join(dataDir, 'channels');
  const read = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
  const log = path.join(dir, `${from}.jsonl`), text = read(log)?.replaceAll(from, to);
  if (text) {
    const target = path.join(dir, `${to}.jsonl`), there = read(target) ?? '';
    // 足した後で落ちていれば、もう末尾にある
    if (!there.endsWith(text)) replaceFileSync(target, `${there}${there && !there.endsWith('\n') ? '\n' : ''}${text}`);
  }
  const hostFile = path.join(dir, 'host.json'), host = read(hostFile);
  if (host?.includes(from)) replaceFileSync(hostFile, JSON.stringify(joined(JSON.parse(host), from, to), null, 2));
  for (const file of [path.join(dir, 'inbox.json'), path.join(dataDir, 'schedule.json')]) {
    const before = read(file);
    if (before?.includes(from)) replaceFileSync(file, before.replaceAll(from, to));
  }
  const { db, release } = openData(dataDir);
  try {
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => row.name));
    transaction(db, () => {
      for (const [table, columns] of Object.entries(COLUMNS)) {
        if (!tables.has(table)) continue;
        for (const column of columns) db.prepare(`UPDATE OR IGNORE ${table} SET ${column} = replace(${column}, ?, ?) WHERE instr(${column}, ?) > 0`).run(from, to, from);
      }
    });
  } finally { release(); }
  fs.rmSync(log, { force: true });
}

/** ホストごとの設定（host.json）の from を to に寄せる。時刻は新しい方、作業フォルダーは to の方 */
function joined({ reads = {}, lastPostAt = {}, cwd = {}, gone = [], ...rest }, from, to) {
  const later = (a, b) => Math.max(a ?? 0, b ?? 0);
  const move = (map, join) => {
    if (!Object.hasOwn(map, from)) return map;
    const { [from]: old, ...kept } = map;
    return { ...kept, [to]: Object.hasOwn(kept, to) ? join(old, kept[to]) : old };
  };
  return { ...rest, gone: gone.filter(id => id !== from), cwd: move(cwd, (_old, now) => now), lastPostAt: move(lastPostAt, later),
    reads: move(reads, (old, now) => Object.fromEntries([...new Set([...Object.keys(old), ...Object.keys(now)])].map(key => [key, later(old[key], now[key])]))) };
}
