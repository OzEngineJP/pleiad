import { relayHost } from '../../remote-parts.mjs';
import { createDataLocation } from './location';
import { createPeers, currentContents, type Peers } from './peers';
import type { Account, DataLocationActions, DataLocationState, ServerLink } from './model';

type State = DataLocationState;
export type PlaceState = Pick<State, 'unreadable' | 'split' | 'ask' | 'restore' | 'move' | 'dismissed' | 'current' | 'left' | 'previous'> & {
  serverId?: string | null; checkServer?: boolean; outdated?: boolean;
};
type Status = {
  uid?: string | null; signedIn?: boolean; login?: { phase?: string }; error?: { code?: string };
  account?: { status?: string; billing?: { state?: string; endsAt?: string };
    personalAccess?: { mode?: string; reason?: string; endedAt?: string; readOnlyUntil?: string } };
};
type Inputs = {
  peers?: Peers;
  invoke(op: string, args?: object): Promise<PlaceState>;
  device: State['device'];
  team(): string;
  plus: { readonly status: Status | null; send(command: string): Promise<{ started?: boolean } | void>; subscribe(fn: () => void): unknown };
  remote: {
    readonly status: { relayUrl?: string; connection?: { state?: string } } | null;
    saveRelay(patch: { relayUrl: string; enrollSecret: string }): Promise<boolean>;
    refresh(): unknown;
    subscribe(fn: () => void): unknown;
  };
  openLink: DataLocationActions['openLink'];
  report(error: unknown): void;
};

function accountOf(status: Status | null, waiting: boolean, team: string): Account {
  const account = status?.account;
  const billing = account?.billing;
  const access = account?.personalAccess;
  const grace = access?.mode === 'read_only';
  const ended = access?.mode === 'blocked' && access.reason !== 'never_used';
  const expired = status?.error?.code === 'relogin';
  return {
    login: expired ? 'expired' : !status?.signedIn ? 'none' : account?.status === 'disabled' ? 'stopped' : 'in',
    loggingIn: waiting,
    plan: grace ? 'grace' : ended ? 'ended' : account?.status === 'plus' && billing?.state !== 'invited' ? 'active' : 'none',
    paymentFailed: !grace && !ended && (billing?.state === 'past_due' || access?.reason === 'payment_failed'),
    endsAt: grace || ended ? access?.endedAt ?? billing?.endsAt ?? null : billing?.state === 'canceling' ? billing.endsAt ?? null : null,
    readableUntil: grace ? access.readOnlyUntil ?? null : null, team,
  };
}

function serverOf(status: Inputs['remote']['status']): ServerLink | null {
  if (!status?.relayUrl) return null;
  const state = status.connection?.state;
  return { name: relayHost(status.relayUrl), status: state === 'connected' ? 'connected'
    : state === 'connecting' ? 'connecting' : 'unreachable' };
}

/** place.status はこの人の分だけを返す。閉じた控えは previous 専用で、left に混ぜない。 */
export function createLocationSource(input: Inputs) {
  const { plus, remote } = input;
  let data: PlaceState | null = null;
  let sequence = 0;
  let poll: ReturnType<typeof setTimeout> | undefined;
  let login: { ask: boolean } | null = null;
  let skipAsk = false;
  let connecting: ServerLink | null = null;
  let identity = plus.status?.uid;
  let batch: (() => Promise<void>) | undefined;
  let adding = false;
  const owner = () => !input.team() && plus.status?.signedIn === false && !identity && data?.serverId ? '' : plus.status?.signedIn && !input.team() && plus.status.error?.code !== 'relogin'
    && plus.status.account?.status !== 'disabled' ? identity || null : null;
  const peers = input.peers && createPeers(input.peers, owner, () => data?.serverId ?? null, () => data?.current.kind === 'server', paint, refresh, input.report);
  const location = createDataLocation({
    start(request) {
      if (request.from.startsWith('other:')) return peers?.run('start', request);
      batch = request.kind === 'merge' ? peers?.prepare(request.to) : undefined;
      return run('start', request);
    },
    retry: () => peers?.move ? peers.run('retry') : run('retry'),
    closeMove: () => peers?.move ? peers.run('closeMove') : run('closeMove'),
    decline: () => run('decline', location.getSnapshot().state?.split === 'server' ? { merge: true } : {}),
    removeLeft: id => id.startsWith('other:') ? peers?.remove(id) : run('removeLeft', { id }),
    deletePrevious: () => run('deletePrevious'),
    dismissNotice: notice => run('dismiss', { notice }),
    check() { connecting = null; void remote.refresh(); void refresh(); },
    login(options) {
      login = options;
      skipAsk = !options.ask;
      paint();
      void plus.send('plusLogin').then(result => {
        if (login === options && !result?.started && !plus.status?.signedIn && !pending()) {
          login = null;
          paint();
        }
      });
    },
    cancelLogin() { login = null; paint(); void plus.send('plusLoginCancel'); },
    async connectServer({ url, code }) {
      const name = relayHost(url);
      connecting = { status: 'connecting', name };
      paint();
      const ok = await remote.saveRelay({ relayUrl: url, enrollSecret: code });
      connecting = ok ? null : { status: 'unreachable', name };
      await refresh();
    },
    openLink: input.openLink,
  }, peers?.watch);

  function paint() {
    if (!data) return;
    const team = input.team();
    const { current, left } = data;
    const contents = currentContents(data);
    const split = data.checkServer && peers?.paired ? 'server' : data.split;
    const waiting = data.checkServer && peers && peers.paired === null;
    const server = connecting ?? serverOf(remote.status);
    const move = data.move;
    location.update({
      ...data, split, move: adding && move ? { ...move, status: 'running' } : peers?.move ?? move, device: input.device, workspace: team ? 'team' : 'personal',
      account: accountOf(plus.status, !!login, team),
      ask: waiting || (skipAsk && data.ask === 'plus') || (data.outdated && !split) ? null : data.ask,
      pc: input.device === 'pc' ? { kind: 'this-pc', name: '' } : null,
      server: data.outdated && server ? { ...server, status: 'outdated', requiredVersion: '0.49.5' } : server,
      current: { ...current, contents, otherHostSessions: current.kind === 'server' && current.id === data.serverId
        ? peers?.otherSessions ?? null : current.otherHostSessions },
      left: [...left.filter(item => current.kind !== 'this-pc' || item.kind !== 'this-pc'),
        ...(peers?.left() ?? [])],
    });
  }

  const pending = () => ['waiting', 'finishing'].includes(plus.status?.login?.phase ?? '');
  async function run(action: string, args = {}): Promise<void> {
    const ticket = ++sequence;
    clearTimeout(poll);
    try {
      const next = await input.invoke('place.' + action, args);
      if (ticket !== sequence) return;
      const changingServer = data?.serverId !== next.serverId;
      const changedPlace = data?.current.id !== next.current.id;
      if (changingServer) peers?.reset();
      data = next;
      const checking = !!(data.split || data.checkServer || batch || adding);
      peers?.check(checking);
      if (!checking && (changingServer || changedPlace)) void peers?.load();
      if (batch && next.move?.kind === 'merge' && next.move.status === 'done') {
        const send = batch;
        batch = undefined;
        adding = true;
        paint();
        try { await send(); } finally { adding = false; }
        return refresh();
      }
      if (!next.move) batch = undefined;
      if (plus.status?.signedIn && plus.status.account?.status && !pending()) login = null;
      paint();
    } catch (error) {
      if (ticket !== sequence) return;
      if (action !== 'status') input.report(error);
    }
    if (data?.move?.status === 'running') poll = setTimeout(refresh, 1000);
    else if (data?.unreadable?.length) poll = setTimeout(refresh, 10000);
  }
  function refresh() { return run('status'); }

  let status = plus.status;
  plus.subscribe(() => {
    if (status === plus.status) return;
    status = plus.status;
    if (owner() === null) peers?.reset();
    if (identity !== status?.uid) {
      peers?.reset();
      batch = undefined;
      identity = status?.uid;
      if (!login) skipAsk = false;
      data = null;
      location.reset(!!login);
    }
    if (!status?.signedIn && !pending()) login = null;
    void peers?.load();
    void refresh();
  });
  let server = serverOf(remote.status);
  remote.subscribe(() => {
    const next = serverOf(remote.status);
    if (server?.name === next?.name && server?.status === next?.status) return;
    server = next;
    if (!connecting) void refresh();
  });
  return { location, refresh, refreshPeers: () => peers?.load() };
}
