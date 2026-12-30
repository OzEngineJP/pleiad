import { fmt, lang, t } from '../../i18n.mjs';
import { announceWorkspaceSwitch } from '../../workspace-switch.mjs';
import { validDisplayName } from '../../plus-profile.mjs';
import { isPersonalKind } from '../../workspace-key.mjs';
import { beginWorkspaceSwitch, failWorkspaceSwitch, workspaceSwitchAnswered } from '../../workspace-switch-gate.mjs';
import type { WorkspaceTransport } from '../data/workspace-http';

export type WorkspaceGroup = 'personal' | 'organization' | 'shared';
export type WorkspaceItem = {
  id: string;
  /** The name to show, already in the screen's language (parse). Every place that shows a workspace reads this one. */
  name: string;
  /** The Japanese form of a name Plus made (the default name of a personal workspace). */
  nameJa?: string;
  kind: 'personal' | 'organization';
  role: string;
  /** The heading of the menu: the person's own, an organization they belong to, or pages shared with them as a guest. */
  group: WorkspaceGroup;
  /** false for a workspace the person can only work inside (a guest): no page or database is created, deleted or moved there. */
  writable: boolean;
  /**
   * Present only where every write is refused (ISO): when an organization scheduled for deletion is deleted, or until when the
   * person's own workspace can be read after the contract ended (nothing is deleted then; see readableUntil).
   */
  deleteAt?: string;
};
/** What the person's own workspace says after the contract ended, instead of the words for a deletion. */
export const readableUntil = (deleteAt: string): string =>
  t('workspacePages.move.readOnlyUntil', { date: fmt.dateTime(deleteAt, { month: 'long', day: 'numeric' }) });
export type WorkspaceSwitcherState = {
  /** loading: not answered yet. unavailable: there is nothing to choose from (the local store) or the host could not be asked. */
  status: 'loading' | 'ready' | 'unavailable';
  current?: string;
  email?: string;
  /** The name the person chose for the account, when the host knows it. The mark of the personal workspace uses it before the email's part before the @ (personName). */
  displayName?: string;
  items: WorkspaceItem[];
  /** The last switch did not go through. */
  failed: boolean;
  /**
   * The list is the one the host gives without Plus (not signed in, no contract, or Plus out of reach): only the personal
   * workspace named after this PC's user. There is nothing to add or choose from.
   */
  local?: boolean;
  /**
   * Why the list is this PC's own answer: 'offline' when Plus could not be used (signed out, no contract), 'unreachable' when
   * Plus could not be reached (the network). The pages screen shows this PC's pages in both, but the workspace of the
   * conversations and statuses is not known in the 'unreachable' case (web/current-workspace.mjs does not treat it as ready).
   */
  fallback?: 'offline' | 'unreachable';
};
/**
 * 選べる先が、この PC だけが答えた本人の個人ワークスペース 1 つだけと確定したか。
 * Plus が使える一覧（local でない）・Plus に届かない答え（unreachable）・切り替えの失敗がある間は確定にしない。
 */
export function singlePersonalWorkspace(state: WorkspaceSwitcherState): boolean {
  const current = state.items.find(item => item.id === state.current);
  return state.status === 'ready' && state.local === true && state.fallback === 'offline' && !state.failed
    && state.items.length === 1 && !!current && isPersonalKind(current.kind) && current.group === 'personal' && current.role === 'owner';
}

export interface WorkspaceSwitcher {
  getState(): WorkspaceSwitcherState;
  subscribe(listener: () => void): () => void;
  /**
   * The scope of the pages screen. It advances only when the workspace really changes (the person chose another one, or the
   * host reports another account or a workspace that was lost), and the screen then drops what it loaded.
   */
  scope: { getSnapshot: () => number; subscribe: (listener: () => void) => () => void };
  /** Asks the host for the workspaces the person can choose from. The rail asks again each time the window comes back, so a new membership shows up. */
  refresh(): Promise<void>;
  /** Resolves once the host has answered the first time (or could not be asked). Later calls do not wait. */
  ready(): Promise<void>;
  /** Switches to another workspace. A failure sets `failed` (it does not throw). */
  select(id: string): Promise<void>;
  /**
   * Makes a workspace with this name and switches to it. A failure throws (the dialog that asked shows it): a `CreateFailure`
   * with `payment` when Plus wants a payment first.
   */
  create(name: string): Promise<void>;
}
/**
 * Why a workspace was not made. `payment`: Plus refused because nothing is paid for it yet. `made`: Plus did make the
 * organization (it waits for its first payment and does not open until then), so its payment page is the one to open.
 */
export type CreateFailure = Error & { payment?: true; made?: string };

/**
 * Plus's refusal for an account or a new organization that has not paid (403 not_plus). The desktop relay and the browser
 * reader both pass it on as FORBIDDEN with Plus's name as the message.
 */
const unpaid = (error: unknown) => (error as { code?: unknown } | null)?.code === 'FORBIDDEN' && (error as Error).message === 'not_plus';

/** Plus does not know the person (signed out, no contract) or cannot be reached: the cases where this PC's pages still show. */
const offline = (error: unknown) => ['UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND'].includes((error as { code?: string } | null)?.code ?? '');

type Switched = { key?: unknown; current?: unknown; reload?: unknown; lastSessionId?: unknown; switchId?: unknown } | null | undefined;
type Answer ={ key: string; current: string; email?: string; displayName?: string; items: WorkspaceItem[] };
const groups = new Set<unknown>(['personal', 'organization', 'shared']);

function parse(value: unknown): Answer | undefined {
  const answer = value as { key?: unknown; current?: unknown; email?: unknown; displayName?: unknown; items?: unknown } | null;
  if (!answer || typeof answer.key !== 'string' || !Array.isArray(answer.items)) return undefined;
  const items = answer.items.filter((item): item is WorkspaceItem =>
    typeof item?.id === 'string' && item.id !== '' && groups.has(item.group))
    .map(item => lang === 'ja' && item.nameJa ? { ...item, name: item.nameJa } : item);
  if (typeof answer.current !== 'string' || !items.some(item => item.id === answer.current)) return undefined;
  return { key: answer.key, current: answer.current, email: typeof answer.email === 'string' ? answer.email : undefined,
    displayName: validDisplayName(answer.displayName), items };
}

/**
 * The workspace the pages screen shows (the host decides which one it is; the screen only asks, and asks to change it).
 * The browser version cannot change it in place: the host answers `reload: true` after pointing the address at the other
 * workspace, and the page is loaded again there.
 */
export function createWorkspaceSwitcher(transport: Pick<WorkspaceTransport, 'requestWorkspace'> & { places?: boolean }): WorkspaceSwitcher {
  let state: WorkspaceSwitcherState = { status: 'loading', items: [], failed: false };
  let epoch = 0;
  let key: string | undefined;
  let pending: Promise<void> | undefined;
  let pendingTarget: string | undefined;
  let listVersion = 0;
  let chosen = 0;
  let latestSwitch = 0;
  /** The workspace the latest switch asks for, while the host has not answered it */
  let asked: string | undefined;
  const listeners = new Set<() => void>();
  const scopeListeners = new Set<() => void>();
  const set = (next: Partial<WorkspaceSwitcherState>) => {
    state = { ...state, ...next };
    for (const listener of [...listeners]) listener();
  };
  const advance = () => {
    epoch += 1;
    for (const listener of [...scopeListeners]) listener();
  };

  function restartList(): Promise<void> {
    listVersion += 1;
    pending = undefined;
    pendingTarget = undefined;
    return refresh();
  }

  function refresh(): Promise<void> {
    pending ??= (async () => {
      const before = chosen;
      const version = listVersion;
      let local = false;
      let fallback: WorkspaceSwitcherState['fallback'];
      try {
        let answer: Answer | undefined;
        let failure: unknown;
        try { answer = parse(await transport.requestWorkspace('workspaces', {})); } catch (error) { failure = error; }
        if (version !== listVersion) return;
        // Without Plus (not signed in, no contract) the host still keeps this PC's pages: its own answer names the personal workspace
        if (!answer && transport.places && (failure === undefined || state.status !== 'ready' || offline(failure))) {
          try {
            answer = parse(await transport.requestWorkspace('workspaces', { place: 'pc' }));
            local = answer !== undefined;
            // Keep the PC's pages on screen in both cases, but say which one it was: only the offline answer is surely personal
            if (local) fallback = failure !== undefined && !offline(failure) ? 'unreachable' : 'offline';
          } catch { /* the host keeps nothing on this PC either */ }
        }
        if (version !== listVersion || before !== chosen) return;
        if (pendingTarget !== undefined && answer?.current !== pendingTarget) return restartList();
        if (!answer) {
          if (failure !== undefined && state.status === 'ready') return;
          set({ status: 'unavailable', items: [], current: undefined, local: undefined, fallback: undefined });
          return;
        }
        // While Plus could not be reached, this PC stood in for the personal workspace under its own key. Hearing from Plus that
        // the personal one is open is not a move to another workspace (the page on screen stays open); a team's one is
        const back = state.fallback === 'unreachable' && !local && answer.items.find(item => item.id === answer.current)?.group === 'personal';
        const changed = key !== undefined && key !== answer.key && !back;
        key = answer.key;
        set({ status: 'ready', current: answer.current, email: answer.email, displayName: answer.displayName, items: answer.items, local, fallback: local ? fallback : undefined });
        if (changed) advance();
      } catch {
        if (version === listVersion && before === chosen && state.status !== 'ready') set({ status: 'unavailable', items: [], current: undefined, fallback: undefined });
      } finally {
        if (version === listVersion) {
          pending = undefined;
          pendingTarget = undefined;
        }
      }
    })();
    return pending;
  }

  // 別の窓からの切替も、同じ失敗通知と復帰の扱いにする。
  function reconnecting(event: Event) {
    const { switchId } = (event as CustomEvent).detail.change;
    if (typeof switchId === 'number') {
      if (switchId <= latestSwitch) return;
      latestSwitch = switchId;
    }
    if (state.failed) set({ failed: false });
  }
  function disconnected() { set({ failed: true }); }
  function connected(event: Event) {
    const { switchId, workspaceId } = (event as CustomEvent).detail;
    if (typeof switchId === 'number') latestSwitch = Math.max(latestSwitch, switchId);
    if (state.failed) {
      // 復旧前の一覧は同じ組織でも古い名前を含み得る。
      set({ failed: false });
      void restartList();
    } else if (pending) {
      // 別窓の切替中に届く一覧は、最後の切替先と合えばそのまま使う。
      pendingTarget = workspaceId;
    } else if (workspaceId !== state.current) {
      void refresh();
    }
  }

  /** The host switched (to a chosen workspace or one it just made): show it now, then read the list again. */
  async function switched(answer: Switched, fallback: string, made?: WorkspaceItem) {
    if (answer?.reload === true) return; // the browser loads the page again in the other workspace
    if (typeof answer?.switchId === 'number' && answer.switchId < latestSwitch) return;
    if (typeof answer?.key === 'string') key = answer.key;
    const current = typeof answer?.current === 'string' ? answer.current : fallback;
    const lastSessionId = typeof answer?.lastSessionId === 'string' && answer.lastSessionId ? answer.lastSessionId : null;
    // 同じ切り替えを、この窓の答えとサーバーから全員へ届く知らせの両方で動かさないための番号
    const switchId = typeof answer?.switchId === 'number' ? answer.switchId : undefined;
    const items = made && !state.items.some(item => item.id === current) ? [...state.items, { ...made, id: current }] : state.items;
    set({ current, items });
    advance();
    workspaceSwitchAnswered();
    const ready = await announceWorkspaceSwitch({ workspaceId: current, lastSessionId, ...(switchId !== undefined && { switchId }) });
    if (ready === false) return;
    await pending; // a read started before the switch answers the old list
    void refresh();
  }

  function switchFailed(mine: number) {
    if (mine !== chosen) return;
    asked = undefined;
    failWorkspaceSwitch();
    set({ failed: true });
  }

  async function select(id: string) {
    // The one shown, or the one a switch still under way asks for. Choosing the shown one while another switch is under way
    // goes back to it
    if (id === (asked ?? state.current)) return;
    const mine = chosen += 1;
    asked = id;
    set({ failed: false });
    // 押した次のコマから、前のワークスペースの画面を行き先の帯に替える（web/workspace-switch-gate.mjs）。失敗したら元の画面に戻す
    beginWorkspaceSwitch(id);
    try {
      const answer = await transport.requestWorkspace('selectWorkspace', { id }) as Switched;
      if (mine !== chosen) return; // chosen again meanwhile: the later choice decides what shows, and an older answer is dropped
      asked = undefined;
      await switched(answer, id);
    } catch {
      switchFailed(mine);
    }
  }

  async function create(name: string) {
    const mine = chosen += 1;
    asked = undefined;
    set({ failed: false });
    const known = new Set(state.items.map(item => item.id));
    let answer: Switched;
    try {
      answer = await transport.requestWorkspace('createWorkspace', { name }) as Switched;
    } catch (error) {
      if (!unpaid(error)) throw error;
      // Plus may have made the organization before refusing to open it: read the list again (after a read that was already
      // under way, which answers the old list) and name the one that was not there before
      await pending;
      await refresh();
      const made = state.items.find(item => !known.has(item.id) && item.kind === 'organization');
      throw Object.assign(error as Error, { payment: true, ...(made && { made: made.id }) }) as CreateFailure;
    }
    if (typeof answer?.current !== 'string' && answer?.reload !== true) throw new Error('No workspace was made');
    if (mine !== chosen) return;
    // Until the list is read again, the new one shows under the name typed (the person made it, so it is theirs to write in)
    // 作成は完了済み。接続の復帰を待たずにダイアログを閉じ、切替の失敗は通常の通知で知らせる。
    void switched(answer, '', { id: '', name: name.trim(), kind: 'organization', role: 'owner', group: 'organization', writable: true })
      .catch(() => switchFailed(mine));
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      const doc = globalThis.document;
      doc?.addEventListener('pleiad:workspace-reconnect', reconnecting);
      doc?.addEventListener('pleiad:workspace-reconnect-failed', disconnected);
      doc?.addEventListener('pleiad:workspace-switched', connected);
      return () => {
        listeners.delete(listener);
        if (listeners.size) return;
        doc?.removeEventListener('pleiad:workspace-reconnect', reconnecting);
        doc?.removeEventListener('pleiad:workspace-reconnect-failed', disconnected);
        doc?.removeEventListener('pleiad:workspace-switched', connected);
      };
    },
    scope: {
      getSnapshot: () => epoch,
      subscribe(listener) { scopeListeners.add(listener); return () => { scopeListeners.delete(listener); }; },
    },
    refresh,
    ready: () => state.status === 'loading' ? refresh() : Promise.resolve(),
    select,
    create,
  };
}
