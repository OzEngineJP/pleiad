import { createPortal, flushSync } from 'react-dom';
import { ConversationTitle, type TitleActions, type TitleTranslations } from './history/ConversationTitle';
import { createRoot } from 'react-dom/client';
import type { createUiStore } from './data/ui-store.mjs';
import { HistoryWait, type Translations } from './history/HistoryWait';
import { createHistoryBodies } from './history/HistoryBodies';
import { BranchTips, type BranchTip } from './history/BranchTips';
import { ConversationHeader, type HeaderActions, type HeaderTranslations } from './history/ConversationHeader';
import { createMessageOverlays as configureMessageOverlays } from './components/MessageOverlays';
import { createSidebarViewport as configureSidebarViewport } from './SidebarViewport';
import { createSidebarMenu as configureSidebarMenu } from './SidebarMenu';

export { createConversationTitleSaves } from './data/conversation-title.mjs';
export { createSidebarActions } from './data/sidebar-actions.mjs';
export { createChannelActions } from './data/channel-actions.mjs';
const detachedRoot = () => createRoot(document.createDocumentFragment());
export const createSidebarViewport = (scroll: HTMLElement) => configureSidebarViewport(detachedRoot(), scroll);
export const createSidebarMenu = (labels: Parameters<typeof configureSidebarMenu>[1]) => configureSidebarMenu(detachedRoot(), labels);
export function createMessageOverlays() {
  return configureMessageOverlays(detachedRoot);
}

export function mountConversation(title: HTMLElement, wait: HTMLElement, header: HTMLElement, subtitle: HTMLElement,
  store: ReturnType<typeof createUiStore>, translations: Translations & TitleTranslations & HeaderTranslations,
  actions: TitleActions & HeaderActions) {
  const root = createRoot(title);
  flushSync(() => root.render(<>
    <ConversationTitle store={store} translations={translations} actions={actions} />
    {createPortal(<HistoryWait store={store} translations={translations} />, wait)}
    <ConversationHeader store={store} header={header} subtitle={subtitle} actions={actions} translations={translations} />
  </>));
  return () => root.unmount();
}

export function createThreadPresentation(thread: HTMLElement) {
  const bodies = createHistoryBodies(thread, () => createRoot(document.createDocumentFragment()));
  return {
    ...bodies,
    tips(target: HTMLElement, tips: BranchTip[], selected: string, pick: (id: string) => void,
      navigate: (event: KeyboardEvent, id: string) => void) {
      bodies.project(target, <BranchTips tips={tips} selected={selected} pick={pick} navigate={navigate} />);
    },
  };
}
