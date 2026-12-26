// 一覧の行の読み元。どれも同じ形で、返す値は relay/rows/contract.mjs の list・changes の返事のまま（hosts を含む）:
//   { list({ cursor, limit }), changes({ epoch, since }), read(reads), watch(onChange) → やめる関数 }
// watch は、変わった時のほかに、つながった時とつなぎ直した時にも onChange を呼ぶ（その間の変化を changes で聞くため）。
// 失敗は code の付いた例外。NO_STORAGE は保存先が無い、UPDATE_REQUIRED はホストの版が古い。ほかは、また試せばよい失敗。
import { createRowsClient } from './client.mjs';

/** 端末に残す控え（web/rows/other-rows.mjs）の鍵。ログアウトで消す */
export const ROWS_CACHE_KEY = 'pleiad-rows';

/**
 * 保存先（自分の中継・Pleiad Plus）の読み元。つながっていなくても、控えの鍵にできるように返す。
 * ホストやログインが変わったら呼び直す。key が同じなら同じ読み元（key は、つなぎ先と、アカウントか読めるホストの組で決まる）
 * @param {{ desktop?: { rowStores?: object } | null, plusHost?: { rowStore?: { key: string, send: Function } | null } | null }} o
 *   desktop: デスクトップの橋（web/shell-bridge.mjs）。plusHost: ブラウザー版の Plus（web/plus-host-transport.mjs）
 * @returns {Promise<{ key: string, list: Function, changes: Function, read: Function, watch: Function }[]>}
 */
export async function storedRows({ desktop = null, plusHost = null }) {
  const bridge = desktop?.rowStores;
  if (bridge) return (await bridge.list()).map(({ key }) => bridged(bridge, key));
  const store = plusHost?.rowStore;
  return store ? [{ key: store.key, ...createRowsClient(store.send) }] : [];
}

/** 資格を持つ main（desktop/row-stores.cjs）が送る */
function bridged(bridge, key) {
  const call = async (name, body) => {
    const reply = await bridge.call(key, name, body);
    if (!reply.ok) throw Object.assign(new Error(`rows: ${reply.code}`), { code: reply.code });
    return reply.result;
  };
  return {
    key,
    list: query => call('list', query),
    changes: query => call('changes', query),
    read: async reads => { await call('read', reads); },
    watch: bridgeWatch(bridge, key),
  };
}

/** main に変化の合図を頼む watch。同じ保存先を読む物は、1 本の線を分け合う（web/ui/data/screen-items.mjs も使う） */
export const bridgeWatch = (bridge, key) => (onChange) => {
  const off = bridge.onChange(changed => { if (changed === key) onChange(); });
  void bridge.watch(key, true);
  return () => { off(); void bridge.watch(key, false); };
};

/**
 * つながっているホストに直接聞く読み元（core/ops/rows.mjs）。チームの行と、保存先の無い中継のホストの行を読む。
 * 止まっているクラウドは、起こさずに読めた分を list が返す（web/stopped-cloud-read.mjs）
 * @param {object} connection ホストの口（web/host-connection.mjs の hostConnection）
 * @param {string|null} [workspaceId] 見ているワークスペース（null は個人）
 */
export function hostRows(connection, workspaceId = null) {
  const call = (name, args) => connection.command('invoke', { op: `rows.${name}`, args, workspaceId }).catch(error => {
    throw error?.code === 'NOT_FOUND' ? Object.assign(error, { code: 'UPDATE_REQUIRED' }) : error;
  });
  return {
    list: query => call('list', query),
    changes: query => call('changes', query),
    read: async reads => { await call('read', { reads }); },
    watch(onChange) {
      let ready = false, off = null, stopped = false;
      const follow = () => {
        const now = connection.state === 'ready';
        if (now === ready) return;
        ready = now;
        off?.();
        off = now ? connection.subscribe(frame => { if (frame?.kind === 'event' && frame.event?.type === 'rowsChanged') onChange(); }) : null;
        // 頼めなかった時は、次につながった時に頼み直す（古い版なら list の例外で分かる）
        if (now) call('watch', { on: true }).then(() => { if (!stopped) onChange(); }, () => {});
      };
      const offState = connection.onState(follow);
      follow();
      return () => {
        stopped = true;
        offState();
        off?.();
        if (connection.state === 'ready') call('watch', { on: false }).catch(() => {});
      };
    },
  };
}
