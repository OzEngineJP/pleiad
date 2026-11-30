import { createPortal, flushSync } from 'react-dom';
import { ConversationTitle, type TitleActions, type TitleTranslations } from './history/ConversationTitle';
import { createRoot } from 'react-dom/client';
import type { ComponentType } from 'react';
import type { createUiStore } from './data/ui-store.mjs';
import { HistoryWait, type Translations } from './history/HistoryWait';
import { createHistoryBodies } from './history/HistoryBodies';
import { BranchTips, type BranchTip } from './history/BranchTips';
import { ConversationHeader, type HeaderActions, type HeaderTranslations } from './history/ConversationHeader';
import { createMessageOverlays as configureMessageOverlays } from './components/MessageOverlays';
import { FilePreviewContent } from './side-tools/FilePreviewContent';
import { GitDiffContent } from './side-tools/GitDiffContent';

export { createConversationTitleSaves } from './data/conversation-title.mjs';
export function createMessageOverlays() {
  return configureMessageOverlays(() => createRoot(document.createDocumentFragment()));
}
function mountContent<Props extends object>(container: HTMLElement, View: ComponentType<Props>, props: Props) {
  const root = createRoot(container);
  const update = (next: Props) => root.render(<View {...next} />);
  update(props);
  return { update, dispose: () => root.unmount() };
}

export const mountFilePreviewContent = (container: HTMLElement, props: Parameters<typeof FilePreviewContent>[0]) =>
  mountContent(container, FilePreviewContent, props);

export const mountGitDiffContent = (container: HTMLElement, props: Parameters<typeof GitDiffContent>[0]) =>
  mountContent(container, GitDiffContent, props);

export async function mountReadOnlyPage(container: HTMLElement) {
  const { mount } = await import('./read-only-pages/entry');
  return mount(container, createRoot);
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
