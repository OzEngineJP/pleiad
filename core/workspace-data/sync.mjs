import { mergeUpdates, encodeStateVector, applyUpdate } from 'yjs';
import { fromBase64, isId, isIndex, isText, requireValue, toBase64 } from '../workspace-data-core/validation.mjs';

export const PAGE_SYNC_VERSION = 1;
const remote = Symbol('workspace-sync-remote');
const revoked = new Set(['FORBIDDEN', 'NOT_FOUND', 'GENERATION', 'SCOPE']);
const scopeKeys = ['tenantId', 'workspaceId', 'pageId', 'generation'];
const quotaKinds = new Set(['storage', 'pages', 'database-rows', 'file-size']);

function quotaDetails(quota) {
  if (!quotaKinds.has(quota?.kind) || !isIndex(quota.limit) || !quota.limit) return {};
  const { kind, limit, used, requested } = quota;
  return { quota: { kind, limit, ...(isIndex(used) ? { used } : {}), ...(isIndex(requested) ? { requested } : {}) } };
}

export function pageSync({ doc, scope, transport, onState = () => {}, newRequestId = () => globalThis.crypto.randomUUID() }) {
  requireValue(isText(scope?.tenantId) && scope.tenantId.length && isId(scope.workspaceId) && isId(scope.pageId)
    && isIndex(scope.generation) && scope.generation > 0, 'Invalid page sync scope');
  const target = Object.fromEntries(scopeKeys.map(key => [key, scope[key]]));
  let state = { status: 'disconnected' };
  let grant;
  let running;
  let inFlight;
  let stopped = false;
  let pending = [];
  const dirty = () => Boolean(inFlight?.update || pending.length);
  const status = () => ({ ...state, dirty: dirty() });

  function report(next, error) {
    state = { status: next, ...(error?.code ? { code: error.code } : {}),
      ...(next === 'quota-exceeded' ? quotaDetails(error.quota) : {}) };
    onState(status());
  }
  function checkScope(response) {
    requireValue(response?.version === PAGE_SYNC_VERSION, 'Unsupported page sync version', 'PROTOCOL');
    requireValue(scopeKeys.filter(key => key !== 'generation').every(key => response.scope?.[key] === target[key]),
      'Page sync scope changed', 'SCOPE');
    requireValue(response.scope?.generation === target.generation, 'Page sync generation changed', 'GENERATION');
  }
  function receive(response) {
    checkScope(response);
    applyUpdate(doc, fromBase64(response.update), remote);
  }
  function changed(update, origin) {
    if (origin === remote || stopped) return;
    pending.push(update);
    onState(status());
  }
  doc.on('update', changed);

  async function exchange(connect, retryForbidden = true) {
    if (connect || !grant) {
      const received = await transport.authorize({ version: PAGE_SYNC_VERSION, scope: target });
      if (stopped) return;
      checkScope(received);
      requireValue(['read', 'edit'].includes(received.access) && isText(received.ticket) && received.ticket.length,
        'Invalid page sync ticket', 'PROTOCOL');
      requireValue(received.access === 'edit' || !dirty(), 'Page edit access was revoked', 'FORBIDDEN');
      grant = received;
    }
    if (!inFlight) {
      let update;
      if (pending.length) {
        requireValue(grant.access === 'edit', 'Page edit access was revoked', 'FORBIDDEN');
        update = toBase64(mergeUpdates(pending));
      }
      const requestId = newRequestId();
      requireValue(isId(requestId), 'Invalid page sync request ID', 'PROTOCOL');
      inFlight = { requestId, vector: toBase64(encodeStateVector(doc)), ...(update ? { update } : {}) };
      pending = [];
    }
    report('syncing');
    let response;
    try {
      response = await transport.exchange({ version: PAGE_SYNC_VERSION, scope: target, ticket: grant.ticket, ...inFlight });
    } catch (error) {
      // Moving a page invalidates the ticket even when the person's access stays the same.
      // Ask for current access once and keep the request intact until it is acknowledged.
      if (!stopped && retryForbidden && error.code === 'FORBIDDEN') return exchange(true, false);
      throw error;
    }
    if (stopped) return;
    checkScope(response);
    requireValue(response.ack?.requestId === inFlight.requestId && response.ack.durable === true,
      'Page update was not durably acknowledged', 'PROTOCOL');
    receive(response);
    inFlight = undefined;
    report('connected');
  }

  function stop(next, error, discard) {
    stopped = true;
    grant = undefined;
    doc.off('update', changed);
    if (discard) { pending = []; inFlight = undefined; }
    report(next, error);
  }

  function sync({ reconnect = false } = {}) {
    if (stopped) return Promise.reject(Object.assign(new Error('Page sync is closed'), { code: 'CLOSED' }));
    if (!running) running = exchange(reconnect).catch(error => {
      if (!stopped) {
        if (revoked.has(error.code)) stop('blocked', error, false);
        else if (error.code === 'QUOTA_EXCEEDED') report('quota-exceeded', error);
        else { grant = undefined; report('disconnected', error); }
      }
      throw error;
    }).finally(() => { running = undefined; });
    return running;
  }

  return {
    sync,
    receive(response) {
      if (stopped || !grant || !['connected', 'syncing', 'quota-exceeded'].includes(state.status)) return;
      try { receive(response); }
      catch (error) {
        if (revoked.has(error.code)) stop('blocked', error, false);
        throw error;
      }
    },
    status,
    close({ discard = false } = {}) {
      if (dirty() && !discard) return false;
      stop('closed', undefined, true);
      return true;
    },
  };
}
