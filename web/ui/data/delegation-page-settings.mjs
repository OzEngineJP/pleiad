import { apiKeyList } from '../../api-key-ui.mjs';
import { applyPatch } from '../../delegation-settings.mjs';
import { createSaveOperation } from './save-operation.mjs';

/** @typedef {ReturnType<typeof import('../../transport.mjs').createTransport>} Transport */

// 古い版の画面からの保存をサーバーが断る印（core/routing-history.mjs の STALE_SETTINGS と同じ文字列）
const STALE_SETTINGS = 'STALE_SETTINGS';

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
    createEditor() {
      const apply = (data, patch) => ({ ...data, settings: applyPatch(data.settings, patch, data.defaults) });
      const operation = createSaveOperation(null, apply);
      let sequence = 0;
      let revision = 0;
      let requestId = 0;
      async function read(refresh) {
        const at = ++sequence;
        const before = revision;
        const data = await request('delegationRouting', refresh ? { refresh: true } : {});
        if (at !== sequence || before !== revision) return;
        operation.confirm(data);
        for (const pending of operation.store.getState().operations) {
          if (pending.status === 'unknown') operation.settle(pending.id);
        }
      }
      return {
        ...operation,
        read,
        /**
         * 保存する。画面が最後に読んだ設定の版（confirmed.version）を付けて送り、その間に別の窓・AI が変えていれば
         * サーバーが断る（STALE_SETTINGS）。断られたら最新を読み直し、古い画面の上書きは捨てて { stale: 知らせの文 } を返す
         */
        async update(patch) {
          if (!operation.store.getState().confirmed) return;
          const id = String(++requestId);
          revision++;
          try {
            await operation.save(id, patch, async () => {
              const version = operation.store.getState().confirmed?.version;
              const value = await request('setDelegationRouting', { settings: patch, ...(version ? { version } : {}) });
              revision++;
              operation.confirm(value, null, id);
            });
          } catch (error) {
            if (error?.code === STALE_SETTINGS) {
              await read().catch(() => { /* 次の読み直しが最新に合わせる */ });
              return { stale: error.message };
            }
            if (!error?.commandRejected) {
              try {
                const value = await request('delegationRouting');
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
