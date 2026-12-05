import { apiKeyList } from '../../api-key-ui.mjs';
import { applyPatch } from '../../routing-levels.mjs';
import { createSaveOperation } from './save-operation.mjs';

/** @typedef {ReturnType<typeof import('../../transport.mjs').createTransport>} Transport */

/** @param {Pick<Transport, 'request' | 'subscribe'>} transport */
export function createDelegationPageOperations(transport) {
  const request = transport.request;
  return {
    read: (refresh = false) => request('delegationRouting', refresh ? { refresh: true } : {}),
    readKeys: () => apiKeyList(request),
    chooseKey: id => request('setApiKeyUse', { use: 'judge:routing', id }),
    login: () => request('plusLogin'),
    async registerKey(value) {
      const { id } = await request('setApiKey', { provider: 'openrouter', label: '', key: value });
      await request('setApiKeyUse', { use: 'judge:routing', id });
      await request('invoke', { op: 'apiKeys.check', args: { id } }).catch(() => null);
    },
    /** @param {{ get: (key: string) => Promise<any>, set: (key: string, value: unknown) => Promise<any> } | null} settingsScope */
    createEditor(settingsScope = null) {
      const apply = (data, patch) => ({ ...data, settings: applyPatch(data.settings, patch, data.defaults) });
      const operation = createSaveOperation(null, apply);
      let sequence = 0;
      let revision = 0;
      let requestId = 0;
      const withSettings = async data => {
        if (!settingsScope?.get) return data;
        const scoped = await settingsScope.get('delegationRouting');
        return { ...data, settings: scoped.value, defaults: scoped.default ?? data.defaults, scopeSource: scoped.source };
      };
      return {
        ...operation,
        async read(refresh) {
          const at = ++sequence;
          const before = revision;
          const data = await withSettings(await request('delegationRouting', refresh ? { refresh: true } : {}));
          if (at !== sequence || before !== revision) return;
          operation.confirm(data);
          for (const pending of operation.store.getState().operations) {
            if (pending.status === 'unknown') operation.settle(pending.id);
          }
        },
        async update(patch) {
          if (!operation.store.getState().confirmed) return;
          const id = String(++requestId);
          revision++;
          try {
            await operation.save(id, patch, async () => {
              if (!settingsScope?.set) {
                const value = await request('setDelegationRouting', { settings: patch });
                revision++;
                operation.confirm(value, null, id);
                return;
              }
              const reply = await settingsScope.set('delegationRouting', patch);
              revision++;
              const base = operation.store.getState().confirmed;
              operation.confirm({ ...base, settings: reply.value, scopeSource: reply.source }, null, id);
            });
          } catch (error) {
            if (!error?.commandRejected) {
              try {
                const value = await withSettings(await request('delegationRouting'));
                revision++;
                operation.confirm(value, null, id);
              } catch { /* The next confirmed read will reconcile this write. */ }
            }
            throw error;
          }
        },
      };
    },
    subscribe(refresh) {
      return transport.subscribe(frame => {
        if (frame.kind === 'ready') refresh();
        else if (frame.kind === 'event' && ['delegationRoutingChanged', 'apiKeysChanged', 'plusStatus',
          'claudeAccountsChanged', 'agentAccountsChanged', 'compatEndpointsChanged'].includes(frame.event.type)) {
          refresh(frame.event.change);
        }
      });
    },
  };
}
