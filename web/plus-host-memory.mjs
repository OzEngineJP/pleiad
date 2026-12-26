// Plus のブラウザーが覚えている、ホストの使い方（web/plus-host-transport.mjs が使う）。
//   - 許可済みの PC: PC がこのブラウザーを許可したかは PC の側にしか無い（Plus も知らない）。ブラウザーは、つながった PC を
//     「許可済み」と覚え、断られた（許可が要る・取り消された）PC を外す
//   - 最後に使った PC: 土台がクラウドを使えないときに使う補助情報
// 覚えるのは、アカウントとワークスペースごと。保存できない（プライベートの窓・容量）ときは、開いている間だけ覚える。
// 旧版（ホストを選び直して読み込み直す仕組み）の鍵 pleiad.plusHosts.v1 は、読み書きのときに消す。

import { ROWS_CACHE_KEY } from './rows/sources.mjs';
import { ITEMS_CACHE_KEY } from './items/cache-key.mjs';

const KEY = 'pleiad.plusWindows.v1';
const OLD_KEY = 'pleiad.plusHosts.v1';

function defaultStorage() {
  try { return globalThis.window?.localStorage ?? null; } catch { return null; }
}

/**
 * @param {{ storage?: Pick<Storage, 'getItem'|'setItem'|'removeItem'> | null }} [o]
 */
export function createHostMemory({ storage = defaultStorage() } = {}) {
  let fallback = {};
  let purged = false;
  function purge() {
    if (purged) return;
    purged = true;
    try { storage?.removeItem(OLD_KEY); } catch { /* 消せなくても、旧版の鍵は誰も読まない */ }
  }
  function load() {
    purge();
    if (!storage) return fallback;
    try {
      const value = JSON.parse(storage.getItem(KEY) ?? '{}');
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch { return {}; }
  }
  function save(all) {
    fallback = all;
    try { storage?.setItem(KEY, JSON.stringify(all)); } catch { /* 保存できなくても、開いている間は覚えている */ }
  }
  function entry(all, account, tenant) {
    const byTenant = all[account] && typeof all[account] === 'object' ? all[account] : (all[account] = {});
    const item = byTenant[tenant] && typeof byTenant[tenant] === 'object' ? byTenant[tenant] : (byTenant[tenant] = {});
    if (!Array.isArray(item.approved)) item.approved = [];
    return item;
  }
  function update(account, tenant, change) {
    if (!account || !tenant) return;
    const all = load();
    change(entry(all, account, tenant));
    save(all);
  }
  return {
    /** @returns {{ last?: string, approved: string[], windows?: object }} */
    read(account, tenant) {
      if (!account || !tenant) return { approved: [] };
      const item = load()[account]?.[tenant];
      return { last: typeof item?.last === 'string' ? item.last : undefined,
        approved: Array.isArray(item?.approved) ? item.approved.filter(id => typeof id === 'string') : [],
        windows: item?.windows && typeof item.windows === 'object' && !Array.isArray(item.windows) ? item.windows : undefined };
    },
    /** PC につながった。最後に使った PC にし、許可済みに足す（クラウドのホストは土台なので覚えない） */
    used(account, tenant, host) {
      if (host.kind !== 'pc') return;
      update(account, tenant, item => {
        item.last = host.id;
        if (!item.approved.includes(host.id)) item.approved = [...item.approved, host.id].slice(-20);
      });
    },
    /** PC に断られた（許可が要る・取り消された）。許可済みから外し、最後に使ったホストなら、それも忘れる */
    forget(account, tenant, hostId) {
      update(account, tenant, item => {
        item.approved = item.approved.filter(id => id !== hostId);
        if (item.last === hostId) delete item.last;
      });
    },
    /** 開いている窓の中身を覚える（空なら消す） */
    saveWindows(account, tenant, windows) {
      update(account, tenant, item => {
        if (windows?.windows?.length) item.windows = windows;
        else delete item.windows;
      });
    },
    /** ログアウト。覚えていることと、端末に残した一覧の控えを、すべて消す */
    clear() {
      fallback = {};
      try { for (const key of [KEY, OLD_KEY, ROWS_CACHE_KEY, ITEMS_CACHE_KEY]) storage?.removeItem(key); } catch { /* 消せなくても、次のログインは別のアカウントの欄を読む */ }
    },
  };
}
