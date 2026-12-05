import { useEffect, useSyncExternalStore } from 'react';
import type { createPlusSettings } from '../../../plus-settings-source.mjs';
import type { Translate } from '../types';
import { PlusSync } from './PlusSync';

type Source = ReturnType<typeof createPlusSettings>;
type PlusStatus = { account?: { status?: string }; signedIn?: boolean };

/** 設定の同期。Plus のアカウントがあるときだけ切り替えと状態を出し、無いときは条件を伝える。 */
export function SyncSettings({ source, t }: { source: Source; t: Translate }) {
  const state = useSyncExternalStore(source.subscribe, source.getSnapshot);
  useEffect(() => { void source.refresh(); }, [source]);
  const status = state.status as PlusStatus | null | undefined;
  if (!status) return null;
  if (status.account?.status === 'plus') return <PlusSync view={state.sync} />;
  return <p className="mp-note">{t('settings.sync.needPlus')}</p>;
}
