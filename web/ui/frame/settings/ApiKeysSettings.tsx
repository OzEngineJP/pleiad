import { useEffect, useRef, useSyncExternalStore } from 'react';
import { mountApiKeysSettings } from '../../../api-keys-settings.mjs';
import type { createSettingsConnection } from '../../data/settings-connection.mjs';
import type { createSecretStorageWatch } from '../../data/secret-storage-watch.mjs';
import type { Translate } from '../types';

export type ApiKeysSettingsOptions = Omit<Parameters<typeof mountApiKeysSettings>[0], 'root' | 'includeLead'> & {
  subscribe: ReturnType<typeof createSettingsConnection>['subscribe'];
  /** 保存の状態（暗号化できていないときだけページの先頭に警告を出す。無ければ出さない） */
  storage?: ReturnType<typeof createSecretStorageWatch>;
};

const noStorage = { getSnapshot: () => null, subscribe: () => () => {} };

/** 暗号化できない原因（storage.cause）ごとの説明と直し方。直し方が無い原因（Windows・macOS の保管庫の不具合）は出さない */
function causeLines(cause: string | undefined, t: Translate): [string, string | null] {
  if (cause === 'noKeyring') return [t('secrets.unencrypted.noKeyring'), t('secrets.unencrypted.fixKeyring')];
  if (cause === 'noElectron') return [t('secrets.unencrypted.noElectron'), t('secrets.unencrypted.fixDesktop')];
  return [t('secrets.unencrypted.unavailable'), null];
}

export function ApiKeysSettings({ options, t }: { options: ApiKeysSettingsOptions; t: Translate }) {
  const root = useRef<HTMLDivElement>(null);
  const watch = options.storage ?? noStorage;
  const storage = useSyncExternalStore(watch.subscribe, watch.getSnapshot);
  useEffect(() => {
    if (!root.current) return;
    const { subscribe, storage: _storage, ...operations } = options;
    const page = mountApiKeysSettings({ ...operations, root: root.current, includeLead: false });
    const stop = subscribe(page.event);
    void page.load();
    return () => { stop(); page.dispose(); };
  }, [options]);
  const [why, fix] = storage?.encrypted === false ? causeLines(storage.cause, t) : ['', null];
  return <>
    {storage?.encrypted === false && <div className="ak-storage" role="status">
      <p className="ak-storage-head">{`⚠ ${t('secrets.unencrypted.heading')}`}</p>
      <p>{why}</p>
      {fix && <p>{fix}</p>}
    </div>}
    <p className="ak-lead">{t('secrets.lead')}</p><div ref={root} style={{ display: 'contents' }} />
  </>;
}
