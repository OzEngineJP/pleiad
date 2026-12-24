// WSL のホスト（Windows のデスクトップ版の本体の窓だけ。docs/specs/desktop.md）。DOM に触らない。
// main（desktop/wsl-connections.cjs）のディストロの一覧を、ほかのホストと同じ一覧（state.work.remoteHosts の形）へ足す。
// 足した行は作業場所のホストの一覧・脇の絞り込み・検索にそのまま並ぶ。口は hostConnections（desktop/remote-hosts.cjs が WSL へ回す）で張る。
//
//   { name, online, wsl: true, wslState, phase?, failure?, features: {} }
//     wslState: running | stopped | starting | needNode | unknown（main の publicRow）
//     online は中のサーバーが動いているときだけ true。止まっていれば止まったクラウドと同じに、送るときに起こす（web/host-router.mjs）

/** 一覧を読み直す間隔（WSL の外で止めた・起こしたものに追いつく） */
export const WSL_POLL_MS = 30_000;

/** main の行 → remoteHosts の行（hostId → 行） */
export function wslHostRows(list) {
  const out = {};
  for (const row of Array.isArray(list) ? list : []) {
    if (!row || typeof row.hostId !== 'string' || !row.hostId) continue;
    out[row.hostId] = {
      name: String(row.name ?? ''),
      online: row.state === 'running',
      wsl: true,
      wslState: row.state,
      ...(row.phase ? { phase: row.phase } : {}),
      ...(row.failure ? { failure: row.failure } : {}),
      features: {},
    };
  }
  return out;
}

/** running の remoteHosts に WSL の行を足す（同じ ID があれば running の側を残す） */
export function mergeWslHosts(remoteHosts, wslHosts) {
  if (!wslHosts || !Object.keys(wslHosts).length) return remoteHosts;
  return { ...wslHosts, ...(remoteHosts ?? {}) };
}

/**
 * WSL のホストの一覧の持ち手。bridge は window.plyDesktop.wsl（無ければ何もしない）。
 * @param {{ bridge?: { list: Function, onChange?: Function } | null, onChange?: () => void,
 *   setTimer?: typeof setInterval, clearTimer?: typeof clearInterval, pollMs?: number }} o
 */
export function createWslHostList({ bridge = null, onChange = () => {}, setTimer = setInterval, clearTimer = clearInterval, pollMs = WSL_POLL_MS } = {}) {
  let hosts = {};
  let signature = '';
  let disposed = false;
  let pending = null;
  if (!bridge?.list) return { hosts: () => hosts, has: () => false, refresh: async () => hosts, dispose() {} };

  async function refresh() {
    if (disposed) return hosts;
    if (pending) return pending;
    pending = (async () => {
      let reply = null;
      try { reply = await bridge.list(); } catch { reply = null; }
      if (disposed) return hosts;
      // 読めなかったときは前の一覧を残す（WSL が使えない PC は ok: false の wsl-unavailable で空のまま）
      if (reply?.ok === true) {
        const next = wslHostRows(reply.hosts);
        const nextSignature = JSON.stringify(next);
        if (nextSignature !== signature) {
          hosts = next;
          signature = nextSignature;
          onChange();
        }
      } else if (reply?.code === 'wsl-unavailable' && signature) {
        hosts = {};
        signature = '';
        onChange();
      }
      return hosts;
    })().finally(() => { pending = null; });
    return pending;
  }

  const offChange = bridge.onChange?.(() => { void refresh(); }) ?? null;
  // wait: WSL の外での起動・停止に追いつく読み直し（main は変わったときにも知らせる）
  const timer = setTimer(() => { void refresh(); }, pollMs);
  void refresh();

  return {
    /** hostId → 行 */
    hosts: () => hosts,
    /** WSL のホストか */
    has: hostId => Boolean(hostId && hosts[hostId]),
    refresh,
    dispose() {
      disposed = true;
      clearTimer(timer);
      offChange?.();
    },
  };
}

/** 止まった WSL の会話の行の控えの鍵（ホストごと。この端末の localStorage） */
const ROW_SNAPSHOT_PREFIX = 'pleiad-wsl-rows:';

/**
 * 止まった WSL のディストロの会話の行の控え（web/remote-session-lists.mjs の snapshot）。止まったままでは一覧を読めないので、
 * 最後に読めた行を出す（再起動の後も脇から消えない）。WSL のホストの分だけ書く
 * @param {(hostId: string) => boolean} isWsl
 */
export function wslRowSnapshot(isWsl, storage = globalThis.localStorage) {
  return {
    load(hostId) {
      if (!isWsl(hostId)) return null;
      try { const rows = JSON.parse(storage?.getItem(ROW_SNAPSHOT_PREFIX + hostId) ?? 'null'); return Array.isArray(rows) ? rows : null; } catch { return null; }
    },
    save(hostId, rows) {
      if (!isWsl(hostId)) return;
      try { storage?.setItem(ROW_SNAPSHOT_PREFIX + hostId, JSON.stringify(rows)); } catch { /* 容量が無ければ控えない（止まっている間に出ないだけ） */ }
    },
  };
}
