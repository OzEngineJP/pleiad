import { createPortal, flushSync } from 'react-dom';
import { ConversationTitle, type TitleActions, type TitleTranslations } from './history/ConversationTitle';
import { createRoot } from 'react-dom/client';
import type { createUiStore } from './data/ui-store.mjs';
import { HistoryWait, type Translations } from './history/HistoryWait';
import { createHistoryBodies } from './history/HistoryBodies';
import { BranchTips, type BranchTip } from './history/BranchTips';
import { ConversationHeader, type HeaderActions, type HeaderTranslations } from './history/ConversationHeader';
import { createMessageOverlays as configureMessageOverlays } from './components/MessageOverlays';
import { CompactionControls, ContextMeterMenu, ContextStripMeter } from './history/ContextUsage';
import type { ComponentProps } from 'react';

export { createConversationTitleSaves } from './data/conversation-title.mjs';
export function createMessageOverlays() {
  return configureMessageOverlays(() => createRoot(document.createDocumentFragment()));
}
export { createConversationWrites } from './data/conversation-writes.mjs';
export { createSideToolOperations } from './data/side-tools.mjs';

export function mountCompactionControls(target: HTMLElement) {
  const root = createRoot(target);
  return {
    paint(props: ComponentProps<typeof CompactionControls>) {
      flushSync(() => root.render(<CompactionControls {...props} />));
    },
    dispose: () => root.unmount(),
  };
}

export function mountContextStripMeter(target: HTMLElement) {
  const root = createRoot(target);
  return (props: ComponentProps<typeof ContextStripMeter>) => flushSync(() => root.render(<ContextStripMeter {...props} />));
}

export function mountContextMeterMenu(target: HTMLElement) {
  const root = createRoot(target);
  return (props: ComponentProps<typeof ContextMeterMenu>) => flushSync(() => root.render(<ContextMeterMenu {...props} />));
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

export function createThreadPresentation(thread: HTMLElement, workDialog?: HTMLElement) {
  const bodies = createHistoryBodies(thread, () => createRoot(document.createDocumentFragment()), workDialog);
  return {
    ...bodies,
    tips(target: HTMLElement, tips: BranchTip[], selected: string, pick: (id: string) => void,
      navigate: (event: KeyboardEvent, id: string) => void) {
      bodies.project(target, <BranchTips tips={tips} selected={selected} pick={pick} navigate={navigate} />);
    },
  };
}
