import { useStore } from 'zustand';
import { useSyncExternalStore } from 'react';
import { DelayedWait } from '../components/DelayedWait';
import type { createUiStore } from '../data/ui-store.mjs';
import './history-wait.css';

export interface Translations {
  subscribe: (listener: () => void) => () => void;
  historyLoading: () => string;
}

export function HistoryWait({ store, translations }: { store: ReturnType<typeof createUiStore>; translations: Translations }) {
  const wait = useStore(store, ({ current, historyWait }) =>
    historyWait && (historyWait.sessionId === null || historyWait.sessionId === current) ? historyWait : null);
  const label = useSyncExternalStore(translations.subscribe, translations.historyLoading);
  if (!wait) return null;
  return <DelayedWait key={wait.id} label={label} startedAt={wait.startedAt}>
    <div aria-hidden="true" className="history-wait-skeleton">
      <div className="m history-skeleton">
        <div className="history-lines"><span className="history-line" /><span className="history-line" /></div>
      </div>
      <div className="m history-skeleton">
        <div className="history-lines"><span className="history-line" /><span className="history-line" /><span className="history-line" /></div>
      </div>
      <p className="history-wait-label">{label}</p>
    </div>
  </DelayedWait>;
}
