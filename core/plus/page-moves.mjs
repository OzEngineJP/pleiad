import { createPageMover } from '../workspace-data/move.mjs';
import { createPlusWorkspacePages, listWorkspaceTenants, relayErrorOf } from './workspace-pages.mjs';
import { scheduledForDeletion, WorkspaceRelayError } from './workspace-operations.mjs';
import { WorkspaceError } from '../workspace-data-core/validation.mjs';
import { ownPersonalTenant } from '../../web/workspace-key.mjs';

/**
 * Moving pages between this PC and the personal workspace on Plus, for the screen (POST /workspace-data/move*) and the
 * AI (workspace.movePages). One move at a time on this host; while it runs, status() says how far it is and stop() can
 * stop it (only before the pages leave the first place: core/workspace-data/move.mjs).
 *
 * openLocal — () => an open store (openWorkspaceStore in core/workspace-data/index.mjs), closed after each call
 * relayOf — the Plus relay of a workspace ({ session, fixed, onWrite }) => { run }; a stand-in can be given for a test
 * onPlusWrite — called with each operation before it goes to Plus (the host pins the notetaker voice files whose refs the
 *   moved blocks carry, so this PC's cleanup never deletes a file a Plus page now points to). Throwing stops the write
 */
export function createPageMoves({ session, openLocal, clock = () => new Date(), relayOf = createPlusWorkspacePages, onPlusWrite }) {
  const running = new Set();
  let current = null;
  // The last move that ended with its result, kept until the next move starts so that a screen that was away while it ran can show it
  let finished = null;

  /** The Plus relay of the personal workspace. writing: the move writes to Plus, so a workspace that only reads is refused first */
  async function personal({ writing = false } = {}) {
    const { signedIn, uid, account } = await session.status({ refresh: false });
    if (!signedIn || !uid) throw new WorkspaceRelayError('UNAUTHORIZED', 'Sign in to Pleiad Plus');
    let tenants;
    try { tenants = await listWorkspaceTenants(session.client, uid); } catch (error) { throw relayErrorOf(error); }
    const tenant = ownPersonalTenant(tenants);
    const ended = scheduledForDeletion(tenant);
    if (!tenant || (account && account.status !== 'plus' && !ended)) throw new WorkspaceRelayError('FORBIDDEN', 'not_plus');
    if (writing && ended) throw new WorkspaceRelayError('READ_ONLY', 'workspace_read_only');
    const relay = relayOf({ session, fixed: { uid, tenantId: tenant.id }, onWrite: onPlusWrite });
    return (operation, input) => relay.run(operation, input);
  }
  // The relay found only when a step needs Plus (status never does; giving up a move asks Plus which pages are still there)
  function lazyRemote() {
    let found;
    return async (operation, input) => (await (found ??= personal()))(operation, input);
  }

  async function withMover(remote, fn) {
    const local = openLocal();
    try { return await fn(createPageMover({ local, remote, clock, running })); }
    finally { local.close(); }
  }

  return {
    /** What the move would carry and cut (for the approval card and the screen's confirmation) */
    async plan({ pageIds, to }) {
      const remote = await personal({ writing: to === 'plus' });
      return withMover(remote, mover => mover.plan({ pageIds, to }));
    },
    /** Moves the pages. The same request ID again finishes the same move instead of copying the pages twice */
    async move({ pageIds, to, requestId }) {
      const remote = await personal({ writing: to === 'plus' });
      const controller = new AbortController();
      const entry = { requestId, to, pageIds, done: 0, total: 0, stopping: false, stoppable: true, controller };
      return withMover(remote, async mover => {
        // mover.move refuses a second move while one runs, before it waits for anything
        if (!running.size) { current = entry; finished = null; }
        try {
          const result = await mover.move({ pageIds, to, requestId, signal: controller.signal,
            progress: (done, total) => { entry.done = done; entry.total = total; }, unstoppable: () => { entry.stoppable = false; } });
          if (current === entry) finished = { requestId, to, result };
          return result;
        } finally { if (current === entry) current = null; }
      });
    },
    /**
     * The move running now (how far its copy is), the moves that stopped with pages in both places (pending: run again
     * or give up) and the moves that ended with a page in both places (kept: one of the two copies is for the person to delete)
     */
    status() {
      const local = openLocal();
      let pending, kept;
      try {
        const mover = createPageMover({ local, remote: lazyRemote(), clock, running });
        pending = mover.pending();
        kept = mover.kept();
      } finally { local.close(); }
      const { requestId, to, pageIds, done, total, stopping, stoppable } = current ?? {};
      return { running: current ? { requestId, to, pageIds, done, total, stopping, stoppable } : null, finished, pending, kept };
    },
    /** Stops the running move. It ends with every page where it was, unless it has already passed the point of no return */
    stop({ requestId }) {
      if (!current || current.requestId !== requestId) throw new WorkspaceError('NOT_FOUND', 'No running move with this request ID');
      if (!current.stoppable) return { requestId, stopping: false, stoppable: false };
      current.stopping = true;
      current.controller.abort();
      return { requestId, stopping: true, stoppable: true };
    },
    /** Gives up a move that stopped with pages in both places, putting every page back where it was before */
    abandon({ requestId }) {
      return withMover(lazyRemote(), mover => mover.abandon(requestId));
    },
  };
}
