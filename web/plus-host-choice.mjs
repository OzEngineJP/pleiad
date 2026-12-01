// Plus のブラウザーが、どのホストにつなぐか（web/plus-host-transport.mjs の catalog が使う）。
//
// 選ぶ順（明示の選び直し・クラウドの確認からの戻りは、この順より先）:
//   1. このブラウザーで最後に使ったホスト（まだ使える場合）
//   2. このブラウザーをもう許可している PC で、起動中のもの
//   3. 自分のクラウドのホスト（止まっていれば、起動して待つ。起動できないアカウントは飛ばす）
//   4. まだ許可していない PC（つなぐと「PC に許可を頼む」の案内が出る）
//   5. 版が古い PC（「この PC の Pleiad を更新してください」の案内が出る）
//
// PC がこのブラウザーを許可したかは、PC の側にしか無い（Plus も知らない）。そこでブラウザーは、つながった PC を
// 「許可済み」と覚え、断られた（許可が要る・取り消された）PC を外す。覚えるのは、アカウントとワークスペースごと。

const KEY = 'pleiad.plusHosts.v1';

/** 起動中で、このブラウザーで開ける版の PC */
const usablePc = host => host.kind === 'pc' && host.status === 'ready' && !host.updateRequired;

/**
 * 最初につなぐホストを選ぶ。選べるものが無ければ undefined
 * @param {{ id: string, kind: 'pc'|'cloud', status: string, updateRequired?: boolean }[]} hosts
 * @param {{ preferred?: string, last?: string, approved?: Iterable<string>, cloudEnabled?: boolean }} [memory]
 */
export function chooseHost(hosts, { preferred, last, approved = [], cloudEnabled = false } = {}) {
  const allowed = new Set(approved);
  // 止まっているクラウドは、起動できるアカウントでだけ「使える」（起動できないなら、許可していない PC を先に試す）
  const usableCloud = host => host.kind === 'cloud' && (host.status !== 'offline' || cloudEnabled);
  const usable = host => usablePc(host) || usableCloud(host);
  const pick = id => id ? hosts.find(host => host.id === id && usable(host)) : undefined;
  return pick(preferred) ?? pick(last)
    ?? hosts.find(host => usablePc(host) && allowed.has(host.id))
    ?? hosts.find(usableCloud)
    ?? hosts.find(usablePc)
    ?? hosts.find(host => host.kind === 'pc' && host.status === 'ready')
    ?? hosts.find(host => host.kind === 'cloud')
    ?? hosts[0];
}

function defaultStorage() {
  try { return globalThis.window?.localStorage ?? null; } catch { return null; }
}

/**
 * ブラウザーが覚えている、ホストの使い方（最後に使ったホスト・許可済みの PC・選び直したホスト）。
 * 保存できない（プライベートの窓・容量）ときは、開いている間だけ覚える。
 * @param {{ storage?: Pick<Storage, 'getItem'|'setItem'|'removeItem'> | null }} [o]
 */
export function createHostMemory({ storage = defaultStorage() } = {}) {
  let fallback = {};
  function load() {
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
    /** @returns {{ last?: string, approved: string[], chosen?: string }} */
    read(account, tenant) {
      if (!account || !tenant) return { approved: [] };
      const item = load()[account]?.[tenant];
      return { last: typeof item?.last === 'string' ? item.last : undefined,
        approved: Array.isArray(item?.approved) ? item.approved.filter(id => typeof id === 'string') : [],
        chosen: typeof item?.chosen === 'string' ? item.chosen : undefined };
    },
    /** つながった。最後に使ったホストにし、PC なら許可済みに足す */
    used(account, tenant, host) {
      update(account, tenant, item => {
        item.last = host.id;
        if (host.kind === 'pc' && !item.approved.includes(host.id)) item.approved = [...item.approved, host.id].slice(-20);
      });
    },
    /** PC に断られた（許可が要る・取り消された）。許可済みから外し、最後に使ったホストなら、それも忘れる */
    forget(account, tenant, hostId) {
      update(account, tenant, item => {
        item.approved = item.approved.filter(id => id !== hostId);
        if (item.last === hostId) delete item.last;
      });
    },
    /** 画面で選び直した。次に開いたとき（読み込み直し）に 1 回だけ、選ぶ順より先にそのホストへつなぐ */
    choose(account, tenant, hostId) {
      update(account, tenant, item => { item.chosen = hostId; });
    },
    /** 選び直しを使った（1 回だけ） */
    take(account, tenant) {
      const { chosen } = this.read(account, tenant);
      if (chosen) update(account, tenant, item => { delete item.chosen; });
      return chosen;
    },
    /** ログアウト。覚えていることを、すべて忘れる */
    clear() {
      fallback = {};
      try { storage?.removeItem(KEY); } catch { /* 消せなくても、次のログインは別のアカウントの欄を読む */ }
    },
  };
}
