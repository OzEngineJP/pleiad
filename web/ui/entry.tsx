import { createRoot } from 'react-dom/client';
import type { createUiStore } from './data/ui-store.mjs';
import { HistoryWait, type Translations } from './history/HistoryWait';

export function mountHistoryWait(element: HTMLElement, store: ReturnType<typeof createUiStore>, translations: Translations) {
  const root = createRoot(element);
  root.render(<HistoryWait store={store} translations={translations} />);
  return () => root.unmount();
}
