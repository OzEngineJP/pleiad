/* データの保存先: つなぐ側が渡す状態と、呼び返しの型。状態から「どの窓・どの行・どの知らせを出すか」を決めるのも、このファイルだけ。
   画面（DataLocationSettings・DataLocationNotice・DataLocationWindows）は、ここで決まった物を描く。
   会話の中身は始めたホストにだけあり、どの操作でも動かない。動くのは Contents の 4 種類 */

/** 'this-pc' は見ている PC、'pc' はほかの PC、'server' は自分のサーバー */
export type PlaceKind = 'this-pc' | 'pc' | 'server' | 'plus';
export interface Place {
  kind: PlaceKind;
  /** 'pc' と 'server' の表示名。ほかの 2 つは画面が名前を持つので空でよい */
  name: string;
}
export interface Contents { sessions: number; channels: number; bots: number; pages: number }
interface StoredData extends Place {
  contents: Contents & { memories?: number };
}

export interface CurrentPlace extends StoredData {
  id?: string | null;
  /** この保存先につながるか。ホストが 1 台止まっているだけなら 'ok' */
  link: 'ok' | 'checking' | 'down';
  /** 動いている bot の数（ルーティンを含む） */
  activeBots: number;
  /** 'plus' だけ: クラウドで始めた会話の数 */
  cloudSessions: number;
  /** pc（戻す先の PC）以外で始めた会話の数。PC に戻すと一覧から外れる */
  otherHostSessions: number | null;
}

/** 今の保存先に無い、本人のデータ。1 か所に 1 件。移行済みの控えは入れない */
export interface LeftData extends StoredData {
  unknown?: boolean;
  id: string;
  /** 今つながるか。'this-pc' と 'plus' は true */
  online: boolean;
  /** 未移行のために止まっている bot の数 */
  stoppedBots: number;
}

export interface Account {
  login: 'unknown' | 'none' | 'in' | 'expired' | 'stopped';
  /** ブラウザーでのログインを待っている。契約の有無が分かってから false にする */
  loggingIn: boolean;
  /** 直前の［ログイン］が失敗した理由（画面に出す文）。次に押すまで残る */
  loginError?: string;
  /** 個人の契約。'grace' は終わってから 30 日以内、'ended' はその後 */
  plan: 'none' | 'active' | 'grace' | 'ended';
  paymentFailed: boolean;
  /** 契約が終わる日（解約の予定）・終わった日。無ければ null */
  endsAt: string | null;
  /** 'grace' の間、読めて移行できる最後の日 */
  readableUntil: string | null;
  /** 参加しているチームの名前。無ければ空 */
  team: string;
}

export type ServerLink = { name: string } & (
  | { status: 'connecting' | 'connected' | 'unreachable' }
  | { status: 'outdated'; requiredVersion: string });

export interface Move {
  kind: 'move' | 'add' | 'merge' | 'restore';
  from: Place;
  to: Place;
  status: 'running' | 'failed' | 'done';
  /** ほかの PC が先に始めていた時の、その PC の名前 */
  startedOn?: string;
  /** 'failed' の理由。full は行き先に入りきらない */
  failure?: 'unreachable' | 'full' | 'other';
  /** 同じ名前があって番号が付いた bot */
  renamedBots?: { from: string; to: string }[];
}

export interface PreviousData extends StoredData {
  /** 保存先を丸ごと移した控え。追加した分・まとめた分の控えは false（元に戻せない） */
  whole: boolean;
}

/** つなぐ側が渡す状態。別の人のデータは、件数も含めてどこにも入れない */
export interface DataLocationState {
  openPc?: () => void;
  device: 'pc' | 'phone' | 'browser';
  /** 個人とチームのどちらを開いているか */
  workspace: 'personal' | 'team';
  current: CurrentPlace;
  account: Account;
  /** つないである、またはつなごうとしている自分のサーバー */
  server: ServerLink | null;
  /** 「この PC に戻す」の行き先。PC では 'this-pc'、スマホとブラウザーではつながっている PC。無ければ null */
  pc: Place | null;
  left: LeftData[];
  /** 前からの利用者で、まだ 1 つにまとめていない時の、まとめる先 */
  split: 'plus' | 'server' | null;
  unreadable?: ('plus' | 'server')[];
  /** ログイン・契約（'plus'）、サーバーへの接続（'server'）、新しい版の最初の起動（まとめる先）の直後で、まだ答えていない */
  ask: 'plus' | 'server' | null;
  /** つなぎ直したサーバーが空で、この PC に写しがある時の、写しの件数 */
  restore: Contents | null;
  /** この端末で始めた移行と、始めようとして先に進んでいた移行 */
  move: Move | null;
  previous: PreviousData | null;
  /** × で消した知らせ */
  dismissed: DismissibleNotice[];
}

export interface MoveRequest {
  kind: Move['kind'];
  /** 'current' は今の保存先、ほかは LeftData の id。まとめる時は 'current' に、つながる未移行のデータの全部を加える */
  from: string;
  to: PlaceKind;
}
export type DataLocationLink = 'support' | 'resume' | 'subscribe' | 'billing' | 'privacy' | 'export';

/** 画面が呼び返す操作。どれも結果は待たず、次の状態で受け取る */
export interface DataLocationActions {
  startHere(): void;
  logout(): void;
  /** ［移行する］［追加する］［まとめる］［この PC の写しから戻す］。聞いていた窓なら、答えたことになる */
  start(request: MoveRequest): void;
  /** 失敗した窓の［もう一度］ */
  retry(): void;
  /** 失敗・終わりの窓を閉じた。move を null にする */
  closeMove(): void;
  cancelMove(): void;
  /** 聞く窓を断った（［あとで］［この PC のまま使う］・×）。ask と restore を null にし、もう聞かない。
      追加とまとめるを断った時の開き先は、つなぐ側が states.md の表どおりに決める */
  decline(): void;
  /** ［今すぐ確かめる］と、古いサーバーを更新した後の［再試行］ */
  check(): void;
  /** 呼ばれたら、すぐ server を 'connecting' にする */
  connectServer(server: { url: string; code: string }): void;
  /** ask が false なら、終わっても ask を立てない（選ぶ窓の続きへ進む） */
  login(options: { ask: boolean }): void;
  cancelLogin(): void;
  /** 無くした・もう使わない PC の行を外す */
  removeLeft(id: string): void;
  deletePrevious(): void;
  dismissNotice(notice: DismissibleNotice): void;
  openLink(link: DataLocationLink): void;
}

// ---- 隅の知らせ -----------------------------------------------------------------------------

export type NoticeKind = 'moving' | 'link-down' | 'login-expired' | 'account-stopped' | 'plan-ended' | 'payment-failed' | 'team-login' | 'split' | 'left';
export type DismissibleNotice = Extract<NoticeKind, 'split' | 'left'>;

/** 未移行のデータは、ログインしているか自分のサーバーを使っている間だけ見せる（ログアウト中は、誰が見ているか分からない） */
const leftVisible = ({ account, current, split }: DataLocationState) => account.login !== 'none' || current.kind === 'server' || split === 'server';

/** 全画面の案内（ログイン・停止・契約の終了・Plus の案内）が出ていて、個人の画面が無い */
export const coveredByEntrance = ({ account, current, workspace }: DataLocationState) => current.kind === 'plus'
  && (account.login === 'none' || account.login === 'stopped' || (account.login === 'in' && workspace === 'personal' && account.plan === 'ended'));

/** 隅に出す順と、出す条件。上にある物を 1 つだけ出す。解約の予定は設定にだけ出す */
const NOTICES: readonly (readonly [NoticeKind, (state: DataLocationState) => boolean])[] = [
  ['link-down', s => s.current.link !== 'ok'],
  ['login-expired', s => s.current.kind === 'plus' && s.account.login === 'expired'],
  ['account-stopped', s => s.account.login === 'stopped'],
  ['moving', s => s.move?.status === 'running' && s.move.startedOn !== undefined],
  ['plan-ended', s => s.current.kind === 'plus' && s.account.plan === 'grace'],
  ['payment-failed', s => s.account.paymentFailed],
  ['team-login', s => s.account.login === 'expired' && Boolean(s.account.team)],
  ['split', s => s.split !== null && s.device === 'pc' && s.workspace === 'personal' && leftVisible(s) && !s.dismissed.includes('split')],
  ['left', s => s.left.some(data => data.kind === 'this-pc') && s.workspace === 'personal' && leftVisible(s) && !s.dismissed.includes('left')],
];

export function noticeFor(state: DataLocationState): NoticeKind | null {
  if (coveredByEntrance(state)) return null;
  return NOTICES.find(([, shown]) => shown(state))?.[0] ?? null;
}

const DAY_MS = 86_400_000;
/** 今日から、その日までの日数。今日なら 0 */
export function daysUntil(day: string, now = new Date()) {
  const midnight = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  return Math.max(0, (midnight(new Date(day)) - midnight(now)) / DAY_MS);
}

// ---- 移す中身 -------------------------------------------------------------------------------

/** 窓の「移らないもの」の 1 行 */
export type Stay =
  /** チャットとスレッドの中身。host が null なら、始めたホスト（まとめる時はそれぞれの PC）に残る */
  | { kind: 'chat'; host: Place | null }
  | { kind: 'other-hosts'; count: number | null }
  | { kind: 'cloud'; count: number }
  | { kind: 'offline'; place: Place; count?: number }
  | { kind: 'pc-settings'; place: Place };

export interface MovePlan {
  request: MoveRequest;
  /** 直後に聞く窓。題と、断るボタンが替わる */
  asked: boolean;
  from: Place;
  to: Place;
  moves: Contents;
  /** まとめる時だけ: まとめる 2 か所以上 */
  sources: (Place & { contents: Contents })[];
  stays: Stay[];
  /** 追加するまで止まる、この PC の bot の数 */
  stoppingBots: number;
  note: 'stored-on-plus' | 'plan-continues' | 'plan-ended' | null;
  /** まとめる先のサーバーに要る版。足りていれば null */
  requiredVersion: string | null;
}

export type Choice = 'plus' | 'server' | 'pc';
export const choiceOf = (kind: PlaceKind): Choice => kind === 'this-pc' ? 'pc' : kind;

function placeOf(state: DataLocationState, choice: Choice): Place {
  if (choice === 'pc') return state.pc ?? state.current;
  return { kind: choice, name: choice === 'server' ? state.server?.name ?? '' : '' };
}

function noteFor(state: DataLocationState, from: PlaceKind, to: PlaceKind): MovePlan['note'] {
  if (to === 'plus') return 'stored-on-plus';
  if (from !== 'plus') return null;
  return state.account.plan === 'grace' ? 'plan-ended' : 'plan-continues';
}
const isPc = (place: Place) => place.kind === 'this-pc' || place.kind === 'pc';
const chatStay = (from: Place): Stay => ({ kind: 'chat', host: isPc(from) ? { kind: from.kind, name: from.name } : null });

/** 今の保存先を、選んだ先へ移す。行き先にもうデータがあれば「追加」になる */
function planChoice(state: DataLocationState, choice: Choice, asked = false): MovePlan {
  const { current } = state;
  const to = placeOf(state, choice);
  const add = state.left.some(data => data.kind === to.kind && (data.kind !== 'pc' || data.name === to.name));
  const away = choice === 'pc' ? current.otherHostSessions ?? null : 0;
  return {
    request: { kind: add ? 'add' : 'move', from: 'current', to: to.kind }, asked, from: current, to,
    moves: { ...current.contents, sessions: current.contents.sessions - (current.kind === 'plus' && away ? away : 0) },
    sources: [],
    stays: [
      ...(choice !== 'pc' ? [chatStay(current)] : away !== 0 ? [{ kind: 'other-hosts' as const, count: away }] : []),
      ...(current.kind === 'plus' && state.account.plan === 'grace' && current.cloudSessions ? [{ kind: 'cloud' as const, count: current.cloudSessions }] : []),
    ],
    // 「追加」はどう答えても行き先が開くので、答えるまでこの PC の bot が止まる
    stoppingBots: asked && add && current.kind === 'this-pc' ? current.activeBots : 0,
    note: noteFor(state, current.kind, to.kind), requiredVersion: null,
  };
}

/** 未移行のデータの 1 行を、今の保存先に加える */
function planLeft(state: DataLocationState, data: LeftData): MovePlan {
  const { current } = state;
  return {
    request: { kind: 'add', from: data.id, to: current.kind }, asked: false, from: data, to: current,
    moves: data.contents, sources: [], stays: [chatStay(data)],
    stoppingBots: 0, note: noteFor(state, data.kind, current.kind), requiredVersion: null,
  };
}

/** 2 か所以上にあるデータを 1 つにする。つながらない PC の分は、未移行のデータに残る */
function planMerge(state: DataLocationState, split: 'plus' | 'server'): MovePlan {
  const { current, left, server } = state;
  const reachable = left.filter(data => data.online), pcs = reachable.filter(isPc);
  return {
    request: { kind: 'merge', from: 'current', to: split }, asked: true, from: current, to: placeOf(state, split),
    moves: current.contents,
    sources: [...reachable.filter(data => !isPc(data)), current, ...pcs],
    stays: [
      { kind: 'chat', host: null },
      ...left.filter(data => !data.online).map(data => ({ kind: 'offline' as const, place: data, count: data.unknown ? undefined : data.contents.sessions })),
      ...(split === 'server' ? pcs.map(place => ({ kind: 'pc-settings' as const, place })) : []),
    ],
    stoppingBots: 0, note: noteFor(state, current.kind, split),
    requiredVersion: split === 'server' && server?.status === 'outdated' ? server.requiredVersion : null,
  };
}

/** ログイン・契約・接続の直後に聞くこと。聞かなくてよければ null */
function planAsk(state: DataLocationState): MovePlan | null {
  const { account, ask, current, device, split } = state;
  if (!ask || state.unreadable?.includes(ask) || device !== 'pc' || current.link !== 'ok') return null;
  if (split) return planMerge(state, split);
  if (ask === 'plus' ? current.kind === 'plus' || account.login !== 'in' || account.plan !== 'active' : current.kind !== 'this-pc') return null;
  if (Object.values(current.contents).every(count => count === 0)) return null;
  return planChoice(state, ask, true);
}

// ---- 窓 -------------------------------------------------------------------------------------

/** 人が開いた窓。go は、選んだ先へ進むボタンを押した後（ログインや接続が済むと、確認へ進む） */
export type OpenWindow =
  | { type: 'watch' | 'cancel-move'; host: string }
  | { type: 'choose'; choice: Choice; go: boolean }
  | { type: 'add' | 'remove'; id: string }
  | { type: 'merge' }
  | { type: 'reconnect'; go: boolean }
  | { type: 'delete-previous' };

/** サーバーへの接続が進まない理由 */
export type ServerProblem = { kind: 'unreachable' } | { kind: 'outdated'; requiredVersion: string };
export interface ChooseView {
  type: 'choose';
  choice: Choice;
  options: { choice: Choice; place: Place; inUse: boolean }[];
  /** 主ボタン。'connecting' と 'in-use' は押せない */
  next: 'next' | 'in-use' | 'login' | 'connect' | 'connecting' | 'retry' | 'support' | 'subscribe' | 'resume';
  problem: ServerProblem | { kind: 'account-stopped' | 'plan-none' | 'plan-ended' } | null;
  /** サーバーの URL と登録コードを聞く */
  form: boolean;
}
export type WindowView =
  | { type: 'moving'; move: Move }
  | { type: 'login'; back: boolean }
  | ChooseView
  | { type: 'confirm'; plan: MovePlan; back: boolean }
  | { type: 'reconnect'; connecting: boolean; problem: ServerProblem | null }
  | { type: 'restore'; contents: Contents; place: Place }
  | { type: 'remove'; data: LeftData }
  | { type: 'delete-previous'; data: PreviousData };

function serverProblem(server: ServerLink | null): ServerProblem | null {
  if (server?.status === 'outdated') return { kind: 'outdated', requiredVersion: server.requiredVersion };
  return server?.status === 'unreachable' ? { kind: 'unreachable' } : null;
}

/** 選んだ先へ進むのに、次に要ること */
function nextStep({ account, server, unreadable }: DataLocationState, choice: Choice, go: boolean): Pick<ChooseView, 'next' | 'problem'> {
  if (choice === 'pc') return { next: 'next', problem: null };
  if (unreadable?.includes(choice) && (choice === 'plus' ? account.plan === 'active' : server?.status === 'connected')) return { next: 'connecting', problem: null };
  if (choice === 'server') {
    if (server?.status === 'connected') return { next: 'next', problem: null };
    if (server?.status === 'connecting') return { next: 'connecting', problem: null };
    const problem = go ? serverProblem(server) : null;
    return { next: problem ? 'retry' : 'connect', problem };
  }
  if (account.login === 'stopped') return { next: 'support', problem: { kind: 'account-stopped' } };
  if (account.login !== 'in') return { next: 'login', problem: null };
  if (account.plan === 'none') return { next: 'subscribe', problem: { kind: 'plan-none' } };
  if (account.plan !== 'active') return { next: 'resume', problem: { kind: 'plan-ended' } };
  return { next: 'next', problem: null };
}

function chooseWindow(state: DataLocationState, { choice, go }: Extract<OpenWindow, { type: 'choose' }>): WindowView {
  const inUse = choiceOf(state.current.kind);
  const step = choice === inUse ? { next: 'in-use' as const, problem: null } : nextStep(state, choice, go);
  if (go && step.next === 'next') return { type: 'confirm', plan: planChoice(state, choice), back: true };
  return {
    type: 'choose', choice, ...step, form: choice === 'server' && state.server?.status !== 'connected' && step.next !== 'next' && step.next !== 'in-use',
    options: (['plus', 'server', 'pc'] as const).filter(item => item !== 'pc' || state.pc)
      .map(item => ({ choice: item, place: item === inUse ? state.current : placeOf(state, item), inUse: item === inUse })),
  };
}

function watching(state: DataLocationState, open: { host: string }) {
  return state.move?.status === 'running' && state.move.startedOn === open.host;
}

/** 出す窓を 1 つに決める。進んでいる移行 → ログイン待ち → 人が開いた窓 → 写しから戻す → 直後に聞く窓、の順 */
export function windowFor(state: DataLocationState, open: OpenWindow | null): WindowView | null {
  if (state.move) {
    if (open?.type === 'watch' && watching(state, open)) return null;
    return { type: 'moving', move: state.move };
  }
  if (state.account.loggingIn) return { type: 'login', back: open?.type === 'choose' };
  switch (open?.type) {
    case 'choose': return chooseWindow(state, open);
    case 'merge': return state.split && { type: 'confirm', plan: planMerge(state, state.split), back: false };
    case 'reconnect': return { type: 'reconnect', connecting: state.server?.status === 'connecting', problem: open.go ? serverProblem(state.server) : null };
    case 'delete-previous': return state.previous && { type: 'delete-previous', data: state.previous };
    case 'add': case 'remove': {
      const data = state.left.find(item => item.id === open.id);
      if (!data || (open.type === 'add' && !data.online)) return null;
      return open.type === 'add' ? { type: 'confirm', plan: planLeft(state, data), back: false } : { type: 'remove', data };
    }
  }
  if (state.restore) return { type: 'restore', contents: state.restore, place: placeOf(state, 'server') };
  const plan = planAsk(state);
  return plan && { type: 'confirm', plan, back: false };
}

/** 状態が変わった後も、開いたままにする窓。用が済んだ窓は閉じる（後で同じ窓が勝手に開かないように） */
export function keepOpen(state: DataLocationState, open: OpenWindow | null): OpenWindow | null {
  if (open?.type === 'watch' || open?.type === 'cancel-move') return watching(state, open) ? open : null;
  if (state.move) return null;
  if (open?.type === 'reconnect' && (state.restore || state.current.link === 'ok')) return null;
  return open && (open.type === 'choose' || state.account.loggingIn || windowFor(state, open)) ? open : null;
}

// ---- 設定の行 -------------------------------------------------------------------------------

/** 行に添える契約の様子。'ends' は解約の予定、'grace' は終わってから 30 日以内。Plus の行でなければ null */
export type PlanNote = 'active' | 'ends' | 'grace' | null;
export interface LeftRow {
  data: LeftData;
  plan: PlanNote;
  /** 今は追加できない理由 */
  lock: 'account-stopped' | 'login-expired' | 'plan-ended' | 'offline' | null;
  action: 'add' | 'remove' | 'support' | 'login' | 'resume' | null;
}
export interface SettingsView {
  plan: PlanNote;
  /** 今の保存先につながらない（確かめている間も） */
  down: boolean;
  /** 自分のサーバーにつながらない時だけ: 新しいサーバーへのつなぎ直し */
  reconnect: boolean;
  left: LeftRow[];
  /** 未移行のデータの見出しの［まとめる］。出ている間、行の［追加する］は出さない */
  merge: boolean;
  /** lock は、消せない理由。契約が終わった後の Plus は読むだけ */
  previous: { data: PreviousData; plan: PlanNote; canRestore: boolean; lock: LeftRow['lock'] } | null;
}

function planNote({ plan, endsAt }: Account, kind: PlaceKind): PlanNote {
  if (kind !== 'plus') return null;
  return plan === 'grace' ? 'grace' : plan !== 'active' ? null : endsAt ? 'ends' : 'active';
}

function previousLock({ login, plan }: Account, kind: PlaceKind): LeftRow['lock'] {
  if (kind !== 'plus') return null;
  if (login !== 'in') return login === 'stopped' ? 'account-stopped' : 'login-expired';
  return plan === 'active' ? null : 'plan-ended';
}

function leftAction({ account, split }: DataLocationState, data: LeftData): Pick<LeftRow, 'lock' | 'action'> {
  if (data.kind === 'plus') {
    if (account.login === 'stopped') return { lock: 'account-stopped', action: 'support' };
    if (account.login !== 'in') return { lock: 'login-expired', action: 'login' };
    if (account.plan === 'ended') return { lock: 'plan-ended', action: 'resume' };
  }
  if (!data.online) return { lock: 'offline', action: 'remove' };
  return { lock: null, action: split ? null : 'add' };
}

export function settingsFor(state: DataLocationState): SettingsView {
  const { account, current, previous } = state, down = current.link !== 'ok';
  const left = leftVisible(state) ? state.left.map(data => ({ data, plan: planNote(account, data.kind), ...leftAction(state, data) })) : [];
  const previousPlan = previous && planNote(account, previous.kind);
  return {
    plan: planNote(account, current.kind), down, reconnect: down && current.kind === 'server',
    left, merge: state.split !== null && left.length > 0,
    previous: previous && {
      data: previous, plan: previousPlan, lock: previousLock(account, previous.kind),
      canRestore: previous.whole && (previous.kind !== 'plus' || previousPlan === 'active' || previousPlan === 'ends'),
    },
  };
}
