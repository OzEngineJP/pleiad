// チームの置き場の見本。SQLite の置き場の手前で、誰に見せるか・書けるか（relay/items/contract.mjs）だけを足す。
// 本番のチームの置き場はアカウントで使う所にある。ここは、共通の試験（checkTeamPlace）と写しの試験が、決まりだけで通ることを確かめる物。
import { canReadItem, canWriteItems, hostMarkOf, ItemError, LIMITS, viewerOf } from '../../relay/items/contract.mjs';

const ALL = { kinds: null, epoch: null, since: 0, limit: LIMITS.readMax };
const keyOf = ({ kind, id }) => `${kind}\n${id}`;

/** 管理者のホスト 1 台と、普通のメンバーのホスト 2 台。@param {object} store openItemStore の返り値。1 つのチームだけに使う */
export function openTeamPlace(store) {
  const scope = { workspaceId: 'org', ownerUid: 'u-admin' };
  const people = {
    admin: { uid: 'u-admin', role: 'admin', hostId: 'host-admin', shared: true },
    one: { uid: 'u-one', role: 'member', hostId: 'host-one', shared: true },
    two: { uid: 'u-two', role: 'member', hostId: 'host-two', shared: true },
  };
  const as = async who => viewerOf(people[who]);
  // 中身が消えても残す分: 最後の印と、今までの印・投稿先
  const kept = new Map();
  const watchers = new Set();
  const keep = ({ kind, id, data }) => {
    const past = kept.get(keyOf({ kind, id })) ?? { seen: [] };
    const seen = { kind, data: kind === 'routine' ? { channelId: data.channelId } : kind === 'channel' ? { people: data.people } : null, hostId: hostMarkOf({ kind, data }) };
    kept.set(keyOf({ kind, id }), { hostId: seen.hostId, seen: [...past.seen, seen] });
  };
  const all = async () => new Map((await store.read(scope, null, ALL)).items.map(item => [keyOf(item), item]));
  const channelOf = held => id => held.get(keyOf({ kind: 'channel', id }))?.data;
  /** 今は無いか読めない物を、前に読めたか。チャンネルは、最後の人の並びだけで見る（読めるチャンネルが替われば、全部を読み直す） */
  const couldRead = (viewer, item, held) => (['bot', 'heading', 'closed'].includes(item.kind) ? true
    : (kept.get(keyOf(item))?.seen ?? []).slice(item.kind === 'channel' ? -1 : 0).some(seen => canReadItem(viewer, seen, channelOf(held))));

  const place = {
    async read(_scope, viewer, { kinds, epoch, since, limit }) {
      const held = await all();
      const page = await store.read(scope, viewer, { kinds, epoch: null, since, limit });
      const channels = [...held.values()].filter(item => item.kind === 'channel' && canReadItem(viewer, item, channelOf(held))).map(item => item.id);
      const now = JSON.stringify([page.epoch, viewer.role, viewer.host, viewer.hostId, channels.sort()]);
      if (page.reset || (epoch !== null && epoch !== now)) return { reset: true };
      const items = page.items.filter(item => canReadItem(viewer, item, channelOf(held)));
      const lost = page.items.filter(item => !items.includes(item)).map(({ kind, id, rev }) => ({ kind, id, rev }));
      return { ...page, epoch: now, items, removed: [...page.removed, ...lost].filter(mark => couldRead(viewer, mark, held)) };
    },

    async write(_scope, viewer, items) {
      const held = await all();
      const at = (kind, id) => held.get(keyOf({ kind, id }));
      const markOf = (kind, id) => kept.get(keyOf({ kind, id }))?.hostId;
      for (const { kind, id } of items) {
        const item = at(kind, id);
        if (item ? !canReadItem(viewer, item, channelOf(held)) : kept.has(keyOf({ kind, id })) && !couldRead(viewer, { kind, id }, held)) throw new ItemError('FORBIDDEN');
      }
      const changed = items.filter(({ kind, id, data }) => JSON.stringify(data) !== JSON.stringify(at(kind, id)?.data ?? null));
      const stale = changed.some(({ kind, id, base }) => at(kind, id) && at(kind, id).rev !== base);
      if (!stale && !canWriteItems(viewer, changed, (kind, id) => at(kind, id)?.data, () => true, markOf)) throw new ItemError('FORBIDDEN');
      const result = await store.write(scope, viewer, items);
      if (!result.revs) return result;
      const after = await all();
      const touched = [...held.values(), ...after.values()].filter(item => held.get(keyOf(item))?.rev !== after.get(keyOf(item))?.rev);
      for (const item of touched) if (after.get(keyOf(item)) === item) keep(item);
      for (const watcher of watchers) {
        const told = await watcher.viewer();
        if (touched.some(item => canReadItem(told, item, channelOf(after)))) watcher.onChange();
      }
      return result;
    },

    async watch(_scope, viewer, onChange) {
      const who = Object.keys(people).find(name => people[name].uid === viewer.uid);
      const watcher = { viewer: () => as(who), onChange };
      watchers.add(watcher);
      return () => { watchers.delete(watcher); };
    },
  };
  return { place, scope, as, change: async (who, over) => { Object.assign(people[who], over); }, close: async () => store.close() };
}
