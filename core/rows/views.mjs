// つながっている画面に、このホストの一覧の行を見せる（core/ops/rows.mjs の本体）。
// 見えるスレッドと既読は人とワークスペースで違うので、置き場（place.mjs）をその組ごとに 1 つ作り、見ている接続が無くなれば捨てる。
// 1 つの接続が見るのは 1 度に 1 つの組だけ（ワークスペースを切り替えたら、前の組は放す）。
import { OWNER } from './place.mjs';

/**
 * @param {object} o
 * @param {(who: { workspaceId: string|null, uid: string|null, visible: (channel: object) => boolean }) => ReturnType<typeof import('./place.mjs').createHostPlace>} o.open
 *   その組の置き場を作る。uid はホストの持ち主でない人だけ
 * @param {() => string} o.hostId
 */
export function createRowViews({ open, hostId }) {
  const places = new Map();        // 組 → { place, holders: Set<接続> }
  const held = new WeakMap();      // 接続 → { key, watching, stop }

  async function unwatch(hold) {
    hold.watching = false;
    const stop = hold.stop;
    hold.stop = null;
    await stop?.();
  }

  function release(connection) {
    const hold = held.get(connection);
    if (!hold) return;
    held.delete(connection);
    void unwatch(hold);
    const entry = places.get(hold.key);
    entry.holders.delete(connection);
    if (!entry.holders.size) places.delete(hold.key);
  }

  return {
    /**
     * 接続の口。
     * @param {object} connection 接続の印
     * @param {() => void} notify 変化の合図を送る
     */
    for: (connection, notify) => ({
      view(who) {
        const key = JSON.stringify([who.workspaceId, who.uid]);
        if (held.get(connection)?.key !== key) {
          release(connection);
          if (!places.has(key)) places.set(key, { place: open(who), holders: new Set() });
          places.get(key).holders.add(connection);
          held.set(connection, { key, watching: false, stop: null });
        }
        const hold = held.get(connection), { place } = places.get(key);
        const viewer = { uid: OWNER, workspaceId: who.workspaceId };
        const withHosts = async reply => ({ ...await reply, hosts: [{ hostId: hostId(), online: true, seenAt: null }] });
        return {
          list: query => withHosts(place.list(viewer, query)),
          changes: query => withHosts(place.changes(viewer, query)),
          read: reads => place.read(viewer, reads),
          async watch(on) {
            if (!on) return unwatch(hold);
            if (hold.watching) return;
            hold.watching = true;
            const stop = await place.watch(viewer, notify);
            if (hold.watching) hold.stop = stop; else await stop();
          },
        };
      },
    }),
    release,
    /** 会話・スレッドが変わったことを、開いている置き場の全部へ伝える */
    touch() { for (const { place } of places.values()) place.touch(); },
    touchThreads(channelId) { for (const { place } of places.values()) place.touchThreads(channelId); },
  };
}
