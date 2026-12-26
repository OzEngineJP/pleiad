import type { LeftData, Move, MoveRequest } from './model';
import type { PlaceState } from './source';

type Host = {
  id: string; name: string; kind: string; mine?: boolean; shared?: boolean;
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
  connect(id: string): Connection | null;
};
type Row = { data: LeftData; from: string; connection: Connection };

/** 個人の名簿は手元の PC を含まない。古い名簿では mine が無く、共有していないことと接続先の uid で確かめる。 */
function personal(host: Host) {
  return host.kind === 'pc' && host.mine !== false && !host.shared && !host.workspaces?.some(w => w.shared)
    && (host.mine === true || host.workspaces?.some(w => w.shared === false));
}

export function currentContents(state: PlaceState) {
  const contents = { ...state.current.contents };
  if (state.current.kind === 'this-pc') {
    for (const item of state.left) if (item.kind === 'this-pc') {
      for (const key of Object.keys(contents) as (keyof typeof contents)[]) contents[key] += item.contents[key];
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

export function createPeers(peers: Peers, owner: () => string | null, paint: () => void,
  refresh: () => void, report: (error: unknown) => void) {
  const rows = new Map<string, Row>();
  let generation = 0;
  let visible = false;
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
    rows.clear();
    active = move = null;
  }
  async function load() {
    stop();
    const uid = owner(), ticket = generation;
    if (!visible || !uid) return;
    const catalog = await peers.list().catch(() => null);
    if (ticket !== generation || owner() !== uid) return;
    if (!catalog) {
      for (const row of rows.values()) row.data = { ...row.data, online: false };
      return paint();
    }
    const hosts = catalog.workspaceId ? [] : catalog.hosts.filter(personal);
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
        if (connection?.state !== 'ready') {
          if (connection?.state === 'no-access') rows.delete(id);
          else if (old) old.data = { ...old.data, online: false };
          return paint();
        }
        try {
          const account = await connection.request('plus.status');
          if (!valid()) return;
          const state = account.signedIn && account.uid === uid ? await connection.request('place.status', {}) : null;
          if (!valid()) return;
          const pc = state && pcData(state);
          if (!pc) rows.delete(id);
          else rows.set(id, { connection, from: pc.id, data: { id, kind: 'pc', name: host.name,
            contents: pc.contents, stoppedBots: pc.stoppedBots, services: [], online: true } });
        } catch (error) {
          if (!valid()) return;
          const failure = error as { state?: string; noReply?: boolean };
          if (old && (failure.state === 'offline' || failure.noReply)) old.data = { ...old.data, online: false };
          else rows.delete(id);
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
    if (!row || !uid || (request && (!row.data.online || active))) return;
    active = row;
    clearTimeout(timer);
    try {
      const account = await row.connection.request('plus.status');
      if (active !== row || owner() !== uid) return;
      if (!account.signedIn || account.uid !== uid) {
        rows.delete(row.data.id);
        active = move = null;
        return paint();
      }
      if (request && (!rows.get(request.from)?.data.online || row.connection.state !== 'ready')) {
        active = null;
        return paint();
      }
      const result = await row.connection.request('place.' + action, request ? { ...request, from: row.from } : {});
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
    remove(id: string) {
      if (rows.get(id)?.data.online === false) rows.delete(id);
      paint();
    },
    watch() {
      visible = true;
      void load();
      return () => { visible = false; stop(); };
    },
    reset, load, run,
    get move() { return move; },
    left: () => owner() ? Array.from(rows.values(), row => row.data) : [],
  };
}
