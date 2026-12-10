import { createHash } from 'node:crypto';
import os from 'node:os';
import { OpError, stableStringify } from '../ops/registry.mjs';
import { PlusError } from './client.mjs';
import { createPlusWorkspacePages, listWorkspaceTenants, relayErrorOf } from './workspace-pages.mjs';
import { scheduledForDeletion, workspaceItem } from './workspace-operations.mjs';
import { localAgent, localScreen, PLUS_ONLY_SCREEN } from '../workspace-data/agent.mjs';
import { REUSED } from '../workspace-data/move.mjs';

const TEAM_ONLY = 'This conversation is restricted to its organization.';
const PC_PERSONAL = 'Pages on this PC belong to the personal workspace. Choose it, or leave the workspace out.';
const NO_PC = 'This host keeps no pages on this PC.';
const PLUS_ONLY = 'Comments, sharing, people and storage are on Pleiad Plus only. Move the page to Plus to use them.';
const READ_ONLY = 'This workspace can only be read: its Pleiad Plus contract ended. Move its pages to this PC to keep editing them.';
// The screen operations that list a whole workspace: with no place given, they list both places
const LISTS = new Set(['listPages', 'listDatabases']);

/** Plus's and this PC's errors in the names the AI's workspace operations use */
const agentError = error => {
  if (error instanceof OpError) return error;
  const relay = relayErrorOf(error);
  if (relay?.code === 'READ_ONLY' || relay?.message === 'workspace_read_only') return new OpError('WORKSPACE_READ_ONLY', READ_ONLY);
  if (relay?.code === 'FORBIDDEN' && relay.message === 'not_plus') return new OpError('PLUS_REQUIRED', 'This is a Pleiad Plus feature.');
  if (relay?.code === 'CONFLICT' && relay.message === REUSED) return new OpError('REQUEST_ID_REUSED', REUSED);
  const code = { FORBIDDEN: 'WORKSPACE_FORBIDDEN', UNAUTHORIZED: 'WORKSPACE_SIGN_IN_REQUIRED',
    CONFLICT: 'WORKSPACE_CONFLICT', UNAVAILABLE: 'WORKSPACE_UNAVAILABLE' }[relay?.code] ?? relay?.code;
  return code ? new OpError(code, relay.detail ?? relay.message) : error;
};

// The page, database or row an action works on (a new page: the page it goes under)
const targetOf = ({ operation, ...action }) => operation === 'createPage' || operation === 'createDatabase'
  ? action.parentId ?? undefined : action.pageId ?? action.databaseId ?? action.id ?? undefined;
const tagged = (items, place) => Array.isArray(items) ? items.map(item => ({ ...item, place })) : items;

function pcUserName() {
  try { return os.userInfo().username || 'PC'; } catch { return 'PC'; }
}

/**
 * The AI's workspace operations. A personal conversation reaches the pages kept on this PC (local, the place 'pc') and the
 * personal workspace on Plus ('plus'); a team conversation reaches its organization on Plus only.
 *
 * local        — () => an open store (openWorkspaceStore), closed after each call; leave it out where the host keeps no pages
 * moves        — the page moves of this host (core/plus/page-moves.mjs), for workspace.movePages
 * defaultPlace — async () => 'pc' | 'plus' | undefined: where a Plus member's new top-level pages go (Plus when unset)
 * onPlusWrite  — (operation, input) => called before each operation goes to Plus (the host pins the notetaker voice files
 *                whose refs it carries: core/voice/notes-voices.mjs). Throwing stops the write
 */
export function createWorkspaceOperations({ session, workspaceOf, local, moves, defaultPlace, onPlusWrite, clock = () => new Date() }) {
  const relays = new Map();
  const pcGrant = { place: 'pc', tenantId: 'personal', uid: null };

  async function request(path, body, expectedUid, headers) {
    try {
      return await session.client.request('POST', path, { body, headers, expectedUid });
    } catch (error) {
      if (!(error instanceof PlusError)) throw error;
      const code = {
        unauthenticated: 'WORKSPACE_SIGN_IN_REQUIRED',
        no_personal_workspace: 'NO_PERSONAL_WORKSPACE',
        workspace_read_only: 'WORKSPACE_READ_ONLY',
        not_plus: 'PLUS_REQUIRED',
      }[error.code] ?? ({
        400: 'INVALID',
        403: 'WORKSPACE_FORBIDDEN',
        404: 'NOT_FOUND',
        409: error.message === 'request_id_reused' ? 'REQUEST_ID_REUSED'
          : error.message === 'workspace_read_only' ? 'WORKSPACE_READ_ONLY' : 'WORKSPACE_CONFLICT',
      })[error.status] ?? 'WORKSPACE_UNAVAILABLE';
      throw new OpError(code, code === 'WORKSPACE_CONFLICT' ? 'The page or block changed. Run workspace.readPage before editing again.'
        : code === 'WORKSPACE_READ_ONLY' ? READ_ONLY : error.message);
    }
  }

  // ---- this PC ----
  function withLocal(fn) {
    if (!local) throw new OpError('WORKSPACE_UNAVAILABLE', NO_PC);
    const data = local();
    try { return fn(data); } catch (error) { throw agentError(error); } finally { data.close(); }
  }
  // Whether a page, database or row with this ID (or a deletion that can be undone) is kept on this PC
  function onThisPc({ target, deletion }) {
    if (!local || (!target && !deletion)) return false;
    return withLocal(data => {
      if (deletion) return data.transfer.inTrash(deletion);
      try { data.transfer.page(target); return true; } catch (error) {
        if (error?.code === 'NOT_FOUND' || error?.code === 'INVALID') return false;
        throw error;
      }
    });
  }

  // ---- Plus ----
  async function conversation(sessionId, selectedWorkspace) {
    const conversationWorkspace = await workspaceOf(sessionId);
    if (!conversationWorkspace) throw new OpError('NOT_FOUND', 'Conversation not found.');
    if (conversationWorkspace !== 'personal' && selectedWorkspace && selectedWorkspace !== conversationWorkspace) {
      throw new OpError('WORKSPACE_FORBIDDEN', TEAM_ONLY);
    }
    return conversationWorkspace;
  }

  async function scope(sessionId, selectedWorkspace) {
    const { signedIn, uid } = await session.status({ refresh: false });
    if (!signedIn || !uid) throw new OpError('WORKSPACE_SIGN_IN_REQUIRED', 'Sign in to use workspace operations.');
    const conversationWorkspace = await conversation(sessionId, selectedWorkspace);
    return { uid, conversationWorkspace, workspace: selectedWorkspace ?? conversationWorkspace };
  }

  async function list(sessionId, selectedWorkspace) {
    const { uid, conversationWorkspace, workspace } = await scope(sessionId, selectedWorkspace);
    let items;
    try { items = (await listWorkspaceTenants(session.client, uid)).map(workspaceItem); }
    catch (error) { throw agentError(error); }
    if ((await session.status({ refresh: false })).uid !== uid) {
      throw new OpError('WORKSPACE_FORBIDDEN', 'Pleiad Plus account changed');
    }
    items = items.filter(item => conversationWorkspace === 'personal' || item.id === conversationWorkspace);
    const selected = items.find(item => workspace === 'personal' ? item.kind === 'personal' : item.id === workspace);
    return { uid, items, selected };
  }

  /**
   * The personal workspace on Plus, when this account has one to use: a Plus member's, or one whose contract ended and
   * that can still be read until Plus removes it (tenant null when signed out or without Plus). unreachable: Plus could
   * not be asked, so a page that is not on this PC may still be there.
   */
  async function plusPersonal() {
    const status = await session.status({ refresh: false });
    if (!status.signedIn || !status.uid) return { tenant: null };
    let tenants;
    try { tenants = await listWorkspaceTenants(session.client, status.uid); } catch (error) {
      if (agentError(error)?.code === 'WORKSPACE_UNAVAILABLE') return { tenant: null, unreachable: true };
      throw agentError(error);
    }
    const tenant = tenants.find(item => item.kind === 'personal');
    const usable = tenant && (!status.account || status.account.status === 'plus' || scheduledForDeletion(tenant));
    return { tenant: usable ? tenant : null };
  }

  /**
   * Where one call goes: 'pc', 'plus', or 'both' (a read that lists both places).
   * An ID kept on this PC goes to this PC; a new page with no parent goes to the default place; the rest goes to Plus
   * when there is a personal workspace there, else to this PC.
   */
  async function route(sessionId, selectedWorkspace, place, { target, deletion, merge = false, create = false } = {}) {
    const conversationWorkspace = await conversation(sessionId, selectedWorkspace);
    if (conversationWorkspace !== 'personal') {
      if (place === 'pc') throw new OpError('WORKSPACE_FORBIDDEN', TEAM_ONLY);
      return 'plus';
    }
    // A workspace picked by its Plus ID is the personal one when it is this account's personal workspace
    let personal;
    const found = async () => (personal ??= await plusPersonal());
    const isPersonal = async () => !selectedWorkspace || selectedWorkspace === 'personal' || (await found()).tenant?.id === selectedWorkspace;
    if (place === 'pc') {
      if (!local) throw new OpError('WORKSPACE_UNAVAILABLE', NO_PC);
      if (!await isPersonal()) throw new OpError('WORKSPACE_FORBIDDEN', PC_PERSONAL);
      return 'pc';
    }
    if (place === 'plus' || !local) return 'plus';
    if (onThisPc({ target, deletion })) return 'pc';
    if (!await isPersonal()) return 'plus';
    const { tenant, unreachable } = await found();
    // Offline, what is not on this PC may be on Plus: a list shows this PC alone, the rest says Plus cannot be reached
    // (place 'pc' writes here anyway)
    if (!tenant) return !unreachable ? 'pc' : merge ? 'both' : 'plus';
    if (merge) return 'both';
    if (create) return (await defaultPlace?.()) === 'pc' ? 'pc' : 'plus';
    return 'plus';
  }

  async function plusScreen(sessionId, selectedWorkspace) {
    const { uid, selected } = await list(sessionId, selectedWorkspace);
    if (!selected) throw new OpError('WORKSPACE_FORBIDDEN', 'Workspace is unavailable to this account.');
    return { uid, tenantId: selected.id };
  }

  async function plusPrepare(sessionId, op, input, selectedWorkspace) {
    const { uid, workspace } = await scope(sessionId, selectedWorkspace);
    const sessionRef = createHash('sha256').update(sessionId).digest('hex');
    const digest = createHash('sha256').update(stableStringify(JSON.parse(JSON.stringify(input)))).digest('hex');
    const grant = await request('/v1/workspace-agent/grant', {
      workspace, sessionRef, op, digest, targetId: input.pageId ?? input.databaseId ?? null, expectedUid: uid,
    }, uid);
    return { ...grant, uid };
  }

  // A read of both places goes on with this PC alone while Plus cannot be reached
  async function orThisPc(place, prepare) {
    if (place !== 'both') return { ...await prepare(), place };
    try { return { ...await prepare(), place }; } catch (error) {
      if (error?.code !== 'WORKSPACE_UNAVAILABLE') throw error;
      return { ...pcGrant, plusUnavailable: true };
    }
  }

  function relayOf(fixed) {
    const key = JSON.stringify([fixed.uid, fixed.tenantId]);
    if (!relays.has(key)) {
      if (relays.size >= 20) relays.delete(relays.keys().next().value);
      relays.set(key, createPlusWorkspacePages({ session, fixed, onWrite: onPlusWrite }));
    }
    return relays.get(key);
  }

  return {
    async list(sessionId) {
      const conversationWorkspace = await conversation(sessionId);
      const status = await session.status({ refresh: false });
      let items = [];
      let plusUnavailable = false;
      if (!status.signedIn || !status.uid) {
        if (!local || conversationWorkspace !== 'personal') throw new OpError('WORKSPACE_SIGN_IN_REQUIRED', 'Sign in to use workspace operations.');
      } else {
        try { ({ items } = await list(sessionId)); } catch (error) {
          // Offline, the pages kept on this PC are still there
          if (!local || conversationWorkspace !== 'personal' || error?.code !== 'WORKSPACE_UNAVAILABLE') throw error;
          plusUnavailable = true;
        }
      }
      const tenant = items.find(item => item.kind === 'personal');
      const onPlus = Boolean(tenant) && (!status.account || status.account.status === 'plus' || Boolean(tenant.deleteAt));
      items = items.map(item => item.kind !== 'personal' ? { ...item, places: ['plus'] }
        : { ...item, writable: local ? true : item.writable, places: [...(local ? ['pc'] : []), ...(onPlus ? ['plus'] : [])] })
        .filter(item => item.places.length);
      if (conversationWorkspace === 'personal' && local && !items.some(item => item.kind === 'personal')) {
        items.unshift({ ...workspaceItem({ id: 'personal', name: pcUserName() + "'s workspace", kind: 'personal', role: 'owner' }),
          places: ['pc'] });
      }
      const personal = items.find(item => item.kind === 'personal');
      const current = conversationWorkspace === 'personal' ? personal?.id ?? null
        : items.find(item => item.id === conversationWorkspace)?.id ?? null;
      const place = conversationWorkspace !== 'personal' || !local ? 'plus'
        : !onPlus ? 'pc' : (await defaultPlace?.()) === 'pc' ? 'pc' : 'plus';
      return { items, current, defaultPlace: place, ...(plusUnavailable && { plusUnavailable }) };
    },
    async prepareScreen(sessionId, selectedWorkspace, place, action = {}) {
      const { operation } = action;
      const where = await route(sessionId, selectedWorkspace, place, {
        target: targetOf(action), deletion: operation === 'restorePage' ? action.deletionId : undefined,
        merge: LISTS.has(operation), create: (operation === 'createPage' || operation === 'createDatabase') && !action.parentId,
      });
      if (where === 'pc') {
        if (PLUS_ONLY_SCREEN.has(operation)) throw new OpError('PLUS_REQUIRED', PLUS_ONLY);
        return pcGrant;
      }
      return orThisPc(where, () => plusScreen(sessionId, selectedWorkspace));
    },
    async runScreen(operation, input, grant) {
      if (grant.place === 'pc') {
        const result = withLocal(data => localScreen(data, operation, input));
        return LISTS.has(operation) ? tagged(result, 'pc') : result;
      }
      let result;
      try { result = await relayOf(grant).run(operation, input); }
      catch (error) { throw agentError(error); }
      if (!LISTS.has(operation)) return result;
      if (grant.place !== 'both') return tagged(result, 'plus');
      return [...tagged(withLocal(data => localScreen(data, operation, input)), 'pc'), ...tagged(result, 'plus')];
    },
    async prepare(sessionId, op, input, selectedWorkspace, place) {
      const where = await route(sessionId, selectedWorkspace, place, { target: input.pageId ?? input.databaseId, merge: op === 'search' });
      if (where === 'pc') return pcGrant;
      return orThisPc(where, () => plusPrepare(sessionId, op, input, selectedWorkspace));
    },
    async execute(op, input, grant) {
      const onPc = () => withLocal(data => localAgent(data, { clock })[op](input));
      if (grant.place === 'pc') {
        if (op !== 'search') return onPc();
        const { pages, more } = onPc();
        return { pages: tagged(pages, 'pc'), more, ...(grant.plusUnavailable && { plusUnavailable: true }) };
      }
      const result = await request('/v1/tenants/' + encodeURIComponent(grant.tenantId) + '/workspace-agent/' + op,
        input, grant.uid, { 'x-pleiad-workspace-grant': grant.ticket });
      if (op !== 'search') return result;
      if (grant.place !== 'both') return { ...result, pages: tagged(result.pages, 'plus') };
      const pc = onPc();
      const limit = input.limit ?? 25;
      const pages = [...tagged(pc.pages, 'pc'), ...tagged(result.pages, 'plus')];
      return { pages: pages.slice(0, limit), more: pc.more || result.more || pages.length > limit };
    },
    /** For workspace.movePages: a move belongs to a personal conversation */
    async prepareMove(sessionId, selectedWorkspace) {
      if (!moves) throw new OpError('WORKSPACE_UNAVAILABLE', NO_PC);
      if (await conversation(sessionId, selectedWorkspace) !== 'personal') throw new OpError('WORKSPACE_FORBIDDEN', TEAM_ONLY);
      const { signedIn, uid } = await session.status({ refresh: false });
      if (!signedIn || !uid) throw new OpError('WORKSPACE_SIGN_IN_REQUIRED', 'Sign in to move pages between this PC and Pleiad Plus.');
      if (selectedWorkspace && selectedWorkspace !== 'personal' && (await plusPersonal()).tenant?.id !== selectedWorkspace) {
        throw new OpError('WORKSPACE_FORBIDDEN', PC_PERSONAL);
      }
      return { uid };
    },
    async planMove(input) {
      try { return await moves.plan(input); } catch (error) { throw agentError(error); }
    },
    async move(input) {
      try { return await moves.move(input); } catch (error) { throw agentError(error); }
    },
  };
}
