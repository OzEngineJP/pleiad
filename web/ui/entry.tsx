import { createPortal } from 'react-dom';
import { ConversationTitle, type TitleActions, type TitleTranslations } from './history/ConversationTitle';
import { createRoot } from 'react-dom/client';
import type { createUiStore } from './data/ui-store.mjs';
import { HistoryWait, type Translations } from './history/HistoryWait';

export function mountConversation(title: HTMLElement, wait: HTMLElement, store: ReturnType<typeof createUiStore>,
  translations: Translations & TitleTranslations, actions: TitleActions) {
  const root = createRoot(title);
  root.render(<>
    <ConversationTitle store={store} translations={translations} actions={actions} />
    {createPortal(<HistoryWait store={store} translations={translations} />, wait)}
  </>);
  return () => root.unmount();
}
