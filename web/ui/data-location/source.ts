import { readPlaceStatus } from './status.mjs';
import { relayHost } from '../../remote-parts.mjs';
import { t } from '../../i18n.mjs';
import { graceNotice } from './parts';
import { personalPlan, personalWriteBlock } from '../../plus-profile.mjs';
import { createDataLocation } from './location';
import { createPeers, currentContents, type Peers } from './peers';
import type { Account, DataLocationActions, DataLocationState, ServerLink } from './model';

type State = DataLocationState;
export type PlaceState = Pick<State, 'unreadable' | 'split' | 'ask' | 'restore' | 'move' | 'current' | 'left' | 'previous'> & {
  serverId?: string | null; checkServer?: boolean; outdated?: boolean;
};
type Status = {
  state?: string | null; loginKnown?: boolean; uid?: string | null; signedIn?: boolean; reachable?: boolean; login?: { phase?: string; abandoned?: boolean }; error?: { code?: string };
  account?: { status?: string; plan?: { id?: string; name?: string } | null; billing?: { state?: string; endsAt?: string };
    personalAccess?: { mode?: string; reason?: string; endedAt?: string; readOnlyUntil?: string } };
};
type Inputs = {
  peers?: Peers;
  otherRows?(): { countOthers(target: string): number | null; subscribe(fn: () => void): () => void } | undefined;
  sendNotice?(notice: { id: string; title: string; text: string; actionLabel: string; action: string; run(): void; secondary?: { label: string; run(): void } } | null): void;
  hostName?(): string;
  hostId?(): string;
  openPc?(id: string): void;
  invoke(op: string, args?: object): Promise<PlaceState>;
  device: State['device'];
  team(): string;
  plus: {
    readonly status: Status | null; send(command: string): Promise<{ started?: boolean } | void>; subscribe(fn: () => void): unknown;
    /** message は直前の send が断られた理由（設定の Plus の欄が出す文） */
    getSnapshot(): { message: string };
  };
  remote: {
    readonly status: { relayUrl?: string; connection?: { state?: string } } | null;
    saveRelay(patch: { relayUrl: string; enrollSecret: string }): Promise<boolean>;
    refresh(): unknown;
    subscribe(fn: () => void): unknown;
  };
  openLink: DataLocationActions['openLink'];
  report(error: unknown): void;
};

function accountOf(status: Status | null, waiting: boolean, team: string, pressed: boolean): Account {
  const account = status?.account;
  const billing = account?.billing;
  const access = account?.personalAccess;
  const plan = personalPlan(account);
  const grace = plan === 'grace', ended = plan === 'ended';
  const expired = status?.error?.code === 'relogin';
  return {
    login: status?.loginKnown === false ? 'unknown' : expired ? 'expired' : status?.signedIn ? (account?.status === 'disabled' ? 'stopped' : 'in')
      // 保存の失敗は、この画面で［ログイン］を押した後ならログアウトのまま。入口を残して理由を出す
      : status?.signedIn === false && status.state && (!status.error || (pressed && status.error.code === 'save_failed')) ? 'none' : 'unknown',
    loggingIn: waiting,
    plan,
    paymentFailed: !ended && (access?.reason === 'payment_failed' || (!grace && billing?.state === 'past_due')),
    endsAt: grace || ended ? access?.endedAt ?? billing?.endsAt ?? null : billing?.state === 'canceling' ? billing.endsAt ?? null : null,
    readableUntil: grace ? access?.readOnlyUntil ?? null : null, team,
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
  return { current, left: [], previous: null, split: null, ask: null, restore: null, move: null };
}

/** place.status はこの人の分だけを返す。閉じた控えは previous 専用で、left に混ぜない。 */
export function createLocationSource(input: Inputs) {
  const { plus, remote } = input;
  let data: PlaceState | null = null;
  let sequence = 0;
  let poll: ReturnType<typeof setTimeout> | undefined;
  let login: { ask: boolean } | null = null;
  let skipAsk = false;
  // 押した［ログイン］の結果待ちと、失敗した時の理由
  let press = 0;
  let awaiting = false;
  let loginError = '';
  let connecting: ServerLink | null = null;
  let identity = plus.status?.uid;
  let batch: (() => Promise<void>) | undefined;
  let announcePlace = false;
  let adding = false;
  let browserStatus: Status | null = null;
  function owner() {
    const team = input.team();
    if (team) return null;
    const { login } = accountOf(plus.status, false, team, press > 0);
    if (login === 'none' && !identity && data?.serverId) return '';
    return login === 'in' ? identity || null : null;
  }
  const peers = input.peers && createPeers(input.peers, owner, () => data?.serverId ?? null, paint, refresh, input.report);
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
    startHere: () => { loginError = ''; return run('startHere'); },
    logout: () => { void plus.send('plusLogout'); },
    start(request) {
      if (request.from.startsWith('other:')) return peers?.run('start', request);
      batch = request.kind === 'merge' ? peers?.prepare(request.to) : undefined;
      return run('start', request);
    },
    retry: () => peers?.move ? peers.run('retry') : run('retry'),
    cancelMove: () => peers?.move ? peers.run('cancelMove') : run('cancelMove'),
    closeMove: () => peers?.move ? peers.run('closeMove') : run('closeMove'),
    decline: () => run('decline', location.getSnapshot().state?.split === 'server' ? { merge: true } : {}),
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
      loginError = '';
      awaiting = true;
      const mine = ++press;
      paint();
      void plus.send('plusLogin').then(result => {
        // 始まる前に断られた（メンテナンス中・更新が必要・つながらない）
        if (mine !== press || result?.started || pending()) return;
        awaiting = false;
        login = null;
        loginError = plus.getSnapshot().message;
        paint();
      });
    },
    cancelLogin() { press++; awaiting = false; login = null; paint(); void plus.send('plusLoginCancel'); },
    async connectServer({ url, code }) {
      const name = relayHost(url);
      const attempt: ServerLink = { status: 'connecting', name };
      connecting = attempt;
      paint();
      const ok = await remote.saveRelay({ relayUrl: url, enrollSecret: code });
      if (connecting !== attempt) return;
      connecting = ok ? null : { status: 'unreachable', name };
      await refresh();
    },
    openLink: input.openLink,
  }, peers?.watch, watchReturn);

  let returning = false;
  function watchReturn() {
    const off = input.otherRows?.()?.subscribe(paint);
    returning = true;
    void refresh();
    return () => { returning = false; off?.(); };
  }

  let opened = false;
  let browserPc: { name: string; id: string } | null = null;
  function paint() {
    if (!data) return;
    const team = input.team();
    const { current, left } = data;
    const contents = currentContents(data);
    const split = data.checkServer && peers?.paired ? 'server' : data.split;
    const waiting = data.checkServer && peers && peers.paired === null;
    const server = connecting ?? serverOf(remote.status);
    const move = data.move;
    const account = { ...accountOf(browserStatus ?? plus.status, !!login, team, press > 0), ...(loginError && { loginError }) };
    const name = input.device === 'phone' ? input.hostName?.() : browserPc?.name;
    const offer = !opened && name && !team && account.login === 'in' && account.plan === 'active'
      && current.kind === 'this-pc' && current.link === 'ok' && !split && !waiting && !data.move && !left.some(item => item.kind === 'plus');
    location.update({
      ...data, split, move: adding && move ? { ...move, status: 'running' } : peers?.move ?? move, device: input.device, workspace: team ? 'team' : 'personal',
      account, dismissed: (['split', 'left'] as const).filter(notice =>
        (notice === 'split' ? split : left.some(item => item.kind === 'this-pc')) && dismissed(notice)),
      openPc: offer ? () => {
        opened = true;
        if (browserPc) input.openPc?.(browserPc.id);
        paint();
      } : undefined,
      ask: waiting || (skipAsk && data.ask === 'plus') || (data.outdated && !split) ? null : data.ask,
      pc: input.device === 'pc' ? { kind: 'this-pc', name: '' } : name ? { kind: 'pc', name } : null,
      server: data.outdated && server ? { ...server, status: 'outdated', requiredVersion: '0.49.5' } : server,
      // 認証が切れると Plus の接続も外れる。通信障害より先にログインを案内する。
      current: { ...current, ...(browserPc && { kind: 'pc' as const }), contents, link: current.kind === 'plus' && plus.status?.error?.code === 'relogin' ? 'ok' : current.link,

        otherHostSessions: current.kind === 'server'
          ? (current.id ? input.otherRows?.()?.countOthers(current.id) ?? null : null) : current.otherHostSessions },
      left: [...left.filter(item => current.kind !== 'this-pc' || item.kind !== 'this-pc'),
        ...(peers?.left() ?? [])],
    });
    const state = location.getSnapshot().state!;
    const id = !team && personalWriteBlock(state.current.kind, account.login === 'expired', account.plan);
    input.sendNotice?.(!id ? null : id === 'placeExpired' ? {
      id, title: t('app.hostNotice.placeExpired.body'), text: '',
      action: 'login', actionLabel: t('dataLocation.action.login'), run: () => location.actions.login({ ask: false }),
    } : {
      ...graceNotice(state, location),
      title: account.paymentFailed ? t('dataLocation.notice.paymentReadOnly') : t('dataLocation.notice.personalReadOnly'),
    });
  }

  const pending = () => ['waiting', 'finishing'].includes(plus.status?.login?.phase ?? '');
  async function run(action: string, args = {}): Promise<void> {
    const ticket = ++sequence;
    clearTimeout(poll);
    try {
      const next: PlaceState = action === 'status' ? await readPlaceStatus((page: object) => input.invoke('place.status', page))
        : await input.invoke('place.' + action, args);
      if (ticket !== sequence) return;
      const changingServer = data?.serverId !== next.serverId;
      const changedPlace = data?.current.id !== next.current.id;
      if (changingServer) peers?.reset();
      const reconnected = data?.current.link !== 'ok' && next.current.link === 'ok';
      const announce = announcePlace;
      announcePlace = false;
      data = next;
      if (changedPlace || reconnected || announce) window.dispatchEvent(new Event('pleiad:place-changed'));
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
      if (plus.status?.signedIn && !pending()) {
        if (plus.status.account?.status) login = null;
        // 読み取りに失敗すると契約は分からないまま。待つ窓と下の選択の窓を閉じ、設定の「読み込めませんでした」「再試行」に任せる
        else if (login && plus.status.reachable === false) { login = null; location.show(null); }
      }
      paint();
    } catch (error) {
      if (ticket !== sequence) return;
      if (action !== 'status') input.report(error);
    }
    if (data?.move?.status === 'running') poll = setTimeout(refresh, 1000);
    else if (returning) poll = setTimeout(() => { if (returning) void refresh(); }, 5000);
    else if (data?.unreadable?.length) poll = setTimeout(refresh, 10000);
  }
  function refresh(announce = false) {
    if (announce) announcePlace = true;
    return input.device === 'browser' ? Promise.resolve() : run('status');
  }

  let status = plus.status;
  plus.subscribe(() => {
    if (input.device === 'browser' || status === plus.status) return;
    const phaseBefore = status?.login?.phase ?? '';
    status = plus.status;
    if (owner() === null) peers?.reset();
    if (identity !== status?.uid) {
      peers?.reset();
      batch = undefined;
      identity = status?.uid;
      awaiting = false;
      loginError = '';
      if (!login) skipAsk = false;
      const hide = data?.current.kind === 'plus' && !status?.signedIn && status?.error?.code !== 'relogin';
      data = null;
      location.reset(!!login);
      if (hide) {
        data = emptyPlus();
        paint();
      }
    }
    // ブラウザーから戻った後の失敗。自分でやめた時（abandoned）は何も出さない
    if (awaiting && ['waiting', 'finishing'].includes(phaseBefore) && status?.login?.phase === 'failed') {
      awaiting = false;
      login = null;
      if (!status.login.abandoned) loginError = t(status.error?.code === 'save_failed' ? 'settings.plus.saveFailed' : 'settings.plus.signInFailed');
      paint();
    }
    // 始める途中の知らせ（前の失敗を片づける idle・設定の読み直し）では、待つ窓を閉じない
    if (!status?.signedIn && !pending() && (!awaiting || ['waiting', 'finishing'].includes(phaseBefore))) login = null;
    void peers?.load();
    void refresh();
  });
  let server = serverOf(remote.status);
  remote.subscribe(() => {
    const next = serverOf(remote.status);
    if (next?.status === 'connected' && connecting?.name === next.name) connecting = null;
    else if (server?.name === next?.name && server?.status === next?.status) return;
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
