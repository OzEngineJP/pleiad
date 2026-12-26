// tests/lib/places.mjs の置き場に、チャンネルの service を使わずに bot・ルーティンを試すための道具を足した物。
import fs from 'node:fs/promises';
import path from 'node:path';
import { openPlaces } from '../../core/place/index.mjs';
import { memoryPlaces } from './places.mjs';

/** サーバーを起こす前のデータ置き場を開き、fn({ places, hostId }) で正本へ置く。hostId は、起こしたサーバーが自分の id として使う物 */
export async function seedPlaces(dataDir, fn) {
  const hostId = 'a'.repeat(26);
  await fs.writeFile(path.join(dataDir, 'own-host-id'), hostId);
  const places = await openPlaces({ dataDir, onError: (code) => { throw new Error(code); } });
  try { return await fn({ places, hostId }); } finally { places.close(); }
}

/** @returns places（of・all・onChange）に、put・channel・createDm・cut を足した物。つながってから返る */
export async function testPlaces({ store, key, workspaces = [null] } = {}) {
  const places = memoryPlaces(store, key);
  await Promise.all(workspaces.map((workspaceId) => places.of(workspaceId).write(() => [])));
  return Object.assign(places, {
    put: (kind, id, data, workspaceId = null) => places.of(workspaceId).write((mirror) => [mirror.change(kind, id, data)]),
    channel: (id, data = {}, workspaceId = null) => places.put('channel', id, {
      kind: 'channel', name: id, purpose: '', memo: '', members: [], statuses: null, createdAt: 1,
      ...(workspaceId ? { people: [{ uid: 'owner', addedBy: null, addedAt: 1 }] } : {}), ...data,
    }, workspaceId),
    /** createChannelService の createDm の代わり（正本に DM を作る） */
    async createDm({ bot }) {
      const id = `dm_${bot.id}`;
      await places.channel(id, { kind: 'dm', name: bot.name, botId: bot.id, members: [bot.id] }, bot.workspaceId ?? null);
      return { id, kind: 'dm', name: bot.name, botId: bot.id, members: [bot.id] };
    },
    /** 置き場から切る（写しは残る） */
    cut: () => Promise.all(workspaces.map((workspaceId) => places.of(workspaceId).connect(null))),
  });
}
