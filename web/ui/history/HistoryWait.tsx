import { useStore } from 'zustand';
import { useSyncExternalStore } from 'react';
import { Button } from '../components/Button';
import { t } from './history-text';
import { DelayedWait } from '../components/DelayedWait';
import type { createUiStore } from '../data/ui-store.mjs';
import './history-wait.css';

export interface Translations {
  subscribe: (listener: () => void) => () => void;
  historyLoading: () => string;
}

function HistorySkeletons() {
  return [[42, 62], [35, 78, 54]].map((widths, index) =>
    <div key={index} className="m history-skeleton">
      <div className="history-lines">{widths.map(width => <span key={width} className="history-line" style={{ width: `${width}%` }} />)}</div>
    </div>);
}

export function OlderHistory({ kind, onRetry }: { kind: 'loading' | 'failed' | 'start'; onRetry: () => void }) {
  // i18n-dynamic: pending.older
  const label = { loading: 'pending.olderLoading', failed: 'pending.olderFailed', start: 'pending.olderStart' }[kind];
  return <>
    <div className="older-note">{t(label)}</div>
    {kind === 'loading' && <HistorySkeletons />}
    {kind === 'failed' && <Button className="older-retry" onClick={onRetry}>{t('pending.retry')}</Button>}
  </>;
}

export function HistoryWait({ store, translations }: { store: ReturnType<typeof createUiStore>; translations: Translations }) {
  const wait = useStore(store, ({ current, historyWait }) =>
    historyWait && (historyWait.sessionId === null || historyWait.sessionId === current) ? historyWait : null);
  const label = useSyncExternalStore(translations.subscribe, translations.historyLoading);
  if (!wait) return null;
  return <DelayedWait key={wait.id} label={label} startedAt={wait.startedAt}>
    <div aria-hidden="true" className="history-wait-skeleton">
      <HistorySkeletons />
    </div>
  </DelayedWait>;
}
