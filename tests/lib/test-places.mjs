// 試験用の、中継側の正本の写し。置き場は SQLite の実装（メモリの中）をそのまま使う。同じ store を渡すと、2 台のホストが 1 つの正本を見る形になる。
import { openItemStore } from '../../relay/items/sqlite.mjs';
import { createMirror } from '../../relay/items/mirror.mjs';

export const memoryPlace = () => openItemStore({ file: ':memory:' });

/** @returns places（of・all・onChange）に、試験の道具（put・dm・settle・cut）を足した物 */
export async function testPlaces({ store = memoryPlace(), workspaces = [null], key = 'test' } = {}) {
  const mirrors = new Map();
  const listeners = new Set();
  for (const workspaceId of workspaces) {
    const mirror = createMirror({ key, scope: { workspaceId, ownerUid: 'owner' }, viewer: { uid: 'owner', host: true } });
    mirror.onChange((marks) => { for (const listener of listeners) listener(workspaceId, marks); });
    await mirror.connect(store);
    mirrors.set(workspaceId, mirror);
  }
  const places = {
    of: (workspaceId) => mirrors.get(workspaceId ?? null),
    all: (kind) => [...mirrors].flatMap(([workspaceId, mirror]) => mirror.list(kind).map((item) => ({ workspaceId, ...item }))),
    onChange(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    put: (kind, id, data, workspaceId = null) => places.of(workspaceId).write((mirror) => [mirror.change(kind, id, data)]),
    channel: (id, data = {}, workspaceId = null) => places.put('channel', id, {
      kind: 'channel', name: id, purpose: '', memo: '', members: [], statuses: null, createdAt: 1, updatedAt: 1, ...data,
    }, workspaceId),
    /** createChannelService の createDm の代わり（正本に DM を作る） */
    async createDm({ bot }) {
      const id = `dm_${bot.id}`;
      await places.channel(id, { kind: 'dm', name: bot.name, botId: bot.id, members: [bot.id] }, bot.workspaceId ?? null);
      return { id, kind: 'dm', name: bot.name, botId: bot.id, members: [bot.id] };
    },
    /** 置き場から切る（写しは残る） */
    cut: () => Promise.all([...mirrors.values()].map((mirror) => mirror.connect(null))),
  };
  return places;
}
