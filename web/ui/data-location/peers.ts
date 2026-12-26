import { readPlaceStatus } from './status.mjs';
import type { LeftData, Move, MoveRequest } from './model';
import type { PlaceState } from './source';

type ServerRows = {
  list(target: string): Promise<{ selected: boolean; via: string; key: string; hostIds?: string[] }[]>;
  call(key: string, method: 'list', args: { cursor: string | null; limit: number }): Promise<{
    ok: boolean; result?: { rows: { hostId: string }[]; next: string | null };
  }>;
};
type Desktop = {
  rowStores: ServerRows;
  hosts: { list(): Promise<{ hosts: { via: string; cloud?: boolean; hostId: string; name: string }[] }> };
};

async function pairedHosts(desktop: Desktop, target: string, here: string) {
  const store = (await desktop.rowStores.list(target)).find(row => row.via === 'own' && row.selected);
  if (!store?.hostIds) return null;
  const { hosts } = await desktop.hosts.list();
  const ids = new Set(store.hostIds);
  const pcs: Host[] = hosts.filter(h => h.via === 'own' && !h.cloud && ids.has(h.hostId) && h.hostId !== here)
    .map(h => ({ kind: 'pc', id: h.hostId, name: h.name, mine: true }));
  return { key: store.key, pcs };
}

/** 端末にペアリングした本人の PC に限る。途中のページで失敗したら部分的な数も出さない。 */
async function countOthers(rows: ServerRows, key: string, pcs: Host[]) {
  const ids = new Set(pcs.map(pc => pc.id));
  let count = 0, cursor: string | null = null;
  do {
    const page = await rows.call(key, 'list', { cursor, limit: 5000 });
    if (!page.ok || !page.result) return null;
    for (const row of page.result.rows) if (ids.has(row.hostId)) count++;
    cursor = page.result.next;
  } while (cursor);
  return count;
}

type Host = {
  id: string; name: string; kind: string; status?: string; mine?: boolean; shared?: boolean;
  workspaces?: { shared: boolean }[];
};
type Connection = {
  state: string;
  onState(fn: () => void): () => void;
  subscribe?(fn: (frame: { event?: { type: string } }) => void): () => void;
  request(op: 'plus.status'): Promise<{ signedIn: boolean; uid?: string }>;
  request(op: string, args: object): Promise<PlaceState>;
};
export type Peers = {
  list(): Promise<{ workspaceId?: string; hosts: Host[] }>;
  desktop?: Desktop | null;
  here?(): string | null;
  connect(id: string): Connection | null;
};
type Row = { data: LeftData; source: string; from: string; connection: Connection };

/** 個人の名簿は手元の PC を含まない。古い名簿では mine が無く、共有していないことと接続先の uid で確かめる。 */
function personal(host: Host) {
  return host.kind === 'pc' && (host.mine === true || (host.mine === undefined && !host.shared
    && !host.workspaces?.some(w => w.shared) && host.workspaces?.some(w => w.shared === false)));
}

export function currentContents(state: PlaceState) {
  const contents = { ...state.current.contents };
  if (state.current.kind === 'this-pc') {
    for (const item of state.left) if (item.kind === 'this-pc') {
      for (const key of Object.keys(item.contents) as (keyof typeof contents)[]) contents[key] = (contents[key] ?? 0) + (item.contents[key] ?? 0);
    }
  }
  return contents;
}

function pcData(state: PlaceState) {
  const local = state.left.find(item => item.kind === 'this-pc');
  if (state.current.kind !== 'this-pc') return local;
  const contents = currentContents(state);
  return Object.values(contents).some(Boolean) ? { contents, id: 'current', stoppedBots: local?.stoppedBots ?? 0 } : null;
}

export function createPeers(peers: Peers, owner: () => string | null, server: () => string | null, onServer: () => boolean, paint: () => void,
  refresh: () => void, report: (error: unknown) => void) {
  const rows = new Map<string, Row>();
  // まだ一度も中身を読めていない PC。本人の名簿にある名前だけを使う。
  const offline = new Map<string, LeftData>();
  const checked = new Set<string>();
  let generation = 0;
  let visible = false;
  let checking = false;
  let otherSessions: number | null = null;
  let paired: boolean | null = null;
  const matches = (uid: string | null, account: { signedIn: boolean; uid?: string }) =>
    uid === '' ? account.signedIn === false && !account.uid : account.signedIn && account.uid === uid;
  const off: (() => void)[] = [];
  let active: Row | null = null;
  let move: Move | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function stop() {
    generation++;
    off.splice(0).forEach(dispose => dispose());
  }
  function reset() {
    stop();
    clearTimeout(timer);
    paired = null;
    otherSessions = null;
    checking = false;
    offline.clear();
    checked.clear();
    rows.clear();
    active = move = null;
  }
  async function load() {
    stop();
    const uid = owner(), ticket = generation;
    if ((!visible && !checking) || uid === null) return;
    const target = server();
    const here = peers.here?.();
    const [catalog, store] = await Promise.all([
      uid ? peers.list().catch(() => null) : { hosts: [] as Host[], workspaceId: undefined },
      target && here && peers.desktop ? pairedHosts(peers.desktop, target, here).catch(() => null) : null,
    ]);
    if (ticket !== generation || owner() !== uid) return;
    const others = new Set(catalog?.hosts.filter(host => host.mine === false).map(host => host.id));
    const own = store?.pcs.filter(host => !others.has(host.id)) ?? [];
    paired = own.length > 0;
    otherSessions = null;
    if (visible && onServer() && store && peers.desktop && own.length) {
      void countOthers(peers.desktop.rowStores, store.key, own).catch(() => null).then(count => {
        if (ticket !== generation || owner() !== uid || target !== server()) return;
        otherSessions = count;
        paint();
      });
    }
    if (!catalog && !own.length) {
      for (const row of rows.values()) row.data = { ...row.data, online: false };
      return paint();
    }
    const hosts = Array.from(new Map([...own, ...(catalog?.workspaceId ? [] : catalog?.hosts ?? [])]
      .filter(personal).map(host => [host.id, host])).values());
    offline.clear();
    for (const id of rows.keys()) if (!hosts.some(h => key(h) === id)) rows.delete(id);
    paint();
    for (const host of hosts) {
      const id = key(host);
      const connection = peers.connect(host.id);
      let version = 0;
      async function read() {
        const attempt = ++version;
        const valid = () => ticket === generation && attempt === version && owner() === uid;
        const old = rows.get(id);
        const disconnected = () => {
          if (old) old.data = { ...old.data, online: false };
          else if (host.mine === true && !checked.has(id)) offline.set(id, { id, name: host.name, kind: 'pc',
            online: false, unknown: true, stoppedBots: 0, contents: { sessions: 0, channels: 0, bots: 0, pages: 0 } });
        };
        if (connection?.state !== 'ready') {
          if (connection?.state === 'no-access') { rows.delete(id); offline.delete(id); }
          else if (!connection || connection.state === 'offline' || host.status === 'offline' || old) disconnected();
          return paint();
        }
        try {
          const account = await connection.request('plus.status');
          if (!valid()) return;
          const state = matches(uid, account) ? await readPlaceStatus((page: object) => connection.request('place.status', page)) : null;
          if (!valid()) return;
          checked.add(id);
          offline.delete(id);
          const pc = state && pcData(state);
          if (!pc) rows.delete(id);
          else rows.set(id, { connection, source: pc.id === 'current' ? state?.current.id ?? 'pc' : pc.id, from: pc.id, data: { id, kind: 'pc', name: host.name,
            contents: pc.contents, stoppedBots: pc.stoppedBots, online: true } });
        } catch (error) {
          if (!valid()) return;
          const failure = error as { state?: string; noReply?: boolean };
          if (failure.state === 'offline' || failure.noReply) disconnected();
          else { rows.delete(id); offline.delete(id); }
        }
        paint();
      }
      if (connection) off.push(connection.onState(read));
      if (connection?.subscribe) off.push(connection.subscribe(({ event }) => {
        if (event?.type === 'plusStatus') {
          rows.delete(id);
          paint();
          void read();
        } else if (event?.type === 'placeChanged') void read();
      }));
      void read();
    }
  }
  function key(host: Host) { return 'other:' + host.id; }

  // 移行元の PC の進み具合だけを重ね、手元の保存先や前の控えは置き換えない。
  async function run(action: string, request?: MoveRequest) {
    const row = request ? rows.get(request.from) : active;
    const uid = owner();
    if (!row || uid === null || (request && (!row.data.online || active))) return;
    active = row;
    clearTimeout(timer);
    try {
      const account = await row.connection.request('plus.status');
      if (active !== row || owner() !== uid) return;
      if (!matches(uid, account)) {
        rows.delete(row.data.id);
        active = move = null;
        return paint();
      }
      if (request && (!rows.get(request.from)?.data.online || row.connection.state !== 'ready')) {
        active = null;
        return paint();
      }
      const dest = request?.to === 'server' ? server() : request?.to === 'plus' && uid ? 'plus:' + uid : null;
      const peer = dest && { uid: uid || null, dest, source: row.source };
      if (request && !peer) { active = null; return; }
      const result: PlaceState = action === 'status' ? await readPlaceStatus((page: object) => row.connection.request('place.status', page))
        : await row.connection.request('place.' + action, request ? { ...request, from: row.from, peer } : {});
      if (active !== row || owner() !== uid) return;
      move = result.move && { ...result.move, from: { kind: 'pc', name: row.data.name } };
      if (move?.status === 'running') timer = setTimeout(() => void run('status'), 1000);
      else {
        if (move?.status === 'done') rows.delete(row.data.id);
        if (!move) active = null;
        refresh();
      }
    } catch (error) {
      if (active !== row || owner() !== uid) return;
      if (move) move = { ...move, status: 'failed', failure: 'unreachable' };
      else active = null;
      report(error);
    }
    paint();
  }
  return {
    get otherSessions() { return otherSessions; },
    get paired() { return paired; },
    check(value: boolean) {
      if (checking === value) return;
      checking = value;
      if (checking) void load();
      else if (!visible) stop();
    },
    // 押した後でつながった PC を含めない。手元が済んでから、行き先への書き込みを 1 台ずつ待つ。
    prepare(to: MoveRequest['to']) {
      const uid = owner(), dest = to === 'plus' ? 'plus:' + uid : server();
      const selected = [...rows.values()].filter(row => row.data.online);
      return async () => {
        if (uid === null || !dest) return;
        for (const row of selected) {
          const valid = () => owner() === uid && (to !== 'server' || dest === server()) && row.connection.state === 'ready';
          if (!valid() || !rows.get(row.data.id)?.data.online) continue;
          try {
            const account = await row.connection.request('plus.status');
            if (!valid() || !matches(uid, account)) continue;
            const peer = { uid: uid || null, source: row.source, dest };
            let result = await row.connection.request('place.start', { kind: 'add', from: row.from, to, peer });
            while (valid() && result.move?.status === 'running' && !result.move.startedOn) {
              await new Promise(resolve => setTimeout(resolve, 1000));
              if (!valid()) break;
              result = await row.connection.request('place.status', {});
            }
            if (valid() && result.move?.status === 'done' && result.move.to.kind === to) rows.delete(row.data.id);
          } catch { /* 未移行の行からやり直せる */ }
        }
      };
    },
    remove(id: string) {
      if (offline.delete(id)) checked.add(id);
      if (rows.get(id)?.data.online === false) rows.delete(id);
      paint();
    },
    watch() {
      visible = true;
      void load();
      return () => { visible = false; if (!checking) stop(); };
    },
    reset, load, run,
    get move() { return move; },
    left: () => owner() !== null ? [...Array.from(rows.values(), row => row.data), ...offline.values()] : [],
  };
}
