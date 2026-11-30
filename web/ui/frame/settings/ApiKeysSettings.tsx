import { useEffect, useRef } from 'react';
import { mountApiKeysSettings } from '../../../api-keys-settings.mjs';
import type { createSettingsConnection } from '../../data/settings-connection.mjs';
import type { Translate } from '../types';

export type ApiKeysSettingsOptions = Omit<Parameters<typeof mountApiKeysSettings>[0], 'root' | 'includeLead'> & {
  subscribe: ReturnType<typeof createSettingsConnection>['subscribe'];
};

export function ApiKeysSettings({ options, t }: { options: ApiKeysSettingsOptions; t: Translate }) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!root.current) return;
    const { subscribe, ...operations } = options;
    const page = mountApiKeysSettings({ ...operations, root: root.current, includeLead: false });
    const stop = subscribe(page.event);
    void page.load();
    return () => { stop(); page.dispose(); };
  }, [options]);
  return <><p className="ak-lead">{t('secrets.lead')}</p><div ref={root} style={{ display: 'contents' }} /></>;
}
