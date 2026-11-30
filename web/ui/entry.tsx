import { createPortal, flushSync } from 'react-dom';
import { ConversationTitle, type TitleActions, type TitleTranslations } from './history/ConversationTitle';
import { createRoot } from 'react-dom/client';
import { useReducer, useEffect } from 'react';
import { useStore } from 'zustand';
import type { createUiStore } from './data/ui-store.mjs';
import { HistoryWait, type Translations } from './history/HistoryWait';
import { createHistoryBodies } from './history/HistoryBodies';
import { BranchTips, type BranchTip } from './history/BranchTips';
import { ConversationHeader, type HeaderActions, type HeaderTranslations } from './history/ConversationHeader';
import { createMessageOverlays as configureMessageOverlays } from './components/MessageOverlays';
import { CompactionControls, ContextMeterMenu, ContextStripMeter } from './history/ContextUsage';
import type { ComponentProps } from 'react';
import { AppFrame, type AppFrameProps } from './frame/AppFrame';
import type { FrameArea, FrameState, SettingsEntry } from './frame/types';
import { frameId } from '../frame-routes.mjs';
import { createWorkspaceHttpTransport } from './data/workspace-http';
import { createPagesArea, createWorkspaceClient } from './workspace-pages';
import { DatabaseBlock, DatabasePage, DatabaseLinkPicker } from './workspace-pages/database';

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

type FrameWiring = Omit<AppFrameProps, keyof FrameState> & { subscribeLanguage: Translations['subscribe'] };
type Store = ReturnType<typeof createUiStore>;
let applicationStore: Store | undefined;

function ConnectedFrame({ store, subscribeLanguage, ...wiring }: FrameWiring & { store: Store }) {
  const snapshot = useStore(store, state => state.frame);
  const [, refreshLanguage] = useReducer((revision: number) => revision + 1, 0);
  useEffect(() => subscribeLanguage(refreshLanguage), [subscribeLanguage]);
  return <AppFrame {...snapshot} {...wiring} />;
}

export function mountAppFrame(element: HTMLElement, store: Store, wiring: FrameWiring) {
  applicationStore = store;
  const root = createRoot(element);
  // Existing controllers attach to the generated buttons once during client startup.
  flushSync(() => root.render(<ConnectedFrame store={store} {...wiring} />));
}

function register<K extends 'areas' | 'settings'>(key: K, entry: FrameState[K][number]) {
  const store = applicationStore;
  if (!store) throw new Error('The application frame has not been mounted');
  const update = (entries: Array<FrameArea | SettingsEntry>) =>
    store.setState(({ frame }) => ({ frame: { ...frame, [key]: entries } }));
  const current = store.getState().frame[key];
  if (current.some(item => item.id === entry.id)) throw new Error(`Already registered: ${entry.id}`);
  update([...current, entry]);
  return () => update(store.getState().frame[key].filter(item => item !== entry));
}

export function registerAppArea(area: FrameArea) {
  if (!frameId.test(area.id)) throw new Error(`Invalid application area ID: ${area.id}`);
  if (['settings', 'account'].includes(area.id)) throw new Error('Use registerAppSetting for settings');
  return register('areas', area);
}

export function registerAppSetting(entry: SettingsEntry) {
  if (!entry.id) throw new Error('A settings entry needs an ID');
  return register('settings', entry);
}

export function registerWorkspacePages(store: Store, translate: (key: string) => string) {
  const client = createWorkspaceClient(store, createWorkspaceHttpTransport());
  return registerAppArea(createPagesArea({ client, translate, DatabaseBlock, DatabasePage, DatabaseLinkPicker }));
}
