import { createPortal, flushSync } from 'react-dom';
import { ConversationTitle, type TitleActions, type TitleTranslations } from './history/ConversationTitle';
import { createRoot } from 'react-dom/client';
import type { createUiStore } from './data/ui-store.mjs';
import { HistoryWait, type Translations } from './history/HistoryWait';
import { createHistoryBodies } from './history/HistoryBodies';
import { BranchTips, type BranchTip } from './history/BranchTips';
import { ConversationHeader, type HeaderActions, type HeaderTranslations } from './history/ConversationHeader';
import { createMessageOverlays as configureMessageOverlays } from './components/MessageOverlays';
import { createChannelPosts as mountPosts } from './channels/ChannelPosts';
import { createChannelComposer as mountComposer, createComposerNotices as mountComposerNotices } from './channels/ChannelComposer';
import { createBotOnboarding as mountOnboarding } from './channels/BotOnboarding';
import { createBotIdentity as mountIdentity } from './channels/BotIdentity';
import { createBotFolders as mountFolders } from './channels/BotFolders';
import { openRoutineDialog as mountRoutine } from './channels/RoutineDialog';
import { createRoutingCandidateUsage as mountUsage } from './channels/RoutingCandidateUsage';

export { createChannelActions } from './data/channel-actions.mjs';
export { createConversationTitleSaves } from './data/conversation-title.mjs';
export type MountRoot = typeof createRoot;
export const createChannelPosts = mountPosts.bind(null, createRoot);
export const createChannelComposer = mountComposer.bind(null, createRoot);
export const createComposerNotices = mountComposerNotices.bind(null, createRoot);
export const createBotOnboarding = mountOnboarding.bind(null, createRoot);
export const createBotIdentity = mountIdentity.bind(null, createRoot);
export const createBotFolders = mountFolders.bind(null, createRoot);
export const openRoutineDialog = mountRoutine.bind(null, createRoot);
export const createRoutingCandidateUsage = mountUsage.bind(null, createRoot);
export function createMessageOverlays() {
  return configureMessageOverlays(() => createRoot(document.createDocumentFragment()));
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
