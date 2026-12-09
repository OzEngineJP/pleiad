import { apiKeyList } from '../../api-key-ui.mjs';
import { applyPatch } from '../../routing-patch.mjs';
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
    /** @param {{ scope?: string, get: (key: string) => Promise<any>, set: (key: string, value: unknown) => Promise<any> } | null} settingsScope */
    createEditor(settingsScope = null) {
      // 下の範囲で項目を外す（null）と親の値を継ぐので、画面の先回りの値も既定ではなく親の値にする
      const apply = (data, patch) => ({ ...data, settings: applyPatch(data.settings, patch, data.defaults, data.parentSettings) });
      const operation = createSaveOperation(null, apply);
      let sequence = 0;
      let revision = 0;
      let requestId = 0;
      /**
       * 選んだ範囲の層の値と、その層の版（保存に付けて送る）。範囲が無い（古い口）ときは、この PC の層の読みそのまま。
       * フォルダーの範囲では、親（この PC で効く値 = delegationRouting の読み）を parentSettings に残す（↺ で親の値に戻すため）
       */
      const withSettings = async data => {
        if (!settingsScope?.get) return data;
        const scoped = await settingsScope.get('delegationRouting');
        return {
          ...data, settings: scoped.value, defaults: scoped.default ?? data.defaults, scopeSource: scoped.source,
          parentSettings: settingsScope.scope === 'folder' ? data.settings : null,
          scopeItems: scoped.items ?? null,
          ...(scoped.version ? { version: scoped.version } : {}),
        };
      };
      async function read(refresh) {
        const at = ++sequence;
        const before = revision;
        const data = await withSettings(await request('delegationRouting', refresh ? { refresh: true } : {}));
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
              if (!settingsScope?.set) {
                const value = await request('setDelegationRouting', { settings: patch, ...(version ? { version } : {}) });
                revision++;
                operation.confirm(value, null, id);
                return;
              }
              const reply = await settingsScope.set('delegationRouting', patch, version ? { version } : {});
              revision++;
              const base = operation.store.getState().confirmed;
              operation.confirm({ ...base, settings: reply.value, scopeSource: reply.source, scopeItems: reply.items ?? base.scopeItems ?? null, ...(reply.version ? { version: reply.version } : {}) }, null, id);
            });
          } catch (error) {
            if (error?.code === STALE_SETTINGS) {
              await read().catch(() => { /* 次の読み直しが最新に合わせる */ });
              return { stale: error.message };
            }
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
