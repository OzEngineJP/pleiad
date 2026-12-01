import { validDisplayName } from '../../plus-profile.mjs';
import type { WorkspaceTransport } from '../data/workspace-http';

export type WorkspaceGroup = 'personal' | 'organization' | 'shared';
export type WorkspaceItem = {
  id: string;
  name: string;
  kind: 'personal' | 'organization';
  role: string;
  /** The heading of the menu: the person's own, an organization they belong to, or pages shared with them as a guest. */
  group: WorkspaceGroup;
  /** false for a workspace the person can only work inside (a guest): no page or database is created, deleted or moved there. */
  writable: boolean;
  /** When the organization is deleted (ISO). Present only for one scheduled for deletion, which stays readable and refuses every write. */
  deleteAt?: string;
};
export type WorkspaceSwitcherState = {
  /** loading: not answered yet. unavailable: there is nothing to choose from (the local store) or the host could not be asked. */
  status: 'loading' | 'ready' | 'unavailable';
  current?: string;
  email?: string;
  /** The name the person chose for the account, when the host knows it. The mark of the personal workspace uses it before the email. */
  displayName?: string;
  items: WorkspaceItem[];
  /** The last switch did not go through. */
  failed: boolean;
};
export interface WorkspaceSwitcher {
  getState(): WorkspaceSwitcherState;
  subscribe(listener: () => void): () => void;
  /**
   * The scope of the pages screen. It advances only when the workspace really changes (the person chose another one, or the
   * host reports another account or a workspace that was lost), and the screen then drops what it loaded.
   */
  scope: { getSnapshot: () => number; subscribe: (listener: () => void) => () => void };
  /** Asks the host for the workspaces the person can choose from. Called each time the page list opens, so a new membership shows up. */
  refresh(): Promise<void>;
  /** Resolves once the host has answered the first time (or could not be asked). Later calls do not wait. */
  ready(): Promise<void>;
  select(id: string): Promise<void>;
}

type Answer = { key: string; current: string; email?: string; displayName?: string; items: WorkspaceItem[] };
const groups = new Set<unknown>(['personal', 'organization', 'shared']);

function parse(value: unknown): Answer | undefined {
  const answer = value as { key?: unknown; current?: unknown; email?: unknown; displayName?: unknown; items?: unknown } | null;
  if (!answer || typeof answer.key !== 'string' || !Array.isArray(answer.items)) return undefined;
  const items = answer.items.filter((item): item is WorkspaceItem =>
    typeof item?.id === 'string' && item.id !== '' && groups.has(item.group));
  if (typeof answer.current !== 'string' || !items.some(item => item.id === answer.current)) return undefined;
  return { key: answer.key, current: answer.current, email: typeof answer.email === 'string' ? answer.email : undefined,
    displayName: validDisplayName(answer.displayName), items };
}

/**
 * The workspace the pages screen shows (the host decides which one it is; the screen only asks, and asks to change it).
 * The browser version cannot change it in place: the host answers `reload: true` after pointing the address at the other
 * workspace, and the page is loaded again there.
 */
export function createWorkspaceSwitcher(transport: Pick<WorkspaceTransport, 'requestWorkspace'>): WorkspaceSwitcher {
  let state: WorkspaceSwitcherState = { status: 'loading', items: [], failed: false };
  let epoch = 0;
  let key: string | undefined;
  let pending: Promise<void> | undefined;
  let chosen = 0;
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

  function refresh() {
    pending ??= (async () => {
      const before = chosen;
      try {
        const answer = parse(await transport.requestWorkspace('workspaces', {}));
        if (before !== chosen) return; // a switch finished while asking: its answer is newer
        if (!answer) { set({ status: 'unavailable', items: [], current: undefined }); return; }
        const changed = key !== undefined && key !== answer.key;
        key = answer.key;
        set({ status: 'ready', current: answer.current, email: answer.email, displayName: answer.displayName, items: answer.items });
        if (changed) advance();
      } catch {
        if (before === chosen && state.status !== 'ready') set({ status: 'unavailable', items: [], current: undefined });
      } finally {
        pending = undefined;
      }
    })();
    return pending;
  }

  async function select(id: string) {
    if (id === state.current) return;
    chosen += 1;
    set({ failed: false });
    try {
      const answer = await transport.requestWorkspace('selectWorkspace', { id }) as { key?: unknown; current?: unknown; reload?: unknown };
      if (answer?.reload === true) return; // the browser loads the page again in the other workspace
      if (typeof answer?.key === 'string') key = answer.key;
      set({ current: typeof answer?.current === 'string' ? answer.current : id });
      advance();
      void refresh();
    } catch {
      set({ failed: true });
    }
  }

  return {
    getState: () => state,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    scope: {
      getSnapshot: () => epoch,
      subscribe(listener) { scopeListeners.add(listener); return () => { scopeListeners.delete(listener); }; },
    },
    refresh,
    ready: () => state.status === 'loading' ? refresh() : Promise.resolve(),
    select,
  };
}
