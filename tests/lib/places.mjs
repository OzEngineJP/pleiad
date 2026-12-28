// 試験の正本の置き場。core/place/index.mjs の openPlaces と同じ形（of・all・workspaces・isRemoved・onChange）を、メモリの中だけで作る。
// 本物の写し（relay/items/mirror.mjs）と本物の置き場（relay/items/sqlite.mjs）を使うので、書き込みの検査と食い違いも本番と同じ。
import { openPlaces } from '../../core/place/index.mjs';
import { createMirror } from '../../relay/items/mirror.mjs';
import { openItemStore } from '../../relay/items/sqlite.mjs';

/** 置き場 1 つ。2 つのホストで同じ物を見せる時は、同じ store を 2 つの memoryPlaces へ渡す */
export const memoryStore = () => openItemStore({ file: ':memory:' });

export function memoryPlaces(store = memoryStore(), key = 'test') {
  const mirrors = new Map();
  const listeners = new Set();
  const of = (workspaceId) => {
    const known = mirrors.get(workspaceId);
    if (known) return known;
    const mirror = createMirror({ key, scope: { workspaceId, ownerUid: 'owner' }, viewer: { uid: 'owner' }, onError: (error) => { throw error; } });
    mirrors.set(workspaceId, mirror);
    mirror.onChange((marks) => { for (const listener of listeners) listener(workspaceId, marks); });
    void mirror.connect(store);
    return mirror;
  };
  of(null);
  return {
    of,
    all: (kind) => [...mirrors].flatMap(([workspaceId, mirror]) => mirror.list(kind).map((item) => ({ workspaceId, ...item }))),
    workspaces: () => [...mirrors.keys()],
    isRemoved: (workspaceId, kind, id) => of(workspaceId).isRemoved(kind, id),
    onChange(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}

/** チャンネルの定義を直に置く（service を通さずに用意する試験用）。channel は core/channels/types.mjs の Channel */
export async function putChannel(places, { id, workspaceId = null, lastPostAt: _lastPostAt, threadStatuses, ...data }) {
  await places.of(workspaceId).write((mirror) => [mirror.change('channel', id, { purpose: '', memo: '', members: [], statuses: threadStatuses ?? null, ...data })]);
}

/** サーバーを起こす前のデータ置き場に、チャンネルの定義を置く */
export async function seedChannels(dataDir, channels) {
  const places = await openPlaces({ dataDir, onError: (code) => { throw new Error(code); } });
  try { for (const channel of channels) await putChannel(places, channel); } finally { places.close(); }
}
