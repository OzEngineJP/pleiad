import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { useReducer, useEffect } from 'react';
import { useStore } from 'zustand';
import type { createUiStore } from './data/ui-store.mjs';
import { HistoryWait, type Translations } from './history/HistoryWait';
import { AppFrame, type AppFrameProps } from './frame/AppFrame';
import type { FrameArea, FrameState, SettingsEntry } from './frame/types';
import { frameId } from '../frame-routes.mjs';
import { createWorkspaceHttpTransport } from './data/workspace-http';
import { createPagesArea, createWorkspaceClient } from './workspace-pages';
import { DatabaseBlock, DatabasePage, DatabaseLinkPicker } from './workspace-pages/database';

export function mountHistoryWait(element: HTMLElement, store: ReturnType<typeof createUiStore>, translations: Translations) {
  const root = createRoot(element);
  root.render(<HistoryWait store={store} translations={translations} />);
  return () => root.unmount();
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
