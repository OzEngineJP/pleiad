import { relayHost } from '../../remote-parts.mjs';
import { createDataLocation } from './location';
import { createPeers, currentContents, type Peers } from './peers';
import type { Account, DataLocationActions, DataLocationState, ServerLink } from './model';

type State = DataLocationState;
export type PlaceState = Pick<State, 'split' | 'ask' | 'restore' | 'move' | 'dismissed' | 'current' | 'left' | 'previous'>;
type Status = {
  state?: string | null; uid?: string | null; signedIn?: boolean; login?: { phase?: string }; error?: { code?: string };
  account?: { status?: string; billing?: { state?: string; endsAt?: string };
    personalAccess?: { mode?: string; reason?: string; endedAt?: string; readOnlyUntil?: string } };
};
type Inputs = {
  peers?: Peers;
  hostName?(): string;
  hostId?(): string;
  openPc?(id: string): void;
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
    login: expired ? 'expired' : status?.signedIn ? (account?.status === 'disabled' ? 'stopped' : 'in')
      : status?.signedIn === false && status.state && !status.error ? 'none' : 'unknown',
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

function emptyPlus(): PlaceState {
  const current = { kind: 'plus', link: 'ok', name: '', contents: { sessions: 0, channels: 0, bots: 0, pages: 0 },
    activeBots: 0, cloudSessions: 0, otherHostSessions: 0 } as const;
  return { current, left: [], previous: null, dismissed: [], split: null, ask: null, restore: null, move: null };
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
  let browserStatus: Status | null = null;
  const owner = () => plus.status?.signedIn && !input.team() && plus.status.error?.code !== 'relogin'
    && plus.status.account?.status !== 'disabled' ? identity || null : null;
  const peers = input.peers && createPeers(input.peers, owner, paint, refresh, input.report);
  // 同じホストにつないだ別端末には伝えない。保存が禁止された画面でも、開いている間は覚える。
  const hidden = new Set<string>();
  type Notice = State['dismissed'][number];
  const noticeKey = (notice: Notice) => 'pleiad-place:' + JSON.stringify([
    input.device, input.hostId?.(), identity, data?.current.kind, notice, notice === 'split' ? data?.split : null,
  ]);
  function dismissed(notice: Notice) {
    const key = noticeKey(notice);
    if (hidden.has(key)) return true;
    try { return globalThis.localStorage?.getItem(key) === '1'; } catch { return false; }
  }
  const location = createDataLocation({
    startHere: () => run('startHere'),
    logout: () => { void plus.send('plusLogout'); },
    start: request => request.from.startsWith('other:') ? peers?.run('start', request) : run('start', request),
    retry: () => peers?.move ? peers.run('retry') : run('retry'),
    closeMove: () => peers?.move ? peers.run('closeMove') : run('closeMove'),
    decline: () => run('decline'),
    removeLeft: id => id.startsWith('other:') ? peers?.remove(id) : run('removeLeft', { id }),
    deletePrevious: () => run('deletePrevious'),
    dismissNotice(notice) {
      const key = noticeKey(notice);
      hidden.add(key);
      try { globalThis.localStorage?.setItem(key, '1'); } catch { /* この画面だけ */ }
      paint();
    },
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

  let opened = false;
  let browserPc: { name: string; id: string } | null = null;
  function paint() {
    if (!data) return;
    const team = input.team();
    const { current, left } = data;
    const contents = currentContents(data);
    const account = accountOf(browserStatus ?? plus.status, !!login, team);
    const name = input.device === 'phone' ? input.hostName?.() : browserPc?.name;
    const offer = !opened && name && !team && account.login === 'in' && account.plan === 'active'
      && current.kind === 'this-pc' && current.link === 'ok' && !data.split && !data.move && !left.some(item => item.kind === 'plus');
    location.update({
      ...data, move: peers?.move ?? data.move, device: input.device, workspace: team ? 'team' : 'personal',
      account, dismissed: (['split', 'left'] as const).filter(notice =>
        (notice === 'split' ? data?.split : left.some(item => item.kind === 'this-pc')) && dismissed(notice)),
      openPc: offer ? () => {
        opened = true;
        if (browserPc) input.openPc?.(browserPc.id);
        paint();
      } : undefined,
      ask: skipAsk && data.ask === 'plus' ? null : data.ask,
      pc: input.device === 'pc' ? { kind: 'this-pc', name: '' } : name ? { kind: 'pc', name } : null,
      server: connecting ?? serverOf(remote.status),
      // 認証が切れると Plus の接続も外れる。通信障害より先にログインを案内する。
      current: { ...current, ...(browserPc && { kind: 'pc' as const }), contents, link: current.kind === 'plus' && plus.status?.error?.code === 'relogin' ? 'ok' : current.link },
      left: [...left.filter(item => current.kind !== 'this-pc' || item.kind !== 'this-pc'),
        ...(peers?.left() ?? [])],
    });
  }

  const pending = () => ['waiting', 'finishing'].includes(plus.status?.login?.phase ?? '');
  async function run(action: string, args = {}) {
    const ticket = ++sequence;
    clearTimeout(poll);
    try {
      const next = await input.invoke('place.' + action, args);
      if (ticket !== sequence) return;
      data = next;
      if (plus.status?.signedIn && plus.status.account?.status && !pending()) login = null;
      paint();
    } catch (error) {
      if (ticket !== sequence) return;
      if (action !== 'status') input.report(error);
    }
    if (data?.move?.status === 'running') poll = setTimeout(refresh, 1000);
  }
  function refresh() { return input.device === 'browser' ? Promise.resolve() : run('status'); }

  let status = plus.status;
  plus.subscribe(() => {
    if (input.device === 'browser' || status === plus.status) return;
    status = plus.status;
    if (!owner()) peers?.reset();
    if (identity !== status?.uid) {
      peers?.reset();
      identity = status?.uid;
      if (!login) skipAsk = false;
      const hide = data?.current.kind === 'plus' && !status?.signedIn && status?.error?.code !== 'relogin';
      data = null;
      location.reset(!!login);
      if (hide) {
        data = emptyPlus();
        paint();
      }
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
  function browser(status: Status, host: typeof browserPc, state: PlaceState | null) {
    browserStatus = status;
    const local = state && !state.split && !state.move && state.current.link === 'ok'
      && !state.left.some(item => item.kind === 'plus');
    browserPc = local ? host : null;
    data = emptyPlus();
    if (local && host) data.current = { ...state.current, name: host.name };
    paint();
  }
  return { location, refresh, refreshPeers: () => peers?.load(), browser };
}
